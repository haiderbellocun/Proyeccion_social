// Matriz B2 · agrupación temporal: mes académico real → fase temática (sin meses heredados de la plantilla) → entregables.
// Interfaz real (Chrome por CDP) en una base DESECHABLE, con un backend propio que sirve el frontend compilado. Datos sintéticos.
//   · semestre activo que cruza de año (dic → mar) y un semestre anterior consultado con el selector del administrador;
//   · fases solo temporales («Febrero», «Febrero - Marzo»), temporales y temáticas («Marzo  Gestión…», «4. PROYECTO 2 -  MARZO»),
//     sin referencia temporal («1. CAPACITACIÓN…») y vacías;
//   · un entregable que empieza en diciembre y vence en enero (va solo en enero: mes de su fecha límite efectiva);
//   · sin duplicados, contadores por mes y fase, vistas de docente y administración, escritorio y móvil.
// Solo dentro de scripts/test-aislado.js:  cd backend && node scripts/test-aislado.js ../e2e/suites/matriz-fases-ui.mjs
// E2E_ETAPA=antes|despues separa las capturas (por omisión «despues»). Capturas en E2E_OUT/matriz-fases-ui/<etapa>.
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
  console.error("matriz-fases-ui solo corre en una base desechable (node scripts/test-aislado.js ../e2e/suites/matriz-fases-ui.mjs)");
  process.exit(2);
}
iniciarSuite("matriz-fases-ui");
const ETAPA = process.env.E2E_ETAPA === "antes" ? "antes" : "despues";
const CAPTURAS = path.join(OUT, "matriz-fases-ui", ETAPA);
fs.mkdirSync(CAPTURAS, { recursive: true });
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION;
process.chdir(BACK);
const { pool } = await import(src("src/db.js"));
const { createSessionToken } = await import(src("src/middleware/auth.js"));
const { cambiarGrupo } = await import(src("src/services/asignacionDocenteService.js"));
const { registrarDesdeMatriz, aplicarRevisionAdmin } = await import(src("src/services/entregableWorkflowService.js"));
const { construirCalendario, normalizarCalendario, sumarDias } = await import(src("src/services/matrizService.js"));
const { SA, SP, M, montar, desmontar } = await import(src("test/integration/helpers/fixture-seguimiento.js"));
const { conSemestreActivo } = await import(src("test/integration/helpers/semestre-activo.js"));
const q = async (s, p = []) => (await pool.query(s, p)).rows;

const PUERTO = 4377;
const BASE = `http://127.0.0.1:${PUERTO}`;
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const E = (p, js) => p.eval(`(() => { ${js} })()`);
let p, dist, ctx, srv;
const foto = (nombre) => p.foto(path.join(CAPTURAS, `${nombre}.png`)).catch(() => {});
const RE_MES = /(enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre)/i;

// Fases tal como llegan de las plantillas institucionales importadas (patrones reales de la base).
const F_GESTION = "Marzo  Gestión con los aliados y formulación de proyectos";
const F_CAPAC = "1. CAPACITACIÓN Y ASISTENCIA TÉCNICA";
const F_PROY2 = "4. PROYECTO 2 -  MARZO";
const F_IMPACTO = "Abril Impacto Social: Desarrollo de proyectos";
const F_EVAL = "Mayo Evaluación del proyecto, Gestión documental y certificaciones";

