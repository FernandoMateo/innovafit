// Métricas del agente IA: todo se calcula con lo que ya quedó guardado (mensajes, trabajos, charlas
// y leads) desde el primer mensaje que mandó la IA. compute() es pura: recibe los datos y devuelve
// los números; load() los trae de la base. El análisis de las charlas con IA está en insights.js.
const { collection, HttpError } = require("./db");
const { getSetting } = require("./store");
const { TZ } = require("./config");
const { diagnose, lessons } = require("./diagnosis");
const { detect } = require("./sales");

const MIN = 60e3, HOUR = 3600e3, DAY = 864e5;
const WAIT = DAY; // un mensaje de la IA sin contestar se cuenta como "sin respuesta" recién a las 24 h
const ms = (v) => (v ? new Date(String(v).replace(" ", "T")).getTime() : NaN);
const plain = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9ñ? ]+/g, " ").replace(/\s+/g, " ").trim();
const words = (t) => String(t || "").trim().split(/\s+/).filter(Boolean).length;
const said = (m) => m.text || m.transcript || "";
const isVoice = (m) => (m.attachments || []).some((a) => a && (a.voice || a.type === "audio" || /^audio\//i.test(a.mime || "")));

const fmtDay = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const fmtHour = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "2-digit", hourCycle: "h23" });
const dayOf = (t) => fmtDay.format(t);
const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function slot(t) {
  const p = Object.fromEntries(fmtHour.formatToParts(t).map((x) => [x.type, x.value]));
  return { wd: WD.indexOf(p.weekday), h: +p.hour % 24 };
}

const quantile = (list, q) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b), i = (s.length - 1) * q, lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
};
const median = (l) => quantile(l, 0.5);
const avg = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const count = (list) => { const o = {}; for (const k of list) if (k) o[k] = (o[k] || 0) + 1; return o; };
const top = (o, n = 10) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([label, v]) => ({ label, n: v }));

/* ---------- de qué hablan los clientes ---------- */
const TOPICS = [
  ["Precio y costos", /\b(precio|precios|costo|costos|cuanto (cuesta|vale|sale|es)|que precio|inversion|cuanto seria)\b/],
  ["Formas de pago", /\b(meses sin|mensualidad|mensualidades|a meses|formas? de pago|tarjeta|transferencia|parcialidades|financ\w*|oxxo|paypal|abonos?)\b/],
  ["Descuentos y promociones", /\b(descuentos?|promocion|promociones|oferta|ofertas|beca|becas|rebaja)\b/],
  ["Contenido del programa", /\b(temario|contenido|modulos?|que incluye|que (se )?(ve|aprende)|materias|plan de estudios|programa academico)\b/],
  ["PDF o más material", /\b(pdf|folleto|brochure)\b/],
  ["Duración y horarios", /\b(cuanto (dura|tiempo)|duracion|horarios?|cuantos meses|cuantas horas|cuando (empieza|inicia|comienza)|fechas?)\b/],
  ["Modalidad (en línea o presencial)", /\b(en linea|online|presencial|virtual|a distancia|plataforma|zoom)\b/],
  ["Validez y certificado", /\b(validez|valid[oa]|avalad[oa]|aval|reconocid[oa]|sep|ncca|cedula|certificad[oa]|titulo|diploma|oficial)\b/],
  ["Requisitos y experiencia previa", /\b(requisitos?|necesito (saber|tener)|sin experiencia|desde cero|no (soy|tengo experiencia)|principiante|edad)\b/],
  ["Trabajo e ingresos", /\b(trabajo|trabajar|empleo|bolsa de trabajo|ganar|ingresos|sueldo|gimnasio)\b/],
  ["Inscripción", /\b(inscrib\w*|inscripcion|registrarme|apartar|apartado|como (le )?hago para entrar)\b/],
  ["Ubicación", /\b(donde (estan|se ubican|queda)|ubicacion|direccion|sucursal)\b/],
  ["Nutrición u otras especialidades", /\b(nutricion|especializacion|correctivo|fuerza|rehabilitacion|grupales)\b/],
];
const OBJECTIONS = [
  ["Está caro", /\b(car[oa]|mucho dinero|no me alcanza|fuera de mi presupuesto|no tengo (dinero|presupuesto|el dinero))\b/],
  ["Lo voy a pensar", /\b(lo (voy a )?pens\w*|lo platico|lo consulto|dejame (ver|pensar|checar)|te aviso|yo te (aviso|escribo|busco)|luego (te|le)|mas adelante|despues (te|le))\b/],
  ["No tengo tiempo", /\b(no tengo tiempo|falta de tiempo|estoy ocupad[oa]|ahorita no puedo|no me da tiempo)\b/],
  ["Desconfianza", /\b(estafa|fraude|es real|es seguro|confiable|es verdad|bot|robot|eres (una )?(ia|persona|maquina))\b/],
  ["No me interesa", /\b(no me interesa|ya no (me interesa|quiero)|no gracias|no estoy interesad[oa]|no me escriban?|deja\w* de escribir)\b/],
];
const COUNTRY = [["52", "México"], ["1", "EE. UU. / Canadá"], ["57", "Colombia"], ["54", "Argentina"], ["56", "Chile"], ["51", "Perú"], ["593", "Ecuador"], ["502", "Guatemala"], ["503", "El Salvador"], ["504", "Honduras"], ["505", "Nicaragua"], ["506", "Costa Rica"], ["507", "Panamá"], ["591", "Bolivia"], ["595", "Paraguay"], ["598", "Uruguay"], ["58", "Venezuela"], ["34", "España"], ["55", "Brasil"]].sort((a, b) => b[0].length - a[0].length);
const countryOf = (phone) => { const p = String(phone || ""); if (p.length < 10) return ""; const c = COUNTRY.find(([k]) => p.startsWith(k)); return c ? c[1] : "Otro país"; };

