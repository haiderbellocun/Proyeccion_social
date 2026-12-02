// Capturas del entorno LOCAL de revisión (npm run dev:test): login con los nueve perfiles sintéticos y la vista de coordinación, gestor,
// analista y auxiliar (pasante). Levanta su propio backend dev:test (:4001, proysocial_test) y su propio Vite en modo devtest (:5174) solo si
// esos puertos están libres; usa UN Chrome; al terminar cierra únicamente lo que abrió. No escribe datos (solo inicia sesiones).
// Requisitos: `npm run seed:dev-test` aplicado. Uso: node e2e/suites/capturas-dev-test.mjs [carpeta]
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lanzar, pausa, iniciarSuite, OUT } from "../lib/helpers.mjs";
import { matarArbol } from "../lib/cdp.mjs";

iniciarSuite("capturas-dev-test");
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CAP = path.resolve(process.argv[2] || path.join(OUT, "dev-test"));
fs.mkdirSync(CAP, { recursive: true });
const APP = "http://localhost:5174";
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const E = (p, js) => p.eval(`(() => { ${js} })()`);
const libre = (puerto) => new Promise((r) => { const s = net.createServer().once("error", () => r(false)).once("listening", () => s.close(() => r(true))).listen(puerto, "127.0.0.1"); });
const esperarUrl = async (url, ms = 90000) => { const fin = Date.now() + ms; while (Date.now() < fin) { try { if ((await fetch(url)).ok) return true; } catch { /* iniciando */ } await pausa(500); } return false; };
let back, vite, p;

