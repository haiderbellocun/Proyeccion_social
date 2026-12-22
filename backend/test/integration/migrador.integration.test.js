// P0-03 · Ejecutor de migraciones contra PostgreSQL REAL, en una base LOCAL DESECHABLE `proysocial_itest_migrador` (se crea y se elimina aquí).
// Usa migraciones SINTÉTICAS en un directorio temporal (no las del proyecto): una con compuerta y otra posterior que DEPENDE de ella, una que
// falla a mitad, una lista inválida y dos ejecuciones simultáneas. Solo corre con PGDATABASE=proysocial_test en el servidor local.
import "dotenv/config";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pkg from "pg";
import { CANDADO, CODIGOS, migrar, verificar } from "../../scripts/migrador.js";

const TMP = "proysocial_itest_migrador";
const DB_OK =
  process.env.PGDATABASE === "proysocial_test" &&
  ["localhost", "127.0.0.1", "::1"].includes(process.env.PGHOST || "localhost") &&
  !process.env.DATABASE_URL &&
  !process.env.INSTANCE_CONNECTION_NAME;
const skip = DB_OK ? false : "Solo con PGDATABASE=proysocial_test en el servidor local (npm run test:integration:protegidos)";

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const conn = { host: process.env.PGHOST || "localhost", port: Number(process.env.PGPORT || 5432), user: process.env.PGUSER || "postgres", password: process.env.PGPASSWORD || undefined };
let pool;
let dir;
const silencio = { log: () => {}, error: () => {} };
const q = async (sql, p = []) => (await pool.query(sql, p)).rows;
const registradas = async () => (await q(`SELECT nombre FROM schema_migrations ORDER BY nombre`)).map((r) => r.nombre);
const existe = async (t) => (await q(`SELECT to_regclass($1) AS t`, [t]))[0].t !== null;
const ejecutar = (lista, { compuertas = {}, env = {}, salida = silencio } = {}) => migrar({
  pool, lista, compuertas, env, existentes: null, leerSql: (f) => fs.readFile(path.join(dir, f), "utf8"), ...salida,
});
async function admin(fn) {
  const c = new pkg.Client({ ...conn, database: "postgres" });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

before(async () => {
  if (!DB_OK) return;
  await admin(async (c) => { await c.query(`DROP DATABASE IF EXISTS ${TMP} WITH (FORCE)`); await c.query(`CREATE DATABASE ${TMP}`); });
  pool = new pkg.Pool({ ...conn, database: TMP, max: 4 });
  assert.equal((await q(`SELECT current_database() AS d`))[0].d, TMP);
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "proysocial-migrador-"));
  const archivos = {
    "m1_base.sql": "CREATE TABLE t_base (id int PRIMARY KEY);",
    "m2_compuerta.sql": "CREATE TABLE t_dependida (id int PRIMARY KEY);",
    "m3_depende.sql": "ALTER TABLE t_dependida ADD COLUMN nota text;", // falla si se aplica sin m2
    "m4_ok.sql": "CREATE TABLE t_cuatro (id int);",
    "m5_falla.sql": "CREATE TABLE t_parcial (id int); INSERT INTO t_parcial VALUES (1); SELECT 1/0;",
    "m6_despues.sql": "CREATE TABLE t_seis (id int);",
    "m7_lenta.sql": "SELECT pg_sleep(0.6); CREATE TABLE t_lenta (id int);",
  };
  for (const [f, sql] of Object.entries(archivos)) await fs.writeFile(path.join(dir, f), sql);
});

after(async () => {
  await pool?.end();
  if (dir) await fs.rm(dir, { recursive: true, force: true });
  if (DB_OK) await admin((c) => c.query(`DROP DATABASE IF EXISTS ${TMP} WITH (FORCE)`));
});

const COLA = ["m1_base.sql", "m2_compuerta.sql", "m3_depende.sql"];
const GATE = { "m2_compuerta.sql": "GATE_M2" };

test("--verificar es de solo lectura: no crea schema_migrations ni toma el candado, y anuncia el bloqueo", { skip }, async () => {
  const lineas = [];
  const { codigo, plan } = await verificar({ pool, lista: COLA, compuertas: GATE, existentes: null, env: {}, log: (l) => lineas.push(l) });
  assert.equal(codigo, CODIGOS.OK);
  assert.equal(await existe("schema_migrations"), false, "no crea la tabla de control");
  assert.deepEqual(plan.bloqueadas, ["m3_depende.sql"]);
  assert.match(lineas.join("\n"), /BLOQUEADA m3_depende\.sql/);
  // El modo de solo lectura también se respeta desde la línea de comandos con la lista oficial.
  const cli = spawnSync(process.execPath, ["scripts/migrate.js", "--verificar"], {
    cwd: backendDir, encoding: "utf8", env: { ...process.env, PGDATABASE: TMP, DATABASE_URL: "", INSTANCE_CONNECTION_NAME: "" },
  });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /Verificación terminada \(sin cambios\)/);
  assert.equal(await existe("schema_migrations"), false);
});

