-- 002_entidades_base: acuerdos, conductores, vehiculos, empleados y QR de empleados.
-- Se ejecuta como pb_migrator (igual que 001). Sin DROP de tablas ni borrado de datos.
-- Unico cambio sobre objetos existentes: se reemplaza la politica empresas_sel (ver abajo).
-- Contexto por transaccion: app.usuario_id, app.empresa_id, app.plataforma, app.modo (ver 001).

SELECT set_config('app.plataforma', 'on', true);

-- ---------- Funciones de autorizacion (invoker: respetan RLS) ----------

-- El usuario del contexto tiene el permiso en la empresa del contexto (o por rol de plataforma).
-- Un rol de empresa solo vale mientras la membresia siga activa.
CREATE FUNCTION app_tiene_permiso(p_codigo text) RETURNS boolean LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (
    SELECT 1
      FROM usuario_roles ur
      JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
      JOIN permisos pe ON pe.id = rp.permiso_id
     WHERE ur.usuario_id = app_usuario_id()
       AND pe.codigo = p_codigo
       AND (
         ur.empresa_id IS NULL
         OR (
           ur.empresa_id = app_empresa_id()
           AND EXISTS (
             SELECT 1 FROM membresias m
              WHERE m.usuario_id = ur.usuario_id AND m.empresa_id = ur.empresa_id AND m.estado = 'activa'
           )
         )
       )
  )
$$;

-- La empresa del contexto tiene la capacidad indicada ('cliente' o 'transportista').
CREATE FUNCTION app_es_capacidad(p_capacidad text) RETURNS boolean LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (
    SELECT 1 FROM empresa_capacidades
     WHERE empresa_id = app_empresa_id() AND capacidad = p_capacidad
  )
$$;

-- ---------- Funciones de integridad (triggers) ----------

-- exige_capacidad(columna_empresa, capacidad): la empresa referenciada debe tener esa capacidad.
CREATE FUNCTION exige_capacidad() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE v_empresa uuid;
BEGIN
  v_empresa := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
  IF NOT EXISTS (
    SELECT 1 FROM empresa_capacidades WHERE empresa_id = v_empresa AND capacidad = TG_ARGV[1]
  ) THEN
    RAISE EXCEPTION 'la empresa referenciada en % no tiene la capacidad %', TG_ARGV[0], TG_ARGV[1]
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

-- columnas_inmutables(col, ...): rechaza cambios de esas columnas en UPDATE.
CREATE FUNCTION columnas_inmutables() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE i int;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 LOOP
    IF (to_jsonb(NEW) ->> TG_ARGV[i]) IS DISTINCT FROM (to_jsonb(OLD) ->> TG_ARGV[i]) THEN
      RAISE EXCEPTION 'la columna % no se puede modificar', TG_ARGV[i] USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;

-- La identidad global del conductor (documento y usuario enlazado) solo la cambia plataforma.
CREATE FUNCTION conductores_guard() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NOT app_plataforma() AND (
       NEW.documento_tipo   IS DISTINCT FROM OLD.documento_tipo
    OR NEW.documento_numero IS DISTINCT FROM OLD.documento_numero
    OR NEW.usuario_id       IS DISTINCT FROM OLD.usuario_id
  ) THEN
    RAISE EXCEPTION 'solo plataforma puede cambiar documento o usuario de un conductor'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

-- Al enlazar/cambiar el usuario de un conductor (solo plataforma), replica en sus relaciones.
CREATE FUNCTION conductores_sync_usuario() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  UPDATE conductor_transportista SET usuario_id = NEW.usuario_id WHERE conductor_id = NEW.id;
  RETURN NULL;
END
$$;

-- El QR es inmutable salvo su revocacion; una revocacion no se deshace.
CREATE FUNCTION empleado_qr_guard() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id
     OR NEW.empleado_id IS DISTINCT FROM OLD.empleado_id
     OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.emitido_en IS DISTINCT FROM OLD.emitido_en THEN
    RAISE EXCEPTION 'un QR emitido no se modifica; revoca y emite otro' USING ERRCODE = '23514';
  END IF;
  IF OLD.revocado_en IS NOT NULL
     AND (NEW.revocado_en IS DISTINCT FROM OLD.revocado_en
          OR NEW.motivo_revocacion IS DISTINCT FROM OLD.motivo_revocacion) THEN
    RAISE EXCEPTION 'un QR revocado no se puede reactivar ni editar' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

