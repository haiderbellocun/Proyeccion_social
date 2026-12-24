// Fase 6 · «Mi desempeño» contra PostgreSQL REAL (proysocial_test o una base desechable proysocial_itest_*). Datos sintéticos TST_SG
// (helpers/fixture-seguimiento.js) que se montan y se retiran aquí. Servidor con el flujo de preaprobación APAGADO siempre; con fase31
// en una base desechable, además uno ACTIVO. Casos de docs/EXPERIENCIA_INDICADORES_DOCENTE.md (pruebas).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { entornoPruebasOk } from "./helpers/base-pruebas.js";

process.env.JWT_SECRET ||= "pruebas-desempeno-secreto-largo-0123456789abcdef";
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION;

const DB_OK = entornoPruebasOk();
const AISLADA = DB_OK && /^proysocial_itest_[0-9]{14}_[0-9]{1,7}$/.test(String(process.env.PGDATABASE || ""));
const skip = DB_OK ? false : "Solo en una base de pruebas local";

const { pool } = await import("../../src/db.js");
const { createSessionToken } = await import("../../src/middleware/auth.js");
const { SA, SP, M, montar, desmontar } = await import("./helpers/fixture-seguimiento.js");
const { conSemestreActivo } = await import("./helpers/semestre-activo.js");
const { asignarResponsable } = await import("../../src/services/responsablesService.js");
const { cambiarGrupo } = await import("../../src/services/asignacionDocenteService.js");
const { registrarDesdeMatriz, aplicarRevisionAdmin } = await import("../../src/services/entregableWorkflowService.js");

const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const FASE31 = DB_OK
  ? (await q(`SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_name = 'proyecto_entregables' AND column_name IN ('preaprobado_por','preaprobado_en','preaprobado_envio')`))[0].n === 3
  : false;
const skipFlujo = !DB_OK ? "Solo en una base de pruebas local" : !(FASE31 && AISLADA) ? "Requiere fase31 en una base desechable (scripts/test-aislado.js)" : false;

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUERTO = { off: 4371, on: 4370 };
const servidores = [];
let ctx = {};
const tok = {};

