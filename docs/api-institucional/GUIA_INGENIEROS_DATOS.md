# ProySocial · API institucional de integración — Guía para ingenieros de datos

Estado: **bloques 1 y 2 implementados y probados en local. NO desplegado: la API no está operativa en GCP.** Para que Tecnología la consuma falta la autorización y ejecución del despliegue (ver §6 y §8).

Documentos de referencia: [Arquitectura](../API_INSTITUCIONAL_ARQUITECTURA.md) · [Contrato](../API_INSTITUCIONAL_CONTRATO_PROPUESTO.md) · [Diccionario](../API_INSTITUCIONAL_DICCIONARIO_DATOS.md) · [OpenAPI](openapi-v1.yaml) · [Bruno](bruno/)

---

## 1. Qué ofrece

- API REST **de solo consulta** (`GET`/`HEAD`, más `POST /personas/buscar`, que es una consulta) en `/integraciones/v1`, en un servicio aparte del piloto. No crea, modifica ni borra nada.
- **Lectura completa** para consumidores autorizados (`integracion_lectura_completa`): sin alcances por campo y sin filtros por los roles de ProySocial.
- **Todas las personas** (admin, coordinación, gestor, analista, pasante, docente) con `tipo_documento` y `numero_documento` **completos, como texto**.
- Extracción completa paginada **sin tope de volumen**.

| Recurso (✅ implementado) | Uso típico |
|---|---|
| `GET /personas` | Carga completa de personas; filtros por rol, estado, programa, escuela, grupo, semestre, tipo de documento, fechas |
| `GET /personas/{id}` | Detalle con responsables (historial), docentes asignados, asignaciones de grupo e iniciativas |
| `POST /personas/buscar` | Cruce puntual por la llave tipo + número, **con el número en el cuerpo** |
| `GET /calidad/documentos` | Calidad de la llave de cruce (sin datos personales) |
| `GET /semestres`, `/semestres/{codigo}` | Calendario y estado de cada semestre |
| `GET /escuelas`, `/programas`, `/grupos`, `/grupos/{id}`, `/plantillas` | Catálogos de referencia |
| `GET /iniciativas`, `/iniciativas/{id}` | Proyectos, convenios, actividades y capacitaciones, con participantes y cronograma |
| `GET /entregables`, `/entregables/{docente:plantilla}` | Matriz completa del semestre con estados oficiales calculados, incluidos los «no iniciado» sin reporte |
| `GET /responsables` | Asignaciones docente → analista/gestor/pasante, vigentes e historial |
| `GET /evidencias` | Metadatos de las versiones de evidencias (sin enlaces) |
| `GET /indicadores/semestre`, `/docentes`, `/grupos`, `/responsables` | Indicadores iguales a los del panel de seguimiento |
| `GET /meta` | Comprobación de credenciales y límites |

Fuera de v1: `/eventos` (historial de cambios de estado) y la sincronización incremental.

## 2. Autenticación

No hay usuarios ni contraseñas de la API. Se usa un **ID token OIDC** (JWT RS256, válido 1 hora) cuya audiencia es la URL del servicio.

### 2.1 Modalidad A — personas autorizadas (Postman, Bruno, Python, ETL)

Recomendado: suplantar la cuenta de servicio lectora `proysocial-datos-lector`. El permiso de suplantación (`roles/iam.serviceAccountOpenIdTokenCreator`, solo ID tokens) se da a un **Grupo de Google** de Datos, así que dar o quitar acceso es cuestión de pertenecer o no al grupo. La app no registra personas. Detalle y verificación en [COMPATIBILIDAD_IAM_OIDC.md](COMPATIBILIDAD_IAM_OIDC.md); pasos mínimos en [GUIA_INICIO_RAPIDO.md](GUIA_INICIO_RAPIDO.md). El cliente [cliente-python/proysocial_datos.py](cliente-python/proysocial_datos.py) hace todo esto solo (obtiene y renueva el token, pagina y descarga).

