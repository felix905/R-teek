-- 004_organizacion: autonomia de la transportista para dar de alta sus clientes,
-- permisos efectivos en el contexto y gobierno de usuarios/membresias por empresa.
-- Aditiva: no modifica 001-003 ni borra datos. Se ejecuta como pb_migrator.

SELECT set_config('app.plataforma', 'on', true);

-- ---------- Permisos efectivos del contexto ----------
-- Se usa en las politicas de identidad (membresias, usuario_roles, usuarios, credenciales,
-- sesiones) para evitar que app_tiene_permiso() vuelva a consultar esas mismas tablas y
-- provoque recursion de RLS. El backend fija app.permisos junto con el resto del contexto.
CREATE FUNCTION app_permiso(p_codigo text) RETURNS boolean LANGUAGE sql STABLE AS
$$
  SELECT p_codigo <> ''
     AND p_codigo = ANY (
       string_to_array(COALESCE(current_setting('app.permisos', true), ''), ',')
     )
$$;

-- ---------- Origen de la empresa cliente ----------
-- NULL: alta de plataforma. Con valor: la transportista que dio de alta al cliente.
ALTER TABLE empresas ADD COLUMN creado_por_empresa_id uuid REFERENCES empresas(id);
ALTER TABLE empresas ADD CONSTRAINT empresas_origen_distinto
  CHECK (creado_por_empresa_id IS NULL OR creado_por_empresa_id <> id);
CREATE INDEX empresas_origen_idx ON empresas (creado_por_empresa_id)
  WHERE creado_por_empresa_id IS NOT NULL;
CREATE TRIGGER empresas_origen_inmutable BEFORE UPDATE ON empresas
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('creado_por_empresa_id');

-- ---------- Empresas y capacidades ----------
DROP POLICY empresas_mod ON empresas;
DROP POLICY empresas_sel ON empresas;
DROP POLICY capac_mod ON empresa_capacidades;
DROP POLICY capac_sel ON empresa_capacidades;

CREATE POLICY empresas_sel ON empresas FOR SELECT USING (
  app_plataforma()
  OR app_modo_auth()
  OR id = app_empresa_id()
  OR (
    creado_por_empresa_id = app_empresa_id()
    AND (app_tiene_permiso('clientes.ver') OR app_tiene_permiso('clientes.gestionar'))
  )
  OR (
    (app_tiene_permiso('acuerdos.ver') OR app_tiene_permiso('acuerdos.gestionar_propios'))
    AND EXISTS (
      SELECT 1 FROM acuerdos_transporte a
       WHERE (a.empresa_cliente_id = empresas.id AND a.empresa_transportista_id = app_empresa_id())
          OR (a.empresa_transportista_id = empresas.id AND a.empresa_cliente_id = app_empresa_id())
    )
  )
);

CREATE POLICY empresas_ins ON empresas FOR INSERT WITH CHECK (
  app_plataforma()
  OR (
    app_empresa_id() IS NOT NULL
    AND creado_por_empresa_id = app_empresa_id()
    AND app_tiene_permiso('clientes.gestionar')
    AND app_es_capacidad('transportista')
  )
);

CREATE POLICY empresas_upd ON empresas FOR UPDATE
  USING (
    app_plataforma()
    OR (
      creado_por_empresa_id = app_empresa_id()
      AND app_tiene_permiso('clientes.gestionar')
      AND app_es_capacidad('transportista')
    )
  )
  WITH CHECK (
    app_plataforma()
    OR (
      creado_por_empresa_id = app_empresa_id()
      AND app_tiene_permiso('clientes.gestionar')
      AND app_es_capacidad('transportista')
    )
  );

CREATE POLICY capac_sel ON empresa_capacidades FOR SELECT USING (
  app_plataforma()
  OR app_modo_auth()
  OR empresa_id = app_empresa_id()
  OR EXISTS (SELECT 1 FROM empresas e WHERE e.id = empresa_capacidades.empresa_id)
);

