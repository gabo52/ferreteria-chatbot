import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../../src/utils/logger.js';

/** Logger que escribe en memoria para poder inspeccionar las líneas. */
function capturar(level = 'info') {
  const lineas = [];
  const logger = createLogger({ level, destination: { write: (s) => lineas.push(JSON.parse(s)) } });
  return { logger, lineas };
}

describe('logger', () => {
  test('escribe JSON con nivel, mensaje, servicio y hora ISO', () => {
    const { logger, lineas } = capturar();
    logger.info({ pedidoId: 7 }, 'pedido registrado');
    assert.equal(lineas.length, 1);
    const [linea] = lineas;
    assert.equal(linea.msg, 'pedido registrado');
    assert.equal(linea.level, 30);
    assert.equal(linea.service, 'ferreteria-chatbot');
    assert.equal(linea.pedidoId, 7);
    assert.match(linea.time, /^\d{4}-\d{2}-\d{2}T/);
  });

  test('oculta credenciales en las cabeceras', () => {
    const { logger, lineas } = capturar();
    logger.info({
      req: {
        headers: {
          'x-api-key': 'clave-secreta',
          'x-hub-signature-256': 'sha256=abc',
          'user-agent': 'curl',
        },
      },
    });
    const { headers } = lineas[0].req;
    assert.equal(headers['x-api-key'], '[REDACTADO]');
    assert.equal(headers['x-hub-signature-256'], '[REDACTADO]');
    assert.equal(headers['user-agent'], 'curl');
  });

  test('oculta datos personales en 0, 1 y 2 niveles de anidación', () => {
    const { logger, lineas } = capturar();
    logger.info({
      celular: '987654321',
      cliente: { nombre: 'Ana', celular: '987654321', direccion: 'Av. Lima 123' },
      args: { cliente: { nombre: 'Ana', direccion: 'Av. Lima 123' } },
      mensaje: { texto: 'mi dirección es Av. Lima 123' },
    });
    const [l] = lineas;
    assert.equal(l.celular, '[REDACTADO]');
    assert.equal(l.cliente.nombre, '[REDACTADO]');
    assert.equal(l.cliente.celular, '[REDACTADO]');
    assert.equal(l.cliente.direccion, '[REDACTADO]');
    assert.equal(l.args.cliente.nombre, '[REDACTADO]');
    assert.equal(l.args.cliente.direccion, '[REDACTADO]');
    assert.equal(l.mensaje.texto, '[REDACTADO]');
    assert.doesNotMatch(JSON.stringify(l), /987654321|Lima 123|Ana/);
  });

  test('oculta datos personales a 3 niveles (forma de los argumentos de herramientas)', () => {
    const { logger, lineas } = capturar();
    logger.info({ toolCall: { args: { cliente: { nombre: 'Ana', celular: '987654321' } } } });
    const { cliente } = lineas[0].toolCall.args;
    assert.equal(cliente.celular, '[REDACTADO]');
    assert.equal(cliente.nombre, '[REDACTADO]');
  });

  test('oculta la consulta SQL que mysql2 adjunta a sus errores (lleva los valores del cliente)', () => {
    const { logger, lineas } = capturar();
    const sql = "INSERT INTO pending_questions (user_id, pregunta) VALUES (1, 'mi celular es 987654321')";
    const err = Object.assign(new Error('Lock wait timeout exceeded'), { code: 'ER_LOCK_WAIT_TIMEOUT', sql });
    logger.error({ err }, 'fallo');
    logger.error({ err: new Error('envoltorio', { cause: err }) }, 'fallo envuelto');
    const texto = JSON.stringify(lineas);
    assert.equal(texto.includes('987654321'), false, texto);
    assert.equal(lineas[0].err.code, 'ER_LOCK_WAIT_TIMEOUT', 'el código del error se conserva para depurar');
    assert.equal(lineas[0].err.sql, '[REDACTADO]');
  });

  test('NO oculta el nombre de un producto (se necesita para depurar)', () => {
    const { logger, lineas } = capturar();
    logger.info({ producto: { nombre: 'Martillo de uña' } });
    assert.equal(lineas[0].producto.nombre, 'Martillo de uña');
  });

  test('respeta el nivel: "silent" no escribe nada y "warn" ignora info', () => {
    const silencioso = capturar('silent');
    silencioso.logger.error('no debería salir');
    assert.equal(silencioso.lineas.length, 0);

    const warn = capturar('warn');
    warn.logger.info('ignorado');
    warn.logger.warn('visible');
    assert.deepEqual(warn.lineas.map((l) => l.msg), ['visible']);
  });
});
