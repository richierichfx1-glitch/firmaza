# Firmaza — prototipo funcional

Notarización en línea (RON) en español, para el mercado latino. Este es un
prototipo **real y funcional** (no un mockup estático): sube documentos,
verifica identidad, cobra, conecta a firmante y notario por video en vivo
(WebRTC), captura la firma electrónica y guarda un registro de auditoría —
todo corriendo de verdad.

## Por qué no tiene `node_modules`

El sandbox donde lo construí no tiene salida a `registry.npmjs.org` (bloqueado
403), así que todo el backend está escrito con **módulos nativos de Node.js
únicamente** — sin Express, sin SDKs de Stripe/Square. Esto es una ventaja
real para ti: no hay que instalar nada, corre con `node server.js` en
cualquier lugar con Node 18+, y es más fácil de auditar.

## Cómo probarlo ahora mismo

```bash
node server.js
# abre http://localhost:8080
```

- `/` — la landing page (marketing)
- `/app` — el flujo del firmante: subir documento → verificar identidad → pagar → video con notario → firmar → confirmación
- `/notario` — el panel donde tus notarios con RON activo toman sesiones de la cola y entran a la videollamada

Sin ninguna variable de entorno configurada, **todo funciona en modo demo**:
el pago no cobra de verdad, la verificación de identidad queda marcada como
"modo de prueba", pero puedes recorrer el flujo completo de principio a fin,
incluyendo una videollamada real por WebRTC entre dos pestañas/dispositivos
(`/app` y `/notario`).

## Qué es real y qué falta conectar

| Pieza | Estado |
|---|---|
| Landing page bilingüe/latina | ✅ Real, terminada |
| Subida de documentos | ✅ Real (se guardan en `data/uploads/`) |
| Firma electrónica (canvas) | ✅ Real, genera PNG + hash de auditoría |
| Videollamada notario↔firmante | ✅ Real (WebRTC + señalización propia), sirve para probar; para producción hace falta un servidor TURN (ver abajo) |
| Cola de notarios | ✅ Real, editable en `data/notaries.json` |
| Pagos con **Square** | 🔶 Código real (Payment Links API vía REST), necesita tu `SQUARE_ACCESS_TOKEN` y `SQUARE_LOCATION_ID` de developer.squareup.com |
| Verificación de identidad (KBA + ID) | 🔶 Punto de integración listo (`runIdentityVerification` en `server.js`), falta elegir proveedor (Stripe Identity, Persona, IDenfy) y sus llaves |
| RON con **Proof.com** | ✅ Conectado de verdad — ver más abajo (⚠️ el correo que Proof le manda al firmante es mayormente en inglés fijo, ver nota abajo) |
| El cliente pide que **Firmaza prepare su documento** | ✅ Real — plantillas autollenadas + carta dictada por el cliente, generadas como PDF real sin ninguna dependencia externa (ver más abajo) |
| RON con **BlueNotary** | 🔶 No se pudo conectar todavía (queda como respaldo) — ver más abajo |
| Dominio `firmaza.com` | ✅ Comprado, apuntado por DNS a Render, con certificado SSL activo |
| Hosting | ✅ Desplegado en Render (plan gratuito) |

## Sobre Proof.com (el proveedor de RON que sí quedó conectado)

A diferencia de BlueNotary y NotaryCam (ambos exigen pasar por su equipo de
ventas empresariales antes de darte credenciales), la cuenta de negocio de
Proof.com para "Firmaza" (organización `ord7gqygz`) **sí tiene autoservicio
real**: Settings → API Keys genera una llave al instante.

Cómo funciona: cuando un firmante sube su documento y paga en `/app`,
`server.js` llama a `POST /api/sessions/:id/notarize`, que crea una
transacción real en Proof.com (`integrations/proof.js`). Proof le manda al
firmante un correo (y SMS si dejó teléfono) para conectarse por video con un
notario y completar la notarización — esa videollamada ocurre dentro de la
app de Proof, no en el WebRTC propio de Firmaza. `server.js` recibe los
eventos de estado (enviado, en reunión, completado) en
`POST /webhooks/proof`, ya registrado contra `https://firmaza.com/webhooks/proof`.

