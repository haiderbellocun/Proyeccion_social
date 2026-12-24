// Fase 2 · Motor canónico de indicadores (funciones PURAS, sin base de datos).
//
// Es la única definición de las fórmulas de avance, cumplimiento, brecha y semáforo. `matrizService` (clasificación de ítems, series
// semanales) lo reutiliza; rutas de administración, portal docente, seguimiento y API institucional consumen sus resultados. No es un
// segundo motor: aquí solo viven las fórmulas sobre CONTEOS; la clasificación de cada entregable sigue en `matrizService.clasificarItem`.
//
// Fórmulas (propuestas en docs/PLAN_AJUSTES_DICIEMBRE_2026.md §7; REQUIEREN RATIFICACIÓN INSTITUCIONAL antes del despliegue):
//   avance real        = aprobados ÷ programados × 100                       (enviar, observar o estar en revisión no suma)
//   avance esperado    = exigibles ÷ programados × 100                       (exigible = fecha límite efectiva ≤ fecha de corte)
//   cumplimiento       = exigibles aprobados ÷ exigibles × 100               (numerador ⊆ denominador; sin exigibles → null, «no_aplica»)
//   brecha (pp)        = avance real − avance esperado                       (puntos porcentuales, con signo; no es variación relativa)
//   avance reportado   = (enviados en revisión + aprobados) ÷ programados   (métrica operativa independiente; no decide el semáforo)
//   semáforo           = cumplimiento ≥ 80 verde · ≥ 50 amarillo · < 50 rojo (umbrales vigentes de SEMAFORO_UMBRALES; sin exigibles: no_aplica)
//   consolidado        = mismas fórmulas sobre la SUMA de los conteos (ponderado por la carga de cada docente; nunca promedio de porcentajes)

export const ZONA_HORARIA = "America/Bogota";
export const VERSION_CONTRATO = 1;

/** Umbrales institucionales del semáforo (únicos en el sistema; no hay umbrales contradictorios en otras pantallas). */
export const SEMAFORO_UMBRALES = Object.freeze({ verde: 80, amarillo: 50 });

export const round1 = (value) => Math.round(Number(value) * 10) / 10;
/** Porcentaje con un decimal; null cuando el denominador es 0 (nunca un 0 % o 100 % engañoso). */
export const pctONull = (n, d) => (d > 0 ? round1((n / d) * 100) : null);

/** Conteos que se pueden SUMAR entre docentes, grupos, programas, escuelas, regionales, semestres o la institución. */
export const CAMPOS_CONTEO = Object.freeze([
  "programados", "exigibles", "aprobados", "exigibles_aprobados", "reportados", "exigibles_reportados",
  "en_revision", "observados", "borradores", "no_iniciados", "pendientes", "vencidos",
]);

export function conteosVacios() {
  return Object.fromEntries(CAMPOS_CONTEO.map((c) => [c, 0]));
}

/**
 * Fase 4B · Conteos de revisión (clasificación OPERATIVA, aditiva). Existen solo cuando las clasificaciones se calcularon con el flujo de
 * preaprobación activo (`k.preaprobado` definido); si no, quedan ausentes y el contrato publica `preaprobados: null` como antes.
 * Partición de en_revision sin duplicados: pendientes_revision_preliminar + pendientes_revision_definitiva = en_revision;
 * preaprobados = pendientes_revision_definitiva (preaprobados VIGENTES). Ninguno suma al avance real ni al cumplimiento.
 */
export const CAMPOS_REVISION = Object.freeze(["preaprobados", "pendientes_revision_preliminar", "pendientes_revision_definitiva"]);

/**
 * Cuenta una lista de clasificaciones (`matrizService.clasificarItem`). Cada entregable cuenta UNA vez (la matriz tiene una fila por
 * docente + plantilla); los reenvíos no suman. Partición sin duplicados: aprobados + en_revision + pendientes + vencidos = programados.
 * `observados` es un estado y queda dentro de pendientes (si no ha vencido) o de vencidos.
 */
export function contarClasificaciones(clasificaciones) {
  const c = conteosVacios();
  for (const k of clasificaciones) {
    c.programados += 1;
    if (k.reportado) c.reportados += 1;
    if (k.aprobado) c.aprobados += 1;
    if (k.estado === "enviado") c.en_revision += 1;
    if (k.estado === "observado") c.observados += 1;
    if (k.estado === "borrador") c.borradores += 1;
    if (k.estado === "no_iniciado") c.no_iniciados += 1;
    if (k.vencido) c.vencidos += 1;
    else if (k.requiere_accion_docente) c.pendientes += 1;
    if (k.exigible) {
      c.exigibles += 1;
      if (k.aprobado) c.exigibles_aprobados += 1;
      if (k.reportado) c.exigibles_reportados += 1;
    }
    if (k.preaprobado !== undefined) {
      if (c.preaprobados === undefined) for (const campo of CAMPOS_REVISION) c[campo] = 0;
      if (k.estado === "enviado") {
        if (k.preaprobado) {
          c.preaprobados += 1;
          c.pendientes_revision_definitiva += 1;
        } else c.pendientes_revision_preliminar += 1;
      }
    }
  }
  return c;
}

