import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "../src/db.js";
import { CODIGOS, migrar, verificar } from "./migrador.js";

const migrationFiles = [
  "fase1_esquema_base.sql",
  "fase2_indicadores.sql",
  "fase2b_perfil_por_docente.sql",
  "fase2c_catalogo_sin_duplicados.sql",
  "fase3a_evidencia_entregable.sql",
  "add_entregable_completado.sql",
  "fase4_convenios_split.sql",
  "fase4_matriz_grupos_plantillas.sql",
  "fase4_seed_grupos_plantillas.sql",
  "fase5_reportes_revision.sql",
  "fase6_reportes_campos_docente.sql",
  "fase7_grupo7.sql",
  "fase7_grupo7_plantillas.sql",
  "fase7_fix_grupos_2_6_13.sql",
  "fase7_fix_grupo2_completo.sql",
  "fase7_grupo15_plantillas_completas.sql",
  "fase8_borrador_estado.sql",
  "fase9_grupos_semestre.sql",
  "fase10_fix_estado_revision.sql",
  "fase13_google_auth_sin_password.sql",
  "fase14_notificaciones.sql",
  "fase15_integridad_semestres.sql",
  "fase16_integridad_programas.sql",
  "fase17_modelo_canonico.sql",
  "fase18_escuelas.sql",
  "fase19_entregables_operativos.sql",
  "fase20_notificaciones_interactivas.sql",
  "fase21_correos_notificaciones.sql",
  "fase22_bloque1_seguimiento.sql",
  "fase23_importacion_matrices.sql",
  "fase24_entregables_transversales.sql",
  "fase25_importacion_trazabilidad.sql",
  "fase26_evidencias.sql",
  "fase27_acceso_evidencias.sql",
  "fase28_docente_grupo_matriz.sql",
  "fase29_roles_responsables.sql",
  "fase30_documento_identidad.sql",
];

// Migraciones que NO se aplican por accidente: requieren una variable de entorno explícita porque deben desplegarse de forma
// coordinada con el código que las usa (aplicación A+B del historial docente–grupo; ver docs/BACKEND_BLOQUE3B_FASE_B.md).
// Sin la variable, el ejecutor la deja «Pendiente (NO aplicada)», no la registra y SE DETIENE ahí: ninguna migración posterior se aplica.
// Si detrás hay migraciones que sí se habrían aplicado, termina con código 3 (bloqueo de aplicación). Reglas completas en scripts/migrador.js.
const migracionesConCompuerta = {
  "fase28_docente_grupo_matriz.sql": "PROYSOCIAL_APLICAR_FASE28",
  // Observaciones del piloto (docs/MEJORAS_PROYSOCIAL_OBSERVACIONES_PILOTO.md): requieren aprobación institucional de roles, permisos y
  // tratamiento del documento de identidad antes de aplicarse fuera de proysocial_test.
  "fase29_roles_responsables.sql": "PROYSOCIAL_APLICAR_FASE29",
  "fase30_documento_identidad.sql": "PROYSOCIAL_APLICAR_FASE30",
};

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, "../migrations");

// Códigos de salida: 0 correcto (o solo compuertas pendientes sin nada detrás) · 1 falló una migración (revertida) o error de conexión ·
// 2 configuración inválida (no se aplicó nada) · 3 bloqueo de aplicación · 4 otra ejecución en curso.
// --verificar: SOLO LECTURA (BEGIN READ ONLY); muestra el plan (aplicadas, pendientes, compuertas, bloqueadas) y sale con 0 (2 si la lista es inválida).
async function main() {
  const existentes = new Set((await readdir(migrationsDir)).filter((n) => n.endsWith(".sql")));
  const comun = { pool, lista: migrationFiles, compuertas: migracionesConCompuerta, existentes };
  if (process.argv.includes("--verificar")) {
    const { codigo } = await verificar(comun);
    console.log("Verificación terminada (sin cambios).");
    return codigo;
  }
  const { codigo } = await migrar({ ...comun, leerSql: (file) => readFile(path.join(migrationsDir, file), "utf8") });
  if (codigo === CODIGOS.OK) console.log("Migraciones completadas.");
  return codigo;
}

main()
  .then((codigo) => {
    process.exitCode = codigo;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = CODIGOS.FALLO;
  })
  .finally(() => pool.end());
