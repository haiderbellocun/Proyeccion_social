// Entregables (matriz docente × plantilla, con los «no iniciado» virtuales) e indicadores. TODA cifra sale de la lógica oficial de ProySocial:
//   loadMatrixForDocentes (con el lote `docenteIds`) → mapMatrixRows → clasificarItem; metricasConNulos (motor canónico services/indicadores.js);
//   avanceAcumulado; evolucionAcumulada;
//   construirAlcance; resolverSemestre. No se redefine ninguna fórmula.
//
// Población (la misma de /admin/seguimiento): docentes cuyo grupo VIGENTE pertenece al semestre consultado. Limitación histórica conservada
// (auditoría L1): no existe historia de asignación usable para reconstruir la matriz de semestres anteriores; no se inventa.
//
// Memoria: la matriz se carga por LOTES de docentes (una consulta por lote, sin N+1). Los agregados guardan solo una forma compacta de cada
// ítem (clasificación, horas, semana y fechas), suficiente para las funciones oficiales.
import { Router } from "express";
import {
  avanceAcumulado, contextoCorte, evolucionAcumulada, fechaBogota, hoyBogota, loadAssignedInitiativesMap, loadMatrixForDocentes,
  metricasConNulos, parseEvidencias, resolverRequisitoEvidencia,
} from "../../services/matrizService.js";
import { construirAlcance, resolverSemestre } from "../../services/semestreAlcance.js";
import { mapaResponsables } from "../../services/responsablesService.js";
import { ErrorApi, invalido } from "../errores.js";
import { codificarCursor, decodificarCursor, lector } from "../parametros.js";
import { enviarPagina, enviarUno, idTexto } from "../respuesta.js";

export const LOTE_AGREGADOS = 200;
const ESTADOS_ENTREGABLE = ["no_iniciado", "borrador", "enviado", "observado", "aprobado", "vencido", "pendiente"];
const TIPOS_RESPONSABLE = ["analista", "gestor", "pasante"];

// ───────── Población ─────────

/** Ids de docentes de la matriz del semestre (orden por id), con los filtros de docente/grupo/programa/escuela. Una consulta. */
async function idsDocentes(db, { semestre, f, desde = 0, limite }) {
  const params = [semestre, desde, limite];
  const cond = [];
  const p = (v) => { params.push(v); return `$${params.length}`; };
  if (f.docente_id) cond.push(`u.id = ${p(f.docente_id)}`);
  if (f.grupo_id) cond.push(`u.grupo_matriz_id = ${p(f.grupo_id)}`);
  if (f.programa_id) cond.push(`u.programa_id = ${p(f.programa_id)}`);
  if (f.escuela_id) cond.push(`pr.escuela_id = ${p(f.escuela_id)}`);
  const r = await db.query(
    `SELECT u.id FROM usuarios u JOIN grupos_matriz g ON g.id = u.grupo_matriz_id LEFT JOIN programas pr ON pr.id = u.programa_id
     WHERE u.rol = 'docente' AND g.semestre = $1 AND u.id > $2 ${cond.map((c) => `AND ${c}`).join(" ")}
     ORDER BY u.id LIMIT $3`,
    params
  );
  return r.rows.map((x) => Number(x.id));
}

/** Recorre la población del semestre por lotes y llama `alLote(entradas)` (entradas ordenadas por docente). */
async function recorrerPoblacion(ctx, { semestre, f, hoy, lote = LOTE_AGREGADOS }, alLote) {
  let desde = 0;
  for (;;) {
    const ids = await idsDocentes(ctx.db, { semestre, f, desde, limite: lote });
    if (!ids.length) return;
    const entradas = await loadMatrixForDocentes(ctx.db, { preaprobacion: false, semestre, docenteIds: ids, hoy });
    entradas.sort((a, b) => a.docente.id - b.docente.id);
    await alLote(entradas);
    if (ids.length < lote) return;
    desde = ids[ids.length - 1];
  }
}

const compacto = (it) => ({
  clasificacion: it.clasificacion, horas: it.horas, semana_numero: it.semana_numero, fecha_fin: it.fecha_fin,
  fecha_primer_envio: it.fecha_primer_envio, aprobado_en: it.aprobado_en, revisado_en: it.revisado_en,
});

