import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAIAdapter } from '../../src/adapters/openai.adapter.js';
import { createQdrantAdapter } from '../../src/adapters/qdrant.adapter.js';
import { buildConnectionOptions, buildPoolOptions } from '../../src/adapters/mysql/pool.js';
import { isLocalHostname, isLocalUrl } from '../../src/utils/net.js';
import { UpstreamError } from '../../src/utils/errors.js';

// ---------- OpenAI ----------

const openaiCfg = {
  model: 'gpt-6-luna',
  reasoningEffort: 'none',
  embeddingModel: 'text-embedding-3-small',
  maxCompletionTokens: 800,
};

/** Cliente falso de OpenAI que guarda la última petición recibida. */
function fakeOpenAI({ fail } = {}) {
  const calls = [];
  const maybeFail = () => {
    if (fail) throw Object.assign(new Error('boom'), { status: fail, code: 'x', type: 'y' });
  };
  return {
    calls,
    chat: {
      completions: {
        create: async (request) => {
          calls.push(request);
          maybeFail();
          return {
            choices: [{ message: { role: 'assistant', content: 'hola' }, finish_reason: 'stop' }],
            usage: { total_tokens: 10 },
          };
        },
      },
    },
    embeddings: {
      create: async (request) => {
        calls.push(request);
        maybeFail();
        // Respuesta desordenada a propósito: el adapter debe ordenar por index.
        return { data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] };
      },
    },
    models: { retrieve: async (id) => ({ id }) },
  };
}

describe('OpenAI adapter', () => {
  test('envía reasoning_effort y max_completion_tokens explícitos y nunca temperature', async () => {
    const client = fakeOpenAI();
    const adapter = createOpenAIAdapter(openaiCfg, { client });
    const result = await adapter.chat({ messages: [{ role: 'user', content: 'hola' }] });

    const [request] = client.calls;
    assert.equal(request.model, 'gpt-6-luna');
    assert.equal(request.reasoning_effort, 'none');
    assert.equal(request.max_completion_tokens, 800);
    assert.equal('temperature' in request, false);
    assert.equal('max_tokens' in request, false);
    assert.equal(result.message.content, 'hola');
    assert.equal(result.finishReason, 'stop');
  });

  test('sin herramientas no envía tools ni parallel_tool_calls', async () => {
    const client = fakeOpenAI();
    await createOpenAIAdapter(openaiCfg, { client }).chat({ messages: [] });
    assert.equal('tools' in client.calls[0], false);
    assert.equal('parallel_tool_calls' in client.calls[0], false);
  });

  test('con herramientas: tool_choice auto por defecto y parallel_tool_calls false', async () => {
    const client = fakeOpenAI();
    const tools = [{ type: 'function', function: { name: 'x' } }];
    await createOpenAIAdapter(openaiCfg, { client }).chat({ messages: [], tools });
    assert.deepEqual(client.calls[0].tools, tools);
    assert.equal(client.calls[0].tool_choice, 'auto');
    assert.equal(client.calls[0].parallel_tool_calls, false);
  });

  test('embed devuelve los vectores en el orden de entrada', async () => {
    const client = fakeOpenAI();
    const vectors = await createOpenAIAdapter(openaiCfg, { client }).embed(['a', 'b']);
    assert.deepEqual(vectors, [[1], [2]]);
    assert.equal(client.calls[0].model, 'text-embedding-3-small');
  });

  test('un fallo del SDK se convierte en UpstreamError 502 conservando la causa', async () => {
    const adapter = createOpenAIAdapter(openaiCfg, { client: fakeOpenAI({ fail: 429 }) });
    await assert.rejects(adapter.chat({ messages: [] }), (error) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.status, 502);
      assert.equal(error.expose, false);
      assert.equal(error.details.status, 429);
      assert.equal(error.cause.message, 'boom');
      return true;
    });
  });
});

// ---------- Qdrant ----------

/** Cliente falso de Qdrant con estado mínimo. */
function fakeQdrant({ exists = false, size = 1536, fail = false } = {}) {
  const calls = [];
  const record = (name) => (...args) => {
    calls.push([name, ...args]);
    if (fail) throw new Error('ECONNREFUSED');
  };
  return {
    calls,
    versionInfo: async () => (record('versionInfo')(), { version: '1.20.4' }),
    collectionExists: async (name) => (record('collectionExists')(name), { exists }),
    createCollection: async (...a) => record('createCollection')(...a),
    createPayloadIndex: async (...a) => record('createPayloadIndex')(...a),
    getCollection: async () => ({ config: { params: { vectors: { size, distance: 'Cosine' } } } }),
    upsert: async (...a) => record('upsert')(...a),
    query: async (...a) => {
      record('query')(...a);
      return { points: [{ id: 'p1', score: 0.9, payload: { tipo: 'faq' }, version: 3 }] };
    },
  };
}

const qdrantCfg = { collection: 'ferreteria_kb' };

