# Flujo de revisión preliminar, preaprobación y aprobación definitiva (fase 4)

| | |
|---|---|
| Fecha | 22-dic-2026 |
| Rama | `feat/ajustes-proysocial-diciembre-2026`: 4A en `b7ef846`; **4B** (migración, persistencia e implementación) sobre `b7ef846`, sin commit |
| Estado | **Fase 4B implementada y probada de extremo a extremo en el entorno local protegido** (bases desechables con fase31). Flujo **apagado por omisión** (`PROYSOCIAL_FLUJO_PREAPROBACION`). fase31 creada con compuerta propia; **no aplicada** en ninguna base persistente ni remota |
| No cambia (flujo apagado) | Rutas y respuestas existentes, permisos efectivos de la fase 3, interfaz, fórmulas de indicadores, contrato de la API institucional, correos |

---

## 1. Auditoría del flujo actual

### 1.1 Entidad que controla el flujo

`proyecto_entregables` es la **única fuente de verdad** del estado de un reporte. No hay una entidad «reporte» separada: la bandeja de revisión lista filas de `proyecto_entregables`.

| Elemento | Hallazgo |
|---|---|
| Columna de estado | `estado_revision`, con `CHECK (estado_revision IN ('borrador','enviado','observado','aprobado'))` (fase8/fase10). Su DEFAULT histórico es `'enviado'` |
| Estado efectivo | `estadoEfectivo()` (`matrizService.js`) combina `estado_revision` y `completado` y devuelve `no_iniciado`, `borrador`, `enviado`, `observado` o `aprobado`. Una fila histórica con el DEFAULT `'enviado'` y sin envío se clasifica como borrador o no iniciado |
| Vencido | **Derivado** de fechas (`estaVencido`): fecha límite pasada y el docente aún debe actuar (no iniciado, borrador u observado). Nunca se persiste. Se conserva así |
| «Pendiente» | Clasificación de presentación y de la API (no exigible aún). No es un estado |
| Versión de entrega | `num_envios` (se incrementa en cada envío), `fecha_primer_envio`, `fecha_cargue_evidencia` |
| Versiones de evidencia | `entregable_evidencias` (fase26): enlaces `vigente`, `reemplazada` o `retirada` y `envio_numero` |
| Columnas de decisión | `comentario_revision`, `revisado_en`, `aprobado_en`, `problema_acceso_en` (fase27) |
| Máquina de estados | Funciones puras en `matrizService.js`: `transicionDocente` (guardar_borrador, enviar, retirar), `transicionAdmin` (aprobado u observado) y `transicionReapertura` |
| Servicio transaccional | `entregableWorkflowService.js`: `accionDocenteTx`, `aplicarRevisionAdmin` y `reabrirEntregable`. Los tres usan `SELECT … FOR UPDATE` sobre la fila |
| Historial de decisiones | `entregable_eventos` (fase22, más `detalle` JSONB en fase26). `tipo` es VARCHAR(30) **sin CHECK**: envio, reenvio, retiro, aprobacion, observacion, sin_acceso, reapertura. Guarda una instantánea de las evidencias por evento |
| Auditoría institucional | `auditoria_eventos` (fase29, inmutable). Hoy solo para usuarios, responsables y ajustes individuales (fase 3) |
| Notificaciones del docente | `GET /docente/:id/notificaciones` las **deriva** del estado (vencido, observación…) mediante `UNION`. Solo los mensajes del administrador se persisten (`notificaciones`, tipo `mensaje_admin`). El correo diario (`emailService`) también se deriva del estado. Ninguna decisión genera hoy un registro de notificación |
| Edición durante la revisión | Si el docente edita un entregable **enviado**, este vuelve a `borrador` (evento `retiro`) y el reenvío incrementa `num_envios`. Un aprobado está bloqueado |

### 1.2 Endpoints

- **Docente:**
  - `POST/PUT /docente/…/entregables` (guardar y enviar)
  - `PUT /docente/entregables/:id/evidencias`
  - retirar y reenviar
- **Revisión:**
  - `GET /admin/reportes-revision` (paginación `page`/`limit`, búsqueda y filtros)
  - `GET /admin/reportes-revision/:id/historial`
  - `PUT /admin/reportes-revision/:id` (aprobar u observar, «No tengo acceso…»)
  - `POST /admin/reportes-revision/:id/reabrir` (solo admin, con motivo)
