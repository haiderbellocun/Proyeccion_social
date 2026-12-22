# Flujo de revisión preliminar, preaprobación y aprobación definitiva (fase 4)

| | |
|---|---|
| Fecha | 22-dic-2026 |
| Rama | `feat/ajustes-proysocial-diciembre-2026`, sobre `fc87c09` (fase 3) |
| Estado | **Fase PARCIAL.** Auditoría y diseño completos. La máquina de transiciones está implementada como funciones puras **sin conectar**. **La persistencia requiere una migración (`fase31`) que no se creó ni se ejecutó: pendiente de autorización** (§6) |
| No cambia | Rutas, permisos efectivos, interfaz, indicadores, API institucional, notificaciones, esquema |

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

### 3.2 Diagrama del flujo propuesto (flujo habilitado)

```
borrador ──enviar (docente)──▶ enviado[n] ──preaprobar (pasante, envío n)──▶ preaprobado[n]
   ▲                              │                                             │
   └──editar / retirar────────────┘ (la preaprobación se invalida)              ├─aprobar (analista, envío n)──▶ aprobado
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

**Con el flujo deshabilitado**, `transicionRevision` delega exactamente en `transicionAdmin` (comprobado caso por caso en las pruebas) y la preaprobación responde 409 FLUJO_DESHABILITADO. Las acciones del docente no cambian: editar un enviado o preaprobado lo devuelve a borrador, y el reenvío crea `n+1`.

### 3.4 Matriz de permisos efectivos con el flujo HABILITADO (propuesta)

| Capacidad | Permiso | admin | coordinación | gestor | analista | pasante | docente |
|---|---|---|---|---|---|---|---|
| Consultar evidencias | `revision.consultar` | ✔ | ✔ | ✔¹ | ✔¹ | ✔¹ | solo las propias |
| Preaprobar | `revision.preliminar` | ✔ | — ² | — ² | — | **✔¹** | — |
| Aprobar definitivamente | `revision.aprobar` (nuevo) | ✔ | — ² | — ² | **✔¹** | — | — |
| Devolver con observaciones (preaprobado) | `revision.observar` | ✔ | — ² | — ² | **✔¹** | — ³ | — |
| Reabrir un aprobado | `revision.reabrir` (nuevo; hoy `revision.decidir`) | ✔ | — | — | — | — | — |
| Modificar fechas y entregables | `fechas.modificar`, `entregables.modificar` | ✔ | ✔ | ✔¹ | — | — | — |

¹ Con alcance (docentes asignados vigentes) y solo el semestre activo. ² Pendiente de ratificación. ³ Extensión diseñada (`observarSinPreliminar`), apagada.

- **Con el flujo DESHABILITADO** se conserva exactamente la fase 3: solo el administrador decide, sin pasos intermedios.
- Para no habilitar la aprobación del analista mientras el flujo está apagado, las capacidades nuevas se evalúan como `puede(rol, permiso) && flujoActivo`. La matriz `PERMISOS` sigue siendo una sola; no se crea otro RBAC.
- El administrador técnico respeta las mismas transiciones y no tiene bypass.
- **Separación de funciones propuesta:** quien preaprueba no aprueba el mismo envío (409 MISMO_REVISOR). Pendiente de ratificación: hoy el administrador tiene ambas capacidades.

## 4. Habilitación controlada

- **Mecanismo:** no existe una tabla de configuración. Se reutiliza el patrón existente de banderas por variable de entorno del backend (`EMAIL_ENABLED`, `DEMO_ENABLED`, compuertas `PROYSOCIAL_APLICAR_*`).
- **Variable:** `PROYSOCIAL_FLUJO_PREAPROBACION=true`. Ausente equivale a deshabilitado.
- **Flujo activo** = variable verdadera **y** columnas de `fase31` presentes (comprobadas con `estadoEsquema`, como en la fase 3) **y** `auditoria_eventos` presente (fase29).
  - Con la variable activa pero sin el esquema: el flujo sigue apagado y se registra una advertencia. Nunca hay un estado a medias.
- Se expone al frontend en `/auth/me` como `flujos.preaprobacion`. El backend lo vuelve a comprobar en cada transición.
- **Desplegar el código no activa nada.** No se define la variable en ningún entorno remoto.

## 5. Transacciones, concurrencia y auditoría (diseño de la conexión)

Una transacción por decisión, en `entregableWorkflowService`:

1. `SELECT … FROM proyecto_entregables WHERE id = $1 FOR UPDATE`. La fila serializa revisores simultáneos y el reenvío del docente.
2. **Ya dentro de la transacción y con la fila bloqueada:**
   - se vuelve a autorizar con `autorizarRecurso` (fase 3): usuario activo, permiso, asignación vigente, semestre activo y recurso;
   - así una revocación que llega entre la carga de la pantalla y la decisión se respeta → 404.
3. `clasificarRevision` + `transicionRevision` con el `envio_numero` que **envía el cliente**. Ese número se compara con `num_envios` de la fila bloqueada: si difiere, 409 VERSION_DESACTUALIZADA. Esto impide aprobar una evidencia recién modificada o una decisión basada en un estado viejo.
4. La segunda aprobación concurrente encuentra `aprobado` y queda sin cambios, sin evento duplicado. Una preaprobación duplicada también es idempotente.
5. `UPDATE` de la fila:
   - **preaprobar:** `preaprobado_por`, `preaprobado_en = NOW()`, `preaprobado_envio = num_envios`;
   - **aprobar u observar:** igual que hoy;
   - **reabrir:** limpia `preaprobado_*`.
6. `registrarEvento` (`entregable_eventos`, tipo `preaprobacion`, `aprobacion` u `observacion`) con la instantánea de evidencias **y** `auditar` (`auditoria_eventos`, acción `revision.preaprobar`, `revision.aprobar`, `revision.observar` o `revision.reabrir`).
   - `entidad_id` = id del entregable.
   - `detalle` = `{rol, docente_id, semestre, plantilla_id, envio_numero, evidencias_ids, estado_anterior, estado_nuevo, comentario/motivo, tipo_revision, correlacion}`.
   - `correlacion` se toma de `x-request-id` si existe; ya hay un precedente en `integraciones/auditoria.js`.
7. Si falla cualquier escritura → ROLLBACK. No hay transición sin auditoría.

Observar y reabrir exigen motivo; preaprobar admite un comentario opcional. Nada se borra: las preaprobaciones invalidadas permanecen en ambos historiales.

## 6. Migraciones y compuertas

| Hecho | Detalle |
|---|---|
| Orden del ejecutor | Lista explícita en `scripts/migrate.js`, terminada en `fase30_documento_identidad.sql`. Siguiente número libre: **fase31** |
| Compuertas | fase28, fase29 y fase30 exigen `PROYSOCIAL_APLICAR_FASE2x`. Sin la variable, el ejecutor **se detiene** en esa migración y no aplica las posteriores |
| Estado remoto conocido | fase29 y fase30 están pendientes en los entornos remotos (no se consultaron: no se conectó a bases remotas) |
| Esquema local | `proysocial_test` y las bases aisladas tienen hasta fase30. `app_proyecion` tiene 37 pendientes y **no** se toca |

**Propuesta exacta, NO creada:** `backend/migrations/fase31_revision_preliminar.sql`.

```sql
-- Fase 31 · Revisión preliminar (preaprobación). Aditiva: no cambia estado_revision ni datos existentes.
ALTER TABLE proyecto_entregables
  ADD COLUMN IF NOT EXISTS preaprobado_por   INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS preaprobado_en    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS preaprobado_envio INTEGER;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pe_preaprobacion') THEN
    ALTER TABLE proyecto_entregables ADD CONSTRAINT chk_pe_preaprobacion CHECK (
      (preaprobado_en IS NULL AND preaprobado_envio IS NULL AND preaprobado_por IS NULL)
      OR (preaprobado_en IS NOT NULL AND preaprobado_envio IS NOT NULL AND preaprobado_envio >= 1)
    );
  END IF;
