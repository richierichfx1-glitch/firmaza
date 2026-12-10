/**
 * Integración real con Proof.com (antes Notarize.com) — Business API v1/v2.
 * =============================================================================
 * A diferencia de BlueNotary y NotaryCam, la cuenta de negocio de Ricardo en
 * Proof.com ("Firmaza", organización ord7gqygz) SÍ tiene autoservicio real:
 * Settings → API Keys genera llaves al instante, sin hablar con ventas.
 *
 * Documentación usada para este archivo:
 *   - Auth y llaves:        https://dev.proof.com/docs/api-keys
 *   - Quickstart negocio:   https://dev.proof.com/docs/business-quick-start
 *   - Crear transacción:    https://dev.proof.com/reference/createtransaction
 *   - Consultar transacción: https://dev.proof.com/reference/gettransaction
 *   - Webhooks v2:          https://dev.proof.com/docs/webhooks-v2
 *
 * Cómo funciona el flujo con Proof (distinto al demo WebRTC propio):
 *   1. Firmaza crea una "transaction" con el documento (URL pública) y el
 *      correo del firmante.
 *   2. Proof le manda automáticamente al firmante un correo (y SMS si hay
 *      teléfono) invitándolo a conectarse con un notario por video dentro de
 *      la propia app de Proof (no dentro de firmaza.com).
 *   3. Un notario de la Red de Proof (Notarize Network) — o el propio Ricardo,
 *      si el firmante entra durante su turno — atiende la sesión, verifica
 *      identidad y notariza.
 *   4. Proof avisa a firmaza.com por webhook cuando cambia el estado
 *      (enviado, en reunión, completado, documentos liberados).
 *
 * IMPORTANTE — sobre quién notariza: la cuenta actual de Ricardo (plan
 * self-serve de "Firmaza") NO incluye la función "in-house notaries" (eso
 * está bloqueado detrás de un plan de pago — ver Settings → Notary Settings
 * en el panel de Proof for Notaries, botón "View plans"). Eso significa que,
 * mientras no se actualice el plan, las transacciones creadas por la API se
 * asignan a CUALQUIER notario disponible de la Red de Proof, no exclusivamente
 * a Ricardo. Se puede acotar (no garantizar) con `PROOF_ALLOWED_NOTARY_STATES`
 * (p. ej. "MO") para que solo tomen la sesión notarios comisionados en ese
 * estado — pero eso requiere que Proof lo tenga habilitado para la cuenta.
 * Si más adelante Ricardo confirma que puede fijar su propio notary_id (por
 * ejemplo tras hablar con soporte de Proof o actualizar de plan), se puede
 * pasar por PROOF_NOTARY_ID.
 */

const PROOF_BASE_URL = (process.env.PROOF_API_BASE_URL || 'https://api.proof.com/v1').replace(/\/$/, '');
const names = require('../lib/names');
const PROOF_BASE_URL_V2 = PROOF_BASE_URL.replace(/\/v1$/, '/v2');

function splitName(fullName) {
    return names.toProofName(names.splitFullName(fullName));
}

