// Observaciones del piloto · Etapa C: roles administrativos (R3), responsables de docentes (R2) y filtros por analista/gestor (R5).
// PostgreSQL REAL, solo `proysocial_test` con fase29 aplicada. Fixture sintético TST_SG (seguimiento) + cinco perfiles nuevos TST_SG.*.
// Comprueba en el BACKEND (no en la interfaz) que cada perfil solo ve y hace lo que su permiso y su alcance le permiten, incluso alterando
// ids, filtros o parámetros de la URL.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.JWT_SECRET ||= "pruebas-roles-responsables-secreto-largo-0123456789ab";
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

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 4345;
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
const asignar = (t, body) => api(`/admin/responsables/asignaciones`, t, { method: "PUT", body: { semestre: SA, motivo: "Distribución inicial de la prueba", ...body } });
const idsDe = (seg) => seg.data.docentes.map((d) => d.id).sort((a, b) => a - b);

before(async () => {
  if (!DB_OK) return;
  assert.equal((await q("SELECT current_database() AS d"))[0].d, "proysocial_test");
  assert.ok((await q("SELECT to_regclass('docente_responsables') AS t"))[0].t, "fase29 debe estar aplicada en proysocial_test (npm run test:db:setup)");
  ctx = await montar(pool);
  const mk = async (n, rol) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Rol', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.${n}@test.local`.toLowerCase(), rol]
  ))[0];
  ctx.r = {
    coord: await mk("Coord", "coordinacion"), gestor: await mk("Gestor", "gestor"), anaA: await mk("AnalistaA", "analista"),
    anaB: await mk("AnalistaB", "analista"), pas: await mk("Pasante", "pasante"), anaInactivo: await mk("AnalistaInactivo", "analista"),
  };
  await q(`UPDATE usuarios SET estado = 'inactivo' WHERE id = $1`, [ctx.r.anaInactivo.id]);
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
  tok.admin = tk(ctx.admin);
  for (const [k, u] of Object.entries(ctx.r)) tok[k] = tk(u);
  tok.d1 = tk(ctx.u.d1);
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
    await desmontar(pool, ctx);
    const r = (await q(`SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u, (SELECT COUNT(*) FROM docente_responsables WHERE semestre = ANY($2::text[]))::int dr`, [`${M}.%`, [SA, SP]]))[0];
    assert.deepEqual(r, { u: 0, dr: 0 }, "no deben quedar fixtures");
  }
  await pool.end();
});

test("C1. Migración: seis roles, usuarios existentes intactos y reglas de la base sobre responsables y auditoría", { skip }, async () => {
  const roles = (await q(`SELECT DISTINCT rol FROM usuarios WHERE correo ILIKE $1 ORDER BY rol`, [`${M}.%`])).map((r) => r.rol);
  assert.deepEqual(roles, ["admin", "analista", "coordinacion", "docente", "gestor", "pasante"]);
  await assert.rejects(q(`INSERT INTO usuarios (nombre, apellido, correo, rol) VALUES ('X', 'Y', 'tst_sg.malo@test.local', 'superusuario')`), /chk_usuarios_rol/);
  // Responsable con un rol que no corresponde al tipo, o asignado a alguien que no es docente: la base lo rechaza aunque la escritura sea manual.
  await assert.rejects(q(`INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, motivo) VALUES ($1, $2, 'analista', $3, 'prueba manual')`, [ctx.u.d1.id, ctx.r.gestor.id, SA]), /ROL_INVALIDO/);
  await assert.rejects(q(`INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, motivo) VALUES ($1, $2, 'analista', $3, 'prueba manual')`, [ctx.r.coord.id, ctx.r.anaA.id, SA]), /ROL_INVALIDO/);
  await assert.rejects(q(`INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, motivo) VALUES ($1, $2, 'analista', $3, 'x')`, [ctx.u.d1.id, ctx.r.anaA.id, SA]), /check/i);
  // La auditoría es de solo inserción.
  await q(`INSERT INTO auditoria_eventos (actor_id, accion, entidad, entidad_id) VALUES ($1, 'prueba', 'docente', $2)`, [ctx.admin.id, String(ctx.u.d1.id)]);
  await assert.rejects(q(`UPDATE auditoria_eventos SET accion = 'alterada' WHERE actor_id = $1`, [ctx.admin.id]), /HISTORICO_PROTEGIDO/);
  await assert.rejects(q(`DELETE FROM auditoria_eventos WHERE actor_id = $1`, [ctx.admin.id]), /HISTORICO_PROTEGIDO/);
});

