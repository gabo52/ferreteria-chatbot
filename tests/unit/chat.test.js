/**
 * Servicio de chat, cola por cliente y saludo, con FAKES (sin MySQL ni OpenAI):
 * repositorios en memoria y un modelo con respuestas guionadas.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedQueue } from '../../src/utils/keyed-queue.js';
import { GREETING_MESSAGE, isOnlyGreeting } from '../../src/services/greeting.js';
import { EMPTY_REPLY, MAX_INPUT_CHARS, createChatService, orderConfirmedReply } from '../../src/services/chat.service.js';
import { FALLBACK_PHRASE, getSystemPrompt } from '../../src/prompts/index.js';
import { ValidationError } from '../../src/utils/errors.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// ---------- cola por cliente ----------

describe('createKeyedQueue', () => {
  test('misma clave: en orden y de a una; claves distintas: en paralelo', async () => {
    const queue = createKeyedQueue();
    const log = [];
    const tarea = (nombre, ms) => async () => {
      log.push(`inicio ${nombre}`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`fin ${nombre}`);
      return nombre;
    };
    const resultados = await Promise.all([
      queue.run('ana', tarea('a1', 20)),
      queue.run('ana', tarea('a2', 1)),
      queue.run('luis', tarea('l1', 1)),
    ]);
    assert.deepEqual(resultados, ['a1', 'a2', 'l1']);
    // a2 empieza recién cuando termina a1; l1 no espera a nadie
    assert.ok(log.indexOf('inicio a2') > log.indexOf('fin a1'));
    assert.ok(log.indexOf('inicio l1') < log.indexOf('fin a1'));
  });

  test('un error no bloquea las tareas siguientes de la misma clave', async () => {
    const queue = createKeyedQueue();
    const falla = queue.run('ana', async () => {
      throw new Error('boom');
    });
    const sigue = queue.run('ana', async () => 'ok');
    await assert.rejects(falla, /boom/);
    assert.equal(await sigue, 'ok');
  });

  test('libera la memoria al terminar y drain espera lo pendiente', async () => {
    const queue = createKeyedQueue();
    let terminado = false;
    queue.run('ana', async () => {
      await tick();
      terminado = true;
    });
    assert.equal(queue.size, 1);
    await queue.drain();
    assert.equal(terminado, true);
    await tick();
    assert.equal(queue.size, 0);
  });
});

// ---------- saludo ----------

describe('isOnlyGreeting', () => {
  test('reconoce saludos con signos, tildes, mayúsculas y emojis', () => {
    for (const t of ['hola', '¡Hola! 👋', 'HOLAAA', 'buenas', 'Buenas tardes', 'buenos días', 'hola, qué tal?', 'holi', 'alo', 'hola buenas noches']) {
      assert.equal(isOnlyGreeting(t), true, t);
    }
  });

  test('un saludo con una consulta NO es solo un saludo', () => {
    for (const t of ['hola, ¿tienen cemento?', 'hola quiero 2 bolsas', 'buenas, a qué hora abren', 'holanda', '', '   ', '👋', null]) {
      assert.equal(isOnlyGreeting(t), false, String(t));
    }
  });

  test('el prompt avisa al modelo del MISMO saludo que envía el código', () => {
    assert.ok(getSystemPrompt().includes(GREETING_MESSAGE));
  });
});

// ---------- servicio de chat ----------

/** Repositorios en memoria con el mismo contrato que los de MySQL. */
function fakeRepos() {
  const users = [];
  const messages = [];
  const pendientes = [];
  let nextMsgId = 1;
  return {
    data: { users, messages, pendientes },
    users: {
      async findOrCreateByPsid(psid, canal) {
        let user = users.find((u) => u.psid === psid);
        if (user) return { user, isNew: false };
        user = { id: users.length + 1, psid, canal, pedido_en_curso: null };
        users.push(user);
        return { user, isNew: true };
      },
      async findById(id) {
        return users.find((u) => u.id === id) ?? null;
      },
    },
    messages: {
      async addUserMessage(userId, contenido, mid) {
        if (mid && messages.some((m) => m.mid === mid)) return { id: null, duplicate: true };
        const id = nextMsgId++;
        messages.push({ id, userId, rol: 'user', contenido, mid });
        return { id, duplicate: false };
      },
      async addAssistantMessage(userId, contenido, toolTrace) {
        const id = nextMsgId++;
        messages.push({ id, userId, rol: 'assistant', contenido, toolTrace, enviado: null });
        return id;
      },
      async markSent(id, ok) {
        messages.find((m) => m.id === id).enviado = ok ? 1 : 0;
      },
      async recentForContext(userId, beforeId, limit) {
        return messages
          .filter((m) => m.userId === userId && m.id < beforeId && m.enviado !== 0)
          .slice(-limit)
          .map((m) => ({ role: m.rol, content: m.contenido }));
      },
      async lastDeliveredAssistantId(userId, beforeId) {
        const m = messages.filter((x) => x.userId === userId && x.id < beforeId && x.rol === 'assistant' && x.enviado === 1).at(-1);
        return m?.id ?? null;
      },
    },
    orders: { findLastByUser: async () => null },
    products: { listActiveNames: async () => ['Cemento Portland Tipo I (Bolsa 42.5 kg)'] },
    pendingQuestions: {
      async add(userId, pregunta) {
        pendientes.push({ userId, pregunta });
      },
    },
  };
}

