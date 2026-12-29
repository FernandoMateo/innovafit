// Diagnóstico de las charlas (Mensajes → Métricas): cómo terminó cada una y, si el cliente dejó de
// responder, si fue por algo que hizo Giselle o si ella respondió bien. Puro: recibe las charlas ya
// armadas por metrics.js y, si existe, la lectura que hizo la IA de cada una (insights.js).
const MIN = 60e3, HOUR = 3600e3;
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const said = (m) => (m && (m.text || m.transcript)) || "";
const kindOf = (m) => { const a = (m.attachments || [])[0]; return a ? { audio: "[nota de voz]", image: "[imagen]", video: "[video]", document: "[documento]", file: "[documento]", sticker: "[sticker]" }[a.type] || "[adjunto]" : "[sin texto]"; };
const show = (m, n = 420) => (m ? (said(m) || kindOf(m)).slice(0, n) : "");

const OUTCOMES = {
  venta: "Venta cerrada", sin_concluir: "Venta sin concluir",
  avanzo: "Avanzó con el equipo", espera: "Espera a un asesor", sin_respuesta: "Nadie le contestó", activa: "Sigue en curso", no_quiso: "Dijo que no", silencio: "Dejó de responder",
};
const GOOD = ["venta", "sin_concluir", "avanzo", "espera"];
const CAUSES = { bien: "Giselle respondió bien", mejorable: "Pudo responder mejor", fallo: "Fallamos nosotros" };
// grave: la charla se cuenta como "fallamos"; si no, como "pudo responder mejor".
const FLAWS = {
  no_llego: ["El mensaje no llegó", 1], tarde: ["Tardó más de 15 min en contestar", 1], repitio: ["Repitió lo que ya había dicho", 1],
  no_respondio: ["No contestó lo que le preguntaron", 1], dato_incorrecto: ["Dio un dato equivocado", 1], invento: ["Prometió o inventó algo", 1], no_entendio: ["No entendió al cliente", 1],
  sin_paso: ["No dejó una pregunta ni un próximo paso", 0], largo: ["Mensaje demasiado largo", 0], preguntas: ["Hizo varias preguntas juntas", 0],
  insistio: ["Insistió de más", 0], tono: ["Tono robótico o fuera de lugar", 0], no_avanzo: ["Dejó pasar la oportunidad de avanzar", 0], derivo_mal: ["Pasó a un asesor cuando no convenía", 0], otro: ["Otro detalle", 0],
};

