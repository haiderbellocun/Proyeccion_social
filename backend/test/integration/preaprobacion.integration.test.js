// Fase 4B · Flujo de preaprobación (revisión preliminar → aprobación definitiva) contra PostgreSQL REAL. Dos modos, según el esquema:
//
//   · COMPLETO (fase31 aplicada): SOLO en una base desechable proysocial_itest_* (scripts/test-aislado.js la crea con fase31 y la elimina).
//     Levanta dos servidores sobre la misma base: flujo ACTIVO (PROYSOCIAL_FLUJO_PREAPROBACION=true) y APAGADO. Casos de docs/FLUJO_PREAPROBACION.md.
//   · COMPATIBILIDAD (sin fase31): proysocial_test (no tiene fase31) o una base desechable creada con --sin-fase31. Con el flujo apagado
//     todo funciona como antes y no se consulta ninguna columna nueva; con el flujo SOLICITADO, la activación se rechaza (503 explícito).
//
// Datos sintéticos (prefijo TST_SG, helpers/fixture-seguimiento.js) que se montan y se retiran aquí. Sin correos (EMAIL_ENABLED=false).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { entornoPruebasOk } from "./helpers/base-pruebas.js";

process.env.JWT_SECRET ||= "pruebas-preaprobacion-secreto-largo-0123456789abcdef";
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION; // el proceso de pruebas no hereda el flujo; cada servidor recibe el suyo

const DB_OK = entornoPruebasOk();
const AISLADA = DB_OK && /^proysocial_itest_[0-9]{14}_[0-9]{1,7}$/.test(String(process.env.PGDATABASE || ""));

const { pool } = await import("../../src/db.js");
const { createSessionToken } = await import("../../src/middleware/auth.js");
const { SA, SP, M, montar, desmontar } = await import("./helpers/fixture-seguimiento.js");
const { asignarResponsable } = await import("../../src/services/responsablesService.js");
const { registrarDesdeMatriz } = await import("../../src/services/entregableWorkflowService.js");
const { contratoPublicoMetricas } = await import("../../src/integraciones/recursos/seguimiento.js");

const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const FASE31 = DB_OK
  ? (await q(`SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_name = 'proyecto_entregables' AND column_name IN ('preaprobado_por','preaprobado_en','preaprobado_envio')`))[0].n === 3
  : false;
// El modo completo exige una base DESECHABLE: proysocial_test (persistente) nunca recibe fase31 ni los disparadores de prueba.
const skipCompleto = !DB_OK ? "Solo en una base de pruebas local" : !FASE31 ? "Requiere fase31 (base desechable: scripts/test-aislado.js)" : !AISLADA ? "El modo completo solo corre en una base desechable" : false;
const skipCompat = !DB_OK ? "Solo en una base de pruebas local" : FASE31 ? "La base tiene fase31 (modo completo)" : false;

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUERTO = { on: 4361, off: 4362 };
const servidores = [];
let ctx = {};
const tok = {};

