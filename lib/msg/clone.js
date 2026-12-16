// Mi clon: el asistente personal del admin de InnovaFit.
// Habla con él por Telegram (bot privado vinculado con un código de un uso) o por WhatsApp
// (escribiendo al número de InnovaFit desde uno de sus números). Lee todo el sistema
// (leads, inscripciones, alumnos, tickets, bandeja, promociones), propone cambios que se
// confirman con un "sí", recuerda datos, programa recordatorios, manda el resumen de la
// mañana y vigila lo importante. Lo que borra queda 30 días en la papelera.
const crypto = require("crypto");
const { collection, collections, filter, iso, digits, HttpError } = require("./db");
const { getSetting, setSetting } = require("./store");
const { activeAI, turn, ask, switchNotice } = require("./ai");
const { TZ, TZ_LABEL, PUBLIC_URL } = require("./config");
const tg = require("./telegram");
const media = require("./media");
const wa = require("./whatsapp");
const training = require("./training");
const brain = require("./brain");

/* =====================================================================
   Configuración
===================================================================== */
const CLONE_DEFAULTS = {
  enabled: false,
  name: "tu clon",
  persona: "",            // cómo querés que hable y qué priorice
  owner: "",              // usuario admin al que representa
  phones: [],             // tus números: lo que escriban al WhatsApp de InnovaFit va al clon
  autonomy: "confirm",    // confirm: todo cambio espera tu sí · direct: crea y edita solo (borrar y escribir a contactos siempre preguntan)
  telegram: { chatId: "", user: "" },
  morning: { enabled: true, hour: 8 },
  watch: { enabled: true, everyHours: 3, from: "09:00", to: "21:00", maxPerDay: 4 },
  voice: { ...media.VOICE_DEFAULTS, replies: "off" },
};
async function cloneConfig() {
  const s = (await getSetting("clone", null)) || {};
  return {
    ...CLONE_DEFAULTS, ...s,
    telegram: { ...CLONE_DEFAULTS.telegram, ...(s.telegram || {}) },
    morning: { ...CLONE_DEFAULTS.morning, ...(s.morning || {}) },
    watch: { ...CLONE_DEFAULTS.watch, ...(s.watch || {}) },
    voice: { ...CLONE_DEFAULTS.voice, ...(s.voice || {}) },
  };
}
async function saveCloneConfig(patch) {
  const cur = await cloneConfig();
  const next = { ...cur, ...patch };
  for (const k of ["telegram", "morning", "watch", "voice"]) if (patch[k]) next[k] = { ...cur[k], ...patch[k] };
  if (patch.phones) next.phones = [...new Set(patch.phones.map(digits).filter((p) => p.length >= 8))].slice(0, 5);
  await setSetting("clone", next);
  return next;
}

const hm = (d = new Date()) => d.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const longDate = () => new Date().toLocaleDateString("es-MX", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });

async function ownerUser() {
  const cfg = await cloneConfig();
  if (cfg.owner) { const u = await collection("users").getOne(cfg.owner).catch(() => null); if (u) return u; }
  return collection("users").getFirstListItem("role = 'admin'", { sort: "created" });
}

/* ---------- memoria: hechos, pendientes, recordatorios, registro ---------- */
const getFacts = async () => (await getSetting("clone_facts", [])) || [];
const setFacts = (l) => setSetting("clone_facts", l.slice(-60));
const getReminders = async () => (await getSetting("clone_reminders", [])) || [];
const setReminders = (l) => setSetting("clone_reminders", l.slice(-50));
const PENDING_TTL = 6 * 3600 * 1000;
const getPending = async () => ((await getSetting("clone_pending", [])) || []).filter((p) => Date.now() - p.at < PENDING_TTL);
const setPending = (l) => setSetting("clone_pending", l);

const logMsg = (channel, dir, text, meta) => collection("clone_log").create({ channel, dir, text: String(text || "").slice(0, 8000), meta: meta || {} }).catch(() => {});

async function recentChat(n = 16) {
  const r = await collection("clone_log").getList(1, n, { sort: "-created" }).catch(() => ({ items: [] }));
  return r.items.reverse().filter((m) => !(m.meta && m.meta.kind && m.meta.kind !== "chat")).map((m) => ({ role: m.dir === "in" ? "user" : "assistant", content: m.text }));
}

/* =====================================================================
   Qué puede ver y tocar
===================================================================== */
// Nunca: claves, ajustes internos ni la cola. users: se lee, no se edita por acá.
const BLOCKED = new Set(["msg_secrets", "msg_settings", "wa_jobs", "ai_memory", "clone_log", "msg_trash", "_superusers", "_mfas", "_otps", "_externalAuths", "_authOrigins"]);
const WRITABLE = new Set(["promo_leads", "inscriptions", "tickets", "wa_conversations", "attempts", "manuals", "programs", "promotions"]);
const DELETABLE = new Set(["promo_leads", "attempts", "wa_conversations", "manuals"]);
// Campos que solo cambia el servidor (pagos, Meta, cupos): el clon no los toca.
const PROTECTED = { promo_leads: ["paidAt", "purchaseSentAt", "purchasePixelAt", "eventId", "fbp", "fbc", "paidVia"], inscriptions: ["usedSlot", "saleApplied", "receipt"], programs: ["slotsTaken"] };
const HIDDEN = new Set(["password", "tokenKey", "answers", "questions"]);

