// Fase 6 · «Mi desempeño» del docente: composición de datos YA calculados por el motor canónico (matrizService + indicadores.js).
// No hay fórmulas nuevas de indicadores: cumplimiento, avance real/esperado, brecha y semáforo salen de calcularMetricas().indicadores;
// la evolución sale de evolucionAcumulada / evolucionMensual. Este módulo solo agrupa, marca la fiabilidad del histórico y deriva
// mensajes y acciones con reglas deterministas. Las metas institucionales se leen de grupos_matriz (grupo del semestre consultado) y su
// avance solo se informa cuando existe una fuente verificable; si no, «avance no disponible» con su motivo (nunca un valor inventado).
import {
  calcularMetricas,
  construirCalendario,
  contextoCorte,
  evolucionAcumulada,
  evolucionMensual,
  fechaBogota,
  hoyBogota,
  loadMatrixForDocentes,
  pctONull,
  round1,
  sumarDias,
} from "./matrizService.js";
import { leerSemestreParam, resolverSemestre, sqlIniciativaConActividad } from "./semestreAlcance.js";

/** Días hacia adelante que cuentan como «próximo vencimiento». */
export const DIAS_PROXIMOS = 14;
const MAX_LISTA = 6;

/**
 * Metas institucionales del grupo (grupos_matriz). `lineas`: categorías de plantilla (categoriaSlug) cuyos entregables documentan la meta.
 * `tipo`: proyectos.tipo que cuenta como iniciativa registrada de la meta. Los convenios no distinguen nuevo/dinamizado en `proyectos`.
 */
export const DEFINICION_METAS = Object.freeze([
  { clave: "proyectos", nombre: "Proyectos", unidad: "proyectos", campo: "num_proyectos", tipo: "proyecto", linea: (c) => c === "proyecto" },
  { clave: "actividades", nombre: "Actividades", unidad: "actividades", campo: "num_actividades", tipo: "actividad", linea: (c) => String(c).startsWith("actividad") },
  { clave: "convenios_nuevos", nombre: "Convenios nuevos", unidad: "convenios", campo: "num_convenios_nuevos", tipo: "convenio", subtipo: true, linea: (c) => c === "convenio_nuevo" },
  { clave: "convenios_dinamizados", nombre: "Convenios dinamizados", unidad: "convenios", campo: "num_convenios_dinamizados", tipo: "convenio", subtipo: true, linea: (c) => c === "convenio_dinamizado" },
  { clave: "horas", nombre: "Horas de proyección social", unidad: "horas", campo: "horas_totales", horas: true, linea: () => true },
]);

/** «8 de febrero de 2027» (fecha civil, sin desplazamiento de zona). */
export const fechaLarga = (iso) =>
  iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "";

const masReciente = (...vals) => vals.filter(Boolean).sort().at(-1) ?? null;

/** Fecha de aprobación utilizable para el histórico: la del registro o, si falta, la del último evento de aprobación (entregable_eventos). */
export function prepararParaHistorico(items, eventos) {
  return items.map((i) => {
    const ev = i.entregable_id != null ? eventos.get(i.entregable_id) : null;
    if (!ev || i.aprobado_en || i.revisado_en || !i.clasificacion?.aprobado || !ev.ultima_aprobacion) return i;
    return { ...i, aprobado_en: ev.ultima_aprobacion };
  });
}

/**
 * Fiabilidad de una serie: un corte anterior a una REAPERTURA (estado_anterior = aprobado) no es reconstruible, porque el registro solo
 * guarda la aprobación vigente. Los cortes con aprobados sin fecha ya vienen marcados por el motor (fiable = false).
 */
function marcarFiabilidad(serie, items, eventos) {
  const reaperturas = items
    .map((i) => (i.entregable_id != null ? eventos.get(i.entregable_id)?.ultima_reapertura : null))
    .filter(Boolean)
    .map((t) => fechaBogota(t));
  const limite = reaperturas.length ? reaperturas.sort().at(-1) : null;
  return serie.map((p) => {
    if (p.futuro) return { ...p, fiable: null, motivo_no_fiable: null };
    if (limite && p.corte < limite) return { ...p, fiable: false, motivo_no_fiable: "reapertura" };
    if (p.fiable === false) return { ...p, motivo_no_fiable: "aprobados_sin_fecha" };
    return { ...p, motivo_no_fiable: null };
  });
}

