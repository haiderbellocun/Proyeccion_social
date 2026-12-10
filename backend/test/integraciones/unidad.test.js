// Pruebas SIN base de datos de la API institucional: configuración y arranque defensivo, autenticación (tokens del piloto, algoritmos,
// emisores, audiencias, vencimiento), autorización de lectura completa, cursor, parámetros, límites, auditoría y métodos de solo lectura.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { readFileSync } from "node:fs";
import { leerConfig, validarConsumidores } from "../../src/integraciones/config.js";
import { autorizar, crearAlmacenLlaves, crearVerificador } from "../../src/integraciones/auth.js";
import { codificarCursor, decodificarCursor, lector } from "../../src/integraciones/parametros.js";
import { RECURSOS_IMPLEMENTADOS, crearApp } from "../../src/integraciones/app.js";
import { AUDIENCIA_PRUEBA, CONSUMIDORES_PRUEBA, EMISOR_PRUEBA, crearEmisor, envPrueba } from "./helpers/emisor.js";

let emisor;
let verificar;
before(async () => {
  emisor = await crearEmisor();
  verificar = crearVerificador({ emisores: emisor.emisores, audiencias: [AUDIENCIA_PRUEBA] });
});
after(async () => emisor?.cerrar());

const rechazo401 = async (token, causa) => {
  await assert.rejects(verificar(token), (e) => {
    assert.equal(e.status, 401);
    assert.equal(e.codigo, "no_autenticado");
    if (causa) assert.equal(e.causa, causa);
    return true;
  });
};

// ───────── Configuración y arranque defensivo ─────────

test("config válida con emisor local de pruebas", () => {
  const { errores, config } = leerConfig(envPrueba(emisor));
  assert.deepEqual(errores, []);
  assert.equal(config.entorno, "sintetico");
  assert.equal(config.consumidores.length, 4);
});

for (const [k, v] of [["DEMO_ENABLED", "true"], ["DEMO_OPEN", "true"], ["DEMO_PUBLIC_READONLY", "true"], ["DEMO_PRUEBAS_PUBLICAS", "true"], ["DEV_LOGIN_ENABLED", "true"], ["JWT_SECRET", "x".repeat(40)], ["DATABASE_URL", "postgres://x"]]) {
  test(`arranque rechazado con ${k}`, () => {
    const { errores } = leerConfig(envPrueba(emisor, { [k]: v }));
    assert.ok(errores.some((e) => e.startsWith(k)), errores.join(" | "));
  });
}

test("arranque rechazado sin audiencia, sin consumidores, sin entorno o sin usuario de BD", () => {
  for (const k of ["INTEGRACION_AUDIENCIAS", "INTEGRACION_CONSUMIDORES", "INTEGRACION_ENTORNO", "INTEGRACION_PGUSER", "INTEGRACION_PGDATABASE"]) {
    const env = envPrueba(emisor);
    delete env[k];
    assert.ok(leerConfig(env).errores.length > 0, k);
  }
});

test("no se acepta la audiencia ni el emisor de las sesiones del piloto", () => {
  assert.ok(leerConfig(envPrueba(emisor, { INTEGRACION_AUDIENCIAS: "proysocial-web" })).errores.length);
  assert.ok(leerConfig(envPrueba(emisor, { INTEGRACION_EMISORES: JSON.stringify([{ emisor: "proysocial-api", jwks_uri: "https://x.test/jwks" }]) })).errores.length);
});

test("JWKS por http solo en localhost y nunca en producción", () => {
  assert.ok(leerConfig(envPrueba(emisor, { INTEGRACION_EMISORES: JSON.stringify([{ emisor: "x", jwks_uri: "http://ejemplo.test/jwks" }]) })).errores.length);
  assert.ok(leerConfig(envPrueba(emisor, { NODE_ENV: "production" })).errores.some((e) => /https/.test(e)));
});