- **Matriz del docente** (`/admin/docentes/:id/matriz`, portal del docente) y **API institucional** (`recursos/seguimiento.js`, enumeración `estado` en filtros).

### 1.3 Diagrama del flujo actual

```
no_iniciado ──guardar──▶ borrador ──enviar──▶ enviado ──aprobar (admin)──▶ aprobado
                            ▲  ◀──retirar / editar──┘   │                     │
                            │                           └─observar (admin)─▶ observado
                            │                                                  │
                            └──────────── corregir (sigue observado) ◀─────────┘
                                          observado ──reenviar──▶ enviado
aprobado ──reabrir (admin + motivo)──▶ enviado | observado
vencido = derivado de fechas sobre no_iniciado / borrador / observado
```

### 1.4 Permisos efectivos (fase 3)

`revision.consultar` lo tienen todos los perfiles administrativos, con alcance. `revision.decidir` (aprobar y reabrir) y `revision.observar` son **solo del administrador técnico**. `revision.preliminar` y `revision.calificar` existen vacíos.

### 1.5 Consumidores que dependen de los valores de estado (impacto de un valor nuevo)

Hay unos **20 puntos en el backend** con listas de estados escritas a mano:

- `admin.js`, líneas 196, 198, 213, 762, 858 y 3661
- `docente.js`, líneas 462 y 1028
- `emailService.js:220` (correo de vencidos)
- `historicosService.js:152`
- `indicadores.js:47`
- `matrizService.js`: `sqlReportado` y las líneas 245 y 530
- `evidenciaService.js:223`

A eso se suman **unos 20 archivos del frontend** y la enumeración pública `ESTADOS_ENTREGABLE` de la API institucional. Esto decide el diseño (§3).

## 2. Requisitos del flujo objetivo

`borrador → enviado → preaprobado → aprobado`, `preaprobado → observado` y `observado → enviado`.

- La preaprobación es una revisión preliminar satisfactoria, **no** una aprobación.
- No se permite:
  - preaprobar o aprobar un borrador;
  - aprobar un enviado sin preaprobación;
  - preaprobar un aprobado;
  - decidir sobre una versión distinta de la revisada;
  - reutilizar una preaprobación después de un reenvío.

## 3. Diseño propuesto

### 3.1 Decisión de persistencia (recomendada): la preaprobación es una clasificación de «enviado» en la misma fila

`preaprobado` **no** se agrega como valor de `estado_revision`. Se persiste en **la misma fila**, ligada al envío revisado:

```
preaprobado ⇔ estado_revision = 'enviado' AND preaprobado_envio = num_envios
```

| Criterio | Opción C (recomendada): columnas en la misma fila | Opción A: nuevo valor `'preaprobado'` en el CHECK | Opción B: solo eventos, sin migración |
|---|---|---|---|
| Fuente de verdad | Una (la fila del entregable) | Una | **Dos** (la fila más el registro de eventos): descartada |
| Migración | Sí: 3 columnas y un CHECK aditivos | Sí: cambiar el CHECK, más columnas | No |
| Consumidores afectados | Ninguno se rompe: un preaprobado sigue siendo «enviado» (reportado, no aprobado, no vencido) | Unos 20 del backend, unos 20 archivos del frontend y la API (**contrato incompatible**) | Todos deben consultar eventos |
| Invalidación al reenviar | **Automática**: el reenvío incrementa `num_envios` y la preaprobación anterior deja de coincidir, sin borrarla | Requiere un código explícito | Requiere un código explícito |
| Indicadores | Reglas exigidas por construcción (§9) | Hay que reescribir la clasificación | Igual |
| Reversión | `DROP COLUMN` con el flujo apagado | Requiere reconvertir los datos | No aplica |

### 3.2 Diagrama del flujo (flujo habilitado)

