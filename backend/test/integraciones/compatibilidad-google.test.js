// Compatibilidad real entre los ID tokens que emite Google, lo que Cloud Run entrega al contenedor y el validador de la API.
// Los tokens se firman con un par RSA local pero tienen EXACTAMENTE los claims que documenta Google (iss, aud, azp, sub, email,
// email_verified, iat, exp). Google no emite claims de grupos ni de scopes en los ID tokens: la autorización por grupo se hace en IAM
// (suplantación de la cuenta lectora), y la API autoriza la cuenta lectora por `sub` y/o correo verificado.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { leerConfig } from "../../src/integraciones/config.js";
import { crearVerificador } from "../../src/integraciones/auth.js";
import { crearApp } from "../../src/integraciones/app.js";
import { generarConsumidores, leerIdentidad } from "../../scripts/integracion-consumidores.js";
import { crearEmisor, envPrueba } from "./helpers/emisor.js";

const URL_SERVICIO = "https://proysocial-integraciones-piloto-806151784585.us-east1.run.app"; // URL determinista (número de proyecto)
const URL_HASH = "https://proysocial-integraciones-piloto-abc123xyz-ue.a.run.app";
const LECTOR = "proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com";
const LECTOR_ID = "112233445566778899001";
const ETL = "proysocial-etl@it-fab-contenido-edu-3.iam.gserviceaccount.com";
const ETL_ID = "109988776655443322110";
const AUD_GCLOUD = "32555940559.apps.googleusercontent.com";

let emisor;
let s;
const ahora = () => Math.floor(Date.now() / 1000);

before(async () => {
  emisor = await crearEmisor();
  const consumidores = generarConsumidores({ lector: `${LECTOR}:${LECTOR_ID}`, procesos: [`etl-datos=${ETL}:${ETL_ID}`] });
  const { config, errores } = leerConfig(envPrueba(emisor, {
    INTEGRACION_AUDIENCIAS: URL_SERVICIO,
    INTEGRACION_EMISORES: JSON.stringify([
      { emisor: "https://accounts.google.com", jwks_uri: emisor.jwksUri },
      { emisor: "accounts.google.com", jwks_uri: emisor.jwksUri },
    ]),
    INTEGRACION_CONSUMIDORES: JSON.stringify(consumidores),
  }));
  assert.deepEqual(errores, []);
  const db = { query: async (sql) => (/semestres/.test(sql) ? { rows: [{ codigo: "2026B" }] } : { rows: [] }) };
  const app = crearApp({ config, db, verificar: crearVerificador({ emisores: config.emisores, audiencias: config.audiencias }),
    esquema: { responsables: true, historialGrupos: true }, registrar: () => {} });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  s = { base: `http://127.0.0.1:${server.address().port}/integraciones/v1`, cerrar: () => new Promise((r) => server.close(r)) };
});
after(async () => { await s?.cerrar(); await emisor?.cerrar(); });

/** Token de una cuenta de servicio suplantada: `gcloud auth print-identity-token --impersonate-service-account=… --audiences=… --include-email`. */
const tokenSuplantado = (extra = {}) => emisor.firmar({
  iss: "https://accounts.google.com", aud: URL_SERVICIO, azp: LECTOR_ID, sub: LECTOR_ID, email: LECTOR, email_verified: true,
  iat: ahora(), exp: ahora() + 3600, ...extra,
});

const meta = (headers) => fetch(`${s.base}/meta`, { headers });
const conToken = (t) => meta({ authorization: `Bearer ${t}` });

test("token de la cuenta lectora suplantada (forma exacta de Google) → 200, consumidor datos-cun-lector", async () => {
  const r = await conToken(tokenSuplantado());
  assert.equal(r.status, 200);
  const d = (await r.json()).datos;
  assert.equal(d.consumidor.id, "datos-cun-lector");
  assert.equal(d.autorizacion, "integracion_lectura_completa");
});

test("los dos valores de `iss` que usa Google son válidos", async () => {
  assert.equal((await conToken(tokenSuplantado({ iss: "accounts.google.com" }))).status, 200);
});

