# Reportes institucionales y reporte individual del docente (Fase 7)

| | |
|---|---|
| Rama | `feat/ajustes-proysocial-diciembre-2026` (sobre la fase 6, `8b0d30e`) |
| Estado | Implementado y probado en local, **sin commit y sin migraciones** |
| Pantalla | `/admin/informes` («Reportes institucionales»), en el riel lateral de Seguimiento y de Indicadores |
| Permiso | `reportes.exportar` (ya existía): administración, coordinación, gestor y analista. Pasante y docente no tienen acceso |
| Requisitos | REQ-03 (reportes por escuela con avance semanal) y REQ-04 (informe individual) del plan |
| Pendiente de autorización | Coordinadores de escuela y Dirección de Relacionamiento Externo (§9), clasificación histórica de escuela y programa (§8), envíos periódicos (§11) |

## 1. Auditoría de lo que ya existía

| Pieza | Qué hace | Uso en la fase 7 |
|---|---|---|
| `matrizService.js` (`calcularMetricas`, `metricasConNulos`, `loadMatrixForDocentes`, calendario) | Motor canónico. Matriz de N docentes con una sola carga SQL e historial de grupos | **Reutilizado sin cambios de fórmula.** Se añaden dos funciones: `cumplimientoAlCorte` (cumplimiento a una fecha pasada con la misma regla de exigibilidad) y `corteSemana` (expone `corteDeSemana`) |
| `indicadores.js` (`conteosDe`, `consolidar`) | Consolidado ponderado Σnum/Σden | **Única** fuente de los consolidados de escuela, programa e institución |
| `seguimientoService.js` (`leerFiltros`) | Validación estricta de filtros de `/admin/seguimiento` | Reutilizado: los filtros de los reportes amplían ese lector (`escuela_id=sin`, `q`, `orden`, `dir`) |
| `desempenoDocente.js` (fase 6) | Contrato del panel del docente, metas, evolución verificable | Reutilizado. Se extrae `nucleoMeta`, que comparten el panel y los consolidados, y cargadores por lote (grupos, iniciativas, eventos) |
| `permisos.js` (`guardiaAdmin`, `RUTAS_ADMIN`, `req.alcance`) | Permiso por ruta, alcance de gestor y analista, semestre, 404 por recurso | Reutilizado. Una regla nueva asigna `/informes*` a `reportes.exportar` |
| `ReportsMetrics.tsx`, `AdminDashboard.tsx`, `IndicadoresGrupo.tsx` | Métricas operativas, panel global, metas por grupo | Sin cambios. No miden lo mismo (conteos operativos y metas declaradas) y se conservan |
| `AvanceConsolidado.tsx` | Seguimiento por docente con filtros e inspector | Sin cambios. Los reportes amplían la agregación (escuela, programa, institución) y la exportación |
| `DesempenoDocente.tsx` (fase 6) | Panel «Mi desempeño» | **Reutilizado** en modo `admin` de solo lectura para el reporte individual |
| `xlsxReader.js` | Lector de Excel del importador | Se usa en las pruebas para leer los libros generados |
| `emailService.js` | Cola de correos con deduplicación diaria, reintentos y un *worker* con `setInterval` | Solo se audita (§11). Los reportes no encolan correos |
| Exportaciones | No existían (`reportes.exportar` estaba declarado sin endpoint) | Nuevas: `xlsxWriter.js` y `pdfWriter.js`, sin dependencias nuevas |

No hay un segundo motor de indicadores. Cada consolidado sale de `consolidar(conteosDe(metricasConNulos(...)))`, igual que el seguimiento y la API institucional.

## 2. Arquitectura

```
/admin/informes (React)              ← estado en la URL: vista, semestre, escuela, programa, grupo, q, orden, dir, semana, docente
  ├─ consolidado → GET /admin/informes              (una solicitud por vista)
  ├─ semanal     → GET /admin/informes/semanal
  ├─ docente     → GET /admin/docentes/:id/desempeno (DesempenoDocente modo="admin")
  └─ Excel / PDF → GET /admin/informes/exportar?formato=&nivel=&…   (mismos filtros y alcance)

guardiaAdmin (permiso + alcance + semestre + 404 por recurso)
  → reportesService.cargarPoblacion: docentes candidatos (1 SQL con alcance y filtros) → loadMatrixForDocentes (1 SQL)
    → cargadores por lote (grupos, iniciativas, eventos, responsables, opciones de filtros)
  → filas por docente (motor canónico) → consolidar por escuela, programa e institución (ponderado)
```

