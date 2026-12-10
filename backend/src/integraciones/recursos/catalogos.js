// Catálogos: semestres, escuelas, programas, grupos de matriz y plantillas de entregables. Datos de referencia sin datos personales.
// El estado de un semestre y sus fechas calculadas reutilizan la lógica oficial (matrizService: normalizarCalendario, semanaActual,
// categoriaSlug, resolverRequisitoEvidencia).
import { Router } from "express";
import { categoriaSlug, hoyBogota, normalizarCalendario, resolverRequisitoEvidencia, semanaActual } from "../../services/matrizService.js";
import { ErrorApi, invalido } from "../errores.js";
import { lector } from "../parametros.js";
import { consulta, enviarPagina, enviarUno, idTexto, paginar, sqlFecha, sqlInstante, sqlInstanteSinZona } from "../respuesta.js";

const idRuta = (v) => {
  if (!/^\d{1,10}$/.test(String(v)) || Number(v) > 2_147_483_647) throw invalido("filtro_invalido", "El identificador debe ser numérico.");
  return Number(v);
};

// ───────── Semestres ─────────
const SELECT_SEMESTRES = `
  SELECT s.codigo, ${sqlFecha("s.fecha_inicio")} AS fecha_inicio, ${sqlFecha("s.fecha_fin")} AS fecha_fin, s.numero_semanas, s.activo,
         ${sqlInstante("s.creado_en")} AS creado_en,
         (SELECT COUNT(*)::int FROM grupos_matriz g WHERE g.semestre = s.codigo) AS grupos,
         (SELECT COUNT(*)::int FROM grupos_matriz g WHERE g.semestre = s.codigo AND g.activo IS TRUE) AS grupos_activos,
         (SELECT COUNT(*)::int FROM usuarios u JOIN grupos_matriz g ON g.id = u.grupo_matriz_id WHERE g.semestre = s.codigo AND u.rol = 'docente') AS docentes_grupo_vigente
  FROM semestres s`;

export function serializarSemestre(r, hoy = hoyBogota()) {
  const cal = normalizarCalendario(r);
  const sa = semanaActual(cal, hoy);
  const estado = !cal ? "sin_calendario" : sa.estado === "finalizado" ? "cerrado" : sa.estado === "sin_iniciar" ? "futuro" : "en_curso";
  return {
    codigo: r.codigo,
    fecha_inicio: r.fecha_inicio,
    fecha_fin: r.fecha_fin,
    numero_semanas: r.numero_semanas,
    activo: r.activo === true,
    estado,
    semana_actual: sa.estado === "en_curso" ? sa.numero : null,
    grupos: r.grupos,
    grupos_activos: r.grupos_activos,
    docentes_grupo_vigente: r.docentes_grupo_vigente,
    creado_en: r.creado_en,
  };
}

// ───────── Grupos ─────────
const SELECT_GRUPOS = `
  SELECT g.id, g.nombre, g.descripcion, g.semestre, g.tipo_docente, g.horas_totales, g.num_proyectos, g.num_actividades,
         g.num_convenios_nuevos, g.num_convenios_dinamizados, g.activo, ${sqlInstanteSinZona("g.creado_en")} AS creado_en,
         (SELECT COUNT(*)::int FROM usuarios u WHERE u.grupo_matriz_id = g.id AND u.rol = 'docente') AS docentes_vigentes,
         (SELECT COUNT(*)::int FROM plantilla_entregables t WHERE t.grupo_id = g.id) AS plantillas
  FROM grupos_matriz g`;

const serializarGrupo = (r) => ({
  id: idTexto(r.id),
  nombre: r.nombre,
  descripcion: r.descripcion ?? null,
  semestre: r.semestre,
  tipo_docente: r.tipo_docente ?? null,
  horas_totales: r.horas_totales,
  metas: { proyectos: r.num_proyectos, actividades: r.num_actividades, convenios_nuevos: r.num_convenios_nuevos, convenios_dinamizados: r.num_convenios_dinamizados },
  activo: r.activo !== false,
  docentes_vigentes: r.docentes_vigentes,
  plantillas: r.plantillas,
  creado_en: r.creado_en,
});

