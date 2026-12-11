# ProySocial · API institucional — Diccionario de datos e inventario

Fuente: migraciones `backend/migrations/*.sql` (orden de `backend/scripts/migrate.js`, 37 archivos) y servicios de `backend/src/services/`.
Solo se listan campos y relaciones que existen. «Calculado» indica que el valor no se guarda y lo produce el código.

Convenciones:

- **DP** (dato personal):
  - **No**: no es dato personal.
  - **Id**: identifica a una persona (nombre, ids internos asociados).
  - **Contacto**: correo.
  - **Sensible-alto**: documento de identidad, `google_sub`.
  - **Libre**: texto libre que puede contener datos personales.
  - **Enlace privado**: URL de Drive o similar.
- **Expone v1**:
  - **Sí**: se expone a todo consumidor autorizado (`integracion_lectura_completa`). **No hay alcances por campo** (decisión definitiva).
  - **Revisión**: no se expone hasta una revisión específica (enlaces privados, tokens incrustados, JSON sensibles).
  - **No**: no se expone.
- **Estado**: bloques 1 y 2 implementados (local). La lista exacta de campos expuestos por recurso del bloque 2 está en §6 y en el OpenAPI; donde §2 diga otra cosa, mandan §6 y el OpenAPI.

> **Decisiones definitivas (dic. 2026):** se expone el documento de identidad **completo** (`tipo_documento`, `numero_documento`) como texto, el correo y **todas** las personas de los seis roles. El documento nunca aparece en endpoints anónimos (no existen), en URL, cursores, logs ni en la auditoría; la búsqueda por documento es `POST /personas/buscar` con el número en el cuerpo.

---

## 1. Inventario de tablas

| Tabla | Migración | Propósito | Clave | ¿Expuesta en v1? |
|---|---|---|---|---|
| `semestres` | fase13 | Calendario académico; un solo activo | `codigo` (`^\d{4}[AB]$`) | Sí |
| `escuelas` | fase18 | Escuelas (antes `programas.facultad`) | `id` SERIAL | Sí |
| `programas` | fase1/16/18 | Programas académicos | `id` SERIAL | Sí |
| `usuarios` | fase1/4/13/29/30 | Docentes y perfiles administrativos | `id` SERIAL | Parcial (docentes y responsables, con columnas limitadas) |
| `grupos_matriz` | fase4/9/15 | Grupo de carga docente por semestre (metas e intensidad) | `id` SERIAL | Sí |
| `plantilla_entregables` | fase4/19/22/23/25 | Entregables programados del grupo | `id` SERIAL | Sí (como «plantilla») |
| `docente_entregable_excepciones` | fase19 | Ajustes individuales docente+plantilla | `id`; único `(docente_id, plantilla_id)` | Indirecta (se refleja en las fechas y textos efectivos del ítem) |
| `proyectos` | fase1/17 | Iniciativas: proyecto, convenio, actividad, capacitación | `id` SERIAL | Sí |
| `proyecto_docentes` | fase1 | Colaboradores de la iniciativa | `(proyecto_id, docente_id)` | Sí (dentro de la iniciativa) |
| `proyecto_semanas` | fase1 | Semanas del cronograma de la iniciativa | `id` | No directamente (soporte) |
| `proyecto_entregables` | fase1/3a/5/6/8/17/19/22/24/27 | Reporte del docente para un ítem o entregable de la iniciativa | `id`; único `(docente_id, plantilla_id)` (fase22, condicional) | Sí (dentro del ítem «entregable») |
| `entregable_eventos` | fase22/26 | Historial de transiciones de estado | `id` BIGSERIAL | ⏳ Fuera de v1: el usuario de integración no tiene acceso |
| `entregable_evidencias` | fase26/27 | Versiones de enlaces de evidencia | `id` BIGSERIAL | Solo metadatos (GRANT por columna sin `url`, `url_clave`, `drive_id`, `titulo`) |
| `docente_grupo_matriz` | fase28 | Historial de asignación docente–grupo con vigencias | `id` BIGSERIAL | Sí («asignaciones de grupo») |
| `docente_grupo_matriz_cambios` | fase28 | Registro inmutable de cambios de grupo | `id` | No en v1 (contiene motivo libre); evaluar en v1.x |
| `docente_grupo_matriz_incidencias` | fase28 | Conflictos del backfill | `id` | No (operación interna) |
| `docente_responsables` | fase29 | Analista, gestor y pasante por docente y semestre, con vigencias | `id` BIGSERIAL | Sí |
| `auditoria_eventos` | fase29 | Auditoría inmutable de operaciones sensibles | `id` | No |
| `notificaciones`, `notificacion_lecturas`, `notificacion_correos` | fase14/20/21 | Mensajería interna y cola de correo | — | No |
| `importaciones_matriz` | fase23 | Lotes de importación de Excel | `id`, `lote` UUID | No |
| `actualizaciones_masivas_entregables` | fase19 | Auditoría de cambios masivos de plantilla | `id` | No |
| `schema_migrations` | migrate.js | Control de migraciones | `nombre` | No |

