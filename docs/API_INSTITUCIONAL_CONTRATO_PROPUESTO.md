# ProySocial · API institucional v1 — Contrato

Versión del contrato: **1.0.0** (bloques 1 y 2 implementados y probados en local; **no desplegado**). Incorpora las decisiones definitivas: lectura completa con `integracion_lectura_completa`, documento completo, sin alcances. Especificación de referencia: [api-institucional/openapi-v1.yaml](api-institucional/openapi-v1.yaml) (OpenAPI 3.1).
Colección de pruebas: [api-institucional/bruno/](api-institucional/bruno/).

Base: `https://<servicio-integraciones>/integraciones/v1`. Solo consulta: `GET` y `HEAD`, más la excepción documentada `POST /personas/buscar` (consulta por documento con el número en el cuerpo; no escribe y el usuario PostgreSQL solo tiene SELECT). Cualquier otro método, o un POST a otra ruta, responde `405`. **Ningún número de documento puede ir en la URL** (400 `documento_en_url`).

---

## 1. Convenciones generales

| Tema | Regla |
|---|---|
| Formato | `application/json; charset=utf-8`. Los errores usan `application/problem+json` (RFC 9457). |
| Nombres | `snake_case` en español, coherentes con el modelo de ProySocial |
| Identificadores | **Cadenas opacas.** Hoy son enteros convertidos a texto (`"123"`). En los ítems de matriz se usa `"{docente_id}:{plantilla_id}"`, y en los semestres el `codigo` (`"2026B"`). El consumidor no debe hacer aritmética con ellos. |
| Fechas de calendario | `YYYY-MM-DD` (`DATE`). Se interpretan en **America/Bogota**: fecha límite, fecha de inicio, `hoy`. |
| Instantes | RFC 3339 en **UTC** con `Z` (`2026-11-03T15:42:10Z`) |
| Zona horaria | Cada respuesta con datos calculados incluye `meta.hoy` y `meta.zona_horaria = "America/Bogota"` |
| Nulos | Los campos documentados aparecen siempre; `null` significa «no aplica o no se conoce». Los porcentajes son `null` cuando el denominador es 0. |
| Extensibilidad | El cliente debe ignorar campos desconocidos y tolerar valores nuevos en las enumeraciones marcadas como extensibles |
| Entorno | `meta.entorno`: `sintetico` o `institucional`, más el encabezado `ProySocial-Entorno` |
| Correlación | Encabezado de respuesta `ProySocial-Correlacion-Id`. Si el cliente envía `X-Request-Id` válido (≤ 64 caracteres `[A-Za-z0-9-]`), se reutiliza. |
| Caché HTTP | `Cache-Control: no-store` en todas las respuestas (hay datos personales). Sin `ETag`. |
| Documentos | Nunca en URL, cursores, logs ni auditoría. Búsqueda solo por `POST /personas/buscar`. |
| Consistencia | Cada página es una consulta nueva; no hay instantánea entre páginas (comportamiento ante cambios: arquitectura §12.5). Sin sincronización incremental en v1. |

### 1.1 Envoltura de respuesta

Colección:

```json
{
  "datos": [ … ],
  "paginacion": { "limite": 100, "siguiente_cursor": "eyJ2IjoxLCJrIjpbIjE1MyJdLCJmIjoiOWMxZSJ9.Qm9…", "hay_mas": true },
  "meta": {
    "version_contrato": "1.0.0",
    "entorno": "sintetico",
    "generado_en": "2026-12-10T14:05:22Z",
    "hoy": "2026-12-10",
    "zona_horaria": "America/Bogota",
    "semestre": "2026B"
  }
}
```

Recurso individual: `{ "datos": { … }, "meta": { … } }`.

### 1.2 Paginación con cursor

- Parámetros: `limite` (1–1000, por defecto 200) y `cursor` (opaco).
- **Orden estable y único** por recurso, documentado en cada endpoint:
  - La mayoría se ordena por `id` ascendente.
  - Los entregables, por `(docente_id, numero de plantilla, plantilla_id)`.
  - Los eventos, por `(creado_en, id)`.
- El cursor (base64url) contiene la versión, el recurso, la última clave de orden y una huella de los filtros. **No va firmado:** con lectura completa, alterarlo no da acceso a nada adicional; solo se valida su forma. Reutilizarlo con **otros filtros** o en **otro recurso**, alterarlo o usar otra versión → `400 cursor_invalido`. Los cursores no caducan.
- **No hay tope global de volumen:** se recorre hasta `hay_mas: false`, sea cual sea el total (probado con recorridos completos de 1 a 1000 por página, sin duplicados ni omisiones).
- Es paginación por clave (*keyset*), no por `OFFSET`: si se agregan filas entre páginas, no se duplican ni se saltan filas anteriores al cursor.
- La última página trae `siguiente_cursor: null` y `hay_mas: false`.
- **Entregables:** se pagina por **docentes**. Cada página contiene todos los ítems de un grupo de docentes, con un `limite` de ítems aproximado: la página se corta en el límite de un docente. Así la matriz de un docente nunca queda partida entre páginas.

### 1.3 Filtro por semestre

- `semestre=2026B` (formato `^\d{4}[AB]$`).
- En los recursos del bloque 1 el semestre es un **filtro opcional**: si se omite, se devuelven todos los semestres (extracción completa). En los recursos del bloque 2 que lo exigen (entregables, indicadores) se usará el semestre activo por omisión.
- Formato inválido o parámetro repetido: `400 semestre_invalido`. Semestre inexistente: `404 semestre_no_encontrado`. Es la misma semántica que `semestreAlcance.js`.
- Los recursos marcados «requiere semestre» lo resuelven siempre y lo devuelven en `meta.semestre`.

### 1.4 Errores

```json
{
  "type": "https://proysocial.cun.edu.co/problemas/filtro_invalido",
  "title": "Filtro inválido",
  "status": 400,
  "detail": "El estado debe ser uno de: no_iniciado, borrador, enviado, observado, aprobado.",
  "codigo": "filtro_invalido",
  "instance": "/integraciones/v1/entregables",
  "correlacion_id": "8d0c6f1e-2b5a-4f7e-9d61-3c2f0d6a9b11"
}
```

