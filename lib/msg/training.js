// Entrenamiento del clon: el admin le explica cosas (audios o texto) y el clon las guarda
// como lecciones permanentes (colección clone_knowledge). Cada lección es un resumen claro
// que la IA arma a partir de la transcripción, sin inventar, y puede reemplazar a otra vieja.
// Las lecciones marcadas "share_agent" también las usa el agente que atiende a los contactos.
const { collection, filter, HttpError } = require("./db");
const { getSetting, setSetting } = require("./store");
const { activeAI, ask } = require("./ai");
const media = require("./media");

const MAX_PROMPT = 14000; // lo que entra entero en el prompt; el resto se busca con una herramienta

const LESSON_PROMPT = `Sos el cuaderno de entrenamiento del clon del dueño de InnovaFit (certificaciones ISSA para entrenadores personales y campus online).
Te paso algo que el dueño explicó (muchas veces la transcripción de un audio, con muletillas y vueltas). Convertilo en conocimiento claro y reutilizable:
- Un título corto (máximo 8 palabras).
- El contenido en viñetas "- " o pasos numerados, en segunda persona hacia el clon ("Cuando un lead pregunta X, respondé Y").
- Conservá todo dato concreto: precios, nombres, procesos, plazos, excepciones, frases textuales que usa el dueño, su forma de hablar.
- No inventes nada que no haya dicho. Quitá las muletillas.
- Si contradice o actualiza una lección existente (te paso la lista), poné su id en "replaces".
- "agent": true si sirve para atender a contactos y clientes (precios, objeciones, procesos de inscripción, cómo responder); false si es algo interno del dueño (sus preferencias, cómo quiere los reportes).
- Si no hay nada que aprender (un saludo, una prueba), respondé {"skip": true}.
Respondé SOLO con JSON: {"title": "...", "content": "...", "replaces": [], "agent": false}`;

const AGENT_LESSON_PROMPT = `Sos el cuaderno de entrenamiento del agente que atiende por WhatsApp e Instagram a los contactos de InnovaFit (certificaciones ISSA para entrenadores personales y campus online).
Te paso lo que explicó el dueño o el equipo (muchas veces la transcripción de un audio, con muletillas). Convertilo en una regla clara para el agente:
- Un título corto (máximo 8 palabras).
- El contenido en viñetas "- ", en segunda persona hacia el agente ("Si un contacto pregunta X, respondé Y").
- Conservá precios, plazos, procesos, excepciones y las frases textuales que conviene usar con los clientes.
- No inventes nada que no haya dicho. Quitá las muletillas.
- Si contradice o actualiza una lección existente (te paso la lista), poné su id en "replaces".
- Si no hay nada que aprender, respondé {"skip": true}.
Respondé SOLO con JSON: {"title": "...", "content": "...", "replaces": []}`;

const getTraining =async () => (await getSetting("clone_training", null)) || { on: false };
const setTraining = (on) => setSetting("clone_training", { on: !!on, since: on ? Date.now() : null });

// scope "clone": lo que usa el clon (no las lecciones propias del agente); "agent": lo que usa el agente.
async function list({ activeOnly = true, scope = "clone" } = {}) {
  const f = [activeOnly ? "active = true" : "", scope === "agent" ? "(share_agent = true || scope = 'agent')" : "scope != 'agent'"].filter(Boolean).join(" && ");
  return collection("clone_knowledge").getFullList({ filter: f, sort: "-created" }).catch(() => []);
}