let schemaCache = { at: 0, map: {} };
async function schema() {
  if (Date.now() - schemaCache.at < 10 * 60000) return schemaCache.map;
  const map = {};
  for (const c of await collections()) {
    if (c.system && c.name !== "users") continue;
    if (BLOCKED.has(c.name) || c.type === "view") continue;
    map[c.name] = c.fields.filter((f) => !f.hidden && !HIDDEN.has(f.name)).map((f) => ({ name: f.name, type: f.type, values: f.values, to: f.collectionId }));
  }
  const byId = Object.fromEntries((await collections()).map((c) => [c.id, c.name]));
  for (const fields of Object.values(map)) for (const f of fields) if (f.to) f.to = byId[f.to] || f.to;
  schemaCache = { at: Date.now(), map };
  return map;
}
const schemaText = (map, names) => (names || Object.keys(map)).filter((n) => map[n]).map((n) =>
  n + (WRITABLE.has(n) ? " (editable)" : " (solo lectura)") + ": " + map[n].map((f) => f.name + ":" + f.type + (f.values ? "[" + f.values.join("|") + "]" : "") + (f.to ? "→" + f.to : "")).join(", ")).join("\n");

const strip = (r) => { const o = {}; for (const [k, v] of Object.entries(r)) if (!HIDDEN.has(k) && !["collectionId", "collectionName"].includes(k)) o[k] = typeof v === "string" && v.length > 500 ? v.slice(0, 500) + "…" : v; return o; };

async function runRead(name, a) {
  const map = await schema();
  if (name === "campos") return { colecciones: schemaText(map, a.coleccion ? [a.coleccion] : undefined) };
  const col = String(a.coleccion || "");
  if (!map[col]) return { error: "Colección desconocida o bloqueada: " + col };
  const opts = { filter: a.filtro || "", sort: a.orden || "-created" };
  if (name === "contar") {
    const r = await collection(col).getList(1, 1, { filter: opts.filter, fields: "id" });
    return { total: r.totalItems };
  }
  const r = await collection(col).getList(1, Math.min(+a.limite || 15, 40), { ...opts, expand: a.expandir || "" });
  return { total: r.totalItems, items: r.items.map(strip) };
}

function checkWrite(col, data) {
  if (!WRITABLE.has(col)) return "No puedo modificar " + col + ".";
  const bad = Object.keys(data || {}).filter((k) => (PROTECTED[col] || []).includes(k));
  if (bad.length) return "Esos campos los maneja solo el sistema: " + bad.join(", ") + ".";
  if (col === "promo_leads" && data.status === "pagado") return "El pago de un lead se confirma desde Promo → Leads (dispara la conversión de Meta).";
  return null;
}

/* ---------- papelera ---------- */
async function trashAndDelete(col, id) {
  const rec = await collection(col).getOne(id);
  const label = rec.name || rec.title || rec.subject || rec.email || id;
  await collection("msg_trash").create({ col, rid: id, label: String(label).slice(0, 300), data: rec, restored: false });
  await collection(col).delete(id);
  return label;
}
async function restoreTrash(id) {
  const t = await collection("msg_trash").getOne(id);
  if (t.restored) return { ok: true, nota: "ya estaba recuperado" };
  const { id: rid, created, updated, collectionId, collectionName, expand, ...data } = t.data || {};
  const r = await collection(t.col).create({ id: rid, ...data }).catch(() => collection(t.col).create(data));
  await collection("msg_trash").update(t.id, { restored: true });
  return { ok: true, id: r.id, label: t.label };
}
async function purgeTrash() {
  const old = await collection("msg_trash").getFullList({ filter: filter("created < {:d}", { d: iso(Date.now() - 30 * 864e5) }), fields: "id" }).catch(() => []);
  for (const o of old) await collection("msg_trash").delete(o.id).catch(() => {});
}

/* =====================================================================
   Herramientas
===================================================================== */
const fn = (name, description, properties = {}, required = []) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const COL = { type: "string", description: "Nombre de la colección" };
const CLONE_TOOLS = [
  fn("campos", "Muestra las colecciones del sistema y sus campos (para armar filtros).", { coleccion: COL }),
  fn("buscar", "Busca registros. Filtro con sintaxis de PocketBase, ej: status = 'nuevo' && created >= '2026-12-01'.", { coleccion: COL, filtro: { type: "string" }, orden: { type: "string", description: "ej: -created" }, limite: { type: "number" }, expandir: { type: "string" } }, ["coleccion"]),
  fn("contar", "Cuenta registros que cumplen un filtro.", { coleccion: COL, filtro: { type: "string" } }, ["coleccion"]),
  fn("crear", "Crea un registro.", { coleccion: COL, datos: { type: "object" }, resumen: { type: "string", description: "Qué vas a hacer, en una línea para el dueño" } }, ["coleccion", "datos", "resumen"]),
  fn("actualizar", "Cambia campos de un registro.", { coleccion: COL, id: { type: "string" }, datos: { type: "object" }, resumen: { type: "string" } }, ["coleccion", "id", "datos", "resumen"]),
  fn("borrar", "Borra un registro (queda 30 días en la papelera). Siempre pide confirmación.", { coleccion: COL, id: { type: "string" }, resumen: { type: "string" } }, ["coleccion", "id", "resumen"]),
  fn("ver_papelera", "Lista lo que se borró en los últimos 30 días."),
  fn("recuperar", "Recupera algo de la papelera.", { id: { type: "string", description: "id del registro de la papelera" } }, ["id"]),
  fn("escribir_a_contacto", "Le manda un WhatsApp a una conversación de la bandeja (solo si la ventana de 24 h está abierta). Siempre pide confirmación.", { conversacion: { type: "string", description: "id de wa_conversations" }, texto: { type: "string" }, resumen: { type: "string" } }, ["conversacion", "texto", "resumen"]),
  fn("recordar", "Guarda un dato o una regla del dueño para siempre.", { dato: { type: "string" } }, ["dato"]),
  fn("olvidar", "Borra un dato guardado (por número o texto).", { cual: { type: "string" } }, ["cual"]),
  fn("recordatorio", "Programa un recordatorio para el dueño.", { texto: { type: "string" }, cuando: { type: "string", description: "Fecha y hora ISO en hora de México, ej 2026-12-14T09:00" } }, ["texto", "cuando"]),
  fn("cancelar_recordatorio", "Cancela un recordatorio (por número o texto).", { cual: { type: "string" } }, ["cual"]),
  fn("aprender", "Guarda como lección permanente algo que el dueño te explica (cómo trabaja, cómo vender, procesos, respuestas a objeciones). Pasá su explicación completa, no un resumen tuyo.", { explicacion: { type: "string" } }, ["explicacion"]),
  fn("buscar_conocimiento", "Busca en las lecciones que te enseñó el dueño y en los documentos de tu cerebro (PDF, Word). Usalo con palabras clave.", { q: { type: "string" } }, ["q"]),
];
const CONFIRM_ALWAYS = new Set(["borrar", "escribir_a_contacto"]);
const WRITES = new Set(["crear", "actualizar", "borrar", "escribir_a_contacto"]);