| HTTP | `codigo` | Cuándo |
|---|---|---|
| 400 | `filtro_invalido`, `semestre_invalido`, `cursor_invalido`, `limite_invalido`, `documento_invalido` | Parámetros mal formados, repetidos o desconocidos (los parámetros desconocidos se **rechazan** para evitar filtros silenciosamente ignorados) |
| 401 | `no_autenticado` | Falta el token, firma inválida, token vencido, `iss` o `aud` incorrectos. Incluye `WWW-Authenticate: Bearer error="invalid_token"`. |
| 403 | `cliente_no_autorizado` | El token es válido pero la identidad no está en la lista de consumidores, está inactiva o no tiene `integracion_lectura_completa`. |
| 404 | `no_encontrado`, `semestre_no_encontrado` | El recurso o la ruta no existe (incluye endpoints ⏳ y todas las rutas del piloto) |
| 405 | `metodo_no_permitido` | Método distinto de GET o HEAD. Incluye `Allow: GET, HEAD`. |
| 406 | `formato_no_soportado` | `Accept` incompatible con JSON |
| 410 | `cursor_expirado` | (E3) El cursor de `/cambios` es anterior a la retención |
| 429 | `limite_excedido` | Incluye `Retry-After` y los encabezados `RateLimit-*` |
| 500 | `error_interno` | Sin detalles internos. Usar `correlacion_id` para soporte. |
| 503 | `esquema_pendiente`, `no_disponible` | Falta un permiso o migración; la consulta superó el tiempo máximo; o se alcanzó la concurrencia global (con `Retry-After`) |

### 1.5 Límites (protecciones operativas; sin tope de volumen total)

| Límite | Valor por omisión |
|---|---|
| Peticiones por consumidor | 600/min por instancia → `429` con `Retry-After` y `RateLimit-*` |
| Peticiones simultáneas | 4 por consumidor → `429`; 16 por instancia → `503` |
| `limite` por página | 200 por omisión, máximo 1000 |
| Valores en `ids` | Máximo 100 |
| Tiempo máximo de consulta | 30 s → `503 no_disponible` |
| Volumen total extraíble | **Sin tope** |

---|---|
| Peticiones por cliente | 120/min (ráfaga de 30) · 20 000/día |
| `limite` por página | Máximo 500 |
| Valores por filtro de lista (`ids=1,2,…`) | Máximo 50 |
| Tiempo máximo de consulta | 15 s → `503 no_disponible` |
| Tamaño de respuesta | Página ≤ ~2 MB (si se supera, se recorta `limite`) |

---

## 2. Recursos y endpoints

**Autorización (decisión definitiva):** todos los endpoints exigen un token OIDC válido de un consumidor activo con el permiso `integracion_lectura_completa`. Con ese permiso se lee **todo**; no hay alcances por recurso ni por campo y no se aplica el alcance de los roles funcionales de ProySocial. Respuestas comunes a todos: `401` (sin token o token inválido/del piloto), `403` (identidad no autorizada), `405` (método distinto de GET/HEAD), `406`, `429`, `503`.

Estado: **✅ implementado y probado en local** · **⛔ retirado** · **⏳ fuera de v1**.

| # | Método y ruta | Estado | Origen | Filtros | Orden / clave del cursor |
|---|---|---|---|---|---|
| 1 | `GET /meta` | ✅ | config + `semestres` | — | — |
| 2 | `GET /personas` | ✅ | `usuarios` + programa + escuela + grupo + historial | `rol` (lista), `estado`, `programa_id`, `escuela_id`, `grupo_id`, `semestre`, `tipo_documento`, `con_documento`, `ids` (≤100), `creado_desde`, `creado_hasta` | `id` |
| 3 | `GET /personas/{id}` | ✅ | ídem + `docente_responsables` + `docente_grupo_matriz` + `proyectos` | — (id `^[1-9]\d{0,9}$`) | — |
| 4 | `POST /personas/buscar` | ✅ | ídem | cuerpo JSON `{tipo_documento, numero_documento}` (texto) | — |
| 4b | `GET /personas/documento` | ⛔ 404 | — | — (cualquier `numero_documento` en la URL → 400) | — |
| 5 | `GET /calidad/documentos` | ✅ | agregados de `usuarios` (sin datos personales) | — | — |
| 6 | `GET /semestres` | ✅ | `semestres` + `semanaActual` | `activo` | `codigo` |
| 7 | `GET /semestres/{codigo}` | ✅ | ídem | — | — |
| 8 | `GET /escuelas` | ✅ | `escuelas` | `ids` | `id` |
| 9 | `GET /programas` | ✅ | `programas` + conteos | `escuela_id`, `ids` | `id` |
| 10 | `GET /grupos` | ✅ | `grupos_matriz` + conteos | `semestre`, `activo`, `tipo_docente`, `ids` | `id` |
| 11 | `GET /grupos/{id}` | ✅ | ídem | — | — |
| 12 | `GET /plantillas` | ✅ | `plantilla_entregables` + calendario del semestre | `grupo_id`, `semestre`, `semana` | `id` |
| 13 | `GET /iniciativas` | ✅ | `proyectos` + `proyecto_docentes` + conteos | `semestre` (cruce de fechas), `tipo`, `estado`, `docente_id` (responsable o participante), `programa_id`, `ids`, `creado_desde/hasta` | `id` |
| 14 | `GET /iniciativas/{id}` | ✅ | ídem + `proyecto_semanas` (cronograma) | — | — |
| 15 | `GET /entregables` | ✅ | `loadMatrixForDocentes` por lotes + `clasificarItem` (incluye `no_iniciado` virtuales) | `semestre` (activo por omisión), `docente_id`, `grupo_id`, `programa_id`, `escuela_id`, `plantilla_id`, `estado` (+`vencido`, `pendiente`), `semana`, `persistido` | `(docente_id, plantilla_id)` |
| 16 | `GET /entregables/{docente:plantilla}` | ✅ | ídem | — | — |
| 17 | `GET /responsables` | ✅ | `docente_responsables` (vigentes e historial; sin motivos) | `semestre`, `tipo`, `vigente`, `docente_id`, `responsable_id` | `id` |
| 18 | `GET /evidencias` | ✅ | `entregable_evidencias` (**solo metadatos**; sin url, url_clave, drive_id ni título) | `semestre`, `docente_id`, `entregable_id`, `plantilla_id`, `estado`, `tipo_enlace` | `id` |
| 19 | `GET /indicadores/semestre` | ✅ | `calcularMetricas` + `avanceAcumulado` + `evolucionAcumulada` + `construirAlcance` (igual a `/admin/seguimiento`) | `semestre`, `docente_id`, `grupo_id`, `programa_id`, `escuela_id`, `semana` | — (un objeto) |
| 20 | `GET /indicadores/docentes` | ✅ | ídem por docente | ídem | `docente_id` |
| 21 | `GET /indicadores/grupos` | ✅ | ídem por grupo (incluye inactivos con `activo`) | `semestre`, `programa_id`, `escuela_id` | una página |
| 22 | `GET /indicadores/responsables` | ✅ | ídem + `mapaResponsables` (igual a `por_responsable`) | `semestre`, `tipo`, `programa_id`, `escuela_id`, `grupo_id` | una página |
| 23 | `GET /eventos` | ⏳ fuera de v1 | `entregable_eventos` (`detalle` con URL y `drive_id`: requiere revisión) | — | — |
| 24 | `GET /cambios` | ⏳ no prometido en v1 | outbox futuro (§7 de la arquitectura) | — | — |

