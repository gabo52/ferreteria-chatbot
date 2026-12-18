/**
 * npm run kb:calibrate -> mide con datos el umbral de similitud (QDRANT_SCORE_THRESHOLD).
 *
 * - Consultas que DEBEN encontrar algo: parafraseos de clientes, cada una con el
 *   documento que debería salir primero (así también se mide si la búsqueda acierta).
 * - Consultas que NO deben encontrar nada: fuera del catálogo o del negocio. Incluye
 *   negativos "difíciles" del rubro ferretero (tubos de PVC, cerámicos).
 *
 * El umbral ideal queda entre el puntaje más bajo de las positivas y el más alto de
 * las negativas. Si se solapan, ningún umbral es perfecto y el script lo dice.
 */
import { createKbContext, describeError } from './context.js';

const POSITIVAS = [
  ['¿a qué hora abren?', 'faq:horarios-1'],
  ['¿abren los domingos?', 'faq:horarios-2'],
  ['¿puedo hacer un pedido en la noche?', 'faq:horarios-3'],
  ['¿puedo pagar con yape?', 'faq:servicios-3'],
  ['¿hacen delivery?', 'faq:servicios-2'],
  ['¿qué datos necesitan para tomar mi pedido?', 'faq:servicios-1'],
  ['¿para qué sirve la varilla de fierro?', 'faq:productos-1'],
  ['¿qué cemento me recomiendan para una losa?', 'faq:productos-2'],
  ['¿la pintura látex sirve para interiores?', 'faq:productos-3'],
  ['¿qué herramientas necesito para arreglos en casa?', 'faq:productos-4'],
  ['¿por qué conviene un foco led?', 'faq:productos-5'],
  ['¿tienen wincha?', 'producto:CIN-MET-5M'],
  ['¿venden taladros?', 'producto:TAL-PER-12-710W'],
  ['necesito guantes para trabajar con químicos', 'producto:GUA-NIT'],
  ['busco una llave para tubos', 'producto:LLA-STI-14'],
];

const NEGATIVAS = [
  '¿venden celulares?',
  '¿quién ganó el último mundial?',
  '¿tienen tubos de PVC?',
  '¿venden cerámicos para baño?',
  '¿cuál es el RUC de la empresa?',
  '¿tienen estacionamiento para clientes?',
  'dame una receta de ceviche',
  '¿alquilan andamios?',
];

const { llm, vectorStore } = createKbContext();
const keyOf = (payload) => (payload.tipo === 'faq' ? `faq:${payload.faq_id}` : `producto:${payload.sku}`);

try {
  const textos = [...POSITIVAS.map(([q]) => q), ...NEGATIVAS];
  const vectores = await llm.embed(textos);
  const top = await Promise.all(vectores.map((v) => vectorStore.search(v, { limit: 1 }).then((h) => h[0])));

  console.log('\nPOSITIVAS (deben encontrar el documento esperado)');
  let aciertos = 0;
  const puntajesPos = POSITIVAS.map(([q, esperado], i) => {
    const hit = top[i];
    const ok = keyOf(hit.payload) === esperado;
    if (ok) aciertos += 1;
    console.log(`  ${ok ? '✔' : '✖'} ${hit.score.toFixed(3)}  ${q}${ok ? '' : `  -> salió ${keyOf(hit.payload)}, se esperaba ${esperado}`}`);
    return hit.score;
  });

  console.log('\nNEGATIVAS (no deben encontrar nada relevante)');
  const puntajesNeg = NEGATIVAS.map((q, i) => {
    const hit = top[POSITIVAS.length + i];
    console.log(`  · ${hit.score.toFixed(3)}  ${q}  (más parecido: ${keyOf(hit.payload)})`);
    return hit.score;
  });

  /*
   * Criterio: los errores NO cuestan lo mismo.
   *  - Falso negativo (se pierde una respuesta válida): el bot dice "no cuento con la
   *    información" sobre algo que SÍ sabe. Grave.
   *  - Falso positivo (pasa un resultado irrelevante): el modelo lo descarta, porque el
   *    prompt le exige usar la frase de sin información si el resultado no responde la
   *    pregunta (segunda barrera; se mide en el eval del módulo 7).
   * Por eso: el umbral no puede superar la positiva más baja, y dentro de eso se centra
   * entre ella y la negativa más alta que quede por debajo (máximo margen a ambos lados).
   */
  const minPos = Math.min(...puntajesPos);
  const negativasDebajo = puntajesNeg.filter((s) => s < minPos);
  const inevitables = NEGATIVAS.filter((_, i) => puntajesNeg[i] >= minPos);
  const piso = negativasDebajo.length ? Math.max(...negativasDebajo) : 0;
  const sugerido = (piso + minPos) / 2;

  console.log(`\nAcierto del documento correcto: ${aciertos}/${POSITIVAS.length}`);
  console.log(`Positiva más baja: ${minPos.toFixed(3)} | negativa más alta por debajo de ella: ${piso.toFixed(3)}`);
  console.log(`\nUmbral sugerido: ${sugerido.toFixed(2)}  (margen de ±${((minPos - piso) / 2).toFixed(3)})`);
  console.log('  Criterio: no perder ninguna respuesta válida; lo irrelevante lo filtra el modelo.');
  if (inevitables.length) {
    console.log(`  ⚠ Negativas que igual superan el umbral (las debe descartar el prompt): ${inevitables.join(' | ')}`);
  }
  console.log('');
} catch (error) {
  console.error(`\nError: ${describeError(error)}\n`);
  process.exitCode = 1;
}