// Qué cambiar cuando se repite cada problema. Son criterios, no guiones: Giselle lo dice con sus palabras.
const FIX = {
  sin_concluir: ["Cerrar las ventas que quedaron en el link de PayPal", "Ya tienen el link y no mandaron el comprobante. Son la venta más cercana: escribiles para saber si tuvieron un problema al pagar.", "", "Ventas sin concluir que pasan a cerradas"],
  bienvenida: ["Hacer más fácil la primera respuesta", "Es la primera impresión: probá una bienvenida más corta, que conteste primero lo que preguntó el cliente y cierre con una sola pregunta sencilla.", "En la bienvenida contestá primero lo que la persona preguntó, contá en una frase qué es la certificación y cerrá con una sola pregunta fácil sobre su situación (por ejemplo, si ya entrena o si quiere empezar).", "Que más clientes vuelvan a escribir después del primer mensaje"],
  sin_paso: ["Cerrar cada respuesta con un próximo paso", "Giselle contestó y dejó la charla sin nada para responder. Una pregunta corta mantiene la conversación viva.", "Después de responder una duda, cerrá con una sola pregunta corta y fácil, relacionada con el objetivo de la persona. No dejes la respuesta sin un próximo paso, salvo que se esté despidiendo.", "Respuesta por mensaje"],
  largo: ["Responder más corto", "Los mensajes largos se leen a medias. Conviene contestar lo que preguntó y ofrecer ampliar.", "Contestá solo lo que preguntaron, en una a tres oraciones, y ofrecé ampliar si le interesa. No juntes varios temas en un mensaje.", "Respuesta por mensaje"],
  preguntas: ["Hacer una sola pregunta por mensaje", "Con dos o tres preguntas juntas, el cliente no sabe cuál contestar.", "Hacé una sola pregunta por mensaje y esperá la respuesta antes de hacer la siguiente.", "Respuesta por mensaje"],
  repitio: ["No repetir la misma respuesta", "El cliente insistió y recibió casi lo mismo. Suele faltarle un dato a Giselle.", "Si la persona vuelve a preguntar algo que ya contestaste, no repitas: preguntale qué parte le quedó sin resolver o avisale que un asesor se lo confirma.", "Repeticiones en Errores a corregir"],
  tarde: ["Contestar más rápido", "Pasaron más de 15 minutos entre el mensaje del cliente y la respuesta.", "", "Demora de la IA"],
  no_llego: ["Recuperar los mensajes que no llegaron", "El cliente nunca vio la respuesta. Hay que escribirle a mano y revisar la conexión.", "", "Fallas técnicas"],
  espera: ["Atender más rápido a los que piden precio", "Giselle hizo su parte y los pasó al equipo, pero nadie les escribió. Son los que están más cerca de comprar.", "", "Clientes que esperan a un asesor"],
  bien: ["Mejorar cómo se retoma la charla", "Giselle respondió bien y aun así el cliente se fue. Acá no se gana corrigiendo respuestas, sino con el seguimiento: retomar con algo nuevo y útil, no preguntar si sigue ahí.", "En los seguimientos retomá el tema exacto que le interesaba a la persona y sumá algo nuevo y concreto que le sirva. No preguntes solamente si sigue interesada.", "Clientes que vuelven después de un seguimiento"],
};

function outcomeOf(x, orphans, optOut) {
  if (x.paid || x.sale.status === "closed") return "venta";
  if (x.sale.status === "open") return "sin_concluir";
  if (x.attended || (x.c.handoff && x.human.length)) return "avanzo";
  if (orphans.has(x.c.id)) return "espera";
  const lastIn = x.inbound[x.inbound.length - 1];
  if (lastIn && lastIn.t >= x.start - HOUR && (optOut.test(said(lastIn)) || (x.audit && x.audit.o === "no_interesado"))) return "no_quiso";
  if (x.state === "dejó de responder") return "silencio";
  if (x.state === "sin contestar" && x.c.status !== "done" && !/hac[ií]a falta responder/i.test(x.c.ai_note || "")) return "sin_respuesta";
  return "activa";
}
function flawsOf(x, t) {
  const f = [];
  if (t.failed) f.push("no_llego");
  if (t.waited != null && t.waited > 15 * MIN) f.push("tarde");
  if (x.repeated === t) f.push("repitio");
  if (t.kind !== "bienvenida" && t.words > 90) f.push("largo");
  if (t.kind !== "bienvenida" && t.questions > 1) f.push("preguntas");
  if (!t.questions && !t.prices && t.words > 3) f.push("sin_paso");
  for (const e of (x.audit && x.audit.e) || []) if (FLAWS[e] && !f.includes(e)) f.push(e);
  return f;
}

