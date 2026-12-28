// Fase 6 · Contrato de GET /docente/:id/desempeno (y /admin/docentes/:id/desempeno). La interfaz NO calcula indicadores: solo elige
// etiquetas, tonos y formatos de los valores que entrega el backend (backend/src/services/desempenoDocente.js). Un null nunca es 0 % ni 100 %.
import type { IndicadoresCanonicos, SemaforoCanonico } from "./indicadores";

export type Tono = "alerta" | "aviso" | "ok" | "info";
export type Responsable = "docente" | "revision" | "sistema";

export interface PuntoSerie {
  semana?: number;
  clave?: string;
  nombre?: string;
  anio?: number;
  corte: string;
  hasta?: string;
  futuro: boolean;
  parcial?: boolean;
  estado?: "transcurrido" | "actual" | "futuro" | null;
  real_pct: number | null;
  esperado_pct: number | null;
  reportado_pct?: number | null;
  brecha_pp: number | null;
  aprobados_acumulados?: number | null;
  esperados_acumulados?: number;
  fiable: boolean | null;
  motivo_no_fiable?: "reapertura" | "aprobados_sin_fecha" | null;
}

export interface Evolucion {
  semanal: PuntoSerie[];
  mensual: PuntoSerie[];
  calidad: "completa" | "parcial" | "no_disponible";
  motivo: string | null;
}

export interface ItemAccion {
  plantilla_id: number;
  entregable_id: number | null;
  entregable: string;
  categoria: string | null;
  iniciativa: string | null;
  estado: string | null;
  vencido: boolean;
  exigible: boolean;
  preaprobado: boolean;
  fecha_fin: string | null;
  semana: number | null;
  comentario_revision: string | null;
  accion?: string | null;
  enlace?: string | null;
}
export interface ListaAcciones { total: number; items: ItemAccion[] }

export interface Meta {
  clave: string;
  nombre: string;
  unidad: string;
  meta: number;
  asignada: boolean;
  estado: "no_asignada" | "avance_no_disponible" | "meta_alcanzada" | "en_progreso";
  avance: {
    disponible: boolean;
    valor: number | null;
    verificacion?: "registrado" | "aprobado";
    fuente?: string;
    motivo?: string;
    esperado?: { disponible: boolean; valor: number | null; fuente?: string; motivo?: string };
    reportado?: number;
    programado_en_matriz?: number;
    complemento?: Record<string, number>;
  };
  valor_alcanzado: number | null;
  pendiente: number | null;
  porcentaje_avance: number | null;
  brecha_frente_esperado: number | null;
  semaforo: { disponible: boolean; valor: null; motivo: string };
  actualizado_en: string | null;
  linea_entregables: {
    descripcion: string;
    indicadores: IndicadoresCanonicos;
    evidencias: { presentadas: number; aprobadas: number; pendientes_revision: number; observadas: number };
    evolucion: Evolucion | null;
  };
  detalle: {
    iniciativas: { id: number; titulo: string; tipo: string; estado: string; rol: string; vinculo: string }[];
    entregables: ItemAccion[] | null;
    observaciones: ItemAccion[];
    proximos_vencimientos: ItemAccion[];
    acciones_pendientes: { por_enviar: number; observados: number; vencidos: number };
  };
}

export interface Desempeno {
  /** Fase 7 (solo /admin): identificación del docente; escuela y programa VIGENTES (no se versionan). */
  docente?: { id: number; nombre: string; estado: string; programa: { id: number; nombre: string } | null; escuela: { id: number; nombre: string } | null; clasificacion: "vigente"; grupo: { id: number; nombre: string } | null } | null;
  /** Periodo de la vista (igual que /matriz, fase 5). */
  periodo?: { coincide?: boolean; semestre?: string | null; motivo?: string | null } | null;
  version: number;
  contexto: {
    semestre: string | null;
    fecha_corte: string;
    semana_academica: number | null;
    estado_semestre: "sin_calendario" | "sin_iniciar" | "en_curso" | "finalizado";
    historico: boolean;
    solo_lectura: boolean;
    sin_matriz: boolean;
    motivo: string | null;
    flujo_preaprobacion: boolean;
    grupo: { id: number; nombre: string } | null;
  };
  calendario: { num_semanas: number | null; fecha_inicio: string | null; fecha_fin: string | null; meses: { clave: string; nombre: string; anio: number }[] };
  indicadores: IndicadoresCanonicos;
  complementarios: {
    particion: { aprobados: number; en_revision: number; pendientes: number; vencidos: number; programados: number };
    transversales: { reportados: number; observados: number };
    horas: { programadas: number; reportadas: number; aprobadas: number };
    preaprobacion: { pendientes_revision_preliminar: number; pendientes_decision_definitiva: number } | null;
  };
  evolucion: Evolucion;
  tendencia: { disponible: boolean; motivo?: string; semana_anterior?: number; variacion_real_pp?: number; variacion_brecha_pp?: number | null; tendencia?: "ascendente" | "estable" | "descendente" | null };
  mensajes: { id: string; tono: Tono; responsable: Responsable; texto: string }[];
  acciones: {
    solo_lectura: boolean;
    dias_proximos: number;
    docente: { vencidos: ListaAcciones; observados: ListaAcciones; proximos: ListaAcciones; sin_fecha: ListaAcciones };
    revision: { en_revision?: ListaAcciones; revision_preliminar?: ListaAcciones; decision_definitiva?: ListaAcciones };
  };
  metas: { disponible: boolean; motivo?: string; grupo: { id: number; nombre: string } | null; nota_historica?: string | null; items: Meta[] };
  semestres_disponibles?: { codigo: string; activo: boolean }[];
}

