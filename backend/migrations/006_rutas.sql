-- 006_rutas: rutas y paradas de cada empresa transportista.
-- Contexto por transaccion: app.usuario_id, app.empresa_id, app.plataforma, app.modo, app.permisos.
-- Sin DROP ni borrado de datos. El rol pb_app no recibe DELETE.

SELECT set_config('app.plataforma', 'on', true);

-- ---------- Tablas ----------

CREATE TABLE rutas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  nombre text NOT NULL CHECK (btrim(nombre) <> ''),
  descripcion text,
  estado text NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa','inactiva')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, empresa_id)
);
CREATE UNIQUE INDEX rutas_nombre_uq ON rutas (empresa_id, lower(btrim(nombre)));
CREATE INDEX rutas_estado_idx ON rutas (empresa_id, estado);
CREATE TRIGGER rutas_cap BEFORE INSERT OR UPDATE OF empresa_id ON rutas
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_id', 'transportista');
CREATE TRIGGER rutas_inmutable BEFORE UPDATE ON rutas
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_id');
CREATE TRIGGER rutas_upd BEFORE UPDATE ON rutas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE paradas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  ruta_id uuid NOT NULL,
  orden smallint NOT NULL CHECK (orden > 0),
  nombre text NOT NULL CHECK (btrim(nombre) <> ''),
  direccion text,
  latitud numeric(9,6) CHECK (latitud BETWEEN -90 AND 90),
  longitud numeric(9,6) CHECK (longitud BETWEEN -180 AND 180),
  hora_referencia time,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((latitud IS NULL) = (longitud IS NULL)),
  UNIQUE (ruta_id, orden),
  UNIQUE (id, empresa_id),
  FOREIGN KEY (ruta_id, empresa_id) REFERENCES rutas (id, empresa_id)
);
CREATE INDEX paradas_ruta_idx ON paradas (empresa_id, ruta_id, orden);
CREATE TRIGGER paradas_cap BEFORE INSERT OR UPDATE OF empresa_id ON paradas
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_id', 'transportista');
CREATE TRIGGER paradas_inmutable BEFORE UPDATE ON paradas
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_id', 'ruta_id');
CREATE TRIGGER paradas_upd BEFORE UPDATE ON paradas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- RLS (forzada) ----------
ALTER TABLE rutas ENABLE ROW LEVEL SECURITY;   ALTER TABLE rutas FORCE ROW LEVEL SECURITY;
ALTER TABLE paradas ENABLE ROW LEVEL SECURITY; ALTER TABLE paradas FORCE ROW LEVEL SECURITY;

CREATE POLICY rutas_sel ON rutas FOR SELECT USING (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.ver'))
);
CREATE POLICY rutas_ins ON rutas FOR INSERT WITH CHECK (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.gestionar'))
);
CREATE POLICY rutas_upd ON rutas FOR UPDATE
  USING (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.gestionar')));

CREATE POLICY paradas_sel ON paradas FOR SELECT USING (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.ver'))
);
CREATE POLICY paradas_ins ON paradas FOR INSERT WITH CHECK (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.gestionar'))
);
CREATE POLICY paradas_upd ON paradas FOR UPDATE
  USING (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.gestionar')));

-- ---------- Permisos ----------
INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('rutas.ver',       'Ver rutas y paradas de su transportista', 'empresa'),
  ('rutas.gestionar', 'Crear y editar rutas y paradas',          'empresa');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM (VALUES
    ('administrador_transportista', 'rutas.ver'),
    ('administrador_transportista', 'rutas.gestionar'),
    ('coordinador_transporte', 'rutas.ver'),
    ('coordinador_transporte', 'rutas.gestionar')
  ) AS x(rol, permiso)
  JOIN roles r ON r.nombre = x.rol
  JOIN permisos p ON p.codigo = x.permiso;

-- ---------- Permisos de pb_app (sin DELETE) ----------
GRANT SELECT, INSERT, UPDATE ON rutas, paradas TO pb_app;