function diagnose(convs, { now, audit = {}, waiting = [], optOut, link, median }) {
  const orphans = new Set(waiting);
  const cases = convs.map((x) => {
    x.audit = audit[x.c.id] || null;
    const outcome = outcomeOf(x, orphans, optOut);
    // el último mensaje de la IA que no fue un seguimiento: ahí se cortó (o avanzó) la charla
    const main = x.turns.filter((t) => t.kind !== "seguimiento");
    const t = main[main.length - 1] || x.lastTurn;
    const flaws = flawsOf(x, t);
    let cause = null;
    if (outcome === "silencio") {
      cause = flaws.some((k) => FLAWS[k][1]) || (x.audit && x.audit.q <= 2) ? "fallo" : flaws.length || (x.audit && x.audit.q === 3) ? "mejorable" : "bien";
    }
    const before = [...x.list].reverse().find((m) => m.dir === "in" && m.t <= t.start);
    const answered = x.turns.filter((y) => y.result === "answered");
    x.case = {
      ...link(x, "", x.last.t), outcome, cause, flaws: flaws.map((k) => FLAWS[k][0]), keys: flaws, first: t.kind === "bienvenida",
      client: show(before), reply: show({ text: t.text, attachments: t.msgs[0].attachments }), voice: t.voice, waited: t.waited, silence: Math.max(0, now - t.end), prices: t.prices,
      rounds: answered.length, msgs: x.inAfter.length, delay: median(answered.map((y) => y.delay)), topics: x.topics, objections: x.objections, follow: x.turns.filter((y) => y.kind === "seguimiento").length,
      quality: x.audit ? x.audit.q : null, better: (x.audit && x.audit.b) || "", why: (x.audit && x.audit.d) || "",
    };
    delete x.case.text;
    return x.case;
  });
  const by = (f) => cases.filter(f);
  const lost = by((c) => c.outcome === "silencio");
  const n = (k) => lost.filter((c) => c.cause === k).length;

  /* recorrido: columnas y flujos para el diagrama */
  const flow = [];
  const add = (from, to, list) => { if (list.length) flow.push({ from, to, n: list.length }); };
  for (const [side, list] of [["volvio", by((c) => c.msgs > 0)], ["nunca", by((c) => !c.msgs)]]) {
    add("todos", side, list);
    for (const k of Object.keys(OUTCOMES)) add(side, k, list.filter((c) => c.outcome === k));
  }
  for (const k of Object.keys(CAUSES)) add("silencio", k, lost.filter((c) => c.cause === k));

  /* en qué momento se pierden: de cada 100, cuántos siguen (o ya avanzaron) después de cada ida y vuelta */
  const base = by((c) => c.outcome !== "activa").length;
  const survival = [{ step: 0, alive: 100, lost: 0 }];
  let gone = 0;
  for (let k = 0; k < 8; k++) {
    const l = lost.filter((c) => (k === 7 ? c.rounds >= 7 : c.rounds === k)).length;
    gone += l;
    survival.push({ step: k + 1, alive: pct(base - gone, base), lost: l });
  }

  /* temas contra resultado */
  const names = [...new Set(cases.flatMap((c) => c.topics))];
  const topics = names.map((label) => {
    const l = by((c) => c.topics.includes(label)), g = (f) => l.filter(f).length;
    return { label, n: l.length, avanzo: g((c) => GOOD.includes(c.outcome)), activa: g((c) => ["activa", "sin_respuesta", "no_quiso"].includes(c.outcome)), bien: g((c) => c.cause === "bien"), mejorable: g((c) => c.cause === "mejorable"), fallo: g((c) => c.cause === "fallo") };
  }).sort((a, b) => b.n - a.n).slice(0, 10);

  /* qué cambiar primero, por cantidad de clientes que toca */
  const plan = [];
  const step = (key, list) => { if (list.length) plan.push({ key, title: FIX[key][0], why: FIX[key][1], rule: FIX[key][2], measure: FIX[key][3], n: list.length, ids: list.slice(-6).reverse().map((c) => c.id) }); };
  step("sin_concluir", by((c) => c.outcome === "sin_concluir"));
  step("espera", by((c) => c.outcome === "espera"));
  step("bienvenida", lost.filter((c) => c.first && !c.msgs));
  for (const k of ["no_llego", "tarde", "repitio", "sin_paso", "largo", "preguntas"]) step(k, lost.filter((c) => c.keys.includes(k) && !(c.first && !c.msgs && k === "sin_paso")));
  step("bien", lost.filter((c) => c.cause === "bien" && !(c.first && !c.msgs)));
  plan.sort((a, b) => b.n - a.n);

  /* lo que sí funcionó: respuestas que el cliente contestó en charlas que avanzaron, y seguimientos que recuperaron */
  const pair = (x, t) => ({ ...link(x, "", t.start), client: show([...x.list].reverse().find((m) => m.dir === "in" && m.t <= t.start)), reply: show({ text: t.text, attachments: t.msgs[0].attachments }), voice: t.voice, after: show(t.next), delay: t.delay });
  const good = [], back = [];
  for (const x of convs) for (const t of x.turns) if (t.result === "answered" && said(t.next).trim().split(/\s+/).length >= 2 && t.text) {
    if (t.kind === "seguimiento") back.push(pair(x, t));
    else if (GOOD.includes(x.case.outcome)) good.push(pair(x, t));
  }
  const spread = (l, m) => { const seen = new Set(); return l.reverse().filter((e) => !seen.has(e.id) && seen.add(e.id)).slice(0, m); };

  return {
    outcomes: Object.entries(OUTCOMES).map(([key, label]) => ({ key, label, n: by((c) => c.outcome === key).length })),
    causes: Object.entries(CAUSES).map(([key, label]) => ({ key, label, n: n(key), pct: pct(n(key), lost.length) })),
    lost: lost.length, total: cases.length, base, audited: cases.filter((c) => c.quality != null).length, flow, survival, topics, plan,
    wins: spread(good, 8), revived: spread(back, 6), cases: cases.slice().reverse().slice(0, 600).map(({ keys, ...c }) => c),
  };
}

