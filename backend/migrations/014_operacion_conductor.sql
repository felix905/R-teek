-- 014_operacion_conductor: roster, execution, QR, GPS and internal notifications.
-- Additive migration. Every tenant-scoped table has forced RLS and no DELETE grant.

SELECT set_config('app.plataforma', 'on', true);

ALTER TABLE asignaciones
  ADD CONSTRAINT asignaciones_id_transportista_servicio_uq
  UNIQUE (id, empresa_transportista_id, servicio_id);

CREATE TABLE pasajeros_servicio (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  empresa_cliente_id uuid NOT NULL REFERENCES empresas(id),
  servicio_id uuid NOT NULL,
  acuerdo_id uuid NOT NULL,
  empleado_id uuid NOT NULL,
  estado text NOT NULL DEFAULT 'autorizado' CHECK (estado IN ('autorizado','revocado')),
  creado_por uuid NOT NULL REFERENCES usuarios(id),
  revocado_por uuid REFERENCES usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now(),
  revocado_en timestamptz,
  UNIQUE (id, empresa_transportista_id, empresa_cliente_id, servicio_id, empleado_id),
  UNIQUE (servicio_id, empresa_transportista_id, empresa_cliente_id, acuerdo_id, empleado_id),
  UNIQUE (servicio_id, empresa_transportista_id, empresa_cliente_id, empleado_id),
  FOREIGN KEY (servicio_id, empresa_transportista_id, empresa_cliente_id, acuerdo_id)
    REFERENCES servicios (id, empresa_transportista_id, empresa_cliente_id, acuerdo_id),
  FOREIGN KEY (empleado_id, empresa_cliente_id)
    REFERENCES empleados (id, empresa_id),
  CHECK ((estado = 'autorizado' AND revocado_en IS NULL AND revocado_por IS NULL)
      OR (estado = 'revocado' AND revocado_en IS NOT NULL))
);
CREATE INDEX pasajeros_servicio_empleado_idx
  ON pasajeros_servicio (empresa_cliente_id, empleado_id, servicio_id);

CREATE FUNCTION pasajeros_servicio_guard() RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM empleados e
       WHERE e.id = NEW.empleado_id
         AND e.empresa_id = NEW.empresa_cliente_id
         AND e.estado = 'activo'
    ) THEN
      RAISE EXCEPTION 'el empleado no esta activo en la empresa cliente' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'estado' - 'revocado_por' - 'revocado_en')
       IS DISTINCT FROM (to_jsonb(OLD) - 'estado' - 'revocado_por' - 'revocado_en')
     OR OLD.estado <> 'autorizado'
     OR NEW.estado <> 'revocado'
     OR NEW.revocado_en IS NULL
     OR NEW.revocado_por IS NULL THEN
    RAISE EXCEPTION 'la autorizacion de pasajero solo puede revocarse una vez' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER pasajeros_servicio_guard_trg BEFORE INSERT OR UPDATE ON pasajeros_servicio
  FOR EACH ROW EXECUTE FUNCTION pasajeros_servicio_guard();

