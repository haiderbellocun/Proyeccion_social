// Fase 7 · Exportación de reportes (Excel y PDF) con exactamente el alcance y los filtros de la consulta en pantalla: los datos salen de
// los MISMOS servicios (consultarReporte, consultarSemanal, desempenoAdminDocente). Sin dependencias nuevas (xlsxWriter.js, pdfWriter.js).
// No se exportan correos, documentos de identidad, enlaces a evidencias ni otros datos personales: solo nombres, clasificación y cifras.
import { ErrorNegocio, round1 } from "./matrizService.js";
import { consultarReporte, consultarSemanal, leerFiltrosReporte, LIMITACIONES } from "./reportesService.js";
import { desempenoAdminDocente } from "./desempenoDocente.js";
import { crearLibro } from "./xlsxWriter.js";
import { COLOR, DocumentoPdf } from "./pdfWriter.js";

export const FORMATOS = Object.freeze({
  xlsx: { tipo: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" },
  pdf: { tipo: "application/pdf", ext: "pdf" },
});
export const NIVELES = ["institucional", "escuela", "programa", "semanal", "docente"];

// ───────── Formato ─────────
const nf = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });
const SEMAFORO = { verde: "En regla", amarillo: "En riesgo", rojo: "Crítico", sin_entregables: "Sin entregables", no_aplica: "No aplica" };
export const textoSemaforo = (ind) => (!ind ? "—" : ind.aplicabilidad === "sin_entregables" ? "Sin entregables" : ind.aplicabilidad !== "aplica" ? "No aplica" : SEMAFORO[ind.semaforo] ?? "—");
const pctTxt = (v, vacio = "No disponible") => (v == null ? vacio : `${nf.format(v)} %`);
const ppTxt = (v, vacio = "No disponible") => (v == null ? vacio : `${v > 0 ? "+" : v < 0 ? "−" : ""}${nf.format(Math.abs(v))} pp`);
const cumpTxt = (ind) => (!ind ? "—" : ind.aplicabilidad === "sin_entregables" ? "Sin entregables" : ind.aplicabilidad !== "aplica" ? "No aplica" : pctTxt(ind.cumplimiento_pct));
/** Celda numérica de porcentaje (con un decimal) o texto explicativo cuando no hay valor. */
const pctCelda = (v, vacio = "No disponible") => (v == null ? vacio : { v: round1(v), estilo: "decimal" });
const cumpCelda = (ind) => (ind.aplicabilidad === "sin_entregables" ? "Sin entregables" : ind.aplicabilidad !== "aplica" ? "No aplica" : pctCelda(ind.cumplimiento_pct));
const fechaHoraBogota = (d = new Date()) =>
  new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "long", timeStyle: "short" }).format(d);
const fechaLarga = (iso) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "—");
const tono = (ind) => (ind?.aplicabilidad !== "aplica" ? null : ind.semaforo === "rojo" ? "alerta" : ind.semaforo === "amarillo" ? "aviso" : "ok");
const unidadTxt = (n, u) => (u === "horas" ? "h" : n === 1 ? { proyectos: "proyecto", actividades: "actividad", convenios: "convenio" }[u] ?? u : u);
const cantidad = (n, u) => (n == null ? "—" : `${nf.format(n)} ${unidadTxt(n, u)}`);
const etiquetaMes = (clave) => {
  const [a, m] = String(clave).split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, 15)).toLocaleDateString("es-CO", { month: "short", year: "2-digit", timeZone: "UTC" }).replace(".", "");
};

function nombreArchivo(nivel, contexto, ext, extra = "") {
  const fecha = String(contexto?.fecha_corte ?? "").replaceAll("-", "");
  const base = ["proysocial", nivel, extra, contexto?.semestre ?? "sin-semestre", fecha].filter(Boolean).join("-");
  return `${base.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/-+/g, "-").slice(0, 100)}.${ext}`;
}

const TITULOS = {
  institucional: "Reporte institucional de seguimiento",
  escuela: "Reporte por escuela",
  programa: "Reporte por programa",
  semanal: "Seguimiento semanal",
  docente: "Reporte individual de desempeño",
};

// ───────── Contenido común ─────────
function cabecera(nivel, datos, { usuario, alcance, nombreNivel = null }) {
  const c = datos.contexto;
  return [
    ["Institución", "ProySocial · Proyección Social"],
    ["Reporte", TITULOS[nivel] + (nombreNivel ? ` · ${nombreNivel}` : "")],
    ["Semestre", c.semestre ?? "Sin semestre"],
    ["Fecha de corte", `${fechaLarga(c.fecha_corte)} (America/Bogota)`],
    ["Semana académica", c.semana_academica ?? "Fuera del calendario"],
    ["Alcance", alcance?.global === false ? "Docentes asignados al usuario en el semestre activo" : "Institucional (todos los docentes)"],
    ["Filtros aplicados", (datos.filtros?.descripcion ?? []).join(" · ") || "Ninguno"],
    ["Generado", `${fechaHoraBogota()} por perfil ${usuario?.rol ?? "—"}`],
  ];
}

