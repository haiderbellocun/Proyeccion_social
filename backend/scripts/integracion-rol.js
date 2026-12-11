// Usuario PostgreSQL de SOLO LECTURA de la API de integración: creación segura, permisos, verificación y reversión.
//
// Por qué no `gcloud sql users create`: en Cloud SQL para PostgreSQL ese comando concede automáticamente el rol `cloudsqlsuperuser`
// (CREATEROLE, CREATEDB). La API se niega a arrancar con un rol así. Este script crea el rol por SQL, sin atributos de administración.
//
// La contraseña llega por la ENTRADA ESTÁNDAR (nunca por argumentos ni variables) y se transforma AQUÍ en un verificador
// SCRAM-SHA-256: al servidor solo viaja el verificador, de modo que la contraseña en claro no puede quedar en los registros de PostgreSQL.
//
// Conexión: variables PG* hacia 127.0.0.1 (Cloud SQL Auth Proxy) o localhost. Sin DATABASE_URL. Cada acción exige --confirmar-base igual a
// current_database() y un nombre de rol proysocial_integracion*. Sin --aplicar solo muestra el plan.
//
//   diagnostico  (cualquier usuario con lectura, p. ej. proysocial_migrator) SOLO LECTURA: versión, quién puede crear roles, fase30,
//                documentos sin prefijo ficticio (solo el conteo), conexiones, si el rol ya existe. No necesita --aplicar.
//   crear        (usuario con CREATEROLE, p. ej. postgres)       crea el rol LOGIN sin privilegios y fija sesiones de solo lectura
//   permisos     (dueño de las tablas, p. ej. proysocial_migrator) GRANT SELECT de integracion-grants.js (sin tocar otras bases)
//   verificar    (se conecta COMO el rol; contraseña por stdin)   misma verificación que hace la API al arrancar
//   rotar-clave  (usuario con CREATEROLE)                          nueva contraseña (verificador SCRAM)
//   revocar      (dueño de las tablas)                             REVOKE de todo lo otorgado (reversión, paso 1)
//   eliminar     (usuario con CREATEROLE)                          DROP ROLE (reversión, paso 2)
//
// Ejemplo (cmd de Windows, con el proxy en 127.0.0.1:55432):
//   gcloud secrets versions access latest --secret=proysocial-integracion-piloto-pg | node scripts/integracion-rol.js --accion=crear ^
//       --rol=proysocial_integracion_piloto --confirmar-base=proysocial_piloto --aplicar
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { BASE_PROYSOCIAL_RE, PREFIJOS_SINTETICOS_POR_OMISION } from "../src/integraciones/config.js";
import { verificarRolSoloLectura } from "../src/integraciones/db.js";
import { aplicarGrantsIntegracion, columnasFaltantes, revisarRol, sentenciasAjustesRol, sentenciasGrant, sentenciasRevocar } from "./integracion-grants.js";

export const ROL_RE = /^proysocial_integracion[a-z0-9_]{0,40}$/;
const CLAVE_RE = /^[A-Za-z0-9_\-+/=.~]{32,128}$/; // ASCII: SASLprep no la altera
const HOSTS_PERMITIDOS = ["127.0.0.1", "localhost", "::1"];
const LIMITE_CONEXIONES = 8;

/** Verificador SCRAM-SHA-256 en el formato que guarda PostgreSQL (RFC 5802 / 7677). */
export function verificadorScram(clave, { sal = crypto.randomBytes(16), iteraciones = 4096 } = {}) {
  if (!CLAVE_RE.test(clave)) throw new Error("La contraseña debe tener 32 a 128 caracteres ASCII sin espacios (genérela aleatoria).");
  const salada = crypto.pbkdf2Sync(Buffer.from(clave, "utf8"), sal, iteraciones, 32, "sha256");
  const hmac = (k, m) => crypto.createHmac("sha256", k).update(m).digest();
  const almacenada = crypto.createHash("sha256").update(hmac(salada, "Client Key")).digest();
  const servidor = hmac(salada, "Server Key");
  return `SCRAM-SHA-256$${iteraciones}:${sal.toString("base64")}$${almacenada.toString("base64")}:${servidor.toString("base64")}`;
}