```bash
gcloud auth login                                    # con la cuenta institucional
URL=https://proysocial-integraciones-piloto-806151784585.us-east1.run.app
TOKEN=$(gcloud auth print-identity-token \
  --impersonate-service-account=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com \
  --audiences=$URL --include-email)
curl -H "Authorization: Bearer $TOKEN" $URL/integraciones/v1/meta
```

- `--audiences` es **obligatorio**: sin él, el token trae la audiencia genérica de gcloud y se rechaza.
- Envíe el token en `Authorization: Bearer …` (no en `X-Serverless-Authorization`). Cloud Run lo valida en el borde y la API lo vuelve a validar.
- No guarde tokens en scripts, repositorios ni archivos compartidos; pídalos en tiempo de ejecución.

- **Postman/Bruno:** pegue el token como *Bearer Token*, en una variable secreta. Renuévelo cada hora.
- **Power BI:** no obtiene ID tokens de Google de forma nativa. Use una ETL intermedia (Python, Dataflow o Cloud Run Job) que escriba en BigQuery o en archivos, y conecte Power BI a ese destino.

### 2.2 Modalidad B — servicios

- **En GCP** (Cloud Run Job, Composer, Dataflow, VM): ID token del metadata server con la cuenta de servicio del proceso.

```python
import google.auth.transport.requests, google.oauth2.id_token
AUD = "https://proysocial-integraciones-piloto-806151784585.us-east1.run.app"
token = google.oauth2.id_token.fetch_id_token(google.auth.transport.requests.Request(), AUD)
```

Con el cliente Python: `PROYSOCIAL_CREDENCIAL=gcp`. La cuenta del proceso necesita `roles/run.invoker` en el servicio y estar en la lista de consumidores (`scripts/integracion-consumidores.js --proceso=<id>=<correo>:<uniqueId>`). Se registra por `sub` porque el token del metadata server puede no traer `email`.

- **Fuera de GCP:** Workload Identity Federation (AWS, Azure, on-premise con OIDC/SAML) para obtener credenciales de la cuenta de servicio sin llaves JSON. La otra opción es un IdP OIDC institucional agregado a `INTEGRACION_EMISORES`.

### 2.3 Qué se rechaza

| Caso | Respuesta |
|---|---|
| Sin token | 401 |
| Token de la web del piloto o de cualquiera de los nueve perfiles de prueba | 401 |
| Token vencido, de otra audiencia (otro entorno) o de otro emisor | 401 |
| Token válido de una identidad que no es consumidor activo con `integracion_lectura_completa` | 403 |
| PUT, PATCH, DELETE, o POST a cualquier ruta distinta de `/personas/buscar` | 405 |
| Número de documento en la URL (`numero_documento`, `documento`, `numero`, `num_documento`, `cedula`) | 400 `documento_en_url` (sin repetir el número) |

## 3. Extracción completa paginada

Reglas:

1. Pida `limite` de hasta **1000** por página.
2. Repita con `cursor = paginacion.siguiente_cursor` hasta que `hay_mas` sea `false`.
3. **No cambie los filtros** a mitad del recorrido: el cursor queda ligado a ellos y daría `400 cursor_invalido`.
4. El orden es estable (por `id`; en semestres, por `codigo`; en entregables, por `docente_id` y `plantilla_id`). Las filas ya leídas no se repiten. Lo insertado con clave mayor que la posición aparece después; lo insertado detrás, lo eliminado y los cambios en filas ya leídas no se reflejan en esa extracción. **No hay instantánea consistente** entre páginas: para una copia coherente, extraiga en una ventana de baja actividad y compare conteos con `/indicadores/semestre`.
5. Ante `429` o `503`, espere los segundos de `Retry-After` y reintente **la misma** página. Ante `401` (token vencido tras 1 h), renueve el token y reintente.
6. Use como máximo 4 peticiones simultáneas por consumidor. Para extraer más rápido, use páginas más grandes, no más paralelismo.

