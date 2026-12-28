// Fase 6 · «Mi desempeño» y «Mis indicadores y avances» del docente. Todo sale de GET /docente/:id/desempeno (una sola solicitud):
// la interfaz NO calcula indicadores, solo los presenta. Sin datos ficticios de respaldo: si el backend falla, error y reintento.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { API_BASE, apiFetch as fetch } from "../../config/api";
import { ETIQUETAS_INDICADOR, formatoPct, formatoPp } from "../../lib/indicadores";
import {
  cantidad, cruzaDeAnio, etiquetaPunto, etiquetaResponsable, numero, semaforoVisual, textoEstadoMeta, textoTendencia, textoValorMeta, tituloPunto,
  type Desempeno, type Evolucion, type ItemAccion, type ListaAcciones, type Meta,
} from "../../lib/desempeno";
import { ApiladaH, Figura, LineasAcumuladas, type PuntoAcumulado } from "./charts-b2";
import { ErrorCarga, Tag } from "./admin-ui";
import { EstadoDeEntregable } from "./EstadoEntregable";
import { IChevR, IInfo } from "./icons";
import { fechaCorta } from "./matriz-util";
import type { EstadoEntregable } from "../../data/matrizConstants";
import "./b2-desempeno.css";

const fecha = (v: string | null | undefined) => (v ? fechaCorta(v) : "—");
const fechaHora = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Bogota" }) : "—");

function Esqueleto({ filas = 4 }: { filas?: number }) {
  return <div className="b2-skel-w" aria-hidden="true">{Array.from({ length: filas }, (_, i) => <span key={i} className="b2-skel" style={{ width: `${88 - i * 9}%` }} />)}</div>;
}

/* ───────── anillo de cumplimiento (valor del backend; sin exigibles: «No aplica», anillo vacío y neutro) ───────── */
export function Anillo({ valor, tono, texto, sub }: { valor: number | null; tono: string; texto: string; sub: string }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const v = valor == null ? 0 : Math.max(0, Math.min(100, valor));
  return (
    <div className="b2-dsp-ring" data-tono={tono} role="img" aria-label={`${ETIQUETAS_INDICADOR.cumplimiento}: ${texto}. ${sub}`}>
      <svg viewBox="0 0 128 128" width="128" height="128" aria-hidden="true">
        <circle cx="64" cy="64" r={r} className="b2-dsp-ring-bg" />
        {valor != null && <circle cx="64" cy="64" r={r} className="b2-dsp-ring-v" strokeDasharray={`${(c * v) / 100} ${c}`} transform="rotate(-90 64 64)" />}
      </svg>
      <span className="b2-dsp-ring-n">{texto}</span>
    </div>
  );
}

/* ───────── barra horizontal de un valor en % (avance real / esperado) ───────── */
function BarraPct({ etiqueta, valor, serie, sub }: { etiqueta: string; valor: number | null; serie: "real" | "esp"; sub?: ReactNode }) {
  return (
    <div className="b2-dsp-bar">
      <div className="b2-dsp-bar-h"><span>{etiqueta}</span><b>{formatoPct(valor)}</b></div>
      <span className="b2-dsp-bar-t" aria-hidden="true"><span data-s={serie} style={{ width: `${valor == null ? 0 : Math.max(0, Math.min(100, valor))}%` }} /></span>
      {sub && <small>{sub}</small>}
    </div>
  );
}

const ICONO_TONO: Record<string, string> = { alerta: "!", aviso: "↓", ok: "✓", info: "i" };

function ListaAccion({ titulo, lista, vacio, onIr }: { titulo: string; lista: ListaAcciones | undefined; vacio: string; onIr: (e: string) => void }) {
  if (!lista) return null;
  return (
    <div className="b2-dsp-acc-g">
      <h4>{titulo} <span className="b2-dsp-n">{lista.total}</span></h4>
      {lista.total === 0 ? <p className="b2-dsp-vacio">{vacio}</p> : (
        <ul className="b2-dsp-acc-l">
          {lista.items.map((i) => (
            <li key={`${i.plantilla_id}-${i.entregable_id ?? "p"}`}>
              {i.enlace ? (
                <button type="button" className="b2-dsp-acc-i" onClick={() => onIr(i.enlace!)}>
                  <ItemAccionCuerpo i={i} />
                  {i.accion && <span className="b2-btn b2-btn-sm">{i.accion}<IChevR width={12} height={12} /></span>}
                </button>
              ) : <div className="b2-dsp-acc-i"><ItemAccionCuerpo i={i} /></div>}
            </li>
          ))}
          {lista.total > lista.items.length && <li className="b2-dsp-mas">y {lista.total - lista.items.length} más en tu matriz</li>}
        </ul>
      )}
    </div>
  );
}

