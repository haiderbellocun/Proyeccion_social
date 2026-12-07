// PRUEBAS PÚBLICAS (DEMO_PRUEBAS_PUBLICAS=true): guardas de arranque, apagado automático ante usuarios no sintéticos y límite de escrituras.
// Solo corre contra una base de ENSAYO llamada proysocial_piloto con fase29/fase30 y la siembra de pruebas aplicada (p. ej. un PostgreSQL
// desechable en Docker). Escribe y borra UNA fila temporal en usuarios. Nunca contra Cloud SQL ni contra el piloto local del equipo.
//
//   set PRUEBAS_PUBLICAS_BASE_ENSAYO=1   (más PGHOST/PGPORT/PGUSER/PGPASSWORD de la base de ensayo; PGDATABASE=proysocial_piloto)
//   node --test --test-concurrency=1 test/integration/pruebas-publicas.integration.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const skip = process.env.PRUEBAS_PUBLICAS_BASE_ENSAYO !== "1" || process.env.PGDATABASE !== "proysocial_piloto"
  ? "Requiere PRUEBAS_PUBLICAS_BASE_ENSAYO=1 y PGDATABASE=proysocial_piloto (base de ensayo)" : false;
const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SECRET = "pruebas-publicas-integracion-secreto-0123456789abcdef";
const REAL = "persona.real.integracion@cun.edu.co";
let puerto = 4371;

const entorno = (extra = {}) => ({
  ...process.env, PORT: String(puerto), NODE_ENV: "production", JWT_SECRET: SECRET, DATABASE_URL: "", STATIC_DIR: "/nonexistent",
  DEMO_ENABLED: "true", DEMO_PRUEBAS_PUBLICAS: "true", DEMO_PUBLIC_READONLY: "", DEMO_OPEN: "", DEMO_ACCESS_KEY: "", DEV_LOGIN_ENABLED: "false",
  EMAIL_ENABLED: "false", SMTP_HOST: "", ALLOWED_ORIGIN: "", DEMO_DATOS_TTL_MS: "0", ...extra,
});

