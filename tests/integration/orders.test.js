/**
 * Pedidos de punta a punta contra el MySQL REAL (npm run test:db).
 *
 * registrarPedido hace COMMIT de verdad, así que estos tests NO usan ROLLBACK:
 *  - antes de empezar guardan una foto del stock y los precios del catálogo;
 *  - cada test empieza con el catálogo restaurado (son independientes);
 *  - usan usuarios de prueba (psid "test:orders:...") y al final los borran junto
 *    con sus pedidos, y restauran la foto. La base queda como estaba.
 */
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getConfig } from '../../src/config/env.js';
import { createMysqlPool } from '../../src/adapters/mysql/pool.js';
import { createProductsRepository } from '../../src/adapters/mysql/products.repository.js';
import { createUsersRepository } from '../../src/adapters/mysql/users.repository.js';
import { createTransactionRunner, withTransaction } from '../../src/adapters/mysql/transaction.js';
import { createOrdersRepository } from '../../src/adapters/mysql/orders.repository.js';
import { createOrderService } from '../../src/services/order.service.js';

let pool;
let users;
let service;
let ahora;
let foto;
const usuariosDePrueba = [];

const CLIENTE = { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123, Surco' };

async function restaurarCatalogo() {
  for (const { id, stock, precio, activo } of foto) {
    await pool.query('UPDATE products SET stock = ?, precio = ?, activo = ? WHERE id = ?', [stock, precio, activo, id]);
  }
}

before(async () => {
  pool = createMysqlPool(getConfig().mysql);
  [foto] = await pool.query('SELECT id, stock, precio, activo FROM products');
  users = createUsersRepository(pool);
  service = createOrderService({
    productsRepo: createProductsRepository(pool),
    usersRepo: users,
    runInTransaction: createTransactionRunner(pool),
    clock: () => ahora,
    draftTtlMinutes: 30,
  });
});

beforeEach(async () => {
  ahora = new Date();
  await restaurarCatalogo();
});

after(async () => {
  if (usuariosDePrueba.length) {
    await pool.query('DELETE FROM orders WHERE user_id IN (?)', [usuariosDePrueba]); // order_items en cascada
    await pool.query('DELETE FROM users WHERE id IN (?)', [usuariosDePrueba]);
  }
  await restaurarCatalogo();
  await pool.end();
});

async function nuevoUsuario() {
  const { user } = await users.findOrCreateByPsid(`test:orders:${randomUUID()}`, 'api');
  usuariosDePrueba.push(user.id);
  return user.id;
}

/** Prepara el pedido y simula que el bot mostró el resumen en el mensaje msgId. */
async function prepararYMostrar(userId, productos, msgId = 1000) {
  const r = await service.prepararPedido({ userId, cliente: CLIENTE, productos });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await service.marcarResumenMostrado(userId, r.draft_id, msgId), true);
  return r;
}

const stock = async (sku) => (await pool.query('SELECT stock FROM products WHERE sku = ?', [sku]))[0][0].stock;
const pedidosDe = async (ids) => (await pool.query('SELECT * FROM orders WHERE user_id IN (?)', [ids]))[0];
const borradorDe = async (userId) => (await users.findById(userId)).pedido_en_curso;

const PRODUCTOS = [
  { nombre: 'cemento', cantidad: 2 },
  { nombre: 'wincha', cantidad: 1 },
  { nombre: 'Cemento Portland Tipo I (Bolsa 42.5 kg)', cantidad: 1 },
];

