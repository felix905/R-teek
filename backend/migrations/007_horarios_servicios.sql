-- 007_horarios_servicios: horarios habituales de ruta y servicios planificados.
-- Aditiva: no modifica 001-006 ni borra datos. Se ejecuta como pb_migrator.
-- Contexto por transaccion: app.usuario_id, app.empresa_id, app.plataforma, app.modo, app.permisos.
-- dia_semana usa ISO 8601: 1=lunes ... 7=domingo.
-- estado de servicios: ciclo administrativo minimo documentado (planificacion/asignacion/cancelacion).
-- estado_ejecucion queda preparado para la fase de asignaciones y GPS; hoy solo nace 'pendiente'.

SELECT set_config('app.plataforma', 'on', true);

-- ---------- Tablas ----------

CREATE TABLE horarios_ruta (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  ruta_id uuid NOT NULL,
  dia_semana smallint NOT NULL CHECK (dia_semana BETWEEN 1 AND 7),
  hora_salida time NOT NULL,
  hora_llegada_estimada time,
  vigente_desde date,
  vigente_hasta date,
  estado text NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','inactivo')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (vigente_desde IS NULL OR vigente_hasta IS NULL OR vigente_hasta >= vigente_desde),
  UNIQUE (id, empresa_id),
  FOREIGN KEY (ruta_id, empresa_id) REFERENCES rutas (id, empresa_id)
);
CREATE INDEX horarios_ruta_ruta_idx ON horarios_ruta (empresa_id, ruta_id, dia_semana, estado);
CREATE INDEX horarios_ruta_vigencia_idx ON horarios_ruta (ruta_id, vigente_desde, vigente_hasta);
CREATE TRIGGER horarios_ruta_cap BEFORE INSERT OR UPDATE OF empresa_id ON horarios_ruta
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_id', 'transportista');
CREATE TRIGGER horarios_ruta_inmutable BEFORE UPDATE ON horarios_ruta
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_id', 'ruta_id');
CREATE TRIGGER horarios_ruta_upd BEFORE UPDATE ON horarios_ruta
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE servicios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_transportista_id uuid NOT NULL REFERENCES empresas(id),
  empresa_cliente_id uuid NOT NULL REFERENCES empresas(id),
  acuerdo_id uuid NOT NULL,
  ruta_id uuid,
  horario_ruta_id uuid,
  codigo text,
  tipo text NOT NULL CHECK (tipo IN ('habitual','hora_extra','no_planificado','traslado_especial')),
  fecha_servicio date NOT NULL,
  hora_salida timestamptz NOT NULL,
  hora_llegada_estimada timestamptz,
  salida_real_en timestamptz,
  llegada_real_en timestamptz,
  origen_nombre text,
  origen_latitud numeric(9,6) CHECK (origen_latitud BETWEEN -90 AND 90),
  origen_longitud numeric(9,6) CHECK (origen_longitud BETWEEN -180 AND 180),
  destino_nombre text,
  destino_latitud numeric(9,6) CHECK (destino_latitud BETWEEN -90 AND 90),
  destino_longitud numeric(9,6) CHECK (destino_longitud BETWEEN -180 AND 180),
  estado text NOT NULL DEFAULT 'planificado' CHECK (estado IN ('planificado','asignado','cancelado')),
  estado_ejecucion text NOT NULL DEFAULT 'pendiente'
    CHECK (estado_ejecucion IN ('pendiente','salida_registrada','en_curso','llegada_registrada','completado','interrumpido')),
  creado_por uuid REFERENCES usuarios(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (empresa_cliente_id <> empresa_transportista_id),
  CHECK (hora_llegada_estimada IS NULL OR hora_llegada_estimada >= hora_salida),
  CHECK ((origen_latitud IS NULL) = (origen_longitud IS NULL)),
  CHECK ((destino_latitud IS NULL) = (destino_longitud IS NULL)),
  CHECK (llegada_real_en IS NULL OR salida_real_en IS NULL OR llegada_real_en >= salida_real_en),
  CHECK (tipo IN ('no_planificado','traslado_especial') OR ruta_id IS NOT NULL),
  CHECK (
    ruta_id IS NOT NULL
    OR (origen_nombre IS NOT NULL AND btrim(origen_nombre) <> ''
        AND destino_nombre IS NOT NULL AND btrim(destino_nombre) <> '')
  ),
  UNIQUE (id, empresa_transportista_id),
  UNIQUE (id, empresa_transportista_id, empresa_cliente_id),
  UNIQUE (id, empresa_transportista_id, empresa_cliente_id, acuerdo_id),
  FOREIGN KEY (acuerdo_id, empresa_transportista_id, empresa_cliente_id)
    REFERENCES acuerdos_transporte (id, empresa_transportista_id, empresa_cliente_id),
  FOREIGN KEY (ruta_id, empresa_transportista_id) REFERENCES rutas (id, empresa_id),
  FOREIGN KEY (horario_ruta_id, empresa_transportista_id) REFERENCES horarios_ruta (id, empresa_id)
);
CREATE UNIQUE INDEX servicios_codigo_uq ON servicios (empresa_transportista_id, codigo)
  WHERE codigo IS NOT NULL;
CREATE INDEX servicios_trans_fecha_idx ON servicios (empresa_transportista_id, fecha_servicio, estado);
CREATE INDEX servicios_cliente_fecha_idx ON servicios (empresa_cliente_id, fecha_servicio, estado);
CREATE INDEX servicios_acuerdo_fecha_idx ON servicios (acuerdo_id, fecha_servicio);
CREATE INDEX servicios_ruta_fecha_idx ON servicios (ruta_id, fecha_servicio);
CREATE TRIGGER servicios_cap_trans BEFORE INSERT OR UPDATE OF empresa_transportista_id ON servicios
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_transportista_id', 'transportista');
CREATE TRIGGER servicios_cap_cli BEFORE INSERT OR UPDATE OF empresa_cliente_id ON servicios
  FOR EACH ROW EXECUTE FUNCTION exige_capacidad('empresa_cliente_id', 'cliente');
