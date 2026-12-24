// Fase 5 · Calendario dinámico y aislamiento semestral por INTERFAZ (Chrome por CDP) en una base DESECHABLE. Un backend propio que sirve el
// frontend compilado (flujo de preaprobación APAGADO). Datos sintéticos TST_SG + perfiles sintéticos.
//   13 · la matriz y el cronograma muestran solo los meses del semestre (no las etiquetas heredadas de la plantilla)
//   12 · excepción con fecha fuera del semestre: grupo «Fuera del periodo» (escritorio y móvil), sin ocultarse
//   17 · administrador: selector de semestre en la matriz del docente (histórico con el historial de grupos)
//   18 · docente: consulta de su semestre anterior en solo lectura
//    8 · gestor: solo el semestre activo, sin selector
//   31 · matriz móvil (390 px) sin desbordes
//   32 · al cambiar de semestre no quedan datos del semestre anterior en pantalla
// Solo dentro de scripts/test-aislado.js:  cd backend && node scripts/test-aislado.js ../e2e/suites/calendario-ui.mjs
// Capturas en E2E_OUT/calendario-ui (por omisión e2e/salida/calendario-ui, ignorada por git). Nunca usa proysocial_dev ni proysocial_test.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lanzar, pausa, iniciarSuite, OUT } from "../lib/helpers.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BACK = path.join(RAIZ, "backend");
const src = (r) => new URL(`../../backend/${r}`, import.meta.url).href;
const { entornoPruebasOk } = await import(src("test/integration/helpers/base-pruebas.js"));
if (!entornoPruebasOk() || !/^proysocial_itest_[0-9]{14}_[0-9]{1,7}$/.test(String(process.env.PGDATABASE || ""))) {
  console.error("calendario-ui solo corre en una base desechable (node scripts/test-aislado.js ../e2e/suites/calendario-ui.mjs)");
  process.exit(2);
}
iniciarSuite("calendario-ui");
const CAPTURAS = path.join(OUT, "calendario-ui");
fs.mkdirSync(CAPTURAS, { recursive: true });
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION;
process.chdir(BACK);
const { pool } = await import(src("src/db.js"));
const { createSessionToken } = await import(src("src/middleware/auth.js"));
const { asignarResponsable } = await import(src("src/services/responsablesService.js"));
const { cambiarGrupo } = await import(src("src/services/asignacionDocenteService.js"));
const { registrarDesdeMatriz, aplicarRevisionAdmin } = await import(src("src/services/entregableWorkflowService.js"));
const { construirCalendario, normalizarCalendario, sumarDias } = await import(src("src/services/matrizService.js"));
const { SA, SP, M, montar, desmontar } = await import(src("test/integration/helpers/fixture-seguimiento.js"));
const { conSemestreActivo } = await import(src("test/integration/helpers/semestre-activo.js"));
const q = async (s, p = []) => (await pool.query(s, p)).rows;

const PUERTO = 4367;
const BASE = `http://127.0.0.1:${PUERTO}`;
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const E = (p, js) => p.eval(`(() => { ${js} })()`);
let p, dist, ctx, srv;
const foto = (nombre) => p.foto(path.join(CAPTURAS, `${nombre}.png`)).catch(() => {});
const MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

