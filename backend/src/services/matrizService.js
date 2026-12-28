// Seguimiento de Proyección Social: lectura de la matriz, indicadores, estados,
// evidencias y asociación con iniciativas. Única fuente de verdad: todas las
// rutas (docente y admin) calculan a través de este módulo.
//
//  - Funciones puras (fechas, estados, indicadores, evidencias, transiciones): sin BD.
//  - Cargadores (loadMatrixItems / loadMatrixForDocentes): leen la matriz con el
//    calendario real del semestre (tabla `semestres`); nunca se asume una fecha.
import { pool } from "../db.js";
import { flujosActivos } from "./flujoPreaprobacion.js";
import {
  ZONA_HORARIA, SEMAFORO_UMBRALES, round1, pctONull, contarClasificaciones, indicadoresDesdeConteos, semaforoCumplimiento, semaforoHistorico,
  aplicabilidadDe,
} from "./indicadores.js";

// Fase 2: las fórmulas viven en ./indicadores.js (motor canónico); aquí se reexportan para los consumidores existentes.
export { ZONA_HORARIA, SEMAFORO_UMBRALES, round1, pctONull };
export const ESTADOS = ["no_iniciado", "borrador", "enviado", "observado", "aprobado"];

/** Porcentaje de los campos HISTÓRICOS (pct_*): 0 sin denominador, como siempre. El contrato `indicadores` usa null. */
const pct = (n, d) => (d > 0 ? round1((n / d) * 100) : 0);

/** Error de negocio con código HTTP y código estable para el cliente. */
export class ErrorNegocio extends Error {
  constructor(status, codigo, mensaje, extra = {}) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    this.extra = extra;
  }
}

export function responderError(res, error, contexto) {
  if (error instanceof ErrorNegocio) {
    return res.status(error.status).json({ error: error.message, codigo: error.codigo, ...error.extra });
  }
  console.error(contexto, error);
  return res.status(500).json({ error: "Error interno" });
}

// ───────────────────────── Fechas ─────────────────────────

const DIA_MS = 24 * 60 * 60 * 1000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Fase 7 (rendimiento, sin cambio de resultado): un único formateador y memoria acotada de instantes ya convertidos. Construir un
// Intl.DateTimeFormat por llamada dominaba el tiempo de los reportes (miles de cortes × entregables). La conversión es pura.
const FORMATO_BOGOTA = new Intl.DateTimeFormat("en-CA", { timeZone: ZONA_HORARIA, year: "numeric", month: "2-digit", day: "2-digit" });
const MEMO_FECHA = new Map();
const MEMO_MAX = 50000;

/** Fecha civil (YYYY-MM-DD) de un instante en America/Bogota. */
export function fechaBogota(instante = new Date()) {
  const d = instante instanceof Date ? instante : new Date(instante);
  const t = d.getTime();
  if (Number.isNaN(t)) return null;
  const memo = MEMO_FECHA.get(t);
  if (memo !== undefined) return memo;
  const parts = FORMATO_BOGOTA.formatToParts(d);
  const get = (k) => parts.find((p) => p.type === k).value;
  const r = `${get("year")}-${get("month")}-${get("day")}`;
  if (MEMO_FECHA.size >= MEMO_MAX) MEMO_FECHA.clear();
  MEMO_FECHA.set(t, r);
  return r;
}

export const hoyBogota = (ahora = new Date()) => fechaBogota(ahora);

/**
 * Normaliza una columna DATE a YYYY-MM-DD. node-pg entrega los DATE como Date a
 * medianoche *local*, por eso se usan los componentes locales (toISOString
 * desplazaría el día según la zona del servidor).
 */