async function proofFetch(url, { apiKey, method = 'GET', body } = {}) {
    const resp = await fetch(url, {
          method,
          signal: AbortSignal.timeout(15000),
          headers: {
                  ApiKey: apiKey,
                  'Content-Type': 'application/json',
                  Accept: 'application/json',
          },
          body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    let rawText = null;
    try {
          rawText = await resp.text();
          json = rawText ? JSON.parse(rawText) : null;
    } catch { /* respuesta vacía o no-JSON: nos quedamos con rawText tal cual */ }
    if (!resp.ok) {
          // Antes esto colapsaba cualquier error sin uno de esos tres campos
          // exactos a un simple "HTTP 422", sin decir por qué Proof.com
          // rechazó la solicitud — deja el cuerpo completo (o el texto crudo,
          // si no era JSON válido) para poder diagnosticar de verdad.
          const detail = json?.message || json?.error || json?.errors?.[0]?.message
            || (json ? JSON.stringify(json) : null) || rawText || `HTTP ${resp.status}`;
          const err = new Error(`Proof.com: ${detail}`);
          err.status = resp.status; // para saber si Proof RECHAZÓ (4xx) y nada se creó
          throw err;
    }
    return json;
}

// Número de ayuda (WhatsApp / llamadas / textos) que se le muestra al
// firmante en el correo de Proof y en /app. Por defecto el de la oficina.
const SUPPORT_PHONE_DISPLAY = process.env.SUPPORT_PHONE_DISPLAY || '(816) 380-9868';

// Proof coloca el botón naranja "Sign document now" ARRIBA del mensaje, así
// que el texto no debe decir "botón de abajo"; el resto de la plantilla de
// Proof es solo en inglés (la API no tiene idioma — ver README).
//
// Lección del caso de dic 2026 (un firmante que habla inglés recibió todo en
// español y se atoró 10 horas en la verificación de identidad sin saber a
// quién pedir ayuda): el mensaje va en el idioma del firmante, explica ANTES
// qué va a necesitar para la verificación y deja visible cómo pedir ayuda.
const SIGNER_MESSAGES = {
  es: {
    subject: (first) => `${first || 'Hola'}, tu documento de Firmaza está listo para notarizar`,
    body:
      '**Para empezar:** pulsa el botón naranja **"Sign document now"** (Firmar documento ahora) que aparece ARRIBA de este mensaje. Esa parte del correo y las pantallas de Proof.com (nuestro proveedor de notarización) están en inglés.\n\n' +
      '**Ten a la mano antes de empezar:**\n' +
      '- Tu identificación **física y vigente**: licencia de conducir, ID estatal, pasaporte (también de otro país) o green card. No sirven fotocopias ni fotos guardadas.\n' +
      '- Tu número de Social Security o ITIN para unas preguntas de seguridad. Si no tienes, marca **"I don\'t have an SSN or ITIN"** y verifica con fotos de tu ID y una selfie.\n' +
      '- Celular o computadora con cámara y buena conexión. Para la foto de tu ID: buena luz, sin reflejos y con las 4 esquinas visibles.\n\n' +
      '**Para que te atienda un notario en español:** en la pantalla "Ready to meet?", ANTES de pulsar "Start meeting", pulsa el enlace **"Comunícate con un notario hispanohablante"**.\n\n' +
      `**¿Algo no funciona?** (la foto de tu ID, las preguntas o la cámara) Escríbenos por WhatsApp o llámanos al **${SUPPORT_PHONE_DISPLAY}**, o a contacto@firmaza.com, y te ayudamos. Puedes volver a intentarlo sin costo extra.\n\n` +
      'Por seguridad, no reenvíes este correo.',
    notaryNote: 'Signer prefers SPANISH. Please conduct the session in Spanish or transfer to a Spanish-speaking notary.',
  },
  en: {
    subject: (first) => `${first || 'Hi'}, your Firmaza document is ready to notarize`,
    body:
      '**To start:** click the orange **"Sign document now"** button at the top of this email.\n\n' +
      '**Before you begin, have ready:**\n' +
      '- A **physical, unexpired** government photo ID: driver\'s license, state ID, passport (US or foreign) or green card. Photocopies and saved photos are not accepted.\n' +
      '- Your Social Security number or ITIN for a few identity questions. If you don\'t have one, check **"I don\'t have an SSN or ITIN"** and verify with photos of your ID and a selfie.\n' +
      '- A phone or computer with a camera and a stable connection. For your ID photo: good lighting, no glare, all four corners in the frame.\n\n' +
      `**Stuck?** If your ID photo, the questions or your camera don't work, text, call or WhatsApp us at **${SUPPORT_PHONE_DISPLAY}**, or email contacto@firmaza.com, and we'll help you. You can try again at no extra cost.\n\n` +
      'For your security, please do not forward this email.',
    notaryNote: 'Signer speaks ENGLISH. Conduct the session in English; no Spanish-speaking notary is needed.',
  },
};
const DEFAULT_SIGNER_MESSAGE = SIGNER_MESSAGES.es.body;

/**
 * Crea una transacción de notarización real en Proof.com.
 * Devuelve `null` (modo demo) si PROOF_API_KEY no está configurada, igual que
 * bluenotary.js / notarycam.js, para que server.js pueda usar su flujo propio
 * (WebRTC) como respaldo mientras no haya credenciales.
 */
async function createRonSession({ sessionId, signerName, signerNameParts, signerEmail, signerPhone, documentUrl, message, subject, language = 'es', additionalSigners = [] }) {
    const apiKey = process.env.PROOF_API_KEY;
    if (!apiKey) return null;

  if (!signerEmail) throw new Error('Proof.com requiere el correo del firmante para crear la transacción.');
    if (!documentUrl) throw new Error('Proof.com requiere una URL pública del documento a notarizar.');

  // Si el cliente ya separó nombre / segundo nombre / apellidos, se mandan tal
  // cual (Proof acepta middle_name); si no, se adivina con splitName.
  const parts = names.normalizeNameParts(signerNameParts);
  const signerNames = parts && parts.first && parts.last ? names.toProofName(parts) : splitName(signerName);
  const signer = { email: signerEmail, ...signerNames };
    if (signerPhone) signer.phone_number = signerPhone;

  // Firmantes adicionales (p. ej. el otro padre/madre en el permiso de viaje).
  // Proof.com permite varios firmantes en una transacción: cada uno recibe su
  // propia invitación por correo, verifica su identidad y firma frente al
  // notario — juntos en la misma videollamada o por separado ("split
  // signing"). La transacción se completa cuando firman TODOS.
  const extraSigners = (additionalSigners || [])
    .filter((x) => x && x.email)
    .map((x) => {
      const np = names.normalizeNameParts(x.nameParts);
      const o = { email: x.email, ...(np && np.first && np.last ? names.toProofName(np) : splitName(x.name)) };
      if (x.phone) o.phone_number = x.phone;
      return o;
    });

  // NOTA sobre idioma del correo: la API de Proof.com NO tiene un parámetro de
  // idioma/locale. Solo estos dos campos de texto son personalizables — el
  // resto de la plantilla (saludo, "How it works", "Signer Checklist", aviso
  // de reenvío y el pie "About Proof") la genera Proof en inglés fijo y no se
  // puede traducir desde la API. Ver README para el detalle de esta limitación.
  const lang = language === 'en' ? 'en' : 'es';
  const texts = SIGNER_MESSAGES[lang];
  const firstName = signer.first_name || (signerName ? signerName.split(/\s+/)[0] : '');
  const body = {
        external_id: sessionId, // para poder emparejar los webhooks con la sesión de Firmaza
        transaction_name: `Firmaza — ${signerName || signerEmail}`,
        transaction_type: 'Notarización remota (RON) — Firmaza',
        message_subject: subject || texts.subject(firstName),
        message_to_signer: message || texts.body,
        config_id: 'notarization',
        signers: [signer, ...extraSigners],
        documents: [{ resource: documentUrl, requirement: 'notarization' }],
        // Nota para el notario de la red de Proof con el idioma del firmante.
        // Antes la única nota era la general de la cuenta ("todos los
        // firmantes de Firmaza hablan español"), que también le llegaba al
        // notario de un firmante que habla inglés.
        notary_instructions: [{ notary_note: texts.notaryNote.slice(0, 500) }],
  };

  const allowedStates = String(process.env.PROOF_ALLOWED_NOTARY_STATES || '')
      .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    if (allowedStates.length) body.allowed_notary_states = allowedStates;
    if (process.env.PROOF_NOTARY_ID) body.notary_id = process.env.PROOF_NOTARY_ID;

  // Si Proof RECHAZA (4xx: nada se creó) un campo opcional, se reintenta sin
  // él para no detener una notarización ya pagada: la nota al notario (puede
  // requerir que Proof la habilite en la cuenta) o el teléfono. Nunca se
  // reintenta ante un timeout o error de red: la transacción podría haberse
  // creado y se duplicaría.
  const dropped = [];
  let json;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      json = await proofFetch(`${PROOF_BASE_URL}/transactions`, { apiKey, method: 'POST', body });
      break;
    } catch (err) {
      const rejected = err.status >= 400 && err.status < 500;
      if (rejected && body.notary_instructions && (err.status === 403 || /notary_instructions|notary_note/i.test(err.message))) {
        delete body.notary_instructions;
        dropped.push('notary_instructions');
        continue;
      }
      if (rejected && /phone/i.test(err.message) && body.signers.some((x) => x.phone_number)) {
        body.signers = body.signers.map(({ phone_number, ...rest }) => rest);
        dropped.push('phone');
        continue;
      }
      throw err;
    }
  }
  if (!json) throw new Error('Proof.com: no se pudo crear la transacción.');
  return {
        transactionId: json.id,
        status: json.status || 'started',
        dropped,
        raw: json,
  };
}

