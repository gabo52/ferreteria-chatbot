/**
 * Servicio de chat: procesa UN mensaje de un cliente de principio a fin. Es el mismo
 * para los dos canales: POST /api/chat y el webhook de Messenger solo cambian cómo se
 * ENTREGA la respuesta (función send).
 *
 *   1. Cola por cliente: sus mensajes se procesan de a uno y en orden.
 *   2. La BASE DE DATOS decide si el cliente es nuevo (saludo inicial del examen).
 *   3. Se guarda el mensaje del cliente. Si su mid ya existía (Meta reintentó), se ignora.
 *   4. Cliente nuevo: se envía el saludo fijo. Si solo saludó, el turno termina ahí
 *      (no se llama al modelo).
 *   5. Contexto desde MySQL: últimos N mensajes, perfil, pedido pendiente, último pedido
 *      y catálogo. El modelo decide qué herramientas usar (agent-loop).
 *   6. Se guarda la respuesta con las herramientas usadas, se entrega y se marca si llegó.
 *   7. Si la respuesta mostró el resumen de un pedido Y llegó al cliente, se registra
 *      qué mensaje lo mostró (la regla de confirmación depende de eso).
 *   8. Si el bot respondió "no cuento con la información", la pregunta queda pendiente.
 */
import { runAgentTurn } from './agent-loop.js';
import { GREETING_MESSAGE, isOnlyGreeting } from './greeting.js';
import { pendingSummary } from './order-rules.js';
import { buildContextMessage, getSystemPrompt, isFallbackReply } from '../prompts/index.js';
import { createKeyedQueue } from '../utils/keyed-queue.js';
import { ValidationError } from '../utils/errors.js';

/** Largo máximo del mensaje del cliente que se procesa (el resto se descarta). */
export const MAX_INPUT_CHARS = 1000;

/** Si el modelo devolviera texto vacío (no debería), el cliente igual recibe algo útil. */
export const EMPTY_REPLY = 'Disculpa, no logré procesar tu mensaje. ¿Me lo puedes escribir de otra forma?';

/**
 * Confirmación fija para cuando el modelo falla DESPUÉS de registrar el pedido (el
 * COMMIT ya ocurrió): el cliente igual recibe su número de pedido real, con los datos
 * que devolvió el código, no el modelo.
 */
export const orderConfirmedReply = ({ pedido_id, total }) =>
  `¡Listo! Tu pedido número ${pedido_id} quedó registrado por un total de ${total}. Gracias por tu compra.`;

/** Corre el turno del modelo; si falla tras registrar un pedido, confirma con el mensaje fijo. */
async function runTurnSafely(params, { userId, logger }) {
  try {
    return await runAgentTurn(params);
  } catch (err) {
    const registro = err?.trace?.find((t) => t.name === 'registrar_pedido' && t.result?.ok);
    if (!registro) throw err;
    logger?.error({ err, userId, pedidoId: registro.result.pedido_id }, 'el modelo falló tras registrar el pedido');
    return { text: orderConfirmedReply(registro.result), trace: err.trace, draft: null, usage: null };
  }
}

/** Traza para la columna tool_trace: los argumentos como objeto (si son JSON válido). */
function toStoredTrace(trace) {
  if (!trace.length) return null;
  return trace.map(({ name, ok, ms, args, result }) => {
    let parsedArgs = args;
    try {
      parsedArgs = JSON.parse(args);
    } catch {
      // se guarda tal cual: es justo lo que conviene ver al depurar un JSON roto del modelo
    }
    return { name, ok, ms, args: parsedArgs, result };
  });
}

/**
 * @param {object} deps
 * @param {object} deps.repos  { users, messages, orders, products, pendingQuestions }
 * @param {object} deps.orderService   marcarResumenMostrado(...)
 * @param {object} deps.llm            adapter de OpenAI
 * @param {object[]} deps.tools        definiciones de herramientas
 * @param {Function} deps.executeTool  ejecutor que valida los argumentos
 * @param {{ contextMessages: number, maxToolCalls: number }} deps.chatConfig
 * @param {object} [deps.logger]
 * @param {() => Date} [deps.now]      reloj inyectable (tests)
 */
