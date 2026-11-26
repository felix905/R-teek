-- 017_invitaciones_y_vinculacion: invitations, employee access, and QR handoff.
-- Invitation codes are one-use bearer secrets; only their SHA-256 hashes persist.

SELECT set_config('app.plataforma', 'on', true);

CREATE FUNCTION app_modo_canje_invitacion() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT COALESCE(current_setting('app.modo', true), '') = 'canje_invitacion' $$;

CREATE FUNCTION app_invitacion_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.invitacion_id', true), '')::uuid $$;

CREATE FUNCTION app_invitacion_hash() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.invitacion_hash', true), '') $$;

CREATE UNIQUE INDEX conductor_transportista_id_empresa_uq
  ON conductor_transportista (id, empresa_transportista_id);

CREATE TABLE invitaciones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  tipo_sujeto text NOT NULL CHECK (tipo_sujeto IN ('empleado','conductor')),
  empleado_id uuid,
  conductor_transportista_id uuid,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  rol_id uuid NOT NULL REFERENCES roles(id),
  codigo_hash text NOT NULL UNIQUE CHECK (codigo_hash ~ '^[0-9a-f]{64}$'),
  estado text NOT NULL DEFAULT 'pendiente'
    CHECK (estado IN ('pendiente','canjeada','revocada','caducada')),
  creada_por uuid NOT NULL REFERENCES usuarios(id),
  creada_en timestamptz NOT NULL DEFAULT now(),
  expira_en timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  canjeada_por uuid REFERENCES usuarios(id),
  canjeada_en timestamptz,
  FOREIGN KEY (empleado_id, empresa_id) REFERENCES empleados(id, empresa_id),
  FOREIGN KEY (conductor_transportista_id, empresa_id)
    REFERENCES conductor_transportista(id, empresa_transportista_id),
  CHECK (
    (tipo_sujeto = 'empleado' AND empleado_id IS NOT NULL AND conductor_transportista_id IS NULL)
    OR
    (tipo_sujeto = 'conductor' AND conductor_transportista_id IS NOT NULL AND empleado_id IS NULL)
  ),
  CHECK (expira_en = creada_en + interval '7 days'),
  CHECK ((canjeada_por IS NULL) = (canjeada_en IS NULL)),
  CHECK ((estado = 'canjeada') = (canjeada_por IS NOT NULL))
);

CREATE INDEX invitaciones_empresa_estado_idx ON invitaciones (empresa_id, estado, creada_en DESC);
CREATE INDEX invitaciones_expiracion_idx ON invitaciones (expira_en) WHERE estado = 'pendiente';
CREATE UNIQUE INDEX invitaciones_empleado_pendiente_uq
  ON invitaciones (empresa_id, lower(email), empleado_id)
  WHERE estado = 'pendiente' AND tipo_sujeto = 'empleado';
CREATE UNIQUE INDEX invitaciones_conductor_pendiente_uq
  ON invitaciones (empresa_id, lower(email), conductor_transportista_id)
  WHERE estado = 'pendiente' AND tipo_sujeto = 'conductor';

CREATE FUNCTION invitaciones_guard() RETURNS trigger LANGUAGE plpgsql
AS $$
DECLARE rol_nombre text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.email := lower(btrim(NEW.email));
    NEW.creada_en := now();
    NEW.expira_en := NEW.creada_en + interval '7 days';
    SELECT nombre INTO rol_nombre FROM roles WHERE id = NEW.rol_id;
    IF (NEW.tipo_sujeto = 'empleado' AND rol_nombre <> 'empleado_pasajero')
       OR (NEW.tipo_sujeto = 'conductor' AND rol_nombre <> 'conductor') THEN
      RAISE EXCEPTION 'el rol no corresponde al sujeto invitado' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'estado' - 'canjeada_por' - 'canjeada_en')
       IS DISTINCT FROM (to_jsonb(OLD) - 'estado' - 'canjeada_por' - 'canjeada_en')
     OR OLD.estado <> 'pendiente'
     OR NEW.estado NOT IN ('canjeada','revocada','caducada')
     OR ((NEW.estado = 'canjeada') <> (NEW.canjeada_por IS NOT NULL AND NEW.canjeada_en IS NOT NULL))
     OR (NEW.estado <> 'canjeada' AND (NEW.canjeada_por IS NOT NULL OR NEW.canjeada_en IS NOT NULL)) THEN
    RAISE EXCEPTION 'transicion de invitacion invalida' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invitaciones_guard_trg BEFORE INSERT OR UPDATE ON invitaciones
  FOR EACH ROW EXECUTE FUNCTION invitaciones_guard();

