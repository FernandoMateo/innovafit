// Enamorar al cliente:
//  1. Testimonios: el agente manda el de un egresado que se parece al contacto (audio, video, foto o texto).
//  2. Seguimiento automático: si el contacto dejó de responder, el agente retoma con algo útil
//     una sola vez por silencio, antes de que se cierre la ventana de 24 h de WhatsApp.
//  3. Acompañamiento: bienvenida cálida al pagar, ánimo al 50 % y al terminar el curso,
//     y felicitación al acreditar (con pedido de referidos). Con la ventana cerrada va por plantilla.
const { collection, filter, iso } = require("./db");
const z = require("./zernio");
const wa = require("./whatsapp");
const { PUBLIC_URL } = require("./config");

const at = (d) => (d ? new Date(String(d).replace(" ", "T")) : null);
const first = (n) => String(n || "").trim().split(/\s+/)[0] || "";
const KIND_LABEL = { audio: "audio", video: "video", image: "foto", texto: "texto" };

/* =====================================================================
   1. Testimonios
===================================================================== */
const proofs = () => collection("wa_proofs").getFullList({ filter: "active = true", sort: "-created" }).catch(() => []);
const fileUrl = (p) => (p.file ? PUBLIC_URL + "/pb/api/files/" + p.collectionId + "/" + p.id + "/" + encodeURIComponent(p.file) : "");

async function proofsBlock(conv) {
  const sent = (conv && conv.proofs_sent) || [];
  const list = (await proofs()).filter((p) => !sent.includes(p.id));
  if (!list.length) return "";
  return "\nTESTIMONIOS DE EGRESADOS que podés mandar con enviar_testimonio. Usalos solo cuando encajen con lo que dice el contacto (duda de si funciona, si sirve sin experiencia, si se consigue trabajo, si vale el precio, si le da el tiempo…), como mucho uno por mensaje, y presentalo con una frase natural (\"mirá lo que nos contó Ana, que tampoco entrenaba\"):\n" +
    list.slice(0, 15).map((p) => `- id ${p.id}: ${p.person}${p.city ? " (" + p.city + ")" : ""} · ${KIND_LABEL[p.kind] || "texto"} · le sirve a: ${p.profile || "cualquiera"}${p.quote ? " · dijo: \"" + p.quote.slice(0, 160) + "\"" : ""}`).join("\n") + "\n";
}

async function sendProof(conv, id, { via = "agent" } = {}) {
  const p = await collection("wa_proofs").getOne(String(id || "")).catch(() => null);
  if (!p || !p.active) return { error: "Ese testimonio no existe: usá un id de la lista." };
  if ((conv.proofs_sent || []).includes(p.id)) return { error: "Ya le mandaste ese testimonio." };
  if (conv.id === "preview") return { ok: true, nota: "(prueba: no se envía) Se mandaría el " + (KIND_LABEL[p.kind] || "testimonio") + " de " + p.person + ". Presentalo en tu respuesta." };
  const account = conv.account || ((conv.platform === "instagram" ? await wa.igAccount() : await wa.waAccount()) || {}).id;
  if (p.file && p.kind !== "texto") {
    const url = fileUrl(p);
    const r = await z.sendAttachment(conv.zid, account, url, p.kind === "image" ? "image" : p.kind, { idempotency: "proof-" + conv.id + "-" + p.id });
    await wa.saveMessage(conv, { zid: r.messageId || "", dir: "out", text: "", via, status: "sent", attachments: [{ type: p.kind, url, mime: "", name: p.file }] });
  } else if (p.quote) {
    await wa.sendMessage(conv, "“" + p.quote + "”\n— " + p.person + (p.city ? ", " + p.city : ""), { via });
  } else return { error: "El testimonio no tiene archivo ni texto." };
  const sent = [...new Set([...(conv.proofs_sent || []), p.id])].slice(-30);
  await collection("wa_conversations").update(conv.id, { proofs_sent: sent }).catch(() => {});
  conv.proofs_sent = sent;
  await collection("wa_proofs").update(p.id, { "sends+": 1 }).catch(() => {});
  return { ok: true, nota: "Testimonio de " + p.person + " enviado. Ahora escribí tu mensaje presentándolo en una frase (no repitas lo que dice)." };
}

