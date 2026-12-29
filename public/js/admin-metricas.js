// Admin → Mensajes → Métricas: cómo viene atendiendo la IA desde que se activó.
// Los números los calcula el servidor (lib/msg/metrics.js); el informe lo escribe la IA (lib/msg/insights.js).
(function(){
  "use strict";
  const {esc, errMsg} = UI;
  const K = () => window.AdminKit;
  const G = window.MetricasGraficos;
  const V = {range: "all", tab: "diagnostico", q: "", st: "", cause: "bien", more: 6, open: null, lesson: null, page: 0, text: {}};
  let api, box, D, R, H0;

  /* ---------- formato ---------- */
  const MIN = 6e4, H = 36e5, DAY = 864e5;
  const num = (v, d = 0) => (v == null ? "—" : (+v).toLocaleString("es-MX", {maximumFractionDigits: d}));
  const pc = (v) => (v == null ? "—" : num(v, 1) + "%");
  const usd = (v) => (v == null ? "—" : "US$ " + (+v).toLocaleString("es-MX", {minimumFractionDigits: 2, maximumFractionDigits: v < 0.1 ? 3 : 2}));
  function dur(v){
    if(v == null) return "—";
    if(v < MIN) return Math.round(v / 1e3) + " s";
    if(v < H) return Math.round(v / MIN) + " min";
    if(v < 2 * DAY) return num(v / H, 1) + " h";
    return Math.round(v / DAY) + " días";
  }
  const date = (v, o = {day: "numeric", month: "short"}) => new Date(v).toLocaleDateString("es-MX", {timeZone: (D && D.tz) || undefined, ...o});
  const dt = (v) => date(v) + ", " + new Date(v).toLocaleTimeString("es-MX", {timeZone: D.tz, hour: "2-digit", minute: "2-digit"});
  const dayLbl = (d) => { const [y, m, x] = d.split("-").map(Number); return new Date(y, m - 1, x).toLocaleDateString("es-MX", {day: "numeric", month: "short"}); };
  const chat = (id) => "#/mensajes/bandeja?c=" + encodeURIComponent(id);
  const plural = (n, a, b) => num(n) + " " + (n === 1 ? a : b);

  /* ---------- piezas ---------- */
  const kpi = (label, value, foot) => `<div class="card mt-kpi"><span>${label}</span><b>${value}</b><small>${foot || ""}</small></div>`;
  const card = (title, sub, html, full) => `<section class="card mx-card${full ? " full" : ""}"><h3>${title}</h3>${sub ? `<p class="sub">${sub}</p>` : ""}${html}</section>`;
  const none = (t) => `<p class="muted" style="margin:0;font-size:13.5px">${t || "Todavía no hay datos en este período."}</p>`;
  // barras horizontales: value es lo que mide la barra
  const rows = (list, {cl, max, value = (x) => x.n, text = (x) => num(x.n), few} = {}) => {
    if(!list || !list.length) return none();
    const top = max || Math.max(1, ...list.map((x) => value(x) || 0));
    return `<div class="mt-rows">${list.map((x) => `<div class="mt-row${cl ? " cl" : ""}${few && few(x) ? " few" : ""}"><span>${esc(x.label)}</span><em>${text(x)}</em><i><u style="width:${Math.min(100, ((value(x) || 0) / top) * 100)}%"></u></i></div>`).join("")}</div>`;
  };
  const samples = (list) => list && list.length ? `<div class="mt-sam">${list.map((s) => `<a href="${chat(s.id)}"><b>${esc(s.name)}</b> <small>${s.at ? dt(s.at) : ""}</small><br>${esc(s.text || s.detail || "")}${s.quote ? ` <small>«${esc(s.quote)}»</small>` : ""}</a>`).join("")}</div>` : "";
  const chips = (list) => list && list.length ? `<div class="mt-chips">${list.map((s) => `<a href="${chat(s.id)}">Ver charla de ${esc(s.name)}</a>`).join("")}</div>` : "";
  const table = (head, body) => `<div class="mt-tw"><table><thead><tr>${head.map((h, i) => `<th${i ? ' class="r"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;

  /* ---------- gráficos ---------- */
  function frame(n, max, fmt, inner){
    const W = 520, HH = 210, L = 38, B = 24, T = 8, w = W - L, h = HH - B - T;
    const y = (v) => T + h - (v / max) * h, step = w / n, x = (i) => L + i * step;
    const grid = [0, .5, 1].map((k) => `<line class="grid" x1="${L}" x2="${W}" y1="${y(max * k)}" y2="${y(max * k)}"/><text x="${L - 6}" y="${y(max * k) + 4}" text-anchor="end">${fmt(max * k)}</text>`).join("");
    const every = Math.max(1, Math.ceil(n / 7));
    const lab = (l) => l.map((t, i) => (i % every ? "" : `<text x="${x(i) + step / 2}" y="${HH - 6}" text-anchor="middle">${t}</text>`)).join("");
    return inner({W, HH, L, T, h, w, x, y, step, grid, lab});
  }
  function rateChart(days){
    const v = days.map((d) => (d.known ? (d.answered / d.known) * 100 : null));
    if(v.filter((x) => x != null).length < 2) return none("Hacen falta al menos dos días con datos.");
    return frame(days.length, 100, (x) => x + "%", (f) => {
      const p = v.map((x, i) => (x == null ? null : [f.x(i) + f.step / 2, f.y(x)]));
      let path = "", open = false;
      p.forEach((q) => { if(!q){ open = false; return; } path += (open ? "L" : "M") + q[0].toFixed(1) + " " + q[1].toFixed(1); open = true; });
      return `<svg class="mt-svg" viewBox="0 0 ${f.W} ${f.HH}" role="img" aria-label="Porcentaje de mensajes de la IA que el cliente contestó, por día">${f.grid}<path d="${path}" fill="none" stroke="var(--m-ai)" stroke-width="2" stroke-linejoin="round"/>${p.map((q) => (q ? `<circle cx="${q[0]}" cy="${q[1]}" r="4" fill="var(--m-ai)" stroke="var(--card)" stroke-width="2"/>` : "")).join("")}${f.lab(days.map((d) => dayLbl(d.day)))}
        ${days.map((d, i) => `<rect class="hit" x="${f.x(i)}" y="${f.T}" width="${f.step}" height="${f.h}" data-tip="${esc(dayLbl(d.day) + "\n" + (d.known ? pc(v[i]) + " contestados\n" + d.answered + " de " + d.known + " mensajes" : "Sin datos"))}"/>`).join("")}</svg>`;
    });
  }
  /* ---------- ejemplos reales ---------- */
  const TAGS = {bien: ["Giselle respondió bien", "b"], mejorable: ["Pudo responder mejor", "o"], fallo: ["Fallamos nosotros", "o"]};
  const dot = (g) => `<i class="mt-pt" style="background:${G.COL[g]}"></i>`;
  const outLabel = (k) => (D.diagnosis.outcomes.find((o) => o.key === k) || {}).label || "";
  // lo que escribió el cliente, lo que contestó Giselle y qué pasó después
  function caseCard(c, teach = true){
    const lost = c.outcome === "silencio", tag = lost ? TAGS[c.cause] : [outLabel(c.outcome), G.groupOf(c)];
    const what = lost
      ? c.cause === "bien" ? "La respuesta fue correcta. El cliente no volvió a escribir: acá hay que mejorar cómo se retoma la charla." : c.flaws.length ? c.flaws.join(". ") + "." : "La lectura de la charla encontró algo para mejorar."
      : "";
    return `<article class="mt-case"><header>${dot(tag[1])}<b>${esc(tag[0])}</b><a href="${chat(c.id)}">${esc(c.name)}</a></header>
      ${c.client ? `<div class="mt-bub in"><small>Cliente</small>${esc(c.client)}</div>` : ""}
      <div class="mt-bub out"><small>Giselle${c.voice ? " · nota de voz" : ""}${c.waited != null ? " · tardó " + dur(c.waited) : ""}</small>${esc(c.reply)}</div>
      ${lost ? `<div class="mt-gap">Sin respuesta del cliente desde hace ${dur(c.silence)}${c.follow ? ` · ${plural(c.follow, "seguimiento", "seguimientos")}` : ""}</div>` : ""}
      ${what ? `<p>${esc(what)}</p>` : ""}${c.why ? `<p>${esc(c.why)}</p>` : ""}${c.better ? `<p><b>Qué convenía hacer:</b> ${esc(c.better)}</p>` : ""}
      <footer><a class="btn btn-ghost btn-sm" href="${chat(c.id)}">Abrir charla</a>${teach ? `<button type="button" class="btn btn-ghost btn-sm" data-fromcase="${c.id}">Enseñarle</button>` : ""}</footer></article>`;
  }
  const pairCard = (e) => `<article class="mt-case"><header>${dot("ok")}<b>El cliente siguió</b><a href="${chat(e.id)}">${esc(e.name)}</a></header>${e.client ? `<div class="mt-bub in"><small>Cliente</small>${esc(e.client)}</div>` : ""}<div class="mt-bub out"><small>Giselle${e.voice ? " · nota de voz" : ""}</small>${esc(e.reply)}</div><div class="mt-bub in"><small>Contestó a los ${dur(e.delay)}</small>${esc(e.after)}</div></article>`;
  const picked = () => D.diagnosis.cases.filter((c) => (TAGS[V.cause] ? c.cause === V.cause : c.outcome === V.cause));
  const caseList = () => { const l = picked(); return l.length ? `<div class="mt-cases">${l.slice(0, V.more).map((c) => caseCard(c)).join("")}</div>${l.length > V.more ? `<div style="text-align:center;margin-top:14px"><button type="button" class="btn btn-ghost btn-sm" data-more>Ver más ejemplos (${num(l.length - V.more)})</button></div>` : ""}` : none("No hay charlas de este tipo en el período."); };
  function verdict(g){
    const c = Object.fromEntries(g.causes.map((x) => [x.key, x]));
    if(!g.lost) return ["Ningún cliente quedó en silencio", "Todas las charlas de este período avanzaron o siguen en curso."];
    const good = c.bien.pct || 0;
    if(good >= 60) return ["Giselle responde bien: hay que cambiar la estrategia", `${num(c.bien.n)} de ${num(g.lost)} clientes que dejaron de escribir habían recibido una respuesta correcta. Corregir respuestas no los va a traer de vuelta; lo que hay que mejorar es cómo se retoma y se cierra la charla.`];
    if(good >= 40) return ["Mitad estrategia, mitad respuestas", `${num(c.bien.n)} de ${num(g.lost)} clientes se fueron después de una respuesta correcta. En los demás había algo para mejorar.`];
    return ["Hay respuestas para corregir", `En ${num(g.lost - c.bien.n)} de ${num(g.lost)} charlas que se cortaron, el último mensaje tenía algo para mejorar o hubo una falla.`];
  }

  /* ---------- el cerebro ---------- */
  const PER = 8;
  const lessonsList = () => [...(V.custom ? [V.custom] : []), ...D.diagnosis.lessons];
  function lessonPanel(l){
    if(!l) return `<div class="mt-learn empty"><p>Tocá una sugerencia para ver de dónde sale, leer un caso real y enseñársela a Giselle.</p></div>`;
    const ex = l.ids.map((id) => D.diagnosis.cases.find((c) => c.id === id)).filter(Boolean).slice(0, 2), draft = V.text[l.key] ?? l.rule;
    return `<div class="mt-learn"><span class="mt-tag">${esc(l.area)}${l.ai ? " · de la lectura de las charlas" : ""}</span><h3>${esc(l.title)}</h3><p>${esc(l.why)}</p>
      <label class="field"><span>${l.rule ? "Lo que va a aprender (podés cambiarlo)" : esc(l.need || "¿Qué tiene que aprender?")}</span><textarea class="input" id="mtTeach" rows="4" maxlength="2000" placeholder="Escribilo como se lo explicarías a una persona del equipo. No hace falta un texto exacto: Giselle lo dice con sus palabras.">${esc(draft)}</textarea></label>
      <div class="mt-tools" style="margin-top:12px"><button type="button" class="btn btn-primary btn-sm" data-learn="${esc(l.key)}">Enseñárselo</button><button type="button" class="btn btn-ghost btn-sm" data-skip="${esc(l.key)}">No hace falta</button></div>
      ${ex.length ? `<h4>${ex.length === 1 ? "Un caso real" : "Casos reales"}</h4><div class="mt-cases">${ex.map((c) => caseCard(c, false)).join("")}</div>` : ""}</div>`;
  }

  /* ---------- pestañas ---------- */
  const TABS = [["diagnostico", "Diagnóstico"], ["cerebro", "Cerebro de Giselle"], ["ventas", "Ventas"], ["resumen", "Números"], ["clientes", "Clientes"], ["funciona", "Qué funciona"], ["errores", "Errores a corregir"], ["analisis", "Análisis y sugerencias"], ["charlas", "Charla por charla"]];
  const delta = (i) => i.change == null ? "—" : `<span class="${i.better === true ? "mt-up" : i.better === false ? "mt-down" : ""}">${i.change > 0 ? "+" : ""}${num(i.change, 1)}${i.unit === "%" ? " pts" : "%"}${i.better === true ? " · mejora" : i.better === false ? " · empeora" : " · igual"}</span>`;
  const val = (i, v) => (i.unit === "ms" ? dur(v) : i.unit === "%" ? pc(v) : num(v, 1));

  const VIEW = {
    diagnostico(){
      const g = D.diagnosis, [title, text] = verdict(g), st = R && R.report && R.report.strategy;
      const lab = Object.fromEntries([...g.outcomes, ...g.causes].map((x) => [x.key, x.label]));
      const color = {bien: G.COL.b, mejorable: "color-mix(in srgb,var(--m-ai) 60%,var(--card))", fallo: G.COL.o};
      const cnt = (k) => (TAGS[k] ? g.causes : g.outcomes).find((x) => x.key === k).n;
      if(!V.touched && !cnt(V.cause)) V.cause = (g.causes.find((x) => x.n) || g.outcomes.find((x) => x.n) || {key: "bien"}).key;
      return `<div class="mt-grid">
        <section class="card mx-card full mt-verdict">${G.ring(g.causes.map((x) => ({...x, color: color[x.key]})), num(g.lost), g.lost === 1 ? "se fue" : "se fueron")}
          <div><h2>${title}</h2><p>${text}</p><ul>${g.causes.map((x) => `<li><i class="mt-pt" style="background:${color[x.key]}"></i>${esc(x.label)}<b>${num(x.n)}</b><small>${pc(x.pct)}</small></li>`).join("")}</ul>
          <p class="mt-note">${g.audited ? `La IA leyó ${num(g.audited)} de ${num(g.total)} charlas; las demás se clasifican por reglas (demora, largo, repetición, preguntas y fallas).` : "Se clasifica por reglas (demora, largo, repetición, preguntas y fallas). Con «Analizar todas las charlas», en Análisis y sugerencias, la IA lee cada una y el resultado es más preciso."}</p></div></section>
        ${card("El recorrido de tus clientes", "El grosor es la cantidad de clientes. Tocá un final para leer ejemplos.", G.sankey(g.flow, lab), true)}
        ${card("En qué momento se van", "De cada 100 clientes, cuántos siguen después de cada respuesta. No cuenta las charlas todavía en curso.", G.survival(g.survival))}
        ${card("Qué temas hacen avanzar", "Más arriba, más avanzan. Más a la derecha, más preguntan. Círculo más grande, más clientes perdidos.", g.topics.length ? G.bubbles(g.topics) : none())}
        ${card("Leé lo que pasó", "El último intercambio de cada charla.", `<div class="mx-filters mt-pick" id="mtPick">${[...g.causes, ...g.outcomes.filter((o) => o.key !== "silencio")].filter((x) => x.n).map((x) => `<button type="button" data-cause="${x.key}" class="${x.key === V.cause ? "on" : ""}">${esc(x.label)} (${num(x.n)})</button>`).join("")}</div><div id="mtCases">${caseList()}</div>`, true)}
        ${card("Qué cambiar primero", "Ordenado por la cantidad de clientes que toca.", g.plan.length ? `<ol class="mt-plan">${g.plan.map((p) => `<li><b class="n">${num(p.n)}</b><div><b>${esc(p.title)}</b><p>${esc(p.why)}</p><small>Para saber si funcionó: ${esc(p.measure.charAt(0).toLowerCase() + p.measure.slice(1))}.</small></div>${p.rule ? `<button type="button" class="btn btn-ghost btn-sm" data-tolesson="plan:${p.key}">Enseñárselo</button>` : p.key === "sin_concluir" ? `<button type="button" class="btn btn-ghost btn-sm" data-t="ventas">Ver ventas</button>` : ""}</li>`).join("")}</ol>` : none("No hay nada urgente para cambiar."), true)}
        ${st && st.steps.length ? card("La estrategia que propone la lectura de tus charlas", esc(st.diagnosis), `<ol class="mt-plan">${st.steps.map((s, i) => `<li><b class="n">${i + 1}</b><div><b>${esc(s.title)}</b>${s.when ? `<small>${esc(s.when)}</small>` : ""}<p>${esc(s.change)}</p>${s.measure ? `<small>Para saber si funcionó: ${esc(s.measure)}</small>` : ""}</div></li>`).join("")}</ol>`, true) : ""}
        ${card("Constelación de clientes", "Cada punto es una persona. Más arriba, más mensajes escribió. Tocá uno para leer su charla.", `<div class="mt-legend"><span>${dot("ok")}Avanzó o compró</span><span>${dot("b")}Se fue tras una buena respuesta</span><span>${dot("o")}Se fue y pudimos hacerlo mejor</span><span>${dot("x")}En curso o dijo que no</span></div>${G.stars(g.cases, date)}<div id="mtOpen"></div>`, true)}
        ${g.wins.length ? card("Lo que sí funciona", "Mensajes de Giselle que el cliente contestó, en charlas que avanzaron.", `<div class="mt-cases">${g.wins.slice(0, 6).map(pairCard).join("")}</div>`, true) : ""}
        ${g.revived.length ? card("Seguimientos que recuperaron a un cliente", "", `<div class="mt-cases">${g.revived.map(pairCard).join("")}</div>`, true) : ""}
      </div>`;
    },
    cerebro(){
      const all = lessonsList(), pages = Math.max(1, Math.ceil(all.length / PER)); V.page %= pages;
      const l = all.slice(V.page * PER, V.page * PER + PER), cur = all.find((x) => x.key === V.lesson);
      return `<div class="card mt-brain"><div class="mt-brain-h"><h2>${all.length ? `${plural(all.length, "cosa", "cosas")} para enseñarle a Giselle` : "Giselle ya aprendió todo lo que había sugerido"}</h2><p>Salen de las charlas reales de este período.${all.length ? "" : " Van a aparecer más a medida que converse."}</p></div>
        <div class="mt-stage" id="mtStage"><canvas id="mtBrain" aria-hidden="true"></canvas>
          <div class="side">${l.filter((_, i) => i % 2 === 0).map(lessonBtn).join("")}</div><div class="side r">${l.filter((_, i) => i % 2).map(lessonBtn).join("")}</div></div>
        ${pages > 1 ? `<div style="text-align:center;padding-bottom:18px"><button type="button" class="btn btn-ghost btn-sm" data-page>Ver otras sugerencias (${V.page + 1} de ${pages})</button></div>` : ""}</div>
        <div id="mtLesson">${lessonPanel(cur)}</div>`;
    },
    ventas(){
      const s = D.sales;
      const li = (l, open) => l.length ? `<div class="mt-sales">${l.map((x) => `<a href="${chat(x.id)}"><b>${esc(x.name)}</b><small>${open ? "Link enviado hace " + dur(x.since) : "Comprobante recibido hace " + dur(x.since)}</small><span>${x.lastBy === "in" ? "Último mensaje, del cliente: " : "Último mensaje, nuestro: "}«${esc(x.text)}»</span>${open && x.lastBy === "in" ? `<em class="mt-tag media">Espera respuesta</em>` : !open && !x.paid ? `<em class="mt-tag">Falta confirmar el pago</em>` : ""}</a>`).join("")}</div>` : none(open ? "No hay ventas pendientes de pago." : "Todavía no llegó ningún comprobante.");
      return `<div class="mt-grid"><section class="card mx-card full mt-verdict">${G.ring([{label: "Ventas cerradas", n: s.closed, color: G.COL.ok}, {label: "Ventas sin concluir", n: s.open, color: G.COL.x}], s.rate == null ? "—" : num(s.rate) + "%", "se cerraron")}
          <div><h2>${plural(s.open, "venta sin concluir", "ventas sin concluir")} y ${plural(s.closed, "cerrada", "cerradas")}</h2><p>Sin concluir: se le pasó un link de PayPal y no mandó el comprobante. Cerrada: mandó una imagen o un PDF después del link, o avisó que pagó y lo adjuntó.${s.closeTime != null ? ` Entre el link y el comprobante pasan ${dur(s.closeTime)} (la mitad tarda menos).` : ""}</p><p class="mt-note">Cuenta toda la bandeja, la haya atendido Giselle o el equipo. Las charlas quedan con la etiqueta «venta sin concluir» o «venta cerrada». El sistema no mira qué dice el comprobante: antes de dar acceso, confirmá el pago en la ficha del lead.</p></div></section>
        ${card("Sin concluir", "Son los que están más cerca de comprar.", li(s.openList, true))}${card("Cerradas", "", li(s.closedList, false))}</div>`;
    },
    resumen(){
      const t = D.totals, tr = D.trend;
      return `<div class="mt-kpis">
        ${kpi("Clientes atendidos", num(t.convs), `${plural(t.aiMessages, "mensaje enviado", "mensajes enviados")} por la IA, ${num(t.voice)} en nota de voz`)}
        ${kpi("Clientes que contestan", pc(t.contactRate), `Le escribieron de nuevo a la IA. Base: ${num(t.contactN)}`)}
        ${kpi("Respuesta por mensaje", pc(t.responseRate), `${num(t.answered)} de ${num(t.known)} mensajes de la IA recibieron respuesta`)}
        ${kpi("Avanzan", pc(t.advanceRate), `${plural(t.advanced, "cliente llegó", "clientes llegaron")} a un asesor, pidieron el PDF o quedaron como lead`)}
        ${kpi("Demora del cliente", dur(t.clientDelay), `La mitad contesta antes. El 90% contesta en ${dur(t.clientP90)} o menos`)}
        ${kpi("Demora de la IA", dur(t.aiDelay), `${pc(t.aiFast)} de las respuestas salió en menos de 2 min`)}
        ${kpi("Sin ayuda humana", num(t.noHuman), `charlas que la IA llevó sola. ${pc(t.offHours)} de los mensajes llegó fuera de horario (9 a 18, lun. a vie.)`)}
        ${kpi("Fallas técnicas", pc(t.errorRate), `${plural(t.errors, "envío o respuesta falló", "envíos o respuestas fallaron")}`)}
      </div><div class="mt-grid">
        ${D.tips.length ? card("Para hacer ahora", "Sale de tus propios números.", `<div class="mt-list">${D.tips.map((x) => `<div class="mt-item"><b>${esc(x.title)}</b><p>${esc(x.why)}${x.href ? ` <a href="${x.href}" style="color:var(--yellow)">Ir</a>` : ""}</p></div>`).join("")}</div>`, true) : ""}
        ${D.days.length > 1 ? card("El pulso de las charlas", "Mensajes por día.", G.pulse(D.days, dayLbl), true) : ""}
        ${card("Respuesta por día", "Mensajes de la IA que el cliente contestó.", rateChart(D.days))}
        ${card("Hasta dónde llegan", "Porcentaje sobre los clientes atendidos. Un cliente puede saltarse pasos.", rows(D.funnel, {max: D.funnel[0].n, text: (x) => `${num(x.n)} <small>${pc(x.pct)}</small>`}))}
        ${card("Tasa de mejora", tr ? `Últimos 7 días contra los 7 anteriores${V.range !== "all" ? ", sin importar el período elegido" : ""}.` : "", tr && tr.compared ? `<p style="margin:0 0 10px;font-size:15px"><b>${tr.improved} de ${tr.compared} indicadores mejoraron</b>${tr.worse ? `, ${tr.worse} ${tr.worse === 1 ? "empeoró" : "empeoraron"}` : ""}.</p>` + table(["Indicador", "Antes", "Ahora", "Cambio"], tr.items.map((i) => `<tr><td>${i.label}</td><td class="r">${val(i, i.before)}</td><td class="r">${val(i, i.now)}</td><td class="r">${delta(i)}</td></tr>`).join("")) + (tr.small ? `<p class="mt-note">Hay menos de 10 clientes nuevos en una de las dos semanas: tomalo como orientación.</p>` : "") : none("Se calcula cuando hay más de una semana de actividad."))}
        ${card("Semana a semana", "Desde que se activó la IA. La respuesta de los últimos días puede subir: a esos clientes todavía les quedan horas para contestar.", evolution(D.weeks.map((w, i) => ({...w, label: "Semana " + (i + 1) + (w.partial ? " (en curso)" : "")}))), true)}
        ${D.eras.length > 1 ? card("Antes y después de cada cambio", "Cómo le fue a cada versión de Giselle.", evolution(D.eras), true) : ""}
        ${card("Costo de la IA", "Consumo de Claude del agente. No incluye la voz (ElevenLabs) ni WhatsApp.", `<div class="mt-kpis" style="margin:0">${kpi("Total", usd(D.cost.usd), plural(D.cost.calls, "consulta", "consultas"))}${kpi("Por cliente atendido", usd(D.cost.perConv))}${kpi("Por cliente que avanza", usd(D.cost.perAdvance))}${kpi("Texto convertido en voz", num(D.cost.voiceChars), "caracteres, aproximado")}</div>`, true)}
        ${source()}
      </div>`;
    },
    clientes(){
      const c = D.clients, t = D.totals;
      return `<div class="mt-grid">
        ${card("Cuánto tardan en contestar", `Mitad de las respuestas: ${dur(t.clientDelay)} o menos. Promedio: ${dur(t.clientAvg)}.`, rows(c.delays, {cl: 1, text: (x) => `${num(x.n)} <small>${pc(t.answered ? (x.n / t.answered) * 100 : null)}</small>`}))}
        ${card("Cuándo escriben", "Más intenso, más mensajes. Hora del centro de México.", G.clock(c.heat))}
        ${card("De qué hablan", "Clientes que tocaron cada tema y cuántos de ellos avanzaron. Se detecta por palabras.", c.topics.length ? table(["Tema", "Clientes", "Avanzan"], c.topics.map((x) => `<tr><td>${esc(x.label)}</td><td class="r">${num(x.n)} · ${pc(x.share)}</td><td class="r">${pc(x.advance)}</td></tr>`).join("")) : none())}
        ${card("Frenos para avanzar", "Objeciones que escribieron.", c.objections.length ? `<div class="mt-list">${c.objections.map((o) => `<details class="mt-item"><summary><b>${esc(o.label)}</b><span class="mt-tag">${plural(o.n, "cliente", "clientes")} · ${pc(o.share)}</span></summary>${samples(o.samples)}</details>`).join("")}</div>` : none("Nadie planteó una objeción clara."))}
        ${card("Dónde se enfrían", `${plural(D.drop.total, "charla quedó", "charlas quedaron")} sin respuesta del cliente por más de 24 h (${pc(D.drop.share)}).`, D.drop.total ? rows(D.drop.byTurn, {cl: 1}) + `<h4>Lo último que recibieron, sin contar seguimientos</h4>` + rows(D.drop.byContent, {cl: 1}) : none("Ninguna."))}
        ${card("Cómo empiezan la charla", "Primeros mensajes más repetidos.", rows(c.first, {cl: 1}))}
        ${card("Quiénes son", "", `<h4 style="margin-top:0">Interés</h4>${rows(c.levels, {cl: 1})}<h4>Experiencia</h4>${rows(c.trainer, {cl: 1})}`)}
        ${card("De dónde vienen y qué buscan", "", `<h4 style="margin-top:0">País (según su número)</h4>${rows(c.country, {cl: 1})}<h4>Certificación</h4>${rows(c.interest, {cl: 1})}<h4>Canal</h4>${rows(c.platform, {cl: 1})}`)}
      </div>`;
    },
    funciona(){
      const p = D.performance, t = D.totals;
      return `<p class="ag-intro" style="margin-bottom:16px">De cada 100 mensajes de la IA, cuántos contestó el cliente. No cuentan los que tienen menos de 24 h sin respuesta ni los que siguió una persona. Los grupos con menos de 10 mensajes se ven atenuados. La línea marca el promedio general y el punto, cada grupo. Tocá uno para leer mensajes reales que el cliente contestó y que no. Que dos cosas ocurran juntas no prueba que una cause la otra.</p><div class="mt-grid">
        ${card("Por tipo de mensaje", "", G.dots(p.kind, t.responseRate))}
        ${card("Voz o texto", "", G.dots(p.format, t.responseRate))}
        ${card("Por largo", "Sin contar la bienvenida.", G.dots(p.length, t.responseRate))}
        ${card("Con o sin pregunta", "", G.dots(p.question, t.responseRate))}
        ${card("Según lo que dice", "", G.dots(p.content, t.responseRate))}
        ${card("Según cuánto tardó la IA", "", G.dots(p.speed, t.responseRate))}
        ${card("Según la hora", "", G.dots(p.hour, t.responseRate))}
        ${card("Seguimientos automáticos", "Mensajes a clientes que dejaron de responder.", `<div class="mt-kpis" style="margin:0">${kpi("Clientes con seguimiento", num(t.followed))}${kpi("Volvieron a escribir", num(t.revived), pc(t.revivedRate))}</div>`)}
      </div>`;
    },
    errores(){
      const sev = {alta: "Urgente", media: "Importante", baja: "Menor"}, h = D.handoff;
      return `<div class="mt-kpis">${kpi("Pasaron a un asesor", num(h.n), "al llegar a costos, porque lo pidieron o porque la IA los derivó")}${kpi("El asesor les escribió", pc(h.attendedRate), `${num(h.attended)} de ${num(h.n)}`)}${kpi("Demora del asesor", dur(h.median), `El 90% en ${dur(h.p90)} o menos`)}${kpi("Esperan a un asesor", num(h.waitingN), "hace más de una hora")}</div>
      <div class="mt-grid">
        ${card("Errores detectados", "Tocá uno para ver el motivo, cómo se arregla y las charlas.", D.issues.length ? `<div class="mt-list">${D.issues.map((i) => `<details class="mt-item"><summary><span class="mt-tag ${i.severity}">${sev[i.severity]}</span><b>${esc(i.title)}</b><span class="mono">${num(i.n)}</span></summary><p><b>Cómo se arregla:</b> ${esc(i.fix)}</p>${i.reasons ? `<h4>Motivos</h4>${rows(i.reasons)}` : ""}${samples(i.samples)}</details>`).join("")}</div>` : none("No se detectaron fallas en este período."), true)}
        ${R && R.report && R.report.errorTypes.length ? card("Errores en lo que dijo", `Encontrados al leer ${num(R.report.analyzed)} charlas (${date(R.report.at)}). Es una lectura de la IA: revisá los ejemplos.`, `<div class="mt-list">${R.report.errorTypes.map((e) => `<details class="mt-item"><summary><b>${esc(e.label)}</b><span class="mt-tag">${plural(e.n, "charla", "charlas")}</span></summary>${samples(e.samples)}</details>`).join("")}</div>`, true) : ""}
        ${card("Por qué no contestó", "Veces que la IA decidió no responder. No todas son errores.", rows(D.skipped), true)}
      </div>`;
    },
    analisis(){
      const r = R && R.report;
      const run = R && R.running;
      const pctDone = run && R.total ? Math.round((R.done / R.total) * 100) : 0;
      const tools = `<div class="mt-tools"><button class="btn btn-primary btn-sm" id="mtRun"${run ? " disabled" : ""}>${run ? "Analizando…" : r ? "Analizar de nuevo" : "Analizar todas las charlas"}</button><label class="check"><input type="checkbox" id="mtWeekly"${R && R.weekly ? " checked" : ""}><span>Repetir cada semana</span></label></div>
        ${run ? `<div class="mx-progress"><i style="width:${pctDone}%"></i></div><small class="muted">${esc(R.step)}${R.total ? " · " + R.done + " de " + R.total : ""}. Podés salir de esta pantalla, sigue solo.</small>` : ""}${R && R.error && !run ? `<p class="error-msg">No se pudo terminar el análisis: ${esc(R.error)}</p>` : ""}`;
      if(!r) return card("Análisis completo de las charlas", "La IA lee cada conversación que atendió Giselle desde el primer día, la califica y arma un informe con patrones, errores y sugerencias. No se envían nombres, teléfonos ni correos. Consume saldo de tu clave de IA.", tools, true);
      const rule = (x) => x.rule ? `<div class="rule"><b>Para enseñarle a Giselle:</b> ${esc(x.rule)}<br><button class="btn btn-ghost btn-sm" data-teach="${esc(x.rule)}">Enseñárselo</button></div>` : "";
      const block = (l) => l.length ? `<div class="mt-list">${l.map((x) => `<div class="mt-item"><b>${esc(x.title)}</b><p>${esc(x.detail)}</p>${chips(x.samples)}</div>`).join("")}</div>` : none();
      return `<div class="mt-grid">
        <section class="card mx-card full"><div class="mt-score"><div class="num">${r.score}<small> / 100</small></div><div><h2>${esc(r.headline)}</h2><p>${esc(r.summary)}</p></div></div>
          <p class="mt-note">Calidad de atención según la lectura de ${num(r.analyzed)} de ${num(r.total)} charlas, del ${date(r.since)} al ${date(r.at)}. Abarca siempre todo el historial, no el período elegido.</p>${tools}</section>
        ${card("Errores a corregir", "", r.errors.length ? `<div class="mt-list">${r.errors.map((e) => `<div class="mt-item"><span class="mt-tag ${e.severity}">${{alta: "Urgente", media: "Importante", baja: "Menor"}[e.severity]}</span> <b>${esc(e.title)}</b><p>${esc(e.detail)}</p>${e.fix ? `<p><b>Solución:</b> ${esc(e.fix)}</p>` : ""}${rule(e)}${chips(e.samples)}</div>`).join("")}</div>` : none("Sin errores destacados."), true)}
        ${card("Sugerencias", "", r.suggestions.length ? `<div class="mt-list">${r.suggestions.map((s) => `<div class="mt-item"><b>${esc(s.title)}</b><div class="mt-chips" style="margin-top:6px"><span class="mt-tag">Impacto ${s.impact}</span><span class="mt-tag">Esfuerzo ${s.effort}</span></div><p>${esc(s.detail)}</p>${rule(s)}</div>`).join("")}</div>` : none(), true)}
        ${card("Patrones detectados", "", block(r.patterns))}
        ${card("Cómo reaccionan los clientes", "", block(r.behavior))}
        ${card("Cómo terminaron las charlas", "", rows(r.outcomes) + (r.reasons.length ? `<h4>Por qué no avanzaron</h4>${rows(r.reasons)}` : ""))}
        ${card("Lo que hace bien", "", r.strengths.length ? `<ul class="mt-ul">${r.strengths.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : none())}
        ${r.questions.length ? card("Preguntas que no resuelve bien", "", `<ul class="mt-ul">${r.questions.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`) : ""}
        ${r.worst.length ? card("Charlas para revisar", "Las de calificación más baja.", samples(r.worst.map((w) => ({...w, detail: w.quality + " de 5" + (w.detail ? " · " + w.detail : "")})))) : ""}
        ${R.history.length > 1 ? card("Evolución de la calidad", "", table(["Análisis", "Charlas", "Calidad", "Clientes que contestan"], R.history.slice().reverse().map((x) => `<tr><td>${dt(x.at)}</td><td class="r">${num(x.analyzed)}</td><td class="r">${x.score} / 100</td><td class="r">${pc(x.contactRate)}</td></tr>`).join("")), true) : ""}
      </div>`;
    },
    charlas(){
      const states = [...new Set(D.convs.map((c) => c.state))];
      return card("Charla por charla", `Tocá una para abrirla.${D.totals.convs > D.convs.length ? ` Se muestran las últimas ${D.convs.length}.` : ""}`, `<div class="mx-row" style="margin-bottom:12px"><input class="input" id="mtQ" type="search" placeholder="Buscar por nombre" aria-label="Buscar por nombre" value="${esc(V.q)}" style="flex:1;min-width:180px"><select class="input" id="mtSt" aria-label="Estado" style="width:auto"><option value="">Todos los estados</option>${states.map((s) => `<option${s === V.st ? " selected" : ""}>${esc(s)}</option>`).join("")}</select><button class="btn btn-ghost btn-sm" id="mtCsv">Descargar CSV</button></div><div id="mtConvs"></div>`, true);
    },
  };
  const lessonBtn = (l, i) => `<button type="button" data-lesson="${esc(l.key)}" class="${l.key === V.lesson ? "on" : ""}" style="--i:${i}" aria-pressed="${l.key === V.lesson}"><small>${esc(l.area)}</small>${esc(l.title)}</button>`;
  const evolution = (l) => table(["Período", "Clientes", "Contestan", "Por mensaje", "Avanzan", "Demora cliente", "Demora IA", "Fallas"], l.map((w) => `<tr><td><b>${esc(w.label)}</b><br><small class="muted">desde ${date(w.from)}</small></td><td class="r">${num(w.convs)}</td><td class="r">${pc(w.contactRate)}</td><td class="r">${pc(w.responseRate)}</td><td class="r">${pc(w.advanceRate)}</td><td class="r">${dur(w.clientDelay)}</td><td class="r">${dur(w.aiDelay)}</td><td class="r">${pc(w.errorRate)}</td></tr>`).join(""));

  const shown = () => D.convs.filter((c) => (!V.st || c.state === V.st) && (!V.q || c.name.toLowerCase().includes(V.q.toLowerCase())));
  function paintConvs(){
    const l = shown();
    box.querySelector("#mtConvs").innerHTML = l.length ? table(["Cliente", "Empezó", "IA", "Cliente", "Contestó", "Demora", "Estado"], l.map((c) => `<tr data-go="${chat(c.id)}"><td><a href="${chat(c.id)}" style="text-decoration:none"><b>${esc(c.name)}</b></a><br><small class="muted">${esc(c.topics.join(", "))}</small></td><td class="r" style="white-space:nowrap">${dt(c.start)}</td><td class="r">${c.turns}</td><td class="r">${c.client}</td><td class="r">${pc(c.rate)}</td><td class="r">${dur(c.delay)}</td><td class="r">${esc(c.state)}</td></tr>`).join("")) : none("Ninguna charla coincide.");
  }
  function csv(){
    // un nombre que empieza con = + - @ se abriría como fórmula en Excel
    const cell = (v) => { let s = String(v == null ? "" : v); if(typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const out = [["Cliente", "Empezó", "Respuestas de la IA", "Mensajes del cliente", "% contestado", "Demora mediana (min)", "Estado", "Interés", "Temas"], ...shown().map((c) => [c.name, dt(c.start), c.turns, c.client, c.rate, c.delay == null ? "" : Math.round(c.delay / 6e3) / 10, c.state, c.level, c.topics.join(" / ")])];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + out.map((r) => r.map(cell).join(",")).join("\r\n")], {type: "text/csv;charset=utf-8"}));
    a.download = "metricas-ia.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ---------- pantalla ---------- */
  const SRC = [["client", "Mensajes de clientes"], ["ai", "La IA"], ["team", "El equipo, desde el panel"], ["phone", "El equipo, desde el celular"], ["zernio", "Desde Zernio"], ["auto", "Flujos y avisos automáticos"]];
  // Qué se leyó y de dónde salió cada mensaje, con el botón para completar el histórico.
  function source(){
    const s = D.sources || {}, h = H0 || {}, l = h.last;
    const pctDone = h.total ? Math.round((h.done / h.total) * 100) : 0;
    return card("Histórico leído", s.messages ? `${plural(s.messages, "mensaje", "mensajes")} de ${plural(s.convs, "charla", "charlas")}, desde el ${date(s.first, {day: "numeric", month: "long", year: "numeric"})}. Las charlas que borraste no se cuentan.` : "Todavía no hay mensajes guardados en la bandeja.",
      (s.messages ? rows(SRC.map(([k, label]) => ({label, n: s[k] || 0})).filter((x) => x.n), {text: (x) => `${num(x.n)} <small>${pc((x.n / s.messages) * 100)}</small>`}) : "") +
      `<div class="mt-tools"><button class="btn btn-ghost btn-sm" id="mtHist"${h.running ? " disabled" : ""}>${h.running ? "Leyendo…" : "Leer todo el histórico"}</button><small class="muted">${h.running ? `${num(h.done)} de ${num(h.total)} charlas, ${plural(h.added, "mensaje nuevo", "mensajes nuevos")}. Podés salir de esta pantalla, sigue solo.` : l && l.finishedAt ? `Última lectura completa: ${dt(l.finishedAt)} · se agregaron ${plural(l.added, "mensaje que faltaba", "mensajes que faltaban")}${l.failed ? ` y ${plural(l.failed, "charla no se pudo", "charlas no se pudieron")} leer` : ""}.` : "Trae de Zernio los mensajes que falten en cada charla."}</small></div>` +
      (h.running ? `<div class="mx-progress"><i style="width:${pctDone}%"></i></div>` : "") + (h.error && !h.running ? `<p class="error-msg">No se pudo completar la lectura: ${esc(h.error)}</p>` : ""), true);
  }
  function paint(){
    if(!box.isConnected) return;
    box.innerHTML = `<div class="mt"><div class="mt-bar"><div class="mx-filters mt-range" id="mtRange">${[["all", "Desde el inicio"], ["30", "30 días"], ["14", "14 días"], ["7", "7 días"]].map(([k, l]) => `<button type="button" data-r="${k}" class="${k === V.range ? "on" : ""}">${l}</button>`).join("")}</div>
      <span class="muted">${D.empty ? "" : `IA activa desde el ${date(D.since, {day: "numeric", month: "long", year: "numeric"})} · actualizado ${new Date(D.generatedAt).toLocaleTimeString("es-MX", {timeZone: D.tz, hour: "2-digit", minute: "2-digit"})}`} <button class="btn btn-ghost btn-sm" id="mtFresh">Actualizar</button></span></div>
      ${D.empty ? `<div class="card mx-setup"><h2>Todavía no hay charlas de la IA</h2><p>Cuando el agente responda su primer mensaje, acá vas a ver cómo le va.</p><a class="btn btn-primary" href="#/mensajes/agente">Ir a Agente IA</a></div><div class="mt-grid" style="margin-top:18px">${source()}</div>`
        : `<nav class="mx-filters mt-tabs" id="mtTabs">${TABS.map(([k, l]) => `<button type="button" data-t="${k}" class="${k === V.tab ? "on" : ""}">${l}</button>`).join("")}</nav><div id="mtView">${!D.totals.convs && V.tab !== "analisis" ? card("Sin charlas nuevas", "", none("La IA no empezó ninguna charla en este período. Elegí uno más largo.")) : VIEW[V.tab]()}</div>`}</div>`;
    const q = (id) => box.querySelector("#" + id);
    if(q("mtConvs")){
      paintConvs();
      q("mtQ").oninput = (e) => { V.q = e.target.value; paintConvs(); };
      q("mtSt").onchange = (e) => { V.st = e.target.value; paintConvs(); };
      q("mtCsv").onclick = csv;
    }
    if(q("mtBrain")) G.brain(q("mtBrain"), q("mtStage"));
    if(q("mtHist")) q("mtHist").onclick = async () => { try{ H0 = await api.post("/metrics/history"); H0.running = true; paint(); }catch(e){ K().fail(e); } };
    if(q("mtRun")) q("mtRun").onclick = async () => { try{ R = await api.post("/metrics/report"); paint(); }catch(e){ K().fail(e); } };
    if(q("mtWeekly")) q("mtWeekly").onchange = async (e) => { const on = e.target.checked; try{ await api.put("/metrics/weekly", {on}); R.weekly = on; }catch(err){ e.target.checked = !on; K().fail(err); } };
  }
  async function load(fresh){
    D = await api.get("/metrics?range=" + V.range + (fresh ? "&fresh=1" : ""));
  }
  async function render(body, tools){
    api = tools; box = body;
    box.innerHTML = `<div class="mx-empty"><div class="spinner" style="margin:0 auto 12px"></div>Calculando las métricas…</div>`;
    [, R, H0] = await Promise.all([load(), api.get("/metrics/report").catch(() => null), api.get("/metrics/history").catch(() => null)]);
    if(!box.isConnected) return;
    paint();
    let tip;
    const hide = () => { if(tip){ tip.remove(); tip = null; } };
    box.onpointermove = (e) => {
      const t = e.target.closest && e.target.closest("[data-tip]"); if(!t) return hide();
      if(!tip){ tip = document.createElement("div"); tip.className = "mt-tip"; document.body.append(tip); }
      tip.textContent = t.dataset.tip;
      tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 14) + "px";
      tip.style.top = Math.max(8, e.clientY - tip.offsetHeight - 12) + "px";
    };
    box.onpointerleave = hide;
    box.onclick = async (e) => {
      hide();
      const at = (s) => e.target.closest("[" + s + "]"), $q = (s) => box.querySelector(s);
      const cause = at("data-cause") || at("data-pick"), dotEl = at("data-case"), les = at("data-lesson"), learn = at("data-learn"), skip = at("data-skip");
      const pickLesson = (key) => { const l = lessonsList(); V.lesson = key; V.tab = "cerebro"; V.page = Math.max(0, Math.floor(l.findIndex((x) => x.key === key) / PER)); paint(); $q("#mtLesson").scrollIntoView({block: "nearest", behavior: "smooth"}); };
      if(cause){
        let k = cause.dataset.cause || cause.dataset.pick; if(k === "silencio") k = "bien";
        V.cause = k; V.touched = true; V.more = 6; box.querySelectorAll("#mtPick button").forEach((b) => b.classList.toggle("on", b.dataset.cause === k)); $q("#mtCases").innerHTML = caseList();
        if(cause.dataset.pick) $q("#mtPick").scrollIntoView({block: "start", behavior: "smooth"});
        return;
      }
      if(at("data-more")){ V.more += 12; $q("#mtCases").innerHTML = caseList(); return; }
      if(dotEl){ box.querySelectorAll(".star.on").forEach((s) => s.classList.remove("on")); dotEl.classList.add("on"); $q("#mtOpen").innerHTML = `<div class="mt-cases" style="margin-top:14px">${caseCard(D.diagnosis.cases.find((c) => c.id === dotEl.dataset.case))}</div>`; return; }
      if(at("data-page")){ V.page++; V.lesson = null; paint(); return; }
      if(at("data-tolesson")) return pickLesson(at("data-tolesson").dataset.tolesson);
      if(at("data-fromcase")){
        const c = D.diagnosis.cases.find((x) => x.id === at("data-fromcase").dataset.fromcase);
        V.custom = {key: "caso:" + c.id, area: "Un caso real", title: "Qué hacer en un caso como este", why: "Contale a Giselle cómo lo resolverías vos.", rule: c.better || "", need: "¿Qué convenía hacer?", ids: [c.id], context: c.client ? "Cuando un cliente escribe algo como «" + c.client.slice(0, 200) + "»: " : ""};
        return pickLesson(V.custom.key);
      }
      if(les){
        V.lesson = les.dataset.lesson;
        box.querySelectorAll("[data-lesson]").forEach((b) => { b.classList.toggle("on", b === les); b.setAttribute("aria-pressed", b === les); });
        $q("#mtLesson").innerHTML = lessonPanel(lessonsList().find((l) => l.key === V.lesson)); $q("#mtLesson").scrollIntoView({block: "nearest", behavior: "smooth"}); return;
      }
      if(learn || skip){
        const btn = learn || skip, key = btn.dataset.learn || btn.dataset.skip, l = lessonsList().find((x) => x.key === key), text = $q("#mtTeach").value.trim();
        if(learn && text.length < 8) return K().fail("Escribí qué tiene que aprender Giselle.");
        btn.disabled = true; const was = btn.textContent; btn.textContent = learn ? "Enseñando…" : "…";
        try{
          const out = await api.post("/metrics/lesson", learn ? {key, text: (l.context || l.title + ": ") + text} : {key, dismiss: true});
          if(learn) K().ok("Giselle lo aprendió", "Quedó en Agente IA → Qué sabe: «" + out.title + "». Ahí lo podés editar o borrar.");
          if(V.custom && V.custom.key === key) V.custom = null;
          D.diagnosis.lessons = D.diagnosis.lessons.filter((x) => x.key !== key); V.lesson = null; delete V.text[key]; if(V.tab === "cerebro") paint();
        }catch(err){ btn.disabled = false; btn.textContent = was; K().fail(err); }
        return;
      }
      const r = e.target.closest("[data-r]"), t = e.target.closest("[data-t]"), go = e.target.closest("tr[data-go]"), teach = e.target.closest("[data-teach]");
      if(t){ V.tab = t.dataset.t; paint(); }
      else if(r || e.target.id === "mtFresh"){
        const prev = V.range;
        if(r) V.range = r.dataset.r;
        box.querySelectorAll("#mtRange button").forEach((b) => { b.disabled = true; b.classList.toggle("on", b.dataset.r === V.range); });
        try{ await load(!r); }catch(err){ V.range = prev; K().fail(err); }
        paint();
      }
      else if(go && !e.target.closest("a")) location.hash = go.dataset.go;
      else if(teach){
        teach.disabled = true; teach.textContent = "Enseñando…";
        try{ const l = await api.post("/agent/train-text", {text: teach.dataset.teach}); teach.textContent = "✓ Aprendido"; K().ok("Giselle lo aprendió", "Quedó en Agente IA → Qué sabe: «" + l.title + "». Ahí lo podés editar o borrar."); }
        catch(err){ teach.disabled = false; teach.textContent = "Enseñárselo"; K().fail(err); }
      }
    };
    // lo escrito en una lección no se pierde si la pantalla se vuelve a dibujar
    box.oninput = (e) => { if(e.target.id === "mtTeach") V.text[V.lesson] = e.target.value; };
    box.onkeydown = (e) => { if((e.key === "Enter" || e.key === " ") && e.target.matches("g[data-pick]")){ e.preventDefault(); e.target.dispatchEvent(new MouseEvent("click", {bubbles: true})); } };
    // mientras corre el análisis se actualiza solo
    api.every(async () => {
      if(H0 && H0.running && box.isConnected){
        const h = await api.get("/metrics/history").catch(() => null);
        if(h){ H0 = h; if(!h.running) await load(true).catch(() => {}); if(D.empty || V.tab === "resumen" || !h.running) paint(); }
      }
      if(!R || !R.running || !box.isConnected) return;
      const n = await api.get("/metrics/report").catch(() => null);
      if(!n) return;
      const ended = R.running && !n.running; R = n;
      if(ended) await load(true).catch(() => {});
      if(V.tab === "analisis" || (ended && V.tab !== "cerebro")) paint();
    }, 4000);
  }
  window.AdminMetricas = {render};
})();