Mientras tanto, las relaciones administrativas (responsables con historial, docentes asignados, asignaciones de grupo, iniciativas) se obtienen por persona en `GET /personas/{id}`.

### 2.1 Personas — campos

| Campo | Tipo | Descripción |
|---|---|---|
| `id` | string | Identificador interno (entero como texto) |
| `nombre`, `apellido`, `nombre_completo` | string | — |
| `correo` | string | Correo institucional normalizado |
| `tipo_documento` | string \| null | `CC`, `CE`, `TI`, `PA`, `PPT`, `PEP`. `null` si no está registrado |
| `numero_documento` | string \| null | **Completo, como texto**, normalizado por la aplicación (mayúsculas, sin espacios, puntos ni guiones). Conserva ceros iniciales. `null` si no está registrado. Nunca se inventa ni se completa |
| `documento_registrado` | boolean | `true` si hay tipo y número |
| `rol` | string | admin, coordinacion, gestor, analista, pasante, docente |
| `estado` | string | `activo` / `inactivo` |
| `regional` | string \| null | — |
| `tipo_docente` | string \| null | `ANTIGUO`/`NUEVO` para docentes; `null` para otros roles |
| `programa` | objeto \| null | `{id, nombre, codigo}` |
| `escuela` | objeto \| null | `{id, nombre}` (del programa) |
| `grupo_vigente` | objeto \| null | `{id, nombre, semestre}` |
| `semestres_asociados` | string[] | Semestres por grupo vigente, historial de grupos (fase28) y asignaciones de responsables como docente o responsable (fase29) |
| `creado_en` | string | Instante RFC 3339 UTC |
| `relaciones` | objeto | Solo en `/personas/{id}` y `/personas/documento`: `responsables[]` (historial completo con `vigente`, `inicio`, `fin`), `docentes_asignados[]` (por semestre y tipo, si la persona es responsable), `asignaciones_grupo[]` (o `null` sin fase28), `iniciativas[]` (`rol`: responsable/colaborador) |

**Llave de cruce:** `tipo_documento + numero_documento`. El mismo número con distinto tipo son **documentos distintos** (`/calidad/documentos` los cuenta en `mismo_numero_con_distinto_tipo`). La búsqueda normaliza la entrada con las mismas reglas de la aplicación: `cc` + `00999-00123` encuentra `CC 0099900123`, pero `99900123` (sin ceros) **no**.

**Filtro `semestre` en personas:** incluye a quien tenga el grupo vigente en ese semestre, lo haya tenido según el historial (fase28) o figure en `docente_responsables` de ese semestre como docente o responsable.

**Datos sintéticos:** en el entorno `sintetico` los documentos son ficticios (prefijo `00999` en las pruebas públicas). No deben cruzarse con la planta real.

---

## 3. Ejemplos de respuesta

Los datos de los ejemplos son **sintéticos** (documentos ficticios con prefijo 00999).

### 3.1 `GET /meta`

```json
{
  "datos": {
    "servicio": "ProySocial · API institucional de integración (solo lectura)",
    "version_contrato": "1.0.0",
    "entorno": "sintetico",
    "consumidor": { "id": "tecnologia-etl", "tipo": "servicio" },
    "autorizacion": "integracion_lectura_completa",
    "semestre_activo": "2026B",
    "esquema": { "responsables": true, "historial_grupos": true },
    "limites": { "peticiones_por_minuto": 600, "concurrencia_por_consumidor": 4, "limite_maximo_por_pagina": 1000, "volumen_total": "sin tope" },
    "recursos_implementados": ["GET /meta", "GET /personas", "GET /personas/{id}", "GET /personas/documento", "GET /calidad/documentos", "GET /semestres", "GET /semestres/{codigo}", "GET /escuelas", "GET /programas", "GET /grupos", "GET /grupos/{id}", "GET /plantillas"]
  },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22.000Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota" }
}
```

### 3.2 `GET /semestres/2026B`

```json
{
  "datos": { "codigo": "2026B", "fecha_inicio": "2026-08-03", "fecha_fin": "2026-11-29", "numero_semanas": 16, "activo": true,
             "estado": "cerrado", "semana_actual": null, "grupos": 12, "grupos_activos": 12, "docentes_grupo_vigente": 180,
             "creado_en": "2026-07-01T13:00:00Z" },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22.000Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota" }
}
```

