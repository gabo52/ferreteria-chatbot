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