const filasIndicadores = (r) => {
  const i = r.indicadores;
  return [
    ["Docentes activos en el alcance", r.docentes_activos],
    ["Docentes con grupo asignado", r.docentes_con_grupo],
    ["Docentes sin grupo asignado", r.docentes_sin_grupo],
    ["Escuelas incluidas", r.escuelas_incluidas],
    ["Programas incluidos", r.programas_incluidos],
    ["Entregables programados", i.programados],
    ["Entregables exigibles", i.exigibles],
    ["Entregables aprobados", i.aprobados],
    ["Exigibles aprobados", i.exigibles_aprobados],
    ["Avance real (%)", pctCelda(i.avance_real_pct)],
    ["Avance esperado (%)", pctCelda(i.avance_esperado_pct)],
    ["Cumplimiento (%)", cumpCelda(i)],
    ["Brecha (pp)", i.brecha_pp == null ? "No disponible" : { v: i.brecha_pp, estilo: "decimal" }],
    ["Semáforo institucional", textoSemaforo(i)],
    ["Entregables vencidos", i.vencidos],
    ["Entregables observados", i.observados],
    ["Evidencias pendientes de revisión", i.en_revision],
    ...(r.revision ? [["Pendientes de revisión preliminar", r.revision.pendientes_revision_preliminar], ["Preaprobados pendientes de decisión definitiva", r.revision.pendientes_revision_definitiva]] : []),
    ["Horas programadas", { v: r.horas.programadas, estilo: "decimal" }],
    ["Horas aprobadas", { v: r.horas.aprobadas, estilo: "decimal" }],
  ];
};

const COLS_DOCENTE = (flujo) => ["Docente", "Escuela (vigente)", "Programa (vigente)", "Grupo del semestre", "Programados", "Exigibles", "Aprobados", "Exigibles aprobados", "Avance real (%)", "Avance esperado (%)", "Cumplimiento (%)", "Brecha (pp)", "Semáforo", "Vencidos", "Observados", "Pendientes de revisión", "Pendientes (sin vencer)", ...(flujo ? ["Revisión preliminar", "Decisión definitiva"] : [])];
const filaDocenteXlsx = (d, flujo) => {
  const i = d.indicadores;
  return [
    d.nombre, d.escuela?.nombre ?? "Sin escuela", d.programa?.nombre ?? "Sin programa", d.grupo?.nombre ?? "—",
    i.programados, i.exigibles, i.aprobados, i.exigibles_aprobados, pctCelda(i.avance_real_pct), pctCelda(i.avance_esperado_pct), cumpCelda(i),
    i.brecha_pp == null ? "No disponible" : { v: i.brecha_pp, estilo: "decimal" }, textoSemaforo(i), i.vencidos, i.observados, i.en_revision, i.pendientes,
    ...(flujo ? [d.revision?.pendientes_revision_preliminar ?? 0, d.revision?.pendientes_revision_definitiva ?? 0] : []),
  ];
};
const COLS_NIVEL = (flujo, etiqueta) => [etiqueta, "Docentes con grupo", "Programados", "Exigibles", "Aprobados", "Avance real (%)", "Avance esperado (%)", "Cumplimiento (%)", "Brecha (pp)", "Semáforo", "Vencidos", "Observados", "Pendientes de revisión", ...(flujo ? ["Revisión preliminar", "Decisión definitiva"] : [])];
const filaNivelXlsx = (n, flujo) => {
  const i = n.indicadores;
  return [n.nombre, n.docentes_con_grupo, i.programados, i.exigibles, i.aprobados, pctCelda(i.avance_real_pct), pctCelda(i.avance_esperado_pct), cumpCelda(i), i.brecha_pp == null ? "No disponible" : { v: i.brecha_pp, estilo: "decimal" }, textoSemaforo(i), i.vencidos, i.observados, i.en_revision, ...(flujo ? [n.revision?.pendientes_revision_preliminar ?? 0, n.revision?.pendientes_revision_definitiva ?? 0] : [])];
};
const enc = (cols) => cols.map((t) => ({ v: t, estilo: "encabezado" }));

function hojaMetas(metas) {
  return {
    nombre: "Metas institucionales",
    anchos: [26, 12, 14, 14, 14, 12, 16, 60],
    filas: [
      [{ v: "Metas institucionales por unidad (no se suman unidades distintas)", estilo: "titulo" }],
      [],
      enc(["Meta", "Unidad", "Meta total", "Avance verificable", "Pendiente", "Avance (%)", "Verificación", "Nota"]),
      ...metas.map((m) => [
        m.nombre, m.unidad, { v: m.meta_total, estilo: "decimal" },
        m.disponible ? { v: m.valor_total, estilo: "decimal" } : "Avance no disponible",
        m.disponible ? { v: m.pendiente_total, estilo: "decimal" } : "—",
        m.disponible ? pctCelda(m.porcentaje) : "—",
        m.verificacion === "registrado" ? "Registrado (no validado)" : m.verificacion === "aprobado" ? "Aprobado" : "Sin fuente verificable",
        m.motivo ?? (m.verificacion === "registrado" ? LIMITACIONES.iniciativas_registradas : m.verificacion === "aprobado" ? LIMITACIONES.horas : ""),
      ]),
    ],
  };
}

function hojaEvolucion(evolucion) {
  const fiable = (p) => (p.futuro ? "Periodo futuro" : p.fiable === false ? "No reconstruible" : "Sí");
  return {
    nombre: "Evolución",
    anchos: [14, 12, 12, 12, 16, 18, 14, 18],
    filas: [
      [{ v: "Comportamiento acumulado: avance real (aprobados) frente al esperado", estilo: "titulo" }],
      [{ v: evolucion.motivo ?? "Serie reconstruida con fechas reales de aprobación.", estilo: "nota" }],
      [],
      [{ v: "Semanal", estilo: "subtitulo" }],
      enc(["Semana", "Desde", "Hasta", "Corte", "Avance real (%)", "Avance esperado (%)", "Brecha (pp)", "Fiable"]),
      ...evolucion.semanal.map((p) => [
        `S${p.semana}${p.parcial ? " (parcial)" : ""}`, p.desde, p.hasta ?? p.corte, p.corte,
        p.futuro ? "—" : p.fiable === false ? "No reconstruible" : pctCelda(p.real_pct), pctCelda(p.esperado_pct),
        p.futuro || p.fiable === false ? "—" : p.brecha_pp == null ? "—" : { v: p.brecha_pp, estilo: "decimal" }, fiable(p),
      ]),
      [],
      [{ v: "Mensual", estilo: "subtitulo" }],
      enc(["Mes", "Desde", "Hasta", "Corte", "Avance real (%)", "Avance esperado (%)", "Brecha (pp)", "Fiable"]),
      ...evolucion.mensual.map((p) => [
        `${etiquetaMes(p.clave)}${p.parcial ? " (parcial)" : ""}`, p.desde, p.hasta, p.corte,
        p.futuro ? "—" : p.fiable === false ? "No reconstruible" : pctCelda(p.real_pct), pctCelda(p.esperado_pct),
        p.futuro || p.fiable === false ? "—" : p.brecha_pp == null ? "—" : { v: p.brecha_pp, estilo: "decimal" }, fiable(p),
      ]),
    ],
  };
}

