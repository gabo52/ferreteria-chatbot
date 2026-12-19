import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPEN, fromCents, toCents } from '../../src/utils/money.js';
import { normalizePeruMobile } from '../../src/utils/phone.js';
import { stem, tokenize } from '../../src/services/product-matching.js';
import { escapeLike } from '../../src/adapters/mysql/products.repository.js';

describe('money', () => {
  test('toCents convierte texto exacto a céntimos enteros', () => {
    assert.equal(toCents('28.50'), 2850);
    assert.equal(toCents('9.9'), 990);
    assert.equal(toCents('189'), 18900);
    assert.equal(toCents('0.05'), 5);
  });

  test('toCents rechaza floats imprecisos, negativos y basura', () => {
    for (const malo of [0.1 + 0.2, '-1.00', '28.505', 'abc', '', '1e3']) {
      assert.throws(() => toCents(malo), TypeError, String(malo));
    }
  });

  test('fromCents y formatPEN', () => {
    assert.equal(fromCents(2850), '28.50');
    assert.equal(fromCents(5), '0.05');
    assert.equal(formatPEN(2850), 'S/ 28.50');
    assert.equal(formatPEN(123450), 'S/ 1,234.50');
    assert.doesNotMatch(formatPEN(2850), /\u00a0/, 'sin espacio invisible');
    assert.throws(() => fromCents(28.5), TypeError);
  });

  test('sumar en céntimos es exacto (donde los floats fallan)', () => {
    const total = ['0.10', '0.20'].map(toCents).reduce((a, b) => a + b);
    assert.equal(fromCents(total), '0.30');
  });
});

describe('normalizePeruMobile', () => {
  test('acepta formatos habituales y devuelve 9 dígitos', () => {
    for (const entrada of ['987654321', '987 654 321', '987-654-321', '+51 987654321', '51987654321', '(+51) 987 654 321']) {
      assert.equal(normalizePeruMobile(entrada), '987654321', entrada);
    }
  });

  test('rechaza lo que no es un celular peruano', () => {
    for (const entrada of ['887654321', '98765432', '9876543210', '01 4567890', 'nueve', '', null, undefined, {}]) {
      assert.equal(normalizePeruMobile(entrada), null, String(entrada));
    }
  });
});

describe('product-matching', () => {
  test('stem reduce plurales y no toca palabras con dígitos', () => {
    assert.equal(stem('bolsas'), 'bolsa');
    assert.equal(stem('guantes'), 'guant');
    assert.equal(stem('galones'), 'galon');
    assert.equal(stem('clavos'), 'clavo');
    assert.equal(stem('12w'), '12w');
    assert.equal(stem('led'), 'led');
  });

  test('quita tildes, palabras vacías y números sueltos; separa unidades', () => {
    assert.deepEqual(tokenize('2 bolsas de cemento'), { required: ['cemento'], optional: ['bolsa'] });
    assert.deepEqual(tokenize('Cinta Métrica de 5 metros'), { required: ['cinta', 'metrica'], optional: ['metro'] });
    assert.deepEqual(tokenize('dos galones de pintura látex'), { required: ['pintura', 'latex'], optional: ['galon'] });
    // stem('paquetes') = 'paquet': antes se volvía palabra obligatoria y no encontraba los clavos
    assert.deepEqual(tokenize('2 paquetes de clavos'), { required: ['clavo'], optional: ['paquet'] });
    assert.deepEqual(tokenize('un saco de cemento').required, ['cemento']);
    assert.deepEqual(tokenize('3 latas de pintura').required, ['pintura']);
  });

  test('conserva medidas con dígitos ("1/2", "12w", "42.5", "14")', () => {
    assert.deepEqual(tokenize('Fierro Corrugado 1/2" x 9 m').required, ['fierro', 'corrugado', '1/2']);
    assert.deepEqual(tokenize('Foco LED 12W').required, ['foco', 'led', '12w']);
    assert.ok(tokenize('Cemento (Bolsa 42.5 kg)').required.includes('42.5'));
    assert.ok(tokenize('Llave Stillson 14”').required.includes('14'));
  });

  test('una consulta solo de unidades no tiene palabras obligatorias', () => {
    assert.deepEqual(tokenize('una bolsa').required, []);
  });
});

describe('escapeLike', () => {
  test('escapa % _ y la barra invertida', () => {
    assert.equal(escapeLike('100%'), '100\\%');
    assert.equal(escapeLike('a_b'), 'a\\_b');
    assert.equal(escapeLike('c:\\x'), 'c:\\\\x');
  });
});
