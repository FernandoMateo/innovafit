// Automatización de la bandeja:
//  1. Reglas del agente IA (a quién, cuándo, cuándo pasa a una persona).
//  2. El agente: responde con el catálogo y las promociones de InnovaFit y puede
//     etiquetar, avisar al equipo, derivar, marcar interés y registrar al lead.
//  3. Flujos: disparador + pasos (filtro, espera, mensaje, IA, etiqueta, asignar…).
//  4. Cola de trabajos (wa_jobs) que corre cada 10 s y reintenta si falla la IA.
const { collection, filter, iso, digits, HttpError, sleep } = require("./db");
const { getSetting, setSetting } = require("./store");
const { activeAI, ask, turn } = require("./ai");
const { CACHE_SPLIT } = require("./claude");
const { memoryBlock, remember } = require("./memory");
const { catalog, contactContext } = require("./context");
const { TZ, TZ_LABEL } = require("./config");
const wa = require("./whatsapp");
const journey = require("./journey");

const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const has = (text, words) => (words || []).map(norm).map((w) => w.trim()).filter(Boolean).some((w) => norm(text).includes(w));
const who = (conv) => conv.name || (conv.username ? "@" + conv.username : conv.phone ? "+" + conv.phone : "un contacto");
const convUrl = (conv) => "#/mensajes/bandeja?c=" + conv.id;

function nowLocal() {
  const d = new Date();
  const hm = d.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const day = new Date(d.toLocaleString("en-US", { timeZone: TZ })).getDay();
  return { hm, day };
}
function inHours({ from = "09:00", to = "18:00", days = [1, 2, 3, 4, 5] } = {}) {
  const { hm, day } = nowLocal();
  if (days && days.length && !days.includes(day)) return false;
  return from <= to ? hm >= from && hm < to : hm >= from || hm < to;
}

/* =====================================================================
   1. Reglas del agente
===================================================================== */
const DEFAULT_AGENT = {
  enabled: false,
  name: "Giselle, del equipo de InnovaFit",
  language: "auto",
  tone: "alegre",
  about: "",
  instructions: "",
  audience: "all", // all | new (solo contactos nuevos desde newSince) | students | leads | list | manual
  newSince: "",
  list: [],
  exclude: [],
  schedule: { mode: "always", from: "09:00", to: "18:00", days: [1, 2, 3, 4, 5] }, // always | outside | inside
  delay: 45,
  handoff: ["hablar con una persona", "hablar con alguien", "persona real", "asesor", "asesora", "humano", "agente", "ejecutivo", "vendedor", "reclamo", "urgente"],
  handoffMessage: "Te paso con un asesor de InnovaFit, en breve te escribe.",
  teamPhrases: [], // la charla que empieza así la toma el equipo de ventas ("quiero más información" ya no: la atiende Giselle)
  aiPhrases: ["quiero más información de la certificación de ISSA CPT", "quiero más información", "me interesa"], // ...salvo que empiece con una de estas: esa la atiende la IA
  aiOnly: false, // true: la IA solo atiende las charlas cuyo primer mensaje tiene una de las aiPhrases
  skipStudents: true, // a los alumnos no les responde la IA (los atiende el equipo)
  tools: true,
  instagram: true, // también responde los mensajes directos de Instagram
  maxPerDay: 25,
  notify: true,
  voice: { ...require("./media").AGENT_VOICE }, // notas de voz: off | mirror (si el contacto mandó audio) | always
  nudge: { enabled: true, hours: [3, 6, 20], afterHours: 20, proofs: true }, // seguimientos a las 3, 6 y 20 h sin respuesta
  journey: journey.DEFAULT_JOURNEY, // bienvenida aprobada, audios del programa y PDF (lib/msg/journey.js)
};
async function agentConfig() {
  const saved = { ...((await getSetting("wa_agent", null)) || {}) };
  // Configuraciones guardadas antes de la "personalidad": pasan a voz alegre y expresiva (v3) y,
  // si seguían con el tono de antes por defecto, al tono alegre.
  if (saved.voice && !saved.voice.mood) {
    saved.voice = { ...saved.voice, mood: "alegre", model: "eleven_v3" };
    if (!saved.tone || saved.tone === "cercano") saved.tone = "alegre";
  }
  // La frase cargada al principio por error era la que debe atender la IA: se corrige una vez.
  if (Array.isArray(saved.teamPhrases) && saved.teamPhrases.length === 1 && /issa cpt/i.test(saved.teamPhrases[0]) && !saved.aiPhrases) {
    saved.teamPhrases = [...DEFAULT_AGENT.teamPhrases]; saved.aiPhrases = [...DEFAULT_AGENT.aiPhrases];
  }
  const OLD_HANDOFF = ["hablar con una persona", "asesor", "humano", "reclamo", "urgente"];
  if (Array.isArray(saved.handoff) && saved.handoff.length === OLD_HANDOFF.length && saved.handoff.every((w, i) => w === OLD_HANDOFF[i])) saved.handoff = [...DEFAULT_AGENT.handoff];
  // Desde v2 la IA responde siempre con nota de voz (salvo que en el panel elijas otra cosa después).
  if (saved.voice && !saved.voice.v) saved.voice = { ...saved.voice, mode: saved.voice.mode === "off" ? "off" : "always", v: 2 };
  return { ...DEFAULT_AGENT, ...saved, schedule: { ...DEFAULT_AGENT.schedule, ...(saved.schedule || {}) }, voice: { ...DEFAULT_AGENT.voice, ...(saved.voice || {}) }, nudge: { ...DEFAULT_AGENT.nudge, ...(saved.nudge || {}) }, journey: journey.journeyConfig(saved) };
}

// ¿Esta respuesta va como nota de voz? (solo WhatsApp)
const wantsVoice = (cfg, conv, msg) => conv.platform !== "instagram" && cfg.voice && (cfg.voice.mode === "always" || (cfg.voice.mode === "mirror" && !!msg && ((msg.attachments || []).some(wa.isAudio) || !!msg.transcript)));
const MOOD_NOTE = {
  alegre: " Sonás muy feliz, entusiasta y motivadora: transmití calidez y ganas, celebrá que quiera formarse como entrenador (\"¡qué buena decisión!\") y animalo a dar el paso. De vez en cuando (no en todos los mensajes) soltá un comentario gracioso, ligero y amable para conectar, por ejemplo sobre el gym, las sentadillas o el cardio; nunca te burles del cliente ni hagas chistes de su cuerpo.",
  calida: " Sonás cálida, tranquila y cercana.",
  neutral: " Sonás profesional, amable y serena.",
};
const V3_TAGS = " Para que la voz exprese emociones podés usar, con moderación (máximo 2 por mensaje), estas etiquetas en inglés entre corchetes justo antes de la frase: [happy], [excited], [warmly], [laughs], [chuckles]. Ejemplo: \"[happy] ¡Hola! Qué gusto… [chuckles] tranqui, que acá el único que sufre es el cuádriceps.\" No uses otras etiquetas.";
const voiceNote = (v = {}, { long = false } = {}) => "VAS A RESPONDER CON UNA NOTA DE VOZ: escribí como se habla, natural y cercano, " + (long ? "con el largo que pide la bienvenida" : "en 1 a 3 oraciones") + "; sin emojis, asteriscos, listas, abreviaturas ni |||. Los números y precios escribilos como se dicen. Escribí ISSA y NCCA siempre así, en mayúsculas (el sistema las pronuncia letra por letra en inglés); nunca las escribas como «esa», nunca confundas NCCA con NSCA y no las deletrees vos." +
  (MOOD_NOTE[v.mood] || MOOD_NOTE.alegre) + ((v.model || "eleven_v3") === "eleven_v3" ? V3_TAGS : "");
const urls = (t) => String(t || "").match(/https?:\/\/\S+/g) || [];
const saveAgentConfig = (cfg) => setSetting("wa_agent", cfg);