function hojaNotas(extra = []) {
  return {
    nombre: "Metodología y notas",
    anchos: [28, 110],
    filas: [
      [{ v: "Metodología y limitaciones", estilo: "titulo" }],
      [],
      ...[
        ["Cumplimiento", "Exigibles aprobados ÷ exigibles (entregables con fecha límite hasta el corte). Semáforo: En regla ≥ 80 %, En riesgo ≥ 50 %, Crítico < 50 %. Sin exigibles: «No aplica»."],
        ["Avance real", "Entregables aprobados ÷ programados del semestre. Enviar no es aprobar."],
        ["Avance esperado", "Entregables exigibles ÷ programados del semestre. Brecha = real − esperado (puntos porcentuales)."],
        ...Object.entries(LIMITACIONES).map(([k, v]) => [k.replaceAll("_", " "), v]),
        ...extra,
      ].map(([a, b]) => [{ v: a, estilo: "encabezado" }, { v: b, estilo: "nota" }]),
    ],
  };
}

// ───────── Excel ─────────
function xlsxConsolidado(nivel, datos, ctx) {
  const flujo = datos.contexto.flujo_preaprobacion;
  const nombreNivel = nivel === "escuela" ? datos.seleccion.escuela : nivel === "programa" ? datos.seleccion.programa : null;
  const hojas = [
    {
      nombre: "Resumen",
      anchos: [44, 70],
      filas: [
        [{ v: TITULOS[nivel] + (nombreNivel ? ` · ${nombreNivel}` : ""), estilo: "titulo" }],
        [{ v: datos.contexto.clasificacion.aviso, estilo: "nota" }],
        [],
        ...cabecera(nivel, datos, { ...ctx, nombreNivel }),
        [],
        enc(["Indicador", "Valor"]),
        ...filasIndicadores(datos.resumen),
      ],
    },
  ];
  if (nivel === "institucional") hojas.push({ nombre: "Escuelas", anchos: [34, 12, 12, 12, 12, 14, 16, 14, 12, 14, 10, 12, 16], filas: [enc(COLS_NIVEL(flujo, "Escuela")), ...datos.escuelas.map((e) => filaNivelXlsx(e, flujo))] });
  if (nivel === "institucional" || nivel === "escuela") hojas.push({ nombre: "Programas", anchos: [34, 12, 12, 12, 12, 14, 16, 14, 12, 14, 10, 12, 16], filas: [enc(COLS_NIVEL(flujo, "Programa")), ...datos.programas.map((e) => filaNivelXlsx(e, flujo))] });
  hojas.push({
    nombre: "Docentes",
    anchos: [30, 26, 26, 22, 11, 10, 10, 12, 13, 15, 14, 11, 12, 10, 11, 14, 14, 14, 14],
    filas: [
      enc(COLS_DOCENTE(flujo)),
      ...datos.docentes.map((d) => filaDocenteXlsx(d, flujo)),
      ...(datos.docentes_sin_grupo.length ? [[], [{ v: "Docentes activos sin grupo asignado en el semestre", estilo: "subtitulo" }], ...datos.docentes_sin_grupo.map((d) => [d.nombre, d.escuela?.nombre ?? "Sin escuela", d.programa?.nombre ?? "Sin programa", "Sin grupo"])] : []),
    ],
  });
  hojas.push(hojaMetas(datos.metas), hojaEvolucion(datos.evolucion), hojaNotas());
  return hojas;
}

