-- The redemption capability may see only the exact subject bound to its code.
CREATE POLICY empleados_invitacion_sel ON empleados FOR SELECT USING (
  app_modo_canje_invitacion()
  AND id = (
    SELECT i.empleado_id
      FROM invitaciones i
     WHERE i.id = app_invitacion_id()
       AND i.codigo_hash = app_invitacion_hash()
       AND i.tipo_sujeto = 'empleado'
       AND i.estado IN ('pendiente','canjeada')
  )
);

CREATE POLICY conductor_transportista_invitacion_sel ON conductor_transportista FOR SELECT USING (
  app_modo_canje_invitacion()
  AND id = (
    SELECT i.conductor_transportista_id
      FROM invitaciones i
     WHERE i.id = app_invitacion_id()
       AND i.codigo_hash = app_invitacion_hash()
       AND i.tipo_sujeto = 'conductor'
       AND i.estado IN ('pendiente','canjeada')
  )
);
