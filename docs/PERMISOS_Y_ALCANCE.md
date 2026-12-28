# Permisos y alcance de acceso (fase 3)

| | |
|---|---|
| Fecha | 22-dic-2026 |
| Rama | `feat/ajustes-proysocial-diciembre-2026` (sobre `f74d508`, fase 2) |
| Estado | Implementado y probado en local, **sin commit**. **La política requiere ratificación institucional** (§10). **Efectiva solo donde fase29 esté aplicada** (§8) |
| Alcance | Sin migraciones nuevas, sin cambios en la API institucional, sin preaprobación, sin cambios en la máquina de estados de los entregables |

> No se creó un segundo RBAC. La matriz `PERMISOS` de `backend/src/services/permisos.js` sigue siendo la única fuente de verdad; esta fase le añade capacidades y una autorización por recurso reutilizable. `src/app/config/permisosUi.ts` solo nombra, para la interfaz, el permiso que exige el servidor.

---

## 1. Auditoría del sistema actual

| Elemento | Estado encontrado |
|---|---|
| Roles en PostgreSQL | `usuarios.rol` con `CHECK chk_usuarios_rol (rol IN ('admin','coordinacion','gestor','analista','pasante','docente'))` (fase29). Sin fase29 el CHECK original solo admite `admin` y `docente`. No hay ENUM |
| Usuarios con varias responsabilidades | Un usuario tiene **un** rol. Puede ser responsable de muchos docentes (`docente_responsables`, una fila vigente por docente + tipo + semestre). No puede ser gestor y analista a la vez |
| Relación responsable → docentes | `docente_responsables (docente_id, responsable_id, tipo ∈ {analista, gestor, pasante}, semestre, vigente, inicio/fin, motivo, asignado_por, cerrado_por)`, historial inmutable con triggers. El alcance de un perfil es el conjunto de docentes asignados de forma **vigente** en el semestre activo y con `tipo = rol` |
| Escuela, programa, regional | No existe un modelo de alcance por escuela, programa o regional. Coordinación tiene alcance global (institucional). Ver §10 |
| Autenticación | `middleware/auth.js`: JWT HS256; rol y **estado se releen de la base en cada petición** (`estado = 'activo'`): un usuario inactivo o un cambio de rol surten efecto en la siguiente petición |
| Autorización `/admin` | `guardiaAdmin` (rol administrativo → permiso de la ruta por `RUTAS_ADMIN` con denegación por defecto → semestre → alcance por id de docente en la ruta o en `?docente_id=` → filtros de responsables) |
| Autorización `/docente` | `requireRole("docente","admin")` + `router.param` (`id`, `docenteId` = el propio; `proyectoId`, `entregableId` resueltos a la pertenencia en la base). Correcto; sin cambios |
| `/admin/importaciones` | `requireRole("admin")` antes del parser de 18 MB. Sin cambios |
| API institucional | Servidor separado (`src/integraciones/`), OIDC, solo lectura, permisos propios por cliente. **No se modificó** |
| Frontend | `routes.tsx` → `RequierePermiso` con `PANTALLAS_ADMIN`; menús y atajos con `puedeAbrir`; acciones con `puedeHacer(ACCIONES)` |
| Auditoría existente | `auditoria_eventos` (fase29, **inmutable** por trigger, escritor `usuariosService.auditar`) para usuarios y responsables; `entregable_eventos` para el flujo de entregables |
| Exportaciones | No existe ningún endpoint ni función de exportación (frontend o backend). `reportes.exportar` está declarado sin uso |

### 1.1 Acciones que respondían 403 (antes de la fase 3)

- **Pasante:** toda la bandeja de revisión (`/admin/reportes-revision*`).
- **Coordinación y gestor:** cualquier ajuste de fechas o de entregables de un docente (`PUT/DELETE …/excepcion`), porque solo existía `sistema.administrar`.
- **Perfiles con alcance:** pantallas globales (`panel.global`), escrituras, decisiones, administración y cualquier `?semestre=` distinto del activo.

## 2. Matriz ANTERIOR (HEAD `f74d508`)

