// Datos SINTÉTICOS para revisar en localhost las observaciones del piloto (R1–R6). SOLO para la base aislada proysocial_test.
//
//   npm run seed:dev-test        (desde backend/)
//
// · Idempotente: reutiliza por correo, nombre o clave natural; repetirlo no duplica nada ni cambia lo ya creado.
// · No borra datos ni hace reset. Rechaza cualquier base distinta de proysocial_test, conexiones remotas y entornos Cloud.
// · Usa los SERVICIOS reales (asignación docente–grupo con historial, envío y revisión de entregables, responsables), así que el historial,
//   las evidencias y la auditoría quedan como en el uso real. Solo después ajusta las marcas de tiempo de los envíos y revisiones a su semana
//   académica (si no, todo aparecería «aprobado hoy» y el avance acumulado no tendría evolución).
// · Configuración académica de prueba: el semestre sintético 2026B (16 semanas, con HOY dentro de su semana 10) queda como activo en
//   proysocial_test. 2026A se conserva como semestre anterior (con historial de Andrés Torres y la docente Sofía Ramírez).
// · Identificadores de documento FICTICIOS (prefijo 00999… / TST…); correos @proysocial.local; ningún dato personal real.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, "..");
const TEST_DB = "proysocial_test";
const cfg = fs.existsSync(path.join(backendDir, ".env")) ? dotenv.parse(fs.readFileSync(path.join(backendDir, ".env"))) : {};
const host = String(cfg.PGHOST || "localhost").toLowerCase();
const fallar = (m) => { console.error(`seed:dev-test rechazado: ${m}`); process.exit(1); };
if (!["localhost", "127.0.0.1", "::1"].includes(host)) fallar("PGHOST no es local.");
if (cfg.DATABASE_URL || process.env.DATABASE_URL || process.env.INSTANCE_CONNECTION_NAME || process.env.K_SERVICE) fallar("conexión remota o entorno Cloud.");
if (process.env.PGDATABASE && process.env.PGDATABASE !== TEST_DB) fallar(`PGDATABASE=${process.env.PGDATABASE}; este seed solo escribe en ${TEST_DB}.`);
Object.assign(process.env, {
  PGHOST: host, PGPORT: String(cfg.PGPORT || "5432"), PGUSER: String(cfg.PGUSER || "postgres"), PGPASSWORD: cfg.PGPASSWORD ?? "",
  PGDATABASE: TEST_DB, DATABASE_URL: "", INSTANCE_CONNECTION_NAME: "", EMAIL_ENABLED: "false", SMTP_HOST: "",
});

const { pool } = await import("../src/db.js");
const { hoyBogota, sumarDias, mesDeFecha } = await import("../src/services/matrizService.js");
const { cambiarGrupo, transicionarSemestre } = await import("../src/services/asignacionDocenteService.js");
const { registrarDesdeMatriz, aplicarRevisionAdmin } = await import("../src/services/entregableWorkflowService.js");
const { asignarResponsable } = await import("../src/services/responsablesService.js");

const q = async (sql, p = []) => (await pool.query(sql, p)).rows;
const uno = async (sql, p = []) => (await q(sql, p))[0] ?? null;
if ((await uno("SELECT current_database() AS d")).d !== TEST_DB) fallar("la base conectada no es proysocial_test.");
const fases = (await q(`SELECT nombre FROM schema_migrations WHERE nombre IN ('fase28_docente_grupo_matriz.sql','fase29_roles_responsables.sql','fase30_documento_identidad.sql')`)).length;
if (fases !== 3) fallar("faltan fase28/fase29/fase30 en proysocial_test (npm run test:db:setup).");

const log = [];
const nota = (m) => { log.push(m); console.log(`· ${m}`); };

