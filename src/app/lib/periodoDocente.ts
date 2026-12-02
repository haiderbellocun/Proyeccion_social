// R1 · Periodo que muestra el portal docente: siempre el semestre ACTIVO (lo decide el backend en cada respuesta, bloque `periodo`).
export interface PeriodoDocente {
  semestre: string | null;
  fecha_inicio: string | null;
  fecha_fin: string | null;
  num_semanas: number | null;
  estado_periodo: "en_curso" | "cerrado" | "futuro" | "sin_semestre" | "sin_calendario";
  semana_actual: number | null;
  coincide: boolean;
  motivo: string | null;
}

const fechaCorta = (iso: string | null) =>
  iso ? new Date(`${iso}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "short" }) : "";

/** «Semestre 2026B · 10 feb – 1 jun · semana 5 de 16». */
export function textoPeriodo(p: PeriodoDocente | null | undefined): string {
  if (!p?.semestre) return "Sin semestre activo";
  const partes = [`Semestre ${p.semestre}`];
  if (p.fecha_inicio && p.fecha_fin) partes.push(`${fechaCorta(p.fecha_inicio)} – ${fechaCorta(p.fecha_fin)}`);
  if (p.semana_actual != null && p.num_semanas) partes.push(`semana ${p.semana_actual} de ${p.num_semanas}`);
  else if (p.estado_periodo === "futuro") partes.push("aún no comienza");
  else if (p.estado_periodo === "cerrado") partes.push("finalizado");
  return partes.join(" · ");
}
