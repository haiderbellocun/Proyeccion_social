# ProySocial · Actualización del piloto público con nueve perfiles

Estado: **implementado y ensayado en local. NADA ejecutado en GCP ni en Cloud SQL.** Cada bloque de comandos espera tu autorización.

- Proyecto `it-fab-contenido-edu-3` · región `us-east1` · servicio `proysocial-piloto` (misma URL) · instancia `proysocial-piloto-sql` · base `proysocial_piloto`.
- No se crean servicios, URLs, bases ni invitaciones. Se actualiza la base existente (migraciones + siembra idempotente) y se despliega una revisión nueva del mismo servicio.

## 1. Qué cambia

### Modo explícito de pruebas públicas: `DEMO_PRUEBAS_PUBLICAS=true`

Es un modo nuevo del acceso de demostración que ya existe. Los modos con clave, público de solo lectura y `DEMO_OPEN` siguen funcionando igual.

| Aspecto | Comportamiento |
|---|---|
| Acceso | Cualquiera con el enlace ve **nueve tarjetas** (equipo administrativo y docentes) y entra con **un clic**, sin clave, sin Google, sin invitación. |
| Perfiles | Lista cerrada: `admin`, `coordinacion`, `gestor`, `analista`, `auxiliar` (rol **pasante**) y los cuatro docentes originales, todos `@proysocial.local`. Ningún otro correo obtiene sesión (403), aunque exista en la base. |
| Permisos | Los **reales** del rol: el backend aplica `permisos.js`, el alcance de gestor/analista/pasante y la denegación por defecto en cada petición. Solo el administrador técnico aprueba u observa entregables. |
| Escrituras permitidas | Las que el rol permite: asignar responsables (coordinación y admin), reportar entregables (docentes), revisar (admin), crear y editar usuarios sintéticos (admin), etc. |
| Escrituras bloqueadas en el servidor (403) | Toda eliminación (`DELETE`); activar, editar, clonar o transicionar semestres; importación masiva; actualización masiva de plantillas; procesamiento de correos. |
| Gestión de usuarios | Solo correos `@proysocial.local`. Documentos de identidad **ficticios** (deben empezar por `00999`). De los nueve perfiles no se cambia el correo, el rol ni el estado. |
| Documento de identidad (R6) | En este modo se muestra según el permiso del rol (completo o enmascarado), porque todos son ficticios. En los demás modos sigue oculto. |
| Aviso | En el acceso y, de forma **permanente**, en todas las pantallas: **ENTORNO DE PRUEBAS — DATOS FICTICIOS**, con «Cambiar de perfil». |
| Abuso | 600 peticiones a `/auth/demo/*` y 120 sesiones por IP cada 15 min (3000 sesiones globales); **300 escrituras por IP y 3000 globales** cada 15 min → 429 con `Retry-After`. Los límites viven en memoria, por instancia. |
| Auditoría | Cada escritura, **permitida o rechazada**, queda en Cloud Logging como JSON: `evento=pruebas_publicas_escritura`, usuario, rol, método, ruta sin parámetros, estado e IP resumida (HMAC). Nunca el cuerpo ni la IP en claro. Además: `auditoria_eventos` (responsables, usuarios, documento) y el historial de asignaciones. |
| Otras bases | El servidor **no arranca** si la base conectada no es exactamente `proysocial_piloto`, o si hay `DATABASE_URL`, `DEMO_OPEN`, `DEMO_PUBLIC_READONLY`, `DEV_LOGIN_ENABLED=true`, `EMAIL_ENABLED=true` o un `JWT_SECRET` corto. En Cloud Run, la revisión nueva falla y el tráfico sigue en la anterior. |
| Datos reales | Si aparece un usuario fuera de `@proysocial.local` o con Google vinculado, el acceso público y las sesiones abiertas se apagan solos (se revisa cada minuto). |
| Servicios externos | Correo apagado de forma obligatoria. Sin Google. Sin acceso de desarrollo (`/auth/dev` → 404). |

