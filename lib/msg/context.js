// Lo que la IA sabe de InnovaFit: catálogo de certificaciones con precios, promociones
// vigentes con su FAQ oficial y la ficha de cada contacto (alumno, lead de promo,
// inscripciones, evaluación, tickets).
const { collection, filter, digits } = require("./db");
const { TZ } = require("./config");

const money = (n, cur = "MXN") => (n || n === 0 ? "$" + Number(n).toLocaleString("es-MX", { maximumFractionDigits: 0 }) + " " + cur : "");
const day = (d) => (d ? new Date(String(d).replace(" ", "T")).toLocaleDateString("es-MX", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" }) : "");

// Últimos 10 dígitos: así coincide "52 1 322…" con "322…" guardado con o sin código de país.
const tail = (p) => digits(p).slice(-10);

let catalogCache = { at: 0, text: "" };
async function catalog() {
  if (Date.now() - catalogCache.at < 60000 && catalogCache.text) return catalogCache.text;
  const [programs, promos, settings] = await Promise.all([
    collection("programs").getFullList({ filter: "published = true", sort: "order,title" }).catch(() => []),
    collection("promotions").getFullList({ filter: "status = 'activa'", sort: "-landing,endsAt" }).catch(() => []),
    collection("settings").getList(1, 1).then((r) => r.items[0]).catch(() => null),
  ]);
  const lines = ["CERTIFICACIONES (InnovaFit las comercializa; las emite ISSA):"];
  for (const p of programs) {
    const price = p.price ? money(p.price) : p.priceLabel || "";
    lines.push("- " + p.title + (p.kind ? " (" + p.kind + ")" : "") + (price ? " · " + price : "") + (p.priceNote ? " · " + p.priceNote : "") +
      (p.duration ? " · " + p.duration : "") + (p.modality ? " · " + p.modality : "") + (p.summary ? "\n  " + p.summary.slice(0, 300) : ""));
  }
  if (settings && settings.campaignOn && settings.saleMode && settings.saleMode !== "off") {
    lines.push("\nINNOVASALE ACTIVA: " + (settings.campaignTitle || "") + (settings.salePercent ? " · " + settings.salePercent + "% de descuento" : "") +
      (settings.saleEnds ? " · hasta el " + day(settings.saleEnds) : "") + (settings.saleText ? " · " + settings.saleText : ""));
  }
  for (const pr of promos) {
    lines.push("\nPROMOCIÓN VIGENTE: " + (pr.bannerTitle || pr.name) + (pr.endsAt ? " (termina el " + day(pr.endsAt) + ")" : "") +
      (pr.slug ? " · landing: /promo/" + pr.slug : ""));
    const titles = Object.fromEntries(programs.map((p) => [p.id, p.title]));
    for (const it of pr.items || []) {
      lines.push("  - " + (titles[it.program] || "Programa") + ": " + (it.pct ? it.pct + "% off" : "") + (it.finalPrice ? " → " + money(it.finalPrice, pr.currency || "MXN") : "") + (it.priceBefore ? " (antes " + money(it.priceBefore, pr.currency || "MXN") + ")" : ""));
    }
    if (pr.packName) lines.push("  Paquete: " + pr.packName + (pr.packPrice ? " → " + money(pr.packPrice, pr.currency || "MXN") : "") + (pr.packPriceBefore ? " (antes " + money(pr.packPriceBefore, pr.currency || "MXN") + ")" : ""));
    if (pr.conditions) lines.push("  Condiciones: " + pr.conditions.slice(0, 800));
    const faq = (pr.faq || []).filter((f) => f && f.q && f.a).slice(0, 15);
    if (faq.length) lines.push("  Preguntas frecuentes oficiales:\n" + faq.map((f) => "   · " + f.q + " → " + String(f.a).slice(0, 400)).join("\n"));
  }
  catalogCache = { at: Date.now(), text: lines.join("\n") };
  return catalogCache.text;
}

// Busca al alumno o lead por teléfono y arma su ficha.
async function findPeople(phone) {
  const t = tail(phone);
  if (t.length < 8) return { user: null, lead: null };
  const like = (col) => collection(col).getList(1, 5, { filter: filter("phone ~ {:t}", { t }), sort: "-created" }).then((r) => r.items).catch(() => []);
  const [users, leads] = await Promise.all([like("users"), like("promo_leads")]);
  return { user: users.find((u) => tail(u.phone) === t) || null, lead: leads.find((l) => tail(l.phone) === t) || null };
}

async function contactContext(conv) {
  const out = [];
  let user = null, lead = null;
  if (conv.student) user = await collection("users").getOne(conv.student).catch(() => null);
  if (conv.lead) lead = await collection("promo_leads").getOne(conv.lead).catch(() => null);
  if ((!user || !lead) && conv.phone) {
    const found = await findPeople(conv.phone);
    user = user || found.user;
    lead = lead || found.lead;
  }
  if (user) {
    out.push("Es ALUMNO del campus: " + (user.name || "") + " · " + user.email + ".");
    const [ins, enr, certs, tks] = await Promise.all([
      collection("inscriptions").getList(1, 5, { filter: filter("user = {:u}", { u: user.id }), sort: "-created" }).then((r) => r.items).catch(() => []),
      collection("enrollments").getList(1, 10, { filter: filter("user = {:u}", { u: user.id }), expand: "course" }).then((r) => r.items).catch(() => []),
      collection("certificates").getList(1, 10, { filter: filter("user = {:u}", { u: user.id }) }).then((r) => r.items).catch(() => []),
      collection("tickets").getList(1, 3, { filter: filter("user = {:u} && status != 'cerrado'", { u: user.id }), sort: "-lastAt" }).then((r) => r.items).catch(() => []),
    ]);
    for (const i of ins) out.push("Inscripción " + (i.code || "") + " a " + (i.programTitle || "una certificación") + ": estado " + i.status + (i.price ? " · " + money(i.price, i.currency || "MXN") : "") + ".");
    for (const e of enr) out.push("Curso " + ((e.expand && e.expand.course && e.expand.course.title) || "") + ": " + e.status + (e.score ? " (" + e.score + "%)" : "") + ".");
    for (const c of certs) out.push("Certificado " + c.folio + ": " + c.title + ".");
    for (const t of tks) out.push("Ticket de soporte abierto: " + t.subject + " (" + t.status + ").");
  }
  if (lead) {
    out.push("Lead de la promoción: " + lead.name + " · " + lead.email + " · interés: " + (lead.programTitle || "sin definir") + " · estado " + lead.status +
      (lead.isTrainer ? " · ¿entrenador?: " + lead.isTrainer : "") + (lead.city ? " · " + lead.city : "") + (lead.infoNeeded ? " · pidió: " + lead.infoNeeded.slice(0, 200) : "") + ".");
  }
  if (conv.phone) {
    const att = await collection("attempts").getList(1, 1, { filter: filter("phone ~ {:t}", { t: tail(conv.phone) }), sort: "-created" }).then((r) => r.items[0]).catch(() => null);
    if (att) out.push("Hizo la evaluación diagnóstica: " + att.score + "% (" + (att.passed ? "aprobó" : "no aprobó") + ") el " + day(att.created) + ".");
  }
  if (conv.interest) out.push("Interés marcado en la bandeja: " + conv.interest + ".");
  if ((conv.tags || []).length) out.push("Etiquetas: " + conv.tags.join(", ") + ".");
  if (conv.notes) out.push("Notas del equipo: " + conv.notes.slice(0, 600));
  return { text: out.join("\n"), user, lead };
}

module.exports = { catalog, contactContext, findPeople, tail, money, day };