describe('prepararPedido', () => {
  test('guarda el borrador con precios de MySQL, agrupa productos y no toca el stock', async () => {
    const userId = await nuevoUsuario();
    const r = await service.prepararPedido({ userId, cliente: { ...CLIENTE, celular: '+51 987-654-321' }, productos: PRODUCTOS });

    assert.equal(r.ok, true);
    assert.equal(r.total, 'S/ 102.50'); // 3 x 28.50 + 17.00
    assert.match(r.resumen_texto, /• 3 bolsas de Cemento Portland/);
    assert.match(r.resumen_texto, /Total: S\/ 102\.50/);

    const borrador = await borradorDe(userId);
    assert.equal(borrador.items.length, 2);
    assert.equal(borrador.resumen_msg_id, null);
    assert.equal(borrador.cliente.celular, '987654321', 'celular normalizado en el borrador');
    const usuario = await users.findById(userId);
    assert.equal(usuario.celular, null, 'el perfil NO cambia hasta que el cliente confirme');
    assert.equal(await stock('CEM-PORT-I-42'), 10);
  });

  test('entradas nulas o absurdas no lanzan: devuelven problemas', async () => {
    const userId = await nuevoUsuario();
    const r1 = await service.prepararPedido({ userId, cliente: null, productos: [null] });
    assert.equal(r1.ok, false);
    assert.ok(r1.errores.some((e) => e.problema === 'falta el nombre del producto'));
    const r2 = await service.prepararPedido({
      userId,
      cliente: CLIENTE,
      productos: [{ nombre: 'cemento', cantidad: 10_000 }, { nombre: 'cemento portland', cantidad: 10_000 }],
    });
    assert.ok(r2.errores.some((e) => /máximo 10000/.test(e.problema)), 'la suma de líneas también respeta el tope');
  });

  test('marcarResumenMostrado no marca un borrador que ya fue reemplazado', async () => {
    const userId = await nuevoUsuario();
    const viejo = await service.prepararPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS });
    await service.prepararPedido({ userId, cliente: CLIENTE, productos: [{ nombre: 'wincha', cantidad: 2 }] });
    assert.equal(await service.marcarResumenMostrado(userId, viejo.draft_id, 1000), false);
    assert.equal((await borradorDe(userId)).resumen_msg_id, null);
  });

  test('con problemas: los devuelve todos, por campo, y no guarda borrador', async () => {
    const userId = await nuevoUsuario();
    const r = await service.prepararPedido({
      userId,
      cliente: { nombre: 'Ana', celular: '123', direccion: 'Av. Lima 123' },
      productos: [
        { nombre: 'destornillador', cantidad: 1 },
        { nombre: 'acero', cantidad: 1 },
        { nombre: 'llave stillson', cantidad: 2 },
      ],
    });
    assert.equal(r.ok, false);
    const problemas = r.errores.map((e) => `${e.campo}:${e.problema.split(' ')[0]}`);
    assert.deepEqual(problemas.sort(), [
      'cantidad:stock_insuficiente',
      'celular:debe',
      'nombre:se',
      'producto:ambiguo',
      'producto:no_encontrado',
    ]);
    assert.equal(r.errores.find((e) => e.problema === 'stock_insuficiente').cantidad_disponible, 1);
    assert.equal(await borradorDe(userId), null);
  });
});