CREATE POLICY capac_ins ON empresa_capacidades FOR INSERT WITH CHECK (
  app_plataforma()
  OR (
    capacidad = 'cliente'
    AND app_tiene_permiso('clientes.gestionar')
    AND app_es_capacidad('transportista')
    AND EXISTS (
      SELECT 1 FROM empresas e
       WHERE e.id = empresa_capacidades.empresa_id
         AND e.creado_por_empresa_id = app_empresa_id()
    )
  )
);

CREATE POLICY capac_upd ON empresa_capacidades FOR UPDATE
  USING (app_plataforma()) WITH CHECK (app_plataforma());

-- ---------- Acuerdos: la transportista gobierna los de sus propios clientes ----------
DROP POLICY acuerdos_sel ON acuerdos_transporte;
DROP POLICY acuerdos_ins ON acuerdos_transporte;
DROP POLICY acuerdos_upd ON acuerdos_transporte;

CREATE POLICY acuerdos_sel ON acuerdos_transporte FOR SELECT USING (
  app_plataforma()
  OR (
    (empresa_cliente_id = app_empresa_id() OR empresa_transportista_id = app_empresa_id())
    AND (
      app_tiene_permiso('acuerdos.ver')
      OR app_tiene_permiso('acuerdos.gestionar')
      OR app_tiene_permiso('acuerdos.gestionar_propios')
    )
  )
);

CREATE POLICY acuerdos_ins ON acuerdos_transporte FOR INSERT WITH CHECK (
  app_plataforma()
  OR (
    empresa_transportista_id = app_empresa_id()
    AND app_es_capacidad('transportista')
    AND app_tiene_permiso('acuerdos.gestionar_propios')
    AND EXISTS (
      SELECT 1 FROM empresas e
       WHERE e.id = empresa_cliente_id
         AND e.creado_por_empresa_id = app_empresa_id()
    )
  )
);

CREATE POLICY acuerdos_upd ON acuerdos_transporte FOR UPDATE
  USING (
    app_plataforma()
    OR (
      empresa_transportista_id = app_empresa_id()
      AND app_tiene_permiso('acuerdos.gestionar_propios')
    )
  )
  WITH CHECK (
    app_plataforma()
    OR (
      empresa_transportista_id = app_empresa_id()
      AND app_tiene_permiso('acuerdos.gestionar_propios')
    )
  );

-- ---------- Usuarios, membresias y roles ----------
DROP POLICY usuarios_ins ON usuarios;
DROP POLICY usuarios_upd ON usuarios;
DROP POLICY memb_mod ON membresias;
DROP POLICY urol_mod ON usuario_roles;

CREATE POLICY usuarios_ins ON usuarios FOR INSERT WITH CHECK (
  app_plataforma()
  OR (app_empresa_id() IS NOT NULL AND app_permiso('usuarios.gestionar'))
);

CREATE POLICY usuarios_upd ON usuarios FOR UPDATE
  USING (
    app_plataforma()
    OR id = app_usuario_id()
    OR (
      app_empresa_id() IS NOT NULL
      AND app_permiso('usuarios.gestionar')
      AND EXISTS (
        SELECT 1 FROM membresias m
         WHERE m.usuario_id = usuarios.id AND m.empresa_id = app_empresa_id()
      )
    )
  )
  WITH CHECK (
    app_plataforma()
    OR id = app_usuario_id()
    OR (
      app_empresa_id() IS NOT NULL
      AND app_permiso('usuarios.gestionar')
      AND EXISTS (
        SELECT 1 FROM membresias m
         WHERE m.usuario_id = usuarios.id AND m.empresa_id = app_empresa_id()
      )
    )
  );

CREATE POLICY memb_ins ON membresias FOR INSERT WITH CHECK (
  app_plataforma()
  OR (
    empresa_id = app_empresa_id()
    AND app_empresa_id() IS NOT NULL
    AND app_permiso('usuarios.gestionar')
  )
);