/* =====================================================================
   2. Seguimiento a los que se enfrían
===================================================================== */
// Seguimientos a las 3, 6 y 20 h desde el último mensaje del prospecto (dentro de la ventana de 24 h).
const NUDGE_DEFAULTS = { enabled: true, hours: [3, 6, 20], afterHours: 20, proofs: true };
const nudgeHours = (n) => {
  const h = (Array.isArray(n.hours) && n.hours.length ? n.hours : [3, 6, 20]).map((x) => Math.round(+x)).filter((x) => x >= 1 && x <= 22);
  return [...new Set(h)].sort((a, b) => a - b).slice(0, 4);
};
const STEP_TONE = [
  "Primer seguimiento: retomá exactamente el último tema y preguntá si quiere que amplíes algo de eso.",
  "Segundo seguimiento: probá otro ángulo, con una pregunta sencilla relacionada con su objetivo profesional (comenzar, trabajar con clientes, profesionalizarse).",
  "Último seguimiento: breve y cálido; ofrecé que un asesor lo acompañe y dejá la puerta abierta, sin presionar.",
];
// Qué pasó en la charla según el recorrido (para que el seguimiento retome el punto exacto).
function journeyStatus(conv) {
  const j = (conv && conv.journey) || {};
  const s = [];
  if (j.welcome) s.push("recibió la bienvenida");
  if (j.program) s.push("recibió los audios del programa (módulos 1-5 y 6-10)" + ((j.program.sent || []).some((s) => String(s).startsWith("offer")) ? " y se le ofreció el PDF" : (j.program.sent || []).includes("pdf") ? " y el PDF" : ""));
  if (j.pdfRequest) s.push("PIDIÓ el PDF del programa (un asesor se lo comparte)");
  if (j.sales) s.push("ya recibió los costos y quedó para el equipo de ventas");
  return s.length ? s.join("; ") : "solo charlaron por mensaje";
}
const NUDGE_INSTRUCTION = ({ hours, step, total, proofs, conv }) => `El contacto no responde desde hace unas ${hours} horas. Este es el seguimiento ${step} de ${total}. Escribile UN mensaje breve, natural y relevante para retomar la charla SIN presionar.
Antes de escribir, mirá el historial y ubicá: el último tema que se explicó, lo último que dijo o preguntó el contacto, y el punto exacto donde se cortó. Recorrido de esta charla: ${journeyStatus(conv)}.
Según dónde quedó:
- Si quedó en los contenidos del programa (módulos), retomá ese módulo o tema y preguntá si quiere que amplíes la información.
- Si preguntó por costos o formas de pago, recordale que un asesor puede explicarle las alternativas y promociones vigentes.
- Si mostró interés pero no respondió la última pregunta, hacé una pregunta sencilla relacionada con su objetivo profesional.
- Si pidió el PDF, confirmá si quiere que un asesor se lo comparta y atienda sus dudas (nunca digas que ya se lo mandaste).
${STEP_TONE[Math.min(step, total) === total ? 2 : Math.min(step - 1, 1)]}
- Usá su nombre si lo sabés. No repitas un seguimiento anterior ni frases que ya le dijiste, no le reclames que no contestó, no inventes descuentos ni urgencias${proofs ? "; si encaja, podés mandarle un testimonio (enviar_testimonio)" : ""}.
- Si la charla terminó claramente (no le interesa, pidió que no le escriban, ya se inscribió, quedó en escribirte otro día o el último mensaje era una despedida), contestá exactamente [SIN_RESPUESTA].`;

// "No me escriban", "ya no me interesa", "baja", "stop"... → no se le hace seguimiento.
const OPT_OUT = /\b(no me (escrib|contact|molest|mand|llam)|ya no (me )?(escrib|interes|quiero)|no (me )?interesa|no gracias|dejen de|deja de|baja\b|stop\b|unsubscribe|no estoy interesad)/i;
async function optedOut(c) {
  const last = await collection("wa_messages").getList(1, 3, { filter: filter("conversation = {:c} && dir = 'in'", { c: c.id }), sort: "-at", fields: "text,transcript" }).catch(() => ({ items: [] }));
  return last.items.some((m) => OPT_OUT.test(String(m.text || "") + " " + String(m.transcript || "")));
}

async function nudgeConfig() {
  const cfg = await require("./automation").agentConfig();
  return { agent: cfg, nudge: { ...NUDGE_DEFAULTS, ...(cfg.nudge || {}) } };
}

