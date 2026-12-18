/**
 * npm run check -> prueba de verdad las conexiones a MySQL, Qdrant y OpenAI.
 *
 * La prueba de OpenAI hace un ciclo COMPLETO de function calling, con el mismo
 * formato de mensajes que usará el bot:
 *   pregunta -> el modelo pide una herramienta -> devolvemos el resultado -> responde texto.
 * Cuesta menos de un centavo.
 *
 * Sale con código 1 si algo falla (sirve para automatizarlo).
 */
import { getConfig } from '../src/config/env.js';
import { createLogger } from '../src/utils/logger.js';
import { createMysqlPool, pingMysql } from '../src/adapters/mysql/pool.js';
import { createOpenAIAdapter } from '../src/adapters/openai.adapter.js';
import { createQdrantAdapter } from '../src/adapters/qdrant.adapter.js';

const config = getConfig();
// Silencioso: este script imprime su propio resumen.
const logger = createLogger({ level: 'silent' });

const pool = createMysqlPool(config.mysql);
const openai = createOpenAIAdapter(config.openai, { logger });
const qdrant = createQdrantAdapter(config.qdrant, { logger });

const herramientaDePrueba = {
  type: 'function',
  function: {
    name: 'consultar_hora',
    description: 'Devuelve la hora actual en una ciudad.',
    strict: true,
    parameters: {
      type: 'object',
      properties: { ciudad: { type: 'string', description: 'Nombre de la ciudad' } },
      required: ['ciudad'],
      additionalProperties: false,
    },
  },
};

const checks = [
  [
    'MySQL',
    async () => {
      const info = await pingMysql(pool);
      if (Number(info.tzOffsetSeconds) !== 0) {
        throw new Error(`la sesión de MySQL no está en UTC (desfase de ${info.tzOffsetSeconds} s)`);
      }
      return `MySQL ${info.version} | base "${info.db}" | charset ${info.charset} | sesión en UTC`;
    },
  ],
  [
    'Qdrant',
    async () => {
      const info = await qdrant.ping();
      return `Qdrant ${info.version} | colección "${info.collection}" ${info.exists ? 'existe' : 'aún no existe (se crea en el módulo 4)'}`;
    },
  ],
  ['OpenAI: modelo', async () => `"${await openai.checkModel()}" disponible en tu cuenta`],
  [
    'OpenAI: function calling',
    async () => {
      const messages = [{ role: 'user', content: '¿Qué hora es en Lima?' }];
      const primera = await openai.chat({ messages, tools: [herramientaDePrueba], toolChoice: 'required' });
      const llamada = primera.message.tool_calls?.[0];
      if (!llamada) throw new Error('el modelo no llamó a la herramienta');
      const args = JSON.parse(llamada.function.arguments);

      // Devolvemos el resultado de la herramienta y pedimos la respuesta final.
      messages.push(primera.message, {
        role: 'tool',
        tool_call_id: llamada.id,
        content: JSON.stringify({ ciudad: args.ciudad, hora: '10:30' }),
      });
      const segunda = await openai.chat({ messages, tools: [herramientaDePrueba] });
      const texto = segunda.message.content?.trim();
      if (!texto) throw new Error('el modelo no devolvió texto tras recibir el resultado');

      const tokens = (primera.usage?.total_tokens ?? 0) + (segunda.usage?.total_tokens ?? 0);
      return `${llamada.function.name}(${JSON.stringify(args)}) -> "${texto.slice(0, 60)}" | ${tokens} tokens`;
    },
  ],
  [
    'OpenAI: embeddings',
    async () => {
      const [vector] = await openai.embed('martillo de uña');
      return `${config.openai.embeddingModel} -> ${vector.length} dimensiones`;
    },
  ],
];

/** Mensaje legible de un error, incluyendo la causa original si la hay. */
function describir(error) {
  const causa = error.cause?.message ? ` <- ${error.cause.message}` : '';
  const motivo = error.details?.reason ? ` (${error.details.reason})` : '';
  return `${error.code ?? error.name}: ${error.message}${motivo}${causa}`;
}

let fallos = 0;
console.log(`\nComprobando conexiones (modelo ${config.openai.model}, reasoning "${config.openai.reasoningEffort}")\n`);

for (const [nombre, comprobar] of checks) {
  const inicio = performance.now();
  try {
    const detalle = await comprobar();
    console.log(`  ✔ ${nombre.padEnd(26)} ${detalle}  (${Math.round(performance.now() - inicio)} ms)`);
  } catch (error) {
    fallos += 1;
    console.log(`  ✖ ${nombre.padEnd(26)} ${describir(error)}`);
  }
}

await pool.end();
console.log(fallos ? `\n${fallos} comprobación(es) fallaron.\n` : '\nTodo conectado.\n');
process.exitCode = fallos ? 1 : 0;
