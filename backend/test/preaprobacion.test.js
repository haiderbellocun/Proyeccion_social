// Fase 4B · Pruebas unitarias (sin base de datos) del flujo de preaprobación: lista oficial de migraciones y compuertas, activación
// controlada, permisos con y sin flujo, indicadores canónicos y adaptador del contrato público de la API institucional.
import test from "node:test";
import assert from "node:assert/strict";
import { planificar } from "../scripts/migrador.js";
import { migracionesConCompuerta, migrationFiles } from "../scripts/migraciones.js";
import { estadoFlujo, exigirFlujoCoherente, flujoSolicitado, flujosActivos, reiniciarCacheFlujo } from "../src/services/flujoPreaprobacion.js";
import { PERMISOS, permisosEfectivos, puede } from "../src/services/permisos.js";
import { calcularMetricas, clasificarItem, conteosDe } from "../src/services/matrizService.js";
import { consolidar, contarClasificaciones } from "../src/services/indicadores.js";
import { contratoPublicoMetricas } from "../src/integraciones/recursos/seguimiento.js";

const F29 = "fase29_roles_responsables.sql";
const F30 = "fase30_documento_identidad.sql";
const F31 = "fase31_revision_preliminar.sql";
const hasta = (f) => new Set(migrationFiles.slice(0, migrationFiles.indexOf(f)));
const TODAS = { PROYSOCIAL_APLICAR_FASE28: "1", PROYSOCIAL_APLICAR_FASE29: "1", PROYSOCIAL_APLICAR_FASE30: "1", PROYSOCIAL_APLICAR_FASE31: "1" };
const estadoDe = (plan, f) => plan.pasos.find((p) => p.file === f).estado;

test("migraciones · fase31 es la última, con compuerta propia, después de fase29 y fase30 (orden oficial intacto)", () => {
  assert.equal(migrationFiles.at(-1), F31);
  assert.ok(migrationFiles.indexOf(F29) < migrationFiles.indexOf(F30) && migrationFiles.indexOf(F30) < migrationFiles.indexOf(F31));
  assert.equal(migracionesConCompuerta[F31], "PROYSOCIAL_APLICAR_FASE31");
  assert.equal(migracionesConCompuerta[F29], "PROYSOCIAL_APLICAR_FASE29");
  assert.equal(migracionesConCompuerta[F30], "PROYSOCIAL_APLICAR_FASE30");
  assert.equal(new Set(migrationFiles).size, migrationFiles.length);
  assert.deepEqual(planificar({ lista: migrationFiles, compuertas: migracionesConCompuerta, aplicadas: new Set() }).errores, []);
});

test("migraciones · fase31 NO se aplica con fase29 o fase30 bloqueadas, ni sin su propia autorización", () => {
  const plan = (aplicadas, env) => planificar({ lista: migrationFiles, compuertas: migracionesConCompuerta, aplicadas, env });
  // fase29 pendiente sin variable: la cola se detiene en fase29; fase31 (aun autorizada) queda bloqueada → código 3 en el ejecutor.
  const p29 = plan(hasta(F29), { ...TODAS, PROYSOCIAL_APLICAR_FASE29: undefined });
  assert.equal(p29.detenidaEn, F29);
  assert.equal(estadoDe(p29, F31), "bloqueada");
  // fase30 pendiente sin variable.
  const p30 = plan(hasta(F29), { ...TODAS, PROYSOCIAL_APLICAR_FASE30: undefined });
  assert.equal(p30.detenidaEn, F30);
  assert.equal(estadoDe(p30, F29), "aplicar");
  assert.equal(estadoDe(p30, F31), "bloqueada");
  // Sin su propia variable: espera como compuerta (código 0, «Pendiente (NO aplicada)»), aunque fase29/fase30 estén aplicadas.
  const p31 = plan(hasta(F31), {});
  assert.equal(p31.detenidaEn, F31);
  assert.equal(estadoDe(p31, F31), "compuerta");
  assert.deepEqual(p31.bloqueadas, []);
  // Solo el valor exacto "1" la abre.
  for (const v of ["true", "si", " 1"]) assert.equal(estadoDe(plan(hasta(F31), { PROYSOCIAL_APLICAR_FASE31: v }), F31), "compuerta", v);
  assert.equal(estadoDe(plan(hasta(F31), { PROYSOCIAL_APLICAR_FASE31: "1" }), F31), "aplicar");
  // Ya aplicada: no se vuelve a aplicar (segunda ejecución).
  assert.equal(estadoDe(plan(new Set(migrationFiles), TODAS), F31), "aplicada");
  // Esquema remoto conocido (fase29 y fase30 pendientes, sin variables): nada se aplica y no hay bloqueo nuevo.
  const remoto = plan(hasta(F29), {});
  assert.equal(remoto.detenidaEn, F29);
  assert.deepEqual(remoto.bloqueadas, []);
});

