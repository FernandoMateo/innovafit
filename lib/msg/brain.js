// "Cerebro" del clon: documentos (PDF, Word, texto) que el admin sube y edita.
// Se guarda el texto extraído (editable en el panel; subir una versión nueva lo reemplaza).
// Si todos los documentos entran en el prompt van enteros; si no, se buscan los fragmentos
// que tienen que ver con la pregunta (búsqueda por palabras, sin servicios externos).
const { collection, HttpError } = require("./db");

const MAX_TEXT = 1500000;     // caracteres por documento
const INLINE = 24000;         // hasta acá los documentos van enteros al prompt
const CHUNK = 1400;

const KINDS = {
  pdf: /\.pdf$|application\/pdf/i,
  docx: /\.docx$|officedocument\.wordprocessingml/i,
  txt: /\.(txt|md|csv)$|^text\//i,
};

function kindOf(name, mime) {
  for (const [k, re] of Object.entries(KINDS)) if (re.test(name || "") || re.test(mime || "")) return k;
  if (/\.doc$|msword/i.test((name || "") + " " + (mime || ""))) throw new HttpError(400, "Ese es un Word viejo (.doc). Guardalo como .docx o PDF y subilo de nuevo.");
  throw new HttpError(400, "Subí un PDF, un Word (.docx) o un texto (.txt).");
}

async function extract(buffer, kind) {
  let text = "";
  if (kind === "pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    try {
      const doc = await getDocumentProxy(new Uint8Array(buffer));
      text = (await extractText(doc, { mergePages: true })).text;
    } catch (e) {
      throw new HttpError(400, /password/i.test(e.message || "") ? "El PDF tiene contraseña. Subilo sin contraseña." : "No pude abrir el PDF (¿está dañado?).");
    }
  } else if (kind === "docx") {
    const mammoth = require("mammoth");
    text = (await mammoth.extractRawText({ buffer })).value;
  } else {
    text = buffer.toString("utf8");
  }
  text = String(text || "").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < 20) throw new HttpError(400, kind === "pdf" ? "No encontré texto en el PDF (¿es una imagen escaneada?). Probá con el Word o con un PDF con texto seleccionable." : "El documento no tiene texto.");
  return text.slice(0, MAX_TEXT);
}

const docs = () => collection("clone_docs").getFullList({ sort: "-created" }).catch(() => []);

async function addDoc(buffer, name, mime, replaceId) {
  if (!buffer || !buffer.length) throw new HttpError(400, "El archivo llegó vacío.");
  const kind = kindOf(name, mime);
  const text = await extract(buffer, kind);
  const data = { name: String(name || "Documento").slice(0, 160), kind, text, chars: text.length };
  cache = null;
  if (replaceId) return collection("clone_docs").update(replaceId, data);
  return collection("clone_docs").create({ ...data, active: true, share_agent: false });
}

/* ---------- búsqueda ---------- */
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const STOP = new Set("de la el en y a los las un una que por con para del al se lo su es como mas pero sus le ya o este si porque esta entre cuando muy sin sobre tambien me hasta hay donde quien desde todo nos durante todos uno les ni contra otros ese eso ante ellos e esto mi antes algunos que unos yo otro otras otra el tanto esa estos mucho quienes nada muchos cual poco ella estar estas algunas algo nosotros mis tu te ti tus ellas cuanto cuanta como hola quiero saber puedo".split(" "));
const terms = (q) => [...new Set(norm(q).split(/[^a-z0-9ñ]+/).filter((w) => w.length > 2 && !STOP.has(w)))];

let cache = null; // { key, chunks }
async function chunks(forAgent) {
  const all = (await docs()).filter((d) => d.active && (!forAgent || d.share_agent));
  const key = (forAgent ? "a" : "c") + all.map((d) => d.id + d.updated).join("|");
  if (cache && cache.key === key) return { all, list: cache.list };
  const list = [];
  for (const d of all) {
    const paras = d.text.split(/\n\s*\n/);
    let buf = "";
    for (const p of paras) {
      if (buf && buf.length + p.length > CHUNK) { list.push({ doc: d.name, text: buf.trim(), n: norm(buf) }); buf = ""; }
      buf += (buf ? "\n\n" : "") + (p.length > CHUNK * 2 ? p.slice(0, CHUNK * 2) : p);
    }
    if (buf.trim()) list.push({ doc: d.name, text: buf.trim(), n: norm(buf) });
  }
  cache = { key, list };
  return { all, list };
}

async function search(q, { forAgent = false, limit = 5 } = {}) {
  const t = terms(q);
  if (!t.length) return [];
  const { list } = await chunks(forAgent);
  return list
    .map((c) => ({ c, score: t.reduce((s, w) => s + (c.n.includes(w) ? 1 + Math.min(3, c.n.split(w).length - 2) * 0.2 : 0), 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => ({ documento: x.c.doc, texto: x.c.text }));
}

// Bloque para el prompt. query: lo último que se habló, para traer lo relevante si no entra todo.
async function brainBlock({ forAgent = false, query = "" } = {}) {
  const { all } = await chunks(forAgent);
  if (!all.length) return "";
  const head = forAgent ? "DOCUMENTOS DE INNOVAFIT (información oficial; usala para responder):" : "TU CEREBRO (documentos que te cargó; es tu base de conocimiento, respetala):";
  const total = all.reduce((s, d) => s + d.text.length, 0);
  if (total <= INLINE) return "\n\n" + head + "\n" + all.map((d) => "=== " + d.name + " ===\n" + d.text).join("\n\n");
  const hits = query ? await search(query, { forAgent, limit: 6 }) : [];
  return "\n\n" + head + "\nDocumentos: " + all.map((d) => d.name).join(" · ") + "." +
    (hits.length ? "\nFragmentos relacionados con la charla:\n" + hits.map((h) => "[" + h.documento + "]\n" + h.texto).join("\n---\n") : "") +
    (forAgent ? "" : "\nPara cualquier otra cosa buscá en ellos con buscar_conocimiento antes de responder.");
}

module.exports = { addDoc, docs, search, brainBlock, kindOf, invalidate: () => { cache = null; } };
