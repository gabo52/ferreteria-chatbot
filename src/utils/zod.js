/**
 * Punto único de importación de zod para todo el proyecto.
 *
 * Activa los mensajes de error en español (configuración global de zod 4).
 * Todos los módulos deben importar z desde aquí, no directamente de 'zod',
 * para que la configuración esté aplicada antes de validar cualquier cosa.
 */
import { z } from 'zod';

z.config(z.locales.es());

export { z };
