"""Ejemplo 2 — Buscar personas por documento SIN poner el número en la URL.

La API recibe el documento en el CUERPO de POST /integraciones/v1/personas/buscar:
    {"tipo_documento": "CC", "numero_documento": "0099900101"}
Cualquier documento en la URL (?numero_documento=…) se rechaza con 400 documento_en_url.

    python ejemplos/buscar_documentos.py                 # pide tipo y número sin eco
    python ejemplos/buscar_documentos.py lote.csv        # CSV con columnas tipo_documento,numero_documento
"""
import csv
import getpass
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import proysocial_datos as pd_api  # noqa: E402

cliente = pd_api._cliente_desde_entorno()

if len(sys.argv) > 1:
    with open(sys.argv[1], newline="", encoding="utf-8-sig") as f:
        # Los números se leen como texto: "0099900101" conserva sus ceros.
        pares = [(fila["tipo_documento"].strip(), fila["numero_documento"].strip()) for fila in csv.DictReader(f)]
    for tipo, numero, persona in cliente.buscar_personas(pares):
        # No imprima el número completo en registros compartidos: aquí solo los 3 últimos dígitos.
        print(f"{tipo} ***{numero[-3:]}: {'id ' + str(persona['id']) if persona else 'no encontrado'}")
else:
    if sys.stdin.isatty():
        tipo = input("Tipo de documento (CC, CE, TI, PA, PEP, PPT): ").strip().upper()
        numero = getpass.getpass("Número de documento (no se muestra): ").strip()
    else:  # tubería o proceso automático: tipo y número en dos líneas de stdin
        tipo, numero = (sys.stdin.readline().strip() for _ in range(2))
        tipo = tipo.upper()
    persona = cliente.buscar_persona(tipo, numero)  # numero debe ser str
    if persona is None:
        print("No encontrado.")
    else:
        print(f"id {persona['id']} · {persona.get('nombre_completo') or persona.get('nombre', '')}")
        for relacion, filas in persona.get("relaciones", {}).items():
            print(f"  {relacion}: {len(filas) if isinstance(filas, list) else filas}")
