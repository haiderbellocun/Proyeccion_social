// Auditoría de consultas: una línea JSON por petición (Cloud Logging la indexa como registro estructurado).
// Se registra: consumidor, identidad que llamó, recurso (patrón de ruta, sin valores), NOMBRES de los filtros usados, estado HTTP, cantidad de
// registros entregados, duración e identificador de solicitud. NUNCA: valores de filtros (pueden ser documentos), tokens, cuerpos de respuesta
// ni datos de las personas consultadas.
import crypto from "node:crypto";

const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export function idSolicitud(req) {
  const propio = String(req.get("x-request-id") || "");
  return ID_RE.test(propio) ? propio : crypto.randomUUID();
}

/** Patrón de la ruta consultada: los segmentos variables se sustituyen para no registrar identificadores. */
/**
 * Ruta SIN valores: sin query string y con cada segmento que contenga un dígito reemplazado por «:id». Así un documento pegado por error en
 * la ruta (p. ej. /personas/0099900123 o /personas/AB00999C7) nunca llega a la auditoría ni a los mensajes de error.
 */
export function rutaSegura(url) {
  return String(url || "").split("?")[0].split("/").map((seg) => (/\d/.test(seg) ? ":id" : seg.slice(0, 40))).join("/").slice(0, 200);
}

export function patronRuta(req) {
  const base = req.baseUrl || "";
  return req.route?.path ? `${base}${req.route.path}`.slice(0, 200) : rutaSegura(req.originalUrl);
}

export function middlewareAuditoria({ registrar = (linea) => console.log(JSON.stringify(linea)), version }) {
  return (req, res, next) => {
    const inicio = process.hrtime.bigint();
    req.solicitudId = idSolicitud(req);
    res.setHeader("ProySocial-Correlacion-Id", req.solicitudId);
    res.once("finish", () => {
      registrar({
        evento: "integracion_consulta",
        fecha: new Date().toISOString(),
        solicitud_id: req.solicitudId,
        consumidor_id: req.consumidor?.id ?? null,
        consumidor_tipo: req.consumidor?.tipo ?? null,
        identidad: req.principal?.correo ?? (req.principal?.sujeto ? `sub:${req.principal.sujeto}` : null),
        metodo: req.method,
        recurso: patronRuta(req),
        filtros: Array.isArray(req.filtrosUsados) ? req.filtrosUsados : [],
        estado_http: res.statusCode,
        registros: Number.isInteger(res.locals.registros) ? res.locals.registros : null,
        duracion_ms: Number((process.hrtime.bigint() - inicio) / 1_000_000n),
        causa_rechazo: req.causaRechazo ?? null,
        version_contrato: version,
      });
    });
    next();
  };
}
