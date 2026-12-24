// Fase 6 · Presentación de «Mi desempeño»: la interfaz solo formatea lo que entrega el backend. Sin navegador: node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cruzaDeAnio, etiquetaPunto, semaforoVisual, textoEstadoMeta, textoTendencia, textoValorMeta, tituloPunto } from "../../src/app/lib/desempeno.ts";

test("2 y 5 · semáforo con texto; sin exigibles es «No aplica» y neutro (nunca verde artificial)", () => {
  assert.deepEqual(semaforoVisual("verde"), { texto: "En regla", tono: "ok" });
  assert.deepEqual(semaforoVisual("rojo"), { texto: "Crítico", tono: "alerta" });
  assert.deepEqual(semaforoVisual("no_aplica"), { texto: "No aplica", tono: "neutro" });
  assert.equal(semaforoVisual("sin_entregables").tono, "neutro");
  assert.equal(semaforoVisual(null).tono, "neutro");
});

test("13 · meta sin avance verificable: «Avance no disponible» (no se inventa un valor)", () => {
  const sin = { valor_alcanzado: null, meta: 2, unidad: "convenios", avance: { disponible: false, valor: null } };
  assert.equal(textoValorMeta(sin), "Avance no disponible");
  assert.equal(textoEstadoMeta({ estado: "avance_no_disponible", avance: sin.avance }).texto, "Avance no disponible");
  assert.equal(textoValorMeta({ valor_alcanzado: 1, meta: 2, unidad: "proyectos", avance: { disponible: true, valor: 1 } }), "1 de 2 proyectos");
  assert.equal(textoValorMeta({ valor_alcanzado: 4.5, meta: 20, unidad: "horas", avance: { disponible: true, valor: 4.5 } }), "4,5 de 20 h");
  assert.equal(textoEstadoMeta({ estado: "meta_alcanzada", avance: { disponible: true, valor: 2, verificacion: "registrado" } }).texto, "Meta cubierta en registros", "un registro no se presenta como validación");
});

test("10 y 11 · etiquetas de periodos: semanas parciales y año corto cuando el semestre cruza de año", () => {
  assert.equal(etiquetaPunto({ semana: 3, corte: "x", futuro: false, real_pct: 1, esperado_pct: 1, brecha_pp: 0, fiable: true }, false), "S3");
  const dic = { clave: "2026-12", nombre: "Diciembre", anio: 2026, corte: "x", futuro: false, real_pct: 1, esperado_pct: 1, brecha_pp: 0, fiable: true };
  assert.equal(etiquetaPunto(dic, true), "Dic 26");
  assert.equal(etiquetaPunto(dic, false), "Dic");
  assert.equal(tituloPunto({ semana: 16, parcial: true, corte: "x", futuro: false, real_pct: null, esperado_pct: null, brecha_pp: null, fiable: null }), "Semana 16 (parcial)");
  assert.equal(cruzaDeAnio([{ anio: 2026 }, { anio: 2027 }]), true);
  assert.equal(cruzaDeAnio([{ anio: 2026 }]), false);
});

test("7 · tendencia solo cuando el backend la declara disponible", () => {
  assert.equal(textoTendencia({ disponible: false }), null);
  assert.match(textoTendencia({ disponible: true, tendencia: "descendente", variacion_brecha_pp: -3, semana_anterior: 5 }) ?? "", /−3 pp.*semana 5.*empeora/);
  assert.match(textoTendencia({ disponible: true, tendencia: "estable", variacion_brecha_pp: 0.2, semana_anterior: 2 }) ?? "", /estable/);
});

test("1 · el componente no recalcula indicadores en el navegador", () => {
  const src = readFileSync(new URL("../../src/app/components/b2/DesempenoDocente.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\*\s*100\b/, "ningún porcentaje se calcula multiplicando por 100");
  assert.doesNotMatch(src, /aprobados\s*\/\s*|exigibles\s*\/\s*/, "ningún cociente de conteos");
  assert.match(src, /\/docente\/\$\{docenteId\}\/desempeno/, "una sola solicitud al contrato del backend");
  assert.doesNotMatch(src, /localStorage|demo|fallback/i, "sin datos ficticios de respaldo");
});
