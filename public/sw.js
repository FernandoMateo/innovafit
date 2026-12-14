// Service worker del panel de InnovaFit (alcance /admin):
// recibe las notificaciones push aunque la app esté cerrada y abre la charla al tocarlas.
const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>InnovaFit</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#07070a;color:#fff;font:16px system-ui;text-align:center">
<div><p style="font-size:42px;margin:0">📡</p><p>Sin conexión.<br>Volvé a intentar cuando tengas internet.</p><button onclick="location.reload()" style="padding:10px 18px;border-radius:12px;border:0;background:#ff8a1f;font-weight:700">Reintentar</button></div>`;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Solo las páginas: si no hay red, una pantalla amable en vez del error del navegador.
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "content-type": "text/html; charset=utf-8" } })));
});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: "InnovaFit", body: e.data ? e.data.text() : "" }; }
  const title = d.title || "InnovaFit";
  const opts = {
    body: d.body || "",
    icon: "/assets/app/icon-192.png",
    badge: "/assets/app/badge-96.png",
    tag: d.tag || undefined,
    renotify: !!d.tag,
    data: { url: d.url || "/admin#/mensajes/bandeja" },
    vibrate: [120, 60, 120],
    timestamp: Date.now(),
  };
  e.waitUntil((async () => {
    await self.registration.showNotification(title, opts);
    if (typeof d.badge === "number" && self.navigator.setAppBadge) {
      try { d.badge > 0 ? await self.navigator.setAppBadge(d.badge) : await self.navigator.clearAppBadge(); } catch {}
    }
  })());
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/admin", self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).pathname.startsWith("/admin"));
    if (win) {
      await win.focus().catch(() => {});
      win.postMessage({ type: "navigate", url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