// ───────── Catálogo ─────────
async function escuela(nombre, codigo) {
  return (await uno(`SELECT id FROM escuelas WHERE nombre = $1`, [nombre]))?.id
    ?? (await uno(`INSERT INTO escuelas (nombre, codigo) VALUES ($1, $2) RETURNING id`, [nombre, codigo])).id;
}
async function programa(nombre, codigo, escuelaId) {
  return (await uno(`SELECT id FROM programas WHERE nombre = $1`, [nombre]))?.id
    ?? (await uno(`INSERT INTO programas (nombre, codigo, escuela_id) VALUES ($1, $2, $3) RETURNING id`, [nombre, codigo, escuelaId])).id;
}
const escSoc = await escuela("DEMO Escuela de Ciencias Sociales", "DEMO_ESOC");
const escIng = await escuela("DEMO Escuela de Ingeniería", "DEMO_EING");
const progTS = await programa("DEMO Trabajo Social", "DEMO_TS", escSoc);
const progDer = await programa("DEMO Derecho", "DEMO_DER", escSoc);
const progAmb = await programa("DEMO Ingeniería Ambiental", "DEMO_AMB", escIng);

// ───────── Usuarios (los cinco originales del piloto + perfiles nuevos + docentes de apoyo) ─────────
const USUARIOS = [
  { k: "admin", correo: "admin@proysocial.local", nombre: "Admin", apellido: "Sistema", rol: "admin" },
  { k: "coord", correo: "coordinacion@proysocial.local", nombre: "Coordinación", apellido: "Prueba", rol: "coordinacion" },
  { k: "gestor", correo: "gestor@proysocial.local", nombre: "Gestor", apellido: "Prueba", rol: "gestor" },
  { k: "analista", correo: "analista@proysocial.local", nombre: "Analista", apellido: "Prueba", rol: "analista" },
  // «Auxiliar» = identidad de prueba con el rol técnico pasante (equivalencia PROVISIONAL, sin permisos adicionales; D15).
  { k: "auxiliar", correo: "auxiliar@proysocial.local", nombre: "Auxiliar", apellido: "Prueba", rol: "pasante" },
  { k: "analista2", correo: "analista2@proysocial.local", nombre: "Analista", apellido: "Secundario", rol: "analista" },
  { k: "andres", correo: "andres.torres@proysocial.local", nombre: "Andrés", apellido: "Torres", rol: "docente", programa: progTS, doc: ["CC", "0099900101"] },
  { k: "carlos", correo: "carlos.mendoza@proysocial.local", nombre: "Carlos", apellido: "Mendoza", rol: "docente", programa: progAmb, doc: ["CC", "0099900102"] },
  { k: "laura", correo: "laura.gomez@proysocial.local", nombre: "Laura", apellido: "Gómez", rol: "docente", programa: progDer, doc: ["CE", "TSTCE0103"] },
  { k: "maria", correo: "maria.rodriguez@proysocial.local", nombre: "María", apellido: "Rodríguez", rol: "docente", programa: progTS, doc: ["PA", "TSTPA0104"] },
  { k: "jorge", correo: "jorge.perez@proysocial.local", nombre: "Jorge", apellido: "Pérez", rol: "docente", programa: progAmb, doc: ["CC", "0099900105"] },
  { k: "sofia", correo: "sofia.ramirez@proysocial.local", nombre: "Sofía", apellido: "Ramírez", rol: "docente", programa: progDer, doc: ["PPT", "TSTPPT0106"] },
];
const U = {};
for (const u of USUARIOS) {
  let fila = await uno(`SELECT id, nombre, apellido, correo, rol FROM usuarios WHERE LOWER(correo) = $1`, [u.correo]);
  if (!fila) {
    fila = await uno(
      `INSERT INTO usuarios (nombre, apellido, correo, rol, programa_id, estado, tipo_docente, regional)
       VALUES ($1, $2, $3, $4, $5, 'activo', $6, $7) RETURNING id, nombre, apellido, correo, rol`,
      [u.nombre, u.apellido, u.correo, u.rol, u.programa ?? null, u.rol === "docente" ? "ANTIGUO" : null, u.rol === "docente" ? "Bogotá" : null]
    );
    nota(`usuario creado: ${u.nombre} ${u.apellido} <${u.correo}> (${u.rol})`);
  } else if (fila.rol !== u.rol) {
    nota(`AVISO: ${u.correo} ya existe con rol ${fila.rol}; se reutiliza sin cambiar su rol.`);
  }
  U[u.k] = { ...fila, id: Number(fila.id) };
  if (u.doc) await q(`UPDATE usuarios SET tipo_documento = $2, numero_documento = $3 WHERE id = $1 AND numero_documento IS NULL`, [fila.id, u.doc[0], u.doc[1]]);
}