Retiradas en fase17 (no existen): `perfiles_indicador`, `programa_perfil_indicador`, `catalogo_entregables` y la columna `usuarios.perfil_indicador_id`. La columna `programas.facultad` se retiró en fase18.

---

## 2. Campos por tabla y tratamiento en la API

### 2.1 `semestres`

| Campo | Tipo | DP | Expone v1 | Nombre en API |
|---|---|---|---|---|
| codigo | VARCHAR(10) PK | No | Sí | `codigo` (identificador estable) |
| fecha_inicio, fecha_fin | DATE | No | Sí | `fecha_inicio`, `fecha_fin` |
| numero_semanas | INTEGER | No | Sí | `numero_semanas` |
| activo | BOOLEAN | No | Sí | `activo` |
| creado_en | TIMESTAMPTZ | No | Sí | `creado_en` |
| — | calculado | No | Sí | `semana_actual` (`semanaActual`: número, estado `sin_iniciar/en_curso/finalizado`) |

### 2.2 `escuelas` y `programas`

| Campo | DP | Expone v1 |
|---|---|---|
| escuelas.id, nombre, codigo, creado_en | No | Sí |
| programas.id, nombre, codigo, escuela_id, creado_en | No | Sí |

### 2.3 `usuarios`

| Campo | Tipo | DP | Expone v1 | Observación |
|---|---|---|---|---|
| id | SERIAL | Id | ✅ Sí | `id` (cadena) en `/personas` |
| nombre, apellido | VARCHAR(100) | Id | ✅ Sí | Se publican ambos y `nombre_completo` |
| correo | VARCHAR(255) único normalizado | Contacto | ✅ Sí | Correo institucional |
| rol | VARCHAR(20) CHECK (6 roles tras fase29) | No | ✅ Sí | Todas las personas, los seis roles; filtro `rol` |
| programa_id | FK programas | No | ✅ Sí | Como objeto `programa` (+ `escuela` derivada) |
| estado | VARCHAR(20) (`activo`/`inactivo`, validado en la app) | No | ✅ Sí | Sin CHECK en la BD |
| regional | VARCHAR(100) | No | ✅ Sí | |
| tipo_docente | `ANTIGUO`/`NUEVO` (DEFAULT `ANTIGUO` en todas las filas) | No | ✅ Sí, solo para `rol=docente` | Para los demás roles se publica `null`, porque el valor por defecto no significa nada |
| grupo_matriz_id | FK grupos_matriz | No | ✅ Sí | `grupo_vigente` (espejo de `docente_grupo_matriz`) |
| link_drive | TEXT | Enlace privado | **No** | Carpeta personal del docente |
| google_sub | VARCHAR(255) | Sensible-alto | **No** | Identificador de Google |
| foto_url | TEXT | Id | **No** | |
| ultimo_acceso | TIMESTAMPTZ | Id (comportamiento) | **No** | |
| tipo_documento | VARCHAR(5) (fase30) CHECK `CC/CE/TI/PA/PPT/PEP` | **Sensible-alto** | ✅ **Sí, completo** | `null` si no está registrado |
| numero_documento | VARCHAR(20) (fase30), normalizado: CC/TI `^[0-9]{3,15}$`, demás `^[A-Z0-9]{3,20}$` | **Sensible-alto** | ✅ **Sí, completo, como texto** | Conserva ceros iniciales. `null` si no está registrado; nunca se inventa. Índice único `uq_usuarios_documento (tipo, numero)` y CHECK «ambos o ninguno». Llave de cruce: tipo + número |
| creado_en | TIMESTAMP (sin zona) | No | ✅ Sí | Se publica en UTC (L6) |

