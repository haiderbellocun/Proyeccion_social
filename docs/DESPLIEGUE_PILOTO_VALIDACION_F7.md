# Hito 7.1 — Despliegue para validación institucional

| | |
|---|---|
| Estado | **Primera etapa: diagnóstico y preparación. NADA desplegado, publicado ni migrado.** Cada bloque de comandos del §9 espera autorización |
| Objetivo | Que el equipo de Proyección Social valide, con perfiles de prueba, lo implementado en las fases 1 a 7, en el enlace existente |
| Enlace (se conserva) | https://proysocial-piloto-806151784585.us-east1.run.app/ |
| Fases | 8 y 9 siguen aplazadas. La fase 10 no se inicia |
| Fecha del diagnóstico | 28-dic-2026 |

## 1. Commit que se desplegará

| Dato | Valor |
|---|---|
| Rama | `feat/ajustes-proysocial-diciembre-2026`, limpia y sincronizada con `origin` (0 commits por delante o por detrás) |
| SHA | **`ab4ac0e08a466f97d95b03a73c8ff566000a50f2`** (`ab4ac0e`, reorganización documental), sobre `9d3859a` (fase 7) |
| `main` | Sin cambios (`db7b4ac`) |
| `gateway/` | Excluida (`.git/info/exclude`); no está versionada ni entra en la imagen |
| `stash@{0}` | Intacto |
| Credenciales versionadas | No se encontraron claves privadas, tokens ni cadenas de conexión con contraseña. `backend/.env.example` solo tiene marcadores (`change-me…`, `generate-a-r…`) |
| Aviso | `src/lab/data/dev-snapshot.json` contiene correos `@cun.edu.co` de personas (laboratorio de diseño, desde `8a0a598`). **No entra en la compilación**: no lo importa ninguna ruta de `src/app`. Conviene retirarlo del repositorio en otra entrega |

## 2. Procedimiento real de los despliegues anteriores

Fuentes: `docs/ACTUALIZACION_PILOTO_NUEVE_PERFILES.md`, `docs/DEMOSTRACION_PILOTO.md`, `docs/MIGRACIONES_CLOUD_SQL_PILOTO.md`, `Dockerfile`, `.dockerignore`, `.github/workflows/deploy-cloud-run.yml` y las imágenes locales.

1. **Construcción local con Docker** desde la raíz:
   - `docker build --secret id=npm_ca,src=<certificado npm> --build-arg VITE_API_URL= --build-arg VITE_GOOGLE_CLIENT_ID= -t <imagen> .`
   - El certificado es un secreto de compilación y no queda en la imagen.
2. **Publicación** con `gcloud auth configure-docker us-east1-docker.pkg.dev` y `docker push`.
3. **Revisión sin tráfico** con etiqueta, mediante `gcloud run services update … --image … --no-traffic --tag <etiqueta> --update-env-vars …`. Conserva secretos, Cloud SQL, cuenta de servicio y límites.
4. **Humo** sobre la URL etiquetada (`pruebas-publicas-humo.mjs`, E2E opcional).
5. **Tráfico**: `update-traffic --to-latest` y retirada de la etiqueta.
6. **Migraciones**: con el Cloud SQL Auth Proxy en local y el usuario `proysocial_migrator`.
   - Pasos: guarda `piloto-cloudsql-guarda.js`, `pg_dump` y `piloto-respaldo-verificar.mjs`, `migrate.js --verificar`, compuertas `PROYSOCIAL_APLICAR_FASE*`, `migrate.js` y `scripts/sql/piloto-grants.sql`.

Más datos de los despliegues anteriores:
- **Imágenes previas** (no se sobrescriben): `demo-20261021`, `abierto-20261021`, `*-20261029`, `nueve-perfiles-277d453`, `nueve-perfiles-78488e2` e `integraciones-5502be8`, la más reciente, de hace dos semanas.
- **Secretos documentados** (solo nombres): `proysocial-piloto-db-password` (`PGPASSWORD`) y `proysocial-piloto-jwt-secret` (`JWT_SECRET`). `proysocial-piloto-demo-key` (`DEMO_ACCESS_KEY`) solo se creó en el modo con clave; hay que comprobar si existe.
- **GitHub Actions** (`deploy-cloud-run.yml`): solo se dispara con un push a `main` o a mano. Usa otros nombres de variables (`DB_PASSWORD_SECRET`, `JWT_SECRET_NAME`, SMTP). **No es el procedimiento del piloto** y no se usa.
- **Cloud Build**: no se ha usado ni se usa.

## 3. Infraestructura