```python
import time, requests

BASE = "https://<servicio-integraciones>/integraciones/v1"

def extraer(recurso, token_fn, **filtros):
    """Recorre un recurso completo. token_fn() devuelve un ID token vigente."""
    params = {**filtros, "limite": 1000}
    token = token_fn()
    while True:
        r = requests.get(f"{BASE}/{recurso}", params=params, headers={"Authorization": f"Bearer {token}"}, timeout=120)
        if r.status_code in (429, 503):
            time.sleep(int(r.headers.get("Retry-After", "5"))); continue
        if r.status_code == 401:
            token = token_fn(); continue
        r.raise_for_status()
        cuerpo = r.json()
        yield from cuerpo["datos"]
        if not cuerpo["paginacion"]["hay_mas"]:
            return
        params["cursor"] = cuerpo["paginacion"]["siguiente_cursor"]

# Ejemplo: todas las personas, guardando el documento como TEXTO (no como número: se perderían los ceros iniciales)
# import pandas as pd
# df = pd.DataFrame(extraer("personas", obtener_token)).astype({"numero_documento": "string"})

# Cruce puntual por documento: el número va en el CUERPO (nunca en la URL), como texto.
def buscar_por_documento(tipo, numero, token):
    r = requests.post(f"{BASE}/personas/buscar", json={"tipo_documento": tipo, "numero_documento": str(numero)},
                      headers={"Authorization": f"Bearer {token}"}, timeout=30)
    return None if r.status_code == 404 else r.raise_for_status() or r.json()["datos"]

# Matriz completa del semestre (incluye ítems «no iniciado» con persistido = false)
# entregables = list(extraer("entregables", obtener_token, semestre="2026B"))
```

Los indicadores (`/indicadores/*`) ya vienen calculados con la lógica oficial: no los recalcule; si necesita otra cifra, documente la diferencia.

Recomendaciones para el destino:

- `numero_documento` y los `id` son **texto**. No los convierta a número.
- La llave de cruce es `(tipo_documento, numero_documento)`. `CC 0099900123` y `PA 0099900123` son personas distintas.
- `numero_documento = null` significa que el documento no está registrado en ProySocial. No lo complete ni lo invente: repórtelo para corregirlo en la fuente. `GET /calidad/documentos` da los totales.
- Instantes en UTC (`…Z`); fechas de calendario en `YYYY-MM-DD`, que se interpretan en America/Bogota.
- En el entorno `sintetico` (encabezado `ProySocial-Entorno: sintetico`) los documentos son **ficticios** (prefijo `00999`). No los cruce con la planta real.
- v1 ofrece **carga completa bajo demanda**. No hay sincronización incremental: reemplace la copia completa en cada carga.

## 4. Errores

Todas las respuestas de error usan `application/problem+json` con `codigo` y `correlacion_id`. Cite el `correlacion_id` al pedir soporte. Los códigos están en el [contrato §1.4](../API_INSTITUCIONAL_CONTRATO_PROPUESTO.md).

## 5. Ejecución y pruebas locales (equipo ProySocial)

Todo se ejecuta en `backend/`, solo contra bases locales de prueba y con documentos sintéticos.

| Acción | Comando |
|---|---|
| Pruebas unitarias de la API (sin BD) | `npm run test:integraciones` |
| Pruebas con PostgreSQL real y rol de solo lectura (base temporal desechable) | `npm run test:integraciones:db` |
| Regresión del piloto | `npm test` · `npm run test:integration:aislada` · `npm run test:integration:protegidos` |
| Servidor local para Bruno/Postman/Python | `node scripts/integracion-local.js` (crea un rol temporal en `proysocial_test`, imprime tokens de prueba de 1 h y elimina el rol al salir con Ctrl+C o en el siguiente arranque) |
| Ver el GRANT de solo lectura | `node scripts/integracion-grants.js --rol=proysocial_integracion --imprimir` (revisión y campos internos: [PERMISOS_POSTGRESQL.md](PERMISOS_POSTGRESQL.md)) |
| Servidor local que imita a Google (cuenta lectora suplantada, renovación de tokens) | `node scripts/integracion-local.js --simular-google[=segundos]`; luego el cliente Python con `PROYSOCIAL_CREDENCIAL=comando` |
| Pruebas del cliente Python | `cd docs/api-institucional/cliente-python && python -m unittest test_proysocial_datos.py` (e2e contra el servidor local: `PROYSOCIAL_E2E=1`) |
| Usuario PostgreSQL de solo lectura (diagnóstico, crear, permisos, verificar, rotar, revocar, eliminar) | `node scripts/integracion-rol.js --accion=… --rol=… --confirmar-base=…` (simulación sin `--aplicar`; contraseña solo por stdin) |
| Lista de consumidores para el secreto | `node scripts/integracion-consumidores.js --lector=<correo>:<uniqueId> [--proceso=<id>=<correo>:<uniqueId>] --salida=…` |
| Colección Bruno (CLI oficial) | Ver [bruno/README.md](bruno/README.md) |
| Validación formal OpenAPI 3.1 | `cd docs/api-institucional/herramientas && npm ci --ignore-scripts && npm run validar-openapi` |

