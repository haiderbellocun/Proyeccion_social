// Ejecutor de migraciones: planificación pura + aplicación segura. Lo usa scripts/migrate.js con la lista oficial; las pruebas lo usan con
// listas sintéticas sobre bases desechables.
//
// Reglas (P0-03, docs/PLAN_AJUSTES_DICIEMBRE_2026.md):
//   · Orden determinista: el de la lista explícita (no el del directorio). Archivo inexistente o repetido ⇒ no se aplica NADA (código 2).
//   · Una migración pendiente cuya compuerta no está definida DETIENE la cola: nada posterior se aplica, aunque no tenga compuerta.
//     - Si detrás quedan migraciones que se habrían aplicado (sin compuerta o con su variable definida) ⇒ BLOQUEO DE APLICACIÓN (código 3),
//       con el nombre de la migración responsable y de las bloqueadas.
//     - Si lo único pendiente son compuertas sin definir ⇒ estado normal «Pendiente (NO aplicada)» (código 0), como hasta ahora: el job de
//       despliegue sigue funcionando mientras fase29/fase30 esperan su autorización.
//   · Cada archivo corre en su propia transacción junto con su registro en schema_migrations; si falla ⇒ ROLLBACK de ese archivo, se detiene
//     la cola y se informa cuál falló (código 1). Las ya aplicadas antes quedan registradas.
//   · Un candado consultivo de sesión impide dos ejecuciones simultáneas sobre la misma base (código 4).
//   · --verificar es de solo lectura: corre dentro de BEGIN READ ONLY, no crea schema_migrations ni toma el candado.

export const CODIGOS = Object.freeze({ OK: 0, FALLO: 1, CONFIGURACION: 2, BLOQUEO: 3, EN_CURSO: 4 });

/** Candado consultivo (dos enteros) exclusivo del ejecutor de migraciones. Distinto del de importaciones (74010023). */
export const CANDADO = Object.freeze([74019, 1]);

/**
 * Plan sin efectos. `aplicadas`: Set de nombres registrados; `existentes`: Set de archivos .sql del directorio (null = no se comprueba);
 * `env`: variables de entorno. Estados: aplicada | aplicar | compuerta (espera su variable) | bloqueada (se aplicaría, pero la detiene
 * una compuerta anterior).
 */
export function planificar({ lista, compuertas = {}, aplicadas, existentes = null, env = {} }) {
  const errores = [];
  const advertencias = [];
  const vistos = new Set();
  for (const f of lista) {
    if (vistos.has(f)) errores.push(`La migración ${f} aparece repetida en la lista.`);
    vistos.add(f);
    if (existentes && !existentes.has(f)) errores.push(`La migración ${f} está en la lista pero el archivo no existe.`);
  }
  for (const c of Object.keys(compuertas)) {
    if (!vistos.has(c)) errores.push(`La compuerta ${compuertas[c]} apunta a ${c}, que no está en la lista.`);
  }
  if (existentes) {
    for (const f of [...existentes].sort()) {
      if (!vistos.has(f)) advertencias.push(`El archivo ${f} no está en la lista oficial: no se ejecuta.`);
    }
  }
  for (const n of [...aplicadas].sort()) {
    if (!vistos.has(n)) advertencias.push(`schema_migrations registra ${n}, que este código no conoce.`);
  }

  const pasos = [];
  let detenidaEn = null;
  let hayPendienteAntes = false;
  for (const file of lista) {
    const compuerta = compuertas[file] ?? null;
    const definida = compuerta ? env[compuerta] === "1" : true;
    if (aplicadas.has(file)) {
      if (hayPendienteAntes) advertencias.push(`${file} está registrada aunque una migración anterior sigue pendiente (orden histórico irregular).`);
      pasos.push({ file, estado: "aplicada", compuerta });
      continue;
    }
    hayPendienteAntes = true;
    if (detenidaEn) pasos.push({ file, estado: definida ? "bloqueada" : "compuerta", compuerta });
    else if (!definida) {
      detenidaEn = file;
      pasos.push({ file, estado: "compuerta", compuerta });
    } else pasos.push({ file, estado: "aplicar", compuerta });
  }
  const bloqueadas = pasos.filter((p) => p.estado === "bloqueada").map((p) => p.file);
  return { pasos, detenidaEn, bloqueadas, errores, advertencias };
}

const describir = (p) => {
  if (p.estado === "aplicada") return `APLICADA  ${p.file}`;
  if (p.estado === "aplicar") return `PENDIENTE ${p.file}${p.compuerta ? ` · compuerta ${p.compuerta} DEFINIDA (se aplicaría)` : " (se aplicaría)"}`;
  if (p.estado === "compuerta") return `PENDIENTE ${p.file} · compuerta ${p.compuerta} no definida (se omitiría)`;
  return `BLOQUEADA ${p.file} (se aplicaría, pero la detiene una compuerta anterior)`;
};

