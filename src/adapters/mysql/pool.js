import mysql from 'mysql2/promise';
import { isLocalHostname } from '../../utils/net.js';

/**
 * Opciones de UNA conexión a MySQL (función pura: se testea sin conectarse).
 * El pool las reutiliza; los scripts que usan una conexión simple también.
 *
 * - timezone 'Z': las fechas se guardan y leen en UTC; se pasan a hora de Lima solo al mostrarlas.
 * - decimalNumbers false: DECIMAL llega como texto exacto ("25.90"), nunca como float
 *   impreciso. Los repositorios lo convierten a céntimos enteros.
 * - charset utf8mb4_0900_ai_ci: tildes y emojis; comparaciones sin distinguir tildes
 *   ni mayúsculas ("tornillo" encuentra "Tornillo").
 * - Autenticación de MySQL 8 (caching_sha2_password): sin TLS, el cliente necesita la
 *   clave pública del servidor. Pedirla por la red permitiría a un intermediario
 *   suplantarla, así que solo se permite cuando MySQL está en esta misma máquina.
 *   Para un MySQL remoto se exige TLS verificando el certificado.
 */
export function buildConnectionOptions(cfg) {
  const security = isLocalHostname(cfg.host)
    ? { allowPublicKeyRetrieval: true }
    : { ssl: { rejectUnauthorized: true } };

  return {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    connectTimeout: 10_000,
    enableKeepAlive: true,
    charset: 'utf8mb4_0900_ai_ci',
    timezone: 'Z',
    decimalNumbers: false,
    ...security,
  };
}

/** Opciones del pool = opciones de conexión + tamaño y cola del pool. */
export function buildPoolOptions(cfg) {
  return {
    ...buildConnectionOptions(cfg),
    connectionLimit: cfg.poolSize,
    waitForConnections: true,
    queueLimit: 0,
  };
}

/** Sentencia que pone la sesión de MySQL en UTC (ver createMysqlPool). */
export const SET_UTC_SQL = "SET time_zone = '+00:00'";

/**
 * Crea el pool. Es perezoso: no se conecta hasta la primera consulta.
 *
 * timezone 'Z' solo le dice a mysql2 cómo convertir fechas en Node; NO cambia la zona
 * de la sesión de MySQL, que por defecto es la del sistema (Perú, UTC-5). Sin el
 * SET de abajo, NOW() y DEFAULT CURRENT_TIMESTAMP guardarían hora local y Node la
 * leería como UTC: 5 horas de desfase (detectado en la auditoría del módulo 2).
 * El SET se encola antes que cualquier consulta en esa conexión.
 */
export function createMysqlPool(cfg, { logger } = {}) {
  const pool = mysql.createPool(buildPoolOptions(cfg));
  pool.on('connection', (connection) => {
    connection.query(SET_UTC_SQL, (error) => {
      if (error) logger?.error({ message: error.message }, 'no se pudo fijar la zona horaria UTC en MySQL');
    });
  });
  return pool;
}

/**
 * Comprueba la conexión y devuelve datos útiles para el diagnóstico.
 * tzOffsetSeconds debe ser 0: diferencia entre la hora de la sesión y UTC.
 */
export async function pingMysql(pool) {
  const [rows] = await pool.query(
    `SELECT VERSION() AS version, DATABASE() AS db, @@character_set_database AS charset,
            TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS tzOffsetSeconds`,
  );
  return rows[0];
}