test("C2. /auth/me entrega los permisos efectivos de cada perfil", { skip }, async () => {
  const me = async (t) => (await api(`/auth/me`, t)).data;
  assert.ok((await me(tok.coord)).permisos.includes("responsables.asignar"));
  assert.ok(!(await me(tok.coord)).permisos.includes("usuarios.gestionar"));
  assert.ok(!(await me(tok.coord)).permisos.includes("revision.decidir"));
  const ana = await me(tok.anaA);
  assert.equal(ana.user.rol, "analista");
  assert.equal(ana.rol_etiqueta, "Analista");
  assert.ok(ana.permisos.includes("seguimiento.consultar") && !ana.permisos.includes("responsables.asignar") && !ana.permisos.includes("seguimiento.historico"));
  const pas = await me(tok.pas);
  // Fase 3 (cambio intencional): el pasante consulta evidencias (revision.consultar) de su alcance; no decide, no modifica ni ve documentos.
  assert.ok(pas.permisos.includes("revision.consultar") && !pas.permisos.includes("documento.ver_parcial"));
  for (const p of ["revision.decidir", "revision.observar", "fechas.modificar", "entregables.modificar", "responsables.consultar", "panel.global"]) {
    assert.ok(!pas.permisos.includes(p), `pasante sin ${p}`);
  }
  assert.deepEqual((await me(tok.d1)).permisos, []);
  assert.ok((await me(tok.admin)).permisos.includes("usuarios.gestionar"));
});

