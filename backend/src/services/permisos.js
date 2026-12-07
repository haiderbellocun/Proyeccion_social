// Autorización por ROL y por ALCANCE DE DATOS (observaciones del piloto, R3).
//
// Seis perfiles: admin (administrador técnico del sistema), coordinacion, gestor, analista, pasante y docente.
// · La matriz PERMISOS es la ÚNICA fuente de verdad: el backend la aplica en cada petición y /auth/me la entrega al frontend solo para
//   decidir qué mostrar (ocultar un botón nunca concede ni quita un permiso).
// · DENEGACIÓN POR DEFECTO: cada endpoint de /admin declara su permiso en RUTAS_ADMIN; lo que no está declarado queda solo para el admin.
// · ALCANCE: gestor, analista y pasante solo ven a los docentes que tienen asignados de forma VIGENTE en el semestre consultado
//   (tabla docente_responsables, fase29). Admin y coordinación tienen alcance global.
// · Es una propuesta de MÍNIMOS PRIVILEGIOS pendiente de aprobación institucional (ver docs/MEJORAS_PROYSOCIAL_OBSERVACIONES_PILOTO.md §4).
import { ErrorNegocio } from "./matrizService.js";
import { demoPruebas } from "../config/demo.js";

export const ROLES = ["admin", "coordinacion", "gestor", "analista", "pasante", "docente"];
/** Perfiles que entran al portal administrativo. */
export const ROLES_ADMINISTRATIVOS = ["admin", "coordinacion", "gestor", "analista", "pasante"];
/** Perfiles cuyo alcance es el conjunto de docentes asignados (el tipo de responsable coincide con el rol). */
export const ROLES_CON_ALCANCE = ["gestor", "analista", "pasante"];
export const ETIQUETA_ROL = Object.freeze({
  admin: "Administrador técnico", coordinacion: "Coordinación", gestor: "Gestor", analista: "Analista", pasante: "Pasante", docente: "Docente",
});

const todosAdm = ROLES_ADMINISTRATIVOS;
export const PERMISOS = Object.freeze({
  // Lectura operativa (con alcance para gestor/analista/pasante)
  "seguimiento.consultar": todosAdm,
  "docentes.consultar": todosAdm,
  "iniciativas.consultar": todosAdm,
  "revision.consultar": ["admin", "coordinacion", "gestor", "analista"],
  // Semestres anteriores: solo quienes hacen seguimiento histórico. Los demás consultan únicamente el semestre activo.
  "seguimiento.historico": ["admin", "coordinacion"],
  // Pantallas globales (Panel, Indicadores por grupo, Reportes y métricas, Avance consolidado): miden toda la institución.
  "panel.global": ["admin", "coordinacion"],
  // Responsables administrativos
  "responsables.consultar": ["admin", "coordinacion", "gestor", "analista"],
  "responsables.asignar": ["admin", "coordinacion"],
  // Documento de identidad: completo para quien gestiona usuarios y coordinación; enmascarado para gestor/analista de su alcance.
  "documento.ver": ["admin", "coordinacion"],
  "documento.ver_parcial": ["gestor", "analista"],
  // Decisiones sobre entregables: sin cambios hasta que el área apruebe otra política.
  "revision.decidir": ["admin"],
  // Exportaciones: hoy no existe ningún endpoint de exportación; la regla queda declarada para cuando exista.
  "reportes.exportar": ["admin", "coordinacion", "gestor", "analista"],
  // Operaciones del sistema
  "usuarios.gestionar": ["admin"],
  "semestres.gestionar": ["admin"],
  "sistema.administrar": ["admin"],
  "notificaciones.admin": ["admin"],
});

export function puede(rol, permiso) {
  return Boolean(PERMISOS[permiso]?.includes(rol));
}

export function permisosDe(rol) {
  return Object.keys(PERMISOS).filter((p) => puede(rol, p));
}

/**
 * Permisos efectivos de una sesión. En el modo demostración (sesión «demo», solo lectura) nunca se conceden los permisos del documento de
 * identidad, aunque el perfil sintético sea administrador: la demostración no debe mostrar datos personales en ningún caso (R6).
 */
