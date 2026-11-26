-- 001_identidad: empresas, usuarios, credenciales, sesiones, roles, permisos, membresias.
-- Se ejecuta como pb_migrator (dueño de la base). pb_app solo recibe permisos de datos.
-- Contexto por transaccion (lo fija el backend con set_config(..., true)):
--   app.usuario_id, app.empresa_id, app.plataforma ('on'/'off'), app.modo ('auth' solo en login).

SELECT set_config('app.plataforma', 'on', true);

-- ---------- Funciones de contexto ----------
CREATE FUNCTION app_usuario_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.usuario_id', true), '')::uuid $$;

CREATE FUNCTION app_empresa_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.empresa_id', true), '')::uuid $$;

CREATE FUNCTION app_plataforma() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT COALESCE(current_setting('app.plataforma', true), 'off') = 'on' $$;

CREATE FUNCTION app_modo_auth() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT COALESCE(current_setting('app.modo', true), '') = 'auth' $$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

-- ---------- Tablas ----------
CREATE TABLE empresas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  razon_social text NOT NULL,
  nombre_comercial text,
  identificador_fiscal text NOT NULL,
  pais char(2) NOT NULL,
  zona_horaria text NOT NULL DEFAULT 'America/Caracas',
  es_demo boolean NOT NULL DEFAULT false,
  estado text NOT NULL DEFAULT 'activa' CHECK (estado IN ('activa','suspendida','cerrada')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pais, identificador_fiscal)
);
CREATE INDEX empresas_estado_idx ON empresas (estado);

