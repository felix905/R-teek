-- 015_proteger_lectura_notificaciones: recipients may only mark their own
-- notification as read; operational notification data remains immutable.

CREATE OR REPLACE FUNCTION notificaciones_guard() RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'estado' - 'leida_en')
       IS DISTINCT FROM (to_jsonb(OLD) - 'estado' - 'leida_en')
     OR OLD.estado <> 'no_leida'
     OR NEW.estado <> 'leida'
     OR NEW.leida_en IS NULL THEN
    RAISE EXCEPTION 'la notificacion solo puede marcarse como leida' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER IF EXISTS notificaciones_guard_trg ON notificaciones;
CREATE TRIGGER notificaciones_guard_trg BEFORE UPDATE ON notificaciones
  FOR EACH ROW EXECUTE FUNCTION notificaciones_guard();
