import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "../src/db.js";
import { CODIGOS, migrar, verificar } from "./migrador.js";
import { migracionesConCompuerta, migrationFiles } from "./migraciones.js";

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
