// Rutas del módulo Mensajes (/api/msg/*) y webhooks de Zernio y Telegram.
// Equipo (admin y asesores): bandeja. Solo admin: conexión, agente, flujos, avisos y clon.
// Las claves nunca salen del servidor: el panel solo ve los últimos 4 caracteres.
const crypto = require("crypto");
const express = require("express");
const { collection, filter, iso, HttpError, errText, digits } = require("./db");
const store = require("./store");
const z = require("./zernio");
const ai = require("./ai");
const media = require("./media");
const tg = require("./telegram");
const wa = require("./whatsapp");
const auto = require("./automation");
const reach = require("./reach");
const clone = require("./clone");
const crm = require("./convcrm");
const push = require("./push");
const journey = require("./journey");
const metrics = require("./metrics");
const insights = require("./insights");
const history = require("./history");
const alerts = require("./alerts");
const sales = require("./sales");
const { PUBLIC_URL } = require("./config");

const isTeam = (u) => u && (u.role === "admin" || u.role === "agent");

// Voz del agente: solo valores conocidos.
// Recorrido: bienvenida aprobada (opción 1 / 2 / alternar, texto o voz) y guiones de los dos audios.
function cleanJourney(j, prev) {
  const d = journey.DEFAULT_JOURNEY;
  const p = journey.journeyConfig({ journey: prev });
  j = j && typeof j === "object" ? j : {};
  const w = j.welcome || {}, g = j.program || {}, s = j.sales || {};
  const txt = (v, def, max) => (String(v || "").trim() ? String(v).trim().slice(0, max) : def);
  return {
    welcome: {
      enabled: w.enabled === undefined ? p.welcome.enabled : !!w.enabled,
      option: ["1", "2", "alternar"].includes(String(w.option)) ? String(w.option) : p.welcome.option,
      format: ["both", "text", "voice"].includes(w.format) ? w.format : p.welcome.format,
      text1: txt(w.text1, d.welcome.text1, 2000), text2: txt(w.text2, d.welcome.text2, 2000),
      guide: txt(w.guide === undefined ? p.welcome.guide : w.guide, d.welcome.guide, 3000),
    },
    program: {
      enabled: g.enabled === undefined ? p.program.enabled : !!g.enabled,
      audio1: String(g.audio1 === undefined ? p.program.audio1 : g.audio1 || "").trim().slice(0, 4000),
      audio2: String(g.audio2 === undefined ? p.program.audio2 : g.audio2 || "").trim().slice(0, 4000),
      pdf: g.pdf === undefined ? p.program.pdf : journey.pdfMode(g.pdf),
      offerText: txt(g.offerText, p.program.offerText || d.program.offerText, 1000),
      auto: !!g.auto,
    },
    sales: {
      enabled: s.enabled === undefined ? p.sales.enabled : !!s.enabled,
      fixed: s.fixed === undefined ? !!p.sales.fixed : !!s.fixed,
      message: txt(s.message, p.sales.message || d.sales.message, 1000),
    },
  };
}
// Pronunciación: { "ISSA": "Ai Ess Ess Ei", ... } (palabra escrita → cómo se dice en los audios)
function cleanSay(s) {
  const out = {};
  for (const [k, v] of Object.entries(s && typeof s === "object" ? s : media.SAY_DEFAULT).slice(0, 40)) {
    const key = String(k || "").trim().slice(0, 60), val = String(v || "").trim().slice(0, 120);
    if (key && val) out[key] = val;
  }
  return out;
}
function cleanVoice(v) {
  const d = media.AGENT_VOICE;
  v = v || {};
  return {
    mode: ["off", "mirror", "always"].includes(v.mode) ? v.mode : d.mode,
    voiceId: /^[A-Za-z0-9]{10,40}$/.test(v.voiceId || "") ? v.voiceId : d.voiceId,
    voiceName: /^[A-Za-z0-9]{10,40}$/.test(v.voiceId || "") ? String(v.voiceName || "").slice(0, 80) : d.voiceName,
    mood: Object.keys(media.MOODS).includes(v.mood) ? v.mood : d.mood,
    model: ["eleven_multilingual_v2", "eleven_flash_v2_5", "eleven_turbo_v2_5", "eleven_v3"].includes(v.model) ? v.model : d.model,
    maxChars: d.maxChars, dailyChars: d.dailyChars,
    say: cleanSay(v.say),
    v: 2, // lo eligió el panel: se respeta tal cual
  };
}

async function syncWebhook() {
  const prev = await store.getSecret("zernio_webhook");
  const secret = (prev && prev.secret) || crypto.randomBytes(32).toString("hex");
  const ids = [((await wa.waAccount()) || {}).id, ((await wa.igAccount()) || {}).id];
  const hookId = await z.registerWebhook({ url: PUBLIC_URL + "/webhooks/zernio", secret, accountIds: ids, existingId: prev && prev.label });
  await store.setSecret("zernio_webhook", { secret, label: hookId || (prev && prev.label) || "" });
  return hookId || (prev && prev.label) || "";
}

// Si el número se reconectó en Zernio, la cuenta cambia de id: el webhook y las charlas
// quedan apuntando al id viejo y no llega ni sale nada. Se busca la misma cuenta (mismo
// número, o la única que hay) y se pasa todo al id nuevo.
async function healAccounts() {
  let changed = [];
  for (const [key, list] of [["wa_account", () => z.whatsappAccounts()], ["ig_account", () => z.instagramAccounts()]]) {
    const saved = await store.getSetting(key, null);
    if (!saved || !saved.id) continue;
    const accs = await list().catch(() => null);
    if (!accs || !accs.length || accs.some((a) => a.id === saved.id)) continue;
    const same = (a) => (digits(a.phone) && digits(a.phone) === digits(saved.phone)) || (a.username && a.username === saved.username);
    const acc = accs.find(same) || (accs.length === 1 ? accs[0] : null);
    if (!acc) continue;
    await store.setSetting(key, acc);
    for (const c of await collection("wa_conversations").getFullList({ filter: filter("account = {:a}", { a: saved.id }), fields: "id" })) {
      await collection("wa_conversations").update(c.id, { account: acc.id }).catch(() => {});
    }
    changed.push(key);
    console.log("[msg] cuenta reconectada en Zernio:", key, saved.id, "→", acc.id);
  }
  if (changed.length) await syncWebhook().catch((e) => console.error("[msg] webhook:", e.message));
  return changed;
}

