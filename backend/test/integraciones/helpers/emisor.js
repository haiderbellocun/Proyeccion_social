// Emisor OIDC de PRUEBA: par RSA efímero en memoria y JWKS servido en 127.0.0.1. No usa credenciales reales ni servicios externos.
import crypto from "node:crypto";
import http from "node:http";
import jwt from "jsonwebtoken";

export const EMISOR_PRUEBA = "https://emisor-pruebas.proysocial.local";
export const AUDIENCIA_PRUEBA = "https://proysocial-integraciones-pruebas.local";

/**
 * `emitirToken` (opcional, solo el lanzador local): función que devuelve los claims de un token nuevo. Con ella el emisor también sirve
 * GET /token en 127.0.0.1 e imita a IAM Credentials (generateIdToken) para probar el cliente Python con renovación real de tokens.
 */
export async function crearEmisor({ kid = "llave-prueba-1", emitirToken = null } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  const otro = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }); // llave NO publicada (firma inválida)
  let solicitudesJwks = 0;
  let tokensEmitidos = 0;
  const server = http.createServer((req, res) => {
    if (emitirToken && req.url === "/token") {
      tokensEmitidos += 1;
      console.log(JSON.stringify({ evento: "emisor_local_token", n: tokensEmitidos }));
      res.setHeader("content-type", "text/plain");
      return res.end(jwt.sign(emitirToken(), privateKey, { algorithm: "RS256", keyid: kid, noTimestamp: true }));
    }
    if (req.url !== "/jwks") { res.statusCode = 404; return res.end(); }
    solicitudesJwks += 1;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "public, max-age=300");
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const jwksUri = `http://127.0.0.1:${server.address().port}/jwks`;
  const ahora = () => Math.floor(Date.now() / 1000);
  return {
    jwksUri,
    publicKey,
    get solicitudesJwks() { return solicitudesJwks; },
    get tokensEmitidos() { return tokensEmitidos; },
    urlToken: `http://127.0.0.1:${server.address().port}/token`,
    emisores: [{ emisor: EMISOR_PRUEBA, jwks_uri: jwksUri }],
    /** Firma un ID token RS256. `claims` sobrescribe los valores por omisión. */
    firmar(claims = {}, { llave = privateKey, kidHeader = kid, alg = "RS256" } = {}) {
      const base = { iss: EMISOR_PRUEBA, aud: AUDIENCIA_PRUEBA, sub: "sa-etl-1", email: "etl@datos.cun.test", email_verified: true, iat: ahora(), exp: ahora() + 3600 };
      return jwt.sign({ ...base, ...claims }, llave, { algorithm: alg, keyid: kidHeader, noTimestamp: true });
    },
    firmarConLlaveNoPublicada(claims = {}) { return this.firmar(claims, { llave: otro.privateKey }); },
    cerrar: () => new Promise((r) => server.close(r)),
  };
}

export const CONSUMIDORES_PRUEBA = [
  { id: "datos-etl", tipo: "servicio", correos: ["etl@datos.cun.test"], permisos: ["integracion_lectura_completa"] },
  { id: "analista-datos", tipo: "persona", correos: ["analista.datos@cun.test"], permisos: ["integracion_lectura_completa"] },
  { id: "revocado", tipo: "persona", correos: ["revocado@cun.test"], permisos: ["integracion_lectura_completa"], activo: false },
  { id: "por-sujeto", tipo: "servicio", sujetos: ["1234567890"], permisos: ["integracion_lectura_completa"] },
];

export function envPrueba(emisor, extra = {}) {
  return {
    INTEGRACION_ENTORNO: "sintetico",
    INTEGRACION_AUDIENCIAS: AUDIENCIA_PRUEBA,
    INTEGRACION_EMISORES: JSON.stringify(emisor.emisores),
    INTEGRACION_CONSUMIDORES: JSON.stringify(CONSUMIDORES_PRUEBA),
    INTEGRACION_PGHOST: "localhost",
    INTEGRACION_PGDATABASE: "proysocial_test",
    INTEGRACION_BASE_ESPERADA: "proysocial_test",
    INTEGRACION_PGUSER: "proysocial_integracion",
    ...extra,
  };
}