| Permiso | admin | coordinación | gestor | analista | pasante |
|---|---|---|---|---|---|
| seguimiento.consultar, docentes.consultar, iniciativas.consultar | ✔ | ✔ | ✔¹ | ✔¹ | ✔¹ |
| revision.consultar | ✔ | ✔ | ✔¹ | ✔¹ | — |
| seguimiento.historico, panel.global | ✔ | ✔ | — | — | — |
| responsables.consultar | ✔ | ✔ | ✔¹ | ✔¹ | — |
| responsables.asignar | ✔ | ✔ | — | — | — |
| documento.ver / ver_parcial | ✔ / — | ✔ / — | — / ✔ | — / ✔ | — |
| revision.decidir (aprobar **y** observar) | ✔ | — | — | — | — |
| ajuste individual (fechas/entregable) | ✔ (`sistema.administrar`, sin auditoría) | — | — | — | — |
| usuarios, semestres, sistema, notificaciones | ✔ | — | — | — | — |

¹ Con alcance: docentes asignados de forma vigente en el semestre activo. El docente no tiene permisos administrativos.

## 3. Matriz EFECTIVA en la fase 3

| Capacidad | Permiso | admin | coordinación | gestor | analista | pasante |
|---|---|---|---|---|---|---|
| Realizar seguimiento / consultar indicadores del alcance | `seguimiento.consultar` | ✔ | ✔ | ✔¹ | ✔¹ | ✔¹ |
| Consultar docentes / iniciativas | `docentes.consultar`, `iniciativas.consultar` | ✔ | ✔ | ✔¹ | ✔¹ | ✔¹ |
| **Consultar evidencias** (bandeja de revisión, historial) | `revision.consultar` | ✔ | ✔ | ✔¹ | ✔¹ | **✔¹ (nuevo)** |
| Consultar semestres anteriores | `seguimiento.historico` | ✔ | ✔ | — | — | — |
| Consultar reportes y consolidados institucionales | `panel.global` | ✔ | ✔ | — | — | — |
| Consultar reportes de sus docentes | `seguimiento.consultar` (consolidado del alcance) | ✔ | ✔ | ✔¹ | ✔¹ | ✔¹ |
| Gestionar asignaciones | `responsables.asignar` | ✔ | ✔ | — | — | — |
| **Modificar fechas** (ajuste individual) | `fechas.modificar` (nuevo) | ✔ | **✔²** | **✔¹²** | — | — |
| **Modificar entregables** (texto, evidencia esperada, enlace, iniciativa del ajuste) | `entregables.modificar` (nuevo) | ✔ | **✔²** | **✔¹²** | — | — |
| Restablecer un ajuste (volver a la plantilla) | `sistema.administrar` | ✔ | — | — | — | — |
| Aprobar definitivamente | `revision.decidir` | ✔ | — | — | — | — |
| Observar | `revision.observar` (nuevo, separado) | ✔ | — | — | — | — |
| Reabrir un aprobado | `revision.decidir` | ✔ | — | — | — | — |
| Revisión preliminar | `revision.preliminar` (nuevo, **vacío**) | — | — | — | — | — |
| Calificar | `revision.calificar` (nuevo, **vacío**: no existe la función) | — | — | — | — | — |
| Plantillas globales, grupos, usuarios y roles, semestres, catálogos, importaciones, configuración, notificaciones | `sistema.administrar`, `usuarios.gestionar`, `semestres.gestionar`, `notificaciones.admin` | ✔ | — | — | — | — |

² Solo en el **semestre activo**; un entregable **aprobado** no se ajusta (409 `ENTREGABLE_APROBADO`: primero la reapertura del administrador técnico); motivo obligatorio; **auditado en la misma transacción** (§6). El administrador técnico conserva su capacidad anterior (también sobre aprobados y semestres anteriores), ahora auditada.

**Restricción de aprobación conservada:** solo el administrador técnico aprueba, observa o reabre. No se habilitó ninguna aprobación nueva.

## 4. Matriz OBJETIVO para la fase 4 (histórico del diseño; la implementación de la fase 4B está en §11)

| Capacidad | Permiso | admin | coordinación | gestor | analista | pasante |
|---|---|---|---|---|---|---|
| Revisión preliminar (estado «preaprobado», REQ-06) | `revision.preliminar` | ✔ | por confirmar | por confirmar | — | ✔¹ |
| Aprobar definitivamente (solo después de la revisión preliminar) | `revision.decidir` | ✔ | por confirmar | por confirmar | ✔¹ | — |
| Observar | `revision.observar` | ✔ | por confirmar | ✔¹ | ✔¹ | por confirmar |
| Calificar | `revision.calificar` | ✔ | por confirmar | ✔¹ | ✔¹ | — |
| Modificar fechas / entregables | `fechas.modificar`, `entregables.modificar` | ✔ | ✔ | ✔¹ | — | — |

