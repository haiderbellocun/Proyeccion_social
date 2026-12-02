# Mejoras de ProySocial según las observaciones del piloto

**Estado (2 dic 2026, cierre de validación técnica):** implementado y probado **solo en local**. Las migraciones nuevas (fase29 y fase30) tienen **compuerta** y se ejecutaron únicamente en la base aislada `proysocial_test`. **No** se tocó `proysocial_dev` (solo una consulta de lectura en transacción `READ ONLY`, §13), ni Cloud SQL, ni el workflow de producción, ni Google OAuth, ni los cinco perfiles del piloto público. Sin commits, push, merge, cambios de rama ni despliegues. **La matriz de permisos NO está aprobada**: se mantiene provisionalmente el comportamiento más restrictivo y ningún perfil nuevo aprueba entregables.

| Etapa | Estado | Depende de migración |
|---|---|---|
| A · Diagnóstico y diseño | Completada | — |
| B · Periodo vigente y avance acumulado | Completada y probada (funciona en cualquier base actual) — **ver riesgo R-1 antes de desplegar** | No |
| C · Roles, responsables y filtros por analista | Probada **solo en `proysocial_test`**; **pendiente de habilitación** | Sí: fase29 (pendiente de aprobación) |
| D · Documento de identidad | Probada **solo en `proysocial_test`**; **pendiente de habilitación** | Sí: fase30 (pendiente de aprobación) |
| E · Integración y pruebas | Completada en local: E2E `seguimiento-ui` 50/50, `roles-ui` 54/54, `piloto-ui` 73/73 y `capturas-dev-test` 17/17 (§15.6) | — |
| Entorno local de revisión (nueve perfiles, `npm run dev:test`) | **Listo** en `proysocial_test` (§15) | Usa fase28–30 solo en `proysocial_test` |

> **Actualización (tercera revisión):** las E2E pendientes de §0.1 se ejecutaron con memoria suficiente y pasaron; la columna «Grupo · analista» quedó verificada a 1440/1280/820/390 px. Ver §15.

C y D **no** están activas en ningún entorno real hasta que apruebes y apliques fase29/fase30. Sin ellas el código nuevo funciona como antes para administrador y docente (probado, §9).

---

## 0. Cierre de la validación técnica (segunda revisión)

### 0.1 Suites E2E secuenciales: NO ejecutadas por falta de memoria

Se autorizó repetir `seguimiento-ui` → `roles-ui` → `piloto-ui` **en serie**. Procedimiento seguido:

1. Recursos antes de empezar: **950 MB libres de 16 GB**, 0 Chrome de pruebas abiertos, puertos de prueba (4331, 4332, 4347) libres. El mayor consumidor era un `powershell.exe` de ≈3,6 GB abierto desde el Explorador de Windows (ajeno a las pruebas): **no se tocó**.
2. Se lanzó solo `seguimiento-ui` mediante el ejecutor oficial `e2e/run.mjs`, que exige ≥700 MB para iniciar y aborta por debajo de 450 MB, con un único Chrome. El ejecutor midió **300 MB disponibles**, esperó 60 s y **detuvo la suite ordenadamente** («INTERRUMPIDA (memoria)»), sin dejar Chrome ni procesos huérfanos.
3. Según lo indicado, **no se reintentó** y no se lanzaron `roles-ui` ni `piloto-ui`.
4. El ejecutor había alcanzado a montar el fixture sintético `TST_SG` en `proysocial_test` (7 usuarios de prueba y su semestre ficticio `2088A` como activo). Se retiró con el `desmontar` del propio fixture y se restauró `2026A` como activo. **No es un reset**: la base conserva sus 37 migraciones.

| Suite | Resultado de esta revisión | Último resultado conocido |
|---|---|---|
| `seguimiento-ui` | No ejecutada (memoria: 300 MB < 700 MB) | 49/50 antes de la corrección del desbordamiento (columna Analista a 1280 px) |
| `roles-ui` | No ejecutada | **54/54** antes de esa misma corrección |
| `piloto-ui` | No ejecutada | Interrumpida en la ejecución anterior (memoria); sin resultado |

**Consecuencia:** la corrección del desbordamiento (el analista pasó a ser segunda línea de la columna «Grupo · analista», sin añadir columna) **compila y no cambia ninguna API, pero NO está verificada por interfaz**. Para cerrarlo hace falta liberar memoria (≥ 1,5 GB recomendados: compilación de Vite + backend + un Chrome) y ejecutar, en serie: `node e2e/run.mjs seguimiento-ui`, luego `roles-ui`, luego `piloto-ui`.

### 0.2 Validación de integridad (sin navegador, sin reset)

Estado de `proysocial_test`: 37 migraciones (incluidas fase28, fase29 y fase30). Existen `chk_usuarios_rol`, `chk_usuarios_documento`, `chk_dr_vigencia`, `chk_dr_distintos`, los triggers `trg_docente_responsables_reglas`, `trg_usuarios_rol_responsables`, `trg_auditoria_inmutable` y los índices `uq_dr_vigente_por_tipo`, `uq_usuarios_documento`.

Suites de integración ejecutadas **una a una** con un control de memoria antes de cada archivo (umbral 400 MB; libre entre 522 y 557 MB):

| Comprobación pedida | Evidencia | Resultado |
|---|---|---|
| Ningún docente pierde asignaciones históricas | `historial-asignaciones` (historial docente–grupo intacto, vigencias, deriva); `roles-responsables` C3/C4 (filas cerradas inmutables, sin borrado, una vigente tras 12 reasignaciones concurrentes; `grupo_matriz_id` no cambia al asignar responsables) | 14/14 · 8/8 |
| Los semestres anteriores conservan evidencias | `historicos` (evidencias, versiones y aprobados conservan referencias); `avance-acumulado` B4/B5 (reportes del semestre cerrado intactos y visibles para coordinación y con «Ver semestres anteriores») | 20/20 · 5/5 |
| Métricas acumuladas coherentes | `avance-acumulado` B1–B3: SQL independiente, igualdad con tarjetas oficiales, partición sin duplicados, vacíos sin 0 % | 5/5 |
| Los nuevos roles no consultan docentes ajenos | `roles-responsables` C5–C7: ids, filtros, semestre, historial de reportes, iniciativas y colaboradores → 404/403 | 8/8 |
| Documento no expuesto en el demo público | Código: los endpoints demo hacen `SELECT` explícito (sin documento) y pasan por `publicUser` (lista blanca); `documento-identidad` D4. **Endurecimiento nuevo**: en sesiones demo se retiran los permisos `documento.*` aunque el perfil sintético sea administrador (`permisosEfectivos`, prueba unitaria). `demo` y `demo-publico` sobre la base local del piloto: 20/20; la base sigue con 34 migraciones y los mismos cinco perfiles y roles | 5/5 · 86 unitarias · 20/20 |
| Docente vinculado a un semestre anterior: mensaje correcto, sin bloqueo inesperado | `avance-acumulado` B5: matriz, panel, estadísticas y evidencias responden 200 con `periodo.coincide=false` y un motivo que nombra el semestre vigente; Historial con `?semestre=todos` muestra su reporte anterior; cronograma sin semanas ajenas; sigue sin acceso a otros docentes (403) | 5/5 |
| Código nuevo sin fase29/fase30 | `esquema-pendiente` (base desechable): admin y docente funcionan; lo nuevo responde 503 sin escribir | 5/5 |

### 0.3 Capturas verificadas (última ejecución completa de `roles-ui`, 54/54, antes del ajuste de la columna)

| Pantalla | Archivo |
|---|---|
| Coordinación · Seguimiento con avance acumulado | `docs/assets/observaciones-piloto/coordinacion-seguimiento-1440.png` |
| Gráfico real vs. esperado acumulado | `docs/assets/observaciones-piloto/coordinacion-avance-acumulado-grafico.png` |
| Detalle del docente (responsables, identificación completa, acumulado) | `docs/assets/observaciones-piloto/coordinacion-detalle-docente.png` |
| Responsables (escritorio y 390 px) | `docs/assets/observaciones-piloto/coordinacion-responsables-1440.png`, `…-390.png` |
| Seguimiento a 390 px | `docs/assets/observaciones-piloto/coordinacion-seguimiento-390.png` |
| Analista · solo sus docentes | `docs/assets/observaciones-piloto/analista-seguimiento-1440.png` |
| Alta de usuario con seis roles y documento | `docs/assets/observaciones-piloto/admin-usuarios-alta.png` |
| Docente de un semestre anterior · estado vacío | `docs/assets/observaciones-piloto/docente-semestre-anterior-vacio.png` |

