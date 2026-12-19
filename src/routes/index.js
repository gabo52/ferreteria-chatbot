/**
 * Rutas: SOLO conectan cada URL con su validación y su controlador. Sin lógica.
 *
 *   GET  /health                       estado de MySQL y Qdrant (público, sin datos)
 *   POST /api/chat                     probar el bot sin Messenger           (x-api-key)
 *   GET  /api/orders                   pedidos registrados                   (x-api-key)
 *   GET  /api/conversations/:userId    historial de un cliente               (x-api-key)
 *   GET  /webhook                      verificación de Meta (hub.verify_token)
 *   POST /webhook                      mensajes de Messenger (firma X-Hub-Signature-256)
 */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { requireApiKey } from '../middleware/api-key.js';
import { validate } from '../middleware/validate.js';
import { AppError, ServiceUnavailableError } from '../utils/errors.js';
import { verifyMetaSignature } from '../middleware/meta-signature.js';
import { createWebhookController } from '../controllers/webhook.controller.js';
import { chatBodySchema, createChatController } from '../controllers/chat.controller.js';
import {
  conversationParamsSchema,
  conversationQuerySchema,
  createAdminController,
  ordersQuerySchema,
} from '../controllers/admin.controller.js';
import { createHealthController } from '../controllers/health.controller.js';

/** Límite por IP en /api/*: frena abusos (cada /api/chat cuesta dinero) y fuerza bruta de la clave. */
export function apiRateLimit({ limit = 30, windowMs = 60_000 } = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new AppError('Demasiadas peticiones, intenta en un minuto', { status: 429, code: 'RATE_LIMITED' })),
  });
}

export function createRoutes({ chat, messenger, repos, pool, vectorStore, config, rateLimitOptions, healthTimeoutMs }) {
  const router = Router();
  const health = createHealthController({ pool, vectorStore, config, timeoutMs: healthTimeoutMs });
  const chatController = createChatController({ chat });
  const admin = createAdminController({ repos });

  router.get('/health', health.getHealth);

  const api = Router();
  // Primero el límite (también frena a quien prueba claves) y después la clave.
  api.use(apiRateLimit(rateLimitOptions), requireApiKey(config.apiKey));
  api.post('/chat', validate('body', chatBodySchema), chatController.postChat);
  api.get('/orders', validate('query', ordersQuerySchema), admin.listOrders);
  api.get(
    '/conversations/:userId',
    validate('params', conversationParamsSchema),
    validate('query', conversationQuerySchema),
    admin.getConversation,
  );
  router.use('/api', api);

  // Messenger: solo si las tres variables META_* están configuradas; si no, 503 claro.
  if (messenger) {
    const webhook = createWebhookController({ verifyToken: config.meta.verifyToken, messenger });
    router.get('/webhook', webhook.verify);
    router.post('/webhook', verifyMetaSignature(config.meta.appSecret), webhook.receive);
  } else {
    router.all('/webhook', (_req, _res, next) =>
      next(new ServiceUnavailableError('Messenger no está configurado (faltan las variables META_* en .env)')),
    );
  }

  return router;
}
