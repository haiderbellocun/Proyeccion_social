// Utilidades comunes: envoltura de respuesta, construcción segura de consultas parametrizadas y formatos de fecha.
import { hoyBogota } from "../services/matrizService.js";
import { codificarCursor, decodificarCursor } from "./parametros.js";

export const ZONA = "America/Bogota";

/** Instante TIMESTAMPTZ → texto RFC 3339 en UTC, calculado en SQL (sin depender de la zona del proceso Node). */
export const sqlInstante = (expr) => `to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
/** TIMESTAMP sin zona (columnas antiguas, DEFAULT NOW()): se interpreta en la zona de la sesión del servidor y se publica en UTC. */
export const sqlInstanteSinZona = (expr) => `to_char(((${expr}) AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
/** DATE → YYYY-MM-DD. */
export const sqlFecha = (expr) => `to_char(${expr}, 'YYYY-MM-DD')`;

export const idTexto = (v) => (v == null ? null : String(v));

/** Acumulador de parámetros posicionales: nunca se interpola un valor del usuario en el SQL. */
export function consulta() {
  const params = [];
  const condiciones = [];
  return {
    params,
    condiciones,
    p(valor) { params.push(valor); return `$${params.length}`; },
    donde(sql) { condiciones.push(sql); },
    where() { return condiciones.length ? `WHERE ${condiciones.join(" AND ")}` : ""; },
  };
}

export function meta(ctx, extra = {}) {
  return {
    version_contrato: ctx.config.versionContrato,
    entorno: ctx.config.entorno,
    generado_en: new Date().toISOString(),
    hoy: hoyBogota(),
    zona_horaria: ZONA,
    ...extra,
  };
}

export function enviarUno(ctx, res, datos, extraMeta) {
  res.locals.registros = datos ? 1 : 0;
  res.json({ datos, meta: meta(ctx, extraMeta) });
}

/**
 * Paginación por clave: pide `limite + 1` filas ordenadas por la clave y devuelve la página, el cursor siguiente y si hay más.
 * `ejecutar(claveDesde, limitePlusUno)` debe aplicar `clave > claveDesde` (si no es null), ORDER BY clave y LIMIT.
 */
export async function paginar({ recurso, filtros, cursorCrudo, limite, ejecutar, claveDe }) {
  const desde = decodificarCursor(cursorCrudo, recurso, filtros);
  const filas = await ejecutar(desde, limite + 1);
  const hayMas = filas.length > limite;
  const pagina = hayMas ? filas.slice(0, limite) : filas;
  return {
    filas: pagina,
    paginacion: { limite, siguiente_cursor: hayMas ? codificarCursor(recurso, claveDe(pagina[pagina.length - 1]), filtros) : null, hay_mas: hayMas },
  };
}

export function enviarPagina(ctx, res, datos, paginacion, extraMeta) {
  res.locals.registros = datos.length;
  res.json({ datos, paginacion, meta: meta(ctx, extraMeta) });
}