```
borrador ──enviar (docente)──▶ enviado[n] ──preaprobar (pasante, envío n)──▶ preaprobado[n]
   ▲                              │                                             │
   └──retirar (→ borrador) / cambiar la evidencia (sigue enviado[n], vuelve a preliminar)   ├─aprobar (analista, envío n)──▶ aprobado
                                                                                └─observar (analista, motivo)──▶ observado
observado ──corregir + reenviar──▶ enviado[n+1]     (la preaprobación[n] queda en el historial y deja de valer)
aprobado ──reabrir (admin + motivo)──▶ enviado | observado   (se limpia la preaprobación vigente; el historial se conserva)
vencido: sigue derivado de fechas, sin cambios
```

### 3.3 Matriz de transiciones (implementada en `transicionRevision`)

| Estado → acción | preaprobar | aprobar | observar (con motivo) |
|---|---|---|---|
| no_iniciado / borrador | 409 NO_ENVIADO | 409 NO_ENVIADO | 409 NO_ENVIADO |
| enviado[n] | **→ preaprobado[n]** | 409 PREAPROBACION_REQUERIDA | 409 PREAPROBACION_REQUERIDA (extensión `observarSinPreliminar`, **apagada**) |
| preaprobado[n] | sin cambios (idempotente) | **→ aprobado** | **→ observado** |
| observado | 409 ESTADO_INVALIDO | 409 ESTADO_INVALIDO | 409 ESTADO_INVALIDO |
| aprobado | 409 ESTADO_BLOQUEADO | sin cambios (idempotente) | 409 ESTADO_BLOQUEADO |
| envío revisado ≠ envío vigente | 409 VERSION_DESACTUALIZADA | 409 VERSION_DESACTUALIZADA | 409 VERSION_DESACTUALIZADA |
| observar sin motivo | — | — | 400 COMENTARIO_REQUERIDO |

**Con el flujo deshabilitado**, `transicionRevision` delega exactamente en `transicionAdmin` (comprobado caso por caso en las pruebas) y la preaprobación responde 409 FLUJO_DESHABILITADO. Las acciones del docente no cambian: retirar un enviado o preaprobado lo devuelve a borrador; el reenvío crea `n+1`; cambiar la evidencia de un envío preaprobado sin reenviarlo anula la preaprobación (fase 4B, §5).

### 3.4 Matriz de permisos efectivos con el flujo HABILITADO (implementada)

| Capacidad | Permiso | admin | coordinación | gestor | analista | pasante | docente |
|---|---|---|---|---|---|---|---|
| Consultar evidencias | `revision.consultar` | ✔ | ✔ | ✔¹ | ✔¹ | ✔¹ | solo las propias |
| Preaprobar | `revision.preliminar` | ✔ | — ² | — ² | — | **✔¹** | — |
| Aprobar definitivamente | `revision.aprobar` (nuevo) | ✔ | — ² | — ² | **✔¹** | — | — |
| Devolver con observaciones (preaprobado) | `revision.observar` | ✔ | — ² | — ² | **✔¹** | — ³ | — |
| Reabrir un aprobado (motivo obligatorio) | `revision.decidir` (sin cambios) | ✔ | — | — | — | — | — |
| Modificar fechas y entregables | `fechas.modificar`, `entregables.modificar` | ✔ | ✔ | ✔¹ | — | — | — |

¹ Con alcance (docentes asignados vigentes) y solo el semestre activo. ² Fase 3 sin ampliar (ratificación pendiente, §15). ³ Extensión diseñada (`observarSinPreliminar`), apagada.

- **Con el flujo DESHABILITADO** se conserva exactamente la fase 3: solo el administrador decide, sin pasos intermedios.
- Las capacidades nuevas viven en `PERMISOS_CON_FLUJO_PREAPROBACION` (`permisos.js`) y solo se aplican si `flujos.preaprobacion === true` (`puede(rol, permiso, { flujos })`). Con el flujo apagado `revision.preliminar` y `revision.aprobar` no son efectivas para nadie. La matriz sigue siendo una sola; no hay otro RBAC.
- El administrador técnico respeta las mismas transiciones y no tiene bypass.
- **Separación de funciones (implementada):** quien preaprueba no aprueba el mismo envío (409 MISMO_REVISOR), por id de usuario (aunque cambie de rol) y sin excepción para el administrador.

## 4. Habilitación controlada (implementada)

