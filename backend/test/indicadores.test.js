// Fase 2 · Motor canónico de indicadores (services/indicadores.js) y su uso desde matrizService. Sin base de datos ni red: datos sintéticos.
// Casos de docs/INDICADORES_CANONICOS.md §6 (1–7, 9–11, 13–15, 18–20). Los casos 8, 12, 16 y 17 se cubren con base local en
// test/integration/indicadores-canonicos.integration.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import {
  CAMPOS_CONTEO, SEMAFORO_UMBRALES, aplicabilidadDe, consolidar, contarClasificaciones, indicadoresDesdeConteos, pctONull, semaforoCumplimiento,
  semaforoHistorico, sumarConteos,
} from "../src/services/indicadores.js";
import {
  LIMITACION_HISTORICA, avanceAcumulado, buildMatrixStats, calcularMetricas, categoriaSlug, conteosDe, contextoCorte, evolucionAcumulada, fechaBogota,
  mapMatrixRows, metricasConNulos, normalizarCalendario, resumenParaApi, semanaActual,
} from "../src/services/matrizService.js";

// Semestre sintético de 16 semanas: 2026-02-02 (lunes) … 2026-05-24.
const cal = normalizarCalendario({ codigo: "2099A", fecha_inicio: "2026-02-02", fecha_fin: "2026-05-24", numero_semanas: 16 });
const HOY = "2026-03-04"; // miércoles de la semana 5 (02-mar … 08-mar)

let seq = 0;
/** Ítem de matriz clasificado a la fecha `hoy` (como lo entrega loadMatrixForDocentes). */
function item(fechaFin, { estado = null, hoy = HOY, ...extra } = {}) {
  seq += 1;
  const conEntregable = estado != null;
  const row = {
    id: seq, numero: seq, categoria_raw: "Proyecto", fase_raw: "Ejecución", mes: "marzo", semana_numero: extra.semana_numero ?? 5,
    entregable: `E${seq}`, fecha_inicio_calculada: fechaFin, fecha_fin_calculada: fechaFin, horas: 2,
    entregable_id: conEntregable ? 1000 + seq : null,
    completado: estado === "enviado" || estado === "aprobado",
    estado_revision: estado === "enviado" ? "enviado" : estado,
    url_evidencia: conEntregable ? "https://drive.google.com/x" : null,
    ...extra,
  };
  return mapMatrixRows([row], [], categoriaSlug, { hoy })[0];
}
const ind = (items, hoy = HOY) => calcularMetricas(items, hoy, contextoCorte(cal, hoy)).indicadores;

// ─────────── 1. Docente sin entregables ───────────
test("1. sin entregables: todo null, aplicabilidad «sin_entregables», nunca 0 % ni 100 %", () => {
  const i = ind([]);
  assert.equal(i.aplicabilidad, "sin_entregables");
  assert.equal(i.semaforo, "sin_entregables");
  for (const k of ["avance_real_pct", "avance_esperado_pct", "cumplimiento_pct", "brecha_pp", "avance_reportado_pct"]) assert.equal(i[k], null, k);
  assert.equal(calcularMetricas([], HOY).semaforo, "sin_datos", "vocabulario histórico conservado");
  const conNulos = metricasConNulos([], HOY);
  assert.equal(conNulos.pct_aprobado, null);
});

// ─────────── 2. Programados, ninguno exigible ───────────
test("2. programados pero ninguno exigible: cumplimiento null y «no_aplica» (no es crítico ni 100 %)", () => {
  const i = ind([item("2026-04-10"), item("2026-05-01")]);
  assert.equal(i.programados, 2);
  assert.equal(i.exigibles, 0);
  assert.equal(i.aplicabilidad, "no_aplica");
  assert.equal(i.semaforo, "no_aplica");
  assert.equal(i.cumplimiento_pct, null);
  assert.equal(i.avance_esperado_pct, 0, "esperado 0 de 2: un 0 % legítimo (hay denominador)");
  assert.equal(i.avance_real_pct, 0);
  assert.equal(resumenParaApi(calcularMetricas([item("2026-04-10")], HOY)).cumplimiento_esperado, null, "antes devolvía 100");
});

// ─────────── 3. Todos aprobados ───────────
test("3. todos aprobados: real = esperado = cumplimiento = 100 y verde", () => {
  const i = ind([item("2026-02-10", { estado: "aprobado" }), item("2026-03-01", { estado: "aprobado" })]);
  assert.deepEqual([i.avance_real_pct, i.avance_esperado_pct, i.cumplimiento_pct, i.brecha_pp, i.semaforo], [100, 100, 100, 0, "verde"]);
});