/**
 * Igual que /admin/seguimiento (misma función, matrizService.metricasConNulos): porcentajes null cuando no hay ítems. Fase 2: agrega, sin
 * quitar campos, `pendientes` y el contrato canónico `indicadores` (avance real/esperado, cumplimiento, brecha, semáforo, aplicabilidad).
 */
// Fase 4B · Adaptador institucional: el contrato publicado NO cambia. La API carga la matriz sin datos de preaprobación (preaprobacion: false)
// y, como defensa adicional, retira cualquier campo de revisión interno y publica `preaprobados: null` (v1). Exponer la preaprobación
// requiere una decisión aparte (docs/FLUJO_PREAPROBACION.md §10).
export const contratoPublicoMetricas = (m) => {
  if (!m?.indicadores) return m;
  const { pendientes_revision_preliminar: _p, pendientes_revision_definitiva: _d, ...indicadores } = m.indicadores;
  return { ...m, indicadores: { ...indicadores, preaprobados: null } };
};
const metricas = (items, hoy, calendario = null) => contratoPublicoMetricas(metricasConNulos(items, hoy, contextoCorte(calendario, hoy)));

async function semestreDe(ctx, codigo) {
  const s = await resolverSemestre(ctx.db, codigo);
  return s;
}

const semestreMeta = (s) => ({
  codigo: s.codigo, activo: s.activo, origen: s.origen,
  calendario: s.calendario ? { fecha_inicio: s.calendario.fecha_inicio, fecha_fin: s.calendario.fecha_fin, num_semanas: s.calendario.num_semanas } : null,
});

function leerFiltrosPoblacion(l) {
  return {
    semestre: l.semestre(),
    docente_id: l.id("docente_id"),
    grupo_id: l.id("grupo_id"),
    programa_id: l.id("programa_id"),
    escuela_id: l.id("escuela_id"),
  };
}

// ───────── Entregables ─────────

const coincideEstado = (k, estado) => !estado || (estado === "vencido" ? k.vencido : estado === "pendiente" ? k.requiere_accion_docente : k.estado === estado);

/** Representación institucional de un ítem: estados calculados y metadatos; sin enlaces ni textos libres del docente o del revisor. */
export function entregableInstitucional(docente, item) {
  const k = item.clasificacion;
  const req = resolverRequisitoEvidencia({ tipo_evidencia: item.tipo_evidencia_config, requiere_evidencia: item.requiere_evidencia_config, descripcion_evidencia: item.descripcion_evidencia });
  return {
    id: `${docente.id}:${item.plantilla_id}`,
    docente_id: idTexto(docente.id),
    plantilla_id: idTexto(item.plantilla_id),
    grupo_id: idTexto(docente.grupo_id),
    semestre: docente.semestre,
    numero: item.numero,
    categoria: item.categoria,
    fase: item.fase || null,
    mes: item.mes || null,
    semana: item.semana_numero || null,
    entregable: item.entregable,
    descripcion_evidencia: item.descripcion_evidencia || null,
    horas: item.horas,
    fecha_inicio: item.fecha_inicio_calculada,
    fecha_limite: item.fecha_fin_calculada,
    estado: k.estado,
    persistido: item.entregable_id != null,
    reporte_id: idTexto(item.entregable_id),
    reportado: k.reportado,
    aprobado: k.aprobado,
    vencido: k.vencido,
    exigible: k.exigible,
    entrega_tardia: k.entrega_tardia,
    requiere_accion_docente: k.requiere_accion_docente,
    requiere_evidencia: req.requiere,
    tipo_evidencia: req.tipo,
    evidencia_exenta: item.evidencia_exenta,
    evidencias_registradas: parseEvidencias(item.url_evidencia_raw).length,
    tiene_comentario_revision: Boolean(item.comentario_revision),
    num_envios: item.num_envios,
    porcentaje_avance: item.porcentaje_avance,
    fecha_primer_envio: item.fecha_primer_envio ? fechaBogota(item.fecha_primer_envio) : null,
    fecha_real_entrega: item.fecha_real_entrega,
    fecha_cargue_evidencia: item.fecha_cargue_evidencia,
    aprobado_en: item.aprobado_en,
    revisado_en: item.revisado_en,
    iniciativa: { id: idTexto(item.iniciativa_id), titulo: item.iniciativa_titulo, tipo: item.iniciativa_tipo, fuente: item.iniciativa_fuente },
    excepcion_id: idTexto(item.excepcion_id),
  };
}

// ───────── Router ─────────

