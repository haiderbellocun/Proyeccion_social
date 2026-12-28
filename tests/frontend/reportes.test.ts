// Fase 7 · Pantalla de reportes institucionales: estado en la URL, parámetros de la API, nivel de exportación, formato y acceso.
// La interfaz no calcula indicadores (solo presenta). Sin navegador: node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { celdaAcumulado, escribirFiltrosUrl, leerFiltrosUrl, nivelExportacion, parametrosApi, pct, pp, semaforoDe, textoCumplimiento } from "../../src/app/lib/reportes.ts";
import { permisoDePantalla, puedeAbrir } from "../../src/app/config/permisosUi.ts";
import { permisosDe, ROLES } from "../../backend/src/services/permisos.js";

test("filtros en la URL: ida y vuelta, valores por defecto omitidos y orden inválido descartado", () => {
  const f = leerFiltrosUrl(new URLSearchParams("vista=semanal&semestre=2026B&escuela=3&programa=7&q=ana&orden=brecha&dir=desc&semana=5&docente=42"));
  assert.deepEqual(f, { vista: "semanal", semestre: "2026B", escuela: "3", programa: "7", grupo: "", q: "ana", orden: "brecha", dir: "desc", semana: "5", docente: "42" });
  assert.deepEqual(leerFiltrosUrl(escribirFiltrosUrl(f)), f);
  assert.equal(escribirFiltrosUrl(leerFiltrosUrl(new URLSearchParams(""))).toString(), "");
  assert.equal(leerFiltrosUrl(new URLSearchParams("orden=salario")).orden, "cumplimiento");
  assert.equal(leerFiltrosUrl(new URLSearchParams("vista=otra")).vista, "consolidado");
});

test("al volver del docente se conservan los filtros (solo cambia «docente»)", () => {
  const f = leerFiltrosUrl(new URLSearchParams("escuela=3&programa=7&q=ana&docente=42"));
  const vuelta = leerFiltrosUrl(escribirFiltrosUrl({ ...f, docente: "" }));
  assert.equal(vuelta.escuela, "3");
  assert.equal(vuelta.programa, "7");
  assert.equal(vuelta.q, "ana");
  assert.equal(vuelta.docente, "");
});

test("parámetros de la API: nombres del backend; la semana solo en la vista semanal; el docente abierto no altera el consolidado", () => {
  const f = leerFiltrosUrl(new URLSearchParams("semestre=2026B&escuela=sin&q=%20ana%20&semana=5&docente=42"));
  const p = new URLSearchParams(parametrosApi(f));
  assert.equal(p.get("escuela_id"), "sin");
  assert.equal(p.get("q"), "ana");
  assert.equal(p.get("semana"), null, "en el consolidado no se envía la semana");
  assert.equal(p.get("docente_id"), null);
  assert.equal(new URLSearchParams(parametrosApi({ ...f, vista: "semanal" })).get("semana"), "5");
});

test("exportación: el nivel coincide con lo que se ve", () => {
  const n = (qs: string) => nivelExportacion(leerFiltrosUrl(new URLSearchParams(qs)));
  assert.equal(n("").nivel, "institucional");
  assert.equal(n("escuela=3").nivel, "escuela");
  assert.equal(n("escuela=3&programa=7").nivel, "programa");
  assert.equal(n("vista=semanal&escuela=3").nivel, "semanal");
  assert.deepEqual(n("escuela=3&docente=42"), { nivel: "docente", extra: { docente_id: "42" } });
});

test("formato: sin dato no es cero; «No aplica», «Sin entregables» y «No reconstruible» explícitos", () => {
  assert.equal(pct(null), "—");
  assert.equal(pct(0), "0%");
  assert.equal(pp(-3.25), "−3,3 pp");
  assert.equal(pp(2), "+2 pp");
  assert.equal(textoCumplimiento({ aplicabilidad: "no_aplica", cumplimiento_pct: null }), "No aplica");
  assert.equal(textoCumplimiento({ aplicabilidad: "sin_entregables", cumplimiento_pct: null }), "Sin entregables");
  assert.equal(textoCumplimiento({ aplicabilidad: "aplica", cumplimiento_pct: 72.5 }), "72,5%");
  assert.deepEqual(semaforoDe({ aplicabilidad: "aplica", semaforo: "rojo" }), { texto: "Crítico", tono: "alerta" });
  const noFiable = { fiable: false, motivo_no_fiable: "x", avance_real_pct: null, avance_esperado_pct: 40, brecha_pp: null, exigibles: 3, exigibles_aprobados: null, cumplimiento_pct: null };
  assert.equal(celdaAcumulado(noFiable, "avance_real_pct"), "No reconstruible");
  assert.equal(celdaAcumulado(noFiable, "avance_esperado_pct"), "40%");
  assert.equal(celdaAcumulado(null, "cumplimiento_pct"), "—");
});

test("acceso: /admin/informes exige reportes.exportar (sin pasante ni docente) y aparece en el riel, no en el menú superior", () => {
  assert.equal(permisoDePantalla("/admin/informes?escuela=3"), "reportes.exportar");
  for (const rol of ROLES) {
    const s = { permisos: permisosDe(rol) };
    const esperado = ["admin", "coordinacion", "gestor", "analista"].includes(rol);
    assert.equal(puedeAbrir(s, "/admin/informes"), esperado, rol);
  }
});

test("navegación: entrada en el riel lateral (Seguimiento e Indicadores) con su permiso; el menú superior no cambia", () => {
  const nav = readFileSync(new URL("../../src/app/components/b2/b2-nav.ts", import.meta.url), "utf8");
  assert.match(nav, /"\/admin\/informes": "reportes\.exportar"/, "PERMISO_RUTA filtra el riel por permiso");
  assert.equal((nav.match(/ruta\("\/admin\/informes", "Reportes institucionales"/g) ?? []).length, 2, "riel de Seguimiento y de Indicadores");
  const modulos = nav.slice(nav.indexOf("MODULOS_ADMIN"), nav.indexOf("];", nav.indexOf("MODULOS_ADMIN")));
  assert.ok(!/to: "\/admin\/informes"/.test(modulos), "no es un módulo superior nuevo");
});

test("la pantalla no calcula indicadores: no suma ni divide conteos de la respuesta", () => {
  const src = readFileSync(new URL("../../src/app/pages/ReportesInstitucionales.tsx", import.meta.url), "utf8") + readFileSync(new URL("../../src/app/lib/reportes.ts", import.meta.url), "utf8");
  assert.ok(!/exigibles_aprobados\s*\/|\/\s*[a-z.]*exigibles\b/.test(src), "sin cocientes de exigibles en el navegador");
  assert.ok(!/reduce\([^)]*cumplimiento/.test(src), "sin promedios de cumplimiento");
  assert.ok(!/border-left|inset\s+\d/.test(readFileSync(new URL("../../src/app/components/b2/b2-informes.css", import.meta.url), "utf8")), "sin bordes laterales ni sombras interiores de acento");
});
