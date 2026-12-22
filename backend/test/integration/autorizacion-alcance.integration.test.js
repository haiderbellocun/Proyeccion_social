// Fase 3 · Permisos granulares, alcance por rol y seguridad de autorización contra PostgreSQL REAL (solo `proysocial_test`, fase29 aplicada).
// Fixture sintético TST_SG (helpers/fixture-seguimiento.js) + perfiles sintéticos; se monta y se desmonta aquí sin dejar filas (incluida la
// auditoría, purgada por actor). Cubre los casos 1-30 de docs/PERMISOS_Y_ALCANCE.md §9: cada perfil, manipulación de identificadores
// (IDOR/BOLA), semestres históricos, responsables sin docentes, usuarios inactivos, revocación, consolidados del alcance, aprobación y auditoría.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.JWT_SECRET ||= "pruebas-autorizacion-alcance-secreto-largo-0123456789";
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";

const DB_OK =
  process.env.PGDATABASE === "proysocial_test" &&
  ["localhost", "127.0.0.1", "::1"].includes(process.env.PGHOST || "localhost") &&
  !process.env.DATABASE_URL &&
  !process.env.INSTANCE_CONNECTION_NAME;
const skip = DB_OK ? false : "Solo con PGDATABASE=proysocial_test en el servidor local";