const api = async (modo, ruta, t, { method = "GET", body, headers = {} } = {}) => {
  const r = await fetch(`http://127.0.0.1:${PUERTO[modo]}${ruta}`, {
    method,
    headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const on = (...a) => api("on", ...a);
const off = (...a) => api("off", ...a);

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
  throw new Error(`El servidor ${modo} no arrancó`);
}

const mkUser = async (n, rol) => (await q(
  `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Preaprobacion', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
  [`${M}_${n}`, `${M}.pa${n}@test.local`.toLowerCase(), rol]
))[0];
const token = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
const asignar = (docenteId, tipo, responsableId) =>
  asignarResponsable(pool, { docenteId, tipo, responsableId, semestre: SA, motivo: "Asignación de la prueba de preaprobación", actorId: ctx.admin.id });
let urlSeq = 0;
const enviar = async (d, plantillaId, proyectoId, urls = null) => registrarDesdeMatriz(pool, {
  docenteId: d.id, actorId: d.id, plantillaId, completado: true, proyectoId,
  datos: { url_evidencia: urls ?? [`https://drive.google.com/file/d/TSTPA-${plantillaId}-${d.id}-${(urlSeq += 1)}/view`] },
});
const fila = async (id) => (await q(`SELECT estado_revision, num_envios, preaprobado_por, preaprobado_en, preaprobado_envio, aprobado_en FROM proyecto_entregables WHERE id = $1`, [id]))[0];
const estadoDe = async (id) => (await q(`SELECT estado_revision FROM proyecto_entregables WHERE id = $1`, [id]))[0].estado_revision; // sin columnas de fase31
const evidencias = async (id) => (await q(`SELECT id FROM entregable_evidencias WHERE entregable_id = $1 AND estado = 'vigente' ORDER BY id`, [id])).map((r) => Number(r.id));
const eventos = async (id, tipo = null) => q(`SELECT tipo, actor_id, estado_anterior, estado_nuevo, detalle FROM entregable_eventos WHERE entregable_id = $1 AND ($2::text IS NULL OR tipo = $2) ORDER BY id`, [id, tipo]);
const auditorias = async (id, accion = null) => q(`SELECT actor_id, accion, detalle FROM auditoria_eventos WHERE entidad = 'proyecto_entregable' AND entidad_id = $1 AND ($2::text IS NULL OR accion = $2) ORDER BY id`, [String(id), accion]);
const entregableDe = async (docenteId, plantillaId) => (await q(`SELECT id FROM proyecto_entregables WHERE docente_id = $1 AND plantilla_id = $2 ORDER BY id LIMIT 1`, [docenteId, plantillaId]))[0]?.id;
const preaprobar = (t, id, envio, extra = {}) => on(`/admin/reportes-revision/${id}/preaprobar`, t, { method: "POST", body: { envio_numero: envio, ...extra } });
const decidir = (modo, t, id, estado, extra = {}) => api(modo, `/admin/reportes-revision/${id}`, t, { method: "PUT", body: { estado_revision: estado, ...extra } });
const bandeja = (modo, t, estado, extra = "") => api(modo, `/admin/reportes-revision?estado=${estado}&page=1&limit=100${extra}`, t);
const idsBandeja = (r) => r.data.data.map((x) => Number(x.id));
const indicadoresDocente = async (modo, docenteId) => {
  const seg = await api(modo, `/admin/seguimiento`, tok.admin);
  assert.equal(seg.status, 200);
  const d = seg.data.docentes.find((x) => Number(x.id) === Number(docenteId));
  assert.ok(d?.semestre?.indicadores, "indicadores canónicos del docente");
  return d.semestre.indicadores;
};

before(async () => {
  if (!DB_OK) return;
  ctx = await montar(pool);
  ctx.r = {
    pas: await mkUser("Pasante", "pasante"), pasOtro: await mkUser("PasanteOtro", "pasante"),
    ana: await mkUser("Analista", "analista"), anaOtro: await mkUser("AnalistaOtro", "analista"),
    gestor: await mkUser("Gestor", "gestor"), coord: await mkUser("Coord", "coordinacion"),
  };
  // Alcance del semestre activo: pasante y analista → d1 y d2; pasanteOtro → d3; analistaOtro sin docentes; gestor → d1.
  for (const d of [ctx.u.d1, ctx.u.d2]) { await asignar(d.id, "pasante", ctx.r.pas.id); await asignar(d.id, "analista", ctx.r.ana.id); }
  await asignar(ctx.u.d3.id, "pasante", ctx.r.pasOtro.id);
  await asignar(ctx.u.d1.id, "gestor", ctx.r.gestor.id);
  tok.admin = token(ctx.admin);
  for (const [k, u] of Object.entries(ctx.r)) tok[k] = token(u);
  for (const k of ["d1", "d2"]) tok[k] = token(ctx.u[k]);
  const t1 = ctx.tpl.g1;
  // Estado ANTES de activar el flujo (fixture): d1 S1 aprobado (histórico), S2 enviado, S3 observado; d2 S1 enviado, S2 borrador.
  ctx.e = {
    historico: await entregableDe(ctx.u.d1.id, t1[0]), pendiente: await entregableDe(ctx.u.d1.id, t1[1]), observado: await entregableDe(ctx.u.d1.id, t1[2]),
    d2Enviado: await entregableDe(ctx.u.d2.id, t1[0]), d2Borrador: await entregableDe(ctx.u.d2.id, t1[1]), d3: await entregableDe(ctx.u.d3.id, ctx.tpl.g2[0]),
    anterior: await entregableDe(ctx.u.d6.id, ctx.tpl.gp[0]),
  };
  if (FASE31 && AISLADA) {
    // Envíos adicionales (sintéticos) para casos independientes entre sí.
    for (const [k, d, tpl, p] of [["b", "d1", t1[3], "p1"], ["c", "d1", t1[4], "p1"], ["d", "d1", t1[5], "p1"],
      ["e", "d2", t1[2], "p2"], ["f", "d2", t1[3], "p2"], ["g", "d2", t1[4], "p2"], ["h", "d2", t1[5], "p2"]]) {
      ctx.e[k] = (await enviar(ctx.u[d], tpl, ctx.p[p])).entregable_id;
    }
  }
  ctx.on = await levantar("on", true);
  ctx.off = await levantar("off", false);
});

after(async () => {
  for (const s of servidores) s.kill();
  if (DB_OK) {
    await q(`DROP TRIGGER IF EXISTS trg_prueba_falla_auditoria ON auditoria_eventos`).catch(() => {});
    await q(`DROP FUNCTION IF EXISTS fn_prueba_falla_auditoria()`).catch(() => {});
    // La auditoría es inmutable para la aplicación; aquí se retiran SOLO las filas sintéticas de esta prueba (actor o entidad del fixture).
    await q(
      `DELETE FROM auditoria_eventos WHERE actor_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)
          OR (entidad = 'proyecto_entregable' AND entidad_id IN (SELECT id::text FROM proyecto_entregables WHERE docente_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)))`,
      [`${M}.%`]
    ).catch(() => {});
    if (FASE31) await q(`UPDATE proyecto_entregables SET preaprobado_por = NULL, preaprobado_en = NULL, preaprobado_envio = NULL WHERE preaprobado_por IN (SELECT id FROM usuarios WHERE correo ILIKE $1)`, [`${M}.%`]);
    await desmontar(pool, ctx);
    const r = (await q(
      `SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u, (SELECT COUNT(*) FROM docente_responsables WHERE semestre = ANY($2::text[]))::int dr`,
      [`${M}.%`, [SA, SP]]
    ))[0];
    assert.deepEqual(r, { u: 0, dr: 0 }, "no deben quedar fixtures");
  }
  await pool.end();
});

// ═══════════════════════════ COMPATIBILIDAD: esquema SIN fase31 ═══════════════════════════

test("3/5/30 · sin fase31: flujo apagado = comportamiento anterior; flujo solicitado = activación rechazada (503), nunca otro flujo", { skip: skipCompat }, async () => {
  // Flujo APAGADO: /auth/me sin capacidades nuevas; bandeja y matriz sin campos nuevos; decisión clásica del administrador.
  const meOff = await off("/auth/me", tok.pas);
  assert.equal(meOff.status, 200);
  assert.deepEqual(meOff.data.flujos, { preaprobacion: false, preaprobacion_incompatible: false });
  for (const p of ["revision.preliminar", "revision.aprobar"]) assert.ok(!meOff.data.permisos.includes(p), p);
  const b = await bandeja("off", tok.admin, "enviado");
  assert.equal(b.status, 200);
  assert.ok(b.data.data.length > 0 && b.data.data.every((x) => !("estado_operativo" in x) && !("preaprobacion" in x)) && !("flujo" in b.data));
  assert.equal((await bandeja("off", tok.admin, "preaprobado")).status, 400, "estados nuevos no existen con el flujo apagado");
  const m = await off(`/admin/docentes/${ctx.u.d1.id}/matriz`, tok.admin);
  assert.equal(m.status, 200);
  assert.ok(m.data.items.every((i) => !("preaprobado" in i) && !("preaprobado_en" in i)));
  // Con el flujo apagado nadie tiene revision.preliminar (ni el administrador): la guardia responde 403 antes de tocar nada.
  assert.equal((await off(`/admin/reportes-revision/${ctx.e.pendiente}/preaprobar`, tok.admin, { method: "POST", body: { envio_numero: 1 } })).status, 403);
  assert.equal((await decidir("off", tok.pas, ctx.e.pendiente, "aprobado")).status, 403, "el pasante no decide con el flujo apagado");

  // Flujo SOLICITADO sobre un esquema sin fase31: se informa y se rechaza (503), en vez de seguir con otro flujo.
  const meOn = await on("/auth/me", tok.pas);
  assert.deepEqual(meOn.data.flujos, { preaprobacion: false, preaprobacion_incompatible: true });
  assert.ok(!meOn.data.permisos.includes("revision.preliminar"), "sin capacidades nuevas");
  assert.match(ctx.on.salida, /ACTIVACI[ÓO]N RECHAZADA/);
  const r = await decidir("on", tok.admin, ctx.e.pendiente, "aprobado");
  assert.equal(r.status, 503);
  assert.equal(r.data.codigo, "FLUJO_ESQUEMA_INCOMPATIBLE");
  for (const k of ["admin", "pas"]) {
    const p = await on(`/admin/reportes-revision/${ctx.e.pendiente}/preaprobar`, tok[k], { method: "POST", body: { envio_numero: 1 } });
    assert.deepEqual([p.status, p.data.codigo], [503, "FLUJO_ESQUEMA_INCOMPATIBLE"], k);
  }
  assert.equal((await on(`/admin/reportes-revision/${ctx.e.pendiente}/preaprobar`, tok.gestor, { method: "POST", body: { envio_numero: 1 } })).status, 403, "sin la capacidad en ningún caso: 403");
  assert.equal((await on(`/admin/reportes-revision/${ctx.e.historico}/reabrir`, tok.admin, { method: "POST", body: { motivo: "Prueba de compatibilidad" } })).status, 503);
  assert.equal((await estadoDe(ctx.e.pendiente)), "enviado", "nada cambió");
  // Lecturas: comportamiento anterior (sin consultar columnas inexistentes).
  const bOn = await bandeja("on", tok.admin, "enviado");
  assert.equal(bOn.status, 200);
  assert.ok(bOn.data.data.every((x) => !("estado_operativo" in x)));
  assert.equal((await on(`/admin/docentes/${ctx.u.d1.id}/matriz`, tok.admin)).status, 200);
  assert.equal((await on(`/docente/${ctx.u.d1.id}/notificaciones`, tok.d1)).status, 200);

  // Decisión clásica con el flujo apagado (aprobar + reabrir) sobre el esquema antiguo.
  const ap = await decidir("off", tok.admin, ctx.e.pendiente, "aprobado");
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  const re = await off(`/admin/reportes-revision/${ctx.e.pendiente}/reabrir`, tok.admin, { method: "POST", body: { motivo: "Reapertura de la prueba de compatibilidad" } });
  assert.equal(re.status, 200, JSON.stringify(re.data));
  assert.equal((await estadoDe(ctx.e.pendiente)), "enviado");
});

// ═══════════════════════════ COMPLETO: base desechable CON fase31 ═══════════════════════════

test("1 · fase31 en la base desechable: columnas, restricciones de coherencia, índice; reaplicar no duplica; --verificar es de solo lectura", { skip: skipCompleto }, async () => {
  const cols = await q(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'proyecto_entregables' AND column_name LIKE 'preaprobado%' ORDER BY column_name`);
  assert.deepEqual(cols.map((c) => [c.column_name, c.is_nullable]), [["preaprobado_en", "YES"], ["preaprobado_envio", "YES"], ["preaprobado_por", "YES"]]);
  const chk = (await q(`SELECT conname FROM pg_constraint WHERE conrelid = 'proyecto_entregables'::regclass AND conname LIKE 'chk_pe_preaprobacion%' ORDER BY 1`)).map((r) => r.conname);
  assert.deepEqual(chk, ["chk_pe_preaprobacion_completa", "chk_pe_preaprobacion_envio"]);
  assert.ok((await q(`SELECT to_regclass('idx_pe_revision_en_curso') AS i`))[0].i);
  assert.equal((await q(`SELECT COUNT(*)::int n FROM schema_migrations WHERE nombre = 'fase31_revision_preliminar.sql'`))[0].n, 1);
  // Filas existentes intactas: ninguna preaprobación ficticia.
  assert.equal((await fila(ctx.e.historico)).preaprobado_envio, null);
  // Metadatos parciales o de un envío inexistente: rechazados por la base (23514), dentro de una transacción que se revierte.
  const c = await pool.connect();
  try {
    for (const [sql, params] of [
      [`UPDATE proyecto_entregables SET preaprobado_envio = 1 WHERE id = $1`, [ctx.e.pendiente]],
      [`UPDATE proyecto_entregables SET preaprobado_por = $2, preaprobado_en = NOW(), preaprobado_envio = 99 WHERE id = $1`, [ctx.e.pendiente, ctx.admin.id]],
      [`UPDATE proyecto_entregables SET preaprobado_por = $2, preaprobado_en = NOW(), preaprobado_envio = 0 WHERE id = $1`, [ctx.e.pendiente, ctx.admin.id]],
    ]) {
      await c.query("BEGIN");
      await assert.rejects(c.query(sql, params), (e) => e.code === "23514", sql);
      await c.query("ROLLBACK");
    }
  } finally { c.release(); }
  // Reaplicar las migraciones (mismas compuertas que la base desechable) no duplica nada y --verificar no escribe.
  const env = { ...process.env, PROYSOCIAL_APLICAR_FASE29: "1", PROYSOCIAL_APLICAR_FASE30: "1", PROYSOCIAL_APLICAR_FASE31: "1" };
  const antes = (await q(`SELECT COUNT(*)::int n FROM schema_migrations`))[0].n;
  const r1 = spawnSync(process.execPath, ["scripts/migrate.js"], { cwd: backendDir, env, encoding: "utf8" });
  assert.equal(r1.status, 0, r1.stderr);
  const r2 = spawnSync(process.execPath, ["scripts/migrate.js", "--verificar"], { cwd: backendDir, env, encoding: "utf8" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal((await q(`SELECT COUNT(*)::int n FROM schema_migrations`))[0].n, antes);
  assert.equal((await q(`SELECT COUNT(*)::int n FROM pg_constraint WHERE conname LIKE 'chk_pe_preaprobacion%'`))[0].n, 2);
});

test("4/26 · activación controlada: capacidades efectivas por perfil con el flujo ACTIVO y ninguna con el flujo APAGADO", { skip: skipCompleto }, async () => {
  const esperado = {
    admin: ["revision.preliminar", "revision.aprobar", "revision.observar"], pas: ["revision.preliminar"], ana: ["revision.aprobar", "revision.observar"],
    gestor: [], coord: [],
  };
  for (const [k, permisos] of Object.entries(esperado)) {
    const me = await on("/auth/me", tok[k]);
    assert.equal(me.status, 200, k);
    assert.deepEqual(me.data.flujos, { preaprobacion: true, preaprobacion_incompatible: false }, k);
    for (const p of ["revision.preliminar", "revision.aprobar", "revision.observar"]) {
      assert.equal(me.data.permisos.includes(p), permisos.includes(p), `${k} · ${p} (activo)`);
    }
    const meOff = await off("/auth/me", tok[k]);
    assert.equal(meOff.data.flujos.preaprobacion, false);
    for (const p of ["revision.preliminar", "revision.aprobar"]) assert.ok(!meOff.data.permisos.includes(p), `${k} · ${p} (apagado)`);
  }
  assert.match(ctx.on.salida, /preaprobaci[óo]n/i);
});

test("20/21 · datos existentes al activar: aprobados siguen aprobados, enviados pasan a la cola preliminar, observados y borradores intactos", { skip: skipCompleto }, async () => {
  const pre = await bandeja("on", tok.admin, "pendiente_preliminar");
  assert.equal(pre.status, 200);
  assert.equal(pre.data.flujo?.preaprobacion, true);
  const ids = idsBandeja(pre);
  for (const id of [ctx.e.pendiente, ctx.e.d2Enviado]) assert.ok(ids.includes(id), `enviado previo ${id} en la cola preliminar`);
  assert.ok(!idsBandeja(await bandeja("on", tok.admin, "preaprobado")).includes(ctx.e.pendiente), "ninguna preaprobación ficticia");
  const item = pre.data.data.find((x) => Number(x.id) === ctx.e.pendiente);
  assert.equal(item.estado_operativo, "pendiente_preliminar");
  assert.equal(item.preaprobacion, null);
  assert.equal(item.estado_revision, "enviado", "el estado persistido no cambia");
  assert.ok(idsBandeja(await bandeja("on", tok.admin, "aprobado")).includes(ctx.e.historico));
  assert.ok(idsBandeja(await bandeja("on", tok.admin, "observado")).includes(ctx.e.observado));
  const h = await fila(ctx.e.historico);
  assert.equal(h.estado_revision, "aprobado");
  assert.ok(h.aprobado_en, "fecha histórica conservada");
  // Una aprobación histórica no exige preaprobación: aprobarla de nuevo no cambia nada (idempotente, sin eventos).
  const n0 = (await eventos(ctx.e.historico)).length;
  const r = await decidir("on", tok.admin, ctx.e.historico, "aprobado", { envio_numero: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.sin_cambios, true);
  assert.equal((await eventos(ctx.e.historico)).length, n0);
  assert.equal((await fila(ctx.e.historico)).aprobado_en.getTime(), h.aprobado_en.getTime());
});

test("6/7/19/24/28 · E2E de API: envío → preaprobación del pasante → aprobación definitiva del analista (historial e indicadores)", { skip: skipCompleto }, async () => {
  const id = ctx.e.pendiente;
  const indAntes = await indicadoresDocente("on", ctx.u.d1.id);
  const ev = await evidencias(id);
  // El pasante no ve botones de aprobación: el servidor le niega aprobar y observar (403) aun conociendo el id.
  assert.equal((await decidir("on", tok.pas, id, "aprobado", { envio_numero: 1 })).status, 403);
  assert.equal((await decidir("on", tok.pas, id, "observado", { envio_numero: 1, comentario_revision: "x" })).status, 403);
  // El analista no preaprueba ni aprueba sin preaprobación (ni el administrador: sin atajos).
  assert.equal((await preaprobar(tok.ana, id, 1)).status, 403);
  const sinPre = await decidir("on", tok.ana, id, "aprobado", { envio_numero: 1 });
  assert.equal(sinPre.status, 409);
  assert.equal(sinPre.data.codigo, "PREAPROBACION_REQUERIDA");
  assert.equal((await decidir("on", tok.admin, id, "aprobado", { envio_numero: 1 })).status, 409, "13 · el administrador tampoco aprueba sin preaprobación");
  assert.equal((await decidir("on", tok.ana, id, "observado", { envio_numero: 1, comentario_revision: "x" })).status, 409, "observar exige preaprobación");

  const p = await preaprobar(tok.pas, id, 1, { evidencias_ids: ev, comentario: "Soporte completo" });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.deepEqual([p.data.estado, p.data.estado_anterior], ["preaprobado", "enviado"]);
  const f = await fila(id);
  assert.deepEqual([f.estado_revision, Number(f.preaprobado_por), f.preaprobado_envio], ["enviado", ctx.r.pas.id, 1]);
  // Indicadores: la preaprobación cuenta como reportada, NO suma avance ni cumplimiento y no se cuenta dos veces.
  const indPre = await indicadoresDocente("on", ctx.u.d1.id);
  for (const k of ["aprobados", "exigibles_aprobados", "avance_real_pct", "cumplimiento_pct", "reportados", "en_revision", "semaforo"]) {
    assert.deepEqual(indPre[k], indAntes[k], `24 · ${k} no cambia con la preaprobación`);
  }
  assert.equal(indPre.preaprobados, (indAntes.preaprobados ?? 0) + 1);
  assert.equal(indPre.pendientes_revision_preliminar + indPre.pendientes_revision_definitiva, indPre.en_revision, "partición sin duplicados");
  const indOff = await indicadoresDocente("off", ctx.u.d1.id);
  for (const k of ["aprobados", "avance_real_pct", "cumplimiento_pct", "reportados", "en_revision"]) assert.deepEqual(indOff[k], indPre[k], `${k} igual con el flujo apagado`);
  assert.equal(indOff.preaprobados ?? null, null, "con el flujo apagado no se publica el conteo nuevo");

  // Cola definitiva del analista: datos de la revisión preliminar (con revisor: perfil autorizado), días pendientes.
  const cola = await bandeja("on", tok.ana, "preaprobado");
  const it = cola.data.data.find((x) => Number(x.id) === id);
  assert.ok(it, "en la cola del analista");
  assert.equal(it.estado_operativo, "preaprobado");
  assert.equal(it.preaprobacion.envio_numero, 1);
  assert.ok(it.preaprobacion.fecha);
  assert.match(String(it.preaprobacion.revisor), /Pasante/);
  assert.equal(it.preaprobacion.dias_pendiente_definitiva, 0);
  assert.ok(!idsBandeja(await bandeja("on", tok.pas, "pendiente_preliminar")).includes(id), "sale de la cola preliminar");
  // Gestor (asignado a d1): consulta sin revisor preliminar ni decisiones.
  const g = (await bandeja("on", tok.gestor, "preaprobado")).data.data.find((x) => Number(x.id) === id);
  assert.ok(g && g.preaprobacion.revisor === null);
  assert.equal((await decidir("on", tok.gestor, id, "aprobado", { envio_numero: 1 })).status, 403);
  assert.equal((await preaprobar(tok.gestor, id, 1)).status, 403);
  assert.equal((await decidir("on", tok.coord, id, "aprobado", { envio_numero: 1 })).status, 403);

  const a = await decidir("on", tok.ana, id, "aprobado", { envio_numero: 1, evidencias_ids: ev, comentario_revision: "Aprobado" });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.deepEqual([a.data.estado, a.data.estado_anterior], ["aprobado", "preaprobado"]);
  const fa = await fila(id);
  assert.equal(fa.estado_revision, "aprobado");
  assert.equal(fa.preaprobado_envio, 1, "la marca documenta la revisión preliminar que precedió");
  const indFin = await indicadoresDocente("on", ctx.u.d1.id);
  assert.equal(indFin.aprobados, indAntes.aprobados + 1, "la aprobación definitiva sí suma");
  assert.equal(indFin.preaprobados, indAntes.preaprobados ?? 0);

  // 19 · Historial: distingue enviado / preaprobado / aprobado; tipo de revisión; el docente no ve quién preaprobó.
  const evs = await eventos(id);
  const tipos = evs.map((e) => e.tipo);
  assert.deepEqual(tipos.slice(-2), ["preaprobacion", "aprobacion"]);
  assert.equal(evs.at(-2).detalle.tipo_revision, "preliminar");
  assert.equal(evs.at(-1).detalle.tipo_revision, "definitiva");
  assert.equal(evs.at(-1).detalle.preaprobacion.por, ctx.r.pas.id);
  const hAdmin = await on(`/admin/reportes-revision/${id}/historial`, tok.ana);
  assert.equal(hAdmin.data.eventos.find((e) => e.tipo === "preaprobacion").actor_id, ctx.r.pas.id);
  const hDoc = await on(`/docente/entregables/${id}/historial`, tok.d1);
  assert.equal(hDoc.status, 200);
  const preDoc = hDoc.data.eventos.find((e) => e.tipo === "preaprobacion");
  assert.ok(preDoc && preDoc.actor_id === null && preDoc.actor_nombre === null, "identidad del pasante oculta al docente");
  const aprDoc = hDoc.data.eventos.find((e) => e.tipo === "aprobacion");
  assert.equal(aprDoc.detalle.preaprobacion.por, undefined);

  // 10 (§8) · Auditoría transaccional con los campos acordados.
  const [aud] = await auditorias(id, "revision.preaprobar");
  assert.equal(aud.actor_id, ctx.r.pas.id);
  for (const k of ["rol", "docente_id", "semestre", "plantilla_id", "entregable_id", "envio_numero", "evidencias_ids", "estado_anterior", "estado_nuevo", "tipo_revision", "comentario", "correlacion"]) {
    assert.ok(k in aud.detalle, `auditoría · ${k}`);
  }
  assert.deepEqual([aud.detalle.rol, aud.detalle.semestre, aud.detalle.estado_anterior, aud.detalle.estado_nuevo, aud.detalle.tipo_revision], ["pasante", SA, "enviado", "preaprobado", "preliminar"]);
  assert.deepEqual(aud.detalle.evidencias_ids, ev);
  const [audA] = await auditorias(id, "revision.aprobar");
  assert.deepEqual([audA.actor_id, audA.detalle.tipo_revision, audA.detalle.preaprobacion_previa.por], [ctx.r.ana.id, "definitiva", ctx.r.pas.id]);

  // Matriz del docente: estado derivado (sin exponer al pasante).
  const mat = await on(`/admin/docentes/${ctx.u.d1.id}/matriz`, tok.admin);
  const itm = mat.data.items.find((x) => Number(x.entregable_id) === id);
  assert.equal(itm.preaprobado, false, "aprobado: ya no es «preaprobado»");
});

test("8/11/29 · observación del analista → reenvío del docente → la preaprobación anterior no sirve → nueva revisión completa", { skip: skipCompleto }, async () => {
  const id = ctx.e.b;
  assert.equal((await preaprobar(tok.pas, id, 1)).status, 200);
  assert.equal((await decidir("on", tok.ana, id, "observado", { envio_numero: 1 })).status, 400, "observar exige comentario");
  const o = await decidir("on", tok.ana, id, "observado", { envio_numero: 1, comentario_revision: "Falta la firma del acta" });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.equal((await fila(id)).estado_revision, "observado");
  // El pasante no devuelve ni reabre; el analista no modifica fechas ni entregables (fase 3).
  assert.equal((await on(`/admin/reportes-revision/${id}/reabrir`, tok.pas, { method: "POST", body: { motivo: "x" } })).status, 403);
  assert.equal((await on(`/admin/docentes/${ctx.u.d1.id}/plantillas/${ctx.tpl.g1[3]}/excepcion`, tok.ana, { method: "PUT", body: {} })).status, 403);
  assert.equal((await on(`/admin/docentes/${ctx.u.d1.id}/plantillas/${ctx.tpl.g1[3]}/excepcion`, tok.pas, { method: "PUT", body: {} })).status, 403);

  // Reenvío del docente (envío 2): la preaprobación del envío 1 queda en el historial pero no vale.
  await enviar(ctx.u.d1, ctx.tpl.g1[3], ctx.p.p1);
  const f = await fila(id);
  assert.deepEqual([f.estado_revision, f.num_envios, f.preaprobado_envio], ["enviado", 2, 1]);
  assert.ok(idsBandeja(await bandeja("on", tok.pas, "pendiente_preliminar")).includes(id), "vuelve a la cola preliminar");
  assert.ok(!idsBandeja(await bandeja("on", tok.ana, "preaprobado")).includes(id));
  // Aprobar con la revisión anterior: bloqueado (envío viejo → 409; envío nuevo sin preaprobación → 409).
  assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 1 })).data.codigo, "VERSION_DESACTUALIZADA");
  assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 2 })).data.codigo, "PREAPROBACION_REQUERIDA");
  assert.equal((await preaprobar(tok.pas, id, 1)).status, 409, "12 · preaprobar un envío viejo");
  assert.equal((await preaprobar(tok.pas, id, 3)).status, 409, "envío inexistente (manipulado)");
  assert.equal((await preaprobar(tok.pas, id, 2)).status, 200);
  assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 2 })).status, 200);
  const tipos = (await eventos(id)).map((e) => e.tipo);
  assert.deepEqual(tipos.slice(-5), ["preaprobacion", "observacion", "reenvio", "preaprobacion", "aprobacion"]);
  assert.deepEqual((await eventos(id, "reenvio"))[0].detalle.preaprobacion_invalidada ?? null, null, "el envío observado ya no estaba preaprobado");
});

test("11/12 · editar la evidencia de un envío preaprobado (sin reenviar) invalida la preaprobación; decisiones con evidencia vieja → 409", { skip: skipCompleto }, async () => {
  const id = ctx.e.e;
  const ev1 = await evidencias(id);
  assert.equal((await preaprobar(tok.pas, id, 1, { evidencias_ids: ev1 })).status, 200);
  // El docente cambia el enlace con el entregable aún «enviado» (no incrementa el envío).
  await enviar(ctx.u.d2, ctx.tpl.g1[2], ctx.p.p2, ["https://drive.google.com/file/d/TSTPA-EDITADO/view"]);
  const f = await fila(id);
  assert.deepEqual([f.estado_revision, f.num_envios, f.preaprobado_envio, f.preaprobado_por], ["enviado", 1, null, null]);
  const ed = await eventos(id, "edicion_evidencia");
  assert.equal(ed.length, 1);
  assert.deepEqual(ed[0].detalle.preaprobacion_invalidada, { envio: 1 });
  assert.equal((await eventos(id, "preaprobacion")).length, 1, "la revisión preliminar original se conserva en el historial");
  const r = await decidir("on", tok.ana, id, "aprobado", { envio_numero: 1, evidencias_ids: ev1 });
  assert.equal(r.status, 409);
  assert.equal(r.data.codigo, "PREAPROBACION_REQUERIDA");
  // Nueva preaprobación con la lista de evidencias VIEJA → 409 VERSION_DESACTUALIZADA; con la vigente → 200.
  const vieja = await preaprobar(tok.pas, id, 1, { evidencias_ids: ev1 });
  assert.equal(vieja.status, 409);
  assert.equal(vieja.data.codigo, "VERSION_DESACTUALIZADA");
  assert.equal((await preaprobar(tok.pas, id, 1, { evidencias_ids: await evidencias(id) })).status, 200);
  // Volver a «enviar» SIN cambiar la evidencia no invalida nada (doble clic).
  const urls = (await q(`SELECT url FROM entregable_evidencias WHERE entregable_id = $1 AND estado = 'vigente' ORDER BY id`, [id])).map((r) => r.url);
  await enviar(ctx.u.d2, ctx.tpl.g1[2], ctx.p.p2, urls);
  assert.equal((await fila(id)).preaprobado_envio, 1);
});

test("9/10 · separación de funciones: quien preaprobó no aprueba el mismo envío, tampoco el administrador ni tras un cambio de rol", { skip: skipCompleto }, async () => {
  const id = ctx.e.c;
  // Administrador preaprueba y luego intenta aprobar: 409 MISMO_REVISOR (sin excepción para el administrador).
  assert.equal((await preaprobar(tok.admin, id, 1)).status, 200);
  const r = await decidir("on", tok.admin, id, "aprobado", { envio_numero: 1 });
  assert.equal(r.status, 409);
  assert.equal(r.data.codigo, "MISMO_REVISOR");
  assert.equal((await fila(id)).estado_revision, "enviado");
  // Otro usuario (analista) sí puede.
  assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 1 })).status, 200);

  // Cambio de rol entre decisiones: el pasante preaprueba, pasa a analista (asignado a d1) e intenta aprobar.
  const id2 = ctx.e.d;
  assert.equal((await preaprobar(tok.pas, id2, 1)).status, 200);
  await asignar(ctx.u.d1.id, "pasante", null);
  await asignar(ctx.u.d2.id, "pasante", null);
  await q(`UPDATE usuarios SET rol = 'analista' WHERE id = $1`, [ctx.r.pas.id]);
  await asignar(ctx.u.d1.id, "analista", ctx.r.pas.id);
  try {
    const me = await on("/auth/me", tok.pas);
    assert.ok(me.data.permisos.includes("revision.aprobar"), "el rol se relee en cada petición");
    const r2 = await decidir("on", tok.pas, id2, "aprobado", { envio_numero: 1 });
    assert.equal(r2.status, 409);
    assert.equal(r2.data.codigo, "MISMO_REVISOR");
  } finally {
    await asignar(ctx.u.d1.id, "analista", ctx.r.ana.id);
    await q(`UPDATE usuarios SET rol = 'pasante' WHERE id = $1`, [ctx.r.pas.id]);
    await asignar(ctx.u.d1.id, "pasante", ctx.r.pas.id);
    await asignar(ctx.u.d2.id, "pasante", ctx.r.pas.id);
  }
  assert.equal((await decidir("on", tok.ana, id2, "aprobado", { envio_numero: 1 })).status, 200);
});

test("23 · alcance: docente, semestre, IDOR/BOLA y usuario desactivado", { skip: skipCompleto }, async () => {
  // Docente de otro pasante (d3) y de un semestre anterior (d6): 404 sin revelar existencia; nada cambia.
  for (const id of [ctx.e.d3, ctx.e.anterior]) {
    const r = await preaprobar(tok.pas, id, 1);
    assert.equal(r.status, 404, `pasante · ${id}`);
  }
  assert.equal((await decidir("on", tok.anaOtro, ctx.e.f, "aprobado", { envio_numero: 1 })).status, 404, "analista sin ese docente");
  assert.equal((await preaprobar(tok.pasOtro, ctx.e.f, 1)).status, 404, "pasante de otro docente");
  assert.equal((await preaprobar(tok.pas, 999999999, 1)).status, 404);
  assert.equal((await preaprobar(tok.pas, ctx.e.f, null)).status, 400, "envio_numero obligatorio");
  assert.equal((await decidir("on", tok.ana, ctx.e.f, "aprobado", {})).status, 400, "envio_numero obligatorio");
  assert.equal((await fila(ctx.e.f)).preaprobado_envio, null);
  // La cola del pasante solo trae a sus docentes.
  const cola = await bandeja("on", tok.pas, "pendiente_preliminar");
  const docentes = new Set(cola.data.data.map((x) => Number(x.docente_id ?? x.docenteId ?? 0)).filter(Boolean));
  for (const d of docentes) assert.ok([ctx.u.d1.id, ctx.u.d2.id].includes(d), `docente ${d} fuera del alcance`);
  // Usuario desactivado: rechazado (autenticación o transacción), sin cambios.
  await q(`UPDATE usuarios SET estado = 'inactivo' WHERE id = $1`, [ctx.r.pas.id]);
  try {
    assert.ok([401, 403].includes((await preaprobar(tok.pas, ctx.e.f, 1)).status));
  } finally {
    await q(`UPDATE usuarios SET estado = 'activo' WHERE id = $1`, [ctx.r.pas.id]);
  }
  assert.equal((await fila(ctx.e.f)).preaprobado_envio, null);
});

test("14/18/27 · doble decisión concurrente e idempotencia: un solo efecto, sin eventos, auditorías ni avisos duplicados", { skip: skipCompleto }, async () => {
  const id = ctx.e.f;
  // Doble preaprobación simultánea (pasante y administrador, y reintentos): una escribe, las demás son sin_cambios.
  const rs = await Promise.all([preaprobar(tok.pas, id, 1), preaprobar(tok.admin, id, 1), preaprobar(tok.pas, id, 1), preaprobar(tok.pas, id, 1)]);
  assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.data)));
  assert.equal(rs.filter((r) => r.data.sin_cambios === false).length, 1);
  assert.equal((await eventos(id, "preaprobacion")).length, 1);
  assert.equal((await auditorias(id, "revision.preaprobar")).length, 1);
  // Aviso derivado al docente: una sola entrada (clave única), también al repetir.
  const avisos = async () => ((await on(`/docente/${ctx.u.d2.id}/notificaciones`, tok.d2)).data.notificaciones ?? []).filter((n) => n.tipo === "preaprobado" && n.referencia_id === id);
  const a1 = await avisos();
  assert.equal(a1.length, 1, JSON.stringify(a1));
  await preaprobar(tok.pas, id, 1);
  assert.equal((await avisos()).length, 1);
  assert.equal((await off(`/docente/${ctx.u.d2.id}/notificaciones`, tok.d2)).data.notificaciones.filter((n) => n.tipo === "preaprobado").length, 0, "sin avisos nuevos con el flujo apagado");
  const correos = (await q(`SELECT COUNT(*)::int n FROM notificaciones WHERE usuario_id = $1`, [ctx.u.d2.id]).catch(() => [{ n: 0 }]))[0].n;

  // Aprobación y observación simultáneas + aprobación repetida: exactamente una decisión definitiva; la otra 409 o sin_cambios.
  const ds = await Promise.all([
    decidir("on", tok.ana, id, "aprobado", { envio_numero: 1 }),
    decidir("on", tok.ana, id, "observado", { envio_numero: 1, comentario_revision: "Simultánea" }),
    decidir("on", tok.ana, id, "aprobado", { envio_numero: 1 }),
  ]);
  const estados = ds.map((d) => d.status);
  assert.ok(estados.every((s) => [200, 409].includes(s)), JSON.stringify(ds.map((d) => d.data)));
  const definitivas = [...(await eventos(id, "aprobacion")), ...(await eventos(id, "observacion"))];
  assert.equal(definitivas.length, 1, "una sola decisión definitiva");
  const final = (await fila(id)).estado_revision;
  assert.equal(definitivas[0].estado_nuevo, final);
  assert.equal((await auditorias(id)).filter((a) => ["revision.aprobar", "revision.observar"].includes(a.accion)).length, 1);
  // Repetir la decisión ya tomada no escribe.
  if (final === "aprobado") {
    const n = (await eventos(id)).length;
    assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 1 })).data.sin_cambios, true);
    assert.equal((await eventos(id)).length, n);
  }
  assert.equal((await q(`SELECT COUNT(*)::int n FROM notificaciones WHERE usuario_id = $1`, [ctx.u.d2.id]).catch(() => [{ n: 0 }]))[0].n, correos, "sin notificaciones persistidas/correos nuevos");
});

test("15 · reenvío/edición concurrente con la aprobación: nunca queda aprobada una evidencia que nadie revisó; sin interbloqueos", { skip: skipCompleto }, async () => {
  for (let i = 0; i < 4; i += 1) {
    const id = ctx.e.g;
    if (i > 0) {
      // Prepara de nuevo el caso: reabrir (admin, con motivo) → enviado sin preaprobación vigente.
      if ((await fila(id)).estado_revision === "aprobado") {
        assert.equal((await on(`/admin/reportes-revision/${id}/reabrir`, tok.admin, { method: "POST", body: { motivo: "Repetición de la prueba de concurrencia" } })).status, 200);
      }
    }
    const f0 = await fila(id);
    const ev = await evidencias(id);
    assert.equal((await preaprobar(tok.pas, id, f0.num_envios, { evidencias_ids: ev })).status, 200);
    const [doc, ap] = await Promise.allSettled([
      enviar(ctx.u.d2, ctx.tpl.g1[4], ctx.p.p2, [`https://drive.google.com/file/d/TSTPA-CONC-${i}/view`]),
      decidir("on", tok.ana, id, "aprobado", { envio_numero: f0.num_envios, evidencias_ids: ev }),
    ]);
    assert.notEqual(doc.reason?.code, "40P01", "sin interbloqueo");
    assert.ok(ap.status === "fulfilled" && [200, 409].includes(ap.value.status), JSON.stringify(ap.value?.data ?? ap.reason));
    const f = await fila(id);
    if (f.estado_revision === "aprobado") {
      // Ganó la aprobación: la edición posterior fue rechazada y la evidencia vigente es la revisada.
      assert.equal(doc.status, "rejected");
      assert.deepEqual(await evidencias(id), ev);
    } else {
      // Ganó la edición: la preaprobación se anuló y la aprobación respondió 409.
      assert.equal(ap.value.status, 409);
      assert.equal(f.preaprobado_envio, null);
    }
  }
});