`estado`: `futuro`, `en_curso`, `cerrado` o `sin_calendario`, calculado con `semanaActual` en America/Bogota.

### 3.3 `GET /personas?rol=docente&semestre=2026B&limite=2`

```json
{
  "datos": [
    {
      "id": "12", "nombre": "María", "apellido": "Rodríguez", "nombre_completo": "María Rodríguez",
      "correo": "maria.rodriguez@proysocial.local",
      "tipo_documento": "CC", "numero_documento": "0099900123", "documento_registrado": true,
      "rol": "docente", "estado": "activo", "regional": "Bogotá", "tipo_docente": "ANTIGUO",
      "programa": { "id": "3", "nombre": "Administración de Empresas", "codigo": "ADM" },
      "escuela": { "id": "1", "nombre": "Escuela de Ciencias Administrativas" },
      "grupo_vigente": { "id": "18", "nombre": "Grupo 1 - Antiguo 24h", "semestre": "2026B" },
      "semestres_asociados": ["2026A", "2026B"],
      "creado_en": "2026-02-02T14:10:00Z"
    },
    {
      "id": "13", "nombre": "Andrés", "apellido": "Pérez", "nombre_completo": "Andrés Pérez",
      "correo": "andres.perez@proysocial.local",
      "tipo_documento": null, "numero_documento": null, "documento_registrado": false,
      "rol": "docente", "estado": "activo", "regional": null, "tipo_docente": "NUEVO",
      "programa": null, "escuela": null,
      "grupo_vigente": { "id": "19", "nombre": "Grupo 2 - Nuevo 12h", "semestre": "2026B" },
      "semestres_asociados": ["2026B"],
      "creado_en": "2026-08-04T15:00:00Z"
    }
  ],
  "paginacion": { "limite": 2, "siguiente_cursor": "eyJ2IjoxLCJyIjoicGVyc29uYXMiLCJrIjoxMywiZiI6IjRiNWE5YzFlMGQyZjNhNmIifQ", "hay_mas": true },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22.000Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota", "semestre": "2026B" }
}
```

### 3.4 `POST /personas/buscar`

```http
POST /integraciones/v1/personas/buscar
Authorization: Bearer <ID token>
Content-Type: application/json

{"tipo_documento":"CC","numero_documento":"0099900101"}
```

Respuesta: igual que un elemento de 3.3, más:

```json
"relaciones": {
  "responsables": [
    { "id": "7", "tipo": "analista", "semestre": "2026B", "vigente": true, "inicio": "2026-08-05T13:00:00Z", "fin": null,
      "responsable": { "id": "40", "nombre_completo": "Analista de Prueba", "rol": "analista" } }
  ],
  "docentes_asignados": [],
  "asignaciones_grupo": [
    { "id": "31", "grupo": { "id": "18", "nombre": "Grupo 1 - Antiguo 24h", "semestre": "2026B" }, "vigente": true,
      "desde": "2026-08-03T05:00:00Z", "hasta": null, "origen": "asignacion", "certeza": "confirmada" }
  ],
  "iniciativas": [ { "id": "55", "titulo": "Huerta comunitaria", "tipo": "proyecto", "estado": "activo", "rol": "responsable" } ]
}
```

Sin coincidencia: `404 no_encontrado`. Tipo o número mal formados, número como número JSON, campos extra o JSON malformado: `400 documento_invalido`. Cuerpo > 1 KB: `413`. Otro `Content-Type`: `415`. `GET` u otros métodos sobre la ruta: `405` (`Allow: POST`). Ningún error repite el número.

### 3.5 `GET /calidad/documentos`

```json
{
  "datos": {
    "personas": 210, "con_documento": 196, "sin_documento": 14, "incompletos": 0, "no_normalizados": 0,
    "con_prefijo_ficticio_pruebas": 196,
    "duplicados_tipo_numero": { "grupos": 0, "personas": 0 },
    "mismo_numero_con_distinto_tipo": 0,
    "por_rol": [ { "rol": "docente", "personas": 180, "con_documento": 170 } ],
    "por_tipo": [ { "tipo": "CC", "personas": 190 }, { "tipo": "PA", "personas": 6 } ],
    "llave_de_cruce": "tipo_documento + numero_documento (texto normalizado: mayúsculas, sin espacios, puntos ni guiones; se conservan ceros iniciales)",
    "nota": "Entorno sintético: los documentos son ficticios (prefijo 00999 en las pruebas públicas) y no deben cruzarse con la planta real."
  },
  "meta": { "…": "…" }
}
```

### 3.6 Error de autenticación con un token del piloto

```http
HTTP/1.1 401 Unauthorized
Content-Type: application/problem+json
WWW-Authenticate: Bearer realm="proysocial-integraciones", error="invalid_token"

{ "type": "https://proysocial.cun.edu.co/problemas/no_autenticado", "title": "No autenticado", "status": 401,
  "detail": "Token ausente, inválido, vencido o emitido para otra audiencia.", "codigo": "no_autenticado",
  "instance": "/integraciones/v1/personas", "correlacion_id": "…" }
```

El mensaje es el mismo para cualquier causa. La causa precisa (`algoritmo_no_permitido`, `token_del_piloto`, `vencido`, …) solo queda en la auditoría (`causa_rechazo`).

### 3.7 Bloque 2 — forma implementada y diseño de referencia de la Fase 1

Los campos **implementados** de cada recurso del bloque 2 son los del OpenAPI (`Entregable`, `Iniciativa`, `Responsable`, `Evidencia`, `Metricas`, `Indicador*`) y del diccionario §6. Ejemplo real (abreviado) de `GET /entregables?semestre=2026B&docente_id=12&limite=2`:

```json
{ "datos": [
  { "id": "12:301", "docente_id": "12", "plantilla_id": "301", "grupo_id": "18", "semestre": "2026B", "numero": 1,
    "categoria": "Capacitación", "semana": 1, "entregable": "Acta de inicio", "horas": 2, "fecha_inicio": "2026-08-03",
    "fecha_limite": "2026-08-09", "estado": "aprobado", "persistido": true, "reporte_id": "3021", "reportado": true,
    "aprobado": true, "vencido": false, "exigible": true, "entrega_tardia": false, "evidencias_registradas": 1,
    "tiene_comentario_revision": false, "num_envios": 1, "fecha_primer_envio": "2026-08-06", "excepcion_id": null,
    "iniciativa": { "id": "55", "titulo": "Huerta comunitaria", "tipo": "proyecto", "fuente": "propia" } },
  { "id": "12:302", "estado": "no_iniciado", "persistido": false, "reporte_id": null, "vencido": true, "...": "..." } ],
  "paginacion": { "limite": 2, "siguiente_cursor": "eyJ2Ijox…", "hay_mas": true },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "hoy": "2026-12-10", "zona_horaria": "America/Bogota", "semestre": "2026B" } }
```

Los ejemplos siguientes son el **diseño original de la Fase 1** y se conservan como referencia; donde difieran del OpenAPI, manda el OpenAPI (p. ej. `/eventos` no existe en v1).

#### 3.7.1 `GET /entregables?semestre=2026B&docente_id=12&limite=100`

```json
{
  "datos": [
    {
      "id": "12:845",
      "docente_id": "12",
      "plantilla_id": "845",
      "grupo_id": "18",
      "semestre": "2026B",
      "numero": 7,
      "entregable": "Elaborar la Nota concepto preliminar y presupuesto del Proyecto para revisión y aprobación",
      "categoria": "Proyectos",
      "categoria_normalizada": "proyecto",
      "fase": "Planeación",
      "mes": "Septiembre",
      "semana": 6,
      "fecha_inicio": "2026-09-07",
      "fecha_limite": "2026-09-13",
      "horas": 4.0,
      "requiere_evidencia": true,
      "tipo_evidencia": "drive",
      "tiene_excepcion": false,
      "estado": "observado",
      "vencido": true,
      "exigible": true,
      "entrega_tardia": false,
      "requiere_accion_docente": true,
      "reporte": {
        "id": "3021",
        "primer_envio_en": "2026-09-12T21:14:03Z",
        "ultimo_envio_en": "2026-09-12T21:14:03Z",
        "num_envios": 1,
        "revisado_en": "2026-09-15T14:02:11Z",
        "aprobado_en": null,
        "problema_acceso_en": null,
        "evidencia_exenta": false,
        "porcentaje_avance": 80,
        "transversal": false,
        "evidencias_vigentes": 1
      },
      "iniciativa": { "id": "77", "titulo": "Emprendimiento comunitario Kennedy", "tipo": "proyecto", "relacion": "demostrada" }
    },
    {
      "id": "12:846",
      "docente_id": "12",
      "plantilla_id": "846",
      "grupo_id": "18",
      "semestre": "2026B",
      "numero": 8,
      "entregable": "Difusión de la pieza comunicacional - Correo enviado al actor externo",
      "categoria": "Proyectos",
      "categoria_normalizada": "proyecto",
      "fase": "Ejecución",
      "mes": "Septiembre",
      "semana": 7,
      "fecha_inicio": "2026-09-14",
      "fecha_limite": "2026-09-20",
      "horas": 2.0,
      "requiere_evidencia": true,
      "tipo_evidencia": "drive",
      "tiene_excepcion": false,
      "estado": "no_iniciado",
      "vencido": true,
      "exigible": true,
      "entrega_tardia": false,
      "requiere_accion_docente": true,
      "reporte": null,
      "iniciativa": { "id": "77", "titulo": "Emprendimiento comunitario Kennedy", "tipo": "proyecto", "relacion": "inferida" }
    }
  ],
  "paginacion": { "limite": 100, "siguiente_cursor": null, "hay_mas": false },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota", "semestre": "2026B" }
}
```

Comentarios de revisión (texto libre): pendientes de la revisión específica antes del bloque 2. Nunca se publican el texto del reporte, la URL ni la justificación de exención sin esa revisión.

#### 3.7.2 `GET /eventos?semestre=2026B&entregable_id=3021`

```json
{
  "datos": [
    { "id": "9001", "entregable_id": "3021", "docente_id": "12", "plantilla_id": "845", "tipo": "envio",
      "estado_anterior": "borrador", "estado_nuevo": "enviado", "actor": { "id": "12", "tipo": "docente" },
      "envio_numero": 1, "evidencias_ids": ["5501"], "creado_en": "2026-09-12T21:14:03Z" },
    { "id": "9050", "entregable_id": "3021", "docente_id": "12", "plantilla_id": "845", "tipo": "observacion",
      "estado_anterior": "enviado", "estado_nuevo": "observado", "actor": { "id": "1", "tipo": "administrativo" },
      "envio_numero": 1, "evidencias_ids": ["5501"], "creado_en": "2026-09-15T14:02:11Z" }
  ],
  "paginacion": { "limite": 100, "siguiente_cursor": null, "hay_mas": false },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota", "semestre": "2026B" }
}
```

#### 3.7.3 `GET /evidencias?semestre=2026B&entregable_id=3021`

```json
{
  "datos": [
    { "id": "5501", "entregable_id": "3021", "docente_id": "12", "plantilla_id": "845", "iniciativa_id": "77", "semestre": "2026B",
      "tipo_enlace": "drive_archivo", "estado": "vigente", "envio_numero": 1,
      "creado_en": "2026-09-12T21:13:40Z", "reemplazada_en": null, "creado_por_id": "12" }
  ],
  "paginacion": { "limite": 100, "siguiente_cursor": null, "hay_mas": false },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota", "semestre": "2026B" }
}
```

Decisión definitiva: **solo metadatos**. `url`, `drive_id` y `titulo` no se exponen sin revisión específica.

#### 3.7.4 `GET /responsables?semestre=2026B&tipo=analista&vigente=true`