const { pool } = await import("../../src/db.js");
const { createSessionToken } = await import("../../src/middleware/auth.js");
const { SA, SP, M, montar, desmontar } = await import("./helpers/fixture-seguimiento.js");
const { asignarResponsable } = await import("../../src/services/responsablesService.js");
const { hoyBogota, sumarDias } = await import("../../src/services/matrizService.js");
const { consolidar } = await import("../../src/services/indicadores.js");

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 4349;
const API = `http://127.0.0.1:${PORT}`;
let ctx = {};
let server;
const tok = {};
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const api = async (ruta, t, { method = "GET", body } = {}) => {
  const r = await fetch(`${API}${ruta}`, {
    method,
    headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const idsDe = (seg) => seg.data.docentes.map((d) => d.id).sort((a, b) => a - b);
const entregableDe = async (docenteId, plantillaId = null) =>
  (await q(`SELECT id FROM proyecto_entregables WHERE docente_id = $1 AND ($2::int IS NULL OR plantilla_id = $2) ORDER BY id LIMIT 1`, [docenteId, plantillaId]))[0]?.id;
const asignar = (docenteId, tipo, responsableId) =>
  asignarResponsable(pool, { docenteId, tipo, responsableId, semestre: SA, motivo: "Asignación de la prueba de alcance", actorId: ctx.admin.id });
const ajuste = (t, docenteId, plantillaId, body, method = "PUT") =>
  api(`/admin/docentes/${docenteId}/plantillas/${plantillaId}/excepcion`, t, { method, body });
const auditoriaDe = async (docenteId, plantillaId) =>
  q(`SELECT actor_id, accion, entidad, entidad_id, detalle, creado_en FROM auditoria_eventos WHERE entidad = 'docente_entregable_excepcion' AND entidad_id = $1 ORDER BY id`, [`${docenteId}:${plantillaId}`]);

before(async () => {
  if (!DB_OK) return;
  assert.equal((await q("SELECT current_database() AS d"))[0].d, "proysocial_test");
  assert.ok((await q("SELECT to_regclass('docente_responsables') AS t"))[0].t, "fase29 debe estar aplicada en proysocial_test");
  ctx = await montar(pool);
  const mk = async (n, rol) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Alcance', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.az${n}@test.local`.toLowerCase(), rol]
  ))[0];
  ctx.r = {
    coord: await mk("Coord", "coordinacion"), gestor: await mk("Gestor", "gestor"), gestorB: await mk("GestorB", "gestor"),
    ana: await mk("Analista", "analista"), anaB: await mk("AnalistaB", "analista"), anaSin: await mk("AnalistaSin", "analista"), pas: await mk("Pasante", "pasante"),
  };
  // Alcance del semestre activo: gestor → d1 y d6 (d6 solo tiene reportes del semestre ANTERIOR); gestorB → d3; analista → d1; pasante → d2.
  await asignar(ctx.u.d1.id, "gestor", ctx.r.gestor.id);
  await asignar(ctx.u.d6.id, "gestor", ctx.r.gestor.id);
  await asignar(ctx.u.d3.id, "gestor", ctx.r.gestorB.id);
  await asignar(ctx.u.d1.id, "analista", ctx.r.ana.id);
  await asignar(ctx.u.d2.id, "pasante", ctx.r.pas.id);
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
  tok.admin = tk(ctx.admin);
  for (const [k, u] of Object.entries(ctx.r)) tok[k] = tk(u);
  for (const k of ["d1", "d2"]) tok[k] = tk(ctx.u[k]);
  ctx.e = {
    d1Aprobado: await entregableDe(ctx.u.d1.id, ctx.tpl.g1[0]), d1Enviado: await entregableDe(ctx.u.d1.id, ctx.tpl.g1[1]),
    d2: await entregableDe(ctx.u.d2.id, ctx.tpl.g1[0]), d3: await entregableDe(ctx.u.d3.id), d6Anterior: await entregableDe(ctx.u.d6.id),
  };
  ctx.ev = {
    d1: (await q(`SELECT id FROM entregable_evidencias WHERE entregable_id = $1 LIMIT 1`, [ctx.e.d1Enviado]))[0]?.id,
    d2: (await q(`SELECT id FROM entregable_evidencias WHERE entregable_id = $1 LIMIT 1`, [ctx.e.d2]))[0]?.id,
  };
  server = spawn(process.execPath, ["src/index.js"], {
    cwd: backendDir,
    env: { ...process.env, PORT: String(PORT), ALLOWED_ORIGIN: "http://localhost:5173", STATIC_DIR: "/nonexistent", DEV_LOGIN_ENABLED: "false" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${API}/health`)).ok) break; } catch { /* iniciando */ }
    await new Promise((r) => setTimeout(r, 150));
  }
});
after(async () => {
  server?.kill();
  if (DB_OK) {
    await q(`DELETE FROM docente_entregable_excepciones WHERE docente_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)`, [`${M}.%`]);
    await desmontar(pool, ctx);
    const r = (await q(
      `SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u, (SELECT COUNT(*) FROM docente_responsables WHERE semestre = ANY($2::text[]))::int dr,
              (SELECT COUNT(*) FROM auditoria_eventos WHERE actor_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1))::int a`,
      [`${M}.%`, [SA, SP]]
    ))[0];
    assert.deepEqual(r, { u: 0, dr: 0, a: 0 }, "no deben quedar fixtures");
  }
  await pool.end();
});

test("1. administrador técnico conserva sus capacidades (configuración, usuarios, semestres, grupos, histórico, decisiones)", { skip }, async () => {
  for (const ruta of ["/admin/usuarios", "/admin/grupos-matriz", "/admin/dashboard", `/admin/seguimiento?semestre=${SP}`, "/admin/correos/estado", "/admin/escuelas"]) {
    assert.equal((await api(ruta, tok.admin)).status, 200, ruta);
  }
  assert.ok((await api("/auth/me", tok.admin)).data.permisos.includes("sistema.administrar"));
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d6Anterior}/historial`, tok.admin)).status, 200, "historial de otro semestre");
});

