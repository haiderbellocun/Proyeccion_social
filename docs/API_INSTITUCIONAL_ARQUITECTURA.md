# ProySocial · API institucional de integración — Arquitectura

Estado: **bloques 1 y 2 implementados y probados en local** (servidor independiente, autenticación, personas con documento, búsqueda segura por documento, catálogos, iniciativas, entregables calculados, responsables, evidencias e indicadores iguales a los tableros). **No desplegado: la API no está operativa en GCP.** No se modificó Cloud Run, Cloud SQL, migraciones, credenciales de producción ni el piloto. Las decisiones definitivas de la institución (§5) sustituyen el modelo de alcances de la Fase 1.
Rama auditada: `integracion-bloque1-main` (commit `78488e2`). Fecha: 2026-12-10.

Documentos relacionados:

- [API_INSTITUCIONAL_DICCIONARIO_DATOS.md](API_INSTITUCIONAL_DICCIONARIO_DATOS.md): inventario de tablas, campos, datos personales y origen de cada cifra.
- [API_INSTITUCIONAL_CONTRATO_PROPUESTO.md](API_INSTITUCIONAL_CONTRATO_PROPUESTO.md): endpoints, ejemplos JSON, errores, paginación y pruebas.
- [api-institucional/openapi-v1.yaml](api-institucional/openapi-v1.yaml): especificación OpenAPI 3.1 (validada formalmente con `api-institucional/herramientas`).
- [api-institucional/bruno/](api-institucional/bruno/): colección Bruno con aserciones de contrato (sin credenciales).
- [api-institucional/GUIA_INGENIEROS_DATOS.md](api-institucional/GUIA_INGENIEROS_DATOS.md): autenticación, extracción completa paginada, ejecución local, despliegue futuro, riesgos y estado.

---

## 1. Resumen ejecutivo

1. **Se puede ofrecer una API REST v1 de solo lectura sin tocar el modelo de datos.** Todas las entidades que pide Tecnología existen en PostgreSQL. Los indicadores ya tienen un cálculo único y probado (`matrizService.calcularMetricas`, `avanceAcumulado`, `clasificarItem`). La API debe **reutilizar** esas funciones y no reimplementarlas.
2. **La mitad de lo que Tecnología verá se calcula, no se guarda.** Hay tres casos:
   - **Estado efectivo del entregable.** Se deriva de `estado_revision`, `completado` y del contenido del reporte.
   - **Vencido y exigible.** Dependen de la fecha de **hoy** en America/Bogota.
   - **Fechas límite.** Salen del inicio del semestre más los desfases de la plantilla, o de la excepción individual del docente.

   Además, un entregable «no iniciado» **no tiene fila** en `proyecto_entregables`: existe solo como el cruce plantilla × docente.
3. **No hay soporte fiable para sincronización incremental basada en fechas.** Las tablas principales no tienen `actualizado_en`. Varias mutaciones no dejan marca temporal: horas, traslado de semana, edición de plantillas, cambio de grupo del docente. También existen **borrados físicos en cascada** (iniciativa → semanas → entregables → evidencias). Además, «vencido» cambia cada día sin que nada se escriba en la base. Para el incremental se propone una **bitácora de cambios (outbox) alimentada por triggers y ordenada por transacción** (§7), en una etapa posterior.
4. **La autenticación debe ser otra.** Los tokens del piloto son HS256 con `iss=proysocial-api` y `aud=proysocial-web`. Se firman con `JWT_SECRET`, incluidas las sesiones `scope=demo` de los nueve perfiles. La API institucional aceptará **solo identidades de servicio firmadas con RS256 por Google** (o por el IdP institucional) y con una **audiencia propia**. Además corre en un **servicio de Cloud Run separado, sin `allUsers`**, que no conoce `JWT_SECRET`. Un token del piloto no puede validarse ahí ni por diseño.
5. **Arquitectura recomendada: misma imagen y código, servicio y entrypoint distintos.** El entrypoint nuevo es `backend/src/integraciones/server.js` y monta **solo** `/integraciones/v1`. No lleva SPA, `/auth`, `/admin`, `/docente` ni modo demostración. Se conecta a la base con un **rol de PostgreSQL de solo lectura** que tiene permisos por columna. El piloto no cambia: ni `index.js` ni su servicio ni su URL.

---

## 2. Hallazgos de la auditoría

### 2.1 Modelo de datos (37 migraciones, `backend/scripts/migrate.js`)

Entidades del dominio y relaciones reales (solo lo que existe en las migraciones):

```
escuelas 1───N programas 1───N usuarios(rol=docente) N───1 grupos_matriz N───1 semestres
                                   │  usuarios.grupo_matriz_id = grupo VIGENTE (espejo)   │
                                   │                                                     1
                                   ├──N docente_grupo_matriz (historial con vigencias, fase28)
                                   ├──N docente_grupo_matriz_cambios (inmutable, fase28)
                                   ├──N docente_responsables (analista/gestor/pasante por semestre, fase29) N──1 usuarios(responsable)
                                   │
grupos_matriz 1──N plantilla_entregables ──┐ (offsets de fecha relativos a semestres.fecha_inicio)
                                           │
usuarios(docente) ×  plantilla_entregables  = ítem de matriz (CALCULADO; existe aunque no haya reporte)
                                           │
                                           └─0..1 proyecto_entregables (reporte; único por docente+plantilla, fase22)
                                                    │  N──1 proyecto_semanas N──1 proyectos (iniciativas)
                                                    ├──N entregable_evidencias (versiones de enlaces, fase26)
                                                    └──N entregable_eventos (historial de estados; SIN FK, sobrevive a borrados)
docente_entregable_excepciones (docente+plantilla: textos, fechas e iniciativa propios)
proyectos N──N usuarios vía proyecto_docentes (colaboradores) + proyectos.docente_responsable_id
auditoria_eventos (inmutable, fase29) · notificaciones / notificacion_lecturas / notificacion_correos (operación interna)
importaciones_matriz (lotes de Excel) · actualizaciones_masivas_entregables (auditoría de cambios masivos)
```

Migraciones con compuerta: `fase28` (historial docente–grupo), `fase29` (seis roles y responsables) y `fase30` (documento de identidad). Según `docs/ACTUALIZACION_PILOTO_NUEVE_PERFILES.md`, el piloto de nueve perfiles las requiere aplicadas (37/37). **Antes de programar hay que confirmarlo** con `node scripts/migrate.js --verificar`, que es de solo lectura. La API debe degradar con elegancia, igual que hace hoy `estadoEsquema()`: sin fase29 los recursos de responsables responden `503 ESQUEMA_PENDIENTE`.

### 2.2 Persistente frente a calculado

| Dato | ¿Dónde vive? | Notas |
|---|---|---|
| Semestres, calendario, semestre activo | `semestres` (persistente) | Un solo activo (índice único parcial). |
| Escuelas, programas | `escuelas`, `programas` | |
| Docentes y su grupo vigente | `usuarios` (`rol='docente'`) | El **semestre del docente** se deduce de su grupo vigente. |
| Historial docente–grupo | `docente_grupo_matriz` (fase28) | Existe, pero **las métricas aún no lo leen** (la «Fase C» está pendiente). |
| Responsables administrativos | `docente_responsables` (fase29) | Por semestre, con vigencias e inmutable al cerrarse. |
| Plantilla de entregables | `plantilla_entregables` | Las fechas son **desfases** (`dias_inicio_desde_feb`, `dias_fin_desde_feb`). |
| Fechas inicio/límite del ítem | **Calculado** en SQL | `semestres.fecha_inicio + desfase`, o el override de `docente_entregable_excepciones`. |
| Ítem de matriz (docente × plantilla) | **Calculado** | Un entregable no iniciado no tiene fila propia. |
| Reporte del docente | `proyecto_entregables` | `estado_revision` guarda `borrador/enviado/observado/aprobado`. Hay filas antiguas con `'enviado'` por defecto. |
| Estado efectivo | **Calculado** (`estadoEfectivo`) | `no_iniciado/borrador/enviado/observado/aprobado`. |
| Vencido, exigible, entrega tardía | **Calculado** (`clasificarItem`) | Depende de **hoy** (America/Bogota). |
| Iniciativa del ítem | Mixto | Es **demostrada** si el reporte se guardó en la iniciativa o existe excepción. Si no, se **infiere por texto**. |
| Historial de estados | `entregable_eventos` | Se escribe solo por inserción desde el código; ningún trigger impide modificarlo. |
| Evidencias (enlaces) | `entregable_evidencias` | Versionadas (`vigente/reemplazada/retirada`). |
| Indicadores (% reportado, aprobado, esperado, brecha, semáforo, avance acumulado) | **Calculado** en JS | Fuente única: `matrizService`. |

