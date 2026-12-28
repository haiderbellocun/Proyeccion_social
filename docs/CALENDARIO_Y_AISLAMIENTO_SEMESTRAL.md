# Calendario académico y aislamiento semestral (Fase 5)

| | |
|---|---|
| Rama | `feat/ajustes-proysocial-diciembre-2026` (base `37d725c`, fase 4B) |
| Estado | Implementado y probado en local, **sin commit**. Sin migraciones nuevas. Bandera `PROYSOCIAL_FLUJO_PREAPROBACION` apagada por omisión |
| Alcance | Código, pruebas y bases locales protegidas o desechables. Sin despliegue, sin GCP, sin Cloud SQL, sin datos reales |

## 1. Auditoría del modelo temporal

### 1.1 Fuentes de información

| Concepto | Fuente real | Observación |
|---|---|---|
| Semestres, fechas, semanas | `semestres (codigo PK, fecha_inicio, fecha_fin, numero_semanas, activo)` | El identificador del semestre es su `codigo` (`2026B`); no hay `id` numérico |
| Semestre activo | `semestres.activo = TRUE` (uno) | `semestreActivo()` (permisos), `resolverSemestre()` (semestreAlcance), `semestreActivoDocente()` (docente) |
| Grupos por semestre | `grupos_matriz.semestre` (FK a `semestres`, fase9 y fase15) | Un grupo pertenece a UN semestre; se clona para el siguiente |
| Plantillas | `plantilla_entregables (grupo_id, numero, mes, semana_numero, dias_inicio_desde_feb, dias_fin_desde_feb, …)` | Ver 1.2 |
| Fechas de vencimiento | Calculadas: `semestres.fecha_inicio + dias_*_desde_feb`; con excepción, `docente_entregable_excepciones.fecha_*_override` | `SQL_MATRIZ` (matrizService) y `emailService` |
| Excepciones individuales | `docente_entregable_excepciones` (fase19) | Prioridad absoluta: `COALESCE(override, calculada)` |
| Iniciativas | `proyectos (fecha_inicio, fecha_fin_estimada, semanas, estado)`, `proyecto_semanas (fecha_inicio, fecha_fin)`, `proyecto_docentes` | **No tienen columna de semestre** |
| Entregables reportados | `proyecto_entregables` → `proyecto_semanas` → `proyectos`; `plantilla_id` → grupo → semestre | El semestre de un reporte es el de su plantilla (`cteEntregablesDelSemestre`) |
| Asignación docente → grupo | `usuarios.grupo_matriz_id` (vigente) + **`docente_grupo_matriz`** (historial con vigencias, fase28) + `docente_grupo_matriz_cambios` | Ver §10 |
| Responsables | `docente_responsables (docente, responsable, tipo, semestre, vigente, …)` (fase29) | Alcance de gestor, analista y pasante por semestre |
| Historial académico | `entregable_eventos`, `entregable_evidencias`, `auditoria_eventos` | Marcas de tiempo (`aprobado_en`, `fecha_primer_envio`) |
| Indicadores | `indicadores.js` (motor canónico de la fase 2) sobre los ítems de `loadMatrixForDocentes` | Corte: `contextoCorte(calendario, hoy)` |
| Filtros y selectores | `?semestre=` (`leerSemestreParam`), `?mes=`, `?semana=` en `/admin/seguimiento`; `lib/semestreConsulta.ts` en el frontend | |

### 1.2 Columnas heredadas: nombre frente a comportamiento real