test("2. coordinación: ámbito institucional (global, histórico y consolidados) sin capacidades técnicas ni autoescalamiento", { skip }, async () => {
  for (const ruta of ["/admin/dashboard", "/admin/metricas", `/admin/seguimiento?semestre=${SP}`, "/admin/responsables", `/admin/reportes-revision/${ctx.e.d6Anterior}/historial`]) {
    assert.equal((await api(ruta, tok.coord)).status, 200, ruta);
  }
  const seg = await api(`/admin/seguimiento`, tok.coord);
  assert.deepEqual(idsDe(seg), idsDe(await api(`/admin/seguimiento`, tok.admin)), "ve a los mismos docentes que el administrador");
  // No se concede privilegios ni administra el sistema (vertical): 403 en usuarios, roles, semestres, plantillas y eliminación de históricos.
  for (const [ruta, method, body] of [["/admin/usuarios", "GET"], [`/admin/usuarios/${ctx.r.coord.id}`, "PUT", { rol: "admin" }], ["/admin/semestres", "POST", {}],
    [`/admin/plantillas/${ctx.tpl.g1[0]}`, "PUT", {}], [`/admin/proyectos/${ctx.p.p1}`, "DELETE"], [`/admin/semestres/${SP}`, "DELETE"], ["/admin/importaciones", "GET"]]) {
    assert.equal((await api(ruta, tok.coord, { method, body })).status, 403, `${method} ${ruta}`);
  }
  assert.equal((await q(`SELECT rol FROM usuarios WHERE id = $1`, [ctx.r.coord.id]))[0].rol, "coordinacion");
});

test("3-4. gestor: consulta solo a sus docentes asignados; cualquier otro → 404 (sin revelar si existe)", { skip }, async () => {
  const seg = await api(`/admin/seguimiento`, tok.gestor);
  assert.equal(seg.status, 200);
  assert.deepEqual(idsDe(seg), [ctx.u.d1.id], "d6 no tiene matriz en el semestre activo: no aparece en el seguimiento");
  assert.equal((await api(`/admin/docentes/${ctx.u.d1.id}/matriz`, tok.gestor)).status, 200);
  for (const ruta of [`/admin/docentes/${ctx.u.d2.id}/matriz`, `/admin/docentes/${ctx.u.d3.id}/perfil`, `/admin/seguimiento/docentes/${ctx.u.d2.id}`,
    `/admin/seguimiento?docente_id=${ctx.u.d3.id}`, `/admin/docentes/${ctx.u.d2.id}/iniciativas`, `/admin/reportes-revision/${ctx.e.d2}/historial`]) {
    assert.equal((await api(ruta, tok.gestor)).status, 404, ruta);
  }
  assert.deepEqual((await api(`/admin/docentes?limit=200`, tok.gestor)).data.docentes.map((d) => d.id).sort((a, b) => a - b), [ctx.u.d1.id, ctx.u.d6.id].sort((a, b) => a - b));
});

