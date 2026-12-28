# Plan de migración y carga institucional (fases 8 y 9)

| | |
|---|---|
| Estado | **Plan. No hay importadores implementados ni datos cargados** |
| Fases | 8 (docentes, escuelas, programas, enlaces de Drive) y 9 (grupos, metas, entregables, fechas), aplazadas por dependencia de información institucional (`PLAN_AJUSTES_DICIEMBRE_2026.md` §8.2) |
| Requisitos | REQ-07, REQ-08 (carga de enlaces) y REQ-09 |
| Esquema de referencia | Leído de `proysocial_test` (37 migraciones, sin fase31) el 28-dic-2026, de `information_schema` y `pg_constraint`. Antes de la carga se contrasta con el esquema del entorno destino |
| Migraciones | Ninguna prevista. Si los formatos exigen datos sin columna (§4.8), se propondrán aparte, con autorización |

## 1. Principios

1. **No se escribe nada sin una simulación aprobada.** Cada carga pasa por estas etapas, en orden:
   1. recepción;
   2. validación;
   3. simulación (*dry run*);
   4. informe;
   5. aprobación institucional;
   6. carga transaccional;
   7. verificación.
2. **Sin inventar datos.** Lo que falte en el archivo queda vacío o se rechaza. Nunca se completa con valores supuestos: ni escuelas, ni grupos, ni fechas, ni metas.
3. **Idempotencia.** Repetir la misma carga no crea duplicados (§9).
4. **Reutilizar lo existente:**
   - `xlsxReader.js` (lector con límites);
   - `usuariosService.js` (validaciones y auditoría de usuarios);
   - `asignacionDocenteService.cambiarGrupo` (historial de grupos con `origen = 'importacion'`);
   - el importador de matrices (`matrixImportService`/`matrixImportDb`, `importaciones_matriz`, `archivo_sha256`);
   - `historicosService` (no tocar plantillas con reportes);
   - `scripts/test-aislado.js` para los ensayos.
5. **Datos personales.** Los archivos reales no entran en el repositorio, en las pruebas ni en los registros. Los informes de errores identifican por fila y por correo enmascarado.
6. **Entornos.**
   - Ensayos: solo en bases desechables `proysocial_itest_*` y, después, en `proysocial_test`, con datos sintéticos equivalentes.
   - Piloto (Cloud SQL): nunca sin autorización explícita y respaldo verificado.

## 2. Recepción de los formatos Excel

| Paso | Detalle |
|---|---|
| Canal | Entrega institucional fuera del repositorio. Los archivos se guardan fuera de `C:\app_Proyec_social` |
| Registro | Por cada archivo: nombre, SHA-256, fecha, quién lo entrega y versión del formato |
| Aceptación técnica | `.xlsx` válido dentro de los límites de `xlsxReader.LIMITES`, hojas esperadas presentes, encabezados reconocidos (normalización ya usada por el importador, P0-02) y sin fórmulas sin valor guardado |
| Versión del formato | Cada formato lleva una hoja o celda con su versión. Una versión desconocida se rechaza antes de validar filas |
| Rechazo | Archivo duplicado (mismo SHA-256 ya cargado), hojas faltantes o encabezados ambiguos: se devuelve sin procesar, con el motivo |

Formatos esperados (a contrastar con los que se diseñen para la recolección):

| Formato | Hoja o entidad | Fase |
|---|---|---|
| F1 | Escuelas y programas | 8 |
| F2 | Docentes (identidad, programa, tipo, regional, enlace de Drive) | 8 |
| F3 | Semestre del periodo (si no existe en el sistema) | 9 |
| F4 | Grupos de matriz con metas | 9 |
| F5 | Entregables por grupo (plantilla con semana y fechas) | 9 |
| F6 | Asignación docente → grupo | 9 |
| F7 | Responsables por docente y semestre (gestor, analista, pasante). Opcional | 9 |

## 3. Orden de carga y dependencias

