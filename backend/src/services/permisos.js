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
import { flujosActivos } from "./flujoPreaprobacion.js";
import { sqlIniciativaConActividad } from "./semestreAlcance.js";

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
  // Fase 3: «consultar evidencias» también para el pasante (revisión preliminar futura), siempre con su alcance y solo el semestre activo.
  "revision.consultar": ["admin", "coordinacion", "gestor", "analista", "pasante"],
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
  // Decisiones sobre entregables con el flujo de preaprobación APAGADO (comportamiento anterior): solo el administrador técnico aprueba,
  // observa y reabre. revision.decidir = aprobar (flujo anterior) y reabrir (ambos flujos).
  "revision.decidir": ["admin"],
  "revision.observar": ["admin"],
  // Fase 4B: preaprobar y aprobar definitivamente. Con el flujo apagado nadie las tiene; con el flujo ACTIVO rige
  // PERMISOS_CON_FLUJO_PREAPROBACION (abajo). revision.calificar sigue reservada: no existe calificación numérica.
  "revision.preliminar": [],
  "revision.aprobar": [],
  "revision.calificar": [],
  // Fase 3 · Modificaciones operativas de un docente (ajuste individual de fechas o del texto/iniciativa de un entregable), con su alcance,
  // solo en el semestre activo, sin alterar aprobados y auditadas en entregable_eventos. Las plantillas globales siguen siendo del admin.
  "fechas.modificar": ["admin", "coordinacion", "gestor"],
  "entregables.modificar": ["admin", "coordinacion", "gestor"],
  // Fase 7: reportes institucionales (consulta y exportación). Mismos perfiles que la regla declarada desde la fase 3 (sin ampliar):
  // gestor y analista ven solo a sus docentes asignados del semestre activo; el pasante no accede a consolidados.
  "reportes.exportar": ["admin", "coordinacion", "gestor", "analista"],
  // Operaciones del sistema
  "usuarios.gestionar": ["admin"],
  "semestres.gestionar": ["admin"],
  "sistema.administrar": ["admin"],
  "notificaciones.admin": ["admin"],
});

/**
 * Fase 4B · Variante de la MISMA matriz que rige solo con el flujo de preaprobación ACTIVO (flujoPreaprobacion.js: variable de entorno +
 * esquema fase29/fase31 compatible). Sustituye únicamente estas tres entradas; el resto de PERMISOS no cambia. Gestor y coordinación no
 * reciben capacidades de decisión (pendiente de ratificación). El pasante preaprueba pero NO devuelve con observaciones (extensión
 * diseñada y apagada); el analista aprueba u observa solo lo preaprobado (lo exige la máquina de estados, no el permiso).
 */
export const PERMISOS_CON_FLUJO_PREAPROBACION = Object.freeze({
  "revision.preliminar": ["admin", "pasante"],
  "revision.aprobar": ["admin", "analista"],
  "revision.observar": ["admin", "analista"],
});

/** `flujos.preaprobacion` = flujo activo (no basta con solicitarlo). Sin `flujos`, el comportamiento es el anterior. */
export function puede(rol, permiso, { flujos = null } = {}) {
  const tabla = flujos?.preaprobacion === true && PERMISOS_CON_FLUJO_PREAPROBACION[permiso] ? PERMISOS_CON_FLUJO_PREAPROBACION : PERMISOS;
  return Boolean(tabla[permiso]?.includes(rol));
}

export function permisosDe(rol, opciones = {}) {
  return Object.keys(PERMISOS).filter((p) => puede(rol, p, opciones));
}

/**
 * Permisos efectivos de una sesión. En el modo demostración (sesión «demo», solo lectura) nunca se conceden los permisos del documento de
 * identidad, aunque el perfil sintético sea administrador: la demostración no debe mostrar datos personales en ningún caso (R6).
 */