// Fecha local de México → Date. Acepta "2026-12-14T09:00" o con zona.
function localToDate(s) {
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(s)) return new Date(s);
  const guess = new Date(s + "Z");
  if (isNaN(guess)) return null;
  const off = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" })) - new Date(guess.toLocaleString("en-US", { timeZone: TZ }));
  return new Date(guess.getTime() + off);
}

async function execWrite(p) {
  if (p.tool === "crear") { const r = await collection(p.args.coleccion).create(p.args.datos); return "Creado (" + r.id + ")."; }
  if (p.tool === "actualizar") { await collection(p.args.coleccion).update(p.args.id, p.args.datos); return "Actualizado."; }
  if (p.tool === "borrar") { const l = await trashAndDelete(p.args.coleccion, p.args.id); return "Borrado \"" + l + "\" (queda 30 días en la papelera)."; }
  if (p.tool === "escribir_a_contacto") {
    const conv = await collection("wa_conversations").getOne(p.args.conversacion);
    await wa.sendMessage(conv, p.args.texto, { via: "clone" });
    return "Mensaje enviado a " + (conv.name || "+" + conv.phone) + ".";
  }
  return "Nada que hacer.";
}

async function runTool(name, a, ctx) {
  if (["campos", "buscar", "contar"].includes(name)) return runRead(name, a);
  if (name === "recordar") { const f = await getFacts(); f.push({ text: String(a.dato).slice(0, 400), at: Date.now() }); await setFacts(f); return { ok: true }; }
  if (name === "olvidar") {
    const f = await getFacts();
    const n = parseInt(a.cual, 10);
    const keep = f.filter((x, i) => !(n ? i + 1 === n : x.text.toLowerCase().includes(String(a.cual).toLowerCase())));
    await setFacts(keep);
    return { ok: true, borrados: f.length - keep.length };
  }
  if (name === "recordatorio") {
    const when = localToDate(String(a.cuando));
    if (!when || isNaN(when) || when < new Date(Date.now() - 60000)) return { error: "Fecha inválida o pasada." };
    const r = await getReminders();
    r.push({ id: crypto.randomBytes(4).toString("hex"), text: String(a.texto).slice(0, 300), at: when.getTime() });
    await setReminders(r.sort((x, y) => x.at - y.at));
    return { ok: true, para: when.toLocaleString("es-MX", { timeZone: TZ }) };
  }
  if (name === "cancelar_recordatorio") {
    const r = await getReminders();
    const n = parseInt(a.cual, 10);
    const keep = r.filter((x, i) => !(n ? i + 1 === n : x.text.toLowerCase().includes(String(a.cual).toLowerCase())));
    await setReminders(keep);
    return { ok: true, cancelados: r.length - keep.length };
  }
  if (name === "aprender") {
    if (ctx.readOnly) return { error: "En este modo solo leo." };
    const l = await training.learn(a.explicacion, { source: "texto" });
    return l ? { ok: true, leccion: l.title, contenido: l.content.slice(0, 600) } : { ok: false, nota: "No había nada concreto para aprender." };
  }
  if (name === "buscar_conocimiento") return { lecciones: await training.search(a.q), documentos: await brain.search(a.q, { limit: 6 }) };
  if (name === "ver_papelera") {
    const r = await collection("msg_trash").getList(1, 20, { filter: "restored = false", sort: "-created", fields: "id,col,label,created" });
    return { items: r.items };
  }
  if (name === "recuperar") return restoreTrash(a.id);
  if (WRITES.has(name)) {
    if (name !== "escribir_a_contacto") { const why = checkWrite(a.coleccion, a.datos || {}); if (why) return { error: why }; }
    if (name === "borrar" && !DELETABLE.has(a.coleccion)) return { error: "No borro registros de " + a.coleccion + " (archivalos o cambiá su estado)." };
    const p = { tool: name, args: a, summary: String(a.resumen || name).slice(0, 300) };
    if (ctx.readOnly) return { error: "En este modo solo leo." };
    if (ctx.cfg.autonomy === "direct" && !CONFIRM_ALWAYS.has(name)) {
      const done = await execWrite(p);
      ctx.done.push(p.summary);
      return { ok: true, hecho: done };
    }
    ctx.proposals.push(p);
    return { ok: true, nota: "Queda propuesto: el dueño lo confirma con un sí. No digas que ya está hecho." };
  }
  return { error: "herramienta desconocida" };
}

