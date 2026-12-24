// Integración en una base TEMPORAL y DESECHABLE, aislada de proysocial_test (que conserva el conjunto sintético de la revisión local).
//
//   npm run test:integration:aislada                       (suites que necesitan una base sin datos previos)
//   node scripts/test-aislado.js [--conservar] [archivos…]  (otras suites; --conservar no borra la base al terminar)
//
// Por qué: `historial-asignaciones` prueba el backfill INICIAL de fase28 (solo corre con el historial vacío) y `metricas-semestre` necesita que
// ningún otro semestre se solape con sus fechas de prueba. Ambas condiciones no se cumplen en proysocial_test con el conjunto persistente.
//
// Garantías:
//   · Solo PostgreSQL local (sin DATABASE_URL ni Cloud SQL). No toca proysocial_test, proysocial_dev, proysocial_piloto ni ninguna otra base.
//   · Nombre exclusivo: proysocial_itest_<AAAAMMDDhhmmss>_<pid>. Esquema solo desde las migraciones del repositorio (fase28–30 incluidas).
//   · La base recibe una MARCA (tabla _prueba_aislada con un identificador aleatorio). Antes de eliminarla se exige: nombre con el patrón,
//     igual al creado en ESTA ejecución, current_database() igual y marca idéntica. Si algo no coincide, NO se elimina y se informa.
//   · No imprime secretos: credenciales de backend/.env; JWT_SECRET local de backend/.env.test (o uno aleatorio en memoria).
import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pkg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, "..");
const RE_AISLADA = /^proysocial_itest_[0-9]{14}_[0-9]{1,7}$/;
const SUITES_POR_OMISION = ["test/integration/metricas-semestre.integration.test.js", "test/integration/historial-asignaciones.integration.test.js"];

const args = process.argv.slice(2);
const conservar = args.includes("--conservar");
// --sin-fase31: base desechable con el esquema ANTERIOR a la revisión preliminar (compatibilidad del código nuevo con fase31 pendiente).
const sinFase31 = args.includes("--sin-fase31");
const suites = args.filter((a) => !a.startsWith("--"));
const archivos = suites.length ? suites : SUITES_POR_OMISION;

const host = String(process.env.PGHOST || "localhost").toLowerCase();
if (!["localhost", "127.0.0.1", "::1"].includes(host) || process.env.DATABASE_URL || process.env.INSTANCE_CONNECTION_NAME || process.env.K_SERVICE) {
  console.error("Rechazado: la base temporal solo se crea en el PostgreSQL local (sin DATABASE_URL ni Cloud SQL).");
  process.exit(1);
}
for (const f of archivos) if (!fs.existsSync(path.join(backendDir, f))) { console.error(`No existe ${f}`); process.exit(1); }

const conn = { host, port: Number(process.env.PGPORT || 5432), user: process.env.PGUSER || "postgres", password: process.env.PGPASSWORD || undefined };
const marcaTiempo = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const NOMBRE = `proysocial_itest_${marcaTiempo}_${process.pid}`;
if (!RE_AISLADA.test(NOMBRE)) { console.error("Nombre de base temporal inesperado."); process.exit(1); }
const MARCA = crypto.randomBytes(16).toString("hex");
const pruebas = fs.existsSync(path.join(backendDir, ".env.test")) ? dotenv.parse(fs.readFileSync(path.join(backendDir, ".env.test"))) : {};
const jwt = String(pruebas.JWT_SECRET || "").length >= 32 ? pruebas.JWT_SECRET : crypto.randomBytes(32).toString("hex");

const admin = async (fn) => { const c = new pkg.Client({ ...conn, database: "postgres" }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };
const enBase = async (fn) => { const c = new pkg.Client({ ...conn, database: NOMBRE }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };

let creada = false;
let codigo = 1;
try {
  await admin((c) => c.query(`CREATE DATABASE ${NOMBRE}`)); // NOMBRE validado con RE_AISLADA (solo [a-z0-9_])
  creada = true;
  console.log(`Base temporal creada: ${NOMBRE}`);
  await enBase(async (c) => {
    await c.query(`CREATE TABLE _prueba_aislada (marca TEXT NOT NULL, creado_por TEXT NOT NULL, creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await c.query(`INSERT INTO _prueba_aislada (marca, creado_por) VALUES ($1, 'scripts/test-aislado.js')`, [MARCA]);
  });
  const envBase = { ...process.env, PGHOST: host, PGDATABASE: NOMBRE, DATABASE_URL: "", INSTANCE_CONNECTION_NAME: "" };
  const mig = spawnSync(process.execPath, ["scripts/migrate.js"], {
    cwd: backendDir, encoding: "utf8",
    env: {
      ...envBase, PROYSOCIAL_APLICAR_FASE28: "1", PROYSOCIAL_APLICAR_FASE29: "1", PROYSOCIAL_APLICAR_FASE30: "1",
      ...(sinFase31 ? {} : { PROYSOCIAL_APLICAR_FASE31: "1" }),
    },
  });
  if (mig.status !== 0) throw new Error(`Falló la migración de la base temporal:\n${(mig.stdout + mig.stderr).slice(-1500)}`);
  const n = await enBase(async (c) => (await c.query(`SELECT COUNT(*)::int n FROM schema_migrations`)).rows[0].n);
  console.log(`Esquema: ${n} migraciones aplicadas (fase28–30${sinFase31 ? ", SIN fase31" : " y fase31"}). Suites: ${archivos.map((a) => path.basename(a)).join(", ")}`);
  const t = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...archivos], {
    cwd: backendDir, stdio: "inherit",
    env: { ...envBase, PROYSOCIAL_TEST_AISLADA: "1", PROYSOCIAL_TEST_SIN_FASE31: sinFase31 ? "1" : "", NODE_ENV: "test", JWT_SECRET: jwt, EMAIL_ENABLED: "false", SMTP_HOST: "" },
  });
  codigo = t.status ?? 1;
} catch (e) {
  console.error(e?.message || e);
  codigo = 1;
} finally {
  if (creada && !conservar) {
    // Verificación de identidad ANTES de eliminar: patrón, nombre de esta ejecución, base real y marca aleatoria.
    let identidad = false;
    try {
      identidad = RE_AISLADA.test(NOMBRE) && await enBase(async (c) => {
        const d = (await c.query("SELECT current_database() AS d")).rows[0].d;
        const m = (await c.query("SELECT marca FROM _prueba_aislada")).rows;
        return d === NOMBRE && m.length === 1 && m[0].marca === MARCA;
      });
    } catch { identidad = false; }
    if (identidad) {
      await admin((c) => c.query(`DROP DATABASE ${NOMBRE} WITH (FORCE)`));
      console.log(`Base temporal ${NOMBRE} verificada (marca coincidente) y eliminada.`);
    } else {
      console.error(`NO se eliminó ${NOMBRE}: su identidad no pudo verificarse. Revísela manualmente.`);
      codigo = codigo || 1;
    }
  } else if (creada) {
    console.log(`Base temporal conservada (--conservar): ${NOMBRE}`);
  }
}
process.exit(codigo);
