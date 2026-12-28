// Fase 7 · Reportes institucionales contra PostgreSQL REAL (proysocial_test o una base desechable proysocial_itest_*). Datos sintéticos TST_SG
// (helpers/fixture-seguimiento.js) que se montan y se retiran aquí. Servidor con preaprobación APAGADA siempre; con fase31 en una base
// desechable, además uno ACTIVO. Casos 1–30 y 35 de docs/REPORTES_INSTITUCIONALES_Y_DOCENTES.md.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { entornoPruebasOk } from "./helpers/base-pruebas.js";

process.env.JWT_SECRET ||= "pruebas-reportes-secreto-largo-0123456789abcdef";
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION;

const DB_OK = entornoPruebasOk();
const AISLADA = DB_OK && /^proysocial_itest_[0-9]{14}_[0-9]{1,7}$/.test(String(process.env.PGDATABASE || ""));
const skip = DB_OK ? false : "Solo en una base de pruebas local";

const { pool } = await import("../../src/db.js");
const { createSessionToken } = await import("../../src/middleware/auth.js");
const { SA, SP, M, montar, desmontar } = await import("./helpers/fixture-seguimiento.js");
const { asignarResponsable } = await import("../../src/services/responsablesService.js");
const { abrirLibro } = await import("../../src/services/xlsxReader.js");

const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const FASE31 = DB_OK
  ? (await q(`SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_name = 'proyecto_entregables' AND column_name IN ('preaprobado_por','preaprobado_en','preaprobado_envio')`))[0].n === 3
  : false;
const skipFlujo = !DB_OK ? "Solo en una base de pruebas local" : !(FASE31 && AISLADA) ? "Requiere fase31 en una base desechable (scripts/test-aislado.js)" : false;

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUERTO = { off: 4374, on: 4375 };
const servidores = [];
let ctx = {};
const tok = {};