```
F1 escuelas → F1 programas → F2 docentes                          (fase 8)
F3 semestre → F4 grupos (+ metas) → F5 entregables → F6 asignaciones → F7 responsables   (fase 9)
```

Cada etapa exige que la anterior esté cargada **y verificada**. Las asignaciones necesitan docentes (fase 8) y grupos del semestre (fase 9).

## 4. Campos que exige el esquema actual

Columnas reales, nulabilidad, valores por omisión y restricciones. «Generado» significa que no viene del archivo.

### 4.1 `escuelas`

| Campo | Obligatorio | Tipo y restricción |
|---|---|---|
| `nombre` | **Sí** | `varchar(200)`, no vacío. Único sin distinguir mayúsculas ni espacios (`lower(btrim(nombre))`) |
| `codigo` | No | `varchar(50)`. Único en mayúsculas y sin espacios si viene informado |
| `id`, `creado_en` | Generado | — |

### 4.2 `programas`

| Campo | Obligatorio | Tipo y restricción |
|---|---|---|
| `nombre` | **Sí** | `varchar(200)`, no vacío. Único (exacto y `lower(btrim)`) |
| `codigo` | **Sí en la práctica** | `varchar(50)`. La columna admite NULL, pero el CHECK `chk_programas_codigo_no_vacio` (NOT VALID) **exige código no vacío en filas nuevas**. Único (exacto y `upper(btrim)`) |
| `escuela_id` | No en el esquema; **sí por política** | FK a `escuelas`, `ON DELETE RESTRICT`. Sin escuela, el docente aparece en «Sin escuela asignada» en los reportes |

### 4.3 `usuarios` (docentes)

| Campo | Obligatorio | Tipo y restricción |
|---|---|---|
| `nombre` | **Sí** | `varchar(100)` |
| `apellido` | **Sí** | `varchar(100)` |
| `correo` | **Sí** | `varchar(255)`. Único, también en `lower(trim(correo))`. Debe ser el correo institucional con el que el docente inicia sesión con Google |
| `rol` | **Sí** | `admin`, `coordinacion`, `gestor`, `analista`, `pasante` o `docente`. La carga solo crea `docente` |
| `estado` | Sí (por omisión `activo`) | `varchar(20)` |
| `tipo_docente` | No (por omisión `ANTIGUO`) | `ANTIGUO` o `NUEVO`. Debe coincidir con el tipo del grupo asignado |
| `programa_id` | No en el esquema; **sí por política** | FK a `programas`, `ON DELETE SET NULL` |
| `tipo_documento` y `numero_documento` | No, pero **juntos o ninguno** | Tipos: CC, CE, TI, PA, PPT, PEP. CC y TI: `^[0-9]{3,15}$`; los demás: `^[A-Z0-9]{3,20}$`. Par único. Datos protegidos (fase30) |
| `regional` | No | `varchar(100)` |
| `link_drive` | No en el esquema | `text`. La aplicación lo exige al editar el perfil (§7) |
| `grupo_matriz_id` | No | **No se carga directamente**: se asigna con `cambiarGrupo` (§4.7) |
| `google_sub`, `foto_url`, `ultimo_acceso` | Generado al iniciar sesión | — |

Un *trigger* (`trg_usuarios_rol_responsables`) valida cambios de rol de quien tiene asignaciones de responsable.

### 4.4 `semestres`

| Campo | Obligatorio | Tipo y restricción |
|---|---|---|
| `codigo` | **Sí** (clave) | `^[0-9]{4}[AB]$` |
| `fecha_inicio`, `fecha_fin` | **Sí** | `date`, con `fecha_fin >= fecha_inicio` |
| `numero_semanas` | Sí (por omisión 16) | `> 0` |
| `activo` | Sí (por omisión `false`) | Un solo semestre activo (índice único parcial). La carga **no** cambia el semestre activo: eso es una decisión administrativa aparte |

### 4.5 `grupos_matriz` (grupos y metas)