function calidadDe(serie) {
  const medibles = serie.filter((p) => !p.futuro);
  if (serie.length === 0 || medibles.length === 0) return "no_disponible";
  const fiables = medibles.filter((p) => p.fiable !== false).length;
  if (fiables === 0) return "no_disponible";
  return fiables === medibles.length ? "completa" : "parcial";
}

/** Serie semanal (con semanas parciales y mes del calendario) y mensual, con su calidad. Sin calendario o sin ítems: no disponible. */
export function evolucionVerificable(items, { calendario, hoy, eventos = new Map() }) {
  if (!calendario || items.length === 0) {
    return { semanal: [], mensual: [], calidad: "no_disponible", motivo: !calendario ? "El semestre no tiene calendario configurado." : "No hay entregables programados que medir." };
  }
  const base = prepararParaHistorico(items, eventos);
  const cal = construirCalendario(calendario, { hoy });
  const porNumero = new Map(cal.semanas.map((s) => [s.numero, s]));
  const semanal = marcarFiabilidad(
    evolucionAcumulada(base, { calendario, hoy }).map((p) => {
      const s = porNumero.get(p.semana);
      return { ...p, hasta: s?.hasta ?? p.corte, parcial: s?.parcial ?? false, mes: s?.mes ?? null, estado: s?.estado ?? null };
    }),
    items,
    eventos
  );
  const mensual = marcarFiabilidad(evolucionMensual(base, { calendario, hoy }), items, eventos);
  const calidad = calidadDe(semanal);
  return {
    semanal,
    mensual,
    calidad,
    motivo:
      calidad === "completa" ? null
      : calidad === "parcial" ? "Algunos cortes anteriores no se pueden reconstruir con certeza (aprobaciones sin fecha registrada o entregables reabiertos)."
      : "Aún no hay cortes medibles en este semestre.",
  };
}

/** Variación frente al corte anterior (solo entre dos cortes semanales medibles y fiables). */
export function tendenciaDe(semanal) {
  const medibles = semanal.filter((p) => !p.futuro && p.real_pct != null);
  if (medibles.length < 2) return { disponible: false, motivo: "Aún no hay dos cortes comparables." };
  const [prev, act] = medibles.slice(-2);
  if (prev.fiable === false || act.fiable === false) return { disponible: false, motivo: "El corte anterior no es reconstruible con certeza." };
  const varReal = round1(act.real_pct - prev.real_pct);
  const varBrecha = act.brecha_pp != null && prev.brecha_pp != null ? round1(act.brecha_pp - prev.brecha_pp) : null;
  const umbral = 0.5;
  const tendencia = varBrecha == null ? null : varBrecha > umbral ? "ascendente" : varBrecha < -umbral ? "descendente" : "estable";
  return {
    disponible: true,
    corte_anterior: prev.corte,
    semana_anterior: prev.semana,
    corte_actual: act.corte,
    semana_actual: act.semana,
    variacion_real_pp: varReal,
    variacion_brecha_pp: varBrecha,
    brecha_actual_pp: act.brecha_pp,
    tendencia,
  };
}

const itemCompacto = (i, extra = {}) => ({
  plantilla_id: i.plantilla_id ?? i.id,
  entregable_id: i.entregable_id ?? null,
  numero: i.numero ?? null,
  entregable: i.entregable,
  categoria: i.categoria ?? null,
  iniciativa: i.iniciativa_titulo ?? null,
  estado: i.clasificacion?.estado ?? null,
  vencido: i.clasificacion?.vencido === true,
  exigible: i.clasificacion?.exigible === true,
  preaprobado: i.clasificacion?.preaprobado === true,
  fecha_fin: i.fecha_fin_calculada ?? null,
  semana: i.semana_academica ?? i.semana_numero ?? null,
  comentario_revision: i.clasificacion?.estado === "observado" ? i.comentario_revision ?? null : null,
  ...extra,
});

const enlaceMatriz = (i) => `/docente/matriz?plantilla=${i.plantilla_id ?? i.id}`;
const enlaceEvidencia = (i) => `/docente/evidencias?entregable=${i.plantilla_id ?? i.id}`;
const lista = (arr, f) => ({ total: arr.length, items: arr.slice(0, MAX_LISTA).map(f) });
const porFecha = (a, b) => String(a.fecha_fin_calculada ?? "9999").localeCompare(String(b.fecha_fin_calculada ?? "9999")) || (a.numero ?? 0) - (b.numero ?? 0);