const ident = (rol) => {
  if (!ROL_RE.test(rol)) throw new Error(`Rol no permitido: ${rol} (se exige proysocial_integracion…).`);
  return `"${rol}"`;
};

async function baseConfirmada(client, confirmar) {
  const base = (await client.query("SELECT current_database() AS d")).rows[0].d;
  if (!BASE_PROYSOCIAL_RE.test(base)) throw new Error(`La base conectada «${base}» no es de ProySocial.`);
  if (base !== confirmar) throw new Error(`La base conectada es «${base}», no «${confirmar}».`);
  return base;
}

/** Bases (además de la actual) a las que el rol podría conectarse por el permiso CONNECT de PUBLIC. Solo lee el catálogo compartido. */
async function otrasBasesConectables(client, rol) {
  return (await client.query(
    `SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND datname <> current_database()
       AND has_database_privilege($1, datname, 'CONNECT') ORDER BY datname`, [rol])).rows.map((r) => r.datname);
}

export async function planCrear(client, { rol, base }) {
  ident(rol);
  const existe = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [rol])).rowCount > 0;
  if (existe) throw new Error(`El rol ${rol} ya existe. Use --accion=rotar-clave o --accion=verificar.`);
  const [yo] = (await client.query("SELECT rolcreaterole, rolsuper FROM pg_roles WHERE rolname = current_user")).rows;
  if (!yo.rolcreaterole && !yo.rolsuper) throw new Error("El usuario conectado no tiene CREATEROLE (en Cloud SQL, use el usuario postgres).");
  return [
    `CREATE ROLE ${ident(rol)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT ${LIMITE_CONEXIONES} PASSWORD '<verificador SCRAM-SHA-256>'`,
    ...sentenciasAjustesRol({ rol, base }),
  ];
}

export async function crearRol(client, { rol, base, clave }) {
  await planCrear(client, { rol, base });
  const verificador = verificadorScram(clave);
  await client.query("BEGIN");
  try {
    await client.query(`CREATE ROLE ${ident(rol)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT ${LIMITE_CONEXIONES} PASSWORD '${verificador}'`);
    for (const s of sentenciasAjustesRol({ rol, base })) await client.query(s);
    const problemas = await revisarRol(client, rol);
    if (problemas.length) throw new Error(problemas.join(" "));
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  }
  return { otrasBases: await otrasBasesConectables(client, rol) };
}

export async function rotarClave(client, { rol, clave }) {
  if ((await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [rol])).rowCount === 0) throw new Error(`El rol ${rol} no existe.`);
  await client.query(`ALTER ROLE ${ident(rol)} PASSWORD '${verificadorScram(clave)}'`);
}

export async function otorgarPermisos(client, { rol }) {
  ident(rol);
  return aplicarGrantsIntegracion(client, { rol, ajustesRol: false });
}

export async function revocarPermisos(client, { rol, base }) {
  const s = sentenciasRevocar({ rol: (ident(rol), rol), base });
  await client.query("BEGIN");
  try {
    for (const x of s) await client.query(x);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  }
  return s;
}

export async function eliminarRol(client, { rol }) {
  await client.query(`DROP ROLE IF EXISTS ${ident(rol)}`);
}