/** Consulta el estado actual de una transacción ya creada. */
async function getTransactionStatus(transactionId) {
    const apiKey = process.env.PROOF_API_KEY;
    if (!apiKey || !transactionId) return null;
    return proofFetch(`${PROOF_BASE_URL}/transactions/${transactionId}`, { apiKey });
}

/** Lista las suscripciones de webhooks v2 ya configuradas en la cuenta. */
async function listWebhooks() {
    const apiKey = process.env.PROOF_API_KEY;
    if (!apiKey) return null;
    return proofFetch(`${PROOF_BASE_URL_V2}/webhooks`, { apiKey });
}

/**
 * Registra (o reemplaza) la suscripción de webhooks v2 apuntando a
 * `webhookUrl` (debe ser pública, ej. https://firmaza.com/webhooks/proof).
 * Se corre una sola vez como parte de la configuración inicial — no hace
 * falta llamarla en cada arranque del servidor.
 */
async function registerWebhook(webhookUrl, subscriptions) {
    const apiKey = process.env.PROOF_API_KEY;
    if (!apiKey) return null;
    const body = {
          url: webhookUrl,
          subscriptions: subscriptions || [
                  'transaction.created',
                  'transaction.sent_to_signer',
                  'transaction.meeting.requested',
                  'transaction.meeting.created',
                  'transaction.meeting.failed',
                  'transaction.completed',
                  'transaction.released',
                  'transaction.completed_with_rejections',
                  'transaction.declined',
                  'transaction.canceled',
                  'transaction.expired',
                  'notary.signer_ready',
                  'transaction.notary.assigned',
                  // Para avisarle a Firmaza en cuanto un firmante se atora en la
                  // verificación de identidad (ver server.js).
                  'transaction.signer.kba_failed',
                  'transaction.automated_identity_verification_by_idv_service_failed',
                ],
    };
    return proofFetch(`${PROOF_BASE_URL_V2}/webhooks`, { apiKey, method: 'POST', body });
}