- **Cuatro niveles.** Institucional, escuela y programa son el mismo reporte con filtros. Docente es el contrato de la fase 6 con la identificación del docente añadida.
- **Navegación progresiva.** Una fila del comparativo de escuelas filtra por esa escuela. Una fila de programas filtra por ese programa. Un docente abre su reporte individual. «Volver» y las migas quitan solo el último nivel y conservan los filtros y el orden, porque viven en la URL.
- **El alcance va antes que los agregados.** Los candidatos se calculan en PostgreSQL con los ids del alcance. Fuera de ellos ningún docente entra en una suma.
- **La interfaz no calcula indicadores.** Solo presenta lo que recibe; una prueba lo comprueba.

## 3. Endpoints y contratos

| Endpoint | Permiso | Respuesta |
|---|---|---|
| `GET /admin/informes` | `reportes.exportar` | Reporte consolidado `version: 1` (abajo) |
| `GET /admin/informes/semanal` | `reportes.exportar` | Seguimiento semanal `version: 1` |
| `GET /admin/informes/exportar` | `reportes.exportar` | Archivo `xlsx` o `pdf` con `Content-Disposition: attachment`, `Cache-Control: no-store` y `X-Content-Type-Options: nosniff` |
| `GET /admin/docentes/:id/desempeno` | `docentes.consultar` (sin cambios) | Contrato de la fase 6, más el bloque `docente` |

**Filtros:** `semestre`, `escuela_id` (o `sin`), `programa_id`, `grupo_id`, `docente_id`, `analista_id`, `gestor_id`, `q` (hasta 80 caracteres; los comodines de LIKE se escapan), `orden` (`cumplimiento`, `brecha`, `pendientes`, `nombre`), `dir` y `semana` (solo en el semanal).
- Un valor inválido o repetido devuelve 400.
- Un id fuera de alcance devuelve 404.
- Un semestre no activo sin `seguimiento.historico` devuelve 403 `SEMESTRE_NO_AUTORIZADO`.
- Exportar exige además `formato` (`xlsx`, `pdf`) y `nivel` (`institucional`, `escuela`, `programa`, `semanal`, `docente`), con el id que cada nivel requiere (400 si falta). Una escuela, un programa o un docente inexistente devuelve 404.

**Reporte consolidado:**

| Campo | Contenido |
|---|---|
| `nivel` | `institucional`, `escuela` o `programa` |
| `contexto` | `semestre`, `semestre_activo`, `historico`, `fecha_corte`, `semana_academica`, `estado_semestre`, `flujo_preaprobacion`, `clasificacion` (`tipo`, `historica_disponible`, `aviso`) |
| `alcance_usuario` | `global` o `asignados` |
| `filtros.descripcion` | Los filtros aplicados en lenguaje claro |
| `resumen` | `docentes_activos`, `docentes_con_grupo`, `docentes_sin_grupo`, `escuelas_incluidas`, `programas_incluidos`, `indicadores` (contrato v1 consolidado), `horas`, `distribucion_semaforo` y `revision` (`null` con el flujo apagado) |
| `escuelas`, `programas` | Por escuela y programa: `indicadores` consolidados, `docentes_con_grupo`, `distribucion_semaforo`, `horas`, `revision` |
| `docentes` | Por docente: identificación, `grupo`, `indicadores`, `conteos`, `horas`, `metas`, `responsables`, `revision` |
| `docentes_sin_grupo` | Docentes activos sin grupo en el semestre |
| `evolucion` | Serie semanal y mensual verificable del conjunto |
| `metas` | Metas consolidadas por unidad (§6) |
| `alertas` | Alertas operativas |
| `opciones` | Escuelas, programas y grupos **del alcance**, para los filtros |
| `calendario`, `limitaciones`, `avisos` | Calendario del semestre, limitaciones metodológicas y avisos |

**Reporte semanal:** `semana`, `semanas_disponibles`, `consolidado` y `docentes[]`. Cada uno trae `acumulado`, `variacion`, `movimiento` y `estado_actual` (§7), más `definiciones`.

