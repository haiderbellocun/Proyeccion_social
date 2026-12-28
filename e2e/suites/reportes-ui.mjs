// Fase 7 · Reportes institucionales por INTERFAZ (Chrome por CDP) en una base DESECHABLE. Backend propio que sirve el frontend compilado,
// con el flujo de preaprobación APAGADO. Datos sintéticos TST_SG. Casos 1–5, 12, 15, 18, 20, 23–24, 32–34 de
// docs/REPORTES_INSTITUCIONALES_Y_DOCENTES.md, con capturas de escritorio, tablet y móvil.
// Solo dentro de scripts/test-aislado.js:  cd backend && node scripts/test-aislado.js ../e2e/suites/reportes-ui.mjs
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
  console.error("reportes-ui solo corre en una base desechable (node scripts/test-aislado.js ../e2e/suites/reportes-ui.mjs)");
  process.exit(2);
}
iniciarSuite("reportes-ui");
const CAPTURAS = path.join(OUT, "reportes-ui");
fs.mkdirSync(CAPTURAS, { recursive: true });
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION;
process.chdir(BACK);
const { pool } = await import(src("src/db.js"));
const { createSessionToken } = await import(src("src/middleware/auth.js"));
const { asignarResponsable } = await import(src("src/services/responsablesService.js"));
const { SA, SP, M, montar, desmontar } = await import(src("test/integration/helpers/fixture-seguimiento.js"));
const q = async (s, p = []) => (await pool.query(s, p)).rows;

const PUERTO = 4376;
const BASE = `http://127.0.0.1:${PUERTO}`;
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const E = (p, js) => p.eval(`(() => { ${js} })()`);
let p, dist, ctx, srv;
const foto = (nombre, completa = true) => p.foto(path.join(CAPTURAS, `${nombre}.png`), { completa }).catch(() => {});
const fmt = (v) => (v == null ? "—" : `${Number(v).toLocaleString("es-CO", { maximumFractionDigits: 1 })}%`);

