/**
 * Raíz de composición: el ÚNICO lugar donde se crean y conectan las piezas
 * (adapters -> repositorios -> servicios). El resto del código recibe sus
 * dependencias por parámetro, por eso los tests pueden pasar fakes.
 */
import { createMysqlPool } from './adapters/mysql/pool.js';
import { createUsersRepository } from './adapters/mysql/users.repository.js';
import { createMessagesRepository } from './adapters/mysql/messages.repository.js';
import { createOrdersRepository } from './adapters/mysql/orders.repository.js';
import { createProductsRepository } from './adapters/mysql/products.repository.js';
import { createPendingQuestionsRepository } from './adapters/mysql/pending-questions.repository.js';
import { createTransactionRunner } from './adapters/mysql/transaction.js';
import { createOpenAIAdapter } from './adapters/openai.adapter.js';
import { createQdrantAdapter } from './adapters/qdrant.adapter.js';
import { createKnowledgeService } from './services/knowledge.service.js';
import { createOrderService } from './services/order.service.js';
import { createChatService } from './services/chat.service.js';
import { createMessengerService } from './services/messenger.service.js';
import { createMetaAdapter } from './adapters/meta.adapter.js';
import { createToolExecutor } from './tools/handlers.js';
import { TOOL_DEFINITIONS } from './tools/definitions.js';

/**
 * @param {object} config  resultado de getConfig()
 * @param {object} logger
 */
export function createContainer(config, logger) {
  const pool = createMysqlPool(config.mysql, { logger });
  const llm = createOpenAIAdapter(config.openai, { logger });
  const vectorStore = createQdrantAdapter(config.qdrant, { logger });

  const repos = {
    users: createUsersRepository(pool),
    messages: createMessagesRepository(pool),
    orders: createOrdersRepository(pool),
    products: createProductsRepository(pool),
    pendingQuestions: createPendingQuestionsRepository(pool),
  };

  const orderService = createOrderService({
    productsRepo: repos.products,
    usersRepo: repos.users,
    runInTransaction: createTransactionRunner(pool, { logger }),
    draftTtlMinutes: config.chat.draftTtlMinutes,
  });

  const knowledge = createKnowledgeService({
    llm,
    vectorStore,
    scoreThreshold: config.qdrant.scoreThreshold,
    logger,
  });

  const executor = createToolExecutor({ knowledge, orders: orderService, logger });

  const chat = createChatService({
    repos,
    orderService,
    llm,
    tools: TOOL_DEFINITIONS,
    executeTool: executor.execute,
    chatConfig: config.chat,
    logger,
  });

  // Messenger solo si está configurado (las tres variables META_*).
  const messenger = config.meta.enabled
    ? createMessengerService({ chat, meta: createMetaAdapter(config.meta, { logger }), logger })
    : null;

  return {
    config,
    logger,
    pool,
    vectorStore,
    repos,
    chat,
    messenger,
    /** Apagado ordenado: termina los turnos en curso y cierra las conexiones. */
    async close() {
      await messenger?.stop();
      await chat.drain();
      await pool.end();
    },
  };
}
