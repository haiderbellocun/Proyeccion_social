// R3 / R6 · matriz de permisos, mapa de endpoints (denegación por defecto) y documento de identidad, sin base de datos.
import test from "node:test";
import assert from "node:assert/strict";
import { PERMISOS, ROLES, permisoDeRuta, permisosDe, permisosEfectivos, puede } from "../src/services/permisos.js";
import { documentoSegunPermiso, enmascararDocumento, leerDocumento } from "../src/services/usuariosService.js";
import { demoBloqueo } from "../src/config/demo.js";

test("seis perfiles; el docente no tiene permisos administrativos y el admin técnico conserva las operaciones del sistema", () => {
  assert.deepEqual(ROLES, ["admin", "coordinacion", "gestor", "analista", "pasante", "docente"]);
  assert.deepEqual(permisosDe("docente"), []);
  for (const p of ["usuarios.gestionar", "semestres.gestionar", "sistema.administrar", "revision.decidir"]) assert.ok(puede("admin", p), p);
  assert.ok(!puede("coordinacion", "usuarios.gestionar"));
  assert.ok(!puede("coordinacion", "semestres.gestionar"));
  assert.ok(!puede("coordinacion", "revision.decidir"), "aprobar entregables: sin cambios hasta que el área lo apruebe");
  assert.ok(puede("coordinacion", "responsables.asignar"));
  for (const r of ["gestor", "analista", "pasante"]) {
    assert.ok(!puede(r, "responsables.asignar"), r);
    assert.ok(!puede(r, "seguimiento.historico"), r);
    assert.ok(!puede(r, "panel.global"), r);
  }
  // Fase 3 (cambio intencional): el pasante consulta evidencias de su alcance (revisión preliminar futura), sin decidir.
  assert.ok(puede("pasante", "revision.consultar") && !puede("pasante", "revision.decidir") && !puede("pasante", "revision.observar"));
  assert.ok(!puede("pasante", "documento.ver_parcial") && !puede("pasante", "documento.ver"));
  // Ningún permiso se concede a un rol inexistente.
  for (const roles of Object.values(PERMISOS)) for (const r of roles) assert.ok(ROLES.includes(r));
});

test("mapa de endpoints: lo no declarado queda para el administrador técnico (denegación por defecto)", () => {
  assert.equal(permisoDeRuta("GET", "/seguimiento"), "seguimiento.consultar");
  assert.equal(permisoDeRuta("GET", "/seguimiento/docentes/12"), "seguimiento.consultar");
  assert.equal(permisoDeRuta("HEAD", "/seguimiento"), "seguimiento.consultar");
  // Fase 4B (cambio intencional): ver autorizacion.test.js; con el flujo apagado solo el admin tiene revision.observar.
  assert.equal(permisoDeRuta("PUT", "/reportes-revision/5"), "revision.observar");
  assert.equal(permisoDeRuta("PUT", "/responsables/asignaciones"), "responsables.asignar");
  assert.equal(permisoDeRuta("GET", "/responsables/historial"), "responsables.consultar");
  // Escrituras y endpoints no listados.
  for (const [m, r] of [["POST", "/seguimiento"], ["PUT", "/docentes/3/matriz"], ["GET", "/usuarios"], ["POST", "/usuarios"], ["DELETE", "/semestres/2026A"],
    ["GET", "/grupos-matriz"], ["PUT", "/plantillas/3"], ["GET", "/correos/estado"], ["POST", "/proyectos"], ["GET", "/endpoint-futuro"], ["PATCH", "/responsables/asignaciones"]]) {
    assert.equal(permisoDeRuta(m, r), "sistema.administrar", `${m} ${r}`);
  }
  // Sin trucos de ruta: barra final o parámetros de consulta no cambian la regla.
  assert.equal(permisoDeRuta("GET", "/seguimiento/?docente_id=3"), "seguimiento.consultar");
  assert.equal(permisoDeRuta("GET", "/seguimiento/docentes/12/../../usuarios"), "sistema.administrar");
});

test("el modo demostración sigue bloqueando escrituras para cualquier perfil (incluidas las asignaciones de responsables)", () => {
  const env = {};
  assert.ok(demoBloqueo("PUT", "/admin/responsables/asignaciones", env));
  assert.ok(demoBloqueo("POST", "/admin/usuarios", env));
  assert.equal(demoBloqueo("GET", "/admin/responsables", env), null);
});

test("documento: texto normalizado, ceros iniciales, tipos y errores explícitos", () => {
  assert.deepEqual(leerDocumento({}), { cambia: false });
  assert.deepEqual(leerDocumento({ tipo_documento: "", numero_documento: "" }), { cambia: true, tipo: null, numero: null });
  assert.deepEqual(leerDocumento({ tipo_documento: null, numero_documento: null }), { cambia: true, tipo: null, numero: null });
  assert.deepEqual(leerDocumento({ tipo_documento: "cc", numero_documento: " 001.234-567 " }), { cambia: true, tipo: "CC", numero: "001234567" });
  assert.deepEqual(leerDocumento({ tipo_documento: "PA", numero_documento: "ab 12-34" }), { cambia: true, tipo: "PA", numero: "AB1234" });
  const codigo = (body) => { try { leerDocumento(body); return "ok"; } catch (e) { return e.codigo; } };
  assert.equal(codigo({ tipo_documento: "CC", numero_documento: 1234567 }), "DOCUMENTO_INVALIDO");
  assert.equal(codigo({ tipo_documento: "CC", numero_documento: "12A45" }), "DOCUMENTO_INVALIDO");
  assert.equal(codigo({ tipo_documento: "CC" }), "DOCUMENTO_INCOMPLETO");
  assert.equal(codigo({ numero_documento: "123456" }), "DOCUMENTO_INCOMPLETO");
  assert.equal(codigo({ tipo_documento: "NIT", numero_documento: "123456" }), "DOCUMENTO_INVALIDO");
  assert.equal(codigo({ tipo_documento: "CE", numero_documento: "12/34" }), "DOCUMENTO_INVALIDO");
  assert.equal(codigo({ tipo_documento: "CC", numero_documento: "1".repeat(16) }), "DOCUMENTO_INVALIDO");
});

test("documento: completo, enmascarado o nada según el permiso", () => {
  assert.equal(enmascararDocumento("0012345678"), "••••••5678");
  assert.equal(enmascararDocumento("1234"), "••••");
  assert.equal(enmascararDocumento(null), null);
  assert.deepEqual(documentoSegunPermiso(permisosDe("coordinacion"), "CC", "0012345678"), { tipo: "CC", numero: "0012345678", completo: true });
  assert.deepEqual(documentoSegunPermiso(permisosDe("analista"), "CC", "0012345678"), { tipo: "CC", numero: "••••••5678", completo: false });
  assert.equal(documentoSegunPermiso(permisosDe("pasante"), "CC", "0012345678"), null);
  assert.equal(documentoSegunPermiso(permisosDe("docente"), "CC", "0012345678"), null);
  assert.equal(documentoSegunPermiso(permisosDe("admin"), null, null), null);
});

test("modo demostración: ningún perfil recibe permisos sobre el documento de identidad", () => {
  for (const r of ROLES) assert.ok(permisosEfectivos(r, { demo: true }).every((p) => !p.startsWith("documento.")), r);
  assert.deepEqual(documentoSegunPermiso(permisosEfectivos("admin", { demo: true }), "CC", "0012345678"), null);
  assert.ok(permisosEfectivos("admin").includes("documento.ver"), "fuera de la demo el administrador conserva el permiso");
});