### 2.3 Rutas actuales

- `/auth/*`: login con Google y emisión del JWT propio. `/auth/demo/*`: los nueve perfiles, solo en `proysocial_piloto`.
- `/docente/*` (`requireRole('docente','admin')`): portal del docente.
- `/admin/*`: `requireAuth`, luego `requireRole(5 roles)` y por último `guardiaAdmin`, que aplica el permiso de `permisos.RUTAS_ADMIN` con denegación por defecto y el alcance por responsables.
- Lecturas administrativas relevantes: `/admin/seguimiento`, `/admin/seguimiento/docentes/:id`, `/admin/metricas`, `/admin/dashboard`, `/admin/avance-consolidado`, `/admin/indicadores-grupo`, `/admin/docentes`, `/admin/proyectos`, `/admin/reportes-revision`, `/admin/responsables`.

Estas rutas **no deben reutilizarse** para la integración, por cuatro razones:

- Sus respuestas están pensadas para pantallas: opciones de filtro, textos de UI, alias históricos como `completado` o `porcentaje_real`.
- Varían con cada iteración del frontend.
- No paginan.
- Mezclan el alcance de cada perfil humano.

La API nueva comparte **servicios**, no rutas.

### 2.4 Controles de seguridad actuales

- JWT HS256 propio (`middleware/auth.js`). En cada petición se vuelven a consultar el rol y el estado del usuario. Las sesiones demo llevan `scope=demo`, límites de escritura por IP y global, y bloqueo de rutas.
- Permisos por rol con denegación por defecto (`permisos.js`). El alcance de gestor, analista y pasante se calcula sobre los docentes que tienen asignados de forma vigente.
- Documento de identidad: completo para admin y coordinación, enmascarado para gestor y analista, y nunca para pasante ni docente (`documentoSegunPermiso`).
- Encabezados de seguridad, CORS con lista blanca y `x-powered-by` deshabilitado.
- El piloto se niega a arrancar si la base no es `proysocial_piloto` cuando `DEMO_PRUEBAS_PUBLICAS=true`.
- Roles de base en el piloto: `proysocial_migrator` es el propietario. `proysocial_app` y `proysocial_runtime` tienen `SELECT, INSERT, UPDATE, DELETE` sobre todas las tablas (`scripts/sql/piloto-grants.sql`). **No existe un rol de solo lectura.**
- Despliegue: el workflow autentica con `credentials_json` (llave de cuenta de servicio en GitHub Secrets). Para la API conviene migrar a Workload Identity Federation (§5.6).

### 2.5 Limitaciones del modelo que la API debe declarar (no ocultar)

| Código | Limitación | Efecto en la API |
|---|---|---|
| L1 | El semestre de un docente se deduce de su grupo **vigente** (`usuarios.grupo_matriz_id`). | Al consultar un semestre anterior solo aparecen los docentes cuyo grupo actual pertenece a ese semestre. La respuesta incluye el bloque `alcance` con `reportes_fuera_de_matriz_vigente`, igual que hoy en el panel. |
| L2 | `proyectos` no tiene semestre. | El filtro `semestre` de iniciativas es **inferido por solapamiento de fechas** (`fecha_inicio` + `semanas`). Las iniciativas sin `semanas` no tienen periodo. |
| L3 | Hay reportes sin plantilla (entregables semanales de la iniciativa). | No forman parte de la matriz. Se atribuyen a un semestre solo por fechas (`cteEntregablesDelSemestre`) y se cuentan en el bloque `alcance`. |
| L4 | La relación ítem → iniciativa se **infiere por texto** cuando no hay reporte ni excepción. | La API expone `iniciativa.relacion = demostrada / inferida / ninguna`. Solo la demostrada cuenta en los indicadores por iniciativa. |
| L5 | Vencido y exigible dependen del día. | Cada respuesta incluye `hoy` y `zona_horaria`. No hay «cambio» registrable cuando un ítem vence. |
| L6 | `creado_en` es `TIMESTAMP` sin zona en las tablas antiguas. | Se publica en UTC tras confirmar la zona horaria de Cloud SQL (pregunta P10). |
| L7 | Los identificadores son `SERIAL`. En el entorno sintético cambian si se vuelve a sembrar. | En el contrato los ids son **cadenas opacas**. En `sintetico` no se garantiza estabilidad entre reinicios del piloto. |
| L8 | El índice único `(docente_id, plantilla_id)` de fase22 solo se creó si no había duplicados. | Hay que verificar que el índice exista antes de usar `docente:plantilla` como identificador (precondición E0). |

---

## 3. Diagrama de arquitectura

```mermaid
flowchart LR
  subgraph TEC["Sistemas de Tecnología (CUN)"]
    C1["Cliente de integración<br/>(cuenta de servicio / app del IdP)"]
  end

  subgraph GCP["Google Cloud · proyecto ProySocial"]
    direction TB
    subgraph PILOTO["Cloud Run: proysocial-piloto (SIN CAMBIOS)"]
      P1["index.js · SPA + /auth + /admin + /docente<br/>JWT HS256 · nueve perfiles"]
    end
    subgraph INTEG["Cloud Run: proysocial-integraciones-{entorno} (NUEVO)"]
      direction TB
      G0["IAM de Cloud Run: roles/run.invoker<br/>solo para las identidades de Tecnología (sin allUsers)"]
      G1["integraciones/server.js<br/>solo /integraciones/v1"]
      G2["Verificador OIDC RS256<br/>iss permitido + aud propia + cliente en lista"]
      G3["Alcances (scopes) y campos permitidos"]
      G4["Límite de consultas por cliente"]
      G5["Serializadores v1 (contrato estable)"]
      G6["Servicios existentes: matrizService,<br/>semestreAlcance, responsablesService"]
      G0 --> G1 --> G2 --> G3 --> G4 --> G5 --> G6
    end
    SM["Secret Manager<br/>(contraseña del rol de BD de solo lectura)"]
    LOG["Cloud Logging<br/>(auditoría de consultas, sin datos personales)"]
    subgraph SQL["Cloud SQL · PostgreSQL"]
      DB1[("Tablas ProySocial")]
      DB2[("integracion_cambios<br/>(outbox, Etapa 3)")]
      R1["rol proysocial_app (RW) → piloto"]
      R2["rol proysocial_integracion (SOLO SELECT por columna) → API"]
    end
  end

  C1 -- "HTTPS + Bearer ID token (RS256, aud=URL de la API)" --> G0
  P1 -- R1 --> DB1
  G6 -- R2 --> DB1
  G6 -. "Etapa 3" .-> DB2
  INTEG --> LOG
  SM --> INTEG
```

Versión en texto:

```
Tecnología ──HTTPS + ID token RS256 (aud = URL de la API)──▶ Cloud Run "proysocial-integraciones-<entorno>"
                                                             │  1. IAM run.invoker (solo cuentas de Tecnología)
                                                             │  2. verificación del token en la aplicación (iss, aud, exp, consumidor permitido)
                                                             │  3. permiso integracion_lectura_completa → todo el catálogo (sin alcances por campo)
                                                             │  4. límite por cliente · 5. auditoría en Cloud Logging
                                                             ▼
                                                  servicios existentes (solo lectura)
                                                             │ rol PostgreSQL proysocial_integracion (SELECT por columna)
                                                             ▼
                                                        Cloud SQL
Piloto público "proysocial-piloto": mismo código y misma base, pero otro servicio, otro rol de BD y otro mecanismo de sesión. No cambia.
```