try {
  ctx = await montar(pool);
  await q(`UPDATE grupos_matriz SET num_proyectos = 2, num_actividades = 1, num_convenios_nuevos = 1, horas_totales = 12 WHERE id = $1`, [ctx.g.g1]);
  const mk = async (n, rol) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Reportes', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.rui${n}@test.local`.toLowerCase(), rol]
  ))[0];
  const gestor = await mk("Gestor", "gestor");
  const pasante = await mk("Pasante", "pasante");
  await asignarResponsable(pool, { docenteId: ctx.u.d1.id, tipo: "gestor", responsableId: gestor.id, semestre: SA, motivo: "Prueba UI de reportes", actorId: ctx.admin.id });
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });

  dist = fs.mkdtempSync(path.join(os.tmpdir(), "proysocial-reportes-dist-"));
  const build = spawnSync(process.execPath, [path.join(RAIZ, "node_modules/vite/bin/vite.js"), "build", "--outDir", dist, "--emptyOutDir"], { cwd: RAIZ, env: { ...process.env, VITE_API_URL: "" }, encoding: "utf8" });
  if (build.status !== 0) throw new Error("Falló la compilación del frontend:\n" + build.stdout.slice(-600) + build.stderr.slice(-600));
  srv = spawn(process.execPath, ["src/index.js"], { cwd: BACK, env: { ...process.env, PORT: String(PUERTO), STATIC_DIR: dist, DEV_LOGIN_ENABLED: "false", NODE_ENV: "test" }, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* iniciando */ } await pausa(150); }

  p = await lanzar({ ancho: 1440, alto: 900 });
  const apiJson = async (u, ruta) => (await fetch(`${BASE}${ruta}`, { headers: { Authorization: `Bearer ${tk(u)}` } })).json();
  const sesion = async (u) => {
    await p.ir(BASE + "/"); await pausa(400);
    await p.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('proysocial:token', ${JSON.stringify(tk(u))}); localStorage.setItem('proysocial:user', ${JSON.stringify(JSON.stringify({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol, foto_url: null }))}); true`);
  };
  const listo = () => p.esperar("!document.querySelector('[data-testid=inf-cargando]') && (document.querySelector('[data-testid=inf-resumen], [data-testid=inf-semanal-resumen], .b2-err, [role=alert]') || document.querySelector('[data-testid=mi-desempeno][aria-busy=false]'))", { ms: 25000 }).catch(() => {});
  const ir = async (qs = "") => { await p.ir(`${BASE}/admin/informes${qs}`); await pausa(1200); await listo(); await pausa(400); };
  const texto = (sel) => E(p, `return (document.querySelector(${JSON.stringify(sel)})?.innerText || '').trim()`);
  const sinDesborde = () => E(p, "return document.documentElement.scrollWidth <= innerWidth + 2");
  const url = () => E(p, "return location.search");
  const elegir = async (testid, valor) => {
    await E(p, `const s = document.querySelector('[data-testid=${testid}]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, ${JSON.stringify(String(valor))}); s.dispatchEvent(new Event('change', { bubbles: true })); return true`);
    await pausa(900); await listo(); await pausa(300);
  };

  // ═════════ 1 · Institucional (administración, escritorio) ═════════
  await sesion(ctx.admin);
  await ir();
  const api = await apiJson(ctx.admin, "/admin/informes");
  const i = api.resumen.indicadores;
  ok("1 · anillo con el cumplimiento consolidado del backend", (await texto("[data-testid=inf-resumen] .b2-dsp-ring-n")) === fmt(i.cumplimiento_pct), `${await texto("[data-testid=inf-resumen] .b2-dsp-ring-n")} vs ${fmt(i.cumplimiento_pct)}`);
  ok("1 · real, esperado y brecha del backend", (await texto("[data-testid=inf-real]")).includes(fmt(i.avance_real_pct)) && (await texto("[data-testid=inf-esperado]")).includes(fmt(i.avance_esperado_pct)));
  ok("1 · semáforo con texto", ["En regla", "En riesgo", "Crítico", "No aplica", "Sin entregables"].includes(await texto("[data-testid=inf-semaforo]")));
  ok("1 · contexto: semestre y fecha de corte", (await texto("[data-testid=inf-contexto]")).includes(SA));
  ok("1 · comparativo de escuelas con «Sin escuela asignada»", /Sin escuela asignada/.test(await texto("[data-testid=inf-escuelas]")) && (await texto("[data-testid=inf-escuelas]")).includes(`${M} Escuela`));
  ok("1 · alertas operativas y metas visibles", !!(await texto("[data-testid=inf-alertas]")) && /Proyectos/.test(await texto("[data-testid=inf-metas]")));
  ok("6 · convenios sin avance inventado", /Avance no disponible/.test(await texto("[data-testid=inf-meta-convenios_nuevos]")));
  ok("10 · docentes sin grupo informados aparte", /sin grupo asignado/.test(await texto("[data-testid=inf-sin-grupo]")));
  ok("29 · flujo apagado: sin desglose de preaprobación", !(await E(p, "return !!document.querySelector('[data-testid=inf-preliminar]')")));
  await foto("01-escritorio-institucional");

  // ═════════ 32 · Navegación institución → escuela → programa → docente → volver ═════════
  await E(p, `[...document.querySelectorAll('[data-testid=inf-escuelas] button.b2-inf-cmp-i')].find(b => b.innerText.includes(${JSON.stringify(`${M} Escuela`)}))?.click(); return true`);
  await pausa(900); await listo(); await pausa(300);
  ok("2 · escuela: URL con el filtro y migas", (await url()).includes(`escuela=${ctx.esc}`) && (await texto(".b2-inf-migas")).includes(`${M} Escuela`));
  const apiE = await apiJson(ctx.admin, `/admin/informes?escuela_id=${ctx.esc}`);
  ok("2 · escuela: cumplimiento del backend y comparativo de programas", (await texto("[data-testid=inf-resumen] .b2-dsp-ring-n")) === fmt(apiE.resumen.indicadores.cumplimiento_pct) && (await texto("[data-testid=inf-programas]")).includes(`${M} Programa 1`));
  await foto("02-escritorio-escuela");
  await E(p, `document.querySelector('[data-testid=inf-programas] button.b2-inf-cmp-i')?.click(); return true`);
  await pausa(900); await listo(); await pausa(300);
  ok("3 · programa: filtro en la URL y docentes del programa", (await url()).includes(`programa=${ctx.prog1}`) && (await texto("[data-testid=inf-docentes-tabla]")).includes(ctx.u.d1.nombre) && !(await texto("[data-testid=inf-docentes-tabla]")).includes(ctx.u.d3.nombre));
  await elegir("filtro-orden", "brecha:asc");
  ok("15 · ordenar por brecha conserva escuela y programa", (await url()).includes("orden=brecha") && (await url()).includes(`programa=${ctx.prog1}`));
  await foto("03-escritorio-programa");
  await E(p, `[...document.querySelectorAll('[data-testid=inf-docentes-tabla] [role=row]')].find(r => r.innerText.includes(${JSON.stringify(ctx.u.d1.nombre)}))?.click(); return true`);
  await pausa(1500); await listo(); await pausa(800);
  ok("4 · individual: abre el docente con el contexto", (await url()).includes(`docente=${ctx.u.d1.id}`) && (await texto("[data-testid=inf-docente-nombre]")).includes(ctx.u.d1.nombre));
  const yo = await apiJson(ctx.u.d1, `/docente/${ctx.u.d1.id}/desempeno`);
  ok("5 · individual = panel del docente (mismo cumplimiento)", (await texto("[data-testid=inf-individual] .b2-dsp-ring-n")) === fmt(yo.indicadores.cumplimiento_pct));
  ok("5 · individual: mismo avance real y esperado", (await texto("[data-testid=inf-individual] .b2-dsp-av")).includes(fmt(yo.indicadores.avance_real_pct)));
  ok("4 · individual en solo lectura: sin botones de acción ni selector de semestre del docente", (await E(p, "return document.querySelectorAll('[data-testid=inf-individual] button.b2-dsp-acc-i').length === 0 && !document.querySelector('[data-testid=desempeno-semestre]')")));
  ok("4 · textos administrativos (no «Mi desempeño»)", /Desempeño del docente/.test(await texto("[data-testid=inf-individual]")) && !/Mi desempeño/.test(await texto("[data-testid=inf-individual]")));
  ok("4 · los mensajes del backend se rotulan como «lo que ve el docente» y la responsabilidad en tercera persona", !!(await texto("[data-testid=mensajes-docente]")) && !/Depende de ti/.test(await texto("[data-testid=inf-individual]")));
  await foto("04-escritorio-individual");
  await E(p, "document.querySelector('[data-testid=volver-consolidado]').click(); return true");
  await pausa(900); await listo(); await pausa(300);
  ok("32 · volver conserva escuela, programa y orden", !(await url()).includes("docente=") && (await url()).includes(`programa=${ctx.prog1}`) && (await url()).includes("orden=brecha") && !!(await texto("[data-testid=inf-docentes-tabla]")));
  await E(p, "document.querySelector('.b2-inf-migas li button')?.click(); return true");
  await pausa(900); await listo(); await pausa(300);
  ok("32 · migas: vuelve al nivel institucional", !(await url()).includes("escuela=") && !!(await texto("[data-testid=inf-escuelas]")));

  // ═════════ 12 · Seguimiento semanal ═════════
  await E(p, "document.querySelector('[data-testid=tab-semanal]').click(); return true");
  await pausa(900); await listo(); await pausa(300);
  ok("12 · semanal: semana 4 en curso, acumulado y movimiento separados", /Semana 4/.test(await texto("[data-testid=inf-semanal-resumen]")) && /Acumulado al corte/.test(await texto("[data-testid=inf-semanal-resumen]")) && /Movimiento de la semana/.test(await texto("[data-testid=inf-semanal-resumen]")));
  await foto("05-escritorio-semanal");
  await elegir("filtro-semana", "2");
  ok("12 · semanal: elegir la semana 2", (await url()).includes("semana=2") && /Semana 2/.test(await texto("[data-testid=inf-semanal-resumen]")));
  await E(p, "document.querySelector('[data-testid=tab-consolidado]').click(); return true");
  await pausa(900); await listo();

  // ═════════ 15 · Cambio de semestre sin datos obsoletos ═════════
  await elegir("filtro-semestre", SP);
  ok("15 · semestre anterior: contexto y aviso de clasificación vigente", (await texto("[data-testid=inf-contexto]")).includes(SP) && !!(await texto("[data-testid=inf-aviso-historico]")));
  ok("15 · sin cifras del semestre activo", !(await texto("[data-testid=inf-docentes-tabla]")).includes(ctx.u.d1.nombre));
  await foto("06-escritorio-semestre-anterior");
  await elegir("filtro-semestre", "");

  // ═════════ 23–24 · Exportaciones desde la interfaz ═════════
  await E(p, `window.__descargas = []; const o = URL.createObjectURL; URL.createObjectURL = (b) => { window.__descargas.push({ tipo: b.type, tam: b.size }); return o.call(URL, b); };
    HTMLAnchorElement.prototype.click = function () { window.__descargas.push({ nombre: this.download }); }; return true`);
  await E(p, "document.querySelector('[data-testid=exportar-xlsx]').click(); return true"); await pausa(2500);
  await E(p, "document.querySelector('[data-testid=exportar-pdf]').click(); return true"); await pausa(2500);
  const desc = await E(p, "return window.__descargas");
  ok("23 · Excel descargado desde la pantalla", desc.some((d) => /spreadsheetml/.test(d.tipo ?? "") && d.tam > 1000) && desc.some((d) => /^proysocial-institucional-.*\.xlsx$/.test(d.nombre ?? "")), JSON.stringify(desc));
  ok("24 · PDF descargado desde la pantalla", desc.some((d) => d.tipo === "application/pdf" && d.tam > 1000), JSON.stringify(desc));

  // ═════════ 34 · Cargando, error y reintento ═════════
  await E(p, `const o = window.fetch; window.fetch = (u, ...r) => String(u).includes('/admin/informes') ? new Promise((ok) => setTimeout(() => ok(o(u, ...r)), 1500)) : o(u, ...r); return true`);
  await elegir("filtro-escuela", String(ctx.esc)).catch(() => {});
  await E(p, `const s = document.querySelector('[data-testid=filtro-escuela]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, ''); s.dispatchEvent(new Event('change', { bubbles: true })); return true`);
  await pausa(300);
  ok("34 · estado de carga visible mientras responde el backend", await E(p, "return !!document.querySelector('[data-testid=inf-cargando]') && !document.querySelector('[data-testid=inf-resumen]')"));
  await listo();
  await ir("?escuela=abc");
  ok("34 · error con mensaje y botón de reintento", /No se pudo cargar el reporte/.test(await E(p, "return document.body.innerText")) && (await E(p, "return [...document.querySelectorAll('button')].some(b => /Reintentar/i.test(b.innerText))")));
  await foto("07-estado-error");
  await ir(`?escuela=${ctx.esc}&q=${encodeURIComponent("zzz-sin-resultados")}`);
  ok("34 · sin resultados: mensaje explícito", /Ningún docente coincide/.test(await texto("[data-testid=inf-docentes-tabla]")));

  // ═════════ 33 · Tablet y móvil ═════════
  for (const [w, h, nombre] of [[768, 1024, "08-tablet-768"], [390, 844, "09-movil-390"], [360, 780, "10-movil-360"]]) {
    await p.tamano(w, h);
    await ir();
    ok(`33 · ${w} px institucional sin desborde`, await sinDesborde());
    await foto(`${nombre}-institucional`);
    await ir(`?vista=semanal`);
    ok(`33 · ${w} px semanal sin desborde`, await sinDesborde());
    await ir(`?docente=${ctx.u.d1.id}`);
    ok(`33 · ${w} px individual sin desborde y con el mismo cumplimiento`, (await sinDesborde()) && (await texto("[data-testid=inf-individual] .b2-dsp-ring-n")) === fmt(yo.indicadores.cumplimiento_pct));
    await foto(`${nombre}-individual`);
  }
  await p.tamano(1440, 900);

  // ═════════ 18 y 20 · Alcance en la interfaz ═════════
  await sesion(gestor);
  await ir();
  const tabla = await texto("[data-testid=inf-docentes-tabla]");
  ok("18 · gestor: solo su docente asignado", tabla.includes(ctx.u.d1.nombre) && !tabla.includes(ctx.u.d2.nombre) && !tabla.includes(ctx.u.d3.nombre));
  ok("18 · gestor: aviso de alcance y migas «Mis docentes asignados»", /tus docentes asignados/.test(await E(p, "return document.body.innerText")) && /Mis docentes asignados/.test(await texto(".b2-inf-migas")));
  ok("18 · gestor: filtros solo con su escuela", (await E(p, "return [...document.querySelectorAll('[data-testid=filtro-escuela] option')].map(o => o.textContent).join('|')")) === `Todas|${M} Escuela`);
  ok("19 · gestor: sin selector de semestres anteriores", await E(p, "return [...document.querySelectorAll('[data-testid=filtro-semestre] option')].length === 1"));
  await foto("11-gestor-alcance");
  await sesion(pasante);
  await p.ir(`${BASE}/admin/informes`); await pausa(2500);
  ok("20 · pasante: sin acceso a la pantalla", !(await E(p, "return !!document.querySelector('[data-testid=reportes-institucionales]')")));
  await foto("12-pasante-sin-acceso", false);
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