**Errores semanales:**

| Código | Causa |
|---|---|
| 409 `SIN_CALENDARIO` | El semestre no tiene calendario |
| 400 `SEMANA_INVALIDA` | La semana no existe en el calendario |
| 400 `SEMANA_FUTURA` | La semana aún no ha comenzado |

**API institucional:** sin campos nuevos ni cambios. `/admin/docentes/:id/desempeno` solo añade `docente`; una prueba de compatibilidad lo verifica.

## 4. Reportes institucional, de escuela y de programa

- **Institucional:**
  - semestre, corte y semana;
  - docentes activos, con grupo y sin grupo;
  - escuelas y programas incluidos;
  - programados, exigibles, aprobados y exigibles aprobados;
  - real, esperado, cumplimiento y brecha;
  - vencidos, observados y pendientes de revisión;
  - semáforo con texto;
  - desglose preliminar y definitivo solo con el flujo de preaprobación activo.
- **Escuela:** comparativo de las escuelas **autorizadas**. Al elegir una, se ven su evolución semanal y mensual, el comparativo de programas, los docentes, la distribución por semáforo y por estado, alertas y metas. Los docentes cuyo programa no tiene escuela se agrupan en «Sin escuela asignada»; nunca se ocultan.
- **Programa:** docentes activos y con grupo, indicadores, evolución, distribución, pendientes, revisión, metas y acceso a cada docente.
- **Ponderación:** el consolidado es siempre `Σ exigibles aprobados ÷ Σ exigibles`. Nunca se promedian porcentajes. Ejemplo verificado: 10/10 y 0/90 dan 10 %, no 50 %.
- **Sin datos no es cero:**
  - una escuela sin docentes, un programa sin entregables o un grupo sin plantillas dan `cumplimiento_pct: null` y el semáforo `sin_entregables` o `no_aplica`;
  - la interfaz muestra «Sin entregables» o «No aplica»;
  - un docente sin exigibles no cuenta como 0 % en la distribución.
- **Unidades:** entregables, horas y metas se presentan por separado. «Registrado» (iniciativas declaradas) y «aprobado» (validado por revisión) se rotulan y nunca se mezclan.

## 5. Reporte individual

- Usa `GET /admin/docentes/:id/desempeno`. Contrato y autorización verificados: la guardia aplica `docentes.consultar`, el alcance (404 fuera de él) y el semestre (403).
- **Idéntico a la vista del docente:** `indicadores`, `complementarios`, `evolucion`, `tendencia`, `calendario`, `metas` y `acciones` coinciden con `GET /docente/:id/desempeno`, y `indicadores` coincide además con la fila del docente en el consolidado (prueba de integración 4 y 5). Las únicas diferencias son intencionadas:
  - la consulta administrativa pone en `null` los enlaces y verbos de acción del docente (`enlace`, `accion`);
  - añade el bloque `docente`: nombre, programa y escuela vigentes, grupo del semestre, `clasificacion: "vigente"`.
- **Interfaz:** `DesempenoDocente` con `modo="admin"`.
  - Textos en tercera persona («Desempeño del docente»).
  - Sin selector de semestre propio: lo fija la pantalla.
  - Sin botones de acción.
  - Los mensajes del backend se rotulan «Mensajes que ve el docente en su panel», con la responsabilidad en tercera persona.
  - Cabecera con escuela, programa y grupo, y «Volver al reporte».
- **Exportación:** Excel con Resumen, Indicadores asignados, Acciones prioritarias, Evolución y Notas; PDF ejecutivo.

## 6. Metas consolidadas

| Meta | Unidad | Avance verificable | Consolidado |
|---|---|---|---|
| Proyectos | proyectos | Iniciativas **registradas** con actividad en el semestre | `Σ meta`, `Σ valor`, `Σ pendiente`, `% = Σ min(valor, meta) ÷ Σ meta`, docentes con la meta cubierta |
| Actividades | actividades | Iniciativas **registradas** | Ídem |
| Horas | horas | Horas **aprobadas** | Ídem (horas programadas como contexto) |
| Convenios nuevos o dinamizados | convenios | **No disponible**: no hay subtipo en `proyectos` | Solo la meta total; avance «No disponible» con su motivo |