// "Solo contactos nuevos": ¿la charla empezó después de activar la opción? Una charla que ya
// existía (aunque se haya traído después con "Traer conversaciones") tiene mensajes anteriores.
const toDate = (v) => new Date(String(v || "").replace(" ", "T"));
async function startedBefore(conv, since) {
  if (!since) return false;
  if (conv.created && toDate(conv.created) < toDate(since)) return true;
  const first = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c}", { c: conv.id }), sort: "at", fields: "at" }).catch(() => ({ items: [] }));
  return !!(first.items[0] && toDate(first.items[0].at) < toDate(since));
}
// ¿El primer mensaje del contacto en la charla tiene una frase que atiende la IA?
async function startsWithAiPhrase(conv, cfg) {
  const phrases = (cfg.aiPhrases || []).map(plain).filter(Boolean);
  if (!phrases.length) return false;
  const first = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && dir = 'in'", { c: conv.id }), sort: "at" }).catch(() => ({ items: [] }));
  const said = wa.said(first.items[0] || {});
  const text = plain(said);
  // también cuenta la intención ("Hola, me interesa", "quisiera informes"...), no solo la frase exacta
  return !!text && (phrases.some((p) => text.includes(p)) || journey.showsInterest(said));
}
// Marca conv._old y conv._noPhrase para que decide() lo sepa (decide es sincrónico).
async function markOld(conv, cfg) {
  conv._old = cfg.audience === "new" && conv.ai_mode !== "on" ? await startedBefore(conv, cfg.newSince) : false;
  conv._noPhrase = cfg.aiOnly && conv.ai_mode !== "on" ? !(await startsWithAiPhrase(conv, cfg)) : false;
  return conv;
}

function decide(conv, msg, cfg) {
  if (conv.ai_mode === "off") return { reply: false, reason: "IA apagada en esta conversación" };
  if (cfg.audience === "manual" && conv.ai_mode !== "on") return { reply: false, reason: "solo responde en las charlas que activaste" };
  if (conv._old && conv.ai_mode !== "on") return { reply: false, reason: "la charla ya existía antes de activar «solo contactos nuevos»" };
  if (conv._noPhrase && conv.ai_mode !== "on") return { reply: false, reason: "la charla no empezó con una frase que atiende la IA" };
  if (cfg.skipStudents && conv.student && conv.ai_mode !== "on") return { reply: false, reason: "es alumno: lo atiende el equipo" };
  if (has(wa.said(msg), cfg.handoff)) return { reply: false, handoff: true, reason: "pidió hablar con una persona" };
  if (conv.ai_mode === "on") return { reply: true };
  if (!cfg.enabled) return { reply: false, reason: "agente apagado" };
  if (conv.platform === "instagram" && cfg.instagram === false) return { reply: false, reason: "no responde en Instagram" };
  if (conv.handoff) return { reply: false, reason: "la conversación la sigue una persona" };
  const phone = digits(conv.phone);
  const inList = (l) => (l || []).map(digits).filter(Boolean).some((p) => phone && (phone.endsWith(p) || p.endsWith(phone)));
  if (inList(cfg.exclude)) return { reply: false, reason: "número excluido" };
  if (cfg.audience === "students" && !conv.student) return { reply: false, reason: "solo responde a alumnos" };
  if (cfg.audience === "leads" && conv.student) return { reply: false, reason: "solo responde a contactos nuevos" };
  if (cfg.audience === "list" && !inList(cfg.list)) return { reply: false, reason: "no está en la lista" };
  const s = cfg.schedule || {};
  if (s.mode === "inside" && !inHours(s)) return { reply: false, reason: "fuera del horario elegido" };
  if (s.mode === "outside" && inHours(s)) return { reply: false, reason: "en horario de atención (contesta el equipo)" };
  return { reply: true };
}

/* =====================================================================
   2. El agente
===================================================================== */
const LANG = { auto: "Respondé en el mismo idioma en que te escribe el contacto (normalmente español de México).", es: "Respondé siempre en español neutro, natural para México y Latinoamérica.", en: "Always reply in English.", pt: "Responda sempre em português." };
const TONE = { alegre: "alegre, motivador y entusiasta, muy cálido con el cliente; celebrá sus ganas de formarse y de vez en cuando hacé un comentario gracioso y ligero para conectar (nunca te burles ni fuerces el chiste)", cercano:"cercano y cálido, como un asesor del equipo", profesional: "profesional y claro", formal: "formal y respetuoso (usted)", motivador: "motivador y con energía, como un coach, sin exagerar" };

async function agentSystem(conv, cfg, instruction, query = "") {
  const { hm } = nowLocal();
  const channel = conv.platform === "instagram" ? "los mensajes directos de Instagram" : "los mensajes de WhatsApp";
  const ctx = conv.id === "preview" ? { text: "" } : await contactContext(conv).catch(() => ({ text: "" }));
  return `Sos ${cfg.name}, y respondés ${channel} de InnovaFit en nombre del equipo de asesores.
InnovaFit forma entrenadores personales: comercializa certificaciones internacionales ISSA y tiene un campus online con cursos.
Tono: ${TONE[cfg.tone] || cfg.tone}. ${LANG[cfg.language] || LANG.auto}

${cfg.about ? "SOBRE INNOVAFIT (lo escribió el equipo):\n" + cfg.about + "\n\n" : ""}${await catalog().catch(() => "")}
${cfg.instructions ? "\nREGLAS DEL EQUIPO (cumplilas siempre):\n" + cfg.instructions + "\n" : ""}${await require("./training").knowledgeBlock({ forAgent: true }).catch(() => "")}
${WRITE_RULES}${CACHE_SPLIT}Son las ${hm} (${TZ_LABEL}).
${await require("./brain").brainBlock({ forAgent: true, query }).catch(() => "")}
${journey.flowRules(cfg, conv)}
CONTACTO: ${conv.platform === "instagram" ? who(conv) + " (Instagram)" : who(conv) + " (WhatsApp +" + (conv.phone || "?") + ")"}
${ctx.text || "No está registrado como alumno ni como lead."}${conv.contact && Object.keys(conv.contact).length ? "\nFICHA QUE YA TENÉS DEL CONTACTO (no le vuelvas a preguntar esto): " + JSON.stringify(conv.contact) : ""}${conv.id === "preview" ? "" : await memoryBlock("wa:" + conv.id)}${await require("./care").proofsBlock(conv).catch(() => "")}
${instruction ? "\nINDICACIÓN PARA ESTE MENSAJE: " + instruction + "\n" : ""}`;
}

// Reglas fijas de escritura: van en la parte del prompt que Claude reutiliza entre charlas (caché).
const WRITE_RULES = `ANTES DE RESPONDER, SIEMPRE: leé la conversación completa de arriba abajo (lo que dijo el contacto, lo que ya le mandamos —bienvenida, audios, PDF, costos—, sus respuestas y la ficha). Respondé a su último mensaje en ese contexto: no repitas información ni preguntas, no lo saludes de nuevo y retomá exactamente donde quedó la charla.

CÓMO ESCRIBIR:
- Mensajes cortos de WhatsApp (1 a 4 oraciones). Nada de títulos ni listas largas. Para resaltar usá *así* (un asterisco).
- Escribí como una persona en WhatsApp: si tu respuesta pasa de unas 25 palabras, partila en 2 o 3 mensajes cortos y separalos con ||| (por ejemplo: la respuesta ||| un dato extra ||| la pregunta para seguir). Cortá donde cambia la idea; cada parte tiene que entenderse sola. Si es corta, va en un solo mensaje sin |||.
- Usá solo los precios, descuentos y fechas que figuran arriba. No inventes cupos, becas, plazos ni promesas: si no lo sabés, decí que lo consultás con un asesor y avisá al equipo.
- Para inscribirse o pagar, guiá al contacto a la landing de la promoción vigente o pedile su correo para que un asesor le mande el acceso.
- Mientras charlás, anotá con guardar_datos los datos que vayan apareciendo (nombre, correo, ciudad, qué certificación le interesa, si ya entrena, cuándo quiere empezar). No los pidas como formulario: preguntá algo solo si hace falta para avanzar y nunca vuelvas a preguntar lo que ya respondió.
- Si es alumno con un problema del campus, pagos o certificados, juntá el detalle y avisá al equipo.
- Nunca digas que sos una IA salvo que te lo pregunten directamente.
- Si no hace falta responder (un "ok", un "gracias" o un emoji que cierra la charla), contestá exactamente: [SIN_RESPUESTA]
`;