async function api(modo, ruta, t, { binario = false } = {}) {
  const r = await fetch(`http://127.0.0.1:${PUERTO[modo]}${ruta}`, { headers: t ? { Authorization: `Bearer ${t}` } : {} });
  if (binario && r.ok) return { status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) };
  return { status: r.status, headers: r.headers, data: await r.json().catch(() => ({})) };
}
const off = (ruta, t, o) => api("off", ruta, t, o);
const on = (ruta, t, o) => api("on", ruta, t, o);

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
  `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Reportes', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
  [`${M}_${n}`, `${M}.rep${n}@test.local`.toLowerCase(), rol]
))[0];
const token = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
const ids = (d) => d.docentes.map((x) => x.id).sort((a, b) => a - b);
const fix = (d) => d.docentes.filter((x) => x.nombre.startsWith(M)); // la base de pruebas puede tener otros docentes: se comparan los del fixture
const sum = (arr, k) => arr.reduce((s, x) => s + x.indicadores[k], 0);
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const correosEnCola = async () => (await q(`SELECT COUNT(*)::int n FROM notificacion_correos`).catch(() => [{ n: -1 }]))[0].n;

function entradasZip(buf) {
  const out = new Map();
  let fin = buf.length - 22;
  while (fin >= 0 && buf.readUInt32LE(fin) !== 0x06054b50) fin -= 1;
  const n = buf.readUInt16LE(fin + 10);
  let p = buf.readUInt32LE(fin + 16);
  for (let k = 0; k < n; k += 1) {
    const metodo = buf.readUInt16LE(p + 10), comp = buf.readUInt32LE(p + 20), ln = buf.readUInt16LE(p + 28), le = buf.readUInt16LE(p + 30), lc = buf.readUInt16LE(p + 32), offs = buf.readUInt32LE(p + 42);
    const nombre = buf.toString("utf8", p + 46, p + 46 + ln);
    const ini = offs + 30 + buf.readUInt16LE(offs + 26) + buf.readUInt16LE(offs + 28);
    const datos = buf.subarray(ini, ini + comp);
    out.set(nombre, (metodo === 8 ? zlib.inflateRawSync(datos) : datos).toString("utf8"));
    p += 46 + ln + le + lc;
  }
  return out;
}
/** Todos los textos de un libro, por hoja. */
function textosLibro(buf) {
  const libro = abrirLibro(buf);
  const out = {};
  for (const h of libro.hojas) {
    const hoja = libro.leerHoja(h.indice);
    out[h.nombre] = hoja.filasConDatos().flatMap((f) => hoja.celdasDeFila(f).map(([, c]) => String(c?.v ?? ""))).join("\n");
  }
  return out;
}

before(async () => {
  if (!DB_OK) return;
  ctx = await montar(pool);
  await q(`UPDATE grupos_matriz SET num_proyectos = 2, num_actividades = 1, num_convenios_nuevos = 1, horas_totales = 12 WHERE id = $1`, [ctx.g.g1]);
  ctx.escVacia = (await q(`INSERT INTO escuelas (nombre, codigo) VALUES ($1, $2) RETURNING id`, [`${M} Escuela sin docentes`, `${M}_EV`]))[0].id;
  ctx.escOtra = (await q(`INSERT INTO escuelas (nombre, codigo) VALUES ($1, $2) RETURNING id`, [`${M} Escuela otra`, `${M}_EO`]))[0].id;
  ctx.progVacio = (await q(`INSERT INTO programas (nombre, codigo, escuela_id) VALUES ($1, $2, $3) RETURNING id`, [`${M} Programa sin entregables`, `${M}_PV`, ctx.escOtra]))[0].id;
  ctx.r = { gestor: await mkUser("Gestor", "gestor"), ana: await mkUser("Analista", "analista"), coord: await mkUser("Coord", "coordinacion"), pas: await mkUser("Pasante", "pasante") };
  const asignar = (docenteId, tipo, responsableId) => asignarResponsable(pool, { docenteId, tipo, responsableId, semestre: SA, motivo: "Asignación de la prueba de reportes", actorId: ctx.admin.id });
  await asignar(ctx.u.d1.id, "gestor", ctx.r.gestor.id);
  await asignar(ctx.u.d3.id, "analista", ctx.r.ana.id);
  await asignar(ctx.u.d2.id, "pasante", ctx.r.pas.id);
  tok.admin = token(ctx.admin);
  for (const [k, u] of Object.entries(ctx.r)) tok[k] = token(u);
  tok.d1 = token(ctx.u.d1);
  ctx.correos0 = await correosEnCola();
  await levantar("off", false);
  if (FASE31 && AISLADA) await levantar("on", true);
});

after(async () => {
  for (const s of servidores) s.kill();
  if (DB_OK) {
    await q(`DELETE FROM auditoria_eventos WHERE actor_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)`, [`${M}.%`]).catch(() => {});
    await desmontar(pool, ctx);
    const r = (await q(
      `SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u, (SELECT COUNT(*) FROM escuelas WHERE nombre LIKE $2)::int e,
              (SELECT COUNT(*) FROM programas WHERE nombre LIKE $2)::int p, (SELECT COUNT(*) FROM semestres WHERE codigo = ANY($3::text[]))::int s`,
      [`${M}.%`, `${M}%`, [SA, SP]]
    ))[0];
    assert.deepEqual(r, { u: 0, e: 0, p: 0, s: 0 }, "no deben quedar fixtures");
  }
  await pool.end();
});

test("1 y 7 · institucional: totales y consolidado ponderado = Σ de los docentes (nunca promedio de porcentajes)", { skip }, async () => {
  const r = await off(`/admin/informes`, tok.admin);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  assert.equal(d.version, 1);
  assert.equal(d.nivel, "institucional");
  assert.equal(d.alcance_usuario, "global");
  assert.equal(d.contexto.semestre, SA);
  assert.equal(d.contexto.semana_academica, 4);
  assert.equal(d.resumen.docentes_con_grupo, d.docentes.length);
  assert.equal(d.resumen.docentes_activos, d.docentes.filter((x) => x.estado_usuario === "activo").length + d.docentes_sin_grupo.length);
  const i = d.resumen.indicadores;
  for (const k of ["programados", "exigibles", "aprobados", "exigibles_aprobados", "vencidos", "observados", "en_revision", "pendientes"]) assert.equal(i[k], sum(d.docentes, k), k);
  assert.equal(i.cumplimiento_pct, pct(i.exigibles_aprobados, i.exigibles));
  assert.equal(i.avance_real_pct, pct(i.aprobados, i.programados));
  assert.equal(i.aprobados + i.en_revision + i.pendientes + i.vencidos, i.programados, "partición sin duplicados");
  // Ponderado ≠ promedio: con el fixture d1 (1/3) y d2 (0/3) y d3 (1/1) el promedio daría otra cifra.
  const aplican = d.docentes.filter((x) => x.indicadores.aplicabilidad === "aplica");
  const promedio = aplican.reduce((s, x) => s + x.indicadores.cumplimiento_pct, 0) / aplican.length;
  assert.notEqual(i.cumplimiento_pct, Math.round(promedio * 10) / 10);
  // Escuelas: cada una es la suma de sus docentes y la suma de escuelas es el total.
  assert.equal(d.escuelas.reduce((s, e) => s + e.docentes_con_grupo, 0), d.docentes.length);
  assert.equal(d.escuelas.reduce((s, e) => s + e.indicadores.exigibles, 0), i.exigibles);
  assert.ok(d.escuelas.some((e) => e.id === ctx.esc));
  assert.ok(d.escuelas.some((e) => e.id === null && e.nombre === "Sin escuela asignada"), "el programa sin escuela se agrupa aparte");
  assert.equal(d.resumen.revision, null, "con el flujo apagado no hay desglose de preaprobación");
  assert.equal(d.evolucion.semanal.length, 16);
  assert.ok(d.evolucion.mensual.length >= 4, "13 · evolución mensual");
});

test("2 · escuela: solo sus programas y docentes; comparativo de programas ponderado", { skip }, async () => {
  const d = (await off(`/admin/informes?escuela_id=${ctx.esc}`, tok.admin)).data;
  assert.equal(d.nivel, "escuela");
  assert.equal(d.seleccion.escuela, `${M} Escuela`);
  assert.deepEqual(ids(d), [ctx.u.d1.id, ctx.u.d2.id].sort((a, b) => a - b));
  assert.deepEqual(d.programas.map((p) => p.id), [ctx.prog1]);
  assert.equal(d.programas[0].indicadores.exigibles, sum(d.docentes, "exigibles"));
  assert.equal(d.resumen.escuelas_incluidas, 1);
});

test("3, 9 y 11 · programa: docentes del programa; grupo sin entregables = «sin entregables», nunca 0 %", { skip }, async () => {
  const d = (await off(`/admin/informes?programa_id=${ctx.prog2}`, tok.admin)).data;
  assert.equal(d.nivel, "programa");
  assert.deepEqual(ids(d), [ctx.u.d3.id, ctx.u.d5.id].sort((a, b) => a - b));
  const d5 = d.docentes.find((x) => x.id === ctx.u.d5.id);
  assert.equal(d5.indicadores.aplicabilidad, "sin_entregables");
  assert.equal(d5.indicadores.cumplimiento_pct, null);
  assert.ok(d.docentes_sin_grupo.some((x) => x.id === ctx.u.d4.id), "10 · el docente activo sin grupo se informa aparte");
  const vacio = (await off(`/admin/informes?programa_id=${ctx.progVacio}`, tok.admin)).data;
  assert.equal(vacio.docentes.length, 0);
  assert.equal(vacio.resumen.indicadores.aplicabilidad, "sin_entregables");
  assert.equal(vacio.resumen.indicadores.cumplimiento_pct, null);
});

test("8 · escuela sin docentes: respuesta vacía coherente (sin ceros inventados)", { skip }, async () => {
  const r = await off(`/admin/informes?escuela_id=${ctx.escVacia}`, tok.admin);
  assert.equal(r.status, 200);
  assert.equal(r.data.docentes.length, 0);
  assert.equal(r.data.docentes_sin_grupo.length, 0);
  assert.equal(r.data.resumen.indicadores.cumplimiento_pct, null);
  assert.equal(r.data.resumen.indicadores.semaforo, "sin_entregables");
  assert.ok(r.data.opciones.escuelas.some((e) => e.id === ctx.escVacia), "administración ve el catálogo completo en los filtros");
});

test("4 y 5 · individual: el reporte administrativo es idéntico a la vista del docente y a su fila en el consolidado", { skip }, async () => {
  const yo = await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1);
  const adm = await off(`/admin/docentes/${ctx.u.d1.id}/desempeno`, tok.admin);
  assert.equal(yo.status, 200);
  assert.equal(adm.status, 200);
  for (const k of ["indicadores", "complementarios", "evolucion", "tendencia", "calendario"]) assert.deepEqual(adm.data[k], yo.data[k], k);
  // Metas y acciones: mismas cifras y elementos; la consulta administrativa solo anula los enlaces y verbos de ACCIÓN del docente (enlace y accion: null).
  const sinEnlaces = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k === "enlace" || k === "accion" ? undefined : v)));
  assert.deepEqual(sinEnlaces(adm.data.metas), sinEnlaces(yo.data.metas), "metas");
  assert.deepEqual(sinEnlaces(adm.data.acciones.docente), sinEnlaces(yo.data.acciones.docente), "acciones");
  assert.ok(JSON.stringify(adm.data.metas).match(/"enlace":"/) === null, "sin enlaces de acción del docente en la vista administrativa");
  assert.equal(adm.data.acciones.solo_lectura, true);
  assert.equal(adm.data.docente.id, ctx.u.d1.id);
  assert.equal(adm.data.docente.escuela.id, ctx.esc);
  assert.equal(adm.data.docente.programa.id, ctx.prog1);
  assert.equal(adm.data.docente.clasificacion, "vigente");
  assert.ok(!("correo" in adm.data.docente) && !("documento" in adm.data.docente), "sin datos personales ajenos al reporte");
  const fila = (await off(`/admin/informes?docente_id=${ctx.u.d1.id}`, tok.admin)).data.docentes[0];
  assert.deepEqual(fila.indicadores, yo.data.indicadores);
  const metaRep = fila.metas.find((m) => m.clave === "proyectos");
  const metaDoc = yo.data.metas.items.find((m) => m.clave === "proyectos");
  assert.equal(metaRep.valor, metaDoc.valor_alcanzado);
  assert.equal(metaRep.porcentaje, metaDoc.porcentaje_avance);
});

test("6 · metas consolidadas por unidad; convenios sin avance inventado", { skip }, async () => {
  const d = (await off(`/admin/informes?escuela_id=${ctx.esc}`, tok.admin)).data;
  const p = d.metas.find((m) => m.clave === "proyectos");
  assert.equal(p.meta_total, 4, "2 docentes × 2 proyectos");
  assert.equal(p.verificacion, "registrado");
  assert.equal(typeof p.valor_total, "number");
  const h = d.metas.find((m) => m.clave === "horas");
  assert.equal(h.meta_total, 24);
  assert.equal(h.verificacion, "aprobado");
  const c = d.metas.find((m) => m.clave === "convenios_nuevos");
  assert.equal(c.disponible, false);
  assert.equal(c.valor_total, null);
  assert.ok(c.motivo);
  assert.ok(d.limitaciones.convenios);
});

test("12 · seguimiento semanal: acumulado vs movimiento; la semana en curso coincide con el cumplimiento canónico", { skip }, async () => {
  const r = await off(`/admin/informes/semanal`, tok.admin);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  assert.equal(d.semana, 4);
  assert.equal(d.consolidado.en_curso, true);
  const rep = (await off(`/admin/informes`, tok.admin)).data;
  for (const x of fix(d)) {
    const fila = rep.docentes.find((y) => y.id === x.id);
    if (x.acumulado?.fiable) assert.equal(x.acumulado.cumplimiento_pct, fila.indicadores.cumplimiento_pct, `docente ${x.nombre}`);
    assert.ok(x.estado_actual && "observados" in x.estado_actual);
    assert.ok(x.movimiento && "reportados_primer_envio" in x.movimiento);
  }
  assert.ok(d.definiciones.movimiento && d.definiciones.estado_actual);
  const s2 = await off(`/admin/informes/semanal?semana=2`, tok.admin);
  assert.equal(s2.status, 200);
  assert.equal(s2.data.consolidado.en_curso, false);
  assert.equal((await off(`/admin/informes/semanal?semana=10`, tok.admin)).data.error ? 400 : 200, 400, "semana futura rechazada");
  assert.equal((await off(`/admin/informes/semanal?semana=99`, tok.admin)).status, 400);
});

test("15 y 17 · cambio de semestre: datos del semestre consultado y aviso de clasificación vigente", { skip }, async () => {
  const d = (await off(`/admin/informes?semestre=${SP}`, tok.admin)).data;
  assert.equal(d.contexto.semestre, SP);
  assert.equal(d.contexto.historico, true);
  assert.equal(d.contexto.clasificacion.tipo, "vigente");
  assert.equal(d.contexto.clasificacion.historica_disponible, false);
  assert.match(d.contexto.clasificacion.aviso, /escuela y el programa son los actuales/i);
  assert.ok(fix(d).some((x) => x.id === ctx.u.d6.id), "el docente del grupo anterior aparece en su semestre");
  assert.ok(!fix(d).some((x) => x.id === ctx.u.d1.id), "los docentes del semestre activo no se mezclan");
});

test("16 · cambio de programa: el reporte usa la clasificación VIGENTE (no hay historial que reconstruir)", { skip }, async () => {
  await q(`UPDATE usuarios SET programa_id = $1 WHERE id = $2`, [ctx.prog2, ctx.u.d2.id]);
  try {
    const d = (await off(`/admin/informes?escuela_id=${ctx.esc}`, tok.admin)).data;
    assert.deepEqual(ids(d), [ctx.u.d1.id]);
    const p2 = (await off(`/admin/informes?programa_id=${ctx.prog2}`, tok.admin)).data;
    assert.ok(ids(p2).includes(ctx.u.d2.id));
  } finally {
    await q(`UPDATE usuarios SET programa_id = $1 WHERE id = $2`, [ctx.prog1, ctx.u.d2.id]);
  }
});

test("18 y 22 · gestor: solo sus docentes asignados; agregados y filtros sin fugas", { skip }, async () => {
  const r = await off(`/admin/informes`, tok.gestor);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const d = r.data;
  assert.equal(d.alcance_usuario, "asignados");
  assert.deepEqual(ids(d), [ctx.u.d1.id]);
  assert.deepEqual(d.docentes_sin_grupo, []);
  assert.equal(d.resumen.docentes_activos, 1);
  assert.equal(d.resumen.indicadores.programados, d.docentes[0].indicadores.programados);
  assert.deepEqual(d.escuelas.map((e) => e.id), [ctx.esc]);
  assert.deepEqual(d.opciones.escuelas.map((e) => e.id), [ctx.esc], "los filtros solo ofrecen escuelas del alcance");
  assert.deepEqual(d.opciones.programas.map((p) => p.id), [ctx.prog1]);
  assert.ok(!JSON.stringify(d).includes(ctx.u.d2.nombre) && !JSON.stringify(d).includes(ctx.u.d3.nombre), "sin nombres fuera del alcance");
  const sem = (await off(`/admin/informes/semanal`, tok.gestor)).data;
  assert.deepEqual(sem.docentes.map((x) => x.id), [ctx.u.d1.id]);
  const ana = (await off(`/admin/informes`, tok.ana)).data;
  assert.deepEqual(ids(ana), [ctx.u.d3.id]);
});

test("19 · gestor y analista: solo el semestre activo", { skip }, async () => {
  for (const t of [tok.gestor, tok.ana]) {
    const r = await off(`/admin/informes?semestre=${SP}`, t);
    assert.equal(r.status, 403);
    assert.equal(r.data.codigo ?? r.data.code, "SEMESTRE_NO_AUTORIZADO");
    assert.equal((await off(`/admin/informes/exportar?formato=xlsx&nivel=institucional&semestre=${SP}`, t)).status, 403);
  }
  assert.equal((await off(`/admin/informes?semestre=${SP}`, tok.coord)).status, 200, "coordinación conserva el histórico");
});

test("20 · acceso directo no autorizado: pasante y docente 403; sin sesión 401", { skip }, async () => {
  for (const ruta of ["/admin/informes", "/admin/informes/semanal", "/admin/informes/exportar?formato=pdf&nivel=institucional"]) {
    assert.equal((await off(ruta, tok.pas)).status, 403, `pasante ${ruta}`);
    assert.equal((await off(ruta, tok.d1)).status, 403, `docente ${ruta}`);
    assert.equal((await off(ruta, null)).status, 401, `anónimo ${ruta}`);
  }
  assert.equal((await off(`/admin/informes`, tok.coord)).status, 200);
});

test("21 · manipulación de filtros: fuera de alcance 404, valores inválidos 400", { skip }, async () => {
  assert.equal((await off(`/admin/informes?docente_id=${ctx.u.d2.id}`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/informes?programa_id=${ctx.prog2}`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/informes?escuela_id=${ctx.escOtra}`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/informes?escuela_id=sin`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/docentes/${ctx.u.d2.id}/desempeno`, tok.gestor)).status, 404);
  for (const qs of ["escuela_id=abc", "programa_id=1;DROP", "orden=salario", "dir=x", `q=${"z".repeat(90)}`, "grupo_id=-1"]) {
    assert.equal((await off(`/admin/informes?${qs}`, tok.admin)).status, 400, qs);
  }
  const busq = (await off(`/admin/informes?q=${encodeURIComponent("Docente1")}`, tok.admin)).data;
  assert.deepEqual(ids(busq), [ctx.u.d1.id]);
  const comodin = (await off(`/admin/informes?q=${encodeURIComponent("%")}`, tok.admin)).data;
  assert.equal(comodin.docentes.length, 0, "los comodines de LIKE se escapan");
});

test("23 y 26 · Excel: hojas, cabecera con corte y filtros; respeta exactamente los filtros", { skip }, async () => {
  const r = await off(`/admin/informes/exportar?formato=xlsx&nivel=escuela&escuela_id=${ctx.esc}`, tok.admin, { binario: true });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /spreadsheetml/);
  assert.match(r.headers.get("content-disposition"), /^attachment; filename="[A-Za-z0-9_.-]+\.xlsx"$/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const t = textosLibro(r.buf);
  for (const h of ["Resumen", "Programas", "Docentes", "Metodología y notas"]) assert.ok(Object.keys(t).some((n) => n.startsWith(h)), `hoja ${h}`);
  assert.match(t.Resumen, new RegExp(SA));
  assert.match(t.Resumen, /Escuela/);
  const docentes = t[Object.keys(t).find((n) => n.startsWith("Docentes"))];
  assert.ok(docentes.includes(ctx.u.d1.nombre) && docentes.includes(ctx.u.d2.nombre));
  assert.ok(!docentes.includes(ctx.u.d3.nombre), "un docente de otro programa no entra");
  assert.ok(!Object.values(t).join("\n").includes("@test.local"), "sin correos");
  assert.ok(!Object.values(t).join("\n").includes("drive.google.com"), "sin enlaces de evidencias");
  const g = await off(`/admin/informes/exportar?formato=xlsx&nivel=institucional`, tok.gestor, { binario: true });
  assert.equal(g.status, 200);
  const tg = Object.values(textosLibro(g.buf)).join("\n");
  assert.ok(tg.includes(ctx.u.d1.nombre) && !tg.includes(ctx.u.d2.nombre), "la exportación del gestor solo trae a sus docentes");
  const sem = await off(`/admin/informes/exportar?formato=xlsx&nivel=semanal&semana=3`, tok.admin, { binario: true });
  assert.equal(sem.status, 200);
  assert.match(Object.values(textosLibro(sem.buf)).join("\n"), /Semana 3/);
  const ind = await off(`/admin/informes/exportar?formato=xlsx&nivel=docente&docente_id=${ctx.u.d1.id}`, tok.admin, { binario: true });
  assert.equal(ind.status, 200);
  assert.ok(Object.values(textosLibro(ind.buf)).join("\n").includes(ctx.u.d1.nombre));
});

test("24 · PDF: documento válido para los cinco niveles", { skip }, async () => {
  for (const qs of ["nivel=institucional", `nivel=escuela&escuela_id=${ctx.esc}`, `nivel=programa&programa_id=${ctx.prog1}`, "nivel=semanal", `nivel=docente&docente_id=${ctx.u.d1.id}`]) {
    const r = await off(`/admin/informes/exportar?formato=pdf&${qs}`, tok.admin, { binario: true });
    assert.equal(r.status, 200, qs);
    assert.equal(r.headers.get("content-type"), "application/pdf");
    const txt = r.buf.toString("latin1");
    assert.ok(txt.startsWith("%PDF-1.") && txt.trimEnd().endsWith("%%EOF"), qs);
    assert.ok(!txt.includes("@test.local"));
  }
});

test("25 · inyección de fórmulas: un nombre malicioso se exporta como texto inerte", { skip }, async () => {
  const original = ctx.u.d2.nombre;
  const malicioso = `=HYPERLINK("http://ejemplo.invalid","${M}")`;
  await q(`UPDATE usuarios SET nombre = $1 WHERE id = $2`, [malicioso, ctx.u.d2.id]);
  try {
    const r = await off(`/admin/informes/exportar?formato=xlsx&nivel=programa&programa_id=${ctx.prog1}`, tok.admin, { binario: true });
    assert.equal(r.status, 200);
    const zip = entradasZip(r.buf);
    for (const [nombre, xml] of zip) if (nombre.startsWith("xl/worksheets/")) assert.ok(!/<f[\s>]/.test(xml), `sin fórmulas en ${nombre}`);
    const hoja = [...zip.entries()].find(([n, x]) => n.startsWith("xl/worksheets/") && x.includes("HYPERLINK"));
    assert.ok(hoja, "el texto se conserva");
    const celda = /<c r="[A-Z]+\d+"([^>]*)><is><t[^>]*>=HYPERLINK/.exec(hoja[1]);
    assert.ok(celda, "como cadena en línea");
    assert.match(celda[1], /s="3"/, "con el estilo de texto seguro (quotePrefix)");
  } finally {
    await q(`UPDATE usuarios SET nombre = $1 WHERE id = $2`, [original, ctx.u.d2.id]);
  }
});

test("27 · exportación fuera de alcance o inválida: rechazada sin generar archivo", { skip }, async () => {
  assert.equal((await off(`/admin/informes/exportar?formato=xlsx&nivel=docente&docente_id=${ctx.u.d2.id}`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/informes/exportar?formato=pdf&nivel=escuela&escuela_id=${ctx.escOtra}`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/informes/exportar?formato=pdf&nivel=programa&programa_id=${ctx.prog2}`, tok.gestor)).status, 404);
  assert.equal((await off(`/admin/informes/exportar?formato=csv&nivel=institucional`, tok.admin)).status, 400);
  assert.equal((await off(`/admin/informes/exportar?formato=pdf&nivel=todo`, tok.admin)).status, 400);
  assert.equal((await off(`/admin/informes/exportar?formato=pdf&nivel=escuela`, tok.admin)).status, 400, "nivel escuela sin escuela_id");
  assert.equal((await off(`/admin/informes/exportar?formato=pdf&nivel=escuela&escuela_id=999999999`, tok.admin)).status, 404);
  assert.equal((await off(`/admin/informes/exportar?formato=pdf&nivel=docente&docente_id=999999999`, tok.admin)).status, 404);
});

test("29 · preaprobación apagada: sin desglose ni columnas del flujo", { skip }, async () => {
  const d = (await off(`/admin/informes`, tok.admin)).data;
  assert.equal(d.contexto.flujo_preaprobacion, false);
  assert.equal(d.resumen.revision, null);
  assert.ok(d.docentes.every((x) => x.revision === null));
  const t = Object.values(textosLibro((await off(`/admin/informes/exportar?formato=xlsx&nivel=institucional`, tok.admin, { binario: true })).buf)).join("\n");
  assert.ok(!/preliminar/i.test(t), "sin columnas de revisión preliminar en el Excel");
});

test("28 · preaprobación activa: desglose preliminar / definitiva en consolidado, filas y Excel", { skip: skipFlujo }, async () => {
  const d = (await on(`/admin/informes`, tok.admin)).data;
  assert.equal(d.contexto.flujo_preaprobacion, true);
  assert.ok(d.resumen.revision && "pendientes_revision_preliminar" in d.resumen.revision);
  assert.ok(d.docentes.every((x) => x.revision && "pendientes_revision_definitiva" in x.revision));
  const t = Object.values(textosLibro((await on(`/admin/informes/exportar?formato=xlsx&nivel=institucional`, tok.admin, { binario: true })).buf)).join("\n");
  assert.match(t, /preliminar/i);
});

test("30 · compatibilidad: /admin/docentes/:id/desempeno conserva su contrato y solo añade el bloque «docente»", { skip }, async () => {
  const yo = await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1);
  const adm = await off(`/admin/docentes/${ctx.u.d1.id}/desempeno`, tok.admin);
  const extra = Object.keys(adm.data).filter((k) => !(k in yo.data));
  assert.deepEqual(extra, ["docente"]);
  assert.equal((await off(`/docente/${ctx.u.d1.id}/desempeno`, tok.d1)).status, 200);
});

test("35 · ningún envío automático: consultar y exportar no encola correos", { skip }, async () => {
  await off(`/admin/informes`, tok.admin);
  await off(`/admin/informes/exportar?formato=pdf&nivel=institucional`, tok.admin, { binario: true });
  assert.equal(await correosEnCola(), ctx.correos0);
});
