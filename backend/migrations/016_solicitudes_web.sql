-- 016_solicitudes_web: public contact requests with tenant-independent intake.
-- Public callers can insert only in the explicit public transaction context.

CREATE TABLE solicitudes_web (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre text NOT NULL CHECK (length(btrim(nombre)) BETWEEN 2 AND 150),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  empresa text NOT NULL CHECK (length(btrim(empresa)) BETWEEN 2 AND 200),
  telefono text CHECK (telefono IS NULL OR length(telefono) <= 40),
  mensaje text NOT NULL CHECK (length(btrim(mensaje)) BETWEEN 10 AND 3000),
  version_privacidad text NOT NULL,
  estado text NOT NULL DEFAULT 'nueva' CHECK (estado IN ('nueva','en_revision','contactada','cerrada')),
  recibida_en timestamptz NOT NULL DEFAULT now(),
  actualizada_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX solicitudes_web_fecha_idx ON solicitudes_web (recibida_en DESC);
CREATE INDEX solicitudes_web_estado_fecha_idx ON solicitudes_web (estado, recibida_en DESC);

CREATE FUNCTION solicitudes_web_actualizada() RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'estado' - 'actualizada_en')
       IS DISTINCT FROM (to_jsonb(OLD) - 'estado' - 'actualizada_en')
     OR (OLD.estado = 'cerrada' AND NEW.estado <> OLD.estado) THEN
    RAISE EXCEPTION 'los datos de contacto recibidos son inmutables' USING ERRCODE = '23514';
  END IF;
  NEW.actualizada_en := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER solicitudes_web_actualizada_trg BEFORE UPDATE ON solicitudes_web
  FOR EACH ROW EXECUTE FUNCTION solicitudes_web_actualizada();

ALTER TABLE solicitudes_web ENABLE ROW LEVEL SECURITY;
ALTER TABLE solicitudes_web FORCE ROW LEVEL SECURITY;
CREATE POLICY solicitudes_web_public_ins ON solicitudes_web FOR INSERT WITH CHECK (
  app_usuario_id() IS NULL
  AND app_empresa_id() IS NULL
  AND NOT app_plataforma()
  AND COALESCE(current_setting('app.modo', true), '') = 'publico'
);
CREATE POLICY solicitudes_web_plataforma_sel ON solicitudes_web FOR SELECT USING (app_plataforma());
CREATE POLICY solicitudes_web_plataforma_upd ON solicitudes_web FOR UPDATE
  USING (app_plataforma())
  WITH CHECK (app_plataforma());

GRANT SELECT, INSERT, UPDATE ON solicitudes_web TO pb_app;