CREATE POLICY memb_upd ON membresias FOR UPDATE
  USING (
    app_plataforma()
    OR (empresa_id = app_empresa_id() AND app_permiso('usuarios.gestionar'))
  )
  WITH CHECK (
    app_plataforma()
    OR (empresa_id = app_empresa_id() AND app_permiso('usuarios.gestionar'))
  );

CREATE POLICY urol_ins ON usuario_roles FOR INSERT WITH CHECK (
  app_plataforma()
  OR (
    empresa_id = app_empresa_id()
    AND empresa_id IS NOT NULL
    AND app_permiso('usuarios.gestionar')
  )
);

CREATE POLICY urol_upd ON usuario_roles FOR UPDATE
  USING (
    app_plataforma()
    OR (empresa_id = app_empresa_id() AND empresa_id IS NOT NULL AND app_permiso('usuarios.gestionar'))
  )
  WITH CHECK (
    app_plataforma()
    OR (empresa_id = app_empresa_id() AND empresa_id IS NOT NULL AND app_permiso('usuarios.gestionar'))
  );

-- Credenciales: la empresa puede crear/actualizar la clave de un usuario que ya es su miembro.
CREATE POLICY cred_emp_ins ON credenciales FOR INSERT WITH CHECK (
  app_empresa_id() IS NOT NULL
  AND app_permiso('usuarios.gestionar')
  AND EXISTS (
    SELECT 1 FROM membresias m
     WHERE m.usuario_id = credenciales.usuario_id AND m.empresa_id = app_empresa_id()
  )
);

CREATE POLICY cred_emp_upd ON credenciales FOR UPDATE
  USING (
    app_empresa_id() IS NOT NULL
    AND app_permiso('usuarios.gestionar')
    AND EXISTS (
      SELECT 1 FROM membresias m
       WHERE m.usuario_id = credenciales.usuario_id AND m.empresa_id = app_empresa_id()
    )
  )
  WITH CHECK (
    app_empresa_id() IS NOT NULL
    AND app_permiso('usuarios.gestionar')
    AND EXISTS (
      SELECT 1 FROM membresias m
       WHERE m.usuario_id = credenciales.usuario_id AND m.empresa_id = app_empresa_id()
    )
  );

-- Sesiones: la empresa puede revocar las sesiones de sus propios miembros.
CREATE POLICY ses_emp_upd ON sesiones FOR UPDATE
  USING (
    app_empresa_id() IS NOT NULL
    AND app_permiso('usuarios.gestionar')
    AND empresa_id = app_empresa_id()
    AND EXISTS (
      SELECT 1 FROM membresias m
       WHERE m.usuario_id = sesiones.usuario_id AND m.empresa_id = app_empresa_id()
    )
  )
  WITH CHECK (
    app_empresa_id() IS NOT NULL
    AND app_permiso('usuarios.gestionar')
    AND empresa_id = app_empresa_id()
    AND EXISTS (
      SELECT 1 FROM membresias m
       WHERE m.usuario_id = sesiones.usuario_id AND m.empresa_id = app_empresa_id()
    )
  );

-- ---------- Nuevos permisos de esta fase ----------
INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('clientes.ver', 'Ver los clientes de su transportista', 'empresa'),
  ('clientes.gestionar', 'Dar de alta y editar clientes de su transportista', 'empresa'),
  ('acuerdos.gestionar_propios', 'Crear y cambiar acuerdos de sus propios clientes', 'empresa');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM (VALUES
    ('administrador_transportista', 'clientes.ver'),
    ('administrador_transportista', 'clientes.gestionar'),
    ('administrador_transportista', 'acuerdos.gestionar_propios'),
    ('coordinador_transporte', 'clientes.ver'),
    ('supervisor_empresa_cliente', 'usuarios.ver'),
    ('supervisor_empresa_cliente', 'usuarios.gestionar')
  ) AS x(rol, permiso)
  JOIN roles r ON r.nombre = x.rol
  JOIN permisos p ON p.codigo = x.permiso;

-- ---------- Permisos de pb_app ----------
GRANT EXECUTE ON FUNCTION app_permiso(text) TO pb_app;