- Con `min(valor, meta)`, el exceso de un docente no cubre la meta de otro.
- No hay un porcentaje global que mezcle unidades.
- No se crea el subtipo de convenio.
- Siguen vigentes las limitaciones de la fase 6: metas por grupo sin versiones y metas compartidas entre colaboradores. Se explican en `limitaciones` y en la hoja «Metodología y notas».

## 7. Seguimiento semanal

Para cada docente y para el consolidado de la semana elegida (por omisión, la semana en curso o la última transcurrida):

| Bloque | Contenido | Regla |
|---|---|---|
| `acumulado` | Real, esperado, cumplimiento y brecha **al corte de la semana** (fin de semana, u hoy si está en curso) | Misma regla de exigibilidad (`cumplimientoAlCorte`). En la semana en curso coincide con el cumplimiento canónico (prueba 12). Si el corte no es reconstruible: `fiable: false` y «No reconstruible» |
| `variacion` | Cambio de real y brecha frente a la semana anterior | Solo si ambos cortes son fiables. Si no, «No verificable» con su motivo |
| `movimiento` | Aprobados **en** la semana, reportados por primera vez en la semana y programados en la semana | Los aprobados se cuentan por la fecha de aprobación. Son `null` («No reconstruible») si hay una reapertura desde el inicio de la semana o aprobaciones sin fecha. El primer envío no cambia con los reenvíos |
| `estado_actual` | Observados, pendientes de revisión, pendientes de acción del docente y vencidos | Rotulado como «al día de hoy»: **no** es el estado de la semana consultada |

- Calendario canónico y zona `America/Bogota`.
- Nunca se reconstruye el pasado a partir del estado actual.

## 8. Clasificación histórica de escuela y programa

**Diagnóstico:**
- `usuarios.programa_id` guarda solo el programa **vigente**, y `programas.escuela_id` la escuela vigente del programa.
- Ningún cambio de programa ni de escuela queda versionado. `auditoria_eventos` (fase29) registra rol, estado y documento, no el programa.
- `docente_grupo_matriz` (fase28) versiona solo el **grupo**.
- **No es posible** saber a qué programa o escuela pertenecía un docente en un semestre anterior.

**Lo implementado (sin inventar asignaciones):**
- Los reportes usan la clasificación vigente y lo declaran en `contexto.clasificacion` (`tipo: "vigente"`, `historica_disponible: false`).
- Al consultar un semestre anterior, la pantalla muestra el aviso «Clasificación vigente en un semestre anterior». Excel y PDF lo repiten en la cabecera y en las notas.
- El **grupo** sí es el del semestre consultado (historial de grupos).

**Migración propuesta, pendiente de autorización:** `fase32_docente_programa_historial`.

| Aspecto | Propuesta |
|---|---|
| Modelo | `docente_programa_historial (id BIGSERIAL, docente_id INT NOT NULL → usuarios ON DELETE RESTRICT, programa_id INT NULL → programas, escuela_id INT NULL → escuelas, desde TIMESTAMPTZ NOT NULL, hasta TIMESTAMPTZ NULL, vigente BOOLEAN NOT NULL, origen TEXT CHECK (origen IN ('carga_inicial','cambio_admin','importacion')), certeza TEXT CHECK (certeza IN ('cierta','inferida_vigente')), creado_por INT NULL, creado_en TIMESTAMPTZ DEFAULT now())`. `escuela_id` es una instantánea de la escuela del programa en ese momento |
| Cardinalidad | Un tramo **vigente** por docente (`UNIQUE (docente_id) WHERE vigente`). Sin solapes de vigencia (`EXCLUDE USING gist (docente_id WITH =, tstzrange(desde, hasta) WITH &&)`, que requiere `btree_gist`; si no está disponible, la validación va en un *trigger*) |
| Vigencias | Un cambio de programa cierra el tramo vigente (`hasta = now()`) y abre otro en la misma transacción. El reporte de un semestre usa el tramo vigente en su `fecha_fin`, o en el corte si está en curso |
| Carga inicial | Un tramo por docente con el programa actual, `desde = creado_en` del usuario, `certeza = 'inferida_vigente'`. **No se inventa** historia anterior: esos semestres siguen marcados como clasificación vigente |
| SQL de cambio | El servicio de usuarios (`PUT /admin/usuarios/:id`) y el importador escriben el tramo. Un *trigger* `AFTER UPDATE OF programa_id ON usuarios` sirve de respaldo |
| Dependencias | fase18 (escuelas y programas), fase28 (mismo patrón de vigencias), fase29 (auditoría: el cambio también genera un evento). No depende de fase30 ni de fase31 |
| Compuerta | Se aplica primero en proysocial_test y en una base desechable, con pruebas de vigencia y solape. En el piloto, solo con autorización explícita y respaldo previo |
| Reversión | `DROP TRIGGER …; DROP TABLE docente_programa_historial;`. Ningún dato existente se modifica, así que la reversión no pierde información operativa |