Modo de solo lectura como respaldo: con los nueve perfiles en la base, `DEMO_PUBLIC_READONLY=true` (sin `DEMO_PRUEBAS_PUBLICAS`) sigue funcionando y no escribe. Sirve para congelar el piloto al terminar las pruebas.

### Archivos

**Modificados:**
- `backend/src/config/demo.js`: modo, bloqueos, validación de usuarios y resumen de IP.
- `backend/src/middleware/auth.js`: límite de escrituras y controles de usuarios.
- `backend/src/routes/demoAuth.js`: nueve perfiles, orden por rol y etiquetas.
- `backend/src/routes/auth.js`: entorno y permisos efectivos.
- `backend/src/services/permisos.js`: documento en pruebas.
- `backend/src/index.js`: guarda de arranque y bitácora.
- `backend/scripts/migrate.js`: nuevo `--verificar`, de solo lectura.
- `backend/package.json`.
- `src/app/pages/Login.tsx`, `src/app/pages/login-b2.css`, `src/app/config/auth.ts`, `src/app/components/b2/B2Shell.tsx`, `src/app/components/b2/b2.css`.

**Nuevos:**
- `backend/scripts/piloto-pruebas-seed.js`
- `backend/scripts/piloto-respaldo-verificar.mjs`
- `backend/scripts/pruebas-publicas-humo.mjs`
- `backend/test/pruebas-publicas.test.js`
- `backend/test/integration/pruebas-publicas.integration.test.js`
- `e2e/suites/pruebas-publicas-ui.mjs`
- este documento

La propuesta anterior (servicio QA con invitaciones) se retiró del árbol. Queda recuperable en `git stash list` como `proysocial-qa-invitaciones-descartado-2026-12-02`.

## 2. Semestre: hallazgos y decisión pendiente

La copia local del piloto, que se usó para el ensayo, tiene cuatro semestres:

| Código | Fechas | Semanas | Activo | Observación |
|---|---|---|---|---|
| 2026A | 10-feb → 01-jun-2026 | 16 | no | semestre anterior |
| 2026B | 24-ago → 13-dic-2026 | 16 | no | contiene **todos** los grupos (16, 17, 18) e iniciativas de los docentes |
| 2027B | 29-oct → 31-oct-2026 | 4 | **sí** | creado en pruebas: dura 3 días y ya terminó; sin grupos ni datos |
| 2506A | 19-oct → 31-dic-2026 | 10 | no | código inválido creado en pruebas; sin datos |

En la nube el paso 4 (simulación) muestra el estado real antes de cambiar nada.

**Período adecuado: 2026B.** Es el único semestre donde los cinco perfiles originales tienen grupos, iniciativas, entregables e historial. La siembra lo activa (`--activar-semestre=2026B`) sin borrar 2027B ni 2506A, que quedan inactivos, y **no reasigna a nadie**. En el ensayo, la verificación automática confirmó lo siguiente para cada docente: el grupo, las iniciativas, los entregables y el historial son idénticos antes y después. Hoy es la semana 15 de 16.

**Decisión 1, fin del período:** 2026B termina el **13-dic-2026**. A partir de ese día la aplicación trata el semestre como cerrado: no admite asignar responsables (R2 responde 409) y el avance acumulado se muestra como cerrado. Si la evaluación va a durar más, añade `--extender-semestre-hasta=AAAA-MM-DD`. Solo amplía la fecha de fin y recalcula las semanas; queda auditado. En el ensayo, con `2027-01-31`, 2026B pasó de 16 a 23 semanas y el resto de datos no cambió.

**Decisión 2, Laura Gómez:** Laura no tiene grupo en ningún semestre, y ya era así en la nube («sin evidencia»). Por eso no aparece en el seguimiento: el gestor solo ve a Andrés y el filtro «sin analista» solo muestra a María. Con `--asignar-grupo-laura=18`, la siembra le asigna el grupo 18 (Antiguo 24h, el mismo tipo que el suyo) con el servicio de la aplicación, que deja historial y motivo. Solo se aplica si no tiene grupo. Efecto visible: Laura aparece en el seguimiento con todos los entregables anteriores a hoy como vencidos (estado «Crítico»). Sin la opción, Laura no cambia.

