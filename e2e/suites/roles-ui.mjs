// Observaciones del piloto (R1–R6) por INTERFAZ en una base AISLADA (proysocial_test, con fase29 y fase30): backend propio (puerto 4347) que
// sirve el frontend compilado en el mismo origen, datos sintéticos TST_SG y cinco perfiles nuevos. Recorre coordinación, gestor, analista,
// pasante, administrador técnico y docente: menús, inicio, alcance de datos, filtros por analista, avance acumulado, asignación de responsables,
// documento de identidad, estados vacíos y responsive. No usa proysocial_dev ni las suites E2E con SQL pospuestas.
// Requisitos: Chrome y `npm run test:db:setup` en backend/. Uso: node e2e/suites/roles-ui.mjs [carpeta-de-capturas]
// Nota: proysocial_test conserva el conjunto sintético persistente de la revisión local (npm run seed:dev-test, docentes @proysocial.local);
// las comprobaciones de «sin residuos» excluyen solo esas filas.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lanzar, pausa, iniciarSuite, OUT } from "../lib/helpers.mjs";

iniciarSuite("roles-ui");
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BACK = path.join(RAIZ, "backend");
const CAPTURAS = path.resolve(process.argv[2] || path.join(OUT, "roles-ui"));
fs.mkdirSync(CAPTURAS, { recursive: true });
process.env.PGDATABASE = "proysocial_test";
process.env.PGHOST = process.env.PGHOST || "localhost";
process.env.DATABASE_URL = "";
process.env.INSTANCE_CONNECTION_NAME = "";
process.env.JWT_SECRET = "pruebas-roles-ui-secreto-largo-0123456789abcdef0123";
process.env.EMAIL_ENABLED = "false";
process.env.SMTP_HOST = "";
process.chdir(BACK);
const src = (r) => new URL(`../../backend/${r}`, import.meta.url).href;
const { pool } = await import(src("src/db.js"));
const { createSessionToken } = await import(src("src/middleware/auth.js"));
const { asignarResponsable } = await import(src("src/services/responsablesService.js"));
const { SA, M, montar, desmontar } = await import(src("test/integration/helpers/fixture-seguimiento.js"));
if ((await pool.query("select current_database() d")).rows[0].d !== "proysocial_test") { console.error("Base no permitida"); process.exit(2); }
const q = async (s, p = []) => (await pool.query(s, p)).rows;

const PORT = 4347;
const APP = `http://127.0.0.1:${PORT}`;
const DOC = "0099900456"; // identificador FICTICIO
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const E = (p, js) => p.eval(`(() => { ${js} })()`);
let p, server, dist, ctx;

const modulos = (p) => E(p, "return [...document.querySelectorAll('.b2-hd-nav .b2-hd-mod')].map(a => a.textContent.trim())");
const nombresTabla = (p) => E(p, "return [...document.querySelectorAll('.b2-tabla-r')].map(r => r.querySelector('.b2-tt')?.textContent.replace(/inactivo$/, '').trim())");
const ponerSelect = (etiqueta, valor) => `const s=document.querySelector('select[aria-label="${etiqueta}"]'); if(!s) return false; const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, ${JSON.stringify(String(valor))}); s.dispatchEvent(new Event('change',{bubbles:true})); return true`;
const esperarCarga = async (p, ms = 15000) => { await pausa(200); await p.esperar("!document.querySelector('.b2-skel-w') && document.querySelector('.b2-seg-cards, .b2-seg-cards-acum, .b2-adm-vacio-c, .b2-alert, .b2-tabla-r, .b2-pg, .b2-mx')", { ms }); await pausa(400); };
const apiPagina = (p, ruta) => p.eval(`(async()=>{const r=await fetch(${JSON.stringify(ruta)},{headers:{Authorization:'Bearer '+localStorage.getItem('proysocial:token')}}); return JSON.stringify({s:r.status,d:await r.json()})})()`).then(JSON.parse);
const foto = (nombre) => p.foto(path.join(CAPTURAS, `${nombre}.png`)).catch(() => {});