test("C3. Asignar responsables: solo coordinación/admin, con motivo, rol correcto, idempotente y con historial y auditoría", { skip }, async () => {
  assert.equal((await asignar(tok.anaA, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.anaA.id })).status, 403);
  assert.equal((await asignar(tok.gestor, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.anaA.id })).status, 403);
  assert.equal((await asignar(tok.pas, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.anaA.id })).status, 403);
  assert.equal((await asignar(tok.d1, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.anaA.id })).status, 403);
  const sinMotivo = await asignar(tok.coord, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.anaA.id, motivo: "" });
  assert.equal(sinMotivo.status, 400);
  assert.equal(sinMotivo.data.codigo, "MOTIVO_OBLIGATORIO");
  assert.equal((await asignar(tok.coord, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.gestor.id })).data.codigo, "ROL_INCOMPATIBLE");
  assert.equal((await asignar(tok.coord, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.anaInactivo.id })).data.codigo, "RESPONSABLE_INACTIVO");
  assert.equal((await asignar(tok.coord, { docente_id: ctx.r.coord.id, tipo: "analista", responsable_id: ctx.r.anaA.id })).status, 404);
  assert.equal((await asignar(tok.coord, { docente_id: ctx.u.d1.id, tipo: "jefe", responsable_id: ctx.r.anaA.id })).status, 400);

  for (const [d, tipo, r] of [[ctx.u.d1, "analista", ctx.r.anaA], [ctx.u.d2, "analista", ctx.r.anaA], [ctx.u.d3, "analista", ctx.r.anaB],
    [ctx.u.d1, "gestor", ctx.r.gestor], [ctx.u.d3, "gestor", ctx.r.gestor], [ctx.u.d2, "pasante", ctx.r.pas]]) {
    const x = await asignar(tok.coord, { docente_id: d.id, tipo, responsable_id: r.id });
    assert.equal(x.status, 200, JSON.stringify(x.data));
    assert.equal(x.data.cambio, true);
  }
  // Idempotente: mismo responsable → sin filas nuevas.
  const antes = (await q(`SELECT COUNT(*)::int n FROM docente_responsables WHERE semestre = $1`, [SA]))[0].n;
  const rep = await asignar(tok.coord, { docente_id: ctx.u.d1.id, tipo: "analista", responsable_id: ctx.r.anaA.id });
  assert.equal(rep.data.cambio, false);
  assert.equal((await q(`SELECT COUNT(*)::int n FROM docente_responsables WHERE semestre = $1`, [SA]))[0].n, antes);
  // Control de concurrencia optimista: el cliente veía otro responsable → 409 sin escribir.
  const conflicto = await asignar(tok.coord, { docente_id: ctx.u.d2.id, tipo: "analista", responsable_id: ctx.r.anaB.id, esperado_responsable_id: ctx.r.anaB.id });
  assert.equal(conflicto.status, 409);
  assert.equal(conflicto.data.codigo, "CONFLICTO_CONCURRENTE");
  // Cambio efectivo: d2 pasa de A a B. La fila anterior se CIERRA con autor y motivo; no se borra.
  const cambio = await asignar(tok.coord, { docente_id: ctx.u.d2.id, tipo: "analista", responsable_id: ctx.r.anaB.id, esperado_responsable_id: ctx.r.anaA.id, motivo: "Redistribución de carga" });
  assert.equal(cambio.status, 200);
  assert.deepEqual([cambio.data.anterior, cambio.data.actual], [ctx.r.anaA.id, ctx.r.anaB.id]);
  const hist = (await api(`/admin/responsables/historial?docente_id=${ctx.u.d2.id}&semestre=${SA}`, tok.coord)).data.historial.filter((h) => h.tipo === "analista");
  assert.equal(hist.length, 2);
  assert.equal(hist[0].vigente, true);
  assert.equal(hist[1].vigente, false);
  assert.equal(hist[1].motivo_cierre, "Redistribución de carga");
  assert.ok(hist[1].cerrado_por && hist[1].fin);
  // La fila cerrada es inmutable y nada se elimina (también ante escrituras manuales).
  await assert.rejects(q(`UPDATE docente_responsables SET motivo = 'otra cosa' WHERE docente_id = $1 AND NOT vigente`, [ctx.u.d2.id]), /HISTORICO_PROTEGIDO/);
  await assert.rejects(q(`DELETE FROM docente_responsables WHERE docente_id = $1`, [ctx.u.d2.id]), /HISTORICO_PROTEGIDO/);
  // Auditoría: quién, cuándo y por qué.
  const aud = await q(`SELECT accion, actor_id, detalle FROM auditoria_eventos WHERE entidad = 'docente' AND entidad_id = $1 AND accion LIKE 'responsable.%' ORDER BY id`, [String(ctx.u.d2.id)]);
  assert.ok(aud.some((a) => a.accion === "responsable.cambiado" && a.actor_id === ctx.r.coord.id && a.detalle.motivo === "Redistribución de carga"));
  // Semestre cerrado: su historia no se reescribe.
  const cerrado = await api(`/admin/responsables/asignaciones`, tok.coord, { method: "PUT", body: { semestre: SP, docente_id: ctx.u.d6.id, tipo: "analista", responsable_id: ctx.r.anaA.id, motivo: "Intento sobre un semestre cerrado" } });
  assert.equal(cerrado.status, 409);
  assert.equal(cerrado.data.codigo, "SEMESTRE_CERRADO");
  // La relación administrativa no toca la asignación académica docente–grupo.
  const grupos = await q(`SELECT id, grupo_matriz_id FROM usuarios WHERE id = ANY($1::int[]) ORDER BY id`, [[ctx.u.d1.id, ctx.u.d2.id, ctx.u.d3.id]]);
  assert.deepEqual(grupos.map((g) => g.grupo_matriz_id), [ctx.g.g1, ctx.g.g1, ctx.g.g2]);
});

