// Permisos del usuario PostgreSQL EXCLUSIVO de la API de integración (solo SELECT). Fuente única del GRANT: este archivo genera el SQL.
//
//   node scripts/integracion-grants.js --rol=proysocial_integracion --imprimir
//        Solo imprime el SQL para revisión (no se conecta).
//   node scripts/integracion-grants.js --rol=proysocial_integracion --confirmar-base=<base> [--aplicar]
//        Se conecta con las variables PG* (un usuario con permiso para otorgar, p. ej. el dueño de los objetos), comprueba que la base
//        conectada sea EXACTAMENTE --confirmar-base, muestra el plan y solo lo ejecuta con --aplicar. En Cloud SQL requiere autorización expresa.
//
// El rol debe existir y crearse aparte, SIN privilegios, con scripts/integracion-rol.js (en Cloud SQL, por SQL como `postgres`; nunca con
// el comando de gcloud que crea usuarios, porque concede cloudsqlsuperuser y la API se negaría a arrancar). Este script nunca crea usuarios ni
// contraseñas.
//
// Qué otorga (mínimo necesario para las 22 operaciones de v1, revisado consulta por consulta):
//   · CONNECT a la base y USAGE en el esquema public.
//   · SELECT de tabla completa solo donde la API necesita todas las columnas sensibles de la tabla o ninguna lo es (TABLAS_LECTURA).
//   · SELECT POR COLUMNA donde la tabla tiene columnas que v1 no usa y que son sensibles (COLUMNAS_LECTURA / COLUMNAS_EXCLUIDAS):
//       usuarios (incluye tipo_documento y numero_documento), entregable_evidencias (solo metadatos), docente_grupo_matriz y docente_responsables.
//   · NADA sobre entregable_eventos (/eventos está fuera de v1 y `detalle` contiene URL y drive_id) ni sobre TABLAS_EXCLUIDAS.
//   · Ajustes del rol en la base: default_transaction_read_only=on y tiempos máximos.
// No otorga INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, CREATE ni pertenencia a roles. Antes de otorgar revoca cualquier permiso
// previo del rol sobre tablas (incluidos los permisos por columna), secuencias, esquema y base.
//
// Campos internos que la API LEE pero NO publica (CAMPOS_INTERNOS_MATRIZ): la matriz de entregables es la misma consulta que usa el panel
// (matrizService.loadMatrixForDocentes) y necesita esas columnas para calcular estados y conteos. La API solo publica derivados: un conteo
// (`evidencias_registradas`), un booleano (`tiene_comentario_revision`) y el estado calculado; nunca el texto ni los enlaces.
import { fileURLToPath } from "node:url";

/** SELECT de tabla completa. */
export const TABLAS_LECTURA = [
  "semestres", "escuelas", "programas", "grupos_matriz", "plantilla_entregables", "docente_entregable_excepciones",
  "proyectos", "proyecto_docentes", "proyecto_semanas", "proyecto_entregables",
];

/** SELECT por columna: exactamente las columnas que leen las consultas de v1 (SELECT, JOIN, WHERE y ORDER BY). */
export const COLUMNAS_LECTURA = {
  usuarios: [
    "id", "nombre", "apellido", "correo", "rol", "estado", "programa_id", "regional", "tipo_docente", "grupo_matriz_id", "creado_en",
    "tipo_documento", "numero_documento",
  ],
  // GET /evidencias (operacion.js, SELECT_EVIDENCIAS y sus filtros).
  entregable_evidencias: [
    "id", "entregable_id", "docente_id", "proyecto_id", "plantilla_id", "semestre", "tipo_enlace", "estado", "envio_numero", "creado_por",
    "creado_en", "reemplazada_en",
  ],
  // personas: semestres asociados, filtro por semestre y relaciones.asignaciones_grupo.
  docente_grupo_matriz: ["id", "docente_id", "grupo_id", "vigente", "desde", "hasta", "origen", "certeza"],
  // /responsables, personas (relaciones y semestres asociados), indicadores por responsable (responsablesService.mapaResponsables).
  docente_responsables: [
    "id", "docente_id", "responsable_id", "tipo", "semestre", "vigente", "inicio", "fin", "asignado_por", "cerrado_por", "creado_en", "actualizado_en",
  ],
};
/** Compatibilidad con el bloque 1. */
export const COLUMNAS_USUARIOS = COLUMNAS_LECTURA.usuarios;

/** Columnas que el rol NO puede leer en las tablas con permiso por columna (las pruebas comprueban que SELECT sobre ellas falla). */
export const COLUMNAS_EXCLUIDAS = {
  usuarios: ["google_sub", "foto_url", "ultimo_acceso", "link_drive"],
  entregable_evidencias: ["url", "url_clave", "drive_id", "titulo"],
  docente_grupo_matriz: ["evidencia", "motivo_cierre", "creado_por", "creado_en", "cerrado_por", "cerrado_en"],
  docente_responsables: ["motivo", "motivo_cierre"],
};

