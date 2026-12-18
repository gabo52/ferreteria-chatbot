/**
 * Herramientas que ve el modelo (formato Chat Completions, function calling).
 *
 * Modo estricto (strict: true): OpenAI garantiza que los argumentos cumplan el
 * esquema. Reglas del modo estricto: todo objeto lleva additionalProperties: false
 * y TODOS sus campos en required; un campo opcional se declara como ["tipo", "null"].
 *
 * Aun así, el servidor vuelve a validar con zod (handlers.js): el esquema ayuda al
 * modelo, pero no es una garantía para nuestro código.
 *
 * Diseño de seguridad: no existe ningún campo de precio, total, stock ni usuario.
 * El modelo no tiene dónde inyectarlos; precios y stock salen de MySQL y el usuario
 * lo aporta el servidor.
 */

const cliente = {
  type: 'object',
  description:
    'Datos de entrega que el cliente dio o aceptó en esta conversación (incluidos los de su pedido anterior si los aceptó). No inventar ni completar datos faltantes.',
  properties: {
    nombre: { type: 'string', description: 'Nombre y apellido del cliente.' },
    celular: { type: 'string', description: 'Celular tal como lo escribió el cliente.' },
    direccion: { type: 'string', description: 'Dirección de entrega completa.' },
  },
  required: ['nombre', 'celular', 'direccion'],
  additionalProperties: false,
};

const productosDelPedido = {
  type: 'array',
  description: 'Lista final de productos del pedido (uno por elemento).',
  items: {
    type: 'object',
    properties: {
      nombre: { type: 'string', description: 'Nombre del producto (preferir el nombre exacto devuelto por consultar_productos).' },
      cantidad: { type: 'integer', description: 'Cantidad pedida, entero mayor o igual a 1.' },
    },
    required: ['nombre', 'cantidad'],
    additionalProperties: false,
  },
};

const fn = (name, description, parameters) => ({
  type: 'function',
  function: { name, description, strict: true, parameters },
});

export const TOOL_DEFINITIONS = [
  fn(
    'buscar_informacion',
    'Busca en las preguntas frecuentes de la ferretería y en las descripciones de los productos ' +
      '(usos, recomendaciones, horarios, días de atención, delivery, métodos de pago, requisitos del pedido). ' +
      'Úsala ANTES de responder cualquier dato sobre la tienda. NO sirve para precios, stock ni disponibilidad: ' +
      'para eso usa consultar_productos.',
    {
      type: 'object',
      properties: {
        consulta: { type: 'string', description: 'La pregunta del cliente, reformulada de forma breve y completa.' },
      },
      required: ['consulta'],
      additionalProperties: false,
    },
  ),
  fn(
    'consultar_productos',
    'Consulta en la base de datos el precio y la disponibilidad REAL de uno o varios productos. ' +
      'Úsala siempre que el cliente pregunte por precio, stock o si "tienen" un producto, y antes de armar un pedido. ' +
      'Es la única fuente válida de precios y disponibilidad.',
    {
      type: 'object',
      properties: {
        productos: {
          type: 'array',
          description: 'Productos a consultar (uno por elemento).',
          items: {
            type: 'object',
            properties: {
              nombre: { type: 'string', description: 'Producto tal como lo nombra el cliente.' },
              cantidad: {
                type: ['integer', 'null'],
                description: 'Cantidad que el cliente quiere, o null si solo pregunta precio o disponibilidad.',
              },
            },
            required: ['nombre', 'cantidad'],
            additionalProperties: false,
          },
        },
      },
      required: ['productos'],
      additionalProperties: false,
    },
  ),
  fn(
    'preparar_pedido',
    'Valida el pedido y guarda un borrador con el resumen (productos, precios y total calculados por el sistema). ' +
      'Úsala cuando el cliente quiere comprar y ya dio nombre completo, celular, dirección y la lista final de productos. ' +
      'NO registra el pedido ni descuenta stock. Devuelve resumen_texto, que debes mostrar tal cual y luego pedir confirmación.',
    {
      type: 'object',
      properties: { cliente, productos: productosDelPedido },
      required: ['cliente', 'productos'],
      additionalProperties: false,
    },
  ),
  fn(
    'registrar_pedido',
    'Registra definitivamente el pedido y descuenta el stock. Úsala SOLO si tu mensaje anterior fue el resumen de ' +
      'preparar_pedido y el cliente lo confirmó explícitamente en su último mensaje. Envía los mismos productos y ' +
      'datos del resumen. Si el cliente cambió algo, vuelve a usar preparar_pedido.',
    {
      type: 'object',
      properties: { cliente, productos: productosDelPedido },
      required: ['cliente', 'productos'],
      additionalProperties: false,
    },
  ),
];

export const TOOL_NAMES = TOOL_DEFINITIONS.map((t) => t.function.name);
