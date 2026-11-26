-- 013_solicitudes_servicio: solicitudes de transporte originadas por el cliente.
-- Independiente de la migracion de invitaciones pendiente; solo depende de tablas 001-011.

SELECT set_config('app.plataforma', 'on', true);

CREATE TABLE solicitudes_servicio (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  empresa_cliente_id uuid NOT NULL REFERENCES empresas(id),
  acuerdo_id uuid NOT NULL,
  solicitada_por uuid NOT NULL REFERENCES usuarios(id),
  tipo text NOT NULL CHECK (tipo IN ('habitual','hora_extra','no_planificado','traslado_especial')),
  fecha_servicio date NOT NULL,
  hora_salida timestamptz NOT NULL,
  hora_llegada_estimada timestamptz,
  origen_nombre text NOT NULL CHECK (btrim(origen_nombre) <> ''),
  destino_nombre text NOT NULL CHECK (btrim(destino_nombre) <> ''),
  pasajeros_cantidad integer NOT NULL CHECK (pasajeros_cantidad > 0),
  notas text,
  estado text NOT NULL DEFAULT 'pendiente'
    CHECK (estado IN ('pendiente','aceptada','rechazada','convertida')),
  motivo_decision text,
  decidida_por uuid REFERENCES usuarios(id),
  decidida_en timestamptz,
  servicio_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (empresa_cliente_id <> empresa_transportista_id),
  CHECK (hora_llegada_estimada IS NULL OR hora_llegada_estimada >= hora_salida),
  CHECK (estado <> 'rechazada' OR (motivo_decision IS NOT NULL AND btrim(motivo_decision) <> '')),
  CHECK ((estado = 'convertida') = (servicio_id IS NOT NULL)),
  CHECK (estado NOT IN ('aceptada','rechazada','convertida') OR decidida_en IS NOT NULL),
  UNIQUE (id, empresa_transportista_id, empresa_cliente_id, acuerdo_id),
  FOREIGN KEY (acuerdo_id, empresa_transportista_id, empresa_cliente_id)
    REFERENCES acuerdos_transporte (id, empresa_transportista_id, empresa_cliente_id),
  FOREIGN KEY (servicio_id, empresa_transportista_id, empresa_cliente_id, acuerdo_id)
    REFERENCES servicios (id, empresa_transportista_id, empresa_cliente_id, acuerdo_id)
);

CREATE UNIQUE INDEX solicitudes_servicio_servicio_uq ON solicitudes_servicio (servicio_id)
  WHERE servicio_id IS NOT NULL;
CREATE INDEX solicitudes_servicio_transportista_idx
  ON solicitudes_servicio (empresa_transportista_id, estado, fecha_servicio DESC);
CREATE INDEX solicitudes_servicio_cliente_idx
  ON solicitudes_servicio (empresa_cliente_id, fecha_servicio DESC);

