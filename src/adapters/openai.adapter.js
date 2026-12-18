import OpenAI from 'openai';
import { UpstreamError } from '../utils/errors.js';

/**
 * Adapter de OpenAI: el único archivo que conoce el SDK.
 *
 * Decisiones (verificadas en la documentación oficial de gpt-6-luna):
 *  - reasoning_effort se envía SIEMPRE explícito: el valor por defecto del modelo es
 *    "medium", y en Chat Completions el function calling solo funciona con "none".
 *  - max_completion_tokens (max_tokens está obsoleto en los modelos nuevos).
 *  - parallel_tool_calls: false -> como máximo una herramienta por respuesta; el flujo
 *    del pedido es secuencial y así es predecible.
 *  - No se envía temperature: no está confirmado que este modelo lo acepte.
 *  - Timeout y 2 reintentos automáticos (el SDK reintenta 429 y 5xx).
 *
 * @param {object} cfg       config.openai
 * @param {object} [deps]
 * @param {object} [deps.logger]
 * @param {object} [deps.client]  cliente inyectable (los tests pasan uno falso)
 */
export function createOpenAIAdapter(cfg, { logger, client } = {}) {
  const openai = client ?? new OpenAI({ apiKey: cfg.apiKey, timeout: cfg.timeoutMs, maxRetries: 2 });

  /** Ejecuta una llamada y convierte cualquier fallo en UpstreamError (502). */
  async function call(operation, fn) {
    const started = performance.now();
    try {
      return await fn();
    } catch (error) {
      const info = { status: error?.status, code: error?.code, type: error?.type };
      logger?.error({ operation, ...info, message: error?.message }, 'fallo en OpenAI');
      throw new UpstreamError('OpenAI', { cause: error, details: { service: 'OpenAI', ...info } });
    } finally {
      logger?.debug({ operation, ms: Math.round(performance.now() - started) }, 'llamada a OpenAI');
    }
  }

  return {
    model: cfg.model,

    /**
     * Una vuelta de chat. Devuelve el mensaje del asistente (con texto o tool_calls).
     * @param {object}   params
     * @param {object[]} params.messages
     * @param {object[]} [params.tools]
     * @param {'auto'|'required'|'none'} [params.toolChoice='auto']
     */
    async chat({ messages, tools, toolChoice = 'auto' }) {
      const request = {
        model: cfg.model,
        messages,
        reasoning_effort: cfg.reasoningEffort,
        max_completion_tokens: cfg.maxCompletionTokens,
      };
      if (tools?.length) {
        request.tools = tools;
        request.tool_choice = toolChoice;
        request.parallel_tool_calls = false;
      }

      const response = await call('chat', () => openai.chat.completions.create(request));
      const [choice] = response.choices;
      return { message: choice.message, finishReason: choice.finish_reason, usage: response.usage };
    },

    /** Convierte textos en vectores (en el mismo orden de entrada). */
    async embed(texts) {
      const input = Array.isArray(texts) ? texts : [texts];
      const response = await call('embed', () =>
        openai.embeddings.create({ model: cfg.embeddingModel, input }),
      );
      return [...response.data].sort((a, b) => a.index - b.index).map((item) => item.embedding);
    },

    /** Comprueba que el modelo configurado existe y es accesible con esta API key. */
    async checkModel() {
      const model = await call('checkModel', () => openai.models.retrieve(cfg.model));
      return model.id;
    },
  };
}