test("una compuerta pendiente detiene la cola: la dependiente NO se aplica y el código es 3 (bloqueo), nombrando la responsable", { skip }, async () => {
  const err = [];
  const r = await ejecutar(COLA, { compuertas: GATE, salida: { log: () => {}, error: (l) => err.push(l) } });
  assert.equal(r.codigo, CODIGOS.BLOQUEO);
  assert.deepEqual(r.aplicadas, ["m1_base.sql"]);
  assert.deepEqual(await registradas(), ["m1_base.sql"]);
  assert.equal(await existe("t_dependida"), false);
  assert.match(err.join("\n"), /BLOQUEO DE APLICACIÓN: m2_compuerta\.sql .*GATE_M2=1.*m3_depende\.sql/);
  // Repetir no cambia nada (idempotente) y sigue bloqueado.
  assert.equal((await ejecutar(COLA, { compuertas: GATE })).codigo, CODIGOS.BLOQUEO);
  assert.deepEqual(await registradas(), ["m1_base.sql"]);
  // Con la compuerta definida se aplican en orden y la dependiente encuentra su tabla.
  const ok = await ejecutar(COLA, { compuertas: GATE, env: { GATE_M2: "1" } });
  assert.equal(ok.codigo, CODIGOS.OK);
  assert.deepEqual(ok.aplicadas, ["m2_compuerta.sql", "m3_depende.sql"]);
  assert.deepEqual(await registradas(), COLA.slice().sort());
  assert.equal((await q(`SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_name = 't_dependida' AND column_name = 'nota'`))[0].n, 1);
});

test("compuerta pendiente sin nada detrás: «Pendiente (NO aplicada)» y código 0 (compatibilidad con el despliegue)", { skip }, async () => {
  const log = [];
  const r = await ejecutar([...COLA, "m4_ok.sql"], { compuertas: { ...GATE, "m4_ok.sql": "GATE_M4" }, salida: { log: (l) => log.push(l), error: () => {} } });
  assert.equal(r.codigo, CODIGOS.OK);
  assert.deepEqual(r.aplicadas, []);
  assert.match(log.join("\n"), /Pendiente \(NO aplicada\): m4_ok\.sql.*GATE_M4=1/);
  assert.equal(await existe("t_cuatro"), false);
});

test("migración fallida: se revierte completa, se detiene la cola, se nombra y el registro queda coherente (código 1)", { skip }, async () => {
  const lista = [...COLA, "m4_ok.sql", "m5_falla.sql", "m6_despues.sql"];
  const err = [];
  const r = await ejecutar(lista, { salida: { log: () => {}, error: (l) => err.push(l) } });
  assert.equal(r.codigo, CODIGOS.FALLO);
  assert.equal(r.fallida, "m5_falla.sql");
  assert.deepEqual(r.aplicadas, ["m4_ok.sql"]);
  assert.equal(await existe("t_cuatro"), true);
  assert.equal(await existe("t_parcial"), false, "la parte ya ejecutada de m5 se revirtió");
  assert.equal(await existe("t_seis"), false, "nada posterior se aplica");
  assert.deepEqual(await registradas(), [...COLA, "m4_ok.sql"].sort());
  assert.match(err.join("\n"), /Falló la migración m5_falla\.sql: .*división por cero|Falló la migración m5_falla\.sql: .*division by zero/i);
  assert.match(err.join("\n"), /no se aplicaron: m6_despues\.sql/);
});

test("lista inválida (archivo inexistente o repetido): no se aplica NINGUNA migración (código 2)", { skip }, async () => {
  const antes = await registradas();
  const existentes = new Set(await fs.readdir(dir));
  const r = await migrar({ pool, lista: ["m6_despues.sql", "no_existe.sql"], existentes, leerSql: (f) => fs.readFile(path.join(dir, f), "utf8"), ...silencio });
  assert.equal(r.codigo, CODIGOS.CONFIGURACION);
  assert.equal(await existe("t_seis"), false, "m6 no se aplica aunque esté antes del archivo faltante");
  const rep = await migrar({ pool, lista: ["m6_despues.sql", "m6_despues.sql"], existentes, leerSql: (f) => fs.readFile(path.join(dir, f), "utf8"), ...silencio });
  assert.equal(rep.codigo, CODIGOS.CONFIGURACION);
  assert.deepEqual(await registradas(), antes);
});

test("ejecuciones concurrentes: el candado consultivo deja pasar una sola; la otra termina con código 4 sin aplicar nada", { skip }, async () => {
  // Candado ocupado por otra sesión.
  const ajeno = await pool.connect();
  try {
    await ajeno.query(`SELECT pg_advisory_lock($1, $2)`, CANDADO);
    const r = await ejecutar(["m6_despues.sql"]);
    assert.equal(r.codigo, CODIGOS.EN_CURSO);
    assert.equal(await existe("t_seis"), false);
  } finally {
    await ajeno.query(`SELECT pg_advisory_unlock($1, $2)`, CANDADO);
    ajeno.release();
  }
  // Dos ejecuciones a la vez sobre una migración lenta: exactamente una la aplica.
  const [a, b] = await Promise.all([ejecutar(["m7_lenta.sql"]), ejecutar(["m7_lenta.sql"])]);
  assert.deepEqual([a.codigo, b.codigo].sort(), [CODIGOS.OK, CODIGOS.EN_CURSO].sort());
  assert.equal((await q(`SELECT COUNT(*)::int n FROM schema_migrations WHERE nombre = 'm7_lenta.sql'`))[0].n, 1);
  // El candado se libera al terminar: una ejecución posterior entra y no repite nada.
  const c = await ejecutar(["m7_lenta.sql"]);
  assert.equal(c.codigo, CODIGOS.OK);
  assert.deepEqual(c.aplicadas, []);
});