export function routerSeguimiento(ctx) {
  const router = Router();

  router.get("/entregables", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "docente_id", "grupo_id", "programa_id", "escuela_id", "plantilla_id", "estado", "semana", "persistido"]);
      const f = leerFiltrosPoblacion(l);
      f.plantilla_id = l.id("plantilla_id");
      f.estado = l.enumeracion("estado", ESTADOS_ENTREGABLE);
      const semana = l.texto("semana", { max: 2 });
      if (semana != null && !/^[1-9]\d?$/.test(semana)) throw invalido("filtro_invalido", "semana debe ser un entero entre 1 y 99.");
      f.semana = semana != null ? Number(semana) : null;
      f.persistido = l.booleano("persistido");
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const s = await semestreDe(ctx, f.semestre);
      const filtrosCursor = { ...f, semestre: s.codigo };
      const desde = decodificarCursor(l.cursorCrudo(), "entregables", filtrosCursor);
      if (desde != null && !(Array.isArray(desde) && desde.length === 2 && desde.every((x) => Number.isInteger(x) && x >= 0))) throw invalido("cursor_invalido", "El cursor no es válido.");
      const hoy = hoyBogota();
      const salida = [];
      if (s.codigo) {
        let docDesde = desde ? desde[0] - 1 : 0;
        const lote = Math.min(100, Math.max(10, Math.ceil((limite + 1) / 10)));
        for (;;) {
          const ids = await idsDocentes(ctx.db, { semestre: s.codigo, f, desde: docDesde, limite: lote });
          if (!ids.length) break;
          const entradas = await loadMatrixForDocentes(ctx.db, { preaprobacion: false, semestre: s.codigo, docenteIds: ids, hoy });
          entradas.sort((a, b) => a.docente.id - b.docente.id);
          for (const e of entradas) {
            const items = [...e.items].sort((a, b) => a.plantilla_id - b.plantilla_id);
            for (const it of items) {
              if (desde && (e.docente.id < desde[0] || (e.docente.id === desde[0] && it.plantilla_id <= desde[1]))) continue;
              if (f.plantilla_id && it.plantilla_id !== f.plantilla_id) continue;
              if (f.semana && Number(it.semana_numero) !== f.semana) continue;
              if (f.persistido != null && (it.entregable_id != null) !== f.persistido) continue;
              if (!coincideEstado(it.clasificacion, f.estado)) continue;
              salida.push({ e, it });
              if (salida.length > limite) break;
            }
            if (salida.length > limite) break;
          }
          if (salida.length > limite || ids.length < lote) break;
          docDesde = ids[ids.length - 1];
        }
      }
      const hayMas = salida.length > limite;
      const pagina = hayMas ? salida.slice(0, limite) : salida;
      const ultimo = pagina[pagina.length - 1];
      enviarPagina(ctx, res, pagina.map(({ e, it }) => entregableInstitucional(e.docente, it)), {
        limite, siguiente_cursor: hayMas ? codificarCursor("entregables", [ultimo.e.docente.id, ultimo.it.plantilla_id], filtrosCursor) : null, hay_mas: hayMas,
      }, { semestre: s.codigo, ...(s.codigo ? {} : { avisos: ["No hay un semestre activo: indique `semestre`."] }) });
    } catch (error) { next(error); }
  });

  router.get("/entregables/:id", async (req, res, next) => {
    try {
      lector(req.query, []);
      const m = String(req.params.id).match(/^([1-9]\d{0,9}):([1-9]\d{0,9})$/);
      if (!m) throw invalido("filtro_invalido", "El id de un entregable es «docente_id:plantilla_id».");
      const [entrada] = await loadMatrixForDocentes(ctx.db, { preaprobacion: false, docenteId: Number(m[1]), docenteIds: [Number(m[1])], hoy: hoyBogota() });
      const it = entrada?.items.find((x) => x.plantilla_id === Number(m[2]));
      if (!it) throw new ErrorApi(404, "no_encontrado", "El entregable no existe en la matriz vigente del docente.");
      enviarUno(ctx, res, entregableInstitucional(entrada.docente, it), { semestre: entrada.docente.semestre });
    } catch (error) { next(error); }
  });

  // ───────── Indicadores ─────────

  /** Semestre: tarjetas, avance acumulado, evolución y bloque de alcance (iguales a /admin/seguimiento con los mismos filtros). */
  router.get("/indicadores/semestre", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "docente_id", "grupo_id", "programa_id", "escuela_id", "semana"]);
      const f = leerFiltrosPoblacion(l);
      const semana = l.texto("semana", { max: 2 });
      if (semana != null && !/^[1-9]\d?$/.test(semana)) throw invalido("filtro_invalido", "semana debe ser un entero entre 1 y 60.");
      f.semana = semana != null ? Number(semana) : null;
      req.filtrosUsados = l.usados;
      const hoy = hoyBogota();
      const s = await semestreDe(ctx, f.semestre);
      const items = [];
      let docentes = 0;
      if (s.codigo) {
        await recorrerPoblacion(ctx, { semestre: s.codigo, f, hoy }, (entradas) => {
          docentes += entradas.length;
          for (const e of entradas) for (const it of e.items) items.push(compacto(it));
        });
      }
      const alcance = await construirAlcance(ctx.db, s, { hoy, vacio: docentes === 0 });
      res.locals.registros = 1;
      enviarUno(ctx, res, {
        semestre: semestreMeta(s),
        filtros: { docente_id: f.docente_id, grupo_id: f.grupo_id, programa_id: f.programa_id, escuela_id: f.escuela_id, semana: f.semana },
        docentes,
        metricas: metricas(items, hoy, s.calendario),
        avance_acumulado: avanceAcumulado(items, { calendario: s.calendario, hoy, semana: f.semana }),
        evolucion_acumulada: evolucionAcumulada(items, { calendario: s.calendario, hoy }),
        alcance,
      }, { semestre: s.codigo });
    } catch (error) { next(error); }
  });

  /** Por docente (paginado por id de docente): métricas del semestre y avance acumulado de cada uno. */
  router.get("/indicadores/docentes", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "docente_id", "grupo_id", "programa_id", "escuela_id", "semana"]);
      const f = leerFiltrosPoblacion(l);
      const semana = l.texto("semana", { max: 2 });
      if (semana != null && !/^[1-9]\d?$/.test(semana)) throw invalido("filtro_invalido", "semana debe ser un entero entre 1 y 60.");
      f.semana = semana != null ? Number(semana) : null;
      const limite = l.limite();
      req.filtrosUsados = l.usados;
      const hoy = hoyBogota();
      const s = await semestreDe(ctx, f.semestre);
      const filtrosCursor = { ...f, semestre: s.codigo };
      const desde = decodificarCursor(l.cursorCrudo(), "indicadores-docentes", filtrosCursor);
      if (desde != null && !Number.isInteger(desde)) throw invalido("cursor_invalido", "El cursor no es válido.");
      let filas = [];
      let hayMas = false;
      if (s.codigo) {
        const ids = await idsDocentes(ctx.db, { semestre: s.codigo, f, desde: desde ?? 0, limite: limite + 1 });
        hayMas = ids.length > limite;
        const pagina = ids.slice(0, limite);
        const entradas = pagina.length ? await loadMatrixForDocentes(ctx.db, { preaprobacion: false, semestre: s.codigo, docenteIds: pagina, hoy }) : [];
        entradas.sort((a, b) => a.docente.id - b.docente.id);
        filas = entradas.map((e) => ({
          docente: { id: idTexto(e.docente.id), nombre_completo: e.docente.nombre || null },
          grupo_id: idTexto(e.docente.grupo_id),
          programa_id: idTexto(e.docente.programa_id),
          tipo_docente: e.docente.tipo_docente,
          metricas: metricas(e.items, hoy, e.calendario),
          avance_acumulado: avanceAcumulado(e.items, { calendario: e.calendario, hoy, semana: f.semana }),
        }));
      }
      enviarPagina(ctx, res, filas, {
        limite, siguiente_cursor: hayMas ? codificarCursor("indicadores-docentes", Number(filas[filas.length - 1].docente.id), filtrosCursor) : null, hay_mas: hayMas,
      }, { semestre: s.codigo });
    } catch (error) { next(error); }
  });

  /** Por grupo del semestre (todos los grupos, con su bandera `activo`). */
  router.get("/indicadores/grupos", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "programa_id", "escuela_id"]);
      const f = { semestre: l.semestre(), programa_id: l.id("programa_id"), escuela_id: l.id("escuela_id") };
      req.filtrosUsados = l.usados;
      const hoy = hoyBogota();
      const s = await semestreDe(ctx, f.semestre);
      let filas = [];
      if (s.codigo) {
        const grupos = (await ctx.db.query(`SELECT id, nombre, activo FROM grupos_matriz WHERE semestre = $1 ORDER BY id`, [s.codigo])).rows;
        const porGrupo = new Map(grupos.map((g) => [Number(g.id), { docentes: 0, items: [] }]));
        await recorrerPoblacion(ctx, { semestre: s.codigo, f, hoy }, (entradas) => {
          for (const e of entradas) {
            const acc = porGrupo.get(e.docente.grupo_id);
            if (!acc) continue;
            acc.docentes += 1;
            for (const it of e.items) acc.items.push(compacto(it));
          }
        });
        filas = grupos.map((g) => {
          const acc = porGrupo.get(Number(g.id));
          return { grupo: { id: idTexto(g.id), nombre: g.nombre, activo: g.activo !== false }, docentes: acc.docentes, metricas: metricas(acc.items, hoy, s.calendario) };
        });
      }
      enviarPagina(ctx, res, filas, { limite: filas.length, siguiente_cursor: null, hay_mas: false }, { semestre: s.codigo });
    } catch (error) { next(error); }
  });

  /** Por responsable vigente (analista, gestor o pasante) con la fila «sin responsable»: la suma de filas = la población. */
  router.get("/indicadores/responsables", async (req, res, next) => {
    try {
      const l = lector(req.query, ["semestre", "tipo", "programa_id", "escuela_id", "grupo_id"]);
      const f = { semestre: l.semestre(), tipo: l.enumeracion("tipo", TIPOS_RESPONSABLE) ?? "analista", programa_id: l.id("programa_id"), escuela_id: l.id("escuela_id"), grupo_id: l.id("grupo_id") };
      req.filtrosUsados = l.usados;
      if (!ctx.esquema.responsables) throw new ErrorApi(503, "esquema_pendiente", "Los responsables requieren la migración fase29 en esta base.");
      const hoy = hoyBogota();
      const s = await semestreDe(ctx, f.semestre);
      let filas = [];
      if (s.codigo) {
        const mapa = await mapaResponsables(ctx.db, s.codigo);
        const grupos = new Map();
        await recorrerPoblacion(ctx, { semestre: s.codigo, f, hoy }, async (entradas) => {
          const iniciativas = await loadAssignedInitiativesMap(entradas.map((e) => e.docente.id), ctx.db);
          for (const e of entradas) {
            const r = (mapa.get(e.docente.id) ?? {})[f.tipo] ?? null;
            const clave = r ? r.id : 0;
            if (!grupos.has(clave)) grupos.set(clave, { responsable: r, docentes: 0, iniciativas: new Set(), items: [] });
            const g = grupos.get(clave);
            g.docentes += 1;
            for (const i of iniciativas.get(e.docente.id) ?? []) g.iniciativas.add(i.id);
            for (const it of e.items) g.items.push(compacto(it));
          }
        });
        filas = [...grupos.values()].map((g) => {
          const m = metricas(g.items, hoy, s.calendario);
          return {
            responsable: g.responsable ? { id: idTexto(g.responsable.id), nombre_completo: g.responsable.nombre, estado: g.responsable.estado } : null,
            tipo: f.tipo,
            docentes: g.docentes,
            iniciativas: g.iniciativas.size,
            programados: m.total,
            pendientes: g.items.filter((i) => i.clasificacion.requiere_accion_docente && !i.clasificacion.vencido).length,
            vencidos: m.vencidos, en_revision: m.enviados_pendientes_revision, aprobados: m.aprobados, observados: m.observados,
            avance_real_pct: m.pct_aprobado, avance_esperado_pct: m.pct_esperado, brecha_pp: m.brecha_pct,
            // Fase 2 (aditivo; mismo cálculo que por_responsable del panel).
            cumplimiento_pct: m.indicadores.cumplimiento_pct, aplicabilidad: m.indicadores.aplicabilidad,
          };
        }).sort((a, b) => (a.responsable == null) - (b.responsable == null) || (a.responsable?.nombre_completo ?? "").localeCompare(b.responsable?.nombre_completo ?? ""));
      }
      enviarPagina(ctx, res, filas, { limite: filas.length, siguiente_cursor: null, hay_mas: false }, { semestre: s.codigo });
    } catch (error) { next(error); }
  });

  return router;
}
