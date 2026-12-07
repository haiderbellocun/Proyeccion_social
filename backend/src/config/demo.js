// Modo DEMOSTRACIÓN del piloto (solo lectura, usuarios sintéticos). Es independiente del acceso de desarrollo (config/devLogin.js) y de Google
// OAuth. Solo existe si DEMO_ENABLED=true, hay clave configurada y la base conectada se llama exactamente "proysocial_piloto".
import crypto from "node:crypto";
import { pool } from "../db.js";

export const DEMO_DB = "proysocial_piloto";
// Lista cerrada: la demostración no puede entrar con ningún otro usuario, aunque exista en la base.
export const DEMO_EMAILS = [
  "admin@proysocial.local",
  "maria.rodriguez@proysocial.local",
  "carlos.mendoza@proysocial.local",
  "andres.torres@proysocial.local",
  "laura.gomez@proysocial.local",
];
export const DEMO_MIN_KEY_LENGTH = 12;

// ── Modo de PRUEBAS PÚBLICAS (DEMO_PRUEBAS_PUBLICAS=true) ──
// Cualquiera con el enlace elige uno de NUEVE perfiles sintéticos con un clic, sin clave, y opera con los permisos REALES de su rol (el backend
// aplica permisos y alcance como siempre). Es una función exclusiva del piloto público con datos ficticios, NO un sistema de autenticación.
// Solo se activa sobre la base proysocial_piloto, sin acceso de desarrollo, sin DEMO_OPEN ni DEMO_PUBLIC_READONLY y con el correo apagado.
export const DOMINIO_SINTETICO = "@proysocial.local";
export const PRUEBAS_EMAILS = [
  ...DEMO_EMAILS,
  "coordinacion@proysocial.local",
  "gestor@proysocial.local",
  "analista@proysocial.local",
  "auxiliar@proysocial.local",
];
/** Prefijo obligatorio de los documentos de identidad en pruebas públicas: garantiza que sean ficticios (ninguna cédula real empieza así). */
export const PREFIJO_DOCUMENTO_FICTICIO = "00999";
export const AVISO_PRUEBAS = "ENTORNO DE PRUEBAS — DATOS FICTICIOS";

export function demoPruebas(env = process.env) {
  return String(env.DEMO_PRUEBAS_PUBLICAS || "").toLowerCase() === "true";
}

/**
 * Lista cerrada de perfiles que se ofrecen en el selector, en cualquier modo: los cinco originales y, si existen en la base, los cuatro
 * administrativos de prueba (en una base con solo los cinco, el selector muestra exactamente los cinco, como antes).
 */
export function demoEmails(_env = process.env) {
  return PRUEBAS_EMAILS;
}

/** Modo abierto (DEMO_OPEN=true): se elige usuario sin clave y la sesión puede escribir. Solo para datos sintéticos de pruebas con revisores. */
export function demoAbierto(env = process.env) {
  return String(env.DEMO_OPEN || "").toLowerCase() === "true";
}

/**
 * Acceso PÚBLICO de solo lectura (DEMO_PUBLIC_READONLY=true): cualquiera con el enlace elige uno de los cinco perfiles sintéticos SIN clave.
 * La ausencia de clave no da escritura: las sesiones siguen siendo "demo" (solo lectura, bloqueo en requireAuth). Es incompatible con
 * DEMO_OPEN (que sí escribe) y solo se mantiene mientras la base contenga exclusivamente los cinco usuarios sintéticos (ver demoDisponible).
 */
export function demoPublico(env = process.env) {
  return String(env.DEMO_PUBLIC_READONLY || "").toLowerCase() === "true";
}

