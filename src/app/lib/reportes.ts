// Fase 7 · Tipos y utilidades de la pantalla de reportes institucionales (GET /admin/informes, /admin/informes/semanal, /exportar).
// La interfaz NO calcula indicadores: solo presenta lo que devuelve el backend y arma la URL con los filtros (que el servidor vuelve a validar
// y a recortar al alcance del usuario). Sin dependencias del navegador: se prueba con node --test.
import type { Evolucion } from "./desempeno";

export type SemaforoCanonico = "verde" | "amarillo" | "rojo" | "no_aplica" | "sin_entregables";
export interface IndicadoresCanon {
  programados: number; exigibles: number; aprobados: number; exigibles_aprobados: number; reportados: number; en_revision: number;
  observados: number; pendientes: number; vencidos: number;
  avance_real_pct: number | null; avance_esperado_pct: number | null; cumplimiento_pct: number | null; brecha_pp: number | null;
  semaforo: SemaforoCanonico; aplicabilidad: "aplica" | "no_aplica" | "sin_entregables";
  fecha_corte: string | null; semana_academica: number | null; semestre: string | null;
}
export interface Revision { pendientes_revision_preliminar: number; pendientes_revision_definitiva: number }
export interface Ref { id: number; nombre: string }
export interface Nivel {
  id: number | null; nombre: string; docentes_con_grupo: number; indicadores: IndicadoresCanon; horas: { programadas: number; reportadas: number; aprobadas: number };
  distribucion_semaforo: { semaforo: string; docentes: number }[]; revision: Revision | null; programas?: string[]; escuela?: Ref | null;
}
export interface MetaResumen { clave: string; unidad: string; meta: number; asignada: boolean; disponible: boolean; valor: number | null; pendiente: number | null; porcentaje: number | null }
export interface FilaDocente {
  id: number; nombre: string; estado_usuario: string; escuela: Ref | null; programa: Ref | null; grupo: Ref | null;
  indicadores: IndicadoresCanon; horas: { programadas: number; reportadas: number; aprobadas: number }; metas: MetaResumen[] | null; revision: Revision | null;
}
export interface MetaConsolidada {
  clave: string; nombre: string; unidad: string; verificacion: "registrado" | "aprobado" | null; docentes_con_meta: number; meta_total: number;
  disponible: boolean; valor_total: number | null; pendiente_total: number | null; porcentaje: number | null; docentes_meta_cubierta: number | null; motivo: string | null;
}
export interface Contexto {
  semestre: string | null; semestre_activo: string | null; historico: boolean; fecha_corte: string; semana_academica: number | null; estado_semestre: string;
  flujo_preaprobacion: boolean; clasificacion: { tipo: "vigente"; historica_disponible: false; aviso: string };
}
export interface Opciones { escuelas: Ref[]; programas: (Ref & { escuela_id: number | null })[]; grupos: Ref[]; sin_escuela: boolean }
export interface Alerta { id: string; tono: "alerta" | "aviso" | "info"; responsable: "docente" | "revision"; texto: string }
export interface Reporte {
  version: 1; nivel: "institucional" | "escuela" | "programa" | "docente"; contexto: Contexto; alcance_usuario: "global" | "asignados";
  filtros: { descripcion: string[] }; seleccion: { escuela: string | null; programa: string | null; grupo: string | null };
  resumen: Nivel & { docentes_activos: number; docentes_sin_grupo: number; escuelas_incluidas: number; programas_incluidos: number };
  escuelas: Nivel[]; programas: Nivel[]; opciones: Opciones; docentes: FilaDocente[]; docentes_sin_grupo: { id: number; nombre: string; escuela: Ref | null; programa: Ref | null }[];
  evolucion: Evolucion; metas: MetaConsolidada[]; alertas: Alerta[];
  calendario: { meses: { clave: string; nombre: string; anio: number }[]; num_semanas: number | null };
  limitaciones: Record<string, string>; avisos: string[];
}
export interface Acumulado { fiable: boolean; motivo_no_fiable: string | null; avance_real_pct: number | null; avance_esperado_pct: number | null; brecha_pp: number | null; exigibles: number; exigibles_aprobados: number | null; cumplimiento_pct: number | null }
export interface SemanaDatos {
  semana: number; desde: string; hasta: string; corte: string; parcial: boolean; futuro: boolean; en_curso: boolean;
  acumulado: Acumulado | null;
  variacion: { disponible: boolean; motivo?: string; real_pp?: number | null; brecha_pp?: number | null };
  movimiento: { fiable: boolean; motivo_no_fiable: string | null; aprobados: number | null; reportados_primer_envio: number; programados_semana: number } | null;
  estado_actual: { observados: number; pendientes_revision: number; pendientes_accion_docente: number; vencidos: number };
}
export interface Semanal {
  version: 1; contexto: Contexto; alcance_usuario: "global" | "asignados"; filtros: { descripcion: string[] }; semana: number; opciones: Opciones;
  semanas_disponibles: { numero: number; desde: string; hasta: string; parcial: boolean; mes: string }[];
  consolidado: SemanaDatos & { docentes: number };
  docentes: (SemanaDatos & { id: number; nombre: string; escuela: Ref | null; programa: Ref | null; grupo: Ref | null })[];
  definiciones: Record<string, string>;
}

