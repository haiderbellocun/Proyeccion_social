// Autenticación y autorización de la API de integración.
//
// Autenticación: ID token OIDC firmado con RS256 por un emisor permitido (por omisión Google: cuentas de servicio y personas de Google
// Workspace). Se valida firma (JWKS del emisor, con caché), `iss`, `aud` (audiencia PROPIA de este entorno), `exp`, `nbf` e `iat`.
// Los tokens del piloto (HS256, iss=proysocial-api, aud=proysocial-web, scope=demo de los nueve perfiles) se rechazan siempre: el algoritmo,
// el emisor y la audiencia no coinciden, y este servicio ni siquiera conoce JWT_SECRET.
//
// Autorización: lectura completa institucional. Un consumidor está autorizado si su identidad (correo verificado o `sub`) figura en la lista
// de consumidores ACTIVOS con el permiso `integracion_lectura_completa`. No hay filtros por rol funcional de ProySocial: todo consumidor
// autorizado lee el catálogo completo. La API sigue siendo de solo lectura.
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { ErrorApi } from "./errores.js";
import { PERMISO_LECTURA_COMPLETA } from "./config.js";

const TOLERANCIA_S = 60;
const REFRESCO_MIN_MS = 60_000;
const CACHE_POR_OMISION_MS = 60 * 60 * 1000;

const noAutenticado = (detalle = "Token ausente, inválido, vencido o emitido para otra audiencia.") =>
  new ErrorApi(401, "no_autenticado", detalle, { encabezados: { "WWW-Authenticate": 'Bearer realm="proysocial-integraciones", error="invalid_token"' } });

/** Caché de llaves públicas por emisor (JWKS). `obtener` es inyectable para pruebas. */
export function crearAlmacenLlaves({ obtener = (url) => fetch(url, { headers: { accept: "application/json" } }), ahora = () => Date.now() } = {}) {
  const porUri = new Map(); // uri -> { llaves: Map(kid -> KeyObject), vence, ultimoIntento }
  async function cargar(uri) {
    const anterior = porUri.get(uri);
    const t = ahora();
    if (anterior && t - anterior.ultimoIntento < REFRESCO_MIN_MS) return anterior;
    const res = await obtener(uri);
    if (!res.ok) throw new Error(`JWKS ${res.status}`);
    const cuerpo = await res.json();
    const llaves = new Map();
    for (const jwk of Array.isArray(cuerpo?.keys) ? cuerpo.keys : []) {
      if (jwk.kty !== "RSA" || !jwk.kid || (jwk.use && jwk.use !== "sig") || (jwk.alg && jwk.alg !== "RS256")) continue;
      try { llaves.set(jwk.kid, crypto.createPublicKey({ key: { kty: jwk.kty, n: jwk.n, e: jwk.e }, format: "jwk" })); } catch { /* llave inválida: se ignora */ }
    }
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers?.get?.("cache-control") || "")?.[1]);
    const entrada = { llaves, vence: t + (Number.isFinite(maxAge) ? maxAge * 1000 : CACHE_POR_OMISION_MS), ultimoIntento: t };
    porUri.set(uri, entrada);
    return entrada;
  }
  return {
    async llave(uri, kid) {
      let e = porUri.get(uri);
      if (!e || ahora() > e.vence || !e.llaves.has(kid)) {
        try { e = await cargar(uri); } catch { e = porUri.get(uri); }
      }
      return e?.llaves.get(kid) ?? null;
    },
  };
}

/**
 * Verificador de tokens. Devuelve una función async (token) => principal { emisor, sujeto, correo, correo_verificado, hd }.
 * Lanza ErrorApi 401 ante cualquier problema (mismo mensaje para todos: la causa precisa queda en `error.causa` para la bitácora).
 */
export function crearVerificador({ emisores, audiencias, almacen = crearAlmacenLlaves() }) {
  const porEmisor = new Map(emisores.map((e) => [e.emisor, e.jwks_uri]));
  const emisoresPermitidos = [...porEmisor.keys()];
  const fallar = (causa) => { const e = noAutenticado(); e.causa = causa; throw e; };
  return async function verificar(token) {
    if (!token || typeof token !== "string" || token.length > 8192) fallar("token_ausente");
    const decodificado = jwt.decode(token, { complete: true });
    if (!decodificado || typeof decodificado.payload !== "object") fallar("token_malformado");
    const { header, payload } = decodificado;
    if (header.alg !== "RS256") fallar("algoritmo_no_permitido");
    if (!header.kid) fallar("sin_kid");
    if (payload.scope === "demo" || payload.iss === "proysocial-api") fallar("token_del_piloto");
    const uri = porEmisor.get(payload.iss);
    if (!uri) fallar("emisor_no_permitido");
    const llave = await almacen.llave(uri, header.kid);
    if (!llave) fallar("llave_desconocida");
    let claims;
    try {
      claims = jwt.verify(token, llave, { algorithms: ["RS256"], audience: audiencias, issuer: emisoresPermitidos, clockTolerance: TOLERANCIA_S });
    } catch (error) {
      fallar(error?.name === "TokenExpiredError" ? "vencido" : error?.name === "NotBeforeError" ? "aun_no_valido" : "firma_o_claims_invalidos");
    }
    if (!claims.sub) fallar("sin_sujeto");
    if (claims.iat && claims.iat * 1000 > Date.now() + TOLERANCIA_S * 1000) fallar("iat_futuro");
    return {
      emisor: claims.iss,
      sujeto: String(claims.sub),
      correo: claims.email ? String(claims.email).toLowerCase() : null,
      correo_verificado: claims.email_verified === true || claims.email_verified === "true",
      hd: claims.hd ?? null,
    };
  };
}

/** Busca el consumidor autorizado para un principal. Lanza 403 si no está en la lista, está inactivo o no tiene lectura completa. */
export function autorizar(consumidores, principal) {
  const coincide = (c) => {
    if (c.emisores && !c.emisores.includes(principal.emisor)) return false;
    if (c.sujetos.includes(principal.sujeto)) return true;
    return Boolean(principal.correo && principal.correo_verificado && c.correos.includes(principal.correo));
  };
  const c = consumidores.find(coincide);
  if (!c || !c.activo || !c.permisos.includes(PERMISO_LECTURA_COMPLETA)) {
    const e = new ErrorApi(403, "cliente_no_autorizado", "La identidad autenticada no está autorizada para la API institucional de ProySocial.");
    e.causa = !c ? "no_registrado" : !c.activo ? "inactivo" : "sin_permiso";
    throw e;
  }
  return { id: c.id, tipo: c.tipo, permisos: c.permisos };
}

/** Middleware: exige Bearer, verifica y autoriza. Deja req.consumidor y req.principal. */
export function middlewareAutenticacion({ verificar, consumidores }) {
  return async (req, _res, next) => {
    try {
      const m = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/i.exec(String(req.get("authorization") || ""));
      if (!m) { const e = noAutenticado("Debe enviar Authorization: Bearer <ID token>."); e.causa = "token_ausente"; throw e; }
      req.principal = await verificar(m[1]);
      req.consumidor = autorizar(consumidores, req.principal);
      next();
    } catch (error) {
      req.causaRechazo = error?.causa ?? null;
      next(error);
    }
  };
}
