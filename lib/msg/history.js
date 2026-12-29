// Lectura de todo el histórico (Mensajes → Métricas): recorre cada charla de la bandeja y trae de
// Zernio los mensajes que falten, desde el primero. Solo completa datos: no crea charlas (las que se
// borraron siguen borradas), no toca no leídos ni estados, no avisa a nadie y no hace responder a la IA.
const { collection, filter, iso, sleep } = require("./db");
const { getSetting, setSetting } = require("./store");
const { listMessages } = require("./zernio");
const wa = require("./whatsapp");

const KEY = "wa_history";
const PAGES = 50;
const RECENT = 15 * 60e3; // lo recién llegado lo guarda el webhook: si se guardara acá, la IA no lo contestaría
const state = { running: false, done: 0, total: 0, added: 0, failed: 0, error: "" };
const gap = () => sleep(+process.env.ZERNIO_GAP_MS || 1100); // el plan gratis de Zernio deja 60 pedidos por minuto

async function page(conv, account, cursor) {
  for (let i = 0; ; i++) {
    try { return await listMessages(conv.zid, account, { limit: 100, cursor, sortOrder: "desc" }); }
    catch (e) { if (i >= 3 || ![429, 502, 504].includes(e.status)) throw e; await sleep(e.status === 429 ? 60e3 : 5e3); }
  }
}

async function readConv(conv, account) {
  const col = collection("wa_messages");
  const local = await col.getFullList({ filter: filter("conversation = {:c} && zid != ''", { c: conv.id }), sort: "id", fields: "id,zid,via,author" });
  const known = new Map(local.map((m) => [m.zid, m]));
  let cursor, added = 0;
  for (let p = 0; p < PAGES; p++) {
    const r = await page(conv, account, cursor);
    for (const raw of r.messages || []) {
      const m = wa.fromApi(raw), t = new Date(m.at).getTime();
      if (!m.zid || !(t > 0) || Date.now() - t < RECENT) continue;
      const cur = known.get(m.zid);
      if (cur) {
        // lo mandó este sistema y había quedado como escrito por una persona
        if (m.via === "inbox" && !cur.author && cur.via === "zernio") await col.update(cur.id, { via: "inbox" });
        continue;
      }
      known.set(m.zid, m);
      await col.create({ conversation: conv.id, zid: m.zid, dir: m.dir, text: String(m.text || "").slice(0, 8000), attachments: m.attachments, at: iso(t), status: m.status || (m.dir === "in" ? "received" : "sent"), via: m.via, author: "", error: "" });
      added++;
    }
    cursor = r.pagination && r.pagination.hasMore ? r.pagination.nextCursor : null;
    await gap();
    if (!cursor) break;
  }
  return added;
}

async function run() {
  const saved = (await getSetting(KEY, null)) || {};
  // si el servidor se reinició a mitad de camino, sigue donde quedó
  const resume = saved.finishedAt ? {} : saved;
  const all = (await collection("wa_conversations").getFullList({ sort: "id", fields: "id,zid,account,platform" })).filter((c) => c.zid);
  const [w, g] = await Promise.all([wa.waAccount(), wa.igAccount()]);
  const list = all.filter((c) => !resume.lastId || c.id > resume.lastId);
  Object.assign(state, { total: all.length, done: all.length - list.length, added: resume.added || 0, failed: resume.failed || 0 });
  const save = (x) => setSetting(KEY, { lastId: x.lastId, added: state.added, failed: state.failed, total: all.length, ...(x.end ? { finishedAt: new Date().toISOString() } : {}) });
  let row = 0;
  for (const c of list) {
    try { state.added += await readConv(c, c.account || ((c.platform === "instagram" ? g : w) || {}).id); row = 0; }
    catch (e) {
      if ([400, 401, 409].includes(e.status) && ++row >= 5) throw e; // clave o cuenta mal: no tiene sentido seguir
      state.failed++;
      console.error("[histórico]", c.id, e.message);
      await gap();
    }
    state.done++;
    if (state.done % 10 === 0) await save({ lastId: c.id });
  }
  await save({ end: true });
}

let current = null;
function start() {
  if (!current) {
    Object.assign(state, { running: true, done: 0, total: 0, added: 0, failed: 0, error: "" });
    current = run()
      .then(() => console.log("[histórico] listo:", state.done, "charlas,", state.added, "mensajes nuevos,", state.failed, "con error"))
      .catch((e) => { state.error = String(e.message).slice(0, 400); console.error("[histórico]", e.message); })
      .finally(() => { state.running = false; current = null; require("./metrics").clear(); });
  }
  return current;
}
const status = async () => ({ ...state, last: await getSetting(KEY, null) });
// Una sola vez, sola. Después, con el botón del panel.
async function firstTime() {
  const saved = await getSetting(KEY, null);
  if ((saved && saved.finishedAt) || !(await wa.waAccount() || await wa.igAccount())) return;
  await start();
}

module.exports = { start, status, firstTime };
