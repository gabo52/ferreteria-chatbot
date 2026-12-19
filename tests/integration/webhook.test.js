/**
 * Messenger de punta a punta SIN Meta: POST /webhook firmado -> app real -> servicio de
 * Messenger -> chat -> MySQL REAL, con un modelo guionado y una Send API falsa.
 * Comprueba que todas las piezas encajan antes de conectar la página real.
 *
 * Hace COMMIT: usa PSID numéricos aleatorios de prueba y al final los borra.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import request from 'supertest';
import { getConfig } from '../../src/config/env.js';
import { createLogger } from '../../src/utils/logger.js';
import { createMysqlPool } from '../../src/adapters/mysql/pool.js';
import { createUsersRepository } from '../../src/adapters/mysql/users.repository.js';
import { createMessagesRepository } from '../../src/adapters/mysql/messages.repository.js';
import { createOrdersRepository } from '../../src/adapters/mysql/orders.repository.js';
import { createProductsRepository } from '../../src/adapters/mysql/products.repository.js';
import { createPendingQuestionsRepository } from '../../src/adapters/mysql/pending-questions.repository.js';
import { createTransactionRunner } from '../../src/adapters/mysql/transaction.js';
import { createOrderService } from '../../src/services/order.service.js';
import { createChatService } from '../../src/services/chat.service.js';
import { createMessengerService, ATTACHMENT_REPLY } from '../../src/services/messenger.service.js';
import { createMetaAdapter } from '../../src/adapters/meta.adapter.js';
import { GREETING_MESSAGE } from '../../src/services/greeting.js';
import { createToolExecutor } from '../../src/tools/handlers.js';
import { TOOL_DEFINITIONS } from '../../src/tools/definitions.js';
import { createApp } from '../../src/app.js';

const APP_SECRET = 'secreto-de-prueba';
let pool;
let app;
let messenger;
const enviados = []; // lo que la app "envió" a la Send API
const guion = [];
const psids = [];

before(() => {
  pool = createMysqlPool(getConfig().mysql);
  const logger = createLogger({ level: 'silent' });
  const repos = {
    users: createUsersRepository(pool),
    messages: createMessagesRepository(pool),
    orders: createOrdersRepository(pool),
    products: createProductsRepository(pool),
    pendingQuestions: createPendingQuestionsRepository(pool),
  };
  const orderService = createOrderService({
    productsRepo: repos.products,
    usersRepo: repos.users,
    runInTransaction: createTransactionRunner(pool),
    draftTtlMinutes: 30,
  });
  const executor = createToolExecutor({ knowledge: { search: async () => ({ resultados: [] }) }, orders: orderService });
  const chat = createChatService({
    repos,
    orderService,
    llm: { chat: async () => ({ message: guion.shift() ?? { content: 'ok' }, usage: {} }) },
    tools: TOOL_DEFINITIONS,
    executeTool: executor.execute,
    chatConfig: { contextMessages: 12, maxToolCalls: 5 },
    logger,
  });
  // Send API falsa: la URL y el cuerpo son los reales; solo se intercepta fetch.
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.message) enviados.push({ psid: body.recipient.id, text: body.message.text });
    return { ok: true, status: 200, body: null };
  };
  messenger = createMessengerService({
    chat,
    meta: createMetaAdapter({ pageAccessToken: 'x', graphVersion: 'v27.0' }, { fetch }),
    logger,
  });
  app = createApp({
    logger,
    config: { apiKey: 'k'.repeat(40), openai: { model: 'm' }, meta: { enabled: true, verifyToken: 'v'.repeat(20), appSecret: APP_SECRET } },
    pool,
    vectorStore: { ping: async () => ({ exists: true }) },
    chat,
    repos,
    messenger,
  });
});

after(async () => {
  const [rows] = psids.length ? await pool.query('SELECT id FROM users WHERE psid IN (?)', [psids]) : [[]];
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    for (const t of ['messages', 'pending_questions', 'orders']) await pool.query(`DELETE FROM ${t} WHERE user_id IN (?)`, [ids]);
    await pool.query('DELETE FROM users WHERE id IN (?)', [ids]);
  }
  await pool.end();
});

/** Envía un lote firmado como lo haría Meta y espera a que se procese. */
async function webhook(psid, message) {
  const raw = JSON.stringify({
    object: 'page',
    entry: [{ id: 'PAGE', time: Date.now(), messaging: [{ sender: { id: psid }, recipient: { id: 'PAGE' }, timestamp: Date.now(), message }] }],
  });
  const firma = `sha256=${createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`;
  const res = await request(app).post('/webhook').set('content-type', 'application/json').set('x-hub-signature-256', firma).send(raw);
  assert.equal(res.status, 200);
  await messenger.idle();
}

test('conversación por Messenger: saludo, respuesta, sticker, duplicado y mid sensible a mayúsculas', async () => {
  const psid = `9${randomInt(1e13, 2e14)}`; // numérico, como un PSID real
  psids.push(psid);
  const mid = `m_${randomUUID()}`;

  guion.push({ content: 'Atendemos de lunes a sábado, de 8 a 6.' });
  await webhook(psid, { mid, text: 'Hola, ¿a qué hora atienden?' });
  await webhook(psid, { mid, text: 'Hola, ¿a qué hora atienden?' }); // Meta reintenta el mismo mid
  await webhook(psid, { mid: `m_${randomUUID()}`, attachments: [{ type: 'image', payload: { url: 'https://x' } }] });
  guion.push({ content: 'Claro.' });
  await webhook(psid, { mid: mid.toUpperCase(), text: 'otra consulta' }); // otro mid (solo cambia mayúsculas)

  const mios = enviados.filter((e) => e.psid === psid).map((e) => e.text);
  assert.deepEqual(mios, [GREETING_MESSAGE, 'Atendemos de lunes a sábado, de 8 a 6.', ATTACHMENT_REPLY, 'Claro.']);

  const [historial] = await pool.query(
    'SELECT m.rol, m.enviado FROM messages m JOIN users u ON u.id = m.user_id WHERE u.psid = ? ORDER BY m.id',
    [psid],
  );
  assert.deepEqual(
    historial.map((m) => `${m.rol}:${m.enviado ?? '-'}`),
    ['user:-', 'assistant:1', 'assistant:1', 'user:-', 'assistant:1', 'user:-', 'assistant:1'],
  );
  const [[usuario]] = await pool.query('SELECT canal FROM users WHERE psid = ?', [psid]);
  assert.equal(usuario.canal, 'messenger');
});
