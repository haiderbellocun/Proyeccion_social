// Bases admitidas por las suites de integración con escritura.
//   · proysocial_test: la base de pruebas habitual (contiene además el conjunto sintético persistente de la revisión local).
//   · proysocial_itest_<marca>: base TEMPORAL y desechable creada por scripts/test-aislado.js, solo si PROYSOCIAL_TEST_AISLADA=1.
// Siempre servidor local, sin DATABASE_URL ni Cloud SQL; cada suite verifica además current_database() antes de escribir.
export const PREFIJO_AISLADA = "proysocial_itest_";
export const RE_AISLADA = /^proysocial_itest_[0-9]{14}_[0-9]{1,7}$/;

export function esBasePruebas(nombre, env = process.env) {
  if (nombre === "proysocial_test") return true;
  return env.PROYSOCIAL_TEST_AISLADA === "1" && RE_AISLADA.test(String(nombre || ""));
}

/** Guardas comunes: base admitida + servidor local + sin conexión remota. */
export function entornoPruebasOk(env = process.env) {
  return (
    esBasePruebas(env.PGDATABASE, env) &&
    ["localhost", "127.0.0.1", "::1"].includes(env.PGHOST || "localhost") &&
    !env.DATABASE_URL &&
    !env.INSTANCE_CONNECTION_NAME
  );
}