-- Un permiso solo se une a un rol de su mismo ambito.
CREATE FUNCTION rol_permisos_valida() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE r_ambito text; p_ambito text;
BEGIN
  SELECT ambito INTO r_ambito FROM roles WHERE id = NEW.rol_id;
  SELECT ambito INTO p_ambito FROM permisos WHERE id = NEW.permiso_id;
  IF r_ambito IS DISTINCT FROM p_ambito THEN
    RAISE EXCEPTION 'el ambito del permiso (%) no coincide con el del rol (%)', p_ambito, r_ambito
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER rol_permisos_valida_trg BEFORE INSERT OR UPDATE ON rol_permisos
  FOR EACH ROW EXECUTE FUNCTION rol_permisos_valida();

-- ---------- Tablas ----------

-- Relacion operativa cliente <-> transportista. Solo plataforma la crea (alta/implementacion).
CREATE TABLE acuerdos_transporte (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_cliente_id uuid NOT NULL REFERENCES empresas(id),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  referencia text,
  estado text NOT NULL DEFAULT 'vigente' CHECK (estado IN ('vigente','suspendido','terminado')),
  vigente_desde date,
  vigente_hasta date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (empresa_cliente_id <> empresa_transportista_id),
  CHECK (vigente_desde IS NULL OR vigente_hasta IS NULL OR vigente_hasta >= vigente_desde),
  UNIQUE (id, empresa_transportista_id, empresa_cliente_id)
);
CREATE UNIQUE INDEX acuerdos_vigente_uq ON acuerdos_transporte (empresa_cliente_id, empresa_transportista_id)
  WHERE estado = 'vigente';
CREATE INDEX acuerdos_cliente_idx ON acuerdos_transporte (empresa_cliente_id, estado);
CREATE INDEX acuerdos_transportista_idx ON acuerdos_transporte (empresa_transportista_id, estado);
CREATE TRIGGER acuerdos_cap_cli BEFORE INSERT OR UPDATE OF empresa_cliente_id ON acuerdos_transporte
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_cliente_id', 'cliente');
CREATE TRIGGER acuerdos_cap_trans BEFORE INSERT OR UPDATE OF empresa_transportista_id ON acuerdos_transporte
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_transportista_id', 'transportista');
CREATE TRIGGER acuerdos_inmutable BEFORE UPDATE ON acuerdos_transporte
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_cliente_id', 'empresa_transportista_id');
CREATE TRIGGER acuerdos_upd BEFORE UPDATE ON acuerdos_transporte
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Identidad global de la persona que conduce.
CREATE TABLE conductores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id uuid REFERENCES usuarios(id),
  nombres text NOT NULL CHECK (btrim(nombres) <> ''),
  apellidos text NOT NULL CHECK (btrim(apellidos) <> ''),
  documento_tipo text NOT NULL CHECK (btrim(documento_tipo) <> ''),
  documento_numero text NOT NULL CHECK (btrim(documento_numero) <> ''),
  telefono text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (documento_tipo, documento_numero),
  UNIQUE (id, usuario_id)
);
CREATE UNIQUE INDEX conductores_usuario_uq ON conductores (usuario_id) WHERE usuario_id IS NOT NULL;
CREATE TRIGGER conductores_guard_trg BEFORE UPDATE ON conductores
  FOR EACH ROW EXECUTE FUNCTION conductores_guard();
CREATE TRIGGER conductores_sync_trg AFTER UPDATE OF usuario_id ON conductores
  FOR EACH ROW WHEN (NEW.usuario_id IS DISTINCT FROM OLD.usuario_id)
  EXECUTE FUNCTION conductores_sync_usuario();
