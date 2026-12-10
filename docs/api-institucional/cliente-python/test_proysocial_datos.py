"""Pruebas del cliente (sin red: servidor HTTP local que imita la API). Ejecutar: python -m unittest -v test_proysocial_datos.py

Prueba extremo a extremo opcional contra la API real (local o desplegada): defina PROYSOCIAL_E2E=1 y las variables del cliente
(PROYSOCIAL_API_URL, PROYSOCIAL_CREDENCIAL, …). Opcionalmente PROYSOCIAL_E2E_DOC="CC:0099900101" para probar la búsqueda.
"""
import base64
import csv
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import proysocial_datos as pd  # noqa: E402


def jwt_falso(exp=None, sub="lector"):
    b = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
    return f"{b({'alg': 'RS256'})}.{b({'sub': sub, 'exp': exp or int(time.time()) + 3600})}.firma"


class Estado:
    def __init__(self):
        self.peticiones = []  # (método, ruta con query, cuerpo, authorization)
        self.token_valido = None
        self.fallar_429 = 0
        self.fallar_500 = 0
        self.personas = [{"id": str(i), "numero_documento": f"00999{i:05d}", "tipo_documento": "CC", "programa": {"id": "3", "nombre": "P"},
                          "semestres_asociados": ["2026B"], "documento_registrado": True} for i in range(1, 2502)]


def servidor(estado):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def responder(self, codigo, cuerpo, encabezados=None):
            datos = json.dumps(cuerpo).encode()
            self.send_response(codigo)
            self.send_header("content-type", "application/problem+json" if codigo >= 400 else "application/json")
            for k, v in (encabezados or {}).items():
                self.send_header(k, v)
            self.send_header("content-length", str(len(datos)))
            self.end_headers()
            self.wfile.write(datos)

        def comun(self, metodo):
            largo = int(self.headers.get("content-length") or 0)
            cuerpo = self.rfile.read(largo).decode() if largo else None
            estado.peticiones.append((metodo, self.path, cuerpo, self.headers.get("authorization")))
            if self.headers.get("authorization") != f"Bearer {estado.token_valido}":
                return self.responder(401, {"codigo": "no_autenticado", "title": "No autenticado", "status": 401, "correlacion_id": "c1"})
            if estado.fallar_429:
                estado.fallar_429 -= 1
                return self.responder(429, {"codigo": "limite_excedido", "title": "Límite", "status": 429}, {"Retry-After": "1"})
            if estado.fallar_500:
                estado.fallar_500 -= 1
                return self.responder(500, {"codigo": "error_interno", "title": "Error", "status": 500})
            from urllib.parse import parse_qs, urlsplit
            u = urlsplit(self.path)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            ruta = u.path.replace("/integraciones/v1", "")
            if metodo == "GET" and ruta == "/meta":
                return self.responder(200, {"datos": {"entorno": "sintetico", "version_contrato": "1.0.0", "semestre_activo": "2026B", "consumidor": {"id": "datos-cun-lector"}}})
            if metodo == "GET" and ruta == "/personas":
                lim = int(q.get("limite", 200))
                desde = int(q.get("cursor", 0))
                pagina = estado.personas[desde:desde + lim]
                hay = desde + lim < len(estado.personas)
                return self.responder(200, {"datos": pagina, "paginacion": {"limite": lim, "siguiente_cursor": str(desde + lim) if hay else None, "hay_mas": hay}})
            if metodo == "GET" and ruta == "/indicadores/semestre":
                return self.responder(200, {"datos": {"docentes": 3, "metricas": {"total": 10}}})
            if metodo == "GET" and ruta == "/indicadores/responsables" and q.get("tipo") == "pasante":
                return self.responder(503, {"codigo": "esquema_pendiente", "title": "Pendiente", "status": 503})
            if metodo == "GET" and ruta == "/personas/7":
                return self.responder(200, {"datos": estado.personas[6]})
            if metodo == "POST" and ruta == "/personas/buscar":
                b = json.loads(cuerpo)
                p = next((x for x in estado.personas if x["numero_documento"] == b["numero_documento"] and x["tipo_documento"] == b["tipo_documento"]), None)
                return self.responder(200, {"datos": p}) if p else self.responder(404, {"codigo": "no_encontrado", "title": "No encontrado", "status": 404})
            if metodo == "GET":
                return self.responder(200, {"datos": [{"id": "1"}], "paginacion": {"limite": 1000, "siguiente_cursor": None, "hay_mas": False}})
            return self.responder(405, {"codigo": "metodo_no_permitido", "title": "Método", "status": 405})

        def do_GET(self):
            self.comun("GET")

        def do_POST(self):
            self.comun("POST")

    s = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s


class CredencialContada(pd.Credencial):
    def __init__(self, estado, **kw):
        super().__init__(**kw)
        self.estado, self.emitidos = estado, 0

    def _emitir(self):
        self.emitidos += 1
        t = jwt_falso(sub=f"t{self.emitidos}")
        self.estado.token_valido = t
        return t


