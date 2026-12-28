# Plan de ajustes ProySocial — diciembre 2026

| | |
|---|---|
| Diagnóstico | 22-dic-2026, sobre `integracion-bloque1-main` (HEAD `5502be8`) |
| Rama de trabajo | `feat/ajustes-proysocial-diciembre-2026` (creada desde `integracion-bloque1-main` el 22-dic-2026) |
| Estado | **Fase 0 cerrada · Fase 1 en commit `3e67280` · Fase 2 en commit `f74d508` · Fase 3 en commit `fc87c09` · Fase 4A (diseño y máquina de transiciones) en commit `b7ef846` · Fase 4B (migración fase31, persistencia y flujo de preaprobación) en commit `37d725c`, flujo APAGADO por omisión · Fase 5 (calendario dinámico y aislamiento semestral) en commit `7553561` · Fase 6 (experiencia de indicadores del docente y metas del semestre) en commit `8b0d30e` · Fase 7 (reportes institucionales, seguimiento semanal y reporte individual) en commit `9d3859a` · Fases 8 y 9 APLAZADAS por dependencia de información institucional · Fase 10 siguiente fase de desarrollo (no iniciada) · Fase 11 auditoría integral y validación final** · REQ-01 implementado (con medición de convenios pendiente de ratificación); REQ-02 implementado; REQ-03 implementado (alcance por escuela pendiente de autorización); REQ-04 implementado; REQ-05 parcial; REQ-06 implementado (activación pendiente); demás REQ sin implementar |
| Alcance | Código y pruebas locales. Sin despliegue, sin GCP, sin Cloud SQL, sin bases remotas, sin datos reales |

> **Fuente de los requerimientos.** REQ-01…REQ-09 provienen del resumen de requerimientos socializados el martes 15 de diciembre de 2026, suministrado por el responsable del proyecto. **No es un acta formal firmada**: cualquier criterio marcado «por confirmar» debe ratificarse antes de implementarse.

---

## 1. Estado de Git

| Elemento | Estado |
|---|---|
| Rama activa | `feat/ajustes-proysocial-diciembre-2026`, sincronizada con `origin` en `f74d508`. Fase 1: `3e67280`. Fase 2: `f74d508`. Fase 3: `fc87c09`. Fase 4A: `b7ef846`. Fase 4B: `37d725c`. Fase 5: `7553561`. Fase 6: `8b0d30e`. Fase 7: `9d3859a` (sincronizada con `origin`; `main` sin cambios en `db7b4ac`) |
| Rama base | `integracion-bloque1-main` (`5502be8`), sincronizada con `origin` |
| Stash | `stash@{0}` propuesta QA con invitaciones (descartada el 2-dic), intacta |
| `gateway/` | **Excluida localmente** con `.git/info/exclude` (no con `.gitignore`, que es versionado). Ver 1.1 |

### 1.1 Carpeta `gateway/` (sin seguimiento, protegida)

| Archivo | Naturaleza | Credenciales |
|---|---|---|
| `proysocial_gateway_api_key_piloto.yaml` (215 líneas) | Especificación OpenAPI 2.0 de API Gateway para `/integraciones/v1` (22 operaciones) con esquema de seguridad `x-api-key` en cabecera | **Sin claves literales.** Contiene identificadores de infraestructura (dirección del backend y audiencia JWT) |
| `proysocial_pruebas_22_operaciones.ps1` (151 líneas) | Pruebas extremo a extremo de las 22 operaciones vía Gateway | **Sin claves literales.** Obtiene la API Key en memoria con `gcloud services api-keys get-key-string` (líneas 18-21). Valores por omisión: ID de proyecto GCP (línea 5) e ID del recurso de API Key (línea 6), identificadores institucionales, no secretos |
| `proysocial_pruebas_gateway.ps1` (56 líneas) | Prueba rápida del Gateway | **Sin claves literales.** Igual mecanismo (líneas 13-16) |

- Comprobado: ningún archivo de `gateway/` está ni estuvo rastreado (`git ls-files gateway` = 0; `git log --all -- gateway` = 0).
- No se movieron, modificaron ni eliminaron los archivos. No se tocó el Gateway desplegado.
- La inspección se hizo sin imprimir valores (cadenas largas enmascaradas por longitud).
- **Recomendación:** no versionar `gateway/` tal cual. Si se decide versionar, parametrizar el proyecto y el ID de la API Key (sin valores por omisión) y revisar que la especificación no exponga la dirección interna del backend.

## 2. Verificaciones: línea base y resultado de la fase 1

Todas locales. Las de integración usan PostgreSQL local (`localhost:5433`): `proysocial_test` y bases desechables `proysocial_itest_*` / `proysocial_test_pre28`, creadas y eliminadas por las propias pruebas.

| Verificación | Línea base (22-dic, antes) | Después de la fase 1 | Después de la fase 2 |
|---|---|---|---|
| `npx tsc --noEmit` | OK | OK | OK |
| `vite build` (producción) | OK | OK | OK |
| Backend unitarias `npm test` | 93/93 | **101/101** (+8) | **118/118** (+17) |
| API institucional `npm run test:integraciones` | 46/46 | 46/46 | 46/46 |
| Integración protegida `npm run test:integration:protegidos` | 121/121 | **128/128** (+7) | **137/137** (+9, suite nueva) |
| Frontend unitarias `npm run test:frontend` (nuevo) | — | **13/13** (+13) | **20/20** (+7) |
| **Total** | **260** | **288** (ninguna prueba eliminada ni omitida) | **321** (ninguna eliminada ni omitida) |
| E2E `e2e/suites/roles-ui.mjs` (compila el frontend actual) | 54/54 (2-dic) | 54/54 | 54/54 |
| Suites aisladas (`test-aislado.js`: metricas-semestre, historial-asignaciones, bloque1, integraciones, integraciones-rol) | — | 68 ✔ · **6 ✖ preexistentes** · 19 omitidas | 68 ✔ · las **mismas 6 ✖** · 19 omitidas (0 fallas nuevas) |

Las 6 fallas de las suites aisladas existen igual en `3e67280` (comprobado en un worktree temporal ya eliminado): dependen de la fecha (el semestre sintético «actual» empieza hoy − 35 días y se solapa con uno sembrado). `bloque1` exige `proysocial_test` y, ejecutada allí, falla igual en `3e67280` y en la fase 2 (9 de 19, mismas pruebas). Quedan como deuda de pruebas, no como regresión.