function xlsxSemanal(datos, ctx) {
  const c = datos.consolidado;
  const mov = (m, k) => (m == null ? "—" : m[k] == null ? "No reconstruible" : m[k]);
  const ac = (a, k) => (a == null ? "—" : a[k] == null ? (a.fiable === false ? "No reconstruible" : "No disponible") : { v: a[k], estilo: "decimal" });
  const vari = (v) => (v?.disponible ? (v.real_pp == null ? "—" : { v: v.real_pp, estilo: "decimal" }) : "No verificable");
  return [
    {
      nombre: "Resumen",
      anchos: [46, 60],
      filas: [
        [{ v: `${TITULOS.semanal} · Semana ${datos.semana}`, estilo: "titulo" }],
        [{ v: datos.definiciones.movimiento, estilo: "nota" }],
        [],
        ...cabecera("semanal", datos, ctx),
        ["Semana consultada", `S${datos.semana}: ${c.desde} a ${c.hasta}${c.parcial ? " (parcial)" : ""}${c.en_curso ? " · en curso" : ""}`],
        [],
        enc(["Acumulado al corte de la semana", "Valor"]),
        ["Docentes", c.docentes],
        ["Avance real acumulado (%)", ac(c.acumulado, "avance_real_pct")],
        ["Avance esperado acumulado (%)", ac(c.acumulado, "avance_esperado_pct")],
        ["Cumplimiento de exigibles (%)", ac(c.acumulado, "cumplimiento_pct")],
        ["Brecha (pp)", ac(c.acumulado, "brecha_pp")],
        ["Variación del avance real frente a la semana anterior (pp)", vari(c.variacion)],
        [],
        enc(["Movimiento de la semana", "Valor"]),
        ["Aprobados durante la semana", mov(c.movimiento, "aprobados")],
        ["Reportados durante la semana (primer envío)", mov(c.movimiento, "reportados_primer_envio")],
        ["Programados en la semana", mov(c.movimiento, "programados_semana")],
        [],
        enc(["Estado al día de hoy", "Valor"]),
        ["Observados", c.estado_actual.observados],
        ["Pendientes de revisión", c.estado_actual.pendientes_revision],
        ["Pendientes de acción del docente", c.estado_actual.pendientes_accion_docente],
        ["Vencidos", c.estado_actual.vencidos],
      ],
    },
    {
      nombre: "Docentes",
      anchos: [30, 24, 24, 20, 14, 16, 14, 11, 16, 14, 16, 12, 14, 16, 10],
      filas: [
        enc(["Docente", "Escuela (vigente)", "Programa (vigente)", "Grupo", "Avance real acum. (%)", "Avance esperado acum. (%)", "Cumplimiento (%)", "Brecha (pp)", "Variación real (pp)", "Aprobados en la semana", "Reportados en la semana", "Observados (hoy)", "Pend. revisión (hoy)", "Pend. acción docente (hoy)", "Vencidos (hoy)"]),
        ...datos.docentes.map((d) => [
          d.nombre, d.escuela?.nombre ?? "Sin escuela", d.programa?.nombre ?? "Sin programa", d.grupo?.nombre ?? "—",
          ac(d.acumulado, "avance_real_pct"), ac(d.acumulado, "avance_esperado_pct"), ac(d.acumulado, "cumplimiento_pct"), ac(d.acumulado, "brecha_pp"), vari(d.variacion),
          mov(d.movimiento, "aprobados"), mov(d.movimiento, "reportados_primer_envio"),
          d.estado_actual.observados, d.estado_actual.pendientes_revision, d.estado_actual.pendientes_accion_docente, d.estado_actual.vencidos,
        ]),
      ],
    },
    hojaNotas([["Acumulado", datos.definiciones.acumulado], ["Movimiento", datos.definiciones.movimiento]]),
  ];
}

function xlsxDocente(datos, ctx) {
  const i = datos.indicadores;
  const d = datos.docente;
  const lista = (titulo, l) => [[{ v: `${titulo} (${l.total})`, estilo: "subtitulo" }], ...l.items.map((x) => [x.entregable ?? "—", x.fecha_fin ?? "Sin fecha", x.estado ?? "—"]), []];
  return [
    {
      nombre: "Resumen",
      anchos: [40, 60],
      filas: [
        [{ v: `${TITULOS.docente} · ${d?.nombre ?? ""}`, estilo: "titulo" }],
        [{ v: "Mismos resultados que el docente ve en su panel para el mismo semestre y fecha de corte.", estilo: "nota" }],
        [],
        ["Docente", d?.nombre ?? "—"],
        ["Escuela (vigente)", d?.escuela?.nombre ?? "Sin escuela"],
        ["Programa (vigente)", d?.programa?.nombre ?? "Sin programa"],
        ["Grupo del semestre", datos.contexto.grupo?.nombre ?? "Sin grupo en el semestre"],
        ...cabecera("docente", datos, ctx).slice(2),
        [],
        enc(["Indicador", "Valor"]),
        ["Cumplimiento (%)", cumpCelda(i)],
        ["Semáforo", textoSemaforo(i)],
        ["Exigibles aprobados / exigibles", `${i.exigibles_aprobados} de ${i.exigibles}`],
        ["Avance real (%)", pctCelda(i.avance_real_pct)],
        ["Avance esperado (%)", pctCelda(i.avance_esperado_pct)],
        ["Brecha (pp)", i.brecha_pp == null ? "No disponible" : { v: i.brecha_pp, estilo: "decimal" }],
        ["Entregables aprobados", i.aprobados],
        ["Entregables observados", i.observados],
        ["Entregables vencidos", i.vencidos],
        ["Pendientes de envío (sin vencer)", i.pendientes],
        ["Evidencias pendientes de revisión", i.en_revision],
        ...(datos.complementarios.preaprobacion ? [["Pendientes de revisión preliminar", datos.complementarios.preaprobacion.pendientes_revision_preliminar ?? 0], ["Preaprobados pendientes de decisión", datos.complementarios.preaprobacion.pendientes_decision_definitiva ?? 0]] : []),
        ["Horas aprobadas / programadas", `${nf.format(datos.complementarios.horas.aprobadas)} de ${nf.format(datos.complementarios.horas.programadas)} h`],
      ],
    },
    {
      nombre: "Indicadores asignados",
      anchos: [28, 16, 20, 16, 12, 18, 70],
      filas: [
        enc(["Meta", "Meta asignada", "Avance verificable", "Pendiente", "Avance (%)", "Verificación", "Fuente o motivo"]),
        ...(datos.metas.items ?? []).filter((m) => m.asignada).map((m) => [
          m.nombre, cantidad(m.meta, m.unidad), m.avance.disponible ? cantidad(m.valor_alcanzado, m.unidad) : "Avance no disponible",
          m.pendiente == null ? "—" : cantidad(m.pendiente, m.unidad), m.porcentaje_avance == null ? "—" : pctCelda(m.porcentaje_avance),
          m.avance.verificacion === "registrado" ? "Registrado (no validado)" : m.avance.verificacion === "aprobado" ? "Aprobado" : "Sin fuente verificable",
          m.avance.disponible ? m.avance.fuente : m.avance.motivo,
        ]),
        ...(datos.metas.disponible ? [] : [[datos.metas.motivo]]),
      ],
    },
    {
      nombre: "Acciones prioritarias",
      anchos: [50, 14, 18],
      filas: [
        [{ v: "Depende del docente", estilo: "titulo" }],
        ...lista("Vencidos", datos.acciones.docente.vencidos),
        ...lista("Observados por corregir", datos.acciones.docente.observados),
        ...lista("Vencen en los próximos 14 días", datos.acciones.docente.proximos),
        [{ v: "Depende de la revisión institucional", estilo: "titulo" }],
        ...Object.entries(datos.acciones.revision).flatMap(([k, l]) => lista(k.replaceAll("_", " "), l)),
      ],
    },
    hojaEvolucion(datos.evolucion),
    hojaNotas(),
  ];
}