Las herramientas de desarrollo (validador y CLI de Bruno) viven en `docs/api-institucional/herramientas/`, con su propio `package.json`; no se agregan al backend ni a la imagen.

## 6. Despliegue en GCP (NO ejecutado)

El procedimiento completo, con comandos exactos, permisos IAM, verificación (V1–V14), auditoría, reversión y la lista previa a producción, está en [DESPLIEGUE_PILOTO_GCP.md](DESPLIEGUE_PILOTO_GCP.md). Resumen:

1. Servicio Cloud Run **nuevo** `proysocial-integraciones-piloto`, privado (`--no-allow-unauthenticated`), con la imagen del proyecto y el comando `node backend/src/integraciones/server.js`.
2. Usuario PostgreSQL `proysocial_integracion_piloto` creado **por SQL** con `scripts/integracion-rol.js` (no con `gcloud sql users create`, que concede `cloudsqlsuperuser`); SELECT otorgado por el dueño de las tablas; contraseña solo en Secret Manager.
3. Cuenta de ejecución con `cloudsql.client` (condicionado a la instancia) y acceso solo a sus dos secretos; cuenta lectora con `run.invoker` solo en el servicio; el grupo de Datos con `serviceAccountOpenIdTokenCreator` solo sobre la cuenta lectora.
4. `--max-instances=1` e `INTEGRACION_PGPOOL_MAX=3`: como máximo 3 conexiones a Cloud SQL.

El piloto (`proysocial-piloto`, su URL, sus nueve perfiles y su usuario de BD) y las demás bases de la instancia (SIPRA incluida) no cambian en ningún paso.

## 7. Riesgos y limitaciones

| # | Riesgo o limitación | Mitigación |
|---|---|---|
| R1 | El *request log* de Cloud Run guarda la URL con la *query string* | **Mitigado en código:** la búsqueda va por `POST /personas/buscar` y cualquier documento en la URL se rechaza (400) sin eco. Pendiente: comprobaciones en Cloud Logging tras desplegar (arquitectura §12.2) |
| R2 | La lista de consumidores es estática: los cambios requieren una nueva versión del secreto y redesplegar | Las personas no están en la lista (acceso por grupo). Para revocar de inmediato, retirar `run.invoker` o `serviceAccountOpenIdTokenCreator` en IAM. A futuro, una tabla `integracion_clientes` |
| R3 | La autorización por grupo depende de IAM, no de la app (Google no emite grupos en los tokens y la app no consulta Cloud Identity) | Suplantación de la cuenta lectora, otorgada al grupo. En la auditoría de la app todas las personas aparecen como `datos-cun-lector`; la persona concreta queda en los Data Access logs de IAM (por verificar tras desplegar, V14) |
| R4 | Los límites de peticiones y concurrencia son en memoria y por instancia | `--max-instances=1`, `--concurrency=16`; si hace falta un límite global, API Gateway |
| R5 | El cursor no está firmado | Es intencional: con lectura completa, alterarlo no da acceso a nada nuevo; se valida su forma y su vínculo con el recurso y los filtros |
| R6 | En el entorno sintético los ids no son estables si el piloto se vuelve a sembrar | Documentado; usar la llave de documento para cruces |
| R7 | El semestre de una persona sin historial (sin fase28) depende de su grupo vigente | El filtro también usa el historial y los responsables cuando existen; `esquema` en `/meta` informa qué tablas hay |
| R8 | `creado_en` de `usuarios`, `grupos`, `programas` y `escuelas` es TIMESTAMP sin zona | Se interpreta con la zona de la sesión de PostgreSQL; confirmar la zona de Cloud SQL (P10) |
| R9 | Las extracciones grandes compiten con el portal por Cloud SQL | Pool de 4 por instancia, `max-instances=2`, concurrencia por consumidor 4 y global 16, `statement_timeout` 30 s. Medido en local: 30 000 entregables en ~1,6 s; una escritura concurrente esperó 2 ms (MVCC). Índices `usuarios(grupo_matriz_id)` y `plantilla_entregables(grupo_id)` propuestos, no aplicados |
| R10 | Los agregados de indicadores recorren todo el semestre en memoria (por lotes de 200 docentes) | Medido: ~0,9 s y decenas de MB para 30 000 ítems. Reevaluar con > 5 000 docentes |
| R11 | Las dependencias de desarrollo de `herramientas/` (CLI de Bruno) reportan avisos de `npm audit` | Instaladas con `--ignore-scripts`, fuera del backend y de la imagen; solo se usan en local |
| R12 | Semestres pasados: la población se determina por el grupo actual del docente (igual que el panel) | Se conserva y se declara en el bloque `alcance`; no se inventan datos |

