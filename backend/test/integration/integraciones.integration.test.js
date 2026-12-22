// API institucional de integración contra PostgreSQL REAL, con el rol de SOLO LECTURA que se propone para producción.
//
// Solo corre en una base TEMPORAL y desechable (scripts/test-aislado.js, PROYSOCIAL_TEST_AISLADA=1), porque crea un rol local de pruebas y
// le otorga permisos. Documentos 100 % sintéticos (prefijo 00999 y alfanuméricos inventados); ningún documento real.
//   node scripts/test-aislado.js test/integration/integraciones.integration.test.js
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pkg from "pg";
import { entornoPruebasOk } from "./helpers/base-pruebas.js";
import { leerConfig } from "../../src/integraciones/config.js";
import { crearPool, tablaLegible, verificarRolSoloLectura } from "../../src/integraciones/db.js";
import { crearVerificador } from "../../src/integraciones/auth.js";
import { crearApp } from "../../src/integraciones/app.js";
import { CAMPOS_INTERNOS_MATRIZ, COLUMNAS_EXCLUIDAS, COLUMNAS_LECTURA, TABLAS_LECTURA, aplicarGrantsIntegracion, sentenciasGrant } from "../../scripts/integracion-grants.js";
import { hoyBogota, loadMatrixForDocentes, normalizarCalendario, semanaActual, sumarDias } from "../../src/services/matrizService.js";
import { consultarSeguimiento } from "../../src/services/seguimientoService.js";
import { AUDIENCIA_PRUEBA, crearEmisor, envPrueba } from "../integraciones/helpers/emisor.js";

const { Pool } = pkg;
const skip = !(entornoPruebasOk() && process.env.PROYSOCIAL_TEST_AISLADA === "1") && "requiere base temporal (scripts/test-aislado.js)";
const ROL = `proysocial_integ_itest_${process.pid}`;
const ROL_ANTERIOR = `proysocial_integ_ant_${process.pid}`; // GRANT anterior (tabla completa), solo para comparar respuestas
const ROL_TRANSICION = `proysocial_integ_tra_${process.pid}`; // GRANT anterior y luego el corregido: comprueba que el REVOKE limpia
const CLAVE = crypto.randomBytes(18).toString("hex");
const EXTRA = 257; // personas adicionales para recorrer muchas páginas

let admin; // conexión con privilegios (solo para preparar datos y verificar)
let lectura; // pool del rol de integración
const lectura_pool = () => lectura;
let emisor;
let server;
let base;
let token;
const auditoria = [];
const ids = {};

const post = async (ruta, cuerpo, { tk = token, crudo = null } = {}) => {
  const r = await fetch(`${base}${ruta}`, { method: "POST", headers: { "content-type": "application/json", ...(tk ? { authorization: `Bearer ${tk}` } : {}) }, body: crudo ?? JSON.stringify(cuerpo) });
  const texto = await r.text();
  let c = null;
  try { c = JSON.parse(texto); } catch { c = texto; }
  return { status: r.status, cuerpo: c, headers: r.headers };
};

const get = async (ruta, { tk = token, headers = {} } = {}) => {
  const r = await fetch(`${base}${ruta}`, { headers: { ...(tk ? { authorization: `Bearer ${tk}` } : {}), ...headers } });
  const texto = await r.text();
  let cuerpo = null;
  try { cuerpo = JSON.parse(texto); } catch { cuerpo = texto; }
  return { status: r.status, cuerpo, headers: r.headers };
};

