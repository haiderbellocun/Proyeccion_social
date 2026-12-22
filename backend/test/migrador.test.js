// P0-03 · Planificación del ejecutor de migraciones (sin base de datos): orden, compuertas, bloqueos y validación de la lista.
import test from "node:test";
import assert from "node:assert/strict";
import { planificar } from "../scripts/migrador.js";

const L = ["m1.sql", "m2.sql", "m3.sql", "m4.sql"];
const estados = (plan) => Object.fromEntries(plan.pasos.map((p) => [p.file, p.estado]));

test("orden determinista: el de la lista, no el del directorio ni el del registro", () => {
  const p = planificar({ lista: L, aplicadas: new Set(), existentes: new Set(["m4.sql", "m2.sql", "m1.sql", "m3.sql"]) });
  assert.deepEqual(p.pasos.map((x) => x.file), L);
  assert.ok(p.pasos.every((x) => x.estado === "aplicar"));
  assert.deepEqual(p.errores, []);
});

test("compuerta sin definir al final: se espera sin bloquear (compatibilidad con el despliegue actual)", () => {
  const p = planificar({ lista: L, compuertas: { "m3.sql": "G3", "m4.sql": "G4" }, aplicadas: new Set(["m1.sql", "m2.sql"]), env: {} });
  assert.deepEqual(estados(p), { "m1.sql": "aplicada", "m2.sql": "aplicada", "m3.sql": "compuerta", "m4.sql": "compuerta" });
  assert.equal(p.detenidaEn, "m3.sql");
  assert.deepEqual(p.bloqueadas, []);
});

test("compuerta sin definir detiene las posteriores: sin compuerta o con su variable definida quedan BLOQUEADAS", () => {
  const p = planificar({ lista: L, compuertas: { "m2.sql": "G2", "m4.sql": "G4" }, aplicadas: new Set(["m1.sql"]), env: { G4: "1" } });
  assert.deepEqual(estados(p), { "m1.sql": "aplicada", "m2.sql": "compuerta", "m3.sql": "bloqueada", "m4.sql": "bloqueada" });
  assert.equal(p.detenidaEn, "m2.sql");
  assert.deepEqual(p.bloqueadas, ["m3.sql", "m4.sql"]);
});

test("compuerta definida se aplica en su turno; solo el valor exacto \"1\" la abre", () => {
  const p = planificar({ lista: L, compuertas: { "m2.sql": "G2" }, aplicadas: new Set(), env: { G2: "1" } });
  assert.ok(p.pasos.every((x) => x.estado === "aplicar"));
  for (const v of ["true", "0", "", " 1", "yes"]) {
    assert.equal(planificar({ lista: L, compuertas: { "m2.sql": "G2" }, aplicadas: new Set(), env: { G2: v } }).detenidaEn, "m2.sql", `G2=${JSON.stringify(v)}`);
  }
});

test("lista inválida: archivo inexistente, repetido o compuerta huérfana ⇒ errores (no se aplica nada)", () => {
  const p = planificar({ lista: ["m1.sql", "m2.sql", "m1.sql"], compuertas: { "mx.sql": "GX" }, aplicadas: new Set(), existentes: new Set(["m1.sql"]) });
  assert.equal(p.errores.length, 3, p.errores.join(" | "));
  assert.match(p.errores.join(" "), /m1\.sql aparece repetida/);
  assert.match(p.errores.join(" "), /m2\.sql está en la lista pero el archivo no existe/);
  assert.match(p.errores.join(" "), /GX apunta a mx\.sql/);
});

test("advertencias: archivos fuera de la lista, registros desconocidos y orden histórico irregular", () => {
  const p = planificar({
    lista: ["m1.sql", "m2.sql", "m3.sql"], compuertas: { "m2.sql": "G2" },
    aplicadas: new Set(["m1.sql", "m3.sql", "viejo.sql"]), existentes: new Set(["m1.sql", "m2.sql", "m3.sql", "suelto.sql"]),
  });
  assert.deepEqual(p.errores, []);
  const a = p.advertencias.join(" | ");
  assert.match(a, /suelto\.sql no está en la lista oficial/);
  assert.match(a, /viejo\.sql, que este código no conoce/);
  assert.match(a, /m3\.sql está registrada aunque una migración anterior sigue pendiente/);
  // m3 ya aplicada no se toca; m2 espera su compuerta sin bloquear nada.
  assert.deepEqual(estados(p), { "m1.sql": "aplicada", "m2.sql": "compuerta", "m3.sql": "aplicada" });
  assert.deepEqual(p.bloqueadas, []);
});