class PruebasCliente(unittest.TestCase):
    def setUp(self):
        self.estado = Estado()
        self.srv = servidor(self.estado)
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"
        self.cred = CredencialContada(self.estado)
        self.esperas = []
        self.c = pd.ClienteProySocial(self.url, self.cred, dormir=self.esperas.append)
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        self.srv.shutdown()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_url_normalizada_y_https_obligatorio(self):
        self.assertEqual(pd.normalizar_url("https://x.run.app"), ("https://x.run.app/integraciones/v1", "https://x.run.app"))
        self.assertEqual(pd.normalizar_url("https://x.run.app/integraciones/v1/")[0], "https://x.run.app/integraciones/v1")
        with self.assertRaises(ValueError):
            pd.normalizar_url("http://x.run.app")
        pd.normalizar_url("http://localhost:4100")

    def test_paginacion_completa_sin_duplicados(self):
        filas = self.c.listar("personas")
        self.assertEqual(len(filas), 2501)
        self.assertEqual(len({f["id"] for f in filas}), 2501)
        self.assertEqual(sum(1 for p in self.estado.peticiones if p[1].startswith("/integraciones/v1/personas")), 3, "3 páginas de 1000")
        self.assertIn("limite=1000", self.estado.peticiones[0][1])

    def test_token_reutilizado_y_renovado_ante_401(self):
        self.c.meta()
        self.c.meta()
        self.assertEqual(self.cred.emitidos, 1, "reutiliza el token vigente")
        self.estado.token_valido = "revocado"  # el servidor deja de aceptar el token actual
        self.c.meta()
        self.assertEqual(self.cred.emitidos, 2, "renueva una vez ante 401")

    def test_renovacion_antes_del_vencimiento(self):
        reloj = [time.time()]
        cred = CredencialContada(self.estado, reloj=lambda: reloj[0])
        cred.token()
        reloj[0] += 3600 - pd.MARGEN_RENOVACION_S + 1
        cred.token()
        self.assertEqual(cred.emitidos, 2)

    def test_reintentos_429_y_500_respetan_retry_after(self):
        self.estado.fallar_429, self.estado.fallar_500 = 2, 1
        self.assertEqual(self.c.meta()["entorno"], "sintetico")
        self.assertEqual(self.esperas[:2], [1.0, 1.0])
        self.assertEqual(len(self.esperas), 3)

    def test_errores_problem_json(self):
        c = pd.ClienteProySocial(self.url, pd.CredencialToken(jwt_falso()), dormir=lambda s: None)
        with self.assertRaises(pd.ErrorApi) as e:
            c.meta()
        self.assertEqual((e.exception.status, e.exception.codigo, e.exception.correlacion_id), (401, "no_autenticado", "c1"))

    def test_busqueda_por_documento_va_en_el_cuerpo_nunca_en_la_url(self):
        p = self.c.buscar_persona("CC", "0099900007")
        self.assertEqual(p["id"], "7")
        self.assertIsNone(self.c.buscar_persona("CC", "99900007"), "sin ceros es otro documento")
        posts = [x for x in self.estado.peticiones if x[0] == "POST"]
        self.assertEqual(len(posts), 2)
        for metodo, ruta, cuerpo, _ in posts:
            self.assertEqual(ruta, "/integraciones/v1/personas/buscar")
            self.assertNotIn("99900007", ruta)
            self.assertIsInstance(json.loads(cuerpo)["numero_documento"], str)
        with self.assertRaises(TypeError):
            self.c.buscar_persona("CC", 99900007)
        with self.assertRaises(ValueError):
            self.c.listar("personas", numero_documento="0099900007")
        with self.assertRaises(ValueError):
            self.c.obtener("personas", "CC0099900007")

    def test_descarga_csv_conserva_documentos_como_texto(self):
        r = self.c.descargar("personas", os.path.join(self.tmp, "p.csv"), "csv")
        self.assertEqual(r["registros"], 2501)
        with open(os.path.join(self.tmp, "p.csv"), encoding="utf-8") as f:
            filas = list(csv.DictReader(f))
        self.assertEqual(filas[0]["numero_documento"], "0099900001")
        self.assertEqual(filas[0]["programa.nombre"], "P")
        self.assertEqual(json.loads(filas[0]["semestres_asociados"]), ["2026B"])
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "p.csv.parcial")))

    def test_descarga_fallida_no_deja_archivo_completo(self):
        c = pd.ClienteProySocial(self.url, self.cred, dormir=lambda s: None, reintentos=0)
        self.estado.fallar_500 = 0
        destino = os.path.join(self.tmp, "x.jsonl")
        self.estado.token_valido = None
        cred = pd.CredencialToken(jwt_falso())
        c.credencial = cred
        with self.assertRaises(pd.ErrorApi):
            c.descargar("personas", destino)
        self.assertFalse(os.path.exists(destino))
        self.assertFalse(os.path.exists(destino + ".parcial"), "no queda el archivo parcial")

    def test_descargar_todo_con_manifiesto(self):
        m = self.c.descargar_todo(self.tmp)
        nombres = {a["archivo"] for a in m["archivos"]}
        self.assertIn("personas.jsonl", nombres)
        self.assertIn("entregables_2026B.jsonl", nombres)
        self.assertIn("indicadores_semestre_2026B.jsonl", nombres)
        self.assertEqual(m["semestres"], ["2026B"])
        self.assertEqual(m["entorno"], "sintetico")
        self.assertTrue(any("esquema_pendiente" in a for a in m["avisos"]), "un 503 esquema_pendiente se informa y no aborta")
        with open(os.path.join(self.tmp, "manifest.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["archivos"][0]["sha256"], m["archivos"][0]["sha256"])
        texto = json.dumps(m)
        self.assertNotIn("0099900001", texto, "el manifiesto no contiene documentos")

    def test_comando_gcloud_oficial(self):
        cmd = pd.comando_gcloud("lector@p.iam.gserviceaccount.com", "https://svc-1.us-east1.run.app")
        self.assertEqual(cmd[1:3], ["auth", "print-identity-token"])
        self.assertIn("--impersonate-service-account=lector@p.iam.gserviceaccount.com", cmd)
        self.assertIn("--audiences=https://svc-1.us-east1.run.app", cmd)
        self.assertIn("--include-email", cmd)

    def test_credencial_comando_y_error_sin_filtrar_token(self):
        ok = pd.CredencialComando([sys.executable, "-c", f"print('{jwt_falso()}')"])
        self.assertEqual(ok.token().count("."), 2)
        mal = pd.CredencialComando([sys.executable, "-c", "import sys; sys.stderr.write('ERROR: Permission iam.serviceAccounts.getOpenIdToken denied'); sys.exit(1)"])
        with self.assertRaises(RuntimeError) as e:
            mal.token()
        self.assertIn("getOpenIdToken", str(e.exception))

    def test_credencial_gcp_metadata(self):
        capturado = {}

        class Resp(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        def abrir(req, timeout):
            capturado["url"], capturado["flavor"] = req.full_url, req.headers.get("Metadata-flavor")
            return Resp(jwt_falso().encode())

        t = pd.CredencialGCP("https://svc-1.us-east1.run.app", abrir=abrir).token()
        self.assertEqual(t.count("."), 2)
        self.assertIn("audience=https%3A%2F%2Fsvc-1.us-east1.run.app", capturado["url"])
        self.assertIn("format=full", capturado["url"])
        self.assertEqual(capturado["flavor"], "Google")

    def test_credencial_desde_entorno(self):
        self.assertIsInstance(pd.credencial_desde_entorno("a", {"PROYSOCIAL_CUENTA_LECTORA": "x@y"}), pd.CredencialGcloud)
        self.assertIsInstance(pd.credencial_desde_entorno("a", {"PROYSOCIAL_CREDENCIAL": "gcp"}), pd.CredencialGCP)
        with self.assertRaises(ValueError):
            pd.credencial_desde_entorno("a", {"PROYSOCIAL_CREDENCIAL": "gcloud"})
        with self.assertRaises(ValueError):
            pd.credencial_desde_entorno("a", {"PROYSOCIAL_CREDENCIAL": "apikey"})


@unittest.skipUnless(os.environ.get("PROYSOCIAL_E2E") == "1", "defina PROYSOCIAL_E2E=1 para probar contra la API real")
class PruebasExtremoAExtremo(unittest.TestCase):
    def test_flujo_completo(self):
        c = pd._cliente_desde_entorno()
        meta = c.meta()
        self.assertEqual(meta["autorizacion"], "integracion_lectura_completa")
        tmp = tempfile.mkdtemp()
        try:
            m = c.descargar_todo(tmp, semestres=os.environ.get("PROYSOCIAL_E2E_SEMESTRES", "todos"))
            conteos = {a["archivo"]: a["registros"] for a in m["archivos"]}
            print("\n" + json.dumps({"entorno": m["entorno"], "conteos": conteos}, ensure_ascii=False, indent=1), file=sys.stderr)
            self.assertGreater(conteos["personas.jsonl"], 0)
            calidad = json.loads(open(os.path.join(tmp, "calidad_documentos.jsonl"), encoding="utf-8").readline())
            self.assertIsInstance(calidad, dict)
            for archivo in [a for a in conteos if a.startswith("entregables_")]:
                ids = [json.loads(l)["id"] for l in open(os.path.join(tmp, archivo), encoding="utf-8")]
                self.assertEqual(len(ids), len(set(ids)), f"{archivo} sin duplicados")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        doc = os.environ.get("PROYSOCIAL_E2E_DOC")
        if doc:
            tipo, numero = doc.split(":", 1)
            p = c.buscar_persona(tipo, numero)
            self.assertIsNotNone(p)
            self.assertEqual(p["numero_documento"], numero)


if __name__ == "__main__":
    unittest.main()