export function permisosEfectivos(rol, { demo = false, flujos = null } = {}) {
  const p = permisosDe(rol, { flujos });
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
  R("GET", /^\/docentes\/[^/]+\/(perfil|matriz|matriz-stats|iniciativas|desempeno)$/, "docentes.consultar"),
  // Ajuste individual (excepción) de un entregable del docente. Si cambia texto o iniciativa, la ruta exige además entregables.modificar.
  // Restablecer (DELETE) no se declara: sigue siendo solo del administrador técnico.
  R("PUT", /^\/docentes\/[^/]+\/plantillas\/[^/]+\/excepcion$/, "fechas.modificar"),
  R("GET", /^\/reportes-revision$/, "revision.consultar"),
  R("GET", /^\/reportes-revision\/[^/]+\/historial$/, "revision.consultar"),
  // Decisión definitiva (aprobar u observar). La guardia exige revision.observar, que tiene todo perfil que decide en ambos flujos
  // (apagado: admin; activo: admin y analista); el manejador exige además revision.decidir (flujo apagado) o revision.aprobar (activo).
  R("PUT", /^\/reportes-revision\/[^/]+$/, "revision.observar"),
  R("POST", /^\/reportes-revision\/[^/]+\/preaprobar$/, "revision.preliminar"),
  R("POST", /^\/reportes-revision\/[^/]+\/reabrir$/, "revision.decidir"),
  R("GET", /^\/proyectos$/, "iniciativas.consultar"),
  R("GET", /^\/proyectos\/[^/]+\/docentes$/, "iniciativas.consultar"),
  R("GET", /^\/informes(\/(semanal|exportar))?$/, "reportes.exportar"),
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
export async function semestreActivo(db) {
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

/** ¿El perfil consulta semestres anteriores? Los demás quedan limitados al semestre activo (req.alcance.semestre). */
export const consultaHistorico = (rol) => puede(rol, "seguimiento.historico");

// ───────── Autorización por RECURSO (fase 3, contra IDOR/BOLA) ─────────
// Un identificador de entregable, evidencia o iniciativa se resuelve en PostgreSQL a su(s) docente(s) y a su semestre ANTES de autorizar.
// No se confía en ningún docente_id, escuela o programa enviado por el cliente: la relación sale de la base.
const SQL_RECURSO = Object.freeze({
  entregable: `SELECT COALESCE(e.docente_id, p.docente_responsable_id) AS docente_id, g.semestre
               FROM proyecto_entregables e
               JOIN proyecto_semanas s ON s.id = e.proyecto_semana_id
               JOIN proyectos p ON p.id = s.proyecto_id
               LEFT JOIN plantilla_entregables t ON t.id = e.plantilla_id
               LEFT JOIN grupos_matriz g ON g.id = t.grupo_id
               WHERE e.id = $1`,
  evidencia: `SELECT COALESCE(e.docente_id, p.docente_responsable_id) AS docente_id, g.semestre
              FROM entregable_evidencias ev
              JOIN proyecto_entregables e ON e.id = ev.entregable_id
              JOIN proyecto_semanas s ON s.id = e.proyecto_semana_id
              JOIN proyectos p ON p.id = s.proyecto_id
              LEFT JOIN plantilla_entregables t ON t.id = e.plantilla_id
              LEFT JOIN grupos_matriz g ON g.id = t.grupo_id
              WHERE ev.id = $1`,
  // Una iniciativa no pertenece a un semestre: su alcance es el de su responsable o el de cualquiera de sus docentes colaboradores.
  proyecto: `SELECT p.docente_responsable_id AS docente_id, NULL::text AS semestre FROM proyectos p WHERE p.id = $1
             UNION ALL
             SELECT pd.docente_id, NULL::text FROM proyecto_docentes pd JOIN proyectos p ON p.id = pd.proyecto_id WHERE pd.proyecto_id = $1`,
  // Ajuste individual: la plantilla debe ser del grupo actual del docente; el semestre es el de ese grupo.
  plantilla_docente: `SELECT u.id AS docente_id, g.semestre
                      FROM usuarios u
                      JOIN plantilla_entregables t ON t.grupo_id = u.grupo_matriz_id
                      JOIN grupos_matriz g ON g.id = t.grupo_id
                      WHERE u.id = $2 AND u.rol = 'docente' AND t.id = $1`,
});
export const TIPOS_RECURSO = Object.freeze(Object.keys(SQL_RECURSO));

/** Relación real de un recurso: { existe, docentes: number[], semestre: string|null }. */
export async function relacionDeRecurso(db, tipo, id, extra = null) {
  const sql = SQL_RECURSO[tipo];
  if (!sql) throw new Error(`tipo de recurso desconocido: ${tipo}`);
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return { existe: false, docentes: [], semestre: null };
  const params = tipo === "plantilla_docente" ? [n, Number(extra)] : [n];
  const filas = (await db.query(sql, params)).rows;
  const docentes = [...new Set(filas.map((f) => f.docente_id).filter((d) => d != null).map(Number))];
  return { existe: filas.length > 0, docentes, semestre: filas.find((f) => f.semestre)?.semestre ?? null };
}

/**
 * ¿Puede la sesión (req.user + req.alcance de guardiaAdmin) acceder al recurso? Reglas, en este orden:
 *   1. el recurso existe;
 *   2. alcance global (admin, coordinación) → sí, salvo un semestre anterior sin seguimiento.historico;
 *   3. perfiles con alcance → algún docente del recurso está asignado de forma VIGENTE en el semestre activo, y el recurso es del semestre
 *      activo (un entregable sin plantilla —sin semestre atribuible— no se expone a estos perfiles).
 * Devuelve la relación (para auditar) o null. Quien llama responde 404, sin revelar si el recurso existe.
 */
export async function autorizarRecurso(db, req, tipo, id, extra = null) {
  const rel = await relacionDeRecurso(db, tipo, id, extra);
  if (!rel.existe) return null;
  const rol = req.user?.rol;
  if (!esAdministrativo(rol) || !req.alcance) return null;
  const historico = consultaHistorico(rol);
  if (!historico) {
    const activo = req.alcance.semestre ?? (await semestreActivo(db));
    const conSemestre = tipo !== "proyecto";
    if (conSemestre && (!rel.semestre || rel.semestre !== activo)) return null;
    // Fase 5: una iniciativa no pertenece a un semestre, pero un perfil sin histórico solo la ve si tiene ACTIVIDAD en el semestre activo
    // (periodo vigente, semanas o entregables del semestre). Así no se consultan iniciativas antiguas de sus docentes.
    if (tipo === "proyecto") {
      const r = await db.query(`SELECT 1 FROM proyectos p WHERE p.id = $1 AND ${sqlIniciativaConActividad("p", "$2")}`, [Number(id), activo]);
      if (r.rowCount === 0) return null;
    }
  }
  if (req.alcance.global) return rel;
  return rel.docentes.some((d) => enAlcance(req.alcance, d)) ? rel : null;
}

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
      // Fase 4B: sin PROYSOCIAL_FLUJO_PREAPROBACION no se consulta la base (flujos = apagado).
      const flujos = await flujosActivos(db);
      req.flujos = flujos;
      if (!puede(rol, permiso, { flujos })) {
        // Flujo SOLICITADO con un esquema incompatible: la denegación de una capacidad del flujo se debe al esquema, no al perfil. Se
        // informa de forma explícita (503), igual que en las decisiones, en lugar de un 403 que ocultaría la causa.
        if (flujos.preaprobacion_incompatible && permiso in PERMISOS_CON_FLUJO_PREAPROBACION && puede(rol, permiso, { flujos: { preaprobacion: true } })) {
          return res.status(503).json({ error: "El flujo de preaprobación está solicitado pero el esquema de la base no es compatible", codigo: "FLUJO_ESQUEMA_INCOMPATIBLE" });
        }
        return res.status(403).json({ error: "No tienes permisos para esta acción", permiso });
      }
      // En pruebas públicas los documentos son ficticios (prefijo obligatorio) y R6 debe poder evaluarse: no se retiran sus permisos.
      req.permisos = permisosEfectivos(rol, { demo: req.demo === true && !demoPruebas(), flujos });
      if (tieneAlcanceGlobal(rol)) {
        req.alcance = { global: true };
        return next();
      }
      // Perfiles con alcance: SOLO el semestre activo. Un ?semestre= distinto (anterior, futuro, «todos», vacío de contenido o inválido)
      // responde 403; sin el parámetro, cada ruta resuelve el semestre activo (req.alcance.semestre), nunca «todos los semestres».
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