try {
  ctx = await montar(pool);
  const sem = Object.fromEntries((await q(`SELECT codigo, fecha_inicio, fecha_fin, numero_semanas FROM semestres WHERE codigo = ANY($1::text[])`, [[SA, SP]])).map((r) => [r.codigo, normalizarCalendario(r)]));
  const mesesDe = (c) => construirCalendario(sem[c]).meses.map((m) => `${m.nombre} ${m.anio}`);
  const mk = async (n, rol) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado, tipo_docente) VALUES ($1, 'Calendario', $2, $3, 'activo', $4) RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.cui${n}@test.local`.toLowerCase(), rol, rol === "docente" ? "ANTIGUO" : null]
  ))[0];
  // dH: semestre anterior (grupo «anterior», aprobado) → hoy en el grupo 1 del activo.
  const dH = await mk("Historico", "docente");
  const pH = (await q(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ($1, $2, $3, 'proyecto', $4::date, 16) RETURNING id`, [`${M} Proyecto historico UI`, ctx.prog1, dH.id, sem[SP].fecha_inicio]))[0].id;
  for (let n = 1; n <= 16; n += 1) await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) VALUES ($1, $2, $3::date, $4::date)`, [pH, n, sumarDias(sem[SP].fecha_inicio, (n - 1) * 7), sumarDias(sem[SP].fecha_inicio, (n - 1) * 7 + 6)]);
  await conSemestreActivo(q, SP, async () => {
    await cambiarGrupo(pool, { docenteId: dH.id, grupoId: ctx.g.gp, actorId: ctx.admin.id, motivo: "Grupo del semestre anterior (prueba UI)" });
    const r = await registrarDesdeMatriz(pool, { docenteId: dH.id, actorId: dH.id, plantillaId: ctx.tpl.gp[0], completado: true, proyectoId: pH, datos: { url_evidencia: [`https://drive.google.com/file/d/TSTCUI-${dH.id}/view`] } });
    await aplicarRevisionAdmin(pool, { entregableId: r.entregable_id, estadoNuevo: "aprobado", actorId: ctx.admin.id });
  });
  await cambiarGrupo(pool, { docenteId: dH.id, grupoId: ctx.g.g1, actorId: ctx.admin.id, motivo: "Cambio al semestre activo (prueba UI)" });
  // Excepción autorizada con fecha fuera del semestre para Docente2 (S6).
  const finFuera = sumarDias(sem[SA].fecha_fin, 10);
  await q(`INSERT INTO docente_entregable_excepciones (docente_id, plantilla_id, fecha_fin_override, motivo, creado_por) VALUES ($1, $2, $3::date, 'Prórroga autorizada (prueba UI)', $4)`, [ctx.u.d2.id, ctx.tpl.g1[5], finFuera, ctx.admin.id]);
  const gestor = await mk("Gestor", "gestor");
  await asignarResponsable(pool, { docenteId: ctx.u.d6.id, tipo: "gestor", responsableId: gestor.id, semestre: SA, motivo: "Prueba de interfaz de calendario", actorId: ctx.admin.id });
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });

  dist = fs.mkdtempSync(path.join(os.tmpdir(), "proysocial-calendario-dist-"));
  const build = spawnSync(process.execPath, [path.join(RAIZ, "node_modules/vite/bin/vite.js"), "build", "--outDir", dist, "--emptyOutDir"], { cwd: RAIZ, env: { ...process.env, VITE_API_URL: "" }, encoding: "utf8" });
  if (build.status !== 0) throw new Error("Falló la compilación del frontend:\n" + build.stdout.slice(-600) + build.stderr.slice(-600));
  srv = spawn(process.execPath, ["src/index.js"], { cwd: BACK, env: { ...process.env, PORT: String(PUERTO), STATIC_DIR: dist, DEV_LOGIN_ENABLED: "false", NODE_ENV: "test" }, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* iniciando */ } await pausa(150); }

  p = await lanzar({ ancho: 1440, alto: 900 });
  const sesion = async (u) => {
    await p.ir(BASE + "/"); await pausa(400);
    await p.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('proysocial:token', ${JSON.stringify(tk(u))}); localStorage.setItem('proysocial:user', ${JSON.stringify(JSON.stringify({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol, foto_url: null }))}); true`);
  };
  const ir = async (ruta, espera = 2500) => { await p.ir(BASE + ruta); await pausa(espera); await p.esperar("!document.querySelector('.b2-skel-w')", { ms: 15000 }).catch(() => {}); await pausa(400); };
  const gruposMes = () => E(p, "return [...document.querySelectorAll('.b2-g-grupo[data-nivel=\"1\"]')].map(r => (r.querySelector('.b2-c-t')?.innerText || '').split('\\n').map(s=>s.trim()).filter(Boolean)[0] || '')");
  const cabeceraMeses = () => E(p, "return [...document.querySelectorAll('.b2-g-mes')].map(m => m.innerText.trim().toLowerCase())");
  const filasItems = () => E(p, "return document.querySelectorAll('.b2-g-row:not(.b2-g-grupo)').length");
  const elegirSemestre = async (v) => { await E(p, `const s=document.querySelector('[data-testid=matriz-semestre]'); if(!s) return false; const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event('change',{bubbles:true})); return true`); await pausa(2500); await p.esperar("!document.querySelector('.b2-skel-w')", { ms: 15000 }).catch(() => {}); await pausa(400); };
  const sinDesborde = () => E(p, "return document.documentElement.scrollWidth <= innerWidth + 2");
  // Un mes con todo aprobado aparece CONTRAÍDO por omisión (comportamiento existente de la matriz): se expande antes de contar.
  const expandirMeses = async () => { await E(p, "document.querySelectorAll('.b2-g-grupo[data-nivel=\"1\"][aria-expanded=false]').forEach(r => r.click()); return true"); await pausa(500); };

  // ═════════ 13 · Administrador: meses del semestre activo, no las etiquetas heredadas ═════════
  await sesion(ctx.admin);
  await ir(`/admin/docentes/${dH.id}/matriz`, 3500);
  const gSA = await gruposMes();
  const esperadosSA = mesesDe(SA);
  ok("13 · grupos de la matriz = meses del calendario del semestre activo (orden cronológico)", gSA.length > 0 && gSA.every((g) => esperadosSA.includes(g)) && gSA.join("|") === esperadosSA.filter((m) => gSA.includes(m)).join("|"), `${gSA.join(", ")} · calendario: ${esperadosSA.join(", ")}`);
  ok("13 · ninguna etiqueta heredada de plantilla (Septiembre/Octubre) aparece como mes", !gSA.some((g) => /^(Septiembre|Octubre)$/.test(g)));
  const cab = await cabeceraMeses();
  ok("13 · el cronograma no tiene columnas de meses ajenos al semestre", cab.length > 0 && cab.every((c) => construirCalendario(sem[SA]).meses.some((m) => c.startsWith(m.nombre.toLowerCase().slice(0, 3)))), cab.join(", "));
  ok("17 · el administrador tiene selector de semestre", await E(p, "return !!document.querySelector('[data-testid=matriz-semestre]')"));
  const nSA = await filasItems();
  await foto("01-admin-matriz-semestre-activo");

  // ═════════ 17 / 32 · Cambio al semestre anterior y regreso, sin datos obsoletos ═════════
  await elegirSemestre(SP);
  const gSP = await gruposMes();
  ok("17 · semestre anterior: meses de ese semestre", gSP.length > 0 && gSP.every((g) => mesesDe(SP).includes(g)), gSP.join(", "));
  ok("32 · al cambiar de semestre no queda ningún mes del semestre activo", !gSP.some((g) => esperadosSA.includes(g)));
  await expandirMeses();
  ok("17 · semestre anterior: un entregable, aprobado (historial de grupos)", (await filasItems()) === 1 && /Aprobado/.test(await E(p, "return document.querySelector('.b2-g-row:not(.b2-g-grupo)')?.innerText || ''")));
  await foto("02-admin-matriz-semestre-anterior");
  await elegirSemestre("");
  ok("32 · al volver al grupo vigente se recuperan solo los datos del activo", (await filasItems()) === nSA && (await gruposMes()).every((g) => esperadosSA.includes(g)), `${await filasItems()} vs ${nSA}`);

  // ═════════ 12 · Excepción fuera del periodo (escritorio) ═════════
  await ir(`/admin/docentes/${ctx.u.d2.id}/matriz`, 3500);
  const gD2 = await gruposMes();
  ok("12 · la excepción fuera del semestre se muestra en «Fuera del periodo» (al final)", gD2.at(-1) === "Fuera del periodo", gD2.join(", "));
  ok("12 · el mes de la prórroga no se agrega al cronograma", !(await cabeceraMeses()).some((c) => c.startsWith(MES[Number(finFuera.slice(5, 7)) - 1].slice(0, 3)) && !construirCalendario(sem[SA]).meses.some((m) => m.clave === finFuera.slice(0, 7))));
  await foto("03-admin-excepcion-fuera-del-periodo");

  // ═════════ 8 · Gestor: semestre activo, sin selector ═════════
  await sesion(gestor);
  await ir(`/admin/docentes/${ctx.u.d6.id}/matriz`, 3500);
  ok("8 · gestor: sin selector de semestre", !(await E(p, "return !!document.querySelector('[data-testid=matriz-semestre]')")));
  ok("8 · gestor: el docente con grupo del semestre anterior aparece sin matriz del activo (no se muestran datos del anterior)", (await filasItems()) === 0 && /no tiene matriz asignada en el semestre/.test(await E(p, "return document.body.innerText")));
  await foto("04-gestor-solo-semestre-activo");

  // ═════════ 18 · Docente: consulta histórica en solo lectura ═════════
  await sesion(dH);
  await ir("/docente/matriz", 3500);
  ok("18 · docente: botón «Reportar entregable» en el semestre activo", await E(p, "return [...document.querySelectorAll('button')].some(b=>/Reportar entregable/.test(b.textContent))"));
  ok("18 · docente: selector con su semestre anterior", await E(p, `return [...(document.querySelector('[data-testid=matriz-semestre]')?.options||[])].some(o=>o.value===${JSON.stringify(SP)})`));
  await elegirSemestre(SP);
  ok("18 · semestre anterior en solo lectura (aviso y sin «Reportar entregable»)", /solo lectura/.test(await E(p, "return document.body.innerText")) && !(await E(p, "return [...document.querySelectorAll('button')].some(b=>/Reportar entregable/.test(b.textContent))")));
  await expandirMeses();
  ok("18 · muestra su entregable aprobado del semestre anterior", (await filasItems()) === 1 && /Aprobado/.test(await E(p, "return document.querySelector('.b2-g-row:not(.b2-g-grupo)')?.innerText || ''")));
  await foto("05-docente-consulta-historica");
  await elegirSemestre("");
  ok("32 · docente: al volver al activo no queda el entregable del anterior", (await filasItems()) === ctx.tpl.g1.length, String(await filasItems()));

  // ═════════ Dashboard del docente: avance por mes = calendario ═════════
  await ir("/docente", 3500);
  const mesesPanel = await E(p, "const h=[...document.querySelectorAll('h2')].find(x=>/Avance por mes/.test(x.textContent)); const c=h?.closest('.b2-card'); return c ? [...c.querySelectorAll('.b2-doc .b2-tt')].map(t=>t.textContent.split('·')[0].trim().toLowerCase()) : []");
  ok("14 · dashboard del docente: los meses son los del calendario del semestre", mesesPanel.length === esperadosSA.length && mesesPanel.every((m, i) => esperadosSA[i].toLowerCase().startsWith(m)), mesesPanel.join(", "));
  await foto("06-docente-dashboard-meses");

  // ═════════ 31 · Móvil (390 px) ═════════
  await p.tamano(390, 844);
  await sesion(ctx.u.d2);
  await ir("/docente/matriz", 3500);
  ok("31 · móvil: la matriz se muestra como lista por periodo, sin desbordes", (await E(p, "return !!document.querySelector('.b2-ml')")) && (await sinDesborde()));
  await E(p, "[...document.querySelectorAll('.b2-ml .b2-seg button')].find(b=>b.textContent.trim()==='Mes')?.click(); return true"); await pausa(800);
  const mesMovil = await E(p, "return (document.querySelector('.b2-ml-per strong')?.textContent || '').trim().toLowerCase()");
  ok("31 · móvil: el periodo por mes es un mes del semestre", construirCalendario(sem[SA]).meses.some((m) => mesMovil.startsWith(m.nombre.toLowerCase())), mesMovil);
  ok("12 · móvil: la excepción fuera del periodo aparece en su propia sección", await E(p, "return !!document.querySelector('[data-testid=ml-fuera-periodo]') && /Entregable S6/.test(document.querySelector('[data-testid=ml-fuera-periodo]').innerText)"));
  await foto("07-docente-movil-390");
  await sesion(ctx.admin);
  await ir(`/admin/docentes/${dH.id}/matriz`, 3500);
  ok("31 · móvil: matriz del administrador con selector de semestre sin desbordes", await sinDesborde());
  await foto("08-admin-movil-390");
} catch (e) {
  ok("ejecución sin excepciones", false, String(e?.stack || e).slice(0, 600));
} finally {
  try { await p?.cerrar?.(); } catch { /* */ }
  srv?.kill();
  if (ctx) {
    await q(`DELETE FROM auditoria_eventos WHERE actor_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)`, [`${M}.%`]).catch(() => {});
    await desmontar(pool, ctx).catch((e) => ok("limpieza", false, String(e)));
  }
  await pool.end().catch(() => {});
  if (dist) fs.rmSync(dist, { recursive: true, force: true });
}
console.log(res.join("\n"));
const fallas = res.filter((l) => l.startsWith("FALLA")).length;
console.log(`\n${res.length - fallas}/${res.length} comprobaciones OK · capturas en ${CAPTURAS}`);
process.exit(fallas ? 1 : 0);