**Fase 3** (sobre `f74d508`): `tsc` OK · build OK · backend unitarias **125/125** (+7) · API institucional 46/46 · integración protegida **156/156** (+19) · frontend **21/21** (+1) · **total 348** (ninguna eliminada ni omitida) · E2E `roles-ui` **57/57** (+3) · suites aisladas: las mismas 6 fallas preexistentes, 0 nuevas · `bloque1` en `proysocial_test`: las mismas 9 fallas preexistentes (comparadas por nombre). E2E `indicadores.mjs` sigue sin ejecutar (usa `proysocial_dev`). Detalle en `docs/PERMISOS_Y_ALCANCE.md`.

`migrate.js --verificar` sobre la base local antigua `app_proyecion`: solo lectura, 0 aplicadas · 37 pendientes; antes y después `schema_migrations` no existe (no se creó). **No se aplicaron las 37 migraciones.**

## 3. Arquitectura actual (resumen del diagnóstico)

**Backend** (`backend/src`, Express ESM + PostgreSQL):

- `index.js`: CORS por lista, cabeceras de seguridad, `/admin/importaciones` (18 MB) antes del parser de 1 MB, `/auth`, `/auth/dev` (solo local), `/auth/demo` (solo con `demoStatus().enabled`), `/docente` (docente o admin), `/admin` (roles administrativos + `guardiaAdmin`). Guardias de arranque por base de datos.
- `middleware/auth.js`: JWT HS256; rol y estado releídos de la base en cada petición.
- `services/permisos.js`: roles `admin, coordinacion, gestor, analista, pasante, docente`; matriz `PERMISOS`; `RUTAS_ADMIN` con denegación por defecto (`sistema.administrar`); `guardiaAdmin` restringe semestres históricos y docentes fuera del alcance (`docente_responsables`).
- `routes/admin.js` 5 073 líneas (SQL en línea); `routes/docente.js` 1 176; `services/matrizService.js` 1 007 (motor canónico de indicadores).
- API institucional: servidor separado `src/integraciones/` (OIDC, solo lectura, reutiliza las funciones canónicas).

**Frontend** (`src/app`, React + TS + Vite, sistema visual B2): rutas con carga diferida y `RequierePermiso`; sesión en `localStorage`; páginas auditadas `MatrizSeguimiento`, `TeacherDashboard`, `ReportReview`, `ReportsMetrics`, `AvanceConsolidado`, `TeacherProfile`.

**Modelo canónico** (no cambiar sin justificación): `usuarios.grupo_matriz_id` → `grupos_matriz(semestre)` → `plantilla_entregables` (offsets `dias_*_desde_feb` desde el inicio del semestre) → `proyecto_entregables` (único por docente+plantilla) ↔ `proyectos`; `escuelas` 1→N `programas` (fase18); historial `docente_grupo_matriz` (fase28); responsables `docente_responsables` (fase29); documento (fase30).

## 4. Hallazgos críticos (estado)

| Id | Hallazgo | Estado |
|---|---|---|
| P0-01 | Filtro de semestre vacío en Revisión (`ReportReview.tsx:151` leía `x.codigo` de una lista de textos) | **Corregido** (§5.1) |
| P0-02 | `/s+/g` en lugar de `/\s+/g` en etiquetas de encabezados del importador | **Corregido** (§5.2) |
| P0-03 | Una compuerta pendiente no detenía las migraciones posteriores | **Corregido** (§5.3) |
| P1-01 | Botones y enlaces que el backend rechaza (Importar matriz, mensaje al docente, atajos a Administración/Indicadores/Revisión, semestres históricos) | **Corregido** (§5.4) |
| P1-02 | Limpieza de sesión incompleta (`proysocial:demo`, banderas en 401, `TOKEN_KEY` duplicado) | **Corregido** (§5.5) |
| IND | Cálculos paralelos de indicadores (segunda fuente de verdad, §4.1) | **Resuelto en fase 2** (ver `docs/INDICADORES_CANONICOS.md`); fórmulas pendientes de ratificación |
| SEG-1 | La guarda de alcance solo reconoce `/docentes/:id` y `/seguimiento/docentes/:id` (`permisos.js:175`) | **Mitigado en fase 3**: autorización por recurso reutilizable (`autorizarRecurso`: entregable, evidencia, iniciativa, plantilla del docente) aplicada en los manejadores; todo endpoint nuevo de REQ-03/04/06 debe usarla |
| SEG-2 | Sin límite de intentos en `/auth/google` ni en la API principal | Pendiente |
| SEG-3 | Revisión con «Todos los semestres» (sin `?semestre=`): el backend devuelve también semestres anteriores a gestor/analista dentro de su alcance | **Corregido en fase 3** (backend fuerza el semestre activo; acceso directo por id a otro semestre → 404); pendiente de ratificación |
| MANT | `admin.js` monolítico; 12 páginas `*Tinta.tsx` sin ruta; sin linter | Pendiente (fuera de alcance de esta fase) |

### 4.1 Cálculos paralelos de indicadores (fase 2)

> **Estado:** los 10 puntos están resueltos o clasificados en `docs/INDICADORES_CANONICOS.md` §2 (inventario completo de 18 filas). El #3 se conserva a propósito como métrica operativa de la cola de revisión, separada de los indicadores.

| # | Lugar | Divergencia |
|---|---|---|
| 1 | `admin.js:975-998` (`/admin/docentes`, `porcentaje_avance`) | SQL propio sobre el grupo actual, sin `estadoEfectivo` |
| 2 | `docente.js:124-130` (avance por proyecto) | Solo `completado` |
| 3 | `admin.js:184-215` (`/admin/dashboard`) | Conteos SQL con población distinta (incluye entregables fuera de plantilla) |
| 4 | `matrizService.js:366-385` vs `:406-411` | Dos cortes de «esperado acumulado» |
| 5 | `admin.js:250-268, 614-654, 4536-4544` | Promedios no ponderados vs conteo agregado; 0 en lugar de null |
| 6 | `matrizService.js:316` | `cumplimiento_esperado ?? 100` |
| 7 | `matrizService.js:245-252` | Semáforo sobre reportado; brecha sobre aprobado |
| 8 | `ProjectDetail.tsx:120-123`, `MatrizB2.tsx:428-432,680-686`, `AdminDashboard.tsx:212-216`, `B2Shell.tsx:46-50,212`, `TeacherDashboard.tsx:116,270`, `ReportsMetrics.tsx:173-200` | Porcentajes, conteos o semana actual calculados en el navegador |
| 9 | `TeacherProfile.tsx:91,134` vs `TeacherDashboard.tsx:230-234` | Dos «avances» distintos para el docente |
| 10 | `seguimientoService.js:133`, `integraciones/recursos/seguimiento.js:65` | Ayudante `metricas()` duplicado |

