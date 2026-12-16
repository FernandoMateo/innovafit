// Motores de IA (Claude, Gemini, ChatGPT, Grok o Groq) con la clave que carga el admin en
// Mensajes → Conexión. Las claves viven solo en el servidor.
// Cada función (agente de WhatsApp, clon, copiloto) puede usar un motor distinto y,
// con respaldo activado, si uno falla (sin cupo, sin saldo, caído o lento) prueba el siguiente.
const { HttpError } = require("./db");
const { getSecret, getSetting } = require("./store");
const claude = require("./claude");

const AI_PROVIDERS = {
  anthropic: { label: "Claude (Anthropic)", defaultModel: claude.DEFAULT_MODEL, agent: true },
  gemini: { label: "Google Gemini", defaultModel: "gemini-3.5-flash", fallbackModel: "gemini-3.5-flash-lite", agent: true },
  openai: { label: "OpenAI (ChatGPT)", defaultModel: "gpt-4.1-mini", agent: true },
  xai: { label: "xAI (Grok)", defaultModel: "el Grok más nuevo", agent: true },
  groq: { label: "Groq", defaultModel: "el mejor modelo abierto disponible", agent: true },
};

// Proveedores con la API de OpenAI (chat/completions con herramientas).
const COMPAT = {
  openai: { label: "OpenAI", url: "https://api.openai.com/v1" },
  xai: { label: "xAI", url: "https://api.x.ai/v1" },
  gemini: { label: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  groq: { label: "Groq", url: "https://api.groq.com/openai/v1" },
};

function hint(status, label, model) {
  if (status === 400 || status === 401) return "Revisá que la clave esté completa y vigente (reemplazala en Mensajes → Conexión).";
  if (status === 403) return label === "xAI" ? "La clave no tiene permiso o la cuenta no tiene crédito: revisalo en console.x.ai." : "Revisá que la clave esté completa y vigente.";
  if (status === 404) return 'El modelo "' + model + '" no existe para esta clave. Dejá el campo Modelo vacío para usar el recomendado.';
  if (status === 429) return label === "OpenAI" ? "La cuenta no tiene saldo o llegó al límite: cargá crédito en platform.openai.com → Billing."
    : label === "xAI" ? "La cuenta no tiene crédito o llegó al límite: cargalo en console.x.ai → Billing."
    : label === "Groq" ? "Se llegó al límite por minuto o por día de Groq: esperá un rato o pasá al plan pago."
    : "Se llegó al límite de uso gratuito: esperá un rato o activá la facturación en Google AI Studio.";
  return "El proveedor tuvo un problema; probá de nuevo en un momento.";
}

// fetch al proveedor: devuelve el JSON o tira un HttpError con un mensaje que se puede mostrar.
async function post(label, model, url, headers, body, ms = 55000) {
  let r;
  try {
    r = await fetch(url, { method: "POST", signal: AbortSignal.timeout(ms), headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  } catch (e) {
    // upstream: el error vino del proveedor, se puede probar con otro motor
    throw Object.assign(new HttpError(504, e.name === "TimeoutError" ? label + " tardó demasiado en responder. Probá de nuevo." : "No pudimos conectar con " + label + " (" + ((e.cause && e.cause.code) || e.message) + ")."), { upstream: 0 });
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = Array.isArray(data) ? data[0] && data[0].error : data && data.error;
    console.error("[ai]", label, r.status, (err && err.message) || data);
    throw Object.assign(new HttpError(r.status >= 500 ? 502 : 400, label + " respondió: " + String((err && err.message) || "error " + r.status).split("\n")[0].replace(/\.?\s*$/, ".") + " " + hint(r.status, label, model)), { upstream: r.status });
  }
  return data;
}

// Un turno de chat/completions. messages en formato OpenAI, con herramientas opcionales.
// final: último paso, contestar sin herramientas.
async function chatTurn({ provider, model, key, messages, tools, final, ms, use }) {
  if (provider === "anthropic") return claude.chatTurn({ model, key, messages, tools, final, ms, use });
  const c = COMPAT[provider];
  if (!c) throw new HttpError(400, "Proveedor de IA desconocido.");
  // _raw y la marca de caché son solo para Claude
  messages = messages.map(({ _raw, ...m }) => (m.role === "system" && typeof m.content === "string" ? { ...m, content: m.content.split(claude.CACHE_SPLIT).join("\n") } : m));
  const data = await post(c.label, model, c.url + "/chat/completions", { authorization: "Bearer " + key }, {
    model, messages, ...(tools && tools.length && !final ? { tools, tool_choice: "auto" } : {}),
    ...(provider === "gemini" && /^gemini-3/.test(model) ? { reasoning_effort: "low" } : {}),
  }, ms);
  const m = data && data.choices && data.choices[0] && data.choices[0].message;
  if (!m) throw new HttpError(502, c.label + " no devolvió respuesta. Probá de nuevo.");
  return m;
}

async function callAI({ provider, model, key, system, messages, use }) {
  if (system && provider !== "anthropic") system = system.split(claude.CACHE_SPLIT).join("\n");
  if (provider === "gemini") {
    const ask = (m, ms) => post("Gemini", m, "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(m) + ":generateContent", { "x-goog-api-key": key }, {
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents: messages.map((x) => ({ role: x.role === "assistant" ? "model" : "user", parts: [{ text: x.content }] })),
      generationConfig: { temperature: 0.4, maxOutputTokens: 8192, ...(/^gemini-3/.test(m) ? { thinkingConfig: { thinkingLevel: "low" } } : {}) },
    }, ms);
    const fallback = AI_PROVIDERS.gemini.fallbackModel;
    const data = model === fallback ? await ask(model) : await ask(model, 32000).catch((e) => {
      if (![502, 504].includes(e.status) && !/high demand|overloaded|exhausted/i.test(e.message)) throw e;
      return ask(fallback, 22000);
    });
    const c = data && data.candidates && data.candidates[0];
    const text = c && c.content && (c.content.parts || []).filter((p) => !p.thought).map((p) => p.text).join("");
    if (text) return text;
    throw new HttpError(502, data && data.promptFeedback && data.promptFeedback.blockReason ? "Gemini bloqueó la pregunta (" + data.promptFeedback.blockReason + ")." : "Gemini no devolvió texto. Probá de nuevo.");
  }
  const msg = await chatTurn({ provider, model, key, use, messages: [...(system ? [{ role: "system", content: system }] : []), ...messages] });
  return msg.content || "";
}

// El Grok más nuevo que habilita la clave (se recuerda por clave).
const xaiModels = new Map();
async function latestGrok(key) {
  if (xaiModels.has(key.slice(-6))) return xaiModels.get(key.slice(-6));
  let list = [];
  try {
    const r = await fetch(COMPAT.xai.url + "/models", { headers: { authorization: "Bearer " + key }, signal: AbortSignal.timeout(10000) });
    if (r.ok) list = (await r.json()).data || [];
  } catch {}
  const chat = list.filter((m) => /^grok-/.test(m.id) && !/image|imagine|vision|video|voice|tts|embed|heavy/.test(m.id));
  const week = (m) => Math.floor((m.created || 0) / (7 * 86400));
  chat.sort((a, b) => (week(b) - week(a)) || (/fast/.test(b.id) - /fast/.test(a.id)) || a.id.length - b.id.length);
  const pick = (chat[0] && chat[0].id) || "grok-4";
  if (chat.length) xaiModels.set(key.slice(-6), pick);
  return pick;
}

const GROQ_PREFERRED = ["openai/gpt-oss-120b", "moonshotai/kimi-k2-instruct-0905", "moonshotai/kimi-k2-instruct", "llama-3.3-70b-versatile", "meta-llama/llama-4-maverick-17b-128e-instruct", "openai/gpt-oss-20b"];
const groqModels = new Map();
async function bestGroq(key) {
  if (groqModels.has(key.slice(-6))) return groqModels.get(key.slice(-6));
  let ids = [];
  try {
    const r = await fetch(COMPAT.groq.url + "/models", { headers: { authorization: "Bearer " + key }, signal: AbortSignal.timeout(10000) });
    if (r.ok) ids = ((await r.json()).data || []).filter((m) => m.active !== false).map((m) => m.id);
  } catch {}
  const pick = GROQ_PREFERRED.find((id) => ids.includes(id)) || ids.find((id) => !/whisper|guard|tts|playai|orpheus|compound/i.test(id)) || "llama-3.3-70b-versatile";
  if (ids.length) groqModels.set(key.slice(-6), pick);
  return pick;
}

async function modelFor(provider, s) {
  if (s && s.label) return s.label;
  if (provider === "xai") return latestGrok(s.secret);
  if (provider === "groq") return bestGroq(s.secret);
  return AI_PROVIDERS[provider].defaultModel;
}

// Qué motor usa cada función. ai_routing = { whatsapp, clone, copilot: proveedor o null, fallback }.
const AI_USES = { whatsapp: "Agente de WhatsApp", copilot: "Copiloto de la bandeja", clone: "Mi clon (Telegram y WhatsApp)" };
const ORDER = ["anthropic", "gemini", "groq", "openai", "xai"];

async function aiRouting() {
  return { whatsapp: null, copilot: null, clone: null, primary: null, fallback: true, ...((await getSetting("ai_routing", null)) || {}) };
}

async function aiChain(use = "whatsapp") {
  const routing = await aiRouting();
  const wanted = [routing[use], routing.primary, ...ORDER].filter((p, i, a) => p && AI_PROVIDERS[p] && a.indexOf(p) === i);
  const chain = [];
  for (const provider of wanted) {
    const s = await getSecret(provider);
    if (s && s.secret) chain.push({ provider, key: s.secret, model: await modelFor(provider, s), agent: !!AI_PROVIDERS[provider].agent });
    if (chain.length && !routing.fallback) break;
  }
  if (!chain.length) throw new HttpError(409, "Todavía no hay una IA configurada. Cargá una clave (Claude, Gemini, ChatGPT, Grok o Groq) en Mensajes → Conexión.");
  return chain;
}

async function activeAI(use = "whatsapp") {
  const [first, ...rest] = await aiChain(use);
  return { ...first, fallbacks: rest, use };
}

const NAME = { anthropic: "Claude", gemini: "Gemini", xai: "Grok", openai: "ChatGPT", groq: "Groq" };

// Prueba con el motor y, si el proveedor falla, con los de respaldo.
async function withFallback(ai, fn) {
  let lastErr;
  for (const cand of [ai, ...(ai.fallbacks || [])]) {
    try {
      const out = await fn(cand);
      if (cand !== ai) {
        ai.switched = { from: (ai.switched && ai.switched.from) || ai.provider, to: cand.provider, reason: lastErr && lastErr.message };
        const rest = (ai.fallbacks || []).filter((x) => x !== cand);
        Object.assign(ai, cand, { fallbacks: rest });
      }
      return out;
    } catch (e) {
      if (e.upstream === undefined) throw e; // error nuestro: otro motor no lo arregla
      console.error("[ai]", cand.provider, "falló;", (ai.fallbacks || []).length ? "pruebo el siguiente" : "sin respaldo");
      lastErr = e;
    }
  }
  throw lastErr;
}

const ask = (ai, { system, messages }) => withFallback(ai, (c) => callAI({ provider: c.provider, model: c.model, key: c.key, system, messages, use: ai.use }));
const turn = (ai, { messages, tools, final, ms }) => withFallback(ai, (c) => chatTurn({ provider: c.provider, model: c.model, key: c.key, messages, tools, final, ms, use: ai.use }));
const switchNotice = (ai) => ai.switched ? (NAME[ai.switched.from] || ai.switched.from) + " no respondió: contestó " + (NAME[ai.switched.to] || ai.switched.to) + "." : null;

// Prueba una clave con un pedido mínimo.
async function testKey(provider, key, model) {
  const m = model || (provider === "xai" ? await latestGrok(key) : provider === "groq" ? await bestGroq(key) : AI_PROVIDERS[provider].defaultModel);
  const out = await callAI({ provider, model: m, key, use: "prueba", messages: [{ role: "user", content: "Respondé solo: ok" }] });
  return { model: m, sample: String(out).slice(0, 40) };
}

module.exports = { claude, AI_PROVIDERS, AI_USES, NAME, callAI, chatTurn, modelFor, aiRouting, aiChain, activeAI, ask, turn, switchNotice, testKey };
