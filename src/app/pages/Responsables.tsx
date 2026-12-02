// Responsables administrativos de los docentes (ruta /admin/responsables) · observaciones del piloto R2 y R5.
// Lee GET /admin/responsables (docentes, responsables vigentes, carga y candidatos) y escribe PUT /admin/responsables/asignaciones.
// Es la relación ADMINISTRATIVA docente → analista / gestor / pasante; la asignación académica a un grupo matriz sigue en Administración.
// El servidor decide qué ve cada perfil: coordinación y administrador, todo; gestor y analista, solo sus docentes y su carga (sin editar).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { AnaPagina, Figura, FilasApiladas, Indicadores, n0 } from "../components/b2/charts-b2";
import { Barra, Buscar, Campo, Chips, DataTable, ErrorCarga, Filtro, Tag, fechaCorta, type Col } from "../components/b2/admin-ui";
import { IDocentes } from "../components/b2/icons";
import { Dl } from "../components/b2/ui";
import { API_BASE, apiFetch as fetch } from "../config/api";
import { puede } from "../config/auth";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { notify } from "../lib/notify";
import { etiquetaSemestre, guardarSemestreConsulta, semestreInicial, type SemestreDetalle } from "../lib/semestreConsulta";
import "../components/b2/b2-ana-avance.css";
import "../components/b2/b2-seguimiento.css";

type Tipo = "analista" | "gestor" | "pasante";
interface Resp { id: number; nombre: string; estado: string; desde?: string }
interface FilaDocente {
  id: number; nombre: string; correo: string; estado: string; programa: string | null; escuela: string | null;
  grupo: { id: number; nombre: string; semestre: string; del_semestre: boolean } | null;
  analista: Resp | null; gestor: Resp | null; pasante: Resp | null;
}
interface Carga { id: number; nombre: string; tipo: Tipo; estado: string; docentes: number }
interface Payload {
  semestre: { codigo: string; activo: boolean; estado_periodo: "en_curso" | "cerrado" | "futuro"; fecha_inicio: string; fecha_fin: string } | null;
  admite_cambios?: boolean; puede_asignar?: boolean;
  docentes: FilaDocente[]; carga: Carga[]; candidatos: Carga[];
  totales: { docentes: number; sin_analista: number; sin_gestor: number; con_responsable_inactivo: number } | null;
  aviso?: string;
}
interface Hist { id: string; tipo: Tipo; vigente: boolean; inicio: string; fin: string | null; motivo: string; motivo_cierre: string | null; responsable: { id: number; nombre: string }; asignado_por: string | null; cerrado_por: string | null }

type Vista = "todos" | "sin_analista" | "sin_gestor" | "inactivo";
const TIPOS: { id: Tipo; label: string }[] = [{ id: "analista", label: "Analista" }, { id: "gestor", label: "Gestor" }, { id: "pasante", label: "Pasante" }];
const ETIQ_TIPO: Record<Tipo, string> = { analista: "Analista", gestor: "Gestor", pasante: "Pasante" };
const fecha = (iso: string | null | undefined) => (iso ? fechaCorta(String(iso).slice(0, 10)) : "—");
const nombreResp = (r: Resp | null) => (r ? <>{r.nombre}{r.estado !== "activo" && <> <Tag tono="peligro">inactivo</Tag></>}</> : <span className="b2-muted">Sin asignar</span>);

