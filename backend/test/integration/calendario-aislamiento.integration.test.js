// Fase 5 · Calendario dinámico y aislamiento semestral contra PostgreSQL REAL (proysocial_test o una base desechable proysocial_itest_*).
// Casos 11–30 de docs/CALENDARIO_Y_AISLAMIENTO_SEMESTRAL.md §14. Datos sintéticos (prefijo TST_SG, helpers/fixture-seguimiento.js) que se
// montan y se retiran aquí. Servidor con el flujo de preaprobación APAGADO siempre; con fase31 en una base desechable, además uno ACTIVO
// (casos 26–27). Sin correos (EMAIL_ENABLED=false). No usa migraciones nuevas.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { entornoPruebasOk } from "./helpers/base-pruebas.js";

process.env.JWT_SECRET ||= "pruebas-calendario-secreto-largo-0123456789abcdef";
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
const { sumarDias } = await import("../../src/services/matrizService.js");

const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const FASE31 = DB_OK
  ? (await q(`SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_name = 'proyecto_entregables' AND column_name IN ('preaprobado_por','preaprobado_en','preaprobado_envio')`))[0].n === 3
  : false;
const skipFlujo = !DB_OK ? "Solo en una base de pruebas local" : !(FASE31 && AISLADA) ? "Requiere fase31 en una base desechable (scripts/test-aislado.js)" : false;

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUERTO = { off: 4366, on: 4365 };
const servidores = [];
let ctx = {};
const tok = {};

const api = async (modo, ruta, t, { method = "GET", body } = {}) => {
  const r = await fetch(`http://127.0.0.1:${PUERTO[modo]}${ruta}`, {
    method,
    headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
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
  `INSERT INTO usuarios (nombre, apellido, correo, rol, estado, tipo_docente) VALUES ($1, 'Calendario', $2, $3, 'activo', $4) RETURNING id, nombre, apellido, correo, rol`,
  [`${M}_${n}`, `${M}.cal${n}@test.local`.toLowerCase(), rol, rol === "docente" ? "ANTIGUO" : null]
))[0];
const token = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
const asignar = (docenteId, tipo, responsableId) =>
  asignarResponsable(pool, { docenteId, tipo, responsableId, semestre: SA, motivo: "Asignación de la prueba de calendario", actorId: ctx.admin.id });
const iniciativa = async (titulo, responsable, desde, { semanas = 16, conSemanas = true, fin = null } = {}) => {
  const p = (await q(
    `INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas, fecha_fin_estimada) VALUES ($1, $2, $3, 'proyecto', $4::date, $5, $6::date) RETURNING id`,
    [`${M} ${titulo}`, ctx.prog1, responsable, desde, semanas, fin]
  ))[0].id;
  if (conSemanas) for (let n = 1; n <= semanas; n += 1) await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) VALUES ($1, $2, $3::date, $4::date)`, [p, n, sumarDias(desde, (n - 1) * 7), sumarDias(desde, (n - 1) * 7 + 6)]);
  return p;
};
const entregableDe = async (docenteId, plantillaId) => (await q(`SELECT id FROM proyecto_entregables WHERE docente_id = $1 AND plantilla_id = $2 ORDER BY id LIMIT 1`, [docenteId, plantillaId]))[0]?.id;
const estadoDe = async (id) => (await q(`SELECT estado_revision FROM proyecto_entregables WHERE id = $1`, [id]))[0].estado_revision;

before(async () => {
  if (!DB_OK) return;
  ctx = await montar(pool);
  const sem = Object.fromEntries((await q(`SELECT codigo, fecha_inicio::text fi, fecha_fin::text ff FROM semestres WHERE codigo = ANY($1::text[])`, [[SA, SP]])).map((r) => [r.codigo, r]));
  ctx.sem = sem;
  // dH: docente con historia — en SP tuvo el grupo «anterior» (entregable APROBADO) y hoy está en el grupo 1 del semestre activo.
  ctx.dH = await mkUser("Historico", "docente");
  ctx.pH = await iniciativa("Proyecto historico", ctx.dH.id, sem[SP].fi);
  await conSemestreActivo(q, SP, async () => {
    await cambiarGrupo(pool, { docenteId: ctx.dH.id, grupoId: ctx.g.gp, actorId: ctx.admin.id, motivo: "Grupo del semestre anterior (prueba)" });
    const r = await registrarDesdeMatriz(pool, {
      docenteId: ctx.dH.id, actorId: ctx.dH.id, plantillaId: ctx.tpl.gp[0], completado: true, proyectoId: ctx.pH,
      datos: { url_evidencia: [`https://drive.google.com/file/d/TSTCAL-${ctx.dH.id}/view`] },
    });
    ctx.eH = r.entregable_id;
    await aplicarRevisionAdmin(pool, { entregableId: ctx.eH, estadoNuevo: "aprobado", actorId: ctx.admin.id });
  });
  await cambiarGrupo(pool, { docenteId: ctx.dH.id, grupoId: ctx.g.g1, actorId: ctx.admin.id, motivo: "Cambio al semestre activo (prueba)" });
  // d6 sigue con su grupo del semestre anterior. Iniciativa VIGENTE (empezó en el semestre anterior, sin fin conocido) y una cerrada (pp).
  ctx.pV = await iniciativa("Vigente desde antes", ctx.u.d6.id, sumarDias(sem[SA].fi, -200), { semanas: null, conSemanas: false });
  ctx.e6 = await entregableDe(ctx.u.d6.id, ctx.tpl.gp[0]);
  ctx.r = { gestor: await mkUser("Gestor", "gestor"), ana: await mkUser("Analista", "analista"), pas: await mkUser("Pasante", "pasante"), coord: await mkUser("Coord", "coordinacion") };
  for (const d of [ctx.u.d6, ctx.dH]) await asignar(d.id, "gestor", ctx.r.gestor.id);
  for (const d of [ctx.u.d6, ctx.u.d1]) { await asignar(d.id, "analista", ctx.r.ana.id); await asignar(d.id, "pasante", ctx.r.pas.id); }
  tok.admin = token(ctx.admin);
  for (const [k, u] of Object.entries(ctx.r)) tok[k] = token(u);
  tok.dH = token(ctx.dH);
  tok.d1 = token(ctx.u.d1);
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
    if (FASE31) await q(`UPDATE proyecto_entregables SET preaprobado_por = NULL, preaprobado_en = NULL, preaprobado_envio = NULL WHERE preaprobado_por IN (SELECT id FROM usuarios WHERE correo ILIKE $1)`, [`${M}.%`]);
    await desmontar(pool, ctx);
    const r = (await q(
      `SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u, (SELECT COUNT(*) FROM docente_responsables WHERE semestre = ANY($2::text[]))::int dr,
              (SELECT COUNT(*) FROM semestres WHERE codigo = ANY($2::text[]))::int s`,
      [`${M}.%`, [SA, SP]]
    ))[0];
    assert.deepEqual(r, { u: 0, dr: 0, s: 0 }, "no deben quedar fixtures");
  }
  await pool.end();
});