### 3.1 Verificado desde el exterior (lectura, sin credenciales)

| Elemento | Resultado |
|---|---|
| `GET /health` | `200 {"ok":true,"email":{"enabled":false,"configured":false}}`: base conectada; correo apagado y sin configurar |
| `GET /auth/demo/estado` | Modo **pruebas públicas** activo: `pruebas: true`, base `proysocial_piloto`, datos sintéticos, aviso «ENTORNO DE PRUEBAS — DATOS FICTICIOS» |
| Versión desplegada | Anterior a la fase 7: `/admin/informes` responde 404. Lo más probable es la imagen `integraciones-5502be8`; **falta confirmarlo con `describe`** |

### 3.2 Pendiente: `gcloud` exige reautenticación

`gcloud run services describe` falló con «Reauthentication failed. cannot prompt during non-interactive execution». La cuenta configurada necesita `gcloud auth login`, que es interactivo. Sin esa reautenticación no se pueden verificar:
- la revisión activa, el tráfico y la imagen;
- la cuenta de servicio, el puerto, la CPU, la memoria, las instancias mínimas y máximas, la concurrencia y el timeout;
- la anotación de Cloud SQL;
- los nombres de las variables y las referencias y versiones de los secretos;
- el acceso (`allUsers` como invocador o no, *ingress*);
- las bases de la instancia.

Comandos de solo lectura, que imprimen nombres y referencias pero nunca valores de secretos:

```bat
set PROJECT=it-fab-contenido-edu-3
set REGION=us-east1
set SERVICE=proysocial-piloto
set INSTANCE=proysocial-piloto-sql

gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="yaml(status.url,status.latestReadyRevisionName,status.traffic,status.conditions,spec.template.metadata.annotations,spec.template.spec.serviceAccountName,spec.template.spec.containerConcurrency,spec.template.spec.timeoutSeconds,spec.template.spec.containers[0].image,spec.template.spec.containers[0].ports,spec.template.spec.containers[0].resources)"
gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="json(spec.template.spec.containers[0].env)" > %TEMP%\proysocial-env.json
node -e "const e=require(process.env.TEMP+'/proysocial-env.json').spec.template.spec.containers[0].env;for(const v of e)console.log(v.name, v.valueFrom?('secreto '+v.valueFrom.secretKeyRef.name+':'+v.valueFrom.secretKeyRef.key):(/(PASS|SECRET|KEY|TOKEN)/i.test(v.name)?'<valor literal: revisar>':'= '+v.value))"
del %TEMP%\proysocial-env.json
gcloud run revisions list --service %SERVICE% --project %PROJECT% --region %REGION% --limit 5
gcloud run services get-iam-policy %SERVICE% --project %PROJECT% --region %REGION%
gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="value(metadata.annotations['run.googleapis.com/ingress'])"
gcloud secrets versions list proysocial-piloto-db-password --project %PROJECT% --format="table(name,state,createTime)"
gcloud secrets versions list proysocial-piloto-jwt-secret --project %PROJECT% --format="table(name,state,createTime)"
gcloud secrets describe proysocial-piloto-demo-key --project %PROJECT% --format="value(name,createTime)"
gcloud artifacts docker tags list us-east1-docker.pkg.dev/%PROJECT%/proysocial-piloto/proysocial --limit 20
```

`gcloud sql databases list --instance %INSTANCE%` también es de lectura, pero el modo automático de este asistente bloquea todo `gcloud sql`. Ejecútalo tú o autorízalo expresamente.

**Revisión para la reversión:** se registra con el primer comando (`latestReadyRevisionName` y `status.traffic`) antes de cualquier cambio. Variable `REV_ANTERIOR` en el §9.

## 4. Base de datos

| Aspecto | Estado |
|---|---|
| Base usada por el servicio | **`proysocial_piloto`**. Lo confirma la propia aplicación (`entorno.base`), y la guarda de arranque impide servir con otra base en modo pruebas |
| Instancia | `proysocial-piloto-sql` (PostgreSQL 18.6), **compartida con SIPRA** |
| Migraciones esperadas | **37 aplicadas** (fase1…fase30, con fase28, fase29 y fase30 aplicadas en el hito de nueve perfiles) y **1 pendiente: `fase31_revision_preliminar.sql`**, con compuerta |
| Fundamento | Entre `5502be8` y `ab4ac0e` la única migración nueva es fase31. Las fases 5, 6 y 7 no tienen migraciones. La siembra de nueve perfiles exige fase28, fase29 y fase30, y los nueve perfiles existen |
| Verificación pendiente | `node scripts/migrate.js --verificar` (solo lectura) con el proxy y `proysocial_migrator`. No lo ejecuta el asistente: requiere la contraseña del migrador y una conexión al proxy |
| Compatibilidad del código nuevo sin fase31 | Sí. Con `PROYSOCIAL_FLUJO_PREAPROBACION` ausente, ninguna consulta toca las columnas de fase31 (`flujoPreaprobacion.js`, probado con `--sin-fase31`) |
| Compatibilidad de la revisión anterior con fase31 | Sí. fase31 solo añade tres columnas NULL, dos CHECK que cumplen todas las filas existentes y un índice parcial. No hay tablas ni estados nuevos |

