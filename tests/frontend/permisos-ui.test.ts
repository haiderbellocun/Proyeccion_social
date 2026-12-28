// P1-01 · La interfaz solo ofrece lo que el SERVIDOR permite. Usa la matriz real del backend (backend/src/services/permisos.js) para cada rol;
// no duplica permisos. Sin navegador: node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACCIONES, flujoPreaprobacionActivo, permisoDePantalla, puedeAbrir, puedeHacer } from "../../src/app/config/permisosUi.ts";
import { permisoDeRuta, permisosDe, permisosEfectivos, ROLES } from "../../backend/src/services/permisos.js";

const sesion = (rol: string) => ({ permisos: permisosDe(rol) });

test("cada pantalla de routes.tsx conserva el permiso que tenía (el mapa es la única fuente)", () => {
  const esperado: Record<string, string> = {
    revision: "revision.consultar", reportes: "panel.global", avance: "seguimiento.consultar", responsables: "responsables.consultar",
    "docentes/:docenteId/matriz": "docentes.consultar", indicadores: "panel.global", "importar-matriz": "sistema.administrar", sistema: "sistema.administrar",
    informes: "reportes.exportar", // fase 7
  };
  const rutas = readFileSync(new URL("../../src/app/routes.tsx", import.meta.url), "utf8");
  const usadas = [...rutas.matchAll(/element: P\("([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(usadas.sort(), Object.keys(esperado).sort(), "toda pantalla con permiso está cubierta");
  for (const [ruta, permiso] of Object.entries(esperado)) assert.equal(permisoDePantalla(`/admin/${ruta}`), permiso, ruta);
  assert.equal(permisoDePantalla("/admin"), "panel.global");
  assert.equal(permisoDePantalla("/admin/sistema?tab=plantillas&grupo=3"), "sistema.administrar", "ignora la query");
  assert.equal(permisoDePantalla("/admin/desconocida"), null);
});

test("casos de la auditoría: botones y enlaces que antes terminaban en «sin acceso» o 403", () => {
  // «Importar matriz» y los atajos a Administración: solo el administrador técnico.
  for (const rol of ROLES) {
    assert.equal(puedeAbrir(sesion(rol), "/admin/importar-matriz"), rol === "admin", `importar · ${rol}`);
    assert.equal(puedeAbrir(sesion(rol), "/admin/sistema?tab=tareas"), rol === "admin", `sistema · ${rol}`);
  }
  // La bandeja de revisión. Fase 3 (cambio intencional): el pasante también la abre (consulta de evidencias de su alcance, sin decidir).
  for (const rol of ["admin", "coordinacion", "gestor", "analista", "pasante"]) assert.equal(puedeAbrir(sesion(rol), "/admin/revision"), true, rol);
  assert.equal(puedeAbrir(sesion("docente"), "/admin/revision?reporte=9"), false);
  // Indicadores (pantalla global): gestor, analista y pasante no.
  for (const rol of ["gestor", "analista", "pasante"]) assert.equal(puedeAbrir(sesion(rol), "/admin/indicadores"), false, rol);
  // Ruta administrativa desconocida: oculta (denegación por defecto). Las del portal docente no se filtran aquí.
  assert.equal(puedeAbrir(sesion("admin"), "/admin/otra"), false);
  assert.equal(puedeAbrir(null, "/docente/perfil"), true);
  assert.equal(puedeAbrir(null, "/admin/avance"), false);
});

test("acciones: el permiso declarado coincide con el que aplica el servidor a su endpoint", () => {
  assert.equal(ACCIONES.notificarDocente, permisoDeRuta("POST", "/notificaciones"), "POST /admin/notificaciones");
  // Fase 4B (cambio intencional): la guardia del PUT exige revision.observar y el manejador exige además revision.decidir para aprobar
  // (flujo apagado). Quien ve el botón «Aprobar» pasa la guardia y el manejador; nadie más.
  assert.equal(ACCIONES.observarRevision, permisoDeRuta("PUT", "/reportes-revision/5"));
  for (const rol of ROLES) {
    if (puedeHacer(sesion(rol), "decidirRevision")) assert.ok(puedeHacer(sesion(rol), "observarRevision"), `aprobar ⇒ pasa la guardia · ${rol}`);
  }
  for (const rol of ROLES) {
    assert.equal(puedeHacer(sesion(rol), "notificarDocente"), rol === "admin", `notificar · ${rol}`);
    assert.equal(puedeHacer(sesion(rol), "consultarHistorico"), ["admin", "coordinacion"].includes(rol), `histórico · ${rol}`);
  }
});

test("fase 3 · cada acción de la interfaz usa el permiso que el servidor aplica a su endpoint, y cada perfil ve exactamente las suyas", () => {
  assert.equal(ACCIONES.observarRevision, "revision.observar");
  assert.equal(ACCIONES.reabrirEntregable, permisoDeRuta("POST", "/reportes-revision/5/reabrir"));
  assert.equal(ACCIONES.modificarFechas, permisoDeRuta("PUT", "/docentes/3/plantillas/9/excepcion"));
  assert.equal(ACCIONES.restablecerAjuste, permisoDeRuta("DELETE", "/docentes/3/plantillas/9/excepcion"));
  const esperado: Record<string, string[]> = {
    decidirRevision: ["admin"], observarRevision: ["admin"], reabrirEntregable: ["admin"], restablecerAjuste: ["admin"],
    modificarFechas: ["admin", "coordinacion", "gestor"], modificarEntregable: ["admin", "coordinacion", "gestor"], consultarHistorico: ["admin", "coordinacion"],
  };
  for (const [accion, roles] of Object.entries(esperado)) {
    assert.deepEqual(ROLES.filter((r) => puedeHacer(sesion(r), accion as keyof typeof ACCIONES)), roles, accion);
  }
  // Fase 4B (cambio intencional; antes: «ningún botón de preaprobación todavía»): las acciones existen, pero con el flujo APAGADO
  // ningún perfil las recibe del servidor, así que la interfaz no las ofrece.
  for (const accion of ["preaprobarRevision", "aprobarRevision"] as const) {
    assert.deepEqual(ROLES.filter((r) => puedeHacer(sesion(r), accion)), [], accion);
  }
  // La bandeja no ofrece «Todos los semestres» a quien no consulta el histórico (el servidor resuelve siempre el activo).
  const rr = readFileSync(new URL("../../src/app/pages/ReportReview.tsx", import.meta.url), "utf8");
  assert.match(rr, /puedeHacer\(readCurrentUser\(\), "consultarHistorico"\)\s*\n?\s*\? <><option value="Todos">Todos los semestres<\/option>/);
});

test("fase 4B · con el flujo ACTIVO la interfaz ofrece exactamente lo que el servidor concede (preaprobar, aprobar, observar)", () => {
  const flujos = { preaprobacion: true };
  const conFlujo = (rol: string) => ({ permisos: permisosEfectivos(rol, { flujos }), flujos });
  assert.equal(ACCIONES.preaprobarRevision, permisoDeRuta("POST", "/reportes-revision/5/preaprobar"));
  assert.equal(ACCIONES.aprobarRevision, "revision.aprobar");
  const esperado: Record<string, string[]> = {
    preaprobarRevision: ["admin", "pasante"],
    aprobarRevision: ["admin", "analista"],
    observarRevision: ["admin", "analista"],
    // Sin cambios respecto de la fase 3:
    decidirRevision: ["admin"], reabrirEntregable: ["admin"], modificarFechas: ["admin", "coordinacion", "gestor"], modificarEntregable: ["admin", "coordinacion", "gestor"],
  };
  for (const [accion, roles] of Object.entries(esperado)) {
    assert.deepEqual(ROLES.filter((r) => puedeHacer(conFlujo(r), accion as keyof typeof ACCIONES)), roles, accion);
  }
  // La guardia de la decisión definitiva (PUT) deja pasar exactamente a quien aprueba u observa.
  assert.deepEqual(ROLES.filter((r) => permisosEfectivos(r, { flujos }).includes(permisoDeRuta("PUT", "/reportes-revision/5"))), ["admin", "analista"]);
  assert.equal(flujoPreaprobacionActivo(conFlujo("pasante")), true);
  assert.equal(flujoPreaprobacionActivo(sesion("pasante")), false);
  // La bandeja decide los botones con el flujo y el estado operativo (sin botones de aprobación para el pasante).
  const rr = readFileSync(new URL("../../src/app/pages/ReportReview.tsx", import.meta.url), "utf8");
  assert.match(rr, /const puedePre = flujo && r\.operativo === "pendiente_preliminar" && puedeHacer\(u, "preaprobarRevision"\)/);
  assert.match(rr, /const puedeAprobar = flujo \? r\.operativo === "preaprobado" && puedeHacer\(u, "aprobarRevision"\) : puedeHacer\(u, "decidirRevision"\)/);
});

test("la interfaz no concede nada que el servidor no conceda (ninguna pantalla abierta sin el permiso de su API principal)", () => {
  const api: Record<string, [string, string]> = {
    "/admin/revision": ["GET", "/reportes-revision"], "/admin/reportes": ["GET", "/metricas"], "/admin/avance": ["GET", "/seguimiento"],
    "/admin/responsables": ["GET", "/responsables"], "/admin/indicadores": ["GET", "/indicadores-grupo"], "/admin/importar-matriz": ["POST", "/importaciones/analizar"],
    "/admin/sistema": ["GET", "/usuarios"], "/admin/docentes/7/matriz": ["GET", "/docentes/7/matriz"],
  };
  for (const rol of ROLES) {
    const p = permisosDe(rol);
    for (const [pantalla, [m, ruta]] of Object.entries(api)) {
      if (puedeAbrir({ permisos: p }, pantalla)) assert.ok(p.includes(permisoDeRuta(m, ruta)), `${rol} abre ${pantalla} pero el servidor exige ${permisoDeRuta(m, ruta)}`);
    }
  }
});
