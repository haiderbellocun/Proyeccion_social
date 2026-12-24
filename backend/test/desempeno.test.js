// Fase 6 · «Mi desempeño» (composición pura de desempenoDocente.js sobre el motor canónico). Casos de docs/EXPERIENCIA_INDICADORES_DOCENTE.md.
import test from "node:test";
import assert from "node:assert/strict";
import { calcularMetricas, clasificarItem, contextoCorte, normalizarCalendario, sumarDias } from "../src/services/matrizService.js";
import { armarDesempeno, accionesPrioritarias, evolucionVerificable, tendenciaDe, DEFINICION_METAS } from "../src/services/desempenoDocente.js";
import { entregableInstitucional } from "../src/integraciones/recursos/seguimiento.js";

const cal = (codigo, fecha_inicio, fecha_fin, numero_semanas = 16) => normalizarCalendario({ codigo, fecha_inicio, fecha_fin, numero_semanas });
const C = cal("2026B", "2026-09-28", "2027-01-17"); // cruza de año; semana 16 parcial (termina un domingo dentro de la semana 16)
let seq = 0;
/**
 * Ítem de matriz sintético. estado: null (no iniciado) | borrador | enviado | observado | aprobado. aprobado_en: instante de aprobación.
 * preaprobado: con flujo activo (preaprobado_envio = num_envios).
 */
function it(calendario, { fin, estado = null, aprobado_en = null, primer_envio = null, categoria = "proyecto", horas = 2, hoy, comentario = null, preaprobado, iniciativa = null }) {
  seq += 1;
  const fecha_fin = fin == null ? null : sumarDias(calendario.fecha_inicio, fin);
  const enviado = estado === "enviado" || estado === "aprobado";
  const i = {
    id: seq, plantilla_id: seq, numero: seq, entregable: `TST Entregable ${seq}`, categoria, horas, mes: "Septiembre",
    semana_numero: fin == null ? 0 : Math.floor(fin / 7) + 1, fecha_inicio_calculada: fecha_fin, fecha_fin_calculada: fecha_fin, fecha_fin,
    entregable_id: estado ? 1000 + seq : null, estado_revision: estado === "enviado" ? null : estado, comentario_revision: comentario,
    aprobado_en: estado === "aprobado" ? aprobado_en : null, revisado_en: null,
    fecha_primer_envio: enviado ? primer_envio ?? aprobado_en ?? `${fecha_fin ?? calendario.fecha_inicio}T15:00:00.000Z` : null,
    num_envios: estado ? 1 : 0, ubicacion_periodo: fecha_fin ? "en_periodo" : "sin_fecha",
    iniciativa_id: iniciativa?.id ?? null, iniciativa_tipo: iniciativa?.tipo ?? null, iniciativa_fuente: iniciativa ? "reporte" : "inferida", iniciativa_titulo: iniciativa?.titulo ?? null,
  };
  i.clasificacion = clasificarItem(
    {
      entregable_id: i.entregable_id, completado: enviado, estado_revision: i.estado_revision ?? (estado === "enviado" ? "enviado" : null),
      url_evidencia: estado && estado !== "borrador" ? "[\"https://drive.google.com/x\"]" : null, fecha_fin, fecha_primer_envio: i.fecha_primer_envio,
      ...(preaprobado !== undefined ? { preaprobado_envio: preaprobado ? 1 : null, num_envios: 1 } : {}),
    },
    hoy
  );
  return i;
}
const GRUPO = { id: 7, nombre: "TST Grupo", semestre: "2026B", horas_totales: 20, num_proyectos: 2, num_actividades: 1, num_convenios_nuevos: 1, num_convenios_dinamizados: 0 };

test("1, 4 y 5 · el indicador principal es el del motor canónico (cumplimiento, brecha negativa y semáforo)", () => {
  const hoy = "2026-11-15"; // semana 7
  const items = [
    it(C, { fin: 6, estado: "aprobado", aprobado_en: "2026-10-05T15:00:00Z", hoy }),
    it(C, { fin: 13, estado: "observado", hoy, comentario: "Falta el acta" }),
    it(C, { fin: 20, hoy }),
    it(C, { fin: 90, hoy }),
  ];
  const d = armarDesempeno({ items, calendario: C, hoy, grupo: GRUPO });
  const canon = calcularMetricas(items, hoy, contextoCorte(C, hoy)).indicadores;
  assert.deepEqual(d.indicadores, canon);
  assert.equal(d.indicadores.cumplimiento_pct, 33.3);
  assert.equal(d.indicadores.semaforo, "rojo");
  assert.equal(d.indicadores.brecha_pp, -50);
  assert.equal(d.contexto.semestre, "2026B");
  assert.equal(d.contexto.fecha_corte, hoy);
  assert.equal(d.contexto.semana_academica, 7);
  assert.ok(d.mensajes.some((m) => m.id === "brecha" && /50 puntos porcentuales por debajo/.test(m.texto)));
  const p = d.complementarios.particion;
  assert.equal(p.aprobados + p.en_revision + p.pendientes + p.vencidos, p.programados, "partición sin duplicados");
});

