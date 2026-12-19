/**
 * Reconocimiento de productos y consultarProductos contra el MySQL REAL (npm run test:db).
 * Requisito: npm run db:setup. Las pruebas que modifican stock lo hacen dentro de una
 * transacción que se deshace (ROLLBACK): no dejan cambios.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../../src/config/env.js';
import { createMysqlPool } from '../../src/adapters/mysql/pool.js';
import { createProductsRepository } from '../../src/adapters/mysql/products.repository.js';
import { createOrderService } from '../../src/services/order.service.js';
import { tokenize } from '../../src/services/product-matching.js';

let pool;
let db;
let service;
let repo;

before(async () => {
  pool = createMysqlPool(getConfig().mysql);
  db = await pool.getConnection();
  await db.beginTransaction();
  repo = createProductsRepository(db);
  service = createOrderService({ productsRepo: repo });
});

after(async () => {
  await db?.rollback();
  db?.release();
  await pool?.end();
});

const nombreDe = async (consulta) => (await service.resolveProduct(consulta)).producto?.nombre;

describe('reconocimiento de productos', () => {
  test('cada nombre oficial se encuentra a sí mismo, también solo por palabras', async () => {
    const [catalogo] = await db.query('SELECT nombre FROM products WHERE activo = 1');
    assert.equal(catalogo.length, 10);
    for (const { nombre } of catalogo) {
      assert.equal(await nombreDe(nombre), nombre, `exacto: ${nombre}`);
      const porPalabras = await repo.findByAllTokens(tokenize(nombre).required);
      assert.deepEqual(porPalabras.map((p) => p.nombre), [nombre], `por palabras: ${nombre}`);
    }
  });

  test('entiende sinónimos, plurales y unidades como las dice un cliente', async () => {
    const casos = {
      wincha: 'Cinta Métrica de 5 metros',
      '2 bolsas de cemento': 'Cemento Portland Tipo I (Bolsa 42.5 kg)',
      'llave para tubos': 'Llave Stillson 14” (ajustable)',
      'focos led': 'Foco LED 12W rosca E27 (luz fría)',
      'pintura látex': 'Pintura Látex Blanca 1 galón',
      'varillas de fierro': 'Fierro Corrugado 1/2" x 9 m',
      'bolsa de clavos': 'Clavo de acero 2” (caja x 1 kg)',
    };
    for (const [consulta, esperado] of Object.entries(casos)) {
      assert.equal(await nombreDe(consulta), esperado, consulta);
    }
  });

  test('lo que no está en el catálogo no se encuentra (requisito 4 del examen)', async () => {
    for (const consulta of ['destornillador', 'tubos de PVC', 'pintura roja', 'una bolsa', '100%']) {
      assert.equal((await service.resolveProduct(consulta)).estado, 'no_encontrado', consulta);
    }
  });

  test('ofrece alternativas solo por nombre', async () => {
    const r = await service.resolveProduct('taladro bosch');
    assert.deepEqual(r.alternativas.map((p) => p.nombre), ['Taladro Percutor 1/2” 710W (marca Truper)']);
    assert.deepEqual((await service.resolveProduct('tubos de PVC')).alternativas, []);
  });

  test('una palabra que coincide con varios productos es ambigua', async () => {
    const r = await service.resolveProduct('acero');
    assert.equal(r.estado, 'ambiguo');
    assert.equal(r.candidatos.length, 2);
  });
});

describe('consultarProductos', () => {
  test('disponible: precio y subtotal, sin revelar el stock', async () => {
    const [r] = await service.consultarProductos([{ nombre: 'cemento', cantidad: 3 }]);
    assert.equal(r.estado, 'disponible');
    assert.equal(r.precio, 'S/ 28.50');
    assert.equal(r.subtotal, 'S/ 85.50');
    assert.equal('cantidad_disponible' in r, false);
    assert.equal('stock' in r, false);
  });

  test('stock insuficiente: informa cuánto queda', async () => {
    const [r] = await service.consultarProductos([{ nombre: 'llave stillson', cantidad: 2 }]);
    assert.equal(r.estado, 'stock_insuficiente');
    assert.equal(r.cantidad_disponible, 1);
  });

  test('agotado cuando el stock es 0', async () => {
    await db.query("UPDATE products SET stock = 0 WHERE sku = 'FOC-LED-12W-E27'");
    const [r] = await service.consultarProductos([{ nombre: 'foco', cantidad: 1 }]);
    assert.equal(r.estado, 'agotado');
  });

  test('varios productos a la vez, en el mismo orden pedido', async () => {
    const r = await service.consultarProductos([
      { nombre: 'wincha', cantidad: null },
      { nombre: 'destornillador', cantidad: 1 },
      { nombre: 'acero', cantidad: 1 },
    ]);
    assert.deepEqual(r.map((x) => x.estado), ['disponible', 'no_encontrado', 'ambiguo']);
    assert.equal('subtotal' in r[0], false, 'sin cantidad no hay subtotal');
  });

  test('resumen preliminar (antes de los datos): total calculado por el código', async () => {
    const r = await service.consultarProductosConResumen([
      { nombre: 'cemento', cantidad: 3 },
      { nombre: 'wincha', cantidad: 1 },
      { nombre: 'destornillador', cantidad: 1 }, // no está: queda fuera del resumen
    ]);
    assert.deepEqual(r.productos.map((x) => x.estado), ['disponible', 'disponible', 'no_encontrado']);
    assert.equal(
      r.resumen_preliminar,
      'Resumen de tu pedido:\n• 3 bolsas de Cemento Portland Tipo I (Bolsa 42.5 kg): S/ 28.50 c/u = S/ 85.50\n' +
        '• 1 unidad de Cinta Métrica de 5 metros: S/ 17.00 c/u = S/ 17.00\nTotal: S/ 102.50',
    );
  });

  test('sin resumen preliminar mientras haya una decisión pendiente', async () => {
    for (const pendiente of [
      { nombre: 'wincha', cantidad: null }, // falta la cantidad
      { nombre: 'llave stillson', cantidad: 2 }, // solo hay 1
      { nombre: 'acero', cantidad: 1 }, // ambiguo
    ]) {
      const r = await service.consultarProductosConResumen([{ nombre: 'cemento', cantidad: 1 }, pendiente]);
      assert.equal(r.resumen_preliminar, null, pendiente.nombre);
    }
    const nada = await service.consultarProductosConResumen([{ nombre: 'destornillador', cantidad: 1 }]);
    assert.equal(nada.resumen_preliminar, null, 'sin productos disponibles no hay resumen');
  });
});
