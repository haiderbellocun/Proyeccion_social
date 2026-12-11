# ProySocial · Despliegue de `proysocial-integraciones-piloto` (modo piloto de integración, datos sintéticos)

Estado: **preparado, NO ejecutado.** Ningún comando de este documento se ha corrido contra GCP. Los ejecuta personalmente el responsable del proyecto, en orden, después de hacer commit de la rama.

Qué se despliega: un servicio Cloud Run **nuevo**, privado, que solo lee la base sintética `proysocial_piloto` con un usuario PostgreSQL de **solo SELECT**. Qué **no** se toca: el servicio `proysocial-piloto`, su URL, su imagen, su cuenta de servicio, su usuario de base de datos, sus secretos y sus nueve perfiles; ninguna otra base de la instancia (SIPRA incluida).

Documentos relacionados: [compatibilidad IAM/OIDC](COMPATIBILIDAD_IAM_OIDC.md) · [inicio rápido para Datos](GUIA_INICIO_RAPIDO.md) · [guía técnica](GUIA_INGENIEROS_DATOS.md).

---

## 0. Nombres y variables (CMD de Windows)

```bat
set PROJECT=it-fab-contenido-edu-3
set PROJECT_NUMBER=806151784585
set REGION=us-east1
set INSTANCE=proysocial-piloto-sql
set CONN=it-fab-contenido-edu-3:us-east1:proysocial-piloto-sql
set DB=proysocial_piloto
set SERVICE=proysocial-integraciones-piloto
set URL=https://proysocial-integraciones-piloto-806151784585.us-east1.run.app
set RUN_SA=proysocial-integ-piloto-run@it-fab-contenido-edu-3.iam.gserviceaccount.com
set LECTOR_SA=proysocial-datos-lector@it-fab-contenido-edu-3.iam.gserviceaccount.com
set DB_ROL=proysocial_integracion_piloto
set SECRET_PG=proysocial-integracion-piloto-pg
set SECRET_CONS=proysocial-integracion-piloto-consumidores
set REPO=us-east1-docker.pkg.dev/it-fab-contenido-edu-3/proysocial-piloto/proysocial
set GRUPO_DATOS=<correo del grupo institucional de Datos, a confirmar con Tecnología>
```

| Recurso | Nombre | Para qué |
|---|---|---|
| Servicio Cloud Run | `proysocial-integraciones-piloto` | API de integración (sin `allUsers`) |
| URL / audiencia | `https://proysocial-integraciones-piloto-806151784585.us-east1.run.app` | URL determinista (nombre + número de proyecto + región). Es la audiencia de los tokens |
| Cuenta de servicio de ejecución | `proysocial-integ-piloto-run@…` | Identidad del servicio: conectar a Cloud SQL y leer sus dos secretos. Nada más |
| Cuenta lectora | `proysocial-datos-lector@…` | La suplantan las personas del grupo de Datos; tiene solo `run.invoker` en el servicio |
| Usuario PostgreSQL | `proysocial_integracion_piloto` | Solo SELECT; sesiones de solo lectura; 8 conexiones máx. |
| Secretos | `proysocial-integracion-piloto-pg` · `proysocial-integracion-piloto-consumidores` | Contraseña del usuario PostgreSQL · lista de consumidores (sin secretos) |
| Imagen | `…/proysocial-piloto/proysocial:integraciones-<commit>` | Misma imagen del proyecto, con comando `node backend/src/integraciones/server.js` |

## 1. Permisos IAM necesarios

### 1.1 Quien despliega (el responsable)

| Operación | Rol mínimo |
|---|---|
| Crear cuentas de servicio y dar permisos sobre ellas | `roles/iam.serviceAccountAdmin` (proyecto) |
| Desplegar el servicio y administrar su IAM | `roles/run.admin` (proyecto) + `roles/iam.serviceAccountUser` sobre `proysocial-integ-piloto-run` |
| Crear secretos y su IAM | `roles/secretmanager.admin` (proyecto) |
| Dar `cloudsql.client` a la cuenta de ejecución | `roles/resourcemanager.projectIamAdmin` (o que lo haga un administrador del proyecto) |
| Subir la imagen | `roles/artifactregistry.writer` en el repositorio `proysocial-piloto` |
| Proxy hacia Cloud SQL | `roles/cloudsql.client` |
| Habilitar la API de credenciales (si no está) | `roles/serviceusage.serviceUsageAdmin` |
| Leer registros | `roles/logging.viewer` (auditoría de IAM: `roles/logging.privateLogViewer`) |
| Base de datos | Contraseña del usuario `postgres` de la instancia (crea el rol) y de `proysocial_migrator` (dueño de las tablas, otorga SELECT) |

