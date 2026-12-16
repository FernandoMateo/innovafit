# InnovaFit · Plataforma

Landing del Reto del Entrenador, evaluación de nivel, campus de alumnos y panel de administración.
Node (Express) + PocketBase.

En producción: https://campusinnovafit.tech

| Ruta | Qué es |
|---|---|
| `/` | Landing para entrenadores personales |
| `/promo/<slug>` | Landing propia de cada promoción (la dirección se edita en Admin → Promociones) |
| `/black-friday` | Landing de la promoción destacada (Black Friday), conectada a Meta Ads. `/buen-fin` sigue funcionando para anuncios viejos |
| `/black-friday-gracias` (o `/buen-fin-gracias`) | Página de regreso de la pasarela: confirma el pago y dispara `Purchase` |
| `/evaluacion` | Evaluación de 25 preguntas (aprueba con 80/100) |
| `/campus` | Campus del alumno: registro obligatorio, cursos, comprobación, examen de acreditación y certificados |
| `/admin` | Panel: resumen, evaluaciones (leads), alumnos, seguimiento de acreditación, cursos con editor de preguntas, certificados, catálogo de certificaciones y ajustes |
| `/verificar` | Verificación pública de un certificado por su folio |

## Cómo funciona

- Las respuestas correctas viven solo en el servidor (`data/questions.json`). El navegador recibe las preguntas sin respuestas y el servidor corrige.
- Cada evaluación queda guardada con nombre, correo, WhatsApp y puntaje. Desde **Admin → Evaluaciones** se filtran aprobados y no aprobados, se marca el estado (nuevo, contactado, inscripto, descartado), se agregan notas y se exporta a CSV.
- **Si aprueba**: se crea su cuenta ya verificada, se le habilita el curso marcado como *Regalo al aprobar* y queda con la sesión iniciada: el botón "Entrar al campus" lo lleva directo. También ve su usuario y contraseña. Si ya tenía cuenta, el curso se suma a la misma.
- **Registro obligatorio**: sin sesión, el campus muestra los cursos con "Inscripción libre" y un formulario de registro (nombre completo, correo, país, teléfono, contraseña y autorización de datos). Nadie ve contenido sin registrarse. Cada inscripción queda en `enrollments`.
- **Secuencia de acreditación**: lecciones → estudio de caso → comprobación de conocimientos (lección tipo *Comprobación*: corrección inmediata con explicación) → examen de acreditación (lección tipo *Examen final*: se habilita al completar el resto, 3 oportunidades, aprueba con 80%). Al aprobar, el alumno queda ACREDITADO con fecha y calificación, y el certificado se emite solo. Las preguntas y respuestas viven en `assessments` (solo admin) y se corrigen en el servidor.
- **Seguimiento** (admin): inscriptos, curso, avance, calificaciones, intentos usados, estado, fecha de acreditación y folio. Desde ahí se habilita "+1 oportunidad" y se exporta a CSV.
- **Ajustes** (admin): campaña comercial (Black Friday) con logo opcional, y sello de acreditación del certificado.
- La carga inicial de preguntas sale de `data/assessments-seed.json` (fuera del repo, como `questions.json`). Las portadas de cursos y certificaciones están en `seed/covers/`.
- **Certificados**: si el curso no tiene examen, al completar todas las lecciones de un curso con "Emitir al completar", el servidor verifica el progreso y emite el certificado con folio correlativo (`IF-AAAA-0001`). El admin también puede emitirlos a mano desde **Certificados**, con vista previa en vivo. Se descargan en PDF o PNG y cualquiera puede verificarlos en `/verificar`.
- **Panel del alumno**: edita sus datos, foto y contraseña; ve y descarga sus certificados; consulta las certificaciones del catálogo con un mensaje de WhatsApp armado con sus datos.
- Cada acción guardada muestra una confirmación en el centro de la pantalla.
- **Si no aprueba**: ve su mapa por bloque y la invitación a la Certificación Doble por WhatsApp.
- El admin crea cursos, sube lecciones (video, audio, PDF, imagen, link de YouTube/Vimeo o lectura), las reordena y edita. También crea alumnos y elige qué cursos ve cada uno.

## Landing de promociones e Inscripciones

