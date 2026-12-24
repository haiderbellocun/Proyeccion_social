// Mi panel (docente) — diseño B2. Todo sale del backend (GET /docente/:id/dashboard-stats y, desde la fase 6, /desempeno); no se recalcula nada en el frontend.
// La versión anterior (Tinta) se conserva en TeacherDashboardTinta.tsx.
import { textoPeriodo, type PeriodoDocente } from "../lib/periodoDocente";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { etiquetaSemana, semaforoConfig, type EstadoEntregable, type IndicadoresSeguimiento, type SemanaActual } from "../data/matrizConstants";
import { DesempenoDocente } from "../components/b2/DesempenoDocente";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { API_BASE, apiFetch as fetch } from "../config/api";
import { notify } from "../lib/notify";
import { useB2 } from "../components/b2/B2Context";
import { Bullet } from "../components/b2/Bullet";
import { EstadoDeEntregable } from "../components/b2/EstadoEntregable";
import { IChevR, IMas, ISeguimiento } from "../components/b2/icons";
import { fechaCorta } from "../components/b2/matriz-util";

type DashboardStats = { total: number; completed: number; pct: number; expectedPct: number; compliancePct: number | null; due: number; gap: number; aprobados?: number; approvedPct?: number };
// Fase 5: los meses son los del calendario del semestre (clave YYYY-MM, estado transcurrido/actual/futuro), también los que no tienen entregables.
type StatsByMonth = { month: string; clave?: string | null; estado?: "transcurrido" | "actual" | "futuro" | null; futuro?: boolean; total: number; done: number; aprobados?: number; pct: number | null; pct_aprobado?: number | null; expectedPct: number | null; active: boolean };
type ActivityRow = { id: number; entregableId: number | null; category: string; deliverable: string; initiative: string; initiativeType: string; startDate: string | null; deadline: string | null; status: string; statusLabel: string; estado?: EstadoEntregable; vencido?: boolean; preaprobado?: boolean };

const EMPTY_STATS: DashboardStats = { total: 0, completed: 0, pct: 0, expectedPct: 0, compliancePct: null, due: 0, gap: 0 };
type Filtro = "todos" | "pendientes" | "observados" | "vencidos" | "aprobados";
const fecha = (v: string | null | undefined) => (v ? fechaCorta(v) : "—");

function Esqueleto({ filas = 4 }: { filas?: number }) {
  return <div className="b2-skel-w" aria-hidden="true">{Array.from({ length: filas }, (_, i) => <span key={i} className="b2-skel" style={{ width: `${88 - i * 9}%` }} />)}</div>;
}

