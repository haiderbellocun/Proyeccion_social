import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "../src/db.js";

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
// Sin la variable, el ejecutor la OMITE con un aviso y continúa; no falla ni la registra en schema_migrations.
const migracionesConCompuerta = {
  "fase28_docente_grupo_matriz.sql": "PROYSOCIAL_APLICAR_FASE28",
  // Observaciones del piloto (docs/MEJORAS_PROYSOCIAL_OBSERVACIONES_PILOTO.md): requieren aprobación institucional de roles, permisos y
  // tratamiento del documento de identidad antes de aplicarse fuera de proysocial_test.
  "fase29_roles_responsables.sql": "PROYSOCIAL_APLICAR_FASE29",
  "fase30_documento_identidad.sql": "PROYSOCIAL_APLICAR_FASE30",
};

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, "../migrations");

/**
 * --verificar: SOLO LECTURA. Muestra la base conectada, el rol, y cada migración como aplicada / pendiente / pendiente con compuerta (y si su
 * variable está definida en esta sesión). No crea schema_migrations ni aplica nada. Sale con código 0.
 */
async function verificar() {
  const info = (await pool.query(`SELECT current_database() AS base, current_user AS usuario, to_regclass('schema_migrations') AS tabla`)).rows[0];
  console.log(`Base: ${info.base} · usuario: ${info.usuario}`);
  const aplicadas = info.tabla ? new Set((await pool.query(`SELECT nombre FROM schema_migrations`)).rows.map((r) => r.nombre)) : new Set();
  const conocidas = new Set(migrationFiles);
  const pendientes = [];
  for (const file of migrationFiles) {
    if (aplicadas.has(file)) continue;
    const compuerta = migracionesConCompuerta[file];
    pendientes.push(file);
    console.log(`PENDIENTE  ${file}${compuerta ? ` · compuerta ${compuerta} ${process.env[compuerta] === "1" ? "DEFINIDA (se aplicaría)" : "no definida (se omitiría)"}` : ""}`);
  }
  const extra = [...aplicadas].filter((n) => !conocidas.has(n));
  console.log(`Aplicadas: ${aplicadas.size} · pendientes: ${pendientes.length}${extra.length ? ` · registradas que este código no conoce: ${extra.join(", ")}` : ""}`);
}

async function migrate() {
  if (process.argv.includes("--verificar")) return verificar();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      nombre TEXT PRIMARY KEY,
      aplicado_en TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);

  for (const file of migrationFiles) {
    const applied = await pool.query(
      "SELECT 1 FROM schema_migrations WHERE nombre = $1",
      [file]
    );
    if (applied.rowCount > 0) {
      console.log(`Omitida: ${file}`);
      continue;
    }

    const compuerta = migracionesConCompuerta[file];
    if (compuerta && process.env[compuerta] !== "1") {
      console.log(`Pendiente (NO aplicada): ${file}. Requiere aplicación coordinada con el código nuevo; defina ${compuerta}=1 para aplicarla.`);
      continue;
    }

    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (nombre) VALUES ($1)",
        [file]
      );
      await client.query("COMMIT");
      console.log(`Aplicada: ${file}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Falló la migración ${file}: ${error.message}`, { cause: error });
    } finally {
      client.release();
    }
  }
}

migrate()
  .then(() => {
    console.log(process.argv.includes("--verificar") ? "Verificación terminada (sin cambios)." : "Migraciones completadas.");
    process.exitCode = 0;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
