import { z } from '../utils/zod.js';
import { LIMITS } from '../services/order-rules.js';

/**
 * Ejecutor de herramientas: el puente entre lo que PIDE el modelo y lo que HACE el código.
 * El código nunca confía ciegamente en el modelo:
 *  1. JSON de argumentos parseado de forma segura.
 *  2. Validación estricta con zod (campos de más -> rechazo: no se pueden inyectar
 *     precios, totales ni usuarios).
 *  3. userId y lastAssistantMessageId salen del CONTEXTO del servidor, nunca del modelo.
 *  4. Los errores se devuelven AL MODELO como resultado ({ error }), para que se
 *     corrija o se disculpe; la conversación no se rompe.
 */

// ---------- esquemas (la misma forma que definitions.js, validada en el servidor) ----------

const nombreProducto = z.string().trim().min(1).max(150);

const clienteSchema = z.strictObject({
  nombre: z.string().max(120),
  celular: z.string().max(30),
  direccion: z.string().max(255),
});

const productosPedidoSchema = z
  .array(z.strictObject({ nombre: nombreProducto, cantidad: z.number().int().min(1).max(LIMITS.maxQuantity) }))
  .min(1)
  .max(LIMITS.maxLines);

export const TOOL_SCHEMAS = {
  buscar_informacion: z.strictObject({ consulta: z.string().trim().min(2).max(300) }),
  consultar_productos: z.strictObject({
    productos: z
      .array(z.strictObject({ nombre: nombreProducto, cantidad: z.number().int().min(1).max(LIMITS.maxQuantity).nullable() }))
      .min(1)
      .max(LIMITS.maxLines),
  }),
  preparar_pedido: z.strictObject({ cliente: clienteSchema, productos: productosPedidoSchema }),
  registrar_pedido: z.strictObject({ cliente: clienteSchema, productos: productosPedidoSchema }),
};

/** Problemas de validación en forma breve y útil para el modelo. */
const issuesForModel = (error) =>
  error.issues.map((issue) => ({ campo: issue.path.join('.') || '(raíz)', problema: issue.message }));

/**
 * @param {object} deps
 * @param {{ search(consulta: string): Promise<object> }} deps.knowledge
 * @param {{ consultarProductos, prepararPedido, registrarPedido }} deps.orders
 * @param {{ add(userId: number, pregunta: string): Promise<void> }} deps.pendingQuestions
 * @param {object} [deps.logger]
 */
export function createToolExecutor({ knowledge, orders, pendingQuestions, logger }) {
  const handlers = {
    async buscar_informacion({ consulta }, ctx) {
      const resultado = await knowledge.search(consulta);
      if (!resultado.encontrado) {
        // Se guarda la pregunta ORIGINAL del cliente (no la reformulación del modelo).
        // Es secundario: si falla, se registra en el log pero no se pierde la respuesta.
        await pendingQuestions.add(ctx.userId, ctx.userMessage ?? consulta).catch((error) => {
          logger?.warn({ message: error.message }, 'no se pudo guardar la pregunta pendiente');
        });
      }
      return resultado;
    },
    consultar_productos: ({ productos }) => orders.consultarProductos(productos),
    preparar_pedido: ({ cliente, productos }, ctx) => orders.prepararPedido({ userId: ctx.userId, cliente, productos }),
    registrar_pedido: ({ cliente, productos }, ctx) =>
      orders.registrarPedido({
        userId: ctx.userId,
        cliente,
        productos,
        lastAssistantMessageId: ctx.lastAssistantMessageId,
      }),
  };

  /**
   * Ejecuta UNA llamada de herramienta pedida por el modelo.
   *
   * @param {string} name        nombre de la herramienta
   * @param {string} rawArgs     argumentos en JSON (tal como los manda OpenAI)
   * @param {object} ctx         contexto del SERVIDOR
   * @param {number} ctx.userId
   * @param {number|null} ctx.lastAssistantMessageId
   * @param {string} [ctx.userMessage]  mensaje original del cliente en este turno
   * @returns {Promise<{ name: string, ok: boolean, result: object, ms: number }>}
   *          result es lo que se devuelve al modelo; el resto es el rastro del turno.
   */
  async function execute(name, rawArgs, ctx) {
    const started = performance.now();
    const done = (ok, result) => {
      const ms = Math.round(performance.now() - started);
      // Sin argumentos ni resultado en el log: pueden contener datos personales.
      logger?.info({ tool: name, ok, ms, userId: ctx.userId }, 'herramienta ejecutada');
      return { name, ok, result, ms };
    };

    // Object.hasOwn: un nombre como "toString" o "constructor" NO debe encontrar
    // métodos heredados de Object.prototype (provocaría un TypeError).
    if (!Object.hasOwn(TOOL_SCHEMAS, name)) {
      return done(false, { error: 'HERRAMIENTA_DESCONOCIDA', disponibles: Object.keys(TOOL_SCHEMAS) });
    }
    const schema = TOOL_SCHEMAS[name];

    let args;
    try {
      args = JSON.parse(rawArgs ?? '');
    } catch {
      return done(false, { error: 'ARGUMENTOS_INVALIDOS', detalle: 'los argumentos no son JSON válido' });
    }

    const parsed = schema.safeParse(args);
    if (!parsed.success) return done(false, { error: 'ARGUMENTOS_INVALIDOS', detalle: issuesForModel(parsed.error) });

    try {
      const result = await handlers[name](parsed.data, ctx);
      return done(result?.ok !== false, result);
    } catch (error) {
      logger?.error({ tool: name, code: error.code, message: error.message }, 'fallo al ejecutar herramienta');
      return done(false, { error: 'SERVICIO_NO_DISPONIBLE', detalle: 'no se pudo completar la consulta en este momento' });
    }
  }

  return { execute };
}