## 5. Fase 1 implementada

### 5.1 P0-01 · Contrato tipado de `/admin/semestres` y filtro de Revisión

- **Contrato del servidor (sin cambios):** `{ semestres: string[], detalle: {codigo, activo, estado_periodo}[], activo, hoy }`. Los otros 9 consumidores ya leían textos; el único roto era `ReportReview`.
- **Cliente:** `src/app/lib/semestreConsulta.ts` incorpora `RespuestaSemestres`, `leerSemestres()` (tolerante a lista suelta u objetos `{codigo}`) y `semestresAutorizados()` (sin `seguimiento.historico` solo el activo).
- **`ReportReview.tsx`:** usa el contrato, ofrece solo semestres autorizados y etiqueta «· activo / · cerrado / · futuro».
- **`AvanceConsolidado.tsx`:** usa el mismo contrato y deja de ofrecer semestres históricos a gestor, analista y pasante.
- **Backend comprobado:** el filtro `?semestre=` filtra de verdad (`g.semestre`) y la guardia responde 403 `SEMESTRE_NO_AUTORIZADO` a un semestre anterior sin histórico.
- **Pruebas:** `tests/frontend/semestres.test.ts` (4) · `roles-responsables.integration.test.js` C9.

### 5.2 P0-02 · Encabezados del importador

- `etiquetaEncabezado()` y `encabezadosDeFila()` pasan a `matrixImportService.js` (módulo puro) y reemplazan a la función con `/s+/g` de `matrixImportDb.js`.
- Colapsa espacios, tabulaciones y saltos de línea con `\s+`; conserva tildes, mayúsculas y la letra «s»; recorta a 40.
- Solo afecta a las **etiquetas visibles**. La detección de columnas ya usaba `normalizar()` (correcta) y no cambia.
- Revisadas las demás reglas (`normalizar`, `limpiarTexto`, `UBICACION_RE`): correctas.
- **Pruebas** (`matrixImport.test.js`, +2): espacios múltiples, tabulaciones, `\r\n`, tildes, mayúsculas, palabras con «s», truncado; y hoja completa en la que cada campo detectado apunta a una columna con encabezado, sin columnas perdidas ni desplazadas.

### 5.3 P0-03 · Ejecutor de migraciones seguro

Lógica nueva en `backend/scripts/migrador.js`; `migrate.js` conserva la lista oficial (37) y las compuertas, y solo delega.

| Regla | Comportamiento |
|---|---|
| Orden | Determinista: el de la lista explícita |
| Lista inválida (archivo inexistente, repetido, compuerta huérfana) | No se aplica **nada** · código **2** |
| Compuerta sin definir | **Detiene la cola**: nada posterior se aplica |
| …con migraciones posteriores que se habrían aplicado | **Bloqueo de aplicación** · código **3**, con la migración responsable y las bloqueadas |
| …sin nada detrás (caso actual fase29/30) | «Pendiente (NO aplicada)» · código **0** (compatible con el job de despliegue y la prueba `esquema-pendiente`) |
| Migración fallida | ROLLBACK de ese archivo, se nombra, se detiene la cola · código **1** |
| Registro | Archivo + `schema_migrations` en la misma transacción; avisos de archivos fuera de la lista, registros desconocidos y orden histórico irregular |
| Concurrencia | Candado consultivo de sesión `(74019, 1)` · segunda ejecución → código **4**, sin aplicar nada |
| `--verificar` | Estrictamente de solo lectura (`BEGIN READ ONLY`); no crea `schema_migrations` ni toma el candado; muestra el plan (incluidas las BLOQUEADAS) |

> **Impacto en despliegue:** `.github/workflows/deploy-cloud-run.yml` ejecuta `migrate.js` antes de publicar. Con el estado actual el resultado no cambia (código 0). Si en el futuro se agrega una `fase31` sin compuerta mientras fase29/30 siguen pendientes en un entorno, **el job fallará con código 3** en lugar de aplicar `fase31` sobre un esquema incompleto. Es el comportamiento buscado.

**Pruebas:**

- `test/migrador.test.js` (6, sin base).
- `test/integration/migrador.integration.test.js` (6, base desechable `proysocial_itest_migrador` con migraciones sintéticas, incluida una que depende de otra con compuerta):
  - solo lectura, también por la línea de comandos;
  - bloqueo con código 3 y desbloqueo con la compuerta;
  - compatibilidad con código 0;
  - fallo a mitad con reversión total;
  - lista inválida;
  - candado ocupado y dos ejecuciones simultáneas.

### 5.4 P1-01 · La interfaz refleja las capacidades efectivas

- `src/app/config/permisosUi.ts`: **no es otro RBAC**; nombra, en un único lugar, el permiso que el servidor exige a cada pantalla (`PANTALLAS_ADMIN`, `puedeAbrir`) y acción (`ACCIONES`, `puedeHacer`). Los permisos siguen viniendo de `/auth/me`.
- `routes.tsx` usa ese mismo mapa, de modo que la ruta y el botón no pueden divergir.
- Cambios por pantalla:

| Pantalla | Cambio |
|---|---|
| `AdminDashboard` | «Importar matriz» solo con `sistema.administrar` |
| `ReportReview` | «Enviar un mensaje al docente» solo con el permiso real de `POST /admin/notificaciones` (hoy `sistema.administrar`) |
| `AvanceConsolidado` | «Revisar», «Ver en revisión», «Ir a la bandeja» (pasante no); «Indicadores del grupo» (solo `panel.global`); «Ver iniciativas», «Ir a Tareas semanales» (solo admin); semestres solo autorizados; texto del estado vacío según capacidad |
| `ReportsMetrics` | «Ver plantillas del grupo» solo admin |
| `IndicadoresGrupo` | «Ver plantillas», «Administrar grupo», «Crear grupos», «Crear un semestre» solo admin, con texto alternativo |

