/**
 * Normaliza un celular peruano a 9 dígitos.
 *   "+51 987 654 321" -> "987654321"
 *   "51987654321"     -> "987654321"
 *   "987-654-321"     -> "987654321"
 *   "887654321"       -> null  (los celulares en Perú empiezan con 9)
 *
 * Misma regla que el CHECK de la base de datos; se aplica antes para poder decirle
 * al cliente exactamente qué dato corregir.
 */
export function normalizePeruMobile(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let digits = String(input).replace(/[\s\-().]/g, '');
  if (digits.startsWith('+51')) digits = digits.slice(3);
  else if (digits.length === 11 && digits.startsWith('51')) digits = digits.slice(2);
  return /^9\d{8}$/.test(digits) ? digits : null;
}