// ───────── Semestres ─────────
const hoy = hoyBogota();
const lunes = (iso) => { const d = new Date(`${iso}T12:00:00Z`); return sumarDias(iso, -((d.getUTCDay() + 6) % 7)); };
let s26b = await uno(`SELECT codigo, fecha_inicio::text AS i FROM semestres WHERE codigo = '2026B'`);
if (!s26b) {
  const ini = sumarDias(lunes(hoy), -9 * 7); // hoy cae en la semana 10 de 16
  await q(`INSERT INTO semestres (codigo, fecha_inicio, fecha_fin, numero_semanas, activo) VALUES ('2026B', $1::date, $2::date, 16, FALSE)`, [ini, sumarDias(ini, 16 * 7 - 1)]);
  s26b = { codigo: "2026B", i: ini };
  nota(`semestre sintético 2026B creado (${ini} → ${sumarDias(ini, 16 * 7 - 1)})`);
}
const s26a = await uno(`SELECT codigo, fecha_inicio::text AS i FROM semestres WHERE codigo = '2026A'`);
if (!s26a) fallar("no existe 2026A (semilla de fase13).");
// Dos pasos: el índice único parcial de «un solo activo» se comprueba fila a fila.
const activar = async (codigo) => {
  await q(`UPDATE semestres SET activo = FALSE WHERE activo AND codigo <> $1`, [codigo]);
  await q(`UPDATE semestres SET activo = TRUE WHERE codigo = $1 AND NOT activo`, [codigo]);
};

// ───────── Grupos, plantillas e iniciativas ─────────
async function grupo(nombre, semestre) {
  return Number((await uno(`SELECT id FROM grupos_matriz WHERE nombre = $1 AND semestre = $2`, [nombre, semestre]))?.id
    ?? (await uno(
      `INSERT INTO grupos_matriz (nombre, descripcion, tipo_docente, horas_totales, num_proyectos, num_actividades, num_convenios_nuevos, num_convenios_dinamizados, activo, semestre)
       VALUES ($1, 'Grupo sintético para la revisión local', 'ANTIGUO', 48, 1, 1, 0, 0, true, $2) RETURNING id`, [nombre, semestre]
    )).id);
}
const ENTREGABLES = [
  [1, "Proyecto", "Plan de trabajo del semestre"], [2, "Actividad 1", "Caracterización de la comunidad"], [3, "Proyecto", "Acta de concertación con aliados"],
  [4, "Actividad 1", "Convocatoria y lista de asistentes"], [5, "Proyecto", "Informe de avance 1"], [6, "Actividad 1", "Registro fotográfico de la jornada"],
  [7, "Proyecto", "Encuesta de percepción aplicada"], [8, "Actividad 1", "Memorias del taller"], [9, "Proyecto", "Informe de avance 2"],
  [10, "Actividad 1", "Sistematización de la actividad"], [12, "Proyecto", "Socialización de resultados"], [14, "Proyecto", "Informe final y cierre"],
];
async function plantillas(grupoId, inicio, semanas = ENTREGABLES) {
  const ids = {};
  for (const [w, cat, texto] of semanas) {
    const fila = await uno(`SELECT id FROM plantilla_entregables WHERE grupo_id = $1 AND numero = $2`, [grupoId, w]);
    ids[w] = Number(fila?.id ?? (await uno(
      `INSERT INTO plantilla_entregables (grupo_id, numero, categoria, fase, mes, semana_numero, entregable, descripcion_evidencia, horas, dias_inicio_desde_feb, dias_fin_desde_feb)
       VALUES ($1, $2, $3, $3, $4, $2, $5, 'Enlace a la carpeta de Drive con el soporte', 3, $6, $7) RETURNING id`,
      [grupoId, w, cat, mesDeFecha(sumarDias(inicio, (w - 1) * 7)), texto, (w - 1) * 7, (w - 1) * 7 + 4]
    )).id);
  }
  return ids;
}
async function iniciativa(titulo, tipo, responsable, inicio, { programaId = null, colaboradores = [], estado = "en_ejecucion" } = {}) {
  let id = (await uno(`SELECT id FROM proyectos WHERE titulo = $1`, [titulo]))?.id;
  if (!id) {
    id = (await uno(
      `INSERT INTO proyectos (titulo, descripcion, programa_id, docente_responsable_id, tipo, estado, fecha_inicio, semanas)
       VALUES ($1, 'Iniciativa sintética para la revisión local', $2, $3, $4, $5, $6::date, 16) RETURNING id`,
      [titulo, programaId, responsable, tipo, estado, inicio]
    )).id;
    for (let n = 1; n <= 16; n += 1) {
      await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) VALUES ($1, $2, $3::date, $4::date)`, [id, n, sumarDias(inicio, (n - 1) * 7), sumarDias(inicio, (n - 1) * 7 + 6)]);
    }
  }
  for (const c of colaboradores) await q(`INSERT INTO proyecto_docentes (proyecto_id, docente_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, c]);
  return Number(id);
}

