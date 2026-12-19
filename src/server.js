/**
 * Punto de entrada: npm start (o npm run dev, que reinicia al guardar).
 *
 * 1. Valida la configuración: si falta algo, no arranca y dice qué falta.
 * 2. Crea las piezas (container) y la app, y abre el puerto.
 * 3. Apagado ordenado con Ctrl+C (SIGINT) o SIGTERM: deja de aceptar conexiones,
 *    termina los turnos en curso, cierra MySQL. Si tarda más de 10 s, sale igual.
 */
import { getConfig, ConfigError } from './config/env.js';
import { createLogger } from './utils/logger.js';
import { createContainer } from './container.js';
import { createApp } from './app.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

let config;
try {
  config = getConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const logger = createLogger({ level: config.logLevel, pretty: config.env === 'development' });
const container = createContainer(config, logger);
const app = createApp(container);

// Express 5 también llama a este callback con el error (p. ej. puerto ocupado): en ese caso
// no se anuncia nada aquí; lo informa el manejador 'error' de abajo.
const server = app.listen(config.port, (err) => {
  if (err) return;
  logger.info(
    { port: config.port, model: config.openai.model, messenger: config.meta.enabled },
    `servidor escuchando en http://localhost:${config.port}`,
  );
});

server.on('error', (err) => {
  logger.fatal({ err }, err.code === 'EADDRINUSE' ? `el puerto ${config.port} ya está en uso` : 'no se pudo iniciar el servidor');
  process.exit(1);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'apagando...');
  setTimeout(() => {
    logger.error('el apagado tardó demasiado: salida forzada');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  server.close();
  try {
    await container.close();
    logger.info('apagado completo');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'error durante el apagado');
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Último recurso: un error que nadie capturó queda en el log (en vez de perderse).
process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'promesa rechazada sin capturar'));