/** Modelo guionado: cada llamada devuelve el siguiente mensaje y guarda lo que recibió. */
function fakeLlm(guion) {
  const llamadas = [];
  return {
    llamadas,
    async chat(args) {
      llamadas.push({ ...args, messages: [...args.messages] }); // copia: el ciclo sigue agregando mensajes
      const siguiente = guion.shift();
      if (siguiente instanceof Error) throw siguiente;
      return { message: siguiente ?? { content: 'ok' }, usage: { prompt_tokens: 10, completion_tokens: 5 } };
    },
  };
}

const texto = (content) => ({ content });
const llamaHerramienta = (name, args) => ({
  content: null,
  tool_calls: [{ id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});

function crearServicio({ guion = [], executeTool, repos = fakeRepos() } = {}) {
  const llm = fakeLlm(guion);
  const marcados = [];
  const ejecutadas = [];
  const service = createChatService({
    repos,
    orderService: {
      async marcarResumenMostrado(userId, draftId, messageId) {
        marcados.push({ userId, draftId, messageId });
        return true;
      },
    },
    llm,
    tools: [],
    executeTool:
      executeTool ??
      (async (name, rawArgs, ctx) => {
        ejecutadas.push({ name, ctx });
        return { name, ok: true, ms: 1, result: { ok: true } };
      }),
    chatConfig: { contextMessages: 12, maxToolCalls: 5 },
    now: () => new Date('2026-12-18T15:00:00Z'),
  });
  return { service, llm, repos, marcados, ejecutadas };
}

const RESUMEN = 'Resumen de tu pedido:\n• 2 focos\nTotal: S/ 15.80';
const preparaOk = async (name, rawArgs, ctx) => ({
  name,
  ok: true,
  ms: 1,
  result: { ok: true, draft_id: 'd-1', resumen_texto: RESUMEN },
});

describe('chat.service: saludo inicial (lo decide la base de datos)', () => {
  test('cliente nuevo que solo saluda: el saludo fijo y NO se llama al modelo', async () => {
    const { service, llm } = crearServicio();
    const r = await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '¡Hola! 👋' });
    assert.equal(r.isNew, true);
    assert.deepEqual(r.replies.map((x) => x.text), [GREETING_MESSAGE]);
    assert.equal(llm.llamadas.length, 0);
  });

  test('cliente nuevo con una pregunta: saludo fijo + respuesta del modelo, en ese orden', async () => {
    const { service } = crearServicio({ guion: [texto('Atendemos de 8 a 6.')] });
    const r = await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'hola, ¿a qué hora abren?' });
    assert.deepEqual(r.replies.map((x) => x.text), [GREETING_MESSAGE, 'Atendemos de 8 a 6.']);
  });

  test('cliente que vuelve: sin saludo fijo aunque escriba "hola"', async () => {
    const { service } = crearServicio({ guion: [texto('¡Hola de nuevo!')] });
    await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'hola' });
    const r = await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'hola' });
    assert.equal(r.isNew, false);
    assert.deepEqual(r.replies.map((x) => x.text), ['¡Hola de nuevo!']);
  });
});