CREATE TABLE validaciones_qr (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  empresa_cliente_id uuid NOT NULL REFERENCES empresas(id),
  servicio_id uuid NOT NULL,
  asignacion_id uuid NOT NULL,
  empleado_id uuid,
  tipo text NOT NULL CHECK (tipo IN ('abordaje','descenso')),
  resultado text NOT NULL
    CHECK (resultado IN ('confirmada','qr_invalido','qr_revocado','no_autorizado','secuencia_invalida')),
  dispositivo_id text CHECK (dispositivo_id IS NULL OR length(dispositivo_id) <= 200),
  ocurrido_en timestamptz NOT NULL,
  recibido_en timestamptz NOT NULL DEFAULT now(),
  actor_usuario_id uuid NOT NULL REFERENCES usuarios(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  UNIQUE (id, empresa_transportista_id, servicio_id, asignacion_id),
  FOREIGN KEY (servicio_id, empresa_transportista_id, empresa_cliente_id)
    REFERENCES servicios (id, empresa_transportista_id, empresa_cliente_id),
  FOREIGN KEY (asignacion_id, empresa_transportista_id, servicio_id)
    REFERENCES asignaciones (id, empresa_transportista_id, servicio_id),
  FOREIGN KEY (servicio_id, empresa_transportista_id, empresa_cliente_id, empleado_id)
    REFERENCES pasajeros_servicio (servicio_id, empresa_transportista_id, empresa_cliente_id, empleado_id)
);
CREATE INDEX validaciones_qr_servicio_idx ON validaciones_qr (servicio_id, ocurrido_en DESC);

CREATE TABLE posiciones_gps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  servicio_id uuid NOT NULL,
  asignacion_id uuid NOT NULL,
  latitud numeric(9,6) NOT NULL CHECK (latitud BETWEEN -90 AND 90),
  longitud numeric(9,6) NOT NULL CHECK (longitud BETWEEN -180 AND 180),
  precision_metros numeric(8,2) CHECK (precision_metros IS NULL OR precision_metros >= 0),
  dispositivo_id text CHECK (dispositivo_id IS NULL OR length(dispositivo_id) <= 200),
  ocurrido_en timestamptz NOT NULL,
  recibido_en timestamptz NOT NULL DEFAULT now(),
  actor_usuario_id uuid NOT NULL REFERENCES usuarios(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  UNIQUE (id, empresa_transportista_id, servicio_id, asignacion_id),
  FOREIGN KEY (servicio_id, empresa_transportista_id)
    REFERENCES servicios (id, empresa_transportista_id),
  FOREIGN KEY (asignacion_id, empresa_transportista_id, servicio_id)
    REFERENCES asignaciones (id, empresa_transportista_id, servicio_id)
);
CREATE INDEX posiciones_gps_asignacion_tiempo_idx
  ON posiciones_gps (empresa_transportista_id, asignacion_id, ocurrido_en DESC);

CREATE TABLE ultima_posicion (
  asignacion_id uuid PRIMARY KEY,
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  servicio_id uuid NOT NULL,
  posicion_id uuid NOT NULL,
  latitud numeric(9,6) NOT NULL CHECK (latitud BETWEEN -90 AND 90),
  longitud numeric(9,6) NOT NULL CHECK (longitud BETWEEN -180 AND 180),
  precision_metros numeric(8,2),
  dispositivo_id text,
  ocurrido_en timestamptz NOT NULL,
  recibido_en timestamptz NOT NULL,
  FOREIGN KEY (servicio_id, empresa_transportista_id)
    REFERENCES servicios (id, empresa_transportista_id),
  FOREIGN KEY (asignacion_id, empresa_transportista_id, servicio_id)
    REFERENCES asignaciones (id, empresa_transportista_id, servicio_id),
  FOREIGN KEY (posicion_id, empresa_transportista_id, servicio_id, asignacion_id)
    REFERENCES posiciones_gps (id, empresa_transportista_id, servicio_id, asignacion_id)
);

CREATE TABLE eventos_sincronizacion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  servicio_id uuid NOT NULL,
  asignacion_id uuid NOT NULL,
  actor_usuario_id uuid NOT NULL REFERENCES usuarios(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  entidad text NOT NULL CHECK (entidad IN ('ejecucion','validacion_qr','posicion_gps','incidencia')),
  payload_hash text NOT NULL CHECK (length(payload_hash) = 64),
  resultado text NOT NULL CHECK (length(resultado) BETWEEN 1 AND 80),
  respuesta jsonb NOT NULL,
  ocurrido_en timestamptz NOT NULL,
  recibido_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_transportista_id, idempotency_key),
  FOREIGN KEY (servicio_id, empresa_transportista_id)
    REFERENCES servicios (id, empresa_transportista_id),
  FOREIGN KEY (asignacion_id, empresa_transportista_id, servicio_id)
    REFERENCES asignaciones (id, empresa_transportista_id, servicio_id)
);
CREATE INDEX eventos_sincronizacion_actor_idx
  ON eventos_sincronizacion (actor_usuario_id, recibido_en DESC);

CREATE TABLE notificaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  destinatario_usuario_id uuid NOT NULL REFERENCES usuarios(id),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  tipo text NOT NULL CHECK (length(tipo) BETWEEN 1 AND 80),
  referencia_tipo text NOT NULL CHECK (length(referencia_tipo) BETWEEN 1 AND 80),
  referencia_id uuid NOT NULL,
  datos jsonb NOT NULL DEFAULT '{}',
  estado text NOT NULL DEFAULT 'no_leida' CHECK (estado IN ('no_leida','leida')),
  creada_en timestamptz NOT NULL DEFAULT now(),
  leida_en timestamptz,
  CHECK ((estado = 'no_leida' AND leida_en IS NULL) OR (estado = 'leida' AND leida_en IS NOT NULL))
);
CREATE INDEX notificaciones_destinatario_idx
  ON notificaciones (empresa_id, destinatario_usuario_id, creada_en DESC);

