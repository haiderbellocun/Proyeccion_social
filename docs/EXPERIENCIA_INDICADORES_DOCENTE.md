# Experiencia de indicadores del docente (Fase 6)

| | |
|---|---|
| Rama | `feat/ajustes-proysocial-diciembre-2026` (base `7553561`, fase 5) |
| Estado | Implementado y probado en local, **sin commit**. Sin migraciones. Bandera `PROYSOCIAL_FLUJO_PREAPROBACION` apagada por omisión |
| Alcance | Panel del docente («Mi desempeño» y «Mis indicadores y avances»), servicio de composición y dos rutas de consulta. Sin reportes por escuela, sin importación masiva, sin tocar plantillas ni la API institucional |

## 1. Diagnóstico del panel anterior (`TeacherDashboard.tsx`)

| Pieza | Qué mostraba | Problema |
|---|---|---|
| «Mi avance» (tarjeta principal) | **% reportado** en grande; debajo, avance real, esperado y brecha en **entregables** (no en pp); el cumplimiento como texto | El número destacado era una métrica operativa (reportado), no el cumplimiento canónico. Sin semáforo visible ni fecha de corte |
| «Requiere tu atención» | 4 contadores y la lista de observados | Mezclaba lo que depende del docente con «en revisión», que depende de la revisión institucional |
| «Próximas entregas» | 5 próximos | Duplicaba parte de la tabla y de «Requiere tu atención» |
| «Progreso semanal» (recharts) | Reportado, aprobado y esperado semanales | Sin marca de fiabilidad del histórico. Usaba colores leídos del DOM. Sin vista mensual |
| «Avance por mes» (fase 5) | Meses del calendario | Correcto: **se conserva** |
| Tabla «Entregables programados» | Todos los entregables con filtros | Correcta: **se conserva** |
| `TeacherProfile.tsx` | Metas del grupo como píldoras («2 Proyectos») y una línea de avance | Mostraba la **meta sin avance**. No hay cambios en esta fase; la experiencia nueva vive en el panel |

**Indicadores disponibles que no se mostraban:**
- en el contrato canónico: `cumplimiento_pct`, `semaforo`, `brecha_pp` (pp), `fecha_corte`, `semana_academica` y `aplicabilidad`;
- en el backend: `evolucionAcumulada` con su marca `fiable`, las horas reportadas y aprobadas, y los conteos de preaprobación (fase 4B).

**Clasificación:**

| Tipo | Métricas |
|---|---|
| Canónicas (motor de la fase 2) | cumplimiento, avance real, avance esperado, brecha (pp), semáforo, aplicabilidad |
| Operativas | reportados, en revisión, observados, borradores, pendientes, vencidos, horas reportadas y conteos de preaprobación |
| Metas institucionales | `grupos_matriz.num_proyectos`, `num_actividades`, `num_convenios_nuevos`, `num_convenios_dinamizados` y `horas_totales` |

**Histórico verificable:**
- fechas de aprobación (`aprobado_en`, o `revisado_en` en filas antiguas);
- primer envío (`fecha_primer_envio`);
- `entregable_eventos` (aprobaciones y reaperturas);
- grupo por semestre (`docente_grupo_matriz`, fase 28).

**No reconstruible con fiabilidad:**
- una aprobación anterior a una reapertura (el registro guarda solo la vigente);
- aprobados sin fecha y sin evento;
- versiones antiguas de las metas del grupo;
- el programa o escuela histórico del docente (fase 5 §10);
- cuántas iniciativas existían en cada fecha. `creado_en` es la fecha de registro, no la de ejecución, y no se usa.

## 2. Arquitectura

```
GET /docente/:id/desempeno[?semestre=]        GET /admin/docentes/:id/desempeno[?semestre=]
        │ loadDocenteMatrixSemestre                     │ loadAdminMatrix (alcance y semestre forzado, fase 5)
        └──────────────► misma VISTA de matriz (ítems clasificados, calendario, hoy) ◄──────────┘
                                     │
                     desempenoDocente.cargarDesempeno  (3 consultas fijas: grupo, iniciativas, eventos; sin N+1)
                                     │
                     armarDesempeno (puro, probado con pruebas unitarias)
     ├─ indicadores ........ calcularMetricas(...).indicadores   (motor canónico, sin cambios)
     ├─ evolucion .......... evolucionAcumulada / evolucionMensual (+ marca de fiabilidad con eventos)
     ├─ tendencia, mensajes  reglas deterministas (sin IA)
     ├─ acciones ........... clasificación existente (vencido, observado, enviado, preaprobado)
     └─ metas .............. grupos_matriz del grupo DEL SEMESTRE + fuentes verificables
```

