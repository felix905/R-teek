-- 008_asignaciones: asignaciones de conductor y vehiculo, su historial e incidencias.
-- Aditiva: no modifica 001-007 ni borra datos. Se ejecuta como pb_migrator.
-- Contexto por transaccion: app.usuario_id, app.empresa_id, app.plataforma, app.modo, app.permisos.
--
-- Reglas implementadas:
--   * Una sola asignacion vigente (pendiente/aceptada) por servicio.
--   * El conductor y el vehiculo deben estar activos y pertenecer a la transportista.
--   * No se solapan dos asignaciones vigentes del mismo conductor o vehiculo.
--     Para servicios sin hora de llegada estimada se assume una duracion de 2 horas;
--     es una regla operativa minima y explicita, no una invencion silenciosa.
--   * El conductor solo puede aceptar o rechazar SU propuesta; no modifica nada mas.
--   * Un rechazo genera una incidencia tipo 'rechazo' en la misma transaccion.

SELECT set_config('app.plataforma', 'on', true);

-- ---------- Tablas ----------

CREATE TABLE asignaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  servicio_id uuid NOT NULL,
  conductor_transportista_id uuid NOT NULL,
  conductor_id uuid NOT NULL,
  vehiculo_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'pendiente'
    CHECK (estado IN ('pendiente','aceptada','rechazada','cancelada','reemplazada')),
  propuesta_en timestamptz NOT NULL DEFAULT now(),
  respondida_en timestamptz,
  respuesta_motivo text,
  asignado_desde timestamptz,
  asignado_hasta timestamptz,
  asignado_por uuid REFERENCES usuarios(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (respondida_en IS NULL OR respondida_en >= propuesta_en),
  CHECK (asignado_hasta IS NULL OR asignado_desde IS NULL OR asignado_hasta >= asignado_desde),
  CHECK (estado NOT IN ('aceptada','rechazada') OR respondida_en IS NOT NULL),
  CHECK (estado <> 'rechazada' OR (respuesta_motivo IS NOT NULL AND btrim(respuesta_motivo) <> '')),
  UNIQUE (id, empresa_transportista_id),
  FOREIGN KEY (servicio_id, empresa_transportista_id)
    REFERENCES servicios (id, empresa_transportista_id),
  FOREIGN KEY (conductor_transportista_id, empresa_transportista_id, conductor_id)
    REFERENCES conductor_transportista (id, empresa_transportista_id, conductor_id),
  FOREIGN KEY (vehiculo_id, empresa_transportista_id)
    REFERENCES vehiculos (id, empresa_id)
);
CREATE UNIQUE INDEX asignaciones_vigente_uq ON asignaciones (servicio_id)
  WHERE estado IN ('pendiente','aceptada');
CREATE INDEX asignaciones_conductor_idx ON asignaciones (empresa_transportista_id, conductor_id, asignado_desde);
CREATE INDEX asignaciones_vehiculo_idx ON asignaciones (empresa_transportista_id, vehiculo_id, asignado_desde);
CREATE INDEX asignaciones_servicio_idx ON asignaciones (servicio_id, propuesta_en DESC);

CREATE TABLE eventos_asignacion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  asignacion_id uuid NOT NULL,
  actor_usuario_id uuid REFERENCES usuarios(id),
  tipo text NOT NULL
    CHECK (tipo IN ('propuesta','aceptacion','rechazo','cancelacion','reasignacion','modificacion')),
  motivo text,
  datos_anteriores jsonb,
  datos_nuevos jsonb,
  ocurrido_en timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (asignacion_id, empresa_transportista_id)
    REFERENCES asignaciones (id, empresa_transportista_id)
);
CREATE INDEX eventos_asignacion_idx ON eventos_asignacion (empresa_transportista_id, asignacion_id, ocurrido_en);
CREATE INDEX eventos_asignacion_actor_idx ON eventos_asignacion (actor_usuario_id, ocurrido_en DESC);