async function leerAplicadas(cliente) {
  const t = (await cliente.query(`SELECT to_regclass('schema_migrations') AS t`)).rows[0].t;
  return t ? new Set((await cliente.query(`SELECT nombre FROM schema_migrations`)).rows.map((r) => r.nombre)) : new Set();
}

/** --verificar: SOLO LECTURA (BEGIN READ ONLY … ROLLBACK). Devuelve { codigo, plan }. */
export async function verificar({ pool, lista, compuertas, existentes, env = process.env, log = console.log }) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN READ ONLY");
    const info = (await c.query(`SELECT current_database() AS base, current_user AS usuario`)).rows[0];
    log(`Base: ${info.base} · usuario: ${info.usuario}`);
    const plan = planificar({ lista, compuertas, aplicadas: await leerAplicadas(c), existentes, env });
    await c.query("ROLLBACK");
    for (const e of plan.errores) log(`ERROR     ${e}`);
    for (const p of plan.pasos) if (p.estado !== "aplicada") log(describir(p));
    for (const a of plan.advertencias) log(`AVISO     ${a}`);
    const n = (e) => plan.pasos.filter((p) => p.estado === e).length;
    log(`Aplicadas: ${n("aplicada")} · pendientes: ${plan.pasos.length - n("aplicada")}${plan.bloqueadas.length ? ` · bloqueadas por ${plan.detenidaEn}: ${plan.bloqueadas.length}` : ""}`);
    return { codigo: plan.errores.length ? CODIGOS.CONFIGURACION : CODIGOS.OK, plan };
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Aplica el plan con un solo cliente que mantiene el candado. Devuelve { codigo, aplicadas: [...], plan }. No lanza por errores de SQL. */
export async function migrar({ pool, lista, compuertas, existentes, leerSql, env = process.env, log = console.log, error = console.error }) {
  const c = await pool.connect();
  let candado = false;
  try {
    candado = (await c.query(`SELECT pg_try_advisory_lock($1, $2) AS ok`, CANDADO)).rows[0].ok;
    if (!candado) {
      error("Otra ejecución de migraciones está en curso sobre esta base (candado consultivo ocupado). No se aplicó nada.");
      return { codigo: CODIGOS.EN_CURSO, aplicadas: [], plan: null };
    }
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (nombre TEXT PRIMARY KEY, aplicado_en TIMESTAMP NOT NULL DEFAULT NOW())`);
    const plan = planificar({ lista, compuertas, aplicadas: await leerAplicadas(c), existentes, env });
    for (const a of plan.advertencias) log(`Aviso: ${a}`);
    if (plan.errores.length) {
      for (const e of plan.errores) error(`Error de configuración: ${e}`);
      error("No se aplicó ninguna migración.");
      return { codigo: CODIGOS.CONFIGURACION, aplicadas: [], plan };
    }
    const aplicadas = [];
    for (const p of plan.pasos) {
      if (p.estado === "aplicada") {
        log(`Omitida: ${p.file}`);
        continue;
      }
      if (p.estado === "compuerta" && p.file === plan.detenidaEn) {
        log(`Pendiente (NO aplicada): ${p.file}. Requiere aplicación coordinada con el código nuevo; defina ${p.compuerta}=1 para aplicarla.`);
        continue;
      }
      if (p.estado !== "aplicar") {
        log(`${p.estado === "bloqueada" ? "Bloqueada" : "Pendiente (NO aplicada)"}: ${p.file} (detenida en ${plan.detenidaEn}).`);
        continue;
      }
      const sql = await leerSql(p.file);
      try {
        await c.query("BEGIN");
        await c.query(sql);
        await c.query(`INSERT INTO schema_migrations (nombre) VALUES ($1)`, [p.file]);
        await c.query("COMMIT");
        aplicadas.push(p.file);
        log(`Aplicada: ${p.file}`);
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        const resto = plan.pasos.filter((x) => x.estado !== "aplicada" && x.file !== p.file && !aplicadas.includes(x.file)).map((x) => x.file);
        error(`Falló la migración ${p.file}: ${e.message}`);
        error(`Se revirtió ${p.file} y se detuvo la cola${resto.length ? `; no se aplicaron: ${resto.join(", ")}` : ""}.`);
        return { codigo: CODIGOS.FALLO, aplicadas, plan, fallida: p.file };
      }
    }
    if (plan.bloqueadas.length) {
      error(`BLOQUEO DE APLICACIÓN: ${plan.detenidaEn} está pendiente (defina ${compuertas[plan.detenidaEn]}=1 cuando se autorice) y detiene `
        + `las migraciones posteriores que se habrían aplicado: ${plan.bloqueadas.join(", ")}.`);
      return { codigo: CODIGOS.BLOQUEO, aplicadas, plan };
    }
    return { codigo: CODIGOS.OK, aplicadas, plan };
  } finally {
    if (candado) await c.query(`SELECT pg_advisory_unlock($1, $2)`, CANDADO).catch(() => {});
    c.release();
  }
}