| Columna | El nombre sugiere | Comportamiento real verificado |
|---|---|---|
| `dias_inicio_desde_feb`, `dias_fin_desde_feb` | Días desde el 1 de febrero | **Días desde `semestres.fecha_inicio` del semestre del grupo** (`SQL_MATRIZ`, `emailService`; el importador los calcula con `diferenciaDias(calendario.fecha_inicio, fecha)` o `(semana − 1)·7`). Una plantilla clonada para un semestre B genera fechas del semestre B. El nombre es engañoso pero el cálculo es correcto |
| `mes` | Mes del entregable | **Etiqueta de texto libre** escrita al importar o editar la plantilla. No se recalcula con las fechas. Era la clave de agrupación de la matriz, del avance por mes y del filtro de mes. **Defecto principal corregido en esta fase** |
| `semana_numero` | Semana académica | Número de semana relativo al inicio (coincide con el desfase en las plantillas con fechas; 81 plantillas de 2026A no tienen desfase). Las excepciones no lo cambian |
| `grupo_matriz_id` (usuarios) | Grupo del docente | Solo el grupo **vigente**. El historial está en `docente_grupo_matriz` |
| `semestre_id` | — | **No existe**. El semestre se identifica por código (`grupos_matriz.semestre`, `docente_responsables.semestre`) |

Diagnóstico en solo lectura (`proysocial_test`, 24-dic-2026):

| Semestre | Fechas | Plantillas | Sin desfase | `mes` ≠ mes de la fecha calculada | Fecha fuera del semestre |
|---|---|---|---|---|---|
| 2026A | 10-feb → 1-jun (16 sem.) | 1.671 | 81 | **141** | 0 |
| 2026B | 28-sep-2026 → 17-ene-2027 (16 sem., cruza de año) | 24 | 0 | **6** | 0 |

`app_proyecion` (base local antigua, sin la tabla `semestres`) no admite el diagnóstico. No se modificó ningún dato.

### 1.3 Referencias fijas a meses

| Lugar | Uso | Tratamiento |
|---|---|---|
| `matrizService.etiquetaMes` / `MESES_ORDEN` (feb…ene) | Normaliza la etiqueta heredada; antes **ordenaba** el avance por mes | Ya no decide meses ni orden con calendario; solo queda como respaldo sin calendario |
| `seguimientoService` (opciones de mes por etiqueta, filtro `it.mes === mes`) | Filtro y opciones de mes | **Sustituido** por el calendario (`meses_calendario`, `mes_clave`) |
| `MatrizB2.tsx` (grupos y filtro por `item.mes`) | Agrupación de la matriz | **Sustituido** por `mes_academico` |
| `ReportsMetrics.tsx` `MESES` | Deducía «futuro» por el nombre del mes | **Sustituido** por `por_mes[].estado` y `clave`; respaldo anterior solo si falta el campo |
| `matriz-util.ts` `MES_CORTO/MES_LARGO`, `admin-ui.tsx`, `ProjectManagement.tsx` | Formato de fechas | Correcto (no es un calendario) |
| `PlantillaManagement.tsx` (mes como texto libre) | Edición de plantillas globales | Sin cambios (no se modifican plantillas globales sin autorización); la etiqueta ya no afecta a la matriz |
| Migraciones `fase4_seed…`, `fase7_*` | Datos semilla con meses de 2026A | Históricas: no se modifican |
| `src/lab/*` | Prototipos sin ruta | Fuera de alcance |
| Páginas `*Tinta.tsx`, `components/shell/AppShell.tsx`, `data/matrizConstants.computeStatus` | Código sin ruta o sin llamadas | Sin cambios (no se usan) |

No se encontró ninguna lista fija de meses febrero–mayo o agosto–noviembre en la lógica de negocio. El defecto era la etiqueta `mes`.

## 2. Arquitectura del calendario canónico

El calendario es parte de `matrizService.js`, junto a `normalizarCalendario`, `semanaActual` y `contextoCorte`, que ya eran la fuente única de fechas. No hay un segundo motor:

```
semestres (fila) ──normalizarCalendario──► calendario {semestre, fecha_inicio, fecha_fin, num_semanas}
                                              │
        ┌──────────────────┬──────────────────┼──────────────────────┐
  semanaActual      contextoCorte      semanasDelCalendario     construirCalendario  (contrato §3)
  (ya existía)      (ya existía)            (nuevo)                  (nuevo)
                                              │
                      ubicarFecha / anotarCalendario (nuevo): mes y semana de la FECHA EFECTIVA de cada ítem
```

