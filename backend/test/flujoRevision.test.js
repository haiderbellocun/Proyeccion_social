// Fase 4 · Máquina de estados de la revisión preliminar (funciones puras, sin conectar a rutas ni a la base).
// La persistencia (columnas de revisión preliminar) requiere una migración pendiente de autorización: docs/FLUJO_PREAPROBACION.md.
import test from "node:test";
import assert from "node:assert/strict";
import {
  clasificarRevision,
  etiquetaRevisionDocente,
  transicionAdmin,
  transicionRevision,
  transicionReaperturaRevision,
} from "../src/services/matrizService.js";

const v = (n) => ({ envioRevisado: n, envioActual: n });

test("clasificación: preaprobado solo si la revisión preliminar es del envío vigente", () => {
  assert.equal(clasificarRevision("enviado", { preaprobadoEnvio: 2, envioActual: 2 }), "preaprobado");
  // Reenvío (envío 3): la preaprobación del envío 2 ya no vale, sin borrarla.
  assert.equal(clasificarRevision("enviado", { preaprobadoEnvio: 2, envioActual: 3 }), "enviado");
  assert.equal(clasificarRevision("enviado", {}), "enviado");
  for (const e of ["borrador", "observado", "aprobado", "no_iniciado"]) {
    assert.equal(clasificarRevision(e, { preaprobadoEnvio: 1, envioActual: 1 }), e);
  }
});

test("flujo deshabilitado: comportamiento anterior idéntico y sin preaprobación", () => {
  assert.equal(transicionRevision("enviado", "preaprobar", { flujo: false }).codigo, "FLUJO_DESHABILITADO");
  for (const [estado, accion, comentario] of [
    ["enviado", "aprobar", ""], ["enviado", "observar", "corregir"], ["enviado", "observar", ""],
    ["borrador", "aprobar", ""], ["aprobado", "observar", "x"], ["aprobado", "aprobar", ""], ["observado", "aprobar", ""],
  ]) {
    const nuevo = transicionRevision(estado, accion, { flujo: false, comentario });
    const viejo = transicionAdmin(estado, accion === "aprobar" ? "aprobado" : "observado", { comentario });
    assert.equal(nuevo.ok, viejo.ok, `${estado}/${accion}`);
    assert.equal(nuevo.estado, viejo.estado);
    assert.equal(nuevo.codigo, viejo.codigo);
  }
});

test("flujo habilitado: transiciones permitidas", () => {
  const pre = transicionRevision("enviado", "preaprobar", { flujo: true, ...v(1) });
  assert.deepEqual([pre.ok, pre.estado, pre.evento], [true, "preaprobado", "preaprobacion"]);
  const apr = transicionRevision("preaprobado", "aprobar", { flujo: true, ...v(1) });
  assert.deepEqual([apr.ok, apr.estado, apr.evento], [true, "aprobado", "aprobacion"]);
  const obs = transicionRevision("preaprobado", "observar", { flujo: true, comentario: "Falta el acta", ...v(1) });
  assert.deepEqual([obs.ok, obs.estado, obs.evento], [true, "observado", "observacion"]);
});

test("flujo habilitado: transiciones prohibidas", () => {
  const f = (estado, accion, extra = {}) => transicionRevision(estado, accion, { flujo: true, comentario: "motivo", ...v(1), ...extra });
  assert.equal(f("borrador", "preaprobar").codigo, "NO_ENVIADO");
  assert.equal(f("no_iniciado", "aprobar").codigo, "NO_ENVIADO");
  assert.equal(f("borrador", "aprobar").codigo, "NO_ENVIADO");
  assert.equal(f("enviado", "aprobar").codigo, "PREAPROBACION_REQUERIDA", "sin saltar la revisión preliminar");
  assert.equal(f("aprobado", "preaprobar").codigo, "ESTADO_BLOQUEADO");
  assert.equal(f("aprobado", "observar").codigo, "ESTADO_BLOQUEADO");
  assert.equal(f("observado", "preaprobar").codigo, "ESTADO_INVALIDO");
  assert.equal(f("observado", "aprobar").codigo, "ESTADO_INVALIDO");
  assert.equal(f("preaprobado", "observar", { comentario: "  " }).codigo, "COMENTARIO_REQUERIDO");
  assert.equal(f("x", "borrar").http, 400);
  // Devolver desde la revisión preliminar: extensión pendiente de ratificación, deshabilitada por defecto.
  assert.equal(f("enviado", "observar").codigo, "PREAPROBACION_REQUERIDA");
  assert.equal(f("enviado", "observar", { observarSinPreliminar: true }).estado, "observado");
});

test("versión de evidencia: no se decide sobre un envío distinto del revisado", () => {
  for (const accion of ["preaprobar", "aprobar", "observar"]) {
    const t = transicionRevision("preaprobado", accion, { flujo: true, comentario: "c", envioRevisado: 1, envioActual: 2 });
    assert.equal(t.codigo, "VERSION_DESACTUALIZADA", accion);
    assert.equal(t.http, 409);
    assert.equal(transicionRevision("enviado", accion, { flujo: true, comentario: "c" }).codigo, "VERSION_DESACTUALIZADA");
  }
});

test("idempotencia: doble envío de la misma decisión no duplica eventos", () => {
  const p = transicionRevision("preaprobado", "preaprobar", { flujo: true, ...v(2) });
  assert.deepEqual([p.ok, p.sinCambios, p.evento], [true, true, null]);
  const a = transicionRevision("aprobado", "aprobar", { flujo: true, ...v(2) });
  assert.deepEqual([a.ok, a.sinCambios, a.evento], [true, true, null]);
});

test("reapertura y etiquetas del docente", () => {
  assert.equal(transicionReaperturaRevision("aprobado", { motivo: "Error en la revisión" }, { flujo: true }).limpiarPreliminar, true);
  assert.equal(transicionReaperturaRevision("aprobado", { motivo: "Error en la revisión" }, { flujo: false }).limpiarPreliminar, false);
  assert.equal(transicionReaperturaRevision("enviado", { motivo: "Error en la revisión" }, { flujo: true }).ok, false);
  assert.equal(etiquetaRevisionDocente("enviado", { flujo: false }), "Enviado");
  assert.equal(etiquetaRevisionDocente("enviado", { flujo: true }), "Enviado · en revisión preliminar");
  assert.equal(etiquetaRevisionDocente("preaprobado", { flujo: true }), "Preaprobado · en revisión definitiva");
  assert.equal(etiquetaRevisionDocente("borrador", { flujo: true }), "Pendiente de envío");
  assert.equal(etiquetaRevisionDocente("aprobado", { flujo: true }), "Aprobado");
});
