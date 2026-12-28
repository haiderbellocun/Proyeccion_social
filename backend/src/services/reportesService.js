// Fase 7 · Reportes institucionales: institución → escuela → programa → docente, y seguimiento semanal.
//
// No hay un segundo motor: cada docente se mide con calcularMetricas (matrizService) y los niveles superiores se consolidan con
// indicadores.consolidar (Σ numeradores ÷ Σ denominadores; nunca se promedian porcentajes). El reporte individual es el MISMO servicio
// del panel del docente (desempenoDocente.desempenoAdminDocente). Las metas usan el mismo núcleo que el detalle del docente (nucleoMeta).
//
// Alcance y rendimiento:
//   · el alcance (gestor/analista: docentes asignados y semestre activo; lo resuelve la guardia de /admin) y los filtros de docente, programa,
//     escuela y búsqueda se aplican EN POSTGRESQL al elegir los docentes, antes de cargar su matriz y antes de calcular cualquier agregado;
//   · una sola carga de matriz para toda la población (loadMatrixForDocentes con la lista de ids) y una consulta por tipo de dato
//     (grupos, iniciativas, eventos, responsables): el número de consultas no depende del número de docentes.
// Clasificación: la escuela y el programa de cada docente son los VIGENTES (usuarios.programa_id → programas.escuela_id); no existe historial.
import {
  ErrorNegocio, conteosDe, construirCalendario, contextoCorte, corteSemana, cumplimientoAlCorte, fechaBogota, hoyBogota, loadMatrixForDocentes,
  metricasConNulos, pctONull, round1, semanaActual,
} from "./matrizService.js";
import { consolidar } from "./indicadores.js";
import { leerFiltros } from "./seguimientoService.js";
import { leerSemestreParam, resolverSemestre } from "./semestreAlcance.js";
import { estadoEsquema } from "./permisos.js";
import { mapaResponsables } from "./responsablesService.js";
import {
  DEFINICION_METAS, cargarEventos, cargarGrupos, cargarIniciativas, evolucionVerificable, prepararParaHistorico, resumenMetasDocente,
} from "./desempenoDocente.js";

export const ORDENES = ["cumplimiento", "brecha", "pendientes", "nombre"];

/** Notas de metodología y limitaciones: se muestran en la interfaz y viajan en cada exportación. */
export const LIMITACIONES = Object.freeze({
  consolidado: "Los porcentajes de escuela, programa e institución son consolidados ponderados: suma de numeradores ÷ suma de denominadores de todos los docentes. No se promedian porcentajes individuales.",
  clasificacion_vigente: "La escuela y el programa de cada docente son los VIGENTES. ProySocial no guarda el historial de programa ni de escuela del docente, así que en un semestre anterior un docente aparece en su clasificación actual.",
  clasificacion_historica: "Consulta de un semestre anterior: el grupo de cada docente es el de ese semestre (historial de grupos), pero la escuela y el programa son los actuales. Los consolidados por escuela y programa no son institucionalmente exactos para ese periodo.",
  iniciativas_registradas: "Proyectos y actividades cuentan iniciativas REGISTRADAS en ProySocial con actividad en el semestre. Registrar una iniciativa no equivale necesariamente a un logro institucional.",
  convenios: "Los convenios no distinguen entre nuevos y dinamizados en ProySocial: su avance no se puede calcular. Solo se informa la meta asignada.",
  horas: "Las horas aprobadas son las de los entregables aprobados de la matriz. Su equivalencia con horas institucionalmente validadas está pendiente de ratificación.",
  semaforo_metas: "No existe una metodología institucional de semáforo para metas: el semáforo se aplica solo al cumplimiento de entregables.",
  metas_compartidas: "En los consolidados de metas, una iniciativa compartida por varios docentes cuenta para cada uno (la meta es individual). El avance que supera la meta de un docente no compensa la de otro.",
  metas_versiones: "Las metas se leen del grupo del semestre tal como están hoy: ProySocial no guarda versiones de las metas.",
  historico: "Los cortes anteriores se reconstruyen con fechas reales (aprobación y primer envío). Si un entregable se reabrió o una aprobación no tiene fecha, el corte se marca «No reconstruible» y no se interpola.",
  estado_actual: "Observados, pendientes de revisión y pendientes de acción describen el estado AL DÍA DE HOY, no el de la semana consultada.",
});