Las capturas de la tabla de Seguimiento **no** reflejan todavía la columna «Grupo · analista» (pendiente de la E2E de §0.1).

### 0.4 Qué está comprobado y qué sigue pendiente de habilitación

| Funcionalidad | Comprobada | Habilitada en algún entorno real |
|---|---|---|
| R1 · portal docente solo con el semestre activo, mensajes y Historial anterior | Sí (integración + E2E anterior) | No (sin desplegar) — **antes resolver R-1** |
| R1 · selector de semestre con activo/cerrado y contexto entre pantallas | Sí (integración + E2E anterior) | No |
| R4 · avance acumulado y gráfico | Sí (SQL independiente + E2E anterior) | No |
| R5 · filtros por analista/gestor y resúmenes | Backend sí; interfaz tras el ajuste de columna **no verificada** | No (requiere fase29) |
| R3 · roles, guardia y alcance | Sí, en `proysocial_test` | **No** (requiere fase29 y aprobación de la matriz) |
| R2 · responsables, historial, concurrencia, auditoría | Sí, en `proysocial_test` | **No** (requiere fase29) |
| R6 · documento de identidad y privacidad | Sí, en `proysocial_test` | **No** (requiere fase30 y aprobación D8/D9) |
| Aprobación de entregables por perfiles nuevos | — | **Deshabilitada a propósito** (solo administrador técnico) |
| Notificaciones por responsable | Solo propuesta (§14) | No implementada |

---

## 1. Las seis recomendaciones

| # | Recomendación | Resumen |
|---|---|---|
| R1 | Visualización de periodos académicos | El docente ve por defecto solo el semestre vigente; coordinación elige semestre (activo por defecto) y distingue los cerrados, sin borrar ni reescribir históricos. |
| R2 | Asignación de docentes a analistas y gestores | Relación administrativa docente → responsable por semestre, con historial (quién, cuándo, por qué), carga y docentes sin responsable. Independiente del grupo matriz. |
| R3 | Cuatro roles administrativos | Coordinación, Gestor, Analista y Pasante, además de Administrador técnico y Docente, con permisos por rol **y por alcance de datos** en el backend. |
| R4 | Avance acumulado hasta la semana actual | Avance real, esperado, brecha, programados/aprobados/pendientes/vencidos a la fecha y evolución semanal acumulada con las fórmulas oficiales. |
| R5 | Filtros por analista | Filtro de analista (y gestor) y resumen por responsable sin doble conteo. |
| R6 | Documento de identidad | Tipo y número como texto, validados, con controles de privacidad. |

---

## 2. Diagnóstico del estado anterior

**Usuarios y autorización.** `usuarios.rol` tenía `CHECK (rol IN ('admin','docente'))`. `requireAuth` relee el usuario en cada petición (un cambio de rol revoca permisos al instante). Todo `/admin` (≈70 endpoints) estaba montado con `requireRole("admin")`; `/docente` con `requireRole("docente","admin")` y `router.param` impidiendo consultar a otro docente. En el frontend, `readCurrentUser` convertía cualquier rol distinto de `admin` en `docente`.

**Periodos.** «Cerrado» no se almacena: se deriva (`fecha_fin` < hoy, Bogotá). Coordinación ya medía un semestre a la vez (Bloque 2), con el activo por defecto. **El portal docente no filtraba por periodo**: cargaba la matriz del grupo vigente del docente aunque fuera de un semestre anterior, y Historial, cronograma e iniciativas mezclaban semanas de todos los periodos. `semanaActual` usa `America/Bogota` y el calendario de `semestres`: verificado y reutilizado.

**Historial docente–grupo (fase28).** Es la única vía de escritura del grupo y mantiene el espejo `usuarios.grupo_matriz_id`. Las lecturas siguen sobre el espejo hasta la Fase C (pendiente): **no existe reconstrucción histórica de la asignación docente–grupo y esta entrega no la promete**. La asignación a responsables (R2) es otra relación y no toca fase28.

**Métricas.** Fórmulas únicas en `matrizService.calcularMetricas` (§8). `buildMatrixStats.por_semana` ya calculaba acumulados, pero solo en semanas con entregables y cortando la semana en curso en su domingo; la interfaz no los mostraba.

**Otros.** No hay endpoints de exportación (la regla queda declarada para el futuro). El importador crea **plantillas de grupo**, no usuarios: no corresponde agregarle el documento. El despliegue corre `migrate.js` antes de publicar: por eso fase29/30 llevan compuerta.

---

## 3. Diseño de la solución

- **Una vista por función** (Seguimiento, Revisión, Matrices, Responsables) con alcance aplicado en el servidor; no hay dashboards por rol.
- **Denegación por defecto**: `backend/src/services/permisos.js` declara la matriz `PERMISOS` y el mapa `RUTAS_ADMIN` (método + ruta → permiso). Una **guardia** (`guardiaAdmin`) se ejecuta antes de todo `/admin`: lo no declarado queda solo para el administrador técnico.
- **Alcance de datos**: gestor, analista y pasante solo ven docentes con una asignación **vigente** a ellos en el semestre activo. Un docente fuera de alcance —en la ruta, en `?docente_id=`, en el historial de un reporte o en una iniciativa— responde **404** (no revela si existe). Listados (`/docentes`, cola de revisión, iniciativas, seguimiento) se filtran en SQL/servicio.
- **Semestres anteriores**: solo con `seguimiento.historico` (admin, coordinación); los demás perfiles reciben 403 si piden otro semestre.
- **Compatibilidad**: sin fase29/30, `estadoEsquema` lo detecta y lo nuevo responde 503 `ESQUEMA_PENDIENTE`; lo existente no cambia.
- **Frontend**: `/auth/me` entrega `permisos` y `rol_etiqueta`; el B2Shell filtra módulos, riel lateral, notificaciones y menú de cuenta por permiso; cada pantalla administrativa tiene una guarda (`RequierePermiso`). Mismo diseño B2 (paleta violeta, logos, login animado, patrón geométrico, tipografía, tablas y tarjetas).

---

## 4. Matriz de roles y permisos propuesta (mínimos privilegios, **NO aprobada; vigente solo de forma provisional en pruebas**)

En sesiones del modo demostración, además, ningún perfil recibe los permisos `documento.*`.

| Permiso (backend) | Admin técnico | Coordinación | Gestor | Analista | Pasante | Docente |
|---|---|---|---|---|---|---|
| `seguimiento.consultar` (Seguimiento, detalle, avance acumulado) | Global | Global | Sus docentes | Sus docentes | Sus docentes | — |
| `docentes.consultar` (matriz y perfil del docente) | Global | Global | Sus docentes | Sus docentes | Sus docentes | Solo sí mismo (portal docente) |
| `iniciativas.consultar` (`GET /admin/proyectos`) | Todas | Todas | Vinculadas a sus docentes | Vinculadas | Vinculadas | Las suyas |
| `revision.consultar` (bandeja e historial) | Sí | Sí | Sus docentes | Sus docentes | No | — |
| `revision.decidir` (aprobar / observar / reabrir) | **Sí** | **No** (pendiente D3) | No | No | No | — |
| `seguimiento.historico` (semestres anteriores) | Sí | Sí | No | No | No | Su propio historial (Historial) |
| `panel.global` (Panel, Indicadores por grupo, Reportes y métricas, Avance consolidado) | Sí | Sí | No | No | No | — |
| `responsables.consultar` | Sí | Sí | Solo los suyos | Solo los suyos | No | — |
| `responsables.asignar` | Sí | Sí | No | No | No | — |
| `documento.ver` (completo) | Sí | Sí | — | — | — | — |
| `documento.ver_parcial` (enmascarado `••••••1234`) | — | — | Sus docentes | Sus docentes | No | No |
| `usuarios.gestionar` / `semestres.gestionar` | Sí | No | No | No | No | — |
| `sistema.administrar` (grupos, plantillas, iniciativas, importador, correos, excepciones, reapertura en matriz) | Sí | No | No | No | No | — |
| `notificaciones.admin` | Sí | No (pendiente D7) | No | No | No | Las suyas |
| `reportes.exportar` (no existe endpoint hoy) | Sí | Sí | Alcance | Alcance | No | — |

