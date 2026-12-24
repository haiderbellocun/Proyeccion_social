// Fase 6 · «Mi desempeño» y «Mis indicadores y avances» por INTERFAZ (Chrome por CDP) en una base DESECHABLE. Backend propio que sirve el
// frontend compilado: uno con el flujo de preaprobación APAGADO y otro ENCENDIDO (solo para el caso 21). Datos sintéticos TST_SG.
// Cubre los casos 1–5, 6–7, 12–19, 21–22, 24–31 de docs/EXPERIENCIA_INDICADORES_DOCENTE.md, con capturas de escritorio, tablet y móvil.
// Solo dentro de scripts/test-aislado.js:  cd backend && node scripts/test-aislado.js ../e2e/suites/desempeno-ui.mjs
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
  console.error("desempeno-ui solo corre en una base desechable (node scripts/test-aislado.js ../e2e/suites/desempeno-ui.mjs)");
  process.exit(2);
}
iniciarSuite("desempeno-ui");
const CAPTURAS = path.join(OUT, "desempeno-ui");
fs.mkdirSync(CAPTURAS, { recursive: true });
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION;
process.chdir(BACK);
const { pool } = await import(src("src/db.js"));
const { createSessionToken } = await import(src("src/middleware/auth.js"));
const { cambiarGrupo } = await import(src("src/services/asignacionDocenteService.js"));
const { registrarDesdeMatriz, aplicarRevisionAdmin } = await import(src("src/services/entregableWorkflowService.js"));
const { SA, SP, M, montar, desmontar } = await import(src("test/integration/helpers/fixture-seguimiento.js"));
const { conSemestreActivo } = await import(src("test/integration/helpers/semestre-activo.js"));
const q = async (s, p = []) => (await pool.query(s, p)).rows;

const PUERTO = { off: 4372, on: 4373 };
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const E = (p, js) => p.eval(`(() => { ${js} })()`);
let p, dist, ctx;
const srv = [];
const foto = (nombre, completa = true) => p.foto(path.join(CAPTURAS, `${nombre}.png`), { completa }).catch(() => {});
const fmt = (v) => (v == null ? "—" : `${Number(v).toLocaleString("es-CO", { maximumFractionDigits: 1 })}%`);

async function levantar(modo, flujo) {
  const env = { ...process.env, PORT: String(PUERTO[modo]), STATIC_DIR: dist, DEV_LOGIN_ENABLED: "false", NODE_ENV: "test" };
  if (flujo) env.PROYSOCIAL_FLUJO_PREAPROBACION = "true";
  const s = spawn(process.execPath, ["src/index.js"], { cwd: BACK, env, stdio: ["ignore", "ignore", "inherit"] });
  srv.push(s);
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(`http://127.0.0.1:${PUERTO[modo]}/health`)).ok) return; } catch { /* iniciando */ } await pausa(150); }
  throw new Error(`servidor ${modo} no arrancó`);
}