function ItemAccionCuerpo({ i }: { i: ItemAccion }) {
  return (
    <span className="b2-dsp-acc-t">
      <span className="b2-tt" title={i.entregable}>{i.entregable}</span>
      {i.comentario_revision && <span className="b2-sub b2-sub-obs">Observación: {i.comentario_revision}</span>}
      <span className="b2-sub">{i.fecha_fin ? `Límite ${fecha(i.fecha_fin)}` : "Sin fecha programada"}{i.semana ? ` · semana ${i.semana}` : ""}{i.iniciativa ? ` · ${i.iniciativa}` : ""}</span>
      <EstadoDeEntregable estado={i.estado as EstadoEntregable | null} vencido={i.vencido} preaprobado={i.preaprobado || undefined} />
    </span>
  );
}

/* ───────── evolución (semanal / mensual) con calidad del histórico ───────── */
export function GraficoEvolucion({ evolucion, meses, semanaActual, pregunta, nota }: { evolucion: Evolucion; meses: { anio: number }[]; semanaActual: number | null; pregunta: string; nota?: ReactNode }) {
  const [vista, setVista] = useState<"semanal" | "mensual">("semanal");
  const cruza = cruzaDeAnio(meses);
  const serie = vista === "semanal" ? evolucion.semanal : evolucion.mensual;
  const puntos: PuntoAcumulado[] = serie.map((p, i) => ({
    semana: p.semana ?? i + 1, corte: p.corte, futuro: p.futuro, real_pct: p.real_pct, esperado_pct: p.esperado_pct, brecha_pp: p.brecha_pp,
    fiable: p.fiable, etiqueta: etiquetaPunto(p, cruza), titulo: tituloPunto(p),
  }));
  const iMes = serie.findIndex((p) => p.estado === "actual");
  const corte = vista === "semanal" ? semanaActual : iMes >= 0 ? iMes + 1 : null;
  const noFiables = serie.filter((p) => p.fiable === false).length;
  const vacio = evolucion.calidad === "no_disponible" ? (evolucion.motivo ?? "Histórico no disponible.") : undefined;
  return (
    <Figura
      pregunta={pregunta}
      nota={nota}
      leyenda={[{ s: "apr", label: "Avance real acumulado (aprobados)" }, { s: "esp", label: "Avance esperado acumulado" }]}
      acciones={
        <div className="b2-seg" role="group" aria-label="Periodo de la gráfica">
          {(["semanal", "mensual"] as const).map((v) => <button key={v} type="button" aria-pressed={vista === v} data-on={vista === v || undefined} onClick={() => setVista(v)}>{v === "semanal" ? "Semanal" : "Mensual"}</button>)}
        </div>
      }
      vacio={vacio}
      tabla={{
        cabeceras: [vista === "semanal" ? "Semana" : "Mes", "Corte", "Real", "Esperado", "Brecha"],
        filas: serie.map((p) => [tituloPunto(p), p.corte, p.futuro ? "Futuro" : p.fiable === false ? "No reconstruible" : formatoPct(p.real_pct), formatoPct(p.esperado_pct), p.fiable === false ? "—" : formatoPp(p.brecha_pp)]),
      }}
    >
      <LineasAcumuladas puntos={puntos} semanaCorte={corte} etiqueta={`${pregunta} (${vista})`} />
      <p className="b2-dsp-nota">
        {evolucion.calidad === "parcial" && <><IInfo width={13} height={13} /> {noFiables} {noFiables === 1 ? "corte no es reconstruible" : "cortes no son reconstruibles"} con certeza y se dejan en blanco (círculo punteado). {evolucion.motivo}</>}
        {evolucion.calidad === "completa" && "Cada corte usa las fechas reales de aprobación. Los periodos futuros no se miden ni cuentan como incumplimiento."}
        {serie.some((p) => p.parcial) && " Los periodos marcados «parcial» no están completos dentro del semestre."}
      </p>
    </Figura>
  );
}

