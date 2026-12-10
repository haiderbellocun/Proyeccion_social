# ProySocial · API institucional — Inicio rápido para el equipo de Datos

> **Estado:** el servicio piloto **todavía no está desplegado**. Esta guía vale desde que Tecnología confirme el despliegue y te agregue al grupo de Datos. El piloto expone **datos sintéticos** (`entorno: sintetico`), no datos reales.

API de **solo lectura** con 22 operaciones (personas, semestres, catálogos, iniciativas, entregables, responsables, evidencias e indicadores). Contrato: [openapi-v1.yaml](openapi-v1.yaml). Detalle técnico: [GUIA_INGENIEROS_DATOS.md](GUIA_INGENIEROS_DATOS.md).

| Dato | Valor |
|---|---|
| URL | `https://proysocial-integraciones-piloto-806151784585.us-east1.run.app/integraciones/v1` |
| Cuenta lectora (la suplantas, no necesitas llaves) | `proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com` |
| Quién tiene acceso | Los miembros del grupo de Google de Datos. Para entrar o salir, habla con Tecnología; no hay usuarios ni contraseñas de la API |
| Token | ID token de Google, válido 1 hora. El cliente Python lo pide y lo renueva solo |

## 1. Una sola vez

1. Instala [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) y Python 3.9 o superior. El cliente no necesita paquetes adicionales.
2. Inicia sesión con tu cuenta institucional:

   ```bat
   gcloud auth login
   ```

3. Copia la carpeta [cliente-python](cliente-python/) y define dos variables (CMD de Windows; en PowerShell usa `$env:NOMBRE="valor"`):

   ```bat
   set PROYSOCIAL_API_URL=https://proysocial-integraciones-piloto-806151784585.us-east1.run.app
   set PROYSOCIAL_CUENTA_LECTORA=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com
   ```

4. Comprueba el acceso:

   ```bat
   cd cliente-python
   python proysocial_datos.py meta
   ```

   Esperado: `"entorno": "sintetico"`, `"consumidor": {"id": "datos-cun-lector", …}`, `"autorizacion": "integracion_lectura_completa"`.

## 2. Descargar todo

```bat
python proysocial_datos.py descargar-todo --salida C:\datos\proysocial --semestres todos
```

Crea un archivo JSONL por recurso (y entregables e indicadores por semestre), más un `manifest.json` con conteos, sha256, entorno y fecha. Recorre todas las páginas, renueva el token si vence y reintenta si la API pide esperar (429/503). Otras opciones:

| Quiero… | Comando |
|---|---|
| CSV en vez de JSONL (todo como texto: los documentos conservan sus ceros) | `… descargar-todo --salida C:\datos\proysocial --formato csv` |
| Solo el semestre activo (por omisión) o algunos | `--semestres activo` · `--semestres 2026B,2026A` |
| Un recurso | `python proysocial_datos.py descargar personas --salida personas.jsonl` |
| Un recurso con filtros | `python proysocial_datos.py descargar entregables --salida e.csv --formato csv --filtro semestre=2026B` |
| Ver registros en pantalla | `python proysocial_datos.py listar escuelas` |

Desde tu propio código Python: [ejemplos/extraccion_completa.py](cliente-python/ejemplos/extraccion_completa.py) (incluye carga en pandas).

```python
import proysocial_datos as api
cliente = api._cliente_desde_entorno()          # usa PROYSOCIAL_API_URL y PROYSOCIAL_CUENTA_LECTORA
for iniciativa in cliente.paginar("iniciativas"):  # todas las páginas
    ...
```

**Ten en cuenta:**

- Cada archivo es una lectura de ese momento. La descarga completa no es una instantánea única: si alguien edita durante la descarga, dos archivos pueden reflejar momentos distintos. Programa las cargas en horas de poco uso.
- No hay sincronización incremental: cada carga es completa.
- Guarda `entorno` (del manifiesto) con cada carga y nunca mezcles datos `sintetico` con `institucional`.

## 3. Buscar una persona por documento (sin ponerlo en la URL)

El documento viaja en el **cuerpo** de `POST /personas/buscar`; la URL nunca lo lleva. Una URL con `?numero_documento=…` se rechaza (400 `documento_en_url`).

```bat
python proysocial_datos.py buscar --tipo CC
```

El número se pide **sin mostrarse**: no va en la línea de comandos ni en el historial. Responde con la persona y sus relaciones, o con `No encontrado.` (código de salida 3).

En lote, desde un CSV con columnas `tipo_documento,numero_documento`:

```bat
python proysocial_datos.py buscar-lote --entrada documentos.csv --salida resultado.jsonl
```

En código: `cliente.buscar_persona("CC", "0099900101")`. El número va como texto, nunca como entero. Ejemplo completo en [ejemplos/buscar_documentos.py](cliente-python/ejemplos/buscar_documentos.py). Protege `documentos.csv` y `resultado.jsonl` como datos personales.

## 4. Postman o Bruno

1. **Importar:** en Postman, *Import* → [openapi-v1.yaml](openapi-v1.yaml). En Bruno, abre la colección [bruno/](bruno/) y elige el entorno `piloto-gcp`.
2. **Token** (1 hora). Genéralo en una terminal y pégalo en una variable **secreta** (`token`). No lo guardes en la colección ni lo compartas:

   ```bat
   gcloud auth print-identity-token --impersonate-service-account=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com --audiences=https://proysocial-integraciones-piloto-806151784585.us-east1.run.app --include-email
   ```

3. **Autorización:** *Bearer Token* = `{{token}}`, en el encabezado `Authorization`.
4. **Buscar por documento:** `POST {{baseUrl}}/personas/buscar`, *Body* → *raw* → JSON:

   ```json
   { "tipo_documento": "CC", "numero_documento": "0099900101" }
   ```

5. **Paginación:** si la respuesta trae `paginacion.siguiente_cursor`, repite la petición con `?cursor=<ese valor>` hasta que venga `null`. Postman no lo hace solo; para extracciones completas usa el cliente Python.

Con `curl`:

```bat
for /f %t in ('gcloud auth print-identity-token --impersonate-service-account=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com --audiences=https://proysocial-integraciones-piloto-806151784585.us-east1.run.app --include-email') do set TOKEN=%t
curl -H "Authorization: Bearer %TOKEN%" https://proysocial-integraciones-piloto-806151784585.us-east1.run.app/integraciones/v1/semestres
curl -X POST -H "Authorization: Bearer %TOKEN%" -H "Content-Type: application/json" -d "{\"tipo_documento\":\"CC\",\"numero_documento\":\"0099900101\"}" https://proysocial-integraciones-piloto-806151784585.us-east1.run.app/integraciones/v1/personas/buscar
set TOKEN=
```

## 5. Procesos automáticos (ETL programada)

No uses tu cuenta personal ni llaves JSON. Pide a Tecnología una **cuenta de servicio propia** para el proceso; Tecnología la autoriza y la registra.

| Dónde corre | Configuración del cliente |
|---|---|
| En GCP (Cloud Run Job, Composer, VM) con esa cuenta | `set PROYSOCIAL_CREDENCIAL=gcp` (token del metadata server) |
| Fuera de GCP | Workload Identity Federation y `PROYSOCIAL_CREDENCIAL=comando` con `PROYSOCIAL_TOKEN_COMANDO` = el comando que imprime el ID token |
| Equipo con `google-auth` instalado y sin gcloud | `PROYSOCIAL_CREDENCIAL=google-auth` (suplantación de la cuenta lectora con tus credenciales de aplicación) |

**Power BI:** no obtiene tokens de Google por sí mismo. Usa la ETL para escribir en BigQuery o en archivos y conecta Power BI a ese destino.

## 6. Si algo falla

| Mensaje | Qué significa | Qué hacer |
|---|---|---|
| `PERMISSION_DENIED … iam.serviceAccounts.getOpenIdToken` | No estás en el grupo de Datos (o el cambio aún no se aplica) | Pide el acceso a Tecnología; los cambios de grupo pueden tardar unos minutos |
| `Reauthentication required` / `gcloud auth login` | Tu sesión de gcloud venció | `gcloud auth login` |
| `403 iam_denegado` (sin cuerpo JSON) | Cloud Run rechazó el token en el borde | Usa `--audiences` con la URL exacta y la cuenta lectora; no tu token personal |
| `401 no_autenticado` | Token vencido, de otra audiencia o de otro entorno | El cliente renueva solo; en Postman, genera otro token |
| `403 cliente_no_autorizado` | Token válido de una identidad no registrada | Usa la cuenta lectora |
| `400 documento_en_url` | Pusiste un documento en la URL | Usa `buscar` (POST con el documento en el cuerpo) |
| `429` / `503` | Límite de peticiones o servicio arrancando | El cliente espera y reintenta solo |

Para reportar un problema, incluye el `correlacion_id` de la respuesta. **Nunca** envíes el token ni números de documento.
