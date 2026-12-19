-- Esquema de la ferretería (MySQL 8.0.19+).
-- Se ejecuta con: npm run db:setup  (idempotente: CREATE TABLE IF NOT EXISTS).
--
-- Reglas que impone la propia base de datos, aunque el código falle:
--   * stock >= 0 y precio > 0
--   * subtotal = precio_unitario * cantidad en cada línea de pedido
--   * celular peruano: 9 dígitos empezando en 9
--   * users.psid único  -> la BD decide si un cliente es nuevo (saludo inicial)
--   * messages.mid único -> un mensaje de Messenger no se procesa dos veces
--   * claves foráneas    -> no hay pedidos ni mensajes huérfanos
--
-- Fechas en UTC (la sesión fija time_zone = '+00:00'). Dinero en DECIMAL, nunca FLOAT.

CREATE TABLE IF NOT EXISTS users (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  psid            VARCHAR(80)  NOT NULL COMMENT 'PSID de Messenger o api:<id> para /api/chat',
  canal           ENUM('messenger', 'api') NOT NULL,
  nombre          VARCHAR(120) NULL,
  celular         CHAR(9)      NULL,
  direccion       VARCHAR(255) NULL,
  pedido_en_curso JSON         NULL COMMENT 'Borrador del pedido pendiente de confirmación',
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_psid (psid),
  CONSTRAINT chk_users_celular CHECK (celular IS NULL OR celular REGEXP '^9[0-9]{8}$')
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS products (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sku            VARCHAR(32)   NOT NULL,
  nombre         VARCHAR(150)  NOT NULL,
  descripcion    VARCHAR(500)  NOT NULL,
  unidad         VARCHAR(20)   NOT NULL COMMENT 'bolsa, caja, galón, unidad...',
  palabras_clave VARCHAR(500)  NOT NULL DEFAULT '' COMMENT 'Sinónimos para encontrar el producto',
  precio         DECIMAL(10,2) NOT NULL,
  stock          INT           NOT NULL,
  activo         TINYINT(1)    NOT NULL DEFAULT 1,
  created_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_products_sku (sku),
  CONSTRAINT chk_products_stock  CHECK (stock >= 0),
  CONSTRAINT chk_products_precio CHECK (precio > 0)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS orders (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id        INT UNSIGNED  NOT NULL,
  nombre_cliente VARCHAR(120)  NOT NULL,
  celular        CHAR(9)       NOT NULL,
  direccion      VARCHAR(255)  NOT NULL,
  total          DECIMAL(10,2) NOT NULL,
  estado         ENUM('registrado', 'en_preparacion', 'entregado', 'cancelado') NOT NULL DEFAULT 'registrado',
  created_at     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_orders_user (user_id, created_at),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT chk_orders_total   CHECK (total > 0),
  CONSTRAINT chk_orders_celular CHECK (celular REGEXP '^9[0-9]{8}$')
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS order_items (
  order_id        INT UNSIGNED  NOT NULL,
  product_id      INT UNSIGNED  NOT NULL,
  cantidad        INT UNSIGNED  NOT NULL,
  precio_unitario DECIMAL(10,2) NOT NULL COMMENT 'Precio al momento de la compra',
  subtotal        DECIMAL(10,2) NOT NULL,
  PRIMARY KEY (order_id, product_id),
  KEY idx_order_items_product (product_id),
  CONSTRAINT fk_order_items_order   FOREIGN KEY (order_id)   REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT fk_order_items_product FOREIGN KEY (product_id) REFERENCES products (id),
  CONSTRAINT chk_order_items_cantidad CHECK (cantidad > 0),
  CONSTRAINT chk_order_items_subtotal CHECK (subtotal = precio_unitario * cantidad)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS messages (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  rol        ENUM('user', 'assistant') NOT NULL,
  contenido  TEXT         NOT NULL,
  tool_trace JSON         NULL COMMENT 'Herramientas usadas en el turno (depuración; no se reenvía al modelo)',
  mid        VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL COMMENT 'ID del mensaje de Messenger (evita duplicados; distingue mayúsculas)',
  enviado    TINYINT(1)   NULL COMMENT 'Solo assistant: si la Send API lo entregó',
  created_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_messages_mid (mid),
  KEY idx_messages_user (user_id, id),
  CONSTRAINT fk_messages_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS pending_questions (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED  NOT NULL,
  pregunta   VARCHAR(1000) NOT NULL COMMENT 'Consulta que el bot no pudo responder',
  resuelta   TINYINT(1)    NOT NULL DEFAULT 0,
  created_at DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_pending_questions_resuelta (resuelta, created_at),
  CONSTRAINT fk_pending_questions_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_0900_ai_ci;
