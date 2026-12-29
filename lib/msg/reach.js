// Avisos por WhatsApp:
//  - Automáticos (cada 10 min): bienvenida al lead de promo, checkout sin terminar,
//    pago validado / acceso enviado, resultado de la evaluación y ticket respondido.
//  - Difusión: un mensaje a un segmento (leads de una promo, alumnos, evaluados…),
//    enviado de a uno con pausa, en segundo plano.
// Si la ventana de 24 h está abierta va como texto libre; si no, con la plantilla aprobada
// por Meta (se crean desde el panel con un clic). Cada envío queda en reach_log y no se repite.
const { collection, filter, iso, digits, sleep } = require("./db");
const { getSetting, setSetting } = require("./store");
const { zernio } = require("./zernio");
const { PUBLIC_URL, TZ, TPL_LANG } = require("./config");
const wa = require("./whatsapp");

const first = (n) => String(n || "").trim().split(/\s+/)[0] || "";
const clean = (v) => String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 900) || "-";
const render = (text, params) => text.replace(/\{\{(\d+)\}\}/g, (_, n) => clean(params[n - 1]));
const at = (d) => new Date(String(d).replace(" ", "T"));

/* ---------- plantillas ---------- */
// Reglas de Meta: ninguna variable al principio ni al final, ni pegadas, y valores sin saltos de línea.
const TEMPLATES = {
  lead: {
    name: "innovafit_bienvenida_lead", label: "Bienvenida al lead de la promo", category: "UTILITY",
    text: "Hola {{1}}, gracias por tu interés en {{2}} con InnovaFit. Aquí tienes toda la información y la promoción vigente: {{3}} . Si tienes dudas, responde este mensaje y un asesor te ayuda.",
    example: ["Ana", "la Certificación de Entrenador Personal ISSA", "https://campusinnovafit.tech/promo/buen-fin"],
  },
  checkout: {
    name: "innovafit_checkout_pendiente", label: "Pago sin terminar", category: "UTILITY",
    text: "Hola {{1}}, vimos que empezaste tu inscripción a {{2}} y el pago no se completó. Puedes retomarla aquí: {{3}} . Si tuviste algún problema, responde este mensaje y te ayudamos.",
    example: ["Ana", "la Certificación de Entrenador Personal ISSA", "https://campusinnovafit.tech/promo/buen-fin"],
  },
  pago: {
    name: "innovafit_pago_validado", label: "Pago validado / acceso enviado", category: "UTILITY",
    text: "Hola {{1}}, tu pago de {{2}} fue validado. {{3}} Entra al campus aquí: {{4}} . ¡Bienvenido a InnovaFit!",
    example: ["Ana", "la Certificación de Entrenador Personal ISSA", "En breve recibes en tu correo el acceso a la plataforma de ISSA.", "https://campusinnovafit.tech/campus"],
  },
  evaluacion: {
    name: "innovafit_resultado_evaluacion", label: "Resultado de la evaluación", category: "UTILITY",
    text: "Hola {{1}}, gracias por hacer la evaluación diagnóstica de InnovaFit. Tu resultado fue {{2}}. {{3}} Responde este mensaje si quieres que un asesor te recomiende la certificación ideal para ti.",
    example: ["Ana", "82%", "¡Aprobaste! Ya tienes acceso al curso de regalo en el campus."],
  },
  ticket: {
    name: "innovafit_ticket_respondido", label: "Consulta de soporte respondida", category: "UTILITY",
    text: "Hola {{1}}, respondimos tu consulta \"{{2}}\" en el campus de InnovaFit. Puedes verla aquí: {{3}} . ¡Gracias!",
    example: ["Ana", "No puedo ver el módulo 3", "https://campusinnovafit.tech/campus"],
  },
  acompanamiento: {
    name: "innovafit_acompanamiento", label: "Acompañamiento al alumno (avance y acreditación)", category: "MARKETING",
    text: "Hola {{1}}, {{2}} Entra a tu campus aquí: {{3}} . ¡Estamos contigo en cada paso!",
    example: ["Ana", "¡ya vas a la mitad de tu curso y vas increíble!", "https://campusinnovafit.tech/campus"],
  },
  alerta: {
    name: "innovafit_alerta_equipo", label: "Alerta al equipo (un cliente espera)", category: "UTILITY",
    text: "Alerta de InnovaFit: {{1}} espera que lo atiendas. Motivo: {{2}}. Último mensaje del cliente: {{3}} . Abre la charla aquí: {{4}} para responderle.",
    example: ["Ana López", "pidió precio", "¿Cuánto cuesta la certificación?", "https://campusinnovafit.tech/admin"],
  },
  difusion: {
    name: "innovafit_novedades", label: "Difusión (mensaje libre)", category: "MARKETING",
    text: "Hola {{1}}, te escribimos de InnovaFit. {{2}} Responde este mensaje si quieres más información.",
    example: ["Ana", "Esta semana abrimos cupos con 40% de descuento en la Certificación de Entrenador Personal ISSA."],
  },
};