/* =====================================================================
   El cerebro
===================================================================== */
async function systemPrompt(cfg, channel, query = "") {
  const facts = await getFacts();
  const rem = await getReminders();
  const owner = await ownerUser().catch(() => null);
  const map = await schema();
  return `Sos ${cfg.name}, el clon y mano derecha de ${(owner && owner.name) || "el dueño"} en InnovaFit (certificaciones ISSA para entrenadores personales y campus online). Le hablás a él por ${channel === "telegram" ? "Telegram" : channel === "panel" ? "el chat del panel" : "WhatsApp"}.
Hoy es ${longDate()}, son las ${hm()} (${TZ_LABEL}).
${cfg.persona ? "\nCÓMO QUIERE QUE SEAS:\n" + cfg.persona + "\n" : ""}
LO QUE SABÉS DE ÉL (respetalo siempre):
${facts.map((f, i) => i + 1 + ". " + f.text).join("\n") || "(nada guardado todavía)"}${await training.knowledgeBlock().catch(() => "")}${await brain.brainBlock({ query }).catch(() => "")}

RECORDATORIOS PROGRAMADOS:
${rem.map((r, i) => i + 1 + ". " + new Date(r.at).toLocaleString("es-MX", { timeZone: TZ }) + " · " + r.text).join("\n") || "(ninguno)"}

EL SISTEMA (PocketBase). Colecciones clave: promo_leads (leads de promociones: status nuevo/contactado/en_checkout/pagado/descartado), inscriptions (inscripciones a certificaciones: por_validar = comprobante para revisar), users (role student/admin/agent), tickets (soporte; unreadTeam = sin atender), wa_conversations y wa_messages (bandeja de WhatsApp e Instagram; handoff = pide un asesor), programs (certificaciones y precios), promotions (promos con items y FAQ), attempts (evaluación diagnóstica), certificates, enrollments.
${schemaText(map)}
Fechas en filtros: 'AAAA-MM-DD HH:MM:SS' en UTC (México centro = UTC-6).

CÓMO TRABAJÁS:
- Antes de afirmar algo del sistema, buscalo. No inventes datos.
- ${cfg.autonomy === "direct" ? "Podés crear y actualizar directamente; borrar y escribirle a un contacto quedan propuestos para que él diga sí." : "Todo cambio (crear, actualizar, borrar, escribir a un contacto) queda propuesto: él lo confirma con un sí. Decí qué vas a hacer, no que ya lo hiciste."}
- Respondé corto y directo, en formato chat (sin títulos ni markdown pesado; listas cortas con "•" si hace falta).
- Si te cuenta una regla o dato corto suyo, guardalo con recordar. Si te explica cómo trabaja, un proceso, cómo vender o cómo responder algo, guardalo como lección con aprender (pasale su explicación completa).
- Hablá y decidí como él: usá su forma de expresarse y sus criterios de las lecciones.
- Links al panel: ${PUBLIC_URL}/admin`;
}

async function think({ channel, messages, readOnly = false }) {
  const cfg = await cloneConfig();
  const ai = await activeAI("clone");
  const ctx = { cfg, proposals: [], done: [], readOnly };
  const query = messages.filter((m) => m.role === "user").slice(-2).map((m) => m.content).join(" ");
  const convo = [{ role: "system", content: await systemPrompt(cfg, channel, query) }, ...messages];
  let reply = "";
  for (let step = 0; step < 8; step++) {
    if (!ai.agent) { reply = await ask(ai, { system: convo[0].content, messages }); break; }
    const msg = await turn(ai, { messages: convo, tools: CLONE_TOOLS, final: step >= 7, ms: 60000 });
    convo.push({ role: "assistant", content: msg.content || "", ...(msg.tool_calls && msg.tool_calls.length ? { tool_calls: msg.tool_calls } : {}), ...(msg._raw ? { _raw: msg._raw } : {}) });
    if (!msg.tool_calls || !msg.tool_calls.length) { reply = msg.content || ""; break; }
    for (const call of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse((call.function && call.function.arguments) || "{}"); } catch {}
      const result = await runTool(call.function && call.function.name, args, ctx).catch((e) => ({ error: e.message }));
      convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 12000) });
    }
  }
  const note = switchNotice(ai);
  return { reply: String(reply || "").trim() + (note ? "\n\n(" + note + ")" : ""), proposals: ctx.proposals, done: ctx.done };
}

const proposalText = (list) => list.length ? "\n\n❓ Espera tu sí:\n" + list.map((p) => p.n + ". " + p.summary).join("\n") + "\n\nRespondé “sí”, “sí 1”, “no” o “no 2”." : "";
const buttonsFor = (list) => list.length ? [list.length > 1 ? [{ text: "✅ Sí a todo", data: "ok:all" }, { text: "✖️ No a todo", data: "no:all" }] : [{ text: "✅ Sí", data: "ok:" + list[0].n }, { text: "✖️ No", data: "no:" + list[0].n }]] : undefined;