Implementado en la fase 4B con un permiso propio `revision.aprobar` (no `revision.decidir`) y sin ampliar a gestor ni coordinación: ver §11.

## 5. Autorización por recurso (IDOR/BOLA)

`permisos.js` incorpora `relacionDeRecurso(db, tipo, id)` y `autorizarRecurso(db, req, tipo, id)`. El identificador se resuelve **en PostgreSQL** a su docente o docentes y a su semestre **antes** de autorizar. No se usa ningún `docente_id`, escuela o programa enviado por el cliente como prueba.

| Tipo | Relación usada | Semestre |
|---|---|---|
| `entregable` | `COALESCE(e.docente_id, p.docente_responsable_id)` vía `proyecto_semanas` → `proyectos` | `grupos_matriz.semestre` de su plantilla (sin plantilla: no atribuible → no se expone a perfiles limitados) |
| `evidencia` | `entregable_evidencias` → entregable | igual que el entregable |
| `proyecto` | responsable + colaboradores (`proyecto_docentes`) | perfiles limitados: con **actividad en el semestre activo** (`sqlIniciativaConActividad`, fase 5; si no, 404) |
| `plantilla_docente` | plantilla del grupo **actual** del docente indicado (`usuarios.grupo_matriz_id`) | semestre del grupo |

Reglas: inexistente → `null`; alcance global → sí, salvo un semestre anterior sin `seguimiento.historico`; perfil con alcance → algún docente del recurso asignado y vigente **y** recurso del semestre activo. Fuera de alcance se responde **404**, como antes (no revela si existe). Un permiso faltante sigue siendo **403**.

Se aplica además, dentro del manejador y no solo por patrón de URL, en estas rutas:

- `GET /reportes-revision/:id/historial`
- `PUT /reportes-revision/:id`
- `POST /reportes-revision/:id/reabrir`
- `GET /proyectos/:id/docentes`
- `PUT /docentes/:docenteId/plantillas/:plantillaId/excepcion`

## 6. Auditoría de modificaciones operativas

Mecanismo existente reutilizado: `auditoria_eventos` (fase29, inmutable) mediante `usuariosService.auditar`, **dentro de la misma transacción** que el cambio. Si la auditoría falla, no se guarda el ajuste.

| Campo exigido | Dónde queda |
|---|---|
| Usuario responsable | `actor_id` |
| Rol | `detalle.rol` |
| Fecha y hora | `creado_en` (TIMESTAMPTZ) |
| Docente afectado | `detalle.docente_id`; `entidad_id = "docente:plantilla"` |
| Semestre | `detalle.semestre` |
| Recurso modificado | `entidad = 'docente_entregable_excepcion'`, `detalle.recurso`, `detalle.plantilla_id`, `detalle.campos` |
| Valor anterior / nuevo | `detalle.anterior` (null si no había ajuste) / `detalle.nuevo` |
| Motivo | `detalle.motivo` (obligatorio) y `detalle.motivo_anterior` |

Acciones registradas: `ajuste_individual.guardar` (con `detalle.tipo` = fechas, entregable, fechas_y_entregable o sin_cambios) y `ajuste_individual.restablecer`. Con perfiles distintos del administrador técnico, si `auditoria_eventos` no existe (fase29 pendiente) se responde 503 `AUDITORIA_NO_DISPONIBLE`. En la práctica esos perfiles no pueden existir sin fase29.

**Brecha identificada (sin resolver en esta fase):** no hay pantalla para consultar la auditoría. Se consulta con SQL de solo lectura. Proponer una vista de solo lectura para el administrador técnico en una fase posterior (sin tablas nuevas).

## 7. Semestres

| Perfil | Política efectiva |
|---|---|
| Administrador técnico | Todos, incluidos históricos |
| Coordinación | Todos los históricos (alcance institucional) |
| Gestor, analista, pasante | **Solo el semestre activo** y solo sus docentes asignados |
| Docente | Sin cambios: su propio historial según las reglas existentes |

Mecanismos comprobados (perfiles limitados):

