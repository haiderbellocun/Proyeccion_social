// Observaciones del piloto · Etapa D: documento de identidad (R6). PostgreSQL REAL, solo `proysocial_test` con fase29 y fase30.
// Identificadores FICTICIOS (prefijo 999…/TSTDOC): no corresponden a personas reales.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.JWT_SECRET ||= "pruebas-documento-identidad-secreto-largo-0123456789";
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";

const DB_OK =
  process.env.PGDATABASE === "proysocial_test" &&
  ["localhost", "127.0.0.1", "::1"].includes(process.env.PGHOST || "localhost") &&
  !process.env.DATABASE_URL &&
  !process.env.INSTANCE_CONNECTION_NAME;
const skip = DB_OK ? false : "Solo con PGDATABASE=proysocial_test en el servidor local";

const { pool } = await import("../../src/db.js");
const { createSessionToken, publicUser } = await import("../../src/middleware/auth.js");
const { SA, M, montar, desmontar } = await import("./helpers/fixture-seguimiento.js");

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 4346;
const API = `http://127.0.0.1:${PORT}`;
const FICTICIO = "0099900123"; // con ceros iniciales: debe conservarse
let ctx = {};
let server;
let salidaServidor = "";
const tok = {};
const q = async (sql, params = []) => (await pool.query(sql, params)).rows;
const api = async (ruta, t, { method = "GET", body } = {}) => {
  const r = await fetch(`${API}${ruta}`, {
    method,
    headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const texto = await r.text();
  let data = {};
  try { data = JSON.parse(texto); } catch { /* sin cuerpo JSON */ }
  return { status: r.status, data, texto };
};
const cuerpoUsuario = (u, extra = {}) => ({ nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol, ...extra });

before(async () => {
  if (!DB_OK) return;
  assert.equal((await q("SELECT current_database() AS d"))[0].d, "proysocial_test");
  const cols = (await q(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'usuarios' AND column_name IN ('tipo_documento','numero_documento') ORDER BY 1`));
  assert.deepEqual(cols.map((c) => [c.column_name, c.data_type]), [["numero_documento", "character varying"], ["tipo_documento", "character varying"]], "fase30 aplicada y columnas de TEXTO");
  ctx = await montar(pool);
  const mk = async (n, rol) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Doc', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.${n}@test.local`.toLowerCase(), rol]
  ))[0];
  ctx.r = { coord: await mk("CoordDoc", "coordinacion"), ana: await mk("AnaDoc", "analista"), pas: await mk("PasDoc", "pasante") };
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
  tok.admin = tk(ctx.admin);
  for (const [k, u] of Object.entries(ctx.r)) tok[k] = tk(u);
  tok.d1 = tk(ctx.u.d1);
  server = spawn(process.execPath, ["src/index.js"], {
    cwd: backendDir,
    env: { ...process.env, PORT: String(PORT), ALLOWED_ORIGIN: "http://localhost:5173", STATIC_DIR: "/nonexistent", DEV_LOGIN_ENABLED: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (b) => { salidaServidor += b.toString(); });
  server.stderr.on("data", (b) => { salidaServidor += b.toString(); });
  for (let i = 0; i < 100; i += 1) {
    try { if ((await fetch(`${API}/health`)).ok) break; } catch { /* iniciando */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  // d1 (docente) con analista y pasante asignados, para comprobar la exposición por perfil dentro del alcance.
  for (const [tipo, r] of [["analista", ctx.r.ana], ["pasante", ctx.r.pas]]) {
    const x = await api(`/admin/responsables/asignaciones`, tok.admin, { method: "PUT", body: { semestre: SA, docente_id: ctx.u.d1.id, tipo, responsable_id: r.id, motivo: "Fixture de documento" } });
    assert.equal(x.status, 200);
  }
});
after(async () => {
  server?.kill();
  if (DB_OK) {
    await desmontar(pool, ctx);
    assert.equal((await q(`SELECT COUNT(*)::int n FROM usuarios WHERE correo ILIKE $1`, [`${M}.%`]))[0].n, 0);
  }
  await pool.end();
});

test("D1. Validación y normalización: texto, ceros iniciales, tipos distintos y entradas inválidas", { skip }, async () => {
  const d1 = ctx.u.d1;
  const put = (extra) => api(`/admin/usuarios/${d1.id}`, tok.admin, { method: "PUT", body: cuerpoUsuario({ ...d1, apellido: "Seguimiento" }, { tipo_documento: "CC", ...extra }) });
  const ok = await put({ numero_documento: FICTICIO });
  assert.equal(ok.status, 200, ok.texto);
  assert.deepEqual((await q(`SELECT tipo_documento, numero_documento FROM usuarios WHERE id = $1`, [d1.id]))[0], { tipo_documento: "CC", numero_documento: FICTICIO });
  // Separadores habituales se normalizan; nada se «limpia» en silencio si trae otros caracteres.
  assert.equal((await put({ numero_documento: "0.099.900-123" })).status, 200);
  assert.equal((await q(`SELECT numero_documento FROM usuarios WHERE id = $1`, [d1.id]))[0].numero_documento, FICTICIO);
  for (const [extra, codigo] of [
    [{ numero_documento: 99900123 }, "DOCUMENTO_INVALIDO"], // número JSON: perdería ceros iniciales
    [{ numero_documento: "99900ABC" }, "DOCUMENTO_INVALIDO"], // CC solo dígitos
    [{ numero_documento: "12" }, "DOCUMENTO_INVALIDO"], // demasiado corto
    [{ numero_documento: "999<script>" }, "DOCUMENTO_INVALIDO"],
    [{ tipo_documento: "XX", numero_documento: "123456" }, "DOCUMENTO_INVALIDO"],
    [{ numero_documento: "" }, "DOCUMENTO_INCOMPLETO"],
  ]) {
    const r = await put(extra);
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.equal(r.data.codigo, codigo, JSON.stringify(extra));
  }
  assert.equal((await q(`SELECT numero_documento FROM usuarios WHERE id = $1`, [d1.id]))[0].numero_documento, FICTICIO, "un intento inválido no cambia nada");
  // Pasaporte: alfanumérico en mayúsculas.
  const d2 = ctx.u.d2;
  const pa = await api(`/admin/usuarios/${d2.id}`, tok.admin, { method: "PUT", body: cuerpoUsuario({ ...d2, apellido: "Seguimiento" }, { tipo_documento: "pa", numero_documento: "tstdoc 99-01" }) });
  assert.equal(pa.status, 200, pa.texto);
  assert.equal((await q(`SELECT numero_documento FROM usuarios WHERE id = $1`, [d2.id]))[0].numero_documento, "TSTDOC9901");
  // La base rechaza un número mal formado aunque la escritura sea manual.
  await assert.rejects(q(`UPDATE usuarios SET tipo_documento = 'CC', numero_documento = '12 34' WHERE id = $1`, [d2.id]), /chk_usuarios_documento/);
  await assert.rejects(q(`UPDATE usuarios SET tipo_documento = 'CC', numero_documento = NULL WHERE id = $1`, [d2.id]), /chk_usuarios_documento/);
});

test("D2. Unicidad por (tipo, número); retirar el documento; usuarios existentes quedan sin documento (no se inventa)", { skip }, async () => {
  const d3 = ctx.u.d3;
  const dup = await api(`/admin/usuarios/${d3.id}`, tok.admin, { method: "PUT", body: cuerpoUsuario({ ...d3, apellido: "Seguimiento" }, { tipo_documento: "CC", numero_documento: FICTICIO }) });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.codigo, "DOCUMENTO_DUPLICADO");
  const otroTipo = await api(`/admin/usuarios/${d3.id}`, tok.admin, { method: "PUT", body: cuerpoUsuario({ ...d3, apellido: "Seguimiento" }, { tipo_documento: "CE", numero_documento: FICTICIO }) });
  assert.equal(otroTipo.status, 200, "mismo número con otro tipo es otro documento");
  const retirar = await api(`/admin/usuarios/${d3.id}`, tok.admin, { method: "PUT", body: cuerpoUsuario({ ...d3, apellido: "Seguimiento" }, { tipo_documento: null, numero_documento: null }) });
  assert.equal(retirar.status, 200);
  assert.deepEqual((await q(`SELECT tipo_documento, numero_documento FROM usuarios WHERE id = $1`, [d3.id]))[0], { tipo_documento: null, numero_documento: null });
  // Editar sin enviar los campos no toca el documento guardado.
  const d1 = ctx.u.d1;
  assert.equal((await api(`/admin/usuarios/${d1.id}`, tok.admin, { method: "PUT", body: cuerpoUsuario({ ...d1, apellido: "Seguimiento" }) })).status, 200);
  assert.equal((await q(`SELECT numero_documento FROM usuarios WHERE id = $1`, [d1.id]))[0].numero_documento, FICTICIO);
  // Ningún usuario recibió un documento que no se registró explícitamente.
  const con = await q(`SELECT correo FROM usuarios WHERE numero_documento IS NOT NULL AND correo ILIKE $1 ORDER BY correo`, [`${M}.%`]);
  assert.deepEqual(con.map((x) => x.correo), [ctx.u.d1.correo, ctx.u.d2.correo].sort());
  // Alta con documento.
  const alta = await api(`/admin/usuarios`, tok.admin, { method: "POST", body: { nombres: `${M}_Alta`, apellidos: "Doc", correo: `${M}.altadoc@test.local`.toLowerCase(), rol: "docente", tipo_documento: "PPT", numero_documento: "tstdoc0001" } });
  assert.equal(alta.status, 201, alta.texto);
  assert.equal((await q(`SELECT numero_documento FROM usuarios WHERE correo = $1`, [`${M}.altadoc@test.local`.toLowerCase()]))[0].numero_documento, "TSTDOC0001");
});

test("D3. Auditoría del documento sin el número", { skip }, async () => {
  const aud = await q(`SELECT accion, detalle::text AS d FROM auditoria_eventos WHERE accion LIKE 'usuario.documento%' AND entidad_id = ANY($1::text[])`, [[String(ctx.u.d1.id), String(ctx.u.d3.id)]]);
  assert.ok(aud.some((a) => a.accion === "usuario.documento_actualizado"));
  assert.ok(aud.some((a) => a.accion === "usuario.documento_retirado"));
  assert.ok(aud.every((a) => !a.d.includes(FICTICIO) && !a.d.includes("99900123")), "la auditoría no guarda el número");
});

test("D4. Exposición por perfil: completo (admin/coordinación), enmascarado (analista), nada (pasante, docente, sesión, listados)", { skip }, async () => {
  const id = ctx.u.d1.id;
  const det = (t) => api(`/admin/seguimiento/docentes/${id}?semestre=${SA}`, t);
  assert.deepEqual((await det(tok.coord)).data.docente.documento, { tipo: "CC", numero: FICTICIO, completo: true });
  assert.deepEqual((await det(tok.admin)).data.docente.documento, { tipo: "CC", numero: FICTICIO, completo: true });
  const ana = await det(tok.ana);
  assert.equal(ana.status, 200);
  assert.deepEqual(ana.data.docente.documento, { tipo: "CC", numero: "••••••0123", completo: false });
  assert.ok(!ana.texto.includes(FICTICIO));
  const perfilAna = await api(`/admin/docentes/${id}/perfil`, tok.ana);
  assert.equal(perfilAna.data.documento.completo, false);
  assert.ok(!perfilAna.texto.includes(FICTICIO));
  const pas = await det(tok.pas);
  assert.equal(pas.status, 200);
  assert.equal(pas.data.docente.documento, null);
  assert.ok(!pas.texto.includes(FICTICIO) && !pas.texto.includes("••••"), "el pasante no recibe ni el documento enmascarado");
  assert.equal((await api(`/admin/docentes/${id}/perfil`, tok.pas)).data.documento, null);
  // El propio docente, la sesión y los listados operativos no lo incluyen.
  for (const [ruta, t] of [[`/docente/${id}/perfil`, tok.d1], [`/docente/${id}/matriz`, tok.d1], [`/auth/me`, tok.d1], [`/auth/me`, tok.coord],
    [`/admin/seguimiento?semestre=${SA}`, tok.coord], [`/admin/responsables?semestre=${SA}`, tok.coord], [`/admin/docentes?limit=200`, tok.coord],
    [`/admin/reportes-revision?estado=todos`, tok.coord]]) {
    const r = await api(ruta, t);
    assert.equal(r.status, 200, ruta);
    assert.ok(!r.texto.includes(FICTICIO), `${ruta} no debe exponer el documento`);
  }
  // Gestión de usuarios (solo administrador técnico): completo.
  const lista = await api(`/admin/usuarios?limit=500`, tok.admin);
  assert.equal(lista.data.usuarios.find((u) => u.id === id).documento.numero, FICTICIO);
  assert.equal((await api(`/admin/usuarios?limit=500`, tok.coord)).status, 403);
  // publicUser (login, demostración) nunca incluye el documento aunque la fila lo traiga.
  const pub = publicUser({ id, nombre: "X", apellido: "Y", correo: "x@y.z", rol: "docente", tipo_documento: "CC", numero_documento: FICTICIO });
  assert.deepEqual(Object.keys(pub).sort(), ["apellido", "correo", "foto_url", "id", "nombre", "rol"]);
});

test("D5. El número no aparece en los registros del servidor (incluidos errores de validación y duplicados)", { skip }, async () => {
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!salidaServidor.includes(FICTICIO), "logs sin el documento");
  assert.ok(!salidaServidor.includes("TSTDOC"), "logs sin el documento");
});