/** Diagnóstico previo de SOLO LECTURA (no modifica nada; solo cuenta documentos, nunca los muestra). */
export async function diagnostico(client, { rol }) {
  const uno = async (sql, p) => (await client.query(sql, p)).rows[0];
  const version = (await uno("SHOW server_version")).server_version;
  const conectado = await uno("SELECT current_user AS usuario, rolcreaterole AS crea_roles, rolsuper AS superusuario FROM pg_roles WHERE rolname = current_user");
  const conCreateRole = (await client.query("SELECT rolname FROM pg_roles WHERE rolcreaterole AND rolcanlogin AND rolname NOT LIKE 'cloudsql%' ORDER BY rolname")).rows.map((r) => r.rolname);
  const duenios = (await client.query("SELECT DISTINCT pg_get_userbyid(c.relowner) AS d FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'")).rows.map((r) => r.d);
  const fase30 = (await uno("SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'usuarios' AND column_name IN ('tipo_documento','numero_documento')")).n === 2;
  const docs = fase30 ? await uno(
    "SELECT COUNT(*) FILTER (WHERE numero_documento IS NOT NULL)::int AS con_documento, COUNT(*) FILTER (WHERE numero_documento IS NOT NULL AND NOT numero_documento LIKE ANY($1::text[]))::int AS sin_prefijo_ficticio FROM usuarios",
    [PREFIJOS_SINTETICOS_POR_OMISION.map((p) => `${p}%`)]) : null;
  const conexiones = await uno("SELECT current_setting('max_connections')::int AS maximo, (SELECT COUNT(*)::int FROM pg_stat_activity) AS en_uso");
  const rolExiste = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [rol])).rowCount > 0;
  return { version, conectado, usuarios_con_createrole: conCreateRole, duenios_tablas: duenios, fase30, documentos: docs, conexiones, rol_existe: rolExiste };
}

/** Verificación conectándose COMO el rol: la misma que hace la API al arrancar, más una escritura que debe fallar. */
export async function verificarComoRol(clienteRol, { base, entorno = "sintetico" }) {
  const v = await verificarRolSoloLectura(clienteRol, { entorno, baseEsperada: base });
  let escrituraBloqueada = false;
  try {
    await clienteRol.query("UPDATE semestres SET activo = activo WHERE FALSE");
  } catch {
    escrituraBloqueada = true;
  }
  if (!escrituraBloqueada) v.problemas.push("Una sentencia UPDATE no fue rechazada.");
  return v;
}

async function leerStdin() {
  if (process.stdin.isTTY) throw new Error("La contraseña debe llegar por la entrada estándar (p. ej. gcloud secrets versions access … | node …).");
  let texto = "";
  for await (const trozo of process.stdin) texto += trozo;
  return texto.replace(/\r?\n$/, "");
}