/** Columnas sensibles que la API debe leer para calcular la matriz igual que el panel, sin publicarlas (solo documentación y pruebas). */
export const CAMPOS_INTERNOS_MATRIZ = {
  proyecto_entregables: {
    url_evidencia: "enlaces del docente: estado borrador/no_iniciado y conteo evidencias_registradas",
    comentario_revision: "texto del revisor: solo el booleano tiene_comentario_revision",
    actividad_reportada: "texto del docente: decide si un reporte sin enviar es borrador",
    descripcion_reporte: "texto del docente: decide si un reporte sin enviar es borrador",
    justificacion_exencion: "texto del docente: forma parte de la consulta compartida con el panel; no se publica",
  },
  docente_entregable_excepciones: {
    motivo: "texto administrativo: forma parte de la consulta compartida con el panel; no se publica",
    entregable_override: "texto del entregable personalizado (se publica como `entregable`, igual que la plantilla)",
    descripcion_evidencia_override: "se publica como `descripcion_evidencia`, igual que la plantilla",
    enlace_referencia_override: "enlace de referencia institucional: forma parte de la consulta compartida; no se publica",
  },
  plantilla_entregables: {
    enlace_referencia: "enlace de referencia institucional de la plantilla: forma parte de la consulta compartida; no se publica",
  },
};

// Tablas que el rol NO debe leer (historial con enlaces, operación interna, auditoría o datos técnicos).
export const TABLAS_EXCLUIDAS = [
  "entregable_eventos", "notificaciones", "notificacion_lecturas", "notificacion_correos", "auditoria_eventos", "importaciones_matriz",
  "actualizaciones_masivas_entregables", "docente_grupo_matriz_cambios", "docente_grupo_matriz_incidencias", "schema_migrations",
];

const IDENT = /^[a-z_][a-z0-9_]{1,62}$/;
const q = (ident) => {
  if (!IDENT.test(ident)) throw new Error(`Identificador no permitido: ${ident}`);
  return `"${ident}"`;
};

/** Genera las sentencias para `rol` en `base`. `existentes` limita a las tablas que existen (fase28/29 tienen compuerta). */
export function sentenciasGrant({ rol, base, existentes = [...TABLAS_LECTURA, ...Object.keys(COLUMNAS_LECTURA)], statementTimeout = "30s", ajustesRol = true }) {
  const r = q(rol);
  const tablas = TABLAS_LECTURA.filter((t) => existentes.includes(t));
  const porColumna = Object.entries(COLUMNAS_LECTURA).filter(([t]) => t === "usuarios" || existentes.includes(t));
  const grants = [
    `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${r}`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${r}`,
    `REVOKE ALL ON SCHEMA public FROM ${r}`,
    `REVOKE ALL ON DATABASE ${q(base)} FROM ${r}`,
    `GRANT CONNECT ON DATABASE ${q(base)} TO ${r}`,
    `GRANT USAGE ON SCHEMA public TO ${r}`,
    ...tablas.map((t) => `GRANT SELECT ON TABLE public.${q(t)} TO ${r}`),
    ...porColumna.map(([t, cols]) => `GRANT SELECT (${cols.map(q).join(", ")}) ON TABLE public.${q(t)} TO ${r}`),
  ];
  return ajustesRol ? [...grants, ...sentenciasAjustesRol({ rol, base, statementTimeout })] : grants;
}

/** Ajustes del rol en la base (sesiones de solo lectura y tiempos máximos). Los ejecuta quien administra el rol (en Cloud SQL, quien lo creó). */
export function sentenciasAjustesRol({ rol, base, statementTimeout = "30s" }) {
  const r = q(rol);
  return [
    `ALTER ROLE ${r} IN DATABASE ${q(base)} SET default_transaction_read_only = on`,
    `ALTER ROLE ${r} IN DATABASE ${q(base)} SET statement_timeout = '${/^\d{1,3}s$/.test(statementTimeout) ? statementTimeout : "30s"}'`,
    `ALTER ROLE ${r} IN DATABASE ${q(base)} SET idle_in_transaction_session_timeout = '60s'`,
  ];
}

/** Revocación completa de los permisos del rol en la base conectada (reversión; la ejecuta el dueño de los objetos). */
export function sentenciasRevocar({ rol, base }) {
  const r = q(rol);
  return [
    `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${r}`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${r}`,
    `REVOKE ALL ON SCHEMA public FROM ${r}`,
    `REVOKE ALL ON DATABASE ${q(base)} FROM ${r}`,
  ];
}