- **Admin → Promociones**: nombre, título de la barra, fechas de inicio y cierre, estado, programas incluidos con **% de descuento por programa** (nunca uno global), precio final opcional, acreditación por programa, condiciones, URL del checkout, video demo (una lección del campus o YouTube/Vimeo), mentorías y preguntas frecuentes. Todo se edita sin tocar código. "Programada" se activa sola al llegar el inicio y pasa a "Finalizada" al cierre.
- La landing sigue 8 bloques: portada (pregunta al entrenador) → los 10 problemas → la solución → Certificación Internacional 5×1 (una tarjeta por formación con "Ver temario") → la promoción (precio regular, especial y % del paquete) → por qué InnovaFit → llamada final con la solicitud de inscripción → preguntas frecuentes. Si la promoción no tiene 5 programas, los textos ("cinco", "5×1") se ajustan solos a la cantidad.
- **Paquete**: en la promoción se cargan el nombre del paquete y sus precios regular y especial; el % se calcula solo. Sin precios, la landing muestra "Consúltalo con un asesor".
- Las formaciones del 5×1 son CPT, Especialista en Prevención de Lesiones, Especialista en HIIT y Especialista en Speed, Agility & Strength Training (la quinta, por confirmar). Sus temarios salen de los PDF oficiales de InnovaFit (`seed/programs-5x1.js`, portadas en `seed/covers/` y PDF en `seed/brochures/`) y se cargaron una sola vez; desde ahí se editan en el admin.
- Los programas de la promoción son los de **Admin → Certificaciones** (temario, objetivo, competencias, PDF e imagen). Se pueden dejar sin publicar en el campus y aun así aparecer en la landing.
- **Admin → Inscripciones**: cada envío del formulario o del botón de compra queda en `promo_leads` con sus UTM, consentimiento y estado (nuevo, contactado, en checkout, pagado, descartado). Filtros por promoción, taller, estado y fechas; exporta a CSV o Excel respetando los filtros. Los asesores también la ven.
- **Pagado** solo lo pone el servidor: el webhook de la pasarela o el botón "Confirmar pago validado" del equipo (la base rechaza marcarlo a mano). Recién ahí se envía `Purchase` a Meta.
- Vista previa para el equipo: `/promo/<slug>?preview=1` (con la sesión del admin abierta en el mismo navegador).
- **Campus → Promociones**: pestaña con todas las promociones activas y próximas; cada tarjeta abre la landing de esa promoción (con `utm_source=campus`). La home del campus muestra las dos primeras.

### Medición (Meta)

| Evento | Cuándo | Dedupe |
|---|---|---|
| `PageView` | al cargar | — |
| `ViewContent` | "Ver temario", pestaña de un temario o play del video | una vez por programa por visita |
| `Lead` | formulario guardado (no se repite en reenvíos ni doble clic) | `eventID` = el del servidor (CAPI) |
| `InitiateCheckout` | "Continuar al pago" | `ic-<folio>` en Pixel y CAPI |
| `Purchase` | **solo** con el pago confirmado | `pur-<folio>` en Pixel (página de gracias, una vez) y CAPI |
| `Contact` | clic en cualquier botón de WhatsApp | máx. uno cada 3 s |

UTM: se guardan los 5 (`utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`) más `fbclid` → `fbc`, por 30 días (gana el último anuncio). Parámetros sugeridos para los anuncios:
`utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}&utm_term={{adset.name}}&utm_content={{ad.name}}`

### Pasarela de pago

1. En la promoción cargá la **URL del checkout**. La landing le agrega `?ref=<folio>&client_reference_id=<folio>&prefilled_email=…`.
2. Configurá la URL de regreso de la pasarela: `https://campusinnovafit.tech/black-friday-gracias?ref=<folio>`.
3. Configurá el webhook de pago: `POST https://campusinnovafit.tech/api/promo/payment` con cuerpo JSON `{"ref":"<folio>","status":"paid","amount":123.45,"currency":"USD","orderId":"…"}` y la cabecera `x-signature: sha256=<HMAC-SHA256 del cuerpo con PAYMENT_WEBHOOK_SECRET>` (o `x-webhook-token: <PAYMENT_WEBHOOK_SECRET>` si la pasarela no firma). Si la pasarela manda otro formato, se adapta en `lib/promo-routes.js` (ruta `/api/promo/payment`).
4. Sin URL de checkout, "Comprar" deja la inscripción en "En checkout" y abre WhatsApp con el folio.

