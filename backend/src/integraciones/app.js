// Aplicación Express de la API institucional de integración (solo lectura). NO monta /auth, /admin, /docente, la SPA ni el modo demostración.
// Orden: auditoría → sin documentos en la URL → métodos (GET/HEAD; POST solo en /personas/buscar) → formato → autenticación + autorización
//        → límites operativos → recursos → errores.
import express from "express";
import { middlewareAuditoria } from "./auditoria.js";
import { middlewareAutenticacion } from "./auth.js";
import { ErrorApi, responderProblema } from "./errores.js";
import { crearLimitador } from "./limites.js";
import { lector } from "./parametros.js";
import { enviarUno } from "./respuesta.js";
import { routerCatalogos } from "./recursos/catalogos.js";
import { routerPersonas } from "./recursos/personas.js";
import { routerSeguimiento } from "./recursos/seguimiento.js";
import { routerOperacion } from "./recursos/operacion.js";
import { ErrorNegocio } from "../services/matrizService.js";
import { PERMISO_LECTURA_COMPLETA } from "./config.js";

export const PREFIJO = "/integraciones/v1";
export const RUTA_BUSQUEDA = `${PREFIJO}/personas/buscar`;
export const RECURSOS_IMPLEMENTADOS = [
  "GET /meta", "GET /personas", "GET /personas/{id}", "POST /personas/buscar", "GET /calidad/documentos",
  "GET /semestres", "GET /semestres/{codigo}", "GET /escuelas", "GET /programas", "GET /grupos", "GET /grupos/{id}", "GET /plantillas",
  "GET /iniciativas", "GET /iniciativas/{id}", "GET /entregables", "GET /entregables/{id}", "GET /responsables", "GET /evidencias",
  "GET /indicadores/semestre", "GET /indicadores/docentes", "GET /indicadores/grupos", "GET /indicadores/responsables",
];
// Nombres que delatan un número de documento en la URL. Se rechazan antes de autenticar y sin repetir el valor.
const PARAMETROS_DOCUMENTO = /(^|[?&])(numero_documento|numero|documento|num_documento|cedula)=/i;

/**
 * @param {object} p
 * @param {object} p.config      configuración validada (config.js)
 * @param {object} p.db          pool PostgreSQL del rol de SOLO LECTURA
 * @param {Function} p.verificar verificador de tokens (auth.js)
 * @param {object} p.esquema     { responsables: bool, historialGrupos: bool }
 * @param {Function} [p.registrar] destino de la auditoría (por omisión stdout JSON)
 */