- **Zona horaria:** America/Bogota (`hoyBogota`). El navegador nunca decide la semana, el mes ni el vencimiento: las pantallas reciben `hoy`, `semana_actual` y `calendario` del backend.
- **Semana n:** `[inicio + 7(n−1), inicio + 7n − 1]`, recortada a `fecha_fin` (semana parcial). Es la misma convención que usaban `semanaActual`, `evolucionAcumulada` y el cálculo de fechas de las plantillas.
- **Meses:** los meses civiles que toca `[fecha_inicio, fecha_fin]`, en orden cronológico y con clave `YYYY-MM` (un semestre que cruza de año ordena diciembre antes que enero). El primero y el último pueden ser parciales.
- **Estado de cada periodo** respecto del corte: `transcurrido`, `actual` o `futuro`.
- **Fecha de referencia de un ítem:** fecha límite efectiva (con excepción); sin ella, la fecha de inicio.

## 3. Contrato interno del calendario (`construirCalendario`)

```jsonc
{
  "semestre_id": "2026B",        // = codigo (la PK de semestres)
  "codigo": "2026B",
  "fecha_inicio": "2026-09-28", "fecha_fin": "2027-01-17",
  "fecha_corte": "2026-12-24",   // hoy en America/Bogota (o la inyectada)
  "zona_horaria": "America/Bogota",
  "estado": "en_curso",          // sin_calendario | sin_iniciar | en_curso | finalizado (semanaActual)
  "activo": true,
  "num_semanas": 16,
  "semana_actual": 13,           // null fuera del semestre
  "mes_actual": "2026-12",       // null fuera del semestre
  "meses": [ { "clave": "2026-09", "anio": 2026, "mes": 9, "nombre": "Septiembre", "orden": 1,
               "desde": "2026-09-28", "hasta": "2026-09-30", "dias": 3, "parcial": true,
               "semanas": [1], "estado": "transcurrido" }, … ],
  "semanas": [ { "numero": 1, "desde": "2026-09-28", "hasta": "2026-10-04", "dias": 7, "parcial": false,
                 "fuera_de_fechas": false, "mes": "2026-09", "meses": ["2026-09","2026-10"], "estado": "transcurrido" }, … ]
}
```

Campos aditivos por ítem de matriz (`anotarCalendario`; no reemplazan `mes` ni `semana_numero`):

| Campo | Significado |
|---|---|
| `mes_academico` | `YYYY-MM` de la fecha efectiva |
| `mes_calendario` | Nombre del mes de la fecha efectiva |
| `semana_academica` | Semana del calendario que contiene la fecha efectiva (null fuera del semestre) |
| `ubicacion_periodo` | `en_periodo`, `antes_del_periodo`, `despues_del_periodo` o `sin_fecha` |

Se publica `calendario` en `/docente/:id/matriz`, `/matriz-stats`, `/dashboard-stats`, `/admin/docentes/:id/matriz`, `/matriz-stats` y `/admin/seguimiento` (y `opciones.meses_calendario`). `por_mes` (matriz-stats, dashboard-stats como `byMonth`, avance consolidado) lleva `clave`, `estado` y `futuro`. `/admin/metricas` `por_mes` lleva `clave` y `estado`.

## 4. Ejemplos A y B

| Semestre configurado | Meses mostrados |
|---|---|
| A: 2-feb → 24-may | Febrero, Marzo, Abril, Mayo |
| B: 3-ago → 22-nov | Agosto, Septiembre, Octubre, Noviembre |
| 10-feb → 1-jun (proysocial_test 2026A) | Febrero (19 días), Marzo, Abril, Mayo, Junio (1 día) |
| 28-sep-2026 → 17-ene-2027 (proysocial_test 2026B) | Sep 2026, Oct, Nov, Dic 2026, Ene 2027 |
| 19-abr → 27-jun, 10 semanas | Abril, Mayo, Junio |