test("C4. Concurrencia: reasignaciones simultáneas del mismo docente dejan exactamente un analista vigente y un historial coherente", { skip }, async () => {
  const d = ctx.u.d5;
  const intentos = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    asignar(tok.coord, { docente_id: d.id, tipo: "analista", responsable_id: i % 2 ? ctx.r.anaA.id : ctx.r.anaB.id, motivo: `Carrera de prueba ${i}` })));
  assert.ok(intentos.every((x) => x.status === 200 || x.status === 409), JSON.stringify(intentos.map((x) => x.status)));
  const filas = await q(`SELECT vigente, fin, inicio FROM docente_responsables WHERE docente_id = $1 AND semestre = $2 AND tipo = 'analista' ORDER BY id`, [d.id, SA]);
  assert.equal(filas.filter((f) => f.vigente).length, 1);
  assert.ok(filas.filter((f) => !f.vigente).every((f) => f.fin >= f.inicio));
  // Dejar a d5 sin analista para las pruebas siguientes (retiro explícito con motivo).
  assert.equal((await asignar(tok.coord, { docente_id: d.id, tipo: "analista", responsable_id: null, motivo: "Fin de la prueba de concurrencia" })).status, 200);
  assert.equal((await q(`SELECT COUNT(*)::int n FROM docente_responsables WHERE docente_id = $1 AND vigente`, [d.id]))[0].n, 0);
});

test("C5. Analista: solo sus docentes; manipular ids, filtros o el semestre no expone datos ajenos", { skip }, async () => {
  const seg = await api(`/admin/seguimiento`, tok.anaA);
  assert.equal(seg.status, 200);
  assert.deepEqual(idsDe(seg), [ctx.u.d1.id]);
  assert.equal(seg.data.alcance_usuario, "asignados");
  assert.deepEqual(seg.data.opciones.docentes.map((x) => x.id), [ctx.u.d1.id]);
  // Otro docente por ruta, filtro o detalle → 404 (no revela si existe).
  for (const ruta of [`/admin/seguimiento/docentes/${ctx.u.d3.id}`, `/admin/seguimiento?docente_id=${ctx.u.d3.id}`, `/admin/docentes/${ctx.u.d3.id}/matriz`,
    `/admin/docentes/${ctx.u.d3.id}/perfil`, `/admin/docentes/${ctx.u.d2.id}/matriz-stats`, `/admin/responsables/historial?docente_id=${ctx.u.d3.id}`]) {
    assert.equal((await api(ruta, tok.anaA)).status, 404, ruta);
  }
  assert.equal((await api(`/admin/seguimiento/docentes/${ctx.u.d1.id}`, tok.anaA)).status, 200);
  assert.equal((await api(`/admin/docentes/${ctx.u.d1.id}/matriz`, tok.anaA)).status, 200);
  // Filtrar por otro analista, o pedir un semestre anterior → 403.
  assert.equal((await api(`/admin/seguimiento?analista_id=${ctx.r.anaB.id}`, tok.anaA)).status, 403);
  assert.equal((await api(`/admin/seguimiento?analista_id=${ctx.r.anaA.id},${ctx.r.anaB.id}`, tok.anaA)).status, 403);
  assert.equal((await api(`/admin/seguimiento?semestre=${SP}`, tok.anaA)).status, 403);
  // Listados y búsquedas: solo su alcance.
  const docs = await api(`/admin/docentes?limit=200`, tok.anaA);
  assert.deepEqual(docs.data.docentes.map((x) => x.id), [ctx.u.d1.id]);
  const cola = await api(`/admin/reportes-revision?estado=todos&limit=100`, tok.anaA);
  assert.equal(cola.status, 200);
  const colaAdmin = await api(`/admin/reportes-revision?estado=todos&limit=100`, tok.admin);
  const dueños = new Set(cola.data.reportes.map((r) => r.docente_id));
  assert.deepEqual([...dueños], [ctx.u.d1.id], "la cola solo trae reportes de sus docentes (y sí trae los de d1)");
  assert.ok((colaAdmin.data.pagination?.total ?? 0) > (cola.data.pagination?.total ?? 0));
  const otroReporte = (await q(`SELECT id FROM proyecto_entregables WHERE docente_id = $1 LIMIT 1`, [ctx.u.d2.id]))[0].id;
  assert.equal((await api(`/admin/reportes-revision/${otroReporte}/historial`, tok.anaA)).status, 404);
  const ini = await api(`/admin/proyectos?limit=200`, tok.anaA);
  const titulos = ini.data.proyectos.map((p) => p.name);
  assert.ok(titulos.includes(`${M} Proyecto 1`) && !titulos.includes(`${M} Proyecto 2`) && !titulos.includes(`${M} Actividad 1`), titulos.join(", "));
  assert.equal((await api(`/admin/proyectos/${ctx.p.p2}/docentes`, tok.anaA)).status, 404);
  const colab = await api(`/admin/proyectos/${ctx.p.p1}/docentes`, tok.anaA);
  assert.ok(colab.data.docentes.every((x) => x.id === ctx.u.d1.id), "no lista colaboradores fuera de su alcance");
  // Lo que no le corresponde: pantallas globales, escrituras, decisiones y administración.
  for (const [ruta, method] of [["/admin/dashboard", "GET"], ["/admin/metricas", "GET"], ["/admin/indicadores-grupo", "GET"], ["/admin/usuarios", "GET"],
    ["/admin/notificaciones", "GET"], ["/admin/grupos-matriz", "GET"], ["/admin/reportes-revision/1", "PUT"], ["/admin/semestres", "POST"], ["/admin/importaciones", "GET"]]) {
    assert.equal((await api(ruta, tok.anaA, { method, body: method === "GET" ? undefined : {} })).status, 403, `${method} ${ruta}`);
  }
  // Su propia vista de responsables: solo sus docentes y su carga.
  const resp = await api(`/admin/responsables`, tok.anaA);
  assert.equal(resp.status, 200);
  assert.deepEqual(resp.data.docentes.map((x) => x.id), [ctx.u.d1.id]);
  assert.deepEqual(resp.data.carga.map((c) => c.id), [ctx.r.anaA.id]);
  assert.deepEqual(resp.data.candidatos, []);
  assert.equal(resp.data.puede_asignar, false);
});