// ───────── PDF ─────────
function pdfCabecera(doc, nivel, datos, ctx, nombreNivel) {
  const c = datos.contexto;
  doc.parrafo(`Semestre ${c.semestre ?? "—"} · corte ${fechaLarga(c.fecha_corte)} (America/Bogota) · semana académica ${c.semana_academica ?? "fuera del calendario"}`, { color: COLOR.texto, size: 9.5 });
  doc.parrafo(`Alcance: ${ctx.alcance?.global === false ? "docentes asignados al usuario (semestre activo)" : "institucional"} · Filtros: ${(datos.filtros?.descripcion ?? []).join(" · ") || "ninguno"}`, { size: 8.5, color: COLOR.texto3 });
  if (c.clasificacion?.aviso) doc.parrafo(c.clasificacion.aviso, { size: 8, color: c.historico ? COLOR.aviso : COLOR.texto3 });
  doc.espacio(4);
}

function pdfIndicadores(doc, r) {
  const i = r.indicadores;
  doc.kpis([
    { etiqueta: "Cumplimiento", valor: cumpTxt(i), nota: `${i.exigibles_aprobados} de ${i.exigibles} exigibles · ${textoSemaforo(i)}`, tono: tono(i) },
    { etiqueta: "Avance real", valor: pctTxt(i.avance_real_pct), nota: `${i.aprobados} de ${i.programados} aprobados` },
    { etiqueta: "Avance esperado", valor: pctTxt(i.avance_esperado_pct), nota: `${i.exigibles} con fecha límite al corte` },
    { etiqueta: "Brecha", valor: ppTxt(i.brecha_pp), nota: i.brecha_pp == null ? "" : i.brecha_pp < 0 ? "por debajo de lo esperado" : "al día o por encima", tono: i.brecha_pp != null && i.brecha_pp < 0 ? "alerta" : null },
    { etiqueta: "Docentes con grupo", valor: String(r.docentes_con_grupo ?? "—"), nota: r.docentes_sin_grupo != null ? `${r.docentes_sin_grupo} activos sin grupo` : "" },
    { etiqueta: "Vencidos", valor: String(i.vencidos), tono: i.vencidos ? "alerta" : null },
    { etiqueta: "Observados", valor: String(i.observados), tono: i.observados ? "aviso" : null },
    { etiqueta: "Pendientes de revisión", valor: String(i.en_revision), nota: "dependen de la revisión institucional" },
    ...(r.revision ? [
      { etiqueta: "Revisión preliminar", valor: String(r.revision.pendientes_revision_preliminar) },
      { etiqueta: "Decisión definitiva", valor: String(r.revision.pendientes_revision_definitiva), nota: "preaprobados" },
    ] : []),
  ]);
}

function pdfEvolucion(doc, evolucion, titulo = "Comportamiento semanal acumulado") {
  doc.titular(titulo, { size: 11, reserva: 200 });
  if (!evolucion.semanal.length) { doc.parrafo(evolucion.motivo ?? "No disponible."); return; }
  const corte = evolucion.semanal.findIndex((p) => p.estado === "actual");
  doc.grafico({
    etiquetas: evolucion.semanal.map((p) => `S${p.semana}`),
    series: [
      { nombre: "Avance real acumulado (aprobados)", color: COLOR.acento, valores: evolucion.semanal.map((p) => (p.futuro || p.fiable === false ? null : p.real_pct)) },
      { nombre: "Avance esperado acumulado", color: COLOR.texto2, discontinua: true, valores: evolucion.semanal.map((p) => p.esperado_pct) },
    ],
    marcaCorte: corte >= 0 ? corte : null,
    noFiables: evolucion.semanal.map((p, i) => (p.fiable === false ? i : -1)).filter((i) => i >= 0),
  });
  if (evolucion.motivo) doc.parrafo(evolucion.motivo, { size: 8, color: COLOR.texto3 });
  doc.titular("Comportamiento mensual acumulado", { size: 11 });
  doc.tabla(
    [{ titulo: "Mes", ancho: 2 }, { titulo: "Corte", ancho: 2 }, { titulo: "Avance real", ancho: 2, alinear: "derecha" }, { titulo: "Avance esperado", ancho: 2, alinear: "derecha" }, { titulo: "Brecha", ancho: 2, alinear: "derecha" }],
    evolucion.mensual.map((p) => [
      `${etiquetaMes(p.clave)}${p.parcial ? " (parcial)" : ""}`, p.futuro ? "Futuro" : p.corte,
      p.futuro ? "—" : p.fiable === false ? { t: "No reconstruible", tono: "alerta" } : pctTxt(p.real_pct, "—"), pctTxt(p.esperado_pct, "—"),
      p.futuro || p.fiable === false ? "—" : ppTxt(p.brecha_pp, "—"),
    ])
  );
}

