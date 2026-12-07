/** Seis perfiles (observaciones del piloto). «admin» es el administrador técnico del sistema; coordinación es un perfil distinto. */
export type UserRole = "admin" | "coordinacion" | "gestor" | "analista" | "pasante" | "docente";
export const ROLES: UserRole[] = ["admin", "coordinacion", "gestor", "analista", "pasante", "docente"];
const ETIQUETAS: Record<UserRole, string> = {
  admin: "Administrador técnico", coordinacion: "Coordinación", gestor: "Gestor", analista: "Analista", pasante: "Pasante", docente: "Docente",
};

export interface CurrentUser {
  id: number;
  nombre: string;
  apellido: string;
  correo: string;
  rol: UserRole;
  foto_url: string | null;
  /** Permisos efectivos que entrega /auth/me. Solo deciden qué se MUESTRA: el servidor los vuelve a aplicar en cada petición. */
  permisos: string[];
}

export const esAdministrativo = (rol: UserRole | undefined | null) => rol != null && rol !== "docente";
export const etiquetaRol = (rol: UserRole | undefined | null) => (rol ? ETIQUETAS[rol] : "");
export const puede = (user: Pick<CurrentUser, "permisos"> | null | undefined, permiso: string) => Boolean(user?.permisos?.includes(permiso));
/** Pantalla de inicio de cada perfil: el Panel global para quien lo tiene; Seguimiento (con su alcance) para los demás perfiles administrativos. */
export function inicioDe(user: Pick<CurrentUser, "rol" | "permisos"> | null | undefined): string {
  if (!user || !esAdministrativo(user.rol)) return "/docente";
  return puede(user, "panel.global") ? "/admin" : "/admin/avance";
}

export interface CurrentSemester {
  codigo: string;
  fecha_inicio: string;
  fecha_fin: string;
  numero_semanas: number;
}

