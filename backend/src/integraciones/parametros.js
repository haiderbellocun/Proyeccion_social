// Lectura ESTRICTA de parámetros de consulta: los parámetros desconocidos o repetidos se rechazan (400) para que un filtro mal escrito
// nunca se ignore en silencio y devuelva más datos de los esperados. Paginación por clave con cursor opaco.
import crypto from "node:crypto";
import { invalido } from "./errores.js";

export const LIMITE_POR_OMISION = 200;
export const LIMITE_MAXIMO = 1000;
const SEMESTRE_RE = /^\d{4}[AB]$/;

function unico(query, nombre) {
  const v = query[nombre];
  if (v == null) return null;
  if (Array.isArray(v) || typeof v === "object") throw invalido("filtro_invalido", `El parámetro ${nombre} debe enviarse una sola vez.`);
  const t = String(v).trim();
  return t === "" ? null : t;
}

/** Crea un lector para los parámetros permitidos del endpoint. */
export function lector(query, permitidos) {
  const permitidosSet = new Set([...permitidos, "limite", "cursor"]);
  for (const k of Object.keys(query || {})) {
    if (!permitidosSet.has(k)) throw invalido("filtro_invalido", `Parámetro no admitido en este recurso: ${k.slice(0, 40)}.`);
  }
  const usados = [];
  const marcar = (n, v) => { if (v != null) usados.push(n); return v; };
  return {
    usados,
    texto(nombre, { max = 120 } = {}) {
      const v = unico(query, nombre);
      if (v != null && v.length > max) throw invalido("filtro_invalido", `El parámetro ${nombre} es demasiado largo.`);
      return marcar(nombre, v);
    },
    id(nombre) {
      const v = unico(query, nombre);
      if (v == null) return null;
      if (!/^\d{1,10}$/.test(v) || Number(v) < 1 || Number(v) > 2_147_483_647) throw invalido("filtro_invalido", `El parámetro ${nombre} debe ser un identificador numérico.`);
      return marcar(nombre, Number(v));
    },
    ids(nombre, { max = 100 } = {}) {
      const v = unico(query, nombre);
      if (v == null) return null;
      const partes = v.split(",").map((x) => x.trim()).filter(Boolean);
      if (!partes.length || partes.length > max || partes.some((x) => !/^\d{1,10}$/.test(x) || Number(x) > 2_147_483_647)) {
        throw invalido("filtro_invalido", `El parámetro ${nombre} debe ser una lista de hasta ${max} identificadores separados por comas.`);
      }
      return marcar(nombre, [...new Set(partes.map(Number))]);
    },
    enumeracion(nombre, valores, { multiple = false } = {}) {
      const v = unico(query, nombre);
      if (v == null) return null;
      const partes = multiple ? v.split(",").map((x) => x.trim()).filter(Boolean) : [v];
      if (!partes.length || partes.some((x) => !valores.includes(x))) throw invalido("filtro_invalido", `El parámetro ${nombre} admite: ${valores.join(", ")}.`);
      return marcar(nombre, multiple ? [...new Set(partes)] : partes[0]);
    },
    booleano(nombre) {
      const v = unico(query, nombre);
      if (v == null) return null;
      if (!["true", "false"].includes(v)) throw invalido("filtro_invalido", `El parámetro ${nombre} debe ser true o false.`);
      return marcar(nombre, v === "true");
    },
    semestre(nombre = "semestre") {
      const v = unico(query, nombre);
      if (v == null) return null;
      const c = v.toUpperCase();
      if (!SEMESTRE_RE.test(c)) throw invalido("semestre_invalido", "El semestre debe tener el formato año + A o B (p. ej. 2026B).");
      return marcar(nombre, c);
    },
    limite() {
      const v = unico(query, "limite");
      if (v == null) return LIMITE_POR_OMISION;
      if (!/^\d{1,5}$/.test(v) || Number(v) < 1 || Number(v) > LIMITE_MAXIMO) throw invalido("limite_invalido", `limite debe ser un entero entre 1 y ${LIMITE_MAXIMO}.`);
      return Number(v);
    },
    cursorCrudo() { return unico(query, "cursor"); },
  };
}

// ───────── Cursor ─────────
// El cursor es opaco para el consumidor: base64url de { v, r (recurso), k (última clave de orden), f (huella de los filtros) }.
// No necesita firma: la API es de lectura completa, así que alterar un cursor no da acceso a nada nuevo; aun así se valida su estructura,
// el recurso y que los filtros sean los mismos con los que se emitió (evita mezclar recorridos).

export function huellaFiltros(filtros) {
  const ordenado = Object.keys(filtros).sort().reduce((o, k) => { if (filtros[k] != null) o[k] = filtros[k]; return o; }, {});
  return crypto.createHash("sha256").update(JSON.stringify(ordenado)).digest("base64url").slice(0, 16);
}

export function codificarCursor(recurso, clave, filtros) {
  return Buffer.from(JSON.stringify({ v: 1, r: recurso, k: clave, f: huellaFiltros(filtros) })).toString("base64url");
}

export function decodificarCursor(crudo, recurso, filtros) {
  if (crudo == null) return null;
  if (crudo.length > 512 || !/^[A-Za-z0-9_-]+$/.test(crudo)) throw invalido("cursor_invalido", "El cursor no es válido.");
  let c;
  try { c = JSON.parse(Buffer.from(crudo, "base64url").toString("utf8")); } catch { throw invalido("cursor_invalido", "El cursor no es válido."); }
  if (!c || c.v !== 1 || c.r !== recurso || c.k == null) throw invalido("cursor_invalido", "El cursor no corresponde a este recurso o versión.");
  if (c.f !== huellaFiltros(filtros)) throw invalido("cursor_invalido", "El cursor se emitió con otros filtros; reinicie el recorrido sin cursor.");
  return c.k;
}