test("consumidores: exige permiso de lectura completa, identidad y ids únicos", () => {
  assert.ok(validarConsumidores([{ id: "abc", tipo: "persona", correos: ["a@b.co"], permisos: [] }]).errores.length);
  assert.ok(validarConsumidores([{ id: "abc", tipo: "persona", permisos: ["integracion_lectura_completa"] }]).errores.length);
  assert.ok(validarConsumidores([{ id: "abc", tipo: "robot", correos: ["a@b.co"], permisos: ["integracion_lectura_completa"] }]).errores.length);
  assert.ok(validarConsumidores("no-json").errores.length);
  assert.ok(validarConsumidores([{ id: "abc", tipo: "persona", correos: ["a@b.co"], permisos: ["integracion_lectura_completa"], activo: false }]).errores.length, "sin activos");
});

test("consumidores desde archivo (Secret Manager montado como volumen)", () => {
  const env = envPrueba(emisor, { INTEGRACION_CONSUMIDORES: "", INTEGRACION_CONSUMIDORES_ARCHIVO: "/secretos/consumidores.json" });
  const { errores, config } = leerConfig(env, { leerArchivo: () => JSON.stringify(CONSUMIDORES_PRUEBA) });
  assert.deepEqual(errores, []);
  assert.equal(config.consumidores.length, 4);
});

// ───────── Autenticación ─────────

test("token válido de cuenta de servicio", async () => {
  const p = await verificar(emisor.firmar());
  assert.equal(p.emisor, EMISOR_PRUEBA);
  assert.equal(p.correo, "etl@datos.cun.test");
  assert.equal(p.correo_verificado, true);
});

test("token de sesión del piloto (HS256, iss=proysocial-api, aud=proysocial-web) → 401", async () => {
  const secreto = "s".repeat(48);
  const piloto = jwt.sign({ email: "admin@proysocial.local", role: "admin" }, secreto, { algorithm: "HS256", subject: "1", issuer: "proysocial-api", audience: "proysocial-web", expiresIn: "8h" });
  await rechazo401(piloto, "algoritmo_no_permitido");
});

test("token demo de los nueve perfiles (scope=demo) → 401 aunque fuera RS256", async () => {
  const secreto = "s".repeat(48);
  await rechazo401(jwt.sign({ scope: "demo", role: "admin" }, secreto, { algorithm: "HS256", subject: "1", issuer: "proysocial-api", audience: "proysocial-web" }));
  await rechazo401(emisor.firmar({ scope: "demo" }), "token_del_piloto");
});

test("tokens generados con las funciones REALES del piloto → 401", async () => {
  process.env.JWT_SECRET = "p".repeat(48);
  try {
    const { createSessionToken, createDemoSessionToken } = await import("../../src/middleware/auth.js");
    const usuario = { id: 7, correo: "coordinacion@proysocial.local", rol: "coordinacion" };
    await rechazo401(createSessionToken(usuario));
    await rechazo401(createDemoSessionToken(usuario));
  } finally {
    delete process.env.JWT_SECRET;
  }
});

test("audiencia de otro entorno, emisor ajeno, vencido, nbf futuro, firma con llave no publicada → 401", async () => {
  await rechazo401(emisor.firmar({ aud: "https://proysocial-integraciones-otro-entorno" }), "firma_o_claims_invalidos");
  await rechazo401(emisor.firmar({ iss: "https://emisor-desconocido.test" }), "emisor_no_permitido");
  const t = Math.floor(Date.now() / 1000);
  await rechazo401(emisor.firmar({ iat: t - 7200, exp: t - 120 }), "vencido");
  await rechazo401(emisor.firmar({ nbf: t + 600 }), "aun_no_valido");
  await rechazo401(emisor.firmarConLlaveNoPublicada(), "firma_o_claims_invalidos");
});

test("confusión de algoritmos: alg none y HS256 con la llave pública como secreto → 401", async () => {
  const encab = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT", kid: "llave-prueba-1" })).toString("base64url");
  const cuerpo = Buffer.from(JSON.stringify({ iss: EMISOR_PRUEBA, aud: AUDIENCIA_PRUEBA, sub: "x", exp: 9999999999 })).toString("base64url");
  await rechazo401(`${encab}.${cuerpo}.`, "algoritmo_no_permitido");
  const pem = emisor.publicKey.export({ type: "spki", format: "pem" });
  const hs = jwt.sign({ iss: EMISOR_PRUEBA, aud: AUDIENCIA_PRUEBA, sub: "x" }, pem, { algorithm: "HS256", keyid: "llave-prueba-1" });
  await rechazo401(hs, "algoritmo_no_permitido");
});