test("C6. Gestor y pasante: alcance propio; el pasante consulta evidencias de su alcance pero no decide ni ve responsables", { skip }, async () => {
  const g = await api(`/admin/seguimiento`, tok.gestor);
  assert.deepEqual(idsDe(g), [ctx.u.d1.id, ctx.u.d3.id].sort((a, b) => a - b));
  assert.equal((await api(`/admin/seguimiento?gestor_id=${ctx.r.gestor.id}`, tok.gestor)).status, 200);
  assert.equal((await api(`/admin/seguimiento/docentes/${ctx.u.d2.id}`, tok.gestor)).status, 404);
  const p = await api(`/admin/seguimiento`, tok.pas);
  assert.deepEqual(idsDe(p), [ctx.u.d2.id]);
  // Fase 3 (cambio intencional, docs/PERMISOS_Y_ALCANCE.md): antes 403. El pasante consulta las evidencias de SUS docentes del semestre
  // activo para la futura revisión preliminar; aprobar u observar sigue siendo solo del administrador técnico.
  const colaPas = await api(`/admin/reportes-revision?estado=todos&limit=100`, tok.pas);
  assert.equal(colaPas.status, 200);
  assert.ok(colaPas.data.reportes.length > 0 && colaPas.data.reportes.every((r) => r.docente_id === ctx.u.d2.id && r.semestre === SA), "solo d2 y solo el semestre activo");
  assert.equal((await api(`/admin/reportes-revision/${colaPas.data.reportes[0].id}`, tok.pas, { method: "PUT", body: { estado_revision: "aprobado" } })).status, 403);
  assert.equal((await api(`/admin/responsables`, tok.pas)).status, 403);
  // Un perfil administrativo no entra al portal docente, y un docente no entra al administrativo.
  assert.equal((await api(`/docente/${ctx.u.d1.id}/matriz`, tok.anaA)).status, 403);
  assert.equal((await api(`/admin/seguimiento`, tok.d1)).status, 403);
});