CREATE FUNCTION empleado_usuario_guard() RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.usuario_id IS DISTINCT FROM OLD.usuario_id
     AND NOT app_plataforma()
     AND NOT (
       app_modo_canje_invitacion()
       AND EXISTS (
         SELECT 1 FROM invitaciones i
          WHERE i.id = app_invitacion_id()
            AND i.codigo_hash = app_invitacion_hash()
            AND i.tipo_sujeto = 'empleado'
            AND i.empleado_id = NEW.id
            AND i.estado = 'canjeada'
            AND i.canjeada_por = NEW.usuario_id
       )
     ) THEN
    RAISE EXCEPTION 'el vinculo del empleado solo se crea mediante invitacion' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER empleados_usuario_guard_trg BEFORE UPDATE OF usuario_id ON empleados
  FOR EACH ROW EXECUTE FUNCTION empleado_usuario_guard();

CREATE FUNCTION conductor_transportista_usuario_guard() RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.usuario_id IS DISTINCT FROM OLD.usuario_id
     AND NOT app_plataforma()
     AND NOT (
       app_modo_canje_invitacion()
       AND EXISTS (
         SELECT 1 FROM invitaciones i
          WHERE i.id = app_invitacion_id()
            AND i.codigo_hash = app_invitacion_hash()
            AND i.tipo_sujeto = 'conductor'
            AND i.conductor_transportista_id = NEW.id
            AND i.estado = 'canjeada'
            AND i.canjeada_por = NEW.usuario_id
       )
     ) THEN
    RAISE EXCEPTION 'el vinculo del conductor solo se crea mediante invitacion' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER conductor_transportista_usuario_guard_trg BEFORE UPDATE OF usuario_id ON conductor_transportista
  FOR EACH ROW EXECUTE FUNCTION conductor_transportista_usuario_guard();

ALTER TABLE invitaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitaciones FORCE ROW LEVEL SECURITY;

CREATE POLICY invitaciones_sel ON invitaciones FOR SELECT USING (
  app_plataforma()
  OR (
    empresa_id = app_empresa_id()
    AND (
      app_tiene_permiso('invitaciones.ver')
      OR app_tiene_permiso('invitaciones.gestionar_empleados')
      OR app_tiene_permiso('invitaciones.gestionar_conductores')
    )
  )
  OR (
    app_modo_canje_invitacion()
    AND codigo_hash = app_invitacion_hash()
  )
);
CREATE POLICY invitaciones_ins ON invitaciones FOR INSERT WITH CHECK (
  app_plataforma()
  OR (
    empresa_id = app_empresa_id()
    AND (
      (tipo_sujeto = 'empleado' AND app_es_capacidad('cliente')
        AND app_tiene_permiso('invitaciones.gestionar_empleados'))
      OR
      (tipo_sujeto = 'conductor' AND app_es_capacidad('transportista')
        AND app_tiene_permiso('invitaciones.gestionar_conductores'))
    )
  )
);
CREATE POLICY invitaciones_upd_gestion ON invitaciones FOR UPDATE
  USING (
    app_plataforma()
    OR (
      empresa_id = app_empresa_id()
      AND estado = 'pendiente'
      AND (
        (tipo_sujeto = 'empleado' AND app_tiene_permiso('invitaciones.gestionar_empleados'))
        OR
        (tipo_sujeto = 'conductor' AND app_tiene_permiso('invitaciones.gestionar_conductores'))
      )
    )
  )
  WITH CHECK (
    app_plataforma()
    OR (
      empresa_id = app_empresa_id()
      AND (
        (tipo_sujeto = 'empleado' AND app_tiene_permiso('invitaciones.gestionar_empleados'))
        OR
        (tipo_sujeto = 'conductor' AND app_tiene_permiso('invitaciones.gestionar_conductores'))
      )
    )
  );
CREATE POLICY invitaciones_upd_canje ON invitaciones FOR UPDATE
  USING (
    app_modo_canje_invitacion()
    AND id = app_invitacion_id()
    AND codigo_hash = app_invitacion_hash()
    AND estado = 'pendiente'
  )
  WITH CHECK (
    app_modo_canje_invitacion()
    AND id = app_invitacion_id()
    AND codigo_hash = app_invitacion_hash()
    AND estado IN ('canjeada','caducada')
  );

