// Fase 7 · Reportes institucionales (piezas puras): filtros, cumplimiento al corte, semana, metas consolidadas, Excel sin fórmulas y PDF.
// Casos de docs/REPORTES_INSTITUCIONALES_Y_DOCENTES.md (pruebas). Datos sintéticos.
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { calcularMetricas, clasificarItem, contextoCorte, cumplimientoAlCorte, normalizarCalendario, sumarDias } from "../src/services/matrizService.js";
import { consolidar, conteosVacios } from "../src/services/indicadores.js";
import { DEFINICION_METAS, resumenMetasDocente, armarDesempeno } from "../src/services/desempenoDocente.js";
import { leerFiltrosReporte, consolidarMetas, semanaDe } from "../src/services/reportesService.js";
import { crearLibro, textoPeligroso } from "../src/services/xlsxWriter.js";
import { abrirLibro } from "../src/services/xlsxReader.js";
import { DocumentoPdf, aWinAnsi } from "../src/services/pdfWriter.js";
import { textoSemaforo, FORMATOS, NIVELES } from "../src/services/exportacionReportes.js";

const C = normalizarCalendario({ codigo: "2026B", fecha_inicio: "2026-09-28", fecha_fin: "2027-01-17", numero_semanas: 16 });
let seq = 0;
function it({ fin, estado = null, aprobado_en = null, primer_envio = null, categoria = "proyecto", horas = 2, hoy }) {
  seq += 1;
  const fecha_fin = fin == null ? null : sumarDias(C.fecha_inicio, fin);
  const enviado = estado === "enviado" || estado === "aprobado";
  const i = {
    id: seq, plantilla_id: seq, numero: seq, entregable: `TST Entregable ${seq}`, categoria, horas, mes: "Octubre",
    semana_numero: fin == null ? 0 : Math.floor(fin / 7) + 1, fecha_inicio_calculada: fecha_fin, fecha_fin_calculada: fecha_fin, fecha_fin,
    entregable_id: estado ? 5000 + seq : null, estado_revision: estado === "enviado" ? null : estado, comentario_revision: null,
    aprobado_en: estado === "aprobado" ? aprobado_en : null, revisado_en: null,
    fecha_primer_envio: enviado ? primer_envio ?? aprobado_en ?? `${fecha_fin}T15:00:00.000Z` : null,
    num_envios: estado ? 1 : 0, ubicacion_periodo: fecha_fin ? "en_periodo" : "sin_fecha",
    iniciativa_id: null, iniciativa_tipo: null, iniciativa_fuente: "inferida", iniciativa_titulo: null,
  };
  i.clasificacion = clasificarItem({ entregable_id: i.entregable_id, completado: enviado, estado_revision: i.estado_revision ?? (estado === "enviado" ? "enviado" : null), fecha_fin }, hoy);
  return i;
}

// ───────── filtros ─────────
test("filtros: valores por defecto, «sin escuela» y validación estricta (400 sin consultar la base)", () => {
  const f = leerFiltrosReporte({});
  assert.equal(f.orden, "cumplimiento");
  assert.equal(f.dir, "asc");
  assert.equal(f.sinEscuela, false);
  assert.equal(leerFiltrosReporte({ escuela_id: "sin" }).sinEscuela, true);
  assert.equal(leerFiltrosReporte({ escuela_id: "sin" }).escuelaId, null);
  assert.equal(leerFiltrosReporte({ escuela_id: "7", programa_id: "3", q: "  ana " }).busqueda, "ana");
  const err = (q) => assert.throws(() => leerFiltrosReporte(q), (e) => e.status === 400, JSON.stringify(q));
  err({ orden: "salario" });
  err({ dir: "arriba" });
  err({ q: "x".repeat(81) });
  err({ q: ["a", "b"] });
  err({ escuela_id: "1 OR 1=1" });
  err({ programa_id: "-4" });
});

// ───────── cumplimiento al corte = motor canónico ─────────
test("cumplimientoAlCorte: al corte de hoy coincide con el cumplimiento canónico; antes, no cuenta aprobaciones posteriores", () => {
  const hoy = sumarDias(C.fecha_inicio, 30); // semana 5
  const items = [
    it({ fin: 3, estado: "aprobado", aprobado_en: `${sumarDias(C.fecha_inicio, 5)}T15:00:00.000Z`, hoy }),
    it({ fin: 10, estado: "aprobado", aprobado_en: `${sumarDias(C.fecha_inicio, 25)}T15:00:00.000Z`, hoy }), // aprobado tarde
    it({ fin: 17, estado: "enviado", hoy }),
    it({ fin: 24, hoy }), // vencido sin enviar
    it({ fin: 60, hoy }), // futuro: no exigible
  ];
  const m = calcularMetricas(items, hoy, contextoCorte(C, hoy));
  const c = cumplimientoAlCorte(items, hoy);
  assert.equal(c.exigibles, m.indicadores.exigibles);
  assert.equal(c.exigibles_aprobados, m.indicadores.exigibles_aprobados);
  assert.equal(c.cumplimiento_pct, m.indicadores.cumplimiento_pct);
  // Corte del día 13 (semana 2): exigibles los de fin 3 y 10; solo el primero estaba aprobado a esa fecha.
  const c2 = cumplimientoAlCorte(items, sumarDias(C.fecha_inicio, 13));
  assert.deepEqual([c2.exigibles, c2.exigibles_aprobados, c2.cumplimiento_pct], [2, 1, 50]);
});

