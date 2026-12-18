import { toCents } from '../../utils/money.js';

/**
 * Acceso a la tabla products. Recibe un pool o una conexión (ambos tienen .query),
 * así la misma función sirve dentro y fuera de una transacción.
 *
 * Las comparaciones usan la colación utf8mb4_0900_ai_ci: sin distinguir tildes ni
 * mayúsculas ("metrica" encuentra "Métrica").
 */

const COLUMNS = 'id, sku, nombre, unidad, precio, stock';

/** Fila de MySQL -> objeto de dominio. El precio pasa a céntimos enteros. */
function toProduct(row) {
  return {
    id: row.id,
    sku: row.sku,
    nombre: row.nombre,
    unidad: row.unidad,
    precioCentimos: toCents(row.precio),
    stock: row.stock,
  };
}

/** Escapa los comodines de LIKE: "100%" debe buscar "100%", no "100 y cualquier cosa". */
export function escapeLike(text) {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function createProductsRepository(db) {
  return {
    /** Coincidencia exacta de nombre (sin tildes ni mayúsculas). */
    async findByExactName(nombre) {
      const [rows] = await db.query(`SELECT ${COLUMNS} FROM products WHERE activo = 1 AND nombre = ?`, [nombre]);
      return rows.map(toProduct);
    },

    /** Productos cuyo nombre o sinónimos contienen TODAS las palabras. */
    async findByAllTokens(tokens, { limit = 10 } = {}) {
      if (!tokens.length) return [];
      const conditions = tokens.map(() => "CONCAT_WS(' ', nombre, palabras_clave) LIKE ?").join(' AND ');
      const [rows] = await db.query(
        `SELECT ${COLUMNS} FROM products WHERE activo = 1 AND ${conditions} ORDER BY id LIMIT ?`,
        [...tokens.map((t) => `%${escapeLike(t)}%`), limit],
      );
      return rows.map(toProduct);
    },

    /**
     * Alternativas cuando no hay coincidencia: productos cuyo NOMBRE (no sinónimos)
     * contiene ALGUNA palabra de 4+ letras. "taladro bosch" -> Taladro Truper.
     */
    async findAlternatives(tokens, { limit = 3 } = {}) {
      const significant = tokens.filter((t) => t.length >= 4);
      if (!significant.length) return [];
      const conditions = significant.map(() => 'nombre LIKE ?').join(' OR ');
      const [rows] = await db.query(
        `SELECT ${COLUMNS} FROM products WHERE activo = 1 AND (${conditions}) ORDER BY id LIMIT ?`,
        [...significant.map((t) => `%${escapeLike(t)}%`), limit],
      );
      return rows.map(toProduct);
    },
  };
}
