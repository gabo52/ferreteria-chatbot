/** Piezas comunes de los scripts de la base de conocimiento (kb:*). */
import { getConfig } from '../../src/config/env.js';
import { createLogger } from '../../src/utils/logger.js';
import { createOpenAIAdapter } from '../../src/adapters/openai.adapter.js';
import { createQdrantAdapter } from '../../src/adapters/qdrant.adapter.js';
import { createKnowledgeService } from '../../src/services/knowledge.service.js';

export function createKbContext({ scoreThreshold } = {}) {
  const config = getConfig();
  // Los scripts imprimen su propio resumen; solo se registran avisos y errores.
  const logger = createLogger({ level: 'warn' });
  const llm = createOpenAIAdapter(config.openai, { logger });
  const vectorStore = createQdrantAdapter(config.qdrant, { logger });
  const knowledge = createKnowledgeService({
    llm,
    vectorStore,
    scoreThreshold: scoreThreshold ?? config.qdrant.scoreThreshold,
    logger,
  });
  return { config, logger, llm, vectorStore, knowledge };
}

/** Error legible para consola, con la causa original si la hay. */
export function describeError(error) {
  const reason = error.details?.reason ? ` (${error.details.reason})` : '';
  const cause = error.cause?.message ? ` <- ${error.cause.message}` : '';
  return `${error.code ?? error.name}: ${error.message}${reason}${cause}`;
}