## Mensajes (WhatsApp, Instagram, agente IA y Mi clon)

Sección **Mensajes** del panel (`lib/msg/` en el servidor, `public/js/admin-mensajes.js` en el panel). Los asesores ven solo la Bandeja; el admin ve todo.

- **Bandeja**: conversaciones de WhatsApp e Instagram en tiempo real, respuesta desde el panel, sugerencia con IA, transcripción de audios, asignación, etiquetas, notas y registro del contacto como lead de promo.
- **Agente IA**: responde con el catálogo de certificaciones, las promociones activas (con su FAQ) y la ficha del contacto; deriva a un asesor cuando lo piden. Reglas de a quién, cuándo y con qué tono.
- **Flujos**: disparador (cualquier mensaje, primer mensaje, palabras clave) y pasos (filtro, espera, mensaje, IA, etiqueta, asignar, avisar, modo IA, interés, resolver).
- **Avisos**: automáticos cada 10 min (bienvenida al lead, checkout sin pagar, pago validado, resultado de la evaluación, ticket respondido) y **difusión** a un segmento. Fuera de la ventana de 24 h usan plantillas aprobadas por Meta (se crean con un botón).
- **Mi clon**: asistente personal del admin por Telegram (bot propio vinculado con un código de un uso) y por WhatsApp (escribiendo al número de InnovaFit desde un número propio). Consulta todo el sistema, propone cambios que se confirman con un “sí”, recuerda datos, programa recordatorios, manda el resumen de la mañana y vigila lo importante. Lo que borra queda 30 días en la papelera.
- **Entrenamiento del clon**: el admin le explica cómo trabaja con audios (por Telegram o WhatsApp con `/entrenar` … `/listo`, un audio que empiece con “aprendé que…”, o grabando/subiendo audios en Mi clon). Cada audio se transcribe y la IA lo convierte en una lección (colección `clone_knowledge`) que el clon respeta siempre; si contradice una anterior, la reemplaza. Cada lección se puede editar, olvidar o compartir con el agente de WhatsApp.
- **Cerebro del clon**: documentos PDF, Word (.docx) o texto que se suben en Mi clon (o se mandan por Telegram). Se guarda el texto extraído (colección `clone_docs`), editable en el panel y reemplazable subiendo una versión nueva. Si entran (≈24 000 caracteres) van enteros al prompt; si no, se buscan los fragmentos relacionados con cada pregunta. Cada documento se puede compartir con el agente de WhatsApp. Usa las dependencias `unpdf` y `mammoth`.
- **Agente IA entrenable y con voz**: en la pestaña Agente IA se le enseña con audios o texto (lecciones con `scope = "agent"`, solo para el agente) y se le suben documentos. Puede responder con notas de voz de WhatsApp (nunca / cuando el contacto manda audio / siempre) con una voz femenina mexicana de ElevenLabs (por defecto "Ana María"; si no hay ElevenLabs usa OpenAI `gpt-4o-mini-tts`). El audio se genera en Ogg/Opus, se sube a Zernio (`/media/presign`) y se manda con `voiceNote: true`; si la respuesta tiene un link, también va en texto. El probador acepta audios y reproduce la nota de voz.
- **Chat de voz en el panel**: en "Hablale desde acá" se le puede mandar un audio y responde con voz (ElevenLabs si está configurado; si no, la voz del navegador).

Puesta en marcha (todo desde **Mensajes → Conexión**, las claves quedan solo en el servidor):