CREATE TRIGGER conductores_upd BEFORE UPDATE ON conductores
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Relacion de un conductor con una transportista (licencia, estado). usuario_id replica el del
-- conductor para que RLS permita al propio conductor ver SU fila sin consultar conductores.
CREATE TABLE conductor_transportista (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  conductor_id uuid NOT NULL REFERENCES conductores(id),
  usuario_id uuid,
  licencia_numero text,
  licencia_vencimiento date,
  estado text NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','suspendido','terminado')),
  vigente_desde date,
  vigente_hasta date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (vigente_desde IS NULL OR vigente_hasta IS NULL OR vigente_hasta >= vigente_desde),
  UNIQUE (empresa_transportista_id, conductor_id),
  UNIQUE (id, empresa_transportista_id, conductor_id),
  FOREIGN KEY (conductor_id, usuario_id) REFERENCES conductores (id, usuario_id) ON UPDATE CASCADE
);
CREATE INDEX ct_transportista_idx ON conductor_transportista (empresa_transportista_id, estado);
CREATE INDEX ct_conductor_idx ON conductor_transportista (conductor_id, estado);
CREATE INDEX ct_usuario_idx ON conductor_transportista (usuario_id) WHERE usuario_id IS NOT NULL;
CREATE TRIGGER ct_cap BEFORE INSERT OR UPDATE OF empresa_transportista_id ON conductor_transportista
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_transportista_id', 'transportista');
CREATE TRIGGER ct_inmutable BEFORE UPDATE ON conductor_transportista
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_transportista_id', 'conductor_id');
CREATE TRIGGER ct_upd BEFORE UPDATE ON conductor_transportista
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE vehiculos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  placa text NOT NULL CHECK (btrim(placa) <> ''),
  marca text,
  modelo text,
  anio smallint CHECK (anio BETWEEN 1950 AND 2100),
  capacidad smallint NOT NULL CHECK (capacidad > 0 AND capacidad <= 200),
  estado text NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','mantenimiento','inactivo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, empresa_id)
);
CREATE UNIQUE INDEX vehiculos_placa_uq ON vehiculos (empresa_id, upper(btrim(placa)));
CREATE INDEX vehiculos_estado_idx ON vehiculos (empresa_id, estado);
CREATE TRIGGER vehiculos_cap BEFORE INSERT OR UPDATE OF empresa_id ON vehiculos
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_id', 'transportista');
CREATE TRIGGER vehiculos_inmutable BEFORE UPDATE ON vehiculos
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_id');
CREATE TRIGGER vehiculos_upd BEFORE UPDATE ON vehiculos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE empleados (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  usuario_id uuid REFERENCES usuarios(id),
  codigo_empleado text,
  nombres text NOT NULL CHECK (btrim(nombres) <> ''),
  apellidos text NOT NULL CHECK (btrim(apellidos) <> ''),
  documento_tipo text,
  documento_numero text,
  telefono text,
  estado text NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','inactivo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((documento_tipo IS NULL) = (documento_numero IS NULL)),
  UNIQUE (id, empresa_id)
);
CREATE UNIQUE INDEX empleados_codigo_uq ON empleados (empresa_id, codigo_empleado) WHERE codigo_empleado IS NOT NULL;
CREATE UNIQUE INDEX empleados_doc_uq ON empleados (empresa_id, documento_tipo, documento_numero)
  WHERE documento_numero IS NOT NULL;
CREATE INDEX empleados_estado_idx ON empleados (empresa_id, estado);
CREATE INDEX empleados_usuario_idx ON empleados (usuario_id) WHERE usuario_id IS NOT NULL;
CREATE TRIGGER empleados_cap BEFORE INSERT OR UPDATE OF empresa_id ON empleados
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_id', 'cliente');
CREATE TRIGGER empleados_inmutable BEFORE UPDATE ON empleados
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_id');
CREATE TRIGGER empleados_upd BEFORE UPDATE ON empleados
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Historial de QR: opaco, solo se guarda el hash; un unico QR activo por empleado.
CREATE TABLE empleado_qr (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  empleado_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  emitido_en timestamptz NOT NULL DEFAULT now(),
  revocado_en timestamptz,
  motivo_revocacion text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empleado_id, empresa_id) REFERENCES empleados (id, empresa_id),
  CHECK (revocado_en IS NULL OR revocado_en >= emitido_en),
  CHECK (motivo_revocacion IS NULL OR revocado_en IS NOT NULL)
);
CREATE UNIQUE INDEX empleado_qr_activo_uq ON empleado_qr (empleado_id) WHERE revocado_en IS NULL;
CREATE INDEX empleado_qr_hist_idx ON empleado_qr (empresa_id, empleado_id, emitido_en DESC);
CREATE TRIGGER empleado_qr_guard_trg BEFORE UPDATE ON empleado_qr
  FOR EACH ROW EXECUTE FUNCTION empleado_qr_guard();

-- ---------- RLS (forzada) ----------
ALTER TABLE acuerdos_transporte ENABLE ROW LEVEL SECURITY;    ALTER TABLE acuerdos_transporte FORCE ROW LEVEL SECURITY;
ALTER TABLE conductores ENABLE ROW LEVEL SECURITY;            ALTER TABLE conductores FORCE ROW LEVEL SECURITY;
ALTER TABLE conductor_transportista ENABLE ROW LEVEL SECURITY; ALTER TABLE conductor_transportista FORCE ROW LEVEL SECURITY;
ALTER TABLE vehiculos ENABLE ROW LEVEL SECURITY;              ALTER TABLE vehiculos FORCE ROW LEVEL SECURITY;
ALTER TABLE empleados ENABLE ROW LEVEL SECURITY;              ALTER TABLE empleados FORCE ROW LEVEL SECURITY;
ALTER TABLE empleado_qr ENABLE ROW LEVEL SECURITY;            ALTER TABLE empleado_qr FORCE ROW LEVEL SECURITY;