// ───────── Filtros ─────────
export function leerFiltrosReporte(query = {}) {
  const q = { ...query };
  let sinEscuela = false;
  if (String(q.escuela_id ?? "").trim().toLowerCase() === "sin") { sinEscuela = true; delete q.escuela_id; }
  const f = leerFiltros(q);
  const unico = (v, nombre, max) => {
    if (v == null || String(v).trim() === "") return null;
    if (Array.isArray(v) || typeof v === "object") throw new ErrorNegocio(400, "FILTRO_INVALIDO", `El filtro ${nombre} debe enviarse una sola vez.`);
    const t = String(v).trim();
    if (t.length > max) throw new ErrorNegocio(400, "FILTRO_INVALIDO", `El filtro ${nombre} no es válido.`);
    return t;
  };
  const orden = unico(q.orden, "orden", 20) ?? "cumplimiento";
  if (!ORDENES.includes(orden)) throw new ErrorNegocio(400, "FILTRO_INVALIDO", `El orden debe ser uno de: ${ORDENES.join(", ")}.`);
  const dir = unico(q.dir, "dir", 4) ?? "asc";
  if (!["asc", "desc"].includes(dir)) throw new ErrorNegocio(400, "FILTRO_INVALIDO", "La dirección debe ser asc o desc.");
  return {
    grupoId: f.grupoId, docenteId: f.docenteId, programaId: f.programaId, escuelaId: f.escuelaId, sinEscuela,
    semana: f.semana, analistas: f.analistas, gestores: f.gestores, busqueda: unico(q.q, "q", 80), orden, dir,
  };
}

/** Filtros aplicados en lenguaje claro (cabecera de la pantalla y de las exportaciones). */
export function describirFiltros(f, { escuela = null, programa = null, grupo = null, docente = null } = {}) {
  const partes = [];
  if (f.sinEscuela) partes.push("Escuela: sin escuela asignada");
  else if (f.escuelaId) partes.push(`Escuela: ${escuela ?? f.escuelaId}`);
  if (f.programaId) partes.push(`Programa: ${programa ?? f.programaId}`);
  if (f.grupoId) partes.push(`Grupo: ${grupo ?? f.grupoId}`);
  if (f.docenteId) partes.push(`Docente: ${docente ?? f.docenteId}`);
  if (f.analistas) partes.push("Filtrado por analista");
  if (f.gestores) partes.push("Filtrado por gestor");
  if (f.busqueda) partes.push(`Búsqueda: «${f.busqueda}»`);
  return partes;
}

// ───────── Población (alcance y filtros en PostgreSQL) ─────────
const escaparLike = (t) => t.replace(/[\\%_]/g, (c) => `\\${c}`);

async function docentesCandidatos(db, f, alcance) {
  const ids = alcance?.global === false ? [...alcance.docentes].map(Number) : null;
  if (ids && ids.length === 0) return [];
  const { rows } = await db.query(
    `SELECT u.id, u.nombre, u.apellido, u.estado, u.programa_id, p.nombre AS programa, p.escuela_id, e.nombre AS escuela
       FROM usuarios u
       LEFT JOIN programas p ON p.id = u.programa_id
       LEFT JOIN escuelas e ON e.id = p.escuela_id
      WHERE u.rol = 'docente'
        AND ($1::int[] IS NULL OR u.id = ANY($1::int[]))
        AND ($2::int IS NULL OR u.id = $2)
        AND ($3::int IS NULL OR u.programa_id = $3)
        AND ($4::int IS NULL OR p.escuela_id = $4)
        AND (NOT $5::boolean OR p.escuela_id IS NULL)
        AND ($6::text IS NULL OR lower(concat_ws(' ', u.nombre, u.apellido)) LIKE '%' || lower($6) || '%' ESCAPE '\\')`,
    [ids, f.docenteId, f.programaId, f.escuelaId, f.sinEscuela, f.busqueda ? escaparLike(f.busqueda) : null]
  );
  return rows.map((r) => ({
    id: Number(r.id), nombre: [r.nombre, r.apellido].filter(Boolean).join(" ").trim(), estado: r.estado,
    programa: r.programa_id ? { id: Number(r.programa_id), nombre: r.programa } : null,
    escuela: r.escuela_id ? { id: Number(r.escuela_id), nombre: r.escuela } : null,
  }));
}