const api = async (modo, ruta, t) => {
  const r = await fetch(`http://127.0.0.1:${PUERTO[modo]}${ruta}`, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const off = (...a) => api("off", ...a);
const on = (...a) => api("on", ...a);

async function levantar(modo, flujo) {
  const env = { ...process.env, PORT: String(PUERTO[modo]), ALLOWED_ORIGIN: "http://localhost:5173", STATIC_DIR: "/nonexistent", DEV_LOGIN_ENABLED: "false" };
  if (flujo) env.PROYSOCIAL_FLUJO_PREAPROBACION = "true";
  else delete env.PROYSOCIAL_FLUJO_PREAPROBACION;
  const srv = spawn(process.execPath, ["src/index.js"], { cwd: backendDir, env, stdio: ["ignore", "pipe", "pipe"] });
  srv.salida = "";
  srv.stdout.on("data", (d) => { srv.salida += String(d); });
  srv.stderr.on("data", (d) => { srv.salida += String(d); });
  servidores.push(srv);
  for (let i = 0; i < 120; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${PUERTO[modo]}/health`)).ok) return srv; } catch { /* iniciando */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`El servidor ${modo} no arrancó:\n${srv.salida}`);
}

const mkUser = async (n, rol) => (await q(
  `INSERT INTO usuarios (nombre, apellido, correo, rol, estado, tipo_docente) VALUES ($1, 'Desempeno', $2, $3, 'activo', $4) RETURNING id, nombre, apellido, correo, rol`,
  [`${M}_${n}`, `${M}.dsp${n}@test.local`.toLowerCase(), rol, rol === "docente" ? "ANTIGUO" : null]
))[0];
const token = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
const metaDe = (d, clave) => d.metas.items.find((m) => m.clave === clave);

before(async () => {
  if (!DB_OK) return;
  ctx = await montar(pool);
  // Metas sintéticas del grupo 1 (activo) y del grupo anterior: distintas para comprobar que se usa el grupo DEL SEMESTRE consultado.
  await q(`UPDATE grupos_matriz SET num_proyectos = 2, num_actividades = 1, num_convenios_nuevos = 1, horas_totales = 12 WHERE id = $1`, [ctx.g.g1]);
  await q(`UPDATE grupos_matriz SET num_proyectos = 3, horas_totales = 30 WHERE id = $1`, [ctx.g.gp]);
  // dH: en SP tuvo el grupo «anterior» (entregable APROBADO); hoy está en el grupo 1 del semestre activo.
  ctx.dH = await mkUser("Historico", "docente");
  const pH = (await q(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ($1, $2, $3, 'proyecto', (SELECT fecha_inicio FROM semestres WHERE codigo = $4), 16) RETURNING id`, [`${M} Proyecto historico desempeno`, ctx.prog1, ctx.dH.id, SP]))[0].id;
  await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) SELECT $1, n, s.fecha_inicio + (n - 1) * 7, s.fecha_inicio + (n - 1) * 7 + 6 FROM semestres s, generate_series(1, 16) n WHERE s.codigo = $2`, [pH, SP]);
  await conSemestreActivo(q, SP, async () => {
    await cambiarGrupo(pool, { docenteId: ctx.dH.id, grupoId: ctx.g.gp, actorId: ctx.admin.id, motivo: "Grupo del semestre anterior (prueba de desempeño)" });
    const r = await registrarDesdeMatriz(pool, { docenteId: ctx.dH.id, actorId: ctx.dH.id, plantillaId: ctx.tpl.gp[0], completado: true, proyectoId: pH, datos: { url_evidencia: [`https://drive.google.com/file/d/TSTDSP-${ctx.dH.id}/view`] } });
    await aplicarRevisionAdmin(pool, { entregableId: r.entregable_id, estadoNuevo: "aprobado", actorId: ctx.admin.id });
  });
  await cambiarGrupo(pool, { docenteId: ctx.dH.id, grupoId: ctx.g.g1, actorId: ctx.admin.id, motivo: "Cambio al semestre activo (prueba de desempeño)" });
  ctx.r = { gestor: await mkUser("Gestor", "gestor"), ana: await mkUser("Analista", "analista"), coord: await mkUser("Coord", "coordinacion") };
  const asignar = (docenteId, tipo, responsableId) => asignarResponsable(pool, { docenteId, tipo, responsableId, semestre: SA, motivo: "Asignación de la prueba de desempeño", actorId: ctx.admin.id });
  await asignar(ctx.dH.id, "gestor", ctx.r.gestor.id);
  await asignar(ctx.u.d1.id, "analista", ctx.r.ana.id);
  tok.admin = token(ctx.admin);
  for (const [k, u] of Object.entries(ctx.r)) tok[k] = token(u);
  for (const k of ["d1", "d2", "d4", "d5"]) tok[k] = token(ctx.u[k]);
  tok.dH = token(ctx.dH);
  await levantar("off", false);
  if (FASE31 && AISLADA) await levantar("on", true);
});

after(async () => {
  for (const s of servidores) s.kill();
  if (DB_OK) {
    await q(
      `DELETE FROM auditoria_eventos WHERE actor_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)
          OR (entidad = 'proyecto_entregable' AND entidad_id IN (SELECT id::text FROM proyecto_entregables WHERE docente_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)))`,
      [`${M}.%`]
    ).catch(() => {});
    await desmontar(pool, ctx);
    const r = (await q(
      `SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u, (SELECT COUNT(*) FROM docente_responsables WHERE semestre = ANY($2::text[]))::int dr,
              (SELECT COUNT(*) FROM semestres WHERE codigo = ANY($2::text[]))::int s, (SELECT COUNT(*) FROM grupos_matriz WHERE nombre LIKE $3)::int g`,
      [`${M}.%`, [SA, SP], `${M}%`]
    ))[0];
    assert.deepEqual(r, { u: 0, dr: 0, s: 0, g: 0 }, "no deben quedar fixtures");
  }
  await pool.end();
});

test("1 y 11 · el docente ve los mismos indicadores canónicos que administración, coordinación y su analista (mismo semestre y corte)", { skip }, async () => {
  const yo = await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1);
  assert.equal(yo.status, 200);
  const perfil = await off(`/admin/docentes/${ctx.u.d1.id}/perfil`, tok.admin);
  assert.deepEqual(yo.data.indicadores, perfil.data.stats.indicadores, "mismo contrato canónico que /admin/docentes/:id/perfil");
  for (const t of [tok.admin, tok.coord, tok.ana]) {
    const r = await off(`/admin/docentes/${ctx.u.d1.id}/desempeno`, t);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.indicadores, yo.data.indicadores);
    assert.deepEqual(r.data.metas.items.map((m) => [m.clave, m.meta, m.valor_alcanzado, m.porcentaje_avance]), yo.data.metas.items.map((m) => [m.clave, m.meta, m.valor_alcanzado, m.porcentaje_avance]));
    assert.deepEqual(r.data.evolucion.semanal.map((p) => p.real_pct), yo.data.evolucion.semanal.map((p) => p.real_pct));
  }
  const seg = await off(`/admin/seguimiento/docentes/${ctx.u.d1.id}?semestre=${SA}`, tok.admin);
  assert.equal(seg.status, 200);
  const i = yo.data.indicadores;
  assert.equal(i.semestre, SA);
  assert.equal(i.semana_academica, 4);
  assert.equal(i.programados, 6);
  assert.equal(i.aprobados, 1);
  assert.equal(yo.data.contexto.semestre, SA);
  assert.equal(yo.data.contexto.solo_lectura, false);
});

