// Audios → texto (para que la IA entienda las notas de voz) y texto → voz (ElevenLabs,
// para que el clon conteste con audios por Telegram).
// Transcribe con la primera clave cargada que sepa hacerlo: Groq (gratis, rápido),
// OpenAI o Gemini. Si una falla, prueba la siguiente. Grok (xAI) no transcribe.
const { HttpError } = require("./db");
const { getSecret } = require("./store");

const MAX = 25 * 1024 * 1024;
const PROMPT = "Audio de WhatsApp de un entrenador personal o interesado en las certificaciones de InnovaFit (México y Latinoamérica). Español.";
const ENGINES = {
  groq: { label: "Groq", model: "whisper-large-v3-turbo", url: "https://api.groq.com/openai/v1/audio/transcriptions" },
  openai: { label: "OpenAI", model: "gpt-4o-mini-transcribe", url: "https://api.openai.com/v1/audio/transcriptions" },
  gemini: { label: "Gemini", model: "gemini-3.5-flash" },
};
const ORDER = Object.keys(ENGINES);

async function canTranscribe() {
  for (const p of ORDER) if ((await getSecret(p))?.secret) return true;
  return false;
}

const extOf = (mime) => ({ "audio/ogg": "ogg", "audio/opus": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "m4a", "audio/amr": "amr", "audio/wav": "wav", "audio/webm": "webm" })[String(mime).split(";")[0]] || "ogg";

// Baja un archivo (audio o foto). Solo https; si es de Zernio y pide la clave, se la pasa.
async function download(url, maxBytes = MAX) {
  let u;
  try { u = new URL(url); } catch { throw new HttpError(400, "El archivo no tiene una dirección válida."); }
  if (u.protocol !== "https:") throw new HttpError(400, "El archivo no viene por una dirección segura.");
  const get = (headers = {}) => fetch(u, { headers, redirect: "follow", signal: AbortSignal.timeout(30000) });
  let r = await get();
  if ([401, 403].includes(r.status) && /zernio|getlate/i.test(u.hostname)) {
    const key = (await getSecret("zernio"))?.secret;
    if (key) r = await get({ authorization: "Bearer " + key });
  }
  if (!r.ok) throw new HttpError(502, "No pudimos bajar el archivo (" + r.status + "). WhatsApp los guarda por tiempo limitado.");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw new HttpError(413, "El archivo es demasiado pesado.");
  return { buffer: buf, mime: (r.headers.get("content-type") || "application/octet-stream").split(";")[0] };
}

async function whisper(engine, key, buffer, mime) {
  const form = new FormData();
  form.append("file", new File([buffer], "audio." + extOf(mime), { type: mime }));
  form.append("model", engine.model);
  form.append("language", "es");
  form.append("prompt", PROMPT);
  form.append("response_format", "json");
  const r = await fetch(engine.url, { method: "POST", headers: { authorization: "Bearer " + key }, body: form, signal: AbortSignal.timeout(90000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, engine.label + ": " + ((data.error && data.error.message) || "error " + r.status));
  return String(data.text || "").trim();
}

async function geminiAudio(engine, key, buffer, mime) {
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + engine.model + ":generateContent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data: buffer.toString("base64") } }, { text: PROMPT + "\nTranscribí el audio palabra por palabra, sin comentarios. Si no se entiende nada, respondé solo: (inaudible)" }] }],
      generationConfig: { temperature: 0 },
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, "Gemini: " + ((data.error && data.error.message) || "error " + r.status));
  return ((data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || []).map((p) => p.text || "").join("").trim();
}

async function transcribe(buffer, mime = "audio/ogg") {
  const errors = [];
  for (const id of ORDER) {
    const key = (await getSecret(id))?.secret;
    if (!key) continue;
    const engine = ENGINES[id];
    try {
      const text = id === "gemini" ? await geminiAudio(engine, key, buffer, mime) : await whisper(engine, key, buffer, mime);
      if (text) return { text: text.slice(0, 8000), engine: engine.label };
      errors.push(engine.label + ": no devolvió texto");
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (!errors.length) throw new HttpError(400, "Para transcribir audios cargá una clave de Groq (gratis), OpenAI o Gemini en Mensajes → Conexión.");
  throw new HttpError(502, "No se pudo transcribir: " + errors.join(" · "));
}

/* ---------- Voz (ElevenLabs) ---------- */
const VOICE_MODELS = { eleven_flash_v2_5: "Flash v2.5 (rápido y barato)", eleven_multilingual_v2: "Multilingual v2 (más natural)" };
const VOICE_DEFAULTS = { replies: "audio", alerts: false, voiceId: "", voiceName: "", model: "eleven_flash_v2_5", maxChars: 900, dailyChars: 8000 };

async function listVoices() {
  const key = (await getSecret("elevenlabs"))?.secret;
  if (!key) throw new HttpError(409, "Falta la clave de ElevenLabs.");
  const r = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status === 401 ? 400 : 502, "ElevenLabs: " + ((data.detail && (data.detail.message || data.detail)) || "error " + r.status));
  return (data.voices || []).map((v) => ({ id: v.voice_id, name: v.name, labels: v.labels || {} }));
}

// Texto para escuchar: sin links, emojis de lista ni marcas.
const speakable = (t, max) => {
  const s = String(t || "").replace(/https?:\/\/\S+/g, "el link").replace(/[✅❓💡🚨⏰👀•*_#>]/gu, "").replace(/\n{2,}/g, ". ").replace(/\n/g, ", ").replace(/\s{2,}/g, " ").trim();
  return s.length > max ? s.slice(0, s.lastIndexOf(" ", max)) + "…" : s;
};

let spent = { day: "", chars: 0 };
async function tts(text, cfg) {
  const key = (await getSecret("elevenlabs"))?.secret;
  if (!key || !cfg.voiceId) return null;
  const s = speakable(text, cfg.maxChars || 900);
  const day = new Date().toISOString().slice(0, 10);
  if (spent.day !== day) spent = { day, chars: 0 };
  if (spent.chars + s.length > (cfg.dailyChars || 8000)) return null;
  const r = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(cfg.voiceId) + "?output_format=mp3_44100_64", {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text: s, model_id: cfg.model || "eleven_flash_v2_5" }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw new HttpError(502, "ElevenLabs no generó el audio (" + r.status + ").");
  spent.chars += s.length;
  return Buffer.from(await r.arrayBuffer());
}

module.exports = { canTranscribe, download, transcribe, VOICE_MODELS, VOICE_DEFAULTS, listVoices, tts };