/** ¿Se permite montar el modo demostración? Devuelve las razones por las que NO. La base se verifica aparte, en demoDisponible(). */
export function demoStatus(env = process.env) {
  const razones = [];
  if (String(env.DEMO_ENABLED || "").toLowerCase() !== "true") razones.push("DEMO_ENABLED no es 'true'");
  if (String(env.DEV_LOGIN_ENABLED || "").toLowerCase() === "true") razones.push("DEV_LOGIN_ENABLED=true (incompatible con la demostración)");
  if (demoPublico(env) && demoAbierto(env)) razones.push("DEMO_PUBLIC_READONLY es incompatible con DEMO_OPEN (el acceso público nunca puede escribir)");
  if (demoPruebas(env)) {
    if (demoAbierto(env)) razones.push("DEMO_PRUEBAS_PUBLICAS es incompatible con DEMO_OPEN (escritura sin restricciones)");
    if (demoPublico(env)) razones.push("DEMO_PRUEBAS_PUBLICAS es incompatible con DEMO_PUBLIC_READONLY (use solo uno de los dos modos)");
    if (String(env.EMAIL_ENABLED || "").toLowerCase() === "true") razones.push("DEMO_PRUEBAS_PUBLICAS exige EMAIL_ENABLED distinto de 'true' (sin envíos externos)");
    if (env.DATABASE_URL) razones.push("DEMO_PRUEBAS_PUBLICAS exige conexión por PGDATABASE (sin DATABASE_URL)");
    if (!env.PGDATABASE) razones.push(`PGDATABASE debe ser exactamente ${DEMO_DB}`);
  }
  if (!demoAbierto(env) && !demoPublico(env) && !demoPruebas(env) && String(env.DEMO_ACCESS_KEY || "").trim().length < DEMO_MIN_KEY_LENGTH) razones.push(`DEMO_ACCESS_KEY ausente o menor de ${DEMO_MIN_KEY_LENGTH} caracteres`);
  if (String(env.JWT_SECRET || "").trim().length < 32) razones.push("JWT_SECRET menor de 32 caracteres");
  if (env.PGDATABASE && env.PGDATABASE !== DEMO_DB) razones.push(`PGDATABASE debe ser exactamente ${DEMO_DB}`);
  return { enabled: razones.length === 0, razones };
}

let baseVerificada = false;
let motivoNoDisponible = "";
let datosVerificados = { ok: false, hasta: 0 };
const DATOS_TTL_MS = () => Number(process.env.DEMO_DATOS_TTL_MS || 60000);

/** Último motivo por el que demoDisponible() devolvió false (para un mensaje claro al usuario; no incluye datos internos). */
export function demoMotivo() {
  return motivoNoDisponible;
}

/**
 * Acceso público (solo lectura o pruebas): la base solo puede tener usuarios del dominio sintético @proysocial.local (activos o no), todos
 * sin cuenta de Google vinculada. Si aparece cualquier otro usuario (datos reales) el acceso público se apaga solo. Se reevalúa cada minuto
 * (DEMO_DATOS_TTL_MS). Por dominio y no por lista: en pruebas el administrador puede crear usuarios sintéticos (ver pruebasValidarUsuario) y
 * así el modo de solo lectura sigue sirviendo de respaldo después de las pruebas.
 */
async function soloDatosSinteticos() {
  if (Date.now() < datosVerificados.hasta) return datosVerificados.ok;
  const r = await pool.query(
    "SELECT COUNT(*)::int AS otros FROM usuarios WHERE RIGHT(LOWER(correo), $1) <> $2 OR google_sub IS NOT NULL",
    [DOMINIO_SINTETICO.length, DOMINIO_SINTETICO]
  );
  datosVerificados = { ok: r.rows[0].otros === 0, hasta: Date.now() + DATOS_TTL_MS() };
  return datosVerificados.ok;
}

/** Estado de entorno (variables) Y base realmente conectada. Se consulta en cada petición; la base solo se pregunta hasta confirmarla. */
export async function demoDisponible() {
  motivoNoDisponible = "";
  if (!demoStatus().enabled) return false;
  try {
    if (!baseVerificada) {
      const r = await pool.query("SELECT current_database() AS d");
      baseVerificada = r.rows[0].d === DEMO_DB;
      if (!baseVerificada) {
        motivoNoDisponible = "La base conectada no es la del piloto.";
        return false;
      }
    }
    if ((demoPublico() || demoPruebas()) && !(await soloDatosSinteticos())) {
      motivoNoDisponible = "El acceso público de demostración está deshabilitado: la base contiene usuarios distintos de los sintéticos.";
      return false;
    }
  } catch {
    baseVerificada = false;
    motivoNoDisponible = "La base de datos no está disponible para la demostración. Inténtalo de nuevo en unos minutos.";
    return false;
  }
  return true;
}

