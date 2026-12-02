// Observaciones del piloto · Etapa B (sin cambios de esquema): R1 (periodo vigente) y R4 (avance acumulado).
// Contra PostgreSQL REAL, solo en `proysocial_test`, con el fixture sintético TST_SG del seguimiento. Cada cifra acumulada se contrasta con
// consultas SQL INDEPENDIENTES (no reutilizan matrizService) y con las tarjetas oficiales del mismo endpoint.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.JWT_SECRET ||= "pruebas-avance-acumulado-secreto-largo-0123456789abcd";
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
const PORT = 4344;
const API = `http://127.0.0.1:${PORT}`;
let ctx = {};
let server;
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const api = async (ruta, tok = ctx.tok) => {
  const r = await fetch(`${API}${ruta}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const r1 = (v) => Math.round(v * 10) / 10;
const pct = (n, d) => (d > 0 ? r1((100 * n) / d) : null);

before(async () => {
  if (!DB_OK) return;
  assert.equal((await q("SELECT current_database() AS d"))[0].d, "proysocial_test");
  ctx = await montar(pool);
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
  ctx.tok = tk(ctx.admin);
  ctx.tokD1 = tk(ctx.u.d1);
  ctx.tokD6 = tk(ctx.u.d6);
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
    const r = (await q(`SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u`, [`${M}.%`]))[0];
    assert.equal(r.u, 0, "no deben quedar fixtures");
  }
  await pool.end();
});

/**
 * Verdad independiente al corte `corte` (fecha) para los docentes con grupo del semestre SA (opcionalmente filtrados): total de la matriz,
 * aprobados con fecha de aprobación ≤ corte y entregables con fecha límite ≤ corte. Y, de los programados hasta la semana `w`, el estado actual.
 */
async function verdad(corte, w, { docente = null, grupo = null } = {}) {
  return (await q(
    `WITH m AS (
       SELECT u.id AS docente_id, t.id AS tpl, t.semana_numero,
              (s.fecha_inicio + t.dias_fin_desde_feb * INTERVAL '1 day')::date AS fin,
              e.estado_revision, e.completado, e.aprobado_en, e.revisado_en, e.id AS eid
       FROM usuarios u
       JOIN grupos_matriz g ON g.id = u.grupo_matriz_id AND g.semestre = $1
       JOIN semestres s ON s.codigo = g.semestre
       JOIN plantilla_entregables t ON t.grupo_id = g.id
       LEFT JOIN LATERAL (SELECT * FROM proyecto_entregables x WHERE x.plantilla_id = t.id AND x.docente_id = u.id ORDER BY x.id DESC LIMIT 1) e ON TRUE
       WHERE u.rol = 'docente' AND ($4::int IS NULL OR u.id = $4) AND ($5::int IS NULL OR g.id = $5)
     ), hoy AS (SELECT (now() AT TIME ZONE 'America/Bogota')::date AS d)
     SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE estado_revision = 'aprobado' AND (COALESCE(aprobado_en, revisado_en) AT TIME ZONE 'America/Bogota')::date <= $2::date)::int AS aprobados_corte,
            COUNT(*) FILTER (WHERE fin <= $2::date)::int AS esperados_corte,
            COUNT(*) FILTER (WHERE semana_numero BETWEEN 1 AND $3)::int AS programados,
            COUNT(*) FILTER (WHERE semana_numero BETWEEN 1 AND $3 AND estado_revision = 'aprobado')::int AS p_aprobados,
            COUNT(*) FILTER (WHERE semana_numero BETWEEN 1 AND $3 AND estado_revision = 'enviado' AND completado)::int AS p_revision,
            COUNT(*) FILTER (WHERE semana_numero BETWEEN 1 AND $3 AND (eid IS NULL OR estado_revision IN ('borrador','observado')) AND fin < (SELECT d FROM hoy))::int AS p_vencidos,
            COUNT(*) FILTER (WHERE semana_numero BETWEEN 1 AND $3 AND (eid IS NULL OR estado_revision IN ('borrador','observado')) AND fin >= (SELECT d FROM hoy))::int AS p_pendientes
     FROM m`,
    [SA, corte, w, docente, grupo]
  ))[0];
}

test("B1. Avance acumulado a la semana en curso = SQL independiente y = tarjetas oficiales (sin doble conteo)", { skip }, async () => {
  const r = await api(`/admin/seguimiento?semestre=${SA}`);
  assert.equal(r.status, 200);
  const a = r.data.avance_acumulado;
  const hoy = r.data.hoy;
  assert.equal(a.estado_periodo, "en_curso");
  assert.equal(a.semana_actual, 4);
  assert.equal(a.semana_corte, 4);
  assert.equal(a.fecha_corte, hoy, "la semana en curso se corta hoy");
  const v = await verdad(hoy, 4);
  assert.equal(a.total_semestre, v.total);
  assert.equal(a.aprobados_acumulados, v.aprobados_corte);
  assert.equal(a.esperados_acumulados, v.esperados_corte);
  assert.equal(a.real_pct, pct(v.aprobados_corte, v.total));
  assert.equal(a.esperado_pct, pct(v.esperados_corte, v.total));
  assert.equal(a.brecha_pp, r1(a.real_pct - a.esperado_pct));
  assert.equal(a.programados_a_la_fecha, v.programados);
  assert.deepEqual(a.de_programados, { aprobados: v.p_aprobados, en_revision: v.p_revision, pendientes: v.p_pendientes, vencidos: v.p_vencidos });
  const d = a.de_programados;
  assert.equal(d.aprobados + d.en_revision + d.pendientes + d.vencidos, a.programados_a_la_fecha, "partición sin duplicados");
  // Al corte de hoy, real/esperado coinciden con las tarjetas oficiales del semestre (misma fórmula, mismo denominador).
  assert.equal(a.real_pct, r.data.tarjetas.semestre.pct_aprobado);
  assert.equal(a.esperado_pct, r.data.tarjetas.semestre.pct_esperado);
  assert.equal(a.brecha_pp, r.data.tarjetas.semestre.brecha_pct);
  // Enviado no es aprobado: hay enviados en el fixture y no cuentan en el avance real.
  assert.ok(d.en_revision > 0);
});

test("B2. Evolución acumulada: todas las semanas del calendario, futuras sin avance real y punto de corte coherente", { skip }, async () => {
  const r = await api(`/admin/seguimiento?semestre=${SA}`);
  const serie = r.data.graficos.evolucion_acumulada;
  assert.equal(serie.length, 16);
  assert.deepEqual(serie.map((p) => p.semana), Array.from({ length: 16 }, (_, i) => i + 1));
  for (const p of serie.slice(4)) {
    assert.equal(p.futuro, true);
    assert.equal(p.real_pct, null, `semana ${p.semana} futura sin avance real`);
    assert.notEqual(p.esperado_pct, null);
  }
  const s4 = serie[3];
  assert.equal(s4.futuro, false);
  assert.equal(s4.real_pct, r.data.avance_acumulado.real_pct);
  assert.equal(s4.brecha_pp, r.data.avance_acumulado.brecha_pp);
  // El esperado acumulado nunca decrece.
  for (let i = 1; i < serie.length; i += 1) assert.ok(serie[i].esperado_pct >= serie[i - 1].esperado_pct);
  // Semana cerrada: el corte es su último día y se contrasta con SQL.
  const s2 = serie[1];
  const v2 = await verdad(s2.corte, 2);
  assert.equal(s2.esperado_pct, pct(v2.esperados_corte, v2.total));
  assert.equal(s2.real_pct, pct(v2.aprobados_corte, v2.total));
  // Tendencia: compara la brecha con la semana anterior.
  const t = r.data.avance_acumulado.tendencia;
  assert.equal(t.comparada_con_semana, 3);
  assert.equal(t.delta_pp, r1(s4.brecha_pp - serie[2].brecha_pp));
});

test("B3. Filtros: semana elegida, docente y grupo; selección sin entregables no inventa porcentajes", { skip }, async () => {
  const sem2 = await api(`/admin/seguimiento?semestre=${SA}&semana=2`);
  const a2 = sem2.data.avance_acumulado;
  assert.equal(a2.semana_corte, 2);
  const v2 = await verdad(a2.fecha_corte, 2);
  assert.equal(a2.programados_a_la_fecha, v2.programados);
  assert.equal(a2.real_pct, pct(v2.aprobados_corte, v2.total));

  const d1 = await api(`/admin/seguimiento?semestre=${SA}&docente_id=${ctx.u.d1.id}`);
  const vd = await verdad(d1.data.hoy, 4, { docente: ctx.u.d1.id });
  assert.equal(d1.data.avance_acumulado.total_semestre, vd.total);
  assert.equal(d1.data.avance_acumulado.real_pct, pct(vd.aprobados_corte, vd.total));

  const vacio = await api(`/admin/seguimiento?semestre=${SA}&grupo_id=${ctx.g.g3}`);
  const av = vacio.data.avance_acumulado;
  assert.equal(av.total_semestre, 0);
  assert.equal(av.sin_datos, true);
  assert.equal(av.real_pct, null);
  assert.equal(av.esperado_pct, null);
  assert.ok(vacio.data.graficos.evolucion_acumulada.every((p) => p.esperado_pct === null && p.real_pct === null), "sin entregables: ningún 0 % artificial");

  // Detalle del docente: mismo bloque para una persona.
  const det = await api(`/admin/seguimiento/docentes/${ctx.u.d1.id}?semestre=${SA}`);
  assert.equal(det.status, 200);
  assert.equal(det.data.avance_acumulado.real_pct, d1.data.avance_acumulado.real_pct);
});

test("B4. Semestre cerrado: corte en la última semana, sin semana en curso; los datos históricos no cambian", { skip }, async () => {
  const antes = await q(`SELECT id, estado_revision, aprobado_en, completado FROM proyecto_entregables WHERE docente_id = $1 ORDER BY id`, [ctx.u.d6.id]);
  const r = await api(`/admin/seguimiento?semestre=${SP}`);
  assert.equal(r.status, 200);
  const a = r.data.avance_acumulado;
  assert.equal(a.estado_periodo, "cerrado");
  assert.equal(a.semana_actual, null);
  assert.equal(a.semana_corte, 16);
  assert.ok(r.data.graficos.evolucion_acumulada.every((p) => p.futuro === false));
  const despues = await q(`SELECT id, estado_revision, aprobado_en, completado FROM proyecto_entregables WHERE docente_id = $1 ORDER BY id`, [ctx.u.d6.id]);
  assert.deepEqual(despues, antes);
  // /admin/semestres identifica activo, cerrado y en curso sin almacenar nada nuevo.
  const s = await api(`/admin/semestres`);
  const det = new Map(s.data.detalle.map((x) => [x.codigo, x]));
  assert.equal(det.get(SP).estado_periodo, "cerrado");
  assert.equal(det.get(SA).estado_periodo, "en_curso");
  assert.equal(det.get(SA).activo, true);
});

test("B5. Portal docente: solo el semestre activo; un grupo de otro semestre se informa vacío y no se pierde nada", { skip }, async () => {
  const m1 = await api(`/docente/${ctx.u.d1.id}/matriz`, ctx.tokD1);
  assert.equal(m1.status, 200);
  assert.equal(m1.data.periodo.semestre, SA);
  assert.equal(m1.data.periodo.coincide, true);
  assert.equal(m1.data.periodo.semana_actual, 4);
  assert.equal(m1.data.items.length, 6);

  const m6 = await api(`/docente/${ctx.u.d6.id}/matriz`, ctx.tokD6);
  assert.equal(m6.status, 200);
  assert.equal(m6.data.items.length, 0, "no mezcla el semestre anterior con el vigente");
  assert.equal(m6.data.periodo.coincide, false);
  assert.match(m6.data.periodo.motivo, new RegExp(SA));
  for (const ruta of ["dashboard-stats", "matriz-stats", "evidencias"]) {
    const x = await api(`/docente/${ctx.u.d6.id}/${ruta}`, ctx.tokD6);
    assert.equal(x.status, 200, ruta);
    assert.equal(x.data.periodo.coincide, false, ruta);
  }
  // Historial: por omisión solo el semestre vigente; el propio docente puede pedir todo su historial.
  const h = await api(`/docente/${ctx.u.d6.id}/reportes`, ctx.tokD6);
  assert.equal(h.data.reportes.length, 0);
  assert.equal(h.data.periodo.semestre, SA);
  const ht = await api(`/docente/${ctx.u.d6.id}/reportes?semestre=todos`, ctx.tokD6);
  assert.equal(ht.data.reportes.length, 1, "el reporte del semestre anterior sigue existiendo");
  // Cronograma: las semanas de la iniciativa del semestre anterior no aparecen en el periodo vigente.
  const c6 = await api(`/docente/${ctx.u.d6.id}/cronograma`, ctx.tokD6);
  assert.equal(c6.data.proyectos.length, 0);
  const c1 = await api(`/docente/${ctx.u.d1.id}/cronograma`, ctx.tokD1);
  assert.ok(c1.data.proyectos.length > 0);
  const semestre = (await q(`SELECT fecha_inicio::text AS i, fecha_fin::text AS f FROM semestres WHERE codigo = $1`, [SA]))[0];
  for (const p of c1.data.proyectos) for (const w of p.weeks) assert.ok(w.fechaInicio >= semestre.i && w.fechaInicio <= semestre.f);
  // Un docente sigue sin poder consultar a otro.
  assert.equal((await api(`/docente/${ctx.u.d1.id}/reportes?semestre=todos`, ctx.tokD6)).status, 403);
  // El historial del semestre anterior permanece intacto para coordinación.
  const adm = await api(`/admin/seguimiento?semestre=${SP}`);
  assert.equal(adm.data.tarjetas.semestre.programados, 1);
});