- No hay un segundo motor. `evolucionMensual` (nueva, en `matrizService.js`) reutiliza `acumuladoAlCorte`, la misma regla de corte que la serie semanal.
- El docente y quien lo consulta reciben **la misma vista** (mismo semestre, mismo grupo histórico, misma fecha de corte), así que las cifras coinciden por construcción (prueba 1 y 11).
- Frontend: `DesempenoDocente.tsx` hace una sola solicitud para toda la sección.
  - Reutiliza `LineasAcumuladas`, `Figura`, `ApiladaH`, `ErrorCarga`, `Tag` y `EstadoDeEntregable`.
  - A `LineasAcumuladas` se le agregaron, de forma aditiva, etiquetas de eje y puntos no fiables.
  - Sin dependencias nuevas.

## 3. Contrato interno (`version: 1`)

| Bloque | Contenido |
|---|---|
| `contexto` | `semestre`, `fecha_corte`, `semana_academica`, `estado_semestre`, `historico`, `solo_lectura`, `sin_matriz`, `motivo`, `flujo_preaprobacion`, `grupo` |
| `calendario` | `construirCalendario` (fase 5) |
| `indicadores` | Contrato canónico v1 **tal cual** |
| `complementarios` | `particion` (aprobados + en_revision + pendientes + vencidos = programados), `transversales` (reportados, observados), `horas`, `preaprobacion` (solo con el flujo activo) |
| `evolucion` | `semanal[]` (semana, corte, hasta, parcial, mes, futuro, real_pct, esperado_pct, brecha_pp, fiable, motivo_no_fiable), `mensual[]` (clave, nombre, año, parcial, estado, …), `calidad` (`completa`, `parcial` o `no_disponible`), `motivo` |
| `tendencia` | Variación del avance real y de la brecha frente al corte anterior, solo entre dos cortes fiables |
| `mensajes[]` | `{id, tono, responsable: docente\|revision\|sistema, texto}` |
| `acciones` | Del docente: `docente.{vencidos, observados, proximos, sin_fecha}`. De la revisión: `revision.{en_revision}`, o, con el flujo activo, `{revision_preliminar, decision_definitiva}`. Cada entregable aparece en **una sola** lista del docente. Enlaces a `/docente/matriz?plantilla=` y `/docente/evidencias?entregable=`, que ya existían (en el histórico, sin enlaces ni acciones) |
| `metas` | `grupo`, `nota_historica` e `items[]` con meta, avance (fuente, verificación, esperado), pendiente, porcentaje, brecha, semáforo (no disponible), `actualizado_en`, `linea_entregables` (indicadores canónicos de la línea, evidencias, evolución) y `detalle` (iniciativas, entregables, observaciones, próximos, acciones) |
| `periodo`, `semestres_disponibles` | Igual que `/matriz` (fase 5) |

**Permisos:**
- La ruta del docente usa `router.param` (solo él mismo; el administrador puede consultar cualquiera).
- La ruta de `/admin` usa `docentes.consultar` en la misma entrada de `RUTAS_ADMIN` que perfil y matriz, con la guarda de alcance por docente.
- No se crearon permisos nuevos ni se amplió ninguno.

## 4. Indicador principal y complementarios

**Anillo:**
- Muestra `cumplimiento_pct` del backend, el semáforo canónico (con texto e icono, no solo color), los exigibles aprobados sobre los exigibles, la fecha de corte, el semestre y la semana.
- Sin exigibles: «No aplica», anillo neutro, sin 0 % ni 100 % y sin verde.
- Sin entregables: «Sin entregables».

**Real frente a esperado:** barras con `avance_real_pct` y `avance_esperado_pct`, y la brecha en pp (`brecha_pp`). Sin exigibles se explica que aún no hay nada que comparar.

**Composición:**
- La partición canónica se muestra en una barra sin duplicados.
- «Reportados» y «observados» se presentan como transversales, con su explicación.
- Las horas aprobadas sobre las programadas.
- Con el flujo activo se añaden «Pendientes de revisión preliminar» y «Preaprobados pendientes de decisión».

## 5. Histórico y tendencias

- **Semanal y mensual:** con los periodos del calendario de la fase 5, en orden cronológico, con año cuando el semestre cruza de año y con la marca «(parcial)».
- **Periodos futuros:** sin valor real; no cuentan como incumplimiento.
- **Corte:** el de hoy se marca con una línea vertical.
- **Cada corte histórico** cuenta un entregable como aprobado si su fecha de aprobación es anterior o igual al corte. Si el registro no tiene fecha, se usa el último evento de aprobación en `entregable_eventos`.
- **Corte no fiable:** un aprobado sin fecha ni evento, o un corte anterior a una reapertura, se marca `fiable: false`. El gráfico deja el hueco (círculo punteado) y la tabla dice «No reconstruible». Nunca se interpola.
- **Tendencia:** solo con dos cortes semanales fiables. Se basa en la variación de la brecha: ascendente, estable o descendente con umbral de ±0,5 pp. Con el avance real acumulado no aplica, porque no puede bajar salvo por reaperturas. Sin exigibles no se comunica.