CREATE FUNCTION notificaciones_guard() RETURNS trigger LANGUAGE plpgsql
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
CREATE TRIGGER notificaciones_guard_trg BEFORE UPDATE ON notificaciones
  FOR EACH ROW EXECUTE FUNCTION notificaciones_guard();

-- A driver's QR lookup is limited to passengers explicitly authorized for their own accepted service.
CREATE POLICY pasajeros_servicio_conductor_sel ON pasajeros_servicio FOR SELECT USING (
  app_tiene_permiso('conductor.perfil_propio')
  AND estado = 'autorizado'
  AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.servicio_id = pasajeros_servicio.servicio_id
       AND a.empresa_transportista_id = pasajeros_servicio.empresa_transportista_id
       AND a.estado = 'aceptada'
       AND ct.usuario_id = app_usuario_id()
  )
);
CREATE POLICY pasajeros_servicio_empresa_sel ON pasajeros_servicio FOR SELECT USING (
  app_plataforma()
  OR (empresa_cliente_id = app_empresa_id() AND app_tiene_permiso('servicios.ver'))
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.ver'))
);
CREATE POLICY pasajeros_servicio_ins ON pasajeros_servicio FOR INSERT WITH CHECK (
  app_plataforma()
  OR (empresa_cliente_id = app_empresa_id() AND app_tiene_permiso('pasajeros.gestionar'))
);
CREATE POLICY pasajeros_servicio_upd ON pasajeros_servicio FOR UPDATE
  USING (app_plataforma() OR (empresa_cliente_id = app_empresa_id() AND app_tiene_permiso('pasajeros.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_cliente_id = app_empresa_id() AND app_tiene_permiso('pasajeros.gestionar')));
ALTER TABLE pasajeros_servicio ENABLE ROW LEVEL SECURITY;
ALTER TABLE pasajeros_servicio FORCE ROW LEVEL SECURITY;

CREATE POLICY empleado_qr_conductor_sel ON empleado_qr FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM pasajeros_servicio ps
    JOIN asignaciones a ON a.servicio_id = ps.servicio_id
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE ps.empleado_id = empleado_qr.empleado_id
       AND ps.empresa_cliente_id = empleado_qr.empresa_id
       AND ps.estado = 'autorizado'
       AND a.estado = 'aceptada'
       AND ct.usuario_id = app_usuario_id()
       AND ct.empresa_transportista_id = app_empresa_id()
  )
);

CREATE POLICY validaciones_qr_sel ON validaciones_qr FOR SELECT USING (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.ver'))
  OR (empresa_cliente_id = app_empresa_id() AND app_tiene_permiso('servicios.ver'))
  OR (actor_usuario_id = app_usuario_id())
);
CREATE POLICY validaciones_qr_ins ON validaciones_qr FOR INSERT WITH CHECK (
  app_tiene_permiso('conductor.perfil_propio')
  AND actor_usuario_id = app_usuario_id()
  AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.id = validaciones_qr.asignacion_id
       AND a.servicio_id = validaciones_qr.servicio_id
       AND a.empresa_transportista_id = validaciones_qr.empresa_transportista_id
       AND a.estado = 'aceptada'
       AND ct.usuario_id = app_usuario_id()
  )
);
ALTER TABLE validaciones_qr ENABLE ROW LEVEL SECURITY;
ALTER TABLE validaciones_qr FORCE ROW LEVEL SECURITY;

CREATE POLICY posiciones_gps_sel ON posiciones_gps FOR SELECT USING (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.ver'))
  OR (actor_usuario_id = app_usuario_id())
  OR (EXISTS (
    SELECT 1 FROM servicios s
     WHERE s.id = posiciones_gps.servicio_id
       AND s.empresa_cliente_id = app_empresa_id()
       AND app_tiene_permiso('servicios.ver')
  ))
);
CREATE POLICY posiciones_gps_ins ON posiciones_gps FOR INSERT WITH CHECK (
  actor_usuario_id = app_usuario_id()
  AND app_tiene_permiso('conductor.perfil_propio')
  AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.id = posiciones_gps.asignacion_id
       AND a.servicio_id = posiciones_gps.servicio_id
       AND a.empresa_transportista_id = posiciones_gps.empresa_transportista_id
       AND a.estado = 'aceptada'
       AND ct.usuario_id = app_usuario_id()
  )
);
ALTER TABLE posiciones_gps ENABLE ROW LEVEL SECURITY;
ALTER TABLE posiciones_gps FORCE ROW LEVEL SECURITY;

