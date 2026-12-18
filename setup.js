// Prepara todo de una vez (se puede volver a correr sin romper nada):
//  1. crea .env con contraseñas aleatorias si no existe
//  2. crea/actualiza el superusuario de PocketBase
//  3. crea/actualiza las colecciones y sus reglas de acceso
//  4. crea el usuario administrador del panel
//  5. carga el curso de Biomecánica (curso de regalo) con los archivos de la carpeta de origen
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFileSync } = require("child_process");

const ROOT = __dirname;
const ENV_FILE = path.join(ROOT, ".env");

/* ---------- 1. .env ---------- */
if (!fs.existsSync(ENV_FILE)) {
  const pass = () => crypto.randomBytes(12).toString("base64url");
  fs.writeFileSync(
    ENV_FILE,
    [
      "# Puerto del sitio web",
      "PORT=3100",
      "# PocketBase (solo accesible desde el servidor; el navegador entra por /pb)",
      "PB_URL=http://127.0.0.1:8090",
      "PB_SUPERUSER_EMAIL=superusuario@innovafit.local",
      "PB_SUPERUSER_PASSWORD=" + pass(),
      "# Usuario para entrar a /admin",
      "ADMIN_EMAIL=admin@innovafit.com",
      "ADMIN_PASSWORD=" + pass(),
      "# WhatsApp de ventas (código de país + número, sin +)",
      "WA_NUMBER=5213223208254",
      "# Carpeta con los videos/audios/PDF del curso de Biomecánica para la carga inicial",
      "SEED_MEDIA_DIR=..",
      "",
    ].join("\n")
  );
  console.log("✓ .env creado con contraseñas aleatorias");
}
// Canal privado de avisos del monitor (ntfy.sh). Se genera una vez y queda en .env.
if (!/^NTFY_TOPIC=/m.test(fs.readFileSync(ENV_FILE, "utf8"))) {
  fs.appendFileSync(ENV_FILE, "\n# Avisos del monitor: suscribite a este canal en la app ntfy\nNTFY_TOPIC=innovafit-" + crypto.randomBytes(9).toString("hex") + "\n");
  console.log("✓ canal de avisos del monitor agregado a .env (NTFY_TOPIC)");
}

const env = require("./lib/env");
const { pb, waitHealthy } = require("./lib/pb");

const ADMIN = '@request.auth.role = "admin"';
// Equipo InnovaFit: administradores y asesores (ventas y soporte).
const TEAM = '(@request.auth.role = "admin" || @request.auth.role = "agent")';
const GB2 = 2 * 1024 * 1024 * 1024;
const RECEIPT_MIMES = ["image/png", "image/jpeg", "image/webp", "application/pdf"];