// Horas desde el último mensaje del prospecto (window_until = último mensaje entrante + 24 h).
const silenceHours = (c, now = Date.now()) => (now - (at(c.window_until).getTime() - 24 * 3600e3)) / 3600e3;
// Qué seguimiento toca: { step (1..n), total, hours } o null si no toca ninguno nuevo.
function dueStep(c, hours, now = Date.now()) {
  const elapsed = silenceHours(c, now);
  const due = hours.filter((h) => h <= elapsed).length;
  const j = (c.journey && c.journey.nudge) || {};
  const done = j.for === c.window_until ? +j.done || 0 : 0;
  if (!due || due <= done) return null;
  return { step: due, total: hours.length, hours: hours[due - 1] };
}

async function nudgeOne(c, cfg, nudge, due) {
  const auto = require("./automation");
  const hours = nudgeHours(nudge);
  due = due || dueStep(c, hours) || { step: hours.length, total: hours.length, hours: hours[hours.length - 1] };
  // marcamos primero: un solo intento por paso, salga o no salga el mensaje. Al terminar los pasos
  // (o si no corresponde seguir) queda nudged_for = window_until y ese silencio ya no se mira.
  const last = due.step >= due.total;
  const mark = async (finish) => {
    const journey = { ...(c.journey || {}), nudge: { for: c.window_until, done: due.step, at: iso() } };
    c.journey = journey;
    await collection("wa_conversations").update(c.id, { journey, nudged_at: iso(), ...(finish ? { nudged_for: c.window_until } : {}) });
  };
  await mark(last);
  if (c.lead) {
    const lead = await collection("promo_leads").getOne(c.lead, { fields: "status" }).catch(() => null);
    if (lead && ["pagado", "descartado"].includes(lead.status)) { await mark(true); return "skip: lead " + lead.status; }
  }
  if (await optedOut(c)) { await mark(true); return "skip: pidió que no lo contacten"; }
  // solo charlas nuevas: a las que ya existían antes de activar los seguimientos no se les escribe
  if (nudge.since && (await auto.startedBefore(c, nudge.since))) { await mark(true); return "skip: la charla ya existía antes de activar los seguimientos"; }
  await auto.markOld(c, cfg);
  const d = auto.decide(c, { text: "" }, cfg);
  if (!d.reply) { await mark(true); return "skip: " + d.reason; }
  const voice = c.platform !== "instagram" && cfg.voice && cfg.voice.mode === "always";
  const instruction = NUDGE_INSTRUCTION({ hours: due.hours, step: due.step, total: due.total, proofs: nudge.proofs, conv: c }) + (voice ? "\n" + auto.voiceNote(cfg.voice) : "");
  const text = await auto.generateReply(c, { instruction, tools: true });
  if (!text) { await mark(true); return "skip: la IA decidió no escribir"; }
  const fresh = await collection("wa_conversations").getOne(c.id);
  if (fresh.last_dir === "in") return "skip: el contacto escribió mientras tanto";
  if (fresh.handoff || fresh.ai_mode === "off") return "skip: la charla pasó a una persona";
  if (voice) {
    try { await wa.sendVoiceMessage(fresh, auto.joinParts(text), cfg.voice, { via: "agent" }); return "voz"; } catch (e) { console.error("[seguimiento] voz:", e.message); }
  }
  await auto.sendSplit(fresh, text, { via: "agent" });
  return "texto";
}

async function nudgeScan() {
  const { agent, nudge } = await nudgeConfig();
  if (!nudge.enabled) return { skipped: "apagado" };
  const { inHours } = require("./automation");
  if (!inHours({ from: "09:00", to: "21:00", days: [0, 1, 2, 3, 4, 5, 6] })) return { skipped: "fuera de horario (9 a 21)" };
  const now = Date.now();
  const hours = nudgeHours(nudge);
  // última vez que escribió el contacto = window_until − 24 h; candidatas: ya pasó el primer plazo
  const list = await collection("wa_conversations").getList(1, 30, {
    filter: filter("status = 'open' && last_dir = 'out' && handoff = false && ai_mode != 'off' && student = '' && window_until > {:min} && window_until <= {:max} && (nudged_for = '' || nudged_for != window_until)" + (nudge.since ? " && created >= {:since}" : ""), {
      min: iso(now + 30 * 60e3), max: iso(now + (24 - hours[0]) * 3600e3), since: nudge.since ? iso(new Date(nudge.since).getTime()) : "",
    }),
    sort: "window_until",
  }).catch(() => ({ items: [] }));
  const out = [];
  let sent = 0;
  for (const c of list.items) {
    if (sent >= 5) break;
    const due = dueStep(c, hours, now);
    if (!due) continue;
    sent++;
    try { out.push(c.id + " (seguimiento " + due.step + "/" + due.total + ", " + due.hours + " h): " + (await nudgeOne(c, agent, nudge, due))); } catch (e) { console.error("[seguimiento]", c.id, e.message); out.push(c.id + ": error " + e.message); }
  }
  return { done: out };
}

