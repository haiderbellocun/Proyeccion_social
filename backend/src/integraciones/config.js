// Configuración del servidor de integración (API institucional de lectura). Se lee SOLO de variables de entorno con prefijo INTEGRACION_
// y nunca de las variables del piloto (PG*, DATABASE_URL, JWT_SECRET), para que un despliegue no pueda reutilizar por accidente la credencial
// de escritura ni el secreto de sesiones de los nueve perfiles.
import fs from "node:fs";

export const PERMISO_LECTURA_COMPLETA = "integracion_lectura_completa";
export const ENTORNOS = ["sintetico", "institucional"];
// Bases con datos SINTÉTICOS. Solo el entorno «sintetico» (modo piloto de integración) puede usarlas; el «institucional» nunca.
export const BASES_NO_INSTITUCIONALES = ["proysocial_piloto", "proysocial_test", "proysocial_dev", "proysocial_qa"];
export const BASES_SINTETICAS = BASES_NO_INSTITUCIONALES;
export const BASE_TEMPORAL_RE = /^proysocial_itest_\d+_\d+$/; // bases desechables de scripts/test-aislado.js
// Toda base de este servicio es de ProySocial: impide apuntar por error a otra base de la instancia (p. ej. SIPRA).
export const BASE_PROYSOCIAL_RE = /^proysocial_[a-z0-9_]{1,50}$/;
export const PREFIJOS_SINTETICOS_POR_OMISION = ["00999", "TST"];
// Audiencia genérica de los ID tokens de usuario de gcloud: cualquier cuenta de Google puede obtenerla; no identifica a este servicio.
export const AUDIENCIAS_GENERICAS = ["32555940559.apps.googleusercontent.com"];

/** ¿Puede `entorno` usar la base `base`? Devuelve el motivo del rechazo o null. Se aplica a la configuración y a current_database(). */
export function motivoBaseNoPermitida(entorno, base) {
  if (!BASE_PROYSOCIAL_RE.test(String(base || ""))) return `La base «${base}» no es de ProySocial (se exige el prefijo proysocial_).`;
  const sintetica = BASES_SINTETICAS.includes(base) || BASE_TEMPORAL_RE.test(base);
  if (entorno === "institucional" && sintetica) return `El entorno institucional no puede usar la base sintética ${base}.`;
  if (entorno === "sintetico" && !sintetica) return `El entorno sintético solo puede usar ${BASES_SINTETICAS.join(", ")} o una base temporal de pruebas (no ${base}).`;
  return null;
}

// Emisor por omisión: Google (ID tokens de cuentas de servicio y de usuarios de Google Workspace). Ambos valores de `iss` son válidos en Google.
export const EMISORES_GOOGLE = [
  { emisor: "https://accounts.google.com", jwks_uri: "https://www.googleapis.com/oauth2/v3/certs" },
  { emisor: "accounts.google.com", jwks_uri: "https://www.googleapis.com/oauth2/v3/certs" },
];

// Variables que NO pueden existir en este servicio: activarían (o delatarían) el modo demostración, el acceso de desarrollo o el secreto de
// sesiones del piloto. Con cualquiera de ellas el servidor no arranca.
const PROHIBIDAS_SI_VERDADERAS = ["DEMO_ENABLED", "DEMO_OPEN", "DEMO_PUBLIC_READONLY", "DEMO_PRUEBAS_PUBLICAS", "DEV_LOGIN_ENABLED"];
const PROHIBIDAS_SI_DEFINIDAS = ["JWT_SECRET", "DATABASE_URL", "DEMO_ACCESS_KEY"];

const verdadero = (v) => ["true", "1", "yes", "si", "sí"].includes(String(v ?? "").trim().toLowerCase());
const lista = (v) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const entero = (v, def, min, max) => {
  if (v == null || String(v).trim() === "") return def;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
};
const esLocal = (host) => ["localhost", "127.0.0.1", "::1", "[::1]"].includes(String(host || "").toLowerCase());