export function esUsuarioDemo(correo, env = process.env) {
  return demoEmails(env).includes(String(correo || "").trim().toLowerCase());
}

/** Comparación en tiempo constante; compara resúmenes para no revelar la longitud de la clave. */
export function claveCorrecta(candidata, env = process.env) {
  // trim: un secreto de Secret Manager suele traer salto de línea final.
  const esperada = String(env.DEMO_ACCESS_KEY || "").trim();
  if (esperada.length < DEMO_MIN_KEY_LENGTH) return false;
  const h = (v) => crypto.createHash("sha256").update(String(v).trim()).digest();
  return crypto.timingSafeEqual(h(candidata), h(esperada));
}

/**
 * Una sesión demo es de SOLO LECTURA y no llega a administración de usuarios, correos ni importaciones. Devuelve el motivo del bloqueo o null.
 * Se evalúa en el servidor (requireAuth): ocultar botones en la interfaz no cuenta.
 */
function normalizarRuta(rawPath) {
  let p = String(rawPath || "").split("?")[0];
  try { p = decodeURIComponent(p); } catch { /* ruta mal codificada: se evalúa tal cual */ }
  return p.toLowerCase().replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
}

// Pruebas públicas: escrituras que NO forman parte de la evaluación y que afectarían a todos los visitantes o saldrían del sistema.
// El resto de escrituras se permite y lo decide el backend con los permisos y el alcance reales del rol.
const PRUEBAS_BLOQUEADAS = [
  [/^\/admin\/correos(\/|$)/, "el envío de correos está deshabilitado"],
  [/^\/admin\/importaciones(\/|$)/, "la importación masiva de matrices está deshabilitada"],
  [/^\/admin\/semestres\/clonar$/, "la clonación de semestres está deshabilitada"],
  [/^\/admin\/semestres\/[^/]+\/activar$/, "cambiar el semestre activo afectaría a todos los visitantes"],
  [/^\/admin\/semestres\/[^/]+\/asignaciones$/, "la transición masiva de asignaciones está deshabilitada"],
  [/^\/admin\/semestres\/[^/]+$/, "el calendario de los semestres no se modifica (afectaría a todos los visitantes)"],
  [/^\/admin\/plantillas\/actualizacion-masiva$/, "la actualización masiva de plantillas está deshabilitada"],
];

/**
 * Pruebas públicas: motivo del bloqueo de una escritura, o null. Las lecturas se permiten (las limita el rol). Se bloquean toda eliminación
 * (DELETE) y las operaciones masivas, externas o de calendario de PRUEBAS_BLOQUEADAS. Crear un semestre nuevo (POST /admin/semestres) y la
 * vista previa de la actualización masiva (solo lectura) siguen permitidos.
 */
export function pruebasBloqueo(method, rawPath) {
  const m = String(method || "").toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(m)) return null;
  const p = normalizarRuta(rawPath);
  if (m === "POST" && p === "/auth/logout") return null;
  if (m === "DELETE") return "Entorno de pruebas: las eliminaciones están deshabilitadas para conservar los datos de prueba de todos.";
  if (m === "POST" && p === "/admin/plantillas/actualizacion-masiva/preview") return null;
  for (const [re, motivo] of PRUEBAS_BLOQUEADAS) if (re.test(p)) return `Entorno de pruebas: ${motivo}.`;
  return null;
}

/**
 * Pruebas públicas, gestión de usuarios (POST/PUT /admin/usuarios): solo identidades sintéticas y documentos ficticios; además, de los nueve
 * perfiles de prueba no se cambia el correo, el rol ni el estado (inutilizarían el acceso de todos los visitantes).
 * `actual` = { correo, rol } del usuario editado (PUT) o null (POST). Devuelve el motivo del rechazo o null.
 */
