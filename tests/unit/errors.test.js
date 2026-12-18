import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AppError,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  UpstreamError,
  ServiceUnavailableError,
} from '../../src/utils/errors.js';

describe('errores tipados', () => {
  test('cada subclase tiene su status y code por defecto', () => {
    const casos = [
      [new ValidationError(), 400, 'VALIDATION_ERROR'],
      [new UnauthorizedError(), 401, 'UNAUTHORIZED'],
      [new ForbiddenError(), 403, 'FORBIDDEN'],
      [new NotFoundError(), 404, 'NOT_FOUND'],
      [new ConflictError(), 409, 'CONFLICT'],
      [new UpstreamError('OpenAI'), 502, 'UPSTREAM_ERROR'],
      [new ServiceUnavailableError(), 503, 'SERVICE_UNAVAILABLE'],
    ];
    for (const [error, status, code] of casos) {
      assert.ok(error instanceof AppError);
      assert.ok(error instanceof Error);
      assert.equal(error.status, status, error.name);
      assert.equal(error.code, code, error.name);
      assert.equal(error.name, error.constructor.name);
    }
  });

  test('los 4xx se exponen al cliente y los 5xx no', () => {
    assert.equal(new NotFoundError().expose, true);
    assert.equal(new UpstreamError('Qdrant').expose, false);
    assert.equal(new AppError('fallo interno').expose, false);
  });

  test('se puede personalizar el code pero no el status', () => {
    const error = new ConflictError('Sin stock', { code: 'STOCK_INSUFICIENTE', status: 200 });
    assert.equal(error.code, 'STOCK_INSUFICIENTE');
    assert.equal(error.status, 409);
  });

  test('conserva la causa original y los detalles', () => {
    const causa = new Error('ECONNRESET');
    const error = new UpstreamError('Qdrant', { cause: causa });
    assert.equal(error.cause, causa);
    assert.deepEqual(error.details, { service: 'Qdrant' });

    const validacion = new ValidationError('Datos inválidos', { details: [{ campo: 'celular' }] });
    assert.deepEqual(validacion.details, [{ campo: 'celular' }]);
  });

  test('sin causa no agrega la propiedad cause', () => {
    assert.equal(Object.hasOwn(new NotFoundError(), 'cause'), false);
  });
});
