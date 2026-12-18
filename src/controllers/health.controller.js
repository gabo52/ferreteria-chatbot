/**
 * GET /health: ¿el servicio puede atender? Verifica MySQL (SELECT 1) y la colección de
 * Qdrant, cada uno con un límite de 2 s para que /health nunca se quede colgado.
 *
 * NO llama a OpenAI: cada consulta cuesta dinero y tarda; solo informa el modelo
 * configurado. 200 si todo responde, 503 si algo falla (un balanceador o un monitor
 * dejan de enviar tráfico a esta instancia).
 */
export const HEALTH_TIMEOUT_MS = 2000;

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`sin respuesta en ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function check(name, fn, timeoutMs) {
  const started = Date.now();
  try {
    const detail = await withTimeout(fn(), timeoutMs);
    return [name, { ok: true, ms: Date.now() - started, ...detail }];
  } catch (err) {
    // Al cliente solo "no disponible": el detalle (host, credenciales) queda en el log.
    return [name, { ok: false, ms: Date.now() - started, error: 'no disponible', cause: err }];
  }
}

export function createHealthController({ pool, vectorStore, config, timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  return {
    async getHealth(req, res) {
      const results = await Promise.all([
        check('mysql', async () => {
          await pool.query('SELECT 1');
          return {};
        }, timeoutMs),
        check('qdrant', async () => {
          const info = await vectorStore.ping();
          if (!info.exists) throw new Error(`la colección ${info.collection} no existe (npm run kb:ingest)`);
          return { collection: info.collection };
        }, timeoutMs),
      ]);

      const checks = {};
      for (const [name, { cause, ...result }] of results) {
        checks[name] = result;
        if (cause) req.log?.warn({ err: cause, check: name }, 'health check fallido');
      }
      const ok = Object.values(checks).every((c) => c.ok);

      res.status(ok ? 200 : 503).json({
        status: ok ? 'ok' : 'degraded',
        uptime_s: Math.round(process.uptime()),
        checks,
        openai: { model: config.openai.model, checked: false },
        messenger: { configured: config.meta.enabled },
      });
    },
  };
}
