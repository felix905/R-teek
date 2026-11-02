# Políticas RLS de invitaciones (migraciones 017–019)

Las políticas siguientes son las que agregan estas tres migraciones. Las
políticas RLS se combinan con las demás políticas de la tabla según PostgreSQL;
esta tabla no reemplaza los permisos de la aplicación ni las restricciones
referenciales y los triggers.

| Migración | Política (tabla) | Operación | Qué permite leer | Qué permite escribir |
|---|---|---|---|---|
| 017 | `invitaciones_sel` (`invitaciones`) | SELECT | Plataforma; invitaciones de la empresa activa con permiso de consulta/gestión; o la invitación cuyo hash coincide con el contexto de canje. | — |
| 017 | `invitaciones_ins` (`invitaciones`) | INSERT | — | Plataforma; o invitación de empleado por cliente con permiso correspondiente, o de conductor por transportista con su permiso. |
| 017 | `invitaciones_upd_gestion` (`invitaciones`) | UPDATE | Filas pendientes de la empresa activa, según tipo de sujeto y permiso, o plataforma. | Filas de la empresa y tipo autorizados; el trigger restringe las columnas modificables y las transiciones válidas. |
| 017 | `invitaciones_upd_canje` (`invitaciones`) | UPDATE | Solo la fila cuyo id y hash coinciden con el contexto de canje y está pendiente. | Esa misma invitación puede pasar a canjeada o caducada. |
| 017 | `usuarios_invitacion_sel` (`usuarios`) | SELECT | En canje, solo el usuario cuyo correo coincide con el correo ligado al contexto de invitación. | — |
| 017 | `usuarios_invitacion_ins` (`usuarios`) | INSERT | — | En canje, crea solo el `app_usuario_id` con el correo de la invitación pendiente y empresa del contexto. |
| 017 | `membresias_invitacion_ins` (`membresias`) | INSERT | — | En canje, agrega membresía activa del usuario y empresa indicados por el código de invitación. |
| 017 | `usuario_roles_invitacion_ins` (`usuario_roles`) | INSERT | — | En canje, asigna al usuario el rol de esa invitación y empresa. |
| 017 | `empleados_invitacion_upd` (`empleados`) | UPDATE | La fila de empleado exacta vinculada a la invitación canjeada por el usuario actual. | Actualiza esa fila; `WITH CHECK` exige que siga vinculada al usuario del contexto. La política no restringe columnas por sí sola. |
| 017 | `empleados_usuario_sel` (`empleados`) | SELECT | El empleado vinculado al usuario actual, con permiso `empleado.servicios.ver`. | — |
| 017 | `conductor_transportista_invitacion_upd` (`conductor_transportista`) | UPDATE | La relación exacta de conductor/transportista vinculada al canje del usuario actual. | Actualiza esa fila; `WITH CHECK` exige el usuario del contexto. La política no restringe columnas por sí sola. |
| 017 | `empleado_qr_invitacion_ins` (`empleado_qr`) | INSERT | — | En canje, crea QR para el empleado de la invitación canjeada y su empresa. |
| 017 | `empleado_qr_invitacion_upd` (`empleado_qr`) | UPDATE | QR del empleado de la invitación canjeada por el usuario actual. | Actualiza filas QR de ese empleado; la política no restringe columnas por sí sola y los triggers protegen la integridad del historial. |
| 017 | `empleado_qr_usuario_sel` (`empleado_qr`) | SELECT | QR asociado al empleado vinculado al usuario, con `empleado.qr.renovar`. | — |
| 017 | `empleado_qr_usuario_ins` (`empleado_qr`) | INSERT | — | Crea QR solo para el empleado vinculado y empresa correcta, con `empleado.qr.renovar`. |
| 017 | `empleado_qr_usuario_upd` (`empleado_qr`) | UPDATE | QR del empleado vinculado y empresa correcta, con `empleado.qr.renovar`. | Actualiza filas dentro de ese alcance; la política no restringe columnas por sí sola y los triggers protegen la integridad del historial. |
| 017 | `pasajeros_servicio_empleado_sel` (`pasajeros_servicio`) | SELECT | Registros autorizados del empleado vinculado al usuario actual, con permiso de consulta de traslados. | — |
| 017 | `servicios_empleado_sel` (`servicios`) | SELECT | Servicios con pasajero autorizado del empleado vinculado, en la empresa activa y con permiso de consulta. | — |
| 017 | `auditoria_invitacion_ins` (`auditoria`) | INSERT | — | En canje, agrega auditoría únicamente para la invitación y empresa del contexto, con actor igual al usuario del contexto. |
| 018 | `empleados_invitacion_sel` (`empleados`) | SELECT | En modo canje, empleado exacto identificado por la invitación, hash y tipo de sujeto, pendiente o canjeada. | — |
| 018 | `conductor_transportista_invitacion_sel` (`conductor_transportista`) | SELECT | En modo canje, relación exacta de conductor/transportista identificada por la invitación, hash y tipo, pendiente o canjeada. | — |
| 019 | `conductores_invitacion_sel` (`conductores`) | SELECT | En modo canje, el conductor asociado a la relación exacta de la invitación, hash y tipo de sujeto. | — |
| 019 | `conductores_invitacion_upd` (`conductores`) | UPDATE | Conductor exacto de la invitación canjeada por el usuario actual. | Actualiza esa fila; `WITH CHECK` exige la misma invitación y que `usuario_id` sea el usuario que canjeó. La política no restringe columnas por sí sola. |

Las políticas de SELECT habilitan únicamente las lecturas descritas; las de
INSERT/UPDATE no otorgan permisos generales de lectura por sí solas. Ninguna de
estas políticas agrega DELETE.
