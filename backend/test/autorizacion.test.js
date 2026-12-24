// Fase 3 · Permisos granulares y autorización por RECURSO (IDOR/BOLA), sin base de datos: la relación recurso → docente/semestre se simula con
// una base falsa que responde como PostgreSQL. Las pruebas contra la base real están en test/integration/autorizacion-alcance.integration.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { PERMISOS, ROLES, TIPOS_RECURSO, autorizarRecurso, consultaHistorico, permisoDeRuta, permisosDe, puede, relacionDeRecurso } from "../src/services/permisos.js";

const ACTIVO = "2088A";
const ANTERIOR = "2087B";
/** Base falsa: semestre activo + tabla de recursos { tipo:id → filas {docente_id, semestre} }. */
function baseFalsa(recursos) {
  return {
    consultas: 0,
    async query(sql, params) {
      this.consultas += 1;
      if (/FROM semestres WHERE activo/.test(sql)) return { rows: [{ codigo: ACTIVO }] };
      const tipo = /entregable_evidencias ev/.test(sql) ? "evidencia" : /UNION ALL/.test(sql) ? "proyecto" : /FROM usuarios u/.test(sql) ? "plantilla_docente" : "entregable";
      const clave = tipo === "plantilla_docente" ? `${tipo}:${params[0]}:${params[1]}` : `${tipo}:${params[0]}`;
      return { rows: recursos[clave] ?? [] };
    },
  };
}
const sesion = (rol, docentes = [], extra = {}) => ({
  user: { id: 900, rol },
  alcance: rol === "admin" || rol === "coordinacion" ? { global: true } : { global: false, semestre: ACTIVO, docentes: new Set(docentes) },
  ...extra,
});
const RECURSOS = {
  "entregable:10": [{ docente_id: 1, semestre: ACTIVO }], // d1, semestre activo
  "entregable:11": [{ docente_id: 2, semestre: ACTIVO }], // d2
  "entregable:12": [{ docente_id: 1, semestre: ANTERIOR }], // d1, semestre anterior
  "entregable:13": [{ docente_id: 1, semestre: null }], // d1, sin plantilla (sin semestre atribuible)
  "evidencia:50": [{ docente_id: 1, semestre: ACTIVO }],
  "evidencia:51": [{ docente_id: 2, semestre: ACTIVO }],
  "proyecto:7": [{ docente_id: 2, semestre: null }, { docente_id: 1, semestre: null }], // responsable d2, colaborador d1
  "proyecto:8": [{ docente_id: 2, semestre: null }],
  "plantilla_docente:30:1": [{ docente_id: 1, semestre: ACTIVO }],
};

test("1/28 · capacidades granulares: el admin técnico conserva todo; aprobar y observar siguen siendo solo suyos; preliminar y calificar no son de nadie", () => {
  for (const p of ["usuarios.gestionar", "semestres.gestionar", "sistema.administrar", "revision.decidir", "revision.observar", "fechas.modificar", "entregables.modificar", "panel.global", "seguimiento.historico"]) {
    assert.ok(puede("admin", p), p);
  }
  assert.deepEqual(PERMISOS["revision.decidir"], ["admin"]);
  assert.deepEqual(PERMISOS["revision.observar"], ["admin"]);
  assert.deepEqual(PERMISOS["revision.preliminar"], [], "fase 4: el estado preaprobado no existe todavía");
  assert.deepEqual(PERMISOS["revision.calificar"], [], "no existe función de calificación");
  assert.deepEqual(PERMISOS["fechas.modificar"], ["admin", "coordinacion", "gestor"]);
  assert.deepEqual(PERMISOS["entregables.modificar"], ["admin", "coordinacion", "gestor"]);
  for (const r of ROLES) if (r !== "admin") assert.ok(!puede(r, "revision.decidir") && !puede(r, "revision.observar"), `${r} no aprueba ni observa`);
});

test("2-12 · política por perfil (efectiva en la fase 3)", () => {
  // Coordinación: global, histórico, asignaciones y modificaciones operativas; nada técnico.
  for (const p of ["panel.global", "seguimiento.historico", "responsables.asignar", "fechas.modificar", "revision.consultar"]) assert.ok(puede("coordinacion", p), p);
  for (const p of ["usuarios.gestionar", "semestres.gestionar", "sistema.administrar", "notificaciones.admin"]) assert.ok(!puede("coordinacion", p), p);
  // Gestor: consulta + modifica fechas/entregables operativos de su alcance; no plantillas, roles ni configuración.
  for (const p of ["seguimiento.consultar", "docentes.consultar", "revision.consultar", "fechas.modificar", "entregables.modificar"]) assert.ok(puede("gestor", p), p);
  for (const p of ["sistema.administrar", "usuarios.gestionar", "responsables.asignar", "panel.global", "seguimiento.historico"]) assert.ok(!puede("gestor", p), p);
  // Analista: solo consulta.
  for (const p of ["seguimiento.consultar", "docentes.consultar", "revision.consultar"]) assert.ok(puede("analista", p), p);
  for (const p of ["fechas.modificar", "entregables.modificar", "responsables.asignar", "usuarios.gestionar"]) assert.ok(!puede("analista", p), p);
  // Pasante: consulta operativa mínima, sin responsables, sin consolidados institucionales y sin modificaciones.
  assert.deepEqual(permisosDe("pasante"), ["seguimiento.consultar", "docentes.consultar", "iniciativas.consultar", "revision.consultar"]);
  // Histórico: solo admin y coordinación.
  assert.deepEqual(ROLES.filter(consultaHistorico), ["admin", "coordinacion"]);
});

