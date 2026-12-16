// Claude (Anthropic) como motor de la IA de Mensajes, con el SDK oficial.
// El resto del módulo habla en formato chat/completions (OpenAI); acá se traduce
// ida y vuelta: mensajes, herramientas y llamadas a herramientas.
const { Anthropic } = require("@anthropic-ai/sdk");
const { HttpError } = require("./db");

const DEFAULT_MODEL = "claude-opus-5-5";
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
  return { system: system.join("\n\n"), messages: out };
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
async function chatTurn({ model, key, messages, tools, final, ms = 55000 }) {
  const { system, messages: msgs } = toAnthropic(messages);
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
  if (res.stop_reason === "refusal") throw Object.assign(new HttpError(502, "Claude no quiso responder ese mensaje."), { upstream: 200 });
  const content = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const tool_calls = res.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
  return { role: "assistant", content, ...(tool_calls.length ? { tool_calls } : {}), _raw: res.content };
}

module.exports = { DEFAULT_MODEL, chatTurn, toAnthropic };