/**
 * Acciones prioritarias. Cada entregable aparece en UNA sola lista del docente (orden: vencido → observado → próximo → sin fecha).
 * Las listas de «revisión» dependen de pasantes/analistas/coordinación, no del docente.
 */
export function accionesPrioritarias(items, { hoy, flujo = false, soloLectura = false }) {
  const usados = new Set();
  const tomar = (pred) => items.filter((i) => !usados.has(i) && pred(i)).sort(porFecha).map((i) => (usados.add(i), i));
  const k = (i) => i.clasificacion ?? {};
  const limite = sumarDias(hoy, DIAS_PROXIMOS);
  const vencidos = tomar((i) => k(i).vencido && k(i).requiere_accion_docente);
  const observados = tomar((i) => k(i).estado === "observado");
  const proximos = tomar((i) => k(i).requiere_accion_docente && i.fecha_fin_calculada && i.fecha_fin_calculada >= hoy && i.fecha_fin_calculada <= limite);
  const sinFecha = tomar((i) => k(i).requiere_accion_docente && (i.ubicacion_periodo === "sin_fecha" || !i.fecha_fin_calculada));
  const enviados = items.filter((i) => k(i).estado === "enviado").sort(porFecha);
  const accion = (texto, enlace) => (i) => itemCompacto(i, { accion: soloLectura ? null : texto, enlace: soloLectura ? null : enlace(i) });
  const docente = {
    vencidos: lista(vencidos, accion("Reportar", enlaceMatriz)),
    observados: lista(observados, accion("Corregir", enlaceEvidencia)),
    proximos: lista(proximos, accion("Preparar", enlaceMatriz)),
    sin_fecha: lista(sinFecha, accion("Ver", enlaceMatriz)),
  };
  const ver = (i) => itemCompacto(i, { accion: null, enlace: soloLectura ? null : enlaceEvidencia(i) });
  const revision = flujo
    ? {
        revision_preliminar: lista(enviados.filter((i) => !k(i).preaprobado), ver),
        decision_definitiva: lista(enviados.filter((i) => k(i).preaprobado), ver),
      }
    : { en_revision: lista(enviados, ver) };
  return { solo_lectura: soloLectura, dias_proximos: DIAS_PROXIMOS, docente, revision };
}

/** Mensajes de desempeño por reglas deterministas (sin IA). `responsable`: docente · revision · sistema. */
export function mensajesDesempeno({ ind, items, hoy, contexto, tendencia }) {
  const out = [];
  const add = (id, tono, responsable, texto) => out.push({ id, tono, responsable, texto });
  const k = (i) => i.clasificacion ?? {};
  if (contexto.historico) add("historico", "info", "sistema", `Consulta del semestre ${contexto.semestre}: solo lectura. Los valores corresponden a la fecha de corte ${fechaLarga(contexto.fecha_corte)}.`);
  if (ind.aplicabilidad === "sin_entregables") {
    add("sin_entregables", "info", "sistema", "Todavía no tienes entregables programados en este semestre.");
    return out;
  }
  if (ind.aplicabilidad === "no_aplica") {
    const primero = items.map((i) => i.fecha_fin_calculada).filter((f) => f && f > hoy).sort()[0];
    add("sin_exigibles", "info", "sistema", `Todavía no tienes entregables exigibles${primero ? `: el cumplimiento se medirá desde el ${fechaLarga(primero)}` : ""}.`);
  }
  const exigiblesDocente = items.filter((i) => k(i).exigible && !k(i).aprobado && k(i).requiere_accion_docente).length;
  const exigiblesRevision = items.filter((i) => k(i).exigible && k(i).estado === "enviado").length;
  const plural = (n, s, p) => (n === 1 ? s : p);
  if (exigiblesDocente > 0) add("exigibles_docente", "alerta", "docente", `Tienes ${exigiblesDocente} ${plural(exigiblesDocente, "entregable exigible pendiente", "entregables exigibles pendientes")} de envío o corrección.`);
  if (exigiblesRevision > 0) add("exigibles_revision", "info", "revision", `${exigiblesRevision} ${plural(exigiblesRevision, "entregable exigible está", "entregables exigibles están")} en revisión: su aprobación depende de la revisión institucional, no de una acción tuya.`);
  if (ind.observados > 0) add("observados", "alerta", "docente", `Tienes ${ind.observados} ${plural(ind.observados, "entregable observado", "entregables observados")} por subsanar.`);
  if (ind.aplicabilidad === "aplica" && ind.brecha_pp != null) {
    const v = Math.abs(ind.brecha_pp).toLocaleString("es-CO", { maximumFractionDigits: 1 });
    if (ind.brecha_pp < 0) add("brecha", "aviso", "docente", `Tu avance real está ${v} puntos porcentuales por debajo del esperado.`);
    else if (ind.brecha_pp > 0) add("brecha", "ok", "docente", `Tu avance real está ${v} puntos porcentuales por encima del esperado.`);
    else add("brecha", "ok", "docente", "Tu avance real coincide con el esperado a la fecha de corte.");
  }
  if (ind.aplicabilidad === "aplica" && tendencia?.disponible && tendencia.tendencia) {
    const v = Math.abs(tendencia.variacion_brecha_pp).toLocaleString("es-CO", { maximumFractionDigits: 1 });
    const t = tendencia.tendencia === "ascendente" ? `mejoró ${v} pp` : tendencia.tendencia === "descendente" ? `empeoró ${v} pp` : "se mantuvo estable";
    add("tendencia", tendencia.tendencia === "descendente" ? "aviso" : "info", "sistema", `Frente al corte de la semana ${tendencia.semana_anterior}, tu brecha ${t}.`);
  }
  if (ind.aplicabilidad === "aplica" && ind.cumplimiento_pct === 100 && exigiblesRevision === 0) add("al_dia", "ok", "docente", "Todos tus entregables exigibles están aprobados.");
  return out;
}