-- A redemption transaction may resolve only the invitee's own email from its code.
CREATE POLICY usuarios_invitacion_sel ON usuarios FOR SELECT USING (
  app_modo_canje_invitacion()
  AND lower(email) = lower(COALESCE(current_setting('app.invitacion_email', true), ''))
);
CREATE POLICY usuarios_invitacion_ins ON usuarios FOR INSERT WITH CHECK (
  app_modo_canje_invitacion()
  AND id = app_usuario_id()
  AND lower(email) = lower(COALESCE(current_setting('app.invitacion_email', true), ''))
  AND EXISTS (
    SELECT 1 FROM invitaciones i
     WHERE i.id = app_invitacion_id()
       AND i.codigo_hash = app_invitacion_hash()
       AND i.email = lower(usuarios.email)
       AND i.empresa_id = app_empresa_id()
       AND i.estado = 'pendiente'
  )
);

CREATE POLICY membresias_invitacion_ins ON membresias FOR INSERT WITH CHECK (
  app_modo_canje_invitacion()
  AND usuario_id = app_usuario_id()
  AND empresa_id = app_empresa_id()
  AND estado = 'activa'
  AND EXISTS (
    SELECT 1 FROM invitaciones i
     WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
       AND i.empresa_id = membresias.empresa_id AND i.estado = 'pendiente'
  )
);
CREATE POLICY usuario_roles_invitacion_ins ON usuario_roles FOR INSERT WITH CHECK (
  app_modo_canje_invitacion()
  AND usuario_id = app_usuario_id()
  AND empresa_id = app_empresa_id()
  AND EXISTS (
    SELECT 1 FROM invitaciones i
     WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
       AND i.empresa_id = usuario_roles.empresa_id AND i.rol_id = usuario_roles.rol_id
       AND i.estado = 'pendiente'
  )
);

CREATE POLICY empleados_invitacion_upd ON empleados FOR UPDATE
  USING (
    app_modo_canje_invitacion()
    AND id = (SELECT i.empleado_id FROM invitaciones i
               WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
                 AND i.estado = 'canjeada' AND i.canjeada_por = app_usuario_id())
  )
  WITH CHECK (
    app_modo_canje_invitacion()
    AND id = (SELECT i.empleado_id FROM invitaciones i
               WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
                 AND i.estado = 'canjeada' AND i.canjeada_por = app_usuario_id())
    AND usuario_id = app_usuario_id()
  );
CREATE POLICY empleados_usuario_sel ON empleados FOR SELECT USING (
  usuario_id = app_usuario_id() AND app_tiene_permiso('empleado.servicios.ver')
);

CREATE POLICY conductor_transportista_invitacion_upd ON conductor_transportista FOR UPDATE
  USING (
    app_modo_canje_invitacion()
    AND id = (SELECT i.conductor_transportista_id FROM invitaciones i
               WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
                 AND i.estado = 'canjeada' AND i.canjeada_por = app_usuario_id())
  )
  WITH CHECK (
    app_modo_canje_invitacion()
    AND id = (SELECT i.conductor_transportista_id FROM invitaciones i
               WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
                 AND i.estado = 'canjeada' AND i.canjeada_por = app_usuario_id())
    AND usuario_id = app_usuario_id()
  );

CREATE POLICY empleado_qr_invitacion_ins ON empleado_qr FOR INSERT WITH CHECK (
  app_modo_canje_invitacion()
  AND empleado_id = (SELECT i.empleado_id FROM invitaciones i
                      WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
                        AND i.tipo_sujeto = 'empleado' AND i.estado = 'canjeada'
                        AND i.canjeada_por = app_usuario_id())
  AND empresa_id = app_empresa_id()
);
CREATE POLICY empleado_qr_invitacion_upd ON empleado_qr FOR UPDATE
  USING (
    app_modo_canje_invitacion()
    AND empleado_id = (SELECT i.empleado_id FROM invitaciones i
                        WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
                          AND i.tipo_sujeto = 'empleado' AND i.estado = 'canjeada'
                          AND i.canjeada_por = app_usuario_id())
  )
  WITH CHECK (
    app_modo_canje_invitacion()
    AND empleado_id = (SELECT i.empleado_id FROM invitaciones i
                        WHERE i.id = app_invitacion_id() AND i.codigo_hash = app_invitacion_hash()
                          AND i.tipo_sujeto = 'empleado' AND i.estado = 'canjeada'
                          AND i.canjeada_por = app_usuario_id())
  );