/** Suma de conteos: base de TODO consolidado (ponderado por denominadores). */
export function sumarConteos(lista) {
  const total = conteosVacios();
  for (const c of lista) for (const campo of CAMPOS_CONTEO) total[campo] += Number(c?.[campo]) || 0;
  // Fase 4B: los conteos de revisión se suman solo si alguno de los conjuntos los trae (flujo activo).
  if (lista.some((c) => c?.preaprobados != null)) {
    for (const campo of CAMPOS_REVISION) total[campo] = lista.reduce((s, c) => s + (Number(c?.[campo]) || 0), 0);
  }
  return total;
}

/** aplica · no_aplica (hay programados pero ninguno exigible a la fecha de corte) · sin_entregables. */
export function aplicabilidadDe(c) {
  if (!c.programados) return "sin_entregables";
  if (!c.exigibles) return "no_aplica";
  return "aplica";
}

/** Semáforo de cumplimiento (aprobaciones definitivas sobre lo exigible). Sin exigibles NO es crítico: es no_aplica. */
export function semaforoCumplimiento(cumplimientoPct, aplicabilidad) {
  if (aplicabilidad !== "aplica" || cumplimientoPct == null) return aplicabilidad === "sin_entregables" ? "sin_entregables" : "no_aplica";
  if (cumplimientoPct >= SEMAFORO_UMBRALES.verde) return "verde";
  if (cumplimientoPct >= SEMAFORO_UMBRALES.amarillo) return "amarillo";
  return "rojo";
}

/** Equivalencia con el vocabulario histórico del campo `semaforo` (sin_datos / sin_exigibles). */
export function semaforoHistorico(semaforo) {
  if (semaforo === "sin_entregables") return "sin_datos";
  if (semaforo === "no_aplica") return "sin_exigibles";
  return semaforo;
}

/**
 * Contrato canónico de indicadores (v1). `contexto`: { semestre, fecha_corte, semana_academica }.
 * Todos los porcentajes son null cuando su denominador es 0. `preaprobados` es null salvo con el flujo de preaprobación activo.
 */
export function indicadoresDesdeConteos(c, contexto = {}) {
  const aplicabilidad = aplicabilidadDe(c);
  const avanceReal = pctONull(c.aprobados, c.programados);
  const avanceEsperado = pctONull(c.exigibles, c.programados);
  const cumplimiento = pctONull(c.exigibles_aprobados, c.exigibles);
  return {
    version: VERSION_CONTRATO,
    semestre: contexto.semestre ?? null,
    fecha_corte: contexto.fecha_corte ?? null,
    zona_horaria: ZONA_HORARIA,
    semana_academica: contexto.semana_academica ?? null,
    programados: c.programados,
    exigibles: c.exigibles,
    aprobados: c.aprobados,
    exigibles_aprobados: c.exigibles_aprobados,
    reportados: c.reportados,
    en_revision: c.en_revision,
    observados: c.observados,
    pendientes: c.pendientes,
    vencidos: c.vencidos,
    // Fase 4B: conteo de preaprobados vigentes con el flujo activo; null en cualquier otro caso (contrato v1 sin cambios).
    preaprobados: c.preaprobados ?? null,
    ...(c.preaprobados != null
      ? { pendientes_revision_preliminar: c.pendientes_revision_preliminar, pendientes_revision_definitiva: c.pendientes_revision_definitiva }
      : {}),
    avance_real_pct: avanceReal,
    avance_esperado_pct: avanceEsperado,
    cumplimiento_pct: cumplimiento,
    brecha_pp: avanceReal != null && avanceEsperado != null ? round1(avanceReal - avanceEsperado) : null,
    avance_reportado_pct: pctONull(c.reportados, c.programados),
    semaforo: semaforoCumplimiento(cumplimiento, aplicabilidad),
    aplicabilidad,
  };
}

/** Consolidado ponderado de varios conjuntos de conteos (docentes, grupos, programas…): Σ numeradores ÷ Σ denominadores. */
export function consolidar(listaConteos, contexto = {}) {
  return indicadoresDesdeConteos(sumarConteos(listaConteos), contexto);
}