**Datos actuales**, leídos con la sesión de demostración de administración, solo con `GET`:

| Dato | Valor |
|---|---|
| Perfiles | 9, todos `@proysocial.local`: admin, coordinación, gestor, analista, auxiliar (pasante) y 4 docentes |
| Semestres | **2026B activo**: 24-ago-2026 → **31-ene-2027**, 23 semanas (extendido), semana 19. **2026A** cerrado |
| Grupos | 18: 15 en 2026A (sin docentes ni reportes) y 3 en 2026B (grupos 16, 17 y 18) |
| Plantillas | 364 en 2026B y 1668 en 2026A |
| Docentes | 4: María, Carlos, Andrés y Laura. Todos del programa «DEV Ingeniería de Sistemas» y tipo ANTIGUO |
| Escuelas | **0**. El único programa no tiene escuela |
| Reportes 2026B | 37: 11 enviados, 5 observados y 21 aprobados. 368 entregables vencidos; Laura los tiene todos vencidos (estado crítico) |
| Responsables | Gestor → Andrés y Laura. Analista → Carlos y Andrés. Pasante → Carlos |
| Datos reales | **No se detectan**. El acceso público se apaga solo si aparece un usuario fuera de `@proysocial.local` o con Google vinculado (se revisa cada minuto), y sigue encendido |

## 5. Seguridad del entorno de demostración

### 5.1 Mecanismo real del acceso sin contraseña

- **Variables:** `DEMO_ENABLED=true` y `DEMO_PRUEBAS_PUBLICAS=true` (`backend/src/config/demo.js`, `routes/demoAuth.js`).
- **Quién entra:** cualquiera con el enlace elige uno de los nueve perfiles con un clic y recibe un JWT de demostración firmado con `JWT_SECRET`.
- **Permisos:** el backend aplica los permisos y el alcance **reales** del rol.

| Control | Comportamiento verificado en el código |
|---|---|
| Lista cerrada de perfiles | Solo los nueve correos `PRUEBAS_EMAILS`. Cualquier otro → 403 |
| Base | No arranca si la base no es exactamente `proysocial_piloto`, ni con `DATABASE_URL`, `DEMO_OPEN`, `DEMO_PUBLIC_READONLY`, `DEV_LOGIN_ENABLED=true`, `EMAIL_ENABLED=true` o un `JWT_SECRET` menor de 32 caracteres |
| Datos reales | Apagado automático si aparece un usuario no sintético o con `google_sub` |
| Correos | Obligatoriamente apagados. `/admin/correos/*` está bloqueado |
| Escrituras bloqueadas | Toda eliminación; importaciones; clonación, activación, edición y transición de semestres; actualización masiva de plantillas |
| Usuarios | Solo `@proysocial.local` y documentos que empiecen por `00999`. De los nueve perfiles no cambian el correo, el rol ni el estado |
| Abuso | Límites por IP y globales (sesiones y escrituras), en memoria y **por instancia** |
| Auditoría | Cloud Logging (`pruebas_publicas_escritura`, IP resumida con HMAC) y `auditoria_eventos` |
| Drive | Solo se guardan enlaces, sin API de Drive; la aplicación nunca abre carpetas |
| Infraestructura y secretos | Ningún endpoint los expone. La aplicación no tiene credenciales de GCP más allá de su cuenta de servicio de ejecución, que hay que verificar (§3.2) |

### 5.2 Riesgos

1. **CRÍTICO, bloqueante.** Hoy **cualquier persona en Internet entra como Administrador técnico con un clic**. Así quedó autorizado en el hito de nueve perfiles, pero contradice la condición de este hito: «No habilitar acceso administrativo anónimo desde Internet».
   - Desplegar con la configuración actual lo mantendría.
   - Hay que decidir el mecanismo de acceso (§5.3) **antes** de desplegar.
