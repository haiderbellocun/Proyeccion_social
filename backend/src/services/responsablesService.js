// Responsables administrativos de los docentes (observaciones del piloto, R2 · R5).
//
// Relación ADMINISTRATIVA docente → analista / gestor / pasante por semestre (tabla docente_responsables, fase29). NO es la asignación
// académica a un grupo matriz: no lee ni escribe usuarios.grupo_matriz_id ni el historial docente–grupo (fase28).
//
// Reglas (propuesta conservadora, pendiente de aprobación institucional):
//   · Una relación vigente por (docente, semestre, tipo): un analista principal y, opcionalmente, un gestor y un pasante.
//   · Solo se asigna en semestres que no han terminado (activo o futuro). Un semestre cerrado conserva su historia y no se reescribe.
//   · Todo cambio efectivo exige motivo y queda con autor y fecha; la fila anterior se CIERRA (no se borra ni se modifica).
//   · El responsable debe estar activo y tener el rol del tipo; el docente, rol docente.
//   · Concurrencia: fila del docente bloqueada (FOR UPDATE) + índice único parcial; opcionalmente el cliente envía el responsable que veía
//     (`esperado_responsable_id`) y, si cambió mientras editaba, se responde 409 sin escribir.
import { ErrorNegocio, hoyBogota, toDateOnlyISO } from "./matrizService.js";
import { exigirEsquemaRoles } from "./permisos.js";
import { auditar } from "./usuariosService.js";

export const TIPOS_RESPONSABLE = ["analista", "gestor", "pasante"];
const MOTIVO_MIN = 5;
const MOTIVO_MAX = 500;

function validarMotivo(m) {
  const t = String(m ?? "").trim();
  if (t.length < MOTIVO_MIN) throw new ErrorNegocio(400, "MOTIVO_OBLIGATORIO", `Indica el motivo del cambio (mínimo ${MOTIVO_MIN} caracteres).`);
  if (t.length > MOTIVO_MAX) throw new ErrorNegocio(400, "MOTIVO_DEMASIADO_LARGO", `El motivo no puede superar ${MOTIVO_MAX} caracteres.`);
  return t;
}

const idPositivo = (v, nombre) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ErrorNegocio(400, "PARAMETRO_INVALIDO", `${nombre} no es válido.`);
  return n;
};

/** Responsables vigentes de un semestre: Map(docente_id → { analista, gestor, pasante }) con id, nombre y estado del responsable. */
export async function mapaResponsables(db, semestre) {
  const r = await db.query(
    `SELECT dr.docente_id, dr.tipo, dr.responsable_id, dr.inicio, u.nombre, u.apellido, u.estado
     FROM docente_responsables dr JOIN usuarios u ON u.id = dr.responsable_id
     WHERE dr.semestre = $1 AND dr.vigente`,
    [semestre]
  );
  const mapa = new Map();
  for (const x of r.rows) {
    const id = Number(x.docente_id);
    if (!mapa.has(id)) mapa.set(id, { analista: null, gestor: null, pasante: null });
    mapa.get(id)[x.tipo] = {
      id: Number(x.responsable_id), nombre: [x.nombre, x.apellido].filter(Boolean).join(" "), estado: x.estado, desde: x.inicio?.toISOString?.() ?? x.inicio,
    };
  }
  return mapa;
}

/** Usuarios que pueden ser responsables (por tipo), activos o con asignaciones vigentes en el semestre. */
export async function candidatos(db, semestre) {
  const r = await db.query(
    `SELECT u.id, u.nombre, u.apellido, u.rol, u.estado,
            (SELECT COUNT(*)::int FROM docente_responsables dr WHERE dr.responsable_id = u.id AND dr.semestre = $1 AND dr.vigente) AS docentes
     FROM usuarios u
     WHERE u.rol IN ('analista', 'gestor', 'pasante')
       AND (u.estado = 'activo' OR EXISTS (SELECT 1 FROM docente_responsables dr WHERE dr.responsable_id = u.id AND dr.semestre = $1 AND dr.vigente))
     ORDER BY u.rol, u.apellido, u.nombre`,
    [semestre]
  );
  return r.rows.map((x) => ({ id: Number(x.id), nombre: [x.nombre, x.apellido].filter(Boolean).join(" "), tipo: x.rol, estado: x.estado, docentes: x.docentes }));
}

/**
 * Vista de asignaciones de un semestre: docentes (con su programa, escuela y grupo vigente), sus responsables, la carga por responsable y los
 * docentes sin analista. `alcance` limita la lista a los docentes asignados al usuario (gestor/analista).
 */