| Pieza | Implementación |
|---|---|
| Variable | `PROYSOCIAL_FLUJO_PREAPROBACION` (`true` o `1`). Ausente = apagado. Mismo patrón que `EMAIL_ENABLED`/`DEMO_ENABLED`. Documentada en `backend/.env.example`; **no** se define en ningún `.env` real ni en entornos remotos |
| Módulo | `backend/src/services/flujoPreaprobacion.js`: `flujoSolicitado`, `esquemaPreaprobacion`, `estadoFlujo`, `flujosActivos`, `exigirFlujoCoherente`, `informarEstadoFlujo` |
| Comprobación del esquema | `docente_responsables` y `auditoria_eventos` (fase29), registro de fase29 y fase31 en `schema_migrations`, las 3 columnas y las 2 restricciones de fase31. Solo se cachea el resultado compatible; el incompatible se revisa cada 30 s |
| Sin la variable | **No se consulta la base** para decidir el flujo; ninguna consulta toca columnas de fase31 (compatible con esquemas anteriores: probado en `proysocial_test` y en una base desechable `--sin-fase31`) |
| Variable + esquema incompatible | **Activación rechazada de forma explícita:** al arrancar se registra «ACTIVACIÓN RECHAZADA…» con lo que falta; `/auth/me` publica `flujos.preaprobacion_incompatible: true`; las decisiones (`PUT`, `POST …/preaprobar`, `POST …/reabrir`) responden **503 `FLUJO_ESQUEMA_INCOMPATIBLE`** (también desde la guardia cuando el permiso denegado es una capacidad del flujo). Las lecturas siguen el comportamiento anterior. Nunca se decide con un flujo distinto del pedido |
| Variable + esquema compatible | Flujo ACTIVO: capacidades nuevas efectivas, colas nuevas, validación de envío y separación de funciones |
| Frontend | `/auth/me` → `flujos: { preaprobacion, preaprobacion_incompatible }`; `ProtectedRoute` lo guarda en la sesión; `permisosUi.flujoPreaprobacionActivo/Incompatible`. La interfaz solo decide qué ofrecer: el backend vuelve a validar todo |

Desplegar el código **no** activa nada. Aplicar fase31 **tampoco**: hace falta además la variable.

## 5. Transacciones, concurrencia y auditoría (implementadas)

`decidirRevisionConFlujo` (`entregableWorkflowService.js`), una transacción por decisión:

1. `BEGIN`.
2. Resolver (sin bloquear) el docente y el semestre del entregable (`relacionDeRecurso`).
3. **Bloquear `FOR SHARE` las filas de `usuarios` del actor y del docente, ordenadas por id.** El actor debe estar activo y su rol **actual** (no el del token) debe tener el permiso con el flujo activo → si no, 403 `USUARIO_INACTIVO` / `SIN_PERMISO`.
4. Bloquear el entregable `FOR UPDATE` y comprobar que su docente no cambió (si cambió → 409 `CONFLICTO_CONCURRENTE`).
5. Perfiles con alcance: semestre activo y asignación **vigente** del tipo de su rol (`docente_responsables`) → si no, 404 (sin revelar existencia).
6. Clasificar y aplicar `transicionRevision` con el `envio_numero` que envía el cliente → 409 si el envío o el estado cambiaron.
7. Si el cliente envía `evidencias_ids`, deben coincidir con las evidencias vigentes → 409 `VERSION_DESACTUALIZADA`.
8. Separación de funciones: aprobar un envío preaprobado por el mismo usuario → 409 `MISMO_REVISOR` (por id: vale aunque haya cambiado de rol; sin excepción para el administrador).
9. `UPDATE` de la fila; 10. `entregable_eventos`; 11. `auditoria_eventos`; 12. `COMMIT`. Cualquier error → `ROLLBACK` completo.

**Orden global de bloqueos: `usuarios → proyecto_entregables → docente_responsables`.** Es el mismo que ya usaban el envío del docente (`registrarDesdeMatriz`: docente `FOR UPDATE` → entregable `FOR UPDATE`) y la asignación/revocación de responsables (docente `FOR UPDATE` → `docente_responsables`). La primera versión bloqueaba el entregable antes que al docente: un reenvío simultáneo con una decisión podía interbloquearse (40P01). Se corrigió antes de cerrar la fase y la prueba 15 lo cubre.

