// Alertas al WhatsApp del equipo: Giselle avisa que un cliente pidió precio (o un asesor, el PDF, o
// mandó un comprobante) y hay que atenderlo. Salen del número de InnovaFit hacia los números que se
// cargan en Mensajes → Avisos. No pueden ir al mismo número: Meta no deja que un número se escriba solo.
const { collection, filter, iso, digits, HttpError } = require("./db");
const { getSetting, setSetting } = require("./store");
const { PUBLIC_URL } = require("./config");
const wa = require("./whatsapp");

const KINDS = {
  precio: ["💰", "Pidió precio"], asesor: ["🙋", "Necesita a un asesor"], pdf: ["📄", "Pidió el PDF del programa"], comprobante: ["✅", "Mandó un comprobante de pago"],
};
const DEFAULTS = { enabled: false, phones: [], kinds: { precio: true, asesor: true, pdf: false, comprobante: true }, remind: 30 };
const PRICE = /\b(precios?|costos?|cu[aá]nto (?:cuesta|vale|sale|es|ser[ií]a|cobran)|inversi[oó]n|mensualidad(?:es)?|formas? de pago|meses sin intereses|qu[eé] precio)(?![\p{L}])/iu;

const tail = (p) => digits(p).slice(-10);
async function config() {
  const s = (await getSetting("team_alerts", null)) || {};
  return { ...DEFAULTS, ...s, kinds: { ...DEFAULTS.kinds, ...(s.kinds || {}) } };
}
const isTeam = (conv, cfg) => conv.platform !== "instagram" && tail(conv.phone).length === 10 && (cfg.phones || []).some((p) => tail(p) === tail(conv.phone));

async function save(b = {}) {
  const own = tail(((await wa.waAccount()) || {}).phone);
  const phones = [...new Set((Array.isArray(b.phones) ? b.phones : []).map((p) => { const d = digits(p); return d.length === 10 ? "52" + d : d; }).filter(Boolean))].slice(0, 5);
  for (const p of phones) {
    if (p.length < 11 || p.length > 15) throw new HttpError(400, "El número " + p + " no es válido: escribilo con código de país, por ejemplo 52 33 1234 5678.");
    if (own && tail(p) === own) throw new HttpError(400, "Ese es el mismo número desde el que escribe Giselle, y WhatsApp no deja que un número se escriba a sí mismo. Cargá otro celular del equipo.");
  }
  if (b.enabled && !phones.length) throw new HttpError(400, "Cargá al menos un número para recibir las alertas.");
  const next = { enabled: !!b.enabled, phones, kinds: Object.fromEntries(Object.keys(KINDS).map((k) => [k, !!(b.kinds || {})[k]])), remind: Math.max(0, Math.min(240, Math.round(+b.remind) || 0)) };
  await setSetting("team_alerts", next);
  require("./metrics").clear();
  // la plantilla hace falta para escribirle a un número que no habló con InnovaFit en las últimas 24 h
  let template = "";
  if (next.enabled) template = await require("./reach").createTemplates(["alerta"]).then((r) => r[0].status + (r[0].error ? ": " + r[0].error : "")).catch((e) => "ERROR: " + e.message);
  return { ...next, template };
}

const nameOf = (c) => c.name || (c.username ? "@" + c.username : c.phone ? "+" + c.phone : "Un contacto");
async function deliver(phones, { icon, title, conv, quote, note }) {
  const reach = require("./reach");
  const url = PUBLIC_URL + "/admin#/mensajes/bandeja?c=" + conv.id;
  const who = nameOf(conv) + (conv.phone && conv.name ? " (+" + digits(conv.phone) + ")" : "");
  const out = [];
  for (const phone of phones) {
    try {
      const c = await reach.convFor(phone);
      // Giselle no atiende ni le hace seguimiento a los números del equipo
      if (c && c.ai_mode === "auto") await collection("wa_conversations").update(c.id, { ai_mode: "off" });
      const how = await reach.sendWhatsApp({
        phone, name: "Equipo InnovaFit", tpl: reach.TEMPLATES.alerta, params: [who, title.toLowerCase(), quote || "sin texto", url],
        text: [icon + " *" + title + "*", who, quote ? "«" + quote + "»" : "", note || "", "Abrir la charla: " + url, conv.phone ? "Escribirle desde tu WhatsApp: https://wa.me/" + digits(conv.phone) : ""].filter(Boolean).join("\n"),
      });
      out.push({ phone, ok: true, detail: how });
    } catch (e) { out.push({ phone, ok: false, detail: String(e.message).slice(0, 400) }); }
  }
  return out;
}

