// CRM de cada conversación: la ficha del contacto (que el agente llena mientras charla),
// el resumen con sugerencias de tareas, el seguimiento y el paso a lead (recién ahí entra al pipeline).
const { collection, filter, iso, digits, HttpError } = require("./db");
const { activeAI, ask } = require("./ai");
const wa = require("./whatsapp");

// Campos de la ficha. El orden es el del panel.
const FIELDS = {
  name: "Nombre",
  email: "Correo",
  city: "Ciudad",
  country: "País",
  programTitle: "Certificación que le interesa",
  isTrainer: "¿Ya trabaja como entrenador? (si/no)",
  goal: "Objetivo o para qué la quiere",
  payment: "Cómo pagaría / presupuesto",
  timing: "Cuándo quiere empezar",
  objections: "Dudas u objeciones",
};
const LEVELS = ["frio", "tibio", "caliente"];

const clip = (v, n = 300) => String(v == null ? "" : v).trim().slice(0, n);

// Suma datos a la ficha. onlyEmpty: no pisa lo que ya estaba (lo que escribió el equipo manda).
function mergeContact(cur, data, { onlyEmpty = false } = {}) {
  const out = { ...(cur || {}) };
  for (const k of Object.keys(FIELDS)) {
    if (data[k] === undefined || data[k] === null) continue;
    let v = clip(data[k], k === "goal" || k === "objections" ? 600 : 200);
    if (k === "email") v = v.toLowerCase();
    if (k === "isTrainer") v = /^s[ií]/i.test(v) ? "si" : /^no/i.test(v) ? "no" : "";
    if (!v) continue;
    if (onlyEmpty && out[k]) continue;
    out[k] = v;
  }
  return out;
}

async function saveContact(convId, data, opts = {}) {
  const c = await collection("wa_conversations").getOne(convId);
  const contact = mergeContact(c.contact, data, opts);
  const patch = { contact };
  if (data.level && LEVELS.includes(data.level) && !(opts.onlyEmpty && c.level)) patch.level = data.level;
  if (contact.programTitle && !c.interest) patch.interest = contact.programTitle.slice(0, 200);
  if (contact.name && (!c.name || /^\+?\d[\d\s]+$/.test(c.name))) patch.name = contact.name.slice(0, 160);
  return collection("wa_conversations").update(convId, patch);
}

/* ---------- resumen + sugerencias ---------- */
const SUMMARY_PROMPT = `Sos el asistente comercial de InnovaFit (certificaciones ISSA para entrenadores personales y campus online). Te paso una conversación de WhatsApp/Instagram con un contacto y su ficha actual.
Devolvé SOLO JSON con:
{
 "summary": "2 a 4 oraciones: quién es, qué quiere, en qué quedó la charla y qué falta",
 "level": "frio" | "tibio" | "caliente",   (caliente = quiere inscribirse/pagar pronto; tibio = interesado con dudas; frío = curiosidad)
 "contact": { ${Object.entries(FIELDS).map(([k, l]) => `"${k}": "${l}"`).join(", ")} },   (solo lo que el contacto dijo de verdad; lo que no se sabe va vacío "")
 "suggestions": [ {"title": "tarea concreta para el equipo, empezando con un verbo", "in_days": 0, "why": "por qué"} ],   (1 a 3 tareas útiles: llamar, mandar temario, confirmar pago, recordar fecha…; in_days: 0 hoy, 1 mañana, etc.)
 "followup": {"in_days": 1, "note": "qué decirle en el próximo contacto"}   (o null si no hace falta)
}
No inventes datos. Escribí en español de México.`;

async function summarize(convId) {
  const c = await collection("wa_conversations").getOne(convId);
  const msgs = await wa.transcript(c.id, 60);
  const lines = msgs.map((m) => (m.dir === "in" ? "CONTACTO: " : "INNOVAFIT: ") + (wa.said(m) || "[adjunto]")).filter((l) => !/: \[adjunto\]$/.test(l));
  if (!lines.length) throw new HttpError(400, "Todavía no hay mensajes para resumir.");
  const ai = { ...(await activeAI("copilot")), use: "fondo" };
  const out = await ask(ai, {
    system: SUMMARY_PROMPT,
    messages: [{ role: "user", content: "FICHA ACTUAL: " + JSON.stringify(c.contact || {}) + "\nINTERÉS: " + (c.interest || "") + "\n\nCONVERSACIÓN:\n" + lines.join("\n").slice(-14000) }],
  });
  const m = String(out || "").match(/\{[\s\S]*\}/);
  let j = {};
  try { j = m ? JSON.parse(m[0]) : {}; } catch { j = {}; }
  if (!j.summary) throw new HttpError(502, "La IA no devolvió un resumen. Probá de nuevo.");
  const contact = mergeContact(c.contact, j.contact || {}, { onlyEmpty: true });
  const suggestions = (Array.isArray(j.suggestions) ? j.suggestions : []).slice(0, 4)
    .map((s) => ({ title: clip(s.title, 200), in_days: Math.max(0, Math.min(60, Math.round(+s.in_days || 0))), why: clip(s.why, 240) }))
    .filter((s) => s.title);
  const patch = { summary: clip(j.summary, 3000), summary_at: iso(Date.now()), suggestions, contact };
  if (LEVELS.includes(j.level)) patch.level = j.level;
  if (contact.programTitle && !c.interest) patch.interest = contact.programTitle.slice(0, 200);
  if (contact.name && (!c.name || /^\+?\d[\d\s]+$/.test(c.name))) patch.name = contact.name.slice(0, 160);
  if (j.followup && j.followup.in_days != null && !c.next_followup) {
    patch.next_followup = iso(dueAt(j.followup.in_days));
    patch.followup_note = clip(j.followup.note, 400);
    patch.followup_notified = false;
  }
  return collection("wa_conversations").update(c.id, patch);
}

