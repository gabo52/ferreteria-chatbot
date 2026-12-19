import pino from 'pino';

/**
 * Rutas que pino reemplaza por "[REDACTADO]" antes de escribir el log.
 *
 * - Credenciales: API key propia, firma de Meta, cabeceras de autenticación.
 * - Datos personales del cliente (Ley 29733): celular, dirección, nombre del
 *   cliente y el texto de los mensajes, en la raíz y hasta 3 niveles de
 *   anidación (p. ej. toolCall.args.cliente.celular).
 * - err.sql: ante ciertos errores del servidor, mysql2 adjunta la consulta YA ARMADA con
 *   los valores (texto del cliente, celular, dirección); el serializador de errores de pino
 *   la copiaría tal cual. También se cubre cuando va como causa de otro error.
 * - El nombre de un PRODUCTO no se oculta: se necesita para depurar.
 *
 * pino no admite "cualquier profundidad", por eso se generan las rutas por nivel.
 * Regla complementaria en el código: nunca registrar el texto de un mensaje,
 * solo su longitud. Esta lista es la red de seguridad si alguien lo olvida.
 */
const MAX_DEPTH = 3;
const PII_KEYS = ['celular', 'direccion', 'texto', 'contenido', 'nombre_cliente', 'cliente.nombre', 'sql'];

/** 'celular' -> ['celular', '*.celular', '*.*.celular', '*.*.*.celular'] */
const atAnyDepth = (key) =>
  Array.from({ length: MAX_DEPTH + 1 }, (_, depth) => '*.'.repeat(depth) + key);

export const REDACT_PATHS = [
  'req.headers["x-api-key"]',
  'req.headers["x-hub-signature-256"]',
  'req.headers.authorization',
  'req.headers.cookie',
  ...PII_KEYS.flatMap(atAnyDepth),
];

/**
 * Crea un logger de pino.
 *
 * @param {object}  [options]
 * @param {string}  [options.level='info']  fatal|error|warn|info|debug|trace|silent
 * @param {boolean} [options.pretty=false]  salida legible (solo desarrollo; usa pino-pretty)
 * @param {object}  [options.destination]   stream de salida (los tests lo usan para capturar)
 */
export function createLogger({ level = 'info', pretty = false, destination } = {}) {
  const options = {
    level,
    base: { service: 'ferreteria-chatbot' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[REDACTADO]' },
  };

  if (pretty) {
    return pino({
      ...options,
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'service' },
      },
    });
  }

  return destination ? pino(options, destination) : pino(options);
}