test("5/29. gestor modifica fechas de SUS docentes en el semestre activo, en transacción y con auditoría completa", { skip }, async () => {
  const tpl = ctx.tpl.g1[4]; // S5 de d1: sin reportar
  const nueva = sumarDias(hoyBogota(), 20);
  const r = await ajuste(tok.gestor, ctx.u.d1.id, tpl, { fecha_fin_override: nueva, motivo: "Incapacidad médica certificada" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const otra = sumarDias(hoyBogota(), 25);
  assert.equal((await ajuste(tok.gestor, ctx.u.d1.id, tpl, { fecha_fin_override: otra, motivo: "Prórroga adicional autorizada" })).status, 200);
  const aud = await auditoriaDe(ctx.u.d1.id, tpl);
  assert.equal(aud.length, 2);
  const [a1, a2] = aud;
  assert.equal(a1.actor_id, ctx.r.gestor.id);
  assert.equal(a1.accion, "ajuste_individual.guardar");
  assert.deepEqual(
    { rol: a1.detalle.rol, docente: a1.detalle.docente_id, plantilla: a1.detalle.plantilla_id, semestre: a1.detalle.semestre, tipo: a1.detalle.tipo, motivo: a1.detalle.motivo, anterior: a1.detalle.anterior },
    { rol: "gestor", docente: ctx.u.d1.id, plantilla: tpl, semestre: SA, tipo: "fechas", motivo: "Incapacidad médica certificada", anterior: null }
  );
  assert.equal(a1.detalle.nuevo.fecha_fin_override, nueva);
  assert.ok(a1.creado_en instanceof Date);
  assert.equal(a2.detalle.anterior.fecha_fin_override, nueva, "valor anterior");
  assert.equal(a2.detalle.nuevo.fecha_fin_override, otra, "valor nuevo");
  assert.equal(a2.detalle.motivo_anterior, "Incapacidad médica certificada");
  // El indicador lo refleja (se calcula con la fecha efectiva; las fórmulas no cambian).
  const m = await api(`/admin/docentes/${ctx.u.d1.id}/matriz`, tok.gestor);
  assert.equal(m.data.items.find((x) => x.plantilla_id === tpl)?.tiene_excepcion, true);
  // La auditoría es inmutable.
  await assert.rejects(q(`DELETE FROM auditoria_eventos WHERE entidad_id = $1`, [`${ctx.u.d1.id}:${tpl}`]), /HISTORICO_PROTEGIDO/);
});

test("5b. el gestor no altera aprobados, no sale de su alcance, no cambia de semestre ni restablece; sin motivo no hay cambio", { skip }, async () => {
  const antes = (await auditoriaDe(ctx.u.d1.id, ctx.tpl.g1[0])).length;
  const aprobado = await ajuste(tok.gestor, ctx.u.d1.id, ctx.tpl.g1[0], { fecha_fin_override: sumarDias(hoyBogota(), 3), motivo: "Intento sobre un aprobado" });
  assert.equal(aprobado.status, 409);
  assert.equal(aprobado.data.codigo, "ENTREGABLE_APROBADO");
  assert.equal((await auditoriaDe(ctx.u.d1.id, ctx.tpl.g1[0])).length, antes, "rechazado: sin auditoría ni cambio");
  assert.equal((await ajuste(tok.gestor, ctx.u.d2.id, ctx.tpl.g1[4], { fecha_fin_override: sumarDias(hoyBogota(), 3), motivo: "Docente no asignado" })).status, 404);
  assert.equal((await ajuste(tok.gestor, ctx.u.d1.id, ctx.tpl.g2[0], { fecha_fin_override: sumarDias(hoyBogota(), 3), motivo: "Plantilla de otro grupo" })).status, 404, "14 · par docente/plantilla manipulado");
  assert.equal((await ajuste(tok.gestor, ctx.u.d6.id, ctx.tpl.gp[0], { fecha_fin_override: sumarDias(hoyBogota(), 3), motivo: "Semestre anterior" })).status, 404, "d6 asignado, pero su plantilla es del semestre anterior");
  assert.equal((await ajuste(tok.gestor, ctx.u.d1.id, ctx.tpl.g1[5], { fecha_fin_override: sumarDias(hoyBogota(), 3) })).status, 400, "motivo obligatorio");
  assert.equal((await ajuste(tok.gestor, ctx.u.d1.id, ctx.tpl.g1[4], null, "DELETE")).status, 403, "restablecer: solo el administrador técnico");
  assert.equal((await q(`SELECT COUNT(*)::int n FROM docente_entregable_excepciones WHERE docente_id = $1`, [ctx.u.d2.id]))[0].n, 0);
});

test("coordinación modifica en el semestre activo (global) pero no en semestres anteriores", { skip }, async () => {
  assert.equal((await ajuste(tok.coord, ctx.u.d2.id, ctx.tpl.g1[5], { fecha_fin_override: sumarDias(hoyBogota(), 30), motivo: "Ajuste operativo de coordinación" })).status, 200);
  assert.equal((await auditoriaDe(ctx.u.d2.id, ctx.tpl.g1[5]))[0].detalle.rol, "coordinacion");
  const sp = await ajuste(tok.coord, ctx.u.d6.id, ctx.tpl.gp[0], { fecha_fin_override: sumarDias(hoyBogota(), 9), motivo: "Semestre cerrado" });
  assert.equal(sp.status, 403);
  assert.equal(sp.data.codigo, "SEMESTRE_NO_AUTORIZADO");
});

test("el administrador técnico conserva su capacidad sobre aprobados, y restablecer queda auditado con el valor anterior", { skip }, async () => {
  const tpl = ctx.tpl.g1[0];
  assert.equal((await ajuste(tok.admin, ctx.u.d1.id, tpl, { fecha_fin_override: sumarDias(hoyBogota(), 2), motivo: "Corrección técnica autorizada" })).status, 200);
  assert.equal((await ajuste(tok.admin, ctx.u.d1.id, tpl, { motivo: "Restablecer" }, "DELETE")).status, 200);
  const aud = await auditoriaDe(ctx.u.d1.id, tpl);
  assert.deepEqual(aud.map((a) => [a.accion, a.detalle.rol]), [["ajuste_individual.guardar", "admin"], ["ajuste_individual.restablecer", "admin"]]);
  assert.ok(aud[1].detalle.anterior.fecha_fin_override);
});

test("6. el gestor no modifica plantillas globales, grupos, roles ni configuración", { skip }, async () => {
  for (const [ruta, method] of [[`/admin/plantillas/${ctx.tpl.g1[0]}`, "PUT"], [`/admin/grupos-matriz/${ctx.g.g1}/plantillas`, "POST"], ["/admin/plantillas/actualizacion-masiva", "PUT"],
    [`/admin/grupos-matriz/${ctx.g.g1}`, "PUT"], [`/admin/docentes/${ctx.u.d1.id}/grupo-matriz`, "PUT"], [`/admin/usuarios/${ctx.u.d1.id}`, "PUT"], ["/admin/responsables/asignaciones", "PUT"],
    [`/admin/plantillas/${ctx.tpl.g1[0]}`, "DELETE"], [`/admin/proyectos/${ctx.p.p1}`, "DELETE"]]) {
    assert.equal((await api(ruta, tok.gestor, { method, body: {} })).status, 403, `${method} ${ruta}`);
  }
});

test("7-9. analista: consulta entregables y evidencias asignados; no modifica fechas ni entregables", { skip }, async () => {
  const cola = await api(`/admin/reportes-revision?estado=todos&limit=100`, tok.ana);
  assert.equal(cola.status, 200);
  assert.ok(cola.data.reportes.length > 0 && cola.data.reportes.every((r) => r.docente_id === ctx.u.d1.id));
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d1Enviado}/historial`, tok.ana)).status, 200);
  for (const body of [{ fecha_fin_override: sumarDias(hoyBogota(), 4), motivo: "Analista modifica fecha" }, { entregable_override: "Otro texto", motivo: "Analista modifica entregable" }]) {
    assert.equal((await ajuste(tok.ana, ctx.u.d1.id, ctx.tpl.g1[5], body)).status, 403);
  }
  assert.equal((await api(`/admin/docentes/${ctx.u.d1.id}/grupo-matriz`, tok.ana, { method: "PUT", body: {} })).status, 403, "no cambia grupos");
});

test("10-12. pasante: consulta evidencias de su alcance; no aprueba, no observa, no modifica fechas ni entregables, sin consolidados globales", { skip }, async () => {
  const cola = await api(`/admin/reportes-revision?estado=todos&limit=100`, tok.pas);
  assert.equal(cola.status, 200);
  assert.ok(cola.data.reportes.length > 0 && cola.data.reportes.every((r) => r.docente_id === ctx.u.d2.id));
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d2}/historial`, tok.pas)).status, 200);
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d1Enviado}/historial`, tok.pas)).status, 404);
  for (const estado of ["aprobado", "observado"]) {
    assert.equal((await api(`/admin/reportes-revision/${ctx.e.d2}`, tok.pas, { method: "PUT", body: { estado_revision: estado, comentario_revision: "x" } })).status, 403, estado);
  }
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d2}/reabrir`, tok.pas, { method: "POST", body: { motivo: "intento de reabrir" } })).status, 403);
  assert.equal((await ajuste(tok.pas, ctx.u.d2.id, ctx.tpl.g1[5], { fecha_fin_override: sumarDias(hoyBogota(), 4), motivo: "Pasante modifica" })).status, 403);
  for (const ruta of ["/admin/dashboard", "/admin/metricas", "/admin/avance-consolidado", "/admin/indicadores-grupo", "/admin/responsables"]) {
    assert.equal((await api(ruta, tok.pas)).status, 403, ruta);
  }
  assert.equal((await q(`SELECT estado_revision FROM proyecto_entregables WHERE id = $1`, [ctx.e.d2]))[0].estado_revision, "enviado", "sin cambios de estado");
});

