import { fromCents } from '../../utils/money.js';

/** Acceso a orders y order_items. Las inserciones se usan dentro de una transacción. */
export function createOrdersRepository(db) {
  return {
    /** @returns {Promise<number>} id del pedido */
    async insertOrder({ userId, cliente, totalCentimos }) {
      const [result] = await db.query(
        'INSERT INTO orders (user_id, nombre_cliente, celular, direccion, total) VALUES (?, ?, ?, ?, ?)',
        [userId, cliente.nombre, cliente.celular, cliente.direccion, fromCents(totalCentimos)],
      );
      return result.insertId;
    },

    /** Líneas del pedido con el precio del momento (copia histórica). */
    async insertItems(orderId, items) {
      const rows = items.map((i) => [
        orderId,
        i.product_id,
        i.cantidad,
        fromCents(i.precio_centimos),
        fromCents(i.subtotal_centimos),
      ]);
      await db.query(
        'INSERT INTO order_items (order_id, product_id, cantidad, precio_unitario, subtotal) VALUES ?',
        [rows],
      );
    },

    /**
     * Pedidos para administración (GET /api/orders), del más nuevo al más antiguo, con
     * sus líneas. Paginación por cursor: beforeId = id más bajo de la página anterior
     * (estable aunque entren pedidos nuevos, a diferencia de OFFSET).
     * Dos consultas (pedidos y luego sus líneas) en vez de una por pedido.
     */
    async listWithItems({ limit = 20, beforeId = null, estado = null } = {}) {
      const where = [];
      const params = [];
      if (beforeId) {
        where.push('o.id < ?');
        params.push(beforeId);
      }
      if (estado) {
        where.push('o.estado = ?');
        params.push(estado);
      }
      const [orders] = await db.query(
        `SELECT o.id, o.user_id, u.psid, o.nombre_cliente, o.celular, o.direccion, o.total, o.estado, o.created_at
         FROM orders o JOIN users u ON u.id = o.user_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY o.id DESC LIMIT ?`,
        [...params, limit],
      );
      if (!orders.length) return [];

      const [items] = await db.query(
        `SELECT i.order_id, p.sku, p.nombre, i.cantidad, i.precio_unitario, i.subtotal
         FROM order_items i JOIN products p ON p.id = i.product_id
         WHERE i.order_id IN (?) ORDER BY i.order_id, p.id`,
        [orders.map((o) => o.id)],
      );
      return orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.id).map(({ order_id, ...i }) => i) }));
    },

    /** Último pedido del cliente (para responder "¿cómo va mi pedido?"). */
    async findLastByUser(userId) {
      const [[row]] = await db.query(
        'SELECT id, estado, created_at, total FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1',
        [userId],
      );
      return row ?? null;
    },
  };
}