export function permisosEfectivos(rol, { demo = false } = {}) {
  const p = permisosDe(rol);
  return demo ? p.filter((x) => !x.startsWith("documento.")) : p;
}

export const esAdministrativo = (rol) => ROLES_ADMINISTRATIVOS.includes(rol);
export const tieneAlcanceGlobal = (rol) => rol === "admin" || rol === "coordinacion";

// ───────── Mapa de endpoints de /admin (primera coincidencia; lo no listado = sistema.administrar) ─────────
const R = (metodo, patron, permiso) => ({ metodo, patron, permiso });
export const RUTAS_ADMIN = [
  R("GET", /^\/semestres$/, "seguimiento.consultar"),
  // Catálogo de escuelas y programas (dato de referencia, sin datos personales) para los filtros de Revisión.
  R("GET", /^\/catalogos$/, "revision.consultar"),
  R("GET", /^\/seguimiento$/, "seguimiento.consultar"),
  R("GET", /^\/seguimiento\/docentes\/[^/]+$/, "seguimiento.consultar"),
  R("GET", /^\/docentes$/, "docentes.consultar"),
  R("GET", /^\/docentes\/[^/]+\/(perfil|matriz|matriz-stats|iniciativas)$/, "docentes.consultar"),
  R("GET", /^\/reportes-revision$/, "revision.consultar"),
  R("GET", /^\/reportes-revision\/[^/]+\/historial$/, "revision.consultar"),
  R("PUT", /^\/reportes-revision\/[^/]+$/, "revision.decidir"),
  R("POST", /^\/reportes-revision\/[^/]+\/reabrir$/, "revision.decidir"),
  R("GET", /^\/proyectos$/, "iniciativas.consultar"),
  R("GET", /^\/proyectos\/[^/]+\/docentes$/, "iniciativas.consultar"),
  R("GET", /^\/(dashboard|metricas|indicadores-grupo|avance-consolidado)$/, "panel.global"),
  R("GET", /^\/grupos-matriz\/[^/]+\/resumen$/, "panel.global"),
  R("GET", /^\/responsables(\/.*)?$/, "responsables.consultar"),
  R("PUT", /^\/responsables\/asignaciones$/, "responsables.asignar"),
  R("GET", /^\/notificaciones$/, "notificaciones.admin"),
  R("PATCH", /^\/notificaciones\/leer$/, "notificaciones.admin"),
];

export function permisoDeRuta(metodo, ruta) {
  const m = metodo === "HEAD" ? "GET" : metodo;
  const p = String(ruta || "").split("?")[0].replace(/\/+$/, "") || "/";
  return RUTAS_ADMIN.find((r) => r.metodo === m && r.patron.test(p))?.permiso ?? "sistema.administrar";
}

// ───────── Esquema (fase29/fase30 se aplican con compuerta) ─────────
let esquemaRoles = false;
let esquemaDocumento = false;
let ultimaRevision = 0;
export function reiniciarCacheEsquemaPermisos() { esquemaRoles = false; esquemaDocumento = false; ultimaRevision = 0; }

/** ¿Existen las estructuras de fase29 / fase30? Solo se cachea el resultado positivo; el negativo se revisa cada 30 s. */
export async function estadoEsquema(db) {
  if ((esquemaRoles && esquemaDocumento) || Date.now() - ultimaRevision < 30_000) return { roles: esquemaRoles, documento: esquemaDocumento };
  const r = await db.query(
    `SELECT to_regclass('docente_responsables') IS NOT NULL AS roles,
            EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'usuarios' AND column_name = 'numero_documento') AS documento`
  );
  esquemaRoles = r.rows[0].roles === true;
  esquemaDocumento = r.rows[0].documento === true;
  ultimaRevision = esquemaRoles && esquemaDocumento ? Number.MAX_SAFE_INTEGER : Date.now();
  return { roles: esquemaRoles, documento: esquemaDocumento };
}

export async function exigirEsquemaRoles(db) {
  if (!(await estadoEsquema(db)).roles) {
    throw new ErrorNegocio(503, "ESQUEMA_PENDIENTE", "La gestión de responsables aún no está disponible en esta base (migración fase29 pendiente de aprobación).");
  }
}