- Un `?semestre=` explícito anterior, futuro o inexistente, `todos`, `*`, un valor inválido o en minúsculas (`2087b`) → **403** `SEMESTRE_NO_AUTORIZADO`.
- Sin parámetro, con `?semestre=` vacío o con solo espacios → **semestre activo**. **Corregido SEG-3:** la bandeja de revisión ya no devuelve otros semestres.
- Acceso directo por identificador a un recurso de otro semestre → **404**.
- Indicadores y reportes del alcance (`/admin/seguimiento`) → solo el semestre activo.
- Exportaciones: no existen.

La interfaz ya no ofrece «Todos los semestres» a estos perfiles.

## 8. Migraciones

**No se creó ninguna migración.** Todo usa el esquema existente: CHECK de roles, `docente_responsables` y `auditoria_eventos` de fase29, y `docente_entregable_excepciones` de fase19.

**Dependencia crítica:** coordinación, gestor, analista y pasante, el alcance y la auditoría existen solo donde **fase29** esté aplicada. fase29 y fase30 siguen siendo compuertas pendientes en los entornos remotos; no se aplicaron ni se modificaron. El ejecutor corregido en la fase 1 no cambia.

## 9. Pruebas de seguridad

| Caso | Prueba |
|---|---|
| 1-12, 14, 15-17 (unitario), 20, 28 | `backend/test/autorizacion.test.js` (7) y `permisos.test.js` |
| 1-26, 28, 29 contra PostgreSQL | `backend/test/integration/autorizacion-alcance.integration.test.js` (19, en `test:integration:protegidos`) |
| 27 correspondencia frontend ↔ backend | `tests/frontend/permisos-ui.test.ts` (ampliada) |
| 30 API institucional | `npm run test:integraciones` (46, sin cambios) y suites aisladas |
| Interfaz por perfil | E2E `roles-ui.mjs` (57) |

Escalamiento vertical comprobado:

- Coordinación no se cambia el rol a admin: 403, y el rol queda intacto.
- Gestor, analista y pasante no aprueban, no observan, no reabren y no tocan plantillas, grupos, usuarios ni asignaciones.

Escalamiento horizontal comprobado:

- Ids de otro docente, entregable, iniciativa o evidencia, en la ruta, en filtros o en `?reporte=`.
- Responsable sin docentes asignados.
- Revocación: el acceso se pierde en la siguiente petición.
- Usuario inactivo: rechazado en la siguiente petición.

**Pruebas anteriores actualizadas por cambio intencional de política** (ninguna eliminada):

- `permisos.test.js`: el pasante ahora tiene `revision.consultar`.
- `roles-responsables` C2 y C6: lo mismo, más que el pasante sigue sin poder decidir.
- `permisos-ui.test.ts`: el pasante abre Revisión.
- `roles-ui.mjs`: el menú del pasante incluye Revisión, en modo solo consulta.

## 10. Decisiones que requieren ratificación institucional

1. Pasante con acceso de consulta a la bandeja de revisión y a las evidencias de su alcance.
2. Gestor y coordinación modifican fechas y entregables (ajuste individual) solo en el semestre activo y nunca sobre aprobados. Restablecer sigue siendo del administrador técnico.
3. Perfiles limitados restringidos al semestre activo; coordinación con todos los históricos.
4. Coordinación con alcance **institucional global**. Un alcance por escuela, programa o regional no existe en el modelo y requeriría una migración (tabla de ámbito), que no se creó.
5. Matriz objetivo de la fase 4 (§4): quién revisa preliminarmente, quién aprueba, quién observa y quién califica.
6. ~~Las iniciativas no pertenecen a un semestre: un perfil limitado ve las iniciativas de sus docentes asignados aunque hayan empezado en semestres anteriores.~~ **Resuelto en la fase 5:** un perfil limitado solo ve iniciativas con actividad en el semestre activo (periodo que se cruza, semanas o entregables del semestre; las vigentes sin fin conocido no se ocultan). Ver `CALENDARIO_Y_AISLAMIENTO_SEMESTRAL.md` §9.
7. Las cantidades 1 / 3 / 3 / 6 son operativas: no se imponen en el código.

## 11. Fase 4B (preaprobación): implementada, apagada por omisión

Con `PROYSOCIAL_FLUJO_PREAPROBACION` ausente esta matriz efectiva **no cambia** (§3). Con el flujo activo y el esquema compatible (fase29 + fase31) se agregan, en la misma matriz (`PERMISOS_CON_FLUJO_PREAPROBACION` en `permisos.js`; no hay otro RBAC):