/* =====================================================================
   3. Acompañamiento: bienvenida, avance y acreditación
===================================================================== */
const CARE_PROMPT = {
  bienvenida: (x) => `${x.name} acaba de pagar ${x.program}. Escribile la bienvenida a InnovaFit: celebralo con mucha alegría, decile que tomó una gran decisión, que en breve recibe por correo el acceso a la plataforma de ISSA y que su campus de InnovaFit está en ${PUBLIC_URL}/campus. Cerrá ofreciéndote para cualquier duda.`,
  avance50: (x) => `${x.name} ya va por la mitad del curso "${x.course}". Mandale un mensaje corto de ánimo, orgulloso de su avance, y recordale que la meta está cerca.`,
  avance100: (x) => `${x.name} terminó todas las lecciones del curso "${x.course}". Felicitalo con entusiasmo y animalo a hacer el examen final en el campus (${PUBLIC_URL}/campus).`,
  acreditado: (x) => `${x.name} acaba de acreditar "${x.course}" y ya tiene su certificado (folio ${x.folio}). Felicitalo con muchísima alegría. Después, de forma natural y sin presionar, preguntale si conoce a alguien a quien le gustaría formarse como entrenador, que con gusto lo atendemos.`,
};
const CARE_FALLBACK = {
  bienvenida: (x) => `¡${first(x.name)}, bienvenido a InnovaFit! 🎉 Tomaste una gran decisión con ${x.program}. En breve te llega por correo el acceso a ISSA, y tu campus está aquí: ${PUBLIC_URL}/campus . Cualquier duda, escríbeme.`,
  avance50: (x) => `¡${first(x.name)}, ya vas a la mitad de "${x.course}"! 💪 Vas increíble, sigue así.`,
  avance100: (x) => `¡${first(x.name)}, terminaste todas las lecciones de "${x.course}"! 🙌 Ya puedes hacer tu examen final en ${PUBLIC_URL}/campus .`,
  acreditado: (x) => `¡Felicidades, ${first(x.name)}! 🎓 Acreditaste "${x.course}". Estamos muy orgullosos de ti. Si conoces a alguien que quiera formarse como entrenador, con gusto lo atendemos.`,
};
const TEMPLATE_LINE = {
  avance50: (x) => `¡ya vas a la mitad de "${x.course}" y vas increíble!`,
  avance100: (x) => `¡terminaste todas las lecciones de "${x.course}"! Ya puedes hacer tu examen final.`,
  acreditado: (x) => `¡felicidades por acreditar "${x.course}"! Si conoces a alguien que quiera formarse como entrenador, con gusto lo atendemos.`,
};

// Escribe el mensaje con la IA y la voz del agente (si hay ventana abierta); si no, plantilla.
async function careSend({ key, kind, phone, name, conv, event, data }) {
  const reach = require("./reach");
  if (await collection("reach_log").getFirstListItem(filter("key = {:k}", { k: key })).catch(() => null)) return "dup";
  let ok = true, detail = "";
  try {
    const c = conv || (await reach.convFor(phone));
    const open = c && c.window_until && at(c.window_until) > new Date(Date.now() + 5 * 60e3);
    if (open) {
      const auto = require("./automation");
      const cfg = await auto.agentConfig();
      // si una persona del equipo tomó la charla, la IA no escribe: va el texto fijo
      const paused = c.handoff || c.ai_mode === "off";
      const voice = !paused && c.platform !== "instagram" && cfg.voice && cfg.voice.mode !== "off";
      let text = null;
      if (!paused) try { text = await auto.generateReply(c, { instruction: CARE_PROMPT[event](data) + (voice ? "\n" + auto.voiceNote(cfg.voice) : ""), tools: false }); } catch (e) { console.error("[acompañamiento] IA:", e.message); }
      if (text && voice) {
        try {
          await wa.sendVoiceMessage(c, auto.joinParts(text), cfg.voice, { via: "reach" });
          if (event === "bienvenida") await wa.sendMessage(c, "Tu campus: " + PUBLIC_URL + "/campus", { via: "reach" });
          detail = "voz";
        } catch (e) { console.error("[acompañamiento] voz:", e.message); }
      }
      if (!detail) { await require("./automation").sendSplit(c, text || CARE_FALLBACK[event](data), { via: "reach" }); detail = "texto"; }
    } else if (event === "bienvenida") {
      detail = await reach.sendWhatsApp({ phone, name, tpl: reach.TEMPLATES.pago, params: [first(name), data.program, "En breve recibes en tu correo el acceso a la plataforma de ISSA.", PUBLIC_URL + "/campus"] });
    } else {
      detail = await reach.sendWhatsApp({ phone, name, tpl: reach.TEMPLATES.acompanamiento, params: [first(name), TEMPLATE_LINE[event](data), PUBLIC_URL + "/campus"] });
    }
  } catch (e) { ok = false; detail = e.message; }
  await collection("reach_log").create({ key, kind, phone, name: String(name || "").slice(0, 160), ok, detail: String(detail).slice(0, 500) }).catch(() => {});
  if (!ok) console.error("[acompañamiento]", key, detail);
  return detail;
}

