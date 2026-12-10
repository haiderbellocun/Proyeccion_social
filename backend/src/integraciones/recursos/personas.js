// Personas: TODOS los usuarios de ProySocial (los seis roles), con documento de identidad COMPLETO para el cruce con la planta activa.
// Lectura completa institucional: no se aplica el alcance de coordinación/gestor/analista/pasante. Campos técnicos (google_sub, foto_url,
// ultimo_acceso) y enlaces privados (link_drive) no forman parte del contrato.
import express, { Router } from "express";
import { ROLES } from "../../services/permisos.js";
import { TIPOS_DOCUMENTO, normalizarNumeroDocumento } from "../../services/usuariosService.js";
import { ErrorApi, invalido } from "../errores.js";
import { lector } from "../parametros.js";
import { consulta, enviarPagina, enviarUno, idTexto, paginar, sqlInstante, sqlInstanteSinZona } from "../respuesta.js";

const TIPOS = Object.keys(TIPOS_DOCUMENTO);
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

/** SELECT común. `semestresSql` agrega los semestres asociados según las tablas disponibles (fase28/fase29). */
function selectPersonas(esquema) {
  const fuentes = ["SELECT g.semestre"];
  if (esquema.historialGrupos) fuentes.push("SELECT gh.semestre FROM docente_grupo_matriz d JOIN grupos_matriz gh ON gh.id = d.grupo_id WHERE d.docente_id = u.id");
  if (esquema.responsables) fuentes.push("SELECT dr.semestre FROM docente_responsables dr WHERE dr.docente_id = u.id OR dr.responsable_id = u.id");
  return `
    SELECT u.id, u.nombre, u.apellido, u.correo, u.rol, u.estado, u.regional, u.tipo_docente, u.tipo_documento, u.numero_documento,
           ${sqlInstanteSinZona("u.creado_en")} AS creado_en,
           p.id AS programa_id, p.nombre AS programa_nombre, p.codigo AS programa_codigo,
           e.id AS escuela_id, e.nombre AS escuela_nombre,
           g.id AS grupo_id, g.nombre AS grupo_nombre, g.semestre AS grupo_semestre,
           ARRAY(SELECT DISTINCT s FROM (${fuentes.join(" UNION ")}) x(s) WHERE s IS NOT NULL ORDER BY 1) AS semestres_asociados
    FROM usuarios u
    LEFT JOIN programas p ON p.id = u.programa_id
    LEFT JOIN escuelas e ON e.id = p.escuela_id
    LEFT JOIN grupos_matriz g ON g.id = u.grupo_matriz_id`;
}

export function serializarPersona(r) {
  return {
    id: idTexto(r.id),
    nombre: r.nombre,
    apellido: r.apellido,
    nombre_completo: [r.nombre, r.apellido].filter(Boolean).join(" ").trim(),
    correo: r.correo,
    // Texto tal como está almacenado (normalizado por la aplicación): se conservan ceros iniciales y letras. Sin documento → null.
    tipo_documento: r.tipo_documento ?? null,
    numero_documento: r.numero_documento ?? null,
    documento_registrado: Boolean(r.tipo_documento && r.numero_documento),
    rol: r.rol,
    estado: r.estado,
    regional: r.regional ?? null,
    tipo_docente: r.rol === "docente" ? (r.tipo_docente === "NUEVO" ? "NUEVO" : "ANTIGUO") : null,
    programa: r.programa_id != null ? { id: idTexto(r.programa_id), nombre: r.programa_nombre, codigo: r.programa_codigo ?? null } : null,
    escuela: r.escuela_id != null ? { id: idTexto(r.escuela_id), nombre: r.escuela_nombre } : null,
    grupo_vigente: r.grupo_id != null ? { id: idTexto(r.grupo_id), nombre: r.grupo_nombre, semestre: r.grupo_semestre } : null,
    semestres_asociados: r.semestres_asociados ?? [],
    creado_en: r.creado_en,
  };
}

/** Normaliza y valida un documento recibido en la consulta (mismas reglas que la aplicación: usuariosService). */
export function leerDocumentoConsulta(tipoCrudo, numeroCrudo, { exigirTipo = false } = {}) {
  const tipo = tipoCrudo ? String(tipoCrudo).trim().toUpperCase() : null;
  if (tipo && !TIPOS.includes(tipo)) throw invalido("documento_invalido", `tipo_documento admite: ${TIPOS.join(", ")}.`);
  if (exigirTipo && !tipo) throw invalido("documento_invalido", "Indique tipo_documento y numero_documento.");
  if (numeroCrudo == null) {
    if (exigirTipo) throw invalido("documento_invalido", "Indique tipo_documento y numero_documento.");
    return { tipo, numero: null };
  }
  if (/[^0-9A-Za-z\s.\-]/.test(numeroCrudo)) throw invalido("documento_invalido", "numero_documento solo admite letras, dígitos, espacios, puntos y guiones.");
  const numero = normalizarNumeroDocumento(numeroCrudo);
  if (!/^[A-Z0-9]{3,20}$/.test(numero) || (tipo && !TIPOS_DOCUMENTO[tipo].re.test(numero))) throw invalido("documento_invalido", "numero_documento no tiene un formato válido para el tipo indicado.");
  return { tipo, numero };
}

