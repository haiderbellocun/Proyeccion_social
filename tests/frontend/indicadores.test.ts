// Fase 2 · La interfaz solo FORMATEA los indicadores canónicos del backend: null nunca se muestra como 0 % ni como 100 %,
// «No aplica» se distingue de «crítico», y la semana académica viene del backend (/auth/me), no de la hora del navegador. Sin navegador.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ETIQUETAS_INDICADOR, formatoCumplimiento, formatoPct, formatoPp, textoAplicabilidad, tieneEntregables,
} from "../../src/app/lib/indicadores.ts";
import { semaforoConfig } from "../../src/app/data/matrizConstants.ts";

test("formatoPct: null/undefined/NaN → «—», nunca 0 % ni 100 %; los valores conservan un decimal con coma", () => {
  for (const v of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(formatoPct(v as number | null), "—");
  assert.equal(formatoPct(0), "0%");
  assert.equal(formatoPct(100), "100%");
  assert.equal(formatoPct(83.33), "83,3%");
});

test("formatoPp: brecha en puntos porcentuales conservando el signo", () => {
  assert.equal(formatoPp(-12), "−12 pp");
  assert.equal(formatoPp(3.25), "+3,3 pp");
  assert.equal(formatoPp(0), "0 pp");
  assert.equal(formatoPp(null), "—");
});

test("cumplimiento sin exigibles: «No aplica» (no 100 %, no incumplido); tampoco sin entregables", () => {
  assert.equal(formatoCumplimiento({ cumplimiento_pct: null, aplicabilidad: "no_aplica" }), ETIQUETAS_INDICADOR.no_aplica);
  assert.equal(formatoCumplimiento({ cumplimiento_pct: null, aplicabilidad: "sin_entregables" }), ETIQUETAS_INDICADOR.no_aplica);
  assert.equal(formatoCumplimiento({ cumplimiento_pct: 33.3, aplicabilidad: "aplica" }), "33,3%");
  assert.equal(formatoCumplimiento(null), "—");
  assert.equal(tieneEntregables({ aplicabilidad: "no_aplica" }), true);
  assert.equal(tieneEntregables({ aplicabilidad: "sin_entregables" }), false);
  assert.match(textoAplicabilidad("no_aplica"), /exigible/i);
});

test("semáforo: «No aplica» es distinto de «Crítico» y de «Sin matriz»", () => {
  assert.equal(semaforoConfig.sin_exigibles.label, "No aplica");
  assert.notEqual(semaforoConfig.sin_exigibles.label, semaforoConfig.rojo.label);
  assert.notEqual(semaforoConfig.sin_exigibles.label, semaforoConfig.sin_datos.label);
});

test("las etiquetas distinguen avance real, esperado, cumplimiento y reportado", () => {
  const e = ETIQUETAS_INDICADOR;
  assert.equal(new Set([e.avance_real, e.avance_esperado, e.cumplimiento, e.avance_reportado, e.no_aplica]).size, 5);
});

test("la semana académica del contexto de sesión se conserva tal como la calculó el backend (/auth/me)", async () => {
  const datos = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: { getItem: (k: string) => datos.get(k) ?? null, setItem: (k: string, v: string) => void datos.set(k, v), removeItem: (k: string) => void datos.delete(k) },
  };
  const { readCurrentSemester, saveSessionContext } = await import("../../src/app/config/auth.ts");
  const semestre = {
    codigo: "2088A", fecha_inicio: "2088-02-01", fecha_fin: "2088-05-30", numero_semanas: 16, hoy: "2088-02-22",
    semana_actual: { numero: 4, estado: "en_curso", total_semanas: 16 },
  };
  saveSessionContext({ id: 1, nombre: "A", apellido: "B", correo: "a@b.c", rol: "admin" } as never, semestre);
  const leido = readCurrentSemester();
  assert.equal(leido?.hoy, "2088-02-22");
  assert.deepEqual(leido?.semana_actual, { numero: 4, estado: "en_curso", total_semanas: 16 });
  // Sesión guardada antes de la fase 2 (sin semana): no se inventa una semana local.
  datos.set("proysocial:semester", JSON.stringify({ codigo: "2088A", fecha_inicio: "2088-02-01", fecha_fin: "2088-05-30", numero_semanas: 16 }));
  assert.equal(readCurrentSemester()?.semana_actual, null);
});

test("ni el shell activo ni el heredado calculan la semana con la hora del navegador", () => {
  for (const ruta of ["src/app/components/b2/B2Shell.tsx", "src/app/components/shell/AppShell.tsx"]) {
    const src = readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /Date\.now\(\)/, ruta);
    assert.doesNotMatch(src, /function semana(Local|Actual)\(/, ruta);
    assert.match(src, /semana_actual/, ruta);
  }
  const rm = readFileSync(new URL("../../src/app/pages/ReportsMetrics.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(rm, /new Date\(\)/, "Reportes y métricas usa la fecha del backend");
});