// "sí", "si 2", "dale", "no", "no 1" → decisión sobre lo pendiente.
function quickAnswer(text) {
  const t = String(text || "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[.!]+$/, "");
  const m = t.match(/^(si|sí|dale|ok|okay|confirmo|hacelo|de una|va|no|nop|cancela|cancelar)(?:\s+(?:a\s+)?(todo|todos|\d+(?:\s*(?:,|y)\s*\d+)*))?$/);
  if (!m) return null;
  const yes = !/^(no|nop|cancela|cancelar)$/.test(m[1]);
  const which = !m[2] || /todo/.test(m[2]) ? "all" : m[2].split(/\s*(?:,|y)\s*/).map(Number);
  return { yes, which };
}

async function resolvePending(yes, which) {
  const list = await getPending();
  if (!list.length) return null;
  const chosen = which === "all" ? list : list.filter((p) => which.includes(p.n));
  if (!chosen.length) return "No encuentro ese número entre lo pendiente.";
  const out = [];
  for (const p of chosen) {
    if (!yes) { out.push("✖️ " + p.summary + ": descartado."); continue; }
    try { out.push("✅ " + p.summary + ": " + (await execWrite(p))); } catch (e) { out.push("⚠️ " + p.summary + ": " + e.message); }
  }
  await setPending(list.filter((p) => !chosen.includes(p)));
  return out.join("\n");
}

// Una cola: los mensajes del dueño se atienden de a uno, en orden.
let chain = Promise.resolve();
// Respuesta a una lección aprendida, con botones para deshacer o compartir con el agente.
function lessonReply(l, trainingOn) {
  const text = "📚 Aprendí: " + l.title + "\n\n" + String(l.content).slice(0, 900) + (l.content.length > 900 ? "…" : "") +
    (l.replaced && l.replaced.length ? "\n\n♻️ Reemplaza lo que sabía sobre: " + l.replaced.join(", ") : "") +
    "\n\n" + (l.share_agent ? "🤝 También lo usa el agente que atiende a los contactos." : "🔒 Solo lo uso yo (no el agente de WhatsApp).") +
    (trainingOn ? "\n\nSeguí mandándome audios. Cuando termines: /listo" : "");
  const buttons = [[{ text: "↩️ Deshacer", data: "unlearn:" + l.id }, { text: l.share_agent ? "🔒 Solo para mí" : "🤝 Usar en el agente", data: "agent:" + l.id }]];
  return { text, buttons };
}

async function teach(channel, text, reply) {
  const tr = await training.getTraining();
  const audio = String(text).includes("🎤");
  const clean = String(text).replace(/🎤\s*/g, "").trim();
  const l = await training.learn(clean.replace(training.TRAIN_RE, "").trim() || clean, { source: audio ? "audio" : "texto", transcript: audio ? clean : "" });
  if (!l) { await reply("No encontré nada para aprender ahí. Contame cómo hacés algo, una regla o un dato y lo guardo."); return; }
  const r = lessonReply(l, tr.on);
  await reply(r.text, r.buttons);
  await logMsg(channel, "out", r.text, { kind: "chat" });
}

function handleOwner({ channel, text, reply, typing }) {
  const job = chain.then(async () => {
    await logMsg(channel, "in", text, { kind: "chat" });
    const cmd = String(text).trim().toLowerCase();
    if (cmd === "/entrenar") {
      await training.setTraining(true);
      await reply("🎓 Modo entrenamiento. Mandame audios (o textos) explicándome cómo trabajás: cómo vendés cada certificación, qué responder a las objeciones, cómo validás un pago, qué te importa en los reportes… Cada uno lo convierto en una lección que voy a respetar siempre. Cuando termines, escribí /listo.");
      return;
    }
    if (cmd === "/listo") {
      await training.setTraining(false);
      const n = (await training.list()).length;
      await reply("✅ Listo, salí del modo entrenamiento. Ya sé " + n + (n === 1 ? " lección" : " lecciones") + " (las ves y editás en el panel: Mensajes → Mi clon).");
      return;
    }
    if (cmd === "/lecciones") {
      const all = await training.list();
      await reply(all.length ? "📚 Lo que me enseñaste:\n" + all.map((l, i) => i + 1 + ". " + l.title).join("\n") : "Todavía no me enseñaste nada. Escribí /entrenar y mandame audios.");
      return;
    }
    const q = quickAnswer(text);
    if (q) {
      const done = await resolvePending(q.yes, q.which);
      if (done) { await reply(done); await logMsg(channel, "out", done, { kind: "chat" }); return; }
    }
    if (typing) typing();
    // entrenamiento: en modo /entrenar todo es lección; fuera del modo, si arranca con "aprendé…"
    if (!cmd.startsWith("/") && ((await training.getTraining()).on || training.TRAIN_RE.test(text))) return teach(channel, text, reply);
    const prompt = cmd === "/resumen" ? MORNING_PROMPT : cmd === "/ideas" ? IDEAS_PROMPT : cmd === "/pendientes" ? null : text;
    if (cmd === "/pendientes") {
      const list = await getPending();
      const msg = list.length ? proposalText(list).trim() : "No hay nada esperando tu sí.";
      await reply(msg, buttonsFor(list));
      return;
    }
    if (cmd === "/ayuda" || cmd === "/start") {
      await reply("Soy tu clon. Preguntame cómo vienen los leads, las inscripciones o los tickets; pedime que cambie un estado, que le escriba a un contacto o que te recuerde algo.\n\nPara entrenarme: /entrenar y mandame audios explicándome cómo trabajás (/listo para terminar). También sirve un audio que empiece con “aprendé que…”.\n\nSi me mandás un PDF o un Word, lo guardo en mi cerebro y lo uso para responder.\n\nComandos: /resumen, /ideas, /pendientes, /entrenar, /listo, /lecciones.");
      return;
    }
    const history = await recentChat(14);
    const { reply: answer, proposals } = await think({ channel, messages: [...history.slice(0, -1), { role: "user", content: prompt }] });
    let pending = await getPending();
    const base = pending.reduce((m, p) => Math.max(m, p.n), 0);
    const added = proposals.map((p, i) => ({ ...p, n: base + i + 1, at: Date.now() }));
    pending = [...pending, ...added];
    await setPending(pending);
    const text2 = (answer || "Listo.") + proposalText(added);
    await reply(text2, buttonsFor(added));
    await logMsg(channel, "out", text2, { kind: "chat" });
  }).catch(async (e) => {
    console.error("[clon]", e.message);
    await reply("No pude responder: " + e.message).catch(() => {});
  });
  chain = job;
  return job;
}

/* =====================================================================
   Canales
===================================================================== */
async function isOwnerConv(conv) {
  if (conv.platform === "instagram") return false;
  const cfg = await cloneConfig();
  if (!cfg.enabled || !cfg.phones.length) return false;
  const p = digits(conv.phone).slice(-10);
  return p.length === 10 && cfg.phones.some((x) => x.slice(-10) === p);
}

async function handleOwnerWhatsApp({ conv, message }) {
  const text = wa.said(message);
  await collection("wa_conversations").update(conv.id, { unread: 0, ai_mode: "off", tags: [...new Set([...(conv.tags || []), "clon"])] }).catch(() => {});
  if (!text) {
    if ((message.attachments || []).some(wa.isAudio)) {
      await wa.sendMessage(conv, "No pude escuchar el audio" + (message.transcript_error ? ": " + message.transcript_error : ". Revisá que haya una clave de Groq, OpenAI o Gemini en Conexión."), { via: "clone" }).catch(() => {});
    }
    return;
  }
  return handleOwner({ channel: "whatsapp", text, reply: (t) => wa.sendMessage(conv, String(t).replace(/\*\*(.+?)\*\*/g, "*$1*"), { via: "clone" }) });
}

async function ownerWaConv(cfg) {
  for (const p of cfg.phones) {
    const c = await collection("wa_conversations").getFirstListItem(filter("phone ~ {:p} && platform != 'instagram'", { p: p.slice(-10) }), { sort: "-last_at" }).catch(() => null);
    if (c) return c;
  }
  return null;
}

async function voiceNote(chatId, text, cfg) {
  try {
    const buf = await media.tts(text, cfg.voice);
    if (buf) await tg.sendVoiceTg(chatId, buf);
  } catch (e) { console.error("[clon] voz:", e.message); }
}

// Update de Telegram (webhook ya validado).
async function onTelegram(update) {
  const cfg = await cloneConfig();
  const cb = update.callback_query;
  const msg = update.message || (cb && cb.message);
  if (!msg) return;
  const chatId = String(msg.chat.id);

  // vinculación: /start <código>
  const text0 = String((update.message && (update.message.text || update.message.caption)) || "").trim();
  const pair = text0.match(/^\/start\s+([a-f0-9]{24})$/);
  if (pair) {
    const p = await getSetting("clone_pair", null);
    if (!p || p.code !== pair[1] || p.expires < Date.now()) return tg.sendTg(chatId, "Ese código venció. Generá uno nuevo en el panel: Mensajes → Mi clon.");
    await setSetting("clone_pair", null);
    await saveCloneConfig({ telegram: { chatId, user: (msg.from && (msg.from.username || msg.from.first_name)) || "" } });
    return tg.sendTg(chatId, "¡Listo! Quedé vinculado. Desde ahora te respondo acá. Probá: “¿cuántos leads nuevos hay hoy?”");
  }
  if (!cfg.telegram.chatId || chatId !== String(cfg.telegram.chatId)) return; // a otros no les contesta
  if (!cfg.enabled) return tg.sendTg(chatId, "Estoy apagado. Prendeme en Mensajes → Mi clon.");

  const reply = async (t, buttons) => {
    await tg.sendTg(chatId, t, buttons ? { buttons } : undefined);
    const mode = cfg.voice.replies;
    if (mode === "always" || (mode === "audio" && heard)) voiceNote(chatId, t, cfg);
  };
  let heard = false;

  if (cb) {
    await tg.tg("answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
    const [act, which] = String(cb.data || "").split(":");
    if (act === "unlearn") {
      const l = await training.unlearn(which).catch(() => null);
      return tg.sendTg(chatId, l ? "↩️ Olvidé “" + l.title + "”." + (l.restored && l.restored.length ? " Vuelvo a usar lo anterior: " + l.restored.join(", ") + "." : "") : "No encontré esa lección.");
    }
    if (act === "agent") {
      const l = await collection("clone_knowledge").getOne(which).catch(() => null);
      if (!l) return tg.sendTg(chatId, "No encontré esa lección.");
      await collection("clone_knowledge").update(l.id, { share_agent: !l.share_agent });
      return tg.sendTg(chatId, !l.share_agent ? "🤝 “" + l.title + "” ahora también lo usa el agente que atiende a los contactos." : "🔒 “" + l.title + "” queda solo para mí.");
    }
    const done = await resolvePending(act === "ok", which === "all" ? "all" : [Number(which)]);
    return tg.sendTg(chatId, done || "Ya no había nada pendiente.");
  }

  let text = text0;
  const m = update.message;
  // un PDF o Word mandado por Telegram va directo al cerebro
  if (m.document && !/^audio\//.test(m.document.mime_type || "")) {
    let kind = null;
    try { kind = brain.kindOf(m.document.file_name, m.document.mime_type); } catch (e) { return tg.sendTg(chatId, e.message); }
    if (kind) {
      tg.typing(chatId);
      try {
        const { buffer } = await tg.downloadTg(m.document.file_id);
        const d = await brain.addDoc(buffer, m.document.file_name, m.document.mime_type);
        return tg.sendTg(chatId, "🧠 Guardé “" + d.name + "” en mi cerebro (" + d.chars.toLocaleString("es-MX") + " caracteres). Ya lo uso para responder. Lo editás o lo compartís con el agente en el panel: Mensajes → Mi clon.");
      } catch (e) { return tg.sendTg(chatId, "No pude leer el documento: " + e.message); }
    }
  }
  const audio = m.voice || m.audio ||(m.document && /^audio\//.test(m.document.mime_type || "") ? m.document : null);
  if (audio) {
    tg.typing(chatId);
    try {
      const { buffer, mime } = await tg.downloadTg(audio.file_id);
      const said = (await media.transcribe(buffer, audio.mime_type || mime)).text;
      // "🎤" marca que vino de un audio; un pie de foto con "aprendé…" lo vuelve lección
      text = (training.TRAIN_RE.test(text0) ? text0 + " " : "") + "🎤 " + said;
      heard = true;
    } catch (e) {
      return tg.sendTg(chatId, "No pude escuchar el audio: " + e.message);
    }
  }
  if (!text && (m.photo || m.document)) text = "(Te mandé un archivo; por ahora solo leo texto y audios. Decime qué necesitás.)";
  if (!text) return;
  return handleOwner({ channel: "telegram", text, reply, typing: () => tg.typing(chatId) });
}

/* =====================================================================
   Por su cuenta: avisar, resumen de la mañana, recordatorios y vigía
===================================================================== */
async function deliver(text, { kind = "proactive", buttons } = {}) {
  const cfg = await cloneConfig();
  if (cfg.telegram.chatId && (await tg.botInfo())) {
    await tg.sendTg(cfg.telegram.chatId, text, buttons ? { buttons } : undefined);
    await logMsg("telegram", "out", text, { kind });
    if (cfg.voice.alerts && cfg.voice.replies !== "off") voiceNote(cfg.telegram.chatId, String(text).replace(/^👀\s*/, ""), cfg);
    return "telegram";
  }
  const conv = await ownerWaConv(cfg);
  if (conv && conv.window_until && new Date(String(conv.window_until).replace(" ", "T")) > new Date()) {
    await wa.sendMessage(conv, text, { via: "clone" });
    await logMsg("whatsapp", "out", text, { kind });
    return "whatsapp";
  }
  const owner = await ownerUser().catch(() => null);
  if (owner) await wa.notifyTeam({ title: "Tu clon tiene algo para contarte", body: String(text).slice(0, 900), url: "#/mensajes/clon", users: [owner.id], push: true });
  await logMsg("panel", "out", text, { kind });
  return "panel";
}

const MORNING_PROMPT = `Armá mi resumen de la mañana de InnovaFit. Revisá el sistema antes de escribir: leads de promo nuevos de ayer y hoy (promo_leads), los que quedaron en checkout sin pagar, inscripciones por validar (inscriptions status por_validar), ventas pagadas ayer, tickets de soporte sin atender (unreadTeam = true), conversaciones de WhatsApp que piden un asesor (wa_conversations handoff = true y status = 'open') y promociones que terminan pronto.
Formato chat, máximo unas 15 líneas:
- Lo urgente de hoy.
- Plata: ventas de ayer y lo que está por cobrarse.
- Qué necesita una decisión mía.
- 3 sugerencias concretas para vender más hoy, la más importante primero, cada una con el porqué.
Si una parte no tiene novedades, salteala. Arrancá con un saludo corto.`;
const IDEAS_PROMPT = `Pensá como mi socio y dame 5 ideas concretas para que InnovaFit venda más certificaciones esta semana, basadas en los datos reales (leads por estado, checkouts sin terminar, evaluaciones aprobadas que no compraron, promociones vigentes, charlas de WhatsApp sin cerrar). Cada una: qué hacer, con quién y por qué, en 1 o 2 líneas. Ordenalas por impacto.`;

async function morningBrief() {
  const cfg = await cloneConfig();
  const { reply } = await think({ channel: cfg.telegram.chatId ? "telegram" : "whatsapp", messages: [{ role: "user", content: MORNING_PROMPT }], readOnly: true });
  return deliver(reply, { kind: "morning" });
}

async function watchRun(cfg, since) {
  const owner = await ownerUser();
  const news = await collection("team_notifications").getList(1, 40, { filter: filter("user = {:u} && created > {:s}", { u: owner.id, s: iso(since) }), sort: "created", fields: "title,body,created" }).catch(() => ({ items: [] }));
  if (!news.items.length) return null;
  const told = await collection("clone_log").getList(1, 20, { filter: filter("dir = 'out' && created >= {:d}", { d: iso(Date.now() - 864e5) }), sort: "-created", fields: "text" }).catch(() => ({ items: [] }));
  const prompt = `Sos mi vigía. Novedades del sistema desde las ${hm(since)}:
${news.items.map((n) => "- " + hm(new Date(n.created.replace(" ", "T"))) + " · " + n.title + (n.body ? ": " + n.body : "")).join("\n")}

Lo que ya te dije hoy (no lo repitas):
${told.items.map((m) => "- " + String(m.text).slice(0, 200)).join("\n") || "- nada"}

Decidí si hay algo que tenga que saber YA (un lead caliente que pide asesor, un pago para validar, un reclamo) o una sugerencia valiosa y nueva. No me avises de cada mensaje. Si no hay nada que valga interrumpirme, respondé exactamente [NADA]. Si hay, 1 a 4 líneas, directo, con qué haría yo.`;
  const { reply } = await think({ channel: cfg.telegram.chatId ? "telegram" : "whatsapp", messages: [{ role: "user", content: prompt }], readOnly: true });
  if (!reply || /\[NADA\]/i.test(reply)) return null;
  return deliver("👀 " + reply, { kind: "watch" });
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const cfg = await cloneConfig();
    if (!cfg.enabled) return;
    const reachable = cfg.telegram.chatId || cfg.phones.length;
    const rem = await getReminders();
    const due = rem.filter((r) => r.at <= Date.now());
    if (due.length) {
      await setReminders(rem.filter((r) => r.at > Date.now()));
      for (const r of due) await deliver("⏰ Recordatorio: " + r.text, { kind: "reminder" }).catch((e) => console.error("[clon] recordatorio:", e.message));
    }
    const runs = (await getSetting("clone_runs", null)) || {};
    const h = Number(hm().slice(0, 2));
    if (reachable && cfg.morning.enabled && runs.morning !== today() && h >= cfg.morning.hour && h < cfg.morning.hour + 3) {
      await setSetting("clone_runs", { ...runs, morning: today() });
      await morningBrief().catch((e) => console.error("[clon] resumen:", e.message));
    }
    const w = cfg.watch, now = hm();
    const inside = w.from <= w.to ? now >= w.from && now < w.to : now >= w.from || now < w.to;
    const fresh = (await getSetting("clone_runs", null)) || {};
    const count = fresh.watchDay === today() ? fresh.watchCount || 0 : 0;
    const last = fresh.watchAt || Date.now() - 3 * 3600 * 1000;
    if (reachable && w.enabled && inside && count < w.maxPerDay && Date.now() - last >= w.everyHours * 3600 * 1000) {
      await setSetting("clone_runs", { ...fresh, watchAt: Date.now() });
      const sent = await watchRun(cfg, new Date(last)).catch((e) => { console.error("[clon] vigía:", e.message); return null; });
      if (sent) await setSetting("clone_runs", { ...((await getSetting("clone_runs", null)) || {}), watchDay: today(), watchCount: count + 1 });
    }
    const r2 = (await getSetting("clone_runs", null)) || {};
    if (r2.purge !== today() && h >= 4) {
      await setSetting("clone_runs", { ...r2, purge: today() });
      await purgeTrash();
    }
  } catch (e) {
    if (e.status !== 404) console.error("[clon] tick:", e.message);
  } finally {
    ticking = false;
  }
}

function startClone() {
  const auto = require("./automation");
  auto.ownerHooks.isOwnerConv = isOwnerConv;
  auto.ownerHooks.handleOwner = handleOwnerWhatsApp;
  setTimeout(tick, 30000).unref();
  setInterval(tick, 60000).unref();
}

async function newPairCode() {
  const code = crypto.randomBytes(12).toString("hex");
  await setSetting("clone_pair", { code, expires: Date.now() + 15 * 60000 });
  return code;
}

// Chat desde el panel (para probarlo sin Telegram).
function panelChat(text) {
  return new Promise((resolve) => {
    let out = "";
    handleOwner({ channel: "panel", text, reply: async (t) => { out += (out ? "\n\n" : "") + t; } }).then(() => resolve(out));
  });
}

async function cloneOverview() {
  const [cfg, facts, reminders, pending, log, trash, bot] = await Promise.all([
    cloneConfig(), getFacts(), getReminders(), getPending(),
    collection("clone_log").getList(1, 30, { sort: "-created" }).then((r) => r.items.reverse()).catch(() => []),
    collection("msg_trash").getList(1, 20, { filter: "restored = false", sort: "-created", fields: "id,col,label,created" }).then((r) => r.items).catch(() => []),
    tg.botInfo(),
  ]);
  const studio = await wa.waAccount();
  const [knowledge, trainingState] = await Promise.all([training.list(), training.getTraining()]);
  return { cfg, facts, reminders, pending, log, trash, bot, studioPhone: (studio && studio.phone) || "", voices: media.VOICE_MODELS, knowledge, training: trainingState };
}

module.exports = {
  CLONE_DEFAULTS, cloneConfig, saveCloneConfig, getFacts, setFacts, getReminders, setReminders, getPending, setPending,
  resolvePending, restoreTrash, onTelegram, deliver, startClone, newPairCode, panelChat, cloneOverview, morningBrief, isOwnerConv,
};
