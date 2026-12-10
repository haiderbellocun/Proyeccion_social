// Servidor LOCAL de la API de integración para probar con Bruno, Postman o Python. SOLO para bases de prueba en localhost.
//
//   node scripts/integracion-local.js            (usa PGHOST/PGUSER/… de backend/.env con PGDATABASE=proysocial_test por omisión)
//   node scripts/integracion-local.js --base=proysocial_dev
//
// Qué hace:
//   1. Exige PGHOST local y una base de la lista de pruebas (nunca proysocial_piloto ni bases remotas).
//   2. Crea un rol PostgreSQL TEMPORAL con contraseña aleatoria (no se guarda en ningún archivo) y le aplica el GRANT de solo lectura.
//   3. Levanta un emisor OIDC local con una llave RSA efímera y la API en http://localhost:4100/integraciones/v1.
//   4. Imprime tokens de prueba de 1 hora: `token` (consumidor autorizado), `tokenNoAutorizado` y `tokenPiloto` (deben ser rechazados).
//   5. Con Ctrl+C cierra todo y elimina el rol temporal.
//
//   --simular-google[=<segundos de vida del token>]  además acepta tokens con los EMISORES de Google (iss accounts.google.com) y la
//        audiencia http://localhost:<puerto>, autoriza la cuenta lectora ficticia de scripts/integracion-consumidores.js y sirve
//        GET http://127.0.0.1:<p>/token, que imita a IAM (token de la cuenta lectora suplantada, con --include-email). Sirve para probar
//        el cliente Python (PROYSOCIAL_CREDENCIAL=comando) con obtención y renovación real de tokens.
// Nada de esto sirve fuera de esta máquina: la llave privada vive solo en memoria.
import "dotenv/config";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import pkg from "pg";
import { leerConfig } from "../src/integraciones/config.js";
import { crearPool, tablaLegible, verificarRolSoloLectura } from "../src/integraciones/db.js";
import { crearVerificador } from "../src/integraciones/auth.js";
import { crearApp } from "../src/integraciones/app.js";
import { aplicarGrantsIntegracion } from "./integracion-grants.js";
import { CONSUMIDORES_PRUEBA, crearEmisor, envPrueba } from "../test/integraciones/helpers/emisor.js";
import { generarConsumidores } from "./integracion-consumidores.js";

const BASES_PERMITIDAS = ["proysocial_test", "proysocial_dev", "proysocial_qa"];
const HOSTS_LOCALES = ["localhost", "127.0.0.1", "::1"];
const base = process.argv.find((a) => a.startsWith("--base="))?.slice(7) || "proysocial_test";
const puerto = Number(process.argv.find((a) => a.startsWith("--puerto="))?.slice(9) || 4100);
const host = process.env.PGHOST || "localhost";
const argGoogle = process.argv.find((a) => a.startsWith("--simular-google"));
const vidaToken = argGoogle ? Number(argGoogle.split("=")[1] || 3600) : 0;
const LECTOR_LOCAL = "proysocial-datos-lector@proyecto-local-01.iam.gserviceaccount.com";
const LECTOR_LOCAL_ID = "112233445566778899001";

if (!BASES_PERMITIDAS.includes(base)) { console.error(`Base no permitida: ${base}. Use una de: ${BASES_PERMITIDAS.join(", ")}.`); process.exit(1); }
if (!HOSTS_LOCALES.includes(host)) { console.error(`PGHOST debe ser local (actual: ${host}).`); process.exit(1); }
if (process.env.DATABASE_URL) { console.error("Quite DATABASE_URL: este lanzador usa variables PG*."); process.exit(1); }

const rol = `proysocial_integ_local_${process.pid}`;
const clave = crypto.randomBytes(24).toString("hex");
const admin = new pkg.Pool({ host, port: Number(process.env.PGPORT || 5432), database: base, user: process.env.PGUSER, password: process.env.PGPASSWORD || undefined, max: 1 });

let emisor;
let lectura;
let server;
async function limpiar() {
  await new Promise((r) => (server ? server.close(r) : r()));
  await lectura?.end().catch(() => {});
  await emisor?.cerrar().catch(() => {});
  await admin.query(`DROP OWNED BY ${rol}`).catch(() => {});
  await admin.query(`DROP ROLE IF EXISTS ${rol}`).catch((e) => console.error(`No se pudo eliminar ${rol}: ${e.message}`));
  await admin.end().catch(() => {});
}