test("kid desconocido y token malformado → 401", async () => {
  await rechazo401(emisor.firmar({}, { kidHeader: "otra-llave" }), "llave_desconocida");
  await rechazo401("abc.def", "token_malformado");
  await rechazo401("", "token_ausente");
});

test("el JWKS se guarda en caché (no se descarga en cada petición)", async () => {
  const v = crearVerificador({ emisores: emisor.emisores, audiencias: [AUDIENCIA_PRUEBA], almacen: crearAlmacenLlaves() });
  const antes = emisor.solicitudesJwks;
  for (let i = 0; i < 5; i += 1) await v(emisor.firmar());
  assert.equal(emisor.solicitudesJwks - antes, 1);
});

// ───────── Autorización: lectura completa institucional ─────────

test("autorización: consumidor registrado y activo → lectura completa", async () => {
  const { config } = leerConfig(envPrueba(emisor));
  const c = autorizar(config.consumidores, await verificar(emisor.firmar()));
  assert.equal(c.id, "datos-etl");
  assert.ok(c.permisos.includes("integracion_lectura_completa"));
  const s = autorizar(config.consumidores, await verificar(emisor.firmar({ sub: "1234567890", email: undefined, email_verified: undefined })));
  assert.equal(s.id, "por-sujeto");
});

test("autorización: no registrado, revocado o correo sin verificar → 403", async () => {
  const { config } = leerConfig(envPrueba(emisor));
  for (const claims of [{ email: "otro@cun.test" }, { email: "revocado@cun.test" }, { email: "analista.datos@cun.test", email_verified: false }]) {
    const p = await verificar(emisor.firmar(claims));
    assert.throws(() => autorizar(config.consumidores, p), (e) => e.status === 403 && e.codigo === "cliente_no_autorizado");
  }
});

// ───────── Cursor y parámetros ─────────

test("cursor: ida y vuelta; ligado a recurso y filtros; alterado → 400", () => {
  const c = codificarCursor("personas", 41, { rol: ["docente"] });
  assert.equal(decodificarCursor(c, "personas", { rol: ["docente"] }), 41);
  assert.throws(() => decodificarCursor(c, "programas", { rol: ["docente"] }), (e) => e.codigo === "cursor_invalido");
  assert.throws(() => decodificarCursor(c, "personas", { rol: ["admin"] }), (e) => e.codigo === "cursor_invalido");
  assert.throws(() => decodificarCursor(`${c}x!`, "personas", { rol: ["docente"] }), (e) => e.codigo === "cursor_invalido");
  assert.throws(() => decodificarCursor("eyJ2IjoyfQ", "personas", {}), (e) => e.codigo === "cursor_invalido");
});

test("parámetros: desconocidos, repetidos, límites y valores malformados → 400", () => {
  assert.throws(() => lector({ foo: "1" }, ["rol"]), (e) => e.status === 400);
  assert.throws(() => lector({ rol: ["a", "b"] }, ["rol"]).enumeracion("rol", ["a", "b"]), (e) => e.status === 400);
  for (const v of ["0", "1001", "abc", "-1", "1e3"]) assert.throws(() => lector({ limite: v }, []).limite(), (e) => e.codigo === "limite_invalido");
  assert.equal(lector({ limite: "1000" }, []).limite(), 1000);
  assert.throws(() => lector({ semestre: "2026C" }, ["semestre"]).semestre(), (e) => e.codigo === "semestre_invalido");
  assert.throws(() => lector({ programa_id: "1 OR 1=1" }, ["programa_id"]).id("programa_id"), (e) => e.status === 400);
  assert.throws(() => lector({ ids: Array(102).fill("1").join(",") }, ["ids"]).ids("ids"), (e) => e.status === 400);
  assert.throws(() => lector({ con_documento: "si" }, ["con_documento"]).booleano("con_documento"), (e) => e.status === 400);
});