test("activación · desactivada por omisión; solo true/1; sin la variable no consulta la base", async () => {
  for (const v of [undefined, "", "false", "0", "si", "TRUEE"]) assert.equal(flujoSolicitado({ PROYSOCIAL_FLUJO_PREAPROBACION: v }), false, String(v));
  for (const v of ["true", "TRUE", " 1 "]) assert.equal(flujoSolicitado({ PROYSOCIAL_FLUJO_PREAPROBACION: v }), true, v);
  const sinBase = { query: () => assert.fail("no debe consultar la base con el flujo apagado") };
  assert.deepEqual(await flujosActivos(sinBase, {}), { preaprobacion: false, preaprobacion_incompatible: false });
});

const baseFalsa = ({ columnas = 3, restricciones = 2, responsables = true, auditoria = true, registro = true, registradas = [] }) => ({
  query: async (sql) => (sql.includes("to_regclass('docente_responsables')")
    ? { rows: [{ responsables, auditoria, registro, columnas, restricciones }] }
    : { rows: registradas.map((nombre) => ({ nombre })) }),
});
const ON = { PROYSOCIAL_FLUJO_PREAPROBACION: "true" };

test("activación · solicitada sobre esquema incompatible ⇒ rechazada explícitamente (503), nunca un flujo distinto en silencio", async () => {
  const casos = [
    [{ columnas: 0, restricciones: 0, registradas: [F29] }, /columnas de preaprobación/],
    [{ registradas: [F29] }, /registro de fase31/],
    [{ registradas: [F31] }, /registro de fase29/],
    [{ responsables: false, auditoria: false, registradas: [F29, F31] }, /fase29/],
    [{ restricciones: 1, registradas: [F29, F31] }, /restricciones/],
    [{ registro: false }, /registro de fase29/],
  ];
  for (const [esquema, motivo] of casos) {
    reiniciarCacheFlujo();
    const e = await estadoFlujo(baseFalsa(esquema), ON);
    assert.deepEqual([e.solicitado, e.activo, e.incompatible], [true, false, true]);
    assert.match(e.faltantes.join(" | "), motivo);
    reiniciarCacheFlujo();
    await assert.rejects(exigirFlujoCoherente(baseFalsa(esquema), ON), (err) => err.status === 503 && err.codigo === "FLUJO_ESQUEMA_INCOMPATIBLE");
    reiniciarCacheFlujo();
    assert.deepEqual(await flujosActivos(baseFalsa(esquema), ON), { preaprobacion: false, preaprobacion_incompatible: true });
  }
  reiniciarCacheFlujo();
  const ok = await estadoFlujo(baseFalsa({ registradas: [F29, F31] }), ON);
  assert.deepEqual([ok.activo, ok.incompatible], [true, false]);
  reiniciarCacheFlujo();
});

test("permisos · sin flujo, comportamiento de la fase 3; con flujo activo, pasante preaprueba y analista aprueba/observa", () => {
  const ON_F = { flujos: { preaprobacion: true } };
  for (const p of ["revision.preliminar", "revision.aprobar"]) for (const rol of ["admin", "coordinacion", "gestor", "analista", "pasante", "docente"]) {
    assert.equal(puede(rol, p), false, `${rol} ${p} sin flujo`);
  }
  assert.deepEqual(PERMISOS["revision.observar"], ["admin"]);
  const matriz = {
    admin: ["revision.preliminar", "revision.aprobar", "revision.observar", "revision.decidir"],
    pasante: ["revision.preliminar"],
    analista: ["revision.aprobar", "revision.observar"],
    gestor: [], coordinacion: [], docente: [],
  };
  for (const [rol, esperadas] of Object.entries(matriz)) {
    for (const p of ["revision.preliminar", "revision.aprobar", "revision.observar", "revision.decidir", "revision.calificar"]) {
      assert.equal(puede(rol, p, ON_F), esperadas.includes(p), `${rol} ${p} con flujo`);
    }
    // El resto de la matriz no cambia con el flujo (gestor y coordinación conservan exactamente la fase 3).
    const resto = (opts) => permisosEfectivos(rol, opts).filter((p) => !["revision.preliminar", "revision.aprobar", "revision.observar"].includes(p));
    assert.deepEqual(resto(ON_F), resto({}), rol);
  }
  // Flujo solicitado pero incompatible = apagado para los permisos.
  assert.equal(puede("analista", "revision.aprobar", { flujos: { preaprobacion: false, preaprobacion_incompatible: true } }), false);
  assert.equal(puede("pasante", "fechas.modificar", ON_F) || puede("analista", "entregables.modificar", ON_F), false);
});

const item = (estado_revision, extra = {}) => ({ entregable_id: 1, completado: estado_revision !== "borrador", estado_revision, fecha_fin: "2026-01-10", horas: 2, ...extra });

