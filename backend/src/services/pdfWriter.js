// Fase 7 · Generador mínimo de PDF (1.4) sin dependencias: fuentes estándar Helvetica y Helvetica-Bold con codificación WinAnsi (cubre el
// español: tildes, ñ, ¿, ¡, comillas y rayas), páginas A4 verticales, encabezado institucional, cajas de indicadores, tablas paginadas con
// encabezado repetido, gráfica de líneas, barra apilada y «Página X de Y». Los flujos de contenido van comprimidos (FlateDecode).
import zlib from "node:zlib";

const ANCHO = 595.28;
const ALTO = 841.89;
const MARGEN = 40;
const AREA = ANCHO - 2 * MARGEN;

// Anchos AFM (1/1000 em) de los caracteres 32–126.
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

// Unicode → byte de Windows-1252 (WinAnsiEncoding) para el rango 0x80–0x9F; 0xA0–0xFF coincide con Latin-1.
const CP1252 = new Map(Object.entries({
  "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e,
  "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f,
}));
const SUSTITUTOS = { "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "−": "-", "✓": "OK", "×": "x", "\u00a0": " ", "\u2009": " ", "\u202f": " " };

/** Texto → bytes WinAnsi (lo no representable se sustituye o se reemplaza por «?»). */
export function aWinAnsi(texto) {
  const out = [];
  for (const ch of String(texto ?? "").normalize("NFC")) {
    const sus = SUSTITUTOS[ch];
    if (sus) { for (const c of sus) out.push(c.charCodeAt(0)); continue; }
    const cp = ch.codePointAt(0);
    if (cp >= 32 && cp <= 126) out.push(cp);
    else if (cp >= 0xa0 && cp <= 0xff) out.push(cp);
    else if (CP1252.has(ch)) out.push(CP1252.get(ch));
    else if (cp === 9) out.push(32);
    else if (cp >= 32) out.push(63);
  }
  return out;
}

const BASE_ACENTO = (b) => {
  const c = String.fromCharCode(b).normalize("NFD")[0];
  return c.charCodeAt(0);
};
function anchoByte(b, bold) {
  const t = bold ? W_BOLD : W_REG;
  if (b >= 32 && b <= 126) return t[b - 32];
  if (b >= 0xc0) { const base = BASE_ACENTO(b); if (base >= 32 && base <= 126) return t[base - 32]; }
  return 556;
}
export function anchoTexto(texto, size, bold = false) {
  return aWinAnsi(texto).reduce((s, b) => s + anchoByte(b, bold), 0) * size / 1000;
}

const cadenaPdf = (texto) => `(${aWinAnsi(texto).map((b) => (b === 40 || b === 41 || b === 92 ? `\\${String.fromCharCode(b)}` : b < 32 || b > 126 ? `\\${b.toString(8).padStart(3, "0")}` : String.fromCharCode(b))).join("")})`;

const rgb = (hex) => {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => (parseInt(h.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ");
};
export const COLOR = Object.freeze({
  primario: "#503296", acento: "#0d9488", acentoSuave: "#e6f4f1", alerta: "#ea580c", aviso: "#d97706", ok: "#0f766e",
  texto: "#1f2430", texto2: "#4b5262", texto3: "#7a8090", linea: "#d9dce3", fondo: "#f5f6f8", blanco: "#ffffff",
});

/** Corta un texto en líneas que caben en `ancho` puntos (por palabras; una palabra demasiado larga se parte). */
export function partirTexto(texto, size, ancho, bold = false) {
  const lineas = [];
  for (const parrafo of String(texto ?? "").split(/\n/)) {
    let actual = "";
    for (const palabra of parrafo.split(/\s+/).filter(Boolean)) {
      const prueba = actual ? `${actual} ${palabra}` : palabra;
      if (anchoTexto(prueba, size, bold) <= ancho) { actual = prueba; continue; }
      if (actual) lineas.push(actual);
      let resto = palabra;
      while (anchoTexto(resto, size, bold) > ancho && resto.length > 1) {
        let n = resto.length - 1;
        while (n > 1 && anchoTexto(resto.slice(0, n), size, bold) > ancho) n -= 1;
        lineas.push(resto.slice(0, n));
        resto = resto.slice(n);
      }
      actual = resto;
    }
    lineas.push(actual);
  }
  return lineas;
}

/** Recorta con «…» para que quepa en una celda. */
export function recortar(texto, size, ancho, bold = false) {
  const t = String(texto ?? "");
  if (anchoTexto(t, size, bold) <= ancho) return t;
  let n = t.length;
  while (n > 0 && anchoTexto(`${t.slice(0, n)}…`, size, bold) > ancho) n -= 1;
  return `${t.slice(0, n)}…`;
}

export class DocumentoPdf {
  constructor({ titulo = "Reporte", subtitulo = "", institucion = "ProySocial · Proyección Social", generado = "" } = {}) {
    this.titulo = titulo;
    this.subtitulo = subtitulo;
    this.institucion = institucion;
    this.generado = generado;
    this.paginas = [];
    this.nuevaPagina();
  }

  nuevaPagina() {
    this.ops = [];
    this.paginas.push(this.ops);
    this.y = ALTO - 92; // bajo el encabezado
  }

  /** Asegura `alto` puntos libres; si no, salta de página. Devuelve true si saltó. */
  espacioPara(alto) {
    if (this.y - alto < MARGEN + 30) { this.nuevaPagina(); return true; }
    return false;
  }

  _texto(x, y, texto, { size = 10, bold = false, color = COLOR.texto } = {}) {
    this.ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${rgb(color)} rg ${x.toFixed(2)} ${y.toFixed(2)} Td ${cadenaPdf(texto)} Tj ET`);
  }
  _rect(x, y, w, h, color, { trazo = null, ancho = 0.6 } = {}) {
    if (color) this.ops.push(`${rgb(color)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    if (trazo) this.ops.push(`${ancho} w ${rgb(trazo)} RG ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  }
  _linea(x1, y1, x2, y2, color, ancho = 0.6, guiones = null) {
    this.ops.push(`${guiones ? `[${guiones}] 0 d ` : ""}${ancho} w ${rgb(color)} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S${guiones ? " [] 0 d" : ""}`);
  }

  /** Título de sección. `reserva`: alto mínimo del contenido que le sigue, para no dejar el título huérfano al pie de la página. */
  titular(texto, { size = 13, reserva = 60 } = {}) {
    this.espacioPara(size + 24 + reserva);
    this.y -= size + 6;
    this._texto(MARGEN, this.y, texto, { size, bold: true, color: COLOR.texto });
    this.y -= 8;
  }

  parrafo(texto, { size = 9.5, color = COLOR.texto2, bold = false, sangria = 0 } = {}) {
    for (const l of partirTexto(texto, size, AREA - sangria, bold)) {
      this.espacioPara(size + 4);
      this.y -= size + 3;
      this._texto(MARGEN + sangria, this.y, l, { size, color, bold });
    }
    this.y -= 2;
  }

  espacio(h = 8) { this.y -= h; }

  /** Cajas de indicadores (hasta 4 por fila). `items`: [{ etiqueta, valor, nota?, tono? }] */
  kpis(items, { porFila = 4 } = {}) {
    const gap = 8;
    const w = (AREA - gap * (porFila - 1)) / porFila;
    const h = 54;
    for (let i = 0; i < items.length; i += porFila) {
      this.espacioPara(h + gap);
      const top = this.y;
      items.slice(i, i + porFila).forEach((k, j) => {
        const x = MARGEN + j * (w + gap);
        this._rect(x, top - h, w, h, COLOR.fondo, { trazo: COLOR.linea });
        this._texto(x + 8, top - 15, recortar(k.etiqueta, 8, w - 16), { size: 8, color: COLOR.texto3 });
        const tono = k.tono === "alerta" ? COLOR.alerta : k.tono === "aviso" ? COLOR.aviso : k.tono === "ok" ? COLOR.ok : COLOR.texto;
        this._texto(x + 8, top - 34, recortar(k.valor, 15, w - 16, true), { size: 15, bold: true, color: tono });
        if (k.nota) this._texto(x + 8, top - 47, recortar(k.nota, 7, w - 16), { size: 7, color: COLOR.texto3 });
      });
      this.y = top - h - gap;
    }
  }

  /** Tabla con encabezado repetido al saltar de página. `columnas`: [{ titulo, ancho (fracción), alinear? }]; `filas`: [[texto]] */
  tabla(columnas, filas, { size = 8 } = {}) {
    const total = columnas.reduce((s, c) => s + c.ancho, 0);
    const anchos = columnas.map((c) => (c.ancho / total) * AREA);
    const altoFila = size + 7;
    const encabezado = () => {
      this.espacioPara(altoFila * 2);
      this._rect(MARGEN, this.y - altoFila, AREA, altoFila, COLOR.acentoSuave);
      let x = MARGEN;
      columnas.forEach((c, i) => {
        const t = recortar(c.titulo, size, anchos[i] - 6, true);
        const tx = c.alinear === "derecha" ? x + anchos[i] - 3 - anchoTexto(t, size, true) : x + 3;
        this._texto(tx, this.y - altoFila + 4.5, t, { size, bold: true, color: COLOR.texto });
        x += anchos[i];
      });
      this.y -= altoFila;
    };
    encabezado();
    filas.forEach((fila, r) => {
      if (this.espacioPara(altoFila)) encabezado();
      if (r % 2 === 1) this._rect(MARGEN, this.y - altoFila, AREA, altoFila, COLOR.fondo);
      let x = MARGEN;
      columnas.forEach((c, i) => {
        const v = fila[i];
        const valor = v && typeof v === "object" ? v : { t: v };
        const t = recortar(valor.t ?? "", size, anchos[i] - 6, valor.bold);
        const tx = c.alinear === "derecha" ? x + anchos[i] - 3 - anchoTexto(t, size, valor.bold) : x + 3;
        const color = valor.tono === "alerta" ? COLOR.alerta : valor.tono === "aviso" ? COLOR.aviso : valor.tono === "ok" ? COLOR.ok : valor.tono === "suave" ? COLOR.texto3 : COLOR.texto;
        this._texto(tx, this.y - altoFila + 4.5, t, { size, bold: valor.bold, color });
        x += anchos[i];
      });
      this._linea(MARGEN, this.y - altoFila, MARGEN + AREA, this.y - altoFila, COLOR.linea, 0.3);
      this.y -= altoFila;
    });
    this.y -= 6;
  }

  /**
   * Gráfica de líneas 0–100 %. `series`: [{ nombre, valores: (número|null)[], color, discontinua? }]; `etiquetas`: texto por punto.
   * Un valor null corta la línea (no se interpola). `marcas`: índices de puntos no reconstruibles (círculo hueco en el eje).
   */
  grafico({ series, etiquetas, alto = 150, marcaCorte = null, noFiables = [] }) {
    this.espacioPara(alto + 40);
    const x0 = MARGEN + 30, x1 = MARGEN + AREA - 6, y0 = this.y - alto, y1 = this.y - 8;
    for (const p of [0, 50, 100]) {
      const yy = y0 + ((y1 - y0) * p) / 100;
      this._linea(x0, yy, x1, yy, COLOR.linea, 0.4);
      this._texto(MARGEN, yy - 3, `${p}%`, { size: 7, color: COLOR.texto3 });
    }
    const n = Math.max(etiquetas.length, 1);
    const px = (i) => (n === 1 ? (x0 + x1) / 2 : x0 + ((x1 - x0) * i) / (n - 1));
    const py = (v) => y0 + ((y1 - y0) * Math.max(0, Math.min(100, v))) / 100;
    const paso = Math.ceil(n / 12);
    etiquetas.forEach((e, i) => { if (i % paso === 0 || i === n - 1) this._texto(px(i) - anchoTexto(e, 6.5) / 2, y0 - 10, e, { size: 6.5, color: COLOR.texto3 }); });
    if (marcaCorte != null) this._linea(px(marcaCorte), y0, px(marcaCorte), y1, COLOR.texto3, 0.5, "2 2");
    for (const s of series) {
      let tramo = [];
      const dibujar = () => {
        if (tramo.length >= 2) this.ops.push(`${s.discontinua ? "[4 3] 0 d " : ""}1.6 w ${rgb(s.color)} RG ${tramo.map(([x, y], k) => `${x.toFixed(2)} ${y.toFixed(2)} ${k ? "l" : "m"}`).join(" ")} S${s.discontinua ? " [] 0 d" : ""}`);
        if (tramo.length === 1) this._rect(tramo[0][0] - 1.5, tramo[0][1] - 1.5, 3, 3, s.color);
        tramo = [];
      };
      s.valores.forEach((v, i) => { if (v == null) dibujar(); else tramo.push([px(i), py(v)]); });
      dibujar();
    }
    for (const i of noFiables) this._rect(px(i) - 2, y0 - 2, 4, 4, null, { trazo: COLOR.alerta, ancho: 0.8 });
    // Leyenda
    let lx = x0;
    const ly = y0 - 24;
    for (const s of series) {
      this._linea(lx, ly + 3, lx + 14, ly + 3, s.color, 1.6, s.discontinua ? "4 3" : null);
      this._texto(lx + 18, ly, s.nombre, { size: 7.5, color: COLOR.texto2 });
      lx += 30 + anchoTexto(s.nombre, 7.5);
    }
    if (noFiables.length) {
      this._rect(lx, ly, 6, 6, null, { trazo: COLOR.alerta, ancho: 0.8 });
      this._texto(lx + 10, ly, "No reconstruible", { size: 7.5, color: COLOR.alerta });
    }
    this.y = ly - 10;
  }

  /** Barra horizontal apilada con leyenda (distribución). `segmentos`: [{ etiqueta, valor, color }] */
  barraApilada(segmentos) {
    const total = segmentos.reduce((s, x) => s + x.valor, 0);
    this.espacioPara(40);
    const h = 12;
    let x = MARGEN;
    if (total > 0) {
      for (const sg of segmentos) {
        const w = (AREA * sg.valor) / total;
        if (w > 0) this._rect(x, this.y - h, Math.max(w - 1, 0.5), h, sg.color);
        x += w;
      }
    } else this._rect(MARGEN, this.y - h, AREA, h, COLOR.fondo);
    this.y -= h + 12;
    let lx = MARGEN;
    for (const sg of segmentos) {
      const t = `${sg.etiqueta}: ${sg.valor}`;
      this._rect(lx, this.y, 7, 7, sg.color);
      this._texto(lx + 10, this.y, t, { size: 7.5, color: COLOR.texto2 });
      lx += 22 + anchoTexto(t, 7.5);
    }
    this.y -= 12;
  }

  _encabezadoYPie(ops, i, n) {
    const cab = [];
    const t = (x, y, texto, o) => cab.push(`BT /${o.bold ? "F2" : "F1"} ${o.size} Tf ${rgb(o.color)} rg ${x.toFixed(2)} ${y.toFixed(2)} Td ${cadenaPdf(texto)} Tj ET`);
    cab.push(`${rgb(COLOR.primario)} rg 0 ${(ALTO - 30).toFixed(2)} ${ANCHO.toFixed(2)} 30 re f`);
    cab.push(`${rgb(COLOR.acento)} rg 0 ${(ALTO - 33).toFixed(2)} ${ANCHO.toFixed(2)} 3 re f`);
    t(MARGEN, ALTO - 19.5, this.institucion, { size: 9.5, bold: true, color: COLOR.blanco });
    const g = this.generado ? `Generado: ${this.generado}` : "";
    if (g) t(ANCHO - MARGEN - anchoTexto(g, 7.5), ALTO - 19, g, { size: 7.5, color: COLOR.blanco });
    t(MARGEN, ALTO - 56, recortar(this.titulo, 15, AREA, true), { size: 15, bold: true, color: COLOR.texto });
    if (this.subtitulo) t(MARGEN, ALTO - 71, recortar(this.subtitulo, 9, AREA), { size: 9, color: COLOR.texto2 });
    const pie = `Página ${i + 1} de ${n}`;
    cab.push(`0.4 w ${rgb(COLOR.linea)} RG ${MARGEN} 32 m ${(ANCHO - MARGEN).toFixed(2)} 32 l S`);
    t(MARGEN, 20, "ProySocial · Reporte con datos de la plataforma a la fecha de corte indicada", { size: 7, color: COLOR.texto3 });
    t(ANCHO - MARGEN - anchoTexto(pie, 7.5), 20, pie, { size: 7.5, color: COLOR.texto3 });
    return [...cab, ...ops].join("\n");
  }

  /** Serializa el documento. */
  finalizar() {
    const n = this.paginas.length;
    const objetos = [];
    const add = (cuerpo) => { objetos.push(cuerpo); return objetos.length; };
    const catalogo = add(null);
    const paginasObj = add(null);
    const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const kids = [];
    this.paginas.forEach((ops, i) => {
      const contenido = zlib.deflateSync(Buffer.from(this._encabezadoYPie(ops, i, n), "latin1"));
      const cont = add({ stream: contenido, dict: `<< /Length ${contenido.length} /Filter /FlateDecode >>` });
      kids.push(add(`<< /Type /Page /Parent ${paginasObj} 0 R /MediaBox [0 0 ${ANCHO} ${ALTO}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${cont} 0 R >>`));
    });
    objetos[catalogo - 1] = `<< /Type /Catalog /Pages ${paginasObj} 0 R >>`;
    objetos[paginasObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${n} >>`;
    const info = add(`<< /Title ${cadenaPdf(this.titulo)} /Producer (ProySocial) /Creator (ProySocial) >>`);
    const partes = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")];
    let pos = partes[0].length;
    const offsets = [];
    objetos.forEach((o, i) => {
      offsets.push(pos);
      const cab = Buffer.from(`${i + 1} 0 obj\n`, "latin1");
      const cuerpo = typeof o === "string" ? Buffer.from(`${o}\nendobj\n`, "latin1") : Buffer.concat([Buffer.from(`${o.dict}\nstream\n`, "latin1"), o.stream, Buffer.from("\nendstream\nendobj\n", "latin1")]);
      partes.push(cab, cuerpo);
      pos += cab.length + cuerpo.length;
    });
    const xref = [`xref\n0 ${objetos.length + 1}\n`, "0000000000 65535 f \n", ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
    partes.push(Buffer.from(`${xref}trailer\n<< /Size ${objetos.length + 1} /Root ${catalogo} 0 R /Info ${info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`, "latin1"));
    return Buffer.concat(partes);
  }
}