Ninguna de estas listas está escrita en el código: salen de las fechas. Un mes del calendario sin entregables aparece en el avance por mes con total 0 y porcentajes `null` (nunca un 0 % engañoso).

## 5. Plantillas, fechas y excepciones

| Fecha | Origen | Cambia con la fase 5 |
|---|---|---|
| Programada original | `semestre.fecha_inicio + dias_*_desde_feb` (`fecha_*_calculada` sin excepción) | No |
| Efectiva | `COALESCE(override, programada)` (`fecha_*_calculada`) | No (ahora también decide el mes mostrado) |
| Modificada por excepción | `docente_entregable_excepciones.fecha_*_override` (`tiene_excepcion`, `motivo_excepcion`) | No |
| Envío | `proyecto_entregables.fecha_primer_envio` (instante; fecha en Bogotá) | No |
| Aprobación | `proyecto_entregables.aprobado_en` (o `revisado_en` en filas antiguas) | No |

- Una plantilla reutilizada o clonada en otro semestre genera fechas de ese semestre, porque el desfase es relativo a su inicio. Se verificó en el código y con una prueba.
- No se desplaza ni recalcula ninguna fecha persistida. No se modifica ninguna plantilla global.
- **Excepción fuera del periodo:** no se oculta.
  - En la matriz de escritorio forma el grupo «Fuera del periodo», al final.
  - En móvil tiene su propia sección.
  - En el avance por mes es una fila aparte (`clave: fuera_del_periodo`), y el inspector lo explica.
  - Sigue contando en los indicadores del semestre, igual que antes.
  - Su mes no se agrega al cronograma ordinario.
- Las excepciones conservan su prioridad. La trazabilidad de la preaprobación no depende de las fechas: se vincula al número de envío, no a la fecha límite.

**Propuesta para los registros inconsistentes** (no se ejecutó):
- Las 147 plantillas de `proysocial_test` con una etiqueta `mes` distinta del mes de su fecha ya no afectan a la interfaz.
- Si se quiere alinear la etiqueta, haría falta un `UPDATE` revisado plantilla por plantilla. Requiere autorización.
- Las 81 plantillas de 2026A sin desfase no tienen fecha. Se muestran en «Sin fecha programada» y requieren completar los desfases desde la gestión de plantillas.

## 6. Matriz del docente (B2)

- `MatrizB2.tsx` agrupa, filtra y rotula por `mes_academico`, con el año («Diciembre 2026»), en orden cronológico. «Fuera del periodo» y «Sin fecha programada» van al final.
- Sin los campos nuevos (una respuesta antigua) se conserva la etiqueta de la plantilla. La lógica está en `matriz-util.ts` (`mesDeItem`, `mesesDeItems`).
- El cronograma ya era dinámico (`armarCalendario` con las fechas del semestre del backend). No se rediseñó nada.
- Lista móvil: nueva sección «Fuera del periodo». Antes, esos entregables no caían en ninguna semana ni mes.
- `AdminMatrizDocente.tsx`:
  - selector de semestre solo con `seguimiento.historico` (administración y coordinación);
  - cada carga lleva un número de solicitud y descarta las respuestas tardías;
  - al cambiar de docente o de semestre se vacía la matriz.
- `MatrizSeguimiento.tsx` (docente):
  - selector «Semestre activo» o semestres anteriores con matriz;
  - consulta histórica en **solo lectura**: sin «Reportar entregable» ni acciones del inspector, y con un aviso;
  - descarta las respuestas tardías.
- `EstadoEntregable.tsx` no tenía lógica temporal. `MatrizSeguimiento*Tinta.tsx` no está enrutado.

## 7. Dashboard y seguimiento