- **No se amplió ningún permiso del backend.**
- **Pruebas:** `tests/frontend/permisos-ui.test.ts` (4) contrasta con la matriz real del backend (`permisosDe`, `permisoDeRuta`) para los seis roles, incluida la garantía de que ninguna pantalla se ofrece sin el permiso de su API principal. E2E `roles-ui` 54/54.

### 5.5 P1-02 · Limpieza de sesión

- `CLAVES_SESION` en `config/auth.ts`:
  - `localStorage`: token, usuario, semestre, `proysocial:demo`, `proysocial:dev-local`, `proysocial:pruebas`;
  - `sessionStorage`: `proysocial:semestre-consulta`, `proysocial:demo-pase`.
- `limpiarAlmacenamientoSesion()` borra solo esas claves; nunca `clear()`. Se conservan las preferencias visuales (`proysocial:sidebar-collapsed`, `proysocial:b2-sidebar-open`) y las claves de otras aplicaciones.
- **Corregido:** la marca `proysocial:demo` sobrevivía al cierre, y el semestre elegido pasaba al usuario siguiente.
- **401 en `apiFetch`:** usa la misma limpieza completa. Desaparece el `TOKEN_KEY` duplicado (`api.ts` usa `getSessionToken`).
- **«Cambiar de perfil» en demostración:** borra la sesión y conserva solo el pase temporal de la pestaña (su propósito documentado). «Cerrar sesión» y la sesión rechazada lo borran todo.
- Google: se mantiene `disableAutoSelect()`.
- **Pruebas:** `tests/frontend/sesion.test.ts` (5).

## 6. Riesgos pendientes

| Riesgo | Mitigación / siguiente paso |
|---|---|
| Fórmulas de la fase 2 sin ratificar (semáforo sobre aprobaciones, ponderación, «No aplica») | Ratificación institucional **antes del despliegue** (`INDICADORES_CANONICOS.md` §8). Aviso a usuarios: más docentes en amarillo/rojo mientras haya cola de revisión |
| Alias obsoletos `avance_real` / `porcentaje_real` (= reportado) en respuestas públicas | Se conservan por compatibilidad; retirar en un contrato v2 con aviso a los consumidores de la API |
| Fallas preexistentes de las suites aisladas (dependientes de la fecha) | Fijar la fecha de las suites (`hoy` inyectable) en una tarea de mantenimiento |
| SEG-1: endpoints nuevos con id de recurso accesibles a roles con alcance | Entrada en `RUTAS_ADMIN` + `autorizarRecurso` en el manejador + prueba en `autorizacion-alcance` |
| Fase 3 efectiva solo con fase29 aplicada (roles, alcance y auditoría) | fase29/fase30 siguen como compuertas pendientes en remoto; aplicarlas solo con autorización |
| Política de permisos de fase 3 sin ratificar (pasante en Revisión, gestor/coordinación ajustan fechas, solo semestre activo) | Ratificación institucional antes del despliegue (`PERMISOS_Y_ALCANCE.md` §10) |
| Sin pantalla de consulta de auditoría | Vista de solo lectura para el administrador técnico en una fase posterior |
| Ejecutor: el job de despliegue fallará (código 3) si se añade una migración detrás de compuertas pendientes | Es intencional; documentar en el procedimiento de despliegue y aplicar las compuertas autorizadas primero |
| `readCurrentUser` convierte un rol desconocido en `docente` (`auth.ts`) | Bajo impacto (la autorización es del servidor); revisar en la fase de REQ-05 |
| REQ-05/06 cambian el modelo de permisos y de estados | Requieren decisión institucional y migración con compuerta (§8) |
| REQ-07/09 implican datos reales | Respaldo verificable, base de ensayo, validación previa y autorización explícita |

## 7. Reglas propuestas para la unificación de indicadores (pendientes de ratificación institucional)

**Implementadas en la fase 2** (detalle y contrato en `docs/INDICADORES_CANONICOS.md`). Siguen **pendientes de ratificación institucional antes del despliegue**:

1. **Semáforo de cumplimiento** sobre **aprobaciones definitivas**, no sobre lo reportado. Cambia `semaforoRiesgo` (hoy usa `cumplimiento_reportado_exigible`).
2. **Lo reportado y lo preaprobado** son métricas operativas independientes. Se muestran y se exportan, pero no determinan el semáforo ni el avance real. «Preaprobado» existe solo tras REQ-06.
3. **Esperado acumulado:** entregables **exigibles** (fecha límite ≤ fecha de corte) hasta la fecha de corte. Un único corte para todo el sistema; elimina la doble definición `metricasPorSemana` / `corteDeSemana`.
4. **Consolidados** por programa, escuela y regional **ponderados** por sus denominadores (Σ numeradores / Σ denominadores), no promedios de porcentajes de docentes.
5. **Sin entregables exigibles:** el cumplimiento se presenta como **no aplicable** (`null` en la API y «N/A» en la interfaz), nunca 100 % ni 0 %.
6. **Fecha de referencia** calculada en el **backend** con `America/Bogota` (ya existe `hoyBogota`). El navegador no calcula la semana ni la fecha de corte, incluido `B2Shell`.
7. Toda pantalla y la API institucional consumen esos valores del servidor. El frontend no recalcula porcentajes.

## 8. Plan de implementación

### Fase 0 — Preparación ✔
`gateway/` protegida, rama creada, línea base registrada, requerimientos incorporados (§8.3).

### Fase 1 — Correcciones de la auditoría ✔ (pendiente de commit)
P0-01, P0-02, P0-03, P1-01, P1-02 (§5).

### Fase 2 — Unificación de indicadores ✔ (pendiente de commit y de ratificación)
Motor puro `backend/src/services/indicadores.js` reutilizado por `matrizService` (fuente de verdad); contrato `indicadores` v1 en seguimiento, panel, métricas, avance consolidado, Administración › Docentes, perfiles, matriz, portal docente y API institucional; consolidados ponderados; semáforo sobre aprobaciones; semana y fecha de corte del backend (America/Bogota) en `/auth/me`; frontend solo formatea (`src/app/lib/indicadores.ts`). Sin migraciones, sin cambios de permisos ni del flujo de aprobación.

