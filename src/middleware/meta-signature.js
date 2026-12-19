import { createHmac, timingSafeEqual } from 'node:crypto';
import { ForbiddenError } from '../utils/errors.js';

/** Formato exacto de la cabecera: "sha256=" + 64 caracteres hexadecimales. */
const SIGNATURE_FORMAT = /^sha256=([0-9a-f]{64})$/i;

/**
 * Verifica X-Hub-Signature-256: Meta firma cada POST al webhook con un HMAC-SHA256 del
 * CUERPO CRUDO (los bytes exactos que envió), usando el App Secret como clave.
 * Sin esto, cualquiera que conozca la URL de ngrok podría hacerse pasar por un cliente.
 *
 * - Se valida el formato ANTES de comparar: timingSafeEqual lanza un error si los largos
 *   difieren, y eso terminaría en un 500 en lugar de un 403.
 * - Se firma req.rawBody (lo guarda express.json), no JSON.stringify(req.body): volver a
 *   serializar cambia espacios, orden o escapes, y la firma ya no coincidiría.
 * - Comparación en tiempo constante (no filtra cuántos caracteres acertó un atacante).
 */
export function verifyMetaSignature(appSecret) {
  return (req, _res, next) => {
    const match = SIGNATURE_FORMAT.exec(req.get('x-hub-signature-256') ?? '');
    if (!match || !Buffer.isBuffer(req.rawBody)) {
      return next(new ForbiddenError('Firma de Meta ausente o con formato inválido'));
    }
    const expected = createHmac('sha256', appSecret).update(req.rawBody).digest();
    const received = Buffer.from(match[1], 'hex');
    if (!timingSafeEqual(received, expected)) {
      return next(new ForbiddenError('Firma de Meta inválida'));
    }
    next();
  };
}