## 3. Siembra idempotente (`backend/scripts/piloto-pruebas-seed.js`)

- **Guardas:**
  - `PILOTO_PRUEBAS_SEED=1`.
  - Base exactamente `proysocial_piloto` y confirmada con `--confirmar-base`.
  - Migraciones fase28, fase29 y fase30 aplicadas.
  - Solo usuarios `@proysocial.local` sin Google.
  - Deben existir los cinco originales.
- **Qué agrega:**
  - Coordinación Prueba, Gestor Prueba, Analista Prueba y Auxiliar Prueba (pasante).
  - Documentos ficticios para los cuatro docentes, solo si no tienen uno.
  - Responsables en el semestre activo: gestor → Andrés y Laura; analista → Andrés y Carlos; pasante → Carlos.
  - Todo queda auditado.
- **Qué no hace:**
  - No borra nada.
  - No cambia correos, roles ni grupos de los originales.
  - No reemplaza una asignación vigente distinta.
- **Protección:** una sola transacción. Si alguna tabla pierde filas o cambia la información de un docente original, revierte todo.
- **`--simular`:** ejecuta todo, muestra antes y después y revierte.
- **Resultado del ensayo:** `usuarios` 5 → 9, `docente_responsables` 0 → 5, `auditoria_eventos` 0 → 14. Ninguna otra tabla cambió. La segunda ejecución no agregó nada.

## 4. Validación local realizada

Ensayo sobre una **copia** del `proysocial_piloto` local en un PostgreSQL 18.6 desechable (Docker, 127.0.0.1:55432), con los roles del piloto: `proysocial_migrator` es propietario y migra, y `proysocial_app` ejecuta. El servidor corrió en `NODE_ENV=production` con la compilación hecha como en la imagen. Los mismos scripts y la misma guarda se usarán contra Cloud SQL.

| Paso / prueba | Resultado |
|---|---|
| Guarda de Cloud SQL (`piloto-cloudsql-guarda.js`) | GUARDA OK |
| Respaldo `pg_dump` + `piloto-respaldo-verificar.mjs` | 22/22 tablas coincidentes |
| `migrate.js --verificar` → fase29 + fase30 → `--verificar` | 35 aplicadas, 2 pendientes → 37 aplicadas, 0 pendientes |
| `piloto-grants.sql` reaplicado | OK. `proysocial_app` opera sobre las tablas nuevas. |
| Siembra: simulación, aplicación y repetición | OK. Idempotente. Los originales quedan intactos. |
| Humo `pruebas-publicas-humo.mjs --escritura` (nueve perfiles y seis mejoras, escrituras permitidas y prohibidas) | **57/57** (con y sin grupo para Laura) |
| Integración `pruebas-publicas` (guardas de arranque, apagado automático, límite de escrituras, permisos, respaldo de solo lectura) | **5/5** |
| E2E `pruebas-publicas-ui` (nueve clics, aviso permanente, cambio de perfil, R2/R4/R5, 1440/1280/820/390 px) | **39/39**, dos veces seguidas (un fallo intermitente de tiempos antes de añadir el diagnóstico) |
| Unitarias | 93/93 |
| Regresión: integración `demo` (con clave) / `demo-publico` | 9/9 · 11/11 |
| Regresión: integración protegida / aislada | 121/121 · 30/30 |
| Regresión E2E: `demo-publico-ui` / `demo-ui` / `roles-ui` | 35/35 · 60/60 · 54/54 |
| `tsc` · `vite build` | OK |

Datos y secretos: el selector no devuelve ids, fotos ni documentos. `/health` no revela la base. La compilación no incluye `/auth/dev`. La bitácora no contiene cuerpos de petición, documentos ni IP.

## 5. Permisos IAM de la cuenta que ejecuta

| Operación | Rol mínimo |
|---|---|
| Ver servicio y revisiones; desplegar y mover tráfico | `roles/run.admin` (o `run.developer`) + `roles/iam.serviceAccountUser` sobre la cuenta de servicio de ejecución |
| Subir la imagen | `roles/artifactregistry.writer` en el repositorio `proysocial-piloto` |
| Respaldo bajo demanda y lista de bases | `roles/cloudsql.editor` (restaurar: `roles/cloudsql.admin`) |
| Proxy hacia Cloud SQL | `roles/cloudsql.client` |
| Ver versiones de secretos (sin leer su valor) | `roles/secretmanager.viewer` |
| Leer la bitácora | `roles/logging.viewer` |