let tplCache = null;
async function templateStatus({ fresh = false } = {}) {
  if (!fresh && tplCache && Date.now() - tplCache.at < 15 * 60000) return tplCache.map;
  const acc = await wa.waAccount();
  if (!acc || !acc.id) return {};
  const r = await zernio("/whatsapp/templates", { query: { accountId: acc.id } });
  const map = {};
  for (const t of r.templates || []) if (!map[t.name] || t.language === TPL_LANG) map[t.name] = { status: t.status, language: t.language, reason: t.rejected_reason || t.reason || "" };
  tplCache = { at: Date.now(), map };
  return map;
}

async function createTemplates(only) {
  const acc = await wa.waAccount();
  if (!acc || !acc.id) throw Object.assign(new Error("Primero conectá el WhatsApp de InnovaFit en Mensajes → Conexión."), { status: 409 });
  const have = await templateStatus({ fresh: true }).catch(() => ({}));
  const out = [];
  for (const t of Object.entries(TEMPLATES).filter(([k]) => !only || only.includes(k)).map(([, v]) => v)) {
    if (have[t.name] && have[t.name].status !== "REJECTED") { out.push({ name: t.name, status: have[t.name].status, already: true }); continue; }
    try {
      const r = await zernio("/whatsapp/templates", { method: "POST", body: { accountId: acc.id, name: t.name, category: t.category, language: TPL_LANG, components: [{ type: "body", text: t.text, example: { body_text: [t.example] } }] } });
      out.push({ name: t.name, status: (r.template && r.template.status) || "PENDING" });
    } catch (e) {
      out.push({ name: t.name, status: "ERROR", error: e.message });
    }
  }
  tplCache = null;
  return out;
}

/* ---------- a quién ---------- */
// Número con código de país (México por defecto). Los datos guardan país y número por separado.
function waNumber(country, phone) {
  let d = digits(phone);
  if (!d) return "";
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length > 10) return d;
  const c = digits(country) || "52";
  return d.length >= 7 ? c + d : "";
}

async function convFor(phone) {
  if (!phone) return null;
  return collection("wa_conversations").getFirstListItem(filter("phone ~ {:p} && platform != 'instagram'", { p: phone.slice(-10) }), { sort: "-last_at" }).catch(() => null);
}
const windowOpen = (c) => c && c.window_until && at(c.window_until) > new Date(Date.now() + 5 * 60000);

// text: versión libre, para cuando la ventana de 24 h está abierta (si no, el texto de la plantilla)
async function sendWhatsApp({ phone, name, tpl, params, text: free, via = "reach" }) {
  const acc = await wa.waAccount();
  if (!acc || !acc.id) throw new Error("WhatsApp de InnovaFit sin conectar");
  const text = render(tpl.text, params);
  const conv = await convFor(phone);
  if (conv && windowOpen(conv)) {
    await wa.sendMessage(conv, free || text, { via });
    return "texto";
  }
  const st = ((await templateStatus())[tpl.name] || {}).status;
  if (st !== "APPROVED") throw new Error(st ? "la plantilla \"" + tpl.label + "\" está " + (st === "PENDING" ? "en revisión de Meta" : st) : "falta crear la plantilla \"" + tpl.label + "\" (Mensajes → Avisos)");
  const values = params.map(clean);
  if (conv && conv.zid) {
    const r = await zernio("/inbox/conversations/" + encodeURIComponent(conv.zid) + "/messages", {
      method: "POST",
      body: { accountId: conv.account || acc.id, template: { elements: [{ name: tpl.name, language: TPL_LANG, components: [{ type: "body", parameters: values.map((t) => ({ type: "text", text: t })) }] }] } },
    });
    await wa.saveMessage(conv, { zid: (r.data && r.data.messageId) || r.messageId || "", dir: "out", text, via, status: "sent" });
    return "plantilla";
  }
  const r = await zernio("/inbox/conversations", { method: "POST", body: { accountId: acc.id, participantId: phone, templateName: tpl.name, templateLanguage: TPL_LANG, templateParams: values } });
  const zid = r.data && r.data.conversationId;
  if (zid) {
    const c = await wa.upsertConversation({ zid, platform: "whatsapp", account: acc.id, phone, name });
    await wa.saveMessage(c, { zid: (r.data && r.data.messageId) || "", dir: "out", text, via, status: "sent" });
  }
  return "plantilla";
}