// ───────── Plantillas ─────────
const SELECT_PLANTILLAS = `
  SELECT t.id, t.grupo_id, g.semestre, t.numero, t.categoria, t.fase, t.mes, t.semana_numero, t.entregable, t.descripcion_evidencia,
         t.horas, t.tipo_evidencia, t.requiere_evidencia,
         ${sqlFecha("(s.fecha_inicio + t.dias_inicio_desde_feb * INTERVAL '1 day')::date")} AS fecha_inicio,
         ${sqlFecha("(s.fecha_inicio + t.dias_fin_desde_feb * INTERVAL '1 day')::date")} AS fecha_limite
  FROM plantilla_entregables t
  LEFT JOIN grupos_matriz g ON g.id = t.grupo_id
  LEFT JOIN semestres s ON s.codigo = g.semestre`;

const serializarPlantilla = (r) => {
  const req = resolverRequisitoEvidencia({ tipo_evidencia: r.tipo_evidencia, requiere_evidencia: r.requiere_evidencia, descripcion_evidencia: r.descripcion_evidencia });
  return {
    id: idTexto(r.id),
    grupo_id: idTexto(r.grupo_id),
    semestre: r.semestre ?? null,
    numero: r.numero,
    categoria: r.categoria ?? null,
    categoria_normalizada: categoriaSlug(r.categoria, r.fase),
    fase: r.fase ?? null,
    mes: r.mes ?? null,
    semana: r.semana_numero ?? null,
    entregable: r.entregable,
    descripcion_evidencia: r.descripcion_evidencia ?? null,
    horas: r.horas != null ? Number(r.horas) : null,
    fecha_inicio: r.fecha_inicio ?? null,
    fecha_limite: r.fecha_limite ?? null,
    requiere_evidencia: req.requiere,
    tipo_evidencia: req.tipo,
  };
};

