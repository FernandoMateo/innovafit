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

// Textos aprobados (versión 2, documento "Correcciones y mejoras de programación Giselle").
const WELCOME = {
  "1": `Hola, ¿cómo estás? Te saluda Giselle, del equipo de InnovaFIT.

Convertirte en un entrenador profesional requiere mucho más que conocer ejercicios. Necesitas dominar la técnica, evaluar a tus clientes, planificar rutinas, dosificar cargas y conseguir resultados de manera segura.

Con InnovaFIT by ISSA podrás desarrollar estas habilidades mediante una certificación internacional respaldada por ISSA y con acreditación NCCA.

Cuéntame, ¿en qué etapa te encuentras hoy? ¿Quieres comenzar como entrenador, ya trabajas con clientes o buscas profesionalizar tu experiencia?`,
  "2": `¡Hola! Bienvenido a InnovaFIT by ISSA. Nuestras certificaciones son 100% en línea y cuentan con el respaldo de ISSA, la International Sports Sciences Association. Además, la certificación correspondiente cuenta con acreditación de NCCA, la National Commission for Certifying Agencies.

Estamos aquí para acompañarte en tu desarrollo profesional. Cuéntame, ¿ya trabajas como entrenador o estás buscando comenzar tu carrera en el fitness?`,
};
// Textos de la versión 1: si siguen guardados tal cual, se pasan a los nuevos.
const OLD_WELCOME_START = { "1": "Hola, ¿cómo estás? Te saluda Giselle del equipo de InnovaFit.", "2": "¡Bienvenido a InnovaFit by ISSA! Actualmente tenemos promociones navideñas" };

// Bienvenida de referencia (pedido del 19/12/2026): Giselle la usa de base para su primer mensaje,
// sin copiarla igual cada vez. Se edita en el panel (Recorrido → Bienvenida).
const WELCOME_GUIDE = `¡Hola! ¿Cómo estás? ¡Bienvenido a InnovaFIT by ISSA! Te saluda Giselle, del equipo de atención.

Nuestra certificación de Personal Trainer cuenta con el respaldo de ISSA (International Sports Sciences Association) y acreditación NCCA (National Commission for Certifying Agencies).

Nuestro programa académico se desarrolla a través de una plataforma educativa 100% online, donde podrás estudiar on demand, a tu propio ritmo y de acuerdo con tus horarios.

La certificación tiene una carga académica de 160 horas de estudio. Dedicando entre 4 y 5 horas por semana, podrás completar tu preparación en menos de cuatro meses.

Lo más importante es que tendrás acceso a una plataforma integral que incluye:

* Lecturas académicas.
* Videos demostrativos.
* Audios explicativos.
* Estudios de casos prácticos.
* Planteamientos y resolución de problemas en cada capítulo.

Esto te permitirá comprobar progresivamente tus conocimientos y desarrollar las competencias necesarias para ejercer como entrenador personal profesional.

Además, una vez que obtengas tu certificación, podrás contar con un perfil verificable en el sitio oficial de ISSA, donde tus futuros clientes podrán consultar tu estatus como entrenador personal certificado y respaldar tu credibilidad profesional.

¿Te gustaría conocer nuestro programa académico y todo lo que incluye tu certificación internacional?`;