describe('Qdrant adapter', () => {
  test('ping devuelve versión y si la colección existe', async () => {
    const adapter = createQdrantAdapter(qdrantCfg, { client: fakeQdrant({ exists: true }) });
    assert.deepEqual(await adapter.ping(), { version: '1.20.4', collection: 'ferreteria_kb', exists: true });
  });

  test('ensureCollection crea la colección (coseno) y el índice de tipo si no existe', async () => {
    const client = fakeQdrant({ exists: false });
    const result = await createQdrantAdapter(qdrantCfg, { client }).ensureCollection(1536);
    assert.deepEqual(result, { created: true });
    const create = client.calls.find(([name]) => name === 'createCollection');
    assert.deepEqual(create[2], { vectors: { size: 1536, distance: 'Cosine' } });
    const index = client.calls.find(([name]) => name === 'createPayloadIndex');
    assert.equal(index[2].field_name, 'tipo');
    assert.equal(index[2].field_schema, 'keyword');
  });

  test('ensureCollection no hace nada si ya existe con el mismo tamaño', async () => {
    const client = fakeQdrant({ exists: true, size: 1536 });
    assert.deepEqual(await createQdrantAdapter(qdrantCfg, { client }).ensureCollection(1536), { created: false });
    assert.equal(client.calls.some(([name]) => name === 'createCollection'), false);
  });

  test('ensureCollection falla si existe con otro tamaño de vector', async () => {
    const adapter = createQdrantAdapter(qdrantCfg, { client: fakeQdrant({ exists: true, size: 3072 }) });
    await assert.rejects(adapter.ensureCollection(1536), (error) => {
      assert.ok(error instanceof UpstreamError);
      assert.match(error.details.reason, /3072 dimensiones y se esperaban 1536/);
      return true;
    });
  });

  test('search usa query(), filtra por tipo y devuelve solo id, score y payload', async () => {
    const client = fakeQdrant();
    const hits = await createQdrantAdapter(qdrantCfg, { client }).search([0.1], { limit: 3, tipo: 'faq' });
    const [, collection, request] = client.calls.find(([name]) => name === 'query');
    assert.equal(collection, 'ferreteria_kb');
    assert.equal(request.limit, 3);
    assert.equal(request.with_payload, true);
    assert.deepEqual(request.filter, { must: [{ key: 'tipo', match: { value: 'faq' } }] });
    assert.deepEqual(hits, [{ id: 'p1', score: 0.9, payload: { tipo: 'faq' } }]);
  });

  test('search sin tipo no envía filtro', async () => {
    const client = fakeQdrant();
    await createQdrantAdapter(qdrantCfg, { client }).search([0.1]);
    const [, , request] = client.calls.find(([name]) => name === 'query');
    assert.equal('filter' in request, false);
    assert.equal(request.limit, 5);
  });

  test('un fallo de conexión se convierte en UpstreamError con la causa', async () => {
    const adapter = createQdrantAdapter(qdrantCfg, { client: fakeQdrant({ fail: true }) });
    await assert.rejects(adapter.ping(), (error) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.cause.message, 'ECONNREFUSED');
      return true;
    });
  });
});

// ---------- MySQL y red ----------

const mysqlCfg = { host: '127.0.0.1', port: 3306, user: 'u', password: 'p', database: 'ferreteria', poolSize: 10 };

describe('opciones del pool de MySQL', () => {
  test('MySQL local: permite pedir la clave pública, sin TLS', () => {
    const options = buildPoolOptions(mysqlCfg);
    assert.equal(options.allowPublicKeyRetrieval, true);
    assert.equal('ssl' in options, false);
  });

  test('MySQL remoto: exige TLS verificando el certificado y no pide la clave por la red', () => {
    const options = buildPoolOptions({ ...mysqlCfg, host: 'db.ejemplo.pe' });
    assert.deepEqual(options.ssl, { rejectUnauthorized: true });
    assert.equal('allowPublicKeyRetrieval' in options, false);
  });

  test('fechas en UTC, DECIMAL como texto exacto y utf8mb4', () => {
    const options = buildPoolOptions(mysqlCfg);
    assert.equal(options.timezone, 'Z');
    assert.equal(options.decimalNumbers, false);
    assert.equal(options.charset, 'utf8mb4_0900_ai_ci');
    assert.equal(options.connectionLimit, 10);
  });
});

describe('opciones de una conexión simple', () => {
  test('no incluyen opciones exclusivas del pool (mysql2 avisaría)', () => {
    const options = buildConnectionOptions(mysqlCfg);
    for (const key of ['connectionLimit', 'waitForConnections', 'queueLimit']) assert.equal(key in options, false, key);
    assert.equal(options.timezone, 'Z');
  });
});

describe('isLocalHostname / isLocalUrl', () => {
  test('reconoce esta máquina y nada más', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '[::1]', 'LOCALHOST']) assert.equal(isLocalHostname(host), true, host);
    for (const host of ['db.ejemplo.pe', 'localhost.evil.io', '10.0.0.5']) assert.equal(isLocalHostname(host), false, host);
    assert.equal(isLocalUrl('http://localhost:6333'), true);
    assert.equal(isLocalUrl('no es url'), false);
  });
});