/** Avance verificable de una meta. Nunca deduce el cumplimiento de una meta a partir de aprobaciones de evidencias. */
function avanceDeMeta(def, { metricasLinea, itemsLinea, iniciativas }) {
  if (def.horas) {
    const esperadas = round1(itemsLinea.reduce((s, i) => s + (i.clasificacion?.exigible ? Number(i.horas) || 0 : 0), 0));
    return {
      disponible: true,
      valor: metricasLinea.horas_aprobadas,
      verificacion: "aprobado",
      fuente: "Horas de los entregables APROBADOS de tu matriz del semestre (plantilla_entregables.horas o las horas del reporte).",
      esperado: { disponible: true, valor: esperadas, fuente: "Horas de los entregables exigibles a la fecha de corte." },
      reportado: metricasLinea.horas_reportadas,
      programado_en_matriz: metricasLinea.horas_programadas,
    };
  }
  if (def.subtipo) {
    const vinculados = new Set(itemsLinea.filter((i) => ["reporte", "excepcion"].includes(i.iniciativa_fuente) && i.iniciativa_tipo === "convenio" && i.iniciativa_id).map((i) => i.iniciativa_id));
    const registrados = iniciativas.filter((p) => p.tipo === "convenio").length;
    return {
      disponible: false,
      valor: null,
      motivo: `ProySocial registra los convenios sin distinguir si son nuevos o dinamizados (${registrados} ${registrados === 1 ? "convenio registrado" : "convenios registrados"} con actividad en el semestre). No es posible saber cuántos corresponden a esta meta.`,
      complemento: { convenios_registrados_sin_clasificar: registrados, convenios_vinculados_a_entregables_de_la_linea: vinculados.size },
      esperado: { disponible: false, valor: null, motivo: "La meta no tiene programación temporal." },
    };
  }
  const propias = iniciativas.filter((p) => p.tipo === def.tipo);
  return {
    disponible: true,
    valor: propias.length,
    verificacion: "registrado",
    fuente: `Iniciativas de tipo «${def.tipo}» registradas en ProySocial con actividad en el semestre, como responsable o colaborador. Es un registro, no una validación institucional del resultado.`,
    esperado: { disponible: false, valor: null, motivo: "La meta del grupo no tiene una programación temporal: solo sus entregables tienen fechas." },
  };
}

/**
 * Fase 7 · Núcleo numérico de UNA meta (meta, avance verificable, pendiente, %, brecha frente al esperado y estado). Lo usan el detalle del
 * docente (metasDelSemestre) y los consolidados de reportes (resumenMetasDocente), así que ambos dan exactamente las mismas cifras.
 */