// Envío / revisión con los servicios reales y fechas de su semana. estados: E enviado · A aprobado · O observado · B borrador.
async function reportar(docente, plantillaId, proyectoId, estado, inicio, semana) {
  const ya = await uno(`SELECT id FROM proyecto_entregables WHERE plantilla_id = $1 AND docente_id = $2`, [plantillaId, docente.id]);
  if (ya) return false;
  const url = [`https://drive.google.com/file/d/DEMO-${docente.id}-${plantillaId}/view`];
  const r = await registrarDesdeMatriz(pool, { docenteId: docente.id, actorId: docente.id, plantillaId, completado: estado !== "B", proyectoId, datos: { url_evidencia: url, descripcion_reporte: `Reporte sintético de la semana ${semana}` } });
  if (estado === "A") await aplicarRevisionAdmin(pool, { entregableId: r.entregable_id, estadoNuevo: "aprobado", actorId: U.admin.id });
  if (estado === "O") await aplicarRevisionAdmin(pool, { entregableId: r.entregable_id, estadoNuevo: "observado", comentario: "Falta el listado de asistencia firmado.", actorId: U.admin.id });
  const envio = `${sumarDias(inicio, (semana - 1) * 7 + 3)}T15:00:00Z`;
  const revision = `${sumarDias(inicio, (semana - 1) * 7 + 5)}T16:00:00Z`;
  const tope = (iso) => (iso.slice(0, 10) > hoy ? `${hoy}T12:00:00Z` : iso);
  await q(
    `UPDATE proyecto_entregables SET
       fecha_primer_envio = CASE WHEN fecha_primer_envio IS NULL THEN NULL ELSE $2::timestamptz END,
       fecha_cargue_evidencia = CASE WHEN fecha_cargue_evidencia IS NULL THEN NULL ELSE $2::timestamptz END,
       revisado_en = CASE WHEN revisado_en IS NULL THEN NULL ELSE $3::timestamptz END,
       aprobado_en = CASE WHEN aprobado_en IS NULL THEN NULL ELSE $3::timestamptz END
     WHERE id = $1`, [r.entregable_id, tope(envio), tope(revision)]
  );
  await q(`UPDATE entregable_eventos SET creado_en = CASE WHEN estado_nuevo IN ('aprobado','observado') THEN $3::timestamptz ELSE $2::timestamptz END WHERE entregable_id = $1`, [r.entregable_id, tope(envio), tope(revision)]);
  return true;
}
async function reportes(docente, tpl, plan, ini, proyectoDe) {
  let n = 0;
  for (const [w, estado] of Object.entries(plan)) if (await reportar(docente, tpl[w], proyectoDe(Number(w)), estado, ini, Number(w))) n += 1;
  return n;
}

const historiaAndres = (await uno(`SELECT COUNT(*)::int n FROM docente_grupo_matriz WHERE docente_id = $1`, [U.andres.id])).n;

