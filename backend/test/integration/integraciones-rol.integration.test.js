// Usuario PostgreSQL de solo lectura (scripts/integracion-rol.js) contra PostgreSQL REAL en una base temporal, imitando Cloud SQL:
// un administrador con CREATEROLE pero NO superusuario (como `postgres` en Cloud SQL) crea el rol; el dueño de las tablas otorga SELECT.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pkg from "pg";
import { entornoPruebasOk } from "./helpers/base-pruebas.js";
import { crearRol, diagnostico, eliminarRol, otorgarPermisos, planCrear, revocarPermisos, rotarClave, verificadorScram, verificarComoRol } from "../../scripts/integracion-rol.js";
import { aplicarGrantsIntegracion } from "../../scripts/integracion-grants.js";

const { Client } = pkg;
const skip = !(entornoPruebasOk() && process.env.PROYSOCIAL_TEST_AISLADA === "1") && "requiere base temporal (scripts/test-aislado.js)";
const ADMIN = `proysocial_admin_sim_${process.pid}`; // hace de `postgres` de Cloud SQL (CREATEROLE, sin superusuario)
const ROL = `proysocial_integracion_t${process.pid}`;
const MALO = `proysocial_integracion_m${process.pid}`;
const SIM_CLOUDSQL = `cloudsqlsuperuser_sim_${process.pid}`;
const CLAVE_ADMIN = crypto.randomBytes(18).toString("hex");
const CLAVE = crypto.randomBytes(32).toString("base64url");
const CLAVE2 = crypto.randomBytes(32).toString("base64url");

let duenio; // conexión del runner (dueño de las tablas, como proysocial_migrator)
let base;
const conectar = async (user, password) => {
  const c = new Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT || 5432), database: base, user, password });
  await c.connect();
  return c;
};

before(async () => {
  if (skip) return;
  duenio = new Client();
  await duenio.connect();
  base = (await duenio.query("SELECT current_database() d")).rows[0].d;
  await duenio.query(`CREATE ROLE ${ADMIN} LOGIN CREATEROLE NOSUPERUSER PASSWORD '${CLAVE_ADMIN}'`);
  await duenio.query(`CREATE ROLE ${SIM_CLOUDSQL} NOLOGIN CREATEROLE CREATEDB`);
  await duenio.query(`INSERT INTO semestres (codigo, fecha_inicio, fecha_fin, numero_semanas, activo) VALUES ('2017A', '2017-02-01', '2017-06-30', 16, FALSE)`);
});

after(async () => {
  if (skip || !duenio) return;
  for (const r of [ROL, MALO]) {
    await duenio.query(`DROP OWNED BY ${r}`).catch(() => {});
    await duenio.query(`DROP ROLE IF EXISTS ${r}`).catch(() => {});
  }
  await duenio.query(`DROP ROLE IF EXISTS ${SIM_CLOUDSQL}`).catch(() => {});
  await duenio.query(`DROP OWNED BY ${ADMIN}`).catch(() => {});
  await duenio.query(`DROP ROLE IF EXISTS ${ADMIN}`).catch(() => {});
  await duenio.end();
});

test("verificador SCRAM-SHA-256: formato de PostgreSQL y rechazo de contraseñas débiles o no ASCII", () => {
  const v = verificadorScram("a".repeat(40), { sal: Buffer.alloc(16, 1) });
  assert.match(v, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!v.includes("a".repeat(40)));
  assert.throws(() => verificadorScram("corta"), /32 a 128/);
  assert.throws(() => verificadorScram("ñ".repeat(40)), /ASCII/);
});

test("diagnóstico de solo lectura: quién crea roles, fase30, documentos sin prefijo (solo conteo) y conexiones", { skip }, async () => {
  const d = await diagnostico(duenio, { rol: ROL });
  assert.equal(d.fase30, true);
  assert.equal(d.rol_existe, false);
  assert.ok(d.usuarios_con_createrole.includes(ADMIN));
  assert.equal(typeof d.documentos.sin_prefijo_ficticio, "number");
  assert.ok(d.conexiones.maximo > d.conexiones.en_uso);
  assert.ok(!JSON.stringify(d).match(/\d{6,}/), "no expone números de documento");
});

