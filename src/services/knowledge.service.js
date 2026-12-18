/**
 * Servicio de conocimiento: búsqueda semántica en Qdrant sobre las preguntas frecuentes
 * y las descripciones de productos. Es la lógica detrás de la herramienta
 * buscar_informacion (módulo 6).
 *
 * El umbral (scoreThreshold) separa "relevante" de "no relevante". Se calibra con
 * npm run kb:calibrate. Si nada lo supera, devuelve encontrado: false y el prompt
 * obliga al modelo a usar la frase de "sin información" del examen.
 *
 * Nunca devuelve precio ni stock: no están en Qdrant (su fuente es MySQL).
 *
 * @param {object} deps
 * @param {{ embed(texts: string|string[]): Promise<number[][]> }} deps.llm
 * @param {{ search(vector: number[], options?: object): Promise<{id, score, payload}[]> }} deps.vectorStore
 * @param {number} deps.scoreThreshold
 * @param {number} [deps.limit=3]
 * @param {object} [deps.logger]
 */
export function createKnowledgeService({ llm, vectorStore, scoreThreshold, limit = 3, logger }) {
  return {
    /**
     * @param {string} consulta  texto libre del cliente o reformulado por el modelo
     * @returns {Promise<{ encontrado: boolean, mejorPuntaje: number, resultados: object[] }>}
     */
    async search(consulta) {
      const texto = String(consulta ?? '').trim();
      if (!texto) return { encontrado: false, mejorPuntaje: 0, resultados: [] };

      const [vector] = await llm.embed(texto);
      const hits = await vectorStore.search(vector, { limit });
      const relevantes = hits.filter((hit) => hit.score >= scoreThreshold);

      // Sin el texto de la consulta (puede contener datos personales): solo su longitud.
      logger?.debug(
        {
          consultaLength: texto.length,
          threshold: scoreThreshold,
          hits: hits.map((hit) => ({ key: hit.payload?.faq_id ?? hit.payload?.sku, score: round(hit.score) })),
        },
        'búsqueda semántica',
      );

      return {
        encontrado: relevantes.length > 0,
        mejorPuntaje: round(hits[0]?.score ?? 0),
        resultados: relevantes.map(toResult),
      };
    },
  };
}

const round = (n) => Math.round(n * 1000) / 1000;

/** Solo lo que el modelo necesita para responder; nada interno. */
function toResult({ score, payload }) {
  if (payload.tipo === 'faq') {
    return { tipo: 'faq', pregunta: payload.pregunta, respuesta: payload.respuesta, puntaje: round(score) };
  }
  return {
    tipo: 'producto',
    nombre: payload.nombre,
    descripcion: payload.descripcion,
    puntaje: round(score),
  };
}