const created = () => [
  { name: "created", type: "autodate", onCreate: true, onUpdate: false },
  { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
];

async function getCollection(name) {
  try {
    return await pb("/api/collections/" + name);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// Crea la colección o le agrega los campos que falten, sin tocar los existentes.
async function upsertCollection(def) {
  const current = await getCollection(def.name);
  if (!current) {
    const res = await pb("/api/collections", { method: "POST", body: def });
    console.log("✓ colección creada:", def.name);
    return res;
  }
  const names = new Set(current.fields.map((f) => f.name));
  // En los select existentes solo sumamos opciones nuevas (nunca quitamos las que hay).
  const merged = current.fields.map((f) => {
    const want = (def.fields || []).find((d) => d.name === f.name);
    if (!want || f.type !== "select" || !want.values) return f;
    return { ...f, values: [...new Set([...f.values, ...want.values])] };
  });
  const fields = [...merged, ...(def.fields || []).filter((f) => !names.has(f.name))];
  const { fields: _ignored, name, type, ...rest } = def;
  const res = await pb("/api/collections/" + current.id, { method: "PATCH", body: { ...rest, fields } });
  console.log("✓ colección actualizada:", def.name);
  return res;
}

async function setupCollections() {
  const courses = await upsertCollection({
    name: "courses",
    type: "base",
    fields: [
      { name: "title", type: "text", required: true, max: 160 },
      { name: "subtitle", type: "text", max: 240 },
      { name: "description", type: "editor" },
      { name: "cover", type: "file", maxSelect: 1, maxSize: 15 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"], thumbs: ["640x360"] },
      { name: "photo", type: "file", maxSelect: 1, maxSize: 8 * 1024 * 1024, mimeTypes: ["image/png", "image/webp"] },
      { name: "published", type: "bool" },
      { name: "isGift", type: "bool" },
      { name: "order", type: "number" },
      { name: "certEnabled", type: "bool" },
      { name: "certHours", type: "text", max: 60 },
      // Cualquiera puede inscribirse con solo registrarse (curso gratuito de campaña).
      { name: "openAccess", type: "bool" },
      ...created(),
    ],
    listRule: null,
    viewRule: null,
    createRule: ADMIN,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  // users es la colección de autenticación que trae PocketBase; le sumamos campos.
  const users = await getCollection("users");
  await upsertCollection({
    name: "users",
    type: "auth",
    fields: [
      { name: "role", type: "select", values: ["student", "admin", "agent"], maxSelect: 1 },
      { name: "phone", type: "text", max: 20 },
      { name: "country", type: "text", max: 6 },
      { name: "docId", type: "text", max: 40 },
      { name: "courses", type: "relation", collectionId: courses.id, maxSelect: 999, cascadeDelete: false },
      // true cuando el alumno ya vio el tutorial del campus (lo marca él mismo).
      { name: "onboarded", type: "bool" },
    ],
    // Los asesores ven a los alumnos (para atender inscripciones y tickets), pero no los editan.
    listRule: "id = @request.auth.id || " + TEAM,
    viewRule: "id = @request.auth.id || " + TEAM,
    createRule: ADMIN,
    // El alumno edita su perfil, pero nunca su rol ni sus cursos.
    updateRule: ADMIN + " || (id = @request.auth.id && @request.body.role:isset = false && @request.body.courses:isset = false && @request.body.verified:isset = false)",
    deleteRule: ADMIN,
    manageRule: ADMIN,
  });
  if (!users) throw new Error("No existe la colección users en PocketBase.");

  // Ahora que existe users.courses, las reglas de cursos pueden depender de ella.
  // Los cursos de acceso libre se ven sin sesión (catálogo de la pantalla de registro).
  await pb("/api/collections/" + courses.id, {
    method: "PATCH",
    body: {
      listRule: ADMIN + " || (published = true && (openAccess = true || @request.auth.courses.id ?= id))",
      viewRule: ADMIN + " || (published = true && (openAccess = true || @request.auth.courses.id ?= id))",
    },
  });

  const lessons = await upsertCollection({
    name: "lessons",
    type: "base",
    fields: [
      { name: "course", type: "relation", collectionId: courses.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "title", type: "text", required: true, max: 200 },
      { name: "section", type: "text", max: 120 },
      { name: "description", type: "text", max: 2000 },
      { name: "kind", type: "select", values: ["video", "audio", "pdf", "image", "embed", "text", "quiz", "exam"], maxSelect: 1, required: true },
      { name: "file", type: "file", maxSelect: 1, maxSize: GB2, mimeTypes: [] },
      { name: "url", type: "url" },
      { name: "content", type: "editor" },
      { name: "duration", type: "text", max: 20 },
      { name: "order", type: "number" },
      ...created(),
    ],
    listRule: ADMIN + " || (course.published = true && @request.auth.courses.id ?= course)",
    viewRule: ADMIN + " || (course.published = true && @request.auth.courses.id ?= course)",
    createRule: ADMIN,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  await upsertCollection({
    name: "progress",
    type: "base",
    fields: [
      { name: "user", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "lesson", type: "relation", collectionId: lessons.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "course", type: "relation", collectionId: courses.id, maxSelect: 1, cascadeDelete: true },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_progress_user_lesson ON progress (user, lesson)"],
    listRule: "user = @request.auth.id || " + ADMIN,
    viewRule: "user = @request.auth.id || " + ADMIN,
    createRule: '@request.auth.id != "" && @request.body.user = @request.auth.id',
    updateRule: null,
    deleteRule: "user = @request.auth.id",
  });

  await upsertCollection({
    name: "attempts",
    type: "base",
    fields: [
      { name: "name", type: "text", required: true, max: 120 },
      { name: "email", type: "email", required: true },
      { name: "country", type: "text", max: 6 },
      { name: "phone", type: "text", max: 20 },
      { name: "docId", type: "text", max: 40 },
      { name: "score", type: "number" },
      { name: "correct", type: "number" },
      { name: "total", type: "number" },
      { name: "passed", type: "bool" },
      { name: "sections", type: "json", maxSize: 20000 },
      { name: "answers", type: "json", maxSize: 20000 },
      { name: "code", type: "text", max: 20 },
      { name: "status", type: "select", values: ["nuevo", "contactado", "inscripto", "descartado"], maxSelect: 1 },
      { name: "notes", type: "text", max: 2000 },
      { name: "user", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
      ...created(),
    ],
    listRule: ADMIN,
    viewRule: ADMIN,
    createRule: null, // solo el servidor (superusuario) guarda intentos
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  // Certificaciones que se ofrecen (catálogo que ve el alumno y en el que se inscribe).
  const programs = await upsertCollection({
    name: "programs",
    type: "base",
    fields: [
      { name: "title", type: "text", required: true, max: 160 },
      { name: "kind", type: "select", values: ["certificacion", "especializacion", "paquete"], maxSelect: 1 },
      { name: "summary", type: "text", max: 600 },
      { name: "duration", type: "text", max: 60 },
      { name: "modality", type: "text", max: 60 },
      { name: "image", type: "file", maxSelect: 1, maxSize: 10 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp"], thumbs: ["640x360"] },
      { name: "priceLabel", type: "text", max: 40 },
      { name: "note", type: "text", max: 120 },
      // InnovaSale: precio regular, % propio (modo "por certificación") y cupos de la oferta.
      { name: "price", type: "number", min: 0 },
      { name: "salePercent", type: "number", min: 0, max: 90 },
      { name: "saleSlots", type: "number", min: 0 },
      // Cupos de la oferta ya tomados: cada inscripción con descuento suma uno (el admin lo puede reiniciar).
      { name: "slotsTaken", type: "number", min: 0 },
      // Precio anterior (tachado fuera de InnovaSale) y nota de financiación ("o $10,230 MXN a 6 meses").
      { name: "priceBefore", type: "number", min: 0 },
      { name: "priceNote", type: "text", max: 120 },
      // Ficha del programa (la certificación la emite ISSA; InnovaFit la comercializa).
      { name: "highlights", type: "text", max: 600 }, // una línea por chip: "10 módulos", "Incluye RCP/DEA"…
      { name: "objective", type: "text", max: 3000 },
      { name: "audience", type: "text", max: 2000 }, // una línea por perfil
      { name: "modules", type: "json", maxSize: 60000 }, // [{title, topics}] · topics: una línea por tema
      { name: "resources", type: "text", max: 3000 }, // una línea por recurso
      { name: "profile", type: "text", max: 2000 }, // perfil de egreso
      { name: "brochure", type: "file", maxSelect: 1, maxSize: 15 * 1024 * 1024, mimeTypes: ["application/pdf"] },
      // Foto recortada (PNG sin fondo) para la tarjeta de la landing.
      { name: "photo", type: "file", maxSelect: 1, maxSize: 8 * 1024 * 1024, mimeTypes: ["image/png", "image/webp"] },
      // Curso propio de la certificación: tiene su examen y, si se quiere, material de estudio.
      { name: "course", type: "relation", collectionId: courses.id, maxSelect: 1, cascadeDelete: false },
      { name: "published", type: "bool" },
      { name: "order", type: "number" },
      ...created(),
    ],
    listRule: 'published = true || ' + ADMIN,
    viewRule: 'published = true || ' + ADMIN,
    createRule: ADMIN,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  // Certificados emitidos. Solo el servidor los crea (folio correlativo y validación de requisitos).
  await upsertCollection({
    name: "certificates",
    type: "base",
    fields: [
      { name: "folio", type: "text", required: true, max: 20 },
      { name: "user", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
      { name: "course", type: "relation", collectionId: courses.id, maxSelect: 1, cascadeDelete: false },
      { name: "studentName", type: "text", required: true, max: 120 },
      { name: "title", type: "text", required: true, max: 200 },
      { name: "hours", type: "text", max: 60 },
      { name: "docId", type: "text", max: 40 },
      { name: "issueDate", type: "text", max: 10 },
      { name: "source", type: "select", values: ["curso", "manual"], maxSelect: 1 },
      { name: "score", type: "number" },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_cert_folio ON certificates (folio)"],
    listRule: "user = @request.auth.id || " + ADMIN,
    viewRule: "user = @request.auth.id || " + ADMIN,
    createRule: null,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  // Inscripción del alumno a cada curso y su estado de acreditación. Solo el servidor la crea.
  await upsertCollection({
    name: "enrollments",
    type: "base",
    fields: [
      { name: "user", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "course", type: "relation", collectionId: courses.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "status", type: "select", values: ["inscripto", "acreditado"], maxSelect: 1 },
      { name: "source", type: "select", values: ["registro", "evaluacion", "admin"], maxSelect: 1 },
      { name: "score", type: "number" },
      { name: "attempts", type: "number" },
      { name: "extraAttempts", type: "number" },
      { name: "accreditedAt", type: "date" },
      { name: "certificate", type: "text", max: 20 },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_enroll_user_course ON enrollments (user, course)"],
    listRule: "user = @request.auth.id || " + ADMIN,
    viewRule: "user = @request.auth.id || " + ADMIN,
    createRule: ADMIN,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  // Preguntas de la comprobación y del examen. Tienen las respuestas: solo admin y servidor.
  const assessments = await upsertCollection({
    name: "assessments",
    type: "base",
    fields: [
      { name: "course", type: "relation", collectionId: courses.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "lesson", type: "relation", collectionId: lessons.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "kind", type: "select", values: ["practica", "final"], maxSelect: 1, required: true },
      { name: "title", type: "text", max: 200 },
      { name: "passScore", type: "number" },
      { name: "maxAttempts", type: "number" },
      { name: "draft", type: "bool" },
      { name: "questions", type: "json", maxSize: 200000 },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_assess_lesson ON assessments (lesson)"],
    listRule: ADMIN,
    viewRule: ADMIN,
    createRule: ADMIN,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  await upsertCollection({
    name: "assessment_results",
    type: "base",
    fields: [
      { name: "user", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "course", type: "relation", collectionId: courses.id, maxSelect: 1, cascadeDelete: true },
      { name: "assessment", type: "relation", collectionId: assessments.id, maxSelect: 1, cascadeDelete: true },
      { name: "kind", type: "select", values: ["practica", "final"], maxSelect: 1 },
      { name: "attemptNo", type: "number" },
      { name: "score", type: "number" },
      { name: "correct", type: "number" },
      { name: "total", type: "number" },
      { name: "passed", type: "bool" },
      { name: "answers", type: "json", maxSize: 20000 },
      ...created(),
    ],
    listRule: "user = @request.auth.id || " + ADMIN,
    viewRule: "user = @request.auth.id || " + ADMIN,
    createRule: null,
    updateRule: null,
    deleteRule: ADMIN,
  });

  // Ajustes generales (un solo registro): campaña comercial y sello del certificado.
  await upsertCollection({
    name: "settings",
    type: "base",
    fields: [
      { name: "campaignOn", type: "bool" },
      { name: "campaignTitle", type: "text", max: 80 },
      { name: "campaignText", type: "text", max: 240 },
      { name: "campaignLogo", type: "file", maxSelect: 1, maxSize: 5 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] },
      // InnovaSale: descuentos por tiempo limitado (solo con la campaña activa).
      { name: "saleMode", type: "select", values: ["off", "general", "custom"], maxSelect: 1 },
      { name: "salePercent", type: "number", min: 0, max: 90 },
      { name: "saleSlots", type: "number", min: 0 },
      { name: "saleEnds", type: "date" },
      { name: "saleCurrency", type: "text", max: 6 },
      { name: "saleText", type: "text", max: 240 },
      { name: "sealLogo", type: "file", maxSelect: 1, maxSize: 5 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] },
      { name: "seedVersion", type: "number" },
      // Contenido editable de la landing (Admin → Web) y su imagen principal.
      { name: "landing", type: "json", maxSize: 200000 },
      { name: "heroImage", type: "file", maxSelect: 1, maxSize: 8 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp"], thumbs: ["1200x1200"] },
      // Capturas opcionales para cada pantalla del iPad de la landing (si faltan, se ve la pantalla de muestra).
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ name: "screen" + n, type: "file", maxSelect: 1, maxSize: 8 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp"] })),
      { name: "ctaImage", type: "file", maxSelect: 1, maxSize: 8 * 1024 * 1024, mimeTypes: ["image/png", "image/jpeg", "image/webp"] },
      ...created(),
    ],
    listRule: "",
    viewRule: "",
    createRule: null,
    updateRule: ADMIN,
    deleteRule: null,
  });

  // Inscripción a una certificación ISSA: el alumno deja sus datos, un asesor cierra la venta,
  // el alumno sube el comprobante y el equipo lo valida. Solo el servidor la crea (precio y cupos).
  await upsertCollection({
    name: "inscriptions",
    type: "base",
    fields: [
      { name: "user", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: false, required: true },
      { name: "program", type: "relation", collectionId: programs.id, maxSelect: 1, cascadeDelete: false },
      { name: "programTitle", type: "text", max: 160 },
      { name: "code", type: "text", max: 20 },
      { name: "status", type: "select", values: ["nuevo", "contactado", "por_validar", "pagado", "acceso", "rechazado", "cancelado"], maxSelect: 1 },
      // Datos del formulario
      { name: "name", type: "text", max: 120 },
      { name: "email", type: "email" },
      { name: "country", type: "text", max: 6 },
      { name: "phone", type: "text", max: 20 },
      { name: "docId", type: "text", max: 40 },
      { name: "city", type: "text", max: 80 },
      { name: "experience", type: "text", max: 80 },
      { name: "payPlan", type: "text", max: 80 },
      { name: "contactTime", type: "text", max: 40 },
      { name: "message", type: "text", max: 1000 },
      // Precio al momento de inscribirse
      { name: "listPrice", type: "number", min: 0 },
      { name: "discount", type: "number", min: 0, max: 90 },
      { name: "price", type: "number", min: 0 },
      { name: "currency", type: "text", max: 6 },
      { name: "saleApplied", type: "bool" },
      { name: "usedSlot", type: "bool" },
      // Comprobante (archivo protegido: solo lo ven el alumno y el equipo)
      { name: "receipt", type: "file", maxSelect: 1, maxSize: 10 * 1024 * 1024, mimeTypes: RECEIPT_MIMES, protected: true },
      { name: "accessEmail", type: "email" },
      { name: "declaredAmount", type: "number", min: 0 },
      { name: "payRef", type: "text", max: 200 },
      { name: "receiptAt", type: "date" },
      // Gestión del equipo
      { name: "agent", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
      { name: "paidAmount", type: "number", min: 0 },
      { name: "reviewedBy", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
      { name: "reviewedAt", type: "date" },
      { name: "rejectReason", type: "text", max: 400 },
      { name: "accessSentAt", type: "date" },
      { name: "notes", type: "text", max: 3000 },
      ...created(),
    ],
    indexes: ["CREATE INDEX idx_insc_user ON inscriptions (user)", "CREATE INDEX idx_insc_status ON inscriptions (status)"],
    listRule: "user = @request.auth.id || " + TEAM,
    viewRule: "user = @request.auth.id || " + TEAM,
    createRule: null,
    updateRule: TEAM,
    deleteRule: ADMIN,
  });

  // Soporte: cada consulta del alumno es un ticket con su conversación.
  const tickets = await upsertCollection({
    name: "tickets",
    type: "base",
    fields: [
      { name: "user", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "subject", type: "text", required: true, max: 160 },
      { name: "category", type: "text", max: 60 },
      { name: "status", type: "select", values: ["abierto", "respondido", "cerrado"], maxSelect: 1 },
      { name: "unreadUser", type: "bool" }, // respuesta del equipo que el alumno no vio
      { name: "unreadTeam", type: "bool" }, // mensaje del alumno sin atender
      { name: "lastAt", type: "date" },
      { name: "assignee", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
      ...created(),
    ],
    listRule: "user = @request.auth.id || " + TEAM,
    viewRule: "user = @request.auth.id || " + TEAM,
    createRule: '@request.auth.id != "" && @request.body.user = @request.auth.id',
    // El alumno puede cerrar o reabrir su ticket, pero no cambiarle el dueño ni asignarlo.
    updateRule: TEAM + " || (user = @request.auth.id && @request.body.user:isset = false && @request.body.assignee:isset = false)",
    deleteRule: ADMIN,
  });

  await upsertCollection({
    name: "ticket_messages",
    type: "base",
    fields: [
      { name: "ticket", type: "relation", collectionId: tickets.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "author", type: "relation", collectionId: users.id, maxSelect: 1, cascadeDelete: false },
      { name: "authorName", type: "text", max: 120 },
      { name: "fromTeam", type: "bool" },
      { name: "body", type: "text", max: 5000 },
      { name: "file", type: "file", maxSelect: 1, maxSize: 10 * 1024 * 1024, mimeTypes: RECEIPT_MIMES, protected: true },
      ...created(),
    ],
    listRule: "ticket.user = @request.auth.id || " + TEAM,
    viewRule: "ticket.user = @request.auth.id || " + TEAM,
    // Cada uno escribe con su propio usuario; solo el equipo puede firmar como equipo.
    createRule: "@request.body.author = @request.auth.id && (" + TEAM + " || (@request.body.ticket.user = @request.auth.id && @request.body.fromTeam != true))",
    updateRule: null,
    deleteRule: ADMIN,
  });

  // Promociones de campaña (Black Friday…): fechas, programas incluidos y % POR programa.
  // La landing /black-friday las lee a través del servidor (nunca directo), así que el público no las lista.
  const promotions = await upsertCollection({
    name: "promotions",
    type: "base",
    fields: [
      { name: "name", type: "text", required: true, max: 120 },
      { name: "bannerTitle", type: "text", max: 120 }, // "BLACK FRIDAY 2026"
      // Dirección de su landing: /promo/<slug>
      { name: "slug", type: "text", max: 60, pattern: "^[a-z0-9-]*$" },
      { name: "startsAt", type: "date" },
      { name: "endsAt", type: "date" },
      { name: "status", type: "select", values: ["programada", "activa", "finalizada"], maxSelect: 1, required: true },
      // La que se muestra en /black-friday cuando hay más de una vigente.
      { name: "landing", type: "bool" },
      { name: "programs", type: "relation", collectionId: programs.id, maxSelect: 20, cascadeDelete: false },
      // [{program, pct, finalPrice, priceBefore, accreditation}] en el orden de la landing.
      { name: "items", type: "json", maxSize: 40000 },
      { name: "currency", type: "text", max: 6 },
      { name: "conditions", type: "text", max: 4000 },
      { name: "checkoutUrl", type: "url" },
      // Bloque de la oferta: el paquete completo (p. ej. "Certificación Internacional 5×1") con su precio.
      { name: "packName", type: "text", max: 120 },
      { name: "packPriceBefore", type: "number", min: 0 },
      { name: "packPrice", type: "number", min: 0 },
      // Video demo: una lección real del campus (Módulo 1 de Biomecánica) o un link de YouTube/Vimeo.
      { name: "demoLesson", type: "relation", collectionId: lessons.id, maxSelect: 1, cascadeDelete: false },
      { name: "demoVideoUrl", type: "url" },
      // [{title, period, schedule, zoomUrl, text, visible}]
      { name: "mentorships", type: "json", maxSize: 20000 },
      // [{q, a}] — respuestas oficiales aprobadas por InnovaFit
      { name: "faq", type: "json", maxSize: 40000 },
      { name: "institutional", type: "text", max: 2000 },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_promo_slug ON promotions (slug) WHERE slug != ''"],
    listRule: TEAM,
    viewRule: TEAM,
    createRule: ADMIN,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  // Inscripciones (leads) que deja la landing de la promoción. Solo el servidor las crea.
  // El estado "pagado" lo pone únicamente el servidor (webhook de pago o confirmación del equipo
  // por /api/admin/promo-leads/:id/paid), porque ahí se dispara el evento Purchase de Meta.
  const promoLeads = await upsertCollection({
    name: "promo_leads",
    type: "base",
    fields: [
      { name: "name", type: "text", required: true, max: 120 },
      { name: "email", type: "email" }, // opcional: los leads creados desde WhatsApp pueden no tener correo
      { name: "country", type: "text", max: 6 }, // código de país del WhatsApp
      { name: "phone", type: "text", max: 20 },
      { name: "countryName", type: "text", max: 60 },
      { name: "city", type: "text", max: 80 },
      { name: "program", type: "relation", collectionId: programs.id, maxSelect: 1, cascadeDelete: false },
      { name: "programTitle", type: "text", max: 160 },
      { name: "isTrainer", type: "select", values: ["si", "no"], maxSelect: 1 },
      { name: "infoNeeded", type: "text", max: 1500 },
      { name: "promotion", type: "relation", collectionId: promotions.id, maxSelect: 1, cascadeDelete: false },
      { name: "source", type: "select", values: ["formulario", "checkout", "whatsapp", "instagram"], maxSelect: 1 },
      { name: "status", type: "select", values: ["nuevo", "contactado", "en_checkout", "pagado", "descartado"], maxSelect: 1 },
      { name: "utm_source", type: "text", max: 200 },
      { name: "utm_medium", type: "text", max: 200 },
      { name: "utm_campaign", type: "text", max: 200 },
      { name: "utm_content", type: "text", max: 200 },
      { name: "utm_term", type: "text", max: 200 },
      { name: "landingUrl", type: "text", max: 1000 },
      { name: "referrer", type: "text", max: 1000 },
      { name: "consent", type: "bool" },
      { name: "consentAt", type: "date" },
      // Medición: event_id compartido Pixel/CAPI y cookies de Meta para emparejar la conversión.
      { name: "eventId", type: "text", max: 60 },
      { name: "fbp", type: "text", max: 200 },
      { name: "fbc", type: "text", max: 300 },
      { name: "crmStatus", type: "select", values: ["pendiente", "enviado", "error", "omitido"], maxSelect: 1 },
      { name: "crmId", type: "text", max: 60 },
      { name: "crmError", type: "text", max: 400 },
      { name: "checkoutAt", type: "date" },
      { name: "paidAt", type: "date" },
      { name: "paidAmount", type: "number", min: 0 },
      { name: "currency", type: "text", max: 6 },
      { name: "payRef", type: "text", max: 200 },
      { name: "paidVia", type: "select", values: ["webhook", "equipo"], maxSelect: 1 },
      { name: "purchaseSentAt", type: "date" }, // CAPI Purchase enviado
      { name: "purchasePixelAt", type: "date" }, // Pixel Purchase disparado en la página de gracias
      { name: "notes", type: "text", max: 3000 },
      ...created(),
    ],
    indexes: [
      "CREATE INDEX idx_pl_status ON promo_leads (status)",
      "CREATE INDEX idx_pl_promo ON promo_leads (promotion)",
      "CREATE INDEX idx_pl_program ON promo_leads (program)",
      "CREATE INDEX idx_pl_email ON promo_leads (email)",
    ],
    listRule: TEAM,
    viewRule: TEAM,
    createRule: null,
    updateRule: TEAM + ' && (@request.body.status:isset = false || @request.body.status != "pagado") && @request.body.paidAt:isset = false && @request.body.purchaseSentAt:isset = false',
    deleteRule: ADMIN,
  });

  // Manual interno del campus: solo lo ve el equipo; lo edita el admin.
  await upsertCollection({
    name: "manuals",
    type: "base",
    fields: [
      { name: "title", type: "text", required: true, max: 160 },
      { name: "section", type: "text", max: 80 },
      { name: "summary", type: "text", max: 400 },
      { name: "body", type: "editor" },
      { name: "order", type: "number" },
      ...created(),
    ],
    listRule: TEAM,
    viewRule: TEAM,
    createRule: ADMIN,
    updateRule: ADMIN,
    deleteRule: ADMIN,
  });

  await setupMessaging(users.id, promoLeads.id);
}

// Módulo Mensajes (WhatsApp e Instagram por Zernio, agente IA, flujos, avisos y el clon).
// Ajustes y claves no tienen reglas: solo el servidor los lee. La bandeja la ve el equipo
// (en tiempo real); todo lo demás lo maneja el servidor.
async function setupMessaging(usersId, leadsId) {
  const none = { listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null };
  await upsertCollection({
    name: "msg_settings", type: "base", ...none,
    fields: [{ name: "key", type: "text", required: true, max: 80 }, { name: "value", type: "json", maxSize: 2000000 }, ...created()],
    indexes: ["CREATE UNIQUE INDEX idx_msg_settings_key ON msg_settings (key)"],
  });
  await upsertCollection({
    name: "msg_secrets", type: "base", ...none,
    fields: [
      { name: "provider", type: "text", required: true, max: 40 },
      { name: "secret", type: "text", max: 2000 },
      { name: "label", type: "text", max: 2000 },
      { name: "last4", type: "text", max: 8 },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_msg_secrets_provider ON msg_secrets (provider)"],
  });
  const convs = await upsertCollection({
    name: "wa_conversations", type: "base",
    fields: [
      { name: "zid", type: "text", required: true, max: 120 },
      { name: "account", type: "text", max: 120 },
      { name: "platform", type: "select", values: ["whatsapp", "instagram"], maxSelect: 1 },
      { name: "phone", type: "text", max: 30 },
      { name: "username", type: "text", max: 80 },
      { name: "name", type: "text", max: 160 },
      { name: "picture", type: "text", max: 1000 },
      { name: "status", type: "select", values: ["open", "done"], maxSelect: 1 },
      { name: "unread", type: "number" },
      { name: "last_text", type: "text", max: 300 },
      { name: "last_at", type: "date" },
      { name: "last_dir", type: "select", values: ["in", "out"], maxSelect: 1 },
      { name: "window_until", type: "date" },
      { name: "ai_mode", type: "select", values: ["auto", "on", "off"], maxSelect: 1 },
      { name: "handoff", type: "bool" },
      { name: "handoff_reason", type: "text", max: 400 },
      { name: "assignee", type: "relation", collectionId: usersId, maxSelect: 1, cascadeDelete: false },
      { name: "student", type: "relation", collectionId: usersId, maxSelect: 1, cascadeDelete: false },
      { name: "lead", type: "relation", collectionId: leadsId, maxSelect: 1, cascadeDelete: false },
      { name: "tags", type: "json", maxSize: 20000 },
      { name: "interest", type: "text", max: 200 },
      { name: "notes", type: "text", max: 3000 },
      { name: "flow_state", type: "json", maxSize: 20000 },
      // Ficha que llena el agente (y el equipo) mientras conversa, resumen y seguimiento
      { name: "contact", type: "json", maxSize: 20000 },
      { name: "level", type: "select", values: ["frio", "tibio", "caliente"], maxSelect: 1 },
      { name: "summary", type: "text", max: 3000 },
      { name: "summary_at", type: "date" },
      { name: "suggestions", type: "json", maxSize: 20000 },
      { name: "next_followup", type: "date" },
      { name: "followup_note", type: "text", max: 400 },
      { name: "followup_notified", type: "bool" },
      { name: "proofs_sent", type: "json", maxSize: 5000 }, // testimonios ya enviados en esta charla
      { name: "nudged_for", type: "date" }, // window_until del silencio al que ya se le hizo seguimiento automático
      { name: "nudged_at", type: "date" },
      { name: "ai_note", type: "text", max: 400 }, // por qué la IA respondió o no la última vez
      { name: "ai_note_at", type: "date" },
      // En qué etapa del recorrido va la charla: bienvenida enviada, audios del programa y PDF
      { name: "journey", type: "json", maxSize: 5000 },
      ...created(),
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_wac_zid ON wa_conversations (zid)",
      "CREATE INDEX idx_wac_last ON wa_conversations (last_at)",
      "CREATE INDEX idx_wac_phone ON wa_conversations (phone)",
    ],
    listRule: TEAM, viewRule: TEAM, createRule: null, updateRule: null, deleteRule: null,
  });
  await upsertCollection({
    name: "wa_messages", type: "base",
    fields: [
      { name: "conversation", type: "relation", collectionId: convs.id, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "zid", type: "text", max: 160 },
      { name: "dir", type: "select", values: ["in", "out"], maxSelect: 1 },
      // contact: el contacto · inbox: alguien del equipo desde el panel · agent: la IA · flow: un flujo
      // reach: un aviso automático o una difusión · phone: desde el celular · zernio: otra vía de Zernio
      { name: "via", type: "select", values: ["contact", "inbox", "agent", "flow", "reach", "phone", "zernio", "clone"], maxSelect: 1 },
      { name: "author", type: "relation", collectionId: usersId, maxSelect: 1, cascadeDelete: false },
      { name: "text", type: "text", max: 8000 },
      { name: "attachments", type: "json", maxSize: 20000 },
      { name: "status", type: "select", values: ["received", "sending", "sent", "delivered", "read", "failed"], maxSelect: 1 },
      { name: "error", type: "text", max: 500 },
      { name: "transcript", type: "text", max: 8000 },
      { name: "transcript_engine", type: "text", max: 40 },
      { name: "transcript_error", type: "text", max: 500 },
      { name: "at", type: "date" },
      ...created(),
    ],
    indexes: [
      "CREATE INDEX idx_wam_conv ON wa_messages (conversation, at)",
      "CREATE INDEX idx_wam_zid ON wa_messages (zid)",
    ],
    listRule: TEAM, viewRule: TEAM, createRule: null, updateRule: null, deleteRule: null,
  });
  await upsertCollection({
    name: "wa_flows", type: "base", ...none,
    fields: [
      { name: "name", type: "text", required: true, max: 120 },
      { name: "description", type: "text", max: 400 },
      { name: "enabled", type: "bool" },
      { name: "trigger", type: "json", maxSize: 20000 },
      { name: "steps", type: "json", maxSize: 200000 },
      { name: "runs", type: "number" },
      { name: "last_run", type: "date" },
      ...created(),
    ],
  });
  await upsertCollection({
    name: "wa_jobs", type: "base", ...none,
    fields: [
      { name: "kind", type: "select", values: ["agent", "flow"], maxSelect: 1 },
      { name: "conversation", type: "relation", collectionId: convs.id, maxSelect: 1, cascadeDelete: true },
      { name: "message", type: "text", max: 30 },
      { name: "flow", type: "text", max: 30 },
      { name: "step", type: "number" },
      { name: "log", type: "json", maxSize: 200000 },
      { name: "run_at", type: "date" },
      { name: "status", type: "select", values: ["pending", "running", "done", "skipped", "failed"], maxSelect: 1 },
      { name: "error", type: "text", max: 500 },
      ...created(),
    ],
    indexes: ["CREATE INDEX idx_waj_due ON wa_jobs (status, run_at)"],
  });
  await upsertCollection({
    name: "ai_memory", type: "base", ...none,
    fields: [{ name: "key", type: "text", required: true, max: 120 }, { name: "summary", type: "text", max: 8000 }, { name: "turns", type: "number" }, ...created()],
    indexes: ["CREATE UNIQUE INDEX idx_ai_memory_key ON ai_memory (key)"],
  });
  await upsertCollection({
    name: "team_notifications", type: "base",
    fields: [
      { name: "user", type: "relation", collectionId: usersId, maxSelect: 1, cascadeDelete: true },
      { name: "title", type: "text", max: 200 },
      { name: "body", type: "text", max: 1000 },
      { name: "url", type: "text", max: 300 },
      { name: "read", type: "bool" },
      ...created(),
    ],
    indexes: ["CREATE INDEX idx_tn_user ON team_notifications (user, created)"],
    listRule: "user = @request.auth.id", viewRule: "user = @request.auth.id", createRule: null,
    updateRule: "user = @request.auth.id", deleteRule: "user = @request.auth.id",
  });
  await upsertCollection({
    name: "reach_log", type: "base", ...none,
    fields: [
      { name: "key", type: "text", required: true, max: 160 },
      { name: "kind", type: "text", max: 40 },
      { name: "phone", type: "text", max: 30 },
      { name: "name", type: "text", max: 160 },
      { name: "ok", type: "bool" },
      { name: "detail", type: "text", max: 500 },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_reach_key ON reach_log (key)"],
  });
  await upsertCollection({
    name: "msg_trash", type: "base", ...none,
    fields: [
      { name: "col", type: "text", max: 60 },
      { name: "rid", type: "text", max: 30 },
      { name: "label", type: "text", max: 300 },
      { name: "data", type: "json", maxSize: 2000000 },
      { name: "restored", type: "bool" },
      ...created(),
    ],
  });
  await upsertCollection({
    name: "clone_log", type: "base", ...none,
    fields: [
      { name: "channel", type: "select", values: ["telegram", "whatsapp", "panel"], maxSelect: 1 },
      { name: "dir", type: "select", values: ["in", "out"], maxSelect: 1 },
      { name: "text", type: "text", max: 8000 },
      { name: "meta", type: "json", maxSize: 50000 },
      ...created(),
    ],
    indexes: ["CREATE INDEX idx_clone_log_created ON clone_log (created)"],
  });
  // Entrenamiento del clon: lecciones que arma la IA a partir de los audios (o textos) del admin.
  await upsertCollection({
    name: "clone_knowledge", type: "base", ...none,
    fields: [
      { name: "title", type: "text", max: 160 },
      { name: "content", type: "text", max: 12000 },
      { name: "transcript", type: "text", max: 20000 },
      { name: "source", type: "select", values: ["audio", "texto"], maxSelect: 1 },
      { name: "engine", type: "text", max: 40 },
      { name: "share_agent", type: "bool" },
      { name: "active", type: "bool" },
      { name: "replaced_by", type: "text", max: 30 },
      { name: "scope", type: "text", max: 10 }, // "" o "clone": del clon · "agent": enseñada en la pestaña Agente IA
      ...created(),
    ],
  });
  // Cerebro del clon: documentos (PDF, Word, texto) con su texto extraído y editable.
  await upsertCollection({
    name: "clone_docs", type: "base", ...none,
    fields: [
      { name: "name", type: "text", max: 160 },
      { name: "kind", type: "select", values: ["pdf", "docx", "txt"], maxSelect: 1 },
      { name: "text", type: "text", max: 1500000 },
      { name: "chars", type: "number" },
      { name: "active", type: "bool" },
      { name: "share_agent", type: "bool" },
      ...created(),
    ],
  });
  // Dispositivos con notificaciones push activadas (uno por navegador/app instalada)
  await upsertCollection({
    name: "push_subs", type: "base", ...none,
    fields: [
      { name: "user", type: "relation", collectionId: usersId, maxSelect: 1, cascadeDelete: true, required: true },
      { name: "endpoint", type: "text", required: true, max: 1000 },
      { name: "keys", type: "json", maxSize: 2000 },
      { name: "device", type: "text", max: 120 },
      { name: "prefs", type: "json", maxSize: 2000 },
      { name: "fails", type: "number" },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_push_endpoint ON push_subs (endpoint)", "CREATE INDEX idx_push_user ON push_subs (user)"],
  });
  // Testimonios de egresados que el agente manda cuando encajan con el contacto.
  // Los archivos se sirven por URL (WhatsApp los descarga desde /pb/api/files/...).
  await upsertCollection({
    name: "wa_proofs", type: "base",
    listRule: TEAM, viewRule: TEAM, createRule: ADMIN, updateRule: ADMIN, deleteRule: ADMIN,
    fields: [
      { name: "person", type: "text", required: true, max: 120 },
      { name: "city", type: "text", max: 80 },
      { name: "profile", type: "text", max: 400 }, // a quién le sirve: "no entrenaba", "mamá con poco tiempo"…
      { name: "quote", type: "text", max: 1200 }, // lo que dijo (o el testimonio escrito)
      { name: "kind", type: "select", values: ["audio", "video", "image", "texto"], maxSelect: 1 },
      { name: "file", type: "file", maxSelect: 1, maxSize: 16 * 1024 * 1024, mimeTypes: ["audio/mpeg", "audio/ogg", "audio/mp4", "audio/aac", "audio/x-m4a", "video/mp4", "video/3gpp", "image/jpeg", "image/png", "image/webp"] },
      { name: "active", type: "bool" },
      { name: "sends", type: "number" },
      ...created(),
    ],
  });
  // Material que manda el agente: el PDF oficial del programa y los audios ya generados de la
  // explicación (se guardan para no volver a generarlos en cada charla). WhatsApp los baja por URL.
  await upsertCollection({
    name: "wa_assets", type: "base",
    listRule: TEAM, viewRule: TEAM, createRule: null, updateRule: null, deleteRule: null,
    fields: [
      { name: "key", type: "text", required: true, max: 60 },
      { name: "name", type: "text", max: 200 },
      { name: "file", type: "file", maxSelect: 1, maxSize: 30 * 1024 * 1024, mimeTypes: ["application/pdf", "audio/ogg", "audio/mpeg", "audio/opus", "application/ogg"] },
      { name: "hash", type: "text", max: 80 },
      { name: "meta", type: "json", maxSize: 5000 },
      ...created(),
    ],
    indexes: ["CREATE UNIQUE INDEX idx_wa_assets_key ON wa_assets (key)"],
  });
  // Tareas de seguimiento de cada conversación (sugeridas por la IA o creadas por el equipo)
  await upsertCollection({
    name: "wa_tasks", type: "base", ...none,
    fields: [
      { name: "conversation", type: "relation", collectionId: convs.id, maxSelect: 1, cascadeDelete: true },
      { name: "lead", type: "relation", collectionId: leadsId, maxSelect: 1, cascadeDelete: false },
      { name: "title", type: "text", required: true, max: 300 },
      { name: "due", type: "date" },
      { name: "done", type: "bool" },
      { name: "done_at", type: "date" },
      { name: "assignee", type: "relation", collectionId: usersId, maxSelect: 1, cascadeDelete: false },
      { name: "author", type: "text", max: 120 },
      { name: "source", type: "select", values: ["ia", "equipo"], maxSelect: 1 },
      { name: "notified", type: "bool" },
      ...created(),
    ],
    indexes: ["CREATE INDEX idx_wat_conv ON wa_tasks (conversation)", "CREATE INDEX idx_wat_due ON wa_tasks (due)"],
  });
}

async function getSettings() {
  const r = await pb("/api/collections/settings/records?perPage=1");
  if (r.items[0]) return r.items[0];
  return pb("/api/collections/settings/records", {
    method: "POST",
    body: { campaignOn: true, campaignTitle: "Black Friday InnovaFit", campaignText: "Cursos gratis con certificado y precios especiales en certificaciones durante noviembre.", seedVersion: 0 },
  });
}

const COVERS_DIR = path.join(ROOT, "seed", "covers");
const slug = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function setImage(collection, rec, field) {
  const p = path.join(COVERS_DIR, slug(rec.title) + ".webp");
  if (!fs.existsSync(p)) return false;
  const f = new FormData();
  f.set(field, await fs.openAsBlob(p, { type: "image/webp" }), slug(rec.title) + ".webp");
  await pb("/api/collections/" + collection + "/records/" + rec.id, { method: "PATCH", form: f });
  return true;
}

// Cambios de datos que se aplican una sola vez por servidor (seedVersion en settings).
async function migrate() {
  const settings = await getSettings();
  const v = settings.seedVersion || 0;

  if (v < 1) {
    const gift = (await pb("/api/collections/courses/records?perPage=1&filter=" + encodeURIComponent('title = "Fundamentos de Biomecánica"'))).items[0];
    if (gift) {
      await pb("/api/collections/courses/records/" + gift.id, { method: "PATCH", body: { openAccess: true, certEnabled: true } });
      const lessons = (await pb("/api/collections/lessons/records?perPage=200&sort=order&filter=" + encodeURIComponent('course = "' + gift.id + '"'))).items;
      const check = lessons.find((l) => l.title === "Comprobación de conocimientos");
      if (check) {
        await pb("/api/collections/lessons/records/" + check.id, {
          method: "PATCH",
          body: { kind: "quiz", description: "Respondé las tres preguntas del estudio de caso y comprobá al instante si las analizaste bien." },
        });
      }
      if (!lessons.some((l) => l.kind === "exam")) {
        await pb("/api/collections/lessons/records", {
          method: "POST",
          body: {
            course: gift.id,
            title: "Examen de acreditación del curso",
            section: "Acreditación",
            kind: "exam",
            order: Math.max(0, ...lessons.map((l) => l.order || 0)) + 1,
            description: "20 preguntas sobre todo el curso. Aprobás con 80% o más y tu certificado se emite al instante. Tenés 3 oportunidades.",
          },
        });
      }
    }
    // Todos los que ya tenían cursos quedan inscriptos.
    const users = await pb("/api/collections/users/records?perPage=500&filter=" + encodeURIComponent('role != "admin"'));
    for (const u of users.items) {
      for (const c of u.courses || []) {
        try {
          await pb("/api/collections/enrollments/records", { method: "POST", body: { user: u.id, course: c, status: "inscripto", source: "evaluacion", attempts: 0, extraAttempts: 0 } });
        } catch (e) {
          if (e.status !== 400) throw e;
        }
      }
    }
    console.log("✓ migración 1: acceso con registro, comprobación interactiva y examen de acreditación");
  }

  if (v < 2) {
    let n = 0;
    for (const c of (await pb("/api/collections/courses/records?perPage=200")).items) if (await setImage("courses", c, "cover")) n++;
    for (const p of (await pb("/api/collections/programs/records?perPage=200")).items) if (!p.image && (await setImage("programs", p, "image"))) n++;
    console.log("✓ migración 2: " + n + " portadas cargadas");
  }

  if (v < 3) {
    // Notas de la landing que antes estaban fijas en el HTML.
    const notes = { "Certificación Personal Trainer (CPT)": "Doble aval: nacional e internacional", "Paquete Entrenador Élite": "Precios especiales de Black Friday en noviembre" };
    for (const p of (await pb("/api/collections/programs/records?perPage=200")).items) {
      if (notes[p.title] && !p.note) await pb("/api/collections/programs/records/" + p.id, { method: "PATCH", body: { note: notes[p.title] } });
    }
    console.log("✓ migración 3: notas del catálogo");
  }

  if (v < 4) {
    // Fichas de las certificaciones ISSA tal como las publica innovafit.mx (solo completa campos vacíos).
    const SEED = require("./seed/programs-issa");
    const used = new Set();
    let n = 0;
    for (const p of (await pb("/api/collections/programs/records?perPage=200&sort=order")).items) {
      const d = SEED.find((x, i) => !used.has(i) && x.match.test(p.title));
      if (!d) continue;
      used.add(SEED.indexOf(d));
      const empty = (k) => p[k] === undefined || p[k] === null || p[k] === "" || p[k] === 0 || (Array.isArray(p[k]) && !p[k].length);
      const patch = {};
      for (const k of ["price", "priceBefore", "priceNote", "highlights", "objective", "audience", "modules", "resources", "profile", "kind"]) {
        if (d[k] !== undefined && d[k] !== "" && empty(k)) patch[k] = d[k];
      }
      // El resumen de fábrica era genérico: lo reemplaza el de innovafit.mx solo si nadie lo cambió.
      const factory = SEED_PROGRAMS.find(([t]) => t === p.title);
      if (d.summary && (empty("summary") || (factory && factory[2] === p.summary))) patch.summary = d.summary;
      if (Object.keys(patch).length) await pb("/api/collections/programs/records/" + p.id, { method: "PATCH", body: patch });
      const pdf = d.brochure && path.join(ROOT, "seed", "brochures", d.brochure);
      if (pdf && !p.brochure && fs.existsSync(pdf)) {
        const f = new FormData();
        f.set("brochure", await fs.openAsBlob(pdf, { type: "application/pdf" }), "Temario-" + slug(p.title) + ".pdf");
        await pb("/api/collections/programs/records/" + p.id, { method: "PATCH", form: f });
      }
      n++;
    }
    // Los precios de innovafit.mx están en dólares.
    if (!settings.saleCurrency) await pb("/api/collections/settings/records/" + settings.id, { method: "PATCH", body: { saleCurrency: "USD" } });
    console.log("✓ migración 4: " + n + " fichas de certificación con temario, precio y PDF");
  }

  if (v < 5) {
    await seedPromotion();
    console.log("✓ migración 5: promoción Black Friday 2026 en borrador (Admin → Promociones)");
  }

  if (v < 6) {
    // Cada promoción tiene su landing propia en /promo/<slug>.
    for (const p of (await pb("/api/collections/promotions/records?perPage=200&sort=created")).items) {
      if (p.slug) continue;
      const base = slug(p.name) || p.id;
      let s = base;
      for (let i = 2; (await pb("/api/collections/promotions/records?perPage=1&filter=" + encodeURIComponent('slug = "' + s + '"'))).totalItems; i++) s = base + "-" + i;
      await pb("/api/collections/promotions/records/" + p.id, { method: "PATCH", body: { slug: s } });
    }
    console.log("✓ migración 6: dirección propia para cada promoción (/promo/…)");
  }

  if (v < 7) {
    // Certificación Internacional 5×1: temarios oficiales (PDF de InnovaFit), portadas y PDF descargables.
    // Speed, Agility & Strength reemplaza a Glúteo en la promoción Black Friday 2026.
    const SEED = require("./seed/programs-5x1");
    const lines = (a) => (Array.isArray(a) ? a.join("\n") : a);
    const all = (await pb("/api/collections/programs/records?perPage=200&sort=order")).items;
    const ids = [];
    for (const d of SEED) {
      let p = all.find((x) => d.match.test(x.title));
      if (!p) p = await pb("/api/collections/programs/records", { method: "POST", body: { title: d.title, kind: d.kind, published: false, order: d.order } });
      const body = {};
      if (!d.keepTitle && d.title) body.title = d.title;
      if (d.kind) body.kind = d.kind;
      for (const k of ["summary", "objective", "profile"]) if (d[k]) body[k] = d[k];
      for (const k of ["highlights", "audience", "resources"]) if (d[k]) body[k] = lines(d[k]);
      if (d.modules) body.modules = d.modules.map((m) => ({ title: m.title, topics: lines(m.topics) }));
      await pb("/api/collections/programs/records/" + p.id, { method: "PATCH", body });
      const f = new FormData();
      let files = 0;
      const cover = d.cover && path.join(ROOT, "seed", "covers", d.cover);
      if (cover && !d.keepImage && fs.existsSync(cover)) {
        f.set("image", await fs.openAsBlob(cover, { type: "image/jpeg" }), d.cover);
        files++;
      }
      const pdf = d.brochure && path.join(ROOT, "seed", "brochures", d.brochure);
      if (pdf && fs.existsSync(pdf)) {
        f.set("brochure", await fs.openAsBlob(pdf, { type: "application/pdf" }), "Temario-" + slug(body.title || p.title) + ".pdf");
        files++;
      }
      if (files) await pb("/api/collections/programs/records/" + p.id, { method: "PATCH", form: f });
      ids.push(p.id);
    }
    const promo = (await pb("/api/collections/promotions/records?perPage=1&filter=" + encodeURIComponent('slug = "buen-fin-2026" || slug = "black-friday-2026"'))).items[0];
    if (promo) {
      const prev = Array.isArray(promo.items) ? promo.items : [];
      const items = ids.map((id) => prev.find((it) => it.program === id) || { program: id, pct: 0, finalPrice: 0, priceBefore: 0, accreditation: "" });
      await pb("/api/collections/promotions/records/" + promo.id, { method: "PATCH", body: { programs: ids, items } });
    }
    console.log("✓ migración 7: temarios de la Certificación Internacional 5×1 (" + ids.length + " programas)");
  }

  if (v < 8) {
    // Buen Fin pasa a Black Friday: textos guardados de la campaña, la promoción y las notas del catálogo.
    const bf = (t) => String(t || "").replace(/BUEN FIN \/ BLACK FRIDAY/g, "BLACK FRIDAY").replace(/El Buen Fin/g, "Black Friday").replace(/del Buen Fin/g, "de Black Friday").replace(/de Buen Fin/g, "de Black Friday").replace(/BUEN FIN/g, "BLACK FRIDAY").replace(/Buen Fin/gi, "Black Friday");
    const s = await getSettings();
    const sPatch = {};
    for (const k of ["campaignTitle", "campaignText"]) if (/buen fin/i.test(s[k] || "")) sPatch[k] = bf(s[k]);
    if (Object.keys(sPatch).length) await pb("/api/collections/settings/records/" + s.id, { method: "PATCH", body: sPatch });
    for (const p of (await pb("/api/collections/promotions/records?perPage=200")).items) {
      const patch = {};
      for (const k of ["name", "bannerTitle", "conditions", "institutional"]) if (/buen fin/i.test(p[k] || "")) patch[k] = bf(p[k]);
      if (p.slug === "buen-fin-2026") patch.slug = "black-friday-2026";
      if (Array.isArray(p.faq) && JSON.stringify(p.faq).match(/buen fin/i)) patch.faq = p.faq.map((f) => ({ ...f, q: bf(f.q), a: bf(f.a) }));
      if (Object.keys(patch).length) await pb("/api/collections/promotions/records/" + p.id, { method: "PATCH", body: patch });
    }
    for (const p of (await pb("/api/collections/programs/records?perPage=200")).items) {
      if (/buen fin/i.test(p.note || "")) await pb("/api/collections/programs/records/" + p.id, { method: "PATCH", body: { note: bf(p.note) } });
    }
    console.log("✓ migración 8: campaña renombrada de Buen Fin a Black Friday");
  }

  const LAST = 8;  if (v < LAST) await pb("/api/collections/settings/records/" + settings.id, { method: "PATCH", body: { seedVersion: LAST } });
}

// Promoción Black Friday 2026 en estado "programada", sin fechas ni porcentajes: el equipo de InnovaFit
// los completa en Admin → Promociones. Las especialidades se crean como borrador (no publicadas en el
// campus) solo con el nombre: su temario oficial lo carga InnovaFit en Admin → Certificaciones.
async function seedPromotion() {
  const has = await pb("/api/collections/promotions/records?perPage=1");
  if (has.totalItems) return;
  const all = (await pb("/api/collections/programs/records?perPage=200&sort=order")).items;
  const find = (re) => all.find((p) => re.test(p.title));
  const ensure = async (re, title, order) =>
    find(re) || (await pb("/api/collections/programs/records", { method: "POST", body: { title, kind: "especializacion", published: false, order } }));
  const list = [
    find(/\bCPT\b|personal trainer/i),
    await ensure(/prevenci[oó]n de lesiones/i, "Especialización en Prevención de Lesiones", 101),
    await ensure(/\bHIIT\b/i, "Especialización en HIIT", 102),
    await ensure(/gl[uú]teo/i, "Especialización en Glúteo", 103),
    await ensure(/programa complementario/i, "Programa complementario (nombre por confirmar)", 104),
  ].filter(Boolean);

  const gift = (await pb("/api/collections/courses/records?perPage=1&filter=" + encodeURIComponent('title = "Fundamentos de Biomecánica"'))).items[0];
  const demo = gift && (await pb("/api/collections/lessons/records?perPage=1&sort=order&filter=" + encodeURIComponent('course = "' + gift.id + '" && kind = "video"'))).items[0];

  await pb("/api/collections/promotions/records", {
    method: "POST",
    body: {
      name: "Black Friday 2026",
      slug: "black-friday-2026",
      bannerTitle: "BLACK FRIDAY 2026",
      status: "programada",
      landing: true,
      currency: "USD",
      programs: list.map((p) => p.id),
      items: list.map((p) => ({ program: p.id, pct: 0, finalPrice: 0, priceBefore: 0, accreditation: "" })),
      conditions: "",
      demoLesson: demo ? demo.id : "",
      mentorships: [
        { title: "Mentoría online en vivo · 1", period: "Enero – marzo 2027", schedule: "", zoomUrl: "", text: "", visible: true },
        { title: "Mentoría online en vivo · 2", period: "Abril – junio 2027", schedule: "", zoomUrl: "", text: "", visible: true },
      ],
      faq: [],
      institutional: "",
    },
  });
}

// Carga las preguntas de la comprobación y del examen si la lección todavía no tiene (archivo fuera del repo).
async function seedAssessments() {
  const file = path.join(ROOT, "data", "assessments-seed.json");
  if (!fs.existsSync(file)) return;
  const seed = JSON.parse(fs.readFileSync(file, "utf8"));
  const course = (await pb("/api/collections/courses/records?perPage=1&filter=" + encodeURIComponent('title = "' + seed.course + '"'))).items[0];
  if (!course) return;
  for (const [kind, a] of [["practica", seed.practice], ["final", seed.final]]) {
    const lesson = (await pb("/api/collections/lessons/records?perPage=1&filter=" + encodeURIComponent('course = "' + course.id + '" && title = "' + a.lessonTitle + '"'))).items[0];
    if (!lesson) continue;
    const has = await pb("/api/collections/assessments/records?perPage=1&filter=" + encodeURIComponent('lesson = "' + lesson.id + '"'));
    if (has.totalItems) continue;
    await pb("/api/collections/assessments/records", {
      method: "POST",
      body: { course: course.id, lesson: lesson.id, kind, title: a.title, passScore: a.passScore, maxAttempts: a.maxAttempts, draft: !!a.draft, questions: a.questions },
    });
    console.log("✓ evaluación cargada:", a.title, "(" + a.questions.length + " preguntas)");
  }
}

const SEED_PROGRAMS = [
  ["Certificación Personal Trainer (CPT)", "certificacion", "La certificación base del entrenador profesional: anatomía, biomecánica, programación y evaluación de clientes."],
  ["Certificación Coach en Nutrición (CNC)", "certificacion", "Nutrición aplicada para acompañar los resultados de tus clientes con criterio profesional."],
  ["Certificación Fuerza y Acondicionamiento (S&C)", "certificacion", "Rendimiento, potencia y periodización para atletas y clientes avanzados."],
  ["Certificación Coaching & Negocio Fitness", "certificacion", "Convertí tu conocimiento en un negocio: captación, ventas y retención de clientes."],
  ["Especialización en Culturismo", "especializacion", "Hipertrofia, preparación de competencia y estrategias de definición."],
  ["Especialización en Instrucción Grupal (GEI)", "especializacion", "Diseñá y dirigí clases grupales seguras, efectivas y con energía."],
  ["Especialización en Ejercicio Correctivo", "especializacion", "Detectá desequilibrios posturales y programá para corregirlos."],
  ["Especialización en Envejecimiento Funcional", "especializacion", "Entrenamiento seguro y efectivo para adultos mayores."],
  ["Paquete Entrenador Élite", "paquete", "La ruta completa para el entrenador que quiere destacarse: certificaciones combinadas."],
  ["Paquete Fitness Coach", "paquete", "Entrenamiento y nutrición en un solo camino profesional."],
];

async function seedPrograms() {
  const existing = await pb("/api/collections/programs/records?perPage=1");
  if (existing.totalItems > 0) return;
  for (const [i, [title, kind, summary]] of SEED_PROGRAMS.entries()) {
    await pb("/api/collections/programs/records", { method: "POST", body: { title, kind, summary, modality: "Online + práctica", published: true, order: i + 1 } });
  }
  console.log("✓ catálogo de certificaciones cargado");
}

// Manual del equipo: se carga una vez (después se edita desde Admin → Manual).
async function seedManuals() {
  const existing = await pb("/api/collections/manuals/records?perPage=1");
  if (existing.totalItems > 0) return;
  const list = require("./seed/manuals");
  for (const [i, m] of list.entries()) {
    await pb("/api/collections/manuals/records", { method: "POST", body: { ...m, order: i + 1 } });
  }
  console.log("✓ manual del equipo cargado (" + list.length + " capítulos)");
}

// Activa el certificado del curso de regalo si todavía no tiene configuración.
async function seedCourseCert() {
  const r = await pb("/api/collections/courses/records?perPage=50&filter=" + encodeURIComponent('certHours = ""'));
  for (const c of r.items) {
    await pb("/api/collections/courses/records/" + c.id, { method: "PATCH", body: { certEnabled: true, certHours: "Módulo introductorio" } });
  }
}

async function setupAdmin() {
  const found = await pb("/api/collections/users/records?perPage=1&filter=" + encodeURIComponent('email = "' + env.ADMIN_EMAIL + '"'));
  const body = {
    email: env.ADMIN_EMAIL,
    password: env.ADMIN_PASSWORD,
    passwordConfirm: env.ADMIN_PASSWORD,
    name: "Administrador InnovaFit",
    role: "admin",
    emailVisibility: true,
    verified: true,
  };
  if (found.items[0]) {
    await pb("/api/collections/users/records/" + found.items[0].id, { method: "PATCH", body });
  } else {
    await pb("/api/collections/users/records", { method: "POST", body });
  }
  console.log("✓ admin listo:", env.ADMIN_EMAIL);
}

const SEED_LESSONS = [
  { section: "Introducción", kind: "image", file: "0. Que vas a aprender_.png", title: "¿Qué vas a aprender?", description: "Un mapa rápido de todo lo que recorre este módulo gratuito antes de arrancar." },
  { section: "Introducción", kind: "video", file: "1. Módulo de inicio.mp4", title: "Módulo de inicio", description: "Arranca acá: contexto, objetivos y cómo aprovechar al máximo tu módulo regalo." },
  { section: "Introducción", kind: "video", file: "2. Tu kit de herramientas para el éxito.mp4", title: "Tu kit de herramientas para el éxito", description: "Los recursos y hábitos que todo futuro entrenador personal necesita desde el día uno." },
  { section: "Biomecánica", kind: "pdf", file: "3. CONCEPTOS DE BIOMECÁNICA.pdf", title: "Conceptos de Biomecánica", description: "Material de lectura base: los fundamentos teóricos antes de pasar a los videos técnicos." },
  { section: "Biomecánica", kind: "video", file: "4. Planos de Movimiento.mp4", title: "Planos de Movimiento", description: "Sagital, frontal y transversal: cómo se mueve realmente el cuerpo humano en el espacio." },
  { section: "Biomecánica", kind: "video", file: "5. Principios de la Biomecánica _.mp4", title: "Principios de la Biomecánica", description: "Las leyes físicas detrás de cada ejercicio que vas a programar como entrenador." },
  { section: "Biomecánica", kind: "audio", file: "6. Anatomical_Reference_Terms_audio.mp3", title: "Términos de Referencia Anatómica", description: "El vocabulario técnico imprescindible para describir cualquier movimiento con precisión." },
  { section: "Biomecánica", kind: "audio", file: "7. Friction_audio.mp3", title: "Fricción", description: "Cómo influye la fricción en el movimiento, el calzado y la estabilidad durante el entrenamiento." },
  { section: "Biomecánica", kind: "audio", file: "8. Laws_of_Motion_audio.mp3", title: "Leyes del Movimiento", description: "Las leyes de Newton aplicadas al entrenamiento de fuerza y rendimiento." },
  { section: "Biomecánica", kind: "audio", file: "9. Muscles_as_Movers_audio.mp3", title: "Los Músculos como Motores del Movimiento", description: "Agonistas, antagonistas y sinergistas: quién hace qué en cada ejercicio." },
  { section: "Biomecánica", kind: "audio", file: "10. Planes_of_Motion_audio.mp3", title: "Planos de Movimiento (audio complementario)", description: "Repaso en formato audio para reforzar lo visto en el video de planos de movimiento." },
  { section: "Biomecánica", kind: "audio", file: "11. Principles_of_Biomechanics_audio.mp3", title: "Principios de la Biomecánica (audio complementario)", description: "Repaso en formato audio de los principios biomecánicos clave." },
  { section: "Aplicación", kind: "pdf", file: "12. Estudio de caso.pdf", title: "Estudio de caso", description: "Aplicá todo lo aprendido a un caso real de un cliente de entrenamiento personal." },
  { section: "Aplicación", kind: "pdf", file: "12.1. Comprobación de conocimientos .pdf", title: "Comprobación de conocimientos", description: "Poné a prueba lo que aprendiste antes de dar el salto a la certificación completa." },
];

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".pdf": "application/pdf" };

async function fileBlob(name) {
  if (!fs.existsSync(env.SEED_MEDIA_DIR)) return null;
  // Los nombres con tilde pueden venir en NFC o NFD según cómo se copiaron: comparamos normalizados.
  const match = fs.readdirSync(env.SEED_MEDIA_DIR).find((f) => f.normalize("NFC") === name.normalize("NFC"));
  if (!match) return null;
  const p = path.join(env.SEED_MEDIA_DIR, match);
  return fs.openAsBlob(p, { type: MIME[path.extname(p).toLowerCase()] || "application/octet-stream" });
}

// Si la carga inicial quedó a medias, completa los adjuntos que falten en el curso de regalo.
async function repairSeedFiles() {
  const gift = await pb("/api/collections/courses/records?perPage=1&filter=" + encodeURIComponent('title = "Fundamentos de Biomecánica"'));
  if (!gift.items[0]) return;
  const lessons = await pb("/api/collections/lessons/records?perPage=200&filter=" + encodeURIComponent('course = "' + gift.items[0].id + '"'));
  for (const l of SEED_LESSONS) {
    const rec = lessons.items.find((x) => x.title === l.title);
    if (!rec || rec.file) continue;
    const blob = await fileBlob(l.file);
    if (!blob) continue;
    const f = new FormData();
    f.set("file", blob, l.file);
    await pb("/api/collections/lessons/records/" + rec.id, { method: "PATCH", form: f });
    console.log("✓ adjunto completado:", l.title);
  }
}

async function seedCourse() {
  const existing = await pb("/api/collections/courses/records?perPage=1");
  if (existing.totalItems > 0) {
    console.log("• ya hay cursos cargados, no se repite la carga inicial");
    await repairSeedFiles();
    return;
  }

  const form = new FormData();
  form.set("title", "Fundamentos de Biomecánica");
  form.set("subtitle", "Módulo de regalo de la Certificación Doble de Entrenador Personal InnovaFit");
  form.set("description", "<p>El punto de partida de la <b>Certificación Doble de Entrenador Personal InnovaFit</b>: planos de movimiento, palancas, leyes del movimiento y cómo trabajan los músculos en cada ejercicio.</p>");
  form.set("published", "true");
  form.set("isGift", "true");
  form.set("order", "1");
  const cover = await fileBlob("0. Que vas a aprender_.png");
  if (cover) form.set("cover", cover, "portada.png");
  const course = await pb("/api/collections/courses/records", { method: "POST", form });
  console.log("✓ curso creado:", course.title);

  for (const [i, l] of SEED_LESSONS.entries()) {
    const f = new FormData();
    f.set("course", course.id);
    f.set("title", l.title);
    f.set("section", l.section);
    f.set("description", l.description);
    f.set("kind", l.kind);
    f.set("order", String(i + 1));
    const blob = await fileBlob(l.file);
    if (blob) f.set("file", blob, l.file);
    else console.warn("  ! no encontré el archivo, la lección queda sin adjunto:", l.file);
    process.stdout.write("  subiendo " + (i + 1) + "/" + SEED_LESSONS.length + " " + l.title + (blob ? " (" + Math.round(blob.size / 1048576) + " MB)" : "") + "… ");
    await pb("/api/collections/lessons/records", { method: "POST", form: f });
    console.log("ok");
  }
}

// Ajustes de PocketBase: nombre, URL, IP real detrás de nginx/Node, superusuario solo desde el
// propio servidor y copias de seguridad automáticas.
async function setupSettings() {
  const prod = process.platform === "linux";
  const domain = process.env.APP_DOMAIN || "campusinnovafit.tech";
  await pb("/api/settings", {
    method: "PATCH",
    body: {
      meta: { appName: "InnovaFit", appURL: prod ? "https://" + domain + "/pb" : env.PB_URL },
      // Node reenvía X-Forwarded-For con un solo valor: la IP real que le pasó nginx.
      trustedProxy: { headers: ["X-Forwarded-For"], useLeftmostIP: false },
      // El superusuario solo opera desde el mismo servidor (Node y el túnel SSH).
      superuserIPs: ["127.0.0.1/32", "::1/128"],
      // Copia diaria a las 04:00 (hora del servidor); se guardan las últimas 3
      // (incluyen los videos, así que pesan: el monitor muestra cuánto ocupan).
      backups: { cron: "0 4 * * *", cronMaxKeep: 3 },
    },
  });
  console.log("✓ ajustes de PocketBase (IP real, superusuario local, backups diarios)");
  // Primera copia en el momento, para no esperar a la noche.
  const backups = await pb("/api/backups");
  if (!backups.length) {
    await pb("/api/backups", { method: "POST", body: {} });
    console.log("✓ primera copia de seguridad creada");
  }
}

(async () => {
  if (!fs.existsSync(env.PB_BIN)) throw new Error("No encuentro PocketBase en " + env.PB_BIN);

  execFileSync(env.PB_BIN, ["superuser", "upsert", env.SUPERUSER_EMAIL, env.SUPERUSER_PASSWORD, "--dir=" + env.PB_DIR], { stdio: "inherit" });

  let child = null;
  try {
    await waitHealthy(1500);
  } catch {
    child = spawn(env.PB_BIN, ["serve", "--http=" + new URL(env.PB_URL).host, "--dir=" + env.PB_DIR], { stdio: "ignore" });
    await waitHealthy();
  }

  try {
    await setupCollections();
    await setupSettings();
    await setupAdmin();
    await seedCourse();
    await seedCourseCert();
    await seedPrograms();
    await migrate();
    await seedManuals();
    await seedAssessments();
    console.log("\nListo. Arrancá con `npm start` y entrá a http://localhost:" + env.PORT + "/admin");
    console.log("Usuario admin: " + env.ADMIN_EMAIL + " · contraseña: la de ADMIN_PASSWORD en .env");
  } finally {
    if (child) child.kill();
  }
})().catch((e) => {
  console.error("\n✗ " + e.message + (e.data ? "\n" + JSON.stringify(e.data, null, 2) : ""));
  process.exit(1);
});