export function fechaDesdeColumnaDate(v) {
  if (v == null || v === "") return null;
  if (typeof v === "string") {
    const m = v.match(/^(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : null;
  }
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const mm = String(v.getMonth() + 1).padStart(2, "0");
    const dd = String(v.getDate()).padStart(2, "0");
    return `${v.getFullYear()}-${mm}-${dd}`;
  }
  return null;
}

/** Compatibilidad: fecha de calendario (DATE) como YYYY-MM-DD. */
export const toDateOnlyISO = fechaDesdeColumnaDate;

/** Instante (timestamptz) como ISO UTC. */
export const toTimestampISO = (value) => {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const aUTC = (iso) => {
  const m = ISO_RE.exec(iso || "");
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

export function sumarDias(iso, dias) {
  const t = aUTC(iso);
  return t == null ? null : new Date(t + dias * DIA_MS).toISOString().slice(0, 10);
}

export function diferenciaDias(desdeIso, hastaIso) {
  const a = aUTC(desdeIso);
  const b = aUTC(hastaIso);
  return a == null || b == null ? null : Math.round((b - a) / DIA_MS);
}

export function esFechaISO(valor) {
  const t = aUTC(valor);
  return t != null && new Date(t).toISOString().slice(0, 10) === valor; // rechaza 2026-02-31
}

export const NOMBRES_MES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

/** Nombre del mes de una fecha YYYY-MM-DD (independiente de la configuración regional). */
export function mesDeFecha(iso) {
  const m = ISO_RE.exec(iso || "");
  return m ? NOMBRES_MES[Number(m[2]) - 1] : "";
}

// ───────────────────────── Calendario institucional (tabla semestres) ─────────────────────────

/**
 * Calendario de un semestre a partir de una fila de `semestres`
 * ({ codigo, fecha_inicio, fecha_fin, numero_semanas }). Devuelve null si el
 * semestre no está configurado: NO se sustituye por una fecha por defecto.
 */
export function normalizarCalendario(fila) {
  const inicio = fechaDesdeColumnaDate(fila?.fecha_inicio);
  const semanas = Number(fila?.numero_semanas);
  if (!inicio || !Number.isInteger(semanas) || semanas <= 0) return null;
  return {
    semestre: fila.codigo ?? null,
    fecha_inicio: inicio,
    fecha_fin: fechaDesdeColumnaDate(fila.fecha_fin) ?? sumarDias(inicio, semanas * 7 - 1),
    num_semanas: semanas,
  };
}

/** Semana académica vigente. `estado`: sin_calendario | sin_iniciar | en_curso | finalizado. */
export function semanaActual(calendario, hoy = hoyBogota()) {
  if (!calendario) {
    return {
      semestre: null,
      hoy,
      zona_horaria: ZONA_HORARIA,
      numero: null,
      total_semanas: null,
      estado: "sin_calendario",
      advertencia: "El semestre no tiene calendario configurado (tabla semestres).",
    };
  }
  const total = calendario.num_semanas;
  const base = {
    semestre: calendario.semestre,
    hoy,
    zona_horaria: ZONA_HORARIA,
    total_semanas: total,
    fecha_inicio_semestre: calendario.fecha_inicio,
    fecha_fin_semestre: calendario.fecha_fin,
  };
  const dias = diferenciaDias(calendario.fecha_inicio, hoy);
  if (dias == null) return { ...base, numero: null, estado: "sin_calendario" };
  if (dias < 0) return { ...base, numero: null, estado: "sin_iniciar", dias_para_inicio: -dias };
  const n = Math.floor(dias / 7) + 1;
  if (n > total) return { ...base, numero: null, estado: "finalizado" };
  const inicio = sumarDias(calendario.fecha_inicio, (n - 1) * 7);
  return { ...base, numero: n, estado: "en_curso", fecha_inicio_semana: inicio, fecha_fin_semana: sumarDias(inicio, 6) };
}

// ───────────────────────── Fase 5 · Calendario académico dinámico ─────────────────────────
//
// ÚNICA fuente de meses y semanas: las fechas reales del semestre (tabla `semestres`). No hay listas fijas de meses (feb–may, ago–nov):
// los meses son los que toca el intervalo [fecha_inicio, fecha_fin], en orden cronológico (también si cruza de año).
//   · Semana n = [inicio + 7(n−1), inicio + 7n − 1], recortada a fecha_fin (semana parcial). Es la misma convención de semanaActual,
//     evolucionAcumulada y del cálculo de fechas de las plantillas (inicio del semestre + desfase en días).
//   · Mes = mes civil; el primero y el último pueden ser parciales (el semestre empieza o termina a mitad de mes).
//   · Estado de cada periodo respecto de la fecha de corte (hoy en America/Bogota): transcurrido | actual | futuro.
// Un entregable se ubica por su FECHA EFECTIVA (fecha límite con la excepción individual aplicada; si no tiene, su fecha de inicio).
// Si esa fecha cae fuera del semestre (excepción autorizada fuera del periodo) NO se oculta: se marca `ubicacion` y se informa aparte.

const pad2 = (n) => String(n).padStart(2, "0");
/** Clave de mes (YYYY-MM) de una fecha YYYY-MM-DD. */
export const claveMesDe = (iso) => (ISO_RE.test(iso || "") ? iso.slice(0, 7) : null);
function finDeMes(clave) {
  const [y, m] = clave.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function mesSiguiente(clave) {
  let [y, m] = clave.split("-").map(Number);
  m += 1;
  if (m > 12) { m = 1; y += 1; }
  return `${y}-${pad2(m)}`;
}
const estadoTramo = (desde, hasta, hoy) => (!hoy ? null : hasta < hoy ? "transcurrido" : desde > hoy ? "futuro" : "actual");
export const UBICACIONES_PERIODO = ["en_periodo", "antes_del_periodo", "despues_del_periodo", "sin_fecha"];

/** Semanas académicas del calendario normalizado (normalizarCalendario). */
export function semanasDelCalendario(calendario, hoy = hoyBogota()) {
  if (!calendario) return [];
  const out = [];
  for (let n = 1; n <= calendario.num_semanas; n += 1) {
    const desde = sumarDias(calendario.fecha_inicio, (n - 1) * 7);
    const finCompleta = sumarDias(desde, 6);
    const fueraDeFechas = desde > calendario.fecha_fin;
    const hasta = !fueraDeFechas && finCompleta > calendario.fecha_fin ? calendario.fecha_fin : finCompleta;
    const meses = [];
    for (let k = claveMesDe(desde); k && k <= claveMesDe(hasta); k = mesSiguiente(k)) meses.push(k);
    out.push({
      numero: n,
      desde,
      hasta,
      dias: diferenciaDias(desde, hasta) + 1,
      parcial: hasta !== finCompleta,
      fuera_de_fechas: fueraDeFechas,
      mes: claveMesDe(desde),
      meses,
      estado: estadoTramo(desde, hasta, hoy),
    });
  }
  return out;
}

/** Ubica una fecha YYYY-MM-DD en el calendario: { mes_academico, semana_academica, ubicacion }. */
export function ubicarFecha(iso, calendario) {
  if (!ISO_RE.test(iso || "")) return { mes_academico: null, semana_academica: null, ubicacion: "sin_fecha" };
  if (!calendario) return { mes_academico: claveMesDe(iso), semana_academica: null, ubicacion: "en_periodo" };
  if (iso < calendario.fecha_inicio) return { mes_academico: claveMesDe(iso), semana_academica: null, ubicacion: "antes_del_periodo" };
  if (iso > calendario.fecha_fin) return { mes_academico: claveMesDe(iso), semana_academica: null, ubicacion: "despues_del_periodo" };
  const n = Math.floor(diferenciaDias(calendario.fecha_inicio, iso) / 7) + 1;
  return { mes_academico: claveMesDe(iso), semana_academica: n <= calendario.num_semanas ? n : null, ubicacion: "en_periodo" };
}

/** Fecha efectiva de referencia de un ítem de matriz: fecha límite (con excepción) o, sin ella, la de inicio. */
export const fechaReferenciaItem = (item) => item?.fecha_fin_calculada || item?.fecha_inicio_calculada || null;

/**
 * Anota cada ítem con su ubicación en el calendario (aditivo; no cambia `mes` ni `semana_numero` de la plantilla, que la API
 * institucional sigue publicando tal cual): mes_academico (YYYY-MM), mes_calendario (nombre), semana_academica y ubicacion_periodo.
 */
export function anotarCalendario(items, calendario) {
  for (const it of items || []) {
    const u = ubicarFecha(fechaReferenciaItem(it), calendario);
    it.mes_academico = u.mes_academico;
    it.mes_calendario = u.mes_academico ? NOMBRES_MES[Number(u.mes_academico.slice(5, 7)) - 1] : null;
    it.semana_academica = u.semana_academica;
    it.ubicacion_periodo = u.ubicacion;
  }
  return items;
}

/**
 * Contrato interno del calendario académico (Fase 5). `calendario` = normalizarCalendario(fila de semestres).
 * Sin calendario devuelve estado «sin_calendario» y listas vacías: nunca se inventan fechas.
 */
export function construirCalendario(calendario, { hoy = hoyBogota(), activo = null } = {}) {
  const sa = semanaActual(calendario ?? null, hoy);
  const corte = contextoCorte(calendario ?? null, hoy);
  if (!calendario) {
    return {
      semestre_id: null, codigo: null, fecha_inicio: null, fecha_fin: null, fecha_corte: hoy, zona_horaria: ZONA_HORARIA,
      estado: "sin_calendario", activo, num_semanas: null, semana_actual: null, mes_actual: null, meses: [], semanas: [],
    };
  }
  const semanas = semanasDelCalendario(calendario, hoy);
  const meses = [];
  let orden = 1;
  for (let k = claveMesDe(calendario.fecha_inicio); k <= claveMesDe(calendario.fecha_fin); k = mesSiguiente(k)) {
    const inicioMes = `${k}-01`;
    const finMes = finDeMes(k);
    const desde = inicioMes < calendario.fecha_inicio ? calendario.fecha_inicio : inicioMes;
    const hasta = finMes > calendario.fecha_fin ? calendario.fecha_fin : finMes;
    meses.push({
      clave: k,
      anio: Number(k.slice(0, 4)),
      mes: Number(k.slice(5, 7)),
      nombre: NOMBRES_MES[Number(k.slice(5, 7)) - 1],
      orden: orden++,
      desde,
      hasta,
      dias: diferenciaDias(desde, hasta) + 1,
      parcial: desde !== inicioMes || hasta !== finMes,
      semanas: semanas.filter((s) => !s.fuera_de_fechas && s.meses.includes(k)).map((s) => s.numero),
      estado: estadoTramo(desde, hasta, hoy),
    });
  }
  const enRango = hoy >= calendario.fecha_inicio && hoy <= calendario.fecha_fin;
  return {
    semestre_id: calendario.semestre,
    codigo: calendario.semestre,
    fecha_inicio: calendario.fecha_inicio,
    fecha_fin: calendario.fecha_fin,
    fecha_corte: corte.fecha_corte,
    zona_horaria: ZONA_HORARIA,
    estado: sa.estado,
    activo,
    num_semanas: calendario.num_semanas,
    semana_actual: corte.semana_academica,
    mes_actual: enRango ? claveMesDe(hoy) : null,
    meses,
    semanas,
  };
}

// ───────────────────────── Categorías / iniciativas ─────────────────────────

export function categoriaSlug(categoria, fase) {
  const text = `${categoria || ""} ${fase || ""}`.toLowerCase();
  if (text.includes("capacit")) return "capacitacion";
  if (text.includes("conveni")) {
    if (text.includes("nuevo")) return "convenio_nuevo";
    return "convenio_dinamizado";
  }
  if (text.includes("presup")) return "presupuesto";
  if (text.includes("proyect")) return "proyecto";
  const m = text.match(/actividad\s*(\d+)/i);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 4) return `actividad${n}`;
  }
  if (text.includes("actividad")) return "actividad1";
  return "proyecto";
}

/** Tipo de `proyectos.tipo` que corresponde a una categoría de plantilla (null = cualquiera). */
export function tipoIniciativaDeCategoria(slug) {
  if (slug === "proyecto") return "proyecto";
  if (slug.startsWith("actividad")) return "actividad";
  if (slug.startsWith("convenio")) return "convenio";
  if (slug === "capacitacion") return "capacitacion";
  return null;
}

// ───────────────────────── Estados ─────────────────────────

const tieneContenido = (it) =>
  Boolean(it.url_evidencia || it.actividad_reportada || it.descripcion_reporte || it.evidencia_exenta);

/**
 * Estado de revisión efectivo: no_iniciado | borrador | enviado | observado | aprobado.
 * "Vencido" NO es un estado, es una condición calculada (estaVencido). Un `completado`
 * sin estado de revisión válido no cuenta como envío.
 */
export function estadoEfectivo(item) {
  if (!item || item.entregable_id == null) return "no_iniciado";
  const rev = item.estado_revision;
  if (rev === "aprobado") return "aprobado";
  if (rev === "observado") return "observado";
  if (rev === "borrador") return "borrador";
  if (item.completado === true) return "enviado";
  // Filas históricas: estado_revision tomó el DEFAULT 'enviado' sin que se enviara nada.
  return tieneContenido(item) ? "borrador" : "no_iniciado";
}

/**
 * Fase 2 · Equivalente SQL de estadoEfectivo para agregados que no cargan la matriz (avance por iniciativa del portal docente).
 * aprobado ⇔ estado_revision = 'aprobado' · reportado ⇔ aprobado, o enviado con `completado` (estado nulo = 'enviado', el DEFAULT histórico).
 * Un `completado` observado o en borrador NO es reportado. Cubierto por test/indicadores.test.js (mismo resultado que estadoEfectivo).
 */
export const sqlAprobado = (a) => `(${a}.estado_revision = 'aprobado')`;
export const sqlReportado = (a) =>
  `(${a}.estado_revision = 'aprobado' OR (COALESCE(${a}.completado, false) AND COALESCE(${a}.estado_revision, 'enviado') NOT IN ('observado', 'borrador')))`;

/** Vencido: pasó la fecha límite y el docente aún debe una acción (no iniciado, borrador u observado). */
export function estaVencido(item, estado, hoy) {
  if (!item.fecha_fin || !hoy) return false;
  if (!(estado === "no_iniciado" || estado === "borrador" || estado === "observado")) return false;
  return item.fecha_fin < hoy;
}

/** Exigible: la fecha límite es hoy o anterior (el día de vencimiento es exigible pero aún no vencido). */
export function esExigible(item, hoy) {
  return Boolean(item.fecha_fin && hoy && item.fecha_fin <= hoy);
}

export function clasificarItem(item, hoy) {
  const estado = estadoEfectivo(item);
  const fechaPrimerEnvio = item.fecha_primer_envio ? fechaBogota(item.fecha_primer_envio) : null;
  return {
    estado,
    reportado: estado === "enviado" || estado === "aprobado",
    aprobado: estado === "aprobado",
    vencido: estaVencido(item, estado, hoy),
    exigible: esExigible(item, hoy),
    entrega_tardia: Boolean(fechaPrimerEnvio && item.fecha_fin && fechaPrimerEnvio > item.fecha_fin),
    requiere_accion_docente: estado === "no_iniciado" || estado === "borrador" || estado === "observado",
    // Fase 4B: solo si el ítem se cargó con el flujo de preaprobación ACTIVO (preaprobado_envio definido, aunque sea null). Un preaprobado
    // SIGUE siendo «enviado»: reportado, no aprobado, no vencido; no cambia ninguna fórmula. Con el flujo apagado la clave no existe.
    ...(item.preaprobado_envio !== undefined
      ? { preaprobado: clasificarRevision(estado, { preaprobadoEnvio: item.preaprobado_envio, envioActual: item.num_envios }) === "preaprobado" }
      : {}),
  };
}

// ───────────────────────── Indicadores ─────────────────────────

/**
 * Semáforo con el vocabulario histórico (verde · amarillo · rojo · sin_exigibles · sin_datos).
 * Fase 2: se calcula sobre el CUMPLIMIENTO de aprobaciones definitivas (`cumplimiento_exigible`), ya no sobre lo reportado.
 */
export function semaforoRiesgo(m) {
  const aplicabilidad = aplicabilidadDe({ programados: m.total, exigibles: m.exigibles });
  return semaforoHistorico(semaforoCumplimiento(m.cumplimiento_exigible ?? null, aplicabilidad));
}

/** Contexto temporal del contrato: semestre, fecha de corte (hoy en Bogotá o la inyectada) y semana académica de esa fecha. */
export function contextoCorte(calendario, hoy = hoyBogota()) {
  const sa = semanaActual(calendario ?? null, hoy);
  return { semestre: calendario?.semestre ?? null, fecha_corte: hoy, semana_academica: sa.estado === "en_curso" ? sa.numero : null };
}

/**
 * Indicadores de un conjunto de ítems ya clasificados (cálculo único para todas las pantallas).
 * Campos históricos: reportado = enviado + aprobado · aprobado = solo aprobado · esperado = exigibles (fecha límite <= corte)
 *  brecha = aprobados − esperado (negativa = atraso) · cumplimiento_exigible = % de exigibles aprobados.
 * `indicadores`: contrato canónico v1 (./indicadores.js), con null cuando no hay denominador y aplicabilidad explícita.
 */
export function calcularMetricas(items, hoy = hoyBogota(), contexto = null) {
  const clasificaciones = [];
  const h = { horas_programadas: 0, horas_reportadas: 0, horas_aprobadas: 0 };
  for (const it of items) {
    const k = it.clasificacion ?? clasificarItem(it, hoy);
    clasificaciones.push(k);
    const horas = Number(it.horas) || 0;
    h.horas_programadas += horas;
    if (k.reportado) h.horas_reportadas += horas;
    if (k.aprobado) h.horas_aprobadas += horas;
  }
  const c = contarClasificaciones(clasificaciones);
  const m = {
    total: c.programados, reportados: c.reportados, aprobados: c.aprobados, enviados_pendientes_revision: c.en_revision,
    observados: c.observados, borradores: c.borradores, no_iniciados: c.no_iniciados, vencidos: c.vencidos, exigibles: c.exigibles,
    exigibles_aprobados: c.exigibles_aprobados, exigibles_reportados: c.exigibles_reportados, pendientes: c.pendientes,
    horas_programadas: round1(h.horas_programadas), horas_reportadas: round1(h.horas_reportadas), horas_aprobadas: round1(h.horas_aprobadas),
    esperado: c.exigibles,
    pct_reportado: pct(c.reportados, c.programados),
    pct_aprobado: pct(c.aprobados, c.programados),
    pct_esperado: pct(c.exigibles, c.programados),
    brecha: c.aprobados - c.exigibles,
    cumplimiento_exigible: pctONull(c.exigibles_aprobados, c.exigibles),
    cumplimiento_reportado_exigible: pctONull(c.exigibles_reportados, c.exigibles),
  };
  m.brecha_pct = round1(m.pct_aprobado - m.pct_esperado);
  m.semaforo = semaforoRiesgo(m);
  m.indicadores = indicadoresDesdeConteos(c, contexto ?? { fecha_corte: hoy });
  return m;
}

/**
 * Métricas con porcentajes HISTÓRICOS en null cuando no hay entregables (nunca un 0 engañoso). Antes estaba duplicada en
 * seguimientoService y en la API institucional; ahora ambas la importan de aquí.
 */
export function metricasConNulos(items, hoy = hoyBogota(), contexto = null) {
  const m = calcularMetricas(items, hoy, contexto);
  if (m.total === 0) return { ...m, pct_reportado: null, pct_aprobado: null, pct_esperado: null, brecha_pct: null };
  return m;
}

/** Conteos sumables de una métrica (para consolidar sin promediar porcentajes). */
export function conteosDe(m) {
  const i = m.indicadores;
  return {
    programados: m.total, exigibles: m.exigibles, aprobados: m.aprobados, exigibles_aprobados: m.exigibles_aprobados, reportados: m.reportados,
    exigibles_reportados: m.exigibles_reportados, en_revision: m.enviados_pendientes_revision, observados: m.observados, borradores: m.borradores,
    no_iniciados: m.no_iniciados, pendientes: m.pendientes, vencidos: m.vencidos,
    // Fase 4B: conteos de revisión solo si la métrica se calculó con el flujo activo (si no, no existen y el consolidado los deja en null).
    ...(i?.pendientes_revision_preliminar != null
      ? { preaprobados: i.preaprobados, pendientes_revision_preliminar: i.pendientes_revision_preliminar, pendientes_revision_definitiva: i.pendientes_revision_definitiva }
      : {}),
  };
}

/** Resumen listo para la API: conserva las claves históricas de `main` y agrega las nuevas. */
export function resumenParaApi(m) {
  return {
    ...m,
    total_entregables: m.total,
    completados: m.reportados, // alias histórico = reportados
    exigibles_a_fecha: m.exigibles,
    completados_exigibles: m.exigibles_reportados,
    porcentaje_semestral: m.pct_reportado,
    porcentaje_real: m.pct_reportado,
    porcentaje_esperado: m.pct_esperado,
    // Fase 2: sin exigibles es null (antes 100). Equivale a cumplimiento_reportado_exigible (histórico, sobre lo reportado).
    cumplimiento_esperado: m.cumplimiento_reportado_exigible,
    brecha_entregables: m.brecha,
    brecha: m.brecha_pct, // puntos porcentuales: aprobado − esperado
  };
}

const MESES_ORDEN = ["febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre", "enero"];
export function etiquetaMes(mes) {
  const k = String(mes || "").trim().toLowerCase();
  return MESES_ORDEN.includes(k) ? k.charAt(0).toUpperCase() + k.slice(1) : String(mes || "").trim();
}

/** Fila de métricas de un mes (alias históricos incluidos). */
function filaMes(mes, sub, hoy, extra = {}) {
  const m = calcularMetricas(sub, hoy);
  // Fase 5: un mes del calendario SIN entregables no tiene denominador: porcentajes null (nunca un 0 % engañoso). Mismas fórmulas.
  if (m.total === 0) for (const k of ["pct_reportado", "pct_aprobado", "pct_esperado"]) m[k] = null;
  return {
    mes,
    ...extra,
    total: m.total,
    completados: m.reportados, // alias histórico
    reportados: m.reportados,
    aprobados: m.aprobados,
    observados: m.observados,
    vencidos: m.vencidos,
    exigibles_a_fecha: m.exigibles,
    porcentaje_mensual: m.pct_reportado, // alias histórico
    porcentaje_esperado: m.pct_esperado,
    pct_reportado: m.pct_reportado,
    pct_aprobado: m.pct_aprobado,
    pct_esperado: m.pct_esperado,
  };
}

/**
 * Fase 5 · Métricas por mes del CALENDARIO del semestre: todos sus meses (también los que no tienen entregables, con total 0), en orden
 * cronológico y con su estado (transcurrido/actual/futuro). Cada ítem cuenta en el mes de su fecha efectiva. Los ítems con fecha fuera del
 * semestre (excepciones) o sin fecha no se pierden: van en filas aparte (`clave` fuera_del_periodo / sin_fecha). Las fórmulas son las de
 * calcularMetricas (sin cambios). Sin calendario se conserva la agrupación anterior por la etiqueta `mes` de la plantilla.
 */
function metricasPorMes(items, hoy, calendario = null) {
  if (!calendario) return metricasPorMesEtiqueta(items, hoy);
  const cal = construirCalendario(calendario, { hoy });
  const conUbicacion = items.map((it) => (it.ubicacion_periodo ? it : anotarCalendario([{ ...it }], calendario)[0]));
  const filas = cal.meses.map((mm) =>
    filaMes(mm.nombre, conUbicacion.filter((it) => it.ubicacion_periodo === "en_periodo" && it.mes_academico === mm.clave), hoy, {
      clave: mm.clave, anio: mm.anio, desde: mm.desde, hasta: mm.hasta, parcial: mm.parcial, estado: mm.estado, futuro: mm.estado === "futuro",
    })
  );
  const fuera = conUbicacion.filter((it) => it.ubicacion_periodo === "antes_del_periodo" || it.ubicacion_periodo === "despues_del_periodo");
  if (fuera.length) filas.push(filaMes("Fuera del periodo", fuera, hoy, { clave: "fuera_del_periodo", estado: null, futuro: false }));
  const sinFecha = conUbicacion.filter((it) => it.ubicacion_periodo === "sin_fecha");
  if (sinFecha.length) filas.push(filaMes("Sin fecha programada", sinFecha, hoy, { clave: "sin_fecha", estado: null, futuro: false }));
  return filas;
}

function metricasPorMesEtiqueta(items, hoy) {
  const grupos = new Map();
  for (const it of items) {
    const label = etiquetaMes(it.mes);
    if (!label) continue;
    if (!grupos.has(label)) grupos.set(label, []);
    grupos.get(label).push(it);
  }
  const minSemana = (l) => Math.min(...grupos.get(l).map((i) => Number(i.semana_numero) || 1e9));
  return [...grupos.keys()]
    .sort((a, b) => minSemana(a) - minSemana(b))
    .map((mes) => {
      const m = calcularMetricas(grupos.get(mes), hoy);
      return {
        mes,
        total: m.total,
        completados: m.reportados, // alias histórico
        reportados: m.reportados,
        aprobados: m.aprobados,
        observados: m.observados,
        vencidos: m.vencidos,
        exigibles_a_fecha: m.exigibles,
        porcentaje_mensual: m.pct_reportado, // alias histórico
        porcentaje_esperado: m.pct_esperado,
        pct_reportado: m.pct_reportado,
        pct_aprobado: m.pct_aprobado,
        pct_esperado: m.pct_esperado,
      };
    });
}

function metricasPorSemana(items, hoy, calendario) {
  const total = items.length;
  const semanas = [...new Set(items.map((i) => Number(i.semana_numero)).filter(Boolean))].sort((a, b) => a - b);
  // Fase 2: con calendario, el acumulado de cada semana sale de la MISMA serie que evolucionAcumulada (corte = último día de la semana o
  // hoy si está en curso; semanas futuras sin real ni reportado). Antes se cortaba siempre el domingo y se proyectaba el estado actual.
  const serie = calendario ? evolucionAcumulada(items, { calendario, hoy }) : null;
  return semanas.map((w) => {
    const sub = items.filter((i) => Number(i.semana_numero) === w);
    const m = calcularMetricas(sub, hoy);
    const punto = serie?.[w - 1] ?? null;
    let acumReportadosPct;
    let acumAprobadosPct;
    let acumEsperadosPct;
    if (punto) {
      acumReportadosPct = punto.reportado_pct;
      acumAprobadosPct = punto.real_pct;
      acumEsperadosPct = punto.esperado_pct;
    } else {
      // Sin calendario (o semana fuera de él): regla anterior, sin cambios (por número de semana o por el cierre de la semana w).
      const corte = calendario ? sumarDias(calendario.fecha_inicio, w * 7 - 1) : null;
      const esperados = corte ? items.filter((i) => i.fecha_fin && i.fecha_fin <= corte) : items.filter((i) => Number(i.semana_numero) <= w);
      const antes = (instante) => !corte || !instante || fechaBogota(instante) <= corte;
      acumReportadosPct = pct(items.filter((i) => i.clasificacion.reportado && antes(i.fecha_primer_envio)).length, total);
      acumAprobadosPct = pct(items.filter((i) => i.clasificacion.aprobado && antes(i.aprobado_en ?? i.revisado_en)).length, total);
      acumEsperadosPct = pct(esperados.length, total);
    }
    return {
      semana_numero: w,
      // Fase 5: con calendario, el mes de la semana es el de su primer día (no la etiqueta de la plantilla).
      mes: calendario ? (mesDeFecha(sumarDias(calendario.fecha_inicio, (w - 1) * 7)) || null) : etiquetaMes(sub[0]?.mes) || null,
      total: m.total,
      completados: m.reportados, // alias histórico
      reportados: m.reportados,
      aprobados: m.aprobados,
      porcentaje_semanal: m.pct_reportado,
      porcentaje_acumulado: acumReportadosPct, // alias histórico (reportado)
      porcentaje_esperado_acumulado: acumEsperadosPct,
      acumulado_reportado_pct: acumReportadosPct,
      acumulado_aprobado_pct: acumAprobadosPct,
      acumulado_esperado_pct: acumEsperadosPct,
      futuro: punto?.futuro ?? false,
    };
  });
}

// ───────────────────────── Avance acumulado (R4) ─────────────────────────
//
// Reutiliza la clasificación oficial (clasificarItem) y el mismo denominador que calcularMetricas (total de la matriz de la población). Lo único
// que agrega es el CORTE temporal de cada semana académica:
//   · corte de la semana w = su último día (inicio del semestre + 7w − 1); para la semana en curso el corte es HOY (Bogotá), no el domingo.
//   · avance real acumulado     = aprobados cuya aprobación (aprobado_en, o revisado_en en filas antiguas) es ≤ corte ÷ total.
//   · reportado acumulado       = enviados o aprobados cuyo primer envío es ≤ corte ÷ total.
//   · avance esperado acumulado = entregables con fecha límite ≤ corte ÷ total (mismo criterio que «exigible»).
//   · brecha (pp)               = real − esperado (mismo signo que brecha_pct: negativa = atraso).
// Un aprobado sin marca de tiempo (filas anteriores al registro de eventos) se considera aprobado desde siempre, como en por_semana.
// Semanas futuras: el real y el reportado son null (no se conocen); el esperado se proyecta y se marca `futuro`.
// Sin entregables (total = 0) todos los porcentajes son null: nunca un 0 % engañoso.
//
// Fase 2 · LIMITACIÓN HISTÓRICA (explícita, sin inventar datos): la serie se reconstruye con el estado ACTUAL de cada entregable y sus marcas
// de tiempo (aprobado_en / revisado_en / fecha_primer_envio). Por eso:
//   · un aprobado SIN marca de tiempo no puede ubicarse en el pasado: en cortes anteriores a hoy el punto se marca `fiable: false` y se informa
//     `sin_evidencia_temporal` (cuántos aprobados se asumieron aprobados desde siempre);
//   · un entregable aprobado y luego reabierto u observado pierde su aprobación también en cortes pasados (el historial de estados no se
//     reconstruye a partir de entregable_eventos). Se declara en LIMITACION_HISTORICA.
export const LIMITACION_HISTORICA =
  "La evolución usa el estado actual de cada entregable y sus fechas de envío y aprobación. Un entregable aprobado sin fecha de aprobación registrada se asume aprobado desde el inicio, y uno aprobado y luego reabierto no cuenta como aprobado en semanas anteriores.";

/** Corte (fecha) de la semana `w`: su último día o hoy si la semana está en curso; null si es futura. */
function corteDeSemana(calendario, w, hoy) {
  const fin = sumarDias(calendario.fecha_inicio, w * 7 - 1);
  const inicio = sumarDias(calendario.fecha_inicio, (w - 1) * 7);
  if (hoy < inicio) return { corte: fin, futuro: true };
  return { corte: fin < hoy ? fin : hoy, futuro: false };
}

function acumuladoAlCorte(items, corte) {
  const antes = (instante) => !instante || fechaBogota(instante) <= corte;
  let aprobados = 0;
  let reportados = 0;
  let esperados = 0;
  let sinFecha = 0;
  for (const i of items) {
    if (i.clasificacion.aprobado && antes(i.aprobado_en ?? i.revisado_en)) {
      aprobados += 1;
      if (!(i.aprobado_en ?? i.revisado_en)) sinFecha += 1;
    }
    if (i.clasificacion.reportado && antes(i.fecha_primer_envio)) reportados += 1;
    if (i.fecha_fin && i.fecha_fin <= corte) esperados += 1;
  }
  return { aprobados, reportados, esperados, sinFecha };
}

/**
 * Fase 7 · Cumplimiento canónico (exigibles aprobados ÷ exigibles, misma definición que calcularMetricas) evaluado en un corte PASADO con la
 * regla de acumuladoAlCorte: exigible = fecha límite <= corte (esExigible); aprobado al corte = aprobado hoy con fecha de aprobación <= corte.
 * En el corte de hoy coincide con calcularMetricas().indicadores.cumplimiento_pct (lo verifican las pruebas). Sin fórmulas nuevas.
 */
export function cumplimientoAlCorte(items, corte) {
  let exigibles = 0;
  let aprobados = 0;
  let sinFecha = 0;
  for (const i of items) {
    if (!esExigible(i, corte)) continue;
    exigibles += 1;
    const f = i.aprobado_en ?? i.revisado_en;
    if (i.clasificacion.aprobado && (!f || fechaBogota(f) <= corte)) {
      aprobados += 1;
      if (!f) sinFecha += 1;
    }
  }
  return { exigibles, exigibles_aprobados: aprobados, cumplimiento_pct: pctONull(aprobados, exigibles), sin_evidencia_temporal: sinFecha };
}

/** Fase 7 · Corte de la semana `w` (fin de semana, u hoy si está en curso) y si es futura. Expone corteDeSemana sin cambiarla. */
export const corteSemana = (calendario, w, hoy = hoyBogota()) => corteDeSemana(calendario, w, hoy);

/** Serie semanal acumulada para TODAS las semanas del calendario (no solo las que tienen entregables). */
export function evolucionAcumulada(items, { calendario, hoy = hoyBogota() } = {}) {
  if (!calendario) return [];
  const total = items.length;
  const serie = [];
  for (let w = 1; w <= calendario.num_semanas; w += 1) {
    const { corte, futuro } = corteDeSemana(calendario, w, hoy);
    const a = acumuladoAlCorte(items, corte);
    const real = futuro ? null : pctONull(a.aprobados, total);
    const esperado = pctONull(a.esperados, total);
    serie.push({
      semana: w,
      desde: sumarDias(calendario.fecha_inicio, (w - 1) * 7),
      corte,
      futuro,
      programados_semana: items.filter((i) => Number(i.semana_numero) === w).length,
      esperados_acumulados: a.esperados,
      aprobados_acumulados: futuro ? null : a.aprobados,
      reportados_acumulados: futuro ? null : a.reportados,
      real_pct: real,
      reportado_pct: futuro ? null : pctONull(a.reportados, total),
      esperado_pct: esperado,
      brecha_pp: real != null && esperado != null ? round1(real - esperado) : null,
      // Un corte pasado con aprobados sin fecha no es reconstruible con certeza; el corte de hoy siempre lo es (estado actual).
      sin_evidencia_temporal: futuro ? null : a.sinFecha,
      fiable: futuro ? null : !(corte < hoy && a.sinFecha > 0),
    });
  }
  return serie;
}

/**
 * Fase 6 · Serie MENSUAL acumulada con los meses del calendario (construirCalendario) y la MISMA regla de corte que la semanal
 * (acumuladoAlCorte): corte = último día del mes dentro del semestre, o hoy si el mes está en curso. Mes futuro: real null.
 */
export function evolucionMensual(items, { calendario, hoy = hoyBogota() } = {}) {
  if (!calendario) return [];
  const total = items.length;
  return construirCalendario(calendario, { hoy }).meses.map((m) => {
    const futuro = hoy < m.desde;
    const corte = futuro || m.hasta < hoy ? m.hasta : hoy;
    const a = acumuladoAlCorte(items, corte);
    const real = futuro ? null : pctONull(a.aprobados, total);
    const esperado = pctONull(a.esperados, total);
    return {
      clave: m.clave, nombre: m.nombre, anio: m.anio, desde: m.desde, hasta: m.hasta, parcial: m.parcial, estado: m.estado, corte, futuro,
      esperados_acumulados: a.esperados,
      aprobados_acumulados: futuro ? null : a.aprobados,
      reportados_acumulados: futuro ? null : a.reportados,
      real_pct: real,
      reportado_pct: futuro ? null : pctONull(a.reportados, total),
      esperado_pct: esperado,
      brecha_pp: real != null && esperado != null ? round1(real - esperado) : null,
      sin_evidencia_temporal: futuro ? null : a.sinFecha,
      fiable: futuro ? null : !(corte < hoy && a.sinFecha > 0),
    };
  });
}

/**
 * Avance acumulado del semestre hasta la semana de corte: la semana elegida en el filtro o, sin filtro, la semana en curso
 * (semestre cerrado: la última; semestre futuro: sin corte). Los conteos por estado usan el ESTADO ACTUAL de los entregables programados
 * hasta la semana de corte y forman una partición sin duplicados: aprobados + en revisión + pendientes + vencidos = programados a la fecha.
 */
export function avanceAcumulado(items, { calendario, hoy = hoyBogota(), semana = null } = {}) {
  const sa = semanaActual(calendario, hoy);
  const total = items.length;
  const base = {
    total_semestre: total,
    total_semanas: calendario?.num_semanas ?? null,
    estado_periodo: !calendario ? "sin_calendario" : sa.estado === "finalizado" ? "cerrado" : sa.estado === "sin_iniciar" ? "futuro" : "en_curso",
    semana_actual: sa.estado === "en_curso" ? sa.numero : null,
  };
  if (!calendario) return { ...base, semana_corte: null, fecha_corte: null, sin_datos: true, motivo: "El semestre no tiene calendario configurado." };
  let w = semana != null ? Math.min(Math.max(1, semana), calendario.num_semanas) : null;
  if (w == null) w = sa.estado === "en_curso" ? sa.numero : sa.estado === "finalizado" ? calendario.num_semanas : null;
  if (w == null) {
    return { ...base, semana_corte: null, fecha_corte: null, sin_datos: true, motivo: "El semestre aún no ha comenzado: no hay avance que medir." };
  }
  const serie = evolucionAcumulada(items, { calendario, hoy });
  const punto = serie[w - 1];
  const anterior = w > 1 ? serie[w - 2] : null;
  const programados = items.filter((i) => Number(i.semana_numero) >= 1 && Number(i.semana_numero) <= w);
  const k = (i) => i.clasificacion;
  const aprobados = programados.filter((i) => k(i).aprobado).length;
  const enRevision = programados.filter((i) => k(i).estado === "enviado").length;
  const vencidos = programados.filter((i) => k(i).vencido).length;
  const pendientes = programados.filter((i) => k(i).requiere_accion_docente && !k(i).vencido).length;
  let tendencia = null;
  if (punto.brecha_pp != null && anterior?.brecha_pp != null) {
    const d = round1(punto.brecha_pp - anterior.brecha_pp);
    tendencia = { delta_pp: d, sentido: d > 0 ? "mejora" : d < 0 ? "retrasa" : "se_mantiene", comparada_con_semana: w - 1 };
  }
  return {
    ...base,
    semana_corte: w,
    fecha_corte: punto.corte,
    corte_futuro: punto.futuro,
    sin_datos: total === 0,
    motivo: total === 0 ? "No hay entregables programados para esta selección." : null,
    real_pct: punto.real_pct,
    reportado_pct: punto.reportado_pct,
    esperado_pct: punto.esperado_pct,
    brecha_pp: punto.brecha_pp,
    aprobados_acumulados: punto.aprobados_acumulados,
    reportados_acumulados: punto.reportados_acumulados,
    esperados_acumulados: punto.esperados_acumulados,
    programados_a_la_fecha: programados.length,
    de_programados: { aprobados, en_revision: enRevision, pendientes, vencidos },
    tendencia,
    historico: {
      fiable: serie.slice(0, w).every((p) => p.fiable !== false),
      aprobados_sin_fecha: items.filter((i) => i.clasificacion.aprobado && !(i.aprobado_en ?? i.revisado_en)).length,
      limitacion: LIMITACION_HISTORICA,
    },
  };
}

/** Estadísticas agregadas de la matriz (mismas reglas en docente, admin y consolidado). */
export function buildMatrixStats(items, { hoy = hoyBogota(), calendario = null } = {}) {
  const rows = items || [];
  const m = calcularMetricas(rows, hoy, contextoCorte(calendario, hoy));
  return {
    resumen: resumenParaApi(m),
    por_mes: metricasPorMes(rows, hoy, calendario),
    por_semana: metricasPorSemana(rows, hoy, calendario),
    semana_actual: semanaActual(calendario, hoy),
    // Fase 5: calendario canónico (meses y semanas reales del semestre) para que todas las pantallas usen la misma fuente.
    calendario: construirCalendario(calendario, { hoy }),
    hoy,
  };
}

// ───────────────────────── Evidencias ─────────────────────────

export const TIPOS_EVIDENCIA = ["drive", "formulario", "enlace", "ninguna"];
export const MIN_JUSTIFICACION = 10;

const HOSTS_DRIVE = ["drive.google.com", "docs.google.com", "drive.usercontent.google.com"];
const hostEs = (host, lista) => lista.some((h) => host === h || host.endsWith(`.${h}`));

/**
 * Qué evidencia exige una plantilla. Sin configuración explícita se infiere del
 * texto histórico, de forma permisiva: no se obliga a todos al mismo formato.
 */
export function resolverRequisitoEvidencia({ tipo_evidencia, requiere_evidencia, descripcion_evidencia } = {}) {
  if (requiere_evidencia === false || tipo_evidencia === "ninguna") return { requiere: false, tipo: "ninguna" };
  if (TIPOS_EVIDENCIA.includes(tipo_evidencia)) return { requiere: true, tipo: tipo_evidencia };
  if (/no implica realizar cargue/i.test(descripcion_evidencia || "")) return { requiere: false, tipo: "ninguna" };
  return { requiere: true, tipo: "enlace" };
}

/** url_evidencia se guarda como URL simple (histórico) o como JSON de varias URLs. */
export function parseEvidencias(raw) {
  if (raw == null) return [];
  if (Array.isArray(raw)) return raw.map((u) => String(u || "").trim()).filter(Boolean);
  const s = String(raw).trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map((u) => String(u || "").trim()).filter(Boolean);
    } catch {
      /* se trata como texto */
    }
  }
  return s.split(/\s+/).filter(Boolean);
}

