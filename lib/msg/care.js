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
const NUDGE_DEFAULTS = { enabled: true, afterHours: 20, proofs: true };
const NUDGE_INSTRUCTION = (hours, proofs) => `El contacto dejó de responder hace unas ${hours} horas. Escribile UN mensaje corto para retomar la charla SIN presionar:
- Aportá algo de valor relacionado con lo último que hablaron: resolvé la duda que quedó, contale un dato concreto de la certificación o del campus, o ${proofs ? "mandale un testimonio que encaje con su caso (enviar_testimonio)" : "contale un logro de un egresado"}.
- Usá su nombre si lo sabés y terminá con una pregunta muy fácil de responder (sí/no o elegir entre dos opciones).
- No repitas lo que ya le dijiste, no le reclames que no contestó y no inventes descuentos ni urgencias.
- Si la charla terminó claramente (no le interesa, ya se inscribió, quedó en escribirte en otra fecha, o el último mensaje ya era una despedida), contestá exactamente [SIN_RESPUESTA].`;

async function nudgeConfig() {
  const cfg = await require("./automation").agentConfig();
  return { agent: cfg, nudge: { ...NUDGE_DEFAULTS, ...(cfg.nudge || {}) } };
}

async function nudgeOne(c, cfg, nudge) {
  const auto = require("./automation");
  // marcamos primero: un solo intento por silencio, salga o no salga el mensaje
  await collection("wa_conversations").update(c.id, { nudged_for: c.window_until, nudged_at: iso() });
  if (c.lead) {
    const lead = await collection("promo_leads").getOne(c.lead, { fields: "status" }).catch(() => null);
    if (lead && ["pagado", "descartado"].includes(lead.status)) return "skip: lead " + lead.status;
  }
  await auto.markOld(c, cfg);
  const d = auto.decide(c, { text: "" }, cfg);
  if (!d.reply) return "skip: " + d.reason;
  const voice = c.platform !== "instagram" && cfg.voice && cfg.voice.mode === "always";
  const instruction = NUDGE_INSTRUCTION(nudge.afterHours, nudge.proofs) + (voice ? "\n" + auto.voiceNote(cfg.voice) : "");
  const text = await auto.generateReply(c, { instruction, tools: true });
  if (!text) return "skip: la IA decidió no escribir";
  const fresh = await collection("wa_conversations").getOne(c.id);
  if (fresh.last_dir === "in") return "skip: el contacto escribió mientras tanto";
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
  const hours = Math.max(2, Math.min(22, +nudge.afterHours || 20));
  // última vez que escribió el contacto = window_until − 24 h
  const list = await collection("wa_conversations").getList(1, 5, {
    filter: filter("status = 'open' && last_dir = 'out' && handoff = false && ai_mode != 'off' && student = '' && window_until > {:min} && window_until <= {:max} && (nudged_for = '' || nudged_for != window_until)", {
      min: iso(now + 30 * 60e3), max: iso(now + (24 - hours) * 3600e3),
    }),
    sort: "window_until",
  }).catch(() => ({ items: [] }));
  const out = [];
  for (const c of list.items) {
    try { out.push(c.id + ": " + (await nudgeOne(c, agent, nudge))); } catch (e) { console.error("[seguimiento]", c.id, e.message); out.push(c.id + ": error " + e.message); }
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

module.exports = { proofs, proofsBlock, sendProof, fileUrl, NUDGE_DEFAULTS, nudgeScan, nudgeOne, careScan, careSend };