try {
  if (!(await libre(4001)) || !(await libre(5174))) throw new Error("Los puertos 4001 o 5174 están ocupados: detén tu dev:test antes (esta suite no cierra procesos ajenos).");
  back = spawn(process.execPath, ["scripts/dev-test.js"], { cwd: path.join(RAIZ, "backend"), stdio: ["ignore", "ignore", "inherit"] });
  vite = spawn(process.execPath, [path.join(RAIZ, "node_modules/vite/bin/vite.js"), "dev", "--mode", "devtest", "--port", "5174", "--strictPort"], { cwd: RAIZ, stdio: ["ignore", "ignore", "inherit"] });
  ok("backend dev:test en :4001 (proysocial_test)", await esperarUrl("http://localhost:4001/health"));
  ok("frontend en :5174 (modo devtest)", await esperarUrl(APP));
  p = await lanzar({ ancho: 1440, alto: 900 });
  const login = async () => {
    await p.ir(APP + "/"); await pausa(1500);
    await p.eval("localStorage.clear(); sessionStorage.clear(); true");
    await p.ir(APP + "/"); await p.esperar("document.querySelectorAll('[data-testid=dev-usuario]').length >= 9", { ms: 30000 }); await pausa(2200);
  };
  await login();
  const tarjetas = await E(p, "return [...document.querySelectorAll('[data-testid=dev-usuario]')].map(b => b.querySelector('.lg-user-n').textContent.trim() + ' | ' + b.querySelector('.lg-rol').textContent.trim())");
  ok("login: nueve tarjetas en el orden pedido", tarjetas.length === 9 && tarjetas[0].startsWith("Admin Sistema") && tarjetas[4] === "Auxiliar Prueba | Pasante" && tarjetas[8].startsWith("María Rodríguez"), tarjetas.join(" · "));
  ok("login: grupos «Equipo administrativo» y «Docentes»", await E(p, "const t=[...document.querySelectorAll('.lg-dev-grupo')].map(x=>x.textContent); return t.join('|') === 'Equipo administrativo|Docentes'"));
  ok("login: sin documento de identidad en pantalla", await E(p, "return !/0099900|TSTCE|TSTPA|TSTPPT/.test(document.body.innerText)"));
  ok("login: el contenedor de tarjetas no desborda la página", await E(p, "return document.documentElement.scrollWidth <= innerWidth + 1"));
  await p.foto(path.join(CAP, "login-nueve-perfiles-1440.png"));
  await p.tamano(390, 844); await login();
  ok("login 390 px: sin desborde horizontal", await E(p, "return document.documentElement.scrollWidth <= innerWidth + 1"));
  await E(p, "document.querySelector('[data-testid=dev-selector]')?.scrollIntoView({block:'start'}); return true"); await pausa(400);
  await p.foto(path.join(CAP, "login-nueve-perfiles-390.png"));
  await p.tamano(1440, 900);

  const entrar = async (nombre) => {
    await login();
    await p.eval(`[...document.querySelectorAll('[data-testid=dev-usuario]')].find(b=>b.textContent.includes(${JSON.stringify(nombre)})).click(); true`);
    await p.esperar("location.pathname !== '/'", { ms: 20000 }); await pausa(3500);
  };
  for (const [nombre, archivo, ruta, esperados] of [
    ["Coordinación Prueba", "coordinacion-seguimiento", "/admin/avance", ["Panel", "Seguimiento", "Responsables", "Revisión", "Indicadores y reportes"]],
    ["Gestor Prueba", "gestor-seguimiento", null, ["Seguimiento", "Responsables", "Revisión"]],
    ["Analista Prueba", "analista-seguimiento", null, ["Seguimiento", "Responsables", "Revisión"]],
    ["Auxiliar Prueba", "auxiliar-seguimiento", null, ["Seguimiento"]],
  ]) {
    await entrar(nombre);
    if (ruta) { await p.ir(APP + ruta); await pausa(3500); }
    await p.esperar("!document.querySelector('.b2-skel-w') && document.querySelector('.b2-seg-cards, .b2-adm-vacio-c, .b2-alert')", { ms: 20000 }).catch(() => {});
    await pausa(800);
    const mods = await E(p, "return [...document.querySelectorAll('.b2-hd-nav .b2-hd-mod')].map(a=>a.textContent.trim())");
    ok(`${nombre}: menú ${esperados.join(", ")}`, JSON.stringify(mods) === JSON.stringify(esperados), JSON.stringify(mods));
    await p.foto(path.join(CAP, `${archivo}-1440.png`));
    // Cambio de perfil desde cualquier módulo: se abre el menú de cuenta, se elige la opción y se vuelve al selector.
    await p.eval("document.querySelector('.b2-hd-user').click(); true"); await pausa(600);
    const opcion = await E(p, "const b=[...document.querySelectorAll('[role=menuitem], button')].find(x=>/Cambiar de perfil de prueba/.test(x.textContent)); if(!b) return false; b.click(); return true");
    await p.esperar("location.pathname === '/' && document.querySelectorAll('[data-testid=dev-usuario]').length >= 9", { ms: 20000 }).catch(() => {});
    ok(`${nombre}: «Cambiar de perfil de prueba» vuelve al selector de nueve perfiles`, opcion && (await p.eval("location.pathname")) === "/" && (await E(p, "return document.querySelectorAll('[data-testid=dev-usuario]').length")) === 9);
  }
  await entrar("Auxiliar Prueba");
  await p.ir(APP + "/admin/responsables"); await pausa(3500);
  await p.foto(path.join(CAP, "auxiliar-responsables-sin-acceso.png"));
  ok("auxiliar: Responsables por URL → «sin acceso»", await E(p, "return /no tiene acceso a esta sección/.test(document.body.innerText)"));
  await entrar("Coordinación Prueba"); await p.ir(APP + "/admin/responsables"); await pausa(4000);
  await p.foto(path.join(CAP, "coordinacion-responsables-1440.png"));
  ok("sin excepciones de JavaScript", !p.consola.some((l) => l.startsWith("EXCEPCIÓN")), p.consola.filter((l) => l.startsWith("EXCEPCIÓN")).join(" | ").slice(0, 300));
} catch (e) {
  ok("la suite terminó sin excepciones", false, String(e?.stack || e).slice(0, 500));
} finally {
  try { await p?.cerrar(); } catch { /* ya cerrado */ }
  for (const h of [vite, back]) if (h?.pid) try { matarArbol(h.pid); } catch { /* ya detenido */ }
  console.log(res.join("\n"));
  const f = res.filter((l) => l.startsWith("FALLA")).length;
  console.log(`\n${res.length - f} OK · ${f} FALLA · capturas en ${CAP}`);
  process.exit(f ? 1 : 0);
}
