import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';

/** Ruta inexistente -> 404 con el mismo formato que el resto de errores. */
export function notFoundHandler(req, _res, next) {
  next(new NotFoundError(`No existe la ruta ${req.method} ${req.path}`));
}

/**
 * Convierte los errores del parser de JSON de Express en errores propios:
 * JSON mal formado -> 400; cuerpo demasiado grande -> 413.
 */
function fromBodyParser(err) {
  if (err?.type === 'entity.parse.failed') return new ValidationError('El cuerpo no es un JSON válido');
  if (err?.type === 'entity.too.large') {
    return new AppError('El cuerpo de la petición es demasiado grande', { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  }
  // Otros rechazos del parser (charset o content-encoding no soportados): son errores del
  // cliente, no del servidor; se responde su 4xx en lugar de un 500.
  if (err?.type && err.status >= 400 && err.status < 500) {
    return new AppError('La petición no se puede procesar', { status: err.status, code: 'BAD_REQUEST' });
  }
  return null;
}

/**
 * Manejador CENTRAL de errores (Express 5 le pasa también los rechazos de los
 * controladores async). Formato único: { error: { code, message, requestId, details? } }.
 *
 * - 4xx: el mensaje ayuda al cliente a corregir su petición, se muestra.
 * - 5xx: mensaje genérico; el detalle (SQL, proveedor, stack) va SOLO al log.
 * - requestId permite encontrar en el log la traza exacta de un error reportado.
 */
export function errorHandler(err, req, res, _next) {
  const error = err instanceof AppError ? err : (fromBodyParser(err) ?? new AppError('Error interno', { cause: err }));
  // El log de la petición (pino-http) ya registra cada 4xx con su código; los 5xx se
  // registran además aquí con el error completo (stack y causa) para poder depurarlos.
  res.locals.errorCode = error.code;
  if (error.status >= 500) (req.log ?? console).error({ err, code: error.code }, 'error en la petición');

  const body = {
    code: error.code,
    message: error.expose ? error.message : 'Ocurrió un error interno. Intenta de nuevo más tarde.',
    requestId: req.id,
  };
  if (error.expose && error.details) body.details = error.details;
  if (error.status === 502) body.message = 'Un servicio externo no respondió. Intenta de nuevo en unos segundos.';

  res.status(error.status).json({ error: body });
}