/**
 * Opciones de los filtros calculadas sobre el ALCANCE (no sobre los filtros elegidos): administración y coordinación ven todo el catálogo
 * (también escuelas sin docentes); gestor y analista, solo las escuelas, programas y grupos de sus docentes asignados.
 */
async function opcionesDelAlcance(db, alcance, semestre) {
  const ids = alcance?.global === false ? [...alcance.docentes].map(Number) : null;
  if (ids && ids.length === 0) return { escuelas: [], programas: [], grupos: [], sin_escuela: false };
  const [programas, escuelas, grupos] = await Promise.all([
    ids
      ? db.query(`SELECT DISTINCT p.id, p.nombre, p.escuela_id FROM usuarios u JOIN programas p ON p.id = u.programa_id WHERE u.id = ANY($1::int[]) ORDER BY p.nombre`, [ids])
      : db.query(`SELECT id, nombre, escuela_id FROM programas ORDER BY nombre`),
    ids
      ? db.query(`SELECT DISTINCT e.id, e.nombre FROM usuarios u JOIN programas p ON p.id = u.programa_id JOIN escuelas e ON e.id = p.escuela_id WHERE u.id = ANY($1::int[]) ORDER BY e.nombre`, [ids])
      : db.query(`SELECT id, nombre FROM escuelas ORDER BY nombre`),
    !semestre ? { rows: [] }
      : ids
        ? db.query(`SELECT DISTINCT g.id, g.nombre FROM docente_grupo_matriz h JOIN grupos_matriz g ON g.id = h.grupo_id WHERE h.docente_id = ANY($1::int[]) AND g.semestre = $2
                    UNION SELECT g.id, g.nombre FROM usuarios u JOIN grupos_matriz g ON g.id = u.grupo_matriz_id WHERE u.id = ANY($1::int[]) AND g.semestre = $2 ORDER BY 2`, [ids, semestre]).catch(() =>
            db.query(`SELECT DISTINCT g.id, g.nombre FROM usuarios u JOIN grupos_matriz g ON g.id = u.grupo_matriz_id WHERE u.id = ANY($1::int[]) AND g.semestre = $2 ORDER BY g.nombre`, [ids, semestre]))
        : db.query(`SELECT id, nombre FROM grupos_matriz WHERE semestre = $1 ORDER BY nombre`, [semestre]),
  ]);
  const prog = programas.rows.map((p) => ({ id: Number(p.id), nombre: p.nombre, escuela_id: p.escuela_id != null ? Number(p.escuela_id) : null }));
  return {
    escuelas: escuelas.rows.map((e) => ({ id: Number(e.id), nombre: e.nombre })),
    programas: prog,
    grupos: grupos.rows.map((g) => ({ id: Number(g.id), nombre: g.nombre })),
    sin_escuela: prog.some((p) => p.escuela_id == null),
  };
}

/**
 * Carga la población del reporte: docentes del alcance y los filtros, con su matriz del semestre consultado, metas, iniciativas y eventos.
 * Lanza 404 si un perfil con alcance pide una escuela o un programa sin docentes asignados (no se revela su contenido ni su existencia).
 */