// ───────── Semestre anterior 2026A: historial real de Andrés y docente que permanece en 2026A ─────────
if (historiaAndres === 0) {
  await activar("2026A"); // temporal: las asignaciones ordinarias solo se admiten en el semestre activo (regla B1)
  const g26a = await grupo("DEMO Grupo Proyección · 2026A", "2026A");
  const tA = await plantillas(g26a, s26a.i, [[2, "Proyecto", "Plan de trabajo 2026A"], [5, "Proyecto", "Informe de avance 2026A"], [8, "Proyecto", "Informe final 2026A"]]);
  const pA = await iniciativa("DEMO Huertas comunitarias · fase I (2026A)", "proyecto", U.andres.id, s26a.i, { programaId: progTS });
  const pS = await iniciativa("DEMO Biblioteca itinerante (2026A)", "proyecto", U.sofia.id, s26a.i, { programaId: progDer });
  for (const d of [U.andres, U.sofia]) await cambiarGrupo(pool, { docenteId: d.id, grupoId: g26a, actorId: U.admin.id, motivo: "Asignación del semestre 2026A (datos sintéticos)" });
  await reportes(U.andres, tA, { 2: "A", 5: "A", 8: "A" }, s26a.i, () => pA);
  await reportes(U.sofia, tA, { 2: "A", 5: "E" }, s26a.i, () => pS);
  nota("2026A: historial de Andrés Torres (3 aprobados) y Sofía Ramírez (permanece en 2026A)");
}

// ───────── Semestre vigente 2026B ─────────
await activar("2026B");
const ini = s26b.i;
const gA = await grupo("DEMO Grupo Proyección A · 2026B", "2026B");
const gB = await grupo("DEMO Grupo Proyección B · 2026B", "2026B");
const tGA = await plantillas(gA, ini);
const tGB = await plantillas(gB, ini);
const P = {
  andresP: await iniciativa("DEMO Huertas comunitarias en Kennedy", "proyecto", U.andres.id, ini, { programaId: progTS, colaboradores: [U.carlos.id] }),
  andresA: await iniciativa("DEMO Taller de alfabetización digital", "actividad", U.andres.id, ini, { programaId: progTS }),
  carlosP: await iniciativa("DEMO Brigadas de salud ambiental escolar", "proyecto", U.carlos.id, ini, { programaId: progAmb }),
  carlosA: await iniciativa("DEMO Feria de emprendimiento verde", "actividad", U.carlos.id, ini, { programaId: progAmb }),
  lauraP: await iniciativa("DEMO Consultorio jurídico barrial", "proyecto", U.laura.id, ini, { programaId: progDer, colaboradores: [U.maria.id] }),
  lauraA: await iniciativa("DEMO Jornada de conciliación comunitaria", "actividad", U.laura.id, ini, { programaId: progDer }),
  mariaP: await iniciativa("DEMO Escuela de liderazgo juvenil", "proyecto", U.maria.id, ini, { programaId: progTS }),
  mariaA: await iniciativa("DEMO Cine foro comunitario", "actividad", U.maria.id, ini, { programaId: progTS }),
  jorgeP: await iniciativa("DEMO Sendero ecológico escolar", "proyecto", U.jorge.id, ini, { programaId: progAmb }),
  jorgeA: await iniciativa("DEMO Taller de reciclaje", "actividad", U.jorge.id, ini, { programaId: progAmb }),
};
await iniciativa("DEMO Convenio con la Alcaldía local (cerrado)", "convenio", U.maria.id, sumarDias(ini, -200), { programaId: progTS, estado: "finalizado" });

