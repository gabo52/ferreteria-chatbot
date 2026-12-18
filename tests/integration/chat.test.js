/**
 * Servicio de chat contra el MySQL REAL (npm run test:db), con un modelo FALSO guionado
 * (sin costo ni azar). Prueba la unión de las piezas: ids reales de mensajes, saludo
 * decidido por la base, duplicados por mid y la regla de confirmación de punta a punta.
 *
 * Hace COMMIT (como orders.test.js): usa usuarios "test:chat:..." y al final borra sus
 * mensajes, preguntas pendientes, pedidos y usuarios, y restaura el catálogo.
 */
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getConfig } from '../../src/config/env.js';
import { createMysqlPool } from '../../src/adapters/mysql/pool.js';
import { createProductsRepository } from '../../src/adapters/mysql/products.repository.js';
import { createUsersRepository } from '../../src/adapters/mysql/users.repository.js';
import { createOrdersRepository } from '../../src/adapters/mysql/orders.repository.js';
import { createMessagesRepository } from '../../src/adapters/mysql/messages.repository.js';
import { createPendingQuestionsRepository } from '../../src/adapters/mysql/pending-questions.repository.js';
import { createTransactionRunner } from '../../src/adapters/mysql/transaction.js';
import { createOrderService } from '../../src/services/order.service.js';
import { createChatService } from '../../src/services/chat.service.js';
import { GREETING_MESSAGE } from '../../src/services/greeting.js';
import { createToolExecutor } from '../../src/tools/handlers.js';
import { TOOL_DEFINITIONS } from '../../src/tools/definitions.js';
import { ValidationError } from '../../src/utils/errors.js';

let pool;
let repos;
let orderService;
let foto;
const psids = [];

async function restaurarCatalogo() {
  for (const { id, stock, precio, activo } of foto) {
    await pool.query('UPDATE products SET stock = ?, precio = ?, activo = ? WHERE id = ?', [stock, precio, activo, id]);
  }
}

before(async () => {
  pool = createMysqlPool(getConfig().mysql);
  [foto] = await pool.query('SELECT id, stock, precio, activo FROM products');
  repos = {
    users: createUsersRepository(pool),
    messages: createMessagesRepository(pool),
    orders: createOrdersRepository(pool),
    products: createProductsRepository(pool),
    pendingQuestions: createPendingQuestionsRepository(pool),
  };
  orderService = createOrderService({
    productsRepo: repos.products,
    usersRepo: repos.users,
    runInTransaction: createTransactionRunner(pool),
    draftTtlMinutes: 30,
  });
});

beforeEach(restaurarCatalogo);

after(async () => {
  const [rows] = psids.length ? await pool.query('SELECT id FROM users WHERE psid IN (?)', [psids]) : [[]];
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    await pool.query('DELETE FROM messages WHERE user_id IN (?)', [ids]);
    await pool.query('DELETE FROM pending_questions WHERE user_id IN (?)', [ids]);
    await pool.query('DELETE FROM orders WHERE user_id IN (?)', [ids]); // order_items en cascada
    await pool.query('DELETE FROM users WHERE id IN (?)', [ids]);
  }
  await restaurarCatalogo();
  await pool.end();
});

const nuevoPsid = () => {
  const psid = `test:chat:${randomUUID()}`;
  psids.push(psid);
  return psid;
};