/** Valida y normaliza la lista de consumidores autorizados. Devuelve { consumidores, errores }. */
export function validarConsumidores(crudo) {
  const errores = [];
  let datos;
  try {
    datos = typeof crudo === "string" ? JSON.parse(crudo) : crudo;
  } catch {
    return { consumidores: [], errores: ["La lista de consumidores no es JSON válido."] };
  }
  if (!Array.isArray(datos)) return { consumidores: [], errores: ["La lista de consumidores debe ser un arreglo JSON."] };
  const ids = new Set();
  const consumidores = [];
  datos.forEach((c, i) => {
    const pref = `Consumidor #${i + 1}`;
    if (!c || typeof c !== "object") return errores.push(`${pref}: debe ser un objeto.`);
    const id = String(c.id ?? "").trim();
    if (!/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(id)) return errores.push(`${pref}: id inválido (minúsculas, dígitos, . _ -; 3 a 64 caracteres).`);
    if (ids.has(id)) return errores.push(`${pref}: id repetido «${id}».`);
    ids.add(id);
    if (!["servicio", "persona"].includes(c.tipo)) return errores.push(`${pref} (${id}): tipo debe ser «servicio» o «persona».`);
    const correos = Array.isArray(c.correos) ? c.correos.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : [];
    const sujetos = Array.isArray(c.sujetos) ? c.sujetos.map((x) => String(x).trim()).filter(Boolean) : [];
    if (correos.length === 0 && sujetos.length === 0) return errores.push(`${pref} (${id}): indique al menos un correo o un sujeto (sub) autorizado.`);
    if (correos.some((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x))) return errores.push(`${pref} (${id}): hay correos con formato inválido.`);
    const permisos = Array.isArray(c.permisos) ? c.permisos.map(String) : [];
    if (!permisos.includes(PERMISO_LECTURA_COMPLETA)) return errores.push(`${pref} (${id}): debe declarar el permiso ${PERMISO_LECTURA_COMPLETA}.`);
    const emisores = Array.isArray(c.emisores) ? c.emisores.map(String) : null;
    consumidores.push({ id, tipo: c.tipo, correos, sujetos, permisos, emisores, activo: c.activo !== false, descripcion: c.descripcion ? String(c.descripcion).slice(0, 200) : null });
  });
  if (!errores.length && !consumidores.some((c) => c.activo)) errores.push("No hay ningún consumidor activo.");
  return { consumidores, errores };
}

