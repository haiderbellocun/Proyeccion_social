# Indicadores canónicos de ProySocial (fase 2)

| | |
|---|---|
| Fecha | 22-dic-2026 |
| Rama | `feat/ajustes-proysocial-diciembre-2026` (sobre `3e67280`, fase 1) |
| Estado | Implementado y probado en local, **sin commit**. **Las fórmulas requieren ratificación institucional antes del despliegue** (§8) |
| Contrato | `indicadores` versión 1 (`VERSION_CONTRATO = 1`) |

> Este documento es la referencia única de cómo se calculan los indicadores de avance, cumplimiento, brecha y semáforo. Cualquier pantalla, exportación o integración que muestre uno de estos valores debe tomarlo del backend con el contrato de §4. El navegador solo da formato.

---

## 1. Arquitectura

### 1.1 Antes (HEAD `3e67280`)

```
matrizService.clasificarItem ──► calcularMetricas ──► seguimiento, matriz, API institucional
                                     │  semáforo sobre lo REPORTADO; cumplimiento_esperado ?? 100
seguimientoService.metricas()  ◄─┐   │
integraciones/.../metricas()   ◄─┴── dos copias del mismo ayudante
admin.js /docentes             ──► SQL propio (cuenta filas de proyecto_entregables)
admin.js /dashboard, /metricas, /avance-consolidado ──► PROMEDIO de porcentajes por docente
docente.js /:id/dashboard      ──► SQL propio: todo «completado» (incluidos observados)
ProjectDetail.tsx              ──► % calculado en el navegador con `completado`
B2Shell / AppShell / ReportsMetrics ──► semana y fecha con la hora del navegador
metricasPorSemana vs corteDeSemana ──► dos definiciones del «esperado acumulado»
```

### 1.2 Después

```
                    backend/src/services/indicadores.js  (funciones PURAS sobre conteos)
                    contarClasificaciones · sumarConteos · indicadoresDesdeConteos · consolidar
                    semaforoCumplimiento · aplicabilidadDe · pctONull · SEMAFORO_UMBRALES
                                       ▲
matrizService (fuente de verdad) ──────┘
  loadMatrixForDocentes (1 consulta) → mapMatrixRows → clasificarItem(item, hoy)
  calcularMetricas(items, hoy, contextoCorte) → campos históricos + `indicadores` (contrato v1)
  metricasConNulos (único ayudante; antes duplicado) · metricasDeDocentes (lote, sin N+1)
  sqlReportado / sqlAprobado (fragmentos SQL equivalentes a estadoEfectivo, probados)
        │
        ├─► seguimientoService ─► /admin/seguimiento, detalle por docente
        ├─► integraciones/recursos/seguimiento.js ─► API institucional
        ├─► admin.js: /dashboard, /metricas, /docentes, /avance-consolidado, /docentes/:id/perfil|matriz
        ├─► docente.js: /:id/dashboard-stats, /:id/perfil, /:id/matriz, /:id/dashboard, /:id/iniciativas/:p
        └─► auth.js /auth/me: semestre.hoy + semestre.semana_actual (America/Bogota)
Frontend: src/app/lib/indicadores.ts (tipos + formateadores: null → «—» / «No aplica»; nunca 0 % ni 100 %)
```

No hay un segundo motor: `indicadores.js` solo contiene las fórmulas sobre **conteos**; la clasificación de cada entregable (`estadoEfectivo`, `esExigible`, `estaVencido`, fecha límite efectiva con excepción por docente) sigue en `matrizService`.

## 2. Inventario de fórmulas (antes de la fase 2) y resolución

