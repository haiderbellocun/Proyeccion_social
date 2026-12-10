// Iniciativas (proyectos), responsables administrativos (con historial) y evidencias (SOLO metadatos).
// SQL directo, paginación por clave, subconsultas agregadas (sin N+1). Fuera del contrato, hasta una revisión específica: URL, url_clave,
// drive_id y título de las evidencias; motivos de asignación/cierre de responsables; comentarios y textos libres de los reportes.
import { Router } from "express";
import { ErrorApi, invalido } from "../errores.js";
import { lector } from "../parametros.js";
import { consulta, enviarPagina, enviarUno, idTexto, paginar, sqlFecha, sqlInstante, sqlInstanteSinZona } from "../respuesta.js";

const TIPOS_INICIATIVA = ["proyecto", "actividad", "convenio", "capacitacion"];
const ESTADOS_INICIATIVA = ["en_ejecucion", "finalizado", "suspendido"];
const TIPOS_RESPONSABLE = ["analista", "gestor", "pasante"];
const TIPOS_ENLACE = ["drive_archivo", "drive_carpeta", "google_doc", "google_hoja", "google_presentacion", "formulario", "otro"];
const ESTADOS_EVIDENCIA = ["vigente", "reemplazada", "retirada"];
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

const idRuta = (v) => {
  if (!/^[1-9]\d{0,9}$/.test(String(v)) || Number(v) > 2_147_483_647) throw invalido("filtro_invalido", "El identificador debe ser un entero positivo.");
  return Number(v);
};
const nombre = (n, a) => [n, a].filter(Boolean).join(" ").trim() || null;

// ───────── Iniciativas ─────────
const SELECT_INICIATIVAS = `
  SELECT p.id, p.titulo, p.descripcion, p.tipo, p.estado, p.programa_id, pr.nombre AS programa_nombre,
         p.docente_responsable_id, ur.nombre AS resp_nombre, ur.apellido AS resp_apellido,
         ${sqlFecha("p.fecha_inicio")} AS fecha_inicio, ${sqlFecha("p.fecha_fin_estimada")} AS fecha_fin_estimada,
         ${sqlFecha("(p.fecha_inicio + (GREATEST(p.semanas, 1) * 7 - 1) * INTERVAL '1 day')::date")} AS fecha_fin_cronograma,
         p.horas_totales, p.semanas, ${sqlInstanteSinZona("p.creado_en")} AS creado_en,
         COALESCE((SELECT json_agg(json_build_object('docente_id', pd.docente_id::text, 'rol', pd.rol) ORDER BY pd.docente_id)
                   FROM proyecto_docentes pd WHERE pd.proyecto_id = p.id), '[]'::json) AS participantes,
         (SELECT COUNT(*)::int FROM proyecto_semanas s WHERE s.proyecto_id = p.id) AS semanas_registradas,
         (SELECT COUNT(*)::int FROM proyecto_entregables e JOIN proyecto_semanas s ON s.id = e.proyecto_semana_id WHERE s.proyecto_id = p.id) AS reportes
  FROM proyectos p
  LEFT JOIN programas pr ON pr.id = p.programa_id
  LEFT JOIN usuarios ur ON ur.id = p.docente_responsable_id`;

const serializarIniciativa = (r) => ({
  id: idTexto(r.id),
  titulo: r.titulo,
  descripcion: r.descripcion ?? null,
  tipo: r.tipo ?? null,
  estado: r.estado ?? null,
  programa: r.programa_id != null ? { id: idTexto(r.programa_id), nombre: r.programa_nombre } : null,
  docente_responsable: r.docente_responsable_id != null ? { id: idTexto(r.docente_responsable_id), nombre_completo: nombre(r.resp_nombre, r.resp_apellido) } : null,
  participantes: r.participantes,
  fecha_inicio: r.fecha_inicio,
  fecha_fin_estimada: r.fecha_fin_estimada,
  fecha_fin_cronograma: r.fecha_inicio ? r.fecha_fin_cronograma : null,
  semanas: r.semanas,
  horas_totales: r.horas_totales != null ? Number(r.horas_totales) : null,
  semanas_registradas: r.semanas_registradas,
  reportes: r.reportes,
  creado_en: r.creado_en,
});

// ───────── Responsables ─────────
const SELECT_RESPONSABLES = `
  SELECT dr.id, dr.semestre, dr.tipo, dr.vigente, ${sqlInstante("dr.inicio")} AS inicio, ${sqlInstante("dr.fin")} AS fin,
         dr.docente_id, ud.nombre AS doc_nombre, ud.apellido AS doc_apellido,
         dr.responsable_id, ur.nombre AS resp_nombre, ur.apellido AS resp_apellido, ur.rol AS resp_rol, ur.estado AS resp_estado,
         dr.asignado_por, dr.cerrado_por, ${sqlInstante("dr.creado_en")} AS creado_en, ${sqlInstante("dr.actualizado_en")} AS actualizado_en
  FROM docente_responsables dr
  JOIN usuarios ud ON ud.id = dr.docente_id
  JOIN usuarios ur ON ur.id = dr.responsable_id`;

