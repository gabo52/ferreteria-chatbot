/**
 * Convierte lo que pidió el cliente ("2 bolsas de cemento") en palabras buscables.
 * Función pura: se testea sin base de datos.
 *
 *  - required: TODAS deben aparecer en el nombre o los sinónimos del producto.
 *  - optional: palabras de unidad ("bolsa", "caja", "galón"); no se exigen, así
 *    "bolsa de clavos" encuentra los clavos aunque vengan en caja.
 *
 * La búsqueda posterior (LIKE con colación utf8mb4_0900_ai_ci) ya ignora tildes y
 * mayúsculas; aquí también se quitan para que los stems sean consistentes.
 */

const STOPWORDS = new Set([
  'a', 'al', 'de', 'del', 'el', 'la', 'las', 'lo', 'los', 'un', 'una', 'unos', 'unas',
  'para', 'con', 'sin', 'por', 'y', 'o', 'en', 'x', 'mi', 'me', 'que', 'otro', 'otra',
  'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'docena',
]);

/** Ya en forma reducida (sin tilde, singular). */
const UNIT_WORDS = new Set([
  'unidad', 'pieza', 'bolsa', 'saco', 'caja', 'paquete', 'galon', 'lata', 'litro', 'par', 'kilo', 'kg', 'metro', 'rollo',
]);

/**
 * ¿Es una palabra de unidad? Se compara la palabra original Y su forma sin plural:
 * stem('paquetes') da 'paquet' (no 'paquete'), y sin esto "2 paquetes de clavos"
 * exigía la palabra "paquet" y no encontraba los clavos.
 */
function isUnitWord(word, token) {
  return UNIT_WORDS.has(token) || UNIT_WORDS.has(word) || (word.endsWith('s') && UNIT_WORDS.has(word.slice(0, -1)));
}

/** Minúsculas, sin tildes, comillas tipográficas como separador. */
export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
}

/**
 * Plural -> forma buscable. Como la búsqueda es por "contiene", basta con que el
 * resultado sea un prefijo de la palabra del catálogo: "guantes" -> "guant".
 * Las palabras con dígitos ("1/2", "12w", "42.5") no se tocan.
 */
export function stem(word) {
  if (/\d/.test(word)) return word;
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

/** Palabras útiles: 3+ letras, o 2+ caracteres si llevan dígitos ("14"); un "2" suelto no. */
function isUseful(word) {
  return word.length >= 3 || (word.length >= 2 && /\d/.test(word));
}

/**
 * @param {string} text
 * @returns {{ required: string[], optional: string[] }}
 */
export function tokenize(text) {
  const words = normalize(text)
    .split(/[^a-z0-9/.]+/)
    .map((w) => w.replace(/^[./]+|[./]+$/g, ''))
    .filter(Boolean);

  const required = new Set();
  const optional = new Set();
  for (const word of words) {
    if (STOPWORDS.has(word)) continue;
    const token = stem(word);
    if (!isUseful(token)) continue;
    (isUnitWord(word, token) ? optional : required).add(token);
  }
  return { required: [...required], optional: [...optional] };
}