function pdfMetas(doc, metas) {
  doc.titular("Metas institucionales (por unidad, sin mezclar)", { size: 11 });
  doc.tabla(
    [{ titulo: "Meta", ancho: 3 }, { titulo: "Meta total", ancho: 1.6, alinear: "derecha" }, { titulo: "Avance verificable", ancho: 2.2, alinear: "derecha" }, { titulo: "Pendiente", ancho: 1.6, alinear: "derecha" }, { titulo: "%", ancho: 1.2, alinear: "derecha" }, { titulo: "Verificación", ancho: 2.4 }],
    metas.map((m) => [
      m.nombre, cantidad(m.meta_total, m.unidad), m.disponible ? cantidad(m.valor_total, m.unidad) : { t: "Avance no disponible", tono: "suave" },
      m.disponible ? cantidad(m.pendiente_total, m.unidad) : "—", m.disponible ? pctTxt(m.porcentaje, "—") : "—",
      m.verificacion === "registrado" ? "Registrado (no validado)" : m.verificacion === "aprobado" ? "Aprobado" : "Sin fuente",
    ])
  );
  doc.parrafo(`${LIMITACIONES.iniciativas_registradas} ${LIMITACIONES.convenios} ${LIMITACIONES.horas} ${LIMITACIONES.metas_compartidas}`, { size: 7.5, color: COLOR.texto3 });
}

const colsNivelPdf = (etiqueta) => [{ titulo: etiqueta, ancho: 4 }, { titulo: "Docentes", ancho: 1.4, alinear: "derecha" }, { titulo: "Real", ancho: 1.4, alinear: "derecha" }, { titulo: "Esperado", ancho: 1.6, alinear: "derecha" }, { titulo: "Cumplim.", ancho: 1.6, alinear: "derecha" }, { titulo: "Brecha", ancho: 1.6, alinear: "derecha" }, { titulo: "Semáforo", ancho: 1.8 }, { titulo: "Venc.", ancho: 1.1, alinear: "derecha" }, { titulo: "Obs.", ancho: 1.1, alinear: "derecha" }, { titulo: "Revisión", ancho: 1.5, alinear: "derecha" }];
const filaNivelPdf = (n) => {
  const i = n.indicadores;
  return [n.nombre, String(n.docentes_con_grupo), pctTxt(i.avance_real_pct, "—"), pctTxt(i.avance_esperado_pct, "—"), cumpTxt(i), ppTxt(i.brecha_pp, "—"), { t: textoSemaforo(i), tono: tono(i) }, String(i.vencidos), String(i.observados), String(i.en_revision)];
};

function pdfConsolidado(nivel, datos, ctx) {
  const nombreNivel = nivel === "escuela" ? datos.seleccion.escuela : nivel === "programa" ? datos.seleccion.programa : null;
  const doc = new DocumentoPdf({ titulo: TITULOS[nivel] + (nombreNivel ? ` · ${nombreNivel}` : ""), subtitulo: "Indicadores canónicos consolidados de forma ponderada", generado: fechaHoraBogota() });
  pdfCabecera(doc, nivel, datos, ctx, nombreNivel);
  pdfIndicadores(doc, datos.resumen);
  doc.titular("Distribución del cumplimiento por docente", { size: 11 });
  const dist = Object.fromEntries(datos.resumen.distribucion_semaforo.map((x) => [x.semaforo, x.docentes]));
  doc.barraApilada([
    { etiqueta: "En regla", valor: dist.verde ?? 0, color: COLOR.ok },
    { etiqueta: "En riesgo", valor: dist.amarillo ?? 0, color: COLOR.aviso },
    { etiqueta: "Crítico", valor: dist.rojo ?? 0, color: COLOR.alerta },
    { etiqueta: "No aplica", valor: dist.no_aplica ?? 0, color: COLOR.linea },
  ]);
  if (datos.alertas.length) {
    doc.titular("Alertas operativas", { size: 11 });
    for (const a of datos.alertas) doc.parrafo(`• ${a.texto}`, { size: 8.5, color: a.tono === "alerta" ? COLOR.alerta : a.tono === "aviso" ? COLOR.aviso : COLOR.texto2 });
  }
  if (nivel === "institucional" && datos.escuelas.length) { doc.titular("Comparativo de escuelas", { size: 11 }); doc.tabla(colsNivelPdf("Escuela"), datos.escuelas.map(filaNivelPdf)); }
  if ((nivel === "institucional" || nivel === "escuela") && datos.programas.length) { doc.titular("Comparativo de programas", { size: 11 }); doc.tabla(colsNivelPdf("Programa"), datos.programas.map(filaNivelPdf)); }
  pdfEvolucion(doc, datos.evolucion);
  pdfMetas(doc, datos.metas);
  doc.titular(`Docentes (${datos.docentes.length})`, { size: 11 });
  if (datos.docentes.length) doc.tabla(colsNivelPdf("Docente").map((c, k) => (k === 1 ? { ...c, titulo: "Exig. aprob." } : c)), datos.docentes.map((d) => { const f = filaNivelPdf(d); f[1] = `${d.indicadores.exigibles_aprobados}/${d.indicadores.exigibles}`; return f; }));
  else doc.parrafo("No hay docentes con grupo asignado en la selección.");
  if (datos.docentes_sin_grupo.length) doc.parrafo(`Docentes activos sin grupo asignado en el semestre: ${datos.docentes_sin_grupo.length}.`, { size: 8.5 });
  doc.titular("Metodología y disponibilidad de datos", { size: 11 });
  for (const t of [LIMITACIONES.consolidado, LIMITACIONES.historico, datos.contexto.clasificacion.aviso, LIMITACIONES.semaforo_metas]) doc.parrafo(`• ${t}`, { size: 8, color: COLOR.texto3 });
  return doc.finalizar();
}