2. **Contenido de visitantes.** Cualquier visitante puede escribir texto o enlaces (por ejemplo, evidencias) que verán todos los demás.
   - La aplicación no abre los enlaces.
   - Un evaluador podría pegar por error un enlace real de Drive privado.
   - El aviso permanente lo desaconseja, pero no lo impide.
3. **Instancia compartida con SIPRA.**
   - `gcloud sql backups restore` restaura **toda la instancia**: sobrescribiría SIPRA. **Queda prohibido** en este hito; la reversión de datos es lógica, con `pg_dump` y `pg_restore` de `proysocial_piloto`.
   - Conviene comprobar que `proysocial_app` no puede conectarse a la base `sipra`. Por omisión, PostgreSQL concede `CONNECT` a `PUBLIC`.
   - Lectura sugerida: `SELECT datname, has_database_privilege('proysocial_app', datname, 'CONNECT') FROM pg_database;`. **No se cambia nada de SIPRA**; si da `true`, se informa a su responsable.
4. **Límites por instancia.** El límite efectivo es N veces el nominal con `max-instances` = N.
5. **Datos compartidos.** Los cambios de un evaluador los ven todos. No hay restablecimiento automático.

### 5.3 Propuesta de acceso restringido, con el mismo enlace y el selector de perfiles

| Opción | Cómo | Ventajas | Coste o requisito |
|---|---|---|---|
| **A (recomendada). IAP en Cloud Run** | `gcloud beta run services update %SERVICE% --iap`. El acceso se concede a un grupo de Google del equipo evaluador con `gcloud iap web add-iam-policy-binding --member=group:<grupo> --role=roles/iap.httpsResourceAccessor`. Después se retira `allUsers` como invocador | Mismo enlace. Solo entra quien inicia sesión con una cuenta autorizada; dentro sigue el selector de nueve perfiles. Sin cambios de código | **Cambio de IAM**: requiere autorización y que el proyecto admita IAP (pantalla de consentimiento interna). Hay que comprobar que `/auth/demo/*` funciona tras IAP (mismo origen, debería) |
| B. Clave compartida en pruebas | Hoy `DEMO_PRUEBAS_PUBLICAS` ignora `DEMO_ACCESS_KEY`. Se añadiría la opción de exigirla para mostrar el selector, reutilizando `claveCorrecta` y el secreto `proysocial-piloto-demo-key` | Sin cambios de IAM. Mismo enlace | **Cambio de código** (nuevo commit con pruebas) y un secreto nuevo o existente. Es más débil: la clave se comparte |
| C. Solo lectura | `DEMO_PUBLIC_READONLY=true` | Inmediato | No permite validar el flujo (enviar, preaprobar, aprobar) |
| D. Invocador IAM sin IAP | Quitar `allUsers` | — | Un navegador no envía token de identidad: inutilizable para el equipo |

**Recomendación:** opción A. Si IAP no está disponible en el proyecto, opción B como desarrollo acotado, autorizado aparte. En ningún caso se despliega con el acceso anónimo actual.

## 6. Perfiles y datos de demostración

| Requisito de validación | ¿Lo permiten los datos actuales? |
|---|---|
| Nueve perfiles por rol | Sí |
| Alcance de gestor, analista y pasante | Sí. Gestor → 2 docentes, analista → 2, pasante → 1 (Carlos). Carlos tiene analista y pasante: sirve para el flujo completo |
| Semestres A y B | Parcial. 2026A tiene grupos y plantillas, pero **ningún docente ni reporte**: la consulta histórica del docente queda vacía |
| Grupos y metas | Sí: 3 grupos 2026B con metas |
| Escuelas y programas distintos | **No**: 0 escuelas y 1 programa. Los reportes por escuela muestran todo en «Sin escuela» |
| Estados pendiente, enviado, observado, aprobado y vencido | Sí: 11 enviados, 5 observados, 21 aprobados, vencidos y pendientes |
| Comportamiento semanal | Parcial. El semestre se extendió a 23 semanas, pero las plantillas cubren 16. **En las semanas 17 a 23 (hoy es la 19) no hay entregables programados**, así que el periodo de la semana actual sale vacío |
| Avance real y esperado | Sí: 6,3 % reportado frente a 79,2 % esperado |
| Convenios | Sin avance verificable (limitación conocida, §8) |
| Docente NUEVO | No hay ninguno (los 4 son ANTIGUO). María está en un grupo «Nuevo 24h» con tipo ANTIGUO: es una incoherencia heredada de los datos sintéticos |

### 6.1 Propuesta de fixtures idempotentes (no ejecutada)

