import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadProducts, parseProducts } from '../../scripts/db/products-data.js';

const valido = () => ({
  sku: 'ABC-1',
  nombre: 'Martillo',
  descripcion: 'Martillo de prueba',
  unidad: 'unidad',
  palabras_clave: ['Combo'],
  precio: '25.90',
  stock: 3,
});

describe('data/products.json', () => {
  test('carga los 10 productos del examen con SKU únicos', async () => {
    const products = await loadProducts();
    assert.equal(products.length, 10);
    assert.equal(new Set(products.map((p) => p.sku)).size, 10);
  });

  test('conserva los datos clave del examen (muestra: primero, último y los de stock 1)', async () => {
    const bySku = Object.fromEntries((await loadProducts()).map((p) => [p.sku, p]));
    assert.equal(bySku['CEM-PORT-I-42'].nombre, 'Cemento Portland Tipo I (Bolsa 42.5 kg)');
    assert.equal(bySku['CEM-PORT-I-42'].precio, '28.50');
    assert.equal(bySku['FOC-LED-12W-E27'].precio, '7.90');
    assert.equal(bySku['LLA-STI-14'].stock, 1);
    assert.equal(bySku['GUA-NIT'].stock, 1);
  });

  test('los sinónimos se guardan en minúsculas', () => {
    assert.deepEqual(parseProducts([valido()])[0].palabras_clave, ['combo']);
  });
});

describe('parseProducts rechaza datos inválidos', () => {
  const casos = [
    ['precio numérico (float)', { precio: 25.9 }, /precio/],
    ['precio sin 2 decimales', { precio: '25.9' }, /2 decimales/],
    ['stock negativo', { stock: -1 }, /stock/],
    ['stock decimal', { stock: 1.5 }, /stock/],
    ['SKU en minúsculas', { sku: 'abc-1' }, /sku/],
    ['campo desconocido', { color: 'rojo' }, /color/],
  ];
  for (const [nombre, cambio, esperado] of casos) {
    test(nombre, () => {
      assert.throws(() => parseProducts([{ ...valido(), ...cambio }]), esperado);
    });
  }

  test('SKU repetido', () => {
    assert.throws(() => parseProducts([valido(), valido()]), /SKU repetido: ABC-1/);
  });

  test('lista vacía', () => {
    assert.throws(() => parseProducts([]), /products\.json inválido/);
  });
});
