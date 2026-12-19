/**
 * Servicio de Messenger: convierte los eventos del webhook en turnos del chat.
 *
 * Meta envía lotes: { object: 'page', entry: [{ messaging: [evento, ...] }] }.
 * De cada evento interesa:
 *   - message con texto       -> turno del chat (el mid evita procesarlo dos veces)
 *   - postback (un botón)      -> se trata como texto (su title)
 *   - message sin texto        -> sticker, foto, audio: respuesta fija, sin llamar al modelo
 *                                 (pero por la cola, el historial y la deduplicación por mid)
 *   - el pulgar "Me gusta"     -> una respuesta amable (NO se toma como "sí" a un pedido)
 *   - echo, delivery, read...  -> se ignoran (no son mensajes del cliente)
 *
 * Cada evento tiene su propio try/catch: si uno falla, el cliente recibe una disculpa
 * y los demás eventos del lote siguen su curso.
 */

export const ATTACHMENT_REPLY =
  'Por ahora solo puedo leer mensajes de texto. ¿Me escribes tu consulta, por favor?';
export const LIKE_REPLY = '¡Con gusto! Si necesitas algo más, escríbeme.';
/** sticker_id del pulgar "Me gusta" de Messenger (los tres tamaños). */
const LIKE_STICKERS = new Set([369239263222822, 369239343222814, 369239383222810]);
export const APOLOGY_REPLY =
  'Disculpa, tuve un problema técnico para responderte. ¿Me lo puedes volver a escribir en un momento?';

/** PSID de Messenger: identificador numérico de la persona en ESTA página. */
const PSID = /^\d{1,64}$/;
const str = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * Extrae los eventos que hay que atender, en orden.
 * @returns {{ psid: string, kind: 'text'|'attachment'|'like', text?: string, mid: string|null }[]}
 */
export function extractEvents(body) {
  const events = [];
  for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
    for (const event of Array.isArray(entry?.messaging) ? entry.messaging : []) {
      const psid = event?.sender?.id;
      if (typeof psid !== 'string' || !PSID.test(psid)) continue;

      const { message, postback } = event;
      if (message) {
        if (message.is_echo) continue; // copia de lo que envió la propia página
        const mid = str(message.mid) || null;
        const text = str(message.text);
        if (text) events.push({ psid, kind: 'text', text, mid });
        else if (LIKE_STICKERS.has(message.sticker_id)) events.push({ psid, kind: 'like', mid });
        else events.push({ psid, kind: 'attachment', mid });
      } else if (postback) {
        // Solo textos: un title/payload que no sea string se ignora (nunca String() sobre datos externos)
        const text = str(postback.title) || str(postback.payload);
        if (text) events.push({ psid, kind: 'text', text, mid: str(postback.mid) || null });
      }
      // delivery, read, reaction, standby...: no requieren respuesta
    }
  }
  return events;
}

/**
 * @param {object} deps
 * @param {{ handleIncoming: Function }} deps.chat
 * @param {{ sendText: Function, typingOn: Function }} deps.meta
 * @param {object} [deps.logger]
 */
export function createMessengerService({ chat, meta, logger }) {
  const inFlight = new Set();
  let accepting = true;

  /** Texto que queda en el historial y respuesta fija según el tipo de evento. */
  const FIXED = {
    attachment: { text: '[el cliente envió un adjunto sin texto]', reply: ATTACHMENT_REPLY },
    like: { text: '[el cliente envió un "Me gusta"]', reply: LIKE_REPLY },
  };

  async function handleEvent(event) {
    const { psid } = event;
    const fixed = FIXED[event.kind] ?? null;
    if (!fixed) meta.typingOn(psid);
    try {
      // handleIncoming se llama sin await previo: así encola en el orden de los eventos.
      await chat.handleIncoming({
        psid,
        canal: 'messenger',
        text: fixed ? fixed.text : event.text,
        mid: event.mid,
        fixedReply: fixed?.reply ?? null,
        send: (text) => meta.sendText(psid, text),
      });
    } catch (err) {
      logger?.error({ err, psid }, 'falló el procesamiento de un mensaje de Messenger');
      await meta.sendText(psid, APOLOGY_REPLY);
    }
  }

  return {
    /**
     * Procesa un lote del webhook. Se llama DESPUÉS de responder 200 a Meta.
     * handleIncoming se invoca en el mismo orden de los eventos, así la cola por cliente
     * respeta el orden en que el cliente escribió.
     * Nunca rechaza: todo error queda en el log.
     */
    process(body) {
      const work = Promise.resolve()
        .then(() =>
          Promise.allSettled(
            extractEvents(body).map((event) =>
              handleEvent(event).catch((err) => logger?.error({ err, psid: event.psid }, 'error al atender un evento')),
            ),
          ),
        )
        .catch((err) => logger?.error({ err }, 'lote de Messenger inválido'));
      inFlight.add(work);
      work.finally(() => inFlight.delete(work));
      return work;
    },

    /** false durante el apagado: el webhook responde 503 y Meta reintenta más tarde. */
    get accepting() {
      return accepting;
    },

    /** Deja de aceptar lotes y espera a que terminen los que están en curso (apagado). */
    async stop() {
      accepting = false;
      await this.idle();
    },

    /** Espera a que terminen los lotes en curso (tests y apagado ordenado). */
    async idle() {
      while (inFlight.size) await Promise.all([...inFlight]);
    },
  };
}