/* ---------- el cerebro: qué conviene enseñarle ---------- */
// Salen de los números; las que escribe la IA (insights.js) se suman y van primero.
function lessons(d, { report, done = {} } = {}) {
  const out = [];
  const put = (l) => { if (!done[l.key] && !out.some((o) => o.key === l.key)) out.push(l); };
  const key = (s) => String(s).toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").slice(0, 70);
  for (const l of (report && report.lessons) || []) put({ key: "ia:" + key(l.title), area: l.area, title: l.title, why: l.why, rule: l.rule, need: l.need, ids: l.ids || [], ai: true });
  for (const e of [...((report && report.errors) || []), ...((report && report.suggestions) || [])]) if (e.rule) put({ key: "ia:" + key(e.title), area: "Estrategia", title: e.title, why: e.detail, rule: e.rule, need: "", ids: (e.samples || []).map((s) => s.id), ai: true });
  for (const q of (report && report.questions) || []) put({ key: "preg:" + key(q), area: "Datos que faltan", title: q, why: "Los clientes lo preguntan y Giselle no lo resuelve bien.", rule: "", need: "¿Qué tiene que contestar?", ids: [], ai: true });
  for (const p of d.plan) if (p.rule) put({ key: "plan:" + p.key, area: p.key === "bien" ? "Seguimiento" : p.key === "bienvenida" ? "Bienvenida" : "Forma de responder", title: p.title, why: p.n + (p.n === 1 ? " cliente dejó" : " clientes dejaron") + " de responder en esta situación. " + p.why, rule: p.rule, need: "", ids: p.ids });
  const lost = d.cases.filter((c) => c.outcome === "silencio");
  const group = (field, area, title, need) => {
    const m = {};
    for (const c of lost) for (const k of c[field]) (m[k] = m[k] || []).push(c.id);
    for (const [k, ids] of Object.entries(m).sort((a, b) => b[1].length - a[1].length).slice(0, 5)) if (ids.length >= 2) put({ key: field + ":" + key(k), area, title: title(k), why: ids.length + " clientes dejaron de responder después de tocar este tema.", rule: "", need: need(k), ids: ids.slice(0, 6) });
  };
  group("topics", "Temas", (k) => "Cómo seguir cuando preguntan por " + k.charAt(0).toLowerCase() + k.slice(1), () => "¿Qué querés que explique y a dónde tiene que llevar la charla?");
  group("objections", "Objeciones", (k) => "Qué hacer cuando dicen «" + k.toLowerCase() + "»", () => "¿Cómo lo resolverías vos?");
  return out.slice(0, 22);
}

module.exports = { diagnose, lessons, FLAWS, OUTCOMES, CAUSES };