### 3.1 Opciones evaluadas

| Opción | Descripción | Ventajas | Riesgos | Decisión |
|---|---|---|---|---|
| A | Montar `/integraciones/v1` dentro del servicio actual | Menos infraestructura | El servicio es público (`allUsers`), comparte `JWT_SECRET`, tiene banderas de demostración y su arranque depende de la base piloto. Hay que tocar `index.js` y la seguridad del piloto. | **Descartada** |
| B | Misma imagen, **servicio de Cloud Run separado** con entrypoint propio y rol de BD de solo lectura | Aislamiento real: IAM en el borde, sin secretos de sesión, sin rutas de escritura cargadas. El piloto queda intacto y el código es reutilizable. | Un servicio más que operar | **Recomendada** |
| C | B + API Gateway o Apigee delante | Cuotas, llaves y portal de desarrolladores administrados | Costo y configuración. Solo se justifica con varios consumidores. | Etapa 5 (opcional) |

### 3.2 Estructura de código implementada (bloque 1)

```
backend/src/integraciones/
  server.js              # entrypoint exclusivo: arranque defensivo, pool propio, verificación del rol, listen, cierre ordenado
  config.js              # lectura y validación de INTEGRACION_*; rechaza DEMO_*, DEV_LOGIN_ENABLED, JWT_SECRET, DATABASE_URL
  db.js                  # pool de solo lectura + verificarRolSoloLectura + tablaLegible (degradación sin fase28/29)
  auth.js                # verificador OIDC RS256 con JWKS en caché, rechazo de tokens del piloto, autorización por consumidor
  app.js                 # Express: auditoría → documento en URL (400) → GET/HEAD (+POST solo en /personas/buscar) → formato → autenticación → límites → recursos → problem+json
  errores.js             # application/problem+json (RFC 9457) con codigo y correlacion_id
  parametros.js          # lector estricto de parámetros y cursor por clave (ligado a recurso y filtros)
  respuesta.js           # envoltura {datos, paginacion, meta}, consultas parametrizadas, fechas en UTC
  limites.js             # ventana por consumidor y concurrencia (por consumidor y global)
  auditoria.js           # una línea JSON por petición, sin valores de filtros ni datos personales
  recursos/personas.js   # /personas, /personas/{id}, POST /personas/buscar, /calidad/documentos (GET /personas/documento retirado → 404)
  recursos/catalogos.js  # /semestres, /semestres/{codigo}, /escuelas, /programas, /grupos, /grupos/{id}, /plantillas
  recursos/seguimiento.js # /entregables, /entregables/{id}, /indicadores/{semestre,docentes,grupos,responsables} (lógica oficial de matrizService)
  recursos/operacion.js  # /iniciativas, /iniciativas/{id}, /responsables, /evidencias (metadatos)
backend/scripts/integracion-grants.js                    # GRANT de solo lectura (imprimir / simular / aplicar con confirmación)
backend/scripts/integracion-local.js                     # lanzador local (base de pruebas, rol temporal, emisor OIDC local)
backend/test/integraciones/unidad.test.js                # 36 pruebas sin BD
backend/test/integraciones/helpers/emisor.js             # emisor OIDC local de pruebas (RSA efímero)
backend/test/integration/integraciones.integration.test.js  # 32 pruebas con PostgreSQL real y rol de solo lectura
docs/api-institucional/herramientas/                     # carpeta aislada: validador OpenAPI 3.1 y CLI oficial de Bruno (dev)
```

`index.js` del piloto **no se modificó**. Los recursos reutilizan la lógica oficial importándola (`matrizService`: `loadMatrixForDocentes`, `calcularMetricas`, `avanceAcumulado`, `evolucionAcumulada`, `parseEvidencias`, `resolverRequisitoEvidencia`, `loadAssignedInitiativesMap`, `hoyBogota`…; `semestreAlcance`: `resolverSemestre`, `construirAlcance`; `responsablesService`: `mapaResponsables`; `usuariosService`: `TIPOS_DOCUMENTO`, `normalizarNumeroDocumento`).

**Único cambio en código compartido con el piloto:** `loadMatrixForDocentes` acepta un parámetro opcional `docenteIds` (lote de ids) que añade `AND ($4::int[] IS NULL OR u.id = ANY($4::int[]))` a la consulta. Sin el parámetro el comportamiento es idéntico al anterior (`$4 = NULL`). Probado: la carga por lotes de 7 docentes produce exactamente la misma matriz que la carga completa, y las suites del piloto siguen en verde (93 + 30 + 121).

---

## 4. Estrategia de consumo para Tecnología

| Necesidad | Patrón recomendado | Frecuencia sugerida |
|---|---|---|
| Catálogos (semestres, escuelas, programas, grupos, plantilla) | Carga completa paginada | Diaria, o al iniciar el semestre |
| Docentes y responsables | Carga completa paginada por semestre | Diaria (06:00 America/Bogota) |
| Entregables (matriz) y estados | Carga completa del semestre activo (Etapa 1–2). Incremental con `/cambios` (Etapa 3). | Cada 4–6 h; o cada 15 min con `/cambios` |
| Historial de eventos | Lectura por `/eventos?semestre=` con cursor | Cada hora |
| Indicadores | Instantánea (*snapshot*) con `calculado_en`. **No se sincroniza**: se vuelve a pedir. | Diaria después de las 00:05 America/Bogota (cambian los vencidos) |
| Metadatos de evidencias | Por semestre con cursor | Diaria |

Reglas para el consumidor:

1. Guardar `meta.version_contrato` y validar que la versión mayor sea la esperada.
2. Ignorar los campos desconocidos: la API solo agrega campos dentro de v1.
3. No recalcular indicadores con fórmulas propias. Si se hace, documentar la diferencia. La API publica sus definiciones en `GET /catalogos/indicadores`.
4. Con `429`, respetar `Retry-After`. Con `5xx`, reintentar con espera exponencial (máximo 5 intentos).
5. Tratar los ids como cadenas opacas.

---

## 5. Seguridad (decisiones definitivas — sustituye el modelo de alcances de la Fase 1)

> Las 10 decisiones definitivas de la institución (diciembre de 2026) reemplazan lo propuesto en la Fase 1 sobre alcances por campo, ocultamiento del documento y seudónimos. Resumen:
>
> 1. Tecnología **solo lee y copia**; la API es estrictamente de lectura.
> 2. Los consumidores autorizados tienen **lectura completa** mediante el permiso independiente `integracion_lectura_completa`.
> 3. **No** se filtra por roles funcionales de ProySocial (coordinación, gestor, analista, pasante, docente) ni por docentes asignados.
> 4. El control es por **identidad o grupo autorizado**; nunca anónimo; sin autorización por consulta ni por campo.
> 5. Se exponen `tipo_documento` y `numero_documento` **completos, como texto** (con ceros iniciales). Sin documento → `null`. La llave de cruce es `tipo_documento + numero_documento`.
> 6. Extracción completa paginada **sin tope global de volumen**; solo protecciones operativas.
> 7. v1 = extracción completa bajo demanda; **no** se promete sincronización incremental (diseño futuro en §7).
> 8. Personas (Modalidad A) y servicios (Modalidad B) con OIDC; sin contraseñas compartidas ni secretos en el código; tokens del piloto rechazados.
> 9. Solo lectura en HTTP **y** en PostgreSQL (usuario exclusivo con SELECT, sesiones de solo lectura).
> 10. Servicio independiente `proysocial-integraciones`: mismo código, entrypoint propio, misma base, usuario de solo lectura, sin modo demostración.

### 5.1 Autenticación (implementada en `backend/src/integraciones/auth.js`)

