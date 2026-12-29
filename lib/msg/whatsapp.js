// Bandeja de WhatsApp e Instagram: guarda conversaciones y mensajes (los que entran por
// el webhook de Zernio y los que manda el equipo), manda texto y trae el historial.
const { collection, filter, iso, digits, sleep, HttpError } = require("./db");
const { getSetting, setSetting } = require("./store");
const { sendText, listConversations, listMessages, uploadMedia, sendVoice } = require("./zernio");
const { canTranscribe, download, transcribe, speech, stripTags } = require("./media");

const DAY = 24 * 3600 * 1000;
const PLATFORMS = ["whatsapp", "instagram"];

// La automatización (agente, flujos, clon) se engancha acá sin dependencias circulares.
const hooks = { incoming: null, outgoingHuman: null };

const waAccount = () => getSetting("wa_account", null);
const igAccount = () => getSetting("ig_account", null);

/* ---------- avisos al equipo ---------- */
// Aviso en el panel (campana de Mensajes) y, si está configurado, al celular por ntfy.
async function notifyTeam({ title, body, url = "#/mensajes", users, push = true, kind = "sistema", panel = true }) {
  const admins = users && users.length ? users : (await collection("users").getFullList({ filter: "role = 'admin'", fields: "id" }).catch(() => [])).map((u) => u.id);
  if (panel) {
    for (const id of new Set(admins)) {
      const old = await collection("team_notifications").getFullList({ filter: filter("user = {:u} && read = false && url = {:l}", { u: id, l: url }), fields: "id" }).catch(() => []);
      for (const o of old) await collection("team_notifications").delete(o.id).catch(() => {});
      await collection("team_notifications").create({ user: id, title, body: String(body || "").slice(0, 900), url, read: false }).catch(() => {});
    }
  }
  if (!push) return;
  // notificación push a los dispositivos del equipo (app instalada o navegador)
  require("./push").notify([...new Set(admins)], { title, body, url, kind }).catch((e) => console.error("[push]", e.message));
  const cfg = (await getSetting("wa_agent", null)) || {};
  if (panel && cfg.notify !== false) {
    try { require("../monitor").push(title, String(body || "").slice(0, 300), 3, ["speech_balloon"]).catch(() => {}); } catch {}
  }
}

/* ---------- guardar ---------- */
const findConv = (zid) => collection("wa_conversations").getFirstListItem(filter("zid = {:z}", { z: zid })).catch(() => null);

async function upsertConversation({ zid, platform = "whatsapp", account, phone, username, name, picture }) {
  const cur = await findConv(zid);
  const data = {
    ...(account ? { account } : {}),
    ...(phone ? { phone: digits(phone) } : {}),
    ...(username ? { username: String(username).replace(/^@/, "") } : {}),
    ...(name ? { name: String(name).slice(0, 160) } : {}),
    ...(picture ? { picture: String(picture).slice(0, 1000) } : {}),
  };
  if (cur) {
    if (!cur.platform) data.platform = platform;
    return Object.keys(data).some((k) => data[k] !== cur[k]) ? collection("wa_conversations").update(cur.id, data) : cur;
  }
  // contacto nuevo: si el número coincide con un alumno o un lead de promo, queda vinculado
  let student = "", lead = "";
  if (digits(phone).length >= 8) {
    const { findPeople } = require("./context");
    const found = await findPeople(phone).catch(() => ({}));
    student = (found.user && found.user.id) || "";
    lead = (found.lead && found.lead.id) || "";
  }
  return collection("wa_conversations").create({ zid, platform, status: "open", ai_mode: "auto", unread: 0, tags: [], student, lead, ...data });
}