export async function cargarPoblacion(db, query = {}, { alcance = { global: true }, flujo = false } = {}) {
  const hoy = hoyBogota();
  const f = leerFiltrosReporte(query);
  const semestre = await resolverSemestre(db, leerSemestreParam(query));
  const calendario = semestre.calendario;
  const corte = contextoCorte(calendario, hoy);
  const candidatos = await docentesCandidatos(db, f, alcance);
  if (alcance?.global === false && (f.escuelaId || f.programaId || f.sinEscuela) && candidatos.length === 0) {
    throw new ErrorNegocio(404, "FUERA_DE_ALCANCE", "No tienes docentes asignados en la escuela o el programa solicitado.");
  }
  const porId = new Map(candidatos.map((c) => [c.id, c]));
  const entradasTodas = semestre.codigo && candidatos.length
    ? await loadMatrixForDocentes(db, { semestre: semestre.codigo, hoy, docenteIds: candidatos.map((c) => c.id), preaprobacion: flujo })
    : [];
  const esquema = await estadoEsquema(db);
  if (!esquema.roles && (f.analistas || f.gestores)) {
    throw new ErrorNegocio(503, "ESQUEMA_PENDIENTE", "Los filtros por analista y gestor requieren la migración fase29 (pendiente de aprobación).");
  }
  const responsables = esquema.roles && semestre.codigo ? await mapaResponsables(db, semestre.codigo) : new Map();
  const respDe = (id) => responsables.get(id) ?? { analista: null, gestor: null, pasante: null };
  const coincideResp = (filtro, r) => !filtro || (r ? filtro.ids.has(r.id) : filtro.sin);
  const entradas = entradasTodas
    .filter((e) => f.grupoId == null || e.docente.grupo_id === f.grupoId)
    .filter((e) => coincideResp(f.analistas, respDe(e.docente.id).analista) && coincideResp(f.gestores, respDe(e.docente.id).gestor));
  const conMatriz = new Set(entradasTodas.map((e) => e.docente.id));
  // Sin grupo en el semestre: docentes ACTIVOS de la población (alcance + filtros) sin matriz en ese semestre. Con filtro de grupo o de
  // responsable no aplica (esos filtros solo existen para docentes con matriz).
  const sinGrupo = f.grupoId == null && !f.analistas && !f.gestores ? candidatos.filter((c) => c.estado === "activo" && !conMatriz.has(c.id)) : [];
  const [grupos, iniciativas, eventos] = await Promise.all([
    cargarGrupos(db, entradas.map((e) => e.docente.grupo_id)),
    cargarIniciativas(db, entradas.map((e) => e.docente.id), semestre.codigo),
    cargarEventos(db, entradas.flatMap((e) => e.items.map((i) => i.entregable_id))),
  ]);
  const opciones = await opcionesDelAlcance(db, alcance, semestre.codigo);
  return { hoy, f, semestre, calendario, corte, porId, entradas, sinGrupo, grupos, iniciativas, eventos, responsables: esquema.roles ? respDe : null, flujo, opciones };
}

// ───────── Filas y consolidados ─────────
function filaDocente(e, pob) {
  const { hoy, corte, porId, grupos, iniciativas } = pob;
  const m = metricasConNulos(e.items, hoy, corte);
  const ident = porId.get(e.docente.id);
  const grupo = grupos.get(e.docente.grupo_id) ?? null;
  return {
    id: e.docente.id,
    nombre: ident?.nombre || e.docente.nombre || "—",
    estado_usuario: ident?.estado ?? "activo",
    escuela: ident?.escuela ?? null,
    programa: ident?.programa ?? null,
    grupo: e.docente.grupo_id ? { id: e.docente.grupo_id, nombre: e.docente.grupo_nombre } : null,
    responsables: pob.responsables ? pob.responsables(e.docente.id) : null,
    indicadores: m.indicadores,
    conteos: conteosDe(m),
    horas: { programadas: m.horas_programadas, reportadas: m.horas_reportadas, aprobadas: m.horas_aprobadas },
    metas: resumenMetasDocente({ grupo, items: e.items, iniciativas: iniciativas.get(e.docente.id) ?? [], hoy, contexto: corte }),
    _items: e.items,
  };
}

/** Metas consolidadas por unidad (nunca se mezclan unidades). Proyectos, actividades y horas; los convenios solo informan la meta. */
export function consolidarMetas(filas) {
  return DEFINICION_METAS.map((def) => {
    let meta = 0, valor = 0, util = 0, pendiente = 0, conMeta = 0, cubiertas = 0, disponible = true;
    for (const fila of filas) {
      const x = fila.metas?.find((mm) => mm.clave === def.clave);
      if (!x || !x.asignada) continue;
      conMeta += 1;
      meta += x.meta;
      if (!x.disponible) { disponible = false; continue; }
      valor += x.valor;
      util += Math.min(x.valor, x.meta);
      pendiente += x.pendiente ?? 0;
      if (x.valor >= x.meta) cubiertas += 1;
    }
    const verificacion = def.horas ? "aprobado" : def.subtipo ? null : "registrado";
    return {
      clave: def.clave, nombre: def.nombre, unidad: def.unidad, verificacion,
      docentes_con_meta: conMeta, meta_total: round1(meta),
      disponible: conMeta > 0 && disponible,
      valor_total: conMeta > 0 && disponible ? round1(valor) : null,
      pendiente_total: conMeta > 0 && disponible ? round1(pendiente) : null,
      porcentaje: conMeta > 0 && disponible ? pctONull(util, meta) : null,
      docentes_meta_cubierta: conMeta > 0 && disponible ? cubiertas : null,
      motivo: conMeta === 0 ? "Ningún docente de la selección tiene esta meta asignada." : !disponible ? LIMITACIONES.convenios : null,
    };
  });
}