| Modalidad | Quién | Cómo obtiene el token | Estado |
|---|---|---|---|
| **A · personas autorizadas** (Postman, Bruno, Python, ETL; Power BI vía ETL) | Ingenieros y analistas de datos de Tecnología con identidad institucional | Recomendado: `gcloud auth print-identity-token --impersonate-service-account=<SA lectora> --audiences=<URL del servicio> --include-email`. El permiso para suplantar (`roles/iam.serviceAccountOpenIdTokenCreator`, solo ID tokens) se otorga a un **Grupo de Google** de Datos (verificado en [api-institucional/COMPATIBILIDAD_IAM_OIDC.md](api-institucional/COMPATIBILIDAD_IAM_OIDC.md)); así el control es por grupo sin que la app consulte la API de grupos. Alternativa: el correo personal en la lista de consumidores (`tipo: "persona"`). | Verificación implementada y probada. Configuración en GCP **pendiente de autorización**. |
| **B · servicios** | ETL, Airflow, Cloud Run Jobs, Dataflow en GCP | ID token de la cuenta de servicio desde el metadata server (`audience` = URL del servicio). Fuera de GCP: **Workload Identity Federation** (AWS, Azure, on‑premise) o un IdP OIDC institucional agregado a `INTEGRACION_EMISORES`. | Implementado y probado con un emisor local de pruebas. |
| Sesiones del piloto (HS256, `iss=proysocial-api`, `aud=proysocial-web`, `scope=demo`) | — | — | **Rechazadas** (probado con los generadores reales del piloto). |
| Anónimo, `DEMO_*`, `DEV_LOGIN_ENABLED`, llaves estáticas, contraseñas compartidas | — | — | **No existen.** El servidor no arranca con esas variables. |

Validación en la aplicación (además de IAM en el borde de Cloud Run):

1. `Authorization: Bearer <jwt>`; máximo 8 KB. Sin token → `401` con `WWW-Authenticate: Bearer`.
2. Solo `RS256` con `kid`; firma contra el JWKS del emisor (caché según `Cache-Control`, refresco limitado a 1/min, recarga ante `kid` desconocido). Se rechazan `none`, `HS256` (incluida la confusión con la llave pública) y llaves no publicadas.
3. `iss` en la lista (por omisión Google; ampliable con `INTEGRACION_EMISORES`, solo https); `aud` **exactamente** igual a la audiencia del entorno; `exp`, `nbf`, `iat` con 60 s de tolerancia; `sub` obligatorio.
4. Rechazo explícito de `scope=demo` e `iss=proysocial-api` aunque la firma validara.
5. **Autorización:** la identidad (`sub`, o `email` solo si `email_verified=true`) debe figurar como consumidor **activo** con el permiso `integracion_lectura_completa`. Si no → `403 cliente_no_autorizado`. Con ese permiso se lee **todo** el catálogo; no hay alcances por campo.

Lista de consumidores (`INTEGRACION_CONSUMIDORES` o, recomendado, `INTEGRACION_CONSUMIDORES_ARCHIVO` montado desde Secret Manager). No contiene secretos:

```json
[
  { "id": "tecnologia-etl", "tipo": "servicio", "correos": ["sa-proysocial-lector@<proyecto>.iam.gserviceaccount.com"],
    "permisos": ["integracion_lectura_completa"], "descripcion": "Extracción nocturna de Tecnología" },
  { "id": "ingenieria-datos-1", "tipo": "persona", "correos": ["persona.autorizada@cun.edu.co"],
    "permisos": ["integracion_lectura_completa"], "activo": true }
]
```

Revocación: `activo: false` (o retirar la entrada) y nueva versión del secreto → efecto al reiniciar instancias; retirar `run.invoker`/`serviceAccountOpenIdTokenCreator` → efecto inmediato (el borde, o la emisión de nuevos tokens; los ya emitidos vencen en ≤ 1 h).

### 5.2 Matriz de permisos

| Identidad | `/integraciones/v1/*` (GET/HEAD) | POST/PUT/PATCH/DELETE | Rutas del piloto (`/auth`, `/admin`, `/docente`, SPA) |
|---|---|---|---|
| Consumidor activo con `integracion_lectura_completa` | **Lectura completa** de todos los recursos y campos del contrato, incluido el documento completo | 405 | No existen en este servicio (404) |
| Consumidor registrado pero inactivo, o sin el permiso | 403 | 405 | 404 |
| Token válido de una identidad no registrada | 403 | 405 | 404 |
| Token de sesión o demo del piloto (cualquiera de los nueve perfiles) | 401 | 405 | 404 |
| Token de otro entorno (audiencia distinta) | 401 | 405 | 404 |
| Anónimo | 401 | 405 | 404 |

Campos **nunca** expuestos (no forman parte del contrato y el usuario PostgreSQL no puede leerlos): `google_sub`, `foto_url`, `ultimo_acceso`, `link_drive`, `entregable_evidencias.url/url_clave/drive_id/titulo`, `docente_grupo_matriz.evidencia/motivo_cierre`, `docente_responsables.motivo/motivo_cierre`, toda `entregable_eventos` (incluido `detalle`), tablas de notificaciones, correos salientes, `auditoria_eventos`, importaciones y `schema_migrations`. Campos internos que el usuario lee para calcular la matriz igual que el panel, sin publicarlos: ver [api-institucional/PERMISOS_POSTGRESQL.md](api-institucional/PERMISOS_POSTGRESQL.md) §4.

### 5.3 PostgreSQL: usuario exclusivo de solo lectura (implementado como script, NO aplicado en GCP)

Fuente única: `backend/scripts/integracion-grants.js` (`--imprimir` muestra el SQL; `--confirmar-base=<base> --aplicar` lo ejecuta). Otorga:

- `CONNECT` a la base y `USAGE` en `public`.
- `SELECT` de tabla en: semestres, escuelas, programas, grupos_matriz, plantilla_entregables, docente_entregable_excepciones, proyectos, proyecto_docentes, proyecto_semanas, proyecto_entregables (las inexistentes se omiten).
- `SELECT` **por columna** en `usuarios` (id, nombre, apellido, correo, rol, estado, programa_id, regional, tipo_docente, grupo_matriz_id, creado_en, **tipo_documento, numero_documento**), `entregable_evidencias` (solo metadatos: sin url, url_clave, drive_id ni titulo), `docente_grupo_matriz` (sin evidencia ni motivo_cierre) y `docente_responsables` (sin motivo ni motivo_cierre).
- **Sin acceso** a `entregable_eventos` (`/eventos` está fuera de v1).
- Plan completo, revisión tabla por tabla y campos internos de la matriz: [api-institucional/PERMISOS_POSTGRESQL.md](api-institucional/PERMISOS_POSTGRESQL.md).
- `ALTER ROLE … IN DATABASE … SET default_transaction_read_only = on`, `statement_timeout = '30s'`, `idle_in_transaction_session_timeout = '60s'`.
- Antes de otorgar, `REVOKE ALL` sobre tablas, secuencias, esquema y base para ese rol. No crea usuarios ni contraseñas. En Cloud SQL el usuario se crea por SQL con `scripts/integracion-rol.js` (verificador SCRAM calculado en el cliente), **no** con `gcloud sql users create`, que concede `cloudsqlsuperuser` y haría fallar la verificación de arranque.

Revisión de permisos heredados (el script la exige y `server.js` la repite al arrancar, ver §5.6): no superusuario, sin CREATEROLE/CREATEDB/BYPASSRLS, **sin pertenencia a otros roles**, no dueño de objetos, sin INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER en ninguna tabla (incluido lo heredado de `PUBLIC`), sin CREATE en el esquema ni en la base, sin EXECUTE sobre funciones `SECURITY DEFINER` del esquema `public`. Las funciones de trigger del piloto son `SECURITY INVOKER` y no pueden ejecutarse sin un INSERT/UPDATE que el rol no tiene. En la base del piloto, además, conviene `REVOKE CREATE ON SCHEMA public FROM PUBLIC` (PostgreSQL ≥15 ya lo trae así; verificar en Cloud SQL).