async function cli() {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=").slice(1).join("=");
  const accion = arg("accion");
  const rol = arg("rol");
  const confirmar = arg("confirmar-base");
  const aplicar = process.argv.includes("--aplicar");
  if (!["diagnostico", "crear", "permisos", "verificar", "rotar-clave", "revocar", "eliminar"].includes(accion)) throw new Error("--accion=diagnostico|crear|permisos|verificar|rotar-clave|revocar|eliminar");
  if (!rol || !ROL_RE.test(rol)) throw new Error("--rol=proysocial_integracion…");
  if (!confirmar) throw new Error("--confirmar-base=<base> (nombre exacto).");
  const { default: pg } = await import("pg");
  if (process.env.DATABASE_URL) throw new Error("Use variables PG*, no DATABASE_URL.");
  const host = process.env.PGHOST || "localhost";
  if (!HOSTS_PERMITIDOS.includes(host)) throw new Error(`PGHOST debe ser 127.0.0.1 (Cloud SQL Auth Proxy) o localhost; actual: ${host}.`);
  if (process.env.PGDATABASE && process.env.PGDATABASE !== confirmar) throw new Error("PGDATABASE no coincide con --confirmar-base.");
  const conexion = { host, port: Number(process.env.PGPORT || 5432), database: confirmar, application_name: "proysocial-integracion-rol" };

  if (accion === "verificar") {
    const clave = await leerStdin();
    const c = new pg.Client({ ...conexion, user: rol, password: clave });
    await c.connect();
    try {
      await baseConfirmada(c, confirmar);
      const v = await verificarComoRol(c, { base: confirmar, entorno: arg("entorno") || "sintetico" });
      if (v.problemas.length) { console.error(`NO APTO:\n- ${v.problemas.join("\n- ")}`); process.exit(1); }
      console.log(`APTO: ${rol} en ${v.base} es de solo lectura y pasa la verificación de arranque de la API.`);
    } finally { await c.end(); }
    return;
  }

  const clave = ["crear", "rotar-clave"].includes(accion) && aplicar ? await leerStdin() : null;
  const c = new pg.Client({ ...conexion, user: process.env.PGUSER, password: process.env.PGPASSWORD || undefined });
  await c.connect();
  try {
    const base = await baseConfirmada(c, confirmar);
    console.log(`Base ${base} · usuario conectado ${(await c.query("SELECT current_user u")).rows[0].u} · rol ${rol} · acción ${accion}`);
    if (accion === "diagnostico") {
      const d = await diagnostico(c, { rol });
      console.log(JSON.stringify(d, null, 2));
      const alertas = [];
      if (!d.fase30) alertas.push("Faltan las columnas de documento (fase30): aplicar migraciones antes.");
      if (d.documentos?.sin_prefijo_ficticio > 0) alertas.push(`${d.documentos.sin_prefijo_ficticio} documento(s) sin prefijo ficticio: la API en modo sintético NO arrancará sobre esta base.`);
      if (d.rol_existe) alertas.push(`El rol ${rol} ya existe: use verificar o rotar-clave, no crear.`);
      if (d.conexiones.maximo - d.conexiones.en_uso < 10) alertas.push("Quedan menos de 10 conexiones libres en la instancia.");
      if (!d.usuarios_con_createrole.length) alertas.push("Ningún usuario con LOGIN tiene CREATEROLE: se necesita el usuario postgres de Cloud SQL para --accion=crear.");
      console.log(alertas.length ? `ALERTAS:\n- ${alertas.join("\n- ")}` : "DIAGNÓSTICO OK: se puede continuar.");
    } else if (accion === "crear") {
      for (const s of await planCrear(c, { rol, base })) console.log(`  ${s};`);
      if (!aplicar) return console.log("Simulación: nada aplicado (use --aplicar y pase la contraseña por stdin).");
      const r = await crearRol(c, { rol, base, clave });
      console.log(`Rol creado sin privilegios de administración. Siguiente paso: --accion=permisos con el dueño de las tablas.`);
      if (r.otrasBases.length) console.log(`AVISO: por el CONNECT de PUBLIC, el rol también podría conectarse a: ${r.otrasBases.join(", ")}. No se modificó ninguna de esas bases; sin GRANT no puede leer sus tablas. Restringirlo es decisión de su dueño.`);
    } else if (accion === "permisos") {
      const problemas = await revisarRol(c, rol);
      if (problemas.length) throw new Error(problemas.join(" "));
      const existentes = (await c.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).rows.map((x) => x.tablename);
      const faltan = await columnasFaltantes(c, existentes);
      if (faltan.length) throw new Error(`Faltan columnas ${faltan.join(", ")} (¿migraciones pendientes?).`);
      for (const s of sentenciasGrant({ rol, base, existentes, ajustesRol: false })) console.log(`  ${s};`);
      if (!aplicar) return console.log("Simulación: nada aplicado (use --aplicar).");
      const r = await otorgarPermisos(c, { rol });
      console.log(`Permisos aplicados (${r.sentencias.length} sentencias).${r.omitidas.length ? ` Omitidas (no existen): ${r.omitidas.join(", ")}.` : ""}`);
    } else if (accion === "rotar-clave") {
      console.log(`  ALTER ROLE ${ident(rol)} PASSWORD '<verificador SCRAM-SHA-256>';`);
      if (!aplicar) return console.log("Simulación: nada aplicado.");
      await rotarClave(c, { rol, clave });
      console.log("Contraseña rotada. Publique la misma en una NUEVA versión del secreto y redespliegue el servicio.");
    } else if (accion === "revocar") {
      for (const s of sentenciasRevocar({ rol, base })) console.log(`  ${s};`);
      if (!aplicar) return console.log("Simulación: nada aplicado.");
      await revocarPermisos(c, { rol, base });
      console.log("Permisos revocados. Siguiente paso: --accion=eliminar con el usuario que tiene CREATEROLE.");
    } else if (accion === "eliminar") {
      console.log(`  DROP ROLE ${ident(rol)};`);
      if (!aplicar) return console.log("Simulación: nada aplicado.");
      await eliminarRol(c, { rol });
      console.log("Rol eliminado.");
    }
  } finally {
    await c.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  cli().catch((e) => { console.error(`Rechazado: ${e?.message || e}`); process.exit(1); });
}
