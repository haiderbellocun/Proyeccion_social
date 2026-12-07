// PRUEBAS PÚBLICAS del piloto: agrega a proysocial_piloto los CUATRO perfiles administrativos nuevos y las asignaciones sintéticas que
// necesitan las seis mejoras. Conserva TODO lo existente: nunca borra, nunca cambia correos, roles ni grupos de los cinco perfiles originales.
//
//   cd backend
//   set PILOTO_PRUEBAS_SEED=1
//   node scripts/piloto-pruebas-seed.js --confirmar-base=proysocial_piloto --simular            (ensayo: hace todo y REVIERTE; muestra efectos)
//   node scripts/piloto-pruebas-seed.js --confirmar-base=proysocial_piloto [opciones]            (aplica, en UNA transacción)
//
// Opciones (cada una es una decisión explícita; sin ellas el semestre no se toca):
//   --activar-semestre=2026B                 activa ese semestre EXISTENTE (los demás quedan inactivos, no se borran)
//   --extender-semestre-hasta=AAAA-MM-DD     amplía la fecha de fin del semestre activo y recalcula su número de semanas (solo ampliar)
//   --asignar-grupo-laura=<grupo_id>         asigna un grupo del semestre activo a Laura Gómez SOLO si hoy no tiene ninguno (servicio de la
//                                            aplicación: valida tipo y semestre y deja historial con motivo). Sin esta opción Laura no cambia.
//
// Qué hace (idempotente):
//   1. Perfiles: Coordinación Prueba (coordinacion), Gestor Prueba (gestor), Analista Prueba (analista) y Auxiliar Prueba (pasante,
//      provisional), con correo @proysocial.local y sin Google. Si alguno existe con otro rol, se detiene sin tocarlo.
//   2. Documento de identidad FICTICIO (prefijo 00999) para los cuatro docentes que no tengan uno.
//   3. Responsables en el semestre activo (si no ha terminado): gestor → Andrés y Laura; analista → Andrés y Carlos; pasante → Carlos.
//      María queda sin analista (permite probar el filtro «sin analista»). Una asignación vigente distinta NO se reemplaza.
//   Todo queda en auditoria_eventos con el administrador sintético como autor.
//
// Guardas: PILOTO_PRUEBAS_SEED=1; base EXACTAMENTE proysocial_piloto y --confirmar-base igual; migraciones fase28, fase29 y fase30 aplicadas;
// la base solo puede contener usuarios @proysocial.local sin Google vinculado y deben existir los cinco perfiles originales. Al final compara
// el número de filas de cada tabla: si alguna DISMINUYÓ, revierte todo.
import { pool } from "../src/db.js";
import { hoyBogota } from "../src/services/matrizService.js";
import { cambiarGrupoTx } from "../src/services/asignacionDocenteService.js";

const BASE = "proysocial_piloto";
const DOMINIO = "@proysocial.local";
const MOTIVO = "Datos sintéticos del entorno de pruebas públicas (observaciones del piloto)";
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const simular = process.argv.includes("--simular");

const ORIGINALES = {
  admin: "admin@proysocial.local",
  maria: "maria.rodriguez@proysocial.local",
  carlos: "carlos.mendoza@proysocial.local",
  andres: "andres.torres@proysocial.local",
  laura: "laura.gomez@proysocial.local",
};
const NUEVOS = [
  { k: "coordinacion", correo: "coordinacion@proysocial.local", nombre: "Coordinación", apellido: "Prueba", rol: "coordinacion" },
  { k: "gestor", correo: "gestor@proysocial.local", nombre: "Gestor", apellido: "Prueba", rol: "gestor" },
  { k: "analista", correo: "analista@proysocial.local", nombre: "Analista", apellido: "Prueba", rol: "analista" },
  // «Auxiliar» no es un rol independiente: es un pasante provisional.
  { k: "auxiliar", correo: "auxiliar@proysocial.local", nombre: "Auxiliar", apellido: "Prueba", rol: "pasante" },
];
const DOCUMENTOS = { andres: ["CC", "0099900101"], carlos: ["CC", "0099900102"], laura: ["CE", "0099900103"], maria: ["PA", "00999TST104"] };
const RESPONSABLES = [
  ["andres", "gestor", "gestor"],
  ["laura", "gestor", "gestor"],
  ["andres", "analista", "analista"],
  ["carlos", "analista", "analista"],
  ["carlos", "pasante", "auxiliar"],
];