// Andrés pasa de 2026A a 2026B por el procedimiento explícito de transición (conserva su historial); los demás se asignan en 2026B.
const enGrupo = async (d) => Number((await uno(`SELECT grupo_matriz_id FROM usuarios WHERE id = $1`, [d.id])).grupo_matriz_id ?? 0);
if ((await enGrupo(U.andres)) !== gA) await transicionarSemestre(pool, { semestre: "2026B", asignaciones: [{ docente_id: U.andres.id, grupo_id: gA }], actorId: U.admin.id, motivo: "Transición al semestre 2026B (datos sintéticos)" });
for (const [d, g] of [[U.carlos, gA], [U.laura, gB], [U.maria, gB], [U.jorge, gB]]) {
  if ((await enGrupo(d)) !== g) await cambiarGrupo(pool, { docenteId: d.id, grupoId: g, actorId: U.admin.id, motivo: "Asignación del semestre 2026B (datos sintéticos)" });
}
const ESPAR = (w) => w % 2 === 0; // semanas pares = «Actividad 1»
const por = (p, a) => (w) => (ESPAR(w) && w !== 12 && w !== 14 ? a : p);
let creados = 0;
creados += await reportes(U.andres, tGA, { 1: "A", 2: "A", 3: "A", 4: "A", 5: "A", 6: "A", 7: "A", 8: "E", 9: "E", 10: "B" }, ini, por(P.andresP, P.andresA));
creados += await reportes(U.carlos, tGA, { 1: "A", 2: "A", 3: "O", 4: "E" }, ini, por(P.carlosP, P.carlosA));
creados += await reportes(U.laura, tGB, { 1: "A", 2: "A", 3: "A", 4: "A", 5: "A", 6: "O", 7: "E", 8: "B" }, ini, por(P.lauraP, P.lauraA));
creados += await reportes(U.maria, tGB, { 1: "A", 2: "A", 3: "A", 4: "A", 5: "A", 6: "A", 7: "A", 8: "A", 9: "E", 10: "E" }, ini, por(P.mariaP, P.mariaA));
creados += await reportes(U.jorge, tGB, { 1: "A", 2: "A", 3: "A", 4: "E", 5: "E", 6: "E" }, ini, por(P.jorgeP, P.jorgeA));
if (creados) nota(`2026B: ${creados} reportes creados (aprobados, enviados, observados y borradores; el resto queda pendiente o vencido)`);

// ───────── Responsables administrativos (fase29), asignados por coordinación ─────────
const asignar = (d, tipo, r, motivo = "Distribución inicial del semestre 2026B") =>
  asignarResponsable(pool, { docenteId: d.id, tipo, responsableId: r.id, semestre: "2026B", motivo, actorId: U.coord.id });
const yaJorge = await uno(`SELECT 1 FROM docente_responsables WHERE docente_id = $1 AND semestre = '2026B' AND tipo = 'analista'`, [U.jorge.id]);
if (!yaJorge) {
  // Historial visible: Jorge empieza con el analista principal y luego se redistribuye.
  await asignar(U.jorge, "analista", U.analista);
  await asignar(U.jorge, "analista", U.analista2, "Redistribución de carga entre analistas");
}
for (const [d, tipo, r] of [
  [U.andres, "analista", U.analista], [U.carlos, "analista", U.analista], [U.laura, "analista", U.analista2], [U.maria, "analista", U.analista2],
  [U.andres, "gestor", U.gestor], [U.laura, "gestor", U.gestor], [U.jorge, "gestor", U.gestor], [U.carlos, "pasante", U.auxiliar],
]) await asignar(d, tipo, r);

// ───────── Resumen ─────────
const resumen = await q(
  `SELECT u.correo, u.rol, g.nombre AS grupo, g.semestre,
          (SELECT string_agg(dr.tipo || ':' || r.nombre || ' ' || r.apellido, ', ' ORDER BY dr.tipo) FROM docente_responsables dr JOIN usuarios r ON r.id = dr.responsable_id WHERE dr.docente_id = u.id AND dr.vigente AND dr.semestre = '2026B') AS responsables
   FROM usuarios u LEFT JOIN grupos_matriz g ON g.id = u.grupo_matriz_id WHERE LOWER(u.correo) = ANY($1::text[]) ORDER BY u.id`,
  [USUARIOS.map((u) => u.correo)]
);
console.table(resumen);
console.log(`Semestre activo: ${(await uno(`SELECT codigo FROM semestres WHERE activo`)).codigo} · hoy ${hoy}. Listo: npm run dev:test`);
await pool.end();