END $$;

-- Colas de la bandeja (pendientes de revisión preliminar o definitiva) sin recorrer aprobados históricos.
CREATE INDEX IF NOT EXISTS idx_pe_revision_en_curso
  ON proyecto_entregables (estado_revision, preaprobado_envio) WHERE estado_revision = 'enviado';
```

- **Tablas afectadas:** solo `proyecto_entregables`: 3 columnas nulas, 1 CHECK y 1 índice parcial. `entregable_eventos` (tipo sin CHECK) y `auditoria_eventos` no cambian.
- **Dependencias:**
  - funcional: fase29 (roles analista y pasante, alcance, auditoría);
  - de orden: va después de fase30 y no se aplica hasta abrir fase29 y fase30;
  - **se recomienda que fase31 también tenga compuerta** (`PROYSOCIAL_APLICAR_FASE31`): se agrega a `migrationFiles` y `migracionesConCompuerta`;
  - no se reordenan ni se modifican migraciones aplicadas.
- **Datos históricos:**
  - las columnas nacen en NULL;
  - **ningún aprobado se convierte en preaprobado** y no se crean revisiones preliminares ficticias;
  - los aprobados conservan su validez y su historial;
  - los `enviado` pendientes al activar el flujo entran en la cola de revisión preliminar (decisión a ratificar; la alternativa es que el administrador cierre la cola antes de activar).
- **Reversión segura:**
  1. Apagar `PROYSOCIAL_APLICAR_FASE31`/`PROYSOCIAL_FLUJO_PREAPROBACION`: el código vuelve al flujo anterior de inmediato y las columnas se ignoran.
  2. Opcionalmente, `DROP INDEX idx_pe_revision_en_curso; ALTER TABLE proyecto_entregables DROP CONSTRAINT chk_pe_preaprobacion, DROP COLUMN preaprobado_por, DROP COLUMN preaprobado_en, DROP COLUMN preaprobado_envio;` y borrar su fila de `schema_migrations`.
  - Se pierde solo la marca vigente: el historial completo queda en `entregable_eventos` y `auditoria_eventos`.
- **Sin interrupción:** primero la migración aditiva (el código actual la ignora); después, el código con la bandera apagada; por último, la activación local y piloto.

## 7. Bandeja de revisión (diseño)

- La pantalla actual se amplía; no es una aplicación nueva.
- **Filtro `estado`** con valores derivados: `pendiente_preliminar` (enviado sin preaprobación vigente), `preaprobado`, `observado` y `aprobado`.
- **Vista por defecto según el perfil:** el pasante ve su cola preliminar y el analista los preaprobados.
- **Columnas nuevas:** quién preaprobó y cuándo (un solo `LEFT JOIN usuarios`, sin N+1) y los días pendientes de revisión definitiva (`preaprobado_en` contra hoy en Bogotá).
- **Escuela:** sale de `programas.escuela_id` (fase18) cuando el docente tiene programa. **Programa:** donde esté disponible, sin depender de REQ-07.
- Se mantienen paginación, búsqueda y filtros.
- **Botones según el perfil:** el pasante ve «Preaprobar» y nunca «Aprobar»; el analista ve «Aprobar» y «Devolver con observaciones» solo sobre preaprobados; gestor y coordinación no ven decisiones.
- El cliente envía `envio_numero` con cada decisión.

## 8. Experiencia del docente (diseño)

- Etiquetas derivadas (`etiquetaRevisionDocente`, implementada): «Pendiente de envío», «Enviado · en revisión preliminar», «Preaprobado · en revisión definitiva», «Observado» y «Aprobado».
- Texto de ayuda: «Preaprobado no es una aprobación definitiva».
- El historial del docente muestra la preaprobación (sin el nombre del pasante, por decidir) y las observaciones.
- Diseño B2, sin rediseño.

## 9. Indicadores canónicos

Con la opción C, un preaprobado **es** `estadoEfectivo = 'enviado'`. Las reglas exigidas se cumplen sin tocar las fórmulas:

- no incrementa el avance real ni el cumplimiento (solo cuenta aprobado);
- sí cuenta como reportado (`sqlReportado` y `reportado` lo incluyen);
- no se duplica (es la misma fila);
- el semáforo y los consolidados ponderados no cambian;
- `no_aplica` no cambia.

Cambios **aditivos** del contrato `indicadores` v1:

- `preaprobados`, hoy reservado en `null`, pasa a ser un conteo;
- `pendientes_revision_preliminar` + `pendientes_revision_definitiva` = `en_revision` (este se conserva).

`emailService` y las notificaciones de vencidos no cambian, porque un preaprobado sigue siendo `enviado`.

## 10. API institucional

- `estado` **no cambia**: un preaprobado sigue publicándose como `enviado`, y la enumeración `ESTADOS_ENTREGABLE` se mantiene. No hay cambio incompatible.
- Propuesta aditiva, **pendiente de autorización** porque cambia el contrato publicado:
  - en el resumen de seguimiento: `preaprobados`, `pendientes_revision_preliminar` y `pendientes_revision_definitiva`;
  - en el detalle del entregable: `revision_preliminar: { preaprobado: boolean, fecha }`;
  - **sin** la identidad de quien revisó.

## 11. Notificaciones (diseño)

- Se reutiliza el modelo **derivado** de `GET /docente/:id/notificaciones`: preaprobada, aprobada y observada salen del estado y de las fechas de la fila.
  - Así no hay duplicados por reintentos ni por concurrencia: no hay inserciones.
- Para revisores (nueva evidencia enviada o reenviada, preaprobada pendiente de decisión), la cola derivada de la bandeja hace de aviso. No hay correos nuevos.
- Si se requieren avisos persistentes, una fila de `notificaciones` con `referencia_tipo = 'entregable_evento'` y `referencia_id` = id del evento, insertada en la misma transacción. El bloqueo de fila garantiza un evento por transición.
- No se envían correos reales en pruebas (`EMAIL_ENABLED` apagado) y no se activan envíos en remoto.

## 12. Pruebas

- **Implementadas** (`backend/test/flujoRevision.test.js`, 7 pruebas):
  - clasificación ligada al envío (9 y 30);
  - flujo deshabilitado idéntico al anterior (26);
  - transiciones permitidas (2, 4 y 7);
  - transiciones prohibidas (5, 11 y el rechazo del 6 en la transición);
  - versión desactualizada (9 y 16);
  - idempotencia (15);
  - reapertura que invalida la preliminar (28);
  - etiquetas del docente.
- **Pendientes hasta autorizar fase31** (requieren persistencia): 1-8, 10, 12-14, 17-25, 27 y 29-30 en integración contra PostgreSQL (`proysocial_test` y bases aisladas), y el E2E `roles-ui` con pasante y analista.

## 13. Decisiones institucionales pendientes

1. Autorizar la migración `fase31` (opción C) y su compuerta.
2. ¿El pasante puede devolver con observaciones desde la revisión preliminar? (Extensión apagada.)
3. ¿Gestor y coordinación preaprueban, aprueban u observan?
4. Separación de funciones: ¿quien preaprueba puede aprobar el mismo envío? (Propuesta: no.)
5. Qué pasa con los `enviado` pendientes al activar el flujo: ¿entran en la cola preliminar o se cierran antes?
6. ¿El docente ve quién preaprobó?
7. Campos aditivos en la API institucional.
8. La calificación numérica sigue sin definir (no se implementa).