export default function TeacherDashboard() {
  const navigate = useNavigate();
  const currentUser = useCurrentUser();
  const { busqueda, setSemana, registrarRecarga } = useB2();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [byMonth, setByMonth] = useState<StatsByMonth[]>([]);
  const [activities, setActivities] = useState<ActivityRow[]>([]);
  const [indicadores, setIndicadores] = useState<IndicadoresSeguimiento | null>(null);
  const [semana, setSemanaLocal] = useState<SemanaActual | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [periodo, setPeriodo] = useState<PeriodoDocente | null>(null);
  const [recarga, setRecarga] = useState(0);
  const [filtro, setFiltro] = useState<Filtro>("todos");
  useEffect(() => {
    const id = currentUser?.id ?? null;
    if (!id) { setStats(EMPTY_STATS); setLoading(false); return; }
    let cancelado = false;
    (async () => {
      try {
        setLoading(true);
        setError(null);
        const resStats = await fetch(`${API_BASE}/docente/${id}/dashboard-stats`);
        if (!resStats.ok) throw new Error("dashboard-stats");
        const data = await resStats.json();
        if (cancelado) return;
        setStats({ ...EMPTY_STATS, ...(data.stats || {}) });
        setByMonth(Array.isArray(data.byMonth) ? data.byMonth : []);
        setActivities(Array.isArray(data.activities) ? data.activities : []);
        setIndicadores(data.indicadores ?? null);
        setSemanaLocal(data.semana_actual ?? null);
        setSemana(data.semana_actual ?? null);
        setPeriodo(data.periodo ?? null);
      } catch (err) {
        console.error(err);
        if (!cancelado) {
          setError("No se pudo cargar tu panel. Revisa la conexión e intenta de nuevo.");
          notify.error("No se pudo cargar la información.");
          setStats(EMPTY_STATS);
        }
      } finally {
        if (!cancelado) setLoading(false);
      }
    })();
    return () => { cancelado = true; };
  }, [currentUser?.id, recarga, setSemana]);

  useEffect(() => {
    const f = () => setRecarga((n) => n + 1);
    registrarRecarga(f);
    return () => { registrarRecarga(null); setSemana(null); };
  }, [registrarRecarga, setSemana]);

  const s = stats ?? EMPTY_STATS;
  const ind = indicadores;
  const semaforo = ind ? semaforoConfig[ind.semaforo] : null;
  const nombre = currentUser?.nombre || "docente";
  const sinMatriz = !loading && !error && s.total === 0 && activities.length === 0;

  const q = busqueda.trim().toLowerCase();
  const cuenta = (f: (r: ActivityRow) => boolean) => activities.filter(f).length;
  const filas = useMemo(() => activities.filter((r) => {
    if (filtro === "pendientes" && !(r.estado === "no_iniciado" || r.estado === "borrador")) return false;
    if (filtro === "observados" && r.estado !== "observado") return false;
    if (filtro === "vencidos" && !r.vencido) return false;
    if (filtro === "aprobados" && r.estado !== "aprobado") return false;
    if (q && !`${r.deliverable} ${r.initiative} ${r.category}`.toLowerCase().includes(q)) return false;
    return true;
  }), [activities, filtro, q]);

  const accionFila = (r: ActivityRow) => (r.estado === "observado" ? "Corregir" : r.estado === "aprobado" || r.estado === "enviado" ? "Ver" : "Reportar");

  return (
    <div className="b2-vista b2-dash b2-scope">
      <div className="b2-vista-main" data-scroll>
        <div className="b2-pg">
          <header className="b2-pg-h">
            <div>
              <h1 className="b2-pg-t">Hola, {nombre}</h1>
              <p className="b2-pg-s">{loading ? "Cargando tu seguimiento…" : periodo?.coincide === false ? textoPeriodo(periodo) : `${periodo ? `Semestre ${periodo.semestre} · ` : ""}${etiquetaSemana(semana)} · avance según tu matriz de seguimiento`}{semaforo && !loading ? <> · <b>{semaforo.label}</b></> : null}</p>
            </div>
            <div className="b2-pg-acc">
              <button type="button" className="b2-btn" onClick={() => navigate("/docente/matriz")}><ISeguimiento width={16} height={16} />Ver matriz</button>
              <button type="button" className="b2-btn b2-btn-primary" onClick={() => navigate("/docente/reportar")}><IMas width={16} height={16} />Reportar entregable</button>
            </div>
          </header>

          {error && <div className="b2-alert" role="alert"><span>{error}</span><button type="button" className="b2-btn b2-btn-sm" onClick={() => setRecarga((n) => n + 1)}>Reintentar</button></div>}

          {/* Fase 6 · «Mi desempeño» + «Mis indicadores y avances» (GET /docente/:id/desempeno; una sola solicitud, sin cálculos en el navegador). */}
          {currentUser?.id ? <DesempenoDocente docenteId={Number(currentUser.id)} recarga={recarga} /> : null}

          <section className="b2-card" aria-labelledby="td-mes">
            <div className="b2-card-h"><h2 id="td-mes">Avance por mes</h2><button type="button" className="b2-link" onClick={() => navigate("/docente/matriz")}>Ver matriz</button></div>
            {loading && !stats ? <Esqueleto filas={4} /> : byMonth.length === 0 ? <p className="b2-vacio">{sinMatriz ? "Sin matriz en el semestre activo." : "Tu matriz aún no tiene entregables con fecha."}</p> : (
              <ul className="b2-docs">
                {byMonth.map((m) => (
                  <li key={m.clave ?? m.month} className="b2-doc" data-futuro={m.futuro || undefined}>
                    <span className="b2-doc-n">
                      <span className="b2-tt" style={{ textTransform: "capitalize" }}>{m.month}{(m.estado === "actual" || (m.estado == null && m.active)) && m.total > 0 ? " · en curso" : m.futuro ? " · próximo" : ""}</span>
                      <span className="b2-sub">{m.total === 0 ? "Sin entregables programados" : m.futuro ? `${m.total} programados · aún no exigibles` : `${m.done}/${m.total} reportados · ${m.aprobados ?? 0} aprobados · esperado ${Math.round(m.expectedPct ?? 0)}%`}</span>
                    </span>
                    {m.total > 0 ? <Bullet rep={m.pct ?? 0} apr={m.pct_aprobado ?? null} esp={m.expectedPct ?? 0} nombre={m.month} /> : <span className="b2-muted">—</span>}
                    <span />
                  </li>
                ))}
              </ul>
            )}
            <p className="b2-leyenda b2-leyenda-b"><i className="b2-lg b2-lg-r" />Reportado<i className="b2-lg b2-lg-a" />Aprobado<i className="b2-lg b2-lg-e" />Esperado</p>
          </section>

          <section className="b2-card" aria-labelledby="td-prog">
            <div className="b2-card-h"><h2 id="td-prog">Entregables programados</h2><span className="b2-card-n">{filas.length} de {activities.length} · proyectos, actividades y convenios</span></div>
            <div className="b2-chips" role="group" aria-label="Filtrar entregables">
              {([["todos", "Todos", activities.length], ["pendientes", "Pendientes", cuenta((r) => r.estado === "no_iniciado" || r.estado === "borrador")], ["observados", "Observados", cuenta((r) => r.estado === "observado")], ["vencidos", "Vencidos", cuenta((r) => r.vencido === true)], ["aprobados", "Aprobados", cuenta((r) => r.estado === "aprobado")]] as [Filtro, string, number][]).map(([id, t, n]) => (
                <button key={id} type="button" className="b2-chip" data-on={filtro === id || undefined} aria-pressed={filtro === id} onClick={() => setFiltro(id)}>{t} <b>{n}</b></button>
              ))}
            </div>
            <div className="b2-tw b2-tw-y" style={{ border: 0, borderRadius: 0, borderTop: "1px solid var(--c-line)" }}>
              <table className="b2-tbl">
                <thead><tr><th>Entregable</th><th className="b2-c-hide">Iniciativa</th><th>Periodo de entrega</th><th>Estado</th><th><span className="b2-sr-only">Acción</span></th></tr></thead>
                <tbody>
                  {filas.length === 0 && <tr><td colSpan={5} style={{ padding: 20 }} className="b2-muted">{loading ? "Cargando entregables…" : activities.length === 0 ? "No hay entregables programados para tu grupo de matriz." : "Ningún entregable coincide con el filtro o la búsqueda."}</td></tr>}
                  {filas.map((row, i) => (
                    <tr key={`${i}-${row.entregableId ?? "p"}-${row.id}`}>
                      <td className="b2-ent"><span title={row.deliverable}>{row.deliverable}</span><span className="b2-sub" style={{ textTransform: "capitalize" }}>{row.category.replaceAll("_", " ")}</span></td>
                      <td className="b2-ent b2-c-hide"><span title={row.initiative}>{row.initiative}</span><span className="b2-sub" style={{ textTransform: "capitalize" }}>{row.initiativeType}</span></td>
                      <td className="b2-nw">{fecha(row.startDate)} → {fecha(row.deadline)}</td>
                      <td className="b2-nw"><EstadoDeEntregable estado={row.estado} vencido={row.vencido} preaprobado={row.preaprobado} /></td>
                      <td className="b2-nw" style={{ textAlign: "right" }}><button type="button" className={`b2-btn b2-btn-sm${row.estado === "observado" ? " b2-btn-primary" : ""}`} onClick={() => navigate(`/docente/matriz?plantilla=${row.id}`)}>{accionFila(row)} <IChevR width={12} height={12} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