Script `backend/scripts/piloto-fixtures-f7.js`, con las mismas guardas que `piloto-pruebas-seed.js`:
- `PILOTO_FIXTURES_F7=1` y `--confirmar-base=proysocial_piloto`;
- solo usuarios sintéticos;
- `--simular` con `ROLLBACK`;
- una transacción;
- conteos antes y después;
- reejecución sin cambios.

| Fixture | Contenido |
|---|---|
| F7-1 | Escuelas sintéticas «DEV Escuela de Ingeniería» y «DEV Escuela de Ciencias Administrativas», y el programa «DEV Administración de Empresas» (código `DEV-AE`). «DEV Ingeniería de Sistemas» se asigna a la primera escuela |
| F7-2 | Mover a Laura y Andrés al programa nuevo, solo si siguen en el original. Así los reportes muestran dos escuelas y dos programas |
| F7-3 | Opcional. Desplazar las plantillas 2026B a las semanas reales o acortar el semestre. **Requiere decisión**: hoy el piloto está en una semana sin entregables. La alternativa sin tocar datos es validar los reportes semanales eligiendo semanas anteriores |
| F7-4 | Opcional. Un docente sintético NUEVO (`nuevo.docente@proysocial.local`, documento `00999…`) con grupo y algunos envíos. **Exige ampliar la lista cerrada `PRUEBAS_EMAILS`, que es un cambio de código**: se propone no hacerlo y validar NUEVO con los datos existentes |

Sin F7-1 y F7-2 se pueden validar todos los reportes, pero no la agrupación por escuela o programa con más de un grupo.

## 7. Preaprobación

| Requisito | Estado |
|---|---|
| fase29 (roles, responsables, auditoría) | Aplicada (inferido; confirmar con `--verificar`) |
| fase30 (documento de identidad) | Aplicada (inferido; confirmar) |
| fase31 (marca de preaprobación) | **Pendiente**. Compuerta `PROYSOCIAL_APLICAR_FASE31=1`. El ejecutor no la aplica si fase29 o fase30 siguen pendientes |
| `PROYSOCIAL_FLUJO_PREAPROBACION` | Ausente en el código por omisión. Se activa **solo en el piloto** como variable de la revisión, `true` |
| Condición de activación | Solicitado no es lo mismo que activo: solo se activa con fase29 y fase31 presentes; si no, 503 explícito |
| Responsables | Carlos tiene pasante (Auxiliar) y analista: es el docente de prueba del flujo |
| Pruebas públicas | La preaprobación y la decisión no están en `PRUEBAS_BLOQUEADAS`: se permiten con los permisos del rol |
| Reversión | Quitar la variable y crear una revisión nueva. Es inmediato y sin pérdida; las columnas de fase31 quedan inertes |

Plan ordenado:
1. Respaldo lógico verificado.
2. `--verificar` para confirmar 37 aplicadas y fase31 como única pendiente.
3. Aplicar fase31.
4. `--verificar` para confirmar 38 aplicadas y 0 pendientes.
5. Reaplicar los GRANT. Es idempotente; fase31 no crea tablas, pero así queda homogéneo.
6. Revisión con el flujo activo, sin tráfico.
7. Probar el flujo.
8. Mover el tráfico.

## 8. Limitaciones que se comunican al equipo (sin ampliar permisos)

1. No existe todavía un alcance específico de coordinador de escuela: la coordinación es global.
2. No existe un perfil de Dirección de Relacionamiento Externo.
3. El histórico de escuela y programa del docente no está versionado: los reportes usan la clasificación actual.
4. Los convenios nuevos y dinamizados no tienen avance verificable.
5. Los reportes automáticos por correo no están habilitados (el correo está apagado).
6. Fases 8 y 9 aplazadas: no hay datos institucionales reales.
7. El selector de perfiles es una función exclusiva del piloto. **No es** autenticación institucional.

## 9. Comandos de despliegue (CMD de Windows). NO ejecutar sin autorización

Dos ventanas: **A** para el proxy y **B** para todo lo demás. Requisitos previos:
- `gcloud auth login`;
- decisión de acceso (§5.3);
- certificado npm en `C:\Users\haider_bello\Downloads\kaspersky-proysocial-ca.pem`.

### 9.0 Variables y registro de la revisión anterior (B)