function parseJson(text) {
  const s = String(text || "");
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

// Aprende de un texto (o de la transcripción de un audio). Devuelve la lección creada o null.
async function learn(raw, { source = "texto", transcript = "", engine = "", target = "clone" } = {}) {
  const text = String(raw || "").replace(/🎤\s*/g, "").trim();
  if (text.length < 8) throw new HttpError(400, "No hay suficiente para aprender.");
  const agent = target === "agent";
  const current = await list({ scope: target });
  const ai = await activeAI(agent ? "whatsapp" : "clone");
  const out = await ask(ai, {
    system: agent ? AGENT_LESSON_PROMPT : LESSON_PROMPT,
    messages: [{ role: "user", content: "LECCIONES EXISTENTES:\n" + (current.slice(0, 60).map((l) => "[" + l.id + "] " + l.title).join("\n") || "(ninguna)") + "\n\nLO QUE EXPLICÓ:\n" + text.slice(0, 20000) }],
  });
  const j = parseJson(out);
  if (j && j.skip) return null;
  const title = String((j && j.title) || text.split(/[.\n]/)[0]).slice(0, 120);
  const content = String((j && j.content) || text).slice(0, 12000);
  const lesson = await collection("clone_knowledge").create({
    title, content, transcript: String(transcript || (source === "audio" ? text : "")).slice(0, 20000),
    source, engine, share_agent: agent || !!(j && j.agent), active: true, scope: agent ? "agent" : "clone",
  });
  const replaced = [];
  for (const id of (j && Array.isArray(j.replaces) ? j.replaces : [])) {
    const old = current.find((l) => l.id === id);
    if (old) { await collection("clone_knowledge").update(id, { active: false, replaced_by: lesson.id }).catch(() => {}); replaced.push(old.title); }
  }
  return { ...lesson, replaced };
}

// Aprende de un audio (buffer). Transcribe y arma la lección.
async function learnAudio(buffer, mime, { target = "clone" } = {}) {
  if (!buffer || !buffer.length) throw new HttpError(400, "El audio llegó vacío.");
  const { text, engine } = await media.transcribe(buffer, mime);
  if (!text || /^\(inaudible\)$/i.test(text)) throw new HttpError(400, "No se entendió el audio.");
  return learn(text, { source: "audio", transcript: text, engine, target });
}

async function unlearn(id) {
  const l = await collection("clone_knowledge").getOne(id);
  await collection("clone_knowledge").update(id, { active: false });
  // si esta lección había reemplazado a otras, vuelven a valer
  const prev = await collection("clone_knowledge").getFullList({ filter: filter("replaced_by = {:i}", { i: id }) }).catch(() => []);
  for (const p of prev) await collection("clone_knowledge").update(p.id, { active: true, replaced_by: "" }).catch(() => {});
  return { ...l, restored: prev.map((p) => p.title) };
}

// Bloque de conocimiento para el prompt. forAgent: solo las lecciones compartidas con el agente.
async function knowledgeBlock({ forAgent = false } = {}) {
  const all = await list({ scope: forAgent ? "agent" : "clone" });
  if (!all.length) return "";
  let used = 0;
  const full = [], titles = [];
  for (const l of all) {
    const piece = "### " + l.title + "\n" + l.content;
    if (used + piece.length <= MAX_PROMPT) { full.push(piece); used += piece.length; } else titles.push(l.title);
  }
  return "\n\n" + (forAgent ? "LO QUE TE ENSEÑÓ EL EQUIPO (cumplilo como regla):" : "LO QUE TE ENSEÑÓ (tu entrenamiento; respetalo y usalo siempre):") + "\n" + full.join("\n\n") +
    (titles.length ? "\n\nOtras lecciones (buscalas con buscar_conocimiento si hacen falta): " + titles.join(" · ") : "");
}

async function search(q) {
  const items = await collection("clone_knowledge").getList(1, 8, { filter: filter("active = true && (title ~ {:q} || content ~ {:q})", { q: String(q || "").slice(0, 80) }), sort: "-created" }).catch(() => ({ items: [] }));
  return items.items.map((l) => ({ id: l.id, title: l.title, content: l.content }));
}

// "aprendé que…", "entrená esto", "quiero que aprendas…" al principio del mensaje
const TRAIN_RE = /^\s*(?:🎤\s*)?(?:che,?\s*)?(?:aprend[eé]|entren[aá]|anot[aá] (?:esto|que)|quiero que aprendas|para que aprendas|lecci[oó]n:?)/i;

/* ---------- Entrevista: la IA pregunta como un cliente para descubrir lo que el agente no sabe ---------- */
const QUIZ_TOPICS = [
  "precio y formas de pago", "una objeción de precio (\"está caro\")", "meses sin intereses o financiamiento", "qué incluye el temario",
  "requisitos para inscribirse (edad, experiencia, estudios)", "cómo es el examen y si se puede reprobar", "validez internacional del certificado",
  "cuánto tiempo dura y cuántas horas por semana", "si es en línea o presencial", "qué pasa después de certificarse (trabajo, ingresos)",
  "comparación con otra certificación o con una licenciatura", "un alumno que tiene un problema con el campus", "facturación",
  "promociones vigentes y hasta cuándo", "alguien que duda y dice \"lo voy a pensar\"", "nutrición o especialidades", "devoluciones o garantías",
  "alguien que no hace ejercicio y quiere empezar", "horarios de atención", "una pregunta rara o fuera de tema",
];
const QUIZ_PROMPT = `Ayudás a entrenar al agente que atiende por WhatsApp a los contactos de InnovaFit (certificaciones ISSA para entrenadores personales y campus online).
Inventá UNA pregunta realista que podría mandar un cliente por WhatsApp, sobre el tema indicado, que el agente probablemente NO sepa responder bien con lo que ya sabe (mirá el catálogo y las lecciones que te paso: buscá huecos, casos borde, detalles que falten). Escribila como la escribiría un cliente mexicano real (informal, a veces con faltas o sin signos). No repitas preguntas ya hechas.
Respondé SOLO con JSON: {"question": "...", "topic": "tema corto", "why": "en una frase, qué hueco del conocimiento busca cubrir"}`;

async function quizQuestion() {
  const [catalog, lessons, recent, asked] = await Promise.all([
    require("./context").catalog().catch(() => ""),
    list({ scope: "agent" }),
    collection("wa_messages").getList(1, 30, { filter: "dir = 'in' && text != ''", sort: "-at", fields: "text" }).then((r) => r.items.map((m) => m.text)).catch(() => []),
    getSetting("agent_quiz_recent", []).then((x) => x || []),
  ]);
  const topic = QUIZ_TOPICS[Math.floor(Math.random() * QUIZ_TOPICS.length)];
  const ai = await activeAI("whatsapp");
  const out = await ask(ai, {
    system: QUIZ_PROMPT,
    messages: [{ role: "user", content: "TEMA: " + topic +
      "\n\nCATÁLOGO ACTUAL:\n" + String(catalog).slice(0, 6000) +
      "\n\nLECCIONES QUE YA TIENE:\n" + (lessons.map((l) => "- " + l.title).join("\n") || "(ninguna)") +
      (recent.length ? "\n\nMENSAJES REALES RECIENTES DE CLIENTES (para inspirarte en cómo escriben):\n" + recent.slice(0, 20).map((t) => "- " + String(t).slice(0, 160)).join("\n") : "") +
      "\n\nPREGUNTAS YA HECHAS (no las repitas):\n" + (asked.slice(-25).map((q) => "- " + q).join("\n") || "(ninguna)") }],
  });
  const j = parseJson(out) || {};
  const question = String(j.question || "").trim().slice(0, 400);
  if (!question) throw new HttpError(502, "La IA no armó una pregunta. Probá de nuevo.");
  await setSetting("agent_quiz_recent", [...asked, question].slice(-40));
  return { question, topic: String(j.topic || topic).slice(0, 60), why: String(j.why || "").slice(0, 240) };
}

// La respuesta del dueño (o su aprobación) a una pregunta de la entrevista → lección del agente.
function quizLesson({ question, current, answer, approved, source = "texto" }) {
  const q = String(question || "").slice(0, 400);
  if (approved) return learn(`Un cliente preguntó: "${q}"\nEsta respuesta está APROBADA por el dueño como correcta; respondé en esta línea:\n${String(current || "").slice(0, 2000)}`, { target: "agent", source: "texto" });
  return learn(`Un cliente preguntó: "${q}"\n` + (current ? `El agente iba a responder: "${String(current).slice(0, 1500)}"\n` : "") + `El dueño explicó cómo hay que responder (esto manda):\n${String(answer || "").slice(0, 8000)}`, { target: "agent", source: source === "audio" ? "audio" : "texto", transcript: source === "audio" ? String(answer || "") : "" });
}

module.exports = { getTraining, setTraining, list, learn, learnAudio, unlearn, knowledgeBlock, search, TRAIN_RE, quizQuestion, quizLesson };