Capas adicionales: el pool del servicio abre cada sesión con `default_transaction_read_only=on` y `statement_timeout`; cualquier intento de `SET … read_only = off` o `BEGIN READ WRITE` sigue fallando por falta de privilegios (probado).

### 5.4 Protecciones operativas (no hay tope global de volumen)

| Protección | Valor por omisión | Variable |
|---|---|---|
| Elementos por página | 200 por omisión, **máximo 1000** | — |
| Peticiones por consumidor | 600/min (ventana deslizante) → `429` + `Retry-After` + `RateLimit-*` | `INTEGRACION_PETICIONES_POR_MINUTO` |
| Concurrencia por consumidor | 4 → `429` | `INTEGRACION_CONCURRENCIA_CONSUMIDOR` |
| Concurrencia global por instancia | 16 → `503 no_disponible` + `Retry-After` | `INTEGRACION_CONCURRENCIA_GLOBAL` |
| Tiempo máximo por sentencia | 30 s → `503 no_disponible` | `INTEGRACION_STATEMENT_TIMEOUT_MS` |
| Conexiones del pool | 4 por instancia (aparte del piloto) | `INTEGRACION_PGPOOL_MAX` |
| Valores por filtro de lista (`ids`) | 100 | — |

A 600 páginas/min × 1000 elementos, un consumidor puede extraer 600 000 registros por minuto y por instancia; 100 k o 500 k registros se extraen completos. Los límites son en memoria y por instancia (N instancias ⇒ N × límite).

### 5.5 Auditoría de consultas (implementada en `auditoria.js`)

Una línea JSON por petición en stdout (Cloud Logging):

```json
{ "evento": "integracion_consulta", "fecha": "2026-12-10T15:30:00.000Z", "solicitud_id": "c3f1…",
  "consumidor_id": "tecnologia-etl", "consumidor_tipo": "servicio", "identidad": "sa-proysocial-lector@…",
  "metodo": "GET", "recurso": "/integraciones/v1/personas/:id", "filtros": ["semestre", "numero_documento"],
  "estado_http": 200, "registros": 1, "duracion_ms": 42, "causa_rechazo": null, "version_contrato": "1.0.0" }
```

- Registra identidad del consumidor, recurso (patrón de ruta, sin ids), fecha, resultado HTTP, cantidad de registros, duración e id de solicitud (`ProySocial-Correlacion-Id`; se respeta un `X-Request-Id` válido).
- **No** registra valores de filtros (ni documentos, ni correos consultados), tokens, credenciales ni respuestas. Probado: ningún número de documento ni correo de las personas aparece en la auditoría.
- **Documentos fuera de las URL (bloque 2):** la búsqueda por documento es `POST /personas/buscar` con el número en el cuerpo; cualquier URL con `numero_documento`, `documento`, `numero`, `num_documento` o `cedula` se rechaza con 400 antes de autenticar. Así el *request log* automático de Cloud Run (que guarda la URL completa) nunca recibe un número. Detalle y verificaciones pendientes en §12.2.
- Finalidad: control de acceso y trazabilidad. Responsables: Tecnología (consumo) y el equipo ProySocial (servicio). Retención propuesta: 400 días en un bucket dedicado (por confirmar). Uso permitido: auditoría de seguridad y operación; no perfilamiento.

### 5.6 Arranque defensivo (implementado en `server.js` + `config.js` + `db.js`)

El proceso termina con código 1 si:

- hay `DEMO_ENABLED`, `DEMO_OPEN`, `DEMO_PUBLIC_READONLY`, `DEMO_PRUEBAS_PUBLICAS` o `DEV_LOGIN_ENABLED` activas, o están definidas `JWT_SECRET`, `DATABASE_URL` o `DEMO_ACCESS_KEY`;
- falta la audiencia, se usa la del piloto (`proysocial-web`), falta la lista de consumidores o ninguno está activo, falta el entorno o la conexión `INTEGRACION_PG*`;
- un JWKS no es https (salvo localhost fuera de producción) o se declara el emisor `proysocial-api`;
- el rol PostgreSQL conectado no pasa la verificación de §5.3 o no puede leer `tipo_documento`/`numero_documento`;
- falta `INTEGRACION_BASE_ESPERADA`, no coincide con `INTEGRACION_PGDATABASE` o con `current_database()` de la conexión real;
- el nombre de la base no sigue `proysocial_[a-z0-9_]+` (bases ajenas, p. ej. SIPRA o `postgres`, nunca se aceptan);
- `institucional` apunta a una base sintética (`proysocial_piloto`, `_test`, `_dev`, `_qa`, `proysocial_itest_*`), o `sintetico` apunta a una base que no está en esa lista;
- en `sintetico`, algún `numero_documento` no empieza por un prefijo ficticio (`00999`, `TST`; configurable con `INTEGRACION_PREFIJOS_SINTETICOS`). Se informa solo el **conteo**, nunca los valores;
- la audiencia es la genérica de `gcloud` (`32555940559.apps.googleusercontent.com`).

Probado: con el usuario superusuario local el servidor se niega a arrancar y lista los 7 motivos.

### 5.7 Modos de operación (bloque 2)

| | **A · Modo piloto de integración** (`INTEGRACION_ENTORNO=sintetico`) | **B · Modo institucional** (`INTEGRACION_ENTORNO=institucional`) |
|---|---|---|
| Base | `proysocial_piloto` (o una base local de pruebas) — **solo lectura**; los nueve perfiles no se tocan | Base institucional autorizada explícitamente, con nombre `proysocial_<algo>` fuera de la lista sintética |
| Servicio Cloud Run | `proysocial-integraciones-piloto`, sin `allUsers` | `proysocial-integraciones`, sin `allUsers`, preferentemente en otro proyecto (P11) |
| Usuario PostgreSQL | `proysocial_integracion_piloto` (SELECT) — nunca el usuario del portal | `proysocial_integracion` (SELECT), distinto del anterior |
| Secretos | Contraseña propia en Secret Manager | Contraseña propia, **otro** secreto; ninguna credencial compartida entre modos |
| Audiencia del token | URL del servicio piloto | URL del servicio institucional; un token de un modo **no** sirve en el otro |
| Guarda de datos | Todos los documentos con prefijo ficticio; si aparece uno real, el servicio no arranca | Prohibido conectar a una base sintética |
| Acceso | Solo identidades autorizadas (sin DEMO, sin anónimo, sin tokens del piloto) | Igual, más autorización de tratamiento de datos (Ley 1581) |

**Imposible conectar por error a otra base:** `INTEGRACION_BASE_ESPERADA` debe coincidir con `INTEGRACION_PGDATABASE` y, al arrancar, con `current_database()`; el nombre debe ser de ProySocial y compatible con el modo. Las guardas anteriores (lista de bases no institucionales, rechazo de DEMO, verificación de privilegios) se mantienen; las nuevas se suman.

**Cambiar de modo sin mezclar datos:** no se cambia un servicio de modo. Cada modo es un servicio distinto con su propia cuenta de servicio, secreto, usuario PostgreSQL, audiencia y lista de consumidores. Pasar del piloto al institucional = desplegar el servicio B (paso 9 del plan de §12.6) y, cuando Tecnología haya migrado, retirar sus consumidores del servicio A. Tecnología debe guardar `meta.entorno` con cada carga y **no** mezclar en su destino filas de `sintetico` con filas de `institucional` (los ids y documentos del piloto son ficticios).

---

## 6. Versionamiento

