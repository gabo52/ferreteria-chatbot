import { z } from '../utils/zod.js';
import { MAX_INPUT_CHARS } from '../services/chat.service.js';

/**
 * POST /api/chat: probar el bot sin Messenger.
 * Body: { "userId": "ana", "message": "¿tienen cemento?" }
 * El cliente se guarda como "api:<userId>" para no mezclarse con los PSID de Messenger.
 */
export const chatBodySchema = z.strictObject({
  userId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, { error: 'solo letras, números, guion y guion bajo (máximo 64)' }),
  message: z.string().trim().min(1).max(MAX_INPUT_CHARS),
});

export function createChatController({ chat }) {
  return {
    async postChat(req, res) {
      const { userId, message } = req.valid.body;
      const result = await chat.handleIncoming({ psid: `api:${userId}`, canal: 'api', text: message });
      res.json({
        userId,
        isNew: result.isNew,
        // En Messenger serían mensajes separados (p. ej. el saludo inicial y la respuesta).
        replies: result.replies.map((r) => r.text),
        tools: result.tools,
      });
    },
  };
}