## 8. Estado

### IMPLEMENTADO Y PROBADO (local)

- Servidor independiente con arranque defensivo, modos sintético e institucional con guardas de base (base esperada, nombre de ProySocial, documentos ficticios en sintético).
- Autenticación OIDC RS256; rechazo de anónimos, tokens del piloto, vencidos, de otra audiencia (incluida la genérica de gcloud) y de otro algoritmo. Autorización `integracion_lectura_completa`.
- Personas (lista, por id, búsqueda segura `POST /personas/buscar`), calidad de documentos, semestres, catálogos, plantillas.
- Iniciativas, entregables calculados (con `no_iniciado` virtuales), responsables con historial, evidencias (metadatos) e indicadores de semestre, por docente, por grupo y por responsable, iguales al panel.
- Documentos fuera de URL, cursores, logs, errores y auditoría.
- Paginación estable sin tope de volumen; límites operativos; errores problem+json.
- Entrega para Datos: cliente Python sin dependencias (credenciales con renovación, paginación completa, descarga JSONL/CSV con manifiesto, búsqueda por documento sin URL), guía de inicio rápido, compatibilidad IAM/OIDC verificada, script seguro del usuario PostgreSQL y plan de despliegue.
- Pruebas: 46 unitarias (10 de compatibilidad con tokens de Google), 44 con PostgreSQL (7 del usuario de solo lectura y 5 de permisos mínimos por columna, incluida la equivalencia de respuestas en las 22 operaciones), 14 del cliente Python + extremo a extremo local (incluye igualdad con el panel y volumen de 30 000 ítems), OpenAPI 3.1 válido, Bruno CLI 34/34 peticiones y 50/50 pruebas. Regresión del piloto: 93 + 30 + 121.

### PENDIENTE DE IMPLEMENTAR (fuera de v1)

- `/eventos` (requiere revisar `entregable_eventos.detalle`), OpenAPI servido por la propia API, sincronización incremental (diseño en la arquitectura §7).
- Índices propuestos (migración revisada aparte).

### PENDIENTE DE AUTORIZACIÓN O DESPLIEGUE

- Todo el §6: usuario y GRANT en Cloud SQL, servicio Cloud Run, cuentas de servicio, secretos, IAM, comprobaciones de Cloud Logging; nombre del grupo de Datos; pruebas C1–C10 de [COMPATIBILIDAD_IAM_OIDC.md](COMPATIBILIDAD_IAM_OIDC.md) §4.
- Para el modo institucional, además: base institucional autorizada, autorización de tratamiento de datos (Ley 1581 de 2012), finalidad y retención acordadas con Tecnología.