function bloqueConsolidado(filas, pob) {
  const indicadores = consolidar(filas.map((r) => r.conteos), pob.corte);
  const horas = filas.reduce((s, r) => ({ programadas: s.programadas + r.horas.programadas, reportadas: s.reportadas + r.horas.reportadas, aprobadas: s.aprobadas + r.horas.aprobadas }), { programadas: 0, reportadas: 0, aprobadas: 0 });
  for (const k of Object.keys(horas)) horas[k] = round1(horas[k]);
  return {
    docentes_con_grupo: filas.length,
    indicadores,
    horas,
    distribucion_semaforo: ["verde", "amarillo", "rojo", "no_aplica"].map((s) => ({
      semaforo: s, docentes: filas.filter((r) => (r.indicadores.aplicabilidad === "aplica" ? r.indicadores.semaforo : "no_aplica") === s).length,
    })),
  };
}

function agrupar(filas, clave) {
  const m = new Map();
  for (const r of filas) {
    const k = r[clave]?.id ?? 0;
    if (!m.has(k)) m.set(k, { id: r[clave]?.id ?? null, nombre: r[clave]?.nombre ?? (clave === "escuela" ? "Sin escuela asignada" : "Sin programa"), filas: [] });
    m.get(k).filas.push(r);
  }
  return [...m.values()];
}

function ordenarFilas(filas, f) {
  const sgn = f.dir === "desc" ? -1 : 1;
  const nulo = (v) => (v == null ? Infinity : v);
  const clave = {
    cumplimiento: (r) => nulo(r.indicadores.cumplimiento_pct),
    brecha: (r) => nulo(r.indicadores.brecha_pp),
    pendientes: (r) => -(r.conteos.vencidos + r.conteos.observados + r.conteos.en_revision),
  }[f.orden];
  return [...filas].sort((a, b) => {
    if (f.orden === "nombre") return sgn * a.nombre.localeCompare(b.nombre, "es");
    const va = clave(a), vb = clave(b);
    if (va === vb) return a.nombre.localeCompare(b.nombre, "es");
    if (va === Infinity) return 1; // sin dato siempre al final, en ambos sentidos
    if (vb === Infinity) return -1;
    return sgn * (va - vb);
  });
}

function alertasOperativas(filas) {
  const alertas = [];
  const conVencidos = filas.filter((r) => r.conteos.vencidos > 0);
  const criticos = filas.filter((r) => r.indicadores.aplicabilidad === "aplica" && r.indicadores.semaforo === "rojo");
  const revision = filas.reduce((s, r) => s + r.conteos.en_revision, 0);
  const observados = filas.reduce((s, r) => s + r.conteos.observados, 0);
  if (criticos.length) alertas.push({ id: "criticos", tono: "alerta", responsable: "docente", texto: `${criticos.length} docente(s) con cumplimiento crítico (menos del 50 % de sus exigibles aprobados).` });
  if (conVencidos.length) alertas.push({ id: "vencidos", tono: "alerta", responsable: "docente", texto: `${conVencidos.length} docente(s) tienen entregables vencidos (${conVencidos.reduce((s, r) => s + r.conteos.vencidos, 0)} en total).` });
  if (observados) alertas.push({ id: "observados", tono: "aviso", responsable: "docente", texto: `${observados} entregable(s) observados esperan corrección del docente.` });
  if (revision) alertas.push({ id: "revision", tono: "info", responsable: "revision", texto: `${revision} evidencia(s) esperan revisión institucional: no dependen del docente.` });
  return alertas;
}

/** Bloque de revisión con el flujo de preaprobación: solo si está activo (si no, no existe en la respuesta). */
const revisionFlujo = (ind, flujo) => (flujo ? { pendientes_revision_preliminar: ind.pendientes_revision_preliminar ?? 0, pendientes_revision_definitiva: ind.pendientes_revision_definitiva ?? 0 } : null);

function filaParaApi(r, flujo) {
  const { _items, ...resto } = r;
  return { ...resto, revision: revisionFlujo(r.indicadores, flujo) };
}