| Pantalla | Cambio |
|---|---|
| `TeacherDashboard.tsx` | Avance por mes = meses del calendario. Muestra los meses vacíos («Sin entregables programados») y los futuros como «próximo · aún no exigibles», sin porcentaje de incumplimiento |
| `ReportsMetrics.tsx` | «Futuro» por `estado` del backend; etiqueta con año si el semestre cruza de año |
| `AvanceConsolidado.tsx` | Sin cambios de código: recibe del backend `opciones.meses` (los del calendario, en orden) y el filtro `mes` ahora compara la fecha efectiva |
| `IndicadoresGrupo.tsx` | Vacía la lista al cambiar de semestre (antes quedaba la del semestre anterior mientras cargaba) |
| `AdminDashboard.tsx`, `TeacherProfile.tsx`, `B2Shell.tsx` | Sin cambios: ya usaban `semana_actual` y `hoy` del backend |
| `AppShell.tsx` | Sin uso (solo en comentarios) |
| Exportaciones | **No hay exportaciones CSV/XLSX** en el frontend ni en el backend (el permiso `reportes.exportar` no tiene endpoint). Lo que alimenta reportes y consultas se limita por semestre y alcance (§8) |

Las semanas siguen agrupándose por `semana_numero` en las métricas semanales y acumuladas, sin cambios de fórmula. Las semanas futuras ya se marcaban `futuro` y no cuentan como incumplimiento. `no_aplica` no cambia.

## 8. Aislamiento por semestre

Se mantiene la política de la fase 3 (`PERMISOS_Y_ALCANCE.md` §5). Esta fase cierra los huecos encontrados en el backend:

| Hueco | Antes | Ahora |
|---|---|---|
| `/admin/docentes/:id/matriz`, `/matriz-stats`, `/perfil` | Grupo **vigente** del docente aunque fuera de un semestre anterior: un gestor, analista o pasante veía datos de ese semestre | Perfiles con alcance: **siempre el semestre activo** (sin matriz → vacía con motivo). Administración y coordinación: `?semestre=` con el historial de grupos; sin parámetro, el comportamiento anterior |
| `/admin/docentes` (`porcentaje_avance`, `indicadores`) | Grupo vigente | Perfiles con alcance: semestre activo |
| Iniciativas (`/admin/proyectos`, `/proyectos/:id/docentes`, `/docentes/:id/iniciativas`) | Todas las de los docentes asignados, también antiguas | Solo con actividad en el semestre activo (§9) |
| `/admin/seguimiento?semestre=<anterior>` (admin/coord) | Docentes que cambiaron de grupo **desaparecían** del semestre anterior | Se resuelven con `docente_grupo_matriz` (§10) |

Ya cubiertos desde la fase 3, verificados de nuevo:
- `?semestre=` distinto del activo → 403 `SEMESTRE_NO_AUTORIZADO`, también en minúsculas, con espacios, `todos`, `*` o futuro;
- acceso directo por id a un recurso de otro semestre → 404;
- la bandeja de revisión se limita al semestre activo;
- las evidencias se autorizan por recurso.

**Docente:**
- Conserva `?semestre=todos` en `/docente/:id/reportes`.
- Ahora puede consultar su matriz de un semestre anterior con `?semestre=`, en solo lectura y solo para semestres en los que tuvo matriz. Si no tuvo matriz en ese semestre → 404 `SEMESTRE_SIN_MATRIZ`.

## 9. Iniciativas y proyectos históricos

**Relaciones existentes:**
- `proyectos.docente_responsable_id` y `proyecto_docentes` (docentes);
- `proyecto_semanas.fecha_inicio`/`fecha_fin` (cronograma);
- `proyecto_entregables` → `plantilla_id` → `grupos_matriz.semestre` (actividad con semestre almacenado).

No hay una columna de semestre.

**Relación temporal fiable, sin inferir nada** (`sqlIniciativaConActividad`, en `semestreAlcance.js`). Una iniciativa tiene actividad en el semestre S si se cumple al menos una:
1. su periodo `[fecha_inicio, fin]` se cruza con el de S. El fin es `fecha_fin_estimada` o, si falta, `inicio + semanas·7 − 1`. Una iniciativa sin fin conocido y no finalizada se considera vigente, para no ocultar iniciativas vigentes que empezaron antes;
2. alguna de sus semanas empieza dentro de S;
3. tiene un entregable cuya plantilla es de un grupo de S.

