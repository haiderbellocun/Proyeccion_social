// Verifica un respaldo pg_dump (-Fc) de proysocial_piloto SIN restaurarlo: cuenta las filas de cada tabla dentro del archivo (bloques COPY)
// y las compara con la base conectada (solo lectura). Sale con código 1 si alguna tabla no coincide o falta.
//
//   node scripts/piloto-respaldo-verificar.mjs <archivo.dump>
//   (PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD de la sesión; PG_BIN = carpeta de pg_restore si no está en el PATH)
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import fs from "node:fs";
import pg from "pg";

const archivo = process.argv[2];
if (!archivo || !fs.existsSync(archivo)) {
  console.error("Indica la ruta del respaldo: node scripts/piloto-respaldo-verificar.mjs <archivo.dump>");
  process.exit(2);
}
const binario = process.env.PG_BIN ? path.join(process.env.PG_BIN, "pg_restore") : "pg_restore";

// 1) Filas por tabla dentro del respaldo (pg_restore genera el SQL por la salida estándar; no toca ninguna base).
const enRespaldo = {};
await new Promise((resolve, reject) => {
  const p = spawn(binario, ["--data-only", "-f", "-", archivo], { stdio: ["ignore", "pipe", "inherit"] });
  p.on("error", reject);
  let tabla = null;
  const rl = readline.createInterface({ input: p.stdout, crlfDelay: Infinity });
  rl.on("line", (l) => {
    if (tabla) {
      if (l === "\\.") tabla = null;
      else enRespaldo[tabla] += 1;
      return;
    }
    const m = l.match(/^COPY (?:public\.)?"?([A-Za-z0-9_]+)"? .* FROM stdin;$/);
    if (m) { tabla = m[1]; enRespaldo[tabla] = 0; }
  });
  p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`pg_restore terminó con código ${code}`))));
});

// 2) Filas por tabla en la base viva.
const c = new pg.Client({ connectionTimeoutMillis: 10000 });
await c.connect();
const base = (await c.query("SELECT current_database() AS d")).rows[0].d;
const tablas = (await c.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.tablename);
const filas = [];
let fallos = 0;
for (const t of tablas) {
  const vivo = (await c.query(`SELECT COUNT(*)::int AS n FROM "${t}"`)).rows[0].n;
  const resp = enRespaldo[t];
  const ok = resp === vivo;
  if (!ok) fallos += 1;
  filas.push({ tabla: t, base: vivo, respaldo: resp ?? "FALTA", ok: ok ? "sí" : "NO" });
}
await c.end();
console.table(filas);
console.log(`${base}: ${tablas.length} tablas · ${fallos ? `${fallos} con diferencias` : "respaldo COMPLETO y coincidente"}`);
process.exit(fallos ? 1 : 0);
