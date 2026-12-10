# ProySocial · API institucional — Compatibilidad Cloud Run IAM / tokens de Google / validador OIDC

Fecha: 2026-12-10. Estado: **verificado en documentación oficial y en pruebas locales; pendiente de comprobación en Cloud Run (no desplegado).**

## 1. Resultado

El esquema funciona sin suponer nada que Google no emita:

```
Persona del grupo de Datos ──(su identidad + permiso del grupo)──► IAM: genera ID token de la CUENTA LECTORA
   aud = URL del servicio · email = cuenta lectora · sub = uniqueId · email_verified = true · (sin grupos, sin scopes)
        │
        ▼
Cloud Run (sin allUsers) ── comprueba firma Google, aud = URL, run.invoker de la cuenta lectora ──► reenvía Authorization
        │
        ▼
API: valida de nuevo firma (JWKS de Google), iss, aud = INTEGRACION_AUDIENCIAS, exp/nbf/iat;
     busca la cuenta lectora en la lista de consumidores (por sub o correo verificado) → permiso integracion_lectura_completa
```

- **El permiso `integracion_lectura_completa` vive en la configuración del servidor** (lista de consumidores del secreto), no en el token. Google no emite claims de grupos, roles ni scopes en los ID tokens, y la API no lee ninguno (probado: un token con `groups`, `scope` o `permisos` inventados recibe 403).
- **Autorización por grupo sin registrar personas en la aplicación:** el grupo institucional recibe `roles/iam.serviceAccountOpenIdTokenCreator` sobre la cuenta lectora. Dar o quitar acceso = pertenecer o no al grupo. La aplicación solo conoce la cuenta lectora.
- **Procesos automáticos:** cada proceso tiene su propia cuenta de servicio con `roles/run.invoker`, registrada en la lista por `sub` (uniqueId) y correo.

## 2. Hechos verificados en la documentación oficial de Google

| # | Hecho | Fuente (docs.cloud.google.com) | Consecuencia en el diseño |
|---|---|---|---|
| H1 | Cloud Run exige `aud` = URL del servicio o una audiencia personalizada configurada; «The default Google-generated URL always remains as an accepted audience value». Los dominios personalizados no sirven como `aud`. | run/docs/authenticating/service-to-service · run/docs/configuring/custom-audiences | `INTEGRACION_AUDIENCIAS` = URL determinista `https://proysocial-integraciones-piloto-806151784585.us-east1.run.app`. Los clientes usan esa URL. |
| H2 | Con `X-Serverless-Authorization`, Cloud Run «removes the signature before passing the token to the user container»; si llegan ambos encabezados solo comprueba ese. | run/docs/authenticating/service-to-service | La API **solo** lee `Authorization` y siempre verifica la firma. Un token sin firma es 401 (probado). Los clientes deben usar `Authorization: Bearer`. |
| H3 | Para `Authorization` no se documenta ninguna alteración; el ejemplo oficial de recepción verifica el token de `Authorization` con su firma. | ídem | Compatible con el validador. **Se confirma al desplegar** (V5 de la guía de despliegue). |
| H4 | Los tokens de usuario de `gcloud auth print-identity-token` (sin `--audiences`) «lack an audience claim» específica del servicio. | run/docs/authenticating/developers | La API los rechaza (aud genérica `32555940559…` prohibida en la configuración). Las personas no usan su token propio. |
| H5 | `--include-email`: «the token will contain 'email' and 'email_verified' claims… should only be used for impersonate service account». `--impersonate-service-account` + `--audiences` está documentado. | sdk/gcloud/reference/auth/print-identity-token | Comando de la Modalidad A: `gcloud auth print-identity-token --impersonate-service-account=<lectora> --audiences=<URL> --include-email`. |
| H6 | `roles/iam.serviceAccountOpenIdTokenCreator` otorga solo `iam.serviceAccounts.getOpenIdToken` («If you only need to create OIDC ID tokens, use this role»). `serviceAccountTokenCreator` otorga además access tokens y firmas. | iam/docs/service-account-permissions | Se usa el rol mínimo `serviceAccountOpenIdTokenCreator`: el grupo puede pedir ID tokens de la lectora, nada más. |
| H7 | Los grupos de Google son principales válidos (`group:…`); `roles/run.invoker` se puede dar a `user` o `group`. | iam/docs/principal-identifiers · run/docs/authenticating/developers | Binding `group:<grupo>` sobre la cuenta lectora. |
| H8 | `gcloud sql users create` (autenticación integrada) concede automáticamente `cloudsqlsuperuser` (CREATEROLE, CREATEDB, LOGIN). | sql/docs/postgres/create-manage-users | El usuario de la API se crea por **SQL** con `scripts/integracion-rol.js` (la API no arrancaría con `cloudsqlsuperuser`). |
| H9 | Los ID tokens de cuentas de servicio incluyen `aud, azp, email, email_verified, exp`; ningún ID token de Google lleva claims de grupos. | docs/authentication/token-types | Autorización por `sub`/correo de la cuenta, no por grupo. |
| H10 | `google.oauth2.id_token.fetch_id_token` funciona con una llave de cuenta de servicio o con el metadata server (Compute Engine, App Engine, Cloud Run); no con credenciales de usuario. | googleapis.dev/python/google-auth (id_token) | El cliente Python usa: `gcloud` o `google-auth` con suplantación para personas, y el metadata server (`format=full`) para procesos en GCP. Sin llaves JSON. |
| H11 | El metadata server de Cloud Run entrega ID tokens con `identity?audience=…`; la documentación no garantiza el claim `email` en todos los casos. | run/docs/authenticating/service-to-service | Los procesos se registran por `sub` (uniqueId) **y** correo: basta cualquiera de los dos (probado sin `email`). |
| H12 | Con los Data Access audit logs de IAM activados, cada creación de credenciales de corta duración queda registrada con `principalEmail` de quien la pidió (ejemplo documentado para `GenerateAccessToken`). | iam/docs/audit-logging/examples-service-accounts | Trazabilidad individual de quién suplantó a la cuenta lectora. **Que `GenerateIdToken` aparezca igual no está documentado explícitamente: verificar al desplegar** (V14). |