// ─────────── 4. Enviados sin aprobar ───────────
test("4. enviados sin aprobar: cuentan como reportados y en revisión, NO como avance real ni cumplimiento", () => {
  const i = ind([item("2026-02-10", { estado: "enviado" }), item("2026-03-01", { estado: "enviado" })]);
  assert.equal(i.reportados, 2);
  assert.equal(i.en_revision, 2);
  assert.equal(i.avance_reportado_pct, 100);
  assert.equal(i.avance_real_pct, 0);
  assert.equal(i.cumplimiento_pct, 0);
  assert.equal(i.semaforo, "rojo", "todo enviado y nada aprobado: crítico (antes, con el semáforo sobre lo reportado, era verde)");
});

// ─────────── 5. Observados ───────────
test("5. observados: no son reportados ni aprobados; quedan como pendientes (o vencidos si pasó la fecha)", () => {
  const futuro = item("2026-03-20", { estado: "observado" });
  const pasado = item("2026-02-20", { estado: "observado" });
  const i = ind([futuro, pasado]);
  assert.equal(i.observados, 2);
  assert.equal(i.reportados, 0);
  assert.equal(i.pendientes, 1);
  assert.equal(i.vencidos, 1);
});

// ─────────── 6. Vencidos y partición sin duplicados ───────────
test("6. vencidos: fecha límite anterior a la de corte sin aprobación ni envío; partición aprobados+en revisión+pendientes+vencidos = programados", () => {
  const items = [
    item("2026-02-10"), item("2026-02-11", { estado: "borrador" }), item("2026-02-12", { estado: "observado" }), // 3 vencidos
    item("2026-02-13", { estado: "enviado" }), item("2026-02-14", { estado: "aprobado" }), item("2026-03-20"),
  ];
  const i = ind(items);
  assert.equal(i.vencidos, 3);
  assert.equal(i.aprobados + i.en_revision + i.pendientes + i.vencidos, i.programados);
  assert.equal(item("2026-03-04").clasificacion.vencido, false, "el día de vencimiento es exigible pero aún no vencido");
  assert.equal(item("2026-03-04").clasificacion.exigible, true);
});

// ─────────── 7 y 15. Aprobación anticipada; avance real ≠ cumplimiento ───────────
test("7/15. aprobación anticipada: sube el avance real pero no distorsiona el cumplimiento de lo exigible", () => {
  const base = [item("2026-02-10", { estado: "aprobado" }), item("2026-02-20"), item("2026-04-30"), item("2026-05-10")];
  const antes = ind(base);
  const conAnticipada = ind([...base.slice(0, 3), item("2026-05-10", { estado: "aprobado" })]);
  assert.equal(antes.avance_real_pct, 25);
  assert.equal(conAnticipada.avance_real_pct, 50, "la aprobación futura suma al avance real");
  assert.equal(antes.cumplimiento_pct, 50);
  assert.equal(conAnticipada.cumplimiento_pct, 50, "el cumplimiento solo mira lo exigible: el numerador es subconjunto del denominador");
  assert.ok(conAnticipada.exigibles_aprobados <= conAnticipada.exigibles);
  assert.equal(conAnticipada.brecha_pp, 0, "brecha = real 50 − esperado 50");
  assert.equal(antes.brecha_pp, -25, "brecha en puntos porcentuales (25 − 50), no variación relativa (−50 %)");
});

// ─────────── 9. Semana en curso parcialmente transcurrida ───────────
test("9. semana en curso: solo es exigible lo que vence hasta la fecha de corte, no toda la semana", () => {
  // Semana 5: 02-mar … 08-mar; corte miércoles 04-mar.
  const items = [item("2026-03-02"), item("2026-03-04"), item("2026-03-06"), item("2026-03-08")];
  const i = ind(items);
  assert.equal(i.semana_academica, 5);
  assert.equal(i.exigibles, 2);
  const serie = evolucionAcumulada(items, { calendario: cal, hoy: HOY });
  assert.equal(serie[4].corte, HOY, "corte de la semana en curso = hoy, no el domingo");
  assert.equal(serie[4].esperados_acumulados, 2);
  assert.equal(serie[5].futuro, true);
  assert.equal(serie[5].real_pct, null, "semana futura: el real no se conoce");
  // por_semana usa la MISMA serie (antes cortaba el domingo y proyectaba el estado actual a las semanas futuras).
  const st = buildMatrixStats([...items, item("2026-03-12", { semana_numero: 6 })], { hoy: HOY, calendario: cal });
  const s6 = st.por_semana.find((s) => s.semana_numero === 6);
  assert.equal(s6.futuro, true);
  assert.equal(s6.acumulado_aprobado_pct, null);
  assert.equal(s6.acumulado_reportado_pct, null);
});