const HUMAN = (m) => m.dir === "out" && (m.via === "phone" || m.via === "zernio" || m.via === "clone" || (m.via === "inbox" && !!m.author));
const KIND = { bienvenida: "Bienvenida", respuesta: "Respuesta", seguimiento: "Seguimiento" };

/* ---------- una charla ---------- */
// Saca los ecos: el mismo envío nuestro guardado dos veces (por el sistema y por el webhook).
function dropEchoes(list) {
  const auto = list.filter((m) => m.dir === "out" && (m.author || ["agent", "flow", "reach", "clone"].includes(m.via)));
  return list.filter((m) => {
    if (m.dir !== "out" || m.author || !["phone", "zernio", "inbox"].includes(m.via)) return true;
    return !auto.some((a) => Math.abs(a.t - m.t) <= 2 * MIN && ((m.text && String(a.text || "").trim() === String(m.text).trim()) || (!m.text && (a.attachments || []).length && (m.attachments || []).length)));
  });
}

// Quién mandó cada mensaje. Hasta el 29/12/2026 el aviso de Zernio pisaba la marca de la IA y la dejaba como
// "inbox"; lo que se trae del histórico también viene así. Lo que escribe el equipo en el panel siempre guarda
// su autor: un "inbox" sin autor lo mandó el sistema, y se separa la IA de los flujos y de los avisos.
const near = (l, t, before, after) => (l || []).find((x) => t >= x.t - before && t <= x.t + after);
function origin(list, steps, sends) {
  return list.map((m) => {
    if (m.dir !== "out" || m.author || !["inbox", "flow"].includes(m.via)) return m;
    const s = near(steps, m.t, 90e3, 30e3);
    if (m.via === "flow") return s && s.type === "ai_reply" ? { ...m, via: "agent" } : m;
    return { ...m, via: s ? (s.type === "ai_reply" ? "agent" : "flow") : near(sends, m.t, 60e3, 30e3) ? "reach" : "agent" };
  });
}

// Agrupa los mensajes seguidos de la IA (la respuesta partida en 2 o 3) en un solo "turno" y mira qué pasó después.
function turnsOf(list, now) {
  const { givesPrices } = require("./journey");
  const turns = [];
  let cur = null, follow = 0;
  list.forEach((m, i) => {
    if (m.dir === "out" && m.via === "agent") {
      if (cur && cur.last === i - 1 && m.t - cur.end <= 10 * MIN) { cur.msgs.push(m); cur.end = m.t; cur.last = i; return; }
      const prev = list[i - 1];
      const hadOut = list.slice(0, i).some((x) => x.dir === "out");
      const kind = !hadOut ? "bienvenida" : prev && prev.dir === "in" ? "respuesta" : "seguimiento";
      follow = kind === "seguimiento" ? follow + 1 : 0;
      cur = { start: m.t, end: m.t, last: i, msgs: [m], kind, follow, waited: prev && prev.dir === "in" ? Math.max(0, m.t - prev.t) : null };
      turns.push(cur);
    } else cur = null;
  });
  turns.forEach((x, i) => {
    x.n = i + 1;
    x.text = x.msgs.map((m) => m.text || "").filter(Boolean).join(" ");
    x.words = words(x.text);
    x.voice = x.msgs.some(isVoice);
    x.questions = (x.text.match(/\?/g) || []).length;
    x.prices = givesPrices(x.text);
    x.proof = x.msgs.some((m) => (m.attachments || []).length && !isVoice(m) && !m.text);
    x.failed = x.msgs.every((m) => m.status === "failed");
    const next = list[x.last + 1];
    if (next && next.dir === "in") x.next = next;
    if (x.failed) x.result = "failed";
    else if (next && next.dir === "in") { x.result = "answered"; x.delay = Math.max(0, next.t - x.end); }
    else if (next && next.via !== "agent") x.result = "other"; // escribió una persona o salió un aviso: no se puede saber
    else if (next) x.result = "ignored";
    else x.result = now - x.end >= WAIT ? "ignored" : "pending";
  });
  return turns;
}

const similar = (a, b) => {
  const A = new Set(plain(a).split(" ")), B = new Set(plain(b).split(" "));
  if (A.size < 8 || B.size < 8) return false;
  let i = 0; for (const w of A) if (B.has(w)) i++;
  return i / (A.size + B.size - i) >= 0.8;
};

