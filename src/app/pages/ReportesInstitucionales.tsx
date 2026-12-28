// Fase 7 · Reportes institucionales: institución → escuela → programa → docente, y seguimiento semanal.
// Todo sale de GET /admin/informes y /admin/informes/semanal (una solicitud por vista); el reporte individual reutiliza el panel de la
// fase 6 en modo de consulta (GET /admin/docentes/:id/desempeno). La interfaz NO calcula indicadores. Los filtros viven en la URL, así que
// abrir un docente y volver conserva el contexto; el servidor vuelve a validarlos y a recortarlos al alcance del usuario.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { API_BASE, apiFetch as fetch } from "../config/api";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { puedeHacer } from "../config/permisosUi";
import { notify } from "../lib/notify";
import { etiquetaSemestre, leerSemestres, semestresAutorizados, type SemestreDetalle } from "../lib/semestreConsulta";
import {
  cantidad, celdaAcumulado, escribirFiltrosUrl, leerFiltrosUrl, nivelExportacion, num, parametrosApi, pct, pp, semaforoDe, textoCumplimiento,
  textoVerificacion, type FiltrosUrl, type FilaDocente, type MetaConsolidada, type Nivel, type Reporte, type Semanal,
} from "../lib/reportes";
import type { Desempeno } from "../lib/desempeno";
import { ApiladaH } from "../components/b2/charts-b2";
import { DataTable, ErrorCarga, type Col } from "../components/b2/admin-ui";
import { Anillo, DesempenoDocente, GraficoEvolucion } from "../components/b2/DesempenoDocente";
import { IChevL, IChevR, IColumnas, IInfo } from "../components/b2/icons";
import "../components/b2/b2-informes.css";

function Esqueleto({ filas = 5 }: { filas?: number }) {
  return <div className="b2-skel-w" aria-hidden="true">{Array.from({ length: filas }, (_, i) => <span key={i} className="b2-skel" style={{ width: `${90 - i * 8}%` }} />)}</div>;
}

function Sem({ ind }: { ind: Parameters<typeof semaforoDe>[0] }) {
  const s = semaforoDe(ind);
  return <span className="b2-inf-sem" data-tono={s.tono}><i aria-hidden="true" />{s.texto}</span>;
}

function Kpi({ k, v, sub, tono, testid }: { k: string; v: ReactNode; sub?: ReactNode; tono?: "alerta" | "aviso" | "ok"; testid?: string }) {
  return (
    <div className="b2-inf-kpi" data-tono={tono} data-testid={testid}>
      <span className="b2-inf-kpi-k">{k}</span>
      <b className="b2-inf-kpi-v">{v}</b>
      {sub && <small>{sub}</small>}
    </div>
  );
}

/* ───────── descarga de exportaciones (con la sesión; el servidor aplica alcance y filtros) ───────── */
async function descargar(url: string, setOcupado: (v: string | null) => void, formato: string) {
  setOcupado(formato);
  try {
    const r = await fetch(url);
    if (!r.ok) {
      const j = await r.json().catch(() => null);
      throw new Error(j?.error ?? `Error ${r.status}`);
    }
    const blob = await r.blob();
    const nombre = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") ?? "")?.[1] ?? `reporte.${formato}`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    notify.success(`Reporte descargado: ${nombre}`);
  } catch (e) {
    notify.error(`No se pudo exportar el reporte. ${e instanceof Error ? e.message : ""}`.trim());
  } finally {
    setOcupado(null);
  }
}