| # | Indicador | Fórmula anterior | Fuente | Archivo / función | Consumidores | Diferencia con el motor | Fórmula canónica / resolución |
|---|---|---|---|---|---|---|---|
| 1 | % avance del docente (lista de Administración) | filas de `proyecto_entregables` con `aprobado` o `completado AND enviado` ÷ plantillas del grupo **actual** | SQL en línea | `admin.js` `/docentes` (subconsulta `porcentaje_avance`) | Administración › Docentes | Contaba **filas**, no entregables de la matriz (duplicaba con varias filas por plantilla); ignoraba `completado` con `estado_revision` NULL; 0 sin entregables | Motor: `metricasDeDocentes` (una carga por página). `porcentaje_avance` = `pct_reportado`; **null** sin entregables. Se añade `indicadores` |
| 2 | % avance por iniciativa (portal docente) | `completado` ÷ entregables | SQL en línea | `docente.js` `/:id/dashboard` | Mis iniciativas | Contaba observados y borradores marcados como completados | `sqlReportado` / `sqlAprobado` (= `estadoEfectivo`); `porcentaje_avance` = reportado, nuevo `porcentaje_aprobado`; null sin entregables |
| 3 | % avance en el detalle de una iniciativa | `e.completado` ÷ total | Navegador | `ProjectDetail.tsx` | Detalle de iniciativa | Cálculo en el navegador | Backend: `avance {total, reportados, aprobados, pct_reportado, pct_aprobado}` y `estado` por entregable en `/:docenteId/iniciativas/:proyectoId` |
| 4 | Promedios del panel (`avance_*_promedio`) | promedio simple de % por docente | Node | `admin.js` `/dashboard` | Panel administrativo | Docente con 2 entregables pesaba igual que uno con 40 | **Consolidado ponderado** (`consolidar`). Nombre del campo conservado; nuevo `stats.consolidado` |
| 5 | Cumplimiento por programa (panel) | promedio de % por docente | Node | `admin.js` `/dashboard` | Panel | Igual que 4 | Ponderado + `indicadores` por programa |
| 6 | Regionales (`/admin/metricas`) | promedio de % por docente | Node | `admin.js` `/metricas` `por_regional` | Reportes y métricas | Igual que 4 | Ponderado + `indicadores` |
| 7 | Totales y por mes de Avance consolidado | promedio de % por docente | Node | `admin.js` `/avance-consolidado` | Pruebas/E2E (la pantalla usa `/admin/seguimiento`) | Igual que 4 | `promedio_*` = consolidado ponderado; `por_mes` = Σ reportados ÷ Σ total; nuevo `totales.consolidado` |
| 8 | Semáforo | `cumplimiento_reportado_exigible` (lo **reportado**) | Node | `matrizService.semaforoRiesgo` | Todas las vistas | Un docente con todo enviado y nada aprobado salía verde | Sobre **aprobaciones**: `cumplimiento_exigible` (exigibles aprobados ÷ exigibles). Umbrales 80/50 sin cambio |
| 9 | Cumplimiento esperado (API) | `cumplimiento_reportado_exigible ?? 100` | Node | `matrizService.resumenParaApi` | Matriz | 100 % cuando no había nada exigible | null (no aplica) |
| 10 | Esperado acumulado semanal | dos cortes: `metricasPorSemana` (fin de semana) y `corteDeSemana` (hoy en la semana en curso) | Node | `matrizService` | Panel docente, seguimiento | Semana en curso exigible completa en un gráfico y no en otro | Con calendario: un único corte (`evolucionAcumulada`): semana en curso cortada a hoy; semanas futuras con real/reportado null (`futuro: true`) |
| 11 | Ayudante `metricas()` | copia en dos archivos | Node | `seguimientoService.js`, `integraciones/recursos/seguimiento.js` | Seguimiento y API | Riesgo de divergencia | Único: `matrizService.metricasConNulos` |
| 12 | Semana académica en el encabezado | `Date.now()` del navegador | Navegador | `B2Shell.tsx` (`semanaLocal`), `AppShell.tsx` (`semanaActual`) | Encabezado de todas las vistas | Hora y zona del equipo del usuario | `/auth/me` → `semestre.semana_actual` (America/Bogota); sin ella no se muestra número |
| 13 | Fecha de «hoy» y meses futuros | `new Date()` del navegador | Navegador | `ReportsMetrics.tsx` | Reportes y métricas | Ídem | `alcance.hoy` del backend |
| 14 | Avance del perfil del docente | `porcentaje_avance` (reportado) rotulado «Avance» | Backend + rótulo | `TeacherProfile.tsx` | Mi perfil | Distinto del «avance» del panel | Usa `stats.indicadores`: avance real, reportado y cumplimiento con sus rótulos |
| 15 | Cumplimiento del panel docente sin exigibles | `EMPTY_STATS.compliancePct: 100`; gráfico con `pct_aprobado ?? 0` | Navegador | `TeacherDashboard.tsx` | Mi panel | 100 % y 0 % inventados | `compliancePct: null`; gráfico con huecos (null); rótulos canónicos |
| 16 | Conteos operativos del panel (`reportes_enviados`, `pendientes_revision`, `reportes_aprobados`, `reportes_observados`, `progreso_semanal`) y `/admin/metricas` `resumen` / `por_mes` / `porcentaje_aprobacion` | SQL `cteEntregablesDelSemestre` | SQL | `admin.js` + `semestreAlcance.js` | Panel, Reportes y métricas | Población distinta: **cola operativa** de reportes (incluye reportes fuera de la matriz vigente, Bloque 2) | **Se conservan** como métricas operativas de la cola de revisión; **no son indicadores de avance** y no se mezclan con el contrato |
| 17 | Recuento de «hechos» por grupo en la matriz | conteo de `estado` del backend | Navegador (presentación) | `MatrizB2.tsx` | Matriz | Solo cuenta estados ya calculados por el backend | Se conserva (tally de presentación, sin fórmula propia) |
| 18 | `computeSimpleStatus` / `computeStatus` | fechas del navegador | Navegador | `matrizConstants.ts` | **Sin consumidores** | Código muerto | Se deja sin uso; candidato a retiro en mantenimiento (no se elimina en esta fase para no ampliar el alcance) |

