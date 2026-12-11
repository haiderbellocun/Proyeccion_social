# Colección Bruno · API institucional v1

Bruno guarda las peticiones como texto (`.bru`), así que se pueden revisar en git. La colección (34 peticiones) prueba el **contrato** de los bloques 1 y 2:
autenticación (anónimo, token del piloto, identidad no registrada), solo consulta (405, POST solo en `/personas/buscar`), personas con
documento completo como texto, paginación por cursor sin duplicados, búsqueda segura por documento (número en el cuerpo), documento en la URL
rechazado (400), persona por id, calidad de documentos, semestres, catálogos, plantillas, iniciativas, entregables calculados (dos páginas y
detalle), responsables, evidencias sin enlaces, los cuatro indicadores y errores uniformes. No contiene credenciales.

## Ejecutar en local

1. En `backend/`: `node scripts/integracion-local.js` (usa `proysocial_test` en localhost; crea un rol temporal de solo lectura y lo elimina al salir).
2. Copiar los tres tokens impresos como variables secretas del entorno `local-proysocial_test` (en la app de Bruno, o con `--env-var` en la CLI).
3. Instalar la CLI oficial una sola vez, aislada del backend: `cd ../herramientas && npm ci --ignore-scripts`.
4. Desde esta carpeta: `../herramientas/node_modules/.bin/bru run --env local-proysocial_test --env-var token=… --env-var tokenNoAutorizado=… --env-var tokenPiloto=…`
5. Detener el lanzador. En Windows, si se detiene sin Ctrl+C, el rol temporal se elimina en el siguiente arranque.

Última ejecución (2026-12-11, `@usebruno/cli` 4.4.0, base `proysocial_test`, GRANT corregido por columna): 34 peticiones, 50/50 pruebas.

Los tokens del lanzador local están firmados con una llave efímera que solo existe en memoria: no sirven en ningún otro servidor.
Para el servicio en GCP (cuando se autorice) se usa un ID token real: ver `../GUIA_INGENIEROS_DATOS.md`.
