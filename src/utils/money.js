/**
 * Dinero en CÉNTIMOS ENTEROS. Nunca se hacen cuentas con decimales de JavaScript:
 * 0.1 + 0.2 = 0.30000000000000004. MySQL entrega DECIMAL como texto ("28.50") y aquí
 * se convierte a entero (2850) sin pasar por un float.
 */

/**
 * "28.50" -> 2850, "9.9" -> 990, "189" -> 18900.
 * Rechaza negativos, más de 2 decimales y floats imprecisos: si llegan, es un bug.
 */
export function toCents(value) {
  const text = String(value).trim();
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw new TypeError(`Importe inválido: "${text}"`);
  return Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}

/** 2850 -> "28.50" (para guardar en MySQL como DECIMAL). */
export function fromCents(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new TypeError(`Céntimos inválidos: ${cents}`);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

const PEN = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' });

/**
 * 2850 -> "S/ 28.50" (para mostrar). La división es solo para formatear, no para calcular.
 * Intl separa "S/" con un espacio de no separación (U+00A0); se cambia por uno normal
 * para que el texto sea predecible para el modelo y los tests.
 */
export function formatPEN(cents) {
  fromCents(cents); // valida
  return PEN.format(cents / 100).replace(/\u00a0/g, ' ');
}
