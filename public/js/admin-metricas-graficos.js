// Gráficos de Mensajes → Métricas. Cada función recibe datos y devuelve SVG (o monta el cerebro en un canvas).
// Tres colores con significado fijo: verde = avanzó, azul = Giselle respondió bien y el cliente no volvió,
// naranja = pudimos hacerlo mejor. Gris = todavía no se sabe.
(function(){
  "use strict";
  const {esc} = UI;
  const num = (v, d = 0) => (v == null ? "—" : (+v).toLocaleString("es-MX", {maximumFractionDigits: d}));
  const clientes = (n) => num(n) + (n === 1 ? " cliente" : " clientes");
  const TONE = {
    todos: "x", volvio: "x", nunca: "x", venta: "ok", sin_concluir: "ok", avanzo: "ok", espera: "ok",
    activa: "x", sin_respuesta: "x", no_quiso: "x", silencio: "b", bien: "b", mejorable: "o", fallo: "o",
  };
  const COL = {ok: "var(--m-ok)", b: "var(--m-cl)", o: "var(--m-ai)", x: "#6f6a63"};
  const smooth = (p) => p.map((q, i) => { if(!i) return `M${q[0]} ${q[1]}`; const a = p[i - 1], m = (a[0] + q[0]) / 2; return `C${m} ${a[1]} ${m} ${q[1]} ${q[0]} ${q[1]}`; }).join("");

  /* ---------- recorrido de los clientes ---------- */
  function sankey(flow, labels){
    const colOf = {todos: 0, volvio: 1, nunca: 1, bien: 3, mejorable: 3, fallo: 3};
    const names = {todos: "Atendidos por Giselle", volvio: "Le volvieron a escribir", nunca: "Nunca contestaron", ...labels};
    const order = ["todos", "volvio", "nunca", "venta", "sin_concluir", "avanzo", "espera", "activa", "sin_respuesta", "no_quiso", "silencio", "bien", "mejorable", "fallo"];
    const N = {};
    const node = (k) => N[k] || (N[k] = {k, c: colOf[k] ?? 2, i: 0, o: 0});
    flow.forEach((f) => { node(f.from).o += f.n; node(f.to).i += f.n; });
    const W = 1000, HH = 470, T = 14, gap = 30, bw = 12, X = [0, 270, 545, 850];
    const cols = [0, 1, 2, 3].map((c) => order.map((k) => N[k]).filter((n) => n && n.c === c));
    const total = N.todos ? N.todos.o : 1;
    const k = Math.min(...cols.filter((l) => l.length).map((l) => (HH - 2 * T - gap * (l.length - 1)) / total));
    cols.forEach((l) => {
      const sum = l.reduce((s, n) => s + Math.max(n.i, n.o) * k, 0) + gap * (l.length - 1);
      let y = l[0] && l[0].c === 3 ? Math.max(T, HH - T - sum) : T + (HH - 2 * T - sum) / 2;
      l.forEach((n) => { n.h = Math.max(2, Math.max(n.i, n.o) * k); n.y = y; n.yi = y; n.yo = y; y += n.h + gap; });
    });
    const links = flow.slice().sort((a, b) => order.indexOf(a.from) - order.indexOf(b.from) || order.indexOf(a.to) - order.indexOf(b.to)).map((f) => {
      const a = N[f.from], b = N[f.to], h = Math.max(1.5, f.n * k), x0 = X[a.c] + bw + 1, x1 = X[b.c] - 1, m = (x0 + x1) / 2;
      const y0 = a.yo + h / 2, y1 = b.yi + h / 2; a.yo += h; b.yi += h;
      return `<path class="flow" d="M${x0} ${y0}C${m} ${y0} ${m} ${y1} ${x1} ${y1}" stroke="${COL[TONE[f.to]]}" stroke-width="${h}" data-tip="${esc(names[f.from] + " → " + names[f.to] + "\n" + clientes(f.n) + " · " + num(f.n / total * 100, 1) + "% del total")}"/>`;
    }).join("");
    const nodes = Object.values(N).map((n) => {
      const v = Math.max(n.i, n.o), x = X[n.c], cy = n.y + n.h / 2;
      const pick = n.c === 2 || n.c === 3 ? ` data-pick="${n.k}" tabindex="0" role="button" aria-label="${esc(names[n.k] + ": " + clientes(v) + ". Ver ejemplos")}"` : "";
      return `<g class="node"${pick}><rect x="${x}" y="${n.y}" width="${bw}" height="${n.h}" rx="3" fill="${COL[TONE[n.k]]}"/><rect class="hit" x="${x}" y="${n.y - 8}" width="150" height="${Math.max(30, n.h + 16)}"/>
        <text class="big" x="${x + bw + 8}" y="${cy - 1}">${num(v)}</text><text x="${x + bw + 8}" y="${cy + 14}">${esc(names[n.k])}</text></g>`;
    }).join("");
    return `<div class="mt-scroll"><svg class="mt-svg sankey" viewBox="0 0 ${W} ${HH}" role="group" aria-label="Recorrido de los clientes">${links}${nodes}</svg></div>`;
  }

  /* ---------- anillo de causas ---------- */
  function ring(list, center, sub){
    const total = list.reduce((s, x) => s + x.n, 0) || 1, R = 78, C = 2 * Math.PI * R;
    let at = 0;
    const arcs = list.filter((x) => x.n).map((x) => { const len = x.n / total * C, g = list.filter((y) => y.n).length > 1 ? 4 : 0; const s = `<circle r="${R}" cx="100" cy="100" fill="none" stroke="${x.color}" stroke-width="18" stroke-dasharray="${Math.max(1, len - g)} ${C}" stroke-dashoffset="${-at}" transform="rotate(-90 100 100)" data-tip="${esc(x.label + "\n" + clientes(x.n) + " · " + num(x.n / total * 100, 1) + "%")}"/>`; at += len; return s; }).join("");
    return `<svg class="mt-ring" viewBox="0 0 200 200" role="img" aria-label="${esc(list.map((x) => x.label + ": " + x.n).join(", "))}"><circle r="${R}" cx="100" cy="100" fill="none" stroke="rgba(255,255,255,.06)" stroke-width="18"/>${arcs}<text x="100" y="104" text-anchor="middle" class="c">${esc(center)}</text><text x="100" y="124" text-anchor="middle">${esc(sub)}</text></svg>`;
  }

  /* ---------- curva: cuántos siguen después de cada respuesta ---------- */
  function survival(list){
    const W = 560, HH = 290, L = 40, T = 26, B = 40, w = W - L - 14, h = HH - T - B;
    const x = (i) => L + (i / (list.length - 1)) * w, y = (v) => T + h - (v / 100) * h;
    const p = list.map((s, i) => [x(i), y(s.alive == null ? 100 : s.alive)]);
    let worst = 1; list.forEach((s, i) => { if(i && s.lost > list[worst].lost) worst = i; });
    const name = (i) => (i === 0 ? "Inicio" : i === list.length - 1 ? "7 o más" : String(i - 1));
    return `<svg class="mt-svg" viewBox="0 0 ${W} ${HH}" role="img" aria-label="De cada 100 clientes, cuántos siguen en la charla después de cada respuesta"><defs><linearGradient id="gSurv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3987e5" stop-opacity=".5"/><stop offset="1" stop-color="#3987e5" stop-opacity=".03"/></linearGradient></defs>
      ${[0, 50, 100].map((v) => `<line class="grid" x1="${L}" x2="${W - 14}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`).join("")}
      <path d="${smooth(p)}L${x(list.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z" fill="url(#gSurv)"/><path d="${smooth(p)}" fill="none" stroke="var(--m-cl)" stroke-width="2.5"/>
      ${list[worst].lost ? `<line x1="${p[worst][0]}" x2="${p[worst][0]}" y1="${T - 6}" y2="${y(0)}" stroke="var(--m-ai)" stroke-dasharray="3 4"/><text class="mark" x="${p[worst][0] + (worst > 5 ? -8 : 8)}" y="${T - 10}" text-anchor="${worst > 5 ? "end" : "start"}">Acá se va la mayoría: ${clientes(list[worst].lost)}</text>` : ""}
      ${p.map((q, i) => `<circle cx="${q[0]}" cy="${q[1]}" r="5" fill="${i === worst && list[worst].lost ? "var(--m-ai)" : "var(--m-cl)"}" stroke="var(--card)" stroke-width="2"/><text x="${q[0]}" y="${HH - 20}" text-anchor="middle">${name(i)}</text>`).join("")}
      <text x="${L + w / 2}" y="${HH - 3}" text-anchor="middle">Mensajes de Giselle que el cliente contestó antes de irse</text>
      ${list.map((s, i) => `<rect class="hit" x="${x(i) - w / list.length / 2}" y="${T}" width="${w / list.length}" height="${h}" data-tip="${esc((i ? (i === list.length - 1 ? "Después de contestar 7 o más" : i === 1 ? "Sin contestar ninguno" : "Después de contestar " + (i - 1)) + "\nSe fueron " + clientes(s.lost) + "\n" : "") + "Siguen o avanzaron: " + num(s.alive, 1) + "%")}"/>`).join("")}</svg>`;
  }

  /* ---------- constelación: cada punto es un cliente ---------- */
  const groupOf = (c) => (c.outcome === "silencio" ? (c.cause === "bien" ? "b" : "o") : TONE[c.outcome]);
  function stars(cases, dateFmt){
    const W = 1000, HH = 380, L = 40, T = 16, B = 34, w = W - L - 16, h = HH - T - B;
    const t = cases.map((c) => +new Date(c.at)), a = Math.min(...t), b = Math.max(...t, a + 36e5), top = Math.max(4, ...cases.map((c) => c.msgs));
    const x = (v) => L + 10 + ((v - a) / (b - a)) * (w - 20), y = (v) => T + h - 8 - (Math.sqrt(v) / Math.sqrt(top)) * (h - 20);
    const jit = (id) => { let s = 0; for(const ch of id) s = (s * 31 + ch.charCodeAt(0)) % 997; return (s / 997 - .5) * 16; };
    const pts = cases.map((c, i) => ({c, x: x(t[i]), y: y(c.msgs) + jit(c.id), g: groupOf(c)}));
    // cada punto se une con su vecino más cercano del mismo color
    const near = pts.map((p) => { let m = null, d = 70; for(const q of pts) if(q !== p && q.g === p.g){ const e = Math.hypot(q.x - p.x, q.y - p.y); if(e < d){ d = e; m = q; } } return m ? `<line x1="${p.x}" y1="${p.y}" x2="${m.x}" y2="${m.y}" stroke="${COL[p.g]}"/>` : ""; }).join("");
    const ticks = [0, 1, 3, 6, 10, 20, 40].filter((v) => v <= top);
    return `<div class="mt-scroll"><svg class="mt-svg stars" viewBox="0 0 ${W} ${HH}" role="group" aria-label="Cada punto es un cliente">
      ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - 16}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
      ${[0, .25, .5, .75, 1].map((k) => `<text x="${x(a + (b - a) * k)}" y="${HH - 6}" text-anchor="${k ? k === 1 ? "end" : "middle" : "start"}">${dateFmt(a + (b - a) * k)}</text>`).join("")}
      <g opacity=".28">${near}</g>
      ${pts.map((p) => `<g class="star" data-case="${p.c.id}"><circle class="hit" cx="${p.x}" cy="${p.y}" r="12"/><circle class="dot" cx="${p.x}" cy="${p.y}" r="${p.g === "x" ? 4 : 5.5}" fill="${COL[p.g]}" stroke="var(--card)" stroke-width="1.5"/><title>${esc(p.c.name)}</title></g>`).join("")}</svg></div>`;
  }

  /* ---------- mapa de temas ---------- */
  function bubbles(list){
    const W = 560, HH = 330, L = 44, T = 14, B = 40, w = W - L - 16, h = HH - T - B;
    const ns = list.map((t) => t.n), rs = list.map((t) => (t.avanzo / t.n) * 100), n0 = Math.min(...ns), n1 = Math.max(...ns, n0 + 1);
    // la escala vertical se ajusta a los datos (de 20 puntos como mínimo) y lleva sus números
    let v0 = Math.max(0, Math.floor((Math.min(...rs) - 5) / 10) * 10), v1 = Math.min(100, Math.ceil((Math.max(...rs) + 5) / 10) * 10); if(v1 - v0 < 20) v0 = Math.max(0, v1 - 20);
    const x = (v) => L + 24 + ((v - n0) / (n1 - n0)) * (w - 60), y = (v) => T + h - ((v - v0) / (v1 - v0)) * h;
    const most = Math.max(1, ...list.map((z) => z.bien + z.mejorable + z.fallo)), size = (t) => 6 + 13 * Math.sqrt((t.bien + t.mejorable + t.fallo) / most);
    const placed = list.map((t) => { const cx = x(t.n), cy = y((t.avanzo / t.n) * 100), r = size(t) - 2; return [cx - r, cy - r, cx + r, cy + r]; });
    const items = list.map((t) => ({...t, go: (t.avanzo / t.n) * 100, lost: t.bien + t.mejorable + t.fallo})).sort((p, q) => q.n - p.n).map((t) => {
      const r = size(t);
      const cx = x(t.n), cy = y(t.go), end = cx > W * .6, wide = t.label.length * 6;
      let ly = cy + 4;
      const box = (v) => [end ? cx - r - 5 - wide : cx + r + 5, v - 11, end ? cx - r - 5 : cx + r + 5 + wide, v + 3];
      for(let i = 0; i < 16 && placed.some((q) => { const z = box(ly); return z[0] < q[2] && z[2] > q[0] && z[1] < q[3] && z[3] > q[1]; }); i++) ly += (i % 2 ? 1 : -1) * 12 * (i + 1) * .5;
      const z = box(ly), fits = ly > T + 6 && ly < T + h + 4 && z[0] > L - 6 && z[2] < W; if(fits) placed.push(z);
      return `<g><circle cx="${cx}" cy="${cy}" r="${r}" fill="var(--m-cl)" fill-opacity=".34" stroke="var(--m-cl)" stroke-width="2" data-tip="${esc(t.label + "\n" + clientes(t.n) + "\nAvanzaron: " + num(t.go) + "%\nDejaron de responder: " + t.lost)}"/>${fits ? `<text x="${end ? cx - r - 5 : cx + r + 5}" y="${ly}" text-anchor="${end ? "end" : "start"}" class="lab">${esc(t.label)}</text>` : ""}</g>`;
    }).join("");
    return `<svg class="mt-svg" viewBox="0 0 ${W} ${HH}" role="img" aria-label="Temas: cuántos clientes preguntan y qué parte avanza">${[v0, (v0 + v1) / 2, v1].map((v) => `<line class="grid" x1="${L}" x2="${W - 16}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 7}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`).join("")}${items}<text x="${L}" y="${HH - 6}">Preguntan menos (${num(n0)})</text><text x="${W - 16}" y="${HH - 6}" text-anchor="end">Preguntan más (${num(n1)}) →</text></svg>`;
  }

  /* ---------- pulso: la IA hacia arriba, los clientes hacia abajo ---------- */
  function pulse(days, lbl){
    if(days.length < 2) return "";
    const W = 1000, HH = 250, L = 34, w = W - L - 8, mid = 112, h = 98, max = Math.max(1, ...days.flatMap((d) => [d.ai, d.client]));
    const x = (i) => L + (i / (days.length - 1)) * w, up = days.map((d, i) => [x(i), mid - (d.ai / max) * h]), dn = days.map((d, i) => [x(i), mid + (d.client / max) * h]);
    const area = (p) => `${smooth(p)}L${x(days.length - 1)} ${mid}L${x(0)} ${mid}Z`, step = w / days.length, ev = Math.ceil(days.length / 10);
    return `<div class="mt-legend"><span><i style="background:var(--m-ai)"></i>Giselle (arriba)</span><span><i style="background:var(--m-cl)"></i>Clientes (abajo)</span></div><div class="mt-scroll"><svg class="mt-svg" viewBox="0 0 ${W} ${HH}" role="img" aria-label="Mensajes por día de Giselle y de los clientes"><defs><linearGradient id="gUp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eb6a2c" stop-opacity=".75"/><stop offset="1" stop-color="#eb6a2c" stop-opacity=".12"/></linearGradient><linearGradient id="gDn" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#3987e5" stop-opacity=".75"/><stop offset="1" stop-color="#3987e5" stop-opacity=".12"/></linearGradient></defs>
      <path d="${area(up)}" fill="url(#gUp)"/><path d="${area(dn)}" fill="url(#gDn)"/><path d="${smooth(up)}" fill="none" stroke="var(--m-ai)" stroke-width="2"/><path d="${smooth(dn)}" fill="none" stroke="var(--m-cl)" stroke-width="2"/><line class="grid" x1="${L}" x2="${W - 8}" y1="${mid}" y2="${mid}"/>
      <text x="${L - 6}" y="${mid - h + 8}" text-anchor="end">${num(max)}</text><text x="${L - 6}" y="${mid + h}" text-anchor="end">${num(max)}</text>
      ${days.map((d, i) => (i % ev ? "" : `<text x="${x(i)}" y="${HH - 6}" text-anchor="${i ? "middle" : "start"}">${lbl(d.day)}</text>`)).join("")}
      ${days.map((d, i) => `<rect class="hit" x="${x(i) - step / 2}" y="6" width="${step}" height="${HH - 34}" data-tip="${esc(lbl(d.day) + "\nGiselle: " + d.ai + "\nClientes: " + d.client + "\nCharlas nuevas: " + d.convs + (d.known ? "\nLe contestaron: " + num(d.answered / d.known * 100) + "%" : ""))}"/>`).join("")}</svg></div>`;
  }

  /* ---------- reloj de la semana: cada anillo es un día ---------- */
  function clock(m){
    const D7 = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"], max = Math.max(1, ...m.flat()), C = 170, r0 = 42, rw = 15;
    const P = (r, a) => [C + r * Math.sin(a), C - r * Math.cos(a)].map((v) => v.toFixed(1)).join(" ");
    let best = [0, 0]; m.forEach((r, d) => r.forEach((n, h) => { if(n > m[best[0]][best[1]]) best = [d, h]; }));
    const cells = m.map((row, d) => row.map((n, h) => { const a = h / 24 * 2 * Math.PI + .012, b = (h + 1) / 24 * 2 * Math.PI - .012, r = r0 + d * rw, q = r + rw - 2; return `<path d="M${P(r, a)}A${r} ${r} 0 0 1 ${P(r, b)}L${P(q, b)}A${q} ${q} 0 0 0 ${P(q, a)}Z" style="fill:${n ? `color-mix(in srgb,var(--m-cl) ${Math.round(20 + n / max * 80)}%,var(--card))` : "rgba(255,255,255,.04)"}" data-tip="${D7[d]}, ${h}:00 a ${h + 1}:00\n${num(n)} ${n === 1 ? "mensaje" : "mensajes"}"/>`; }).join("")).join("");
    return `<svg class="mt-svg clock" viewBox="0 0 340 340" role="img" aria-label="Mensajes de clientes por día y hora">${cells}${[0, 6, 12, 18].map((h) => { const a = h / 24 * 2 * Math.PI, r = r0 + 7 * rw + 10; return `<text x="${C + r * Math.sin(a)}" y="${C - r * Math.cos(a) + 4}" text-anchor="middle">${h}h</text>`; }).join("")}</svg><p class="mt-note" style="text-align:center">Del centro hacia afuera: lunes a domingo. El momento con más mensajes es el <b>${D7[best[0]].toLowerCase()} a las ${best[1]}:00</b>.</p>`;
  }

  /* ---------- posición en una escala, con el promedio marcado ---------- */
  function dots(list, avg){
    return `<div class="mt-dots">${list.map((x) => `<details class="mt-dot${x.n < 10 ? " few" : ""}"><summary><span>${esc(x.label)}</span><em>${x.rate == null ? "—" : num(x.rate) + "%"} <small>de ${num(x.n)}</small></em><i data-tip="${esc(x.label + "\n" + num(x.rate, 1) + "% contestados\nPromedio general: " + num(avg, 1) + "%")}">${avg != null ? `<s style="left:${avg}%"></s>` : ""}${x.rate != null && avg != null ? `<u style="left:${Math.min(avg, x.rate)}%;width:${Math.abs(x.rate - avg)}%"></u>` : ""}${x.rate != null ? `<b style="left:${x.rate}%"></b>` : ""}</i></summary>${examples(x)}</details>`).join("")}</div>`;
  }
  const examples = (x) => {
    const one = (e, yes) => `<a class="mt-ex ${yes ? "yes" : "no"}" href="#/mensajes/bandeja?c=${encodeURIComponent(e.id)}"><small>${yes ? "Le contestaron" : "No le contestaron"} · ${esc(e.name)}</small><q>${esc(e.reply)}</q>${yes && e.after ? `<span>Cliente: «${esc(e.after)}»</span>` : ""}</a>`;
    const l = [...(x.yes || []).map((e) => one(e, 1)), ...(x.no || []).map((e) => one(e, 0))];
    return l.length ? `<div class="mt-exs">${l.join("")}</div>` : `<p class="mt-note">Sin ejemplos con texto en este período.</p>`;
  };

  /* ---------- el cerebro: nube de puntos con pliegues que gira despacio ---------- */
  function brain(canvas, stage){
    const ctx = canvas.getContext("2d"), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let sd = 11; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
    const pts = [];
    for(let i = 0; i < 14000 && pts.length < 4600; i++){
      const u = rnd() * 2 - 1, th = rnd() * 2 * Math.PI, s = Math.sqrt(1 - u * u), X = s * Math.cos(th), Y = u, Z = s * Math.sin(th);
      // surcos: se dejan solo los puntos de los pliegues
      const fold = Math.sin(9 * Y + 3.2 * Math.sin(4 * Z + 2 * X) + 2 * Math.sin(5 * X + 3 * Y)) * Math.cos(6 * Z + 2.6 * Math.sin(5 * Y));
      if(Math.abs(fold) < .34 && rnd() > .12) continue;
      const side = X < 0 ? -1 : 1, r = 1 + Math.abs(fold) * .07;
      let y = Y * .72 * r; if(y > .3) y = .3 + (y - .3) * .45; // base más plana
      pts.push({x: side * (.05 + Math.abs(X) * .7 * r), y: y - (Z < -.2 ? 0 : .02), z: Z * 1.02 * r, v: Math.abs(fold)});
    }
    for(let i = 0; i < 620; i++){ const u = rnd() * 2 - 1, th = rnd() * 6.283, s = Math.sqrt(1 - u * u); pts.push({x: s * Math.cos(th) * .42, y: .52 + u * .2, z: -.66 + s * Math.sin(th) * .3, v: Math.abs(Math.sin(u * 16)) > .5 ? .9 : .15}); }
    for(let i = 0; i < 240; i++){ const k = rnd(), th = rnd() * 6.283, r = .15 - k * .06; pts.push({x: Math.cos(th) * r, y: .46 + k * .55, z: -.28 - k * .16 + Math.sin(th) * r, v: .5}); }
    const hubs = Array.from({length: 46}, () => pts[Math.floor(rnd() * 4000)]);
    const wires = []; hubs.forEach((a, i) => hubs.map((b, j) => [j, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)]).filter((q) => q[0] > i).sort((p, q) => p[1] - q[1]).slice(0, 2).forEach((q) => wires.push([a, hubs[q[0]], rnd()])));
    let raf = 0, hover = null;
    const draw = (time) => {
      if(!canvas.isConnected) return cancelAnimationFrame(raf);
      const w = stage.clientWidth, h = stage.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
      if(canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)){ canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
      const small = w < 820, bh = small ? 300 : h, t = still ? 0 : time / 1000, S = Math.min(small ? w * .36 : w * .2, bh * .4);
      const cx = w / 2, cy = bh / 2 - 6 + Math.sin(t * .9) * 8, a = .95 + (still ? 0 : Math.sin(t * .22) * .75), ca = Math.cos(a), sa = Math.sin(a), tilt = -.12;
      const pj = (p) => { const x = p.x * ca + p.z * sa, z = -p.x * sa + p.z * ca, y = p.y * Math.cos(tilt) - z * Math.sin(tilt), k = 3.4 / (3.4 - z); return [cx + x * S * k, cy + y * S * k, z]; };
      const g = ctx.createRadialGradient(cx, cy, 10, cx, cy, S * 1.7); g.addColorStop(0, "rgba(255,138,51,.24)"); g.addColorStop(1, "rgba(255,138,51,0)"); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      for(const p of pts){ const q = pj(p), d = (q[2] + 1.1) / 2.2, wave = .5 + .5 * Math.sin(t * 1.6 + p.z * 4 + p.y * 3); ctx.globalAlpha = Math.max(.05, Math.min(1, (.12 + d * d * 1.1) * (.2 + p.v))); ctx.fillStyle = wave > .93 ? "#ffe9b0" : d > .55 ? "#ff9d4d" : "#b5522a"; const r = .8 + d * 1.5; ctx.fillRect(q[0] - r / 2, q[1] - r / 2, r, r); }
      ctx.lineWidth = 1;
      for(const [p, q, o] of wires){ const A = pj(p), B = pj(q), d = (A[2] + B[2] + 2) / 4; ctx.globalAlpha = .03 + Math.max(0, d) * .13; ctx.strokeStyle = "#ffc93c"; ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.stroke(); const k = (t * .35 + o) % 1; ctx.globalAlpha = Math.max(0, d); ctx.fillStyle = "#fff3cf"; ctx.beginPath(); ctx.arc(A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, 1.7, 0, 7); ctx.fill(); }
      // cada sugerencia se conecta con una neurona
      if(!small){
        const o = stage.getBoundingClientRect();
        stage.querySelectorAll("[data-lesson]").forEach((b, i) => {
          const r = b.getBoundingClientRect(), left = r.left + r.width / 2 < o.left + w / 2, x0 = (left ? r.right : r.left) - o.left, y0 = r.top + r.height / 2 - o.top, N = pj(hubs[i * 5 % hubs.length]), on = b === hover || b.classList.contains("on");
          const m = (x0 + N[0]) / 2; ctx.globalAlpha = on ? .95 : .3; ctx.strokeStyle = on ? "#ffc93c" : "#ff9d4d"; ctx.lineWidth = on ? 2 : 1; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.bezierCurveTo(m, y0, m, N[1], N[0], N[1]); ctx.stroke();
          ctx.globalAlpha = 1; ctx.fillStyle = on ? "#ffc93c" : "#ff9d4d"; ctx.beginPath(); ctx.arc(N[0], N[1], on ? 6 : 3.5, 0, 7); ctx.fill();
        });
      }
      ctx.globalAlpha = 1;
      if(!still) raf = requestAnimationFrame(draw);
    };
    const over = (e) => { hover = e.type === "pointerleave" ? null : e.target.closest("[data-lesson]"); if(still) requestAnimationFrame(draw); };
    stage.addEventListener("pointerover", over); stage.addEventListener("pointerleave", over); stage.addEventListener("focusin", over);
    if(still) new ResizeObserver(() => requestAnimationFrame(draw)).observe(stage);
    raf = requestAnimationFrame(draw);
  }

  window.MetricasGraficos = {sankey, ring, survival, stars, bubbles, pulse, clock, dots, brain, groupOf, COL};
})();
