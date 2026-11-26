-- 011_fix_empresas_sel: restituye la politica vigente de 004 (auth, clientes y acuerdos)
-- y conserva la visibilidad del conductor sobre la empresa cliente de su servicio.
SELECT set_config('app.plataforma', 'on', true);

DROP POLICY empresas_sel ON empresas;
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
  OR (app_tiene_permiso('conductor.perfil_propio') AND EXISTS (
        SELECT 1
          FROM asignaciones a
          JOIN servicios s ON s.id = a.servicio_id
          JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE s.empresa_cliente_id = empresas.id
           AND ct.usuario_id = app_usuario_id()
           AND a.estado IN ('pendiente','aceptada')
     ))
);
