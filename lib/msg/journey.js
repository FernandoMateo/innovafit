// Recorrido aprobado por InnovaFit para atender a un prospecto:
//  1. Bienvenida de Giselle (opción 1 o 2, en texto o nota de voz).
//  2. Identificar la necesidad interpretando lo que dice (sin cuestionario).
//  3. Presentar el programa: audio de los módulos 1 a 5 y después audio de los módulos 6 a 10.
//  4. Mandar el PDF oficial de Personal Trainer (siempre después de los dos audios).
//  5. Seguimiento comercial: dudas, beneficios, precios vigentes e inscripción.
// La bienvenida y el material los manda el sistema con los textos aprobados (no los improvisa la IA).
const crypto = require("crypto");
const { collection, filter, sleep, HttpError } = require("./db");
const { getSetting, setSetting } = require("./store");
const { PUBLIC_URL } = require("./config");

const WELCOME = {
  "1": `Hola, ¿cómo estás? Te saluda Giselle del equipo de InnovaFit.

*Conviértete en un entrenador profesional.*

Ser entrenador requiere mucho más que conocer ejercicios. Necesitas dominar la técnica, evaluar a tus clientes, planificar rutinas, dosificar cargas y conseguir resultados de manera segura.

Con InnovaFit podrás desarrollar estas habilidades mediante nuestra certificación internacional acreditada ante la NCCA.

¿En qué etapa te encuentras? ¿Quieres comenzar como entrenador? ¿Ya trabajas con clientes o buscas profesionalizar tu experiencia?`,
  "2": `¡Bienvenido a InnovaFit by ISSA! Actualmente tenemos promociones navideñas y será un placer brindarte información personalizada.

Sabemos que tu tiempo es importante y queremos compartirte información que realmente se adapte a tus metas y objetivos.

Cuéntame un poco de ti: ¿Ya eres entrenador personal? ¿Tienes clientes entrenando? ¿Cuentas con experiencia profesional o buscas iniciar una carrera en el mundo del fitness?

En InnovaFit podemos ayudarte a dar el siguiente paso en tu desarrollo profesional.`,
};

const DEFAULT_JOURNEY = {
  welcome: { enabled: true, option: "1", format: "text", text1: WELCOME["1"], text2: WELCOME["2"] }, // option: 1 | 2 | alternar · format: text | voice
  program: { enabled: true, audio1: "", audio2: "", pdf: true, auto: false },
};

function journeyConfig(cfg) {
  const j = (cfg && cfg.journey) || {};
  return {
    welcome: { ...DEFAULT_JOURNEY.welcome, ...(j.welcome || {}) },
    program: { ...DEFAULT_JOURNEY.program, ...(j.program || {}) },
  };
}

const state = (conv) => (conv && conv.journey && typeof conv.journey === "object" ? conv.journey : {});
async function setState(conv, patch) {
  const next = { ...state(conv), ...patch };
  conv.journey = next;
  if (conv.id !== "preview") await collection("wa_conversations").update(conv.id, { journey: next }).catch((e) => console.error("[recorrido] estado:", e.message));
  return next;
}

/* ---------- 1. Bienvenida ---------- */
// Opción para esta charla: la fija del panel, o alternando 1 y 2 (mitad y mitad, para comparar).
async function pickOption(w) {
  if (w.option === "1" || w.option === "2") return w.option;
  const n = ((await getSetting("welcome_counter", 0)) || 0) + 1;
  await setSetting("welcome_counter", n);
  return n % 2 ? "1" : "2";
}
const welcomeText = (w, opt) => String((opt === "2" ? w.text2 : w.text1) || WELCOME[opt]).trim();

// ¿Hay que mandarle la bienvenida? Solo en charlas que todavía no recibieron nada nuestro.
async function needsWelcome(conv, cfg) {
  const w = journeyConfig(cfg).welcome;
  if (!w.enabled || state(conv).welcome) return false;
  const out = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && dir = 'out'", { c: conv.id }), fields: "id" }).catch(() => ({ totalItems: 1 }));
  return !out.totalItems;
}