function buildConv(c, raw, { now, lead, handoffWords, optOut }) {
  const list = dropEchoes(raw);
  const turns = turnsOf(list, now);
  if (!turns.length) return null;
  const start = turns[0].start;
  const after = list.filter((m) => m.t > start);
  const inbound = list.filter((m) => m.dir === "in");
  const inAfter = after.filter((m) => m.dir === "in");
  const human = after.filter(HUMAN);
  const j = c.journey && typeof c.journey === "object" ? c.journey : {};
  const last = list[list.length - 1];
  const text = plain(inbound.map(said).join(" . "));
  // cuándo pasó a un asesor: al dar costos, cuando el cliente lo pidió o cuando la IA derivó
  const asked = inbound.find((m) => m.t >= start - HOUR && handoffWords.length && handoffWords.some((w) => plain(said(m)).includes(w)));
  const byHuman = /^Respondió una persona del equipo/.test(c.handoff_reason || "");
  const marks = [j.sales && ms(j.sales.at), asked && (c.handoff || human.length) ? asked.t : NaN].filter((x) => x > 0);
  if (!marks.length && c.handoff && !byHuman) marks.push(turns[turns.length - 1].end);
  const handoffAt = marks.length ? Math.min(...marks) : null;
  const attended = handoffAt ? human.find((m) => m.t >= handoffAt - MIN) : null;
  const isLead = !!lead;
  const paid = !!(lead && lead.status === "pagado" && (!lead.paidAt || ms(lead.paidAt) >= start));
  const lastTurn = turns[turns.length - 1];
  const out = inbound.find((m) => m.t >= start - HOUR && optOut.test(said(m)));
  let state = "activa";
  if (paid) state = "pagó";
  else if (handoffAt || c.handoff) state = "con asesor";
  else if (last.dir === "in") state = now - last.t > HOUR ? "sin contestar" : "activa";
  else if (now - last.t >= WAIT) state = "dejó de responder";
  return {
    c, list, turns, start, inbound, inAfter, human, last, text, handoffAt, attended, lead, isLead, paid, lastTurn, state,
    replied: inAfter.length > 0, settled: inAfter.length > 0 || now - lastTurn.end >= WAIT,
    contacted: turns.some((t) => !t.failed),
    prices: !!j.sales || turns.some((t) => t.prices), pdf: !!j.pdfRequest,
    wroteAfterOut: out ? turns.find((t) => t.kind === "seguimiento" && t.start > out.t) : null,
    topics: TOPICS.filter(([, r]) => r.test(text)).map(([l]) => l),
    objections: OBJECTIONS.filter(([, r]) => r.test(text)).map(([l]) => l),
    repeated: turns.find((t, i) => turns.slice(0, i).some((p) => similar(p.text, t.text))) || null,
  };
}

/* ---------- indicadores de un conjunto ---------- */
const inRange = (t, a, b) => t >= a && t < b;
// Tasa de respuesta por turno: de cada 100 mensajes de la IA (ya con 24 h o contestados), cuántos contestó el cliente.
function rate(turns) {
  const known = turns.filter((t) => t.result === "answered" || t.result === "ignored");
  const yes = known.filter((t) => t.result === "answered");
  return { n: known.length, answered: yes.length, rate: pct(yes.length, known.length), median: median(yes.map((t) => t.delay)) };
}
function kpis(convs, jobs, a, b) {
  const cs = convs.filter((x) => inRange(x.start, a, b));
  const ts = convs.flatMap((x) => x.turns).filter((t) => inRange(t.start, a, b));
  const settled = cs.filter((x) => x.settled && x.contacted);
  const waits = ts.filter((t) => t.waited != null).map((t) => t.waited);
  const r = rate(ts);
  const advanced = cs.filter((x) => x.handoffAt || x.pdf || x.isLead || x.paid).length;
  const js = jobs.filter((x) => inRange(x.t, a, b));
  const sent = ts.flatMap((t) => t.msgs);
  const bad = sent.filter((m) => m.status === "failed").length + js.filter((x) => x.status === "failed").length;
  return {
    convs: cs.length, turns: ts.length, answered: r.answered, known: r.n, responseRate: r.rate,
    contactRate: pct(settled.filter((x) => x.replied).length, settled.length), contactN: settled.length,
    clientDelay: r.median, aiDelay: median(waits), depth: cs.length ? Math.round((avg(cs.map((x) => x.inAfter.length)) || 0) * 10) / 10 : null,
    advanceRate: pct(advanced, cs.length), advanced, errorRate: pct(bad, sent.length + js.filter((x) => x.status === "failed").length), errors: bad,
  };
}
const TREND = [
  ["contactRate", "Clientes que contestan", "%", 1], ["responseRate", "Respuesta por mensaje", "%", 1], ["depth", "Mensajes por cliente", "", 1],
  ["advanceRate", "Avanzan a asesor, PDF o lead", "%", 1], ["clientDelay", "Demora del cliente", "ms", -1], ["aiDelay", "Demora de la IA", "ms", -1], ["errorRate", "Fallas técnicas", "%", -1],
];
function compare(now, prev) {
  const items = TREND.map(([key, label, unit, dir]) => {
    const a = prev[key], b = now[key];
    if (a == null || b == null) return { key, label, unit, before: a, now: b, change: null, better: null };
    const diff = b - a;
    const flat = unit === "ms" ? Math.abs(diff) < Math.max(5000, a * 0.1) : Math.abs(diff) < 0.5;
    // en porcentajes el cambio va en puntos; en tiempos y promedios, en % sobre lo anterior
    return { key, label, unit, before: a, now: b, change: unit === "%" ? Math.round(diff * 10) / 10 : a ? Math.round((diff / a) * 1000) / 10 : null, better: flat ? null : diff * dir > 0 };
  });
  const known = items.filter((i) => i.before != null && i.now != null);
  return { items, improved: known.filter((i) => i.better === true).length, worse: known.filter((i) => i.better === false).length, compared: known.length, small: now.convs < 10 || prev.convs < 10 };
}