**Calidad del documento** (`GET /calidad/documentos`, sin datos personales): totales con y sin documento, incompletos (uno sin el otro), no normalizados, duplicados por (tipo, número), mismo número con distinto tipo, conteo con el prefijo ficticio `00999` y desgloses por rol y por tipo. Gracias al índice único y al CHECK de fase30, «duplicados» e «incompletos» deberían ser 0; el endpoint lo verifica en cada base.

**Documentos sintéticos:** el piloto de nueve perfiles y las pruebas usan documentos ficticios con prefijo `00999`. En el entorno `sintetico` no deben cruzarse con la planta real; el entorno `institucional` no puede apuntar a las bases del piloto ni de pruebas (arranque defensivo).

### 2.4 `grupos_matriz`

| Campo | DP | Expone v1 | Nombre API |
|---|---|---|---|
| id, nombre, descripcion | No | Sí | |
| semestre (FK semestres) | No | Sí | `semestre` |
| tipo_docente (`ANTIGUO`/`NUEVO`) | No | Sí | |
| horas_totales | No | Sí | |
| num_proyectos, num_actividades, num_convenios_nuevos, num_convenios_dinamizados | No | Sí | `metas.{proyectos, actividades, convenios_nuevos, convenios_dinamizados}` |
| activo | No | Sí | |
| creado_en | No | Sí | |

### 2.5 `plantilla_entregables` («plantilla»)

| Campo | DP | Expone v1 | Observación |
|---|---|---|---|
| id, grupo_id, numero | No | Sí | |
| categoria, fase | No | Sí | También `categoria_normalizada` (calculada con `categoriaSlug`: capacitacion, proyecto, actividad1–4, convenio_nuevo, convenio_dinamizado, presupuesto) |
| mes, semana_numero | No | Sí | |
| entregable, descripcion_evidencia | No | Sí | |
| horas | No | Sí | |
| dias_inicio_desde_feb, dias_fin_desde_feb | No | No directamente | Se publican `fecha_inicio`/`fecha_limite` calculadas con el inicio del semestre |
| enlace_referencia | No (recurso institucional, p. ej. un formulario) | Sí | |
| tipo_evidencia (`drive/formulario/enlace/ninguna`), requiere_evidencia | No | Sí | Valores efectivos con `resolverRequisitoEvidencia` (si son NULL se infieren del texto) |
| importacion_id, origen_hoja_indice, origen_fila, semana_original, numero_original | No | No | Trazabilidad interna |

### 2.6 `proyectos` (iniciativas), `proyecto_docentes`, `proyecto_semanas`

| Campo | DP | Expone v1 |
|---|---|---|
| proyectos.id, titulo, descripcion | No | Sí |
| tipo (`proyecto/convenio/actividad/capacitacion`) | No | Sí |
| estado (`en_ejecucion/finalizado/suspendido`) | No | Sí |
| programa_id | No | Sí |
| docente_responsable_id | Id | Sí |
| fecha_inicio, fecha_fin_estimada, semanas, horas_totales | No | Sí |
| creado_en | No | Sí |
| proyecto_docentes.(docente_id, rol) | Id | Sí: `participantes[]` con `rol` (`responsable` o el valor de `proyecto_docentes.rol`, por defecto `colaborador`) |
| proyecto_semanas.* | No | No en v1 (soporte del reporte) |