/** Arranca el servidor; devuelve { url, detener } o { codigo, salida } si terminó solo (guarda de arranque). */
function arrancar(extra = {}) {
  const p = puerto++;
  const hijo = spawn(process.execPath, ["src/index.js"], { cwd: BACKEND, env: entorno({ PORT: String(p), ...extra }), stdio: ["ignore", "pipe", "pipe"] });
  let salida = "";
  hijo.stdout.on("data", (d) => { salida += d; });
  hijo.stderr.on("data", (d) => { salida += d; });
  return new Promise((resolve) => {
    hijo.on("exit", (codigo) => resolve({ codigo, salida }));
    const t0 = Date.now();
    const sondear = async () => {
      try {
        if ((await fetch(`http://127.0.0.1:${p}/health`)).ok) return resolve({ url: `http://127.0.0.1:${p}`, detener: () => hijo.kill(), salida: () => salida });
      } catch { /* arrancando */ }
      if (Date.now() - t0 < 15000) setTimeout(sondear, 150);
    };
    sondear();
  });
}
const pedir = async (url, ruta, { tok, method = "GET", body } = {}) => {
  const r = await fetch(`${url}${ruta}`, { method, headers: { "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = {}; try { data = await r.json(); } catch { /* sin JSON */ }
  return { status: r.status, data };
};

test("guardas de arranque: con una configuración insegura el servidor NO arranca (código 1)", { skip }, async () => {
  for (const [extra, motivo] of [
    [{ PGDATABASE: "postgres" }, /no es proysocial_piloto|PGDATABASE debe ser/],
    [{ DEMO_OPEN: "true" }, /incompatible con DEMO_OPEN/],
    [{ DEMO_PUBLIC_READONLY: "true" }, /incompatible con DEMO_PUBLIC_READONLY/],
    [{ EMAIL_ENABLED: "true" }, /EMAIL_ENABLED/],
    [{ DEV_LOGIN_ENABLED: "true" }, /DEV_LOGIN_ENABLED/],
    [{ JWT_SECRET: "corto" }, /JWT_SECRET/],
    [{ DEMO_ENABLED: "false" }, /DEMO_ENABLED/],
  ]) {
    const r = await arrancar(extra);
    if (r.detener) { r.detener(); assert.fail(`arrancó con ${JSON.stringify(extra)}`); }
    assert.equal(r.codigo, 1, JSON.stringify(extra));
    assert.match(r.salida, motivo, JSON.stringify(extra));
  }
});

test("apagado automático: un usuario no sintético cierra el acceso público y las sesiones abiertas", { skip }, async () => {
  const s = await arrancar();
  const db = new pg.Client();
  await db.connect();
  try {
    const sesion = await pedir(s.url, "/auth/demo/sesion", { method: "POST", body: { correo: "coordinacion@proysocial.local" } });
    assert.equal(sesion.status, 200);
    assert.equal((await pedir(s.url, "/auth/me", { tok: sesion.data.token })).status, 200);
    await db.query(`INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ('Persona', 'Real', $1, 'docente', 'activo')`, [REAL]);
    const e = await pedir(s.url, "/auth/demo/estado");
    assert.equal(e.status, 503);
    assert.match(e.data.error, /deshabilitado/);
    assert.equal((await pedir(s.url, "/auth/me", { tok: sesion.data.token })).status, 401, "la sesión abierta deja de valer");
  } finally {
    await db.query(`DELETE FROM usuarios WHERE correo = $1`, [REAL]);
    await db.end();
  }
  assert.equal((await pedir(s.url, "/auth/demo/estado")).status, 200, "se reactiva al volver a datos sintéticos");
  s.detener();
});

test("límite de escrituras por IP: superado, 429 con Retry-After (también para escrituras válidas)", { skip }, async () => {
  const s = await arrancar({ PRUEBAS_ESCRITURAS_IP: "3" });
  try {
    const { data } = await pedir(s.url, "/auth/demo/sesion", { method: "POST", body: { correo: "maria.rodriguez@proysocial.local" } });
    const yo = (await pedir(s.url, "/auth/me", { tok: data.token })).data;
    const estados = [];
    for (let i = 0; i < 4; i += 1) {
      estados.push((await pedir(s.url, "/admin/semestres/2026B/activar", { tok: data.token, method: "PUT", body: {} })).status);
    }
    assert.deepEqual(estados.slice(0, 3), [403, 403, 403], "el docente no entra a administración");
    assert.equal(estados[3], 429);
    const r = await fetch(`${s.url}/docente/${yo.user.id}/notificaciones/leer`, { method: "PATCH", headers: { Authorization: `Bearer ${data.token}`, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get("retry-after")) > 0);
  } finally {
    s.detener();
  }
});

test("la sesión sigue los permisos del rol: el pasante solo lee su alcance y no asigna responsables", { skip }, async () => {
  const s = await arrancar();
  try {
    const { data } = await pedir(s.url, "/auth/demo/sesion", { method: "POST", body: { correo: "auxiliar@proysocial.local" } });
    const yo = (await pedir(s.url, "/auth/me", { tok: data.token })).data;
    assert.equal(yo.user?.rol, "pasante");
    assert.equal(yo.entorno?.tipo, "pruebas");
    assert.ok(!yo.permisos.includes("responsables.asignar"));
    assert.equal((await pedir(s.url, "/admin/responsables/asignaciones", { tok: data.token, method: "PUT", body: { docente_id: 1, tipo: "analista", responsable_id: null, motivo: "Intento del pasante" } })).status, 403);
    assert.equal((await pedir(s.url, "/admin/usuarios", { tok: data.token })).status, 403);
  } finally {
    s.detener();
  }
});

test("respaldo: con los nueve perfiles en la base, el modo de SOLO LECTURA sigue funcionando y no escribe", { skip }, async () => {
  const s = await arrancar({ DEMO_PRUEBAS_PUBLICAS: "", DEMO_PUBLIC_READONLY: "true" });
  try {
    const e = await pedir(s.url, "/auth/demo/estado");
    assert.equal(e.status, 200);
    assert.equal(e.data.publico, true);
    assert.equal(e.data.pruebas, false);
    assert.equal(e.data.usuarios.length, 9);
    const { data } = await pedir(s.url, "/auth/demo/sesion", { method: "POST", body: { correo: "coordinacion@proysocial.local" } });
    assert.equal(data.solo_lectura, true);
    assert.equal((await pedir(s.url, "/admin/seguimiento", { tok: data.token })).status, 200);
    assert.equal((await pedir(s.url, "/admin/responsables/asignaciones", { tok: data.token, method: "PUT", body: {} })).status, 403);
  } finally {
    s.detener();
  }
});