async function saveMessage(conv, m) {
  const col = collection("wa_messages");
  if (m.zid) {
    const dup = await col.getFirstListItem(filter("zid = {:z}", { z: m.zid })).catch(() => null);
    if (dup) {
      const patch = {};
      if (m.status && m.status !== dup.status) patch.status = m.status;
      // "inbox" es lo que dice Zernio de todo lo que sale por la API: no pisa a quien de verdad lo mandó (IA, flujo, aviso, clon)
      if (m.via && m.via !== dup.via && (["agent", "flow", "reach", "clone"].includes(m.via) || (m.via === "inbox" && ["phone", "zernio"].includes(dup.via)))) patch.via = m.via;
      if (m.author && !dup.author) patch.author = m.author;
      return { record: Object.keys(patch).length ? await col.update(dup.id, patch) : dup, isNew: false };
    }
  }
  const at = m.at ? new Date(m.at) : new Date();
  const record = await col.create({
    conversation: conv.id, zid: m.zid || "", dir: m.dir, text: String(m.text || "").slice(0, 8000), attachments: m.attachments || [],
    at: iso(at), status: m.status || (m.dir === "in" ? "received" : "sent"), via: m.via || (m.dir === "in" ? "contact" : "zernio"),
    author: m.author || "", error: m.error || "",
  });
  if (!conv.last_at || new Date(String(conv.last_at).replace(" ", "T")) <= at) {
    await collection("wa_conversations").update(conv.id, {
      last_text: (m.text || ((m.attachments || []).length ? "📎 " + (m.attachments[0].type || "adjunto") : "")).slice(0, 300),
      last_at: iso(at), last_dir: m.dir,
      ...(m.dir === "in" ? { "unread+": m.live ? 1 : 0, window_until: iso(at.getTime() + DAY), status: "open" } : {}),
    });
    conv.last_at = iso(at);
  }
  return { record, isNew: true };
}

const VIA_OUT = (msg, data) => {
  const src = (data && data.source) || (msg && msg.source);
  if (src === "whatsapp_business_app") return "phone";
  return { api: "inbox" }[(msg && msg.sentVia) || (data && data.sentVia)] || "zernio";
};
const attachmentsOf = (list) => (list || []).map((a) => ({ type: a.type, url: a.url, mime: a.mimeType || "", name: a.filename || "", voice: !!(a.payload && a.payload.voice) }));