```json
{
  "datos": [
    { "id": "210", "semestre": "2026B", "tipo": "analista", "vigente": true,
      "docente": { "id": "12", "nombre_completo": "María Rodríguez" },
      "responsable": { "id": "40", "nombre_completo": "Analista de Prueba", "estado": "activo" },
      "inicio": "2026-08-05T13:00:00Z", "fin": null, "actualizado_en": "2026-08-05T13:00:00Z" }
  ],
  "paginacion": { "limite": 100, "siguiente_cursor": null, "hay_mas": false },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota", "semestre": "2026B" }
}
```

Sin fase29: `503` con `codigo: "esquema_pendiente"`.

#### 3.7.5 `GET /indicadores/semestre?semestre=2026B`

```json
{
  "datos": {
    "semestre": "2026B",
    "calculado_en": "2026-12-10T14:05:22Z",
    "poblacion": { "docentes": 4, "entregables": 312 },
    "resumen": {
      "total": 312, "reportados": 140, "aprobados": 96, "enviados_pendientes_revision": 44, "observados": 18,
      "borradores": 22, "no_iniciados": 132, "vencidos": 150, "exigibles": 290,
      "pct_reportado": 44.9, "pct_aprobado": 30.8, "pct_esperado": 92.9,
      "brecha": -194, "brecha_pct": -62.1,
      "cumplimiento_exigible": 33.1, "cumplimiento_reportado_exigible": 48.3,
      "semaforo": "rojo",
      "horas_programadas": 960.0, "horas_reportadas": 430.5, "horas_aprobadas": 300.0
    },
    "avance_acumulado": {
      "semana_corte": 16, "fecha_corte": "2026-11-22", "estado_periodo": "cerrado",
      "real_pct": 30.8, "reportado_pct": 44.9, "esperado_pct": 92.9, "brecha_pp": -62.1,
      "programados_a_la_fecha": 312,
      "de_programados": { "aprobados": 96, "en_revision": 44, "pendientes": 22, "vencidos": 150 },
      "tendencia": { "delta_pp": 0.0, "sentido": "se_mantiene", "comparada_con_semana": 15 }
    },
    "alcance": {
      "criterio": {
        "entregables": "plantilla → grupo → semestre (vínculo almacenado); sin plantilla: solo por fechas…",
        "docentes": "asignación vigente: el grupo actual del docente pertenece al semestre (no existe historia de asignación)",
        "exigibles": "fecha límite del entregable ≤ hoy (America/Bogota); en semestres futuros no hay exigibles"
      },
      "docentes_sin_grupo": 0,
      "reportes_fuera_de_matriz_vigente": 0,
      "entregables_atribuidos_por_fecha": 0,
      "entregables_sin_semestre": 0,
      "entregables_semestre_ambiguo": 0,
      "advertencias": []
    },
    "definiciones_url": "/integraciones/v1/catalogos/indicadores"
  },
  "meta": { "version_contrato": "1.0.0", "entorno": "sintetico", "generado_en": "2026-12-10T14:05:22Z", "hoy": "2026-12-10", "zona_horaria": "America/Bogota", "semestre": "2026B" }
}
```

Las cifras de este ejemplo son ilustrativas. Las reales deben coincidir con `/admin/seguimiento` (prueba C-IND-1).

## 4. Pruebas

### 4.1 Implementadas y en verde (bloques 1 y 2, 2026-12-10)

| Suite | Comando | Pruebas | Qué cubre |
|---|---|---|---|
| `backend/test/integraciones/unidad.test.js` | `npm run test:integraciones` | 36 | Bloque 1 (arranque defensivo, tokens del piloto y ataques de token, caché JWKS, autorización, cursor, parámetros, 405, 401 sin tocar la base, 429, auditoría) **más**: base esperada obligatoria y coincidente; modo sintético solo con bases sintéticas, institucional nunca con ellas, ninguna base ajena (SIPRA, `postgres`…); audiencia genérica de gcloud rechazada; `POST /personas/buscar` como única operación POST (401 sin token, 405 GET/PUT/PATCH/DELETE, 405 POST a otras rutas, 415, 413, número JSON → 400, campos extra → 400); documentos en la URL → 400 antes de autenticar, sin eco, y **captura de `console.*` y auditoría sin el número**; contrato OpenAPI = operaciones publicadas |
| `backend/test/integration/integraciones.integration.test.js` | `npm run test:integraciones:db` (base temporal desechable) | 32 | Bloque 1 con PostgreSQL real y rol SELECT **más**: modos contra la base real (institucional rechaza la base sintética, base esperada distinta, documento sin prefijo ficticio → rechazo con solo el conteo); búsqueda POST (normalización, mismo número con otro tipo, sin ceros = otro documento, 7 cuerpos inválidos); documentos completos solo para autorizados (401/403 sin documento en la respuesta); **indicadores de semestre iguales a `consultarSeguimiento`** con 6 combinaciones de filtros y semana de corte (tarjetas, vencidos, `avance_acumulado`, `evolucion_acumulada`, `alcance`); **por docente, grupo y responsable iguales** a la tabla, `por_grupo` y `por_responsable`; **entregables iguales a `loadMatrixForDocentes`** con páginas de 7, 50 y 1000 (sin duplicados, orden estable, estados, vencidos, fechas con excepción, `no_iniciado` virtuales, filas históricas, colaborador); filtros calculados = métricas; evidencias y entregables sin URL, `drive_id`, títulos ni textos libres; iniciativas, responsables con historial; cursores de 6 recursos sin documentos y ligados a recurso/filtros; inserciones y eliminaciones durante la extracción; **volumen 30 000 entregables** con tiempos, escritura concurrente no bloqueada y plan de consulta; compatibilidad de `loadMatrixForDocentes({docenteIds})` |
| Regresión del piloto | `npm test`, `npm run test:integration:aislada`, `npm run test:integration:protegidos` | 93 + 30 + 121 | Sin cambios de comportamiento tras el cambio compatible de `loadMatrixForDocentes` |
| OpenAPI formal | `cd docs/api-institucional/herramientas && npm run validar-openapi` | 22 operaciones | Esquema oficial OpenAPI 3.1 y resolución de todas las `$ref` |
| Bruno (CLI oficial 4.4.0) | ver la guía §5 | 34 peticiones, 50/50 | Contrato extremo a extremo contra el lanzador local |