export function nucleoMeta(def, { grupo, items, iniciativas, hoy, contexto = {} }) {
  const meta = Number(grupo?.[def.campo]) || 0;
  const itemsLinea = items.filter((i) => def.linea(i.categoria));
  const metricasLinea = calcularMetricas(itemsLinea, hoy, { semestre: contexto.semestre ?? null, fecha_corte: contexto.fecha_corte ?? hoy, semana_academica: contexto.semana_academica ?? null });
  const avance = avanceDeMeta(def, { metricasLinea, itemsLinea, iniciativas });
  const valor = avance.disponible ? avance.valor : null;
  const pct = avance.disponible && meta > 0 ? pctONull(valor, meta) : null;
  const pendiente = avance.disponible && meta > 0 ? round1(Math.max(meta - valor, 0)) : null;
  const brechaEsperado = avance.disponible && avance.esperado?.disponible ? round1(valor - avance.esperado.valor) : null;
  const estado = meta <= 0 ? "no_asignada" : !avance.disponible ? "avance_no_disponible" : valor >= meta ? "meta_alcanzada" : "en_progreso";
  return { meta, itemsLinea, metricasLinea, avance, valor, pct, pendiente, brechaEsperado, estado };
}

/** Fase 7 · Resumen compacto de las metas de un docente (sin detalle ni series): base de los consolidados por programa, escuela e institución. */
export function resumenMetasDocente({ grupo, items, iniciativas, hoy, contexto = {} }) {
  if (!grupo) return null;
  return DEFINICION_METAS.map((def) => {
    const n = nucleoMeta(def, { grupo, items, iniciativas, hoy, contexto });
    return {
      clave: def.clave, unidad: def.unidad, meta: n.meta, asignada: n.meta > 0, disponible: n.avance.disponible, verificacion: n.avance.verificacion ?? null,
      valor: n.valor, pendiente: n.pendiente, porcentaje: n.pct, esperado: n.avance.esperado?.disponible ? n.avance.esperado.valor : null, estado: n.estado,
    };
  });
}

/** Metas del grupo del semestre consultado, con detalle y trazabilidad por meta. */
export function metasDelSemestre({ grupo, items, iniciativas, hoy, contexto, calendario, eventos, flujo, soloLectura }) {
  if (!grupo) return { disponible: false, motivo: "No tienes un grupo de matriz en este semestre: no hay metas asignadas.", grupo: null, items: [] };
  const metas = DEFINICION_METAS.map((def) => {
    const { meta, itemsLinea, metricasLinea, avance, valor, pct, pendiente, brechaEsperado, estado } = nucleoMeta(def, { grupo, items, iniciativas, hoy, contexto });
    const k = (i) => i.clasificacion ?? {};
    const vinculadasLinea = new Map();
    for (const i of itemsLinea) {
      if (i.iniciativa_id && ["reporte", "excepcion"].includes(i.iniciativa_fuente)) vinculadasLinea.set(i.iniciativa_id, i);
    }
    const iniciativasMeta = def.horas
      ? []
      : def.subtipo
        ? iniciativas.filter((p) => vinculadasLinea.has(p.id)).map((p) => ({ ...p, vinculo: "reportada_en_la_linea" }))
        : iniciativas.filter((p) => p.tipo === def.tipo).map((p) => ({ ...p, vinculo: vinculadasLinea.has(p.id) ? "registrada_y_reportada" : "registrada" }));
    const ultima = masReciente(...itemsLinea.flatMap((i) => [i.aprobado_en, i.revisado_en, i.fecha_primer_envio, i.fecha_cargue_evidencia]));
    const proximos = itemsLinea.filter((i) => k(i).requiere_accion_docente && i.fecha_fin_calculada && i.fecha_fin_calculada >= hoy).sort(porFecha);
    return {
      clave: def.clave,
      nombre: def.nombre,
      unidad: def.unidad,
      meta,
      asignada: meta > 0,
      estado,
      avance,
      valor_alcanzado: valor,
      pendiente,
      porcentaje_avance: pct,
      brecha_frente_esperado: brechaEsperado,
      semaforo: { disponible: false, valor: null, motivo: "No existe una metodología institucional de semáforo para metas; el semáforo canónico se aplica solo al cumplimiento de entregables." },
      actualizado_en: ultima,
      linea_entregables: {
        descripcion: def.horas ? "Todos los entregables de tu matriz" : `Entregables de la línea «${def.nombre}» de tu matriz (categoría de la plantilla)`,
        indicadores: metricasLinea.indicadores,
        evidencias: {
          presentadas: metricasLinea.reportados,
          aprobadas: metricasLinea.aprobados,
          pendientes_revision: metricasLinea.enviados_pendientes_revision,
          observadas: metricasLinea.observados,
        },
        evolucion: def.horas ? null : evolucionVerificable(itemsLinea, { calendario, hoy, eventos }),
      },
      detalle: {
        iniciativas: iniciativasMeta,
        entregables: def.horas ? null : itemsLinea.slice().sort(porFecha).map((i) => itemCompacto(i, { enlace: soloLectura ? null : enlaceMatriz(i) })),
        observaciones: itemsLinea.filter((i) => k(i).estado === "observado").map((i) => itemCompacto(i, { enlace: soloLectura ? null : enlaceEvidencia(i) })),
        proximos_vencimientos: proximos.slice(0, MAX_LISTA).map((i) => itemCompacto(i, { enlace: soloLectura ? null : enlaceMatriz(i) })),
        acciones_pendientes: {
          por_enviar: itemsLinea.filter((i) => k(i).requiere_accion_docente && !k(i).vencido && k(i).estado !== "observado").length,
          observados: itemsLinea.filter((i) => k(i).estado === "observado").length,
          vencidos: itemsLinea.filter((i) => k(i).vencido).length,
        },
      },
    };
  });
  return {
    disponible: true,
    grupo: { id: grupo.id, nombre: grupo.nombre, semestre: grupo.semestre ?? null },
    nota_historica: contexto.historico ? "Las metas se leen del grupo de ese semestre tal como están hoy: ProySocial no guarda versiones de las metas, así que un cambio posterior en el grupo se refleja aquí." : null,
    items: metas,
  };
}