describe('registrarPedido: la confirmación la garantiza el código', () => {
  test('sin borrador -> NO_HAY_PEDIDO_PENDIENTE', async () => {
    const userId = await nuevoUsuario();
    const r = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1 });
    assert.equal(r.motivo, 'NO_HAY_PEDIDO_PENDIENTE');
  });

  test('en el mismo turno en que se preparó (el cliente no vio el resumen) -> CONFIRMACION_PENDIENTE', async () => {
    const userId = await nuevoUsuario();
    await service.prepararPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS });
    const r = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 999 });
    assert.equal(r.motivo, 'CONFIRMACION_PENDIENTE');
  });

  test('si hubo otra pregunta después del resumen ("sí" a otra cosa) -> CONFIRMACION_PENDIENTE', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    const r = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1001 });
    assert.equal(r.motivo, 'CONFIRMACION_PENDIENTE');
    assert.equal(await stock('CEM-PORT-I-42'), 10);
  });

  test('el id del mensaje puede llegar como texto; null se rechaza', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    const sinId = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: null });
    assert.equal(sinId.motivo, 'CONFIRMACION_PENDIENTE');
    const comoTexto = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: '1000' });
    assert.equal(comoTexto.ok, true, JSON.stringify(comoTexto));
  });

  test('si el modelo manda otras cantidades u otros datos -> NO_COINCIDE_CON_RESUMEN, dice qué difiere y el borrador sigue', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    const otraCantidad = [{ nombre: 'cemento', cantidad: 5 }, { nombre: 'wincha', cantidad: 1 }];
    const r1 = await service.registrarPedido({ userId, cliente: CLIENTE, productos: otraCantidad, lastAssistantMessageId: 1000 });
    const r2 = await service.registrarPedido({
      userId,
      cliente: { ...CLIENTE, direccion: 'Jr. Puno 456, Cercado' },
      productos: PRODUCTOS,
      lastAssistantMessageId: 1000,
    });
    assert.equal(r1.motivo, 'NO_COINCIDE_CON_RESUMEN');
    assert.deepEqual(r1.detalle.campos_distintos, ['productos']);
    assert.deepEqual(r2.detalle.campos_distintos, ['direccion'], '"sí, pero a otra dirección" exige un resumen nuevo');
    assert.deepEqual(r2.detalle.resumen.productos, [
      { nombre: 'Cemento Portland Tipo I (Bolsa 42.5 kg)', cantidad: 3 },
      { nombre: 'Cinta Métrica de 5 metros', cantidad: 1 },
    ]);
    assert.notEqual(await borradorDe(userId), null, 'el borrador sigue disponible para reenviarlo exacto');
  });

  test('una dirección escrita con otra puntuación sí coincide', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    const r = await service.registrarPedido({
      userId,
      cliente: { ...CLIENTE, direccion: 'av lima 123 surco' },
      productos: PRODUCTOS,
      lastAssistantMessageId: 1000,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
  });

  test('producto desactivado después del resumen -> PRODUCTO_NO_DISPONIBLE', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    await pool.query("UPDATE products SET activo = 0 WHERE sku = 'CIN-MET-5M'");
    const r = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1000 });
    assert.equal(r.motivo, 'PRODUCTO_NO_DISPONIBLE');
    assert.equal(r.detalle.producto, 'Cinta Métrica de 5 metros');
  });

  test('stock bajó después del resumen -> STOCK_INSUFICIENTE con lo disponible', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    await pool.query("UPDATE products SET stock = 2 WHERE sku = 'CEM-PORT-I-42'");
    const r = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1000 });
    assert.equal(r.motivo, 'STOCK_INSUFICIENTE');
    assert.equal(r.detalle.cantidad_disponible, 2);
    assert.equal(await stock('CEM-PORT-I-42'), 2, 'nada se descontó');
  });

  test('borrador vencido -> BORRADOR_VENCIDO y se borra', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    ahora = new Date(ahora.getTime() + 31 * 60_000);
    const r = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1000 });
    assert.equal(r.motivo, 'BORRADOR_VENCIDO');
    assert.equal(await borradorDe(userId), null);
  });

  test('si el precio cambió desde el resumen -> PRECIO_CAMBIO, sin pedido ni descuento', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    await pool.query("UPDATE products SET precio = 30.00 WHERE sku = 'CEM-PORT-I-42'");
    const r = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1000 });
    assert.equal(r.motivo, 'PRECIO_CAMBIO');
    assert.deepEqual(r.detalle, { producto: 'Cemento Portland Tipo I (Bolsa 42.5 kg)', antes: 'S/ 28.50', ahora: 'S/ 30.00' });
    assert.equal(await stock('CEM-PORT-I-42'), 10);
    assert.equal((await pedidosDe([userId])).length, 0);
    assert.notEqual(await borradorDe(userId), null, 'el ROLLBACK no borra el borrador');
  });

  test('confirmado: descuenta stock, guarda el pedido con el precio del momento y borra el borrador', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    // El modelo puede escribir el nombre distinto: se compara normalizado.
    const r = await service.registrarPedido({
      userId,
      cliente: { nombre: 'ana perez', celular: '987 654 321', direccion: 'AV. LIMA 123, SURCO' },
      productos: [{ nombre: 'wincha', cantidad: 1 }, { nombre: 'cemento', cantidad: 3 }],
      lastAssistantMessageId: 1000,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.total, 'S/ 102.50');

    assert.equal(await stock('CEM-PORT-I-42'), 7);
    assert.equal(await stock('CIN-MET-5M'), 7);
    assert.equal(await borradorDe(userId), null);
    const perfil = await users.findById(userId);
    assert.deepEqual([perfil.nombre, perfil.celular], ['Ana Pérez', '987654321'], 'al confirmar se guardan los datos');

    const [pedido] = await pedidosDe([userId]);
    assert.equal(pedido.total, '102.50');
    assert.equal(pedido.nombre_cliente, 'Ana Pérez', 'se registran los datos del borrador, no los del modelo');
    const [items] = await pool.query('SELECT precio_unitario, cantidad FROM order_items WHERE order_id = ? ORDER BY product_id', [pedido.id]);
    assert.deepEqual(items.map((i) => [i.precio_unitario, i.cantidad]), [['28.50', 3], ['17.00', 1]]);

    // Un segundo "sí" no crea otro pedido.
    const otra = await service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1000 });
    assert.equal(otra.motivo, 'NO_HAY_PEDIDO_PENDIENTE');
  });
});

