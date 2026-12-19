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
  return (data.voices || []).map((v) => ({ id: v.voice_id, name: v.name, labels: v.labels || {}, category: v.category || "", preview: v.preview_url || "" }));
}

// Cómo se dicen en voz alta las siglas (el texto escrito no cambia). ISSA se dice con las letras
// en inglés: Ai-Ess-Ess-Ei; sin esto la voz decía "esa". El panel puede sumar o cambiar palabras.
// Siglas en inglés, letra por letra: ISSA = I-S-S-A, NCCA = N-C-C-A (escritas como suenan para la voz en español).
const SAY_DEFAULT = { ISSA: "Ai Ess Ess Ei", NCCA: "En Si Si Ei", "InnovaFit by": "InnovaFit bai" };
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function pronounce(text, say = {}) {
  let s = String(text || "");
  const dict = { ...SAY_DEFAULT, ...(say || {}) };
  // primero las frases más largas ("InnovaFit by" antes que "by")
  for (const k of Object.keys(dict).sort((a, b) => b.length - a.length)) {
    const v = String(dict[k] || "").trim();
    if (!k.trim() || !v) continue;
    s = s.replace(new RegExp("(^|[^\\p{L}\\p{N}])" + escRe(k.trim()) + "(?=$|[^\\p{L}\\p{N}])", "giu"), (_, pre) => pre + v);
  }
  return s;
}
// Texto para escuchar: sin links, emojis de lista ni marcas, y con las siglas bien dichas.
const speakable = (t, max, say) => {
  const s = pronounce(t, say).replace(/https?:\/\/\S+/g, "el link").replace(/[✅❓💡🚨⏰👀•*_#>]/gu, "").replace(/\n{2,}/g, ". ").replace(/\n/g, ", ").replace(/\s{2,}/g, " ").trim();
  return s.length > max ? s.slice(0, s.lastIndexOf(" ", max)) + "…" : s;
};

let spent = { day: "", chars: 0 };
async function tts(text, cfg) {
  const key = (await getSecret("elevenlabs"))?.secret;
  if (!key || !cfg.voiceId) return null;
  const s = speakable(text, cfg.maxChars || 900, cfg.say);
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
const GCS = "https://storage.googleapis.com/eleven-public-prod/database/";
const MX_VOICES = [
  { id: "m7yTemJqdIqrcNleANfX", name: "Ana María · joven, cálida y casual (recomendada)", search: "Ana María", gender: "female", age: "young", preview: "https://api.us.elevenlabs.io/v1/voices/m7yTemJqdIqrcNleANfX/previews/audio?payload=eyJ2b2ljZV9zb3VyY2UiOiJjdXN0b20iLCJ1c2VyX2lkIjoib0tGZ3REYjB5N1Y5YkRTb3pSVFFwZGoxdzFQMiIsImZpbGVuYW1lIjoiNjg1NTVkMDYtNWU0ZS00MzFmLWIwMDAtMDEzN2M3OGYxYTIxLm1wMyIsInRpbWVzdGFtcCI6MTc5NzIyMDgwMDAwMDAwMH0%3D" },
  { id: "akOBlaKhFd59YlK6xz9u", name: "Lucía · cálida y conversacional", search: "Lucia Warm Conversational", gender: "female", age: "young", preview: GCS + "workspace/4e60535e4ab34b0e8bf3eebf4522a8ba/voices/akOBlaKhFd59YlK6xz9u/38145d09-88c6-40a8-8269-df1afb27ad3e.mp3" },
  { id: "ewn5JTa3lNPY8QVuZJi6", name: "Ana Sofía · conversacional, acento neutro", search: "Ana Sofía", gender: "female", age: "young", preview: "https://api.us.elevenlabs.io/v1/voices/ewn5JTa3lNPY8QVuZJi6/previews/audio?payload=eyJ2b2ljZV9zb3VyY2UiOiJjdXN0b20iLCJ3b3Jrc3BhY2VfaWQiOiI2OWY3NDgwMDVhZjQ0YjhlODYyMGMwZmIxN2ViYWVkMCIsImZpbGVuYW1lIjoiNWZkMzJlN2YtOWM5YS00NGIyLTg2M2UtMDdmMWEzOWFkM2Y3Lm1wMyIsInRpbWVzdGFtcCI6MTc5NzIyMDgwMDAwMDAwMH0%3D" },
  { id: "9Godp7dNohUvXk6qp0gS", name: "Regina · dulce y amigable", search: "Regina Contact Center", gender: "female", age: "young", preview: GCS + "workspace/3ec0f756a64949d7971677b1e7afc31e/voices/9Godp7dNohUvXk6qp0gS/Hf7tJYFXFnoObQhDBgPM.mp3" },
  { id: "13VFWfJ7e20fmvmaqXWl", name: "Marisol · norteña, buena onda", search: "Marisol conversacional", gender: "female", age: "young", preview: GCS + "workspace/40531eea5cf14e1a934868a535923382/voices/13VFWfJ7e20fmvmaqXWl/NDjPeanxwkfaWG6U9itW.mp3" },
  { id: "pmruOMcxgUotq2bYO5Ne", name: "Pamela · CDMX, segura y profesional", search: "Pamela", gender: "female", age: "middle_aged", preview: GCS + "workspace/1b0623e421434cb88b7488c00bc87bae/voices/pmruOMcxgUotq2bYO5Ne/c70de095-61fd-4338-a156-6785bb08b83e.mp3" },
  { id: "cAvMBIZ0VNTU8XdsUpEq", name: "Susana Elizabeth · expresiva y cálida", search: "Susana Elizabeth", gender: "female", age: "young", preview: GCS + "user/6nRUOaNjXJcTfvSm8lqdGjYo6a63/voices/cAvMBIZ0VNTU8XdsUpEq/377f014e-864f-450f-b818-493982346cef.mp3" },
  { id: "EsHsbdAoFNIyDFJ5UnZx", name: "Cristina · cálida y confiable", search: "Cristina Warm Mexican", gender: "female", age: "middle_aged", preview: GCS + "workspace/6d5107c3ded5476a83b042722b09bb83/voices/EsHsbdAoFNIyDFJ5UnZx/H3XKcEm9QtjV9YTefeBS.mp3" },
  { id: "SLiC4fN7sbVbYUgtVxNM", name: "Emily · recepcionista amable", search: "Emily2.0", gender: "female", age: "middle_aged", preview: GCS + "user/GsONMRgduHhScDtfRwl0CBzmSQz2/voices/SLiC4fN7sbVbYUgtVxNM/e4b58f4f-abe0-4f49-b1e0-f8fe1a58d754.mp3" },
  { id: "7uSWXMmzGnsyxZwYFfmK", name: "Alexander · hombre joven", search: "Alexander", gender: "male", age: "young", preview: GCS + "user/Rd6g4wfEkDZP5CL777gti2BfBVt1/voices/7uSWXMmzGnsyxZwYFfmK/IO1XMEVfeLJxpDZKWyew.mp3" },
];

const AGE_ES = { young: "Joven", middle_aged: "Adulta", "middle-aged": "Adulta", old: "Mayor" };
// Explorador de voces de la biblioteca de ElevenLabs (con la clave del admin).
// accent "mexican" deja solo las de acento mexicano; "" todo el español.
async function browseVoices({ accent = "mexican", gender = "", age = "", search = "", page = 0 } = {}) {
  const key = (await getSecret("elevenlabs"))?.secret;
  const local = () => MX_VOICES
    .filter((v) => (!gender || v.gender === gender) && (!age || v.age === age) && (!search || v.name.toLowerCase().includes(String(search).toLowerCase())))
    .map((v) => ({ id: v.id, name: v.name.split(" · ")[0], description: v.name.split(" · ")[1] || "", accent: "Mexicano", gender: v.gender, age: AGE_ES[v.age] || "", preview: v.preview }));
  if (!key) return { voices: page ? [] : local(), more: false, curated: true };
  const q = new URLSearchParams({ page_size: "60", language: "es", page: String(page) });
  if (gender) q.set("gender", gender);
  if (age) q.set("age", age);
  if (search) q.set("search", String(search).slice(0, 60));
  if (!search) q.set("sort", "usage_character_count_1y");
  const r = await fetch("https://api.elevenlabs.io/v1/shared-voices?" + q, { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(20000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status === 401 ? 400 : 502, "ElevenLabs: " + ((data.detail && (data.detail.message || data.detail)) || "error " + r.status));
  const mex = (v) => /mexic|es-mx/i.test([v.accent, v.locale, ...(v.verified_languages || []).map((l) => l.accent + " " + l.locale)].join(" "));
  const voices = (data.voices || []).filter((v) => accent !== "mexican" || mex(v)).map((v) => {
    const vl = (v.verified_languages || []).find((l) => l.language === "es" && (accent !== "mexican" || /mexic|es-mx/i.test(l.accent + " " + l.locale))) || {};
    return {
      id: v.voice_id, name: v.name, description: String(v.description || "").slice(0, 220),
      accent: mex(v) ? "Mexicano" : (vl.accent || v.accent || "Español"), gender: v.gender, age: AGE_ES[v.age] || "",
      use: v.use_case || "", preview: vl.preview_url || v.preview_url,
    };
  });
  return { voices, more: !!data.has_more, curated: false };
}
const AGENT_VOICE = { mode: "always", voiceId: MX_VOICES[0].id, voiceName: "Ana María", mood: "alegre", model: "eleven_v3", maxChars: 700, dailyChars: 100000 };
// Personalidad de la voz: cómo suena (ajustes de ElevenLabs) y cómo se le pide a OpenAI.
const MOODS = {
  alegre: {
    label: "Alegre, motivadora y con humor",
    v2: { stability: 0.3, similarity_boost: 0.8, style: 0.6, use_speaker_boost: true },
    openai: "Hablás como una mujer joven de México, muy feliz, entusiasta y motivadora, con una sonrisa que se nota en la voz. Cálida y cercana, como una amiga que te anima a lograr tu meta. Ritmo ágil y con energía, acento mexicano neutro. Si hay algo gracioso, se te escapa una risita natural.",
  },
  calida: {
    label: "Cálida y tranquila",
    v2: { stability: 0.45, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true },
    openai: "Hablás como una mujer joven de México, en tono casual, cálido y natural, como una asesora que manda una nota de voz por WhatsApp. Acento mexicano neutro, ritmo relajado.",
  },
  neutral: {
    label: "Profesional y serena",
    v2: { stability: 0.6, similarity_boost: 0.8, style: 0.1, use_speaker_boost: true },
    openai: "Hablás como una mujer de México, profesional, clara y amable. Acento mexicano neutro, ritmo pausado.",
  },
};
// Etiquetas de emoción que entiende eleven_v3 ([happy], [laughs]…). Los otros motores no: se quitan.
const TAG_RE = /\[(?:[a-z][a-z ]{1,24})\]\s*/gi;
const stripTags = (t) => String(t || "").replace(TAG_RE, "").replace(/\s{2,}/g, " ").trim();

// Las voces de la biblioteca hay que sumarlas a la cuenta una vez; se guarda el id que queda.
async function libraryVoiceId(key, voiceId, voiceName = "") {
  const map = (await getSetting("eleven_voice_map", {})) || {};
  if (map[voiceId]) return map[voiceId];
  const mine = await fetch("https://api.elevenlabs.io/v1/voices/" + encodeURIComponent(voiceId), { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(15000) });
  if (mine.ok) return voiceId;
  const preset = MX_VOICES.find((v) => v.id === voiceId);
  const q = new URLSearchParams({ page_size: "100", language: "es", search: preset ? preset.search : String(voiceName || "").slice(0, 60) });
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
  const mood = MOODS[c.mood] || MOODS.alegre;
  const tagged = speakable(text, c.maxChars || 700, c.say);
  const plain = stripTags(tagged);
  if (!plain) return null;
  let s = plain;
  const day = new Date().toISOString().slice(0, 10);
  if (agentSpent.day !== day) agentSpent = { day, chars: 0 };
  // el tope no se edita en el panel: manda el de AGENT_VOICE aunque la config guardada traiga uno viejo más bajo
  if (agentSpent.chars + s.length > Math.max(+c.dailyChars || 0, AGENT_VOICE.dailyChars)) throw new HttpError(429, "Se llegó al límite diario de caracteres de voz.");
  const eleven = (await getSecret("elevenlabs"))?.secret;
  if (eleven) {
    // v3: el más expresivo (entiende [happy], [laughs]…); si falla, multilingual v2 con la personalidad en los ajustes.
    const say = async (voiceId, model) => {
      const v3 = model === "eleven_v3";
      return fetch("https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(voiceId) + "?output_format=" + (ogg ? "opus_48000_64" : "mp3_44100_64"), {
        method: "POST",
        headers: { "xi-api-key": eleven, "content-type": "application/json", accept: ogg ? "audio/ogg" : "audio/mpeg" },
        body: JSON.stringify({
          text: v3 ? tagged : plain, model_id: model,
          voice_settings: v3 ? { stability: c.mood === "neutral" ? 1 : 0.5, similarity_boost: 0.8 } : mood.v2,
        }),
        signal: AbortSignal.timeout(90000),
      });
    };
    let model = c.model || "eleven_v3";
    let voiceId = c.voiceId;
    let r = await say(voiceId, model);
    for (let tries = 0; !r.ok && tries < 2; tries++) {
      const err = await r.text().catch(() => "");
      if ([400, 404, 422].includes(r.status) && /voice/i.test(err) && voiceId === c.voiceId) voiceId = await libraryVoiceId(eleven, c.voiceId, c.voiceName);
      else if (model === "eleven_v3") model = "eleven_multilingual_v2";
      else throw new HttpError(502, "ElevenLabs no generó el audio (" + r.status + "): " + err.slice(0, 160));
      r = await say(voiceId, model);
    }
    if (!r.ok) throw new HttpError(502, "ElevenLabs no generó el audio (" + r.status + ").");
    s = model === "eleven_v3" ? tagged : plain;
    agentSpent.chars += s.length;
    return { buffer: Buffer.from(await r.arrayBuffer()), mime: ogg ? "audio/ogg" : "audio/mpeg", engine: "ElevenLabs" + (model === "eleven_v3" ? " v3" : "") };
  }
  const openai = (await getSecret("openai"))?.secret;
  if (openai) {
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", headers: { authorization: "Bearer " + openai, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "coral", input: plain, instructions: mood.openai, response_format: ogg ? "opus" : "mp3" }),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) throw new HttpError(502, "OpenAI no generó el audio (" + r.status + ").");
    agentSpent.chars += s.length;
    return { buffer: Buffer.from(await r.arrayBuffer()), mime: ogg ? "audio/ogg" : "audio/mpeg", engine: "OpenAI" };
  }
  return null;
}

module.exports = { canTranscribe, download, transcribe, VOICE_MODELS, VOICE_DEFAULTS, listVoices, tts, MX_VOICES, AGENT_VOICE, MOODS, speech, browseVoices, stripTags, pronounce, speakable, SAY_DEFAULT };
