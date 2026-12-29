// Ventas que se ven en las charlas: si al cliente se le pasó un link de PayPal es una venta sin
// concluir; si después mandó el comprobante, es una venta cerrada. Se etiqueta la charla.
// No cambia el estado del lead: pasarlo a "Pagado" le escribe al cliente y avisa a Meta, y eso lo
// confirma una persona después de validar el pago.
const { collection, filter } = require("./db");

const ms = (v) => (v ? new Date(String(v).replace(" ", "T")).getTime() : NaN);
const LINK = /\b(?:[\w-]+\.)*(?:paypal\.(?:com|me)|py\.pl)\/\S+/i;
const PAID = /\b(comprobante|recibo|voucher|ticket de pago|ya pagu[eé]|pagu[eé]|pago (?:hecho|realizado|listo)|(?:hice|realic[eé]|listo) (?:el |la )?(?:pago|dep[oó]sito|transferencia)|deposit[eé]|transfer[ií])(?![\p{L}])/iu;
const TROUBLE = /\b(error|no me deja|no (?:puedo|pude) pagar|no pasa|rechaz\w+|declin\w+|no funciona|no abre|falla)\b/i; // una captura del problema no es un comprobante
const isFile = (m) => (m.attachments || []).some((a) => a && (["image", "document", "file"].includes(a.type) || /^(image|application)\//i.test(a.mime || "")) && !/webp/i.test(a.mime || ""));
const TAG = { open: "venta sin concluir", closed: "venta cerrada" };

// list: mensajes de una charla en orden. Devuelve { link, receipt } con el mensaje de cada cosa, o null.
function detect(list) {
  const t = (m) => m.t || ms(m.at);
  const near = (m, re) => list.some((x) => x.dir === "in" && Math.abs(t(x) - t(m)) <= 10 * 60e3 && re.test(x.text || x.transcript || ""));
  const link = list.find((m) => m.dir === "out" && m.status !== "failed" && LINK.test(m.text || "")) || null;
  const receipt = list.find((m) => m.dir === "in" && isFile(m) && (near(m, PAID) || (link && t(m) >= t(link) && !near(m, TROUBLE)))) || null;
  return { link, receipt, status: receipt ? "closed" : link ? "open" : null };
}

async function tagConv(c) {
  const list = await collection("wa_messages").getFullList({ filter: filter("conversation = {:c}", { c: c.id }), sort: "at,id", fields: "id,dir,text,transcript,attachments,status,at" });
  const { status } = detect(list);
  if (!status) return null;
  const rest = (c.tags || []).filter((t) => !Object.values(TAG).includes(t));
  const tags = [TAG[status], ...rest].slice(0, 12);
  if (JSON.stringify(tags) !== JSON.stringify(c.tags || [])) await collection("wa_conversations").update(c.id, { tags });
  return status;
}

// Revisa las charlas que cambiaron desde la última vuelta (la primera vez, todas).
let last = 0, busy = false;
async function scan() {
  if (busy) return;
  busy = true;
  try {
    const from = Date.now();
    const list = await collection("wa_conversations").getFullList({ sort: "id", fields: "id,tags", ...(last ? { filter: filter("last_at >= {:d}", { d: new Date(last - 10 * 60e3) }) } : {}) });
    for (const c of list) await tagConv(c).catch((e) => console.error("[ventas]", c.id, e.message));
    last = from;
  } finally { busy = false; }
}
function startSales() {
  const go = () => scan().catch((e) => console.error("[ventas]", e.message));
  setTimeout(go, 45e3).unref();
  setInterval(go, 2 * 60e3).unref();
}

module.exports = { detect, scan, startSales, TAG };
