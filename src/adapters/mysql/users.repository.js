/**
 * Acceso a la tabla users. Recibe un pool o una conexión (dentro de una transacción).
 * pedido_en_curso es una columna JSON: mysql2 la devuelve ya parseada, pero se
 * escribe con JSON.stringify.
 */
export function createUsersRepository(db) {
  return {
    /**
     * Crea el usuario si no existe. Lo decide la BASE DE DATOS, de forma atómica:
     * INSERT IGNORE sobre psid UNIQUE -> affectedRows 1 = nuevo, 0 = ya existía.
     * (Así se decide el saludo inicial sin depender del modelo ni de una carrera.)
     */
    async findOrCreateByPsid(psid, canal) {
      const [result] = await db.query('INSERT IGNORE INTO users (psid, canal) VALUES (?, ?)', [psid, canal]);
      const [[user]] = await db.query('SELECT * FROM users WHERE psid = ?', [psid]);
      return { user, isNew: result.affectedRows === 1 };
    },

    async findById(id) {
      const [[user]] = await db.query('SELECT * FROM users WHERE id = ?', [id]);
      return user ?? null;
    },

    /**
     * Bloquea la fila del usuario hasta el fin de la transacción (SELECT ... FOR UPDATE).
     * Dos "sí" simultáneos del mismo cliente quedan en fila: el segundo entra cuando
     * el primero ya registró el pedido y borró el borrador.
     */
    async lockById(id) {
      const [[user]] = await db.query('SELECT id, pedido_en_curso FROM users WHERE id = ? FOR UPDATE', [id]);
      return user ?? null;
    },

    /**
     * Guarda el borrador. Solo el borrador: los datos de entrega pasan al perfil del
     * cliente recién cuando CONFIRMA (completeOrder).
     */
    async saveDraft(userId, borrador) {
      const [result] = await db.query('UPDATE users SET pedido_en_curso = ? WHERE id = ?', [
        JSON.stringify(borrador),
        userId,
      ]);
      if (result.affectedRows !== 1) throw new Error(`No existe el usuario ${userId} para guardar el borrador`);
    },

    async clearDraft(userId) {
      await db.query('UPDATE users SET pedido_en_curso = NULL WHERE id = ?', [userId]);
    },

    /** Al confirmar: guarda los datos de entrega confirmados y borra el borrador (una sentencia). */
    async completeOrder(userId, cliente) {
      await db.query(
        'UPDATE users SET nombre = ?, celular = ?, direccion = ?, pedido_en_curso = NULL WHERE id = ?',
        [cliente.nombre, cliente.celular, cliente.direccion, userId],
      );
    },

    /**
     * Registra qué mensaje del bot mostró el resumen de ESTE borrador.
     * Solo si el borrador vigente sigue siendo el mismo (draft_id).
     * @returns {Promise<boolean>} true si se marcó
     */
    async markSummaryShown(userId, draftId, messageId) {
      const [result] = await db.query(
        `UPDATE users SET pedido_en_curso = JSON_SET(pedido_en_curso, '$.resumen_msg_id', ?)
         WHERE id = ? AND JSON_UNQUOTE(JSON_EXTRACT(pedido_en_curso, '$.draft_id')) = ?`,
        [messageId, userId, draftId],
      );
      return result.affectedRows === 1;
    },
  };
}
