// Fase 4B · Flujo de preaprobación por INTERFAZ (Chrome por CDP) en una base DESECHABLE con fase31. Dos backends propios sobre la misma base,
// que sirven el frontend compilado: flujo ACTIVO (puerto 4363) y APAGADO (puerto 4364). Datos sintéticos TST_SG + perfiles sintéticos.
//   28 · envío → preaprobación (pasante, por interfaz) → vista del docente (preaprobado ≠ aprobado) → aprobación definitiva (analista)
//   29 · preaprobación → observación (analista) → reenvío del docente → nueva revisión preliminar → aprobación
//   30 · flujo apagado: bandeja, botones y vista del docente como antes
// Solo se ejecuta dentro de scripts/test-aislado.js (crea la base con fase31, la verifica por marca y la elimina):
//   cd backend && node scripts/test-aislado.js ../e2e/suites/preaprobacion-ui.mjs
// Capturas en E2E_OUT/preaprobacion-ui (por omisión e2e/salida/preaprobacion-ui, ignorada por git). Nunca usa proysocial_dev ni proysocial_test.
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
  console.error("preaprobacion-ui solo corre en una base desechable (node scripts/test-aislado.js ../e2e/suites/preaprobacion-ui.mjs)");
  process.exit(2);
}
iniciarSuite("preaprobacion-ui");
const CAPTURAS = path.join(OUT, "preaprobacion-ui");
fs.mkdirSync(CAPTURAS, { recursive: true });
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
delete process.env.PROYSOCIAL_FLUJO_PREAPROBACION;
process.chdir(BACK);
const { pool } = await import(src("src/db.js"));
const { createSessionToken } = await import(src("src/middleware/auth.js"));
const { asignarResponsable } = await import(src("src/services/responsablesService.js"));
const { registrarDesdeMatriz } = await import(src("src/services/entregableWorkflowService.js"));
const { SA, M, montar, desmontar } = await import(src("test/integration/helpers/fixture-seguimiento.js"));
const q = async (s, p = []) => (await pool.query(s, p)).rows;
if ((await q("SELECT COUNT(*)::int n FROM information_schema.columns WHERE table_name='proyecto_entregables' AND column_name='preaprobado_envio'"))[0].n !== 1) {
  console.error("La base desechable no tiene fase31"); process.exit(2);
}

const PUERTO = { on: 4363, off: 4364 };
const URL_DE = { on: `http://127.0.0.1:${PUERTO.on}`, off: `http://127.0.0.1:${PUERTO.off}` };
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const E = (p, js) => p.eval(`(() => { ${js} })()`);
const servidores = [];
let p, dist, ctx;

const foto = (nombre) => p.foto(path.join(CAPTURAS, `${nombre}.png`)).catch(() => {});
const fila = async (id) => (await q(`SELECT estado_revision, num_envios, preaprobado_por, preaprobado_envio FROM proyecto_entregables WHERE id = $1`, [id]))[0];
const tiposEventos = async (id) => (await q(`SELECT tipo FROM entregable_eventos WHERE entregable_id = $1 ORDER BY id`, [id])).map((r) => r.tipo);
const entregableDe = async (d, tpl) => (await q(`SELECT id FROM proyecto_entregables WHERE docente_id = $1 AND plantilla_id = $2 ORDER BY id LIMIT 1`, [d, tpl]))[0]?.id;
const boton = (txt) => `[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(txt)}))`;
const hayBoton = (txt) => E(p, `return !!${boton(txt)}`);
const clic = async (txt, espera = 900) => { const r = await E(p, `const b=${boton(txt)}; if(!b || b.disabled) return false; b.click(); return true`); await pausa(espera); return r; };
const textoInsp = () => E(p, "return document.querySelector('.b2-insp')?.innerText || ''");

async function levantar(modo) {
  const env = { ...process.env, PORT: String(PUERTO[modo]), STATIC_DIR: dist, DEV_LOGIN_ENABLED: "false", NODE_ENV: "test" };
  if (modo === "on") env.PROYSOCIAL_FLUJO_PREAPROBACION = "true";
  const srv = spawn(process.execPath, ["src/index.js"], { cwd: BACK, env, stdio: ["ignore", "ignore", "inherit"] });
  servidores.push(srv);
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(`${URL_DE[modo]}/health`)).ok) return; } catch { /* iniciando */ } await pausa(150); }
  throw new Error(`no arrancó el backend ${modo}`);
}