### 1.2 Lo que queda concedido al terminar (mínimo privilegio)

| Principal | Rol | Recurso |
|---|---|---|
| `proysocial-integ-piloto-run` (ejecución) | `roles/cloudsql.client` con condición `resource.name == 'projects/it-fab-contenido-edu-3/instances/proysocial-piloto-sql'` | Proyecto |
| `proysocial-integ-piloto-run` | `roles/secretmanager.secretAccessor` | Solo los dos secretos de la integración |
| `proysocial-datos-lector` (lectora) | `roles/run.invoker` | Solo el servicio `proysocial-integraciones-piloto` |
| `group:<grupo de Datos>` | `roles/iam.serviceAccountOpenIdTokenCreator` (solo `getOpenIdToken`) | Solo la cuenta `proysocial-datos-lector` |
| Cada proceso automático (opcional) | `roles/run.invoker` | Solo el servicio |
| `allUsers` / `allAuthenticatedUsers` | **ninguno** | — |

La cuenta lectora **no** tiene llaves JSON ni roles de proyecto. El grupo **no** tiene `run.invoker` directo (una persona con su token propio queda fuera en el borde y, si llegara, la API la rechaza).

## 2. Comprobaciones previas (solo lectura)

Dos ventanas CMD: **A** para el proxy y **B** para todo lo demás. En la ventana B, desde `C:\app_Proyec_social`:

```bat
gcloud auth login
gcloud config set project %PROJECT%
git status
git log -1 --oneline
```

La rama debe estar **commiteada** (la imagen se etiqueta con el commit). Luego, todo de solo lectura:

```bat
:: Estado del piloto ANTES (para comparar al final): revisión, imagen y URL no deben cambiar
gcloud run services describe proysocial-piloto --project %PROJECT% --region %REGION% --format="yaml(status.url,status.latestReadyRevisionName,spec.template.spec.containers[0].image)" > %TEMP%\piloto-antes.yaml
type %TEMP%\piloto-antes.yaml
:: El servicio nuevo NO debe existir todavía
gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="value(status.url)"
:: Instancia, versión y bases (SIPRA no se toca; solo se lista)
gcloud sql instances describe %INSTANCE% --project %PROJECT% --format="value(databaseVersion,settings.tier)"
gcloud sql databases list --instance %INSTANCE% --project %PROJECT%
:: APIs necesarias (iamcredentials es la que permite la suplantación)
gcloud services list --enabled --project %PROJECT% --filter="config.name:(run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com iamcredentials.googleapis.com)"
:: Número de proyecto (debe ser 806151784585, si no, corregir URL)
gcloud projects describe %PROJECT% --format="value(projectNumber)"
```

Diagnóstico de la base (ventana A: proxy; ventana B: contraseña de `proysocial_migrator` sin eco):

```bat
:: Ventana A
"%USERPROFILE%\Downloads\cloud-sql-proxy.exe" %CONN% --port 55432
```

