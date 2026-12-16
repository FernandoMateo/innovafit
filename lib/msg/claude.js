// Claude (Anthropic) como motor de la IA de Mensajes, con el SDK oficial.
// El resto del módulo habla en formato chat/completions (OpenAI); acá se traduce
// ida y vuelta: mensajes, herramientas y llamadas a herramientas.
const { Anthropic } = require("@anthropic-ai/sdk");
const { HttpError } = require("./db");

const DEFAULT_MODEL = "claude-sonnet-5-5";
const BG_MODEL = "claude-haiku-5-5"; // resúmenes y memoria: tareas simples, el más barato
// Marca que separa, en el prompt del agente, la parte fija (igual en todas las charlas) de la
// variable (hora, contacto, memoria). La parte fija queda en caché: Claude la lee al 10 % del precio.
const CACHE_SPLIT = "\n\u2063\n";

// Precios en USD por millón de tokens (entrada, salida, lectura de caché, escritura de caché).
const MODELS = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "El más barato y rápido; respuestas simples", in: 0.10, out: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Muy bueno para atender y vender, a buen precio", in: 2, out: 10, cacheRead: 0.10, cacheWrite: 2.5 },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "El más inteligente de uso diario", in: 4, out: 20, cacheRead: 0.20, cacheWrite: 5 },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", note: "El más capaz; caro para charlas", in: 8, out: 40, cacheRead: 0.20, cacheWrite: 10 },
];
// Para estimar antes de tener datos: una respuesta típica lee ~6.000 tokens y escribe ~300.
const TYPICAL = { in: 1500, cacheRead: 4500, out: 300 }; // ~6.000 leídos, 3/4 desde la caché
// Modelos que pueden contestar como respaldo (no se ofrecen en el menú).
const FALLBACK_PRICES = [
  { id: "claude-sonnet-5", in: 2, out: 10, cacheRead: 0.20, cacheWrite: 2.5 },
  { id: "claude-opus-5", in: 5, out: 25, cacheRead: 0.50, cacheWrite: 6.25 },
  { id: "claude-opus-4-8", in: 5, out: 25, cacheRead: 0.50, cacheWrite: 6.25 },
  { id: "claude-haiku-4-5", in: 1, out: 5, cacheRead: 0.10, cacheWrite: 1.25 },
];
const priceOf = (model) => [...MODELS, ...FALLBACK_PRICES].find((m) => m.id === model) || null;
const costOf = (p, u) => p ? ((u.in || 0) * p.in + (u.out || 0) * p.out + (u.cacheRead || 0) * p.cacheRead + (u.cacheWrite || 0) * p.cacheWrite) / 1e6 : 0;

/* ---------- consumo: por día, modelo y función; se guarda cada 20 s ---------- */
const store = () => require("./store");
let usage = null; // { days: { "2026-12-15": { "<modelo>|<uso>": { calls, in, out, cacheRead, cacheWrite, usd } } } }
let dirty = false;
async function loadUsage() {
  if (!usage) usage = (await store().getSetting("claude_usage", null).catch(() => null)) || { days: {} };
  return usage;
}
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
async function record(model, use, u) {
  await loadUsage();
  const day = (usage.days[today()] = usage.days[today()] || {});
  const k = model + "|" + (use || "whatsapp");
  const row = (day[k] = day[k] || { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, usd: 0 });
  row.calls++;
  for (const f of ["in", "out", "cacheRead", "cacheWrite"]) row[f] += u[f] || 0;
  row.usd = +(row.usd + costOf(priceOf(model), u)).toFixed(6);
  const keep = Object.keys(usage.days).sort().slice(-90);
  for (const d of Object.keys(usage.days)) if (!keep.includes(d)) delete usage.days[d];
  dirty = true;
}
setInterval(() => { if (dirty && usage) { dirty = false; store().setSetting("claude_usage", usage).catch(() => { dirty = true; }); } }, 20000).unref();