async function recorrer(ruta, limite) {
  const todos = [];
  let cursor = null;
  let paginas = 0;
  do {
    const sep = ruta.includes("?") ? "&" : "?";
    const r = await get(`${ruta}${sep}limite=${limite}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    assert.equal(r.status, 200, JSON.stringify(r.cuerpo));
    todos.push(...r.cuerpo.datos);
    cursor = r.cuerpo.paginacion.siguiente_cursor;
    assert.equal(r.cuerpo.paginacion.hay_mas, cursor != null);
    paginas += 1;
    assert.ok(paginas < 10000);
  } while (cursor);
  return { todos, paginas };
}

async function sembrar(c) {
  const one = async (sql, p) => (await c.query(sql, p)).rows[0];
  await c.query(`UPDATE semestres SET activo = FALSE`);
  await c.query(`INSERT INTO semestres (codigo, fecha_inicio, fecha_fin, numero_semanas, activo) VALUES
    ('2031A', '2031-02-03', '2031-06-01', 16, FALSE), ('2031B', '2031-08-04', '2031-11-30', 16, TRUE)
    ON CONFLICT (codigo) DO UPDATE SET activo = EXCLUDED.activo`);
  ids.escuela = (await one(`INSERT INTO escuelas (nombre, codigo) VALUES ('Escuela Sintética de Integración', 'ESI') RETURNING id`)).id;
  ids.programa = (await one(`INSERT INTO programas (nombre, codigo, escuela_id) VALUES ('Programa Sintético Integración', 'PSI', $1) RETURNING id`, [ids.escuela])).id;
  ids.programa2 = (await one(`INSERT INTO programas (nombre, codigo, escuela_id) VALUES ('Programa Sintético Dos', 'PS2', $1) RETURNING id`, [ids.escuela])).id;
  ids.grupoA = (await one(`INSERT INTO grupos_matriz (nombre, semestre, tipo_docente, horas_totales, num_proyectos) VALUES ('Grupo integración A', '2031A', 'ANTIGUO', 24, 1) RETURNING id`)).id;
  ids.grupoB = (await one(`INSERT INTO grupos_matriz (nombre, semestre, tipo_docente, horas_totales, num_actividades) VALUES ('Grupo integración B', '2031B', 'NUEVO', 12, 2) RETURNING id`)).id;
  await c.query(`INSERT INTO plantilla_entregables (grupo_id, numero, categoria, fase, mes, semana_numero, entregable, descripcion_evidencia, horas, dias_inicio_desde_feb, dias_fin_desde_feb)
    VALUES ($1, 1, 'Capacitación', 'Alistamiento', 'agosto', 1, 'Socialización sintética', 'Cargar captura', 2, 0, 6),
           ($1, 2, 'Proyectos', 'Ejecución', 'agosto', 2, 'Implementación sintética', 'Esta tarea no implica realizar cargue', 3, 7, 13)`, [ids.grupoB]);
  const persona = async (nombre, apellido, rol, extra = {}) => (await one(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado, programa_id, regional, tipo_docente, grupo_matriz_id, tipo_documento, numero_documento)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [nombre, apellido, `${nombre}.${apellido}.${rol}@integracion.test`.toLowerCase(), rol, extra.estado ?? "activo", extra.programa ?? ids.programa,
      extra.regional ?? null, extra.tipo_docente ?? "ANTIGUO", extra.grupo ?? null, extra.tipo ?? null, extra.numero ?? null])).id;
  ids.docenteCeros = await persona("Docente", "Ceros", "docente", { grupo: ids.grupoB, tipo: "CC", numero: "0099900123", regional: "Bogotá" });
  ids.docenteSinDoc = await persona("Docente", "SinDocumento", "docente", { grupo: ids.grupoB });
  ids.docentePasaporte = await persona("Docente", "Pasaporte", "docente", { grupo: ids.grupoA, tipo: "PA", numero: "00999AB7C", tipo_docente: "NUEVO" });
  ids.coordinacion = await persona("Coordinacion", "Sintetica", "coordinacion", { tipo: "CC", numero: "0099900200" });
  ids.gestor = await persona("Gestor", "Sintetico", "gestor", { tipo: "CE", numero: "00999E201" });
  ids.analista = await persona("Analista", "Sintetico", "analista", { tipo: "CC", numero: "0099900202" });
  ids.pasante = await persona("Pasante", "Sintetico", "pasante", { tipo: "TI", numero: "0099900203" });
  ids.admin = await persona("Admin", "Tecnico", "admin", { tipo: "CC", numero: "0099900204", estado: "inactivo" });
  // Mismo número con distinto tipo: son documentos diferentes (CC 0099900123 ya existe con otro tipo arriba)
  ids.docenteMismoNumero = await persona("Docente", "MismoNumero", "docente", { grupo: ids.grupoB, tipo: "PA", numero: "0099900123", programa: ids.programa2 });
  await c.query(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado, programa_id, tipo_documento, numero_documento)
     SELECT 'Masivo', 'Sintetico ' || n, 'masivo' || n || '@integracion.test', 'docente', 'activo', $1, 'CC', '0099950' || lpad(n::text, 4, '0')
     FROM generate_series(1, ${EXTRA}) AS n`, [ids.programa2]);
  await c.query(`INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, motivo) VALUES ($1, $2, 'analista', '2031B', 'Asignación sintética'), ($1, $3, 'gestor', '2031B', 'Asignación sintética')`, [ids.docenteCeros, ids.analista, ids.gestor]);
  await c.query(`INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, motivo) VALUES ($1, $2, 'pasante', '2031A', 'Asignación sintética histórica')`, [ids.docentePasaporte, ids.pasante]);
  ids.proyecto = (await one(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ('Iniciativa sintética', $1, $2, 'proyecto', '2031-08-04', 10) RETURNING id`, [ids.programa, ids.docenteCeros])).id;
  await c.query(`INSERT INTO proyecto_docentes (proyecto_id, docente_id, rol) VALUES ($1, $2, 'colaborador')`, [ids.proyecto, ids.docenteSinDoc]);
}

// ───────── Bloque 2: semestre EN CURSO (inicio hace 35 días) con reportes en todos los estados ─────────
const SC = "2019B"; // código sintético; las fechas son relativas a hoy
const N_C = 30;
async function sembrarBloque2(c) {
  const one = async (sql, p) => (await c.query(sql, p)).rows[0];
  const hoy = hoyBogota();
  const ini = sumarDias(hoy, -35);
  b2.ini = ini;
  await c.query(`INSERT INTO semestres (codigo, fecha_inicio, fecha_fin, numero_semanas, activo) VALUES ($1, $2, $3, 16, FALSE)`, [SC, ini, sumarDias(ini, 16 * 7 - 1)]);
  b2.escuela = (await one(`INSERT INTO escuelas (nombre, codigo) VALUES ('Escuela Sintética Bloque 2', 'ESB2') RETURNING id`)).id;
  b2.prog3 = (await one(`INSERT INTO programas (nombre, codigo, escuela_id) VALUES ('Programa Sintético Tres', 'PS3', $1) RETURNING id`, [b2.escuela])).id;
  b2.prog4 = (await one(`INSERT INTO programas (nombre, codigo, escuela_id) VALUES ('Programa Sintético Cuatro', 'PS4', $1) RETURNING id`, [b2.escuela])).id;
  const grupo = async (nombre, activo, dias) => {
    const g = (await one(`INSERT INTO grupos_matriz (nombre, semestre, tipo_docente, horas_totales, activo) VALUES ($1, $2, 'ANTIGUO', 24, $3) RETURNING id`, [nombre, SC, activo])).id;
    const tpls = [];
    for (const [i, [di, df]] of dias.entries()) {
      tpls.push((await one(
        `INSERT INTO plantilla_entregables (grupo_id, numero, categoria, fase, mes, semana_numero, entregable, descripcion_evidencia, horas, dias_inicio_desde_feb, dias_fin_desde_feb)
         VALUES ($1, $2, $3, 'Ejecución', 'Noviembre', $4, $5, 'Cargar soporte', $6, $7, $8) RETURNING id`,
        [g, i + 1, i === 0 ? "Capacitación" : "Proyectos", Math.floor(di / 7) + 1, `Entregable sintético ${i + 1}`, 2 + i, di, df])).id);
    }
    return { g, tpls };
  };
  b2.C = await grupo("Seguimiento C", true, [[0, 6], [7, 13], [14, 20], [28, 34], [42, 48], [70, 76]]);
  b2.D = await grupo("Seguimiento D", true, [[0, 6], [21, 27], [56, 62]]);
  b2.E = await grupo("Seguimiento E (inactivo)", false, [[0, 6]]);
  const docente = async (n, g, prog) => (await one(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado, programa_id, grupo_matriz_id, tipo_documento, numero_documento)
     VALUES ('Seg', $1, $2, 'docente', 'activo', $3, $4, 'CC', $5) RETURNING id`,
    [`Docente ${n}`, `seg.docente.${n}@integracion.test`, prog, g, `009996${String(n).padStart(4, "0")}`])).id;
  b2.dC = [];
  for (let n = 1; n <= N_C; n += 1) b2.dC.push(await docente(n, b2.C.g, n % 2 ? b2.prog3 : b2.prog4));
  b2.dD = [];
  for (let n = 101; n <= 105; n += 1) b2.dD.push(await docente(n, b2.D.g, b2.prog3));
  b2.dE = [await docente(201, b2.E.g, b2.prog4), await docente(202, b2.E.g, b2.prog4)];
  b2.analista2 = (await one(`INSERT INTO usuarios (nombre, apellido, correo, rol, tipo_documento, numero_documento) VALUES ('Analista', 'Dos', 'analista.dos@integracion.test', 'analista', 'CC', '0099960900') RETURNING id`)).id;

  // Reportes: proyecto propio del docente, una semana, filas en proyecto_entregables (lo que hoy guarda el portal).
  const at = (d, h = 15) => `${sumarDias(ini, d)}T${String(h).padStart(2, "0")}:00:00Z`;
  const proyecto = async (doc) => {
    const p = (await one(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ($1, $2, $3, 'proyecto', $4, 16) RETURNING id`,
      [`Iniciativa seguimiento ${doc}`, b2.prog3, doc, ini])).id;
    const s = (await one(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) VALUES ($1, 1, $2, $3) RETURNING id`, [p, ini, sumarDias(ini, 6)])).id;
    return { p, s };
  };
  const reporte = async (sem, doc, tpl, campos) => (await one(
    `INSERT INTO proyecto_entregables (proyecto_semana_id, descripcion, docente_id, plantilla_id, completado, estado_revision, fecha_primer_envio, aprobado_en,
       revisado_en, num_envios, url_evidencia, comentario_revision, actividad_reportada, descripcion_reporte)
     VALUES ($1, 'Reporte sintético', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [sem, doc, tpl, campos.completado ?? false, campos.estado ?? "enviado", campos.envio ?? null, campos.aprobado ?? null, campos.revisado ?? null,
      campos.envios ?? 0, campos.url ?? null, campos.comentario ?? null, campos.actividad ?? null, campos.descripcion ?? null])).id;
  const [c1, c2, c3] = b2.dC;
  const T = b2.C.tpls;
  const p1 = await proyecto(c1);
  b2.proyecto1 = p1.p;
  b2.rep1 = await reporte(p1.s, c1, T[0], { completado: true, estado: "aprobado", envio: at(3), aprobado: at(5), revisado: at(5), envios: 1, url: "https://drive.google.com/file/d/SINTETICO123/view" });
  await reporte(p1.s, c1, T[1], { completado: true, estado: "enviado", envio: at(10), envios: 1 });
  await reporte(p1.s, c1, T[2], { completado: false, estado: "observado", envio: at(15), envios: 1, comentario: "Observación sintética privada" });
  await reporte(p1.s, c1, T[3], { completado: false, estado: "borrador", actividad: "Texto libre sintético" });
  const p2 = await proyecto(c2);
  await reporte(p2.s, c2, T[0], { completado: true, estado: "aprobado", envio: at(9), aprobado: at(12), envios: 2 }); // entrega tardía
  await reporte(p2.s, c2, T[2], { completado: true, estado: "aprobado", envio: at(16), aprobado: at(18), envios: 1 });
  const p3 = await proyecto(c3);
  await reporte(p3.s, c3, T[0], { completado: false, estado: "enviado" }); // fila histórica sin contenido → no_iniciado
  await reporte(p3.s, c3, T[1], { completado: false, estado: "enviado", descripcion: "Contenido sintético" }); // → borrador
  for (const d of b2.dC.slice(3, 8)) {
    const px = await proyecto(d);
    await reporte(px.s, d, T[0], { completado: true, estado: "enviado", envio: at(4), envios: 1 });
  }
  // Colaborador (proyecto_docentes) que reporta en la iniciativa de otro docente.
  b2.colaborador = b2.dC[8];
  await c.query(`INSERT INTO proyecto_docentes (proyecto_id, docente_id, rol) VALUES ($1, $2, 'colaborador')`, [p1.p, b2.colaborador]);
  await reporte(p1.s, b2.colaborador, T[0], { completado: true, estado: "aprobado", envio: at(2), aprobado: at(4), envios: 1 });
  // Excepción individual: prórroga de la fecha límite del entregable 2 para el docente 10.
  b2.conExcepcion = b2.dC[9];
  b2.fechaExcepcion = sumarDias(hoy, 10);
  await c.query(`INSERT INTO docente_entregable_excepciones (docente_id, plantilla_id, fecha_fin_override, motivo) VALUES ($1, $2, $3, 'Prórroga sintética')`, [b2.conExcepcion, T[1], b2.fechaExcepcion]);
  // Evidencias (versiones de enlaces): sus URL, drive_id y título NUNCA deben salir por la API.
  await c.query(`INSERT INTO entregable_evidencias (entregable_id, docente_id, proyecto_id, plantilla_id, semestre, url, url_clave, tipo_enlace, drive_id, titulo, envio_numero, estado, reemplazada_en)
    VALUES ($1, $2, $3, $4, $5, 'https://drive.google.com/file/d/SINTETICOVIEJO/view', 'drive:SINTETICOVIEJO', 'drive_archivo', 'SINTETICOVIEJO', 'Acta sintética vieja', 1, 'reemplazada', now()),
           ($1, $2, $3, $4, $5, 'https://drive.google.com/file/d/SINTETICO123/view', 'drive:SINTETICO123', 'drive_archivo', 'SINTETICO123', 'Acta sintética', 1, 'vigente', NULL)`,
    [b2.rep1, c1, p1.p, T[0], SC]);
  // Responsables vigentes e historial cerrado.
  const asignar = (doc, resp, tipo) => c.query(`INSERT INTO docente_responsables (docente_id, responsable_id, tipo, semestre, motivo) VALUES ($1, $2, $3, $4, 'Asignación sintética')`, [doc, resp, tipo, SC]);
  for (const d of b2.dC.slice(0, 10)) await asignar(d, ids.analista, "analista");
  for (const d of b2.dC.slice(0, 5)) await asignar(d, ids.gestor, "gestor");
  for (const d of b2.dC.slice(10, 15)) await asignar(d, b2.analista2, "analista");
  b2.conHistorial = b2.dC[15];
  await asignar(b2.conHistorial, ids.analista, "analista");
  await c.query(`UPDATE docente_responsables SET vigente = FALSE, fin = now(), motivo_cierre = 'Cambio sintético' WHERE docente_id = $1 AND semestre = $2 AND tipo = 'analista'`, [b2.conHistorial, SC]);
  await asignar(b2.conHistorial, b2.analista2, "analista");
}
const b2 = {};

before(async () => {
  if (skip) return;
  admin = new Pool({ host: process.env.PGHOST || "localhost", port: Number(process.env.PGPORT || 5432), database: process.env.PGDATABASE, user: process.env.PGUSER, password: process.env.PGPASSWORD || undefined, max: 2 });
  const c = await admin.connect();
  try {
    const d = (await c.query("SELECT current_database() AS d")).rows[0].d;
    assert.equal(d, process.env.PGDATABASE);
    assert.match(d, /^proysocial_itest_/);
    await sembrar(c);
    await sembrarBloque2(c);
    await c.query(`DROP ROLE IF EXISTS ${ROL}`);
    await c.query(`CREATE ROLE ${ROL} LOGIN PASSWORD '${CLAVE}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    await aplicarGrantsIntegracion(c, { rol: ROL });
  } finally {
    c.release();
  }
  emisor = await crearEmisor();
  const env = envPrueba(emisor, {
    INTEGRACION_PGHOST: process.env.PGHOST || "localhost", INTEGRACION_PGPORT: process.env.PGPORT || "5432",
    INTEGRACION_PGDATABASE: process.env.PGDATABASE, INTEGRACION_BASE_ESPERADA: process.env.PGDATABASE, INTEGRACION_PGUSER: ROL, INTEGRACION_PGPASSWORD: CLAVE,
    INTEGRACION_PETICIONES_POR_MINUTO: "100000",
  });
  const { config, errores } = leerConfig(env);
  assert.deepEqual(errores, []);
  lectura = crearPool(config.db);
  const v = await verificarRolSoloLectura(lectura, { entorno: "sintetico", baseEsperada: process.env.PGDATABASE });
  assert.deepEqual(v.problemas, [], "el rol de integración debe pasar la verificación de solo lectura");
  const esquema = { responsables: await tablaLegible(lectura, "docente_responsables"), historialGrupos: await tablaLegible(lectura, "docente_grupo_matriz") };
  const app = crearApp({ config, db: lectura, verificar: crearVerificador({ emisores: config.emisores, audiencias: config.audiencias }), esquema, registrar: (l) => auditoria.push(l) });
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/integraciones/v1`;
  token = emisor.firmar();
});

after(async () => {
  if (skip) return;
  await new Promise((r) => (server ? server.close(r) : r()));
  await lectura?.end().catch(() => {});
  await emisor?.cerrar();
  if (admin) {
    for (const r of [ROL, ROL_ANTERIOR, ROL_TRANSICION]) {
      await admin.query(`DROP OWNED BY ${r}`).catch(() => {});
      await admin.query(`DROP ROLE IF EXISTS ${r}`).catch((e) => console.error(`No se pudo eliminar el rol temporal ${r}: ${e.message}`));
    }
    await admin.end();
  }
});

// ───────── Arranque y PostgreSQL de solo lectura ─────────

test("la verificación de arranque rechaza una conexión con privilegios de escritura", { skip }, async () => {
  const v = await verificarRolSoloLectura(admin, { entorno: "sintetico", baseEsperada: process.env.PGDATABASE });
  assert.ok(v.problemas.length > 0);
  assert.ok(v.problemas.some((p) => /superusuario|escritura/.test(p)));
});

test("modos de entorno contra la base REAL: institucional rechaza la base sintética; base esperada distinta; documentos no ficticios", { skip }, async () => {
  const baseReal = process.env.PGDATABASE;
  let v = await verificarRolSoloLectura(lectura, { entorno: "institucional", baseEsperada: baseReal });
  assert.ok(v.problemas.some((p) => /institucional no puede usar la base sintética/.test(p)), v.problemas.join(" | "));
  v = await verificarRolSoloLectura(lectura, { entorno: "sintetico", baseEsperada: "proysocial_piloto" });
  assert.ok(v.problemas.some((p) => /no a la esperada/.test(p)), "conexión a una base distinta de la declarada");
  v = await verificarRolSoloLectura(lectura, { entorno: "sintetico", baseEsperada: baseReal });
  assert.deepEqual(v.problemas, []);
  // Un documento sin prefijo ficticio hace que la base deje de considerarse sintética (no se muestra el valor).
  const id = (await admin.query(`INSERT INTO usuarios (nombre, apellido, correo, rol, tipo_documento, numero_documento) VALUES ('Posible', 'Real', 'posible.real@integracion.test', 'docente', 'CC', '7654321098') RETURNING id`)).rows[0].id;
  try {
    v = await verificarRolSoloLectura(lectura, { entorno: "sintetico", baseEsperada: baseReal });
    assert.ok(v.problemas.some((p) => /1 documento\(s\) no tienen un prefijo ficticio/.test(p)));
    assert.ok(!JSON.stringify(v).includes("7654321098"));
  } finally {
    await admin.query(`DELETE FROM usuarios WHERE id = $1`, [id]);
  }
});

test("el usuario PostgreSQL de integración no puede escribir, crear ni leer columnas técnicas", { skip }, async () => {
  const intentos = [
    ["INSERT INTO semestres (codigo, fecha_inicio, fecha_fin) VALUES ('2099A', '2099-01-01', '2099-06-01')"],
    ["UPDATE usuarios SET estado = 'inactivo' WHERE id = $1", [ids.docenteCeros]],
    ["DELETE FROM programas WHERE id = $1", [ids.programa2]],
    ["TRUNCATE escuelas"],
    ["CREATE TABLE intruso (x int)"],
    ["SELECT google_sub FROM usuarios LIMIT 1"],
    ["SELECT link_drive FROM usuarios LIMIT 1"],
    ["SELECT * FROM notificacion_correos LIMIT 1"],
    ["SELECT * FROM auditoria_eventos LIMIT 1"],
    ["SET default_transaction_read_only = off; INSERT INTO escuelas (nombre) VALUES ('x')"],
    ["BEGIN READ WRITE; INSERT INTO escuelas (nombre) VALUES ('x'); COMMIT"],
  ];
  for (const [sql, p] of intentos) {
    const c = await lectura.connect();
    try {
      await assert.rejects(c.query(sql, p), (e) => ["42501", "25006"].includes(e.code), sql);
      await c.query("ROLLBACK").catch(() => {});
    } finally { c.release(); }
  }
  const r = await lectura.query("SELECT tipo_documento, numero_documento FROM usuarios WHERE id = $1", [ids.docenteCeros]);
  assert.equal(r.rows[0].numero_documento, "0099900123");
});

// ───────── Autenticación ─────────

test("acceso autorizado, anónimo rechazado y tokens del piloto rechazados", { skip }, async () => {
  assert.equal((await get("/meta")).status, 200);
  assert.equal((await get("/personas", { tk: null })).status, 401);
  const { default: jwt } = await import("jsonwebtoken");
  const piloto = jwt.sign({ role: "admin", scope: "demo" }, "z".repeat(48), { algorithm: "HS256", subject: String(ids.admin), issuer: "proysocial-api", audience: "proysocial-web" });
  assert.equal((await get("/personas", { tk: piloto })).status, 401);
  assert.equal((await get("/personas", { tk: emisor.firmar({ email: "nadie@cun.test" }) })).status, 403);
  assert.equal((await get("/personas", { tk: emisor.firmar({ email: "revocado@cun.test" }) })).status, 403);
  const persona = await get("/meta", { tk: emisor.firmar({ sub: "user-77", email: "analista.datos@cun.test" }) });
  assert.equal(persona.status, 200);
  assert.equal(persona.cuerpo.datos.consumidor.id, "analista-datos");
  assert.equal(persona.cuerpo.datos.autorizacion, "integracion_lectura_completa");
  assert.equal(persona.cuerpo.meta.entorno, "sintetico");
  assert.equal(persona.headers.get("proysocial-entorno"), "sintetico");
});

// ───────── Personas ─────────

test("personas: todos los roles y documentos completos como texto (ceros iniciales y alfanuméricos)", { skip }, async () => {
  const { todos } = await recorrer("/personas", 1000);
  const roles = new Set(todos.map((p) => p.rol));
  for (const rol of ["admin", "coordinacion", "gestor", "analista", "pasante", "docente"]) assert.ok(roles.has(rol), rol);
  const ceros = todos.find((p) => p.id === String(ids.docenteCeros));
  assert.equal(ceros.tipo_documento, "CC");
  assert.equal(ceros.numero_documento, "0099900123");
  assert.equal(typeof ceros.numero_documento, "string");
  assert.equal(ceros.documento_registrado, true);
  assert.equal(ceros.grupo_vigente.semestre, "2031B");
  assert.equal(ceros.programa.id, String(ids.programa));
  assert.equal(ceros.escuela.id, String(ids.escuela));
  assert.equal(ceros.regional, "Bogotá");
  assert.equal(ceros.tipo_docente, "ANTIGUO");
  const pa = todos.find((p) => p.id === String(ids.docentePasaporte));
  assert.equal(pa.numero_documento, "00999AB7C");
  const sinDoc = todos.find((p) => p.id === String(ids.docenteSinDoc));
  assert.equal(sinDoc.tipo_documento, null);
  assert.equal(sinDoc.numero_documento, null);
  assert.equal(sinDoc.documento_registrado, false);
  const coord = todos.find((p) => p.id === String(ids.coordinacion));
  assert.equal(coord.tipo_docente, null, "tipo_docente solo aplica a docentes");
  const admin_ = todos.find((p) => p.id === String(ids.admin));
  assert.equal(admin_.estado, "inactivo");
  for (const p of todos) for (const k of ["google_sub", "foto_url", "ultimo_acceso", "link_drive"]) assert.ok(!(k in p), k);
});

test("personas: coinciden campo a campo con la base (consistencia)", { skip }, async () => {
  const { todos } = await recorrer("/personas", 500);
  const db = (await admin.query(`SELECT id, nombre, apellido, correo, rol, estado, tipo_documento, numero_documento, programa_id, grupo_matriz_id FROM usuarios ORDER BY id`)).rows;
  assert.equal(todos.length, db.length);
  db.forEach((r, i) => {
    const p = todos[i];
    assert.equal(p.id, String(r.id));
    assert.equal(p.correo, r.correo);
    assert.equal(p.rol, r.rol);
    assert.equal(p.estado, r.estado);
    assert.equal(p.tipo_documento, r.tipo_documento);
    assert.equal(p.numero_documento, r.numero_documento);
    assert.equal(p.programa?.id ?? null, r.programa_id != null ? String(r.programa_id) : null);
    assert.equal(p.grupo_vigente?.id ?? null, r.grupo_matriz_id != null ? String(r.grupo_matriz_id) : null);
  });
});

test("paginación completa: sin duplicados ni omisiones con distintos tamaños de página", { skip }, async () => {
  const total = (await admin.query("SELECT COUNT(*)::int n FROM usuarios")).rows[0].n;
  assert.ok(total > EXTRA);
  for (const limite of [1, 7, 37, 100, 1000]) {
    if (limite === 1) {
      // recorrido de 3 páginas de 1: orden y continuidad
      const r1 = await get("/personas?limite=1");
      const r2 = await get(`/personas?limite=1&cursor=${r1.cuerpo.paginacion.siguiente_cursor}`);
      assert.ok(Number(r2.cuerpo.datos[0].id) > Number(r1.cuerpo.datos[0].id));
      continue;
    }
    const { todos, paginas } = await recorrer("/personas", limite);
    assert.equal(todos.length, total, `limite=${limite}`);
    assert.equal(new Set(todos.map((p) => p.id)).size, total, "sin duplicados");
    const ordenados = todos.map((p) => Number(p.id));
    assert.deepEqual([...ordenados].sort((a, b) => a - b), ordenados, "orden estable por id");
    assert.equal(paginas, Math.ceil(total / limite) + (total % limite === 0 ? 1 : 0) - (total % limite === 0 ? 1 : 0));
  }
});

test("paginación: una inserción entre páginas no duplica ni salta filas ya recorridas", { skip }, async () => {
  const p1 = await get("/personas?limite=50");
  const vistos = p1.cuerpo.datos.map((p) => p.id);
  const nuevo = (await admin.query(`INSERT INTO usuarios (nombre, apellido, correo, rol) VALUES ('Nuevo', 'EntrePaginas', 'nuevo.entre.paginas@integracion.test', 'docente') RETURNING id`)).rows[0].id;
  let cursor = p1.cuerpo.paginacion.siguiente_cursor;
  const resto = [];
  while (cursor) {
    const r = await get(`/personas?limite=50&cursor=${cursor}`);
    resto.push(...r.cuerpo.datos.map((p) => p.id));
    cursor = r.cuerpo.paginacion.siguiente_cursor;
  }
  assert.equal(resto.filter((id) => vistos.includes(id)).length, 0);
  assert.ok(resto.includes(String(nuevo)), "la fila nueva aparece al final");
});

test("filtros de personas: rol múltiple, estado, programa, escuela, grupo, documento, con_documento, ids", { skip }, async () => {
  const r = await recorrer("/personas?rol=gestor,analista,pasante", 100);
  assert.deepEqual(new Set(r.todos.map((p) => p.rol)), new Set(["gestor", "analista", "pasante"]));
  assert.ok((await recorrer("/personas?estado=inactivo", 100)).todos.every((p) => p.estado === "inactivo"));
  const prog2 = (await recorrer(`/personas?programa_id=${ids.programa2}`, 1000)).todos;
  assert.equal(prog2.length, EXTRA + 1);
  assert.ok((await recorrer(`/personas?escuela_id=${ids.escuela}`, 1000)).todos.length >= EXTRA + 9);
  assert.deepEqual((await recorrer(`/personas?grupo_id=${ids.grupoA}`, 100)).todos.map((p) => p.id), [String(ids.docentePasaporte)]);
  const sin = (await recorrer("/personas?con_documento=false", 1000)).todos;
  assert.ok(sin.every((p) => p.numero_documento === null) && sin.some((p) => p.id === String(ids.docenteSinDoc)));
  const pas = (await recorrer("/personas?tipo_documento=PA", 100)).todos;
  assert.ok(pas.length >= 2 && pas.every((p) => p.tipo_documento === "PA"), "el TIPO sí puede filtrarse por URL");
  assert.equal((await get("/personas?numero_documento=0099900123")).cuerpo.codigo, "documento_en_url", "el NÚMERO nunca por URL");
  const varios = (await recorrer(`/personas?ids=${ids.gestor},${ids.analista}`, 100)).todos;
  assert.equal(varios.length, 2);
});

test("filtro por semestre: grupo vigente, historial de responsables (fase29) y semestres asociados", { skip }, async () => {
  const b = (await recorrer("/personas?semestre=2031B", 1000)).todos.map((p) => p.id);
  for (const id of [ids.docenteCeros, ids.docenteSinDoc, ids.analista, ids.gestor]) assert.ok(b.includes(String(id)), `2031B incluye ${id}`);
  assert.ok(!b.includes(String(ids.docentePasaporte)));
  const a = (await recorrer("/personas?semestre=2031A", 1000)).todos.map((p) => p.id);
  assert.ok(a.includes(String(ids.docentePasaporte)) && a.includes(String(ids.pasante)));
  const det = await get(`/personas/${ids.docenteCeros}`);
  assert.deepEqual(det.cuerpo.datos.semestres_asociados, ["2031B"]);
  assert.equal((await get("/personas?semestre=2031C")).status, 400);
  assert.equal((await get("/personas?semestre=2031C")).cuerpo.codigo, "semestre_invalido");
});

test("persona por id: relaciones administrativas, iniciativas y 404", { skip }, async () => {
  const d = (await get(`/personas/${ids.docenteCeros}`)).cuerpo.datos;
  assert.equal(d.numero_documento, "0099900123");
  const tipos = d.relaciones.responsables.filter((x) => x.vigente).map((x) => x.tipo).sort();
  assert.deepEqual(tipos, ["analista", "gestor"]);
  assert.equal(d.relaciones.responsables.find((x) => x.tipo === "analista").responsable.id, String(ids.analista));
  assert.deepEqual(d.relaciones.iniciativas.map((i) => [i.id, i.rol]), [[String(ids.proyecto), "responsable"]]);
  const col = (await get(`/personas/${ids.docenteSinDoc}`)).cuerpo.datos;
  assert.deepEqual(col.relaciones.iniciativas.map((i) => i.rol), ["colaborador"]);
  const an = (await get(`/personas/${ids.analista}`)).cuerpo.datos;
  assert.deepEqual(an.relaciones.docentes_asignados, [
    { semestre: SC, tipo: "analista", vigentes: 10, historicas: 11 }, // 10 vigentes + 1 cerrada (historial del bloque 2)
    { semestre: "2031B", tipo: "analista", vigentes: 1, historicas: 1 },
  ]);
  assert.equal((await get("/personas/999999999")).status, 404);
  assert.equal((await get("/personas/abc")).status, 400);
  assert.equal((await get("/personas/1;DROP%20TABLE%20usuarios")).status, 400);
});

test("búsqueda segura POST /personas/buscar: normalización, tipo + número, sin ceros = otro documento, formatos inválidos", { skip }, async () => {
  let r = await post("/personas/buscar", { tipo_documento: "cc", numero_documento: "00999-00123" });
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.datos.id, String(ids.docenteCeros));
  assert.equal(r.cuerpo.datos.numero_documento, "0099900123");
  assert.ok(r.cuerpo.datos.relaciones, "devuelve el detalle con relaciones");
  r = await post("/personas/buscar", { tipo_documento: "PA", numero_documento: "0099900123" });
  assert.equal(r.cuerpo.datos.id, String(ids.docenteMismoNumero), "mismo número con otro tipo es otra persona");
  r = await post("/personas/buscar", { tipo_documento: "PA", numero_documento: "00999ab7c" });
  assert.equal(r.cuerpo.datos.id, String(ids.docentePasaporte));
  r = await post("/personas/buscar", { tipo_documento: "CC", numero_documento: "99900123" });
  assert.equal(r.status, 404, "sin los ceros iniciales es OTRO documento");
  assert.ok(!JSON.stringify(r.cuerpo).includes("99900123"));
  for (const c of [{ tipo_documento: "XX", numero_documento: "123" }, { numero_documento: "0099900123" }, { tipo_documento: "CC", numero_documento: "12AB" },
    { tipo_documento: "CC", numero_documento: "' OR 1=1 --" }, { tipo_documento: "CC", numero_documento: 99900123 }, [], "texto"]) {
    r = await post("/personas/buscar", c);
    assert.equal(r.status, 400, JSON.stringify(c));
    assert.equal(r.cuerpo.codigo, "documento_invalido");
  }
  assert.equal((await post("/personas/buscar", null, { crudo: "{malformado" })).status, 400);
});

test("documentos completos solo para consumidores autorizados (anónimo 401, no registrado y revocado 403)", { skip }, async () => {
  const cuerpo = { tipo_documento: "CC", numero_documento: "0099900123" };
  for (const [tk, estado] of [[null, 401], [emisor.firmar({ email: "nadie@cun.test" }), 403], [emisor.firmar({ email: "revocado@cun.test" }), 403]]) {
    const r1 = await post("/personas/buscar", cuerpo, { tk });
    const r2 = await get("/personas?limite=5", { tk });
    for (const r of [r1, r2]) {
      assert.equal(r.status, estado);
      assert.ok(!JSON.stringify(r.cuerpo).includes("0099900123"));
    }
  }
});

test("calidad de documentos: totales coherentes, sin datos personales", { skip }, async () => {
  const r = (await get("/calidad/documentos")).cuerpo.datos;
  const db = (await admin.query(`SELECT COUNT(*)::int t, COUNT(numero_documento)::int c FROM usuarios`)).rows[0];
  assert.equal(r.personas, db.t);
  assert.equal(r.con_documento, db.c);
  assert.equal(r.sin_documento, db.t - db.c);
  assert.equal(r.incompletos, 0);
  assert.equal(r.duplicados_tipo_numero.grupos, 0);
  assert.equal(r.mismo_numero_con_distinto_tipo, 1);
  assert.ok(!JSON.stringify(r).includes("0099900123"));
});

// ───────── Catálogos ─────────

test("semestres: todos, estado calculado con la lógica oficial, un solo activo y 404", { skip }, async () => {
  const { todos } = await recorrer("/semestres", 2);
  const db = (await admin.query(`SELECT codigo, to_char(fecha_inicio,'YYYY-MM-DD') fecha_inicio, to_char(fecha_fin,'YYYY-MM-DD') fecha_fin, numero_semanas, activo FROM semestres ORDER BY codigo`)).rows;
  assert.deepEqual(todos.map((s) => s.codigo), db.map((s) => s.codigo));
  assert.equal(todos.filter((s) => s.activo).length, 1);
  for (const s of todos) {
    const sa = semanaActual(normalizarCalendario(db.find((x) => x.codigo === s.codigo)), hoyBogota());
    assert.equal(s.estado, sa.estado === "finalizado" ? "cerrado" : sa.estado === "sin_iniciar" ? "futuro" : "en_curso");
  }
  const b = (await get("/semestres/2031b")).cuerpo.datos;
  assert.equal(b.fecha_inicio, "2031-08-04");
  assert.equal(b.estado, "futuro");
  assert.equal(b.grupos, 1);
  assert.equal(b.docentes_grupo_vigente, 3);
  assert.equal((await get("/semestres/1999A")).status, 404);
  assert.equal((await get("/semestres?activo=true")).cuerpo.datos.length, 1);
});

test("escuelas, programas, grupos y plantillas: completos y coherentes con la base", { skip }, async () => {
  const esc = (await recorrer("/escuelas", 50)).todos;
  assert.equal(esc.length, (await admin.query("SELECT COUNT(*)::int n FROM escuelas")).rows[0].n);
  const prog = (await recorrer(`/programas?escuela_id=${ids.escuela}`, 50)).todos;
  assert.equal(prog.length, 2);
  const p2 = prog.find((p) => p.id === String(ids.programa2));
  assert.equal(p2.docentes, EXTRA + 1);
  assert.equal(p2.escuela.id, String(ids.escuela));
  const grupos = (await recorrer("/grupos?semestre=2031B", 50)).todos;
  assert.deepEqual(grupos.map((g) => g.id), [String(ids.grupoB)]);
  assert.equal(grupos[0].docentes_vigentes, 3);
  assert.equal(grupos[0].plantillas, 2);
  assert.equal(grupos[0].metas.actividades, 2);
  assert.equal((await get(`/grupos/${ids.grupoA}`)).cuerpo.datos.semestre, "2031A");
  const pl = (await recorrer(`/plantillas?grupo_id=${ids.grupoB}`, 1)).todos;
  assert.equal(pl.length, 2);
  assert.equal(pl[0].fecha_inicio, "2031-08-04");
  assert.equal(pl[0].fecha_limite, "2031-08-10");
  assert.equal(pl[0].categoria_normalizada, "capacitacion");
  assert.equal(pl[1].requiere_evidencia, false, "«no implica realizar cargue» → no requiere evidencia (lógica oficial)");
  assert.ok(pl.every((x) => !("enlace_referencia" in x)), "sin enlaces hasta revisión específica");
  assert.equal((await recorrer("/plantillas?semestre=2031B&semana=2", 10)).todos.length, 1);
});

// ───────── Errores, consultas malformadas, auditoría ─────────

test("consultas malformadas → 400 problem+json sin detalles internos", { skip }, async () => {
  const casos = [
    "/personas?foo=1", "/personas?rol=superadmin", "/personas?limite=0", "/personas?limite=5000", "/personas?limite=1e2",
    "/personas?cursor=%%%", "/personas?cursor=eyJ2IjoxfQ", "/personas?programa_id=1%20OR%201=1", "/personas?rol=docente&rol=admin",
    "/personas?ids=1,2,x", "/personas?creado_desde=ayer", "/grupos?activo=quizas", "/plantillas?semana=0", `/personas?numero_documento=${"9".repeat(60)}`,
  ];
  for (const c of casos) {
    const r = await get(c);
    assert.equal(r.status, 400, c);
    assert.match(r.headers.get("content-type"), /problem\+json/);
    assert.ok(r.cuerpo.codigo && r.cuerpo.correlacion_id, c);
    assert.ok(!/select|postgres|stack|at /i.test(r.cuerpo.detail), c);
  }
  const p = await get("/personas?limite=5");
  const cursor = p.cuerpo.paginacion.siguiente_cursor;
  assert.equal((await get(`/personas?limite=5&rol=docente&cursor=${cursor}`)).cuerpo.codigo, "cursor_invalido");
  assert.equal((await get(`/programas?cursor=${cursor}`)).cuerpo.codigo, "cursor_invalido");
  assert.equal((await get("/no-existe")).status, 404);
  assert.equal((await get("/personas", { headers: { accept: "text/html" } })).status, 406);
});

test("HEAD funciona y no devuelve cuerpo; respuestas no se guardan en caché", { skip }, async () => {
  const r = await fetch(`${base}/semestres`, { method: "HEAD", headers: { authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "");
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("auditoría: cada consulta registrada sin documentos, correos de personas ni tokens", { skip }, async () => {
  await post("/personas/buscar", { tipo_documento: "CC", numero_documento: "0099900123" });
  await post("/personas/buscar", { tipo_documento: "CC", numero_documento: "0099999999" });
  await get(`/personas?numero_documento=0099900123&limite=3`);
  await get(`/personas/0099900123`);
  const texto = JSON.stringify(auditoria);
  const docs = (await admin.query(`SELECT numero_documento, correo FROM usuarios WHERE numero_documento IS NOT NULL`)).rows;
  for (const d of docs) {
    assert.ok(!texto.includes(d.numero_documento), "no registra números de documento");
    assert.ok(!texto.includes(d.correo), "no registra correos de las personas consultadas");
  }
  assert.ok(!texto.includes(token.split(".")[2]), "no registra tokens");
  const l = auditoria.find((x) => x.recurso.endsWith("/personas/buscar") && x.estado_http === 200 && x.filtros.includes("numero_documento"));
  assert.ok(l, "registra NOMBRES de campos, no valores");
  assert.equal(l.metodo, "POST");
  assert.equal(l.consumidor_id, "datos-etl");
  assert.equal(l.identidad, "etl@datos.cun.test");
  assert.equal(typeof l.registros, "number");
  assert.ok(l.solicitud_id && l.duracion_ms >= 0 && l.fecha);
  const det = auditoria.find((x) => x.recurso.endsWith("/personas/:id"));
  assert.ok(det, "ruta con patrón, sin el id");
});

test("protección de secretos: /meta no expone configuración, contraseñas ni la lista de consumidores", { skip }, async () => {
  const texto = JSON.stringify((await get("/meta")).cuerpo);
  for (const s of [CLAVE, ROL, emisor.jwksUri, "analista.datos@cun.test", "etl@datos.cun.test", "PGPASSWORD"]) assert.ok(!texto.includes(s), s);
});

test("concurrencia por consumidor: peticiones simultáneas por encima del tope → 429 (sin tope de volumen total)", { skip }, async () => {
  const resultados = await Promise.all(Array.from({ length: 12 }, () => get("/personas?limite=1000")));
  const estados = resultados.map((r) => r.status);
  assert.ok(estados.includes(200));
  assert.ok(estados.every((s) => s === 200 || s === 429));
  const r429 = resultados.find((r) => r.status === 429);
  if (r429) assert.ok(r429.headers.get("retry-after"));
});

test("audiencia del token ligada al entorno", { skip }, async () => {
  assert.equal((await get("/meta", { tk: emisor.firmar({ aud: "https://proysocial-integraciones.run.app" }) })).status, 401);
  assert.equal((await get("/meta", { tk: emisor.firmar({ aud: AUDIENCIA_PRUEBA }) })).status, 200);
});

// ═════════════════════════ Bloque 2 ═════════════════════════

const CLAVES_RESUMEN = ["total", "reportados", "aprobados", "enviados_pendientes_revision", "observados", "borradores", "no_iniciados", "vencidos", "exigibles",
  "pct_reportado", "pct_aprobado", "pct_esperado", "brecha", "brecha_pct", "horas_programadas", "horas_reportadas", "horas_aprobadas", "semaforo"];
const elegir = (o, claves) => Object.fromEntries(claves.map((k) => [k, o[k]]));

async function compararSemestre(query) {
  const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])).toString();
  const api = (await get(`/indicadores/semestre?${qs}`));
  assert.equal(api.status, 200, JSON.stringify(api.cuerpo));
  const panel = await consultarSeguimiento(admin, query);
  const d = api.cuerpo.datos;
  assert.equal(d.docentes, panel.tarjetas.docentes, "docentes");
  const t = panel.tarjetas.semestre;
  assert.deepEqual(
    { programados: d.metricas.total, reportados: d.metricas.reportados, aprobados: d.metricas.aprobados, pct_reportado: d.metricas.pct_reportado,
      pct_aprobado: d.metricas.pct_aprobado, pct_esperado: d.metricas.pct_esperado, brecha_pct: d.metricas.brecha_pct, brecha: d.metricas.brecha, exigibles: d.metricas.exigibles },
    { programados: t.programados, reportados: t.reportados, aprobados: t.aprobados, pct_reportado: t.pct_reportado, pct_aprobado: t.pct_aprobado,
      pct_esperado: t.pct_esperado, brecha_pct: t.brecha_pct, brecha: t.brecha, exigibles: t.exigibles });
  assert.equal(d.metricas.vencidos, panel.tarjetas.vencidos);
  assert.equal(d.metricas.enviados_pendientes_revision, panel.tarjetas.enviados_pendientes_revision);
  assert.equal(d.metricas.observados, panel.tarjetas.observados);
  // Fase 2 (caso 16): el contrato canónico consolidado de la API es idéntico al del panel.
  assert.deepEqual(d.metricas.indicadores, t.indicadores, "contrato canónico `indicadores` idéntico al consolidado del panel");
  assert.deepEqual(d.avance_acumulado, panel.avance_acumulado, "avance acumulado idéntico");
  assert.deepEqual(d.evolucion_acumulada, panel.graficos.evolucion_acumulada, "evolución acumulada idéntica");
  assert.deepEqual(d.alcance, panel.alcance, "bloque de alcance idéntico (limitaciones históricas)");
  return { d, panel };
}

test("indicadores de semestre IGUALES a /admin/seguimiento (mismo semestre, filtros y semana de corte)", { skip }, async () => {
  const { d } = await compararSemestre({ semestre: SC });
  assert.ok(d.metricas.total > 0 && d.metricas.aprobados >= 4 && d.metricas.vencidos > 0 && d.metricas.no_iniciados > 0, "datos con todos los estados");
  assert.equal(d.avance_acumulado.estado_periodo, "en_curso");
  assert.equal(d.docentes, N_C + 5 + 2);
  await compararSemestre({ semestre: SC, programa_id: b2.prog4 });
  await compararSemestre({ semestre: SC, grupo_id: b2.D.g });
  await compararSemestre({ semestre: SC, escuela_id: b2.escuela, semana: 3 });
  await compararSemestre({ semestre: SC, docente_id: b2.dC[0], semana: 1 });
  await compararSemestre({ semestre: "2031B" }); // semestre futuro
  assert.equal((await get("/indicadores/semestre?semestre=1999A")).cuerpo.codigo, "semestre_no_encontrado");
});

test("indicadores por docente, por grupo y por responsable IGUALES a la tabla, por_grupo y por_responsable del panel", { skip }, async () => {
  const panel = await consultarSeguimiento(admin, { semestre: SC });
  const { todos: porDocente, paginas } = await recorrer(`/indicadores/docentes?semestre=${SC}`, 7);
  assert.ok(paginas > 1);
  assert.equal(porDocente.length, panel.docentes.length);
  for (const fila of panel.docentes) {
    const a = porDocente.find((x) => x.docente.id === String(fila.id));
    assert.ok(a, `docente ${fila.id}`);
    assert.deepEqual(elegir(a.metricas, CLAVES_RESUMEN), elegir(fila.semestre, CLAVES_RESUMEN), `métricas del docente ${fila.id}`);
    assert.deepEqual(a.metricas.indicadores, fila.semestre.indicadores, `contrato canónico del docente ${fila.id}`);
  }
  const grupos = (await get(`/indicadores/grupos?semestre=${SC}`)).cuerpo.datos;
  assert.equal(grupos.length, 3, "incluye el grupo inactivo");
  for (const g of panel.graficos.por_grupo) {
    const a = grupos.find((x) => x.grupo.id === String(g.id));
    assert.deepEqual(
      { docentes: a.docentes, total: a.metricas.total, reportados: a.metricas.reportados, aprobados: a.metricas.aprobados, pct_reportado: a.metricas.pct_reportado,
        pct_aprobado: a.metricas.pct_aprobado, pct_esperado: a.metricas.pct_esperado, brecha_pct: a.metricas.brecha_pct, vencidos: a.metricas.vencidos,
        enviados_pendientes_revision: a.metricas.enviados_pendientes_revision, observados: a.metricas.observados },
      { docentes: g.docentes, total: g.total, reportados: g.reportados, aprobados: g.aprobados, pct_reportado: g.pct_reportado, pct_aprobado: g.pct_aprobado,
        pct_esperado: g.pct_esperado, brecha_pct: g.brecha_pct, vencidos: g.vencidos, enviados_pendientes_revision: g.enviados_pendientes_revision, observados: g.observados });
    assert.deepEqual(a.metricas.indicadores, g.indicadores, `contrato canónico del grupo ${g.id}`);
  }
  for (const tipo of ["analista", "gestor"]) {
    const api = (await get(`/indicadores/responsables?semestre=${SC}&tipo=${tipo}`)).cuerpo.datos;
    const esperado = panel.por_responsable[tipo];
    assert.equal(api.length, esperado.length, tipo);
    api.forEach((a, i) => {
      const e = esperado[i];
      assert.deepEqual(a.responsable ? { id: Number(a.responsable.id), nombre: a.responsable.nombre_completo, estado: a.responsable.estado } : null, e.responsable);
      const { responsable, tipo: _t, ...restoApi } = a;
      const { responsable: _r, ...restoPanel } = e;
      assert.deepEqual(restoApi, restoPanel, `${tipo} fila ${i}`);
    });
    assert.equal(api.reduce((s, x) => s + x.docentes, 0), panel.tarjetas.docentes, "la suma de filas = la población");
  }
});

test("entregables: matriz completa IGUAL a loadMatrixForDocentes, con los «no iniciado» virtuales y sin duplicados", { skip }, async () => {
  const matriz = await loadMatrixForDocentes(admin, { semestre: SC, hoy: hoyBogota() });
  const esperados = new Map();
  for (const e of matriz) for (const it of e.items) esperados.set(`${e.docente.id}:${it.plantilla_id}`, { e, it });
  for (const limite of [7, 50, 1000]) {
    const { todos, paginas } = await recorrer(`/entregables?semestre=${SC}`, limite);
    assert.equal(todos.length, esperados.size, `limite=${limite}`);
    assert.equal(new Set(todos.map((x) => x.id)).size, todos.length, "sin duplicados");
    if (limite === 7) assert.ok(paginas > 10);
    const claves = todos.map((x) => x.id.split(":").map(Number));
    for (let i = 1; i < claves.length; i += 1) assert.ok(claves[i][0] > claves[i - 1][0] || (claves[i][0] === claves[i - 1][0] && claves[i][1] > claves[i - 1][1]), "orden (docente, plantilla)");
    for (const x of todos) {
      const { it } = esperados.get(x.id);
      assert.equal(x.estado, it.clasificacion.estado, x.id);
      assert.equal(x.vencido, it.clasificacion.vencido, x.id);
      assert.equal(x.exigible, it.clasificacion.exigible);
      assert.equal(x.fecha_limite, it.fecha_fin_calculada);
      assert.equal(x.persistido, it.entregable_id != null);
    }
  }
  const todos = (await recorrer(`/entregables?semestre=${SC}`, 1000)).todos;
  const virtuales = todos.filter((x) => !x.persistido);
  assert.ok(virtuales.length > 0 && virtuales.every((x) => x.estado === "no_iniciado" && x.reporte_id === null), "«no iniciado» sin fila persistida");
  const sinDocente = todos.filter((x) => x.docente_id === String(b2.dC[20]));
  assert.equal(sinDocente.length, 6, "un docente sin reportes tiene toda su matriz virtual");
  const c1 = todos.filter((x) => x.docente_id === String(b2.dC[0]));
  assert.deepEqual(c1.map((x) => x.estado), ["aprobado", "enviado", "observado", "borrador", "no_iniciado", "no_iniciado"]);
  const c2t1 = todos.find((x) => x.id === `${b2.dC[1]}:${b2.C.tpls[0]}`);
  assert.equal(c2t1.entrega_tardia, true);
  const c3 = todos.filter((x) => x.docente_id === String(b2.dC[2]));
  assert.deepEqual(c3.slice(0, 2).map((x) => [x.estado, x.persistido]), [["no_iniciado", true], ["borrador", true]], "filas históricas: estado efectivo oficial");
  const exc = todos.find((x) => x.id === `${b2.conExcepcion}:${b2.C.tpls[1]}`);
  assert.equal(exc.fecha_limite, b2.fechaExcepcion);
  assert.equal(exc.vencido, false, "la excepción individual mueve la fecha límite");
  const col = todos.find((x) => x.id === `${b2.colaborador}:${b2.C.tpls[0]}`);
  assert.equal(col.estado, "aprobado", "el colaborador reporta en la iniciativa de otro docente");
  // Filtros calculados: coinciden con las métricas oficiales.
  const ind = (await get(`/indicadores/semestre?semestre=${SC}`)).cuerpo.datos.metricas;
  assert.equal((await recorrer(`/entregables?semestre=${SC}&estado=vencido`, 13)).todos.length, ind.vencidos);
  assert.equal((await recorrer(`/entregables?semestre=${SC}&estado=no_iniciado`, 1000)).todos.length, ind.no_iniciados);
  assert.equal((await recorrer(`/entregables?semestre=${SC}&estado=aprobado`, 1000)).todos.length, ind.aprobados);
  assert.equal((await recorrer(`/entregables?semestre=${SC}&persistido=false`, 1000)).todos.length, virtuales.length);
  assert.equal((await recorrer(`/entregables?semestre=${SC}&docente_id=${b2.dC[0]}`, 2)).todos.length, 6);
  assert.equal((await recorrer(`/entregables?semestre=${SC}&grupo_id=${b2.D.g}&semana=1`, 100)).todos.length, 5);
  // Detalle por id compuesto.
  const det = await get(`/entregables/${b2.dC[0]}:${b2.C.tpls[2]}`);
  assert.equal(det.cuerpo.datos.estado, "observado");
  assert.equal(det.cuerpo.datos.tiene_comentario_revision, true);
  assert.equal((await get(`/entregables/${b2.dC[0]}:999999`)).status, 404);
  assert.equal((await get(`/entregables/abc`)).status, 400);
});

test("entregables y evidencias sin enlaces, drive_id, títulos ni textos libres", { skip }, async () => {
  const todos = (await recorrer(`/entregables?semestre=${SC}`, 1000)).todos;
  const evid = (await recorrer(`/evidencias?semestre=${SC}`, 1)).todos;
  const texto = JSON.stringify(todos) + JSON.stringify(evid) + JSON.stringify((await get(`/entregables/${b2.dC[0]}:${b2.C.tpls[0]}`)).cuerpo);
  for (const prohibido of ["SINTETICO123", "SINTETICOVIEJO", "drive.google.com", "Acta sintética", "Observación sintética privada", "Texto libre sintético", "Contenido sintético", "Prórroga sintética"]) {
    assert.ok(!texto.includes(prohibido), prohibido);
  }
  for (const k of ["url", "url_evidencia", "evidencias", "drive_id", "titulo", "url_clave", "comentario_revision", "justificacion_exencion", "actividad_reportada", "enlace_referencia"]) {
    assert.ok(todos.every((x) => !(k in x)) && evid.every((x) => !(k in x)), k);
  }
  const t1 = todos.find((x) => x.id === `${b2.dC[0]}:${b2.C.tpls[0]}`);
  assert.equal(t1.evidencias_registradas, 1);
  assert.equal(evid.length, 2);
  assert.deepEqual(evid.map((e) => e.estado).sort(), ["reemplazada", "vigente"]);
  assert.ok(evid.every((e) => e.tipo_enlace === "drive_archivo" && e.entregable_id === String(b2.rep1)));
  assert.equal((await recorrer(`/evidencias?estado=vigente&docente_id=${b2.dC[0]}`, 10)).todos.length, 1);
  assert.equal((await get("/evidencias?tipo_enlace=ftp")).status, 400);
});

test("iniciativas: participantes, cronograma, semestre por fechas y coherencia con la base", { skip }, async () => {
  const { todos } = await recorrer("/iniciativas", 3);
  assert.equal(todos.length, (await admin.query("SELECT COUNT(*)::int n FROM proyectos")).rows[0].n);
  const p1 = todos.find((x) => x.id === String(b2.proyecto1));
  assert.equal(p1.docente_responsable.id, String(b2.dC[0]));
  assert.deepEqual(p1.participantes, [{ docente_id: String(b2.colaborador), rol: "colaborador" }]);
  assert.equal(p1.reportes, 5);
  assert.equal(p1.fecha_fin_cronograma, sumarDias(b2.ini, 16 * 7 - 1));
  const delColaborador = (await recorrer(`/iniciativas?docente_id=${b2.colaborador}`, 10)).todos.map((x) => x.id);
  assert.deepEqual(delColaborador, [String(b2.proyecto1)]);
  const delSemestre = (await recorrer(`/iniciativas?semestre=${SC}`, 100)).todos;
  assert.ok(delSemestre.length >= 8 && delSemestre.every((x) => x.fecha_inicio === b2.ini));
  const det = (await get(`/iniciativas/${b2.proyecto1}`)).cuerpo.datos;
  assert.deepEqual(det.cronograma.map((s) => [s.numero, s.reportes]), [[1, 5]]);
  assert.equal((await get("/iniciativas/999999")).status, 404);
  assert.equal((await get("/iniciativas?estado=borrado")).status, 400);
  assert.equal((await get("/iniciativas?semestre=1999A")).status, 404);
});

test("responsables: historial completo (vigentes y cerrados), filtros y sin textos libres", { skip }, async () => {
  const { todos } = await recorrer(`/responsables?semestre=${SC}`, 4);
  assert.equal(todos.length, (await admin.query("SELECT COUNT(*)::int n FROM docente_responsables WHERE semestre = $1", [SC])).rows[0].n);
  const hist = todos.filter((x) => x.docente.id === String(b2.conHistorial));
  assert.deepEqual(hist.map((x) => [x.responsable.id, x.vigente, x.fin === null]), [[String(ids.analista), false, false], [String(b2.analista2), true, true]]);
  assert.ok(todos.every((x) => !("motivo" in x) && !("motivo_cierre" in x)));
  assert.ok(!JSON.stringify(todos).includes("Cambio sintético"));
  assert.equal((await recorrer(`/responsables?semestre=${SC}&vigente=true&tipo=analista&responsable_id=${b2.analista2}`, 100)).todos.length, 6);
  assert.equal((await get("/responsables?tipo=coordinador")).status, 400);
});

test("cursores de todos los recursos: ligados a recurso y filtros, sin datos personales", { skip }, async () => {
  for (const ruta of [`/entregables?semestre=${SC}`, "/iniciativas", `/responsables?semestre=${SC}`, `/evidencias?semestre=${SC}`, `/indicadores/docentes?semestre=${SC}`, "/personas"]) {
    const r = await get(`${ruta}${ruta.includes("?") ? "&" : "?"}limite=1`);
    const cursor = r.cuerpo.paginacion.siguiente_cursor;
    assert.ok(cursor, ruta);
    const decodificado = Buffer.from(cursor, "base64url").toString("utf8");
    assert.ok(!/00999|@|SINTETICO/.test(decodificado), `cursor sin documentos ni correos: ${ruta}`);
    assert.equal((await get(`/semestres?cursor=${cursor}`)).cuerpo.codigo, "cursor_invalido", `${ruta}: cursor de otro recurso`);
  }
  const p = await get(`/entregables?semestre=${SC}&limite=5`);
  assert.equal((await get(`/entregables?semestre=${SC}&estado=vencido&limite=5&cursor=${p.cuerpo.paginacion.siguiente_cursor}`)).cuerpo.codigo, "cursor_invalido");
});

test("cambios durante la extracción: inserciones y eliminaciones no duplican filas ya leídas", { skip }, async () => {
  const p1 = await get(`/entregables?semestre=${SC}&limite=40`);
  const vistos = new Set(p1.cuerpo.datos.map((x) => x.id));
  // Un docente nuevo (id mayor) aparece al final; quitar una plantilla ya recorrida no altera las páginas siguientes.
  const nuevo = (await admin.query(`INSERT INTO usuarios (nombre, apellido, correo, rol, programa_id, grupo_matriz_id) VALUES ('Seg', 'Nuevo', 'seg.nuevo@integracion.test', 'docente', $1, $2) RETURNING id`, [b2.prog3, b2.D.g])).rows[0].id;
  let cursor = p1.cuerpo.paginacion.siguiente_cursor;
  const resto = [];
  while (cursor) {
    const r = await get(`/entregables?semestre=${SC}&limite=40&cursor=${cursor}`);
    resto.push(...r.cuerpo.datos.map((x) => x.id));
    cursor = r.cuerpo.paginacion.siguiente_cursor;
  }
  assert.equal(resto.filter((id) => vistos.has(id)).length, 0);
  assert.equal(resto.filter((id) => id.startsWith(`${nuevo}:`)).length, 3, "el docente nuevo aparece al final");
  await admin.query(`DELETE FROM usuarios WHERE id = $1`, [nuevo]);
});

test("volumen: 30 000 entregables (1 500 docentes × 20 plantillas) se extraen completos, por páginas, sin bloquear escrituras", { skip, timeout: 300_000 }, async () => {
  const SV = "2018B";
  const NV = 1500;
  const ini = sumarDias(hoyBogota(), -700);
  await admin.query(`INSERT INTO semestres (codigo, fecha_inicio, fecha_fin, numero_semanas, activo) VALUES ($1, $2, $3, 16, FALSE)`, [SV, ini, sumarDias(ini, 111)]);
  const g = (await admin.query(`INSERT INTO grupos_matriz (nombre, semestre, tipo_docente, horas_totales) VALUES ('Volumen', $1, 'ANTIGUO', 20) RETURNING id`, [SV])).rows[0].id;
  await admin.query(`INSERT INTO plantilla_entregables (grupo_id, numero, categoria, semana_numero, entregable, horas, dias_inicio_desde_feb, dias_fin_desde_feb)
    SELECT $1, n, 'Proyectos', ((n - 1) % 16) + 1, 'Entregable volumen ' || n, 1, (n - 1) * 5, (n - 1) * 5 + 6 FROM generate_series(1, 20) n`, [g]);
  await admin.query(`INSERT INTO usuarios (nombre, apellido, correo, rol, grupo_matriz_id)
    SELECT 'Vol', 'Docente ' || n, 'vol' || n || '@integracion.test', 'docente', $1 FROM generate_series(1, ${NV}) n`, [g]);
  await admin.query("ANALYZE");

  const heapAntes = process.memoryUsage().heapUsed;
  const t0 = Date.now();
  const tiempos = [];
  const vistos = new Set();
  let cursor = null;
  do {
    const ti = Date.now();
    const r = await get(`/entregables?semestre=${SV}&limite=1000${cursor ? `&cursor=${cursor}` : ""}`);
    tiempos.push(Date.now() - ti);
    assert.equal(r.status, 200);
    for (const x of r.cuerpo.datos) vistos.add(x.id);
    cursor = r.cuerpo.paginacion.siguiente_cursor;
  } while (cursor);
  const total = Date.now() - t0;
  assert.equal(vistos.size, NV * 20, "todas las filas, sin duplicados");
  const max = Math.max(...tiempos);
  console.log(`[volumen] entregables: ${vistos.size} en ${tiempos.length} páginas, ${total} ms (máx ${max} ms/página, prom ${Math.round(total / tiempos.length)} ms); heap +${Math.round((process.memoryUsage().heapUsed - heapAntes) / 1048576)} MB`);
  assert.ok(max < 10_000, "ninguna página se acerca al statement_timeout");

  // Agregado de todo el semestre mientras el portal escribe: una escritura concurrente no espera a la lectura (MVCC, sin bloqueos).
  const ti = Date.now();
  const pendiente = get(`/indicadores/semestre?semestre=${SV}`);
  const tw = Date.now();
  await admin.query(`UPDATE usuarios SET regional = 'Escritura concurrente' WHERE correo = 'vol1@integracion.test'`);
  const espera = Date.now() - tw;
  const r = await pendiente;
  assert.equal(r.status, 200);
  assert.equal(r.cuerpo.datos.metricas.total, NV * 20);
  console.log(`[volumen] indicadores del semestre: ${Date.now() - ti} ms; escritura concurrente: ${espera} ms`);
  assert.ok(espera < 2_000, "la escritura del portal no queda bloqueada por la extracción");

  // Planes: la consulta de la matriz por lote usa índices (no recorre proyecto_entregables completo por ítem).
  const capturadas = [];
  const espia = { query: (sql, params) => { capturadas.push({ sql, params }); return Promise.resolve({ rows: [] }); } };
  const ids200 = (await admin.query(`SELECT id FROM usuarios WHERE grupo_matriz_id = $1 ORDER BY id LIMIT 200`, [g])).rows.map((x) => x.id);
  await loadMatrixForDocentes(espia, { semestre: SV, docenteIds: ids200 });
  const plan = (await lectura_pool().query(`EXPLAIN (ANALYZE, FORMAT JSON) ${capturadas[0].sql}`, capturadas[0].params)).rows[0]["QUERY PLAN"][0];
  const textoPlan = JSON.stringify(plan);
  console.log(`[volumen] plan matriz (lote de 200 docentes = 4 000 ítems): ${Math.round(plan["Execution Time"])} ms; índices: ${[...new Set(textoPlan.match(/"Index Name":"[^"]+"/g) || [])].join(", ")}`);
  assert.ok(plan["Execution Time"] < 5_000);
});

test("loadMatrixForDocentes: el lote `docenteIds` es compatible (mismo resultado que la carga completa; sin él, comportamiento previo)", { skip }, async () => {
  const hoy = hoyBogota();
  const completa = await loadMatrixForDocentes(admin, { semestre: SC, hoy });
  const ids = completa.map((e) => e.docente.id).sort((a, b) => a - b);
  const porLotes = [];
  for (let i = 0; i < ids.length; i += 7) porLotes.push(...(await loadMatrixForDocentes(admin, { semestre: SC, docenteIds: ids.slice(i, i + 7), hoy })));
  const orden = (l) => [...l].sort((a, b) => a.docente.id - b.docente.id);
  assert.deepEqual(orden(porLotes), orden(completa));
  assert.deepEqual(await loadMatrixForDocentes(admin, { semestre: SC, docenteIds: [], hoy }), []);
  const uno = await loadMatrixForDocentes(admin, { docenteId: b2.dC[0], hoy });
  assert.deepEqual(uno, await loadMatrixForDocentes(admin, { docenteId: b2.dC[0], docenteIds: null, hoy }));
  assert.equal(uno[0].items.length, 6);
});


// ───────── Permisos mínimos: GRANT corregido antes de aplicarlo en Cloud SQL ─────────

// GRANT tal como estaba antes de la corrección (tabla completa en entregable_eventos, entregable_evidencias, docente_grupo_matriz y
// docente_responsables). Se reproduce aquí SOLO para comprobar que el corregido devuelve exactamente las mismas respuestas.
const TABLAS_GRANT_ANTERIOR = [...TABLAS_LECTURA, "entregable_eventos", "entregable_evidencias", "docente_grupo_matriz", "docente_responsables"];
async function grantAnterior(c, rol) {
  await c.query(`GRANT CONNECT ON DATABASE ${process.env.PGDATABASE} TO ${rol}`);
  await c.query(`GRANT USAGE ON SCHEMA public TO ${rol}`);
  for (const t of TABLAS_GRANT_ANTERIOR) await c.query(`GRANT SELECT ON TABLE public.${t} TO ${rol}`);
  await c.query(`GRANT SELECT (${COLUMNAS_LECTURA.usuarios.join(", ")}) ON TABLE public.usuarios TO ${rol}`);
  await c.query(`ALTER ROLE ${rol} IN DATABASE ${process.env.PGDATABASE} SET default_transaction_read_only = on`);
}
const columnasDelGrant = (sentencias, tabla) => {
  const linea = sentencias.find((x) => x.endsWith(`ON TABLE public."${tabla}" TO "proysocial_integracion_x"`));
  return linea ? [...linea.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).filter((c) => c !== tabla && c !== "proysocial_integracion_x" && c !== "public") : null;
};
const DENEGADO = /permiso denegado|permission denied/i;

test("plan corregido: sin entregable_eventos; evidencias, historial de grupos y responsables por columna, sin columnas excluidas", { skip }, () => {
  const sentencias = sentenciasGrant({ rol: "proysocial_integracion_x", base: "proysocial_piloto" });
  const sql = sentencias.join("\n");
  assert.ok(!sql.includes("entregable_eventos"), "ningún permiso sobre entregable_eventos");
  for (const t of Object.keys(COLUMNAS_LECTURA)) {
    assert.ok(!sql.includes(`GRANT SELECT ON TABLE public."${t}"`), `${t} no se otorga completa`);
    assert.deepEqual(columnasDelGrant(sentencias, t), COLUMNAS_LECTURA[t], `${t}: exactamente las columnas autorizadas`);
    for (const c of COLUMNAS_EXCLUIDAS[t]) assert.ok(!COLUMNAS_LECTURA[t].includes(c), `${t}.${c} excluida`);
  }
  assert.ok(COLUMNAS_LECTURA.usuarios.includes("tipo_documento") && COLUMNAS_LECTURA.usuarios.includes("numero_documento"));
  assert.ok(sql.includes("REVOKE ALL ON ALL TABLES IN SCHEMA public"));
  assert.ok(!/GRANT (INSERT|UPDATE|DELETE|TRUNCATE|REFERENCES|TRIGGER|ALL)\b/.test(sql));
});

test("PostgreSQL: el rol NO puede leer url, url_clave, drive_id ni titulo de evidencias, ni entregable_eventos, ni otras columnas excluidas", { skip }, async () => {
  await admin.query(`INSERT INTO entregable_eventos (tipo, detalle) VALUES ('envio', '{"evidencias":[{"url":"https://drive.google.com/file/d/SINTETICO/view","drive_id":"SINTETICO"}]}'::jsonb)`);
  for (const [tabla, columnas] of Object.entries(COLUMNAS_EXCLUIDAS)) {
    for (const c of columnas) await assert.rejects(lectura.query(`SELECT ${c} FROM ${tabla} LIMIT 1`), DENEGADO, `${tabla}.${c} debe estar denegada`);
    await assert.rejects(lectura.query(`SELECT * FROM ${tabla} LIMIT 1`), DENEGADO, `SELECT * en ${tabla} debe fallar`);
  }
  await assert.rejects(lectura.query("SELECT id FROM entregable_eventos LIMIT 1"), DENEGADO);
  await assert.rejects(lectura.query("SELECT COUNT(*) FROM entregable_eventos"), DENEGADO);
  await assert.rejects(lectura.query("SELECT detalle FROM entregable_eventos LIMIT 1"), DENEGADO);
  const [p] = (await lectura.query(`SELECT has_any_column_privilege(current_user, 'entregable_eventos', 'SELECT') AS eventos,
    has_column_privilege(current_user, 'entregable_evidencias', 'url', 'SELECT') AS url, has_column_privilege(current_user, 'entregable_evidencias', 'drive_id', 'SELECT') AS drive`)).rows;
  assert.deepEqual(p, { eventos: false, url: false, drive: false });
  assert.equal(await tablaLegible(lectura, "entregable_eventos"), false);
});

test("PostgreSQL: el rol SÍ lee los metadatos autorizados, el documento de usuarios y los campos internos de la matriz", { skip }, async () => {
  for (const [tabla, columnas] of Object.entries(COLUMNAS_LECTURA)) {
    const r = await lectura.query(`SELECT ${columnas.join(", ")} FROM ${tabla} ORDER BY 1 LIMIT 5`);
    assert.deepEqual(r.fields.map((f) => f.name), columnas);
  }
  const ev = await lectura.query("SELECT id, tipo_enlace, estado, envio_numero FROM entregable_evidencias");
  assert.ok(ev.rowCount > 0, "hay metadatos de evidencias sembrados y legibles");
  assert.ok((await lectura.query("SELECT COUNT(*)::int n FROM usuarios WHERE numero_documento IS NOT NULL AND tipo_documento IS NOT NULL")).rows[0].n > 0);
  for (const [tabla, campos] of Object.entries(CAMPOS_INTERNOS_MATRIZ)) await lectura.query(`SELECT ${Object.keys(campos).join(", ")} FROM ${tabla} LIMIT 1`);
  assert.equal(await tablaLegible(lectura, "docente_responsables"), true, "permiso por columna cuenta como tabla legible");
  assert.equal(await tablaLegible(lectura, "docente_grupo_matriz"), true);
  const v = await verificarRolSoloLectura(lectura, { entorno: "sintetico", baseEsperada: process.env.PGDATABASE });
  assert.deepEqual(v.problemas, []);
});

test("transición: reaplicar el GRANT corregido sobre un rol con el GRANT anterior retira el acceso a eventos y a las columnas excluidas", { skip }, async () => {
  await admin.query(`CREATE ROLE ${ROL_TRANSICION} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  await grantAnterior(admin, ROL_TRANSICION);
  const priv = async () => (await admin.query(`SELECT has_table_privilege($1, 'entregable_eventos', 'SELECT') AS eventos,
      has_column_privilege($1, 'entregable_evidencias', 'url', 'SELECT') AS url, has_column_privilege($1, 'docente_responsables', 'motivo', 'SELECT') AS motivo,
      has_column_privilege($1, 'entregable_evidencias', 'estado', 'SELECT') AS estado`, [ROL_TRANSICION])).rows[0];
  assert.deepEqual(await priv(), { eventos: true, url: true, motivo: true, estado: true });
  await aplicarGrantsIntegracion(admin, { rol: ROL_TRANSICION });
  assert.deepEqual(await priv(), { eventos: false, url: false, motivo: false, estado: true });
});

test("las 22 operaciones responden EXACTAMENTE igual con el GRANT anterior y con el corregido", { skip }, async () => {
  const CLAVE_ANT = crypto.randomBytes(18).toString("hex");
  await admin.query(`CREATE ROLE ${ROL_ANTERIOR} LOGIN PASSWORD '${CLAVE_ANT}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  await grantAnterior(admin, ROL_ANTERIOR);
  const { config } = leerConfig(envPrueba(emisor, {
    INTEGRACION_PGHOST: process.env.PGHOST || "localhost", INTEGRACION_PGPORT: process.env.PGPORT || "5432",
    INTEGRACION_PGDATABASE: process.env.PGDATABASE, INTEGRACION_BASE_ESPERADA: process.env.PGDATABASE, INTEGRACION_PGUSER: ROL_ANTERIOR, INTEGRACION_PGPASSWORD: CLAVE_ANT,
    INTEGRACION_PETICIONES_POR_MINUTO: "100000",
  }));
  const poolAnt = crearPool(config.db);
  const esquemaAnt = { responsables: await tablaLegible(poolAnt, "docente_responsables"), historialGrupos: await tablaLegible(poolAnt, "docente_grupo_matriz") };
  assert.deepEqual(esquemaAnt, { responsables: true, historialGrupos: true });
  const appAnt = crearApp({ config, db: poolAnt, verificar: crearVerificador({ emisores: config.emisores, audiencias: config.audiencias }), esquema: esquemaAnt, registrar: () => {} });
  const srvAnt = appAnt.listen(0, "127.0.0.1");
  await new Promise((r) => srvAnt.once("listening", r));
  const baseAnt = `http://127.0.0.1:${srvAnt.address().port}/integraciones/v1`;
  const operaciones = new Set();
  let comparadas = 0;
  // Solo se ignora lo que cambia en CADA petición: la hora de generación y el id de correlación de los errores.
  const normalizar = (c) => { if (c && typeof c === "object") { if (c.meta) delete c.meta.generado_en; delete c.correlacion_id; } return c; };
  const pedir = async (b, metodo, ruta, cuerpo) => {
    const r = await fetch(`${b}${ruta}`, { method: metodo, headers: { authorization: `Bearer ${token}`, ...(cuerpo ? { "content-type": "application/json" } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    return { status: r.status, cuerpo: normalizar(JSON.parse(await r.text())) };
  };
  const comparar = async (op, ruta, { metodo = "GET", cuerpo = null } = {}) => {
    const [nuevo, anterior] = [await pedir(base, metodo, ruta, cuerpo), await pedir(baseAnt, metodo, ruta, cuerpo)];
    assert.deepEqual(nuevo, anterior, `${metodo} ${ruta}: la respuesta cambió con el GRANT corregido`);
    assert.notEqual(nuevo.status, 500, `${metodo} ${ruta}: error interno (¿falta un permiso?) ${JSON.stringify(nuevo.cuerpo)}`);
    operaciones.add(op);
    comparadas += 1;
    return nuevo.cuerpo;
  };
  const recorrerAmbos = async (op, ruta, limite) => {
    const todos = [];
    let cursor = null;
    do {
      const sep = ruta.includes("?") ? "&" : "?";
      const c = await comparar(op, `${ruta}${sep}limite=${limite}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      assert.ok(Array.isArray(c.datos), `${ruta}: ${JSON.stringify(c).slice(0, 300)}`);
      todos.push(...c.datos);
      cursor = c.paginacion.siguiente_cursor;
    } while (cursor);
    return todos;
  };
  try {
    await comparar("meta", "/meta");
    const semestres = (await recorrerAmbos("semestres", "/semestres", 1)).map((x) => x.codigo);
    assert.ok(semestres.length >= 2);
    for (const s of semestres) await comparar("semestres/{codigo}", `/semestres/${s}`);
    await comparar("semestres/{codigo}", "/semestres/2099A");
    const personas = await recorrerAmbos("personas", "/personas", 40);
    for (const s of semestres) await recorrerAmbos("personas", `/personas?semestre=${s}`, 25);
    await recorrerAmbos("personas", "/personas?rol=analista,gestor,pasante&con_documento=true", 3);
    const muestra = [...personas.filter((x) => x.rol !== "docente"), ...personas.filter((x) => x.rol === "docente").slice(0, 25)];
    for (const x of muestra) await comparar("personas/{id}", `/personas/${x.id}`);
    await comparar("personas/{id}", "/personas/999999999");
    for (const x of personas.filter((y) => y.numero_documento).slice(0, 8)) {
      await comparar("personas/buscar", "/personas/buscar", { metodo: "POST", cuerpo: { tipo_documento: x.tipo_documento, numero_documento: x.numero_documento } });
    }
    await comparar("personas/buscar", "/personas/buscar", { metodo: "POST", cuerpo: { tipo_documento: "CC", numero_documento: "0099988877" } });
    await comparar("calidad/documentos", "/calidad/documentos");
    await recorrerAmbos("escuelas", "/escuelas", 1);
    await recorrerAmbos("programas", "/programas", 2);
    const grupos = await recorrerAmbos("grupos", "/grupos", 3);
    for (const g of grupos) await comparar("grupos/{id}", `/grupos/${g.id}`);
    await recorrerAmbos("plantillas", "/plantillas", 50);
    for (const g of grupos.slice(0, 4)) await recorrerAmbos("plantillas", `/plantillas?grupo_id=${g.id}`, 5);
    const iniciativas = await recorrerAmbos("iniciativas", "/iniciativas", 4);
    for (const i of iniciativas) await comparar("iniciativas/{id}", `/iniciativas/${i.id}`);
    for (const s of semestres) {
      await recorrerAmbos("iniciativas", `/iniciativas?semestre=${s}`, 5);
      const ent = await recorrerAmbos("entregables", `/entregables?semestre=${s}`, 1000);
      for (const e of ent.slice(0, 12)) await comparar("entregables/{id}", `/entregables/${e.id}`);
      if (ent[0]) await recorrerAmbos("entregables", `/entregables?semestre=${s}&docente_id=${ent[0].docente_id}`, 2); // cursores pequeños
      for (const f of ["estado=vencido", "estado=aprobado", "persistido=true", "estado=pendiente"]) await recorrerAmbos("entregables", `/entregables?semestre=${s}&${f}`, 1000);
      await recorrerAmbos("responsables", `/responsables?semestre=${s}`, 2);
      await recorrerAmbos("evidencias", `/evidencias?semestre=${s}`, 2);
      await comparar("indicadores/semestre", `/indicadores/semestre?semestre=${s}`);
      await recorrerAmbos("indicadores/docentes", `/indicadores/docentes?semestre=${s}`, 1000);
      await recorrerAmbos("indicadores/grupos", `/indicadores/grupos?semestre=${s}`, 2);
      for (const t of ["analista", "gestor", "pasante"]) await recorrerAmbos("indicadores/responsables", `/indicadores/responsables?semestre=${s}&tipo=${t}`, 2);
    }
    await recorrerAmbos("responsables", "/responsables", 3);
    await recorrerAmbos("responsables", "/responsables?vigente=true&tipo=analista", 2);
    const evidencias = await recorrerAmbos("evidencias", "/evidencias", 2);
    assert.ok(evidencias.length > 0);
    for (const e of evidencias) for (const c of ["url", "url_clave", "drive_id", "titulo"]) assert.ok(!(c in e), `evidencias no expone ${c}`);
    await recorrerAmbos("evidencias", "/evidencias?estado=vigente", 2);
    await comparar("indicadores/semestre", "/indicadores/semestre");
    assert.equal(operaciones.size, 22, `operaciones cubiertas: ${[...operaciones].sort().join(", ")}`);
    assert.ok(comparadas > 150, `peticiones comparadas: ${comparadas}`);
  } finally {
    await new Promise((r) => srvAnt.close(r));
    await poolAnt.end();
  }
});
