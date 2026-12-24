// Fase 5 · Calendario académico dinámico (funciones puras de matrizService). Casos 1–10 y 13 de docs/CALENDARIO_Y_AISLAMIENTO_SEMESTRAL.md.
import test from "node:test";
import assert from "node:assert/strict";
import {
  anotarCalendario, buildMatrixStats, construirCalendario, normalizarCalendario, semanasDelCalendario, ubicarFecha, sumarDias, clasificarItem,
} from "../src/services/matrizService.js";
import { entregableInstitucional } from "../src/integraciones/recursos/seguimiento.js";

const cal = (codigo, fecha_inicio, fecha_fin, numero_semanas = 16) => normalizarCalendario({ codigo, fecha_inicio, fecha_fin, numero_semanas });
const claves = (c, hoy) => construirCalendario(c, { hoy }).meses.map((m) => m.clave);

// Ítem de matriz mínimo con fecha calculada como en SQL_MATRIZ: inicio del semestre + desfase de la plantilla (o la excepción).
function itemDe(calendario, { dias_inicio, dias_fin, override_fin = null, mes = "Febrero", semana = 1, estado = null, hoy = "2026-03-01" }) {
  const it = {
    id: dias_fin, plantilla_id: dias_fin, numero: 1, mes, semana_numero: semana, categoria: "proyecto",
    fecha_inicio_calculada: sumarDias(calendario.fecha_inicio, dias_inicio),
    fecha_fin_calculada: override_fin ?? sumarDias(calendario.fecha_inicio, dias_fin),
    entregable_id: estado ? 1 : null, estado_revision: estado, num_envios: estado ? 1 : 0,
  };
  it.fecha_fin = it.fecha_fin_calculada;
  it.clasificacion = clasificarItem({ entregable_id: it.entregable_id, completado: Boolean(estado), estado_revision: estado, url_evidencia: estado ? "[\"https://x.test\"]" : null, fecha_fin: it.fecha_fin }, hoy);
  return it;
}

test("1 · semestre A de febrero a mayo: solo febrero, marzo, abril y mayo", () => {
  const c = cal("2026A", "2026-02-02", "2026-05-24");
  assert.deepEqual(claves(c, "2026-03-10"), ["2026-02", "2026-03", "2026-04", "2026-05"]);
  const k = construirCalendario(c, { hoy: "2026-03-10" });
  assert.deepEqual(k.meses.map((m) => m.nombre), ["Febrero", "Marzo", "Abril", "Mayo"]);
  assert.equal(k.mes_actual, "2026-03");
  assert.deepEqual(k.meses.map((m) => m.estado), ["transcurrido", "actual", "futuro", "futuro"]);
});

test("2 · semestre B de agosto a noviembre: solo agosto, septiembre, octubre y noviembre", () => {
  const c = cal("2026B", "2026-08-03", "2026-11-22");
  const k = construirCalendario(c, { hoy: "2026-12-24" });
  assert.deepEqual(k.meses.map((m) => m.nombre), ["Agosto", "Septiembre", "Octubre", "Noviembre"]);
  assert.equal(k.estado, "finalizado");
  assert.equal(k.mes_actual, null);
  assert.ok(k.meses.every((m) => m.estado === "transcurrido"));
});

test("3 · fechas no convencionales (10 semanas de abril a junio): los meses se adaptan sin listas fijas", () => {
  const c = cal("2027A", "2027-04-19", "2027-06-27", 10);
  const k = construirCalendario(c, { hoy: "2027-05-01" });
  assert.deepEqual(k.meses.map((m) => m.clave), ["2027-04", "2027-05", "2027-06"]);
  assert.equal(k.semanas.length, 10);
  assert.equal(k.semana_actual, 2);
});