1. Crear una cuenta de InnovaFit en [zernio.com](https://zernio.com), conectar allá el número de WhatsApp Business (y la cuenta de Instagram) y pegar la **API key**.
2. Elegir el número y la cuenta: el webhook `https://campusinnovafit.tech/webhooks/zernio` se registra solo (firmado con HMAC).
3. Cargar al menos una clave de IA (Claude, Gemini, OpenAI, xAI o Groq). Claude (console.anthropic.com → API Keys) usa claude-sonnet-5-5 por defecto (se cambia en Conexión, con el precio por respuesta de cada modelo), SDK oficial, esfuerzo bajo, caché de la parte fija de las instrucciones, Haiku 5.5 para resúmenes y memoria, y respaldo automático si declina un mensaje. El consumo real queda en Conexión → Consumo de Claude. Groq también transcribe audios.
4. En **Avisos**, crear las plantillas en Meta y esperar la aprobación.
5. Para el clon: crear un bot con @BotFather, pegar el token en **Mi clon** y vincular el chat con el link de un uso. Opcional: clave de ElevenLabs para notas de voz.

`PUBLIC_URL` (o `APP_DOMAIN`) define la dirección pública que usan los webhooks; por defecto `https://campusinnovafit.tech`. `MSG_TZ` cambia la zona horaria (por defecto `America/Mexico_City`) y `WA_TEMPLATE_LANG` el idioma de las plantillas (`es_MX`).

## Instalación

Requiere Node 20.12 o superior.

```bash
npm install
npm run setup   # crea .env, el superusuario, las colecciones, el admin y carga el curso de Biomecánica
npm start       # arranca PocketBase y el sitio en http://localhost:3100
```

`npm run setup` se puede repetir sin romper nada. El usuario de `/admin` y su contraseña están en `.env` (`ADMIN_EMAIL` / `ADMIN_PASSWORD`).

La carga inicial busca los videos, audios y PDF del curso en la carpeta de `SEED_MEDIA_DIR` (por defecto, la carpeta padre).

## Configuración (`.env`)

| Variable | Uso |
|---|---|
| `PORT` | Puerto del sitio (3100) |
| `PB_URL` | Dirección interna de PocketBase |
| `PB_SUPERUSER_EMAIL` / `PB_SUPERUSER_PASSWORD` | Superusuario de PocketBase (lo usa solo el servidor) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Usuario del panel `/admin` |
| `WA_NUMBER` | WhatsApp de ventas (código de país + número, sin `+`) |
| `EXTERNAL_PB=1` | Si PocketBase corre como servicio aparte, `npm start` no lo lanza |
| `META_PIXEL_ID` | ID del Pixel de Meta de la landing `/black-friday` |
| `META_CAPI_TOKEN` | Token de acceso de la Conversions API (Events Manager → Configuración) |
| `META_TEST_EVENT_CODE` | Opcional: código de prueba de Events Manager (quitarlo en producción) |
| `KOMMO_SUBDOMAIN` / `KOMMO_TOKEN` | Kommo (amoCRM): subdominio (`innovafit` de innovafit.kommo.com) y token de larga duración de una integración privada |
| `KOMMO_PIPELINE_ID` / `KOMMO_STATUS_ID` | Opcionales: embudo y etapa donde entran los leads |
| `CRM_WEBHOOK_URL` | Alternativa a Kommo: recibe cada lead en JSON (Zapier, Make, otro CRM) |
| `PAYMENT_WEBHOOK_SECRET` | Secreto del webhook de pago (sin él, `/api/promo/payment` queda desactivado) |

## Despliegue automático

1. `npm run autosync` vigila la carpeta y sube cada cambio a GitHub (commit + push) a los 4 segundos de dejar de editar.
2. En el VPS, `innovafit-deploy.timer` revisa GitHub cada minuto. Si hay commits nuevos en `main` ejecuta `deploy/autodeploy.sh`: actualiza el código, instala dependencias, aplica el esquema (`setup.js`) y reinicia el sitio.

En el servidor el proyecto vive en `/opt/innovafit/app`. Comandos útiles:

```bash
systemctl status innovafit                 # estado del sitio
journalctl -u innovafit -f                 # logs del sitio
journalctl -u innovafit-deploy -n 50       # últimos despliegues
```

`.env`, `data/questions.json` y `data/assessments-seed.json` (respuestas de las evaluaciones) y `pocketbase/pb_data/` no están en GitHub: viven solo en el servidor.

## Producción

- Publicá solo el puerto del sitio. PocketBase queda en `127.0.0.1` y el navegador entra por `/pb`.
- El binario de `pocketbase/` es para Windows. En un servidor Linux, bajá el de Linux desde https://github.com/pocketbase/pocketbase/releases (versión 0.40.x) y dejalo en `pocketbase/pocketbase`.
- Hacé copias de seguridad de `pocketbase/pb_data/`: ahí están la base de datos y los archivos subidos.
- El dashboard propio de PocketBase (`http://127.0.0.1:8090/_/`) sirve para tareas avanzadas con el superusuario.

## Notas

- Los archivos de las lecciones no son públicos en ningún listado, pero quien tenga el link directo de un archivo puede abrirlo.
- Para editar las preguntas o el puntaje de corte, modificá `data/questions.json` y reiniciá.

### Ficha de cada charla, tareas y pipeline

- **Panel al lado de cada conversación** (Mensajes → Bandeja): arriba está la tarjeta **⭐ Crear lead**. Debajo hay tres pestañas: **Cliente** (resumen de la IA, tareas sugeridas y datos), **Seguimiento** (próximo contacto, tareas y notas) y **Ajustes** (IA, asignación y etiquetas).
- **Datos durante la charla:** el agente usa la herramienta `guardar_datos` para ir llenando nombre, correo, ciudad, certificación, objetivo, forma de pago, fecha de inicio, dudas y nivel de interés. Cuando el contacto se pone 🔥 caliente, avisa al equipo. **El agente ya no crea leads.**
- **Resumen automático:** cuando una charla lleva 3 minutos sin mensajes nuevos, la IA resume la conversación y propone de 1 a 3 tareas y un seguimiento. Se puede rehacer con "Actualizar".
- **Avisos:** cuando vence una tarea o llega la fecha de un seguimiento, se notifica a la persona asignada, o a los administradores si no hay nadie asignado.
- **Crear lead:** crea el `promo_leads` con los datos de la ficha (el correo es opcional) en estado *Contactado*. Recién ahí el lead aparece en el **Pipeline** (`#/pipeline`), un tablero con las columnas Nuevos, Contactados, En checkout, Pagados y Descartados. Las tarjetas se arrastran entre columnas; para pasar a Pagado hay que confirmar el pago en Inscripciones.

### Enamorar al cliente: seguimiento, testimonios y acompañamiento (lib/msg/care.js)

- **Seguimiento a los que se enfrían** (Agente IA → 🔁): si un contacto deja de responder (20 h por defecto), el agente le escribe **una sola vez por silencio** antes de que cierre la ventana de 24 h. Aporta algo útil, puede incluir un testimonio y termina con una pregunta fácil. Solo de 9 a 21 h, nunca a alumnos ni a charlas derivadas, y respeta a quién le responde el agente. Revisa cada 5 min.
- **Testimonios** (Agente IA → 🌟, colección `wa_proofs`): audio, video MP4, foto o texto de egresados, con "a quién le sirve". El agente los ve en su prompt y los manda con la herramienta `enviar_testimonio`, sin repetir en la misma charla. WhatsApp descarga los archivos desde `/pb/api/files/...`.
- **Acompañamiento** (Avisos, nuevos tipos):
  - *bienvenida* cuando un lead pasa a Pagado, con nota de voz y link al campus.
  - *avance* al 50 % y al 100 % de un curso.
  - *acreditado*: felicitación con pedido de referidos.
  - Si la ventana de 24 h está abierta, el mensaje lo escribe la IA. Si no, va por plantilla: la de pago o la nueva `innovafit_acompanamiento` (hay que crearla en Avisos).

### App instalable y notificaciones push

- **Instalar:** el panel es una PWA (`/admin.webmanifest`, íconos en `/assets/app/`). Se instala desde el menú **App y avisos**:
  - Android y computadora: botón "Instalar la app", o desde el menú de Chrome o Edge.
  - iPhone y iPad: en Safari, Compartir → Agregar a pantalla de inicio.
  - La app abre en la bandeja.
- **Notificaciones push** (`lib/msg/push.js`, Web Push con VAPID, sin servicios externos):
  - Las llaves VAPID se generan solas y se guardan en `msg_settings.vapid`.
  - Cada dispositivo se guarda en `push_subs` con sus preferencias por tipo: mensaje, mensaje_ia, asesor, lead, seguimiento, tarea y sistema.
  - Todo lo que pasa por `notifyTeam` se manda también como push.
  - Otros avisos: cuando te asignan una tarea o una conversación.
  - El service worker (`/sw.js`, con alcance `/admin`) muestra el aviso aunque la app esté cerrada, abre la charla al tocarlo y pone el número de no leídos en el ícono.
- En iPhone y iPad los avisos solo funcionan con la app instalada (iOS 16.4 o más nuevo).