export function pruebasValidarUsuario(body, actual = null) {
  const b = body && typeof body === "object" ? body : {};
  const correo = typeof b.correo === "string" ? b.correo.trim().toLowerCase() : "";
  if (correo && !correo.endsWith(DOMINIO_SINTETICO)) return `Entorno de pruebas: solo se admiten correos sintéticos ${DOMINIO_SINTETICO}.`;
  const numero = b.numero_documento ?? b.documento?.numero;
  if (numero != null && String(numero).trim() !== "" && !String(numero).replace(/[\s.-]/g, "").startsWith(PREFIJO_DOCUMENTO_FICTICIO)) {
    return `Entorno de pruebas: el documento debe ser ficticio y empezar por ${PREFIJO_DOCUMENTO_FICTICIO}.`;
  }
  if (actual && PRUEBAS_EMAILS.includes(String(actual.correo).toLowerCase())) {
    if (correo && correo !== String(actual.correo).toLowerCase()) return "Entorno de pruebas: el correo de los nueve perfiles de prueba no se modifica.";
    if (b.estado !== undefined && b.estado !== null && b.estado !== "activo") return "Entorno de pruebas: los nueve perfiles de prueba no se pueden inactivar.";
    if (b.rol !== undefined && b.rol !== null && String(b.rol) !== String(actual.rol)) return "Entorno de pruebas: el rol de los nueve perfiles de prueba no se modifica.";
  }
  return null;
}

export function demoBloqueo(method, rawPath, env = process.env) {
  if (demoPruebas(env)) return pruebasBloqueo(method, rawPath);
  if (demoAbierto(env)) return null;
  const m = String(method || "").toUpperCase();
  const p = normalizarRuta(rawPath);
  if (m === "POST" && p === "/auth/logout") return null;
  if (!["GET", "HEAD", "OPTIONS"].includes(m)) return "Modo demostración: solo lectura. Esta acción no está disponible.";
  if (/^\/admin\/(usuarios|correos|importaciones)(\/|$)/.test(p)) return "Modo demostración: esta sección administrativa no está disponible.";
  return null;
}

/** Limitador de intentos fallidos: tras `max` fallos dentro de la ventana, bloquea hasta que ésta venza. En memoria (por instancia). */
export function crearLimitador({ max, ventanaMs, ahora = () => Date.now() }) {
  const fallos = new Map();
  const vigente = (clave) => {
    const e = fallos.get(clave);
    if (e && ahora() - e.desde >= ventanaMs) {
      fallos.delete(clave);
      return null;
    }
    return e || null;
  };
  return {
    /** Segundos de espera restantes si está bloqueado; 0 si puede intentar. */
    espera(clave) {
      const e = vigente(clave);
      return e && e.n >= max ? Math.max(1, Math.ceil((e.desde + ventanaMs - ahora()) / 1000)) : 0;
    },
    fallo(clave) {
      const e = vigente(clave);
      if (e) e.n += 1;
      else fallos.set(clave, { n: 1, desde: ahora() });
      if (fallos.size > 5000) fallos.delete(fallos.keys().next().value);
    },
    exito(clave) { fallos.delete(clave); },
  };
}

/** IP del cliente. Detrás de Cloud Run el último valor de X-Forwarded-For lo añade Google (los anteriores los puede inventar el cliente). */
export function ipCliente(req) {
  const xff = String(req.get("x-forwarded-for") || "").split(",").map((s) => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : String(req.socket?.remoteAddress || "desconocida");
}

/** Resumen no reversible de la IP del cliente para la bitácora de pruebas públicas (no se registra la IP en claro). */
export function resumenIp(req) {
  const clave = String(process.env.JWT_SECRET || "proysocial");
  return crypto.createHmac("sha256", clave).update(ipCliente(req)).digest("hex").slice(0, 12);
}