## 6. Comandos (CMD de Windows) — NO ejecutar sin autorización

Orden recomendado. Las migraciones son aditivas y la revisión actual sigue funcionando con ellas. La siembra va **después** de desplegar la revisión nueva sin tráfico: la revisión actual en solo lectura solo admite cinco usuarios, así que, en cuanto se agreguen los nuevos perfiles, su acceso público se apaga solo hasta mover el tráfico. Así esa ventana dura minutos.

Dos ventanas CMD: **A** para el proxy y **B** para todo lo demás.

### 0. Variables y verificación de solo lectura (ventana B)

```bat
gcloud auth login
set PROJECT=it-fab-contenido-edu-3
set REGION=us-east1
set SERVICE=proysocial-piloto
set INSTANCE=proysocial-piloto-sql
set URL_PILOTO=https://proysocial-piloto-806151784585.us-east1.run.app
set PG_BIN=C:\Program Files\PostgreSQL\18\bin

gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="yaml(status.url,status.latestReadyRevisionName,status.traffic,spec.template.spec.serviceAccountName,spec.template.spec.containers[0].image,spec.template.spec.containers[0].env,spec.template.metadata.annotations)"
for /f "delims=" %r in ('gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format^="value(status.latestReadyRevisionName)"') do set REV_ANTERIOR=%r
echo Revision anterior: %REV_ANTERIOR%
gcloud sql databases list --instance %INSTANCE% --project %PROJECT%
gcloud secrets versions list proysocial-piloto-db-password --project %PROJECT% --format="table(name,state,createTime)"
gcloud secrets versions list proysocial-piloto-jwt-secret --project %PROJECT% --format="table(name,state,createTime)"
```

Comprobar antes de seguir:
- `env` tiene `PGDATABASE=proysocial_piloto`, `INSTANCE_CONNECTION_NAME`, sin `DATABASE_URL`, y `EMAIL_ENABLED` distinto de `true`.
- `PGPASSWORD` y `JWT_SECRET` son `secretKeyRef`.
- La versión que referencia el servicio (`latest` o un número) aparece en estado **ENABLED**.
- La revisión vigente está sirviendo, lo que prueba que el secreto de PostgreSQL funciona; la revisión nueva lo reutiliza sin cambios.
- Anotar si la instancia tiene **solo** la base `proysocial_piloto`. Esto condiciona el paso 10.

### 1. Respaldo

```bat
gcloud sql backups create --instance %INSTANCE% --project %PROJECT% --description "antes-nueve-perfiles"
gcloud sql backups list --instance %INSTANCE% --project %PROJECT% --limit 3
```

Anotar el ID con estado **SUCCESSFUL**. Respaldo lógico verificable, con el proxy (ventana **A**):

```bat
"%USERPROFILE%\Downloads\cloud-sql-proxy.exe" it-fab-contenido-edu-3:us-east1:proysocial-piloto-sql --port 55432
```

Ventana **B** (la contraseña se pide sin eco y solo vive en esta ventana):