// ───────── consolidado ponderado ─────────
test("consolidado ponderado: suma de numeradores ÷ suma de denominadores, nunca promedio de porcentajes", () => {
  const a = { ...conteosVacios(), programados: 10, exigibles: 10, exigibles_aprobados: 10, aprobados: 10 }; // 100 %
  const b = { ...conteosVacios(), programados: 90, exigibles: 90, exigibles_aprobados: 0, pendientes: 0, vencidos: 90 }; // 0 %
  const r = consolidar([a, b], {});
  assert.equal(r.cumplimiento_pct, 10, "10/100, no (100+0)/2 = 50");
  assert.equal(r.semaforo, "rojo");
});

// ───────── semana: acumulado vs movimiento ─────────
test("semana: distingue acumulado al corte, movimiento de la semana y variación; una reapertura deja el movimiento como no reconstruible", () => {
  const hoy = sumarDias(C.fecha_inicio, 40);
  const ap = (d) => `${sumarDias(C.fecha_inicio, d)}T15:00:00.000Z`;
  const items = [
    it({ fin: 3, estado: "aprobado", aprobado_en: ap(4), hoy }),
    it({ fin: 10, estado: "aprobado", aprobado_en: ap(15), primer_envio: ap(9), hoy }), // aprobado en la semana 3
    it({ fin: 17, estado: "enviado", primer_envio: ap(16), hoy }),
    it({ fin: 24, hoy }),
  ];
  const s3 = semanaDe(items, { calendario: C, hoy, semana: 3, eventos: new Map() });
  assert.equal(s3.semana, 3);
  assert.equal(s3.movimiento.fiable, true);
  assert.equal(s3.movimiento.aprobados, 1);
  assert.equal(s3.movimiento.reportados_primer_envio, 1, "el primer envío del día 16 cae en la semana 3");
  assert.equal(s3.acumulado.fiable, true);
  assert.equal(s3.acumulado.exigibles, 3);
  assert.equal(s3.acumulado.exigibles_aprobados, 2);
  assert.equal(s3.variacion.disponible, true);
  assert.equal(typeof s3.variacion.real_pp, "number");
  assert.ok("estado_actual" in s3, "el estado actual va separado y rotulado");
  // Reapertura posterior al inicio de la semana: el movimiento no se reconstruye (se informa, no se inventa).
  const ev = new Map([[items[1].entregable_id, { ultima_aprobacion: ap(15), ultima_reapertura: ap(16) }]]);
  const r = semanaDe(items, { calendario: C, hoy, semana: 3, eventos: ev });
  assert.equal(r.movimiento.fiable, false);
  assert.equal(r.movimiento.aprobados, null);
  assert.equal(r.movimiento.motivo_no_fiable, "reapertura");
  // Semana futura: sin acumulado ni movimiento.
  const fut = semanaDe(items, { calendario: C, hoy, semana: 12, eventos: new Map() });
  assert.equal(fut.futuro, true);
  assert.equal(fut.acumulado, null);
  assert.equal(fut.movimiento, null);
  assert.equal(semanaDe(items, { calendario: C, hoy, semana: 1, eventos: new Map() }).variacion.disponible, false);
});