test("4 · brecha positiva y mensaje «por encima»", () => {
  const hoy = "2026-10-20";
  const items = [it(C, { fin: 6, estado: "aprobado", aprobado_en: "2026-10-02T15:00:00Z", hoy }), it(C, { fin: 60, estado: "aprobado", aprobado_en: "2026-10-10T15:00:00Z", hoy })];
  const d = armarDesempeno({ items, calendario: C, hoy });
  assert.equal(d.indicadores.brecha_pp, 50);
  assert.equal(d.indicadores.semaforo, "verde");
  assert.ok(d.mensajes.some((m) => m.id === "brecha" && /por encima/.test(m.texto)));
});

test("2 · sin exigibles: no aplica (ni 100 % ni 0 %, sin semáforo verde)", () => {
  const hoy = "2026-09-30";
  const items = [it(C, { fin: 20, hoy }), it(C, { fin: 40, hoy })];
  const d = armarDesempeno({ items, calendario: C, hoy, grupo: GRUPO });
  assert.equal(d.indicadores.aplicabilidad, "no_aplica");
  assert.equal(d.indicadores.cumplimiento_pct, null);
  assert.equal(d.indicadores.semaforo, "no_aplica");
  assert.ok(d.mensajes.some((m) => m.id === "sin_exigibles" && /Todavía no tienes entregables exigibles: el cumplimiento se medirá desde el 18 de octubre de 2026/.test(m.texto)));
  assert.ok(!d.mensajes.some((m) => m.id === "tendencia" || m.id === "brecha"), "sin exigibles no hay brecha ni tendencia que comunicar");
});

test("16 · docente sin entregables: sin_entregables y mensaje informativo", () => {
  const d = armarDesempeno({ items: [], calendario: C, hoy: "2026-10-10" });
  assert.equal(d.indicadores.aplicabilidad, "sin_entregables");
  assert.equal(d.evolucion.calidad, "no_disponible");
  assert.deepEqual(d.mensajes.map((m) => m.id), ["sin_entregables"]);
});

test("6, 9 y 10 · evolución semanal verificable: futuros sin real, semana parcial y corte de hoy", () => {
  const hoy = "2026-10-14"; // semana 3
  const items = [it(C, { fin: 3, estado: "aprobado", aprobado_en: "2026-10-08T15:00:00Z", hoy }), it(C, { fin: 10, hoy })];
  const e = evolucionVerificable(items, { calendario: C, hoy });
  assert.equal(e.semanal.length, 16);
  assert.deepEqual(e.semanal.slice(0, 3).map((p) => p.real_pct), [0, 50, 50], "semana 1 sin aprobar: la aprobación llegó el 8-oct (semana 2)");
  assert.equal(e.semanal[2].corte, hoy, "la semana en curso se corta en hoy");
  assert.ok(e.semanal.slice(3).every((p) => p.futuro && p.real_pct === null && p.fiable === null));
  assert.equal(e.semanal[15].parcial, false);
  assert.equal(e.calidad, "completa");
  const corta = cal("2027A", "2027-02-03", "2027-05-20", 16); // termina un jueves: la última semana es parcial
  const e2 = evolucionVerificable([it(corta, { fin: 3, hoy: "2027-02-10" })], { calendario: corta, hoy: "2027-02-10" });
  assert.equal(e2.semanal[15].parcial, true);
});