test("autorización por `sub` (uniqueId) aunque el token no traiga email (metadata server sin email / sin --include-email)", async () => {
  const sinEmail = emisor.firmar({ iss: "https://accounts.google.com", aud: URL_SERVICIO, azp: ETL_ID, sub: ETL_ID, iat: ahora(), exp: ahora() + 3600 });
  const r = await conToken(sinEmail);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).datos.consumidor.id, "etl-datos");
});

test("autorización por correo verificado si el `sub` no coincide; con email_verified=false no basta el correo", async () => {
  assert.equal((await conToken(tokenSuplantado({ sub: "999999999999999999999" }))).status, 200);
  assert.equal((await conToken(tokenSuplantado({ sub: "999999999999999999999", email_verified: false }))).status, 403);
});

test("token de USUARIO de gcloud (sin --audiences: aud genérica) → 401; con la URL como aud pero persona no registrada → 403", async () => {
  const usuario = { iss: "https://accounts.google.com", azp: AUD_GCLOUD, sub: "100000000000000000001", email: "persona@cun.edu.co", email_verified: true, hd: "cun.edu.co", iat: ahora(), exp: ahora() + 3600 };
  assert.equal((await conToken(emisor.firmar({ ...usuario, aud: AUD_GCLOUD }))).status, 401);
  assert.equal((await conToken(emisor.firmar({ ...usuario, aud: URL_SERVICIO }))).status, 403, "las personas entran por la cuenta lectora, no por su correo");
});

test("claims de grupo o scope inventados no conceden acceso (Google no los emite y la API no los lee)", async () => {
  const t = emisor.firmar({ iss: "https://accounts.google.com", aud: URL_SERVICIO, sub: "100000000000000000002", email: "otra@cun.edu.co", email_verified: true,
    groups: ["datos@cun.edu.co"], scope: "integracion_lectura_completa", permisos: ["integracion_lectura_completa"], iat: ahora(), exp: ahora() + 3600 });
  assert.equal((await conToken(t)).status, 403);
});

test("audiencia distinta de la configurada (URL con hash, otro servicio, el piloto) → 401", async () => {
  for (const aud of [URL_HASH, "https://proysocial-piloto-806151784585.us-east1.run.app", `${URL_SERVICIO}/integraciones/v1`]) {
    assert.equal((await conToken(tokenSuplantado({ aud }))).status, 401, aud);
  }
});

test("X-Serverless-Authorization: Cloud Run le quita la firma; la API no lo usa y exige Authorization", async () => {
  const t = tokenSuplantado();
  const sinFirma = `${t.split(".").slice(0, 2).join(".")}.`;
  assert.equal((await meta({ "x-serverless-authorization": `Bearer ${sinFirma}` })).status, 401);
  assert.equal((await meta({ "x-serverless-authorization": `Bearer ${t}` })).status, 401, "aunque llegue intacto, solo cuenta Authorization");
  assert.equal((await conToken(sinFirma)).status, 401, "un token sin firma nunca es válido");
  assert.equal((await meta({ authorization: `Bearer ${t}`, "x-serverless-authorization": `Bearer ${sinFirma}` })).status, 200);
});

test("token vencido o firmado con otra llave → 401", async () => {
  assert.equal((await conToken(tokenSuplantado({ iat: ahora() - 7200, exp: ahora() - 3600 }))).status, 401);
  assert.equal((await conToken(emisor.firmarConLlaveNoPublicada({ iss: "https://accounts.google.com", aud: URL_SERVICIO, sub: LECTOR_ID, email: LECTOR, email_verified: true }))).status, 401);
});

test("generador de consumidores: rechaza marcadores sin reemplazar, correos que no son de cuentas de servicio y listas vacías", () => {
  assert.throws(() => leerIdentidad(`${LECTOR}:UNIQUE_ID`, "x"), /uniqueId/);
  assert.throws(() => leerIdentidad("persona@cun.edu.co:112233445566778899001", "x"), /iam\.gserviceaccount\.com/);
  assert.throws(() => generarConsumidores({}), /al menos/);
  assert.throws(() => generarConsumidores({ lector: `${LECTOR}:${LECTOR_ID}`, procesos: [`datos-cun-lector=${ETL}:${ETL_ID}`] }), /repetido/);
  const [c] = generarConsumidores({ lector: `${LECTOR}:${LECTOR_ID}` });
  assert.deepEqual(c.emisores, ["https://accounts.google.com", "accounts.google.com"]);
});