/* ---------- configuración ---------- */
const KINDS = {
  lead: "Bienvenida a cada lead nuevo de la promo",
  checkout: "Recordatorio a quien abrió el pago y no lo terminó",
  pago: "Aviso de pago validado / acceso enviado",
  evaluacion: "Resultado de la evaluación diagnóstica",
  ticket: "Aviso de consulta de soporte respondida",
  bienvenida: "Bienvenida cálida (con nota de voz si está activada) cuando un lead del pipeline pasa a Pagado",
  avance: "Ánimo al alumno cuando llega al 50 % y cuando termina un curso",
  acreditado: "Felicitación al acreditar, con pedido de referidos",
};
const REACH_DEFAULTS = { enabled: false, kinds: { lead: true, checkout: true, pago: true, evaluacion: false, ticket: true, bienvenida: true, avance: true, acreditado: true }, checkoutHours: 3, hours: { from: "09:00", to: "21:00" } };
async function reachConfig() {
  const s = (await getSetting("reach", null)) || {};
  return { ...REACH_DEFAULTS, ...s, kinds: { ...REACH_DEFAULTS.kinds, ...(s.kinds || {}) }, hours: { ...REACH_DEFAULTS.hours, ...(s.hours || {}) } };
}
const saveReachConfig = async (patch) => { const next = { ...(await reachConfig()), ...patch }; await setSetting("reach", next); return next; };
const hhmm = () => new Date().toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

// Un aviso con deduplicación por key. Devuelve "texto" | "plantilla" | "dup" | error.
async function reach({ key, kind, phone, name, tpl, params }) {
  if (key) {
    const dup = await collection("reach_log").getFirstListItem(filter("key = {:k}", { k: key })).catch(() => null);
    if (dup) return "dup";
  }
  let ok = true, detail = "";
  try {
    detail = await sendWhatsApp({ phone, name, tpl, params });
  } catch (e) {
    ok = false;
    detail = e.message;
  }
  if (key) await collection("reach_log").create({ key, kind, phone, name: String(name || "").slice(0, 160), ok, detail: String(detail).slice(0, 500) }).catch(() => {});
  if (!ok) throw new Error(detail);
  return detail;
}

/* ---------- los avisos automáticos ---------- */
async function promoUrl(promotionId) {
  const p = promotionId ? await collection("promotions").getOne(promotionId).catch(() => null) : await collection("promotions").getFirstListItem("status = 'activa'", { sort: "-landing" }).catch(() => null);
  return p && p.slug ? PUBLIC_URL + "/promo/" + p.slug : PUBLIC_URL + "/";
}