test("6, 7, 9 y 10 · evolución semanal y mensual del calendario del semestre; futuros sin valor real", { skip }, async () => {
  const { data } = await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1);
  const s = data.evolucion.semanal;
  assert.equal(s.length, 16);
  assert.ok(s.slice(0, 4).every((p) => !p.futuro && p.real_pct != null));
  assert.ok(s.slice(4).every((p) => p.futuro && p.real_pct === null && p.esperado_pct != null));
  assert.equal(s[3].corte, data.contexto.fecha_corte);
  assert.deepEqual(data.evolucion.mensual.map((m) => m.clave), data.calendario.meses.map((m) => m.clave));
  assert.equal(data.evolucion.calidad, "completa");
});

test("12 y 13 · metas del grupo del semestre: registradas, convenios sin avance verificable y horas aprobadas", { skip }, async () => {
  const { data } = await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1);
  assert.equal(data.metas.grupo.id, ctx.g.g1);
  const p = metaDe(data, "proyectos");
  assert.equal(p.meta, 2);
  assert.equal(p.valor_alcanzado, 1, "d1 es responsable del Proyecto 1");
  assert.equal(p.pendiente, 1);
  assert.equal(p.porcentaje_avance, 50);
  assert.deepEqual(p.detalle.iniciativas.map((x) => [x.id, x.vinculo]), [[ctx.p.p1, "registrada_y_reportada"]]);
  assert.equal(p.detalle.entregables.length, 6);
  assert.ok(p.detalle.observaciones.some((o) => o.comentario_revision === "Falta el anexo firmado"));
  assert.equal(p.linea_entregables.evidencias.aprobadas, 1);
  assert.equal(metaDe(data, "actividades").valor_alcanzado, 0);
  const c = metaDe(data, "convenios_nuevos");
  assert.equal(c.estado, "avance_no_disponible");
  assert.equal(c.valor_alcanzado, null);
  assert.match(c.avance.motivo, /sin distinguir/);
  assert.equal(metaDe(data, "convenios_dinamizados").estado, "no_asignada");
  const h = metaDe(data, "horas");
  assert.equal(h.meta, 12);
  assert.equal(h.valor_alcanzado, 2, "un entregable aprobado de 2 h");
  assert.equal(h.avance.verificacion, "aprobado");
});

test("14 · semestre anterior: metas del grupo de ESE semestre (historial), solo lectura y sin acciones", { skip }, async () => {
  const act = await off(`/docente/${ctx.dH.id}/desempeno`, tok.dH);
  assert.equal(act.data.metas.grupo.id, ctx.g.g1);
  assert.equal(metaDe(act.data, "proyectos").meta, 2);
  const ant = await off(`/docente/${ctx.dH.id}/desempeno?semestre=${SP}`, tok.dH);
  assert.equal(ant.status, 200);
  assert.equal(ant.data.metas.grupo.id, ctx.g.gp, "no se usa el grupo vigente");
  assert.equal(metaDe(ant.data, "proyectos").meta, 3);
  assert.equal(metaDe(ant.data, "horas").meta, 30);
  assert.ok(ant.data.metas.nota_historica);
  assert.equal(ant.data.contexto.solo_lectura, true);
  assert.equal(ant.data.contexto.historico, true);
  assert.equal(ant.data.indicadores.programados, 1);
  assert.equal(ant.data.indicadores.aprobados, 1);
  assert.ok(ant.data.mensajes.some((m) => m.id === "historico"));
  const todas = Object.values(ant.data.acciones.docente).flatMap((l) => l.items);
  assert.ok(todas.every((x) => x.enlace === null && x.accion === null));
  assert.equal(act.data.indicadores.programados, 6, "el activo no incluye nada del anterior");
});