CREATE POLICY ultima_posicion_sel ON ultima_posicion FOR SELECT USING (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.ver'))
  OR (app_tiene_permiso('conductor.perfil_propio') AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.id = ultima_posicion.asignacion_id AND ct.usuario_id = app_usuario_id()
  ))
  OR (app_tiene_permiso('servicios.ver') AND EXISTS (
    SELECT 1 FROM servicios s
     WHERE s.id = ultima_posicion.servicio_id AND s.empresa_cliente_id = app_empresa_id()
  ))
);
CREATE POLICY ultima_posicion_ins ON ultima_posicion FOR INSERT WITH CHECK (
  app_tiene_permiso('conductor.perfil_propio')
  AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.id = ultima_posicion.asignacion_id
       AND a.servicio_id = ultima_posicion.servicio_id
       AND a.empresa_transportista_id = ultima_posicion.empresa_transportista_id
       AND a.estado = 'aceptada'
       AND ct.usuario_id = app_usuario_id()
  )
);
CREATE POLICY ultima_posicion_upd ON ultima_posicion FOR UPDATE
  USING (app_tiene_permiso('conductor.perfil_propio') AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.id = ultima_posicion.asignacion_id AND ct.usuario_id = app_usuario_id()
  ))
  WITH CHECK (app_tiene_permiso('conductor.perfil_propio') AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.id = ultima_posicion.asignacion_id AND ct.usuario_id = app_usuario_id()
  ));
ALTER TABLE ultima_posicion ENABLE ROW LEVEL SECURITY;
ALTER TABLE ultima_posicion FORCE ROW LEVEL SECURITY;

CREATE POLICY eventos_sincronizacion_sel ON eventos_sincronizacion FOR SELECT USING (
  app_plataforma()
  OR (actor_usuario_id = app_usuario_id() AND empresa_transportista_id = app_empresa_id())
);
CREATE POLICY eventos_sincronizacion_ins ON eventos_sincronizacion FOR INSERT WITH CHECK (
  actor_usuario_id = app_usuario_id()
  AND empresa_transportista_id = app_empresa_id()
  AND app_tiene_permiso('conductor.perfil_propio')
  AND EXISTS (
    SELECT 1 FROM asignaciones a
    JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
     WHERE a.id = eventos_sincronizacion.asignacion_id
       AND a.servicio_id = eventos_sincronizacion.servicio_id
       AND a.empresa_transportista_id = eventos_sincronizacion.empresa_transportista_id
       AND a.estado = 'aceptada'
       AND ct.usuario_id = app_usuario_id()
  )
);
ALTER TABLE eventos_sincronizacion ENABLE ROW LEVEL SECURITY;
ALTER TABLE eventos_sincronizacion FORCE ROW LEVEL SECURITY;

CREATE POLICY notificaciones_sel ON notificaciones FOR SELECT USING (
  destinatario_usuario_id = app_usuario_id()
  AND empresa_id = app_empresa_id()
);
CREATE POLICY notificaciones_ins ON notificaciones FOR INSERT WITH CHECK (
  empresa_id = app_empresa_id()
  AND creada_por = app_usuario_id()
  AND app_tiene_permiso('notificaciones.generar')
  AND EXISTS (
    SELECT 1 FROM membresias m
     WHERE m.usuario_id = notificaciones.destinatario_usuario_id
       AND m.empresa_id = notificaciones.empresa_id
       AND m.estado = 'activa'
  )
);
CREATE POLICY notificaciones_upd ON notificaciones FOR UPDATE
  USING (destinatario_usuario_id = app_usuario_id() AND empresa_id = app_empresa_id())
  WITH CHECK (destinatario_usuario_id = app_usuario_id() AND empresa_id = app_empresa_id());
ALTER TABLE notificaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE notificaciones FORCE ROW LEVEL SECURITY;

-- Preserve administrative state separately and allow only the driver's execution transitions.
CREATE OR REPLACE FUNCTION servicios_conductor_guard() RETURNS trigger LANGUAGE plpgsql
AS $$
DECLARE
  v_ok boolean;
  v_transicion boolean := false;