/* ───────── comparativo (escuelas o programas): filas que llevan al siguiente nivel ───────── */
function Comparativo({ titulo, filas, onAbrir, testid }: { titulo: string; filas: Nivel[]; onAbrir?: (n: Nivel) => void; testid: string }) {
  const id = useId();
  if (!filas.length) return null;
  return (
    <section className="b2-card b2-inf-sec" aria-labelledby={id} data-testid={testid}>
      <div className="b2-card-h"><h2 id={id}>{titulo}</h2><span className="b2-inf-sub">Consolidado ponderado · selecciona una fila para ver su detalle</span></div>
      <ul className="b2-inf-cmp">
        {filas.map((n) => {
          const i = n.indicadores;
          const ancho = i.aplicabilidad === "aplica" && i.cumplimiento_pct != null ? Math.max(0, Math.min(100, i.cumplimiento_pct)) : 0;
          const cuerpo = (
            <>
              <span className="b2-inf-cmp-n"><b>{n.nombre}</b><small>{n.docentes_con_grupo} {n.docentes_con_grupo === 1 ? "docente" : "docentes"}{n.programas?.length ? ` · ${n.programas.length} ${n.programas.length === 1 ? "programa" : "programas"}` : ""}</small></span>
              <span className="b2-inf-cmp-bar" aria-hidden="true"><span data-tono={semaforoDe(i).tono} style={{ width: `${ancho}%` }} /></span>
              <span className="b2-inf-cmp-m">
                <span><small>Cumplimiento</small><b>{textoCumplimiento(i)}</b></span>
                <span><small>Real</small><b>{pct(i.avance_real_pct)}</b></span>
                <span><small>Esperado</small><b>{pct(i.avance_esperado_pct)}</b></span>
                <span><small>Brecha</small><b data-signo={i.brecha_pp != null && i.brecha_pp < 0 ? "neg" : undefined}>{pp(i.brecha_pp)}</b></span>
                <span><small>Vencidos</small><b>{i.vencidos}</b></span>
                <span><small>Observados</small><b>{i.observados}</b></span>
                <span><small>En revisión</small><b>{i.en_revision}</b></span>
              </span>
              <Sem ind={i} />
            </>
          );
          return (
            <li key={n.id ?? "sin"}>
              {onAbrir && n.id != null ? (
                <button type="button" className="b2-inf-cmp-i" onClick={() => onAbrir(n)} aria-label={`Ver ${n.nombre}: cumplimiento ${textoCumplimiento(i)}`}>{cuerpo}<IChevR width={14} height={14} aria-hidden="true" /></button>
              ) : <div className="b2-inf-cmp-i">{cuerpo}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Metas({ metas }: { metas: MetaConsolidada[] }) {
  const id = useId();
  const visibles = metas.filter((m) => m.docentes_con_meta > 0);
  return (
    <section className="b2-card b2-inf-sec" aria-labelledby={id} data-testid="inf-metas">
      <div className="b2-card-h"><h2 id={id}>Metas institucionales</h2><span className="b2-inf-sub">Cada meta en su unidad · no se suman unidades distintas</span></div>
      {visibles.length === 0 ? <p className="b2-inf-vacio">Ningún docente de la selección tiene metas institucionales asignadas.</p> : (
        <ul className="b2-inf-metas">
          {visibles.map((m) => (
            <li key={m.clave} data-testid={`inf-meta-${m.clave}`}>
              <div className="b2-inf-meta-h"><b>{m.nombre}</b><span className="b2-inf-tag" data-v={m.verificacion ?? "ninguna"}>{textoVerificacion(m.verificacion)}</span></div>
              <dl>
                <div><dt>Meta total</dt><dd>{cantidad(m.meta_total, m.unidad)}</dd></div>
                <div><dt>Avance verificable</dt><dd>{m.disponible ? cantidad(m.valor_total, m.unidad) : "Avance no disponible"}</dd></div>
                <div><dt>Pendiente</dt><dd>{m.disponible ? cantidad(m.pendiente_total, m.unidad) : "—"}</dd></div>
                <div><dt>Avance</dt><dd>{m.disponible ? pct(m.porcentaje) : "—"}</dd></div>
              </dl>
              {m.disponible && m.porcentaje != null && <span className="b2-inf-meta-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, m.porcentaje)}%` }} /></span>}
              <small>{m.disponible ? `${m.docentes_meta_cubierta} de ${m.docentes_con_meta} docentes con la meta cubierta.` : m.motivo}</small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function colsDocentes(flujo: boolean): Col<FilaDocente>[] {
  return [
    { id: "n", titulo: "Docente", ancho: "minmax(180px,1.6fr)", orden: "nombre", celda: (r) => <span className="b2-inf-doc"><b>{r.nombre}</b><small>{r.programa?.nombre ?? "Sin programa"}</small></span> },
    { id: "g", titulo: "Grupo", ancho: "minmax(110px,0.9fr)", prioridad: 3, celda: (r) => r.grupo?.nombre ?? "—" },
    { id: "c", titulo: "Cumplimiento", ancho: "112px", num: true, orden: "cumplimiento", celda: (r) => textoCumplimiento(r.indicadores) },
    { id: "s", titulo: "Semáforo", ancho: "110px", celda: (r) => <Sem ind={r.indicadores} /> },
    { id: "r", titulo: "Real", ancho: "72px", num: true, prioridad: 2, celda: (r) => pct(r.indicadores.avance_real_pct) },
    { id: "e", titulo: "Esperado", ancho: "84px", num: true, prioridad: 2, celda: (r) => pct(r.indicadores.avance_esperado_pct) },
    { id: "b", titulo: "Brecha", ancho: "90px", num: true, orden: "brecha", celda: (r) => <span data-signo={r.indicadores.brecha_pp != null && r.indicadores.brecha_pp < 0 ? "neg" : undefined} className="b2-inf-pp">{pp(r.indicadores.brecha_pp)}</span> },
    { id: "p", titulo: "Pendientes", ancho: "150px", orden: "pendientes", prioridad: 2, celda: (r) => <span className="b2-inf-pend">{r.indicadores.vencidos} venc. · {r.indicadores.observados} obs. · {r.indicadores.en_revision} rev.</span> },
    ...(flujo ? [{ id: "pre", titulo: "Preliminar / definitiva", ancho: "130px", num: true, prioridad: 3 as const, celda: (r: FilaDocente) => `${r.revision?.pendientes_revision_preliminar ?? 0} / ${r.revision?.pendientes_revision_definitiva ?? 0}` }] : []),
  ];
}

/* ───────── vista consolidada ───────── */
function VistaConsolidada({ d, f, ir }: { d: Reporte; f: FiltrosUrl; ir: (cambios: Partial<FiltrosUrl>) => void }) {
  const r = d.resumen;
  const i = r.indicadores;
  const s = semaforoDe(i);
  const aplica = i.aplicabilidad === "aplica";
  const dist = Object.fromEntries(r.distribucion_semaforo.map((x) => [x.semaforo, x.docentes]));
  const cols = useMemo(() => colsDocentes(d.contexto.flujo_preaprobacion), [d.contexto.flujo_preaprobacion]);
  const nivelTxt = d.nivel === "programa" ? "del programa" : d.nivel === "escuela" ? "de la escuela" : d.alcance_usuario === "asignados" ? "de tus docentes asignados" : "institucional";
  return (
    <>
      <section className="b2-card b2-inf-hero" aria-label={`Resumen ${nivelTxt}`} data-testid="inf-resumen">
        <div className="b2-inf-hero-a">
          <Anillo
            valor={aplica ? i.cumplimiento_pct : null}
            tono={s.tono}
            texto={textoCumplimiento(i)}
            sub={aplica ? `${i.exigibles_aprobados} de ${i.exigibles} exigibles aprobados` : "Sin entregables exigibles a la fecha de corte"}
          />
          <div className="b2-inf-hero-t">
            <span className="b2-inf-kpi-k">Cumplimiento {nivelTxt}</span>
            <span className="b2-inf-sem" data-tono={s.tono} data-testid="inf-semaforo"><i aria-hidden="true" />{s.texto}</span>
            <p>{aplica ? <><b>{i.exigibles_aprobados}</b> de <b>{i.exigibles}</b> entregables exigibles aprobados a la fecha de corte.</> : i.aplicabilidad === "sin_entregables" ? "No hay entregables programados en la selección." : "Todavía no hay entregables exigibles: el cumplimiento no se mide. No es un incumplimiento."}</p>
            <small>Consolidado ponderado: suma de aprobados ÷ suma de exigibles de todos los docentes.</small>
          </div>
        </div>
        <div className="b2-inf-kpis">
          <Kpi k="Avance real" v={pct(i.avance_real_pct)} sub={`${i.aprobados} de ${i.programados} aprobados`} testid="inf-real" />
          <Kpi k="Avance esperado" v={pct(i.avance_esperado_pct)} sub={`${i.exigibles} exigibles al corte`} testid="inf-esperado" />
          <Kpi k="Brecha" v={pp(i.brecha_pp)} sub={i.brecha_pp == null ? "Sin datos" : i.brecha_pp < 0 ? "por debajo de lo esperado" : "al día o por encima"} tono={i.brecha_pp != null && i.brecha_pp < 0 ? "alerta" : undefined} testid="inf-brecha" />
          <Kpi k="Docentes" v={num(r.docentes_con_grupo)} sub={`con grupo · ${r.docentes_sin_grupo} activos sin grupo`} testid="inf-docentes" />
          <Kpi k="Vencidos" v={num(i.vencidos)} tono={i.vencidos ? "alerta" : undefined} sub="requieren acción del docente" />
          <Kpi k="Observados" v={num(i.observados)} tono={i.observados ? "aviso" : undefined} sub="devueltos para corrección" />
          <Kpi k="Pendientes de revisión" v={num(i.en_revision)} sub="dependen de la revisión institucional" />
          <Kpi k="Programados" v={num(i.programados)} sub={`${r.escuelas_incluidas} ${r.escuelas_incluidas === 1 ? "escuela" : "escuelas"} · ${r.programas_incluidos} ${r.programas_incluidos === 1 ? "programa" : "programas"}`} />
          {r.revision && <>
            <Kpi k="Revisión preliminar" v={num(r.revision.pendientes_revision_preliminar)} sub="pendientes del pasante" testid="inf-preliminar" />
            <Kpi k="Decisión definitiva" v={num(r.revision.pendientes_revision_definitiva)} sub="preaprobados" testid="inf-definitiva" />
          </>}
        </div>
      </section>

      {d.alertas.length > 0 && (
        <ul className="b2-inf-alertas" aria-label="Alertas operativas" data-testid="inf-alertas">
          {d.alertas.map((a) => <li key={a.id} data-tono={a.tono}><i aria-hidden="true">{a.tono === "info" ? "i" : "!"}</i><span>{a.texto}<small>{a.responsable === "revision" ? "Depende de la revisión institucional" : "Depende del docente"}</small></span></li>)}
        </ul>
      )}

      {d.nivel === "institucional" && <Comparativo titulo="Comparativo de escuelas" filas={d.escuelas} testid="inf-escuelas" onAbrir={(n) => ir({ escuela: String(n.id), programa: "", docente: "" })} />}
      {d.nivel === "institucional" && d.escuelas.some((e) => e.id == null) && (
        <p className="b2-inf-nota"><IInfo width={13} height={13} /> «Sin escuela asignada» agrupa a los docentes cuyo programa no tiene escuela en el catálogo.</p>
      )}
      {(d.nivel === "escuela" || (d.nivel === "institucional" && d.escuelas.length <= 1)) && <Comparativo titulo="Comparativo de programas" filas={d.programas} testid="inf-programas" onAbrir={(n) => ir({ programa: String(n.id), docente: "" })} />}

      <div className="b2-inf-dos">
        <div className="b2-card b2-inf-sec">
          <GraficoEvolucion
            evolucion={d.evolucion}
            meses={d.calendario.meses}
            semanaActual={d.contexto.semana_academica}
            pregunta="¿Cómo evoluciona el avance acumulado?"
            nota="Avance real (aprobados) frente al esperado, por semana o mes del calendario académico. Consolidado de la selección."
          />
        </div>
        <section className="b2-card b2-inf-sec" aria-label="Distribución" data-testid="inf-distribucion">
          <h3 className="b2-inf-h3">Distribución del cumplimiento por docente</h3>
          <ApiladaH etiqueta="Docentes por semáforo" segmentos={[
            { s: "apr", label: "En regla", valor: dist.verde ?? 0 },
            { s: "pen", label: "En riesgo", valor: dist.amarillo ?? 0 },
            { s: "ven", label: "Crítico", valor: dist.rojo ?? 0 },
            { s: "sin", label: "No aplica", valor: dist.no_aplica ?? 0 },
          ]} />
          <h3 className="b2-inf-h3">Estado de los entregables</h3>
          <ApiladaH etiqueta="Entregables programados" total={i.programados} segmentos={[
            { s: "apr", label: "Aprobados", valor: i.aprobados },
            { s: "rep", label: "En revisión", valor: i.en_revision },
            { s: "pen", label: "Pendientes (sin vencer)", valor: i.pendientes },
            { s: "ven", label: "Vencidos", valor: i.vencidos },
          ]} />
          <p className="b2-inf-nota">La barra reparte los entregables programados sin duplicados. Los observados están dentro de «pendientes» o «vencidos».</p>
        </section>
      </div>

      <Metas metas={d.metas} />

      <section className="b2-card b2-inf-sec" aria-label="Docentes" data-testid="inf-docentes-tabla">
        <div className="b2-card-h"><h2>Docentes <span className="b2-inf-n">{d.docentes.length}</span></h2><span className="b2-inf-sub">Selecciona un docente para ver su reporte individual</span></div>
        <DataTable<FilaDocente>
          etiqueta="Docentes de la selección"
          cols={cols}
          rows={d.docentes}
          getKey={(x) => x.id}
          selId={null}
          onSelect={(x) => x && ir({ docente: String(x.id) })}
          cargando={false}
          vacio={f.q ? "Ningún docente coincide con la búsqueda." : "No hay docentes con grupo asignado en la selección."}
          orden={{ clave: f.orden, dir: f.dir }}
          onOrden={(clave) => ir({ orden: clave as FiltrosUrl["orden"], dir: f.orden === clave && f.dir === "asc" ? "desc" : "asc" })}
          filaMovil={(x) => ({
            titulo: x.nombre,
            lineas: [`${x.programa?.nombre ?? "Sin programa"} · ${x.grupo?.nombre ?? "—"}`, `Real ${pct(x.indicadores.avance_real_pct)} · esperado ${pct(x.indicadores.avance_esperado_pct)} · brecha ${pp(x.indicadores.brecha_pp)}`, `${x.indicadores.vencidos} vencidos · ${x.indicadores.observados} observados · ${x.indicadores.en_revision} en revisión`],
            lado: <span className="b2-inf-lado"><b>{textoCumplimiento(x.indicadores)}</b><Sem ind={x.indicadores} /></span>,
          })}
        />
        {d.docentes_sin_grupo.length > 0 && (
          <details className="b2-inf-det" data-testid="inf-sin-grupo">
            <summary>{d.docentes_sin_grupo.length} {d.docentes_sin_grupo.length === 1 ? "docente activo" : "docentes activos"} sin grupo asignado en el semestre</summary>
            <ul>{d.docentes_sin_grupo.map((x) => <li key={x.id}>{x.nombre} <small>{x.programa?.nombre ?? "Sin programa"}</small></li>)}</ul>
          </details>
        )}
      </section>
    </>
  );
}

/* ───────── seguimiento semanal ───────── */
type FilaSemanal = Semanal["docentes"][number];
function VistaSemanal({ d, ir }: { d: Semanal; ir: (cambios: Partial<FiltrosUrl>) => void }) {
  const c = d.consolidado;
  const cols: Col<FilaSemanal>[] = [
    { id: "n", titulo: "Docente", ancho: "minmax(170px,1.5fr)", celda: (r) => <span className="b2-inf-doc"><b>{r.nombre}</b><small>{r.programa?.nombre ?? "Sin programa"}</small></span> },
    { id: "r", titulo: "Real acum.", ancho: "96px", num: true, celda: (r) => celdaAcumulado(r.acumulado, "avance_real_pct") },
    { id: "e", titulo: "Esperado acum.", ancho: "110px", num: true, prioridad: 2, celda: (r) => celdaAcumulado(r.acumulado, "avance_esperado_pct") },
    { id: "c", titulo: "Cumplimiento", ancho: "110px", num: true, celda: (r) => celdaAcumulado(r.acumulado, "cumplimiento_pct") },
    { id: "b", titulo: "Brecha", ancho: "86px", num: true, prioridad: 2, celda: (r) => celdaAcumulado(r.acumulado, "brecha_pp") },
    { id: "v", titulo: "Var. real", ancho: "86px", num: true, prioridad: 2, celda: (r) => (r.variacion.disponible ? pp(r.variacion.real_pp) : "No verificable") },
    { id: "a", titulo: "Aprob. semana", ancho: "104px", num: true, celda: (r) => (r.movimiento?.aprobados == null ? "No reconstruible" : r.movimiento.aprobados) },
    { id: "p", titulo: "Report. semana", ancho: "110px", num: true, prioridad: 3, celda: (r) => r.movimiento?.reportados_primer_envio ?? "—" },
    { id: "h", titulo: "Hoy: obs. · rev. · acción", ancho: "160px", prioridad: 3, celda: (r) => `${r.estado_actual.observados} · ${r.estado_actual.pendientes_revision} · ${r.estado_actual.pendientes_accion_docente}` },
  ];
  return (
    <>
      <section className="b2-card b2-inf-sec" aria-label="Semana consultada" data-testid="inf-semanal-resumen">
        <div className="b2-card-h"><h2>Semana {d.semana} <span className="b2-inf-sub">{c.desde} a {c.hasta}{c.parcial ? " · parcial" : ""}{c.en_curso ? " · en curso (corte hoy)" : ""}</span></h2></div>
        <div className="b2-inf-sem-g">
          <div>
            <h3 className="b2-inf-h3">Acumulado al corte</h3>
            <div className="b2-inf-kpis b2-inf-kpis-3">
              <Kpi k="Avance real" v={celdaAcumulado(c.acumulado, "avance_real_pct")} />
              <Kpi k="Avance esperado" v={celdaAcumulado(c.acumulado, "avance_esperado_pct")} />
              <Kpi k="Cumplimiento" v={celdaAcumulado(c.acumulado, "cumplimiento_pct")} />
              <Kpi k="Brecha" v={celdaAcumulado(c.acumulado, "brecha_pp")} tono={c.acumulado?.brecha_pp != null && c.acumulado.brecha_pp < 0 ? "alerta" : undefined} />
              <Kpi k="Variación del real" v={c.variacion.disponible ? pp(c.variacion.real_pp) : "No verificable"} sub={c.variacion.disponible ? "frente a la semana anterior" : c.variacion.motivo} testid="inf-variacion" />
            </div>
          </div>
          <div>
            <h3 className="b2-inf-h3">Movimiento de la semana</h3>
            <div className="b2-inf-kpis b2-inf-kpis-3">
              <Kpi k="Aprobados en la semana" v={c.movimiento?.aprobados == null ? "No reconstruible" : num(c.movimiento.aprobados)} sub={c.movimiento?.fiable === false ? "una reapertura o una aprobación sin fecha impide reconstruirlo" : undefined} testid="inf-aprobados-semana" />
              <Kpi k="Reportados en la semana" v={num(c.movimiento?.reportados_primer_envio)} sub="primer envío dentro de la semana" />
              <Kpi k="Programados en la semana" v={num(c.movimiento?.programados_semana)} />
            </div>
            <h3 className="b2-inf-h3">Estado al día de hoy</h3>
            <div className="b2-inf-kpis b2-inf-kpis-3">
              <Kpi k="Observados" v={num(c.estado_actual.observados)} />
              <Kpi k="Pendientes de revisión" v={num(c.estado_actual.pendientes_revision)} />
              <Kpi k="Pendientes de acción" v={num(c.estado_actual.pendientes_accion_docente)} sub="del docente" />
            </div>
          </div>
        </div>
        <p className="b2-inf-nota"><IInfo width={13} height={13} /> {d.definiciones.movimiento} {d.definiciones.estado_actual}</p>
      </section>
      <section className="b2-card b2-inf-sec" aria-label="Docentes de la semana" data-testid="inf-semanal-docentes">
        <div className="b2-card-h"><h2>Docentes <span className="b2-inf-n">{d.docentes.length}</span></h2></div>
        <DataTable<FilaSemanal>
          etiqueta="Seguimiento semanal por docente"
          cols={cols}
          rows={d.docentes}
          getKey={(x) => x.id}
          selId={null}
          onSelect={(x) => x && ir({ docente: String(x.id) })}
          cargando={false}
          vacio="No hay docentes con grupo asignado en la selección."
          filaMovil={(x) => ({
            titulo: x.nombre,
            lineas: [`Real ${celdaAcumulado(x.acumulado, "avance_real_pct")} · esperado ${celdaAcumulado(x.acumulado, "avance_esperado_pct")}`, `Semana: ${x.movimiento?.aprobados ?? "No reconstruible"} aprobados · ${x.movimiento?.reportados_primer_envio ?? 0} reportados`],
            lado: <b>{celdaAcumulado(x.acumulado, "cumplimiento_pct")}</b>,
          })}
        />
      </section>
    </>
  );
}

/* ───────── pantalla ───────── */
export default function ReportesInstitucionales() {
  const user = useCurrentUser();
  const historico = puedeHacer(user, "consultarHistorico");
  const [sp, setSp] = useSearchParams();
  const f = useMemo(() => leerFiltrosUrl(sp), [sp]);
  const [semestres, setSemestres] = useState<string[]>([]);
  const [detalleSem, setDetalleSem] = useState<Map<string, SemestreDetalle>>(new Map());
  const [rep, setRep] = useState<Reporte | null>(null);
  const [sem, setSem] = useState<Semanal | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reintento, setReintento] = useState(0);
  const [exportando, setExportando] = useState<string | null>(null);
  const [docente, setDocente] = useState<Desempeno | null>(null);
  const [busqueda, setBusqueda] = useState(f.q);
  const solicitud = useRef(0);

  const ir = useCallback((cambios: Partial<FiltrosUrl>) => {
    setSp(escribirFiltrosUrl({ ...leerFiltrosUrl(sp), ...cambios }));
  }, [sp, setSp]);

  useEffect(() => { setBusqueda(f.q); }, [f.q]);
  useEffect(() => {
    const t = setTimeout(() => { if (busqueda !== f.q) ir({ q: busqueda, docente: "" }); }, 450);
    return () => clearTimeout(t);
  }, [busqueda, f.q, ir]);

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`${API_BASE}/admin/semestres`);
        const { codigos, detalle, activo } = leerSemestres(await r.json());
        setSemestres(semestresAutorizados(codigos, activo, historico));
        setDetalleSem(detalle);
      } catch { setSemestres([]); }
    })();
  }, [historico]);

  // Datos de la vista: se vacían al cambiar cualquier filtro (nunca se muestran cifras de otro semestre o selección) y se descartan
  // las respuestas tardías.
  const claveDatos = parametrosApi({ ...f, docente: "" });
  useEffect(() => {
    if (f.docente) return; // el reporte individual carga sus propios datos (DesempenoDocente)
    const n = ++solicitud.current;
    setCargando(true);
    setError(null);
    setRep(null);
    setSem(null);
    (async () => {
      try {
        const ruta = f.vista === "semanal" ? "/admin/informes/semanal" : "/admin/informes";
        const r = await fetch(`${API_BASE}${ruta}?${claveDatos}`);
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error(j?.error ?? `Error ${r.status}`);
        if (n !== solicitud.current) return;
        if (f.vista === "semanal") setSem(j as Semanal); else setRep(j as Reporte);
      } catch (e) {
        if (n === solicitud.current) setError(e instanceof Error && e.message ? e.message : "No se pudo cargar el reporte.");
      } finally {
        if (n === solicitud.current) setCargando(false);
      }
    })();
  }, [claveDatos, f.vista, f.docente, reintento]);

  const datos = f.vista === "semanal" ? sem : rep;
  const opciones = datos?.opciones;
  const programasOpc = useMemo(() => (opciones?.programas ?? []).filter((p) => !f.escuela || (f.escuela === "sin" ? p.escuela_id == null : String(p.escuela_id) === f.escuela)), [opciones, f.escuela]);
  const nombreEscuela = f.escuela === "sin" ? "Sin escuela asignada" : opciones?.escuelas.find((e) => String(e.id) === f.escuela)?.nombre ?? rep?.seleccion.escuela ?? (f.escuela ? "Escuela" : null);
  const nombrePrograma = opciones?.programas.find((p) => String(p.id) === f.programa)?.nombre ?? rep?.seleccion.programa ?? (f.programa ? "Programa" : null);
  const ctx = datos?.contexto;
  const exp = nivelExportacion(f);
  const urlExport = (formato: "xlsx" | "pdf") => `${API_BASE}/admin/informes/exportar?${parametrosApi(f, { formato, nivel: exp.nivel, ...exp.extra })}`;
  const etiquetaNivel = { institucional: "institucional", escuela: "de la escuela", programa: "del programa", semanal: "semanal", docente: "individual" }[exp.nivel];
  const idTitulo = useId();

  return (
    <div className="b2-scope b2-mxp b2-vista b2-fill">
      <div className="b2-vista-main" data-scroll>
        <section className="b2-ana b2-inf" aria-labelledby={idTitulo} data-testid="reportes-institucionales">
          <header className="b2-mx-top">
            <div>
              <h1 className="b2-mx-t" id={idTitulo}><IColumnas width={18} height={18} aria-hidden="true" />Reportes institucionales</h1>
              <p className="b2-mx-s">Seguimiento por institución, escuela, programa y docente con los indicadores canónicos.</p>
            </div>
            <div className="b2-mx-acc b2-inf-exp" role="group" aria-label={`Exportar reporte ${etiquetaNivel}`}>
              <button type="button" className="b2-btn" disabled={!!exportando || (!f.docente && (cargando || !!error))} onClick={() => void descargar(urlExport("xlsx"), setExportando, "xlsx")} data-testid="exportar-xlsx">{exportando === "xlsx" ? "Generando…" : "Excel"}</button>
              <button type="button" className="b2-btn b2-btn-primary" disabled={!!exportando || (!f.docente && (cargando || !!error))} onClick={() => void descargar(urlExport("pdf"), setExportando, "pdf")} data-testid="exportar-pdf">{exportando === "pdf" ? "Generando…" : "PDF"}</button>
            </div>
          </header>

          {!f.docente && (
            <>
              <div className="b2-seg b2-inf-tabs" role="tablist" aria-label="Tipo de reporte">
                {(["consolidado", "semanal"] as const).map((v) => (
                  <button key={v} type="button" role="tab" aria-selected={f.vista === v} data-on={f.vista === v || undefined} onClick={() => ir({ vista: v, docente: "" })} data-testid={`tab-${v}`}>{v === "consolidado" ? "Consolidado" : "Seguimiento semanal"}</button>
                ))}
              </div>
              <div className="b2-inf-filtros" role="search" aria-label="Filtros del reporte">
                <label><span>Semestre</span>
                  <select className="b2-sel" value={f.semestre} onChange={(e) => ir({ semestre: e.target.value, grupo: "", semana: "", docente: "" })} data-testid="filtro-semestre" disabled={semestres.length <= 1 && !f.semestre}>
                    <option value="">Semestre activo</option>
                    {semestres.filter((c) => !detalleSem.get(c)?.activo).map((c) => <option key={c} value={c}>{etiquetaSemestre(detalleSem.get(c), c)}</option>)}
                  </select>
                </label>
                <label><span>Escuela</span>
                  <select className="b2-sel" value={f.escuela} onChange={(e) => ir({ escuela: e.target.value, programa: "", docente: "" })} data-testid="filtro-escuela">
                    <option value="">Todas</option>
                    {(opciones?.escuelas ?? []).map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}
                    {opciones?.sin_escuela && <option value="sin">Sin escuela asignada</option>}
                  </select>
                </label>
                <label><span>Programa</span>
                  <select className="b2-sel" value={f.programa} onChange={(e) => ir({ programa: e.target.value, docente: "" })} data-testid="filtro-programa">
                    <option value="">Todos</option>
                    {programasOpc.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                  </select>
                </label>
                <label><span>Grupo</span>
                  <select className="b2-sel" value={f.grupo} onChange={(e) => ir({ grupo: e.target.value, docente: "" })} data-testid="filtro-grupo">
                    <option value="">Todos</option>
                    {(opciones?.grupos ?? []).map((g) => <option key={g.id} value={g.id}>{g.nombre}</option>)}
                  </select>
                </label>
                {f.vista === "semanal" && (
                  <label><span>Semana</span>
                    <select className="b2-sel" value={f.semana || String(sem?.semana ?? "")} onChange={(e) => ir({ semana: e.target.value })} data-testid="filtro-semana">
                      {(sem?.semanas_disponibles ?? []).map((s) => <option key={s.numero} value={s.numero}>Semana {s.numero}{s.parcial ? " (parcial)" : ""}</option>)}
                    </select>
                  </label>
                )}
                <label className="b2-inf-buscar"><span>Buscar docente</span>
                  <input className="b2-input" type="search" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Nombre o apellido" data-testid="filtro-buscar" />
                </label>
                <label><span>Ordenar por</span>
                  <select className="b2-sel" value={`${f.orden}:${f.dir}`} onChange={(e) => { const [o, dd] = e.target.value.split(":"); ir({ orden: o as FiltrosUrl["orden"], dir: dd as FiltrosUrl["dir"] }); }} data-testid="filtro-orden">
                    <option value="cumplimiento:asc">Menor cumplimiento</option>
                    <option value="cumplimiento:desc">Mayor cumplimiento</option>
                    <option value="brecha:asc">Mayor atraso (brecha)</option>
                    <option value="pendientes:asc">Más pendientes</option>
                    <option value="nombre:asc">Nombre</option>
                  </select>
                </label>
              </div>
            </>
          )}

          <nav className="b2-inf-migas" aria-label="Nivel del reporte">
            <ol>
              <li><button type="button" onClick={() => ir({ escuela: "", programa: "", docente: "" })} aria-current={!f.escuela && !f.programa && !f.docente ? "page" : undefined}>{datos?.alcance_usuario === "asignados" ? "Mis docentes asignados" : "Institución"}</button></li>
              {f.escuela && <li><button type="button" onClick={() => ir({ programa: "", docente: "" })} aria-current={!f.programa && !f.docente ? "page" : undefined}>{nombreEscuela}</button></li>}
              {f.programa && <li><button type="button" onClick={() => ir({ docente: "" })} aria-current={!f.docente ? "page" : undefined}>{nombrePrograma}</button></li>}
              {f.docente && <li><span aria-current="page">{docente?.docente?.nombre ?? "Docente"}</span></li>}
            </ol>
          </nav>

          {f.docente ? (
            <div className="b2-inf-ind" data-testid="inf-individual">
              <div className="b2-inf-ind-h">
                <button type="button" className="b2-btn" onClick={() => ir({ docente: "" })} data-testid="volver-consolidado"><IChevL width={14} height={14} aria-hidden="true" />Volver al reporte</button>
                {docente?.docente && (
                  <div className="b2-inf-ind-id">
                    <b data-testid="inf-docente-nombre">{docente.docente.nombre}</b>
                    <span>{docente.docente.escuela?.nombre ?? "Sin escuela"} · {docente.docente.programa?.nombre ?? "Sin programa"} · {docente.contexto.grupo?.nombre ?? "Sin grupo en el semestre"}</span>
                    <small>Escuela y programa vigentes (no se versionan). Semestre {docente.contexto.semestre ?? "—"} · corte {docente.contexto.fecha_corte}.</small>
                  </div>
                )}
              </div>
              <DesempenoDocente modo="admin" docenteId={Number(f.docente)} semestre={f.semestre} onDatos={setDocente} />
            </div>
          ) : (
            <>
              {ctx && (
                <p className="b2-inf-ctx" data-testid="inf-contexto">
                  Semestre <b>{ctx.semestre ?? "—"}</b> · corte <b>{ctx.fecha_corte}</b> (hora de Bogotá){ctx.semana_academica ? <> · semana <b>{ctx.semana_academica}</b></> : ctx.estado_semestre === "finalizado" ? " · semestre finalizado" : ""}
                  {datos?.filtros.descripcion.length ? <> · {datos.filtros.descripcion.join(" · ")}</> : null}
                </p>
              )}
              {ctx?.historico && <div className="b2-callout b2-inf-aviso" role="status" data-testid="inf-aviso-historico"><strong>Clasificación vigente en un semestre anterior</strong><p>{ctx.clasificacion.aviso}</p></div>}
              {datos?.alcance_usuario === "asignados" && <p className="b2-inf-nota"><IInfo width={13} height={13} /> Ves únicamente a tus docentes asignados en el semestre activo: los consolidados se calculan solo sobre ellos.</p>}
              {error && <ErrorCarga onReintentar={() => setReintento((x) => x + 1)}>No se pudo cargar el reporte. {error}</ErrorCarga>}
              {cargando && !error && <section className="b2-card b2-inf-sec" aria-busy="true" data-testid="inf-cargando"><Esqueleto filas={6} /></section>}
              {!cargando && !error && rep && f.vista === "consolidado" && <VistaConsolidada d={rep} f={f} ir={ir} />}
              {!cargando && !error && sem && f.vista === "semanal" && <VistaSemanal d={sem} ir={ir} />}
              {!cargando && !error && datos && (
                <details className="b2-inf-det b2-inf-met">
                  <summary>Metodología y limitaciones</summary>
                  <ul>{Object.values((rep?.limitaciones ?? (sem as Semanal | null)?.definiciones) ?? {}).map((t) => <li key={t}>{t}</li>)}</ul>
                </details>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