/* ───────── detalle de una meta: trazabilidad con las relaciones existentes ───────── */
function DetalleMeta({ m, d, onIr }: { m: Meta; d: Desempeno; onIr: (e: string) => void }) {
  const li = m.linea_entregables.indicadores;
  const est = textoEstadoMeta(m);
  const Fila = ({ k, v }: { k: string; v: ReactNode }) => <div><dt>{k}</dt><dd>{v}</dd></div>;
  return (
    <div className="b2-dsp-det" id={`meta-det-${m.clave}`} data-testid={`meta-detalle-${m.clave}`}>
      <div className="b2-dsp-det-h">
        <h4>{m.nombre}</h4>
        <Tag tono={est.tono}>{est.texto}</Tag>
      </div>
      <dl className="b2-dsp-dl">
        <Fila k="Meta asignada" v={m.asignada ? cantidad(m.meta, m.unidad) : "Sin meta"} />
        <Fila k="Avance verificable" v={textoValorMeta(m)} />
        <Fila k="Pendiente" v={cantidad(m.pendiente, m.unidad)} />
        <Fila k="Porcentaje de avance" v={formatoPct(m.porcentaje_avance)} />
        <Fila k="Esperado a la fecha" v={m.avance.esperado?.disponible ? cantidad(m.avance.esperado.valor, m.unidad) : "No disponible"} />
        <Fila k="Brecha frente al esperado" v={m.brecha_frente_esperado == null ? "—" : `${m.brecha_frente_esperado > 0 ? "+" : m.brecha_frente_esperado < 0 ? "−" : ""}${cantidad(Math.abs(m.brecha_frente_esperado), m.unidad)}`} />
        <Fila k="Semáforo" v="No aplica" />
        <Fila k="Última actualización" v={fechaHora(m.actualizado_en)} />
      </dl>
      <p className="b2-dsp-fuente"><IInfo width={13} height={13} /> {m.avance.disponible ? m.avance.fuente : m.avance.motivo}{!m.avance.esperado?.disponible && m.avance.esperado?.motivo ? ` Esperado: ${m.avance.esperado.motivo}` : ""} {m.semaforo.motivo}</p>
      {m.avance.complemento && (
        <p className="b2-dsp-fuente">Convenios registrados sin clasificar: <b>{m.avance.complemento.convenios_registrados_sin_clasificar}</b> · vinculados a entregables de esta línea: <b>{m.avance.complemento.convenios_vinculados_a_entregables_de_la_linea}</b></p>
      )}

      <h5>{m.linea_entregables.descripcion}</h5>
      <div className="b2-dsp-mini">
        <div><span>{ETIQUETAS_INDICADOR.cumplimiento}</span><b>{li.aplicabilidad === "aplica" ? formatoPct(li.cumplimiento_pct) : li.aplicabilidad === "sin_entregables" ? "Sin entregables" : "No aplica"}</b></div>
        <div><span>{ETIQUETAS_INDICADOR.avance_real}</span><b>{formatoPct(li.avance_real_pct)}</b></div>
        <div><span>{ETIQUETAS_INDICADOR.avance_esperado}</span><b>{formatoPct(li.avance_esperado_pct)}</b></div>
        <div><span>Evidencias presentadas</span><b>{m.linea_entregables.evidencias.presentadas}</b></div>
        <div><span>Aprobadas</span><b>{m.linea_entregables.evidencias.aprobadas}</b></div>
        <div><span>En revisión</span><b>{m.linea_entregables.evidencias.pendientes_revision}</b></div>
        <div><span>Observadas</span><b>{m.linea_entregables.evidencias.observadas}</b></div>
      </div>
      {m.linea_entregables.evolucion && li.programados > 0 && (
        <GraficoEvolucion evolucion={m.linea_entregables.evolucion} meses={d.calendario.meses} semanaActual={d.contexto.semana_academica} pregunta={`¿Cómo avanza la línea «${m.nombre}»?`} />
      )}

      {m.detalle.iniciativas.length > 0 || m.clave !== "horas" ? (
        <>
          <h5>Iniciativas asociadas</h5>
          {m.detalle.iniciativas.length === 0 ? <p className="b2-dsp-vacio">No hay iniciativas de este tipo registradas con actividad en el semestre.</p> : (
            <ul className="b2-dsp-ini">{m.detalle.iniciativas.map((p) => <li key={p.id}><b>{p.titulo}</b><span>{p.rol} · {p.estado?.replaceAll("_", " ")} · {p.vinculo === "registrada" ? "registrada" : p.vinculo === "registrada_y_reportada" ? "registrada y con entregables reportados" : "con entregables reportados en esta línea"}</span></li>)}</ul>
          )}
        </>
      ) : null}
      <div className="b2-dsp-det-cols">
        <div>
          <h5>Próximos vencimientos</h5>
          {m.detalle.proximos_vencimientos.length === 0 ? <p className="b2-dsp-vacio">Sin vencimientos próximos en esta línea.</p> : (
            <ul className="b2-dsp-acc-l">{m.detalle.proximos_vencimientos.map((i) => <li key={i.plantilla_id}>{i.enlace ? <button type="button" className="b2-dsp-acc-i" onClick={() => onIr(i.enlace!)}><ItemAccionCuerpo i={i} /></button> : <div className="b2-dsp-acc-i"><ItemAccionCuerpo i={i} /></div>}</li>)}</ul>
          )}
        </div>
        <div>
          <h5>Observaciones recibidas</h5>
          {m.detalle.observaciones.length === 0 ? <p className="b2-dsp-vacio">Sin observaciones en esta línea.</p> : (
            <ul className="b2-dsp-acc-l">{m.detalle.observaciones.map((i) => <li key={i.plantilla_id}>{i.enlace ? <button type="button" className="b2-dsp-acc-i" onClick={() => onIr(i.enlace!)}><ItemAccionCuerpo i={i} /></button> : <div className="b2-dsp-acc-i"><ItemAccionCuerpo i={i} /></div>}</li>)}</ul>
          )}
        </div>
      </div>
      <p className="b2-dsp-fuente">Acciones pendientes en la línea: <b>{m.detalle.acciones_pendientes.por_enviar}</b> por enviar · <b>{m.detalle.acciones_pendientes.observados}</b> por corregir · <b>{m.detalle.acciones_pendientes.vencidos}</b> vencidos</p>
      {m.detalle.entregables && m.detalle.entregables.length > 0 && (
        <details className="b2-dsp-ents">
          <summary>Ver los {m.detalle.entregables.length} entregables relacionados</summary>
          <ul className="b2-dsp-acc-l">{m.detalle.entregables.map((i) => <li key={i.plantilla_id}>{i.enlace ? <button type="button" className="b2-dsp-acc-i" onClick={() => onIr(i.enlace!)}><ItemAccionCuerpo i={i} /></button> : <div className="b2-dsp-acc-i"><ItemAccionCuerpo i={i} /></div>}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

/* ───────── «Mis indicadores y avances» ───────── */
function MisMetas({ d, onIr, admin = false }: { d: Desempeno; onIr: (e: string) => void; admin?: boolean }) {
  const [abierta, setAbierta] = useState<string | null>(null);
  const id = useId();
  const metas = d.metas;
  const asignadas = metas.items.filter((m) => m.asignada);
  const sinAsignar = metas.items.filter((m) => !m.asignada);
  useEffect(() => { setAbierta(null); }, [d.contexto.semestre]);
  return (
    <section className="b2-card b2-dsp b2-dsp-metas" aria-labelledby={id} data-testid="mis-indicadores">
      <div className="b2-card-h">
        <h2 id={id}>{admin ? "Indicadores y avances del docente" : "Mis indicadores y avances"}</h2>
        {metas.grupo && <span className="b2-card-n">Metas del grupo {metas.grupo.nombre} · semestre {d.contexto.semestre}</span>}
      </div>
      {!metas.disponible ? <p className="b2-dsp-vacio b2-dsp-pad">{metas.motivo}</p> : (
        <div className="b2-dsp-pad">
          {metas.nota_historica && <p className="b2-dsp-fuente"><IInfo width={13} height={13} /> {metas.nota_historica}</p>}
          <p className="b2-dsp-fuente">Las metas institucionales se miden con sus propias fuentes: <b>no se deducen</b> del cumplimiento de entregables. Cuando no hay una fuente verificable verás «Avance no disponible».</p>
          {asignadas.length === 0 && <p className="b2-dsp-vacio">{admin ? "El grupo del docente" : "Tu grupo"} no tiene metas institucionales asignadas en este semestre.</p>}
          <ul className="b2-dsp-ml" role="list">
            {asignadas.map((m) => {
              const est = textoEstadoMeta(m);
              const on = abierta === m.clave;
              return (
                <li key={m.clave} data-testid={`meta-${m.clave}`}>
                  <button type="button" className="b2-dsp-mrow" aria-expanded={on} aria-controls={`meta-det-${m.clave}`} onClick={() => setAbierta(on ? null : m.clave)}>
                    <span className="b2-dsp-mrow-n"><b>{m.nombre}</b><small>{m.avance.verificacion === "registrado" ? "Registradas en ProySocial" : m.avance.verificacion === "aprobado" ? "Entregables aprobados" : "Sin fuente verificable"}</small></span>
                    <span className="b2-dsp-mrow-v">{textoValorMeta(m)}</span>
                    <span className="b2-dsp-mrow-p">
                      {m.porcentaje_avance != null
                        ? <><span className="b2-dsp-bar-t" aria-hidden="true"><span data-s="real" style={{ width: `${Math.min(100, m.porcentaje_avance)}%` }} /></span><b>{formatoPct(m.porcentaje_avance)}</b></>
                        : <span className="b2-muted">—</span>}
                    </span>
                    <span className="b2-dsp-mrow-e"><Tag tono={est.tono}>{est.texto}</Tag>{m.pendiente != null && m.pendiente > 0 && <small>Faltan {numero(m.pendiente)}</small>}</span>
                    <IChevR width={14} height={14} className="b2-dsp-chev" />
                  </button>
                  {on && <DetalleMeta m={m} d={d} onIr={onIr} />}
                </li>
              );
            })}
          </ul>
          {sinAsignar.length > 0 && <p className="b2-dsp-fuente">Sin meta asignada en tu grupo: {sinAsignar.map((m) => m.nombre.toLowerCase()).join(", ")}.</p>}
        </div>
      )}
    </section>
  );
}

/* ───────── sección principal ───────── */
/**
 * `modo="admin"` (fase 7, reporte individual): MISMO contrato desde GET /admin/docentes/:id/desempeno, en solo lectura y sin acciones del
 * docente; el semestre lo fija la pantalla de reportes (`semestre`). Los mensajes se muestran tal como los ve el docente.
 */
export function DesempenoDocente({ docenteId, recarga = 0, modo = "docente", semestre: semestreFijo, onDatos }: { docenteId: number; recarga?: number; modo?: "docente" | "admin"; semestre?: string; onDatos?: (d: Desempeno | null) => void }) {
  const admin = modo === "admin";
  const navigate = useNavigate();
  const [semestreLocal, setSemestre] = useState<string>("");
  const semestre = admin ? semestreFijo ?? "" : semestreLocal;
  const [datos, setDatos] = useState<Desempeno | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reintento, setReintento] = useState(0);
  const [disponibles, setDisponibles] = useState<{ codigo: string; activo: boolean }[]>([]);
  const solicitud = useRef(0);
  const onDatosRef = useRef(onDatos);
  onDatosRef.current = onDatos;
  const id = useId();

  useEffect(() => {
    const n = ++solicitud.current;
    setCargando(true);
    setError(null);
    setDatos(null); // nunca se muestran indicadores de otro semestre mientras carga
    onDatosRef.current?.(null);
    (async () => {
      try {
        const qs = semestre ? `?semestre=${encodeURIComponent(semestre)}` : "";
        const r = await fetch(admin ? `${API_BASE}/admin/docentes/${docenteId}/desempeno${qs}` : `${API_BASE}/docente/${docenteId}/desempeno${qs}`);
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as Desempeno;
        if (n !== solicitud.current) return;
        setDatos(d);
        onDatosRef.current?.(d);
        if (Array.isArray(d.semestres_disponibles)) setDisponibles(d.semestres_disponibles);
      } catch {
        if (n === solicitud.current) setError(admin ? "No se pudo cargar el desempeño del docente. Revisa la conexión e intenta de nuevo." : "No se pudo cargar tu desempeño. Revisa la conexión e intenta de nuevo.");
      } finally {
        if (n === solicitud.current) setCargando(false);
      }
    })();
  }, [docenteId, semestre, reintento, recarga, admin]);

  const d = datos;
  const ind = d?.indicadores;
  const sem = semaforoVisual(ind?.semaforo);
  const anteriores = disponibles.filter((s) => !s.activo);
  const aplica = ind?.aplicabilidad === "aplica";
  const ir = (e: string) => { if (!admin) navigate(e); };
  const tendencia = d ? textoTendencia(d.tendencia) : null;
  const revisionListas = d ? Object.entries(d.acciones.revision) as [string, ListaAcciones][] : [];
  const tituloRev: Record<string, string> = { en_revision: "En revisión", revision_preliminar: "Pendientes de revisión preliminar", decision_definitiva: "Preaprobados, pendientes de decisión definitiva" };
  const segmentos = useMemo(() => d ? [
    { s: "apr" as const, label: "Aprobados", valor: d.complementarios.particion.aprobados },
    { s: "rep" as const, label: "En revisión", valor: d.complementarios.particion.en_revision },
    { s: "pen" as const, label: "Pendientes de envío o corrección", valor: d.complementarios.particion.pendientes },
    { s: "ven" as const, label: "Vencidos", valor: d.complementarios.particion.vencidos },
  ] : [], [d]);

  return (
    <>
      <section className="b2-card b2-dsp" aria-labelledby={id} aria-busy={cargando} data-testid="mi-desempeno" data-modo={modo}>
        <div className="b2-card-h b2-dsp-h">
          <div>
            <h2 id={id}>{admin ? "Desempeño del docente" : "Mi desempeño"}</h2>
            {d && <p className="b2-dsp-ctx">Semestre <b>{d.contexto.semestre ?? "—"}</b>{d.contexto.semana_academica ? <> · semana <b>{d.contexto.semana_academica}</b>{d.calendario.num_semanas ? ` de ${d.calendario.num_semanas}` : ""}</> : d.contexto.estado_semestre === "finalizado" ? " · finalizado" : d.contexto.estado_semestre === "sin_iniciar" ? " · sin iniciar" : ""} · corte <b>{fecha(d.contexto.fecha_corte)}</b> (hora de Bogotá)</p>}
          </div>
          {!admin && anteriores.length > 0 && (
            <label className="b2-dsp-sel">
              <span>Semestre</span>
              <select className="b2-select" value={semestre} onChange={(e) => setSemestre(e.target.value)} data-testid="desempeno-semestre">
                <option value="">Semestre activo</option>
                {anteriores.map((s) => <option key={s.codigo} value={s.codigo}>{s.codigo} · consulta</option>)}
              </select>
            </label>
          )}
        </div>

        {error && <div className="b2-dsp-pad"><ErrorCarga onReintentar={() => setReintento((x) => x + 1)}>{error}</ErrorCarga></div>}
        {cargando && !error && <div className="b2-dsp-pad"><Esqueleto filas={5} /></div>}

        {d && ind && !cargando && (
          <div className="b2-dsp-pad">
            {(admin ? d.contexto.historico : d.contexto.solo_lectura) && <div className="b2-callout b2-dsp-hist" role="status"><strong>Consulta de un semestre anterior</strong><p>Solo lectura: los valores corresponden al semestre {d.contexto.semestre} y no habilitan acciones.</p></div>}
            {d.contexto.sin_matriz ? (
              <div className="b2-callout" role="status" data-testid="desempeno-sin-matriz">
                <strong>{admin ? `Sin matriz en el semestre ${d.contexto.semestre ?? ""}`.trim() : d.periodo?.coincide === false ? (d.periodo.semestre ? `Sin actividades en el semestre ${d.periodo.semestre}` : "Sin semestre activo") : "Aún no tienes una matriz asignada"}</strong>
                <p>{admin ? d.contexto.motivo ?? "El docente no tiene matriz asignada en este semestre." : d.periodo?.coincide === false ? d.contexto.motivo : "Cuando coordinación te asigne un grupo de matriz, aquí verás tu avance, tus metas, tus vencimientos y tus próximas entregas."}</p>
              </div>
            ) : (
              <div className="b2-dsp-grid">
                <div className="b2-dsp-hero" data-area="hero">
                  <Anillo
                    valor={aplica ? ind.cumplimiento_pct : null}
                    tono={sem.tono}
                    texto={aplica ? formatoPct(ind.cumplimiento_pct) : ind.aplicabilidad === "sin_entregables" ? "Sin entregables" : "No aplica"}
                    sub={aplica ? `${ind.exigibles_aprobados} de ${ind.exigibles} exigibles aprobados` : "Todavía no hay entregables exigibles"}
                  />
                  <div className="b2-dsp-hero-t">
                    <span className="b2-dsp-k">{ETIQUETAS_INDICADOR.cumplimiento}</span>
                    <span className="b2-dsp-sem" data-tono={sem.tono}><i aria-hidden="true" />{sem.texto}</span>
                    <p>{aplica
                      ? <><b>{ind.exigibles_aprobados}</b> de <b>{ind.exigibles}</b> entregables exigibles aprobados a la fecha de corte.</>
                      : ind.aplicabilidad === "sin_entregables" ? "No tienes entregables programados en este semestre." : "Todavía no existen entregables exigibles: el cumplimiento se medirá cuando venza el primero. No es un incumplimiento."}</p>
                    <small>El semáforo se calcula solo con aprobaciones definitivas.</small>
                  </div>
                </div>

                <div className="b2-dsp-av" data-area="avance">
                  <BarraPct etiqueta={ETIQUETAS_INDICADOR.avance_real} valor={ind.avance_real_pct} serie="real" sub={`${ind.aprobados} de ${ind.programados} entregables aprobados`} />
                  <BarraPct etiqueta={ETIQUETAS_INDICADOR.avance_esperado} valor={ind.avance_esperado_pct} serie="esp" sub={`${ind.exigibles} con fecha límite hasta el corte`} />
                  <div className="b2-dsp-brecha" data-signo={ind.brecha_pp == null ? "nulo" : ind.brecha_pp < 0 ? "neg" : ind.brecha_pp > 0 ? "pos" : "cero"}>
                    <span>{ETIQUETAS_INDICADOR.brecha}</span><b>{formatoPp(ind.brecha_pp)}</b>
                    <small>{ind.brecha_pp == null ? "Sin entregables que comparar" : !aplica ? "todavía no hay entregables exigibles que comparar" : ind.brecha_pp < 0 ? "por debajo de lo esperado" : ind.brecha_pp > 0 ? "por encima de lo esperado" : "al día con lo esperado"}</small>
                  </div>
                  {tendencia && aplica && <p className="b2-dsp-tend" data-t={d.tendencia.tendencia ?? undefined}>{tendencia}</p>}
                </div>

                <ul className="b2-dsp-msj" data-area="mensajes" aria-label={admin ? "Mensajes que ve el docente" : "Mensajes de desempeño"}>
                  {admin && <li className="b2-dsp-msj-t" data-testid="mensajes-docente">Mensajes que ve el docente en su panel</li>}
                  {d.mensajes.map((m) => (
                    <li key={m.id} data-tono={m.tono}>
                      <i aria-hidden="true">{ICONO_TONO[m.tono]}</i>
                      <span>{m.texto}<small>{admin && m.responsable === "docente" ? "Depende del docente" : etiquetaResponsable(m.responsable)}</small></span>
                    </li>
                  ))}
                </ul>

                <div className="b2-dsp-acc" data-area="acciones">
                  <h3>Acciones prioritarias</h3>
                  {d.acciones.solo_lectura && <p className="b2-dsp-vacio">{admin ? "Vista de consulta: las acciones las realiza el docente desde su panel." : "Consulta histórica: sin acciones."}</p>}
                  <div className="b2-dsp-acc-cols">
                    <div>
                      <p className="b2-dsp-quien">{admin ? "Depende del docente" : "Depende de ti"}</p>
                      {Object.values(d.acciones.docente).every((l) => l.total === 0) ? <p className="b2-dsp-vacio">{admin ? "El docente no tiene acciones pendientes." : "No tienes acciones pendientes en este momento."}</p> : <>
                      <ListaAccion titulo="Vencidos" lista={d.acciones.docente.vencidos} vacio="Sin entregables vencidos." onIr={ir} />
                      <ListaAccion titulo="Observados por corregir" lista={d.acciones.docente.observados} vacio="Sin observaciones pendientes." onIr={ir} />
                      <ListaAccion titulo={`Vencen en los próximos ${d.acciones.dias_proximos} días`} lista={d.acciones.docente.proximos} vacio="Sin vencimientos próximos." onIr={ir} />
                      {d.acciones.docente.sin_fecha.total > 0 && <ListaAccion titulo="Sin fecha programada" lista={d.acciones.docente.sin_fecha} vacio="" onIr={ir} />}
                      </>}
                    </div>
                    <div>
                      <p className="b2-dsp-quien">Depende de la revisión institucional</p>
                      {revisionListas.map(([k, l]) => <ListaAccion key={k} titulo={tituloRev[k] ?? k} lista={l} vacio="Nada en espera de revisión." onIr={ir} />)}
                      <p className="b2-dsp-fuente">{admin ? "Entregables ya enviados por el docente: su aprobación depende de pasantes, analistas o coordinación." : "Estos entregables ya los enviaste: su aprobación depende de pasantes, analistas o coordinación, no de una acción tuya."}</p>
                    </div>
                  </div>
                </div>

                <div className="b2-dsp-evo" data-area="evolucion">
                  <GraficoEvolucion
                    evolucion={d.evolucion}
                    meses={d.calendario.meses}
                    semanaActual={d.contexto.semana_academica}
                    pregunta={admin ? "¿Cómo ha evolucionado el desempeño del docente?" : "¿Cómo ha evolucionado mi desempeño?"}
                    nota="Avance real (aprobados) frente al esperado, acumulados por semana o mes del calendario académico."
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </section>
      {d && !cargando && !error && !d.contexto.sin_matriz && <MisMetas d={d} onIr={ir} admin={admin} />}
      {d && !cargando && !error && !d.contexto.sin_matriz && (
                <section className="b2-card b2-dsp b2-dsp-comp" aria-label={admin ? "Entregables del docente" : "Mis entregables"} data-testid="mis-entregables"><div className="b2-dsp-pad">
                  <h3>{admin ? "Entregables del docente" : "Mis entregables"}</h3>
                  <ApiladaH segmentos={segmentos} total={d.complementarios.particion.programados} etiqueta="Estado de tus entregables programados" />
                  <dl className="b2-dsp-dl b2-dsp-dl-c">
                    <div><dt>Programados</dt><dd>{d.complementarios.particion.programados}</dd></div>
                    <div><dt>Reportados</dt><dd>{d.complementarios.transversales.reportados}</dd></div>
                    <div><dt>Observados</dt><dd>{d.complementarios.transversales.observados}</dd></div>
                    <div><dt>Horas aprobadas</dt><dd>{numero(d.complementarios.horas.aprobadas)} / {numero(d.complementarios.horas.programadas)} h</dd></div>
                    {d.complementarios.preaprobacion && <>
                      <div><dt>Pendientes de revisión preliminar</dt><dd>{d.complementarios.preaprobacion.pendientes_revision_preliminar}</dd></div>
                      <div><dt>Preaprobados, pendientes de decisión</dt><dd>{d.complementarios.preaprobacion.pendientes_decision_definitiva}</dd></div>
                    </>}
                  </dl>
                  <p className="b2-dsp-fuente">La barra suma tus entregables programados sin repetir ninguno. «Reportados» (aprobados + en revisión) y «observados» son transversales: coinciden con categorías de la barra.</p>
        </div></section>
      )}
      {d && !cargando && !error && d.contexto.sin_matriz && d.metas && (
        <section className="b2-card b2-dsp" data-testid="mis-indicadores"><div className="b2-card-h"><h2>{admin ? "Indicadores y avances del docente" : "Mis indicadores y avances"}</h2></div><p className="b2-dsp-vacio b2-dsp-pad">{d.metas.motivo ?? "No hay metas asignadas en este semestre."}</p></section>
      )}
    </>
  );
}
