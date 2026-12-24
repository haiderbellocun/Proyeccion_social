// Fase 4B · Activación controlada del flujo de revisión preliminar (preaprobación). docs/FLUJO_PREAPROBACION.md §4.
//
// · DESACTIVADO POR OMISIÓN. Se solicita con PROYSOCIAL_FLUJO_PREAPROBACION=true (o 1) en el backend, igual que EMAIL_ENABLED o
//   DEMO_ENABLED. Desplegar el código o aplicar fase31 NO lo activa.
// · Solicitado ≠ activo. Solo está ACTIVO si el esquema es compatible: fase29 (responsables + auditoría) y fase31 (columnas y
//   restricciones de preaprobación) presentes y registradas en schema_migrations.
// · Solicitado sobre un esquema incompatible ⇒ estado «incompatible»: se informa al iniciar y las DECISIONES de revisión responden 503
//   FLUJO_ESQUEMA_INCOMPATIBLE. Nunca se continúa en silencio con un flujo de aprobación distinto del solicitado.
// · Con el flujo apagado ninguna consulta toca las columnas de fase31 (compatibilidad con esquemas anteriores).
import { ErrorNegocio } from "./matrizService.js";

export const VARIABLE_FLUJO = "PROYSOCIAL_FLUJO_PREAPROBACION";
export const MIGRACION_FASE29 = "fase29_roles_responsables.sql";
export const MIGRACION_FASE31 = "fase31_revision_preliminar.sql";
const COLUMNAS = ["preaprobado_por", "preaprobado_en", "preaprobado_envio"];
const RESTRICCIONES = ["chk_pe_preaprobacion_completa", "chk_pe_preaprobacion_envio"];

export function flujoSolicitado(env = process.env) {
  const v = String(env[VARIABLE_FLUJO] ?? "").trim().toLowerCase();
  return v === "true" || v === "1";
}

let cacheEsquema = null;
let revisadoEn = 0;
export function reiniciarCacheFlujo() {
  cacheEsquema = null;
  revisadoEn = 0;
}

/**
 * Estructuras de fase29/fase31 en la base actual. Solo se cachea el resultado compatible; el incompatible se revisa cada 30 s.
 * { compatible, columnas (bool: las 3 columnas de fase31), faltantes: string[] }
 */
export async function esquemaPreaprobacion(db) {
  if (cacheEsquema?.compatible || (cacheEsquema && Date.now() - revisadoEn < 30_000)) return cacheEsquema;
  const r = (await db.query(
    `SELECT to_regclass('docente_responsables') IS NOT NULL AS responsables,
            to_regclass('auditoria_eventos') IS NOT NULL AS auditoria,
            to_regclass('schema_migrations') IS NOT NULL AS registro,
            (SELECT COUNT(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'proyecto_entregables' AND column_name = ANY($1::text[])) AS columnas,
            (SELECT COUNT(*)::int FROM pg_constraint WHERE conname = ANY($2::text[])) AS restricciones`,
    [COLUMNAS, RESTRICCIONES]
  )).rows[0];
  let registradas = new Set();
  if (r.registro) {
    registradas = new Set((await db.query(`SELECT nombre FROM schema_migrations WHERE nombre = ANY($1::text[])`, [[MIGRACION_FASE29, MIGRACION_FASE31]])).rows.map((x) => x.nombre));
  }
  const faltantes = [];
  if (!r.responsables || !r.auditoria) faltantes.push("estructuras de fase29 (docente_responsables, auditoria_eventos)");
  if (!registradas.has(MIGRACION_FASE29)) faltantes.push(`registro de ${MIGRACION_FASE29}`);
  if (r.columnas !== COLUMNAS.length) faltantes.push("columnas de preaprobación de fase31");
  if (r.restricciones !== RESTRICCIONES.length) faltantes.push("restricciones de preaprobación de fase31");
  if (!registradas.has(MIGRACION_FASE31)) faltantes.push(`registro de ${MIGRACION_FASE31}`);
  cacheEsquema = { compatible: faltantes.length === 0, columnas: r.columnas === COLUMNAS.length, faltantes };
  revisadoEn = Date.now();
  return cacheEsquema;
}

/**
 * Estado del flujo: { solicitado, activo, incompatible, faltantes }.
 * Sin la variable no se consulta la base (cero costo y cero consultas nuevas sobre esquemas anteriores).
 */
export async function estadoFlujo(db, env = process.env) {
  if (!flujoSolicitado(env)) return { solicitado: false, activo: false, incompatible: false, faltantes: [] };
  const e = await esquemaPreaprobacion(db);
  return { solicitado: true, activo: e.compatible, incompatible: !e.compatible, faltantes: e.faltantes };
}

/** Banderas para la matriz de permisos y /auth/me. */
export async function flujosActivos(db, env = process.env) {
  const e = await estadoFlujo(db, env);
  return { preaprobacion: e.activo, preaprobacion_incompatible: e.incompatible };
}

/** Las decisiones de revisión no se ejecutan si el flujo pedido no puede aplicarse (503 explícito, sin degradar en silencio). */
export async function exigirFlujoCoherente(db, env = process.env) {
  const e = await estadoFlujo(db, env);
  if (e.incompatible) {
    throw new ErrorNegocio(
      503,
      "FLUJO_ESQUEMA_INCOMPATIBLE",
      `El flujo de preaprobación está solicitado (${VARIABLE_FLUJO}) pero el esquema no es compatible: falta ${e.faltantes.join(", ")}. ` +
        "No se registran decisiones de revisión hasta aplicar las migraciones autorizadas o retirar la variable."
    );
  }
  return e;
}

/** Aviso al iniciar el servidor (no detiene el arranque: el resto del sistema sigue operando; solo se bloquean las decisiones). */
export async function informarEstadoFlujo(db, log = console.log, error = console.error) {
  const e = await estadoFlujo(db);
  if (!e.solicitado) return e;
  if (e.activo) log(`Flujo de preaprobación ACTIVO (${VARIABLE_FLUJO}).`);
  else error(`ACTIVACIÓN RECHAZADA del flujo de preaprobación: esquema incompatible (falta ${e.faltantes.join(", ")}). Las decisiones de revisión responderán 503 hasta corregirlo.`);
  return e;
}