test("indicadores · una preaprobación no suma al avance real ni al cumplimiento; cuenta como reportada y una sola vez", () => {
  const hoy = "2026-12-22";
  const conFlujo = [
    item("enviado", { preaprobado_envio: 1, num_envios: 1 }), // preaprobado vigente
    item("enviado", { preaprobado_envio: 1, num_envios: 2 }), // reenviado: preaprobación invalidada → pendiente preliminar
    item("enviado", { preaprobado_envio: null, num_envios: 1 }),
    item("aprobado", { preaprobado_envio: 1, num_envios: 1 }),
    item("observado", { preaprobado_envio: 1, num_envios: 1 }),
  ];
  const sinFlujo = conFlujo.map(({ preaprobado_envio, ...r }) => r);
  const mOn = calcularMetricas(conFlujo, hoy);
  const mOff = calcularMetricas(sinFlujo, hoy);
  // Fórmulas idénticas con y sin flujo.
  for (const k of ["avance_real_pct", "cumplimiento_pct", "avance_reportado_pct", "semaforo", "en_revision", "aprobados", "reportados", "vencidos"]) {
    assert.deepEqual(mOn.indicadores[k], mOff.indicadores[k], k);
  }
  assert.equal(mOn.indicadores.aprobados, 1);
  assert.equal(mOn.indicadores.reportados, 4);
  assert.equal(mOn.indicadores.en_revision, 3);
  assert.equal(mOn.indicadores.preaprobados, 1);
  assert.equal(mOn.indicadores.pendientes_revision_definitiva, 1);
  assert.equal(mOn.indicadores.pendientes_revision_preliminar, 2);
  assert.equal(mOn.indicadores.pendientes_revision_preliminar + mOn.indicadores.pendientes_revision_definitiva, mOn.indicadores.en_revision);
  // Sin flujo: contrato v1 exacto (preaprobados null, sin claves nuevas).
  assert.equal(mOff.indicadores.preaprobados, null);
  assert.equal("pendientes_revision_preliminar" in mOff.indicadores, false);
  assert.equal("preaprobado" in clasificarItem(sinFlujo[0], hoy), false);
  // Preaprobar el tercero no cambia avance ni cumplimiento.
  const otro = calcularMetricas(conFlujo.map((x, i) => (i === 2 ? { ...x, preaprobado_envio: 1 } : x)), hoy);
  assert.equal(otro.indicadores.avance_real_pct, mOn.indicadores.avance_real_pct);
  assert.equal(otro.indicadores.cumplimiento_pct, mOn.indicadores.cumplimiento_pct);
  assert.equal(otro.indicadores.preaprobados, 2);
});

test("indicadores · consolidado ponderado con preaprobaciones (suma de conteos; sin flujo en ningún conjunto ⇒ null)", () => {
  const hoy = "2026-12-22";
  const a = calcularMetricas([item("enviado", { preaprobado_envio: 1, num_envios: 1 }), item("aprobado", { preaprobado_envio: null, num_envios: 1 })], hoy);
  const b = calcularMetricas([item("enviado", { preaprobado_envio: null, num_envios: 1 }), item("enviado", { preaprobado_envio: null, num_envios: 1 }), item("aprobado", { preaprobado_envio: null, num_envios: 1 })], hoy);
  const c = consolidar([conteosDe(a), conteosDe(b)]);
  assert.equal(c.programados, 5);
  assert.equal(c.avance_real_pct, 40);
  assert.equal(c.preaprobados, 1);
  assert.equal(c.pendientes_revision_preliminar, 2);
  assert.equal(c.pendientes_revision_definitiva, 1);
  const sin = consolidar([conteosDe(calcularMetricas([item("enviado")], hoy))]);
  assert.equal(sin.preaprobados, null);
  assert.equal("pendientes_revision_preliminar" in sin, false);
  assert.equal(contarClasificaciones([]).preaprobados, undefined);
});

test("API institucional · el adaptador conserva el contrato publicado aunque el motor interno traiga campos de revisión", () => {
  const m = calcularMetricas([item("enviado", { preaprobado_envio: 1, num_envios: 1 })], "2026-12-22");
  assert.equal(m.indicadores.preaprobados, 1);
  const pub = contratoPublicoMetricas(m);
  assert.equal(pub.indicadores.preaprobados, null);
  assert.equal("pendientes_revision_preliminar" in pub.indicadores, false);
  assert.equal("pendientes_revision_definitiva" in pub.indicadores, false);
  const v1 = calcularMetricas([item("enviado")], "2026-12-22");
  assert.deepEqual(Object.keys(pub.indicadores).sort(), Object.keys(v1.indicadores).sort());
  assert.deepEqual(contratoPublicoMetricas(v1), v1);
});
