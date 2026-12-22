// R1 · Semestre consultado en el portal administrativo.
// Por omisión es el semestre ACTIVO; si la persona elige otro en una pantalla (Seguimiento, Indicadores, Reportes), se conserva al navegar
// a las demás durante la pestaña (sessionStorage). Es solo una comodidad de interfaz: el backend valida cada `?semestre=` y decide qué puede
// consultar cada perfil. Si el almacenamiento no está disponible, todo funciona igual con el semestre activo.

/** Clave de sesión: config/auth.ts (CLAVES_SESION) la borra al cerrar sesión o cambiar de perfil. */
export const CLAVE = "proysocial:semestre-consulta";

export interface SemestreDetalle {
  codigo: string;
  activo: boolean;
  estado_periodo?: "en_curso" | "cerrado" | "futuro";
}

export function leerSemestreConsulta(): string {
  try {
    return window.sessionStorage.getItem(CLAVE) ?? "";
  } catch {
    return "";
  }
}

export function guardarSemestreConsulta(codigo: string) {
  try {
    if (codigo) window.sessionStorage.setItem(CLAVE, codigo);
    else window.sessionStorage.removeItem(CLAVE);
  } catch {
    /* sin almacenamiento: se usa el semestre activo */
  }
}

/**
 * Contrato de GET /admin/semestres (backend/src/routes/admin.js): `semestres` es una lista de CÓDIGOS (textos), `detalle` trae cada
 * semestre con su estado y `activo` es el semestre activo (o null). Todos los consumidores deben leer la respuesta con `leerSemestres`
 * para no reinterpretar el formato en cada pantalla. Tolera, por robustez, listas de objetos `{ codigo }` o la lista suelta.
 */
export interface RespuestaSemestres {
  semestres: string[];
  detalle: SemestreDetalle[];
  activo: SemestreDetalle | null;
  hoy?: string;
}

export interface SemestresLeidos {
  /** Códigos en el orden del servidor, sin vacíos ni repetidos. */
  codigos: string[];
  detalle: Map<string, SemestreDetalle>;
  /** Código del semestre activo, o "" si no hay. */
  activo: string;
}

const codigoDe = (x: unknown): string => {
  if (typeof x === "string") return x.trim();
  if (x && typeof x === "object" && "codigo" in x) return String((x as { codigo: unknown }).codigo ?? "").trim();
  return "";
};

export function leerSemestres(respuesta: unknown): SemestresLeidos {
  const r = (respuesta && typeof respuesta === "object" ? respuesta : {}) as Partial<RespuestaSemestres>;
  const crudos: unknown[] = Array.isArray(respuesta) ? respuesta : Array.isArray(r.semestres) ? r.semestres : [];
  const codigos = [...new Set(crudos.map(codigoDe).filter(Boolean))];
  const detalle = new Map<string, SemestreDetalle>();
  for (const d of Array.isArray(r.detalle) ? r.detalle : []) {
    const c = codigoDe(d);
    if (c) detalle.set(c, { ...d, codigo: c, activo: Boolean(d.activo) });
  }
  const activo = codigoDe(r.activo) || [...detalle.values()].find((d) => d.activo)?.codigo || "";
  return { codigos, detalle, activo };
}

/** Semestres que el perfil puede elegir: todos con `seguimiento.historico`; si no, solo el activo (el servidor rechaza los demás con 403). */
export function semestresAutorizados(codigos: string[], activo: string, historico: boolean): string[] {
  return historico ? codigos : codigos.filter((c) => c === activo);
}

/** Etiqueta del selector: identifica el activo y los cerrados sin ocultarlos. */
export function etiquetaSemestre(d: SemestreDetalle | undefined, codigo: string): string {
  if (!d) return codigo;
  if (d.activo) return `${codigo} · activo`;
  if (d.estado_periodo === "cerrado") return `${codigo} · cerrado`;
  if (d.estado_periodo === "futuro") return `${codigo} · futuro`;
  return codigo;
}

/** Semestre inicial: el de la URL, el elegido antes en otra pantalla (si existe) o el activo. */
export function semestreInicial(lista: string[], activo: string, deUrl?: string | null): string {
  if (deUrl && lista.includes(deUrl)) return deUrl;
  const guardado = leerSemestreConsulta();
  if (guardado && lista.includes(guardado)) return guardado;
  if (activo && lista.includes(activo)) return activo;
  return lista[0] ?? "";
}
