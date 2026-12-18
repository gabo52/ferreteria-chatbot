/**
 * npm run kb:ingest -> carga las FAQ y las descripciones de productos en Qdrant.
 *
 * Idempotente: los IDs son UUID v5 derivados del nombre del documento, así que
 * repetirla reemplaza los puntos; además borra los que ya no existen en los JSON.
 * Coste: una sola llamada de embeddings para todos los documentos (centésimas de centavo).
 */
import { loadProducts } from '../db/products-data.js';
import { buildDocuments, loadFaqs } from './documents.js';
import { createKbContext, describeError } from './context.js';

const { llm, vectorStore } = createKbContext();

try {
  // Validar los datos ANTES de llamar a servicios externos.
  const [faqs, products] = await Promise.all([loadFaqs(), loadProducts()]);
  const documents = buildDocuments({ faqs, products });

  const vectors = await llm.embed(documents.map((doc) => doc.text));
  const { created } = await vectorStore.ensureCollection(vectors[0].length);

  await vectorStore.upsert(
    documents.map((doc, i) => ({ id: doc.id, vector: vectors[i], payload: doc.payload })),
  );
  await vectorStore.deleteExcept(documents.map((doc) => doc.id));
  const total = await vectorStore.count();

  console.log(`\nColección "${vectorStore.collection}" ${created ? 'creada' : 'ya existía'} (${vectors[0].length} dimensiones).`);
  console.log(`Documentos cargados: ${faqs.length} FAQ + ${products.length} productos = ${documents.length}`);
  console.log(`Puntos en Qdrant: ${total}${total === documents.length ? ' ✔' : ' ✖ (no coincide)'}\n`);
  if (total !== documents.length) process.exitCode = 1;
} catch (error) {
  console.error(`\nNo se pudo completar la ingesta: ${describeError(error)}\n`);
  process.exitCode = 1;
}
