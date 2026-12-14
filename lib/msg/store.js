// Ajustes y claves del módulo Mensajes, guardados en PocketBase.
// - msg_settings: valores en JSON (reglas del agente, configuración del clon…).
// - msg_secrets: claves (Zernio, IA, Telegram, ElevenLabs). Sin reglas de acceso:
//   solo el servidor las lee; el navegador nunca recibe una clave completa.
const { collection, filter } = require("./db");

const cache = new Map(); // key → {at, value}: menos idas a la base en cada mensaje
const TTL = 5000;

async function getSetting(key, fallback = null) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value ?? fallback;
  try {
    const r = await collection("msg_settings").getFirstListItem(filter("key = {:k}", { k: key }));
    cache.set(key, { at: Date.now(), value: r.value });
    return r.value ?? fallback;
  } catch {
    cache.set(key, { at: Date.now(), value: null });
    return fallback;
  }
}

async function setSetting(key, value) {
  cache.delete(key);
  const col = collection("msg_settings");
  try {
    const r = await col.getFirstListItem(filter("key = {:k}", { k: key }));
    return await col.update(r.id, { value });
  } catch (e) {
    if (e.status && e.status !== 404) throw e;
    return col.create({ key, value });
  } finally {
    cache.delete(key);
  }
}

async function getSecret(provider) {
  try {
    return await collection("msg_secrets").getFirstListItem(filter("provider = {:p}", { p: provider }));
  } catch {
    return null;
  }
}

async function setSecret(provider, { secret, label }) {
  const cur = await getSecret(provider);
  const data = { provider, ...(secret ? { secret, last4: secret.slice(-4) } : {}), ...(label !== undefined ? { label } : {}) };
  return cur ? collection("msg_secrets").update(cur.id, data) : collection("msg_secrets").create(data);
}

async function deleteSecret(provider) {
  const cur = await getSecret(provider);
  if (cur) await collection("msg_secrets").delete(cur.id);
}

// Lista sin las claves: proveedor, modelo elegido y últimos 4 caracteres.
async function listSecrets() {
  const all = await collection("msg_secrets").getFullList({ fields: "provider,label,last4,updated" });
  return all.filter((s) => !["telegram_bot", "zernio_webhook"].includes(s.provider));
}

module.exports = { getSetting, setSetting, getSecret, setSecret, deleteSecret, listSecrets };