-- acuerdos: ambas partes los ven (con permiso); solo plataforma escribe.
CREATE POLICY acuerdos_sel ON acuerdos_transporte FOR SELECT USING (
  app_plataforma()
  OR ((empresa_cliente_id = app_empresa_id() OR empresa_transportista_id = app_empresa_id())
      AND app_tiene_permiso('acuerdos.ver'))
);
CREATE POLICY acuerdos_ins ON acuerdos_transporte FOR INSERT WITH CHECK (app_plataforma());
CREATE POLICY acuerdos_upd ON acuerdos_transporte FOR UPDATE USING (app_plataforma()) WITH CHECK (app_plataforma());

-- empresas: ademas de la propia, se ve a la contraparte de un acuerdo (necesario para listarlos).
DROP POLICY empresas_sel ON empresas;
CREATE POLICY empresas_sel ON empresas FOR SELECT USING (
  app_plataforma()
  OR id = app_empresa_id()
  OR (app_tiene_permiso('acuerdos.ver') AND EXISTS (
        SELECT 1 FROM acuerdos_transporte a
         WHERE (a.empresa_cliente_id = empresas.id AND a.empresa_transportista_id = app_empresa_id())
            OR (a.empresa_transportista_id = empresas.id AND a.empresa_cliente_id = app_empresa_id())
     ))
);

-- conductores: plataforma; el propio conductor; transportistas con relacion (y permiso).
CREATE POLICY conductores_sel ON conductores FOR SELECT USING (
  app_plataforma()
  OR usuario_id = app_usuario_id()
  OR (app_tiene_permiso('conductores.ver') AND EXISTS (
        SELECT 1 FROM conductor_transportista ct
         WHERE ct.conductor_id = conductores.id AND ct.empresa_transportista_id = app_empresa_id()
     ))
);
-- Una transportista solo crea conductores sin usuario enlazado (el enlace lo hace plataforma).
CREATE POLICY conductores_ins ON conductores FOR INSERT WITH CHECK (
  app_plataforma()
  OR (usuario_id IS NULL AND app_tiene_permiso('conductores.gestionar') AND app_es_capacidad('transportista'))
);
CREATE POLICY conductores_upd ON conductores FOR UPDATE
  USING (
    app_plataforma()
    OR (app_tiene_permiso('conductores.gestionar') AND EXISTS (
          SELECT 1 FROM conductor_transportista ct
           WHERE ct.conductor_id = conductores.id AND ct.empresa_transportista_id = app_empresa_id()
       ))
  )
  WITH CHECK (
    app_plataforma()
    OR (app_tiene_permiso('conductores.gestionar') AND EXISTS (
          SELECT 1 FROM conductor_transportista ct
           WHERE ct.conductor_id = conductores.id AND ct.empresa_transportista_id = app_empresa_id()
       ))
  );