## 9. Roles: coordinadores de escuela y Dirección de Relacionamiento Externo

**Diagnóstico:**
- Los roles son `admin`, `coordinacion`, `gestor`, `analista`, `pasante` y `docente`.
- **No existe** un rol de coordinador de escuela ni de Dirección de Relacionamiento Externo.
- No hay relación usuario–escuela.
- El alcance de gestor y analista es por docente asignado (`docente_responsables`).

**Lo implementado (sin ampliar permisos):**

| Perfil | Acceso a los reportes |
|---|---|
| Administración | Todo, incluido el histórico |
| Coordinación general | Su alcance efectivo actual (global, con histórico) |
| Gestor y analista | Solo sus docentes asignados y solo el semestre activo. Los agregados, los filtros y las exportaciones se recortan a ellos (pruebas 18, 19, 21, 22 y 27) |
| Pasante | Sin acceso (`reportes.exportar` no lo incluye) |
| Docente | Solo sus datos, en su panel |

Hoy, la Dirección de Relacionamiento Externo podría usar el rol `coordinacion`, que ve todo. Un coordinador de escuela **no puede** recibir un alcance limitado a su escuela sin cambios de esquema y de permisos. **Esa parte queda pendiente.**

**Diseño propuesto, pendiente de autorización:**
- **Esquema:** tabla `usuario_escuela (usuario_id → usuarios, escuela_id → escuelas, desde, hasta, vigente, asignado_por)`, con un tramo vigente por par.
- **Rol:** nuevo rol `coordinador_escuela`, o el rol `coordinacion` con alcance por escuela.
- **Permisos:** `reportes.exportar` y `seguimiento.consultar`, sin `revision.*`.
- **Alcance:** la guardia construiría `req.alcance = { escuelas: Set, semestre }`, y `docentesCandidatos` filtraría por `programas.escuela_id = ANY(...)`, el mismo punto donde hoy se aplican los docentes asignados.
- **Dependencias:** combinado con el historial de §8, el alcance sería por la escuela del docente **en el semestre**.
- **Para la Dirección de Relacionamiento Externo:** rol de solo consulta con `panel.global`, `reportes.exportar` y `seguimiento.historico`, sin acciones de revisión ni administración.

## 10. Exportaciones

**Excel** (`xlsxWriter.js`, OOXML propio sin dependencias). Cada libro trae una cabecera con institución, reporte, semestre, corte, semana, alcance, filtros y generado por (solo el rol).

| Nivel | Hojas |
|---|---|
| Institucional, escuela, programa | Resumen, Escuelas, Programas, Docentes (columnas de preaprobación solo con el flujo activo), Metas institucionales, Evolución, Metodología y notas |
| Semanal | Resumen, Docentes, Notas |
| Individual | Resumen, Indicadores asignados, Acciones prioritarias, Evolución, Notas |

**PDF** (`pdfWriter.js`, PDF 1.4 propio con Helvetica WinAnsi y flujos comprimidos):
- banda ejecutiva y semestre y corte;
- tarjetas de indicadores;
- gráfica de evolución: hueco donde el corte no es reconstruible, marca del corte actual y leyenda;
- barra de estados;
- tablas legibles con encabezado repetido;
- «Página X de Y» y notas de datos.

