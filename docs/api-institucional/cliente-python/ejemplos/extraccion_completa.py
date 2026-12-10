"""Ejemplo 1 — Extracción completa y carga en pandas (opcional).

    set PROYSOCIAL_API_URL=https://proysocial-integraciones-piloto-806151784585.us-east1.run.app
    set PROYSOCIAL_CUENTA_LECTORA=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com
    python ejemplos/extraccion_completa.py C:\\datos\\proysocial

El token se obtiene y renueva solo (gcloud con suplantación). Ningún documento queda en URLs ni en el manifiesto.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import proysocial_datos as pd_api  # noqa: E402

destino = sys.argv[1] if len(sys.argv) > 1 else "salida-proysocial"
cliente = pd_api._cliente_desde_entorno()

meta = cliente.meta()
print(f"Entorno {meta['entorno']} · consumidor {meta['consumidor']['id']} · semestre activo {meta['semestre_activo']}")

# 1) Todo el catálogo: recursos generales + entregables e indicadores de cada semestre, con manifest.json (conteos y sha256).
manifiesto = cliente.descargar_todo(destino, semestres="todos", formato="jsonl")
for archivo in manifiesto["archivos"]:
    print(f"  {archivo['archivo']:<50} {archivo['registros']:>7}")

# 2) Un recurso con filtros, iterando sin guardar en disco (paginación automática).
entregables_activos = sum(1 for _ in cliente.paginar("entregables", semestre=meta["semestre_activo"]))
print(f"Entregables del semestre activo: {entregables_activos}")

# 3) Carga en pandas (si está instalado). Los documentos se leen como texto para no perder ceros a la izquierda.
try:
    import pandas as pd
except ImportError:
    print("pandas no está instalado; los archivos JSONL quedan listos en", destino)
    sys.exit(0)

personas = pd.read_json(os.path.join(destino, "personas.jsonl"), lines=True, dtype={"numero_documento": str})
iniciativas = pd.read_json(os.path.join(destino, "iniciativas.jsonl"), lines=True)
print(personas.shape, iniciativas.shape)
print(json.dumps(manifiesto["entorno"]), "- guarde el entorno con cada carga y no mezcle sintetico con institucional.")