CREATE TRIGGER solicitudes_servicio_updated
  BEFORE UPDATE ON solicitudes_servicio
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE FUNCTION solicitudes_servicio_transicion() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF ROW(
    NEW.empresa_transportista_id, NEW.empresa_cliente_id, NEW.acuerdo_id, NEW.solicitada_por,
    NEW.tipo, NEW.fecha_servicio, NEW.hora_salida, NEW.hora_llegada_estimada,
    NEW.origen_nombre, NEW.destino_nombre, NEW.pasajeros_cantidad, NEW.notas, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.empresa_transportista_id, OLD.empresa_cliente_id, OLD.acuerdo_id, OLD.solicitada_por,
    OLD.tipo, OLD.fecha_servicio, OLD.hora_salida, OLD.hora_llegada_estimada,
    OLD.origen_nombre, OLD.destino_nombre, OLD.pasajeros_cantidad, OLD.notas, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'los datos originales de la solicitud son inmutables' USING ERRCODE = '23514';
  END IF;

  IF OLD.estado = NEW.estado THEN
    IF ROW(NEW.motivo_decision, NEW.decidida_por, NEW.decidida_en, NEW.servicio_id)
       IS DISTINCT FROM ROW(OLD.motivo_decision, OLD.decidida_por, OLD.decidida_en, OLD.servicio_id) THEN
      RAISE EXCEPTION 'los datos de decision solo cambian con una transicion valida' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.estado = 'pendiente' AND NEW.estado IN ('aceptada','rechazada')
     AND app_empresa_id() = OLD.empresa_transportista_id
     AND app_permiso('solicitudes_servicio.gestionar') THEN
    IF NEW.decidida_por IS DISTINCT FROM app_usuario_id() OR NEW.decidida_en IS NULL THEN
      RAISE EXCEPTION 'la decision debe registrar el actor y la hora' USING ERRCODE = '23514';
    END IF;
    IF NEW.estado = 'rechazada' AND (NEW.motivo_decision IS NULL OR btrim(NEW.motivo_decision) = '') THEN
      RAISE EXCEPTION 'el rechazo requiere motivo' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.estado = 'aceptada' AND NEW.estado = 'convertida'
     AND app_empresa_id() = OLD.empresa_transportista_id
     AND app_permiso('solicitudes_servicio.gestionar')
     AND NEW.decidida_por IS DISTINCT FROM NULL
     AND NEW.servicio_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'transicion de solicitud no autorizada' USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER solicitudes_servicio_transicion_trg
  BEFORE UPDATE ON solicitudes_servicio
  FOR EACH ROW EXECUTE FUNCTION solicitudes_servicio_transicion();

ALTER TABLE solicitudes_servicio ENABLE ROW LEVEL SECURITY;
ALTER TABLE solicitudes_servicio FORCE ROW LEVEL SECURITY;

CREATE POLICY solicitudes_servicio_sel ON solicitudes_servicio FOR SELECT USING (
  app_plataforma()
  OR (
    empresa_cliente_id = app_empresa_id()
    AND app_permiso('solicitudes_servicio.ver')
  )
  OR (
    empresa_transportista_id = app_empresa_id()
    AND app_permiso('solicitudes_servicio.ver')
  )
);
CREATE POLICY solicitudes_servicio_ins ON solicitudes_servicio FOR INSERT WITH CHECK (
  empresa_cliente_id = app_empresa_id()
  AND solicitada_por = app_usuario_id()
  AND app_permiso('solicitudes_servicio.crear')
  AND estado = 'pendiente'
  AND decidida_por IS NULL
  AND decidida_en IS NULL
  AND servicio_id IS NULL
  AND EXISTS (
    SELECT 1 FROM acuerdos_transporte a
     WHERE a.id = solicitudes_servicio.acuerdo_id
       AND a.empresa_cliente_id = solicitudes_servicio.empresa_cliente_id
       AND a.empresa_transportista_id = solicitudes_servicio.empresa_transportista_id
       AND a.estado = 'vigente'
       AND (a.vigente_desde IS NULL OR a.vigente_desde <= solicitudes_servicio.fecha_servicio)
       AND (a.vigente_hasta IS NULL OR a.vigente_hasta >= solicitudes_servicio.fecha_servicio)
  )
);
CREATE POLICY solicitudes_servicio_upd ON solicitudes_servicio FOR UPDATE
  USING (
    empresa_transportista_id = app_empresa_id()
    AND app_permiso('solicitudes_servicio.gestionar')
  )
  WITH CHECK (
    empresa_transportista_id = app_empresa_id()
    AND app_permiso('solicitudes_servicio.gestionar')
  );

INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('solicitudes_servicio.ver', 'Ver solicitudes de transporte de su empresa', 'empresa'),
  ('solicitudes_servicio.crear', 'Solicitar transporte bajo un acuerdo vigente', 'empresa'),
  ('solicitudes_servicio.gestionar', 'Resolver solicitudes y planificar su servicio', 'empresa');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM (VALUES
    ('supervisor_empresa_cliente', 'solicitudes_servicio.ver'),
    ('supervisor_empresa_cliente', 'solicitudes_servicio.crear'),
    ('administrador_transportista', 'solicitudes_servicio.ver'),
    ('administrador_transportista', 'solicitudes_servicio.gestionar'),
    ('coordinador_transporte', 'solicitudes_servicio.ver'),
    ('coordinador_transporte', 'solicitudes_servicio.gestionar')
  ) AS x(rol, permiso)
  JOIN roles r ON r.nombre = x.rol
  JOIN permisos p ON p.codigo = x.permiso;

GRANT SELECT, INSERT, UPDATE ON solicitudes_servicio TO pb_app;
