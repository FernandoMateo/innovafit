// Zernio: el puente con WhatsApp e Instagram (https://docs.zernio.com).
// - La clave la carga el admin en Mensajes → Conexión y queda en msg_secrets ("zernio").
// - Los mensajes entran por webhook (POST /webhooks/zernio) firmado con HMAC-SHA256
//   del cuerpo crudo (cabecera X-Zernio-Signature). El secreto lo genera este servidor.
const crypto = require("crypto");
const { HttpError } = require("./db");
const { getSecret } = require("./store");

const BASE = "https://zernio.com/api/v1";
const WEBHOOK_EVENTS = ["message.received", "message.sent", "message.delivered", "message.read", "message.failed", "conversation.started"];

async function zernioKey() {
  const s = await getSecret("zernio");
  if (!s || !s.secret) throw new HttpError(409, "Falta la clave de Zernio. Cargala en Mensajes → Conexión.");
  return s.secret;
}

const HINT = {
  401: "La clave de Zernio no es válida: revisala en zernio.com → API Keys.",
  403: "Tu plan de Zernio no incluye la bandeja (Inbox) o llegaste al límite de perfiles.",
  429: "Zernio pidió bajar el ritmo (límite por minuto). Probá en un rato.",
};

// Pedido a la API de Zernio. Los errores vuelven en castellano y sin la clave.
async function zernio(path, { method = "GET", body, query, key, idempotency, timeout = 20000 } = {}) {
  const k = key || (await zernioKey());
  const url = new URL(BASE + path);
  for (const [q, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(q, v);
  let r;
  try {
    r = await fetch(url, {
      method,
      signal: AbortSignal.timeout(timeout),
      headers: { authorization: "Bearer " + k, "content-type": "application/json", ...(idempotency ? { "idempotency-key": idempotency } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new HttpError(504, e.name === "TimeoutError" ? "Zernio tardó demasiado en responder. Probá de nuevo." : "No pudimos conectar con Zernio (" + ((e.cause && e.cause.code) || e.message) + ").");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const pe = data && data.platformError;
    console.error("[zernio]", method, path, r.status, (data && data.code) || "", (data && data.error) || "");
    const err = new HttpError(r.status >= 500 ? 502 : r.status === 401 ? 400 : r.status, ("Zernio: " + ((data && data.error) || "error " + r.status) + ". " + (HINT[r.status] || "")).trim());
    err.zcode = (data && data.code) || (pe && pe.code);
    err.platformCode = pe && (pe.code || (pe.error && pe.error.code));
    throw err;
  }
  return data;
}

async function whatsappAccounts(key) {
  const r = await zernio("/accounts", { query: { platform: "whatsapp", limit: 50 }, key });
  return (r.accounts || []).map((a) => ({
    id: a._id,
    name: (a.metadata && a.metadata.verifiedName) || a.displayName || a.username || "WhatsApp",
    phone: (a.metadata && a.metadata.displayPhoneNumber) || a.username || "",
    active: a.isActive !== false && !a.needsReconnection,
    quality: (a.metadata && a.metadata.qualityRating) || null,
  }));
}

async function instagramAccounts(key) {
  const r = await zernio("/accounts", { query: { platform: "instagram", limit: 50 }, key });
  return (r.accounts || []).filter((a) => !a.platform || a.platform === "instagram").map((a) => ({
    id: a._id || a.id,
    username: a.username || (a.metadata && a.metadata.username) || "",
    name: a.displayName || a.username || "Instagram",
    picture: a.profilePicture || (a.metadata && a.metadata.profilePicture) || "",
    active: a.isActive !== false && !a.needsReconnection,
  }));
}

const listConversations = (accountId, cursor, platform = "whatsapp") =>
  zernio("/inbox/conversations", { query: { accountId, platform, limit: 100, cursor } });

const listMessages = (conversationId, accountId, { limit = 50, cursor, sortOrder = "desc" } = {}) =>
  zernio("/inbox/conversations/" + encodeURIComponent(conversationId) + "/messages", { query: { accountId, limit, cursor, sortOrder } });

// Manda texto en una conversación abierta (dentro de las 24 h desde el último mensaje del contacto).
async function sendText(conversationId, accountId, message, idempotency, { humanAgent = false } = {}) {
  try {
    // Instagram: pasadas las 24 h, una persona puede contestar hasta 7 días con la etiqueta HUMAN_AGENT
    const tag = humanAgent ? { messagingType: "MESSAGE_TAG", messageTag: "HUMAN_AGENT" } : {};
    const r = await zernio("/inbox/conversations/" + encodeURIComponent(conversationId) + "/messages", { method: "POST", body: { accountId, message, ...tag }, idempotency });
    return r.data || {};
  } catch (e) {
    if (String(e.platformCode) === "131047" || /24.?h|re-?engagement|window/i.test(e.message)) {
      throw Object.assign(new HttpError(409, "Pasaron más de 24 h desde el último mensaje del contacto: WhatsApp solo deja escribirle con una plantilla aprobada (Mensajes → Avisos)."), { window: true });
    }
    if (/invalid parameter/i.test(e.message)) {
      throw new HttpError(409, "WhatsApp rechazó el mensaje. Pasa cuando la charla es con tu propio número o cuando el contacto nunca te escribió.");
    }
    throw e;
  }
}

// Sube un archivo al almacenamiento de Zernio (vive 7 días) y devuelve su URL pública.
async function uploadMedia(buffer, filename, contentType) {
  const p = await zernio("/media/presign", { method: "POST", body: { filename, contentType, size: buffer.length } });
  const put = await fetch(p.uploadUrl, { method: "PUT", headers: { "content-type": contentType }, body: buffer, signal: AbortSignal.timeout(60000) });
  if (!put.ok) throw new HttpError(502, "No se pudo subir el audio a Zernio (" + put.status + ").");
  return p.publicUrl;
}

// Manda un adjunto (audio, video, imagen o documento) dentro de la ventana de 24 h.
// voiceNote: el audio llega como nota de voz (tiene que ser Ogg/Opus).
async function sendAttachment(conversationId, accountId, url, type, { voiceNote = false, idempotency } = {}) {
  try {
    const r = await zernio("/inbox/conversations/" + encodeURIComponent(conversationId) + "/messages", { method: "POST", body: { accountId, attachmentUrl: url, attachmentType: type, ...(voiceNote ? { voiceNote: true } : {}) }, idempotency, timeout: 60000 });
    return r.data || {};
  } catch (e) {
    if (String(e.platformCode) === "131047" || /24.?h|re-?engagement|window/i.test(e.message)) throw Object.assign(new HttpError(409, "Pasaron más de 24 h desde el último mensaje del contacto."), { window: true });
    throw e;
  }
}
const sendVoice = (conversationId, accountId, url, idempotency) => sendAttachment(conversationId, accountId, url, "audio", { voiceNote: true, idempotency });
const markRead =(conversationId, accountId) =>
  zernio("/inbox/conversations/" + encodeURIComponent(conversationId) + "/read", { method: "POST", body: { accountId } }).catch(() => null);

async function registerWebhook({ url, secret, accountIds, existingId }) {
  const ids = (accountIds || []).filter(Boolean);
  const body = { name: "InnovaFit", url, secret, events: WEBHOOK_EVENTS, ...(ids.length ? { accountIds: ids } : {}) };
  if (existingId) {
    const r = await zernio("/webhooks/settings", { method: "PUT", body: { ...body, _id: existingId, id: existingId } }).catch(() => null);
    if (r && ((r.webhook && r.webhook._id) || r.success)) return (r.webhook && r.webhook._id) || existingId;
  }
  const r = await zernio("/webhooks/settings", { method: "POST", body });
  return r.webhook && r.webhook._id;
}

const testWebhook = (webhookId) => zernio("/webhooks/test", { method: "POST", body: { webhookId } });

// Firma del webhook: hex de HMAC-SHA256 del cuerpo crudo con el secreto.
function validSignature(raw, header, secret) {
  if (!header || !secret || !raw || !raw.length) return false;
  const want = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const got = String(header).trim().replace(/^sha256=/, "").toLowerCase();
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

module.exports = {
  zernio, zernioKey, whatsappAccounts, instagramAccounts, listConversations, listMessages, sendText, markRead, uploadMedia, sendVoice, sendAttachment,
  registerWebhook, testWebhook, validSignature, WEBHOOK_EVENTS,
};