```bat
gcloud auth login
set PROJECT=it-fab-contenido-edu-3
set REGION=us-east1
set SERVICE=proysocial-piloto
set INSTANCE=proysocial-piloto-sql
set URL_PILOTO=https://proysocial-piloto-806151784585.us-east1.run.app
set PG_BIN=C:\Program Files\PostgreSQL\18\bin
set REPO=us-east1-docker.pkg.dev/%PROJECT%/proysocial-piloto/proysocial
set SHA=ab4ac0e
set IMG=%REPO%:piloto-f7-20261228-%SHA%
for /f "delims=" %r in ('gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format^="value(status.latestReadyRevisionName)"') do set REV_ANTERIOR=%r
echo Revision anterior: %REV_ANTERIOR%
gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="yaml(status.traffic)"
```

Más los comandos de lectura del §3.2.

### 9.1 Autenticación de Docker en Artifact Registry

```bat
gcloud auth configure-docker us-east1-docker.pkg.dev --quiet
```

### 9.2 Construcción (exactamente del commit aprobado, en un contexto limpio)

```bat
set CTX=%TEMP%\proysocial-ctx-%SHA%
rmdir /s /q %CTX% 2>nul & mkdir %CTX%
cd /d C:\app_Proyec_social
git archive %SHA% | tar -x -C %CTX%
cd /d %CTX%
docker build --secret id=npm_ca,src=C:\Users\haider_bello\Downloads\kaspersky-proysocial-ca.pem --build-arg VITE_API_URL= --build-arg VITE_GOOGLE_CLIENT_ID= --label org.opencontainers.image.revision=ab4ac0e08a466f97d95b03a73c8ff566000a50f2 -t %IMG% .
```

La imagen ya está construida y probada en local con esta misma etiqueta (§10). Este paso solo se repite si se reconstruye.

### 9.3 Publicación (etiqueta nueva y única; no sobrescribe ninguna)

```bat
gcloud artifacts docker tags list %REPO% --filter="tag~piloto-f7-20261228" --format="value(tag)"
docker push %IMG%
```

El primer comando debe salir vacío. Si existe la etiqueta, **detenerse**.

### 9.4 Respaldo lógico de `proysocial_piloto` (nunca de la instancia entera)

Ventana **A**:

```bat
"%USERPROFILE%\Downloads\cloud-sql-proxy.exe" it-fab-contenido-edu-3:us-east1:proysocial-piloto-sql --port 55432
```

