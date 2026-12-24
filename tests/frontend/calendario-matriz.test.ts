// Fase 5 · Agrupación por mes de la matriz B2: la decide el calendario del backend (mes de la fecha efectiva), no la etiqueta de la plantilla.
// Sin navegador: node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { MES_FUERA, MES_SIN_FECHA, mesDeItem, mesesDeItems } from "../../src/app/components/b2/matriz-util.ts";

test("el mes sale de mes_academico (YYYY-MM) con año, aunque la etiqueta heredada diga otro mes", () => {
  assert.deepEqual(mesDeItem({ mes: "Febrero", mes_academico: "2026-08", ubicacion_periodo: "en_periodo" }), { clave: "2026-08", etiqueta: "Agosto 2026", orden: "2026-08" });
});

test("semestre que cruza de año: diciembre antes que enero; fuera del periodo y sin fecha al final", () => {
  const items = [
    { mes: "Enero", mes_academico: "2027-01", ubicacion_periodo: "en_periodo" as const },
    { mes: "Mayo", mes_academico: "2027-03", ubicacion_periodo: "despues_del_periodo" as const },
    { mes: "Diciembre", mes_academico: "2026-12", ubicacion_periodo: "en_periodo" as const },
    { mes: "", mes_academico: null, ubicacion_periodo: "sin_fecha" as const },
    { mes: "Septiembre", mes_academico: "2026-12", ubicacion_periodo: "en_periodo" as const },
  ];
  assert.deepEqual(mesesDeItems(items).map((m) => m.clave), ["2026-12", "2027-01", MES_FUERA, MES_SIN_FECHA]);
  assert.deepEqual(mesesDeItems(items).map((m) => m.etiqueta), ["Diciembre 2026", "Enero 2027", "Fuera del periodo", "Sin fecha programada"]);
});

test("respuesta anterior sin campos del calendario: se conserva la etiqueta de la plantilla", () => {
  const m = mesDeItem({ mes: "Marzo", fecha_inicio_calculada: "2026-03-02" });
  assert.equal(m.etiqueta, "Marzo");
  assert.equal(m.clave, "etiqueta:Marzo");
});