- Prefijo `/integraciones/v1`. **Dentro de v1 solo hay cambios aditivos:** campos nuevos, recursos nuevos y valores nuevos en enumeraciones documentadas como extensibles.
- Un cambio incompatible exige `/integraciones/v2`. Se publica en paralelo y v1 se mantiene **al menos 6 meses**, con los encabezados `Deprecation` y `Sunset` (RFC 8594) y un enlace a la guía de migración.
- `meta.version_contrato` sigue SemVer (`1.0.0`). El OpenAPI servido en `/integraciones/v1/openapi.yaml` es la referencia.
- Las enumeraciones extensibles se marcan así en el contrato: `estado` de evidencia, `tipo` de evento y `tipo_enlace`. El consumidor debe tolerar valores desconocidos.

---

## 7. Sincronización incremental

### 7.1 Por qué no basta con fechas

| Tabla | Marca de actualización | Mutaciones sin marca | Borrado físico |
|---|---|---|---|
| `usuarios` | No hay `actualizado_en` | Nombre, programa, grupo, estado, regional | Sí (sin historia; `DELETE /admin/usuarios/:id`) |
| `proyectos` | No | Título, estado, fechas, responsable | **Sí, en cascada** a semanas, entregables y evidencias |
| `proyecto_semanas` | No | Fechas | Sí |
| `proyecto_entregables` | Parcial: `fecha_cargue_evidencia`, `revisado_en`, `aprobado_en`, `problema_acceso_en` | Horas, traslado de semana (`admin.js:4389`), guardado de borradores, `docente_id` | Sí (entregables de iniciativa sin avance, `admin.js:3208`, y por cascada) |
| `plantilla_entregables` | No | Textos, fechas, enlace (incluida la actualización masiva) | Sí (si no tiene reportes) |
| `grupos_matriz`, `semestres`, `programas`, `escuelas` | No | Todo, incluidas las fechas del semestre, que **desplazan todas las fechas límite** | Sí |
| `docente_entregable_excepciones` | `actualizado_en` | — | Sí |
| `docente_responsables` | `actualizado_en` (trigger) | — | No (trigger) |
| `entregable_eventos`, `entregable_evidencias`, `docente_grupo_matriz_cambios` | `creado_en` (solo inserción) | — | Las evidencias se borran en cascada si se borra el entregable |

Además, «vencido», «exigible» y los indicadores cambian con el paso del tiempo sin que haya ninguna escritura. **Por lo tanto, la API v1 no ofrecerá `?modificado_desde=`**: sería una promesa falsa.

### 7.2 Propuesta: outbox por triggers, ordenado por transacción (Etapa 3)

```sql
CREATE TABLE integracion_cambios (
  id          BIGSERIAL PRIMARY KEY,
  txid        xid8        NOT NULL DEFAULT pg_current_xact_id(),
  tabla       TEXT        NOT NULL,           -- usuarios, proyectos, proyecto_entregables, plantilla_entregables, …
  pk          TEXT        NOT NULL,           -- clave primaria como texto (o 'docente_id:plantilla_id')
  operacion   CHAR(1)     NOT NULL CHECK (operacion IN ('I','U','D')),
  semestre    VARCHAR(10),                    -- cuando se puede derivar sin consultas costosas
  ocurrido_en TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_integracion_cambios_orden ON integracion_cambios (txid, id);
-- Trigger AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW en las tablas expuestas: guarda SOLO tabla+pk+operación
-- (sin datos personales). Las cascadas de FK disparan los triggers de fila de las tablas hijas, así que los borrados quedan capturados.
```

Lectura segura (`GET /integraciones/v1/cambios?cursor=`):

```sql
SELECT id, txid, tabla, pk, operacion, semestre, ocurrido_en
FROM integracion_cambios
WHERE (txid, id) > ($1::xid8, $2::bigint)
  AND txid < pg_snapshot_xmin(pg_current_snapshot())   -- solo transacciones ya terminadas
ORDER BY txid, id
LIMIT $3;
```

Se ordena por `txid` y no por `id` porque las secuencias se asignan antes del commit. Una transacción larga puede confirmar un `id` menor después de que el consumidor ya avanzó su cursor. Con el filtro `txid < xmin` el conjunto devuelto queda **congelado**: toda transacción que confirme después tendrá un `txid ≥ xmin` y aparecerá en lecturas posteriores, así que no se pierde ningún cambio.

Reglas del feed:

- **Es un feed de invalidación, no de datos.** El consumidor vuelve a pedir el recurso afectado. Si recibe `404`, lo elimina.
- Mapeo de tabla a recursos de la API:

  | Tabla que cambia | Qué debe volver a pedir el consumidor |
  |---|---|
  | `plantilla_entregables` | `/entregables?plantilla_id=` |
  | `semestres` | La matriz completa del semestre (cambian las fechas) |
  | `usuarios.grupo_matriz_id` | `/entregables?docente_id=` |
  | `docente_entregable_excepciones` | El ítem `docente:plantilla` |

- Retención de 30 días. Un cursor más antiguo recibe `410 Gone` (`cursor_expirado`) y el consumidor hace una carga completa.
- `TRUNCATE` no se captura (no se usa en la aplicación). Los cambios de calendario y el paso del tiempo se cubren con la regla de volver a pedir indicadores a diario.
- Mientras no exista el outbox, el **historial de eventos** (`entregable_eventos`, solo inserción) ya permite seguir las transiciones de estado con `GET /eventos`. Se pagina por `(creado_en, id)` y conserva la misma advertencia sobre el orden de commit. La recomendación es leer con un margen de 5 minutos hacia atrás y descartar duplicados por `id`.

---

## 8. Cambios de base de datos (propuestos, NO ejecutados)

| # | Cambio | Etapa | ¿Obligatorio? | Tipo |
|---|---|---|---|---|
| D1 | Rol `proysocial_integracion` con SELECT por columna (§5.3) | 1 | Sí | Script de GRANT (no es migración) |
| D2 | Verificar la existencia de `uq_proyecto_entregables_docente_plantilla` y la zona horaria de la instancia | 0 | Sí (verificación de solo lectura) | Consulta |
| D3 | `integracion_clientes` (cliente_id, emisor, sujeto, alcances[], activo, creado_en, revocado_en, motivo) con auditoría | 2 | No (en la Etapa 1 basta Secret Manager) | Migración aditiva `fase31` |
| D4 | `integracion_cambios` + triggers en ~12 tablas | 3 | Solo si se quiere incremental | Migración aditiva con compuerta `PROYSOCIAL_APLICAR_FASE32` |
| D5 | Trigger de inmutabilidad en `entregable_eventos` (como `auditoria_eventos`) | 2 | Recomendado: el historial que se expone hacia afuera debe ser inalterable | Migración aditiva |
| D6 | `integracion_consultas` (auditoría consultable) | 2 | Solo si la institución lo exige | Migración aditiva |

No se propone agregar `actualizado_en` a todas las tablas. El outbox lo hace innecesario y una columna así no resuelve los borrados.

---

## 9. Riesgos

| # | Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|---|
| R1 | Exponer datos personales (correo, comentarios, enlaces de Drive) sin base legal | Media | Alto | Alcances con denegación por defecto, GRANT por columna, serializadores con lista blanca y autorización escrita antes del entorno institucional |
| R2 | Indicadores de la API distintos a los del panel | Media | Alto | Reutilizar `calcularMetricas` y `avanceAcumulado`, más una prueba automática de igualdad con `/admin/seguimiento` (C-IND-1) |
| R3 | Tecnología interprete «vencido» como un dato guardado | Alta | Medio | Campo `hoy` en cada respuesta y definiciones publicadas en `/catalogos/indicadores` |
| R4 | Semestres históricos incompletos (L1) | Alta | Medio | Bloque `alcance` en las respuestas y migrar las métricas a `docente_grupo_matriz` (Fase C), fuera de esta API |
| R5 | Afectar el piloto público | Baja | Alto | Servicio separado, sin cambios en `index.js` ni en el servicio piloto, rol de BD distinto y pool propio |
| R6 | Carga sobre Cloud SQL (la matriz de un semestre se calcula en memoria) | Media | Medio | Paginación por docentes, caché de indicadores de 60 s, `statement_timeout`, `max-instances` y límites por cliente |
| R7 | Incremental incorrecto (pérdida de cambios por orden de commit) | Media | Alto | Outbox ordenado por `txid` con horizonte `xmin` (§7.2) y pruebas de concurrencia |
| R8 | Ids inestables en el entorno sintético | Alta | Bajo | `meta.entorno` y advertencia en el contrato |
| R9 | Fuga o abuso de la credencial de Tecnología | Baja | Alto | Tokens de 1 h sin llaves, IAM en el borde, lista de clientes revocable y auditoría por cliente |
| R10 | `entregable_eventos.detalle` contiene URLs y `drive_id` de evidencias | Alta | Medio | En v1 el usuario de integración no tiene ningún permiso sobre `entregable_eventos`. Si se implementa `/eventos`: serializador que solo publique `envio_numero` y los ids de evidencia, y GRANT por columna sin `detalle` ni `comentario`. Nunca publica `detalle` crudo. |