```bat
cd /d C:\app_Proyec_social\backend
set PGHOST=127.0.0.1
set PGPORT=55432
set PGDATABASE=proysocial_piloto
set PGUSER=proysocial_migrator
set DATABASE_URL=
set INSTANCE_CONNECTION_NAME=
for /f "usebackq delims=" %p in (`powershell -NoProfile -Command "$s = Read-Host 'Contrasena de proysocial_migrator' -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "PGPASSWORD=%p"
node scripts\piloto-cloudsql-guarda.js
mkdir C:\respaldos-proysocial 2>nul
"%PG_BIN%\pg_dump" -Fc --no-owner --no-privileges -f C:\respaldos-proysocial\proysocial_piloto-antes-nueve-perfiles.dump
node scripts\piloto-respaldo-verificar.mjs C:\respaldos-proysocial\proysocial_piloto-antes-nueve-perfiles.dump
```

Seguir solo con **GUARDA OK** y «respaldo COMPLETO y coincidente».

### 2. Verificación de migraciones

```bat
node scripts\migrate.js --verificar
```

Esperado: `Aplicadas: 35 · pendientes: 2` (solo `fase29_roles_responsables.sql` y `fase30_documento_identidad.sql`). Si aparece cualquier otra pendiente, **detenerse**.

### 3. Aplicación controlada de migraciones

```bat
set PROYSOCIAL_APLICAR_FASE29=1
set PROYSOCIAL_APLICAR_FASE30=1
node scripts\migrate.js
node scripts\migrate.js --verificar
"%PG_BIN%\psql" -v ON_ERROR_STOP=1 -q -f scripts\sql\piloto-grants.sql
set PROYSOCIAL_APLICAR_FASE29=
set PROYSOCIAL_APLICAR_FASE30=
```

Esperado: `Aplicada: fase29…`, `Aplicada: fase30…`, y luego `Aplicadas: 37 · pendientes: 0`. Cada migración es una transacción: si falla, se revierte sola y no se registra.

### 5. Construcción Docker (raíz del repositorio; antes, el commit de estos cambios)

```bat
cd /d C:\app_Proyec_social
set REPO=us-east1-docker.pkg.dev/%PROJECT%/proysocial-piloto/proysocial
for /f %c in ('git rev-parse --short HEAD') do set COMMIT=%c
set IMG=%REPO%:nueve-perfiles-%COMMIT%
docker build --secret id=npm_ca,src=%NPM_CA_PEM% --build-arg VITE_API_URL= --build-arg VITE_GOOGLE_CLIENT_ID= -t %IMG% .
```

`NPM_CA_PEM` es la ruta del certificado de npm que ya usas (secreto de compilación; no queda en la imagen). Si la imagen actual del paso 0 está en otro repositorio, usa ese `REPO`.

### 6. Docker push

```bat
gcloud auth configure-docker us-east1-docker.pkg.dev --quiet
docker push %IMG%
```

### 7. Nueva revisión sin tráfico (misma URL; etiqueta `pruebas`)

```bat
gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --image %IMG% --no-traffic --tag pruebas --update-env-vars "DEMO_ENABLED=true,DEMO_PRUEBAS_PUBLICAS=true,EMAIL_ENABLED=false,DEV_LOGIN_ENABLED=false" --remove-env-vars "DEMO_PUBLIC_READONLY,DEMO_OPEN"
gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="yaml(status.traffic)"
```

- Los demás valores se conservan: secretos (`PGPASSWORD`, `JWT_SECRET`), instancia de Cloud SQL, cuenta de servicio y límites.
- Copia la URL con `tag: pruebas` y ejecuta `set URL_PRUEBAS=<esa url>`.
- Si la revisión no queda lista, es la guarda de arranque. Revisa el motivo con:

```bat
gcloud logging read "resource.type=cloud_run_revision AND resource.labels.service_name=proysocial-piloto AND severity>=ERROR" --project %PROJECT% --limit 20 --freshness 30m
```

### 4. Creación de los nuevos usuarios sintéticos (ventana B, con el proxy)

Primero la simulación (no cambia nada), con las opciones decididas en §2:

```bat
cd /d C:\app_Proyec_social\backend
set PILOTO_PRUEBAS_SEED=1
node scripts\piloto-pruebas-seed.js --confirmar-base=proysocial_piloto --activar-semestre=2026B --simular
```

Revisar la tabla de semestres, los «Cambios por tabla» y que los docentes originales sean idénticos. Después, aplicar exactamente las mismas opciones sin `--simular`. Ejemplo con las dos opciones de §2:

```bat
node scripts\piloto-pruebas-seed.js --confirmar-base=proysocial_piloto --activar-semestre=2026B --extender-semestre-hasta=2027-01-31 --asignar-grupo-laura=18
set PILOTO_PRUEBAS_SEED=
set PGPASSWORD=
```

Después de esto se puede cerrar el proxy (ventana A).

### 8. Verificación de los nueve perfiles (en la URL etiquetada, antes del tráfico)

```bat
cd /d C:\app_Proyec_social
set PILOTO_URL=%URL_PRUEBAS%
node backend\scripts\pruebas-publicas-humo.mjs
node backend\scripts\pruebas-publicas-humo.mjs --escritura
set PRUEBAS_URL=%URL_PRUEBAS%
node e2e\suites\pruebas-publicas-ui.mjs
```

Todas las líneas deben ser OK. `--escritura` hace operaciones reales **reversibles**: asigna y retira un analista a María, y reescribe un documento ficticio y un enlace con el mismo valor. El E2E es opcional; necesita Chrome y unos 1,5 GB de RAM libres.

### 9. Mover el tráfico de la URL existente

```bat
gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --to-latest
set PILOTO_URL=%URL_PILOTO%
node backend\scripts\pruebas-publicas-humo.mjs
gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --remove-tags pruebas
```

Bitácora de las pruebas:

```bat
gcloud logging read "resource.type=cloud_run_revision AND resource.labels.service_name=proysocial-piloto AND jsonPayload.evento=pruebas_publicas_escritura" --project %PROJECT% --limit 50 --freshness 1d
```

### 10. Recuperación ante fallos

| Situación | Acción |
|---|---|
| Falla un paso antes del 7 | Nada que revertir para los usuarios: la revisión actual sigue sirviendo. Una migración fallida se revierte sola (transacción). |
| La revisión nueva no arranca | Cloud Run mantiene el tráfico en `%REV_ANTERIOR%`. Corregir y volver al paso 5. |
| La siembra falla | Revierte sola (una transacción). Se puede repetir: es idempotente. |
| Falla el humo en la URL etiquetada | No mover tráfico. Mientras tanto, la URL pública responde «acceso deshabilitado» si ya se sembró. Opción: restaurar la base (abajo) o corregir y redesplegar. |
| Problema después de mover el tráfico (aplicación) | `gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --to-revisions %REV_ANTERIOR%=100`. Con nueve usuarios en la base, la revisión anterior mantiene su acceso público **apagado** (por diseño) hasta restaurar la base. |
| Apagar las escrituras públicas al instante, sin volver atrás | `gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --update-env-vars "DEMO_PRUEBAS_PUBLICAS=false,DEMO_PUBLIC_READONLY=true"` (nueve perfiles, solo lectura). |
| Apagar todo el acceso público | `gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --update-env-vars DEMO_ENABLED=false` |
| Restaurar la base al estado previo | Si la instancia contiene **solo** `proysocial_piloto` (paso 0): `gcloud sql backups restore <ID_DEL_PASO_1> --restore-instance=%INSTANCE% --project %PROJECT%`. Sobrescribe la instancia completa y requiere `roles/cloudsql.admin`. Luego, tráfico a `%REV_ANTERIOR%`. Si la instancia contiene otras bases, **no** usar esa restauración: avísame y preparo la restauración lógica desde el `.dump` verificado. |
| Sesiones comprometidas | Nueva versión de `proysocial-piloto-jwt-secret` y redespliegue: invalida todas las sesiones. |

## 7. Riesgos y notas

- Los límites de abuso son **por instancia**: con `max-instances` = N, el límite efectivo es N veces mayor. `--max-instances 1` los vuelve exactos, a cambio de capacidad.
- Los cambios de un visitante los ven todos. No hay restablecimiento automático ni público. Para volver al estado inicial: restaurar la base (paso 10) y repetir la siembra.
- El acceso de un clic es una función exclusiva de este piloto con datos ficticios. **No es** autenticación institucional, y Google OAuth no se toca.
- Los nombres de los docentes del piloto están guardados sin tildes («Andres Torres», «Maria Rodriguez»), igual que antes.
- El panel de coordinación muestra el botón «Importar matriz» aunque su rol no tiene ese permiso. Es un detalle previo de la interfaz (82f9ddd): el servidor rechaza la importación a coordinación (403) y, en este entorno, a cualquier perfil. Se puede ocultar en una entrega posterior.