export function routerCatalogos(ctx) {
  const router = Router();
  const db = ctx.db;

  router.get("/semestres", async (req, res, next) => {
    try {
      const l = lector(req.query, ["activo"]);
      const f = { activo: l.booleano("activo") };
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const hoy = hoyBogota();
      const pagina = await paginar({
        recurso: "semestres", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => r.codigo,
        ejecutar: async (desde, n) => {
          const q = consulta();
          if (desde != null) q.donde(`s.codigo > ${q.p(String(desde))}`);
          if (f.activo != null) q.donde(`s.activo = ${q.p(f.activo)}`);
          return (await db.query(`${SELECT_SEMESTRES} ${q.where()} ORDER BY s.codigo LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map((r) => serializarSemestre(r, hoy)), pagina.paginacion);
    } catch (error) { next(error); }
  });

  router.get("/semestres/:codigo", async (req, res, next) => {
    try {
      lector(req.query, []);
      const codigo = String(req.params.codigo).toUpperCase();
      if (!/^\d{4}[AB]$/.test(codigo)) throw invalido("semestre_invalido", "El semestre debe tener el formato año + A o B (p. ej. 2026B).");
      const r = await db.query(`${SELECT_SEMESTRES} WHERE s.codigo = $1`, [codigo]);
      if (!r.rows[0]) throw new ErrorApi(404, "semestre_no_encontrado", `El semestre ${codigo} no existe.`);
      enviarUno(ctx, res, serializarSemestre(r.rows[0]));
    } catch (error) { next(error); }
  });

  router.get("/escuelas", async (req, res, next) => {
    try {
      const l = lector(req.query, ["ids"]);
      const f = { ids: l.ids("ids") };
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const pagina = await paginar({
        recurso: "escuelas", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => Number(r.id),
        ejecutar: async (desde, n) => {
          const q = consulta();
          if (desde != null) q.donde(`e.id > ${q.p(Number(desde))}`);
          if (f.ids) q.donde(`e.id = ANY(${q.p(f.ids)}::int[])`);
          return (await db.query(
            `SELECT e.id, e.nombre, e.codigo, ${sqlInstanteSinZona("e.creado_en")} AS creado_en,
                    (SELECT COUNT(*)::int FROM programas p WHERE p.escuela_id = e.id) AS programas
             FROM escuelas e ${q.where()} ORDER BY e.id LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map((r) => ({ id: idTexto(r.id), nombre: r.nombre, codigo: r.codigo ?? null, programas: r.programas, creado_en: r.creado_en })), pagina.paginacion);
    } catch (error) { next(error); }
  });

  router.get("/programas", async (req, res, next) => {
    try {
      const l = lector(req.query, ["escuela_id", "ids"]);
      const f = { escuela_id: l.id("escuela_id"), ids: l.ids("ids") };
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const pagina = await paginar({
        recurso: "programas", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => Number(r.id),
        ejecutar: async (desde, n) => {
          const q = consulta();
          if (desde != null) q.donde(`p.id > ${q.p(Number(desde))}`);
          if (f.escuela_id) q.donde(`p.escuela_id = ${q.p(f.escuela_id)}`);
          if (f.ids) q.donde(`p.id = ANY(${q.p(f.ids)}::int[])`);
          return (await db.query(
            `SELECT p.id, p.nombre, p.codigo, p.escuela_id, e.nombre AS escuela_nombre, ${sqlInstanteSinZona("p.creado_en")} AS creado_en,
                    (SELECT COUNT(*)::int FROM usuarios u WHERE u.programa_id = p.id) AS personas,
                    (SELECT COUNT(*)::int FROM usuarios u WHERE u.programa_id = p.id AND u.rol = 'docente') AS docentes,
                    (SELECT COUNT(*)::int FROM proyectos x WHERE x.programa_id = p.id) AS iniciativas
             FROM programas p LEFT JOIN escuelas e ON e.id = p.escuela_id ${q.where()} ORDER BY p.id LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map((r) => ({
        id: idTexto(r.id), nombre: r.nombre, codigo: r.codigo ?? null,
        escuela: r.escuela_id != null ? { id: idTexto(r.escuela_id), nombre: r.escuela_nombre } : null,
        personas: r.personas, docentes: r.docentes, iniciativas: r.iniciativas, creado_en: r.creado_en,
      })), pagina.paginacion);
    } catch (error) { next(error); }
  });

  router.get("/grupos", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "activo", "tipo_docente", "ids"]);
      const f = { semestre: l.semestre(), activo: l.booleano("activo"), tipo_docente: l.enumeracion("tipo_docente", ["ANTIGUO", "NUEVO"]), ids: l.ids("ids") };
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const pagina = await paginar({
        recurso: "grupos", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => Number(r.id),
        ejecutar: async (desde, n) => {
          const q = consulta();
          if (desde != null) q.donde(`g.id > ${q.p(Number(desde))}`);
          if (f.semestre) q.donde(`g.semestre = ${q.p(f.semestre)}`);
          if (f.activo != null) q.donde(`COALESCE(g.activo, TRUE) = ${q.p(f.activo)}`);
          if (f.tipo_docente) q.donde(`g.tipo_docente = ${q.p(f.tipo_docente)}`);
          if (f.ids) q.donde(`g.id = ANY(${q.p(f.ids)}::int[])`);
          return (await db.query(`${SELECT_GRUPOS} ${q.where()} ORDER BY g.id LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map(serializarGrupo), pagina.paginacion, f.semestre ? { semestre: f.semestre } : undefined);
    } catch (error) { next(error); }
  });

  router.get("/grupos/:id", async (req, res, next) => {
    try {
      lector(req.query, []);
      const r = await db.query(`${SELECT_GRUPOS} WHERE g.id = $1`, [idRuta(req.params.id)]);
      if (!r.rows[0]) throw new ErrorApi(404, "no_encontrado", "El grupo no existe.");
      enviarUno(ctx, res, serializarGrupo(r.rows[0]));
    } catch (error) { next(error); }
  });

  router.get("/plantillas", async (req, res, next) => {
    try {
      const l = lector(req.query, ["grupo_id", "semestre", "semana"]);
      const semana = l.texto("semana", { max: 2 });
      if (semana != null && (!/^\d{1,2}$/.test(semana) || Number(semana) < 1)) throw invalido("filtro_invalido", "semana debe ser un entero entre 1 y 99.");
      const f = { grupo_id: l.id("grupo_id"), semestre: l.semestre(), semana: semana != null ? Number(semana) : null };
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const pagina = await paginar({
        recurso: "plantillas", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => Number(r.id),
        ejecutar: async (desde, n) => {
          const q = consulta();
          if (desde != null) q.donde(`t.id > ${q.p(Number(desde))}`);
          if (f.grupo_id) q.donde(`t.grupo_id = ${q.p(f.grupo_id)}`);
          if (f.semestre) q.donde(`g.semestre = ${q.p(f.semestre)}`);
          if (f.semana) q.donde(`t.semana_numero = ${q.p(f.semana)}`);
          return (await db.query(`${SELECT_PLANTILLAS} ${q.where()} ORDER BY t.id LIMIT ${q.p(n)}`, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map(serializarPlantilla), pagina.paginacion, f.semestre ? { semestre: f.semestre } : undefined);
    } catch (error) { next(error); }
  });

  return router;
}