CREATE TABLE incidencias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  servicio_id uuid,
  asignacion_id uuid,
  reportada_por uuid REFERENCES usuarios(id),
  tipo text NOT NULL
    CHECK (tipo IN ('rechazo','retraso','accidente','problema_pasajero','cambio_ruta','fallo_operativo','observacion')),
  severidad text NOT NULL DEFAULT 'media'
    CHECK (severidad IN ('baja','media','alta','critica')),
  descripcion text NOT NULL CHECK (btrim(descripcion) <> ''),
  estado text NOT NULL DEFAULT 'abierta'
    CHECK (estado IN ('abierta','en_revision','resuelta','cerrada')),
  responsable_id uuid REFERENCES usuarios(id),
  ocurrido_en timestamptz NOT NULL DEFAULT now(),
  resuelta_en timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (servicio_id IS NOT NULL OR asignacion_id IS NOT NULL),
  CHECK (resuelta_en IS NULL OR resuelta_en >= ocurrido_en),
  UNIQUE (id, empresa_id),
  FOREIGN KEY (servicio_id, empresa_id)
    REFERENCES servicios (id, empresa_transportista_id),
  FOREIGN KEY (asignacion_id, empresa_id)
    REFERENCES asignaciones (id, empresa_transportista_id)
);
CREATE INDEX incidencias_estado_idx ON incidencias (empresa_id, estado, severidad);
CREATE INDEX incidencias_tipo_idx ON incidencias (empresa_id, tipo, ocurrido_en DESC);
CREATE INDEX incidencias_servicio_idx ON incidencias (servicio_id, ocurrido_en DESC);

-- ---------- Integridad ----------

CREATE TRIGGER asignaciones_cap BEFORE INSERT OR UPDATE OF empresa_transportista_id ON asignaciones
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_transportista_id', 'transportista');

-- Conductor y vehiculo activos, del mismo tenant, y sin solapamiento de horarios.
CREATE FUNCTION asignaciones_compatibles() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  v_ct_estado text;
  v_licencia date;
  v_vehiculo_estado text;
  v_servicio record;
  v_fin timestamptz;
BEGIN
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

  IF NEW.estado IN ('pendiente','aceptada') THEN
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
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER asignaciones_compatibles_trg BEFORE INSERT OR UPDATE OF conductor_transportista_id, vehiculo_id, servicio_id, estado
  ON asignaciones FOR EACH ROW EXECUTE FUNCTION asignaciones_compatibles();

-- La propuesta es inmutable: cambiar de conductor/vehiculo crea otra fila (reasignacion).
-- El conductor solo puede pasar su propuesta a aceptada o rechazada.
CREATE FUNCTION asignaciones_guard() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.empresa_transportista_id IS DISTINCT FROM OLD.empresa_transportista_id
     OR NEW.servicio_id IS DISTINCT FROM OLD.servicio_id
     OR NEW.conductor_transportista_id IS DISTINCT FROM OLD.conductor_transportista_id
     OR NEW.conductor_id IS DISTINCT FROM OLD.conductor_id
     OR NEW.vehiculo_id IS DISTINCT FROM OLD.vehiculo_id
     OR NEW.propuesta_en IS DISTINCT FROM OLD.propuesta_en
     OR NEW.asignado_por IS DISTINCT FROM OLD.asignado_por THEN
    RAISE EXCEPTION 'la propuesta de asignacion no se modifica; crea una reasignacion' USING ERRCODE = '42501';
  END IF;

  IF NEW.estado IS DISTINCT FROM OLD.estado AND NOT (
       (OLD.estado = 'pendiente' AND NEW.estado IN ('aceptada','rechazada','cancelada','reemplazada'))
    OR (OLD.estado = 'aceptada' AND NEW.estado IN ('cancelada','reemplazada'))
  ) THEN
    RAISE EXCEPTION 'transicion de asignacion no permitida' USING ERRCODE = '23514';
  END IF;

  IF NOT app_plataforma() AND NOT app_permiso('asignaciones.gestionar') THEN
    IF NOT (OLD.estado = 'pendiente' AND NEW.estado IN ('aceptada','rechazada')) THEN
      RAISE EXCEPTION 'el conductor solo puede aceptar o rechazar su propuesta' USING ERRCODE = '42501';
    END IF;
    IF NEW.asignado_hasta IS DISTINCT FROM OLD.asignado_hasta THEN
      RAISE EXCEPTION 'el conductor no puede fijar el fin de la asignacion' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER asignaciones_guard_trg BEFORE UPDATE ON asignaciones
  FOR EACH ROW EXECUTE FUNCTION asignaciones_guard();