/** Composición pura (sin base de datos): base de las pruebas unitarias. */
export function armarDesempeno({ items, calendario, hoy = hoyBogota(), grupo = null, iniciativas = [], eventos = new Map(), flujo = false, contexto: ctxExtra = {} }) {
  const contexto = { ...contextoCorte(calendario, hoy), ...ctxExtra };
  const m = calcularMetricas(items, hoy, contextoCorte(calendario, hoy));
  const ind = m.indicadores;
  const soloLectura = ctxExtra.solo_lectura === true;
  const evolucion = evolucionVerificable(items, { calendario, hoy, eventos });
  const tendencia = tendenciaDe(evolucion.semanal);
  return {
    version: 1,
    contexto: {
      semestre: contexto.semestre ?? calendario?.semestre ?? null,
      fecha_corte: contexto.fecha_corte,
      semana_academica: contexto.semana_academica,
      estado_semestre: construirCalendario(calendario ?? null, { hoy }).estado,
      historico: ctxExtra.historico === true,
      solo_lectura: soloLectura,
      sin_matriz: ctxExtra.sin_matriz === true,
      motivo: ctxExtra.motivo ?? null,
      flujo_preaprobacion: flujo,
      grupo: grupo ? { id: grupo.id, nombre: grupo.nombre } : null,
    },
    calendario: construirCalendario(calendario ?? null, { hoy }),
    indicadores: ind,
    complementarios: {
      // Partición sin duplicados (aprobados + en revisión + pendientes + vencidos = programados), del motor canónico.
      particion: { aprobados: ind.aprobados, en_revision: ind.en_revision, pendientes: ind.pendientes, vencidos: ind.vencidos, programados: ind.programados },
      // Transversales: pueden coincidir con las categorías de la partición.
      transversales: { reportados: ind.reportados, observados: ind.observados },
      horas: { programadas: m.horas_programadas, reportadas: m.horas_reportadas, aprobadas: m.horas_aprobadas },
      preaprobacion: flujo && ind.preaprobados != null
        ? { pendientes_revision_preliminar: ind.pendientes_revision_preliminar ?? 0, pendientes_decision_definitiva: ind.pendientes_revision_definitiva ?? 0 }
        : null,
    },
    evolucion,
    tendencia,
    mensajes: mensajesDesempeno({ ind, items, hoy, contexto: { ...contexto, solo_lectura: soloLectura, historico: ctxExtra.historico === true }, tendencia }),
    acciones: accionesPrioritarias(items, { hoy, flujo, soloLectura }),
    metas: metasDelSemestre({ grupo, items, iniciativas, hoy, contexto: { ...contextoCorte(calendario, hoy), historico: ctxExtra.historico === true }, calendario, eventos, flujo, soloLectura }),
  };
}