// Muestras de voces: link firmado (sin sesión, para que el <audio> lo reproduzca directo) y
// servido como audio/mpeg (algunas muestras vienen mal etiquetadas y el iPhone no las toca).
const PREVIEW_KEY = crypto.randomBytes(32);
const signPreview = (u) => crypto.createHmac("sha256", PREVIEW_KEY).update(u).digest("hex").slice(0, 32);
const previews = new Map();
async function voicePreview(req, res) {
  try {
    const raw = String(req.query.u || "");
    const s = String(req.query.s || "");
    if (s.length !== 32 || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(signPreview(raw)))) return res.status(403).json({ message: "Abrí de nuevo la lista de voces." });
    const u = new URL(raw);
    if (u.protocol !== "https:" || !/(^|\.)elevenlabs\.io$|^storage\.googleapis\.com$/.test(u.hostname)) return res.status(400).json({ message: "Muestra no válida." });
    let buf = previews.get(u.href);
    if (!buf) {
      const r2 = await fetch(u.href, { signal: AbortSignal.timeout(20000) });
      if (!r2.ok) return res.status(502).json({ message: "No se pudo traer la muestra." });
      buf = Buffer.from(await r2.arrayBuffer());
      if (buf.length > 3 * 1024 * 1024) return res.status(413).json({ message: "Muestra demasiado grande." });
      if (previews.size > 80) previews.delete(previews.keys().next().value);
      previews.set(u.href, buf);
    }
    res.set({ "content-type": "audio/mpeg", "cache-control": "private, max-age=86400", "accept-ranges": "none" }).send(buf);
  } catch { res.status(400).json({ message: "Muestra no válida." }); }
}