const dentroDe = (clave, s) => clave >= s.fi.slice(0, 7) && clave <= s.ff.slice(0, 7);

test("17/24/25 · administrador: consulta histórica con el historial de grupos; el cambio de grupo no altera el semestre anterior ni sus aprobaciones", { skip }, async () => {
  const actual = await off(`/admin/docentes/${ctx.dH.id}/matriz`, tok.admin);
  assert.equal(actual.status, 200);
  assert.equal(actual.data.items.length, ctx.tpl.g1.length, "sin parámetro: grupo vigente (semestre activo)");
  assert.equal(actual.data.periodo.semestre, SA);
  const hist = await off(`/admin/docentes/${ctx.dH.id}/matriz?semestre=${SP}`, tok.admin);
  assert.equal(hist.status, 200);
  assert.equal(hist.data.periodo.semestre, SP);
  assert.equal(hist.data.items.length, 1, "la matriz del semestre anterior se resuelve con docente_grupo_matriz (fase28)");
  assert.equal(hist.data.items[0].estado, "aprobado", "la aprobación histórica se conserva");
  assert.equal(hist.data.items[0].entregable_id, ctx.eH);
  assert.equal(hist.data.calendario.codigo, SP);
  assert.ok(hist.data.calendario.meses.every((m) => dentroDe(m.clave, ctx.sem[SP])), "solo meses del semestre consultado");
  assert.ok(hist.data.items.every((i) => i.ubicacion_periodo !== "en_periodo" || dentroDe(i.mes_academico, ctx.sem[SP])));
  // Seguimiento del semestre anterior: dH aparece (antes desaparecía al cambiar de grupo) con su aprobación.
  const seg = await off(`/admin/seguimiento?semestre=${SP}&periodo=semestre`, tok.admin);
  assert.equal(seg.status, 200);
  const fila = seg.data.docentes.find((d) => Number(d.id) === ctx.dH.id);
  assert.ok(fila, "el docente con historial aparece en su semestre anterior");
  assert.deepEqual([fila.semestre.total, fila.semestre.aprobados], [1, 1]);
  // Coordinación también consulta históricos (seguimiento.historico).
  assert.equal((await off(`/admin/docentes/${ctx.dH.id}/matriz?semestre=${SP}`, tok.coord)).status, 200);
  assert.equal((await off(`/admin/seguimiento?semestre=${SP}`, tok.coord)).status, 200);
  // Un semestre sin matriz del docente: 200 con ítems vacíos y motivo (no 404, no datos de otro semestre).
  const sinMatriz = await off(`/admin/docentes/${ctx.u.d1.id}/matriz?semestre=${SP}`, tok.admin);
  assert.equal(sinMatriz.status, 200);
  assert.deepEqual([sinMatriz.data.items.length, sinMatriz.data.periodo.sin_matriz], [0, true]);
});