Semestre de una iniciativa: **calculado por solapamiento**. Si `fecha_inicio ≤ semestre.fecha_fin` y `fecha_inicio + semanas×7 − 1 ≥ semestre.fecha_inicio`, la iniciativa toca el semestre (`contarProyectosActivos`). Sin `semanas` no tiene periodo.

### 2.7 `proyecto_entregables` (reporte)

| Campo | DP | Expone v1 | Observación |
|---|---|---|---|
| id | No | Sí | `reporte_id` dentro del ítem (null si no iniciado) |
| proyecto_semana_id → iniciativa | No | Indirecta | `iniciativa` del ítem |
| plantilla_id, docente_id | Id | Sí | Componen el id del ítem |
| descripcion, actividad_reportada, descripcion_reporte | Libre | **No** en v1 | Texto del docente |
| horas | No | Sí | `horas` efectivas: `COALESCE(pe.horas, tpl.horas)` |
| completado, fecha_completado | No | No directamente | Insumos de `estado` |
| estado_revision | No | No directamente | Insumo de `estado` (valor almacenado ≠ estado efectivo) |
| comentario_revision | Libre | **No** | Solo `tiene_comentario_revision` (booleano) |
| revisado_en, aprobado_en | No | Sí | `revisado_en`, `aprobado_en` |
| fecha_primer_envio, fecha_cargue_evidencia, num_envios | No | Sí | `fecha_primer_envio` (fecha Bogotá), `fecha_cargue_evidencia`, `num_envios` |
| fecha_real_entrega | No | Sí | `fecha_real_entrega` |
| url_evidencia | Enlace privado | **No** | Solo su conteo: `evidencias_registradas` |
| evidencia_exenta, justificacion_exencion | No / Libre | `evidencia_exenta` sí; la justificación **no** | |
| porcentaje_avance | No | Sí | |
| transversal | No | No en v1 | Candidato a agregar (aditivo) |
| problema_acceso_en | No | No en v1 | Candidato a agregar (aditivo) |
| creado_en | No | No en v1 | |

### 2.8 `entregable_eventos`

| Campo | DP | Expone v1 | Observación |
|---|---|---|---|
| id | No | Sí | |
| entregable_id, docente_id, plantilla_id | Id | Sí | Sin FK: el evento sobrevive al borrado del reporte |
| tipo | No | Sí | Valores que escribe el código: `envio`, `reenvio`, `retiro`, `observacion`, `aprobacion`, `reapertura`, `sin_acceso` (enumeración extensible) |
| estado_anterior, estado_nuevo | No | Sí | |
| actor_id | Id | Sí | Solo `actor.id` y `actor.tipo` (`docente`/`administrativo`), sin nombre |
| comentario | Libre | **Revisión** (texto libre) | |
| detalle (JSONB) | **Enlace privado** (contiene `url` y `drive_id` de las evidencias) | Solo `envio_numero` y `evidencias_ids[]` | Nunca crudo |
| creado_en | No | Sí | |

### 2.9 `entregable_evidencias`

| Campo | DP | Expone v1 |
|---|---|---|
| id, entregable_id, proyecto_id, plantilla_id, docente_id, semestre | Id | Sí |
| tipo_enlace (`drive_archivo/drive_carpeta/google_doc/google_hoja/google_presentacion/formulario/otro`) | No | Sí |
| estado (`vigente/reemplazada/retirada`) | No | Sí |
| envio_numero | No | Sí |
| creado_en, reemplazada_en | No | Sí |
| creado_por | Id | Sí (`creado_por_id`) |
| url, url_clave, drive_id | **Enlace privado** | **No** (requiere revisión específica; cada docente administra su Drive) |
| titulo | Libre | **No** |