-- Un rechazo deja incidencia operativa enlazada al servicio y a la asignacion.
CREATE FUNCTION asignaciones_incidencia_rechazo() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.estado = 'rechazada' AND OLD.estado = 'pendiente' THEN
    INSERT INTO incidencias (empresa_id, servicio_id, asignacion_id, reportada_por, tipo, severidad, descripcion, ocurrido_en)
    VALUES (
      NEW.empresa_transportista_id,
      NEW.servicio_id,
      NEW.id,
      app_usuario_id(),
      'rechazo',
      'media',
      COALESCE(NULLIF(btrim(NEW.respuesta_motivo), ''), 'Asignacion rechazada por el conductor'),
      now()
    );
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER asignaciones_incidencia_rechazo_trg AFTER UPDATE OF estado ON asignaciones
  FOR EACH ROW EXECUTE FUNCTION asignaciones_incidencia_rechazo();

CREATE TRIGGER asignaciones_upd BEFORE UPDATE ON asignaciones
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER incidencias_upd BEFORE UPDATE ON incidencias
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- El conductor solo puede mover el estado del servicio entre planificado y asignado,
-- y solo si una asignacion aceptada suya lo respalda. No puede tocar otros datos.
CREATE FUNCTION servicios_conductor_guard() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE v_ok boolean;
BEGIN
  IF app_plataforma() OR app_permiso('servicios.gestionar') THEN
    RETURN NEW;
  END IF;
  IF NOT app_tiene_permiso('conductor.perfil_propio') THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'estado' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'estado' - 'updated_at') THEN
    RAISE EXCEPTION 'el conductor no puede modificar otros datos del servicio' USING ERRCODE = '42501';
  END IF;
  IF NEW.estado IS NOT DISTINCT FROM OLD.estado THEN
    RETURN NEW;
  END IF;
  IF OLD.estado = 'planificado' AND NEW.estado = 'asignado' THEN
    SELECT EXISTS (
      SELECT 1
        FROM asignaciones a
        JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
       WHERE a.servicio_id = NEW.id
         AND a.estado = 'aceptada'
         AND ct.usuario_id = app_usuario_id()
    ) INTO v_ok;
    IF v_ok THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'transicion de servicio no permitida para el conductor' USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER servicios_conductor_guard_trg BEFORE UPDATE ON servicios
  FOR EACH ROW EXECUTE FUNCTION servicios_conductor_guard();

-- ---------- RLS (forzada) ----------
ALTER TABLE asignaciones ENABLE ROW LEVEL SECURITY;        ALTER TABLE asignaciones FORCE ROW LEVEL SECURITY;
ALTER TABLE eventos_asignacion ENABLE ROW LEVEL SECURITY;  ALTER TABLE eventos_asignacion FORCE ROW LEVEL SECURITY;
ALTER TABLE incidencias ENABLE ROW LEVEL SECURITY;         ALTER TABLE incidencias FORCE ROW LEVEL SECURITY;

-- La transportista ve sus asignaciones; el conductor solo las suyas.
CREATE POLICY asignaciones_sel ON asignaciones FOR SELECT USING (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('asignaciones.ver'))
  OR (app_tiene_permiso('asignaciones.responder') AND EXISTS (
        SELECT 1 FROM conductor_transportista ct
         WHERE ct.id = asignaciones.conductor_transportista_id
           AND ct.usuario_id = app_usuario_id()
           AND ct.empresa_transportista_id = app_empresa_id()
      ))
);
CREATE POLICY asignaciones_ins ON asignaciones FOR INSERT WITH CHECK (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('asignaciones.gestionar'))
);
CREATE POLICY asignaciones_upd ON asignaciones FOR UPDATE
  USING (
    app_plataforma()
    OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('asignaciones.gestionar'))
    OR (app_tiene_permiso('asignaciones.responder') AND EXISTS (
          SELECT 1 FROM conductor_transportista ct
           WHERE ct.id = asignaciones.conductor_transportista_id
             AND ct.usuario_id = app_usuario_id()
             AND ct.empresa_transportista_id = app_empresa_id()
        ))
  )
  WITH CHECK (
    app_plataforma()
    OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('asignaciones.gestionar'))
    OR (app_tiene_permiso('asignaciones.responder') AND EXISTS (
          SELECT 1 FROM conductor_transportista ct
           WHERE ct.id = asignaciones.conductor_transportista_id
             AND ct.usuario_id = app_usuario_id()
             AND ct.empresa_transportista_id = app_empresa_id()
        ))
  );

