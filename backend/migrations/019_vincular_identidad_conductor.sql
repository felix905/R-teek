CREATE POLICY conductores_invitacion_sel ON conductores FOR SELECT USING (
  app_modo_canje_invitacion()
  AND id = (
    SELECT ct.conductor_id
      FROM conductor_transportista ct
      JOIN invitaciones i ON i.conductor_transportista_id = ct.id
     WHERE i.id = app_invitacion_id()
       AND i.codigo_hash = app_invitacion_hash()
       AND i.tipo_sujeto = 'conductor'
       AND i.estado IN ('pendiente','canjeada')
  )
);

CREATE POLICY conductores_invitacion_upd ON conductores FOR UPDATE
  USING (
    app_modo_canje_invitacion()
    AND id = (
      SELECT ct.conductor_id
        FROM conductor_transportista ct
        JOIN invitaciones i ON i.conductor_transportista_id = ct.id
       WHERE i.id = app_invitacion_id()
         AND i.codigo_hash = app_invitacion_hash()
         AND i.tipo_sujeto = 'conductor'
         AND i.estado = 'canjeada'
         AND i.canjeada_por = app_usuario_id()
    )
  )
  WITH CHECK (
    app_modo_canje_invitacion()
    AND usuario_id = app_usuario_id()
    AND id = (
      SELECT ct.conductor_id
        FROM conductor_transportista ct
        JOIN invitaciones i ON i.conductor_transportista_id = ct.id
       WHERE i.id = app_invitacion_id()
         AND i.codigo_hash = app_invitacion_hash()
         AND i.tipo_sujeto = 'conductor'
         AND i.estado = 'canjeada'
         AND i.canjeada_por = app_usuario_id()
    )
  );

CREATE OR REPLACE FUNCTION conductores_guard() RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT app_plataforma() AND (
       NEW.documento_tipo IS DISTINCT FROM OLD.documento_tipo
    OR NEW.documento_numero IS DISTINCT FROM OLD.documento_numero
    OR (
      NEW.usuario_id IS DISTINCT FROM OLD.usuario_id
      AND NOT (
        app_modo_canje_invitacion()
        AND EXISTS (
          SELECT 1
            FROM conductor_transportista ct
            JOIN invitaciones i ON i.conductor_transportista_id = ct.id
           WHERE ct.conductor_id = NEW.id
             AND i.id = app_invitacion_id()
             AND i.codigo_hash = app_invitacion_hash()
             AND i.tipo_sujeto = 'conductor'
             AND i.estado = 'canjeada'
             AND i.canjeada_por = NEW.usuario_id
        )
      )
    )
  ) THEN
    RAISE EXCEPTION 'solo plataforma o el canje de la invitacion puede vincular un conductor'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
