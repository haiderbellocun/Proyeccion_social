-- Fase 31 · Revisión preliminar (preaprobación). docs/FLUJO_PREAPROBACION.md §6.
--
-- ADITIVA y compatible con el código anterior:
--   · NO agrega valores a estado_revision: «preaprobado» es la clasificación de un entregable 'enviado' cuya revisión preliminar
--     corresponde al envío vigente (preaprobado_envio = num_envios). Un reenvío incrementa num_envios y la invalida sin borrarla.
--   · Las tres columnas nacen en NULL para todas las filas existentes: ningún aprobado histórico se convierte en preaprobado y no se crea
--     ninguna revisión preliminar ficticia. No se modifica ningún dato ni fecha.
--   · El historial de cada preaprobación (actor, envío, evidencias) queda en entregable_eventos y auditoria_eventos; estas columnas solo
--     guardan la marca VIGENTE.
--   · Con compuerta propia (PROYSOCIAL_APLICAR_FASE31). Depende de fase29 (roles analista/pasante, alcance y auditoría); por orden del
--     ejecutor no se aplica mientras fase29 o fase30 sigan pendientes.
--   · El ejecutor la corre en una sola transacción junto con su registro en schema_migrations: si algo falla, no queda nada a medias.
--   · Idempotente: una segunda ejecución no duplica columnas, restricciones ni índices.

ALTER TABLE proyecto_entregables
  ADD COLUMN IF NOT EXISTS preaprobado_por   INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS preaprobado_en    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS preaprobado_envio INTEGER;

DO $$
BEGIN
  -- Sin metadatos parciales: o no hay preaprobación vigente, o están los tres datos.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pe_preaprobacion_completa') THEN
    ALTER TABLE proyecto_entregables ADD CONSTRAINT chk_pe_preaprobacion_completa CHECK (
      (preaprobado_por IS NULL AND preaprobado_en IS NULL AND preaprobado_envio IS NULL)
      OR (preaprobado_por IS NOT NULL AND preaprobado_en IS NOT NULL AND preaprobado_envio IS NOT NULL)
    );
  END IF;
  -- Sin preaprobaciones de envíos inexistentes: el envío revisado existe (1..num_envios). num_envios solo se incrementa.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_pe_preaprobacion_envio') THEN
    ALTER TABLE proyecto_entregables ADD CONSTRAINT chk_pe_preaprobacion_envio CHECK (
      preaprobado_envio IS NULL OR (preaprobado_envio >= 1 AND preaprobado_envio <= COALESCE(num_envios, 0))
    );
  END IF;
END $$;

-- Colas de la bandeja (pendientes de revisión preliminar o definitiva) sin recorrer aprobados ni observados históricos.
CREATE INDEX IF NOT EXISTS idx_pe_revision_en_curso
  ON proyecto_entregables (estado_revision, preaprobado_envio)
  WHERE estado_revision = 'enviado';
