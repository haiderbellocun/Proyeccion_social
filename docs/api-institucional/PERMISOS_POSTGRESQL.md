# ProySocial · API institucional: permisos PostgreSQL del usuario de integración

Fuente única: `backend/scripts/integracion-grants.js`. `scripts/integracion-rol.js --accion=permisos` usa el mismo plan.

Estado: **corregido y probado en local. NO aplicado en Cloud SQL.**

## 1. Corrección (2026-12-11)

Antes de aplicar los permisos en `proysocial_piloto` se revisó cada consulta de las 22 operaciones de v1:

| Tabla | Antes | Ahora | Motivo |
|---|---|---|---|
| `entregable_eventos` | SELECT de toda la tabla | **Sin acceso** | `/eventos` está fuera de v1 y ninguna consulta de v1 la lee. Su `detalle` (JSONB) contiene URL y `drive_id` |
| `entregable_evidencias` | SELECT de toda la tabla | SELECT **solo de 12 columnas de metadatos** | `GET /evidencias` no publica `url`, `url_clave`, `drive_id` ni `titulo` |
| `docente_grupo_matriz` | SELECT de toda la tabla | SELECT **por columna** | v1 no usa `evidencia` (JSONB de la migración), `motivo_cierre` ni los datos de auditoría |
| `docente_responsables` | SELECT de toda la tabla | SELECT **por columna** | v1 no usa `motivo` ni `motivo_cierre`, que son texto libre |
| `usuarios` | SELECT por columna | Sin cambios | Conserva `tipo_documento` y `numero_documento`. Siguen excluidos `google_sub`, `foto_url`, `ultimo_acceso` y `link_drive` |

**Ajuste de código necesario:** `tablaLegible()` (`src/integraciones/db.js`) usaba `has_table_privilege(…, 'SELECT')`, que da **falso** cuando el permiso es por columna. Con eso, `docente_responsables` y `docente_grupo_matriz` habrían quedado como no disponibles: respuestas 503 y semestres asociados incompletos. Ahora usa `has_any_column_privilege`, que es verdadero tanto con permiso de tabla como por columna.

## 2. Plan de GRANT corregido (para `proysocial_piloto`)

Lo ejecuta `proysocial_migrator`, dueño de las tablas, con `integracion-rol.js --accion=permisos`. Ese comando omite los tres `ALTER ROLE` porque ya se aplicaron al crear el rol.

```sql
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "proysocial_integracion_piloto";   -- también retira permisos por columna
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "proysocial_integracion_piloto";
REVOKE ALL ON SCHEMA public FROM "proysocial_integracion_piloto";
REVOKE ALL ON DATABASE "proysocial_piloto" FROM "proysocial_integracion_piloto";
GRANT CONNECT ON DATABASE "proysocial_piloto" TO "proysocial_integracion_piloto";
GRANT USAGE ON SCHEMA public TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."semestres" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."escuelas" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."programas" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."grupos_matriz" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."plantilla_entregables" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."docente_entregable_excepciones" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."proyectos" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."proyecto_docentes" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."proyecto_semanas" TO "proysocial_integracion_piloto";
GRANT SELECT ON TABLE public."proyecto_entregables" TO "proysocial_integracion_piloto";
GRANT SELECT ("id", "nombre", "apellido", "correo", "rol", "estado", "programa_id", "regional", "tipo_docente", "grupo_matriz_id", "creado_en", "tipo_documento", "numero_documento") ON TABLE public."usuarios" TO "proysocial_integracion_piloto";
GRANT SELECT ("id", "entregable_id", "docente_id", "proyecto_id", "plantilla_id", "semestre", "tipo_enlace", "estado", "envio_numero", "creado_por", "creado_en", "reemplazada_en") ON TABLE public."entregable_evidencias" TO "proysocial_integracion_piloto";
GRANT SELECT ("id", "docente_id", "grupo_id", "vigente", "desde", "hasta", "origen", "certeza") ON TABLE public."docente_grupo_matriz" TO "proysocial_integracion_piloto";
GRANT SELECT ("id", "docente_id", "responsable_id", "tipo", "semestre", "vigente", "inicio", "fin", "asignado_por", "cerrado_por", "creado_en", "actualizado_en") ON TABLE public."docente_responsables" TO "proysocial_integracion_piloto";
```

Ninguna sentencia toca `entregable_eventos` ni las tablas excluidas. Tampoco hay INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ni CREATE. El plan se ejecuta en una sola transacción.

Antes de mostrar el plan, el script valida que existan todas las columnas: si falta una, se detiene y no aplica nada.

## 3. Revisión tabla por tabla

| Tabla | Permiso | Columnas que v1 no usa | ¿Sensibles? | Decisión |
|---|---|---|---|---|
| `semestres`, `escuelas`, `programas`, `grupos_matriz` | Tabla | — | No | Tabla completa |
| `proyectos`, `proyecto_docentes`, `proyecto_semanas` | Tabla | — | No (título y descripción de iniciativas, publicados) | Tabla completa |
| `plantilla_entregables` | Tabla | `importacion_id`, `origen_*`, `semana_original`, `numero_original` | No | Tabla completa; su única columna sensible (`enlace_referencia`) la necesita la matriz (§4) |
| `docente_entregable_excepciones` | Tabla | `creado_por`, `creado_en`, `actualizado_en` | No | Tabla completa; sus columnas sensibles las necesita la matriz (§4) |
| `proyecto_entregables` | Tabla | `descripcion`, `creado_en`, `problema_acceso_en` | No | Tabla completa; sus columnas sensibles las necesita la matriz (§4) |
| `usuarios` | Columnas | `google_sub`, `foto_url`, `ultimo_acceso`, `link_drive` | Sí | Excluidas |
| `entregable_evidencias` | Columnas | `url`, `url_clave`, `drive_id`, `titulo` | Sí | Excluidas |
| `docente_grupo_matriz` | Columnas | `evidencia`, `motivo_cierre`, `creado_por`, `creado_en`, `cerrado_por`, `cerrado_en` | Sí (`evidencia`, `motivo_cierre`) | Excluidas |
| `docente_responsables` | Columnas | `motivo`, `motivo_cierre` | Sí (texto libre) | Excluidas |
| `entregable_eventos` | **Ninguno** | Toda la tabla | Sí (`detalle`, `comentario`) | Sin acceso |
| Notificaciones, correos, `auditoria_eventos`, importaciones, actualizaciones masivas, cambios e incidencias de grupos, `schema_migrations` | **Ninguno** | — | Sí / internos | Sin acceso (como antes) |