Umbrales del semáforo: **solo** `SEMAFORO_UMBRALES = {verde: 80, amarillo: 50}`. No se encontraron umbrales contradictorios en el frontend. El cambio de base (reportado → aprobado) es una decisión de §8.

## 3. Fórmulas canónicas (v1)

Definiciones sobre la matriz del docente (una fila por docente + plantilla del grupo del semestre; `LATERAL … ORDER BY e.id DESC LIMIT 1`):

| Término | Definición |
|---|---|
| programado | entregable de la matriz del docente en el semestre |
| fecha límite efectiva | `COALESCE(excepción del docente.fecha_fin_override, inicio del semestre + dias_fin_desde_feb)` |
| exigible | fecha límite efectiva ≤ **fecha de corte** (el día de corte cuenta; el resto de la semana en curso no) |
| aprobado | `estado_revision = 'aprobado'` |
| reportado | enviado en revisión (completado, sin observación ni borrador) o aprobado. Un reenvío cuenta una vez |
| vencido | exigible con fecha límite < corte que aún requiere acción del docente (no iniciado, borrador u observado) |
| pendiente | requiere acción del docente y no está vencido |

| Indicador | Fórmula | Sin denominador |
|---|---|---|
| Avance real | aprobados ÷ programados × 100 | null (`sin_entregables`) |
| Avance esperado | exigibles ÷ programados × 100 | null |
| Cumplimiento acumulado | exigibles aprobados ÷ exigibles × 100 (numerador ⊆ denominador: una aprobación anticipada no lo infla) | **null + `no_aplica`** (nunca 100 % ni «incumplido») |
| Brecha | avance real − avance esperado, en **pp**, con signo | null si no hay entregables |
| Avance reportado | reportados ÷ programados × 100 (métrica operativa; no decide el semáforo ni el avance real) | null |
| Semáforo | cumplimiento ≥ 80 verde · ≥ 50 amarillo · < 50 rojo | `no_aplica` (hay programados, ninguno exigible) o `sin_entregables` |
| Consolidado (docente → proyecto/grupo → programa → escuela → regional → semestre → institución) | las mismas fórmulas sobre **Σ conteos** | — |

Partición sin dobles conteos: `aprobados + en_revision + pendientes + vencidos = programados` (`observados` es un estado dentro de pendientes o vencidos).

## 4. Contrato `indicadores` (v1)

Presente en cada fila de docente, grupo, programa, regional y consolidado de las rutas de §1.2, y en la API institucional (`Metricas.indicadores`, esquema `IndicadoresCanonicos` en `openapi-v1.yaml`, `additionalProperties: true`).