| Riesgo | Protección | Prueba |
|---|---|---|
| Doble preaprobación / doble aprobación | Bloqueo de la fila; la segunda ve el estado nuevo: idéntica → `sin_cambios` (sin escribir); contraria → 409 | 14, 18 |
| Reenvío o edición concurrente | Bloqueo de la fila + `envio_numero` + `evidencias_ids`; si gana la aprobación, la edición posterior se rechaza; si gana la edición, la aprobación responde 409 | 15 |
| Revocación concurrente | La decisión espera el bloqueo del docente; después ve la revocación confirmada → 404 | 16 |
| Usuario desactivado / cambio de rol | Autenticación relee rol y estado en cada petición y la transacción relee la fila bloqueada | 10, 23 |
| Estado o envío desactualizado / IDOR | `envio_numero` obligatorio, comparación con la fila bloqueada, `autorizarRecurso` + revalidación del alcance | 11, 12, 23 |
| Fallo de la auditoría | Misma transacción: estado, evento y auditoría se revierten juntos | 17 |
| Solicitud repetida | Decisión idéntica = `sin_cambios`: sin eventos, auditorías ni avisos duplicados | 18, 27 |

**Edición de evidencia de un envío preaprobado sin reenviar.** «Enviar» sobre un entregable ya `enviado` no incrementa `num_envios`, pero sí puede cambiar los enlaces. Si el envío vigente estaba preaprobado y la evidencia cambió, en la misma transacción del docente se anula la marca (`preaprobado_* = NULL`, vuelve a la cola preliminar) y se registra el evento `edicion_evidencia` con `preaprobacion_invalidada`. La revisión preliminar original sigue en `entregable_eventos` y `auditoria_eventos`. Volver a «enviar» sin cambios no invalida nada.

**Auditoría** (`auditoria_eventos`): `actor_id`, `accion` (`revision.preaprobar | aprobar | observar | reabrir`), `entidad = 'proyecto_entregable'`, `entidad_id`, `creado_en` y `detalle = { rol, docente_id, semestre, plantilla_id, entregable_id, envio_numero, evidencias_ids, estado_anterior, estado_nuevo, tipo_revision (preliminar | definitiva | reapertura), comentario, preaprobacion_previa {envio, por}, correlacion }`. `correlacion` = cabecera `x-request-id` validada (`^[A-Za-z0-9._:-]{1,100}$`). Sin datos personales adicionales; no se borra nada.

## 6. Migración `fase31_revision_preliminar.sql` (creada)

```sql
ALTER TABLE proyecto_entregables
  ADD COLUMN IF NOT EXISTS preaprobado_por   INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS preaprobado_en    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS preaprobado_envio INTEGER;
-- chk_pe_preaprobacion_completa: los tres NULL o los tres presentes (sin metadatos parciales)
-- chk_pe_preaprobacion_envio:    preaprobado_envio NULL o entre 1 y num_envios (sin envíos inexistentes)
CREATE INDEX IF NOT EXISTS idx_pe_revision_en_curso ON proyecto_entregables (estado_revision, preaprobado_envio) WHERE estado_revision = 'enviado';
```

- **Aditiva e idempotente.** No agrega `preaprobado` a `estado_revision`; no modifica migraciones anteriores ni datos; todas las filas existentes quedan con las tres columnas en NULL.
- **`ON DELETE RESTRICT`** (cambio respecto del borrador 4A, que proponía `SET NULL`): con `SET NULL`, borrar al revisor rompería `chk_pe_preaprobacion_completa`. Además, cada preaprobación escribe un evento con ese actor, y la guarda del historial ya impide borrar usuarios con historial.
- **Compuerta propia** `PROYSOCIAL_APLICAR_FASE31` (valor exacto `1`). Lista oficial y compuertas en `backend/scripts/migraciones.js` (fuente única para `migrate.js` y las pruebas).
- **Dependencias:** el ejecutor procesa en orden y se detiene en la primera compuerta cerrada: con fase29 o fase30 pendientes, fase31 **no** se aplica aunque tenga su compuerta (código 3, sin cambios). Sin su compuerta, se detiene en fase31.
- **Transaccional:** el archivo y su registro en `schema_migrations` van en una transacción; una falla no deja cambios parciales. Una segunda ejecución no duplica nada. `--verificar` corre en `BEGIN READ ONLY`.
- **Dónde se aplicó:** solo en bases desechables `proysocial_itest_*` (creadas, verificadas por marca y eliminadas por `scripts/test-aislado.js`). **No** en `app_proyecion`, `proysocial_dev`, `proysocial_test` ni Cloud SQL. `proysocial_test` sigue sin fase31 a propósito: es el esquema anterior de compatibilidad.