function nivelConsolidado(grupo, pob, extra = {}) {
  const b = bloqueConsolidado(grupo.filas, pob);
  return { id: grupo.id, nombre: grupo.nombre, ...extra, ...b, revision: revisionFlujo(b.indicadores, pob.flujo) };
}

function contextoDe(pob, activo) {
  const sa = semanaActual(pob.calendario, pob.hoy);
  const historico = pob.semestre.codigo != null && pob.semestre.codigo !== activo;
  return {
    semestre: pob.semestre.codigo,
    semestre_activo: activo,
    historico,
    fecha_corte: pob.corte.fecha_corte,
    semana_academica: pob.corte.semana_academica,
    estado_semestre: sa.estado,
    zona_horaria: "America/Bogota",
    flujo_preaprobacion: pob.flujo === true,
    clasificacion: { tipo: "vigente", historica_disponible: false, aviso: historico ? LIMITACIONES.clasificacion_historica : LIMITACIONES.clasificacion_vigente },
  };
}

/**
 * GET /admin/informes — reporte consolidado de la población filtrada: resumen (institución, escuela o programa según los filtros),
 * comparativo de escuelas y de programas, docentes, evolución semanal y mensual, distribución, alertas y metas por unidad.
 */
export async function consultarReporte(db, query = {}, { alcance = { global: true }, flujo = false, semestreActivo } = {}) {
  const pob = await cargarPoblacion(db, query, { alcance, flujo });
  const activo = semestreActivo ? await semestreActivo(db) : null;
  return armarReporte(pob, { activo, alcance });
}

export function armarReporte(pob, { activo = null, alcance = { global: true } } = {}) {
  const filas = pob.entradas.map((e) => filaDocente(e, pob));
  const consolidado = bloqueConsolidado(filas, pob);
  const items = filas.flatMap((r) => r._items);
  const evolucion = evolucionVerificable(items, { calendario: pob.calendario, hoy: pob.hoy, eventos: pob.eventos });
  const escuelas = agrupar(filas, "escuela").map((g) => nivelConsolidado(g, pob, { programas: [...new Set(g.filas.map((r) => r.programa?.nombre).filter(Boolean))].sort() }))
    .sort((a, b) => (a.id == null) - (b.id == null) || a.nombre.localeCompare(b.nombre, "es"));
  const programas = agrupar(filas, "programa").map((g) => nivelConsolidado(g, pob, { escuela: g.filas[0]?.escuela ?? null }))
    .sort((a, b) => (a.id == null) - (b.id == null) || a.nombre.localeCompare(b.nombre, "es"));
  const f = pob.f;
  const nivel = f.docenteId ? "docente" : f.programaId ? "programa" : f.escuelaId || f.sinEscuela ? "escuela" : "institucional";
  const sel = {
    escuela: f.sinEscuela ? "Sin escuela asignada" : f.escuelaId ? (filas[0]?.escuela?.nombre ?? pob.sinGrupo[0]?.escuela?.nombre ?? null) : null,
    programa: f.programaId ? (filas[0]?.programa?.nombre ?? pob.sinGrupo[0]?.programa?.nombre ?? null) : null,
    grupo: f.grupoId ? filas[0]?.grupo?.nombre ?? null : null,
  };
  return {
    version: 1,
    nivel,
    contexto: contextoDe(pob, activo),
    alcance_usuario: alcance?.global === false ? "asignados" : "global",
    filtros: { ...f, analistas: f.analistas ? [...f.analistas.ids] : null, gestores: f.gestores ? [...f.gestores.ids] : null, descripcion: describirFiltros(f, sel) },
    seleccion: sel,
    resumen: {
      docentes_activos: filas.filter((r) => r.estado_usuario === "activo").length + pob.sinGrupo.length,
      docentes_con_grupo: filas.length,
      docentes_sin_grupo: pob.sinGrupo.length,
      escuelas_incluidas: escuelas.filter((x) => x.id != null).length,
      programas_incluidos: programas.filter((x) => x.id != null).length,
      ...consolidado,
      revision: revisionFlujo(consolidado.indicadores, pob.flujo),
    },
    escuelas,
    programas,
    opciones: pob.opciones,
    docentes: ordenarFilas(filas, f).map((r) => filaParaApi(r, pob.flujo)),
    docentes_sin_grupo: pob.sinGrupo.map((c) => ({ id: c.id, nombre: c.nombre, escuela: c.escuela, programa: c.programa })),
    evolucion,
    metas: consolidarMetas(filas),
    alertas: alertasOperativas(filas),
    calendario: construirCalendario(pob.calendario, { hoy: pob.hoy, activo: pob.semestre.activo }),
    limitaciones: LIMITACIONES,
    avisos: [
      ...(alcance?.global === false ? ["Ves únicamente a los docentes que tienes asignados en el semestre activo: los consolidados se calculan solo sobre ellos."] : []),
      ...(!pob.calendario ? ["El semestre no tiene calendario configurado: no se pueden ubicar semanas ni fechas límite."] : []),
    ],
  };
}