### 2.10 `docente_grupo_matriz` (fase28)

| Campo | DP | Expone v1 |
|---|---|---|
| id, docente_id, grupo_id, vigente, desde, hasta | Id | Sí |
| origen (`vigente_al_migrar, evidencia_reportes, evidencia_excepciones, asignacion_admin, importacion, transicion_semestre, reconciliacion`), certeza (`alta/media/registrada`) | No | Sí. Permite saber si la fila es reconstruida o registrada. |
| evidencia (JSONB), creado_por, cerrado_por, motivo_cierre | Libre/Id | No |

### 2.11 `docente_responsables` (fase29)

| Campo | DP | Expone v1 |
|---|---|---|
| id, docente_id, responsable_id, tipo (`analista/gestor/pasante`), semestre | Id | Sí |
| vigente, inicio, fin | No | Sí |
| asignado_por, cerrado_por | Id | Sí, solo el id (`asignado_por_id`, `cerrado_por_id`) |
| motivo, motivo_cierre | Libre | No |
| creado_en, actualizado_en | No | Sí |

Se garantiza a lo sumo una fila vigente por `(docente, semestre, tipo)`. Las filas cerradas son inmutables y no se borran (trigger).

---

## 3. Datos calculados (definiciones oficiales)

Todas salen de `backend/src/services/matrizService.js` y `seguimientoService.js`. La API las **reutiliza**. Zona horaria: **America/Bogota**.

### 3.1 Ítem de matriz («entregable» en la API)

- **Población.** Para cada docente (`rol='docente'`) con grupo vigente cuyo `grupos_matriz.semestre = S`, un ítem por cada fila de `plantilla_entregables` del grupo (`SQL_MATRIZ`).
- **Reporte asociado.** Es la fila de `proyecto_entregables` con el mismo `plantilla_id` y `docente_id`, en una iniciativa del docente. Si hay varias se toma la de mayor `id` (con el índice de fase22 solo hay una).
- **Textos y fechas efectivos.** El override de `docente_entregable_excepciones` tiene prioridad. Si no hay, se usa la plantilla con `semestres.fecha_inicio + dias_*_desde_feb`.
- **Identificador del ítem en la API.** `"{docente_id}:{plantilla_id}"`, estable mientras no se borre la plantilla. Una plantilla con reportes no puede borrarse (`historicosService`).

### 3.2 Estado efectivo (`estadoEfectivo`)

| Condición (en orden) | Estado |
|---|---|
| No hay reporte | `no_iniciado` |
| `estado_revision = 'aprobado'` | `aprobado` |
| `estado_revision = 'observado'` | `observado` |
| `estado_revision = 'borrador'` | `borrador` |
| `completado = true` | `enviado` |
| Tiene evidencia, actividad, descripción o exención | `borrador` |
| En otro caso | `no_iniciado` (filas históricas con `'enviado'` por defecto sin envío real) |

Condiciones derivadas (`clasificarItem`). No son estados:

- `vencido`: `fecha_limite < hoy` y el estado es `no_iniciado`, `borrador` u `observado`.
- `exigible`: `fecha_limite ≤ hoy`.
- `entrega_tardia`: `fecha(primer_envio_en, Bogotá) > fecha_limite`.
- `requiere_accion_docente`: el estado es `no_iniciado`, `borrador` u `observado`.

Transiciones permitidas (`transicionDocente`, `transicionAdmin`, `transicionReapertura`):

```
no_iniciado/borrador --enviar--> enviado --observar(comentario)--> observado --reenviar--> enviado
enviado --retirar--> borrador          enviado --aprobar--> aprobado --reabrir(motivo≥10, admin)--> enviado|observado
observado: no se retira · aprobado: bloqueado salvo reapertura · sin_acceso: coordinación marca «no puedo abrir la evidencia» → observado
```