---

## 10. Preguntas para Tecnología y la institución

1. **P1.** ¿Qué sistemas consumirán la API, y dónde corren (GCP, otra nube, on-premise)? Define si se usan cuentas de servicio de Google o el IdP institucional.
2. **P2.** ¿Qué IdP usa la CUN para sistemas (Google Workspace, Entra ID, otro)? ¿Admite *client credentials*?
3. **P3.** ~~Llave de cruce~~ **Resuelta:** `tipo_documento + numero_documento` completos. Sigue pendiente confirmar la autorización de tratamiento para esa finalidad antes del entorno institucional.
4. **P4.** ¿Necesitan casi tiempo real (incremental, Etapa 3) o les basta con cargas periódicas?
5. **P5.** ¿Qué indicadores consumen, y para qué tablero o proceso? Queremos evitar exponer cifras que nadie use.
6. **P6.** Evidencias: decisión definitiva = solo metadatos; enlaces privados, tokens incrustados y JSON sensibles requieren revisión específica.
7. **P7.** ¿Necesitan los comentarios de revisión? Son texto libre y pueden contener datos personales.
8. **P8.** Retención exigida para la auditoría de consultas, y para la copia que harán ellos de los datos.
9. **P9.** ¿Volumen esperado (número de docentes por semestre) y ventanas de consulta?
10. **P10.** Zona horaria configurada en la instancia de Cloud SQL de producción, para interpretar las columnas `TIMESTAMP` sin zona.
11. **P11.** ¿El entorno institucional estará en el mismo proyecto de GCP que el piloto o en uno separado? Recomendamos uno separado.
12. **P12.** ¿Requieren un catálogo de APIs, API Gateway o Apigee corporativo donde deba registrarse este servicio?

---

## 11. Plan de implementación por etapas

| Etapa | Contenido | Toca el piloto | Cambios de BD | Criterio de salida |
|---|---|---|---|---|
| **E0 · Preparación** (0,5 semana) | Respuestas a P1–P3, `migrate.js --verificar` en el piloto, verificación de D2 y aprobación de este diseño | No | No (solo lectura) | Diseño aprobado y precondiciones confirmadas |
| **E1 · Núcleo de solo lectura** (2 semanas) | `integraciones/server.js`, verificador OIDC, alcances, errores, cursor y serializadores. Recursos: `meta`, `semestres`, catálogos, `docentes`, `grupos`, `plantilla`, `entregables`, `indicadores/semestre`. Pruebas de autenticación, aislamiento, filtros y paginación. OpenAPI servido. | No | Solo D1 (GRANT) en `proysocial_test` y luego en el piloto | Pruebas en verde, colección Bruno en verde contra `proysocial_test` y revisión de seguridad |
| **E2 · Completar el catálogo** (1,5 semanas) | `iniciativas`, `eventos`, `responsables`, `evidencias` (metadatos), `indicadores/{grupos,docentes,responsables}`. Opcionalmente D3, D5 y D6. | No | Aditivos opcionales | Prueba de consistencia de indicadores en verde |
| **E2b · Despliegue sintético** (0,5 semana) | Servicio `proysocial-integraciones-piloto` sin `allUsers`, cuenta de servicio propia y secreto del rol de BD. Tecnología prueba con su identidad. | No (otro servicio) | D1 en el piloto | Tecnología consume el contrato con datos ficticios |
| **E3 · Incremental** (2 semanas, si P4 lo pide) | D4 (outbox), `GET /cambios` y pruebas de concurrencia (orden de commit, cascadas y retención) | No | D4 con compuerta | Cero cambios perdidos en la prueba de concurrencia |
| **E4 · Entorno institucional** | Autorizaciones legales, servicio institucional, alcances aprobados, prueba de penetración y monitoreo | No | D1 (+D3/D4) en producción | Acta de aprobación institucional |
| **E5 · Opcional** | API Gateway o Apigee, cuotas globales y portal | No | No | — |

### 11.1 Avance (diciembre de 2026)

- **Bloque 1 — implementado y probado en local:** servidor independiente, arranque defensivo, autenticación OIDC, autorización de lectura completa, errores uniformes, paginación estable, personas (lista, id, documento, calidad), semestres, escuelas, programas, grupos, plantillas, auditoría, límites, script de GRANT, pruebas y colección Bruno.
- **Bloque 2 — implementado y probado en local:** iniciativas, entregables (matriz calculada con los `no_iniciado` virtuales, mediante `loadMatrixForDocentes({ docenteIds })` por lotes), responsables con historial, evidencias (solo metadatos), indicadores de semestre, por docente, por grupo y por responsable (iguales a `/admin/seguimiento`), búsqueda segura `POST /personas/buscar`, retiro de `GET /personas/documento`, modos sintético/institucional con guardas de base, validación OpenAPI 3.1 formal y Bruno con el CLI oficial.
- **Sigue fuera de v1:** `/eventos` (historial de `entregable_eventos`: su `detalle` contiene URL y `drive_id`; requiere un serializador revisado), sincronización incremental (§7), OpenAPI servido por la propia API.
- **Pendiente de autorización:** crear el usuario PostgreSQL en Cloud SQL y aplicar el GRANT, el servicio Cloud Run, la cuenta de servicio, los secretos, IAM y la exclusión de logs (ver la guía).

---

## 12. Bloque 2 — cierre de seguridad, rendimiento y despliegue

### 12.1 Resultados de pruebas (local, 2026-12-10)

| Suite | Resultado |
|---|---|
| Unitarias API (`npm run test:integraciones`) | 36/36 |
| Integración con PostgreSQL real y rol SELECT (`npm run test:integraciones:db`, base temporal) | 32/32 |
| Piloto: `npm test` / `test:integration:aislada` / `test:integration:protegidos` | 93/93 · 30/30 · 121/121 |
| OpenAPI 3.1 formal (`@seriousme/openapi-schema-validator` 2.12.0) + todas las `$ref` | válido, 22 operaciones |
| Bruno CLI oficial (`@usebruno/cli` 4.4.0) contra el lanzador local | 34 peticiones, 50/50 pruebas |

### 12.2 Documentos fuera de URL, logs y trazas

Revisado en el código del servicio:

| Lugar | Qué se escribe | Documento |
|---|---|---|
| URL (query o ruta) | `numero_documento`/`documento`/`numero`/`num_documento`/`cedula` → 400 `documento_en_url` antes de autenticar; `/personas/{id}` exige `^[1-9]\d{0,9}$` (un documento con ceros o letras → 400) | Nunca aceptado |
| Cuerpo de `POST /personas/buscar` | Solo JSON ≤ 1 KB con dos claves de texto; errores sin eco del valor | No se registra |
| Auditoría (`integracion_consulta`) | Patrón de ruta; segmentos con dígitos → `:id`; nombres de filtros/campos, nunca valores | No |
| `instance` de los errores problem+json | Ruta enmascarada con la misma función (`rutaSegura`) | No |
| `integracion_error` | Solo `codigo_pg` (SQLSTATE) y tipo de error; **no** el mensaje de PostgreSQL (que puede repetir valores) | No |
| `integracion_pool_error`, arranque/cierre | Errores de conexión; motivos de arranque con nombres de bases y conteos | No |
| Cursores | `{v, r, k, f}`: recurso, clave numérica, huella de filtros | No (probado en todos los recursos) |

