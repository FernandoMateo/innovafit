/* Panel de InnovaFit como app: instalarla en el celular/iPad/computadora y recibir notificaciones push
   (mensajes, seguimientos, tareas…) aunque esté cerrada. */
(() => {
  const {pb, esc} = UI;
  const ua = navigator.userAgent;
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const deviceName = () => {
    const b = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Safari/.test(ua) ? "Safari" : "Navegador";
    const d = /iPad/.test(ua) || (isIOS && !/iPhone|iPod/.test(ua)) ? "iPad" : /iPhone|iPod/.test(ua) ? "iPhone" : isAndroid ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Computadora";
    return d + " · " + b + (standalone() ? " (app)" : "");
  };
  const S = {reg: null, installEvt: null, sub: null};

  async function api(method, path, body){
    const r = await fetch("/api/msg" + path, {method, headers: {"content-type": "application/json", Authorization: pb.authStore.token || ""}, body: body ? JSON.stringify(body) : undefined});
    const d = await r.json().catch(() => ({}));
    if(!r.ok) throw new Error(d.message || "Error " + r.status);
    return d;
  }
  const b64 = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from([...raw].map((c) => c.charCodeAt(0))); };

  /* ---------- arranque ---------- */
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); S.installEvt = e; paintChip(); });
  window.addEventListener("appinstalled", () => { S.installEvt = null; AdminKit?.ok("¡App instalada!", "Ya la tenés en tu pantalla de inicio."); paintChip(); });
  if("serviceWorker" in navigator){
    navigator.serviceWorker.register("/sw.js", {scope: "/admin"}).then(async (reg) => {
      S.reg = reg;
      S.sub = await reg.pushManager?.getSubscription().catch(() => null);
      paintChip();
      // si ya estaba activado, renovamos la suscripción en el servidor (por si cambió de usuario o se perdió)
      if(S.sub && Notification.permission === "granted" && pb.authStore.isValid) api("POST", "/push/subscribe", {subscription: S.sub.toJSON(), device: deviceName()}).catch(() => {});
    }).catch((e) => console.warn("SW", e));
    navigator.serviceWorker.addEventListener("message", (e) => {
      if(e.data && e.data.type === "navigate" && e.data.url){ const u = new URL(e.data.url); if(u.pathname === location.pathname) location.hash = u.hash; else location.href = u.href; }
    });
  }
  document.addEventListener("visibilitychange", () => { if(document.visibilityState === "visible" && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {}); });

  // Botón en el menú: muestra un punto si falta activar los avisos en este dispositivo.
  function paintChip(){
    const a = document.getElementById("appLink"); if(!a) return;
    const pending = !S.sub || (canPush() && Notification.permission !== "granted");
    a.querySelector("i")?.toggleAttribute("hidden", !pending);
  }

  /* ---------- ventana "App y avisos" ---------- */
  async function open(){
    const {openModal, ok, fail} = AdminKit;
    let info = {kinds: {}, defaults: {}, devices: []};
    try{ info = await api("GET", "/push"); }catch(err){ return fail(err.message); }
    const mine = S.sub && info.devices.find((d) => S.sub.endpoint.endsWith(d.end));
    const prefs = {...info.defaults, ...((mine && mine.prefs) || {})};
    const perm = canPush() ? Notification.permission : "unsupported";
    const installed = standalone();

    let install;
    if(installed) install = `<p class="app-ok">✅ Estás usando la app instalada.</p>`;
    else if(S.installEvt) install = `<button class="btn btn-primary" id="apInstall">📲 Instalar la app</button>`;
    else if(isIOS) install = `<ol class="app-steps"><li>Abrí esta página en <b>Safari</b>.</li><li>Tocá <b>Compartir</b> <span class="app-ic">⬆︎</span> (abajo en iPhone, arriba en iPad).</li><li>Elegí <b>Agregar a pantalla de inicio</b> y después <b>Agregar</b>.</li><li>Abrí InnovaFit desde el ícono nuevo y volvé acá para activar los avisos.</li></ol>`;
    else if(isAndroid) install = `<p class="muted">En Chrome tocá el menú <b>⋮</b> → <b>Instalar app</b> (o <b>Agregar a la pantalla principal</b>).</p>`;
    else install = `<p class="muted">En Chrome o Edge tocá el ícono de instalar <b>⊕</b> a la derecha de la barra de direcciones, o el menú → <b>Instalar InnovaFit</b>.</p>`;

    let notif;
    if(isIOS && !installed) notif = `<p class="muted">En iPhone y iPad los avisos funcionan <b>solo con la app instalada</b> (iOS 16.4 o más nuevo). Instalala con los pasos de arriba y activalos desde la app.</p>`;
    else if(perm === "unsupported") notif = `<p class="muted">Este navegador no admite notificaciones push. Probá con Chrome, Edge, Firefox o Safari actualizados.</p>`;
    else if(perm === "denied") notif = `<p class="app-warn">Las notificaciones están <b>bloqueadas</b> para este sitio. Habilitalas en los ajustes del navegador (candado 🔒 junto a la dirección → Notificaciones → Permitir) y volvé a intentar.</p>`;
    else if(!S.sub || perm !== "granted") notif = `<button class="btn btn-primary" id="apOn">🔔 Activar avisos en este dispositivo</button>`;
    else notif = `<p class="app-ok">✅ Activados en <b>${esc(deviceName())}</b>.</p>
      <div class="app-prefs" id="apPrefs">${Object.entries(info.kinds).map(([k, l]) => `<label class="mx-opt"><div><b>${esc(l)}</b></div><span class="mx-switch sm"><input type="checkbox" data-k="${k}"${prefs[k] ? " checked" : ""}><i></i></span></label>`).join("")}</div>
      <div class="app-row"><button class="btn btn-ghost btn-sm" id="apTest">Enviar una prueba</button><button class="btn btn-ghost btn-sm" id="apOff">Desactivar en este dispositivo</button></div>`;

    openModal(`<span class="eyebrow">Este dispositivo · ${esc(deviceName())}</span><h2>App y avisos</h2>
      <div class="app-sec"><h3>📲 Instalar InnovaFit</h3><p class="sub">Queda como una app: ícono en la pantalla de inicio, pantalla completa y abre directo en la bandeja.</p>${install}</div>
      <div class="app-sec"><h3>🔔 Notificaciones</h3><p class="sub">Te avisan al instante de mensajes nuevos, seguimientos, tareas y contactos listos para ser lead, aunque la app esté cerrada. Tocá el aviso y se abre la charla.</p>${notif}</div>
      ${info.devices.length ? `<p class="muted" style="font-size:12.5px;margin:12px 0 0">Recibís avisos en ${info.devices.length} dispositivo${info.devices.length > 1 ? "s" : ""}: ${info.devices.map((d) => esc(d.device || "dispositivo")).join(", ")}.</p>` : ""}
      <div class="modal-actions"><button class="btn btn-ghost" data-close>Cerrar</button></div>`, (m) => {
      m.querySelector("[data-close]").onclick = () => AdminKit.closeModal();
      const inst = m.querySelector("#apInstall");
      if(inst) inst.onclick = async () => { const e = S.installEvt; if(!e) return; e.prompt(); const r = await e.userChoice.catch(() => ({})); if(r.outcome === "accepted"){ S.installEvt = null; AdminKit.closeModal(); } };
      const on = m.querySelector("#apOn");
      if(on) on.onclick = async () => {
        on.disabled = true; on.textContent = "Activando…";
        try{
          const p = await Notification.requestPermission();
          if(p !== "granted") throw new Error(p === "denied" ? "Bloqueaste las notificaciones. Habilitalas en los ajustes del navegador." : "No diste permiso para las notificaciones.");
          const reg = S.reg || await navigator.serviceWorker.ready;
          S.sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: b64(info.publicKey)});
          await api("POST", "/push/subscribe", {subscription: S.sub.toJSON(), device: deviceName()});
          await api("POST", "/push/test", {endpoint: S.sub.endpoint}).catch(() => {});
          ok("¡Avisos activados!", "Te mandamos una notificación de prueba.");
          paintChip(); AdminKit.closeModal(); open();
        }catch(err){ fail(err.message); on.disabled = false; on.textContent = "🔔 Activar avisos en este dispositivo"; }
      };
      const pr = m.querySelector("#apPrefs");
      if(pr) pr.onchange = async (e) => {
        const k = e.target.dataset.k; if(!k) return;
        try{ await api("PATCH", "/push/prefs", {endpoint: S.sub.endpoint, prefs: {[k]: e.target.checked}}); }catch(err){ e.target.checked = !e.target.checked; fail(err.message); }
      };
      const t = m.querySelector("#apTest");
      if(t) t.onclick = async () => { t.disabled = true; try{ await api("POST", "/push/test", {endpoint: S.sub.endpoint}); ok("Prueba enviada", "Debería llegarte en unos segundos."); }catch(err){ fail(err.message); } t.disabled = false; };
      const off = m.querySelector("#apOff");
      if(off) off.onclick = async () => {
        try{ await api("POST", "/push/unsubscribe", {endpoint: S.sub.endpoint}); await S.sub.unsubscribe().catch(() => {}); S.sub = null; ok("Avisos desactivados en este dispositivo"); paintChip(); AdminKit.closeModal(); }catch(err){ fail(err.message); }
      };
    });
  }

  document.addEventListener("click", (e) => { if(e.target.closest("#appLink")){ e.preventDefault(); open(); } });
  window.AdminApp = {open, paintChip, pending: () => !S.sub || (canPush() && Notification.permission !== "granted")};
})();