### 3.3 Indicadores (`calcularMetricas`)

| Indicador | Definición |
|---|---|
| `total` | Ítems de la población |
| `reportados` | Estado `enviado` + `aprobado` |
| `aprobados` | Estado `aprobado` |
| `enviados_pendientes_revision` | Estado `enviado` |
| `observados`, `borradores`, `no_iniciados` | Conteo por estado |
| `vencidos` | Ítems con `vencido` |
| `exigibles` | Ítems con `exigible` (también se publica como `esperado`) |
| `pct_reportado` | reportados ÷ total × 100 (1 decimal) |
| `pct_aprobado` | aprobados ÷ total × 100 |
| `pct_esperado` | exigibles ÷ total × 100 |
| `brecha` | aprobados − exigibles (en entregables) |
| `brecha_pct` | pct_aprobado − pct_esperado (en puntos porcentuales) |
| `cumplimiento_exigible` | exigibles aprobados ÷ exigibles × 100 (null si no hay exigibles) |
| `cumplimiento_reportado_exigible` | exigibles reportados ÷ exigibles × 100 |
| `semaforo` | `sin_datos` si total = 0; `sin_exigibles`; si no, `verde` (≥ 80), `amarillo` (≥ 50) o `rojo`, según `cumplimiento_reportado_exigible` |
| `horas_programadas / reportadas / aprobadas` | Suma de las horas efectivas |

En la API, como en `/admin/seguimiento`, **los porcentajes son `null` cuando `total = 0`**. Nunca se publica un 0 % engañoso.

### 3.4 Avance acumulado (`avanceAcumulado`, `evolucionAcumulada`)

- **Corte.** La semana pedida o, sin semana, la semana en curso. Si el semestre está cerrado, la última semana. Si es futuro, no hay corte.
- **Real.** Aprobados con `aprobado_en` (o `revisado_en`) hasta el corte, ÷ total.
- **Esperado.** Ítems con `fecha_limite ≤ corte`, ÷ total.
- **Brecha.** Real − esperado (pp). Tendencia frente a la semana anterior: `mejora`, `retrasa` o `se_mantiene`.
- **Partición** de los programados a la fecha: aprobados + en revisión + pendientes (sin vencer) + vencidos = programados a la fecha.

### 3.5 Bloque `alcance` (`construirAlcance`)

Cuantifica lo que **no** se pudo atribuir: `docentes_sin_grupo`, `reportes_fuera_de_matriz_vigente`, `entregables_atribuidos_por_fecha`, `entregables_sin_semestre` y `entregables_semestre_ambiguo`. También incluye el `criterio` textual. Se publica junto con los indicadores.

---

## 4. Relaciones entre perfiles

| Relación | Fuente | Cardinalidad |
|---|---|---|
| Docente → grupo vigente | `usuarios.grupo_matriz_id` | N:1 (0..1 por docente) |
| Docente → historial de grupos | `docente_grupo_matriz` | 1:N (a lo sumo 1 vigente) |
| Docente → analista / gestor / pasante | `docente_responsables` (tipo) | Por semestre: a lo sumo 1 vigente por tipo, con historial |
| Responsable → docentes | `docente_responsables.responsable_id` | 1:N por semestre |
| Docente ↔ iniciativa | `proyectos.docente_responsable_id` (responsable) ∪ `proyecto_docentes` (colaborador) | N:M |
| Coordinación / admin → docentes | Ninguna tabla: alcance global por rol | — |

---

## 5. Detección de cambios (resumen)