async function sendWelcome(conv, cfg, { via = "agent" } = {}) {
  const wa = require("./whatsapp");
  const w = journeyConfig(cfg).welcome;
  const option = await pickOption(w);
  const text = welcomeText(w, option);
  let format = w.format === "voice" && conv.platform !== "instagram" ? "voice" : "text";
  if (format === "voice") {
    try {
      // la voz lee el texto sin los asteriscos; ISSA se pronuncia con el diccionario de la voz
      await wa.sendVoiceMessage(conv, text.replace(/\*/g, ""), { ...cfg.voice, maxChars: 1500 }, { via });
    } catch (e) {
      console.error("[recorrido] bienvenida en voz:", e.message);
      format = "text";
    }
  }
  // en texto va como un solo mensaje, tal cual fue aprobado (con sus párrafos)
  if (format === "text") await wa.sendMessage(conv, text, { via });
  await setState(conv, { welcome: { option, format, at: new Date().toISOString() } });
  return { option, format, text };
}

/* ---------- 3 y 4. Programa: dos audios y el PDF ---------- */
const sha = (s) => crypto.createHash("sha1").update(s).digest("hex");
const fileUrl = (r) => (r && r.file ? PUBLIC_URL + "/pb/api/files/" + r.collectionId + "/" + r.id + "/" + encodeURIComponent(r.file) : "");
const asset = (key) => collection("wa_assets").getFirstListItem(filter("key = {:k}", { k: key })).catch(() => null);

async function saveAsset(key, buffer, filename, mime, data = {}) {
  const { pb } = require("../pb");
  const form = new FormData();
  form.append("key", key);
  for (const [k, v] of Object.entries(data)) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
  form.append("file", new Blob([buffer], { type: mime }), filename);
  const cur = await asset(key);
  return cur
    ? pb("/api/collections/wa_assets/records/" + cur.id, { method: "PATCH", form })
    : pb("/api/collections/wa_assets/records", { method: "POST", form });
}

const wordsOf = (t) => String(t || "").trim().split(/\s+/).filter(Boolean).length;
// Duración estimada de una nota de voz (unas 150 palabras por minuto).
const secondsOf = (t) => Math.round((wordsOf(require("./media").stripTags(t)) / 150) * 60);

// Audio de la explicación ya generado (se guarda y se reutiliza mientras no cambien el guion ni la voz).
async function programAudio(n, script, voice) {
  const media = require("./media");
  const key = "program_audio" + n;
  const hash = sha(JSON.stringify([script, voice.voiceId, voice.model, voice.mood, voice.say || {}, media.SAY_DEFAULT]));
  const cur = await asset(key);
  if (cur && cur.hash === hash && cur.file) return { url: fileUrl(cur), cached: true };
  const a = await media.speech(script, { ...voice, maxChars: 4000 }, { ogg: true });
  if (!a) throw new HttpError(409, "Falta la clave de ElevenLabs u OpenAI para generar los audios del programa.");
  const rec = await saveAsset(key, a.buffer, "programa-modulos-" + (n === 1 ? "1-5" : "6-10") + ".ogg", "audio/ogg", { hash, name: n === 1 ? "Módulos 1 al 5" : "Módulos 6 al 10", meta: { engine: a.engine, seconds: secondsOf(script), at: new Date().toISOString() } });
  return { url: fileUrl(rec), cached: false };
}

// Genera (o deja listos) los dos audios apenas se guardan los guiones, para que en la charla salgan al instante.
async function warmProgram(cfg) {
  const p = journeyConfig(cfg).program;
  if (!p.enabled) return;
  for (const [n, s] of [[1, p.audio1], [2, p.audio2]]) {
    if (String(s || "").trim()) await programAudio(n, s, cfg.voice).catch((e) => console.error("[recorrido] audio " + n + ":", e.message));
  }
}

const pdfAsset = () => asset("program_pdf");

// ¿Se puede presentar el programa? (guiones cargados)
const programReady = (cfg) => { const p = journeyConfig(cfg).program; return p.enabled && !!String(p.audio1 || "").trim() && !!String(p.audio2 || "").trim(); };