| Campo | Obligatorio | Tipo y restricción |
|---|---|---|
| `nombre` | **Sí** | `varchar(100)`. Único por semestre (`semestre, lower(trim(nombre))`) |
| `semestre` | **Sí** | FK a `semestres`. Ojo: el valor por omisión `'2026A'` es heredado; la carga siempre lo informa |
| `horas_totales` | **Sí** (sin valor por omisión) | `integer`, meta de horas |
| `num_proyectos`, `num_actividades`, `num_convenios_nuevos`, `num_convenios_dinamizados` | Sí (por omisión 0) | `integer`, metas. Un 0 por omisión significa «sin meta»: el formato debe distinguir 0 explícito de vacío |
| `tipo_docente` | No | `ANTIGUO` o `NUEVO` |
| `descripcion` | No | `text` |
| `activo` | No (por omisión `true`) | — |

### 4.6 `plantilla_entregables`

| Campo | Obligatorio | Tipo y restricción |
|---|---|---|
| `grupo_id` | No en el esquema; **sí en la práctica** | FK a `grupos_matriz`, `ON DELETE CASCADE` |
| `numero` | **Sí** | `integer`, orden dentro del grupo. Sin restricción única en el esquema: la unicidad (grupo, número) se valida en la carga |
| `entregable` | **Sí** | `text` |
| `semana_numero` | No en el esquema; **sí para el calendario** | `integer`, dentro de `1..numero_semanas` |
| `dias_inicio_desde_feb`, `dias_fin_desde_feb` | No en el esquema; **sí para fechas y exigibilidad** | Desplazamiento en días desde `semestres.fecha_inicio`; el nombre es heredado del semestre A. Fecha efectiva = `fecha_inicio + días`. Sin fecha fin, el entregable nunca es exigible |
| `categoria`, `fase`, `mes` | No | La categoría decide la línea de meta (proyecto, actividad, convenio nuevo o dinamizado). `mes` es texto heredado: el calendario usa la fecha efectiva |
| `horas` | No | `numeric`. Suma a las horas programadas |
| `descripcion_evidencia`, `enlace_referencia` | No | `text` |
| `tipo_evidencia` | No | `drive`, `formulario`, `enlace` o `ninguna` |
| `requiere_evidencia` | No | `boolean` |
| `importacion_id`, `origen_hoja_indice`, `origen_fila`, `semana_original`, `numero_original` | Generado por el importador | Trazabilidad al archivo |

### 4.7 Asignaciones y responsables

**`docente_grupo_matriz`** (historial de grupos): se escribe **solo** mediante `cambiarGrupo`, que actualiza también `usuarios.grupo_matriz_id`.
- Campos obligatorios: `docente_id`, `grupo_id`, `origen` y `certeza`. Para una carga, `origen = 'importacion'` y `certeza = 'registrada'`, por la restricción `dgm_certeza_coherente`.
- Con origen `importacion`, `desde` es obligatorio.
- Un solo tramo vigente por docente.
- Los *triggers* `trg_dgm_validar` y `trg_dgm_proteger` validan las inserciones y protegen el historial.
- Las asignaciones ordinarias solo se admiten en grupos del **semestre activo**.

**`docente_responsables`** (opcional, F7): se escribe mediante `responsablesService.asignarResponsable`.
- Campos obligatorios: `docente_id`, `responsable_id`, `tipo` (`analista`, `gestor` o `pasante`), `semestre` y `motivo` (de 5 a 500 caracteres).
- Docente y responsable deben ser personas distintas.
- Un responsable vigente por (docente, semestre, tipo).
- Un *trigger* valida los roles.

### 4.8 Datos que hoy no tienen columna

| Dato posible en los formatos | Situación |
|---|---|
| Subtipo de convenio de una iniciativa | Sin columna. Propuesta pendiente desde la fase 6 |
| Historial de programa y escuela del docente | Sin tabla. Propuesta `docente_programa_historial` (fase 7, §8) |
| Relación coordinador–escuela | Sin tabla. Propuesta `usuario_escuela` (fase 7, §9) |
| Fechas absolutas por entregable | El esquema guarda desplazamientos desde el inicio del semestre. La carga convierte la fecha absoluta en desplazamiento y rechaza fechas fuera del semestre |