**Seguridad:**
- **Inyección de fórmulas:** nunca se escribe `<f>`. Todo texto va como cadena en línea, y el texto que empieza por `=`, `+`, `-`, `@`, tabulador o retorno lleva un estilo con `quotePrefix` (prueba 25 con un nombre `=HYPERLINK(...)`). Se eliminan los caracteres de control.
- **Contenido:** sin correos, documentos, enlaces de evidencias, credenciales ni tokens. El nombre del archivo se sanea a ASCII.
- **Alcance y filtros:** el servidor aplica exactamente los filtros y el alcance de la consulta (prueba 26). Lo que está fuera de alcance se rechaza sin generar archivo (prueba 27).
- **Dependencias nuevas:** ninguna. El proyecto no tenía librería de Excel ni de PDF, y añadir una (con sus dependencias transitivas) a un servidor que maneja datos personales tenía más costo que escribir los dos formatos acotados que se necesitan.

## 11. Reportes periódicos: propuesta (no implementada)

| Elemento | Infraestructura actual | Propuesta |
|---|---|---|
| Programación | `startEmailWorker` (`setInterval`), activo solo con `EMAIL_ENABLED` y SMTP. No hay cron | Un *job* interno semanal (lunes 7:00 America/Bogota) en el mismo *worker*, detrás de una bandera nueva `PROYSOCIAL_REPORTES_PERIODICOS`, apagada por omisión |
| Correo | `notificacion_correos` con `encolar_correo_notificacion` (fase21) | Encolar un correo por destinatario con el **enlace** a la pantalla (sin adjuntos con datos personales) o un PDF del nivel de su alcance |
| Destinatarios | No definidos | **Por decidir institucionalmente.** No se asumen destinatarios |
| Frecuencia | — | Semanal (cierre de la semana académica) y al cierre del semestre |
| Registro y deduplicación | Deduplicación diaria por `dateKey` de Bogotá | Clave `reporte:<nivel>:<semestre>:<semana>:<usuario>`, con la misma deduplicación de la cola |
| Reintentos | `processEmailQueue` con `maxAttempts` | Los mismos |

- Requiere una tabla de suscripciones (usuario, nivel, frecuencia) y por tanto una **migración**. Queda como propuesta.
- No se creó ningún componente, ni siquiera apagado.
- La prueba 35 verifica que consultar y exportar no encolan correos.

## 12. Rendimiento

Medición con datos sintéticos en una base desechable (`node scripts/test-aislado.js scripts/rendimiento-reportes.js`). Configuración: 12 grupos × 12 entregables, 8 escuelas, 32 programas, 10 % de docentes activos sin grupo, de 0 a 4 envíos por docente (la mitad aprobados).

Medido el 24-dic-2026 con Node 24.11 en el equipo de desarrollo (PostgreSQL local). La cifra antes de «/» es la primera medición; la de después, tras la optimización descrita abajo.

| Operación | 100 docentes | 500 docentes | 1 500 docentes | Consultas SQL |
|---|---|---|---|---|
| Institucional (JSON) | 734 / **119 ms** | 3 553 / **264 ms** | 12 915 / **859 ms** | 12 |
| Escuela (JSON) | 112 / **20 ms** | 663 / **31 ms** | 3 247 / **153 ms** | 12 |
| Semanal (JSON) | 1 458 / **73 ms** | 8 794 / **378 ms** | 20 731 / **1 546 ms** | 12 |
| Individual (JSON) | 215 / **113 ms** | 195 / **12 ms** | 579 / **182 ms** | 7 |
| Exportar institucional Excel | 795 / **61 ms** (19 KB) | 4 343 / **253 ms** (42 KB) | 8 753 / **1 042 ms** (99 KB) | 12 |
| Exportar institucional PDF | 1 108 / **57 ms** (15 KB) | 3 049 / **179 ms** (38 KB) | 12 175 / **839 ms** (97 KB) | 12 |
| Exportar semanal Excel | 2 105 / **82 ms** | 7 241 / **449 ms** | 18 469 / **1 310 ms** | 12 |
| RSS máximo del proceso | 362 / **99 MB** | 1 280 / **226 MB** | 2 012 / **296 MB** | — |

**Optimización.** El perfil de CPU (300 docentes) mostró que casi todo el tiempo se iba en `fechaBogota`, que construía un `Intl.DateTimeFormat` en cada llamada y se invocaba miles de veces (cortes × entregables). Ahora usa un único formateador y una memoria acotada (50 000 instantes) de conversiones ya hechas. El resultado es idéntico, porque la conversión es pura: no cambia ninguna fórmula. Las 177 pruebas unitarias y todas las suites siguen en verde. La carga de datos sintéticos (fuera de la medición) tardó 3, 11 y 27 s.

