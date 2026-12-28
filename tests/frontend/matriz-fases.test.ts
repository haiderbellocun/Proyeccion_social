// Matriz B2 · jerarquía mes académico real → fase temática visible → entregables. Sin navegador: node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { agruparPorMesYFase, faseVisible } from "../../src/app/components/b2/matriz-util.ts";

test("fase con mes y descripción temática: se conserva solo la descripción (patrones reales de las plantillas)", () => {
  assert.equal(faseVisible("Marzo  Gestión con los aliados y formulación de proyectos"), "Gestión con los aliados y formulación de proyectos");
  assert.equal(faseVisible("Mayo Evaluación del proyecto, Gestión documental y certificaciones"), "Evaluación del proyecto, Gestión documental y certificaciones");
  assert.equal(faseVisible("Abril Impacto Social: Desarrollo de proyectos"), "Impacto Social: Desarrollo de proyectos");
  assert.equal(faseVisible("Febrero Alistamiento y Capacitación"), "Alistamiento y Capacitación");
  assert.equal(faseVisible("FEBRERO: Alistamiento"), "Alistamiento");
  assert.equal(faseVisible("Agosto 2026 - Planeación"), "Planeación");
  assert.equal(faseVisible("Febrero - Marzo Alistamiento"), "Alistamiento");
  assert.equal(faseVisible("Septiembre y Octubre: Ejecución"), "Ejecución");
});

test("mes al final tras un separador: se retira", () => {
  assert.equal(faseVisible("4. PROYECTO 2 -  MARZO"), "4. PROYECTO 2");
  assert.equal(faseVisible("5. PROYECTO 1 - Abril"), "5. PROYECTO 1");
  assert.equal(faseVisible("3. ACTIVIDAD No. 1 - Marzo"), "3. ACTIVIDAD No. 1");
  assert.equal(faseVisible("7. ACTIVIDAD No. 4 - Mayo"), "7. ACTIVIDAD No. 4");
  assert.equal(faseVisible("CAPACITACIÓN TÉCNICA – MARZO"), "CAPACITACIÓN TÉCNICA");
  assert.equal(faseVisible("Proyecto (Abril)"), "Proyecto");
});

test("fase exclusivamente temporal o vacía: sin nivel de fase (null)", () => {
  for (const f of ["Febrero", "  marzo ", "Febrero - Marzo", "Agosto 2026", "Noviembre y Diciembre", "Setiembre", "", "   ", null, undefined]) assert.equal(faseVisible(f as string), null, String(f));
});

test("fase sin referencia temporal: se conserva (solo se normalizan espacios); un mes en medio del texto no se toca", () => {
  assert.equal(faseVisible("1. CAPACITACIÓN Y ASISTENCIA TÉCNICA"), "1. CAPACITACIÓN Y ASISTENCIA TÉCNICA");
  assert.equal(faseVisible("8. ENTREGABLES VARIOS"), "8. ENTREGABLES VARIOS");
  assert.equal(faseVisible("Proyecto"), "Proyecto");
  assert.equal(faseVisible("Informe de marzo a la dirección"), "Informe de marzo a la dirección");
  assert.equal(faseVisible("Mayordomía y logística"), "Mayordomía y logística"); // «Mayo» no es palabra completa
  assert.equal(faseVisible("Marzorati: alianza"), "Marzorati: alianza");
});

type It = { id: number; fase: string; mes: string; mes_academico: string | null; ubicacion_periodo: string; orden: number; estado: string };
const it = (id: number, fase: string, mesAcad: string | null, extra: Partial<It> = {}): It =>
  ({ id, fase, mes: "Febrero", mes_academico: mesAcad, ubicacion_periodo: mesAcad ? "en_periodo" : "sin_fecha", orden: id, estado: "pendiente", ...extra });
const cmp = (a: It, b: It) => a.orden - b.orden;

