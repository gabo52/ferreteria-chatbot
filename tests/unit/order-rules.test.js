import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildResumen,
  diffCliente,
  isExpired,
  pendingSummary,
  mergeItems,
  pluralUnidad,
  sameItems,
  validateCliente,
} from '../../src/services/order-rules.js';

describe('validateCliente', () => {
  test('normaliza datos válidos', () => {
    const { cliente, errores } = validateCliente({
      nombre: '  Ana   Pérez ',
      celular: '+51 987 654 321',
      direccion: ' Av. Lima 123,  Surco ',
    });
    assert.deepEqual(errores, []);
    assert.deepEqual(cliente, { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123, Surco' });
  });

  test('exige nombre completo (nombre y apellido), como pide la FAQ', () => {
    for (const nombre of ['Ana', '', 'A B', '123 456']) {
      const { errores } = validateCliente({ nombre, celular: '987654321', direccion: 'Av. Lima 123' });
      assert.deepEqual(errores.map((e) => e.campo), ['nombre'], nombre);
    }
  });

  test('devuelve todos los problemas a la vez, cada uno con su campo', () => {
    const { errores } = validateCliente({ nombre: 'Ana', celular: '123', direccion: 'x' });
    assert.deepEqual(errores.map((e) => e.campo), ['nombre', 'celular', 'direccion']);
    assert.match(errores[1].problema, /9 dígitos/);
  });

  test('sin datos (undefined o null) no lanza: lista los tres campos', () => {
    assert.equal(validateCliente().errores.length, 3);
    assert.equal(validateCliente(null).errores.length, 3);
    assert.equal(validateCliente({ direccion: '12345' }).errores.some((e) => e.campo === 'direccion'), true);
  });
});

describe('mergeItems', () => {
  test('junta el mismo producto y conserva el orden', () => {
    const cemento = { id: 1 };
    const llave = { id: 8 };
    const r = mergeItems([
      { producto: cemento, cantidad: 2 },
      { producto: llave, cantidad: 1 },
      { producto: cemento, cantidad: 1 },
    ]);
    assert.deepEqual(r.map((x) => [x.producto.id, x.cantidad]), [[1, 3], [8, 1]]);
  });
});

describe('sameItems / diffCliente', () => {
  test('mismos productos y cantidades en otro orden: iguales', () => {
    const a = [{ product_id: 1, cantidad: 3 }, { product_id: 8, cantidad: 1 }];
    assert.equal(sameItems(a, [...a].reverse()), true);
  });

  test('otra cantidad, otro producto o un producto de más: distintos', () => {
    const a = [{ product_id: 1, cantidad: 3 }];
    assert.equal(sameItems(a, [{ product_id: 1, cantidad: 2 }]), false);
    assert.equal(sameItems(a, [{ product_id: 2, cantidad: 3 }]), false);
    assert.equal(sameItems(a, [...a, { product_id: 8, cantidad: 1 }]), false);
  });

  test('cliente: ignora mayúsculas, tildes, puntuación y espacios', () => {
    const a = { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123, Surco' };
    assert.deepEqual(diffCliente(a, { nombre: 'ana  perez', celular: '987654321', direccion: 'AV LIMA 123 SURCO' }), []);
  });

  test('cliente: dice QUÉ campos difieren', () => {
    const a = { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123' };
    assert.deepEqual(diffCliente(a, { ...a, celular: '912345678' }), ['celular']);
    assert.deepEqual(diffCliente(a, { ...a, direccion: 'Av. Lima 124' }), ['direccion']);
    assert.deepEqual(diffCliente(a, { nombre: 'Luis Rojas', celular: '912345678', direccion: 'Jr. Puno 1' }), [
      'nombre',
      'celular',
      'direccion',
    ]);
  });
});

describe('pluralUnidad', () => {
  test('singular y plurales del catálogo', () => {
    assert.equal(pluralUnidad('bolsa', 1), 'bolsa');
    assert.equal(pluralUnidad('bolsa', 3), 'bolsas');
    assert.equal(pluralUnidad('caja', 2), 'cajas');
    assert.equal(pluralUnidad('galón', 2), 'galones');
    assert.equal(pluralUnidad('unidad', 5), 'unidades');
  });
});

describe('buildResumen', () => {
  test('texto plano con líneas, total y datos de entrega', () => {
    const texto = buildResumen({
      items: [
        { nombre: 'Cemento Portland Tipo I (Bolsa 42.5 kg)', unidad: 'bolsa', cantidad: 3, precio_centimos: 2850, subtotal_centimos: 8550 },
        { nombre: 'Llave Stillson 14” (ajustable)', unidad: 'unidad', cantidad: 1, precio_centimos: 4600, subtotal_centimos: 4600 },
      ],
      totalCentimos: 13150,
      cliente: { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123' },
    });
    assert.equal(
      texto,
      [
        'Resumen de tu pedido:',
        '• 3 bolsas de Cemento Portland Tipo I (Bolsa 42.5 kg): S/ 28.50 c/u = S/ 85.50',
        '• 1 unidad de Llave Stillson 14” (ajustable): S/ 46.00 c/u = S/ 46.00',
        'Total: S/ 131.50',
        'Entrega: Ana Pérez · celular 987654321 · Av. Lima 123',
      ].join('\n'),
    );
    assert.doesNotMatch(texto, /\*\*|__|#/, 'sin markdown');
  });
});

describe('isExpired', () => {
  test('vence exactamente en expires_at', () => {
    const borrador = { expires_at: '2026-12-18T10:30:00.000Z' };
    assert.equal(isExpired(borrador, new Date('2026-12-18T10:29:59.999Z')), false);
    assert.equal(isExpired(borrador, new Date('2026-12-18T10:30:00.000Z')), true);
  });

  test('pendingSummary: solo borradores vigentes cuyo resumen ya se mostró', () => {
    const ahora = new Date('2026-12-18T10:00:00Z');
    const b = {
      draft_id: 'd1',
      items: [{ nombre: 'Foco', unidad: 'unidad', cantidad: 2, precio_centimos: 790, subtotal_centimos: 1580 }],
      total_centimos: 1580,
      cliente: { nombre: 'Ana Pérez', celular: '987654321', direccion: 'Av. Lima 123' },
      expires_at: '2026-12-18T10:30:00Z',
      resumen_msg_id: 1000,
    };
    const p = pendingSummary(b, ahora);
    assert.equal(p.draft_id, 'd1');
    assert.match(p.resumen_texto, /Total: S\/ 15\.80/);
    assert.equal(pendingSummary({ ...b, resumen_msg_id: null }, ahora), null, 'nunca mostrado');
    assert.equal(pendingSummary(b, new Date('2026-12-18T11:00:00Z')), null, 'vencido');
    assert.equal(pendingSummary(null, ahora), null);
  });

  test('sin fecha o con fecha inválida: vencido (antes nunca vencía)', () => {
    const ahora = new Date();
    assert.equal(isExpired({}, ahora), true);
    assert.equal(isExpired({ expires_at: 'mañana' }, ahora), true);
    assert.equal(isExpired(null, ahora), true);
  });
});
