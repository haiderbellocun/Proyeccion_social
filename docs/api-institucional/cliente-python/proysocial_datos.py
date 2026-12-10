#!/usr/bin/env python3
"""Cliente de la API institucional de ProySocial (solo lectura) para el equipo de Datos de la CUN.

Un solo archivo, sin dependencias obligatorias (biblioteca estándar de Python 3.9+). `google-auth` es opcional (modo «google-auth»).

Uso rápido (ver GUIA_INICIO_RAPIDO.md):

    set PROYSOCIAL_API_URL=https://proysocial-integraciones-piloto-806151784585.us-east1.run.app
    set PROYSOCIAL_CUENTA_LECTORA=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com
    python proysocial_datos.py meta
    python proysocial_datos.py descargar-todo --salida datos_proysocial

Credenciales (variable PROYSOCIAL_CREDENCIAL):
    gcloud       (por omisión) personas del grupo autorizado: `gcloud auth print-identity-token --impersonate-service-account=<cuenta
                 lectora> --audiences=<audiencia> --include-email`. Requiere `gcloud auth login` con la cuenta institucional.
    google-auth  igual que «gcloud» pero con la librería google-auth y las credenciales ADC (`gcloud auth application-default login`).
    gcp          procesos que corren en GCP (Cloud Run, Composer, VM): token de SU cuenta de servicio desde el metadata server.
    comando      cualquier comando que imprima un ID token vigente (PROYSOCIAL_TOKEN_COMANDO), p. ej. Workload Identity Federation.
    token        token fijo en PROYSOCIAL_TOKEN (solo pruebas locales; no se renueva).

Seguridad: el número de documento NUNCA va en la URL (la búsqueda usa POST /personas/buscar), el cliente no escribe tokens ni documentos
en sus mensajes, exige https (salvo localhost) y no guarda credenciales en disco.
"""
from __future__ import annotations

import argparse
import base64
import csv
import getpass
import hashlib
import json
import os
import shlex
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Iterable, Iterator, List, Optional, Tuple

VERSION = "1.0.0"
PREFIJO_API = "/integraciones/v1"
LIMITE_PAGINA = 1000
MARGEN_RENOVACION_S = 300  # renueva el token 5 min antes de su vencimiento
NOMBRES_DOCUMENTO_PROHIBIDOS = {"numero_documento", "documento", "numero", "num_documento", "cedula"}
HOSTS_LOCALES = {"localhost", "127.0.0.1", "::1"}

# Recursos de lista que no dependen del semestre (se descargan completos).
RECURSOS_GENERALES = ["semestres", "escuelas", "programas", "grupos", "plantillas", "personas", "iniciativas", "responsables", "evidencias"]
# Recursos por semestre.
RECURSOS_POR_SEMESTRE = ["entregables", "indicadores/docentes", "indicadores/grupos"]
TIPOS_RESPONSABLE = ["analista", "gestor", "pasante"]


class ErrorApi(Exception):
    """Respuesta de error de la API (application/problem+json). Nunca incluye documentos ni tokens."""

    def __init__(self, status: int, codigo: Optional[str], titulo: str, correlacion_id: Optional[str] = None, detalle: Optional[str] = None):
        self.status, self.codigo, self.titulo, self.correlacion_id, self.detalle = status, codigo, titulo, correlacion_id, detalle
        super().__init__(f"HTTP {status} {codigo or ''}: {titulo}" + (f" (correlacion_id={correlacion_id})" if correlacion_id else ""))


# ───────────────────────── Credenciales ─────────────────────────

def vencimiento_token(token: str) -> float:
    """Lee `exp` del JWT (sin verificar la firma: eso lo hace la API). Si no se puede leer, asume 5 minutos."""
    try:
        carga = token.split(".")[1]
        carga += "=" * (-len(carga) % 4)
        return float(json.loads(base64.urlsafe_b64decode(carga))["exp"])
    except Exception:  # noqa: BLE001
        return time.time() + 300


