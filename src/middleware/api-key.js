import { createHash, timingSafeEqual } from 'node:crypto';
import { UnauthorizedError } from '../utils/errors.js';

const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest();

/**
 * Exige la cabecera x-api-key en /api/*. /api/chat gasta créditos de OpenAI y descuenta
 * stock real; /api/orders y /api/conversations muestran datos personales.
 *
 * Comparación en tiempo constante: se comparan los HASH de ambas claves con
 * timingSafeEqual. Así el tiempo de respuesta no revela cuántos caracteres acertó un
 * atacante, y los dos buffers siempre miden 32 bytes (timingSafeEqual lanza un error
 * si los largos difieren).
 */
export function requireApiKey(expectedKey) {
  const expected = sha256(expectedKey);
  return (req, _res, next) => {
    const provided = req.get('x-api-key');
    if (!provided || !timingSafeEqual(sha256(provided), expected)) {
      return next(new UnauthorizedError('Falta la cabecera x-api-key o no es válida'));
    }
    next();
  };
}