/* ---------- audios → texto ---------- */
const isAudio = (a) => !!a && (a.voice || a.type === "audio" || /^audio\//i.test(a.mime || ""));
// Lo que dijo el mensaje: el texto o, si fue un audio, su transcripción.
const said = (m) => (m && m.text) || (m && m.transcript ? "🎤 " + m.transcript : "");

async function transcribeMessage(record, { force = false } = {}) {
  const audio = (record.attachments || []).find(isAudio);
  if (!audio || !audio.url || (record.transcript && !force)) return record;
  try {
    const { buffer, mime } = await download(audio.url);
    const { text, engine } = await transcribe(buffer, audio.mime || mime);
    const updated = await collection("wa_messages").update(record.id, { transcript: text, transcript_engine: engine, transcript_error: "" });
    const conv = await collection("wa_conversations").getOne(record.conversation).catch(() => null);
    if (conv && conv.last_at && new Date(String(conv.last_at).replace(" ", "T")) <= new Date(String(record.at).replace(" ", "T"))) {
      await collection("wa_conversations").update(conv.id, { last_text: ("🎤 " + text).slice(0, 300) }).catch(() => {});
    }
    return updated;
  } catch (e) {
    console.error("[wa] transcripción:", e.message);
    return collection("wa_messages").update(record.id, { transcript_error: String(e.message).slice(0, 500) }).catch(() => record);
  }
}

/* ---------- webhook de Zernio (firma ya verificada) ---------- */
async function handleEvent(evt) {
  const type = evt.event;
  const msg = evt.message || {};
  const platform = msg.platform || (evt.account && evt.account.platform) || "whatsapp";
  if (!PLATFORMS.includes(platform)) return { ignored: true };

  if (["message.delivered", "message.read", "message.failed"].includes(type)) {
    const zid = msg.platformMessageId || msg.id;
    const r = zid && (await collection("wa_messages").getFirstListItem(filter("zid = {:z}", { z: zid })).catch(() => null));
    if (r) await collection("wa_messages").update(r.id, { status: type.split(".")[1], ...(type === "message.failed" ? { error: String((evt.error && (evt.error.message || evt.error.title)) || "No se entregó").slice(0, 500) } : {}) });
    return { ok: true };
  }
  if (!["message.received", "message.sent"].includes(type)) return { ignored: true };

  const zconv = evt.conversation || {};
  const sender = msg.sender || {};
  const zid = msg.conversationId || zconv.id;
  if (!zid) return { ignored: true };
  const incoming = type === "message.received";
  const ig = platform === "instagram";
  const conv = await upsertConversation({
    zid, platform,
    account: (evt.account && (evt.account.accountId || evt.account.id)) || zconv.accountId || "",
    phone: ig ? "" : incoming ? (sender.phoneNumber || sender.id) : (zconv.participantId || ""),
    username: ig && incoming ? sender.username : "",
    name: incoming ? (sender.name || sender.username) : zconv.participantName,
    picture: incoming ? sender.picture : zconv.participantPicture,
  });
  const firstContact = incoming && !conv.last_at;
  const { record, isNew } = await saveMessage(conv, {
    zid: msg.platformMessageId || msg.id, dir: incoming ? "in" : "out", text: msg.text, at: msg.sentAt || evt.timestamp,
    attachments: attachmentsOf(msg.attachments), via: incoming ? "contact" : VIA_OUT(msg, evt), live: true,
  });
  if (incoming && isNew && hooks.incoming) {
    const message = (record.attachments || []).some(isAudio) && (await canTranscribe()) ? await transcribeMessage(record) : record;
    const fresh = await collection("wa_conversations").getOne(conv.id);
    hooks.incoming({ conv: fresh, message, firstContact }).catch((e) => console.error("[wa] automatización:", e.message));
  }
  // Alguien del equipo contestó desde el celular (WhatsApp Business) o desde Zernio: la IA se pausa
  // en esa charla. Se espera unos segundos por si era el eco de un envío del propio sistema.
  if (!incoming && isNew && ["phone", "zernio"].includes(record.via) && hooks.outgoingHuman) {
    setTimeout(() => hooks.outgoingHuman(conv, record), 8000).unref?.();
  }
  return { ok: true, isNew };
}

/* ---------- mandar ---------- */
async function sendMessage(conv, text, { via = "inbox", author = "" } = {}) {
  text = String(text || "").replace(/\s*\|\|\|\s*/g, "\n\n").trim();
  if (!text) throw new HttpError(400, "El mensaje está vacío.");
  if (text.length > 4000) throw new HttpError(400, "El mensaje es demasiado largo (máximo 4000 caracteres).");
  const account = conv.account || (conv.platform === "instagram" ? (await igAccount()) || {} : (await waAccount()) || {}).id;
  if (!account) throw new HttpError(409, "Falta elegir la cuenta en Mensajes → Conexión.");
  const windowClosed = conv.window_until && new Date(String(conv.window_until).replace(" ", "T")) < new Date();
  const r = await sendText(conv.zid, account, text, undefined, { humanAgent: conv.platform === "instagram" && via === "inbox" && windowClosed }).catch((e) => {
    // Explica en castellano por qué WhatsApp/Instagram no dejó mandarlo.
    if ([401, 403, 400].includes(e.status) || /unauthori|not authori|permission|forbidden/i.test(e.message)) {
      const why = windowClosed
        ? (conv.platform === "instagram" ? "Pasaron más de 7 días desde su último mensaje: Instagram ya no deja escribirle hasta que vuelva a escribir." : "Pasaron más de 24 h desde su último mensaje: WhatsApp solo deja mandar una plantilla aprobada (Mensajes → Avisos) hasta que el contacto vuelva a escribir.")
        : e.zcode === "platform_api_error" ? "WhatsApp (Meta) no lo aceptó." : "Revisá en zernio.com que el número siga conectado y que la clave de la API sea la vigente (Mensajes → Conexión).";
      throw Object.assign(new HttpError(409, "No se pudo enviar. " + why + " Detalle: " + e.message), { zcode: e.zcode });
    }
    throw e;
  });
  const { record } = await saveMessage(conv, { zid: r.messageId || "", dir: "out", text, via, author, status: "sent" });
  return record;
}

// Nota de voz: genera el audio con la voz del agente, lo sube y lo manda. El texto queda guardado
// en el mensaje (se ve en la bandeja y sirve de historial para la IA).
async function sendVoiceMessage(conv, text, voiceCfg, { via = "agent" } = {}) {
  if (conv.platform === "instagram") throw new HttpError(400, "Las notas de voz son solo para WhatsApp.");
  const account = conv.account || ((await waAccount()) || {}).id;
  if (!account) throw new HttpError(409, "Falta elegir la cuenta en Mensajes → Conexión.");
  text = String(text || "").replace(/\s*\|\|\|\s*/g, " ");
  const audio = await speech(text, voiceCfg, { ogg: true });
  if (!audio) throw new HttpError(409, "Falta la clave de ElevenLabs u OpenAI para la voz.");
  const url = await uploadMedia(audio.buffer, "nota-" + Date.now() + ".ogg", "audio/ogg");
  const r = await sendVoice(conv.zid, account, url);
  const { record } = await saveMessage(conv, {
    zid: r.messageId || "", dir: "out", text: stripTags(text).slice(0, 8000), via, status: "sent",
    attachments: [{ type: "audio", url: (r.attachments && r.attachments[0] && r.attachments[0].url) || url, mime: "audio/ogg", name: "", voice: true }],
  });
  return record;
}

/* ---------- traer lo que ya había ---------- */
const fromApi = (m) => ({
  zid: m.id, dir: m.direction === "incoming" ? "in" : "out", text: m.message || "", at: m.sentAt || m.createdAt,
  attachments: attachmentsOf(m.attachments), status: ["received", "sent", "delivered", "read", "failed"].includes(m.deliveryStatus) ? m.deliveryStatus : "",
  via: m.direction === "incoming" ? "contact" : m.sentVia === "api" ? "inbox" : ["whatsapp_business_app", "coexistence_history"].includes((m.metadata || {}).source) ? "phone" : "zernio",
});

async function loadHistory(conv, limit = 50) {
  const account = conv.account || ((await waAccount()) || {}).id;
  const r = await listMessages(conv.zid, account, { limit, sortOrder: "desc" });
  let n = 0;
  for (const m of (r.messages || []).reverse()) {
    const { isNew } = await saveMessage(conv, fromApi(m));
    if (isNew) n++;
  }
  return n;
}

let syncing = null;
function syncInbox({ deep = 25 } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    const sources = [[((await waAccount()) || {}).id, "whatsapp"], [((await igAccount()) || {}).id, "instagram"]].filter(([id]) => id);
    if (!sources.length) throw new HttpError(409, "Primero elegí la cuenta de WhatsApp o de Instagram en Conexión.");
    let convs = 0, msgs = 0;
    const touched = [];
    for (const [account, platform] of sources) {
      let cursor = null, pages = 0;
      do {
        const r = await listConversations(account, cursor, platform);
        for (const c of r.data || []) {
          const ig = platform === "instagram";
          const conv = await upsertConversation({ zid: c.id, platform, account: c.accountId || account, phone: ig ? "" : c.participantId, name: c.participantName, picture: c.participantPicture });
          const at = c.updatedTime ? new Date(c.updatedTime) : null;
          if (at && (!conv.last_at || new Date(String(conv.last_at).replace(" ", "T")) < at)) {
            await collection("wa_conversations").update(conv.id, { last_text: String(c.lastMessage || "").slice(0, 300), last_at: iso(at), unread: Math.min(c.unreadCount || 0, 999) });
            touched.push({ ...conv, last_at: iso(at) });
          }
          convs++;
        }
        cursor = r.pagination && r.pagination.hasMore ? r.pagination.nextCursor : null;
        pages++;
        await sleep(1100); // el plan gratis de Zernio deja 60 pedidos por minuto
      } while (cursor && pages < 10);
    }
    touched.sort((a, b) => new Date(b.last_at) - new Date(a.last_at));
    for (const conv of touched.slice(0, deep)) {
      msgs += await loadHistory(conv, 40).catch(() => 0);
      await sleep(1100);
    }
    await setSetting("wa_sync", { at: new Date().toISOString(), convs, msgs });
    return { convs, msgs };
  })().finally(() => { syncing = null; });
  return syncing;
}

async function transcript(convId, n = 30) {
  const r = await collection("wa_messages").getList(1, n, { filter: filter("conversation = {:c}", { c: convId }), sort: "-at" });
  return r.items.reverse();
}

module.exports = {
  hooks, waAccount, igAccount, notifyTeam, upsertConversation, saveMessage, handleEvent, sendMessage, sendVoiceMessage,
  loadHistory, fromApi, syncInbox, transcript, transcribeMessage, isAudio, said, DAY,
};