**Importante — quién notaría:** el plan actual (self-serve) de la cuenta no
incluye la función "in-house notaries" (eso requiere actualizar de plan —
está bloqueado en Settings → Notary Settings del panel de Proof for
Notaries). Mientras no se actualice, las transacciones las puede tomar
*cualquier* notario disponible de la Red de Proof, no exclusivamente
Ricardo. Se puede acotar por estado comisionado con
`PROOF_ALLOWED_NOTARY_STATES` (ej. `MO`), pero eso no garantiza que sea él
específicamente. Ver la nota completa en `integrations/proof.js`.

**Importante — idioma del correo que recibe el firmante:** la API de
Proof.com no tiene ningún parámetro de idioma/locale. Lo único que Firmaza
controla es el asunto (`message_subject`) y el mensaje del cuerpo
(`message_to_signer`) — ambos ya están en español en `integrations/proof.js`.
El resto de la plantilla (saludo "Hi [nombre],", la sección "How it works",
el "Signer Checklist", el aviso de no reenviar el correo y el pie "About
Proof" con las marcas Proof/Notarize) la genera Proof.com en inglés fijo y
no se puede traducir vía API — es una limitación de su plataforma, no del
código de Firmaza. Tampoco es blanco-etiqueta al 100%: ese pie de página
expone "Proof" y "Notarize" en vez de mostrar solo "Firmaza".

**Ya se configuró Settings → Brand customization** (panel de Proof for
Notaries) con lo máximo que ese plan permite:
- Brand name = "Firmaza".
- Logo subido (`assets/firmaza-logo.png`, wordmark igual al del sitio: punto
  coral + "Firmaza" en serif sobre el color teal de la marca).
- Estilo de encabezado co-marcado = la opción más discreta disponible
  ("Powered by [ícono pequeño]" en vez del logo completo de Proof). **No
  existe una opción para quitar a Proof del todo en este plan** — las 4
  opciones de encabezado siempre incluyen su marca en algún tamaño.
- Colores de marca (tema web y botones) = teal `#0f3d3e` y coral `#e8583a`,
  los mismos tokens que usa `public/css/style.css`.
- Bloque de bienvenida del firmante (Recipient welcome page → Notarize) con
  título y texto en español, recordándole que puede pedir un notario que
  hable español en la videollamada.

La parte buena: la videollamada de notarización SÍ soporta español — el
firmante puede pedir "Comunícate con un notario hispanohablante" en la
pantalla de la reunión y lo conectan con un notario que habla español (ver
https://support.proof.com/hc/en-us/articles/20011382358935). El mensaje en
español que manda Firmaza (y ahora también el bloque de bienvenida) se lo
recuerda al firmante.

## Que el cliente pida que Firmaza le prepare el documento

Además de subir su propio archivo, el firmante puede pedir en `/app` (paso 1,
pestaña "Ayúdenme a prepararlo") que Firmaza le arme el documento. Esto
generó una pregunta de diseño importante que vale la pena dejar documentada:

**El riesgo real: ejercicio no autorizado de la abogacía.** Un notario sin
licencia de abogado que redacta o decide el contenido de un documento legal
para un cliente comete "unauthorized practice of law" (UPL) — en la mayoría
de los estados de EE.UU. eso tiene sanciones penales, no solo una multa. Las
guías de notarios son explícitas en que preparar poderes o cartas de
autorización de viaje para un cliente es justamente ese tipo de UPL. Es
también el patrón clásico de fraude de "notario público" que ha dañado a la
comunidad latina en EE.UU. (donde "notario" sí es abogado en el país de
origen, pero no en EE.UU.) — así que además del riesgo legal para Ricardo,
es un riesgo reputacional serio para Firmaza si se hace mal.

**El modelo que sí se ha sostenido legalmente** es el de los servicios de
"self-help document preparation" (LegalZoom y similares): la empresa nunca
ejerce criterio legal. No aconseja qué documento usar, no decide qué
cláusulas incluir, no adapta el texto a la situación del cliente. Solo
ofrece formularios ya redactados donde el cliente mismo llena los espacios
en blanco, con descargos de responsabilidad constantes ("esto no es
asesoría legal"). Esto es exactamente lo que implementa `/app`:

- **Plantillas** (`lib/documentTemplates.js`): "Carta poder simple"
  (autorización puntual, explícitamente NO un Power of Attorney legal
  amplio), "Carta de consentimiento de viaje para menores", y "Declaración
  jurada genérica". El cliente llena los campos con sus propios datos y
  palabras (incluyendo el contenido sustantivo, como el alcance exacto de
  una autorización o lo que quiere declarar bajo juramento) — Firmaza solo
  acomoda esos datos en el formato del documento, nunca decide ni sugiere
  contenido legal.
- **Carta dictada por el cliente**: para algo fuera de esas plantillas pero
  todavía simple, el cliente escribe el texto completo de su carta con sus
  propias palabras; Firmaza únicamente le da formato de documento
  (encabezado, espacio de firma). Cero redacción de Firmaza.
- **Documentos más personalizados** ("Es algo más personalizado" en la UI):
  en vez de que Ricardo los redacte (el escenario de mayor riesgo de UPL),
  se refiere al cliente a **Richie Tax LLC** (www.richietaxllc.com,
  816-380-9868) para que lo ayuden ahí. El cliente puede regresar a Firmaza
  después a subir el documento ya listo y continuar con la notarización.
  *Nota honesta: referir a otra oficina no es por sí solo lo que resuelve el
  riesgo de UPL — eso depende de que quien redacte ahí esté autorizado a
  hacerlo para ese tipo de documento (por ejemplo un abogado con licencia).
  Vale la pena confirmarlo directamente con esa oficina.*
- Cada documento generado lleva impreso un aviso legal (no solo en la
  pantalla, también dentro del PDF) recordando que Firmaza no es un
  despacho de abogados y no da asesoría legal.

**Importante — estas plantillas no han sido revisadas por un abogado.** Son
de uso general, redactadas para este prototipo. Antes de usarlas con
clientes reales, alguien con licencia para ejercer en Missouri (o el estado
donde opere cada cliente) debería revisarlas — el aviso legal es una
mitigación de riesgo, no un sustituto de esa revisión.

**Cómo se generan los PDF sin dependencias.** Proof.com solo acepta
documentos en PDF o DOCX (no HTML). Como este proyecto no tiene acceso a
`registry.npmjs.org` (ver arriba) y está escrito a propósito sin
`node_modules`, no se pudo usar una librería como `pdfkit`. En vez de eso,
`lib/pdf.js` arma un PDF válido a mano — es un formato de texto bien
documentado, y para texto simple con las fuentes base (Helvetica) no hace
falta ninguna librería. Soporta párrafos, negritas, salto de línea
automático con las métricas reales de la fuente, y paginación automática.
Si más adelante hace falta algo más avanzado (imágenes, tablas), ese es el
punto donde conviene cambiar a una librería real.

## Sobre BlueNotary (respaldo, sin conectar)

Investigué su sitio para integrarlo directo y **no tienen una API pública de
autoservicio** con documentación técnica abierta (a diferencia de Square o
Proof.com, donde te creas una cuenta y ya tienes llaves). Su integración es
comercial: hay que contactar a su equipo (bluenotary.us /
bluenotaryonline.com/for-businesses), y ellos entregan credenciales +
documentación específica después de un acuerdo. Como Proof.com ya quedó
conectado y funcionando, esto queda como respaldo por si algún día quieres
comparar proveedores — no es necesario perseguirlo.

Dejé el molde listo en `integrations/bluenotary.js` con las preguntas exactas
que habría que hacerles si se retoma.

## Para producción real, todavía falta

1. ~~**Dominio**~~ — ✅ Listo: `firmaza.com` está comprado y apuntando por DNS
   al servicio en Render, con certificado SSL activo.
2. ~~**Hosting**~~ — ✅ Listo: desplegado en Render (plan gratuito). Un push a
   la rama principal del repo despliega automáticamente.
3. **TURN server**: STUN (gratis) alcanza para probar en la misma red; para
   que la videollamada propia (WebRTC, usada solo como respaldo/demo) funcione
   de forma confiable a través de internet, hace falta un servidor TURN (ej.
   Twilio Network Traversal, Cloudflare Calls, o un `coturn` propio). Con
   Proof.com conectado, la videollamada real de producción ya no depende de
   esto — la maneja Proof.
4. **Cumplimiento legal de RON**: cada estado tiene sus propias reglas para
   notarización remota (retención de grabación de audio/video, a veces años;
   requisitos del proveedor de tecnología; tipo de verificación de identidad
   aceptada). Vale la pena que un abogado revise esto antes de operar con
   dinero y documentos reales — el aviso "Notario ≠ Notary Public" que
   incluí en el sitio es un primer paso, no un sustituto de esa revisión.
5. **Base de datos real**: ahora mismo todo se guarda en archivos JSON
   (`data/sessions.json`) — perfecto para probar, pero para producción con
   tráfico real conviene Postgres/SQLite con transacciones.
6. **Plan de Proof.com**: si quieres que las notarizaciones las tome
   específicamente tú (Ricardo) y no cualquier notario de su red, hay que
   actualizar del plan self-serve actual al que incluye "in-house notaries"
   (ver nota en `integrations/proof.js`).

## Estructura del proyecto

```
server.js              servidor completo (rutas, pagos, firma, señalización WebRTC)
integrations/
  proof.js               integración real con Proof.com (RON) — activa
  bluenotary.js          molde para conectar BlueNotary (respaldo, sin conectar)
  notarycam.js            molde para conectar NotaryCam (respaldo, sin conectar)
lib/
  pdf.js                  generador de PDF sin dependencias (ver sección arriba)
  documentTemplates.js    plantillas "self-help" que el cliente llena (ver sección arriba)
data/
  notaries.json          tu lista de notarios con RON activo (reemplaza el ejemplo)
  sessions.json           base de datos de sesiones (se crea sola)
  uploads/                documentos y firmas subidos
public/
  index.html              landing page
  app.html + js/app.js    flujo del firmante
  notario.html + js/notario.js   panel del notario
  css/style.css           estilos (con soporte de tema claro/oscuro)
.env.example              variables de entorno (copia a .env y llena)
```

## Panel de notarizaciones (`/admin/notarizaciones`)

Misma entrada que el panel de referidos (enlace al correo de `ADMIN_EMAILS`). La pestaña **Notarizaciones** muestra cada notarización con nombre, correo, **teléfono/WhatsApp**, documento, pago, estado y el historial completo. Filtros: *Requieren seguimiento* (intento fallido o rechazada), *En proceso* y *Completadas*.

- **Teléfono:** `/app` lo pide como obligatorio junto al nombre y el correo (selector de país + número) y se guarda en formato internacional (`+18165551234`, columna `sessions.phone`). Se le pasa a Proof.com para que también mande SMS. Si Proof rechazara el número, se reintenta una vez sin teléfono para no detener una notarización ya pagada.
- **Intento fallido ("Attempted" en Proof):** cuando Proof manda `transaction.meeting.failed`, la sesión pasa a `intento_fallido` y se manda un correo a `ADMIN_EMAILS` con los datos del cliente y un botón de WhatsApp con el mensaje listo. Antes ese webhook llegaba pero no cambiaba nada y la sesión se quedaba en "en videollamada".
- **Actualizar desde Proof:** vuelve a consultar en Proof las que no han terminado (por si faltó un webhook). Solo actualiza estados; no reembolsa.
- **Consultar Proof ahora** (por notarización): estado en vivo y el enlace de acceso del cliente para reenviárselo. Ese enlace no se guarda.
- **Reembolsos (desde dic 2026):** ya no hay reembolso automático cuando Proof rechaza (`declined`) o vence (`expired`) una notarización pagada. El pago queda *en espera*, llega el aviso por correo y primero se contacta al cliente para resolverlo (reprogramar o volver a entrar). Si no se puede, se reembolsa desde el panel con el botón **Reembolsar** (le llega su correo de reembolso). Los Términos ya dicen "reembolso completo o reprogramación, a tu elección". Para volver al automático: `AUTO_REFUND=true` en Render.
- `/api/sessions/:id/notarize` ya no crea una segunda transacción en Proof si la sesión ya tiene una que no terminó mal (Proof cobra cada transacción).

## Experiencia del cliente con Proof (cambios de dic 2026)

Motivo: un cliente que habla inglés pagó a las 10:15 PM, recibió todo en español, falló 6 veces la verificación de identidad de Proof durante ~10 horas, dejó una queja en Square ("not explained well up front… no good resources other than the chatbot") y nadie en Firmaza se enteró a tiempo.

- **Idioma de la notarización** (`sessions.language`, `es` | `en`): selector Español / English al inicio de `/app` (`/en` llega con `?lang=en`). Cambia las etiquetas principales de `/app` (atributos `data-en`, clases `l-es` / `l-en`), el asunto y mensaje del correo de Proof y la nota para el notario. No se adivina por el idioma del navegador.
- **Nota al notario por transacción** (`notary_instructions` de Proof): "prefiere español" o "habla inglés". Si la cuenta de Proof no permite ese campo (403), se envía sin él y queda `proof_rechazo_nota_notario` en el historial.
- **Paso 2 de `/app`**: ya no pide número de ID ni fecha de nacimiento (no verificaba nada). Ahora explica antes de pagar lo que pide Proof: ID física y vigente (licencia, ID estatal, pasaporte de EE.UU. o de otro país, green card), SSN o ITIN para las preguntas (o "I don't have an SSN or ITIN" + selfie), buena luz; y pide confirmar que tiene la ID.
- **Ayuda visible** después de pagar y en el correo de Proof: WhatsApp / llamada al (816) 380-9868 (`SUPPORT_PHONE_DISPLAY`) y contacto@firmaza.com, con consejos si falla la foto de la ID.
- **Avisos tempranos** a `ADMIN_EMAILS`: (1) webhook `transaction.signer.kba_failed` / falla de verificación automática (una vez por sesión); (2) vigilante cada 5 min: pagó y lleva más de `STUCK_ALERT_MINUTES` (30) sin llegar a la videollamada. Al arrancar, el servidor agrega a la suscripción de webhooks de Proof los eventos que falten (`PUT /v2/webhooks/{id}`).
- **Square:** desde dic 2026 los cobros de Firmaza usan su propia ubicación de Square, **"Firmaza"** (`SQUARE_LOCATION_ID` en Render), así el recibo y el estado de cuenta dicen Firmaza y no Richie Tax LLC. Deposita a la misma cuenta de banco que antes, con la etiqueta de transferencia `FRMZA`. Los pagos anteriores quedaron en la ubicación de Richie Tax; sus reembolsos siguen funcionando igual (van por ID de pago). El paso de pago de `/app` avisa que el cobro aparece a nombre de Firmaza.

## Programa de referidos (influencers)

- Cada influencer tiene un código (ej. `MARIA5`). El cliente escribe el código en el paso de pago y recibe **$5 de descuento**; el influencer gana **$5 de comisión**.
- Enlace para compartir: `https://firmaza.com/?ref=MARIA5` (precarga el código en el paso de pago).
- La comisión solo cuenta cuando la notarización se **completa** con pago real de Square y **sin reembolso**. El descuento es **una vez por correo** y nadie puede usar su propio código.
- Administración en **`/admin/referidos`**: se entra con un enlace que llega al correo de admin (`ADMIN_EMAILS` en Render, por defecto `contacto@firmaza.com`): crear/desactivar códigos, ver cuánto se le debe a cada influencer por mes y marcar como pagado. Los pagos se hacen a mano (Zelle, etc.) en los primeros 5 días del mes siguiente.