**Mensajes** (reglas fijas):
- exigibles pendientes del docente;
- exigibles **en revisión**, con responsable «revisión», que no se atribuyen al docente;
- observados;
- brecha;
- tendencia;
- todo al día;
- sin exigibles, con la fecha del primer vencimiento;
- consulta histórica.

## 6. Metas institucionales («Mis indicadores y avances»)

**Fuente de cada numerador:**

| Meta | Meta asignada | Avance verificable | Esperado | Semáforo |
|---|---|---|---|---|
| Proyectos | `grupos_matriz.num_proyectos` | Iniciativas `proyectos.tipo = 'proyecto'` en las que el docente es responsable o colaborador, **con actividad en el semestre** (`sqlIniciativaConActividad`, fase 5). Marcado como «registrado», **no** como validación institucional | No disponible: la meta no tiene programación temporal | No disponible |
| Actividades | `num_actividades` | Igual con `tipo = 'actividad'` | No disponible | No disponible |
| Convenios nuevos | `num_convenios_nuevos` | **No disponible**: `proyectos` no distingue convenios nuevos de dinamizados. Se informan como complemento los convenios registrados sin clasificar y los vinculados por reportes a la línea | No disponible | No disponible |
| Convenios dinamizados | `num_convenios_dinamizados` | **No disponible** (mismo motivo) | No disponible | No disponible |
| Horas | `horas_totales` | Horas de los entregables **aprobados** de la matriz (la misma suma que «Horas aprob.» de la matriz) | Horas de los entregables exigibles a la fecha de corte | No disponible |

**Reglas:**
- Nunca se deduce el cumplimiento de una meta a partir de aprobaciones de evidencias. Sí se muestra, aparte, el **cumplimiento de los entregables de la línea**: la categoría de la plantilla (`categoriaSlug`, el mismo agrupamiento de la matriz), con los indicadores canónicos de ese subconjunto y su evolución.
- No se suman metas con unidades distintas en un porcentaje global.
- **Trazabilidad por meta** (solo relaciones existentes):
  - iniciativas del tipo, o vinculadas por reportes en el caso de convenios;
  - entregables de la línea;
  - evidencias presentadas, aprobadas, en revisión y observadas;
  - próximos vencimientos y observaciones recibidas;
  - acciones pendientes.
- «Última actualización»: el envío, la aprobación o la carga de evidencia más reciente de la línea.

## 7. Historial de grupos

La vista del semestre consultado ya resuelve el grupo con `docente_grupo_matriz` (fase 5). Las metas se leen de **ese** grupo, nunca del vigente. Si no hay matriz en el semestre, no hay metas.

**Limitación:** `grupos_matriz` no versiona las metas. Si un grupo histórico se edita después, la consulta muestra el valor actual, con la nota «ProySocial no guarda versiones de las metas…». Corregirlo requiere una tabla de versiones de metas, que no está autorizada.

## 8. Estados de interfaz

| Estado | Comportamiento |
|---|---|
| Carga | `aria-busy` y esqueleto. Los datos anteriores se vacían: nunca se muestran indicadores de otro semestre mientras carga |
| Error | Mensaje con «Reintentar», sin datos de respaldo |
| Sin entregables | «Sin entregables» y mensaje informativo |
| Sin exigibles | «No aplica» y la fecha del primer vencimiento |
| Sin metas | «Tu grupo no tiene metas institucionales asignadas» |
| Histórico no disponible o parcial | Mensaje de la serie y puntos en blanco |
| Semestre sin asignación | «Sin actividades en el semestre X» con el motivo, o «Aún no tienes una matriz asignada» (los textos del panel anterior, que `roles-ui` exige) |
| Semestre anterior | Aviso de solo lectura, sin enlaces de acción |
| Respuestas tardías | Se descartan con un contador de solicitudes |

## 9. Diseño y accesibilidad

- **Tokens:** B2 (`--c-*`) y la paleta existente de `theme.css`.
  - El **aguamarina** (`--color-teal-600`) es el acento solo de esta sección: avance real, anillo en regla, controles seleccionados de la sección.
  - **Ámbar** para «en riesgo» y **coral** (`--color-orange-600`) para lo crítico o atrasado.
  - Los colores semánticos de los estados de revisión (`EstadoDeEntregable`) no cambian, ni la identidad global.