try {
  const d = (await admin.query("SELECT current_database() AS d")).rows[0].d;
  if (d !== base) throw new Error(`Conectado a ${d}, se esperaba ${base}.`);
  // Roles temporales huérfanos de ejecuciones anteriores (p. ej. proceso terminado sin Ctrl+C en Windows).
  for (const { rolname } of (await admin.query(`SELECT rolname FROM pg_roles WHERE rolname ~ '^proysocial_integ_local_[0-9]+$'`)).rows) {
    await admin.query(`DROP OWNED BY ${rolname}`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS ${rolname}`).catch(() => {});
  }
  await admin.query(`CREATE ROLE ${rol} LOGIN PASSWORD '${clave}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
  await aplicarGrantsIntegracion(admin, { rol });

  const ahora = () => Math.floor(Date.now() / 1000);
  emisor = await crearEmisor(vidaToken ? {
    emitirToken: () => ({ iss: "https://accounts.google.com", aud: `http://localhost:${puerto}`, azp: LECTOR_LOCAL_ID, sub: LECTOR_LOCAL_ID,
      email: LECTOR_LOCAL, email_verified: true, iat: ahora(), exp: ahora() + vidaToken }),
  } : {});
  const extraGoogle = vidaToken ? {
    INTEGRACION_AUDIENCIAS: `${envPrueba(emisor).INTEGRACION_AUDIENCIAS},http://localhost:${puerto}`,
    INTEGRACION_EMISORES: JSON.stringify([...emisor.emisores, { emisor: "https://accounts.google.com", jwks_uri: emisor.jwksUri }, { emisor: "accounts.google.com", jwks_uri: emisor.jwksUri }]),
    INTEGRACION_CONSUMIDORES: JSON.stringify([...CONSUMIDORES_PRUEBA, ...generarConsumidores({ lector: `${LECTOR_LOCAL}:${LECTOR_LOCAL_ID}` })]),
  } : {};
  const { config, errores } = leerConfig(envPrueba(emisor, {
    ...extraGoogle,
    INTEGRACION_PGHOST: host, INTEGRACION_PGPORT: process.env.PGPORT || "5432", INTEGRACION_PGDATABASE: base, INTEGRACION_BASE_ESPERADA: base,
    INTEGRACION_PGUSER: rol, INTEGRACION_PGPASSWORD: clave, INTEGRACION_PUERTO: String(puerto),
  }));
  if (errores.length) throw new Error(errores.join(" | "));
  lectura = crearPool(config.db);
  const v = await verificarRolSoloLectura(lectura, { entorno: config.entorno, baseEsperada: config.baseEsperada, prefijosSinteticos: config.prefijosSinteticos });
  if (v.problemas.length) throw new Error(v.problemas.join(" | "));
  const esquema = { responsables: await tablaLegible(lectura, "docente_responsables"), historialGrupos: await tablaLegible(lectura, "docente_grupo_matriz") };
  const app = crearApp({ config, db: lectura, verificar: crearVerificador({ emisores: config.emisores, audiencias: config.audiencias }), esquema });
  server = app.listen(puerto, "127.0.0.1");
  await new Promise((r, x) => { server.once("listening", r); server.once("error", x); });

  const tokenPiloto = jwt.sign({ role: "admin", scope: "demo" }, crypto.randomBytes(32).toString("hex"), { algorithm: "HS256", subject: "1", issuer: "proysocial-api", audience: "proysocial-web", expiresIn: "1h" });
  console.log(`\nAPI de integración LOCAL en http://localhost:${puerto}/integraciones/v1  (base ${base}, rol temporal de solo lectura ${rol})`);
  console.log("Tokens de PRUEBA (1 h, llave efímera; cópielos como variables secretas del entorno Bruno «local-proysocial_test»):\n");
  console.log(`token=${emisor.firmar()}\n`);
  console.log(`tokenNoAutorizado=${emisor.firmar({ sub: "desconocido", email: "no.registrado@cun.test" })}\n`);
  console.log(`tokenPiloto=${tokenPiloto}\n`);
  if (vidaToken) {
    console.log("Cliente Python (modo que imita a Google; el token se obtiene y renueva con un comando, como con gcloud):");
    console.log(`  PROYSOCIAL_API_URL=http://localhost:${puerto}`);
    console.log("  PROYSOCIAL_CREDENCIAL=comando");
    console.log(`  PROYSOCIAL_TOKEN_COMANDO=curl -s ${emisor.urlToken}\n`);
  }
  console.log("Ctrl+C para detener (elimina el rol temporal).");
} catch (error) {
  console.error(`No se pudo iniciar: ${error.message}`);
  await limpiar();
  process.exit(1);
}

for (const s of ["SIGINT", "SIGTERM"]) process.on(s, async () => { await limpiar(); process.exit(0); });