// ─────────── 10 y 11. Consolidación ponderada, cargas diferentes ───────────
test("10/11. consolidado ponderado: A 1 de 2 y B 9 de 10 → 10 de 12 = 83,3 % (no 70 %)", () => {
  const a = [item("2026-02-10", { estado: "aprobado" }), item("2026-02-11")];
  const b = [...Array(9)].map(() => item("2026-02-12", { estado: "aprobado" })).concat(item("2026-02-13"));
  const ma = calcularMetricas(a, HOY);
  const mb = calcularMetricas(b, HOY);
  assert.equal(ma.indicadores.avance_real_pct, 50);
  assert.equal(mb.indicadores.avance_real_pct, 90);
  const c = consolidar([conteosDe(ma), conteosDe(mb)]);
  assert.equal(c.aprobados, 10);
  assert.equal(c.programados, 12);
  assert.equal(c.avance_real_pct, 83.3);
  assert.notEqual(c.avance_real_pct, 70, "promedio simple de porcentajes: incorrecto");
  assert.equal(c.cumplimiento_pct, 83.3);
  // El consolidado es idéntico a calcular sobre la unión de los ítems (misma regla para docente, grupo, programa, escuela…).
  assert.deepEqual(consolidar([conteosDe(ma), conteosDe(mb)], { fecha_corte: HOY }), calcularMetricas([...a, ...b], HOY).indicadores);
  // Los conteos originales quedan disponibles para auditoría.
  assert.deepEqual(Object.keys(sumarConteos([conteosDe(ma)])).sort(), [...CAMPOS_CONTEO].sort());
});

// ─────────── 13. Inicio y cierre de semestre ───────────
test("13. inicio y cierre de semestre", () => {
  const items = [item("2026-02-02"), item("2026-05-24")];
  const antesDeIniciar = "2026-01-30";
  const reclasif = (hoy) => items.map((it) => item(it.fecha_fin, { hoy }));
  const pre = ind(reclasif(antesDeIniciar), antesDeIniciar);
  assert.equal(semanaActual(cal, antesDeIniciar).estado, "sin_iniciar");
  assert.equal(pre.semana_academica, null);
  assert.equal(pre.aplicabilidad, "no_aplica");
  const primerDia = ind(reclasif("2026-02-02"), "2026-02-02");
  assert.equal(primerDia.semana_academica, 1);
  assert.equal(primerDia.exigibles, 1, "lo que vence el primer día ya es exigible");
  const ultimoDia = ind(reclasif("2026-05-24"), "2026-05-24");
  assert.equal(ultimoDia.semana_academica, 16);
  assert.equal(ultimoDia.exigibles, 2);
  const cerrado = ind(reclasif("2026-06-15"), "2026-06-15");
  assert.equal(semanaActual(cal, "2026-06-15").estado, "finalizado");
  assert.equal(cerrado.semana_academica, null);
  assert.equal(cerrado.avance_esperado_pct, 100);
});

// ─────────── 14. Zona horaria America/Bogota ───────────
test("14. fecha de corte en America/Bogota: a las 10 p. m. de Bogotá (03:00 UTC del día siguiente) sigue siendo el mismo día", () => {
  const instante = new Date("2026-03-05T03:00:00Z");
  const hoy = fechaBogota(instante);
  assert.equal(hoy, "2026-03-04");
  const vence = item("2026-03-05", { hoy });
  assert.equal(vence.clasificacion.exigible, false, "con UTC sería exigible por error");
  assert.equal(contextoCorte(cal, hoy).fecha_corte, "2026-03-04");
  assert.equal(ind([vence], hoy).zona_horaria, "America/Bogota");
});

// ─────────── 18. Compatibilidad de contratos ───────────
test("18. compatibilidad: campos históricos intactos y contrato canónico aditivo", () => {
  const m = calcularMetricas([item("2026-02-10", { estado: "aprobado" }), item("2026-02-11", { estado: "enviado" }), item("2026-04-01")], HOY);
  for (const k of ["total", "reportados", "aprobados", "enviados_pendientes_revision", "observados", "borradores", "no_iniciados", "vencidos", "exigibles",
    "exigibles_aprobados", "exigibles_reportados", "esperado", "horas_programadas", "horas_reportadas", "horas_aprobadas", "pct_reportado", "pct_aprobado",
    "pct_esperado", "brecha", "brecha_pct", "cumplimiento_exigible", "cumplimiento_reportado_exigible", "semaforo"]) assert.ok(k in m, k);
  assert.equal(m.pct_aprobado, m.indicadores.avance_real_pct);
  assert.equal(m.pct_esperado, m.indicadores.avance_esperado_pct);
  assert.equal(m.pct_reportado, m.indicadores.avance_reportado_pct);
  assert.equal(m.brecha_pct, m.indicadores.brecha_pp);
  assert.equal(m.cumplimiento_exigible, m.indicadores.cumplimiento_pct);
  assert.equal(semaforoHistorico(m.indicadores.semaforo), m.semaforo);
  const api = resumenParaApi(m);
  for (const k of ["total_entregables", "completados", "exigibles_a_fecha", "completados_exigibles", "porcentaje_semestral", "porcentaje_real",
    "porcentaje_esperado", "cumplimiento_esperado", "brecha_entregables", "brecha", "indicadores"]) assert.ok(k in api, k);
  assert.equal(m.indicadores.preaprobados, null, "reservado para REQ-06; el estado aún no existe");
});