// Resumen para el panel: hoy, 7 días, mes, por modelo y por función, y el costo real por respuesta.
async function usageSummary() {
  await loadUsage();
  const t = today();
  const days = Object.keys(usage.days).sort();
  const sum = (filterDay) => {
    const tot = { calls: 0, in: 0, out: 0, usd: 0, raw: { in: 0, cacheRead: 0, cacheWrite: 0 } }, byModel = {}, byUse = {};
    for (const d of days.filter(filterDay)) for (const [k, r] of Object.entries(usage.days[d])) {
      const [model, use] = k.split("|");
      for (const o of [tot, (byModel[model] = byModel[model] || { calls: 0, in: 0, out: 0, usd: 0 }), (byUse[use] = byUse[use] || { calls: 0, usd: 0 })]) {
        o.calls += r.calls; o.usd += r.usd;
        if ("in" in o) { o.in += r.in + r.cacheRead + r.cacheWrite; o.out += r.out; }
      }
      tot.raw.in += r.in; tot.raw.cacheRead += r.cacheRead; tot.raw.cacheWrite += r.cacheWrite;
    }
    return { ...tot, usd: +tot.usd.toFixed(4), byModel, byUse };
  };
  const ago = (n) => new Date(Date.now() - n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Mexico_City" });
  const all = sum(() => true);
  const n = all.calls;
  const avg = n ? { in: all.raw.in / n, cacheRead: all.raw.cacheRead / n, cacheWrite: all.raw.cacheWrite / n, out: all.out / n } : TYPICAL;
  return {
    today: sum((d) => d === t), week: sum((d) => d >= ago(6)), month: sum((d) => d.slice(0, 7) === t.slice(0, 7)),
    daily: days.slice(-14).map((d) => ({ day: d, usd: +Object.values(usage.days[d]).reduce((a, r) => a + r.usd, 0).toFixed(4), calls: Object.values(usage.days[d]).reduce((a, r) => a + r.calls, 0) })),
    bgModel: ((await store().getSetting("claude_cfg", null).catch(() => null)) || {}).bgModel || BG_MODEL,
    measured: !!n, avgTokens: { in: Math.round(avg.in + (avg.cacheRead || 0) + (avg.cacheWrite || 0)), cached: Math.round(avg.cacheRead || 0), out: Math.round(avg.out) },
    models: MODELS.map((m) => ({ ...m, perReply: +costOf(m, avg).toFixed(5), per1000: +(costOf(m, avg) * 1000).toFixed(2) })),
  };
}

const clients = new Map();
function client(key) {
  if (!clients.has(key)) clients.set(key, new Anthropic({ apiKey: key, maxRetries: 1 }));
  return clients.get(key);
}

const text = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text || "").join("") : c == null ? "" : String(c);

// OpenAI → Anthropic. Los mensajes "tool" seguidos van juntos en un solo turno de usuario.
function toAnthropic(messages) {
  const system = [];
  const out = [];
  const push = (role, blocks) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === "system") { const t = text(m.content).trim(); if (t) system.push(t); continue; }
    if (m.role === "tool") { push("user", [{ type: "tool_result", tool_use_id: m.tool_call_id, content: text(m.content) || "{}" }]); continue; }
    if (m.role === "assistant") {
      if (m._raw) { push("assistant", m._raw); continue; } // respuesta de Claude tal cual (incluye su razonamiento)
      const blocks = [];
      const t = text(m.content);
      if (t.trim()) blocks.push({ type: "text", text: t });
      for (const c of m.tool_calls || []) {
        let input = {};
        try { input = JSON.parse((c.function && c.function.arguments) || "{}"); } catch {}
        blocks.push({ type: "tool_use", id: c.id, name: c.function && c.function.name, input });
      }
      if (blocks.length) push("assistant", blocks);
      continue;
    }
    const t = text(m.content);
    if (t.trim()) push("user", [{ type: "text", text: t }]);
  }
  if (!out.length || out[0].role !== "user") out.unshift({ role: "user", content: [{ type: "text", text: "(Inicio de la conversación)" }] });
  const sys = system.join("\n\n");
  const cut = sys.indexOf(CACHE_SPLIT);
  const blocks = cut > 0
    ? [{ type: "text", text: sys.slice(0, cut), cache_control: { type: "ephemeral" } }, ...(sys.slice(cut + CACHE_SPLIT.length).trim() ? [{ type: "text", text: sys.slice(cut + CACHE_SPLIT.length) }] : [])]
    : sys;
  return { system: blocks, messages: out };
}