function fallar(msg) {
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
  throw new Error(msg);
}

async function conteos(c) {
  const tablas = (await c.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.tablename);
  const out = {};
  for (const t of tablas) out[t] = (await c.query(`SELECT COUNT(*)::int AS n FROM "${t}"`)).rows[0].n;
  return out;
}

/** Lo que ve cada docente original: grupo vigente, semestre del grupo vs. activo, iniciativas y entregables. */
async function visibilidad(c) {
  return (await c.query(
    `SELECT u.correo, u.grupo_matriz_id AS grupo, g.semestre AS semestre_grupo,
            (SELECT codigo FROM semestres WHERE activo) AS semestre_activo,
            (SELECT COUNT(*)::int FROM proyectos p WHERE p.docente_responsable_id = u.id) AS iniciativas,
            (SELECT COUNT(*)::int FROM proyecto_entregables e WHERE e.docente_id = u.id) AS entregables,
            (SELECT COUNT(*)::int FROM docente_grupo_matriz h WHERE h.docente_id = u.id) AS historial_grupos
       FROM usuarios u LEFT JOIN grupos_matriz g ON g.id = u.grupo_matriz_id
      WHERE u.rol = 'docente' AND LOWER(u.correo) = ANY($1::text[]) ORDER BY u.id`,
    [Object.values(ORIGINALES)]
  )).rows;
}

