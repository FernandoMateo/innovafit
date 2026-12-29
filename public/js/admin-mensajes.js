// Admin → Mensajes: bandeja de WhatsApp e Instagram (por Zernio) en tiempo real, agente IA,
// flujos, avisos y difusión, Mi clon (Telegram + WhatsApp) y conexión.
// Los asesores ven solo la Bandeja; el resto es del admin. Las claves nunca llegan acá.
(function(){
  "use strict";
  const {pb, esc, errMsg} = UI;
  const K = () => window.AdminKit;
  const $ = (id) => document.getElementById(id);

  /* ---------- utilidades ---------- */
  async function call(method, path, body){
    const r = await fetch("/api/msg" + path, {
      method, headers: {"content-type": "application/json", Authorization: pb.authStore.token || ""},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if(!r.ok) throw Object.assign(new Error(data.message || "Error " + r.status), {status: r.status, data});
    return data;
  }
  const get = (p) => call("GET", p);
  const post = (p, b) => call("POST", p, b || {});
  const put = (p, b) => call("PUT", p, b || {});
  const patch = (p, b) => call("PATCH", p, b || {});
  const del = (p) => call("DELETE", p);
  const ok = (...a) => K().ok(...a);
  const fail = (e) => K().fail(e);
  const isAdmin = () => pb.authStore.record?.role === "admin";
  const toD = (v) => (v ? new Date(String(v).replace(" ", "T")) : null);
  const ini = (n) => String(n || "?").replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase() || "?";
  const hhmm = (d) => d.toLocaleTimeString("es-MX", {hour: "2-digit", minute: "2-digit"});
  function shortTime(v){
    const d = toD(v); if(!d) return "";
    const now = new Date();
    if(d.toDateString() === now.toDateString()) return hhmm(d);
    if((now - d) / 864e5 < 6) return d.toLocaleDateString("es-MX", {weekday: "short"});
    return d.toLocaleDateString("es-MX", {day: "2-digit", month: "2-digit"});
  }
  function dayLabel(d){
    const t = new Date(); const y = new Date(Date.now() - 864e5);
    if(d.toDateString() === t.toDateString()) return "Hoy";
    if(d.toDateString() === y.toDateString()) return "Ayer";
    return d.toLocaleDateString("es-MX", {weekday: "long", day: "numeric", month: "long"});
  }
  const who = (c) => c.name || (c.username ? "@" + c.username : c.phone ? "+" + c.phone : "Contacto");
  const sw = (id, on, sm) => `<label class="mx-switch${sm ? " sm" : ""}"><input type="checkbox" id="${id}"${on ? " checked" : ""}><i></i></label>`;
  const busy = async (btn, fn) => { const t = btn.textContent; btn.disabled = true; btn.textContent = "…"; try{ return await fn(); } finally{ btn.disabled = false; btn.textContent = t; } };
  const ICON = {
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20l1.3-3.9A8.5 8.5 0 1112 20.5a8.4 8.4 0 01-4.2-1.1z"/></svg>',
  };

  /* ---------- estado ---------- */
  const S = {me: null, tab: "bandeja", unsub: [], timers: [], list: [], filter: "all", q: "", cur: null, team: null, programs: null, page: 1, hasMore: false};
  function leave(){
    S.unsub.forEach((u) => { try{ u(); }catch{} });
    S.unsub = [];
    S.timers.forEach(clearInterval);
    S.timers = [];
    S.cur = null;
    for(const k of Object.keys(TS)) if(TS[k].rec){ TS[k].rec.cancel(); TS[k].rec = null; }
    if(S.chatRec){ S.chatRec.cancel(); S.chatRec = null; }
    if(S.agRec){ S.agRec.cancel(); S.agRec = null; }
    if(S.qzRec){ S.qzRec.cancel(); S.qzRec = null; }
    stopVoice();
  }

  const TABS = [["bandeja", "Bandeja"], ["pipeline", "Pipeline"], ["agente", "Agente IA"], ["metricas", "Métricas"], ["flujos", "Flujos"], ["avisos", "Avisos"], ["clon", "Mi clon"], ["conexion", "Conexión"]];

  async function render(id){
    leave();
    const [tab, query] = String(id || "bandeja").split("?");
    S.tab = TABS.some((t) => t[0] === tab) ? tab : "bandeja";
    if(!isAdmin() && !["bandeja", "pipeline"].includes(S.tab)) S.tab = "bandeja";
    const params = new URLSearchParams(query || "");
    const {view} = K();
    S.me = await get("/me");
    view.innerHTML = `
      <div class="head"><div><span class="eyebrow">${S.tab === "pipeline" ? "Leads creados desde las charlas y la landing" : "WhatsApp e Instagram"}</span><h1>${S.tab === "pipeline" ? "Pipeline" : "Mensajes"}</h1></div>
        <div class="actions">${"Notification" in window && Notification.permission !== "granted" ? `<button class="btn btn-ghost btn-sm" onclick="AdminApp.open()">🔔 Activar avisos</button>` : ""}<span class="mx-live" id="mxLive"><i></i><span>Conectando…</span></span></div></div>
      <nav class="mx-tabs">${TABS.filter((t) => isAdmin() || ["bandeja", "pipeline"].includes(t[0])).map(([k, l]) => `<a href="#/mensajes/${k}" class="${k === S.tab ? "on" : ""}">${l}</a>`).join("")}</nav>
      <div id="mxBody"></div>`;
    const body = $("mxBody");
    if(S.tab === "bandeja") await renderInbox(body, params.get("c"));
    else if(S.tab === "pipeline") await renderPipeline(body, params.get("l"));
    else if(S.tab === "agente") await renderAgent(body);
    else if(S.tab === "metricas") await AdminMetricas.render(body, {get, post, put, every: (fn, t) => S.timers.push(setInterval(fn, t))});
    else if(S.tab === "flujos") await renderFlows(body);
    else if(S.tab === "avisos") await renderReach(body);
    else if(S.tab === "clon") await renderClone(body);
    else if(S.tab === "conexion") await renderConnect(body);
    setLive(S.tab === "bandeja" ? null : !!(S.me.whatsapp || S.me.instagram));
  }
  function setLive(on, label){
    const el = $("mxLive"); if(!el) return;
    if(on === null) return;
    el.classList.toggle("on", !!on);
    el.querySelector("span").textContent = label || (on ? "Conectado" : "Sin conectar");
  }

  /* =====================================================
     BANDEJA
     ===================================================== */
  const FILTERS = [["all", "Abiertas"], ["unread", "Sin leer"], ["handoff", "Piden asesor"], ["mine", "Mías"], ["hot", "🔥 Calientes"], ["nolead", "Sin lead"], ["ai", "Con IA"], ["sale", "💳 Ventas sin concluir"], ["sold", "✅ Ventas cerradas"], ["ig", "Instagram"], ["done", "Resueltas"]];
  function listFilter(){
    const f = {
      all: "status = 'open'", unread: "unread > 0", handoff: "handoff = true && status = 'open'",
      mine: pb.filter("assignee = {:u}", {u: pb.authStore.record.id}), hot: "level = 'caliente'", nolead: "lead = '' && status = 'open'", ai: "ai_mode = 'on'", sale: "tags ~ 'venta sin concluir'", sold: "tags ~ 'venta cerrada'", ig: "platform = 'instagram'", done: "status = 'done'",
    }[S.filter] || "";
    const q = S.q.trim();
    const qf = q ? pb.filter("(name ~ {:q} || phone ~ {:q} || username ~ {:q} || last_text ~ {:q})", {q}) : "";
    return [f, qf].filter(Boolean).join(" && ");
  }

  async function renderInbox(body, openId){
    const anyConv = await pb.collection("wa_conversations").getList(1, 1, {fields: "id"}).catch(() => ({totalItems: 0}));
    if(!anyConv.totalItems && !(S.me.whatsapp || S.me.instagram)){
      body.innerHTML = `<div class="card mx-setup"><span class="eyebrow">Primer paso</span><h2>Conectá el WhatsApp de InnovaFit</h2>
        <p>La bandeja recibe los mensajes de WhatsApp e Instagram en tiempo real a través de Zernio. Cuando esté conectada, acá vas a ver cada charla, responder y dejar que el agente IA atienda.</p>
        ${isAdmin() ? `<a class="btn btn-primary" href="#/mensajes/conexion">Ir a Conexión</a>` : `<p class="muted">Pedile al administrador que conecte la cuenta en Mensajes → Conexión.</p>`}</div>`;
      setLive(false);
      return;
    }
    [S.team, S.programs] = await Promise.all([S.team || get("/team").catch(() => []), S.programs || get("/programs").catch(() => [])]);
    body.innerHTML = `
      <div class="mx-inbox" id="mxInbox">
        <section class="mx-list">
          <div class="mx-list-h">
            <input class="input" id="mxQ" type="search" placeholder="Buscar nombre, número o mensaje…" value="${esc(S.q)}">
            <div class="mx-filters" id="mxFilters">${FILTERS.map(([k, l]) => `<button data-f="${k}" class="${k === S.filter ? "on" : ""}">${l}</button>`).join("")}</div>
          </div>
          <div class="mx-convs" id="mxConvs"><div class="mx-empty"><div class="spinner" style="margin:0 auto"></div></div></div>
        </section>
        <section class="mx-thread" id="mxThread"><div class="mx-thread-empty"><div>${ICON.chat}<p>Elegí una conversación para verla.</p></div></div></section>
        <aside class="mx-side" id="mxSide" hidden></aside>
      </div>`;
    $("mxInbox").classList.add("no-side");
    let t;
    $("mxQ").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value; loadList(); }, 300); };
    $("mxFilters").onclick = (e) => {
      const b = e.target.closest("button[data-f]"); if(!b) return;
      S.filter = b.dataset.f;
      $("mxFilters").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      loadList();
    };
    $("mxConvs").onclick = (e) => {
      const c = e.target.closest("[data-c]");
      if(c) openConv(c.dataset.c);
      if(e.target.closest("#mxMore")){ S.page++; loadList(true); }
    };
    await loadList();
    // tiempo real
    try{
      let reload;
      const u1 = await pb.collection("wa_conversations").subscribe("*", (ev) => {
        clearTimeout(reload); reload = setTimeout(() => loadList(false, true), 350);
        if(S.cur && ev.record.id === S.cur.id){ S.cur = ev.record; if(ev.action === "delete") closeThread(); else { paintHead(); paintSide(); } }
      });
      const u2 = await pb.collection("wa_messages").subscribe("*", (ev) => {
        if(!S.cur || ev.record.conversation !== S.cur.id) return;
        upsertBubble(ev.record);
        if(ev.action === "create" && ev.record.dir === "in") post("/conversations/" + S.cur.id + "/read").catch(() => {});
      });
      S.unsub.push(u1, u2);
      setLive(true, "En vivo");
    }catch{ setLive(false, "Sin tiempo real"); }
    if(openId) openConv(openId);
  }

  async function loadList(more, quiet){
    if(!more) S.page = 1;
    const box = $("mxConvs"); if(!box) return;
    try{
      const r = await pb.collection("wa_conversations").getList(S.page, 50, {sort: "-last_at", filter: listFilter(), expand: "assignee"});
      S.list = more ? [...S.list, ...r.items] : r.items;
      S.hasMore = r.page < r.totalPages;
    }catch(err){ if(!quiet) box.innerHTML = `<div class="mx-empty">${esc(errMsg(err))}</div>`; return; }
    box.innerHTML = S.list.length ? S.list.map(convItem).join("") + (S.hasMore ? `<button class="mx-more" id="mxMore">Ver más</button>` : "")
      : `<div class="mx-empty">${S.q ? "Nada coincide con la búsqueda." : S.filter === "all" ? "No hay conversaciones abiertas. 🎉" : "No hay conversaciones acá."}</div>`;
  }
  function convItem(c){
    const ig = c.platform === "instagram";
    const pic = c.picture ? ` style="background-image:url('${esc(c.picture)}');color:transparent"` : "";
    return `<div class="mx-conv${c.unread ? " unread" : ""}${S.cur && S.cur.id === c.id ? " on" : ""}" data-c="${c.id}">
      <div class="avatar"${pic}>${esc(ini(who(c)))}<span class="pf ${ig ? "ig" : "wa"}">${ig ? "◎" : "✆"}</span></div>
      <b>${esc(who(c))}</b><time>${shortTime(c.last_at)}</time>
      <p>${c.last_dir === "out" ? "↪ " : ""}${esc(c.last_text || "")}</p>
      <span class="flags">${c.lead ? '<span class="mx-flag lead">lead</span>' : c.level === "caliente" ? '<span class="mx-flag hot">🔥</span>' : ""}${c.handoff ? '<span class="mx-flag hand">asesor</span>' : c.ai_mode === "on" ? '<span class="mx-flag ai">IA</span>' : ""}${c.unread ? `<span class="n">${c.unread > 99 ? "99+" : c.unread}</span>` : ""}</span>
    </div>`;
  }

  // Eliminar por completo: la charla (mensajes, tareas, memoria de la IA) y su lead.
  async function purge(kind, id, name, hasLead){
    const what = kind === "conv" ? (hasLead ? "la conversación y el lead" : "la conversación") : "el lead y sus conversaciones";
    if(!(await K().confirmBox("Eliminar " + (name || "contacto"), "Se borra " + what + " con todo: mensajes, notas, tareas, ficha y lo que la IA recordaba. No se puede deshacer. En WhatsApp el chat sigue existiendo: si vuelve a escribir, entra como contacto nuevo.", "Eliminar todo"))) return false;
    const url = (kind === "conv" ? "/conversations/" : "/leads/") + id + "/all";
    try{ await del(url); }
    catch(err){
      if(err.status !== 409) return fail(err), false;
      if(!(await K().confirmBox("Tiene un pago registrado", err.message.replace(" Confirmá de nuevo para borrarlo igual.", "") + " ¿Borrarlo igual?", "Borrar igual"))) return false;
      try{ await del(url + "?force=1"); }catch(e2){ return fail(e2), false; }
    }
    ok("Eliminado", (name || "El contacto") + " se borró por completo.");
    return true;
  }

  function closeThread(){
    S.cur = null;
    $("mxInbox")?.classList.remove("has-conv", "side-open");
    $("mxInbox")?.classList.add("no-side");
    $("mxSide").hidden = true;
    $("mxThread").innerHTML = `<div class="mx-thread-empty"><div>${ICON.chat}<p>Elegí una conversación para verla.</p></div></div>`;
    history.replaceState(null, "", "#/mensajes/bandeja");
  }

  async function openConv(id){
    let c;
    try{ c = await pb.collection("wa_conversations").getOne(id); }catch(err){ return fail(err); }
    S.cur = c;
    history.replaceState(null, "", "#/mensajes/bandeja?c=" + id);
    document.querySelectorAll(".mx-conv").forEach((x) => x.classList.toggle("on", x.dataset.c === id));
    const inbox = $("mxInbox");
    inbox.classList.add("has-conv");
    inbox.classList.remove("no-side");
    $("mxSide").hidden = false;
    $("mxThread").innerHTML = `
      <div class="mx-th-h" id="mxHead"></div>
      <div class="mx-msgs" id="mxMsgs"><div class="mx-empty"><div class="spinner" style="margin:0 auto"></div></div></div>
      <div id="mxWin"></div>
      <div class="mx-compose">
        <textarea class="input" id="mxText" rows="1" placeholder="Escribí un mensaje… (Enter envía, Shift+Enter nueva línea)"></textarea>
        <div class="row"><span class="muted" id="mxHint"></span>
          <button class="btn btn-ghost btn-sm" id="mxSuggest" title="La IA propone una respuesta (no la manda)">✨ Sugerir</button>
          <button class="btn btn-primary btn-sm" id="mxSend">Enviar</button></div>
      </div>`;
    paintHead(); paintSide();
    const ta = $("mxText");
    ta.oninput = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 180) + "px"; };
    ta.onkeydown = (e) => { if(e.key === "Enter" && !e.shiftKey){ e.preventDefault(); send(); } };
    $("mxSend").onclick = send;
    $("mxSuggest").onclick = (e) => busy(e.currentTarget, async () => {
      try{ const r = await post("/conversations/" + c.id + "/suggest", {}); ta.value = r.text || ""; ta.oninput(); ta.focus(); if(!r.text) ok("Nada para sugerir", "La IA cree que no hace falta responder."); }
      catch(err){ fail(err); }
    });
    await loadMessages(c);
    if(c.unread) post("/conversations/" + c.id + "/read").catch(() => {});
  }

  function paintHead(){
    const c = S.cur, h = $("mxHead"); if(!c || !h) return;
    const ig = c.platform === "instagram";
    const pic = c.picture ? ` style="background-image:url('${esc(c.picture)}');color:transparent"` : "";
    h.innerHTML = `<button class="mx-icon-btn mx-back" id="mxBack" aria-label="Volver">${ICON.back}</button>
      <div class="avatar"${pic}>${esc(ini(who(c)))}</div>
      <div class="grow"><b>${esc(who(c))}</b><small>${ig ? "Instagram" + (c.username ? " · @" + esc(c.username) : "") : "WhatsApp · +" + esc(c.phone || "")}${c.status === "done" ? " · resuelta" : ""}</small></div>
      ${c.handoff ? '<span class="badge bad">Pide asesor</span>' : c.ai_mode === "on" ? '<span class="badge good">IA siempre</span>' : c.ai_mode === "off" ? '<span class="badge">IA apagada</span>' : ""}
      <button class="mx-icon-btn" id="mxInfo" aria-label="Datos del contacto">${ICON.info}</button>`;
    $("mxBack").onclick = closeThread;
    $("mxInfo").onclick = () => $("mxInbox").classList.toggle("side-open");
    const win = $("mxWin");
    if(win){
      const closed = c.window_until ? toD(c.window_until) < new Date() : !c.last_at || c.last_dir === "out";
      win.innerHTML = closed && c.last_at ? `<div class="mx-window">${ig ? "Pasaron más de 24 h desde su último mensaje: como asesor podés responder hasta 7 días." : "Pasaron más de 24 h desde su último mensaje: WhatsApp solo deja escribirle con una plantilla aprobada (Avisos → Difusión), hasta que vuelva a escribir."}</div>` : "";
    }
    const hint = $("mxHint");
    if(hint) hint.textContent = c.ai_mode === "off" || c.handoff ? "La IA no responde en esta charla." : S.me.agentOn || c.ai_mode === "on" ? "Si respondés vos, el agente no contesta este mensaje." : "";
  }

  async function loadMessages(c){
    const box = $("mxMsgs");
    let r = await pb.collection("wa_messages").getList(1, 120, {filter: pb.filter("conversation = {:c}", {c: c.id}), sort: "-at"});
    if(!r.items.length && c.zid){
      await post("/conversations/" + c.id + "/history").catch(() => {});
      r = await pb.collection("wa_messages").getList(1, 120, {filter: pb.filter("conversation = {:c}", {c: c.id}), sort: "-at"});
    }
    if(!S.cur || S.cur.id !== c.id) return;
    const items = r.items.reverse();
    box.innerHTML = items.length ? "" : `<div class="mx-empty">Todavía no hay mensajes.</div>`;
    let last = "";
    for(const m of items){
      const d = toD(m.at || m.created);
      if(d.toDateString() !== last){ last = d.toDateString(); box.insertAdjacentHTML("beforeend", `<div class="mx-day">${dayLabel(d)}</div>`); }
      box.insertAdjacentHTML("beforeend", bubble(m));
    }
    box.scrollTop = box.scrollHeight;
    box.onclick = async (e) => {
      const b = e.target.closest("[data-tr]"); if(!b) return;
      await busy(b, async () => { try{ upsertBubble(await post("/messages/" + b.dataset.tr + "/transcribe")); }catch(err){ fail(err); } });
    };
  }

  const VIA = {agent: "IA", flow: "Flujo", reach: "Aviso", clone: "Clon", phone: "Celular", zernio: "Zernio"};
  function bubble(m){
    const out = m.dir === "out";
    const atts = (m.attachments || []).map((a) => {
      const url = esc(a.url || "");
      if(/^image/.test(a.type) || /^image\//.test(a.mime || "")) return `<a class="mx-att" href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Imagen" loading="lazy"></a>`;
      if(a.voice || a.type === "audio" || /^audio\//.test(a.mime || "")) return `<span class="mx-att"><audio controls preload="none" src="${url}"></audio></span>`;
      return `<a class="mx-att" href="${url}" target="_blank" rel="noopener">📎 ${esc(a.name || a.type || "Adjunto")}</a>`;
    }).join("");
    const isAudio = (m.attachments || []).some((a) => a.voice || a.type === "audio" || /^audio\//.test(a.mime || ""));
    const tr = m.transcript ? `<span class="mx-tr"><small>Transcripción${m.transcript_engine ? " · " + esc(m.transcript_engine) : ""}</small>${esc(m.transcript)}</span>`
      : isAudio ? `<button class="btn btn-ghost btn-sm" data-tr="${m.id}" style="margin-top:4px">Transcribir</button>${m.transcript_error ? `<span class="err">${esc(m.transcript_error)}</span>` : ""}` : "";
    const tick = !out ? "" : m.status === "failed" ? '<span class="tick failed">⚠</span>' : m.status === "read" ? '<span class="tick read">✓✓</span>' : m.status === "delivered" ? '<span class="tick">✓✓</span>' : '<span class="tick">✓</span>';
    const d = toD(m.at || m.created);
    return `<div class="mx-b ${out ? "out " + esc(m.via || "") : "in"}" data-m="${m.id}">${atts}${m.text ? esc(m.text) : ""}${tr}
      <span class="meta">${out && VIA[m.via] ? `<span class="via">${VIA[m.via]}</span>` : ""}${hhmm(d)}${tick}</span>${m.status === "failed" && m.error ? `<span class="err">${esc(m.error)}</span>` : ""}</div>`;
  }
  function upsertBubble(m){
    const box = $("mxMsgs"); if(!box) return;
    const cur = box.querySelector(`[data-m="${m.id}"]`);
    if(cur){ cur.outerHTML = bubble(m); return; }
    box.querySelector(".mx-empty")?.remove();
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    box.insertAdjacentHTML("beforeend", bubble(m));
    if(near || m.dir === "out") box.scrollTop = box.scrollHeight;
  }

  async function send(){
    const ta = $("mxText"), btn = $("mxSend");
    const text = ta.value.trim();
    if(!text || !S.cur) return;
    btn.disabled = true;
    try{
      const m = await post("/conversations/" + S.cur.id + "/send", {text});
      ta.value = ""; ta.oninput();
      upsertBubble(m);
      if(m.aiPaused){
        ok("IA en pausa en esta charla", "Respondiste vos: la IA no vuelve a contestar acá hasta que la enciendas de nuevo.");
        try{ S.cur = await pb.collection("wa_conversations").getOne(S.cur.id); $("mxSide").dataset.c = ""; paintSide(); paintHead(); }catch{}
      }
    }catch(err){ fail(err); }
    finally{ btn.disabled = false; ta.focus(); }
  }

  /* ---------- testimonios (pestaña Agente IA) ---------- */
  const PF_KIND = {audio: "🎧 Audio", video: "🎬 Video", image: "🖼️ Foto", texto: "💬 Texto"};
  async function paintProofs(){
    const box = $("pfList"); if(!box) return;
    let list = [];
    try{ list = await pb.collection("wa_proofs").getFullList({sort: "-created"}); }catch(err){ box.innerHTML = `<p class="muted">${esc(err.message)}</p>`; return; }
    if(!$("pfList")) return;
    const url = (r) => (pb.baseURL || pb.baseUrl || "/pb").replace(/\/$/, "") + "/api/files/" + r.collectionId + "/" + r.id + "/" + encodeURIComponent(r.file);
    box.innerHTML = list.length ? list.map((r) => `<div class="mx-proof${r.active ? "" : " off"}" data-p="${r.id}">
        <div class="mx-proof-m">${r.file ? (r.kind === "video" ? `<video src="${esc(url(r))}" controls preload="none"></video>` : r.kind === "image" ? `<img src="${esc(url(r))}" alt="" loading="lazy">` : `<audio src="${esc(url(r))}" controls preload="none"></audio>`) : ""}</div>
        <div class="mx-proof-t"><b>${esc(r.person)}${r.city ? ` <small class="muted">· ${esc(r.city)}</small>` : ""}</b><small>${PF_KIND[r.kind] || ""} · enviado ${r.sends || 0} ${r.sends === 1 ? "vez" : "veces"}</small>
          ${r.profile ? `<span><i>Le sirve a:</i> ${esc(r.profile)}</span>` : ""}${r.quote ? `<q>${esc(r.quote)}</q>` : ""}</div>
        ${isAdmin() ? `<div class="mx-proof-a">${sw("pfOn" + r.id, r.active, 1)}<button class="mx-x" data-del title="Borrar">✕</button></div>` : ""}
      </div>`).join("") : `<p class="muted" style="margin:0">Todavía no hay testimonios. Agregá el primero: un audio de WhatsApp de un egresado contando cómo le fue funciona perfecto.</p>`;
    box.onchange = async (e) => {
      const row = e.target.closest("[data-p]"); if(!row || e.target.type !== "checkbox") return;
      try{ await pb.collection("wa_proofs").update(row.dataset.p, {active: e.target.checked}); row.classList.toggle("off", !e.target.checked); }catch(err){ fail(err); }
    };
    box.onclick = async (e) => {
      const row = e.target.closest("[data-p]"); if(!row || !e.target.closest("[data-del]")) return;
      if(!await K().confirmBox("Borrar testimonio", "El agente deja de usarlo. No se puede deshacer.")) return;
      try{ await pb.collection("wa_proofs").delete(row.dataset.p); row.remove(); ok("Testimonio borrado"); }catch(err){ fail(err); }
    };
  }

  /* ---------- panel lateral: lead, resumen, tareas, seguimiento, datos y ajustes ---------- */
  const CFIELDS = [["name", "Nombre"], ["email", "Correo"], ["city", "Ciudad"], ["country", "País"], ["programTitle", "Certificación que le interesa"],
    ["isTrainer", "¿Ya entrena?"], ["goal", "Objetivo"], ["payment", "Pago / presupuesto"], ["timing", "Cuándo quiere empezar"], ["objections", "Dudas u objeciones"]];
  const LEVEL = {frio: ["❄️ Frío", ""], tibio: ["🌤 Tibio", "hot"], caliente: ["🔥 Caliente", "bad"]};
  const LST = {nuevo: ["Nuevo", "hot"], contactado: ["Contactado", ""], en_checkout: ["En checkout", "hot"], pagado: ["Pagado", "good"], descartado: ["Descartado", "bad"]};
  const localDT = (v) => { const d = toD(v); if(!d) return ""; const z = new Date(d - d.getTimezoneOffset() * 6e4); return z.toISOString().slice(0, 16); };
  const dueLabel = (v) => {
    const d = toD(v); if(!d) return "";
    const days = Math.round((new Date(d.toDateString()) - new Date(new Date().toDateString())) / 864e5);
    const txt = days === 0 ? "hoy " + hhmm(d) : days === 1 ? "mañana" : days === -1 ? "ayer" : days < 0 ? "hace " + -days + " días" : d.toLocaleDateString("es-MX", {weekday: "short", day: "numeric", month: "short"});
    return `<span class="mx-due${d < new Date() ? " late" : ""}">${txt}</span>`;
  };
  S.sideTab = "cliente";

  function paintSide(){
    const c = S.cur, side = $("mxSide"); if(!c || !side) return;
    // no repintar mientras el equipo escribe en el panel
    if(side.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && side.dataset.c === c.id){ paintLead(c); return; }
    side.dataset.c = c.id;
    const tags = c.tags || [];
    const team = S.team || [];
    const k = c.contact || {};
    const tab = S.sideTab;
    side.innerHTML = `
      ${c.handoff ? (/^Respondió una persona/.test(c.handoff_reason || "")
        ? `<div class="mx-hand"><b>🧑 La atiende una persona · IA en pausa</b><br>${esc(c.handoff_reason)}<div style="margin-top:8px"><button class="btn btn-ghost btn-sm" id="sdBack">🤖 Volver a encender la IA</button></div></div>`
        : `<div class="mx-hand"><b>Pide un asesor</b><br>${esc(c.handoff_reason || "Pidió hablar con una persona.")}<div style="margin-top:8px"><button class="btn btn-ghost btn-sm" id="sdBack">Devolver a la IA</button></div></div>`) : ""}
      <div id="sdLead" class="mx-leadbox"></div>
      <div class="mx-stabs" id="sdTabs">${[["cliente", "Cliente"], ["seguimiento", "Seguimiento"], ["ajustes", "Ajustes"]].map(([v, l]) => `<button data-t="${v}" class="${tab === v ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="mx-spane" ${tab === "cliente" ? "" : "hidden"}>
        <div class="mx-sum">
          <div class="mx-sum-h"><b>✨ Lo que entendió la IA</b>${c.level && LEVEL[c.level] ? `<span class="badge ${LEVEL[c.level][1]}">${LEVEL[c.level][0]}</span>` : ""}</div>
          <p id="sdSum">${c.summary ? esc(c.summary) : '<span class="muted">Todavía no hay resumen. Se hace solo cuando la charla se calma, o tocá Actualizar.</span>'}</p>
          <div class="mx-sum-f"><small class="muted">${c.summary_at ? "Actualizado " + shortTime(c.summary_at) : ""}</small><button class="btn btn-ghost btn-sm" id="sdSumGo">↻ Actualizar</button></div>
        </div>
        ${(c.suggestions || []).length ? `<h4>Tareas sugeridas</h4><div class="mx-sugs">${c.suggestions.map((g, i) => `<div class="mx-sug"><div><b>${esc(g.title)}</b><small>${g.in_days ? "en " + g.in_days + " día" + (g.in_days > 1 ? "s" : "") : "hoy"}${g.why ? " · " + esc(g.why) : ""}</small></div>
          <button class="btn btn-primary btn-sm" data-sg="${i}" title="Crear la tarea">+ Tarea</button><button class="mx-x" data-sx="${i}" aria-label="Descartar">✕</button></div>`).join("")}</div>` : ""}
        <h4>Datos del cliente <small class="muted" style="font-weight:400;text-transform:none;letter-spacing:0">· los llena el agente, podés corregirlos</small></h4>
        <div class="mx-cform" id="sdData">${CFIELDS.map(([f, l]) => f === "isTrainer"
          ? `<label><span>${l}</span><select class="input" data-f="${f}"><option value="">—</option><option value="si"${k[f] === "si" ? " selected" : ""}>Sí</option><option value="no"${k[f] === "no" ? " selected" : ""}>No</option></select></label>`
          : f === "goal" || f === "objections"
          ? `<label><span>${l}</span><textarea class="input" rows="2" data-f="${f}">${esc(k[f] || "")}</textarea></label>`
          : `<label><span>${l}</span><input class="input" data-f="${f}" value="${esc(k[f] || "")}"${f === "email" ? ' type="email"' : ""}${f === "programTitle" ? ' list="sdProgs"' : ""}></label>`).join("")}
          <datalist id="sdProgs">${(S.programs || []).map((p) => `<option value="${esc(p.title)}">`).join("")}</datalist>
          <label><span>Qué tan interesado está</span><select class="input" id="sdLevel"><option value="">Sin definir</option>${Object.entries(LEVEL).map(([v, [l]]) => `<option value="${v}"${c.level === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
        </div>
      </div>
      <div class="mx-spane" ${tab === "seguimiento" ? "" : "hidden"}>
        <h4>Próximo contacto</h4>
        <div class="mx-fu">
          <input class="input" type="datetime-local" id="sdFu" value="${localDT(c.next_followup)}">
          <input class="input" id="sdFuNote" placeholder="Qué decirle (ej: mandarle el temario)" value="${esc(c.followup_note || "")}">
          <div class="mx-quick">${[["Hoy", 0], ["Mañana", 1], ["3 días", 3], ["1 semana", 7]].map(([l, d]) => `<button class="btn btn-ghost btn-sm" data-fd="${d}">${l}</button>`).join("")}${c.next_followup ? '<button class="btn btn-ghost btn-sm" data-fd="x">Quitar</button>' : ""}</div>
          ${c.next_followup ? `<small class="muted">Te aviso ${dueLabel(c.next_followup)}${c.followup_notified ? " · ya se avisó" : ""}</small>` : ""}
          ${c.nudged_at ? `<small class="muted">🔁 El agente le escribió solo para retomar: ${esc(shortTime(c.nudged_at))}</small>` : ""}
        </div>
        <h4>Tareas</h4>
        <div id="sdTasks" class="mx-tasks"><span class="muted" style="font-size:12.5px">Cargando…</span></div>
        <div class="mx-tadd"><input class="input" id="sdTask" placeholder="Nueva tarea + Enter"><input class="input" type="date" id="sdTaskDue" title="Para cuándo"></div>
        <h4>Notas del equipo</h4>
        <textarea class="input" id="sdNotes" placeholder="Solo las ve el equipo">${esc(c.notes || "")}</textarea>
      </div>
      <div class="mx-spane" ${tab === "ajustes" ? "" : "hidden"}>
        <h4>Respuestas de la IA</h4>
        <div class="mx-seg3" id="sdAi">${[["auto", "Según reglas"], ["on", "Siempre"], ["off", "Nunca"]].map(([v, l]) => `<button data-v="${v}" class="${(c.ai_mode || "auto") === v ? "on" : ""}">${l}</button>`).join("")}</div>
        <div class="mx-ainote" id="sdAiNote">${c.ai_note ? `🤖 ${esc(c.ai_note)}${c.ai_note_at ? `<small>${K().fmtDateTime(c.ai_note_at)}</small>` : ""}` : '<span class="muted">🤖 Todavía no hay registro de lo que hizo la IA en esta charla.</span>'}</div>
        <button class="btn btn-ghost btn-sm" id="sdAiNow" style="width:100%;margin-top:8px">⚡ Responder ahora con IA</button>
        <h4>Asignada a</h4>
        <select class="input" id="sdAs"><option value="">Sin asignar</option>${team.map((u) => `<option value="${u.id}"${c.assignee === u.id ? " selected" : ""}>${esc(u.name || u.email)}${u.role === "agent" ? " (asesor)" : ""}</option>`).join("")}</select>
        <h4>Etiquetas</h4>
        <div class="mx-tags" id="sdTags">${tags.map((t) => `<span class="mx-tag">${esc(t)}<button data-rm="${esc(t)}" aria-label="Quitar">✕</button></span>`).join("") || '<span class="muted" style="font-size:12.5px">Sin etiquetas</span>'}</div>
        <input class="input" id="sdTag" placeholder="Agregar etiqueta + Enter">
        <h4>En el sistema</h4>
        <div id="sdLinks"><span class="muted" style="font-size:12.5px">Buscando…</span></div>
      </div>
      <div style="display:flex;gap:8px;margin-top:16px">
        <button class="btn ${c.status === "done" ? "btn-ghost" : "btn-ghost"} btn-sm" id="sdDone" style="flex:1">${c.status === "done" ? "Reabrir" : "✓ Marcar resuelta"}</button>
      </div>
      ${isAdmin() && tab === "ajustes" ? `<button class="btn btn-danger btn-sm" id="sdPurge" style="width:100%;margin-top:10px">🗑️ Eliminar ${c.lead ? "lead y conversación" : "conversación"}</button>` : ""}`;
    const save = (data) => patch("/conversations/" + c.id, data).then((r) => { S.cur = r; return r; }).catch(fail);
    const saveC = (data) => patch("/conversations/" + c.id + "/contact", data).then((r) => { S.cur = r; return r; }).catch(fail);
    $("sdTabs").onclick = (e) => { const b = e.target.closest("button[data-t]"); if(b){ S.sideTab = b.dataset.t; side.dataset.c = ""; paintSide(); } };
    $("sdBack") && ($("sdBack").onclick = () => save({handoff: false, ai_mode: "auto"}).then(() => { paintSide(); paintHead(); }));
    // cliente
    $("sdSumGo").onclick = (e) => busy(e.currentTarget, async () => {
      try{ S.cur = await post("/conversations/" + c.id + "/summary"); side.dataset.c = ""; paintSide(); ok("Resumen actualizado"); }catch(err){ fail(err); }
    });
    side.querySelector(".mx-sugs")?.addEventListener("click", async (e) => {
      const add = e.target.closest("[data-sg]"), rm = e.target.closest("[data-sx]");
      if(add){
        const g = c.suggestions[+add.dataset.sg];
        await busy(add, async () => {
          try{ await post("/conversations/" + c.id + "/tasks", {title: g.title, in_days: g.in_days, suggestion: +add.dataset.sg}); S.cur = await pb.collection("wa_conversations").getOne(c.id); side.dataset.c = ""; paintSide(); ok("Tarea creada", g.title); }catch(err){ fail(err); }
        });
      }
      if(rm){ await saveC({suggestions: c.suggestions.filter((_, i) => i !== +rm.dataset.sx)}); side.dataset.c = ""; paintSide(); }
    });
    $("sdData").addEventListener("change", (e) => {
      const el = e.target.closest("[data-f]"); if(!el) return;
      saveC({contact: {[el.dataset.f]: el.value}}).then((r) => { if(r){ paintHead(); paintLead(r); } });
    });
    $("sdLevel").onchange = (e) => saveC({level: e.target.value}).then((r) => { if(r){ side.dataset.c = ""; paintSide(); } });
    // seguimiento
    const setFu = (v, note) => saveC({next_followup: v, ...(note !== undefined ? {followup_note: note} : {})}).then((r) => { if(r){ side.dataset.c = ""; paintSide(); ok(v ? "Seguimiento agendado" : "Seguimiento quitado"); } });
    $("sdFu").onchange = (e) => setFu(e.target.value ? new Date(e.target.value).toISOString() : "");
    $("sdFuNote").onchange = (e) => saveC({followup_note: e.target.value});
    side.querySelector(".mx-quick").onclick = (e) => {
      const b = e.target.closest("[data-fd]"); if(!b) return;
      if(b.dataset.fd === "x") return setFu("");
      const d = new Date(); const n = +b.dataset.fd;
      if(n){ d.setDate(d.getDate() + n); d.setHours(10, 0, 0, 0); } else d.setHours(d.getHours() + 2, 0, 0, 0);
      setFu(d.toISOString(), $("sdFuNote").value);
    };
    $("sdTask").onkeydown = async (e) => {
      if(e.key !== "Enter" || !e.target.value.trim()) return;
      e.preventDefault();
      const due = $("sdTaskDue").value ? new Date($("sdTaskDue").value + "T10:00").toISOString() : undefined;
      try{ await post("/conversations/" + c.id + "/tasks", {title: e.target.value.trim(), due}); e.target.value = ""; $("sdTaskDue").value = ""; paintTasks(c); }catch(err){ fail(err); }
    };
    $("sdNotes").onchange = (e) => save({notes: e.target.value}).then(() => ok("Nota guardada"));
    // ajustes
    $("sdAi").onclick = (e) => { const b = e.target.closest("button[data-v]"); if(b) save({ai_mode: b.dataset.v}).then(() => { side.dataset.c = ""; paintSide(); paintHead(); }); };
    $("sdAs").onchange = (e) => save({assignee: e.target.value}).then(() => ok("Listo", "Conversación asignada."));
    $("sdTags").onclick = (e) => { const b = e.target.closest("[data-rm]"); if(b) save({tags: tags.filter((t) => t !== b.dataset.rm)}).then(() => { side.dataset.c = ""; paintSide(); }); };
    $("sdTag").onkeydown = (e) => { if(e.key === "Enter" && e.target.value.trim()){ e.preventDefault(); save({tags: [...tags, e.target.value.trim()]}).then(() => { side.dataset.c = ""; paintSide(); }); } };
    $("sdDone").onclick = () => save({status: c.status === "done" ? "open" : "done"}).then(() => { side.dataset.c = ""; paintSide(); paintHead(); });
    $("sdAiNow").onclick = (e) => busy(e.currentTarget, async () => {
      try{
        const r = await post("/conversations/" + c.id + "/ai-reply");
        if(r.ok) ok("La IA respondió", r.note); else fail(new Error(r.note));
      }catch(err){ fail(err); }
      try{ S.cur = await pb.collection("wa_conversations").getOne(c.id); }catch{}
      side.dataset.c = ""; paintSide(); paintHead();
    });
    if($("sdPurge")) $("sdPurge").onclick = async () => { if(await purge("conv", c.id, c.name || (c.phone ? "+" + c.phone : ""), !!c.lead)){ closeThread(); loadList(); } };
    paintLead(c);
    if(tab === "seguimiento") paintTasks(c);
    if(tab === "ajustes") paintLinks(c);
  }

  async function paintTasks(c){
    const box = $("sdTasks"); if(!box) return;
    const list = await get("/conversations/" + c.id + "/tasks").catch(() => []);
    if(!$("sdTasks") || S.cur?.id !== c.id) return;
    box.innerHTML = list.length ? list.map((t) => `<div class="mx-task${t.done ? " done" : ""}" data-t="${t.id}">
        <input type="checkbox"${t.done ? " checked" : ""} aria-label="Hecha"><div><b>${esc(t.title)}</b><small>${t.due ? dueLabel(t.due) : ""}${t.source === "ia" ? ' · <span title="Sugerida por la IA">✨</span>' : ""}${t.expand?.assignee ? " · " + esc(t.expand.assignee.name || t.expand.assignee.email) : ""}</small></div>
        <button class="mx-x" data-del aria-label="Borrar">✕</button></div>`).join("")
      : '<p class="muted" style="font-size:12.5px;margin:0">Sin tareas. Aceptá una sugerida en Cliente o escribí una abajo.</p>';
    box.onclick = async (e) => {
      const row = e.target.closest("[data-t]"); if(!row) return;
      try{
        if(e.target.matches("input[type=checkbox]")){ await patch("/tasks/" + row.dataset.t, {done: e.target.checked}); row.classList.toggle("done", e.target.checked); }
        else if(e.target.closest("[data-del]")){ await del("/tasks/" + row.dataset.t); row.remove(); }
      }catch(err){ fail(err); }
    };
  }

  // La tarjeta que importa: crear lead (recién ahí pasa al pipeline) o ver el lead.
  async function paintLead(c){
    const box = $("sdLead"); if(!box) return;
    const lead = c.lead ? await pb.collection("promo_leads").getOne(c.lead, {fields: "id,name,email,status,programTitle,created"}).catch(() => null) : null;
    if(!$("sdLead") || S.cur?.id !== c.id) return;
    if(lead){
      const st = LST[lead.status] || [lead.status, ""];
      box.className = "mx-leadbox is-lead";
      box.innerHTML = `<div class="mx-lead-h"><small>Lead en el pipeline</small><span class="badge ${st[1]}">${esc(st[0])}</span></div>
        <b>${esc(lead.name)}</b><small>${esc(lead.programTitle || lead.email || "Sin certificación definida")}</small>
        <div class="mx-lead-a"><a class="btn btn-ghost btn-sm" href="#/pipeline/${lead.id}">Ver en el pipeline</a><a class="btn btn-ghost btn-sm" href="#/inscripciones/${lead.id}">Ficha</a></div>`;
      return;
    }
    const k = c.contact || {};
    const name = k.name || (c.name && !/^\+?\d[\d\s]+$/.test(c.name) ? c.name : "");
    const have = [["nombre", name], ["certificación", k.programTitle || c.interest], ["correo", k.email], ["ciudad", k.city]];
    box.className = "mx-leadbox";
    box.innerHTML = `<div class="mx-lead-h"><small>Todavía no es un lead</small>${c.level === "caliente" ? '<span class="badge bad">🔥 Caliente</span>' : ""}</div>
      <div class="mx-have">${have.map(([l, v]) => `<span class="${v ? "ok" : ""}">${v ? "✓" : "·"} ${l}</span>`).join("")}</div>
      <button class="btn btn-primary mx-leadbtn" id="sdMkLead">⭐ Crear lead</button>
      <small class="muted">Con los datos que entendió el agente. Recién ahí pasa al pipeline.</small>`;
    $("sdMkLead").onclick = (e) => {
      if(!name) { S.sideTab = "cliente"; $("mxSide").dataset.c = ""; paintSide(); $("mxInbox").classList.add("side-open"); return fail("Falta el nombre: completalo en Datos del cliente."); }
      busy(e.currentTarget, async () => {
        try{
          const l = await post("/conversations/" + c.id + "/lead", {});
          S.cur = await pb.collection("wa_conversations").getOne(c.id);
          ok("¡Lead " + l.name + " creado!", "Ya está en el pipeline, en Contactado.");
          $("mxSide").dataset.c = ""; paintSide(); paintHead();
        }catch(err){ fail(err); }
      });
    };
  }

  async function paintLinks(c){
    const box = $("sdLinks"); if(!box) return;
    const stu = c.student ? await pb.collection("users").getOne(c.student, {fields: "id,name,email"}).catch(() => null) : null;
    if(!$("sdLinks") || S.cur?.id !== c.id) return;
    box.innerHTML = stu ? `<a class="mx-link" href="#/alumnos"><small>Alumno del campus</small><b>${esc(stu.name || "")}</b><small>${esc(stu.email)}</small></a>`
      : `<p class="muted" style="font-size:12.5px;margin:0 0 8px">No es alumno del campus.</p>`;
  }

  /* =====================================================
     PIPELINE: solo los leads creados (desde la charla o la landing)
     ===================================================== */
  const PIPE = [["nuevo", "Nuevos"], ["contactado", "Contactados"], ["en_checkout", "En checkout"], ["pagado", "Pagados"], ["descartado", "Descartados"]];
  const PS = {q: "", src: ""};
  async function renderPipeline(body, focus){
    const since = new Date(Date.now() - 30 * 864e5).toISOString().replace("T", " ");
    const f = [PS.src === "chat" ? "(source = 'whatsapp' || source = 'instagram')" : PS.src === "web" ? "(source = 'formulario' || source = 'checkout')" : "",
      PS.q ? pb.filter("(name ~ {:q} || email ~ {:q} || phone ~ {:q} || programTitle ~ {:q} || city ~ {:q})", {q: PS.q}) : "",
      pb.filter("(status != 'descartado' || updated >= {:d})", {d: since})].filter(Boolean).join(" && ");
    const [leads, convs, tasks] = await Promise.all([
      pb.collection("promo_leads").getList(1, 400, {sort: "-updated", filter: f, fields: "id,name,email,phone,country,city,programTitle,status,source,created,updated,paidAmount,currency"}),
      pb.collection("wa_conversations").getFullList({filter: "lead != ''", fields: "id,lead,level,summary,next_followup,assignee,last_at,unread"}).catch(() => []),
      get("/tasks").catch(() => []),
    ]);
    const [saleN, soldN] = await Promise.all(["venta sin concluir", "venta cerrada"].map((t) => pb.collection("wa_conversations").getList(1, 1, {filter: pb.filter("tags ~ {:t}", {t}), fields: "id"}).then((r) => r.totalItems).catch(() => 0)));
    const byLead = new Map(convs.map((c) => [c.lead, c]));
    const tasksBy = new Map();
    for(const t of tasks){ const k = t.lead || t.expand?.conversation?.lead; if(k) tasksBy.set(k, (tasksBy.get(k) || 0) + 1); }
    const today = tasks.filter((t) => t.due && toD(t.due) < new Date(new Date().setHours(23, 59, 59)));
    body.innerHTML = `
      <div class="mx-pipe-top">
        <input class="input" id="ppQ" type="search" placeholder="Buscar lead…" value="${esc(PS.q)}">
        <div class="mx-filters" id="ppSrc">${[["", "Todos"], ["chat", "De WhatsApp / IG"], ["web", "De la landing"]].map(([v, l]) => `<button data-v="${v}" class="${PS.src === v ? "on" : ""}">${l}</button>`).join("")}</div>
      </div>
      ${today.length ? `<div class="card mx-today"><b>📋 Tareas para hoy (${today.length})</b>${today.slice(0, 8).map((t) => `<a href="#/mensajes/bandeja?c=${t.conversation}" class="mx-today-i"><span>${esc(t.title)}</span><small>${esc(t.expand?.conversation?.name || "")} · ${dueLabel(t.due)}</small></a>`).join("")}</div>` : ""}
      ${saleN || soldN ? `<div class="card mx-today"><b>Ventas en las charlas</b><a href="#/mensajes/bandeja" class="mx-today-i" data-sale="sale"><span>💳 Ventas sin concluir: ${saleN}</span><small>Tienen el link de PayPal, falta el comprobante</small></a><a href="#/mensajes/bandeja" class="mx-today-i" data-sale="sold"><span>✅ Ventas cerradas: ${soldN}</span><small>Mandaron el comprobante</small></a></div>` : ""}
      <div class="mx-kanban" id="ppBoard">${PIPE.map(([st, label]) => {
        const items = leads.items.filter((l) => (l.status || "nuevo") === st);
        return `<section class="mx-col" data-st="${st}"><header><b>${label}</b><span>${items.length}</span></header><div class="mx-col-b">${items.map((l) => {
          const c = byLead.get(l.id);
          const lv = c && LEVEL[c.level];
          return `<article class="mx-card-l${focus === l.id ? " focus" : ""}" draggable="true" data-l="${l.id}"${c ? ` data-c="${c.id}"` : ""}>
            <div class="t"><b>${esc(l.name)}</b>${lv ? `<span class="badge ${lv[1]}">${lv[0]}</span>` : ""}${isAdmin() ? `<button class="mx-del" data-purge title="Eliminar lead y conversación" aria-label="Eliminar">🗑</button>` : ""}</div>
            <small>${esc(l.programTitle || "Sin certificación")}</small>
            ${c && c.summary ? `<p>${esc(c.summary.slice(0, 140))}${c.summary.length > 140 ? "…" : ""}</p>` : ""}
            <div class="f"><span>${l.source === "whatsapp" ? "✆ WhatsApp" : l.source === "instagram" ? "◎ Instagram" : "🌐 Landing"}</span>${tasksBy.get(l.id) ? `<span>📋 ${tasksBy.get(l.id)}</span>` : ""}${c && c.next_followup ? dueLabel(c.next_followup) : ""}${c && c.unread ? `<span class="n">${c.unread}</span>` : ""}</div>
          </article>`;
        }).join("") || '<p class="mx-col-e">—</p>'}</div></section>`;
      }).join("")}</div>
      <p class="muted" style="font-size:12.5px">Arrastrá una tarjeta para cambiarla de etapa. Tocala para abrir la conversación (o la ficha si vino de la landing). Los descartados se muestran 30 días.</p>`;
    let t;
    $("ppQ").oninput = (e) => { clearTimeout(t); t = setTimeout(() => { PS.q = e.target.value; renderPipeline(body); }, 300); };
    $("ppSrc").onclick = (e) => { const b = e.target.closest("button[data-v]"); if(b){ PS.src = b.dataset.v; renderPipeline(body); } };
    body.querySelectorAll("[data-sale]").forEach((b) => { b.onclick = () => { S.filter = b.dataset.sale; }; });
    const board = $("ppBoard");
    let drag = null;
    board.addEventListener("dragstart", (e) => { drag = e.target.closest("[data-l]"); drag?.classList.add("drag"); });
    board.addEventListener("dragend", () => { drag?.classList.remove("drag"); board.querySelectorAll(".mx-col.over").forEach((x) => x.classList.remove("over")); });
    board.addEventListener("dragover", (e) => { const col = e.target.closest(".mx-col"); if(col && drag){ e.preventDefault(); board.querySelectorAll(".mx-col.over").forEach((x) => x !== col && x.classList.remove("over")); col.classList.add("over"); } });
    board.addEventListener("drop", async (e) => {
      const col = e.target.closest(".mx-col"); if(!col || !drag) return;
      e.preventDefault();
      const st = col.dataset.st, id = drag.dataset.l, card = drag;
      const from = card.closest(".mx-col").dataset.st;
      if(st === from) return;
      if(st === "pagado") return fail("Para marcarlo pagado confirmá el pago en su ficha (Inscripciones), así se registra el monto.");
      col.querySelector(".mx-col-b").prepend(card); col.querySelector(".mx-col-e")?.remove();
      try{ await pb.collection("promo_leads").update(id, {status: st}); ok("Movido a " + PIPE.find((p) => p[0] === st)[1]); renderPipeline(body); }
      catch(err){ fail(err); renderPipeline(body); }
    });
    board.addEventListener("click", async (e) => {
      const card = e.target.closest("[data-l]"); if(!card) return;
      if(e.target.closest("[data-purge]")){
        e.stopPropagation();
        const name = card.querySelector(".t b")?.textContent || "";
        if(await purge("lead", card.dataset.l, name)) renderPipeline(body);
        return;
      }
      location.hash = card.dataset.c ? "#/mensajes/bandeja?c=" + card.dataset.c : "#/inscripciones/" + card.dataset.l;
    });
    if(focus) board.querySelector(".mx-card-l.focus")?.scrollIntoView({block: "center", inline: "center"});
  }

  /* =====================================================
     AGENTE IA
     ===================================================== */
  const DAYS = ["Do", "Lu", "Ma", "Mi", "Ju", "Vi", "Sá"];
  async function renderAgent(body){
    const {cfg, voices = []} = await get("/agent");
    const st = await get("/status").catch(() => null);
    const hasAI = st && st.providers.some((p) => p.connected);
    let c = JSON.parse(JSON.stringify(cfg));
    const lines = (a) => (a || []).join("\n");
    body.innerHTML = `
      ${!hasAI ? `<div class="card mx-card" style="margin-bottom:16px;border-color:rgba(255,201,60,.4)"><b>Falta una IA.</b> <span class="muted">Cargá una clave de Claude, Gemini, ChatGPT, Grok o Groq en <a href="#/mensajes/conexion" style="color:var(--yellow)">Conexión</a> para que el agente pueda responder.</span></div>` : ""}
      <div class="mx-hero ${c.enabled ? "" : "off"}" id="agHero">
        <div class="grow"><h2>${c.enabled ? "El agente está respondiendo" : "El agente está apagado"}</h2>
        <p>Contesta los WhatsApp${c.instagram ? " y los directos de Instagram" : ""} con el catálogo, los precios y las promociones vigentes de InnovaFit. Si alguien pide un asesor, te avisa y se corre.</p></div>
        ${sw("agOn", c.enabled)}
      </div>
      <nav class="mx-filters ag-tabs" id="agTabs"><button type="button" data-t="reglas">📋 Reglas</button><button type="button" data-t="recorrido">🧭 Recorrido</button><button type="button" data-t="estilo">💬 Cómo habla</button><button type="button" data-t="saber">🧠 Qué sabe</button><button type="button" data-t="probar">🧪 Probar</button></nav>
      <div class="mx-grid" id="agGrid">
        <div class="card mx-card ag-sum" data-pane="reglas" style="order:0;grid-column:1/-1"><h3><span class="ic">✅</span>Así está funcionando ahora</h3><p class="sub">Resumen de lo que tenés configurado abajo. Se actualiza mientras cambiás algo (acordate de guardar).</p><ul class="ag-sum-l" id="agSum"></ul></div>
        <p class="ag-intro" data-pane="estilo" style="order:0;grid-column:1/-1">Su nombre, su tono, la voz de los audios y lo que puede hacer en el sistema.</p>
        <p class="ag-intro" data-pane="saber" style="order:0;grid-column:1/-1">Todo lo que el agente usa para responder: datos de InnovaFit, tus lecciones en audio, documentos y testimonios.</p>
        <div class="card mx-card mx-train" data-pane="saber" style="order:2;grid-column:1/-1"><h3><span class="ic">🎓</span>Enseñale con audios</h3>
          <p class="sub">Explicale como a un asesor nuevo: cómo presentar cada certificación, qué responder cuando dicen que está caro, cómo cerrar una inscripción, qué no prometer. Cada audio se transcribe y se convierte en una lección que el agente cumple con todos los contactos.</p>
          ${teachCard("agent")}
          <div class="mx-row" style="margin-top:14px;flex-wrap:wrap"><button class="btn btn-ghost btn-sm" id="agExport">⬇️ Descargar todo lo que sabe (.txt)</button><small class="muted">Configuración, lecciones y documentos en un archivo de texto, para tener copia de seguridad.</small></div>
          <h4 class="eyebrow" style="margin:18px 0 8px">📄 Documentos que consulta</h4>
          <div id="agDocs" class="mx-list-mini"></div>
          <div class="mx-rec" style="margin-top:8px"><label class="btn btn-ghost btn-sm" style="cursor:pointer">📄 Subir PDF o Word<input type="file" id="agDocFile" accept=".pdf,.docx,.txt,.md" hidden multiple></label><span class="muted" id="agDocState" style="font-size:13px"></span></div>
        </div>
        <div class="card mx-card mx-quiz" data-pane="saber" style="order:3;grid-column:1/-1"><h3><span class="ic">🎲</span>Entrevista: el agente te pregunta</h3>
          <p class="sub">La IA inventa al azar preguntas de clientes que el agente quizás no sabe responder bien (precios, objeciones, requisitos, casos raros) y te muestra qué contestaría hoy. Si está bien, lo aprobás; si no, le explicás con un audio o escribiendo cómo responder. Cada respuesta queda como lección.</p>
          <div id="qzBox"><button class="btn btn-primary" id="qzGo">🎲 Hacerme una pregunta</button></div>
        </div>
        <div class="card mx-card" data-pane="estilo" style="order:2"><h3><span class="ic">🗣️</span>Voz y audios</h3><p class="sub">Notas de voz de WhatsApp con una voz femenina mexicana natural. Necesita la clave de ElevenLabs (o de OpenAI) en Conexión.</p>
          <label class="field"><span>Responder con audio</span><select class="input" data-k="voice.mode">${[["off", "Nunca (solo texto)"], ["mirror", "Cuando el contacto manda un audio"], ["always", "Siempre"]].map(([v, l]) => `<option value="${v}"${c.voice.mode === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <div class="mx-voice-now"><span class="muted" style="font-size:12.5px">Voz elegida</span><b id="agVoiceName">${esc(c.voice.voiceName || (voices.find((v) => v.id === c.voice.voiceId) || {name: c.voice.voiceId}).name.split(" · ")[0])}</b></div>
          <label class="field"><span>Personalidad de la voz</span><select class="input" data-k="voice.mood">${[["alegre", "😄 Alegre, motivadora y con humor"], ["calida", "🤗 Cálida y tranquila"], ["neutral", "🙂 Profesional y serena"]].map(([v, l]) => `<option value="${v}"${(c.voice.mood || "alegre") === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <label class="field"><span>Expresividad</span><select class="input" data-k="voice.model">${[["eleven_v3", "Máxima: ríe y se emociona (ElevenLabs v3)"], ["eleven_multilingual_v2", "Estándar (más estable)"]].map(([v, l]) => `<option value="${v}"${(c.voice.model || "eleven_v3") === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <label class="field"><span>Tus voces de ElevenLabs (como en Mi clon)</span>
            <div class="mx-row"><select class="input" id="agMyVoice" style="flex:1"><option value="">Cargando…</option></select><button type="button" class="mx-vplay" id="agMyPlay" title="Escuchar" disabled>▶</button></div></label>
          <div class="mx-row" style="flex-wrap:wrap"><button class="btn btn-primary btn-sm" id="agVoices">🎧 Explorar biblioteca (mexicanas)</button><button class="btn btn-ghost btn-sm" id="agHear">▶️ Probar con una frase</button></div>
          <p class="hint" style="margin:8px 0 0">Si la respuesta tiene un link, además del audio manda el texto para que puedan tocarlo.</p>
        </div>
        <div class="card mx-card" data-pane="estilo" style="order:1"><h3><span class="ic">💬</span>Cómo habla</h3><p class="sub">Su nombre y su tono con los contactos.</p>
          <label class="field"><span>Se presenta como</span><input class="input" data-k="name" value="${esc(c.name)}"></label>
          <div class="mx-row"><label class="field"><span>Tono</span><select class="input" data-k="tone">${[["alegre", "Alegre y motivador (con humor)"], ["cercano", "Cercano"], ["profesional", "Profesional"], ["formal", "Formal (usted)"], ["motivador", "Motivador"]].map(([v, l]) => `<option value="${v}"${c.tone === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <label class="field"><span>Idioma</span><select class="input" data-k="language">${[["auto", "El del contacto"], ["es", "Español"], ["en", "Inglés"], ["pt", "Portugués"]].map(([v, l]) => `<option value="${v}"${c.language === v ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
        </div>
        <div class="card mx-card" data-pane="saber" style="order:1"><h3><span class="ic">📚</span>Qué sabe</h3><p class="sub">Ya conoce las certificaciones publicadas con su precio, las promociones activas con su FAQ y la ficha de cada contacto (si es alumno, lead o hizo la evaluación). Sumale lo que no está en el sistema.</p>
          <label class="field"><span>Sobre InnovaFit</span><textarea class="input" data-k="about" rows="4" placeholder="Horarios de atención, formas de pago, financiación, links útiles…">${esc(c.about)}</textarea></label>
          <label class="field"><span>Reglas del equipo</span><textarea class="input" data-k="instructions" rows="4" placeholder="Ej: nunca ofrezcas descuentos extra. Si preguntan por factura, derivá a un asesor.">${esc(c.instructions)}</textarea></label>
        </div>
        <div class="card mx-card" data-pane="reglas" style="order:1"><h3><span class="ic">👥</span>¿A quién le responde?</h3><p class="sub">En cada charla también podés forzarlo (Siempre / Nunca) desde la bandeja.</p>
          <label class="field"><span>Responde a</span><select class="input" data-k="audience">${[["all", "Todos"], ["new", "Solo contactos nuevos (desde que lo active)"], ["leads", "Solo contactos nuevos (no alumnos)"], ["students", "Solo alumnos"], ["list", "Solo los números de la lista"], ["manual", "Solo donde lo active a mano"]].map(([v, l]) => `<option value="${v}"${c.audience === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <p class="hint" id="agNewHint" style="margin:-4px 0 12px" ${c.audience === "new" ? "" : "hidden"}>${c.audience === "new" && c.newSince ? `Atiende solo a quienes escriben por primera vez desde el <b>${K().fmtDateTime(c.newSince)}</b>.` : "Al guardar, empieza a contar desde ese momento."} Las charlas que ya existían no las toca (tampoco les hace seguimiento); si querés que atienda una en particular, poné la IA en “Siempre” dentro de esa charla.</p>
          <label class="field" ${c.audience === "list" ? "" : "hidden"} id="agListF"><span>Lista (un número por línea)</span><textarea class="input" data-k="list" data-list rows="3">${esc(lines(c.list))}</textarea></label>
          <label class="field"><span>Nunca responderle a (un número por línea)</span><textarea class="input" data-k="exclude" data-list rows="2">${esc(lines(c.exclude))}</textarea></label>
          <div class="mx-opt"><div><b>Directos de Instagram</b><small>También responde por Instagram.</small></div>${sw("agIg", c.instagram, 1)}</div>
        </div>
        <div class="card mx-card" data-pane="reglas" style="order:3"><h3><span class="ic">🕘</span>¿Cuándo responde?</h3><p class="sub">Hora de México (centro).</p>
          <label class="field"><span>Horario</span><select class="input" data-k="schedule.mode">${[["always", "Siempre"], ["outside", "Solo fuera del horario de atención"], ["inside", "Solo dentro del horario"]].map(([v, l]) => `<option value="${v}"${c.schedule.mode === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <div id="agHours" ${c.schedule.mode === "always" ? "hidden" : ""}>
            <div class="mx-row"><label class="field"><span>De</span><input class="input" type="time" data-k="schedule.from" value="${esc(c.schedule.from)}"></label><label class="field"><span>A</span><input class="input" type="time" data-k="schedule.to" value="${esc(c.schedule.to)}"></label></div>
            <div class="mx-days" id="agDays">${DAYS.map((d, i) => `<button type="button" data-d="${i}" class="${c.schedule.days.includes(i) ? "on" : ""}">${d}</button>`).join("")}</div>
          </div>
          <div class="mx-row" style="margin-top:12px"><label class="field"><span>Espera antes de responder (seg)</span><input class="input" type="number" min="0" max="600" data-k="delay" value="${c.delay}"></label>
          <label class="field"><span>Máx. respuestas por charla al día</span><input class="input" type="number" min="1" max="200" data-k="maxPerDay" value="${c.maxPerDay}"></label></div>
          <div class="mx-opt"><div><b>No responder a alumnos</b><small>A los que ya son alumnos los atiende el equipo.</small></div>${sw("agSkipStu", c.skipStudents !== false, 1)}</div>
          <p class="hint" style="margin:0">Si alguien del equipo contesta (desde el panel o el celular), la IA se apaga en esa charla hasta que la vuelvan a encender.</p>
        </div>
        <div class="card mx-card" data-pane="reglas" style="order:4"><h3><span class="ic">🙋</span>¿Cuándo pasa a un asesor?</h3><p class="sub">Si el mensaje tiene una de estas palabras, deja de responder y avisa al equipo.</p>
          <label class="field"><span>Palabras (una por línea)</span><textarea class="input" data-k="handoff" data-list rows="3">${esc(lines(c.handoff))}</textarea></label>
          <label class="field"><span>Mensaje al derivar</span><input class="input" data-k="handoffMessage" value="${esc(c.handoffMessage)}"></label>
        </div>
        <div class="card mx-card" data-pane="reglas" style="order:2"><h3><span class="ic">💼</span>Frases de anuncios</h3><p class="sub">Si la charla empieza con una de estas frases (por ejemplo, el mensaje de un anuncio), la IA no la atiende: queda para el equipo, con la etiqueta “ventas” y un aviso.</p>
          <label class="field"><span>Las deja al equipo (una por línea)</span><textarea class="input" data-k="teamPhrases" data-lines rows="2" placeholder="quiero hablar con ventas">${esc(lines(c.teamPhrases))}</textarea></label>
          <label class="field"><span>Frases que atiende la IA (una por línea)</span><textarea class="input" data-k="aiPhrases" data-lines rows="2" placeholder="quiero más información de la certificación de ISSA CPT">${esc(lines(c.aiPhrases))}</textarea></label>
          <div class="mx-opt"><div><b>La IA solo atiende estas frases</b><small>Si está activo, la IA responde únicamente las charlas cuyo primer mensaje tiene una de las frases de arriba; las demás quedan para el equipo. Si está apagado, esas frases solo ganan sobre las del equipo.</small></div>${sw("agAiOnly", c.aiOnly, 1)}</div>
          <p class="hint" style="margin:0">No importan mayúsculas, acentos, signos ni emojis, y cuenta si la frase está dentro del mensaje. Solo se mira el primer mensaje de la charla. Los mensajes con interés (“Hola, quiero más información”, “me interesa”, “info”, “quisiera informes”…) los atiende Giselle aunque no estén escritos igual. En una charla puesta en “Siempre” la IA responde igual.</p>
        </div>
        <div class="card mx-card" data-pane="estilo" style="order:3"><h3><span class="ic">⚡</span>Qué puede hacer</h3>
          <div class="mx-opt"><div><b>Acciones</b><small>Llenar la ficha del cliente mientras charla, anotar el interés, etiquetar, avisar al equipo y derivar. El lead lo creás vos con el botón Crear lead.</small></div>${sw("agTools", c.tools, 1)}</div>
          <div class="mx-opt"><div><b>Avisos al equipo</b><small>Campana del panel y notificación al celular (ntfy) por cada mensaje nuevo.</small></div>${sw("agNotify", c.notify, 1)}</div>
        </div>
        <div class="card mx-card" data-pane="reglas" style="order:5"><h3><span class="ic">🔁</span>Seguimiento a los que se enfrían</h3><p class="sub">Si un prospecto deja de responder, Giselle le escribe a las horas indicadas desde su último mensaje. Cada seguimiento retoma el punto exacto donde quedó la charla (el módulo que se explicó, los costos, el PDF o su objetivo) y no repite el anterior. Se detiene si responde, si pide que no lo contacten o si la charla pasa a una persona. Solo de 9 a 21 h y nunca a alumnos.${c.nudge.since ? " Solo en charlas que empezaron desde el " + esc(K().fmtDateTime(c.nudge.since)) + " (las anteriores no reciben seguimiento)." : ""}</p>
          <div class="mx-opt"><div><b>Seguimiento automático</b><small>Respeta a quién le responde el agente y si está encendido.</small></div>${sw("agNudge", c.nudge.enabled, 1)}</div>
          <label class="field"><span>Horas sin respuesta (separadas por coma, máx. 22)</span><input class="input" id="agNudgeHours" value="${esc((c.nudge.hours || [3, 6, 20]).join(", "))}" placeholder="3, 6, 20"></label>
          <div class="mx-opt"><div><b>Puede usar testimonios</b><small>Si hay uno que encaje con su caso, lo manda.</small></div>${sw("agNudgeProofs", c.nudge.proofs, 1)}</div>
        </div>
        <div class="card mx-card" data-pane="saber" style="order:4;grid-column:1/-1"><h3><span class="ic">🌟</span>Testimonios de egresados</h3><p class="sub">Audios, videos, fotos o frases de alumnos que ya se formaron. El agente manda el que más se parece a cada contacto cuando duda si funciona, si sirve sin experiencia, si consigue trabajo o si vale el precio. Contale a quién le sirve cada uno.</p>
          <div id="pfList" class="mx-proofs"><span class="muted">Cargando…</span></div>
          ${isAdmin() ? `<details class="mx-pfadd"><summary class="btn btn-ghost btn-sm">+ Agregar testimonio</summary>
            <div class="mx-pfform">
              <label class="field"><span>Quién</span><input class="input" id="pfPerson" placeholder="Ana López"></label>
              <label class="field"><span>Ciudad</span><input class="input" id="pfCity" placeholder="Guadalajara"></label>
              <label class="field" style="grid-column:1/-1"><span>A quién le sirve (cuándo mandarlo)</span><input class="input" id="pfProfile" placeholder="No entrenaba, trabajaba en oficina; hoy tiene sus propios clientes"></label>
              <label class="field" style="grid-column:1/-1"><span>Lo que dijo (o el testimonio escrito)</span><textarea class="input" id="pfQuote" rows="2" placeholder="“Pensé que no iba a poder y a los 3 meses ya tenía mis primeros clientes”"></textarea></label>
              <label class="field" style="grid-column:1/-1"><span>Archivo (opcional): audio, video MP4 o foto · hasta 16 MB</span><input class="input" type="file" id="pfFile" accept="audio/*,video/mp4,video/3gpp,image/jpeg,image/png,image/webp"></label>
              <button class="btn btn-primary btn-sm" id="pfSave">Guardar testimonio</button>
            </div></details>` : ""}
        </div>
        <p class="ag-intro" data-pane="recorrido" style="order:0;grid-column:1/-1"><b>Ahora Giselle charla con sus palabras</b>, con lo que sabe (lecciones, documentos y catálogo): la bienvenida fija y los audios con guion están apagados. Podés volver a prenderlos abajo si algún día los querés. Recorrido completo con guiones: <b>1</b> bienvenida de Giselle → <b>2</b> entender qué necesita (sin interrogatorio) → <b>3</b> audio de los módulos 1 al 5 y audio de los módulos 6 al 10 → <b>4</b> ofrecer el programa en PDF (lo comparte un asesor) → <b>5</b> dudas y, al dar los costos, aviso y pase al equipo de ventas. Si alguien del equipo responde (desde el panel o el celular), la IA se apaga en esa charla hasta que la vuelvan a encender.</p>
        <div class="card mx-card" data-pane="recorrido" style="order:1;grid-column:1/-1"><h3><span class="ic">👋</span>1 · Bienvenida</h3><p class="sub">Con el texto fijo apagado, Giselle arma la bienvenida de cada charla nueva <b>con sus palabras, basándose en esta referencia</b>: mantiene los datos pero no la dice igual cada vez.</p>
          <label class="field"><span>Bienvenida de referencia</span><textarea class="input" data-k="journey.welcome.guide" rows="12">${esc(c.journey.welcome.guide || "")}</textarea></label>
          <div class="mx-opt"><div><b>Mandar en cambio un texto fijo</b><small>Siempre igual, palabra por palabra (opción 1 o 2 de abajo). Solo en charlas que todavía no recibieron ningún mensaje.</small></div>${sw("agWOn", c.journey.welcome.enabled, 1)}</div>
          <div class="mx-row"><label class="field"><span>Cuál manda</span><select class="input" data-k="journey.welcome.option">${[["1", "Opción 1 · profesionalización"], ["2", "Opción 2 · atención personalizada"], ["alternar", "Alternar 1 y 2 (mitad y mitad)"]].map(([v, l]) => `<option value="${v}"${c.journey.welcome.option === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <label class="field"><span>Cómo</span><select class="input" data-k="journey.welcome.format">${[["both", "Nota de voz + mensaje escrito"], ["voice", "Solo nota de voz"], ["text", "Solo mensaje escrito"]].map(([v, l]) => `<option value="${v}"${c.journey.welcome.format === v ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
          <div class="ag-two">
            <label class="field"><span>Opción 1 · Enfoque en profesionalización</span><textarea class="input" data-k="journey.welcome.text1" rows="9">${esc(c.journey.welcome.text1)}</textarea><button type="button" class="btn btn-ghost btn-sm" data-hear="journey.welcome.text1" style="margin-top:6px">▶️ Escuchar en voz</button></label>
            <label class="field"><span>Opción 2 · Enfoque en atención personalizada</span><textarea class="input" data-k="journey.welcome.text2" rows="9">${esc(c.journey.welcome.text2)}</textarea><button type="button" class="btn btn-ghost btn-sm" data-hear="journey.welcome.text2" style="margin-top:6px">▶️ Escuchar en voz</button></label>
          </div>
        </div>
        <div class="card mx-card" data-pane="recorrido" style="order:2;grid-column:1/-1"><h3><span class="ic">🎧</span>3 y 4 · Programa en dos audios + PDF</h3><p class="sub">Cuando el contacto quiere información (o ya contó en qué etapa está), el agente manda en este orden: audio de los módulos 1 al 5, audio de los módulos 6 al 10 y el PDF oficial. Después sigue con sus dudas. Los audios se generan una vez con la voz del agente y se reutilizan.</p>
          <div class="mx-opt"><div><b>Presentar el programa con los audios y el PDF</b><small>Si los guiones están vacíos, el agente explica por escrito.</small></div>${sw("agPOn", c.journey.program.enabled, 1)}</div>
          <div class="mx-row" style="flex-wrap:wrap;margin-bottom:10px"><button type="button" class="btn btn-primary btn-sm" id="agDraft">✨ Armar los guiones con lo que ya sabe</button><small class="muted">Toma la explicación de los módulos de sus lecciones y documentos, sin quitar contenido. Revisala antes de guardar.</small></div>
          <div class="ag-two">
            <label class="field"><span>Audio 1 · Módulos 1 al 5 <small class="muted" id="agDur1"></small></span><textarea class="input" data-k="journey.program.audio1" rows="9" placeholder="Te cuento cómo está armado el programa…">${esc(c.journey.program.audio1)}</textarea><button type="button" class="btn btn-ghost btn-sm" data-listen="1" style="margin-top:6px">▶️ Escuchar audio 1</button></label>
            <label class="field"><span>Audio 2 · Módulos 6 al 10 <small class="muted" id="agDur2"></small></span><textarea class="input" data-k="journey.program.audio2" rows="9" placeholder="Ahora los módulos del 6 al 10…">${esc(c.journey.program.audio2)}</textarea><button type="button" class="btn btn-ghost btn-sm" data-listen="2" style="margin-top:6px">▶️ Escuchar audio 2</button></label>
          </div>
          <h4 class="eyebrow" style="margin:16px 0 8px">📄 Programa de estudios en PDF</h4>
          <label class="field"><span>Después de los módulos 6 al 10</span><select class="input" data-k="journey.program.pdf">${[["offer", "Ofrecer el PDF: si lo quiere, se registra y un asesor se lo comparte"], ["send", "Mandar el PDF subido automáticamente"], ["off", "No ofrecer ni mandar el PDF"]].map(([v, l]) => `<option value="${v}"${c.journey.program.pdf === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
          <label class="field"><span>Mensaje que ofrece el PDF</span><textarea class="input" data-k="journey.program.offerText" rows="3">${esc(c.journey.program.offerText || "")}</textarea></label>
          <p class="hint" style="margin:0 0 8px">Si el contacto lo quiere, queda la etiqueta “pdf”, una tarea para el asesor y un aviso. Giselle nunca dice que ya lo mandó.</p>
          <div class="mx-rec" id="agPdfBox"><span class="muted">Cargando…</span></div>
        </div>
        <div class="card mx-card" data-pane="recorrido" style="order:2;grid-column:1/-1"><h3><span class="ic">💰</span>Al llegar a los costos</h3><p class="sub">Apenas Giselle da los precios, costos o formas de pago, el sistema manda este aviso y pasa la charla al equipo de ventas: la IA se pausa, queda la etiqueta “ventas”, una tarea para el asesor y un aviso al equipo.</p>
          <div class="mx-opt"><div><b>Pasar a ventas al dar los costos</b><small>Una sola vez por charla.</small></div>${sw("agSOn", c.journey.sales.enabled, 1)}</div>
          <div class="mx-opt"><div><b>Mandar el texto fijo de abajo</b><small>Apagado: Giselle avisa con sus palabras que lo contactará un asesor.</small></div>${sw("agSFix", !!c.journey.sales.fixed, 1)}</div>
          <label class="field"><span>Mensaje de transferencia (solo si el texto fijo está prendido)</span><textarea class="input" data-k="journey.sales.message" rows="3">${esc(c.journey.sales.message || "")}</textarea></label>
        </div>
        <div class="card mx-card" data-pane="recorrido" style="order:3"><h3><span class="ic">🔤</span>Pronunciación en los audios</h3><p class="sub">Cómo se dicen en voz alta algunas palabras. El texto escrito no cambia. ISSA se dice con las letras en inglés.</p>
          <label class="field"><span>Palabra = cómo se dice (una por línea)</span><textarea class="input" id="agSay" rows="4">${esc(Object.entries({"ISSA": "Ai Ess Ess Ei", "NCCA": "En Si Si Ei", "InnovaFit by": "InnovaFit bai", ...(c.voice.say || {})}).map(([k, v]) => k + " = " + v).join("\n"))}</textarea></label>
          <button type="button" class="btn btn-ghost btn-sm" id="agSayHear">▶️ Escuchar “InnovaFit by ISSA… NCCA”</button>
        </div>
        <div class="card mx-card" data-pane="recorrido" style="order:4"><h3><span class="ic">🧑</span>Cuando responde una persona</h3><p class="sub">Si alguien del equipo escribe en una charla, desde este panel o desde el WhatsApp del celular, la IA se apaga en esa charla para siempre: no responde, no hace seguimiento y se cancela lo que tenía pendiente.</p>
          <p class="hint" style="margin:0">Para que vuelva a atender, abrí la charla en la bandeja y tocá <b>Volver a encender la IA</b> (o elegí “Según reglas” en Ajustes).</p>
        </div>
        <div class="card mx-card" data-pane="probar" style="order:1;grid-column:1/-1"><h3><span class="ic">🧪</span>Probalo como si fueras un cliente</h3><p class="sub">Escribí o mandá un audio como si fueras un contacto. No se manda ni se guarda nada; usa los cambios sin guardar. Así le llegarían las respuestas al cliente.</p>
          <div class="mx-phone"><div class="scr" id="agScr"><div class="mx-empty" style="padding:20px">Ej: “Hola, ¿cuánto cuesta la certificación de entrenador personal?” o tocá 🎙️ y preguntalo con tu voz.</div></div></div>
          <div class="mx-row mx-clin" style="margin-top:10px"><button class="btn btn-ghost btn-sm mx-mic" id="agMic" title="Tocá para grabar y otra vez para mandar">🎙️</button><input class="input" id="agTry" placeholder="Mensaje de prueba" style="flex:1"><button class="btn btn-primary btn-sm" id="agGo">Probar</button></div>
        </div>
      </div>
      <div class="mx-savebar" id="agBar"><span>Tenés cambios sin guardar.</span><button class="btn btn-primary btn-sm" id="agSave">Guardar</button></div>`;

    const AG_AUD = {all: "Todos los contactos", new: "Solo contactos nuevos", leads: "Contactos que no son alumnos", students: "Solo alumnos", list: "Solo los números de tu lista", manual: "Solo las charlas donde la actives a mano"};
    const agTab = (t) => {
      S.agTab = t;
      $("agTabs").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
      $("agGrid").querySelectorAll("[data-pane]").forEach((el) => el.classList.toggle("ag-off", el.dataset.pane !== t));
    };
    $("agTabs").onclick = (e) => { const b = e.target.closest("button[data-t]"); if(b){ agTab(b.dataset.t); $("agTabs").scrollIntoView({block: "nearest", behavior: "smooth"}); } };
    agTab(S.agTab || "reglas");
    const agSum = () => {
      const row = (ok, t, d) => `<li class="${ok === "i" ? "i" : ok ? "y" : "n"}"><b>${ok === "i" ? "→" : ok ? "✓" : "✕"} ${t}</b>${d ? `<span>${d}</span>` : ""}</li>`;
      const q = (a) => (a || []).slice(0, 4).map((x) => "“" + esc(x) + "”").join(", ") + ((a || []).length > 4 ? "…" : "");
      const sc = c.schedule || {};
      const when = sc.mode === "always" ? "Las 24 h, todos los días" : (sc.mode === "inside" ? "Solo dentro de " : "Solo fuera de ") + esc(sc.from) + " a " + esc(sc.to) + " (" + (sc.days || []).map((d) => DAYS[d]).join(" ") + ")";
      $("agSum").innerHTML = [
        row(c.enabled, c.enabled ? "El agente está encendido" : "El agente está apagado", c.enabled ? "" : "No responde a nadie, salvo en las charlas puestas en “Siempre”."),
        row(c.skipStudents !== false, c.skipStudents !== false ? "No responde a alumnos" : "También responde a alumnos", ""),
        row(true, "Responde a: " + (AG_AUD[c.audience] || c.audience), c.audience === "new" && c.newSince ? "Que escribieron por primera vez desde el " + K().fmtDateTime(c.newSince) + "." : ""),
        c.aiOnly ? row(true, "Solo si el primer mensaje dice", q(c.aiPhrases) || "⚠️ No cargaste ninguna frase: así no responde a nadie.") : "",
        (c.teamPhrases || []).length ? row("i", "Deja al equipo las que empiezan con", q(c.teamPhrases)) : "",
        row(true, "Cuándo", when + " · espera " + (+c.delay || 0) + " s antes de contestar"),
        row(c.journey.welcome.enabled, "Bienvenida aprobada", c.journey.welcome.enabled ? ({"1": "Opción 1 (profesionalización)", "2": "Opción 2 (atención personalizada)", alternar: "Alterna la opción 1 y la 2"})[c.journey.welcome.option] + ({both: ", en nota de voz y por escrito.", voice: ", en nota de voz.", text: ", por escrito."})[c.journey.welcome.format] : "Giselle la dice con sus palabras, basándose en la bienvenida de referencia."),
        row(c.journey.program.enabled && !!(c.journey.program.audio1 || "").trim() && !!(c.journey.program.audio2 || "").trim(), "Programa en dos audios + PDF", c.journey.program.enabled ? ((c.journey.program.audio1 || "").trim() && (c.journey.program.audio2 || "").trim() ? "Audio módulos 1-5 → audio módulos 6-10 → " + ({offer: "ofrece el PDF (lo comparte un asesor).", send: "PDF oficial.", off: "sin PDF."})[c.journey.program.pdf] : "⚠️ Faltan los guiones de los audios (pestaña Recorrido).") : "Apagado: explica el programa con sus palabras y lo que sabe."),
        row("i", "Si responde una persona del equipo", "La IA se apaga en esa charla hasta que la vuelvan a encender."),
        row("i", "Pasa a un asesor y se apaga en esa charla si escriben", q(c.handoff) || "⚠️ No hay palabras cargadas."),
        row(c.nudge && c.nudge.enabled, "Seguimiento", c.nudge && c.nudge.enabled ? "Retoma la charla con contexto a las " + (c.nudge.hours || [3, 6, 20]).join(", ") + " h sin respuesta." : "Apagado."),
        row(c.journey.sales.enabled, "Al dar los costos", c.journey.sales.enabled ? (c.journey.sales.fixed ? "Manda el aviso fijo del asesor de ventas" : "Giselle avisa con sus palabras que lo contactará un asesor de ventas") + " y le pasa la charla al equipo comercial." : "Sigue respondiendo la IA."),
        row(c.voice && c.voice.mode !== "off", "Audios", ({off: "Responde solo con texto.", mirror: "Responde con audio cuando el contacto manda un audio.", always: "Responde siempre con nota de voz."})[c.voice && c.voice.mode] || ""),
        row(c.instagram, "Instagram", c.instagram ? "También responde los directos." : "No responde en Instagram."),
      ].join("");
    };
    agSum();
    ["input", "change", "click"].forEach((ev) => body.addEventListener(ev, () => setTimeout(agSum, 0)));
    const dirty = () => $("agBar").classList.add("show");
    const setK = (k, v) => { const p = k.split("."); let o = c; while(p.length > 1) o = o[p.shift()]; o[p[0]] = v; };
    body.querySelectorAll("[data-k]").forEach((el) => {
      el.addEventListener("input", () => {
        let v = el.value;
        if(el.hasAttribute("data-list")) v = v.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
      if(el.hasAttribute("data-lines")) v = v.split(/\n/).map((s) => s.trim()).filter(Boolean);
        else if(el.type === "number") v = +v;
        setK(el.dataset.k, v); dirty();
        if(el.dataset.k === "audience"){ $("agListF").hidden = v !== "list"; $("agNewHint").hidden = v !== "new"; }
        if(el.dataset.k === "schedule.mode") $("agHours").hidden = v === "always";
      });
    });
    $("agDays").onclick = (e) => {
      const b = e.target.closest("[data-d]"); if(!b) return;
      b.classList.toggle("on");
      c.schedule.days = [...$("agDays").querySelectorAll(".on")].map((x) => +x.dataset.d);
      dirty();
    };
    const bindSw = (id, key) => { $(id).onchange = (e) => { c[key] = e.target.checked; dirty(); }; };
    bindSw("agIg", "instagram"); bindSw("agTools", "tools"); bindSw("agNotify", "notify"); bindSw("agAiOnly", "aiOnly"); bindSw("agSkipStu", "skipStudents");
    // recorrido: bienvenida, programa, PDF y pronunciación
    const J = c.journey;
    $("agWOn").onchange = (e) => { J.welcome.enabled = e.target.checked; dirty(); };
    $("agPOn").onchange = (e) => { J.program.enabled = e.target.checked; dirty(); };
    $("agSOn").onchange = (e) => { J.sales.enabled = e.target.checked; dirty(); };
    $("agSFix").onchange = (e) => { J.sales.fixed = e.target.checked; dirty(); };
    const dur = (t) => { const s = Math.round(String(t || "").trim().split(/\s+/).filter(Boolean).length / 150 * 60); return s ? "· ~" + (s >= 60 ? Math.floor(s / 60) + " min " + (s % 60 ? s % 60 + " s" : "") : s + " s") : ""; };
    const paintDur = () => { $("agDur1").textContent = dur(J.program.audio1) + " (meta: 1 min)"; $("agDur2").textContent = dur(J.program.audio2) + " (meta: 1 min 40 s)"; };
    paintDur();
    body.querySelectorAll('[data-k^="journey.program.audio"]').forEach((el) => el.addEventListener("input", paintDur));
    const playB64 = (r) => { stopVoice(); player = new Audio("data:" + (r.mime || "audio/mpeg") + ";base64," + r.audio); player.play().catch(() => fail("No se pudo reproducir el audio.")); };
    $("agDraft").onclick = (e) => busy(e.currentTarget, async () => {
      if((J.program.audio1 || J.program.audio2) && !await K().confirmBox("Armar los guiones", "Reemplaza lo que hay escrito en los dos audios (no se guarda hasta que toques Guardar).")) return;
      try{
        const r = await post("/agent/program/draft");
        J.program.audio1 = r.audio1; J.program.audio2 = r.audio2;
        body.querySelector('[data-k="journey.program.audio1"]').value = r.audio1;
        body.querySelector('[data-k="journey.program.audio2"]').value = r.audio2;
        paintDur(); dirty(); ok("Guiones armados", "Revisalos, escuchalos y tocá Guardar.");
      }catch(err){ fail(err); }
    });
    body.querySelectorAll("[data-listen]").forEach((b) => b.onclick = (e) => { e.preventDefault(); busy(b, async () => {
      const text = J.program["audio" + b.dataset.listen];
      if(!String(text || "").trim()) return fail("Escribí primero el guion.");
      try{ playB64(await post("/agent/program/listen", {text, voice: c.voice})); }catch(err){ fail(err); }
    }); });
    body.querySelectorAll("[data-hear]").forEach((b) => b.onclick = (e) => { e.preventDefault(); busy(b, async () => {
      const text = String(b.dataset.hear.split(".").reduce((o, k) => o && o[k], c) || "").replace(/\*/g, "");
      try{ playB64(await post("/agent/voice-sample", {voice: c.voice, text})); }catch(err){ fail(err); }
    }); });
    $("agSay").addEventListener("input", (e) => {
      const say = {};
      e.target.value.split("\n").forEach((l) => { const i = l.indexOf("="); if(i > 0){ const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim(); if(k && v) say[k] = v; } });
      c.voice.say = say; dirty();
    });
    $("agSayHear").onclick = (e) => busy(e.currentTarget, async () => {
      try{ playB64(await post("/agent/voice-sample", {voice: c.voice, text: "¡Bienvenido a InnovaFit by ISSA! La certificación ISSA de entrenador personal, con acreditación NCCA."})); }catch(err){ fail(err); }
    });
    const paintPdf = async () => {
      const box = $("agPdfBox"); if(!box) return;
      let st = null;
      try{ st = await get("/agent/program"); }catch(err){ box.innerHTML = `<span class="err">${esc(errMsg(err))}</span>`; return; }
      if(!$("agPdfBox")) return;
      const a = (x, n) => x.ready ? `<audio controls preload="none" src="${esc(x.url)}"></audio><small class="muted">Audio ${n} listo para enviar</small>` : `<small class="muted">Audio ${n}: se genera al guardar el guion</small>`;
      box.innerHTML = `${st.pdf ? `<a class="btn btn-ghost btn-sm" href="${esc(st.pdf.url)}" target="_blank" rel="noopener">📄 ${esc(st.pdf.name)}</a><button type="button" class="mx-x" id="agPdfDel" title="Quitar PDF">✕</button>` : `<span class="muted" style="font-size:13px">${J.program.pdf === "send" ? "⚠️ Todavía no subiste el PDF: sin él, el agente manda solo los audios." : "Podés subir el PDF para tenerlo a mano (en modo “Ofrecer”, lo comparte el asesor)."}</span>`}
        <label class="btn btn-primary btn-sm" style="cursor:pointer">${st.pdf ? "Reemplazar PDF" : "📄 Subir PDF"}<input type="file" id="agPdfFile" accept="application/pdf,.pdf" hidden></label>
        <div style="flex-basis:100%;display:grid;gap:6px;margin-top:8px">${a(st.audio1, 1)}${a(st.audio2, 2)}</div>`;
      $("agPdfFile").onchange = async (e) => {
        const f = e.target.files[0]; if(!f) return;
        if(f.size > 30 * 1024 * 1024) return fail("El PDF pasa de 30 MB.");
        box.querySelector("label").textContent = "Subiendo…";
        try{ await upload("/agent/program/pdf?name=" + encodeURIComponent(f.name), new Blob([f], {type: "application/pdf"})); ok("PDF guardado", "El agente lo manda después de los dos audios."); }catch(err){ fail(err); }
        paintPdf();
      };
      if($("agPdfDel")) $("agPdfDel").onclick = async () => {
        if(!await K().confirmBox("Quitar PDF", "El agente deja de mandarlo hasta que subas otro.")) return;
        try{ await del("/agent/program/pdf"); paintPdf(); }catch(err){ fail(err); }
      };
    };
    paintPdf();
    $("agNudge").onchange = (e) => { c.nudge.enabled = e.target.checked; dirty(); };
    $("agNudgeHours").oninput = (e) => { c.nudge.hours = e.target.value.split(/[,\s]+/).map(Number).filter((n) => n >= 1 && n <= 22); dirty(); };
    $("agNudgeProofs").onchange = (e) => { c.nudge.proofs = e.target.checked; dirty(); };
    paintProofs();
    if($("pfSave")) $("pfSave").onclick = (e) => busy(e.currentTarget, async () => {
      const person = $("pfPerson").value.trim(), quote = $("pfQuote").value.trim(), file = $("pfFile").files[0];
      if(!person) return fail("Escribí quién es.");
      if(!file && !quote) return fail("Subí un archivo o escribí lo que dijo.");
      if(file && file.size > 16 * 1024 * 1024) return fail("El archivo pasa de 16 MB (el límite de WhatsApp).");
      const fd = new FormData();
      fd.append("person", person); fd.append("city", $("pfCity").value.trim()); fd.append("profile", $("pfProfile").value.trim()); fd.append("quote", quote);
      fd.append("kind", !file ? "texto" : /^video\//.test(file.type) ? "video" : /^image\//.test(file.type) ? "image" : "audio");
      fd.append("active", "true"); fd.append("sends", "0");
      if(file) fd.append("file", file);
      try{
        await pb.collection("wa_proofs").create(fd);
        ["pfPerson", "pfCity", "pfProfile", "pfQuote", "pfFile"].forEach((id) => { $(id).value = ""; });
        ok("Testimonio guardado", "El agente ya lo puede usar."); paintProofs();
      }catch(err){ fail(err); }
    });
    $("agOn").onchange = async (e) => {
      c.enabled = e.target.checked;
      try{ c = await put("/agent", c); ok(c.enabled ? "Agente encendido" : "Agente apagado"); renderAgent(body); }
      catch(err){ e.target.checked = !c.enabled; c.enabled = !c.enabled; fail(err); }
    };
    $("agSave").onclick = (e) => busy(e.currentTarget, async () => {
      try{ c = await put("/agent", c); $("agBar").classList.remove("show"); ok("Guardado", "El agente ya usa las reglas nuevas."); setTimeout(paintPdf, 25000); }catch(err){ fail(err); }
    });
    // probador: texto o audio; si el agente respondería con voz, se ve y se escucha la nota de voz
    const scr = $("agScr");
    const history = [];
    let tryState = {};
    const bubbleIn = (r) => {
      if(r.state) tryState = r.state;
      if(r.welcome){
        const w = r.welcome, tag = `<span class="meta">Bienvenida aprobada · opción ${esc(w.option)}</span>`;
        if(w.format === "voice" || w.format === "both") scr.insertAdjacentHTML("beforeend", `<div class="mx-b in mx-vn">${w.audio ? `<audio controls src="data:${esc(w.audioMime || "audio/mpeg")};base64,${w.audio}"></audio>` : `<small class="err">${esc(w.voiceError || "No se pudo generar el audio.")}</small>`}<details><summary class="muted">Lo que dice</summary>${esc(w.text)}</details>${tag}</div>`);
        if(w.format !== "voice") scr.insertAdjacentHTML("beforeend", `<div class="mx-b in" style="white-space:pre-line">${esc(w.text)}${tag}</div>`);
        history.push({role: "assistant", content: w.text});
      }
      if(r.program){
        const p = r.program;
        [1, 2].forEach((n) => { const a = p["audio" + n] || {}; scr.insertAdjacentHTML("beforeend", `<div class="mx-b in mx-vn">${a.url ? `<audio controls preload="none" src="${esc(a.url)}"></audio>` : `<small class="err">${esc(a.error || "Audio sin generar")}</small>`}<details><summary class="muted">Módulos ${n === 1 ? "1 al 5" : "6 al 10"}${a.seconds ? " · ~" + a.seconds + " s" : ""}</summary>${esc(a.text || "")}</details><span class="meta">🎧 Audio ${n} del programa</span></div>`); });
        if(p.offer) scr.insertAdjacentHTML("beforeend", `<div class="mx-b in">${esc(p.offer)}<span class="meta">📄 Ofrece el PDF (después de los módulos 6 al 10)</span></div>`);
        else if(p.pdf) scr.insertAdjacentHTML("beforeend", `<div class="mx-b in"><a href="${esc(p.pdf.url)}" target="_blank" rel="noopener">📄 ${esc(p.pdf.name)}</a><span class="meta">PDF oficial (después de los audios)</span></div>`);
        history.push({role: "assistant", content: "[Le mandé el audio de los módulos 1 al 5, el de los módulos 6 al 10" + (p.pdf ? " y el PDF oficial" : "") + ".]" + (p.offer ? "\n" + p.offer : "")});
      }
      const tail = () => {
        if(r.pdfRequest) scr.insertAdjacentHTML("beforeend", `<div class="mx-b in"><i class="muted">📄 Solicitud del PDF registrada: tarea y aviso para un asesor.</i></div>`);
        if(r.sales && r.sales.message){ scr.insertAdjacentHTML("beforeend", `<div class="mx-b in">${esc(r.sales.message)}<span class="meta">💰 Aviso de ventas · la charla pasa al equipo comercial (la IA se pausa)</span></div>`); history.push({role: "assistant", content: r.sales.message}); }
        else if(r.sales){ scr.insertAdjacentHTML("beforeend", `<div class="mx-empty" style="padding:6px">💰 La charla pasa al equipo de ventas (la IA se pausa)</div>`); }
      };
      if(!r.reply){ if(!r.welcome && !r.program) scr.insertAdjacentHTML("beforeend", `<div class="mx-b in"><i class='muted'>(no respondería)</i></div>`); tail(); return; }
      const meta = `<span class="meta">${esc(r.provider || "")}${r.voiceEngine ? " · voz " + esc(r.voiceEngine) : ""}</span>`;
      if(r.voice){
        scr.insertAdjacentHTML("beforeend", `<div class="mx-b in mx-vn"><audio controls src="${r.audio ? "data:" + (r.audioMime || "audio/mpeg") + ";base64," + r.audio : ""}"></audio>
          ${r.audio ? "" : `<small class="err">${esc(r.voiceError || "No se pudo generar el audio.")}</small>`}
          <details><summary class="muted">Lo que dice</summary>${esc(r.reply)}</details>${meta}</div>`);
        if(r.audio){ stopVoice(); player = scr.lastElementChild.querySelector("audio"); player.play().catch(() => {}); }
        if(r.alsoText) scr.insertAdjacentHTML("beforeend", `<div class="mx-b in">${esc(r.alsoText)}</div>`);
      }else (r.parts && r.parts.length ? r.parts : [r.reply]).forEach((p, i, all) => scr.insertAdjacentHTML("beforeend", `<div class="mx-b in">${esc(p)}${i === all.length - 1 ? meta : i === 0 && all.length > 1 ? `<span class="meta">${all.length} mensajes · 5 s entre cada uno</span>` : ""}</div>`));
      history.push({role: "assistant", content: r.reply});
      tail();
    };
    const ask = (text, heardAudio) => busy($("agGo"), async () => {
      const wait = document.createElement("div");
      wait.className = "mx-b in"; wait.innerHTML = '<span class="spinner" style="display:inline-block;width:14px;height:14px"></span>';
      scr.appendChild(wait); scr.scrollTop = scr.scrollHeight;
      try{
        const r = await post("/agent/test", {text, cfg: c, audio: !!heardAudio, history: history.slice(-10), state: tryState});
        wait.remove();
        history.push({role: "user", content: text});
        bubbleIn(r);
      }catch(err){ wait.innerHTML = `<span class="err">${esc(errMsg(err))}</span>`; }
      scr.scrollTop = scr.scrollHeight;
    });
    const tryIt = () => {
      const text = $("agTry").value.trim(); if(!text) return;
      scr.querySelector(".mx-empty")?.remove();
      scr.insertAdjacentHTML("beforeend", `<div class="mx-b out" style="align-self:flex-end">${esc(text)}</div>`);
      $("agTry").value = "";
      ask(text, false);
    };
    $("agGo").onclick = tryIt;
    $("agTry").onkeydown = (e) => { if(e.key === "Enter") tryIt(); };
    $("agMic").onclick = async () => {
      if(S.agRec){ S.agRec.stop(); return; }
      stopVoice();
      const rec = await startRecording((s) => { $("agMic").textContent = "⏹ " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }, 180);
      if(!rec) return;
      S.agRec = rec; $("agMic").classList.add("on");
      const {blob, sec} = await rec.done;
      S.agRec = null;
      if(!$("agMic")) return;
      $("agMic").classList.remove("on"); $("agMic").textContent = "🎙️";
      if(!blob || sec < 1) return;
      scr.querySelector(".mx-empty")?.remove();
      scr.insertAdjacentHTML("beforeend", `<div class="mx-b out mx-vn" style="align-self:flex-end"><audio controls src="${URL.createObjectURL(blob)}"></audio><span class="meta">transcribiendo…</span></div>`);
      const meta = scr.lastElementChild.querySelector(".meta");
      try{
        const {text} = await upload("/agent/transcribe", blob);
        meta.textContent = "🎤 “" + text + "”";
        ask(text, true);
      }catch(err){ meta.innerHTML = `<span class="err">${esc(errMsg(err))}</span>`; }
    };
    const pickVoice = async (v) => {
      c.voice.voiceId = v.id; c.voice.voiceName = v.name;
      $("agVoiceName").textContent = v.name;
      const sel = $("agMyVoice"); if(sel && sel.value !== v.id) sel.value = [...sel.options].some((o) => o.value === v.id) ? v.id : "";
      try{ c = await put("/agent", c); $("agBar").classList.remove("show"); ok("Voz elegida: " + v.name, "El agente ya habla con esta voz."); }catch(err){ dirty(); fail(err); }
    };
    $("agVoices").onclick = () => voicePicker(c.voice.voiceId, pickVoice);

    // tus voces de ElevenLabs (las mismas que ve Mi clon, incluida tu voz clonada si tenés)
    let myVoices = [];
    get("/clone/voices").then((vs) => {
      myVoices = vs;
      const sel = $("agMyVoice"); if(!sel) return;
      const cat = {cloned: "Tu voz clonada", professional: "Clonada profesional", generated: "Diseñada", premade: "De ElevenLabs"};
      sel.innerHTML = `<option value="">${vs.length ? "Elegí una de tus voces…" : "No tenés voces guardadas en tu cuenta"}</option>` +
        vs.map((v) => `<option value="${esc(v.id)}"${v.id === c.voice.voiceId ? " selected" : ""}>${esc(v.name)}${cat[v.category] ? " · " + cat[v.category] : ""}</option>`).join("");
      $("agMyPlay").disabled = !(vs.find((v) => v.id === sel.value) || {}).play;
    }).catch((err) => {
      const sel = $("agMyVoice"); if(!sel) return;
      sel.innerHTML = `<option value="">${err.status === 409 ? "Cargá la clave de ElevenLabs en Conexión" : esc(errMsg(err))}</option>`;
      sel.disabled = true;
    });
    $("agMyVoice").onchange = (e) => {
      const v = myVoices.find((x) => x.id === e.target.value);
      $("agMyPlay").disabled = !(v && v.play);
      if(v) pickVoice({id: v.id, name: v.name});
    };
    $("agMyPlay").onclick = () => {
      const v = myVoices.find((x) => x.id === $("agMyVoice").value); if(!v || !v.play) return;
      stopVoice(); player = new Audio(v.play); player.play().catch(() => fail("No se pudo reproducir la muestra."));
    };

    // copia de seguridad
    $("agExport").onclick = (e) => busy(e.currentTarget, async () => {
      try{
        const r = await fetch("/api/msg/agent/export", {headers: {Authorization: pb.authStore.token || ""}});
        if(!r.ok){ const d = await r.json().catch(() => ({})); throw new Error(d.message || "Error " + r.status); }
        const name = (/filename="([^"]+)"/.exec(r.headers.get("content-disposition") || "") || [])[1] || "agente-innovafit.txt";
        const url = URL.createObjectURL(await r.blob());
        const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        ok("Copia descargada", name);
      }catch(err){ fail(err); }
    });

    // entrevista
    const qz = {cur: null};
    const qzBox = $("qzBox");
    const qzAsk = async () => {
      qzBox.innerHTML = '<p class="muted" style="margin:0"><span class="spinner" style="display:inline-block;width:14px;height:14px;vertical-align:-2px"></span> Pensando una pregunta de cliente…</p>';
      try{ qz.cur = await post("/agent/quiz"); }catch(err){ qzBox.innerHTML = `<p class="error-msg">${esc(errMsg(err))}</p><button class="btn btn-primary btn-sm" id="qzGo">Intentar de nuevo</button>`; $("qzGo").onclick = qzAsk; return; }
      const q = qz.cur;
      qzBox.innerHTML = `<div class="mx-qz">
          <div class="mx-qz-h"><span class="badge">${esc(q.topic)}</span>${q.why ? `<small class="muted">${esc(q.why)}</small>` : ""}</div>
          <div class="mx-qz-q"><span>👤 Un cliente escribe</span><p>${esc(q.question)}</p></div>
          <div class="mx-qz-a"><span>🤖 Hoy el agente respondería</span><p>${q.current ? esc(q.current) : `<i class="muted">${esc(q.currentError || "(no respondería nada)")}</i>`}</p></div>
          <div class="mx-row" style="flex-wrap:wrap;margin-top:12px">
            ${q.current ? '<button class="btn btn-ghost btn-sm" id="qzOk">✅ Está bien así</button>' : ""}
            <button class="btn btn-primary btn-sm mx-recbtn" id="qzRec"><span class="dot"></span><span id="qzRecL">🎙️ Explicale con un audio</span></button>
            <button class="btn btn-ghost btn-sm" id="qzNext">🔀 Otra pregunta</button>
          </div>
          <details class="mx-teach-text"><summary>✍️ O escribí cómo debería responder</summary>
            <textarea class="input" id="qzText" rows="3" placeholder="Ej: Decile que sí hay meses sin intereses, hasta 6 con tarjeta de crédito, y pedile su correo para mandarle el link."></textarea>
            <button class="btn btn-ghost btn-sm" id="qzSend" style="margin-top:8px">Enseñar</button></details>
          <span class="muted" id="qzState" style="font-size:13px"></span></div>`;
      const state = (t) => { if($("qzState")) $("qzState").textContent = t || ""; };
      const teach = async (body) => {
        state("Guardando la lección…");
        try{
          const l = await post("/agent/quiz/answer", {question: q.question, current: q.current, ...body});
          ok("Aprendió: " + l.title, "Vamos con otra pregunta.");
          paintLessons("agent");
          qzAsk();
        }catch(err){ state(""); fail(err); }
      };
      if($("qzOk")) $("qzOk").onclick = (e) => busy(e.currentTarget, () => teach({approved: true}));
      $("qzNext").onclick = qzAsk;
      $("qzSend").onclick = (e) => busy(e.currentTarget, async () => {
        const t = $("qzText").value.trim(); if(t.length < 3) return fail("Escribí cómo debería responder.");
        await teach({answer: t});
      });
      $("qzRec").onclick = async () => {
        if(S.qzRec){ S.qzRec.stop(); return; }
        stopVoice();
        const rec = await startRecording((s) => { if($("qzRecL")) $("qzRecL").textContent = "⏹ Detener y enseñar · " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }, 300);
        if(!rec) return;
        S.qzRec = rec; $("qzRec").classList.add("on");
        const {blob, sec} = await rec.done;
        S.qzRec = null;
        if(!$("qzRec") || qz.cur !== q) return;
        $("qzRec").classList.remove("on"); $("qzRecL").textContent = "🎙️ Explicale con un audio";
        if(!blob || sec < 1.5){ if(blob) state("El audio quedó muy corto."); return; }
        state("Escuchando…");
        try{
          const {text} = await upload("/agent/transcribe", blob);
          state("🎤 “" + text + "”");
          await teach({answer: text, source: "audio"});
        }catch(err){ state(""); fail(err); }
      };
    };
    $("qzGo").onclick = qzAsk;
    $("agHear").onclick = (e) => busy(e.currentTarget, async () => {
      try{
        const r = await post("/agent/voice-sample", {voice: c.voice});
        stopVoice(); player = new Audio("data:" + r.mime + ";base64," + r.audio); player.play().catch(() => {});
        ok("Voz: " + r.engine);
      }catch(err){ fail(err); }
    });

    // entrenamiento y documentos
    bindTraining("agent");
    const paintAgDocs = async () => {
      const box = $("agDocs"); if(!box) return;
      const docs = (await get("/clone/docs").catch(() => [])).filter((d) => d.share_agent && d.active);
      box.innerHTML = docs.map((d) => `<div><span>${d.kind === "pdf" ? "📕" : d.kind === "docx" ? "📘" : "📄"} ${esc(d.name)}<br><small>${d.chars.toLocaleString("es-MX")} caracteres</small></span><button class="btn btn-ghost btn-sm" data-unshare="${d.id}">Quitar</button></div>`).join("")
        || '<small class="muted">Ninguno. Subí la lista de precios, el temario o las preguntas frecuentes y el agente los consulta para responder.</small>';
      box.onclick = async (e) => {
        const b = e.target.closest("[data-unshare]"); if(!b) return;
        try{ await patch("/clone/docs/" + b.dataset.unshare, {share_agent: false}); ok("El agente ya no consulta ese documento", "Sigue en el Cerebro de tu clon."); paintAgDocs(); }catch(err){ fail(err); }
      };
    };
    paintAgDocs();
    $("agDocFile").onchange = async (e) => {
      const files = [...e.target.files]; e.target.value = "";
      for(const f of files){
        if(f.size > 30 * 1024 * 1024){ fail(f.name + ": pesa más de 30 MB."); continue; }
        $("agDocState").textContent = "Leyendo " + f.name + "…";
        try{ const d = await upload("/clone/docs?agent=1", f, {"x-file-name": encodeURIComponent(f.name)}); ok("📄 " + d.name, "El agente ya lo consulta."); }
        catch(err){ fail(f.name + ": " + errMsg(err)); }
      }
      $("agDocState").textContent = "";
      paintAgDocs();
    };
  }

  /* =====================================================
     FLUJOS
     ===================================================== */
  const STEP = {
    filter: ["🔎", "Filtro", "Sigue solo si se cumple una condición"],
    wait: ["⏳", "Esperar", "Pausa antes del próximo paso"],
    send: ["💬", "Mandar mensaje", "Texto fijo (con {nombre}, {mensaje})"],
    ai_reply: ["✨", "Responder con IA", "El agente escribe con una indicación"],
    tag: ["🏷️", "Etiquetar", "Suma etiquetas a la charla"],
    assign: ["👤", "Asignar", "La charla pasa a alguien del equipo"],
    notify: ["🔔", "Avisar al equipo", "Aviso en el panel y al celular"],
    ai_mode: ["🤖", "Modo de la IA", "Prende o apaga la IA en la charla"],
    lead: ["⭐", "Marcar interés", "Anota la certificación y la etiqueta lead"],
    close: ["✅", "Resolver", "Marca la charla como resuelta"],
  };
  const TRIGGER = {any: "Cualquier mensaje", first_message: "El primer mensaje de un contacto", keyword: "Un mensaje con palabras clave"};
  const PRESETS = [
    {name: "Bienvenida", description: "Saluda a cada contacto nuevo y avisa al equipo.", enabled: false, trigger: {type: "first_message", platform: "any"},
      steps: [{type: "send", text: "¡Hola {nombre}! 👋 Gracias por escribir a InnovaFit. Contanos qué certificación te interesa y te pasamos toda la info."}, {type: "notify", title: "Contacto nuevo: {nombre_completo}", text: "{mensaje}"}]},
    {name: "Precio y promo", description: "Si preguntan precio, responde la IA con la promo vigente y etiqueta.", enabled: false, trigger: {type: "keyword", keywords: ["precio", "costo", "cuánto", "promo", "descuento"], platform: "any"},
      steps: [{type: "tag", tags: "precio"}, {type: "ai_reply", instruction: "Respondé el precio con la promoción vigente y preguntá qué certificación le interesa."}]},
    {name: "Fuera de horario", description: "Fuera del horario, avisa cuándo responde un asesor.", enabled: false, trigger: {type: "any", platform: "whatsapp", once: false},
      steps: [{type: "filter", field: "time", op: "outside", from: "09:00", to: "19:00", days: [1, 2, 3, 4, 5]}, {type: "send", text: "¡Gracias por escribir, {nombre}! Nuestros asesores responden de lunes a viernes de 9 a 19 h. Mientras tanto, contanos en qué te ayudamos."}]},
  ];

  async function renderFlows(body){
    const flows = await get("/flows");
    body.innerHTML = `
      <div class="toolbar"><p class="muted" style="margin:0;flex:1">Automatizaciones que corren con cada mensaje que entra: saludar, etiquetar, avisar, responder con IA…</p>
        <button class="btn btn-ghost btn-sm" id="flTpl">Desde una plantilla</button><button class="btn btn-primary btn-sm" id="flNew">+ Nuevo flujo</button></div>
      <div class="mx-flows stagger">${flows.length ? flows.map((f) => `
        <div class="card mx-flow spot">
          <div class="top"><div><h3>${esc(f.name)}</h3><p>${esc(TRIGGER[(f.trigger || {}).type] || "Cualquier mensaje")}${(f.trigger || {}).type === "keyword" ? ": " + esc(((f.trigger || {}).keywords || []).join(", ")) : ""}</p></div>${sw("fl_" + f.id, f.enabled, 1)}</div>
          ${f.description ? `<p>${esc(f.description)}</p>` : ""}
          <div class="mx-chain">${(f.steps || []).map((s, i) => `${i ? "<i>→</i>" : ""}<span>${STEP[s.type] ? STEP[s.type][0] + " " + STEP[s.type][1] : esc(s.type)}</span>`).join("") || '<span>Sin pasos</span>'}</div>
          <div class="mx-row" style="justify-content:space-between"><small class="muted">${f.runs || 0} ejecuciones${f.last_run ? " · última " + shortTime(f.last_run) : ""}</small>
            <span class="mx-row"><button class="btn btn-ghost btn-sm" data-runs="${f.id}">Historial</button><button class="btn btn-ghost btn-sm" data-edit="${f.id}">Editar</button></span></div>
        </div>`).join("") : `<div class="card mx-setup" style="grid-column:1/-1"><h2>Sin flujos todavía</h2><p>Empezá con una plantilla: bienvenida, precio y promo, o fuera de horario.</p></div>`}</div>`;
    K().stagger(body);
    $("flNew").onclick = () => editFlow({name: "", enabled: false, trigger: {type: "any", platform: "any"}, steps: []}, body);
    $("flTpl").onclick = () => K().openModal(`<h2>Elegí una plantilla</h2><div style="display:grid;gap:10px">${PRESETS.map((p, i) => `<button class="mx-link" data-p="${i}" style="text-align:left;cursor:pointer;color:inherit"><b>${esc(p.name)}</b><small>${esc(p.description)}</small></button>`).join("")}</div>`,
      (m) => { m.onclick = (e) => { const b = e.target.closest("[data-p]"); if(b){ K().closeModal(); editFlow(JSON.parse(JSON.stringify(PRESETS[+b.dataset.p])), body); } }; });
    body.querySelectorAll("[id^=fl_]").forEach((el) => {
      el.onchange = async () => { try{ await patch("/flows/" + el.id.slice(3), {enabled: el.checked}); ok(el.checked ? "Flujo activado" : "Flujo pausado"); }catch(err){ el.checked = !el.checked; fail(err); } };
    });
    body.onclick = async (e) => {
      const ed = e.target.closest("[data-edit]");
      if(ed) return editFlow(flows.find((f) => f.id === ed.dataset.edit), body);
      const rn = e.target.closest("[data-runs]");
      if(rn){
        const runs = await get("/flows/" + rn.dataset.runs + "/runs").catch((err) => { fail(err); return null; });
        if(!runs) return;
        K().openModal(`<h2>Historial</h2><div class="mx-log">${runs.length ? runs.map((r) => `<div><b>${esc(r.who || "Contacto")}</b> · <span class="badge ${r.status === "done" ? "good" : r.status === "failed" ? "bad" : "hot"}">${esc(r.status)}</span> <small class="muted">${K().fmtDateTime(r.created)}</small>
          <div class="muted" style="margin-top:4px;font-size:12.5px">${(r.log || []).map((l) => esc(l.note || l.error || l.type || "")).filter(Boolean).join(" → ")}</div></div>`).join("") : '<p class="muted">Todavía no corrió.</p>'}</div>
          <div class="modal-actions"><button class="btn btn-ghost" data-close>Cerrar</button></div>`);
      }
    };
  }

  function editFlow(f, body){
    const st = JSON.parse(JSON.stringify(f));
    st.trigger = {type: "any", platform: "any", ...(st.trigger || {})};
    st.steps = st.steps || [];
    const team = S.team || [];
    const userSel = (v, k) => `<select class="input" data-s="${k}"><option value="">${k === "user" ? "Admins" : "Elegí"}</option>${team.map((u) => `<option value="${u.id}"${v === u.id ? " selected" : ""}>${esc(u.name || u.email)}</option>`).join("")}</select>`;
    const fields = (s) => {
      switch(s.type){
        case "filter": return `<div class="mx-row"><select class="input" data-s="field">${[["text", "El mensaje"], ["contact", "El contacto"], ["time", "La hora"], ["tag", "Las etiquetas"], ["first", "Es el primer mensaje"], ["platform", "El canal"]].map(([v, l]) => `<option value="${v}"${s.field === v ? " selected" : ""}>${l}</option>`).join("")}</select>
          ${s.field === "contact" ? `<select class="input" data-s="op">${[["new", "es nuevo (ni alumno ni lead)"], ["student", "es alumno"], ["lead", "es lead de promo"]].map(([v, l]) => `<option value="${v}"${s.op === v ? " selected" : ""}>${l}</option>`).join("")}</select>`
          : s.field === "time" ? `<select class="input" data-s="op"><option value="inside"${s.op !== "outside" ? " selected" : ""}>dentro de</option><option value="outside"${s.op === "outside" ? " selected" : ""}>fuera de</option></select><input class="input" type="time" data-s="from" value="${esc(s.from || "09:00")}"><input class="input" type="time" data-s="to" value="${esc(s.to || "19:00")}">`
          : s.field === "first" ? `<select class="input" data-s="op"><option value="yes">sí</option><option value="no"${s.op === "no" ? " selected" : ""}>no</option></select>`
          : s.field === "platform" ? `<select class="input" data-s="value"><option value="whatsapp">WhatsApp</option><option value="instagram"${s.value === "instagram" ? " selected" : ""}>Instagram</option></select>`
          : s.field === "tag" ? `<select class="input" data-s="op"><option value="has">tiene</option><option value="not_has"${s.op === "not_has" ? " selected" : ""}>no tiene</option></select><input class="input" data-s="value" value="${esc(s.value || "")}" placeholder="etiqueta">`
          : `<select class="input" data-s="op"><option value="contains">contiene</option><option value="not_contains"${s.op === "not_contains" ? " selected" : ""}>no contiene</option></select><input class="input" data-s="value" value="${esc(s.value || "")}" placeholder="palabras, separadas por coma">`}</div>`;
        case "wait": return `<div class="mx-row"><input class="input" type="number" min="1" data-s="minutes" value="${+s.minutes || 5}" style="max-width:120px"><span class="muted">minutos</span></div>`;
        case "send": return `<textarea class="input" data-s="text" rows="3" placeholder="¡Hola {nombre}! …">${esc(s.text || "")}</textarea><small class="muted">Variables: {nombre} {nombre_completo} {telefono} {mensaje}</small>`;
        case "ai_reply": return `<input class="input" data-s="instruction" value="${esc(s.instruction || "")}" placeholder="Indicación opcional para la IA">`;
        case "tag": return `<input class="input" data-s="tags" value="${esc(s.tags || "")}" placeholder="etiquetas, separadas por coma">`;
        case "assign": return userSel(s.user, "user");
        case "notify": return `<input class="input" data-s="title" value="${esc(s.title || "")}" placeholder="Título (opcional)"><input class="input" data-s="text" value="${esc(s.text || "")}" placeholder="Texto (por defecto, el mensaje)">${userSel(s.user, "user")}`;
        case "ai_mode": return `<select class="input" data-s="mode">${[["on", "IA siempre"], ["auto", "Según reglas"], ["off", "IA apagada"]].map(([v, l]) => `<option value="${v}"${s.mode === v ? " selected" : ""}>${l}</option>`).join("")}</select>`;
        case "lead": return `<input class="input" data-s="program" value="${esc(s.program || "")}" placeholder="Certificación de interés (opcional)">`;
        default: return "";
      }
    };
    K().openModal(`<h2>${f.id ? "Editar flujo" : "Nuevo flujo"}</h2>
      <label class="field"><span>Nombre</span><input class="input" id="fName" value="${esc(st.name)}" placeholder="Ej: Bienvenida"></label>
      <label class="field"><span>Descripción</span><input class="input" id="fDesc" value="${esc(st.description || "")}"></label>
      <div class="mx-card card" style="padding:14px;margin-bottom:12px"><b style="font-size:13.5px">Se dispara con</b>
        <div class="mx-row" style="margin-top:8px"><select class="input" id="fTrig">${Object.entries(TRIGGER).map(([v, l]) => `<option value="${v}"${st.trigger.type === v ? " selected" : ""}>${l}</option>`).join("")}</select>
        <select class="input" id="fPlat">${[["any", "WhatsApp e Instagram"], ["whatsapp", "Solo WhatsApp"], ["instagram", "Solo Instagram"]].map(([v, l]) => `<option value="${v}"${st.trigger.platform === v ? " selected" : ""}>${l}</option>`).join("")}</select></div>
        <input class="input" id="fKw" style="margin-top:8px" value="${esc((st.trigger.keywords || []).join(", "))}" placeholder="Palabras clave, separadas por coma" ${st.trigger.type === "keyword" ? "" : "hidden"}>
        <label class="check" style="margin-top:10px"><input type="checkbox" id="fOnce"${st.trigger.once ? " checked" : ""}> Solo una vez por contacto</label></div>
      <b style="font-size:13.5px">Pasos</b>
      <div class="mx-fsteps" id="fSteps"></div>
      <div class="mx-row"><select class="input" id="fAdd" style="flex:1"><option value="">+ Agregar paso…</option>${Object.entries(STEP).map(([k, v]) => `<option value="${k}">${v[0]} ${v[1]} — ${v[2]}</option>`).join("")}</select></div>
      <div class="modal-actions">${f.id ? '<button class="btn btn-danger" id="fDel" style="margin-right:auto">Eliminar</button>' : ""}<button class="btn btn-ghost" data-close>Cancelar</button><button class="btn btn-primary" id="fSave">Guardar</button></div>`,
      (m) => {
        const paint = () => {
          $("fSteps").innerHTML = st.steps.map((s, i) => `<div class="mx-fstep" data-i="${i}"><span class="num">${i + 1}</span>
            <div class="body"><b>${STEP[s.type] ? STEP[s.type][0] + " " + STEP[s.type][1] : esc(s.type)}</b>${fields(s)}</div>
            <div class="ctl"><button data-up ${i ? "" : "disabled"} aria-label="Subir">▲</button><button data-dn ${i < st.steps.length - 1 ? "" : "disabled"} aria-label="Bajar">▼</button><button data-x aria-label="Quitar">✕</button></div></div>`).join("") || '<p class="muted" style="margin:0">Agregá al menos un paso.</p>';
        };
        paint();
        $("fSteps").oninput = $("fSteps").onchange = (e) => {
          const row = e.target.closest("[data-i]"), k = e.target.dataset.s; if(!row || !k) return;
          const s = st.steps[+row.dataset.i];
          s[k] = e.target.type === "number" ? +e.target.value : e.target.value;
          if(k === "field" && e.type === "change"){ delete s.op; delete s.value; paint(); }
        };
        $("fSteps").onclick = (e) => {
          const row = e.target.closest("[data-i]"); if(!row) return;
          const i = +row.dataset.i;
          if(e.target.closest("[data-x]")) st.steps.splice(i, 1);
          else if(e.target.closest("[data-up]")) [st.steps[i - 1], st.steps[i]] = [st.steps[i], st.steps[i - 1]];
          else if(e.target.closest("[data-dn]")) [st.steps[i + 1], st.steps[i]] = [st.steps[i], st.steps[i + 1]];
          else return;
          paint();
        };
        $("fAdd").onchange = (e) => {
          const t = e.target.value; if(!t) return;
          st.steps.push(t === "filter" ? {type: t, field: "text", op: "contains", value: ""} : t === "wait" ? {type: t, minutes: 5} : t === "ai_mode" ? {type: t, mode: "on"} : {type: t});
          e.target.value = ""; paint();
        };
        $("fTrig").onchange = (e) => { $("fKw").hidden = e.target.value !== "keyword"; };
        $("fSave").onclick = (e) => busy(e.currentTarget, async () => {
          const data = {
            name: $("fName").value.trim() || "Flujo sin nombre", description: $("fDesc").value.trim(), enabled: st.enabled,
            trigger: {type: $("fTrig").value, platform: $("fPlat").value, once: $("fOnce").checked, keywords: $("fKw").value.split(",").map((s) => s.trim()).filter(Boolean)},
            steps: st.steps,
          };
          if(!data.steps.length) return fail("Agregá al menos un paso.");
          try{ f.id ? await patch("/flows/" + f.id, data) : await post("/flows", data); K().closeModal(); ok("Flujo guardado", data.enabled ? "" : "Activalo con el interruptor cuando quieras."); renderFlows(body); }
          catch(err){ fail(err); }
        });
        const d = $("fDel");
        if(d) d.onclick = async () => {
          if(!(await K().confirmBox("Eliminar flujo", "Se borra “" + (f.name || "") + "”. Lo que ya corrió no se deshace."))) return;
          try{ await del("/flows/" + f.id); ok("Flujo eliminado"); renderFlows(body); }catch(err){ fail(err); }
        };
      }, true);
  }

  /* =====================================================
     AVISOS Y DIFUSIÓN
     ===================================================== */
  const TPL_ST = {APPROVED: ["Aprobada", "good"], PENDING: ["En revisión de Meta", "hot"], REJECTED: ["Rechazada", "bad"], PAUSED: ["Pausada", "bad"], DISABLED: ["Desactivada", "bad"]};
  const LEAD_ST = [["", "Todos los estados"], ["nuevo", "Nuevos"], ["contactado", "Contactados"], ["en_checkout", "En checkout (sin pagar)"], ["pagado", "Pagados"], ["descartado", "Descartados"]];
  const INS_ST = [["", "Todos los estados"], ["nuevo", "Nuevas"], ["contactado", "Contactadas"], ["por_validar", "Por validar"], ["pagado", "Pagadas"], ["acceso", "Con acceso"]];

  // Alertas al WhatsApp del equipo: un cliente pidió precio y hay que atenderlo
  function alertsCard(al){
    const c = al.cfg;
    return `<div class="card mx-card" style="margin-bottom:18px"><div class="mx-opt" style="border:0;padding-top:0"><div><h3 style="margin:0"><span class="ic">🚨</span>Alertas al WhatsApp del equipo</h3><small>Giselle te escribe cuando un cliente necesita que lo atiendas, con lo que dijo y el enlace a la charla.</small></div>${sw("alOn", c.enabled)}</div>
      <div class="mx-row"><label class="field" style="flex:2;min-width:240px"><span>Celulares que reciben la alerta, con código de país y separados por coma</span><input class="input" id="alPhones" inputmode="tel" placeholder="Ej: 52 33 1234 5678" value="${esc(c.phones.map((p) => "+" + p).join(", "))}"></label>
        <label class="field"><span>Recordar si nadie atendió (minutos, 0 = no)</span><input class="input" type="number" min="0" max="240" id="alMin" value="${c.remind}"></label></div>
      ${Object.entries(al.kinds).map(([k, l]) => `<div class="mx-opt"><div><b>${esc(l)}</b></div>${sw("al_" + k, c.kinds[k], 1)}</div>`).join("")}
      <p class="sub" style="margin-top:12px">Las alertas salen desde el número de InnovaFit${al.own ? " (" + esc(al.own) + ")" : ""}, así que tienen que llegar a otro celular: WhatsApp no deja que un número se escriba a sí mismo. Para recibirlas ya, mandá un «hola» desde ese celular al WhatsApp de InnovaFit: abre 24 h de mensajes. Pasado ese tiempo se usa la plantilla «Alerta al equipo», que Meta tiene que aprobar.</p>
      <div class="mx-row"><button class="btn btn-primary btn-sm" id="alSave">Guardar alertas</button><button class="btn btn-ghost btn-sm" id="alTest"${c.phones.length ? "" : " disabled"}>Enviar una prueba</button></div>
      ${al.log.length ? `<details style="margin-top:14px"><summary style="cursor:pointer;font-size:13.5px">Últimas alertas</summary>${al.log.map((l) => `<div class="mx-opt"><div><b>${esc(l.name || "")}</b><small>${K().fmtDateTime(l.created)} · a +${esc(l.phone)}${l.ok ? "" : " · " + esc(l.detail)}</small></div><span class="badge ${l.ok ? "good" : "bad"}">${l.ok ? "enviada" : "error"}</span></div>`).join("")}</details>` : ""}</div>`;
  }
  function bindAlerts(body){
    const save = async () => {
      const kinds = Object.fromEntries([...body.querySelectorAll("[id^=al_]")].map((x) => [x.id.slice(3), x.checked]));
      const r = await put("/alerts", {enabled: $("alOn").checked, phones: $("alPhones").value.split(/[,;]+/).map((x) => x.trim()).filter(Boolean), remind: +$("alMin").value, kinds});
      const t = r.saved.template;
      if(/^ERROR/.test(t)) K().fail("Las alertas quedaron guardadas, pero Meta no aceptó la plantilla: " + t.slice(7) + ". Mientras tanto salen solo a los celulares que escribieron en las últimas 24 h.");
      else ok(r.saved.enabled ? "Alertas encendidas" : "Alertas guardadas", t === "PENDING" ? "Meta está revisando la plantilla." : undefined);
      renderReach(body);
    };
    $("alSave").onclick = (e) => busy(e.currentTarget, () => save().catch(fail));
    $("alOn").onchange = (e) => { const x = e.target; save().catch((err) => { x.checked = !x.checked; fail(err); }); };
    $("alTest").onclick = (e) => busy(e.currentTarget, async () => { try{ const r = await post("/alerts/test"); const bad = r.filter((x) => !x.ok); bad.length ? fail(bad.map((x) => "+" + x.phone + ": " + x.detail).join(" · ")) : ok("Prueba enviada", "Revisá el WhatsApp del celular que cargaste."); }catch(err){ fail(err); } });
  }

  async function renderReach(body){
    const [d, al] = await Promise.all([get("/reach"), get("/alerts").catch(() => null)]);
    const c = d.cfg;
    const bc = d.broadcast;
    body.innerHTML = `
      <div class="mx-hero ${c.enabled ? "" : "off"}"><div class="grow"><h2>${c.enabled ? "Avisos automáticos encendidos" : "Avisos automáticos apagados"}</h2>
        <p>Cada 10 minutos InnovaFit le escribe solo a quien lo necesita, una única vez por caso. Si la charla tiene la ventana de 24 h abierta va como texto; si no, con la plantilla aprobada por Meta.</p></div>${sw("rcOn", c.enabled)}</div>
      ${al ? alertsCard(al) : ""}
      <div class="mx-grid">
        <div class="card mx-card"><h3><span class="ic">🔔</span>Qué avisa</h3><p class="sub">Elegí los avisos automáticos.</p>
          ${Object.entries(d.kinds).map(([k, l]) => `<div class="mx-opt"><div><b>${esc(l)}</b><small>Plantilla: ${esc((d.templates.find((t) => t.key === k) || {}).label || "")}</small></div>${sw("rk_" + k, c.kinds[k], 1)}</div>`).join("")}
          <div class="mx-row" style="margin-top:10px"><label class="field"><span>Checkout: esperar (horas)</span><input class="input" type="number" min="1" max="48" id="rcH" value="${c.checkoutHours}"></label>
            <label class="field"><span>Desde</span><input class="input" type="time" id="rcFrom" value="${esc(c.hours.from)}"></label><label class="field"><span>Hasta</span><input class="input" type="time" id="rcTo" value="${esc(c.hours.to)}"></label></div>
          <div class="mx-row"><button class="btn btn-primary btn-sm" id="rcSave">Guardar</button><button class="btn btn-ghost btn-sm" id="rcScan">Revisar ahora</button></div>
        </div>
        <div class="card mx-card"><h3><span class="ic">📄</span>Plantillas de WhatsApp</h3><p class="sub">Meta exige plantillas aprobadas para escribir a quien no te habló en las últimas 24 h. Se crean con un clic y Meta las revisa en minutos u horas.</p>
          ${d.templatesError ? `<p class="error-msg">${esc(d.templatesError)}</p>` : ""}
          ${d.templates.map((t) => { const s = TPL_ST[t.status] || ["Sin crear", ""]; return `<div class="mx-tpl"><b>${esc(t.label)}</b><span class="badge ${s[1]}">${s[0]}</span><p>${esc(t.text)}${t.reason ? `<br><span style="color:var(--bad)">${esc(t.reason)}</span>` : ""}</p></div>`; }).join("")}
          <button class="btn btn-primary btn-sm" id="rcTpl" style="margin-top:12px">Crear las que faltan en Meta</button>
        </div>
        <div class="card mx-card" style="grid-column:1/-1"><h3><span class="ic">📣</span>Difusión</h3><p class="sub">Un mensaje a un grupo (por ejemplo, los leads de una promo que no pagaron). Sale con la plantilla “Difusión”, de a uno y con pausa. Cada persona lo recibe una sola vez.</p>
          <div id="bcState"></div>
          <div class="mx-row">
            <label class="field"><span>A quién</span><select class="input" id="bcSeg">${Object.entries(d.segments).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
            <label class="field" id="bcF1"></label><label class="field" id="bcF2"></label>
          </div>
          <label class="field"><span>Mensaje (va en el medio de la plantilla)</span><textarea class="input" id="bcMsg" rows="3" maxlength="700" placeholder="Ej: Solo hasta el domingo: 40% de descuento en la Certificación de Entrenador Personal ISSA. Mirá todo aquí: https://…"></textarea></label>
          <div class="mx-pre" id="bcPrev"></div>
          <div class="mx-row" style="margin-top:12px"><button class="btn btn-ghost btn-sm" id="bcCount">Calcular destinatarios</button><span class="muted" id="bcN" style="flex:1;font-size:13px"></span><button class="btn btn-primary btn-sm" id="bcGo">Enviar difusión</button></div>
        </div>
        <div class="card mx-card" style="grid-column:1/-1"><h3><span class="ic">🧾</span>Últimos envíos</h3>
          <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Cuándo</th><th>Tipo</th><th>Para</th><th>Resultado</th></tr></thead><tbody>
          ${d.log.length ? d.log.map((l) => `<tr><td class="muted">${K().fmtDateTime(l.created)}</td><td>${esc(l.kind)}</td><td>${esc(l.name || "")}<span class="sub">+${esc(l.phone)}</span></td><td>${l.ok ? `<span class="badge good">${esc(l.detail || "enviado")}</span>` : `<span class="badge bad">error</span><span class="sub">${esc(l.detail)}</span>`}</td></tr>`).join("") : `<tr><td colspan="4" class="empty-row">Todavía no se envió nada.</td></tr>`}
          </tbody></table></div></div>
      </div>`;

    if(al) bindAlerts(body);
    const cfgNow = () => ({enabled: $("rcOn").checked, kinds: Object.fromEntries(Object.keys(d.kinds).map((k) => [k, $("rk_" + k).checked])), checkoutHours: +$("rcH").value, hours: {from: $("rcFrom").value, to: $("rcTo").value}});
    $("rcOn").onchange = async () => { try{ await put("/reach", cfgNow()); ok($("rcOn").checked ? "Avisos encendidos" : "Avisos apagados"); renderReach(body); }catch(err){ fail(err); } };
    $("rcSave").onclick = (e) => busy(e.currentTarget, async () => { try{ await put("/reach", cfgNow()); ok("Guardado"); }catch(err){ fail(err); } });
    $("rcScan").onclick = (e) => busy(e.currentTarget, async () => { try{ const r = await post("/reach/scan"); ok("Revisado", r.skipped ? "No corrió: " + r.skipped + "." : (r.sent || 0) + " avisos enviados."); renderReach(body); }catch(err){ fail(err); } });
    $("rcTpl").onclick = (e) => busy(e.currentTarget, async () => {
      try{ const r = await post("/reach/templates"); const bad = r.filter((x) => x.status === "ERROR"); bad.length ? fail(bad.map((x) => x.name + ": " + x.error).join(" · ")) : ok("Plantillas enviadas a Meta", "Revisá el estado en un rato."); renderReach(body); }
      catch(err){ fail(err); }
    });
    // difusión
    const sel = (id, opts, label) => `<span>${label}</span><select class="input" id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("")}</select>`;
    const paintF = () => {
      const s = $("bcSeg").value;
      const f1 = $("bcF1"), f2 = $("bcF2");
      f1.innerHTML = f2.innerHTML = ""; f1.hidden = f2.hidden = true;
      if(s === "leads"){ f1.innerHTML = sel("bcStatus", LEAD_ST, "Estado"); f2.innerHTML = sel("bcPromo", [["", "Todas las promociones"], ...d.promos.map((p) => [p.id, p.name])], "Promoción"); f1.hidden = f2.hidden = false; }
      else if(s === "students"){ f1.innerHTML = sel("bcCourse", [["", "Todos los alumnos"], ...d.courses.map((c2) => [c2.id, c2.title])], "Curso"); f1.hidden = false; }
      else if(s === "inscriptions"){ f1.innerHTML = sel("bcStatus", INS_ST, "Estado"); f1.hidden = false; }
      else if(s === "attempts"){ f1.innerHTML = sel("bcPassed", [["", "Todos"], ["si", "Aprobaron"], ["no", "No aprobaron"]], "Resultado"); f1.hidden = false; }
      else if(s === "conversations"){ f1.innerHTML = `<span>Etiqueta (opcional)</span><input class="input" id="bcTag" placeholder="ej: precio">`; f1.hidden = false; }
      $("bcN").textContent = "";
    };
    const aud = () => ({segment: $("bcSeg").value, status: $("bcStatus")?.value || "", promotion: $("bcPromo")?.value || "", course: $("bcCourse")?.value || "", passed: $("bcPassed")?.value || "", tag: $("bcTag")?.value || ""});
    const tplText = (d.templates.find((t) => t.key === "difusion") || {}).text || "";
    const prev = () => { $("bcPrev").textContent = tplText.replace("{{1}}", "Ana").replace("{{2}}", $("bcMsg").value.trim() || "…tu mensaje…"); };
    $("bcSeg").onchange = paintF; paintF();
    $("bcMsg").oninput = prev; prev();
    body.addEventListener("change", (e) => { if(["bcStatus", "bcPromo", "bcCourse", "bcPassed"].includes(e.target.id)) $("bcN").textContent = ""; });
    $("bcCount").onclick = (e) => busy(e.currentTarget, async () => {
      try{ const r = await post("/reach/audience", aud()); $("bcN").textContent = r.total + " destinatarios" + (r.sample.length ? " · " + r.sample.join(", ") + (r.total > r.sample.length ? "…" : "") : ""); }catch(err){ fail(err); }
    });
    $("bcGo").onclick = async (e) => {
      const msg = $("bcMsg").value.trim();
      if(msg.length < 10) return fail("Escribí el mensaje de la difusión.");
      let n;
      try{ n = (await post("/reach/audience", aud())).total; }catch(err){ return fail(err); }
      if(!n) return fail("Ese grupo no tiene contactos con WhatsApp.");
      if(!(await K().confirmBox("Enviar difusión", "Se le va a mandar este mensaje por WhatsApp a " + n + " personas. No se puede deshacer.", "Enviar a " + n))) return;
      busy(e.currentTarget, async () => { try{ await post("/reach/broadcast", {audience: aud(), message: msg}); ok("Difusión en marcha", "Se envía de a uno; podés seguir el avance acá."); paintBc(await get("/reach").then((x) => x.broadcast)); }catch(err){ fail(err); } });
    };
    const paintBc = (b) => {
      const box = $("bcState"); if(!box) return;
      if(!b){ box.innerHTML = ""; return; }
      const done = b.sent + b.failed + b.skipped;
      box.innerHTML = `<div class="mx-prov-i" style="margin-bottom:14px"><div class="top"><b>${b.done ? "Última difusión" : "Enviando…"} · ${esc(b.label)}</b><small class="muted">${K().fmtDateTime(b.startedAt)}</small></div>
        <div class="mx-progress"><i style="width:${Math.round(done / Math.max(1, b.total) * 100)}%"></i></div>
        <small class="muted">${b.sent} enviados · ${b.failed} con error · ${b.skipped} repetidos · de ${b.total}</small>
        ${b.errors?.length ? `<details style="margin-top:6px"><summary class="muted" style="cursor:pointer;font-size:12.5px">Ver errores</summary><div class="mx-pre" style="margin-top:6px">${esc(b.errors.join("\n"))}</div></details>` : ""}</div>`;
      if(!b.done && !S.timers.length) S.timers.push(setInterval(async () => {
        const nb = await get("/reach").then((x) => x.broadcast).catch(() => null);
        paintBc(nb);
        if(!nb || nb.done){ S.timers.forEach(clearInterval); S.timers = []; }
      }, 4000));
    };
    paintBc(bc);
  }

  /* =====================================================
     MI CLON
     ===================================================== */
  async function renderClone(body){
    const d = await get("/clone");
    const c = d.cfg;
    const st = await get("/status").catch(() => ({}));
    const fmt = (ms) => new Date(ms).toLocaleString("es-MX", {weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});
    body.innerHTML = `
      <div class="mx-hero ${c.enabled ? "" : "off"}"><div class="grow"><h2>${c.enabled ? "Tu clon está activo" : "Tu clon está apagado"}</h2>
        <p>Tu mano derecha por Telegram y WhatsApp: le preguntás cómo vienen los leads, las ventas o los tickets; te propone cambios que confirmás con un “sí”, recuerda lo que le contás, te arma el resumen de la mañana y te avisa lo importante.</p></div>${sw("clOn", c.enabled)}</div>
      <div class="mx-grid">
        <div class="card mx-card mx-train" style="grid-column:1/-1"><h3><span class="ic">🎓</span>Entrenamiento</h3>
          <p class="sub">Enseñale con audios cómo trabajás: cómo vendés cada certificación, qué responder a las objeciones, cómo validás un pago, qué te importa en los reportes. Cada audio se transcribe y se convierte en una lección que respeta siempre. Por Telegram o WhatsApp escribile <b>/entrenar</b>, mandale los audios que quieras y <b>/listo</b>; o mandá un audio que empiece con “aprendé que…”.</p>
          <div class="mx-opt" style="padding-top:0"><div><b>Modo entrenamiento</b><small>Mientras está activo, todo lo que le mandes por Telegram o WhatsApp se guarda como lección (no lo responde como charla).</small></div>${sw("trOn", d.training && d.training.on, 1)}</div>
          ${teachCard("clone")}
        </div>
        <div class="card mx-card"><h3><span class="ic">✈️</span>Telegram</h3><p class="sub">El canal principal: gratis, acepta audios y tu clon te puede escribir cuando quiera.</p><div id="clTg"></div></div>
        <div class="card mx-card"><h3><span class="ic">🟢</span>WhatsApp</h3><p class="sub">Escribile al número de InnovaFit${d.studioPhone ? " (" + esc(d.studioPhone) + ")" : ""} desde una línea tuya. Los mensajes de estos números van a tu clon, no a la bandeja.</p>
          <label class="field"><span>Tus números (con código de país, uno por línea)</span><textarea class="input" id="clPhones" rows="2" placeholder="5213221234567">${esc(c.phones.join("\n"))}</textarea></label></div>
        <div class="card mx-card"><h3><span class="ic">🧠</span>Cómo es</h3>
          <label class="field"><span>Nombre</span><input class="input" id="clName" value="${esc(c.name)}"></label>
          <label class="field"><span>Cómo querés que te hable y qué priorice</span><textarea class="input" id="clPersona" rows="3" placeholder="Ej: directo, sin vueltas. Lo primero siempre es la plata y los leads calientes.">${esc(c.persona)}</textarea></label>
          <label class="field"><span>Qué hace solo</span><select class="input" id="clAuto"><option value="confirm"${c.autonomy !== "direct" ? " selected" : ""}>Todo cambio espera mi sí</option><option value="direct"${c.autonomy === "direct" ? " selected" : ""}>Crea y edita solo (borrar y escribir a contactos, con mi sí)</option></select></label></div>
        <div class="card mx-card"><h3><span class="ic">🌅</span>Cuándo te escribe solo</h3>
          <div class="mx-opt"><div><b>Resumen de la mañana</b><small>Leads, ventas, pagos por validar, tickets y 3 sugerencias.</small></div>${sw("clMorning", c.morning.enabled, 1)}</div>
          <label class="field" style="margin-top:8px"><span>Hora</span><select class="input" id="clHour">${[6, 7, 8, 9, 10, 11].map((h) => `<option value="${h}"${c.morning.hour === h ? " selected" : ""}>${h}:00</option>`).join("")}</select></label>
          <div class="mx-opt"><div><b>Vigía</b><small>Mira las novedades y te avisa solo si vale la pena.</small></div>${sw("clWatch", c.watch.enabled, 1)}</div>
          <div class="mx-row" style="margin-top:8px"><label class="field"><span>Cada (h)</span><input class="input" type="number" min="1" max="12" id="clEvery" value="${c.watch.everyHours}"></label><label class="field"><span>De</span><input class="input" type="time" id="clFrom" value="${esc(c.watch.from)}"></label><label class="field"><span>A</span><input class="input" type="time" id="clTo" value="${esc(c.watch.to)}"></label><label class="field"><span>Máx./día</span><input class="input" type="number" min="1" max="12" id="clMax" value="${c.watch.maxPerDay}"></label></div>
          <button class="btn btn-ghost btn-sm" id="clTest">Mandarme una prueba</button></div>
        <div class="card mx-card"><h3><span class="ic">🎙️</span>Voz</h3><p class="sub">Notas de voz por Telegram con ElevenLabs. El texto te sigue llegando igual.</p>
          ${st.elevenlabs ? `<div class="mx-row"><label class="field"><span>Responder con audio</span><select class="input" id="clVoice">${[["off", "Nunca"], ["audio", "Cuando le hablo con audio"], ["always", "Siempre"]].map(([v, l]) => `<option value="${v}"${c.voice.replies === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
            <label class="field"><span>Voz</span><select class="input" id="clVoiceId"><option value="${esc(c.voice.voiceId)}">${esc(c.voice.voiceName || "Cargando…")}</option></select></label></div>
            <div class="mx-opt"><div><b>Avisos en voz también</b><small>Resumen, vigía y recordatorios.</small></div>${sw("clVAl", c.voice.alerts, 1)}</div>` : `<p class="muted" style="margin:0">Cargá la clave de ElevenLabs en <a href="#/mensajes/conexion" style="color:var(--yellow)">Conexión</a> para activarla.</p>`}</div>
        <div class="card mx-card"><h3><span class="ic">📌</span>Lo que sabe de vos</h3><p class="sub">Tus reglas y datos fijos: los respeta siempre. También los aprende cuando le decís “recordá que…”.</p>
          <div class="mx-list-mini" id="clFacts">${d.facts.map((f, i) => `<div><span>${esc(f.text)}</span><button class="btn btn-ghost btn-sm" data-fx="${i}">✕</button></div>`).join("") || '<small class="muted">Nada todavía.</small>'}</div>
          <div class="mx-row" style="margin-top:10px"><input class="input" id="clFact" placeholder="Ej: los viernes no me mandes el vigía" style="flex:1"><button class="btn btn-ghost btn-sm" id="clFactAdd">Agregar</button></div></div>
        <div class="card mx-card"><h3><span class="ic">⏳</span>Pendientes y recordatorios</h3>
          <div class="mx-list-mini">${d.pending.map((p) => `<div><span>${p.n}. ${esc(p.summary)}</span><span class="mx-row"><button class="btn btn-primary btn-sm" data-yes="${p.n}">Sí</button><button class="btn btn-ghost btn-sm" data-no="${p.n}">No</button></span></div>`).join("") || '<small class="muted">Nada espera tu sí.</small>'}</div>
          <h4 class="eyebrow" style="margin:14px 0 8px">Recordatorios</h4>
          <div class="mx-list-mini">${d.reminders.map((r) => `<div><span>${esc(r.text)}<br><small>${fmt(r.at)}</small></span><button class="btn btn-ghost btn-sm" data-rm="${esc(r.id)}">Cancelar</button></div>`).join("") || '<small class="muted">No hay recordatorios.</small>'}</div></div>
        <div class="card mx-card"><h3><span class="ic">🗑️</span>Papelera</h3><p class="sub">Lo que borró tu clon queda acá 30 días.</p>
          <div class="mx-list-mini">${d.trash.map((t) => `<div><span>${esc(t.label)}<br><small>${esc(t.col)} · ${K().fmtDateTime(t.created)}</small></span><button class="btn btn-ghost btn-sm" data-rs="${t.id}">Recuperar</button></div>`).join("") || '<small class="muted">Vacía.</small>'}</div></div>
        <div class="card mx-card" style="grid-column:1/-1"><h3><span class="ic">💬</span>Hablale desde acá</h3><p class="sub">La misma charla que por Telegram o WhatsApp (los mensajes de todos los canales).</p>
          <div class="mx-chat" id="clChat">${d.log.map((m) => `<div class="mx-b ${m.dir === "in" ? "out" : "in"}">${esc(m.text)}<span class="meta">${esc(m.channel)} · ${shortTime(m.created)}</span></div>`).join("") || '<div class="mx-empty">Probá: “¿cuántos leads nuevos entraron esta semana?”</div>'}</div>
          <div class="mx-row mx-clin"><button class="btn btn-ghost btn-sm mx-mic" id="clMic" title="Mantené apretado o tocá para grabar un audio">🎙️</button><input class="input" id="clMsg" placeholder="Escribile o mandale un audio…" style="flex:1"><button class="btn btn-primary btn-sm" id="clSend">Enviar</button></div>
          <label class="check" style="margin-top:8px;font-size:13px"><input type="checkbox" id="clSpeak"${localStorage.getItem("mx-clone-voice") === "0" ? "" : " checked"}> Que me responda con voz ${d.cfg.voice && d.cfg.voice.voiceId ? "(tu voz de ElevenLabs)" : "(voz del navegador; con ElevenLabs suena como vos)"}</label></div>
        <div class="card mx-card mx-brain" style="grid-column:1/-1"><h3><span class="ic">🧠</span>Cerebro</h3>
          <p class="sub">Subí documentos PDF o Word (.docx) con todo lo que tiene que saber: precios, temarios, procesos, guiones de venta, políticas. El clon los usa como base de conocimiento. Podés editar el texto acá mismo o subir una versión nueva del archivo para reemplazarlo. También se los podés mandar por Telegram.</p>
          <div class="mx-rec"><label class="btn btn-primary" style="cursor:pointer">📄 Subir PDF o Word<input type="file" id="brFile" accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" hidden multiple></label><span class="muted" id="brState" style="font-size:13px"></span></div>
          <div id="brList"></div></div>
      </div>
      <div class="mx-savebar" id="clBar"><span>Tenés cambios sin guardar.</span><button class="btn btn-primary btn-sm" id="clSave">Guardar</button></div>`;

    const chat = $("clChat"); chat.scrollTop = chat.scrollHeight;
    paintTg(d, body);
    bindTraining();
    const bar = () => $("clBar").classList.add("show");
    body.querySelectorAll("#clPhones,#clName,#clPersona,#clAuto,#clHour,#clEvery,#clFrom,#clTo,#clMax,#clVoice,#clVoiceId,#clMorning,#clWatch,#clVAl").forEach((el) => el.addEventListener("change", bar));
    body.querySelectorAll("#clPhones,#clName,#clPersona").forEach((el) => el.addEventListener("input", bar));
    $("clOn").onchange = async (e) => { try{ await put("/clone", {enabled: e.target.checked}); ok(e.target.checked ? "Clon encendido" : "Clon apagado"); renderClone(body); }catch(err){ e.target.checked = !e.target.checked; fail(err); } };
    $("clSave").onclick = (e) => busy(e.currentTarget, async () => {
      const vSel = $("clVoiceId");
      const data = {
        name: $("clName").value, persona: $("clPersona").value, autonomy: $("clAuto").value,
        phones: $("clPhones").value.split(/\n|,/).map((s) => s.replace(/\D/g, "")).filter(Boolean),
        morning: {enabled: $("clMorning").checked, hour: +$("clHour").value},
        watch: {enabled: $("clWatch").checked, everyHours: +$("clEvery").value, from: $("clFrom").value, to: $("clTo").value, maxPerDay: +$("clMax").value},
      };
      if($("clVoice")) data.voice = {replies: $("clVoice").value, alerts: $("clVAl").checked, voiceId: vSel.value, voiceName: vSel.selectedOptions[0]?.textContent || "", model: c.voice.model};
      try{ await put("/clone", data); $("clBar").classList.remove("show"); ok("Guardado"); }catch(err){ fail(err); }
    });
    $("clTest").onclick = (e) => busy(e.currentTarget, async () => { try{ const r = await post("/clone/test"); ok("Prueba enviada", r.via === "panel" ? "No hay Telegram ni charla de WhatsApp abierta: quedó en la campana del panel." : "Llegó por " + r.via + "."); }catch(err){ fail(err); } });
    if($("clVoiceId")) get("/clone/voices").then((vs) => {
      $("clVoiceId").innerHTML = `<option value="">Elegí una voz…</option>` + vs.map((v) => `<option value="${esc(v.id)}"${v.id === c.voice.voiceId ? " selected" : ""}>${esc(v.name)}</option>`).join("");
    }).catch(() => {});
    const saveFacts = async (facts) => { try{ await put("/clone/facts", {facts}); renderClone(body); }catch(err){ fail(err); } };
    $("clFactAdd").onclick = () => { const v = $("clFact").value.trim(); if(v) saveFacts([...d.facts, {text: v}]); };
    body.onclick = async (e) => {
      const t = e.target.closest("button"); if(!t) return;
      if(t.dataset.fx !== undefined) return saveFacts(d.facts.filter((_, i) => i !== +t.dataset.fx));
      if(t.dataset.yes || t.dataset.no){
        try{ const r = await post("/clone/pending", {yes: !!t.dataset.yes, which: [+(t.dataset.yes || t.dataset.no)]}); ok("Listo", r.result || ""); renderClone(body); }catch(err){ fail(err); }
      }
      if(t.dataset.rm){ try{ await del("/clone/reminders/" + t.dataset.rm); renderClone(body); }catch(err){ fail(err); } }
      if(t.dataset.rs){ try{ await post("/clone/trash/" + t.dataset.rs + "/restore"); ok("Recuperado"); renderClone(body); }catch(err){ fail(err); } }
    };
    const voiceOn = () => $("clSpeak")?.checked;
    $("clSpeak").onchange = (e) => { localStorage.setItem("mx-clone-voice", e.target.checked ? "1" : "0"); if(!e.target.checked) stopVoice(); };
    const waitBubble = (html) => {
      chat.querySelector(".mx-empty")?.remove();
      chat.insertAdjacentHTML("beforeend", html + `<div class="mx-b in" id="clWait"><span class="spinner" style="display:inline-block;width:14px;height:14px"></span></div>`);
      chat.scrollTop = chat.scrollHeight;
    };
    const answer = (p) => p.then((r) => {
        $("clWait").outerHTML = `<div class="mx-b in">${esc(r.reply)}<span class="meta">panel · ahora <button class="mx-say" title="Escuchar">🔊</button></span></div>`;
        const last = chat.lastElementChild;
        last.querySelector(".mx-say").onclick = () => playVoice(r.reply, null);
        if(voiceOn()) playVoice(r.reply, r.audio);
      })
      .catch((err) => { $("clWait").outerHTML = `<div class="mx-b in"><span class="err">${esc(errMsg(err))}</span></div>`; })
      .finally(() => { chat.scrollTop = chat.scrollHeight; });
    const sendChat = () => {
      const text = $("clMsg").value.trim(); if(!text) return;
      stopVoice();
      waitBubble(`<div class="mx-b out">${esc(text)}<span class="meta">panel · ahora</span></div>`);
      $("clMsg").value = "";
      answer(post("/clone/chat", {text, voice: voiceOn()}));
    };
    $("clSend").onclick = sendChat;
    $("clMsg").onkeydown = (e) => { if(e.key === "Enter") sendChat(); };

    // audio al clon: tocar para grabar, tocar otra vez para mandar
    $("clMic").onclick = async () => {
      if(S.chatRec){ S.chatRec.stop(); return; }
      stopVoice();
      const rec = await startRecording((sec) => { $("clMic").textContent = "⏹ " + Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0"); });
      if(!rec) return;
      S.chatRec = rec;
      $("clMic").classList.add("on");
      rec.done.then(({blob, sec}) => {
        S.chatRec = null;
        if(!$("clMic")) return;
        $("clMic").classList.remove("on"); $("clMic").textContent = "🎙️";
        if(!blob || sec < 1) return;
        const url = URL.createObjectURL(blob);
        waitBubble(`<div class="mx-b out"><audio controls src="${url}" style="max-width:240px"></audio><span class="meta" id="clHeard">transcribiendo…</span></div>`);
        answer(upload("/clone/chat-audio" + (voiceOn() ? "" : "?voice=0"), blob).then((r) => {
          const h = $("clHeard"); if(h){ h.removeAttribute("id"); h.textContent = "🎤 “" + r.heard + "”"; }
          return r;
        }).catch((err) => { const h = $("clHeard"); if(h){ h.removeAttribute("id"); h.textContent = "audio"; } throw err; }));
      });
    };
    paintDocs();
    $("brFile").onchange = async (e) => {
      const files = [...e.target.files]; e.target.value = "";
      for(const f of files){
        if(f.size > 30 * 1024 * 1024){ fail(f.name + ": pesa más de 30 MB."); continue; }
        $("brState").textContent = "Leyendo " + f.name + "…";
        try{ const d = await upload("/clone/docs", f, {"x-file-name": encodeURIComponent(f.name)}); ok("🧠 " + d.name, d.chars.toLocaleString("es-MX") + " caracteres en el cerebro."); }
        catch(err){ fail(f.name + ": " + errMsg(err)); }
      }
      $("brState").textContent = "";
      paintDocs();
    };
  }

  /* ---------- Archivos, grabación y voz ---------- */
  async function upload(path, blob, headers = {}){
    const r = await fetch("/api/msg" + path, {method: "POST", headers: {"content-type": (blob.type || "application/octet-stream").split(";")[0], Authorization: pb.authStore.token || "", ...headers}, body: blob});
    const data = await r.json().catch(() => ({}));
    if(!r.ok) throw Object.assign(new Error(data.message || "Error " + r.status), {status: r.status});
    return data;
  }

  // Graba del micrófono. Devuelve {stop, done: Promise<{blob, sec}>} o null si no se puede.
  async function startRecording(onTick, max = 300){
    if(!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined"){ fail("Este navegador no deja grabar audio."); return null; }
    let stream;
    try{ stream = await navigator.mediaDevices.getUserMedia({audio: true}); }catch{ fail("No hay permiso para usar el micrófono."); return null; }
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t)) || "";
    const rec = new MediaRecorder(stream, type ? {mimeType: type} : undefined);
    const chunks = [], t0 = Date.now();
    let resolve; const done = new Promise((r) => { resolve = r; });
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const tick = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); onTick && onTick(s); if(s >= max) rec.stop(); }, 250);
    rec.onstop = () => {
      clearInterval(tick);
      stream.getTracks().forEach((t) => t.stop());
      const sec = (Date.now() - t0) / 1000;
      resolve({blob: rec._cancel ? null : new Blob(chunks, {type: (rec.mimeType || type || "audio/webm").split(";")[0]}), sec});
    };
    rec.start(1000);
    return {stop: () => rec.state !== "inactive" && rec.stop(), cancel: () => { rec._cancel = true; rec.state !== "inactive" && rec.stop(); }, done};
  }

  let player = null;
  function stopVoice(){
    if(player){ player.pause(); player = null; }
    if(window.speechSynthesis) speechSynthesis.cancel();
  }
  function playVoice(text, b64){
    stopVoice();
    if(b64){ player = new Audio("data:audio/mpeg;base64," + b64); player.play().catch(() => {}); return; }
    if(!window.speechSynthesis) return;
    const clean = String(text || "").replace(/https?:\/\/\S+/g, "el link").replace(/[*_#>•]/g, "").replace(/\p{Extended_Pictographic}/gu, "").slice(0, 1500);
    const u = new SpeechSynthesisUtterance(clean);
    const voices = speechSynthesis.getVoices();
    u.voice = voices.find((v) => /es[-_]MX/i.test(v.lang)) || voices.find((v) => /^es/i.test(v.lang)) || null;
    u.lang = (u.voice && u.voice.lang) || "es-MX";
    u.rate = 1.05;
    speechSynthesis.speak(u);
  }

  /* ---------- Explorador de voces ---------- */
  function voicePicker(current, onPick){
    const f = {accent: "mexican", gender: "female", age: "", q: "", page: 0};
    let list = [];
    const GEN = {female: "Mujer", male: "Hombre", neutral: "Neutra"};
    K().openModal(`<h2>Voces</h2><p class="muted" style="margin-top:-6px">Tocá ▶️ para escuchar cada una y elegí la que más te guste.</p>
      <div class="mx-vfil">
        <select class="input" id="vfAccent"><option value="mexican">🇲🇽 Acento mexicano</option><option value="all">Todo el español</option></select>
        <select class="input" id="vfGender"><option value="female">Mujer</option><option value="male">Hombre</option><option value="">Todas</option></select>
        <select class="input" id="vfAge"><option value="">Cualquier edad</option><option value="young">Joven</option><option value="middle_aged">Adulta</option><option value="old">Mayor</option></select>
        <input class="input" id="vfQ" placeholder="Buscar: cálida, casual, ventas…">
      </div>
      <div id="vfNote" class="muted" style="font-size:12.5px;margin:8px 0"></div>
      <div id="vfList" class="mx-vlist"></div>
      <div style="text-align:center;margin-top:10px"><button class="btn btn-ghost btn-sm" id="vfMore" hidden>Ver más voces</button></div>
      <div class="modal-actions"><button class="btn btn-ghost" data-close>Cerrar</button></div>`, (m) => {
      const box = m.querySelector("#vfList");
      const paint = () => {
        box.innerHTML = list.map((v, i) => `<div class="mx-vitem${v.id === current ? " on" : ""}">
            <button class="mx-vplay" data-play="${i}" title="Escuchar"${v.preview ? "" : " disabled"}>▶</button>
            <div style="flex:1;min-width:0"><b>${esc(v.name)}</b>${v.id === current ? ' <span class="badge good">En uso</span>' : ""}
              <small>${[v.accent, GEN[v.gender], v.age].filter(Boolean).map(esc).join(" · ")}</small>
              ${v.description ? `<p>${esc(v.description)}</p>` : ""}</div>
            <button class="btn ${v.id === current ? "btn-ghost" : "btn-primary"} btn-sm" data-use="${i}">${v.id === current ? "Elegida" : "Usar"}</button></div>`).join("")
          || '<p class="muted" style="text-align:center;padding:20px 0">No hay voces con esos filtros.</p>';
      };
      const load = async (more) => {
        f.page = more ? f.page + 1 : 0;
        if(!more){ list = []; box.innerHTML = '<p class="muted" style="text-align:center;padding:20px 0"><span class="spinner" style="display:inline-block;width:16px;height:16px"></span></p>'; }
        try{
          const r = await get("/agent/voices?" + new URLSearchParams({accent: f.accent, gender: f.gender, age: f.age, q: f.q, page: f.page}));
          list = more ? [...list, ...r.voices] : r.voices;
          m.querySelector("#vfNote").textContent = r.curated ? "Estas son voces mexicanas seleccionadas. Cargá la clave de ElevenLabs en Conexión para ver toda la biblioteca." : list.length + " voces" + (r.more ? " (hay más)" : "");
          m.querySelector("#vfMore").hidden = !r.more;
          if(r.more && list.length < 8 && f.page < 6) return load(true); // con el filtro mexicano a veces una página trae pocas
          paint();
        }catch(err){ box.innerHTML = `<p class="error-msg">${esc(errMsg(err))}</p>`; }
      };
      let tq;
      m.querySelector("#vfAccent").onchange = (e) => { f.accent = e.target.value; load(); };
      m.querySelector("#vfGender").onchange = (e) => { f.gender = e.target.value; load(); };
      m.querySelector("#vfAge").onchange = (e) => { f.age = e.target.value; load(); };
      m.querySelector("#vfQ").oninput = (e) => { clearTimeout(tq); tq = setTimeout(() => { f.q = e.target.value.trim(); load(); }, 450); };
      m.querySelector("#vfMore").onclick = () => load(true);
      let playing = null;
      box.onclick = (e) => {
        const p = e.target.closest("[data-play]"), u = e.target.closest("[data-use]");
        if(p){
          const v = list[+p.dataset.play];
          stopVoice();
          box.querySelectorAll(".mx-vplay.on").forEach((b) => { b.classList.remove("on"); b.textContent = "▶"; });
          if(playing === p){ playing = null; return; }
          p.classList.add("on"); p.textContent = "…"; playing = p;
          const reset = () => { p.classList.remove("on"); p.textContent = "▶"; if(playing === p) playing = null; };
          const a = player = new Audio(v.play || v.preview);
          a.onended = reset;
          a.onplaying = () => { p.textContent = "■"; };
          a.play().catch(() => { reset(); if(player === a) fail("No se pudo reproducir la muestra."); });
        }
        if(u){
          const v = list[+u.dataset.use];
          stopVoice(); current = v.id; paint(); onPick(v);
        }
      };
      load();
    }, true);
  }

  /* ---------- Cerebro (documentos) ---------- */
  async function paintDocs(){
    const box = $("brList"); if(!box) return;
    let list;
    try{ list = await get("/clone/docs"); }catch(err){ box.innerHTML = `<p class="error-msg">${esc(errMsg(err))}</p>`; return; }
    const total = list.filter((d) => d.active).reduce((s, d) => s + d.chars, 0);
    const icon = {pdf: "📕", docx: "📘", txt: "📄"};
    box.innerHTML = list.length ? `<div class="mx-lessons">${list.map((d) => `<div class="mx-doc${d.active ? "" : " off"}">
        <div class="mx-doc-h"><span class="mx-doc-i">${icon[d.kind] || "📄"}</span><div style="flex:1;min-width:0"><b>${esc(d.name)}</b><small class="muted">${d.chars.toLocaleString("es-MX")} caracteres · actualizado ${shortTime(d.updated)}</small></div>
          ${sw("", d.active, 0).replace("<input", `<input data-doc-on="${d.id}"`)}</div>
        <div class="mx-row" style="margin-top:10px;flex-wrap:wrap"><label class="check" style="flex:1;font-size:13px;min-width:220px"><input type="checkbox" data-doc-agent="${d.id}"${d.share_agent ? " checked" : ""}> Usar también en el agente de WhatsApp</label>
          <button class="btn btn-ghost btn-sm" data-doc-edit="${d.id}">✏️ Editar texto</button>
          <label class="btn btn-ghost btn-sm" style="cursor:pointer">⬆️ Nueva versión<input type="file" data-doc-file="${d.id}" accept=".pdf,.docx,.txt,.md" hidden></label>
          <button class="btn btn-danger btn-sm" data-doc-del="${d.id}">Borrar</button></div></div>`).join("")}</div>
      <p class="muted" style="font-size:12.5px;margin:10px 0 0">${total.toLocaleString("es-MX")} caracteres activos. ${total <= 24000 ? "Entran enteros en cada respuesta." : "Son muchos para leerlos enteros: el clon busca en ellos lo que tiene que ver con cada pregunta."}</p>`
      : '<p class="muted" style="margin:0;font-size:13.5px">Todavía no tiene documentos. Subí tu primer PDF o Word.</p>';
    box.onchange = async (e) => {
      const t = e.target;
      try{
        if(t.dataset.docOn){ await patch("/clone/docs/" + t.dataset.docOn, {active: t.checked}); paintDocs(); }
        else if(t.dataset.docAgent){ await patch("/clone/docs/" + t.dataset.docAgent, {share_agent: t.checked}); ok(t.checked ? "El agente de WhatsApp también lo usa" : "Solo lo usa tu clon"); }
        else if(t.dataset.docFile && t.files[0]){
          const f = t.files[0];
          $("brState").textContent = "Leyendo " + f.name + "…";
          const d = await upload("/clone/docs/" + t.dataset.docFile + "/file", f, {"x-file-name": encodeURIComponent(f.name)});
          $("brState").textContent = ""; ok("Documento reemplazado", d.name); paintDocs();
        }
      }catch(err){ $("brState").textContent = ""; fail(err); paintDocs(); }
    };
    box.onclick = async (e) => {
      const b = e.target.closest("[data-doc-edit],[data-doc-del]"); if(!b) return;
      try{
        if(b.dataset.docDel){
          if(!(await K().confirmBox("Borrar documento", "El clon deja de saber lo que dice este documento.", "Borrar"))) return;
          await del("/clone/docs/" + b.dataset.docDel); paintDocs();
        }else editDoc(b.dataset.docEdit);
      }catch(err){ fail(err); }
    };
  }

  async function editDoc(id){
    let d; try{ d = await get("/clone/docs/" + id); }catch(err){ return fail(err); }
    K().openModal(`<h2>${esc(d.name)}</h2><p class="muted" style="margin-top:-6px">Lo que cambies acá es lo que el clon va a saber.</p>
      <textarea class="input" id="docT" rows="20" style="font-family:inherit;line-height:1.55">${esc(d.text)}</textarea>
      <div class="modal-actions"><button class="btn btn-ghost" data-close>Cancelar</button><button class="btn btn-primary" id="docS">Guardar</button></div>`, (m) => {
      m.querySelector("#docS").onclick = (e) => busy(e.currentTarget, async () => {
        try{
          const r = await fetch("/api/msg/clone/docs/" + id + "/text", {method: "PUT", headers: {"content-type": "text/plain;charset=utf-8", Authorization: pb.authStore.token || ""}, body: $("docT").value});
          const data = await r.json().catch(() => ({}));
          if(!r.ok) throw new Error(data.message || "Error " + r.status);
          K().closeModal(); ok("Documento guardado"); paintDocs();
        }catch(err){ fail(err); }
      });
    }, true);
  }

  /* ---------- Entrenamiento (clon y agente) ---------- */
  // m: "clone" (ids tr*) o "agent" (ids at*)
  const TM = {
    clone: {p: "tr", base: "/clone", who: "el clon", empty: "Todavía no le enseñaste nada. Grabá tu primer audio: “Así vendo la certificación de entrenador personal…”."},
    agent: {p: "at", base: "/agent", who: "el agente", empty: "Todavía no le enseñaste nada. Grabá un audio: “Cuando alguien pregunta el precio, primero preguntale qué certificación le interesa…”."},
  };
  const TS = {clone: {cache: [], rec: null}, agent: {cache: [], rec: null}};

  function teachCard(m){
    const p = TM[m].p;
    return `<div class="mx-rec">
        <button class="btn btn-primary mx-recbtn" id="${p}Rec"><span class="dot"></span><span id="${p}RecL">🎙️ Grabar audio</span></button>
        <label class="btn btn-ghost" style="cursor:pointer">⬆️ Subir audio<input type="file" id="${p}File" accept="audio/*,.ogg,.opus,.m4a,.mp3,.wav,.webm" hidden multiple></label>
        <span class="muted" id="${p}State" style="font-size:13px"></span>
      </div>
      <details class="mx-teach-text"><summary>✍️ O escribilo</summary>
        <textarea class="input" id="${p}Text" rows="4" placeholder="${m === "agent" ? "Ej: Si preguntan por meses sin intereses, deciles que sí: hasta 6 meses con tarjeta de crédito…" : "Ej: Cuando alguien dice que está caro, le explico que la certificación ISSA es internacional y que tenemos pago a 6 meses sin intereses…"}"></textarea>
        <button class="btn btn-ghost btn-sm" id="${p}TextGo" style="margin-top:8px">Enseñar</button></details>
      <div id="${p}List" style="margin-top:14px"></div>`;
  }

  function bindTraining(m = "clone"){
    const {p, base} = TM[m];
    const state = (t) => { const el = $(p + "State"); if(el) el.textContent = t || ""; };
    const learned = (l) => { ok("Aprendí: " + l.title, m === "agent" ? "El agente ya lo usa con los contactos." : l.share_agent ? "También lo usa el agente de WhatsApp." : "Lo uso yo (podés compartirlo con el agente)."); paintLessons(m); };
    if(m === "clone" && $("trOn")) $("trOn").onchange = async (e) => { try{ await post("/clone/training", {on: e.target.checked}); ok(e.target.checked ? "Modo entrenamiento activo" : "Modo entrenamiento apagado", e.target.checked ? "Mandale audios por Telegram o WhatsApp." : ""); }catch(err){ e.target.checked = !e.target.checked; fail(err); } };
    const btn = $(p + "Rec"), label = $(p + "RecL");

    btn.onclick = async () => {
      if(TS[m].rec){ TS[m].rec.stop(); return; }
      const rec = await startRecording((s) => { if(label) label.textContent = "⏹ Detener y enseñar · " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }, 600);
      if(!rec) return;
      TS[m].rec = rec;
      btn.classList.add("on");
      const {blob, sec} = await rec.done;
      TS[m].rec = null;
      if(!$(p + "Rec")) return;
      btn.classList.remove("on"); label.textContent = "🎙️ Grabar audio";
      if(!blob) return;
      if(sec < 1.5){ state("El audio quedó muy corto."); return; }
      state("Escuchando y armando la lección…");
      btn.disabled = true;
      try{ learned(await upload(base + "/train", blob)); }catch(err){ fail(err); }
      finally{ state(""); if($(p + "Rec")) btn.disabled = false; }
    };

    $(p + "File").onchange = async (e) => {
      const files = [...e.target.files];
      e.target.value = "";
      for(const [i, f] of files.entries()){
        if(f.size > 25 * 1024 * 1024){ fail(f.name + ": pesa más de 25 MB."); continue; }
        state("Escuchando " + (files.length > 1 ? (i + 1) + " de " + files.length + "…" : f.name + "…"));
        try{ learned(await upload(base + "/train", f)); }catch(err){ fail(f.name + ": " + errMsg(err)); }
      }
      state("");
    };

    $(p + "TextGo").onclick = (e) => busy(e.currentTarget, async () => {
      const text = $(p + "Text").value.trim();
      if(text.length < 8) return fail("Escribí un poco más.");
      try{ learned(await post(base + "/train-text", {text})); $(p + "Text").value = ""; }catch(err){ fail(err); }
    });

    const list = $(p + "List");
    list.onclick = async (e) => {
      const b = e.target.closest("[data-k]"); if(!b) return;
      const id = b.dataset.k, act = b.dataset.act;
      try{
        if(act === "del"){
          if(!(await K().confirmBox("Olvidar lección", TM[m].who[0].toUpperCase() + TM[m].who.slice(1) + " deja de usar esta lección. No se puede deshacer.", "Olvidar"))) return;
          await del("/clone/knowledge/" + id);
        }else if(act === "on") await patch("/clone/knowledge/" + id, {active: true});
        else if(act === "edit") return editLesson(m, id);
        paintLessons(m);
      }catch(err){ fail(err); }
    };
    list.onchange = async (e) => {
      const sw2 = e.target.closest("[data-share]"); if(!sw2) return;
      try{ await patch("/clone/knowledge/" + sw2.dataset.share, {share_agent: sw2.checked}); ok(sw2.checked ? "El agente de WhatsApp también la usa" : (m === "agent" ? "El agente deja de usarla" : "Solo la usa tu clon")); if(m === "agent") paintLessons(m); }
      catch(err){ sw2.checked = !sw2.checked; fail(err); }
    };
    paintLessons(m);
  }

  async function paintLessons(m = "clone"){
    const {p, base} = TM[m];
    const box = $(p + "List"); if(!box) return;
    let all;
    try{ all = TS[m].cache = await get(base + "/knowledge"); }catch(err){ box.innerHTML = `<p class="error-msg">${esc(errMsg(err))}</p>`; return; }
    const on = all.filter((l) => l.active), off = all.filter((l) => !l.active);
    const tag = (l) => m === "agent"
      ? (l.scope === "agent" ? "" : '<span class="badge">🧑‍💼 Del clon</span>')
      : (l.share_agent && l.active ? '<span class="badge good">🤝 Agente</span>' : "");
    const item = (l) => `<details class="mx-lesson${l.active ? "" : " off"}"><summary><b>${esc(l.title)}</b>
        <span class="badges">${l.source === "audio" ? '<span class="badge">🎤 Audio</span>' : '<span class="badge">✍️ Texto</span>'}${tag(l)}<small class="muted">${shortTime(l.created)}</small></span></summary>
      <div class="mx-lesson-b">${esc(l.content)}</div>
      ${l.transcript ? `<details class="mx-tr-d"><summary class="muted">Ver lo que dijiste</summary><div class="mx-pre">${esc(l.transcript)}</div></details>` : ""}
      <div class="mx-row" style="margin-top:10px">${l.active ? `${m === "clone" ? `<label class="check" style="flex:1;font-size:13px"><input type="checkbox" data-share="${l.id}"${l.share_agent ? " checked" : ""}> Usar también en el agente de WhatsApp</label>`
          : l.scope === "agent" ? '<span style="flex:1"></span>' : `<label class="check" style="flex:1;font-size:13px"><input type="checkbox" data-share="${l.id}" checked> La usa el agente</label>`}
        <button class="btn btn-ghost btn-sm" data-k="${l.id}" data-act="edit">Editar</button><button class="btn btn-danger btn-sm" data-k="${l.id}" data-act="del">Olvidar</button>`
        : `<span class="muted" style="flex:1;font-size:13px">${l.replaced_by ? "Reemplazada por una lección más nueva." : "Desactivada."}</span><button class="btn btn-ghost btn-sm" data-k="${l.id}" data-act="on">Reactivar</button><button class="btn btn-danger btn-sm" data-k="${l.id}" data-act="del">Borrar</button>`}</div></details>`;
    box.innerHTML = `<h4 class="eyebrow" style="margin:0 0 8px">Lo que aprendió · ${on.length} ${on.length === 1 ? "lección" : "lecciones"}</h4>
      <div class="mx-lessons">${on.map(item).join("") || `<p class="muted" style="margin:0;font-size:13.5px">${TM[m].empty}</p>`}</div>
      ${off.length ? `<details style="margin-top:10px"><summary class="muted" style="cursor:pointer;font-size:13px">Reemplazadas u olvidadas (${off.length})</summary><div class="mx-lessons" style="margin-top:8px">${off.map(item).join("")}</div></details>` : ""}`;
  }

  function editLesson(m, id){
    const l = TS[m].cache.find((x) => x.id === id); if(!l) return;
    K().openModal(`<h2>Editar lección</h2>
      <label class="field"><span>Título</span><input class="input" id="lsT" value="${esc(l.title)}"></label>
      <label class="field"><span>Lo que sabe</span><textarea class="input" id="lsC" rows="12">${esc(l.content)}</textarea></label>
      <div class="modal-actions"><button class="btn btn-ghost" data-close>Cancelar</button><button class="btn btn-primary" id="lsS">Guardar</button></div>`, (mm) => {
      mm.querySelector("#lsS").onclick = (e) => busy(e.currentTarget, async () => {
        try{ await patch("/clone/knowledge/" + id, {title: $("lsT").value, content: $("lsC").value}); K().closeModal(); ok("Lección guardada"); paintLessons(m); }catch(err){ fail(err); }
      });
    }, true);
  }

  function paintTg(d, body){
    const box = $("clTg");
    const c = d.cfg;
    if(!d.bot){
      box.innerHTML = `<ol class="mx-steps"><li>En Telegram abrí <b>@BotFather</b> y mandá <code>/newbot</code>.</li><li>Elegí un nombre y un usuario terminado en “bot”.</li><li>Copiá el token que te da y pegalo acá.</li></ol>
        <div class="mx-row" style="margin-top:10px"><input class="input" id="tgTok" type="password" placeholder="123456789:ABC…" style="flex:1" autocomplete="off"><button class="btn btn-primary btn-sm" id="tgGo">Conectar</button></div>`;
      $("tgGo").onclick = (e) => busy(e.currentTarget, async () => { try{ const r = await post("/clone/telegram", {token: $("tgTok").value}); ok("Bot conectado", "@" + r.username + ". Ahora vinculá tu chat."); renderClone(body); }catch(err){ fail(err); } });
      return;
    }
    box.innerHTML = `<div class="mx-prov-i on"><div class="top"><b>@${esc(d.bot.username)}</b><span class="badge ${c.telegram.chatId ? "good" : "hot"}">${c.telegram.chatId ? "Vinculado" + (c.telegram.user ? " con " + esc(c.telegram.user) : "") : "Falta vincular"}</span></div>
      <div class="mx-row">${c.telegram.chatId ? `<a class="btn btn-ghost btn-sm" href="https://t.me/${esc(d.bot.username)}" target="_blank" rel="noopener">Abrir chat</a><button class="btn btn-ghost btn-sm" id="tgUnpair">Desvincular</button>` : `<button class="btn btn-primary btn-sm" id="tgPair">Vincular mi Telegram</button>`}
      <button class="btn btn-danger btn-sm" id="tgOff">Quitar bot</button></div><div id="tgLink"></div></div>`;
    const pair = $("tgPair");
    if(pair) pair.onclick = (e) => busy(e.currentTarget, async () => {
      try{ const r = await post("/clone/pair"); $("tgLink").innerHTML = `<p class="muted" style="font-size:13px;margin:10px 0 6px">Abrí este link desde tu celular y tocá “Iniciar”. Vence en ${r.expiresIn} minutos y sirve una sola vez.</p><a class="btn btn-primary btn-sm" href="${esc(r.url)}" target="_blank" rel="noopener">Abrir en Telegram</a>`; }
      catch(err){ fail(err); }
    });
    const un = $("tgUnpair");
    if(un) un.onclick = async () => { try{ await post("/clone/unpair"); renderClone(body); }catch(err){ fail(err); } };
    $("tgOff").onclick = async () => {
      if(!(await K().confirmBox("Quitar el bot", "Tu clon deja de responder por Telegram. Podés volver a conectarlo cuando quieras.", "Quitar"))) return;
      try{ await del("/clone/telegram"); renderClone(body); }catch(err){ fail(err); }
    };
  }

  /* =====================================================
     CONEXIÓN
     ===================================================== */
  async function renderConnect(body){
    const [s, cu] = await Promise.all([get("/status"), get("/ai/usage").catch(() => null)]);
    const usd = (n) => "US$ " + (n >= 1 ? n.toFixed(2) : n >= 0.01 ? n.toFixed(3) : n.toFixed(4));
    const USE_LABEL = {whatsapp: "Agente de WhatsApp", copilot: "Copiloto", clone: "Mi clon", fondo: "Resúmenes, memoria y auditoría", metricas: "Informe de Métricas", prueba: "Pruebas de clave"};
    const modelName = (id) => ((cu && cu.models.find((m) => m.id === id)) || {label: id}).label;
    // Menú de modelos de Claude con lo que cuesta cada respuesta (según el promedio real, o uno típico)
    const claudeSelect = (p) => `<input type="hidden" data-model value="${esc(p.model || p.defaultModel)}">
      <div class="cl-models">${cu.models.map((m) => `<label class="cl-model${(p.model || p.defaultModel) === m.id ? " on" : ""}"><input type="radio" name="clModel" value="${m.id}"${(p.model || p.defaultModel) === m.id ? " checked" : ""}>
        <span class="nm"><b>${esc(m.label.replace("Claude ", ""))}</b>${m.id === p.defaultModel ? ' <span class="badge good">recomendado</span>' : ""}<small>${esc(m.note)}</small></span>
        <span class="pr"><b>~${usd(m.perReply)}</b><small>por respuesta · ${usd(m.per1000)} c/1000</small></span></label>`).join("")}</div>
      <p class="hint" style="margin:8px 0 10px">${p.connected ? "Elegí el modelo y tocá Guardar y probar. " : ""}Precio ${cu.measured ? "según tu promedio real" : "estimado"} de ${cu.avgTokens.in.toLocaleString()} tokens leídos (${cu.avgTokens.cached.toLocaleString()} desde la caché, que cuesta 10 veces menos) y ${cu.avgTokens.out.toLocaleString()} escritos por respuesta.</p>`;
    const usageCard = !cu ? "" : `
        <div class="card mx-card" style="grid-column:1/-1"><h3><span class="ic">📊</span>Consumo de Claude</h3><p class="sub">Lo que gastó la API de Anthropic, calculado con los tokens reales de cada respuesta. El audio (ElevenLabs) se paga aparte.</p>
          <div class="mx-grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px">${[["Hoy", cu.today], ["Últimos 7 días", cu.week], ["Este mes", cu.month]].map(([l, t]) => `
            <div class="mx-prov-i"><div class="eyebrow" style="margin-bottom:6px">${l}</div><b style="font-size:1.5rem">${usd(t.usd)}</b><div class="muted" style="font-size:.85rem">${t.calls.toLocaleString()} consultas${t.calls ? " · " + usd(t.usd / t.calls) + " c/u" : ""}</div></div>`).join("")}</div>
          ${cu.month.calls ? `<div class="mx-grid" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-top:14px">
            <div><h4 class="eyebrow" style="margin:0 0 8px">Este mes por modelo</h4>${Object.entries(cu.month.byModel).sort((a, b) => b[1].usd - a[1].usd).map(([m, r]) => `<div class="mx-row" style="justify-content:space-between"><span>${esc(modelName(m))}</span><span class="mono">${usd(r.usd)} · ${r.calls}</span></div>`).join("")}</div>
            <div><h4 class="eyebrow" style="margin:0 0 8px">Este mes por función</h4>${Object.entries(cu.month.byUse).sort((a, b) => b[1].usd - a[1].usd).map(([k, r]) => `<div class="mx-row" style="justify-content:space-between"><span>${esc(USE_LABEL[k] || k)}</span><span class="mono">${usd(r.usd)} · ${r.calls}</span></div>`).join("")}</div>
          </div>
          <h4 class="eyebrow" style="margin:16px 0 8px">Últimos días</h4>
          <div style="display:flex;gap:6px;align-items:flex-end;height:90px">${(() => { const max = Math.max(...cu.daily.map((d) => d.usd), 0.0001); return cu.daily.map((d) => `<div title="${d.day}: ${usd(d.usd)} · ${d.calls} consultas" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px"><div style="width:100%;max-width:28px;height:${Math.max(3, Math.round(d.usd / max * 64))}px;border-radius:6px;background:linear-gradient(180deg,var(--orange,#ff6a1a),var(--yellow,#ffc93c))"></div><span class="muted" style="font-size:.68rem">${d.day.slice(8)}</span></div>`).join(""); })()}</div>`
          : `<p class="muted" style="margin:14px 0 0">Todavía no hay consumo registrado. Se empieza a contar con la primera respuesta de Claude.</p>`}
          <h4 class="eyebrow" style="margin:18px 0 8px">Resúmenes y memoria de cada charla</h4>
          <p class="hint" style="margin:0 0 8px">Son tareas internas simples: con un modelo económico gastás mucho menos sin que se note en la atención.</p>
          <div class="mx-row"><select class="input" id="cuBg" style="flex:1">${cu.models.map((m) => `<option value="${m.id}"${cu.bgModel === m.id ? " selected" : ""}>${esc(m.label)} · ~${usd(m.perReply)} por tarea</option>`).join("")}</select><button class="btn btn-ghost btn-sm" id="cuBgSave">Guardar</button></div>
        </div>`;
    const USE_OPTS = (v) => `<option value="">Automático</option>` + s.providers.filter((p) => p.connected).map((p) => `<option value="${p.id}"${v === p.id ? " selected" : ""}>${esc(p.label)}</option>`).join("");
    body.innerHTML = `
      <div class="mx-grid">
        <div class="card mx-card"><h3><span class="ic">🔑</span>Zernio</h3><p class="sub">El puente oficial con WhatsApp Business e Instagram. Creá una cuenta de InnovaFit en zernio.com, conectá allá el número y la cuenta de Instagram, y pegá acá la clave de la API.</p>
          ${s.zernio ? `<div class="mx-prov-i on"><div class="top"><b>Clave cargada</b><span class="mono muted">•••• ${esc(s.zernio.last4)}</span></div><div class="mx-row"><button class="btn btn-ghost btn-sm" id="zkChange">Cambiar</button><button class="btn btn-danger btn-sm" id="zkDel">Quitar</button></div></div>`
            : `<ol class="mx-steps"><li>En zernio.com → Settings → API Keys → “Create API key”.</li><li>Pegala acá: queda solo en el servidor.</li></ol>`}
          <div class="mx-row" id="zkForm" style="margin-top:10px" ${s.zernio ? "hidden" : ""}><input class="input" id="zkKey" type="password" placeholder="Clave de la API de Zernio" style="flex:1" autocomplete="off"><button class="btn btn-primary btn-sm" id="zkSave">Guardar</button></div>
        </div>
        <div class="card mx-card"><h3><span class="ic">📱</span>Cuentas</h3><p class="sub">Qué número de WhatsApp y qué cuenta de Instagram atiende la bandeja.</p><div id="zAcc">${s.zernio ? '<div class="spinner"></div>' : '<p class="muted" style="margin:0">Primero cargá la clave de Zernio.</p>'}</div></div>
        <div class="card mx-card"><h3><span class="ic">⚡</span>Tiempo real</h3><p class="sub">Zernio avisa a este servidor cada mensaje que entra o sale (también lo que mandás desde el celular). Cada aviso viene firmado y se verifica.</p>
          ${s.webhook ? `<p class="mx-code">${esc(s.webhook.url)}</p><span class="badge good">Webhook registrado</span>` : '<span class="badge hot">Sin registrar</span>'}
          <div class="mx-row" style="margin-top:12px"><button class="btn btn-ghost btn-sm" id="whReg" ${s.zernio ? "" : "disabled"}>${s.webhook ? "Volver a registrar" : "Registrar webhook"}</button><button class="btn btn-ghost btn-sm" id="whTest" ${s.webhook ? "" : "disabled"}>Probar</button>
            <button class="btn btn-ghost btn-sm" id="syncGo" ${s.whatsapp || s.instagram ? "" : "disabled"}>Traer conversaciones</button>
            <button class="btn btn-primary btn-sm" id="zDiag" ${s.zernio ? "" : "disabled"}>🩺 Revisar envío</button></div>
          ${s.sync ? `<p class="hint" style="margin:10px 0 0">Última sincronización: ${K().fmtDateTime(s.sync.at)} · ${s.sync.convs} charlas, ${s.sync.msgs} mensajes.</p>` : ""}
        </div>
        <div class="card mx-card" style="grid-column:1/-1"><h3><span class="ic">🤖</span>Inteligencia artificial</h3><p class="sub">Cargá una o varias claves. Si un motor falla (sin cupo, sin saldo o caído), prueba el siguiente. Claude es el más inteligente para atender y vender; Groq tiene plan gratis y además transcribe audios.</p>
          <div class="mx-grid" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">${s.providers.map((p) => `
            <div class="mx-prov-i ${p.connected ? "on" : ""}" data-pv="${p.id}"><div class="top"><b>${esc(p.label)}</b>${p.connected ? `<span class="badge good">•••• ${esc(p.last4)}</span>` : '<span class="badge">Sin clave</span>'}</div>
              <input class="input" data-key type="password" placeholder="${p.connected ? "Nueva clave (opcional)" : "Clave de la API"}" autocomplete="off" style="margin-bottom:8px">
              ${p.id === "anthropic" && cu ? claudeSelect(p) : `<input class="input" data-model placeholder="Modelo (vacío = ${esc(p.defaultModel)})" value="${esc(p.model || "")}" style="margin-bottom:8px">`}
              <div class="mx-row"><button class="btn btn-primary btn-sm" data-save>Guardar y probar</button>${p.connected ? '<button class="btn btn-danger btn-sm" data-del>Quitar</button>' : ""}</div></div>`).join("")}</div>
          <h4 class="eyebrow" style="margin:18px 0 10px">Qué motor usa cada función</h4>
          <div class="mx-row">${Object.entries(s.uses).map(([k, l]) => `<label class="field"><span>${esc(l)}</span><select class="input" data-use="${k}">${USE_OPTS(s.routing[k])}</select></label>`).join("")}</div>
          <div class="mx-row"><label class="check"><input type="checkbox" id="aiFb"${s.routing.fallback !== false ? " checked" : ""}> Si falla, probar con los otros motores</label><button class="btn btn-ghost btn-sm" id="aiRoute">Guardar</button></div>
          <p class="hint" style="margin:12px 0 0">Audios: ${s.transcribe ? '<span style="color:var(--good)">se transcriben solos</span> (Groq, OpenAI o Gemini).' : "para transcribirlos cargá una clave de Groq, OpenAI o Gemini."}</p>
        </div>
        ${usageCard}
        <div class="card mx-card"><h3><span class="ic">🎙️</span>ElevenLabs (voz del clon)</h3><p class="sub">Opcional: para que tu clon te responda con notas de voz.</p>
          ${s.elevenlabs ? `<div class="mx-prov-i on"><div class="top"><b>Clave cargada</b><span class="mono muted">•••• ${esc(s.elevenlabs.last4)}</span></div><button class="btn btn-danger btn-sm" id="elDel">Quitar</button></div>`
            : `<div class="mx-row"><input class="input" id="elKey" type="password" placeholder="Clave de ElevenLabs" style="flex:1" autocomplete="off"><button class="btn btn-primary btn-sm" id="elSave">Guardar</button></div>`}
        </div>
      </div>`;

    const reload = () => renderConnect(body);
    $("zkSave").onclick = (e) => busy(e.currentTarget, async () => { try{ await post("/zernio/key", {key: $("zkKey").value}); ok("Clave de Zernio guardada", "Ahora elegí el número de WhatsApp."); reload(); }catch(err){ fail(err); } });
    if($("zkChange")) $("zkChange").onclick = () => { $("zkForm").hidden = false; $("zkKey").focus(); };
    if($("zkDel")) $("zkDel").onclick = async () => {
      if(!(await K().confirmBox("Quitar la clave de Zernio", "La bandeja deja de recibir y mandar mensajes hasta que cargues otra.", "Quitar"))) return;
      try{ await del("/zernio/key"); reload(); }catch(err){ fail(err); }
    };
    $("whReg").onclick = (e) => busy(e.currentTarget, async () => { try{ await post("/zernio/webhook"); ok("Webhook registrado"); reload(); }catch(err){ fail(err); } });
    $("zDiag").onclick = (e) => busy(e.currentTarget, async () => {
      try{
        const d = await post("/zernio/diagnose");
        const allOk = d.checks.every((c) => c.ok);
        K().openModal(`<h2>Revisión de envío</h2>
          <p class="muted" style="margin-top:-4px">${allOk ? "Zernio deja mandar mensajes y audios. Si algún envío falló, el motivo está abajo." : "Encontramos qué impide mandar mensajes. Arreglalo en zernio.com y volvé a revisar."}</p>
          <div style="display:grid;gap:10px;margin:14px 0">${d.checks.map((c) => `<div class="mx-prov-i${c.ok ? " on" : ""}" style="${c.ok ? "" : "border-color:rgba(255,90,90,.55)"}"><div class="top"><b>${c.ok ? "✅" : "❌"} ${esc(c.title)}</b></div><div style="font-size:.9rem">${esc(c.detail)}</div></div>`).join("")}</div>
          ${d.recent.length ? `<h4 class="eyebrow" style="margin:6px 0 8px">Últimos envíos que fallaron</h4><div style="display:grid;gap:6px">${d.recent.map((r) => `<div class="mx-prov-i"><div class="muted" style="font-size:.78rem">${esc(r.what)} · ${K().fmtDateTime(r.at)}</div><div style="font-size:.88rem">${esc(r.error)}</div></div>`).join("")}</div>` : ""}
          <div class="mx-row" style="justify-content:flex-end;margin-top:16px"><button class="btn btn-ghost" data-close>Cerrar</button></div>`);
      }catch(err){ fail(err); }
    });
    $("whTest").onclick = (e) => busy(e.currentTarget, async () => { try{ await post("/zernio/webhook/test"); ok("Prueba enviada", "Zernio mandó un aviso de prueba a este servidor."); }catch(err){ fail(err); } });
    $("syncGo").onclick = (e) => busy(e.currentTarget, async () => { try{ const r = await post("/sync"); ok("Bandeja sincronizada", r.convs + " conversaciones y " + r.msgs + " mensajes."); reload(); }catch(err){ fail(err); } });
    body.querySelectorAll("[data-pv]").forEach((card) => {
      const id = card.dataset.pv;
      card.querySelector("[data-save]").onclick = (e) => busy(e.currentTarget, async () => {
        try{ const r = await post("/ai/key", {provider: id, key: card.querySelector("[data-key]").value, model: card.querySelector("[data-model]").value}); ok("Funciona", "Modelo " + r.model + " respondió “" + r.sample + "”."); reload(); }catch(err){ fail(err); }
      });
      const d = card.querySelector("[data-del]");
      if(d) d.onclick = async () => { try{ await del("/ai/key/" + id); reload(); }catch(err){ fail(err); } };
    });
    body.querySelectorAll("input[name=clModel]").forEach((r) => r.onchange = () => {
      const card = r.closest("[data-pv]"); card.querySelector("[data-model]").value = r.value;
      card.querySelectorAll(".cl-model").forEach((l) => l.classList.toggle("on", l.contains(r)));
    });
    if($("cuBgSave")) $("cuBgSave").onclick = (e) => busy(e.currentTarget, async () => { try{ await put("/ai/claude", {bgModel: $("cuBg").value}); ok("Guardado", "Los resúmenes y la memoria usan " + modelName($("cuBg").value) + "."); }catch(err){ fail(err); } });
    $("aiRoute").onclick = (e) => busy(e.currentTarget, async () => {
      const data = {fallback: $("aiFb").checked};
      body.querySelectorAll("[data-use]").forEach((sel) => { data[sel.dataset.use] = sel.value || null; });
      try{ await put("/ai/routing", data); ok("Guardado"); }catch(err){ fail(err); }
    });
    if($("elSave")) $("elSave").onclick = (e) => busy(e.currentTarget, async () => { try{ const r = await post("/ai/key", {provider: "elevenlabs", key: $("elKey").value}); ok("ElevenLabs conectado", r.voices.length + " voces disponibles. Elegí una en Mi clon."); reload(); }catch(err){ fail(err); } });
    if($("elDel")) $("elDel").onclick = async () => { try{ await del("/ai/key/elevenlabs"); reload(); }catch(err){ fail(err); } };

    if(s.zernio){
      try{
        const acc = await get("/zernio/accounts");
        const accItem = (a, plat, cur) => `<label class="mx-acc ${cur && cur.id === a.id ? "on" : ""}"><input type="radio" name="acc_${plat}" value="${esc(a.id)}"${cur && cur.id === a.id ? " checked" : ""}><div><b>${esc(plat === "instagram" ? "@" + (a.username || a.name) : a.name)}</b><small>${esc(plat === "instagram" ? a.name : a.phone)}${a.quality ? " · calidad " + esc(a.quality) : ""}${!a.active ? " · necesita reconectarse en Zernio" : ""}</small></div></label>`;
        $("zAcc").innerHTML = `
          <h4 class="eyebrow" style="margin:0 0 8px">WhatsApp</h4>
          ${acc.whatsapp.length ? acc.whatsapp.map((a) => accItem(a, "whatsapp", s.whatsapp)).join("") : '<p class="hint" style="margin:0 0 10px">No hay números de WhatsApp en tu cuenta de Zernio. Conectalo allá (Accounts → WhatsApp) y volvé.</p>'}
          <h4 class="eyebrow" style="margin:14px 0 8px">Instagram</h4>
          ${acc.instagram.length ? `<label class="mx-acc ${!s.instagram ? "on" : ""}"><input type="radio" name="acc_instagram" value=""${!s.instagram ? " checked" : ""}><div><b>No usar Instagram</b></div></label>` + acc.instagram.map((a) => accItem(a, "instagram", s.instagram)).join("") : '<p class="hint" style="margin:0">Sin cuentas de Instagram en Zernio.</p>'}`;
        $("zAcc").onchange = async (e) => {
          const r = e.target; if(r.type !== "radio") return;
          try{ const out = await post("/zernio/account", {platform: r.name === "acc_instagram" ? "instagram" : "whatsapp", id: r.value}); ok("Cuenta elegida", out.webhook ? "Webhook registrado: ya llegan los mensajes." : ""); reload(); }catch(err){ fail(err); }
        };
      }catch(err){ $("zAcc").innerHTML = `<p class="error-msg">${esc(errMsg(err))}</p>`; }
    }
  }

  window.AdminMensajes = {render, leave};
})();
