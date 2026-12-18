/**
 * Tests de integración del esquema contra el MySQL REAL (npm run test:db).
 * Requisito: npm run db:setup ya ejecutado.
 *
 * Todo ocurre dentro de UNA transacción que se deshace al final (ROLLBACK):
 * los tests no dejan datos en la base. (Solo consumen valores de AUTO_INCREMENT.)
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../../src/config/env.js';
import { createMysqlPool } from '../../src/adapters/mysql/pool.js';
import { loadProducts } from '../../scripts/db/products-data.js';

const CHECK_VIOLATED = 'ER_CHECK_CONSTRAINT_VIOLATED';

let pool;
let db;

before(async () => {
  pool = createMysqlPool(getConfig().mysql);
  db = await pool.getConnection();
  await db.beginTransaction();
});

after(async () => {
  await db?.rollback();
  db?.release();
  await pool?.end();
});

/** Crea un usuario de prueba dentro de la transacción y devuelve su id. */
async function crearUsuario(psid = `test:${Date.now()}:${Math.random()}`) {
  const [result] = await db.query("INSERT INTO users (psid, canal) VALUES (?, 'api')", [psid]);
  return result.insertId;
}

describe('esquema MySQL', () => {
  test('existen las 6 tablas con utf8mb4_0900_ai_ci', async () => {
    const [rows] = await db.query(
      'SELECT TABLE_NAME AS t, TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY t',
    );
    assert.deepEqual(
      rows.map((r) => r.t),
      ['messages', 'order_items', 'orders', 'pending_questions', 'products', 'users'],
    );
    for (const row of rows) assert.equal(row.c, 'utf8mb4_0900_ai_ci', row.t);
  });

  test('el catálogo cargado coincide con data/products.json (precio exacto como texto)', async () => {
    const esperados = await loadProducts();
    const [rows] = await db.query('SELECT sku, nombre, precio, unidad FROM products');
    const bySku = Object.fromEntries(rows.map((r) => [r.sku, r]));
    assert.equal(rows.length, esperados.length);
    for (const p of esperados) {
      assert.equal(bySku[p.sku]?.nombre, p.nombre, p.sku);
      assert.equal(bySku[p.sku].precio, p.precio, p.sku);
      assert.equal(bySku[p.sku].unidad, p.unidad, p.sku);
    }
  });

  test('stock negativo y precio 0 son rechazados por la BD', async () => {
    await assert.rejects(db.query('UPDATE products SET stock = -1 ORDER BY id LIMIT 1'), { code: CHECK_VIOLATED });
    await assert.rejects(db.query('UPDATE products SET precio = 0 ORDER BY id LIMIT 1'), { code: CHECK_VIOLATED });
  });

  test('un PSID no puede registrarse dos veces (base del saludo inicial)', async () => {
    const psid = `test:dup:${Date.now()}`;
    await crearUsuario(psid);
    await assert.rejects(crearUsuario(psid), { code: 'ER_DUP_ENTRY' });
  });

  test('celular peruano: 9 dígitos empezando en 9', async () => {
    const userId = await crearUsuario();
    await db.query('UPDATE users SET celular = ? WHERE id = ?', ['987654321', userId]);
    for (const invalido of ['887654321', '98765432', '9876543xx']) {
      await assert.rejects(
        db.query('UPDATE users SET celular = ? WHERE id = ?', [invalido, userId]),
        { code: CHECK_VIOLATED },
        invalido,
      );
    }
  });

  test('una línea de pedido con subtotal incorrecto es rechazada', async () => {
    const userId = await crearUsuario();
    const [order] = await db.query(
      "INSERT INTO orders (user_id, nombre_cliente, celular, direccion, total) VALUES (?, 'Ana', '987654321', 'Av. Lima 123', 57.00)",
      [userId],
    );
    const [[producto]] = await db.query('SELECT id FROM products ORDER BY id LIMIT 1');
    await db.query(
      'INSERT INTO order_items (order_id, product_id, cantidad, precio_unitario, subtotal) VALUES (?, ?, 2, 28.50, 57.00)',
      [order.insertId, producto.id],
    );
    await assert.rejects(
      db.query(
        'INSERT INTO order_items (order_id, product_id, cantidad, precio_unitario, subtotal) VALUES (?, ?, 2, 28.50, 50.00)',
        [order.insertId, producto.id + 1],
      ),
      { code: CHECK_VIOLATED },
    );
  });

  test('no se puede crear un pedido de un usuario inexistente', async () => {
    await assert.rejects(
      db.query(
        "INSERT INTO orders (user_id, nombre_cliente, celular, direccion, total) VALUES (4294967295, 'X', '987654321', 'Y', 1)",
      ),
      { code: 'ER_NO_REFERENCED_ROW_2' },
    );
  });

  test('mensajes: mid único y emojis/tildes intactos', async () => {
    const userId = await crearUsuario();
    const mid = `m_test_${Date.now()}`;
    await db.query("INSERT INTO messages (user_id, rol, contenido, mid) VALUES (?, 'user', ?, ?)", [
      userId,
      'Quiero 2 bolsas de cemento 🔨 ñandú',
      mid,
    ]);
    const [[row]] = await db.query('SELECT contenido FROM messages WHERE mid = ?', [mid]);
    assert.equal(row.contenido, 'Quiero 2 bolsas de cemento 🔨 ñandú');
    await assert.rejects(
      db.query("INSERT INTO messages (user_id, rol, contenido, mid) VALUES (?, 'user', 'otra vez', ?)", [userId, mid]),
      { code: 'ER_DUP_ENTRY' },
    );
  });

  test('created_at se guarda en UTC', async () => {
    const userId = await crearUsuario();
    const [[row]] = await db.query('SELECT created_at FROM users WHERE id = ?', [userId]);
    assert.ok(Math.abs(row.created_at - Date.now()) < 60_000, `desfase: ${row.created_at.toISOString()}`);
  });
});
