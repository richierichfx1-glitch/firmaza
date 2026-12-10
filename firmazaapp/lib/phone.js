/**
 * Teléfono / WhatsApp del firmante.
 * =============================================================================
 * El formulario de /app pide el teléfono con un selector de país (+1, +52,
 * +502…) y el número aparte. Aquí se arma en formato internacional E.164
 * ("+18165551234"), que es lo que acepta Proof.com en `phone_number` y lo que
 * necesita un enlace de WhatsApp (wa.me/18165551234).
 *
 * Si el cliente escribe el número completo empezando con "+", se respeta tal
 * cual y se ignora el selector de país.
 */

// Países que más usan los clientes de Firmaza (el selector de /app usa esta
// misma lista). +1 cubre EE.UU., Puerto Rico, Canadá y República Dominicana.
const COUNTRY_CODES = [
  { code: '1', label: 'EE.UU. / Puerto Rico (+1)' },
  { code: '52', label: 'México (+52)' },
  { code: '502', label: 'Guatemala (+502)' },
  { code: '503', label: 'El Salvador (+503)' },
  { code: '504', label: 'Honduras (+504)' },
  { code: '505', label: 'Nicaragua (+505)' },
  { code: '506', label: 'Costa Rica (+506)' },
  { code: '507', label: 'Panamá (+507)' },
  { code: '57', label: 'Colombia (+57)' },
  { code: '58', label: 'Venezuela (+58)' },
  { code: '593', label: 'Ecuador (+593)' },
  { code: '51', label: 'Perú (+51)' },
  { code: '53', label: 'Cuba (+53)' },
  { code: '591', label: 'Bolivia (+591)' },
  { code: '56', label: 'Chile (+56)' },
  { code: '54', label: 'Argentina (+54)' },
  { code: '595', label: 'Paraguay (+595)' },
  { code: '598', label: 'Uruguay (+598)' },
  { code: '34', label: 'España (+34)' },
];

const digitsOnly = (v) => String(v == null ? '' : v).replace(/\D+/g, '');

/**
 * Devuelve { e164 } si el número es válido, o { error } con un mensaje en
 * español para mostrarle al cliente. Un número vacío devuelve { e164: '' }.
 */
function normalizePhone(countryCode, raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text) return { e164: '' };

  let cc;
  let national;
  if (text.startsWith('+') || text.startsWith('00')) {
    // Número internacional completo: no sabemos dónde termina el código de
    // país, así que solo se valida la longitud total (E.164: máximo 15).
    const all = digitsOnly(text).replace(/^00/, '');
    if (all.length < 8 || all.length > 15) return { error: 'Revisa tu número de teléfono: parece incompleto.' };
    return { e164: `+${all}` };
  }

  cc = digitsOnly(countryCode) || '1';
  national = digitsOnly(text);
  if (cc === '1') {
    // Mucha gente escribe el 1 de larga distancia: 1-816-555-1234.
    if (national.length === 11 && national.startsWith('1')) national = national.slice(1);
    if (national.length !== 10) return { error: 'Escribe tu número de 10 dígitos (código de área + número).' };
  } else {
    // Quien escribe el código de país dentro del número (52 55 1234 5678).
    if (national.startsWith(cc) && national.length - cc.length >= 8) national = national.slice(cc.length);
    national = national.replace(/^0+/, '');
    if (national.length < 6 || national.length > 13) return { error: 'Revisa tu número de teléfono: parece incompleto.' };
  }
  if (cc.length + national.length > 15) return { error: 'Revisa tu número de teléfono: tiene demasiados dígitos.' };
  return { e164: `+${cc}${national}` };
}

/** "+18165551234" -> "(816) 555-1234"; otros países -> "+52 5512345678". */
function formatPhone(e164) {
  const d = digitsOnly(e164);
  if (!d) return '';
  if (d.length === 11 && d.startsWith('1')) return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  const known = COUNTRY_CODES.map((c) => c.code).sort((a, b) => b.length - a.length).find((c) => d.startsWith(c) && c !== '1');
  return known ? `+${known} ${d.slice(known.length)}` : `+${d}`;
}

/** Enlace de WhatsApp (sin el "+"), o '' si no hay número. */
function whatsappLink(e164, text) {
  const d = digitsOnly(e164);
  if (!d) return '';
  return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

module.exports = { COUNTRY_CODES, normalizePhone, formatPhone, whatsappLink, digitsOnly };