```bat
:: Ventana B
cd /d C:\app_Proyec_social\backend
set PGHOST=127.0.0.1
set PGPORT=55432
set PGDATABASE=proysocial_piloto
set PGUSER=proysocial_migrator
set DATABASE_URL=
for /f "usebackq delims=" %p in (`powershell -NoProfile -Command "$s = Read-Host 'Contrasena de proysocial_migrator' -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "PGPASSWORD=%p"
node scripts\migrate.js --verificar
node scripts\integracion-rol.js --accion=diagnostico --rol=%DB_ROL% --confirmar-base=%DB%
```

Seguir solo si: `migrate.js --verificar` no muestra pendientes (fase29 y fase30 aplicadas), el diagnóstico dice **DIAGNÓSTICO OK** (en particular `sin_prefijo_ficticio: 0`: si hay documentos sin prefijo ficticio, la API en modo sintético no arrancará, por diseño) e identifica quién tiene CREATEROLE (en Cloud SQL, normalmente `postgres`).

## 3. Despliegue paso a paso

### Paso 1 — API de credenciales (solo si no apareció habilitada)

```bat
gcloud services enable iamcredentials.googleapis.com --project %PROJECT%
```

### Paso 2 — Cuentas de servicio

```bat
gcloud iam service-accounts create proysocial-integ-piloto-run --project %PROJECT% --display-name="ProySocial integraciones piloto (ejecucion)" --description="Identidad del servicio proysocial-integraciones-piloto. Solo Cloud SQL client y sus dos secretos."
gcloud iam service-accounts create proysocial-datos-lector --project %PROJECT% --display-name="ProySocial datos lector" --description="La suplanta el grupo de Datos para leer la API de integracion. Sin llaves."
for /f "delims=" %i in ('gcloud iam service-accounts describe %LECTOR_SA% --project %PROJECT% --format="value(uniqueId)"') do set LECTOR_ID=%i
echo %LECTOR_ID%
```

### Paso 3 — Secreto con la contraseña del usuario PostgreSQL (generada sin mostrarse)

```bat
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" | gcloud secrets create %SECRET_PG% --project %PROJECT% --replication-policy=automatic --data-file=- --labels=app=proysocial,componente=integraciones
```

### Paso 4 — Usuario PostgreSQL de solo lectura (por SQL, no con `gcloud sql users create`)

`gcloud sql users create` concede `cloudsqlsuperuser` y la API se negaría a arrancar. El script crea el rol sin privilegios; la contraseña llega por la tubería desde Secret Manager y se convierte en un verificador SCRAM en tu equipo (la contraseña en claro no viaja al servidor).

4a. Crear el rol, como `postgres` (o el usuario con CREATEROLE del diagnóstico). Ventana B, proxy activo:

```bat
set PGUSER=postgres
for /f "usebackq delims=" %p in (`powershell -NoProfile -Command "$s = Read-Host 'Contrasena de postgres' -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "PGPASSWORD=%p"
node scripts\integracion-rol.js --accion=crear --rol=%DB_ROL% --confirmar-base=%DB%
gcloud secrets versions access latest --secret=%SECRET_PG% --project %PROJECT% | node scripts\integracion-rol.js --accion=crear --rol=%DB_ROL% --confirmar-base=%DB% --aplicar
```

El primer comando es la simulación (muestra el plan sin secretos). Si el script avisa de otras bases a las que el rol podría conectarse por el `CONNECT` de `PUBLIC`, **no** se modifica ninguna: sin GRANT no puede leer sus tablas. Restringirlo es decisión del dueño de cada base.

4b. Otorgar SELECT, como `proysocial_migrator` (dueño de las tablas). El plan exacto y su revisión están en [PERMISOS_POSTGRESQL.md](PERMISOS_POSTGRESQL.md): sin acceso a `entregable_eventos` y con permisos por columna en `usuarios`, `entregable_evidencias`, `docente_grupo_matriz` y `docente_responsables`. Comparar la simulación con el §2 de ese documento antes de `--aplicar`:

```bat
set PGUSER=proysocial_migrator
for /f "usebackq delims=" %p in (`powershell -NoProfile -Command "$s = Read-Host 'Contrasena de proysocial_migrator' -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))"`) do set "PGPASSWORD=%p"
node scripts\integracion-rol.js --accion=permisos --rol=%DB_ROL% --confirmar-base=%DB%
node scripts\integracion-rol.js --accion=permisos --rol=%DB_ROL% --confirmar-base=%DB% --aplicar
```

4c. Verificar conectándose **como** el rol nuevo (misma verificación que hará la API al arrancar):

```bat
gcloud secrets versions access latest --secret=%SECRET_PG% --project %PROJECT% | node scripts\integracion-rol.js --accion=verificar --rol=%DB_ROL% --confirmar-base=%DB%
set PGPASSWORD=
```

Esperado: `APTO: proysocial_integracion_piloto en proysocial_piloto es de solo lectura…`. Ejecutar también la consulta de [PERMISOS_POSTGRESQL.md §6](PERMISOS_POSTGRESQL.md) (como `proysocial_migrator`): eventos, `url`, `drive_id` y `google_sub` en `false`; `estado` y `numero_documento` en `true`. Cerrar el proxy (ventana A) al terminar.

### Paso 5 — Lista de consumidores (secreto sin datos sensibles)

```bat
node scripts\integracion-consumidores.js --lector=%LECTOR_SA%:%LECTOR_ID% --salida=%TEMP%\consumidores-piloto.json
type %TEMP%\consumidores-piloto.json
gcloud secrets create %SECRET_CONS% --project %PROJECT% --replication-policy=automatic --data-file=%TEMP%\consumidores-piloto.json --labels=app=proysocial,componente=integraciones
del %TEMP%\consumidores-piloto.json
```

Procesos automáticos (opcional, ahora o después): crear su cuenta de servicio y añadir `--proceso=etl-datos=<correo>:<uniqueId>`; publicar el archivo como **nueva versión** del secreto (`gcloud secrets versions add %SECRET_CONS% --data-file=…`) y redesplegar con esa versión.

### Paso 6 — Permisos de la cuenta de ejecución

```bat
gcloud secrets add-iam-policy-binding %SECRET_PG% --project %PROJECT% --member=serviceAccount:%RUN_SA% --role=roles/secretmanager.secretAccessor
gcloud secrets add-iam-policy-binding %SECRET_CONS% --project %PROJECT% --member=serviceAccount:%RUN_SA% --role=roles/secretmanager.secretAccessor
gcloud projects add-iam-policy-binding %PROJECT% --member=serviceAccount:%RUN_SA% --role=roles/cloudsql.client --condition="expression=resource.name == 'projects/%PROJECT%/instances/%INSTANCE%',title=solo-proysocial-piloto-sql,description=Integraciones piloto solo puede conectarse a proysocial-piloto-sql"
```

Si la política de la organización no admite la condición, repetir el último comando con `--condition=None`: el usuario PostgreSQL sigue limitando el acceso a `proysocial_piloto` y a SELECT.

### Paso 7 — Imagen (desde el commit actual; el piloto sigue con su imagen)

```bat
cd /d C:\app_Proyec_social
for /f %c in ('git rev-parse --short HEAD') do set COMMIT=%c
set IMG=%REPO%:integraciones-%COMMIT%
gcloud auth configure-docker us-east1-docker.pkg.dev --quiet
docker build --secret id=npm_ca,src=%NPM_CA_PEM% --build-arg VITE_API_URL= --build-arg VITE_GOOGLE_CLIENT_ID= -t %IMG% .
docker push %IMG%
```

`NPM_CA_PEM` es el certificado de npm que ya usas. Subir una etiqueta nueva **no** cambia el servicio `proysocial-piloto` (sigue fijado a su imagen). No hacer push a `main` como parte de este despliegue: el workflow `deploy-cloud-run.yml` despliega producción con cada push a `main`.

### Paso 8 — Servicio Cloud Run nuevo, privado

```bat
gcloud run deploy %SERVICE% --project %PROJECT% --region %REGION% --image %IMG% ^
  --command node --args backend/src/integraciones/server.js ^
  --service-account %RUN_SA% ^
  --no-allow-unauthenticated --ingress all ^
  --set-cloudsql-instances %CONN% ^
  --set-env-vars "NODE_ENV=production,INTEGRACION_ENTORNO=sintetico,INTEGRACION_AUDIENCIAS=%URL%,INTEGRACION_INSTANCE_CONNECTION_NAME=%CONN%,INTEGRACION_PGDATABASE=%DB%,INTEGRACION_BASE_ESPERADA=%DB%,INTEGRACION_PGUSER=%DB_ROL%,INTEGRACION_CONSUMIDORES_ARCHIVO=/secretos/consumidores.json,INTEGRACION_PGPOOL_MAX=3" ^
  --set-secrets "INTEGRACION_PGPASSWORD=%SECRET_PG%:1,/secretos/consumidores.json=%SECRET_CONS%:1" ^
  --cpu 1 --memory 512Mi --min-instances 0 --max-instances 1 --concurrency 16 --timeout 120 ^
  --labels app=proysocial,componente=integraciones,entorno=sintetico ^
  --quiet
```

- Sin `JWT_SECRET`, `DATABASE_URL`, `DEMO_*` ni `DEV_LOGIN_ENABLED`: con cualquiera de ellas el servicio no arranca.
- `--max-instances 1` y `INTEGRACION_PGPOOL_MAX=3`: como máximo 3 conexiones a Cloud SQL, separadas de las del portal.
- Si la verificación de arranque falla, la revisión no queda lista y no recibe tráfico; el piloto no se ve afectado.

Comprobar la URL determinista:

```bat
gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="value(metadata.annotations['run.googleapis.com/urls'])"
```

Debe incluir `%URL%`. Si no (p. ej. otro número de proyecto), actualizar `INTEGRACION_AUDIENCIAS` con la URL que aparezca: `gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --update-env-vars INTEGRACION_AUDIENCIAS=<url>`.

### Paso 9 — Quién puede invocar

```bat
gcloud run services add-iam-policy-binding %SERVICE% --project %PROJECT% --region %REGION% --member=serviceAccount:%LECTOR_SA% --role=roles/run.invoker
gcloud iam service-accounts add-iam-policy-binding %LECTOR_SA% --project %PROJECT% --member=group:%GRUPO_DATOS% --role=roles/iam.serviceAccountOpenIdTokenCreator
```

### Paso 10 — Auditoría de quién suplanta (recomendado)

Activar los *Data Access audit logs* de **IAM Service Account Credentials API** (Consola → IAM y administración → Registros de auditoría → «IAM Service Account Credentials API» → *Lectura de datos*). Cambia la política de auditoría del proyecto: requiere autorización del administrador del proyecto.

## 4. Pruebas que solo pueden hacerse con el servicio desplegado

Ver [COMPATIBILIDAD_IAM_OIDC.md §4](COMPATIBILIDAD_IAM_OIDC.md) (C1–C10). Se cubren con la verificación siguiente.

## 5. Verificación (en este orden)

Con tu cuenta (miembro del grupo de Datos) y el cliente Python (`docs/api-institucional/cliente-python`):

```bat
set PROYSOCIAL_API_URL=%URL%
set PROYSOCIAL_CUENTA_LECTORA=%LECTOR_SA%
cd /d C:\app_Proyec_social\docs\api-institucional\cliente-python
```

| # | Comprobación | Comando | Esperado |
|---|---|---|---|
| V1 | Arranque | `gcloud logging read "resource.type=cloud_run_revision AND resource.labels.service_name=%SERVICE% AND jsonPayload.evento=integracion_arranque" --project %PROJECT% --limit 1 --freshness 1h` | `entorno: sintetico`, `base: proysocial_piloto`, `rol: proysocial_integracion_piloto`, `consumidores_activos: 1`. Sin `integracion_arranque_rechazado` |
| V2 | IAM del servicio | `gcloud run services get-iam-policy %SERVICE% --project %PROJECT% --region %REGION%` | Solo `serviceAccount:proysocial-datos-lector` con `run.invoker`; **sin** `allUsers`/`allAuthenticatedUsers` |
| V3 | Sin token | `curl -s -o NUL -w "%{http_code}" %URL%/integraciones/v1/meta` | `403` (o `401`) del borde |
| V4 | Token propio de usuario | `for /f %t in ('gcloud auth print-identity-token') do curl -s -o NUL -w "%{http_code}" -H "Authorization: Bearer %t" %URL%/integraciones/v1/meta` | `403` (el grupo no tiene `run.invoker`) |
| V5 | Token suplantado (C1, C3, C4) | `python proysocial_datos.py meta` | `entorno: sintetico`, `consumidor.id: datos-cun-lector`, `autorizacion: integracion_lectura_completa` |
| V6 | Fuera del grupo (C3) | Una cuenta que NO esté en el grupo: `gcloud auth print-identity-token --impersonate-service-account=%LECTOR_SA% --audiences=%URL% --include-email` | `PERMISSION_DENIED` (`iam.serviceAccounts.getOpenIdToken`) |
| V7 | Extracción completa (C5, C9) | `python proysocial_datos.py descargar-todo --salida %TEMP%\proysocial-v7 --semestres todos` | Termina sin errores; `manifest.json` con conteos. Comparar `personas` e `iniciativas` con `SELECT COUNT(*) FROM usuarios` / `proyectos` (proxy, `proysocial_migrator`) |
| V8 | Búsqueda por documento | `echo 0099900101\| python proysocial_datos.py buscar --tipo CC` | Persona sintética «andres» del piloto, con relaciones |
| V9 | Escrituras | `for /f %t in ('gcloud auth print-identity-token --impersonate-service-account=%LECTOR_SA% --audiences=%URL% --include-email') do curl -s -X POST -H "Authorization: Bearer %t" -H "Content-Type: application/json" -d "{}" %URL%/integraciones/v1/personas` | `405 metodo_no_permitido` (también PUT/PATCH/DELETE) |
| V10 | Documento en URL (C7) | mismo token: `curl -s "%URL%/integraciones/v1/personas?numero_documento=0099900101" -H "Authorization: Bearer %t"` | `400 documento_en_url`, sin el número en la respuesta. Ver §6 para el *request log* |
| V11 | Contrato completo | Bruno: `..\herramientas\node_modules\.bin\bru run --env piloto-gcp --env-var token=%t` desde `docs\api-institucional\bruno` | 34 peticiones en verde (las 3 de tokens no autorizados/piloto se omiten si esas variables están vacías) |
| V12 | Piloto intacto | Repetir el `describe` del §2 y comparar con `%TEMP%\piloto-antes.yaml`; `curl -s https://proysocial-piloto-806151784585.us-east1.run.app/health` | Misma revisión, imagen y URL; `/health` OK |
| V13 | Conexiones | Con el proxy, como `proysocial_migrator`: `SELECT usename, application_name, COUNT(*) FROM pg_stat_activity WHERE application_name = 'proysocial-integraciones' GROUP BY 1,2;` | ≤ 3 conexiones, usuario `proysocial_integracion_piloto` |
| V14 | Auditoría de suplantación (C8) | `gcloud logging read "protoPayload.serviceName=iamcredentials.googleapis.com AND protoPayload.methodName:GenerateIdToken" --project %PROJECT% --limit 5 --freshness 1h --format="table(timestamp,protoPayload.authenticationInfo.principalEmail,protoPayload.resourceName)"` | Una entrada por token con el correo de la persona (requiere el Paso 10). Si no aparece, documentarlo: la trazabilidad individual quedaría solo en la auditoría de la app (cuenta lectora) |

Procesos en GCP (C10, cuando exista el primero): ejecutarlo con `PROYSOCIAL_CREDENCIAL=gcp` y verificar en la auditoría `consumidor_id` = su id.

## 6. Auditoría

```bat
:: Consultas a la API (una línea por petición; sin documentos, correos consultados ni tokens)
gcloud logging read "resource.type=cloud_run_revision AND resource.labels.service_name=%SERVICE% AND jsonPayload.evento=integracion_consulta" --project %PROJECT% --freshness 1d --limit 50 --format="table(timestamp,jsonPayload.consumidor_id,jsonPayload.metodo,jsonPayload.recurso,jsonPayload.estado_http,jsonPayload.registros,jsonPayload.duracion_ms)"
:: Rechazos (401/403/405/429) y su causa
gcloud logging read "resource.labels.service_name=%SERVICE% AND jsonPayload.evento=integracion_consulta AND jsonPayload.estado_http>=400" --project %PROJECT% --freshness 1d --limit 50 --format="table(timestamp,jsonPayload.estado_http,jsonPayload.causa_rechazo,jsonPayload.recurso)"
:: Request log de Cloud Run: ninguna URL debe llevar documentos (solo pueden aparecer peticiones rechazadas con 400)
gcloud logging read "resource.labels.service_name=%SERVICE% AND httpRequest.requestUrl=~\"documento|cedula\"" --project %PROJECT% --freshness 7d --format="table(timestamp,httpRequest.status)"
:: Errores del servicio
gcloud logging read "resource.labels.service_name=%SERVICE% AND severity>=ERROR" --project %PROJECT% --freshness 1d --limit 20
```

Revisión periódica recomendada (mensual): miembros del grupo de Datos, `get-iam-policy` del servicio y de la cuenta lectora, versiones del secreto de consumidores.

## 7. Reversión

Ninguna acción de reversión toca `proysocial-piloto`.

| Situación | Acción |
|---|---|
| Cortar el acceso de inmediato (todas las personas) | `gcloud iam service-accounts remove-iam-policy-binding %LECTOR_SA% --project %PROJECT% --member=group:%GRUPO_DATOS% --role=roles/iam.serviceAccountOpenIdTokenCreator` |
| Cortar todo acceso al servicio | `gcloud run services remove-iam-policy-binding %SERVICE% --project %PROJECT% --region %REGION% --member=serviceAccount:%LECTOR_SA% --role=roles/run.invoker` |
| Quitar a una persona | Sacarla del grupo de Datos (los tokens ya emitidos vencen en ≤ 1 h) |
| Revisión defectuosa | `gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --to-revisions <revisión anterior>=100` |
| Contraseña comprometida | `node -e "…randomBytes…" \| gcloud secrets versions add %SECRET_PG% --data-file=-`; luego `… \| node scripts\integracion-rol.js --accion=rotar-clave … --aplicar` (postgres) y redesplegar con la versión nueva del secreto |
| Retirar todo | (1) `gcloud run services delete %SERVICE% --project %PROJECT% --region %REGION%`; (2) proxy + `proysocial_migrator`: `node scripts\integracion-rol.js --accion=revocar --rol=%DB_ROL% --confirmar-base=%DB% --aplicar`; (3) `postgres`: `node scripts\integracion-rol.js --accion=eliminar --rol=%DB_ROL% --confirmar-base=%DB% --aplicar`; (4) `gcloud secrets delete %SECRET_PG%` y `%SECRET_CONS%`; (5) quitar el binding de `cloudsql.client` (`gcloud projects remove-iam-policy-binding … --condition=…`); (6) `gcloud iam service-accounts delete %LECTOR_SA%` y `%RUN_SA%` |

## 8. Lista de comprobaciones antes de producción (modo institucional)

El modo institucional repite este procedimiento con **otra** base, **otro** usuario PostgreSQL, **otros** secretos, **otra** cuenta de servicio, **otro** servicio y `INTEGRACION_ENTORNO=institucional`. Antes:

- [ ] Autorización de tratamiento de datos (Ley 1581 de 2012), finalidad, retención de la copia que hará Datos y de los registros de auditoría (P8).
- [ ] Base institucional autorizada por escrito; nombre `proysocial_<algo>` fuera de la lista sintética (la API rechaza `proysocial_piloto`, `_test`, `_dev`, `_qa`).
- [ ] Decisión sobre proyecto GCP separado (P11) y región.
- [ ] Grupo institucional de Datos definido, con dueño y revisión periódica de miembros; procesos automáticos con cuentas de servicio propias (sin llaves JSON; Workload Identity Federation fuera de GCP).
- [ ] Piloto de integración en uso por Datos sin incidentes; V1–V14 en verde y documentados (incluida la decisión sobre V14).
- [ ] Cloud Logging: bucket y retención acordados; sin captura de cuerpos en proxies o gateways; alertas de 5xx, latencia y conexiones de Cloud SQL.
- [ ] Prueba de carga con el volumen real (P9); índices propuestos `usuarios(grupo_matriz_id)` y `plantilla_entregables(grupo_id)` evaluados con migración revisada.
- [ ] `max_connections` de la instancia institucional y límite del pool revisados.
- [ ] Prueba de seguridad (pentest) del servicio institucional y revisión de la lista de consumidores.
- [ ] Procedimientos de rotación de contraseña y de revocación ensayados.
- [ ] Zona horaria de Cloud SQL confirmada (P10).
- [ ] Datos confirma que no mezcla en su destino filas de `sintetico` con `institucional` (`meta.entorno` guardado con cada carga).
