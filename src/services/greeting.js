/**
 * Saludo inicial del examen: "Debe iniciar con 'Hola, ¿en qué puedo ayudarte hoy?' cuando
 * es la primera vez que habla con un cliente". QUIÉN es nuevo lo decide la base de datos
 * (users.findOrCreateByPsid); este módulo solo define el texto y reconoce si el
 * primer mensaje es ÚNICAMENTE un saludo (en ese caso no hace falta llamar al modelo).
 */
export const GREETING_MESSAGE = 'Hola, ¿en qué puedo ayudarte hoy?';

/** Palabras de saludo (sin tildes, en minúsculas). Se aceptan letras alargadas: "holaaa". */
const GREETING_WORD = String.raw`(?:h?o+l+a+s?|holi+s?|buen[oa]s?|dias|tardes|noches|hey|hi|hello|alo+|saludos|que\s+tal|como\s+estas?|buen\s+dia)`;
const ONLY_GREETING = new RegExp(`^${GREETING_WORD}(?:\\s+${GREETING_WORD})*$`);

/**
 * ¿El texto es solo un saludo? Ignora mayúsculas, tildes, signos y emojis.
 * "¡Hola! 👋", "buenas tardes", "holaaa, qué tal" -> true
 * "hola, ¿tienen cemento?", "hola quiero un taladro" -> false
 */
export function isOnlyGreeting(text) {
  const normalized = String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // tildes
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ') // signos, números y emojis
    .replace(/\s+/g, ' ')
    .trim();
  return normalized !== '' && ONLY_GREETING.test(normalized);
}