// "in_days" → a las 10:00 de México de ese día (o en 2 h si es hoy).
function dueAt(days) {
  const d = Math.max(0, Math.round(+days || 0));
  if (!d) return Date.now() + 2 * 3600e3;
  const t = new Date(Date.now() + d * 864e5);
  t.setUTCHours(16, 0, 0, 0); // 10:00 en CDMX (UTC-6)
  return t.getTime();
}

/* ---------- tareas ---------- */
const tasksOf = (convId) => collection("wa_tasks").getFullList({ filter: filter("conversation = {:c}", { c: convId }), sort: "done,due,created", expand: "assignee" }).catch(() => []);

async function addTask(convId, { title, due, in_days, assignee, source = "equipo", author = "" }) {
  const c = await collection("wa_conversations").getOne(convId);
  const t = clip(title, 300);
  if (!t) throw new HttpError(400, "Escribí la tarea.");
  const when = due ? new Date(due).getTime() : in_days != null ? dueAt(in_days) : null;
  return collection("wa_tasks").create({
    conversation: c.id, lead: c.lead || "", title: t, due: when && !isNaN(when) ? iso(when) : "",
    done: false, assignee: assignee !== undefined ? String(assignee || "") : c.assignee || "", author, source, notified: false,
  });
}

/* ---------- crear lead: recién acá entra al pipeline ---------- */
async function createLead(convId, b = {}, user = {}) {
  const c = await collection("wa_conversations").getOne(convId);
  if (c.lead) {
    const existing = await collection("promo_leads").getOne(c.lead).catch(() => null);
    if (existing) throw new HttpError(400, "Esta conversación ya es un lead.");
  }
  const k = mergeContact(c.contact, b);
  const email = clip(k.email, 160).toLowerCase();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "El correo no es válido: corregilo en Datos o dejalo vacío.");
  const name = clip(k.name || c.name, 120);
  if (!name || /^\+?\d[\d\s]+$/.test(name)) throw new HttpError(400, "Falta el nombre del contacto (completalo en Datos).");
  const progTitle = clip(k.programTitle || c.interest, 160);
  const prog = b.program
    ? await collection("programs").getOne(String(b.program)).catch(() => null)
    : progTitle ? await collection("programs").getFirstListItem(filter("title ~ {:t}", { t: progTitle.slice(0, 60) })).catch(() => null) : null;
  const promo = await collection("promotions").getFirstListItem("status = 'activa'", { sort: "-landing" }).catch(() => null);
  const p = digits(c.phone);
  const info = [k.goal && "Objetivo: " + k.goal, k.payment && "Pago: " + k.payment, k.timing && "Cuándo: " + k.timing, k.objections && "Dudas: " + k.objections].filter(Boolean).join(" · ");
  const lead = await collection("promo_leads").create({
    name, email, phone: p.slice(-10), country: p.length > 10 ? p.slice(0, p.length - 10).slice(0, 6) : "",
    countryName: clip(k.country, 60), city: clip(k.city, 80), isTrainer: ["si", "no"].includes(k.isTrainer) ? k.isTrainer : "",
    program: (prog && prog.id) || "", programTitle: (prog && prog.title) || progTitle,
    promotion: (promo && promo.id) || "", infoNeeded: info.slice(0, 1500),
    source: c.platform === "instagram" ? "instagram" : "whatsapp", status: "contactado", crmStatus: "omitido",
    notes: ("Creado desde la conversación por " + (user.name || user.email || "el equipo") + "." + (c.summary ? "\n\nResumen: " + c.summary : "") + (c.notes ? "\n\nNotas: " + c.notes : "")).slice(0, 3000),
  });
  await collection("wa_conversations").update(c.id, { lead: lead.id, tags: [...new Set([...(c.tags || []), "lead"])].slice(0, 12) });
  for (const t of await tasksOf(c.id)) if (!t.lead) await collection("wa_tasks").update(t.id, { lead: lead.id }).catch(() => {});
  return lead;
}