test("13. un docente no consulta ni modifica información de otro docente (portal docente)", { skip }, async () => {
  for (const ruta of [`/docente/${ctx.u.d2.id}/matriz`, `/docente/${ctx.u.d2.id}/dashboard-stats`, `/docente/${ctx.u.d2.id}/perfil`, `/docente/entregables/${ctx.e.d2}/historial`,
    `/docente/${ctx.u.d1.id}/iniciativas/${ctx.p.p2}`]) {
    assert.equal((await api(ruta, tok.d1)).status, 403, ruta);
  }
  assert.equal((await api(`/docente/entregables/${ctx.e.d2}/evidencias`, tok.d1, { method: "PUT", body: { urls: ["https://drive.google.com/file/d/X/view"] } })).status, 403);
  assert.equal((await api(`/docente/${ctx.u.d1.id}/entregables/${ctx.e.d2}/reenviar`, tok.d1, { method: "POST", body: {} })).status, 403);
  assert.equal((await api(`/docente/${ctx.u.d1.id}/matriz`, tok.d1)).status, 200);
});

test("14-17. manipulación de identificadores de docente, entregable, iniciativa y evidencia (IDOR/BOLA)", { skip }, async () => {
  // Docente: en la ruta y en filtros.
  for (const ruta of [`/admin/docentes/${ctx.u.d3.id}/matriz-stats`, `/admin/seguimiento?docente_id=${ctx.u.d3.id}`, `/admin/reportes-revision?docente_id=${ctx.u.d3.id}`]) {
    assert.equal((await api(ruta, tok.ana)).status, 404, ruta);
  }
  // Entregable: historial, decisión y reapertura de uno ajeno.
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d3}/historial`, tok.ana)).status, 404);
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d3}`, tok.gestor, { method: "PUT", body: { estado_revision: "aprobado" } })).status, 403);
  const reporte = await api(`/admin/reportes-revision?reporte=${ctx.e.d3}&estado=todos`, tok.ana);
  assert.equal(reporte.status, 200);
  assert.equal(reporte.data.reportes.length, 0, "?reporte= de otro docente no devuelve nada");
  // Iniciativa: colaboradores de una ajena.
  assert.equal((await api(`/admin/proyectos/${ctx.p.p2}/docentes`, tok.ana)).status, 404);
  assert.equal((await api(`/admin/proyectos/${ctx.p.a1}/docentes`, tok.pas)).status, 404);
  assert.equal((await api(`/admin/proyectos/${ctx.p.p1}/docentes`, tok.ana)).status, 200, "p1: d1 es responsable");
  // Evidencia: solo aparece en la bandeja de su alcance; la de otro docente no se expone.
  const colaAna = await api(`/admin/reportes-revision?estado=todos&limit=100`, tok.ana);
  const evAna = colaAna.data.reportes.flatMap((r) => (r.evidencias ?? []).map((e) => e.id));
  if (ctx.ev.d2) assert.ok(!evAna.includes(ctx.ev.d2), "evidencia de d2 fuera del alcance del analista");
  const { autorizarRecurso } = await import("../../src/services/permisos.js");
  const reqAna = { user: { id: ctx.r.ana.id, rol: "analista" }, alcance: { global: false, semestre: SA, docentes: new Set([ctx.u.d1.id]) } };
  if (ctx.ev.d1) assert.ok(await autorizarRecurso(pool, reqAna, "evidencia", ctx.ev.d1));
  if (ctx.ev.d2) assert.equal(await autorizarRecurso(pool, reqAna, "evidencia", ctx.ev.d2), null);
  // Ids no numéricos o negativos: nunca 200 con datos ajenos.
  for (const malo of ["0", "-1", "1%20OR%201=1", "abc"]) {
    assert.notEqual((await api(`/admin/reportes-revision/${malo}/historial`, tok.ana)).status, 200, malo);
  }
});