async function scan() {
  const cfg = await reachConfig();
  if (!cfg.enabled) return { skipped: "apagado" };
  const h = hhmm();
  if (h < cfg.hours.from || h >= cfg.hours.to) return { skipped: "fuera de horario" };
  if (!((await wa.waAccount()) || {}).id) return { skipped: "sin WhatsApp" };
  const since = (hours) => iso(Date.now() - hours * 3600000);
  const sent = [];
  const tryOne = async (args) => {
    try { const r = await reach(args); if (r !== "dup") sent.push(args.key); } catch (e) { console.error("[avisos]", args.key, e.message); }
  };
  const k = cfg.kinds;

  if (k.lead) {
    const leads = await collection("promo_leads").getFullList({ filter: filter("status = 'nuevo' && created >= {:s} && phone != ''", { s: since(48) }) }).catch(() => []);
    for (const l of leads) {
      const phone = waNumber(l.country, l.phone);
      if (phone) await tryOne({ key: "lead:" + l.id, kind: "lead", phone, name: l.name, tpl: TEMPLATES.lead, params: [first(l.name), l.programTitle || "nuestras certificaciones", await promoUrl(l.promotion)] });
    }
  }
  if (k.checkout) {
    const leads = await collection("promo_leads").getFullList({ filter: filter("status = 'en_checkout' && checkoutAt <= {:a} && checkoutAt >= {:b} && phone != ''", { a: since(+cfg.checkoutHours || 3), b: since(72) }) }).catch(() => []);
    for (const l of leads) {
      const phone = waNumber(l.country, l.phone);
      if (phone) await tryOne({ key: "checkout:" + l.id, kind: "checkout", phone, name: l.name, tpl: TEMPLATES.checkout, params: [first(l.name), l.programTitle || "tu certificación", await promoUrl(l.promotion)] });
    }
  }
  if (k.pago) {
    const ins = await collection("inscriptions").getFullList({ filter: filter("(status = 'pagado' || status = 'acceso') && updated >= {:s} && phone != ''", { s: since(48) }) }).catch(() => []);
    for (const i of ins) {
      const phone = waNumber(i.country, i.phone);
      const extra = i.status === "acceso" ? "Ya te enviamos el acceso a tu correo." : "En breve recibes en tu correo el acceso a la plataforma de ISSA.";
      if (phone) await tryOne({ key: "pago:" + i.id + ":" + i.status, kind: "pago", phone, name: i.name, tpl: TEMPLATES.pago, params: [first(i.name), i.programTitle || "tu certificación", extra, PUBLIC_URL + "/campus"] });
    }
  }
  if (k.evaluacion) {
    const att = await collection("attempts").getFullList({ filter: filter("created >= {:s} && phone != ''", { s: since(24) }) }).catch(() => []);
    for (const a of att) {
      const phone = waNumber(a.country, a.phone);
      const extra = a.passed ? "¡Aprobaste! Ya tienes acceso al curso de regalo en el campus." : "Te recomendamos repasar los temas y volver a intentarlo.";
      if (phone) await tryOne({ key: "eval:" + a.id, kind: "evaluacion", phone, name: a.name, tpl: TEMPLATES.evaluacion, params: [first(a.name), Math.round(a.score || 0) + "%", extra] });
    }
  }
  if (k.ticket) {
    const tks = await collection("tickets").getFullList({ filter: filter("status = 'respondido' && unreadUser = true && lastAt >= {:s}", { s: since(24) }), expand: "user" }).catch(() => []);
    for (const t of tks) {
      const u = t.expand && t.expand.user;
      // espera 30 min: si lo ve en el campus antes, no hace falta avisar
      if (!u || at(t.lastAt) > new Date(Date.now() - 30 * 60000)) continue;
      const phone = waNumber(u.country, u.phone);
      if (phone) await tryOne({ key: "ticket:" + t.id + ":" + t.lastAt, kind: "ticket", phone, name: u.name, tpl: TEMPLATES.ticket, params: [first(u.name), t.subject, PUBLIC_URL + "/campus"] });
    }
  }
  try { sent.push(...(await require("./care").careScan(cfg))); } catch (e) { console.error("[acompañamiento]", e.message); }
  return { sent: sent.length };
}

/* ---------- difusión ---------- */
const SEGMENTS = {
  leads: "Leads de promociones",
  students: "Alumnos del campus",
  inscriptions: "Inscriptos a certificaciones",
  attempts: "Personas que hicieron la evaluación",
  conversations: "Contactos de la bandeja de WhatsApp",
};

// Lista de destinatarios (sin repetir número). opts: { segment, status, promotion, course, passed, tag }
async function audience(opts = {}) {
  let rows = [];
  const s = opts.segment;
  if (s === "leads") {
    const f = ["phone != ''"];
    if (opts.status) f.push(filter("status = {:s}", { s: opts.status }));
    if (opts.promotion) f.push(filter("promotion = {:p}", { p: opts.promotion }));
    rows = (await collection("promo_leads").getFullList({ filter: f.join(" && "), sort: "-created", fields: "id,name,country,phone,status" })).map((l) => ({ name: l.name, phone: waNumber(l.country, l.phone) }));
  } else if (s === "students") {
    const f = ["role = 'student' && phone != ''"];
    if (opts.course) f.push(filter("courses ~ {:c}", { c: opts.course }));
    rows = (await collection("users").getFullList({ filter: f.join(" && "), fields: "id,name,country,phone" })).map((u) => ({ name: u.name, phone: waNumber(u.country, u.phone) }));
  } else if (s === "inscriptions") {
    const f = ["phone != ''"];
    if (opts.status) f.push(filter("status = {:s}", { s: opts.status }));
    rows = (await collection("inscriptions").getFullList({ filter: f.join(" && "), fields: "id,name,country,phone" })).map((i) => ({ name: i.name, phone: waNumber(i.country, i.phone) }));
  } else if (s === "attempts") {
    const f = ["phone != ''"];
    if (opts.passed === "si") f.push("passed = true");
    if (opts.passed === "no") f.push("passed = false");
    rows = (await collection("attempts").getFullList({ filter: f.join(" && "), sort: "-created", fields: "id,name,country,phone" })).map((a) => ({ name: a.name, phone: waNumber(a.country, a.phone) }));
  } else if (s === "conversations") {
    const f = ["platform != 'instagram' && phone != ''"];
    if (opts.tag) f.push(filter("tags ~ {:t}", { t: opts.tag }));
    rows = (await collection("wa_conversations").getFullList({ filter: f.join(" && "), fields: "id,name,phone" })).map((c) => ({ name: c.name, phone: c.phone }));
  }
  const seen = new Set();
  return rows.filter((r) => r.phone && r.phone.length >= 10 && !seen.has(r.phone.slice(-10)) && seen.add(r.phone.slice(-10)));
}