class Credencial:
    """Obtiene y renueva ID tokens. Las subclases implementan `_emitir()`."""

    renovable = True

    def __init__(self, reloj: Callable[[], float] = time.time):
        self._token: Optional[str] = None
        self._vence = 0.0
        self._reloj = reloj

    def token(self, forzar: bool = False) -> str:
        if forzar or not self._token or self._reloj() > self._vence - MARGEN_RENOVACION_S:
            t = self._emitir().strip()
            if not t or t.count(".") != 2:
                raise RuntimeError(f"{type(self).__name__}: no se obtuvo un ID token válido.")
            self._token, self._vence = t, vencimiento_token(t)
        return self._token

    def _emitir(self) -> str:  # pragma: no cover - abstracto
        raise NotImplementedError


class CredencialComando(Credencial):
    """Ejecuta un comando que imprime un ID token en stdout (gcloud, WIF, etc.)."""

    def __init__(self, comando: List[str], **kw):
        super().__init__(**kw)
        if not comando:
            raise ValueError("Comando de token vacío.")
        self.comando = comando

    def _emitir(self) -> str:
        r = subprocess.run(self.comando, capture_output=True, text=True, timeout=120)
        if r.returncode != 0:
            # Se muestra solo la última línea de stderr (gcloud explica ahí la causa, p. ej. falta de permiso de suplantación).
            ultima = (r.stderr or "").strip().splitlines()[-1:] or ["sin detalle"]
            raise RuntimeError(f"El comando de token falló (código {r.returncode}): {ultima[0][:300]}")
        return r.stdout


def comando_gcloud(cuenta_lectora: str, audiencia: str) -> List[str]:
    """Comando oficial para obtener un ID token suplantando la cuenta lectora (requiere permiso del grupo autorizado)."""
    ejecutable = shutil.which("gcloud") or "gcloud"
    return [ejecutable, "auth", "print-identity-token", f"--impersonate-service-account={cuenta_lectora}", f"--audiences={audiencia}",
            "--include-email", "--quiet", "--verbosity=error"]


class CredencialGcloud(CredencialComando):
    def __init__(self, cuenta_lectora: str, audiencia: str, **kw):
        if not cuenta_lectora:
            raise ValueError("Defina PROYSOCIAL_CUENTA_LECTORA (cuenta de servicio lectora que su grupo puede suplantar).")
        super().__init__(comando_gcloud(cuenta_lectora, audiencia), **kw)


class CredencialGoogleAuth(Credencial):
    """Suplantación con google-auth y las credenciales ADC del usuario (`gcloud auth application-default login`)."""

    def __init__(self, cuenta_lectora: str, audiencia: str, **kw):
        super().__init__(**kw)
        try:
            import google.auth  # type: ignore
            from google.auth import impersonated_credentials  # type: ignore
            from google.auth.transport.requests import Request  # type: ignore
        except ImportError as e:  # pragma: no cover - depende del entorno
            raise RuntimeError("Instale google-auth y requests (pip install google-auth requests) o use PROYSOCIAL_CREDENCIAL=gcloud.") from e
        if not cuenta_lectora:
            raise ValueError("Defina PROYSOCIAL_CUENTA_LECTORA.")
        origen, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
        destino = impersonated_credentials.Credentials(source_credentials=origen, target_principal=cuenta_lectora,
                                                       target_scopes=["https://www.googleapis.com/auth/cloud-platform"], lifetime=3600)
        self._id = impersonated_credentials.IDTokenCredentials(destino, target_audience=audiencia, include_email=True)
        self._request = Request

    def _emitir(self) -> str:
        self._id.refresh(self._request())
        return self._id.token