| Campo | Tipo | Significado |
|---|---|---|
| `version` | 1 | versión del contrato |
| `semestre` | texto \| null | código del semestre |
| `fecha_corte` | `YYYY-MM-DD` | día de referencia (America/Bogota) calculado en el backend; inyectable en pruebas (`hoy`) |
| `zona_horaria` | `America/Bogota` | |
| `semana_academica` | entero \| null | semana del semestre que contiene la fecha de corte |
| `programados`, `exigibles`, `aprobados`, `exigibles_aprobados`, `reportados`, `en_revision`, `observados`, `pendientes`, `vencidos` | enteros | conteos originales (se conservan en todo consolidado) |
| `preaprobados` | null \| entero | `null` salvo con el flujo de preaprobación ACTIVO (fase 4B): preaprobados **vigentes**. Con el flujo activo se agregan `pendientes_revision_preliminar` y `pendientes_revision_definitiva` (`preliminar + definitiva = en_revision`). Un preaprobado sigue siendo `enviado`: cuenta como reportado y en revisión, **no** suma avance ni cumplimiento y no se cuenta dos veces. La API institucional publica siempre `null` (adaptador `contratoPublicoMetricas`) |
| `avance_real_pct`, `avance_esperado_pct`, `cumplimiento_pct`, `avance_reportado_pct` | número (1 decimal) \| null | §3 |
| `brecha_pp` | número \| null | puntos porcentuales con signo |
| `semaforo` | `verde`·`amarillo`·`rojo`·`no_aplica`·`sin_entregables` | |
| `aplicabilidad` | `aplica`·`no_aplica`·`sin_entregables` | |

### 4.1 Compatibilidad: campos heredados (no se eliminó ninguno)

| Campo heredado | Equivale a | Nota |
|---|---|---|
| `pct_reportado`, `porcentaje_avance`, `porcentaje`, `avance_real` y `avance_global` (avance consolidado), `porcentaje_real` (`resumenParaApi`), `entregables_completados` | **avance reportado** | Alias históricos; el nombre «real» en `avance_real` / `porcentaje_real` es engañoso: **obsoleto**, usar `indicadores.avance_real_pct` |
| `pct_aprobado`, `porcentaje_aprobado`, `avance_aprobado` | avance real | |
| `pct_esperado`, `porcentaje_esperado` | avance esperado | |
| `cumplimiento_exigible` | cumplimiento | null sin exigibles |
| `cumplimiento_esperado` (`resumenParaApi`) | cumplimiento **reportado** exigible | **antes `?? 100`, ahora null** sin exigibles |
| `avance_*_promedio`, `promedio_*` | consolidado **ponderado** | el nombre se conserva; el cálculo ya no es promedio simple |
| `semaforo` (vocabulario histórico) | `verde`/`amarillo`/`rojo`; `sin_exigibles` = `no_aplica`; `sin_datos` = `sin_entregables` | base cambiada a aprobaciones (§8) |
| `pct_*` en `/admin/seguimiento` y API | null sin entregables (ya lo eran) | sin cambio |
| `/admin/docentes` `porcentaje_avance` | reportado | **0 → null** sin entregables |
| `metricas.pendientes`, `exigibles_aprobados`, `cumplimiento_exigible`, `indicadores` | — | **aditivos** en la API institucional |

## 5. Ejemplos numéricos antes / después (calculados con el motor)

| Caso | Antes | Después |
|---|---|---|
| Consolidado obligatorio: A = 1/2 aprobados, B = 9/10 | promedio (50 + 90) ÷ 2 = **70 %** | 10 ÷ 12 = **83,3 %** (verde) |
| Docente d1 del fixture (6 programados, semana 4: 3 exigibles = 1 aprobado, 1 enviado, 1 observado vencido) | semáforo sobre reportado: 2/3 = 66,7 % → **amarillo** | cumplimiento 1/3 = **33,3 % → rojo**; real 16,7 %; esperado 50 %; brecha **−33,3 pp**; reportado 33,3 % |
| Docente con 4 programados y ninguno exigible | `cumplimiento_esperado` = **100** | cumplimiento **null**, «No aplica»; semáforo `no_aplica` (distinto de crítico) |
| Docente sin entregables en `/admin/docentes` | `porcentaje_avance` = **0** | **null** («—») |
| Aprobaciones anticipadas: 10 programados, 4 exigibles, 6 aprobados (2 de ellos exigibles) | — | real 60 %, esperado 40 %, brecha +20 pp, pero **cumplimiento 50 %** (las anticipadas no lo inflan) |
| Excepción de fecha por docente (prueba 8): prórroga del entregable observado de d1 | — | exigibles 3 → 2, vencidos 1 → 0, cumplimiento 33,3 % → 50 %, rojo → amarillo, **solo para d1** |

