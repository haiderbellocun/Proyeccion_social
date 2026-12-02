// R1 · Semestre consultado en el portal administrativo.
// Por omisión es el semestre ACTIVO; si la persona elige otro en una pantalla (Seguimiento, Indicadores, Reportes), se conserva al navegar
// a las demás durante la pestaña (sessionStorage). Es solo una comodidad de interfaz: el backend valida cada `?semestre=` y decide qué puede
// consultar cada perfil. Si el almacenamiento no está disponible, todo funciona igual con el semestre activo.

const CLAVE = "proysocial:semestre-consulta";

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