// Indicación para el primer mensaje de una charla cuando la bienvenida fija está apagada.
function aiWelcomeInstruction(cfg, { voice = false, asked = "" } = {}) {
  const g = journeyConfig(cfg).welcome.guide;
  return `ESTE ES TU PRIMER MENSAJE EN ESTA CHARLA: es la bienvenida. Basate en esta BIENVENIDA DE REFERENCIA (manda sobre cualquier otro saludo o bienvenida de las lecciones), pero no la copies igual: decila con tus palabras y variá el orden y las frases, como lo haría una persona que la cuenta cada día distinto. Mantené todos los datos (quién sos, el respaldo de ISSA y la acreditación NCCA con sus nombres completos, 100% online y a tu ritmo, 160 horas, 4 a 5 horas por semana y menos de cuatro meses, lo que incluye la plataforma y el perfil verificable en el sitio de ISSA) y no agregues datos que no estén. Terminá con una pregunta parecida a la del final.${asked ? " Si en su mensaje ya preguntó algo concreto (por ejemplo precios o fechas), respondelo también, breve, al final." : ""} Para esta bienvenida no rige el límite de 1 a 4 oraciones.${voice ? " Va en nota de voz: contala hablada, natural y con calidez, sin viñetas (nombrá lo que incluye la plataforma en una frase), unos 60 a 80 segundos." : " Separá las ideas en 3 o 4 mensajes con |||."}
BIENVENIDA DE REFERENCIA:
«${String(g).trim()}»`;
}

// ¿Todavía no le mandamos nada en esta charla?
async function isFirstReply(conv) {
  if (state(conv).welcome) return false;
  const out = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && dir = 'out'", { c: conv.id }), fields: "id" }).catch(() => ({ totalItems: 1 }));
  return !out.totalItems;
}

const PDF_OFFER ="Si lo deseas, también podemos compartirte el programa de estudios completo en PDF para que conozcas a detalle los contenidos de la certificación. Si te interesa recibirlo, uno de nuestros asesores te lo hará llegar y podrá acompañarte para resolver cualquier duda que tengas sobre el programa.";
const SALES_MESSAGE = "En breve, uno de nuestros asesores del equipo de ventas se pondrá en contacto contigo para ofrecerte información detallada sobre nuestros planes de pago, tarjetas participantes y promociones vigentes. ¡Estamos para ayudarte!";

const DEFAULT_JOURNEY = {
  // option: 1 | 2 | alternar · format: both (nota de voz + texto) | voice | text
  // Desde el 19/12/2026 la bienvenida fija y los audios con guion vienen apagados: Giselle charla con sus palabras.
  // guide: bienvenida de referencia que Giselle dice con sus palabras cuando la fija está apagada
  welcome: { enabled: false, option: "1", format: "both", text1: WELCOME["1"], text2: WELCOME["2"], guide: WELCOME_GUIDE },
  // pdf: offer (se ofrece y lo manda un asesor) | send (lo manda el sistema) | off
  program: { enabled: false, audio1: "", audio2: "", pdf: "offer", offerText: PDF_OFFER, auto: false },
  // al dar los costos la charla pasa al equipo de ventas; fixed: además manda el texto fijo (si no, lo dice Giselle a su modo)
  sales: { enabled: true, fixed: false, message: SALES_MESSAGE },
};