test("7 y 11 · evolución mensual con los meses del calendario (cruza de año, orden cronológico)", () => {
  const hoy = "2026-12-24";
  const items = [it(C, { fin: 1, estado: "aprobado", aprobado_en: "2026-10-01T15:00:00Z", hoy }), it(C, { fin: 70, hoy }), it(C, { fin: 105, hoy })];
  const e = evolucionVerificable(items, { calendario: C, hoy });
  assert.deepEqual(e.mensual.map((m) => m.clave), ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01"]);
  assert.equal(e.mensual[0].real_pct, 0, "septiembre: aún sin aprobar");
  assert.equal(e.mensual[1].real_pct, 33.3);
  assert.equal(e.mensual[3].corte, hoy, "mes en curso: corte en hoy");
  assert.equal(e.mensual[4].futuro, true);
  assert.equal(e.mensual[4].real_pct, null);
});

test("8 · histórico sin información suficiente: aprobado sin fecha y reapertura marcan los cortes como no fiables (sin inventar)", () => {
  const hoy = "2026-11-20";
  const sinFecha = it(C, { fin: 6, estado: "aprobado", aprobado_en: null, hoy });
  const e = evolucionVerificable([sinFecha, it(C, { fin: 20, hoy })], { calendario: C, hoy });
  const pasados = e.semanal.filter((p) => !p.futuro && p.corte < hoy);
  assert.ok(pasados.every((p) => p.fiable === false && p.motivo_no_fiable === "aprobados_sin_fecha"));
  assert.equal(e.calidad, "parcial");
  // Con el evento de aprobación registrado, el corte sí es reconstruible.
  const ev = new Map([[sinFecha.entregable_id, { ultima_aprobacion: "2026-10-30T15:00:00.000Z", ultima_reapertura: null }]]);
  const e2 = evolucionVerificable([sinFecha], { calendario: C, hoy, eventos: ev });
  assert.equal(e2.calidad, "completa");
  assert.equal(e2.semanal[3].real_pct, 0);
  assert.equal(e2.semanal[5].real_pct, 100);
  // Reapertura: los cortes anteriores no se reconstruyen.
  const reab = it(C, { fin: 6, estado: "enviado", hoy });
  const ev3 = new Map([[reab.entregable_id, { ultima_aprobacion: "2026-10-05T15:00:00.000Z", ultima_reapertura: "2026-11-02T15:00:00.000Z" }]]);
  const e3 = evolucionVerificable([reab], { calendario: C, hoy, eventos: ev3 });
  assert.ok(e3.semanal.filter((p) => !p.futuro && p.corte < "2026-11-02").every((p) => p.fiable === false && p.motivo_no_fiable === "reapertura"));
  assert.equal(tendenciaDe(e3.semanal).disponible, true, "los dos últimos cortes son posteriores a la reapertura");
});

test("tendencia: solo con dos cortes comparables y fiables", () => {
  const hoy = "2026-10-21"; // semana 4
  const items = [it(C, { fin: 6, estado: "aprobado", aprobado_en: "2026-10-03T15:00:00Z", hoy }), it(C, { fin: 13, hoy }), it(C, { fin: 100, hoy })];
  const t = tendenciaDe(evolucionVerificable(items, { calendario: C, hoy }).semanal);
  assert.equal(t.disponible, true);
  assert.equal(t.semana_anterior, 3);
  assert.equal(t.variacion_real_pp, 0);
  assert.equal(t.tendencia, "estable");
  assert.equal(tendenciaDe([]).disponible, false);
});

test("12 y 13 · metas del grupo: proyectos y actividades con iniciativas registradas; convenios por tipo sin avance; horas aprobadas", () => {
  const hoy = "2026-11-15";
  const conv = { id: 31, tipo: "convenio", titulo: "TST Convenio" };
  const items = [
    it(C, { fin: 6, estado: "aprobado", aprobado_en: "2026-10-05T15:00:00Z", hoy, horas: 4 }),
    it(C, { fin: 13, categoria: "actividad1", hoy, horas: 3 }),
    it(C, { fin: 60, categoria: "convenio_nuevo", estado: "enviado", hoy, horas: 5, iniciativa: conv, primer_envio: "2026-11-10T15:00:00.000Z" }),
  ];
  const iniciativas = [{ id: 11, titulo: "TST P1", tipo: "proyecto", estado: "en_ejecucion", rol: "responsable" }, { id: 31, titulo: "TST Convenio", tipo: "convenio", estado: "en_ejecucion", rol: "responsable" }];
  const d = armarDesempeno({ items, calendario: C, hoy, grupo: GRUPO, iniciativas });
  const m = Object.fromEntries(d.metas.items.map((x) => [x.clave, x]));
  assert.deepEqual(Object.keys(m), DEFINICION_METAS.map((x) => x.clave));
  assert.equal(m.proyectos.meta, 2);
  assert.equal(m.proyectos.valor_alcanzado, 1);
  assert.equal(m.proyectos.pendiente, 1);
  assert.equal(m.proyectos.porcentaje_avance, 50);
  assert.equal(m.proyectos.avance.verificacion, "registrado");
  assert.equal(m.proyectos.avance.esperado.disponible, false);
  assert.equal(m.proyectos.semaforo.disponible, false);
  assert.equal(m.proyectos.linea_entregables.indicadores.aprobados, 1, "la línea mide entregables; no se confunde con proyectos");
  assert.equal(m.actividades.valor_alcanzado, 0);
  assert.equal(m.convenios_nuevos.estado, "avance_no_disponible");
  assert.equal(m.convenios_nuevos.valor_alcanzado, null);
  assert.equal(m.convenios_nuevos.porcentaje_avance, null);
  assert.equal(m.convenios_nuevos.avance.complemento.convenios_vinculados_a_entregables_de_la_linea, 1);
  assert.deepEqual(m.convenios_nuevos.detalle.iniciativas.map((p) => p.id), [31]);
  assert.equal(m.convenios_dinamizados.estado, "no_asignada");
  assert.equal(m.horas.valor_alcanzado, 4);
  assert.equal(m.horas.avance.esperado.valor, 7, "horas de exigibles: 4 + 3 (el tercero vence después del corte)");
  assert.equal(m.horas.brecha_frente_esperado, -3);
  assert.equal(m.horas.porcentaje_avance, 20);
  assert.equal(m.horas.actualizado_en, "2026-11-10T15:00:00.000Z", "último envío o aprobación de la línea");
  assert.equal(m.proyectos.actualizado_en, "2026-10-05T15:00:00Z");
});

test("15 · sin grupo en el semestre: metas no disponibles (nunca las del grupo vigente)", () => {
  const d = armarDesempeno({ items: [], calendario: C, hoy: "2026-10-10", grupo: null, contexto: { sin_matriz: true, motivo: "Sin matriz" } });
  assert.equal(d.metas.disponible, false);
  assert.equal(d.contexto.sin_matriz, true);
});

test("17, 18, 19 y 20 · acciones prioritarias: una lista por entregable y revisión separada del docente", () => {
  const hoy = "2026-11-15";
  const items = [
    it(C, { fin: 6, hoy }), // vencido no iniciado
    it(C, { fin: 13, estado: "observado", hoy, comentario: "Ajustar" }), // observado vencido → vencidos
    it(C, { fin: 60, estado: "observado", hoy }), // observado no vencido
    it(C, { fin: 50, hoy }), // próximo (vence 2026-11-17)
    it(C, { fin: null, hoy }), // sin fecha
    it(C, { fin: 20, estado: "enviado", hoy }), // en revisión
  ];
  const a = accionesPrioritarias(items, { hoy });
  assert.equal(a.docente.vencidos.total, 2);
  assert.equal(a.docente.observados.total, 1);
  assert.equal(a.docente.proximos.total, 1);
  assert.equal(a.docente.sin_fecha.total, 1);
  assert.equal(a.revision.en_revision.total, 1);
  const ids = [a.docente.vencidos, a.docente.observados, a.docente.proximos, a.docente.sin_fecha].flatMap((l) => l.items.map((x) => x.plantilla_id));
  assert.equal(new Set(ids).size, ids.length, "ningún entregable en dos listas del docente");
  assert.match(a.docente.observados.items[0].enlace, /^\/docente\/evidencias\?entregable=/);
  assert.equal(a.revision.en_revision.items[0].accion, null, "la revisión no es una acción del docente");
  const d = armarDesempeno({ items, calendario: C, hoy });
  assert.ok(d.mensajes.some((m) => m.id === "exigibles_revision" && m.responsable === "revision"));
  const ro = accionesPrioritarias(items, { hoy, soloLectura: true });
  assert.ok(ro.docente.vencidos.items.every((x) => x.enlace === null && x.accion === null), "histórico: sin acciones");
});

test("21 y 22 · preaprobación: con el flujo activo se separan revisión preliminar y decisión definitiva; apagado no aparecen", () => {
  const hoy = "2026-11-15";
  const on = [it(C, { fin: 20, estado: "enviado", hoy, preaprobado: true }), it(C, { fin: 21, estado: "enviado", hoy, preaprobado: false })];
  const d = armarDesempeno({ items: on, calendario: C, hoy, flujo: true });
  assert.deepEqual(d.complementarios.preaprobacion, { pendientes_revision_preliminar: 1, pendientes_decision_definitiva: 1 });
  assert.equal(d.acciones.revision.revision_preliminar.total, 1);
  assert.equal(d.acciones.revision.decision_definitiva.total, 1);
  assert.equal(d.indicadores.aprobados, 0, "un preaprobado no suma al avance real");
  const off = [it(C, { fin: 20, estado: "enviado", hoy }), it(C, { fin: 21, estado: "enviado", hoy })];
  const d2 = armarDesempeno({ items: off, calendario: C, hoy, flujo: false });
  assert.equal(d2.complementarios.preaprobacion, null);
  assert.equal(d2.acciones.revision.en_revision.total, 2);
  assert.equal(d2.acciones.revision.revision_preliminar, undefined);
});

test("32 · la API institucional no cambia: entregableInstitucional no expone campos de desempeño", () => {
  const hoy = "2026-11-15";
  const i = it(C, { fin: 6, estado: "aprobado", aprobado_en: "2026-10-05T15:00:00Z", hoy });
  const pub = entregableInstitucional({ id: 7, grupo_id: 3, semestre: "2026B" }, i);
  for (const campo of ["metas", "evolucion", "acciones", "mensajes", "tendencia"]) assert.equal(campo in pub, false);
});
