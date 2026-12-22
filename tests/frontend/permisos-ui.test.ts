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
  // La bandeja de revisión: el pasante no la tiene.
  assert.equal(puedeAbrir(sesion("pasante"), "/admin/revision?reporte=9"), false);
  for (const rol of ["admin", "coordinacion", "gestor", "analista"]) assert.equal(puedeAbrir(sesion(rol), "/admin/revision"), true, rol);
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
