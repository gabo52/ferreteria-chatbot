/**
 * Capa HTTP con supertest y dependencias FALSAS (sin red, MySQL ni OpenAI):
 * autenticación, validación, formato de errores, /health, límites y cabeceras.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/utils/logger.js';
import { UpstreamError } from '../../src/utils/errors.js';

const API_KEY = 'k'.repeat(40);

function crearApp(overrides = {}) {
  const llamadas = { chat: [], orders: [], conversations: [] };
  const deps = {
    logger: createLogger({ level: 'silent' }),
    config: {
      apiKey: API_KEY,
      openai: { model: 'gpt-6-luna' },
      meta: { enabled: false },
    },
    pool: { query: async () => [[{ 1: 1 }]] },
    vectorStore: { ping: async () => ({ version: '1.20.3', collection: 'ferreteria_kb', exists: true }) },
    chat: {
      async handleIncoming(args) {
        llamadas.chat.push(args);
        return {
          userId: 7,
          isNew: true,
          duplicate: false,
          replies: [{ id: 1, text: 'Hola, ¿en qué puedo ayudarte hoy?' }, { id: 2, text: 'Atendemos de 8 a 6.' }],
          tools: ['buscar_informacion'],
        };
      },
    },
    repos: {
      orders: {
        async listWithItems(args) {
          llamadas.orders.push(args);
          return [{ id: 9, total: '15.80', items: [] }];
        },
      },
      users: { findByPsid: async (psid) => (psid === 'api:ana' ? { id: 3, psid, canal: 'api', pedido_en_curso: null } : null) },
      messages: {
        async listByUser(userId, opts) {
          llamadas.conversations.push({ userId, ...opts });
          return [{ id: 1, rol: 'user', contenido: 'hola' }];
        },
      },
    },
    ...overrides,
  };
  return { app: createApp(deps), llamadas };
}

const conClave = (req) => req.set('x-api-key', API_KEY);

describe('POST /api/chat', () => {
  test('sin clave o con clave incorrecta -> 401 con el formato de error único', async () => {
    const { app, llamadas } = crearApp();
    for (const clave of [null, 'otra-clave', `${API_KEY}x`]) {
      let req = request(app).post('/api/chat').send({ userId: 'ana', message: 'hola' });
      if (clave) req = req.set('x-api-key', clave);
      const res = await req;
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, 'UNAUTHORIZED');
      assert.ok(res.body.error.requestId);
    }
    assert.equal(llamadas.chat.length, 0, 'el bot nunca se llamó');
  });

  test('con clave y datos válidos -> 200 con las respuestas; el usuario se guarda como api:<id>', async () => {
    const { app, llamadas } = crearApp();
    const res = await conClave(request(app).post('/api/chat')).send({ userId: 'ana', message: '  ¿a qué hora abren?  ' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      userId: 'ana',
      isNew: true,
      replies: ['Hola, ¿en qué puedo ayudarte hoy?', 'Atendemos de 8 a 6.'],
      tools: ['buscar_informacion'],
    });
    assert.deepEqual(llamadas.chat[0], { psid: 'api:ana', canal: 'api', text: '¿a qué hora abren?' });
  });

  test('entradas inválidas -> 400 con los campos que fallaron, sin llamar al bot', async () => {
    const { app, llamadas } = crearApp();
    const casos = [
      [{ message: 'hola' }, 'userId'],
      [{ userId: 'ana' }, 'message'],
      [{ userId: 'ana', message: '   ' }, 'message'],
      [{ userId: 'ana', message: 'x'.repeat(1001) }, 'message'],
      [{ userId: 'ana maría', message: 'hola' }, 'userId'],
      [{ userId: 'api:otro', message: 'hola' }, 'userId'], // no puede hacerse pasar por otro usuario
      [{ userId: 'ana', message: 'hola', precio: 1 }, 'body'], // campos de más
    ];
    for (const [body, campo] of casos) {
      const res = await conClave(request(app).post('/api/chat')).send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      assert.ok(res.body.error.details.campos.some((c) => c.campo === campo), JSON.stringify(res.body));
    }
    assert.equal(llamadas.chat.length, 0);
  });

  test('JSON mal formado -> 400; cuerpo de más de 100 kb -> 413', async () => {
    const { app } = crearApp();
    const roto = await conClave(request(app).post('/api/chat')).set('content-type', 'application/json').send('{"userId": ');
    assert.equal(roto.status, 400);
    assert.equal(roto.body.error.code, 'VALIDATION_ERROR');

    const grande = await conClave(request(app).post('/api/chat')).send({ userId: 'ana', message: 'x'.repeat(110_000) });
    assert.equal(grande.status, 413);
    assert.equal(grande.body.error.code, 'PAYLOAD_TOO_LARGE');
  });

  test('OpenAI caído -> 502 con mensaje genérico (sin detalles internos)', async () => {
    const { app } = crearApp({
      chat: {
        handleIncoming: async () => {
          throw new UpstreamError('OpenAI', { cause: new Error('401 Incorrect API key sk-proj-SECRETO') });
        },
      },
    });
    const res = await conClave(request(app).post('/api/chat')).send({ userId: 'ana', message: 'hola' });
    assert.equal(res.status, 502);
    assert.equal(res.body.error.code, 'UPSTREAM_ERROR');
    assert.equal(JSON.stringify(res.body).includes('SECRETO'), false);
    assert.equal(res.body.error.details, undefined);
  });

  test('error inesperado -> 500 genérico; el detalle no sale al cliente', async () => {
    const { app } = crearApp({
      chat: {
        handleIncoming: async () => {
          throw new Error("ER_NO_SUCH_TABLE: Table 'ferreteria.mesages' doesn't exist");
        },
      },
    });
    const res = await conClave(request(app).post('/api/chat')).send({ userId: 'ana', message: 'hola' });
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(res.body).includes('mesages'), false);
  });

  test('límite de peticiones por IP -> 429 (también frena la prueba de claves)', async () => {
    const { app } = crearApp({ rateLimitOptions: { limit: 2, windowMs: 60_000 } });
    const codigos = [];
    for (let i = 0; i < 3; i += 1) {
      codigos.push((await request(app).post('/api/chat').set('x-api-key', 'mala').send({})).status);
    }
    assert.deepEqual(codigos, [401, 401, 429]);
  });
});

describe('endpoints de administración', () => {
  test('GET /api/orders valida la consulta y pagina por cursor', async () => {
    const { app, llamadas } = crearApp();
    const res = await conClave(request(app).get('/api/orders?limit=1&estado=registrado'));
    assert.equal(res.status, 200);
    assert.deepEqual(llamadas.orders[0], { limit: 1, beforeId: undefined, estado: 'registrado' });
    assert.equal(res.body.next_before, 9);

    for (const q of ['limit=0', 'limit=101', 'estado=pagado', 'before=-1', 'orden=asc']) {
      assert.equal((await conClave(request(app).get(`/api/orders?${q}`))).status, 400, q);
    }
    assert.equal((await request(app).get('/api/orders')).status, 401);
  });

  test('GET /api/conversations/:userId: 200 si existe, 404 si no, 400 si el id es inválido', async () => {
    const { app, llamadas } = crearApp();
    const ok = await conClave(request(app).get('/api/conversations/api:ana?limit=10'));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.psid, 'api:ana');
    assert.equal(ok.body.user.pedido_pendiente, false);
    assert.deepEqual(llamadas.conversations[0], { userId: 3, limit: 10, beforeId: undefined });

    const noExiste = await conClave(request(app).get('/api/conversations/api:nadie'));
    assert.equal(noExiste.status, 404);
    assert.equal(noExiste.body.error.code, 'NOT_FOUND');

    const invalido = await conClave(request(app).get(`/api/conversations/${encodeURIComponent("1' OR '1'='1")}`));
    assert.equal(invalido.status, 400);
  });
});

describe('GET /health', () => {
  test('todo responde -> 200, sin llamar a OpenAI y sin pedir clave', async () => {
    const { app } = crearApp();
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(res.body.checks.mysql.ok, true);
    assert.equal(res.body.checks.qdrant.collection, 'ferreteria_kb');
    assert.deepEqual(res.body.openai, { model: 'gpt-6-luna', checked: false });
  });

  test('MySQL caído -> 503 "degraded" sin filtrar el error', async () => {
    const { app } = crearApp({
      pool: {
        query: async () => {
          throw new Error("Access denied for user 'ferreteria'@'localhost'");
        },
      },
    });
    const res = await request(app).get('/health');
    assert.equal(res.status, 503);
    assert.equal(res.body.status, 'degraded');
    assert.deepEqual(Object.keys(res.body.checks.mysql).sort(), ['error', 'ms', 'ok']);
    assert.equal(JSON.stringify(res.body).includes('Access denied'), false);
  });

  test('un servicio colgado no cuelga /health: responde al vencer el límite', async () => {
    const { app } = crearApp({ pool: { query: () => new Promise(() => {}) }, healthTimeoutMs: 50 });
    const inicio = Date.now();
    const res = await request(app).get('/health');
    assert.equal(res.status, 503);
    assert.ok(Date.now() - inicio < 1000);
  });

  test('colección de Qdrant inexistente -> 503', async () => {
    const { app } = crearApp({ vectorStore: { ping: async () => ({ collection: 'ferreteria_kb', exists: false }) } });
    assert.equal((await request(app).get('/health')).status, 503);
  });
});

describe('logs', () => {
  /** Logger real que escribe en memoria. */
  function capturarLogs() {
    const lineas = [];
    const destination = { write: (s) => lineas.push(JSON.parse(s)) };
    return { lineas, logger: createLogger({ level: 'info', destination }) };
  }

  test('un 4xx: UNA línea, con el código de error y sin cabeceras ni la clave', async () => {
    const { lineas, logger } = capturarLogs();
    const { app } = crearApp({ logger });
    await request(app).post('/api/chat').set('x-api-key', 'clave-equivocada').send({ userId: 'ana', message: 'hola' });
    assert.equal(lineas.length, 1, JSON.stringify(lineas));
    assert.equal(lineas[0].level, 40); // warn
    assert.equal(lineas[0].code, 'UNAUTHORIZED');
    assert.deepEqual(Object.keys(lineas[0].req).sort(), ['id', 'method', 'url']);
    assert.equal(JSON.stringify(lineas).includes('clave-equivocada'), false);
  });

  test('un 5xx: se registra el error completo para depurar, pero no el mensaje del cliente', async () => {
    const { lineas, logger } = capturarLogs();
    const { app } = crearApp({
      logger,
      chat: {
        handleIncoming: async () => {
          throw new Error('fallo interno de prueba');
        },
      },
    });
    await request(app).post('/api/chat').set('x-api-key', API_KEY).send({ userId: 'ana', message: 'mi celular es 987654321' });
    const error = lineas.find((l) => l.msg === 'error en la petición');
    assert.match(error.err.stack, /fallo interno de prueba/);
    assert.equal(JSON.stringify(lineas).includes('987654321'), false);
  });
});

describe('cabeceras y rutas', () => {
  test('ruta inexistente -> 404 JSON; cabeceras de seguridad; sin x-powered-by', async () => {
    const { app } = crearApp();
    const res = await request(app).get('/no-existe');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  });

  test('x-request-id: se respeta uno válido y se reemplaza uno peligroso', async () => {
    const { app } = crearApp();
    const valido = await request(app).get('/health').set('x-request-id', 'abc-12345');
    assert.equal(valido.headers['x-request-id'], 'abc-12345');
    for (const malo of ['<script>alert(1)</script>', 'x'.repeat(200), 'a b']) {
      const res = await request(app).get('/health').set('x-request-id', malo);
      assert.match(res.headers['x-request-id'], /^[0-9a-f-]{36}$/, malo);
    }
  });
});