class CredencialGCP(Credencial):
    """Procesos en GCP: ID token de la cuenta de servicio del propio proceso (metadata server)."""

    URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity"

    def __init__(self, audiencia: str, abrir: Callable = urllib.request.urlopen, **kw):
        super().__init__(**kw)
        self.audiencia, self._abrir = audiencia, abrir

    def url(self) -> str:
        return f"{self.URL}?{urllib.parse.urlencode({'audience': self.audiencia, 'format': 'full'})}"

    def _emitir(self) -> str:
        req = urllib.request.Request(self.url(), headers={"Metadata-Flavor": "Google"})
        with self._abrir(req, timeout=10) as r:
            return r.read().decode("utf-8")


class CredencialToken(Credencial):
    """Token fijo (pruebas locales o un token pegado a mano). No se puede renovar."""

    renovable = False

    def __init__(self, token: str, **kw):
        super().__init__(**kw)
        if not token:
            raise ValueError("Defina PROYSOCIAL_TOKEN.")
        self._fijo = token

    def token(self, forzar: bool = False) -> str:
        return self._fijo.strip()


def credencial_desde_entorno(audiencia: str, env: Optional[Dict[str, str]] = None) -> Credencial:
    env = dict(os.environ if env is None else env)
    modo = env.get("PROYSOCIAL_CREDENCIAL", "gcloud").strip().lower()
    cuenta = env.get("PROYSOCIAL_CUENTA_LECTORA", "").strip()
    if modo == "gcloud":
        return CredencialGcloud(cuenta, audiencia)
    if modo == "google-auth":
        return CredencialGoogleAuth(cuenta, audiencia)
    if modo == "gcp":
        return CredencialGCP(audiencia)
    if modo == "comando":
        cmd = env.get("PROYSOCIAL_TOKEN_COMANDO", "").strip()
        return CredencialComando(shlex.split(cmd, posix=os.name != "nt"))
    if modo == "token":
        return CredencialToken(env.get("PROYSOCIAL_TOKEN", ""))
    raise ValueError(f"PROYSOCIAL_CREDENCIAL desconocida: {modo} (gcloud, google-auth, gcp, comando, token).")


# ───────────────────────── Cliente ─────────────────────────

def normalizar_url(url: str) -> Tuple[str, str]:
    """Devuelve (base de la API, audiencia por omisión = origen del servicio). Exige https salvo en localhost."""
    p = urllib.parse.urlsplit(url.strip())
    if p.scheme not in ("https", "http") or not p.hostname:
        raise ValueError("PROYSOCIAL_API_URL debe ser una URL https://…")
    if p.scheme == "http" and p.hostname not in HOSTS_LOCALES:
        raise ValueError("Solo se permite http:// en localhost; use https://.")
    origen = f"{p.scheme}://{p.netloc}"
    ruta = p.path.rstrip("/")
    if not ruta.endswith(PREFIJO_API):
        ruta = ruta + PREFIJO_API
    return origen + ruta, origen


def _sin_documento_en_parametros(filtros: Dict[str, Any]) -> None:
    for k in filtros:
        if str(k).lower() in NOMBRES_DOCUMENTO_PROHIBIDOS:
            raise ValueError(f"El filtro «{k}» no se puede enviar en la URL. Use buscar_persona() (POST /personas/buscar).")