CREATE TABLE empresa_capacidades (
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  capacidad text NOT NULL CHECK (capacidad IN ('cliente','transportista')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (empresa_id, capacidad)
);
CREATE INDEX empresa_capacidades_cap_idx ON empresa_capacidades (capacidad, empresa_id);

CREATE TABLE usuarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  nombre text NOT NULL,
  telefono text,
  estado text NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','activo','bloqueado','inactivo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX usuarios_email_uq ON usuarios (lower(email));
CREATE INDEX usuarios_estado_idx ON usuarios (estado);

CREATE TABLE credenciales (
  usuario_id uuid PRIMARY KEY REFERENCES usuarios(id),
  password_hash text NOT NULL,            -- Argon2id, nunca texto claro
  intentos_fallidos integer NOT NULL DEFAULT 0,
  bloqueado_hasta timestamptz,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sesiones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  empresa_id uuid REFERENCES empresas(id),
  refresh_hash text NOT NULL UNIQUE,      -- hash del token de refresco
  creada_en timestamptz NOT NULL DEFAULT now(),
  expira_en timestamptz NOT NULL,
  revocada_en timestamptz,
  ip inet,
  user_agent text
);
CREATE INDEX sesiones_usuario_idx ON sesiones (usuario_id, revocada_en);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre text NOT NULL UNIQUE,
  descripcion text,
  ambito text NOT NULL CHECK (ambito IN ('plataforma','empresa')),
  es_sistema boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE permisos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL UNIQUE,
  descripcion text NOT NULL,
  ambito text NOT NULL CHECK (ambito IN ('plataforma','empresa')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rol_permisos (
  rol_id uuid NOT NULL REFERENCES roles(id),
  permiso_id uuid NOT NULL REFERENCES permisos(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rol_id, permiso_id)
);
CREATE INDEX rol_permisos_permiso_idx ON rol_permisos (permiso_id);

CREATE TABLE membresias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  estado text NOT NULL DEFAULT 'invitada' CHECK (estado IN ('invitada','activa','suspendida','revocada')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, usuario_id)
);
CREATE INDEX membresias_usuario_idx ON membresias (usuario_id, estado);

CREATE TABLE usuario_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  rol_id uuid NOT NULL REFERENCES roles(id),
  empresa_id uuid REFERENCES empresas(id),   -- NULL solo para roles de plataforma
  asignado_por uuid REFERENCES usuarios(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX usuario_roles_uq ON usuario_roles
  (usuario_id, rol_id, COALESCE(empresa_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX usuario_roles_empresa_idx ON usuario_roles (empresa_id, usuario_id);

-- Un rol de plataforma no lleva empresa; uno de empresa si.
CREATE FUNCTION usuario_roles_valida() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r_ambito text;
BEGIN
  SELECT ambito INTO r_ambito FROM roles WHERE id = NEW.rol_id;
  IF r_ambito = 'plataforma' AND NEW.empresa_id IS NOT NULL THEN
    RAISE EXCEPTION 'rol de plataforma no admite empresa';
  END IF;
  IF r_ambito = 'empresa' AND NEW.empresa_id IS NULL THEN
    RAISE EXCEPTION 'rol de empresa exige empresa';
  END IF;
  IF r_ambito = 'empresa' AND NOT EXISTS (
    SELECT 1 FROM membresias WHERE usuario_id = NEW.usuario_id AND empresa_id = NEW.empresa_id AND estado = 'activa'
  ) THEN
    RAISE EXCEPTION 'el usuario no tiene membresia activa en la empresa';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER usuario_roles_valida_trg BEFORE INSERT OR UPDATE ON usuario_roles
  FOR EACH ROW EXECUTE FUNCTION usuario_roles_valida();

CREATE TRIGGER empresas_upd BEFORE UPDATE ON empresas FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER usuarios_upd BEFORE UPDATE ON usuarios FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER roles_upd BEFORE UPDATE ON roles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER membresias_upd BEFORE UPDATE ON membresias FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- RLS (forzada: aplica tambien al dueño) ----------
ALTER TABLE empresas ENABLE ROW LEVEL SECURITY;            ALTER TABLE empresas FORCE ROW LEVEL SECURITY;
ALTER TABLE empresa_capacidades ENABLE ROW LEVEL SECURITY; ALTER TABLE empresa_capacidades FORCE ROW LEVEL SECURITY;
ALTER TABLE usuarios ENABLE ROW LEVEL SECURITY;            ALTER TABLE usuarios FORCE ROW LEVEL SECURITY;
ALTER TABLE credenciales ENABLE ROW LEVEL SECURITY;        ALTER TABLE credenciales FORCE ROW LEVEL SECURITY;
ALTER TABLE sesiones ENABLE ROW LEVEL SECURITY;            ALTER TABLE sesiones FORCE ROW LEVEL SECURITY;
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;               ALTER TABLE roles FORCE ROW LEVEL SECURITY;
ALTER TABLE permisos ENABLE ROW LEVEL SECURITY;            ALTER TABLE permisos FORCE ROW LEVEL SECURITY;
ALTER TABLE rol_permisos ENABLE ROW LEVEL SECURITY;        ALTER TABLE rol_permisos FORCE ROW LEVEL SECURITY;
ALTER TABLE membresias ENABLE ROW LEVEL SECURITY;          ALTER TABLE membresias FORCE ROW LEVEL SECURITY;
ALTER TABLE usuario_roles ENABLE ROW LEVEL SECURITY;       ALTER TABLE usuario_roles FORCE ROW LEVEL SECURITY;

-- empresas: cada contexto ve la suya; escribe solo plataforma.
CREATE POLICY empresas_sel ON empresas FOR SELECT USING (app_plataforma() OR id = app_empresa_id());
CREATE POLICY empresas_mod ON empresas FOR ALL USING (app_plataforma()) WITH CHECK (app_plataforma());

CREATE POLICY capac_sel ON empresa_capacidades FOR SELECT USING (app_plataforma() OR empresa_id = app_empresa_id());
CREATE POLICY capac_mod ON empresa_capacidades FOR ALL USING (app_plataforma()) WITH CHECK (app_plataforma());

-- usuarios: la propia identidad, miembros de la empresa del contexto, plataforma, o login.
CREATE POLICY usuarios_sel ON usuarios FOR SELECT USING (
  app_plataforma() OR app_modo_auth() OR id = app_usuario_id()
  OR EXISTS (SELECT 1 FROM membresias m WHERE m.usuario_id = usuarios.id AND m.empresa_id = app_empresa_id())
);
CREATE POLICY usuarios_ins ON usuarios FOR INSERT WITH CHECK (app_plataforma());
CREATE POLICY usuarios_upd ON usuarios FOR UPDATE USING (app_plataforma() OR id = app_usuario_id())
  WITH CHECK (app_plataforma() OR id = app_usuario_id());

-- credenciales y sesiones: solo el propio usuario, plataforma o el flujo de login.
CREATE POLICY cred_all ON credenciales FOR ALL
  USING (app_plataforma() OR app_modo_auth() OR usuario_id = app_usuario_id())
  WITH CHECK (app_plataforma() OR app_modo_auth() OR usuario_id = app_usuario_id());
CREATE POLICY ses_all ON sesiones FOR ALL
  USING (app_plataforma() OR app_modo_auth() OR usuario_id = app_usuario_id())
  WITH CHECK (app_plataforma() OR app_modo_auth() OR usuario_id = app_usuario_id());

-- catalogos de autorizacion: lectura general, escritura plataforma.
CREATE POLICY roles_sel ON roles FOR SELECT USING (true);
CREATE POLICY roles_mod ON roles FOR ALL USING (app_plataforma()) WITH CHECK (app_plataforma());
CREATE POLICY permisos_sel ON permisos FOR SELECT USING (true);
CREATE POLICY permisos_mod ON permisos FOR ALL USING (app_plataforma()) WITH CHECK (app_plataforma());
CREATE POLICY rolperm_sel ON rol_permisos FOR SELECT USING (true);
CREATE POLICY rolperm_mod ON rol_permisos FOR ALL USING (app_plataforma()) WITH CHECK (app_plataforma());

-- membresias y usuario_roles: por empresa del contexto o del propio usuario.
CREATE POLICY memb_sel ON membresias FOR SELECT USING (
  app_plataforma() OR app_modo_auth() OR empresa_id = app_empresa_id() OR usuario_id = app_usuario_id());
CREATE POLICY memb_mod ON membresias FOR ALL
  USING (app_plataforma() OR empresa_id = app_empresa_id())
  WITH CHECK (app_plataforma() OR empresa_id = app_empresa_id());

CREATE POLICY urol_sel ON usuario_roles FOR SELECT USING (
  app_plataforma() OR app_modo_auth() OR empresa_id = app_empresa_id() OR usuario_id = app_usuario_id());
CREATE POLICY urol_mod ON usuario_roles FOR ALL
  USING (app_plataforma() OR empresa_id = app_empresa_id())
  WITH CHECK (app_plataforma() OR empresa_id = app_empresa_id());

-- ---------- Datos iniciales controlados ----------
-- Nota: los roles de empresa son plantillas de sistema globales; se aplican via usuario_roles.empresa_id.
INSERT INTO roles (nombre, descripcion, ambito, es_sistema) VALUES
  ('administrador_general', 'Administra la plataforma', 'plataforma', true),
  ('supervisor_empresa_cliente', 'Supervisa solo su empresa cliente', 'empresa', true),
  ('coordinador_transporte', 'Coordina operaciones de su transportista', 'empresa', true),
  ('conductor', 'Gestiona solo sus servicios asignados', 'empresa', true);

-- ---------- Permisos de pb_app (sin DELETE: no se borra historial) ----------
GRANT SELECT, INSERT, UPDATE ON empresas, empresa_capacidades, usuarios, credenciales, sesiones,
  roles, permisos, rol_permisos, membresias, usuario_roles TO pb_app;
GRANT EXECUTE ON FUNCTION app_usuario_id(), app_empresa_id(), app_plataforma(), app_modo_auth() TO pb_app;
