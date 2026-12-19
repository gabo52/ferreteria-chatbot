/**
 * Aplicación Express (sin abrir el puerto: eso lo hace server.js). Así los tests la
 * prueban con supertest y dependencias falsas, sin red ni base de datos.
 *
 * Orden de los middlewares (importa):
 *   1. trust proxy  -> la IP real del cliente detrás de ngrok (para el límite por IP)
 *   2. helmet       -> cabeceras de seguridad
 *   3. pino-http    -> un requestId por petición y un log por respuesta
 *   4. express.json -> cuerpos de hasta 100 kb (1 MB en /webhook); guarda los bytes
 *                      crudos en req.rawBody (la firma de Meta se calcula sobre ellos)
 *   5. rutas
 *   6. 404 y manejador central de errores (siempre al final)
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { createRoutes } from './routes/index.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';

/** El token de verificación de Meta viaja en la URL de GET /webhook, y Meta lo envía DOS veces:
 * hub.verify_token y hub_verify_token (comprobado en el inspector de ngrok). Ninguno va al log. */
export const safeUrlForLog = (url) => String(url).replace(/(hub[._]verify_token=)[^&]*/gi, "$1[REDACTADO]");

/** Guarda los bytes crudos del cuerpo: la firma de Meta se calcula sobre ellos. */
const keepRawBody = (req, _res, buf) => {
  req.rawBody = buf;
};

/** Acepta el x-request-id de quien llama solo si es seguro de registrar; si no, genera uno. */
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * @param {object} deps  { chat, repos, pool, vectorStore, config, logger, rateLimitOptions? }
 */
export function createApp(deps) {
  const app = express();

  app.set('trust proxy', 1); // exactamente UN proxy delante (ngrok); no se confía en más saltos
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && REQUEST_ID.test(incoming) ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      // 5xx = error, 4xx = advertencia, resto = info. /health no ensucia el log.
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      autoLogging: { ignore: (req) => req.url === '/health' },
      // Una línea útil por petición, sin volcar todas las cabeceras (ruido y costo).
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: safeUrlForLog(req.url) }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
      // El código de error propio (lo deja el manejador de errores) va en la misma línea.
      customSuccessObject: (_req, res, val) => (res.locals?.errorCode ? { ...val, code: res.locals.errorCode } : val),
      customErrorObject: (_req, res, _err, val) => (res.locals?.errorCode ? { ...val, code: res.locals.errorCode } : val),
    }),
  );
  // Meta envía lotes de hasta 1000 eventos: /webhook admite 1 MB; el resto, 100 kb.
  app.use('/webhook', express.json({ limit: '1mb', verify: keepRawBody }));
  app.use(express.json({ limit: '100kb', verify: keepRawBody }));

  app.use(createRoutes(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