## 5. Validaciones por entidad

| Entidad | Validaciones (bloqueantes, salvo «aviso») |
|---|---|
| Escuelas | Nombre obligatorio; duplicados dentro del archivo y contra la base (`lower(btrim)`); código único |
| Programas | Nombre y código obligatorios y únicos; la escuela existe en la base o en el mismo lote; aviso si no tiene escuela |
| Docentes | Nombre, apellido y correo obligatorios; correo con formato válido y del dominio institucional (`GOOGLE_DOMAIN`); correo único en el archivo y en la base. Si ya existe con otro rol, se rechaza: la carga no cambia roles. Programa existente; `tipo_docente` válido; tipo y número de documento juntos con el patrón del tipo; documento único |
| Semestres | Código `^[0-9]{4}[AB]$`; inicio menor o igual que fin; semanas mayor que 0; las fechas no se solapan con otro semestre (aviso); no se activa |
| Grupos y metas | Nombre único por semestre; semestre existente; `horas_totales` obligatorio y mayor o igual que 0; metas enteras mayores o iguales que 0 y vacío distinto de 0 (aviso si una meta queda en 0 por omisión); tipo de docente válido |
| Entregables y fechas | Grupo existente o del lote; número único dentro del grupo; texto obligatorio; semana entre 1 y las semanas del semestre; inicio menor o igual que fin; fechas dentro del semestre; coherencia entre semana y fecha (aviso); categoría reconocida para la línea de meta (aviso si no corresponde a ninguna); horas mayores o iguales que 0; tipo de evidencia válido |
| Asignaciones | Docente y grupo existentes; mismo `tipo_docente`; grupo del semestre activo; un grupo por docente y semestre; aviso si el docente ya tiene un grupo vigente distinto (cambio de grupo) |
| Responsables | Responsable existente con el rol del tipo; distinto del docente; semestre existente |

## 6. Duplicados

- **Dentro del archivo:** claves naturales normalizadas (sin tildes, sin espacios dobles, sin distinguir mayúsculas).

| Entidad | Clave natural |
|---|---|
| Escuela | Nombre o código |
| Programa | Código o nombre |
| Docente | Correo, y también tipo y número de documento |
| Grupo | (semestre, nombre) |
| Entregable | (grupo, número) |
| Asignación | (docente, semestre) |

- **Contra la base:** las mismas claves que los índices únicos del §4.
- **Sospechas (aviso, no bloqueo):** mismo nombre completo con correos distintos; mismo documento con nombres distintos. Se listan para revisión humana.

## 7. Enlaces de Drive

- Política vigente: cada docente usa su Drive y ProySocial solo guarda el enlace, sin API de Drive (`evidencias-solo-enlaces`).
- **Validación de forma** (sin abrir el enlace):
  - URL `https`;
  - host en la lista ya usada por la aplicación (`drive.google.com`, `docs.google.com`, `drive.usercontent.google.com`, de `matrizService.js`);
  - ruta de carpeta (`/drive/folders/<id>`) o de archivo;
  - sin espacios;
  - longitud razonable.
- **No se verifica** el acceso ni el permiso de compartir: requeriría la API de Drive, fuera de la política. El informe lo indica.
- **Duplicados:** dos docentes con el mismo enlace generan un aviso.

## 8. Mapeo de columnas Excel al esquema

Se define por formato y versión en un archivo de configuración versionado (sin datos), con los mismos alias normalizados que el importador de matrices. Esqueleto inicial, a ajustar cuando existan los formatos:

| Formato · columna (propuesta) | Destino | Transformación |
|---|---|---|
| F1 · Escuela | `escuelas.nombre` | `btrim`, espacios simples |
| F1 · Código escuela | `escuelas.codigo` | Mayúsculas |
| F1 · Programa / Código programa | `programas.nombre` / `programas.codigo` | Ídem |
| F2 · Nombres / Apellidos | `usuarios.nombre` / `usuarios.apellido` | `btrim`, sin recortar tildes |
| F2 · Correo institucional | `usuarios.correo` | Minúsculas, `trim` |
| F2 · Tipo / Número de documento | `tipo_documento` / `numero_documento` | Mayúsculas; quitar puntos y espacios |
| F2 · Programa (código) | `usuarios.programa_id` | Búsqueda por código (o nombre) |
| F2 · Tipo de docente | `usuarios.tipo_docente` | `ANTIGUO` o `NUEVO` |
| F2 · Regional | `usuarios.regional` | — |
| F2 · Carpeta de Drive | `usuarios.link_drive` | Validación del §7 |
| F3 · Código / Inicio / Fin / Semanas | `semestres.*` | Fechas de Excel (serie o texto) a `date` en Bogotá |
| F4 · Grupo / Semestre / Tipo docente | `grupos_matriz.nombre` / `semestre` / `tipo_docente` | — |
| F4 · Meta horas, proyectos, actividades, convenios nuevos, convenios dinamizados | `horas_totales`, `num_*` | Entero mayor o igual que 0; vacío distinto de 0 |
| F5 · Grupo / N.º / Entregable / Categoría / Fase | `plantilla_entregables.*` | — |
| F5 · Semana / Fecha inicio / Fecha fin | `semana_numero`, `dias_inicio_desde_feb`, `dias_fin_desde_feb` | Fecha menos `semestres.fecha_inicio`, en días |
| F5 · Horas / Evidencia / Tipo de evidencia | `horas`, `descripcion_evidencia`, `tipo_evidencia` | — |
| F6 · Correo docente / Grupo / Semestre | `cambiarGrupo(docente, grupo)` | Búsqueda por correo y por (semestre, nombre) |
| F7 · Correo docente / Correo responsable / Tipo / Semestre | `asignarResponsable(...)` | Motivo fijo de carga («Carga institucional <lote>») |

## 9. Simulación (dry run) e informe por fila

- **Ejecución:** la simulación ejecuta **toda** la lógica dentro de una transacción que termina en `ROLLBACK`, o sin escribir. Así detecta también las violaciones de restricciones y *triggers*.
- **Resultado por fila:** `crear`, `actualizar` (con los campos que cambian), `sin cambios`, `rechazar` (con los motivos) o `aviso`.
- **Informe** (Excel y resumen):
  - archivo, hoja y fila de origen;
  - entidad, clave natural (correo enmascarado);
  - acción, campo, valor recibido, motivo y severidad;
  - totales por acción y entidad.
- **Bloqueo:** con errores bloqueantes no se puede aprobar la carga del lote.
- **Huella:** el informe guarda el SHA-256 de cada archivo y la versión del mapeo, para garantizar que se carga exactamente lo simulado.

## 10. Aprobación institucional

- Responsables: la coordinación de Proyección Social y la persona responsable de los datos personales.
- Aprueban el informe de una simulación concreta (lote, huellas, totales).
- La aprobación se registra con fecha, persona y lote.
- Cualquier cambio en un archivo genera otra huella y exige otra simulación y otra aprobación.

## 11. Carga transaccional

- **Una transacción por etapa** del §3. Si una fila falla, la etapa entera se revierte (todo o nada).
- **Bloqueo de concurrencia:** `pg_advisory_xact_lock` con una clave de carga institucional, siguiendo el patrón del importador.
- **Escritura por los servicios existentes** (usuarios, `cambiarGrupo`, `asignarResponsable`, importador de plantillas), nunca con SQL directo que salte validaciones, auditoría o *triggers*.
- **Trazabilidad:**
  - registro de lote (uuid, archivos y huellas, aprobación, resumen);
  - `importaciones_matriz` para las plantillas;
  - `auditoria_eventos` para los cambios de usuarios;
  - `docente_grupo_matriz` con `origen = 'importacion'`.
- **Protección de históricos:** no se modifican plantillas con reportes (`historicosService`) ni grupos de semestres cerrados.

## 12. Reejecuciones sin duplicados