/** Revisión previa (solo lectura): el rol existe, no es superusuario, no pertenece a roles ni es dueño de objetos. */
export async function revisarRol(client, rol) {
  const r = (await client.query(`SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = $1`, [rol])).rows[0];
  if (!r) return [`El rol ${rol} no existe: créelo primero (sin privilegios) y vuelva a ejecutar.`];
  const problemas = [];
  if (r.rolsuper || r.rolcreaterole || r.rolcreatedb || r.rolbypassrls) problemas.push("El rol tiene atributos de administración (SUPERUSER/CREATEROLE/CREATEDB/BYPASSRLS).");
  const m = (await client.query(`SELECT g.rolname FROM pg_auth_members a JOIN pg_roles g ON g.oid = a.roleid JOIN pg_roles u ON u.oid = a.member WHERE u.rolname = $1`, [rol])).rows;
  if (m.length) problemas.push(`El rol pertenece a: ${m.map((x) => x.rolname).join(", ")}. Retire esas pertenencias.`);
  const own = (await client.query(`SELECT COUNT(*)::int n FROM pg_class c JOIN pg_roles o ON o.oid = c.relowner WHERE o.rolname = $1`, [rol])).rows[0].n;
  if (own > 0) problemas.push("El rol es dueño de objetos.");
  return problemas;
}

/** Columnas del permiso por columna que no existen en la base (en las tablas presentes). Vacío = el GRANT por columna es aplicable. */
export async function columnasFaltantes(client, existentes) {
  const filas = (await client.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1::text[])`, [Object.keys(COLUMNAS_LECTURA)])).rows;
  const faltan = [];
  for (const [t, cols] of Object.entries(COLUMNAS_LECTURA)) {
    if (t !== "usuarios" && !existentes.includes(t)) continue;
    const hay = new Set(filas.filter((f) => f.table_name === t).map((f) => f.column_name));
    for (const c of cols) if (!hay.has(c)) faltan.push(`${t}.${c}`);
  }
  return faltan;
}

/** Aplica el GRANT en una transacción (usado por las pruebas sobre bases locales desechables y, con autorización, por la CLI). */
export async function aplicarGrantsIntegracion(client, { rol, ajustesRol = true }) {
  const base = (await client.query(`SELECT current_database() AS d`)).rows[0].d;
  const problemas = await revisarRol(client, rol);
  if (problemas.length) throw new Error(problemas.join(" "));
  const existentes = (await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows.map((x) => x.tablename);
  if (!existentes.includes("usuarios")) throw new Error("La tabla usuarios no existe.");
  const faltan = await columnasFaltantes(client, existentes);
  if (faltan.length) throw new Error(`Faltan columnas: ${faltan.join(", ")} (¿migraciones pendientes?).`);
  const sentencias = sentenciasGrant({ rol, base, existentes, ajustesRol });
  await client.query("BEGIN");
  try {
    for (const s of sentencias) await client.query(s);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
  return { base, sentencias, omitidas: [...TABLAS_LECTURA, ...Object.keys(COLUMNAS_LECTURA)].filter((t) => !existentes.includes(t)) };
}

async function cli() {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=").slice(1).join("=");
  const rol = arg("rol");
  if (!rol || !IDENT.test(rol)) { console.error("Indique --rol=<nombre> (minúsculas, dígitos y _)."); process.exit(1); }
  if (process.argv.includes("--imprimir")) {
    for (const s of sentenciasGrant({ rol, base: arg("base") || "proysocial_piloto" })) console.log(`${s};`);
    return;
  }
  const confirmar = arg("confirmar-base");
  if (!confirmar) { console.error("Indique --confirmar-base=<base> (o --imprimir para solo ver el SQL)."); process.exit(1); }
  const { default: pg } = await import("pg");
  await import("dotenv/config");
  if (process.env.DATABASE_URL) { console.error("Rechazado: use variables PG*, no DATABASE_URL."); process.exit(1); }
  const client = new pg.Client();
  await client.connect();
  try {
    const base = (await client.query(`SELECT current_database() AS d`)).rows[0].d;
    if (base !== confirmar) { console.error(`Rechazado: la base conectada es «${base}», no «${confirmar}».`); process.exit(1); }
    const problemas = await revisarRol(client, rol);
    if (problemas.length) { console.error(problemas.join("\n")); process.exit(1); }
    const existentes = (await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows.map((x) => x.tablename);
    const faltan = await columnasFaltantes(client, existentes);
    if (faltan.length) { console.error(`Rechazado: faltan columnas ${faltan.join(", ")} (¿migraciones pendientes?).`); process.exit(1); }
    console.log(`Base ${base} · rol ${rol}. Plan:`);
    for (const s of sentenciasGrant({ rol, base, existentes })) console.log(`  ${s};`);
    if (!process.argv.includes("--aplicar")) { console.log("Simulación: nada aplicado (use --aplicar)."); return; }
    const r = await aplicarGrantsIntegracion(client, { rol });
    console.log(`Aplicado (${r.sentencias.length} sentencias).${r.omitidas.length ? ` Tablas inexistentes omitidas: ${r.omitidas.join(", ")}.` : ""}`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  cli().catch((e) => { console.error(e?.message || e); process.exit(1); });
}
