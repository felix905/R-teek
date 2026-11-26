-- 003_auditoria: registro append-only de acciones relevantes.
SELECT set_config('app.plataforma', 'on', true);

CREATE TABLE auditoria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid REFERENCES empresas(id),
  actor_usuario_id uuid REFERENCES usuarios(id),
  actor_tipo text NOT NULL CHECK (actor_tipo IN ('usuario','plataforma','sistema')),
  accion text NOT NULL,
  entidad text NOT NULL,
  entidad_id uuid,
  ocurrido_en timestamptz NOT NULL DEFAULT now(),
  ip inet,
  antes jsonb,
  despues jsonb,
  metadatos jsonb
);
CREATE INDEX auditoria_empresa_idx ON auditoria (empresa_id, ocurrido_en DESC);
CREATE INDEX auditoria_actor_idx ON auditoria (actor_usuario_id, ocurrido_en DESC);
CREATE INDEX auditoria_entidad_idx ON auditoria (entidad, entidad_id, ocurrido_en DESC);

ALTER TABLE auditoria ENABLE ROW LEVEL SECURITY;
ALTER TABLE auditoria FORCE ROW LEVEL SECURITY;

CREATE POLICY auditoria_sel ON auditoria FOR SELECT
  USING (app_plataforma() OR empresa_id = app_empresa_id());
CREATE POLICY auditoria_ins ON auditoria FOR INSERT
  WITH CHECK (app_plataforma() OR empresa_id IS NOT DISTINCT FROM app_empresa_id());

-- pb_app: solo lectura e insercion. Sin UPDATE, DELETE ni TRUNCATE.
GRANT SELECT, INSERT ON auditoria TO pb_app;
