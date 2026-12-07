// PRUEBAS PÚBLICAS del piloto por INTERFAZ (DEMO_PRUEBAS_PUBLICAS=true): nueve perfiles con un clic, sin clave, aviso permanente
// «ENTORNO DE PRUEBAS — DATOS FICTICIOS», cambio de perfil, pantallas de las seis mejoras y anchos 1440/1280/820/390.
// Corre contra un servidor YA ARRANCADO (compilación de producción) sobre una base de ENSAYO o la revisión etiquetada del piloto:
//   set PRUEBAS_URL=http://127.0.0.1:4360
//   node e2e/suites/pruebas-publicas-ui.mjs [carpeta-de-capturas]
// Solo lee y navega; no hace escrituras (las escrituras permitidas y prohibidas las cubre backend/scripts/pruebas-publicas-humo.mjs).
import fs from "node:fs";
import path from "node:path";
import { lanzar, pausa, iniciarSuite, linea, E, EA, RAIZ } from "../lib/helpers.mjs";

iniciarSuite("pruebas-publicas-ui");
const APP = String(process.env.PRUEBAS_URL || "").replace(/\/$/, "");
if (!/^https?:\/\//.test(APP)) { console.error("Defina PRUEBAS_URL"); process.exit(2); }
const salida = path.resolve(RAIZ, process.argv[2] || "e2e/salida/pruebas-publicas");
fs.mkdirSync(salida, { recursive: true });
const res = [];
const ok = (n, c, d = "") => res.push(linea(n, c, d));
const AVISO = "ENTORNO DE PRUEBAS — DATOS FICTICIOS";

const est = await (await fetch(`${APP}/auth/demo/estado`)).json().catch(() => ({}));
if (est.pruebas !== true || est.entorno?.base !== "proysocial_piloto") { console.error("El servidor no está en modo pruebas públicas sobre proysocial_piloto", JSON.stringify(est).slice(0, 300)); process.exit(2); }
const nombre = (u) => `${u.nombre} ${u.apellido}`;
const admins = est.usuarios.filter((u) => u.rol !== "docente");
const docentes = est.usuarios.filter((u) => u.rol === "docente");

let p;
try {
  p = await lanzar({ ancho: 1440, alto: 900 });
  const n = (sel) => E(p, `return document.querySelectorAll(${JSON.stringify(sel)}).length`);
  const desborde = () => E(p, "return document.documentElement.scrollWidth - innerWidth");
  const alLogin = async () => {
    await p.ir(`${APP}/`); await pausa(300);
    await p.eval("localStorage.clear(); sessionStorage.clear(); true");
    await p.ir(`${APP}/`);
    await p.esperar("document.querySelectorAll('[data-testid=demo-usuario]').length === 9", { etiqueta: "nueve tarjetas" });
    await pausa(2500);
  };

  await alLogin();
  const texto = await p.texto();
  ok("subtítulo del selector «Datos ficticios · Elige un perfil, sin contraseña»",
    (await E(p, "return document.querySelector('[data-testid=demo-selector] .lg-demo-cab')?.innerText || ''")).includes("Datos ficticios · Elige un perfil, sin contraseña"));
  ok("sin recuadro informativo de pruebas en el acceso", (await n("[data-testid=aviso-pruebas-login], .lg-aviso.lg-pruebas")) === 0);
  ok("nueve tarjetas: cinco administrativas y cuatro docentes, agrupadas", (await n("[data-testid=demo-usuario]")) === 9 && admins.length === 5 && docentes.length === 4
    && texto.includes("Equipo administrativo") && texto.includes("Docentes"));
  const tarjetas = await E(p, "return [...document.querySelectorAll('[data-testid=demo-usuario]')].map(b=>b.innerText.replace(/\\s+/g,' ').trim())");
  ok("cada tarjeta con nombre, correo y etiqueta real del rol (Auxiliar Prueba = Pasante)",
    ["Administrador técnico", "Coordinación", "Gestor", "Analista", "Pasante"].every((r, i) => tarjetas[i]?.includes(r)) && tarjetas.slice(5).every((t) => t.includes("Docente"))
    && tarjetas.some((t) => t.includes("Auxiliar Prueba") && t.includes("Pasante")), tarjetas.join(" | "));
  ok("sin campo de clave ni contraseña", (await n("input[type=password]")) === 0 && (await n("#lg-demo-clave")) === 0);
  ok("el acceso de desarrollo no existe (404)", (await EA(p, "return (await fetch('/auth/dev/usuarios')).status")) === 404);
  for (const [w, h] of [[1440, 900], [1280, 800], [820, 1180], [390, 844]]) {
    await p.tamano(w, h); await pausa(400);
    ok(`acceso a ${w}px: nueve tarjetas sin desborde horizontal`, (await n("[data-testid=demo-usuario]")) === 9 && (await desborde()) <= 2, `${await desborde()}px`);
    await p.foto(path.join(salida, `acceso-${w}.png`), { completa: true });
  }
  await p.tamano(1440, 900);

  // Las nueve sesiones, con «Cambiar de perfil» desde el aviso permanente.
  let primero = true;
  for (const u of est.usuarios) {
    if (!primero) {
      await p.clic("Cambiar de perfil");
      await p.esperar("location.pathname === '/'", { etiqueta: `acceso para ${nombre(u)}` });
      try {
        await p.esperar("document.querySelectorAll('[data-testid=demo-usuario]').length === 9", { etiqueta: `tarjetas antes de ${nombre(u)}` });
      } catch (e) {
        console.error(`[diagnóstico] ruta=${await E(p, "return location.pathname")} texto=${(await p.texto()).replace(/s+/g, " ").slice(0, 600)}`);
        throw e;
      }
      await pausa(1200);
    }
    primero = false;
    const destino = u.rol === "docente" ? "/docente" : "/admin";
    await p.clic(nombre(u));
    await p.esperar(`location.pathname.startsWith(${JSON.stringify(destino)})`, { etiqueta: `panel de ${nombre(u)}` });
    await pausa(1800);
    const yo = JSON.parse(await E(p, "return localStorage.getItem('proysocial:user')"));
    const aviso = await E(p, "return document.querySelector('[data-testid=aviso-pruebas]')?.innerText || ''");
    ok(`${nombre(u)} (${u.rol}): un clic abre ${destino} con su sesión`, yo.correo === u.correo && yo.rol === u.rol);
    ok(`${nombre(u)}: aviso permanente visible`, aviso.includes(AVISO), aviso.replace(/\s+/g, " "));
    ok(`${nombre(u)}: sin errores visibles en su panel`, !/Error al cargar|Error interno|No tienes permisos/.test(await p.texto()));
    await p.foto(path.join(salida, `panel-${u.correo.split("@")[0]}.png`));
  }

  // Pantallas de las mejoras con coordinación: responsables (R2), seguimiento con avance acumulado y filtro por analista (R4, R5).
  await p.clic("Cambiar de perfil");
  await p.esperar("document.querySelectorAll('[data-testid=demo-usuario]').length === 9", { etiqueta: "tarjetas" });
  await pausa(1200);
  await p.clic("Coordinación Prueba");
  await p.esperar("location.pathname.startsWith('/admin')", { etiqueta: "panel coordinación" });
  await pausa(1500);
  await p.ir(`${APP}/admin/responsables`); await pausa(3000);
  const tResp = await p.texto();
  ok("R2 · coordinación abre «Responsables de docentes» con docentes y aviso", tResp.includes("Responsables de docentes") && /Andr[eé]s/.test(tResp)
    && (await E(p, "return document.querySelector('[data-testid=aviso-pruebas]')?.innerText || ''")).includes(AVISO));
  await p.foto(path.join(salida, "r2-responsables.png"));
  await p.ir(`${APP}/admin/avance`); await pausa(3500);
  const tAv = await p.texto();
  ok("R1/R4/R5 · seguimiento del semestre vigente con avance acumulado y filtro por analista", /2026B|semestre/i.test(tAv) && /acumulad/i.test(tAv) && /analista/i.test(tAv));
  await p.foto(path.join(salida, "r4-r5-seguimiento.png"));
  await p.tamano(390, 844); await pausa(800);
  ok("a 390px el aviso sigue visible y sin desborde", (await E(p, "const a=document.querySelector('[data-testid=aviso-pruebas]'); return !!a && a.getBoundingClientRect().height > 0")) && (await desborde()) <= 2, `${await desborde()}px`);
  await p.foto(path.join(salida, "seguimiento-390.png"), { completa: true });
} finally {
  await p?.cerrar?.();
}
console.log(res.join("\n"));
const f = res.filter((l) => l.startsWith("FALLA")).length;
console.log(`\n${res.length - f} OK · ${f} FALLA`);
process.exit(f ? 1 : 0);