class ClienteProySocial:
    def __init__(self, url: str, credencial: Credencial, *, timeout: float = 120, reintentos: int = 6,
                 dormir: Callable[[float], None] = time.sleep, aviso: Callable[[str], None] = lambda m: None):
        self.base, self.audiencia = normalizar_url(url)
        self.credencial, self.timeout, self.reintentos, self._dormir, self._aviso = credencial, timeout, reintentos, dormir, aviso
        self._semestres_cache: List[str] = []

    # — transporte —
    def _solicitar(self, metodo: str, ruta: str, params: Optional[Dict[str, Any]] = None, cuerpo: Optional[dict] = None) -> dict:
        params = {k: v for k, v in (params or {}).items() if v is not None}
        _sin_documento_en_parametros(params)
        url = f"{self.base}/{ruta.lstrip('/')}"
        if params:
            url += "?" + urllib.parse.urlencode({k: (",".join(map(str, v)) if isinstance(v, (list, tuple)) else str(v)) for k, v in params.items()})
        datos = json.dumps(cuerpo).encode("utf-8") if cuerpo is not None else None
        renovado = False
        espera = 2.0
        for intento in range(self.reintentos + 1):
            encabezados = {"Authorization": f"Bearer {self.credencial.token()}", "Accept": "application/json",
                           "User-Agent": f"proysocial-datos-python/{VERSION}"}
            if datos is not None:
                encabezados["Content-Type"] = "application/json"
            req = urllib.request.Request(url, data=datos, method=metodo, headers=encabezados)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as r:
                    return json.loads(r.read().decode("utf-8") or "null")
            except urllib.error.HTTPError as e:
                texto = e.read().decode("utf-8", "replace")
                try:
                    p = json.loads(texto)
                except ValueError:
                    p = {}
                if e.code == 401 and not renovado and self.credencial.renovable:
                    renovado = True
                    self.credencial.token(forzar=True)
                    continue
                if e.code in (429, 503) and intento < self.reintentos:
                    s = _segundos(e.headers.get("Retry-After"), espera)
                    self._aviso(f"HTTP {e.code}: reintento en {s:.0f} s")
                    self._dormir(s)
                    espera = min(espera * 2, 60)
                    continue
                if e.code in (500, 502, 504) and intento < self.reintentos:
                    self._aviso(f"HTTP {e.code}: reintento en {espera:.0f} s")
                    self._dormir(espera)
                    espera = min(espera * 2, 60)
                    continue
                if e.code == 403 and not p:
                    raise ErrorApi(403, "iam_denegado", "Cloud Run rechazó la identidad (falta roles/run.invoker o la audiencia no es la del servicio).") from None
                raise ErrorApi(e.code, p.get("codigo"), p.get("title") or e.reason or "Error", p.get("correlacion_id"), p.get("detail")) from None
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                if intento < self.reintentos:
                    self._aviso(f"Error de red ({type(e).__name__}): reintento en {espera:.0f} s")
                    self._dormir(espera)
                    espera = min(espera * 2, 60)
                    continue
                raise
        raise RuntimeError("Reintentos agotados.")  # pragma: no cover

    # — consultas —
    def meta(self) -> dict:
        return self._solicitar("GET", "meta")["datos"]

    def obtener(self, recurso: str, identificador: str) -> dict:
        identificador = str(identificador)
        if not identificador.replace(":", "").isdigit():
            raise ValueError("Use ids numéricos (o «docente:plantilla» en entregables). Para documentos use buscar_persona().")
        return self._solicitar("GET", f"{recurso}/{urllib.parse.quote(identificador, safe=':')}")["datos"]

    def consultar(self, recurso: str, **filtros) -> dict:
        """Respuesta completa (datos + paginacion + meta) de una sola petición."""
        return self._solicitar("GET", recurso, filtros)

    def paginar(self, recurso: str, limite: int = LIMITE_PAGINA, **filtros) -> Iterator[dict]:
        """Recorre TODAS las páginas de un recurso (hasta hay_mas = false). No cambie los filtros entre páginas."""
        params = dict(filtros, limite=limite)
        while True:
            r = self._solicitar("GET", recurso, params)
            datos = r.get("datos")
            if isinstance(datos, dict):  # recursos de un solo objeto
                yield datos
                return
            yield from datos
            pag = r.get("paginacion") or {}
            if not pag.get("hay_mas"):
                return
            params["cursor"] = pag["siguiente_cursor"]

    def listar(self, recurso: str, **filtros) -> List[dict]:
        return list(self.paginar(recurso, **filtros))

    def buscar_persona(self, tipo_documento: str, numero_documento: str) -> Optional[dict]:
        """Busca por tipo + número (POST; el número viaja en el cuerpo). Devuelve None si no existe."""
        if not isinstance(numero_documento, str):
            raise TypeError("numero_documento debe ser texto (str): como número se perderían los ceros iniciales.")
        try:
            return self._solicitar("POST", "personas/buscar", cuerpo={"tipo_documento": str(tipo_documento), "numero_documento": numero_documento})["datos"]
        except ErrorApi as e:
            if e.status == 404:
                return None
            raise

    def buscar_personas(self, pares: Iterable[Tuple[str, str]]) -> Iterator[Tuple[str, str, Optional[dict]]]:
        for tipo, numero in pares:
            yield tipo, numero, self.buscar_persona(tipo, numero)

    def semestre_activo(self) -> Optional[str]:
        return self.meta().get("semestre_activo")

    # — descargas —
    def descargar(self, recurso: str, destino: str, formato: str = "jsonl", **filtros) -> Dict[str, Any]:
        """Descarga un recurso completo a un archivo (escritura atómica: o queda completo o no queda)."""
        if formato not in ("jsonl", "csv", "json"):
            raise ValueError("formato: jsonl, csv o json")
        os.makedirs(os.path.dirname(os.path.abspath(destino)) or ".", exist_ok=True)
        temporal = destino + ".parcial"
        n = 0
        try:
            with open(temporal, "w", encoding="utf-8", newline="") as f:
                if formato == "csv":
                    n = _escribir_csv(f, self.paginar(recurso, **filtros))
                elif formato == "json":
                    filas = list(self.paginar(recurso, **filtros))
                    json.dump(filas, f, ensure_ascii=False)
                    n = len(filas)
                else:
                    for fila in self.paginar(recurso, **filtros):
                        f.write(json.dumps(fila, ensure_ascii=False) + "\n")
                        n += 1
        except BaseException:
            if os.path.exists(temporal):
                os.remove(temporal)
            raise
        _mover(temporal, destino)
        return {"recurso": recurso, "filtros": filtros, "archivo": os.path.basename(destino), "registros": n, "sha256": _sha256(destino)}

    def descargar_todo(self, directorio: str, semestres: str = "activo", formato: str = "jsonl",
                       progreso: Callable[[str], None] = lambda m: None) -> Dict[str, Any]:
        """Descarga todo el catálogo de negocio y escribe manifest.json con conteos y huellas."""
        os.makedirs(directorio, exist_ok=True)
        inicio = datetime.now(timezone.utc)
        meta = self.meta()
        ext = "csv" if formato == "csv" else "jsonl"
        archivos: List[Dict[str, Any]] = []
        avisos: List[str] = []

        def bajar(recurso: str, nombre: str, **filtros):
            try:
                r = self.descargar(recurso, os.path.join(directorio, f"{nombre}.{ext}"), formato=formato, **filtros)
            except ErrorApi as e:
                if e.status == 503 and e.codigo == "esquema_pendiente":
                    avisos.append(f"{recurso}: no disponible en esta base ({e.codigo}).")
                    return
                raise
            archivos.append(r)
            progreso(f"{nombre}: {r['registros']} registros")

        for recurso in RECURSOS_GENERALES:
            bajar(recurso, recurso)
        bajar("calidad/documentos", "calidad_documentos")
        for codigo in self._semestres(semestres):
            for recurso in RECURSOS_POR_SEMESTRE:
                bajar(recurso, f"{recurso.replace('/', '_')}_{codigo}", semestre=codigo)
            bajar("indicadores/semestre", f"indicadores_semestre_{codigo}", semestre=codigo)
            for tipo in TIPOS_RESPONSABLE:
                bajar("indicadores/responsables", f"indicadores_responsables_{tipo}_{codigo}", semestre=codigo, tipo=tipo)
        manifiesto = {
            "cliente": f"proysocial-datos-python/{VERSION}", "api": self.base, "entorno": meta.get("entorno"),
            "version_contrato": meta.get("version_contrato"),
            "consumidor": (meta.get("consumidor") or {}).get("id"), "inicio": inicio.isoformat(), "fin": datetime.now(timezone.utc).isoformat(),
            "semestres": self._semestres_cache, "archivos": archivos, "avisos": avisos,
            "nota": "Cada página es una consulta nueva: no hay instantánea consistente entre páginas (ver contrato).",
        }
        with open(os.path.join(directorio, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifiesto, f, ensure_ascii=False, indent=2)
        return manifiesto

    def _semestres(self, seleccion: str) -> List[str]:
        if seleccion == "todos":
            codigos = [s["codigo"] for s in self.paginar("semestres")]
        elif seleccion == "activo":
            activo = self.semestre_activo()
            codigos = [activo] if activo else []
        else:
            codigos = [c.strip() for c in seleccion.split(",") if c.strip()]
        self._semestres_cache = codigos
        return codigos


def _mover(origen: str, destino: str) -> None:
    """Renombra el archivo parcial al definitivo. Si el sistema bloquea el renombrado (algunos antivirus o carpetas temporales en
    Windows), copia y borra el parcial: el archivo definitivo solo aparece cuando la descarga terminó."""
    try:
        os.replace(origen, destino)
    except OSError:
        shutil.copyfile(origen, destino)
        os.remove(origen)


def _segundos(valor: Optional[str], defecto: float) -> float:
    try:
        return max(1.0, min(float(valor), 300.0)) if valor else defecto
    except ValueError:
        return defecto


def _aplanar(fila: dict, prefijo: str = "") -> Dict[str, str]:
    """Aplana objetos anidados (a.b) y serializa listas como JSON. Todos los valores quedan como TEXTO (documentos con ceros intactos)."""
    plano: Dict[str, str] = {}
    for k, v in fila.items():
        clave = f"{prefijo}{k}"
        if isinstance(v, dict):
            plano.update(_aplanar(v, clave + "."))
        elif isinstance(v, list):
            plano[clave] = json.dumps(v, ensure_ascii=False)
        elif v is None:
            plano[clave] = ""
        elif isinstance(v, bool):
            plano[clave] = "true" if v else "false"
        else:
            plano[clave] = str(v)
    return plano


def _escribir_csv(f, filas: Iterable[dict]) -> int:
    escritor = None
    columnas: List[str] = []
    n = 0
    for fila in filas:
        plano = _aplanar(fila)
        if escritor is None:
            columnas = list(plano.keys()) + ["_otros"]
            escritor = csv.DictWriter(f, fieldnames=columnas, extrasaction="ignore")
            escritor.writeheader()
        otros = {k: v for k, v in plano.items() if k not in columnas}
        if otros:
            plano["_otros"] = json.dumps(otros, ensure_ascii=False)
        escritor.writerow(plano)
        n += 1
    return n


def _sha256(ruta: str) -> str:
    h = hashlib.sha256()
    with open(ruta, "rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


# ───────────────────────── Línea de comandos ─────────────────────────

def _cliente_desde_entorno() -> ClienteProySocial:
    url = os.environ.get("PROYSOCIAL_API_URL", "").strip()
    if not url:
        raise SystemExit("Defina PROYSOCIAL_API_URL (URL del servicio de integración).")
    _, origen = normalizar_url(url)
    audiencia = os.environ.get("PROYSOCIAL_AUDIENCIA", "").strip() or origen
    return ClienteProySocial(url, credencial_desde_entorno(audiencia), aviso=lambda m: print(m, file=sys.stderr))


def _filtros(pares: List[str]) -> Dict[str, str]:
    salida = {}
    for p in pares or []:
        if "=" not in p:
            raise SystemExit(f"Filtro inválido «{p}»: use clave=valor.")
        k, v = p.split("=", 1)
        salida[k.strip()] = v.strip()
    return salida


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="proysocial_datos", description="Cliente de la API institucional de ProySocial (solo lectura).")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("meta", help="Comprueba credenciales y muestra entorno, consumidor y límites.")
    p = sub.add_parser("listar", help="Imprime en stdout (JSON por línea) todos los registros de un recurso.")
    p.add_argument("recurso"); p.add_argument("--filtro", action="append", help="clave=valor (repetible)")
    p = sub.add_parser("descargar", help="Descarga un recurso completo a un archivo.")
    p.add_argument("recurso"); p.add_argument("--salida", required=True); p.add_argument("--formato", default="jsonl", choices=["jsonl", "csv", "json"])
    p.add_argument("--filtro", action="append")
    p = sub.add_parser("descargar-todo", help="Descarga todo el catálogo a un directorio con manifest.json.")
    p.add_argument("--salida", required=True); p.add_argument("--formato", default="jsonl", choices=["jsonl", "csv"])
    p.add_argument("--semestres", default="activo", help="activo (por omisión), todos, o lista: 2026B,2026A")
    p = sub.add_parser("buscar", help="Busca UNA persona por documento. El número se pide sin eco (no va en la línea de comandos).")
    p.add_argument("--tipo", required=True, help="CC, CE, TI, PA, PEP, PPT…")
    p = sub.add_parser("buscar-lote", help="Busca personas desde un CSV con columnas tipo_documento,numero_documento.")
    p.add_argument("--entrada", required=True); p.add_argument("--salida", required=True)
    a = ap.parse_args(argv)

    try:
        c = _cliente_desde_entorno()
        if a.cmd == "meta":
            print(json.dumps(c.meta(), ensure_ascii=False, indent=2))
        elif a.cmd == "listar":
            for fila in c.paginar(a.recurso, **_filtros(a.filtro)):
                print(json.dumps(fila, ensure_ascii=False))
        elif a.cmd == "descargar":
            r = c.descargar(a.recurso, a.salida, a.formato, **_filtros(a.filtro))
            print(f"{r['registros']} registros -> {a.salida}", file=sys.stderr)
        elif a.cmd == "descargar-todo":
            m = c.descargar_todo(a.salida, a.semestres, a.formato, progreso=lambda s: print(s, file=sys.stderr))
            total = sum(x["registros"] for x in m["archivos"])
            print(f"Listo: {len(m['archivos'])} archivos, {total} registros, entorno {m['entorno']} -> {a.salida}/manifest.json", file=sys.stderr)
        elif a.cmd == "buscar":
            numero = getpass.getpass("Número de documento (no se muestra): ") if sys.stdin.isatty() else sys.stdin.readline()
            persona = c.buscar_persona(a.tipo, numero.strip())
            if persona is None:
                print("No encontrado.", file=sys.stderr)
                return 3
            print(json.dumps(persona, ensure_ascii=False, indent=2))
        elif a.cmd == "buscar-lote":
            with open(a.entrada, encoding="utf-8-sig", newline="") as f:
                pares = [(r["tipo_documento"].strip(), r["numero_documento"].strip()) for r in csv.DictReader(f)]
            encontrados = 0
            with open(a.salida, "w", encoding="utf-8") as f:
                for tipo, numero, persona in c.buscar_personas(pares):
                    encontrados += persona is not None
                    f.write(json.dumps({"tipo_documento": tipo, "numero_documento": numero, "encontrado": persona is not None, "persona": persona},
                                       ensure_ascii=False) + "\n")
            print(f"{len(pares)} consultas, {encontrados} encontradas -> {a.salida}", file=sys.stderr)
        return 0
    except ErrorApi as e:
        print(f"Error de la API: {e}", file=sys.stderr)
        return 2
    except (RuntimeError, ValueError, TypeError) as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