test("4 · semestre que cruza de año: orden cronológico (diciembre antes que enero) con el año en la clave", () => {
  const c = cal("2026B", "2026-09-28", "2027-01-17");
  const k = construirCalendario(c, { hoy: "2026-12-24" });
  assert.deepEqual(k.meses.map((m) => m.clave), ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01"]);
  assert.deepEqual(k.meses.map((m) => m.orden), [1, 2, 3, 4, 5]);
  assert.equal(k.semana_actual, 13);
  assert.equal(k.semanas[15].mes, "2027-01");
});

test("5 y 6 · comienza y termina a mitad de mes: primer y último mes parciales", () => {
  const c = cal("2026A", "2026-02-10", "2026-06-01");
  const k = construirCalendario(c, { hoy: "2026-02-10" });
  const [feb] = k.meses;
  const jun = k.meses.at(-1);
  assert.deepEqual([feb.desde, feb.hasta, feb.parcial, feb.dias], ["2026-02-10", "2026-02-28", true, 19]);
  assert.deepEqual([jun.clave, jun.desde, jun.hasta, jun.parcial, jun.dias], ["2026-06", "2026-06-01", "2026-06-01", true, 1]);
  assert.equal(k.meses[1].parcial, false);
});

test("7 · año bisiesto: febrero de 2028 tiene 29 días y la semana que lo cruza no salta el 29", () => {
  const c = cal("2028A", "2028-02-01", "2028-05-21");
  const k = construirCalendario(c, { hoy: "2028-02-29" });
  assert.equal(k.meses[0].hasta, "2028-02-29");
  assert.equal(k.meses[0].dias, 29);
  const s = k.semanas.find((x) => x.desde <= "2028-02-29" && x.hasta >= "2028-02-29");
  assert.deepEqual([s.numero, s.desde, s.hasta, s.estado], [5, "2028-02-29", "2028-03-06", "actual"]);
  assert.deepEqual(s.meses, ["2028-02", "2028-03"]);
  assert.equal(ubicarFecha("2028-02-29", c).semana_academica, 5);
});

test("8 · mes sin entregables: aparece con total 0 (sin porcentajes engañosos) y no se pierde el orden", () => {
  const c = cal("2026A", "2026-02-02", "2026-05-24");
  const hoy = "2026-05-30";
  const items = [itemDe(c, { dias_inicio: 0, dias_fin: 4, hoy }), itemDe(c, { dias_inicio: 70, dias_fin: 74, hoy })]; // feb y abril
  anotarCalendario(items, c);
  const st = buildMatrixStats(items, { hoy, calendario: c });
  assert.deepEqual(st.por_mes.map((m) => [m.clave, m.total]), [["2026-02", 1], ["2026-03", 0], ["2026-04", 1], ["2026-05", 0]]);
  const marzo = st.por_mes[1];
  assert.equal(marzo.pct_reportado, null);
  assert.equal(marzo.pct_aprobado, null);
  assert.deepEqual(st.calendario.meses.map((m) => m.clave), st.por_mes.map((m) => m.clave));
});

test("9 · semana parcial: la última semana se recorta al cierre del semestre", () => {
  const c = cal("2026X", "2026-02-02", "2026-05-20"); // 16 semanas terminarían el 24 de mayo
  const s = semanasDelCalendario(c, "2026-03-01");
  assert.deepEqual([s[15].desde, s[15].hasta, s[15].parcial, s[15].dias], ["2026-05-18", "2026-05-20", true, 3]);
  assert.equal(s[14].parcial, false);
  assert.equal(ubicarFecha("2026-05-21", c).ubicacion, "despues_del_periodo");
});

test("10 · plantilla reutilizada en otro semestre: las fechas y el mes salen del semestre que la usa (el desfase es relativo al inicio)", () => {
  const a = cal("2026A", "2026-02-02", "2026-05-24");
  const b = cal("2026B", "2026-08-03", "2026-11-22");
  const plantilla = { dias_inicio: 14, dias_fin: 18, mes: "Febrero", semana: 3 }; // etiqueta heredada «Febrero»
  const [ia, ib] = [itemDe(a, plantilla), itemDe(b, plantilla)];
  anotarCalendario([ia], a);
  anotarCalendario([ib], b);
  assert.equal(ia.fecha_fin_calculada, "2026-02-20");
  assert.equal(ib.fecha_fin_calculada, "2026-08-21");
  assert.deepEqual([ia.mes_academico, ia.mes_calendario, ia.semana_academica], ["2026-02", "Febrero", 3]);
  assert.deepEqual([ib.mes_academico, ib.mes_calendario, ib.semana_academica], ["2026-08", "Agosto", 3]);
  // La etiqueta heredada no se reescribe (la API institucional la sigue publicando igual), pero ya no decide el mes mostrado.
  assert.equal(ib.mes, "Febrero");
});

test("11 y 12 · excepción individual: manda la fecha efectiva; fuera del periodo se informa aparte sin perder el entregable", () => {
  const c = cal("2026B", "2026-08-03", "2026-11-22");
  const hoy = "2026-09-01";
  const dentro = itemDe(c, { dias_inicio: 0, dias_fin: 4, override_fin: "2026-10-15", hoy });
  const fuera = itemDe(c, { dias_inicio: 7, dias_fin: 11, override_fin: "2026-12-04", hoy });
  const normal = itemDe(c, { dias_inicio: 14, dias_fin: 18, hoy });
  const items = anotarCalendario([dentro, fuera, normal], c);
  assert.deepEqual([dentro.mes_academico, dentro.ubicacion_periodo], ["2026-10", "en_periodo"]);
  assert.deepEqual([fuera.mes_academico, fuera.ubicacion_periodo, fuera.semana_academica], ["2026-12", "despues_del_periodo", null]);
  const st = buildMatrixStats(items, { hoy, calendario: c });
  assert.equal(st.resumen.total, 3, "el entregable fuera del periodo sigue contando en el semestre");
  assert.deepEqual(st.por_mes.map((m) => m.clave), ["2026-08", "2026-09", "2026-10", "2026-11", "fuera_del_periodo"]);
  assert.equal(st.por_mes.reduce((a, m) => a + m.total, 0), 3);
  assert.ok(!st.calendario.meses.some((m) => m.clave === "2026-12"), "diciembre no se agrega al cronograma ordinario");
});

test("13 · ningún mes ajeno al semestre: la etiqueta heredada de la plantilla no agrega meses", () => {
  const c = cal("2026B", "2026-08-03", "2026-11-22");
  const items = anotarCalendario([itemDe(c, { dias_inicio: 0, dias_fin: 4, mes: "Febrero" }), itemDe(c, { dias_inicio: 30, dias_fin: 33, mes: "Marzo" })], c);
  const st = buildMatrixStats(items, { hoy: "2026-08-10", calendario: c });
  assert.deepEqual(st.por_mes.map((m) => m.mes), ["Agosto", "Septiembre", "Octubre", "Noviembre"]);
  assert.ok(!st.por_mes.some((m) => /febrero|marzo/i.test(m.mes)));
});

test("periodos futuros: el mes y la semana futuros se marcan y no cuentan como incumplimiento", () => {
  const c = cal("2026B", "2026-08-03", "2026-11-22");
  const hoy = "2026-08-20";
  const items = anotarCalendario([itemDe(c, { dias_inicio: 60, dias_fin: 64, hoy })], c); // octubre, sin enviar
  const st = buildMatrixStats(items, { hoy, calendario: c });
  const oct = st.por_mes.find((m) => m.clave === "2026-10");
  assert.equal(oct.estado, "futuro");
  assert.equal(oct.futuro, true);
  assert.equal(oct.vencidos, 0);
  assert.equal(st.resumen.vencidos, 0);
  assert.equal(st.por_semana.find((s) => s.semana_numero === 1)?.futuro ?? false, false);
});

test("sin calendario configurado: no se inventan meses ni fechas", () => {
  const k = construirCalendario(null, { hoy: "2026-03-01" });
  assert.equal(k.estado, "sin_calendario");
  assert.deepEqual([k.meses, k.semanas, k.mes_actual], [[], [], null]);
  assert.deepEqual(ubicarFecha(null, null), { mes_academico: null, semana_academica: null, ubicacion: "sin_fecha" });
});

test("29 · API institucional: el entregable conserva su contrato (sin campos del calendario interno)", () => {
  const c = cal("2026B", "2026-08-03", "2026-11-22");
  const [it] = anotarCalendario([itemDe(c, { dias_inicio: 0, dias_fin: 4, mes: "Febrero" })], c);
  const pub = entregableInstitucional({ id: 7, grupo_id: 3, semestre: "2026B" }, it);
  for (const k of ["mes_academico", "mes_calendario", "semana_academica", "ubicacion_periodo"]) assert.ok(!(k in pub), `${k} no se publica`);
  assert.equal(pub.mes, "Febrero", "el campo mes de la API sigue siendo la etiqueta de la plantilla (contrato sin cambios)");
  assert.equal(pub.fecha_limite, "2026-08-07");
});