/**
 * Carga lo que la composición necesita a partir de una VISTA de matriz ya resuelta por la ruta (docente o /admin), de modo que el
 * docente y quienes lo consultan ven exactamente los mismos ítems (mismo semestre, mismo grupo histórico, misma fecha de corte).
 * 3 consultas fijas (grupo, iniciativas, eventos): sin N+1.
 */
// ───────── Cargadores por lotes (una consulta por tipo de dato, sin N+1). Fase 7: los usan también los reportes consolidados. ─────────
const SQL_GRUPO = `SELECT id, nombre, semestre, horas_totales, num_proyectos, num_actividades, num_convenios_nuevos, num_convenios_dinamizados FROM grupos_matriz`;

/** Map id → grupo (metas institucionales) de los grupos indicados. */
export async function cargarGrupos(db, grupoIds) {
  const ids = [...new Set([...grupoIds].map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(`${SQL_GRUPO} WHERE id = ANY($1::int[])`, [ids]);
  return new Map(rows.map((g) => [Number(g.id), g]));
}

/** Map docente → iniciativas con actividad en el semestre en las que es responsable o colaborador (mismo criterio en el detalle y en los consolidados). */
export async function cargarIniciativas(db, docenteIds, semestre) {
  const ids = [...new Set([...docenteIds].map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const mapa = new Map(ids.map((id) => [id, []]));
  if (!ids.length || !semestre) return mapa;
  const { rows } = await db.query(
    `SELECT d.docente_id, p.id, p.titulo, p.tipo, p.estado, CASE WHEN p.docente_responsable_id = d.docente_id THEN 'responsable' ELSE 'colaborador' END AS rol
       FROM unnest($1::int[]) AS d(docente_id)
       JOIN proyectos p ON (p.docente_responsable_id = d.docente_id OR EXISTS (SELECT 1 FROM proyecto_docentes pd WHERE pd.proyecto_id = p.id AND pd.docente_id = d.docente_id))
      WHERE ${sqlIniciativaConActividad("p", "$2")}
      ORDER BY d.docente_id, p.fecha_inicio, p.id`,
    [ids, semestre]
  );
  for (const p of rows) mapa.get(Number(p.docente_id))?.push({ id: Number(p.id), titulo: p.titulo, tipo: p.tipo, estado: p.estado, rol: p.rol });
  return mapa;
}

/** Map entregable → { ultima_aprobacion, ultima_reapertura } desde entregable_eventos (fiabilidad del histórico). */
export async function cargarEventos(db, entregableIds) {
  const ids = [...new Set([...entregableIds].filter((v) => v != null).map(Number))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `SELECT entregable_id,
            MAX(creado_en) FILTER (WHERE estado_nuevo = 'aprobado') AS ultima_aprobacion,
            MAX(creado_en) FILTER (WHERE estado_anterior = 'aprobado' AND estado_nuevo IS DISTINCT FROM 'aprobado') AS ultima_reapertura
       FROM entregable_eventos WHERE entregable_id = ANY($1::int[]) GROUP BY entregable_id`,
    [ids]
  );
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  return new Map(rows.map((e) => [Number(e.entregable_id), { ultima_aprobacion: iso(e.ultima_aprobacion), ultima_reapertura: iso(e.ultima_reapertura) }]));
}

export async function cargarDesempeno(db, vista, { flujo = false, contexto = {} } = {}) {
  const items = vista?.items ?? [];
  const hoy = vista?.hoy ?? hoyBogota();
  const calendario = vista?.calendario ?? null;
  const semestre = calendario?.semestre ?? null;
  const docenteId = Number(vista?.docente?.id);
  // Sin matriz en el semestre consultado (o el grupo vigente es de otro semestre) no hay metas: nunca se usan las del grupo vigente.
  const grupoId = !contexto.sin_matriz && vista?.docente?.grupo_id != null ? Number(vista.docente.grupo_id) : null;
  const [grupos, iniciativas, eventos] = await Promise.all([
    grupoId ? cargarGrupos(db, [grupoId]) : new Map(),
    semestre && docenteId ? cargarIniciativas(db, [docenteId], semestre) : new Map(),
    cargarEventos(db, items.map((i) => i.entregable_id)),
  ]);
  return armarDesempeno({ items, calendario, hoy, grupo: grupoId ? grupos.get(grupoId) ?? null : null, iniciativas: iniciativas.get(docenteId) ?? [], eventos, flujo, contexto });
}

/**
 * Fase 7 · Vista de matriz de un docente para /admin (antes loadAdminMatrix en routes/admin.js): perfiles con alcance, solo el semestre
 * activo; administración y coordinación, ?semestre= con el historial de grupos. La usan la ruta de desempeño y el reporte individual.
 */
export async function cargarVistaAdmin(db, docenteId, { query = {}, alcance = null, semestreActivo = null } = {}) {
  const hoy = hoyBogota();
  let codigo = leerSemestreParam(query);
  if (!codigo && alcance?.global === false) codigo = alcance.semestre ?? (semestreActivo ? await semestreActivo(db) : null);
  const sem = codigo ? await resolverSemestre(db, codigo) : null;
  const [entry] = await loadMatrixForDocentes(db, { docenteId, semestre: sem?.codigo ?? null, hoy });
  if (entry) return { ...entry, hoy, semestre_consultado: sem?.codigo ?? entry.docente?.semestre ?? null };
  if (!sem) return null;
  const existe = await db.query(`SELECT 1 FROM usuarios WHERE id = $1 AND rol = 'docente'`, [docenteId]);
  if (existe.rowCount === 0) return null;
  return { docente: { id: docenteId, semestre: null }, calendario: sem.calendario, items: [], hoy, semestre_consultado: sem.codigo, sin_matriz: true };
}

/** Bloque `periodo` de las vistas de matriz de /admin (Fase 5). */
export const periodoAdmin = (vista) => ({
  semestre: vista.semestre_consultado ?? null,
  sin_matriz: vista.sin_matriz === true,
  motivo: vista.sin_matriz ? `El docente no tiene matriz asignada en el semestre ${vista.semestre_consultado}.` : null,
});

/**
 * Fase 7 · Desempeño de un docente para /admin (ruta de desempeño, reporte individual y su exportación): MISMO servicio que el panel del
 * docente, en solo lectura, más la identificación del docente (nombre, programa y escuela VIGENTES, grupo del semestre consultado).
 */
export async function desempenoAdminDocente(db, docenteId, { query = {}, alcance = null, semestreActivo, flujo = false } = {}) {
  const vista = await cargarVistaAdmin(db, docenteId, { query, alcance, semestreActivo });
  if (!vista) return null;
  const activo = await semestreActivo(db);
  const sinMatriz = vista.sin_matriz === true || (vista.items.length === 0 && vista.docente?.grupo_id == null);
  const [datos, ident] = await Promise.all([
    cargarDesempeno(db, vista, {
      flujo,
      contexto: { historico: vista.semestre_consultado != null && vista.semestre_consultado !== activo, solo_lectura: true, sin_matriz: sinMatriz, motivo: sinMatriz ? periodoAdmin(vista).motivo ?? "El docente no tiene matriz asignada." : null },
    }),
    db.query(
      `SELECT u.id, u.nombre, u.apellido, u.estado, p.id AS programa_id, p.nombre AS programa, e.id AS escuela_id, e.nombre AS escuela
         FROM usuarios u LEFT JOIN programas p ON p.id = u.programa_id LEFT JOIN escuelas e ON e.id = p.escuela_id
        WHERE u.id = $1`,
      [docenteId]
    ).then((r) => r.rows[0] ?? null),
  ]);
  return {
    ...datos,
    periodo: periodoAdmin(vista),
    docente: ident
      ? {
          id: Number(ident.id), nombre: [ident.nombre, ident.apellido].filter(Boolean).join(" ").trim(), estado: ident.estado,
          programa: ident.programa_id ? { id: Number(ident.programa_id), nombre: ident.programa } : null,
          escuela: ident.escuela_id ? { id: Number(ident.escuela_id), nombre: ident.escuela } : null,
          // El programa y la escuela no se versionan: son los VIGENTES aunque se consulte un semestre anterior (docs/REPORTES_INSTITUCIONALES_Y_DOCENTES.md §10).
          clasificacion: "vigente",
          grupo: datos.contexto?.grupo ?? null,
        }
      : null,
  };
}