test("18-20. semestres: históricos, sin parámetro, vacío, «todos», inválido o inexistente — los perfiles limitados solo ven el activo", { skip }, async () => {
  for (const s of [SP, "TODOS", "todos", "2099A", "XYZ", "*", "2087b"]) {
    for (const base of ["/admin/seguimiento", "/admin/reportes-revision", `/admin/docentes/${ctx.u.d1.id}/matriz`, "/admin/responsables"]) {
      const r = await api(`${base}?semestre=${encodeURIComponent(s)}`, tok.gestor);
      assert.equal(r.status, 403, `${base}?semestre=${s}`);
    }
  }
  // Sin parámetro y con valor vacío: el activo (nunca «todos»). d6 está en el alcance del gestor, pero su reporte es del semestre anterior.
  for (const sufijo of ["", "&semestre=", "&semestre=%20"]) {
    const cola = await api(`/admin/reportes-revision?estado=todos&limit=100${sufijo}`, tok.gestor);
    assert.equal(cola.status, 200, sufijo);
    assert.ok(cola.data.reportes.length > 0 && cola.data.reportes.every((r) => r.semestre === SA), `solo el activo (${sufijo || "sin parámetro"})`);
    assert.ok(!cola.data.reportes.some((r) => r.id === ctx.e.d6Anterior), "el reporte anterior de d6 no aparece");
  }
  assert.equal((await api(`/admin/reportes-revision/${ctx.e.d6Anterior}/historial`, tok.gestor)).status, 404, "acceso directo por id a un recurso del semestre anterior");
  // Coordinación sí consulta el histórico, y «Todos» le devuelve ambos semestres.
  const todos = await api(`/admin/reportes-revision?estado=todos&limit=100`, tok.coord);
  assert.ok(todos.data.reportes.some((r) => r.id === ctx.e.d6Anterior));
});

