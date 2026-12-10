// Errores uniformes de la API de integración: application/problem+json (RFC 9457) con `codigo` estable y `correlacion_id`.
// Nunca se incluyen mensajes internos, SQL, pilas ni valores de parámetros en la respuesta.
import { rutaSegura } from "./auditoria.js";

export const TITULOS = Object.freeze({
  filtro_invalido: "Filtro inválido",
  semestre_invalido: "Semestre inválido",
  cursor_invalido: "Cursor inválido",
  limite_invalido: "Límite inválido",
  documento_invalido: "Documento inválido",
  no_autenticado: "No autenticado",
  cliente_no_autorizado: "Consumidor no autorizado",
  no_encontrado: "No encontrado",
  semestre_no_encontrado: "Semestre no encontrado",
  metodo_no_permitido: "Método no permitido",
  formato_no_soportado: "Formato no soportado",
  documento_en_url: "Documento en la URL",
  solicitud_demasiado_grande: "Solicitud demasiado grande",
  limite_excedido: "Demasiadas peticiones",
  esquema_pendiente: "Esquema pendiente",
  no_disponible: "Servicio no disponible",
  error_interno: "Error interno",
});

export class ErrorApi extends Error {
  constructor(status, codigo, detalle, { encabezados = {} } = {}) {
    super(detalle || TITULOS[codigo] || codigo);
    this.status = status;
    this.codigo = codigo;
    this.detalle = detalle || null;
    this.encabezados = encabezados;
  }
}

export const invalido = (codigo, detalle) => new ErrorApi(400, codigo, detalle);

export function responderProblema(req, res, error) {
  const e = error instanceof ErrorApi ? error : new ErrorApi(500, "error_interno", "Ocurrió un error inesperado. Use correlacion_id para soporte.");
  res.status(e.status);
  for (const [k, v] of Object.entries(e.encabezados || {})) res.setHeader(k, v);
  res.type("application/problem+json");
  res.json({
    type: `https://proysocial.cun.edu.co/problemas/${e.codigo}`,
    title: TITULOS[e.codigo] || e.codigo,
    status: e.status,
    detail: e.detalle || TITULOS[e.codigo] || e.codigo,
    codigo: e.codigo,
    instance: rutaSegura(req.originalUrl),
    correlacion_id: req.solicitudId ?? null,
  });
}
