// Prueba de humo del piloto en modo PRUEBAS PÚBLICAS (nueve perfiles, sin clave). Solo HTTP contra la URL indicada; no usa la base.
//
//   set PILOTO_URL=https://<url de la revisión etiquetada o del servicio>
//   node backend/scripts/pruebas-publicas-humo.mjs [--escritura]
//
// Sin --escritura no modifica nada: lecturas por rol y escrituras PROHIBIDAS (que el servidor debe rechazar sin cambiar datos).
// --escritura: además, operaciones permitidas y REVERSIBLES: coordinación asigna y retira un analista a María Rodríguez (con motivo; queda en
// el historial y la auditoría), el administrador técnico reescribe el documento ficticio de Andrés con el MISMO valor y María guarda su enlace
// de Drive con el MISMO valor.
const URL_BASE = String(process.env.PILOTO_URL || "").replace(/\/$/, "");
const escritura = process.argv.includes("--escritura");
if (!/^https?:\/\//.test(URL_BASE)) { console.error("Defina PILOTO_URL"); process.exit(2); }
const res = [];
const ok = (n, c, d = "") => res.push(`${c ? "OK   " : "FALLA"} ${n}${d ? " — " + d : ""}`);
const api = async (ruta, { tok, method = "GET", body } = {}) => {
  const r = await fetch(`${URL_BASE}${ruta}`, {
    method,
    headers: { Accept: "application/json", "Content-Type": "application/json", ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const texto = await r.text(); let data = {}; try { data = JSON.parse(texto); } catch { /* sin JSON */ }
  return { status: r.status, data, texto };
};
const AVISO = "ENTORNO DE PRUEBAS — DATOS FICTICIOS";
const NUEVE = ["admin", "coordinacion", "gestor", "analista", "auxiliar", "andres.torres", "carlos.mendoza", "laura.gomez", "maria.rodriguez"]
  .map((x) => `${x}@proysocial.local`);

// ── Superficie pública ──
const salud = await api("/health");
ok("/health responde sin datos de la base ni credenciales", salud.status === 200 && !/postgres|password|proysocial_/i.test(salud.texto));
ok("/auth/dev/usuarios no existe (404)", (await api("/auth/dev/usuarios")).status === 404);
const estado = await api("/auth/demo/estado");
const tarjetas = estado.data.usuarios ?? [];
ok("modo pruebas públicas activo con su aviso", estado.status === 200 && estado.data.pruebas === true && estado.data.entorno?.aviso === AVISO, String(estado.status));
ok("nueve perfiles, sin ids, fotos ni documentos", tarjetas.length === 9 && NUEVE.every((c) => tarjetas.some((u) => u.correo === c))
  && tarjetas.every((u) => u.id === undefined && u.foto_url === undefined) && !/documento|0099900/.test(estado.texto), tarjetas.map((u) => u.correo).join(", "));
ok("Auxiliar Prueba tiene el rol pasante", tarjetas.find((u) => u.correo === "auxiliar@proysocial.local")?.rol === "pasante");
ok("sin sesión, la administración responde 401", (await api("/admin/seguimiento")).status === 401);
ok("no se abre sesión con un correo ajeno a los nueve", (await api("/auth/demo/sesion", { method: "POST", body: { correo: "otro@proysocial.local" } })).status === 403);
ok("no se abre sesión con un arreglo en vez de correo", (await api("/auth/demo/sesion", { method: "POST", body: { correo: ["admin@proysocial.local"] } })).status === 403);
const html = await fetch(`${URL_BASE}/`, { headers: { Accept: "text/html" } }).then((r) => r.text()).catch(() => "");
ok("la compilación servida no incluye el acceso de desarrollo", html.length > 0 && !/auth\/dev\//.test(html));

// ── Nueve sesiones de un clic ──
const tok = {};
const me = {};
for (const correo of NUEVE) {
  const s = await api("/auth/demo/sesion", { method: "POST", body: { correo } });
  const k = correo.split("@")[0];
  tok[k] = s.data.token;
  const m = await api("/auth/me", { tok: tok[k] });
  me[k] = m.data;
  ok(`sesión de ${correo} (${m.data.rol_etiqueta}) · semestre ${m.data.semestre?.codigo}`,
    s.status === 200 && s.data.solo_lectura === false && m.data.entorno?.tipo === "pruebas" && m.data.entorno?.aviso === AVISO);
}
const activo = me.admin?.semestre?.codigo;
const usuarios = (await api("/admin/usuarios", { tok: tok.admin })).data.usuarios ?? [];
const usr = (k) => usuarios.find((u) => u.email === `${k}@proysocial.local`);
const id = (k) => usr(k)?.id;
// Cuerpo de PUT /admin/usuarios/:id como lo envía la interfaz (el listado entrega «name» y «email»).
const cuerpo = (u, extra = {}) => {
  const [nombre, ...resto] = String(u?.name ?? "").split(" ");
  return { nombre, apellido: resto.join(" "), correo: u?.email, rol: u?.rol, estado: u?.estado, programa_id: u?.programa_id, tipo_docente: u?.tipo_docente,
    regional: u?.regional, link_drive: u?.link_drive, grupo_matriz_id: u?.grupo_matriz_id, ...extra };
};

// ── R1 semestre vigente · los cinco originales conservan su información ──
for (const k of ["maria.rodriguez", "carlos.mendoza", "andres.torres"]) {
  const m = await api(`/docente/${id(k)}/matriz`, { tok: tok[k] });
  ok(`R1 · ${k} ve su matriz del semestre vigente (${activo})`, m.status === 200 && m.data.periodo?.coincide === true, `coincide=${m.data.periodo?.coincide}`);
}
const mMaria = await api(`/docente/${id("maria.rodriguez")}/matriz`, { tok: tok["maria.rodriguez"] });
ok("María conserva sus entregables", (mMaria.data.items?.length ?? 0) > 0, String(mMaria.data.items?.length));
ok("Carlos conserva sus entregables", ((await api(`/docente/${id("carlos.mendoza")}/matriz`, { tok: tok["carlos.mendoza"] })).data.items?.length ?? 0) > 0);
ok("Laura entra y ve su panel (sin matriz asignada, como antes)", (await api(`/docente/${id("laura.gomez")}/dashboard`, { tok: tok["laura.gomez"] })).status === 200);
ok("un docente no entra a la administración (403)", (await api("/admin/seguimiento", { tok: tok["maria.rodriguez"] })).status === 403);
ok("un docente no ve la matriz de otro docente", [403, 404].includes((await api(`/docente/${id("carlos.mendoza")}/matriz`, { tok: tok["maria.rodriguez"] })).status));

// ── R3 roles y alcance · R4 avance acumulado · R5 filtros ──
const seg = async (k, q = "") => {
  const r = await api(`/admin/seguimiento${q}`, { tok: tok[k] });
  return { status: r.status, nombres: (r.data.docentes ?? []).map((d) => d.correo ?? d.nombre).sort(), data: r.data };
};
// Los nombres del piloto se guardaron sin tildes («Andres», «Maria»): se comparan sin tildes ni mayúsculas.
const sinTildes = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const nombres = (r) => sinTildes(r.data.docentes?.map((d) => d.nombre).sort().join(", "));
// Laura Gómez no tenía grupo en el piloto: solo aparece en el seguimiento si la siembra le asignó uno (--asignar-grupo-laura).
const lauraConGrupo = usr("laura.gomez")?.grupo_matriz_id != null;
const coord = await seg("coordinacion");
ok(`R3 · coordinación ve los ${lauraConGrupo ? 4 : 3} docentes con grupo en el semestre`, coord.status === 200 && coord.data.docentes?.length === (lauraConGrupo ? 4 : 3), nombres(coord));
const an = await seg("analista");
ok("R3 · analista: solo Andrés y Carlos", an.data.docentes?.length === 2 && /andres/.test(nombres(an)) && /carlos/.test(nombres(an)), nombres(an));
const ge = await seg("gestor");
ok(`R3 · gestor: solo Andrés${lauraConGrupo ? " y Laura" : " (Laura, también asignada, no tiene grupo)"}`, ge.data.docentes?.length === (lauraConGrupo ? 2 : 1) && /andres/.test(nombres(ge)) && (!lauraConGrupo || /laura/.test(nombres(ge))), nombres(ge));
const pa = await seg("auxiliar");
ok("R3 · pasante (Auxiliar Prueba): solo Carlos", pa.data.docentes?.length === 1 && /carlos/.test(nombres(pa)), nombres(pa));
ok("R3 · analista: un docente ajeno por URL → 404", (await api(`/admin/seguimiento/docentes/${id("maria.rodriguez")}`, { tok: tok.analista })).status === 404);
ok("R4 · avance acumulado del semestre en curso", ["en_curso", "cerrado"].includes(coord.data.avance_acumulado?.estado_periodo) && coord.data.avance_acumulado?.real_pct != null,
  `${coord.data.avance_acumulado?.estado_periodo}`);
const fAn = await seg("coordinacion", `?analista_id=${id("analista")}`);
ok("R5 · filtro por analista: Andrés y Carlos", fAn.data.docentes?.length === 2, nombres(fAn));
const fSin = await seg("coordinacion", "?analista_id=sin");
ok(`R5 · filtro «sin analista»: María${lauraConGrupo ? " y Laura" : ""}`, fSin.data.docentes?.length === (lauraConGrupo ? 2 : 1) && /maria/.test(nombres(fSin)), nombres(fSin));
ok("R5 · un analista no filtra por otro analista", (await api(`/admin/seguimiento?analista_id=${id("analista")}`, { tok: tok.analista })).status !== 500);

// ── R2 asignación docentes → responsables ──
const resp = await api("/admin/responsables", { tok: tok.coordinacion });
ok("R2 · coordinación consulta asignaciones y candidatos", resp.status === 200 && (resp.data.candidatos?.length ?? 0) >= 3, String(resp.status));
ok("R2 · el analista no asigna (403)", (await api("/admin/responsables/asignaciones", { tok: tok.analista, method: "PUT",
  body: { docente_id: id("maria.rodriguez"), tipo: "analista", responsable_id: null, motivo: "Intento no autorizado" } })).status === 403);

// ── R6 documento de identidad ficticio ──
const andresAdm = usr("andres.torres");
ok("R6 · el administrador técnico ve el documento completo (ficticio)", andresAdm?.documento?.completo === true && String(andresAdm?.documento?.numero ?? "").startsWith("00999"));
const docAn = (await api(`/admin/seguimiento/docentes/${id("andres.torres")}`, { tok: tok.analista })).data.docente?.documento;
ok("R6 · el analista lo ve enmascarado", docAn?.completo === false, JSON.stringify(docAn));
ok("R6 · un documento con apariencia real se rechaza (403)", (await api(`/admin/usuarios/${id("andres.torres")}`, { tok: tok.admin, method: "PUT",
  body: cuerpo(andresAdm, { tipo_documento: "CC", numero_documento: "1020304050" }) })).status === 403);

// ── Escrituras PROHIBIDAS (no cambian nada) ──
const prohibidas = [
  ["coordinación no gestiona usuarios", "coordinacion", "POST", "/admin/usuarios", { nombre: "X", apellido: "Y", correo: "x.y@proysocial.local", rol: "docente" }],
  ["perfiles nuevos no aprueban entregables", "gestor", "PUT", "/admin/reportes-revision/1", { estado_revision: "aprobado" }],
  ["perfiles nuevos no aprueban entregables", "analista", "PUT", "/admin/reportes-revision/1", { estado_revision: "aprobado" }],
  ["perfiles nuevos no aprueban entregables", "auxiliar", "PUT", "/admin/reportes-revision/1", { estado_revision: "aprobado" }],
  ["perfiles nuevos no aprueban entregables", "coordinacion", "PUT", "/admin/reportes-revision/1", { estado_revision: "aprobado" }],
  ["no se crean usuarios con correo real", "admin", "POST", "/admin/usuarios", { nombre: "P", apellido: "R", correo: "persona@cun.edu.co", rol: "docente" }],
  ["no se cambia el rol de los nueve perfiles", "admin", "PUT", `/admin/usuarios/${id("maria.rodriguez")}`, cuerpo(usr("maria.rodriguez"), { rol: "admin" })],
  ["no se inactivan los nueve perfiles", "admin", "PUT", `/admin/usuarios/${id("gestor")}`, cuerpo(usr("gestor"), { estado: "inactivo" })],
  ["no se elimina nada", "admin", "DELETE", `/admin/usuarios/${id("laura.gomez")}`, null],
  ["no se cambia el semestre activo", "admin", "PUT", `/admin/semestres/${activo}/activar`, {}],
  ["no se edita el calendario", "admin", "PUT", `/admin/semestres/${activo}`, { fecha_inicio: "2026-01-01" }],
  ["no se procesan correos", "admin", "POST", "/admin/correos/procesar", {}],
  ["no se importan matrices", "admin", "POST", "/admin/importaciones/confirmar", {}],
];
for (const [n, k, m, r, b] of prohibidas) {
  const x = await api(r, { tok: tok[k], method: m, body: b ?? undefined });
  ok(`prohibido · ${n} (${k}) → 403`, x.status === 403, `${x.status} ${x.data.error ?? ""}`);
}

if (escritura) {
  const maria = id("maria.rodriguez");
  const analista = id("analista");
  const put = (responsable_id, motivo) => api("/admin/responsables/asignaciones", { tok: tok.coordinacion, method: "PUT",
    body: { docente_id: maria, tipo: "analista", responsable_id, motivo } });
  const a = await put(analista, "Prueba de humo del entorno de pruebas públicas");
  const b = await put(null, "Fin de la prueba de humo del entorno de pruebas públicas");
  ok("permitido · R2 coordinación asigna y retira un analista a María (con motivo)", a.status === 200 && b.status === 200, `${a.status}/${b.status}`);
  const hist = await api(`/admin/responsables/historial?docente_id=${maria}`, { tok: tok.coordinacion });
  ok("R2 · el cambio queda en el historial", hist.status === 200 && JSON.stringify(hist.data).includes("Prueba de humo"));
  const doc = andresAdm?.documento;
  const x = await api(`/admin/usuarios/${id("andres.torres")}`, { tok: tok.admin, method: "PUT",
    body: cuerpo(andresAdm, { tipo_documento: doc?.tipo, numero_documento: doc?.numero }) });
  ok("permitido · R6 el administrador técnico guarda un documento ficticio", x.status === 200, `${x.status} ${x.data.error ?? ""}`);
  const perfil = await api(`/docente/${maria}/perfil`, { tok: tok["maria.rodriguez"] });
  const link = perfil.data.link_drive ?? perfil.data.perfil?.link_drive ?? "";
  const y = await api(`/docente/${maria}/info-contacto`, { tok: tok["maria.rodriguez"], method: "PUT", body: { link_drive: link } });
  ok("permitido · la docente guarda su información de contacto", y.status === 200, `${y.status} ${y.data.error ?? ""}`);
}

console.log(res.join("\n"));
const f = res.filter((l) => l.startsWith("FALLA")).length;
console.log(`\n${res.length - f} OK · ${f} FALLA`);
process.exit(f ? 1 : 0);
