// Punto de entrada EXCLUSIVO de la API institucional de integración (servicio independiente, p. ej. Cloud Run «proysocial-integraciones»).
//   node backend/src/integraciones/server.js
// Arranque defensivo: el proceso termina con código 1 si
//   · hay variables del modo demostración, del acceso de desarrollo, JWT_SECRET o DATABASE_URL del piloto;
//   · falta la audiencia, la lista de consumidores autorizados, el entorno o la conexión de SOLO LECTURA;
//   · el rol PostgreSQL conectado puede escribir, crear objetos, pertenece a otros roles o no puede leer el documento de identidad;
//   · el entorno «institucional» apunta a una base de pruebas o del piloto.
// No modifica ni importa index.js del piloto.
import { leerConfig } from "./config.js";
import { crearPool, tablaLegible, verificarRolSoloLectura } from "./db.js";
import { crearVerificador } from "./auth.js";
import { crearApp } from "./app.js";

function abortar(motivos) {
  console.error(JSON.stringify({ evento: "integracion_arranque_rechazado", motivos }));
  process.exit(1);
}

async function main() {
  const { config, errores } = leerConfig(process.env);
  if (errores.length) return abortar(errores);

  const pool = crearPool(config.db);
  let verificacion;
  try {
    verificacion = await verificarRolSoloLectura(pool, { entorno: config.entorno, baseEsperada: config.baseEsperada, prefijosSinteticos: config.prefijosSinteticos });
  } catch (error) {
    await pool.end().catch(() => {});
    return abortar([`No se pudo verificar la conexión de solo lectura (${error?.code ?? error?.name ?? "error"}).`]);
  }
  if (verificacion.problemas.length) {
    await pool.end().catch(() => {});
    return abortar(verificacion.problemas);
  }
  const esquema = {
    responsables: await tablaLegible(pool, "docente_responsables"),
    historialGrupos: await tablaLegible(pool, "docente_grupo_matriz"),
  };
  const app = crearApp({ config, db: pool, verificar: crearVerificador({ emisores: config.emisores, audiencias: config.audiencias }), esquema });
  const server = app.listen(config.puerto, "0.0.0.0", () => {
    console.log(JSON.stringify({
      evento: "integracion_arranque", entorno: config.entorno, base: verificacion.base, rol: verificacion.rol, puerto: server.address().port,
      consumidores_activos: config.consumidores.filter((c) => c.activo).length, esquema,
    }));
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  const cerrar = (senal) => {
    console.log(JSON.stringify({ evento: "integracion_cierre", senal }));
    server.close(() => pool.end().finally(() => process.exit(0)));
  };
  process.on("SIGTERM", () => cerrar("SIGTERM"));
  process.on("SIGINT", () => cerrar("SIGINT"));
}

main().catch((error) => abortar([`Error inesperado al arrancar (${error?.name ?? "error"}).`]));