function pdfSemanal(datos, ctx) {
  const c = datos.consolidado;
  const doc = new DocumentoPdf({ titulo: `${TITULOS.semanal} · Semana ${datos.semana}`, subtitulo: `S${datos.semana}: ${c.desde} a ${c.hasta}${c.parcial ? " (parcial)" : ""}${c.en_curso ? " · en curso" : ""}`, generado: fechaHoraBogota() });
  pdfCabecera(doc, "semanal", datos, ctx);
  const a = c.acumulado;
  doc.titular("Acumulado al corte de la semana", { size: 11 });
  doc.kpis([
    { etiqueta: "Cumplimiento de exigibles", valor: a?.cumplimiento_pct == null ? (a?.fiable === false ? "No reconstruible" : "No aplica") : pctTxt(a.cumplimiento_pct) },
    { etiqueta: "Avance real acumulado", valor: a?.avance_real_pct == null ? "No reconstruible" : pctTxt(a.avance_real_pct) },
    { etiqueta: "Avance esperado acumulado", valor: pctTxt(a?.avance_esperado_pct) },
    { etiqueta: "Variación real vs. semana anterior", valor: c.variacion.disponible ? ppTxt(c.variacion.real_pp, "—") : "No verificable" },
  ]);
  doc.titular("Movimiento de la semana", { size: 11 });
  doc.kpis([
    { etiqueta: "Aprobados en la semana", valor: c.movimiento?.aprobados == null ? "No reconstruible" : String(c.movimiento.aprobados) },
    { etiqueta: "Reportados (primer envío)", valor: String(c.movimiento?.reportados_primer_envio ?? "—") },
    { etiqueta: "Programados en la semana", valor: String(c.movimiento?.programados_semana ?? "—") },
    { etiqueta: "Docentes", valor: String(c.docentes) },
  ]);
  doc.parrafo(datos.definiciones.estado_actual, { size: 8, color: COLOR.texto3 });
  doc.titular(`Docentes (${datos.docentes.length})`, { size: 11 });
  doc.tabla(
    [{ titulo: "Docente", ancho: 4 }, { titulo: "Real acum.", ancho: 1.6, alinear: "derecha" }, { titulo: "Esperado", ancho: 1.6, alinear: "derecha" }, { titulo: "Cumplim.", ancho: 1.6, alinear: "derecha" }, { titulo: "Var. real", ancho: 1.5, alinear: "derecha" }, { titulo: "Aprob. sem.", ancho: 1.6, alinear: "derecha" }, { titulo: "Report. sem.", ancho: 1.7, alinear: "derecha" }, { titulo: "Obs. hoy", ancho: 1.4, alinear: "derecha" }, { titulo: "Revis. hoy", ancho: 1.5, alinear: "derecha" }],
    datos.docentes.map((d) => [
      d.nombre, d.acumulado?.avance_real_pct == null ? { t: "No rec.", tono: "alerta" } : pctTxt(d.acumulado.avance_real_pct), pctTxt(d.acumulado?.avance_esperado_pct, "—"),
      d.acumulado?.cumplimiento_pct == null ? (d.acumulado?.fiable === false ? { t: "No rec.", tono: "alerta" } : "No aplica") : pctTxt(d.acumulado.cumplimiento_pct),
      d.variacion.disponible ? ppTxt(d.variacion.real_pp, "—") : "—", d.movimiento?.aprobados == null ? { t: "No rec.", tono: "alerta" } : String(d.movimiento.aprobados),
      String(d.movimiento?.reportados_primer_envio ?? "—"), String(d.estado_actual.observados), String(d.estado_actual.pendientes_revision),
    ])
  );
  doc.titular("Metodología", { size: 11 });
  for (const t of [datos.definiciones.acumulado, datos.definiciones.movimiento, datos.definiciones.no_reconstruible, datos.contexto.clasificacion.aviso]) doc.parrafo(`• ${t}`, { size: 8, color: COLOR.texto3 });
  return doc.finalizar();
}

function pdfDocente(datos, ctx) {
  const d = datos.docente;
  const i = datos.indicadores;
  const doc = new DocumentoPdf({ titulo: `${TITULOS.docente} · ${d?.nombre ?? ""}`, subtitulo: `${d?.escuela?.nombre ?? "Sin escuela"} · ${d?.programa?.nombre ?? "Sin programa"} · ${datos.contexto.grupo?.nombre ?? "Sin grupo en el semestre"}`, generado: fechaHoraBogota() });
  pdfCabecera(doc, "docente", { ...datos, filtros: { descripcion: [] }, contexto: { ...datos.contexto, clasificacion: { aviso: "Escuela y programa vigentes (no se versionan). Mismos resultados que el docente ve en su panel." } } }, ctx);
  pdfIndicadores(doc, { indicadores: { ...i, en_revision: i.en_revision }, docentes_con_grupo: datos.contexto.grupo ? 1 : 0, docentes_sin_grupo: null, revision: datos.complementarios.preaprobacion ? { pendientes_revision_preliminar: datos.complementarios.preaprobacion.pendientes_revision_preliminar ?? 0, pendientes_revision_definitiva: datos.complementarios.preaprobacion.pendientes_decision_definitiva ?? 0 } : null });
  doc.titular("Indicadores institucionales asignados", { size: 11 });
  const metas = (datos.metas.items ?? []).filter((m) => m.asignada);
  if (metas.length) {
    doc.tabla(
      [{ titulo: "Meta", ancho: 3 }, { titulo: "Meta asignada", ancho: 2, alinear: "derecha" }, { titulo: "Avance verificable", ancho: 2.6, alinear: "derecha" }, { titulo: "Pendiente", ancho: 1.8, alinear: "derecha" }, { titulo: "%", ancho: 1.2, alinear: "derecha" }, { titulo: "Verificación", ancho: 2.4 }],
      metas.map((m) => [m.nombre, cantidad(m.meta, m.unidad), m.avance.disponible ? cantidad(m.valor_alcanzado, m.unidad) : { t: "Avance no disponible", tono: "suave" }, m.pendiente == null ? "—" : cantidad(m.pendiente, m.unidad), m.porcentaje_avance == null ? "—" : pctTxt(m.porcentaje_avance), m.avance.verificacion === "registrado" ? "Registrado (no validado)" : m.avance.verificacion === "aprobado" ? "Aprobado" : "Sin fuente"])
    );
  } else doc.parrafo(datos.metas.motivo ?? "El grupo no tiene metas institucionales asignadas.");
  doc.titular("Acciones prioritarias", { size: 11 });
  const acc = datos.acciones;
  doc.parrafo(`Del docente: ${acc.docente.vencidos.total} vencidos · ${acc.docente.observados.total} observados · ${acc.docente.proximos.total} vencen en 14 días. De la revisión institucional: ${Object.values(acc.revision).reduce((s, l) => s + l.total, 0)} en espera.`, { size: 9 });
  for (const it of [...acc.docente.vencidos.items, ...acc.docente.observados.items].slice(0, 10)) doc.parrafo(`• ${it.entregable} — límite ${it.fecha_fin ?? "sin fecha"}`, { size: 8.5, sangria: 6 });
  pdfEvolucion(doc, datos.evolucion);
  doc.titular("Notas", { size: 11 });
  for (const t of [LIMITACIONES.iniciativas_registradas, LIMITACIONES.convenios, LIMITACIONES.horas, LIMITACIONES.metas_versiones, LIMITACIONES.historico]) doc.parrafo(`• ${t}`, { size: 8, color: COLOR.texto3 });
  return doc.finalizar();
}