## 6. Pruebas

| Caso (§9 del encargo) | Dónde |
|---|---|
| 1 sin entregables · 2 programado sin exigibles · 3 todo aprobado · 4 enviado sin aprobar · 5 observados · 6 vencidos · 7 aprobaciones anticipadas · 9 semana en curso parcial · 10 consolidación ponderada · 11 cargas distintas · 13 inicio y fin de semestre · 14 Bogotá · 15 real ≠ cumplimiento · 18 contrato · 20 rendimiento (1 500 docentes × 40 entregables ≈ 12 ms) | `backend/test/indicadores.test.js` (17) |
| 8 excepción por docente · 12 sin duplicados por relaciones SQL · 16 consistencia entre seguimiento, detalle, panel, avance consolidado, perfil, matriz, matriz-stats, Administración › Docentes, portal docente y verdad SQL independiente · 17 alcance por rol · 19 histórico sin evidencia temporal · 20 sin N+1 (2 consultas por página, constante) · equivalencia `sqlReportado`/`sqlAprobado` ↔ `estadoEfectivo` · semana de `/auth/me` | `backend/test/integration/indicadores-canonicos.integration.test.js` (9, en `test:integration:protegidos`) |
| 16 API institucional = panel (`indicadores` por semestre, docente y grupo) | `integraciones.integration.test.js` (ampliada) |
| Formateo (null nunca 0 %/100 %), «No aplica» ≠ «Crítico», semana del backend en la sesión, shells sin `Date.now()` | `tests/frontend/indicadores.test.ts` (7) |

**Pruebas anteriores actualizadas por cambio intencional de fórmula** (ninguna eliminada ni omitida):

- `matrizService.test.js`: semáforo sobre aprobaciones («todo reportado, nada aprobado → rojo»); `cumplimiento_esperado` null sin exigibles.
- `seguimiento-operativo.integration.test.js`: d1 pasa de amarillo a **rojo** (1 de 3 exigibles aprobado = 33,3 %).
- `metricas-semestre.integration.test.js` (suite aislada): el oráculo del semáforo usa exigibles aprobados; los de regional y programa, Σ reportados ÷ Σ total.

## 7. Limitaciones

