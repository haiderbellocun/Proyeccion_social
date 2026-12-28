// Fase 7 · Medición de rendimiento de los reportes institucionales con datos SINTÉTICOS (100, 500 y 1 500 docentes).
// Solo en una base DESECHABLE:  node scripts/test-aislado.js scripts/rendimiento-reportes.js
// Mide tiempo, número de consultas a PostgreSQL (pool.query envuelto), tiempo de exportación (Excel y PDF) y memoria. No inventa resultados:
// imprime lo que mide en esta máquina. Todo lo que crea lleva el prefijo TST_RP y se elimina con la base desechable.
import test from "node:test";
import { performance } from "node:perf_hooks";
import { entornoPruebasOk } from "../test/integration/helpers/base-pruebas.js";

const AISLADA = entornoPruebasOk() && /^proysocial_itest_[0-9]{14}_[0-9]{1,7}$/.test(String(process.env.PGDATABASE || ""));

test("rendimiento de reportes con 100, 500 y 1 500 docentes sintéticos", { skip: AISLADA ? false : "Solo en una base desechable", timeout: 30 * 60 * 1000 }, async () => {
  const { pool } = await import("../src/db.js");
  const { hoyBogota, sumarDias } = await import("../src/services/matrizService.js");
  const { cambiarGrupo } = await import("../src/services/asignacionDocenteService.js");
  const { registrarDesdeMatriz, aplicarRevisionAdmin } = await import("../src/services/entregableWorkflowService.js");
  const { consultarReporte, consultarSemanal } = await import("../src/services/reportesService.js");
  const { exportarReporte } = await import("../src/services/exportacionReportes.js");
  const { desempenoAdminDocente } = await import("../src/services/desempenoDocente.js");
  const { semestreActivo } = await import("../src/services/permisos.js");
  const q = async (s, p = []) => (await pool.query(s, p)).rows;
  const P = "TST_RP";

  // Contador de consultas: envuelve pool.query (los servicios de reportes no abren transacciones propias).
  const original = pool.query.bind(pool);
  let consultas = 0;
  pool.query = (...a) => { consultas += 1; return original(...a); };

  const hoy = hoyBogota();
  const ini = sumarDias(hoy, -35); // semana 6 del semestre
  await q(`UPDATE semestres SET activo = false WHERE activo`);
  await q(`INSERT INTO semestres (codigo, fecha_inicio, fecha_fin, numero_semanas, activo) VALUES ('2099A', $1::date, $2::date, 16, TRUE)`, [ini, sumarDias(ini, 111)]);
  const admin = (await q(`INSERT INTO usuarios (nombre, apellido, correo, rol, estado) VALUES ($1, 'Admin', $2, 'admin', 'activo') RETURNING id`, [`${P}_Admin`, `${P.toLowerCase()}.admin@test.local`]))[0];
  const escuelas = [];
  for (let e = 1; e <= 8; e += 1) escuelas.push((await q(`INSERT INTO escuelas (nombre, codigo) VALUES ($1, $2) RETURNING id`, [`${P} Escuela ${e}`, `${P}_E${e}`]))[0].id);
  const programas = [];
  for (let k = 1; k <= 32; k += 1) programas.push((await q(`INSERT INTO programas (nombre, codigo, escuela_id) VALUES ($1, $2, $3) RETURNING id`, [`${P} Programa ${k}`, `${P}_P${k}`, k <= 30 ? escuelas[(k - 1) % 8] : null]))[0].id);
  const grupos = [];
  for (let g = 1; g <= 12; g += 1) {
    const id = (await q(`INSERT INTO grupos_matriz (nombre, descripcion, tipo_docente, horas_totales, num_proyectos, num_actividades, num_convenios_nuevos, num_convenios_dinamizados, activo, semestre) VALUES ($1, 's', 'ANTIGUO', 40, 2, 1, 1, 0, true, '2099A') RETURNING id`, [`${P} Grupo ${g}`]))[0].id;
    const tpl = [];
    for (let w = 1; w <= 12; w += 1) {
      tpl.push((await q(`INSERT INTO plantilla_entregables (grupo_id, numero, categoria, fase, mes, semana_numero, entregable, descripcion_evidencia, horas, dias_inicio_desde_feb, dias_fin_desde_feb) VALUES ($1, $2, 'Proyecto', 'Proyecto', 'Mes', $2, $3, 'Soporte', 3, $4, $5) RETURNING id`, [id, w, `${P} Entregable S${w}`, (w - 1) * 7, (w - 1) * 7 + 4]))[0].id);
    }
    grupos.push({ id, tpl });
  }

  let creados = 0;
  async function poblarHasta(n) {
    for (; creados < n; creados += 1) {
      const k = creados;
      const prog = programas[k % programas.length];
      const d = (await q(`INSERT INTO usuarios (nombre, apellido, correo, rol, programa_id, estado, tipo_docente) VALUES ($1, 'Sintetico', $2, 'docente', $3, 'activo', 'ANTIGUO') RETURNING id`, [`${P}_Docente${k}`, `${P.toLowerCase()}.d${k}@test.local`, prog]))[0].id;
      if (k % 10 === 9) continue; // 10 %: activos sin grupo
      const g = grupos[k % grupos.length];
      await cambiarGrupo(pool, { docenteId: d, grupoId: g.id, actorId: admin.id, motivo: "Datos sintéticos de rendimiento" });
      const proy = (await q(`INSERT INTO proyectos (titulo, programa_id, docente_responsable_id, tipo, fecha_inicio, semanas) VALUES ($1, $2, $3, 'proyecto', $4::date, 16) RETURNING id`, [`${P} Proyecto ${k}`, prog, d, ini]))[0].id;
      await q(`INSERT INTO proyecto_semanas (proyecto_id, numero, fecha_inicio, fecha_fin) SELECT $1, n, $2::date + (n - 1) * 7, $2::date + (n - 1) * 7 + 6 FROM generate_series(1, 16) n`, [proy, ini]);
      // Entre 0 y 4 envíos de las primeras semanas; la mitad aprobados.
      for (let w = 0; w < k % 5; w += 1) {
        const r = await registrarDesdeMatriz(pool, { docenteId: d, actorId: d, plantillaId: g.tpl[w], completado: true, proyectoId: proy, datos: { url_evidencia: [`https://drive.google.com/file/d/${P}-${d}-${w}/view`] } });
        if ((k + w) % 2 === 0) await aplicarRevisionAdmin(pool, { entregableId: r.entregable_id, estadoNuevo: "aprobado", actorId: admin.id });
      }
    }
  }

  async function medir(etiqueta, fn) {
    if (global.gc) global.gc();
    const m0 = process.memoryUsage();
    consultas = 0;
    const t0 = performance.now();
    const r = await fn();
    const ms = performance.now() - t0;
    const m1 = process.memoryUsage();
    return { etiqueta, ms: Math.round(ms), consultas, heap_mb: Math.round(((m1.heapUsed - m0.heapUsed) / 1048576) * 10) / 10, rss_mb: Math.round((m1.rss / 1048576) * 10) / 10, tam_kb: r?.contenido ? Math.round(r.contenido.length / 1024) : undefined, filas: r?.docentes?.length };
  }

  const resultados = [];
  const opc = { alcance: { global: true }, flujo: false, semestreActivo, usuario: { rol: "admin" } };
  for (const n of [100, 500, 1500]) {
    const t0 = performance.now();
    await poblarHasta(n);
    const carga = Math.round((performance.now() - t0) / 1000);
    await consultarReporte(pool, {}, opc); // calentamiento (caché de esquema y JIT)
    const fila = { docentes: n, carga_s: carga, mediciones: [] };
    fila.mediciones.push(await medir("institucional (JSON)", () => consultarReporte(pool, {}, opc)));
    fila.mediciones.push(await medir("escuela (JSON)", () => consultarReporte(pool, { escuela_id: String(escuelas[0]) }, opc)));
    fila.mediciones.push(await medir("semanal (JSON)", () => consultarSemanal(pool, {}, opc)));
    const uno = (await original(`SELECT id FROM usuarios WHERE nombre = $1`, [`${P}_Docente4`])).rows[0].id;
    fila.mediciones.push(await medir("individual (JSON)", () => desempenoAdminDocente(pool, uno, { query: {}, alcance: { global: true }, semestreActivo, flujo: false })));
    fila.mediciones.push(await medir("exportar institucional xlsx", () => exportarReporte(pool, { formato: "xlsx", nivel: "institucional" }, opc)));
    fila.mediciones.push(await medir("exportar institucional pdf", () => exportarReporte(pool, { formato: "pdf", nivel: "institucional" }, opc)));
    fila.mediciones.push(await medir("exportar semanal xlsx", () => exportarReporte(pool, { formato: "xlsx", nivel: "semanal" }, opc)));
    resultados.push(fila);
  }
  pool.query = original;
  console.log("\n══════ RENDIMIENTO DE REPORTES (datos sintéticos, base desechable) ══════");
  console.log(`Node ${process.version} · ${new Date().toISOString()} · 12 grupos × 12 entregables · 8 escuelas · 32 programas · 10 % sin grupo`);
  for (const r of resultados) {
    console.log(`\n${r.docentes} docentes (carga de datos: ${r.carga_s} s)`);
    for (const m of r.mediciones) console.log(`  ${m.etiqueta.padEnd(30)} ${String(m.ms).padStart(6)} ms · ${String(m.consultas).padStart(3)} consultas · heap Δ ${String(m.heap_mb).padStart(6)} MB · RSS ${m.rss_mb} MB${m.tam_kb != null ? ` · ${m.tam_kb} KB` : ""}${m.filas != null ? ` · ${m.filas} filas` : ""}`);
  }
  await pool.end();
});
