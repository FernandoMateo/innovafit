/* Menú móvil del panel (≤ 900 px): barra inferior estilo app con una gota líquida que viaja
   a la sección activa, barra superior compacta y hoja "Más" con todas las secciones.
   Se arma a partir del menú lateral (.rail), así respeta los permisos de cada usuario. */
(() => {
  const {pb} = UI;
  const rail = document.querySelector(".rail");
  if(!rail) return;
  const shell = rail.parentElement;
  const LABEL = {resumen: "Inicio", inscripciones: "Leads"};
  const PRIMARY = [["resumen", "ventas"], ["mensajes"], ["pipeline"], ["inscripciones", "seguimiento"]];
  const links = () => [...rail.querySelectorAll(".rail-links a[data-nav]")].filter((a) => !a.hidden);
  const labelOf = (a) => LABEL[a.dataset.nav] || a.querySelector("span")?.textContent.trim() || a.dataset.nav;
  const iconOf = (a) => a.querySelector("svg")?.outerHTML || "";
  const MORE_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';
  const BELL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 01-3.4 0"/></svg>';

  /* ---------- estructura ---------- */
  shell.insertAdjacentHTML("afterbegin", `<header class="m-top" id="mTop"><img src="/assets/innovafit-logo.png" alt="InnovaFit"><b id="mTitle"></b>
      <button class="m-topbtn" id="mBell" aria-label="App y avisos">${BELL}<i hidden></i></button></header>`);
  shell.insertAdjacentHTML("beforeend", `
    <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><filter id="dockGoo"><feGaussianBlur in="SourceGraphic" stdDeviation="7" result="b"/><feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10" result="g"/><feComposite in="SourceGraphic" in2="g" operator="atop"/></filter></defs></svg>
    <nav class="dock" id="dock" aria-label="Menú principal">
      <div class="dock-shadow"></div>
      <div class="dock-goo"><div class="dock-bar"></div><div class="dock-bx" id="dockBx"><div class="dock-blob" id="dockBlob"></div></div></div>
      <div class="dock-items" id="dockItems"></div>
    </nav>
    <div class="m-scrim" id="mScrim"></div>
    <section class="m-sheet" id="mSheet" role="dialog" aria-label="Todas las secciones" aria-hidden="true">
      <div class="m-grab" id="mGrab"><span></span></div>
      <div class="m-me" id="mMe"></div>
      <div class="m-grid" id="mGrid"></div>
      <div class="m-actions" id="mActions"></div>
    </section>`);
  const $ = (id) => document.getElementById(id);
  const dock = $("dock"), items = $("dockItems"), sheet = $("mSheet"), scrim = $("mScrim");

  function primary(){
    const vis = links();
    const out = [];
    for(const alts of PRIMARY){ const a = alts.map((n) => vis.find((x) => x.dataset.nav === n)).find(Boolean); if(a && !out.includes(a)) out.push(a); }
    for(const a of vis){ if(out.length >= 4) break; if(!out.includes(a)) out.push(a); }
    return out.slice(0, 4);
  }

  let sig = "";
  function build(){
    const prim = primary();
    const s = prim.map((a) => a.dataset.nav).join(",");
    if(s !== sig){
      sig = s;
      items.innerHTML = prim.map((a) => `<a class="dock-i" href="${a.getAttribute("href")}" data-nav="${a.dataset.nav}"><span class="dock-ic">${iconOf(a)}<b class="dock-n" hidden></b></span><span class="dock-l">${labelOf(a)}</span></a>`).join("")
        + `<button class="dock-i" data-more type="button"><span class="dock-ic">${MORE_IC}<b class="dock-n dot" hidden></b></span><span class="dock-l">Más</span></button>`;
    }
    sync(true);
  }

  /* ---------- la gota ---------- */
  let lastIdx = -1;
  function sync(instant){
    const cur = rail.querySelector(".rail-links a.on");
    const nav = cur && cur.dataset.nav;
    const list = [...items.children];
    let idx = list.findIndex((x) => x.dataset.nav === nav);
    const more = list[list.length - 1];
    if(idx < 0) idx = list.length - 1; // sección que no está en la barra → la gota va a "Más"
    list.forEach((x, i) => x.classList.toggle("on", i === idx));
    if(more) more.querySelector(".dock-l").textContent = idx === list.length - 1 && cur ? labelOf(cur) : "Más";
    $("mTitle").textContent = cur ? labelOf(cur) : "";
    const el = list[idx]; if(!el) return;
    const bx = $("dockBx");
    bx.style.width = el.offsetWidth + "px";
    bx.style.transition = instant || lastIdx < 0 ? "none" : "";
    bx.style.transform = `translateX(${el.offsetLeft}px)`;
    if(!instant && lastIdx >= 0 && lastIdx !== idx){
      const blob = $("dockBlob");
      blob.classList.remove("go"); void blob.offsetWidth; blob.classList.add("go");
    }
    lastIdx = idx;
    paintGrid();
  }

  // gotita que se expande donde tocás
  function drip(el, e){
    const r = el.getBoundingClientRect();
    const d = document.createElement("i");
    d.className = "m-drip";
    const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left, y = (e.touches ? e.touches[0].clientY : e.clientY) - r.top;
    d.style.left = x + "px"; d.style.top = y + "px";
    el.appendChild(d);
    setTimeout(() => d.remove(), 650);
  }
  items.addEventListener("pointerdown", (e) => { const it = e.target.closest(".dock-i"); if(it) drip(it, e); });
  items.addEventListener("click", (e) => {
    const it = e.target.closest(".dock-i"); if(!it) return;
    if(it.hasAttribute("data-more")){ e.preventDefault(); toggleSheet(true); }
    if(navigator.vibrate) navigator.vibrate(8);
  });

  /* ---------- hoja "Más" ---------- */
  function paintGrid(){
    const cur = rail.querySelector(".rail-links a.on");
    $("mGrid").innerHTML = links().map((a, i) => `<a class="m-tile${a === cur ? " on" : ""}" href="${a.getAttribute("href")}" style="--i:${i}"><span>${iconOf(a)}${a.querySelector(".rail-badge") ? `<b>${a.querySelector(".rail-badge").textContent}</b>` : ""}</span><small>${labelOf(a)}</small></a>`).join("");
  }
  function paintMe(){
    const n = $("meName")?.textContent || "", m = $("me")?.textContent || "";
    const av = $("meAv")?.outerHTML.replace('id="meAv"', "") || "";
    $("mMe").innerHTML = `${av}<div><b>${UI.esc(n)}</b><small>${UI.esc(m)}</small></div>`;
    $("mActions").innerHTML = `<button class="m-act" data-a="app">${BELL}<span>App y avisos</span></button>
      <a class="m-act" href="/" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M14 3h7v7M21 3l-9 9M19 14v5a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h5"/></svg><span>Ver sitio</span></a>
      <button class="m-act out" data-a="out"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/></svg><span>Salir</span></button>`;
  }
  function toggleSheet(open){
    if(open){ paintMe(); paintGrid(); }
    document.body.classList.toggle("m-sheet-open", open);
    sheet.setAttribute("aria-hidden", open ? "false" : "true");
    sheet.style.transform = "";
  }
  scrim.onclick = () => toggleSheet(false);
  $("mGrid").addEventListener("click", (e) => { const t = e.target.closest(".m-tile"); if(t){ drip(t, e); setTimeout(() => toggleSheet(false), 140); } });
  $("mActions").addEventListener("click", (e) => {
    const b = e.target.closest("[data-a]"); if(!b) return;
    toggleSheet(false);
    if(b.dataset.a === "app") window.AdminApp?.open();
    if(b.dataset.a === "out") $("logout")?.click();
  });
  document.addEventListener("keydown", (e) => { if(e.key === "Escape" && document.body.classList.contains("m-sheet-open")) toggleSheet(false); });
  // deslizar hacia abajo para cerrar
  let y0 = null, dy = 0;
  const grab = (e) => { if(sheet.scrollTop > 0 && !e.target.closest("#mGrab")) return; y0 = e.touches[0].clientY; dy = 0; sheet.style.transition = "none"; };
  sheet.addEventListener("touchstart", grab, {passive: true});
  sheet.addEventListener("touchmove", (e) => { if(y0 === null) return; dy = Math.max(0, e.touches[0].clientY - y0); sheet.style.transform = `translateY(${dy}px)`; }, {passive: true});
  sheet.addEventListener("touchend", () => { if(y0 === null) return; sheet.style.transition = ""; y0 = null; if(dy > 90) toggleSheet(false); else sheet.style.transform = ""; });

  $("mBell").onclick = () => window.AdminApp?.open();

  /* ---------- contadores ---------- */
  async function counts(){
    if(!pb.authStore.isValid || getComputedStyle(dock).display === "none") return;
    const unread = await pb.collection("wa_conversations").getList(1, 1, {filter: "unread > 0 && status = 'open'", fields: "id"}).then((r) => r.totalItems).catch(() => 0);
    for(const it of items.querySelectorAll(".dock-i[data-nav]")){
      const b = it.querySelector(".dock-n");
      const src = rail.querySelector(`.rail-links a[data-nav="${it.dataset.nav}"] .rail-badge`);
      const n = it.dataset.nav === "mensajes" ? unread : src ? src.textContent : 0;
      b.hidden = !n || n === "0"; b.textContent = +n > 99 ? "99+" : n;
    }
    const prim = new Set([...items.querySelectorAll(".dock-i[data-nav]")].map((x) => x.dataset.nav));
    const hidden = links().some((a) => !prim.has(a.dataset.nav) && a.querySelector(".rail-badge, .sys-dot:not([hidden])"));
    items.querySelector("[data-more] .dock-n").hidden = !hidden;
    $("mBell").querySelector("i").hidden = !(window.AdminApp && AdminApp.pending());
  }
  setInterval(counts, 30000);

  /* ---------- seguir al menú lateral ---------- */
  const mo = new MutationObserver(() => { clearTimeout(mo.t); mo.t = setTimeout(() => { build(); sync(false); counts(); }, 30); });
  mo.observe(rail, {subtree: true, attributes: true, attributeFilter: ["class", "hidden"], childList: true});
  window.addEventListener("resize", () => sync(true));
  // teclado abierto: escondemos la barra para que no tape lo que escribís
  document.addEventListener("focusin", (e) => { if(e.target.matches("input,textarea,select,[contenteditable]")) document.body.classList.add("m-kb"); });
  document.addEventListener("focusout", () => setTimeout(() => { if(!document.activeElement || !document.activeElement.matches("input,textarea,select,[contenteditable]")) document.body.classList.remove("m-kb"); }, 60));
  build();
  setTimeout(counts, 1500);
})();
