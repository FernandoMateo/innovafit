// Audios → texto (para que la IA entienda las notas de voz) y texto → voz (ElevenLabs,
// para que el clon conteste con audios por Telegram).
// Transcribe con la primera clave cargada que sepa hacerlo: Groq (gratis, rápido),
// OpenAI o Gemini. Si una falla, prueba la siguiente. Grok (xAI) no transcribe.
const { HttpError } = require("./db");
const { getSecret, getSetting, setSetting } = require("./store");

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

/* ---------- Voz del agente (notas de voz a los contactos) ---------- */
// Voces femeninas mexicanas de la biblioteca de ElevenLabs, elegidas por sonar naturales en charla.
const MX_VOICES = [
  { id: "m7yTemJqdIqrcNleANfX", name: "Ana María · joven, cálida y casual (recomendada)", search: "Ana María" },
  { id: "akOBlaKhFd59YlK6xz9u", name: "Lucía · cálida y conversacional", search: "Lucia Warm Conversational" },
  { id: "ewn5JTa3lNPY8QVuZJi6", name: "Ana Sofía · conversacional, acento neutro", search: "Ana Sofía" },
  { id: "9Godp7dNohUvXk6qp0gS", name: "Regina · dulce y amigable", search: "Regina Contact Center" },
  { id: "13VFWfJ7e20fmvmaqXWl", name: "Marisol · norteña, buena onda", search: "Marisol conversacional" },
  { id: "pmruOMcxgUotq2bYO5Ne", name: "Pamela · CDMX, segura y profesional", search: "Pamela" },
];
const AGENT_VOICE = { mode: "mirror", voiceId: MX_VOICES[0].id, model: "eleven_multilingual_v2", maxChars: 700, dailyChars: 20000 };
const OPENAI_STYLE = "Hablás como una mujer joven de México, en tono casual, cálido y natural, como una asesora que manda una nota de voz por WhatsApp. Acento mexicano neutro, ritmo relajado, sin sonar a locutora.";

// Las voces de la biblioteca hay que sumarlas a la cuenta una vez; se guarda el id que queda.
async function libraryVoiceId(key, voiceId) {
  const map = (await getSetting("eleven_voice_map", {})) || {};
  if (map[voiceId]) return map[voiceId];
  const mine = await fetch("https://api.elevenlabs.io/v1/voices/" + encodeURIComponent(voiceId), { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15000) });
  if (mine.ok) return voiceId;
  const preset = MX_VOICES.find((v) => v.id === voiceId);
  const q = new URLSearchParams({ page_size: "100", language: "es", search: preset ? preset.search : "" });
  const list = await fetch("https://api.elevenlabs.io/v1/shared-voices?" + q, { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => ({}));
  const v = (list.voices || []).find((x) => x.voice_id === voiceId);
  if (!v) return voiceId;
  const r = await fetch("https://api.elevenlabs.io/v1/voices/add/" + encodeURIComponent(v.public_owner_id) + "/" + encodeURIComponent(voiceId), {
    method: "POST", headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ new_name: (preset ? preset.name.split(" · ")[0] : v.name) + " (InnovaFit)" }), signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, "ElevenLabs no dejó sumar la voz: " + ((data.detail && (data.detail.message || data.detail)) || r.status) + ". Probá con otra voz o revisá tu plan.");
  const id = data.voice_id || voiceId;
  await setSetting("eleven_voice_map", { ...map, [voiceId]: id });
  return id;
}

let agentSpent = { day: "", chars: 0 };
// Genera la voz. ogg: true → Ogg/Opus (lo que WhatsApp muestra como nota de voz); si no, mp3.
// Usa ElevenLabs; si no hay clave, OpenAI (gpt-4o-mini-tts con estilo mexicano). Devuelve null si no hay ninguna.
async function speech(text, cfg = {}, { ogg = false } = {}) {
  const c = { ...AGENT_VOICE, ...cfg };
  const s = speakable(text, c.maxChars || 700);
  if (!s) return null;
  const day = new Date().toISOString().slice(0, 10);
  if (agentSpent.day !== day) agentSpent = { day, chars: 0 };
  if (agentSpent.chars + s.length > (c.dailyChars || 20000)) throw new HttpError(429, "Se llegó al límite diario de caracteres de voz.");
  const eleven = (await getSecret("elevenlabs"))?.secret;
  if (eleven) {
    const say = async (voiceId) => fetch("https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(voiceId) + "?output_format=" + (ogg ? "opus_48000_64" : "mp3_44100_64"), {
      method: "POST",
      headers: { "xi-api-key": eleven, "content-type": "application/json", accept: ogg ? "audio/ogg" : "audio/mpeg" },
      body: JSON.stringify({ text: s, model_id: c.model || "eleven_multilingual_v2", voice_settings: { stability: 0.4, similarity_boost: 0.8, style: 0.25, use_speaker_boost: true } }),
      signal: AbortSignal.timeout(60000),
    });
    let r = await say(c.voiceId);
    if (r.status === 404 || r.status === 400 || r.status === 422) {
      const err = await r.text().catch(() => "");
      if (/voice/i.test(err)) r = await say(await libraryVoiceId(eleven, c.voiceId));
      else throw new HttpError(502, "ElevenLabs: " + err.slice(0, 200));
    }
    if (!r.ok) throw new HttpError(502, "ElevenLabs no generó el audio (" + r.status + ").");
    agentSpent.chars += s.length;
    return { buffer: Buffer.from(await r.arrayBuffer()), mime: ogg ? "audio/ogg" : "audio/mpeg", engine: "ElevenLabs" };
  }
  const openai = (await getSecret("openai"))?.secret;
  if (openai) {
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", headers: { authorization: "Bearer " + openai, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "coral", input: s, instructions: OPENAI_STYLE, response_format: ogg ? "opus" : "mp3" }),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) throw new HttpError(502, "OpenAI no generó el audio (" + r.status + ").");
    agentSpent.chars += s.length;
    return { buffer: Buffer.from(await r.arrayBuffer()), mime: ogg ? "audio/ogg" : "audio/mpeg", engine: "OpenAI" };
  }
  return null;
}

module.exports = { canTranscribe, download, transcribe, VOICE_MODELS, VOICE_DEFAULTS, listVoices, tts, MX_VOICES, AGENT_VOICE, speech };
