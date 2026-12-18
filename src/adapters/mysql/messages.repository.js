/**
 * Historial de conversación (tabla messages): lo que dijo el cliente y lo que
 * respondió el bot. De aquí sale el contexto del modelo (últimos N mensajes) y
 * el endpoint GET /api/conversations/:userId.
 *
 * - tool_trace: herramientas usadas en el turno. Sirve para depurar y auditar, pero
 *   NO se reenvía al modelo (el contexto son solo los textos).
 * - mid: id del mensaje de Messenger. Es UNIQUE: si Meta reenvía el mismo mensaje
 *   (reintentos del webhook), el segundo INSERT falla y no se procesa dos veces.
 * - enviado: solo para el bot. 1 = el cliente lo recibió; 0 = falló el envío.
 */

/** Error de MySQL por clave única duplicada. */
const isDuplicateKey = (err) => err?.code === 'ER_DUP_ENTRY';

export function createMessagesRepository(db) {
  return {
    /**
     * Guarda el mensaje del cliente.
     * INSERT normal (no INSERT IGNORE: ese convierte CUALQUIER error en advertencia,
     * p. ej. truncaría un texto largo en silencio). Solo el duplicado de mid se trata.
     * @returns {Promise<{ id: number|null, duplicate: boolean }>}
     */
    async addUserMessage(userId, contenido, mid = null) {
      try {
        const [result] = await db.query('INSERT INTO messages (user_id, rol, contenido, mid) VALUES (?, ?, ?, ?)', [
          userId,
          'user',
          contenido,
          mid,
        ]);
        return { id: result.insertId, duplicate: false };
      } catch (err) {
        if (mid !== null && isDuplicateKey(err)) return { id: null, duplicate: true };
        throw err;
      }
    },

    /** Guarda una respuesta del bot (aún sin enviar: enviado = NULL). @returns {Promise<number>} id */
    async addAssistantMessage(userId, contenido, toolTrace = null) {
      const [result] = await db.query('INSERT INTO messages (user_id, rol, contenido, tool_trace) VALUES (?, ?, ?, ?)', [
        userId,
        'assistant',
        contenido,
        toolTrace === null ? null : JSON.stringify(toolTrace),
      ]);
      return result.insertId;
    },

    /** Marca si la respuesta del bot llegó al cliente. */
    async markSent(messageId, ok) {
      await db.query("UPDATE messages SET enviado = ? WHERE id = ? AND rol = 'assistant'", [ok ? 1 : 0, messageId]);
    },

    /**
     * Últimos `limit` mensajes ANTERIORES a beforeId, en orden cronológico, para el modelo.
     * Se excluyen las respuestas que no llegaron al cliente (enviado = 0): el cliente
     * no las vio, así que el modelo no debe darlas por dichas.
     * @returns {Promise<{ role: 'user'|'assistant', content: string }[]>}
     */
    async recentForContext(userId, beforeId, limit) {
      const [rows] = await db.query(
        `SELECT rol, contenido FROM messages
         WHERE user_id = ? AND id < ? AND (enviado IS NULL OR enviado = 1)
         ORDER BY id DESC LIMIT ?`,
        [userId, beforeId, limit],
      );
      return rows.reverse().map((r) => ({ role: r.rol, content: r.contenido }));
    },

    /**
     * Id del último mensaje del bot que el cliente RECIBIÓ, anterior a beforeId.
     * Es la pieza de la regla de confirmación: el pedido solo se registra si el resumen
     * fue ese último mensaje.
     */
    async lastDeliveredAssistantId(userId, beforeId) {
      const [[row]] = await db.query(
        `SELECT id FROM messages
         WHERE user_id = ? AND id < ? AND rol = 'assistant' AND enviado = 1
         ORDER BY id DESC LIMIT 1`,
        [userId, beforeId],
      );
      return row?.id ?? null;
    },

    /**
     * Conversación completa de un usuario para administración (GET /api/conversations).
     * Paginada hacia atrás: beforeId = el id más antiguo de la página anterior.
     */
    async listByUser(userId, { limit = 50, beforeId = null } = {}) {
      const [rows] = await db.query(
        `SELECT id, rol, contenido, tool_trace, enviado, created_at FROM messages
         WHERE user_id = ? ${beforeId ? 'AND id < ?' : ''}
         ORDER BY id DESC LIMIT ?`,
        beforeId ? [userId, beforeId, limit] : [userId, limit],
      );
      return rows.reverse();
    },
  };
}