Todos los documentos usados en pruebas son sintéticos (prefijos `00999`, `TST`).

### 4.2 Pendientes

- Repetir Bruno y las comprobaciones de Cloud Logging contra el servicio desplegado (cuando se autorice).
- `/eventos` y sincronización incremental: fuera de v1.

### 4.3 Diseño original de la Fase 1 (referencia)



Se usa el framework `node:test`, como el resto del backend. Las pruebas de integración corren sobre `proysocial_test` (patrón de `test/integration/helpers/base-pruebas.js`) y **nunca** sobre `proysocial_piloto`. Los tokens se firman en la prueba con un par RSA efímero y un JWKS local servido por la propia prueba. No se crean credenciales reales.

#### 4.3.1 Autenticación (`test/integraciones/auth.test.js`)

| Id | Caso | Esperado |
|---|---|---|
| AUT-1 | Sin `Authorization` | 401 `no_autenticado` + `WWW-Authenticate` |
| AUT-2 | Token del piloto (HS256, `iss=proysocial-api`, `aud=proysocial-web`) firmado con un `JWT_SECRET` de prueba | 401 |
| AUT-3 | Token demo de los nueve perfiles (`scope=demo`) | 401 |
| AUT-4 | RS256 válido pero `aud` de otro entorno | 401 |
| AUT-5 | RS256 con `iss` fuera de la lista | 401 |
| AUT-6 | Token vencido (exp − 61 s) y token con `nbf` futuro | 401 |
| AUT-7 | `alg: none` y `alg: HS256` con la llave pública como secreto (confusión de algoritmo) | 401 |
| AUT-8 | RS256 válido de un cliente que no está en la lista | 403 `cliente_no_autorizado` |
| AUT-9 | Cliente con `activo=false` (revocado) | 403 |
| AUT-10 | Consumidor válido | 200 en `/meta` con su `consumidor.id` y `autorizacion = integracion_lectura_completa` |
| AUT-11 | `server.js` con `DEMO_OPEN`, `DEMO_PUBLIC_READONLY`, `DEMO_PRUEBAS_PUBLICAS` o `DEV_LOGIN_ENABLED` | El proceso termina con código ≠ 0 |
| AUT-12 | `server.js` sin `INTEGRACION_AUDIENCIA` o sin lista de clientes | El proceso termina con código ≠ 0 |

#### 4.3.2 Aislamiento (`aislamiento.test.js`)

| Id | Caso | Esperado |
|---|---|---|
| AIS-1 | `GET /admin/seguimiento`, `/docente/1/dashboard`, `/auth/me` y `/auth/demo/...` en el servidor de integración | 404 (no están montadas) |
| AIS-2 | `POST`, `PUT`, `PATCH` y `DELETE` sobre cualquier ruta v1 | 405 + `Allow: GET, HEAD` |
| AIS-3 | El token de integración presentado al servidor del piloto (`index.js`) en `/admin/docentes` | 401 (el piloto no lo acepta) |
| AIS-4 | Rol de BD `proysocial_integracion`: `SELECT numero_documento FROM usuarios` | Error `permission denied` |
| AIS-5 | Rol de BD: `INSERT`/`UPDATE` en cualquier tabla | Error (solo lectura) |
| AIS-6 | Ninguna respuesta contiene `google_sub`, `link_drive`, `foto_url`, `url`, `drive_id`, `url_evidencia` ni `detalle` (el documento **sí** se expone por decisión definitiva) | Recorrido de todos los endpoints con un detector de claves prohibidas |
| AIS-7 | El serializador de eventos con `detalle` que contiene URLs | Solo `envio_numero` y `evidencias_ids` |
| AIS-8 | Bitácora: ninguna línea contiene el token, un correo ni valores de filtros distintos de `semestre` | Captura de stdout |

#### 4.3.3 Filtros (`filtros.test.js`)

| Id | Caso | Esperado |
|---|---|---|
| FIL-1 | Sin `semestre` | Usa el activo; idéntico a pedirlo explícitamente |
| FIL-2 | `semestre=2026C`, `semestre=todos`, `semestre` repetido | 400 `semestre_invalido` |
| FIL-3 | `semestre=2019A` (formato válido, no existe) | 404 `semestre_no_encontrado` |
| FIL-4 | Semestre sin datos | 200, `datos: []`, porcentajes `null` en los indicadores |
| FIL-5 | `estado=vencido` (no es un estado) | 400. El filtro correcto es `vencido=true`. |
| FIL-6 | `estado=observado&vencido=true` | Solo ítems que cumplen ambas condiciones (comparado con un cálculo independiente) |
| FIL-7 | Parámetro desconocido (`?foo=1`) | 400 `filtro_invalido` |
| FIL-8 | `ids` con 51 valores o valores no numéricos | 400 |
| FIL-9 | Datos de otro semestre no aparecen (fixture con dos semestres) | 0 filtraciones |
| FIL-10 | `iniciativas?semestre=` | Coincide con la regla de solapamiento de `contarProyectosActivos` |

#### 4.3.4 Paginación (`paginacion.test.js`)

| Id | Caso | Esperado |
|---|---|---|
| PAG-1 | Recorrer `/docentes` con `limite=1..7` | Unión de páginas = consulta sin paginar; sin duplicados; mismo orden |
| PAG-2 | Insertar un docente con id menor que el cursor entre la página 1 y la 2 | No se duplican filas; el nuevo no rompe la secuencia |
| PAG-3 | Cursor de `/docentes` usado en `/programas`, o con otro `semestre` | 400 `cursor_invalido` |
| PAG-4 | Cursor alterado (un byte cambiado) | 400 |
| PAG-5 | `limite=0`, `501`, `abc` | 400 `limite_invalido` |
| PAG-6 | `/entregables`: ningún docente queda partido entre páginas | Todos los ítems de un docente están en una sola página |
| PAG-7 | Última página | `siguiente_cursor: null`, `hay_mas: false` |

#### 4.3.5 Consistencia de indicadores (`consistencia.test.js`)

