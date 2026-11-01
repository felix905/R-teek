-- 009_fix_asignaciones_estado: las validaciones de disponibilidad y solapamiento solo
-- aplican a asignaciones vigentes (pendiente/aceptada). Asi una asignacion aceptada puede
-- cancelarse o reemplazarse aunque el conductor o el vehiculo hayan cambiado de estado
-- despues de la aceptacion. Reemplaza la funcion creada en 008; no toca datos.

SELECT set_config('app.plataforma', 'on', true);

CREATE OR REPLACE FUNCTION asignaciones_compatibles() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  v_ct_estado text;
  v_licencia date;
  v_vehiculo_estado text;
  v_servicio record;
  v_fin timestamptz;
BEGIN
  IF NEW.estado NOT IN ('pendiente','aceptada') THEN
    RETURN NEW;
  END IF;

  SELECT estado, licencia_vencimiento INTO v_ct_estado, v_licencia
    FROM conductor_transportista
   WHERE id = NEW.conductor_transportista_id
     AND empresa_transportista_id = NEW.empresa_transportista_id;
  IF v_ct_estado IS NULL THEN
    RAISE EXCEPTION 'el conductor no pertenece a la transportista' USING ERRCODE = '23514';
  END IF;
  IF v_ct_estado <> 'activo' THEN
    RAISE EXCEPTION 'el conductor no esta activo' USING ERRCODE = '23514';
  END IF;
  IF v_licencia IS NOT NULL AND v_licencia < current_date THEN
    RAISE EXCEPTION 'la licencia del conductor esta vencida' USING ERRCODE = '23514';
  END IF;

  SELECT estado INTO v_vehiculo_estado
    FROM vehiculos
   WHERE id = NEW.vehiculo_id AND empresa_id = NEW.empresa_transportista_id;
  IF v_vehiculo_estado IS NULL THEN
    RAISE EXCEPTION 'el vehiculo no pertenece a la transportista' USING ERRCODE = '23514';
  END IF;
  IF v_vehiculo_estado <> 'activo' THEN
    RAISE EXCEPTION 'el vehiculo no esta disponible' USING ERRCODE = '23514';
  END IF;

  SELECT estado, empresa_transportista_id, hora_salida, hora_llegada_estimada INTO v_servicio
    FROM servicios WHERE id = NEW.servicio_id;
  IF v_servicio.empresa_transportista_id IS DISTINCT FROM NEW.empresa_transportista_id THEN
    RAISE EXCEPTION 'el servicio no pertenece a la transportista' USING ERRCODE = '23514';
  END IF;
  IF v_servicio.estado = 'cancelado' THEN
    RAISE EXCEPTION 'el servicio esta cancelado' USING ERRCODE = '23514';
  END IF;

  -- Serializa altas concurrentes del mismo conductor o vehiculo.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.conductor_transportista_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.vehiculo_id::text, 0));
  v_fin := COALESCE(v_servicio.hora_llegada_estimada, v_servicio.hora_salida + interval '2 hours');
  IF EXISTS (
    SELECT 1
      FROM asignaciones a
      JOIN servicios s ON s.id = a.servicio_id
     WHERE a.id <> NEW.id
       AND a.empresa_transportista_id = NEW.empresa_transportista_id
       AND a.estado IN ('pendiente','aceptada')
       AND a.servicio_id <> NEW.servicio_id
       AND (a.conductor_transportista_id = NEW.conductor_transportista_id OR a.vehiculo_id = NEW.vehiculo_id)
       AND s.estado <> 'cancelado'
       AND s.hora_salida < v_fin
       AND v_servicio.hora_salida < COALESCE(s.hora_llegada_estimada, s.hora_salida + interval '2 hours')
  ) THEN
    RAISE EXCEPTION 'el conductor o el vehiculo ya estan asignados en un horario que se solapa'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