Las tablas con permiso de tabla completa cuyas columnas no usadas no son sensibles se dejaron así a propósito. Pasarlas a permiso por columna no reduce exposición y haría que cualquier columna nueva rompiera la API sin aviso.

## 4. Campos internos que deben leerse para calcular la matriz

Los entregables y todos los indicadores salen de la misma consulta del panel: `matrizService.loadMatrixForDocentes`, que también usa el portal del piloto. Para no duplicar ni alterar esa fórmula, el usuario de integración debe poder leer estas columnas. **La API no publica su contenido**, solo derivados:

| Columna | Para qué se lee | Qué se publica |
|---|---|---|
| `proyecto_entregables.url_evidencia` | Contar enlaces y distinguir `borrador` de `no_iniciado` | `evidencias_registradas` (número) |
| `proyecto_entregables.comentario_revision` | Saber si hay observación del revisor | `tiene_comentario_revision` (booleano) |
| `proyecto_entregables.actividad_reportada`, `descripcion_reporte` | Decidir si un reporte sin enviar es `borrador` | Solo el `estado` calculado |
| `proyecto_entregables.justificacion_exencion` | Está en la consulta compartida del panel | Nada (solo `evidencia_exenta`, booleano) |
| `docente_entregable_excepciones.motivo`, `enlace_referencia_override` | Están en la consulta compartida del panel | Nada |
| `docente_entregable_excepciones.entregable_override`, `descripcion_evidencia_override` | Texto personalizado del entregable | Se publican como `entregable` y `descripcion_evidencia`, igual que la plantilla |
| `plantilla_entregables.enlace_referencia` | Está en la consulta compartida del panel | Nada |

Lista en código: `CAMPOS_INTERNOS_MATRIZ` (`integracion-grants.js`). Las pruebas comprueban que siguen siendo legibles.

**Riesgo residual y posible endurecimiento:** con acceso directo a PostgreSQL usando este usuario, se podrían leer esos textos y `url_evidencia`. Nadie tiene ese acceso salvo el servicio: la contraseña vive solo en Secret Manager y la red pasa por el conector de Cloud SQL. Para quitar `justificacion_exencion`, `motivo`, `enlace_referencia` y `enlace_referencia_override` habría que crear una variante de la consulta solo para la integración, sin tocar la del panel. Queda propuesto para una versión posterior, con su propia prueba de igualdad con el panel. `url_evidencia` y los textos del reporte sí son imprescindibles para calcular los estados igual que el panel.

## 5. Pruebas (PostgreSQL real, base temporal)

En `test/integration/integraciones.integration.test.js`:

| Prueba | Qué comprueba |
|---|---|
| Plan corregido | Sin `entregable_eventos`; las cuatro tablas por columna con exactamente las columnas autorizadas; sin privilegios de escritura |
| Columnas excluidas | `SELECT` de cada columna excluida, `SELECT *`, `SELECT id/COUNT(*)/detalle FROM entregable_eventos` → `permission denied`; `has_column_privilege` falso para `url` y `drive_id` |
| Metadatos autorizados | Lectura de todas las columnas autorizadas, de `tipo_documento`/`numero_documento` y de los campos internos de la matriz; `tablaLegible` verdadero con permiso por columna; verificación de arranque sin problemas |
| Transición | Un rol con el GRANT anterior al que se reaplica el corregido pierde eventos, `url` y `motivo`, y conserva los metadatos |
| Equivalencia | Dos apps, una con el GRANT anterior y otra con el corregido, sobre los mismos datos: más de 150 peticiones de las **22 operaciones**, con paginación, filtros, detalles, 404 y búsqueda por documento, dan respuestas **idénticas** (solo se ignoran `meta.generado_en` y `correlacion_id`) |

## 6. Verificación tras aplicar en Cloud SQL

Conectado como `proysocial_migrator` (proxy), sin leer datos:

```sql
SELECT has_table_privilege('proysocial_integracion_piloto', 'entregable_eventos', 'SELECT')                    AS eventos,      -- false
       has_any_column_privilege('proysocial_integracion_piloto', 'entregable_eventos', 'SELECT')               AS eventos_col,  -- false
       has_column_privilege('proysocial_integracion_piloto', 'entregable_evidencias', 'url', 'SELECT')        AS url,          -- false
       has_column_privilege('proysocial_integracion_piloto', 'entregable_evidencias', 'drive_id', 'SELECT')   AS drive_id,     -- false
       has_column_privilege('proysocial_integracion_piloto', 'entregable_evidencias', 'estado', 'SELECT')     AS estado,       -- true
       has_column_privilege('proysocial_integracion_piloto', 'usuarios', 'numero_documento', 'SELECT')        AS documento,    -- true
       has_column_privilege('proysocial_integracion_piloto', 'usuarios', 'google_sub', 'SELECT')              AS google_sub;   -- false
```

Después, `integracion-rol.js --accion=verificar` (como el rol) debe responder `APTO`.