## 3. Pruebas locales de compatibilidad (`backend/test/integraciones/compatibilidad-google.test.js`, 10/10)

Tokens firmados con un par RSA local pero con los claims exactos de Google, contra la app configurada como en Cloud Run:

| Caso | Resultado |
|---|---|
| Cuenta lectora suplantada (`iss` https://accounts.google.com, `aud` URL, `sub`/`azp` uniqueId, `email`, `email_verified: true`) | 200, consumidor `datos-cun-lector` |
| `iss` = `accounts.google.com` (la otra forma que usa Google) | 200 |
| Token sin `email` (metadata server o sin `--include-email`) de un proceso registrado por `sub` | 200, consumidor `etl-datos` |
| Mismo correo con `sub` distinto; con `email_verified: false` | 200; 403 |
| Token de usuario de gcloud (aud genérica) | 401 |
| Token de una persona con la URL como aud (persona no registrada) | 403 |
| Claims `groups`, `scope`, `permisos` inventados | 403 |
| aud = URL con hash, el piloto o la ruta `/integraciones/v1` | 401 |
| `X-Serverless-Authorization` sin firma / intacto, sin `Authorization` | 401 / 401 |
| `Authorization` válido + `X-Serverless-Authorization` sin firma | 200 |
| Vencido; firmado con llave no publicada | 401 |
| Generador de la lista de consumidores: marcadores sin reemplazar, correos que no son de cuenta de servicio | rechazados |

Flujo completo con el cliente Python (`scripts/integracion-local.js --simular-google`): el emisor local imita a IAM y entrega tokens de la cuenta lectora con la forma de Google. El cliente obtuvo y **renovó** tokens con un comando (como con `gcloud`), descargó todo el catálogo con conteos idénticos a la base, buscó por documento con POST y por lote, y el log del servidor no contuvo ningún documento.

## 4. Lo que solo se puede comprobar con el servicio desplegado

| # | Comprobación | Por qué no se puede en local |
|---|---|---|
| C1 | Cloud Run reenvía `Authorization` con la firma intacta (H3) | Comportamiento del borde de Cloud Run |
| C2 | Cloud Run acepta la URL determinista como `aud` y rechaza sin token, con token de usuario sin `run.invoker` y con tokens del piloto | IAM real |
| C3 | El grupo puede suplantar la cuenta lectora y alguien fuera del grupo no (`PERMISSION_DENIED … getOpenIdToken`) | IAM real y Google Groups |
| C4 | Los tokens reales de Google validan contra el JWKS de Google (`https://www.googleapis.com/oauth2/v3/certs`) | Llaves reales de Google |
| C5 | Conexión por el conector de Cloud SQL (`/cloudsql/…`) con el usuario SCRAM y verificación de arranque sobre `proysocial_piloto` | Instancia real |
| C6 | Secretos montados (contraseña y lista de consumidores) | Secret Manager |
| C7 | El *request log* de Cloud Run no contiene documentos; los 400 `documento_en_url` aparecen sin el número en la respuesta | Cloud Logging |
| C8 | `GenerateIdToken` aparece en los Data Access logs con la persona que suplantó (H12) | Auditoría de IAM |
| C9 | Latencia y conexiones contra Cloud SQL; el portal no se ve afectado | Instancia real compartida |
| C10 | Procesos en GCP: ID token del metadata server aceptado (por `sub`) | Metadata server real |

Los pasos exactos están en [DESPLIEGUE_PILOTO_GCP.md](DESPLIEGUE_PILOTO_GCP.md) §5.

## 5. Alternativas evaluadas

| Opción | Decisión | Motivo |
|---|---|---|
| **Suplantación de cuenta lectora concedida a un grupo** | **Elegida** | Acceso por grupo sin tocar la app; tokens de 1 h; sin llaves; rol mínimo; trazabilidad individual en auditoría de IAM |
| Registrar a cada persona en la lista de consumidores | Descartada como mecanismo principal (sigue disponible, `tipo: "persona"`) | Obliga a editar el secreto y redesplegar por cada alta o baja; además los tokens de usuario de gcloud no traen la audiencia del servicio |
| La app consulta la membresía del grupo (Cloud Identity / Admin SDK) | Descartada | Requiere permisos de administración del directorio y una dependencia externa por petición |
| Identity-Aware Proxy (IAP) con grupo | Posible a futuro | Pensado para navegador; para scripts exige un cliente OAuth y otra validación de cabeceras (`X-Goog-IAP-JWT-Assertion`) |
| API Key estática | Descartada | Prohibida como mecanismo único; no identifica personas y es una credencial permanente |
