// Guardas de las bases de integración (helpers/base-pruebas.js): la base temporal solo se admite con la variable explícita y el patrón exacto.
import test from "node:test";
import assert from "node:assert/strict";
import { entornoPruebasOk, esBasePruebas } from "./integration/helpers/base-pruebas.js";

test("proysocial_test siempre; base temporal solo con PROYSOCIAL_TEST_AISLADA=1 y patrón exacto", () => {
  assert.equal(esBasePruebas("proysocial_test", {}), true);
  assert.equal(esBasePruebas("proysocial_itest_20261202165532_52364", {}), false);
  assert.equal(esBasePruebas("proysocial_itest_20261202165532_52364", { PROYSOCIAL_TEST_AISLADA: "1" }), true);
  for (const n of ["proysocial_dev", "proysocial_piloto", "app_proyecion", "proysocial_itest_x", "proysocial_itest_2026_1", "proysocial_itest_20261202165532_52364;drop", "postgres"]) {
    assert.equal(esBasePruebas(n, { PROYSOCIAL_TEST_AISLADA: "1" }), false, n);
  }
  assert.equal(entornoPruebasOk({ PGDATABASE: "proysocial_test", DATABASE_URL: "postgres://remoto" }), false);
  assert.equal(entornoPruebasOk({ PGDATABASE: "proysocial_test", PGHOST: "db.remoto" }), false);
});