| Capacidad | Permiso | admin | coordinación | gestor | analista | pasante |
|---|---|---|---|---|---|---|
| Preaprobar (revisión preliminar del envío vigente) | `revision.preliminar` | ✔ | — | — | — | ✔¹ |
| Aprobar definitivamente (solo un preaprobado, de OTRO revisor) | `revision.aprobar` | ✔ | — | — | ✔¹ | — |
| Observar / «No tengo acceso» (solo un preaprobado) | `revision.observar` | ✔ | — | — | ✔¹ | — |
| Reabrir un aprobado (motivo obligatorio) | `revision.decidir` | ✔ | — | — | — | — |
| Fechas y entregables | `fechas.modificar`, `entregables.modificar` | sin cambios (fase 3) |||||

¹ Docentes asignados de forma vigente y solo el semestre activo (autorización por recurso de la fase 3, revalidada dentro de la transacción).

- **Rutas:** `PUT /admin/reportes-revision/:id` queda con guardia `revision.observar` (capacidad mínima común); el manejador exige `revision.decidir` para aprobar con el flujo apagado y `revision.aprobar` con el flujo activo. Nueva `POST /admin/reportes-revision/:id/preaprobar` → `revision.preliminar`. Con el flujo apagado nadie tiene `revision.preliminar` ni `revision.aprobar` (403); con el flujo solicitado y el esquema incompatible, 503 explícito.
- **Separación de funciones:** quien preaprobó un envío no lo aprueba (409 `MISMO_REVISOR`), aunque cambie de rol; sin excepción para el administrador.
- **Escalamiento comprobado** (integración y E2E): vertical (pasante no aprueba, analista no preaprueba, gestor y coordinación no deciden), horizontal e IDOR/BOLA (otro docente, otro semestre, id inexistente → 404), manipulación de `envio_numero`/`evidencias_ids` (409) y del estado en el frontend (el backend revalida).
- Detalle completo: `docs/FLUJO_PREAPROBACION.md`.

## 12. Fase 5 (calendario y aislamiento semestral)

Sin permisos nuevos ni cambios en la matriz de permisos. Se cierran huecos de alcance en el backend (detalle en `CALENDARIO_Y_AISLAMIENTO_SEMESTRAL.md` §8):

| Ruta | Perfiles limitados (gestor, analista, pasante) | Administración y coordinación (`seguimiento.historico`) |
|---|---|---|
| `/admin/docentes/:id/matriz`, `/matriz-stats`, `/perfil` | Siempre el semestre activo; sin matriz en el activo → vacía con `periodo.motivo` (antes: grupo vigente aunque fuera de un semestre anterior) | `?semestre=` con el historial de grupos (`docente_grupo_matriz`); sin parámetro, como antes |
| `/admin/docentes` (avance e indicadores de la lista) | Semestre activo | Como antes |
| `/admin/proyectos`, `/proyectos/:id/docentes`, `/docentes/:id/iniciativas` | Solo iniciativas con actividad en el semestre activo | Todas |
| `/admin/seguimiento?semestre=<anterior>` | 403 (fase 3) | Incluye a los docentes que cambiaron de grupo (historial) |
| `/docente/:id/matriz?semestre=` | — | El propio docente: sus semestres con matriz, solo lectura; sin matriz → 404 `SEMESTRE_SIN_MATRIZ` |

## 13. Fase 7 (reportes institucionales)

Sin permisos ni roles nuevos. `reportes.exportar`, que ya estaba declarado (administración, coordinación, gestor y analista), pasa a tener rutas:

| Ruta | Permiso | Gestor y analista | Pasante y docente |
|---|---|---|---|
| `GET /admin/informes`, `/admin/informes/semanal`, `/admin/informes/exportar` | `reportes.exportar` | Solo sus docentes asignados y el semestre activo. Otro semestre → 403. Escuela, programa o docente sin asignados → 404. El alcance se aplica **antes** de agregar | 403 |
| `/admin/informes` (pantalla) | `reportes.exportar` (`PANTALLAS_ADMIN`, riel lateral) | Igual | Sin acceso |

- La exportación aplica los mismos filtros y el mismo alcance que la consulta. Lo que está fuera de alcance se rechaza sin generar archivo.
- No existen roles de coordinador de escuela ni de Dirección de Relacionamiento Externo, ni una relación usuario–escuela. El diseño propuesto (`usuario_escuela`, alcance por escuela) está en `REPORTES_INSTITUCIONALES_Y_DOCENTES.md` §9 y **requiere autorización**.