| Recurso API | ¿Marca fiable de cambio hoy? | Borrados | Estrategia v1 | Estrategia con outbox (E3) |
|---|---|---|---|---|
| semestres, escuelas, programas, grupos, plantilla | No | Sí | Carga completa | `/cambios` |
| docentes | No | Sí (sin historia) | Carga completa | `/cambios` |
| iniciativas | No | **Sí, en cascada** | Carga completa | `/cambios` |
| entregables (ítems) | Parcial (envío, revisión y aprobación sí; horas, semana y plantilla no) | Sí | Carga completa del semestre | `/cambios` + volver a pedir |
| eventos | Sí: solo inserción, `creado_en` + `id` | No (sin FK) | Cursor `(creado_en, id)` con margen de 5 min | Igual |
| evidencias | Sí para inserciones; `reemplazada_en` para reemplazos; se pierden con el borrado en cascada del reporte | Sí (cascada) | Carga por semestre | `/cambios` |
| responsables | `actualizado_en` (trigger) + inmutabilidad | No | Cursor por `actualizado_en` | Igual |
| indicadores | No aplica (dependen de hoy) | — | Instantánea diaria | Instantánea diaria |

---

## 6. Campos implementados en el bloque 2 (fuente de verdad)

Relaciones e ids estables: todos los ids son cadenas con el entero de la base, salvo el ítem de matriz (`"docente_id:plantilla_id"`). `docente_id`, `responsable.id`, `creado_por_id` → `GET /personas/{id}`; `grupo_id` → `/grupos/{id}`; `plantilla_id` → `/plantillas`; `iniciativa.id`/`proyecto_id` → `/iniciativas/{id}`; `reporte_id` (entregables) = `entregable_id` (evidencias).

| Recurso | Campos | Excluidos a propósito |
|---|---|---|
| `entregables` | id, docente_id, plantilla_id, grupo_id, semestre, numero, categoria, fase, mes, semana, entregable, descripcion_evidencia (texto de la plantilla), horas, fecha_inicio, fecha_limite (con excepción), estado, persistido, reporte_id, reportado, aprobado, vencido, exigible, entrega_tardia, requiere_accion_docente, requiere_evidencia, tipo_evidencia, evidencia_exenta, evidencias_registradas, tiene_comentario_revision, num_envios, porcentaje_avance, fecha_primer_envio, fecha_real_entrega, fecha_cargue_evidencia, aprobado_en, revisado_en, iniciativa{id, titulo, tipo, fuente}, excepcion_id | url_evidencia, enlaces, comentario_revision, actividad_reportada, descripcion_reporte, justificacion_exencion, motivo de la excepción |
| `iniciativas` | id, titulo, descripcion, tipo, estado, programa{id,nombre}, docente_responsable{id,nombre_completo}, participantes[{docente_id,rol}], fecha_inicio, fecha_fin_estimada, fecha_fin_cronograma, semanas, horas_totales, semanas_registradas, reportes, creado_en; detalle + cronograma[{id,numero,fecha_inicio,fecha_fin,reportes}] | — |
| `responsables` | id, semestre, tipo, vigente, inicio, fin, docente{id,nombre_completo}, responsable{id,nombre_completo,rol,estado}, asignado_por_id, cerrado_por_id, creado_en, actualizado_en | motivo, motivo_cierre |
| `evidencias` | id, entregable_id, docente_id, proyecto_id, plantilla_id, semestre, tipo_enlace, estado, envio_numero, creado_por_id, creado_en, reemplazada_en | url, url_clave, drive_id, titulo |
| `indicadores/*` | salida de `calcularMetricas` (porcentajes `null` si total = 0), `avanceAcumulado`, `evolucionAcumulada`, `construirAlcance`; por responsable, los campos de `por_responsable` del panel | — |

Limitaciones históricas que se conservan (no se inventa información): la población de un semestre es la de los docentes cuyo **grupo actual** es de ese semestre (igual que el panel); para semestres pasados sin historial de grupos el bloque `alcance` lo declara. Las evidencias anteriores a `entregable_evidencias` solo cuentan en `evidencias_registradas`. «Vencido» se calcula con la fecha de Bogotá de la petición (`meta.hoy`).