test("C7. Coordinación: alcance global, filtros por analista (uno, varios, sin analista) y resumen por responsable sin doble conteo", { skip }, async () => {
  const todo = await api(`/admin/seguimiento?semestre=${SA}`, tok.coord);
  assert.equal(todo.status, 200);
  assert.equal(todo.data.alcance_usuario, "global");
  const porA = await api(`/admin/seguimiento?semestre=${SA}&analista_id=${ctx.r.anaA.id}`, tok.coord);
  assert.deepEqual(idsDe(porA), [ctx.u.d1.id]);
  const ambos = await api(`/admin/seguimiento?semestre=${SA}&analista_id=${ctx.r.anaA.id},${ctx.r.anaB.id}`, tok.coord);
  assert.deepEqual(idsDe(ambos), [ctx.u.d1.id, ctx.u.d2.id, ctx.u.d3.id].sort((a, b) => a - b));
  const sin = await api(`/admin/seguimiento?semestre=${SA}&analista_id=sin`, tok.coord);
  assert.ok(idsDe(sin).includes(ctx.u.d5.id) && !idsDe(sin).includes(ctx.u.d1.id));
  const porGestor = await api(`/admin/seguimiento?semestre=${SA}&gestor_id=${ctx.r.gestor.id}&analista_id=${ctx.r.anaB.id}`, tok.coord);
  assert.deepEqual(idsDe(porGestor), [ctx.u.d3.id], "filtros combinados");
  assert.equal((await api(`/admin/seguimiento?semestre=${SA}&analista_id=abc`, tok.coord)).status, 400);
  // Resumen por analista: cada docente en una sola fila → las filas suman la población y los programados del semestre.
  const filas = todo.data.por_responsable.analista;
  assert.equal(filas.reduce((s, f) => s + f.docentes, 0), todo.data.tarjetas.docentes);
  assert.equal(filas.reduce((s, f) => s + f.programados, 0), todo.data.tarjetas.semestre.programados);
  assert.equal(filas.reduce((s, f) => s + f.vencidos, 0), todo.data.tarjetas.vencidos);
  const filaA = filas.find((f) => f.responsable?.id === ctx.r.anaA.id);
  const sqlA = (await q(
    `SELECT COUNT(*)::int AS n FROM plantilla_entregables t JOIN usuarios u ON u.grupo_matriz_id = t.grupo_id
     JOIN docente_responsables dr ON dr.docente_id = u.id AND dr.vigente AND dr.tipo = 'analista' AND dr.semestre = $1 AND dr.responsable_id = $2`, [SA, ctx.r.anaA.id]
  ))[0].n;
  assert.equal(filaA.programados, sqlA, "programados del analista = SQL independiente");
  assert.ok(filas.some((f) => f.responsable === null), "fila «Sin analista»");
  // La tabla trae los responsables de cada docente.
  const d1 = todo.data.docentes.find((d) => d.id === ctx.u.d1.id);
  assert.equal(d1.responsables.analista.id, ctx.r.anaA.id);
  assert.equal(d1.responsables.gestor.id, ctx.r.gestor.id);
  assert.deepEqual(todo.data.opciones.analistas.map((a) => a.id).sort(), [ctx.r.anaA.id, ctx.r.anaB.id].sort());
  // Coordinación consulta semestres anteriores, la cola de revisión y las pantallas globales, pero no decide entregables ni gestiona usuarios.
  assert.equal((await api(`/admin/seguimiento?semestre=${SP}`, tok.coord)).status, 200);
  assert.equal((await api(`/admin/dashboard`, tok.coord)).status, 200);
  assert.equal((await api(`/admin/reportes-revision`, tok.coord)).status, 200);
  assert.equal((await api(`/admin/usuarios`, tok.coord)).status, 403);
  assert.equal((await api(`/admin/reportes-revision/1`, tok.coord, { method: "PUT", body: { estado: "aprobado" } })).status, 403);
  // Vista de responsables: carga por analista y docentes sin analista.
  const resp = await api(`/admin/responsables?semestre=${SA}`, tok.coord);
  assert.equal(resp.data.puede_asignar, true);
  assert.equal(resp.data.carga.find((c) => c.id === ctx.r.anaB.id).docentes, 2);
  assert.ok(resp.data.totales.sin_analista >= 1);
  assert.ok(resp.data.candidatos.every((c) => c.estado === "activo"));
  const respSP = await api(`/admin/responsables?semestre=${SP}`, tok.coord);
  assert.equal(respSP.data.puede_asignar, false, "semestre cerrado: solo consulta");
});