Pruebas: unidad («documentos en la URL → 400 … ni la respuesta ni los logs ni la auditoría repiten el número», con captura de `console.*`) e integración (auditoría sin ningún documento ni correo de la base). En la ejecución de Bruno contra el lanzador, ninguno de los 6 documentos de la base apareció en el log del proceso.

**Pendiente hasta el despliegue (Cloud Logging):**

1. Tras el primer despliegue, buscar en el *Logs Explorer* del servicio: `resource.labels.service_name="proysocial-integraciones-piloto" AND httpRequest.requestUrl=~"documento|cedula"`: solo debe haber peticiones con 400.
2. Confirmar que no hay *load balancer*, API Gateway ni proxy que registre cuerpos de petición (Cloud Run no registra cuerpos).
3. No activar Cloud Trace con captura de cuerpos ni *Data Access audit logs* que incluyan el payload.
4. Bucket de logs dedicado con retención acordada y acceso restringido (P8); sumidero de exclusión solo si Tecnología lo pide.
5. Error Reporting: verificar que las trazas de error solo contengan los eventos anteriores.

### 12.3 Autenticación con Cloud Run (compatibilidad)

- Cloud Run (sin `allUsers`) valida en el borde un **ID token de Google** cuyo `aud` sea la URL del servicio (o una audiencia personalizada configurada) y exige `roles/run.invoker`. Después reenvía el encabezado `Authorization` sin cambios. La aplicación vuelve a validar firma, emisor, `aud` (= `INTEGRACION_AUDIENCIAS`), vigencia, `email_verified` y la lista de consumidores. Las dos validaciones son compatibles si `INTEGRACION_AUDIENCIAS` = URL del servicio.
- Los clientes deben usar `Authorization: Bearer …`. **No** usar `X-Serverless-Authorization` (Cloud Run lo consume y la app no lo lee).
- Modalidad A (personas): `gcloud auth print-identity-token` **sin** `--audiences` emite `aud=32555940559.apps.googleusercontent.com`; esa audiencia está prohibida en la configuración. Se usa `gcloud auth print-identity-token --impersonate-service-account=<SA lectora> --audiences=<URL> --include-email`, con `roles/iam.serviceAccountOpenIdTokenCreator` sobre la SA otorgado a un **grupo** de Datos. Postman, Bruno y Python reciben ese token (1 h) como variable secreta; nunca se guarda en archivos.
- Modalidad B (servicios en GCP): cuenta de servicio del consumidor con `roles/run.invoker` en el servicio; token desde el metadata server con `audience=<URL>`. Fuera de GCP: Workload Identity Federation.
- Identidades autorizadas = `roles/run.invoker` (IAM) **y** registro en `INTEGRACION_CONSUMIDORES` con `integracion_lectura_completa`. Ninguna cuenta compartida, ninguna llave JSON, ningún token en scripts.

### 12.4 Rendimiento y aislamiento

Medido con la prueba de volumen (1 500 docentes × 20 plantillas = 30 000 entregables, base temporal local):

- Extracción completa por páginas de 1 000: 30 páginas, ~1,6 s en total, máximo 114 ms por página, +25 MB de heap; sin duplicados ni omisiones.
- `GET /indicadores/semestre` sobre los 30 000 ítems: ~0,9 s. Una escritura concurrente del portal esperó 2 ms (las lecturas en PostgreSQL son MVCC: un SELECT no bloquea INSERT/UPDATE; solo toma `ACCESS SHARE`, que solo choca con DDL como `ALTER TABLE` o `VACUUM FULL`).
- Plan de la consulta de matriz por lote de 200 docentes (4 000 ítems): 55 ms, con índices `usuarios_pkey` y `programas_pkey`.
- Memoria: los recursos paginados cargan solo un lote de docentes (≤100) por página. Los agregados (`indicadores/semestre|grupos|responsables`) recorren la población en lotes de 200 y conservan solo los campos que necesitan las funciones oficiales (~30 000 ítems ≈ decenas de MB).
- Control de conexiones: pool propio (4 por instancia), concurrencia por consumidor (4) y global (16), `statement_timeout` 30 s, `idle_in_transaction_session_timeout` 60 s. Con `max-instances` = 2, la API usa como máximo 8 conexiones de Cloud SQL, separadas de las del portal.
- Índices propuestos (**no aplicados**; requieren migración revisada): `usuarios(grupo_matriz_id)` y `plantilla_entregables(grupo_id)`, útiles con más de ~10 000 docentes.
- Sin tope global de volumen: se extraen 100 000 o más registros recorriendo los cursores.
- Aislamiento: la API solo conecta a la base declarada (§5.7); el GRANT es por base; ninguna consulta toca otras bases de la instancia (SIPRA incluida).

### 12.5 Cursores ante cambios

El cursor guarda la última clave entregada (`id`, o `(docente_id, plantilla_id)` en entregables), ligada al recurso y a los filtros. Cada página es una consulta nueva (no hay instantánea):

- Inserción con clave mayor que la posición: aparece en una página posterior. Con clave menor: no aparece en esta extracción.
- Eliminación de una fila aún no leída: no aparece. Una fila ya leída no se repite.
- Cambio en una fila ya leída: no se vuelve a entregar; cambio en una no leída: se entrega con su valor nuevo.
- Los estados calculados (`vencido`, `exigible`) dependen de la fecha de Bogotá de cada petición (`meta.hoy`).
- Para una copia consistente: extraer en ventana de baja actividad y comparar conteos con `/indicadores/semestre`. No hay sincronización incremental en v1.

### 12.6 Plan de despliegue sin afectar el piloto (para ejecución del responsable, con autorización)

Los comandos exactos, los permisos IAM, la verificación V1–V14, la auditoría y la reversión están en [api-institucional/DESPLIEGUE_PILOTO_GCP.md](api-institucional/DESPLIEGUE_PILOTO_GCP.md). Resumen:

1. Commit de la rama (responsable). No hacer push a `main` como parte de esto: `deploy-cloud-run.yml` despliega producción.
2. Comprobaciones de solo lectura: estado del piloto, bases de la instancia (solo se listan), APIs, `migrate.js --verificar` y `integracion-rol.js --accion=diagnostico`.
3. Cuentas de servicio `proysocial-integ-piloto-run` (ejecución) y `proysocial-datos-lector` (lectora, sin llaves).
4. Secreto de la contraseña, generada sin mostrarse. Usuario `proysocial_integracion_piloto` creado por SQL (como `postgres`) y SELECT otorgado por `proysocial_migrator`, con `scripts/integracion-rol.js`; verificación conectándose como el rol.
5. Secreto con la lista de consumidores (`scripts/integracion-consumidores.js`, cuenta lectora por correo y uniqueId).
6. Servicio **nuevo** `proysocial-integraciones-piloto`, imagen con etiqueta propia, comando `node backend/src/integraciones/server.js`, `--no-allow-unauthenticated`, `--max-instances=1`, `INTEGRACION_PGPOOL_MAX=3`, `--concurrency=16`. Sin `JWT_SECRET`, `DATABASE_URL` ni `DEMO_*`.
7. IAM: `run.invoker` en el servicio solo para la cuenta lectora (y procesos); `serviceAccountOpenIdTokenCreator` sobre la cuenta lectora para el grupo de Datos. Auditoría de Data Access de IAM Credentials.
8. Verificación V1–V14 (incluye piloto intacto y conexiones) y monitoreo.
9. Modo institucional: repetir con otra base, otro usuario, otros secretos, otra SA y otro servicio, solo tras la autorización de tratamiento de datos.

Reversión: borrar el servicio, revocar y eliminar el rol, borrar secretos, bindings y cuentas; el piloto no depende de ninguno.
