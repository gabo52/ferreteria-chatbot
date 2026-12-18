/**
 * Preguntas pendientes contra el MySQL REAL (npm run test:db).
 * Todo dentro de una transacción con ROLLBACK: no deja datos.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../../src/config/env.js';
import { createMysqlPool } from '../../src/adapters/mysql/pool.js';
import { createPendingQuestionsRepository } from '../../src/adapters/mysql/pending-questions.repository.js';

let pool;
let db;
let userId;

before(async () => {
  pool = createMysqlPool(getConfig().mysql);
  db = await pool.getConnection();
  await db.beginTransaction();
  const [r] = await db.query("INSERT INTO users (psid, canal) VALUES (?, 'api')", [`test:pq:${Date.now()}`]);
  userId = r.insertId;
});

after(async () => {
  await db?.rollback();
  db?.release();
  await pool?.end();
});

describe('pending_questions', () => {
  test('guarda la pregunta, recorta a 1000 caracteres e ignora vacías', async () => {
    const repo = createPendingQuestionsRepository(db);
    await repo.add(userId, '  ¿cuánto cuesta el delivery a Surco?  ');
    await repo.add(userId, 'x'.repeat(1500));
    await repo.add(userId, '   ');
    const [rows] = await db.query('SELECT pregunta, resuelta FROM pending_questions WHERE user_id = ? ORDER BY id', [userId]);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].pregunta, '¿cuánto cuesta el delivery a Surco?');
    assert.equal(rows[0].resuelta, 0);
    assert.equal(rows[1].pregunta.length, 1000);
  });
});
