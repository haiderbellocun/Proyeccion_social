// R4 · avance acumulado: casos límite sin base de datos.
import test from "node:test";
import assert from "node:assert/strict";
import { avanceAcumulado, clasificarItem, evolucionAcumulada } from "../src/services/matrizService.js";

const cal = { semestre: "2099A", fecha_inicio: "2099-02-02", fecha_fin: "2099-03-01", num_semanas: 4 };
const item = (semana, fin, extra = {}) => {
  const it = { semana_numero: semana, fecha_fin: fin, entregable_id: extra.estado ? 1 : null, ...extra };
  const estado_revision = extra.estado === "aprobado" ? "aprobado" : extra.estado === "observado" ? "observado" : extra.estado === "borrador" ? "borrador" : extra.estado === "enviado" ? "enviado" : null;
  it.clasificacion = clasificarItem({ entregable_id: it.entregable_id, completado: extra.estado === "enviado", estado_revision, fecha_fin: fin, fecha_primer_envio: extra.fecha_primer_envio ?? null }, extra.hoy ?? "2099-02-18");
  return it;
};

test("sin calendario: serie vacía y bloque sin datos (nunca inventa semanas)", () => {
  assert.deepEqual(evolucionAcumulada([item(1, "2099-02-05")], { calendario: null, hoy: "2099-02-18" }), []);
  const a = avanceAcumulado([], { calendario: null, hoy: "2099-02-18" });
  assert.equal(a.sin_datos, true);
  assert.equal(a.estado_periodo, "sin_calendario");
});

test("sin entregables: todos los porcentajes null (sin división por cero ni 0 % artificial)", () => {
  const serie = evolucionAcumulada([], { calendario: cal, hoy: "2099-02-18" });
  assert.equal(serie.length, 4);
  assert.ok(serie.every((p) => p.real_pct === null && p.esperado_pct === null && p.brecha_pp === null));
  const a = avanceAcumulado([], { calendario: cal, hoy: "2099-02-18" });
  assert.equal(a.sin_datos, true);
  assert.equal(a.real_pct, null);
});

test("semestre futuro: sin semana de corte; semana elegida futura no tiene avance real", () => {
  const items = [item(1, "2099-02-05")];
  const a = avanceAcumulado(items, { calendario: cal, hoy: "2099-01-10" });
  assert.equal(a.estado_periodo, "futuro");
  assert.equal(a.semana_corte, null);
  const elegida = avanceAcumulado(items, { calendario: cal, hoy: "2099-01-10", semana: 2 });
  assert.equal(elegida.corte_futuro, true);
  assert.equal(elegida.real_pct, null);
});

test("semana en curso: corte = hoy; aprobación posterior al corte de una semana pasada no cuenta en esa semana", () => {
  const hoy = "2099-02-18"; // semana 3
  const items = [
    item(1, "2099-02-06", { estado: "aprobado", aprobado_en: "2099-02-12T15:00:00Z" }), // aprobado en la semana 2
    item(2, "2099-02-13", { estado: "enviado", fecha_primer_envio: "2099-02-13T15:00:00Z" }),
    item(3, "2099-02-20"),
    item(4, "2099-02-27"),
  ];
  const serie = evolucionAcumulada(items, { calendario: cal, hoy });
  assert.equal(serie[0].real_pct, 0); // al cierre de la semana 1 aún no estaba aprobado
  assert.equal(serie[1].real_pct, 25);
  assert.equal(serie[2].corte, hoy);
  assert.equal(serie[3].futuro, true);
  assert.equal(serie[3].real_pct, null);
  const a = avanceAcumulado(items, { calendario: cal, hoy });
  assert.equal(a.semana_corte, 3);
  assert.equal(a.real_pct, 25); // enviado no es aprobado
  assert.equal(a.reportado_pct, 50);
  assert.equal(a.esperado_pct, 50); // fechas límite 06 y 13 ≤ 18
  assert.equal(a.brecha_pp, -25);
  assert.deepEqual(a.de_programados, { aprobados: 1, en_revision: 1, pendientes: 1, vencidos: 0 });
  assert.equal(a.tendencia.sentido, "se_mantiene"); // brecha −25 en la semana 2 y en la 3
});

test("aprobado sin marca de tiempo (fila antigua) se trata como aprobado desde siempre, igual que por_semana", () => {
  const items = [item(1, "2099-02-06", { estado: "aprobado" })];
  const serie = evolucionAcumulada(items, { calendario: cal, hoy: "2099-02-18" });
  assert.equal(serie[0].real_pct, 100);
});

test("semestre cerrado: corte en la última semana y ninguna semana futura", () => {
  const items = [item(1, "2099-02-06", { hoy: "2099-06-01" }), item(4, "2099-02-27", { hoy: "2099-06-01" })];
  const a = avanceAcumulado(items, { calendario: cal, hoy: "2099-06-01" });
  assert.equal(a.estado_periodo, "cerrado");
  assert.equal(a.semana_corte, 4);
  assert.equal(a.esperado_pct, 100);
  assert.equal(a.de_programados.vencidos, 2);
});