/** Semáforo canónico con texto (nunca solo color). */
export function semaforoVisual(s: SemaforoCanonico | null | undefined): { texto: string; tono: "ok" | "aviso" | "alerta" | "neutro" } {
  if (s === "verde") return { texto: "En regla", tono: "ok" };
  if (s === "amarillo") return { texto: "En riesgo", tono: "aviso" };
  if (s === "rojo") return { texto: "Crítico", tono: "alerta" };
  if (s === "sin_entregables") return { texto: "Sin entregables", tono: "neutro" };
  return { texto: "No aplica", tono: "neutro" };
}

const nf = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });
export const numero = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : nf.format(v));

const SINGULAR: Record<string, string> = { proyectos: "proyecto", actividades: "actividad", convenios: "convenio" };
/** Unidad con concordancia: «1 proyecto», «2 proyectos», «4,5 h». */
export function unidad(n: number | null | undefined, u: string): string {
  if (u === "horas") return "h";
  return n === 1 ? SINGULAR[u] ?? u : u;
}
export const cantidad = (n: number | null | undefined, u: string) => (n == null ? "—" : `${numero(n)} ${unidad(n, u)}`);

/** «3 de 5 proyectos», «12 h», «Avance no disponible». */
export function textoValorMeta(m: Pick<Meta, "valor_alcanzado" | "meta" | "unidad" | "avance">): string {
  if (!m.avance.disponible || m.valor_alcanzado == null) return "Avance no disponible";
  return `${numero(m.valor_alcanzado)} de ${numero(m.meta)} ${unidad(m.meta, m.unidad)}`;
}

export function textoEstadoMeta(m: Pick<Meta, "estado" | "avance">): { texto: string; tono: "ok" | "aviso" | "neutro" | "primario" } {
  if (m.estado === "no_asignada") return { texto: "Sin meta asignada", tono: "neutro" };
  if (m.estado === "avance_no_disponible") return { texto: "Avance no disponible", tono: "neutro" };
  if (m.estado === "meta_alcanzada") return { texto: m.avance.verificacion === "registrado" ? "Meta cubierta en registros" : "Meta alcanzada", tono: "ok" };
  return { texto: "En progreso", tono: "primario" };
}

/** Etiqueta corta del eje: «S3» o «Dic 26» (con año corto si el semestre cruza de año). */
export function etiquetaPunto(p: PuntoSerie, cruzaAnio: boolean): string {
  if (p.semana != null) return `S${p.semana}`;
  const n = (p.nombre ?? "").slice(0, 3);
  return cruzaAnio && p.anio ? `${n} ${String(p.anio).slice(2)}` : n;
}

export function tituloPunto(p: PuntoSerie): string {
  if (p.semana != null) return `Semana ${p.semana}${p.parcial ? " (parcial)" : ""}`;
  return `${p.nombre ?? ""} ${p.anio ?? ""}${p.parcial ? " (parcial)" : ""}`.trim();
}

export const cruzaDeAnio = (meses: { anio: number }[]) => new Set(meses.map((m) => m.anio)).size > 1;

/** Texto de la tendencia frente al corte anterior (derivado del backend). */
export function textoTendencia(t: Desempeno["tendencia"]): string | null {
  if (!t?.disponible || !t.tendencia || t.variacion_brecha_pp == null) return null;
  const v = nf.format(Math.abs(t.variacion_brecha_pp));
  if (t.tendencia === "ascendente") return `Brecha +${v} pp frente a la semana ${t.semana_anterior}: mejora`;
  if (t.tendencia === "descendente") return `Brecha −${v} pp frente a la semana ${t.semana_anterior}: empeora`;
  return `Brecha estable frente a la semana ${t.semana_anterior}`;
}

export const etiquetaResponsable = (r: Responsable) => (r === "docente" ? "Depende de ti" : r === "revision" ? "Depende de la revisión" : "Información");
