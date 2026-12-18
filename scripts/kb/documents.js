import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from '../../src/utils/zod.js';

export const FAQS_PATH = fileURLToPath(new URL('../../data/faqs.json', import.meta.url));

// ---------- FAQ: carga y validación ----------

const faqSchema = z.strictObject({
  id: z.string().regex(/^[a-z]+-\d+$/, { error: 'formato categoria-numero, p. ej. horarios-1' }),
  categoria: z.enum(['productos', 'servicios', 'horarios']),
  pregunta: z.string().trim().startsWith('¿').endsWith('?'),
  respuesta: z.string().trim().min(1),
});

const faqsSchema = z
  .array(faqSchema)
  .min(1)
  .superRefine((faqs, ctx) => {
    const seen = new Set();
    faqs.forEach((faq, index) => {
      if (seen.has(faq.id)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: `id repetido: ${faq.id}` });
      seen.add(faq.id);
    });
  });

/** Valida un arreglo de FAQ. Lanza un Error que lista cada problema con su posición. */
export function parseFaqs(data) {
  const result = faqsSchema.safeParse(data);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `  - [${issue.path.join('.')}] ${issue.message}`);
    throw new Error(`data/faqs.json inválido:\n${lines.join('\n')}`);
  }
  return result.data;
}

export async function loadFaqs(path = FAQS_PATH) {
  return parseFaqs(JSON.parse(await fs.readFile(path, 'utf8')));
}

// ---------- IDs deterministas (UUID v5, RFC 9562) ----------

/** Espacio de nombres propio del proyecto (un UUID cualquiera, fijo para siempre). */
const NAMESPACE = '6f1c2a3e-8b4d-4c5e-9f60-7a8b9c0d1e2f';

/**
 * UUID v5: el mismo nombre produce SIEMPRE el mismo UUID.
 * Qdrant solo acepta enteros o UUID como ID; con esto, repetir la ingesta reemplaza
 * los puntos en vez de duplicarlos.
 */
export function uuidV5(name, namespace = NAMESPACE) {
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // versión 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---------- Documentos para Qdrant ----------

/**
 * Convierte FAQ y productos en documentos para la base vectorial.
 *
 * - FAQ: se vectoriza "pregunta + respuesta"; la pregunta ayuda a que los parafraseos
 *   del cliente ("¿abren el domingo?") se parezcan al documento.
 * - Producto: nombre + descripción + sinónimos. NUNCA precio ni stock: cambian, y su
 *   única fuente de verdad es MySQL (los consulta la herramienta consultar_productos).
 *   El SKU enlaza el documento con la fila de MySQL.
 *
 * @returns {{ id: string, key: string, text: string, payload: object }[]}
 */
export function buildDocuments({ faqs, products }) {
  const faqDocs = faqs.map((faq) => ({
    key: `faq:${faq.id}`,
    text: `Pregunta: ${faq.pregunta}\nRespuesta: ${faq.respuesta}`,
    payload: {
      tipo: 'faq',
      faq_id: faq.id,
      categoria: faq.categoria,
      pregunta: faq.pregunta,
      respuesta: faq.respuesta,
    },
  }));

  const productDocs = products.map((product) => ({
    key: `producto:${product.sku}`,
    text: [
      `Producto: ${product.nombre}`,
      `Descripción: ${product.descripcion}`,
      product.palabras_clave.length ? `También conocido como: ${product.palabras_clave.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    payload: {
      tipo: 'producto',
      sku: product.sku,
      nombre: product.nombre,
      descripcion: product.descripcion,
    },
  }));

  return [...faqDocs, ...productDocs].map((doc) => ({ id: uuidV5(doc.key), ...doc }));
}