CREATE POLICY eventos_asignacion_sel ON eventos_asignacion FOR SELECT USING (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('asignaciones.ver'))
  OR (app_tiene_permiso('asignaciones.responder') AND EXISTS (
        SELECT 1
          FROM asignaciones a
          JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE a.id = eventos_asignacion.asignacion_id
           AND ct.usuario_id = app_usuario_id()
      ))
);
CREATE POLICY eventos_asignacion_ins ON eventos_asignacion FOR INSERT WITH CHECK (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('asignaciones.gestionar'))
  OR (app_tiene_permiso('asignaciones.responder') AND EXISTS (
        SELECT 1
          FROM asignaciones a
          JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE a.id = eventos_asignacion.asignacion_id
           AND ct.usuario_id = app_usuario_id()
           AND a.empresa_transportista_id = eventos_asignacion.empresa_transportista_id
      ))
);

CREATE POLICY incidencias_sel ON incidencias FOR SELECT USING (
  app_plataforma()
  OR (empresa_id = app_empresa_id() AND app_tiene_permiso('incidencias.ver'))
  OR (reportada_por = app_usuario_id())
  OR (asignacion_id IS NOT NULL AND app_tiene_permiso('incidencias.reportar') AND EXISTS (
        SELECT 1
          FROM asignaciones a
          JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE a.id = incidencias.asignacion_id
           AND ct.usuario_id = app_usuario_id()
      ))
);
CREATE POLICY incidencias_ins ON incidencias FOR INSERT WITH CHECK (
  app_plataforma()
  OR (empresa_id = app_empresa_id() AND app_tiene_permiso('incidencias.gestionar'))
  OR (empresa_id = app_empresa_id() AND app_tiene_permiso('incidencias.reportar') AND asignacion_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM asignaciones a
          JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE a.id = incidencias.asignacion_id
           AND ct.usuario_id = app_usuario_id()
      ))
);
CREATE POLICY incidencias_upd ON incidencias FOR UPDATE
  USING (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('incidencias.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('incidencias.gestionar')));

-- Lectura del servicio asignado por parte del conductor (solo mientras la asignacion siga vigente).
CREATE POLICY servicios_conductor_sel ON servicios FOR SELECT USING (
  app_tiene_permiso('conductor.perfil_propio')
  AND EXISTS (
    SELECT 1
      FROM asignaciones a
      JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.servicio_id = servicios.id
       AND a.empresa_transportista_id = servicios.empresa_transportista_id
       AND a.estado IN ('pendiente','aceptada')
       AND ct.usuario_id = app_usuario_id()
  )
);
CREATE POLICY servicios_conductor_upd ON servicios FOR UPDATE
  USING (
    app_tiene_permiso('conductor.perfil_propio')
    AND EXISTS (
      SELECT 1
        FROM asignaciones a
        JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
       WHERE a.servicio_id = servicios.id
         AND ct.usuario_id = app_usuario_id()
    )
  )
  WITH CHECK (
    app_tiene_permiso('conductor.perfil_propio')
    AND EXISTS (
      SELECT 1
        FROM asignaciones a
        JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
       WHERE a.servicio_id = servicios.id
         AND ct.usuario_id = app_usuario_id()
    )
  );

-- ---------- Permisos ----------
INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('asignaciones.ver',       'Ver asignaciones de conductores y vehiculos', 'empresa'),
  ('asignaciones.gestionar', 'Proponer, reasignar y cancelar asignaciones', 'empresa'),
  ('asignaciones.responder', 'Aceptar o rechazar sus propias propuestas',   'empresa'),
  ('incidencias.ver',        'Ver incidencias operativas',                  'empresa'),
  ('incidencias.gestionar',  'Registrar y resolver incidencias',            'empresa'),
  ('incidencias.reportar',   'Reportar incidencias de sus servicios',       'empresa');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM (VALUES
    ('administrador_transportista', 'asignaciones.ver'),
    ('administrador_transportista', 'asignaciones.gestionar'),
    ('administrador_transportista', 'incidencias.ver'),
    ('administrador_transportista', 'incidencias.gestionar'),
    ('coordinador_transporte', 'asignaciones.ver'),
    ('coordinador_transporte', 'asignaciones.gestionar'),
    ('coordinador_transporte', 'incidencias.ver'),
    ('coordinador_transporte', 'incidencias.gestionar'),
    ('conductor', 'asignaciones.responder'),
    ('conductor', 'incidencias.reportar')
  ) AS x(rol, permiso)
  JOIN roles r ON r.nombre = x.rol
  JOIN permisos p ON p.codigo = x.permiso;

-- ---------- Permisos de pb_app (sin DELETE) ----------
GRANT SELECT, INSERT, UPDATE ON asignaciones, incidencias TO pb_app;
GRANT SELECT, INSERT ON eventos_asignacion TO pb_app;