// Una alerta por charla y por motivo cada 12 h. Nunca frena la atención: si falla, queda en el registro.
const sending = new Set();
async function alert(kind, conv, { quote = "", note = "", reminder = false } = {}) {
  if (!conv || conv.id === "preview") return "no";
  const cfg = await config();
  if (!cfg.enabled || !cfg.phones.length || !cfg.kinds[kind] || isTeam(conv, cfg)) return "no";
  const base = "alerta:" + (reminder ? "recordatorio" : kind) + ":" + conv.id;
  if (sending.has(base)) return "dup";
  sending.add(base);
  try {
    const col = collection("reach_log");
    const since = iso(Date.now() - 12 * 3600e3);
    // un "necesita asesor" justo después de "pidió precio" es la misma situación
    const same = kind === "asesor" && !reminder ? ["asesor", "precio"] : [reminder ? "recordatorio" : kind];
    for (const k of same) if (await col.getFirstListItem(filter("key ~ {:k} && created >= {:s}", { k: "alerta:" + k + ":" + conv.id, s: since })).catch(() => null)) return "dup";
    const [icon, title] = reminder ? ["⏰", "Sigue esperando que lo atiendan"] : KINDS[kind];
    const r = await deliver(cfg.phones, { icon, title, conv, quote: String(quote).replace(/\s+/g, " ").trim().slice(0, 200), note });
    for (const x of r) await col.create({ key: base + ":" + Date.now() + ":" + x.phone.slice(-4), kind: "alerta", phone: x.phone, name: nameOf(conv).slice(0, 160), ok: x.ok, detail: x.detail }).catch(() => {});
    for (const x of r) if (!x.ok) console.error("[alertas]", x.detail);
    return r.some((x) => x.ok) ? "enviada" : "falló";
  } finally { sending.delete(base); }
}
const quiet = (p) => Promise.resolve(p).catch((e) => console.error("[alertas]", e.message));

// Mensaje entrante de un cliente: ¿preguntó el precio o mandó un comprobante?
async function onMessage(conv, message) {
  const text = wa.said(message).replace(/^🎤\s*/, "");
  if ((message.attachments || []).length) {
    const list = await collection("wa_messages").getFullList({ filter: filter("conversation = {:c}", { c: conv.id }), sort: "at,id", fields: "id,dir,text,transcript,attachments,status,at" });
    const { receipt } = require("./sales").detect(list);
    if (receipt && receipt.id === message.id) return alert("comprobante", conv, { quote: text, note: "Revisá el pago y marcá la venta en el panel." });
  }
  if (PRICE.test(text)) return alert("precio", conv, { quote: text, note: conv.handoff ? "La charla ya está en manos del equipo." : "Giselle le está contestando; entrá para cerrar la venta." });
  return "no";
}

// Recordatorio: Giselle lo pasó al equipo y, pasado el plazo, todavía nadie le escribió.
async function remind() {
  const cfg = await config();
  if (!cfg.enabled || !cfg.remind || !cfg.phones.length) return;
  const { inHours } = require("./automation");
  if (!inHours({ from: "09:00", to: "21:00", days: [0, 1, 2, 3, 4, 5, 6] })) return;
  const list = await collection("wa_conversations").getFullList({ filter: filter("handoff = true && status = 'open' && last_at >= {:s}", { s: iso(Date.now() - 12 * 3600e3) }), sort: "id", fields: "id,name,username,phone,platform,journey,handoff_reason,last_text" });
  for (const c of list) {
    const j = c.journey || {}, t = j.sales && new Date(j.sales.at).getTime();
    if (!t || j.human || Date.now() - t < cfg.remind * 60e3 || Date.now() - t > 12 * 3600e3) continue;
    const seen = await collection("wa_messages").getList(1, 1, { filter: filter("conversation = {:c} && dir = 'out' && at >= {:a} && (author != '' || via = 'phone' || via = 'zernio')", { c: c.id, a: iso(t) }), fields: "id" });
    if (!seen.items.length) await quiet(alert(cfg.kinds.precio ? "precio" : "asesor", c, { reminder: true, quote: c.last_text, note: "Giselle le dio los costos hace " + Math.round((Date.now() - t) / 60e3) + " min y nadie del equipo le escribió." }));
  }
}

async function test() {
  const cfg = await config();
  if (!cfg.phones.length) throw new HttpError(400, "Cargá y guardá al menos un número.");
  const r = await deliver(cfg.phones, { icon: "🔔", title: "Prueba de alerta de Giselle", conv: { id: "", name: "Cliente de ejemplo", phone: "" }, quote: "Hola, ¿cuánto cuesta la certificación?", note: "Así te voy a avisar." });
  return r;
}
function startAlerts() { setInterval(() => quiet(remind()), 5 * 60e3).unref(); }

module.exports = { KINDS, config, save, isTeam, alert, onMessage, remind, test, startAlerts, quiet, PRICE };