export default function Responsables() {
  const navigate = useNavigate();
  const user = useCurrentUser();
  const [params, setParams] = useSearchParams();
  const [semestres, setSemestres] = useState<string[]>([]);
  const [semDetalle, setSemDetalle] = useState<Map<string, SemestreDetalle>>(new Map());
  const [semestre, setSemestre] = useState(() => params.get("semestre") ?? "");
  const [vista, setVista] = useState<Vista>(() => (["sin_analista", "sin_gestor", "inactivo"].includes(params.get("vista") ?? "") ? (params.get("vista") as Vista) : "todos"));
  const [analista, setAnalista] = useState(() => params.get("analista") ?? "");
  const [buscar, setBuscar] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [recarga, setRecarga] = useState(0);
  const solicitud = useRef(0);
  const historico = puede(user, "seguimiento.historico");

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`${API_BASE}/admin/semestres`);
        const j = await r.json();
        const lista: string[] = j.semestres ?? [];
        setSemDetalle(new Map(((j.detalle ?? []) as SemestreDetalle[]).map((d) => [d.codigo, d])));
        const activo = String(j.activo?.codigo ?? "");
        // Sin seguimiento histórico solo se ofrece el semestre activo (el servidor rechaza los demás).
        const visibles = historico ? lista : lista.filter((c) => c === activo);
        setSemestres(visibles);
        setSemestre((prev) => semestreInicial(visibles, activo, prev));
      } catch {
        setSemestres([]);
      }
    })();
  }, [historico]);

  useEffect(() => {
    if (!semestre) return;
    const mia = ++solicitud.current;
    setCargando(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/admin/responsables?semestre=${encodeURIComponent(semestre)}`);
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || "No se pudo cargar la información de responsables.");
        if (mia === solicitud.current) setData(j as Payload);
      } catch (e) {
        if (mia === solicitud.current) { setData(null); setError(e instanceof Error ? e.message : "No se pudo cargar."); }
      } finally {
        if (mia === solicitud.current) setCargando(false);
      }
    })();
  }, [semestre, recarga]);

  useEffect(() => {
    const q = new URLSearchParams();
    if (semestre) q.set("semestre", semestre);
    if (vista !== "todos") q.set("vista", vista);
    if (analista) q.set("analista", analista);
    setParams(q, { replace: true });
  }, [semestre, vista, analista, setParams]);

  const docentes = data?.docentes ?? [];
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const visibles = useMemo(() => {
    const q = norm(buscar.trim());
    return docentes.filter((d) => {
      if (vista === "sin_analista" && (d.analista || d.estado !== "activo")) return false;
      if (vista === "sin_gestor" && (d.gestor || d.estado !== "activo")) return false;
      if (vista === "inactivo" && ![d.analista, d.gestor, d.pasante].some((r) => r && r.estado !== "activo")) return false;
      if (analista === "sin" && d.analista) return false;
      if (analista && analista !== "sin" && String(d.analista?.id ?? "") !== analista) return false;
      return !q || norm(`${d.nombre} ${d.correo} ${d.programa ?? ""} ${d.escuela ?? ""} ${d.grupo?.nombre ?? ""} ${d.analista?.nombre ?? ""} ${d.gestor?.nombre ?? ""}`).includes(q);
    });
  }, [docentes, vista, analista, buscar]);

  const cols: Col<FilaDocente>[] = useMemo(() => [
    { id: "doc", titulo: "Docente", ancho: "minmax(160px, 1.4fr)", celda: (d) => (<><span className="b2-tt" title={d.correo}>{d.nombre}{d.estado !== "activo" && <> <Tag>inactivo</Tag></>}</span><span className="b2-sub">{d.programa ?? "Sin programa"}{d.escuela ? ` · ${d.escuela}` : ""}</span></>) },
    { id: "grupo", titulo: "Grupo matriz", ancho: "minmax(110px, 1fr)", prioridad: 3, celda: (d) => (d.grupo ? <><span className="b2-tt">{d.grupo.nombre}</span>{!d.grupo.del_semestre && <span className="b2-sub">grupo de {d.grupo.semestre}</span>}</> : <span className="b2-muted">Sin grupo</span>) },
    { id: "ana", titulo: "Analista", ancho: "minmax(120px, 1fr)", celda: (d) => nombreResp(d.analista) },
    { id: "ges", titulo: "Gestor", ancho: "minmax(120px, 1fr)", prioridad: 2, celda: (d) => nombreResp(d.gestor) },
    { id: "pas", titulo: "Pasante", ancho: "minmax(110px, 1fr)", prioridad: 3, celda: (d) => nombreResp(d.pasante) },
  ], []);

  const seleccionado = sel != null ? docentes.find((d) => d.id === sel) ?? null : null;
  const cerrado = data?.semestre?.estado_periodo === "cerrado";
  const t = data?.totales;
  const analistasCarga = (data?.carga ?? []).filter((c) => c.tipo === "analista");
  const otrasCargas = (data?.carga ?? []).filter((c) => c.tipo !== "analista");

  return (
    <AnaPagina
      titulo="Responsables de docentes"
      icono={<IDocentes width={20} height={20} />}
      subtitulo="Distribución administrativa del seguimiento por semestre: analista principal y, cuando corresponda, gestor y pasante. No cambia el grupo matriz del docente."
      inspector={seleccionado && data ? (
        <DetalleDocente
          key={`${seleccionado.id}-${recarga}`} d={seleccionado} semestre={semestre} puedeAsignar={Boolean(data.puede_asignar)} candidatos={data.candidatos}
          onCambio={() => setRecarga((n) => n + 1)} onCerrar={() => setSel(null)}
          onSeguimiento={() => navigate(`/admin/avance?semestre=${encodeURIComponent(semestre)}&docente=${seleccionado.id}&detalle=${seleccionado.id}`)}
        />
      ) : null}
      inspectorAbierto={seleccionado != null}
      inspectorEtiqueta={seleccionado?.nombre ?? ""}
      onCerrarInspector={() => setSel(null)}
    >
      {error && <ErrorCarga onReintentar={() => setRecarga((n) => n + 1)}>{error}</ErrorCarga>}
      <div className="b2-ana-av-f"><Barra contador={data ? `${visibles.length} de ${docentes.length} docentes` : undefined}>
        <Buscar value={buscar} onChange={setBuscar} placeholder="Buscar docente, programa o responsable" etiqueta="Buscar docente" />
        <Filtro value={semestre} onChange={(v) => { guardarSemestreConsulta(v); setSemestre(v); setSel(null); }} etiqueta="Semestre" ancho={160}>
          {semestres.map((s) => <option key={s} value={s}>{etiquetaSemestre(semDetalle.get(s), s)}</option>)}
        </Filtro>
        {analistasCarga.length > 0 && (
          <Filtro value={analista} onChange={setAnalista} etiqueta="Analista" ancho={190}>
            <option value="">Todos los analistas</option>
            <option value="sin">Sin analista</option>
            {analistasCarga.map((a) => <option key={a.id} value={String(a.id)}>{a.nombre}</option>)}
          </Filtro>
        )}
      </Barra></div>
      <Chips<Vista> value={vista} onChange={setVista} etiqueta="Mostrar" items={[
        { id: "todos", label: "Todos", n: docentes.length },
        { id: "sin_analista", label: "Sin analista", n: t?.sin_analista },
        { id: "sin_gestor", label: "Sin gestor", n: t?.sin_gestor },
        { id: "inactivo", label: "Responsable inactivo", n: t?.con_responsable_inactivo },
      ]} />
      {cerrado && <div className="b2-aviso-sem" role="status">El semestre {data?.semestre?.codigo} está cerrado: sus responsables se muestran como historial y no se modifican.</div>}
      {data?.aviso && <div className="b2-aviso-sem" role="status">{data.aviso}</div>}

      {data && t && (
        <section className="b2-ana-sec" aria-label="Distribución por responsable">
          <div className="b2-seg-cards-acum"><Indicadores items={[
            { k: "Docentes", v: n0(t.docentes), sub: puede(user, "responsables.asignar") ? "activos o con historial en el semestre" : "asignados a ti" },
            { k: "Sin analista", v: n0(t.sin_analista), alerta: t.sin_analista > 0, sub: "docentes activos" },
            { k: "Sin gestor", v: n0(t.sin_gestor), sub: "docentes activos" },
            { k: "Responsable inactivo", v: n0(t.con_responsable_inactivo), alerta: t.con_responsable_inactivo > 0, sub: "requieren reasignación" },
          ]} /></div>
          <Figura
            pregunta="¿Cómo está distribuida la carga?"
            nota="Docentes con asignación vigente por responsable en el semestre. Toca un analista para ver su seguimiento operativo."
            vacio={(data.carga ?? []).length === 0 ? "Aún no hay analistas, gestores ni pasantes registrados. Créalos en Administración → Usuarios." : undefined}
            tabla={{ cabeceras: ["Responsable", "Rol", "Docentes"], filas: (data.carga ?? []).map((c) => [c.nombre, ETIQ_TIPO[c.tipo], n0(c.docentes)]) }}
          >
            <FilasApiladas
              etiqueta="Docentes por responsable"
              onAbrir={(id) => {
                const c = (data.carga ?? []).find((x) => `${x.tipo}-${x.id}` === id);
                if (c && c.tipo !== "pasante") navigate(`/admin/avance?semestre=${encodeURIComponent(semestre)}&${c.tipo}=${c.id}`);
              }}
              filas={[...analistasCarga, ...otrasCargas].map((c) => ({
                id: `${c.tipo}-${c.id}`, etiqueta: c.nombre, sub: `${ETIQ_TIPO[c.tipo]}${c.estado !== "activo" ? " · inactivo" : ""}`,
                segmentos: [{ s: c.tipo === "analista" ? "a" : c.tipo === "gestor" ? "b" : "c", label: "Docentes", valor: c.docentes }],
              }))}
            />
          </Figura>
        </section>
      )}

      <section className="b2-ana-sec" aria-label="Docentes y responsables">
        <h2>Docentes y responsables</h2>
        <DataTable<FilaDocente>
          etiqueta="Docentes y sus responsables"
          cols={cols}
          rows={visibles}
          getKey={(d) => d.id}
          selId={sel}
          onSelect={(d) => setSel(d ? d.id : null)}
          cargando={cargando && !data}
          ocupado={cargando}
          vacio={<div className="b2-adm-vacio-c"><strong>{docentes.length === 0 ? "No hay docentes para mostrar" : "Ningún docente coincide"}</strong><p>{docentes.length === 0 ? (puede(user, "responsables.asignar") ? "No hay docentes activos ni historial de responsables en este semestre." : "Aún no tienes docentes asignados en este semestre.") : "Prueba con otra búsqueda o vista."}</p></div>}
          filaMovil={(d) => ({ titulo: d.nombre, lineas: [`${d.programa ?? "Sin programa"}${d.grupo ? ` · ${d.grupo.nombre}` : ""}`, `Analista: ${d.analista?.nombre ?? "sin asignar"}`, `Gestor: ${d.gestor?.nombre ?? "sin asignar"}`] })}
        />
      </section>
    </AnaPagina>
  );
}

function DetalleDocente({ d, semestre, puedeAsignar, candidatos, onCambio, onCerrar, onSeguimiento }: {
  d: FilaDocente; semestre: string; puedeAsignar: boolean; candidatos: Carga[]; onCambio: () => void; onCerrar: () => void; onSeguimiento: () => void;
}) {
  const [hist, setHist] = useState<Hist[] | null>(null);
  const [errorHist, setErrorHist] = useState<string | null>(null);
  const [tipo, setTipo] = useState<Tipo>("analista");
  const [nuevo, setNuevo] = useState<string>(() => String(d.analista?.id ?? ""));
  const [motivo, setMotivo] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState<string | null>(null);

  const cargarHist = useCallback(async () => {
    setErrorHist(null);
    try {
      const r = await fetch(`${API_BASE}/admin/responsables/historial?docente_id=${d.id}&semestre=${encodeURIComponent(semestre)}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "No se pudo cargar el historial");
      setHist(j.historial ?? []);
    } catch (e) {
      setHist(null);
      setErrorHist(e instanceof Error ? e.message : "No se pudo cargar el historial");
    }
  }, [d.id, semestre]);
  useEffect(() => { void cargarHist(); }, [cargarHist]);
  useEffect(() => { setNuevo(String(d[tipo]?.id ?? "")); setErrorForm(null); }, [tipo, d]);

  const actual = d[tipo];
  const opciones = candidatos.filter((c) => c.tipo === tipo);
  const sinCambio = String(actual?.id ?? "") === nuevo;

  const guardar = async () => {
    if (motivo.trim().length < 5) { setErrorForm("Indica el motivo del cambio (mínimo 5 caracteres)."); return; }
    setGuardando(true);
    setErrorForm(null);
    try {
      const r = await fetch(`${API_BASE}/admin/responsables/asignaciones`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // esperado_responsable_id: si otra persona cambió la asignación mientras se editaba, el servidor responde 409 sin escribir.
        body: JSON.stringify({ semestre, docente_id: d.id, tipo, responsable_id: nuevo ? Number(nuevo) : null, motivo: motivo.trim(), esperado_responsable_id: actual?.id ?? null }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "No se pudo guardar el cambio");
      notify.success(nuevo ? `${ETIQ_TIPO[tipo]} asignado` : `${ETIQ_TIPO[tipo]} retirado`);
      setMotivo("");
      onCambio();
    } catch (e) {
      setErrorForm(e instanceof Error ? e.message : "No se pudo guardar el cambio");
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="b2-insp-c b2-seg-det">
      <p className="b2-insp-sup">{d.programa ?? "Sin programa"}{d.escuela ? ` · ${d.escuela}` : ""}</p>
      <h2 className="b2-insp-h">{d.nombre}</h2>
      <Dl rows={[
        ["Correo", d.correo],
        ["Grupo matriz", d.grupo ? `${d.grupo.nombre}${d.grupo.del_semestre ? "" : ` (semestre ${d.grupo.semestre})`}` : "Sin grupo"],
        ["Analista", nombreResp(d.analista)],
        ["Gestor", nombreResp(d.gestor)],
        ["Pasante", nombreResp(d.pasante)],
      ]} />

      {puedeAsignar && (
        <form className="b2-form-g" style={{ marginTop: 16 }} onSubmit={(e) => { e.preventDefault(); if (!guardando && !sinCambio) void guardar(); }}>
          <h3 className="b2-insp-sub">Asignar o cambiar responsable</h3>
          <Campo etiqueta="Tipo de responsable">{(p) => (
            <select {...p} className="b2-sel" value={tipo} onChange={(e) => setTipo(e.target.value as Tipo)}>
              {TIPOS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          )}</Campo>
          <Campo etiqueta={ETIQ_TIPO[tipo]} ayuda={opciones.length === 0 ? `No hay usuarios activos con el rol ${ETIQ_TIPO[tipo].toLowerCase()}.` : `Actual: ${actual?.nombre ?? "sin asignar"}`}>{(p) => (
            <select {...p} className="b2-sel" value={nuevo} onChange={(e) => setNuevo(e.target.value)}>
              <option value="">Sin {ETIQ_TIPO[tipo].toLowerCase()}</option>
              {opciones.map((c) => <option key={c.id} value={String(c.id)}>{c.nombre} · {n0(c.docentes)} docentes</option>)}
            </select>
          )}</Campo>
          <Campo etiqueta="Motivo" obligatorio error={errorForm} ayuda="Queda en el historial con tu nombre y la fecha.">{(p) => (
            <textarea {...p} className="b2-input" rows={2} maxLength={500} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej.: redistribución de carga del semestre" />
          )}</Campo>
          <div className="b2-acc-fila" style={{ marginTop: 8 }}>
            <button type="submit" className="b2-btn b2-btn-primary" disabled={guardando || sinCambio}>{guardando ? "Guardando…" : nuevo ? "Guardar asignación" : `Retirar ${ETIQ_TIPO[tipo].toLowerCase()}`}</button>
          </div>
        </form>
      )}

      <h3 className="b2-insp-sub">Historial del semestre</h3>
      {errorHist && <ErrorCarga onReintentar={() => void cargarHist()}>{errorHist}</ErrorCarga>}
      {hist && hist.length === 0 && <p className="b2-muted">Sin cambios de responsables en este semestre.</p>}
      {hist && hist.length > 0 && (
        <ul className="b2-adm-lista">
          {hist.map((h) => (
            <li key={h.id}>
              <span>
                <span className="b2-seg-ini-t">{ETIQ_TIPO[h.tipo]}: {h.responsable.nombre} {h.vigente ? <Tag tono="ok">vigente</Tag> : <Tag>cerrado</Tag>}</span>
                <span className="b2-sub">Desde {fecha(h.inicio)}{h.asignado_por ? ` · por ${h.asignado_por}` : ""} · {h.motivo}</span>
                {!h.vigente && <span className="b2-sub">Hasta {fecha(h.fin)}{h.cerrado_por ? ` · por ${h.cerrado_por}` : ""}{h.motivo_cierre ? ` · ${h.motivo_cierre}` : ""}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="b2-insp-acc">
        <button type="button" className="b2-btn b2-btn-primary" onClick={onSeguimiento}>Ver su seguimiento</button>
        <button type="button" className="b2-btn b2-btn-ghost" onClick={onCerrar}>Cerrar</button>
      </div>
    </div>
  );
}