CREATE POLICY empleado_qr_usuario_sel ON empleado_qr FOR SELECT USING (
  EXISTS (SELECT 1 FROM empleados e WHERE e.id = empleado_qr.empleado_id
            AND e.usuario_id = app_usuario_id())
  AND app_tiene_permiso('empleado.qr.renovar')
);
CREATE POLICY empleado_qr_usuario_ins ON empleado_qr FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM empleados e WHERE e.id = empleado_qr.empleado_id
            AND e.usuario_id = app_usuario_id() AND e.empresa_id = empleado_qr.empresa_id)
  AND app_tiene_permiso('empleado.qr.renovar')
);
CREATE POLICY empleado_qr_usuario_upd ON empleado_qr FOR UPDATE
  USING (
    EXISTS (SELECT 1 FROM empleados e WHERE e.id = empleado_qr.empleado_id
              AND e.usuario_id = app_usuario_id() AND e.empresa_id = empleado_qr.empresa_id)
    AND app_tiene_permiso('empleado.qr.renovar')
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM empleados e WHERE e.id = empleado_qr.empleado_id
              AND e.usuario_id = app_usuario_id() AND e.empresa_id = empleado_qr.empresa_id)
    AND app_tiene_permiso('empleado.qr.renovar')
  );

CREATE POLICY pasajeros_servicio_empleado_sel ON pasajeros_servicio FOR SELECT USING (
  estado = 'autorizado'
  AND app_tiene_permiso('empleado.servicios.ver')
  AND EXISTS (
    SELECT 1 FROM empleados e
     WHERE e.id = pasajeros_servicio.empleado_id
       AND e.empresa_id = pasajeros_servicio.empresa_cliente_id
       AND e.usuario_id = app_usuario_id()
  )
);
CREATE POLICY servicios_empleado_sel ON servicios FOR SELECT USING (
  app_tiene_permiso('empleado.servicios.ver')
  AND EXISTS (
    SELECT 1 FROM pasajeros_servicio ps
    JOIN empleados e ON e.id = ps.empleado_id
     WHERE ps.servicio_id = servicios.id
       AND ps.empresa_cliente_id = servicios.empresa_cliente_id
       AND ps.estado = 'autorizado'
       AND e.usuario_id = app_usuario_id()
       AND e.empresa_id = app_empresa_id()
  )
);

CREATE POLICY auditoria_invitacion_ins ON auditoria FOR INSERT WITH CHECK (
  app_modo_canje_invitacion()
  AND entidad = 'invitacion'
  AND entidad_id = app_invitacion_id()
  AND empresa_id = app_empresa_id()
  AND actor_usuario_id IS NOT DISTINCT FROM app_usuario_id()
);

INSERT INTO roles (nombre, descripcion, ambito, es_sistema)
VALUES ('empleado_pasajero', 'Consulta sus traslados autorizados y credencial QR', 'empresa', true)
ON CONFLICT (nombre) DO NOTHING;

INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('invitaciones.ver', 'Consultar invitaciones de su empresa', 'empresa'),
  ('invitaciones.gestionar_empleados', 'Invitar empleados pasajeros de su empresa', 'empresa'),
  ('invitaciones.gestionar_conductores', 'Invitar conductores de su transportista', 'empresa'),
  ('empleado.servicios.ver', 'Consultar los propios traslados autorizados', 'empresa'),
  ('empleado.qr.renovar', 'Consultar el perfil propio y renovar su QR', 'empresa')
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM (VALUES
    ('administrador_transportista','invitaciones.ver'),
    ('administrador_transportista','invitaciones.gestionar_conductores'),
    ('coordinador_transporte','invitaciones.ver'),
    ('coordinador_transporte','invitaciones.gestionar_conductores'),
    ('supervisor_empresa_cliente','invitaciones.ver'),
    ('supervisor_empresa_cliente','invitaciones.gestionar_empleados'),
    ('empleado_pasajero','empleado.servicios.ver'),
    ('empleado_pasajero','empleado.qr.renovar')
  ) AS x(rol, permiso)
  JOIN roles r ON r.nombre = x.rol
  JOIN permisos p ON p.codigo = x.permiso
ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX empleados_empresa_usuario_uq
  ON empleados (empresa_id, usuario_id) WHERE usuario_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON invitaciones TO pb_app;
GRANT EXECUTE ON FUNCTION app_modo_canje_invitacion(), app_invitacion_id(), app_invitacion_hash() TO pb_app;