async function main() {
  if (process.env.PILOTO_PRUEBAS_SEED !== "1") fallar("Define PILOTO_PRUEBAS_SEED=1 para confirmar la siembra del entorno de pruebas públicas.");
  const c = await pool.connect();
  try {
    const db = (await c.query("SELECT current_database() AS d")).rows[0].d;
    if (db !== BASE) fallar(`La base conectada es «${db}»; este script solo opera sobre ${BASE}.`);
    if (arg("confirmar-base") !== db) fallar(`Confirma la base con --confirmar-base=${db}`);
    const aplicadas = new Set((await c.query(`SELECT nombre FROM schema_migrations`)).rows.map((r) => r.nombre));
    for (const m of ["fase28_docente_grupo_matriz.sql", "fase29_roles_responsables.sql", "fase30_documento_identidad.sql"]) {
      if (!aplicadas.has(m)) fallar(`Falta la migración ${m}. Aplícala antes (ver docs/ACTUALIZACION_PILOTO_NUEVE_PERFILES.md).`);
    }
    const ajenos = (await c.query(
      `SELECT COUNT(*)::int AS n FROM usuarios WHERE RIGHT(LOWER(correo), $1) <> $2 OR google_sub IS NOT NULL`, [DOMINIO.length, DOMINIO]
    )).rows[0].n;
    if (ajenos > 0) fallar(`La base contiene ${ajenos} usuario(s) que no son sintéticos (${DOMINIO} sin Google). No se continúa.`);
    const U = {};
    for (const [k, correo] of Object.entries(ORIGINALES)) {
      const u = (await c.query(`SELECT id, rol, estado FROM usuarios WHERE LOWER(correo) = $1`, [correo])).rows[0];
      if (!u) fallar(`No existe el perfil original ${correo}: la base no es la esperada.`);
      U[k] = u;
    }
    if (U.admin.rol !== "admin") fallar("admin@proysocial.local no tiene rol admin.");

    const antes = await conteos(c);
    const visAntes = await visibilidad(c);
    console.log(`Base ${db} · ${simular ? "SIMULACIÓN (se revierte al final)" : "APLICACIÓN"} · hoy ${hoyBogota()}`);
    console.log("Semestres antes:");
    console.table((await c.query(`SELECT codigo, fecha_inicio::text AS inicio, fecha_fin::text AS fin, numero_semanas AS semanas, activo FROM semestres ORDER BY fecha_inicio, codigo`)).rows);
    console.log("Docentes originales antes:");
    console.table(visAntes);

    await c.query("BEGIN");
    // ── Semestre (solo con decisión explícita) ──
    const activar = arg("activar-semestre")?.toUpperCase();
    if (activar) {
      const s = (await c.query(`SELECT codigo, activo FROM semestres WHERE codigo = $1`, [activar])).rows[0];
      if (!s) fallar(`El semestre ${activar} no existe (no se crean semestres desde este script).`);
      if (!s.activo) {
        const previo = (await c.query(`SELECT codigo FROM semestres WHERE activo`)).rows.map((r) => r.codigo);
        await c.query(`UPDATE semestres SET activo = FALSE WHERE activo`);
        await c.query(`UPDATE semestres SET activo = TRUE WHERE codigo = $1`, [activar]);
        await c.query(
          `INSERT INTO auditoria_eventos (actor_id, accion, entidad, entidad_id, detalle) VALUES ($1, 'semestre.activado', 'semestre', $2, $3)`,
          [U.admin.id, activar, JSON.stringify({ anterior: previo, motivo: MOTIVO })]
        );
        console.log(`Semestre activo: ${previo.join(", ") || "(ninguno)"} → ${activar} (los demás se conservan inactivos).`);
      } else console.log(`El semestre ${activar} ya estaba activo.`);
    }
    const hasta = arg("extender-semestre-hasta");
    if (hasta) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(hasta)) fallar("--extender-semestre-hasta debe tener el formato AAAA-MM-DD");
      const s = (await c.query(`SELECT codigo, fecha_inicio::text AS ini, fecha_fin::text AS fin, numero_semanas FROM semestres WHERE activo`)).rows[0];
      if (!s) fallar("No hay semestre activo que extender.");
      if (hasta <= s.fin) fallar(`La nueva fecha (${hasta}) debe ser posterior al fin actual de ${s.codigo} (${s.fin}); este script solo amplía.`);
      const semanas = Math.ceil((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${s.ini}T00:00:00Z`)) / 86400000 / 7 + 1 / 7);
      await c.query(`UPDATE semestres SET fecha_fin = $2::date, numero_semanas = $3 WHERE codigo = $1`, [s.codigo, hasta, semanas]);
      await c.query(
        `INSERT INTO auditoria_eventos (actor_id, accion, entidad, entidad_id, detalle) VALUES ($1, 'semestre.extendido', 'semestre', $2, $3)`,
        [U.admin.id, s.codigo, JSON.stringify({ fin_anterior: s.fin, semanas_anteriores: s.numero_semanas, fin: hasta, semanas, motivo: MOTIVO })]
      );
      console.log(`Semestre ${s.codigo}: fin ${s.fin} → ${hasta}; semanas ${s.numero_semanas} → ${semanas}.`);
    }
    const activo = (await c.query(`SELECT codigo, fecha_fin::text AS fin FROM semestres WHERE activo`)).rows[0];
    if (!activo) fallar("No hay semestre activo. Indica --activar-semestre=<código>.");

    // ── Grupo para Laura (opcional y explícito; nunca reasigna: solo si no tiene grupo) ──
    const grupoLaura = arg("asignar-grupo-laura");
    if (grupoLaura) {
      const l = (await c.query(`SELECT grupo_matriz_id FROM usuarios WHERE id = $1`, [U.laura.id])).rows[0];
      if (l.grupo_matriz_id != null) console.log(`Laura ya tiene el grupo ${l.grupo_matriz_id}: no se modifica.`);
      else {
        await cambiarGrupoTx(c, { docenteId: U.laura.id, grupoId: Number(grupoLaura), actorId: U.admin.id, motivo: MOTIVO });
        console.log(`Laura Gómez: sin grupo → grupo ${grupoLaura} (${activo.codigo}), con historial.`);
      }
    }

    // ── Cuatro perfiles nuevos ──
    for (const n of NUEVOS) {
      const ex = (await c.query(`SELECT id, rol, estado FROM usuarios WHERE LOWER(correo) = $1`, [n.correo])).rows[0];
      if (ex) {
        if (ex.rol !== n.rol) fallar(`${n.correo} ya existe con rol ${ex.rol} (se esperaba ${n.rol}); no se modifica.`);
        if (ex.estado !== "activo") fallar(`${n.correo} existe pero está ${ex.estado}; revísalo manualmente.`);
        U[n.k] = ex;
        console.log(`Perfil existente: ${n.nombre} ${n.apellido} (${n.rol}).`);
        continue;
      }
      U[n.k] = (await c.query(
        `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, $2, $3, $4, 'activo') RETURNING id, rol, estado`,
        [n.nombre, n.apellido, n.correo, n.rol]
      )).rows[0];
      await c.query(
        `INSERT INTO auditoria_eventos (actor_id, accion, entidad, entidad_id, detalle) VALUES ($1, 'usuario.creado', 'usuario', $2, $3)`,
        [U.admin.id, String(U[n.k].id), JSON.stringify({ rol: n.rol, motivo: MOTIVO })]
      );
      console.log(`Perfil creado: ${n.nombre} ${n.apellido} (${n.rol}).`);
    }

    // ── Documentos ficticios ──
    for (const [k, [tipo, numero]] of Object.entries(DOCUMENTOS)) {
      const r = await c.query(
        `UPDATE usuarios SET tipo_documento = $2, numero_documento = $3 WHERE id = $1 AND numero_documento IS NULL`, [U[k].id, tipo, numero]
      );
      if (r.rowCount) {
        await c.query(
          `INSERT INTO auditoria_eventos (actor_id, accion, entidad, entidad_id, detalle) VALUES ($1, 'usuario.documento_actualizado', 'usuario', $2, $3)`,
          [U.admin.id, String(U[k].id), JSON.stringify({ tipo, ficticio: true })]
        );
        console.log(`Documento ficticio para ${ORIGINALES[k]} (${tipo}).`);
      }
    }

    // ── Responsables del semestre activo ──
    if (activo.fin < hoyBogota()) {
      console.warn(`⚠ El semestre activo ${activo.codigo} terminó el ${activo.fin}: la aplicación no admite asignar responsables en un semestre cerrado.`
        + " No se crean asignaciones. Usa --extender-semestre-hasta o activa un semestre vigente.");
    } else {
      for (const [doc, tipo, resp] of RESPONSABLES) {
        const vig = (await c.query(
          `SELECT responsable_id FROM docente_responsables WHERE docente_id = $1 AND semestre = $2 AND tipo = $3 AND vigente`, [U[doc].id, activo.codigo, tipo]
        )).rows[0];
        if (vig) {
          console.log(`${ORIGINALES[doc]} ya tiene ${tipo} en ${activo.codigo}${Number(vig.responsable_id) === Number(U[resp].id) ? "" : " (otro responsable: se conserva)"}.`);
          continue;
        }
        await c.query(
          `INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, asignado_por, motivo) VALUES ($1, $2, $3, $4, $5, $6)`,
          [U[doc].id, U[resp].id, tipo, activo.codigo, U.admin.id, MOTIVO]
        );
        await c.query(
          `INSERT INTO auditoria_eventos (actor_id, accion, entidad, entidad_id, detalle) VALUES ($1, 'responsable.asignado', 'docente', $2, $3)`,
          [U.admin.id, String(U[doc].id), JSON.stringify({ tipo, semestre: activo.codigo, de: null, a: Number(U[resp].id), motivo: MOTIVO })]
        );
        console.log(`Responsable: ${ORIGINALES[doc]} → ${tipo} ${NUEVOS.find((n) => n.k === resp).correo} (${activo.codigo}).`);
      }
    }

    // ── Verificación: ninguna tabla pierde filas; los docentes originales conservan iniciativas, entregables e historial ──
    const despues = await conteos(c);
    const menos = Object.keys(antes).filter((t) => (despues[t] ?? 0) < antes[t]);
    if (menos.length) fallar(`Alguna tabla perdió filas (${menos.join(", ")}): se revierte todo.`);
    const visDespues = await visibilidad(c);
    for (const a of visAntes) {
      const d = visDespues.find((x) => x.correo === a.correo);
      const grupoCambiaPermitido = grupoLaura && a.correo === ORIGINALES.laura && a.grupo == null;
      if (!d || (d.grupo !== a.grupo && !grupoCambiaPermitido) || d.iniciativas !== a.iniciativas || d.entregables !== a.entregables || (d.historial_grupos !== a.historial_grupos && !grupoCambiaPermitido)) {
        fallar(`Cambió la información de ${a.correo}: se revierte todo.`);
      }
    }
    console.log("Cambios por tabla:");
    console.table(Object.keys(despues).filter((t) => despues[t] !== antes[t]).map((t) => ({ tabla: t, antes: antes[t] ?? 0, despues: despues[t] })));
    console.log("Docentes originales después (grupo, iniciativas, entregables e historial idénticos):");
    console.table(visDespues);
    if (simular) {
      await c.query("ROLLBACK");
      console.log("SIMULACIÓN: todo se revirtió. Nada cambió en la base.");
    } else {
      await c.query("COMMIT");
      console.log("Siembra de pruebas públicas aplicada.");
    }
  } catch (error) {
    await c.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    c.release();
  }
}

main()
  .catch((e) => {
    if (!process.exitCode) {
      console.error(e);
      process.exitCode = 1;
    }
  })
  .finally(() => pool.end());
