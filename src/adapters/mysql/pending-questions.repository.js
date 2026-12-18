/**
 * Preguntas que el bot no pudo responder. Respalda la frase del examen
 * "la consultaré y te responderé": el negocio las revisa y completa las FAQ.
 */
export function createPendingQuestionsRepository(db) {
  return {
    async add(userId, pregunta) {
      const texto = String(pregunta ?? '').trim().slice(0, 1000);
      if (!texto) return;
      await db.query('INSERT INTO pending_questions (user_id, pregunta) VALUES (?, ?)', [userId, texto]);
    },
  };
}
