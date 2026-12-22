// P1-01 · La interfaz solo ofrece lo que el SERVIDOR permite. Usa la matriz real del backend (backend/src/services/permisos.js) para cada rol;
// no duplica permisos. Sin navegador: node --test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACCIONES, permisoDePantalla, puedeAbrir, puedeHacer } from "../../src/app/config/permisosUi.ts";
import { permisoDeRuta, permisosDe, ROLES } from "../../backend/src/services/permisos.js";

const sesion = (rol: string) => ({ permisos: permisosDe(rol) });

test("cada pantalla de routes.tsx conserva el permiso que tenía (el mapa es la única fuente)", () => {
  const esperado: Record<string, string> = {
    revision: "revision.consultar", reportes: "panel.global", avance: "seguimiento.consultar", responsables: "responsables.consultar",
    "docentes/:docenteId/matriz": "docentes.consultar", indicadores: "panel.global", "importar-matriz": "sistema.administrar", sistema: "sistema.administrar",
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
  assert.equal(ACCIONES.decidirRevision, permisoDeRuta("PUT", "/reportes-revision/5"));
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
  // Ningún botón de preaprobación todavía (fase 4).
  assert.ok(!Object.values(ACCIONES).includes("revision.preliminar"));
  // La bandeja no ofrece «Todos los semestres» a quien no consulta el histórico (el servidor resuelve siempre el activo).
  const rr = readFileSync(new URL("../../src/app/pages/ReportReview.tsx", import.meta.url), "utf8");
  assert.match(rr, /puedeHacer\(readCurrentUser\(\), "consultarHistorico"\)\s*\n?\s*\? <><option value="Todos">Todos los semestres<\/option>/);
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
