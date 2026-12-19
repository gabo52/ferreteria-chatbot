/**
 * Ciclo de decisión del modelo para UN turno del cliente ("lo más valorado" del examen:
 * el modelo decide solo cuándo necesita información externa).
 *
 *   1. Se envía la conversación con las herramientas disponibles.
 *   2. Si el modelo pide una herramienta, el CÓDIGO la ejecuta (validando todo) y le
 *      devuelve el resultado; se vuelve al paso 1.
 *   3. Cuando el modelo responde con texto, el turno termina.
 *
 * Límite: maxToolCalls herramientas por turno. En la última vuelta se envía
 * tool_choice 'none' para obligarlo a responder con texto (sin bucles infinitos ni
 * costos descontrolados).
 */

/**
 * @param {object} p
 * @param {{ chat(args): Promise<{ message, usage }> }} p.llm
 * @param {object[]} p.tools                 definiciones (definitions.js)
 * @param {(name, rawArgs, ctx) => Promise<{ name, ok, result, ms }>} p.executeTool
 * @param {object[]} p.messages              system + contexto + historial + mensaje actual
 * @param {object} p.ctx                     contexto del servidor para las herramientas
 * @param {number} [p.maxToolCalls=5]
 * @param {{ draft_id, resumen_texto }|null} [p.pendingDraft]  pedido vigente cuyo resumen ya
 *        se mostró en un turno anterior (lo aporta el servicio de chat desde la BD)
 * @returns {Promise<{ text: string, trace: object[], draft: { draft_id, resumen_texto }|null, usage: object }>}
 *          draft = el borrador cuyo resumen quedó en ESTA respuesta (hay que marcarlo como mostrado)
 */
export async function runAgentTurn(params) {
  const trace = [];
  try {
    return await agentTurn(params, trace);
  } catch (err) {
    // Si el modelo falla a mitad del turno, quien llama necesita saber qué herramientas
    // YA se ejecutaron (p. ej. un pedido registrado con COMMIT antes del fallo).
    if (err && typeof err === 'object') err.trace = trace;
    throw err;
  }
}

async function agentTurn({ llm, tools, executeTool, messages, ctx, maxToolCalls = 5, pendingDraft = null }, trace) {
  const conversation = [...messages];
  const usage = { prompt_tokens: 0, completion_tokens: 0, llamadas: 0 };
  let draft = null;
  let registered = false;
  // El borrador pendiente ya no representa lo que el cliente quiere: pidió un cambio que
  // falló (preparar_pedido rechazado) o el registro falló por algo distinto de la falta
  // de confirmación (cambio de precio, stock, datos distintos). No se vuelve a mostrar.
  let staleDraft = false;
  let toolCalls = 0;

  for (;;) {
    const sinHerramientas = toolCalls >= maxToolCalls;
    const { message, usage: u } = await llm.chat({
      messages: conversation,
      tools,
      toolChoice: sinHerramientas ? 'none' : 'auto',
    });
    usage.prompt_tokens += u?.prompt_tokens ?? 0;
    usage.completion_tokens += u?.completion_tokens ?? 0;
    usage.llamadas += 1;

    const calls = (message.tool_calls ?? []).filter((c) => c.type === 'function');
    if (!calls.length || sinHerramientas) {
      const text = message.content?.trim() ?? '';
      if (draft) return { text: ensureSummary(text, draft), trace, draft, usage };
      const pendiente = registered || staleDraft ? null : pendingDraft;
      return { ...reshowPendingSummary(text, pendiente), trace, usage };
    }

    // El mensaje del asistente con tool_calls DEBE ir antes de los resultados (formato de la API).
    conversation.push({ role: 'assistant', content: message.content ?? null, tool_calls: calls });
    for (const call of calls) {
      toolCalls += 1;
      const r = await executeTool(call.function.name, call.function.arguments, ctx);
      trace.push({ name: r.name, ok: r.ok, ms: r.ms, args: call.function.arguments, result: r.result });
      if (r.name === 'preparar_pedido' && r.result?.ok) {
        draft = { draft_id: r.result.draft_id, resumen_texto: r.result.resumen_texto };
      }
      if (r.name === 'registrar_pedido' && r.result?.ok) {
        draft = null; // ya no hay resumen pendiente
        registered = true;
      }
      if (r.name === 'preparar_pedido' && !r.result?.ok) staleDraft = true;
      if (r.name === 'registrar_pedido' && !r.result?.ok && r.result?.motivo !== 'CONFIRMACION_PENDIENTE') staleDraft = true;
      conversation.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(r.result) });
    }
  }
}

/**
 * Si en este turno se preparó un pedido, la respuesta DEBE contener el resumen exacto
 * calculado por el código (el cliente confirma lo que ve). Si el modelo lo omitió o lo
 * reescribió, se agrega el resumen oficial. El modelo nunca muestra totales propios.
 */
export function ensureSummary(text, draft) {
  if (!draft || text.includes(draft.resumen_texto)) return text;
  return [text, draft.resumen_texto, '¿Confirmas tu pedido?'].filter(Boolean).join('\n\n');
}

/**
 * ¿La respuesta le PREGUNTA al cliente si confirma? ("¿Confirmas el pedido?", "¿Lo confirmamos?")
 * Tiene que ser una pregunta: "te confirmo que hacemos delivery" no pide confirmar nada.
 */
const asksConfirmation = (text) => /¿[^¿?]*confirm[^¿?]*\?/i.test(text);

/**
 * Pedido pendiente ya mostrado + el cliente preguntó otra cosa + el modelo pide confirmar
 * sin volver a mostrar el resumen: el código lo agrega. Así el resumen vuelve a ser el
 * ÚLTIMO mensaje del bot y el siguiente "sí" puede registrarse (la regla de confirmación
 * solo acepta el resumen del último mensaje). Garantía en código: el prompt lo pide,
 * pero la prueba con el modelo real mostró que no siempre lo hace.
 * Si el modelo NO pide confirmación (p. ej. el cliente dijo "olvídalo"), no se agrega.
 * @returns {{ text: string, draft: object|null }}
 */
export function reshowPendingSummary(text, pendingDraft) {
  if (!pendingDraft) return { text, draft: null };
  if (text.includes(pendingDraft.resumen_texto)) return { text, draft: pendingDraft };
  if (!asksConfirmation(text)) return { text, draft: null };
  return { text: `${text}\n\n${pendingDraft.resumen_texto}`, draft: pendingDraft };
}
