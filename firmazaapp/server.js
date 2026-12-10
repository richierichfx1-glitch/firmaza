/**
 * Firmaza — servidor de aplicación (sin dependencias externas de framework)
 * ------------------------------------------------------------
 * Este proyecto usa solo módulos nativos de Node.js para todo lo que no sea
 * la base de datos (Node 18+ trae `fetch` nativo, así que las integraciones
 * con Square y Proof.com se hacen con REST directo, sin SDKs oficiales).
 *
 * Persistencia: Postgres real (ver lib/db.js), no archivos locales. Antes
 * este servidor guardaba sesiones/clientes/autenticación en archivos JSON
 * dentro de `data/`, en el propio disco del contenedor — sin un disco
 * persistente adjunto en Render, ese disco se reinicia desde cero en cada
 * deploy o reinicio, así que cualquier cuenta de cliente, sesión o
 * documento subido se perdía. Ahora todo eso (incluidos los archivos
 * subidos/generados) vive en Postgres, que sí sobrevive deploys y reinicios.
 * Ver lib/db.js para el detalle de las tablas y consultas.
 *
 * PUBLIC_ORIGIN (recomendado: "https://firmaza.com"): de dónde salen las
 * URLs que este servidor genera y le manda a terceros (Square, Proof.com,
 * el enlace mágico por correo) — sin esta variable se usa el header Host de
 * la petición entrante, que cualquiera puede falsificar. Ver trustedOrigin().
 *
 * Rutas principales:
 *   GET  /                          -> landing page
 *   GET  /app                       -> flujo de notarización (SPA)
 *   GET  /notario                   -> panel para notarios activos (RON)
 *   POST /api/sessions              -> crea una sesión de notarización
 *   GET  /api/payment-mode           -> si el pago es real (Square configurado) o una simulación, para el aviso en /app
 *   GET  /api/document-templates    -> lista de plantillas que Firmaza puede preparar (ver lib/documentTemplates.js)
 *   POST /api/sessions/:id/prepare-document -> genera un PDF (plantilla o carta dictada por el cliente) y lo deja como el documento de la sesión
 *                                        (en inglés por defecto + versión en español; el permiso de viaje sale bilingüe)
 *   POST /api/sessions/:id/document-language -> el firmante elige con qué idioma se queda ('en' | 'es') y aprueba la traducción
 *   POST /api/sessions/:id/upload   -> sube un documento (base64 JSON)
 *   POST /api/sessions/:id/verify   -> guarda datos de verificación de identidad
 *   POST /api/sessions/:id/checkout -> crea sesión de pago (Stripe REST) o modo demo
 *   POST /api/sessions/:id/confirm-payment -> confirma el regreso exitoso desde Square (ver nota abajo)
 *   POST /api/sessions/:id/sign     -> guarda la firma electrónica (PNG base64)
 *   GET  /api/notaries              -> lista notarios activos (RON)
 *   POST /api/sessions/:id/claim    -> un notario toma la sesión de la cola
 *   GET  /api/sessions/:id          -> estado de la sesión (para polling)
 *   POST /api/sessions/:id/notarize -> envía la sesión a Proof.com (RON real) o queda en demo
 *   GET  /api/sessions/:id/proof-status -> consulta el estado de la transacción en Proof.com
 *   POST /api/rtc/:room/signal      -> señalización WebRTC (oferta/respuesta/ICE)
 *   GET  /api/rtc/:room/signal      -> long-poll de señales pendientes
 *   POST /webhooks/proof            -> recibe eventos de Proof.com (transacción actualizada; declined/expired dejan el reembolso en espera — ver handleRefundableFailure)
 *   POST /admin/sessions/:id/refund -> reembolso manual (ADMIN_SECRET o sesión del panel). Desde dic 2026 NINGÚN caso se reembolsa solo: primero se contacta al cliente (ver handleRefundableFailure; AUTO_REFUND=true vuelve al automático)
 *   POST /admin/register-proof-webhook -> registra la suscripción de webhooks v2 en Proof.com (una vez, protegido con ADMIN_SECRET)
 *   GET  /admin/list-proof-webhooks    -> lista las suscripciones de webhooks ya registradas en Proof.com (protegido con ADMIN_SECRET)
 *
 *   -- Programa de referidos (influencers) — ver REFERRAL_DISCOUNT_CENTS --
 *   POST   /api/sessions/:id/referral   -> aplica un código de influencer ($5 de descuento)
 *   DELETE /api/sessions/:id/referral   -> quita el código aplicado
 *   GET  /admin/referidos               -> página privada para administrar códigos y pagos (entrada con enlace al correo de admin)
 *   POST /admin/api/request-link        -> manda un enlace de acceso a un correo de ADMIN_EMAILS (por defecto contacto@firmaza.com)
 *   GET  /admin/verify?token=...        -> valida ese enlace y abre la sesión de admin (cookie httpOnly, 12 horas)
 *   GET  /admin/api/me | POST /admin/api/logout
 *   GET  /admin/api/referral-codes      -> lista de códigos (ADMIN_SECRET)
 *   POST /admin/api/referral-codes      -> crea un código (ADMIN_SECRET)
 *   POST /admin/api/referral-codes/:code -> activa/desactiva o edita un código (ADMIN_SECRET)
 *   GET  /admin/api/referral-report?month=YYYY-MM -> cuánto se le debe a cada influencer ese mes (ADMIN_SECRET)
 *   POST /admin/api/referral-payouts    -> marca como pagada la comisión de un influencer para un mes (ADMIN_SECRET)
 *   GET  /admin/api/referral-stats      -> uso de cada código desde el inicio (visitas, aplicados, pagados, completados)
 *   GET  /admin/api/stats?days=30       -> visitas, rendimiento del sitio y notarizaciones (admin)
 *   GET  /admin/notarizaciones          -> mismo panel, pestaña "Notarizaciones" (todas las notarizaciones con datos del cliente)
 *   GET  /admin/api/notarizations?scope=paid|all -> lista de notarizaciones para el panel (admin)
 *   POST /admin/api/notarizations/sync  -> vuelve a consultar en Proof.com las que no han terminado (por si faltó un webhook)
 *   POST /admin/api/notarizations/:id/proof -> estado en vivo en Proof.com + enlace de acceso del cliente (no se guarda)
 *   POST /api/t                         -> beacon de visita (público, sin cookies) para las estadísticas
 *   GET  /uploads/:id               -> sirve un archivo guardado en la base de datos (documento/firma)
 *
 *   -- Acceso del panel de notario (/notario) --
 *   POST /api/notary/login             -> entra con el código de acceso compartido (NOTARY_ACCESS_CODE)
 *   POST /api/notary/logout            -> cierra la sesión de notario
 *   GET  /api/notary/me                -> si hay una sesión de notario activa
 *   GET  /api/queue                    -> cola de firmantes en espera (requiere sesión de notario)
 *   POST /api/sessions/:id/claim       -> un notario toma una sesión de la cola (requiere sesión de notario)
 *
 *   -- Cuentas de cliente (perfil, sin contraseña — enlace mágico por correo) --
 *   GET  /cuenta                       -> panel del cliente (login si no hay sesión, perfil si la hay)
 *   POST /api/auth/request-link        -> pide un enlace mágico de acceso para un correo
 *   GET  /auth/verify?token=...        -> valida el enlace, crea/encuentra al cliente, abre sesión (cookie httpOnly)
 *   GET  /api/auth/me                  -> quién es el cliente autenticado (o authenticated:false)
 *   POST /api/auth/logout              -> cierra la sesión del cliente
 *   GET  /api/cuenta/nucleo            -> datos "núcleo" guardados del cliente (para prellenar documentos futuros)
 *   PUT  /api/cuenta/nucleo            -> guarda/actualiza el núcleo del cliente
 *   GET  /api/cuenta/documentos        -> historial de documentos del cliente (por coincidencia de correo)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const proofRon = require('./integrations/proof');
const { renderPdf } = require('./lib/pdf');
const docTemplates = require('./lib/documentTemplates');
const { translateFields } = require('./lib/translate');
const db = require('./lib/db');
const nameLib = require('./lib/names');
const phoneLib = require('./lib/phone');

const PORT = process.env.PORT || 8080;
// Ruta del panel de notario (ver "Rutas de páginas" más abajo).
const NOTARY_PANEL_PATH = (() => {
  const raw = String(process.env.NOTARY_PANEL_PATH || '').trim().replace(/\/+$/, '');
  if (!raw) return '/notario';
  return raw.startsWith('/') ? raw : `/${raw}`;
})();
const DATA_DIR = path.join(__dirname, 'data');
// notaries.json sigue siendo un archivo estático dentro del repo (config
// editada a mano por el equipo, no datos generados por usuarios en runtime),
// así que no necesita vivir en la base de datos — se redeploya con el código.
const NOTARIES_FILE = path.join(DATA_DIR, 'notaries.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}
function loadNotaries() {
  const d = readJSON(NOTARIES_FILE);
  return Array.isArray(d.notaries) ? d.notaries : [];
}

function sanitizeNucleo(body) {
  const clamp = (v, max) => String(v == null ? '' : v).slice(0, max);
  const familiares = Array.isArray(body.familiares)
    ? body.familiares.slice(0, 20).map((f) => ({
        nombre: clamp(f && f.nombre, 120),
        parentesco: clamp(f && f.parentesco, 60),
        fechaNacimiento: clamp(f && f.fechaNacimiento, 20),
      }))
    : [];
  return {
    nombreCompleto: clamp(body.nombreCompleto, 160),
    telefono: clamp(body.telefono, 40),
    direccion: clamp(body.direccion, 240),
    ciudad: clamp(body.ciudad, 80),
    estado: clamp(body.estado, 80),
    codigoPostal: clamp(body.codigoPostal, 12),
    familiares,
    notas: clamp(body.notas, 1000),
  };
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const k = pair.slice(0, idx).trim();
    if (!k) return;
    try { out[k] = decodeURIComponent(pair.slice(idx + 1).trim()); } catch { /* cookie corrupta, se ignora */ }
  });
  return out;
}
function isHttps(req) {
  return (req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
}
// El header Host (y x-forwarded-proto) los manda el cliente y no son de
// fiar para construir URLs que luego se usan para cosas sensibles: el
// enlace mágico de acceso, el redirectUrl que ve Square, la URL pública del
// documento que se le manda a Proof.com, o a dónde apunta el webhook que se
// registra en la cuenta de Proof.com. Si alguien manda un Host falsificado
// (p. ej. "evil.com"), esas URLs podrían apuntar a un dominio que no es
// firmaza.com. Con PUBLIC_ORIGIN configurado (recomendado:
// "https://firmaza.com") se usa siempre ese valor fijo; solo si no está
// configurada se cae de vuelta al header Host, igual que antes.
function trustedOrigin(req) {
  const configured = (process.env.PUBLIC_ORIGIN || '').trim().replace(/\/$/, '');
  if (configured) return configured;
  return `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
}
// IP real del cliente detrás del proxy de Render. Render añade la IP real
// del visitante como el ÚLTIMO salto de X-Forwarded-For (el salto que
// agrega el propio proxy de Render, en el que sí se puede confiar) — el
// PRIMER salto es el que manda el cliente en su petición original, y
// cualquiera puede falsificarlo (curl -H "X-Forwarded-For: 1.2.3.4" ...).
// El código anterior leía el primer salto tanto para el límite de intentos
// de login de notario como para el registro de auditoría de la firma: en
// ambos casos un atacante podía escribir ahí lo que quisiera, lo que
// permitía saltarse el límite de fuerza bruta (cada intento con una IP
// falsa distinta cuenta como "nueva") y falsificar la IP que queda
// registrada como prueba de quién firmó.
function trustedClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const hops = String(xff).split(',').map((h) => h.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1];
  }
  return req.socket.remoteAddress || 'desconocido';
}
// Comparación de secretos en tiempo constante — evita filtrar por timing
// cuántos caracteres iniciales coinciden (como sí hace `!==` con strings).
function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}
// Límite simple de intentos por IP para el login de notario — sin esto,
// cualquiera podía probar códigos de NOTARY_ACCESS_CODE sin freno alguno
// (es un solo código compartido, así que fuerza bruta es más viable que con
// una contraseña individual). En memoria: se reinicia si el proceso
// reinicia, suficiente para frenar automatización básica.
const notaryLoginAttempts = new Map();
function isNotaryLoginRateLimited(req) {
  const ip = trustedClientIp(req);
  const now = Date.now();
  const windowMs = 10 * 60 * 1000; // 10 minutos
  const entry = notaryLoginAttempts.get(ip);
  if (!entry || now - entry.windowStart > windowMs) {
    notaryLoginAttempts.set(ip, { windowStart: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > 20;
}
// Limpieza periódica para no acumular entradas indefinidamente.
setInterval(() => {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  for (const [ip, entry] of notaryLoginAttempts.entries()) {
    if (now - entry.windowStart > windowMs) notaryLoginAttempts.delete(ip);
  }
}, 5 * 60 * 1000).unref();

// Catálogo de precios del lado del servidor — el monto y la descripción del
// cargo en Square NUNCA deben venir del cliente (antes /checkout confiaba
// ciegamente en body.amount/body.description: cualquiera podía mandar
// amount:0.01 y "pagar" un centavo por una notarización). El único producto
// que hoy realmente se cobra desde el flujo de /app es la notarización
// online ($39, ver public/index.html #precios); se deja como catálogo (en
// vez de una sola constante) para poder agregar sellos/testigos
// adicionales el día que el checkout los soporte, sin reabrir este hueco.
//
// Precio base $39 (antes $25 — ese precio igualaba exactamente el costo
// mayorista que cobra Proof.com por sesión vía Notarize Network, así que
// cada transacción perdía dinero después de las comisiones de Square; ver
// conversación con Ricardo sobre estrategia de precios). Los extras de
// firmante/sello ($10/$15) también igualaban el costo mayorista de Proof.com
// (additional signer $10, additional seal $15) sin ningún margen — se suben
// a $15/$25 con el mismo margen proporcional que el precio base.
const PRICE_CATALOG = {
  primer_sello: { amountCents: 3900, description: 'Notarización online — Firmaza' },
  // Mismos precios que public/index.html #precios. Cada firmante adicional
  // (p. ej. el otro padre/madre en el permiso de viaje) paga su firma y su
  // propio sello: $15 + $25 = $40 más.
  firmante_adicional: { amountCents: 1500, description: 'Firmante adicional' },
  sello_adicional: { amountCents: 2500, description: 'Sello notarial adicional' },
};
const DEFAULT_PRICE_ITEM = 'primer_sello';

/** Precio de una sesión, calculado SOLO del lado del servidor a partir del
 * documento guardado (nunca de lo que mande el navegador). */
function priceForSession(s) {
  const base = PRICE_CATALOG[DEFAULT_PRICE_ITEM];
  const extras = s.document && s.document.preparedByFirmaza
    ? docTemplates.additionalSigners(s.document.templateId, s.document.inputs).length
    : 0;
  const extraCents = extras * (PRICE_CATALOG.firmante_adicional.amountCents + PRICE_CATALOG.sello_adicional.amountCents);
  return {
    amountCents: base.amountCents + extraCents,
    extraSigners: extras,
    description: extras
      ? `${base.description} + ${extras} firmante(s) y sello(s) adicional(es)`
      : base.description,
  };
}

// ---------------------------------------------------------------------------
// Programa de referidos (influencers)
// ---------------------------------------------------------------------------
// Cada influencer tiene un código (p. ej. MARIA5). El cliente que lo usa
// recibe $5 de descuento, y el influencer gana $5 de comisión, que Firmaza
// le paga a mano en los primeros 5 días del mes siguiente (reporte en
// /admin/referidos).
// Reglas (decididas con Ricardo):
// - La comisión solo se "gana" cuando la notarización se COMPLETA con un
//   pago real de Square y sin reembolso (ver markReferralEarned). Un pago
//   reembolsado o una notarización rechazada no genera comisión.
// - El descuento es solo una vez por correo (primera notarización pagada con
//   código) — ver db.emailAlreadyUsedReferral.
// - Un influencer no puede usar su propio código (mismo correo).
// Igual que PRICE_CATALOG: los montos viven aquí, nunca vienen del cliente.
const REFERRAL_DISCOUNT_CENTS = 500;
const REFERRAL_COMMISSION_CENTS = 500;
const REFERRAL_CODE_RE = /^[A-Z0-9_-]{3,20}$/;

function normalizeReferralCode(raw) {
  return String(raw || '').trim().toUpperCase();
}

/** Monto final a cobrar: precio de la sesión menos el descuento de referido
 * (si hay uno aplicado). Se usa SOLO en /checkout. */
function chargeForSession(s) {
  const item = priceForSession(s);
  const discountCents = s.referral?.discountCents || 0;
  return {
    ...item,
    subtotalCents: item.amountCents,
    discountCents,
    amountCents: Math.max(item.amountCents - discountCents, 100),
    description: discountCents ? `${item.description} (código ${s.referral.code})` : item.description,
  };
}

/** Revisa si un código se puede usar en esta sesión. Devuelve
 * { ok: true, code } o { ok: false, error }. */
async function validateReferralForSession(s, rawCode) {
  const codeStr = normalizeReferralCode(rawCode);
  if (!REFERRAL_CODE_RE.test(codeStr)) return { ok: false, error: 'Código no válido.' };
  const code = await db.getReferralCode(codeStr);
  if (!code || !code.active) return { ok: false, error: 'Ese código no existe o ya no está activo.' };
  if (!s.email) return { ok: false, error: 'Primero escribe tu correo en el primer paso.' };
  if (code.influencerEmail && code.influencerEmail.toLowerCase() === s.email.toLowerCase()) {
    return { ok: false, error: 'No puedes usar tu propio código.' };
  }
  if (await db.emailAlreadyUsedReferral(s.email, s.id)) {
    return { ok: false, error: 'El descuento con código es solo para tu primera notarización.' };
  }
  return { ok: true, code };
}

/** Marca la comisión como ganada cuando la notarización queda completada.
 * Segura de llamar varias veces (solo marca la primera). */
function markReferralEarned(s) {
  if (!s.referral || s.referral.earnedAt) return;
  if (s.payment?.mode !== 'square' || !s.payment?.paidAt || s.payment?.refund) return;
  s.referral.earnedAt = new Date().toISOString();
  s.history.push({ event: 'comision_referido_ganada', at: s.referral.earnedAt, code: s.referral.code });
}

// ---------------------------------------------------------------------------
// Acceso de administrador (página /admin/referidos) con enlace al correo —
// sin contraseña, igual que las cuentas de cliente. Solo los correos de
// ADMIN_EMAILS (separados por coma) pueden entrar; si la variable no existe,
// se usa contacto@firmaza.com. El enlace dura 15 minutos y la sesión 12
// horas. Las rutas /admin/api/* siguen aceptando también el encabezado
// x-admin-secret (ADMIN_SECRET) para uso técnico.
// ---------------------------------------------------------------------------
const ADMIN_COOKIE = 'firmaza_admin';
const ADMIN_SESSION_SECONDS = 12 * 60 * 60;
const ADMIN_SESSION_CLIENT_ID = '__admin__';
function adminEmails() {
  const raw = process.env.ADMIN_EMAILS || 'contacto@firmaza.com';
  return raw.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}
function adminCookieHeader(req, token, maxAgeSeconds) {
  const parts = [`${ADMIN_COOKIE}=${token}`, 'HttpOnly', 'Path=/admin', `Max-Age=${maxAgeSeconds}`, 'SameSite=Lax'];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}
async function getAdminFromRequest(req) {
  const token = parseCookies(req)[ADMIN_COOKIE];
  if (!token) return null;
  const ls = await db.getLoginSession(token);
  if (!ls || ls.clientId !== ADMIN_SESSION_CLIENT_ID) return null;
  if (!adminEmails().includes(String(ls.email).toLowerCase())) return null;
  return { email: ls.email };
}
async function isAdminRequest(req) {
  const adminSecret = process.env.ADMIN_SECRET;
  const provided = req.headers['x-admin-secret'];
  if (adminSecret && provided && timingSafeStringEqual(provided, adminSecret)) return true;
  return !!(await getAdminFromRequest(req));
}

// ---------------------------------------------------------------------------
// Estadísticas del sitio (visitas y rendimiento) — sin cookies ni Google
// Analytics. Cada página pública manda un "beacon" a POST /api/t al cargar,
// con la ruta, el origen y el tiempo de carga. El visitante se identifica
// con un hash diario (IP + navegador + fecha + sal), que no se puede
// revertir y cambia cada día. Se ve en /admin/referidos → Resumen.
// ---------------------------------------------------------------------------
const SERVER_STARTED_AT = Date.now();
const BOT_UA_RE = /bot|crawl|spider|slurp|facebookexternalhit|preview|headless|lighthouse|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch/i;
function statsVisitorHash(req) {
  const ip = String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '').trim();
  const ua = String(req.headers['user-agent'] || '');
  const day = new Date().toISOString().slice(0, 10);
  const salt = process.env.STATS_SALT || process.env.ADMIN_SECRET || 'firmaza-stats';
  return crypto.createHash('sha256').update(`${salt}|${day}|${ip}|${ua}`).digest('hex').slice(0, 24);
}
function statsDevice(ua) {
  if (/iPad|Tablet/i.test(ua)) return 'Tablet';
  if (/Mobi|Android|iPhone/i.test(ua)) return 'Celular';
  return 'Computadora';
}
function statsMs(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= 120000 ? n : null;
}

const SESSION_COOKIE = 'firmaza_session';
function sessionCookieHeader(req, token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'SameSite=Lax',
  ];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

// Devuelve el cliente autenticado a partir de la cookie de sesión, o null.
async function getClientFromRequest(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const ls = await db.getLoginSession(token);
  if (!ls) return null;
  return db.getClientByEmail(ls.email);
}

// ---------------------------------------------------------------------------
// Dueño de una sesión de notarización (/api/sessions/:id/*). Antes, conocer
// el id de una sesión (64 bits al azar — infactible de adivinar a ciegas,
// pero sí filtrable por otros medios: el historial del navegador en un
// equipo compartido, una captura de pantalla, un salto de referrer) bastaba
// para hacer CUALQUIER cosa con ella sin haberla creado: leer los datos del
// firmante, reemplazar el documento, forzar /confirm-payment, disparar
// /notarize. La sesión no necesita cuenta (Firmaza permite notarizar sin
// registrarse), así que no se puede exigir aquí el login de cliente — en su
// lugar, el propio servidor le da al navegador que CREA la sesión una
// cookie httpOnly con un token al azar (independiente por sesión, nunca
// viaja en el cuerpo JSON de ninguna respuesta — ver la nota en
// lib/db.js#getSessionOwnerToken), scoped con Path a esa sesión específica.
// Cualquier sub-ruta que muta la sesión exige que esa cookie coincida con
// lo que el servidor guardó.
const SESSION_OWNER_COOKIE_PREFIX = 'firmaza_sowner_';
const SESSION_OWNER_MAX_AGE = 60 * 60 * 24 * 3; // 3 días: de sobra para completar el trámite o retomarlo, sin dejar la cookie viva para siempre.
function sessionOwnerCookieName(id) {
  return `${SESSION_OWNER_COOKIE_PREFIX}${id}`;
}
function sessionOwnerCookieHeader(req, id, token) {
  const parts = [
    `${sessionOwnerCookieName(id)}=${token}`,
    'HttpOnly',
    `Path=/api/sessions/${id}`,
    `Max-Age=${SESSION_OWNER_MAX_AGE}`,
    'SameSite=Lax',
  ];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}
// Sesiones creadas ANTES de este arreglo no tienen owner_token guardado
// (columna nueva, nula en filas viejas) — ahí se deja pasar sin exigir la
// cookie, para no dejar a alguien a mitad de su trámite sin poder
// continuar justo en el momento del despliegue. Toda sesión NUEVA desde
// ahora sí queda protegida.
async function verifySessionOwnership(req, id) {
  const expected = await db.getSessionOwnerToken(id);
  if (!expected) return true;
  const cookies = parseCookies(req);
  const provided = cookies[sessionOwnerCookieName(id)];
  return !!provided && timingSafeStringEqual(provided, expected);
}

// ---------------------------------------------------------------------------
// Acceso del panel de notario (/notario). Antes de esto, /api/queue y
// /api/sessions/:id/claim no tenían ningún control de acceso: cualquiera que
// visitara /notario (o llamara a esas rutas directo) podía ver la cola
// completa de firmantes en espera (nombre, correo, tipo/últimos 4 dígitos de
// identificación, nombre del documento) y "tomar" cualquier sesión, sin
// verificar que fuera realmente un notario autorizado de Firmaza.
//
// No hay todavía cuentas individuales de notario (eso sería una cuenta por
// notario, con su propia contraseña/enlace mágico), así que por ahora se usa
// un solo código de acceso compartido (NOTARY_ACCESS_CODE) que el equipo le
// da a cada notario autorizado. Si esa variable de entorno no está
// configurada, el acceso queda cerrado para todos (fail closed) — es más
// seguro que dejarlo abierto por accidente en producción.
const NOTARY_COOKIE = 'firmaza_notary';
const NOTARY_SESSION_MS = 12 * 60 * 60 * 1000; // 12 horas
function signNotaryToken(expiresAt) {
  const secret = process.env.NOTARY_ACCESS_CODE || '';
  return crypto.createHmac('sha256', secret).update(`notary:${expiresAt}`).digest('hex');
}
function notaryCookieHeader(req, token, maxAgeSeconds) {
  const parts = [`${NOTARY_COOKIE}=${token}`, 'HttpOnly', 'Path=/', `Max-Age=${maxAgeSeconds}`, 'SameSite=Lax'];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}
function isNotaryAuthenticated(req) {
  const secret = process.env.NOTARY_ACCESS_CODE;
  if (!secret) return false;
  const cookies = parseCookies(req);
  const raw = cookies[NOTARY_COOKIE] || '';
  const [expiresAtStr, sig] = raw.split('.');
  const expiresAt = Number(expiresAtStr);
  if (!expiresAt || Date.now() > expiresAt || !sig) return false;
  const expected = signNotaryToken(expiresAt);
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Envío de correo — enlace mágico de acceso. REST directo (sin SDK) contra
// Resend (resend.com). Sin RESEND_API_KEY configurada, el enlace se imprime
// en la consola del servidor y se devuelve en la respuesta (modo demo), para
// poder probar el flujo completo sin cuenta de correo transaccional todavía.
// ---------------------------------------------------------------------------
function magicLinkEmailHtml(link) {
  // Tabla + estilos inline a propósito: así se ve consistente en Gmail,
  // Outlook, Apple Mail, etc. (el CSS externo del sitio no aplica aquí).
  // Paleta y tipografía calcadas de public/css/style.css.
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tu enlace de acceso — Firmaza</title>
</head>
<body style="margin:0;padding:0;background:#f2e9dc;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">Tu enlace para entrar a tu cuenta de Firmaza — válido por 15 minutos.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2e9dc;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fffdf9;border-radius:16px;overflow:hidden;box-shadow:0 2px 10px rgba(28,25,23,.08);">

          <!-- Encabezado -->
          <tr>
            <td style="background:#0f3d3e;padding:28px 32px;border-bottom:3px solid #f0a93a;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding-right:9px;">
                    <div style="width:11px;height:11px;border-radius:50%;background:#e8583a;font-size:0;line-height:0;">&nbsp;</div>
                  </td>
                  <td>
                    <span style="font-family:Georgia,'Iowan Old Style',serif;font-weight:700;font-size:21px;color:#ffffff;letter-spacing:.2px;">Firmaza</span>
                  </td>
                </tr>
              </table>
              <div style="font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:12.5px;color:#c9ddda;margin-top:4px;">Notarios de confianza, en tu idioma</div>
            </td>
          </tr>

          <!-- Cuerpo -->
          <tr>
            <td style="padding:40px 36px 32px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;">
              <h1 style="margin:0 0 14px;font-family:Georgia,'Iowan Old Style',serif;font-weight:700;font-size:24px;line-height:1.3;color:#1c1917;">Tu enlace de acceso</h1>
              <p style="margin:0 0 28px;font-size:15.5px;line-height:1.6;color:#4a4440;">Pediste entrar a tu cuenta de Firmaza. Da clic en el botón para continuar — no necesitas contraseña.</p>

              <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 28px;">
                <tr>
                  <td style="border-radius:999px;background:#e8583a;">
                    <a href="${link}" style="display:inline-block;padding:14px 34px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-weight:700;font-size:15.5px;color:#ffffff;text-decoration:none;border-radius:999px;">Entrar a mi cuenta →</a>
                  </td>
                </tr>
              </table>

              <p style="margin:0 0 4px;font-size:13px;color:#9a9188;">¿El botón no funciona? Copia y pega este enlace en tu navegador:</p>
              <p style="margin:0 0 28px;font-size:12.5px;color:#155e5f;word-break:break-all;">${link}</p>

              <div style="border-top:1px solid #ece3d8;padding-top:18px;">
                <p style="margin:0;font-size:13px;line-height:1.6;color:#9a9188;">Este enlace expira en 15 minutos y solo funciona una vez. Si tú no lo pediste, puedes ignorar este correo — tu cuenta sigue segura.</p>
              </div>
            </td>
          </tr>

          <!-- Pie -->
          <tr>
            <td style="background:#0f3d3e;padding:20px 32px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;text-align:center;">
              <p style="margin:0;font-size:12.5px;color:#9fc2bd;">Firmaza · Notarios de confianza, en tu idioma</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function magicLinkEmailText(link) {
  return `Tu enlace de acceso — Firmaza\n\nPediste entrar a tu cuenta de Firmaza. Abre este enlace para continuar (no necesitas contraseña):\n\n${link}\n\nEste enlace expira en 15 minutos y solo funciona una vez. Si tú no lo pediste, puedes ignorar este correo.\n\n— Firmaza, notarios de confianza en tu idioma`;
}

async function sendMagicLinkEmail(email, link) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[DEMO] Enlace mágico para ${email}: ${link}`);
    return { demo: true };
  }
  const from = process.env.EMAIL_FROM || 'Firmaza <onboarding@resend.dev>';
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: email,
      subject: 'Tu enlace para entrar a Firmaza',
      html: magicLinkEmailHtml(link),
      text: magicLinkEmailText(link),
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`No se pudo enviar el correo (${resp.status}): ${errText}`);
  }
  return { demo: false };
}

