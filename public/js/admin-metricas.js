// Admin → Mensajes → Métricas: cómo viene atendiendo la IA desde que se activó.
// Los números los calcula el servidor (lib/msg/metrics.js); el informe lo escribe la IA (lib/msg/insights.js).
(function(){
  "use strict";
  const {esc, errMsg} = UI;
  const K = () => window.AdminKit;
  const V = {range: "all", tab: "resumen", q: "", st: ""};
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
  const rateRows = (list) => rows(list, {max: 100, value: (x) => x.rate, text: (x) => `${pc(x.rate)} <small>de ${num(x.n)}</small>`, few: (x) => x.n < 10});
  const samples = (list) => list && list.length ? `<div class="mt-sam">${list.map((s) => `<a href="${chat(s.id)}"><b>${esc(s.name)}</b> <small>${s.at ? dt(s.at) : ""}</small><br>${esc(s.text || s.detail || "")}${s.quote ? ` <small>«${esc(s.quote)}»</small>` : ""}</a>`).join("")}</div>` : "";
  const chips = (list) => list && list.length ? `<div class="mt-chips">${list.map((s) => `<a href="${chat(s.id)}">Ver charla de ${esc(s.name)}</a>`).join("")}</div>` : "";
  const table = (head, body) => `<div class="mt-tw"><table><thead><tr>${head.map((h, i) => `<th${i ? ' class="r"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;

  /* ---------- gráficos ---------- */
  const nice = (m) => { const p = 10 ** Math.floor(Math.log10(Math.max(1, m))); return [1, 2, 4, 5, 10].map((k) => k * p).find((x) => x >= m) || 10 * p; };
  function frame(n, max, fmt, inner){
    const W = 520, HH = 210, L = 38, B = 24, T = 8, w = W - L, h = HH - B - T;
    const y = (v) => T + h - (v / max) * h, step = w / n, x = (i) => L + i * step;
    const grid = [0, .5, 1].map((k) => `<line class="grid" x1="${L}" x2="${W}" y1="${y(max * k)}" y2="${y(max * k)}"/><text x="${L - 6}" y="${y(max * k) + 4}" text-anchor="end">${fmt(max * k)}</text>`).join("");
    const every = Math.max(1, Math.ceil(n / 7));
    const lab = (l) => l.map((t, i) => (i % every ? "" : `<text x="${x(i) + step / 2}" y="${HH - 6}" text-anchor="middle">${t}</text>`)).join("");
    return inner({W, HH, L, T, h, w, x, y, step, grid, lab});
  }
  function barsChart(days){
    const max = nice(Math.max(1, ...days.flatMap((d) => [d.ai, d.client])));
    return `<div class="mt-legend"><span><i style="background:var(--m-ai)"></i>Respuestas de la IA</span><span><i style="background:var(--m-cl)"></i>Mensajes de clientes</span></div>` +
      frame(days.length, max, (v) => num(v), (f) => {
        const bw = Math.max(1.5, Math.min(18, f.step * .36));
        const bar = (cx, v, c) => { const y = f.y(v), hh = f.T + f.h - y, r = Math.min(4, bw / 2, hh); return v ? `<path fill="${c}" d="M${cx} ${y + hh}V${y + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${y + hh}z"/>` : ""; };
        return `<svg class="mt-svg" viewBox="0 0 ${f.W} ${f.HH}" role="img" aria-label="Mensajes por día de la IA y de los clientes">${f.grid}${days.map((d, i) => { const m = f.x(i) + f.step / 2; return bar(m - bw - 1, d.ai, "var(--m-ai)") + bar(m + 1, d.client, "var(--m-cl)"); }).join("")}${f.lab(days.map((d) => dayLbl(d.day)))}
          ${days.map((d, i) => `<rect class="hit" x="${f.x(i)}" y="${f.T}" width="${f.step}" height="${f.h}" data-tip="${esc(dayLbl(d.day) + "\nIA: " + d.ai + " respuestas\nClientes: " + d.client + " mensajes\nCharlas nuevas: " + d.convs)}"/>`).join("")}</svg>`;
      });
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
  function heat(m){
    const max = Math.max(1, ...m.flat()), D7 = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
    return `<div class="mt-heat">${m.map((r, d) => `<span>${D7[d]}</span>` + r.map((n, h) => `<i${n ? ` style="background:color-mix(in srgb,var(--m-cl) ${Math.round(18 + (n / max) * 82)}%,var(--card))"` : ""} data-tip="${D7[d]} ${h}:00 a ${h + 1}:00\n${plural(n, "mensaje", "mensajes")}"></i>`).join("")).join("")}<span></span>${Array.from({length: 24}, (_, h) => `<span>${h % 6 ? "" : h}</span>`).join("")}</div>`;
  }

  /* ---------- pestañas ---------- */
  const TABS = [["resumen", "Resumen"], ["clientes", "Clientes"], ["funciona", "Qué funciona"], ["errores", "Errores a corregir"], ["analisis", "Análisis y sugerencias"], ["charlas", "Charla por charla"]];
  const delta = (i) => i.change == null ? "—" : `<span class="${i.better === true ? "mt-up" : i.better === false ? "mt-down" : ""}">${i.change > 0 ? "+" : ""}${num(i.change, 1)}${i.unit === "%" ? " pts" : "%"}${i.better === true ? " · mejora" : i.better === false ? " · empeora" : " · igual"}</span>`;
  const val = (i, v) => (i.unit === "ms" ? dur(v) : i.unit === "%" ? pc(v) : num(v, 1));

  const VIEW = {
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
        ${card("Mensajes por día", "", barsChart(D.days))}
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
        ${card("Cuándo escriben", "Más intenso, más mensajes. Hora del centro de México.", heat(c.heat))}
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
      return `<p class="ag-intro" style="margin-bottom:16px">De cada 100 mensajes de la IA, cuántos contestó el cliente. No cuentan los que tienen menos de 24 h sin respuesta ni los que siguió una persona. Los grupos con menos de 10 mensajes se ven atenuados. Que dos cosas ocurran juntas no prueba que una cause la otra.</p><div class="mt-grid">
        ${card("Por tipo de mensaje", "", rateRows(p.kind))}
        ${card("Voz o texto", "", rateRows(p.format))}
        ${card("Por largo", "Sin contar la bienvenida.", rateRows(p.length))}
        ${card("Con o sin pregunta", "", rateRows(p.question))}
        ${card("Según lo que dice", "", rateRows(p.content))}
        ${card("Según cuánto tardó la IA", "", rateRows(p.speed))}
        ${card("Según la hora", "", rateRows(p.hour))}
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
      if(V.tab === "analisis" || (ended && V.tab === "errores")) paint();
    }, 4000);
  }
  window.AdminMetricas = {render};
})();