Nunca se usa la fecha de creación. La iniciativa no se modifica: la regla solo decide si se **muestra** en el semestre consultado.

**Aplicación:**
- **Perfiles con alcance:**
  - las listas solo incluyen iniciativas con actividad en el semestre activo;
  - el detalle por id (`autorizarRecurso('proyecto')`) responde 404 sin actividad;
  - una iniciativa con actividad en varios semestres es visible, pero sus entregables y evidencias solo se exponen del semestre activo (bandeja, matriz y autorización por recurso).
- **Administración y coordinación:** todas, como antes.

**Brecha documentada (sin migración):** una iniciativa sin fechas fiables y sin semanas ni entregables con plantilla queda visible mientras no esté finalizada.

**Relación explícita, propuesta y no creada:**
- tabla `proyecto_semestres (proyecto_id, semestre, origen, creado_por, creado_en)`, N:M, porque una iniciativa permanente participa en varios semestres;
- aditiva, con compuerta propia (fase32), y sin backfill automático salvo el derivado de las reglas 2 y 3.

Hoy no es indispensable: las reglas 1–3 bastan con el esquema actual.

## 10. Historial de asignaciones docentes

`usuarios.grupo_matriz_id` es solo el grupo **vigente**. Desde fase28 existe `docente_grupo_matriz`, un historial inmutable con vigencias, origen y certeza, más `docente_grupo_matriz_cambios`. El servicio único `asignacionDocenteService` lo mantiene. Antes de esta fase, la matriz y el seguimiento lo ignoraban (`semestreAlcance.js`, nota AL-01).

**Cambio:** `SQL_MATRIZ` resuelve el grupo del docente **en el semestre consultado**:
- sin semestre: el vigente, como antes;
- con semestre: el vigente si es de ese semestre; si no, la asignación del historial para ese semestre (la vigente primero y después la más reciente).

Sin la tabla (detección en caché), la consulta histórica ve solo el grupo vigente, como antes.

| Caso | Comportamiento |
|---|---|
| Cambia de grupo dentro del semestre | Bloqueado por `HISTORICO_PROTEGIDO` si tiene reportes (fase28) |
| Pasa a un semestre nuevo | El semestre anterior conserva su matriz, sus aprobaciones y sus indicadores (prueba 17/24/25); el activo muestra el grupo nuevo |
| Cambia de escuela o programa | **Brecha:** `usuarios.programa_id` no tiene historial. Las consultas históricas por programa o escuela usan el programa ACTUAL. Se documenta; corregirlo requiere una tabla de historial (no autorizada) |
| Cambia de responsable | `docente_responsables` ya es histórico por semestre (fase29) |
| Consulta un semestre anterior | Administración y coordinación (`?semestre=`) y el propio docente (solo lectura) |

No se crearon tablas ni se modificaron datos para simular historial. Las filas heredadas de fase28 (`certeza` alta/media, deducidas de la evidencia de reportes) se usan tal como están almacenadas.

## 11. Compatibilidad con la preaprobación (fase 4B)

- No se tocaron la máquina de estados ni los permisos de revisión.
- `decidirRevisionConFlujo` ya exige el semestre activo y una asignación vigente: un envío de otro semestre responde 404 al pasante y al analista. Se probó con el flujo activo y con el flujo apagado.
- La consulta histórica no habilita acciones:
  - `?semestre=` anterior en la bandeja → 403 para los perfiles limitados;
  - la vista histórica del docente es de solo lectura.
- `envio_numero` sigue vinculando la preaprobación con la evidencia vigente. Las excepciones de fechas no tocan `num_envios` ni las columnas de fase31.
- La auditoría guarda `detalle.semestre` (probado).
- La bandera sigue apagada por omisión (`/auth/me` → `flujos.preaprobacion = false`).

## 12. Indicadores canónicos

