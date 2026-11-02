SELECT set_config('app.plataforma', 'on', true);

INSERT INTO permisos (codigo, descripcion, ambito)
VALUES ('empleado.qr.imprimir', 'Emitir e imprimir un nuevo QR de empleado', 'empresa')
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO rol_permisos (rol_id, permiso_id)
SELECT r.id, p.id
  FROM roles r
  JOIN permisos p ON p.codigo = 'empleado.qr.imprimir'
 WHERE r.nombre = 'supervisor_empresa_cliente'
ON CONFLICT DO NOTHING;

CREATE POLICY empleado_qr_impresion_ins ON empleado_qr FOR INSERT WITH CHECK (
  empresa_id = app_empresa_id()
  AND app_tiene_permiso('empleado.qr.imprimir')
  AND EXISTS (
    SELECT 1 FROM empleados e
     WHERE e.id = empleado_qr.empleado_id
       AND e.empresa_id = empleado_qr.empresa_id
       AND e.estado = 'activo'
  )
);

CREATE POLICY empleado_qr_impresion_upd ON empleado_qr FOR UPDATE
  USING (
    empresa_id = app_empresa_id()
    AND app_tiene_permiso('empleado.qr.imprimir')
    AND EXISTS (
      SELECT 1 FROM empleados e
       WHERE e.id = empleado_qr.empleado_id
         AND e.empresa_id = empleado_qr.empresa_id
         AND e.estado = 'activo'
    )
  )
  WITH CHECK (
    empresa_id = app_empresa_id()
    AND app_tiene_permiso('empleado.qr.imprimir')
    AND EXISTS (
      SELECT 1 FROM empleados e
       WHERE e.id = empleado_qr.empleado_id
         AND e.empresa_id = empleado_qr.empresa_id
         AND e.estado = 'activo'
    )
  );
