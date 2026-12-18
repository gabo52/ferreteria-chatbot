import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { withTransaction } from '../../src/adapters/mysql/transaction.js';

/** Pool falso: registra qué se hizo con cada conexión. */
function fakePool() {
  const log = [];
  let n = 0;
  return {
    log,
    async getConnection() {
      const id = ++n;
      return {
        beginTransaction: async () => log.push(`${id}:begin`),
        commit: async () => log.push(`${id}:commit`),
        rollback: async () => log.push(`${id}:rollback`),
        release: () => log.push(`${id}:release`),
      };
    },
  };
}

describe('withTransaction', () => {
  test('éxito: begin, commit y release', async () => {
    const pool = fakePool();
    assert.equal(await withTransaction(pool, async () => 'ok'), 'ok');
    assert.deepEqual(pool.log, ['1:begin', '1:commit', '1:release']);
  });

  test('error de negocio: rollback, release y se relanza sin reintentar', async () => {
    const pool = fakePool();
    await assert.rejects(withTransaction(pool, async () => { throw new Error('sin stock'); }), /sin stock/);
    assert.deepEqual(pool.log, ['1:begin', '1:rollback', '1:release']);
  });

  test('deadlock: reintenta UNA vez con otra conexión y termina bien', async () => {
    const pool = fakePool();
    let intentos = 0;
    const r = await withTransaction(pool, async () => {
      intentos += 1;
      if (intentos === 1) throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });
      return 'segundo intento';
    });
    assert.equal(r, 'segundo intento');
    assert.deepEqual(pool.log, ['1:begin', '1:rollback', '1:release', '2:begin', '2:commit', '2:release']);
  });

  test('espera de bloqueo agotada: NO se reintenta (duplicaría la espera del webhook)', async () => {
    const pool = fakePool();
    const timeout = () => { throw Object.assign(new Error('lock wait'), { code: 'ER_LOCK_WAIT_TIMEOUT' }); };
    await assert.rejects(withTransaction(pool, async () => timeout()), { code: 'ER_LOCK_WAIT_TIMEOUT' });
    assert.deepEqual(pool.log, ['1:begin', '1:rollback', '1:release']);
  });

  test('deadlock repetido: se rinde tras el reintento y libera ambas conexiones', async () => {
    const pool = fakePool();
    const deadlock = () => { throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' }); };
    await assert.rejects(withTransaction(pool, async () => deadlock()), { code: 'ER_LOCK_DEADLOCK' });
    assert.equal(pool.log.filter((l) => l.endsWith('release')).length, 2);
  });
});