## 7. Bandeja de revisión (implementada en `ReportReview.tsx`)

- La misma pantalla, sin bandeja paralela. Con el flujo **apagado** no cambia nada (respuesta de la API idéntica, sin campos nuevos).
- Con el flujo **activo**, la API acepta `estado=pendiente_preliminar | preaprobado` y agrega por ítem `estado_operativo` y `preaprobacion { envio_numero, fecha, revisor, dias_pendiente_definitiva }` (`revisor` solo para quien tiene `revision.preliminar` o `revision.aprobar`; un `LEFT JOIN`, sin N+1).
- **Colas (chips):** «Revisión preliminar», «Preaprobados · revisión definitiva», «Problema de acceso», «Observados», «Aprobados», «Todos». Cola inicial: pasante → preliminar; analista → preaprobados.
- **Inspector:** número de envío, revisión preliminar (fecha y revisor autorizado), días pendientes de la decisión definitiva, historial con «Preaprobado · revisión preliminar» y «Aprobado/Observado · revisión definitiva».
- **Botones:** pasante → «Preaprobar…» (solo en la cola preliminar; comentario opcional); analista → «Aprobar definitivamente…», «Solicitar correcciones…», «No tengo acceso…» (solo sobre preaprobados); gestor y coordinación → solo consulta. El cliente envía `envio_numero` y `evidencias_ids`; ante un 409 recarga la bandeja.
- Se mantienen paginación, búsqueda, filtros y diseño B2. Aviso explícito si el flujo está solicitado con un esquema incompatible.

## 8. Experiencia del docente (implementada)

- Estado derivado (no persistido): «Preaprobado» con icono de contorno con marca y, en el cronograma, barra con textura rayada (el aprobado es relleno sólido); un enviado sin preaprobación se nombra «En revisión preliminar». Con el flujo apagado se ve «En revisión», como antes.
- Inspector de la matriz: «Preaprobado · fecha — aún falta la revisión definitiva; todavía no cuenta como aprobado».
- Panel del docente (`EstadoDeEntregable`): «Preaprobado» / «En revisión preliminar».
- Historial del docente: el evento de preaprobación se muestra **sin** la identidad del pasante (actor y `detalle.preaprobacion.por` se ocultan).
- Aviso derivado «Reporte preaprobado…» con clave única `preaprobado:<id>:<envío>` (no se duplica).

## 9. Indicadores canónicos

Fórmulas de la fase 2 **sin cambios** (avance real, cumplimiento, consolidados ponderados, semáforo, `no_aplica`, fecha de corte del backend). Un preaprobado es `enviado`: cuenta como reportado y en revisión, no suma avance ni cumplimiento y no se cuenta dos veces (misma fila).

Solo con el flujo activo se agregan conteos internos: `preaprobados` (vigentes), `pendientes_revision_preliminar` y `pendientes_revision_definitiva`, con `preliminar + definitiva = en_revision`. Con el flujo apagado `preaprobados` sigue en `null` y las otras dos claves no aparecen. Probado por integración (prueba 24): misma cifra en seguimiento con el flujo activo y apagado.

## 10. API institucional

**Sin cambios de contrato.** El recurso de seguimiento carga la matriz con `preaprobacion: false` y `contratoPublicoMetricas` fuerza `indicadores.preaprobados: null` y retira los conteos internos. `estado` sigue publicándose como `enviado` para un preaprobado. Pruebas: `test/integraciones` (46/46), `integraciones:db` (44/44) y la prueba 25. La propuesta aditiva futura (`revision_preliminar: {preaprobado, fecha}` y conteos agregados, sin identidad del revisor) queda **pendiente de autorización**.

## 11. Notificaciones