/* ---------- cálculo completo ---------- */
function compute(data, { from = null, to = null, now = Date.now() } = {}) {
  const leads = new Map(data.leads.map((l) => [l.id, l]));
  const byConv = new Map();
  for (const m of data.messages) {
    const t = ms(m.at); if (!t) continue;
    const l = byConv.get(m.conversation) || []; l.push({ ...m, t }); byConv.set(m.conversation, l);
  }
  const handoffWords = (data.handoffWords || []).map(plain).filter((w) => w.length > 3);
  const optOut = require("./care").OPT_OUT;
  const steps = new Map(), sends = new Map(), tail = (p) => String(p || "").replace(/\D/g, "").slice(-10);
  const push = (map, key, x) => { if (key && x.t > 0) map.set(key, [...(map.get(key) || []), x]); };
  for (const j of data.jobs) if (j.kind === "flow") for (const l of j.log || []) if (["send", "ai_reply"].includes(l.type) && !l.error) push(steps, j.conversation, { t: ms(l.at), type: l.type });
  for (const l of data.reach || []) push(sends, tail(l.phone), { t: ms(l.created) });
  const all = [], saleConvs = [];
  const sources = { convs: data.conversations.length, messages: 0, first: null, client: 0, ai: 0, team: 0, phone: 0, zernio: 0, auto: 0, owner: data.owner || 0 };
  for (const c of data.conversations) {
    const list = origin(dropEchoes((byConv.get(c.id) || []).sort((a, b) => a.t - b.t || (a.dir === "in" ? -1 : 1))), steps.get(c.id), sends.get(tail(c.phone)));
    for (const m of list) {
      sources.messages++;
      if (!sources.first || m.t < sources.first) sources.first = m.t;
      sources[m.dir === "in" ? "client" : { agent: "ai", inbox: "team", phone: "phone", zernio: "zernio" }[m.via] || "auto"]++;
    }
    const sale = detect(list);
    if (sale.status) saleConvs.push({ c, sale, last: list[list.length - 1] });
    if (!list.some((m) => m.via === "agent" && m.dir === "out")) continue;
    const x = buildConv(c, list, { now, lead: leads.get(c.lead), handoffWords, optOut });
    if (x) { x.sale = sale; if (sale.status && !x.paid) x.state = sale.status === "closed" ? "venta cerrada" : "venta sin concluir"; all.push(x); }
  }
  all.sort((a, b) => a.start - b.start);
  if (!all.length) return { empty: true, sources, generatedAt: new Date(now).toISOString() };

  const since = all[0].start;
  // el trabajo se crea antes del primer mensaje: lo anterior cuenta como del primer momento
  const jobsAll = data.jobs.filter((j) => j.kind !== "flow").map((j) => ({ ...j, t: Math.max(since, ms(j.created) || ms(j.run_at) || 0) }));
  const a = Math.max(since, from || since), b = to || now + 1;
  const convs = all.filter((x) => inRange(x.start, a, b));
  const jobs = jobsAll.filter((j) => inRange(j.t, a, b));
  const turns = convs.flatMap((x) => x.turns.map((t) => Object.assign(t, { conv: x })));
  const link = (x, text, t) => ({ id: x.c.id, name: x.c.name || (x.c.username ? "@" + x.c.username : x.c.phone ? "+" + x.c.phone : "Contacto"), at: new Date(t || x.last.t).toISOString(), text: String(text || "").slice(0, 220) });
  const k = kpis(all, jobsAll, a, b);

  /* clientes */
  const answered = turns.filter((t) => t.result === "answered");
  const delays = answered.map((t) => t.delay);
  const buckets = [["Menos de 1 min", 0, MIN], ["1 a 5 min", MIN, 5 * MIN], ["5 a 30 min", 5 * MIN, 30 * MIN], ["30 min a 2 h", 30 * MIN, 2 * HOUR], ["2 a 12 h", 2 * HOUR, 12 * HOUR], ["Más de 12 h", 12 * HOUR, Infinity]]
    .map(([label, x, y]) => ({ label, n: delays.filter((d) => d >= x && d < y).length }));
  const inbound = convs.flatMap((x) => x.inbound.filter((m) => m.t >= x.start - HOUR));
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const m of inbound) { const s = slot(m.t); if (s.wd >= 0) heat[s.wd][s.h]++; }
  const advancedOf = (x) => !!(x.sale.status || x.handoffAt || x.pdf || x.isLead || x.paid);
  const topics = TOPICS.map(([label]) => { const l = convs.filter((x) => x.topics.includes(label)); return { label, n: l.length, share: pct(l.length, convs.length), advance: pct(l.filter(advancedOf).length, l.length) }; }).filter((x) => x.n).sort((x, y) => y.n - x.n);
  const objections = OBJECTIONS.map(([label]) => { const l = convs.filter((x) => x.objections.includes(label)); return { label, n: l.length, share: pct(l.length, convs.length), samples: l.slice(-3).map((x) => { const r = OBJECTIONS.find((o) => o[0] === label)[1]; const m = [...x.inbound].reverse().find((y) => r.test(plain(said(y)))) || x.last; return link(x, said(m), m.t); }) }; }).filter((x) => x.n).sort((x, y) => y.n - x.n);
  const firsts = count(convs.map((x) => x.inbound[0] && plain(said(x.inbound[0])).slice(0, 90)));

  /* embudo: a cuántos les pasó cada cosa (no hace falta que sea en orden) */
  const contacted = convs.filter((x) => x.contacted);
  const funnel = [
    ["Atendidos por la IA", convs.length], ["Contestaron al menos una vez", contacted.filter((x) => x.replied).length],
    ["Charlaron de verdad (3 o más mensajes)", convs.filter((x) => x.inAfter.length >= 3).length], ["Llegaron a costos", convs.filter((x) => x.prices).length],
    ["Pasaron a un asesor", convs.filter((x) => x.handoffAt).length], ["Se registraron como lead", convs.filter((x) => x.isLead).length], ["Recibieron el link de PayPal", convs.filter((x) => x.sale.link).length], ["Venta cerrada", convs.filter((x) => x.paid || x.sale.receipt).length],
  ].map(([label, n]) => ({ label, n, pct: pct(n, convs.length) }));

  /* qué respuestas funcionan */
  // de cada grupo, dos mensajes que el cliente contestó y dos que no
  const demo = (list, result) => list.filter((t) => t.result === result && t.text).slice(-2).reverse().map((t) => ({ id: t.conv.c.id, name: link(t.conv).name, reply: t.text.slice(0, 300), after: t.next ? said(t.next).slice(0, 200) || "[adjunto]" : "", delay: t.delay || null }));
  const group = (label, list) => ({ label, ...rate(list), yes: demo(list, "answered"), no: demo(list, "ignored") });
  const live = turns.filter((t) => !t.failed);
  const follows = live.filter((t) => t.kind === "seguimiento");
  const performance = {
    kind: [...["bienvenida", "respuesta"].map((x) => group(KIND[x], live.filter((t) => t.kind === x))), ...[1, 2, 3].map((n) => group("Seguimiento " + n + (n === 3 ? " o más" : ""), follows.filter((t) => (n === 3 ? t.follow >= 3 : t.follow === n))))].filter((x) => x.n),
    format: [group("Nota de voz", live.filter((t) => t.voice)), group("Texto", live.filter((t) => !t.voice))].filter((x) => x.n),
    length: [["Corta (hasta 25 palabras)", 0, 26], ["Media (26 a 60)", 26, 61], ["Larga (61 a 120)", 61, 121], ["Muy larga (más de 120)", 121, 1e9]].map(([l, x, y]) => group(l, live.filter((t) => t.kind !== "bienvenida" && t.words >= x && t.words < y))).filter((x) => x.n),
    question: [group("Termina o incluye una pregunta", live.filter((t) => t.questions === 1)), group("Dos o más preguntas", live.filter((t) => t.questions > 1)), group("Sin pregunta", live.filter((t) => !t.questions))].filter((x) => x.n),
    content: [group("Da precios", live.filter((t) => t.prices)), group("No habla de precios", live.filter((t) => !t.prices)), group("Con testimonio", live.filter((t) => t.proof))].filter((x) => x.n),
    speed: [["Contestó en menos de 1 min", 0, MIN], ["1 a 2 min", MIN, 2 * MIN], ["2 a 10 min", 2 * MIN, 10 * MIN], ["Más de 10 min", 10 * MIN, Infinity]].map(([l, x, y]) => group(l, live.filter((t) => t.waited != null && t.waited >= x && t.waited < y))).filter((x) => x.n),
    hour: [["Madrugada (0 a 6 h)", 0, 6], ["Mañana (6 a 12 h)", 6, 12], ["Tarde (12 a 18 h)", 12, 18], ["Noche (18 a 24 h)", 18, 24]].map(([l, x, y]) => group(l, live.filter((t) => { const h = slot(t.end).h; return h >= x && h < y; }))).filter((x) => x.n),
  };
  // dónde se corta: el último turno de la IA en las charlas que se enfriaron
  const cold = convs.filter((x) => x.state === "dejó de responder");
  const drop = {
    total: cold.length, share: pct(cold.length, convs.length),
    byTurn: [1, 2, 3, 4, 5].map((n) => { const cn = (x) => { const l = x.turns.filter((t) => t.kind !== "seguimiento").length; return n === 5 ? l >= 5 : l === n; }; return { label: n === 1 ? "Tras el primer mensaje" : n === 5 ? "Tras 5 o más respuestas" : "Tras " + n + " respuestas", n: cold.filter(cn).length }; }),
    byContent: top(count(cold.map((x) => { const t = [...x.turns].reverse().find((y) => y.kind !== "seguimiento") || x.lastTurn; return t.kind === "bienvenida" ? "La bienvenida" : t.prices ? "Dar los precios" : t.questions ? "Una pregunta de la IA" : "Una explicación sin pregunta"; }))),
  };
  const revived = convs.filter((x) => x.turns.some((t) => t.kind === "seguimiento" && t.result === "answered")).length;
  const followed = convs.filter((x) => x.turns.some((t) => t.kind === "seguimiento")).length;

  /* pase a asesores */
  const passed = convs.filter((x) => x.handoffAt);
  const waits = passed.filter((x) => x.attended).map((x) => Math.max(0, x.attended.t - x.handoffAt));
  const orphan = passed.filter((x) => !x.attended && !x.paid && !x.sale.receipt && x.c.status !== "done" && now - x.handoffAt > HOUR);
  const handoff = {
    n: passed.length, attended: waits.length, attendedRate: pct(waits.length, passed.length), median: median(waits), p90: quantile(waits, 0.9),
    waiting: orphan.sort((x, y) => x.handoffAt - y.handoffAt).slice(0, 40).map((x) => link(x, x.c.handoff_reason || x.c.last_text, x.handoffAt)), waitingN: orphan.length,
  };

  /* fallas */
  const issues = [];
  const issue = (key, severity, title, items, fix, extra = {}) => { if (items.length) issues.push({ key, severity, title, n: items.length, fix, samples: items.slice(-8).reverse(), ...extra }); };
  const failedMsgs = turns.flatMap((t) => t.msgs.filter((m) => m.status === "failed").map((m) => ({ ...link(t.conv, m.error || "No se entregó", m.t) })));
  issue("envio", "alta", "Mensajes de la IA que no llegaron al cliente", failedMsgs, "Mirá el motivo de cada uno: suele ser la ventana de 24 h, el número desconectado o el crédito de WhatsApp. Se revisa en Mensajes → Conexión.", { reasons: top(count(failedMsgs.map((x) => x.text.slice(0, 120))), 5) });
  const convMap = new Map(all.map((x) => [x.c.id, x]));
  const jobLink = (j, text) => { const x = convMap.get(j.conversation); return x ? link(x, text, j.t) : { id: j.conversation, name: "Contacto", at: new Date(j.t).toISOString(), text: String(text || "").slice(0, 220) }; };
  const failedJobs = jobs.filter((j) => j.status === "failed").map((j) => jobLink(j, j.error));
  issue("ia", "alta", "Veces que la IA no pudo responder", failedJobs, "La IA lo intentó tres veces y falló. Revisá el saldo y la clave del motor en Mensajes → Conexión y contestale a esas personas a mano.", { reasons: top(count(failedJobs.map((x) => x.text.slice(0, 120))), 5) });
  issue("pendiente", "alta", "Clientes que escribieron y nadie les contestó", convs.filter((x) => x.last.dir === "in" && now - x.last.t > HOUR && x.c.status !== "done" && !x.handoffAt && !x.c.handoff && !/hac[ií]a falta responder/i.test(x.c.ai_note || "")).map((x) => link(x, (said(x.last) || "[adjunto]") + (x.c.ai_note ? " · " + x.c.ai_note : ""), x.last.t)), "Abrí la charla: arriba dice por qué la IA no contestó. Podés tocar «Responder ahora con IA» o escribirle vos.");
  issue("asesor", "alta", "Pasaron a un asesor y nadie les escribió", handoff.waiting, "Son los clientes más cerca de comprar. Escribiles hoy y acordá quién toma los pases a ventas.", { n: orphan.length });
  issue("insistio", "alta", "Siguió escribiendo a quien pidió que no", convs.filter((x) => x.wroteAfterOut).map((x) => link(x, x.wroteAfterOut.text, x.wroteAfterOut.start)), "Marcá esas charlas como «Nunca» en la IA y enseñale esa forma de decir que no.");
  issue("repite", "media", "Repitió casi lo mismo en una charla", convs.filter((x) => x.repeated).map((x) => link(x, x.repeated.text, x.repeated.start)), "Suele pasar cuando el cliente insiste con algo que la IA no sabe. Mirá la pregunta y enseñale la respuesta en Agente IA → Qué sabe.");
  issue("voz", "media", "Respondió por escrito porque falló la voz", jobs.filter((j) => (j.log || []).some((l) => /no se pudo generar la voz/i.test(l.note || ""))).map((j) => jobLink(j, ((j.log || []).find((l) => /no se pudo generar la voz/i.test(l.note || "")) || {}).note)), "Revisá el saldo de ElevenLabs y el límite diario de caracteres.");
  issue("audio", "media", "Audios del cliente que no se pudieron entender", convs.flatMap((x) => x.inbound.filter((m) => m.transcript_error && !m.transcript).map((m) => link(x, m.transcript_error, m.t))), "La IA contesta sin saber qué dijo. Revisá la clave para transcribir (Groq u OpenAI) en Conexión.");
  issue("nsca", "media", "Confundió NCCA con NSCA", turns.filter((t) => /\bNSCA\b/.test(t.text)).map((t) => link(t.conv, t.text, t.start)), "Son organizaciones distintas. Reforzalo con una lección en Agente IA → Qué sabe.");
  issue("largo", "baja", "Respuestas demasiado largas (más de 90 palabras)", turns.filter((t) => t.kind !== "bienvenida" && t.words > 90).map((t) => link(t.conv, t.text, t.start)), "La regla es de 1 a 4 oraciones. Compará en «Qué funciona» si las largas reciben menos respuesta.");
  issue("preguntas", "baja", "Hizo dos o más preguntas juntas", turns.filter((t) => t.kind !== "bienvenida" && t.questions > 1).map((t) => link(t.conv, t.text, t.start)), "Una sola pregunta por mensaje es más fácil de contestar.");
  const rank = { alta: 0, media: 1, baja: 2 };
  issues.sort((x, y) => rank[x.severity] - rank[y.severity] || y.n - x.n);
  const lastNote = (j) => { const l = (j.log || [])[(j.log || []).length - 1]; return (l && l.note) || ""; };
  const skipped = top(count(jobs.filter((j) => j.status === "skipped").map((j) => lastNote(j).slice(0, 90) || "Sin motivo")), 8);

  /* evolución */
  const days = {};
  const day = (t) => { const d = dayOf(t); return (days[d] = days[d] || { day: d, convs: 0, ai: 0, client: 0, known: 0, answered: 0 }); };
  for (let t = a; t < Math.min(b, now) + DAY; t += DAY) if (dayOf(t) <= dayOf(Math.min(b, now))) day(t);
  for (const x of convs) { day(x.start).convs++; for (const m of x.inbound) if (m.t >= x.start - HOUR) day(m.t).client++; }
  for (const t of turns) { const d = day(t.start); d.ai++; if (t.result === "answered" || t.result === "ignored") d.known++; if (t.result === "answered") d.answered++; }
  const weeks = [];
  for (let w = since; w <= now; w += 7 * DAY) weeks.push({ from: new Date(w).toISOString(), to: new Date(Math.min(now, w + 7 * DAY)).toISOString(), partial: w + 7 * DAY > now, ...kpis(all, jobsAll, w, w + 7 * DAY) });
  const trend = now - since > 8 * DAY ? { from: new Date(now - 14 * DAY).toISOString(), ...compare(kpis(all, jobsAll, now - 7 * DAY, now + 1), kpis(all, jobsAll, now - 14 * DAY, now - 7 * DAY)) } : null;
  // antes y después de cada cambio de configuración
  const marks = (data.milestones || []).map((m) => ({ ...m, t: ms(m.at) })).filter((m) => m.t > since && m.t < now).sort((x, y) => x.t - y.t);
  const eras = [{ label: "Primera versión", t: since }, ...marks].map((e, i, l) => ({ label: e.label, from: new Date(e.t).toISOString(), ...kpis(all, jobsAll, e.t, l[i + 1] ? l[i + 1].t : now + 1) })).filter((e) => e.convs || e.turns);

  /* costo */
  const usage = Object.entries((data.usage && data.usage.days) || {}).filter(([d]) => d >= dayOf(a) && d <= dayOf(Math.min(b, now)));
  let usd = 0, calls = 0;
  for (const [, row] of usage) for (const [key, r] of Object.entries(row)) if (key.endsWith("|whatsapp")) { usd += r.usd || 0; calls += r.calls || 0; }
  const passedN = convs.filter(advancedOf).length;
  const cost = { usd: Math.round(usd * 100) / 100, calls, perConv: convs.length ? usd / convs.length : null, perAdvance: passedN ? usd / passedN : null, voiceChars: turns.filter((t) => t.voice).reduce((s, t) => s + t.text.length, 0) };

  /* sugerencias que salen de los números (sin IA) */
  const tips = [];
  const tip = (title, why, href) => tips.push({ title, why, href });
  if (orphan.length) tip("Contactá a " + orphan.length + (orphan.length === 1 ? " cliente que espera" : " clientes que esperan") + " a un asesor", "La IA los pasó a ventas y todavía nadie les escribió." + (handoff.median ? " Cuando sí los atienden, el equipo tarda " + human(handoff.median) + " (mediana)." : ""), "#/mensajes/bandeja");
  const best = (g, min = 15) => { const l = performance[g].filter((x) => x.n >= min && x.rate != null).sort((x, y) => y.rate - x.rate); return l.length > 1 && l[0].rate - l[l.length - 1].rate >= 10 ? [l[0], l[l.length - 1]] : null; };
  let p;
  if ((p = best("format"))) tip(p[0].label + " recibe más respuestas que " + p[1].label.toLowerCase(), p[0].rate + "% contra " + p[1].rate + "% (" + p[0].n + " y " + p[1].n + " mensajes).", "#/mensajes/agente");
  if ((p = best("length"))) tip("Mejor largo de respuesta: " + p[0].label.toLowerCase(), p[0].rate + "% de respuesta contra " + p[1].rate + "% de " + p[1].label.toLowerCase() + ".", "#/mensajes/agente");
  if ((p = best("question"))) tip("«" + p[0].label + "» es lo que más respuesta recibe", p[0].rate + "% contra " + p[1].rate + "% de «" + p[1].label.toLowerCase() + "».", "#/mensajes/agente");
  if ((p = best("hour"))) tip("Mejor momento: " + p[0].label.toLowerCase(), "Contestan el " + p[0].rate + "%; en " + p[1].label.toLowerCase() + ", el " + p[1].rate + "%.");
  if (drop.total >= 10 && drop.byTurn[0].n / drop.total >= 0.4) tip("Revisá la bienvenida", drop.byTurn[0].n + " de " + drop.total + " charlas que se enfriaron terminaron en el primer mensaje.", "#/mensajes/agente");
  if (followed >= 15) tip(revived / followed >= 0.15 ? "Los seguimientos están recuperando clientes" : "Los seguimientos recuperan a pocos", revived + " de " + followed + " clientes volvieron a escribir después de un seguimiento.", "#/mensajes/agente");

  const diagnosis = diagnose(convs, { now, audit: data.audit || {}, waiting: orphan.map((x) => x.c.id), optOut, link, median });
  diagnosis.lessons = lessons(diagnosis, { report: data.report, done: data.lessonsDone || {} });

  /* ventas de toda la bandeja, las haya atendido la IA o no */
  const saleRow = ({ c, sale, last }) => { const m = sale.receipt || sale.link; return { ...link({ c, last }, said(last) || "[adjunto]", m.t), since: Math.max(0, now - m.t), lastBy: last.dir, lastAt: new Date(last.t).toISOString(), paid: !!(leads.get(c.lead) || {}).paidAt }; };
  const sold = saleConvs.filter((x) => { const m = x.sale.receipt || x.sale.link; return !from || m.t >= a; }).sort((x, y) => (y.sale.receipt || y.sale.link).t - (x.sale.receipt || x.sale.link).t);
  const of = (s) => sold.filter((x) => x.sale.status === s);
  const sales = { open: of("open").length, closed: of("closed").length, rate: pct(of("closed").length, sold.length), openList: of("open").slice(0, 60).map(saleRow), closedList: of("closed").slice(0, 60).map(saleRow), closeTime: median(of("closed").filter((x) => x.sale.link).map((x) => x.sale.receipt.t - x.sale.link.t)) };

  return {
    diagnosis, sales,
    sources, generatedAt: new Date(now).toISOString(), since: new Date(since).toISOString(), from: new Date(a).toISOString(), to: new Date(Math.min(b, now)).toISOString(), tz: TZ,
    totals: {
      ...k, aiMessages: turns.reduce((s, t) => s + t.msgs.length, 0), clientMessages: inbound.length, voice: turns.filter((t) => t.voice).length, pending: turns.filter((t) => t.result === "pending").length,
      clientAvg: avg(delays), clientP90: quantile(delays, 0.9), aiP90: quantile(turns.filter((t) => t.waited != null).map((t) => t.waited), 0.9),
      aiFast: pct(turns.filter((t) => t.waited != null && t.waited <= 2 * MIN).length, turns.filter((t) => t.waited != null).length),
      read: pct(turns.flatMap((t) => t.msgs).filter((m) => m.status === "read").length, turns.reduce((s, t) => s + t.msgs.length, 0)),
      noHuman: convs.filter((x) => !x.human.length).length, offHours: pct(inbound.filter((m) => { const s = slot(m.t); return s.wd > 4 || s.h < 9 || s.h >= 18; }).length, inbound.length),
      followed, revived, revivedRate: pct(revived, followed), paidAmount: convs.filter((x) => x.paid).reduce((s, x) => s + (+x.lead.paidAmount || 0), 0),
    },
    funnel, days: Object.values(days).sort((x, y) => (x.day < y.day ? -1 : 1)), weeks, trend, eras,
    clients: { delays: buckets, heat, topics, objections, first: top(firsts, 8), levels: top(count(convs.map((x) => ({ frio: "Frío", tibio: "Tibio", caliente: "Caliente" }[x.c.level] || "Sin clasificar")))), interest: top(count(convs.map((x) => (x.c.contact && x.c.contact.programTitle) || x.c.interest)), 6), country: top(count(convs.map((x) => countryOf(x.c.phone))), 6), trainer: top(count(convs.map((x) => ({ si: "Ya es entrenador", no: "Quiere empezar" }[x.c.contact && x.c.contact.isTrainer] || "No se sabe")))), platform: top(count(convs.map((x) => (x.c.platform === "instagram" ? "Instagram" : "WhatsApp")))) },
    performance, drop, handoff, issues, skipped, cost, tips,
    convs: convs.slice().reverse().slice(0, 500).map((x) => ({ ...link(x, x.c.last_text), start: new Date(x.start).toISOString(), turns: x.turns.length, client: x.inAfter.length, rate: rate(x.turns).rate, delay: median(x.turns.filter((t) => t.result === "answered").map((t) => t.delay)), state: x.state, level: x.c.level || "", topics: x.topics.slice(0, 3) })),
    _all: convs,
  };
}
function human(v) {
  if (v == null) return "—";
  if (v < MIN) return Math.round(v / 1000) + " s";
  if (v < HOUR) return Math.round(v / MIN) + " min";
  if (v < 2 * DAY) return (Math.round((v / HOUR) * 10) / 10 + " h");
  return Math.round(v / DAY) + " días";
}