export function crearApp({ config, db, verificar, esquema, registrar }) {
  const ctx = { config, db, esquema };
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.set("query parser", "simple");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("ProySocial-Entorno", config.entorno);
    next();
  });
  app.use(middlewareAuditoria({ registrar, version: config.versionContrato }));

  // Ningún número de documento en la URL: la URL completa queda en los registros de Cloud Run y de cualquier proxy.
  app.use((req, _res, next) => {
    const query = String(req.originalUrl || "").split("?").slice(1).join("?");
    if (query && PARAMETROS_DOCUMENTO.test(`?${query}`)) {
      return next(new ErrorApi(400, "documento_en_url", "El número de documento no puede enviarse en la URL. Use POST /integraciones/v1/personas/buscar con un cuerpo JSON."));
    }
    next();
  });

  // Solo lectura a nivel HTTP. ÚNICA excepción: POST /personas/buscar, que es una CONSULTA (el documento viaja en el cuerpo, no en la URL).
  app.use((req, _res, next) => {
    if (req.method === "GET" || req.method === "HEAD") return next();
    if (req.method === "POST" && req.path === RUTA_BUSQUEDA) return next();
    next(new ErrorApi(405, "metodo_no_permitido", "La API institucional es exclusivamente de lectura (GET, HEAD; POST solo en /personas/buscar).", { encabezados: { Allow: "GET, HEAD" } }));
  });
  app.use((req, _res, next) => {
    if (req.get("accept") && !req.accepts(["application/json", "application/problem+json"])) {
      return next(new ErrorApi(406, "formato_no_soportado", "Solo se entrega application/json."));
    }
    next();
  });

  const v1 = express.Router();
  v1.use(middlewareAutenticacion({ verificar, consumidores: config.consumidores }));
  v1.use(crearLimitador(config.limites));

  v1.get("/meta", async (req, res, next) => {
    try {
      lector(req.query, []);
      const activo = (await db.query(`SELECT codigo FROM semestres WHERE activo = TRUE ORDER BY fecha_inicio DESC LIMIT 1`)).rows[0]?.codigo ?? null;
      enviarUno(ctx, res, {
        servicio: "ProySocial · API institucional de integración (solo lectura)",
        version_contrato: config.versionContrato,
        entorno: config.entorno,
        consumidor: { id: req.consumidor.id, tipo: req.consumidor.tipo },
        autorizacion: PERMISO_LECTURA_COMPLETA,
        semestre_activo: activo,
        esquema: { responsables: esquema.responsables, historial_grupos: esquema.historialGrupos },
        limites: { peticiones_por_minuto: config.limites.porMinuto, concurrencia_por_consumidor: config.limites.concurrenciaPorConsumidor, limite_maximo_por_pagina: 1000, volumen_total: "sin tope" },
        recursos_implementados: RECURSOS_IMPLEMENTADOS,
      });
    } catch (error) { next(error); }
  });
  v1.use(routerPersonas(ctx));
  v1.use(routerCatalogos(ctx));
  v1.use(routerSeguimiento(ctx));
  v1.use(routerOperacion(ctx));
  v1.use((_req, _res, next) => next(new ErrorApi(404, "no_encontrado", "Recurso no disponible en la API v1.")));

  app.use(PREFIJO, v1);
  app.use((_req, _res, next) => next(new ErrorApi(404, "no_encontrado", "Ruta no encontrada.")));

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, _next) => {
    // Errores del lector de cuerpo JSON: nunca se registran ni se devuelven (error.body contendría el documento).
    if (error?.type === "entity.parse.failed" || (error?.status === 400 && !(error instanceof ErrorApi) && !(error instanceof ErrorNegocio))) error = new ErrorApi(400, "documento_invalido", "Cuerpo JSON malformado.");
    else if (error?.type === "entity.too.large" || error?.status === 413) error = new ErrorApi(413, "solicitud_demasiado_grande", "El cuerpo supera 1 KB.");
    else if (error?.type === "charset.unsupported" || error?.type === "encoding.unsupported") error = new ErrorApi(415, "formato_no_soportado", "Codificación no soportada.");
    // Errores de los servicios oficiales de ProySocial (semestre inexistente, esquema pendiente…): mismo formato problem+json.
    if (error instanceof ErrorNegocio) {
      const codigo = error.status === 404 ? (error.codigo === "SEMESTRE_NO_ENCONTRADO" ? "semestre_no_encontrado" : "no_encontrado")
        : error.status === 503 ? "esquema_pendiente"
        : error.codigo === "SEMESTRE_INVALIDO" ? "semestre_invalido" : "filtro_invalido";
      error = new ErrorApi([400, 404, 503].includes(error.status) ? error.status : 400, codigo, String(error.message || "").slice(0, 300));
    }
    if (!(error instanceof ErrorApi)) {
      // Sin mensajes de PostgreSQL ni valores en la respuesta; en la bitácora solo el código del error.
      const codigoPg = error?.code ?? null;
      console.error(JSON.stringify({ evento: "integracion_error", solicitud_id: req.solicitudId ?? null, codigo_pg: codigoPg, tipo: error?.name ?? null }));
      if (codigoPg === "57014") error = new ErrorApi(503, "no_disponible", "La consulta superó el tiempo máximo. Reduzca `limite` o agregue filtros.", { encabezados: { "Retry-After": "5" } });
      else if (codigoPg === "42501") error = new ErrorApi(503, "esquema_pendiente", "El rol de integración no tiene permiso de lectura sobre un objeto requerido (revisar GRANT).");
    }
    responderProblema(req, res, error);
  });
  return app;
}
