import { createHash, timingSafeEqual } from 'node:crypto';
import { ForbiddenError, ServiceUnavailableError } from '../utils/errors.js';

const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest();
/** Meta envía un challenge numérico; se acota para no devolver texto arbitrario. */
const CHALLENGE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Webhook de Messenger.
 *
 * GET /webhook: verificación al configurarlo en Meta. Meta envía hub.mode=subscribe,
 * el hub.verify_token que escribiste en su panel y un hub.challenge; si el token
 * coincide, se responde el challenge tal cual. Si no, 403.
 *
 * POST /webhook: mensajes. La firma ya la verificó el middleware. Se responde 200 DE
 * INMEDIATO (Meta exige respuesta en pocos segundos y reintenta si no la recibe; el
 * modelo puede tardar más) y el procesamiento sigue en segundo plano.
 *
 * Todo evento firmado recibe 200, aunque no sea de una página: si Meta recibe errores
 * durante una hora, DESACTIVA el webhook. La excepción es el apagado: 503 a propósito,
 * para que Meta reintente cuando el servidor vuelva.
 */
export function createWebhookController({ verifyToken, messenger }) {
  const expectedToken = sha256(verifyToken);

  return {
    verify(req, res) {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];
      const tokenOk = typeof token === 'string' && timingSafeEqual(sha256(token), expectedToken);
      if (mode !== 'subscribe' || !tokenOk || typeof challenge !== 'string' || !CHALLENGE.test(challenge)) {
        throw new ForbiddenError('Verificación del webhook rechazada');
      }
      req.log?.info('webhook verificado por Meta');
      res.status(200).type('text/plain').send(challenge);
    },

    receive(req, res) {
      if (!messenger.accepting) throw new ServiceUnavailableError('El servidor se está apagando');
      res.status(200).send('EVENT_RECEIVED');
      if (req.body?.object !== 'page') {
        req.log?.info({ object: typeof req.body?.object === 'string' ? req.body.object : null }, 'evento ignorado (no es de una página)');
        return;
      }
      try {
        messenger.process(req.body); // no se espera: la respuesta ya salió
      } catch (err) {
        req.log?.error({ err }, 'no se pudo iniciar el procesamiento del lote');
      }
    },
  };
}