/** Modelo guionado. */
function fakeLlm(guion) {
  return {
    async chat() {
      return { message: guion.shift() ?? { content: 'ok' }, usage: {} };
    },
  };
}
const texto = (content) => ({ content });
const llama = (name, args) => ({
  content: null,
  tool_calls: [{ id: `call_${randomUUID()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

function crearChat(guion) {
  const executor = createToolExecutor({ knowledge: { search: async () => ({ resultados: [] }) }, orders: orderService });
  return createChatService({
    repos,
    orderService,
    llm: fakeLlm(guion),
    tools: TOOL_DEFINITIONS,
    executeTool: executor.execute,
    chatConfig: { contextMessages: 12, maxToolCalls: 5 },
  });
}

const PEDIDO = {
  cliente: { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123, Surco' },
  productos: [{ nombre: 'foco LED', cantidad: 2 }],
};
const stockFoco = async () => (await pool.query("SELECT stock FROM products WHERE sku = 'FOC-LED-12W-E27'"))[0][0].stock;

describe('repositorios de usuarios y mensajes', () => {
  test('un PSID de más de 80 caracteres se rechaza (INSERT IGNORE lo truncaría en silencio)', async () => {
    await assert.rejects(repos.users.findOrCreateByPsid(`test:chat:${'x'.repeat(80)}`, 'api'), ValidationError);
    await assert.rejects(repos.users.findOrCreateByPsid('api:ana; DROP TABLE users', 'api'), ValidationError);
  });

  test('el mismo mid se guarda una vez; el segundo se informa como duplicado', async () => {
    const { user } = await repos.users.findOrCreateByPsid(nuevoPsid(), 'messenger');
    const mid = `m.${randomUUID()}`;
    const a = await repos.messages.addUserMessage(user.id, 'hola', mid);
    const b = await repos.messages.addUserMessage(user.id, 'hola', mid);
    assert.equal(a.duplicate, false);
    assert.equal(b.duplicate, true);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) n FROM messages WHERE user_id = ?', [user.id]);
    assert.equal(n, 1);
  });

  test('historial: orden cronológico, límite N y sin respuestas no entregadas', async () => {
    const { user } = await repos.users.findOrCreateByPsid(nuevoPsid(), 'messenger');
    const u1 = await repos.messages.addUserMessage(user.id, 'u1');
    const b1 = await repos.messages.addAssistantMessage(user.id, 'b1');
    await repos.messages.markSent(b1, true);
    const b2 = await repos.messages.addAssistantMessage(user.id, 'b2 (no llegó)');
    await repos.messages.markSent(b2, false);
    const u2 = await repos.messages.addUserMessage(user.id, 'u2');
    const actual = await repos.messages.addUserMessage(user.id, 'actual');

    assert.deepEqual(
      (await repos.messages.recentForContext(user.id, actual.id, 12)).map((m) => m.content),
      ['u1', 'b1', 'u2'],
    );
    assert.deepEqual((await repos.messages.recentForContext(user.id, actual.id, 2)).map((m) => m.content), ['b1', 'u2']);
    assert.equal(await repos.messages.lastDeliveredAssistantId(user.id, actual.id), b1);
    assert.equal(await repos.messages.lastDeliveredAssistantId(user.id, u1.id), null);
    assert.ok(u2.id > b2);
  });
});

describe('chat de punta a punta (MySQL real, modelo guionado)', () => {
  test('saludo decidido por la base: solo la primera vez', async () => {
    const psid = nuevoPsid();
    const chat = crearChat([texto('¡Hola de nuevo!')]);
    const r1 = await chat.handleIncoming({ psid, canal: 'api', text: 'hola' });
    const r2 = await chat.handleIncoming({ psid, canal: 'api', text: 'hola' });
    assert.deepEqual(r1.replies.map((r) => r.text), [GREETING_MESSAGE]);
    assert.deepEqual(r2.replies.map((r) => r.text), ['¡Hola de nuevo!']);
  });

  test('pedido completo: resumen entregado -> "sí" -> pedido registrado y stock descontado', async () => {
    const psid = nuevoPsid();
    const antes = await stockFoco();
    const chat = crearChat([
      llama('preparar_pedido', PEDIDO),
      texto('Revisa tu pedido:'),
      llama('registrar_pedido', PEDIDO),
      texto('¡Listo! Tu pedido quedó registrado.'),
    ]);

    const t1 = await chat.handleIncoming({ psid, canal: 'api', text: 'Quiero 2 focos LED, Ana Pérez, 987654321, Av. Lima 123, Surco' });
    assert.match(t1.replies.at(-1).text, /Total: S\/ 15\.80/);
    const user = await repos.users.findByPsid(psid);
    assert.equal(user.pedido_en_curso.resumen_msg_id, t1.replies.at(-1).id, 'resumen marcado con el id REAL del mensaje');

    const t2 = await chat.handleIncoming({ psid, canal: 'api', text: 'sí, confirmo' });
    assert.deepEqual(t2.tools, ['registrar_pedido']);
    const [pedidos] = await pool.query('SELECT total FROM orders WHERE user_id = ?', [user.id]);
    assert.deepEqual(pedidos.map((p) => p.total), ['15.80']);
    assert.equal(await stockFoco(), antes - 2);
    assert.equal((await repos.users.findById(user.id)).pedido_en_curso, null, 'borrador borrado');

    // Lo que devuelve GET /api/orders: el pedido con sus líneas y el precio del momento
    const [pedido] = (await repos.orders.listWithItems({ limit: 50 })).filter((o) => o.psid === psid);
    assert.equal(pedido.total, '15.80');
    assert.equal(pedido.estado, 'registrado');
    assert.deepEqual(pedido.items, [
      { sku: 'FOC-LED-12W-E27', nombre: pedido.items[0].nombre, cantidad: 2, precio_unitario: '7.90', subtotal: '15.80' },
    ]);
    const [soloRegistrados] = await repos.orders.listWithItems({ limit: 1, estado: 'cancelado' });
    assert.notEqual(soloRegistrados?.psid, psid, 'el filtro por estado funciona');
    assert.deepEqual(await repos.orders.listWithItems({ beforeId: 1 }), [], 'el cursor funciona');

    // tool_trace queda guardado para depurar / auditar
    const [[ultima]] = await pool.query("SELECT tool_trace FROM messages WHERE user_id = ? AND rol = 'assistant' ORDER BY id DESC LIMIT 1", [user.id]);
    assert.equal(ultima.tool_trace[0].name, 'registrar_pedido');
    assert.equal(ultima.tool_trace[0].result.ok, true);
  });

  test('si el resumen NO llegó al cliente, su "sí" no registra nada', async () => {
    const psid = nuevoPsid();
    const antes = await stockFoco();
    const chat = crearChat([
      llama('preparar_pedido', PEDIDO),
      texto('Revisa tu pedido:'),
      llama('registrar_pedido', PEDIDO),
      texto('Antes de registrarlo, confirma tu pedido.'),
    ]);
    await chat.handleIncoming({ psid, canal: 'messenger', text: 'Quiero 2 focos LED', send: async () => false });
    const t2 = await chat.handleIncoming({ psid, canal: 'messenger', text: 'sí' });

    assert.deepEqual(t2.tools, ['registrar_pedido:error']); // el modelo lo intentó...
    const user = await repos.users.findByPsid(psid);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) n FROM orders WHERE user_id = ?', [user.id]);
    assert.equal(n, 0); // ...pero el código lo rechazó
    assert.equal(await stockFoco(), antes);
    const [[ultima]] = await pool.query("SELECT tool_trace FROM messages WHERE user_id = ? AND rol = 'assistant' ORDER BY id DESC LIMIT 1", [user.id]);
    assert.equal(ultima.tool_trace[0].result.motivo, 'CONFIRMACION_PENDIENTE');
  });

  test('el mismo mensaje de Messenger reenviado por Meta no se procesa dos veces', async () => {
    const psid = nuevoPsid();
    const chat = crearChat([texto('De 8 a 6.'), texto('NO debería usarse')]);
    const mid = `m.${randomUUID()}`;
    await chat.handleIncoming({ psid, canal: 'messenger', text: '¿a qué hora abren?', mid });
    const r = await chat.handleIncoming({ psid, canal: 'messenger', text: '¿a qué hora abren?', mid });
    assert.equal(r.duplicate, true);
    const user = await repos.users.findByPsid(psid);
    const [[{ n }]] = await pool.query("SELECT COUNT(*) n FROM messages WHERE user_id = ? AND rol = 'user'", [user.id]);
    assert.equal(n, 1);
  });
});