test("rutas: el ajuste individual exige fechas.modificar; restablecer, plantillas globales y decisiones siguen siendo del admin técnico", () => {
  assert.equal(permisoDeRuta("PUT", "/docentes/5/plantillas/9/excepcion"), "fechas.modificar");
  assert.equal(permisoDeRuta("DELETE", "/docentes/5/plantillas/9/excepcion"), "sistema.administrar");
  for (const [m, r] of [["PUT", "/plantillas/3"], ["POST", "/grupos-matriz/3/plantillas"], ["PUT", "/plantillas/actualizacion-masiva"], ["POST", "/plantillas/actualizacion-masiva/preview"],
    ["PUT", "/grupos-matriz/3"], ["PUT", "/docentes/5/grupo-matriz"], ["PUT", "/usuarios/5"], ["DELETE", "/proyectos/5"], ["PUT", "/docentes/5/plantillas/9/excepcion/extra"]]) {
    assert.equal(permisoDeRuta(m, r), "sistema.administrar", `${m} ${r}`);
  }
  // Fase 4B (cambio intencional): la decisión definitiva se guarda con revision.observar —la capacidad que tiene todo perfil que decide en
  // ambos flujos— y el manejador exige además revision.decidir (flujo apagado) o revision.aprobar (activo). Con el flujo apagado sigue
  // siendo SOLO del administrador técnico: se comprueba rol por rol.
  assert.equal(permisoDeRuta("PUT", "/reportes-revision/5"), "revision.observar");
  for (const rol of ["coordinacion", "gestor", "analista", "pasante", "docente"]) {
    assert.equal(puede(rol, permisoDeRuta("PUT", "/reportes-revision/5")), false, rol);
    assert.equal(puede(rol, "revision.decidir"), false, rol);
  }
  assert.equal(puede("admin", "revision.observar") && puede("admin", "revision.decidir"), true);
  assert.equal(permisoDeRuta("POST", "/reportes-revision/5/reabrir"), "revision.decidir");
  assert.equal(permisoDeRuta("POST", "/reportes-revision/5/preaprobar"), "revision.preliminar");
  // No hay endpoints de exportación: cualquiera futuro cae en denegación por defecto hasta declararse.
  assert.equal(permisoDeRuta("GET", "/exportaciones/seguimiento.csv"), "sistema.administrar");
});

test("15/17 · entregable y evidencia: se resuelven al docente y al semestre REALES; fuera de alcance o de otro semestre → null (404)", async () => {
  const db = baseFalsa(RECURSOS);
  const gestor = sesion("gestor", [1]);
  assert.ok(await autorizarRecurso(db, gestor, "entregable", 10));
  assert.equal(await autorizarRecurso(db, gestor, "entregable", 11), null, "docente no asignado");
  assert.equal(await autorizarRecurso(db, gestor, "entregable", 12), null, "semestre anterior de un docente asignado");
  assert.equal(await autorizarRecurso(db, gestor, "entregable", 13), null, "sin semestre atribuible");
  assert.equal(await autorizarRecurso(db, gestor, "entregable", 999), null, "inexistente: igual que fuera de alcance");
  for (const malo of [0, -1, "1 OR 1=1", "abc", null, 1.5]) assert.equal(await autorizarRecurso(db, gestor, "entregable", malo), null, String(malo));
  assert.ok(await autorizarRecurso(db, gestor, "evidencia", 50));
  assert.equal(await autorizarRecurso(db, gestor, "evidencia", 51), null);
  // Coordinación (histórico) ve el semestre anterior; el admin también.
  assert.ok(await autorizarRecurso(db, sesion("coordinacion"), "entregable", 12));
  assert.ok(await autorizarRecurso(db, sesion("admin"), "entregable", 13));
  // Un docente o una sesión sin alcance cargado no pasan nunca por aquí.
  assert.equal(await autorizarRecurso(db, { user: { id: 1, rol: "docente" }, alcance: { global: true } }, "entregable", 10), null);
  assert.equal(await autorizarRecurso(db, { user: { id: 1, rol: "gestor" } }, "entregable", 10), null);
});

test("16 · iniciativa: visible si el responsable o un colaborador está en el alcance; no depende del semestre", async () => {
  const db = baseFalsa(RECURSOS);
  assert.ok(await autorizarRecurso(db, sesion("analista", [1]), "proyecto", 7), "colaborador asignado");
  assert.equal(await autorizarRecurso(db, sesion("analista", [1]), "proyecto", 8), null);
  assert.equal(await autorizarRecurso(db, sesion("pasante", []), "proyecto", 7), null, "21 · sin docentes asignados no hay acceso a nada");
  const rel = await relacionDeRecurso(db, "proyecto", 7);
  assert.deepEqual(rel, { existe: true, docentes: [2, 1], semestre: null });
});

test("14 · ajuste individual: la plantilla debe ser del grupo del docente indicado (no se confía en el par enviado)", async () => {
  const db = baseFalsa(RECURSOS);
  assert.ok(await autorizarRecurso(db, sesion("gestor", [1]), "plantilla_docente", 30, 1));
  assert.equal(await autorizarRecurso(db, sesion("gestor", [1]), "plantilla_docente", 30, 2), null, "plantilla de otro docente/grupo");
  assert.equal(await autorizarRecurso(db, sesion("gestor", [2]), "plantilla_docente", 30, 1), null, "docente fuera de alcance");
  await assert.rejects(relacionDeRecurso(db, "usuario", 1), /desconocido/);
  assert.deepEqual([...TIPOS_RECURSO].sort(), ["entregable", "evidencia", "plantilla_docente", "proyecto"]);
});

test("20 · rendimiento: una consulta por recurso (más la del semestre activo solo si la sesión no la trae)", async () => {
  const db = baseFalsa(RECURSOS);
  await autorizarRecurso(db, sesion("gestor", [1]), "entregable", 10);
  assert.equal(db.consultas, 1);
});