export async function consultarAsignaciones(db, { semestre, alcance, hoy = hoyBogota() }) {
  await exigirEsquemaRoles(db);
  const s = (await db.query(`SELECT codigo, fecha_inicio, fecha_fin, activo FROM semestres WHERE codigo = $1`, [semestre])).rows[0];
  if (!s) throw new ErrorNegocio(404, "SEMESTRE_NO_ENCONTRADO", `El semestre ${semestre} no existe.`);
  const fin = toDateOnlyISO(s.fecha_fin);
  const inicio = toDateOnlyISO(s.fecha_inicio);
  const estadoPeriodo = fin < hoy ? "cerrado" : inicio > hoy ? "futuro" : "en_curso";
  // Población: docentes activos (se les puede asignar) y cualquier docente que tenga o haya tenido responsables en el semestre.
  const docentes = (await db.query(
    `SELECT u.id, u.nombre, u.apellido, u.correo, u.estado, u.programa_id, p.nombre AS programa, e.nombre AS escuela,
            u.grupo_matriz_id AS grupo_id, g.nombre AS grupo_nombre, g.semestre AS grupo_semestre
     FROM usuarios u
     LEFT JOIN programas p ON p.id = u.programa_id
     LEFT JOIN escuelas e ON e.id = p.escuela_id
     LEFT JOIN grupos_matriz g ON g.id = u.grupo_matriz_id
     WHERE u.rol = 'docente'
       AND (($2::boolean AND u.estado = 'activo') OR EXISTS (SELECT 1 FROM docente_responsables dr WHERE dr.docente_id = u.id AND dr.semestre = $1))
     ORDER BY u.apellido, u.nombre`,
    [semestre, estadoPeriodo !== "cerrado"]
  )).rows;
  const mapa = await mapaResponsables(db, semestre);
  const visibles = docentes.filter((d) => alcance.global || alcance.docentes.has(Number(d.id)));
  const filas = visibles.map((d) => {
    const r = mapa.get(Number(d.id)) ?? { analista: null, gestor: null, pasante: null };
    return {
      id: Number(d.id), nombre: [d.nombre, d.apellido].filter(Boolean).join(" "), correo: d.correo, estado: d.estado,
      programa: d.programa ?? null, escuela: d.escuela ?? null,
      grupo: d.grupo_id ? { id: Number(d.grupo_id), nombre: d.grupo_nombre, semestre: d.grupo_semestre, del_semestre: d.grupo_semestre === semestre } : null,
      analista: r.analista, gestor: r.gestor, pasante: r.pasante,
    };
  });
  const cand = await candidatos(db, semestre);
  const carga = cand
    .filter((c) => alcance.global || alcance.responsableId === c.id)
    .map((c) => ({ ...c, docentes: filas.filter((f) => f[c.tipo]?.id === c.id).length }));
  return {
    semestre: { codigo: s.codigo, activo: s.activo === true, estado_periodo: estadoPeriodo, fecha_inicio: inicio, fecha_fin: fin },
    admite_cambios: estadoPeriodo !== "cerrado",
    docentes: filas,
    carga,
    candidatos: alcance.global ? cand.filter((c) => c.estado === "activo") : [],
    totales: {
      docentes: filas.length,
      sin_analista: filas.filter((f) => !f.analista && f.estado === "activo").length,
      sin_gestor: filas.filter((f) => !f.gestor && f.estado === "activo").length,
      con_responsable_inactivo: filas.filter((f) => [f.analista, f.gestor, f.pasante].some((x) => x && x.estado !== "activo")).length,
    },
  };
}

/** Historial completo (vigentes y cerrados) de un docente en un semestre, del más reciente al más antiguo. */
export async function historialResponsables(db, { docenteId, semestre }) {
  await exigirEsquemaRoles(db);
  const id = idPositivo(docenteId, "docente_id");
  const r = await db.query(
    `SELECT dr.id, dr.tipo, dr.vigente, dr.inicio, dr.fin, dr.motivo, dr.motivo_cierre,
            r.id AS responsable_id, r.nombre || ' ' || r.apellido AS responsable,
            a.nombre || ' ' || a.apellido AS asignado_por, c.nombre || ' ' || c.apellido AS cerrado_por
     FROM docente_responsables dr
     JOIN usuarios r ON r.id = dr.responsable_id
     LEFT JOIN usuarios a ON a.id = dr.asignado_por
     LEFT JOIN usuarios c ON c.id = dr.cerrado_por
     WHERE dr.docente_id = $1 AND dr.semestre = $2
     ORDER BY dr.inicio DESC, dr.id DESC`,
    [id, semestre]
  );
  return r.rows.map((x) => ({
    id: String(x.id), tipo: x.tipo, vigente: x.vigente, inicio: x.inicio, fin: x.fin, motivo: x.motivo, motivo_cierre: x.motivo_cierre,
    responsable: { id: Number(x.responsable_id), nombre: x.responsable }, asignado_por: x.asignado_por, cerrado_por: x.cerrado_por,
  }));
}