// ───────── metas ─────────
test("metas consolidadas: por unidad, avance acotado a la meta de cada docente y convenios sin avance inventado", () => {
  const hoy = sumarDias(C.fecha_inicio, 40);
  const grupo = (np, h) => ({ id: 1, nombre: "G", num_proyectos: np, num_actividades: 0, num_convenios_nuevos: 2, num_convenios_dinamizados: 0, horas_totales: h });
  const ini = (n) => Array.from({ length: n }, (_, k) => ({ id: k + 1, tipo: "proyecto", titulo: `P${k}`, con_actividad: true }));
  const items = [it({ fin: 3, estado: "aprobado", aprobado_en: `${sumarDias(C.fecha_inicio, 4)}T15:00:00.000Z`, horas: 6, hoy })];
  const fA = { metas: resumenMetasDocente({ grupo: grupo(2, 10), items, iniciativas: ini(5), hoy }) }; // supera su meta: 5 de 2
  const fB = { metas: resumenMetasDocente({ grupo: grupo(2, 10), items: [], iniciativas: [], hoy }) };
  const r = consolidarMetas([fA, fB]);
  const p = r.find((m) => m.clave === "proyectos");
  assert.equal(p.meta_total, 4);
  assert.equal(p.valor_total, 5);
  assert.equal(p.porcentaje, 50, "Σmin(valor, meta)/Σmeta = 2/4: el exceso de uno no cubre la meta de otro");
  assert.equal(p.pendiente_total, 2);
  assert.equal(p.docentes_meta_cubierta, 1);
  assert.equal(p.verificacion, "registrado");
  const h = r.find((m) => m.unidad === "horas" && m.docentes_con_meta > 0);
  assert.equal(h.verificacion, "aprobado");
  assert.equal(h.meta_total, 20);
  assert.equal(h.valor_total, 6);
  const conv = r.find((m) => m.clave === "convenios_nuevos");
  assert.equal(conv.disponible, false);
  assert.equal(conv.valor_total, null);
  assert.equal(conv.porcentaje, null);
  assert.match(conv.motivo, /convenio/i);
  assert.equal(new Set(r.map((m) => m.unidad)).size > 1, true);
  assert.ok(r.every((m) => !("porcentaje_global" in m)), "no hay un porcentaje que mezcle unidades");
  assert.equal(r.length, DEFINICION_METAS.length);
});

test("metas: el resumen del reporte da las mismas cifras que «Mis indicadores y avances» del docente (núcleo compartido)", () => {
  const hoy = sumarDias(C.fecha_inicio, 40);
  const grupo = { id: 9, nombre: "G9", num_proyectos: 3, num_actividades: 1, num_convenios_nuevos: 0, num_convenios_dinamizados: 0, horas_totales: 12 };
  const items = [
    it({ fin: 3, estado: "aprobado", aprobado_en: `${sumarDias(C.fecha_inicio, 4)}T15:00:00.000Z`, horas: 4, hoy }),
    it({ fin: 10, estado: "enviado", horas: 3, hoy }),
    it({ fin: 50, horas: 5, hoy }),
  ];
  const iniciativas = [{ id: 1, tipo: "proyecto", titulo: "P1", con_actividad: true }, { id: 2, tipo: "actividad", titulo: "A1", con_actividad: true }];
  const contexto = contextoCorte(C, hoy);
  const d = armarDesempeno({ items, hoy, contexto, calendario: C, grupo, iniciativas, eventos: new Map(), flujo: false });
  const resumen = resumenMetasDocente({ grupo, items, iniciativas, hoy, contexto });
  for (const m of d.metas.items) {
    const r = resumen.find((x) => x.clave === m.clave);
    assert.equal(r.meta, m.meta, m.clave);
    assert.equal(r.valor, m.valor_alcanzado, m.clave);
    assert.equal(r.porcentaje, m.porcentaje_avance, m.clave);
  }
});

// ───────── Excel ─────────
function entradasZip(buf) {
  const out = new Map();
  let fin = buf.length - 22;
  while (fin >= 0 && buf.readUInt32LE(fin) !== 0x06054b50) fin -= 1;
  const n = buf.readUInt16LE(fin + 10);
  let p = buf.readUInt32LE(fin + 16);
  for (let k = 0; k < n; k += 1) {
    const metodo = buf.readUInt16LE(p + 10), comp = buf.readUInt32LE(p + 20), ln = buf.readUInt16LE(p + 28), le = buf.readUInt16LE(p + 30), lc = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const nombre = buf.toString("utf8", p + 46, p + 46 + ln);
    const ini = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const datos = buf.subarray(ini, ini + comp);
    out.set(nombre, (metodo === 8 ? zlib.inflateRawSync(datos) : datos).toString("utf8"));
    p += 46 + ln + le + lc;
  }
  return out;
}

test("Excel: libro válido (ida y vuelta con el lector del proyecto), hojas y números conservados", () => {
  const buf = crearLibro([
    { nombre: "Resumen", filas: [[{ v: "Reporte", estilo: "titulo" }], ["Cumplimiento", 72.5], ["Docentes", 12]] },
    { nombre: "Docentes: detalle/semana?", filas: [["Nombre", "Cumplimiento"], ["Ana Pérez Ñúñez", 80]] },
  ]);
  const libro = abrirLibro(buf);
  assert.equal(libro.hojas.length, 2);
  assert.equal(libro.hojas[0].nombre, "Resumen");
  assert.ok(!/[:\\/?*[\]]/.test(libro.hojas[1].nombre), "nombre de hoja saneado");
  const h0 = libro.leerHoja(0);
  assert.equal(h0.valor(1, 1), "Reporte");
  assert.equal(h0.valor(2, 2), 72.5);
  assert.equal(h0.celda(3, 2).t, "n");
  assert.equal(libro.leerHoja(1).valor(2, 1), "Ana Pérez Ñúñez");
});

