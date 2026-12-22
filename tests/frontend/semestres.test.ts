// P0-01 · Contrato de GET /admin/semestres en el cliente (src/app/lib/semestreConsulta.ts). Sin navegador: node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { CLAVE, leerSemestres, semestresAutorizados } from "../../src/app/lib/semestreConsulta.ts";
import { CLAVES_SESION } from "../../src/app/config/auth.ts";

// Forma exacta que responde el backend (backend/src/routes/admin.js, GET /semestres).
const RESPUESTA = {
  semestres: ["2027A", "2026B", "2026A"],
  detalle: [
    { codigo: "2027A", activo: false, estado_periodo: "futuro" },
    { codigo: "2026B", activo: true, estado_periodo: "en_curso" },
    { codigo: "2026A", activo: false, estado_periodo: "cerrado" },
  ],
  activo: { codigo: "2026B", activo: true },
  hoy: "2026-12-22",
};

test("regresión: la lista de códigos (textos) produce opciones; el análisis anterior (x.codigo) las dejaba vacías", () => {
  const anterior = (RESPUESTA.semestres as unknown as { codigo?: string }[]).map((x) => x.codigo).filter(Boolean);
  assert.deepEqual(anterior, [], "así fallaba ReportReview.tsx:151");
  const { codigos, activo, detalle } = leerSemestres(RESPUESTA);
  assert.deepEqual(codigos, ["2027A", "2026B", "2026A"], "orden del servidor");
  assert.equal(activo, "2026B");
  assert.equal(detalle.get("2026A")?.estado_periodo, "cerrado");
});

test("tolerante: lista suelta, objetos { codigo }, repetidos, vacíos y respuestas inválidas", () => {
  assert.deepEqual(leerSemestres(["2026A", " 2026B ", "", "2026A"]).codigos, ["2026A", "2026B"]);
  assert.deepEqual(leerSemestres({ semestres: [{ codigo: "2026B" }, { codigo: null }] }).codigos, ["2026B"]);
  for (const malo of [null, undefined, 42, "x", {}, { semestres: "2026B" }]) {
    assert.deepEqual(leerSemestres(malo), { codigos: [], detalle: new Map(), activo: "" }, JSON.stringify(malo));
  }
  // Sin `activo` explícito se toma del detalle.
  assert.equal(leerSemestres({ semestres: ["A"], detalle: [{ codigo: "A", activo: true }] }).activo, "A");
});

test("semestres autorizados: con seguimiento.historico todos; sin él solo el activo (el servidor rechaza los demás)", () => {
  const { codigos, activo } = leerSemestres(RESPUESTA);
  assert.deepEqual(semestresAutorizados(codigos, activo, true), codigos);
  assert.deepEqual(semestresAutorizados(codigos, activo, false), ["2026B"]);
  assert.deepEqual(semestresAutorizados(codigos, "", false), [], "sin semestre activo no se ofrece ninguno");
});

test("el semestre elegido es contexto del usuario: se borra con la sesión", () => {
  assert.ok(CLAVES_SESION.session.includes(CLAVE));
});
