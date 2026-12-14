// Datos fijos del módulo Mensajes.
require("../env");

// Dirección pública del sitio: Zernio y Telegram mandan los webhooks acá.
const PUBLIC_URL = (process.env.PUBLIC_URL || "https://" + (process.env.APP_DOMAIN || "campusinnovafit.tech")).replace(/\/+$/, "");
// Hora de México: horarios del agente, resumen de la mañana, recordatorios.
const TZ = process.env.MSG_TZ || "America/Mexico_City";
const TZ_LABEL = process.env.MSG_TZ_LABEL || "México (centro)";
// Idioma de las plantillas de WhatsApp en Meta.
const TPL_LANG = process.env.WA_TEMPLATE_LANG || "es_MX";

module.exports = { PUBLIC_URL, TZ, TZ_LABEL, TPL_LANG };
