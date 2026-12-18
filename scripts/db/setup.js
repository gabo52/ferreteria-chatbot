/**
 * npm run db:setup  -> crea las tablas (si no existen) y carga o actualiza los productos.
 *                      Idempotente: se puede ejecutar varias veces.
 *                      Actualiza nombre, descripción, unidad, sinónimos y precio, pero
 *                      NO toca el stock (es lo que modifican los pedidos).
 * npm run db:reset  -> BORRA todas las tablas y las recrea con el stock inicial.
 *                      Solo para desarrollo: se niega a correr con NODE_ENV=production.
 *
 * Usa una conexión simple con multipleStatements (para ejecutar schema.sql completo).
 * Esa opción solo se activa aquí, con un archivo SQL nuestro: nunca en la aplicación.
 */
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { getConfig } from '../../src/config/env.js';
import { buildConnectionOptions, SESSION_SETUP_SQL } from '../../src/adapters/mysql/pool.js';
import { loadProducts } from './products-data.js';

const SCHEMA_PATH = fileURLToPath(new URL('./schema.sql', import.meta.url));
// Orden inverso a las claves foráneas: primero las tablas que dependen de otras.
const TABLES_DROP_ORDER = ['pending_questions', 'messages', 'order_items', 'orders', 'users', 'products'];

const config = getConfig();
const reset = process.argv.includes('--reset');

if (reset && config.env === 'production') {
  console.error('db:reset está prohibido con NODE_ENV=production.');
  process.exit(1);
}

// Validar los datos ANTES de tocar la base de datos.
const products = await loadProducts();

const connection = await mysql.createConnection({
  ...buildConnectionOptions(config.mysql),
  multipleStatements: true,
});

try {
  await connection.query(SESSION_SETUP_SQL);

  if (reset) {
    for (const table of TABLES_DROP_ORDER) await connection.query(`DROP TABLE IF EXISTS ${table}`);
    console.log(`Tablas borradas: ${TABLES_DROP_ORDER.join(', ')}`);
  }

  await connection.query(await fs.readFile(SCHEMA_PATH, 'utf8'));
  console.log('Esquema aplicado (6 tablas).');

  const rows = products.map((p) => [
    p.sku,
    p.nombre,
    p.descripcion,
    p.unidad,
    p.palabras_clave.join(', '),
    p.precio,
    p.stock,
  ]);
  // "AS nuevo" (MySQL 8.0.19+) reemplaza a VALUES(), que está obsoleto.
  await connection.query(
    `INSERT INTO products (sku, nombre, descripcion, unidad, palabras_clave, precio, stock)
     VALUES ? AS nuevo
     ON DUPLICATE KEY UPDATE
       nombre = nuevo.nombre,
       descripcion = nuevo.descripcion,
       unidad = nuevo.unidad,
       palabras_clave = nuevo.palabras_clave,
       precio = nuevo.precio`,
    [rows],
  );

  const [catalogo] = await connection.query(
    'SELECT id, sku, nombre, precio, stock, unidad FROM products ORDER BY id',
  );
  console.log(`\nCatálogo (${catalogo.length} productos):`);
  console.table(catalogo);
} finally {
  await connection.end();
}