test("crear (admin con CREATEROLE, sin superusuario): rol LOGIN sin privilegios; la contraseña en claro nunca viaja al servidor", { skip }, async () => {
  const admin = await conectar(ADMIN, CLAVE_ADMIN);
  const enviadas = [];
  const original = admin.query.bind(admin);
  admin.query = (sql, ...resto) => { enviadas.push(typeof sql === "string" ? sql : sql.text); return original(sql, ...resto); };
  try {
    const plan = await planCrear(admin, { rol: ROL, base });
    assert.ok(plan[0].includes("<verificador SCRAM-SHA-256>"), "el plan no muestra secretos");
    await crearRol(admin, { rol: ROL, base, clave: CLAVE });
    await assert.rejects(crearRol(admin, { rol: ROL, base, clave: CLAVE }), /ya existe/);
    await assert.rejects(crearRol(admin, { rol: "proysocial_app", base, clave: CLAVE }), /no permitido/);
  } finally {
    await admin.end();
  }
  assert.ok(!enviadas.join("\n").includes(CLAVE), "ninguna sentencia contiene la contraseña");
  const [r] = (await duenio.query(`SELECT rolsuper, rolcreaterole, rolcreatedb, rolinherit, rolconnlimit, rolpassword FROM pg_authid WHERE rolname = $1`, [ROL])).rows;
  assert.deepEqual([r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolinherit, r.rolconnlimit], [false, false, false, false, 8]);
  assert.match(r.rolpassword, /^SCRAM-SHA-256\$/);
  const ajustes = (await duenio.query(`SELECT unnest(setconfig) s FROM pg_db_role_setting WHERE setrole = (SELECT oid FROM pg_roles WHERE rolname = $1)`, [ROL])).rows.map((x) => x.s);
  assert.ok(ajustes.includes("default_transaction_read_only=on"));
});

test("permisos (dueño de las tablas) + verificar COMO el rol: pasa la verificación de arranque de la API y no puede escribir", { skip }, async () => {
  const r = await otorgarPermisos(duenio, { rol: ROL });
  assert.ok(!r.sentencias.some((s) => s.startsWith("ALTER ROLE")), "el dueño no necesita CREATEROLE");
  const c = await conectar(ROL, CLAVE);
  try {
    const v = await verificarComoRol(c, { base });
    assert.deepEqual(v.problemas, []);
    assert.ok((await c.query("SELECT COUNT(*)::int n FROM semestres WHERE codigo = '2017A'")).rows[0].n === 1, "lee las tablas de negocio");
    await assert.rejects(c.query("SELECT google_sub FROM usuarios"), /permiso|permission/i);
  } finally {
    await c.end();
  }
});

test("rotar-clave: la nueva contraseña funciona y la anterior deja de funcionar", { skip }, async () => {
  const admin = await conectar(ADMIN, CLAVE_ADMIN);
  try { await rotarClave(admin, { rol: ROL, clave: CLAVE2 }); } finally { await admin.end(); }
  const c = await conectar(ROL, CLAVE2);
  await c.end();
  const hba = (await duenio.query(`SELECT auth_method FROM pg_hba_file_rules WHERE 'all' = ANY(user_name) AND type = 'host' ORDER BY rule_number LIMIT 1`).catch(() => ({ rows: [] }))).rows[0]?.auth_method;
  if (hba && hba !== "trust") await assert.rejects(conectar(ROL, CLAVE), /password|contraseña|autenticaci/i);
});

test("un rol como el que crea `gcloud sql users create` (cloudsqlsuperuser: CREATEROLE, CREATEDB, pertenencia) es rechazado", { skip }, async () => {
  await duenio.query(`CREATE ROLE ${MALO} LOGIN CREATEROLE CREATEDB PASSWORD '${CLAVE}'`);
  await duenio.query(`GRANT ${SIM_CLOUDSQL} TO ${MALO}`);
  await assert.rejects(otorgarPermisos(duenio, { rol: MALO }), /administración|pertenece/);
  await assert.rejects(aplicarGrantsIntegracion(duenio, { rol: MALO }), /administración|pertenece/);
  await duenio.query(`GRANT SELECT ON semestres TO ${MALO}`);
  await duenio.query(`ALTER ROLE ${MALO} IN DATABASE ${base} SET default_transaction_read_only = on`);
  const c = await conectar(MALO, CLAVE);
  try {
    const v = await verificarComoRol(c, { base });
    assert.ok(v.problemas.some((p) => /crear roles o bases/.test(p)));
    assert.ok(v.problemas.some((p) => /pertenece a otros roles/.test(p)));
  } finally {
    await c.end();
  }
});

test("reversión: revocar (dueño) y eliminar (admin) dejan el sistema sin el rol", { skip }, async () => {
  await revocarPermisos(duenio, { rol: ROL, base });
  const admin = await conectar(ADMIN, CLAVE_ADMIN);
  try { await eliminarRol(admin, { rol: ROL }); } finally { await admin.end(); }
  assert.equal((await duenio.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROL])).rowCount, 0);
});