Inicio de cada perfil: Panel para admin y coordinación; **Seguimiento** (con su alcance) para gestor, analista y pasante. Menús: coordinación ve Panel · Seguimiento · Responsables · Revisión · Indicadores; gestor y analista, Seguimiento · Responsables · Revisión; pasante, Seguimiento; el administrador técnico, además, Administración.

---

## 5. Modelo de asignación de docentes a responsables

Tabla `docente_responsables` (fase29), **una fila por tipo de responsable**:

| Columna | Uso |
|---|---|
| `docente_id`, `responsable_id` | FK a `usuarios` (RESTRICT). El docente debe tener rol docente; el responsable, el rol de su tipo (trigger). |
| `tipo` | `analista` · `gestor` · `pasante` |
| `semestre` | FK a `semestres` |
| `vigente`, `inicio`, `fin` | Vigencia. Índice único parcial: **una vigente por (docente, semestre, tipo)**. |
| `asignado_por`, `motivo` | Quién y por qué (motivo 5–500 caracteres, obligatorio). |
| `cerrado_por`, `motivo_cierre` | Quién la cerró y por qué. |

**Por qué una relación por tipo y no una fila con `analista_id` + `gestor_id`:** cambiar el analista no reescribe la fila del gestor, cada cambio queda en su propia fila con su motivo, y el modelo admite un pasante sin columnas nuevas. La cardinalidad conservadora (un analista principal, gestor y pasante opcionales) la impone el índice único; si el área decide «varios analistas», basta con cambiar ese índice.

**Reglas:** se asigna solo en semestres no terminados (cerrado → 409 `SEMESTRE_CERRADO`); una fila cerrada es inmutable y **no se eliminan filas** (triggers); un cambio de rol que dejaría asignaciones incoherentes se rechaza (409 `RESPONSABLES_VIGENTES`); repetir la misma asignación no crea filas (idempotente). **Concurrencia:** bloqueo de la fila del docente (`FOR UPDATE`) + índice único + control optimista opcional (`esperado_responsable_id`: si otra persona cambió la asignación mientras se editaba, 409 sin escribir). **No** se usa `usuarios.grupo_matriz_id` ni el historial de fase28.

Auditoría: `auditoria_eventos` (solo inserción, triggers) registra asignaciones, cambios de rol, de estado, altas y cambios de documento **sin el número**. `actor_id` no tiene FK a propósito (la auditoría no debe impedir operaciones existentes; los ids no se reutilizan).

---

## 6. Cambios de backend y frontend

**Backend**

| Archivo | Cambio |
|---|---|
| `src/services/permisos.js` (nuevo) | Roles, matriz `PERMISOS`, `RUTAS_ADMIN`, `guardiaAdmin` (permiso + alcance + semestre + filtros de responsable), `estadoEsquema`. |
| `src/services/responsablesService.js` (nuevo) | Asignar/cambiar/retirar con bloqueo y concurrencia, historial, carga, candidatos, mapa de responsables. |
| `src/services/usuariosService.js` (nuevo) | Validación de roles, lectura/normalización/enmascarado del documento, traducción de errores, auditoría. |
| `src/routes/responsables.js` (nuevo) | `GET /admin/responsables`, `GET /admin/responsables/historial`, `PUT /admin/responsables/asignaciones`. |
| `src/index.js` | `/admin` para los cinco perfiles administrativos tras la guardia. |
| `src/middleware/auth.js`, `src/routes/auth.js` | `requireAuth` acepta los seis roles; `/auth/me` devuelve `permisos` y `rol_etiqueta`. |
| `src/services/matrizService.js` | `evolucionAcumulada` y `avanceAcumulado` (R4). |
| `src/services/seguimientoService.js` | Bloque `avance_acumulado`, `evolucion_acumulada`, alcance del usuario, filtros `analista_id` / `gestor_id` (uno, varios o `sin`), columna de responsables, `por_responsable`, documento según permiso en el detalle. |
| `src/routes/admin.js` | Alcance en `/docentes`, cola de revisión y su historial, `/proyectos`, `/proyectos/:id/docentes`; documento en el perfil; `estado_periodo` en `/semestres`; usuarios con seis roles, documento y auditoría. |
| `src/routes/docente.js` | R1: matriz, estadísticas, panel, evidencias, cronograma, iniciativas e Historial limitados al semestre activo; bloque `periodo` con motivo cuando no coincide; `?semestre=todos` en Historial (solo el propio docente). |
| `migrations/fase29_*.sql`, `fase30_*.sql`, `scripts/migrate.js`, `scripts/test-db-setup.js` | Migraciones nuevas con compuerta (`PROYSOCIAL_APLICAR_FASE29/30`); la base de pruebas las aplica. |

**Frontend**

| Archivo | Cambio |
|---|---|
| `config/auth.ts` | Seis roles, `permisos`, `puede`, `inicioDe`, `etiquetaRol`. |
| `components/ProtectedRoute.tsx`, `RequierePermiso.tsx`, `AdminInicio.tsx`, `routes.tsx`, `pages/Login.tsx` | Portal administrativo para los cinco perfiles, guarda por pantalla e inicio según permiso. |
| `components/b2/B2Shell.tsx`, `b2-nav.ts` | Módulos, riel, notificaciones, menú de cuenta y etiqueta del perfil según permisos. Nuevo módulo «Responsables». |
| `pages/Responsables.tsx` (nuevo) | Carga por responsable, docentes sin analista/gestor/responsable inactivo, asignar/cambiar/retirar con motivo e historial; solo consulta para gestor/analista. |
| `pages/AvanceConsolidado.tsx` | «Avance acumulado del semestre» (tarjetas + gráfico de líneas), filtros por analista/gestor en la URL, columna de analista, resumen por analista y por gestor, responsables e identificación en el detalle. |
| `components/b2/charts-b2.tsx`, `b2-charts.css`, `b2-seguimiento.css` | `LineasAcumuladas` (un eje, trazo continuo/discontinuo, hover y flechas, tabla equivalente). |
| `lib/semestreConsulta.ts` (nuevo) + Seguimiento, Indicadores, Reportes | Semestre activo por defecto, «· activo / · cerrado / · futuro» en los selectores y semestre elegido conservado entre pantallas (sessionStorage). |
| `lib/periodoDocente.ts` (nuevo) + Panel, Matriz, Evidencias, Historial del docente | Periodo visible en el encabezado y estado vacío explicativo; Historial con «Ver semestres anteriores». |
| `pages/ReportReview.tsx`, `AdminMatrizDocente.tsx` | Conteos con alcance; decisiones y escrituras solo con permiso («Solo consulta»); identificación según permiso. |
| `pages/SystemAdmin/UserManagement.tsx` | Seis roles (los nuevos solo si fase29 está aplicada), tipo y número de documento con validación, filtros por perfil. |

---

## 7. Migraciones creadas y estado

| Migración | Contenido | `proysocial_test` | `proysocial_dev` | `proysocial_piloto` local | Cloud SQL |
|---|---|---|---|---|---|
| `fase29_roles_responsables.sql` | CHECK de 6 roles; `docente_responsables` (+ triggers e índices); trigger de cambio de rol; `auditoria_eventos` (solo inserción) | **Aplicada** (desde cero, dos veces; re-ejecución idempotente verificada) | **No** | No (34 migraciones, sin cambios) | **No** |
| `fase30_documento_identidad.sql` | `tipo_documento`, `numero_documento` (VARCHAR), CHECK de formato, único `(tipo, número)` | **Aplicada** | **No** | No | **No** |

Ambas son aditivas, transaccionales e idempotentes, con bloque de reversión comentado. Sin la variable de compuerta, `migrate.js` las deja «Pendiente (NO aplicada)» y el despliegue no las ejecuta. Las pruebas encontraron y se corrigió un defecto real en fase30 (un CHECK que evalúa a NULL se acepta en PostgreSQL: «tipo sin número» pasaba).

---

## 8. Indicadores nuevos y fórmulas

Definiciones oficiales reutilizadas (`calcularMetricas` / `clasificarItem`), sin fórmulas nuevas:

| Término | Definición |
|---|---|
| Reportado | Estado enviado o aprobado. |
| Aprobado | Solo aprobado (enviar **no** es aprobar). |
| Esperado / exigible | Fecha límite ≤ corte (hoy, Bogotá). |
| Vencido | Condición, no estado: fecha límite < hoy y el docente debe una acción (sin iniciar, borrador u observado). Un futuro nunca es vencido. |
| Pendiente | Requiere acción del docente y **aún no vence**. |

**Avance acumulado (R4)** — denominador = total de la matriz del semestre de la población filtrada (el mismo de `pct_aprobado`):

- Corte de la semana *w* = su último día; la semana en curso se corta **hoy**; semestre cerrado → última semana; semestre futuro → sin corte.
- **Avance real acumulado** = aprobados con fecha de aprobación (`aprobado_en`, o `revisado_en` en filas antiguas) ≤ corte ÷ total.
- **Avance esperado acumulado** = entregables con fecha límite ≤ corte ÷ total.
- **Brecha** = real − esperado (pp). Al corte de hoy coincide exactamente con `pct_aprobado`, `pct_esperado` y `brecha_pct` de las tarjetas oficiales (probado).
- **Programados a la fecha** = semanas 1 a la de corte, repartidos **sin duplicados** por estado actual: aprobados + en revisión + pendientes + vencidos = programados.
- **Tendencia** = brecha de la semana de corte − brecha de la anterior (mejora / se mantiene / se retrasa).
- Sin entregables → porcentajes `null` («sin entregables programados»), nunca 0 % artificial. Semanas futuras: real `null`, esperado proyectado.
- Un aprobado sin marca de tiempo (fila antigua) cuenta como aprobado desde siempre, igual que `por_semana`. Las métricas existentes no se modificaron.

**Resumen por responsable (R5)**: por cada analista (y gestor) + fila «Sin analista»; cada docente tiene a lo sumo uno vigente por tipo, así que las filas **suman** la población y sus programados (probado contra SQL independiente).

Nota de redondeo: la brecha se calcula sobre porcentajes ya redondeados a un decimal (p. ej. 13,3 − 46,7 = −33,4 pp, frente a −33,33 exacto). Es la misma regla que ya usaba `brecha_pct`; se mantuvo para que ambas cifras coincidan.

---

## 9. Pruebas ejecutadas (todas en local)

| Suite | Base | Resultado |
|---|---|---|
| Unitarias `npm test` (incluye `avanceAcumulado.test.js` y `permisos.test.js`, nuevas; +1 en la revisión: sin permisos de documento en demo) | — | **86/86** |
| `npm run test:integration:protegidos` (13 archivos; 3 nuevos) | `proysocial_test` | **150/150** |
| `avance-acumulado` (nueva): R1 y R4 contra SQL independiente, semestre cerrado, vacíos, portal docente | `proysocial_test` | 5/5 |
| `roles-responsables` (nueva): migración, permisos por rol, manipulación de ids/filtros/semestre, reasignación, concurrencia (12 en paralelo), auditoría, filtros y resumen | `proysocial_test` | 8/8 |
| `documento-identidad` (nueva): validación, ceros iniciales, unicidad, auditoría sin número, exposición por perfil, logs | `proysocial_test` | 5/5 |
| `esquema-pendiente` (+ prueba 5): código nuevo sin fase29/30 | base desechable | 5/5 |
| `demo`, `demo-publico` | `proysocial_piloto` local (34 migraciones) | **20/20**; base sin cambios (34 migraciones, 5 usuarios) |
| E2E `roles-ui` (nueva): coordinación, gestor, analista, pasante, admin técnico y docente; menús, alcance, filtros en URL y recarga, asignación por interfaz con motivo, documento, estados vacíos, responsive 1280/820/390 | `proysocial_test` | **54/54** (capturas en `e2e/salida/roles-ui/`) |
| E2E `seguimiento-ui` (regresión) | `proysocial_test` | 49/50 en la primera ejecución (desbordamiento a 1280 px, corregido); **la repetición no arrancó por memoria** (§0.1) |
| E2E `piloto-ui` (regresión) | `proysocial_test` | **Sin resultado**: interrumpida por memoria y no repetida (§0.1) |
| Revisión de cierre: 6 suites de integración en serie con control de memoria | `proysocial_test` | **57/57** (§0.2) |
| `tsc --noEmit`, `vite build` | — | Sin errores |

Pruebas existentes ajustadas: `historicos.integration.test.js` (prueba 13) activaba S1 solo implícitamente; ahora lo activa con el helper existente `conSemestreActivo` para conservar su intención (el aprobado sigue intacto) y además comprueba el nuevo comportamiento R1. `helpers/purgar-asignaciones.js` también retira las filas de fase29 de los fixtures.

**No ejecutadas ni modificadas** (decisión previa): las E2E con SQL pospuestas `administracion.mjs`, `historicos.mjs` e `importador.mjs`. Tampoco las suites que usan `proysocial_dev`, para no escribir en esa base.

---

## 10. Riesgos pendientes

| # | Riesgo | Mitigación / estado |
|---|---|---|
| R-1 | **En `proysocial_dev` y en el piloto local el semestre activo es 2027B y los 3 docentes con grupo lo tienen en 2026B** (el cuarto no tiene grupo). Si se despliega R1 tal cual, **los cuatro docentes sintéticos de la demo pública verán su portal vacío** (con el mensaje explicativo). | No desplegar R1 en el piloto sin resolver antes la asignación al semestre vigente (§13) o decidir D12/D13. |
| R-2 | E2E de cierre no ejecutadas por memoria; el ajuste de la columna «Grupo · analista» no está verificado por interfaz. | Liberar memoria y correr las tres suites en serie (§0.1). |
| R-3 | `proysocial_dev` y el piloto local tienen **34 migraciones (sin fase28)**: la transición de semestre responde 503 ahí hasta aplicar fase28. | Aplicar fase28 con su procedimiento (`docs/BACKEND_BLOQUE3B_FASE_B.md` §9) antes de reasignar. |
| R-4 | Activar C y D requiere fase29/30 y aprobar la matriz. Mientras tanto coordinación sigue usando la cuenta `admin`. | Compuerta activa; sin aprobación no se aplican. |
| R-5 | Las semanas de iniciativas que empiezan antes del semestre no aparecen en el portal docente. | Misma regla de atribución que las métricas; revisar fechas al crear iniciativas. |
| R-6 | Las notificaciones solo llegan al administrador técnico. | Propuesta en §14; no implementada. |
| R-7 | Coordinación no aprueba entregables (regla restrictiva). Si hoy coordinación aprueba con la cuenta `admin`, debe seguir así hasta D3. | Decisión D3. |
| R-8 | Lista de tipos de documento y longitudes sin validación institucional. | Decisión D9. |
| R-9 | Si se aplicara fase30 en la base del piloto y se registraran documentos, el administrador sintético podría verlos fuera de una sesión demo. | En sesiones demo ya no se conceden permisos de documento (§0.2). Recomendación: no registrar documentos en el piloto. |

---

## 11. Matriz final de decisiones que debes validar

| # | Decisión | Comportamiento provisional (el más restrictivo) | Quién decide |
|---|---|---|---|
| D1 | Aplicar fase29 (roles y responsables) en `proysocial_dev` y luego en Cloud SQL | No aplicada | Tú |
| D2 | Aplicar fase30 (documento) | No aplicada | Tú + protección de datos |
| D3 | ¿Quién aprueba u observa entregables? ¿Gestor y analista revisan? | Solo decide el administrador técnico; coordinación, gestor y analista consultan; el pasante no accede a revisión | Proyección Social |
| D4 | Un analista principal por docente y semestre; gestor y pasante opcionales | Implementada | Proyección Social |
| D5 | ¿El gestor ve a los docentes de «sus» analistas? | No: solo los docentes en los que él es gestor | Proyección Social |
| D6 | Alcance del pasante | Seguimiento de sus docentes asignados; sin revisión, responsables ni documento | Proyección Social |
| D7 | Notificaciones por responsable | Solo el administrador técnico; propuesta en §14 | Proyección Social |
| D8 | Visibilidad del documento | Completo: admin y coordinación · enmascarado: gestor y analista · nada: pasante, docente y modo demo. El docente no ve el suyo | Protección de datos |
| D9 | Tipos (CC, CE, TI, PA, PPT, PEP), longitudes y unicidad por (tipo, número) | Implementado | Registro / protección de datos |
| D10 | ¿Gestor y analista consultan semestres anteriores? | No, solo el activo | Proyección Social |
| D11 | Exportaciones | No existen; la regla queda declarada | Proyección Social |
| D12 | Docentes con grupo de un semestre anterior: ¿solo transición explícita (§13) o además una vista de solo lectura del último semestre? | Solo mensaje e Historial anterior; sin reasignaciones automáticas | Tú + Proyección Social |
| D13 | Orden de despliegue de R1 en el piloto: ¿antes o después de asignar los docentes a 2027B? | No desplegado | Tú |
| D14 | ¿Coordinación usa una cuenta `coordinacion` separada del administrador técnico? | Sin cambios en usuarios reales | Tú |