module.exports = function mount(app, { authUser }) {
  const heal = () => healAccounts().catch((e) => console.error("[msg] revisar cuenta:", e.message));
  setTimeout(heal, 15000).unref();
  setInterval(heal, 10 * 60e3).unref();
  app.get("/api/msg-voice-preview", voicePreview);
  /* ---------- webhooks (antes que cualquier otra cosa: cuerpo crudo para la firma) ---------- */
  app.post("/webhooks/zernio", express.raw({ type: "*/*", limit: "2mb" }), async (req, res) => {
    try {
      const hook = await store.getSecret("zernio_webhook");
      if (!z.validSignature(req.body, req.get("x-zernio-signature"), hook && hook.secret)) return res.status(401).json({ message: "Firma inválida." });
      let evt;
      try { evt = JSON.parse(req.body.toString("utf8")); } catch { return res.status(400).json({ message: "JSON inválido." }); }
      res.json({ ok: true }); // Zernio espera respuesta rápida; lo procesamos después
      wa.handleEvent(evt).catch((e) => console.error("[webhook zernio]", e.message));
    } catch (e) {
      console.error("[webhook zernio]", e.message);
      if (!res.headersSent) res.status(500).json({ message: "Error" });
    }
  });

  app.post("/webhooks/telegram", express.json({ limit: "1mb" }), async (req, res) => {
    if (!(await tg.validHook(req.get("x-telegram-bot-api-secret-token")).catch(() => false))) return res.status(401).end();
    res.json({ ok: true });
    clone.onTelegram(req.body || {}).catch((e) => console.error("[webhook telegram]", e.message));
  });

  /* ---------- API ---------- */
  const r = express.Router();
  r.use(express.json({ limit: "512kb" }));
  r.use(async (req, res, next) => {
    try {
      const user = await authUser(req);
      if (!isTeam(user)) return res.status(user ? 403 : 401).json({ message: user ? "Solo el equipo de InnovaFit." : "Iniciá sesión de nuevo." });
      req.user = user;
      next();
    } catch (e) { next(e); }
  });
  const admin = (req, res, next) => (req.user.role === "admin" ? next() : res.status(403).json({ message: "Solo administradores." }));
  const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).then((out) => { if (!res.headersSent) res.json(out === undefined ? { ok: true } : out); }).catch((e) => {
    const status = e.status && e.status < 600 ? e.status : 500;
    if (status >= 500) console.error("[msg]", req.method, req.path, e.message);
    res.status(status).json({ message: status >= 500 && !(e instanceof HttpError) ? "Algo falló: " + errText(e) : errText(e) });
  });
  const conv = (id) => collection("wa_conversations").getOne(String(id));

  /* ----- resumen para el panel ----- */
  r.get("/me", h(async (req) => {
    const [zk, acc, ig, chain, unread] = await Promise.all([
      store.getSecret("zernio"), wa.waAccount(), wa.igAccount(),
      ai.aiChain("whatsapp").catch(() => []),
      collection("team_notifications").getList(1, 1, { filter: filter("user = {:u} && read = false", { u: req.user.id }), fields: "id" }).then((x) => x.totalItems).catch(() => 0),
    ]);
    const agent = await auto.agentConfig();
    return { isAdmin: req.user.role === "admin", zernio: !!(zk && zk.secret), whatsapp: acc, instagram: ig, ai: chain.map((c) => c.provider), agentOn: agent.enabled, unread };
  }));

  r.get("/team", h(async () => (await collection("users").getFullList({ filter: "role = 'admin' || role = 'agent'", fields: "id,name,email,role" }))));

  r.get("/notifications", h(async (req) => (await collection("team_notifications").getList(1, 30, { filter: filter("user = {:u}", { u: req.user.id }), sort: "-created" })).items));
  r.post("/notifications/read", h(async (req) => {
    const items = await collection("team_notifications").getFullList({ filter: filter("user = {:u} && read = false", { u: req.user.id }), fields: "id" });
    for (const n of items) await collection("team_notifications").update(n.id, { read: true }).catch(() => {});
    return { n: items.length };
  }));

  /* ----- notificaciones push en este dispositivo ----- */
  r.get("/push", h(async (req) => ({ publicKey: await push.publicKey(), kinds: push.KINDS, defaults: push.DEFAULT_PREFS, devices: (await push.devices(req.user.id)).map((d) => ({ id: d.id, device: d.device, prefs: d.prefs, updated: d.updated, end: d.endpoint.slice(-24) })) })));
  r.post("/push/subscribe", h(async (req) => {
    const b = req.body || {};
    const s = await push.subscribe(req.user.id, b.subscription, { device: b.device, prefs: b.prefs });
    return { id: s.id, prefs: s.prefs };
  }));
  r.patch("/push/prefs", h(async (req) => { const b = req.body || {}; const s = await push.setPrefs(req.user.id, b.endpoint, b.prefs || {}); return { prefs: s.prefs }; }));
  r.post("/push/unsubscribe", h(async (req) => push.unsubscribe(req.user.id, req.body && req.body.endpoint)));
  r.post("/push/test", h(async (req) => push.test(req.user.id, req.body && req.body.endpoint)));
  /* ----- bandeja ----- */
  // Eliminar por completo (solo administradores). ?force=1 para un lead pagado.
  const purgeErr = (e) => { if (e.paid) e.message += " Confirmá de nuevo para borrarlo igual."; throw e; };
  r.delete("/conversations/:id/all", admin, h(async (req) => crm.purgeConversation(req.params.id, { force: req.query.force === "1" }).catch(purgeErr)));
  r.delete("/leads/:id/all", admin, h(async (req) => crm.purgeLead(req.params.id, { force: req.query.force === "1" }).catch(purgeErr)));
  r.post("/conversations/:id/ai-reply", h(async (req) => auto.replyNow(req.params.id)));
  r.post("/conversations/:id/send", h(async (req) => {
    const c = await conv(req.params.id);
    const m = await wa.sendMessage(c, req.body && req.body.text, { via: "inbox", author: req.user.id });
    if (c.unread) await collection("wa_conversations").update(c.id, { unread: 0 }).catch(() => {});
    // Respondió una persona: la IA queda en pausa en esta charla hasta que la vuelvan a encender.
    const paused = await auto.pauseForHuman(c, { by: req.user.name || req.user.email || "", source: "panel" }).catch((e) => { console.error("[msg] pausa IA:", e.message); return false; });
    return { ...m, aiPaused: paused };
  }));
  r.post("/conversations/:id/read", h(async (req) => {
    const c = await conv(req.params.id);
    if (c.unread) await collection("wa_conversations").update(c.id, { unread: 0 });
    if (c.zid && c.account) z.markRead(c.zid, c.account);
    return { ok: true };
  }));
  r.post("/conversations/:id/history", h(async (req) => ({ added: await wa.loadHistory(await conv(req.params.id), 50) })));
  r.patch("/conversations/:id", h(async (req) => {
    const b = req.body || {};
    const data = {};
    if (["open", "done"].includes(b.status)) data.status = b.status;
    if (["auto", "on", "off"].includes(b.ai_mode)) { data.ai_mode = b.ai_mode; if (b.ai_mode !== "off") data.handoff = false; }
    if (typeof b.handoff === "boolean") data.handoff = b.handoff;
    if (b.assignee !== undefined) data.assignee = String(b.assignee || "");
    if (Array.isArray(b.tags)) data.tags = [...new Set(b.tags.map((t) => String(t).toLowerCase().trim().slice(0, 30)).filter(Boolean))].slice(0, 12);
    if (b.notes !== undefined) data.notes = String(b.notes || "").slice(0, 3000);
    if (b.interest !== undefined) data.interest = String(b.interest || "").slice(0, 200);
    if (b.name !== undefined) data.name = String(b.name || "").slice(0, 160);
    const before = data.assignee ? await collection("wa_conversations").getOne(req.params.id).catch(() => null) : null;
    const out = await collection("wa_conversations").update(req.params.id, data);
    if (before && data.assignee && data.assignee !== before.assignee && data.assignee !== req.user.id) {
      wa.notifyTeam({ title: "Te asignaron una conversación", body: (out.name || out.phone || "Contacto") + " · por " + (req.user.name || req.user.email), url: "#/mensajes/bandeja?c=" + out.id, users: [data.assignee], kind: "tarea" }).catch(() => {});
    }
    return out;
  }));
  r.post("/conversations/:id/suggest", h(async (req) => {
    const c = await conv(req.params.id);
    const text = auto.joinParts(await auto.generateReply(c, { instruction: (req.body && req.body.instruction) || "Sugerí la próxima respuesta del equipo.", tools: false, use: "copilot" })) || null;
    return { text: text || "" };
  }));
  /* ----- ficha, resumen, tareas y lead de cada conversación ----- */
  r.patch("/conversations/:id/contact", h(async (req) => {
    const b = req.body || {};
    const c = await conv(req.params.id);
    const data = {};
    if (b.contact && typeof b.contact === "object") {
      const next = { ...(c.contact || {}) };
      for (const k of Object.keys(crm.FIELDS)) if (b.contact[k] !== undefined) next[k] = String(b.contact[k] || "").trim().slice(0, 600);
      for (const k of Object.keys(next)) if (!next[k]) delete next[k];
      if (next.email) next.email = next.email.toLowerCase();
      data.contact = next;
      if (next.name && (!c.name || /^\+?\d[\d\s]+$/.test(c.name))) data.name = next.name.slice(0, 160);
      if (next.programTitle) data.interest = next.programTitle.slice(0, 200);
    }
    if (b.level !== undefined) data.level = crm.LEVELS.includes(b.level) ? b.level : "";
    if (b.next_followup !== undefined) {
      const t = b.next_followup ? new Date(b.next_followup) : null;
      data.next_followup = t && !isNaN(t) ? t.toISOString().replace("T", " ") : "";
      data.followup_notified = false;
    }
    if (b.followup_note !== undefined) data.followup_note = String(b.followup_note || "").slice(0, 400);
    if (b.suggestions !== undefined && Array.isArray(b.suggestions)) data.suggestions = b.suggestions.slice(0, 4);
    return collection("wa_conversations").update(c.id, data);
  }));
  r.post("/conversations/:id/summary", h(async (req) => crm.summarize((await conv(req.params.id)).id)));
  r.get("/conversations/:id/tasks", h(async (req) => crm.tasksOf((await conv(req.params.id)).id)));
  r.post("/conversations/:id/tasks", h(async (req) => {
    const b = req.body || {};
    const c = await conv(req.params.id);
    const t = await crm.addTask(c.id, { title: b.title, due: b.due, in_days: b.in_days, assignee: b.assignee, source: b.suggestion != null ? "ia" : "equipo", author: req.user.name || req.user.email });
    if (t.assignee && t.assignee !== req.user.id) wa.notifyTeam({ title: "Nueva tarea para vos · " + (c.name || c.phone || "contacto"), body: t.title, url: "#/mensajes/bandeja?c=" + c.id, users: [t.assignee], kind: "tarea" }).catch(() => {});
    if (b.suggestion != null) {
      const list = (c.suggestions || []).filter((_, i) => i !== +b.suggestion);
      await collection("wa_conversations").update(c.id, { suggestions: list }).catch(() => {});
    }
    return t;
  }));
  r.patch("/tasks/:id", h(async (req) => {
    const b = req.body || {};
    const data = {};
    if (typeof b.done === "boolean") { data.done = b.done; data.done_at = b.done ? new Date().toISOString().replace("T", " ") : ""; }
    if (b.title !== undefined) data.title = String(b.title || "").trim().slice(0, 300) || undefined;
    if (b.due !== undefined) { const t = b.due ? new Date(b.due) : null; data.due = t && !isNaN(t) ? t.toISOString().replace("T", " ") : ""; data.notified = false; }
    if (b.assignee !== undefined) data.assignee = String(b.assignee || "");
    return collection("wa_tasks").update(req.params.id, data);
  }));
  r.delete("/tasks/:id", h(async (req) => { await collection("wa_tasks").delete(req.params.id); }));
  r.get("/tasks", h(async (req) => {
    const mine = req.query.mine === "1" ? filter(" && (assignee = {:u} || assignee = '')", { u: req.user.id }) : "";
    return (await collection("wa_tasks").getList(1, 100, { filter: "done = false" + mine, sort: "due,created", expand: "conversation,lead,assignee" })).items;
  }));
  r.post("/conversations/:id/lead", h(async (req) => crm.createLead(req.params.id, req.body || {}, req.user)));  r.post("/messages/:id/transcribe", h(async (req) => wa.transcribeMessage(await collection("wa_messages").getOne(req.params.id), { force: true })));
  r.get("/programs", h(async () => collection("programs").getFullList({ filter: "published = true", sort: "order,title", fields: "id,title" })));

  /* ----- todo lo demás: solo admin ----- */
  r.use(admin);

  r.post("/sync", h(async () => wa.syncInbox()));

  // Métricas del agente IA y análisis de las charlas
  r.get("/metrics", h(async (req) => metrics.metrics({ range: String(req.query.range || "all"), fresh: req.query.fresh === "1" })));
  r.get("/metrics/report", h(async () => insights.status()));
  r.get("/metrics/history", h(async () => history.status()));
  r.post("/metrics/history", h(async () => { history.start(); return history.status(); }));
  // el cerebro: enseñarle una sugerencia (o descartarla) y que no vuelva a aparecer
  r.post("/metrics/lesson", h(async (req) => {
    const b = req.body || {}, key = String(b.key || "").slice(0, 120);
    if (!key) throw new HttpError(400, "Falta la sugerencia.");
    const l = b.dismiss ? null : await training.learn(b.text, { source: "texto", target: "agent" });
    if (!b.dismiss && !l) throw new HttpError(400, "No quedó claro qué tiene que aprender. Escribilo con un poco más de detalle.");
    await store.setSetting("ai_lessons_done", { ...(await store.getSetting("ai_lessons_done", {})), [key]: b.dismiss ? "no" : l.id });
    metrics.clear();
    return l ? { id: l.id, title: l.title, content: l.content } : { ok: true };
  }));
  // Alertas al WhatsApp del equipo
  const alertView = async () => ({ cfg: await alerts.config(), kinds: Object.fromEntries(Object.entries(alerts.KINDS).map(([k, v]) => [k, v[1]])), own: ((await wa.waAccount()) || {}).phone || "", log: (await collection("reach_log").getList(1, 12, { filter: "kind = 'alerta'", sort: "-created" }).catch(() => ({ items: [] }))).items });
  r.get("/alerts", h(alertView));
  r.put("/alerts", h(async (req) => ({ saved: await alerts.save(req.body), ...(await alertView()) })));
  r.post("/alerts/test", h(async () => alerts.test()));
  r.post("/metrics/report", h(async () => insights.start()));
  r.put("/metrics/weekly", h(async (req) => insights.setWeekly(!!(req.body && req.body.on))));

  // Conexión
  r.get("/status", h(async () => {
    const [zk, hook, acc, ig, secrets, routing, sync, canT, bot] = await Promise.all([
      store.getSecret("zernio"), store.getSecret("zernio_webhook"), wa.waAccount(), wa.igAccount(),
      store.listSecrets(), ai.aiRouting(), store.getSetting("wa_sync", null), media.canTranscribe(), tg.botInfo(),
    ]);
    return {
      zernio: zk ? { last4: zk.last4 } : null,
      webhook: hook && hook.label ? { id: hook.label, url: PUBLIC_URL + "/webhooks/zernio" } : null,
      whatsapp: acc, instagram: ig, sync, transcribe: canT, telegram: bot,
      providers: Object.entries(ai.AI_PROVIDERS).map(([id, p]) => {
        const s = secrets.find((x) => x.provider === id);
        return { id, label: p.label, defaultModel: p.defaultModel, connected: !!s, last4: s ? s.last4 : "", model: s ? s.label : "" };
      }),
      elevenlabs: (() => { const s = secrets.find((x) => x.provider === "elevenlabs"); return s ? { last4: s.last4 } : null; })(),
      uses: ai.AI_USES, routing,
    };
  }));
  r.post("/zernio/key", h(async (req) => {
    const key = String((req.body && req.body.key) || "").trim();
    if (key.length < 20) throw new HttpError(400, "Pegá la clave completa de Zernio.");
    const accounts = await z.whatsappAccounts(key); // valida la clave
    await store.setSecret("zernio", { secret: key });
    return { accounts };
  }));
  r.delete("/zernio/key", h(async () => { await store.deleteSecret("zernio"); await store.deleteSecret("zernio_webhook"); }));
  r.get("/zernio/accounts", h(async () => {
    const [whatsapp, instagram] = await Promise.all([z.whatsappAccounts(), z.instagramAccounts().catch(() => [])]);
    return { whatsapp, instagram };
  }));
  r.post("/zernio/account", h(async (req) => {
    const b = req.body || {};
    const key = b.platform === "instagram" ? "ig_account" : "wa_account";
    if (!b.id) { await store.setSetting(key, null); return { ok: true }; }
    const list = b.platform === "instagram" ? await z.instagramAccounts() : await z.whatsappAccounts();
    const acc = list.find((a) => a.id === b.id);
    if (!acc) throw new HttpError(404, "No encontramos esa cuenta en Zernio.");
    await store.setSetting(key, acc);
    const hook = await syncWebhook().catch((e) => { console.error("[msg] webhook:", e.message); return null; });
    return { account: acc, webhook: hook };
  }));
  r.post("/zernio/webhook", h(async () => ({ id: await syncWebhook() })));
  r.post("/zernio/diagnose", h(async () => {
    await healAccounts().catch(() => {});
    const acc = await wa.waAccount().catch(() => null);
    const checks = await z.diagnose(acc && acc.id);
    // Últimos envíos que fallaron (agente, flujos o bandeja), con el motivo exacto.
    const jobs = await collection("wa_jobs").getList(1, 5, { filter: "status = 'failed' || (status = 'pending' && error != '')", sort: "-updated", fields: "error,updated,kind" }).catch(() => ({ items: [] }));
    const msgs = await collection("wa_messages").getList(1, 5, { filter: "dir = 'out' && status = 'failed'", sort: "-at", fields: "error,at,via" }).catch(() => ({ items: [] }));
    return { checks, recent: [...jobs.items.map((j) => ({ at: j.updated, what: j.kind === "agent" ? "Agente IA" : "Flujo", error: j.error })), ...msgs.items.map((m) => ({ at: m.at, what: "Mensaje (" + (m.via || "") + ")", error: m.error }))].filter((x) => x.error).slice(0, 6) };
  }));
  r.post("/zernio/webhook/test", h(async () => {
    const hook = await store.getSecret("zernio_webhook");
    if (!hook || !hook.label) throw new HttpError(409, "Primero registrá el webhook.");
    await z.testWebhook(hook.label);
    return { ok: true };
  }));

  r.post("/ai/key", h(async (req) => {
    const b = req.body || {};
    const provider = String(b.provider || "");
    if (provider === "elevenlabs") {
      const key = String(b.key || "").trim();
      await store.setSecret("elevenlabs", { secret: key });
      const voices = await media.listVoices().catch(async (e) => { await store.deleteSecret("elevenlabs"); throw e; });
      return { voices };
    }
    if (!ai.AI_PROVIDERS[provider]) throw new HttpError(400, "Proveedor desconocido.");
    const cur = await store.getSecret(provider);
    const key = String(b.key || "").trim() || (cur && cur.secret);
    if (!key) throw new HttpError(400, "Pegá la clave.");
    const model = String(b.model || "").trim();
    const test = await ai.testKey(provider, key, model);
    await store.setSecret(provider, { secret: key, label: model });
    return test;
  }));
  r.get("/ai/usage", h(async () => ai.claude.usageSummary()));
  r.put("/ai/claude", admin, h(async (req) => {
    const bg = String((req.body && req.body.bgModel) || "");
    if (!ai.claude.MODELS.some((m) => m.id === bg)) throw new HttpError(400, "Modelo desconocido.");
    await store.setSetting("claude_cfg", { ...((await store.getSetting("claude_cfg", null)) || {}), bgModel: bg });
    return { bgModel: bg };
  }));
  r.delete("/ai/key/:provider", h(async (req) => store.deleteSecret(req.params.provider)));
  r.put("/ai/routing", h(async (req) => {
    const b = req.body || {};
    const ok = (p) => (p && ai.AI_PROVIDERS[p] ? p : null);
    const next = { whatsapp: ok(b.whatsapp), copilot: ok(b.copilot), clone: ok(b.clone), primary: ok(b.primary), fallback: b.fallback !== false };
    await store.setSetting("ai_routing", next);
    return next;
  }));

  // Agente
  r.get("/agent", h(async () => ({ cfg: await auto.agentConfig(), defaults: auto.DEFAULT_AGENT, voices: media.MX_VOICES.map(({ id, name }) => ({ id, name })) })));
  r.put("/agent", h(async (req) => {
    const prev = await auto.agentConfig();
    const b = { ...prev, ...(req.body || {}) };
    const d = auto.DEFAULT_AGENT;
    const list = (v) => (Array.isArray(v) ? v : String(v || "").split(/[,\n]/)).map((s) => String(s).trim()).filter(Boolean).slice(0, 200);
    const cfg = {
      enabled: !!b.enabled, name: String(b.name || d.name).slice(0, 80), language: ["auto", "es", "en", "pt"].includes(b.language) ? b.language : "auto",
      tone: String(b.tone || d.tone).slice(0, 200), about: String(b.about || "").slice(0, 6000), instructions: String(b.instructions || "").slice(0, 6000),
      audience: ["all", "new", "students", "leads", "list", "manual"].includes(b.audience) ? b.audience : "all",
      // "Solo contactos nuevos": cuenta desde que se elige la opción (no se mueve al guardar otras cosas)
      newSince: b.audience === "new" ? (prev.audience === "new" && prev.newSince ? prev.newSince : new Date().toISOString()) : "",
      list: list(b.list), exclude: list(b.exclude),
      schedule: { mode: ["always", "inside", "outside"].includes(b.schedule && b.schedule.mode) ? b.schedule.mode : "always", from: (b.schedule && b.schedule.from) || "09:00", to: (b.schedule && b.schedule.to) || "18:00", days: ((b.schedule && b.schedule.days) || [1, 2, 3, 4, 5]).map(Number).filter((n) => n >= 0 && n <= 6) },
      delay: Math.max(0, Math.min(600, +b.delay || 0)), handoff: list(b.handoff),
      teamPhrases: (Array.isArray(b.teamPhrases) ? b.teamPhrases : String(b.teamPhrases || "").split("\n")).map((s) => String(s).trim().slice(0, 300)).filter(Boolean).slice(0, 50),
      aiOnly: !!b.aiOnly, skipStudents: b.skipStudents !== false,
      aiPhrases: (Array.isArray(b.aiPhrases) ? b.aiPhrases : String(b.aiPhrases || "").split("\n")).map((s) => String(s).trim().slice(0, 300)).filter(Boolean).slice(0, 50),
      handoffMessage: String(b.handoffMessage || "").slice(0, 500),
      tools: b.tools !== false, instagram: b.instagram !== false, maxPerDay: Math.max(1, Math.min(200, +b.maxPerDay || 25)), notify: b.notify !== false,
      voice: cleanVoice(b.voice),
      nudge: (() => {
        const n = b.nudge || {};
        const raw = Array.isArray(n.hours) ? n.hours : String(n.hours || "").split(/[,\s]+/);
        let hours = [...new Set(raw.map((x) => Math.round(+x)).filter((x) => x >= 1 && x <= 22))].sort((a, z) => a - z).slice(0, 4);
        if (!hours.length) hours = [3, 6, 20];
        // desde cuándo: solo charlas que empiezan después (no se mueve al guardar)
        const since = (prev.nudge && prev.nudge.since) || new Date().toISOString();
        return { enabled: n.enabled !== false, hours, afterHours: hours[hours.length - 1], proofs: n.proofs !== false, since };
      })(),
      journey: cleanJourney(b.journey, prev.journey),
    };
    await auto.saveAgentConfig(cfg);
    // los audios del programa se dejan generados para que en la charla salgan al instante
    journey.warmProgram(cfg).catch(() => {});
    // Al activarla, se traen las charlas que ya existen en WhatsApp para reconocerlas como anteriores.
    if (cfg.audience === "new" && prev.audience !== "new") wa.syncInbox().catch((e) => console.error("[msg] sync al activar solo nuevos:", e.message));
    return cfg;
  }));
  r.post("/agent/test", h(async (req) => {
    const b = req.body || {};
    const text = String(b.text || "").trim();
    if (!text) throw new HttpError(400, "Escribí un mensaje de prueba.");
    const cur = await auto.agentConfig();
    const cfg = { ...cur, ...(b.cfg || {}) };
    cfg.voice = cleanVoice({ ...cur.voice, ...((b.cfg && b.cfg.voice) || {}) });
    cfg.journey = cleanJourney((b.cfg && b.cfg.journey) || cur.journey, cur.journey);
    const r = await auto.generatePreview(text, cfg, { history: b.history, audio: !!b.audio, state: b.state });
    // la bienvenida en voz también se escucha en el probador
    if (r.welcome && (r.welcome.format === "voice" || r.welcome.format === "both")) {
      try { const a = await media.speech(r.welcome.text.replace(/\*/g, ""), { ...cfg.voice, maxChars: 1500 }); if (a) Object.assign(r.welcome, { audio: a.buffer.toString("base64"), audioMime: a.mime }); }
      catch (e) { r.welcome.voiceError = e.message; }
    }
    if (r.voice) {
      try {
        const a = await media.speech(r.spoken || r.reply, r.aiWelcome ? { ...cfg.voice, maxChars: 1800 } : cfg.voice);
        if (a) Object.assign(r, { audio: a.buffer.toString("base64"), audioMime: a.mime, voiceEngine: a.engine });
        else r.voiceError = "Para escuchar la voz cargá la clave de ElevenLabs (o de OpenAI) en Conexión.";
      } catch (e) { r.voiceError = e.message; }
    }
    return r;
  }));
  // audio del probador → texto
  const rawAudio = express.raw({ type: (rq) => /^(audio\/|video\/(webm|mp4)|application\/octet-stream)/.test(rq.headers["content-type"] || ""), limit: "25mb" });
  const audioMime = (req) => String(req.headers["content-type"] || "audio/webm").split(";")[0].replace(/^video\//, "audio/");
  r.post("/agent/transcribe", rawAudio, h(async (req) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "El audio llegó vacío.");
    const { text } = await media.transcribe(req.body, audioMime(req));
    if (!text || /^\(inaudible\)$/i.test(text)) throw new HttpError(400, "No se entendió el audio.");
    return { text };
  }));
  r.get("/agent/voices", h(async (req) => {
    const out = await media.browseVoices({
      accent: req.query.accent === "all" ? "" : "mexican",
      gender: ["female", "male", "neutral"].includes(req.query.gender) ? req.query.gender : "",
      age: ["young", "middle_aged", "old"].includes(req.query.age) ? req.query.age : "",
      search: String(req.query.q || "").trim(), page: Math.max(0, Math.min(50, +req.query.page || 0)),
    });
    // cada muestra con un link firmado propio (se reproduce directo, también en iPhone)
    for (const v of out.voices) if (v.preview) v.play = "/api/msg-voice-preview?u=" + encodeURIComponent(v.preview) + "&s=" + signPreview(v.preview);
    return out;
  }));
  r.post("/agent/voice-sample", h(async (req) => {
    const v = cleanVoice({ ...(await auto.agentConfig()).voice, ...((req.body && req.body.voice) || {}) });
    const SAMPLE = {
      alegre: "[happy] ¡Hola, hola! Te saluda Giselle, de InnovaFit by ISSA. [excited] Formarte como entrenador es de las mejores decisiones que puedes tomar, ¡en serio! Cuéntame, ¿en qué etapa te encuentras? [chuckles] Prometo que leer los precios duele menos que el día de pierna.",
      calida: "[warmly] ¡Hola! Te saluda Giselle, de InnovaFit by ISSA. Cuéntame con calma en qué etapa te encuentras y con gusto te comparto la certificación y las promociones de este mes.",
      neutral: "Hola, qué tal. Te saluda Giselle, del equipo de InnovaFit by ISSA. Cuéntame en qué etapa te encuentras y te comparto la información de la certificación y las promociones vigentes.",
    };
    // ?text= para escuchar una frase propia (por ejemplo, cómo dice ISSA)
    const own = String((req.body && req.body.text) || "").trim().slice(0, 2000);
    const a = await media.speech(own || SAMPLE[v.mood] || SAMPLE.alegre, own ? { ...v, maxChars: 2000 } : v);
    if (!a) throw new HttpError(409, "Para escuchar la voz cargá la clave de ElevenLabs (o de OpenAI) en Conexión.");
    return { audio: a.buffer.toString("base64"), mime: a.mime, engine: a.engine };
  }));
  // Recorrido: material del programa (PDF oficial y los dos audios de la explicación)
  r.get("/agent/program", h(async () => {
    const cfg = await auto.agentConfig();
    const p = cfg.journey.program;
    const [pdf, a1, a2] = await Promise.all([journey.pdfAsset(), collection("wa_assets").getFirstListItem("key = 'program_audio1'").catch(() => null), collection("wa_assets").getFirstListItem("key = 'program_audio2'").catch(() => null)]);
    const aud = (rec, n) => ({ seconds: journey.secondsOf(p["audio" + n]), url: rec && rec.file ? journey.fileUrl(rec) : "", ready: !!(rec && rec.file) });
    return { pdf: pdf && pdf.file ? { name: pdf.name || pdf.file, url: journey.fileUrl(pdf), updated: pdf.updated } : null, audio1: aud(a1, 1), audio2: aud(a2, 2), ready: journey.programReady(cfg), migration: await store.getSetting("journey_migration_v1", null) };
  }));
  r.post("/agent/program/pdf", express.raw({ type: ["application/pdf", "application/octet-stream"], limit: "30mb" }), h(async (req) => {
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) throw new HttpError(400, "Subí el PDF del programa.");
    if (req.body.slice(0, 5).toString() !== "%PDF-") throw new HttpError(400, "El archivo no es un PDF.");
    const name = String(req.query.name || "Personal Trainer - InnovaFit.pdf").replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 120) || "programa.pdf";
    const rec = await journey.saveAsset("program_pdf", req.body, /\.pdf$/i.test(name) ? name : name + ".pdf", "application/pdf", { name });
    return { name, url: journey.fileUrl(rec) };
  }));
  r.delete("/agent/program/pdf", h(async () => { const a = await journey.pdfAsset(); if (a) await collection("wa_assets").delete(a.id); return { ok: true }; }));
  // Arma los dos guiones con lo que el agente ya sabe (para revisar antes de guardar)
  r.post("/agent/program/draft", h(async () => journey.draftScripts()));
  // Escuchar un guion (sin guardar): ?n=1|2 con el texto del panel
  r.post("/agent/program/listen", h(async (req) => {
    const b = req.body || {};
    const text = String(b.text || "").trim();
    if (!text) throw new HttpError(400, "El guion está vacío.");
    const v = cleanVoice({ ...(await auto.agentConfig()).voice, ...(b.voice || {}) });
    const a = await media.speech(text, { ...v, maxChars: 4000 });
    if (!a) throw new HttpError(409, "Para escuchar la voz cargá la clave de ElevenLabs (o de OpenAI) en Conexión.");
    return { audio: a.buffer.toString("base64"), mime: a.mime, engine: a.engine, seconds: journey.secondsOf(text) };
  }));

  // Entrenamiento del agente (las lecciones van solo al agente)
  const training = require("./training");
  r.post("/agent/train", rawAudio, h(async (req) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "Mandá un archivo de audio.");
    const l = await training.learnAudio(req.body, audioMime(req), { target: "agent" });
    if (!l) throw new HttpError(400, "No encontré nada para aprender en ese audio.");
    return l;
  }));
  r.post("/agent/train-text", h(async (req) => {
    const l = await training.learn(req.body && req.body.text, { source: "texto", target: "agent" });
    if (!l) throw new HttpError(400, "No encontré nada concreto para aprender.");
    return l;
  }));
  r.get("/agent/knowledge", h(async () => training.list({ activeOnly: false, scope: "agent" })));

  // Entrevista: una pregunta al azar de "cliente" + cómo respondería hoy el agente
  r.post("/agent/quiz", h(async () => {
    const q = await training.quizQuestion();
    const cfg = await auto.agentConfig();
    const prev = await auto.generatePreview(q.question, { ...cfg, voice: { ...cfg.voice, mode: "off" } }).catch((e) => ({ error: e.message }));
    return { ...q, current: prev.reply || "", currentError: prev.error || "" };
  }));
  r.post("/agent/quiz/answer", h(async (req) => {
    const b = req.body || {};
    if (!String(b.question || "").trim()) throw new HttpError(400, "Falta la pregunta.");
    if (!b.approved && String(b.answer || "").trim().length < 3) throw new HttpError(400, "Contá cómo hay que responder.");
    const l = await training.quizLesson({ question: b.question, current: b.current, answer: b.answer, approved: !!b.approved, source: b.source });
    if (!l) throw new HttpError(400, "No encontré nada concreto para aprender en esa respuesta.");
    return l;
  }));

  // Copia de seguridad: todo lo que sabe el agente en un .txt
  r.get("/agent/export", async (req, res) => {
    try {
      const cfg = await auto.agentConfig();
      const [lessons, docs] = await Promise.all([training.list({ activeOnly: true, scope: "agent" }), collection("clone_docs").getFullList({ filter: "active = true && share_agent = true", sort: "created" }).catch(() => [])]);
      const { catalog } = require("./context");
      const cat = await catalog().catch(() => "");
      const line = "=".repeat(70);
      const when = new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" });
      const voices = media.MX_VOICES;
      const out = [
        "INNOVAFIT · LO QUE SABE EL AGENTE DE IA", "Copia de seguridad del " + when, line, "",
        "1. CONFIGURACIÓN", line,
        "Se presenta como: " + cfg.name, "Tono: " + cfg.tone, "Idioma: " + cfg.language,
        "Voz: " + (cfg.voice.voiceName || (voices.find((v) => v.id === cfg.voice.voiceId) || {}).name || cfg.voice.voiceId) + " (id " + cfg.voice.voiceId + ") · personalidad: " + cfg.voice.mood + " · responder con audio: " + cfg.voice.mode,
        "Palabras para pasar a un asesor: " + (cfg.handoff || []).join(", "), "Mensaje al derivar: " + cfg.handoffMessage, "",
        "Sobre InnovaFit:", cfg.about || "(vacío)", "", "Reglas del equipo:", cfg.instructions || "(vacío)", "",
        "2. LECCIONES (" + lessons.length + ")", line,
        ...lessons.flatMap((l, i) => [(i + 1) + ". " + l.title + "  [" + (l.source === "audio" ? "audio" : "texto") + " · " + String(l.created).slice(0, 10) + (l.scope === "agent" ? "" : " · del clon") + "]", l.content, ...(l.transcript ? ["  Lo que dijiste: " + l.transcript.replace(/\n/g, " ")] : []), ""]),
        "3. DOCUMENTOS QUE CONSULTA (" + docs.length + ")", line,
        ...docs.flatMap((d) => ["--- " + d.name + " ---", d.text, ""]),
        "4. CATÁLOGO DEL SISTEMA (certificaciones y promociones, se arma solo)", line, cat || "(sin datos)", "",
      ].join("\n");
      res.set({ "content-type": "text/plain; charset=utf-8", "content-disposition": "attachment; filename=\"agente-innovafit-" + new Date().toISOString().slice(0, 10) + ".txt\"" }).send("﻿" + out);
    } catch (e) { res.status(500).json({ message: e.message }); }
  });

  // Flujos
  r.get("/flows", h(async () => collection("wa_flows").getFullList({ sort: "-created" })));
  const flowData = (b) => ({
    name: String(b.name || "Flujo sin nombre").slice(0, 120), description: String(b.description || "").slice(0, 400), enabled: !!b.enabled,
    trigger: b.trigger && typeof b.trigger === "object" ? b.trigger : { type: "any" },
    steps: (Array.isArray(b.steps) ? b.steps : []).filter((s) => s && auto.STEP_TYPES.includes(s.type)).slice(0, 30),
  });
  r.post("/flows", h(async (req) => collection("wa_flows").create({ ...flowData(req.body || {}), runs: 0 })));
  r.patch("/flows/:id", h(async (req) => {
    const b = req.body || {};
    if (Object.keys(b).length === 1 && "enabled" in b) return collection("wa_flows").update(req.params.id, { enabled: !!b.enabled });
    return collection("wa_flows").update(req.params.id, flowData(b));
  }));
  r.delete("/flows/:id", h(async (req) => collection("wa_flows").delete(req.params.id)));
  r.get("/flows/:id/runs", h(async (req) => (await collection("wa_jobs").getList(1, 30, { filter: filter("flow = {:f}", { f: req.params.id }), sort: "-created", expand: "conversation" })).items.map((j) => ({
    id: j.id, status: j.status, log: j.log, created: j.created, error: j.error, who: j.expand && j.expand.conversation ? (j.expand.conversation.name || "+" + j.expand.conversation.phone) : "",
  }))));

  // Avisos y difusión
  r.get("/reach", h(async () => {
    const [cfg, status, log, broadcast, promos, courses] = await Promise.all([
      reach.reachConfig(), reach.templateStatus().catch((e) => ({ _error: e.message })), reach.recentLog(40), reach.broadcastState(),
      collection("promotions").getFullList({ sort: "-created", fields: "id,name,status" }).catch(() => []),
      collection("courses").getFullList({ sort: "order,title", fields: "id,title" }).catch(() => []),
    ]);
    return { cfg, kinds: reach.KINDS, segments: reach.SEGMENTS, templates: Object.entries(reach.TEMPLATES).map(([k, t]) => ({ key: k, ...t, status: (status[t.name] || {}).status || null, reason: (status[t.name] || {}).reason || "" })), templatesError: status._error || null, log, broadcast, promos, courses };
  }));
  r.put("/reach", h(async (req) => {
    const b = req.body || {};
    return reach.saveReachConfig({ enabled: !!b.enabled, kinds: b.kinds || {}, checkoutHours: Math.max(1, Math.min(48, +b.checkoutHours || 3)), hours: b.hours || {} });
  }));
  r.post("/reach/templates", h(async () => reach.createTemplates()));
  r.post("/reach/scan", h(async () => reach.scan()));
  r.post("/reach/audience", h(async (req) => {
    const list = await reach.audience(req.body || {});
    return { total: list.length, sample: list.slice(0, 8).map((x) => x.name || "+" + x.phone) };
  }));
  r.post("/reach/broadcast", h(async (req) => reach.startBroadcast({ opts: (req.body && req.body.audience) || {}, message: req.body && req.body.message, user: req.user.name || req.user.email })));

  // Mi clon
  r.get("/clone", h(async () => clone.cloneOverview()));
  r.put("/clone", h(async (req) => {
    const b = req.body || {};
    const patch = {};
    if ("enabled" in b) patch.enabled = !!b.enabled;
    if (b.name !== undefined) patch.name = String(b.name || "tu clon").slice(0, 60);
    if (b.persona !== undefined) patch.persona = String(b.persona || "").slice(0, 3000);
    if (b.autonomy) patch.autonomy = b.autonomy === "direct" ? "direct" : "confirm";
    if (Array.isArray(b.phones)) patch.phones = b.phones;
    if (b.morning) patch.morning = { enabled: !!b.morning.enabled, hour: Math.max(5, Math.min(12, +b.morning.hour || 8)) };
    if (b.watch) patch.watch = { enabled: !!b.watch.enabled, everyHours: Math.max(1, Math.min(12, +b.watch.everyHours || 3)), from: b.watch.from || "09:00", to: b.watch.to || "21:00", maxPerDay: Math.max(1, Math.min(12, +b.watch.maxPerDay || 4)) };
    if (b.voice) patch.voice = { replies: ["off", "audio", "always"].includes(b.voice.replies) ? b.voice.replies : "off", alerts: !!b.voice.alerts, voiceId: String(b.voice.voiceId || ""), voiceName: String(b.voice.voiceName || ""), model: b.voice.model || "eleven_flash_v2_5" };
    if (!(await clone.cloneConfig()).owner) patch.owner = req.user.id;
    return clone.saveCloneConfig(patch);
  }));
  r.post("/clone/telegram", h(async (req) => tg.connectBot(req.body && req.body.token)));
  r.delete("/clone/telegram", h(async () => { await tg.disconnectBot(); await clone.saveCloneConfig({ telegram: { chatId: "", user: "" } }); }));
  r.post("/clone/pair", h(async (req) => {
    const bot = await tg.botInfo();
    if (!bot) throw new HttpError(409, "Primero conectá el bot de Telegram.");
    await clone.saveCloneConfig({ owner: req.user.id });
    const code = await clone.newPairCode();
    return { url: "https://t.me/" + bot.username + "?start=" + code, expiresIn: 15 };
  }));
  r.post("/clone/unpair", h(async () => clone.saveCloneConfig({ telegram: { chatId: "", user: "" } })));
  // Voz del clon para el panel: ElevenLabs si está configurado; si no, el panel usa la voz del navegador.
  const speak = async (text) => {
    const cfg = await clone.cloneConfig();
    const buf = await media.tts(text, cfg.voice).catch((e) => { console.error("[clon voz]", e.message); return null; });
    return buf ? buf.toString("base64") : null;
  };
  r.post("/clone/chat", h(async (req) => {
    const text = String((req.body && req.body.text) || "").trim();
    if (!text) throw new HttpError(400, "Escribile algo.");
    if (!(await clone.cloneConfig()).owner) await clone.saveCloneConfig({ owner: req.user.id });
    const reply = await clone.panelChat(text);
    return { reply, audio: req.body.voice ? await speak(reply) : null };
  }));
  // Audio grabado en el panel → lo transcribe, el clon responde (y con voz si se pide).
  r.post("/clone/chat-audio", express.raw({ type: (rq) => /^(audio\/|video\/(webm|mp4)|application\/octet-stream)/.test(rq.headers["content-type"] || ""), limit: "25mb" }), h(async (req) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "El audio llegó vacío.");
    if (!(await clone.cloneConfig()).owner) await clone.saveCloneConfig({ owner: req.user.id });
    const mime = String(req.headers["content-type"] || "audio/webm").split(";")[0].replace(/^video\//, "audio/");
    const { text } = await media.transcribe(req.body, mime);
    if (!text || /^\(inaudible\)$/i.test(text)) throw new HttpError(400, "No se entendió el audio.");
    const reply = await clone.panelChat("🎤 " + text);
    return { heard: text, reply, audio: req.query.voice === "0" ? null : await speak(reply) };
  }));

  // Cerebro: documentos PDF / Word / texto
  const brain = require("./brain");
  const fileName = (req) => { try { return decodeURIComponent(String(req.headers["x-file-name"] || "documento")); } catch { return "documento"; } };
  const rawDoc = express.raw({ type: () => true, limit: "30mb" });
  const docMeta = (d) => ({ id: d.id, name: d.name, kind: d.kind, chars: d.chars, active: d.active, share_agent: d.share_agent, created: d.created, updated: d.updated });
  r.get("/clone/docs", h(async () => (await brain.docs()).map(docMeta)));
  r.get("/clone/docs/:id", h(async (req) => collection("clone_docs").getOne(req.params.id)));
  r.post("/clone/docs", rawDoc, h(async (req) => {
    let d = await brain.addDoc(req.body, fileName(req), req.headers["content-type"]);
    if (req.query.agent === "1") { d = await collection("clone_docs").update(d.id, { share_agent: true }); brain.invalidate(); }
    return docMeta(d);
  }));
  r.post("/clone/docs/:id/file", rawDoc, h(async (req) => docMeta(await brain.addDoc(req.body, fileName(req), req.headers["content-type"], req.params.id))));
  r.put("/clone/docs/:id/text", express.text({ type: () => true, limit: "6mb" }), h(async (req) => {
    const text = String(req.body || "").slice(0, 1500000);
    if (text.trim().length < 20) throw new HttpError(400, "El documento quedó casi vacío.");
    brain.invalidate();
    return docMeta(await collection("clone_docs").update(req.params.id, { text, chars: text.length }));
  }));
  r.patch("/clone/docs/:id", h(async (req) => {
    const b = req.body || {}, data = {};
    if (b.name !== undefined) data.name = String(b.name).slice(0, 160);
    if (typeof b.active === "boolean") data.active = b.active;
    if (typeof b.share_agent === "boolean") data.share_agent = b.share_agent;
    brain.invalidate();
    return docMeta(await collection("clone_docs").update(req.params.id, data));
  }));
  r.delete("/clone/docs/:id", h(async (req) => { brain.invalidate(); await collection("clone_docs").delete(req.params.id); }));
  r.post("/clone/pending", h(async (req) => ({ result: await clone.resolvePending(!!(req.body && req.body.yes), (req.body && req.body.which) || "all") })));
  r.put("/clone/facts", h(async (req) => { await clone.setFacts(((req.body && req.body.facts) || []).map((t) => ({ text: String(t.text || t).slice(0, 400), at: t.at || Date.now() })).filter((f) => f.text)); }));
  r.delete("/clone/reminders/:id", h(async (req) => clone.setReminders((await clone.getReminders()).filter((x) => x.id !== req.params.id))));
  r.post("/clone/trash/:id/restore", h(async (req) => clone.restoreTrash(req.params.id)));
  r.post("/clone/test", h(async () => ({ via: await clone.deliver("👋 Prueba: así te aviso cuando hay algo importante.", { kind: "test" }) })));
  r.get("/clone/voices", h(async () => (await media.listVoices()).map((v) => ({ ...v, play: v.preview ? "/api/msg-voice-preview?u=" + encodeURIComponent(v.preview) + "&s=" + signPreview(v.preview) : "" }))));

  // Entrenamiento: audios (grabados en el panel o subidos) y textos → lecciones
  r.post("/clone/train", express.raw({ type: (rq) => /^(audio\/|video\/(webm|mp4)|application\/octet-stream)/.test(rq.headers["content-type"] || ""), limit: "25mb" }), h(async (req) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, "Mandá un archivo de audio.");
    const mime = String(req.headers["content-type"] || "audio/ogg").split(";")[0].replace(/^video\//, "audio/");
    const l = await training.learnAudio(req.body, mime);
    if (!l) throw new HttpError(400, "No encontré nada para aprender en ese audio.");
    return l;
  }));
  r.post("/clone/train-text", h(async (req) => {
    const l = await training.learn(req.body && req.body.text, { source: "texto" });
    if (!l) throw new HttpError(400, "No encontré nada concreto para aprender.");
    return l;
  }));
  r.get("/clone/knowledge", h(async () => training.list({ activeOnly: false })));
  r.patch("/clone/knowledge/:id", h(async (req) => {
    const b = req.body || {}, data = {};
    if (b.title !== undefined) data.title = String(b.title).slice(0, 120);
    if (b.content !== undefined) data.content = String(b.content).slice(0, 12000);
    if (typeof b.share_agent === "boolean") data.share_agent = b.share_agent;
    if (typeof b.active === "boolean") data.active = b.active;
    return collection("clone_knowledge").update(req.params.id, data);
  }));
  r.delete("/clone/knowledge/:id", h(async (req) => collection("clone_knowledge").delete(req.params.id)));
  r.post("/clone/training", h(async (req) => training.setTraining(!!(req.body && req.body.on))));

  app.use("/api/msg", r);
};

module.exports.start = function start() {
  auto.startAutomation();
  clone.startClone();
  reach.startReach();
  crm.startCrm();
  insights.startInsights();
  alerts.startAlerts();
  sales.startSales();
};
module.exports.healAccounts = healAccounts;
