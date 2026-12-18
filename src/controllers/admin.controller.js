import { z } from '../utils/zod.js';
import { NotFoundError } from '../utils/errors.js';
import { PSID_PATTERN } from '../adapters/mysql/users.repository.js';

/** Paginación por cursor: ?limit=20&before=<id más bajo de la página anterior> */
const page = (max, def) => ({
  limit: z.coerce.number().int().min(1).max(max).default(def),
  before: z.coerce.number().int().positive().optional(),
});

export const ordersQuerySchema = z.strictObject({
  ...page(100, 20),
  estado: z.enum(['registrado', 'en_preparacion', 'entregado', 'cancelado']).optional(),
});

/** :userId es el identificador del canal: el PSID de Messenger o "api:<userId>" de /api/chat. */
export const conversationParamsSchema = z.strictObject({
  userId: z.string().regex(PSID_PATTERN, { error: 'identificador inválido' }),
});
export const conversationQuerySchema = z.strictObject(page(200, 50));

/** Cursor para pedir la página siguiente (null si no hay más). */
const nextBefore = (rows, limit) => (rows.length === limit ? rows.at(-1).id : null);

export function createAdminController({ repos }) {
  return {
    /** GET /api/orders: pedidos registrados con sus productos. */
    async listOrders(req, res) {
      const { limit, before, estado } = req.valid.query;
      const orders = await repos.orders.listWithItems({ limit, beforeId: before, estado });
      res.json({ orders, next_before: nextBefore(orders, limit) });
    },

    /** GET /api/conversations/:userId: historial del cliente (con las herramientas usadas). */
    async getConversation(req, res) {
      const { userId } = req.valid.params;
      const { limit, before } = req.valid.query;
      const user = await repos.users.findByPsid(userId);
      if (!user) throw new NotFoundError('No existe una conversación con ese usuario');

      const messages = await repos.messages.listByUser(user.id, { limit, beforeId: before });
      res.json({
        user: {
          id: user.id,
          psid: user.psid,
          canal: user.canal,
          nombre: user.nombre,
          celular: user.celular,
          direccion: user.direccion,
          pedido_pendiente: user.pedido_en_curso !== null,
          created_at: user.created_at,
          last_seen_at: user.last_seen_at,
        },
        // listByUser devuelve en orden cronológico; el cursor es el MÁS ANTIGUO de la página.
        messages,
        next_before: messages.length === limit ? messages[0].id : null,
      });
    },
  };
}
