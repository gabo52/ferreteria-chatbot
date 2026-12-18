import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../../src/config/env.js';

/** Mínimo obligatorio para que la configuración sea válida. */
const baseEnv = (extra = {}) => ({
  API_KEY: 'a'.repeat(32),
  OPENAI_API_KEY: 'sk-test',
  QDRANT_URL: 'https://ejemplo.cloud.qdrant.io:6333',
  QDRANT_API_KEY: 'qdrant-test',
  MYSQL_USER: 'ferreteria',
  MYSQL_PASSWORD: 'secreto',
  ...extra,
});

const meta = {
  META_VERIFY_TOKEN: 'token-de-verificacion-123',
  META_APP_SECRET: 'app-secret',
  META_PAGE_ACCESS_TOKEN: 'page-token',
};

/** Devuelve el mensaje del ConfigError (falla el test si no se lanza). */
function errorDe(env) {
  try {
    loadConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError, 'debería ser ConfigError');
    return error.message;
  }
  assert.fail('se esperaba un ConfigError');
}

describe('loadConfig', () => {
  test('con el mínimo obligatorio aplica los valores por defecto', () => {
    const config = loadConfig(baseEnv());
    assert.equal(config.env, 'development');
    assert.equal(config.port, 3000);
    assert.equal(config.openai.model, 'gpt-6-luna');
    assert.equal(config.openai.reasoningEffort, 'none');
    assert.equal(config.openai.embeddingModel, 'text-embedding-3-small');
    assert.equal(config.qdrant.collection, 'ferreteria_kb');
    assert.equal(config.mysql.host, '127.0.0.1');
    assert.equal(config.mysql.port, 3306);
    assert.equal(config.meta.graphVersion, 'v27.0');
    assert.deepEqual(config.chat, { contextMessages: 12, maxToolCalls: 5, draftTtlMinutes: 30 });
  });

  test('convierte a número los valores que llegan como texto', () => {
    const config = loadConfig(baseEnv({ PORT: '8080', QDRANT_SCORE_THRESHOLD: '0.6' }));
    assert.equal(config.port, 8080);
    assert.equal(config.qdrant.scoreThreshold, 0.6);
  });

  test('trata los valores vacíos como ausentes y recorta espacios', () => {
    const config = loadConfig(baseEnv({ PORT: '', OPENAI_MODEL: '   ', OPENAI_API_KEY: ' sk-x ' }));
    assert.equal(config.port, 3000);
    assert.equal(config.openai.model, 'gpt-6-luna');
    assert.equal(config.openai.apiKey, 'sk-x');
  });

  test('lista TODAS las variables faltantes en un solo error', () => {
    const mensaje = errorDe({});
    for (const variable of ['API_KEY', 'OPENAI_API_KEY', 'QDRANT_URL', 'MYSQL_USER', 'MYSQL_PASSWORD']) {
      assert.match(mensaje, new RegExp(`${variable}: falta`), variable);
    }
  });

  test('nunca muestra el valor de un secreto en el mensaje de error', () => {
    const mensaje = errorDe(baseEnv({ API_KEY: 'mi-clave-super-secreta' }));
    assert.match(mensaje, /API_KEY: debe tener al menos 32 caracteres/);
    assert.doesNotMatch(mensaje, /mi-clave-super-secreta/);
  });

  test('rechaza valores inválidos', () => {
    assert.match(errorDe(baseEnv({ QDRANT_URL: 'no-es-url' })), /QDRANT_URL: debe ser una URL http\(s\) válida/);
    for (const url of ['javascript:alert(1)', 'ftp://ejemplo.io', 'mailto:a@b.pe']) {
      assert.match(errorDe(baseEnv({ QDRANT_URL: url })), /QDRANT_URL/, url);
    }
    assert.equal(loadConfig(baseEnv({ QDRANT_URL: 'http://localhost:6333' })).qdrant.url, 'http://localhost:6333');
    assert.match(errorDe(baseEnv({ OPENAI_REASONING_EFFORT: 'turbo' })), /OPENAI_REASONING_EFFORT/);
    assert.match(errorDe(baseEnv({ PORT: '99999' })), /PORT/);
    assert.match(errorDe(baseEnv({ MYSQL_DATABASE: 'ferre; DROP' })), /MYSQL_DATABASE/);
    assert.match(errorDe(baseEnv({ META_GRAPH_VERSION: '27' })), /META_GRAPH_VERSION/);
  });

  test('Qdrant local (localhost, 127.0.0.1, ::1) no necesita API key', () => {
    for (const url of ['http://localhost:6333', 'http://127.0.0.1:6333', 'http://[::1]:6333']) {
      const config = loadConfig(baseEnv({ QDRANT_URL: url, QDRANT_API_KEY: '' }));
      assert.equal(config.qdrant.apiKey, undefined, url);
    }
  });

  test('Qdrant remoto sin API key falla al arrancar', () => {
    const mensaje = errorDe(baseEnv({ QDRANT_API_KEY: '' }));
    assert.match(mensaje, /QDRANT_API_KEY: falta: es obligatoria para un Qdrant remoto/);
    // Un host que solo "parece" local no engaña al chequeo.
    assert.match(errorDe(baseEnv({ QDRANT_URL: 'https://localhost.evil.io:6333', QDRANT_API_KEY: '' })), /QDRANT_API_KEY/);
  });

  test('los mensajes de validación de zod salen en español', () => {
    const mensaje = errorDe(baseEnv({ PORT: '99999' }));
    assert.match(mensaje, /PORT: /);
    assert.doesNotMatch(mensaje, /Too big|expected/);
  });

  test('Messenger queda deshabilitado si no hay variables META_*', () => {
    assert.equal(loadConfig(baseEnv()).meta.enabled, false);
  });

  test('Messenger se habilita con las tres variables META_*', () => {
    const config = loadConfig(baseEnv(meta));
    assert.equal(config.meta.enabled, true);
    assert.equal(config.meta.appSecret, 'app-secret');
  });

  test('error si la configuración de Meta está a medias', () => {
    const mensaje = errorDe(baseEnv({ META_APP_SECRET: 'app-secret' }));
    assert.match(mensaje, /META_VERIFY_TOKEN: falta/);
    assert.match(mensaje, /META_PAGE_ACCESS_TOKEN: falta/);
  });

  test('la configuración es inmutable, también en los objetos anidados', () => {
    const config = loadConfig(baseEnv());
    assert.throws(() => {
      config.port = 1;
    }, TypeError);
    assert.throws(() => {
      config.openai.model = 'otro';
    }, TypeError);
  });

  test('ignora variables del sistema que no son del proyecto', () => {
    const config = loadConfig(baseEnv({ PATH: 'C:\\Windows', USERNAME: 'gabri' }));
    assert.equal(Object.hasOwn(config, 'PATH'), false);
  });
});