describe('chat.service: contexto que recibe el modelo', () => {
  test('prompt + contexto + historial previo + mensaje actual; ctx del servidor para las herramientas', async () => {
    const { service, llm, ejecutadas } = crearServicio({
      guion: [texto('Atendemos de 8 a 6.'), llamaHerramienta('buscar_informacion', { consulta: 'delivery' }), texto('Sí, hay delivery.')],
    });
    await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'hola, ¿horario?' });
    await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '¿hacen delivery?' });

    const { messages } = llm.llamadas[1];
    assert.equal(messages[0].role, 'system');
    assert.ok(messages[0].content.includes('# Rol'));
    assert.match(messages[1].content, /# Contexto de esta conversación/);
    assert.match(messages[1].content, /Cemento Portland/);
    assert.deepEqual(
      messages.slice(2).map((m) => `${m.role}: ${m.content}`),
      ['user: hola, ¿horario?', `assistant: ${GREETING_MESSAGE}`, 'assistant: Atendemos de 8 a 6.', 'user: ¿hacen delivery?'],
    );
    // userId y el último mensaje entregado salen del servidor, no del modelo
    assert.equal(ejecutadas[0].ctx.userId, 1);
    assert.equal(ejecutadas[0].ctx.lastAssistantMessageId, 3);
  });

  test('las respuestas que NO llegaron al cliente no entran al historial', async () => {
    const { service, llm } = crearServicio({ guion: [texto('respuesta perdida'), texto('segunda')] });
    await service.handleIncoming({ psid: '123', canal: 'messenger', text: 'hola, ¿horario?', send: async () => false });
    await service.handleIncoming({ psid: '123', canal: 'messenger', text: '¿sigues ahí?' });
    const historial = llm.llamadas[1].messages.slice(2).map((m) => m.content);
    assert.equal(historial.includes('respuesta perdida'), false);
    assert.equal(historial.includes(GREETING_MESSAGE), false);
  });

  test(`el mensaje se recorta a ${MAX_INPUT_CHARS} caracteres y uno vacío se rechaza`, async () => {
    const { service, llm, repos } = crearServicio({ guion: [texto('ok')] });
    await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: `  ${'a'.repeat(1500)}  ` });
    assert.equal(llm.llamadas[0].messages.at(-1).content.length, MAX_INPUT_CHARS);
    assert.equal(repos.data.messages[0].contenido.length, MAX_INPUT_CHARS);
    await assert.rejects(service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '   ' }), ValidationError);
  });
});

describe('chat.service: duplicados y entrega', () => {
  test('el mismo mid de Messenger se procesa una sola vez', async () => {
    const { service, llm } = crearServicio({ guion: [texto('Atendemos de 8 a 6.')] });
    await service.handleIncoming({ psid: '123', canal: 'messenger', text: 'hola, ¿horario?', mid: 'm.1' });
    const r = await service.handleIncoming({ psid: '123', canal: 'messenger', text: 'hola, ¿horario?', mid: 'm.1' });
    assert.equal(r.duplicate, true);
    assert.equal(r.replies.length, 0);
    assert.equal(llm.llamadas.length, 1);
  });

  test('si el envío falla (o lanza), queda enviado = 0 y no se cae el turno', async () => {
    const { service, repos } = crearServicio({ guion: [texto('Atendemos de 8 a 6.')] });
    const r = await service.handleIncoming({
      psid: '123',
      canal: 'messenger',
      text: 'hola, ¿horario?',
      send: async () => {
        throw new Error('Send API caída');
      },
    });
    assert.deepEqual(r.replies.map((x) => x.delivered), [false, false]);
    assert.deepEqual(repos.data.messages.filter((m) => m.rol === 'assistant').map((m) => m.enviado), [0, 0]);
  });

  test('las herramientas usadas se guardan con la respuesta (args como objeto)', async () => {
    const { service, repos } = crearServicio({
      guion: [llamaHerramienta('buscar_informacion', { consulta: 'horario' }), texto('De 8 a 6.')],
    });
    await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '¿horario?' });
    const respuesta = repos.data.messages.at(-1);
    assert.deepEqual(respuesta.toolTrace.map((t) => [t.name, t.args]), [['buscar_informacion', { consulta: 'horario' }]]);
  });

  test('si el modelo responde vacío, el cliente recibe un mensaje útil', async () => {
    const { service } = crearServicio({ guion: [texto('   ')] });
    const r = await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '¿horario?' });
    assert.equal(r.replies.at(-1).text, EMPTY_REPLY);
  });

  test('un error del modelo se propaga (cada canal decide qué responder)', async () => {
    const { service } = crearServicio({ guion: [new Error('OpenAI caído')] });
    await assert.rejects(service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '¿horario?' }), /OpenAI caído/);
  });

  test('si el modelo falla DESPUÉS de registrar el pedido, el cliente igual recibe su número real', async () => {
    const { service, repos } = crearServicio({
      guion: [llamaHerramienta('registrar_pedido', {}), new Error('OpenAI caído')],
      executeTool: async (name) => ({ name, ok: true, ms: 1, result: { ok: true, pedido_id: 15, total: 'S/ 15.80' } }),
    });
    const r = await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'sí, confirmo' });
    assert.equal(r.replies.at(-1).text, orderConfirmedReply({ pedido_id: 15, total: 'S/ 15.80' }));
    assert.match(r.replies.at(-1).text, /pedido número 15 .* S\/ 15\.80/);
    assert.equal(repos.data.messages.at(-1).toolTrace[0].name, 'registrar_pedido');
  });

  test('si falla tras un registro RECHAZADO, el error se propaga (no se inventa un pedido)', async () => {
    const { service } = crearServicio({
      guion: [llamaHerramienta('registrar_pedido', {}), new Error('OpenAI caído')],
      executeTool: async (name) => ({ name, ok: false, ms: 1, result: { ok: false, motivo: 'CONFIRMACION_PENDIENTE' } }),
    });
    await assert.rejects(service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'sí' }), /OpenAI caído/);
  });
});