- **Mismo archivo:** el mismo SHA-256 ya cargado se rechaza. Para recargar a propósito, se vuelve a aprobar.
- **Conciliación por clave natural:**
  - existe y es igual → `sin cambios`;
  - existe con diferencias → `actualizar`, solo los campos permitidos y nunca el rol ni el correo;
  - no existe → `crear`.
- **Asignaciones:** si el docente ya está en ese grupo, no se hace nada; no se crean tramos repetidos.
- **Responsables:** si ya está vigente, no se hace nada.
- **Prueba de idempotencia:** cargar dos veces el mismo lote en una base desechable deja los mismos conteos.

## 13. Estrategia de reversión

1. **Antes de cargar:** respaldo verificado del entorno destino (patrón `piloto-respaldo-verificar.mjs`) y conteos de referencia por tabla.
2. **Durante la carga:** fallo de una etapa → `ROLLBACK` automático de esa etapa. Las etapas anteriores ya verificadas se conservan.
3. **Después, por lote:** script de reversión que borra lo que el lote **creó**, identificado por el registro de lote, en orden inverso:

   | Paso | Qué se borra |
   |---|---|
   | 1 | Responsables |
   | 2 | Asignaciones (cierre de tramos con motivo) |
   | 3 | Plantillas sin reportes |
   | 4 | Grupos sin docentes |
   | 5 | Docentes que nunca han iniciado sesión |
   | 6 | Programas y escuelas sin referencias |

   Lo que el lote **actualizó** se restaura con los valores anteriores guardados en el informe. Si algo ya tiene uso real (reportes, inicios de sesión), no se borra: se informa para decisión manual.
4. **Último recurso:** restaurar el respaldo, con autorización.

## 14. Verificación posterior a la carga

- **Conteos:**
  - por tabla, antes y después, contra los totales aprobados;
  - docentes por programa y escuela;
  - grupos por semestre;
  - entregables por grupo.
- **Integridad:**
  - sin programas sin escuela (salvo los aprobados);
  - docentes con programa;
  - un grupo vigente por docente;
  - tipos de docente coherentes;
  - entregables con fechas dentro del semestre.
- **Funcional:**
  - reportes institucionales (fase 7) con las cifras esperadas;
  - muestra de docentes revisada en su panel y en su matriz;
  - indicadores con exigibilidad coherente con las fechas.
- **Seguridad:**
  - nadie obtiene permisos nuevos;
  - ningún rol cambia;
  - los gestores y analistas ven solo sus docentes asignados.
- **Acta:** informe firmado de verificación, adjunto al registro del lote.

## 15. Dependencias para ejecutar este plan

| # | Dependencia | Responsable |
|---|---|---|
| 1 | Formatos de recolección definitivos (F1–F7) con versión, y su contraste con el §4 | Institución, con soporte técnico |
| 2 | Información diligenciada y depurada: docentes, escuelas, programas, grupos, metas, entregables y fechas | Institución |
| 3 | Autorización de tratamiento de datos personales (documento de identidad, correo) | Institución, responsable de datos |
| 4 | Semestre del periodo definido (código, fechas, semanas) y decisión de cuándo activarlo | Coordinación |
| 5 | Decisiones abiertas: subtipo de convenio; si las metas cambian dentro del semestre; si se cargan responsables (F7) | Institución |
| 6 | Si los formatos traen datos sin columna (§4.8): autorizar las migraciones propuestas o descartar esos datos | Institución, con autorización técnica |
| 7 | Entorno destino y ventana de carga; respaldo verificado previo | Coordinación técnica |
| 8 | Implementación de los importadores (simulación, informe, carga, reversión) con pruebas en bases desechables | Desarrollo, **cuando se autorice** |
| 9 | Persona que aprueba cada simulación (§10) | Institución |

## 16. Fuera de alcance de este documento

- Implementar los importadores.
- Cargar datos reales.
- Crear usuarios o grupos.
- Crear migraciones.
- Cambiar permisos o fórmulas.
- Activar la preaprobación.