test("16 · revocación concurrente: la decisión espera a la revocación (orden usuarios → entregable → asignación) y responde 404", { skip: skipCompleto }, async () => {
  const id = ctx.e.h;
  const c = await pool.connect();
  let pendiente;
  try {
    // Simula la revocación del servicio en curso: fila del docente FOR UPDATE y asignación cerrada, sin confirmar.
    await c.query("BEGIN");
    await c.query(`SELECT id FROM usuarios WHERE id = $1 FOR UPDATE`, [ctx.u.d2.id]);
    await c.query(`UPDATE docente_responsables SET vigente = FALSE, fin = NOW(), cerrado_por = $3, motivo_cierre = 'Revocación concurrente de prueba'
                   WHERE docente_id = $1 AND tipo = 'pasante' AND responsable_id = $2 AND vigente`, [ctx.u.d2.id, ctx.r.pas.id, ctx.admin.id]);
    pendiente = preaprobar(tok.pas, id, 1);
    await new Promise((r) => setTimeout(r, 600));
    const esperando = (await q(`SELECT COUNT(*)::int n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`))[0].n;
    assert.ok(esperando >= 1, "la decisión espera el bloqueo de la revocación");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
  const r = await pendiente;
  assert.equal(r.status, 404, JSON.stringify(r.data));
  assert.equal((await fila(id)).preaprobado_envio, null, "sin preaprobación tras la revocación");
  // Restituye con el servicio (una asignación cerrada es historial inmutable: HISTORICO_PROTEGIDO) y comprueba que una revocación REAL
  // contra una decisión real tampoco deja estados incoherentes.
  await asignar(ctx.u.d2.id, "pasante", ctx.r.pas.id);
  const [dec, rev] = await Promise.allSettled([preaprobar(tok.pas, id, 1), asignar(ctx.u.d2.id, "pasante", null)]);
  assert.equal(rev.status, "fulfilled");
  assert.ok([200, 404].includes(dec.value.status));
  assert.equal((await fila(id)).preaprobado_envio != null, dec.value.status === 200);
  await asignar(ctx.u.d2.id, "pasante", ctx.r.pas.id);
});

test("17 · si la auditoría falla, la decisión se revierte por completo (estado, evento y auditoría)", { skip: skipCompleto }, async () => {
  assert.ok(AISLADA, "el disparador de fallo solo se crea en la base desechable");
  const r0 = await enviar(ctx.u.d2, ctx.tpl.g1[1], ctx.p.p2); // borrador del fixture → enviado
  const id = r0.entregable_id;
  await q(`CREATE OR REPLACE FUNCTION fn_prueba_falla_auditoria() RETURNS TRIGGER AS $$
           BEGIN IF NEW.detalle->>'correlacion' = 'FALLA-AUDITORIA' THEN RAISE EXCEPTION 'fallo simulado de auditoría'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await q(`CREATE TRIGGER trg_prueba_falla_auditoria BEFORE INSERT ON auditoria_eventos FOR EACH ROW EXECUTE FUNCTION fn_prueba_falla_auditoria()`);
  try {
    const n = (await eventos(id)).length;
    const r = await preaprobar(tok.pas, id, 1);
    assert.equal(r.status, 200, "control: sin correlación de fallo funciona");
    // Observación con la correlación que hace fallar la auditoría: 500 y NADA persiste.
    const antes = await fila(id);
    const nEv = (await eventos(id)).length;
    const f = await api("on", `/admin/reportes-revision/${id}`, tok.ana, { method: "PUT", headers: { "x-request-id": "FALLA-AUDITORIA" }, body: { estado_revision: "observado", comentario_revision: "No debe quedar", envio_numero: 1 } });
    assert.equal(f.status, 500);
    assert.deepEqual(await fila(id), antes);
    assert.equal((await eventos(id)).length, nEv);
    assert.equal((await auditorias(id, "revision.observar")).length, 0);
    assert.ok(n < nEv);
  } finally {
    await q(`DROP TRIGGER IF EXISTS trg_prueba_falla_auditoria ON auditoria_eventos`);
    await q(`DROP FUNCTION IF EXISTS fn_prueba_falla_auditoria()`);
  }
  ctx.e.auditoria = id;
});

test("22 · desactivar y reactivar: metadatos conservados, comportamiento anterior, sin reutilizar preaprobaciones obsoletas", { skip: skipCompleto }, async () => {
  const id = ctx.e.auditoria; // preaprobado (envío 1) en el caso 17
  assert.equal((await fila(id)).preaprobado_envio, 1);
  // Flujo APAGADO: la bandeja clásica lo muestra «enviado» sin campos nuevos; el administrador decide como antes.
  const b = await bandeja("off", tok.admin, "enviado");
  const it = b.data.data.find((x) => Number(x.id) === id);
  assert.ok(it && !("estado_operativo" in it) && !("preaprobacion" in it));
  assert.equal((await off(`/admin/reportes-revision/${id}/preaprobar`, tok.pas, { method: "POST", body: { envio_numero: 1 } })).status, 403);
  const o = await decidir("off", tok.admin, id, "observado", { comentario_revision: "Decidido con el flujo apagado" });
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.equal((await fila(id)).preaprobado_envio, 1, "metadatos conservados al decidir con el flujo apagado");
  // El docente reenvía (envío 2). Al reactivar, la preaprobación del envío 1 NO se reutiliza.
  await enviar(ctx.u.d2, ctx.tpl.g1[1], ctx.p.p2);
  const pre = await bandeja("on", tok.admin, "pendiente_preliminar");
  assert.equal(pre.data.data.find((x) => Number(x.id) === id)?.estado_operativo, "pendiente_preliminar");
  assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 2 })).data.codigo, "PREAPROBACION_REQUERIDA");
  // Reapertura (admin, motivo obligatorio) de un aprobado: limpia la preaprobación aun con el flujo apagado.
  assert.equal((await preaprobar(tok.pas, id, 2)).status, 200);
  assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 2 })).status, 200);
  const sinMotivo = await off(`/admin/reportes-revision/${id}/reabrir`, tok.admin, { method: "POST", body: { motivo: "" } });
  assert.equal(sinMotivo.data.codigo, "MOTIVO_REQUERIDO", "motivo obligatorio (comportamiento anterior: 409)");
  assert.equal((await fila(id)).estado_revision, "aprobado");
  assert.equal((await off(`/admin/reportes-revision/${id}/reabrir`, tok.admin, { method: "POST", body: { motivo: "Reapertura con el flujo apagado" } })).status, 200);
  const f = await fila(id);
  assert.deepEqual([f.estado_revision, f.preaprobado_envio], ["enviado", null]);
  assert.equal(pre.status, 200);
  assert.equal((await bandeja("on", tok.admin, "pendiente_preliminar")).data.data.find((x) => Number(x.id) === id)?.estado_operativo, "pendiente_preliminar");
  // Reapertura con el flujo activo: auditada.
  assert.equal((await preaprobar(tok.pas, id, 2)).status, 200);
  assert.equal((await decidir("on", tok.ana, id, "aprobado", { envio_numero: 2 })).status, 200);
  assert.equal((await on(`/admin/reportes-revision/${id}/reabrir`, tok.admin, { method: "POST", body: { motivo: "Reapertura con el flujo activo" } })).status, 200);
  assert.equal((await auditorias(id, "revision.reabrir")).length, 1);
  assert.ok((await eventos(id, "reapertura")).at(-1).detalle.preaprobacion_invalidada);
});

test("25 · API institucional: mismo contrato con el flujo activo y apagado (sin campos nuevos)", { skip: skipCompleto }, async () => {
  const conFlujo = contratoPublicoMetricas({ indicadores: { preaprobados: 3, pendientes_revision_preliminar: 1, pendientes_revision_definitiva: 3, aprobados: 2 }, aprobados: 2 });
  assert.equal(conFlujo.indicadores.preaprobados, null);
  assert.ok(!("pendientes_revision_preliminar" in conFlujo.indicadores) && !("pendientes_revision_definitiva" in conFlujo.indicadores));
  // El recurso institucional fija preaprobacion:false en sus cargas (test/integraciones verifica el contrato público completo).
  const src = (await import("node:fs")).readFileSync(path.join(backendDir, "src/integraciones/recursos/seguimiento.js"), "utf8");
  const llamadas = src.match(/await loadMatrixForDocentes\([^)]*\)/g) ?? [];
  assert.ok(llamadas.length >= 4);
  for (const l of llamadas) assert.match(l, /preaprobacion: false/, l);
});