test("21. responsable sin docentes asignados: no recibe acceso a nadie (ni consolidados de otros)", { skip }, async () => {
  const seg = await api(`/admin/seguimiento`, tok.anaSin);
  assert.equal(seg.status, 200);
  assert.deepEqual(seg.data.docentes, []);
  assert.equal(seg.data.tarjetas.semestre.indicadores.aplicabilidad, "sin_entregables");
  assert.equal((await api(`/admin/reportes-revision?estado=todos`, tok.anaSin)).data.reportes.length, 0);
  assert.equal((await api(`/admin/docentes?limit=200`, tok.anaSin)).data.docentes.length, 0);
  assert.equal((await api(`/admin/docentes/${ctx.u.d1.id}/matriz`, tok.anaSin)).status, 404);
});

test("22. usuario inactivo: la siguiente petición autenticada se rechaza", { skip }, async () => {
  assert.equal((await api(`/admin/seguimiento`, tok.gestorB)).status, 200);
  await q(`UPDATE usuarios SET estado = 'inactivo' WHERE id = $1`, [ctx.r.gestorB.id]);
  try {
    const r = await api(`/admin/seguimiento`, tok.gestorB);
    assert.ok([401, 403].includes(r.status), String(r.status));
    assert.equal(r.data.docentes, undefined);
  } finally {
    await q(`UPDATE usuarios SET estado = 'activo' WHERE id = $1`, [ctx.r.gestorB.id]);
  }
});