### Fase 3 — Permisos granulares, alcance y seguridad de autorización ✔ (pendiente de commit y de ratificación)
Capacidades granulares en la matriz única (`revision.observar`, `revision.preliminar` y `revision.calificar` reservadas, `fechas.modificar`, `entregables.modificar`); pasante con consulta de evidencias; autorización por recurso contra IDOR/BOLA; SEG-3 corregido; ajustes individuales de gestor y coordinación auditados en `auditoria_eventos` dentro de la transacción; interfaz alineada con las capacidades efectivas. Aprobar, observar y reabrir siguen siendo solo del administrador técnico. Sin migraciones. Ver `docs/PERMISOS_Y_ALCANCE.md`.

### Requerimientos del 15-dic pendientes (orden propuesto)
1. **3A (permisos y flujo):** REQ-05 (efectivo en la fase 3; matriz objetivo pendiente), luego REQ-06 (fase 4: preaprobación). Cambian estados y condicionan REQ-01/03/04.
2. **3B (calendario):** REQ-02. Afecta la matriz y todo cálculo por mes.
3. **3C (vistas e informes):** REQ-01, REQ-08, REQ-03, REQ-04, sobre los indicadores unificados de la fase 2.
4. **3D (datos):** REQ-07, luego REQ-09. Carga real con respaldo, ensayo y autorización.

### Fase 4 — Validación y entrega
`tsc`, build, `test:frontend`, `npm test`, `test:integraciones`, `test:integration:todo`, E2E afectados con capturas a 1440/820/390 px, `migrate.js --verificar` local; documento de despliegue con comandos para autorización (sin ejecutar en GCP).

### 8.2 Reorganización del plan (28-dic-2026)

Se conserva la numeración original de las fases. Las fases 0 a 7 están cerradas, en los commits del §1.

| Fase | Estado | Motivo y alcance |
|---|---|---|
| 8 | **Aplazada** por dependencia de información institucional (ni completada ni cancelada) | Carga de la base real de docentes con escuela, programa y enlace de Drive (REQ-07 y la carga de enlaces de REQ-08). Sin la información institucional definitiva de docentes no puede ejecutarse |
| 9 | **Aplazada** por dependencia de información institucional (ni completada ni cancelada) | Carga masiva inicial de grupos, metas, entregables y fechas del periodo (REQ-09). Depende de los formatos diligenciados de grupos, metas y entregables, y de la fase 8 |
| 7.1 | **Hito (no es una fase)**: despliegue para validación institucional. Primera etapa hecha. Segunda etapa **DETENIDA** el 28-dic: la cuenta de ejecución del piloto (la de Compute por omisión, compartida con SIPRA) puede leer los secretos de SIPRA, y falta la credencial del migrador (§15). Tercera etapa: imagen publicada (`sha256:e38a28a2…`) y cuenta `proysocial-piloto-run` con acceso solo a los secretos del piloto; pendientes `cloudsql.client` (requiere un administrador IAM), `actAs` y `pgpass.conf` mal escapado (§16) | `docs/DESPLIEGUE_PILOTO_VALIDACION_F7.md`. Mismo servicio y enlace, imagen `piloto-f7-20261228-ab4ac0e`. Bloqueos: acceso anónimo de administración (decisión de acceso) y reautenticación de `gcloud` |
| 10 | Siguiente fase de desarrollo. **No iniciada**: requiere autorización | Su alcance se definirá en la solicitud de inicio |
| 11 | Pendiente | Auditoría integral y validación final del sistema |

- La asignación de alcance a las fases 8 y 9 se deduce de las restricciones de la fase 7 («no implementar todavía la importación masiva de docentes ni la carga masiva de grupos») y de la información pendiente (docentes, grupos, metas y entregables). Debe ratificarse.
- El procedimiento para las fases 8 y 9 está en `docs/PLAN_MIGRACION_Y_CARGA_INSTITUCIONAL.md`: recepción, validación, simulación, aprobación, carga, reversión y verificación.
- Cuando la información institucional esté disponible, las fases 8 y 9 se retoman con ese procedimiento, sin renumerar.

### 8.3 Trazabilidad de requerimientos (reunión del 15-dic-2026)

Criterios comunes a todos:

- sin tablas duplicadas: extender el modelo canónico solo con justificación escrita;
- toda migración nueva = `fase31+` con compuerta;
- sin datos simulados en funciones operativas;
- permisos en `permisos.js` + guarda de alcance + `permisosUi.ts`;
- componentes B2 existentes;
- indicadores solo desde `matrizService`.

#### Matriz resumen

| Req. | Descripción | Área | Estado actual | Migración | Fase |
|---|---|---|---|---|---|
| REQ-01 | Cuadro de indicadores asignados al docente y su comportamiento en el semestre | Indicadores / portal docente | Parcial | No previsto | 3C |
| REQ-02 | Ocultar meses del otro semestre en matriz y cronograma; A y B con su calendario | Semestres / calendario | Brecha | Probable (por confirmar) | 3B |
| REQ-03 | Pestaña de reportes por escuela con % de avance semanal por docente | Reportes | Parcial | No previsto | 3C |
| REQ-04 | Seleccionar un docente y generar su informe individual | Reportes | Parcial | No | 3C |
| REQ-05 | Ajustar permisos: coordinadora, gestores, analistas, pasantes | Auth / RBAC | Parcial | No para roles; sí si se agrega preaprobación | 3A |
| REQ-06 | Flujo de preaprobación: pasante preaprueba, analista aprueba | Revisión / estados | Brecha | Sí | 3A |
| REQ-07 | Migrar la base real de docentes con escuela y programa | Datos | Parcial | No (carga de datos) | 3D |
| REQ-08 | Enlace de carpeta Drive del docente, visible permanentemente en su perfil | Perfil docente | Mayormente existente | No | 3C |
| REQ-09 | Cargue masivo inicial de grupos, entregables, fechas e indicadores | Carga masiva | Parcial | No previsto | 3D |

#### REQ-01 · Cuadro de indicadores asignados al docente