- **Histórico:** la evolución acumulada reconstruye el pasado con `aprobado_en`. Si un aprobado no tiene esa marca (datos anteriores a su registro), el punto se marca `fiable: false`, con `sin_evidencia_temporal` y `historico.limitacion` (`LIMITACION_HISTORICA`). No se inventa la fecha; el corte de hoy no depende de ella.
- **Reaperturas:** reabrir un aprobado borra `aprobado_en`; la serie histórica refleja el estado actual.
- **Métricas operativas** (§2 #16): conservan su población propia (cola de reportes). No deben presentarse como avance.
- **Semestres históricos:** la política de acceso no se modificó (SEG-3 sigue pendiente).

## 8. Decisiones pendientes de ratificación institucional

1. Semáforo sobre **aprobaciones** (antes, sobre lo reportado). Hoy muchos docentes pasarán a amarillo o rojo mientras haya cola de revisión.
2. Umbrales 80/50 (sin cambio; ratificar que aplican a la nueva base).
3. Exigible = fecha límite ≤ fecha de corte (el día cuenta; el resto de la semana no).
4. Consolidados **ponderados** por carga (A 1/2 + B 9/10 = 83,3 %, no 70 %).
5. Sin exigibles: «No aplica» (null), excluido de los consolidados por no aportar denominador.
6. Lo reportado como métrica operativa separada; «preaprobado» (REQ-06, fase 4B) es un conteo interno solo con el flujo activo; fórmulas sin cambios.
7. Retiro futuro de los alias obsoletos `avance_real` / `porcentaje_real` (= reportado) en una versión 2 del contrato, con aviso a los consumidores de la API.

## Fase 5 · Agrupación por periodo (sin cambios de fórmula)

- `por_mes` (`buildMatrixStats`, `/docente/:id/dashboard-stats` `byMonth`, `/avance-consolidado`) agrupa por los **meses del calendario del semestre** (`construirCalendario`) según la **fecha efectiva** de cada ítem (con excepción). Ya no usa la etiqueta `plantilla_entregables.mes`. Orden cronológico, con clave `YYYY-MM`.
- Todos los meses del semestre aparecen. Un mes sin entregables tiene `total = 0` y porcentajes `null`, nunca 0 %.
- Los ítems con fecha fuera del semestre forman la fila `fuera_del_periodo` y siguen contando en los totales del semestre. Los ítems sin fecha forman la fila `sin_fecha`.
- Cada fila lleva `clave` y `estado` (`transcurrido`, `actual` o `futuro`). Un periodo futuro no es incumplimiento.
- `/admin/metricas` `por_mes` (conteos operativos, fila 16) añade `clave` y `estado` del calendario, con la misma población.
- `metricasPorSemana`, `evolucionAcumulada`, `contextoCorte` y el resto de las fórmulas no cambian. La API institucional conserva `mes` y `semana` de la plantilla.

## Fase 6 · Desempeño del docente (composición, sin cambios de fórmula)

- `GET /docente/:id/desempeno` y `GET /admin/docentes/:id/desempeno` devuelven `indicadores` **idéntico** al contrato v1 de `calcularMetricas` para la misma vista (semestre, grupo histórico, corte). La paridad con `/admin/docentes/:id/perfil` `stats.indicadores` está cubierta por pruebas.
- `evolucionMensual(items, {calendario, hoy})` (nueva, en `matrizService.js`) es la serie acumulada por mes del calendario. Corta al fin de cada mes, o en `hoy` para el mes en curso, con la misma regla `acumuladoAlCorte` que `evolucionAcumulada`. Los meses futuros no tienen valor real.
- Fiabilidad histórica (en `desempenoDocente.js`, sin tocar fórmulas):
  - si falta `aprobado_en`, se usa el último evento de aprobación de `entregable_eventos`;
  - los cortes anteriores a la última reapertura de un entregable se marcan `fiable: false`.
- **Metas institucionales:** se informan aparte del cumplimiento de entregables y nunca se combinan con él. Ver `docs/EXPERIENCIA_INDICADORES_DOCENTE.md` §6.

## Fase 7 · Reportes institucionales (composición, sin cambios de fórmula)

- Los consolidados de institución, escuela y programa se calculan con `consolidar(conteosDe(metricasConNulos(...)))`: Σ numeradores ÷ Σ denominadores. **Nunca** se promedian porcentajes; la suma de las escuelas es el total (prueba de integración 1 y 7).
- `cumplimientoAlCorte(items, corte)` (nueva, en `matrizService.js`) da el cumplimiento a una fecha pasada con la misma regla de exigibilidad (`esExigible`). Cuenta un aprobado solo si su fecha de aprobación en Bogotá es anterior o igual al corte. Con `corte = hoy` coincide con `indicadores.cumplimiento_pct` (prueba unitaria y de integración 12).
- `corteSemana(calendario, w, hoy)` expone `corteDeSemana` sin cambiarlo.
- El reporte semanal separa el **acumulado** al corte (motor canónico), el **movimiento** de la semana (aprobados por su fecha, primeros envíos) y el **estado actual** (al día de hoy). Un corte no reconstruible devuelve `null` y se muestra como «No reconstruible»; no se rellena con el estado actual.
- Metas consolidadas por unidad: `% = Σ min(valor, meta) ÷ Σ meta`, sin mezclar unidades. Convenios: avance no disponible.
- Rendimiento: `fechaBogota` reutiliza un único `Intl.DateTimeFormat` y una memoria acotada de conversiones. Resultado idéntico; con 1 500 docentes, el reporte institucional pasa de 12,9 s a 0,86 s.
- Detalle: `docs/REPORTES_INSTITUCIONALES_Y_DOCENTES.md`.
