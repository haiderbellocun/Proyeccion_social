// Conexión PostgreSQL de la API de integración: pool PROPIO (no el del piloto), sesiones de solo lectura y verificación defensiva del rol.
import pkg from "pg";
import { PREFIJOS_SINTETICOS_POR_OMISION, motivoBaseNoPermitida } from "./config.js";

const { Pool } = pkg;

/** Pool dedicado. Cada conexión queda en modo solo lectura y con tiempo máximo por sentencia, además de lo que imponga el propio rol. */
export function crearPool(db) {
  const pool = new Pool({
    host: db.host,
    port: db.port,
    database: db.database,
    user: db.user,
    password: db.password,
    ssl: db.ssl,
    max: db.max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: "proysocial-integraciones",
    options: `-c default_transaction_read_only=on -c statement_timeout=${Number(db.statementTimeoutMs) || 30000} -c idle_in_transaction_session_timeout=60000`,
  });
  pool.on("error", (error) => console.error(JSON.stringify({ evento: "integracion_pool_error", mensaje: String(error?.message || error).slice(0, 200) })));
  return pool;
}

const PRIVILEGIOS_ESCRITURA = ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];

/**
 * Comprueba que el rol conectado NO pueda escribir. Devuelve la lista de problemas (vacía = apto). El servidor no arranca si hay alguno.
 *   · no es superusuario, no crea roles ni bases, no omite RLS, no es replicación;
 *   · sin INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER en ninguna tabla ni vista del esquema public (incluye lo heredado de roles y PUBLIC);
 *   · sin CREATE en el esquema public ni en la base; no es dueño de ningún objeto;
 *   · no pertenece a ningún otro rol (evita SET ROLE hacia un rol con escritura);
 *   · no puede ejecutar funciones SECURITY DEFINER del esquema public (las de invocador corren con sus propios permisos de solo lectura);
 *   · la sesión es de solo lectura;
 *   · las columnas del documento de identidad (fase30) existen y son legibles;
 *   · current_database() es EXACTAMENTE la base esperada, es de ProySocial (prefijo proysocial_) y su tipo corresponde al entorno:
 *     «institucional» nunca usa bases sintéticas; «sintetico» solo las usa y, además, TODOS sus documentos deben llevar un prefijo ficticio
 *     (00999, TST…): si aparece un documento que podría ser real, el modo piloto no arranca.
 */
export async function verificarRolSoloLectura(pool, { entorno, baseEsperada, prefijosSinteticos = PREFIJOS_SINTETICOS_POR_OMISION }) {
  const problemas = [];
  const q = async (sql, params) => (await pool.query(sql, params)).rows;
  const [info] = await q(`
    SELECT current_database() AS base, current_user AS rol, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolreplication,
           current_setting('transaction_read_only') AS solo_lectura
    FROM pg_roles r WHERE r.rolname = current_user`);
  if (info.rolsuper) problemas.push("El rol es superusuario.");
  if (info.rolcreaterole || info.rolcreatedb) problemas.push("El rol puede crear roles o bases.");
  if (info.rolbypassrls || info.rolreplication) problemas.push("El rol omite RLS o es de replicación.");
  if (info.solo_lectura !== "on") problemas.push("La sesión no es de solo lectura.");

  const escritura = await q(
    `SELECT c.relname, p.priv FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN unnest($1::text[]) AS p(priv)
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') AND has_table_privilege(current_user, c.oid, p.priv)
     LIMIT 5`,
    [PRIVILEGIOS_ESCRITURA]
  );
  if (escritura.length) problemas.push(`El rol tiene privilegios de escritura (p. ej. ${escritura.map((r) => `${r.priv} ${r.relname}`).join(", ")}).`);

  const columnasEscritura = await q(
    `SELECT a.attrelid::regclass::text AS tabla, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
       AND (has_column_privilege(current_user, a.attrelid, a.attnum, 'INSERT') OR has_column_privilege(current_user, a.attrelid, a.attnum, 'UPDATE'))
     LIMIT 3`
  );
  if (columnasEscritura.length) problemas.push("El rol tiene INSERT/UPDATE sobre columnas.");

  const [esquema] = await q(`SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS crear_esquema, has_database_privilege(current_user, current_database(), 'CREATE') AS crear_base`);
  if (esquema.crear_esquema || esquema.crear_base) problemas.push("El rol puede crear objetos (CREATE en el esquema public o en la base).");

  const [duenio] = await q(`SELECT COUNT(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)`);
  if (duenio.n > 0) problemas.push("El rol es dueño de objetos del esquema public.");

  const miembros = await q(`SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)`);
  if (miembros.length) problemas.push(`El rol pertenece a otros roles (${miembros.map((r) => r.rolname).join(", ")}).`);

  const definer = await q(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege(current_user, p.oid, 'EXECUTE') LIMIT 3`);
  if (definer.length) problemas.push(`El rol puede ejecutar funciones SECURITY DEFINER (${definer.map((r) => r.proname).join(", ")}).`);

  const [doc] = await q(`SELECT has_column_privilege(current_user, 'usuarios', 'numero_documento', 'SELECT') AS num, has_column_privilege(current_user, 'usuarios', 'tipo_documento', 'SELECT') AS tipo`).catch(() => [{ num: false, tipo: false }]);
  if (!doc.num || !doc.tipo) problemas.push("No existen o no son legibles usuarios.tipo_documento / usuarios.numero_documento (migración fase30 y GRANT de integración).");

  if (!baseEsperada) problemas.push("Falta la base esperada (INTEGRACION_BASE_ESPERADA).");
  else if (info.base !== baseEsperada) problemas.push(`La conexión llegó a la base «${info.base}», no a la esperada «${baseEsperada}».`);
  const motivo = motivoBaseNoPermitida(entorno, info.base);
  if (motivo) problemas.push(motivo);
  if (entorno === "sintetico" && doc.num && doc.tipo) {
    // Solo se cuentan: ningún valor sale de PostgreSQL.
    const [s] = await q(
      `SELECT COUNT(*)::int AS n FROM usuarios WHERE numero_documento IS NOT NULL AND NOT (numero_documento LIKE ANY($1::text[]))`,
      [prefijosSinteticos.map((p) => `${p}%`)]
    );
    if (s.n > 0) problemas.push(`Modo sintético: ${s.n} documento(s) no tienen un prefijo ficticio (${prefijosSinteticos.join(", ")}). La base no puede tratarse como sintética.`);
  }
  return { problemas, base: info.base, rol: info.rol };
}

/**
 * ¿Existe una tabla del esquema public legible por el rol? (fase28/fase29 se aplican con compuerta). Cuenta tanto el SELECT de tabla como el
 * SELECT por columna (docente_responsables y docente_grupo_matriz se otorgan por columna).
 */
export async function tablaLegible(pool, tabla) {
  const r = await pool.query(`SELECT to_regclass($1) IS NOT NULL AND has_any_column_privilege(current_user, to_regclass($1), 'SELECT') AS ok`, [`public.${tabla}`]);
  return r.rows[0]?.ok === true;
}
