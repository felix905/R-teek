-- 005_limpieza_identidad: la plataforma (y el mantenimiento de pruebas) puede retirar
-- membresias y asignaciones de rol. pb_app sigue sin GRANT DELETE: no hay borrado desde la API.
SELECT set_config('app.plataforma', 'on', true);

CREATE POLICY empresas_del ON empresas FOR DELETE USING (app_plataforma());
CREATE POLICY capac_del ON empresa_capacidades FOR DELETE USING (app_plataforma());
CREATE POLICY memb_del ON membresias FOR DELETE USING (app_plataforma());
CREATE POLICY urol_del ON usuario_roles FOR DELETE USING (app_plataforma());