Ventana **B**:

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
"%PG_BIN%\pg_dump" -Fc --no-owner --no-privileges -f C:\respaldos-proysocial\proysocial_piloto-antes-f7-20261228.dump
node scripts\piloto-respaldo-verificar.mjs C:\respaldos-proysocial\proysocial_piloto-antes-f7-20261228.dump
```

Seguir solo con «GUARDA OK» y el respaldo «COMPLETO y coincidente». `gcloud sql backups create` también es válido como respaldo adicional, porque no afecta a SIPRA. **Su restauración sí afectaría a SIPRA**: no se usa.

### 9.5 Verificación del esquema (lectura)

```bat
node scripts\migrate.js --verificar
```

Esperado: 37 aplicadas y 1 pendiente (`fase31_revision_preliminar.sql`, compuerta). Cualquier otra pendiente → **detenerse**.

### 9.6 Revisión nueva sin tráfico, sin preaprobación (B)

Ejemplo **con la opción A de acceso ya aplicada**. Con la opción B se añade `--update-secrets DEMO_ACCESS_KEY=proysocial-piloto-demo-key:latest` y la variable de la nueva opción.

```bat
gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --image %IMG% --no-traffic --tag f7 --update-env-vars "EMAIL_ENABLED=false,DEV_LOGIN_ENABLED=false"
gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format="yaml(status.traffic)"
```

- `--update-env-vars` solo añade o reemplaza las variables nombradas: **no elimina** variables ni secretos.
- No se usa `--set-env-vars`, `--clear-env-vars`, `--set-secrets` ni `--remove-env-vars`.
- No cambia la cuenta de servicio, la CPU, la memoria, las instancias ni Cloud SQL.
- Hay que anotar la URL con `tag: f7` (`set URL_F7=<url>`).

### 9.7 Pruebas funcionales sobre la revisión etiquetada

```bat
cd /d C:\app_Proyec_social
set PILOTO_URL=%URL_F7%
node backend\scripts\pruebas-publicas-humo.mjs
set PRUEBAS_URL=%URL_F7%
node e2e\suites\pruebas-publicas-ui.mjs
```

Después, la matriz del §11 en el navegador. El E2E necesita Chrome y unos 1,5 GB libres.

### 9.8 fase31 y activación controlada de la preaprobación (solo si se autoriza)

Ventana **B**, con el proxy y la misma sesión del 9.4:

```bat
set PROYSOCIAL_APLICAR_FASE31=1
node scripts\migrate.js
node scripts\migrate.js --verificar
"%PG_BIN%\psql" -v ON_ERROR_STOP=1 -q -f scripts\sql\piloto-grants.sql
set PROYSOCIAL_APLICAR_FASE31=
set PGPASSWORD=
```

Esperado: «Aplicada: fase31…» y después 38 aplicadas, 0 pendientes. La revisión que sirve el tráfico sigue funcionando: el cambio es aditivo.

```bat
gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --image %IMG% --no-traffic --tag f7 --update-env-vars "PROYSOCIAL_FLUJO_PREAPROBACION=true"
```

Verificar en la URL `f7`:
- `/auth/me` con el pasante;
- el registro «Flujo de preaprobación ACTIVO»;
- el flujo docente → pasante → analista con Carlos;
- que el pasante no puede aprobar.

### 9.9 Tráfico al 100 % y verificación del enlace principal

```bat
for /f "delims=" %r in ('gcloud run services describe %SERVICE% --project %PROJECT% --region %REGION% --format^="value(status.latestReadyRevisionName)"') do set REV_NUEVA=%r
gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --to-revisions %REV_NUEVA%=100
set PILOTO_URL=%URL_PILOTO%
node backend\scripts\pruebas-publicas-humo.mjs
curl -s %URL_PILOTO%/health
gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --remove-tags f7
```

## 10. Imagen local (construida y probada; NO publicada)

| Comprobación | Resultado |
|---|---|
| Etiqueta | `us-east1-docker.pkg.dev/it-fab-contenido-edu-3/proysocial-piloto/proysocial:piloto-f7-20261228-ab4ac0e` (solo local) |
| Contexto | `git archive ab4ac0e`, sin archivos locales; `.dockerignore` del commit |
| ID | `sha256:e38a28a2429001c20698faaa2a97f4534258cf8036b5332ebff9c148fd02bce3`, 386 MB, etiqueta OCI `revision=ab4ac0e08a46…` |
| Build frontend y backend | OK (`vite build` 3,97 s; `npm ci --omit=dev`). Solo avisos de dependencias en desuso |
| Arranque | `node backend/src/index.js` como usuario `node`, puerto 8080 (`PORT` de Cloud Run). «ProySocial escuchando en el puerto 8080». 39 MB de RAM en reposo |
| Health check | `GET /health` → 200 `ok:true`, contra `proysocial_test` en local (`host.docker.internal:5433`), con `NODE_ENV=production` |
| SPA | `/`, `/admin`, `/admin/informes` y `/docente` con `Accept: text/html` → 200 `index.html`. Las peticiones de API sin sesión → 401 |
| Acceso de desarrollo | `/auth/dev/*` → 404; el bundle no contiene `auth/dev` |
| Demostración en local | `/auth/demo/estado` → 404, lo esperado: exige `DEMO_ENABLED` y la base `proysocial_piloto`, que no existe en local. Se valida en la URL `f7` (§9.7) |
| Secretos y archivos sensibles | Ningún `.env*`, `*.pem`, `*.key`, `*credentials*.json` ni `*.dump`. Sin `gateway/`, `docs/` ni `e2e/`. El bundle no contiene correos `@cun.edu.co` |
| Observación | Los patrones de nombre de `.dockerignore` (`migrate.js`, `piloto-*.js`…) se evalúan desde la raíz, así que **sí entran** `backend/scripts/` y `backend/test/`, igual que en las imágenes anteriores. Solo contienen datos sintéticos y requieren credenciales de base para hacer algo. Se puede ajustar (`backend/test/`, `**/piloto-*`) en una entrega posterior |
| Contenedor de prueba | Eliminado tras la prueba. La imagen queda solo en local |

## 11. Matriz de pruebas por perfil

Cada prueba se hace en 1440 px y en 390 px (móvil). Resultado: OK, Falla u Observación.

| Perfil | Pantalla o función | Prueba | Esperado |
|---|---|---|---|
| Administrador | Usuarios | Crear un usuario `@proysocial.local` con documento `00999…`; intentar un correo real | Crea; rechaza el correo real |
| Administrador | Grupos | Ver los grupos 2026B y sus metas | 3 grupos con metas |
| Administrador | Semestres | Ver 2026A y 2026B; intentar activar o editar | Se ven; activar o editar → bloqueado en pruebas |
| Administrador | Configuración y Responsables | Asignar y retirar un analista | Queda auditado |
| Administrador | Reportes institucionales | Generar el institucional, el semanal y el individual; exportar Excel y PDF | Cifras coherentes con el seguimiento |
| Coordinación | Dashboard y seguimiento general | Indicadores del semestre activo | Avance real frente a esperado |
| Coordinación | Indicadores y reportes | Por escuela, programa y docente; exportaciones | Funcionan. Con los datos actuales, todo en «Sin escuela» (§6) |
| Coordinación | Permisos | Intentar aprobar o importar | No disponible (403) |
| Gestor | Docentes asignados | Ver solo a Andrés y Laura | Sin acceso a María ni Carlos (403) |
| Gestor | Ajustes autorizados | Ajuste individual permitido | Auditado |
| Analista | Revisión definitiva | Aprobar u observar envíos de Carlos o Andrés | Cambio de estado; observación visible al docente |
| Analista | Reportes | Solo los docentes asignados | Alcance correcto |
| Pasante | Bandeja preliminar | Preaprobar un envío de Carlos (con el flujo activo) | Queda «preaprobado» |
| Pasante | Restricción | Intentar la aprobación definitiva | Denegada |
| Docente | Matriz y entregables | Ver la matriz 2026B; reportar un entregable con un enlace de evidencia sintético | Queda «enviado» |
| Docente | Mi desempeño | Indicadores, avances, metas, comportamiento semanal y mensual | Coherentes con el administrador |
| Docente | Observaciones | Ver la observación del analista y reenviar | Nuevo envío |
| Docente | Consulta histórica | Seleccionar 2026A | Vacía con los datos actuales (§6) |
| Todos | Aviso | Banda «ENTORNO DE PRUEBAS — DATOS FICTICIOS» y «Cambiar de perfil» | Siempre visibles |

## 12. Funcionalidades disponibles y pendientes

**Disponibles (fases 1–7):**
- correcciones de auditoría;
- indicadores unificados;
- permisos granulares y alcance;
- preaprobación (con fase31 y la variable activa);
- calendario dinámico por semestre;
- experiencia de indicadores del docente y metas;
- reportes institucionales, seguimiento semanal y reporte individual, con exportaciones Excel y PDF.

**Pendientes:**
- las limitaciones del §8;
- las fases 8 y 9 (carga institucional);
- la fase 10 (no iniciada);
- la fase 11 (auditoría final).

## 13. Reversión

| Situación | Acción |
|---|---|
| La revisión nueva no arranca | El tráfico sigue en `%REV_ANTERIOR%`. Revisar los registros: `gcloud logging read "resource.type=cloud_run_revision AND resource.labels.service_name=proysocial-piloto AND severity>=ERROR" --project %PROJECT% --limit 20 --freshness 30m` |
| Falla el humo en la URL `f7` | No mover el tráfico. `gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --remove-tags f7` |
| Problema tras mover el tráfico | `gcloud run services update-traffic %SERVICE% --project %PROJECT% --region %REGION% --to-revisions %REV_ANTERIOR%=100`. La revisión anterior es compatible con fase31 |
| Problema con la preaprobación | Revisión sin la variable: `gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --remove-env-vars PROYSOCIAL_FLUJO_PREAPROBACION`. Solo quita esa variable |
| Apagar el acceso de pruebas | `gcloud run services update %SERVICE% --project %PROJECT% --region %REGION% --update-env-vars DEMO_ENABLED=false` |
| Restaurar los datos de `proysocial_piloto` | Restauración **lógica** desde el `.dump` del 9.4 a una base nueva y cambio controlado, o `pg_restore --clean --if-exists` sobre `proysocial_piloto`, con autorización. **Nunca** `gcloud sql backups restore`, porque sobrescribiría SIPRA |
| fase31 | No se revierte: es aditiva e inerte con el flujo apagado |

## 14. Criterios de aceptación del Hito 7.1

1. Mismo enlace; servicio `proysocial-piloto` con una revisión nueva de la imagen `piloto-f7-20261228-ab4ac0e`; `main` sin cambios.
2. Acceso restringido al equipo evaluador, sin acceso administrativo anónimo desde Internet.
3. Humo y matriz del §11 en OK en la URL etiquetada antes de mover el tráfico.
4. Esquema con 38 migraciones (si se autoriza fase31) y respaldo lógico verificado previo.
5. Flujo docente → pasante → analista validado con el flujo activo solo en el piloto.
6. Sin correos enviados, sin datos reales, sin cambios en SIPRA, IAM (salvo el autorizado para el acceso), CPU, memoria ni Cloud SQL.
7. Revisión anterior registrada y reversión probada en papel.
