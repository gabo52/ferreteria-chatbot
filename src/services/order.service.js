import { formatPEN } from '../utils/money.js';
import { tokenize } from './product-matching.js';

/**
 * Servicio de pedidos.
 *  - Parte 1 (módulo 5a): reconocer productos y consultar precio y disponibilidad.
 *  - Parte 2 (módulo 5b): borrador, confirmación y registro con transacción.
 *
 * MySQL es la única fuente de verdad de precios y stock: el modelo nunca los envía.
 *
 * @param {object} deps
 * @param {ReturnType<import('../adapters/mysql/products.repository.js').createProductsRepository>} deps.productsRepo
 */
export function createOrderService({ productsRepo }) {
  /**
   * Identifica a qué producto se refiere el cliente.
   * @returns {Promise<
   *   { estado: 'encontrado', producto: object } |
   *   { estado: 'ambiguo', candidatos: object[] } |
   *   { estado: 'no_encontrado', alternativas: object[] }
   * >}
   */
  async function resolveProduct(nombre) {
    // 1) Nombre exacto: el modelo suele repetir el nombre que le dimos antes.
    const exact = await productsRepo.findByExactName(String(nombre ?? '').trim());
    if (exact.length === 1) return { estado: 'encontrado', producto: exact[0] };

    // 2) Todas las palabras importantes deben aparecer en el nombre o los sinónimos.
    const { required } = tokenize(nombre);
    const matches = await productsRepo.findByAllTokens(required);
    if (matches.length === 1) return { estado: 'encontrado', producto: matches[0] };
    if (matches.length > 1) return { estado: 'ambiguo', candidatos: matches };

    // 3) Nada: alternativas parecidas por nombre, para ofrecerlas con naturalidad.
    return { estado: 'no_encontrado', alternativas: await productsRepo.findAlternatives(required) };
  }

  /** Vista de un producto para el modelo: nombre, unidad y precio formateado; sin stock. */
  const vista = (p) => ({ producto: p.nombre, unidad: p.unidad, precio: formatPEN(p.precioCentimos) });

  /**
   * Precio y disponibilidad de una lista de productos (herramienta consultar_productos).
   * La cantidad exacta en stock SOLO se revela si no alcanza para lo pedido.
   *
   * @param {{ nombre: string, cantidad: number|null }[]} items
   */
  async function consultarProductos(items) {
    return Promise.all(
      items.map(async ({ nombre, cantidad }) => {
        const resultado = await resolveProduct(nombre);

        if (resultado.estado === 'no_encontrado') {
          return {
            consulta: nombre,
            estado: 'no_encontrado',
            alternativas: resultado.alternativas.map((p) => p.nombre),
          };
        }
        if (resultado.estado === 'ambiguo') {
          return {
            consulta: nombre,
            estado: 'ambiguo',
            opciones: resultado.candidatos.map((p) => ({ ...vista(p), disponible: p.stock > 0 })),
          };
        }

        const { producto } = resultado;
        const pedido = cantidad ?? null;
        const base = { consulta: nombre, ...vista(producto), cantidad_solicitada: pedido };

        if (producto.stock === 0) return { ...base, estado: 'agotado' };
        if (pedido !== null && pedido > producto.stock) {
          return { ...base, estado: 'stock_insuficiente', cantidad_disponible: producto.stock };
        }
        return {
          ...base,
          estado: 'disponible',
          ...(pedido !== null ? { subtotal: formatPEN(producto.precioCentimos * pedido) } : {}),
        };
      }),
    );
  }

  return { resolveProduct, consultarProductos };
}