// ───────── App: métodos, autenticación, límites, auditoría (sin BD) ─────────

function dbQueNoSeUsa() {
  return { query: async () => { throw new Error("la base no debe consultarse en esta prueba"); } };
}

async function levantar({ limites, registrar, db = dbQueNoSeUsa() } = {}) {
  const { config } = leerConfig(envPrueba(emisor));
  if (limites) Object.assign(config.limites, limites);
  const app = crearApp({ config, db, verificar, esquema: { responsables: true, historialGrupos: true }, registrar: registrar ?? (() => {}) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}/integraciones/v1`;
  return { base, cerrar: () => new Promise((r) => server.close(r)) };
}

test("POST, PUT, PATCH y DELETE → 405 con Allow, incluso con token válido", async () => {
  const s = await levantar();
  try {
    for (const metodo of ["POST", "PUT", "PATCH", "DELETE"]) {
      const r = await fetch(`${s.base}/personas`, { method: metodo, headers: { authorization: `Bearer ${emisor.firmar()}`, "content-type": "application/json" }, body: "{}" });
      assert.equal(r.status, 405, metodo);
      assert.equal(r.headers.get("allow"), "GET, HEAD");
      assert.match(r.headers.get("content-type"), /application\/problem\+json/);
    }
  } finally { await s.cerrar(); }
});

test("sin token / token del piloto → 401 sin tocar la base; sin rutas del piloto montadas", async () => {
  const s = await levantar();
  try {
    let r = await fetch(`${s.base}/personas`);
    assert.equal(r.status, 401);
    assert.match(r.headers.get("www-authenticate"), /Bearer/);
    const piloto = jwt.sign({ role: "admin" }, "s".repeat(48), { algorithm: "HS256", subject: "1", issuer: "proysocial-api", audience: "proysocial-web" });
    r = await fetch(`${s.base}/personas`, { headers: { authorization: `Bearer ${piloto}` } });
    assert.equal(r.status, 401);
    const raiz = s.base.replace("/integraciones/v1", "");
    for (const ruta of ["/admin/usuarios", "/docente/1/dashboard", "/auth/me", "/auth/demo/perfiles", "/health", "/"]) {
      r = await fetch(`${raiz}${ruta}`);
      assert.equal(r.status, 404, ruta);
    }
    assert.equal(r.headers.get("x-powered-by"), null);
  } finally { await s.cerrar(); }
});

test("límite por consumidor → 429 con Retry-After (protección operativa)", async () => {
  const db = { query: async () => ({ rows: [{ codigo: "2026B" }] }) };
  const s = await levantar({ limites: { porMinuto: 3 }, db });
  try {
    const token = emisor.firmar();
    const estados = [];
    for (let i = 0; i < 5; i += 1) estados.push((await fetch(`${s.base}/meta`, { headers: { authorization: `Bearer ${token}` } })).status);
    assert.deepEqual(estados, [200, 200, 200, 429, 429]);
    const r = await fetch(`${s.base}/meta`, { headers: { authorization: `Bearer ${token}` } });
    assert.ok(Number(r.headers.get("retry-after")) >= 1);
  } finally { await s.cerrar(); }
});

test("auditoría: identidad, recurso, estado y duración; sin token ni valores de filtros", async () => {
  const lineas = [];
  const s = await levantar({ registrar: (l) => lineas.push(l) });
  try {
    const token = emisor.firmar();
    await fetch(`${s.base}/personas?tipo_documento=CC&numero_documento=0099912345`, { headers: { authorization: `Bearer ${token}` } }).catch(() => {});
    await fetch(`${s.base}/personas`);
    const texto = JSON.stringify(lineas);
    assert.ok(!texto.includes("0099912345"), "no registra el documento");
    assert.ok(!texto.includes(token.slice(-20)), "no registra el token");
    const sinToken = lineas.find((l) => l.estado_http === 401);
    assert.equal(sinToken.causa_rechazo, "token_ausente");
    assert.ok(lineas.every((l) => l.solicitud_id && l.evento === "integracion_consulta" && typeof l.duracion_ms === "number"));
  } finally { await s.cerrar(); }
});

test("el middleware del piloto rechaza un token de la API institucional (aislamiento en ambos sentidos)", async () => {
  process.env.JWT_SECRET = "p".repeat(48);
  try {
    const { requireAuth } = await import("../../src/middleware/auth.js");
    const token = emisor.firmar();
    let estado = null;
    const res = { status(c) { estado = c; return this; }, json() { return this; }, set() { return this; } };
    await requireAuth({ get: (h) => (h === "authorization" ? `Bearer ${token}` : ""), method: "GET", originalUrl: "/admin/usuarios" }, res, () => { estado = 200; });
    assert.equal(estado, 401);
  } finally {
    delete process.env.JWT_SECRET;
  }
});

test("contrato: las operaciones marcadas «implementado» en el OpenAPI son exactamente las que publica la API", () => {
  const yaml = readFileSync(new URL("../../../docs/api-institucional/openapi-v1.yaml", import.meta.url), "utf8");
  const implementadas = [];
  let ruta = null;
  let metodo = null;
  for (const linea of yaml.split(/\r?\n/)) {
    const m = linea.match(/^  (\/[^:]*):\s*$/);
    if (m) { ruta = m[1]; metodo = null; }
    const mm = linea.match(/^    (get|post|put|patch|delete|head):\s*$/);
    if (mm) metodo = mm[1].toUpperCase();
    if (/^components:/.test(linea)) ruta = null;
    if (ruta && metodo && /^\s+x-estado: implementado\s*$/.test(linea)) implementadas.push(`${metodo} ${ruta}`);
  }
  assert.deepEqual([...implementadas].sort(), [...RECURSOS_IMPLEMENTADOS].sort());
});

// ───────── Modos de entorno (piloto sintético / institucional) ─────────

test("base esperada obligatoria y coincidente con la conexión", () => {
  const sin = envPrueba(emisor);
  delete sin.INTEGRACION_BASE_ESPERADA;
  assert.ok(leerConfig(sin).errores.some((e) => /BASE_ESPERADA es obligatoria/.test(e)));
  assert.ok(leerConfig(envPrueba(emisor, { INTEGRACION_BASE_ESPERADA: "proysocial_dev" })).errores.some((e) => /no coincide/.test(e)));
});

test("modo sintético solo con bases sintéticas; institucional nunca con ellas; ninguna base ajena a ProySocial", () => {
  const conBase = (entorno, base) => leerConfig(envPrueba(emisor, { INTEGRACION_ENTORNO: entorno, INTEGRACION_PGDATABASE: base, INTEGRACION_BASE_ESPERADA: base })).errores;
  assert.deepEqual(conBase("sintetico", "proysocial_piloto"), []);
  assert.deepEqual(conBase("sintetico", "proysocial_itest_20261210_123"), []);
  assert.ok(conBase("sintetico", "proysocial_institucional").length, "sintético sobre una base no sintética");
  assert.ok(conBase("institucional", "proysocial_piloto").length);
  assert.ok(conBase("institucional", "proysocial_test").length);
  assert.ok(conBase("institucional", "proysocial_itest_20261210_123").length);
  assert.deepEqual(conBase("institucional", "proysocial_institucional"), []);
  for (const ajena of ["sipra", "sipra_produccion", "postgres", "proysocial", "PROYSOCIAL_PILOTO"]) {
    assert.ok(conBase("institucional", ajena).some((e) => /no es de ProySocial/.test(e)), ajena);
    assert.ok(conBase("sintetico", ajena).some((e) => /no es de ProySocial/.test(e)), ajena);
  }
});

test("la audiencia genérica de gcloud no se acepta (tokens de usuario sin --audiences)", () => {
  assert.ok(leerConfig(envPrueba(emisor, { INTEGRACION_AUDIENCIAS: "32555940559.apps.googleusercontent.com" })).errores.length);
});

// ───────── Búsqueda segura por documento ─────────

function espiarConsola() {
  const lineas = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => { lineas.push(a.map(String).join(" ")); };
  return { lineas, restaurar: () => Object.assign(console, orig) };
}

test("POST /personas/buscar: es la única operación POST; los demás métodos siguen rechazados", async () => {
  const s = await levantar();
  try {
    const token = emisor.firmar();
    let r = await fetch(`${s.base}/personas/buscar`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tipo_documento: "CC", numero_documento: "0099900101" }) });
    assert.equal(r.status, 401, "sin token");
    r = await fetch(`${s.base}/personas/buscar`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get("allow"), "POST");
    for (const m of ["PUT", "PATCH", "DELETE"]) {
      r = await fetch(`${s.base}/personas/buscar`, { method: m, headers: { authorization: `Bearer ${token}` } });
      assert.equal(r.status, 405, m);
    }
    for (const ruta of ["/personas", "/entregables", "/meta", "/personas/1"]) {
      r = await fetch(`${s.base}${ruta}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
      assert.equal(r.status, 405, ruta);
    }
    r = await fetch(`${s.base}/personas/buscar`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" }, body: "CC 0099900101" });
    assert.equal(r.status, 415);
    r = await fetch(`${s.base}/personas/buscar`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tipo_documento: "CC", numero_documento: "9".repeat(2000) }) });
    assert.equal(r.status, 413);
    r = await fetch(`${s.base}/personas/buscar`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tipo_documento: "CC", numero_documento: 99900101 }) });
    assert.equal(r.status, 400, "número JSON (perdería ceros) rechazado");
    r = await fetch(`${s.base}/personas/buscar`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tipo_documento: "CC", numero_documento: "0099900101", sql: "x" }) });
    assert.equal(r.status, 400, "campos extra rechazados");
  } finally { await s.cerrar(); }
});