// ───────── Seguimiento semanal ─────────
/** Movimiento de la semana y acumulado al corte de un conjunto de ítems (un docente o una población). */
export function semanaDe(items, { calendario, hoy, semana, eventos }) {
  const cal = construirCalendario(calendario, { hoy });
  const s = cal.semanas[semana - 1];
  const { corte, futuro } = corteSemana(calendario, semana, hoy);
  const base = prepararParaHistorico(items, eventos);
  const evo = evolucionVerificable(items, { calendario, hoy, eventos });
  const p = evo.semanal[semana - 1] ?? null;
  const prev = semana > 1 ? evo.semanal[semana - 2] ?? null : null;
  const desde = s?.desde;
  const enSemana = (t) => t && fechaBogota(t) >= desde && fechaBogota(t) <= corte;
  const reaperturaEnSemana = items.some((i) => {
    const r = i.entregable_id != null ? eventos.get(i.entregable_id)?.ultima_reapertura : null;
    return r && fechaBogota(r) >= desde;
  });
  const aprobadosSinFecha = base.some((i) => i.clasificacion.aprobado && !(i.aprobado_en ?? i.revisado_en));
  const fiableMovimiento = !futuro && !reaperturaEnSemana && !aprobadosSinFecha;
  const cum = futuro ? null : cumplimientoAlCorte(base, corte);
  const fiableCorte = p?.fiable !== false && !futuro;
  const k = (i) => i.clasificacion;
  return {
    semana,
    desde,
    hasta: s?.hasta ?? corte,
    corte,
    parcial: s?.parcial ?? false,
    futuro,
    en_curso: s?.estado === "actual",
    acumulado: futuro ? null : {
      fiable: fiableCorte,
      motivo_no_fiable: fiableCorte ? null : p?.motivo_no_fiable ?? "no_reconstruible",
      avance_real_pct: fiableCorte ? p?.real_pct ?? null : null,
      avance_esperado_pct: p?.esperado_pct ?? null,
      brecha_pp: fiableCorte ? p?.brecha_pp ?? null : null,
      exigibles: cum.exigibles,
      exigibles_aprobados: fiableCorte ? cum.exigibles_aprobados : null,
      cumplimiento_pct: fiableCorte ? cum.cumplimiento_pct : null,
    },
    variacion: (() => {
      if (futuro || !prev || prev.futuro) return { disponible: false, motivo: semana === 1 ? "Es la primera semana del semestre." : "No hay un corte anterior comparable." };
      if (prev.fiable === false || p?.fiable === false) return { disponible: false, motivo: "El corte anterior o el actual no son reconstruibles con certeza." };
      return {
        disponible: true,
        real_pp: p.real_pct != null && prev.real_pct != null ? round1(p.real_pct - prev.real_pct) : null,
        brecha_pp: p.brecha_pp != null && prev.brecha_pp != null ? round1(p.brecha_pp - prev.brecha_pp) : null,
      };
    })(),
    movimiento: futuro ? null : {
      fiable: fiableMovimiento,
      motivo_no_fiable: fiableMovimiento ? null : reaperturaEnSemana ? "reapertura" : "aprobados_sin_fecha",
      aprobados: fiableMovimiento ? base.filter((i) => k(i).aprobado && enSemana(i.aprobado_en ?? i.revisado_en)).length : null,
      // El primer envío no cambia con los reenvíos: siempre es reconstruible.
      reportados_primer_envio: items.filter((i) => enSemana(i.fecha_primer_envio)).length,
      programados_semana: items.filter((i) => Number(i.semana_numero) === semana).length,
    },
    estado_actual: {
      observados: items.filter((i) => k(i).estado === "observado").length,
      pendientes_revision: items.filter((i) => k(i).estado === "enviado").length,
      pendientes_accion_docente: items.filter((i) => k(i).requiere_accion_docente).length,
      vencidos: items.filter((i) => k(i).vencido).length,
    },
  };
}

