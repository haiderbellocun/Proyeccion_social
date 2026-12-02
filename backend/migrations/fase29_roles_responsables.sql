-- ============================================================
-- FASE 29: Roles administrativos y responsables de docentes (observaciones del piloto, R2 · R3 · R5)
--
-- APLICACIÓN CON COMPUERTA: migrate.js solo la ejecuta con PROYSOCIAL_APLICAR_FASE29=1. Sin la variable queda «Pendiente» y el código
-- sigue funcionando para administrador y docente (las funciones nuevas responden 503 ESQUEMA_PENDIENTE).
--
-- 1. usuarios.rol admite seis perfiles: admin (administrador técnico), coordinacion, gestor, analista, pasante y docente.
-- 2. docente_responsables: relación ADMINISTRATIVA docente → responsable (analista, gestor o pasante) por semestre, con vigencias.
--    Es independiente de usuarios.grupo_matriz_id y del historial docente–grupo (fase28): no los lee ni los modifica.
--    · Una relación por TIPO de responsable: cambiar el analista no toca al gestor y cada cambio queda en su propia fila.
--    · Como máximo UNA fila vigente por (docente, semestre, tipo): un analista principal y, opcionalmente, un gestor y un pasante.
--    · El historial no se borra ni se reescribe: una fila cerrada es inmutable; no se eliminan filas.
-- 3. auditoria_eventos: registro inmutable (solo inserción) de operaciones sensibles (roles, responsables, documento de identidad).
--
-- Aditiva e idempotente. No modifica datos existentes: los usuarios actuales conservan su rol (admin o docente).
-- ============================================================

DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'usuarios'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mrol\M'
      AND conname <> 'chk_usuarios_rol'
  LOOP
    EXECUTE format('ALTER TABLE usuarios DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS chk_usuarios_rol;
ALTER TABLE usuarios ADD CONSTRAINT chk_usuarios_rol
  CHECK (rol IN ('admin', 'coordinacion', 'gestor', 'analista', 'pasante', 'docente'));

CREATE TABLE IF NOT EXISTS docente_responsables (
  id              BIGSERIAL PRIMARY KEY,
  docente_id      INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  responsable_id  INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE RESTRICT,
  tipo            VARCHAR(10) NOT NULL CHECK (tipo IN ('analista', 'gestor', 'pasante')),
  semestre        VARCHAR(10) NOT NULL REFERENCES semestres(codigo) ON UPDATE CASCADE ON DELETE RESTRICT,
  vigente         BOOLEAN NOT NULL DEFAULT TRUE,
  inicio          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fin             TIMESTAMPTZ,
  asignado_por    INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT,
  motivo          TEXT NOT NULL CHECK (length(btrim(motivo)) BETWEEN 5 AND 500),
  cerrado_por     INTEGER REFERENCES usuarios(id) ON DELETE RESTRICT,
  motivo_cierre   TEXT,
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dr_distintos CHECK (docente_id <> responsable_id),
  CONSTRAINT chk_dr_vigencia CHECK ((vigente AND fin IS NULL AND cerrado_por IS NULL) OR (NOT vigente AND fin IS NOT NULL AND fin >= inicio))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dr_vigente_por_tipo
  ON docente_responsables (docente_id, semestre, tipo) WHERE vigente;
CREATE INDEX IF NOT EXISTS idx_dr_responsable_semestre
  ON docente_responsables (responsable_id, semestre) WHERE vigente;
CREATE INDEX IF NOT EXISTS idx_dr_docente
  ON docente_responsables (docente_id, semestre);

-- Reglas que también protegen escrituras manuales: el docente debe tener rol docente; el responsable, el rol de su tipo.
-- Una fila cerrada no cambia; una vigente solo puede cerrarse (vigente → false con fin, autor y motivo). No se eliminan filas.
CREATE OR REPLACE FUNCTION fn_docente_responsables_reglas() RETURNS TRIGGER AS $$
DECLARE
  v_rol_doc TEXT;
  v_rol_resp TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'HISTORICO_PROTEGIDO: el historial de responsables no se elimina' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NOT OLD.vigente THEN
      RAISE EXCEPTION 'HISTORICO_PROTEGIDO: una asignación cerrada no se modifica' USING ERRCODE = '23514';
    END IF;
    IF NEW.docente_id <> OLD.docente_id OR NEW.responsable_id <> OLD.responsable_id OR NEW.tipo <> OLD.tipo
       OR NEW.semestre <> OLD.semestre OR NEW.inicio <> OLD.inicio OR NEW.motivo <> OLD.motivo
       OR NEW.asignado_por IS DISTINCT FROM OLD.asignado_por THEN
      RAISE EXCEPTION 'HISTORICO_PROTEGIDO: una asignación vigente solo puede cerrarse' USING ERRCODE = '23514';
    END IF;
    NEW.actualizado_en := NOW();
    RETURN NEW;
  END IF;
  SELECT rol INTO v_rol_doc FROM usuarios WHERE id = NEW.docente_id;
  SELECT rol INTO v_rol_resp FROM usuarios WHERE id = NEW.responsable_id;
  IF v_rol_doc IS NOT NULL AND v_rol_doc <> 'docente' THEN
    RAISE EXCEPTION 'ROL_INVALIDO: solo se asignan responsables a usuarios con rol docente' USING ERRCODE = '23514';
  END IF;
  IF v_rol_resp IS NOT NULL AND v_rol_resp <> NEW.tipo THEN
    RAISE EXCEPTION 'ROL_INVALIDO: el responsable debe tener el rol %', NEW.tipo USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_docente_responsables_reglas ON docente_responsables;
CREATE TRIGGER trg_docente_responsables_reglas
  BEFORE INSERT OR UPDATE OR DELETE ON docente_responsables
  FOR EACH ROW EXECUTE FUNCTION fn_docente_responsables_reglas();

-- Un cambio de rol no puede dejar asignaciones vigentes incoherentes (p. ej. un analista con docentes que pasa a docente).
CREATE OR REPLACE FUNCTION fn_usuarios_rol_responsables() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.rol IS DISTINCT FROM OLD.rol THEN
    IF EXISTS (SELECT 1 FROM docente_responsables WHERE vigente AND docente_id = NEW.id) AND NEW.rol <> 'docente' THEN
      RAISE EXCEPTION 'RESPONSABLES_VIGENTES: el docente tiene responsables vigentes; ciérrelos antes de cambiar su rol' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM docente_responsables WHERE vigente AND responsable_id = NEW.id AND tipo <> NEW.rol) THEN
      RAISE EXCEPTION 'RESPONSABLES_VIGENTES: el usuario tiene docentes asignados; reasígnelos antes de cambiar su rol' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_usuarios_rol_responsables ON usuarios;
CREATE TRIGGER trg_usuarios_rol_responsables
  BEFORE UPDATE OF rol ON usuarios
  FOR EACH ROW EXECUTE FUNCTION fn_usuarios_rol_responsables();

CREATE TABLE IF NOT EXISTS auditoria_eventos (
  id          BIGSERIAL PRIMARY KEY,
  -- Sin clave foránea a propósito: la auditoría no debe impedir operaciones existentes (p. ej. eliminar un usuario sin historia
  -- académica) ni perder el autor (SET NULL). Los ids de usuarios son SERIAL y no se reutilizan.
  actor_id    INTEGER,
  accion      VARCHAR(60) NOT NULL,
  entidad     VARCHAR(40) NOT NULL,
  entidad_id  TEXT,
  detalle     JSONB NOT NULL DEFAULT '{}'::jsonb,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auditoria_entidad ON auditoria_eventos (entidad, entidad_id, creado_en DESC);
CREATE INDEX IF NOT EXISTS idx_auditoria_actor ON auditoria_eventos (actor_id, creado_en DESC);

CREATE OR REPLACE FUNCTION fn_auditoria_inmutable() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'HISTORICO_PROTEGIDO: la auditoría es de solo inserción' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_auditoria_inmutable ON auditoria_eventos;
CREATE TRIGGER trg_auditoria_inmutable
  BEFORE UPDATE OR DELETE ON auditoria_eventos
  FOR EACH ROW EXECUTE FUNCTION fn_auditoria_inmutable();

-- ============================================================
-- REVERSIÓN (manual, solo si no se registró ninguna asignación ni evento; requiere que no existan usuarios con roles nuevos):
--   DROP TABLE IF EXISTS auditoria_eventos; DROP TABLE IF EXISTS docente_responsables;
--   DROP FUNCTION IF EXISTS fn_auditoria_inmutable(); DROP FUNCTION IF EXISTS fn_docente_responsables_reglas();
--   DROP TRIGGER IF EXISTS trg_usuarios_rol_responsables ON usuarios; DROP FUNCTION IF EXISTS fn_usuarios_rol_responsables();
--   ALTER TABLE usuarios DROP CONSTRAINT chk_usuarios_rol; ALTER TABLE usuarios ADD CONSTRAINT usuarios_rol_check CHECK (rol IN ('admin','docente'));
--   DELETE FROM schema_migrations WHERE nombre = 'fase29_roles_responsables.sql';
-- ============================================================