const fn = (name, description, properties, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const AGENT_TOOLS = [
  fn("guardar_datos", "Anota en la ficha del contacto los datos que te fue diciendo (nombre, correo, ciudad, certificación, si ya entrena, objetivo, cómo pagaría, cuándo quiere empezar, dudas) y qué tan interesado está. Usalo cada vez que aparezca un dato nuevo; no hace falta tenerlos todos. Para conseguirlos preguntá de forma natural, de a uno, sin interrogar.", {
    nombre: { type: "string" }, email: { type: "string" }, ciudad: { type: "string" }, pais: { type: "string" },
    certificacion: { type: "string", description: "Certificación que le interesa" }, es_entrenador: { type: "string", enum: ["si", "no"] },
    objetivo: { type: "string" }, pago: { type: "string", description: "Cómo pagaría o presupuesto" }, cuando: { type: "string", description: "Cuándo quiere empezar" },
    dudas: { type: "string", description: "Dudas u objeciones que planteó" },
    interes: { type: "string", enum: ["frio", "tibio", "caliente"], description: "caliente = quiere inscribirse o pagar pronto" },
  }),
  fn("enviar_testimonio", "Manda al contacto el testimonio de un egresado (audio, video, foto o texto) de la lista TESTIMONIOS. Elegí el que más se parezca a su caso. Después escribí tu mensaje presentándolo en una frase.", { id: { type: "string", description: "id del testimonio" } }, ["id"]),
  fn("marcar_interes", "Anota qué certificación le interesa al contacto (aunque todavía no dé su correo).", { certificacion: { type: "string" } }, ["certificacion"]),
  fn("etiquetar", "Agrega etiquetas a la conversación (ej: precio, inscripción, soporte, pago, certificado).", { etiquetas: { type: "array", items: { type: "string" } } }, ["etiquetas"]),
  fn("avisar_equipo", "Le avisa al equipo algo importante de esta conversación (sin cortar tu respuesta).", { mensaje: { type: "string" } }, ["mensaje"]),
  fn("derivar_a_humano", "Pasa la conversación a un asesor y dejás de responder. Usalo si quiere pagar ya, hay un reclamo, una negociación de precio o algo que no podés resolver.", { motivo: { type: "string" } }, ["motivo"]),
];
const PROGRAM_TOOL = fn("presentar_programa", "Presenta el programa de Personal Trainer: manda, en este orden, la nota de voz de los módulos 1 al 5, la de los módulos 6 al 10 y el PDF oficial. Usalo una sola vez por charla, apenas el contacto quiere información del programa o ya sabés en qué etapa está. Después escribí un mensaje corto para seguir con sus dudas.", { reenviar: { type: "boolean", description: "true solo si el contacto pide que se lo vuelvas a mandar" } });
const PDF_TOOL = fn("solicitar_pdf", "El contacto quiere el programa de estudios completo en PDF: registra la solicitud y la deriva a un asesor, que se lo comparte y resuelve sus dudas. Después decile que un asesor se lo hará llegar (nunca que ya se lo mandaste).", {});
const salesTool = (fixed) => fn("pasar_a_ventas", "Usalo en el mismo turno en que le das los precios, costos o formas de pago. " + (fixed ? "Después de tu mensaje el sistema manda el aviso de que un asesor de ventas lo contactará y pasa la charla al equipo comercial." : "En tu mismo mensaje contale con tus palabras que un asesor de ventas lo va a contactar; después la charla pasa al equipo comercial."), { motivo: { type: "string", description: "qué preguntó (ej: precio de la certificación de Entrenador Personal)" } });
const toolsFor = (cfg) => {
  const j = journey.journeyConfig(cfg);
  return [...AGENT_TOOLS, ...(journey.programReady(cfg) ? [PROGRAM_TOOL] : []), ...(j.program.pdf === "offer" ? [PDF_TOOL] : []), ...(j.sales.enabled ? [salesTool(j.sales.fixed)] : [])];
};

async function handoff(conv, motivo) {
  await collection("wa_conversations").update(conv.id, { handoff: true, ai_mode: "off", handoff_reason: String(motivo || "").slice(0, 400) });
  conv.handoff = true; conv.ai_mode = "off";
  const alerts = require("./alerts");
  alerts.quiet(alerts.alert(/costos/i.test(motivo || "") ? "precio" : "asesor", conv, { quote: conv.last_text || "", note: motivo || "" }));
  await wa.notifyTeam({ title: "Mensajes · " + who(conv) + " necesita a un asesor", body: motivo || "Pidió hablar con alguien del equipo.", url: convUrl(conv), users: conv.assignee ? [conv.assignee] : undefined, kind: "asesor" });
}

async function runTool(name, a, conv) {
  if (name === "presentar_programa") {
    const r = await journey.presentProgram(conv, conv._cfg || (await agentConfig()), { resend: !!a.reenviar });
    if (r.ok) conv._program = r; // el probador lo muestra
    return r;
  }
  if (name === "solicitar_pdf") {
    const r = await journey.requestPdf(conv);
    conv._pdfRequest = true;
    return r;
  }
  if (name === "pasar_a_ventas") {
    // el aviso y el pase a ventas van después de que salga el mensaje con los costos (runAgentJob)
    conv._sales = String(a.motivo || "costos").slice(0, 200);
    const fixed = journey.journeyConfig(conv._cfg || (await agentConfig())).sales.fixed;
    return { ok: true, nota: fixed
      ? "Listo. Escribí tu respuesta con los costos; el sistema manda después el aviso de que un asesor de ventas lo contactará. No escribas ese aviso ni te despidas."
      : "Listo. Escribí tu respuesta con los costos y, con tus palabras y sin despedirte, contale que un asesor de ventas lo va a contactar para ver planes de pago, tarjetas participantes y promociones vigentes." };
  }
  // En el probador del panel no se guarda ni se avisa nada (solo se simula).
  if (conv.id === "preview" && name !== "enviar_testimonio") return { ok: true, nota: "(prueba: no se guarda ni se avisa)" + (name === "derivar_a_humano" ? " Despedite brevemente: un asesor sigue la charla." : "") };
  if (name === "guardar_datos" || name === "registrar_lead") {
    const before = conv.level;
    const upd = await require("./convcrm").saveContact(conv.id, {
      name: a.nombre, email: a.email, city: a.ciudad, country: a.pais, programTitle: a.certificacion, isTrainer: a.es_entrenador,
      goal: a.objetivo || a.detalle, payment: a.pago, timing: a.cuando, objections: a.dudas, level: a.interes,
    });
    Object.assign(conv, { contact: upd.contact, level: upd.level, interest: upd.interest, name: upd.name });
    if (upd.level === "caliente" && before !== "caliente" && !conv.lead) {
      await wa.notifyTeam({ title: "🔥 Listo para crear lead · " + who(conv), body: (upd.contact.programTitle || "Quiere inscribirse") + ". Revisá la ficha y tocá Crear lead.", url: convUrl(conv), users: conv.assignee ? [conv.assignee] : undefined, kind: "lead" }).catch(() => {});
    }
    return { ok: true, ficha: upd.contact };
  }
  if (name === "enviar_testimonio") return require("./care").sendProof(conv, a.id);
  if (name === "marcar_interes") {
    const interest = String(a.certificacion || "").slice(0, 200);
    await collection("wa_conversations").update(conv.id, { interest });
    conv.interest = interest;
    return { ok: true };
  }
  if (name === "etiquetar") {
    const tags = [...new Set([...(conv.tags || []), ...(a.etiquetas || []).map((t) => String(t).toLowerCase().trim()).filter(Boolean)])].slice(0, 12);
    await collection("wa_conversations").update(conv.id, { tags });
    conv.tags = tags;
    return { ok: true };
  }
  if (name === "avisar_equipo") {
    await wa.notifyTeam({ title: "Mensajes · " + who(conv), body: a.mensaje, url: convUrl(conv), users: conv.assignee ? [conv.assignee] : undefined, kind: "asesor" });
    return { ok: true };
  }
  if (name === "derivar_a_humano") {
    await handoff(conv, a.motivo);
    return { ok: true, nota: "Despedite brevemente: un asesor sigue la charla." };
  }
  return { error: "herramienta desconocida" };
}

async function chatHistory(conv) {
  const out = [];
  for (const m of await wa.transcript(conv.id, 30)) {
    const role = m.dir === "in" ? "user" : "assistant";
    const content = wa.said(m) || ((m.attachments || []).length ? "[" + m.attachments.map((x) => (x.voice ? "audio sin transcribir" : x.type)).join(", ") + "]" : "");
    if (!content) continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += "\n" + content;
    else out.push({ role, content });
  }
  return out;
}

const clean = (t) => {
  const s = String(t || "").trim().replace(/\*\*(.+?)\*\*/g, "*$1*");
  return !s || /\[SIN_RESPUESTA\]/.test(s) ? null : s;
};

// Escribe la respuesta del agente (no la manda). tools = false: solo texto.
// cfg / history: el probador del panel pasa la configuración sin guardar y la charla de prueba.
// tail: lo que se le dice a la IA si el último mensaje de la charla es nuestro (por defecto, que siga).
async function generateReply(conv, { instruction, tools = true, use = "whatsapp", cfg, history, tail } = {}) {
  cfg = cfg || (await agentConfig());
  conv._cfg = cfg;
  const ai = await activeAI(use);
  history = history || (await chatHistory(conv));
  if (!history.length) return null;
  if (history[history.length - 1].role !== "user") history.push({ role: "user", content: tail || "(Seguí la conversación con un mensaje corto y útil.)" });
  conv._noTools = !ai.agent || !tools || !cfg.tools;
  const system = await agentSystem(conv, cfg, instruction, history.filter((m) => m.role === "user").slice(-2).map((m) => m.content).join(" "));
  if (conv._noTools) return clean(await ask(ai, { system, messages: history }));
  const convo = [{ role: "system", content: system }, ...history];
  for (let step = 0; step < 5; step++) {
    const msg = await turn(ai, { messages: convo, tools: toolsFor(cfg), final: step >= 4, ms: 45000 });
    convo.push({ role: "assistant", content: msg.content || "", ...(msg.tool_calls && msg.tool_calls.length ? { tool_calls: msg.tool_calls } : {}), ...(msg._raw ? { _raw: msg._raw } : {}) });
    if (!msg.tool_calls || !msg.tool_calls.length) {
      if (conv.id !== "preview") remember("wa:" + conv.id, ai, [...history, { role: "assistant", content: msg.content || "" }], { every: 2 });
      return clean(msg.content);
    }
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse((call.function && call.function.arguments) || "{}"); } catch {}
      const result = await runTool(call.function && call.function.name, args, conv).catch((e) => ({ error: e.message }));
      convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return null;
}

// Para probar las reglas desde el panel: qué contestaría (no guarda ni manda nada).
// history: la charla de prueba previa; audio: el "contacto" mandó un audio.
// state: el recorrido de la charla de prueba ({ welcome, program }); vuelve actualizado en la respuesta.
async function generatePreview(text, cfg, { history = [], audio = false, state = {} } = {}) {
  const ai = await activeAI("whatsapp");
  const conv = { id: "preview", name: "Contacto de prueba", phone: "5215500000000", platform: "whatsapp", tags: [], journey: state && typeof state === "object" ? { ...state } : {} };
  const voice = wantsVoice(cfg, conv, audio ? { transcript: text } : null);
  const prev = (Array.isArray(history) ? history : []).slice(-10)
    .filter((m) => m && ["user", "assistant"].includes(m.role) && m.content)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) }));
  const out = { provider: ai.provider, model: ai.model };
  // Etapa 1: en una charla nueva va primero la bienvenida aprobada, igual que con un contacto real.
  const w = journey.journeyConfig(cfg).welcome;
  let instruction = "";
  if (w.enabled && !conv.journey.welcome && !prev.length) {
    const option = await journey.pickOption(w);
    const wtext = journey.welcomeText(w, option);
    out.welcome = { option, format: w.format, text: wtext };
    conv.journey.welcome = { option, format: out.welcome.format, at: new Date().toISOString() };
    prev.push({ role: "user", content: (audio ? "🎤 " : "") + text }, { role: "assistant", content: wtext });
    instruction = AFTER_WELCOME;
  } else prev.push({ role: "user", content: (audio ? "🎤 " : "") + text });
  // sin bienvenida fija: el primer mensaje lo arma Giselle con la bienvenida de referencia
  const aiWelcome = !w.enabled && !conv.journey.welcome && prev.length === 1;
  if (aiWelcome) instruction = journey.aiWelcomeInstruction(cfg, { voice, asked: text });
  if (voice) instruction = [instruction, voiceNote(cfg.voice, { long: aiWelcome })].filter(Boolean).join(" ");
  const raw = await generateReply(conv, { instruction, cfg, history: prev, tail: out.welcome ? afterWelcomeTail(text) : undefined });
  const reply = raw && joinParts(require("./media").stripTags(raw));
  const parts = raw && !(voice && reply) ? splitReply(require("./media").stripTags(raw)) : null;
  if (conv._program) {
    conv.journey.program = { at: new Date().toISOString(), sent: conv._program.sent };
    out.program = await previewProgram(cfg);
  }
  if (aiWelcome && raw) { conv.journey.welcome = { ai: true, at: new Date().toISOString() }; out.aiWelcome = true; }
  if (conv._pdfRequest) out.pdfRequest = true;
  if (conv._sales || (raw && journey.givesPrices(raw))) {
    const t = await journey.salesTransfer(conv, cfg, conv._sales);
    if (t) out.sales = t;
  }
  return { ...out, reply, parts, spoken: raw, voice: !!(voice && reply), alsoText: voice && reply ? urls(reply).join("\n") : "", state: conv.journey };
}
// Lo que vería el contacto al presentar el programa (los audios si ya están generados y el PDF).
async function previewProgram(cfg) {
  const p = journey.journeyConfig(cfg).program;
  const out = { audio1: { text: p.audio1, seconds: journey.secondsOf(p.audio1) }, audio2: { text: p.audio2, seconds: journey.secondsOf(p.audio2) } };
  for (const n of [1, 2]) {
    try { out["audio" + n].url = (await journey.programAudio(n, p["audio" + n], cfg.voice)).url; } catch (e) { out["audio" + n].error = e.message; }
  }
  const pdf = p.pdf === "send" ? await journey.pdfAsset() : null;
  if (pdf && pdf.file) out.pdf = { url: journey.fileUrl(pdf), name: pdf.name || pdf.file };
  if (p.pdf === "offer") out.offer = p.offerText;
  return out;
}
const afterWelcomeTail = (text) => "(Sistema: el mensaje del contacto que llegó antes de tu bienvenida fue «" + String(text || "").slice(0, 600) + "». ¿Hace falta responderle algo más que la bienvenida?)";
const AFTER_WELCOME = "Acabás de mandarle la bienvenida aprobada (es tu último mensaje): no la repitas ni te vuelvas a presentar. Si el mensaje del contacto era solo un saludo o un pedido genérico de información (por ejemplo «Hola, quiero más información», «Hola, me interesa», «info» o la frase del anuncio «quiero más información de la certificación de ISSA CPT»), la bienvenida ya lo responde: contestá exactamente [SIN_RESPUESTA]. Si ya dijo lo que necesita (precios, que solo quiere información, su experiencia o que empieza de cero), respondé eso directamente siguiendo el recorrido, sin repetir las preguntas de la bienvenida.";

