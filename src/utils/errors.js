/**
 * Errores tipados de la aplicación.
 *
 * Cada error lleva:
 *  - status:  código HTTP con el que responde el manejador central de errores.
 *  - code:    identificador estable para el cliente (no cambia aunque cambie el texto).
 *  - expose:  si el mensaje se puede mostrar al cliente. Los 5xx NO se exponen:
 *             podrían filtrar detalles internos (SQL, rutas, proveedores).
 *  - details: información adicional segura (p. ej. qué campos fallaron).
 *
 * Las subclases fijan su status (no se puede sobrescribir), pero permiten
 * personalizar el code, p. ej. new ConflictError('...', { code: 'STOCK_INSUFICIENTE' }).
 */
export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', details, expose, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = expose ?? status < 500;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Datos de entrada inválidos', options = {}) {
    super(message, { code: 'VALIDATION_ERROR', ...options, status: 400 });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'No autenticado', options = {}) {
    super(message, { code: 'UNAUTHORIZED', ...options, status: 401 });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Acceso denegado', options = {}) {
    super(message, { code: 'FORBIDDEN', ...options, status: 403 });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Recurso no encontrado', options = {}) {
    super(message, { code: 'NOT_FOUND', ...options, status: 404 });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflicto con el estado actual', options = {}) {
    super(message, { code: 'CONFLICT', ...options, status: 409 });
  }
}

/** Falla de un servicio externo (OpenAI, Qdrant, Meta). */
export class UpstreamError extends AppError {
  constructor(service, options = {}) {
    super(`Fallo al comunicarse con ${service}`, {
      code: 'UPSTREAM_ERROR',
      details: { service },
      ...options,
      status: 502,
    });
  }
}

/** Funcionalidad no disponible, p. ej. Messenger sin configurar. */
export class ServiceUnavailableError extends AppError {
  constructor(message = 'Servicio no disponible', options = {}) {
    super(message, { code: 'SERVICE_UNAVAILABLE', ...options, status: 503 });
  }
}