// ───────── Punto de entrada ─────────
export async function exportarReporte(db, query = {}, { alcance = { global: true }, flujo = false, semestreActivo, usuario = null } = {}) {
  const formato = String(query.formato ?? "").trim().toLowerCase();
  const nivel = String(query.nivel ?? "").trim().toLowerCase();
  if (!FORMATOS[formato]) throw new ErrorNegocio(400, "FORMATO_INVALIDO", "El formato debe ser xlsx o pdf.");
  if (!NIVELES.includes(nivel)) throw new ErrorNegocio(400, "NIVEL_INVALIDO", `El nivel debe ser uno de: ${NIVELES.join(", ")}.`);
  const { formato: _f, nivel: _n, ...q } = query;
  if (nivel === "escuela" && !q.escuela_id) throw new ErrorNegocio(400, "FILTRO_REQUERIDO", "El reporte por escuela requiere escuela_id.");
  if (nivel === "programa" && !q.programa_id) throw new ErrorNegocio(400, "FILTRO_REQUERIDO", "El reporte por programa requiere programa_id.");
  if (nivel === "docente" && !q.docente_id) throw new ErrorNegocio(400, "FILTRO_REQUERIDO", "El reporte individual requiere docente_id.");
  const ctx = { alcance, usuario };
  const { ext, tipo } = FORMATOS[formato];
  if (nivel === "docente") {
    const id = Number(q.docente_id);
    if (!Number.isInteger(id) || id <= 0) throw new ErrorNegocio(400, "FILTRO_INVALIDO", "docente_id no es válido.");
    const datos = await desempenoAdminDocente(db, id, { query: q, alcance, semestreActivo, flujo });
    if (!datos) throw new ErrorNegocio(404, "DOCENTE_NO_ENCONTRADO", "Docente no encontrado.");
    const contenido = formato === "xlsx" ? crearLibro(xlsxDocente(datos, ctx), { titulo: TITULOS.docente }) : pdfDocente(datos, ctx);
    return { tipo, nombre: nombreArchivo("docente", datos.contexto, ext, String(id)), contenido };
  }
  if (nivel === "semanal") {
    const datos = await consultarSemanal(db, q, { alcance, flujo, semestreActivo });
    const contenido = formato === "xlsx" ? crearLibro(xlsxSemanal(datos, ctx), { titulo: TITULOS.semanal }) : pdfSemanal(datos, ctx);
    return { tipo, nombre: nombreArchivo("semanal", datos.contexto, ext, `s${datos.semana}`), contenido };
  }
  leerFiltrosReporte(q); // valida los filtros (400) antes de comprobar la existencia de la escuela o el programa
  // Escuela o programa inexistente: 404 (para todos los perfiles; los perfiles con alcance ya reciben 404 si no tienen docentes allí).
  if (nivel === "escuela" && String(q.escuela_id).toLowerCase() !== "sin") {
    const r = await db.query(`SELECT 1 FROM escuelas WHERE id = $1`, [Number(q.escuela_id) || 0]);
    if (!r.rowCount) throw new ErrorNegocio(404, "ESCUELA_NO_ENCONTRADA", "La escuela no existe.");
  }
  if (nivel === "programa") {
    const r = await db.query(`SELECT 1 FROM programas WHERE id = $1`, [Number(q.programa_id) || 0]);
    if (!r.rowCount) throw new ErrorNegocio(404, "PROGRAMA_NO_ENCONTRADO", "El programa no existe.");
  }
  const datos = await consultarReporte(db, q, { alcance, flujo, semestreActivo });
  const contenido = formato === "xlsx" ? crearLibro(xlsxConsolidado(nivel, datos, ctx), { titulo: TITULOS[nivel] }) : pdfConsolidado(nivel, datos, ctx);
  const extra = nivel === "escuela" ? `e${q.escuela_id}` : nivel === "programa" ? `p${q.programa_id}` : "";
  return { tipo, nombre: nombreArchivo(nivel, datos.contexto, ext, extra), contenido };
}