export function validarUrlEvidencia(valor, tipo = "enlace") {
  let u;
  try {
    u = new URL(valor);
  } catch {
    return `"${valor}" no es un enlace válido`;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return `"${valor}" debe iniciar con http:// o https://`;
  const host = u.hostname.toLowerCase();
  if (tipo === "drive" && !hostEs(host, HOSTS_DRIVE)) {
    return `Este entregable requiere un enlace de Google Drive (${valor})`;
  }
  if (tipo === "formulario") {
    const esForm =
      hostEs(host, ["forms.gle", "forms.office.com", "zohopublic.com", "zoho.com", "forms.google.com"]) ||
      (host === "docs.google.com" && u.pathname.startsWith("/forms"));
    if (!esForm) return `Este entregable requiere el enlace de un formulario institucional (${valor})`;
  }
  return null;
}

/** ¿Puede enviarse? `exencion` = justificación escrita cuando la evidencia no aplica (la revisa el administrador). */
export function validarEnvio({ requisito, evidencias = [], exencion = null }) {
  if (!requisito.requiere) return { ok: true, exenta: false };
  const justificacion = String(exencion ?? "").trim();
  if (evidencias.length === 0) {
    if (justificacion.length >= MIN_JUSTIFICACION) return { ok: true, exenta: true, justificacion };
    return {
      ok: false,
      codigo: "EVIDENCIA_REQUERIDA",
      error:
        justificacion.length > 0
          ? `La justificación debe tener al menos ${MIN_JUSTIFICACION} caracteres`
          : "Este entregable requiere evidencia (enlace) o una justificación de excepción",
    };
  }
  for (const url of evidencias) {
    const err = validarUrlEvidencia(url, requisito.tipo);
    if (err) return { ok: false, codigo: "EVIDENCIA_INVALIDA", error: err };
  }
  return { ok: true, exenta: false };
}

// ───────────────────────── Transiciones ─────────────────────────

const bloqueado = {
  ok: false,
  codigo: "ESTADO_BLOQUEADO",
  error: "El entregable ya fue aprobado y no puede modificarse sin un procedimiento administrativo de reapertura",
};

/** Acciones del docente: 'guardar_borrador' | 'enviar' | 'retirar'. */
export function transicionDocente(estadoActual, accion) {
  if (estadoActual === "aprobado") return bloqueado;
  switch (accion) {
    case "guardar_borrador":
      if (estadoActual === "observado") return { ok: true, estado: "observado", evento: null };
      return { ok: true, estado: "borrador", evento: estadoActual === "enviado" ? "retiro" : null };
    case "enviar":
      if (estadoActual === "enviado") return { ok: true, estado: "enviado", evento: null, sinCambios: true };
      return { ok: true, estado: "enviado", evento: estadoActual === "observado" ? "reenvio" : "envio" };
    case "retirar":
      if (estadoActual === "enviado") return { ok: true, estado: "borrador", evento: "retiro" };
      if (estadoActual === "observado") {
        return { ok: false, codigo: "ESTADO_INVALIDO", error: "Un entregable observado se corrige y se reenvía; no puede retirarse" };
      }
      return { ok: true, estado: estadoActual, evento: null, sinCambios: true };
    default:
      return { ok: false, codigo: "ACCION_INVALIDA", error: `Acción no soportada: ${accion}` };
  }
}

/** Decisiones del administrador: 'aprobado' | 'observado'. */
export function transicionAdmin(estadoActual, estadoNuevo, { comentario = "" } = {}) {
  if (!["aprobado", "observado"].includes(estadoNuevo)) {
    return { ok: false, codigo: "ESTADO_INVALIDO", error: "estado_revision debe ser aprobado u observado" };
  }
  if (estadoNuevo === "observado" && !String(comentario).trim()) {
    return { ok: false, codigo: "COMENTARIO_REQUERIDO", error: "Debes ingresar un comentario para estado observado" };
  }
  if (estadoActual === "aprobado") {
    if (estadoNuevo === "aprobado") return { ok: true, estado: "aprobado", evento: null, sinCambios: true };
    return {
      ok: false,
      codigo: "ESTADO_BLOQUEADO",
      error: "El reporte ya fue aprobado y no puede cambiarse de estado; usa el procedimiento de reapertura",
    };
  }
  if (estadoActual === "no_iniciado" || estadoActual === "borrador") {
    return { ok: false, codigo: "NO_ENVIADO", error: "El docente aún no ha enviado este entregable para revisión" };
  }
  return { ok: true, estado: estadoNuevo, evento: estadoNuevo === "aprobado" ? "aprobacion" : "observacion" };
}

/** Reapertura controlada de un aprobado: requiere motivo y un administrador identificado. */
export function transicionReapertura(estadoActual, { motivo = "", destino = "enviado" } = {}) {
  if (estadoActual !== "aprobado") {
    return { ok: false, codigo: "ESTADO_INVALIDO", error: "Solo se pueden reabrir entregables aprobados" };
  }
  if (!["enviado", "observado"].includes(destino)) {
    return { ok: false, codigo: "ESTADO_INVALIDO", error: "destino debe ser enviado u observado" };
  }
  if (String(motivo).trim().length < MIN_JUSTIFICACION) {
    return { ok: false, codigo: "MOTIVO_REQUERIDO", error: `El motivo de reapertura debe tener al menos ${MIN_JUSTIFICACION} caracteres` };
  }
  return { ok: true, estado: destino, evento: "reapertura" };
}

// ─────────── Fase 4 · Revisión preliminar (DISEÑO, sin conectar: la persistencia requiere migración autorizada) ───────────
// Ver docs/FLUJO_PREAPROBACION.md. «preaprobado» NO es un valor nuevo de estado_revision: es la clasificación de un entregable
// 'enviado' cuya revisión preliminar corresponde al envío vigente (misma fila, misma fuente de verdad). Un reenvío incrementa
// num_envios y la invalida sin borrar el historial. Fase 4B: las usa decidirRevisionConFlujo (entregableWorkflowService) solo
// con el flujo de preaprobación ACTIVO; con el flujo apagado transicionRevision delega en transicionAdmin.

/** Clasificación de revisión: 'preaprobado' solo si la revisión preliminar es del envío vigente. */
export function clasificarRevision(estado, { preaprobadoEnvio = null, envioActual = null } = {}) {
  if (estado !== "enviado") return estado;
  const pre = preaprobadoEnvio == null ? null : Number(preaprobadoEnvio);
  const act = envioActual == null ? null : Number(envioActual);
  return pre != null && act != null && pre === act ? "preaprobado" : "enviado";
}

const fallo = (codigo, error, http = 409) => ({ ok: false, codigo, error, http });

/**
 * Transición de revisión con el flujo de preaprobación. `clasificacion` = resultado de clasificarRevision.
 * accion: 'preaprobar' | 'aprobar' | 'observar'. Con `flujo` deshabilitado se conserva exactamente transicionAdmin y la
 * preaprobación no existe. Con el flujo habilitado no hay excepciones por rol (tampoco para el administrador técnico).
 * `envioRevisado`: número de envío que el revisor tenía a la vista (control de concurrencia optimista).
 * `observarSinPreliminar`: extensión pendiente de ratificación (devolver con observaciones desde la revisión preliminar); por defecto no.
 */
export function transicionRevision(clasificacion, accion, { flujo = false, comentario = "", envioRevisado = null, envioActual = null, observarSinPreliminar = false } = {}) {
  if (!["preaprobar", "aprobar", "observar"].includes(accion)) return fallo("ACCION_INVALIDA", `Acción no soportada: ${accion}`, 400);
  if (!flujo) {
    if (accion === "preaprobar") return fallo("FLUJO_DESHABILITADO", "La revisión preliminar no está habilitada");
    const t = transicionAdmin(clasificacion === "preaprobado" ? "enviado" : clasificacion, accion === "aprobar" ? "aprobado" : "observado", { comentario });
    return t.ok ? { ...t, limpiarPreliminar: false } : { ...t, http: t.codigo === "COMENTARIO_REQUERIDO" || t.codigo === "ESTADO_INVALIDO" ? 400 : 409 };
  }
  if (accion === "observar" && !String(comentario).trim()) return fallo("COMENTARIO_REQUERIDO", "Debes ingresar un comentario para estado observado", 400);
  if (clasificacion === "no_iniciado" || clasificacion === "borrador") return fallo("NO_ENVIADO", "El docente aún no ha enviado este entregable para revisión");
  if (clasificacion === "aprobado") {
    if (accion === "aprobar") return { ok: true, estado: "aprobado", evento: null, sinCambios: true, limpiarPreliminar: false };
    return fallo("ESTADO_BLOQUEADO", "El reporte ya fue aprobado; usa el procedimiento de reapertura");
  }
  if (clasificacion === "observado") return fallo("ESTADO_INVALIDO", "El entregable está observado: el docente debe corregirlo y reenviarlo");
  if (envioRevisado == null || envioActual == null || Number(envioRevisado) !== Number(envioActual)) {
    return fallo("VERSION_DESACTUALIZADA", "La evidencia cambió desde que la abriste; vuelve a cargarla antes de decidir");
  }
  if (accion === "preaprobar") {
    if (clasificacion === "preaprobado") return { ok: true, estado: "preaprobado", evento: null, sinCambios: true, limpiarPreliminar: false };
    return { ok: true, estado: "preaprobado", evento: "preaprobacion", limpiarPreliminar: false };
  }
  if (accion === "aprobar") {
    if (clasificacion !== "preaprobado") return fallo("PREAPROBACION_REQUERIDA", "La aprobación definitiva exige una revisión preliminar del envío vigente");
    return { ok: true, estado: "aprobado", evento: "aprobacion", limpiarPreliminar: false };
  }
  // observar
  if (clasificacion === "enviado" && !observarSinPreliminar) {
    return fallo("PREAPROBACION_REQUERIDA", "Solo se devuelve con observaciones una evidencia preaprobada");
  }
  return { ok: true, estado: "observado", evento: "observacion", limpiarPreliminar: false };
}

/** Reapertura con el flujo habilitado: igual que transicionReapertura, pero la revisión preliminar anterior deja de valer. */
export function transicionReaperturaRevision(estadoActual, opciones = {}, { flujo = false } = {}) {
  const t = transicionReapertura(estadoActual, opciones);
  return t.ok ? { ...t, limpiarPreliminar: Boolean(flujo) } : t;
}

/** Etiqueta para el docente, derivada (sin estados persistentes de presentación). */
export function etiquetaRevisionDocente(clasificacion, { flujo = false } = {}) {
  const base = {
    no_iniciado: "Pendiente de envío", borrador: "Pendiente de envío", observado: "Observado", aprobado: "Aprobado",
  };
  if (base[clasificacion]) return base[clasificacion];
  if (!flujo) return "Enviado";
  return clasificacion === "preaprobado" ? "Preaprobado · en revisión definitiva" : "Enviado · en revisión preliminar";
}

// ───────────────────────── Iniciativas ─────────────────────────

/** Iniciativas asignadas a varios docentes de una vez: Map(docenteId -> iniciativas[]). */
export async function loadAssignedInitiativesMap(docenteIds, db = pool) {
  const ids = [...new Set((docenteIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const map = new Map(ids.map((id) => [id, []]));
  if (ids.length === 0) return map;
  const result = await db.query(
    `
    SELECT DISTINCT a.docente_id, p.id, p.titulo, p.tipo, p.fecha_inicio
    FROM (
      SELECT id AS proyecto_id, docente_responsable_id AS docente_id FROM proyectos
      UNION
      SELECT proyecto_id, docente_id FROM proyecto_docentes
    ) a
    INNER JOIN proyectos p ON p.id = a.proyecto_id
    WHERE a.docente_id = ANY($1::int[])
    ORDER BY a.docente_id, p.tipo, p.fecha_inicio, p.id
    `,
    [ids]
  );
  for (const row of result.rows || []) {
    map.get(Number(row.docente_id))?.push({
      id: Number(row.id),
      titulo: String(row.titulo || "").trim() || "Iniciativa sin nombre",
      tipo: row.tipo || "proyecto",
      fecha_inicio: toDateOnlyISO(row.fecha_inicio),
    });
  }
  return map;
}

export async function loadAssignedInitiatives(docenteId, db = pool) {
  return (await loadAssignedInitiativesMap([docenteId], db)).get(Number(docenteId)) ?? [];
}

const extractOrdinal = (text, expression) => {
  const match = text.match(expression);
  if (!match) return null;
  const ordinal = Number(match[1]);
  return Number.isInteger(ordinal) && ordinal > 0 ? ordinal : null;
};

/**
 * Iniciativa de una fila de matriz. Prioridad: 1) iniciativa donde ya está el reporte (id de BD),
 * 2) excepción individual del docente (id de BD), 3) inferencia por texto (solo compatibilidad).
 */
function inferInitiative(row, initiatives) {
  if (row.entregable_id != null && row.report_transversal === true) {
    // Reporte transversal: el vínculo con una iniciativa es solo de soporte, no se muestra como proyecto.
    return { id: null, titulo: "Gestión general del semestre", tipo: "general", fuente: "transversal" };
  }
  const reportId = row.report_project_id != null ? Number(row.report_project_id) : null;
  if (reportId) {
    return { id: reportId, titulo: row.report_project_title || "Iniciativa", tipo: row.report_project_type || "proyecto", fuente: "reporte" };
  }
  const overrideId = row.override_project_id != null ? Number(row.override_project_id) : null;
  if (overrideId) {
    return { id: overrideId, titulo: row.override_project_title || "Iniciativa", tipo: row.override_project_type || "proyecto", fuente: "excepcion" };
  }

  const text = `${row.entregable_effective || row.entregable || ""} ${row.categoria_raw || row.categoria || ""} ${row.fase_raw || row.fase || ""}`.toLowerCase();
  const candidatesByType = (tipo) => initiatives.filter((item) => item.tipo === tipo);
  let tipo = null;
  let ordinal = null;

  ordinal = extractOrdinal(text, /proyecto\s*(?:n[.º°o]?\s*)?(\d+)/i);
  if (ordinal || /\bproyecto(s)?\b/i.test(text)) tipo = "proyecto";
  if (!tipo) {
    ordinal = extractOrdinal(text, /actividad\s*(?:n[.º°o]?\s*)?(\d+)/i);
    if (ordinal || /\bactividad(es)?\b/i.test(text)) tipo = "actividad";
  }
  if (!tipo) {
    ordinal = extractOrdinal(text, /convenio\s*(?:n[.º°o]?\s*)?(\d+)/i);
    if (ordinal || /\bconvenio(s)?\b/i.test(text)) tipo = "convenio";
  }
  if (!tipo && /capacitaci[oó]n|socializaci[oó]n|tutorial|pol[ií]tica/i.test(text)) tipo = "capacitacion";

  if (tipo) {
    const candidates = candidatesByType(tipo);
    const selected = ordinal ? candidates[ordinal - 1] : candidates.length === 1 ? candidates[0] : null;
    if (selected) return { ...selected, fuente: "inferida" };
    if (candidates.length > 1) {
      const plural =
        tipo === "proyecto" ? "Todos los proyectos asignados"
        : tipo === "actividad" ? "Todas las actividades asignadas"
        : tipo === "convenio" ? "Todos los convenios asignados"
        : "Capacitación general";
      return { id: null, titulo: plural, tipo, fuente: "general" };
    }
  }
  return { id: null, titulo: "Gestión general del semestre", tipo: "general", fuente: "general" };
}

/**
 * Iniciativa donde se registra un entregable nuevo. Nunca adivina entre varias del mismo tipo:
 * responde 409 INICIATIVA_AMBIGUA con los candidatos (el cliente reintenta con `proyectoId`).
 */
export async function resolveInitiativeForTemplate(docenteId, templateRow, db = pool, { proyectoId = null } = {}) {
  const initiatives = await loadAssignedInitiatives(docenteId, db);
  if (proyectoId != null) {
    const elegida = initiatives.find((i) => i.id === Number(proyectoId));
    if (!elegida) {
      throw new ErrorNegocio(422, "INICIATIVA_INVALIDA", "La iniciativa indicada no te pertenece");
    }
    return { ...elegida, fuente: "explicita" };
  }
  const mapped = inferInitiative(templateRow, initiatives);
  if (mapped.id) return mapped;
  if (mapped.tipo && mapped.tipo !== "general") {
    const candidatos = initiatives.filter((i) => i.tipo === mapped.tipo);
    if (candidatos.length > 1) {
      throw new ErrorNegocio(
        409,
        "INICIATIVA_AMBIGUA",
        "Tienes varias iniciativas para este entregable; indica a cuál corresponde (proyecto_id)",
        { candidatos: candidatos.map((c) => ({ id: c.id, titulo: c.titulo, tipo: c.tipo })) }
      );
    }
  }
  // Entregable transversal (capacitación, presupuesto…): el reporte necesita una iniciativa por la FK histórica.
  return initiatives[0] ? { ...initiatives[0], fuente: "soporte_general" } : mapped;
}

// ───────────────────────── Carga de la matriz ─────────────────────────

const SQL_MATRIZ = `
  SELECT
    u.id AS docente_id, u.nombre AS docente_nombre, u.apellido AS docente_apellido,
    u.programa_id, pr.nombre AS programa, u.regional, ga.grupo_id AS grupo_id,
    gm.nombre AS grupo_nombre, COALESCE(u.tipo_docente, 'ANTIGUO') AS tipo_docente,
    gm.semestre AS semestre_codigo,
    sem.fecha_inicio AS semestre_fecha_inicio, sem.fecha_fin AS semestre_fecha_fin,
    sem.numero_semanas AS semestre_numero_semanas,
    tpl.id, tpl.numero, tpl.categoria AS categoria_raw, tpl.fase AS fase_raw, tpl.mes, tpl.semana_numero,
    tpl.entregable, tpl.descripcion_evidencia, tpl.tipo_evidencia, tpl.requiere_evidencia,
    COALESCE(dex.entregable_override, tpl.entregable) AS entregable_effective,
    COALESCE(dex.descripcion_evidencia_override, tpl.descripcion_evidencia) AS descripcion_evidencia_effective,
    COALESCE(dex.enlace_referencia_override, tpl.enlace_referencia) AS enlace_referencia_effective,
    COALESCE(pe.horas, tpl.horas) AS horas_effective,
    COALESCE(dex.fecha_inicio_override,
      CASE WHEN sem.fecha_inicio IS NOT NULL AND tpl.dias_inicio_desde_feb IS NOT NULL
           THEN (sem.fecha_inicio + tpl.dias_inicio_desde_feb * INTERVAL '1 day')::date END) AS fecha_inicio_calculada,
    COALESCE(dex.fecha_fin_override,
      CASE WHEN sem.fecha_inicio IS NOT NULL AND tpl.dias_fin_desde_feb IS NOT NULL
           THEN (sem.fecha_inicio + tpl.dias_fin_desde_feb * INTERVAL '1 day')::date END) AS fecha_fin_calculada,
    dex.id AS exception_id, dex.motivo AS exception_reason,
    dex.proyecto_id AS override_project_id, p_override.titulo AS override_project_title, p_override.tipo AS override_project_type,
    pe.proyecto_id AS report_project_id, pe.proyecto_titulo AS report_project_title, pe.proyecto_tipo AS report_project_type,
    pe.id AS entregable_id, COALESCE(pe.completado, false) AS completado,
    pe.fecha_real_entrega, pe.fecha_cargue_evidencia, pe.fecha_primer_envio, pe.num_envios,
    pe.aprobado_en, pe.revisado_en, pe.url_evidencia, pe.estado_revision, pe.comentario_revision,
    pe.evidencia_exenta, pe.justificacion_exencion, pe.porcentaje_avance, pe.actividad_reportada, pe.descripcion_reporte,
    pe.transversal AS report_transversal
  FROM usuarios u
  LEFT JOIN programas pr ON pr.id = u.programa_id
  -- Fase 5: grupo del docente EN EL SEMESTRE CONSULTADO. Sin semestre ($2 NULL), el grupo vigente (comportamiento anterior). Con semestre,
  -- el vigente si es de ese semestre; si no, la asignación registrada en el historial (docente_grupo_matriz, fase28) para ese semestre.
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN $2::text IS NULL THEN u.grupo_matriz_id
      WHEN EXISTS (SELECT 1 FROM grupos_matriz gc WHERE gc.id = u.grupo_matriz_id AND gc.semestre = $2) THEN u.grupo_matriz_id
      ELSE /*HISTORIAL_GRUPOS*/NULL::int
    END AS grupo_id
  ) ga ON true
  LEFT JOIN grupos_matriz gm ON gm.id = ga.grupo_id
  LEFT JOIN semestres sem ON sem.codigo = gm.semestre
  LEFT JOIN plantilla_entregables tpl ON tpl.grupo_id = ga.grupo_id
  LEFT JOIN docente_entregable_excepciones dex ON dex.docente_id = u.id AND dex.plantilla_id = tpl.id
  LEFT JOIN proyectos p_override ON p_override.id = dex.proyecto_id
  LEFT JOIN LATERAL (
    SELECT e.id, e.completado, e.fecha_real_entrega, e.fecha_cargue_evidencia, e.fecha_primer_envio, e.num_envios,
           e.aprobado_en, e.revisado_en, e.url_evidencia, e.estado_revision, e.comentario_revision,
           e.evidencia_exenta, e.justificacion_exencion, e.porcentaje_avance, e.actividad_reportada,
           e.descripcion_reporte, e.horas, e.transversal,
           p.id AS proyecto_id, p.titulo AS proyecto_titulo, p.tipo AS proyecto_tipo
    FROM proyecto_entregables e
    INNER JOIN proyecto_semanas s ON s.id = e.proyecto_semana_id
    INNER JOIN proyectos p ON p.id = s.proyecto_id
    WHERE e.plantilla_id = tpl.id
      AND e.docente_id = u.id
      AND (
        p.docente_responsable_id = u.id
        OR p.id IN (SELECT proyecto_id FROM proyecto_docentes WHERE docente_id = u.id)
      )
    ORDER BY e.id DESC
    LIMIT 1
  ) pe ON true
  WHERE u.rol = 'docente'
    AND ($1::int IS NULL OR u.id = $1)
    AND ($2::text IS NULL OR gm.semestre = $2)
    AND ($3::int IS NULL OR ga.grupo_id = $3)
    AND ($4::int[] IS NULL OR u.id = ANY($4::int[]))
`;

/** Fase 4B · Misma consulta + metadatos de revisión preliminar (solo con el flujo activo, que exige fase31). */
function conRevisionPreliminar(sql) {
  const a = "pe.transversal AS report_transversal";
  const b = "e.descripcion_reporte, e.horas, e.transversal,";
  if (sql.split(a).length !== 2 || sql.split(b).length !== 2) throw new Error("SQL_MATRIZ cambió: revisar SQL_MATRIZ_REVISION");
  return sql.replace(a, `${a}, pe.preaprobado_envio, pe.preaprobado_en`).replace(b, `${b} e.preaprobado_envio, e.preaprobado_en,`);
}
/** Fase 5 · Variante con el historial de grupos (fase28). Sin la tabla, una consulta histórica solo ve el grupo vigente (como antes). */
function conHistorialGrupos(sql) {
  const marca = "/*HISTORIAL_GRUPOS*/NULL::int";
  if (sql.split(marca).length !== 2) throw new Error("SQL_MATRIZ cambió: revisar conHistorialGrupos");
  return sql.replace(
    marca,
    `(SELECT d.grupo_id FROM docente_grupo_matriz d JOIN grupos_matriz gh ON gh.id = d.grupo_id
              WHERE d.docente_id = u.id AND gh.semestre = $2
              ORDER BY d.vigente DESC, d.hasta DESC NULLS LAST, d.id DESC LIMIT 1)`
  );
}
const SQL_MATRIZ_REVISION = conRevisionPreliminar(SQL_MATRIZ);
const SQL_MATRIZ_HIST = conHistorialGrupos(SQL_MATRIZ);
const SQL_MATRIZ_REVISION_HIST = conHistorialGrupos(SQL_MATRIZ_REVISION);

let historialGruposOk = false;
let historialGruposRevisado = 0;
/** ¿Existe docente_grupo_matriz (fase28)? El resultado positivo queda en caché; el negativo se revisa cada 30 s. */
export async function historialGruposDisponible(db) {
  if (historialGruposOk || Date.now() - historialGruposRevisado < 30_000) return historialGruposOk;
  const r = await db.query(`SELECT to_regclass('docente_grupo_matriz') IS NOT NULL AS ok`);
  historialGruposOk = r.rows[0]?.ok === true;
  historialGruposRevisado = Date.now();
  return historialGruposOk;
}

/** Ítems de matriz ya clasificados. */
export function mapMatrixRows(rows, initiatives, mapCategorySlug = categoriaSlug, { hoy = hoyBogota() } = {}) {
  // Fase 4B: la fila trae preaprobado_envio/preaprobado_en solo si se cargó con el flujo activo (SQL_MATRIZ_REVISION).
  const items = (rows || []).map((row) => {
    const initiative = inferInitiative(row, initiatives);
    const item = {
      id: Number(row.id),
      plantilla_id: Number(row.id),
      numero: row.numero != null ? Number(row.numero) : 0,
      categoria: mapCategorySlug(row.categoria_raw, row.fase_raw),
      fase: row.fase_raw ? String(row.fase_raw).trim() : "",
      mes: etiquetaMes(row.mes),
      semana_numero: row.semana_numero != null ? Number(row.semana_numero) : 0,
      semestre_fecha_inicio: toDateOnlyISO(row.semestre_fecha_inicio),
      entregable: row.entregable_effective || row.entregable || "",
      descripcion_evidencia: row.descripcion_evidencia_effective ?? row.descripcion_evidencia ?? "",
      tipo_evidencia_config: row.tipo_evidencia ?? null,
      requiere_evidencia_config: row.requiere_evidencia ?? null,
      enlace_referencia: row.enlace_referencia_effective || null,
      horas: row.horas_effective != null ? Number(row.horas_effective) : 0,
      fecha_inicio_calculada: toDateOnlyISO(row.fecha_inicio_calculada),
      fecha_fin_calculada: toDateOnlyISO(row.fecha_fin_calculada),
      entregable_id: row.entregable_id != null ? Number(row.entregable_id) : null,
      fecha_real_entrega: toDateOnlyISO(row.fecha_real_entrega),
      fecha_cargue_evidencia: toTimestampISO(row.fecha_cargue_evidencia),
      fecha_primer_envio: toTimestampISO(row.fecha_primer_envio),
      num_envios: row.num_envios != null ? Number(row.num_envios) : 0,
      aprobado_en: toTimestampISO(row.aprobado_en),
      revisado_en: toTimestampISO(row.revisado_en),
      url_evidencia_raw: row.url_evidencia || null,
      estado_revision: row.estado_revision || null,
      comentario_revision: row.comentario_revision || null,
      evidencia_exenta: row.evidencia_exenta === true,
      justificacion_exencion: row.justificacion_exencion || null,
      porcentaje_avance: row.porcentaje_avance != null ? Number(row.porcentaje_avance) : null,
      actividad_reportada: row.actividad_reportada || null,
      iniciativa_id: initiative.id,
      iniciativa_titulo: initiative.titulo,
      iniciativa_tipo: initiative.tipo,
      iniciativa_fuente: initiative.fuente,
      tiene_excepcion: row.exception_id != null,
      excepcion_id: row.exception_id != null ? Number(row.exception_id) : null,
      motivo_excepcion: row.exception_reason || null,
      proyecto_override_id: row.override_project_id != null ? Number(row.override_project_id) : null,
    };
    const conRevision = Object.prototype.hasOwnProperty.call(row, "preaprobado_envio");
    item.fecha_fin = item.fecha_fin_calculada;
    item.clasificacion = clasificarItem(
      {
        entregable_id: item.entregable_id,
        completado: row.completado === true,
        estado_revision: item.estado_revision,
        url_evidencia: item.url_evidencia_raw,
        actividad_reportada: item.actividad_reportada,
        descripcion_reporte: row.descripcion_reporte || null,
        evidencia_exenta: item.evidencia_exenta,
        fecha_fin: item.fecha_fin,
        fecha_primer_envio: item.fecha_primer_envio,
        ...(conRevision ? { preaprobado_envio: row.preaprobado_envio, num_envios: item.num_envios } : {}),
      },
      hoy
    );
    // Estado operativo para la interfaz (derivado; nunca persistido). Sin la identidad de quien preaprobó.
    if (conRevision) {
      item.preaprobado = item.clasificacion.preaprobado === true;
      item.preaprobado_en = item.preaprobado ? toTimestampISO(row.preaprobado_en) : null;
    }
    return item;
  });
  // Orden de la matriz: fecha de inicio, fecha límite, número.
  const k = (v) => v || "9999-12-31";
  items.sort(
    (a, b) =>
      k(a.fecha_inicio_calculada).localeCompare(k(b.fecha_inicio_calculada)) ||
      k(a.fecha_fin_calculada).localeCompare(k(b.fecha_fin_calculada)) ||
      a.numero - b.numero
  );
  return items;
}

/** Representación pública (JSON de la API): claves históricas de `main` + estado/vencido/evidencia. */
export function itemParaApi(item) {
  const k = item.clasificacion;
  const requisito = resolverRequisitoEvidencia({
    tipo_evidencia: item.tipo_evidencia_config,
    requiere_evidencia: item.requiere_evidencia_config,
    descripcion_evidencia: item.descripcion_evidencia,
  });
  const evidencias = parseEvidencias(item.url_evidencia_raw);
  const {
    clasificacion, tipo_evidencia_config, requiere_evidencia_config, url_evidencia_raw, fecha_fin, ...publico
  } = item;
  return {
    ...publico,
    // `completado` histórico = el docente ya lo envió (en revisión o aprobado).
    completado: k.reportado,
    estado: k.estado,
    aprobado: k.aprobado,
    vencido: k.vencido,
    exigible: k.exigible,
    entrega_tardia: k.entrega_tardia,
    requiere_accion_docente: k.requiere_accion_docente,
    requiere_evidencia: requisito.requiere,
    tipo_evidencia: requisito.tipo,
    // url_evidencia = primer enlace (compatibilidad); evidencias = todos.
    url_evidencia: evidencias[0] || null,
    evidencias,
    fecha_primer_envio: item.fecha_primer_envio ? fechaBogota(item.fecha_primer_envio) : null,
    // Fase 4B: fecha (Bogotá) de la preaprobación vigente; solo existe con el flujo activo.
    ...(item.preaprobado !== undefined ? { preaprobado_en: item.preaprobado_en ? fechaBogota(item.preaprobado_en) : null } : {}),
  };
}

/**
 * Matriz de uno o varios docentes: [{ docente, calendario, items }].
 * Un docente sin grupo devuelve items vacíos; sin semestre configurado, calendario null
 * (las fechas quedan sin definir y la API lo advierte; nunca se asume una fecha).
 *
 * `docenteIds` (opcional, aditivo): limita la carga a un LOTE de docentes en una sola consulta (paginación por lotes de la API institucional,
 * sin N+1). Sin él, el comportamiento es idéntico al anterior. Un arreglo vacío no carga nada.
 */
export async function loadMatrixForDocentes(db, { docenteId = null, semestre = null, grupoId = null, docenteIds = null, hoy = hoyBogota(), preaprobacion = undefined } = {}) {
  // Fase 4B: con el flujo de preaprobación ACTIVO se leen además las columnas de fase31; apagado (o `preaprobacion: false`, que usa el
  // adaptador de la API institucional) la consulta es exactamente la anterior.
  const conRevision = preaprobacion ?? (await flujosActivos(db)).preaprobacion;
  let ids = null;
  if (docenteIds != null) {
    ids = [...new Set([...docenteIds].map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (ids.length === 0) return [];
  }
  // Fase 5: solo una consulta POR SEMESTRE usa el historial de grupos; sin semestre la consulta es la de siempre.
  const hist = semestre != null && (await historialGruposDisponible(db));
  const sql = conRevision ? (hist ? SQL_MATRIZ_REVISION_HIST : SQL_MATRIZ_REVISION) : hist ? SQL_MATRIZ_HIST : SQL_MATRIZ;
  const { rows } = await db.query(sql, [docenteId, semestre, grupoId, ids]);
  const porDocente = new Map();
  for (const r of rows) {
    let entry = porDocente.get(r.docente_id);
    if (!entry) {
      entry = {
        docente: {
          id: Number(r.docente_id),
          nombre: [r.docente_nombre, r.docente_apellido].filter(Boolean).join(" ").trim(),
          programa_id: r.programa_id != null ? Number(r.programa_id) : null,
          programa: r.programa || null,
          regional: r.regional || null,
          grupo_id: r.grupo_id != null ? Number(r.grupo_id) : null,
          grupo_nombre: r.grupo_nombre || null,
          tipo_docente: r.tipo_docente === "NUEVO" ? "NUEVO" : "ANTIGUO",
          semestre: r.semestre_codigo || null,
        },
        calendario: normalizarCalendario(
          r.semestre_fecha_inicio
            ? { codigo: r.semestre_codigo, fecha_inicio: r.semestre_fecha_inicio, fecha_fin: r.semestre_fecha_fin, numero_semanas: r.semestre_numero_semanas }
            : null
        ),
        rows: [],
      };
      porDocente.set(r.docente_id, entry);
    }
    if (r.id != null) entry.rows.push(r);
  }
  const initiatives = await loadAssignedInitiativesMap([...porDocente.keys()], db);
  return [...porDocente.values()].map(({ rows: docRows, ...rest }) => ({
    ...rest,
    items: anotarCalendario(mapMatrixRows(docRows, initiatives.get(Number(rest.docente.id)) ?? [], categoriaSlug, { hoy }), rest.calendario),
  }));
}

/**
 * Fase 2 · Métricas canónicas de un LOTE de docentes (p. ej. una página de /admin/docentes): una sola carga de matriz para todo el lote
 * (sin N+1). Devuelve Map id → { metricas, calendario }. Docentes sin grupo: métricas de 0 entregables (aplicabilidad sin_entregables).
 */
export async function metricasDeDocentes(db, docenteIds, { hoy = hoyBogota(), semestre = null } = {}) {
  // Fase 5: con `semestre`, la matriz de ESE semestre (perfiles con alcance: el activo); sin él, el grupo vigente (como antes).
  const entradas = await loadMatrixForDocentes(db, { docenteIds, hoy, semestre });
  return new Map(entradas.map((e) => [e.docente.id, { metricas: calcularMetricas(e.items, hoy, contextoCorte(e.calendario, hoy)), calendario: e.calendario }]));
}

/** Compatibilidad: ítems de un solo docente. */
export async function loadMatrixItems(docenteId, db = pool, hoy = hoyBogota()) {
  const [entry] = await loadMatrixForDocentes(db, { docenteId, hoy });
  return entry?.items ?? [];
}
