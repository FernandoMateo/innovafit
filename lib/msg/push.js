// Notificaciones push al celular, iPad o computadora (Web Push, estándar del navegador).
// Funciona con la app instalada (en iPhone/iPad es obligatorio instalarla: Compartir → Agregar a inicio)
// o con el navegador abierto en segundo plano. Las llaves VAPID se crean solas la primera vez.
const webpush = require("web-push");
const { collection, filter } = require("./db");
const { getSetting, setSetting } = require("./store");
const { PUBLIC_URL } = require("./config");

// Tipos de aviso; cada dispositivo elige cuáles recibe.
const KINDS = {
  mensaje: "Mensajes nuevos que contesta el equipo",
  mensaje_ia: "Mensajes que ya contesta el agente IA",
  asesor: "Piden un asesor / algo falló",
  lead: "Contactos listos para ser lead (🔥)",
  seguimiento: "Seguimientos agendados",
  tarea: "Tareas que vencen o te asignan",
  sistema: "Otros avisos (clon, difusiones)",
};
const DEFAULT_PREFS = { mensaje: true, mensaje_ia: false, asesor: true, lead: true, seguimiento: true, tarea: true, sistema: true };

let ready = null;
function keys() {
  if (!ready) {
    ready = (async () => {
      let k = await getSetting("vapid", null);
      if (!k || !k.publicKey || !k.privateKey) {
        k = webpush.generateVAPIDKeys();
        await setSetting("vapid", k);
      }
      webpush.setVapidDetails(/^https:\/\//.test(PUBLIC_URL || "") ? PUBLIC_URL : "https://campusinnovafit.tech", k.publicKey, k.privateKey);
      return k;
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}
const publicKey = async () => (await keys()).publicKey;

const clean = (sub) => {
  const s = sub || {};
  if (!s.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys || !s.keys.p256dh || !s.keys.auth) return null;
  return { endpoint: String(s.endpoint).slice(0, 1000), keys: { p256dh: String(s.keys.p256dh).slice(0, 300), auth: String(s.keys.auth).slice(0, 100) } };
};
const prefsOf = (p) => { const out = { ...DEFAULT_PREFS }; for (const k of Object.keys(KINDS)) if (p && typeof p[k] === "boolean") out[k] = p[k]; return out; };

async function subscribe(userId, sub, { device = "", prefs } = {}) {
  const s = clean(sub);
  if (!s) throw Object.assign(new Error("La suscripción del navegador no es válida."), { status: 400 });
  const old = await collection("push_subs").getFirstListItem(filter("endpoint = {:e}", { e: s.endpoint })).catch(() => null);
  const data = { user: userId, endpoint: s.endpoint, keys: s.keys, device: String(device || "").slice(0, 120), prefs: prefsOf(prefs || (old && old.prefs)), fails: 0 };
  return old ? collection("push_subs").update(old.id, data) : collection("push_subs").create(data);
}
async function unsubscribe(userId, endpoint) {
  const old = await collection("push_subs").getFirstListItem(filter("endpoint = {:e} && user = {:u}", { e: String(endpoint || ""), u: userId })).catch(() => null);
  if (old) await collection("push_subs").delete(old.id);
  return { ok: true };
}
async function setPrefs(userId, endpoint, prefs) {
  const old = await collection("push_subs").getFirstListItem(filter("endpoint = {:e} && user = {:u}", { e: String(endpoint || ""), u: userId }));
  return collection("push_subs").update(old.id, { prefs: prefsOf({ ...old.prefs, ...prefs }) });
}
const devices = (userId) => collection("push_subs").getFullList({ filter: filter("user = {:u}", { u: userId }), sort: "-updated", fields: "id,device,prefs,updated,endpoint" }).catch(() => []);

async function sendTo(sub, payload, urgency = "normal") {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: 24 * 3600, urgency, timeout: 15000 });
    if (sub.fails) await collection("push_subs").update(sub.id, { fails: 0 }).catch(() => {});
    return true;
  } catch (e) {
    // 404/410: el dispositivo se dio de baja (desinstaló, borró datos…): lo sacamos
    if (e.statusCode === 404 || e.statusCode === 410 || (sub.fails || 0) >= 20) await collection("push_subs").delete(sub.id).catch(() => {});
    else await collection("push_subs").update(sub.id, { "fails+": 1 }).catch(() => {});
    console.error("[push]", e.statusCode || "", String(e.body || e.message).slice(0, 160));
    return false;
  }
}

// Manda un aviso a los dispositivos de esos usuarios. url: ruta del admin ("#/mensajes/bandeja?c=…").
async function notify(userIds, { title, body, url = "#/mensajes", kind = "sistema", tag } = {}) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return 0;
  await keys();
  const subs = await collection("push_subs").getFullList({ filter: ids.map((u) => filter("user = {:u}", { u })).join(" || ") }).catch(() => []);
  let n = 0;
  for (const s of subs) {
    if (prefsOf(s.prefs)[kind] === false) continue;
    const unread = await collection("team_notifications").getList(1, 1, { filter: filter("user = {:u} && read = false", { u: s.user }), fields: "id" }).then((r) => r.totalItems).catch(() => 0);
    const ok = await sendTo(s, {
      title: String(title || "InnovaFit").slice(0, 120), body: String(body || "").slice(0, 300),
      url: "/admin" + (String(url).startsWith("#") ? url : "#/mensajes"), tag: tag || url, kind, badge: unread,
    }, ["mensaje", "asesor", "lead"].includes(kind) ? "high" : "normal");
    if (ok) n++;
  }
  return n;
}

async function test(userId, endpoint) {
  await keys();
  const s = await collection("push_subs").getFirstListItem(filter("endpoint = {:e} && user = {:u}", { e: String(endpoint || ""), u: userId }))
    .catch(() => { throw Object.assign(new Error("Este dispositivo no tiene las notificaciones activadas."), { status: 404 }); });
  const ok = await sendTo(s, { title: "¡Listo! 🎉", body: "Así te van a llegar los avisos de InnovaFit.", url: "/admin#/mensajes/bandeja", tag: "prueba", kind: "sistema" }, "high");
  if (!ok) throw Object.assign(new Error("El navegador rechazó la notificación. Desactivalas y volvé a activarlas."), { status: 502 });
  return { ok: true };
}

module.exports = { KINDS, DEFAULT_PREFS, publicKey, subscribe, unsubscribe, setPrefs, devices, notify, test };
