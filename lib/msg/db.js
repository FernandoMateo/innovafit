// Acceso a PocketBase para el módulo Mensajes, con la misma forma que el SDK
// (collection(x).getList/getFullList/getFirstListItem/getOne/create/update/delete
// y filter(expr, params)), montado sobre lib/pb.js (superusuario, solo servidor).
const { pb } = require("../pb");

const enc = encodeURIComponent;

function qs(opts = {}) {
  const p = [];
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined || v === null || v === "") continue;
    p.push(k + "=" + enc(v));
  }
  return p.length ? "?" + p.join("&") : "";
}

// Igual que pb.filter del SDK: reemplaza {:nombre} por el valor escapado.
function filter(expr, params = {}) {
  return String(expr).replace(/\{:(\w+)\}/g, (_, k) => {
    const v = params[k];
    if (v === null || v === undefined) return "null";
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (v instanceof Date) return "'" + v.toISOString().replace("T", " ") + "'";
    return "'" + String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
  });
}

function collection(name) {
  const base = "/api/collections/" + enc(name) + "/records";
  const list = (page = 1, perPage = 30, o = {}) =>
    pb(base + qs({ page, perPage, filter: o.filter, sort: o.sort, expand: o.expand, fields: o.fields, skipTotal: o.skipTotal ? 1 : "" }));
  return {
    getList: list,
    async getFullList(o = {}) {
      const out = [];
      for (let page = 1; page < 200; page++) {
        const r = await list(page, 500, { ...o, skipTotal: true });
        out.push(...r.items);
        if (r.items.length < 500) break;
      }
      return out;
    },
    async getFirstListItem(f, o = {}) {
      const r = await list(1, 1, { ...o, filter: f, skipTotal: true });
      if (!r.items[0]) throw Object.assign(new Error("No encontrado."), { status: 404 });
      return r.items[0];
    },
    getOne: (id, o = {}) => pb(base + "/" + enc(id) + qs({ expand: o.expand, fields: o.fields })),
    create: (data) => pb(base, { method: "POST", body: data }),
    update: (id, data) => pb(base + "/" + enc(id), { method: "PATCH", body: data }),
    delete: (id) => pb(base + "/" + enc(id), { method: "DELETE" }),
  };
}

async function collections() {
  const r = await pb("/api/collections?perPage=500");
  return r.items;
}

const iso = (d) => new Date(d || Date.now()).toISOString().replace("T", " ");
const digits = (s) => String(s || "").replace(/\D/g, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class HttpError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    if (fields) this.fields = fields;
  }
}

// Mensaje legible de un error de PocketBase (campo: motivo).
function errText(e) {
  if (e instanceof HttpError) return e.message;
  const d = e && e.data && e.data.data;
  if (d && typeof d === "object") {
    const f = Object.entries(d).map(([k, v]) => k + ": " + (v && v.message)).join("; ");
    if (f) return f;
  }
  return (e && e.message) || "Error desconocido";
}

module.exports = { collection, collections, filter, iso, digits, sleep, HttpError, errText };
