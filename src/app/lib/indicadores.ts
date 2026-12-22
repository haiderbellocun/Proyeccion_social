// Fase 2 · Contrato canónico de indicadores (v1) que calcula el backend (backend/src/services/indicadores.js).
// La interfaz NO recalcula porcentajes ni fechas de corte: solo los formatea y elige la etiqueta. Un null nunca se muestra como 0 % o 100 %.

export type Aplicabilidad = "aplica" | "no_aplica" | "sin_entregables";
export type SemaforoCanonico = "verde" | "amarillo" | "rojo" | "no_aplica" | "sin_entregables";

export interface IndicadoresCanonicos {
  version: number;
  semestre: string | null;
  fecha_corte: string | null;
  zona_horaria: string;
  semana_academica: number | null;
  programados: number;
  exigibles: number;
  aprobados: number;
  exigibles_aprobados: number;
  reportados: number;
  en_revision: number;
  observados: number;
  pendientes: number;
  vencidos: number;
  /** Reservado para la preaprobación (REQ-06); hoy siempre null. */
  preaprobados: number | null;
  /** aprobados ÷ programados. */
  avance_real_pct: number | null;
  /** exigibles a la fecha de corte ÷ programados. */
  avance_esperado_pct: number | null;
  /** exigibles aprobados ÷ exigibles. null = no aplica. */
  cumplimiento_pct: number | null;
  /** avance real − avance esperado, en puntos porcentuales. */
  brecha_pp: number | null;
  /** (en revisión + aprobados) ÷ programados: métrica operativa. */
  avance_reportado_pct: number | null;
  semaforo: SemaforoCanonico;
  aplicabilidad: Aplicabilidad;
}

/** Etiquetas únicas de cada indicador (misma terminología en todas las pantallas). */
export const ETIQUETAS_INDICADOR = Object.freeze({
  avance_real: "Avance real",
  avance_esperado: "Avance esperado",
  cumplimiento: "Cumplimiento acumulado",
  avance_reportado: "Avance reportado",
  brecha: "Brecha",
  no_aplica: "No aplica",
});

const nf = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });

/** «45,5%» (mismo estilo que charts-b2.pct), o «—» si el valor no es calculable (null): nunca convierte null en 0 % ni en 100 %. */
export function formatoPct(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "—" : `${nf.format(v)}%`;
}

/** Puntos porcentuales con signo: «+3,2 pp», «−12 pp», «0 pp» o «—». */
export function formatoPp(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const signo = v > 0 ? "+" : v < 0 ? "−" : "";
  return `${signo}${nf.format(Math.abs(v))} pp`;
}

/** Cumplimiento acumulado: «No aplica» cuando no hay entregables exigibles a la fecha de corte (no es 0 % ni 100 %). */
export function formatoCumplimiento(ind: Pick<IndicadoresCanonicos, "cumplimiento_pct" | "aplicabilidad"> | null | undefined): string {
  if (!ind) return "—";
  if (ind.aplicabilidad !== "aplica") return ETIQUETAS_INDICADOR.no_aplica;
  return formatoPct(ind.cumplimiento_pct);
}

/** Explicación corta de la aplicabilidad para tooltips y notas. */
export function textoAplicabilidad(a: Aplicabilidad | null | undefined): string {
  if (a === "sin_entregables") return "Sin entregables programados";
  if (a === "no_aplica") return "No aplica: aún no hay entregables exigibles a la fecha de corte";
  return "";
}

/** ¿Hay población que medir? (para no dibujar barras de 0 % donde no hay datos). */
export const tieneEntregables = (ind: Pick<IndicadoresCanonicos, "aplicabilidad"> | null | undefined): boolean =>
  ind != null && ind.aplicabilidad !== "sin_entregables";