// Señalización WebRTC en memoria: { roomId: [ {from, type, payload, ts}, ... ] }
// (No necesita persistencia real — son mensajes efímeros de una llamada en
// curso, no datos que deban sobrevivir un reinicio del servidor.)
// Object.create(null) en vez de {} para que una room llamada "constructor"
// o "__proto__" (el nombre viene del regex de la ruta, cualquiera lo elige)
// no choque con el prototipo de Object.
const rtcRooms = Object.create(null);
const RTC_ROOM_TTL_MS = 30 * 60 * 1000; // 30 minutos sin actividad -> se limpia
const RTC_MAX_ROOMS = 500; // tope simple contra quien cree miles de rooms vacías
// Antes una room, una vez creada, nunca se borraba y su arreglo de mensajes
// crecía sin límite hasta 200 (el .shift() de más abajo) pero el número de
// ROOMS en sí no tenía tope — cualquiera podía golpear /api/rtc/:room/signal
// con miles de nombres de room distintos y quedarse ahí para siempre en
// memoria. Esto limpia rooms inactivas y pone un tope duro al total.
setInterval(() => {
  const now = Date.now();
  for (const room of Object.keys(rtcRooms)) {
    const msgs = rtcRooms[room];
    const lastTs = msgs.length ? msgs[msgs.length - 1].ts : 0;
    if (now - lastTs > RTC_ROOM_TTL_MS) delete rtcRooms[room];
  }
}, 5 * 60 * 1000).unref();