const serializarResponsable = (r) => ({
  id: idTexto(r.id),
  semestre: r.semestre,
  tipo: r.tipo,
  vigente: r.vigente === true,
  inicio: r.inicio,
  fin: r.fin,
  docente: { id: idTexto(r.docente_id), nombre_completo: nombre(r.doc_nombre, r.doc_apellido) },
  responsable: { id: idTexto(r.responsable_id), nombre_completo: nombre(r.resp_nombre, r.resp_apellido), rol: r.resp_rol, estado: r.resp_estado },
  asignado_por_id: idTexto(r.asignado_por),
  cerrado_por_id: idTexto(r.cerrado_por),
  creado_en: r.creado_en,
  actualizado_en: r.actualizado_en,
});

// ───────── Evidencias (metadatos) ─────────
const SELECT_EVIDENCIAS = `
  SELECT e.id, e.entregable_id, e.docente_id, e.proyecto_id, e.plantilla_id, e.semestre, e.tipo_enlace, e.estado, e.envio_numero,
         e.creado_por, ${sqlInstante("e.creado_en")} AS creado_en, ${sqlInstante("e.reemplazada_en")} AS reemplazada_en
  FROM entregable_evidencias e`;

const serializarEvidencia = (r) => ({
  id: idTexto(r.id),
  entregable_id: idTexto(r.entregable_id),
  docente_id: idTexto(r.docente_id),
  proyecto_id: idTexto(r.proyecto_id),
  plantilla_id: idTexto(r.plantilla_id),
  semestre: r.semestre ?? null,
  tipo_enlace: r.tipo_enlace,
  estado: r.estado,
  envio_numero: r.envio_numero,
  creado_por_id: idTexto(r.creado_por),
  creado_en: r.creado_en,
  reemplazada_en: r.reemplazada_en,
});