---

## 12. Preparación para el despliegue posterior (no ejecutado)

1. Revisar y aprobar §4 y §11; hacer commit de esta rama.
2. **Etapa B** no requiere migración: puede desplegarse sola (el despliegue normal dejará fase29/30 «Pendientes»; el sistema funciona como hoy más R1 y R4).
3. Para C y D en `proysocial_dev`: respaldo (`pg_dump -Fc`), detener el backend, `PROYSOCIAL_APLICAR_FASE29=1 PROYSOCIAL_APLICAR_FASE30=1 npm run migrate`, comprobar `schema_migrations` = 37 y las tablas nuevas, arrancar el backend, crear los usuarios de coordinación/analistas desde Administración y asignar responsables. Reversión: bloques comentados al final de cada migración (solo si no hay datos).
4. Cloud SQL (piloto o producción): mismo orden recomendado que fase28 — desplegar el código (lo nuevo responde 503 sin la migración) y después ejecutar el job de migración con las variables de compuerta.
5. Modo demostración: no requiere cambios. Los cinco perfiles sintéticos conservan sus roles (no se convirtieron en coordinadores ni analistas); el acceso público se apaga solo si aparece cualquier otro usuario, así que **no** crear perfiles nuevos en `proysocial_piloto` sin revisar esa regla. Las sesiones demo siguen siendo de solo lectura (incluidas las asignaciones de responsables).
6. Antes de cualquier despliegue: cerrar las tres E2E en serie (§0.1), `npm run test:integration:protegidos` y resolver R-1 (§13).

**Nada de esta sección se ha ejecutado. No continuar hacia despliegue ni hacia la activación de migraciones sin tu autorización explícita.**

---

## 13. Propuesta A · Docentes vinculados a semestres anteriores (no implementada; sin reasignaciones automáticas)

**Cuántos casos hay** (consulta de solo lectura en transacción `READ ONLY`, 2 dic 2026; no se escribió nada):

| Base | Semestre activo | Docentes activos | En el semestre activo | Con grupo de otro semestre | De ellos con reportes | Sin grupo | Grupos del semestre activo |
|---|---|---|---|---|---|---|---|
| `proysocial_dev` | 2027B | 4 | **0** | 3 (todos en 2026B) | 2 | 1 | 15 |
| `proysocial_piloto` (local) | 2027B | 4 | **0** | 3 (todos en 2026B) | 2 | 1 | 15 |

En general esta situación aparece **cada vez que se activa un semestre**: todos los docentes conservan el grupo del semestre anterior hasta que alguien los asigna. No es un caso aislado, sino el estado normal tras cada cambio de periodo.

**Propuesta, reutilizando lo que ya existe y sin alterar la historia:**

1. **Diagnóstico de solo lectura**, «Docentes fuera del semestre activo»: docentes activos cuyo grupo no pertenece al semestre activo (o sin grupo), con su semestre y grupo actuales, si tienen reportes y un **grupo sugerido** del semestre activo (mismo nombre base y tipo de docente). La sugerencia solo se muestra; nunca se aplica sola.
2. **Confirmación explícita** de coordinación o administración, con motivo, mediante el procedimiento existente `transicionarSemestre` (`POST /admin/semestres/:codigo/asignaciones`, regla B1 de fase28). Solo asigna grupos del semestre **activo**, en una transacción. Cierra la vigencia anterior y abre la nueva en `docente_grupo_matriz`, registra el cambio en `docente_grupo_matriz_cambios` y actualiza el espejo.
3. **Qué no cambia:** reportes, evidencias y aprobaciones del semestre anterior siguen atribuidos a ese semestre (plantilla → grupo → semestre). Siguen visibles en Seguimiento con el selector de semestre y en el Historial del docente («Ver semestres anteriores»). No se reescriben fechas ni se mueven reportes.
4. **Responsables (fase29):** como la relación docente → analista es por semestre, se propone una acción explícita con motivo, «copiar los responsables del semestre anterior». Crea filas nuevas en el semestre activo y deja intactas las anteriores.
5. **Precondiciones:** fase28 aplicada (hoy falta en `proysocial_dev` y en el piloto local, R-3) y el semestre activo correcto.
6. **Orden recomendado para el piloto:** asignar los docentes sintéticos a grupos de 2027B (o decidir D12) **antes** de desplegar R1 (R-1).

Alternativa a decidir (D12): mientras un docente no tenga grupo del semestre activo, mostrarle en solo lectura su último semestre, rotulado como «Semestre anterior · finalizado». Es menos restrictiva que lo pedido en R1 y por eso no se implementó.

---

## 14. Propuesta B · Notificaciones por responsable (no implementada)

**Cómo funciona hoy:** las notificaciones del administrador **se calculan al consultarlas** (nuevos envíos por revisar, docentes sin actividad); no se insertan filas por destinatario. Lo leído se guarda por usuario en `notificacion_lecturas (usuario_id, clave)`. Los correos (fase21) se encolan por destinatario.

| Perfil | Avisos propuestos | Alcance |
|---|---|---|
| Administrador técnico | Los actuales | Global |
| Coordinación | Docentes sin analista, responsables inactivos con docentes, vencidos por analista y, si D3 lo aprueba, nuevos envíos | Global |
| Analista | Envíos y reenvíos de sus docentes, observados sin corregir, vencidos, docentes sin actividad | Docentes con asignación vigente a él en el semestre activo |
| Gestor | Resumen semanal de sus docentes: vencidos, sin actividad, brecha negativa | Sus docentes |
| Pasante | Ninguno (D6) | — |

**Reglas para no duplicar ni exponer información ajena:**

1. **El mismo motor calculado, filtrado con `cargarAlcance`** (la función que ya limita las pantallas): un analista no puede recibir un evento de un docente ajeno porque el evento se calcula solo sobre sus docentes.
2. **Una clave estable por evento y destinatario** (`tipo:entregable_id:estado` o `tipo:docente_id:semana`) en la tabla existente `notificacion_lecturas`: cada persona registra su propia lectura y un evento no se repite para el mismo usuario.
3. **Un aviso por tipo de responsable:** cada docente tiene como máximo un analista vigente (índice de fase29), así que un envío genera un único aviso de analista. Tras una reasignación, el analista anterior deja de recibirlos desde el momento del cambio.
4. **Correo**, si se habilita: resumen diario por destinatario, deduplicado por clave en `notificacion_correos`. Nunca incluye el documento de identidad; solo el nombre del docente, el entregable y un enlace a una pantalla que vuelve a validar permisos.
5. **Sin permisos implícitos:** cada aviso enlaza a pantallas protegidas por la guardia. Si D3 no aprueba la revisión para coordinación o analistas, el aviso dice «consultar», no «revisar».

**Dependencias:** fase29 aplicada y aprobación de D3, D6 y D7. Trabajo estimado: un servicio de notificaciones por alcance, un permiso nuevo `notificaciones.responsable`, la campana del B2Shell según ese permiso y pruebas de alcance y deduplicación.

---

## 15. Entorno local de revisión con nueve perfiles (tercera revisión)

### 15.1 Por qué no aparecían los usuarios locales

El selector «Acceso de desarrollo» del login solo aparece si el backend responde `GET /auth/dev/usuarios`, y esa ruta solo se monta cuando el backend corre con `PGDATABASE=proysocial_dev`, `DEV_LOGIN_ENABLED=true` y una lista de correos (`npm run dev:local`). Había dos obstáculos:

1. **Las funciones nuevas viven en `proysocial_test`** (única base con fase28–30), pero el acceso de desarrollo **rechazaba explícitamente** esa base por diseño (prueba `devLogin.test.js`).
2. **`proysocial_test` no tenía esos usuarios**: es una base de pruebas que se crea desde cero, y cada suite crea y borra sus propios datos `TST_*`. Los cinco usuarios del piloto existen en `proysocial_dev` y en el piloto, no en la base de pruebas.

Además, el frontend apunta siempre a `http://localhost:4000`, donde corre el backend de desarrollo habitual contra `proysocial_dev`.

### 15.2 Solución (sin tocar `.env`, Cloud Run, OAuth ni la demo pública)

| Pieza | Qué hace |
|---|---|
| `backend/src/config/devLogin.js` | El acceso de desarrollo admite `proysocial_test` **solo** con la variable adicional `DEV_LOGIN_TEST_DB=true`; sin ella sigue rechazada. Las demás condiciones no cambian: localhost, sin `DATABASE_URL` ni Cloud, `NODE_ENV` distinto de `production` y lista cerrada de correos `@proysocial.local`. `devAuth` comprueba además que la base **real** conectada sea la permitida. |
| `backend/scripts/dev-test.js` → `npm run dev:test` (en `backend/`) | Backend en **:4001** contra `proysocial_test`. Toma de `backend/.env` solo las credenciales locales de PostgreSQL y de `backend/.env.test` el `JWT_SECRET` local; no modifica ningún archivo. Deja la demo y el correo apagados. Antes de arrancar verifica la base, fase28–30 y los nueve perfiles. |
| `backend/src/index.js` | Con `PROYSOCIAL_DEV_TEST=1`, **se niega a arrancar** si la base real no es `proysocial_test` (probado contra la base del piloto: código de salida 1). `/health` muestra el nombre de la base solo con el acceso de desarrollo activo; nunca host, usuario ni credenciales. |
| `npm run dev:test` (en la raíz) + `vite.config.ts` | Vite en **:5174** en modo `devtest`. En ese modo, `vite.config.ts` fija `VITE_API_URL=http://localhost:4001` si no se definió otra; no hay archivo `.env` adicional. Verificado: con `--mode devtest` el cliente apunta a :4001; sin modo, a :4000; la compilación pública no contiene :4001. Convive con tu entorno habitual (:4000 y :5173) sin detenerlo. |
| `backend/scripts/seed-dev-test.js` → `npm run seed:dev-test` | Seed **idempotente** y exclusivo de `proysocial_test` (§15.4). Rechaza cualquier otra base, conexión remota o entorno Cloud. |
| Login (`Login.tsx`, `login-b2.css`) | Nueve tarjetas en dos grupos («Equipo administrativo» y «Docentes»), con la etiqueta real del rol y lista desplazable. Se conservan el logo, el panel violeta, la animación, la tipografía y el estilo de tarjeta. |
| B2Shell | En compilaciones de desarrollo, con sesión abierta desde el selector, el menú de cuenta ofrece **«Cambiar de perfil de prueba»** desde cualquier módulo. Verificado: la compilación pública no contiene el selector ni el atajo (0 coincidencias en `dist/`). |

### 15.3 Perfiles (identidades sintéticas, correos `@proysocial.local`)

| # | Nombre | Correo | Rol técnico | Recorrido de prueba |
|---|---|---|---|---|
| 1 | Admin Sistema | admin@proysocial.local | `admin` | Los seis módulos, incluida Administración: usuarios con seis roles y documento |
| 2 | Coordinación Prueba | coordinacion@proysocial.local | `coordinacion` | Panel; Seguimiento (avance acumulado, filtros por analista y gestor, resúmenes); Responsables (asignar y reasignar con motivo, historial); Revisión de solo consulta; Indicadores |
| 3 | Gestor Prueba | gestor@proysocial.local | `gestor` | Andrés, Laura y Jorge (de dos analistas distintos) y sus iniciativas; documento enmascarado; no ve a otros docentes |
| 4 | Analista Prueba | analista@proysocial.local | `analista` | Andrés y Carlos: pendientes, vencidos, avance acumulado, bandeja de solo consulta; Laura por URL → 404 |
| 5 | **Auxiliar Prueba** | auxiliar@proysocial.local | **`pasante`** | Solo Carlos en Seguimiento; sin revisión, responsables ni documento |
| 6 | Andrés Torres | andres.torres@proysocial.local | `docente` | Semestre vigente 2026B; historial de 2026A con «Ver semestres anteriores» |
| 7 | Carlos Mendoza | carlos.mendoza@proysocial.local | `docente` | Docente atrasado: observado y vencidos |
| 8 | Laura Gómez | laura.gomez@proysocial.local | `docente` | Observado, borrador vencido y en revisión |
| 9 | María Rodríguez | maria.rodriguez@proysocial.local | `docente` | Docente al día (8 aprobados) |

**Auxiliar:** no se creó un quinto rol técnico. La matriz vigente contempla cuatro roles nuevos; «Auxiliar Prueba» es una **identidad** con el rol `pasante` y exactamente sus mismos permisos (3: seguimiento, docentes e iniciativas de su alcance). La equivalencia auxiliar = pasante es **provisional** y requiere definición institucional (D15).

Hay tres usuarios de apoyo que **no** aparecen en el selector y sirven para demostrar aislamiento e historial:

- `analista2@proysocial.local` (Analista Secundario): tiene a Laura, María y Jorge.
- `jorge.perez@proysocial.local`: docente reasignado entre analistas.
- `sofia.ramirez@proysocial.local`: docente que permanece en 2026A y recibe el mensaje de R1.

### 15.4 Datos sintéticos (solo `proysocial_test`)

- **Configuración académica de prueba:** semestre sintético **2026B** (28 sep 2026 – 17 ene 2027, 16 semanas; hoy cae en la semana 10), activo en `proysocial_test`. 2026A (semilla de fase13) se conserva como semestre anterior. Mientras corre una suite, su fixture activa de forma temporal su propio semestre y al terminar restaura 2026B.
- **Escuelas y programas:** «DEMO Escuela de Ciencias Sociales» (Trabajo Social, Derecho) y «DEMO Escuela de Ingeniería» (Ingeniería Ambiental).
- **Grupos:**
  - «DEMO Grupo Proyección A · 2026B»: Andrés y Carlos.
  - «DEMO Grupo Proyección B · 2026B»: Laura, María y Jorge.
  - «DEMO Grupo Proyección · 2026A»: historial de Andrés y Sofía.
  - Cada grupo de 2026B tiene 12 plantillas, de la semana 1 a la 14.
- **Iniciativas:** 13, entre proyectos y actividades por docente; una tiene colaborador, dos son de 2026A y hay un convenio finalizado.
- **Entregables de 2026B:** 60 programados. 25 aprobados, 9 en revisión, 2 observados, 2 borradores y 22 sin iniciar, de los cuales 12 están vencidos. A la semana 10: avance real 41,7 %, esperado 75 %, brecha −33,3 pp.
- **Historial académico real:** Andrés pasó de 2026A a 2026B con `transicionarSemestre`, que deja una fila cerrada y otra vigente en `docente_grupo_matriz` y registra el evento.
- **Responsables de 2026B**, asignados por Coordinación Prueba con motivo y auditoría:
  - Analista Prueba: Andrés y Carlos.
  - Analista Secundario: Laura, María y Jorge.
  - Gestor Prueba: Andrés, Laura y Jorge.
  - Auxiliar (pasante): Carlos.
  - Jorge tiene una **reasignación** de Analista Prueba a Analista Secundario, con el motivo «Redistribución de carga entre analistas». Sofía queda sin analista.
- **Documentos ficticios:** Andrés CC 0099900101 · Carlos CC 0099900102 · Laura CE TSTCE0103 · María PA TSTPA0104 · Jorge CC 0099900105 · Sofía PPT TSTPPT0106. Los perfiles administrativos no tienen documento.
- **Fechas:** los envíos y revisiones se crearon con los servicios reales y después se ajustaron a la semana de cada entregable, para que la evolución acumulada sea realista.
- **Idempotencia:** una segunda ejecución del seed no creó nada (mismos conteos en todas las tablas).

### 15.5 Comandos (PowerShell)

Una sola vez (o cuando quieras reponer los datos; no duplica nada):

```powershell
cd C:\app_Proyec_social\backend
npm run seed:dev-test
```

Cada vez que quieras revisar, abre dos ventanas de PowerShell:

```powershell
# Ventana 1 — backend de revisión (puerto 4001, base proysocial_test)
cd C:\app_Proyec_social\backend
npm run dev:test

# Ventana 2 — frontend de revisión (puerto 5174)
cd C:\app_Proyec_social
npm run dev:test
```

Abre `http://localhost:5174` y elige un perfil en «Acceso de desarrollo». Para cambiar de perfil: menú de cuenta → «Cambiar de perfil de prueba».

Para comprobar a qué base está conectado el backend (sin mostrar credenciales):

```powershell
Invoke-RestMethod http://localhost:4001/health | Select-Object -ExpandProperty entorno
# base: proysocial_test · acceso: desarrollo-local
```

Tu entorno habitual (`npm run dev:local` en :4000 con `proysocial_dev` y `npm run dev` en :5173) no cambia y puede seguir abierto al mismo tiempo. **No ejecutes las suites de pruebas mientras revisas a mano:** los fixtures cambian por momentos el semestre activo de `proysocial_test`.

### 15.6 Pruebas de esta revisión

| Prueba | Resultado |
|---|---|
| Recursos antes de las E2E | Al principio había entre 1 345 y 1 482 MB libres y no se inició nada. Tras una espera acotada se alcanzaron 2,5–3,1 GB y las suites se ejecutaron en serie, con el ejecutor oficial y un solo Chrome. No se cerró ningún proceso tuyo: tu `powershell` (PID 24080, ≈4–5 GB), tu backend en :4000 y tu Vite en :5173 siguieron abiertos. |
| E2E `seguimiento-ui` | **50/50**, incluido el control de desborde a 1440, 1280, 820 y 390 px: la columna «Grupo · analista» queda verificada |
| E2E `roles-ui` | **54/54**, con el conjunto demo presente |
| E2E `piloto-ui` | **73/73** |
| E2E nueva `capturas-dev-test` | **17/17**: nueve tarjetas en orden y en dos grupos, sin documento y sin desborde a 1440 y 390 px. Menús correctos de coordinación, gestor, analista y auxiliar. «Cambiar de perfil de prueba» vuelve al selector desde cada uno. El auxiliar no accede a Responsables. Sin excepciones de JavaScript. |
| Verificación por API del entorno `dev:test` | **37/37**: nueve inicios de sesión, base informada y demo no montada; alcance por perfil y manipulación de URL rechazada (404/403); filtro por analista; acumulado igual a las tarjetas oficiales; resumen sin doble conteo; documento completo, enmascarado o ausente según el perfil; ningún perfil nuevo aprueba entregables; historial de 2026A de Andrés |
| Unitarias | **87/87** (+1: `proysocial_test` solo se admite con `DEV_LOGIN_TEST_DB=true`) |
| Integración con el conjunto demo presente | `historicos` 20/20 · `historicos11` 16/16 · `historicos12` 16/16 · `asignacion-docente-servicio` 18/18 · `asignacion-grupo-concurrencia` 9/9 · `esquema-pendiente` 5/5 · `piloto-recorrido` 9/9 · `seguimiento-operativo` 10/10 · `avance-acumulado` 5/5 · `roles-responsables` 8/8 · `documento-identidad` 5/5 |
| Integración **incompatible con el conjunto demo** | `metricas-semestre` 10/16 e `historial-asignaciones` 10/14 (ver 15.7). Ambas pasaban completas (16/16 y 14/14) antes de sembrar. |
| Demostración pública (`proysocial_piloto` local) | `demo` 9/9 · `demo-publico` 11/11; la base sigue con 34 migraciones y sus cinco perfiles |
| `tsc --noEmit` · `vite build` | Sin errores |
| Bases ajenas | `proysocial_dev` y `proysocial_piloto`: 34 migraciones, 5 usuarios y sin tablas de fase29 (consulta `READ ONLY`). Cloud SQL y `app_proyecion` no se usaron. |

Ajustes en pruebas existentes para convivir con el conjunto persistente:

- Las comprobaciones «sin residuos» de 8 suites ahora excluyen solo las filas de docentes `@proysocial.local`: `asignacion-docente-servicio`, `asignacion-grupo-concurrencia`, `historial-asignaciones`, `piloto-recorrido`, `seguimiento-operativo`, `piloto-ui`, `seguimiento-ui` y `roles-ui`.
- `historicos` (prueba 11) desactiva temporalmente el administrador sembrado y lo reactiva al terminar.
- Las E2E pospuestas (`administracion`, `historicos.mjs`, `importador`) no se tocaron.

### 15.7 Pendiente: dos suites requieren `proysocial_test` sin el conjunto demo

- **`historial-asignaciones` 11–14** prueba el *backfill* inicial de fase28, que por diseño solo se ejecuta con el historial vacío. El conjunto demo ya creó historial real, así que la función responde «omitido».
- **`metricas-semestre`:** el semestre demo 2026B contiene la fecha de hoy y se solapa con los semestres ficticios de la prueba. La regla oficial no atribuye por fecha cuando dos semestres se solapan, así que un entregable de la prueba deja de contarse.

Ninguna de las dos es un defecto de la aplicación. No se borró ni alteró nada para forzarlas (D16).

### 15.8 Decisiones adicionales

| # | Decisión | Estado provisional |
|---|---|---|
| D15 | ¿«Auxiliar» equivale a «pasante» o es un rol propio con otros permisos? | Identidad de prueba con rol `pasante`, sin permisos adicionales |
| D16 | ¿Cómo ejecutar completas `metricas-semestre` e `historial-asignaciones`? (a) Una segunda base de pruebas desechable solo para ellas. (b) Retirar y volver a sembrar el conjunto demo antes y después de esas dos suites. | No se ejecutan con el conjunto demo; no se borró nada |

Los roles nuevos **no** están activos en producción ni en `proysocial_dev`. fase29 y fase30 siguen siendo cambios exclusivos de `proysocial_test`. Siguen pendientes de aprobación institucional D1–D14 (§11), D15 y D16.

---

## 16. Cierre técnico previo al commit (cuarta revisión)

### 16.1 Suites de integración en una base temporal aislada (opción A de D16)

**Resultado definitivo:** `metricas-semestre` **16/16** e `historial-asignaciones` **14/14**, 0 omitidas, en una base temporal. No se cambiaron expectativas de prueba ni lógica funcional.

| Suite | Dependencia que el conjunto demo rompía | Por qué ahora pasa por la razón correcta |
|---|---|---|
| `historial-asignaciones` (11–14) | El *backfill* inicial de fase28 solo corre con `docente_grupo_matriz_cambios` vacío | La base temporal parte de un historial vacío: el backfill se ejecuta y se verifica fila a fila contra SQL independiente |
| `metricas-semestre` | Ningún otro semestre puede solaparse con las fechas de la prueba (la atribución por fecha es ambigua si hay dos) | La base temporal no contiene el semestre demo 2026B: la atribución por fecha se ejecuta en su caso real y su caso de solapamiento |

**Método de aislamiento** (`npm run test:integration:aislada`, script `backend/scripts/test-aislado.js`):

1. Solo PostgreSQL local; rechaza `DATABASE_URL`, Cloud SQL y `K_SERVICE`.
2. Crea `proysocial_itest_<AAAAMMDDhhmmss>_<pid>`, un nombre validado con un patrón exacto.
3. Escribe una **marca** aleatoria en la tabla `_prueba_aislada` y aplica todas las migraciones del repositorio (fase28–30 incluidas) **solo en esa base**.
4. Ejecuta las suites en serie (`--test-concurrency=1`) con `PROYSOCIAL_TEST_AISLADA=1`.
5. **Antes de eliminarla verifica** que el nombre cumple el patrón, que es el creado en esa misma ejecución, que `current_database()` coincide y que la marca es idéntica. Si algo no coincide, **no la elimina** y lo informa. `--conservar` la deja para depurar.

Las suites y los helpers (`purgar-asignaciones`, `alinear-historial`) aceptan esa base solo mediante `helpers/base-pruebas.js`: `proysocial_test` siempre, y `proysocial_itest_*` solo con `PROYSOCIAL_TEST_AISLADA=1` y el patrón exacto (prueba unitaria `basePruebas.test.js`). Resultado de la ejecución: base `proysocial_itest_20261202165532_52364` creada, 37 migraciones, 30/30, verificada por su marca y eliminada; 0 bases `proysocial_itest_*` residuales. `proysocial_test` no se tocó.