/** GET /admin/informes/semanal — por docente y consolidado: acumulado al corte de la semana, movimiento de la semana y estado actual. */
export async function consultarSemanal(db, query = {}, { alcance = { global: true }, flujo = false, semestreActivo } = {}) {
  const pob = await cargarPoblacion(db, query, { alcance, flujo });
  const activo = semestreActivo ? await semestreActivo(db) : null;
  return armarSemanal(pob, { activo, alcance });
}

export function armarSemanal(pob, { activo = null, alcance = { global: true } } = {}) {
  const { calendario, hoy, eventos, f } = pob;
  if (!calendario) throw new ErrorNegocio(409, "SIN_CALENDARIO", "El semestre no tiene calendario configurado: no hay semanas que consultar.");
  const sa = semanaActual(calendario, hoy);
  const ultimaMedible = sa.estado === "en_curso" ? sa.numero : sa.estado === "finalizado" ? calendario.num_semanas : 0;
  const semana = f.semana ?? (ultimaMedible || 1);
  if (semana > calendario.num_semanas) throw new ErrorNegocio(400, "SEMANA_INVALIDA", `El semestre tiene ${calendario.num_semanas} semanas.`);
  if (ultimaMedible === 0 || semana > ultimaMedible) throw new ErrorNegocio(400, "SEMANA_FUTURA", "La semana elegida aún no ha comenzado: no tiene movimiento que medir.");
  const filas = pob.entradas.map((e) => {
    const ident = pob.porId.get(e.docente.id);
    return {
      id: e.docente.id,
      nombre: ident?.nombre || e.docente.nombre,
      escuela: ident?.escuela ?? null,
      programa: ident?.programa ?? null,
      grupo: e.docente.grupo_id ? { id: e.docente.grupo_id, nombre: e.docente.grupo_nombre } : null,
      responsables: pob.responsables ? pob.responsables(e.docente.id) : null,
      ...semanaDe(e.items, { calendario, hoy, semana, eventos }),
    };
  });
  const nulo = (v) => (v == null ? Infinity : v);
  const orden = { cumplimiento: (r) => nulo(r.acumulado?.cumplimiento_pct), brecha: (r) => nulo(r.acumulado?.brecha_pp), pendientes: (r) => -(r.estado_actual.vencidos + r.estado_actual.observados) }[f.orden];
  const sgn = f.dir === "desc" ? -1 : 1;
  filas.sort((a, b) => {
    if (!orden) return sgn * a.nombre.localeCompare(b.nombre, "es");
    const va = orden(a), vb = orden(b);
    if (va === vb) return a.nombre.localeCompare(b.nombre, "es");
    if (va === Infinity) return 1;
    if (vb === Infinity) return -1;
    return sgn * (va - vb);
  });
  const items = pob.entradas.flatMap((e) => e.items);
  return {
    version: 1,
    contexto: contextoDe(pob, activo),
    alcance_usuario: alcance?.global === false ? "asignados" : "global",
    filtros: { ...f, analistas: f.analistas ? [...f.analistas.ids] : null, gestores: f.gestores ? [...f.gestores.ids] : null, descripcion: describirFiltros(f) },
    semana,
    opciones: pob.opciones,
    semanas_disponibles: construirCalendario(calendario, { hoy }).semanas.filter((s) => s.numero <= ultimaMedible).map((s) => ({ numero: s.numero, desde: s.desde, hasta: s.hasta, parcial: s.parcial, mes: s.mes })),
    consolidado: { docentes: filas.length, ...semanaDe(items, { calendario, hoy, semana, eventos }) },
    docentes: filas,
    definiciones: {
      acumulado: "Avance real, esperado, brecha y cumplimiento acumulados desde el inicio del semestre hasta el corte de la semana (fin de la semana, u hoy si está en curso). Mismas fórmulas que el panel del docente.",
      movimiento: "Lo que ocurrió DENTRO de la semana: entregables aprobados con fecha de aprobación en la semana y entregables con su primer envío en la semana.",
      estado_actual: LIMITACIONES.estado_actual,
      no_reconstruible: LIMITACIONES.historico,
    },
    limitaciones: LIMITACIONES,
  };
}
