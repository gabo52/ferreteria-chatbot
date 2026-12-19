/**
 * Messenger con fakes: firma de Meta, verificación del webhook, respuesta 200 inmediata,
 * extracción de eventos y cliente de la Send API (división, reintentos, errores).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/utils/logger.js';
import { ATTACHMENT_REPLY, APOLOGY_REPLY, LIKE_REPLY, createMessengerService, extractEvents } from '../../src/services/messenger.service.js';
import { MAX_MESSAGE_CHARS, classifyMetaError, createMetaAdapter, splitMessage } from '../../src/adapters/meta.adapter.js';

const APP_SECRET = 'secreto-de-la-app';
const VERIFY_TOKEN = 'token-de-verificacion-123';
const firmar = (raw, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

const evento = (psid, message) => ({ object: 'page', entry: [{ id: 'PAGE', time: 1, messaging: [{ sender: { id: psid }, recipient: { id: 'PAGE' }, message }] }] });

function crearApp({ messenger, metaEnabled = true } = {}) {
  const procesados = [];
  const fakeMessenger = messenger ?? { accepting: true, process: (body) => procesados.push(body) };
  const app = createApp({
    logger: createLogger({ level: 'silent' }),
    config: {
      apiKey: 'k'.repeat(40),
      openai: { model: 'm' },
      meta: { enabled: metaEnabled, verifyToken: VERIFY_TOKEN, appSecret: APP_SECRET },
    },
    pool: { query: async () => [[]] },
    vectorStore: { ping: async () => ({ exists: true }) },
    chat: {},
    repos: {},
    messenger: metaEnabled ? fakeMessenger : null,
  });
  return { app, procesados };
}

const postFirmado = (app, body, firma) => {
  const raw = JSON.stringify(body);
  return request(app).post('/webhook').set('content-type', 'application/json').set('x-hub-signature-256', firma ?? firmar(raw)).send(raw);
};

describe('GET /webhook (verificación de Meta)', () => {
  test('token correcto -> 200 con el challenge en texto plano', async () => {
    const { app } = crearApp();
    const res = await request(app).get('/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '1158201444' });
    assert.equal(res.status, 200);
    assert.equal(res.text, '1158201444');
    assert.match(res.headers['content-type'], /text\/plain/);
  });

  test('token incorrecto, modo distinto o challenge peligroso -> 403', async () => {
    const { app } = crearApp();
    for (const q of [
      { 'hub.mode': 'subscribe', 'hub.verify_token': 'otro', 'hub.challenge': '1' },
      { 'hub.mode': 'unsubscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '1' },
      { 'hub.mode': 'subscribe', 'hub.challenge': '1' },
      { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '<script>alert(1)</script>' },
    ]) {
      const res = await request(app).get('/webhook').query(q);
      assert.equal(res.status, 403, JSON.stringify(q));
    }
  });

  test('Messenger sin configurar -> 503 claro en GET y POST', async () => {
    const { app } = crearApp({ metaEnabled: false });
    assert.equal((await request(app).get('/webhook')).status, 503);
    assert.equal((await request(app).post('/webhook').send({})).status, 503);
  });
});

describe('POST /webhook (firma X-Hub-Signature-256)', () => {
  const body = evento('1234567890', { mid: 'm.1', text: 'hola' });

  test('firma válida -> 200 EVENT_RECEIVED y el lote pasa a procesarse', async () => {
    const { app, procesados } = crearApp();
    const res = await postFirmado(app, body);
    assert.equal(res.status, 200);
    assert.equal(res.text, 'EVENT_RECEIVED');
    assert.deepEqual(procesados, [body]);
  });

  test('firma ausente, mal formada, de otro secreto o de otro cuerpo -> 403 (nunca 500)', async () => {
    const { app, procesados } = crearApp();
    const raw = JSON.stringify(body);
    const firmas = [
      '',
      'sha256=abc',
      `sha1=${'a'.repeat(40)}`,
      `sha256=${'z'.repeat(64)}`,
      firmar(raw, 'otro-secreto'),
      firmar(JSON.stringify({ ...body, object: 'otra' })),
      `${firmar(raw)}00`, // largo distinto: timingSafeEqual lanzaría si no se validara el formato
    ];
    for (const firma of firmas) {
      const res = await request(app).post('/webhook').set('content-type', 'application/json').set('x-hub-signature-256', firma).send(raw);
      assert.equal(res.status, 403, firma);
    }
    assert.equal(procesados.length, 0);
  });

  test('la firma se calcula sobre los BYTES CRUDOS (espacios y escapes incluidos)', async () => {
    const { app, procesados } = crearApp();
    const raw = '{ "object":"page",  "entry":[{"messaging":[{"sender":{"id":"1"},"message":{"mid":"m.2","text":"\\u00bfhola?"}}]}] }';
    const res = await request(app).post('/webhook').set('content-type', 'application/json').set('x-hub-signature-256', firmar(raw)).send(raw);
    assert.equal(res.status, 200);
    assert.equal(procesados[0].entry[0].messaging[0].message.text, '¿hola?');
  });

  test('evento firmado que no es de una página -> 200 y se ignora (Meta desactiva webhooks con errores)', async () => {
    const { app, procesados } = crearApp();
    const res = await postFirmado(app, { object: 'instagram', entry: [] });
    assert.equal(res.status, 200);
    assert.equal(procesados.length, 0);
  });

  test('durante el apagado -> 503 para que Meta reintente después', async () => {
    const { app, procesados } = crearApp({ messenger: { accepting: false, process: () => assert.fail('no debe procesar') } });
    const res = await postFirmado(app, body);
    assert.equal(res.status, 503);
    assert.equal(procesados.length, 0);
  });

  test('si process lanzara de forma síncrona, la respuesta 200 ya salió y nada se rompe', async () => {
    const { app } = crearApp({ messenger: { accepting: true, process: () => { throw new Error('boom'); } } });
    assert.equal((await postFirmado(app, body)).status, 200);
  });

  test('charset o content-encoding no soportados (sin firma) -> 4xx, nunca 500', async () => {
    const { app } = crearApp();
    const latin1 = await request(app).post('/webhook').set('content-type', 'application/json; charset=latin1').send('{}');
    assert.ok(latin1.status >= 400 && latin1.status < 500, String(latin1.status));
    const enc = await request(app).post('/webhook').set('content-type', 'application/json').set('content-encoding', 'xyz').send('{}');
    assert.ok(enc.status >= 400 && enc.status < 500, String(enc.status));
  });

  test('el token de verificación NO queda en el log', async () => {
    const lineas = [];
    const logger = createLogger({ level: 'info', destination: { write: (x) => lineas.push(x) } });
    const app = createApp({
      logger,
      config: { apiKey: 'k'.repeat(40), openai: { model: 'm' }, meta: { enabled: true, verifyToken: VERIFY_TOKEN, appSecret: APP_SECRET } },
      pool: {}, vectorStore: {}, chat: {}, repos: {},
      messenger: { accepting: true, process: () => {} },
    });
    await request(app).get('/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '123' });
    // Meta repite los parámetros con guion bajo (visto en el inspector de ngrok)
    await request(app).get('/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '123', hub_verify_token: VERIFY_TOKEN });
    await request(app).get('/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'intento-equivocado', 'hub.challenge': '123' });
    const log = lineas.join('');
    assert.ok(log.includes('[REDACTADO]'));
    assert.equal(log.includes(VERIFY_TOKEN), false);
    assert.equal(log.includes('intento-equivocado'), false);
  });

  test('responde 200 ANTES de que termine el procesamiento (el modelo puede tardar)', async () => {
    let terminar;
    const lento = { accepting: true, process: () => new Promise((resolve) => { terminar = resolve; }) };
    const { app } = crearApp({ messenger: lento });
    const res = await postFirmado(app, body);
    assert.equal(res.status, 200); // llegó aunque el procesamiento sigue pendiente
    terminar();
  });
});

describe('extractEvents', () => {
  test('texto, postback y adjuntos; ignora echo, delivery, read y PSID inválidos', () => {
    const body = {
      object: 'page',
      entry: [
        {
          messaging: [
            { sender: { id: '111' }, message: { mid: 'm.1', text: '  hola  ' } },
            { sender: { id: '111' }, message: { mid: 'm.2', attachments: [{ type: 'image' }] } },
            { sender: { id: '111' }, postback: { mid: 'm.3', title: 'Ver horario', payload: 'HORARIO' } },
            { sender: { id: 'PAGE' }, message: { mid: 'm.4', text: 'eco', is_echo: true } },
            { sender: { id: '111' }, delivery: { mids: ['m.1'] } },
            { sender: { id: '111' }, read: { watermark: 1 } },
            { sender: { id: '../../etc' }, message: { mid: 'm.5', text: 'x' } },
            { message: { mid: 'm.6', text: 'sin remitente' } },
          ],
        },
        { messaging: [{ sender: { id: '222' }, message: { mid: 'm.7', text: 'segunda entrada' } }] },
        { changes: [] },
      ],
    };
    assert.deepEqual(extractEvents(body), [
      { psid: '111', kind: 'text', text: 'hola', mid: 'm.1' },
      { psid: '111', kind: 'attachment', mid: 'm.2' },
      { psid: '111', kind: 'text', text: 'Ver horario', mid: 'm.3' },
      { psid: '222', kind: 'text', text: 'segunda entrada', mid: 'm.7' },
    ]);
  });

  test('cuerpos raros no rompen nada (ni un title que no es texto)', () => {
    for (const body of [
      null, {}, { entry: 'x' }, { entry: [null] }, { entry: [{ messaging: [null, 5] }] },
      { entry: [{ messaging: [{ sender: { id: '1' }, postback: { title: { toString: 1 }, payload: ['x'] } }] }] },
      { entry: [{ messaging: [{ sender: { id: '1' }, message: { mid: { a: 1 }, text: 42 } }] }] },
    ]) {
      const eventos = extractEvents(body);
      assert.ok(eventos.every((e) => e.kind !== 'text' || typeof e.text === 'string'), JSON.stringify(body));
      assert.ok(eventos.every((e) => e.mid === null || typeof e.mid === 'string'));
    }
  });

  test('el pulgar "Me gusta" se distingue de otros stickers', () => {
    const body = { entry: [{ messaging: [
      { sender: { id: '1' }, message: { mid: 'm.1', sticker_id: 369239263222822, attachments: [{ type: 'image' }] } },
      { sender: { id: '1' }, message: { mid: 'm.2', sticker_id: 123, attachments: [{ type: 'image' }] } },
    ] }] };
    assert.deepEqual(extractEvents(body).map((e) => e.kind), ['like', 'attachment']);
  });
});

describe('createMessengerService', () => {
  function fakes({ handleIncoming } = {}) {
    const enviados = [];
    const typing = [];
    const llamadas = [];
    const meta = {
      sendText: async (psid, text) => {
        enviados.push({ psid, text });
        return true;
      },
      typingOn: (psid) => typing.push(psid),
    };
    const chat = {
      handleIncoming:
        handleIncoming ??
        (async (args) => {
          llamadas.push(args);
          await args.send(`respuesta a ${args.text}`);
          return {};
        }),
    };
    const service = createMessengerService({ chat, meta, logger: createLogger({ level: 'silent' }) });
    return { service, enviados, typing, llamadas };
  }

  test('texto -> typing_on + turno del chat con el mid; la respuesta sale por la Send API', async () => {
    const { service, enviados, typing, llamadas } = fakes();
    await service.process(evento('111', { mid: 'm.1', text: 'hola' }));
    assert.deepEqual(typing, ['111']);
    assert.equal(llamadas[0].psid, '111');
    assert.equal(llamadas[0].canal, 'messenger');
    assert.equal(llamadas[0].mid, 'm.1');
    assert.deepEqual(enviados, [{ psid: '111', text: 'respuesta a hola' }]);
  });

  test('adjunto o "Me gusta" -> pasan por el chat (cola, historial, mid) con respuesta fija', async () => {
    const { service, llamadas } = fakes();
    await service.process(evento('111', { mid: 'm.1', attachments: [{ type: 'image' }] }));
    await service.process(evento('111', { mid: 'm.2', sticker_id: 369239263222822 }));
    assert.deepEqual(llamadas.map((l) => [l.mid, l.fixedReply]), [['m.1', ATTACHMENT_REPLY], ['m.2', LIKE_REPLY]]);
    assert.match(llamadas[0].text, /adjunto/);
  });

  test('stop(): deja de aceptar lotes y espera los que están en curso', async () => {
    let terminar;
    const service = createMessengerService({
      chat: { handleIncoming: () => new Promise((r) => { terminar = r; }) },
      meta: { sendText: async () => true, typingOn: () => {} },
    });
    service.process(evento('111', { mid: 'm.1', text: 'hola' }));
    const parado = service.stop();
    assert.equal(service.accepting, false);
    await new Promise((r) => setTimeout(r, 5));
    terminar();
    await parado;
  });

  test('si el turno falla, el cliente recibe una disculpa y los demás eventos siguen', async () => {
    const { service, enviados } = fakes({
      handleIncoming: async (args) => {
        if (args.psid === '111') throw new Error('OpenAI caído');
        await args.send('ok');
      },
    });
    const body = {
      object: 'page',
      entry: [{ messaging: [{ sender: { id: '111' }, message: { mid: 'm.1', text: 'a' } }, { sender: { id: '222' }, message: { mid: 'm.2', text: 'b' } }] }],
    };
    await service.process(body);
    assert.deepEqual(enviados.sort((a, b) => a.psid.localeCompare(b.psid)), [
      { psid: '111', text: APOLOGY_REPLY },
      { psid: '222', text: 'ok' },
    ]);
  });

  test('process nunca rechaza, aunque falle hasta la disculpa; idle espera lo pendiente', async () => {
    const service = createMessengerService({
      chat: { handleIncoming: async () => { throw new Error('x'); } },
      meta: { sendText: async () => { throw new Error('Meta caída'); }, typingOn: () => {} },
      logger: createLogger({ level: 'silent' }),
    });
    service.process(evento('111', { mid: 'm.1', text: 'hola' }));
    await service.idle(); // no lanza
  });
});

describe('Send API (meta.adapter)', () => {
  test('splitMessage: corta por párrafos y nunca pasa de 2000 caracteres', () => {
    const p = 'a'.repeat(1500);
    assert.deepEqual(splitMessage(`${p}\n\n${p}`), [p, p]);
    const largo = 'palabra '.repeat(1000);
    const partes = splitMessage(largo);
    assert.ok(partes.every((x) => x.length <= MAX_MESSAGE_CHARS));
    assert.equal(partes.join(' ').replace(/\s+/g, ' '), largo.trim());
    assert.deepEqual(splitMessage('x'.repeat(4500)).map((x) => x.length), [2000, 2000, 500]);
    assert.deepEqual(splitMessage('corto'), ['corto']);
  });

  test('splitMessage: nunca parte un emoji por la mitad', () => {
    const partes = splitMessage(`${'a'.repeat(1999)}😀resto`);
    assert.equal(partes[0], 'a'.repeat(1999));
    assert.ok(partes[1].startsWith('😀'));
    assert.equal(partes.join(''), `${'a'.repeat(1999)}😀resto`);
  });

  test('classifyMetaError: token vencido, ventana de 24 h, temporales y otros', () => {
    assert.equal(classifyMetaError(400, { error: { code: 190 } }), 'fatal');
    assert.equal(classifyMetaError(400, { error: { code: 10, error_subcode: 2018278 } }), 'discard');
    assert.equal(classifyMetaError(400, { error: { code: 10 } }), 'fail', 'el 10 solo es un problema de permisos');
    assert.equal(classifyMetaError(400, { error: { code: 551 } }), 'discard');
    assert.equal(classifyMetaError(400, { error: { code: 613 } }), 'retry');
    assert.equal(classifyMetaError(400, { error: { code: 613, error_subcode: 2018338 } }), 'fail');
    assert.equal(classifyMetaError(500, null), 'retry');
    assert.equal(classifyMetaError(400, { error: { code: 100 } }), 'fail');
  });

  function fakeFetch(respuestas) {
    const peticiones = [];
    return {
      peticiones,
      fetch: async (url, init) => {
        peticiones.push({ url, body: JSON.parse(init.body) });
        const r = respuestas.shift() ?? { status: 200, body: {} };
        if (r instanceof Error) throw r;
        return { ok: r.status < 300, status: r.status, json: async () => r.body };
      },
    };
  }
  const cfg = { pageAccessToken: 'TOKEN-SECRETO', graphVersion: 'v27.0' };

  test('envía texto con messaging_type RESPONSE a la versión configurada', async () => {
    const f = fakeFetch([]);
    const meta = createMetaAdapter(cfg, { fetch: f.fetch });
    assert.equal(await meta.sendText('111', 'hola'), true);
    assert.match(f.peticiones[0].url, /^https:\/\/graph\.facebook\.com\/v27\.0\/me\/messages\?access_token=TOKEN-SECRETO$/);
    assert.deepEqual(f.peticiones[0].body, { recipient: { id: '111' }, messaging_type: 'RESPONSE', message: { text: 'hola' } });
  });

  test('reintenta errores temporales y luego logra enviar', async () => {
    const f = fakeFetch([{ status: 500, body: {} }, { status: 400, body: { error: { code: 613 } } }, { status: 200, body: {} }]);
    const meta = createMetaAdapter(cfg, { fetch: f.fetch, baseDelayMs: 1 });
    assert.equal(await meta.sendText('111', 'hola'), true);
    assert.equal(f.peticiones.length, 3);
  });

  test('token vencido: no reintenta, devuelve false y el log NO contiene el token', async () => {
    const lineas = [];
    const logger = createLogger({ level: 'info', destination: { write: (s) => lineas.push(s) } });
    const f = fakeFetch([{ status: 400, body: { error: { code: 190, message: 'Error validating access token' } } }]);
    const meta = createMetaAdapter(cfg, { fetch: f.fetch, logger, baseDelayMs: 1 });
    assert.equal(await meta.sendText('111', 'hola'), false);
    assert.equal(f.peticiones.length, 1);
    assert.equal(lineas.join('').includes('TOKEN-SECRETO'), false);
  });

  test('timeout: NO reintenta (Meta pudo recibirlo y el cliente lo vería dos veces)', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    const f = fakeFetch([timeout, { status: 200 }]);
    const meta = createMetaAdapter(cfg, { fetch: f.fetch, baseDelayMs: 1 });
    assert.equal(await meta.sendText('111', 'hola'), false);
    assert.equal(f.peticiones.length, 1);
  });

  test('red caída: reintenta y al final devuelve false (sin lanzar)', async () => {
    const f = fakeFetch([new Error('ECONNRESET'), new Error('ECONNRESET'), new Error('ECONNRESET')]);
    const meta = createMetaAdapter(cfg, { fetch: f.fetch, baseDelayMs: 1 });
    assert.equal(await meta.sendText('111', 'hola'), false);
    assert.equal(f.peticiones.length, 3);
  });

  test('mensaje largo: se envía en partes, en orden; si una falla, devuelve false', async () => {
    const f = fakeFetch([{ status: 200 }, { status: 400, body: { error: { code: 100 } } }]);
    const meta = createMetaAdapter(cfg, { fetch: f.fetch, baseDelayMs: 1 });
    assert.equal(await meta.sendText('111', 'x'.repeat(4500)), false);
    assert.equal(f.peticiones.length, 2);
  });

  test('typing_on: un solo intento, sin reintentos', async () => {
    const f = fakeFetch([{ status: 500, body: {} }]);
    const meta = createMetaAdapter(cfg, { fetch: f.fetch, baseDelayMs: 1 });
    meta.typingOn('111');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(f.peticiones.length, 1);
    assert.deepEqual(f.peticiones[0].body, { recipient: { id: '111' }, sender_action: 'typing_on' });
  });
});