// Manda, en este orden: audio módulos 1-5 → audio módulos 6-10 → PDF. Devuelve lo que se mandó.
async function presentProgram(conv, cfg, { via = "agent", resend = false } = {}) {
  const p = journeyConfig(cfg).program;
  if (!programReady(cfg)) return { error: "Todavía no están cargados los guiones de los audios del programa: explicá el programa en un mensaje corto y avisá al equipo." };
  if (state(conv).program && !resend) return { error: "Ya le mandaste los dos audios y el PDF. No los repitas: seguí con sus dudas." };
  const pdf = p.pdf ? await pdfAsset() : null;
  if (conv.id === "preview") {
    return { ok: true, preview: true, sent: ["audio1", "audio2", ...(pdf ? ["pdf"] : [])], nota: "(prueba: no se envía) Se mandarían el audio de los módulos 1 al 5, el de los módulos 6 al 10" + (pdf ? " y el PDF oficial" : "") + ". Ahora escribí un mensaje corto para seguir con sus dudas (no repitas lo de los audios)." };
  }
  const wa = require("./whatsapp");
  const z = require("./zernio");
  const auto = require("./automation");
  const account = conv.account || ((conv.platform === "instagram" ? await wa.igAccount() : await wa.waAccount()) || {}).id;
  const sent = [];
  for (const [n, script] of [[1, p.audio1], [2, p.audio2]]) {
    let ok = false;
    if (conv.platform !== "instagram") {
      try {
        const { url } = await programAudio(n, script, cfg.voice);
        const r = await z.sendVoice(conv.zid, account, url, "program-" + conv.id + "-" + n + "-" + Date.now());
        await wa.saveMessage(conv, { zid: r.messageId || "", dir: "out", text: require("./media").stripTags(script).slice(0, 8000), via, status: "sent", attachments: [{ type: "audio", url, mime: "audio/ogg", name: "", voice: true }] });
        ok = true;
      } catch (e) { console.error("[recorrido] audio " + n + ":", e.message); }
    }
    // sin voz (Instagram o falló ElevenLabs): va el mismo contenido en texto para no dejarlo sin la explicación
    if (!ok) await auto.sendSplit(conv, require("./media").stripTags(script), { via });
    sent.push("audio" + n + (ok ? "" : " (texto)"));
    await sleep(4000); // que lleguen en orden
  }
  if (pdf && pdf.file) {
    const url = fileUrl(pdf);
    try {
      if (conv.platform === "instagram") await wa.sendMessage(conv, "Aquí tienes el PDF oficial del programa: " + url, { via });
      else {
        const r = await z.sendAttachment(conv.zid, account, url, "document", { idempotency: "program-pdf-" + conv.id + "-" + Date.now() });
        await wa.saveMessage(conv, { zid: r.messageId || "", dir: "out", text: "", via, status: "sent", attachments: [{ type: "document", url, mime: "application/pdf", name: pdf.name || pdf.file }] });
      }
      sent.push("pdf");
    } catch (e) { console.error("[recorrido] PDF:", e.message); sent.push("pdf (falló: " + e.message.slice(0, 80) + ")"); }
  }
  await setState(conv, { program: { at: new Date().toISOString(), sent } });
  return { ok: true, sent, nota: "Ya se mandaron, en orden, el audio de los módulos 1 al 5, el de los módulos 6 al 10" + (sent.includes("pdf") ? " y el PDF oficial" : "") + ". Ahora escribí UN mensaje corto para seguir: preguntale si le quedó alguna duda o qué le gustaría saber (precios, fechas, formas de pago). No repitas lo que dicen los audios." };
}

