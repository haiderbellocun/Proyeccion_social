// Fase 2 · Motor canónico de indicadores contra PostgreSQL REAL, solo en `proysocial_test`, con el fixture sintético TST_SG del seguimiento
// (helpers/fixture-seguimiento.js; se monta y se desmonta aquí, sin dejar filas). Casos de docs/INDICADORES_CANONICOS.md §6:
//   8  fechas particulares autorizadas (excepción por docente)       12 entregables no duplicados por relaciones SQL
//   16 consistencia entre panel, seguimiento, matriz, administración, portal docente y consolidados
//   17 alcance por rol                                               19 histórico sin evidencia temporal (limitación explícita)
//   20 rendimiento: /admin/docentes sin N+1 · equivalencia SQL ↔ estadoEfectivo · semana académica del backend en /auth/me
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.JWT_SECRET ||= "pruebas-indicadores-canonicos-secreto-largo-0123456789";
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
const { SA, M, montar, desmontar } = await import("./helpers/fixture-seguimiento.js");
const { estadoEfectivo, hoyBogota, metricasDeDocentes, sqlAprobado, sqlReportado, sumarDias } = await import("../../src/services/matrizService.js");
const { consolidar, sumarConteos } = await import("../../src/services/indicadores.js");

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 4348;
const API = `http://127.0.0.1:${PORT}`;
let ctx = {};
let server;
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const api = async (ruta, tok = ctx.tok) => {
  const r = await fetch(`${API}${ruta}`, { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};
const ok = async (ruta, tok) => {
  const r = await api(ruta, tok);
  assert.equal(r.status, 200, `${ruta}: ${JSON.stringify(r.data).slice(0, 200)}`);
  return r.data;
};

before(async () => {
  if (!DB_OK) return;
  assert.equal((await q("SELECT current_database() AS d"))[0].d, "proysocial_test");
  ctx = await montar(pool);
  ctx.analista = (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Indicadores', $2, 'analista', 'activo') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_AnalistaF2`, `${M}.analistaf2@test.local`.toLowerCase()]
  ))[0];
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
  ctx.tok = tk(ctx.admin);
  ctx.tokD1 = tk(ctx.u.d1);
  ctx.tokD3 = tk(ctx.u.d3);
  ctx.tokAnalista = tk(ctx.analista);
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

/** Verdad independiente (SQL propio, sin matrizService) de un docente del semestre SA al día de hoy: programados, exigibles y aprobados. */
async function verdadSql(docenteId) {
  return (await q(
    `SELECT COUNT(*)::int AS programados,
            COUNT(*) FILTER (WHERE COALESCE(x.fecha_fin_override, (s.fecha_inicio + t.dias_fin_desde_feb * INTERVAL '1 day')::date) <= $2::date)::int AS exigibles,
            COUNT(*) FILTER (WHERE e.estado_revision = 'aprobado')::int AS aprobados,
            COUNT(*) FILTER (WHERE e.estado_revision = 'aprobado'
                               AND COALESCE(x.fecha_fin_override, (s.fecha_inicio + t.dias_fin_desde_feb * INTERVAL '1 day')::date) <= $2::date)::int AS exigibles_aprobados
     FROM usuarios u
     JOIN grupos_matriz g ON g.id = u.grupo_matriz_id AND g.semestre = $3
     JOIN semestres s ON s.codigo = g.semestre
     JOIN plantilla_entregables t ON t.grupo_id = g.id
     LEFT JOIN docente_entregable_excepciones x ON x.docente_id = u.id AND x.plantilla_id = t.id
     LEFT JOIN LATERAL (SELECT * FROM proyecto_entregables y WHERE y.plantilla_id = t.id AND y.docente_id = u.id ORDER BY y.id DESC LIMIT 1) e ON TRUE
     WHERE u.id = $1`,
    [docenteId, hoyBogota(), SA]
  ))[0];
}

const filaSeg = (seg, id) => seg.docentes.find((d) => d.id === id);

// ─────────── 16. Consistencia entre consumidores ───────────
test("16. el mismo contrato `indicadores` en seguimiento, detalle, panel, avance consolidado, perfil, matriz, administración y portal docente", { skip }, async () => {
  const seg = await ok(`/admin/seguimiento?semestre=${SA}&periodo=semestre`);
  const dash = await ok(`/admin/dashboard?semestre=${SA}`);
  const av = await ok(`/admin/avance-consolidado?semestre=${SA}`);
  const lista = await ok(`/admin/docentes?limit=500`);
  for (const clave of ["d1", "d2", "d3", "d5"]) {
    const id = ctx.u[clave].id;
    const ref = filaSeg(seg, id).semestre.indicadores;
    assert.ok(ref, `${clave}: la fila del seguimiento trae el contrato`);
    assert.equal(ref.fecha_corte, hoyBogota(), "fecha de corte = hoy en America/Bogota");
    assert.equal(ref.semestre, SA);
    assert.equal(ref.semana_academica, 4);
    const fuentes = {
      detalle: (await ok(`/admin/seguimiento/docentes/${id}?semestre=${SA}`)).general.indicadores,
      panel: dash.docentes_recientes.find((d) => d.id === id).indicadores,
      avance_consolidado: av.docentes.find((d) => d.id === id).indicadores,
      perfil_admin: (await ok(`/admin/docentes/${id}/perfil`)).stats.indicadores,
      matriz_admin: (await ok(`/admin/docentes/${id}/matriz`)).resumen.indicadores,
      matriz_stats_admin: (await ok(`/admin/docentes/${id}/matriz-stats`)).resumen.indicadores,
      administracion_docentes: lista.docentes.find((d) => d.id === id).indicadores,
    };
    for (const [nombre, valor] of Object.entries(fuentes)) assert.deepEqual(valor, ref, `${clave} · ${nombre}`);
    if (clave !== "d5") {
      const v = await verdadSql(id);
      assert.deepEqual(
        { programados: ref.programados, exigibles: ref.exigibles, aprobados: ref.aprobados, exigibles_aprobados: ref.exigibles_aprobados },
        v, `${clave}: igual a la verdad SQL independiente`
      );
    }
  }
  // Portal docente (con su propio token): mismo contrato que la administración.
  const d1 = ctx.u.d1.id;
  const ref1 = filaSeg(seg, d1).semestre.indicadores;
  assert.deepEqual((await ok(`/docente/${d1}/dashboard-stats`, ctx.tokD1)).indicadores.indicadores, ref1, "portal: panel del docente");
  assert.deepEqual((await ok(`/docente/${d1}/perfil`, ctx.tokD1)).stats.indicadores, ref1, "portal: perfil");
  assert.deepEqual((await ok(`/docente/${d1}/matriz`, ctx.tokD1)).resumen.indicadores, ref1, "portal: matriz");
  // d5: grupo sin entregables → sin_entregables (nunca 0 % ni 100 %).
  const d5 = filaSeg(seg, ctx.u.d5.id).semestre.indicadores;
  assert.equal(d5.aplicabilidad, "sin_entregables");
  assert.equal(d5.avance_real_pct, null);
  assert.equal(lista.docentes.find((d) => d.id === ctx.u.d5.id).porcentaje_avance, null, "sin entregables: null, no 0");
  // Consolidados ponderados: tarjetas del seguimiento = panel = avance consolidado = Σ conteos de las filas.
  const consol = seg.tarjetas.semestre.indicadores;
  assert.deepEqual(dash.stats.consolidado, consol, "panel · consolidado");
  assert.deepEqual(av.totales.consolidado, consol, "avance consolidado · totales");
  const porFilas = consolidar(seg.docentes.map((d) => d.semestre.indicadores), { semestre: SA, fecha_corte: hoyBogota(), semana_academica: 4 });
  assert.deepEqual(porFilas, consol, "Σ conteos de los docentes");
  assert.equal(dash.stats.avance_aprobado_promedio, consol.avance_real_pct, "el «promedio» del panel ya es el consolidado ponderado");
  assert.equal(av.totales.promedio_aprobado, consol.avance_real_pct);
  // Por grupo (seguimiento) = Σ de sus docentes.
  const g1 = seg.graficos.por_grupo.find((g) => g.id === ctx.g.g1).indicadores;
  const sum = sumarConteos(seg.docentes.filter((d) => d.grupo_id === ctx.g.g1).map((d) => d.semestre.indicadores));
  assert.equal(g1.programados, sum.programados);
  assert.equal(g1.aprobados, sum.aprobados);
});

// ─────────── 8. Fechas particulares autorizadas ───────────
test("8. una excepción de fecha por docente cambia lo exigible solo para ese docente (y se refleja igual en todas las vistas)", { skip }, async () => {
  const id = ctx.u.d1.id;
  const tpl = ctx.tpl.g1[2]; // S3: observado y vencido
  const antes = filaSeg(await ok(`/admin/seguimiento?semestre=${SA}&periodo=semestre`), id).semestre.indicadores;
  const otroAntes = filaSeg(await ok(`/admin/seguimiento?semestre=${SA}&periodo=semestre`), ctx.u.d2.id).semestre.indicadores;
  assert.deepEqual([antes.exigibles, antes.vencidos, antes.cumplimiento_pct, antes.semaforo], [3, 1, 33.3, "rojo"]);
  await q(`INSERT INTO docente_entregable_excepciones (docente_id, plantilla_id, fecha_fin_override, motivo) VALUES ($1, $2, $3::date, $4)`,
    [id, tpl, sumarDias(hoyBogota(), 10), `${M} prórroga autorizada (prueba)`]);
  try {
    const seg = await ok(`/admin/seguimiento?semestre=${SA}&periodo=semestre`);
    const despues = filaSeg(seg, id).semestre.indicadores;
    assert.deepEqual([despues.exigibles, despues.vencidos, despues.cumplimiento_pct, despues.semaforo], [2, 0, 50, "amarillo"]);
    assert.deepEqual(filaSeg(seg, ctx.u.d2.id).semestre.indicadores, otroAntes, "la excepción de d1 no altera a d2");
    assert.deepEqual((await ok(`/admin/docentes/${id}/matriz`)).resumen.indicadores, despues);
    assert.deepEqual((await ok(`/docente/${id}/dashboard-stats`, ctx.tokD1)).indicadores.indicadores, despues);
    assert.deepEqual(
      { exigibles: despues.exigibles, aprobados: despues.aprobados, exigibles_aprobados: despues.exigibles_aprobados },
      (({ exigibles, aprobados, exigibles_aprobados }) => ({ exigibles, aprobados, exigibles_aprobados }))(await verdadSql(id))
    );
  } finally {
    await q(`DELETE FROM docente_entregable_excepciones WHERE docente_id = $1 AND plantilla_id = $2`, [id, tpl]);
  }
});

// ─────────── 12. Sin duplicados por relaciones SQL ───────────
test("12. un entregable cuenta una vez aunque el docente colabore en varias iniciativas o tenga varias evidencias", { skip }, async () => {
  const id = ctx.u.d3.id; // responsable de a1 y colaborador de p1
  const antes = filaSeg(await ok(`/admin/seguimiento?semestre=${SA}&periodo=semestre`), id).semestre.indicadores;
  const plantillas = (await q(`SELECT COUNT(*)::int n FROM plantilla_entregables WHERE grupo_id = $1`, [ctx.g.g2]))[0].n;
  assert.equal(antes.programados, plantillas);
  await q(`INSERT INTO proyecto_docentes (proyecto_id, docente_id) VALUES ($1, $2)`, [ctx.p.p2, id]); // otra relación más
  const [ent] = await q(`SELECT id, url_evidencia FROM proyecto_entregables WHERE docente_id = $1 AND plantilla_id = $2`, [id, ctx.tpl.g2[0]]);
  await q(`UPDATE proyecto_entregables SET url_evidencia = $2 WHERE id = $1`,
    [ent.id, JSON.stringify(["https://drive.google.com/file/d/TSTSG-a/view", "https://drive.google.com/file/d/TSTSG-b/view", "https://drive.google.com/file/d/TSTSG-c/view"])]);
  try {
    const despues = filaSeg(await ok(`/admin/seguimiento?semestre=${SA}&periodo=semestre`), id).semestre.indicadores;
    assert.deepEqual(despues, antes, "ni la relación adicional ni las evidencias múltiples duplican entregables");
    assert.equal(despues.programados, plantillas);
    assert.equal(despues.aprobados, 1);
  } finally {
    await q(`UPDATE proyecto_entregables SET url_evidencia = $2 WHERE id = $1`, [ent.id, ent.url_evidencia]);
    await q(`DELETE FROM proyecto_docentes WHERE proyecto_id = $1 AND docente_id = $2`, [ctx.p.p2, id]);
  }
});

// ─────────── 17. Alcance por rol ───────────
test("17. los indicadores nuevos no amplían el alcance: analista sin asignaciones y docente ajeno", { skip }, async () => {
  const lista = await api(`/admin/docentes?limit=500`, ctx.tokAnalista);
  assert.equal(lista.status, 200);
  assert.equal(lista.data.docentes.filter((d) => String(d.name).startsWith(M)).length, 0, "sin asignaciones no ve docentes");
  const seg = await ok(`/admin/seguimiento?semestre=${SA}`, ctx.tokAnalista);
  assert.equal(seg.docentes.length, 0);
  assert.equal(seg.tarjetas.semestre.indicadores.aplicabilidad, "sin_entregables", "consolidado vacío: no aplica, no 0 %");
  for (const ruta of [`/admin/seguimiento/docentes/${ctx.u.d1.id}?semestre=${SA}`, `/admin/docentes/${ctx.u.d1.id}/perfil`, `/admin/docentes/${ctx.u.d1.id}/matriz`]) {
    const r = await api(ruta, ctx.tokAnalista);
    assert.ok([403, 404].includes(r.status), `${ruta} → ${r.status}`);
    assert.equal(r.data.indicadores ?? r.data.general?.indicadores ?? r.data.stats?.indicadores, undefined);
  }
  assert.equal((await api(`/docente/${ctx.u.d1.id}/dashboard-stats`, ctx.tokD3)).status, 403, "un docente no ve los indicadores de otro");
  assert.equal((await api(`/admin/dashboard?semestre=${SA}`, ctx.tokD1)).status, 403);
});

// ─────────── 19. Histórico sin evidencia temporal ───────────
test("19. un aprobado sin fecha de aprobación marca el histórico como no fiable (sin inventar la fecha)", { skip }, async () => {
  const id = ctx.u.d1.id;
  const [ent] = await q(`SELECT id, aprobado_en, revisado_en FROM proyecto_entregables WHERE docente_id = $1 AND estado_revision = 'aprobado'`, [id]);
  const detAntes = await ok(`/admin/seguimiento/docentes/${id}?semestre=${SA}`);
  assert.equal(detAntes.avance_acumulado.historico.fiable, true);
  await q(`UPDATE proyecto_entregables SET aprobado_en = NULL, revisado_en = NULL WHERE id = $1`, [ent.id]);
  try {
    const det = await ok(`/admin/seguimiento/docentes/${id}?semestre=${SA}`);
    assert.equal(det.avance_acumulado.historico.fiable, false);
    assert.equal(det.avance_acumulado.historico.aprobados_sin_fecha, 1);
    assert.match(det.avance_acumulado.historico.limitacion, /estado actual/);
    assert.deepEqual(det.general.indicadores, detAntes.general.indicadores, "el corte de hoy no depende de la marca de tiempo");
    assert.equal(det.avance_acumulado.real_pct, detAntes.avance_acumulado.real_pct, "hoy el aprobado cuenta igual (estado actual)");
    const seg = await ok(`/admin/seguimiento?semestre=${SA}&docente_id=${id}`);
    const pasadas = seg.graficos.evolucion_acumulada.filter((p) => !p.futuro && p.corte < hoyBogota());
    assert.ok(pasadas.length > 0 && pasadas.every((p) => p.fiable === false && p.sin_evidencia_temporal === 1));
  } finally {
    await q(`UPDATE proyecto_entregables SET aprobado_en = $2, revisado_en = $3 WHERE id = $1`, [ent.id, ent.aprobado_en, ent.revisado_en]);
  }
});

// ─────────── Avance por iniciativa (portal docente) ───────────
test("avance por iniciativa: misma regla de estados que el motor (un observado no es reportado)", { skip }, async () => {
  const id = ctx.u.d1.id;
  const tablero = await ok(`/docente/${id}/dashboard`, ctx.tokD1);
  const p1 = tablero.proyectos.find((p) => p.id === ctx.p.p1);
  // d1 en p1: S1 aprobado, S2 enviado, S3 observado.
  assert.equal(p1.total_entregables, 3);
  assert.equal(p1.entregables_reportados, 2);
  assert.equal(p1.entregables_completados, 2, "alias histórico = reportados");
  assert.equal(p1.entregables_aprobados, 1);
  assert.equal(p1.porcentaje_avance, 66.7);
  assert.equal(p1.porcentaje_aprobado, 33.3);
  const detalle = await ok(`/docente/${id}/iniciativas/${ctx.p.p1}`, ctx.tokD1);
  assert.deepEqual(detalle.avance, { total: 3, reportados: 2, aprobados: 1, pct_reportado: 66.7, pct_aprobado: 33.3 });
  assert.deepEqual(detalle.semanasDetalle.flatMap((s) => s.entregables).map((e) => e.estado).sort(), ["aprobado", "enviado", "observado"]);
});

test("equivalencia: sqlReportado / sqlAprobado = estadoEfectivo para todas las combinaciones de completado y estado_revision", { skip }, async () => {
  const filas = await q(
    `SELECT e.completado, e.estado_revision, ${sqlReportado("e")} AS reportado, ${sqlAprobado("e")} AS aprobado
     FROM (VALUES (true,'aprobado'),(false,'aprobado'),(true,'enviado'),(false,'enviado'),(true,'observado'),(false,'observado'),
                  (true,'borrador'),(false,'borrador'),(true,NULL),(false,NULL),(NULL,'enviado'),(NULL,NULL)) AS e(completado, estado_revision)`
  );
  for (const f of filas) {
    const estado = estadoEfectivo({ entregable_id: 1, completado: f.completado === true, estado_revision: f.estado_revision });
    assert.equal(f.reportado === true, estado === "enviado" || estado === "aprobado", `reportado ${f.completado}/${f.estado_revision}`);
    assert.equal(f.aprobado === true, estado === "aprobado", `aprobado ${f.completado}/${f.estado_revision}`);
  }
});

// ─────────── 20. Rendimiento ───────────
test("20. /admin/docentes calcula la página con una carga constante de consultas (sin N+1) y en tiempo acotado", { skip }, async () => {
  let n = 0;
  const contador = { query: (...a) => { n += 1; return pool.query(...a); } };
  const ids = Object.values(ctx.u).map((u) => u.id);
  await metricasDeDocentes(contador, ids.slice(0, 1));
  const conUno = n;
  n = 0;
  const mapa = await metricasDeDocentes(contador, ids);
  assert.equal(n, conUno, `consultas con 1 docente (${conUno}) = con ${ids.length} docentes (${n})`);
  assert.equal(mapa.size, ids.length);
  const t0 = performance.now();
  await ok(`/admin/docentes?limit=500`);
  const ms = performance.now() - t0;
  assert.ok(ms < 5000, `/admin/docentes?limit=500 tardó ${ms.toFixed(0)} ms`);
  console.log(`# rendimiento: ${conUno} consultas por página; /admin/docentes?limit=500 = ${ms.toFixed(0)} ms`);
});

test("fecha de corte del backend: /auth/me publica la semana académica calculada en America/Bogota", { skip }, async () => {
  const me = await ok(`/auth/me`);
  assert.equal(me.semestre.codigo, SA);
  assert.equal(me.semestre.hoy, hoyBogota());
  assert.equal(me.semestre.semana_actual.estado, "en_curso");
  assert.equal(me.semestre.semana_actual.numero, 4);
  assert.equal(me.semestre.semana_actual.zona_horaria, "America/Bogota");
});