async function relacionesDe(ctx, id) {
  const db = ctx.db;
  const out = { responsables: null, docentes_asignados: null, asignaciones_grupo: null, iniciativas: [] };
  if (ctx.esquema.responsables) {
    const r = await db.query(
      `SELECT dr.id, dr.tipo, dr.semestre, dr.vigente, ${sqlInstante("dr.inicio")} AS inicio, ${sqlInstante("dr.fin")} AS fin,
              dr.responsable_id, ur.nombre, ur.apellido, ur.rol AS responsable_rol
       FROM docente_responsables dr JOIN usuarios ur ON ur.id = dr.responsable_id
       WHERE dr.docente_id = $1 ORDER BY dr.semestre, dr.tipo, dr.inicio, dr.id`, [id]);
    out.responsables = r.rows.map((x) => ({
      id: idTexto(x.id), tipo: x.tipo, semestre: x.semestre, vigente: x.vigente, inicio: x.inicio, fin: x.fin,
      responsable: { id: idTexto(x.responsable_id), nombre_completo: [x.nombre, x.apellido].filter(Boolean).join(" "), rol: x.responsable_rol },
    }));
    const a = await db.query(
      `SELECT semestre, tipo, COUNT(*) FILTER (WHERE vigente)::int AS vigentes, COUNT(*)::int AS historicas
       FROM docente_responsables WHERE responsable_id = $1 GROUP BY semestre, tipo ORDER BY semestre, tipo`, [id]);
    out.docentes_asignados = a.rows.map((x) => ({ semestre: x.semestre, tipo: x.tipo, vigentes: x.vigentes, historicas: x.historicas }));
  }
  if (ctx.esquema.historialGrupos) {
    const h = await db.query(
      `SELECT d.id, d.grupo_id, g.nombre AS grupo_nombre, g.semestre, d.vigente, ${sqlInstante("d.desde")} AS desde, ${sqlInstante("d.hasta")} AS hasta, d.origen, d.certeza
       FROM docente_grupo_matriz d JOIN grupos_matriz g ON g.id = d.grupo_id WHERE d.docente_id = $1
       ORDER BY d.desde NULLS FIRST, d.id`, [id]);
    out.asignaciones_grupo = h.rows.map((x) => ({
      id: idTexto(x.id), grupo: { id: idTexto(x.grupo_id), nombre: x.grupo_nombre, semestre: x.semestre },
      vigente: x.vigente, desde: x.desde, hasta: x.hasta, origen: x.origen, certeza: x.certeza,
    }));
  }
  const ini = await db.query(
    `SELECT p.id, p.titulo, p.tipo, p.estado, CASE WHEN p.docente_responsable_id = $1 THEN 'responsable' ELSE COALESCE(pd.rol, 'colaborador') END AS rol
     FROM proyectos p LEFT JOIN proyecto_docentes pd ON pd.proyecto_id = p.id AND pd.docente_id = $1
     WHERE p.docente_responsable_id = $1 OR pd.docente_id IS NOT NULL ORDER BY p.id`, [id]);
  out.iniciativas = ini.rows.map((x) => ({ id: idTexto(x.id), titulo: x.titulo, tipo: x.tipo, estado: x.estado, rol: x.rol }));
  return out;
}

async function detalle(ctx, where, params) {
  const r = await ctx.db.query(`${selectPersonas(ctx.esquema)} WHERE ${where}`, params);
  if (!r.rows[0]) return null;
  const persona = serializarPersona(r.rows[0]);
  return { ...persona, relaciones: await relacionesDe(ctx, Number(r.rows[0].id)) };
}