// Arma los dos guiones desde lo que ya sabe el agente (lecciones, documentos y catálogo), sin
// inventar ni quitar contenido. El equipo los revisa en el panel.
const DRAFT_PROMPT = `Sos el editor de los audios de WhatsApp de InnovaFit (certificación ISSA de Entrenador Personal).
Te paso todo lo que el agente sabe del programa. Armá DOS guiones para notas de voz, leídos por Giselle, asesora de InnovaFit:
- audio1: la explicación de los MÓDULOS 1 AL 5 (unas 150 palabras, ~1 minuto).
- audio2: la explicación de los MÓDULOS 6 AL 10 (unas 250 palabras, ~1 minuto 40 segundos).
Reglas: usá SOLO el contenido técnico y comercial que está en el material; no inventes módulos, temas, precios ni promesas; no elimines ni fusiones información (si un módulo tiene varios temas, nombralos). Podés mejorar la fluidez para que suene natural hablado: frases cortas, cercanas, en español de México. Sin emojis, viñetas ni asteriscos. Escribí ISSA tal cual. El audio1 empieza presentando que le vas a contar cómo está armado el programa; el audio2 retoma ("ahora los módulos del 6 al 10") y cierra diciendo que a continuación le mandás el PDF oficial.
Si en el material no aparecen los módulos, respondé {"missing": true}.
Respondé SOLO con JSON: {"audio1": "...", "audio2": "..."}`;

async function draftScripts() {
  const { activeAI, ask } = require("./ai");
  const training = require("./training");
  const brain = require("./brain");
  const [lessons, docs, catalog] = await Promise.all([
    training.list({ scope: "agent" }),
    brain.docs(),
    require("./context").catalog().catch(() => ""),
  ]);
  const hits = await brain.search("modulo modulos temario programa entrenador personal 1 2 3 4 5 6 7 8 9 10", { forAgent: false, limit: 12 }).catch(() => []);
  const material = [
    ...lessons.filter((l) => /m[oó]dulo|temario|programa|plan de estudio/i.test(l.title + " " + l.content)).map((l) => "### " + l.title + "\n" + l.content),
    ...docs.filter((d) => d.active && /m[oó]dulo/i.test(d.text) && d.text.length < 60000).map((d) => "=== " + d.name + " ===\n" + d.text),
    ...hits.map((h) => "[" + h.documento + "]\n" + h.texto),
  ].join("\n\n").slice(0, 60000);
  if (!material.trim()) throw new HttpError(404, "No encontré la explicación de los módulos en lo que sabe el agente (lecciones o documentos). Pegá los guiones a mano.");
  const ai = await activeAI("whatsapp");
  const out = await ask(ai, { system: DRAFT_PROMPT, messages: [{ role: "user", content: "MATERIAL:\n" + material + "\n\nCATÁLOGO:\n" + String(catalog).slice(0, 4000) }] });
  const m = String(out || "").match(/\{[\s\S]*\}/);
  let j = {};
  try { j = m ? JSON.parse(m[0]) : {}; } catch {}
  if (j.missing || !j.audio1 || !j.audio2) throw new HttpError(404, "En lo que sabe el agente no aparece la explicación de los módulos 1 a 10. Pegá los guiones a mano.");
  return { audio1: String(j.audio1).trim(), audio2: String(j.audio2).trim(), seconds1: secondsOf(j.audio1), seconds2: secondsOf(j.audio2) };
}