export function routerOperacion(ctx) {
  const router = Router();
  const db = ctx.db;

  router.get("/iniciativas", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "tipo", "estado", "docente_id", "programa_id", "ids", "creado_desde", "creado_hasta"]);
      const f = {
        semestre: l.semestre(),
        tipo: l.enumeracion("tipo", TIPOS_INICIATIVA),
        estado: l.enumeracion("estado", ESTADOS_INICIATIVA),
        docente_id: l.id("docente_id"),
        programa_id: l.id("programa_id"),
        ids: l.ids("ids"),
        creado_desde: l.texto("creado_desde", { max: 10 }),
        creado_hasta: l.texto("creado_hasta", { max: 10 }),
      };
      for (const k of ["creado_desde", "creado_hasta"]) if (f[k] && !FECHA_RE.test(f[k])) throw invalido("filtro_invalido", `${k} debe tener el formato YYYY-MM-DD.`);
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      if (f.semestre) {
        const s = await db.query(`SELECT 1 FROM semestres WHERE codigo = $1`, [f.semestre]);
        if (!s.rowCount) throw new ErrorApi(404, "semestre_no_encontrado", `El semestre ${f.semestre} no existe.`);
      }
      const pagina = await paginar({
        recurso: "iniciativas", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => Number(r.id),
        ejecutar: async (desde, n) => {
          const q = consulta();
          if (desde != null) q.donde(`p.id > ${q.p(Number(desde))}`);
          if (f.tipo) q.donde(`p.tipo = ${q.p(f.tipo)}`);
          if (f.estado) q.donde(`p.estado = ${q.p(f.estado)}`);
          if (f.programa_id) q.donde(`p.programa_id = ${q.p(f.programa_id)}`);
          if (f.ids) q.donde(`p.id = ANY(${q.p(f.ids)}::int[])`);
          if (f.docente_id) {
            const d = q.p(f.docente_id);
            q.donde(`(p.docente_responsable_id = ${d} OR EXISTS (SELECT 1 FROM proyecto_docentes pd WHERE pd.proyecto_id = p.id AND pd.docente_id = ${d}))`);
          }
          // Semestre por FECHAS (no existe un vínculo almacenado iniciativa → semestre): el cronograma toca el periodo.
          if (f.semestre) {
            q.donde(`EXISTS (SELECT 1 FROM semestres s WHERE s.codigo = ${q.p(f.semestre)} AND p.fecha_inicio <= s.fecha_fin
                     AND (p.fecha_inicio + (GREATEST(p.semanas, 1) * 7 - 1) * INTERVAL '1 day')::date >= s.fecha_inicio)`);
          }
          if (f.creado_desde) q.donde(`p.creado_en >= ${q.p(f.creado_desde)}::date`);
          if (f.creado_hasta) q.donde(`p.creado_en < (${q.p(f.creado_hasta)}::date + 1)`);
          return (await db.query(`${SELECT_INICIATIVAS} ${q.where()} ORDER BY p.id LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map(serializarIniciativa), pagina.paginacion, f.semestre ? { semestre: f.semestre, criterio_semestre: "cronograma (fecha_inicio + semanas) solapa las fechas del semestre" } : undefined);
    } catch (error) { next(error); }
  });

  router.get("/iniciativas/:id", async (req, res, next) => {
    try {
      lector(req.query, []);
      const id = idRuta(req.params.id);
      const r = await db.query(`${SELECT_INICIATIVAS} WHERE p.id = $1`, [id]);
      if (!r.rows[0]) throw new ErrorApi(404, "no_encontrado", "La iniciativa no existe.");
      const semanas = await db.query(
        `SELECT s.id, s.numero, ${sqlFecha("s.fecha_inicio")} AS fecha_inicio, ${sqlFecha("s.fecha_fin")} AS fecha_fin,
                COUNT(e.id)::int AS reportes
         FROM proyecto_semanas s LEFT JOIN proyecto_entregables e ON e.proyecto_semana_id = s.id
         WHERE s.proyecto_id = $1 GROUP BY s.id ORDER BY s.numero, s.id`, [id]);
      enviarUno(ctx, res, {
        ...serializarIniciativa(r.rows[0]),
        cronograma: semanas.rows.map((s) => ({ id: idTexto(s.id), numero: s.numero, fecha_inicio: s.fecha_inicio, fecha_fin: s.fecha_fin, reportes: s.reportes })),
      });
    } catch (error) { next(error); }
  });

  router.get("/responsables", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "tipo", "vigente", "docente_id", "responsable_id"]);
      const f = {
        semestre: l.semestre(), tipo: l.enumeracion("tipo", TIPOS_RESPONSABLE), vigente: l.booleano("vigente"),
        docente_id: l.id("docente_id"), responsable_id: l.id("responsable_id"),
      };
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      if (!ctx.esquema.responsables) throw new ErrorApi(503, "esquema_pendiente", "Los responsables requieren la migración fase29 en esta base.");
      const pagina = await paginar({
        recurso: "responsables", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => String(r.id),
        ejecutar: async (desde, n) => {
          if (desde != null && !/^\d{1,19}$/.test(String(desde))) throw invalido("cursor_invalido", "El cursor no es válido.");
          const q = consulta();
          if (desde != null) q.donde(`dr.id > ${q.p(String(desde))}::bigint`);
          if (f.semestre) q.donde(`dr.semestre = ${q.p(f.semestre)}`);
          if (f.tipo) q.donde(`dr.tipo = ${q.p(f.tipo)}`);
          if (f.vigente != null) q.donde(`dr.vigente = ${q.p(f.vigente)}`);
          if (f.docente_id) q.donde(`dr.docente_id = ${q.p(f.docente_id)}`);
          if (f.responsable_id) q.donde(`dr.responsable_id = ${q.p(f.responsable_id)}`);
          return (await db.query(`${SELECT_RESPONSABLES} ${q.where()} ORDER BY dr.id LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map(serializarResponsable), pagina.paginacion, f.semestre ? { semestre: f.semestre } : undefined);
    } catch (error) { next(error); }
  });

  router.get("/evidencias", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "docente_id", "entregable_id", "plantilla_id", "estado", "tipo_enlace"]);
      const f = {
        semestre: l.semestre(), docente_id: l.id("docente_id"), entregable_id: l.id("entregable_id"), plantilla_id: l.id("plantilla_id"),
        estado: l.enumeracion("estado", ESTADOS_EVIDENCIA), tipo_enlace: l.enumeracion("tipo_enlace", TIPOS_ENLACE),
      };
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const pagina = await paginar({
        recurso: "evidencias", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => String(r.id),
        ejecutar: async (desde, n) => {
          if (desde != null && !/^\d{1,19}$/.test(String(desde))) throw invalido("cursor_invalido", "El cursor no es válido.");
          const q = consulta();
          if (desde != null) q.donde(`e.id > ${q.p(String(desde))}::bigint`);
          if (f.semestre) q.donde(`e.semestre = ${q.p(f.semestre)}`);
          if (f.docente_id) q.donde(`e.docente_id = ${q.p(f.docente_id)}`);
          if (f.entregable_id) q.donde(`e.entregable_id = ${q.p(f.entregable_id)}`);
          if (f.plantilla_id) q.donde(`e.plantilla_id = ${q.p(f.plantilla_id)}`);
          if (f.estado) q.donde(`e.estado = ${q.p(f.estado)}`);
          if (f.tipo_enlace) q.donde(`e.tipo_enlace = ${q.p(f.tipo_enlace)}`);
          return (await db.query(`${SELECT_EVIDENCIAS} ${q.where()} ORDER BY e.id LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map(serializarEvidencia), pagina.paginacion, f.semestre ? { semestre: f.semestre } : undefined);
    } catch (error) { next(error); }
  });

  return router;
}
