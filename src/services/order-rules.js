import { formatPEN } from '../utils/money.js';
import { normalizePeruMobile } from '../utils/phone.js';
import { normalize } from './product-matching.js';

/**
 * Reglas puras del pedido (sin base de datos): validación de datos del cliente,
 * agrupación de productos, comparación con el borrador y texto del resumen.
 *
 * Convención de nombres del proyecto: identificadores internos en inglés; los que
 * reflejan datos o herramientas del dominio (cliente, pedido, borrador, campos de la
 * BD, consultarProductos...) en español, igual que el negocio y las tablas.
 */

// maxQuantity es un tope técnico contra números absurdos; el límite real lo pone el stock.
export const LIMITS = Object.freeze({ maxLines: 20, maxQuantity: 10_000 });

const collapseSpaces = (text) => String(text ?? '').trim().replace(/\s+/g, ' ');

/**
 * Valida y normaliza los datos de entrega. Devuelve TODOS los problemas a la vez,
 * cada uno con su campo, para que el bot pida solo lo que falta.
 * La FAQ del examen pide "nombre completo": se exigen al menos nombre y apellido.
 * Acepta null/undefined sin lanzar (el modelo puede omitir el objeto).
 */
export function validateCliente(input) {
  const data = input ?? {};
  const nombre = collapseSpaces(data.nombre);
  const direccion = collapseSpaces(data.direccion);
  const celular = normalizePeruMobile(data.celular);
  const errores = [];

  const palabras = nombre.split(' ').filter((p) => /\p{L}{2,}/u.test(p));
  if (palabras.length < 2 || nombre.length > 120) {
    errores.push({ campo: 'nombre', problema: 'se necesita el nombre completo (nombre y apellido)' });
  }
  if (!celular) {
    errores.push({ campo: 'celular', problema: 'debe ser un celular peruano de 9 dígitos que empiece con 9' });
  }
  if (direccion.length < 5 || direccion.length > 255 || !/\p{L}/u.test(direccion)) {
    errores.push({ campo: 'direccion', problema: 'se necesita una dirección de entrega completa' });
  }
  return { cliente: { nombre, celular, direccion }, errores };
}

/**
 * Junta líneas del mismo producto: [cemento x2, cemento x1] -> [cemento x3].
 * Conserva el orden en que aparecieron.
 * @param {{ producto: { id: number }, cantidad: number }[]} lineas
 */
export function mergeItems(lineas) {
  const porId = new Map();
  for (const { producto, cantidad } of lineas) {
    const actual = porId.get(producto.id);
    porId.set(producto.id, { producto, cantidad: (actual?.cantidad ?? 0) + cantidad });
  }
  return [...porId.values()];
}

/** Mapa product_id -> cantidad, para comparar pedidos sin importar el orden. */
const cantidadesPorProducto = (items) => new Map(items.map((i) => [i.product_id, i.cantidad]));

/** ¿Los mismos productos con las mismas cantidades? */
export function sameItems(a, b) {
  const ma = cantidadesPorProducto(a);
  const mb = cantidadesPorProducto(b);
  return ma.size === mb.size && [...ma].every(([id, cantidad]) => mb.get(id) === cantidad);
}

/** Texto comparable: sin mayúsculas, tildes, puntuación ni espacios extra. */
const comparable = (text) => collapseSpaces(normalize(text).replace(/[.,;:#°º\-]/g, ' '));

/**
 * Campos de entrega que difieren (vacío = coinciden). "Av. Lima 123, Surco" y
 * "av lima 123 surco" coinciden; "Av. Lima 124" no. Se compara la dirección (no solo
 * el celular) para detectar "sí, pero envíalo a otra dirección": ese cambio exige
 * preparar un resumen nuevo.
 * @returns {string[]}
 */
export function diffCliente(a, b) {
  const campos = [];
  if (comparable(a.nombre) !== comparable(b.nombre)) campos.push('nombre');
  if (a.celular !== b.celular) campos.push('celular');
  if (comparable(a.direccion) !== comparable(b.direccion)) campos.push('direccion');
  return campos;
}

const PLURALES = { unidad: 'unidades', 'galón': 'galones', par: 'pares' };

/** 1 bolsa, 3 bolsas, 2 galones, 5 unidades. */
export function pluralUnidad(unidad, cantidad) {
  if (cantidad === 1) return unidad;
  if (PLURALES[unidad]) return PLURALES[unidad];
  return /[aeiou]$/i.test(unidad) ? `${unidad}s` : `${unidad}es`;
}

/**
 * Texto del resumen, armado por el CÓDIGO (el modelo nunca hace cuentas).
 * Texto plano: Messenger no interpreta markdown.
 */
export function buildResumen({ items, totalCentimos, cliente }) {
  const lineas = items.map(
    (i) =>
      `• ${i.cantidad} ${pluralUnidad(i.unidad, i.cantidad)} de ${i.nombre}: ` +
      `${formatPEN(i.precio_centimos)} c/u = ${formatPEN(i.subtotal_centimos)}`,
  );
  return [
    'Resumen de tu pedido:',
    ...lineas,
    `Total: ${formatPEN(totalCentimos)}`,
    `Entrega: ${cliente.nombre} · celular ${cliente.celular} · ${cliente.direccion}`,
  ].join('\n');
}

/**
 * Resumen PRELIMINAR (antes de pedir los datos de entrega): productos disponibles,
 * cantidades, subtotales y total, calculados por el código. No se puede confirmar: el
 * pedido se confirma con el resumen final de preparar_pedido, que incluye la entrega.
 */
export function buildResumenPreliminar(lineas) {
  const total = lineas.reduce((sum, l) => sum + l.subtotal_centimos, 0);
  return [
    'Resumen de tu pedido:',
    ...lineas.map(
      (i) =>
        `• ${i.cantidad} ${pluralUnidad(i.unidad, i.cantidad)} de ${i.nombre}: ` +
        `${formatPEN(i.precio_centimos)} c/u = ${formatPEN(i.subtotal_centimos)}`,
    ),
    `Total: ${formatPEN(total)}`,
  ].join('\n');
}

/** ¿El borrador ya venció? Una fecha ausente o inválida cuenta como vencida. */
export function isExpired(borrador, ahora) {
  return !(new Date(borrador?.expires_at).getTime() > ahora.getTime());
}

/**
 * Pedido pendiente para el ciclo del modelo: vigente y con su resumen ya mostrado en un
 * turno anterior. Su resumen_texto es idéntico al que devolvió preparar_pedido (mismo
 * buildResumen con los mismos datos). null si no hay borrador, venció o nunca se mostró.
 */
export function pendingSummary(borrador, ahora) {
  if (!borrador || borrador.resumen_msg_id == null || isExpired(borrador, ahora)) return null;
  return {
    draft_id: borrador.draft_id,
    resumen_texto: buildResumen({ items: borrador.items, totalCentimos: borrador.total_centimos, cliente: borrador.cliente }),
  };
}