test("agrupación: mes real → fase visible; fases solo temporales o vacías directo bajo el mes; sin duplicados", () => {
  const items = [
    it(1, "Febrero", "2026-08"),
    it(2, "Febrero", "2026-08"),
    it(3, "Marzo  Gestión con los aliados", "2026-08"),
    it(4, "Marzo Gestión con los aliados", "2026-09"), // mismo nombre visible en otro mes
    it(5, "1. CAPACITACIÓN", "2026-09"),
    it(6, "Febrero - Marzo", "2026-10"),
    it(7, "", "2026-10"),
    it(8, "Abril Impacto Social", "2026-10"),
  ];
  const g = agruparPorMesYFase(items, cmp);
  assert.deepEqual(g.map((m) => m.etiqueta), ["Agosto 2026", "Septiembre 2026", "Octubre 2026"]);
  assert.deepEqual(g.map((m) => m.fases.map((f) => [f.fase, f.its.map((i) => i.id)])), [
    [[null, [1, 2]], ["Gestión con los aliados", [3]]],
    [["Gestión con los aliados", [4]], ["1. CAPACITACIÓN", [5]]],
    [[null, [6, 7]], ["Impacto Social", [8]]],
  ]);
  const ids = g.flatMap((m) => m.fases.flatMap((f) => f.its.map((i) => i.id)));
  assert.equal(ids.length, items.length);
  assert.equal(new Set(ids).size, items.length);
});

test("fases que solo difieren en el mes heredado o en espacios/mayúsculas se unen en un único encabezado dentro del mes", () => {
  const g = agruparPorMesYFase([it(1, "Marzo Gestión", "2026-08"), it(2, "Abril  gestión", "2026-08"), it(3, "4. PROYECTO 2 - MARZO", "2026-08"), it(4, "4. PROYECTO 2 - ABRIL", "2026-08")], cmp);
  assert.deepEqual(g[0].fases.map((f) => [f.fase, f.its.map((i) => i.id)]), [["Gestión", [1, 2]], ["4. PROYECTO 2", [3, 4]]]);
});

test("semestre que cruza de año y grupos especiales al final; un entregable de dos meses va solo en el mes de su fecha límite", () => {
  // El backend asigna mes_academico con la fecha límite efectiva (fechaReferenciaItem): el ítem 2 empieza en diciembre y vence en enero.
  const g = agruparPorMesYFase([
    it(1, "Enero Cierre", "2027-01"),
    it(2, "Diciembre Arranque", "2027-01", { orden: 0 }),
    it(3, "Noviembre", "2026-12"),
    it(4, "Fase X", null),
    it(5, "Fase Y", "2027-03", { ubicacion_periodo: "despues_del_periodo" }),
  ], cmp);
  assert.deepEqual(g.map((m) => m.etiqueta), ["Diciembre 2026", "Enero 2027", "Fuera del periodo", "Sin fecha programada"]);
  assert.deepEqual(g[1].fases.map((f) => f.fase), ["Arranque", "Cierre"]);
  assert.deepEqual(g[0].fases, [{ fase: null, its: [g[0].fases[0].its[0]] }]);
});

test("semestre A y B: la misma plantilla se agrupa por el calendario de cada semestre, nunca por el mes de la plantilla", () => {
  const plantilla = (mesAcad: string) => [it(1, "Febrero Alistamiento", mesAcad), it(2, "Febrero", mesAcad)];
  const a = agruparPorMesYFase(plantilla("2026-02"), cmp);
  const b = agruparPorMesYFase(plantilla("2026-08"), cmp);
  assert.deepEqual([a[0].etiqueta, b[0].etiqueta], ["Febrero 2026", "Agosto 2026"]);
  for (const x of [a, b]) assert.deepEqual(x[0].fases.map((f) => f.fase), [null, "Alistamiento"]);
});

test("la entrada no se modifica (los nombres almacenados se conservan)", () => {
  const items = [it(1, "Marzo  Gestión", "2026-08")];
  const copia = JSON.stringify(items);
  agruparPorMesYFase(items, cmp);
  faseVisible(items[0].fase);
  assert.equal(JSON.stringify(items), copia);
});