try {
  ctx = await montar(pool);
  const FASE31 = (await q(`SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_name = 'proyecto_entregables' AND column_name = 'preaprobado_envio'`))[0].n === 1;
  await q(`UPDATE grupos_matriz SET num_proyectos = 2, num_actividades = 1, num_convenios_nuevos = 1, horas_totales = 12 WHERE id = $1`, [ctx.g.g1]);
  await q(`UPDATE grupos_matriz SET num_proyectos = 3, horas_totales = 30 WHERE id = $1`, [ctx.g.gp]);
  await q(`UPDATE grupos_matriz SET num_proyectos = 0, num_actividades = 0, num_convenios_nuevos = 0, num_convenios_dinamizados = 0, horas_totales = 0 WHERE id = $1`, [ctx.g.g3]);
  const mk = async (n) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado, tipo_docente) VALUES ($1, 'Desempeno', $2, 'docente', 'activo', 'ANTIGUO') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.dui${n}@test.local`.toLowerCase()]
  ))[0];
  // dH: semestre anterior con un aprobado (grupo «anterior») → hoy en el grupo 1.
  const dH = await mk("Historico");
  const pH = (await q(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ($1, $2, $3, 'proyecto', (SELECT fecha_inicio FROM semestres WHERE codigo = $4), 16) RETURNING id`, [`${M} Proyecto historico UI`, ctx.prog1, dH.id, SP]))[0].id;
  await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) SELECT $1, n, s.fecha_inicio + (n - 1) * 7, s.fecha_inicio + (n - 1) * 7 + 6 FROM semestres s, generate_series(1, 16) n WHERE s.codigo = $2`, [pH, SP]);
  await conSemestreActivo(q, SP, async () => {
    await cambiarGrupo(pool, { docenteId: dH.id, grupoId: ctx.g.gp, actorId: ctx.admin.id, motivo: "Grupo del semestre anterior (prueba UI)" });
    const r = await registrarDesdeMatriz(pool, { docenteId: dH.id, actorId: dH.id, plantillaId: ctx.tpl.gp[0], completado: true, proyectoId: pH, datos: { url_evidencia: [`https://drive.google.com/file/d/TSTDUI-${dH.id}/view`] } });
    await aplicarRevisionAdmin(pool, { entregableId: r.entregable_id, estadoNuevo: "aprobado", actorId: ctx.admin.id });
  });
  await cambiarGrupo(pool, { docenteId: dH.id, grupoId: ctx.g.g1, actorId: ctx.admin.id, motivo: "Cambio al semestre activo (prueba UI)" });
  // dF: grupo del semestre activo con entregables TODOS futuros (sin exigibles).
  const gF = (await q(`INSERT INTO grupos_matriz (nombre, descripcion, tipo_docente, horas_totales, num_proyectos, num_actividades, num_convenios_nuevos, num_convenios_dinamizados, activo, semestre) VALUES ($1, 's', 'ANTIGUO', 8, 1, 0, 0, 0, true, $2) RETURNING id`, [`${M} Grupo futuro`, SA]))[0].id;
  for (const w of [10, 12]) await q(`INSERT INTO plantilla_entregables (grupo_id, numero, categoria, fase, mes, semana_numero, entregable, descripcion_evidencia, horas, dias_inicio_desde_feb, dias_fin_desde_feb) VALUES ($1, $2, 'Proyecto', 'Proyecto', 'Mayo', $2, $3, 'Soporte', 2, $4, $5)`, [gF, w, `${M} Entregable futuro S${w}`, (w - 1) * 7, (w - 1) * 7 + 4]);
  const dF = await mk("Futuro");
  await cambiarGrupo(pool, { docenteId: dF.id, grupoId: gF, actorId: ctx.admin.id, motivo: "Prueba UI sin exigibles" });
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });

  dist = fs.mkdtempSync(path.join(os.tmpdir(), "proysocial-desempeno-dist-"));
  const build = spawnSync(process.execPath, [path.join(RAIZ, "node_modules/vite/bin/vite.js"), "build", "--outDir", dist, "--emptyOutDir"], { cwd: RAIZ, env: { ...process.env, VITE_API_URL: "" }, encoding: "utf8" });
  if (build.status !== 0) throw new Error("Falló la compilación del frontend:\n" + build.stdout.slice(-600) + build.stderr.slice(-600));
  await levantar("off", false);
  if (FASE31) await levantar("on", true);

  let BASE = `http://127.0.0.1:${PUERTO.off}`;
  p = await lanzar({ ancho: 1440, alto: 900 });
  const apiJson = async (u, ruta) => (await fetch(`${BASE}${ruta}`, { headers: { Authorization: `Bearer ${tk(u)}` } })).json();
  const sesion = async (u) => {
    await p.ir(BASE + "/"); await pausa(400);
    await p.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('proysocial:token', ${JSON.stringify(tk(u))}); localStorage.setItem('proysocial:user', ${JSON.stringify(JSON.stringify({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol, foto_url: null }))}); true`);
  };
  const listo = () => p.esperar("document.querySelector('[data-testid=mi-desempeno]') && document.querySelector('[data-testid=mi-desempeno]').getAttribute('aria-busy') === 'false'", { ms: 20000 }).catch(() => {});
  const irPanel = async () => { await p.ir(BASE + "/docente"); await pausa(1500); await listo(); await pausa(500); };
  const texto = (sel) => E(p, `return (document.querySelector(${JSON.stringify(sel)})?.innerText || '').trim()`);
  const sinDesborde = () => E(p, "return document.documentElement.scrollWidth <= innerWidth + 2");

  // ═════════ 1–5 · Indicador principal y complementarios (escritorio) ═════════
  await sesion(ctx.u.d1);
  await irPanel();
  const api1 = await apiJson(ctx.u.d1, `/docente/${ctx.u.d1.id}/desempeno`);
  const ind = api1.indicadores;
  ok("1 · el anillo muestra el cumplimiento canónico del backend", (await texto(".b2-dsp-ring-n")) === fmt(ind.cumplimiento_pct), `${await texto(".b2-dsp-ring-n")} vs ${fmt(ind.cumplimiento_pct)}`);
  ok("5 · semáforo canónico con texto (no solo color)", (await texto(".b2-dsp-sem")) === "Crítico" && ind.semaforo === "rojo");
  ok("1 · exigibles aprobados / exigibles visibles", (await texto(".b2-dsp-hero-t p")).includes(`${ind.exigibles_aprobados} de ${ind.exigibles}`));
  const av = await texto(".b2-dsp-av");
  ok("3 · avance real y esperado del backend", av.includes(fmt(ind.avance_real_pct)) && av.includes(fmt(ind.avance_esperado_pct)));
  ok("4 · brecha negativa en pp con su texto", (await texto(".b2-dsp-brecha")).includes("por debajo") && (await E(p, "return document.querySelector('.b2-dsp-brecha').dataset.signo")) === "neg");
  ok("1 · contexto: semestre, semana y fecha de corte", /Semestre\s+2088A/.test(await texto(".b2-dsp-ctx")) && /semana\s+4/.test(await texto(".b2-dsp-ctx")));
  ok("19 · acciones del docente: vencido observado con su comentario", (await texto("[data-area=acciones]")).includes("Falta el anexo firmado"));
  ok("20 · revisión institucional separada de las acciones del docente", /Depende de la revisión institucional/i.test(await texto("[data-area=acciones]")) && api1.acciones.revision.en_revision.total === 1);
  ok("22 · flujo apagado: sin indicadores de preaprobación", !(await E(p, "return /revisión preliminar/i.test(document.querySelector('[data-testid=mis-entregables]')?.innerText||'')")));
  const comp = await texto("[data-testid=mis-entregables]");
  const pt = api1.complementarios.particion;
  ok("5 · partición sin duplicados (aprobados + en revisión + pendientes + vencidos = programados)", pt.aprobados + pt.en_revision + pt.pendientes + pt.vencidos === pt.programados && comp.includes("transversales"));
  ok("31 · accesibilidad: anillo con etiqueta, figura con tabla de datos, encabezados", (await E(p, "return !!document.querySelector('.b2-dsp-ring[role=img][aria-label]') && !!document.querySelector('[data-area=evolucion] details.b2-fig-tabla') && document.querySelectorAll('[data-testid=mi-desempeno] h2, [data-testid=mis-indicadores] h2').length >= 2")));
  await foto("01-escritorio-mi-desempeno");

  // ═════════ 6–7 · Evolución semanal y mensual ═════════
  const ejeS = await E(p, "return [...document.querySelectorAll('[data-area=evolucion] .b2-la-ax')].map(t=>t.textContent).filter(t=>/^S\\d/.test(t))");
  ok("6 · evolución semanal con semanas del calendario", ejeS.length >= 6 && ejeS[0] === "S1", ejeS.slice(0, 4).join(","));
  await E(p, "[...document.querySelectorAll('[data-area=evolucion] .b2-seg button')].find(b=>b.textContent==='Mensual').click(); return true"); await pausa(500);
  const ejeM = await E(p, "return [...document.querySelectorAll('[data-area=evolucion] .b2-la-ax')].map(t=>t.textContent).filter(t=>!/%$/.test(t))");
  ok("7 · evolución mensual con los meses del calendario", ejeM.length === api1.calendario.meses.length, `${ejeM.join(",")}`);
  await foto("02-escritorio-evolucion-mensual", false);

  // ═════════ 12–14 · Mis indicadores y avances ═════════
  const filas = await E(p, "return document.querySelectorAll('[data-testid=mis-indicadores] .b2-dsp-mrow').length");
  ok("12 · una fila por meta asignada del grupo", filas === api1.metas.items.filter((m) => m.asignada).length, String(filas));
  ok("13 · convenios: «Avance no disponible» (no se inventa)", /Avance no disponible/.test(await texto("[data-testid=meta-convenios_nuevos]")));
  await E(p, "document.querySelector('[data-testid=meta-proyectos] button').focus(); return true");
  await p.eval("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); document.activeElement.click(); true"); await pausa(500);
  const det = await texto("[data-testid=meta-detalle-proyectos]");
  ok("12 · detalle de la meta: meta, avance, iniciativas, observaciones y entregables", det.includes("Meta asignada") && det.includes("Proyecto 1") && det.includes("Falta el anexo firmado") && /Ver los 6 entregables/.test(det));
  ok("31 · teclado: la fila de la meta expone aria-expanded", (await E(p, "return document.querySelector('[data-testid=meta-proyectos] button').getAttribute('aria-expanded')")) === "true");
  await E(p, "document.querySelector('[data-testid=mis-indicadores]').scrollIntoView(); return true"); await pausa(300);
  await foto("03-escritorio-mis-indicadores-detalle");

  // ═════════ 25 y 14 · Cambio de semestre sin datos obsoletos; metas del grupo histórico ═════════
  await sesion(dH);
  await irPanel();
  const gAct = await texto("[data-testid=mis-indicadores] .b2-card-n");
  ok("14 · semestre activo: metas del grupo vigente", /Grupo 1/.test(gAct), gAct);
  await E(p, `const s=document.querySelector('[data-testid=desempeno-semestre]'); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(SP)}); s.dispatchEvent(new Event('change',{bubbles:true})); return true`);
  await pausa(300);
  await listo(); await pausa(500);
  ok("14 · semestre anterior: metas del grupo de ese semestre y solo lectura", /Grupo anterior/.test(await texto("[data-testid=mis-indicadores] .b2-card-n")) && /Consulta de un semestre anterior/.test(await texto("[data-testid=mi-desempeno]")));
  ok("25 · al cambiar de semestre no queda el contexto del activo", !/2088A/.test(await texto(".b2-dsp-ctx")) && /2087B/.test(await texto(".b2-dsp-ctx")));
  await foto("04-escritorio-semestre-anterior");
  // 26 · carga y error: retraso y luego fallo de la solicitud al volver al activo.
  await E(p, "window.__f=window.fetch; window.fetch=(u,...a)=>/\\/desempeno/.test(String(u))?new Promise(r=>setTimeout(()=>r(window.__f(u,...a)),2500)):window.__f(u,...a); return true");
  await E(p, "const s=document.querySelector('[data-testid=desempeno-semestre]'); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s,''); s.dispatchEvent(new Event('change',{bubbles:true})); return true");
  await pausa(600);
  ok("26 · estado de carga: aria-busy y esqueleto, sin datos del semestre anterior", (await E(p, "return document.querySelector('[data-testid=mi-desempeno]').getAttribute('aria-busy')")) === "true" && (await E(p, "return !!document.querySelector('[data-testid=mi-desempeno] .b2-skel-w') && !document.querySelector('.b2-dsp-ring')")));
  await listo(); await pausa(400);
  ok("25 · de vuelta al activo: grupo vigente", /Grupo 1/.test(await texto("[data-testid=mis-indicadores] .b2-card-n")));
  await E(p, "window.fetch=(u,...a)=>/\\/desempeno/.test(String(u))?Promise.reject(new TypeError('Failed to fetch')):window.__f(u,...a); return true");
  await E(p, `const s=document.querySelector('[data-testid=desempeno-semestre]'); const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(SP)}); s.dispatchEvent(new Event('change',{bubbles:true})); return true`);
  await pausa(1200);
  ok("26 · estado de error con reintento y sin datos ficticios", /No se pudo cargar tu desempeño/.test(await texto("[data-testid=mi-desempeno]")) && (await E(p, "return !document.querySelector('.b2-dsp-ring') && !document.querySelector('[data-testid=mis-indicadores]')")));
  await foto("05-estado-error", false);
  await E(p, "window.fetch=window.__f; [...document.querySelectorAll('[data-testid=mi-desempeno] button')].find(b=>/Reintentar/.test(b.textContent)).click(); return true");
  await pausa(500); await listo(); await pausa(400);
  ok("26 · «Reintentar» recupera los datos del semestre elegido", /Grupo anterior/.test(await texto("[data-testid=mis-indicadores] .b2-card-n")));

  // ═════════ Estados vacíos ═════════
  await sesion(dF);
  await irPanel();
  ok("2 · sin exigibles: «No aplica», anillo neutro, sin 0 % ni 100 %", (await texto(".b2-dsp-ring-n")) === "No aplica" && (await E(p, "return document.querySelector('.b2-dsp-ring').dataset.tono")) === "neutro" && !/100%|0%/.test(await texto(".b2-dsp-ring-n")));
  ok("2 · mensaje «Todavía no tienes entregables exigibles»", /Todavía no tienes entregables exigibles/.test(await texto("[data-testid=mi-desempeno]")));
  await foto("06-estado-sin-exigibles");
  await sesion(ctx.u.d4);
  await irPanel();
  ok("15 · docente sin grupo: sin asignación y sin metas", /Aún no tienes una matriz asignada|Sin actividades en el semestre/.test(await texto("[data-testid=desempeno-sin-matriz]")) && /no hay metas asignadas/i.test(await texto("[data-testid=mis-indicadores]")));
  await foto("07-estado-sin-grupo");
  await sesion(ctx.u.d5);
  await irPanel();
  ok("16 · grupo sin entregables y sin metas: estados explícitos", (await texto(".b2-dsp-ring-n")) === "Sin entregables" && /no tiene metas institucionales asignadas/.test(await texto("[data-testid=mis-indicadores]")));
  await foto("08-estado-sin-entregables-sin-metas");

  // ═════════ 27–30 · Tablet y móvil ═════════
  await sesion(ctx.u.d1);
  for (const [w, h, nombre] of [[768, 1024, "09-tablet-768"], [390, 844, "10-movil-390"], [360, 780, "11-movil-360"]]) {
    await p.tamano(w, h);
    await irPanel();
    ok(`${w === 768 ? 29 : w === 390 ? 28 : 27} · ${w} px sin desborde horizontal`, await sinDesborde());
    const orden = await E(p, "const y=(s)=>{const e=document.querySelector(s); return e? e.getBoundingClientRect().top + scrollY : -1}; return [y('[data-area=hero]'), y('[data-area=acciones]'), y('[data-area=avance]'), y('[data-area=evolucion]'), y('[data-testid=mis-indicadores]'), y('[data-testid=mis-entregables]')]");
    const creciente = orden.every((v, i) => v >= 0 && (i === 0 || v > orden[i - 1]));
    if (w < 600) ok(`${w === 390 ? 28 : 27} · ${w} px: orden móvil (indicador, acciones, avance, evolución, metas, complementarios)`, creciente, orden.join(","));
    ok(`${w} px: el anillo se lee completo`, (await texto(".b2-dsp-ring-n")) === fmt(ind.cumplimiento_pct));
    await E(p, "document.querySelector('[data-testid=meta-proyectos] button')?.click(); return true"); await pausa(400);
    ok(`${w} px: detalle de la meta sin desborde`, (await sinDesborde()) && (await E(p, "return !!document.querySelector('[data-testid=meta-detalle-proyectos]')")));
    await foto(nombre);
  }
  await p.tamano(1440, 900);
  ok("30 · escritorio (1440 px) sin desborde", (await irPanel(), await sinDesborde()));

  // ═════════ 21 · Preaprobación activa ═════════
  if (FASE31) {
    BASE = `http://127.0.0.1:${PUERTO.on}`;
    await sesion(ctx.u.d1);
    await irPanel();
    ok("21 · flujo activo: pendientes de revisión preliminar visibles", /Pendientes de revisión preliminar/.test(await texto("[data-testid=mis-entregables]")) && /Pendientes de revisión preliminar/.test(await texto("[data-area=acciones]")));
    ok("21 · el indicador principal no cambia con el flujo", (await texto(".b2-dsp-ring-n")) === fmt(ind.cumplimiento_pct));
    await foto("12-preaprobacion-activa");
  } else ok("21 · flujo activo (requiere fase31)", false, "la base desechable no tiene fase31");
} catch (e) {
  ok("ejecución sin excepciones", false, String(e?.stack || e).slice(0, 600));
} finally {
  try { await p?.cerrar?.(); } catch { /* */ }
  for (const s of srv) s.kill();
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