test("15 y 16 · sin grupo: sin matriz ni metas; grupo sin entregables: sin_entregables", { skip }, async () => {
  const sg = await off(`/docente/${ctx.u.d4.id}/desempeno`, tok.d4);
  assert.equal(sg.status, 200);
  assert.equal(sg.data.contexto.sin_matriz, true);
  assert.equal(sg.data.metas.disponible, false);
  assert.equal(sg.data.indicadores.aplicabilidad, "sin_entregables");
  const gv = await off(`/docente/${ctx.u.d5.id}/desempeno`, tok.d5);
  assert.equal(gv.data.indicadores.aplicabilidad, "sin_entregables");
  assert.ok(gv.data.mensajes.some((m) => m.id === "sin_entregables"));
});

test("17, 18, 19 y 20 · observados, vencidos, acciones y revisión pendiente separada del docente", { skip }, async () => {
  const { data } = await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1);
  const a = data.acciones;
  assert.equal(a.docente.vencidos.total, 1, "S3 observado y vencido");
  assert.equal(a.docente.vencidos.items[0].comentario_revision, "Falta el anexo firmado");
  assert.equal(a.docente.observados.total, 0, "no se repite en observados");
  assert.equal(a.docente.proximos.total, 2, "S4 y S5 vencen en los próximos 14 días");
  assert.equal(a.revision.en_revision.total, 1);
  assert.match(a.docente.vencidos.items[0].enlace, /^\/docente\/matriz\?plantilla=\d+$/);
  assert.ok(data.mensajes.some((m) => m.id === "exigibles_revision" && m.responsable === "revision"));
  assert.ok(data.mensajes.some((m) => m.id === "observados" && m.responsable === "docente"));
  assert.equal(data.complementarios.preaprobacion, null, "flujo apagado: sin indicadores de preaprobación");
  const p = data.complementarios.particion;
  assert.equal(p.aprobados + p.en_revision + p.pendientes + p.vencidos, p.programados);
});

test("21 · preaprobación activa: revisión preliminar y decisión definitiva separadas, sin cambiar el indicador", { skip: skipFlujo }, async () => {
  const offD = (await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1)).data;
  const onD = (await on(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1)).data;
  assert.equal(onD.contexto.flujo_preaprobacion, true);
  assert.deepEqual(onD.complementarios.preaprobacion, { pendientes_revision_preliminar: 1, pendientes_decision_definitiva: 0 });
  assert.equal(onD.acciones.revision.revision_preliminar.total, 1);
  for (const c of ["cumplimiento_pct", "avance_real_pct", "avance_esperado_pct", "brecha_pp", "semaforo"]) assert.equal(onD.indicadores[c], offD.indicadores[c], c);
});

test("22 · preaprobación apagada por omisión", { skip }, async () => {
  const { data } = await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1);
  assert.equal(data.contexto.flujo_preaprobacion, false);
  assert.equal(data.acciones.revision.revision_preliminar, undefined);
});

test("23 · aislamiento entre docentes: nadie ve el desempeño de otro fuera de su alcance", { skip }, async () => {
  assert.equal((await off(`/docente/${ctx.u.d2.id}/desempeno`, tok.d1)).status, 403);
  assert.equal((await off(`/docente/${ctx.u.d1.id}/desempeno`)).status, 401);
  const g = await off(`/admin/docentes/${ctx.u.d1.id}/desempeno`, tok.gestor);
  assert.ok([403, 404].includes(g.status), `gestor sin d1 en su alcance: ${g.status}`);
  assert.equal((await off(`/admin/docentes/${ctx.dH.id}/desempeno`, tok.gestor)).status, 200);
  assert.equal((await off(`/admin/docentes/${ctx.u.d1.id}/desempeno`, tok.d1)).status, 403, "un docente no entra a /admin");
});

test("24 · aislamiento entre semestres: los perfiles limitados no consultan otros semestres; el docente solo los suyos", { skip }, async () => {
  assert.equal((await off(`/admin/docentes/${ctx.dH.id}/desempeno?semestre=${SP}`, tok.gestor)).status, 403);
  const adm = await off(`/admin/docentes/${ctx.dH.id}/desempeno?semestre=${SP}`, tok.admin);
  assert.equal(adm.status, 200);
  assert.equal(adm.data.metas.grupo.id, ctx.g.gp);
  assert.equal(adm.data.contexto.historico, true);
  assert.equal((await off(`/docente/${ctx.u.d1.id}/desempeno?semestre=${SP}`, tok.d1)).status, 404, "d1 no tuvo matriz en SP");
  assert.equal((await off(`/docente/${ctx.u.d1.id}/desempeno?semestre=todos`, tok.d1)).status, 400);
});