- **Docente:** el aviso de preaprobación es **derivado** (UNION con clave única y lectura en `notificacion_lecturas`), solo con el flujo activo. Envío, aprobación, observación y reenvío siguen con sus avisos derivados existentes. No hay inserciones: reintentos y concurrencia no duplican (prueba 27).
- **Revisores:** las colas derivadas de la bandeja (con conteos) son el aviso de envío/reenvío y de preaprobación pendiente.
- **Sin correos nuevos** ni envíos externos. `EMAIL_ENABLED` sigue apagado en pruebas.

## 12. Datos existentes, activación y desactivación

| Momento | Comportamiento (probado) |
|---|---|
| Al activar | Aprobados siguen aprobados (fecha intacta; aprobarlos de nuevo = `sin_cambios`); enviados pendientes entran a la cola preliminar; observados y borradores no cambian; ninguna preaprobación ficticia; indicadores sin cambio retroactivo |
| Decisiones con el flujo apagado | El administrador aprueba u observa como antes; **no** se tocan las columnas `preaprobado_*` (la marca, si existía, se conserva como dato) |
| Al desactivar | Comportamiento anterior inmediato; metadatos e historial conservados; nada se borra |
| Al reactivar | Una preaprobación solo vale si `preaprobado_envio = num_envios` y el entregable sigue `enviado`: tras un reenvío, observación o reapertura no se reutiliza. La reapertura limpia la marca aun con el flujo apagado (si las columnas existen) |

## 13. Pruebas de la fase 4B

| Suite | Resultado | Casos |
|---|---|---|
| `backend/test/preaprobacion.test.js` (unidad) | 8/8 | 2 (compuertas fase29/30/31), 4, 5, 24, 25, 26 |
| `backend/test/flujoRevision.test.js` (4A) | 7/7 | transiciones |
| `test/integration/preaprobacion.integration.test.js` — modo completo, base desechable con fase31 (`npm run test:integration:preaprobacion`) | 14/14 | 1, 4, 6–29 |
| Misma suite — modo compatibilidad: base desechable `--sin-fase31` y `proysocial_test` | 1/1 en cada una | 3, 5, 30 |
| `e2e/suites/preaprobacion-ui.mjs` (Chrome, base desechable con fase31) | 37/37 | 28, 29, 30 + vista docente, gestor, 390 px |

## 14. Despliegue futuro y reversión (no ejecutados)

1. Aplicar fase29 y fase30 donde sigan pendientes (decisión ya separada).
2. Desplegar este código con `PROYSOCIAL_FLUJO_PREAPROBACION` **ausente**: comportamiento idéntico al actual, sin consultas a columnas nuevas.
3. Aplicar fase31 con `PROYSOCIAL_APLICAR_FASE31=1` en una ventana controlada (aditiva; el código la ignora mientras el flujo esté apagado). Verificar con `migrate.js --verificar`.
4. Asignar pasantes y analistas en Responsables; vaciar o revisar la cola de enviados pendientes si se decide así.
5. Activar `PROYSOCIAL_FLUJO_PREAPROBACION=true` y reiniciar; confirmar en el registro «Flujo de preaprobación ACTIVO» y en `/auth/me`.

**Reversión:** quitar la variable y reiniciar (inmediato, sin pérdida). No se propone una migración destructiva: las columnas quedan inertes y conservan la marca vigente. Si algún día se retiraran, primero se apaga el flujo y se reinicia, porque el resultado compatible del esquema se cachea por proceso.

## 15. Ratificaciones pendientes

1. Separación de funciones sin excepción para el administrador (implementada así).
2. Enviados pendientes al activar → cola preliminar (implementado así) o cierre previo de la cola.
3. El pasante **no** puede devolver con observaciones ni marcar «No tengo acceso» (extensión `observarSinPreliminar` apagada). Consecuencia: un enlace que el pasante no puede abrir no tiene salida en su perfil; debe escalarse al analista o al administrador.
4. El docente no ve la identidad de quien preaprobó (implementado así).
5. Gestor y coordinación: solo consulta (fase 3, sin ampliar).
6. Campos aditivos en la API institucional (propuesta, no publicada).
7. Calificación numérica: sigue sin definir (no se implementa).
