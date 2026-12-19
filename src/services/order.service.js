import { randomUUID } from 'node:crypto';
import { formatPEN } from '../utils/money.js';
import { tokenize } from './product-matching.js';
import { LIMITS, buildResumen, buildResumenPreliminar, diffCliente, isExpired, mergeItems, sameItems, validateCliente } from './order-rules.js';

/**
 * Rechazo de negocio DENTRO de la transacción: al lanzarse provoca ROLLBACK, y luego
 * se convierte en { ok: false, motivo } para el modelo (no es un error HTTP).
 */
class OrderRejection extends Error {
  constructor(motivo, detalle) {
    super(motivo);
    this.motivo = motivo;
    this.detalle = detalle;
  }
}

/** ¿Cantidad válida para una línea de pedido? */
const isValidQuantity = (n) => Number.isInteger(n) && n >= 1 && n <= LIMITS.maxQuantity;

/**
 * Servicio de pedidos.
 *  - consultarProductos: reconocer productos, precio y disponibilidad (solo lectura).
 *  - prepararPedido: valida y guarda un BORRADOR con el resumen armado por el código.
 *  - registrarPedido: confirma el borrador en UNA transacción.
 *
 * MySQL es la única fuente de verdad de precios y stock: el modelo nunca los envía.
 * Los nombres públicos van en español porque reflejan las herramientas del modelo.
 *
 * @param {object} deps
 * @param {object} deps.productsRepo   repositorio de productos sobre el pool (lecturas)
 * @param {object} deps.usersRepo      repositorio de usuarios sobre el pool (borrador)
 * @param {(work: (tx: {users, products, orders}) => Promise) => Promise} deps.runInTransaction
 *        ver adapters/mysql/transaction.js
 * @param {number} [deps.draftTtlMinutes=30]
 * @param {() => Date} [deps.clock]    inyectable para probar el vencimiento
 * @param {() => string} [deps.newId]
 */