test("C8. Cambios de rol y de usuarios: solo el administrador técnico; no se deja a un docente con responsables incoherentes", { skip }, async () => {
  const bloqueado = await api(`/admin/usuarios/${ctx.r.anaA.id}`, tok.admin, { method: "PUT", body: { nombre: ctx.r.anaA.nombre, apellido: "Rol", correo: ctx.r.anaA.correo, rol: "docente" } });
  assert.equal(bloqueado.status, 409);
  assert.equal(bloqueado.data.codigo, "RESPONSABLES_VIGENTES");
  assert.equal((await q(`SELECT rol FROM usuarios WHERE id = $1`, [ctx.r.anaA.id]))[0].rol, "analista");
  const creado = await api(`/admin/usuarios`, tok.admin, { method: "POST", body: { nombres: `${M}_Nuevo`, apellidos: "Gestor", correo: `${M}.nuevo@test.local`.toLowerCase(), rol: "gestor" } });
  assert.equal(creado.status, 201, JSON.stringify(creado.data));
  assert.equal(creado.data.role, "Gestor");
  assert.equal((await api(`/admin/usuarios`, tok.coord, { method: "POST", body: { nombres: "X", apellidos: "Y", correo: "tst_sg.x@test.local", rol: "analista" } })).status, 403);
  assert.equal((await api(`/admin/usuarios`, tok.admin, { method: "POST", body: { nombres: "X", apellidos: "Y", correo: "tst_sg.y@test.local", rol: "rector" } })).status, 400);
  const lista = await api(`/admin/usuarios?limit=500`, tok.admin);
  assert.ok(lista.data.usuarios.some((u) => u.rol === "coordinacion" && u.role === "Coordinación"));
  const aud = await q(`SELECT accion FROM auditoria_eventos WHERE actor_id = $1 AND accion = 'usuario.creado'`, [ctx.admin.id]);
  assert.ok(aud.length >= 1);
});

test("C9. P0-01 · /admin/semestres entrega CÓDIGOS (textos) y el filtro de semestre de la bandeja de revisión filtra de verdad en el servidor", { skip }, async () => {
  // Contrato que consume la interfaz (src/app/lib/semestreConsulta.ts, leerSemestres).
  const sem = await api(`/admin/semestres`, tok.coord);
  assert.equal(sem.status, 200);
  assert.ok(sem.data.semestres.every((s) => typeof s === "string"), "semestres es una lista de textos, no de objetos");
  assert.ok(sem.data.semestres.includes(SA) && sem.data.semestres.includes(SP));
  assert.ok(sem.data.detalle.every((d) => typeof d.codigo === "string" && typeof d.activo === "boolean"));
  assert.equal(sem.data.activo.codigo, SA);
  // Los perfiles sin histórico también leen la lista (la interfaz les ofrece solo el activo).
  assert.equal((await api(`/admin/semestres`, tok.anaA)).status, 200);
  // Coordinación (histórico): cada semestre devuelve SOLO sus reportes, y ambos tienen datos en el fixture.
  const cola = async (t, s) => api(`/admin/reportes-revision?estado=todos&limit=100${s ? `&semestre=${s}` : ""}`, t);
  const enSA = await cola(tok.coord, SA);
  const enSP = await cola(tok.coord, SP);
  const todos = await cola(tok.coord);
  assert.equal(enSA.status, 200);
  assert.ok(enSA.data.reportes.length > 0 && enSP.data.reportes.length > 0, "el fixture tiene reportes en ambos semestres");
  assert.ok(enSA.data.reportes.every((r) => r.semestre === SA), "filtro SA");
  assert.ok(enSP.data.reportes.every((r) => r.semestre === SP), "filtro SP");
  assert.ok(enSP.data.reportes.some((r) => r.docente_id === ctx.u.d6.id), "el reporte del semestre anterior aparece al filtrarlo");
  assert.ok(!enSA.data.reportes.some((r) => r.docente_id === ctx.u.d6.id));
  assert.ok(enSA.data.pagination.total + enSP.data.pagination.total <= todos.data.pagination.total);
  // Analista (sin histórico): el semestre activo sí; uno anterior, 403 con código explícito.
  const anaSA = await cola(tok.anaA, SA);
  assert.equal(anaSA.status, 200);
  assert.ok(anaSA.data.reportes.every((r) => r.semestre === SA && r.docente_id === ctx.u.d1.id));
  const anaSP = await cola(tok.anaA, SP);
  assert.equal(anaSP.status, 403);
  assert.equal(anaSP.data.codigo, "SEMESTRE_NO_AUTORIZADO");
});
