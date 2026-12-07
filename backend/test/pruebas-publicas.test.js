// Modo de PRUEBAS PÚBLICAS del piloto (DEMO_PRUEBAS_PUBLICAS=true): configuración, bloqueos y validación de usuarios. Sin base de datos.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AVISO_PRUEBAS, DEMO_EMAILS, PRUEBAS_EMAILS, demoBloqueo, demoEmails, demoStatus, pruebasBloqueo, pruebasValidarUsuario,
} from "../src/config/demo.js";

const ok = { DEMO_ENABLED: "true", DEMO_PRUEBAS_PUBLICAS: "true", JWT_SECRET: "x".repeat(40), PGDATABASE: "proysocial_piloto" };

test("se activa solo con TODAS las condiciones (base exacta, sin DEMO_OPEN, sin solo lectura, sin acceso de desarrollo, sin correo)", () => {
  assert.equal(demoStatus(ok).enabled, true, "configuración válida sin clave");
  for (const [k, v] of [
    ["DEMO_ENABLED", "false"], ["PGDATABASE", "proysocial_dev"], ["PGDATABASE", "proysocial_piloto2"], ["PGDATABASE", ""],
    ["DEMO_OPEN", "true"], ["DEMO_PUBLIC_READONLY", "true"], ["DEV_LOGIN_ENABLED", "true"], ["EMAIL_ENABLED", "true"],
    ["JWT_SECRET", "corto"], ["DATABASE_URL", "postgres://otra"],
  ]) {
    assert.equal(demoStatus({ ...ok, [k]: v }).enabled, false, `${k}=${v} debe impedir el modo`);
  }
});

test("nueve perfiles en el selector (cualquier modo); los cinco originales siguen siendo la base", () => {
  assert.equal(PRUEBAS_EMAILS.length, 9);
  assert.equal(new Set(PRUEBAS_EMAILS).size, 9);
  assert.ok(PRUEBAS_EMAILS.every((e) => e.endsWith("@proysocial.local")));
  for (const e of ["coordinacion", "gestor", "analista", "auxiliar"]) assert.ok(PRUEBAS_EMAILS.includes(`${e}@proysocial.local`));
  assert.deepEqual(demoEmails(ok), PRUEBAS_EMAILS);
  assert.deepEqual(demoEmails({ DEMO_PUBLIC_READONLY: "true" }), PRUEBAS_EMAILS, "solo lectura admite los nueve (respaldo tras las pruebas)");
  assert.equal(DEMO_EMAILS.length, 5);
  assert.ok(DEMO_EMAILS.every((e) => PRUEBAS_EMAILS.includes(e)));
  assert.equal(AVISO_PRUEBAS, "ENTORNO DE PRUEBAS — DATOS FICTICIOS");
});

test("lecturas y escrituras de evaluación permitidas; el rol las decide en el backend", () => {
  for (const [m, r] of [
    ["GET", "/admin/usuarios"], ["GET", "/admin/seguimiento?analista_id=7"], ["PUT", "/admin/responsables/asignaciones"],
    ["PUT", "/admin/reportes-revision/3"], ["POST", "/admin/usuarios"], ["PUT", "/admin/usuarios/4"], ["POST", "/docente/4/entregables/2/reportar"],
    ["PATCH", "/docente/entregables/9/borrador"], ["POST", "/admin/semestres"], ["POST", "/admin/plantillas/actualizacion-masiva/preview"],
    ["POST", "/auth/logout"], ["PATCH", "/admin/notificaciones/leer"],
  ]) {
    assert.equal(pruebasBloqueo(m, r), null, `${m} ${r}`);
    assert.equal(demoBloqueo(m, r, ok), null, `${m} ${r} vía demoBloqueo`);
  }
});

test("bloquea eliminaciones y operaciones masivas, externas o de calendario (también con rutas disfrazadas)", () => {
  for (const [m, r] of [
    ["DELETE", "/admin/usuarios/5"], ["DELETE", "/admin/proyectos/1"], ["DELETE", "/admin/semestres/2027B"],
    ["POST", "/admin/correos/procesar"], ["POST", "/admin/importaciones/confirmar"], ["POST", "/admin/importaciones/analizar"],
    ["PUT", "/admin/semestres/2026B/activar"], ["PUT", "/admin/semestres/2026B"], ["POST", "/admin/semestres/2026B/asignaciones"],
    ["POST", "/admin/semestres/clonar"], ["PUT", "/admin/plantillas/actualizacion-masiva"],
    ["PUT", "/Admin//Semestres/2026B/Activar/"], ["PUT", "/admin/semestres/2026B%2Factivar"], ["POST", "/admin/correos/procesar?x=1"],
  ]) {
    assert.match(String(pruebasBloqueo(m, r)), /^Entorno de pruebas: /, `${m} ${r}`);
  }
});

test("usuarios: solo correos sintéticos y documentos ficticios; los nueve perfiles conservan correo, rol y estado", () => {
  assert.equal(pruebasValidarUsuario({ correo: "nuevo.docente@proysocial.local", rol: "docente" }), null);
  assert.match(pruebasValidarUsuario({ correo: "persona@cun.edu.co" }), /correos sintéticos/);
  assert.match(pruebasValidarUsuario({ correo: "x@proysocial.local.evil.com" }), /correos sintéticos/);
  assert.equal(pruebasValidarUsuario({ tipo_documento: "CC", numero_documento: "0099900777" }), null);
  assert.equal(pruebasValidarUsuario({ tipo_documento: "CC", numero_documento: "00.999.007-77" }), null, "con separadores");
  assert.match(pruebasValidarUsuario({ tipo_documento: "CC", numero_documento: "1020304050" }), /ficticio/);
  assert.equal(pruebasValidarUsuario({ tipo_documento: "", numero_documento: "" }), null, "retirar el documento");

  const andres = { correo: "andres.torres@proysocial.local", rol: "docente" };
  assert.equal(pruebasValidarUsuario({ correo: andres.correo, rol: "docente", estado: "activo", nombre: "Andrés F." }, andres), null);
  assert.match(pruebasValidarUsuario({ correo: "otro@proysocial.local", rol: "docente" }, andres), /correo/);
  assert.match(pruebasValidarUsuario({ correo: andres.correo, rol: "admin" }, andres), /rol/);
  assert.match(pruebasValidarUsuario({ correo: andres.correo, rol: "docente", estado: "inactivo" }, andres), /inactivar/);
  // Un usuario creado durante las pruebas (no es de los nueve) sí puede cambiar de rol o inactivarse.
  const creado = { correo: "nuevo.docente@proysocial.local", rol: "docente" };
  assert.equal(pruebasValidarUsuario({ correo: creado.correo, rol: "analista", estado: "inactivo" }, creado), null);
});