function normalizeDateOnly(value: unknown): string | null {
  const match = String(value || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

const TOKEN_KEY = "proysocial:token";
const USER_KEY = "proysocial:user";
const SEMESTER_KEY = "proysocial:semester";
const DEMO_KEY = "proysocial:demo";
const DEMO_PASE_KEY = "proysocial:demo-pase";
const DEV_KEY = "proysocial:dev-local";

export function getSessionToken() {
  return window.localStorage.getItem(TOKEN_KEY);
}

/** Marca de interfaz: la sesión actual es de demostración. El bloqueo real de escrituras lo hace el servidor. */
export function isDemoSession() {
  return window.localStorage.getItem(DEMO_KEY) === "1";
}

export function setDemoSession(on: boolean) {
  if (on) window.localStorage.setItem(DEMO_KEY, "1");
  else window.localStorage.removeItem(DEMO_KEY);
}

const PRUEBAS_KEY = "proysocial:pruebas";

/** Marca de interfaz: la sesión es del ENTORNO DE PRUEBAS PÚBLICAS (nueve perfiles, escritura según el rol). Solo muestra el aviso permanente
 *  y el cambio de perfil; las restricciones las aplica el servidor. */
export function isPruebasSession() {
  try { return window.localStorage.getItem(PRUEBAS_KEY) === "1"; } catch { return false; }
}

export function setPruebasSession(on: boolean) {
  try {
    if (on) window.localStorage.setItem(PRUEBAS_KEY, "1");
    else window.localStorage.removeItem(PRUEBAS_KEY);
  } catch { /* sin almacenamiento: sin aviso visual (el servidor sigue aplicando las restricciones) */ }
}

/** Marca de interfaz: la sesión se abrió con el acceso de desarrollo LOCAL (perfiles sintéticos). Solo habilita el atajo «Cambiar de perfil
 *  de prueba» en compilaciones de desarrollo; el servidor no le da ningún significado. */
export function isDevSession() {
  try { return window.localStorage.getItem(DEV_KEY) === "1"; } catch { return false; }
}

export function setDevSession(on: boolean) {
  try {
    if (on) window.localStorage.setItem(DEV_KEY, "1");
    else window.localStorage.removeItem(DEV_KEY);
  } catch { /* sin almacenamiento: no hay atajo */ }
}

/** Pase temporal (válido en el servidor unos minutos) para elegir otro usuario sin volver a escribir la clave. Solo dura la pestaña. */
export function getDemoPase() {
  return window.sessionStorage.getItem(DEMO_PASE_KEY);
}

export function setDemoPase(pase: string | null) {
  if (pase) window.sessionStorage.setItem(DEMO_PASE_KEY, pase);
  else window.sessionStorage.removeItem(DEMO_PASE_KEY);
}

export function readCurrentUser(): CurrentUser | null {
  const raw = window.localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    const candidate = JSON.parse(raw);
    if (!candidate || candidate.id == null) return null;
    return {
      id: Number(candidate.id),
      nombre: String(candidate.nombre || ""),
      apellido: String(candidate.apellido || ""),
      correo: String(candidate.correo || ""),
      rol: ROLES.includes(candidate.rol) ? (candidate.rol as UserRole) : "docente",
      foto_url: candidate.foto_url ? String(candidate.foto_url) : null,
      permisos: Array.isArray(candidate.permisos) ? candidate.permisos.map(String) : [],
    };
  } catch {
    return null;
  }
}

export function readCurrentSemester(): CurrentSemester | null {
  const raw = window.localStorage.getItem(SEMESTER_KEY);
  if (!raw) return null;
  try {
    const semester = JSON.parse(raw);
    const fechaInicio = normalizeDateOnly(semester?.fecha_inicio);
    const fechaFin = normalizeDateOnly(semester?.fecha_fin);
    if (!semester?.codigo || !fechaInicio || !fechaFin) return null;
    return {
      codigo: String(semester.codigo),
      fecha_inicio: fechaInicio,
      fecha_fin: fechaFin,
      numero_semanas:
        Number.isFinite(Number(semester.numero_semanas)) && Number(semester.numero_semanas) > 0
          ? Number(semester.numero_semanas)
          : 16,
    };
  } catch {
    return null;
  }
}

export function saveSession(token: string, user: CurrentUser) {
  window.localStorage.setItem(TOKEN_KEY, token);
  window.localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function saveSessionContext(user: CurrentUser, semester: CurrentSemester | null) {
  window.localStorage.setItem(USER_KEY, JSON.stringify(user));
  if (semester) {
    const fechaInicio = normalizeDateOnly(semester.fecha_inicio);
    const fechaFin = normalizeDateOnly(semester.fecha_fin);
    if (fechaInicio && fechaFin) {
      window.localStorage.setItem(
        SEMESTER_KEY,
        JSON.stringify({ ...semester, fecha_inicio: fechaInicio, fecha_fin: fechaFin })
      );
    } else {
      window.localStorage.removeItem(SEMESTER_KEY);
    }
  } else {
    window.localStorage.removeItem(SEMESTER_KEY);
  }
}

export function clearSession() {
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(USER_KEY);
  window.localStorage.removeItem(SEMESTER_KEY);
  window.localStorage.removeItem(DEV_KEY);
  window.localStorage.removeItem(PRUEBAS_KEY);
  window.google?.accounts.id.disableAutoSelect();
}

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize(config: {
            client_id: string;
            callback(response: { credential?: string }): void;
            cancel_on_tap_outside?: boolean;
          }): void;
          renderButton(
            parent: HTMLElement,
            options: {
              theme?: "outline" | "filled_blue" | "filled_black";
              size?: "large" | "medium" | "small";
              text?: "signin_with" | "signup_with" | "continue_with" | "signin";
              shape?: "rectangular" | "pill" | "circle" | "square";
              width?: number;
              locale?: string;
            }
          ): void;
          disableAutoSelect(): void;
        };
      };
    };
  }
}