const pdfMode = (v) => (v === true ? "send" : v === false ? "off" : ["offer", "send", "off"].includes(v) ? v : "offer");
function journeyConfig(cfg) {
  const j = (cfg && cfg.journey) || {};
  const program = { ...DEFAULT_JOURNEY.program, ...(j.program || {}) };
  program.pdf = pdfMode(program.pdf);
  if (!String(program.offerText || "").trim()) program.offerText = PDF_OFFER;
  const sales = { ...DEFAULT_JOURNEY.sales, ...(j.sales || {}) };
  if (!String(sales.message || "").trim()) sales.message = SALES_MESSAGE;
  const welcome = { ...DEFAULT_JOURNEY.welcome, ...(j.welcome || {}) };
  if (!["both", "voice", "text"].includes(welcome.format)) welcome.format = "both";
  if (!String(welcome.guide || "").trim()) welcome.guide = WELCOME_GUIDE;
  return { welcome, program, sales };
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

// ¿El mensaje muestra interés en recibir información? Por intención, no por frase exacta:
// "Hola, quiero más información", "me interesa", "info porfa", "quisiera informes", "¿cuánto cuesta?"...
const plainText = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();
const INTEREST = [
  /\b(quiero|quisiera|queria|necesito|me gustaria|me das|me da|me pasas|me mandas|me envias|dame|pasame|mandame|envíame|enviame|puedes darme|podrias darme|pueden darme|solicito|busco|deseo|tendras|tienes|tienen)\b.{0,30}\b(info|informacion|informes|detalles|datos|mas)\b/,
  /\b(me interesa|me interesan|estoy interesad[oa]|interesad[oa]|me llamo la atencion)\b/,
  /^(hola |buen[oa]s? (dias|tardes|noches) )?(info|informacion|informes|mas info|mas informacion)( por favor| porfa| xfa| plis)?$/,
  /\b(cuanto cuesta|precio|costo|costos|como me inscribo|inscribirme|certificacion|curso|issa|cpt)\b/,
];
const showsInterest = (text) => { const t = plainText(text); return !!t && INTEREST.some((r) => r.test(t)); };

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
  const wantVoice = (w.format === "voice" || w.format === "both") && conv.platform !== "instagram";
  let format = wantVoice ? w.format : "text";
  if (wantVoice) {
    try {
      // la voz lee el texto sin los asteriscos; ISSA y NCCA se pronuncian con el diccionario de la voz
      await wa.sendVoiceMessage(conv, text.replace(/\*/g, ""), { ...cfg.voice, maxChars: 1500 }, { via });
    } catch (e) {
      console.error("[recorrido] bienvenida en voz:", e.message);
      format = "text";
    }
  }
  // en texto va como un solo mensaje, tal cual fue aprobado (con sus párrafos); con "both" va después de la nota de voz
  if (format === "text" || format === "both") {
    if (format === "both") await sleep(3000);
    await wa.sendMessage(conv, text, { via });
  }
  await setState(conv, { welcome: { option, format, at: new Date().toISOString() } });
  return { option, format, text };
}