test("Excel: inyección de fórmulas neutralizada (nunca <f>; texto peligroso como cadena con quotePrefix)", () => {
  const peligrosos = ["=HYPERLINK(\"http://x\",\"y\")", "+1+1", "-2+3", "@SUM(A1)", "\t=1", "\r=1"];
  for (const t of peligrosos) assert.equal(textoPeligroso(t), true, JSON.stringify(t));
  assert.equal(textoPeligroso("Ana"), false);
  const buf = crearLibro([{ nombre: "X", filas: [["Nombre"], ...peligrosos.map((t) => [t]), ["normal"]] }]);
  const zip = entradasZip(buf);
  const hoja = zip.get("xl/worksheets/sheet1.xml");
  assert.ok(hoja, "hoja presente");
  assert.ok(!/<f[\s>]/.test(hoja), "sin elementos de fórmula");
  assert.ok(!/t="str"/.test(hoja), "sin resultados de fórmula");
  const celdas = [...hoja.matchAll(/<c r="A(\d+)"([^>]*)>/g)];
  for (const [, fila, attrs] of celdas.filter(([, f]) => Number(f) >= 2 && Number(f) <= 1 + peligrosos.length)) {
    assert.match(attrs, /t="inlineStr"/, `fila ${fila}`);
    assert.match(attrs, /s="3"/, `fila ${fila} con estilo de texto seguro`);
  }
  assert.match(zip.get("xl/styles.xml"), /quotePrefix="1"/);
});

// ───────── PDF ─────────
test("PDF: estructura válida, varias páginas numeradas y texto en WinAnsi", () => {
  const doc = new DocumentoPdf({ titulo: "Reporte institucional", subtitulo: "Semestre 2026B", generado: "2026-12-24" });
  doc.titular("Indicadores principales");
  doc.kpis([{ k: "Cumplimiento", v: "72,5 %" }, { k: "Brecha", v: "−3,0 pp" }]);
  doc.tabla([{ titulo: "Docente", ancho: 3 }, { titulo: "Cumplimiento", ancho: 1 }], Array.from({ length: 140 }, (_, k) => [`Docente sintético ${k} Ñandú`, `${k % 100} %`]));
  doc.grafico({ series: [{ nombre: "Real", color: "#0d9488", valores: [10, 20, null, 40] }, { nombre: "Esperado", color: "#7c6fae", valores: [12, 25, 37, 50] }], etiquetas: ["S1", "S2", "S3", "S4"], marcaCorte: 3, noFiables: [2] });
  const buf = doc.finalizar();
  const txt = buf.toString("latin1");
  assert.ok(txt.startsWith("%PDF-1."));
  assert.ok(txt.trimEnd().endsWith("%%EOF"));
  const paginas = (txt.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  assert.ok(paginas >= 3, `páginas: ${paginas}`);
  assert.match(txt, new RegExp(`/Count ${paginas}\\b`));
  assert.match(txt, /startxref\s+\d+/);
  // Contenido: se descomprimen los flujos y se busca la numeración «Página X de Y».
  const flujos = [...buf.toString("latin1").matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => {
    try { return zlib.inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { return ""; }
  });
  const todo = flujos.join("\n");
  assert.match(todo, new RegExp(`P\\\\341gina 1 de ${paginas}`));
  assert.match(todo, new RegExp(`P\\\\341gina ${paginas} de ${paginas}`));
  assert.deepEqual([...aWinAnsi("Ñ€")], [0xd1, 0x80]);
});

test("exportación: formatos y niveles cerrados; semáforo en palabras (nunca solo color)", () => {
  assert.deepEqual(Object.keys(FORMATOS).sort(), ["pdf", "xlsx"]);
  assert.deepEqual(NIVELES, ["institucional", "escuela", "programa", "semanal", "docente"]);
  assert.equal(textoSemaforo({ aplicabilidad: "aplica", semaforo: "rojo" }), "Crítico");
  assert.equal(textoSemaforo({ aplicabilidad: "no_aplica", semaforo: "no_aplica" }), "No aplica");
  assert.equal(textoSemaforo({ aplicabilidad: "sin_entregables", semaforo: "sin_entregables" }), "Sin entregables");
});