-- conductor_transportista: la transportista (con permiso) ve las suyas; el conductor, solo SU fila
-- de la empresa activa en su sesion.
CREATE POLICY ct_sel ON conductor_transportista FOR SELECT USING (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('conductores.ver'))
  OR (usuario_id = app_usuario_id() AND empresa_transportista_id = app_empresa_id())
);
CREATE POLICY ct_ins ON conductor_transportista FOR INSERT WITH CHECK (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('conductores.gestionar'))
);
CREATE POLICY ct_upd ON conductor_transportista FOR UPDATE
  USING (app_plataforma() OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('conductores.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('conductores.gestionar')));

-- vehiculos: propiedad de la transportista.
CREATE POLICY vehiculos_sel ON vehiculos FOR SELECT USING (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('vehiculos.ver'))
);
CREATE POLICY vehiculos_ins ON vehiculos FOR INSERT WITH CHECK (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('vehiculos.gestionar'))
);
CREATE POLICY vehiculos_upd ON vehiculos FOR UPDATE
  USING (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('vehiculos.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('vehiculos.gestionar')));

-- empleados: propiedad de la empresa cliente.
CREATE POLICY empleados_sel ON empleados FOR SELECT USING (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('empleados.ver'))
);
CREATE POLICY empleados_ins ON empleados FOR INSERT WITH CHECK (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('empleados.gestionar'))
);
CREATE POLICY empleados_upd ON empleados FOR UPDATE
  USING (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('empleados.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('empleados.gestionar')));

-- empleado_qr: misma empresa cliente, permisos propios de QR.
CREATE POLICY empleado_qr_sel ON empleado_qr FOR SELECT USING (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('qr.ver'))
);
CREATE POLICY empleado_qr_ins ON empleado_qr FOR INSERT WITH CHECK (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('qr.gestionar'))
);
CREATE POLICY empleado_qr_upd ON empleado_qr FOR UPDATE
  USING (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('qr.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('qr.gestionar')));

-- ---------- Datos iniciales controlados: quinto rol y permisos de esta fase ----------
INSERT INTO roles (nombre, descripcion, ambito, es_sistema) VALUES
  ('administrador_transportista', 'Administra usuarios y operacion de su transportista', 'empresa', true);

INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('acuerdos.ver',         'Ver acuerdos de transporte de su empresa',         'empresa'),
  ('vehiculos.ver',        'Ver vehiculos de su transportista',                'empresa'),
  ('vehiculos.gestionar',  'Crear y editar vehiculos',                         'empresa'),
  ('conductores.ver',      'Ver conductores de su transportista',              'empresa'),
  ('conductores.gestionar','Crear y editar conductores y su relacion',         'empresa'),
  ('conductor.perfil_propio','Ver su propio perfil de conductor',              'empresa'),
  ('empleados.ver',        'Ver empleados de su empresa cliente',              'empresa'),
  ('empleados.gestionar',  'Crear y editar empleados',                         'empresa'),
  ('qr.ver',               'Consultar los QR de sus empleados',                'empresa'),
  ('qr.gestionar',         'Emitir, renovar y revocar QR de empleados',        'empresa'),
  ('usuarios.ver',         'Ver usuarios de su empresa',                       'empresa'),
  ('usuarios.gestionar',   'Invitar y administrar usuarios de su empresa',     'empresa'),
  ('empresas.gestionar',   'Crear y editar empresas',                          'plataforma'),
  ('acuerdos.gestionar',   'Crear y editar acuerdos de transporte',            'plataforma'),
  ('conductores.vincular', 'Enlazar conductores con usuarios y transportistas','plataforma');

CREATE TEMP TABLE _rp (rol text, permiso text) ON COMMIT DROP;
INSERT INTO _rp VALUES
  ('administrador_general', 'empresas.gestionar'),
  ('administrador_general', 'acuerdos.gestionar'),
  ('administrador_general', 'conductores.vincular'),
  ('administrador_transportista', 'acuerdos.ver'),
  ('administrador_transportista', 'vehiculos.ver'),
  ('administrador_transportista', 'vehiculos.gestionar'),
  ('administrador_transportista', 'conductores.ver'),
  ('administrador_transportista', 'conductores.gestionar'),
  ('administrador_transportista', 'usuarios.ver'),
  ('administrador_transportista', 'usuarios.gestionar'),
  ('coordinador_transporte', 'acuerdos.ver'),
  ('coordinador_transporte', 'vehiculos.ver'),
  ('coordinador_transporte', 'vehiculos.gestionar'),
  ('coordinador_transporte', 'conductores.ver'),
  ('coordinador_transporte', 'conductores.gestionar'),
  ('supervisor_empresa_cliente', 'acuerdos.ver'),
  ('supervisor_empresa_cliente', 'empleados.ver'),
  ('supervisor_empresa_cliente', 'empleados.gestionar'),
  ('supervisor_empresa_cliente', 'qr.ver'),
  ('supervisor_empresa_cliente', 'qr.gestionar'),
  ('conductor', 'conductor.perfil_propio');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id FROM _rp x JOIN roles r ON r.nombre = x.rol JOIN permisos p ON p.codigo = x.permiso;

DO $$
BEGIN
  IF (SELECT count(*) FROM _rp) <> (SELECT count(*) FROM rol_permisos) THEN
    RAISE EXCEPTION 'siembra de rol_permisos incompleta: revisar nombres de roles/permisos';
  END IF;
END $$;

-- ---------- Permisos de pb_app (sin DELETE: no se borra historial) ----------
GRANT SELECT, INSERT, UPDATE ON acuerdos_transporte, conductores, conductor_transportista,
  vehiculos, empleados, empleado_qr TO pb_app;
GRANT EXECUTE ON FUNCTION app_tiene_permiso(text), app_es_capacidad(text) TO pb_app;