BEGIN
  IF app_plataforma() OR app_permiso('servicios.gestionar') THEN
    RETURN NEW;
  END IF;
  IF NOT app_tiene_permiso('conductor.perfil_propio') THEN
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - 'estado' - 'estado_ejecucion' - 'salida_real_en' - 'llegada_real_en' - 'updated_at')
       IS DISTINCT FROM
     (to_jsonb(OLD) - 'estado' - 'estado_ejecucion' - 'salida_real_en' - 'llegada_real_en' - 'updated_at') THEN
    RAISE EXCEPTION 'el conductor no puede modificar datos administrativos del servicio' USING ERRCODE = '42501';
  END IF;

  IF NEW.estado IS DISTINCT FROM OLD.estado THEN
    IF OLD.estado = 'planificado' AND NEW.estado = 'asignado' THEN
      SELECT EXISTS (
        SELECT 1 FROM asignaciones a
        JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE a.servicio_id = NEW.id
           AND a.estado = 'aceptada'
           AND ct.usuario_id = app_usuario_id()
      ) INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'transicion de servicio no permitida para el conductor' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'el conductor no puede modificar el estado administrativo' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.estado_ejecucion IS DISTINCT FROM OLD.estado_ejecucion THEN
    v_transicion :=
      (OLD.estado_ejecucion = 'pendiente' AND NEW.estado_ejecucion = 'salida_registrada')
      OR (OLD.estado_ejecucion = 'salida_registrada' AND NEW.estado_ejecucion IN ('en_curso','interrumpido'))
      OR (OLD.estado_ejecucion = 'en_curso' AND NEW.estado_ejecucion IN ('llegada_registrada','interrumpido'))
      OR (OLD.estado_ejecucion = 'llegada_registrada' AND NEW.estado_ejecucion IN ('completado','interrumpido'));
    IF NOT v_transicion THEN
      RAISE EXCEPTION 'transicion de ejecucion no permitida' USING ERRCODE = '23514';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM asignaciones a
      JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
       WHERE a.servicio_id = NEW.id
         AND a.estado = 'aceptada'
         AND ct.usuario_id = app_usuario_id()
    ) INTO v_ok;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'el servicio no esta asignado al conductor' USING ERRCODE = '42501';
    END IF;
    IF NEW.estado_ejecucion = 'salida_registrada' AND
       (NEW.salida_real_en IS NULL OR NEW.llegada_real_en IS DISTINCT FROM OLD.llegada_real_en) THEN
      RAISE EXCEPTION 'hora de salida incoherente' USING ERRCODE = '23514';
    END IF;
    IF NEW.estado_ejecucion IN ('llegada_registrada','completado') AND
       (NEW.salida_real_en IS DISTINCT FROM OLD.salida_real_en OR NEW.llegada_real_en IS NULL) THEN
      RAISE EXCEPTION 'hora de llegada incoherente' USING ERRCODE = '23514';
    END IF;
    IF NEW.estado_ejecucion NOT IN ('salida_registrada','llegada_registrada','completado')
       AND (NEW.salida_real_en IS DISTINCT FROM OLD.salida_real_en
         OR NEW.llegada_real_en IS DISTINCT FROM OLD.llegada_real_en) THEN
      RAISE EXCEPTION 'marcas de tiempo incoherentes' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.salida_real_en IS DISTINCT FROM OLD.salida_real_en
     OR NEW.llegada_real_en IS DISTINCT FROM OLD.llegada_real_en THEN
    RAISE EXCEPTION 'el conductor solo actualiza marcas junto a una transicion' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('pasajeros.gestionar', 'Autorizar o revocar empleados en un servicio', 'empresa'),
  ('notificaciones.ver', 'Consultar notificaciones internas propias', 'empresa'),
  ('notificaciones.generar', 'Crear notificaciones operativas internas', 'empresa');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM (VALUES
    ('supervisor_empresa_cliente', 'pasajeros.gestionar'),
    ('administrador_transportista', 'notificaciones.ver'),
    ('administrador_transportista', 'notificaciones.generar'),
    ('coordinador_transporte', 'notificaciones.ver'),
    ('coordinador_transporte', 'notificaciones.generar'),
    ('conductor', 'notificaciones.ver'),
    ('conductor', 'notificaciones.generar')
  ) AS x(rol, permiso)
  JOIN roles r ON r.nombre = x.rol
  JOIN permisos p ON p.codigo = x.permiso;

GRANT SELECT, INSERT, UPDATE ON pasajeros_servicio, ultima_posicion, notificaciones TO pb_app;
GRANT SELECT, INSERT ON validaciones_qr, posiciones_gps, eventos_sincronizacion TO pb_app;
