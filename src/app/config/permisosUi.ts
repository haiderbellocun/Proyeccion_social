// P1-01 · Qué puede ABRIR o EJECUTAR la interfaz según los permisos efectivos de /auth/me (los de backend/src/services/permisos.js).
// No es un segundo RBAC: no define roles ni concede nada; solo nombra, en un único lugar, el permiso que el SERVIDOR exige para cada pantalla
// y acción, para no mostrar botones o enlaces que terminarían en 403 o en «Tu perfil no tiene acceso». El servidor lo vuelve a exigir siempre.
// Sin dependencias del navegador: se prueba con `node --test` (tests/frontend/).

export type ConPermisos = { permisos?: string[]; flujos?: { preaprobacion?: boolean; preaprobacion_incompatible?: boolean } } | null | undefined;

const tiene = (user: ConPermisos, permiso: string) => Boolean(user?.permisos?.includes(permiso));

/** Pantallas administrativas → permiso de su ruta (src/app/routes.tsx usa este mismo mapa). Orden: primera coincidencia. */
export const PANTALLAS_ADMIN: ReadonlyArray<{ ruta: RegExp; permiso: string }> = [
  { ruta: /^\/admin\/?$/, permiso: "panel.global" },
  { ruta: /^\/admin\/revision(\/|$)/, permiso: "revision.consultar" },
  { ruta: /^\/admin\/reportes(\/|$)/, permiso: "panel.global" },
  { ruta: /^\/admin\/avance(\/|$)/, permiso: "seguimiento.consultar" },
  // Fase 7: reportes institucionales con el permiso ya existente reportes.exportar (admin, coordinación, gestor, analista; sin pasante).
  { ruta: /^\/admin\/informes(\/|$)/, permiso: "reportes.exportar" },
  { ruta: /^\/admin\/responsables(\/|$)/, permiso: "responsables.consultar" },
  { ruta: /^\/admin\/docentes\/[^/]+\/matriz(\/|$)/, permiso: "docentes.consultar" },
  { ruta: /^\/admin\/indicadores(\/|$)/, permiso: "panel.global" },
  { ruta: /^\/admin\/importar-matriz(\/|$)/, permiso: "sistema.administrar" },
  { ruta: /^\/admin\/sistema(\/|$)/, permiso: "sistema.administrar" },
];

/** Permiso que exige una ruta de la interfaz (con o sin query). null si no es una pantalla administrativa conocida. */
export function permisoDePantalla(ruta: string): string | null {
  const p = String(ruta || "").split(/[?#]/)[0];
  return PANTALLAS_ADMIN.find((x) => x.ruta.test(p))?.permiso ?? null;
}

/** ¿Mostrar un enlace o botón que lleva a `ruta`? Una ruta administrativa desconocida se oculta (denegación por defecto, como el servidor). */
export function puedeAbrir(user: ConPermisos, ruta: string): boolean {
  if (!String(ruta || "").startsWith("/admin")) return true;
  const permiso = permisoDePantalla(ruta);
  return permiso != null && tiene(user, permiso);
}

/**
 * Acciones con endpoint propio → permiso que el servidor aplica hoy (permisoDeRuta en permisos.js).
 * `notificarDocente`: POST /admin/notificaciones no está en RUTAS_ADMIN ⇒ cae en «sistema.administrar» (solo el administrador técnico).
 * Ampliarlo a otros perfiles es una decisión de negocio pendiente (REQ-05), no un ajuste de interfaz.
 */
export const ACCIONES = Object.freeze({
  notificarDocente: "sistema.administrar",
  decidirRevision: "revision.decidir",
  /** Fase 3: observar es una capacidad propia (hoy, como aprobar, solo del administrador técnico). */
  observarRevision: "revision.observar",
  /** Reapertura de un aprobado: POST /admin/reportes-revision/:id/reabrir. */
  reabrirEntregable: "revision.decidir",
  consultarHistorico: "seguimiento.historico",
  /** Fase 3: ajuste individual (PUT …/excepcion) de un docente del alcance, en el semestre activo, auditado. */
  modificarFechas: "fechas.modificar",
  modificarEntregable: "entregables.modificar",
  /** Restablecer la configuración del grupo (DELETE …/excepcion): sigue siendo solo del administrador técnico. */
  restablecerAjuste: "sistema.administrar",
  /**
   * Fase 4B · Flujo de preaprobación. /auth/me solo incluye estos permisos con el flujo ACTIVO en el backend (variable + fase29/fase31):
   * preaprobar (pasante, admin) = POST …/preaprobar; aprobar definitivamente (analista, admin) = PUT …/:id con estado aprobado.
   * Con el flujo apagado nadie los recibe y la interfaz conserva Aprobar (revision.decidir) y Observar del administrador técnico.
   */
  preaprobarRevision: "revision.preliminar",
  aprobarRevision: "revision.aprobar",
});

export const puedeHacer = (user: ConPermisos, accion: keyof typeof ACCIONES) => tiene(user, ACCIONES[accion]);

/** Fase 4B: ¿el backend informa el flujo de preaprobación ACTIVO? (Solo decide qué se muestra.) */
export const flujoPreaprobacionActivo = (user: ConPermisos) => user?.flujos?.preaprobacion === true;
/** Fase 4B: flujo solicitado sobre un esquema incompatible: el backend rechaza las decisiones (503) hasta corregirlo. */
export const flujoPreaprobacionIncompatible = (user: ConPermisos) => user?.flujos?.preaprobacion_incompatible === true;