test("documentos en la URL → 400 antes de autenticar; ni la respuesta ni los logs ni la auditoría repiten el número", async () => {
  const DOC = "0099977123";
  const auditoria = [];
  const espia = espiarConsola();
  const s = await levantar({ registrar: (l) => auditoria.push(l) });
  try {
    const token = emisor.firmar();
    const casos = [
      `/personas?numero_documento=${DOC}`, `/personas?tipo_documento=CC&numero_documento=${DOC}`, `/personas?documento=${DOC}`,
      `/personas/documento?tipo_documento=CC&numero_documento=${DOC}`, `/entregables?NUMERO_DOCUMENTO=${DOC}`,
    ];
    for (const c of casos) {
      for (const tk of [token, null]) {
        const r = await fetch(`${s.base}${c}`, { headers: tk ? { authorization: `Bearer ${tk}` } : {} });
        assert.equal(r.status, 400, c);
        const t = await r.text();
        assert.match(t, /documento_en_url/);
        assert.ok(!t.includes(DOC), `respuesta sin el número: ${c}`);
      }
    }
    // En un segmento de ruta: no se confunde con un id (ceros a la izquierda) y la ruta registrada/devuelta se enmascara.
    for (const seg of [DOC, "AB00999C7"]) {
      const r = await fetch(`${s.base}/personas/${seg}`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(r.status, 400);
      assert.ok(!(await r.text()).includes(seg));
    }
    // Búsqueda POST con cuerpo malformado o válido: el número nunca sale.
    await fetch(`${s.base}/personas/buscar`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: `{"tipo_documento":"CC","numero_documento":"${DOC}"` });
    await fetch(`${s.base}/personas/buscar`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tipo_documento: "XX", numero_documento: DOC }) });
  } finally {
    await s.cerrar();
    espia.restaurar();
  }
  const todo = JSON.stringify(auditoria) + espia.lineas.join("\n");
  assert.ok(!todo.includes(DOC), "ningún log ni auditoría contiene el número");
  assert.ok(!todo.includes("AB00999C7"));
  assert.ok(auditoria.some((l) => l.estado_http === 400 && l.recurso.includes("/personas/:id")));
});