test("18 · docente: consulta autorizada de su propio historial (solo lectura); no ve semestres sin matriz ni el historial de otro", { skip }, async () => {
  const m = await off(`/docente/${ctx.dH.id}/matriz`, tok.dH);
  assert.equal(m.status, 200);
  assert.deepEqual(m.data.semestres_disponibles.map((s) => s.codigo).sort(), [SA, SP].sort());
  const h = await off(`/docente/${ctx.dH.id}/matriz?semestre=${SP}`, tok.dH);
  assert.equal(h.status, 200);
  assert.deepEqual([h.data.periodo.semestre, h.data.periodo.historico, h.data.periodo.solo_lectura], [SP, true, true]);
  assert.deepEqual(h.data.items.map((i) => i.estado), ["aprobado"]);
  const st = await off(`/docente/${ctx.dH.id}/matriz-stats?semestre=${SP}`, tok.dH);
  assert.equal(st.status, 200);
  assert.equal(st.data.resumen.total, 1);
  assert.equal((await off(`/docente/${ctx.u.d1.id}/matriz?semestre=${SP}`, tok.d1)).status, 404, "semestre sin matriz del docente");
  assert.ok([403, 404].includes((await off(`/docente/${ctx.dH.id}/matriz?semestre=${SP}`, tok.d1)).status), "otro docente no consulta el historial ajeno");
  assert.equal((await off(`/docente/${ctx.dH.id}/matriz?semestre=1999A`, tok.dH)).status, 404);
  assert.equal((await off(`/docente/${ctx.dH.id}/matriz?semestre=todos`, tok.dH)).status, 400);
});

test("19/20/21/22 · gestor, analista y pasante: semestre histórico rechazado (también con el identificador manipulado)", { skip }, async () => {
  for (const k of ["gestor", "ana", "pas"]) {
    for (const s of [SP, SP.toLowerCase(), ` ${SP} `, "todos", "*", "2999A"]) {
      const r = await off(`/admin/seguimiento?semestre=${encodeURIComponent(s)}`, tok[k]);
      assert.equal(r.status, 403, `${k} · ${s}`);
      assert.equal(r.data.codigo, "SEMESTRE_NO_AUTORIZADO");
    }
    assert.equal((await off(`/admin/docentes/${ctx.u.d6.id}/matriz?semestre=${SP}`, tok[k])).status, 403, `${k} matriz histórica`);
    assert.equal((await off(`/admin/docentes/${ctx.u.d6.id}/matriz-stats?semestre=${SP}`, tok[k])).status, 403, `${k} stats históricas`);
    assert.equal((await off(`/admin/reportes-revision?semestre=${SP}`, tok[k])).status, 403, `${k} bandeja histórica`);
  }
  // Administrador: inexistente → 404, formato inválido → 400, repetido → 400.
  assert.equal((await off(`/admin/seguimiento?semestre=1999A`, tok.admin)).status, 404);
  assert.equal((await off(`/admin/seguimiento?semestre=x`, tok.admin)).status, 400);
  assert.equal((await off(`/admin/docentes/${ctx.dH.id}/matriz?semestre=${SA}&semestre=${SP}`, tok.admin)).status, 400);
});