- **Retícula:** dos columnas en escritorio y una en ≤ 900 px. Orden móvil: indicador, mensajes, acciones, avance real/esperado, evolución, metas y composición.
- **Accesibilidad:**
  - anillo con `role="img"` y `aria-label`;
  - semáforo con texto;
  - gráficos con tabla equivalente y navegación por teclado;
  - filas de metas con `aria-expanded`;
  - objetivos táctiles de al menos 44 px;
  - sin depender del hover;
  - respeta `prefers-reduced-motion`.

## 10. Pruebas

| Suite | Casos |
|---|---|
| `backend/test/desempeno.test.js` (13) | 1, 2, 4, 5, 6–11, 12, 13, 15–22, 32 y tendencia |
| `backend/test/integration/desempeno-docente.integration.test.js` (10) | 1/11 (paridad con perfil, admin, coordinación y analista), 6/7/9/10, 12/13, 14 (metas del grupo histórico), 15/16, 17–20, 21 (flujo activo, solo en base desechable con fase31), 22, 23 y 24 |
| `tests/frontend/desempeno.test.ts` (5) | 2/5, 7, 10/11, 13 y la garantía de que el componente no calcula porcentajes |
| `e2e/suites/desempeno-ui.mjs` (42 comprobaciones, solo en base desechable) | 1–7, 12–16, 19–22 y 25–31, con capturas a 1440, 768, 390 y 360 px y de los estados vacíos, de error y de preaprobación activa |

**Comandos:**
- `cd backend && npm test`
- `npm run test:integration:desempeno` (desechable)
- `npm run test:integration:protegidos` (incluye la nueva suite)
- `node scripts/test-aislado.js ../e2e/suites/desempeno-ui.mjs`

**Ajuste de una prueba existente (sin debilitarla):** `e2e/suites/docente.mjs`, que solo corre contra `proysocial_dev` y no se ejecutó.
- Las comprobaciones de «Mi avance», los contadores y recharts se sustituyeron por comprobaciones equivalentes contra `/desempeno`: cumplimiento, real, esperado, partición y gráfica de evolución.
- Se mantienen la tabla, el avance por mes y el desborde.

**E2E de indicadores (`indicadores.mjs`):**
- No puede correr de forma segura en una base desechable: `guardaBD()` fuerza `proysocial_dev`, usa servidores de desarrollo externos (5173/4000) con inicio de sesión de desarrollo y depende de los datos semilla de esa base.
- **Propuesta (no implementada):**
  1. que `guardaBD` acepte `proysocial_itest_*` cuando se ejecute dentro de `test-aislado.js`;
  2. que la suite levante su propio backend sirviendo el build, con el inicio de sesión de desarrollo solo en local;
  3. un fixture sintético equivalente a la semilla.
- Sigue pendiente.

## 11. Riesgos y decisiones pendientes de ratificación

1. **¿Cuenta una iniciativa registrada como avance de la meta?** Hoy se presenta como «Meta cubierta en registros», no como «alcanzada». Ratificar el criterio institucional, por ejemplo: registrada, con entregables aprobados o con un acta final.
2. **Convenios nuevos y dinamizados:** sin clasificación en `proyectos`. Para medirlos haría falta un campo `subtipo_convenio` (migración aditiva, no autorizada) o una regla institucional de vinculación por reportes.
3. **Horas:** se usan las horas de los entregables aprobados. Ratificar que equivalen a horas de proyección social validadas.
4. **Semáforo de metas:** no existe una metodología. Se muestra «No aplica».
5. **Versionado de metas:** sin historial (§7).
6. **Umbral de tendencia** (±0,5 pp sobre la brecha): es operativo y puede ajustarse.
7. «Avance por mes» (fase 5) y la vista mensual de la evolución se solapan parcialmente: el primero muestra el estado actual por mes y la segunda el acumulado histórico. Se conservan ambos.
8. ~~Las vistas de administración no tienen todavía un panel visual de desempeño.~~ Resuelto en la fase 7: `DesempenoDocente` tiene `modo="admin"` (solo lectura, sin acciones del docente) y se usa en el reporte individual de `/admin/informes`. `/admin/docentes/:id/desempeno` añade el bloque `docente` (nombre, programa y escuela vigentes, grupo). Las metas del panel y las de los consolidados salen del mismo `nucleoMeta`. Ver `REPORTES_INSTITUCIONALES_Y_DOCENTES.md`.

## 12. Migraciones

**Ninguna.**

**Propuestas (requieren autorización):**
- `subtipo_convenio` en `proyectos`;
- versionado de metas de `grupos_matriz`;
- historial de programa del docente (pendiente desde la fase 5).
