import { createOrdersRepository } from './orders.repository.js';
import { createProductsRepository } from './products.repository.js';
import { createUsersRepository } from './users.repository.js';

/**
 * Solo el deadlock se reintenta: MySQL lo detecta al instante y repetir suele bastar.
 * Una espera de bloqueo agotada (ER_LOCK_WAIT_TIMEOUT, 5 s: ver SESSION_SETUP_SQL)
 * NO se reintenta: duplicaría la espera y el webhook de Meta exige responder rápido.
 */
const RETRYABLE = new Set(['ER_LOCK_DEADLOCK']);

/**
 * Ejecuta work(conexión) dentro de una transacción.
 *  - Si work termina: COMMIT.
 *  - Si work lanza: ROLLBACK y se relanza el error.
 *  - Si MySQL aborta por deadlock: se reintenta la transacción completa (1 vez por defecto).
 *  - La conexión SIEMPRE vuelve al pool (finally).
 */
export async function withTransaction(pool, work, { retries = 1, logger } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback().catch(() => {});
      if (RETRYABLE.has(error.code) && attempt < retries) {
        logger?.warn({ code: error.code, attempt: attempt + 1 }, 'transacción reintentada por concurrencia');
        continue;
      }
      throw error;
    } finally {
      connection.release();
    }
  }
}

/**
 * Crea runInTransaction(work): work recibe los repositorios YA ligados a la conexión
 * de la transacción. El servicio de pedidos no conoce mysql2 ni las conexiones.
 */
export function createTransactionRunner(pool, options) {
  return (work) =>
    withTransaction(
      pool,
      (connection) =>
        work({
          users: createUsersRepository(connection),
          products: createProductsRepository(connection),
          orders: createOrdersRepository(connection),
        }),
      options,
    );
}
