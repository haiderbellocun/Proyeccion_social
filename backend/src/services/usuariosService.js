// Apoyo de la gestión de usuarios para las observaciones del piloto: roles nuevos (R3), documento de identidad (R6) y auditoría.
import { ErrorNegocio } from "./matrizService.js";
import { ETIQUETA_ROL, ROLES, estadoEsquema } from "./permisos.js";

export const ROLES_LEGADO = ["admin", "docente"];

/** Valida el rol pedido. Los roles nuevos exigen la migración fase29 (sin ella el CHECK de la base los rechazaría). */
export async function validarRol(db, rol) {
  const r = String(rol ?? "").trim().toLowerCase();
  if (!ROLES.includes(r)) throw new ErrorNegocio(400, "ROL_INVALIDO", `rol debe ser uno de: ${ROLES.join(", ")}`);
  if (!ROLES_LEGADO.includes(r) && !(await estadoEsquema(db)).roles) {
    throw new ErrorNegocio(503, "ESQUEMA_PENDIENTE", "Los perfiles de coordinación, gestor, analista y pasante requieren la migración fase29 (pendiente de aprobación).");
  }
  return r;
}

export const etiquetaRol = (rol) => ETIQUETA_ROL[rol] ?? rol;

// ───────── Documento de identidad (R6) ─────────
// Lista pendiente de validación institucional. Los numéricos (CC, TI) solo admiten dígitos; los demás, letras y dígitos.
export const TIPOS_DOCUMENTO = Object.freeze({
  CC: { etiqueta: "Cédula de ciudadanía", re: /^[0-9]{3,15}$/ },
  CE: { etiqueta: "Cédula de extranjería", re: /^[A-Z0-9]{3,20}$/ },
  TI: { etiqueta: "Tarjeta de identidad", re: /^[0-9]{3,15}$/ },
  PA: { etiqueta: "Pasaporte", re: /^[A-Z0-9]{3,20}$/ },
  PPT: { etiqueta: "Permiso por protección temporal", re: /^[A-Z0-9]{3,20}$/ },
  PEP: { etiqueta: "Permiso especial de permanencia", re: /^[A-Z0-9]{3,20}$/ },
});

/** Normaliza: mayúsculas y sin espacios, puntos ni guiones. Conserva ceros iniciales (siempre texto). */
export function normalizarNumeroDocumento(numero) {
  return String(numero ?? "").toUpperCase().replace(/[\s.\-]/g, "");
}

/**
 * Lee tipo_documento / numero_documento del cuerpo de una petición.
 * · Ausentes los dos → { cambia: false } (no se toca lo guardado).
 * · Vacíos los dos   → { cambia: true, tipo: null, numero: null } (se retira el documento).
 * · Con valor        → normalizado y validado; un número con caracteres no permitidos se rechaza (no se «limpia» en silencio).
 */
export function leerDocumento(body) {
  const tieneTipo = Object.prototype.hasOwnProperty.call(body ?? {}, "tipo_documento");
  const tieneNumero = Object.prototype.hasOwnProperty.call(body ?? {}, "numero_documento");
  if (!tieneTipo && !tieneNumero) return { cambia: false };
  const tipoCrudo = body.tipo_documento;
  const numCrudo = body.numero_documento;
  if ((tipoCrudo != null && typeof tipoCrudo !== "string") || (numCrudo != null && typeof numCrudo !== "string" && typeof numCrudo !== "number")) {
    throw new ErrorNegocio(400, "DOCUMENTO_INVALIDO", "El tipo y el número de documento deben enviarse como texto.");
  }
  if (typeof numCrudo === "number") {
    // Un número JSON pierde ceros iniciales y puede redondearse: se exige texto.
    throw new ErrorNegocio(400, "DOCUMENTO_INVALIDO", "El número de documento debe enviarse como texto para conservar ceros iniciales.");
  }
  const tipo = String(tipoCrudo ?? "").trim().toUpperCase();
  const crudo = String(numCrudo ?? "").trim();
  if (!tipo && !crudo) return { cambia: true, tipo: null, numero: null };
  if (!tipo || !crudo) throw new ErrorNegocio(400, "DOCUMENTO_INCOMPLETO", "Indica el tipo y el número de documento juntos (o deja ambos vacíos).");
  const def = TIPOS_DOCUMENTO[tipo];
  if (!def) throw new ErrorNegocio(400, "DOCUMENTO_INVALIDO", `Tipo de documento no admitido. Use: ${Object.keys(TIPOS_DOCUMENTO).join(", ")}.`);
  if (/[^0-9A-Za-z\s.\-]/.test(crudo)) throw new ErrorNegocio(400, "DOCUMENTO_INVALIDO", "El número de documento solo admite letras, dígitos, espacios, puntos y guiones.");
  const numero = normalizarNumeroDocumento(crudo);
  if (!def.re.test(numero)) {
    throw new ErrorNegocio(400, "DOCUMENTO_INVALIDO", ["CC", "TI"].includes(tipo)
      ? `${def.etiqueta}: solo dígitos, entre 3 y 15.`
      : `${def.etiqueta}: letras y dígitos, entre 3 y 20.`);
  }
  return { cambia: true, tipo, numero };
}

/** Enmascarado para perfiles con acceso parcial: permite distinguir personas sin revelar el número completo. */
export function enmascararDocumento(numero) {
  const n = String(numero ?? "");
  if (!n) return null;
  return n.length <= 4 ? "•".repeat(n.length) : `${"•".repeat(Math.min(6, n.length - 4))}${n.slice(-4)}`;
}

/** Documento según el permiso del que consulta: completo, enmascarado o nada. */
export function documentoSegunPermiso(permisos, tipo, numero) {
  if (!numero) return null;
  if (permisos?.includes("documento.ver")) return { tipo, numero, completo: true };
  if (permisos?.includes("documento.ver_parcial")) return { tipo, numero: enmascararDocumento(numero), completo: false };
  return null;
}

/** Traduce violaciones de la base relacionadas con usuarios a respuestas funcionales. */
export function traducirErrorUsuario(error) {
  if (error?.code === "23505" && /uq_usuarios_documento/.test(`${error.constraint ?? ""} ${error.message ?? ""}`)) {
    return new ErrorNegocio(409, "DOCUMENTO_DUPLICADO", "Ya existe un usuario con ese tipo y número de documento.");
  }
  if (error?.code === "23514" && /RESPONSABLES_VIGENTES/.test(error.message ?? "")) {
    return new ErrorNegocio(409, "RESPONSABLES_VIGENTES", String(error.message).replace(/^RESPONSABLES_VIGENTES:\s*/, ""));
  }
  if (error?.code === "23514" && /chk_usuarios_documento/.test(`${error.constraint ?? ""} ${error.message ?? ""}`)) {
    return new ErrorNegocio(400, "DOCUMENTO_INVALIDO", "El documento no cumple el formato permitido.");
  }
  return null;
}

// ───────── Auditoría (fase29) ─────────
/** Registra un evento sensible. Nunca guarda el número de documento: solo qué cambió. Sin la tabla (fase29 pendiente) no hace nada. */
export async function auditar(db, { actorId, accion, entidad, entidadId, detalle = {} }) {
  if (!(await estadoEsquema(db)).roles) return;
  await db.query(
    `INSERT INTO auditoria_eventos (actor_id, accion, entidad, entidad_id, detalle) VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [actorId ?? null, accion, entidad, entidadId == null ? null : String(entidadId), JSON.stringify(detalle)]
  );
}
