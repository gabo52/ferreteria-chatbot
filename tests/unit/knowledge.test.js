import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDocuments, loadFaqs, parseFaqs, uuidV5 } from '../../scripts/kb/documents.js';
import { loadProducts } from '../../scripts/db/products-data.js';
import { createKnowledgeService } from '../../src/services/knowledge.service.js';
import { createQdrantAdapter } from '../../src/adapters/qdrant.adapter.js';

// ---------- servicio de conocimiento ----------

const faqHit = (score) => ({
  id: 'a',
  score,
  payload: { tipo: 'faq', faq_id: 'horarios-1', categoria: 'horarios', pregunta: '¿Horario?', respuesta: 'De 8 a 6' },
});
const productoHit = (score) => ({
  id: 'b',
  score,
  payload: { tipo: 'producto', sku: 'CIN-MET-5M', nombre: 'Cinta Métrica', descripcion: 'Cinta de acero' },
});

/** Servicio con dependencias falsas: registra lo que se le pidió. */
function servicio(hits, scoreThreshold = 0.5) {
  const llamadas = { embed: [], search: [] };
  const knowledge = createKnowledgeService({
    llm: { embed: async (t) => (llamadas.embed.push(t), [[0.1, 0.2]]) },
    vectorStore: { search: async (v, o) => (llamadas.search.push(o), hits) },
    scoreThreshold,
  });
  return { knowledge, llamadas };
}

describe('knowledge.service', () => {
  test('devuelve solo los resultados que superan el umbral', async () => {
    const { knowledge } = servicio([faqHit(0.8), productoHit(0.4)]);
    const r = await knowledge.search('¿a qué hora abren?');
    assert.equal(r.encontrado, true);
    assert.equal(r.mejorPuntaje, 0.8);
    assert.deepEqual(r.resultados, [{ tipo: 'faq', pregunta: '¿Horario?', respuesta: 'De 8 a 6', puntaje: 0.8 }]);
  });

  test('si nada supera el umbral: encontrado false (el bot usará la frase de sin información)', async () => {
    const { knowledge } = servicio([faqHit(0.3)]);
    const r = await knowledge.search('¿venden celulares?');
    assert.deepEqual(r, { encontrado: false, mejorPuntaje: 0.3, resultados: [] });
  });

  test('el puntaje exactamente igual al umbral cuenta como relevante', async () => {
    const { knowledge } = servicio([faqHit(0.5)]);
    assert.equal((await knowledge.search('x')).encontrado, true);
  });

  test('un producto se devuelve sin SKU ni datos internos', async () => {
    const { knowledge } = servicio([productoHit(0.9)]);
    const [resultado] = (await knowledge.search('wincha')).resultados;
    assert.deepEqual(resultado, { tipo: 'producto', nombre: 'Cinta Métrica', descripcion: 'Cinta de acero', puntaje: 0.9 });
  });

  test('consulta vacía: no llama a OpenAI ni a Qdrant', async () => {
    const { knowledge, llamadas } = servicio([faqHit(0.9)]);
    assert.equal((await knowledge.search('   ')).encontrado, false);
    assert.equal(llamadas.embed.length, 0);
    assert.equal(llamadas.search.length, 0);
  });

  test('pide 3 resultados por defecto y recorta espacios de la consulta', async () => {
    const { knowledge, llamadas } = servicio([]);
    await knowledge.search('  ¿hacen delivery?  ');
    assert.deepEqual(llamadas.embed, ['¿hacen delivery?']);
    assert.equal(llamadas.search[0].limit, 3);
  });
});

// ---------- documentos para Qdrant ----------

describe('uuidV5', () => {
  test('cumple el vector de prueba oficial del estándar (RFC 9562)', () => {
    const DNS = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
    assert.equal(uuidV5('www.example.com', DNS), '2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });

  test('es determinista y distinto para nombres distintos', () => {
    assert.equal(uuidV5('faq:horarios-1'), uuidV5('faq:horarios-1'));
    assert.notEqual(uuidV5('faq:horarios-1'), uuidV5('faq:horarios-2'));
    assert.match(uuidV5('x'), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('buildDocuments con los datos reales', async () => {
  const faqs = await loadFaqs();
  const products = await loadProducts();
  const docs = buildDocuments({ faqs, products });

  test('11 FAQ + 10 productos = 21 documentos con IDs únicos', () => {
    assert.equal(faqs.length, 11);
    assert.equal(docs.length, 21);
    assert.equal(new Set(docs.map((d) => d.id)).size, 21);
  });

  test('NINGÚN documento lleva precio ni stock (su fuente es MySQL)', () => {
    for (const doc of docs) {
      assert.equal('precio' in doc.payload, false, doc.key);
      assert.equal('stock' in doc.payload, false, doc.key);
      assert.doesNotMatch(doc.text, /S\/|precio|stock/i, doc.key);
    }
  });

  test('una FAQ vectoriza pregunta y respuesta', () => {
    const doc = docs.find((d) => d.key === 'faq:horarios-1');
    assert.match(doc.text, /^Pregunta: ¿Cuál es el horario de atención\?\nRespuesta: Atendemos de lunes a sábado/);
    assert.equal(doc.payload.tipo, 'faq');
  });

  test('un producto vectoriza nombre, descripción y sinónimos, y se enlaza por SKU', () => {
    const doc = docs.find((d) => d.key === 'producto:CIN-MET-5M');
    assert.match(doc.text, /Producto: Cinta Métrica de 5 metros/);
    assert.match(doc.text, /También conocido como: wincha/);
    assert.equal(doc.payload.sku, 'CIN-MET-5M');
  });
});

describe('parseFaqs rechaza datos inválidos', () => {
  const valida = { id: 'horarios-1', categoria: 'horarios', pregunta: '¿Abren?', respuesta: 'Sí' };
  const casos = [
    ['categoría desconocida', { categoria: 'precios' }],
    ['pregunta sin signos de interrogación', { pregunta: 'Abren' }],
    ['respuesta vacía', { respuesta: ' ' }],
    ['campo desconocido', { extra: 1 }],
  ];
  for (const [nombre, cambio] of casos) {
    test(nombre, () => assert.throws(() => parseFaqs([{ ...valida, ...cambio }]), /faqs\.json inválido/));
  }
  test('id repetido', () => assert.throws(() => parseFaqs([valida, valida]), /id repetido/));
});

// ---------- adapter: borrado de puntos obsoletos ----------

describe('Qdrant adapter: deleteExcept y count', () => {
  test('deleteExcept borra todo lo que NO está en la lista de IDs', async () => {
    const llamadas = [];
    const client = { delete: async (...a) => llamadas.push(a), count: async () => ({ count: 21 }) };
    const adapter = createQdrantAdapter({ collection: 'kb' }, { client });
    await adapter.deleteExcept(['id1', 'id2']);
    assert.deepEqual(llamadas[0], ['kb', { wait: true, filter: { must_not: [{ has_id: ['id1', 'id2'] }] } }]);
    assert.equal(await adapter.count(), 21);
  });
});