// ───────── Alcance de datos ─────────
async function semestreActivo(db) {
  const r = await db.query(`SELECT codigo FROM semestres WHERE activo = TRUE ORDER BY fecha_inicio DESC LIMIT 1`);
  return r.rows[0]?.codigo ?? null;
}

/**
 * Alcance del usuario en un semestre (por omisión, el activo).
 * { global: true } para admin/coordinación; { global: false, semestre, docentes: Set<number> } para gestor/analista/pasante.
 * Sin la migración fase29 un perfil con alcance no puede existir (el CHECK de usuarios.rol lo impide); si existiera, su alcance es vacío.
 */
export async function cargarAlcance(db, user, semestre = null) {
  if (tieneAlcanceGlobal(user.rol)) return { global: true, semestre: semestre ?? (await semestreActivo(db)) };
  const codigo = semestre ?? (await semestreActivo(db));
  if (!ROLES_CON_ALCANCE.includes(user.rol) || !codigo || !(await estadoEsquema(db)).roles) return { global: false, semestre: codigo, docentes: new Set() };
  const r = await db.query(
    `SELECT docente_id FROM docente_responsables WHERE responsable_id = $1 AND tipo = $2 AND semestre = $3 AND vigente`,
    [user.id, user.rol, codigo]
  );
  return { global: false, semestre: codigo, docentes: new Set(r.rows.map((x) => Number(x.docente_id))) };
}

export const enAlcance = (alcance, docenteId) => alcance.global || alcance.docentes.has(Number(docenteId));

/**
 * Guardia de /admin: rol administrativo + permiso del endpoint + reglas de alcance comunes a todas las rutas:
 *   · ?semestre= distinto del activo exige seguimiento.historico (403);
 *   · un docente fuera del alcance (en la ruta o en ?docente_id=) responde 404, sin revelar si existe;
 *   · un analista no filtra por otro analista (?analista_id=), un gestor no filtra por otro gestor.
 * Deja req.alcance (alcance del semestre consultado) y req.permisos para las rutas.
 */
export function guardiaAdmin(db) {
  return async (req, res, next) => {
    try {
      const rol = req.user?.rol;
      if (!esAdministrativo(rol)) return res.status(403).json({ error: "No tienes permisos para esta acción" });
      const permiso = permisoDeRuta(req.method, req.path);
      if (!puede(rol, permiso)) return res.status(403).json({ error: "No tienes permisos para esta acción", permiso });
      // En pruebas públicas los documentos son ficticios (prefijo obligatorio) y R6 debe poder evaluarse: no se retiran sus permisos.
      req.permisos = permisosEfectivos(rol, { demo: req.demo === true && !demoPruebas() });
      if (tieneAlcanceGlobal(rol)) {
        req.alcance = { global: true };
        return next();
      }
      const semParam = typeof req.query.semestre === "string" ? req.query.semestre.trim().toUpperCase() : "";
      const activo = await semestreActivo(db);
      if (semParam && semParam !== activo && !puede(rol, "seguimiento.historico")) {
        return res.status(403).json({ error: "Tu perfil solo consulta el semestre activo.", codigo: "SEMESTRE_NO_AUTORIZADO" });
      }
      req.alcance = await cargarAlcance(db, req.user, activo);
      const enRuta = req.path.match(/^\/(?:seguimiento\/)?docentes\/(\d+)(?:\/|$)/);
      const ids = [enRuta?.[1], req.query.docente_id].filter((v) => v != null && String(v).trim() !== "");
      for (const id of ids) {
        if (!/^\d+$/.test(String(id))) continue; // el validador propio de la ruta responde 400
        if (!enAlcance(req.alcance, id)) return res.status(404).json({ error: "Docente no encontrado" });
      }
      for (const [param, tipo] of [["analista_id", "analista"], ["gestor_id", "gestor"]]) {
        const v = req.query[param];
        if (v == null || String(v).trim() === "") continue;
        if (rol === tipo && String(v).split(",").some((x) => x.trim() !== String(req.user.id))) {
          return res.status(403).json({ error: `Solo puedes consultar tu propia asignación de ${tipo}.` });
        }
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