export function routerPersonas(ctx) {
  const router = Router();

  router.get("/personas", async (req, res, next) => {
    try {
      const l = lector(req.query, ["rol", "estado", "programa_id", "escuela_id", "grupo_id", "semestre", "tipo_documento", "con_documento", "ids", "creado_desde", "creado_hasta"]);
      const f = {
        rol: l.enumeracion("rol", ROLES, { multiple: true }),
        estado: l.enumeracion("estado", ["activo", "inactivo"]),
        programa_id: l.id("programa_id"),
        escuela_id: l.id("escuela_id"),
        grupo_id: l.id("grupo_id"),
        semestre: l.semestre(),
        con_documento: l.booleano("con_documento"),
        ids: l.ids("ids"),
        creado_desde: l.texto("creado_desde", { max: 10 }),
        creado_hasta: l.texto("creado_hasta", { max: 10 }),
      };
      // Solo el TIPO puede ir en la URL. El número se busca con POST /personas/buscar (cuerpo JSON), nunca en la URL.
      f.tipo_documento = leerDocumentoConsulta(l.texto("tipo_documento", { max: 5 }), null).tipo;
      for (const k of ["creado_desde", "creado_hasta"]) if (f[k] && !FECHA_RE.test(f[k])) throw invalido("filtro_invalido", `${k} debe tener el formato YYYY-MM-DD.`);
      const limite = l.limite();
      req.filtrosUsados = l.usados;

      const pagina = await paginar({
        recurso: "personas", filtros: f, cursorCrudo: l.cursorCrudo(), limite, claveDe: (r) => Number(r.id),
        ejecutar: async (desde, n) => {
          const q = consulta();
          if (desde != null) q.donde(`u.id > ${q.p(Number(desde))}`);
          if (f.rol) q.donde(`u.rol = ANY(${q.p(f.rol)}::text[])`);
          if (f.estado) q.donde(`u.estado = ${q.p(f.estado)}`);
          if (f.programa_id) q.donde(`u.programa_id = ${q.p(f.programa_id)}`);
          if (f.escuela_id) q.donde(`p.escuela_id = ${q.p(f.escuela_id)}`);
          if (f.grupo_id) q.donde(`u.grupo_matriz_id = ${q.p(f.grupo_id)}`);
          if (f.ids) q.donde(`u.id = ANY(${q.p(f.ids)}::int[])`);
          if (f.tipo_documento) q.donde(`u.tipo_documento = ${q.p(f.tipo_documento)}`);
          if (f.con_documento === true) q.donde(`u.numero_documento IS NOT NULL`);
          if (f.con_documento === false) q.donde(`u.numero_documento IS NULL`);
          if (f.creado_desde) q.donde(`u.creado_en >= ${q.p(f.creado_desde)}::date`);
          if (f.creado_hasta) q.donde(`u.creado_en < (${q.p(f.creado_hasta)}::date + 1)`);
          if (f.semestre) {
            const s = q.p(f.semestre);
            const alternativas = [`g.semestre = ${s}`];
            if (ctx.esquema.historialGrupos) alternativas.push(`EXISTS (SELECT 1 FROM docente_grupo_matriz d JOIN grupos_matriz gh ON gh.id = d.grupo_id WHERE d.docente_id = u.id AND gh.semestre = ${s})`);
            if (ctx.esquema.responsables) alternativas.push(`EXISTS (SELECT 1 FROM docente_responsables dr WHERE (dr.docente_id = u.id OR dr.responsable_id = u.id) AND dr.semestre = ${s})`);
            q.donde(`(${alternativas.join(" OR ")})`);
          }
          const sql = `${selectPersonas(ctx.esquema)} ${q.where()} ORDER BY u.id LIMIT ${q.p(n)}`;
          return (await ctx.db.query(sql, q.params)).rows;
        },
      });
      enviarPagina(ctx, res, pagina.filas.map(serializarPersona), pagina.paginacion, f.semestre ? { semestre: f.semestre } : undefined);
    } catch (error) {
      next(error);
    }
  });

  // Búsqueda por documento (llave de cruce tipo + número). EXCEPCIÓN DOCUMENTADA al «solo GET»: es POST únicamente para que el número viaje
  // en el CUERPO y no en la URL (Cloud Run y los proxies registran la URL completa). Es una consulta: solo ejecuta un SELECT con el rol de
  // solo lectura. El cuerpo no se registra en ningún log; la auditoría guarda solo los NOMBRES de los campos.
  const cuerpoJson = express.json({ limit: "1kb", strict: true, type: () => true });
  router.post("/personas/buscar", (req, _res, next) => {
    if (!req.is("application/json")) return next(new ErrorApi(415, "formato_no_soportado", "Envíe el cuerpo como application/json."));
    lector(req.query, []);
    next();
  }, cuerpoJson, async (req, res, next) => {
    try {
      const b = req.body;
      if (!b || typeof b !== "object" || Array.isArray(b)) throw invalido("documento_invalido", "El cuerpo debe ser un objeto JSON { tipo_documento, numero_documento }.");
      const extra = Object.keys(b).filter((k) => !["tipo_documento", "numero_documento"].includes(k));
      if (extra.length) throw invalido("documento_invalido", "El cuerpo solo admite tipo_documento y numero_documento.");
      req.filtrosUsados = Object.keys(b).sort();
      if (typeof b.tipo_documento !== "string" || typeof b.numero_documento !== "string") {
        throw invalido("documento_invalido", "tipo_documento y numero_documento son obligatorios y deben ser TEXTO (un número JSON perdería los ceros iniciales).");
      }
      if (b.numero_documento.length > 40) throw invalido("documento_invalido", "numero_documento es demasiado largo.");
      const doc = leerDocumentoConsulta(b.tipo_documento, b.numero_documento, { exigirTipo: true });
      const persona = await detalle(ctx, "u.tipo_documento = $1 AND u.numero_documento = $2", [doc.tipo, doc.numero]);
      if (!persona) throw new ErrorApi(404, "no_encontrado", "No hay ninguna persona con ese documento.");
      enviarUno(ctx, res, persona);
    } catch (error) {
      next(error);
    }
  });
  router.all("/personas/buscar", (_req, _res, next) => next(new ErrorApi(405, "metodo_no_permitido", "Use POST con un cuerpo JSON.", { encabezados: { Allow: "POST" } })));
  // Ruta retirada: aceptaba el documento en la URL.
  router.get("/personas/documento", (_req, _res, next) => next(new ErrorApi(404, "no_encontrado", "Ruta retirada: use POST /integraciones/v1/personas/buscar con el documento en el cuerpo JSON.")));

  router.get("/personas/:id", async (req, res, next) => {
    try {
      lector(req.query, []);
      // Sin ceros a la izquierda: un id nunca los tiene, y así un documento pegado por error en la ruta no se confunde con un id.
      if (!/^[1-9]\d{0,9}$/.test(req.params.id) || Number(req.params.id) > 2_147_483_647) throw invalido("filtro_invalido", "El identificador debe ser un entero positivo sin ceros a la izquierda.");
      const persona = await detalle(ctx, "u.id = $1", [Number(req.params.id)]);
      if (!persona) throw new ErrorApi(404, "no_encontrado", "La persona no existe.");
      enviarUno(ctx, res, persona);
    } catch (error) {
      next(error);
    }
  });

  // Calidad de la llave de cruce: totales sin datos personales (registros incompletos, duplicados, no normalizados, prefijo ficticio).
  router.get("/calidad/documentos", async (req, res, next) => {
    try {
      lector(req.query, []);
      const r = await ctx.db.query(`
        SELECT COUNT(*)::int AS personas,
               COUNT(*) FILTER (WHERE numero_documento IS NOT NULL AND tipo_documento IS NOT NULL)::int AS con_documento,
               COUNT(*) FILTER (WHERE numero_documento IS NULL AND tipo_documento IS NULL)::int AS sin_documento,
               COUNT(*) FILTER (WHERE (numero_documento IS NULL) <> (tipo_documento IS NULL))::int AS incompletos,
               COUNT(*) FILTER (WHERE numero_documento IS NOT NULL AND numero_documento <> upper(regexp_replace(numero_documento, '[\\s.\\-]', '', 'g')))::int AS no_normalizados,
               COUNT(*) FILTER (WHERE numero_documento LIKE '00999%')::int AS con_prefijo_ficticio_pruebas
        FROM usuarios`);
      const porRol = await ctx.db.query(`SELECT rol, COUNT(*)::int AS personas, COUNT(numero_documento)::int AS con_documento FROM usuarios GROUP BY rol ORDER BY rol`);
      const porTipo = await ctx.db.query(`SELECT tipo_documento AS tipo, COUNT(*)::int AS personas FROM usuarios WHERE tipo_documento IS NOT NULL GROUP BY tipo_documento ORDER BY tipo_documento`);
      const dup = await ctx.db.query(`SELECT COUNT(*)::int AS grupos, COALESCE(SUM(n), 0)::int AS personas FROM (SELECT COUNT(*) AS n FROM usuarios WHERE numero_documento IS NOT NULL GROUP BY tipo_documento, numero_documento HAVING COUNT(*) > 1) x`);
      const dupNumero = await ctx.db.query(`SELECT COUNT(*)::int AS grupos FROM (SELECT 1 FROM usuarios WHERE numero_documento IS NOT NULL GROUP BY numero_documento HAVING COUNT(DISTINCT tipo_documento) > 1) x`);
      enviarUno(ctx, res, {
        ...r.rows[0],
        duplicados_tipo_numero: dup.rows[0],
        mismo_numero_con_distinto_tipo: dupNumero.rows[0].grupos,
        por_rol: porRol.rows,
        por_tipo: porTipo.rows,
        llave_de_cruce: "tipo_documento + numero_documento (texto normalizado: mayúsculas, sin espacios, puntos ni guiones; se conservan ceros iniciales)",
        nota: ctx.config.entorno === "sintetico"
          ? "Entorno sintético: los documentos son ficticios (prefijo 00999 en las pruebas públicas) y no deben cruzarse con la planta real."
          : "Los registros sin documento no se completan ni se inventan: deben corregirse en ProySocial.",
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}