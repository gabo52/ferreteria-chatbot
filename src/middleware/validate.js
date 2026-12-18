import { ValidationError } from '../utils/errors.js';

/**
 * Valida una parte de la petición (body, params o query) con un esquema zod.
 * Si es válida, deja el resultado ya limpio y convertido en req.valid[part].
 * Si no, responde 400 con la lista de campos que fallaron (sin repetir los valores).
 */
export function validate(part, schema) {
  return (req, _res, next) => {
    const result = schema.safeParse(req[part] ?? {});
    if (!result.success) {
      const campos = result.error.issues.map((i) => ({ campo: i.path.join('.') || part, problema: i.message }));
      return next(new ValidationError('Datos de entrada inválidos', { details: { campos } }));
    }
    req.valid = { ...req.valid, [part]: result.data };
    next();
  };
}