try {
  ctx = await montar(pool);
  const cal = normalizarCalendario((await q(`SELECT codigo, fecha_inicio, fecha_fin, numero_semanas FROM semestres WHERE codigo = $1`, [SA]))[0]);
  const calP = normalizarCalendario((await q(`SELECT codigo, fecha_inicio, fecha_fin, numero_semanas FROM semestres WHERE codigo = $1`, [SP]))[0]);
  const ini = cal.fecha_inicio;
  const mesDe = (d) => sumarDias(ini, d).slice(0, 7);
  const etiquetaMes = (clave, c = cal) => { const m = construirCalendario(c).meses.find((x) => x.clave === clave); return m ? `${m.nombre} ${m.anio}` : clave; };

  const grupo = async (nombre, sem) => (await q(
    `INSERT INTO grupos_matriz (nombre, descripcion, tipo_docente, horas_totales, num_proyectos, num_actividades, num_convenios_nuevos, num_convenios_dinamizados, activo, semestre)
     VALUES ($1, 's', 'ANTIGUO', 20, 1, 1, 0, 0, true, $2) RETURNING id`, [`${M} ${nombre}`, sem]
  ))[0].id;
  const plantilla = async (g, numero, fase, mes, d0, d1) => (await q(
    `INSERT INTO plantilla_entregables (grupo_id, numero, categoria, fase, mes, semana_numero, entregable, descripcion_evidencia, horas, dias_inicio_desde_feb, dias_fin_desde_feb)
     VALUES ($1, $2, 'Proyecto', $3, $4, $5, $6, 'Cargar soporte', 2, $7, $8) RETURNING id`,
    [g, numero, fase, mes, Math.floor(d0 / 7) + 1, `${M} E${String(numero).padStart(2, "0")}`, d0, d1]
  ))[0].id;

  const gF = await grupo("Grupo fases", SA);
  // [numero, fase (plantilla), mes (plantilla), día inicio, día fin] — días desde el inicio del semestre activo.
  const defs = [
    [1, "Febrero", "Febrero", 2, 6],
    [2, "Febrero", "Febrero", 9, 13],
    [3, F_GESTION, "Marzo", 15, 19],
    [4, F_GESTION, "Marzo", 22, 31], // empieza en un mes y vence en otro
    [5, F_CAPAC, "Marzo", 33, 37],
    [6, F_PROY2, "Marzo", 40, 44],
    [7, F_IMPACTO, "Abril", 60, 64],
    [8, "Febrero - Marzo", "Abril", 62, 66],
    [9, "", "Abril", 70, 74],
    [10, F_EVAL, "Mayo", 90, 100],
  ];
  const tpl = {};
  for (const [n, fase, mes, d0, d1] of defs) tpl[n] = await plantilla(gF, n, fase, mes, d0, d1);
  const fasesAntes = await q(`SELECT id, fase, mes, dias_inicio_desde_feb, dias_fin_desde_feb FROM plantilla_entregables WHERE grupo_id = $1 ORDER BY id`, [gF]);

  const doc = (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, programa_id, estado, tipo_docente) VALUES ($1, 'Fases', $2, 'docente', $3, 'activo', 'ANTIGUO') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_DocFases`, `${M}.docfases@test.local`.toLowerCase(), ctx.prog1]
  ))[0];
  const pr = (await q(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ($1, $2, $3, 'proyecto', $4::date, 16) RETURNING id`, [`${M} Proyecto fases`, ctx.prog1, doc.id, ini]))[0].id;
  for (let n = 1; n <= 16; n += 1) await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) VALUES ($1, $2, $3::date, $4::date)`, [pr, n, sumarDias(ini, (n - 1) * 7), sumarDias(ini, (n - 1) * 7 + 6)]);

  // Semestre anterior: un grupo con fases temporales, consultado con el selector del administrador (historial de grupos).
  const gP = await grupo("Grupo fases anterior", SP);
  const tplP1 = await plantilla(gP, 1, "Agosto Planeación del semestre", "Agosto", 3, 8);
  await plantilla(gP, 2, "Septiembre", "Septiembre", 40, 45);
  const prP = (await q(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ($1, $2, $3, 'proyecto', $4::date, 16) RETURNING id`, [`${M} Proyecto fases anterior`, ctx.prog1, doc.id, calP.fecha_inicio]))[0].id;
  for (let n = 1; n <= 16; n += 1) await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) VALUES ($1, $2, $3::date, $4::date)`, [prP, n, sumarDias(calP.fecha_inicio, (n - 1) * 7), sumarDias(calP.fecha_inicio, (n - 1) * 7 + 6)]);
  await conSemestreActivo(q, SP, async () => {
    await cambiarGrupo(pool, { docenteId: doc.id, grupoId: gP, actorId: ctx.admin.id, motivo: "Grupo del semestre anterior (prueba de fases)" });
    const r = await registrarDesdeMatriz(pool, { docenteId: doc.id, actorId: doc.id, plantillaId: tplP1, completado: true, proyectoId: prP, datos: { url_evidencia: [`https://drive.google.com/file/d/TSTFASEP-${doc.id}/view`] } });
    await aplicarRevisionAdmin(pool, { entregableId: r.entregable_id, estadoNuevo: "aprobado", actorId: ctx.admin.id });
  });
  await cambiarGrupo(pool, { docenteId: doc.id, grupoId: gF, actorId: ctx.admin.id, motivo: "Grupo con fases del semestre activo (prueba)" });
  // Estados: E03 aprobado, E05 enviado (ambos cuentan como reportados en los contadores).
  const r3 = await registrarDesdeMatriz(pool, { docenteId: doc.id, actorId: doc.id, plantillaId: tpl[3], completado: true, proyectoId: pr, datos: { url_evidencia: [`https://drive.google.com/file/d/TSTFASE3-${doc.id}/view`] } });
  await aplicarRevisionAdmin(pool, { entregableId: r3.entregable_id, estadoNuevo: "aprobado", actorId: ctx.admin.id });
  await registrarDesdeMatriz(pool, { docenteId: doc.id, actorId: doc.id, plantillaId: tpl[5], completado: true, proyectoId: pr, datos: { url_evidencia: [`https://drive.google.com/file/d/TSTFASE5-${doc.id}/view`] } });
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });

  dist = fs.mkdtempSync(path.join(os.tmpdir(), "proysocial-fases-dist-"));
  const build = spawnSync(process.execPath, [path.join(RAIZ, "node_modules/vite/bin/vite.js"), "build", "--outDir", dist, "--emptyOutDir"], { cwd: RAIZ, env: { ...process.env, VITE_API_URL: "" }, encoding: "utf8" });
  if (build.status !== 0) throw new Error("Falló la compilación del frontend:\n" + build.stdout.slice(-600) + build.stderr.slice(-600));
  srv = spawn(process.execPath, ["src/index.js"], { cwd: BACK, env: { ...process.env, PORT: String(PUERTO), STATIC_DIR: dist, DEV_LOGIN_ENABLED: "false", NODE_ENV: "test" }, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* iniciando */ } await pausa(150); }

  p = await lanzar({ ancho: 1440, alto: 900 });
  const sesion = async (u) => {
    await p.ir(BASE + "/"); await pausa(400);
    await p.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('proysocial:token', ${JSON.stringify(tk(u))}); localStorage.setItem('proysocial:user', ${JSON.stringify(JSON.stringify({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol, foto_url: null }))}); true`);
  };
  const ir = async (ruta, espera = 3000) => { await p.ir(BASE + ruta); await pausa(espera); await p.esperar("!document.querySelector('.b2-skel-w')", { ms: 15000 }).catch(() => {}); await pausa(400); };
  const expandirTodo = async () => {
    for (let k = 0; k < 3; k += 1) { await E(p, "document.querySelectorAll('.b2-g-grupo[aria-expanded=false]').forEach(r => r.click()); return true"); await pausa(400); }
  };
  // Estructura visible: [{ nivel, label, cnt }] para grupos y { item } para entregables, en orden.
  const estructura = () => E(p, `return [...document.querySelectorAll('.b2-g-l')].length ? [...document.querySelectorAll('.b2-g-row')].map(r => {
      if (r.classList.contains('b2-g-grupo')) return { nivel: Number(r.dataset.nivel), label: r.querySelector('.b2-tt-g')?.textContent.trim() || '', cnt: r.querySelector('.b2-cnt')?.textContent.trim() || '' };
      return { item: (r.querySelector('.b2-c-t .b2-tt')?.textContent || '').trim() };
    }) : []`);
  const arbol = (filas) => {
    const out = []; let mes = null; let fase = null;
    for (const f of filas) {
      if (f.nivel === 1) { mes = { mes: f.label, cnt: f.cnt, fases: [], directos: [] }; out.push(mes); fase = null; }
      else if (f.nivel === 2) { fase = { fase: f.label, cnt: f.cnt, items: [] }; mes?.fases.push(fase); }
      else if (f.item) { if (fase) fase.items.push(f.item); else mes?.directos.push(f.item); }
    }
    return out;
  };
  const num = (s) => Number((s.match(/E(\d+)$/) || [])[1]);
  const comprobarActivo = async (vista) => {
    await expandirTodo();
    const a = arbol(await estructura());
    const meses = a.map((m) => m.mes);
    const esperados = [...new Set(defs.map(([, , , , d1]) => mesDe(d1)))].map((k) => etiquetaMes(k));
    ok(`${vista} · único nivel temporal = mes y año reales del calendario (orden cronológico, cruza de año)`, meses.join("|") === esperados.join("|"), `${meses.join(", ")} · esperado: ${esperados.join(", ")}`);
    const fases = a.flatMap((m) => m.fases.map((f) => f.fase));
    ok(`${vista} · ningún encabezado secundario contiene un mes de la plantilla`, fases.length > 0 && !fases.some((f) => RE_MES.test(f)), fases.join(" | "));
    const g = (k) => a.find((m) => m.mes === etiquetaMes(mesDe(k)));
    const mDic = g(6); const mEne = g(31); const mFeb = g(64); const mMar = g(100);
    ok(`${vista} · fase solo temporal («Febrero»): sus entregables van directo bajo el mes, sin nivel redundante`, !!mDic && mDic.directos.map(num).join(",") === "1,2" && !mDic.fases.some((f) => /^febrero$/i.test(f.fase)), JSON.stringify(mDic));
    ok(`${vista} · «Marzo  Gestión con los aliados…» se muestra como «Gestión con los aliados y formulación de proyectos»`, !!mDic?.fases.find((f) => f.fase === "Gestión con los aliados y formulación de proyectos" && f.items.map(num).join(",") === "3"));
    ok(`${vista} · fase con mes al final («4. PROYECTO 2 -  MARZO») → «4. PROYECTO 2»`, !!mEne?.fases.find((f) => f.fase === "4. PROYECTO 2" && f.items.map(num).join(",") === "6"));
    ok(`${vista} · fase sin referencia temporal se conserva tal cual`, !!mEne?.fases.find((f) => f.fase === F_CAPAC && f.items.map(num).join(",") === "5"));
    ok(`${vista} · entregable que empieza en un mes y vence en otro: solo en el mes de su fecha límite`, !!mEne?.fases.find((f) => f.fase === "Gestión con los aliados y formulación de proyectos" && f.items.map(num).join(",") === "4") && !mDic?.fases.some((f) => f.items.map(num).includes(4)));
    ok(`${vista} · rango solo temporal («Febrero - Marzo») y fase vacía: entregables directo bajo el mes, antes de las fases`, !!mFeb && mFeb.directos.map(num).sort((x, y) => x - y).join(",") === "8,9" && mFeb.fases.map((f) => `${f.fase}:${f.items.map(num)}`).join("|") === "Impacto Social: Desarrollo de proyectos:7", JSON.stringify(mFeb));
    ok(`${vista} · «Mayo Evaluación…» → «Evaluación del proyecto, Gestión documental y certificaciones»`, !!mMar?.fases.find((f) => f.fase === "Evaluación del proyecto, Gestión documental y certificaciones"));
    const todos = a.flatMap((m) => [...m.directos, ...m.fases.flatMap((f) => f.items)]).map(num);
    ok(`${vista} · sin duplicados: 10 entregables, cada uno una sola vez`, todos.length === 10 && new Set(todos).size === 10, todos.join(","));
    ok(`${vista} · contadores del mes = reportados/total de sus entregables (dic 1/3, ene 1/3, feb 0/3, mar 0/1)`, [mDic, mEne, mFeb, mMar].map((m) => m?.cnt).join(" ") === "1/3 1/3 0/3 0/1", [mDic, mEne, mFeb, mMar].map((m) => m?.cnt).join(" "));
    ok(`${vista} · contadores de fase coherentes`, mDic?.fases[0]?.cnt === "1/1" && mEne?.fases.find((f) => f.fase === F_CAPAC)?.cnt === "1/1");
    return a;
  };

  // ═════════ Docente (escritorio) ═════════
  await sesion(doc);
  await ir("/docente/matriz", 3500);
  await expandirTodo();
  await foto("01-docente-matriz-1440");
  await comprobarActivo("docente");
  await E(p, `[...document.querySelectorAll('.b2-g-row:not(.b2-g-grupo)')].find(r => /E01$/.test(r.querySelector('.b2-c-t .b2-tt')?.textContent.trim() || ''))?.click(); return true`); await pausa(1200);
  const faseDetalle = await E(p, "const dt=[...document.querySelectorAll('dt')].find(d=>d.textContent.trim()==='Fase'); return dt ? (dt.nextElementSibling?.textContent || '').trim() : null");
  ok("docente · detalle de E01 (fase «Febrero»): Fase «—», sin el mes heredado", faseDetalle === "—", String(faseDetalle));
  await foto("02-docente-detalle-entregable");

  // ═════════ Búsqueda por el nombre de fase corregido ═════════
  const buscar = async (texto) => {
    await E(p, `const i=document.querySelector('input[aria-label="Buscar en la matriz"]'); const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; set.call(i, ${JSON.stringify(texto)}); i.dispatchEvent(new Event('input',{bubbles:true})); return true`);
    await pausa(900);
    return { items: (await estructura()).filter((f) => f.item).map((f) => num(f.item)) };
  };
  const b1 = await buscar("gestión con los aliados");
  ok("búsqueda · «gestión con los aliados» encuentra E03 y E04 (dos meses), cada uno una vez", b1.items.slice().sort((x, y) => x - y).join(",") === "3,4", b1.items.join(","));
  const b2 = await buscar("4. proyecto 2");
  ok("búsqueda · «4. proyecto 2» (fase con mes final retirado) encuentra solo E06", b2.items.join(",") === "6", b2.items.join(","));
  const b3 = await buscar("febrero");
  ok("búsqueda · «febrero» (mes heredado de la plantilla) no devuelve entregables de diciembre a marzo", b3.items.length === 0, b3.items.join(","));
  const b4 = await buscar("evaluación del proyecto");
  ok("búsqueda · «evaluación del proyecto» encuentra solo E10, sin duplicados", b4.items.join(",") === "10", b4.items.join(","));
  await buscar("gestión con los aliados");
  await foto("02b-docente-busqueda-fase");
  await buscar("");
  await expandirTodo();
  ok("búsqueda · al limpiarla vuelven los 10 entregables", (await estructura()).filter((f) => f.item).length === 10);

  // ═════════ Administración (escritorio): misma lógica ═════════
  await sesion(ctx.admin);
  await ir(`/admin/docentes/${doc.id}/matriz`, 3500);
  await expandirTodo();
  await foto("03-admin-matriz-1440");
  await comprobarActivo("administración");
  // Semestre anterior con el selector: también sin meses heredados.
  await E(p, `const s=document.querySelector('[data-testid=matriz-semestre]'); if(!s) return false; const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(SP)}); s.dispatchEvent(new Event('change',{bubbles:true})); return true`);
  await pausa(2500); await p.esperar("!document.querySelector('.b2-skel-w')", { ms: 15000 }).catch(() => {}); await pausa(400);
  await expandirTodo();
  const aP = arbol(await estructura());
  ok("semestre anterior · meses reales de ese semestre", aP.length > 0 && aP.every((m) => construirCalendario(calP).meses.some((x) => `${x.nombre} ${x.anio}` === m.mes)), aP.map((m) => m.mes).join(", "));
  ok("semestre anterior · «Agosto Planeación…» → «Planeación del semestre»; «Septiembre» sin nivel redundante", aP.some((m) => m.fases.some((f) => f.fase === "Planeación del semestre")) && !aP.some((m) => m.fases.some((f) => RE_MES.test(f.fase))), JSON.stringify(aP));
  await foto("04-admin-semestre-anterior");

  // ═════════ Móvil (390 px) ═════════
  await p.tamano(390, 844);
  await sesion(doc);
  await ir("/docente/matriz", 3500);
  ok("móvil · lista sin desbordes", await E(p, "return !!document.querySelector('.b2-ml') && document.documentElement.scrollWidth <= innerWidth + 2"));
  await E(p, "[...document.querySelectorAll('.b2-ml .b2-seg button')].find(b=>b.textContent.trim()==='Mes')?.click(); return true"); await pausa(800);
  const metas = await E(p, "return [...document.querySelectorAll('.b2-ml .b2-ml-m')].map(x => x.textContent.trim())");
  ok("móvil · ninguna línea secundaria muestra un mes heredado", !metas.some((t) => RE_MES.test(t.split("·").slice(1).join("·"))), metas.join(" | "));
  await foto("05-docente-movil-390");
  await sesion(ctx.admin);
  await ir(`/admin/docentes/${doc.id}/matriz`, 3500);
  ok("móvil · administración sin desbordes", await E(p, "return document.documentElement.scrollWidth <= innerWidth + 2"));
  await foto("06-admin-movil-390");

  // ═════════ Datos institucionales intactos ═════════
  const fasesDespues = await q(`SELECT id, fase, mes, dias_inicio_desde_feb, dias_fin_desde_feb FROM plantilla_entregables WHERE grupo_id = $1 ORDER BY id`, [gF]);
  ok("datos · fases, meses y fechas de la plantilla sin cambios en la base", JSON.stringify(fasesAntes) === JSON.stringify(fasesDespues));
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
console.log(`\n${res.length - fallas}/${res.length} comprobaciones OK · etapa ${ETAPA} · capturas en ${CAPTURAS}`);
process.exit(fallas ? 1 : 0);