/* ---------- datos ---------- */
const MILESTONES = [["journey_migration_v1", "Bienvenida aprobada"], ["journey_migration_v2", "Atiende «quiero más información»"], ["journey_migration_v3", "Atiende a todos los nuevos, con voz"], ["journey_migration_v4", "Sin guiones"]];
let cache = null, loading = null;
async function load({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < 2 * MIN) return cache.data;
  if (loading) return loading;
  loading = (async () => {
    const auto = require("./automation");
    const [conversations, messages, jobs, leads, reach, usage, cfg, saved, lessonsDone, ...marks] = await Promise.all([
      collection("wa_conversations").getFullList({ sort: "id", fields: "id,name,username,phone,platform,status,last_text,last_at,ai_mode,ai_note,handoff,handoff_reason,student,lead,interest,contact,level,journey" }),
      collection("wa_messages").getFullList({ sort: "at,id", fields: "id,conversation,dir,via,author,text,transcript,transcript_error,attachments,status,error,at" }),
      collection("wa_jobs").getFullList({ sort: "id", fields: "id,kind,conversation,status,error,log,run_at,created" }),
      collection("promo_leads").getFullList({ sort: "id", fields: "id,status,paidAt,paidAmount,currency,programTitle" }),
      collection("reach_log").getFullList({ sort: "id", filter: "ok = true", fields: "id,phone,created" }),
      getSetting("claude_usage", null), auto.agentConfig(), getSetting("ai_metrics_report", null), getSetting("ai_lessons_done", {}),
      ...MILESTONES.map(([key]) => getSetting(key, null)),
    ]);
    // la charla del dueño con su clon y los números que reciben alertas no son clientes
    const alerts = require("./alerts"), alertCfg = await alerts.config();
    const isOwner = async (c) => alerts.isTeam(c, alertCfg) || !!(auto.ownerHooks.isOwnerConv && (await auto.ownerHooks.isOwnerConv(c)));
    const keep = [];
    for (const c of conversations) if (!(await isOwner(c).catch(() => false))) keep.push(c);
    const data = { conversations: keep, owner: conversations.length - keep.length, messages, jobs, leads, reach, report: saved && saved.report, audit: (saved && saved.audit) || {}, lessonsDone, usage, handoffWords: cfg.handoff, milestones: marks.map((m, i) => ({ label: MILESTONES[i][1], at: m && m.at })).filter((m) => m.at) };
    cache = { at: Date.now(), data };
    return data;
  })().finally(() => { loading = null; });
  return loading;
}

const RANGES = { all: null, "30": 30, "14": 14, "7": 7 };
async function metrics({ range = "all", fresh = false, internal = false } = {}) {
  if (!(range in RANGES)) throw new HttpError(400, "Período desconocido.");
  const out = compute(await load({ fresh }), { from: RANGES[range] ? Date.now() - RANGES[range] * DAY : null });
  if (!internal) delete out._all;
  return { ...out, range };
}

const clear = () => { cache = null; };

module.exports = { compute, metrics, load, clear, human, said, HUMAN, HOUR, DAY };