- **Sin N+1:** el número de consultas por solicitud es constante y no crece con el número de docentes.
- **Filtros y alcance en PostgreSQL:** los candidatos, la matriz, las iniciativas y los eventos se cargan con `= ANY($1::int[])` o `unnest`.

## 13. Diseño y navegación

- **Estilo:** B2 ejecutivo. Aguamarina como acento, coral y ámbar solo para alertas.
  - Sin bordes laterales gruesos de color ni sombras interiores equivalentes; una prueba revisa el CSS.
  - El semáforo siempre lleva texto.
  - Las tablas de datos son accesibles desde las gráficas.
- **Filtros:** semestre (solo los autorizados), escuela y programa (solo los del alcance), grupo, semana, búsqueda de docente y orden por cumplimiento, brecha, pendientes o nombre.
- **Estados:**
  - carga, error con reintento y sin resultados;
  - sin exigibles («No aplica», «Sin entregables»);
  - histórico no disponible («No reconstruible», «No verificable»).
- **Cambio de semestre:** los datos se vacían y las respuestas tardías se descartan.
- **Pantallas:** comprobadas sin desborde horizontal a 1440, 768, 390 y 360 px. En móvil, la tabla de docentes pasa a tarjetas.

## 14. Pruebas

| Suite | Casos |
|---|---|
| Unidad (`backend/test/reportes.test.js`) | 10: filtros; cumplimiento al corte igual al canónico; ponderado; semana (acumulado, movimiento, reapertura, futura); metas (unidades y convenios); paridad de metas con el panel; Excel de ida y vuelta; inyección de fórmulas; PDF; formatos |
| Integración (`reportes-institucionales.integration.test.js`) | 21: casos 1–30 y 35 por API con roles reales. El caso 28 solo corre en una base desechable con fase31 |
| Frontend (`tests/frontend/reportes.test.ts`) | 8: URL, retorno con filtros, parámetros, nivel de exportación, formato, acceso por rol, riel y que el navegador no calcule |
| E2E (`e2e/suites/reportes-ui.mjs`) | 44 comprobaciones: navegación entre niveles, individual idéntico al docente, semanal, cambio de semestre, descargas, carga, error, sin resultados, móvil y tablet, alcance del gestor y pasante sin acceso |

Correspondencia con la lista de la solicitud: 1–13 y 15–30 en integración; 14 (no reconstruible) en unidad y en las pruebas de la fase 6; 31 con el script de rendimiento; 32–34 en E2E; 35 en integración.

## 15. Riesgos

1. **Clasificación vigente.** Mientras no exista el historial de §8, los consolidados por escuela y programa de semestres anteriores no son institucionalmente exactos. Está declarado en la pantalla y en las exportaciones.
2. **Metas compartidas y sin versiones** (fase 6). Una iniciativa con colaboradores cuenta para cada uno; las metas del grupo se leen como están hoy.
3. **Convenios.** Sin subtipo no hay avance verificable.
4. **Rendimiento.** Las mediciones son de una máquina de desarrollo; Cloud SQL añade latencia de red (12 consultas por solicitud). Con 1 500 docentes, el semanal tarda unos 1,5 s en local. El reporte se calcula en cada solicitud, sin caché.
5. **Excel y PDF propios.** Se cubren con pruebas de estructura y de ida y vuelta, y el PDF se revisó visualmente. Algún lector antiguo podría mostrar diferencias tipográficas menores (fuentes base de PDF).

## 16. Decisiones institucionales pendientes

1. Alcance por escuela (coordinadores de escuela) y perfil de la Dirección de Relacionamiento Externo (§9).
2. Autorizar la migración del historial de programa y escuela (§8).
3. Reportes periódicos: destinatarios, frecuencia, formato (enlace o adjunto) y la migración de suscripciones (§11).
4. Las ya pendientes de la fase 6: subtipo de convenio y versiones de metas.

## 17. Migraciones

**Ninguna aplicada.** Propuestas pendientes de autorización:
- `docente_programa_historial` (§8);
- `usuario_escuela` y un rol o alcance por escuela (§9);
- suscripciones a reportes periódicos (§11).