test("8 · aislamiento: un perfil con alcance ve el semestre ACTIVO aunque el grupo vigente del docente sea de un semestre anterior", { skip }, async () => {
  // d6 conserva su grupo del semestre anterior. Antes, /admin/docentes/:id/matriz mostraba ese semestre a gestor/analista/pasante.
  for (const k of ["gestor", "ana", "pas"]) {
    const m = await off(`/admin/docentes/${ctx.u.d6.id}/matriz`, tok[k]);
    assert.equal(m.status, 200, k);
    assert.deepEqual([m.data.items.length, m.data.periodo.semestre, m.data.periodo.sin_matriz], [0, SA, true], k);
    const st = await off(`/admin/docentes/${ctx.u.d6.id}/matriz-stats`, tok[k]);
    assert.equal(st.data.resumen.total, 0, k);
    assert.equal(st.data.calendario.codigo, SA, k);
    const pf = await off(`/admin/docentes/${ctx.u.d6.id}/perfil`, tok[k]);
    assert.equal(pf.status, 200, k);
    assert.equal(pf.data.stats.total_plantillas, 0, k);
  }
  const lista = await off(`/admin/docentes?page=1&limit=100`, tok.gestor);
  assert.equal(lista.status, 200);
  const d6 = lista.data.docentes.find((d) => Number(d.id) === ctx.u.d6.id);
  assert.ok(d6, "el docente asignado aparece en la lista del gestor");
  assert.equal(d6.porcentaje_avance, null, "sin matriz en el semestre activo: sin avance (no el del semestre anterior)");
  // El administrador sin parámetro conserva el comportamiento anterior (grupo vigente).
  assert.equal((await off(`/admin/docentes/${ctx.u.d6.id}/matriz`, tok.admin)).data.items.length, 1);
});