const toolsOf = (tools) => (tools || []).map((t) => {
  const f = t.function || t;
  return { name: f.name, description: f.description || "", input_schema: f.parameters || { type: "object", properties: {} } };
});

function hint(status) {
  if (status === 401 || status === 403) return "Revisá que la clave esté completa y vigente (console.anthropic.com → API Keys).";
  if (status === 404) return "Ese modelo no existe para esta clave. Dejá el campo Modelo vacío para usar el recomendado.";
  if (status === 429) return "Se llegó al límite de uso: esperá un momento o subí el límite en console.anthropic.com.";
  if (status === 529 || status >= 500) return "Claude está con mucha demanda; probá de nuevo en un momento.";
  return "";
}

// Un turno: devuelve { content, tool_calls, _raw } como chat/completions.
// final: último paso del bucle; las herramientas van igual (la charla ya puede tener
// llamadas a ellas) pero se le pide que conteste sin usar ninguna.
async function chatTurn({ model, key, messages, tools, final, ms = 55000, use }) {
  const { system, messages: msgs } = toAnthropic(messages);
  if (use === "fondo") model = ((await store().getSetting("claude_cfg", null).catch(() => null)) || {}).bgModel || BG_MODEL;
  const defs = toolsOf(tools);
  const toolParams = defs.length ? { tools: defs, tool_choice: { type: final ? "none" : "auto" } } : {};
  let res;
  try {
    res = await client(key).beta.messages.create({
      model: model || DEFAULT_MODEL,
      max_tokens: 16000,
      ...(system ? { system } : {}),
      messages: msgs,
      ...toolParams,
      output_config: { effort: "low" }, // charlas de WhatsApp: rápido y al punto
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // si Claude declina por seguridad, responde el modelo de respaldo
    }, { timeout: ms });
  } catch (e) {
    if (e instanceof Anthropic.APIConnectionTimeoutError) throw Object.assign(new HttpError(504, "Claude tardó demasiado en responder. Probá de nuevo."), { upstream: 0 });
    if (e instanceof Anthropic.APIConnectionError) throw Object.assign(new HttpError(504, "No pudimos conectar con Claude (" + e.message + ")."), { upstream: 0 });
    if (e instanceof Anthropic.APIError) {
      const msg = (e.error && e.error.error && e.error.error.message) || e.message;
      console.error("[ai] Claude", e.status, msg);
      throw Object.assign(new HttpError(e.status >= 500 ? 502 : 400, "Claude respondió: " + String(msg).split("\n")[0].replace(/\.?\s*$/, ".") + " " + hint(e.status)), { upstream: e.status || 0 });
    }
    throw e;
  }
  const u = res.usage || {};
  record(res.model || model || DEFAULT_MODEL, use, { in: u.input_tokens, out: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens }).catch(() => {});
  if (res.stop_reason === "refusal") throw Object.assign(new HttpError(502, "Claude no quiso responder ese mensaje."), { upstream: 200 });
  const content = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const tool_calls = res.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
  return { role: "assistant", content, ...(tool_calls.length ? { tool_calls } : {}), _raw: res.content };
}

module.exports = { DEFAULT_MODEL, BG_MODEL, CACHE_SPLIT, MODELS, chatTurn, toAnthropic, usageSummary };