describe('concurrencia', () => {
  test('dos clientes compran a la vez la ÚLTIMA llave Stillson: exactamente uno lo logra', async () => {
    const [a, b] = [await nuevoUsuario(), await nuevoUsuario()];
    const llave = [{ nombre: 'llave stillson', cantidad: 1 }];
    await prepararYMostrar(a, llave, 1000);
    await prepararYMostrar(b, llave, 2000);

    const resultados = await Promise.all([
      service.registrarPedido({ userId: a, cliente: CLIENTE, productos: llave, lastAssistantMessageId: 1000 }),
      service.registrarPedido({ userId: b, cliente: CLIENTE, productos: llave, lastAssistantMessageId: 2000 }),
    ]);
    assert.deepEqual(resultados.map((r) => r.ok).sort(), [false, true]);
    assert.equal(resultados.find((r) => !r.ok).motivo, 'STOCK_INSUFICIENTE');
    assert.equal(await stock('LLA-STI-14'), 0);
    assert.equal((await pedidosDe([a, b])).length, 1);
  });

  test('el mismo cliente envía dos "sí" simultáneos: un solo pedido', async () => {
    const userId = await nuevoUsuario();
    await prepararYMostrar(userId, PRODUCTOS, 1000);
    const confirmar = () =>
      service.registrarPedido({ userId, cliente: CLIENTE, productos: PRODUCTOS, lastAssistantMessageId: 1000 });
    const resultados = await Promise.all([confirmar(), confirmar()]);
    assert.deepEqual(resultados.map((r) => r.ok).sort(), [false, true]);
    assert.equal(resultados.find((r) => !r.ok).motivo, 'NO_HAY_PEDIDO_PENDIENTE');
    assert.equal((await pedidosDe([userId])).length, 1);
    assert.equal(await stock('CEM-PORT-I-42'), 7);
  });

  test('dos clientes con los mismos productos en orden inverso, solapados: ambos registran, sin deadlock', async () => {
    // Para que el test PUEDA detectar un deadlock: sin reintentos (un reintento lo
    // ocultaría) y con una pausa tras bloquear los productos, que obliga a las dos
    // transacciones a solaparse de verdad.
    const sinReintentos = (work) =>
      withTransaction(
        pool,
        (conn) => {
          const products = createProductsRepository(conn);
          const lockForUpdate = products.lockForUpdate;
          products.lockForUpdate = async (ids) => {
            const filas = await lockForUpdate(ids);
            await new Promise((resolve) => setTimeout(resolve, 150));
            return filas;
          };
          return work({ users: createUsersRepository(conn), products, orders: createOrdersRepository(conn) });
        },
        { retries: 0 },
      );
    const strict = createOrderService({
      productsRepo: createProductsRepository(pool),
      usersRepo: users,
      runInTransaction: sinReintentos,
      clock: () => ahora,
    });

    const [a, b] = [await nuevoUsuario(), await nuevoUsuario()];
    const ida = [{ nombre: 'cemento', cantidad: 1 }, { nombre: 'wincha', cantidad: 1 }];
    const vuelta = [...ida].reverse();
    await prepararYMostrar(a, ida, 1000);
    await prepararYMostrar(b, vuelta, 2000);
    const resultados = await Promise.all([
      strict.registrarPedido({ userId: a, cliente: CLIENTE, productos: ida, lastAssistantMessageId: 1000 }),
      strict.registrarPedido({ userId: b, cliente: CLIENTE, productos: vuelta, lastAssistantMessageId: 2000 }),
    ]);
    assert.deepEqual(resultados.map((r) => r.ok), [true, true], JSON.stringify(resultados));
    assert.equal(await stock('CEM-PORT-I-42'), 8);
    assert.equal(await stock('CIN-MET-5M'), 6);
  });
});