export function createChatService({ repos, orderService, llm, tools, executeTool, chatConfig, logger, now = () => new Date() }) {
  const queue = createKeyedQueue();

  /** Guarda una respuesta del bot, la entrega y registra si llegó. Nunca lanza por el envío. */
  async function deliver(userId, text, send, trace = null) {
    const id = await repos.messages.addAssistantMessage(userId, text, toStoredTrace(trace ?? []));
    let ok;
    try {
      ok = (await send(text)) !== false;
    } catch (err) {
      ok = false;
      logger?.warn({ err, userId, messageId: id }, 'no se pudo entregar la respuesta');
    }
    try {
      await repos.messages.markSent(id, ok);
    } catch (err) {
      // El mensaje YA se entregó (o no): un fallo al anotarlo no debe convertirse en una
      // disculpa al cliente. Si era un resumen, su "sí" se rechaza y el bot lo vuelve a mostrar.
      logger?.error({ err, userId, messageId: id }, 'no se pudo registrar si la respuesta llegó');
    }
    return { id, text, delivered: ok };
  }

  async function processTurn({ psid, canal, text, mid, send, fixedReply }) {
    const started = Date.now();
    const { user, isNew } = await repos.users.findOrCreateByPsid(psid, canal);

    const saved = await repos.messages.addUserMessage(user.id, text, mid);
    if (saved.duplicate) {
      logger?.info({ userId: user.id }, 'mensaje duplicado ignorado (mismo mid)');
      return { userId: user.id, isNew: false, duplicate: true, replies: [], tools: [] };
    }

    const replies = [];
    if (isNew) replies.push(await deliver(user.id, GREETING_MESSAGE, send));

    // Respuesta fija (p. ej. un sticker o una foto): pasa por la cola, el historial y la
    // deduplicación como cualquier mensaje, pero sin llamar al modelo.
    if (fixedReply) {
      replies.push(await deliver(user.id, fixedReply, send));
      logger?.info({ userId: user.id, isNew, ms: Date.now() - started }, 'respuesta fija (sin modelo)');
      return { userId: user.id, isNew, duplicate: false, replies, tools: [] };
    }

    if (isNew) {
      if (isOnlyGreeting(text)) {
        logger?.info({ userId: user.id, isNew, ms: Date.now() - started }, 'saludo inicial (sin modelo)');
        return { userId: user.id, isNew, duplicate: false, replies, tools: [] };
      }
    }

    // Contexto: todo desde MySQL, anterior al mensaje actual.
    const [perfil, historial, lastAssistantMessageId, ultimoPedido, catalogo] = await Promise.all([
      repos.users.findById(user.id),
      repos.messages.recentForContext(user.id, saved.id, chatConfig.contextMessages),
      repos.messages.lastDeliveredAssistantId(user.id, saved.id),
      repos.orders.findLastByUser(user.id),
      repos.products.listActiveNames(),
    ]);
    const ahora = now();

    const turn = await runTurnSafely({
      llm,
      tools,
      executeTool,
      messages: [
        { role: 'system', content: getSystemPrompt() },
        {
          role: 'system',
          content: buildContextMessage({ now: ahora, perfil, borrador: perfil?.pedido_en_curso, ultimoPedido, catalogo, lastAssistantMessageId }),
        },
        ...historial,
        { role: 'user', content: text },
      ],
      ctx: { userId: user.id, lastAssistantMessageId, userMessage: text },
      maxToolCalls: chatConfig.maxToolCalls,
      pendingDraft: pendingSummary(perfil?.pedido_en_curso, ahora),
    }, { userId: user.id, logger });

    const replyText = turn.text.trim() || EMPTY_REPLY;
    const reply = await deliver(user.id, replyText, send, turn.trace);
    replies.push(reply);

    // Registros posteriores a la entrega: el cliente YA recibió la respuesta, así que un
    // fallo aquí se registra en el log pero no convierte el turno en un error.
    try {
      // Solo si el cliente RECIBIÓ el resumen puede confirmarlo en su próximo mensaje.
      // (Si esto fallara, su "sí" se rechaza y el bot vuelve a mostrar el resumen.)
      if (turn.draft && reply.delivered && replyText.includes(turn.draft.resumen_texto)) {
        await orderService.marcarResumenMostrado(user.id, turn.draft.draft_id, reply.id);
      }
      if (isFallbackReply(replyText)) await repos.pendingQuestions.add(user.id, text);
    } catch (err) {
      logger?.error({ err, userId: user.id, messageId: reply.id }, 'fallo al registrar datos tras la respuesta');
    }

    const toolNames = turn.trace.map((t) => (t.ok ? t.name : `${t.name}:error`));
    logger?.info(
      { userId: user.id, isNew, tools: toolNames, ms: Date.now() - started, tokens: turn.usage, delivered: reply.delivered },
      'turno procesado',
    );
    return { userId: user.id, isNew, duplicate: false, replies, tools: toolNames };
  }

  return {
    /**
     * Procesa un mensaje entrante.
     * @param {object} p
     * @param {string} p.psid    PSID de Messenger o "api:<id>"
     * @param {'messenger'|'api'} p.canal
     * @param {string} p.text
     * @param {string|null} [p.mid]   id del mensaje en Messenger (evita duplicados)
     * @param {string|null} [p.fixedReply]  respuesta fija sin modelo (adjuntos); text describe lo recibido
     * @param {(text: string) => Promise<boolean|void>} [p.send]  entrega una respuesta;
     *        false o un error = no llegó. En /api/chat la respuesta va en el JSON (siempre llega).
     * @returns {Promise<{ userId, isNew, duplicate, replies: {id, text, delivered}[], tools: string[] }>}
     *          Los errores del modelo (UpstreamError) se propagan: el canal decide qué hacer.
     */
    handleIncoming({ psid, canal, text, mid = null, send = async () => true, fixedReply = null }) {
      const clean = String(text ?? '').trim().slice(0, MAX_INPUT_CHARS);
      if (!clean) return Promise.reject(new ValidationError('El mensaje está vacío'));
      return queue.run(psid, () => processTurn({ psid, canal, text: clean, mid, send, fixedReply }));
    },

    /** Espera a que terminen los turnos en curso (apagado ordenado). */
    drain: () => queue.drain(),
  };
}
