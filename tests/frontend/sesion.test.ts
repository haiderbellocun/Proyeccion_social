// P1-02 · Limpieza de sesión: borra solo claves de sesión de ProySocial; conserva preferencias visuales y claves ajenas. Sin navegador.
import test from "node:test";
import assert from "node:assert/strict";
import { CLAVES_SESION, limpiarAlmacenamientoSesion } from "../../src/app/config/auth.ts";

class Almacen {
  m = new Map<string, string>();
  constructor(o: Record<string, string>) { for (const [k, v] of Object.entries(o)) this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
  claves() { return [...this.m.keys()].sort(); }
}
const PREFERENCIAS = { "proysocial:sidebar-collapsed": "1", "proysocial:b2-sidebar-open": "0", "otra-app:token": "x", tema: "oscuro" };
const sesionCompleta = () => ({
  local: new Almacen({
    "proysocial:token": "jwt", "proysocial:user": "{\"id\":1,\"rol\":\"admin\"}", "proysocial:semester": "{}", "proysocial:demo": "1",
    "proysocial:dev-local": "1", "proysocial:pruebas": "1", ...PREFERENCIAS,
  }),
  sesion: new Almacen({ "proysocial:semestre-consulta": "2026A", "proysocial:demo-pase": "pase", "otra-app:estado": "y" }),
});

test("cerrar sesión: no queda identidad, contexto ni marca de demostración/pruebas/desarrollo del usuario anterior", () => {
  const { local, sesion } = sesionCompleta();
  limpiarAlmacenamientoSesion(local, sesion);
  assert.deepEqual(local.claves(), Object.keys(PREFERENCIAS).sort(), "solo quedan preferencias y claves ajenas");
  assert.deepEqual(sesion.claves(), ["otra-app:estado"]);
});

test("regresión: la marca «proysocial:demo» ya no sobrevive al cierre (antes quedaba y el siguiente usuario veía la banda de demostración)", () => {
  assert.ok(CLAVES_SESION.local.includes("proysocial:demo"));
  const { local, sesion } = sesionCompleta();
  limpiarAlmacenamientoSesion(local, sesion);
  assert.equal(local.m.has("proysocial:demo"), false);
});

test("cambiar de perfil en la demostración con clave: borra la sesión pero conserva el pase temporal de la pestaña", () => {
  const { local, sesion } = sesionCompleta();
  limpiarAlmacenamientoSesion(local, sesion, { conservarPaseDemo: true });
  assert.equal(local.m.has("proysocial:token"), false);
  assert.equal(sesion.m.has("proysocial:semestre-consulta"), false);
  assert.equal(sesion.m.get("proysocial:demo-pase"), "pase");
});

test("almacenamiento ausente o bloqueado: no lanza", () => {
  const bloqueado = { removeItem() { throw new Error("SecurityError"); } };
  assert.doesNotThrow(() => limpiarAlmacenamientoSesion(null, undefined));
  assert.doesNotThrow(() => limpiarAlmacenamientoSesion(bloqueado, bloqueado));
});

test("solo claves con prefijo proysocial: (nunca clear())", () => {
  for (const k of [...CLAVES_SESION.local, ...CLAVES_SESION.session]) assert.match(k, /^proysocial:/);
});