test("23. asignación y revocación: el acceso cambia en la siguiente petición, sin volver a iniciar sesión", { skip }, async () => {
  assert.equal((await api(`/admin/docentes/${ctx.u.d3.id}/matriz`, tok.anaB)).status, 404);
  await asignar(ctx.u.d3.id, "analista", ctx.r.anaB.id);
  assert.equal((await api(`/admin/docentes/${ctx.u.d3.id}/matriz`, tok.anaB)).status, 200, "asignado");
  await asignar(ctx.u.d3.id, "analista", null);
  assert.equal((await api(`/admin/docentes/${ctx.u.d3.id}/matriz`, tok.anaB)).status, 404, "revocado");
  assert.deepEqual((await api(`/admin/seguimiento`, tok.anaB)).data.docentes, []);
});

test("24. acceso directo a endpoints sin la interfaz: sin token 401; con token de docente o de otro perfil, 403", { skip }, async () => {
  for (const ruta of ["/admin/seguimiento", "/admin/reportes-revision", `/admin/docentes/${ctx.u.d1.id}/matriz`]) {
    assert.equal((await api(ruta, null)).status, 401, ruta);
    assert.equal((await api(ruta, tok.d1)).status, 403, `docente en ${ruta}`);
  }
  assert.equal((await api(`/admin/docentes/${ctx.u.d1.id}/plantillas/${ctx.tpl.g1[5]}/excepcion`, tok.d1, { method: "PUT", body: { motivo: "docente", fecha_fin_override: hoyBogota() } })).status, 403);
  assert.equal((await api(`/docente/${ctx.u.d1.id}/matriz`, tok.gestor)).status, 403, "un perfil administrativo no usa el portal docente");
});

test("25-26. consolidados y fuentes de exportación: solo con docentes autorizados (mismo motor canónico)", { skip }, async () => {
  const gestor = await api(`/admin/seguimiento`, tok.gestor);
  const admin = await api(`/admin/seguimiento`, tok.admin);
  const filasAlcance = admin.data.docentes.filter((d) => d.id === ctx.u.d1.id).map((d) => d.semestre.indicadores);
  const esperado = consolidar(filasAlcance, { semestre: SA, fecha_corte: hoyBogota(), semana_academica: gestor.data.tarjetas.semestre.indicadores.semana_academica });
  assert.deepEqual(gestor.data.tarjetas.semestre.indicadores, esperado, "el consolidado del gestor = Σ conteos de sus docentes");
  assert.notDeepEqual(gestor.data.tarjetas.semestre.indicadores, admin.data.tarjetas.semestre.indicadores);
  assert.ok(gestor.data.graficos.por_grupo.every((g) => g.docentes <= 1), "por grupo: solo sus docentes");
  // No hay endpoints de exportación: un intento queda denegado por defecto.
  assert.equal((await api(`/admin/exportaciones/seguimiento.csv`, tok.gestor)).status, 403);
});

test("27-28. /auth/me publica las capacidades efectivas; aprobar u observar siguen siendo solo del administrador técnico", { skip }, async () => {
  const p = async (t) => (await api(`/auth/me`, t)).data.permisos;
  assert.ok((await p(tok.gestor)).includes("fechas.modificar") && (await p(tok.gestor)).includes("entregables.modificar"));
  assert.ok(!(await p(tok.ana)).includes("fechas.modificar"));
  assert.ok((await p(tok.pas)).includes("revision.consultar"));
  for (const t of [tok.coord, tok.gestor, tok.ana, tok.pas]) {
    const permisos = await p(t);
    for (const x of ["revision.decidir", "revision.observar", "revision.preliminar"]) assert.ok(!permisos.includes(x), x);
    for (const estado of ["aprobado", "observado"]) {
      assert.equal((await api(`/admin/reportes-revision/${ctx.e.d1Enviado}`, t, { method: "PUT", body: { estado_revision: estado, comentario_revision: "No autorizado" } })).status, 403);
    }
  }
  assert.equal((await q(`SELECT estado_revision FROM proyecto_entregables WHERE id = $1`, [ctx.e.d1Enviado]))[0].estado_revision, "enviado");
});
