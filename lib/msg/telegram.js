// Telegram: el bot privado del admin para hablar con su clon.
// - El admin crea el bot con @BotFather y pega el token en Mensajes → Mi clon. El servidor
//   registra el webhook con un secreto propio (cabecera X-Telegram-Bot-Api-Secret-Token).
// - El bot obedece a UN solo chat: el que se vinculó con el código de un uso del panel.
const crypto = require("crypto");
const { HttpError } = require("./db");
const { getSecret, setSecret, deleteSecret } = require("./store");
const { PUBLIC_URL } = require("./config");

const API = "https://api.telegram.org";
const MAX_FILE = 20 * 1024 * 1024;
const tgSecret = () => getSecret("telegram_bot");

async function tg(method, body, { token } = {}) {
  const key = token || (await tgSecret())?.secret;
  if (!key) throw new HttpError(409, "Falta conectar el bot de Telegram en Mensajes → Mi clon.");
  let r;
  try {
    r = await fetch(API + "/bot" + key + "/" + method, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new HttpError(504, "No pudimos conectar con Telegram (" + ((e.cause && e.cause.code) || e.message) + ").");
  }
  const data = await r.json().catch(() => ({}));
  if (!data.ok) throw new HttpError(r.status === 401 || r.status === 404 ? 400 : 502, r.status === 401 || r.status === 404 ? "Telegram no reconoce ese token: copialo completo desde @BotFather." : "Telegram respondió: " + (data.description || r.status));
  return data.result;
}

async function connectBot(token) {
  token = String(token || "").trim();
  if (!/^\d{5,}:[\w-]{30,}$/.test(token)) throw new HttpError(400, "El token tiene que tener la forma 123456789:ABC… (lo da @BotFather).");
  const me = await tg("getMe", {}, { token });
  const hook = crypto.randomBytes(24).toString("hex");
  await tg("setWebhook", { url: PUBLIC_URL + "/webhooks/telegram", secret_token: hook, allowed_updates: ["message", "callback_query"], drop_pending_updates: true }, { token });
  await tg("setMyCommands", { commands: [
    { command: "resumen", description: "Cómo viene InnovaFit hoy" },
    { command: "ideas", description: "Ideas para vender más" },
    { command: "pendientes", description: "Lo que espera tu sí" },
    { command: "entrenar", description: "Enseñarme con audios" },
    { command: "listo", description: "Terminar el entrenamiento" },
    { command: "lecciones", description: "Lo que ya me enseñaste" },
    { command: "ayuda", description: "Qué puedo hacer" },
  ] }, { token }).catch(() => {});
  await setSecret("telegram_bot", { secret: token, label: JSON.stringify({ hook, username: me.username, name: me.first_name }) });
  return { username: me.username, name: me.first_name };
}

async function disconnectBot() {
  await tg("deleteWebhook", {}).catch(() => {});
  await deleteSecret("telegram_bot");
}

async function botInfo() {
  const s = await tgSecret();
  if (!s || !s.secret) return null;
  try { const { username, name } = JSON.parse(s.label || "{}"); return { username, name }; } catch { return { username: "", name: "" }; }
}

async function validHook(header) {
  const s = await tgSecret();
  let hook = "";
  try { hook = JSON.parse((s && s.label) || "{}").hook || ""; } catch {}
  if (!hook || !header) return false;
  const a = Buffer.from(String(header)), b = Buffer.from(hook);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Manda un texto (en partes si es largo). buttons: [[{text, data|url}]] debajo del último.
async function sendTg(chatId, text, { buttons } = {}) {
  const parts = [];
  let rest = String(text || "").trim() || "…";
  while (rest.length > 4000) {
    const cut = Math.max(rest.lastIndexOf("\n", 4000), 2000);
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  parts.push(rest);
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    await tg("sendMessage", {
      chat_id: chatId, text: parts[i], link_preview_options: { is_disabled: true },
      ...(last && buttons && buttons.length ? { reply_markup: { inline_keyboard: buttons.map((row) => row.map((b) => (b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.data }))) } } : {}),
    });
  }
}

async function sendVoiceTg(chatId, buffer) {
  const key = (await tgSecret())?.secret;
  if (!key) throw new HttpError(409, "Falta conectar el bot de Telegram.");
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("voice", new Blob([buffer], { type: "audio/mpeg" }), "voz.mp3");
  const r = await fetch(API + "/bot" + key + "/sendVoice", { method: "POST", body: form, signal: AbortSignal.timeout(60000) });
  const data = await r.json().catch(() => ({}));
  if (!data.ok) throw new HttpError(502, "Telegram no aceptó el audio: " + (data.description || r.status));
  return data.result;
}

const typing = (chatId) => tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});

async function downloadTg(fileId) {
  const s = await tgSecret();
  const f = await tg("getFile", { file_id: fileId });
  if (!f || !f.file_path) throw new HttpError(502, "Telegram no devolvió el archivo.");
  if (f.file_size && f.file_size > MAX_FILE) throw new HttpError(413, "El archivo es muy grande (máximo 20 MB).");
  const r = await fetch(API + "/file/bot" + s.secret + "/" + f.file_path, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new HttpError(502, "No pudimos bajar el archivo de Telegram (" + r.status + ").");
  const ext = (f.file_path.split(".").pop() || "").toLowerCase();
  const byExt = { oga: "audio/ogg", ogg: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf" };
  return { buffer: Buffer.from(await r.arrayBuffer()), mime: byExt[ext] || "application/octet-stream" };
}

module.exports = { tg, connectBot, disconnectBot, botInfo, validHook, sendTg, sendVoiceTg, typing, downloadTg };