try {
  ctx = await montar(pool);
  const mk = async (n, rol) => (await q(
    `INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Perfil', $2, $3, 'activo') RETURNING id, nombre, apellido, correo, rol`,
    [`${M}_${n}`, `${M}.${n}@test.local`.toLowerCase(), rol]
  ))[0];
  const r = { coord: await mk("Coordinacion", "coordinacion"), gestor: await mk("Gestor", "gestor"), anaA: await mk("AnalistaA", "analista"), anaB: await mk("AnalistaB", "analista"), pas: await mk("Pasante", "pasante") };
  const asig = (d, tipo, resp) => asignarResponsable(pool, { docenteId: d.id, tipo, responsableId: resp.id, semestre: SA, motivo: "Distribución de la prueba de interfaz", actorId: ctx.admin.id });
  await asig(ctx.u.d1, "analista", r.anaA); await asig(ctx.u.d2, "analista", r.anaA); await asig(ctx.u.d3, "analista", r.anaB);
  await asig(ctx.u.d1, "gestor", r.gestor); await asig(ctx.u.d3, "gestor", r.gestor); await asig(ctx.u.d2, "pasante", r.pas);
  await q(`UPDATE usuarios SET tipo_documento = 'CC', numero_documento = $2 WHERE id = $1`, [ctx.u.d1.id, DOC]);

  const tk = (u) => createSessionToken({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol });
  dist = fs.mkdtempSync(path.join(os.tmpdir(), "proysocial-roles-dist-"));
  const build = spawnSync(process.execPath, [path.join(RAIZ, "node_modules/vite/bin/vite.js"), "build", "--outDir", dist, "--emptyOutDir"], { cwd: RAIZ, env: { ...process.env, VITE_API_URL: "" }, encoding: "utf8" });
  if (build.status !== 0) throw new Error("Falló la compilación del frontend:\n" + build.stdout.slice(-600) + build.stderr.slice(-600));
  server = spawn(process.execPath, ["src/index.js"], { cwd: BACK, env: { ...process.env, PORT: String(PORT), STATIC_DIR: dist, DEV_LOGIN_ENABLED: "false", NODE_ENV: "test" }, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 100; i += 1) { try { if ((await fetch(`${APP}/health`)).ok) break; } catch { /* iniciando */ } await pausa(150); }
  p = await lanzar({ ancho: 1440, alto: 900 });
  const sesion = async (u) => {
    await p.ir(APP + "/"); await pausa(400);
    await p.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('proysocial:token', ${JSON.stringify(tk(u))}); localStorage.setItem('proysocial:user', ${JSON.stringify(JSON.stringify({ id: u.id, nombre: u.nombre, apellido: u.apellido, correo: u.correo, rol: u.rol, foto_url: null }))}); true`);
  };
  const ir = async (ruta) => { await p.ir(APP + ruta); await esperarCarga(p); };

  // ───────── Coordinación ─────────
  await sesion(r.coord);
  await ir(`/admin`);
  ok("coordinación: menú Panel, Seguimiento, Responsables, Revisión e Indicadores (sin Administración)", JSON.stringify(await modulos(p)) === JSON.stringify(["Panel", "Seguimiento", "Responsables", "Revisión", "Indicadores y reportes"]), JSON.stringify(await modulos(p)));
  ok("coordinación: la barra de contexto indica el perfil", await E(p, "return /Coordinación/.test(document.querySelector('.b2-ctx')?.innerText || '')"));
  ok("coordinación: el menú de cuenta no ofrece administrar usuarios", await E(p, "return !/Administrar usuarios/.test(document.body.innerHTML)"));
  await ir(`/admin/avance?semestre=${SA}`);
  const api = (await apiPagina(p, `/admin/seguimiento?semestre=${SA}`)).d;
  ok("avance acumulado: sección visible con el gráfico real vs. esperado", await E(p, "return /Avance acumulado del semestre/.test(document.body.innerText) && !!document.querySelector('.b2-la-svg path.b2-la-real') && !!document.querySelector('.b2-la-svg path.b2-la-esp')"));
  const acum = await E(p, "return Object.fromEntries([...document.querySelectorAll('.b2-seg-cards-acum dl > div')].map(d => [d.querySelector('dt').textContent.trim(), d.querySelector('dd').textContent.replace(/\\s+/g,' ').trim()]))");
  const pctTxt = (v) => `${String(v).replace(".", ",")}%`;
  ok("avance acumulado: «Avance real» y «Esperado a la fecha» = API", acum["Avance real"]?.startsWith(pctTxt(api.avance_acumulado.real_pct)) && acum["Esperado a la fecha"]?.startsWith(pctTxt(api.avance_acumulado.esperado_pct)), JSON.stringify(acum).slice(0, 300));
  ok("avance acumulado: indica la semana de corte", await E(p, `return /Hasta la semana ${api.avance_acumulado.semana_corte} de 16/.test(document.body.innerText)`));
  ok("tarjetas del periodo intactas (10)", (await E(p, "return document.querySelectorAll('.b2-seg-cards dl > div').length")) === 10);
  ok("resumen por analista visible con una fila por analista y «Sin analista»", await E(p, "return document.querySelectorAll('.b2-seg-resp tbody tr').length >= 3 && /Sin analista/.test(document.querySelector('.b2-seg-resp').innerText)"));
  await foto("coordinacion-seguimiento-1440");
  await E(p, "document.querySelector('.b2-la')?.scrollIntoView({ block: 'center' }); return true"); await pausa(400);
  await foto("coordinacion-avance-acumulado-grafico");
  ok("filtro de analista disponible", await E(p, ponerSelect("Analista", r.anaA.id))); await esperarCarga(p);
  const filtrados = await nombresTabla(p);
  ok("filtro por analista A: solo sus docentes", filtrados.length === 2 && filtrados.every((n) => /Docente1|Docente2/.test(n)), JSON.stringify(filtrados));
  ok("el filtro de analista queda en la URL y sobrevive a la recarga", (await p.eval("location.search")).includes(`analista=${r.anaA.id}`));
  await p.ir(APP + `/admin/avance?semestre=${SA}&analista=${r.anaA.id}`); await esperarCarga(p);
  ok("tras recargar, el filtro sigue aplicado", (await nombresTabla(p)).length === 2);
  await E(p, ponerSelect("Analista", "sin")); await esperarCarga(p);
  ok("«Sin analista»: aparecen solo los docentes sin analista", (await nombresTabla(p)).every((n) => !/Docente1|Docente2|Docente3/.test(n)), JSON.stringify(await nombresTabla(p)));
  await E(p, ponerSelect("Analista", "")); await esperarCarga(p);
  await p.eval("[...document.querySelectorAll('.b2-tabla-r')].find(r=>/Docente1/.test(r.textContent)).click(); true");
  await p.esperar("document.querySelector('.b2-seg-det .b2-insp-h') && /Analista/.test(document.querySelector('.b2-seg-det').innerText)", { ms: 10000 }); await pausa(500);
  ok("detalle del docente: analista, gestor e identificación completa para coordinación", await E(p, `const t=document.querySelector('.b2-seg-det').innerText; return /AnalistaA/.test(t) && /Gestor/.test(t) && t.includes('CC ${DOC}')`));
  ok("detalle del docente: avance acumulado a la semana de corte", await E(p, "return /Acumulado a la semana/.test(document.querySelector('.b2-seg-det').innerText)"));
  await foto("coordinacion-detalle-docente");

  // Responsables: asignación por interfaz con motivo
  await ir(`/admin/responsables?semestre=${SA}`);
  const apiResp = (await apiPagina(p, `/admin/responsables?semestre=${SA}`)).d;
  ok("responsables: la tabla lista los docentes de la API", (await nombresTabla(p)).length === apiResp.docentes.length, `${(await nombresTabla(p)).length} vs ${apiResp.docentes.length}`);
  ok("responsables: carga por responsable y docentes sin analista", await E(p, "return /¿Cómo está distribuida la carga\\?/.test(document.body.innerText) && /Sin analista/.test(document.body.innerText)"));
  await foto("coordinacion-responsables-1440");
  await p.eval("[...document.querySelectorAll('.b2-tabla-r')].find(r=>/GrupoVacio/.test(r.textContent)).click(); true");
  await p.esperar("document.querySelector('.b2-seg-det form')", { ms: 10000 }); await pausa(300);
  await E(p, `const s=[...document.querySelectorAll('.b2-seg-det select')][1]; const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set; set.call(s, '${r.anaB.id}'); s.dispatchEvent(new Event('change',{bubbles:true})); return true`);
  await p.eval("[...document.querySelectorAll('.b2-seg-det button[type=submit]')][0].click(); true"); await pausa(600);
  ok("asignar sin motivo: la interfaz lo pide y no guarda", await E(p, "return /motivo/i.test(document.querySelector('.b2-seg-det .b2-campo-e')?.textContent || '')") && (await q(`SELECT COUNT(*)::int n FROM docente_responsables WHERE docente_id = $1 AND vigente`, [ctx.u.d5.id]))[0].n === 0);
  await E(p, `const t=document.querySelector('.b2-seg-det textarea'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(t, 'Asignación desde la interfaz de prueba'); t.dispatchEvent(new Event('input',{bubbles:true})); return true`);
  await p.eval("[...document.querySelectorAll('.b2-seg-det button[type=submit]')][0].click(); true"); await pausa(1500);
  const fila = (await q(`SELECT responsable_id, asignado_por, motivo FROM docente_responsables WHERE docente_id = $1 AND vigente AND tipo = 'analista'`, [ctx.u.d5.id]))[0];
  ok("asignar con motivo: queda en PostgreSQL con autor y motivo", fila?.responsable_id === r.anaB.id && fila.asignado_por === r.coord.id && fila.motivo === "Asignación desde la interfaz de prueba", JSON.stringify(fila));
  await p.esperar("/vigente/.test(document.querySelector('.b2-seg-det')?.innerText || '')", { ms: 8000 }).catch(() => {});
  ok("el historial del docente muestra la asignación vigente", await E(p, "return /AnalistaB/.test(document.querySelector('.b2-seg-det').innerText) && /vigente/.test(document.querySelector('.b2-seg-det').innerText)"));

  // ───────── Analista ─────────
  await sesion(r.anaA);
  await p.ir(APP + "/admin"); await pausa(2500);
  ok("analista: el inicio lo lleva a Seguimiento", (await p.eval("location.pathname")) === "/admin/avance", await p.eval("location.pathname"));
  await esperarCarga(p);
  ok("analista: menú Seguimiento, Responsables y Revisión", JSON.stringify(await modulos(p)) === JSON.stringify(["Seguimiento", "Responsables", "Revisión"]), JSON.stringify(await modulos(p)));
  ok("analista: sin campana de notificaciones administrativas", await E(p, "return !document.querySelector('[aria-label^=\"Notificaciones\"]')"));
  const propios = await nombresTabla(p);
  ok("analista: solo ve a sus docentes", propios.length === 2 && propios.every((n) => /Docente1|Docente2/.test(n)), JSON.stringify(propios));
  ok("analista: aviso de alcance limitado", await E(p, "return /únicamente a los docentes que tienes asignados/.test(document.body.innerText)"));
  ok("analista: el filtro no ofrece «Sin analista»", await E(p, "const s=document.querySelector('select[aria-label=\"Analista\"]'); return !s || ![...s.options].some(o=>o.value==='sin')"));
  await foto("analista-seguimiento-1440");
  await p.eval("[...document.querySelectorAll('.b2-tabla-r')].find(r=>/Docente1/.test(r.textContent)).click(); true");
  await p.esperar("document.querySelector('.b2-seg-det .b2-insp-h')", { ms: 10000 }); await pausa(600);
  ok("analista: identificación enmascarada (no completa)", await E(p, `const t=document.querySelector('.b2-seg-det').innerText; return !t.includes('${DOC}') && /••••••0456/.test(t)`));
  await p.ir(APP + `/admin/avance?semestre=${SA}&docente=${ctx.u.d3.id}`); await esperarCarga(p);
  ok("analista: un docente ajeno en la URL no se muestra (error controlado)", await E(p, "return !!document.querySelector('.b2-alert') && !/Docente3/.test(document.body.innerText)"));
  await p.ir(APP + "/admin/sistema"); await pausa(1500);
  ok("analista: Administración por URL directa → «sin acceso», sin datos", await E(p, "return /no tiene acceso a esta sección/.test(document.body.innerText)"));
  await p.ir(APP + "/admin/indicadores"); await pausa(1500);
  ok("analista: Indicadores globales por URL directa → «sin acceso»", await E(p, "return /no tiene acceso a esta sección/.test(document.body.innerText)"));
  await ir("/admin/responsables");
  ok("analista: Responsables solo de consulta (sin formulario de asignación)", (await nombresTabla(p)).length === 2 && await E(p, "return !document.querySelector('.b2-seg-det form')"));
  await p.eval("document.querySelector('.b2-tabla-r')?.click(); true"); await pausa(1200);
  ok("analista: al abrir un docente no aparece el formulario para asignar", await E(p, "return !!document.querySelector('.b2-seg-det') && !document.querySelector('.b2-seg-det form')"));
  await p.ir(APP + "/admin/revision"); await pausa(3000);
  ok("analista: la bandeja de revisión carga", await E(p, "return !/no tiene acceso/.test(document.body.innerText) && !document.querySelector('.b2-alert[role=alert]')"));
  const abierto = await E(p, "const f=document.querySelector('.b2-tabla-r[role=row], .b2-ml-i'); if(!f) return false; f.click(); return true");
  if (abierto) { await pausa(1500); ok("analista: un pendiente se ve en «Solo consulta» (sin Aprobar)", await E(p, "return /Solo consulta/.test(document.body.innerText) && ![...document.querySelectorAll('button')].some(b=>/^Aprobar/.test(b.textContent.trim()))")); }
  else ok("analista: hay reportes de sus docentes en la bandeja", false, "sin filas");

  // ───────── Gestor y pasante ─────────
  await sesion(r.gestor); await p.ir(APP + "/admin"); await pausa(2500); await esperarCarga(p);
  ok("gestor: menú Seguimiento, Responsables y Revisión; ve a sus docentes (1 y 3)", JSON.stringify(await modulos(p)) === JSON.stringify(["Seguimiento", "Responsables", "Revisión"]) && JSON.stringify((await nombresTabla(p)).sort()).match(/Docente1.*Docente3/) != null, JSON.stringify(await nombresTabla(p)));
  // Fase 3: el gestor ajusta fechas de SUS docentes (auditado); un aprobado requiere reapertura del administrador técnico; no ve «Reabrir».
  const clicItem = (s) => E(p, `const r=[...document.querySelectorAll('.b2-g-item')].find(r=>/Entregable S${s}$/.test(r.querySelector('.b2-tt')?.getAttribute('title')||'')); if(!r) return false; r.click(); return true`);
  await p.ir(APP + `/admin/docentes/${ctx.u.d1.id}/matriz`); await pausa(3000);
  const s5 = await clicItem(5); await pausa(600);
  ok("gestor: en la matriz de su docente ve «Crear excepción» y no «Reabrir»", s5 && await E(p, "const t=document.querySelector('.b2-insp')?.textContent||''; return /Crear excepción|Editar excepción/.test(t) && ![...document.querySelectorAll('.b2-insp .b2-btn')].some(b=>/Reabrir|Restablecer/.test(b.textContent))"));
  const s1 = await clicItem(1); await pausa(600);
  ok("gestor: un entregable aprobado no ofrece ajuste (requiere reapertura)", s1 && await E(p, "const t=document.querySelector('.b2-insp')?.textContent||''; return !/Crear excepción|Editar excepción/.test(t) && /reabrirlo primero/.test(t)"));
  await sesion(r.pas); await p.ir(APP + "/admin"); await pausa(2500); await esperarCarga(p);
  // Fase 3 (cambio intencional): el pasante también tiene Revisión, solo de consulta y solo de su docente.
  ok("pasante: Seguimiento y Revisión, y solo su docente", JSON.stringify(await modulos(p)) === JSON.stringify(["Seguimiento", "Revisión"]) && JSON.stringify(await nombresTabla(p)).includes("Docente2") && (await nombresTabla(p)).length === 1, JSON.stringify([await modulos(p), await nombresTabla(p)]));
  await p.eval("document.querySelector('.b2-tabla-r')?.click(); true"); await pausa(1500);
  ok("pasante: sin identificación del docente", await E(p, "return !!document.querySelector('.b2-seg-det') && !/Identificación/.test(document.querySelector('.b2-seg-det').innerText)"));
  await p.ir(APP + "/admin/revision"); await pausa(3000);
  ok("pasante: la bandeja carga solo con su docente y sin «Todos los semestres»", await E(p, "return !/no tiene acceso/.test(document.body.innerText) && !/Docente1|Docente3/.test(document.body.innerText) && ![...document.querySelectorAll('#rv-sem option')].some(o=>/Todos los semestres/.test(o.textContent))"));
  const abiertoPas = await E(p, "const f=document.querySelector('.b2-tabla-r[role=row], .b2-ml-i'); if(!f) return false; f.click(); return true");
  if (abiertoPas) { await pausa(1500); ok("pasante: un pendiente se ve en «Solo consulta» (sin Aprobar ni Solicitar correcciones)", await E(p, "return /Solo consulta/.test(document.body.innerText) && ![...document.querySelectorAll('button')].some(b=>/^(Aprobar|Solicitar correcciones)/.test(b.textContent.trim()))")); }
  else ok("pasante: hay reportes de su docente en la bandeja", false, "sin filas");

  // ───────── Administrador técnico ─────────
  await sesion(ctx.admin); await ir("/admin");
  ok("administrador técnico: los seis módulos, incluida Administración", JSON.stringify(await modulos(p)) === JSON.stringify(["Panel", "Seguimiento", "Responsables", "Revisión", "Indicadores y reportes", "Administración"]), JSON.stringify(await modulos(p)));
  await ir("/admin/sistema?tab=usuarios"); await pausa(800);
  ok("usuarios: filtros por los seis perfiles", await E(p, "const t=document.body.innerText; return ['Coordinación','Gestores','Analistas','Pasantes','Administradores técnicos'].every(x=>t.includes(x))"));
  await p.eval("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Agregar usuario').click(); true"); await pausa(800);
  ok("usuarios: el alta ofrece los seis roles y los campos de documento", await E(p, "const sel=[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.value==='coordinacion')); return !!sel && ['docente','coordinacion','gestor','analista','pasante','admin'].every(v=>[...sel.options].some(o=>o.value===v)) && /Número de documento/.test(document.body.innerText)"));
  await foto("admin-usuarios-alta");

  // ───────── Docente ─────────
  await sesion(ctx.u.d1); await p.ir(APP + "/docente"); await pausa(3000);
  ok("docente: el panel indica el semestre vigente", await E(p, `return /Semestre ${SA}/.test(document.body.innerText)`));
  await p.ir(APP + "/docente/matriz"); await pausa(3000);
  ok("docente: la matriz muestra el periodo en el título", await E(p, `return /Matriz de seguimiento · ${SA}/.test(document.body.innerText)`));
  ok("docente: no ve su número de documento en el portal", await E(p, `return !document.body.innerText.includes('${DOC}')`));
  await p.ir(APP + "/docente/historial"); await pausa(2500);
  ok("docente: historial del semestre vigente con opción de ver anteriores", await E(p, "return /Ver semestres anteriores/.test(document.body.innerText)"));
  await sesion(ctx.u.d6); await p.ir(APP + "/docente"); await pausa(3000);
  ok("docente de un semestre anterior: estado vacío claro, sin fechas de ese periodo", await E(p, `return new RegExp('Sin actividades en el semestre ${SA}').test(document.body.innerText)`));
  await foto("docente-semestre-anterior-vacio");

  // ───────── Responsive (coordinación) ─────────
  await sesion(r.coord);
  for (const [w, h] of [[1280, 800], [820, 1180], [390, 844]]) {
    await p.tamano(w, h);
    for (const ruta of [`/admin/avance?semestre=${SA}`, `/admin/responsables?semestre=${SA}`]) {
      await ir(ruta);
      const m = await E(p, "return { sc: document.documentElement.scrollWidth - innerWidth, svg: (() => { const s=document.querySelector('.b2-la-svg'); return s ? s.getBoundingClientRect().right <= innerWidth + 1 : true; })() }");
      ok(`${w} px ${ruta.split("?")[0]}: sin desborde horizontal`, m.sc <= 1 && m.svg, JSON.stringify(m));
      if (w === 390) await foto(`coordinacion-${ruta.includes("responsables") ? "responsables" : "seguimiento"}-390`);
    }
  }
  ok("sin excepciones de JavaScript durante toda la prueba", !p.consola.some((l) => l.startsWith("EXCEPCIÓN")), p.consola.filter((l) => l.startsWith("EXCEPCIÓN")).join(" | ").slice(0, 300));
} catch (e) {
  ok("la suite terminó sin excepciones", false, String(e?.stack || e).slice(0, 700));
  try { console.log("--- pantalla:", (await p.texto()).slice(0, 400), "| URL:", await p.eval("location.href")); } catch { /* sin página */ }
} finally {
  try { await p?.cerrar(); } catch { /* ya cerrado */ }
  try { server?.kill(); } catch { /* ya detenido */ }
  try {
    await desmontar(pool, ctx);
    const r = (await q(`SELECT (SELECT COUNT(*) FROM usuarios WHERE correo ILIKE $1)::int u, (SELECT COUNT(*) FROM docente_responsables x WHERE NOT EXISTS (SELECT 1 FROM usuarios su WHERE su.id = x.docente_id AND su.correo LIKE '%@proysocial.local'))::int dr`, [`${M}.%`]))[0];
    ok("BD tras limpiar: sin fixtures ni responsables residuales", r.u === 0 && r.dr === 0, JSON.stringify(r));
  } catch (e) { ok("limpieza", false, String(e).slice(0, 300)); }
  if (dist) try { fs.rmSync(dist, { recursive: true, force: true }); } catch { /* temporal */ }
  await pool.end().catch(() => {});
  console.log(res.join("\n"));
  const f = res.filter((l) => l.startsWith("FALLA")).length;
  console.log(`\n${res.length - f} OK · ${f} FALLA · capturas en ${CAPTURAS}`);
  process.exit(f ? 1 : 0);
}