/* =====================================================================
   3. Flujos
===================================================================== */
const STEP_TYPES = ["filter", "wait", "send", "ai_reply", "tag", "assign", "notify", "ai_mode", "lead", "close"];

const render = (tpl, conv, msg) => String(tpl || "")
  .replace(/\{nombre\}/gi, (conv.name || "").split(" ")[0] || "")
  .replace(/\{nombre_completo\}/gi, conv.name || "")
  .replace(/\{telefono\}/gi, conv.phone ? "+" + conv.phone : "")
  .replace(/\{mensaje\}/gi, wa.said(msg));

async function triggers(flow, conv, msg, firstContact) {
  const t = flow.trigger || {};
  if (t.platform && t.platform !== "any" && t.platform !== (conv.platform || "whatsapp")) return false;
  if (t.type === "first_message" && !firstContact) return false;
  if (t.type === "keyword" && !has(wa.said(msg), t.keywords)) return false;
  if (t.once) {
    const prev = await collection("wa_jobs").getList(1, 1, { filter: filter("flow = {:f} && conversation = {:c}", { f: flow.id, c: conv.id }), fields: "id" });
    if (prev.totalItems) return false;
  }
  return true;
}

function check(c, conv, msg, firstContact) {
  const v = c.value;
  switch (c.field) {
    case "text": {
      const words = String(v || "").split(",");
      return c.op === "not_contains" ? !has(wa.said(msg), words) : has(wa.said(msg), words);
    }
    case "contact":
      if (c.op === "student") return !!conv.student;
      if (c.op === "lead") return !!conv.lead;
      return !conv.student && !conv.lead;
    case "time": return c.op === "outside" ? !inHours(c) : inHours(c);
    case "tag": { const on = (conv.tags || []).map(norm).includes(norm(v)); return c.op === "not_has" ? !on : on; }
    case "first": return c.op === "no" ? !firstContact : !!firstContact;
    case "platform": return (conv.platform || "whatsapp") === (v || "whatsapp");
    default: return true;
  }
}