/* ---------- automático: resúmenes cuando la charla se calma, avisos de tareas y seguimientos ---------- */
let busy = false;
let lastNudge = 0;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const now = Date.now();
    // tareas vencidas → aviso
    const due = await collection("wa_tasks").getList(1, 20, { filter: filter("done = false && notified = false && due != '' && due <= {:n}", { n: iso(now) }) }).catch(() => ({ items: [] }));
    for (const t of due.items) {
      const c = await collection("wa_conversations").getOne(t.conversation).catch(() => null);
      await wa.notifyTeam({ kind: "tarea", title: "Tarea · " + ((c && (c.name || c.phone)) || "contacto"), body: t.title, url: "#/mensajes/bandeja?c=" + t.conversation, users: t.assignee ? [t.assignee] : c && c.assignee ? [c.assignee] : undefined }).catch(() => {});
      await collection("wa_tasks").update(t.id, { notified: true }).catch(() => {});
    }
    // seguimientos que llegan
    const fu = await collection("wa_conversations").getList(1, 20, { filter: filter("followup_notified = false && next_followup != '' && next_followup <= {:n}", { n: iso(now) }) }).catch(() => ({ items: [] }));
    for (const c of fu.items) {
      await wa.notifyTeam({ kind: "seguimiento", title: "Seguimiento · " + (c.name || c.phone || "contacto"), body: c.followup_note || "Toca escribirle de nuevo.", url: "#/mensajes/bandeja?c=" + c.id, users: c.assignee ? [c.assignee] : undefined }).catch(() => {});
      await collection("wa_conversations").update(c.id, { followup_notified: true }).catch(() => {});
    }
    // seguimiento automático a los que dejaron de responder (cada 5 min)
    if (now - lastNudge > 5 * 60e3) {
      lastNudge = now;
      const r = await require("./care").nudgeScan().catch((e) => ({ error: e.message }));
      if (r && r.done && r.done.length) console.log("[seguimiento]", r.done.join(" | "));
    }
    // resumen automático: charlas con mensajes nuevos que llevan 3 min quietas (máx. 2 por vuelta)
    const ai = await activeAI("copilot").catch(() => null);
    if (ai) {
      const quiet = await collection("wa_conversations").getList(1, 2, {
        filter: filter("last_at != '' && last_at <= {:q} && last_at >= {:w} && (summary_at = '' || summary_at < last_at)", { q: iso(now - 3 * 60e3), w: iso(now - 7 * 864e5) }),
        sort: "-last_at",
      }).catch(() => ({ items: [] }));
      for (const c of quiet.items) await summarize(c.id).catch((e) => {
        console.error("[crm] resumen:", e.message);
        return collection("wa_conversations").update(c.id, { summary_at: iso(now) }).catch(() => {}); // no reintentar en cada vuelta
      });
    }
  } catch (e) {
    console.error("[crm]", e.message);
  } finally { busy = false; }
}
function startCrm() { setInterval(tick, 60e3); setTimeout(tick, 15e3); }

/* ---------- eliminar por completo ---------- */
// Borra la conversación con todo (mensajes, trabajos, tareas, memoria de la IA) y su lead.
// Un lead pagado solo se borra con force (sale de Ventas y Finanzas).
async function purgeLead(leadId, { force = false, skipConv } = {}) {
  const lead = await collection("promo_leads").getOne(leadId).catch(() => null);
  if (!lead) return { lead: false, conversations: 0 };
  if (lead.status === "pagado" && !force) throw Object.assign(new HttpError(409, "Este lead tiene un pago registrado: si lo borrás, la venta desaparece de Ventas y Finanzas."), { paid: true });
  let conversations = 0;
  for (const c of await collection("wa_conversations").getFullList({ filter: filter("lead = {:l}", { l: leadId }), fields: "id" })) {
    if (c.id !== skipConv) { await purgeOne(c.id); conversations++; }
  }
  for (const t of await collection("wa_tasks").getFullList({ filter: filter("lead = {:l}", { l: leadId }), fields: "id" })) await collection("wa_tasks").delete(t.id).catch(() => {});
  await collection("promo_leads").delete(leadId);
  return { lead: true, conversations };
}
async function purgeOne(convId) {
  await require("./memory").clearMemory("wa:" + convId).catch(() => {});
  await collection("wa_conversations").delete(convId); // mensajes, trabajos y tareas se borran en cascada
}
async function purgeConversation(convId, { force = false } = {}) {
  const c = await collection("wa_conversations").getOne(convId);
  let lead = { lead: false, conversations: 0 };
  if (c.lead) {
    const l = await collection("promo_leads").getOne(c.lead, { fields: "id,status" }).catch(() => null);
    if (l && l.status === "pagado" && !force) throw Object.assign(new HttpError(409, "El lead de esta charla tiene un pago registrado: si lo borrás, la venta desaparece de Ventas y Finanzas."), { paid: true });
  }
  await purgeOne(c.id);
  if (c.lead) lead = await purgeLead(c.lead, { force, skipConv: c.id });
  return { conversation: true, lead: lead.lead, conversations: 1 + lead.conversations };
}

module.exports = { FIELDS, LEVELS, mergeContact, saveContact, summarize, tasksOf, addTask, createLead, startCrm, dueAt, tick, purgeLead, purgeConversation };