function send(res, status, body, headers = {}) {
  const isJSON = typeof body === 'object';
  const payload = isJSON ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': isJSON ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    ...headers,
  });
  res.end(payload);
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 5 * 1024 * 1024) { reject(new Error('PAYLOAD_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 25 * 1024 * 1024) { // 25MB cap por request
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// Una vez que una sesión ya se pagó (o ya se mandó a notarizar), el
// documento que se va a notarizar no debe poder cambiarse por debajo —
// antes /upload y /prepare-document no revisaban el estado de la sesión en
// absoluto, así que alguien podía pagar por notarizar un documento y luego,
// antes de que el notario lo revisara, reemplazarlo por otro distinto.
function documentLocked(s) {
  return Boolean(s.payment?.paidAt || s.proof?.transactionId || s.status === 'notarizacion_completada');
}

// Guarda el nombre del firmante en la sesión. El cliente nuevo manda
// body.signerNameParts ({first, middle, last}); un cliente viejo solo manda
// body.signerName (texto libre). Devuelve un mensaje de error (para un 400) o null.
function applySignerName(s, body) {
  if (body.signerNameParts != null) {
    const parts = nameLib.normalizeNameParts(body.signerNameParts);
    const error = nameLib.validateNameParts(parts);
    if (error) return error;
    s.signerNameParts = parts;
    s.signerName = nameLib.joinNameParts(parts);
  } else if (body.signerName) {
    const name = String(body.signerName).slice(0, MAX_FIELD_LENGTH);
    if (name !== s.signerName) s.signerNameParts = null;
    s.signerName = name;
  }
  return null;
}

// Teléfono / WhatsApp del firmante (paso 0 de /app, junto al nombre y el
// correo). Se guarda en formato internacional (+18165551234) y se le pasa a
// Proof.com. Del lado del servidor es opcional para no romperle el flujo a
// quien tenga abierta una versión vieja de /app; el formulario lo exige.
function applySignerPhone(s, body) {
  if (body.phone == null || String(body.phone).trim() === '') return null;
  const { e164, error } = phoneLib.normalizePhone(body.phoneCountry, body.phone);
  if (error) return error;
  s.phone = e164;
  return null;
}

// Idioma del firmante para la notarización ('es' | 'en'): decide el idioma
// del correo de Proof, la nota para el notario y los mensajes de seguimiento.
function applySignerLanguage(s, body) {
  if (body.language === 'en' || body.language === 'es') s.language = body.language;
}

// Tope de longitud por campo para lo que termina convertido en PDF — el
// límite global de 25MB por request (ver readBody) no evita que un solo
// campo de texto (p. ej. el cuerpo de una carta personalizada) traiga
// varios megabytes de texto, lo que puede hacer que renderPdf() tarde
// mucho o genere un PDF enorme. 20,000 caracteres es generoso para
// cualquier carta o campo real de una plantilla.
const MAX_FIELD_LENGTH = 20000;
function fieldsWithinLimit(values) {
  for (const [key, value] of Object.entries(values || {})) {
    if (typeof value === 'string' && value.length > MAX_FIELD_LENGTH) {
      return `El campo "${key}" es demasiado largo (máximo ${MAX_FIELD_LENGTH} caracteres).`;
    }
  }
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  // Sin esto, los PDF (incluidos los que genera lib/pdf.js) se servían como
  // application/octet-stream y el navegador los descargaba en vez de
  // mostrarlos dentro del <iframe> de vista previa del documento.
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

// Contenido programado (para publicar guías en una fecha futura sin volver
// a subir archivos):
//  - Un archivo con <!--publish-at:2026-10-08T14:00:00Z--> responde 404
//    hasta esa fecha.
//  - Un bloque <!--pub:2026-10-08T14:00:00Z--> ... <!--/pub--> dentro de
//    HTML, XML o TXT se oculta hasta esa fecha. Después se muestra y se
//    quitan las marcas.
function applySchedule(text, now = Date.now()) {
  const gate = text.match(/<!--publish-at:([^>]+?)-->/);
  if (gate && now < Date.parse(gate[1])) return null;
  return text
    .replace(/<!--publish-at:[^>]+?-->\n?/g, '')
    .replace(/<!--pub:([^>]+?)-->([\s\S]*?)<!--\/pub-->\n?/g,
      (m, when, inner) => (now < Date.parse(when) ? '' : inner));
}

function serveStatic(req, res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) return send(res, 404, { error: 'No encontrado' });
    const ext = path.extname(filePath);
    if (ext === '.html' || ext === '.xml' || ext === '.txt') {
      const text = data.toString('utf8');
      if (text.includes('<!--pub') ) {
        const out = applySchedule(text);
        if (out === null) return send(res, 404, { error: 'Página no encontrada' });
        data = Buffer.from(out, 'utf8');
      }
    }
    // Caché del navegador: imágenes y fuentes por 30 días; CSS/JS siempre se
    // revalidan con ETag (un max-age de 1 hora hacía que los navegadores
    // siguieran corriendo el app.js viejo tras un deploy, lo que rompía el
    // regreso post-pago desde Square); HTML sin caché.
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (['.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff', '.woff2'].includes(ext)) {
      headers['Cache-Control'] = 'public, max-age=2592000';
    } else if (ext === '.css' || ext === '.js') {
      const etag = '"' + crypto.createHash('sha1').update(data).digest('base64url') + '"';
      headers['Cache-Control'] = 'no-cache';
      headers['ETag'] = etag;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers);
        return res.end();
      }
    }
    res.writeHead(200, headers);
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// Integración de pagos — Square (Payment Links API), REST directo sin SDK.
// Requiere una cuenta de Square (developer.squareup.com) con Access Token y
// Location ID. Sin esas variables, el checkout queda en modo demo.
// Docs: https://developer.squareup.com/docs/checkout-api/overview
// ---------------------------------------------------------------------------
// Host de la API de Square según el ambiente configurado — antes esta misma
// línea (SQUARE_ENV === 'production' ? ... : ...) estaba repetida en cada
// función que llamaba a Square; con el reembolso automático se iba a repetir
// una cuarta vez, así que se saca a una sola función.
function squareApiHost() {
  return process.env.SQUARE_ENV === 'production' ? 'connect.squareup.com' : 'connect.squareupsandbox.com';
}

async function createSquarePaymentLink({ amountCents, description, redirectUrl }) {
  const token = process.env.SQUARE_ACCESS_TOKEN;
  const locationId = process.env.SQUARE_LOCATION_ID;
  if (!token || !locationId) return { demo: true };

  const env = squareApiHost();
  const resp = await fetch(`https://${env}/v2/online-checkout/payment-links`, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Square-Version': '2024-08-21',
    },
    body: JSON.stringify({
      idempotency_key: crypto.randomUUID(),
      quick_pay: {
        name: description,
        price_money: { amount: amountCents, currency: 'USD' },
        location_id: locationId,
      },
      checkout_options: { redirect_url: redirectUrl },
    }),
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.errors?.[0]?.detail || 'Error de Square');
  return { demo: false, url: json.payment_link.url, id: json.payment_link.id, orderId: json.payment_link.order_id };
}

// Verifica contra la propia API de Square (Orders API) que una orden
// realmente se pagó, en vez de confiar en que el navegador del firmante
// volvió a /pagar-exito/:id — ese regreso lo puede simular cualquiera con
// una petición POST directa a /confirm-payment, sin haber pagado nada. Un
// pedido queda en state "COMPLETED" solo cuando Square registró el pago
// completo; "OPEN" significa que todavía no se ha pagado.
// Docs: https://developer.squareup.com/reference/square/orders-api/retrieve-order
// Las órdenes de Square creadas por un Payment Link se quedan en estado OPEN
// (pestaña "Activas" del dashboard) aunque estén totalmente pagadas, por lo que
// exigir COMPLETED nunca detectaba pagos reales. Se considera pagada una orden
// COMPLETED, o una OPEN cuyos tenders capturados cubren el total y sin saldo pendiente.
function squareOrderIsPaid(order) {
  if (!order) return false;
  if (order.state === 'COMPLETED') return true;
  if (order.state !== 'OPEN') return false;
  const totalCents = order.total_money?.amount;
  if (!(totalCents > 0)) return false;
  const tenders = order.tenders || [];
  if (!tenders.length) return false;
  const tenderedCents = tenders.reduce((sum, t) => {
    const cardStatus = t.card_details?.status;
    const counts = !cardStatus || cardStatus === 'CAPTURED';
    return sum + (counts ? (t.amount_money?.amount || 0) : 0);
  }, 0);
  const dueCents = order.net_amount_due_money?.amount;
  return tenderedCents >= totalCents && (dueCents == null || dueCents === 0);
}

async function verifySquareOrderPaid(orderId, expectedAmountCents) {
  const token = process.env.SQUARE_ACCESS_TOKEN;
  if (!token || !orderId) return { paid: false, reason: 'sin_order_id' };
  const env = squareApiHost();
  const resp = await fetch(`https://${env}/v2/orders/${orderId}`, {
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2024-08-21' },
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.errors?.[0]?.detail || 'Error consultando la orden en Square');
  const order = json.order;
  const paid = squareOrderIsPaid(order);
  // Chequeo adicional de monto: la orden la creamos nosotros con un monto
  // fijo, así que esto es más una red de seguridad que una necesidad, pero
  // evita confiar ciegamente si algún día el monto se vuelve variable.
  const amountOk = !expectedAmountCents || order?.total_money?.amount === expectedAmountCents;
  return { paid: paid && amountOk, state: order?.state, order };
}

// El Refunds API de Square pide un payment_id, no un order_id — hay que
// sacarlo de order.tenders (lo que se usó para pagar la orden). Cada tender
// trae `payment_id` (poblado cuando se pagó vía la API de Payments v2, que es
// como cobra el checkout de Payment Links que usa createSquarePaymentLink) y
// también `id` (el id propio del tender, que en tenders más viejos coincide
// con el id del pago) — se prueban ambos por si acaso, empezando por el más
// específico.
function extractSquarePaymentId(order) {
  const tender = order?.tenders?.[0];
  return tender?.payment_id || tender?.id || null;
}

// Reembolsa (total o parcial) un pago ya confirmado de Square.
// Docs: https://developer.squareup.com/reference/square/refunds-api/refund-payment
// `idempotencyKey` debe ser estable por reembolso (no aleatorio) para que,
// si esta función se llama dos veces para el mismo caso (reintento de red,
// el webhook de Proof.com llegando más de una vez, etc.), Square reconozca
// la segunda llamada como la MISMA solicitud en vez de cobrar... perdón,
// devolver el dinero dos veces.
async function refundSquarePayment({ paymentId, amountCents, reason, idempotencyKey }) {
  const token = process.env.SQUARE_ACCESS_TOKEN;
  if (!token) return { demo: true };
  if (!paymentId) throw new Error('Falta el payment_id de Square para poder reembolsar.');
  const env = squareApiHost();
  const resp = await fetch(`https://${env}/v2/refunds`, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Square-Version': '2024-08-21',
    },
    body: JSON.stringify({
      idempotency_key: idempotencyKey,
      payment_id: paymentId,
      amount_money: { amount: amountCents, currency: 'USD' },
      reason: (reason || '').slice(0, 192), // Square limita "reason" a 192 caracteres
    }),
  });
  const json = await resp.json();
  if (!resp.ok) throw new Error(json.errors?.[0]?.detail || 'Error pidiendo el reembolso a Square');
  return { demo: false, refundId: json.refund?.id, status: json.refund?.status };
}

// Texto legible por caso de reembolso automático — se usa tanto en el
// historial de la sesión como en el correo al firmante.
const REFUND_REASONS = {
  declined: 'No fue posible verificar tu identidad con el notario (control de seguridad de Proof.com no superado)',
  expired: 'La sesión de notarización venció sin que llegaras a conectarte con un notario',
  canceled: 'La sesión de notarización fue cancelada',
  admin_manual: 'Reembolso manual solicitado',
};

function refundNotificationEmailHtml({ amount, reasonLabel }) {
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f5f1ea;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f1ea;padding:32px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background:#0f3d3e;padding:24px 32px;">
              <div style="font-family:Georgia,'Iowan Old Style',serif;font-weight:700;font-size:20px;color:#ffffff;">Firmaza</div>
            </td>
          </tr>
          <tr>
            <td style="padding:36px 32px;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;">
              <h1 style="margin:0 0 14px;font-family:Georgia,'Iowan Old Style',serif;font-weight:700;font-size:22px;line-height:1.3;color:#1c1917;">Te devolvimos tu pago</h1>
              <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#4a4440;">No pudimos completar tu notarización, así que te reembolsamos <strong>$${amount.toFixed(2)}</strong> a la misma tarjeta con la que pagaste.</p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#6b6560;">Motivo: ${reasonLabel}.</p>
              <p style="margin:0 0 4px;font-size:13px;line-height:1.6;color:#9a9188;">El reembolso puede tardar de 7 a 10 días hábiles en reflejarse en tu estado de cuenta. Si quieres intentar de nuevo, puedes volver a iniciar el proceso cuando quieras.</p>
            </td>
          </tr>
          <tr>
            <td style="background:#0f3d3e;padding:20px 32px;text-align:center;">
              <p style="margin:0;font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:12.5px;color:#9fc2bd;">Firmaza · Notarios de confianza, en tu idioma</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function refundNotificationEmailText({ amount, reasonLabel }) {
  return `Te devolvimos tu pago — Firmaza\n\nNo pudimos completar tu notarización, así que te reembolsamos $${amount.toFixed(2)} a la misma tarjeta con la que pagaste.\n\nMotivo: ${reasonLabel}.\n\nEl reembolso puede tardar de 7 a 10 días hábiles en reflejarse en tu estado de cuenta. Si quieres intentar de nuevo, puedes volver a iniciar el proceso cuando quieras.\n\n— Firmaza, notarios de confianza en tu idioma`;
}

async function sendRefundNotificationEmail(email, { amount, reasonLabel }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || !email) {
    console.log(`[DEMO] Correo de reembolso para ${email}: $${amount.toFixed(2)} — ${reasonLabel}`);
    return { demo: true };
  }
  const from = process.env.EMAIL_FROM || 'Firmaza <onboarding@resend.dev>';
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: email,
      subject: 'Te devolvimos tu pago — Firmaza',
      html: refundNotificationEmailHtml({ amount, reasonLabel }),
      text: refundNotificationEmailText({ amount, reasonLabel }),
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`No se pudo enviar el correo de reembolso (${resp.status}): ${errText}`);
  }
  return { demo: false };
}

// Punto central del reembolso automático — se llama desde el webhook de
// Proof.com Y desde el polling de /proof-status (por si el webhook nunca
// llega o llega tarde), así que tiene que ser segura de llamar más de una
// vez para la MISMA sesión sin reembolsar dos veces.
//
// Reglas de elegibilidad (a propósito, todas tienen que cumplirse):
// - El pago fue real con Square (mode 'square' con paidAt) — un pago demo no
//   tiene nada que reembolsar.
// - Todavía no se había reembolsado esta sesión (s.payment.refund).
// - Tenemos guardado el payment_id de Square (se captura en /confirm-payment
//   justo después de verificar el pago — ver ahí).
//
// `reasonCode` es una clave de REFUND_REASONS ('declined' | 'expired' |
// 'canceled' | 'admin_manual'), no el string crudo del evento/estado de
// Proof.com, para que el webhook y el polling (que usan formatos de string
// distintos — 'transaction.declined' vs 'declined') se normalicen antes de
// llegar aquí.
async function refundSessionIfEligible(s, reasonCode) {
  if (!s || s.payment?.mode !== 'square' || !s.payment?.paidAt) return null;
  if (s.payment?.refund) return null; // ya reembolsada — no hacer nada de nuevo
  const paymentId = s.payment?.paymentId;
  const reasonLabel = REFUND_REASONS[reasonCode] || REFUND_REASONS.canceled;
  if (!paymentId) {
    // No debería pasar (se guarda en /confirm-payment), pero si pasa hay que
    // dejar rastro claro en vez de fallar en silencio — Ricardo puede
    // reembolsar a mano desde el dashboard de Square usando el orderId.
    s.history.push({ event: 'reembolso_omitido_sin_payment_id', at: new Date().toISOString(), reasonCode });
    console.warn(`Sesión ${s.id}: no se pudo reembolsar automáticamente — falta payment_id (orderId: ${s.payment?.orderId})`);
    return null;
  }
  const amountCents = Math.round((s.payment.amount || 0) * 100);
  try {
    const result = await refundSquarePayment({
      paymentId,
      amountCents,
      reason: reasonLabel,
      idempotencyKey: `refund:${s.id}`, // estable — ver nota en refundSquarePayment
    });
    s.payment.refund = {
      mode: result.demo ? 'demo' : 'square',
      refundId: result.refundId || null,
      status: result.status || null,
      amountCents,
      reasonCode,
      at: new Date().toISOString(),
    };
    s.history.push({ event: 'reembolso_automatico', at: new Date().toISOString(), reasonCode, amount: amountCents / 100 });
    if (s.email) {
      try {
        await sendRefundNotificationEmail(s.email, { amount: amountCents / 100, reasonLabel });
      } catch (emailErr) {
        // El reembolso YA se hizo — que falle el correo de aviso no debe
        // hacer parecer que el reembolso también falló.
        console.error(`Sesión ${s.id}: reembolso hecho pero falló el correo de aviso:`, emailErr.message);
      }
    }
    return s.payment.refund;
  } catch (e) {
    s.history.push({ event: 'reembolso_fallido', at: new Date().toISOString(), reasonCode, error: e.message });
    console.error(`Sesión ${s.id}: falló el reembolso automático:`, e.message);
    return null;
  }
}

// Política de reembolso cuando Proof rechaza (declined) o vence (expired) una
// notarización pagada. Por decisión de Ricardo (dic 2026), primero se contacta
// al cliente para intentar resolverlo (reprogramar, volver a entrar) y solo
// después se decide si se reembolsa — desde el panel /admin/notarizaciones,
// botón "Reembolsar". Los Términos ya permiten "reembolso completo o
// reprogramación, a tu elección" en estos casos. Para volver al reembolso
// automático de antes: AUTO_REFUND=true en las variables de Render.
async function handleRefundableFailure(s, reasonCode) {
  if (process.env.AUTO_REFUND === 'true') return refundSessionIfEligible(s, reasonCode);
  if (s.payment?.mode !== 'square' || !s.payment?.paidAt || s.payment?.refund || s.payment?.refundPending) return null;
  s.payment.refundPending = { reasonCode, at: new Date().toISOString() };
  s.history.push({ event: 'reembolso_en_espera', at: s.payment.refundPending.at, reasonCode });
  return null;
}