async function runStep(step, ctx) {
  const { conv, msg, flow } = ctx;
  const upd = (data) => collection("wa_conversations").update(conv.id, data);
  switch (step.type) {
    case "filter": return check(step, conv, msg, ctx.first) ? { note: "Pasa el filtro" } : { stop: true, note: "No pasa el filtro: termina acá" };
    case "wait": return { wait: Math.max(1, Math.min(+step.minutes || 1, 60 * 24 * 14)) };
    case "send": await wa.sendMessage(conv, render(step.text, conv, msg), { via: "flow" }); return { note: "Mensaje enviado" };
    case "ai_reply": {
      const now = await collection("wa_conversations").getOne(conv.id).catch(() => conv);
      if (now.ai_mode === "off" || now.handoff) return { note: "La IA no responde: la charla la sigue el equipo" };
      const cfg = await agentConfig();
      const voice = wantsVoice(cfg, conv, msg);
      const text = await generateReply(conv, { instruction: [step.instruction, voice ? voiceNote(cfg.voice) : ""].filter(Boolean).join(" "), tools: false });
      if (!text) return { note: "La IA no vio necesario responder" };
      const sent = await sendReply(conv, text, cfg, { via: "flow", voice });
      return { note: sent.voice ? "Respondió con IA (nota de voz)" : "Respondió con IA" };
    }
    case "tag": {
      const tags = [...new Set([...(conv.tags || []), ...String(step.tags || "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean)])].slice(0, 12);
      await upd({ tags }); conv.tags = tags;
      return { note: "Etiquetas: " + tags.join(", ") };
    }
    case "assign":
      if (!step.user) return { note: "Sin persona elegida" };
      await upd({ assignee: step.user }); conv.assignee = step.user;
      return { note: "Conversación asignada" };
    case "notify":
      await wa.notifyTeam({ title: render(step.title || "Mensajes · " + who(conv), conv, msg), body: render(step.text || "{mensaje}", conv, msg), url: convUrl(conv), users: step.user ? [step.user] : undefined, kind: "mensaje" });
      return { note: "Equipo avisado" };
    case "ai_mode": {
      // Una charla que pasó a un asesor no la vuelve a prender un flujo: solo alguien del equipo a mano.
      const cur = await collection("wa_conversations").getOne(conv.id).catch(() => conv);
      if (cur.handoff && step.mode !== "off") return { note: "La IA sigue apagada: la charla la atiende un asesor" };
      await upd({ ai_mode: step.mode || "off", ...(step.mode === "off" ? {} : { handoff: false }) }); conv.ai_mode = step.mode;
      return { note: "IA: " + step.mode };
    }
    case "lead": {
      // Sin correo no se crea el lead de promo: se marca el interés y la etiqueta "lead"
      // para que el agente o un asesor lo complete.
      if (conv.lead) return { note: "Ya era lead" };
      const tags = [...new Set([...(conv.tags || []), "lead"])];
      await upd({ interest: String(step.program || conv.interest || "").slice(0, 200), tags });
      conv.tags = tags;
      return { note: "Interés anotado: " + (step.program || "general") };
    }
    case "close":
      await upd({ status: "done" });
      return { note: "Conversación marcada como resuelta" };
    default: return { note: "Paso desconocido: " + step.type + " (en " + flow.name + ")" };
  }
}

const replies = (flow) => (flow.steps || []).some((s) => s.type === "send" || s.type === "ai_reply");

/* =====================================================================
   4. Cola de trabajos
===================================================================== */
const enqueue = (data) => collection("wa_jobs").create({ status: "pending", step: 0, log: [], ...data, run_at: iso(data.run_at || Date.now()) });

// Ganchos que agregan el clon (charla del dueño) sin importarlo acá.
const ownerHooks = { isOwnerConv: null, handleOwner: null };

// ¿La charla empieza con una frase que el equipo quiere atender? Compara sin mayúsculas, acentos
// ni signos. Solo el primer mensaje que mandó el contacto en esa charla.
function plain(s) { return norm(s).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim(); }
// Deja anotado en la charla qué hizo la IA y por qué (se ve en el panel).
// Lo que dijo Meta va primero: el texto de Zernio es largo y se cortaba antes del código.
const metaFirst = (s) => { s = String(s || ""); const m = s.match(/Meta dice: .*?código \d+\./); return m ? m[0] + " " + s.replace(m[0], "") : s; };
const aiNote = (convId, note) => collection("wa_conversations").update(convId, { ai_note: metaFirst(note).slice(0, 400), ai_note_at: iso(Date.now()) }).catch(() => {});

async function forSalesTeam(conv, message, cfg) {
  const phrases = (cfg.teamPhrases || []).map(plain).filter(Boolean);
  if (!phrases.length || conv.ai_mode === "on" || conv.handoff) return false;
  const text = plain(wa.said(message));
  if (!text || !phrases.some((p) => text.includes(p))) return false;
  // Las frases que atiende la IA tienen prioridad (por ejemplo, una más larga que contiene a la otra).
  if ((cfg.aiPhrases || []).map(plain).filter(Boolean).some((p) => text.includes(p))) return false;
  const before = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && dir = 'in' && id != {:m} && at <= {:a}", { c: conv.id, m: message.id, a: message.at }), fields: "id" }).catch(() => ({ totalItems: 0 }));
  if (before.totalItems) return false;
  const tags = [...new Set([...(conv.tags || []), "ventas"])].slice(0, 12);
  await collection("wa_conversations").update(conv.id, { ai_mode: "off", handoff: true, handoff_reason: "Empezó con una frase para el equipo de ventas", tags });
  Object.assign(conv, { ai_mode: "off", handoff: true, tags });
  aiNote(conv.id, "No respondió: el primer mensaje tiene una frase para el equipo de ventas.");
  await wa.notifyTeam({ title: "💼 Para ventas · " + who(conv), body: wa.said(message).slice(0, 160), url: convUrl(conv), users: conv.assignee ? [conv.assignee] : undefined, kind: "asesor" }).catch(() => {});
  return true;
}

async function onIncoming({ conv, message, firstContact }) {
  // Si en esa charla prendiste la IA ("Siempre"), se atiende como un cliente más (sirve para probar).
  if (conv.ai_mode !== "on" && ownerHooks.isOwnerConv && (await ownerHooks.isOwnerConv(conv).catch(() => false))) return ownerHooks.handleOwner({ conv, message });
  // los números del equipo que reciben alertas no son clientes (salvo que ahí se prenda la IA para probar)
  const alerts = require("./alerts");
  if (conv.ai_mode !== "on" && alerts.isTeam(conv, await alerts.config())) return;
  alerts.quiet(Date.now() - toDate(message.at || message.created).getTime() < STALE_MS ? alerts.onMessage(conv, message) : null);
  const cfg = await agentConfig();
  // aviso de mensaje nuevo: campana + push (si lo contesta el agente, solo push y de tipo "mensaje_ia")
  await markOld(conv, cfg);
  const aiAnswers = conv.ai_mode === "on" || (cfg.enabled && conv.ai_mode !== "off" && !conv.handoff && !conv._old);
  const note = { title: (conv.platform === "instagram" ? "Instagram · " : "WhatsApp · ") + who(conv), body: wa.said(message) || "📎 Adjunto", url: convUrl(conv), users: conv.assignee ? [conv.assignee] : undefined, kind: aiAnswers ? "mensaje_ia" : "mensaje" };
  wa.notifyTeam(cfg.notify && conv.ai_mode !== "on" ? note : { ...note, panel: false }).catch(() => {});
  // Mensaje que llega atrasado (Zernio reenvía lo que no pudo entregar, p. ej. tras reconectar):
  // se guarda y se avisa, pero ni la IA ni los flujos lo contestan horas después.
  if (Date.now() - toDate(message.at || message.created).getTime() > STALE_MS) {
    aiNote(conv.id, "No respondió: el mensaje llegó con más de " + STALE_MS / 3600e3 + " h de atraso.");
    return;
  }
  const flows = await collection("wa_flows").getFullList({ filter: "enabled = true" });
  const matched = [];
  // Con la bienvenida aprobada activa, un flujo de "primer mensaje" que contesta sería una bienvenida
  // vieja compitiendo con la nueva: no corre.
  const welcomeOn = journey.journeyConfig(cfg).welcome.enabled;
  for (const f of flows) {
    if (welcomeOn && (f.trigger || {}).type === "first_message" && replies(f)) continue;
    if (await triggers(f, conv, message, firstContact)) matched.push(f);
  }
  for (const f of matched) {
    await enqueue({ kind: "flow", flow: f.id, conversation: conv.id, message: message.id, log: [{ at: new Date().toISOString(), note: firstContact ? "Primer mensaje del contacto" : "Mensaje recibido" }] });
    await collection("wa_flows").update(f.id, { "runs+": 1, last_run: iso(Date.now()) });
  }
  await markOld(conv, cfg);
  if (await forSalesTeam(conv, message, cfg)) return tick();
  const d = decide(conv, message, cfg);
  if (d.handoff && (cfg.enabled || conv.ai_mode === "on")) {
    await handoff(conv, "Escribió: “" + wa.said(message).slice(0, 140) + "”");
    if (cfg.handoffMessage) await sendReply(conv, cfg.handoffMessage, cfg, { via: "agent", voice: wantsVoice(cfg, conv, message) }).catch(() => {});
  } else if (d.reply && !matched.some(replies)) {
    await enqueue({ kind: "agent", conversation: conv.id, message: message.id, run_at: Date.now() + Math.max(0, +cfg.delay || 0) * 1000 });
    aiNote(conv.id, "Va a responder en " + Math.max(0, +cfg.delay || 0) + " s.");
  } else {
    aiNote(conv.id, d.handoff ? "Pasó la charla a un asesor: " + d.reason + "." : d.reply ? "No respondió: lo atiende un flujo automático." : "No respondió: " + d.reason + ".");
  }
  tick();
}

// Texto largo → 2 o 3 mensajes, como escribe una persona. Respeta los cortes que marcó la IA (|||);
// si no marcó y pasa de ~25 palabras, corta entre oraciones en partes parecidas.
const PAUSE_MS = 5000;
const STALE_MS = 3 * 3600e3; // más viejo que esto, la IA ya no lo contesta sola
const wordsOf = (t) => String(t || "").trim().split(/\s+/).filter(Boolean).length;
function splitReply(text, max = 25) {
  const t = String(text || "").trim();
  if (!t) return [];
  let parts = t.split(/\s*\|\|\|\s*/).map((s) => s.trim()).filter(Boolean);
  if (wordsOf(t.replace(/\|\|\|/g, " ")) <= max) return [parts.join(" ")];
  if (parts.length === 1) {
    const sentences = t.match(/[^.!?¿¡…\n]*[^.!?…\n]*[.!?…]+["”»)]*|[^.!?…\n]+$/g)?.map((s) => s.trim()).filter(Boolean) || [t];
    const lines = t.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    const units = lines.length > 1 ? lines : sentences;
    if (units.length < 2) return [t];
    const total = wordsOf(t);
    const n = Math.min(3, units.length, Math.max(2, Math.round(total / 22)));
    const target = total / n;
    parts = [];
    let cur = [], count = 0;
    for (const u of units) {
      cur.push(u); count += wordsOf(u);
      if (count >= target && parts.length < n - 1) { parts.push(cur.join(" ")); cur = []; count = 0; }
    }
    if (cur.length) parts.push(cur.join(" "));
  }
  if (parts.length > 3) parts = [parts[0], parts[1], parts.slice(2).join(" ")];
  return parts;
}
// Manda las partes con 5 s entre una y otra. La primera sale ya; el resto sigue en segundo plano
// para no frenar a los demás contactos que esperan respuesta.
async function sendSplit(conv, text, { via = "agent" } = {}) {
  const media = require("./media");
  const parts = splitReply(media.stripTags(text));
  if (!parts.length) return;
  await wa.sendMessage(conv, parts[0], { via });
  if (parts.length > 1) (async () => {
    for (const p of parts.slice(1)) {
      await new Promise((r) => setTimeout(r, PAUSE_MS));
      await wa.sendMessage(conv, p, { via }).catch((e) => console.error("[agente] parte:", e.message));
    }
  })();
  return parts.length;
}
const joinParts = (t) => String(t || "").replace(/\s*\|\|\|\s*/g, " ");

// Manda la respuesta de la IA respetando la voz del panel: nota de voz (y los links aparte en texto)
// o texto. Si la voz falla, va en texto para no dejar al contacto sin respuesta.
async function sendReply(conv, text, cfg, { via = "agent", voice, maxChars } = {}) {
  const media = require("./media");
  if (voice === undefined) voice = wantsVoice(cfg, conv, null);
  if (voice) {
    try {
      await wa.sendVoiceMessage(conv, joinParts(text), maxChars ? { ...cfg.voice, maxChars } : cfg.voice, { via });
      const links = urls(text);
      if (links.length) await wa.sendMessage(conv, links.join("\n"), { via });
      return { voice: true };
    } catch (e) {
      console.error("[agente] voz:", e.message);
      const parts = await sendSplit(conv, text, { via });
      return { voice: false, voiceError: e.message, parts };
    }
  }
  const parts = await sendSplit(conv, text, { via });
  return { voice: false, parts };
}

async function runAgentJob(job) {
  const conv = await collection("wa_conversations").getOne(job.conversation);
  const msg = await collection("wa_messages").getOne(job.message);
  if (conv.ai_mode === "off" || conv.handoff) return { skip: "La conversación la sigue una persona" };
  const after = await collection("wa_messages").getFullList({ filter: filter("conversation = {:c} && at > {:a}", { c: conv.id, a: msg.at }), fields: "dir,via" });
  if (after.some((m) => m.dir === "in")) return { skip: "Llegó otro mensaje: responde ese" };
  if (!job.manual && after.some((m) => m.dir === "out" && ["phone", "inbox", "zernio"].includes(m.via))) return { skip: "Ya contestó alguien del equipo" };
  const cfg = await agentConfig();
  if (!job.manual) {
    // Las reglas se vuelven a mirar al momento de responder: pudieron cambiar mientras esperaba
    // (agente apagado, horario, "solo contactos nuevos", reintentos tras un error de envío...).
    if (Date.now() - toDate(msg.at).getTime() > STALE_MS) return { skip: "El mensaje ya tiene más de " + STALE_MS / 3600e3 + " h" };
    await markOld(conv, cfg);
    const d = decide(conv, msg, cfg);
    if (!d.reply) return { skip: d.reason.charAt(0).toUpperCase() + d.reason.slice(1) };
  }
  const today = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && via = 'agent' && at >= {:d}", { c: conv.id, d: iso(Date.now() - 864e5) }), fields: "id" });
  if (!job.manual && today.totalItems >= (+cfg.maxPerDay || 25)) return { skip: "Llegó al máximo de respuestas del día" };
  const voice = wantsVoice(cfg, conv, msg);
  // Etapa 1: a una charla nueva le llega primero la bienvenida aprobada (no la improvisa la IA).
  let welcomed = null;
  if (await journey.needsWelcome(conv, cfg)) welcomed = await journey.sendWelcome(conv, cfg);
  // Sin bienvenida fija: el primer mensaje lo arma Giselle basándose en la bienvenida de referencia.
  const aiWelcome = !welcomed && !journey.journeyConfig(cfg).welcome.enabled && (await journey.isFirstReply(conv));
  const instruction = [
    welcomed ? AFTER_WELCOME : "",
    aiWelcome ? journey.aiWelcomeInstruction(cfg, { voice, asked: wa.said(msg) }) : "",
    voice ? voiceNote(cfg.voice, { long: aiWelcome }) : "",
  ].filter(Boolean).join(" ");
  const text = await generateReply(conv, { instruction, cfg, tail: welcomed ? afterWelcomeTail(wa.said(msg)) : undefined });
  const wNote = welcomed ? "Mandó la bienvenida (opción " + welcomed.option + (welcomed.format === "voice" ? ", nota de voz" : "") + ")" : aiWelcome && text ? "Dio la bienvenida con sus palabras" : "";
  const pNote = conv._program ? "presentó el programa (audios 1-5 y 6-10" + (conv._program.sent.includes("pdf") ? " y PDF" : "") + ")" : "";
  if (!text) return { note: [wNote, pNote].filter(Boolean).join(" y ") || "No hacía falta responder" };
  const fresh = await collection("wa_conversations").getOne(conv.id);
  // Si mientras escribía respondió una persona, no se manda nada.
  if (fresh.ai_mode === "off" || fresh.handoff) return { skip: "Mientras escribía respondió alguien del equipo" };
  const sent = await sendReply(fresh, text, cfg, { via: "agent", voice, maxChars: aiWelcome ? 1800 : undefined });
  if (aiWelcome) await journey.setState(fresh, { welcome: { ai: true, format: sent.voice ? "voice" : "text", at: new Date().toISOString() } });
  // Llegó a costos: aviso de que lo contacta un asesor de ventas y la charla pasa al equipo comercial.
  let sNote = "";
  if (conv._sales || journey.givesPrices(text)) {
    if (sent.parts > 1) await sleep((sent.parts - 1) * PAUSE_MS + 1000); // después de las partes del mensaje
    const t = await journey.salesTransfer(fresh, cfg, conv._sales || "dio los costos").catch((e) => (console.error("[recorrido] pase a ventas:", e.message), null));
    if (t) sNote = " · dio los costos: mandó el aviso del asesor y pasó la charla a ventas";
  }
  const rNote = conv._pdfRequest ? " · registró que quiere el PDF (tarea para un asesor)" : "";
  return { note: [wNote, pNote].filter(Boolean).concat("").join(" · ") + (sent.voice ? "Respondió el agente con una nota de voz" : "Respondió el agente" + (voice ? " en texto: no se pudo generar la voz (" + String(sent.voiceError).slice(0, 140) + ")" : "")) + sNote + rNote };
}

/* =====================================================================
   Una persona del equipo respondió → la IA se apaga en esa charla para siempre
   (hasta que alguien del equipo la vuelva a encender desde la bandeja).
===================================================================== */
const HUMAN_REASON = "Respondió una persona del equipo";
async function pauseForHuman(conv, { by = "", source = "panel" } = {}) {
  if (!conv || conv.id === "preview") return false;
  if (ownerHooks.isOwnerConv && (await ownerHooks.isOwnerConv(conv).catch(() => false))) return false;
  const cur = await collection("wa_conversations").getOne(conv.id).catch(() => conv);
  const where = source === "celular" ? "desde el celular" : source === "zernio" ? "desde Zernio" : "desde el panel";
  const reason = HUMAN_REASON + (by ? " (" + by + ")" : "") + " " + where + ". La IA quedó en pausa en esta charla hasta que alguien del equipo la vuelva a encender.";
  const already = cur.ai_mode === "off" && cur.handoff && String(cur.handoff_reason || "").startsWith(HUMAN_REASON);
  if (!already) {
    await collection("wa_conversations").update(conv.id, { ai_mode: "off", handoff: true, handoff_reason: reason.slice(0, 400), journey: { ...(cur.journey || {}), human: { at: new Date().toISOString(), by, source } } });
    Object.assign(conv, { ai_mode: "off", handoff: true });
    aiNote(conv.id, "En pausa: " + reason);
  }
  // lo que la IA o un flujo tenían pendiente para esta charla ya no sale
  const pending = await collection("wa_jobs").getFullList({ filter: filter("conversation = {:c} && (status = 'pending' || status = 'running')", { c: conv.id }), fields: "id,log,status" }).catch(() => []);
  for (const j of pending) if (j.status === "pending") await collection("wa_jobs").update(j.id, { status: "skipped", log: [...(j.log || []), { at: new Date().toISOString(), note: "Cancelado: respondió una persona del equipo" }] }).catch(() => {});
  return !already;
}

// Mensaje saliente que llegó por el webhook sin pasar por el sistema (celular o Zernio).
// Se mira de nuevo a los segundos: si era el eco de un envío nuestro (IA, flujo, aviso), no cuenta.
async function onOutgoingHuman(conv, record) {
  const r = await collection("wa_messages").getOne(record.id).catch(() => null);
  if (!r || !["phone", "zernio"].includes(r.via)) return;
  const at = toDate(r.at).getTime();
  const ours = await collection("wa_messages").getFullList({
    filter: filter("conversation = {:c} && dir = 'out' && id != {:i} && at >= {:a} && at <= {:b} && (via = 'agent' || via = 'flow' || via = 'reach' || via = 'clone' || via = 'inbox')", { c: conv.id, i: r.id, a: iso(at - 120e3), b: iso(at + 120e3) }),
    fields: "text,attachments",
  }).catch(() => []);
  const same = (m) => (r.text && String(m.text || "").trim() === String(r.text).trim()) || (!r.text && (m.attachments || []).length && (r.attachments || []).length);
  if (ours.some(same)) return;
  await pauseForHuman(conv, { source: r.via === "phone" ? "celular" : "zernio" });
}

// "Responder ahora con IA" desde el panel: contesta el último mensaje del contacto ya mismo,
// aunque las reglas no lo hubieran hecho (no si la IA está en "Nunca" en la charla). Devuelve
// el resultado o el error exacto para mostrarlo.
async function replyNow(convId) {
  const conv = await collection("wa_conversations").getOne(convId);
  if (conv.ai_mode === "off" && !conv.handoff) throw new HttpError(409, "En esta charla la IA está en “Nunca”: cambiala a “Según reglas” o “Siempre”.");
  if (conv.handoff) await collection("wa_conversations").update(conv.id, { handoff: false, ai_mode: conv.ai_mode === "off" ? "auto" : conv.ai_mode });
  const last = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && dir = 'in'", { c: conv.id }), sort: "-at" });
  if (!last.items.length) throw new HttpError(400, "El contacto todavía no escribió nada.");
  try {
    const r = await runAgentJob({ conversation: conv.id, message: last.items[0].id, manual: true });
    const note = r.skip ? "No respondió: " + r.skip + "." : r.note + ".";
    await aiNote(conv.id, note);
    return { ok: !r.skip, note };
  } catch (e) {
    await aiNote(conv.id, "No pudo responder: " + String(e.message).slice(0, 300));
    throw e;
  }
}

async function runFlowJob(job) {
  const flow = await collection("wa_flows").getOne(job.flow);
  const conv = await collection("wa_conversations").getOne(job.conversation);
  const msg = job.message ? await collection("wa_messages").getOne(job.message).catch(() => null) : null;
  const ctx = { flow, conv, msg, first: ((job.log || [])[0] || {}).note === "Primer mensaje del contacto" };
  const entries = [...(job.log || [])];
  const steps = flow.steps || [];
  for (let i = job.step || 0; i < steps.length; i++) {
    const r = await runStep(steps[i], ctx).catch((e) => ({ error: e.message }));
    entries.push({ at: new Date().toISOString(), step: i, type: steps[i].type, ...(r.note ? { note: r.note } : {}), ...(r.error ? { error: r.error } : {}) });
    if (r.error) return { status: "failed", error: String(r.error).slice(0, 500), log: entries, step: i };
    if (r.stop) return { status: "done", log: entries, step: i };
    if (r.wait) return { status: "pending", log: [...entries.slice(0, -1), { ...entries[entries.length - 1], note: "Espera " + r.wait + " min" }], step: i + 1, run_at: iso(Date.now() + r.wait * 60000) };
  }
  return { status: "done", log: entries, step: steps.length };
}

const RETRY_MIN = [10, 30];
async function onJobFailed(job, patch) {
  const tries = (job.log || []).filter((l) => l.retry).length;
  if (job.kind === "agent" && tries < RETRY_MIN.length) {
    const wait = RETRY_MIN[tries];
    aiNote(job.conversation, "Falló al responder (" + String(patch.error || "").slice(0, 250) + "). Reintenta en " + wait + " min.");
    return { status: "pending", run_at: iso(Date.now() + wait * 60000), error: patch.error, log: [...(job.log || []), { at: new Date().toISOString(), retry: true, note: "Falló (" + String(patch.error).slice(0, 120) + "). Reintenta en " + wait + " min" }] };
  }
  const conv = await collection("wa_conversations").getOne(job.conversation).catch(() => null);
  if (job.kind === "agent") aiNote(job.conversation, "No pudo responder: " + String(patch.error || "").slice(0, 300));
  const what = job.kind === "agent" ? "El agente no pudo responderle a " + (conv ? who(conv) : "un contacto") : "Falló un flujo automático con " + (conv ? who(conv) : "un contacto");
  await wa.notifyTeam({ title: "⚠️ " + what, body: "Contestale vos. Motivo: " + String(patch.error || "").slice(0, 160), url: conv ? convUrl(conv) : "#/mensajes", kind: "asesor" }).catch(() => {});
  return patch;
}

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const due = await collection("wa_jobs").getList(1, 20, { filter: filter("status = 'pending' && run_at <= {:n}", { n: iso(Date.now()) }), sort: "run_at" });
    for (const job of due.items) {
      await collection("wa_jobs").update(job.id, { status: "running" });
      let patch;
      try {
        if (job.kind === "agent") {
          const r = await runAgentJob(job);
          patch = { status: r.skip ? "skipped" : "done", log: [...(job.log || []), { at: new Date().toISOString(), note: r.skip || r.note }] };
          aiNote(job.conversation, r.skip ? "No respondió: " + r.skip + "." : r.note + ".");
        } else patch = await runFlowJob(job);
      } catch (e) {
        console.error("[msg] trabajo " + job.id + ":", e.message);
        patch = { status: "failed", error: String(e.message).slice(0, 500) };
      }
      if (patch.status === "failed") patch = await onJobFailed(job, patch);
      await collection("wa_jobs").update(job.id, patch).catch(() => {});
    }
  } catch (e) {
    if (e.status !== 404) console.error("[msg] cola:", e.message);
  } finally {
    busy = false;
  }
}

// Una sola vez: las charlas que quedaron para ventas por la frase equivocada (la de ISSA CPT,
// que debe atender la IA) vuelven a la IA.
async function fixSalesPhrase() {
  if (await getSetting("fix_sales_phrase_v1", null)) return;
  const cfg = await agentConfig();
  const ai = (cfg.aiPhrases || []).map(plain).filter(Boolean);
  const list = await collection("wa_conversations").getFullList({ filter: "handoff = true && handoff_reason = 'Empezó con una frase para el equipo de ventas'" });
  let fixed = 0;
  for (const c of list) {
    const first = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && dir = 'in'", { c: c.id }), sort: "at" });
    const text = plain(wa.said(first.items[0] || {}));
    if (!ai.some((p) => text.includes(p))) continue;
    await collection("wa_conversations").update(c.id, { ai_mode: "auto", handoff: false, handoff_reason: "", tags: (c.tags || []).filter((t) => t !== "ventas") });
    fixed++;
  }
  await setSetting("fix_sales_phrase_v1", { at: new Date().toISOString(), fixed });
  if (fixed) console.log("[agente] charlas de ISSA CPT devueltas a la IA:", fixed);
}

function startAutomation() {
  wa.hooks.incoming = onIncoming;
  wa.hooks.outgoingHuman = (conv, record) => onOutgoingHuman(conv, record).catch((e) => console.error("[agente] pausa por respuesta humana:", e.message));
  setTimeout(() => fixSalesPhrase().catch((e) => console.error("[agente] corrección de frases:", e.message)), 5000).unref();
  setTimeout(() => journey.migrate().catch((e) => console.error("[recorrido] corrección de bienvenidas:", e.message)), 6000).unref();
  collection("wa_jobs").getFullList({ filter: "status = 'running'", fields: "id" })
    .then((list) => Promise.all(list.map((j) => collection("wa_jobs").update(j.id, { status: "pending" }))))
    .catch(() => {});
  setInterval(tick, 10000).unref();
}

module.exports = {
  DEFAULT_AGENT, agentConfig, saveAgentConfig, decide, inHours, nowLocal, generateReply, generatePreview, handoff,
  STEP_TYPES, ownerHooks, markOld, replyNow, runAgentJob, splitReply, sendSplit, joinParts, startAutomation, tick, who, runTool, voiceNote,
  pauseForHuman, onOutgoingHuman, HUMAN_REASON, onIncoming, startedBefore,
};