async function careScan(cfg) {
  const reach = require("./reach");
  const k = cfg.kinds || {};
  const since = (h) => iso(Date.now() - h * 3600e3);
  const sent = [];
  if (k.bienvenida) {
    const paid = await collection("promo_leads").getFullList({ filter: filter("status = 'pagado' && paidAt >= {:s} && phone != ''", { s: since(48) }) }).catch(() => []);
    for (const l of paid) {
      const phone = reach.waNumber(l.country, l.phone);
      const conv = await collection("wa_conversations").getFirstListItem(filter("lead = {:l}", { l: l.id })).catch(() => null);
      if (!phone && !conv) continue;
      const r = await careSend({ key: "bienvenida:" + l.id, kind: "pago", phone, name: l.name, conv, event: "bienvenida", data: { name: l.name, program: l.programTitle || "tu certificación" } });
      if (r !== "dup") sent.push("bienvenida:" + l.id);
    }
  }
  if (k.avance) {
    // alumnos con lecciones completadas en las últimas 24 h
    const recent = await collection("progress").getFullList({ filter: filter("created >= {:s}", { s: since(24) }), fields: "user,course" }).catch(() => []);
    const pairs = [...new Set(recent.filter((p) => p.user && p.course).map((p) => p.user + "|" + p.course))].slice(0, 40);
    for (const pair of pairs) {
      const [user, course] = pair.split("|");
      const [done, total, u, c] = await Promise.all([
        collection("progress").getList(1, 1, { filter: filter("user = {:u} && course = {:c}", { u: user, c: course }), fields: "id" }).then((r) => r.totalItems).catch(() => 0),
        collection("lessons").getList(1, 1, { filter: filter("course = {:c}", { c: course }), fields: "id" }).then((r) => r.totalItems).catch(() => 0),
        collection("users").getOne(user, { fields: "id,name,phone,country" }).catch(() => null),
        collection("courses").getOne(course, { fields: "id,title" }).catch(() => null),
      ]);
      if (!u || !c || !total || !u.phone) continue;
      const pct = done / total;
      const event = pct >= 1 ? "avance100" : pct >= 0.5 ? "avance50" : null;
      if (!event) continue;
      const phone = reach.waNumber(u.country, u.phone);
      if (!phone) continue;
      const key = event + ":" + user + ":" + course;
      const r = await careSend({ key, kind: "avance", phone, name: u.name, event, data: { name: u.name, course: c.title } });
      if (r !== "dup") sent.push(key);
    }
  }
  if (k.acreditado) {
    const certs = await collection("certificates").getFullList({ filter: filter("created >= {:s} && user != ''", { s: since(48) }), expand: "user" }).catch(() => []);
    for (const ce of certs) {
      const u = ce.expand && ce.expand.user;
      const phone = u ? reach.waNumber(u.country, u.phone) : "";
      if (!phone) continue;
      const r = await careSend({ key: "acreditado:" + ce.id, kind: "avance", phone, name: u.name || ce.studentName, event: "acreditado", data: { name: u.name || ce.studentName, course: ce.title, folio: ce.folio } });
      if (r !== "dup") sent.push("acreditado:" + ce.id);
    }
  }
  return sent;
}

module.exports = { proofs, proofsBlock, sendProof, fileUrl, NUDGE_DEFAULTS, nudgeScan, nudgeOne, careScan, careSend, dueStep, nudgeHours, optedOut, NUDGE_INSTRUCTION, OPT_OUT };