// ---------------------------------------------------------------------------
// Estado de la transacción en Proof.com → estado de la sesión en Firmaza
// ---------------------------------------------------------------------------
// 'intento_fallido' = lo que Proof muestra como "Attempted": el firmante
// entró a la videollamada pero no se terminó (se le cayó la conexión, el
// notario la cerró, etc.). Puede volver a entrar con el mismo enlace del
// correo de Proof, así que no es un estado final. Antes Firmaza no tenía este
// estado: el webhook 'transaction.meeting.failed' llegaba pero no cambiaba
// nada y la sesión se quedaba en 'en_reunion_con_notario' para siempre.
const FINAL_STATUSES = new Set(['notarizacion_completada', 'notarizacion_rechazada']);
const FOLLOW_UP_STATUSES = new Set(['intento_fallido', 'notarizacion_rechazada']);

// Aplica lo que devuelve GET /v1/transactions/:id (status + detailed_status).
// No reembolsa — eso lo siguen haciendo solo el webhook y el polling de
// /proof-status (ver refundSessionIfEligible), igual que antes.
function applyProofTransaction(s, tx) {
  if (!tx || !s.proof) return;
  s.proof.status = tx.status || s.proof.status;
  if (tx.detailed_status) s.proof.detailedStatus = tx.detailed_status;
  s.proof.checkedAt = new Date().toISOString();
  if (tx.status === 'completed' || tx.status === 'released' || tx.detailed_status === 'complete') {
    s.status = 'notarizacion_completada';
    markReferralEarned(s);
    return;
  }
  if (FINAL_STATUSES.has(s.status)) return;
  if (tx.detailed_status === 'attempted') s.status = 'intento_fallido';
  else if (tx.detailed_status === 'meeting_in_progress') s.status = 'en_reunion_con_notario';
}

// Se avisa solo cuando la sesión ENTRA a un estado que necesita seguimiento
// (Proof reintenta webhooks y el polling corre cada 5 s: sin esto llegarían
// varios correos por el mismo intento).
function needsFollowUpAlert(before, after) {
  return FOLLOW_UP_STATUSES.has(after) && before !== after;
}

// "ot_je5kkox" (API) → https://business.proof.com/transaction/records/otje5kkox/summary
function proofPortalUrl(transactionId) {
  if (!transactionId) return '';
  return `https://business.proof.com/transaction/records/${encodeURIComponent(String(transactionId).replace('_', ''))}/summary`;
}

function publicOrigin() {
  return String(process.env.PUBLIC_ORIGIN || 'https://firmaza.com').replace(/\/$/, '');
}

const FOLLOW_UP_REASONS = {
  intento_fallido: 'Entró a la videollamada con el notario pero no se completó (en Proof aparece como "Attempted"). Puede volver a entrar con el mismo enlace del correo de Proof.',
  'transaction.declined': 'Proof la rechazó (no pasó el control de identidad o seguridad). NO se le reembolsó: contáctalo primero y, si no se puede resolver, reembolsa desde el panel.',
  'transaction.canceled': 'La transacción se canceló en Proof. NO se le reembolsó: contáctalo primero y, si hace falta, reembolsa desde el panel.',
  'transaction.expired': 'Venció sin que se conectara con un notario. NO se le reembolsó: contáctalo primero y, si no se puede resolver, reembolsa desde el panel.',
  notarizacion_rechazada: 'La notarización no se completó en Proof.',
  sin_avance: 'Pagó y lleva más de 30 minutos sin llegar a la videollamada: lo más probable es que esté atorado en la verificación de identidad de Proof. Escríbele ya.',
  id_fallida: 'Proof no pudo verificar su identidad (preguntas de seguridad o foto de la ID). Escríbele ya para ayudarle.',
};

// Mensaje listo para mandarle al cliente por WhatsApp desde el aviso o el panel.
function followUpWhatsappText(s, reasonKey) {
  const first = (s.signerNameParts && s.signerNameParts.first) || String(s.signerName || '').split(/\s+/)[0] || '';
  if (s.language === 'en') {
    if (reasonKey === 'intento_fallido') {
      return `Hi ${first}, this is Ricardo from Firmaza. I saw you joined the video call with the notary but your notarization wasn't completed. What happened? You can go back in with the "Sign document now" button in the Proof email. Happy to walk you through it right now.`;
    }
    if (reasonKey === 'sin_avance' || reasonKey === 'id_fallida') {
      return `Hi ${first}, this is Ricardo from Firmaza. I saw you started your notarization. Are you having trouble with the ID verification? I can help you right now.`;
    }
    return `Hi ${first}, this is Ricardo from Firmaza. I saw your notarization couldn't be completed. Can I help you finish it?`;
  }
  if (reasonKey === 'sin_avance' || reasonKey === 'id_fallida') {
    return `Hola ${first} 😊 Soy Ricardo, de Firmaza. Vi que empezaste tu notarización. ¿Tienes algún problema con la verificación de tu identificación? Te ayudo ahorita 🙌`;
  }
  if (reasonKey === 'intento_fallido') {
    return `Hola ${first} 😊 Soy Ricardo, de Firmaza. Vi que entraste a la videollamada con el notario pero tu notarización no se completó. ¿Qué pasó? Puedes volver a entrar con el mismo correo de Proof y, antes de iniciar, pulsar "Comunícate con un notario hispanohablante". Si quieres, lo hacemos juntos ahorita 🙌`;
  }
  return `Hola ${first}, soy Ricardo, de Firmaza. Vi que tu notarización no se pudo completar. ¿Te ayudo a terminarla? 🙌`;
}

const escHtml = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Correo a los administradores (ADMIN_EMAILS) cuando una notarización se
// queda a medias, con los datos para contactar al cliente de inmediato.
async function notifyAdminFollowUp(s, reasonKey) {
  const to = adminEmails();
  const reason = FOLLOW_UP_REASONS[reasonKey] || FOLLOW_UP_REASONS.notarizacion_rechazada;
  const phone = s.phone || '';
  const wa = phone ? phoneLib.whatsappLink(phone, followUpWhatsappText(s, reasonKey)) : '';
  const proofUrl = proofPortalUrl(s.proof?.transactionId);
  const panelUrl = `${publicOrigin()}/admin/notarizaciones`;
  const name = s.signerName || s.email || 'Cliente';
  const rows = [
    ['Cliente', escHtml(name)],
    ['Correo', s.email ? `<a href="mailto:${escHtml(s.email)}">${escHtml(s.email)}</a>` : '—'],
    ['Teléfono', phone ? `<a href="tel:${escHtml(phone)}">${escHtml(phoneLib.formatPhone(phone))}</a>${wa ? ` · <a href="${escHtml(wa)}">WhatsApp</a>` : ''}` : 'No lo dejó'],
    ['Documento', escHtml(s.document?.originalName || '—')],
    ['Pago', s.payment?.paidAt ? `$${Number(s.payment.amount || 0).toFixed(2)}` : '—'],
  ];
  const html = `<div style="font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;max-width:560px;color:#1c1917">
  <h2 style="font-family:Georgia,serif;margin:0 0 8px">Notarización por completar: ${escHtml(name)}</h2>
  <p style="margin:0 0 16px;color:#4a4440">${escHtml(reason)}</p>
  <table style="border-collapse:collapse;font-size:15px">${rows.map(([k, v]) => `<tr><td style="padding:5px 14px 5px 0;color:#6b6560">${k}</td><td style="padding:5px 0"><strong>${v}</strong></td></tr>`).join('')}</table>
  <p style="margin:20px 0 0">${wa ? `<a href="${escHtml(wa)}" style="background:#e8583a;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:700">Escribirle por WhatsApp</a> &nbsp; ` : ''}${proofUrl ? `<a href="${escHtml(proofUrl)}">Ver en Proof</a> &nbsp; ` : ''}<a href="${escHtml(panelUrl)}">Abrir panel</a></p>
</div>`;
  const text = `Notarización por completar: ${name}\n${reason}\n\nCorreo: ${s.email || '—'}\nTeléfono: ${phone ? phoneLib.formatPhone(phone) : 'No lo dejó'}${wa ? `\nWhatsApp: ${wa}` : ''}\nDocumento: ${s.document?.originalName || '—'}\n${proofUrl ? `Proof: ${proofUrl}\n` : ''}Panel: ${panelUrl}`;

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || !to.length) {
    console.log(`[DEMO] Aviso de seguimiento para ${to.join(', ')}:\n${text}`);
    return { demo: true };
  }
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM || 'Firmaza <onboarding@resend.dev>',
      to,
      subject: `⚠️ Notarización por completar: ${name}`,
      html,
      text,
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`No se pudo enviar el aviso (${resp.status}): ${errText}`);
  }
  return { demo: false };
}

// Lo que ve el panel de administración de cada notarización. Nunca incluye
// owner_token, la firma ni secretos de Square/Proof.
function adminSessionView(s) {
  const fallbackPhone = s.clientPhone ? phoneLib.normalizePhone('1', s.clientPhone).e164 || '' : '';
  const phone = s.phone || fallbackPhone;
  // Requiere seguimiento: intento fallido, rechazada, o el vigilante / Proof
  // avisaron que se atoró en la verificación de identidad.
  const stuck = s.status === 'enviado_a_notario_proof' && !!(s.proof?.stuckAlertAt || s.proof?.idAlertAt);
  const reasonKey = s.status === 'intento_fallido' ? 'intento_fallido'
    : stuck ? (s.proof?.idAlertAt ? 'id_fallida' : 'sin_avance') : 'notarizacion_rechazada';
  const needsAttention = FOLLOW_UP_STATUSES.has(s.status) || stuck;
  return {
    id: s.id,
    createdAt: s.createdAt,
    signerName: s.signerName,
    email: s.email,
    phone,
    phoneDisplay: phoneLib.formatPhone(phone),
    phoneFromProfile: !s.phone && !!fallbackPhone,
    whatsapp: phone ? phoneLib.whatsappLink(phone, needsAttention ? followUpWhatsappText(s, reasonKey) : '') : '',
    needsAttention,
    attentionReason: needsAttention ? (FOLLOW_UP_REASONS[reasonKey] || '') : '',
    status: s.status,
    language: s.language === 'en' ? 'en' : 'es',
    document: s.document ? {
      name: s.document.originalName || '',
      url: s.document.storedAs ? `/uploads/${encodeURIComponent(s.document.storedAs)}` : '',
      preparedByFirmaza: !!s.document.preparedByFirmaza,
    } : null,
    identity: s.identity ? { idType: s.identity.idType || '', idLast4: s.identity.idLast4 || '' } : null,
    payment: s.payment ? {
      mode: s.payment.mode || '',
      amount: s.payment.amount ?? null,
      paidAt: s.payment.paidAt || null,
      refund: s.payment.refund ? { amountCents: s.payment.refund.amountCents, at: s.payment.refund.at, reasonCode: s.payment.refund.reasonCode } : null,
      refundPending: s.payment.refundPending || null,
      canRefund: s.payment.mode === 'square' && !!s.payment.paidAt && !s.payment.refund,
    } : null,
    referralCode: s.referral?.code || null,
    proof: s.proof ? {
      transactionId: s.proof.transactionId || '',
      status: s.proof.status || '',
      detailedStatus: s.proof.detailedStatus || '',
      lastEventAt: s.proof.lastEventAt || null,
      portalUrl: proofPortalUrl(s.proof.transactionId),
    } : null,
    history: (s.history || []).slice(-60).map((h) => ({ event: h.event, at: h.at })),
  };
}

// ---------------------------------------------------------------------------
// Verificación de identidad — punto de integración con un proveedor real
// (Persona, Stripe Identity, Onfido, IDenfy, etc.). Sin una API key configurada
// operamos en "modo de prueba" para que el flujo completo sea probable de
// principio a fin; esto NO debe usarse en producción para notarizaciones reales.
// ---------------------------------------------------------------------------
async function runIdentityVerification(payload) {
  const provider = process.env.IDV_PROVIDER; // ej. 'stripe_identity' | 'persona'
  const key = process.env.IDV_PROVIDER_API_KEY;
  if (!provider || !key) {
    return {
      mode: 'demo',
      status: 'requiere_configuracion',
      note: 'Configura IDV_PROVIDER e IDV_PROVIDER_API_KEY para verificación real (KBA + análisis de credencial).',
    };
  }
  // Punto de extensión: aquí se llamaría a la API real del proveedor elegido.
  return { mode: 'live', status: 'pendiente_integracion_especifica_de_proveedor' };
}

function newId() { return crypto.randomBytes(8).toString('hex'); }

// Adivina el content-type de un archivo subido a partir de su nombre, para
// poder servirlo de vuelta con el header correcto (el navegador decide si
// mostrarlo o descargarlo según esto).
function guessContentType(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

// Tipos permitidos para lo que un firmante SUBE (documento a notarizar,
// firma PNG) y para lo que /uploads/:id sirve de vuelta. Antes, /upload
// tomaba el Content-Type directo del prefijo "data:TIPO;base64," que manda
// el propio cliente, sin validarlo contra nada — cualquiera podía crear una
// sesión gratis (no requiere autenticación) y subir un "documento" con
// Content-Type "text/html" (o "image/svg+xml", que también ejecuta
// <script>). GET /uploads/:id no requiere autenticación (tiene que poder
// sin ella: Proof.com necesita poder descargar el documento) y devolvía ese
// Content-Type tal cual — es decir, cualquiera podía alojar HTML/JS
// arbitrario en el propio dominio firmaza.com y mandarle el enlace a otra
// persona (phishing "mira tu documento notarizado"): quien lo abriera
// ejecutaba ese script con el origen real del sitio, con acceso a fetch()
// autenticado contra /api/auth/me, /api/cuenta/*, /api/queue, etc. (las
// cookies son HttpOnly, pero eso no bloquea fetch() same-origin). Ahora
// cualquier tipo fuera de esta lista blanca se guarda/sirve como
// application/octet-stream (el navegador lo descarga, nunca lo ejecuta).
const SAFE_UPLOAD_CONTENT_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
]);
function sanitizeUploadContentType(candidate) {
  const normalized = String(candidate || '').split(';')[0].trim().toLowerCase();
  return SAFE_UPLOAD_CONTENT_TYPES.has(normalized) ? normalized : 'application/octet-stream';
}

