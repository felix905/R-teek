-- 010_visibilidad_conductor: el conductor ve los datos de los servicios que tiene asignados
-- (empresa cliente, vehiculo y ruta), sin acceso al resto de la operacion de la transportista.
SELECT set_config('app.plataforma', 'on', true);

-- Empresa cliente del servicio asignado (el nombre se muestra en "mis servicios").
DROP POLICY empresas_sel ON empresas;
CREATE POLICY empresas_sel ON empresas FOR SELECT USING (
  app_plataforma()
  OR id = app_empresa_id()
  OR (app_tiene_permiso('acuerdos.ver') AND EXISTS (
        SELECT 1 FROM acuerdos_transporte a
         WHERE (a.empresa_cliente_id = empresas.id AND a.empresa_transportista_id = app_empresa_id())
            OR (a.empresa_transportista_id = empresas.id AND a.empresa_cliente_id = app_empresa_id())
     ))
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

-- Vehiculo asignado a una propuesta vigente del conductor.
DROP POLICY vehiculos_sel ON vehiculos;
CREATE POLICY vehiculos_sel ON vehiculos FOR SELECT USING (
  app_plataforma()
  OR (empresa_id = app_empresa_id() AND app_tiene_permiso('vehiculos.ver'))
  OR (app_tiene_permiso('conductor.perfil_propio') AND EXISTS (
        SELECT 1
          FROM asignaciones a
          JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE a.vehiculo_id = vehiculos.id
           AND ct.usuario_id = app_usuario_id()
           AND a.estado IN ('pendiente','aceptada')
     ))
);

-- Ruta del servicio asignado (nombre y paradas de referencia).
DROP POLICY rutas_sel ON rutas;
CREATE POLICY rutas_sel ON rutas FOR SELECT USING (
  app_plataforma()
  OR (empresa_id = app_empresa_id() AND app_tiene_permiso('rutas.ver'))
  OR (app_tiene_permiso('conductor.perfil_propio') AND EXISTS (
        SELECT 1
          FROM servicios s
          JOIN asignaciones a ON a.servicio_id = s.id
          JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         WHERE s.ruta_id = rutas.id
           AND ct.usuario_id = app_usuario_id()
           AND a.estado IN ('pendiente','aceptada')
     ))
);