/* ---------- 2 y 5. Reglas para la IA ---------- */
function flowRules(cfg, conv) {
  const j = journeyConfig(cfg);
  const st = state(conv);
  const ready = programReady(cfg) && !conv._noTools;
  const w = st.welcome ? welcomeText(j.welcome, st.welcome.option) : "";
  return `
RECORRIDO APROBADO POR INNOVAFIT (manda sobre cualquier lección, regla o bienvenida anterior que diga otra cosa):
Etapa 1 · Bienvenida: ${st.welcome ? "YA SE ENVIÓ esta bienvenida (no la repitas, no te vuelvas a presentar ni uses otra bienvenida vieja):\n«" + w.replace(/\n+/g, " ") + "»" : j.welcome.enabled ? "la manda el sistema con el texto aprobado; no escribas otra bienvenida ni otro saludo de presentación." : "saludá breve como Giselle del equipo de InnovaFit."}
Etapa 2 · Necesidad: interpretá la intención y el contexto de lo que escribe. NO es un cuestionario. Si ya dijo lo que necesita, avanzá al siguiente paso:
- "Solamente quiero información" / "quiero info" / "cómo es el curso" → ${ready ? "presentá el programa de inmediato con presentar_programa" : "dale directamente la información del programa"} (sin preguntarle antes si es entrenador).
- "Quiero conocer los precios" / "cuánto cuesta" → dale ya los precios y promociones vigentes del catálogo${ready && !st.program ? " y ofrecele mandarle la explicación del programa en dos audios cortos" : ""}.
- "No soy entrenador" → aceptalo y seguí; nunca le vuelvas a preguntar si es entrenador.
- "Estoy empezando desde cero" → explicá pensando en alguien que quiere iniciar (sin experiencia previa, cómo lo acompaña la certificación).
- "Ya tengo clientes" / ya entrena → orientá a la profesionalización y la certificación internacional (respaldo NCCA, más confianza y mejores resultados con sus clientes).
- Si responde a la pregunta de la bienvenida (en qué etapa está), eso ya es la respuesta: avanzá a presentar el programa adaptado a su caso.
- Nunca repitas una pregunta que ya hiciste o que ya contestó (mirá todo el historial y la ficha). Como mucho UNA pregunta por mensaje, y solo si de verdad la necesitás para avanzar.
Etapa 3 y 4 · Programa y material: ${ready ? (st.program ? "YA SE ENVIARON los dos audios y el PDF: no los vuelvas a mandar salvo que lo pida (presentar_programa con reenviar)." : "usá presentar_programa: manda el audio de los módulos 1 al 5, después el de los módulos 6 al 10 y al final el PDF oficial de Personal Trainer, en ese orden. No expliques los módulos vos por escrito antes ni mandes el PDF por separado.") : "explicá el programa con lo que sabés, corto."}
Etapa 5 · Seguimiento comercial: resolvé dudas, explicá beneficios y condiciones vigentes, detectá si quiere comprar y acompañalo a inscribirse. Conversación natural y orientada a la inscripción, sin respuestas repetitivas.
`;
}

/* ---------- Correcciones únicas al publicar ---------- */
// Desactiva las bienvenidas anteriores para que no compitan con la aprobada: flujos de "primer
// mensaje" que contestan y lecciones del agente que son una bienvenida. Queda registro para deshacerlo.
async function migrate() {
  if (await getSetting("journey_migration_v1", null)) return;
  const done = { at: new Date().toISOString(), flows: [], lessons: [], name: false };
  const flows = await collection("wa_flows").getFullList({ filter: "enabled = true" }).catch(() => []);
  for (const f of flows) {
    const t = f.trigger || {};
    const replies = (f.steps || []).some((s) => s.type === "send" || s.type === "ai_reply");
    if (t.type === "first_message" && replies) {
      await collection("wa_flows").update(f.id, { enabled: false, description: ("[Desactivado: lo reemplaza la bienvenida aprobada] " + (f.description || "")).slice(0, 400) }).catch(() => {});
      done.flows.push({ id: f.id, name: f.name });
    }
  }
  const lessons = await collection("clone_knowledge").getFullList({ filter: "active = true && (scope = 'agent' || share_agent = true)" }).catch(() => []);
  for (const l of lessons) {
    if (/bienvenida|saludo inicial|mensaje inicial|primer mensaje|c[oó]mo saludar|presentaci[oó]n inicial/i.test(l.title || "")) {
      await collection("clone_knowledge").update(l.id, { active: false }).catch(() => {});
      done.lessons.push({ id: l.id, title: l.title });
    }
  }
  const saved = (await getSetting("wa_agent", null)) || null;
  if (saved && (!saved.name || saved.name === "el asistente de InnovaFit")) {
    await setSetting("wa_agent", { ...saved, name: "Giselle, del equipo de InnovaFit" });
    done.name = true;
  }
  await setSetting("journey_migration_v1", done);
  if (done.flows.length || done.lessons.length) console.log("[recorrido] bienvenidas anteriores desactivadas:", JSON.stringify(done));
}

module.exports = {
  WELCOME, DEFAULT_JOURNEY, journeyConfig, state, setState, needsWelcome, sendWelcome, welcomeText, pickOption,
  programReady, presentProgram, programAudio, warmProgram, pdfAsset, saveAsset, fileUrl, draftScripts, secondsOf, flowRules, migrate,
};