- Las fórmulas (`indicadores.js`) no cambian.
- Cada indicador se calcula sobre los ítems de UN semestre y del alcance. Con el historial de grupos, un semestre anterior se mide con los entregables de sus plantillas, y el activo no incluye nada del anterior (prueba 16).
- Lo único nuevo es la agrupación por periodo:
  - `por_mes` usa los meses del calendario y la fecha efectiva;
  - un mes vacío tiene porcentajes `null`.

## 13. API institucional

El contrato no cambia:
- `entregableInstitucional` publica `mes` (etiqueta de la plantilla) y `semana` igual que antes, y no expone los campos nuevos (prueba 29);
- el adaptador de `seguimiento.js` elige campos explícitos;
- `test:integraciones` 46/46.

## 14. Pruebas

**Unitarias** (`backend/test/calendario.test.js`, 14):
- 1–10, 13;
- futuros;
- sin calendario;
- 29 (contrato de la API).

**Frontend** (`tests/frontend/calendario-matriz.test.ts`, 3).

**Integración** (`backend/test/integration/calendario-aislamiento.integration.test.js`, 11):
- 8, 11/12, 13/14/15, 16, 17/24/25, 18, 19/20/21/22, 23, 26/27/28 (flujo apagado), 26/27 (flujo activo, solo en una base desechable con fase31), 30;
- corre en `proysocial_test` (10, una omitida) y en una base desechable con fase31 (11/11).

**E2E** (`e2e/suites/calendario-ui.mjs`, 22 comprobaciones, solo en una base desechable):
- 8, 12, 13, 14, 17, 18;
- 31 (390 px);
- 32 (cambio de semestre sin datos obsoletos).

**Comandos:**
- `cd backend && npm test`
- `npm run test:integration:calendario` (desechable)
- `npm run test:integration:protegidos` (incluye la nueva suite)
- `node scripts/test-aislado.js ../e2e/suites/calendario-ui.mjs`

**Pruebas existentes ajustadas a propósito** (se reforzaron, no se debilitaron):
- `matrizService.test.js` («meses dinámicos»): esperaba «Agosto» entre febrero y marzo por la etiqueta. Ahora exige los meses del calendario, los totales por mes y la fila «Fuera del periodo».
- `seguimiento-operativo` 11: filtraba `mes=Septiembre` por la etiqueta del fixture. Ahora exige, para cada mes del calendario y por clave y por nombre, exactamente los ítems cuya fecha límite cae en ese mes, y 0 para un mes ajeno.

## 15. Riesgos y pendientes

1. **Cambio visible para los usuarios:** el agrupamiento por mes de la matriz, del dashboard y del filtro de seguimiento ahora sigue la fecha. Un entregable rotulado «Marzo» en la plantilla, pero con fecha límite el 2 de abril, aparece en abril. Ratificar.
2. La consulta histórica por programa o escuela usa el programa actual (§10). Requiere una tabla de historial (no autorizada).
3. Una iniciativa sin fechas ni actividad registrada se considera vigente mientras no esté finalizada (§9).
4. El resultado positivo de la detección de `docente_grupo_matriz` queda en caché por proceso (como el esquema de fase31).
5. Si fase28 faltara en algún entorno, el historial no se usa y se vuelve al comportamiento anterior. fase29 y fase30 siguen pendientes en los entornos remotos.
6. El correo de vencidos (`emailService`) sigue usando el grupo vigente (correcto para avisos del semestre en curso).
7. Las 81 plantillas de 2026A sin desfase y las etiquetas inconsistentes (§5) quedan como diagnóstico, sin corrección.

## 16. Migraciones

**Ninguna.** La fase se resolvió con el esquema existente:
- `semestres`;
- `grupos_matriz.semestre`;
- `docente_grupo_matriz` (fase28);
- `docente_responsables` (fase29);
- `docente_entregable_excepciones`.

Las migraciones autorizadas (hasta fase31) solo se aplicaron en bases desechables `proysocial_itest_*`, verificadas por su marca y eliminadas. La propuesta opcional `proyecto_semestres` (§9) y un historial de programa (§10) quedan pendientes de autorización.