| Id | Caso | Esperado |
|---|---|---|
| C-IND-1 | `/indicadores/semestre` frente a `consultarSeguimiento(db, { semestre, periodo: 'semestre' }).tarjetas.semestre` y `avance_acumulado` (mismo `hoy` inyectado) | Igualdad exacta en total, reportados, aprobados, exigibles, porcentajes y brecha |
| C-IND-2 | Suma de `/indicadores/docentes` por campo | = `/indicadores/semestre` |
| C-IND-3 | Suma de `/indicadores/grupos` | = semestre (población con grupo) |
| C-IND-4 | `/indicadores/responsables?tipo=analista`: suma de filas, incluida «sin analista» | = población del semestre |
| C-IND-5 | Conteo de estados recorriendo `/entregables` | = `resumen` de indicadores |
| C-IND-6 | Consultas SQL independientes (como en `metricas-semestre.integration.test.js`) | Mismos totales por estado |
| C-IND-7 | Vencido con un `hoy` simulado antes y después de la fecha límite (sin escrituras) | Cambia solo por la fecha |
| C-IND-8 | Partición del avance acumulado | aprobados + en revisión + pendientes + vencidos = programados a la fecha |

#### 4.3.6 Contrato

- Validar cada respuesta contra `openapi-v1.yaml` con un validador JSON Schema 2020-12, en las pruebas y en la colección Bruno.
- Prueba de «solo cambios aditivos»: comparar el OpenAPI contra la última versión publicada y fallar si se elimina o se cambia el tipo de un campo.

#### 4.3.7 Concurrencia del outbox (E3)

| Id | Caso | Esperado |
|---|---|---|
| OUT-1 | Transacción larga A con `id` menor que confirma después de B | `/cambios` entrega A en una lectura posterior. No se pierde. |
| OUT-2 | Borrado de una iniciativa | Se emiten eventos `D` para la iniciativa, sus semanas, entregables y evidencias |
| OUT-3 | Cursor anterior a la retención | 410 `cursor_expirado` |

---

## 5. Matriz final de endpoints

Autenticación en todas las filas: ID token OIDC RS256 + consumidor activo con `integracion_lectura_completa` (anónimo → 401; tokens del piloto → 401; identidad no registrada → 403). «U» = unitarias, «I» = integración con PostgreSQL, «B» = Bruno CLI.

| Recurso | Método | Estado | Campos | Filtros | Paginación | Pruebas ejecutadas |
|---|---|---|---|---|---|---|
| `/meta` | GET | ✅ | servicio, versión, entorno, consumidor, límites, recursos | — | — | U, I, B |
| `/personas` | GET | ✅ | `Persona` (documento completo como texto) | rol, estado, programa_id, escuela_id, grupo_id, semestre, tipo_documento, con_documento, ids, creado_desde/hasta | cursor por `id` | U, I, B |
| `/personas/{id}` | GET | ✅ | `PersonaDetalle` (relaciones) | — | — | I, B |
| `/personas/buscar` | POST (consulta) | ✅ | `PersonaDetalle` | cuerpo: tipo_documento, numero_documento | — | U, I, B |
| `/personas/documento` | GET | ⛔ retirado (404; con número → 400) | — | — | — | U, I, B |
| `/calidad/documentos` | GET | ✅ | conteos sin datos personales | — | — | I, B |
| `/semestres` | GET | ✅ | `Semestre` (estado oficial) | activo | cursor por `codigo` | I, B |
| `/semestres/{codigo}` | GET | ✅ | `Semestre` | — | — | I |
| `/escuelas` | GET | ✅ | `Escuela` | ids | cursor por `id` | I, B |
| `/programas` | GET | ✅ | `Programa` | escuela_id, ids | cursor por `id` | I, B |
| `/grupos` | GET | ✅ | `Grupo` | semestre, activo, tipo_docente, ids | cursor por `id` | I, B |
| `/grupos/{id}` | GET | ✅ | `Grupo` | — | — | I |
| `/plantillas` | GET | ✅ | `Plantilla` (sin enlaces de referencia) | grupo_id, semestre, semana | cursor por `id` | I, B |
| `/iniciativas` | GET | ✅ | `Iniciativa` | semestre, tipo, estado, docente_id, programa_id, ids, creado_desde/hasta | cursor por `id` | I, B |
| `/iniciativas/{id}` | GET | ✅ | `IniciativaDetalle` (cronograma) | — | — | I, B |
| `/entregables` | GET | ✅ | `Entregable` (estados calculados; sin enlaces ni textos libres) | semestre, docente_id, grupo_id, programa_id, escuela_id, plantilla_id, estado, semana, persistido | cursor `(docente_id, plantilla_id)` | I, B |
| `/entregables/{docente:plantilla}` | GET | ✅ | `Entregable` | — | — | I, B |
| `/responsables` | GET | ✅ | `Responsable` (historial; sin motivos) | semestre, tipo, vigente, docente_id, responsable_id | cursor por `id` | I, B |
| `/evidencias` | GET | ✅ | `Evidencia` (metadatos; sin url/drive_id/título) | semestre, docente_id, entregable_id, plantilla_id, estado, tipo_enlace | cursor por `id` | I, B |
| `/indicadores/semestre` | GET | ✅ | `IndicadoresSemestre` | semestre, docente_id, grupo_id, programa_id, escuela_id, semana | — (objeto) | I (= panel), B |
| `/indicadores/docentes` | GET | ✅ | `IndicadorDocente` | ídem | cursor por `docente_id` | I (= panel), B |
| `/indicadores/grupos` | GET | ✅ | `IndicadorGrupo` | semestre, programa_id, escuela_id | página única | I (= panel), B |
| `/indicadores/responsables` | GET | ✅ | `IndicadorResponsable` | semestre, tipo, programa_id, escuela_id, grupo_id | página única | I (= panel), B |
| cualquier ruta | PUT/PATCH/DELETE, POST ≠ buscar | 405 | — | — | — | U, B |
| `/eventos`, `/cambios` | — | ⏳ fuera de v1 (404) | — | — | — | — |