Scripts de `backend/package.json`:

- `test:integration:protegidos`: 11 archivos sobre `proysocial_test`, compatibles con el conjunto demo.
- `test:integration:aislada`: las 2 suites que necesitan una base sin datos previos, en la base temporal.
- `test:integration:todo`: ejecuta ambas.

### 16.2 Resultados finales de validación

| Prueba | Resultado |
|---|---|
| Unitarias | **88/88** |
| Integración protegida en `proysocial_test` (con el conjunto demo) | **121/121**, 0 omitidas |
| Integración aislada (base temporal) | **30/30**, 0 omitidas |
| Total integración | **151/151** |
| Nueve perfiles por API (contra tu backend `dev:test` en :4001) | **37/37** |
| E2E `seguimiento-ui` · `roles-ui` · `piloto-ui` · `capturas-dev-test` | 50/50 · 54/54 · 73/73 · 17/17. Vigentes: ningún archivo de `src/` cambió después; el único cambio de frontend posterior (`vite.config.ts`, solo en modo `devtest`) se verificó sin navegador |
| Demostración pública (base local del piloto) | 20/20; 34 migraciones y cinco perfiles sin cambios |
| `tsc --noEmit` · `vite build` · `git diff --check` | Sin errores |
| Bases ajenas | `proysocial_dev` y `proysocial_piloto`: 34 migraciones, 5 usuarios, sin tablas de fase29 (`READ ONLY`). Cloud SQL no se usó |
| Conjunto demo en `proysocial_test` | Intacto: 12 usuarios `@proysocial.local`, 9 responsables vigentes, 2026B activo, 37 migraciones |

### 16.3 Auditoría visual

Revisadas las capturas vigentes de Seguimiento (coordinación, gestor, analista y pasante), Responsables, avance acumulado, detalle del docente e inicio de sesión, a 1440 y 390 px:

- Sin desbordamientos; las E2E comprueban además 1280 y 820 px.
- Columna «Grupo · analista» correcta.
- Patrón geométrico, paleta violeta, tarjetas y tablas B2 intactos.
- Navegación superior en escritorio y barra inferior en móvil correctas.

Detalle **preexistente** (no introducido por estos cambios; no se corrigió para no invalidar la evidencia): el contador de la barra dice «1 docentes» en singular.

### 16.4 Estado de los nueve perfiles y de las seis mejoras

| Perfil | Estado en `dev:test` |
|---|---|
| Admin Sistema · Coordinación Prueba · Gestor Prueba · Analista Prueba | Funcionan: un clic, menús y alcance correctos, cambio de perfil |
| Auxiliar Prueba (rol `pasante`, equivalencia **provisional, no aprobada**) | Funciona con exactamente los permisos de pasante |
| Andrés Torres · Carlos Mendoza · Laura Gómez · María Rodríguez | Funcionan: semestre vigente 2026B; Andrés con historial de 2026A |

| Mejora | Lista para revisión funcional | Habilitada en algún entorno real |
|---|---|---|
| R1 Semestre vigente | Sí | No (ver riesgo R-1: en el piloto los docentes siguen en 2026B y el semestre activo es 2027B) |
| R2 Asignación a responsables | Sí, en `proysocial_test` | No (requiere fase29 y aprobación) |
| R3 Roles | Sí, en `proysocial_test` | No (matriz sin aprobar; nadie nuevo aprueba entregables) |
| R4 Avance acumulado | Sí | No (sin desplegar) |
| R5 Filtros por analista | Sí, en `proysocial_test` | No (requiere fase29) |
| R6 Documento de identidad | Sí, en `proysocial_test` | No (requiere fase30 y aprobación D8/D9) |

### 16.5 Migraciones

`fase29_roles_responsables.sql` y `fase30_documento_identidad.sql` están **creadas, con compuerta y no aplicadas en bases reales**: solo en `proysocial_test` y en bases temporales `proysocial_itest_*` ya eliminadas. Sin `PROYSOCIAL_APLICAR_FASE29/30=1`, `migrate.js` las deja «Pendientes»; el despliegue normal no las aplica.

### 16.6 Decisiones institucionales pendientes

D1–D14 (§11), D15 (auxiliar = pasante, provisional) y D16 (resuelta técnicamente con la base temporal; queda a tu criterio adoptar `test:integration:todo` como verificación previa estándar). Ninguna está aprobada.

### 16.7 Riesgos previos al despliegue

- **R-1:** en el piloto y en `proysocial_dev` el semestre activo es 2027B, pero los docentes siguen en 2026B. Desplegar R1 sin asignarlos (§13) dejaría vacíos sus portales.
- **R-3:** falta fase28 en `proysocial_dev` y en el piloto local, necesaria para la transición de semestre.
- **R-4:** fase29/30 y la matriz de permisos siguen pendientes de aprobación.
- **Cambio de alcance del acceso de desarrollo:** ahora admite `proysocial_test` con `DEV_LOGIN_TEST_DB=true`. No aplica en producción (`NODE_ENV=production`, `K_SERVICE` o `DATABASE_URL` lo bloquean), pero conviene revisarlo como cambio de seguridad.
- **Comportamiento compartido:** las suites de integración y E2E cambian por momentos el semestre activo de `proysocial_test`; no las ejecutes mientras revisas manualmente en `dev:test`.

### 16.8 Archivos para el commit

**Incluir** (todo es parte de las seis mejoras, de sus pruebas o del entorno de revisión pedido):

- Backend, funcionalidad: `src/services/{permisos,responsablesService,usuariosService}.js` (nuevos), `src/routes/responsables.js` (nuevo), `src/routes/{admin,auth,devAuth,docente}.js`, `src/services/{matrizService,seguimientoService}.js`, `src/middleware/auth.js`, `src/index.js`, `src/config/devLogin.js`.
- Migraciones: `migrations/fase29_roles_responsables.sql`, `migrations/fase30_documento_identidad.sql` (nuevas), `scripts/migrate.js` (compuertas), `scripts/test-db-setup.js`.
- Scripts de desarrollo y pruebas: `scripts/dev-test.js`, `scripts/seed-dev-test.js`, `scripts/test-aislado.js` (nuevos), `backend/package.json`.
- Pruebas: `test/{avanceAcumulado,permisos,basePruebas}.test.js`, `test/integration/{avance-acumulado,roles-responsables,documento-identidad}.integration.test.js`, `test/integration/helpers/base-pruebas.js` (nuevos); ajustes en `test/devLogin.test.js`, `esquema-pendiente`, `historicos`, `historial-asignaciones`, `metricas-semestre`, `asignacion-docente-servicio`, `asignacion-grupo-concurrencia`, `piloto-recorrido`, `seguimiento-operativo` y los helpers `purgar-asignaciones` y `alinear-historial`.
- E2E: `e2e/suites/roles-ui.mjs` y `e2e/suites/capturas-dev-test.mjs` (nuevas); ajustes en `piloto-ui.mjs` y `seguimiento-ui.mjs`.
- Frontend: `src/app/pages/Responsables.tsx`, `src/app/components/{AdminInicio,RequierePermiso}.tsx`, `src/app/lib/{periodoDocente,semestreConsulta}.ts` (nuevos) y las 20 modificaciones de `src/app/**`; `package.json` (raíz, script `dev:test`), `vite.config.ts`.
- Documentación: `docs/MEJORAS_PROYSOCIAL_OBSERVACIONES_PILOTO.md` y `docs/assets/observaciones-piloto/` (14 capturas, 3,1 MB, solo datos sintéticos y documentos ficticios).

**Excluir / no publicar:**

- `backend/.env`, `backend/.env.test`, `backend/.env.dev` y `.env`: ya los ignora git; contienen credenciales locales o secretos de prueba.
- `e2e/salida/` y `dist/`: ignorados por git.
- Nada más: no quedan archivos temporales del procedimiento sin rastrear. Los scripts auxiliares de verificación se guardaron fuera del repositorio, en la carpeta temporal de la sesión.
- El `.env.devtest` que se había creado se **eliminó**; su valor vive ahora en `vite.config.ts`, solo para el modo `devtest`.

No hay cambios fuera del alcance de las seis mejoras y del entorno de revisión solicitado. Las E2E pospuestas (`administracion.mjs`, `historicos.mjs`, `importador.mjs`) no se tocaron.
