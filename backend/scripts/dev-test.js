// Entorno LOCAL de revisión de las observaciones del piloto: backend en http://localhost:4001 contra la base aislada proysocial_test,
// con el acceso de desarrollo (nueve perfiles sintéticos, un clic) y permisos normales de cada rol (no es el modo demostración).
//
//   npm run dev:test            (desde backend/)  → backend en :4001
//   npm run dev:test            (desde la raíz)   → frontend en http://localhost:5174 apuntando a :4001
// Usa puertos PROPIOS para convivir con el entorno de desarrollo habitual (backend :4000 con proysocial_dev, Vite :5173), sin detenerlo.
//
// Reglas de seguridad (se comprueban ANTES de arrancar; si alguna falla, no arranca):
//   · Solo el servidor PostgreSQL local (sin DATABASE_URL ni Cloud SQL); la base es SIEMPRE proysocial_test (se fuerza aquí y el servidor
//     vuelve a comprobar la base REAL conectada al iniciar: PROYSOCIAL_DEV_TEST=1).
//   · No modifica ningún archivo .env: toma de backend/.env únicamente host, puerto, usuario y contraseña de PostgreSQL, y de backend/.env.test
//     el JWT_SECRET local de pruebas. No imprime secretos.
//   · Acceso de desarrollo solo para localhost, lista cerrada de correos @proysocial.local, NODE_ENV=development; sin modo demostración,
//     sin correo saliente. Google OAuth no cambia.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pkg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, "..");
const TEST_DB = "proysocial_test";
export const PERFILES_DEV_TEST = [
  "admin@proysocial.local",
  "coordinacion@proysocial.local",
  "gestor@proysocial.local",
  "analista@proysocial.local",
  "auxiliar@proysocial.local",
  "andres.torres@proysocial.local",
  "carlos.mendoza@proysocial.local",
  "laura.gomez@proysocial.local",
  "maria.rodriguez@proysocial.local",
];

const leer = (archivo) => (fs.existsSync(archivo) ? dotenv.parse(fs.readFileSync(archivo)) : {});
const base = leer(path.join(backendDir, ".env"));
const pruebas = leer(path.join(backendDir, ".env.test"));
const fallar = (m) => { console.error(`dev:test rechazado: ${m}`); process.exit(1); };

const host = String(base.PGHOST || "localhost").toLowerCase();
if (!["localhost", "127.0.0.1", "::1"].includes(host)) fallar("PGHOST de backend/.env no es local.");
if (base.DATABASE_URL || process.env.DATABASE_URL) fallar("hay DATABASE_URL definido (conexión remota).");
if (base.INSTANCE_CONNECTION_NAME || process.env.INSTANCE_CONNECTION_NAME || process.env.K_SERVICE) fallar("entorno Cloud detectado.");
const jwt = String(pruebas.JWT_SECRET || "");
if (jwt.length < 32) fallar("falta JWT_SECRET en backend/.env.test (ejecute npm run test:db:setup una vez).");

const env = {
  ...process.env,
  NODE_ENV: "development",
  PORT: "4001",
  PGHOST: host,
  PGPORT: String(base.PGPORT || "5432"),
  PGUSER: String(base.PGUSER || "postgres"),
  PGPASSWORD: base.PGPASSWORD ?? "",
  PGDATABASE: TEST_DB,
  DATABASE_URL: "",
  INSTANCE_CONNECTION_NAME: "",
  PGSSL: "false",
  JWT_SECRET: jwt,
  ALLOWED_ORIGIN: "http://localhost:5174,http://127.0.0.1:5174",
  DEV_LOGIN_ENABLED: "true",
  DEV_LOGIN_TEST_DB: "true",
  DEV_LOGIN_EMAILS: PERFILES_DEV_TEST.join(","),
  DEMO_ENABLED: "false",
  DEMO_OPEN: "false",
  DEMO_PUBLIC_READONLY: "false",
  EMAIL_ENABLED: "false",
  SMTP_HOST: "",
  PROYSOCIAL_DEV_TEST: "1",
};

// Verificación previa: base real, migraciones y perfiles sembrados.
const c = new pkg.Client({ host: env.PGHOST, port: Number(env.PGPORT), user: env.PGUSER, password: env.PGPASSWORD || undefined, database: TEST_DB });
try {
  await c.connect();
} catch (e) {
  fallar(`no se pudo conectar a ${TEST_DB} en el PostgreSQL local (${e.code || "error"}).`);
}
const d = (await c.query("SELECT current_database() AS d")).rows[0].d;
if (d !== TEST_DB) fallar(`la base conectada es ${d}.`);
const mig = (await c.query(`SELECT nombre FROM schema_migrations WHERE nombre IN ('fase28_docente_grupo_matriz.sql','fase29_roles_responsables.sql','fase30_documento_identidad.sql')`)).rows.length;
if (mig !== 3) fallar("proysocial_test no tiene fase28, fase29 y fase30 (ejecute npm run test:db:setup).");
const usuarios = (await c.query(`SELECT COUNT(*)::int n FROM usuarios WHERE LOWER(correo) = ANY($1::text[]) AND estado = 'activo'`, [PERFILES_DEV_TEST])).rows[0].n;
const activo = (await c.query(`SELECT codigo FROM semestres WHERE activo`)).rows[0]?.codigo ?? "(ninguno)";
await c.end();
if (usuarios < PERFILES_DEV_TEST.length) {
  fallar(`solo ${usuarios} de los ${PERFILES_DEV_TEST.length} perfiles existen en ${TEST_DB}. Ejecute primero: npm run seed:dev-test`);
}

console.log(`dev:test · base ${TEST_DB} (local) · semestre activo ${activo} · ${usuarios} perfiles sintéticos · http://localhost:4001`);
console.log("Frontend: en la raíz del proyecto, npm run dev:test → http://localhost:5174 (Ctrl+C para detener este backend).");
const hijo = spawn(process.execPath, ["src/index.js"], { cwd: backendDir, env, stdio: "inherit" });
const parar = () => hijo.kill("SIGINT");
process.on("SIGINT", parar);
process.on("SIGTERM", parar);
hijo.on("exit", (code) => process.exit(code ?? 0));