export function createOrderService({
  productsRepo,
  usersRepo,
  runInTransaction,
  draftTtlMinutes = 30,
  clock = () => new Date(),
  newId = randomUUID,
}) {
  /**
   * Identifica a qué producto se refiere el cliente.
   * @param {string} nombre
   * @param {object} [repo]  el del pool o el de una transacción
   * @returns {Promise<
   *   { estado: 'encontrado', producto: object } |
   *   { estado: 'ambiguo', candidatos: object[] } |
   *   { estado: 'no_encontrado', alternativas: object[] }
   * >}
   */
  async function resolveProduct(nombre, repo = productsRepo) {
    // 1) Nombre exacto: el modelo suele repetir el nombre que le dimos antes.
    const exact = await repo.findByExactName(String(nombre ?? '').trim());
    if (exact.length === 1) return { estado: 'encontrado', producto: exact[0] };

    // 2) Todas las palabras importantes deben aparecer en el nombre o los sinónimos.
    const { required } = tokenize(nombre);
    const matches = await repo.findByAllTokens(required);
    if (matches.length === 1) return { estado: 'encontrado', producto: matches[0] };
    if (matches.length > 1) return { estado: 'ambiguo', candidatos: matches };

    // 3) Nada: alternativas parecidas por nombre, para ofrecerlas con naturalidad.
    return { estado: 'no_encontrado', alternativas: await repo.findAlternatives(required) };
  }

  /** Producto visto por el modelo: nombre, unidad y precio formateado; nunca el stock. */
  const toView = (p) => ({ producto: p.nombre, unidad: p.unidad, precio: formatPEN(p.precioCentimos) });

  /**
   * Herramienta consultar_productos: precio y disponibilidad de varios productos.
   * La cantidad exacta en stock SOLO se revela si no alcanza para lo pedido.
   * @param {{ nombre: string, cantidad: number|null }[]} items
   */
  async function consultarProductos(items) {
    return (await evaluarItems(items)).map((r) => r.view);
  }

  /**
   * Lo que recibe el MODELO de la herramienta consultar_productos: el estado de cada
   * producto y, si ya no queda ninguna decisión pendiente, el resumen preliminar del
   * pedido calculado por el código (el examen pide mostrarlo ANTES de pedir los datos).
   * @returns {Promise<{ productos: object[], resumen_preliminar: string|null }>}
   */
  async function consultarProductosConResumen(items) {
    const evaluados = await evaluarItems(items);
    const pendiente = evaluados.some(({ view }) =>
      ['ambiguo', 'stock_insuficiente', 'cantidad_invalida'].includes(view.estado) ||
      (view.estado === 'disponible' && view.cantidad_solicitada === null),
    );
    const lineas = evaluados.map((r) => r.linea).filter(Boolean);
    return {
      productos: evaluados.map((r) => r.view),
      resumen_preliminar: !pendiente && lineas.length ? buildResumenPreliminar(lineas) : null,
    };
  }

  /**
   * Evalúa cada línea pedida. view = lo que ve el modelo; linea = datos en céntimos de los
   * productos disponibles con cantidad (para el resumen preliminar), o null.
   */
  async function evaluarItems(items) {
    const list = Array.isArray(items) ? items.slice(0, LIMITS.maxLines) : [];
    return Promise.all(
      list.map(async (item) => {
        const { nombre, cantidad = null } = item ?? {};
        const only = (view) => ({ view, linea: null });
        if (cantidad !== null && !isValidQuantity(cantidad)) {
          return only({ consulta: nombre, estado: 'cantidad_invalida', problema: `entero entre 1 y ${LIMITS.maxQuantity}` });
        }

        const resultado = await resolveProduct(nombre);
        if (resultado.estado === 'no_encontrado') {
          return only({ consulta: nombre, estado: 'no_encontrado', alternativas: resultado.alternativas.map((p) => p.nombre) });
        }
        if (resultado.estado === 'ambiguo') {
          return only({
            consulta: nombre,
            estado: 'ambiguo',
            opciones: resultado.candidatos.map((p) => ({ ...toView(p), disponible: p.stock > 0 })),
          });
        }

        const { producto } = resultado;
        const base = { consulta: nombre, ...toView(producto), cantidad_solicitada: cantidad };
        if (producto.stock === 0) return only({ ...base, estado: 'agotado' });
        if (cantidad !== null && cantidad > producto.stock) {
          return only({ ...base, estado: 'stock_insuficiente', cantidad_disponible: producto.stock });
        }
        if (cantidad === null) return only({ ...base, estado: 'disponible' });
        const subtotalCentimos = producto.precioCentimos * cantidad;
        return {
          view: { ...base, estado: 'disponible', subtotal: formatPEN(subtotalCentimos) },
          linea: {
            nombre: producto.nombre,
            unidad: producto.unidad,
            cantidad,
            precio_centimos: producto.precioCentimos,
            subtotal_centimos: subtotalCentimos,
          },
        };
      }),
    );
  }

  /**
   * Resuelve cada línea pedida a un producto concreto. Devuelve los problemas por
   * línea (falta nombre, cantidad inválida, no encontrado, ambiguo) sin lanzar.
   */
  async function resolveLines(productos, repo = productsRepo) {
    const lineas = [];
    const errores = [];
    if (!Array.isArray(productos) || productos.length === 0 || productos.length > LIMITS.maxLines) {
      return { lineas, errores: [{ campo: 'productos', problema: `entre 1 y ${LIMITS.maxLines} productos` }] };
    }
    for (const item of productos) {
      const { nombre, cantidad } = item ?? {};
      if (typeof nombre !== 'string' || !nombre.trim()) {
        errores.push({ campo: 'producto', problema: 'falta el nombre del producto' });
        continue;
      }
      if (!isValidQuantity(cantidad)) {
        errores.push({ campo: 'cantidad', producto: nombre, problema: `debe ser un entero entre 1 y ${LIMITS.maxQuantity}` });
        continue;
      }
      const r = await resolveProduct(nombre, repo);
      if (r.estado === 'encontrado') lineas.push({ producto: r.producto, cantidad });
      else if (r.estado === 'ambiguo') {
        errores.push({ campo: 'producto', producto: nombre, problema: 'ambiguo', opciones: r.candidatos.map((p) => p.nombre) });
      } else {
        errores.push({ campo: 'producto', producto: nombre, problema: 'no_encontrado' });
      }
    }
    return { lineas, errores };
  }

  /** Línea del borrador: todo en céntimos, con el precio leído de MySQL. */
  const toDraftItem = ({ producto, cantidad }) => ({
    product_id: producto.id,
    sku: producto.sku,
    nombre: producto.nombre,
    unidad: producto.unidad,
    cantidad,
    precio_centimos: producto.precioCentimos,
    subtotal_centimos: producto.precioCentimos * cantidad,
  });

  /**
   * Herramienta preparar_pedido: valida todo, calcula con precios de MySQL y guarda
   * el BORRADOR (vence en draftTtlMinutes). No descuenta stock ni toca el perfil del
   * cliente. Si algo falla devuelve TODOS los problemas y no toca el borrador anterior.
   */
  async function prepararPedido({ userId, cliente, productos }) {
    const { cliente: datos, errores: erroresCliente } = validateCliente(cliente);
    const { lineas, errores: erroresProductos } = await resolveLines(productos);
    const errores = [...erroresCliente, ...erroresProductos];

    const merged = mergeItems(lineas);
    for (const { producto, cantidad } of merged) {
      if (cantidad > LIMITS.maxQuantity) {
        errores.push({ campo: 'cantidad', producto: producto.nombre, problema: `máximo ${LIMITS.maxQuantity} por producto` });
      } else if (producto.stock === 0) {
        errores.push({ campo: 'producto', producto: producto.nombre, problema: 'agotado' });
      } else if (cantidad > producto.stock) {
        errores.push({
          campo: 'cantidad',
          producto: producto.nombre,
          problema: 'stock_insuficiente',
          cantidad_disponible: producto.stock,
        });
      }
    }
    if (errores.length) return { ok: false, errores };

    const items = merged.map(toDraftItem);
    const ahora = clock();
    const totalCentimos = items.reduce((suma, i) => suma + i.subtotal_centimos, 0);
    const borrador = {
      draft_id: newId(),
      items,
      total_centimos: totalCentimos,
      cliente: datos,
      created_at: ahora.toISOString(),
      expires_at: new Date(ahora.getTime() + draftTtlMinutes * 60_000).toISOString(),
      resumen_msg_id: null,
    };
    await usersRepo.saveDraft(userId, borrador);

    return {
      ok: true,
      draft_id: borrador.draft_id,
      resumen_texto: buildResumen({ items, totalCentimos, cliente: datos }),
      total: formatPEN(totalCentimos),
      vence_en_minutos: draftTtlMinutes,
    };
  }

  /**
   * Lo llama el servicio de chat (módulo 7) cuando el mensaje del bot que contiene el
   * resumen quedó guardado (y, en Messenger, entregado). Sin esto, registrarPedido
   * rechaza: el cliente no vio el resumen. Solo marca si el borrador sigue siendo ese.
   */
  async function marcarResumenMostrado(userId, draftId, messageId) {
    return usersRepo.markSummaryShown(userId, draftId, messageId);
  }

  /** Lo que el cliente vio en el resumen, para que el modelo pueda reenviarlo exacto. */
  const resumenParaModelo = (borrador) => ({
    cliente: borrador.cliente,
    productos: borrador.items.map((i) => ({ nombre: i.nombre, cantidad: i.cantidad })),
  });

  /**
   * Herramienta registrar_pedido. Todo ocurre en UNA transacción:
   *  1. bloquea la fila del usuario (dos "sí" simultáneos quedan en fila)
   *  2. exige un borrador vigente cuyo resumen sea el ÚLTIMO mensaje del bot
   *  3. bloquea los productos del borrador (orden de id) y verifica activo, precio y stock
   *  4. exige que productos y datos enviados por el modelo coincidan con el borrador
   *  5. descuenta stock (condicional), crea el pedido, guarda los datos del cliente y
   *     borra el borrador
   * Se registran los datos DEL BORRADOR, nunca los que manda el modelo.
   *
   * Límite conocido: el paso 2 prueba que el resumen fue lo último que dijo el bot, no
   * que el cliente respondió "sí". Distinguir el "sí" de otra pregunta es tarea del
   * modelo (lo exige el prompt de sistema).
   *
   * @param {object} params
   * @param {number} params.userId                 lo aporta el servidor, NUNCA el modelo
   * @param {object} params.cliente                lo que el modelo dice que se confirmó
   * @param {object[]} params.productos            idem
   * @param {number|string|null} params.lastAssistantMessageId  id del último mensaje del
   *        bot ANTERIOR al mensaje actual del cliente (lo aporta el servicio de chat)
   */
  async function registrarPedido({ userId, cliente, productos, lastAssistantMessageId }) {
    try {
      return await runInTransaction(async (tx) => {
        const usuario = await tx.users.lockById(userId);
        const borrador = usuario?.pedido_en_curso;
        if (!borrador) throw new OrderRejection('NO_HAY_PEDIDO_PENDIENTE');

        if (isExpired(borrador, clock())) {
          await tx.users.clearDraft(userId); // se confirma con COMMIT: return, no throw
          return { ok: false, motivo: 'BORRADOR_VENCIDO' };
        }

        if (borrador.resumen_msg_id == null || Number(borrador.resumen_msg_id) !== Number(lastAssistantMessageId)) {
          throw new OrderRejection('CONFIRMACION_PENDIENTE');
        }

        // Primero el estado REAL de los productos del borrador (lecturas con bloqueo):
        // así un producto desactivado da PRODUCTO_NO_DISPONIBLE y no un "no coincide".
        const actuales = new Map(
          (await tx.products.lockForUpdate(borrador.items.map((i) => i.product_id))).map((p) => [p.id, p]),
        );
        for (const item of borrador.items) {
          const actual = actuales.get(item.product_id);
          if (!actual?.activo) throw new OrderRejection('PRODUCTO_NO_DISPONIBLE', { producto: item.nombre });
          if (actual.precioCentimos !== item.precio_centimos) {
            throw new OrderRejection('PRECIO_CAMBIO', {
              producto: item.nombre,
              antes: formatPEN(item.precio_centimos),
              ahora: formatPEN(actual.precioCentimos),
            });
          }
          if (actual.stock < item.cantidad) {
            throw new OrderRejection('STOCK_INSUFICIENTE', { producto: item.nombre, cantidad_disponible: actual.stock });
          }
        }

        // Después, lo que el modelo dice que el cliente confirmó debe ser ESE resumen.
        const { lineas, errores } = await resolveLines(productos, tx.products);
        const { cliente: datos, errores: erroresCliente } = validateCliente(cliente);
        const camposDistintos = [];
        if (errores.length || !sameItems(mergeItems(lineas).map(toDraftItem), borrador.items)) camposDistintos.push('productos');
        if (erroresCliente.length) camposDistintos.push(...erroresCliente.map((e) => e.campo));
        else camposDistintos.push(...diffCliente(datos, borrador.cliente));
        if (camposDistintos.length) {
          throw new OrderRejection('NO_COINCIDE_CON_RESUMEN', {
            campos_distintos: camposDistintos,
            resumen: resumenParaModelo(borrador),
          });
        }

        for (const item of [...borrador.items].sort((a, b) => a.product_id - b.product_id)) {
          if ((await tx.products.decrementStock(item.product_id, item.cantidad)) !== 1) {
            throw new OrderRejection('STOCK_INSUFICIENTE', { producto: item.nombre });
          }
        }
        const pedidoId = await tx.orders.insertOrder({
          userId,
          cliente: borrador.cliente,
          totalCentimos: borrador.total_centimos,
        });
        await tx.orders.insertItems(pedidoId, borrador.items);
        await tx.users.completeOrder(userId, borrador.cliente);

        return { ok: true, pedido_id: pedidoId, total: formatPEN(borrador.total_centimos) };
      });
    } catch (error) {
      if (error instanceof OrderRejection) {
        return { ok: false, motivo: error.motivo, ...(error.detalle ? { detalle: error.detalle } : {}) };
      }
      throw error;
    }
  }

  return { resolveProduct, consultarProductos, consultarProductosConResumen, prepararPedido, marcarResumenMostrado, registrarPedido };
}