/**
 * Asigna, cambia o retira (responsableId = null) el responsable de un tipo para un docente en un semestre. Idempotente: repetir la misma
 * asignación no crea filas ni eventos. Devuelve { cambio, anterior, actual }.
 */
export async function asignarResponsable(pool, { docenteId, tipo, responsableId, semestre, motivo, actorId, esperadoResponsableId }) {
  await exigirEsquemaRoles(pool);
  if (!TIPOS_RESPONSABLE.includes(tipo)) throw new ErrorNegocio(400, "TIPO_INVALIDO", `tipo debe ser ${TIPOS_RESPONSABLE.join(", ")}.`);
  const dId = idPositivo(docenteId, "docente_id");
  const rId = responsableId == null || responsableId === "" ? null : idPositivo(responsableId, "responsable_id");
  const esperado = esperadoResponsableId === undefined ? undefined : esperadoResponsableId == null || esperadoResponsableId === "" ? null : idPositivo(esperadoResponsableId, "esperado_responsable_id");
  const motivoOk = validarMotivo(motivo);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const sem = (await client.query(`SELECT codigo, fecha_fin FROM semestres WHERE codigo = $1 FOR SHARE`, [semestre])).rows[0];
    if (!sem) throw new ErrorNegocio(404, "SEMESTRE_NO_ENCONTRADO", `El semestre ${semestre} no existe.`);
    if (toDateOnlyISO(sem.fecha_fin) < hoyBogota()) {
      throw new ErrorNegocio(409, "SEMESTRE_CERRADO", `El semestre ${semestre} ya terminó: sus responsables se conservan como historial y no se modifican.`);
    }
    const doc = (await client.query(`SELECT id, rol FROM usuarios WHERE id = $1 FOR UPDATE`, [dId])).rows[0];
    if (!doc || doc.rol !== "docente") throw new ErrorNegocio(404, "DOCENTE_NO_ENCONTRADO", "Docente no encontrado.");
    if (rId != null) {
      const resp = (await client.query(`SELECT id, rol, estado FROM usuarios WHERE id = $1 FOR SHARE`, [rId])).rows[0];
      if (!resp) throw new ErrorNegocio(404, "RESPONSABLE_NO_ENCONTRADO", "Responsable no encontrado.");
      if (resp.rol !== tipo) throw new ErrorNegocio(409, "ROL_INCOMPATIBLE", `El usuario elegido no tiene el rol ${tipo}.`);
      if (resp.estado !== "activo") throw new ErrorNegocio(409, "RESPONSABLE_INACTIVO", "El responsable elegido está inactivo.");
    }
    const actual = (await client.query(
      `SELECT id, responsable_id FROM docente_responsables WHERE docente_id = $1 AND semestre = $2 AND tipo = $3 AND vigente FOR UPDATE`,
      [dId, semestre, tipo]
    )).rows[0] ?? null;
    const actualId = actual ? Number(actual.responsable_id) : null;
    if (esperado !== undefined && esperado !== actualId) {
      throw new ErrorNegocio(409, "CONFLICTO_CONCURRENTE", "La asignación cambió mientras la editabas. Revisa el responsable actual y vuelve a intentarlo.");
    }
    if (actualId === rId) {
      await client.query("COMMIT");
      return { cambio: false, anterior: actualId, actual: rId };
    }
    if (actual) {
      await client.query(
        `UPDATE docente_responsables SET vigente = FALSE, fin = NOW(), cerrado_por = $2, motivo_cierre = $3 WHERE id = $1`,
        [actual.id, actorId, motivoOk]
      );
    }
    if (rId != null) {
      await client.query(
        `INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, asignado_por, motivo) VALUES ($1, $2, $3, $4, $5, $6)`,
        [dId, rId, tipo, semestre, actorId, motivoOk]
      );
    }
    await auditar(client, {
      actorId, accion: rId == null ? "responsable.retirado" : actual ? "responsable.cambiado" : "responsable.asignado",
      entidad: "docente", entidadId: dId, detalle: { tipo, semestre, de: actualId, a: rId, motivo: motivoOk },
    });
    await client.query("COMMIT");
    return { cambio: true, anterior: actualId, actual: rId };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error?.code === "23505") throw new ErrorNegocio(409, "CONFLICTO_CONCURRENTE", "Otra persona asignó un responsable a este docente al mismo tiempo. Vuelve a intentarlo.");
    if (error?.code === "23514" && /ROL_INVALIDO/.test(error.message ?? "")) throw new ErrorNegocio(409, "ROL_INCOMPATIBLE", String(error.message).replace(/^ROL_INVALIDO:\s*/, ""));
    throw error;
  } finally {
    client.release();
  }
}
