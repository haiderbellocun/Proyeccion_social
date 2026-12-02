-- ============================================================
-- FASE 30: Documento de identidad de los usuarios (observaciones del piloto, R6)
--
-- APLICACIÓN CON COMPUERTA: migrate.js solo la ejecuta con PROYSOCIAL_APLICAR_FASE30=1.
--
-- · tipo_documento y numero_documento son TEXTO (nunca numéricos): se conservan ceros iniciales y letras (pasaporte, PPT…).
-- · El número se guarda NORMALIZADO por la aplicación: mayúsculas, sin espacios, puntos ni guiones.
-- · Ambos campos van juntos (los dos vacíos o los dos con valor). Los usuarios existentes quedan con NULL: no se inventa ningún número.
-- · Unicidad por (tipo, número): dos personas no comparten el mismo documento del mismo tipo. Números iguales con tipos distintos
--   (p. ej. CC 123 y PA 123) se permiten porque son documentos diferentes. La lista de tipos queda pendiente de validación institucional.
-- · Dato personal: no se expone en el login, en la demostración ni en endpoints de docentes; ver docs/MEJORAS_PROYSOCIAL_OBSERVACIONES_PILOTO.md.
-- Aditiva e idempotente.
-- ============================================================

ALTER TABLE usuarios
  ADD COLUMN IF NOT EXISTS tipo_documento VARCHAR(5),
  ADD COLUMN IF NOT EXISTS numero_documento VARCHAR(20);

ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS chk_usuarios_documento;
ALTER TABLE usuarios ADD CONSTRAINT chk_usuarios_documento CHECK (
  (tipo_documento IS NULL AND numero_documento IS NULL)
  OR (
    -- NOT NULL explícito: en PostgreSQL un CHECK que evalúa a NULL se acepta (un tipo sin número pasaría sin esta condición).
    tipo_documento IS NOT NULL AND numero_documento IS NOT NULL
    AND tipo_documento IN ('CC', 'CE', 'TI', 'PA', 'PPT', 'PEP')
    AND (
      (tipo_documento IN ('CC', 'TI') AND numero_documento ~ '^[0-9]{3,15}$')
      OR (tipo_documento IN ('CE', 'PA', 'PPT', 'PEP') AND numero_documento ~ '^[A-Z0-9]{3,20}$')
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_usuarios_documento
  ON usuarios (tipo_documento, numero_documento)
  WHERE numero_documento IS NOT NULL;

-- REVERSIÓN (manual, borra los documentos registrados):
--   DROP INDEX IF EXISTS uq_usuarios_documento; ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS chk_usuarios_documento;
--   ALTER TABLE usuarios DROP COLUMN IF EXISTS numero_documento, DROP COLUMN IF EXISTS tipo_documento;
--   DELETE FROM schema_migrations WHERE nombre = 'fase30_documento_identidad.sql';