/** Estado de la pantalla en la URL (los filtros sobreviven a abrir un docente y volver). */
export interface FiltrosUrl {
  vista: "consolidado" | "semanal"; semestre: string; escuela: string; programa: string; grupo: string; q: string;
  orden: "cumplimiento" | "brecha" | "pendientes" | "nombre"; dir: "asc" | "desc"; semana: string; docente: string;
}
const ORDENES = ["cumplimiento", "brecha", "pendientes", "nombre"] as const;
export function leerFiltrosUrl(sp: URLSearchParams): FiltrosUrl {
  const orden = sp.get("orden");
  return {
    vista: sp.get("vista") === "semanal" ? "semanal" : "consolidado",
    semestre: sp.get("semestre") ?? "",
    escuela: sp.get("escuela") ?? "",
    programa: sp.get("programa") ?? "",
    grupo: sp.get("grupo") ?? "",
    q: sp.get("q") ?? "",
    orden: (ORDENES as readonly string[]).includes(orden ?? "") ? (orden as FiltrosUrl["orden"]) : "cumplimiento",
    dir: sp.get("dir") === "desc" ? "desc" : "asc",
    semana: sp.get("semana") ?? "",
    docente: sp.get("docente") ?? "",
  };
}
export function escribirFiltrosUrl(f: Partial<FiltrosUrl>): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (v == null || v === "") continue;
    if ((k === "vista" && v === "consolidado") || (k === "orden" && v === "cumplimiento") || (k === "dir" && v === "asc")) continue;
    sp.set(k, String(v));
  }
  return sp;
}

/** Parámetros de la API a partir del estado de la pantalla (el servidor los valida y los recorta al alcance). */
export function parametrosApi(f: FiltrosUrl, extra: Record<string, string> = {}): string {
  const sp = new URLSearchParams();
  if (f.semestre) sp.set("semestre", f.semestre);
  if (f.escuela) sp.set("escuela_id", f.escuela);
  if (f.programa) sp.set("programa_id", f.programa);
  if (f.grupo) sp.set("grupo_id", f.grupo);
  if (f.q.trim()) sp.set("q", f.q.trim());
  sp.set("orden", f.orden);
  sp.set("dir", f.dir);
  if (f.vista === "semanal" && f.semana) sp.set("semana", f.semana);
  for (const [k, v] of Object.entries(extra)) if (v) sp.set(k, v);
  return sp.toString();
}

/** Nivel de exportación coherente con lo que se ve: docente abierto, semanal, programa, escuela o institucional. */
export function nivelExportacion(f: FiltrosUrl): { nivel: "institucional" | "escuela" | "programa" | "semanal" | "docente"; extra: Record<string, string> } {
  if (f.docente) return { nivel: "docente", extra: { docente_id: f.docente } };
  if (f.vista === "semanal") return { nivel: "semanal", extra: {} };
  if (f.programa) return { nivel: "programa", extra: {} };
  if (f.escuela) return { nivel: "escuela", extra: {} };
  return { nivel: "institucional", extra: {} };
}

const nf = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });
export const pct = (v: number | null | undefined, vacio = "—") => (v == null || !Number.isFinite(v) ? vacio : `${nf.format(v)}%`);
export const pp = (v: number | null | undefined, vacio = "—") => (v == null || !Number.isFinite(v) ? vacio : `${v > 0 ? "+" : v < 0 ? "−" : ""}${nf.format(Math.abs(v))} pp`);
export const num = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : nf.format(v));

export function textoCumplimiento(ind: Pick<IndicadoresCanon, "aplicabilidad" | "cumplimiento_pct">): string {
  if (ind.aplicabilidad === "sin_entregables") return "Sin entregables";
  if (ind.aplicabilidad !== "aplica") return "No aplica";
  return pct(ind.cumplimiento_pct);
}
export function semaforoDe(ind: Pick<IndicadoresCanon, "aplicabilidad" | "semaforo">): { texto: string; tono: "ok" | "aviso" | "alerta" | "neutro" } {
  if (ind.aplicabilidad === "sin_entregables") return { texto: "Sin entregables", tono: "neutro" };
  if (ind.aplicabilidad !== "aplica") return { texto: "No aplica", tono: "neutro" };
  if (ind.semaforo === "verde") return { texto: "En regla", tono: "ok" };
  if (ind.semaforo === "amarillo") return { texto: "En riesgo", tono: "aviso" };
  if (ind.semaforo === "rojo") return { texto: "Crítico", tono: "alerta" };
  return { texto: "No aplica", tono: "neutro" };
}
const SING: Record<string, string> = { proyectos: "proyecto", actividades: "actividad", convenios: "convenio" };
export const cantidad = (n: number | null | undefined, u: string) => (n == null ? "—" : `${nf.format(n)} ${u === "horas" ? "h" : n === 1 ? SING[u] ?? u : u}`);
export const textoVerificacion = (v: MetaConsolidada["verificacion"]) => (v === "registrado" ? "Registrado (no validado)" : v === "aprobado" ? "Aprobado" : "Sin fuente verificable");
/** Celda del acumulado semanal: valor, «No reconstruible» o «No aplica». */
export function celdaAcumulado(a: Acumulado | null, k: "avance_real_pct" | "avance_esperado_pct" | "cumplimiento_pct" | "brecha_pp"): string {
  if (!a) return "—";
  const v = a[k];
  if (v != null) return k === "brecha_pp" ? pp(v) : pct(v);
  if (!a.fiable && k !== "avance_esperado_pct") return "No reconstruible";
  return k === "cumplimiento_pct" ? "No aplica" : "—";
}