test("semáforo: umbrales institucionales únicos y no_aplica distinto de crítico", () => {
  assert.deepEqual(SEMAFORO_UMBRALES, { verde: 80, amarillo: 50 });
  assert.equal(semaforoCumplimiento(80, "aplica"), "verde");
  assert.equal(semaforoCumplimiento(79.9, "aplica"), "amarillo");
  assert.equal(semaforoCumplimiento(50, "aplica"), "amarillo");
  assert.equal(semaforoCumplimiento(49.9, "aplica"), "rojo");
  assert.equal(semaforoCumplimiento(null, "no_aplica"), "no_aplica");
  assert.equal(semaforoCumplimiento(null, "sin_entregables"), "sin_entregables");
  assert.equal(semaforoHistorico("no_aplica"), "sin_exigibles");
  assert.equal(aplicabilidadDe({ programados: 3, exigibles: 0 }), "no_aplica");
  assert.equal(pctONull(1, 0), null);
  assert.equal(pctONull(1, 3), 33.3);
});

test("contarClasificaciones: un entregable reenviado cuenta una sola vez", () => {
  const reenviado = item("2026-02-10", { estado: "enviado", num_envios: 3 });
  const c = contarClasificaciones([reenviado.clasificacion]);
  assert.equal(c.reportados, 1);
  assert.equal(c.programados, 1);
});

// ─────────── 19. Históricos sin evidencia suficiente ───────────
test("19. histórico: un aprobado sin fecha de aprobación marca los cortes pasados como no fiables (sin inventar datos)", () => {
  const conFecha = item("2026-02-10", { estado: "aprobado", aprobado_en: new Date("2026-02-11T15:00:00Z") });
  const sinFecha = item("2026-02-12", { estado: "aprobado" }); // fila antigua: aprobado_en y revisado_en nulos
  const serie = evolucionAcumulada([conFecha, sinFecha, item("2026-03-20")], { calendario: cal, hoy: HOY });
  assert.equal(serie[1].fiable, false, "semana 2 (corte pasado): no se puede saber si ya estaba aprobado");
  assert.equal(serie[1].sin_evidencia_temporal, 1);
  assert.equal(serie[4].fiable, true, "el corte de hoy usa el estado actual: es exacto");
  assert.equal(serie[6].fiable, null, "semana futura");
  const av = avanceAcumulado([conFecha, sinFecha], { calendario: cal, hoy: HOY });
  assert.equal(av.historico.fiable, false);
  assert.equal(av.historico.aprobados_sin_fecha, 1);
  assert.equal(av.historico.limitacion, LIMITACION_HISTORICA);
  const limpio = avanceAcumulado([conFecha], { calendario: cal, hoy: HOY });
  assert.equal(limpio.historico.fiable, true);
});

// ─────────── 20. Rendimiento del consolidado ───────────
test("20. rendimiento: 1 500 docentes × 40 entregables se consolidan sin promediar y en tiempo acotado", () => {
  const plantilla = [...Array(40)].map((_, k) => item(`2026-0${2 + (k % 4)}-1${k % 9}`, { estado: k % 3 === 0 ? "aprobado" : k % 3 === 1 ? "enviado" : null }));
  const t0 = performance.now();
  const conteos = [];
  for (let d = 0; d < 1500; d += 1) conteos.push(conteosDe(calcularMetricas(plantilla, HOY)));
  const c = consolidar(conteos);
  const ms = performance.now() - t0;
  assert.equal(c.programados, 60_000);
  assert.ok(ms < 2000, `consolidar 60 000 entregables tardó ${ms.toFixed(0)} ms`);
  console.log(`# rendimiento: 1500 docentes × 40 entregables = ${ms.toFixed(0)} ms`);
});

test("contrato v1: campos mínimos exigidos por la fase 2", () => {
  const i = indicadoresDesdeConteos(contarClasificaciones([]), { semestre: "2099A", fecha_corte: HOY, semana_academica: 5 });
  for (const k of ["semestre", "fecha_corte", "semana_academica", "programados", "exigibles", "aprobados", "exigibles_aprobados", "reportados", "observados",
    "pendientes", "vencidos", "en_revision", "avance_real_pct", "avance_esperado_pct", "cumplimiento_pct", "brecha_pp", "avance_reportado_pct", "semaforo",
    "aplicabilidad", "version", "zona_horaria", "preaprobados"]) assert.ok(k in i, k);
});