let urlSeq = 0;
const enviar = (d, tpl, proyecto) => registrarDesdeMatriz(pool, {
  docenteId: d.id, actorId: d.id, plantillaId: tpl, completado: true, proyectoId: proyecto,
  datos: { url_evidencia: [`https://drive.google.com/file/d/TSTPAUI-${tpl}-${(urlSeq += 1)}/view`] },
});

try {
  ctx = await montar(pool);
  const mk = async (n, rol) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Revision', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.ui${n}@test.local`.toLowerCase(), rol]
  ))[0];
  const r = { pas: await mk("Pasante", "pasante"), ana: await mk("Analista", "analista"), gestor: await mk("Gestor", "gestor") };
  const asig = (d, tipo, u) => asignarResponsable(pool, { docenteId: d.id, tipo, responsableId: u.id, semestre: SA, motivo: "Distribución de la prueba de interfaz", actorId: ctx.admin.id });
  for (const d of [ctx.u.d1, ctx.u.d2]) { await asig(d, "pasante", r.pas); await asig(d, "analista", r.ana); }
  await asig(ctx.u.d1, "gestor", r.gestor);
  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
  const idA = await entregableDe(ctx.u.d1.id, ctx.tpl.g1[1]); // S2 de Docente1: enviado ANTES de activar el flujo
  const idB = (await enviar(ctx.u.d1, ctx.tpl.g1[3], ctx.p.p1)).entregable_id; // S4 de Docente1 (caso 29)

  dist = fs.mkdtempSync(path.join(os.tmpdir(), "proysocial-preaprobacion-dist-"));
  const build = spawnSync(process.execPath, [path.join(RAIZ, "node_modules/vite/bin/vite.js"), "build", "--outDir", dist, "--emptyOutDir"], { cwd: RAIZ, env: { ...process.env, VITE_API_URL: "" }, encoding: "utf8" });
  if (build.status !== 0) throw new Error("Falló la compilación del frontend:\n" + build.stdout.slice(-600) + build.stderr.slice(-600));
  await levantar("on");
  await levantar("off");
  p = await lanzar({ ancho: 1440, alto: 900 });
  let base = URL_DE.on;
  const sesion = async (u, modo = "on") => {
    base = URL_DE[modo];
    await p.ir(base + "/"); await pausa(400);
    await p.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('proysocial:token', ${JSON.stringify(tk(u))}); localStorage.setItem('proysocial:user', ${JSON.stringify(JSON.stringify({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol, foto_url: null }))}); true`);
  };
  const ir = async (ruta, espera = 2500) => { await p.ir(base + ruta); await pausa(espera); await p.esperar("!document.querySelector('.b2-skel-w')", { ms: 15000 }).catch(() => {}); await pausa(300); };
  const chipActivo = () => E(p, "return document.querySelector('.b2-chip[aria-pressed=true]')?.textContent.trim() || ''");
  const elegirChip = async (txt) => { await E(p, `[...document.querySelectorAll('.b2-chip')].find(c=>c.textContent.trim().startsWith(${JSON.stringify(txt)}))?.click(); return true`); await pausa(1500); };
  const abrirFila = async (semana, docente = "Docente1") => {
    const r0 = await E(p, `const f=[...document.querySelectorAll('.b2-tabla-r[role=row]')].find(r=>r.innerText.includes('Entregable S${semana}') && r.innerText.includes(${JSON.stringify(docente)})); if(!f) return false; f.click(); return true`);
    await pausa(1200);
    return r0;
  };
  const estadoFila = (semana, docente = "Docente1") => E(p, `const f=[...document.querySelectorAll('.b2-tabla-r[role=row]')].find(r=>r.innerText.includes('Entregable S${semana}') && r.innerText.includes(${JSON.stringify(docente)})); return f ? (f.querySelector('.b2-estado')?.getAttribute('data-k') + '|' + f.querySelector('.b2-estado')?.textContent.trim()) : null`);

  // ═════════ 28 · Pasante: cola de revisión preliminar y preaprobación ═════════
  await sesion(r.pas);
  await ir("/admin/revision");
  ok("pasante: la bandeja abre en «Revisión preliminar»", /^Revisión preliminar/.test(await chipActivo()), await chipActivo());
  ok("pasante: chips del flujo (preliminar y preaprobados) en lugar de «Pendientes de revisión»", await E(p, "const t=[...document.querySelectorAll('.b2-chip')].map(c=>c.textContent).join('|'); return /Revisión preliminar/.test(t) && /Preaprobados/.test(t) && !/Pendientes de revisión/.test(t)"));
  ok("pasante: el enviado previo a la activación está en la cola preliminar", (await estadoFila(2)) === "revision|Revisión preliminar", await estadoFila(2));
  await foto("01-pasante-cola-preliminar");
  ok("pasante: abre el entregable", await abrirFila(2));
  ok("pasante: ofrece «Preaprobar…» y ningún botón de aprobación u observación", await hayBoton("Preaprobar") && !(await hayBoton("Aprobar")) && !(await hayBoton("Solicitar correcciones")) && !(await hayBoton("No tengo acceso")));
  ok("pasante: el inspector muestra el envío y la revisión preliminar pendiente", /Envío\s*N\.º 1/.test(await textoInsp()) && /Revisión preliminar\s*Pendiente/.test(await textoInsp()), (await textoInsp()).slice(0, 300));
  await clic("Preaprobar");
  ok("pasante: la confirmación aclara que no es una aprobación definitiva", /No es una aprobación definitiva/.test(await textoInsp()));
  await foto("02-pasante-confirmar-preaprobacion");
  await E(p, `const t=document.querySelector('.b2-insp textarea'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(t,'Soportes completos'); t.dispatchEvent(new Event('input',{bubbles:true})); return true`);
  await clic("Confirmar preaprobación", 2000);
  const fA = await fila(idA);
  ok("pasante: preaprobación persistida (envío 1, por el pasante) y el estado sigue «enviado»", fA.estado_revision === "enviado" && fA.preaprobado_envio === 1 && Number(fA.preaprobado_por) === r.pas.id, JSON.stringify(fA));
  await ir("/admin/revision");
  ok("pasante: el preaprobado sale de su cola preliminar", (await estadoFila(2)) === null);
  await elegirChip("Preaprobados");
  ok("pasante: en «Preaprobados» lo ve como «Preaprobado» sin poder aprobar", (await estadoFila(2)) === "preaprobado|Preaprobado" && (await abrirFila(2)) && !(await hayBoton("Aprobar")) && !(await hayBoton("Preaprobar")), await estadoFila(2));

  // ═════════ Docente: preaprobado ≠ aprobado, sin la identidad del pasante ═════════
  await sesion(ctx.u.d1);
  await ir("/docente/matriz", 3500);
  const itemDoc = (s) => `[...document.querySelectorAll('.b2-g-item, .b2-ml-i')].find(r=>(r.querySelector('.b2-tt')?.getAttribute('title')||r.textContent).includes('Entregable S${s}'))`;
  ok("docente: la matriz muestra «Preaprobado» (estado derivado, distinto de «Aprobado»)", await E(p, `const r=${itemDoc(2)}; return !!r && /Preaprobado/.test(r.textContent) && !/\\bAprobado\\b/.test(r.textContent.replace('Preaprobado',''))`));
  ok("docente: el aprobado histórico sigue «Aprobado»", await E(p, `const r=${itemDoc(1)}; return !!r && /Aprobado/.test(r.textContent) && !/Preaprobado/.test(r.textContent)`));
  ok("docente: un enviado sin preaprobación se nombra «En revisión preliminar»", await E(p, `const r=${itemDoc(4)}; return !!r && /En revisión preliminar/.test(r.textContent)`));
  ok("docente: barra del cronograma con textura propia del preaprobado", await E(p, "return document.querySelectorAll('.b2-bar[data-k=preaprobado]').length >= 1"));
  await E(p, `${itemDoc(2)}?.click(); return true`); await pausa(1000);
  const insp = await textoInsp();
  ok("docente: el inspector explica la preaprobación con su fecha y sin nombrar al pasante", /Preaprobado ·/.test(insp) && /Aún falta la revisión definitiva/.test(insp) && !/Pasante/.test(insp), insp.slice(0, 260));
  await foto("03-docente-matriz-preaprobado");
  await ir("/docente", 3000);
  ok("docente: el panel también distingue «Preaprobado»", await E(p, "return /Preaprobado/.test(document.body.innerText)"));

  // ═════════ Gestor: consulta, sin decisiones ═════════
  await sesion(r.gestor);
  await ir("/admin/revision");
  await elegirChip("Preaprobados");
  ok("gestor: ve el preaprobado y solo consulta (sin botones de decisión)", (await abrirFila(2)) && /Preaprobado · pendiente de revisión definitiva/.test(await textoInsp()) && !(await hayBoton("Aprobar")) && !(await hayBoton("Preaprobar")) && !(await hayBoton("Solicitar correcciones")));

  // ═════════ Analista: cola definitiva y aprobación ═════════
  await sesion(r.ana);
  await ir("/admin/revision");
  ok("analista: la bandeja abre en «Preaprobados · revisión definitiva»", /^Preaprobados/.test(await chipActivo()), await chipActivo());
  ok("analista: la fila muestra «Preaprobado» y días pendientes", (await estadoFila(2)) === "preaprobado|Preaprobado");
  await abrirFila(2);
  const ia = await textoInsp();
  ok("analista: ve la revisión preliminar (fecha y revisor autorizado) y el tiempo pendiente", /Revisión preliminar[\s\S]*Pasante/.test(ia) && /Pendiente de decisión definitiva\s*Desde hoy/.test(ia), ia.slice(0, 400));
  ok("analista: «Aprobar definitivamente…» y «Solicitar correcciones…», sin «Preaprobar…»", await hayBoton("Aprobar definitivamente") && await hayBoton("Solicitar correcciones") && !(await hayBoton("Preaprobar")));
  await foto("04-analista-cola-definitiva");
  await clic("Aprobar definitivamente");
  ok("analista: la confirmación cita el envío preaprobado", /Se aprueba el envío N\.º 1, preaprobado/.test(await textoInsp()));
  await clic("Confirmar aprobación", 2000);
  ok("analista: aprobación definitiva persistida (historial: preaprobación → aprobación)", (await fila(idA)).estado_revision === "aprobado" && (await tiposEventos(idA)).slice(-2).join(",") === "preaprobacion,aprobacion", (await tiposEventos(idA)).join(","));
  await elegirChip("Aprobados");
  ok("analista: aparece en «Aprobados»", (await estadoFila(2)) === "aprobado|Aprobado");
  await abrirFila(2);
  await E(p, `[...document.querySelectorAll('.b2-insp button')].find(b=>/historial/i.test(b.textContent))?.click(); return true`); await pausa(1500);
  ok("analista: el historial distingue la revisión preliminar de la definitiva", /Preaprobado · revisión preliminar/.test(await textoInsp()) && /Aprobado · revisión definitiva/.test(await textoInsp()));
  await foto("05-analista-historial");

  // ═════════ 29 · Observación → reenvío → nueva revisión ═════════
  await sesion(r.pas); await ir("/admin/revision");
  await abrirFila(4); await clic("Preaprobar"); await clic("Confirmar preaprobación", 2000);
  await sesion(r.ana); await ir("/admin/revision");
  ok("29 · analista: el S4 preaprobado está en su cola", (await abrirFila(4)) && await hayBoton("Solicitar correcciones"));
  await clic("Solicitar correcciones");
  await E(p, `const t=document.querySelector('.b2-insp textarea'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(t,'Falta el acta firmada'); t.dispatchEvent(new Event('input',{bubbles:true})); return true`);
  await clic("Enviar correcciones", 2000);
  ok("29 · observado por el analista", (await fila(idB)).estado_revision === "observado");
  await enviar(ctx.u.d1, ctx.tpl.g1[3], ctx.p.p1); // reenvío del docente (envío 2)
  await sesion(r.pas); await ir("/admin/revision");
  ok("29 · el reenvío vuelve a la cola preliminar del pasante", (await estadoFila(4)) === "revision|Revisión preliminar");
  await abrirFila(4);
  ok("29 · el inspector lo identifica como reenvío (envío 2) sin preaprobación vigente", /Reenvío · revisión preliminar/.test(await textoInsp()) && /Envío\s*N\.º 2/.test(await textoInsp()) && /Revisión preliminar\s*Pendiente/.test(await textoInsp()));
  await foto("06-pasante-reenvio");
  await clic("Preaprobar"); await clic("Confirmar preaprobación", 2000);
  await sesion(r.ana); await ir("/admin/revision");
  await abrirFila(4); await clic("Aprobar definitivamente"); await clic("Confirmar aprobación", 2000);
  ok("29 · nueva revisión completa: preaprobación → observación → reenvío → preaprobación → aprobación", (await tiposEventos(idB)).slice(-5).join(",") === "preaprobacion,observacion,reenvio,preaprobacion,aprobacion" && (await fila(idB)).estado_revision === "aprobado", (await tiposEventos(idB)).join(","));

  // ═════════ 30 · Flujo APAGADO: comportamiento anterior ═════════
  const idC = (await enviar(ctx.u.d1, ctx.tpl.g1[4], ctx.p.p1)).entregable_id; // S5 enviado
  await sesion(r.pas, "off"); await ir("/admin/revision");
  ok("30 · pasante (apagado): bandeja clásica «Pendientes de revisión» sin chips del flujo", /^Pendientes de revisión/.test(await chipActivo()) && await E(p, "return ![...document.querySelectorAll('.b2-chip')].some(c=>/Revisión preliminar|Preaprobados/.test(c.textContent))"), await chipActivo());
  ok("30 · pasante (apagado): «Solo consulta», sin «Preaprobar…»", (await abrirFila(5)) && /Solo consulta/.test(await textoInsp()) && !(await hayBoton("Preaprobar")) && !(await hayBoton("Aprobar")));
  ok("30 · fila con el estado clásico «Por revisar»", (await estadoFila(5)) === "revision|Por revisar");
  await foto("07-apagado-pasante");
  await sesion(ctx.admin, "off"); await ir("/admin/revision");
  ok("30 · administrador (apagado): «Aprobar…» clásico, sin «Aprobar definitivamente» ni «Preaprobar»", (await abrirFila(5)) && await hayBoton("Aprobar…") && !(await hayBoton("Aprobar definitivamente")) && !(await hayBoton("Preaprobar")));
  await foto("08-apagado-admin");
  // Un entregable preaprobado con el flujo activo se ve «En revisión» con el flujo apagado (metadatos conservados, no mostrados).
  await sesion(r.pas, "on"); await ir("/admin/revision");
  await abrirFila(5); await clic("Preaprobar"); await clic("Confirmar preaprobación", 2000);
  await sesion(ctx.u.d1, "off"); await ir("/docente/matriz", 3500);
  ok("30 · docente (apagado): el preaprobado se ve «En revisión», nunca «Preaprobado»", await E(p, `const r=${itemDoc(5)}; return !!r && /En revisión/.test(r.textContent) && !/Preaprobado/.test(document.body.innerText)`));
  ok("30 · metadatos conservados en la base", (await fila(idC)).preaprobado_envio === 1);
  await foto("09-apagado-docente");

  // ═════════ Responsive (390) ═════════
  await sesion(r.ana); await p.tamano(390, 844);
  await ir("/admin/revision");
  ok("390 px: la bandeja del analista no desborda", await E(p, "return document.documentElement.scrollWidth <= innerWidth + 2"));
  await foto("10-analista-390");
} catch (e) {
  ok("ejecución sin excepciones", false, String(e?.stack || e).slice(0, 600));
} finally {
  try { await p?.cerrar?.(); } catch { /* */ }
  for (const s of servidores) s.kill();
  if (ctx) {
    await q(`DELETE FROM auditoria_eventos WHERE actor_id IN (SELECT id FROM usuarios WHERE correo ILIKE $1)`, [`${M}.%`]).catch(() => {});
    await q(`UPDATE proyecto_entregables SET preaprobado_por = NULL, preaprobado_en = NULL, preaprobado_envio = NULL WHERE preaprobado_por IN (SELECT id FROM usuarios WHERE correo ILIKE $1)`, [`${M}.%`]).catch(() => {});
    await desmontar(pool, ctx).catch((e) => ok("limpieza", false, String(e)));
  }
  await pool.end().catch(() => {});
  if (dist) fs.rmSync(dist, { recursive: true, force: true });
}
console.log(res.join("\n"));
const fallas = res.filter((l) => l.startsWith("FALLA")).length;
console.log(`\n${res.length - fallas}/${res.length} comprobaciones OK · capturas en ${CAPTURAS}`);
process.exit(fallas ? 1 : 0);