## 17. Agrupación de la matriz: mes académico real → fase temática → entregables (28-dic-2026)

### Hallazgo en la validación de la fase 7 (Cloud Run)

- Los encabezados de mes ya salían del calendario real («Agosto 2026»), pero el segundo nivel mostraba la `fase` de la plantilla tal cual.
- Las plantillas institucionales se importaron del semestre A y guardan en `fase` el mes de origen. Por eso aparecían combinaciones como «Agosto 2026 → Febrero» o «Septiembre 2026 → Febrero, Marzo…».
- **Causa raíz:** `MatrizB2` agrupaba por mes académico (correcto) y después por el texto crudo de `fase`, sin separar la parte temporal heredada de la temática.

### Regla (solo presentación; `fase`, `mes` y las fechas almacenadas no cambian)

1. **Mes.** El único nivel temporal es el mes y año reales del calendario del semestre seleccionado (`mes_academico`, calculado por el backend).
2. **Fase visible.** La da `faseVisible()` (`src/app/components/b2/matriz-util.ts`):
   - retira un mes, o un rango de meses, al **inicio** («Marzo  Gestión con los aliados…» → «Gestión con los aliados…»; «Febrero - Marzo Alistamiento» → «Alistamiento»);
   - retira un mes al **final** tras un separador («4. PROYECTO 2 -  MARZO» → «4. PROYECTO 2»; «Proyecto (Abril)» → «Proyecto»);
   - no toca un mes en medio del texto ni palabras que solo empiezan como un mes («Mayordomía»);
   - normaliza los espacios.
   - No inventa nombres: solo recorta.
3. **Sin nivel redundante.** Si la fase queda vacía (solo un mes, como «Febrero» o «Febrero - Marzo», o vacía), sus entregables van **directamente bajo el mes**, antes de las fases temáticas. Ya no existe el grupo «Sin fase».
4. **Unión de fases.** Dentro de un mes, las fases con el mismo nombre visible (sin distinguir mayúsculas) forman un solo encabezado.
5. **Entregables que abarcan dos meses.** Cada entregable aparece **una sola vez**, en el mes de su **fecha límite efectiva**:
   - con la excepción individual aplicada;
   - sin fecha límite, el mes de su fecha de inicio;
   - es la regla `fechaReferenciaItem` del backend, la misma de «Avance por mes» y de los indicadores.
   - Un entregable del 29-dic al 7-ene va en enero. La barra del cronograma sigue mostrando su duración real.
6. **Vistas afectadas.** Docente y administración (escritorio: tabla y cronograma; móvil: lista), detalle del entregable («Fase») y búsqueda. Todas usan `agruparPorMesYFase()` y `faseVisible()`.
   - Las pantallas heredadas `*Tinta.tsx` no están en el enrutador y no se modificaron.
   - La gestión de plantillas muestra y edita el nombre almacenado, sin recortar.

### Pruebas

- **Unitarias:** `tests/frontend/matriz-fases.test.ts` (9).
  - Patrones reales de las plantillas, fases solo temporales, temporales y temáticas, y sin referencia temporal.
  - Rangos, «setiembre», un mes en medio del texto.
  - Unión de fases, ausencia de duplicados, semestre que cruza de año, semestres A y B, y entrada sin modificar.
- **E2E:** `e2e/suites/matriz-fases-ui.mjs` (36 comprobaciones, base desechable).
  - Docente y administración, semestre activo de dic-2026 a mar-2027 y semestre anterior con el selector.
  - Entregable de dos meses, contadores por mes y fase, detalle y móvil a 390 px.
  - Búsqueda por la fase visible: encuentra los entregables de la fase en meses distintos, una vez cada uno; un mes heredado («febrero») no devuelve resultados; al limpiar vuelven todos.
  - Datos de la plantilla intactos.
  - Con `E2E_ETAPA=antes` sobre el código anterior: 13/31 (antes de añadir la búsqueda), que reproduce el hallazgo. Después: 36/36.