async function handleApi(req, res, pathname, query) {
  // --- Estadísticas: beacon de visita (ver statsVisitorHash) -------------
  if (pathname === '/api/t' && req.method === 'POST') {
    try {
      const ua = String(req.headers['user-agent'] || '');
      if (!ua || BOT_UA_RE.test(ua)) return send(res, 204, '');
      const body = await readBody(req);
      const pagePath = String(body.path || '');
      if (!/^\/[A-Za-z0-9/_\-.]{0,120}$/.test(pagePath) || pagePath.startsWith('/admin')) return send(res, 204, '');
      let referrerHost = '';
      try {
        const host = new URL(String(body.referrer || '')).hostname.replace(/^www\./, '').toLowerCase();
        if (host && !/(^|\.)firmaza\.com$/.test(host)) referrerHost = host.slice(0, 100);
      } catch { /* sin origen */ }
      const refCode = normalizeReferralCode(body.ref);
      await db.recordPageView({
        path: pagePath,
        visitor: statsVisitorHash(req),
        referrerHost,
        refCode: REFERRAL_CODE_RE.test(refCode) ? refCode : null,
        device: statsDevice(ua),
        loadMs: statsMs(body.loadMs),
        ttfbMs: statsMs(body.ttfbMs),
      });
    } catch (e) {
      console.error('[stats] No se pudo guardar la visita:', e.message);
    }
    return send(res, 204, '');
  }

  // --- Cuentas de cliente (enlace mágico, sin contraseña) --------------
  if (pathname === '/api/auth/request-link' && req.method === 'POST') {
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return send(res, 400, { error: 'Escribe un correo válido' });
    }
    const recentCount = await db.countActiveMagicLinksForEmail(email);
    if (recentCount >= 5) {
      return send(res, 429, { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    await db.createMagicLink(token, email, expiresAt);
    const origin = trustedOrigin(req);
    const link = `${origin}/auth/verify?token=${token}`;
    try {
      const result = await sendMagicLinkEmail(email, link);
      return send(res, 200, { ok: true, demo: !!result.demo, devLink: result.demo ? link : undefined });
    } catch (e) {
      // No exponemos el error crudo del proveedor de correo (puede incluir
      // detalles internos de la cuenta) — lo registramos en el servidor y
      // mostramos al cliente un mensaje genérico y accionable.
      console.error('[email] No se pudo enviar el enlace mágico:', e.message);
      return send(res, 500, { error: 'No pudimos enviarte el correo en este momento. Inténtalo de nuevo en unos minutos, o escríbenos si el problema sigue.' });
    }
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const client = await getClientFromRequest(req);
    if (!client) return send(res, 200, { authenticated: false });
    return send(res, 200, { authenticated: true, email: client.email, nucleo: client.nucleo || db.defaultNucleo() });
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (token) await db.deleteLoginSession(token);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookieHeader(req, '', 0) });
  }

  // --- Acceso del panel de notario (ver nota junto a isNotaryAuthenticated) ---
  if (pathname === '/api/notary/login' && req.method === 'POST') {
    if (isNotaryLoginRateLimited(req)) {
      return send(res, 429, { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' });
    }
    const body = await readBody(req);
    const secret = process.env.NOTARY_ACCESS_CODE;
    if (!secret || !body.code || !timingSafeStringEqual(String(body.code), secret)) {
      return send(res, 401, { error: 'Código incorrecto' });
    }
    const expiresAt = Date.now() + NOTARY_SESSION_MS;
    const sig = signNotaryToken(expiresAt);
    return send(res, 200, { ok: true }, {
      'Set-Cookie': notaryCookieHeader(req, `${expiresAt}.${sig}`, NOTARY_SESSION_MS / 1000),
    });
  }

  if (pathname === '/api/notary/logout' && req.method === 'POST') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': notaryCookieHeader(req, '', 0) });
  }

  if (pathname === '/api/notary/me' && req.method === 'GET') {
    return send(res, 200, { authenticated: isNotaryAuthenticated(req) });
  }

  if (pathname === '/api/cuenta/nucleo' && req.method === 'GET') {
    const client = await getClientFromRequest(req);
    if (!client) return send(res, 401, { error: 'No autenticado' });
    return send(res, 200, { nucleo: client.nucleo || db.defaultNucleo() });
  }

  if (pathname === '/api/cuenta/nucleo' && (req.method === 'PUT' || req.method === 'POST')) {
    const client = await getClientFromRequest(req);
    if (!client) return send(res, 401, { error: 'No autenticado' });
    const body = await readBody(req);
    const nucleo = sanitizeNucleo(body);
    await db.updateClientNucleo(client.email, nucleo);
    return send(res, 200, { nucleo });
  }

  if (pathname === '/api/cuenta/documentos' && req.method === 'GET') {
    const client = await getClientFromRequest(req);
    if (!client) return send(res, 401, { error: 'No autenticado' });
    const clientSessions = await db.getSessionsByEmail(client.email);
    const docs = clientSessions
      .filter((s) => s.document)
      .map((s) => ({
        id: s.id,
        createdAt: s.createdAt,
        status: s.status,
        titulo: (s.document && s.document.originalName) || 'Documento',
        archivo: (s.document && s.document.storedAs) || null,
        firmado: !!s.signature,
        templateId: (s.document && s.document.templateId) || null,
        mode: (s.document && s.document.mode) || null,
        preparedByFirmaza: !!(s.document && s.document.preparedByFirmaza),
      }))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return send(res, 200, { documentos: docs });
  }

  // Devuelve los datos (plantilla + valores que el cliente escribió, o la
  // carta dictada) de un documento pasado que Firmaza preparó, para
  // prellenar el formulario de un documento NUEVO en /app con esos mismos
  // datos y que el cliente solo tenga que hacer cambios ligeros — Fase 2 de
  // cuentas de cliente. Solo el dueño del documento (mismo correo que la
  // sesión) puede leer esto; los documentos que el cliente subió por su
  // cuenta (sin preparedByFirmaza) no tienen datos estructurados que
  // reutilizar, así que no aplican aquí.
  const reuseMatch = pathname.match(/^\/api\/cuenta\/documentos\/([a-f0-9]+)\/reusar$/);
  if (reuseMatch && req.method === 'GET') {
    const client = await getClientFromRequest(req);
    if (!client) return send(res, 401, { error: 'No autenticado' });
    const s = await db.getSession(reuseMatch[1]);
    const ownsIt = s && (s.email || '').trim().toLowerCase() === client.email;
    if (!s || !ownsIt || !s.document || !s.document.preparedByFirmaza || !s.document.inputs) {
      return send(res, 404, { error: 'No encontramos ese documento para reutilizar' });
    }
    return send(res, 200, {
      mode: s.document.mode,
      templateId: s.document.templateId || null,
      inputs: s.document.inputs,
    });
  }

  // --- Sesiones -------------------------------------------------------
  if (pathname === '/api/sessions' && req.method === 'POST') {
    const body = await readBody(req);
    const id = newId();
    const client = await getClientFromRequest(req);
    const s = {
      id,
      createdAt: new Date().toISOString(),
      signerName: body.signerName || (client && client.nucleo && client.nucleo.nombreCompleto) || '',
      email: body.email || (client && client.email) || '',
      // Teléfono del perfil del cliente (si tiene cuenta) para prellenar /app.
      phone: (client && client.nucleo && phoneLib.normalizePhone('1', client.nucleo.telefono).e164) || '',
      language: body.language || 'es',
      status: 'iniciada',
      document: null,
      identity: null,
      payment: null,
      signature: null,
      notaryId: null,
      history: [{ event: 'sesion_creada', at: new Date().toISOString() }],
    };
    await db.saveSession(s);
    // Ver la nota junto a verifySessionOwnership() más arriba: este token es
    // lo único que distingue, de aquí en adelante, a quien creó la sesión de
    // cualquier otra persona que llegue a conocer su id.
    const ownerToken = crypto.randomBytes(24).toString('hex');
    await db.setSessionOwnerToken(id, ownerToken);
    return send(res, 200, { session: s }, { 'Set-Cookie': sessionOwnerCookieHeader(req, id, ownerToken) });
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([a-f0-9]+)(\/.*)?$/);
  if (sessionMatch) {
    const id = sessionMatch[1];
    const sub = sessionMatch[2] || '';

    // El GET simple es de solo lectura — no pasa por withSessionLock() para
    // no pagar el costo de una transacción/advisory lock en cada poll del
    // estado de la sesión (el frontend hace polling de esto mientras
    // espera al notario o a que Proof.com confirme la notarización).
    if (sub === '' && req.method === 'GET') {
      const s = await db.getSession(id);
      if (!s) return send(res, 404, { error: 'Sesión no encontrada' });
      if (!(await verifySessionOwnership(req, id))) {
        return send(res, 403, { error: 'No autorizado para ver esta sesión.' });
      }
      return send(res, 200, { session: s });
    }

    // Todas las demás sub-rutas leen, modifican y guardan la sesión — se
    // ejecutan dentro de withSessionLock() para que dos peticiones que
    // mutan la MISMA sesión casi al mismo tiempo (doble clic en "pagar",
    // el navegador reintentando una petición que en realidad sí llegó,
    // un webhook de Proof.com cruzándose con el polling de /proof-status,
    // etc.) no se pisen entre sí. Ver el comentario de withSessionLock()
    // en lib/db.js para el porqué completo.
    return db.withSessionLock(id, async (txn) => {
      const s = await txn.getSession();
      if (!s) return send(res, 404, { error: 'Sesión no encontrada' });

      // /claim lo usa el NOTARIO, no el firmante dueño de la sesión — un
      // notario nunca tiene (ni debe tener) la cookie de dueño de la sesión
      // que está tomando de la cola. Su propio control de acceso es
      // isNotaryAuthenticated() más abajo, así que /claim se salta esta
      // verificación a propósito.
      if (sub !== '/claim' && !(await verifySessionOwnership(req, id))) {
        return send(res, 403, { error: 'No autorizado para modificar esta sesión.' });
      }

      if (sub === '/upload' && req.method === 'POST') {
        if (documentLocked(s)) {
          return send(res, 409, { error: 'Esta sesión ya está pagada/notarizada — no se puede reemplazar el documento.' });
        }
        const body = await readBody(req);
        const nameError = applySignerName(s, body);
        if (nameError) return send(res, 400, { error: nameError });
        const phoneError = applySignerPhone(s, body);
        if (phoneError) return send(res, 400, { error: phoneError });
        applySignerLanguage(s, body);
        if (!body.filename || !body.base64) return send(res, 400, { error: 'Falta filename o base64' });
        const dataUriMatch = /^data:([^;]+);base64,/.exec(body.base64);
        const contentType = sanitizeUploadContentType(dataUriMatch ? dataUriMatch[1] : guessContentType(body.filename));
        const base64Data = body.base64.replace(/^data:.*;base64,/, '');
        const safeName = `${id}-${Date.now()}-${body.filename.replace(/[^a-zA-Z0-9_.-]/g, '_')}`;
        await db.saveFile(safeName, Buffer.from(base64Data, 'base64'), contentType);
        s.document = { originalName: body.filename, storedAs: safeName, uploadedAt: new Date().toISOString() };
        // El nombre/correo del firmante se capturan en este mismo paso del flujo
        // (paso 0 en app.js); los guardamos aquí porque /api/sessions se crea
        // antes de que el usuario los escriba.
        if (body.email) s.email = body.email;
        s.status = 'documento_subido';
        s.history.push({ event: 'documento_subido', at: new Date().toISOString() });
        await txn.saveSession(s);
        return send(res, 200, { session: s });
      }

      // Genera un documento PDF para el firmante (plantilla llenada por él
      // mismo, o una carta cuyo texto completo escribió él) y lo deja como si
      // lo hubiera subido — mismo estado/flujo que /upload de aquí en adelante.
      // IMPORTANTE: Firmaza NUNCA decide el contenido legal aquí, solo lo
      // acomoda en formato de documento — ver aviso en lib/documentTemplates.js.
      if (sub === '/prepare-document' && req.method === 'POST') {
        if (documentLocked(s)) {
          return send(res, 409, { error: 'Esta sesión ya está pagada/notarizada — no se puede reemplazar el documento.' });
        }
        const body = await readBody(req);
        // Antes de renderizar: la carta personalizada usa s.signerName como autor.
        const nameError = applySignerName(s, body);
        if (nameError) return send(res, 400, { error: nameError });
        const phoneError = applySignerPhone(s, body);
        if (phoneError) return send(res, 400, { error: phoneError });
        applySignerLanguage(s, body);
        // renderFor(lang, tr) → bloques del PDF en ese idioma. Ver
        // "IDIOMAS" en lib/documentTemplates.js.
        let renderFor, docTitle, templateId = null, inputs = null;
        try {
          if (body.mode === 'template') {
            const template = docTemplates.getTemplate(body.templateId);
            if (!template) return send(res, 400, { error: 'Plantilla no encontrada' });
            const values = body.values || {};
            const lengthError = fieldsWithinLimit(values);
            if (lengthError) return send(res, 400, { error: lengthError });
            // Permiso de viaje: arma values.segundoNombre desde los tres campos del
            // otro firmante (el PDF usa ese texto) antes de validar y renderizar.
            const secondNameError = docTemplates.applySecondSignerName(template.id, values);
            if (secondNameError) return send(res, 400, secondNameError);
            const missing = docTemplates.validateValues(template, values);
            if (missing.length) {
              return send(res, 400, {
                error: `Falta completar: ${missing.map((f) => f.label).join(', ')}`,
                missingFields: missing,
              });
            }
            // Segundo firmante (permiso de viaje): Proof.com le manda su propia
            // invitación, así que su correo tiene que ser válido y distinto
            // del de quien llena el formulario.
            for (const extra of docTemplates.additionalSigners(template.id, values)) {
              const mainEmail = String(body.email || s.email || '').trim().toLowerCase();
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(extra.email)) {
                return send(res, 400, { error: `El correo de ${extra.name} no es válido.`, missingFields: [{ key: 'segundoCorreo', label: 'Correo del otro firmante' }] });
              }
              if (extra.email.toLowerCase() === mainEmail) {
                return send(res, 400, { error: 'El otro firmante necesita un correo distinto al tuyo: cada firmante recibe su propia invitación para notarizar.', missingFields: [{ key: 'segundoCorreo', label: 'Correo del otro firmante' }] });
              }
            }
            renderFor = (lang, tr) => template.render(values, { lang, tr });
            docTitle = template.name;
            templateId = template.id;
            // Guardamos los valores que el cliente escribió (no solo el PDF ya
            // renderizado) para que más adelante pueda "reutilizar" este
            // documento como base de uno nuevo con cambios ligeros — ver
            // GET /api/cuenta/documentos/:id/reusar.
            inputs = values;
          } else if (body.mode === 'custom') {
            const cuerpo = String(body.cuerpo || '').trim();
            if (!cuerpo) return send(res, 400, { error: 'Escribe el texto de tu carta' });
            // `autor` (que termina en el PDF, ver renderCustomLetter) sale de
            // s.signerName o, si no hay, de body.autor — ambos texto que
            // controla quien llama a esta ruta. Antes fieldsWithinLimit()
            // solo revisaba titulo/cuerpo/lugar: un autor (o un
            // body.signerName, que es lo que termina poblando s.signerName)
            // de varios megabytes se colaba sin límite y caía en el mismo
            // problema — PDF lento o enorme — que este límite existe para
            // evitar en primer lugar.
            const autor = s.signerName || body.autor || '';
            const lengthError = fieldsWithinLimit({ titulo: body.titulo, cuerpo, lugar: body.lugar, autor, signerName: body.signerName });
            if (lengthError) return send(res, 400, { error: lengthError });
            renderFor = (lang, tr) => docTemplates.renderCustomLetter({
              titulo: body.titulo,
              cuerpo,
              autor,
              lugar: body.lugar,
            }, { lang, tr });
            docTitle = body.titulo || 'Carta';
            inputs = { titulo: body.titulo || '', cuerpo, lugar: body.lugar || '' };
          } else {
            return send(res, 400, { error: 'mode debe ser "template" o "custom"' });
          }
          // --- Idiomas ------------------------------------------------------
          // El cliente escribe en español. Se generan de una vez las dos
          // versiones (inglés y español) para que en la vista previa pueda
          // cambiar entre ellas al instante y elegir con cuál se queda; el
          // documento que queda activo por defecto es el INGLÉS. El permiso
          // de viaje para menores genera solo la versión bilingüe.
          const langKey = templateId || 'carta_propia';
          const pending = docTemplates.fieldsToTranslate(langKey, inputs);
          let translation;
          try {
            translation = await translateFields(pending);
          } catch (e) {
            console.error('[translate]', e.message);
            return send(res, 502, { error: 'No pudimos traducir tu documento en este momento. Intenta de nuevo en un minuto.' });
          }
          const langs = docTemplates.ALWAYS_BILINGUAL.has(langKey) ? ['bi'] : ['en', 'es'];
          const stamp = Date.now();
          const versions = {};
          for (const lang of langs) {
            const pdfBuffer = renderPdf(renderFor(lang, translation.en));
            const name = `${id}-preparado-${stamp}-${lang}.pdf`;
            await db.saveFile(name, pdfBuffer, 'application/pdf');
            versions[lang] = name;
          }
          const defaultLang = langs[0]; // 'en' o 'bi'
          // Lo que el cliente revisa en la vista previa: lo que escribió, cómo
          // quedó en inglés y la traducción de regreso al español.
          const review = (docTemplates.REVIEW_FIELDS[langKey] || [])
            .filter(([key]) => pending[key])
            .map(([key, label]) => ({
              key, label,
              original: pending[key],
              en: translation.en[key],
              back: translation.back[key],
            }));
          s.document = {
            originalName: `${docTitle}.pdf`,
            storedAs: versions[defaultLang],
            uploadedAt: new Date().toISOString(),
            preparedByFirmaza: true,
            mode: body.mode,
            templateId,
            inputs,
            language: defaultLang,
            versions,
            translationMode: translation.mode, // 'real' | 'demo' | 'none'
            review,
            // Solo hace falta aprobar si hay versión en inglés con texto traducido.
            translationApproved: review.length === 0,
          };
          // Para mostrar el total correcto en el paso de pago (el cobro real
          // lo vuelve a calcular /checkout del lado del servidor).
          s.document.price = priceForSession(s);
          if (body.email) s.email = body.email;
          s.status = 'documento_subido';
          s.history.push({ event: 'documento_preparado_por_firmaza', at: new Date().toISOString(), mode: body.mode, templateId });
          await txn.saveSession(s);
          return send(res, 200, { session: s });
        } catch (e) {
          return send(res, 500, { error: e.message });
        }
      }

      // El firmante elige con qué versión se queda ('en' o 'es') y, si se
      // queda con la de inglés, confirma que revisó la traducción. Cambia
      // `storedAs` — que es el archivo que se paga y se manda a notarizar.
      if (sub === '/document-language' && req.method === 'POST') {
        if (documentLocked(s)) {
          return send(res, 409, { error: 'Esta sesión ya está pagada/notarizada — no se puede cambiar el documento.' });
        }
        const d = s.document;
        if (!d || !d.versions) return send(res, 400, { error: 'Este documento no tiene versiones de idioma.' });
        const body = await readBody(req);
        const lang = d.versions.bi ? 'bi' : body.lang;
        if (!d.versions[lang]) return send(res, 400, { error: 'Idioma no válido.' });
        const needsApproval = lang !== 'es' && (d.review || []).length > 0;
        if (needsApproval && body.approved !== true) {
          return send(res, 400, { error: 'Confirma que revisaste la traducción antes de continuar.' });
        }
        d.language = lang;
        d.storedAs = d.versions[lang];
        if (needsApproval) {
          d.translationApproved = true;
          d.translationApprovedAt = new Date().toISOString();
        }
        s.history.push({ event: 'idioma_documento_elegido', at: new Date().toISOString(), language: lang });
        await txn.saveSession(s);
        return send(res, 200, { session: s });
      }

      // Código de referido (influencer) — ver REFERRAL_DISCOUNT_CENTS.
      if (sub === '/referral' && (req.method === 'POST' || req.method === 'DELETE')) {
        if (documentLocked(s)) {
          return send(res, 409, { error: 'Esta sesión ya está pagada — no se puede cambiar el código.' });
        }
        if (req.method === 'DELETE') {
          s.referral = null;
          s.history.push({ event: 'codigo_referido_quitado', at: new Date().toISOString() });
          await txn.saveSession(s);
          return send(res, 200, { session: s, charge: chargeForSession(s) });
        }
        const body = await readBody(req);
        const check = await validateReferralForSession(s, body.code);
        if (!check.ok) return send(res, 400, { error: check.error });
        s.referral = {
          code: check.code.code,
          influencerName: check.code.influencerName,
          discountCents: REFERRAL_DISCOUNT_CENTS,
          commissionCents: REFERRAL_COMMISSION_CENTS,
          appliedAt: new Date().toISOString(),
        };
        s.history.push({ event: 'codigo_referido_aplicado', at: new Date().toISOString(), code: check.code.code });
        await txn.saveSession(s);
        return send(res, 200, { session: s, charge: chargeForSession(s) });
      }

      if (sub === '/verify' && req.method === 'POST') {
        const body = await readBody(req);
        // Desde dic 2026 /app ya no pide número de identificación ni fecha de
        // nacimiento (la verificación real la hace Proof.com y pedirlos aquí
        // solo confundía): el firmante elige qué ID va a usar y confirma que
        // la tiene física y vigente (checklistConfirmed). Los clientes viejos
        // que todavía mandan idNumber siguen funcionando igual que antes.
        const result = await runIdentityVerification(body);
        s.identity = {
          fullName: body.fullName || '',
          idType: String(body.idType || '').slice(0, 60),
          idLast4: (body.idNumber || '').slice(-4),
          checklistConfirmed: body.checklistConfirmed === true,
          verifiedAt: new Date().toISOString(),
          result,
        };
        s.status = 'identidad_verificada';
        s.history.push({ event: body.checklistConfirmed === true ? 'checklist_id_confirmado' : 'identidad_verificada', at: new Date().toISOString(), result: result.mode });
        await txn.saveSession(s);
        return send(res, 200, { session: s });
      }

      if (sub === '/checkout' && req.method === 'POST') {
        // Ya pagada — no crear otro cargo, solo confirmar lo que ya hay.
        // (Antes esta ruta no revisaba esto: un doble clic o un POST repetido
        // podía generar más de un payment link/orden para la misma sesión.)
        if (s.payment?.paidAt) {
          return send(res, 200, { demo: s.payment.mode === 'demo', session: s });
        }
        // Un documento en inglés con texto traducido automáticamente no se
        // cobra ni se notariza sin que el firmante haya aprobado la traducción.
        if (s.document?.versions && s.document.language !== 'es' && !s.document.translationApproved) {
          return send(res, 400, { error: 'Primero revisa y aprueba la traducción de tu documento.' });
        }
        await readBody(req); // se descarta a propósito — ver nota abajo sobre PRICE_CATALOG
        // El monto y la descripción del cargo NUNCA deben venir del cliente:
        // antes se tomaban directo de body.amount/body.description, así que
        // cualquiera podía mandar {amount: 0.01} y pagar un centavo por una
        // notarización de $39. El servidor decide el precio a partir de un
        // catálogo fijo (ver PRICE_CATALOG arriba); hoy solo existe un
        // producto real en el flujo de /app.
        // Incluye firmantes adicionales (ver priceForSession): $39 base,
        // $79 si firman dos personas.
        // Se vuelve a validar el código de referido justo antes de cobrar:
        // pudo desactivarse, o el mismo correo pudo pagar otra sesión con
        // código mientras tanto. Si ya no aplica, se quita y se avisa.
        if (s.referral) {
          const check = await validateReferralForSession(s, s.referral.code);
          if (!check.ok) {
            s.referral = null;
            await txn.saveSession(s);
            return send(res, 409, { error: `Quitamos tu código de descuento: ${check.error} Revisa el total y vuelve a intentar.`, session: s });
          }
        }
        const item = chargeForSession(s);
        const amountCents = item.amountCents;
        const origin = trustedOrigin(req);
        try {
          const result = await createSquarePaymentLink({
            amountCents,
            description: item.description,
            // El id va en la query (?pagado=) Y en el hash: Square puede
            // descartar o reescribir el fragmento (#...) al redirigir de
            // regreso, y entonces el firmante caía en /app sin ninguna pista
            // de su sesión — se creaba una sesión nueva y volvía a la pantalla
            // de subir documento (sin confirmar el pago ni mandar el correo
            // de Proof.com). La query sí sobrevive.
            redirectUrl: `${origin}/app?pagado=${id}#/pagar-exito/${id}`,
          });
          if (result.demo) {
            s.payment = { mode: 'demo', amount: amountCents / 100, paidAt: new Date().toISOString() };
            s.status = 'pagado_demo';
            s.history.push({ event: 'pago_demo', at: new Date().toISOString() });
            await txn.saveSession(s);
            return send(res, 200, { demo: true, session: s });
          }
          // orderIds acumula TODAS las órdenes creadas para esta sesión (no
          // solo la más reciente), para que /confirm-payment pueda reconocer
          // un pago aunque haya sido en una orden anterior a la última creada
          // — ver nota junto a /confirm-payment.
          const priorOrderIds = s.payment?.orderIds || [];
          s.payment = {
            mode: 'square',
            paymentLinkId: result.id,
            orderId: result.orderId,
            orderIds: [...priorOrderIds, result.orderId].filter(Boolean),
            amount: amountCents / 100,
          };
          await txn.saveSession(s);
          return send(res, 200, { demo: false, url: result.url });
        } catch (e) {
          return send(res, 500, { error: e.message });
        }
      }

      // Square redirige aquí (`redirectUrl` de arriba) cuando el firmante
      // termina el checkout, así que el frontend llama esta ruta apenas
      // detecta el regreso (#/pagar-exito/:id) para dejar la sesión marcada
      // como pagada y poder seguir directo a /notarize.
      //
      // Ese regreso del navegador NO es prueba de pago por sí solo — cualquiera
      // puede mandar un POST directo a esta ruta sin haber pagado nada. Por
      // eso, antes de marcar la sesión como pagada, se confirma con la propia
      // API de Square (Orders API) que la orden asociada de verdad quedó en
      // estado COMPLETED. Ver verifySquareOrderPaid() arriba.
      if (sub === '/confirm-payment' && req.method === 'POST') {
        if (s.payment?.mode === 'demo') {
          return send(res, 200, { session: s });
        }
        if (s.payment?.paidAt) {
          // Ya se había verificado en una llamada anterior (p. ej. el
          // firmante recargó la página de éxito) — no hace falta repetir la
          // consulta a Square.
          return send(res, 200, { session: s });
        }
        try {
          const expectedAmountCents = s.payment?.amount != null ? Math.round(s.payment.amount * 100) : null;
          // Revisa TODAS las órdenes creadas para esta sesión, no solo
          // s.payment.orderId (la más reciente). Antes, si /checkout se
          // llamaba dos veces (doble clic, reintento de red) se generaban dos
          // órdenes de Square distintas y s.payment.orderId quedaba apuntando
          // solo a la última; si el firmante había pagado la primera, esta
          // ruta nunca lo encontraba y la sesión quedaba huérfana sin poder
          // avanzar aunque sí se hubiera cobrado.
          const orderIdsToCheck = (s.payment?.orderIds?.length ? s.payment.orderIds : [s.payment?.orderId]).filter(Boolean);
          let verification = { paid: false, state: null };
          for (const orderId of orderIdsToCheck) {
            // Cada orden se revisa en su propio try/catch: antes, si
            // verifySquareOrderPaid() lanzaba una excepción para UNA orden
            // (p. ej. una orden vieja o inválida que Square ya no reconoce),
            // el bucle completo abortaba con un 500 y ni siquiera se llegaba
            // a revisar las demás órdenes de la sesión — pudiendo dejar sin
            // detectar un pago real que sí estaba en una orden posterior.
            try {
              verification = await verifySquareOrderPaid(orderId, expectedAmountCents);
            } catch (perOrderErr) {
              console.error(`Error verificando la orden de Square ${orderId}:`, perOrderErr.message);
              continue;
            }
            if (verification.paid) { s.payment = { ...(s.payment || {}), orderId }; break; }
          }
          if (!verification.paid) {
            return send(res, 402, {
              error: 'Todavía no detectamos tu pago con Square. Si acabas de pagar, espera unos segundos e inténtalo de nuevo.',
              state: verification.state || null,
              session: s,
            });
          }
          // Guardamos el payment_id (no solo el orderId) porque el Refunds
          // API de Square pide el ID del pago, no el de la orden — sin esto,
          // si más adelante Proof.com rechaza la notarización, no habría
          // forma de reembolsar automáticamente (ver refundSessionIfEligible
          // y extractSquarePaymentId).
          const paymentId = extractSquarePaymentId(verification.order);
          if (!paymentId) {
            console.warn(`Sesión ${id}: pago confirmado pero no se encontró payment_id en la orden de Square ${s.payment.orderId} — el reembolso automático no podrá hacerse solo.`);
          }
          s.payment = { ...(s.payment || {}), mode: 'square', paidAt: new Date().toISOString(), paymentId };
          s.status = 'pagado_square';
          s.history.push({ event: 'pago_square_confirmado', at: new Date().toISOString() });
          await txn.saveSession(s);
          return send(res, 200, { session: s });
        } catch (e) {
          return send(res, 500, { error: e.message });
        }
      }

      if (sub === '/notarize' && req.method === 'POST') {
        if (!s.document) return send(res, 400, { error: 'Primero hay que subir el documento' });
        if (!s.email) return send(res, 400, { error: 'La sesión no tiene correo del firmante' });
        // Sin esto, cualquiera con el id de una sesión (o creando una propia)
        // podía llamar /notarize directo sin pasar por /checkout ni
        // /confirm-payment, y eso crea una transacción real y de pago en
        // Proof.com — es decir, notarizaciones gratis a costa de Firmaza.
        if (!s.payment?.paidAt) {
          return send(res, 402, { error: 'Esta sesión todavía no tiene un pago confirmado.' });
        }
        // Si ya tiene una transacción en Proof.com que no terminó mal, NO se
        // crea otra (Proof cobra cada transacción). Esto pasa, por ejemplo,
        // cuando el firmante tuvo un intento fallido y recarga /app: tiene
        // que volver a entrar con el mismo enlace del correo de Proof.
        if (s.proof?.transactionId && s.status !== 'notarizacion_rechazada') {
          return send(res, 200, { demo: false, existing: true, session: s });
        }
        const origin = trustedOrigin(req);
        const documentUrl = `${origin}/uploads/${s.document.storedAs}`;
        try {
          const ronParams = {
            sessionId: id,
            signerName: s.signerName,
            signerNameParts: s.signerNameParts,
            signerEmail: s.email,
            // Proof usa el teléfono para mandarle también un SMS con el enlace.
            signerPhone: s.phone || undefined,
            // Idioma del correo de Proof y de la nota para el notario.
            language: s.language === 'en' ? 'en' : 'es',
            documentUrl,
            // Otros firmantes del mismo documento (p. ej. el otro padre/madre
            // en el permiso de viaje) — ver additionalSigners().
            additionalSigners: docTemplates.additionalSigners(s.document.templateId, s.document.inputs),
          };
          // Si Proof rechaza el teléfono o la nota para el notario, la
          // integración reintenta sin ese campo (ver createRonSession) y lo
          // reporta en result.dropped.
          const result = await proofRon.createRonSession(ronParams);
          for (const field of (result && result.dropped) || []) {
            console.warn(`Sesión ${id}: Proof.com no aceptó ${field}; se envió sin ese dato.`);
            s.history.push({ event: field === 'phone' ? 'proof_rechazo_telefono' : 'proof_rechazo_nota_notario', at: new Date().toISOString() });
          }
          if (!result) {
            // Sin PROOF_API_KEY configurada: seguimos en modo demo (cola interna + WebRTC).
            s.history.push({ event: 'notarize_modo_demo', at: new Date().toISOString() });
            await txn.saveSession(s);
            return send(res, 200, { demo: true, session: s });
          }
          s.proof = {
            transactionId: result.transactionId,
            status: result.status,
            createdAt: new Date().toISOString(),
          };
          s.status = 'enviado_a_notario_proof';
          s.history.push({ event: 'enviado_a_proof', at: new Date().toISOString(), transactionId: result.transactionId });
          await txn.saveSession(s);
          return send(res, 200, { demo: false, session: s });
        } catch (e) {
          return send(res, 500, { error: e.message });
        }
      }

      if (sub === '/proof-status' && req.method === 'GET') {
        if (!s.proof || !s.proof.transactionId) return send(res, 404, { error: 'Esta sesión no tiene transacción de Proof.com' });
        try {
          const tx = await proofRon.getTransactionStatus(s.proof.transactionId);
          const before = s.status;
          // Completada / intento fallido / en reunión — ver applyProofTransaction.
          applyProofTransaction(s, tx);
          // 'declined' (no pasó el control de identidad/seguridad) y
          // 'expired' (nunca se conectó) dejan el reembolso en espera hasta
          // contactar al cliente — ver handleRefundableFailure. Este polling es la red de
          // seguridad por si el webhook de /webhooks/proof nunca llega o
          // llega tarde; refundSessionIfEligible ya es segura de llamar más
          // de una vez (revisa s.payment.refund antes de hacer nada).
          if (s.status !== 'notarizacion_completada' && tx?.status === 'declined') {
            s.status = 'notarizacion_rechazada';
            await handleRefundableFailure(s, 'declined');
          } else if (s.status !== 'notarizacion_completada' && tx?.status === 'expired') {
            s.status = 'notarizacion_rechazada';
            await handleRefundableFailure(s, 'expired');
          }
          await txn.saveSession(s);
          if (needsFollowUpAlert(before, s.status)) notifyAdminFollowUp(s, s.status).catch((e) => console.error('Aviso de seguimiento:', e.message));
          return send(res, 200, { session: s, transaction: tx });
        } catch (e) {
          return send(res, 500, { error: e.message });
        }
      }

      if (sub === '/claim' && req.method === 'POST') {
        if (!isNotaryAuthenticated(req)) return send(res, 401, { error: 'No autenticado como notario' });
        const body = await readBody(req);
        s.notaryId = body.notaryId;
        s.status = 'en_sesion_con_notario';
        s.roomId = s.roomId || newId();
        s.history.push({ event: 'notario_tomo_sesion', at: new Date().toISOString(), notaryId: body.notaryId });
        await txn.saveSession(s);
        return send(res, 200, { session: s });
      }

      if (sub === '/sign' && req.method === 'POST') {
        // Antes esta ruta no tenía NINGÚN candado de estado: se podía llamar
        // en cualquier momento (sin haber pagado, sin haber sido notarizada)
        // y, peor, se podía volver a llamar después de ya firmada,
        // reemplazando la firma/PNG y el auditHash ya registrados — es decir,
        // cualquiera con el id de la sesión (ver nota sobre IDOR en
        // documentLocked) podía alterar el registro legal de la firma en
        // cualquier momento, no solo leerlo. Ahora exige pago confirmado
        // (igual que /notarize) y rechaza (409) si la sesión ya tiene firma.
        if (!s.payment?.paidAt) {
          return send(res, 402, { error: 'Esta sesión todavía no tiene un pago confirmado.' });
        }
        if (s.signature) {
          return send(res, 409, { error: 'Esta sesión ya tiene una firma registrada — no se puede reemplazar.' });
        }
        const body = await readBody(req);
        if (!body.signaturePng) return send(res, 400, { error: 'Falta signaturePng' });
        const safeName = `${id}-firma-${Date.now()}.png`;
        await db.saveFile(safeName, Buffer.from(body.signaturePng.replace(/^data:.*;base64,/, ''), 'base64'), 'image/png');
        const hash = crypto.createHash('sha256')
          .update(JSON.stringify({ id, doc: s.document, at: Date.now() }))
          .digest('hex');
        // Detrás del proxy de Render, req.socket.remoteAddress es la IP
        // interna del proxy, no la del firmante — para que el rastro de
        // auditoría de la firma sea útil de verdad (y no falsificable) hay
        // que leer x-forwarded-for con trustedClientIp() (ver su comentario).
        const signerIp = trustedClientIp(req);
        s.signature = {
          storedAs: safeName,
          signedAt: new Date().toISOString(),
          ip: signerIp,
          auditHash: hash,
        };
        s.status = 'firmado';
        s.history.push({ event: 'documento_firmado', at: new Date().toISOString(), auditHash: hash });
        await txn.saveSession(s);
        return send(res, 200, { session: s });
      }

      return send(res, 404, { error: 'Ruta no encontrada' });
    });
  }

  // Le dice al frontend si el pago va a ser un cargo real con Square o una
  // simulación, para que el aviso de la pantalla de pago sea correcto — antes
  // ese aviso se decidía (por error) mirando el modo de verificación de
  // identidad, que es una cosa totalmente distinta. No expone el token, solo
  // si está configurado.
  if (pathname === '/api/payment-mode' && req.method === 'GET') {
    return send(res, 200, { demo: !process.env.SQUARE_ACCESS_TOKEN });
  }

  // --- Plantillas de documentos (modelo "self-help", ver lib/documentTemplates.js) ---
  if (pathname === '/api/document-templates' && req.method === 'GET') {
    return send(res, 200, { templates: docTemplates.listTemplates(), disclaimer: docTemplates.LEGAL_DISCLAIMER });
  }

  // --- Notarios (RON activos) -----------------------------------------
  if (pathname === '/api/notaries' && req.method === 'GET') {
    return send(res, 200, { notaries: loadNotaries() });
  }

  if (pathname === '/api/queue' && req.method === 'GET') {
    if (!isNotaryAuthenticated(req)) return send(res, 401, { error: 'No autenticado como notario' });
    // Solo sesiones YA PAGADAS que no se mandaron a Proof.com. Antes también
    // aparecían sesiones con identidad verificada pero sin pagar (clientes
    // que abandonaron antes del pago), exponiendo sus datos en la cola.
    const pending = (await db.getSessionsByStatuses(['pagado_demo', 'pagado_square', 'en_cola']))
      .filter((q) => q.payment && q.payment.paidAt && !(q.proof && q.proof.transactionId));
    return send(res, 200, { queue: pending });
  }

  // --- Señalización WebRTC (oferta/respuesta/ICE) ----------------------
  const rtcMatch = pathname.match(/^\/api\/rtc\/([a-zA-Z0-9-]+)\/signal$/);
  if (rtcMatch) {
    const room = rtcMatch[1];
    if (!rtcRooms[room] && Object.keys(rtcRooms).length >= RTC_MAX_ROOMS) {
      return send(res, 503, { error: 'Demasiadas llamadas activas, intenta de nuevo en un momento.' });
    }
    rtcRooms[room] = rtcRooms[room] || [];
    if (req.method === 'POST') {
      const body = await readBody(req);
      rtcRooms[room].push({ ...body, ts: Date.now() });
      if (rtcRooms[room].length > 200) rtcRooms[room].shift();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      const since = Number(query.get('since') || 0);
      const from = query.get('from') || '';
      const msgs = rtcRooms[room].filter((m) => m.ts > since && m.from !== from);
      return send(res, 200, { messages: msgs, now: Date.now() });
    }
  }

  return send(res, 404, { error: 'No encontrado' });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  const pathname = u.pathname;

  // Cabeceras de seguridad de línea base para TODA respuesta (API y
  // páginas estáticas) — antes no se mandaba ninguna de estas. Se ponen
  // aquí con setHeader (no writeHead) para que apliquen sin tocar cada
  // punto de la app que ya llama a writeHead/send con sus propias
  // cabeceras. No se agrega Content-Security-Policy: definir una CSP
  // correcta requeriría auditar todos los recursos externos que carga
  // cada página (fuentes, WhatsApp, Square) y un error ahí rompe el
  // sitio en producción — mejor dejarlo como tarea aparte, deliberada.
  // X-Frame-Options: SAMEORIGIN, no DENY — DENY rompía el propio iframe de
  // vista previa del documento (public/app.html #docPreviewFrame, que
  // carga /uploads/<id>, mismo origen) para cualquier firmante: la ronda
  // anterior de arreglos agregó DENY sin probar el flujo completo del
  // sitio y esto quedó roto en producción. SAMEORIGIN sigue bloqueando que
  // OTRO sitio incruste firmaza.com en un iframe (protección real contra
  // clickjacking) sin romper el uso legítimo que hace el propio sitio.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');

  if (req.method === 'OPTIONS') return send(res, 204, '');

  // Verificación del enlace mágico: crea (o encuentra) el cliente, abre una
  // sesión de acceso de 30 días con cookie httpOnly, y manda al firmante a
  // su cuenta. GET porque es el destino de un clic desde el correo.
  if (pathname === '/auth/verify' && req.method === 'GET') {
    const token = u.searchParams.get('token') || '';
    try {
      const link = await db.getMagicLink(token);
      const valid = link && !link.used && link.purpose !== 'admin' && new Date(link.expiresAt).getTime() >= Date.now();
      if (!valid) {
        res.writeHead(302, { Location: '/cuenta?error=enlace_invalido' });
        return res.end();
      }
      await db.markMagicLinkUsed(token);
      const client = await db.createClientIfMissing(link.email, newId(), new Date().toISOString());
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const THIRTY_DAYS = 30 * 24 * 60 * 60;
      const expiresAt = new Date(Date.now() + THIRTY_DAYS * 1000).toISOString();
      await db.createLoginSession(sessionToken, link.email, client.id, expiresAt);
      res.writeHead(302, {
        Location: '/cuenta',
        'Set-Cookie': sessionCookieHeader(req, sessionToken, THIRTY_DAYS),
      });
      return res.end();
    } catch (e) {
      console.error('Error en /auth/verify:', e.message);
      res.writeHead(302, { Location: '/cuenta?error=enlace_invalido' });
      return res.end();
    }
  }

  if (pathname === '/webhooks/proof' && req.method === 'POST') {
    try {
      const raw = await readRawBody(req);
      const signature = req.headers['x-notarize-signature'];
      if (!proofRon.verifyWebhookSignature(raw, signature)) {
        console.warn('Webhook de Proof.com con firma inválida o PROOF_API_KEY no configurada');
        return send(res, 400, { error: 'Firma inválida' });
      }
      const payload = JSON.parse(raw);
      const event = payload.event;
      const transactionId = payload.data?.transaction_id;
      // Búsqueda inicial (sin lock) solo para encontrar el id de la sesión
      // — la lectura/escritura real que importa pasa por withSessionLock()
      // más abajo, con su propio getSession() ya adentro del lock: este
      // webhook puede llegar casi al mismo tiempo que el propio firmante
      // hace polling de /proof-status (que también consulta y guarda el
      // mismo campo s.proof/s.status), así que sin el lock uno de los dos
      // puede pisar en silencio el cambio del otro.
      const found = await db.getSessionByProofTransactionId(transactionId);
      if (found) {
        let followUp = null;
        await db.withSessionLock(found.id, async (txn) => {
          const match = await txn.getSession();
          if (!match) return;
          const before = match.status;
          match.proof.status = event;
          match.proof.lastEventAt = new Date().toISOString();
          if (event === 'transaction.completed' || event === 'transaction.released') {
            match.status = 'notarizacion_completada';
            markReferralEarned(match);
          } else if (event === 'transaction.declined' || event === 'transaction.canceled' || event === 'transaction.expired') {
            match.status = 'notarizacion_rechazada';
            // 'declined' (no pasó el control de identidad/seguridad) y
            // 'expired' (nunca se conectó): el reembolso queda EN ESPERA
            // hasta que Firmaza contacte al cliente (ver
            // handleRefundableFailure). 'canceled' tampoco se reembolsa solo.
            // En todos los casos se reembolsa desde el panel, botón
            // "Reembolsar" (POST /admin/sessions/:id/refund).
            if (event === 'transaction.declined') await handleRefundableFailure(match, 'declined');
            else if (event === 'transaction.expired') await handleRefundableFailure(match, 'expired');
          } else if (event === 'transaction.meeting.failed') {
            // Proof la marca como "Attempted" (ver FINAL_STATUSES arriba).
            // Los webhooks pueden llegar repetidos o en desorden: nunca se
            // "regresa" una sesión que ya terminó.
            if (!FINAL_STATUSES.has(match.status)) match.status = 'intento_fallido';
          } else if (event === 'transaction.meeting.requested' || event === 'transaction.meeting.created' || event === 'notary.signer_ready') {
            if (!FINAL_STATUSES.has(match.status)) match.status = 'en_reunion_con_notario';
          } else if (event === 'transaction.sent_to_signer') {
            match.status = 'enviado_a_notario_proof';
          }
          match.history.push({ event: `proof:${event}`, at: new Date().toISOString() });
          // Falló la verificación de identidad: se avisa UNA vez por sesión
          // para escribirle al cliente mientras todavía está intentando.
          const idFailed = event === 'transaction.signer.kba_failed' || /automated_identity_verification_by_idv_service_failed$/.test(String(event));
          if (idFailed && !match.proof.idAlertAt && !FINAL_STATUSES.has(match.status)) {
            match.proof.idAlertAt = new Date().toISOString();
            followUp = { session: match, reasonKey: 'id_fallida' };
          }
          await txn.saveSession(match);
          if (needsFollowUpAlert(before, match.status)) {
            followUp = { session: match, reasonKey: match.status === 'intento_fallido' ? 'intento_fallido' : event };
          }
        });
        // Fuera del lock: el correo no debe retrasar la respuesta a Proof.
        if (followUp) notifyAdminFollowUp(followUp.session, followUp.reasonKey).catch((e) => console.error('Aviso de seguimiento:', e.message));
      } else {
        console.warn(`Webhook de Proof.com para transacción sin sesión local: ${transactionId} (${event})`);
      }
      return send(res, 200, { received: true });
    } catch (e) {
      if (e.message === 'PAYLOAD_TOO_LARGE') return send(res, 413, { error: 'Payload demasiado grande' });
      console.error('Error procesando webhook de Proof.com:', e.message);
      return send(res, 500, { error: 'Error interno' });
    }
  }

  // Registra (una sola vez, como paso de configuración) la suscripción de
  // webhooks v2 de Proof.com apuntando a /webhooks/proof — sin esto, Proof
  // nunca avisa a Firmaza cuando una transacción cambia de estado, y el sitio
  // depende solo de que el propio firmante haga polling de /proof-status.
  // Protegido con ADMIN_SECRET (no con NOTARY_ACCESS_CODE: esto es
  // configuración de infraestructura, no algo que un notario deba poder
  // hacer) para que no cualquiera pueda registrar webhooks arbitrarios en la
  // cuenta de Proof.com de Firmaza. Sin ADMIN_SECRET configurado, la ruta
  // queda cerrada (fail closed).
  if (pathname === '/admin/register-proof-webhook' && req.method === 'POST') {
    const adminSecret = process.env.ADMIN_SECRET;
    const provided = req.headers['x-admin-secret'];
    if (!adminSecret || !provided || !timingSafeStringEqual(provided, adminSecret)) {
      return send(res, 401, { error: 'No autorizado' });
    }
    try {
      const origin = trustedOrigin(req);
      const result = await proofRon.registerWebhook(`${origin}/webhooks/proof`);
      if (!result) return send(res, 400, { error: 'PROOF_API_KEY no está configurada en el servidor' });
      return send(res, 200, { ok: true, result });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }

  // Solo lectura — para confirmar qué webhooks quedaron registrados de verdad
  // en la cuenta de Proof.com (útil porque /admin/register-proof-webhook
  // devuelve error si ya existe una suscripción para esa URL, sin decir a
  // qué eventos está suscrita esa suscripción existente).
  if (pathname === '/admin/list-proof-webhooks' && req.method === 'GET') {
    const adminSecret = process.env.ADMIN_SECRET;
    const provided = req.headers['x-admin-secret'];
    if (!adminSecret || !provided || !timingSafeStringEqual(provided, adminSecret)) {
      return send(res, 401, { error: 'No autorizado' });
    }
    try {
      const result = await proofRon.listWebhooks();
      if (!result) return send(res, 400, { error: 'PROOF_API_KEY no está configurada en el servidor' });
      return send(res, 200, { ok: true, result });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }

  // Reembolso manual — para casos que a propósito NO califican para el
  // reembolso automático de refundSessionIfEligible (ej. 'canceled': el
  // firmante se arrepintió a mitad de la videollamada, o cualquier otro caso
  // donde Ricardo decide reembolsar por su cuenta). Protegido con
  // ADMIN_SECRET, igual que los otros /admin/*: esto mueve dinero real, así
  // que no puede quedar abierto a nadie con el id de la sesión.
  // --- Programa de referidos: página y API de administración -------------
  // La página en sí no tiene nada secreto (pide el ADMIN_SECRET al abrirla
  // y lo manda en cada llamada como x-admin-secret); todos los datos pasan
  // por las rutas /admin/api/* de abajo, que sí exigen el secreto.
  // Atajo: /admin lleva al panel (el enlace discreto del pie de página).
  if ((pathname === '/admin' || pathname === '/admin/') && req.method === 'GET') {
    res.writeHead(302, { Location: '/admin/notarizaciones', 'X-Robots-Tag': 'noindex, nofollow' });
    return res.end();
  }
  // --- Notarizaciones (panel → pestaña "Notarizaciones") ------------------
  if (pathname === '/admin/notarizaciones' && req.method === 'GET') {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    return serveStatic(req, res, path.join(PUBLIC_DIR, 'admin-referidos.html'));
  }
  if (pathname === '/admin/api/notarizations' && req.method === 'GET') {
    if (!(await isAdminRequest(req))) return send(res, 401, { error: 'No autorizado' });
    try {
      const scope = u.searchParams.get('scope') === 'all' ? 'all' : 'paid';
      const rows = await db.listSessionsForAdmin(scope);
      return send(res, 200, { scope, notarizations: rows.map(adminSessionView) }, { 'Cache-Control': 'no-store' });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }
  // Vuelve a consultar en Proof.com todas las que no han terminado — por si
  // algún webhook no llegó. Solo actualiza estados (no reembolsa).
  if (pathname === '/admin/api/notarizations/sync' && req.method === 'POST') {
    if (!(await isAdminRequest(req))) return send(res, 401, { error: 'No autorizado' });
    try {
      const open = await db.getOpenProofSessions(50);
      let checked = 0, changed = 0;
      const errors = [];
      for (const { id: sid, transactionId } of open) {
        try {
          const tx = await proofRon.getTransactionStatus(transactionId);
          if (!tx) continue;
          checked++;
          await db.withSessionLock(sid, async (txn) => {
            const sess = await txn.getSession();
            if (!sess || !sess.proof) return;
            const before = sess.status;
            applyProofTransaction(sess, tx);
            if (sess.status !== before) {
              changed++;
              sess.history.push({ event: 'sincronizado_con_proof', at: new Date().toISOString(), from: before, to: sess.status });
            }
            await txn.saveSession(sess);
          });
        } catch (e) {
          errors.push({ id: sid, error: e.message });
        }
      }
      return send(res, 200, { checked, changed, errors, proofConfigured: !!process.env.PROOF_API_KEY });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }
  // Estado en vivo de UNA notarización en Proof.com, más el enlace de acceso
  // del cliente (para reenviárselo por WhatsApp). El enlace no se guarda.
  const adminProofMatch = pathname.match(/^\/admin\/api\/notarizations\/([a-f0-9]+)\/proof$/);
  if (adminProofMatch && req.method === 'POST') {
    if (!(await isAdminRequest(req))) return send(res, 401, { error: 'No autorizado' });
    try {
      const out = await db.withSessionLock(adminProofMatch[1], async (txn) => {
        const sess = await txn.getSession();
        if (!sess) return { notFound: true };
        if (!sess.proof?.transactionId) return { noProof: true };
        const tx = await proofRon.getTransactionStatus(sess.proof.transactionId);
        if (!tx) return { notConfigured: true };
        applyProofTransaction(sess, tx);
        await txn.saveSession(sess);
        const signer = tx.signer_info || (Array.isArray(tx.signers) ? tx.signers[0] : null) || {};
        return {
          status: tx.status || '',
          detailedStatus: tx.detailed_status || '',
          accessLink: signer.transaction_access_link || tx.transaction_access_link || '',
          session: adminSessionView(sess),
        };
      });
      if (out.notFound) return send(res, 404, { error: 'Sesión no encontrada' });
      if (out.noProof) return send(res, 400, { error: 'Esta sesión no tiene transacción en Proof.com' });
      if (out.notConfigured) return send(res, 400, { error: 'PROOF_API_KEY no está configurada en el servidor' });
      return send(res, 200, out, { 'Cache-Control': 'no-store' });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }
  // Estadísticas generales del sitio (visitas, rendimiento, notarizaciones).
  if (pathname === '/admin/api/stats' && req.method === 'GET') {
    if (!(await isAdminRequest(req))) return send(res, 401, { error: 'No autorizado' });
    try {
      const days = Math.min(Math.max(parseInt(u.searchParams.get('days'), 10) || 30, 1), 365);
      const [stats, dbPingMs] = await Promise.all([db.getSiteStats(days), db.pingDb()]);
      return send(res, 200, {
        days,
        ...stats,
        server: {
          uptimeSeconds: Math.round((Date.now() - SERVER_STARTED_AT) / 1000),
          memoryMb: Math.round(process.memoryUsage().rss / 1048576),
          dbPingMs,
          node: process.version,
        },
      }, { 'Cache-Control': 'no-store' });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }
  if (pathname === '/admin/referidos' && req.method === 'GET') {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    return serveStatic(req, res, path.join(PUBLIC_DIR, 'admin-referidos.html'));
  }
  if (pathname === '/admin/api/request-link' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: 'Escribe un correo válido' });
      // Misma respuesta sea o no un correo de admin — para no revelar cuáles lo son.
      const generic = { ok: true, message: 'Si ese correo tiene acceso, te llegará un enlace en unos segundos.' };
      if (!adminEmails().includes(email)) return send(res, 200, generic);
      if ((await db.countActiveMagicLinksForEmail(email)) >= 5) {
        return send(res, 429, { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' });
      }
      const token = crypto.randomBytes(32).toString('hex');
      await db.createMagicLink(token, email, new Date(Date.now() + 15 * 60 * 1000).toISOString(), 'admin');
      // OJO: a diferencia del enlace de cliente, en modo demo el enlace de
      // admin NUNCA se devuelve en la respuesta (solo se imprime en los logs
      // del servidor) — si no, cualquiera podría entrar sin tener el correo.
      await sendMagicLinkEmail(email, `${trustedOrigin(req)}/admin/verify?token=${token}`);
      return send(res, 200, generic);
    } catch (e) {
      console.error('[admin] No se pudo enviar el enlace de acceso:', e.message);
      return send(res, 500, { error: 'No pudimos enviar el correo. Inténtalo de nuevo en unos minutos.' });
    }
  }
  if (pathname === '/admin/verify' && req.method === 'GET') {
    const token = u.searchParams.get('token') || '';
    try {
      const link = await db.getMagicLink(token);
      const valid = link && !link.used && link.purpose === 'admin'
        && new Date(link.expiresAt).getTime() >= Date.now()
        && adminEmails().includes(String(link.email).toLowerCase());
      if (!valid) {
        res.writeHead(302, { Location: '/admin/referidos?error=enlace_invalido' });
        return res.end();
      }
      await db.markMagicLinkUsed(token);
      const sessionToken = crypto.randomBytes(32).toString('hex');
      await db.createLoginSession(sessionToken, link.email, ADMIN_SESSION_CLIENT_ID,
        new Date(Date.now() + ADMIN_SESSION_SECONDS * 1000).toISOString());
      res.writeHead(302, { Location: '/admin/referidos', 'Set-Cookie': adminCookieHeader(req, sessionToken, ADMIN_SESSION_SECONDS) });
      return res.end();
    } catch (e) {
      console.error('Error en /admin/verify:', e.message);
      res.writeHead(302, { Location: '/admin/referidos?error=enlace_invalido' });
      return res.end();
    }
  }
  if (pathname === '/admin/api/me' && req.method === 'GET') {
    const admin = await getAdminFromRequest(req).catch(() => null);
    return send(res, 200, admin ? { authenticated: true, email: admin.email } : { authenticated: false });
  }
  if (pathname === '/admin/api/logout' && req.method === 'POST') {
    const token = parseCookies(req)[ADMIN_COOKIE];
    if (token) await db.deleteLoginSession(token).catch(() => {});
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': adminCookieHeader(req, '', 0) });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (pathname.startsWith('/admin/api/referral')) {
    if (!(await isAdminRequest(req))) {
      return send(res, 401, { error: 'No autorizado' });
    }
    try {
      if (pathname === '/admin/api/referral-stats' && req.method === 'GET') {
        return send(res, 200, { stats: await db.getReferralStats() });
      }
      if (pathname === '/admin/api/referral-codes' && req.method === 'GET') {
        return send(res, 200, { codes: await db.listReferralCodes() });
      }
      if (pathname === '/admin/api/referral-codes' && req.method === 'POST') {
        const body = await readBody(req);
        const code = normalizeReferralCode(body.code);
        if (!REFERRAL_CODE_RE.test(code)) {
          return send(res, 400, { error: 'El código debe tener de 3 a 20 letras, números, guion o guion bajo (sin espacios).' });
        }
        const influencerName = String(body.influencerName || '').trim().slice(0, 120);
        if (!influencerName) return send(res, 400, { error: 'Falta el nombre del influencer.' });
        const created = await db.createReferralCode({
          code,
          influencerName,
          influencerEmail: String(body.influencerEmail || '').trim().slice(0, 200),
          payoutInfo: String(body.payoutInfo || '').trim().slice(0, 200),
        });
        if (!created) return send(res, 409, { error: 'Ese código ya existe.' });
        return send(res, 200, { code: created });
      }
      const codeMatch = pathname.match(/^\/admin\/api\/referral-codes\/([A-Za-z0-9_-]{3,20})$/);
      if (codeMatch && req.method === 'POST') {
        const body = await readBody(req);
        const updated = await db.updateReferralCode(codeMatch[1], {
          active: typeof body.active === 'boolean' ? body.active : undefined,
          payoutInfo: body.payoutInfo != null ? String(body.payoutInfo).slice(0, 200) : undefined,
          influencerEmail: body.influencerEmail != null ? String(body.influencerEmail).slice(0, 200) : undefined,
          influencerName: body.influencerName ? String(body.influencerName).slice(0, 120) : undefined,
        });
        if (!updated) return send(res, 404, { error: 'Código no encontrado' });
        return send(res, 200, { code: updated });
      }
      if (pathname === '/admin/api/referral-report' && req.method === 'GET') {
        const month = u.searchParams.get('month') || '';
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return send(res, 400, { error: 'Mes no válido (usa YYYY-MM).' });
        const [sessions, payouts, codes] = await Promise.all([
          db.getEarnedReferralSessions(month),
          db.getReferralPayouts(month),
          db.listReferralCodes(),
        ]);
        const byCode = new Map();
        for (const row of sessions) {
          if (!byCode.has(row.code)) byCode.set(row.code, { code: row.code, referrals: 0, amountCents: 0, sessions: [] });
          const entry = byCode.get(row.code);
          entry.referrals += 1;
          entry.amountCents += row.commissionCents || REFERRAL_COMMISSION_CENTS;
          entry.sessions.push({ sessionId: row.sessionId, signerName: row.signerName, earnedAt: row.earnedAt });
        }
        const codeInfo = new Map(codes.map((c) => [c.code, c]));
        const payoutByCode = new Map(payouts.map((p) => [p.code, p]));
        const rows = [...byCode.values()].map((e) => ({
          ...e,
          influencerName: codeInfo.get(e.code)?.influencerName || '',
          influencerEmail: codeInfo.get(e.code)?.influencerEmail || '',
          payoutInfo: codeInfo.get(e.code)?.payoutInfo || '',
          payout: payoutByCode.get(e.code) || null,
        }));
        return send(res, 200, { month, rows });
      }
      if (pathname === '/admin/api/referral-payouts' && req.method === 'POST') {
        const body = await readBody(req);
        const month = String(body.month || '');
        const code = normalizeReferralCode(body.code);
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !REFERRAL_CODE_RE.test(code)) {
          return send(res, 400, { error: 'Falta el código o el mes.' });
        }
        // El monto se recalcula aquí (no se confía en el navegador).
        const sessions = (await db.getEarnedReferralSessions(month)).filter((r) => r.code === code);
        if (!sessions.length) return send(res, 400, { error: 'Ese influencer no tiene comisiones ese mes.' });
        const amountCents = sessions.reduce((sum, r) => sum + (r.commissionCents || REFERRAL_COMMISSION_CENTS), 0);
        const saved = await db.markReferralPayoutPaid({
          code, month, amountCents, referrals: sessions.length, note: String(body.note || '').slice(0, 300),
        });
        if (!saved) return send(res, 409, { error: 'Ese pago ya estaba marcado.' });
        return send(res, 200, { ok: true, amountCents, referrals: sessions.length });
      }
      return send(res, 404, { error: 'No encontrado' });
    } catch (e) {
      if (e.message === 'PAYLOAD_TOO_LARGE') return send(res, 413, { error: 'Payload demasiado grande' });
      return send(res, 500, { error: e.message });
    }
  }

  const refundMatch = pathname.match(/^\/admin\/sessions\/([a-f0-9]+)\/refund$/);
  if (refundMatch && req.method === 'POST') {
    // ADMIN_SECRET (uso técnico) o la sesión del panel de administración
    // (botón "Reembolsar" en /admin/notarizaciones). La cookie del panel es
    // SameSite=Lax, así que otro sitio no puede disparar este POST.
    if (!(await isAdminRequest(req))) {
      return send(res, 401, { error: 'No autorizado' });
    }
    const sessionId = refundMatch[1];
    try {
      const body = await readBody(req);
      // Cualquier código fuera de esta lista cae a 'admin_manual' — no se
      // deja que el body elija un texto arbitrario para REFUND_REASONS, ese
      // catálogo es fijo a propósito (mismo motivo que PRICE_CATALOG: nada
      // que venga del cliente decide texto que después se usa para explicar
      // un movimiento de dinero real).
      const reasonCode = ['declined', 'expired', 'canceled'].includes(body.reasonCode) ? body.reasonCode : 'admin_manual';
      const result = await db.withSessionLock(sessionId, async (txn) => {
        const s = await txn.getSession();
        if (!s) return { notFound: true };
        if (s.payment?.mode !== 'square' || !s.payment?.paidAt) {
          return { error: 'Esta sesión no tiene un pago real de Square para reembolsar (¿modo demo, o todavía no pagada?).' };
        }
        if (s.payment?.refund) {
          return { error: 'Esta sesión ya fue reembolsada.', refund: s.payment.refund };
        }
        const refund = await refundSessionIfEligible(s, reasonCode);
        if (refund && s.payment) delete s.payment.refundPending;
        await txn.saveSession(s);
        if (!refund) {
          return { error: 'No se pudo procesar el reembolso — revisa los logs del servidor (falta payment_id, o Square rechazó la solicitud).' };
        }
        return { refund, session: s };
      });
      if (result.notFound) return send(res, 404, { error: 'Sesión no encontrada' });
      if (result.error) return send(res, 400, { error: result.error, refund: result.refund || null });
      return send(res, 200, { ok: true, refund: result.refund, session: adminSessionView(result.session) });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  }

  if (pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, pathname, u.searchParams);
    } catch (e) {
      if (e.message === 'PAYLOAD_TOO_LARGE') return send(res, 413, { error: 'Archivo demasiado grande' });
      send(res, 500, { error: e.message });
    }
    return;
  }

  // Documentos/firmas guardados en la base de datos (antes: archivos sueltos
  // en disco bajo data/uploads/ — ver nota de persistencia arriba).
  if (pathname.startsWith('/uploads/')) {
    const fileId = decodeURIComponent(pathname.replace('/uploads/', ''));
    try {
      const file = await db.getFile(fileId);
      if (!file) return send(res, 404, { error: 'No encontrado' });
      // sanitizeUploadContentType() de nuevo aquí, en defensa en profundidad:
      // así, aunque algún día otro punto del código guarde un content-type
      // sin pasar por ahí (o queden filas viejas guardadas antes de este
      // arreglo), esta ruta nunca sirve HTML/SVG/JS ejecutable.
      res.writeHead(200, { 'Content-Type': sanitizeUploadContentType(file.contentType) });
      return res.end(file.data);
    } catch (e) {
      console.error('Error sirviendo /uploads/:', e.message);
      return send(res, 500, { error: 'Error interno' });
    }
  }

  // Rutas de páginas (SPA con rutas "bonitas")
  const routes = {
    '/': 'index.html',
    '/app': 'app.html',
    '/cuenta': 'cuenta.html',
    '/terminos': 'terminos.html',
    '/privacidad': 'privacidad.html',
    '/en': 'en.html',
  };
  // Panel de notario: no está enlazado en ningún lado y vive en una ruta
  // secreta configurable (NOTARY_PANEL_PATH en Render) para que clientes u
  // otras personas no lleguen a él por casualidad — el repo es público, así
  // que la ruta NO se escribe aquí. Sin la variable, sigue en /notario.
  // Además sigue protegido por NOTARY_ACCESS_CODE y no se indexa en Google.
  if (pathname === NOTARY_PANEL_PATH) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    return serveStatic(req, res, path.join(PUBLIC_DIR, 'notario.html'));
  }
  if (pathname === '/notario.html' || pathname === '/notario' || pathname === '/notario/') {
    return send(res, 404, { error: 'No encontrado' });
  }
  if (routes[pathname]) {
    return serveStatic(req, res, path.join(PUBLIC_DIR, routes[pathname]));
  }

  // Guías en español (SEO): /guias y /guias/<slug> sin la extensión .html
  if (pathname === '/guias' || pathname === '/guias/') {
    return serveStatic(req, res, path.join(PUBLIC_DIR, 'guias', 'index.html'));
  }
  const guia = pathname.match(/^\/guias\/([a-z0-9-]+)\/?$/);
  if (guia) {
    const guiaPath = path.join(PUBLIC_DIR, 'guias', guia[1] + '.html');
    if (fs.existsSync(guiaPath)) return serveStatic(req, res, guiaPath);
  }

  // Blog en español (SEO): /blog y /blog/<slug> sin la extensión .html
  if (pathname === '/blog' || pathname === '/blog/') {
    return serveStatic(req, res, path.join(PUBLIC_DIR, 'blog', 'index.html'));
  }
  const post = pathname.match(/^\/blog\/([a-z0-9-]+)\/?$/);
  if (post) {
    const postPath = path.join(PUBLIC_DIR, 'blog', post[1] + '.html');
    if (fs.existsSync(postPath)) return serveStatic(req, res, postPath);
  }

  // Archivos estáticos (css/js/imágenes)
  const staticPath = path.join(PUBLIC_DIR, pathname);
  if (staticPath.startsWith(PUBLIC_DIR) && fs.existsSync(staticPath) && fs.statSync(staticPath).isFile()) {
    return serveStatic(req, res, staticPath);
  }

  return send(res, 404, { error: 'Página no encontrada' });
});

// ---------------------------------------------------------------------------
// Vigilante de notarizaciones atoradas. Caso que lo motivó (dic 2026): un
// cliente pagó a las 10:15 PM y pasó 10 horas fallando la verificación de
// identidad de Proof sin que nadie en Firmaza se enterara. Cada 5 minutos se
// revisan las notarizaciones enviadas a Proof hace más de STUCK_ALERT_MINUTES
// (30 por defecto) que todavía no llegan a la videollamada; si en Proof
// siguen sin avanzar, se avisa UNA vez a ADMIN_EMAILS con el teléfono del
// cliente. El servicio de Render está siempre encendido (plan de pago), así
// que el intervalo corre de verdad.
// ---------------------------------------------------------------------------
const STUCK_ALERT_MINUTES = Math.max(parseInt(process.env.STUCK_ALERT_MINUTES, 10) || 30, 5);
async function checkStuckNotarizations() {
  if (!process.env.PROOF_API_KEY) return;
  const candidates = await db.getStuckProofCandidates(STUCK_ALERT_MINUTES);
  for (const { id } of candidates) {
    try {
      let alert = null;
      await db.withSessionLock(id, async (txn) => {
        const sess = await txn.getSession();
        if (!sess || !sess.proof || sess.proof.stuckAlertAt || sess.status !== 'enviado_a_notario_proof') return;
        const tx = await proofRon.getTransactionStatus(sess.proof.transactionId).catch(() => null);
        const before = sess.status;
        if (tx) applyProofTransaction(sess, tx);
        sess.proof.stuckAlertAt = new Date().toISOString();
        if (sess.status === before) {
          sess.history.push({ event: 'aviso_sin_avance', at: sess.proof.stuckAlertAt, detailedStatus: tx?.detailed_status || null });
          alert = sess;
        } else if (needsFollowUpAlert(before, sess.status)) {
          alert = sess;
        }
        await txn.saveSession(sess);
      });
      if (alert) await notifyAdminFollowUp(alert, alert.status === 'enviado_a_notario_proof' ? 'sin_avance' : alert.status);
    } catch (e) {
      console.error(`Vigilante: sesión ${id}:`, e.message);
    }
  }
}
function startStuckWatcher() {
  const run = () => checkStuckNotarizations().catch((e) => console.error('Vigilante de notarizaciones:', e.message));
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, 5 * 60 * 1000).unref();
}

db.migrate()
  .then(() => {
    console.log('Base de datos: tablas listas (Postgres)');
    server.listen(PORT, () => {
      console.log(`Firmaza corriendo en http://localhost:${PORT}`);
      console.log(process.env.SQUARE_ACCESS_TOKEN ? 'Square: modo real' : 'Square: modo demo (sin SQUARE_ACCESS_TOKEN)');
      console.log(process.env.RESEND_API_KEY ? 'Correo (enlaces mágicos): modo real' : 'Correo (enlaces mágicos): modo demo (sin RESEND_API_KEY, el enlace se imprime aquí en la consola)');
      startStuckWatcher();
      // Registra el webhook de Proof al arrancar (no hace nada si ya existe).
      if (process.env.PROOF_API_KEY) {
        const origin = (process.env.PUBLIC_ORIGIN || 'https://firmaza.com').trim().replace(/\/$/, '');
        proofRon.ensureWebhook(`${origin}/webhooks/proof`).then((r) => console.log('Proof.com webhook:', JSON.stringify(r))).catch((e) => console.error('Proof.com webhook:', e.message));
      }
    });
  })
  .catch((e) => {
    console.error('No se pudo preparar la base de datos (revisa DATABASE_URL):', e.message);
    process.exit(1);
  });
