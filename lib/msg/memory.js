// Memoria de la IA por conversación (colección ai_memory).
// Antes de responder, la memoria se suma al prompt; después, cada pocos mensajes la
// misma IA la reescribe con lo nuevo e importante (en segundo plano).
const { collection, filter } = require("./db");

const find = (key) => collection("ai_memory").getFirstListItem(filter("key = {:k}", { k: key })).catch(() => null);

async function getMemory(key) {
  const r = await find(key);
  return (r && r.summary) || "";
}

async function memoryBlock(key) {
  const m = await getMemory(key);
  return m ? "\n\nMEMORIA (lo que ya sabés de este contacto y de charlas anteriores; usalo sin repetirlo de memoria):\n" + m : "";
}

async function clearMemory(key) {
  const cur = await find(key);
  if (cur) await collection("ai_memory").delete(cur.id);
}

const PROMPT = `Sos la memoria de largo plazo del asistente de InnovaFit (certificaciones para entrenadores personales).
Reescribí las NOTAS con lo nuevo e importante de la conversación reciente: datos concretos de la persona (nombre, ciudad, si es entrenador, qué certificación le interesa), objeciones, preferencias, lo que se le prometió, fechas y pagos.
Reglas: viñetas cortas con "- ", máximo 18. Conservá lo anterior que siga valiendo; borrá lo que quedó viejo o se contradice. Nada de saludos ni relleno. Respondé solo con las viñetas.`;

const busy = new Set();
async function remember(key, ai, transcript, { every = 3 } = {}) {
  if (busy.has(key)) return;
  busy.add(key);
  try {
    const { ask } = require("./ai");
    const col = collection("ai_memory");
    const cur = await find(key);
    const turns = ((cur && cur.turns) || 0) + 1;
    if (cur) await col.update(cur.id, { turns });
    if (cur && turns % every !== 0) return;
    const text = transcript.map((m) => (m.role === "user" ? "PERSONA" : "ASISTENTE") + ": " + String(m.content).slice(0, 1500)).join("\n").slice(-12000);
    const out = await ask({ ...ai, use: "fondo", fallbacks: [...(ai.fallbacks || [])] }, { system: PROMPT, messages: [{ role: "user", content: "NOTAS ACTUALES:\n" + ((cur && cur.summary) || "(vacías)") + "\n\nCONVERSACIÓN RECIENTE:\n" + text }] });
    const summary = String(out || "").trim().slice(0, 6000);
    if (summary) cur ? await col.update(cur.id, { summary }) : await col.create({ key, summary, turns });
  } catch (e) {
    console.error("[ai] memoria", key + ":", e.message);
  } finally {
    busy.delete(key);
  }
}

module.exports = { getMemory, memoryBlock, clearMemory, remember };