describe('chat.service: respuestas fijas (adjuntos de Messenger)', () => {
  test('pasan por la cola y el historial, con saludo si es nuevo, sin llamar al modelo', async () => {
    const { service, llm, repos } = crearServicio();
    const r = await service.handleIncoming({ psid: '123', canal: 'messenger', text: '[adjunto]', mid: 'm.1', fixedReply: 'Solo leo texto.' });
    assert.deepEqual(r.replies.map((x) => x.text), [GREETING_MESSAGE, 'Solo leo texto.']);
    assert.equal(llm.llamadas.length, 0);
    assert.deepEqual(repos.data.messages.map((m) => [m.rol, m.contenido]), [
      ['user', '[adjunto]'],
      ['assistant', GREETING_MESSAGE],
      ['assistant', 'Solo leo texto.'],
    ]);
  });

  test('un adjunto reenviado por Meta (mismo mid) se responde una sola vez', async () => {
    const { service } = crearServicio();
    const args = { psid: '123', canal: 'messenger', text: '[adjunto]', mid: 'm.1', fixedReply: 'Solo leo texto.' };
    await service.handleIncoming(args);
    const r = await service.handleIncoming(args);
    assert.equal(r.duplicate, true);
    assert.equal(r.replies.length, 0);
  });
});

describe('chat.service: fallos al anotar la entrega', () => {
  test('si markSent falla DESPUÉS de entregar, el turno no falla (no habrá disculpa duplicada)', async () => {
    const repos = fakeRepos();
    repos.messages.markSent = async () => {
      throw new Error('MySQL caído');
    };
    const { service } = crearServicio({ repos, guion: [texto('El taladro cuesta S/ 200.')] });
    const r = await service.handleIncoming({ psid: '123', canal: 'messenger', text: '¿precio del taladro?' });
    assert.equal(r.replies.at(-1).text, 'El taladro cuesta S/ 200.');
    assert.equal(r.replies.at(-1).delivered, true);
  });
});

describe('chat.service: resumen del pedido y preguntas pendientes', () => {
  test('el resumen ENTREGADO se marca con el id real del mensaje que lo mostró', async () => {
    const { service, marcados, repos } = crearServicio({
      guion: [llamaHerramienta('preparar_pedido', {}), texto('Aquí tienes tu pedido.')],
      executeTool: preparaOk,
    });
    const r = await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'quiero 2 focos' });
    const respuesta = r.replies.at(-1);
    assert.ok(respuesta.text.includes(RESUMEN), 'ensureSummary agregó el resumen oficial');
    assert.deepEqual(marcados, [{ userId: 1, draftId: 'd-1', messageId: respuesta.id }]);
    assert.equal(repos.data.messages.find((m) => m.id === respuesta.id).enviado, 1);
  });

  test('si el resumen NO llegó al cliente, no se marca (no podrá confirmarlo a ciegas)', async () => {
    const { service, marcados } = crearServicio({
      guion: [llamaHerramienta('preparar_pedido', {}), texto('Aquí tienes tu pedido.')],
      executeTool: preparaOk,
    });
    await service.handleIncoming({ psid: '123', canal: 'messenger', text: 'quiero 2 focos', send: async () => false });
    assert.equal(marcados.length, 0);
  });

  test('si falla un registro posterior a la entrega, el turno no se convierte en error', async () => {
    const repos = fakeRepos();
    repos.pendingQuestions.add = async () => {
      throw new Error('MySQL caído');
    };
    const { service } = crearServicio({ repos, guion: [texto(FALLBACK_PHRASE)] });
    const r = await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '¿tienen estacionamiento?' });
    assert.equal(r.replies.at(-1).text, FALLBACK_PHRASE);
  });

  test('la frase de "sin información" guarda la pregunta ORIGINAL del cliente', async () => {
    const { service, repos } = crearServicio({ guion: [texto(`Sí, hay delivery. ${FALLBACK_PHRASE}`)] });
    await service.handleIncoming({ psid: 'api:ana', canal: 'api', text: '¿cuánto cuesta el delivery?' });
    assert.deepEqual(repos.data.pendientes, [{ userId: 1, pregunta: '¿cuánto cuesta el delivery?' }]);
  });

  test('dos mensajes simultáneos del mismo cliente: el segundo ve la respuesta del primero', async () => {
    const { service, llm } = crearServicio({ guion: [texto('primera'), texto('segunda')] });
    await Promise.all([
      service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'uno' }),
      service.handleIncoming({ psid: 'api:ana', canal: 'api', text: 'dos' }),
    ]);
    const historial = llm.llamadas[1].messages.slice(2).map((m) => m.content);
    assert.ok(historial.includes('primera'), JSON.stringify(historial));
  });
});
