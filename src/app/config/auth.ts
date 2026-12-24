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
  /** Fase 4B: estado del flujo de preaprobación según el backend (informativo; el servidor lo comprueba en cada decisión). */
  flujos?: { preaprobacion: boolean; preaprobacion_incompatible?: boolean };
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
  /** Fase 2: fecha de referencia (America/Bogota) calculada por el backend en /auth/me. */
  hoy?: string | null;
  /** Fase 2: semana académica calculada por el backend en /auth/me (la interfaz no usa la hora del navegador). */
  semana_actual?: { numero: number | null; estado: string; total_semanas: number | null } | null;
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
      flujos: {
        preaprobacion: candidate.flujos?.preaprobacion === true,
        preaprobacion_incompatible: candidate.flujos?.preaprobacion_incompatible === true,
      },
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
      hoy: normalizeDateOnly(semester?.hoy),
      semana_actual:
        semester?.semana_actual && typeof semester.semana_actual === "object"
          ? {
              numero: Number.isInteger(semester.semana_actual.numero) ? semester.semana_actual.numero : null,
              estado: String(semester.semana_actual.estado ?? ""),
              total_semanas: Number.isInteger(semester.semana_actual.total_semanas) ? semester.semana_actual.total_semanas : null,
            }
          : null,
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

/**
 * P1-02 · Claves de SESIÓN de ProySocial: identidad, contexto del usuario y marcas de acceso. Se borran al cerrar sesión, al cambiar de perfil
 * y cuando el servidor rechaza la sesión, para que la persona siguiente no herede nada. NO incluye preferencias visuales sin datos de sesión
 * («proysocial:sidebar-collapsed», «proysocial:b2-sidebar-open»), ni claves de otras aplicaciones: nunca se usa `clear()`.
 * «proysocial:semestre-consulta» es el semestre elegido en el portal administrativo (lib/semestreConsulta.ts): es contexto del usuario anterior.
 */
export const CLAVES_SESION = Object.freeze({
  local: [TOKEN_KEY, USER_KEY, SEMESTER_KEY, DEMO_KEY, DEV_KEY, PRUEBAS_KEY],
  session: ["proysocial:semestre-consulta", DEMO_PASE_KEY],
});

type Borrable = Pick<Storage, "removeItem"> | null | undefined;

/** Borra las claves de sesión de los almacenamientos dados. `conservarPaseDemo`: solo para «Cambiar de perfil» en la demostración con clave
 *  (el pase temporal de la pestaña permite elegir otro perfil sin volver a escribirla; el servidor lo vence a los pocos minutos). */
export function limpiarAlmacenamientoSesion(local: Borrable, sesion: Borrable, { conservarPaseDemo = false } = {}) {
  const quitar = (s: Borrable, k: string) => {
    try { s?.removeItem(k); } catch { /* almacenamiento bloqueado: nada que borrar */ }
  };
  for (const k of CLAVES_SESION.local) quitar(local, k);
  for (const k of CLAVES_SESION.session) if (!(conservarPaseDemo && k === DEMO_PASE_KEY)) quitar(sesion, k);
}

const almacen = (tipo: "localStorage" | "sessionStorage"): Storage | null => {
  try { return window[tipo]; } catch { return null; }
};

export function clearSession({ conservarPaseDemo = false }: { conservarPaseDemo?: boolean } = {}) {
  limpiarAlmacenamientoSesion(almacen("localStorage"), almacen("sessionStorage"), { conservarPaseDemo });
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