/** Lee la configuración desde `env`. Nunca lanza: devuelve { config, errores } para que el arranque informe TODO lo que falta. */
export function leerConfig(env = process.env, { leerArchivo = (p) => fs.readFileSync(p, "utf8") } = {}) {
  const errores = [];
  for (const k of PROHIBIDAS_SI_VERDADERAS) if (verdadero(env[k])) errores.push(`${k} está activa: este servicio no admite modo demostración ni acceso de desarrollo.`);
  for (const k of PROHIBIDAS_SI_DEFINIDAS) if (String(env[k] ?? "").trim() !== "") errores.push(`${k} está definida: este servicio no usa el secreto de sesiones ni la conexión del piloto.`);

  const entorno = String(env.INTEGRACION_ENTORNO ?? "").trim();
  if (!ENTORNOS.includes(entorno)) errores.push(`INTEGRACION_ENTORNO debe ser ${ENTORNOS.join(" o ")}.`);
  const produccion = String(env.NODE_ENV ?? "") === "production";

  const audiencias = lista(env.INTEGRACION_AUDIENCIAS);
  if (audiencias.length === 0) errores.push("INTEGRACION_AUDIENCIAS es obligatoria (URL del servicio de integración).");
  if (audiencias.includes("proysocial-web")) errores.push("INTEGRACION_AUDIENCIAS no puede incluir la audiencia de las sesiones del piloto.");
  if (audiencias.some((a) => AUDIENCIAS_GENERICAS.includes(a))) errores.push("INTEGRACION_AUDIENCIAS no puede incluir la audiencia genérica de gcloud: use la URL del servicio (tokens con --audiences).");

  let emisores = EMISORES_GOOGLE;
  if (String(env.INTEGRACION_EMISORES ?? "").trim()) {
    try {
      emisores = JSON.parse(env.INTEGRACION_EMISORES);
      if (!Array.isArray(emisores) || !emisores.length) throw new Error();
    } catch {
      errores.push("INTEGRACION_EMISORES debe ser un arreglo JSON de { emisor, jwks_uri }.");
      emisores = [];
    }
  }
  for (const e of emisores) {
    let u;
    try { u = new URL(String(e?.jwks_uri ?? "")); } catch { errores.push(`Emisor «${e?.emisor}»: jwks_uri inválida.`); continue; }
    if (!e.emisor || typeof e.emisor !== "string") errores.push("Cada emisor necesita el campo «emisor».");
    if (e.emisor === "proysocial-api") errores.push("El emisor de las sesiones del piloto (proysocial-api) no está permitido.");
    if (u.protocol !== "https:" && !(u.protocol === "http:" && esLocal(u.hostname) && !produccion)) {
      errores.push(`Emisor «${e.emisor}»: jwks_uri debe usar https (http solo en localhost fuera de producción).`);
    }
  }

  let crudoConsumidores = env.INTEGRACION_CONSUMIDORES;
  if (env.INTEGRACION_CONSUMIDORES_ARCHIVO) {
    try { crudoConsumidores = leerArchivo(env.INTEGRACION_CONSUMIDORES_ARCHIVO); } catch { errores.push("No se pudo leer INTEGRACION_CONSUMIDORES_ARCHIVO."); }
  }
  let consumidores = [];
  if (!String(crudoConsumidores ?? "").trim()) errores.push("Defina INTEGRACION_CONSUMIDORES o INTEGRACION_CONSUMIDORES_ARCHIVO (lista de identidades autorizadas).");
  else {
    const v = validarConsumidores(crudoConsumidores);
    consumidores = v.consumidores;
    errores.push(...v.errores);
  }

  const instancia = String(env.INTEGRACION_INSTANCE_CONNECTION_NAME ?? "").trim();
  const db = {
    host: instancia ? `/cloudsql/${instancia}` : String(env.INTEGRACION_PGHOST ?? "").trim(),
    port: instancia ? undefined : entero(env.INTEGRACION_PGPORT, 5432, 1, 65535),
    database: String(env.INTEGRACION_PGDATABASE ?? "").trim(),
    user: String(env.INTEGRACION_PGUSER ?? "").trim(),
    password: env.INTEGRACION_PGPASSWORD ? String(env.INTEGRACION_PGPASSWORD) : undefined,
    ssl: verdadero(env.INTEGRACION_PGSSL) ? { rejectUnauthorized: false } : undefined,
    max: entero(env.INTEGRACION_PGPOOL_MAX, 4, 1, 20),
    statementTimeoutMs: entero(env.INTEGRACION_STATEMENT_TIMEOUT_MS, 30000, 1000, 120000),
  };
  if (!db.host) errores.push("Defina INTEGRACION_PGHOST o INTEGRACION_INSTANCE_CONNECTION_NAME.");
  if (!db.database) errores.push("INTEGRACION_PGDATABASE es obligatoria.");
  if (!db.user) errores.push("INTEGRACION_PGUSER es obligatoria (usuario PostgreSQL de SOLO LECTURA).");
  if (Number.isNaN(db.port) || Number.isNaN(db.max) || Number.isNaN(db.statementTimeoutMs)) errores.push("Valores numéricos de conexión inválidos.");

  // Base esperada: declaración explícita y separada del nombre de conexión. Deben coincidir aquí y con current_database() al arrancar.
  const baseEsperada = String(env.INTEGRACION_BASE_ESPERADA ?? "").trim();
  if (!baseEsperada) errores.push("INTEGRACION_BASE_ESPERADA es obligatoria (nombre exacto de la base autorizada para este entorno).");
  else if (db.database && baseEsperada !== db.database) errores.push("INTEGRACION_BASE_ESPERADA no coincide con INTEGRACION_PGDATABASE.");
  if (baseEsperada && ENTORNOS.includes(entorno)) {
    const motivo = motivoBaseNoPermitida(entorno, baseEsperada);
    if (motivo) errores.push(motivo);
  }
  const prefijosSinteticos = String(env.INTEGRACION_PREFIJOS_SINTETICOS ?? "").trim() ? lista(env.INTEGRACION_PREFIJOS_SINTETICOS) : PREFIJOS_SINTETICOS_POR_OMISION;
  if (prefijosSinteticos.some((x) => !/^[0-9A-Z]{3,10}$/.test(x))) errores.push("INTEGRACION_PREFIJOS_SINTETICOS: prefijos de 3 a 10 caracteres [0-9A-Z].");

  const limites = {
    porMinuto: entero(env.INTEGRACION_PETICIONES_POR_MINUTO, 600, 1, 100000),
    concurrenciaPorConsumidor: entero(env.INTEGRACION_CONCURRENCIA_CONSUMIDOR, 4, 1, 100),
    concurrenciaGlobal: entero(env.INTEGRACION_CONCURRENCIA_GLOBAL, 16, 1, 500),
  };
  if (Object.values(limites).some(Number.isNaN)) errores.push("Límites operativos inválidos.");

  const puerto = entero(env.PORT ?? env.INTEGRACION_PUERTO, 8080, 0, 65535);
  if (Number.isNaN(puerto)) errores.push("PORT inválido.");

  return {
    config: { entorno, produccion, audiencias, emisores, consumidores, db, baseEsperada, prefijosSinteticos, limites, puerto, versionContrato: "1.0.0" },
    errores,
  };
}
