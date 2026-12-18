import { QdrantClient } from '@qdrant/js-client-rest';
import { UpstreamError } from '../utils/errors.js';

/**
 * Adapter de Qdrant: el único archivo que conoce el cliente de Qdrant.
 *
 *  - Búsqueda con client.query(): client.search() se eliminó en el cliente 1.19.
 *  - Distancia coseno: la recomendada para los embeddings de OpenAI.
 *  - Índice de payload sobre "tipo" ('faq' | 'producto') para filtrar rápido.
 *  - checkCompatibility: false -> el cliente no hace una petición extra al construirse
 *    (ensucia los logs si el servidor no está); la versión se informa en ping().
 *
 * @param {object} cfg       config.qdrant
 * @param {object} [deps]
 * @param {object} [deps.logger]
 * @param {object} [deps.client]  cliente inyectable (los tests pasan uno falso)
 */
export function createQdrantAdapter(cfg, { logger, client } = {}) {
  const qdrant =
    client ??
    new QdrantClient({ url: cfg.url, apiKey: cfg.apiKey, timeout: 10_000, checkCompatibility: false });
  const collection = cfg.collection;

  async function call(operation, fn) {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      logger?.error({ operation, message: error?.message }, 'fallo en Qdrant');
      throw new UpstreamError('Qdrant', { cause: error });
    }
  }

  return {
    collection,

    /** Versión del servidor y si la colección ya existe. */
    async ping() {
      return call('ping', async () => {
        const { version } = await qdrant.versionInfo();
        const { exists } = await qdrant.collectionExists(collection);
        return { version, collection, exists };
      });
    },

    /**
     * Crea la colección si no existe. Si existe con otro tamaño de vector (p. ej. se
     * cambió el modelo de embeddings) falla: mezclar vectores de distinto tamaño es imposible.
     */
    async ensureCollection(vectorSize) {
      return call('ensureCollection', async () => {
        const { exists } = await qdrant.collectionExists(collection);
        if (!exists) {
          await qdrant.createCollection(collection, { vectors: { size: vectorSize, distance: 'Cosine' } });
          await qdrant.createPayloadIndex(collection, { field_name: 'tipo', field_schema: 'keyword', wait: true });
          logger?.info({ collection, vectorSize }, 'colección creada en Qdrant');
          return { created: true };
        }

        const info = await qdrant.getCollection(collection);
        const currentSize = info.config?.params?.vectors?.size;
        if (currentSize !== vectorSize) {
          throw new UpstreamError('Qdrant', {
            details: {
              service: 'Qdrant',
              reason: `la colección "${collection}" tiene vectores de ${currentSize} dimensiones y se esperaban ${vectorSize}`,
            },
          });
        }
        return { created: false };
      });
    },

    /** Inserta o reemplaza puntos ({ id, vector, payload }). Espera a que queden indexados. */
    async upsert(points) {
      return call('upsert', () => qdrant.upsert(collection, { wait: true, points }));
    },

    /** Borra todos los puntos cuyo ID NO está en la lista (datos eliminados de los JSON). */
    async deleteExcept(ids) {
      return call('deleteExcept', () =>
        qdrant.delete(collection, { wait: true, filter: { must_not: [{ has_id: ids }] } }),
      );
    },

    /** Cantidad exacta de puntos en la colección. */
    async count() {
      return call('count', async () => (await qdrant.count(collection, { exact: true })).count);
    },

    /**
     * Búsqueda semántica. Devuelve [{ id, score, payload }] ordenados de mayor a menor score.
     * @param {number[]} vector
     * @param {object}   [options]
     * @param {number}   [options.limit=5]
     * @param {'faq'|'producto'} [options.tipo]  filtra por tipo de documento
     */
    async search(vector, { limit = 5, tipo } = {}) {
      return call('search', async () => {
        const result = await qdrant.query(collection, {
          query: vector,
          limit,
          with_payload: true,
          ...(tipo ? { filter: { must: [{ key: 'tipo', match: { value: tipo } }] } } : {}),
        });
        return result.points.map(({ id, score, payload }) => ({ id, score, payload }));
      });
    },
  };
}