let running = null;
async function broadcastState() {
  return (await getSetting("reach_broadcast", null)) || null;
}

// Arranca una difusión en segundo plano (una por vez).
async function startBroadcast({ opts, message, user }) {
  if (running) throw Object.assign(new Error("Ya hay una difusión en curso. Esperá a que termine."), { status: 409 });
  const text = String(message || "").replace(/[\r\n\t]+/g, " ").trim();
  if (text.length < 10) throw Object.assign(new Error("Escribí el mensaje de la difusión (mínimo 10 caracteres)."), { status: 400 });
  if (text.length > 700) throw Object.assign(new Error("El mensaje es muy largo para una plantilla (máximo 700 caracteres)."), { status: 400 });
  const list = await audience(opts);
  if (!list.length) throw Object.assign(new Error("Ese segmento no tiene contactos con WhatsApp."), { status: 400 });
  const st = ((await templateStatus({ fresh: true }).catch(() => ({})))[TEMPLATES.difusion.name] || {}).status;
  if (st !== "APPROVED") throw Object.assign(new Error("La plantilla de difusión todavía no está aprobada por Meta (" + (st || "sin crear") + "). Creala en Avisos → Plantillas."), { status: 409 });
  const id = Date.now().toString(36);
  const state = { id, segment: opts.segment, label: SEGMENTS[opts.segment] || opts.segment, message: text, total: list.length, sent: 0, failed: 0, skipped: 0, errors: [], startedAt: new Date().toISOString(), by: user, done: false };
  await setSetting("reach_broadcast", state);
  running = (async () => {
    for (const r of list) {
      try {
        const out = await reach({ key: "bc:" + id + ":" + r.phone.slice(-10), kind: "difusion", phone: r.phone, name: r.name, tpl: TEMPLATES.difusion, params: [first(r.name) || "hola", text] });
        if (out === "dup") state.skipped++; else state.sent++;
      } catch (e) {
        state.failed++;
        if (state.errors.length < 10) state.errors.push((r.name || r.phone) + ": " + e.message);
      }
      if ((state.sent + state.failed + state.skipped) % 5 === 0) await setSetting("reach_broadcast", state).catch(() => {});
      await sleep(1500); // ritmo amable con Zernio y con Meta
    }
    state.done = true;
    state.endedAt = new Date().toISOString();
    await setSetting("reach_broadcast", state).catch(() => {});
    await wa.notifyTeam({ title: "Difusión terminada", body: state.sent + " enviados, " + state.failed + " con error (" + state.label + ").", url: "#/mensajes/avisos" }).catch(() => {});
  })().catch((e) => console.error("[difusión]", e.message)).finally(() => { running = null; });
  return state;
}

function startReach() {
  const run = () => scan().catch((e) => console.error("[avisos]", e.message));
  setTimeout(run, 90000).unref();
  setInterval(run, 10 * 60000).unref();
}

async function recentLog(limit = 40) {
  return (await collection("reach_log").getList(1, limit, { sort: "-created" }).catch(() => ({ items: [] }))).items;
}

module.exports = {
  TEMPLATES, KINDS, SEGMENTS, templateStatus, createTemplates, reachConfig, saveReachConfig, scan, audience,
  startBroadcast, broadcastState, startReach, recentLog, waNumber, sendWhatsApp, render, convFor,
};
