import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from '../utils/zod.js';

/** Error de configuración: se lanza al arrancar, nunca en medio de una petición. */
export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

// ---------- helpers de esquema ----------

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** true si la URL apunta a esta misma máquina. */
function isLocalUrl(url) {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Mensaje claro cuando la variable no existe; si existe pero es inválida, zod da el detalle. */
const missingOr = (fallback) => (issue) =>
  issue.input === undefined ? 'falta (es obligatoria)' : fallback;

const requiredString = () => z.string({ error: missingOr('debe ser texto') }).min(1);
const positiveInt = (def) => z.coerce.number().int().positive().default(def);
const port = (def) => z.coerce.number().int().min(1).max(65535).default(def);

const envSchema = z
  .object({
    // Servidor
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: port(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    API_KEY: requiredString().min(32, { error: 'debe tener al menos 32 caracteres' }),

    // OpenAI
    OPENAI_API_KEY: requiredString(),
    OPENAI_MODEL: z.string().min(1).default('gpt-6-luna'),
    OPENAI_REASONING_EFFORT: z
      .enum(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
      .default('none'),
    OPENAI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
    OPENAI_MAX_COMPLETION_TOKENS: positiveInt(800),
    OPENAI_TIMEOUT_MS: positiveInt(30_000),

    // Qdrant
    QDRANT_URL: z.url({
      protocol: /^https?$/,
      error: missingOr('debe ser una URL http(s) válida, p. ej. https://xxxx.cloud.qdrant.io:6333'),
    }),
    // Obligatoria solo para un Qdrant remoto (Qdrant Cloud): ver superRefine.
    QDRANT_API_KEY: z.string().min(1).optional(),
    QDRANT_COLLECTION: z.string().min(1).default('ferreteria_kb'),
    QDRANT_SCORE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.45),

    // MySQL. 127.0.0.1 y no "localhost": en Windows "localhost" puede resolver a IPv6 (::1).
    MYSQL_HOST: z.string().min(1).default('127.0.0.1'),
    MYSQL_PORT: port(3306),
    MYSQL_USER: requiredString(),
    MYSQL_PASSWORD: requiredString(),
    MYSQL_DATABASE: z
      .string()
      .regex(/^[A-Za-z0-9_]+$/, { error: 'solo letras, números y guion bajo' })
      .default('ferreteria'),
    MYSQL_POOL_SIZE: positiveInt(10),

    // Meta / Messenger: opcionales hasta el módulo 8, pero las tres van juntas.
    META_VERIFY_TOKEN: z.string().min(16, { error: 'debe tener al menos 16 caracteres' }).optional(),
    META_APP_SECRET: z.string().min(1).optional(),
    META_PAGE_ACCESS_TOKEN: z.string().min(1).optional(),
    META_GRAPH_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/, { error: 'formato vNN.N, p. ej. v27.0' })
      .default('v27.0'),

    // Comportamiento del bot
    CONTEXT_MESSAGES: positiveInt(12),
    MAX_TOOL_CALLS: positiveInt(5),
    DRAFT_TTL_MINUTES: positiveInt(30),
  })
  .superRefine((env, ctx) => {
    // Un Qdrant local no usa API key; uno remoto sí (sin ella, el primer error sería un 401 críptico).
    if (env.QDRANT_API_KEY === undefined && env.QDRANT_URL && !isLocalUrl(env.QDRANT_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['QDRANT_API_KEY'],
        message: 'falta: es obligatoria para un Qdrant remoto (solo se omite con localhost)',
      });
    }

    const meta = ['META_VERIFY_TOKEN', 'META_APP_SECRET', 'META_PAGE_ACCESS_TOKEN'];
    const present = meta.filter((key) => env[key] !== undefined);
    if (present.length > 0 && present.length < meta.length) {
      for (const key of meta.filter((k) => env[k] === undefined)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'falta: las tres variables META_* se configuran juntas (o ninguna)',
        });
      }
    }
  });

function deepFreeze(object) {
  for (const value of Object.values(object)) {
    if (value && typeof value === 'object') deepFreeze(value);
  }
  return Object.freeze(object);
}

/**
 * Valida las variables de entorno y devuelve la configuración agrupada por servicio.
 * Función pura: no lee archivos ni process.env por su cuenta (los tests le pasan un objeto).
 *
 * - Los valores vacíos o con solo espacios se tratan como ausentes, para que copiar
 *   .env.example sin llenar dé "falta" y no un error confuso.
 * - Los mensajes de error nombran la variable, nunca muestran su valor (pueden ser secretos).
 */
export function loadConfig(env = process.env) {
  const cleaned = Object.fromEntries(
    Object.entries(env)
      .filter(([, value]) => typeof value === 'string' && value.trim() !== '')
      .map(([key, value]) => [key, value.trim()]),
  );

  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  - ${issue.path.join('.') || '(general)'}: ${issue.message}`,
    );
    throw new ConfigError(`Configuración inválida en .env:\n${lines.join('\n')}`);
  }

  const e = result.data;
  return deepFreeze({
    env: e.NODE_ENV,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    apiKey: e.API_KEY,
    openai: {
      apiKey: e.OPENAI_API_KEY,
      model: e.OPENAI_MODEL,
      reasoningEffort: e.OPENAI_REASONING_EFFORT,
      embeddingModel: e.OPENAI_EMBEDDING_MODEL,
      maxCompletionTokens: e.OPENAI_MAX_COMPLETION_TOKENS,
      timeoutMs: e.OPENAI_TIMEOUT_MS,
    },
    qdrant: {
      url: e.QDRANT_URL,
      apiKey: e.QDRANT_API_KEY,
      collection: e.QDRANT_COLLECTION,
      scoreThreshold: e.QDRANT_SCORE_THRESHOLD,
    },
    mysql: {
      host: e.MYSQL_HOST,
      port: e.MYSQL_PORT,
      user: e.MYSQL_USER,
      password: e.MYSQL_PASSWORD,
      database: e.MYSQL_DATABASE,
      poolSize: e.MYSQL_POOL_SIZE,
    },
    meta: {
      enabled: e.META_APP_SECRET !== undefined,
      verifyToken: e.META_VERIFY_TOKEN,
      appSecret: e.META_APP_SECRET,
      pageAccessToken: e.META_PAGE_ACCESS_TOKEN,
      graphVersion: e.META_GRAPH_VERSION,
    },
    chat: {
      contextMessages: e.CONTEXT_MESSAGES,
      maxToolCalls: e.MAX_TOOL_CALLS,
      draftTtlMinutes: e.DRAFT_TTL_MINUTES,
    },
  });
}

let cached;

/**
 * Carga el .env de la raíz del proyecto (una sola vez) y devuelve la configuración.
 * La ruta se calcula desde este archivo, así funciona aunque se ejecute desde otra carpeta.
 * Las variables ya definidas en el sistema tienen prioridad sobre el .env.
 */
export function getConfig() {
  if (!cached) {
    dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
    cached = loadConfig(process.env);
  }
  return cached;
}