const WANTED_EVENTS = [
  'transaction.created', 'transaction.sent_to_signer', 'transaction.meeting.requested',
  'transaction.meeting.created', 'transaction.meeting.failed', 'transaction.completed',
  'transaction.released', 'transaction.completed_with_rejections', 'transaction.declined',
  'transaction.canceled', 'transaction.expired', 'notary.signer_ready', 'transaction.notary.assigned',
  'transaction.signer.kba_failed', 'transaction.automated_identity_verification_by_idv_service_failed',
];

// La respuesta de "listar webhooks" puede venir como arreglo o envuelta.
function webhookList(existing) {
  if (Array.isArray(existing)) return existing;
  for (const k of ['data', 'webhooks', 'items', 'results']) if (Array.isArray(existing?.[k])) return existing[k];
  return [];
}

/**
 * Registra el webhook de Proof solo si no existe ya uno para `webhookUrl`.
 * Se llama al arrancar el servidor, así cambiar PROOF_API_KEY a otra
 * organización no requiere ninguna llamada manual. Nunca lanza excepciones.
 */
async function ensureWebhook(webhookUrl) {
    const apiKey = process.env.PROOF_API_KEY;
    if (!apiKey) return { skipped: 'sin PROOF_API_KEY' };
    try {
        const existing = await listWebhooks();
        if (JSON.stringify(existing || {}).includes(webhookUrl)) {
            // Ya existe: si le faltan eventos nuevos (p. ej. los de
            // verificación de identidad), se actualiza con PUT /v2/webhooks/{id}.
            const hook = webhookList(existing).find((w) => w && w.url === webhookUrl);
            const subs = hook && (hook.subscriptions || hook.events);
            if (!hook || !hook.id || !Array.isArray(subs)) return { skipped: 'ya registrado' };
            const missing = WANTED_EVENTS.filter((e) => !subs.includes(e) && !subs.includes('transaction.*'));
            if (!missing.length) return { skipped: 'ya registrado' };
            // Se agregan de uno en uno: si Proof no reconoce un evento para
            // esta cuenta ("Invalid subscription passed"), rechaza el PUT
            // completo, y así los demás sí quedan. Los rechazados se
            // reintentan en el siguiente arranque (sin costo).
            const current = [...subs];
            const added = [];
            const rejected = [];
            for (const ev of missing) {
                try {
                    await proofFetch(`${PROOF_BASE_URL_V2}/webhooks/${encodeURIComponent(hook.id)}`, {
                        apiKey, method: 'PUT', body: { url: webhookUrl, subscriptions: [...current, ev] },
                    });
                    current.push(ev);
                    added.push(ev);
                } catch (e) {
                    rejected.push(ev);
                }
            }
            return { updated: added.length > 0, added, rejected };
        }
        await registerWebhook(webhookUrl);
        return { registered: true };
    } catch (e) {
        return { error: e.message };
    }
}

/**
 * Verifica la firma HMAC-SHA256 que Proof manda en el header
 * `X-Notarize-Signature` (usa la propia API key como llave de firma por
 * defecto). Regresa `true`/`false`. Requiere el cuerpo RAW (string, antes de
 * hacer JSON.parse) porque la firma se calcula sobre esos bytes exactos.
 */
function verifyWebhookSignature(rawBody, signatureHeader) {
    const apiKey = process.env.PROOF_API_KEY;
    if (!apiKey || !signatureHeader) return false;
    const crypto = require('crypto');
    const expected = crypto.createHmac('sha256', apiKey).update(rawBody, 'utf8').digest('hex');
    try {
          return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signatureHeader, 'hex'));
    } catch {
          return false; // longitudes distintas u otro formato -> no coincide
    }
}

module.exports = { SUPPORT_PHONE_DISPLAY, createRonSession, getTransactionStatus, registerWebhook, listWebhooks, ensureWebhook, verifyWebhookSignature };