CREATE TRIGGER servicios_inmutable BEFORE UPDATE ON servicios
  FOR EACH ROW EXECUTE FUNCTION columnas_inmutables('empresa_transportista_id', 'empresa_cliente_id', 'acuerdo_id');

-- El acuerdo debe enlazar exactamente a la pareja y estar vigente para la fecha del servicio.
CREATE FUNCTION servicios_acuerdo_valido() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM acuerdos_transporte a
     WHERE a.id = NEW.acuerdo_id
       AND a.empresa_transportista_id = NEW.empresa_transportista_id
       AND a.empresa_cliente_id = NEW.empresa_cliente_id
       AND a.estado = 'vigente'
       AND (a.vigente_desde IS NULL OR a.vigente_desde <= NEW.fecha_servicio)
       AND (a.vigente_hasta IS NULL OR a.vigente_hasta >= NEW.fecha_servicio)
  ) THEN
    RAISE EXCEPTION 'el acuerdo no esta vigente para la fecha y las empresas del servicio'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER servicios_acuerdo BEFORE INSERT OR UPDATE OF acuerdo_id, empresa_transportista_id,
  empresa_cliente_id, fecha_servicio ON servicios
  FOR EACH ROW EXECUTE FUNCTION servicios_acuerdo_valido();

-- Si se indica horario, debe pertenecer a la transportista y a la misma ruta del servicio.
CREATE FUNCTION servicios_horario_coherente() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE v_ruta uuid;
BEGIN
  IF NEW.horario_ruta_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT ruta_id INTO v_ruta FROM horarios_ruta WHERE id = NEW.horario_ruta_id;
  IF v_ruta IS NULL OR v_ruta IS DISTINCT FROM NEW.ruta_id THEN
    RAISE EXCEPTION 'el horario no corresponde a la ruta del servicio'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER servicios_horario BEFORE INSERT OR UPDATE OF ruta_id, horario_ruta_id,
  empresa_transportista_id ON servicios
  FOR EACH ROW EXECUTE FUNCTION servicios_horario_coherente();

CREATE TRIGGER servicios_upd BEFORE UPDATE ON servicios
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- RLS (forzada) ----------
ALTER TABLE horarios_ruta ENABLE ROW LEVEL SECURITY; ALTER TABLE horarios_ruta FORCE ROW LEVEL SECURITY;
ALTER TABLE servicios ENABLE ROW LEVEL SECURITY;     ALTER TABLE servicios FORCE ROW LEVEL SECURITY;

CREATE POLICY horarios_ruta_sel ON horarios_ruta FOR SELECT USING (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('horarios.ver'))
);
CREATE POLICY horarios_ruta_ins ON horarios_ruta FOR INSERT WITH CHECK (
  app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('horarios.gestionar'))
);
CREATE POLICY horarios_ruta_upd ON horarios_ruta FOR UPDATE
  USING (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('horarios.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_id = app_empresa_id() AND app_tiene_permiso('horarios.gestionar')));

-- La transportista administra sus servicios; el cliente ve los suyos solo con acuerdo vigente.
CREATE POLICY servicios_sel ON servicios FOR SELECT USING (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.ver'))
  OR (
    empresa_cliente_id = app_empresa_id()
    AND app_tiene_permiso('servicios.ver')
    AND EXISTS (
      SELECT 1 FROM acuerdos_transporte a
       WHERE a.id = servicios.acuerdo_id
         AND a.empresa_cliente_id = servicios.empresa_cliente_id
         AND a.empresa_transportista_id = servicios.empresa_transportista_id
         AND a.estado = 'vigente'
    )
  )
);
CREATE POLICY servicios_ins ON servicios FOR INSERT WITH CHECK (
  app_plataforma()
  OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.gestionar'))
);
CREATE POLICY servicios_upd ON servicios FOR UPDATE
  USING (app_plataforma() OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.gestionar')))
  WITH CHECK (app_plataforma() OR (empresa_transportista_id = app_empresa_id() AND app_tiene_permiso('servicios.gestionar')));

-- ---------- Permisos ----------
INSERT INTO permisos (codigo, descripcion, ambito) VALUES
  ('horarios.ver',       'Ver horarios habituales de sus rutas',        'empresa'),
  ('horarios.gestionar', 'Crear y editar horarios habituales',          'empresa'),
  ('servicios.ver',      'Ver servicios de su transportista o cliente', 'empresa'),
  ('servicios.gestionar','Registrar y cancelar servicios',              'empresa');

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM (VALUES
    ('administrador_transportista', 'horarios.ver'),
    ('administrador_transportista', 'horarios.gestionar'),
    ('administrador_transportista', 'servicios.ver'),
    ('administrador_transportista', 'servicios.gestionar'),
    ('coordinador_transporte', 'horarios.ver'),
    ('coordinador_transporte', 'horarios.gestionar'),
    ('coordinador_transporte', 'servicios.ver'),
    ('coordinador_transporte', 'servicios.gestionar'),
    ('supervisor_empresa_cliente', 'servicios.ver')
  ) AS x(rol, permiso)
  JOIN roles r ON r.nombre = x.rol
  JOIN permisos p ON p.codigo = x.permiso;

-- ---------- Permisos de pb_app (sin DELETE) ----------
GRANT SELECT, INSERT, UPDATE ON horarios_ruta, servicios TO pb_app;
