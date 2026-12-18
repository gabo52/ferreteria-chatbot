/**
 * npm run kb:search -- "¿a qué hora abren?"
 * Muestra qué encuentra la búsqueda semántica y con qué puntaje (para probar a mano).
 */
import { createKbContext, describeError } from './context.js';

const consulta = process.argv.slice(2).join(' ').trim();
if (!consulta) {
  console.error('Uso: npm run kb:search -- "tu pregunta"');
  process.exit(1);
}

const { config, llm, vectorStore } = createKbContext();
const threshold = config.qdrant.scoreThreshold;

try {
  const [vector] = await llm.embed(consulta);
  const hits = await vectorStore.search(vector, { limit: 5 });
  console.log(`\nConsulta: "${consulta}"   (umbral ${threshold})\n`);
  for (const { score, payload } of hits) {
    const marca = score >= threshold ? '✔' : '·';
    const titulo = payload.tipo === 'faq' ? payload.pregunta : payload.nombre;
    console.log(`  ${marca} ${score.toFixed(3)}  [${payload.tipo}] ${titulo}`);
  }
  const relevantes = hits.filter((hit) => hit.score >= threshold).length;
  console.log(relevantes ? `\n${relevantes} resultado(s) relevante(s).\n` : '\nNinguno supera el umbral: el bot diría que no tiene la información.\n');
} catch (error) {
  console.error(`\nError: ${describeError(error)}\n`);
  process.exitCode = 1;
}
