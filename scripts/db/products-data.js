import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from '../../src/utils/zod.js';

export const PRODUCTS_PATH = fileURLToPath(new URL('../../data/products.json', import.meta.url));

/**
 * Esquema de cada producto de data/products.json.
 * - precio como TEXTO con 2 decimales ("28.50"): nunca pasa por un float impreciso.
 * - palabras_clave: sinónimos para encontrar el producto; se guardan unidos por ", ".
 */
const productSchema = z.strictObject({
  sku: z.string().regex(/^[A-Z0-9-]{3,32}$/, { error: 'solo mayúsculas, números y guiones (3 a 32)' }),
  nombre: z.string().trim().min(3).max(150),
  descripcion: z.string().trim().min(3).max(500),
  unidad: z.string().trim().min(2).max(20),
  palabras_clave: z
    .array(z.string().trim().toLowerCase().min(2).max(60))
    .max(15)
    .refine((list) => list.join(', ').length <= 500, { error: 'en total no deben pasar de 500 caracteres' }),
  precio: z.string().regex(/^\d{1,8}\.\d{2}$/, { error: 'debe ser texto con 2 decimales, p. ej. "28.50"' }),
  stock: z.number().int().min(0),
});

const productsSchema = z
  .array(productSchema)
  .min(1)
  .superRefine((products, ctx) => {
    const seen = new Set();
    products.forEach((product, index) => {
      if (seen.has(product.sku)) {
        ctx.addIssue({ code: 'custom', path: [index, 'sku'], message: `SKU repetido: ${product.sku}` });
      }
      seen.add(product.sku);
    });
  });

/** Valida un arreglo de productos. Lanza un Error que lista cada problema con su posición. */
export function parseProducts(data) {
  const result = productsSchema.safeParse(data);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `  - [${issue.path.join('.')}] ${issue.message}`);
    throw new Error(`data/products.json inválido:\n${lines.join('\n')}`);
  }
  return result.data;
}

/** Lee y valida data/products.json (antes de tocar la base de datos). */
export async function loadProducts(path = PRODUCTS_PATH) {
  return parseProducts(JSON.parse(await fs.readFile(path, 'utf8')));
}