test("23 · iniciativas: un perfil con alcance solo ve las que tienen actividad en el semestre activo (vigentes de antes incluidas)", { skip }, async () => {
  const ids = (r) => r.data.proyectos.map((p) => Number(p.id));
  const g = await off(`/admin/proyectos?page=1&limit=100`, tok.gestor);
  assert.equal(g.status, 200);
  assert.ok(ids(g).includes(ctx.pV), "iniciativa vigente que empezó en un semestre anterior");
  assert.ok(!ids(g).includes(ctx.p.pp), "iniciativa solo del semestre anterior");
  assert.ok(!ids(g).includes(ctx.pH), "iniciativa del semestre anterior de otro docente asignado");
  assert.equal((await off(`/admin/proyectos/${ctx.p.pp}/docentes`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/proyectos/${ctx.pV}/docentes`, tok.gestor)).status, 200);
  const ini = await off(`/admin/docentes/${ctx.u.d6.id}/iniciativas`, tok.gestor);
  assert.deepEqual(ini.data.iniciativas.map((i) => Number(i.id)).sort(), [ctx.pV].sort());
  // Administración y coordinación: todas (la iniciativa no se modifica ni se clasifica por su fecha de creación).
  for (const k of ["admin", "coord"]) {
    const a = await off(`/admin/proyectos?page=1&limit=200`, tok[k]);
    for (const p of [ctx.pV, ctx.p.pp, ctx.pH]) assert.ok(ids(a).includes(p), `${k} ve ${p}`);
    assert.equal((await off(`/admin/proyectos/${ctx.p.pp}/docentes`, tok[k])).status, 200);
  }
  // Iniciativa con actividad en VARIOS semestres (p1 empieza en el activo; se le agrega un entregable del anterior): visible, pero su detalle
  // de entregables para el perfil limitado solo sale del semestre activo (la bandeja y la matriz se limitan por semestre).
  const b = await off(`/admin/reportes-revision?estado=enviado&page=1&limit=100`, tok.gestor);
  assert.equal(b.status, 200);
  assert.ok(!b.data.data.some((x) => Number(x.id) === ctx.e6), "el envío del semestre anterior no aparece en la bandeja del perfil limitado");
});

test("11/12 · excepción individual fuera del periodo: se muestra aparte, sin ocultarse ni contaminar el cronograma", { skip }, async () => {
  const fin = sumarDias(ctx.sem[SA].ff, 10);
  await q(`INSERT INTO docente_entregable_excepciones (docente_id, plantilla_id, fecha_fin_override, motivo, creado_por) VALUES ($1, $2, $3::date, 'Prórroga autorizada (prueba)', $4)`, [ctx.u.d2.id, ctx.tpl.g1[5], fin, ctx.admin.id]);
  const m = await off(`/admin/docentes/${ctx.u.d2.id}/matriz`, tok.admin);
  assert.equal(m.data.items.length, 6, "el entregable sigue en la matriz");
  const it = m.data.items.find((i) => i.plantilla_id === ctx.tpl.g1[5]);
  assert.deepEqual([it.fecha_fin_calculada, it.ubicacion_periodo, it.tiene_excepcion], [fin, "despues_del_periodo", true]);
  const st = await off(`/admin/docentes/${ctx.u.d2.id}/matriz-stats`, tok.admin);
  const fuera = st.data.por_mes.find((x) => x.clave === "fuera_del_periodo");
  assert.equal(fuera?.total, 1);
  assert.ok(!st.data.calendario.meses.some((x) => x.clave === fin.slice(0, 7) && !dentroDe(x.clave, ctx.sem[SA])), "el mes de la prórroga no entra al calendario");
  assert.equal(st.data.resumen.total, 6);
});

test("13/14/15 · consistencia: matriz, dashboard y reportes usan el mismo calendario (sin meses ajenos)", { skip }, async () => {
  const [mz, ms, db] = await Promise.all([
    off(`/docente/${ctx.u.d1.id}/matriz`, tok.d1), off(`/docente/${ctx.u.d1.id}/matriz-stats`, tok.d1), off(`/docente/${ctx.u.d1.id}/dashboard-stats`, tok.d1),
  ]);
  for (const r of [mz, ms, db]) assert.equal(r.status, 200);
  const cal = mz.data.calendario.meses.map((m) => m.clave);
  assert.ok(cal.length >= 1 && cal.every((c) => dentroDe(c, ctx.sem[SA])));
  assert.deepEqual(ms.data.calendario.meses.map((m) => m.clave), cal);
  assert.deepEqual(db.data.calendario.meses.map((m) => m.clave), cal);
  const claves = (filas, k) => filas.map((f) => f[k]).filter((c) => /^\d{4}-\d{2}$/.test(c));
  assert.deepEqual(claves(ms.data.por_mes, "clave"), cal, "por_mes = meses del calendario");
  assert.deepEqual(claves(db.data.byMonth, "clave"), cal, "dashboard = meses del calendario");
  assert.equal(ms.data.por_mes.reduce((a, f) => a + f.total, 0), mz.data.items.length);
  assert.equal(db.data.byMonth.reduce((a, f) => a + f.total, 0), mz.data.items.length);
  // La etiqueta heredada de la plantilla (Septiembre/Octubre en el fixture) no decide el mes: lo decide la fecha efectiva.
  for (const i of mz.data.items) if (i.fecha_fin_calculada) assert.equal(i.mes_academico, i.fecha_fin_calculada.slice(0, 7));
  // Reportes y seguimiento del mismo semestre: mismos meses.
  const [seg, met] = await Promise.all([off(`/admin/seguimiento`, tok.admin), off(`/admin/metricas`, tok.admin)]);
  assert.deepEqual(seg.data.calendario.meses.map((m) => m.clave), cal);
  assert.deepEqual(seg.data.opciones.meses_calendario.map((m) => m.clave), cal);
  assert.deepEqual(met.data.por_mes.map((m) => m.clave), cal);
  // Filtro por mes con la clave del calendario: solo ítems cuya fecha efectiva cae en ese mes.
  const mes = cal[0];
  const fm = await off(`/admin/seguimiento?mes=${mes}`, tok.admin);
  assert.equal(fm.status, 200);
  assert.equal(fm.data.periodo.mes_clave, mes);
});

test("16 · indicadores sin contaminación entre semestres (mismas fórmulas, solo entregables del semestre consultado)", { skip }, async () => {
  const sa = await off(`/admin/seguimiento?periodo=semestre`, tok.admin);
  const filaSA = sa.data.docentes.find((d) => Number(d.id) === ctx.dH.id);
  assert.equal(filaSA.semestre.total, ctx.tpl.g1.length, "en el activo cuenta solo el grupo 1 (no el aprobado del anterior)");
  assert.equal(filaSA.semestre.aprobados, 0);
  const sp = await off(`/admin/seguimiento?semestre=${SP}&periodo=semestre`, tok.admin);
  const totalSP = sp.data.docentes.reduce((a, d) => a + d.semestre.total, 0);
  assert.equal(totalSP, 2, "SP: d6 y dH, un entregable cada uno");
  assert.equal(sp.data.tarjetas.semestre.programados, 2);
  assert.equal(sp.data.tarjetas.semestre.aprobados, 1);
  assert.ok(!sp.data.docentes.some((d) => Number(d.id) === ctx.u.d1.id), "un docente solo del semestre activo no entra al anterior");
});

test("26/27/28 · preaprobación y semestre (flujo apagado): un envío del semestre anterior no se decide desde un perfil con alcance", { skip }, async () => {
  const antes = await estadoDe(ctx.e6);
  for (const [k, estado] of [["ana", "aprobado"], ["ana", "observado"], ["pas", "aprobado"], ["gestor", "aprobado"]]) {
    const r = await off(`/admin/reportes-revision/${ctx.e6}`, tok[k], { method: "PUT", body: { estado_revision: estado, comentario: "Intento fuera del semestre (prueba)" } });
    assert.ok([403, 404].includes(r.status), `${k} ${estado}: ${r.status}`);
  }
  assert.equal(await estadoDe(ctx.e6), antes, "sin cambios");
  const me = await off(`/auth/me`, tok.pas);
  assert.deepEqual(me.data.flujos, { preaprobacion: false, preaprobacion_incompatible: false }, "la bandera sigue apagada por omisión");
});

test("26/27 · flujo ACTIVO: el pasante preaprueba en el semestre autorizado y no fuera de él; la auditoría guarda el semestre", { skip: skipFlujo }, async () => {
  const fuera = await on(`/admin/reportes-revision/${ctx.e6}/preaprobar`, tok.pas, { method: "POST", body: { envio_numero: 1 } });
  assert.equal(fuera.status, 404, "envío del semestre anterior");
  assert.equal((await on(`/admin/reportes-revision/${ctx.e6}`, tok.ana, { method: "PUT", body: { estado_revision: "aprobado", envio_numero: 1 } })).status, 404);
  const cola = await on(`/admin/reportes-revision?estado=pendiente_preliminar&page=1&limit=100`, tok.pas);
  assert.equal(cola.status, 200);
  assert.ok(!cola.data.data.some((x) => Number(x.id) === ctx.e6));
  const dentro = await entregableDe(ctx.u.d1.id, ctx.tpl.g1[1]); // enviado en el semestre activo
  const r = await on(`/admin/reportes-revision/${dentro}/preaprobar`, tok.pas, { method: "POST", body: { envio_numero: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const [aud] = await q(`SELECT detalle FROM auditoria_eventos WHERE entidad = 'proyecto_entregable' AND entidad_id = $1 AND accion = 'revision.preaprobar' ORDER BY id DESC LIMIT 1`, [String(dentro)]);
  assert.equal(aud?.detalle?.semestre, SA);
  // Consulta histórica del administrador: no habilita la cola del flujo para otro semestre a perfiles limitados.
  assert.equal((await on(`/admin/reportes-revision?estado=pendiente_preliminar&semestre=${SP}`, tok.pas)).status, 403);
});

test("30 · lo que alimenta reportes y consultas del perfil limitado se limita a su alcance y al semestre activo", { skip }, async () => {
  const seg = await off(`/admin/seguimiento?periodo=semestre`, tok.gestor);
  assert.equal(seg.status, 200);
  assert.equal(seg.data.calendario.codigo, SA);
  const asignados = new Set([ctx.u.d6.id, ctx.dH.id]);
  assert.ok(seg.data.docentes.every((d) => asignados.has(Number(d.id))));
  const filaH = seg.data.docentes.find((d) => Number(d.id) === ctx.dH.id);
  assert.equal(filaH?.semestre?.total, ctx.tpl.g1.length, "solo entregables del semestre activo");
  assert.equal((await off(`/admin/metricas`, tok.gestor)).status, 403, "los reportes globales no son de su perfil");
});
