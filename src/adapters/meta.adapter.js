/**
 * Adapter de Meta (Send API de Messenger): el único archivo que habla con graph.facebook.com.
 *
 * - Texto plano de máximo 2000 caracteres por mensaje: los largos se dividen por párrafos.
 * - Timeout de 10 s por petición.
 * - Errores de Meta (cuerpo { error: { code, error_subcode } }):
 *     190            token vencido o inválido -> error grave en el log, sin reintentar
 *     10 + 2018278   fuera de la ventana de 24 h, 551 cliente no disponible -> se descarta
 *     613, 1, 2, 4   límite o error temporal de Meta, y cualquier 5xx -> reintento con espera creciente
 *     613 + 2018338  "estás enviando demasiado": no sirve reintentar en milisegundos -> falla
 *     timeout        NO se reintenta: Meta pudo haberlo recibido y el cliente lo vería dos veces
 * - El token NUNCA aparece en un log: va en la URL, y aquí nunca se registra la URL.
 */

export const MAX_MESSAGE_CHARS = 2000;
const RETRYABLE_CODES = new Set([1, 2, 4, 613]);
const OUTSIDE_WINDOW_SUBCODE = 2018278;
const SLOW_DOWN_SUBCODE = 2018338;

/** ¿El carácter en i es la primera mitad de un emoji (par sustituto UTF-16)? */
const isHighSurrogate = (text, i) => {
  const c = text.charCodeAt(i);
  return c >= 0xd800 && c <= 0xdbff;
};

/**
 * Divide un texto largo en partes de hasta `max` caracteres, cortando de preferencia
 * entre párrafos, luego entre líneas, luego entre palabras; como último recurso, en seco.
 */
export function splitMessage(text, max = MAX_MESSAGE_CHARS) {
  const parts = [];
  let rest = String(text).trim();
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = window.lastIndexOf('\n\n');
    if (cut < max * 0.5) cut = window.lastIndexOf('\n');
    if (cut < max * 0.5) cut = window.lastIndexOf(' ');
    if (cut <= 0) {
      cut = max;
      if (isHighSurrogate(rest, cut - 1)) cut -= 1; // no partir un emoji por la mitad
    }
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Clasifica una respuesta fallida de la Send API. */
export function classifyMetaError(status, body) {
  const code = body?.error?.code;
  const subcode = body?.error?.error_subcode;
  if (code === 190) return 'fatal';
  if (subcode === OUTSIDE_WINDOW_SUBCODE || code === 551) return 'discard';
  if (subcode === SLOW_DOWN_SUBCODE) return 'fail';
  if (RETRYABLE_CODES.has(code) || status >= 500 || status === 429) return 'retry';
  return 'fail'; // p. ej. el código 10 sin ese subcódigo es un problema de PERMISOS de la app
}

/**
 * @param {object} cfg  { pageAccessToken, graphVersion }
 * @param {object} [opts]
 * @param {Function} [opts.fetch]   inyectable en tests (por defecto, fetch de Node)
 * @param {object}   [opts.logger]
 * @param {number}   [opts.timeoutMs=10000]
 * @param {number}   [opts.retries=2]       reintentos tras el primer intento
 * @param {number}   [opts.baseDelayMs=500] espera del primer reintento (luego x2)
 */
export function createMetaAdapter(cfg, { fetch: fetchFn = globalThis.fetch, logger, timeoutMs = 10_000, retries = 2, baseDelayMs = 500 } = {}) {
  const url = `https://graph.facebook.com/${cfg.graphVersion}/me/messages?access_token=${encodeURIComponent(cfg.pageAccessToken)}`;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Una petición a la Send API con reintentos. @returns {Promise<boolean>} true si Meta la aceptó */
  async function post(payload, { what, psid, maxRetries = retries }) {
    for (let attempt = 0; ; attempt += 1) {
      let status = 0;
      let body = null;
      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = res.status;
        if (res.ok) {
          await res.body?.cancel?.(); // no se usa la respuesta: se libera la conexión
          return true;
        }
        body = await res.json().catch(() => null);
      } catch (err) {
        if (err.name === 'TimeoutError') {
          logger?.warn({ what, psid, attempt }, 'Meta no respondió a tiempo: no se reintenta para no duplicar el mensaje');
          return false;
        }
        // red caída antes de enviar (conexión rechazada, DNS): se trata como error temporal
        body = { error: { message: err.message } };
        status = 503;
      }

      const kind = classifyMetaError(status, body);
      const info = { what, psid, status, code: body?.error?.code, subcode: body?.error?.error_subcode, attempt, fbtrace_id: body?.error?.fbtrace_id };
      if (kind === 'fatal') {
        logger?.error(info, 'Meta rechazó el token de página (código 190): hay que renovarlo');
        return false;
      }
      if (kind === 'discard') {
        logger?.warn(info, 'Meta no permite enviar este mensaje (ventana de 24 h o cliente no disponible): se descarta');
        return false;
      }
      if (kind === 'retry' && attempt < maxRetries) {
        logger?.warn(info, 'error temporal de Meta: se reintenta');
        await sleep(baseDelayMs * 2 ** attempt);
        continue;
      }
      logger?.error({ ...info, message: body?.error?.message }, 'no se pudo enviar el mensaje a Messenger');
      return false;
    }
  }

  return {
    /**
     * Envía un texto (dividido si pasa de 2000 caracteres), en orden.
     * @returns {Promise<boolean>} true solo si TODAS las partes llegaron
     */
    async sendText(psid, text) {
      for (const part of splitMessage(text)) {
        const ok = await post(
          { recipient: { id: psid }, messaging_type: 'RESPONSE', message: { text: part } },
          { what: 'texto', psid },
        );
        if (!ok) return false;
      }
      return true;
    },

    /** "Escribiendo...": petición aparte; no se espera ni se reintenta (si falla, no importa). */
    typingOn(psid) {
      post({ recipient: { id: psid }, sender_action: 'typing_on' }, { what: 'typing_on', psid, maxRetries: 0 })
        .catch(() => {});
    },
  };
}
