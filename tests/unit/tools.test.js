import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_DEFINITIONS, TOOL_NAMES } from '../../src/tools/definitions.js';
import { TOOL_SCHEMAS, createToolExecutor } from '../../src/tools/handlers.js';

// ---------- definiciones que ve el modelo ----------

/** Recorre un JSON Schema y llama a visit(nodo, ruta) en cada objeto. */
function walkObjects(schema, path, visit) {
  if (schema?.type === 'object' || (Array.isArray(schema?.type) && schema.type.includes('object'))) {
    visit(schema, path);
    for (const [key, child] of Object.entries(schema.properties ?? {})) walkObjects(child, `${path}.${key}`, visit);
  }
  if (schema?.items) walkObjects(schema.items, `${path}[]`, visit);
}

describe('definiciones de herramientas', () => {
  test('son las 4 herramientas del diseño', () => {
    assert.deepEqual(TOOL_NAMES, ['buscar_informacion', 'consultar_productos', 'preparar_pedido', 'registrar_pedido']);
  });

  test('cumplen las reglas del modo estricto de OpenAI en TODOS los niveles', () => {
    for (const { function: f } of TOOL_DEFINITIONS) {
      assert.equal(f.strict, true, f.name);
      walkObjects(f.parameters, f.name, (node, path) => {
        assert.equal(node.additionalProperties, false, `${path}: additionalProperties`);
        assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${path}: required`);
      });
    }
  });

  test('ningún campo permite enviar precio, total, stock o usuario', () => {
    const prohibidos = /precio|total|stock|user|usuario|subtotal/i;
    for (const { function: f } of TOOL_DEFINITIONS) {
      walkObjects(f.parameters, f.name, (node, path) => {
        for (const key of Object.keys(node.properties)) assert.doesNotMatch(key, prohibidos, `${path}.${key}`);
      });
    }
  });

  test('cada definición tiene su esquema zod con los mismos campos', () => {
    for (const { function: f } of TOOL_DEFINITIONS) {
      const zodSchema = TOOL_SCHEMAS[f.name];
      assert.ok(zodSchema, f.name);
      assert.deepEqual(Object.keys(zodSchema.shape).sort(), Object.keys(f.parameters.properties).sort(), f.name);
    }
  });
});

// ---------- ejecutor ----------

/** Ejecutor con servicios falsos que registran cómo fueron llamados. */
function executor({ encontrado = true, falla = false } = {}) {
  const calls = { search: [], pending: [], consultar: [], preparar: [], registrar: [] };
  const exec = createToolExecutor({
    knowledge: {
      search: async (q) => {
        calls.search.push(q);
        if (falla) throw new Error('Qdrant caído');
        return { encontrado, mejorPuntaje: 0.5, resultados: [] };
      },
    },
    orders: {
      consultarProductos: async (p) => (calls.consultar.push(p), [{ estado: 'disponible' }]),
      prepararPedido: async (a) => (calls.preparar.push(a), { ok: true, draft_id: 'd1' }),
      registrarPedido: async (a) => (calls.registrar.push(a), { ok: false, motivo: 'CONFIRMACION_PENDIENTE' }),
    },
    pendingQuestions: { add: async (userId, q) => calls.pending.push([userId, q]) },
  });
  return { exec, calls };
}

const ctx = { userId: 7, lastAssistantMessageId: 1000, userMessage: '¿cuánto cuesta el delivery a Surco?' };
const CLIENTE = { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123' };

describe('createToolExecutor', () => {
  test('herramienta inexistente, incluidos nombres heredados como toString', async () => {
    const { exec } = executor();
    for (const name of ['borrar_todo', 'toString', 'constructor', '__proto__']) {
      const r = await exec.execute(name, '{}', ctx);
      assert.equal(r.ok, false, name);
      assert.equal(r.result.error, 'HERRAMIENTA_DESCONOCIDA', name);
    }
  });

  test('JSON inválido o vacío: error para el modelo, sin lanzar', async () => {
    const { exec } = executor();
    for (const raw of ['{no es json', '', undefined, 'null']) {
      const r = await exec.execute('consultar_productos', raw, ctx);
      assert.equal(r.result.error, 'ARGUMENTOS_INVALIDOS', String(raw));
    }
  });

  test('rechaza campos de más: no se puede inyectar un precio ni un usuario', async () => {
    const { exec, calls } = executor();
    const conPrecio = JSON.stringify({ cliente: CLIENTE, productos: [{ nombre: 'cemento', cantidad: 1, precio: 1 }] });
    const conUsuario = JSON.stringify({ cliente: CLIENTE, productos: [{ nombre: 'cemento', cantidad: 1 }], userId: 99 });
    for (const args of [conPrecio, conUsuario]) {
      const r = await exec.execute('registrar_pedido', args, ctx);
      assert.equal(r.result.error, 'ARGUMENTOS_INVALIDOS');
    }
    assert.equal(calls.registrar.length, 0, 'el servicio nunca se llamó');
  });

  test('rechaza cantidades inválidas con el campo exacto', async () => {
    const { exec } = executor();
    const r = await exec.execute('preparar_pedido', JSON.stringify({ cliente: CLIENTE, productos: [{ nombre: 'cemento', cantidad: 0 }] }), ctx);
    assert.equal(r.result.error, 'ARGUMENTOS_INVALIDOS');
    assert.equal(r.result.detalle[0].campo, 'productos.0.cantidad');
  });

  test('consultar_productos acepta cantidad null (solo pregunta el precio)', async () => {
    const { exec, calls } = executor();
    const r = await exec.execute('consultar_productos', JSON.stringify({ productos: [{ nombre: 'wincha', cantidad: null }] }), ctx);
    assert.equal(r.ok, true);
    assert.deepEqual(calls.consultar[0], [{ nombre: 'wincha', cantidad: null }]);
  });

  test('userId y lastAssistantMessageId salen del CONTEXTO del servidor', async () => {
    const { exec, calls } = executor();
    const args = JSON.stringify({ cliente: CLIENTE, productos: [{ nombre: 'cemento', cantidad: 2 }] });
    await exec.execute('preparar_pedido', args, ctx);
    const r = await exec.execute('registrar_pedido', args, ctx);
    assert.equal(calls.preparar[0].userId, 7);
    assert.equal(calls.registrar[0].userId, 7);
    assert.equal(calls.registrar[0].lastAssistantMessageId, 1000);
    assert.equal(r.ok, false, 'un { ok: false } del servicio se refleja en el rastro');
    assert.equal(r.result.motivo, 'CONFIRMACION_PENDIENTE');
  });

  test('buscar_informacion sin resultados guarda la pregunta ORIGINAL del cliente', async () => {
    const { exec, calls } = executor({ encontrado: false });
    await exec.execute('buscar_informacion', JSON.stringify({ consulta: 'costo delivery Surco' }), ctx);
    assert.deepEqual(calls.pending, [[7, '¿cuánto cuesta el delivery a Surco?']]);
  });

  test('buscar_informacion con resultados no guarda nada', async () => {
    const { exec, calls } = executor({ encontrado: true });
    await exec.execute('buscar_informacion', JSON.stringify({ consulta: 'horario' }), ctx);
    assert.equal(calls.pending.length, 0);
  });

  test('si un servicio falla, el modelo recibe SERVICIO_NO_DISPONIBLE y nada se rompe', async () => {
    const { exec } = executor({ falla: true });
    const r = await exec.execute('buscar_informacion', JSON.stringify({ consulta: 'horario' }), ctx);
    assert.equal(r.ok, false);
    assert.equal(r.result.error, 'SERVICIO_NO_DISPONIBLE');
    assert.doesNotMatch(JSON.stringify(r.result), /Qdrant caído/, 'no filtra el detalle interno');
  });

  test('si guardar la pregunta pendiente falla, igual se devuelve la búsqueda', async () => {
    const exec = createToolExecutor({
      knowledge: { search: async () => ({ encontrado: false, mejorPuntaje: 0.2, resultados: [] }) },
      orders: {},
      pendingQuestions: { add: async () => { throw new Error('MySQL caído'); } },
    });
    const r = await exec.execute('buscar_informacion', JSON.stringify({ consulta: 'estacionamiento' }), ctx);
    assert.equal(r.ok, true);
    assert.equal(r.result.encontrado, false);
  });

  test('el rastro incluye nombre, resultado y milisegundos', async () => {
    const { exec } = executor();
    const r = await exec.execute('consultar_productos', JSON.stringify({ productos: [{ nombre: 'foco', cantidad: 2 }] }), ctx);
    assert.equal(r.name, 'consultar_productos');
    assert.equal(typeof r.ms, 'number');
    assert.deepEqual(r.result, [{ estado: 'disponible' }]);
  });
});