| Aspecto | Detalle |
|---|---|
| Estado actual | Los indicadores asignados viven en `grupos_matriz` (`num_proyectos`, `num_actividades`, `num_convenios_nuevos`, `num_convenios_dinamizados`, `horas_totales`) y el docente los hereda por `usuarios.grupo_matriz_id`. Solo los ve la administración (`IndicadoresGrupo`). El docente ve avance de entregables (`/docente/:id/dashboard-stats`, `matriz-stats`), no sus indicadores |
| Reutilizable | `IndicadoresGrupo` (composición de carga), `matrizService.evolucionAcumulada`/`avanceAcumulado` (comportamiento semanal), `charts-b2.tsx` (`LineasAcumuladas`, `ApiladaH`), `TeacherDashboard` |
| Brechas | Endpoint docente con indicadores asignados vs logrados; definir cómo se mide «logrado» por indicador (proyectos/actividades/convenios ↔ `proyectos.tipo`) — **por confirmar**; resolver los dos «avances» del docente (§4.1 #9) |
| Archivos | `backend/src/routes/docente.js`, `services/matrizService.js`, `src/app/pages/TeacherDashboard.tsx`, `components/b2/charts-b2.tsx` |
| Dependencias | Fase 2 (indicadores unificados); REQ-02 (meses correctos) |
| Aceptación | El docente ve, para el semestre activo, cada indicador asignado con meta, logrado y evolución semanal; los valores coinciden con la vista administrativa y la API institucional |
| Pruebas | Integración del endpoint (alcance: solo el propio docente; admin cualquiera), contrato de igualdad con `IndicadoresGrupo`, E2E `docente` + `responsive-docente` |
| Fase | 3C |
| Avance (24-dic, fase 6) | **Implementado sin migraciones:** `GET /docente/:id/desempeno` y `GET /admin/docentes/:id/desempeno` (`services/desempenoDocente.js`, mismo motor canónico). Panel «Mi desempeño» y «Mis indicadores y avances»: cada meta del grupo **del semestre consultado** con meta, avance verificable y su fuente, pendiente, %, esperado, evolución semanal y mensual de su línea, y detalle (iniciativas, entregables, evidencias, observaciones, vencimientos, acciones). Proyectos y actividades: iniciativas registradas. Horas: horas aprobadas. **Convenios nuevos y dinamizados: «Avance no disponible»** (sin subtipo en `proyectos`; ratificar o autorizar migración). Pruebas: unidad 13, integración 10, frontend 5, E2E 42. Ver `docs/EXPERIENCIA_INDICADORES_DOCENTE.md` |

#### REQ-02 · Calendario propio de cada semestre

| Aspecto | Detalle |
|---|---|
| Estado actual | Las fechas de plantilla son offsets desde el inicio del semestre (`dias_*_desde_feb`, nombre heredado del semestre A). El mes se guarda como texto en `plantilla_entregables.mes` y al clonar se recalcula con `MES_DESTINO_SQL` (`admin.js:1382-1402`). La matriz y el cronograma docente agrupan por ese texto |
| Reutilizable | `normalizarCalendario`/`semanaActual` (`matrizService.js:124-165`), clonación con recálculo de mes, `lib/periodoDocente.ts` |
| Brechas | Plantillas con `mes` de otro semestre (p. ej. «Febrero» en 2026B) aparecen en la matriz B; derivar mes desde la fecha efectiva en lugar del texto almacenado; revisar `MatrizB2.tsx`, `/docente/:id/cronograma` y métricas por mes. **Por confirmar:** si basta con derivar el mes (sin migración) o se requiere normalizar datos existentes |
| Archivos | `backend/src/services/matrizService.js`, `routes/docente.js` (cronograma, matriz), `routes/admin.js` (clonación), `src/app/components/b2/MatrizB2.tsx`, `pages/MatrizSeguimiento.tsx`, `data/matrizConstants.ts` |
| Dependencias | Semestres con fechas correctas; impacta REQ-01/03 y `metricasPorMes` |
| Aceptación | En un semestre B la matriz y el cronograma muestran solo los meses entre `fecha_inicio` y `fecha_fin` (normalmente agosto–noviembre) y en A los suyos; ningún entregable se pierde (los que caerían fuera se señalan) |
| Pruebas | Unitarias de derivación de mes por fecha; integración con semestres A y B sintéticos; históricos protegidos sin cambios (`historicos*.integration`); E2E `matrices`, `docente` |
| Fase | 3B |
| Avance (24-dic, fase 5) | **Implementado sin migraciones:** calendario canónico (`construirCalendario` en `matrizService.js`), mes de cada ítem por su fecha efectiva (`mes_academico`, `ubicacion_periodo`), «Fuera del periodo» explícito, avance por mes con los meses del semestre, matriz histórica con `docente_grupo_matriz`, aislamiento de iniciativas y de la matriz para perfiles limitados. La clonación con `MES_DESTINO_SQL` no se tocó (la etiqueta ya no decide la agrupación). Pruebas: unidad 14, integración 11, frontend 3, E2E 22. Ver `docs/CALENDARIO_Y_AISLAMIENTO_SEMESTRAL.md` |

#### REQ-03 · Reportes agrupados por escuela con avance semanal por docente

| Aspecto | Detalle |
|---|---|
| Estado actual | `escuelas` → `programas` existe (fase18); `/admin/seguimiento` ya filtra por `escuela_id`/`programa_id` y calcula por semana; `ReportsMetrics` agrega por grupo y programa; no hay pestaña por escuela ni exportación (`reportes.exportar` declarado sin endpoint) |
| Reutilizable | `seguimientoService` (cálculo semanal canónico), filtros de `AvanceConsolidado`, `charts-b2`, `DataTable`, permiso `reportes.exportar` |
| Brechas | Vista matriz escuela × docente × semana; exportación (formato **por confirmar**: XLSX/PDF/CSV) para la Dirección de Relacionamiento Externo y coordinadores de escuela; ponderación de consolidados (§7.4); ¿perfil «coordinador de escuela» con alcance por escuela? — **por confirmar** (afecta REQ-05) |
| Archivos | `backend/src/services/seguimientoService.js`, `routes/admin.js` (nuevo endpoint), `services/permisos.js` (`RUTAS_ADMIN`), `src/app/pages/ReportsMetrics.tsx` o página nueva, `config/permisosUi.ts`, `routes.tsx` |
| Dependencias | Fase 2 (§7.3-7.5), REQ-02, REQ-07 (escuela/programa reales) |
| Aceptación | Por semestre y semana: cada escuela con sus docentes y % de avance semanal y acumulado, totales ponderados, exportable; cifras idénticas a Seguimiento |
| Pruebas | Integración (permisos y alcance por rol, ponderación con datos conocidos), contrato contra `/admin/seguimiento`, E2E con capturas |
| Fase | 3C |
| Avance (24-dic, fase 7) | **Implementado sin migraciones:** `GET /admin/informes`, `/admin/informes/semanal` y `/admin/informes/exportar` (Excel y PDF sin dependencias nuevas), con el permiso existente `reportes.exportar`. Pantalla `/admin/informes`: institución → escuela → programa → docente, consolidados ponderados, comparativos, evolución semanal y mensual, metas por unidad y seguimiento semanal (acumulado al corte, movimiento de la semana y estado actual separados). Gestor y analista: solo sus docentes y el semestre activo. **Pendiente de autorización:** alcance por escuela (coordinadores de escuela, Dirección de Relacionamiento Externo) y clasificación histórica de escuela y programa (hoy, la vigente, declarada). Pruebas: unidad 10, integración 21, frontend 8, E2E 44. Ver `docs/REPORTES_INSTITUCIONALES_Y_DOCENTES.md` |

#### REQ-04 · Informe individual de progreso de un docente

| Aspecto | Detalle |
|---|---|
| Estado actual | `/admin/seguimiento/docentes/:id` devuelve el detalle completo (general, acumulado, entregables, responsables) y se muestra en el inspector de `AvanceConsolidado`; `/admin/docentes/:id/matriz` ofrece la matriz; no hay informe imprimible/descargable |
| Reutilizable | Endpoint de detalle (con guarda de alcance ya aplicada), `matrizService.avanceAcumulado`, componentes B2 |
| Brechas | Selector de docente + vista de informe (formato y contenido **por confirmar**); exportación |
| Archivos | `backend/src/routes/admin.js` / `seguimientoService.js` (si se requiere endpoint de informe), `src/app/pages/AvanceConsolidado.tsx` o página nueva, `config/permisosUi.ts` |
| Dependencias | Fase 2; SEG-1 (alcance en endpoints nuevos) |
| Aceptación | Un perfil autorizado elige un docente de su alcance y obtiene su informe del semestre con las mismas cifras que Seguimiento; fuera de alcance → 404 |
| Pruebas | Integración de alcance (analista/gestor/pasante), E2E de generación, prueba de igualdad de cifras |
| Fase | 3C |
| Avance (24-dic, fase 7) | **Implementado:** reporte individual en `/admin/informes?docente=:id` con el panel de la fase 6 en modo de consulta (`GET /admin/docentes/:id/desempeno`, más el bloque `docente`). Cifras idénticas a la vista del docente y a su fila en el consolidado (prueba de integración). Exportable a Excel y PDF. Fuera de alcance → 404 |

#### REQ-05 · Permisos por perfil

| Aspecto | Detalle |
|---|---|
| Estado actual | Seis roles en `permisos.js`. Coordinación: global, sin decidir revisión ni gestionar usuarios. Gestor y analista: seguimiento y revisión (consulta) de su alcance. Pasante: seguimiento de su alcance, sin revisión. **`revision.decidir` = solo admin.** Ningún perfil administrativo, salvo admin, modifica fechas, plantillas ni entregables |
| Requerido | Coordinadora (1): acceso general. Gestores (3): calificación, seguimiento y modificaciones. Analistas (3): calificación y seguimiento. Pasantes (6): revisión preliminar. Analistas y pasantes no modifican fechas ni entregables |
| Reutilizable | `PERMISOS`, `RUTAS_ADMIN`, `guardiaAdmin`, `docente_responsables`, `permisosUi.ts`, pruebas `roles-responsables` y E2E `roles-ui` |
| Brechas | Conceder `revision.decidir` a gestor y analista (hoy solo admin; antes indicado «solo administrador técnico puede aprobar u observar»: **cambio de política que requiere ratificación**); definir «modificaciones» del gestor (¿fechas de entregables de su alcance? ¿plantillas?) — **por confirmar**; ¿coordinación decide revisión? — **por confirmar**; pasante: nuevo permiso de preaprobación (REQ-06); cupos (1/3/3/6) son operativos, no se fuerzan en código salvo decisión |
| Archivos | `backend/src/services/permisos.js`, rutas que escriben fechas/entregables en `admin.js`, `src/app/config/permisosUi.ts`, pantallas de Revisión y Administración, `docs/` de roles |
| Dependencias | Decisión institucional; REQ-06 |
| Aceptación | Matriz rol × acción aprobada y reflejada en `permisos.js`; analista y pasante reciben 403 al intentar modificar fechas o entregables; la interfaz no ofrece acciones no permitidas |
| Pruebas | `permisos.test.js`, `roles-responsables` (cada rol × cada escritura), `tests/frontend/permisos-ui.test.ts`, E2E `roles-ui` |
| Fase | 3A |
| Avance (22-dic, fase 3) | **Matriz efectiva implementada** (pasante consulta evidencias; gestor y coordinación ajustan fechas/entregables auditados; analista y pasante reciben 403 al modificar). Calificación y aprobación por analistas: **fase 4**, tras REQ-06. Ver `docs/PERMISOS_Y_ALCANCE.md` |

#### REQ-06 · Flujo de preaprobación

| Aspecto | Detalle |
|---|---|
| Estado actual | `proyecto_entregables.estado_revision` ∈ {borrador, enviado, observado, aprobado} (CHECK de fase10); historial en `entregable_eventos` (fase22/26); `PUT /admin/reportes-revision/:id` decide (solo admin); correos al observar/aprobar (fase21) |
| Reutilizable | Bandeja `ReportReview`, `entregable_eventos` (trazabilidad), `entregableWorkflowService`, notificaciones |
| Brechas | Estado o marca de preaprobación (p. ej. `preaprobado` o columnas `preaprobado_por/en`) — **diseño por confirmar**; transición pasante → analista; qué pasa si el analista discrepa; si cuenta en métricas (§7.2: métrica operativa, no avance real); actualizar CHECK, triggers de correo y API institucional |
| Archivos | `backend/migrations/fase31_*.sql` (con compuerta), `services/entregableWorkflowService.js`, `routes/admin.js` (revisión), `services/permisos.js`, `matrizService.js` (estado efectivo), `integraciones/recursos/*`, `src/app/pages/ReportReview.tsx` |
| Dependencias | REQ-05; fase 2; ejecutor de migraciones (P0-03 ✔) |
| Aceptación | El pasante solo preaprueba u observa preliminarmente dentro de su alcance; el analista aprueba u observa definitivamente; la historia registra ambos actos; el semáforo usa solo aprobaciones definitivas |
| Pruebas | Migración en base desechable (aplicar/repetir/revertir), integración de transiciones válidas e inválidas por rol, históricos protegidos, E2E `revision`, API institucional |
| Fase | 3A |
| Avance (22-dic, fase 4B) | **Implementado:** `fase31_revision_preliminar.sql` (aditiva, compuerta `PROYSOCIAL_APLICAR_FASE31`, solo aplicada en bases desechables), bandera `PROYSOCIAL_FLUJO_PREAPROBACION` (apagada; activación rechazada con 503 si el esquema no es compatible), decisiones transaccionales con auditoría, separación de funciones, colas en `ReportReview`, estado derivado para el docente, conteos internos de indicadores, API institucional sin cambios. Pruebas: unidad 8/8, integración 14/14 (+ compatibilidad sin fase31), E2E 37/37. Ver `docs/FLUJO_PREAPROBACION.md` §4–§15 |
| Avance (22-dic, fase 4A) | Auditoría y diseño en `docs/FLUJO_PREAPROBACION.md` (opción recomendada: preaprobación en la misma fila, ligada a `num_envios`, sin nuevo valor de `estado_revision`). Implementadas `clasificarRevision`, `transicionRevision`, `transicionReaperturaRevision` y `etiquetaRevisionDocente` (puras, sin conectar) con 7 pruebas. **Bloqueado:** migración `fase31_revision_preliminar.sql` propuesta, no creada, pendiente de autorización |

#### REQ-07 · Migración de la base real de docentes con escuela y programa

| Aspecto | Detalle |
|---|---|
| Estado actual | `usuarios` con programa; `programas.escuela_id` → `escuelas` (fase18); alta manual en Administración; `scripts/` de siembra solo sintética; documento de identidad con permisos (fase30) |
| Reutilizable | Catálogos de escuelas/programas, `usuariosService` (validaciones y auditoría), patrón de respaldo verificado (`piloto-respaldo-verificar.mjs`), base aislada de ensayo |
| Brechas | Fuente y formato de la base real (**por confirmar**); script idempotente de carga con conciliación (crear/actualizar/omitir), validación de escuela/programa existentes, informe previo; tratamiento de datos personales (autorización de uso) |
| Archivos | Script nuevo en `backend/scripts/` (simulación + aplicación), `services/usuariosService.js`; sin cambios de esquema previstos |
| Dependencias | Autorización institucional y de datos personales; catálogo de escuelas/programas depurado; entorno destino definido |
| Estado (28-dic) | **Aplazado (fase 8)** por dependencia de información institucional. Procedimiento: `docs/PLAN_MIGRACION_Y_CARGA_INSTITUCIONAL.md` |
| Aceptación | Simulación con informe de altas/cambios/rechazos; aplicación idempotente en transacción; conteos verificados; respaldo previo verificable; ningún dato real en repositorio ni en pruebas |
| Pruebas | Integración del script en base desechable con datos sintéticos equivalentes; idempotencia; rechazo de escuela/programa inexistente |
| Fase | 3D |

#### REQ-08 · Carpeta de Google Drive en el perfil del docente

| Aspecto | Detalle |
|---|---|
| Estado actual | Existe `usuarios.link_drive`; `GET /docente/:id/perfil` lo devuelve y `PUT /docente/:id/info-contacto` lo actualiza (obligatorio); `TeacherProfile.tsx` lo muestra y permite editarlo. Política vigente: cada docente usa su Drive y ProySocial solo administra enlaces (sin API de Drive) |
| Reutilizable | Columna, endpoints y pantalla existentes |
| Brechas | Visibilidad **permanente** (p. ej. en el encabezado del portal docente y en el detalle administrativo del docente); validación de URL de carpeta de Drive; carga inicial de enlaces junto con REQ-07; ¿quién puede editarlo? — **por confirmar** |
| Archivos | `src/app/pages/TeacherProfile.tsx`, `components/b2/B2Shell.tsx` (o `TeacherLayout`), `pages/AvanceConsolidado.tsx` (inspector), `backend/src/routes/docente.js` (validación) |
| Dependencias | REQ-07 (carga de enlaces) |
| Aceptación | El enlace se ve siempre en el portal del docente y en su detalle administrativo; se valida el formato; sin integración con la API de Drive |
| Pruebas | Integración de validación y permisos de edición; E2E `docente` |
| Fase | 3C |

#### REQ-09 · Cargue masivo inicial del periodo

| Aspecto | Detalle |
|---|---|
| Estado actual | Importador de matrices Excel (`/admin/importaciones`: analizar → hoja → validar → confirmar) crea/actualiza plantillas de un grupo con fechas, transaccional, con bloqueo y trazabilidad (fase23/25); clonación de semestre (grupos y plantillas); los indicadores del grupo se registran en `grupos_matriz` |
| Reutilizable | Importador (P0-02 ✔), clonación, `historicosService` (protección), `ImportarMatriz.tsx` |
| Brechas | Carga de **varios grupos** en una operación (hoy un grupo por archivo/hoja); indicadores del grupo desde el archivo (hoy se sugieren, `sugerirGrupo`); deduplicación por `archivo_sha256`; límite `limit=500` en la lista de docentes del importador; reenvío del base64 completo en cada paso |
| Archivos | `backend/src/services/matrixImport*.js`, `routes/importaciones.js`, `src/app/pages/ImportarMatriz.tsx` |
| Dependencias | REQ-02 (calendario del periodo), semestre del periodo creado, REQ-07 (docentes) |
| Estado (28-dic) | **Aplazado (fase 9)** por dependencia de información institucional. Procedimiento: `docs/PLAN_MIGRACION_Y_CARGA_INSTITUCIONAL.md` |
| Aceptación | Para el periodo que inicia: todos los grupos, entregables, fechas e indicadores cargados desde los archivos institucionales, con simulación previa, sin duplicados al repetir y sin tocar plantillas con reportes |
| Pruebas | Unitarias del lector y planificador; integración en base desechable (repetición idempotente, varios grupos); E2E `importador` |
| Fase | 3D |
