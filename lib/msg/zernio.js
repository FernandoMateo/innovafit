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

// Qué hacer según el código de error de Zernio (docs.zernio.com/v2/errors).
function hintFor(code, msg) {
  if (/read-only permission|read.?only/i.test(msg) && !/account/i.test(code)) return "La clave de la API es de solo lectura: en zernio.com → API Keys creá una de lectura y escritura (Read & Write) y pegala en Mensajes → Conexión.";
  const H = {
    insufficient_permissions: "La clave no tiene permiso para mandar mensajes: creá en zernio.com → API Keys una clave de lectura y escritura con el grupo “messages” habilitado.",
    inbox_required: "Tu plan de Zernio no incluye la bandeja (Inbox): activá la prueba o el complemento Inbox en zernio.com → Billing, o pasá a la facturación por uso.",
    message_allowance_exceeded: "Se usaron los 10.000 mensajes gratis del mes y no hay tarjeta cargada: agregá un medio de pago en zernio.com → Billing.",
    payment_required: "Zernio pide un pago o saldo: revisá zernio.com → Billing.",
    insufficient_balance: "No hay saldo en Zernio: revisá zernio.com → Billing.",
    reconnect_required: "Hay que reconectar el número de WhatsApp en zernio.com (Accounts → Reconnect).",
    account_disconnected: "El número de WhatsApp está desconectado en Zernio: reconectalo en zernio.com → Accounts.",
    account_read_only: "El número se conectó en Zernio solo para leer: reconectalo dando permiso de mensajes.",
    account_suspended: "La cuenta de Zernio está suspendida: escribile al soporte de Zernio.",
    invalid_credentials: "La clave de Zernio no es válida o fue revocada: creá otra en zernio.com → API Keys.",
    account_not_found: "Zernio no encuentra ese número con esta clave: volvé a elegir la cuenta en Mensajes → Conexión.",
    platform_api_error: "Meta (WhatsApp) rechazó el envío por el permiso de la conexión, no por la clave de Zernio: en zernio.com → Accounts desconectá y volvé a conectar el número dando todos los permisos, y revisá en business.facebook.com → WhatsApp Manager que el número no esté restringido y tenga método de pago.",
    conversation_not_found: "Zernio no encuentra esa charla: tocá “Traer conversaciones” en Conexión.",
  };
  return H[code] || "";
}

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
    // El error puede venir como texto (v1) o como objeto { code, message } (v2).
    const eo = data && typeof data.error === "object" && data.error ? data.error : {};
    const code = String((data && data.code) || eo.code || "");
    const raw = String(eo.message || (typeof (data && data.error) === "string" ? data.error : "") || (data && data.message) || "error " + r.status).replace(/\.?\s*$/, "");
    console.error("[zernio]", method, path, r.status, code, raw);
    const pcode = pe && (pe.code || (pe.error && pe.error.code));
    const META = {
      131005: "Meta negó el acceso (131005): la conexión de Zernio no tiene el permiso de mandar mensajes sobre este número. En business.facebook.com → Configuración → Integraciones comerciales quitá Zernio, y en zernio.com → Accounts volvé a conectar el número aceptando todos los permisos (sobre todo “whatsapp_business_messaging”) y eligiendo la cuenta de WhatsApp correcta.",
      131031: "Meta bloqueó la cuenta de WhatsApp (131031): revisá avisos en business.facebook.com → WhatsApp Manager.",
      190: "Venció el acceso que Meta le dio a Zernio (190): reconectá el número en zernio.com → Accounts.",
    };
    const credit = /2593184|billing partner|credit line/i.test(raw + " " + JSON.stringify(pe || {}));
    const hint = credit
      ? "Meta solo deja mandar al proveedor que tiene la línea de crédito de esta cuenta de WhatsApp, y sigue siendo un proveedor anterior: en business.facebook.com → Facturación y pagos → Cuentas → la cuenta de WhatsApp, poné tu tarjeta como método de pago predeterminado; si sigue fallando, pedile a ese proveedor que revoque su línea de crédito (en Líneas de crédito figura como “Asignada desde”)."
      : META[pcode] || hintFor(code, raw) || HINT[r.status] || "";
    const pmsg = pe && String(pe.message || (pe.error && pe.error.message) || "").slice(0, 200);
    if (pe) console.error("[zernio] error de la plataforma:", JSON.stringify(pe).slice(0, 600));
    const meta = pcode || pmsg ? " Meta dice: " + [pmsg, pcode ? "código " + pcode : ""].filter(Boolean).join(" · ") + "." : "";
    const err = new HttpError(r.status >= 500 ? 502 : r.status === 401 ? 400 : r.status, ("Zernio: " + raw + (code ? " (" + code + ")" : "") + "." + meta + " " + hint).trim());
    err.zstatus = r.status;
    err.zcode = code || (pe && pe.code);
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

// Diagnóstico de envío sin mandar ningún mensaje: clave, número y permiso de escritura.
async function diagnose(accountId) {
  const checks = [];
  const add = (ok, title, detail) => checks.push({ ok, title, detail: detail || "" });
  let accounts = [];
  try { accounts = await whatsappAccounts(); add(true, "Clave de la API", "Zernio la acepta."); }
  catch (e) { add(false, "Clave de la API", e.message); return checks; }
  const acc = accounts.find((a) => a.id === accountId);
  if (!accountId) add(false, "Número de WhatsApp", "No hay un número elegido en Conexión → Cuentas.");
  else if (!acc) add(false, "Número de WhatsApp", "El número elegido ya no aparece en Zernio con esta clave: volvé a elegirlo en Cuentas.");
  else add(acc.active, "Número de WhatsApp", acc.active ? acc.name + " " + acc.phone + " está conectado." : acc.name + " " + acc.phone + " necesita reconexión: entrá a zernio.com → Accounts → Reconnect.");
  // Permiso de escritura: pedir un enlace de subida no manda nada a nadie.
  try { await zernio("/media/presign", { method: "POST", body: { filename: "prueba.png", contentType: "image/png", size: 68 } }); add(true, "Permiso de la clave", "La clave de Zernio puede escribir. Si igual falla el envío, mirá abajo el detalle de los envíos fallidos: suele ser el permiso de Meta sobre el número."); }
  catch (e) { add(false, "Permiso de la clave", e.message); }
  return checks;
}

module.exports = {
  diagnose, zernio, zernioKey, whatsappAccounts, instagramAccounts, listConversations, listMessages, sendText, markRead, uploadMedia, sendVoice, sendAttachment,
  registerWebhook, testWebhook, validSignature, WEBHOOK_EVENTS,
};