// Mensajes fijos del recorrido (ofrecer el PDF, aviso de ventas): en nota de voz si la voz del agente
// está prendida; solo en texto si falla la voz (ElevenLabs) o es Instagram.
async function sayOrWrite(conv, cfg, text, { via = "agent" } = {}) {
  const wa = require("./whatsapp");
  if (conv.platform !== "instagram" && cfg.voice && cfg.voice.mode !== "off") {
    try { await wa.sendVoiceMessage(conv, text.replace(/\*/g, ""), { ...cfg.voice, maxChars: 1500 }, { via }); return "voz"; }
    catch (e) { console.error("[recorrido] voz:", e.message); }
  }
  await wa.sendMessage(conv, text, { via });
  return "texto";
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
  if (state(conv).program && !resend) return { error: "Ya le mandaste los dos audios" + (state(conv).program.sent?.includes("pdf") ? " y el PDF" : "") + ". No los repitas: seguí con sus dudas." };
  const pdf = p.pdf === "send" ? await pdfAsset() : null;
  const offer = p.pdf === "offer";
  const after = offer
    ? " Ya se le OFRECIÓ el programa de estudios en PDF (todavía NO se lo mandaste: nunca digas que ya lo enviaste). Si contesta que sí lo quiere, usá solicitar_pdf. Ahora no escribas nada más salvo que haga falta: contestá [SIN_RESPUESTA] si no hay otra duda pendiente."
    : " Ahora escribí UN mensaje corto para seguir: preguntale si le quedó alguna duda o qué le gustaría saber (precios, fechas, formas de pago). No repitas lo que dicen los audios.";
  if (conv.id === "preview") {
    return { ok: true, preview: true, sent: ["audio1", "audio2", ...(pdf ? ["pdf"] : []), ...(offer ? ["offer"] : [])], nota: "(prueba: no se envía) Se mandarían el audio de los módulos 1 al 5, el de los módulos 6 al 10" + (pdf ? " y el PDF oficial" : offer ? " y el ofrecimiento del PDF" : "") + "." + after };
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
  // Después de los módulos 6 al 10: se ofrece el PDF (lo comparte un asesor si lo quiere).
  if (offer) {
    await sleep(1000);
    const how = await sayOrWrite(conv, cfg, String(p.offerText || PDF_OFFER).trim(), { via });
    sent.push(how === "voz" ? "offer" : "offer (texto)");
  }
  await setState(conv, { program: { at: new Date().toISOString(), sent } });
  return { ok: true, sent, nota: "Ya se mandaron, en orden, el audio de los módulos 1 al 5, el de los módulos 6 al 10" + (sent.includes("pdf") ? " y el PDF oficial" : offer ? " y el mensaje que le ofrece el PDF" : "") + "." + after };
}

// El prospecto quiere el PDF: se registra la solicitud y se deriva a un asesor (tarea + aviso).
// No se le dice que ya se envió: lo comparte el asesor.
async function requestPdf(conv) {
  if (state(conv).pdfRequest) return { ok: true, nota: "La solicitud del PDF ya estaba registrada: decile que un asesor se lo hará llegar en breve. No digas que ya se lo mandaste." };
  if (conv.id === "preview") { await setState(conv, { pdfRequest: { at: new Date().toISOString() } }); return { ok: true, nota: "(prueba: no se guarda ni se avisa) Decile en una frase que un asesor se lo hará llegar y lo acompañará con sus dudas. No digas que ya se lo mandaste." }; }
  const wa = require("./whatsapp");
  const crm = require("./convcrm");
  await setState(conv, { pdfRequest: { at: new Date().toISOString() } });
  const tags = [...new Set([...(conv.tags || []), "pdf"])].slice(0, 12);
  await collection("wa_conversations").update(conv.id, { tags }).catch(() => {});
  conv.tags = tags;
  const alerts = require("./alerts");
  alerts.quiet(alerts.alert("pdf", conv, { quote: conv.last_text || "" }));
  await crm.addTask(conv.id, { title: "Enviar el programa de estudios en PDF y resolver sus dudas", in_days: 0, source: "ia", author: "Giselle (IA)" }).catch((e) => console.error("[recorrido] tarea PDF:", e.message));
  await wa.notifyTeam({ title: "📄 Pidió el PDF del programa · " + (conv.name || conv.phone || "contacto"), body: "Compartile el programa de estudios en PDF y acompañalo con sus dudas.", url: "#/mensajes/bandeja?c=" + conv.id, users: conv.assignee ? [conv.assignee] : undefined, kind: "asesor" }).catch(() => {});
  return { ok: true, nota: "Solicitud registrada y derivada a un asesor. Decile en una frase que un asesor se lo hará llegar en breve y lo acompañará con sus dudas. No digas que ya se lo mandaste." };
}

// Al llegar a los costos: mensaje de transferencia y la charla pasa al equipo de ventas (pausa de la IA,
// etiqueta "ventas", tarea para el asesor y aviso). Una sola vez por charla.
async function salesTransfer(conv, cfg, motivo = "") {
  const s = journeyConfig(cfg).sales;
  if (!s.enabled || state(conv).sales) return null;
  if (conv.id === "preview") { await setState(conv, { sales: { at: new Date().toISOString() } }); return { message: s.fixed ? s.message : "" }; }
  const wa = require("./whatsapp");
  const crm = require("./convcrm");
  const auto = require("./automation");
  if (s.fixed) {
    await sleep(3000); // que llegue después de la información de costos
    await sayOrWrite(conv, cfg, s.message, { via: "agent" });
  }
  await setState(conv, { sales: { at: new Date().toISOString(), motivo: String(motivo).slice(0, 200) } });
  const tags = [...new Set([...(conv.tags || []), "ventas", "precio"])].slice(0, 12);
  await collection("wa_conversations").update(conv.id, { tags }).catch(() => {});
  conv.tags = tags;
  await crm.addTask(conv.id, { title: "Contactar por costos: planes de pago, tarjetas participantes y promociones vigentes", in_days: 0, source: "ia", author: "Giselle (IA)" }).catch((e) => console.error("[recorrido] tarea ventas:", e.message));
  await auto.handoff(conv, "Llegó a costos: pasa al equipo de ventas" + (motivo ? " (" + String(motivo).slice(0, 160) + ")" : "") + ".");
  return { message: s.fixed ? s.message : "" };
}

// ¿La respuesta da costos? (montos de dinero o mención de precio con cifras)
const givesPrices = (text) => {
  const t = String(text || "");
  return /\$\s?\d|\d[\d.,]*\s?(mxn|pesos|usd|d[oó]lares|dlls)\b/i.test(t) || /\b(precio|costo|cuesta|inversi[oó]n|mensualidad|pagos? de)\b[^.?!]{0,60}\d{3,}/i.test(t);
};

// Arma los dos guiones desde lo que ya sabe el agente (lecciones, documentos y catálogo), sin
// inventar ni quitar contenido. El equipo los revisa en el panel.
const DRAFT_PROMPT = `Sos el editor de los audios de WhatsApp de InnovaFit (certificación ISSA de Entrenador Personal).
Te paso todo lo que el agente sabe del programa. Armá DOS guiones para notas de voz, leídos por Giselle, asesora de InnovaFit:
- audio1: la explicación de los MÓDULOS 1 AL 5 (unas 150 palabras, ~1 minuto).
- audio2: la explicación de los MÓDULOS 6 AL 10 (unas 250 palabras, ~1 minuto 40 segundos).
Reglas: usá SOLO el contenido técnico y comercial que está en el material; no inventes módulos, temas, precios ni promesas; no elimines ni fusiones información (si un módulo tiene varios temas, nombralos). Podés mejorar la fluidez para que suene natural hablado: frases cortas, cercanas, en español de México. Sin emojis, viñetas ni asteriscos. Escribí ISSA tal cual. El audio1 empieza presentando que le vas a contar cómo está armado el programa; el audio2 retoma ("ahora los módulos del 6 al 10") y cierra con una frase breve y cálida (no digas que le mandás el PDF: eso se ofrece aparte).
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
// Sin guiones (pedido del 19/12/2026): Giselle charla con sus palabras y con lo que sabe (lecciones,
// documentos y catálogo). Solo quedan las reglas que evitan errores: PDF, costos y nombres oficiales.
function casualRules(j, st) {
  const pdf = j.program.pdf === "offer"
    ? st.pdfRequest
      ? "- Ya pidió el programa en PDF y quedó registrado: si pregunta, un asesor se lo hará llegar."
      : "- Si quiere el programa de estudios en PDF, usá solicitar_pdf: se lo comparte un asesor. Nunca digas que ya se lo mandaste."
    : "";
  const sales = j.sales.enabled
    ? "- Cuando le des precios, costos o formas de pago, usá pasar_a_ventas en ese mismo turno" +
      (j.sales.fixed
        ? ": después el sistema le manda el aviso del asesor de ventas (vos no lo escribas)."
        : " y contale con tus palabras, en una frase y sin despedirte, que un asesor de ventas lo va a contactar para ver planes de pago, tarjetas participantes y promociones vigentes.") +
      (st.sales ? " (Ya se pasó a ventas en esta charla.)" : "")
    : "";
  return `
CÓMO ATENDER: charlá de forma natural y casual, como una asesora real por WhatsApp, usando lo que sabés de InnovaFit (lecciones, documentos y catálogo). Nada de textos armados ni de recitar: adaptate a lo que te dice y a cómo lo dice.
- ${st.welcome ? "Ya le diste la bienvenida en esta charla: no la repitas ni te vuelvas a presentar." : "Tu primer mensaje es la bienvenida, basada en la bienvenida de referencia (te llega la indicación)."}
- Interpretá la intención: "quiero más información", "me interesa" o "info" es un pedido de información; si ya dijo qué necesita, respondé eso directo, sin interrogarlo.
- Nunca repitas una pregunta que ya hiciste o que ya contestó. Como mucho una pregunta por mensaje.
${pdf ? pdf + "\n" : ""}${sales ? sales + "\n" : ""}- ISSA es la International Sports Sciences Association y NCCA la National Commission for Certifying Agencies. NCCA y NSCA son distintas: nunca escribas NSCA. La acreditación NCCA mencionala solo para la certificación que la tiene (Entrenador Personal).
`;
}

function flowRules(cfg, conv) {
  const j = journeyConfig(cfg);
  const st = state(conv);
  if (!j.welcome.enabled && !j.program.enabled) return casualRules(j, st);
  const ready = programReady(cfg) && !conv._noTools;
  const offer = j.program.pdf === "offer";
  const w = st.welcome ? welcomeText(j.welcome, st.welcome.option) : "";
  const material = ready
    ? st.program
      ? "YA SE ENVIARON los dos audios" + (offer ? " y se le ofreció el PDF" : (st.program.sent || []).includes("pdf") ? " y el PDF" : "") + ": no los vuelvas a mandar salvo que lo pida (presentar_programa con reenviar)."
      : "usá presentar_programa: manda el audio de los módulos 1 al 5, después el de los módulos 6 al 10 y " + (offer ? "al final le ofrece el programa de estudios completo en PDF" : "al final el PDF oficial de Personal Trainer") + ", en ese orden. No expliques los módulos vos por escrito antes" + (offer ? "." : " ni mandes el PDF por separado.")
    : "explicá el programa con lo que sabés, corto" + (offer ? " y ofrecé el programa de estudios en PDF (lo comparte un asesor)." : ".");
  const pdfRule = offer
    ? `PDF del programa: lo comparte un asesor. ${st.pdfRequest ? "YA PIDIÓ el PDF y quedó registrado: si pregunta, decile que un asesor se lo hará llegar en breve." : "Si dice que sí lo quiere (o lo pide en cualquier momento), usá solicitar_pdf y decile que un asesor se lo hará llegar y lo acompañará con sus dudas."} NUNCA digas que ya se lo enviaste ni prometas mandarlo vos.`
    : "";
  const salesRule = j.sales.enabled
    ? `Costos: cuando le des los precios, costos o formas de pago, usá pasar_a_ventas en ese mismo turno. Después de tu mensaje el sistema le manda el aviso de que un asesor de ventas lo contactará (planes de pago, tarjetas participantes y promociones) y la charla pasa al equipo comercial: vos no escribas ese aviso ni te despidas.${st.sales ? " (Ya se pasó a ventas en esta charla.)" : ""}`
    : "";
  return `
RECORRIDO APROBADO POR INNOVAFIT (manda sobre cualquier lección, regla o bienvenida anterior que diga otra cosa):
Etapa 1 · Bienvenida: ${st.welcome ? "YA SE ENVIÓ esta bienvenida (no la repitas, no te vuelvas a presentar ni uses otra bienvenida vieja):\n«" + w.replace(/\n+/g, " ") + "»" : j.welcome.enabled ? "la manda el sistema con el texto aprobado; no escribas otra bienvenida ni otro saludo de presentación." : "saludá breve como Giselle del equipo de InnovaFit."}
Etapa 2 · Necesidad: interpretá la intención y el contexto de lo que escribe. NO es un cuestionario. Si ya dijo lo que necesita, avanzá al siguiente paso:
- "Solamente quiero información" / "quiero info" / "cómo es el curso" → ${ready ? "presentá el programa de inmediato con presentar_programa" : "dale directamente la información del programa"} (sin preguntarle antes si es entrenador).
- "Quiero conocer los precios" / "cuánto cuesta" → dale ya los precios y promociones vigentes del catálogo${j.sales.enabled ? " (y usá pasar_a_ventas)" : ready && !st.program ? " y ofrecele mandarle la explicación del programa en dos audios cortos" : ""}.
- "Hola, quiero más información" / "me interesa" / "info" al empezar → la bienvenida ya le pregunta en qué etapa está: esperá su respuesta; si escribe eso de nuevo, presentá el programa.
- "No soy entrenador" → aceptalo y seguí; nunca le vuelvas a preguntar si es entrenador.
- "Estoy empezando desde cero" → explicá pensando en alguien que quiere iniciar (sin experiencia previa, cómo lo acompaña la certificación).
- "Ya tengo clientes" / ya entrena → orientá a la profesionalización y la certificación internacional (respaldo NCCA, más confianza y mejores resultados con sus clientes).
- Si responde a la pregunta de la bienvenida (en qué etapa está), eso ya es la respuesta: avanzá a presentar el programa adaptado a su caso.
- Nunca repitas una pregunta que ya hiciste o que ya contestó (mirá todo el historial y la ficha). Como mucho UNA pregunta por mensaje, y solo si de verdad la necesitás para avanzar.
Etapa 3 y 4 · Programa y material: ${material}
${pdfRule ? pdfRule + "\n" : ""}Etapa 5 · Seguimiento comercial: resolvé dudas, explicá beneficios y condiciones vigentes, detectá si quiere comprar y acompañalo a inscribirse. Conversación natural y orientada a la inscripción, sin respuestas repetitivas.
${salesRule ? salesRule + "\n" : ""}PRECISIÓN INSTITUCIONAL:
- ISSA es la International Sports Sciences Association. NCCA es la National Commission for Certifying Agencies. Escribí los nombres completos exactamente así cuando los uses.
- NCCA y NSCA son organizaciones distintas: nunca escribas NSCA en lugar de NCCA.
- La acreditación NCCA mencionala solo para la certificación que efectivamente la tiene según el catálogo o las lecciones (la de Entrenador Personal); si no estás seguro de que una certificación la tenga, no la menciones.
`;
}

/* ---------- Correcciones únicas al publicar ---------- */
// Desactiva las bienvenidas anteriores para que no compitan con la aprobada: flujos de "primer
// mensaje" que contestan y lecciones del agente que son una bienvenida. Queda registro para deshacerlo.
async function migrate() {
  await migrateV1();
  await migrateV2();
  await migrateV3();
  await migrateV4();
}

// Versión 4 (pedido del 19/12/2026): sin guiones. Se apagan la bienvenida fija, los audios del programa y
// el texto fijo de ventas; Giselle responde con sus palabras y lo que sabe. Vuelven a activarse las
// lecciones de saludo que la versión 1 había apagado. Siguen: pase a ventas, PDF por asesor, voz y seguimientos.
async function migrateV4() {
  if (await getSetting("journey_migration_v4", null)) return;
  const saved = (await getSetting("wa_agent", null)) || null;
  const done = { at: new Date().toISOString(), lessons: [], before: null };
  if (saved) {
    const j = saved.journey && typeof saved.journey === "object" ? saved.journey : {};
    done.before = { welcome: (j.welcome || {}).enabled, program: (j.program || {}).enabled, salesFixed: (j.sales || {}).fixed };
    await setSetting("wa_agent", { ...saved, journey: { ...j, welcome: { ...(j.welcome || {}), enabled: false }, program: { ...(j.program || {}), enabled: false }, sales: { ...(j.sales || {}), fixed: false } } });
  }
  const v1 = (await getSetting("journey_migration_v1", null)) || {};
  for (const l of v1.lessons || []) {
    const ok = await collection("clone_knowledge").update(l.id, { active: true }).then(() => true).catch(() => false);
    if (ok) done.lessons.push(l);
  }
  await setSetting("journey_migration_v4", done);
  console.log("[recorrido] ajustes v4 (sin guiones):", JSON.stringify(done));
}

// Versión 3 (pedido del 19/12/2026): Giselle responde a TODOS los contactos nuevos desde ahora, diga lo
// que diga el primer mensaje; nunca a alumnos; siempre con nota de voz (texto solo si falla la voz);
// los seguimientos solo para las charlas que empiezan desde ahora (no las que ya existían).
async function migrateV3() {
  if (await getSetting("journey_migration_v3", null)) return;
  const saved = (await getSetting("wa_agent", null)) || {};
  const now = new Date().toISOString();
  const next = { ...saved };
  const done = { at: now, before: { audience: saved.audience || "all", aiOnly: !!saved.aiOnly, teamPhrases: saved.teamPhrases || [], voice: (saved.voice || {}).mode || "", welcome: ((saved.journey || {}).welcome || {}).format || "" } };
  if (next.audience !== "new" || !next.newSince) { next.audience = "new"; next.newSince = now; }
  next.aiOnly = false;
  next.teamPhrases = [];
  next.skipStudents = true;
  next.voice = { ...(next.voice || {}), mode: "always" };
  const j = next.journey && typeof next.journey === "object" ? next.journey : {};
  next.journey = { ...j, welcome: { ...(j.welcome || {}), format: "voice" } };
  next.nudge = { ...(next.nudge || {}), since: now };
  await setSetting("wa_agent", next);
  done.newSince = next.newSince;
  await setSetting("journey_migration_v3", done);
  console.log("[recorrido] ajustes v3:", JSON.stringify(done));
}

// Versión 2 (documento "Correcciones y mejoras de programación Giselle"):
// "Hola, quiero más información" / "me interesa" ya no quedan para el equipo: las atiende Giselle;
// bienvenidas nuevas, en voz + texto; el PDF se ofrece (lo manda un asesor).
async function migrateV2() {
  if (await getSetting("journey_migration_v2", null)) return;
  const saved = (await getSetting("wa_agent", null)) || null;
  const done = { at: new Date().toISOString(), teamPhrasesRemoved: [], aiPhrasesAdded: [], welcome: [], pdf: null };
  if (saved) {
    const next = { ...saved };
    if (Array.isArray(next.teamPhrases)) {
      done.teamPhrasesRemoved = next.teamPhrases.filter(showsInterest);
      next.teamPhrases = next.teamPhrases.filter((p) => !showsInterest(p));
    }
    const ai = Array.isArray(next.aiPhrases) ? [...next.aiPhrases] : [];
    for (const p of ["quiero más información", "me interesa"]) if (!ai.some((x) => plainText(x) === plainText(p))) { ai.push(p); done.aiPhrasesAdded.push(p); }
    next.aiPhrases = ai;
    const j = next.journey && typeof next.journey === "object" ? { ...next.journey } : {};
    const w = { ...(j.welcome || {}) };
    if (String(w.text1 || "").trim().startsWith(OLD_WELCOME_START["1"])) { w.text1 = WELCOME["1"]; done.welcome.push("texto opción 1"); }
    if (String(w.text2 || "").trim().startsWith(OLD_WELCOME_START["2"])) { w.text2 = WELCOME["2"]; done.welcome.push("texto opción 2"); }
    if (!w.format || w.format === "text") { w.format = "both"; done.welcome.push("formato: nota de voz + texto"); }
    const g = { ...(j.program || {}) };
    if (g.pdf === undefined || g.pdf === true) { g.pdf = "offer"; done.pdf = "se ofrece (lo comparte un asesor)"; }
    next.journey = { ...j, welcome: w, program: g };
    if (next.voice && next.voice.say && !next.voice.say.NCCA) next.voice = { ...next.voice, say: { ...next.voice.say, NCCA: "En Si Si Ei" } };
    await setSetting("wa_agent", next);
  }
  await setSetting("journey_migration_v2", done);
  console.log("[recorrido] ajustes v2:", JSON.stringify(done));
}

async function migrateV1() {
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
  WELCOME, WELCOME_GUIDE, aiWelcomeInstruction, isFirstReply, DEFAULT_JOURNEY, journeyConfig, state, setState, needsWelcome, sendWelcome, welcomeText, pickOption,
  programReady, presentProgram, programAudio, warmProgram, pdfAsset, saveAsset, fileUrl, draftScripts, secondsOf, flowRules, migrate,
  requestPdf, salesTransfer, givesPrices, showsInterest, PDF_OFFER, SALES_MESSAGE, pdfMode,
};
