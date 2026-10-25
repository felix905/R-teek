# Modelo de datos propuesto

> Estado: propuesta para la tarea 1.1; no es una migración ni una especificación aprobada.
>
> **Base funcional:** `docs/contexto-maestro.md`, especialmente las secciones 3 a 10. Esta propuesta de datos no sustituye los requisitos funcionales, de seguridad, despliegue y demostración allí descritos.

## Convenciones

- PostgreSQL; tipos como `uuid`, `timestamptz`, `date`, `numeric`, `boolean`, `text`, `jsonb` e `inet` se refieren a tipos nativos.
- Todos los instantes se almacenan en UTC (`timestamptz`). Las horas de calendario y presentación se interpretan usando `empresas.zona_horaria`, cuyo valor predeterminado es `America/Caracas`.
- Las claves primarias UUID se generan en el cliente para registros que puedan crearse sin conexión. Para los demás registros, el servidor también puede generar UUID.
- `created_at` y `updated_at` son `timestamptz NOT NULL`; `created_at` tiene valor inicial `now()`. `updated_at` se actualiza en cada modificación. Las tablas de eventos inmutables pueden omitir `updated_at`.
- Salvo que se indique lo contrario, las relaciones usan `ON DELETE RESTRICT`. Los registros históricos no se borran en cascada; se desactivan o conservan según las políticas de retención.
- En tablas operativas se identifica explícitamente la empresa propietaria. Para servicios prestados por una transportista a una cliente se usan `empresa_transportista_id` y `empresa_cliente_id`; no se colapsan ambos ámbitos en un `empresa_id` genérico.
- Los nombres de columnas son propuestas. Longitudes máximas, catálogos de estados y reglas de retención deben confirmarse antes de implementar.

## Entidades y propósito

| Entidad | Propósito |
|---|---|
| Empresas | Organizaciones que usan o participan en el servicio. Una empresa puede ser cliente, transportista o ambas. |
| Usuarios | Identidades de acceso de personas; pueden pertenecer a una o más empresas o tener acceso de plataforma. |
| Roles y permisos | Autorización en backend mediante cuatro roles mínimos, acotados por empresa, servicio y/o plataforma. |
| Credenciales y sesiones | Hashes Argon2 para autenticación y sesiones revocables. |
| Conductores | Identidad unica de quien conduce; se vincula a cada transportista mediante conductor_transportista. |
| Vehículos | Unidades administradas por una empresa transportista. |
| Empleados | Personas de una empresa cliente que pueden ser pasajeras. |
| Rutas y paradas | Recorridos y sus puntos ordenados de recogida o destino. |
| Servicios | Ejecuciones planificadas de transporte entre una empresa cliente y una transportista. |
| Asignaciones | Historial de conductor y vehículo asignados a un servicio. |
| Pasajeros por servicio | Relación de empleados habilitados para viajar en un servicio; el QR único se guarda en el empleado. |
| QR de empleados | Credenciales QR por empleado con historial de emisión/revocación y un único QR activo. |
| Validaciones QR | Intentos y resultados de lectura de credenciales para abordar o completar un viaje. |
| Posiciones GPS | Trazas de ubicación reportadas durante una asignación. |
| Última posición | Proyección de la posición más reciente y su antigüedad para seguimiento. |
| Incidencias | Eventos operativos que requieren atención, seguimiento o resolución. |
| Notificaciones | Mensajes destinados a usuarios y su estado de entrega/lectura. |
| Eventos de sincronización | Operaciones recibidas de clientes móviles/web, incluidas operaciones creadas sin conexión. |
| Auditoría | Registro de cambios relevantes, actor, ámbito y valores afectados. |
| Planes y suscripciones | Oferta comercial y contratación de un plan por una empresa. |
| Acuerdos de transporte | Relación explícita entre cliente y transportista; permite que una empresa cliente contrate a una transportista distinta. |
| Membresías | Asociación de usuarios con empresas y asignación de roles por ámbito. |
| Horarios de ruta | Horas habituales asociadas a las rutas fijas. |
| Historial de asignaciones | Eventos inmutables de propuesta, aceptación, rechazo, cancelación y reasignación. |
| Dispositivos | Registro de dispositivos autorizados, útil para sincronización y revocación. |
| Solicitudes web | Persistencia de solicitudes de demo y mensajes de contacto del sitio público. |

## Tablas propuestas

### Empresas, identidad y autorización

#### `empresas`

Identidad de cada organización cliente, transportista o de ambas clases.

- **Columnas:** `id uuid PK`; `razon_social text NOT NULL`; `nombre_comercial text`; `identificador_fiscal text NOT NULL`; `pais char(2) NOT NULL`; `zona_horaria text NOT NULL DEFAULT 'America/Caracas'`; `estado text NOT NULL`; `es_demo boolean NOT NULL DEFAULT false`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** ninguna.
- **Restricciones:** `UNIQUE (pais, identificador_fiscal)`; `estado` limitado inicialmente a `activa`, `suspendida` o `cerrada`; `zona_horaria` debe ser un identificador de zona horaria válido.
- **Índices:** único por `(pais, identificador_fiscal)`; índice por `estado`.

#### `empresa_capacidades`

Declara las capacidades de negocio de una empresa sin asumir que cliente y transportista sean categorías excluyentes.

- **Columnas:** `empresa_id uuid NOT NULL FK -> empresas.id`; `capacidad text NOT NULL` (`cliente` o `transportista`); `created_at timestamptz NOT NULL`.
- **Claves primarias:** PK compuesta `(empresa_id, capacidad)`.
- **Restricciones:** `CHECK (capacidad IN ('cliente', 'transportista'))`.
- **Índices:** la PK cubre búsquedas por empresa; índice `(capacidad, empresa_id)` para localizar empresas por capacidad.

#### `usuarios`

Identidad global de inicio de sesión. Los datos de pertenencia empresarial se guardan en membresías.

- **Columnas:** `id uuid PK`; `email text NOT NULL`; `nombre text NOT NULL`; `telefono text`; `estado text NOT NULL`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** ninguna.
- **Restricciones:** `UNIQUE (lower(email))` mediante índice único funcional; `estado` limitado a `pendiente`, `activo`, `bloqueado` o `inactivo`. Los autenticadores se almacenan como hashes Argon2 en `credenciales`; nunca guardar contraseñas en texto claro.
- **Índices:** único funcional por `lower(email)`; índice por `estado`.

#### `credenciales`

Material de autenticación de usuarios, separado del perfil y con hashes Argon2; no guarda contraseñas recuperables.

- **Columnas:** `id uuid PK`; `usuario_id uuid NOT NULL FK -> usuarios.id`; `tipo text NOT NULL`; `hash_argon2 text NOT NULL`; `creada_en timestamptz NOT NULL`; `rotada_en timestamptz`; `revocada_en timestamptz`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** `usuario_id -> usuarios.id`.
- **Restricciones:** `tipo` controlado (por ejemplo, contraseña); `hash_argon2` contiene parámetros de algoritmo compatibles con Argon2id; credenciales revocadas no autentican; limitar credenciales activas por usuario/tipo con índice único parcial.
- **Índices:** `(usuario_id, tipo)`; índice único parcial `(usuario_id, tipo) WHERE revocada_en IS NULL`.

#### `sesiones`

Sesiones autenticadas con expiración y revocación individual.

- **Columnas:** `id uuid PK`; `usuario_id uuid NOT NULL FK -> usuarios.id`; `dispositivo_id uuid NULL FK -> dispositivos.id`; `token_hash text NOT NULL`; `creada_en timestamptz NOT NULL`; `expira_en timestamptz NOT NULL`; `revocada_en timestamptz`; `ip inet`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** usuario y dispositivo opcional.
- **Restricciones:** `UNIQUE (token_hash)`; `expira_en > creada_en`; sesiones vencidas o revocadas no autorizan; almacenar hash del token de sesión, no el token bearer. Trigger comprueba que el dispositivo corresponda al mismo usuario y empresa/contexto autenticado.
- **Índices:** único por `token_hash`; `(usuario_id, expira_en DESC)`; índice parcial por sesiones vigentes.

#### `roles`

Roles configurables para autorizaciones empresariales y de plataforma. Deben existir como mínimo `administrador_general` (plataforma), `supervisor_empresa_cliente` (solo su empresa cliente), `coordinador_transporte` (empresa transportista a la que pertenece) y `conductor` (solo servicios asignados). La autorización se comprueba siempre en backend. Los roles empresariales pertenecen a una sola empresa; los de plataforma son globales.

- **Columnas:** `id uuid PK`; `empresa_id uuid NULL FK -> empresas.id`; `nombre text NOT NULL`; `descripcion text`; `ambito text NOT NULL`; `es_sistema boolean NOT NULL DEFAULT false`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `empresa_id -> empresas.id`.
- **Restricciones:** `CHECK` exige `empresa_id IS NULL` para `ambito = 'plataforma'` y no nulo para `ambito = 'empresa'`; unicidad del nombre dentro de su ámbito/empresa. Crear los cuatro roles mínimos como datos iniciales controlados; solo `administrador_general` tiene ámbito plataforma.
- **Índices:** índice único `(empresa_id, nombre)` para roles empresariales; índice único `(nombre)` parcial para roles de plataforma; índice `(empresa_id, ambito)`.

#### `permisos`

Catálogo de acciones autorizables. El código de permiso debe ser estable y no depender del texto visible.

- **Columnas:** `id uuid PK`; `codigo text NOT NULL`; `descripcion text NOT NULL`; `ambito text NOT NULL`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** ninguna.
- **Restricciones:** `UNIQUE (codigo)`; `ambito IN ('empresa', 'plataforma')`.
- **Índices:** único por `codigo`; índice por `ambito`.

#### `rol_permisos`

Permisos incluidos en un rol.

- **Columnas:** `rol_id uuid NOT NULL FK -> roles.id`; `permiso_id uuid NOT NULL FK -> permisos.id`; `created_at timestamptz NOT NULL`.
- **Claves primarias:** PK compuesta `(rol_id, permiso_id)`.
- **Restricciones:** el ámbito del permiso debe ser compatible con el del rol; garantizarlo mediante trigger de integridad que rechace ámbitos incompatibles.
- **Índices:** PK; índice por `permiso_id`.

#### `membresias`

Relación de un usuario con una empresa, con su estado de acceso en dicha empresa.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `usuario_id uuid NOT NULL FK -> usuarios.id`; `estado text NOT NULL`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `empresa_id -> empresas.id`; `usuario_id -> usuarios.id`.
- **Restricciones:** `UNIQUE (empresa_id, usuario_id)`; `estado IN ('invitada', 'activa', 'suspendida', 'revocada')`.
- **Índices:** único `(empresa_id, usuario_id)`; índice `(usuario_id, estado)`.

#### `usuario_roles`

Asignación de roles dentro de una empresa o, para personal autorizado, en el ámbito de plataforma.

- **Columnas:** `id uuid PK`; `usuario_id uuid NOT NULL FK -> usuarios.id`; `rol_id uuid NOT NULL FK -> roles.id`; `empresa_id uuid NULL FK -> empresas.id`; `asignado_por uuid NULL FK -> usuarios.id`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** usuario, rol, empresa opcional y usuario que asigna.
- **Restricciones:** rol empresarial requiere `empresa_id` igual a `roles.empresa_id` y membresía activa; rol de plataforma requiere `empresa_id IS NULL`. Unicidad de `(usuario_id, rol_id, empresa_id)` considerando el valor nulo. Aplicar con FKs compuestas donde sea posible y trigger para verificar membresía activa y coherencia de ámbito.
- **Índices:** índice único por `(usuario_id, rol_id, empresa_id)` con tratamiento explícito de nulos; índice `(empresa_id, usuario_id)`; índice `(rol_id, usuario_id)`.

### Operación de transporte

#### `acuerdos_transporte`

Vínculo contractual/operativo entre una empresa cliente y una empresa transportista. Una cliente puede mantener varios acuerdos simultáneos con distintas transportistas.

- **Columnas:** `id uuid PK`; `empresa_cliente_id uuid NOT NULL FK -> empresas.id`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `referencia text`; `estado text NOT NULL`; `vigente_desde date`; `vigente_hasta date`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** ambas empresas apuntan a `empresas.id`.
- **Restricciones:** `UNIQUE (id, empresa_transportista_id, empresa_cliente_id)` habilita FKs compuestas; evitar más de un acuerdo vigente para la misma pareja con índice único parcial; las empresas deben ser distintas; la primera debe tener capacidad `cliente` y la segunda capacidad `transportista` (integridad mediante trigger); fecha final no anterior a la inicial. Una empresa cliente puede tener varios acuerdos vigentes, uno por transportista.
- **Índices:** `(empresa_cliente_id, estado)`; `(empresa_transportista_id, estado)`; índice por periodo de vigencia. La unicidad de `referencia` por empresa se decidirá según las reglas comerciales.

#### `conductores`

Identidad global de la persona que puede conducir para una o más empresas transportistas. La relación contractual/operativa con cada transportista vive en `conductor_transportista`.

- **Columnas:** `id uuid PK`; `usuario_id uuid NULL FK -> usuarios.id`; `nombres text NOT NULL`; `apellidos text NOT NULL`; `documento_tipo text NOT NULL`; `documento_numero text NOT NULL`; `telefono text`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `usuario_id -> usuarios.id`.
- **Restricciones:** unicidad global `(documento_tipo, documento_numero)`; unicidad `(id, usuario_id)` para enlazar la identidad del conductor con su usuario.
- **Índices:** único por `(documento_tipo, documento_numero)`; índice por `usuario_id`.

#### `conductor_transportista`

Relación de un conductor con una empresa transportista concreta, con sus datos laborales/licencia y estado en esa empresa. Un conductor puede tener relaciones activas con varias transportistas.

- **Columnas:** `id uuid PK`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `conductor_id uuid NOT NULL FK -> conductores.id`; `licencia_numero text`; `licencia_vencimiento date`; `estado text NOT NULL`; `vigente_desde date`; `vigente_hasta date`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `empresa_transportista_id -> empresas.id`; `conductor_id -> conductores.id`.
- **Restricciones:** `UNIQUE (empresa_transportista_id, conductor_id)` y `UNIQUE (id, empresa_transportista_id, conductor_id)`; la empresa debe tener capacidad transportista, comprobada con trigger; vigencias y estado coherentes.
- **Índices:** `(empresa_transportista_id, estado)`; `(conductor_id, estado)`; `(empresa_transportista_id, conductor_id)`.

#### `vehiculos`

Vehículos disponibles para prestar servicios bajo una empresa transportista.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `placa text NOT NULL`; `marca text`; `modelo text`; `anio smallint`; `capacidad smallint NOT NULL`; `estado text NOT NULL`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `empresa_id -> empresas.id`.
- **Restricciones:** `UNIQUE (empresa_id, placa)` y `UNIQUE (id, empresa_id)` para FKs compuestas; capacidad mayor que cero; año dentro de un rango razonable; `empresa_id` debe tener capacidad transportista, comprobada mediante trigger.
- **Índices:** único `(empresa_id, placa)`; `(empresa_id, estado)`.

#### `empleados`

Personas administradas por una empresa cliente y elegibles para ser pasajeras. Cada empleado mantiene un identificador y QR propio; las credenciales QR y sus renovaciones se conservan en `empleado_qr`.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `usuario_id uuid NULL FK -> usuarios.id`; `codigo_empleado text`; `nombres text NOT NULL`; `apellidos text NOT NULL`; `documento_tipo text`; `documento_numero text`; `telefono text`; `estado text NOT NULL`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `empresa_id -> empresas.id`; `usuario_id -> usuarios.id`.
- **Restricciones:** `UNIQUE (id, empresa_id)` para FKs compuestas; `empresa_id` debe tener capacidad cliente, comprobada mediante trigger; unicidad de `codigo_empleado` dentro de empresa cuando no sea nulo; unicidad del documento dentro de empresa cuando esté informado; estado controlado.
- **Índices:** `(empresa_id, estado)`; índices únicos parciales por `(empresa_id, codigo_empleado)` y `(empresa_id, documento_tipo, documento_numero)` para valores presentes; índice por `usuario_id`.

#### `empleado_qr`

Historial de QR emitidos a un empleado. Puede haber varios registros históricos, pero solo uno vigente por empleado.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `empleado_id uuid NOT NULL FK -> empleados.id`; `token_hash text NOT NULL`; `emitido_en timestamptz NOT NULL`; `revocado_en timestamptz`; `motivo_revocacion text`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** `(empleado_id, empresa_id) -> empleados(id, empresa_id)` mediante clave única compuesta en `empleados`; trigger impide cambiar `empresa_id` para dejar inconsistente el QR histórico.
- **Restricciones:** el QR contiene un token opaco, aleatorio y estático hasta su revocación/renovación; no codifica datos personales. `UNIQUE (token_hash)`; índice único parcial `(empleado_id) WHERE revocado_en IS NULL` garantiza un único QR activo; almacenar solo hash del token y conservar historial.
- **Índices:** único por `token_hash`; `(empresa_id, empleado_id, emitido_en DESC)`; único parcial para QR activo.

#### `rutas`

Recorrido fijo administrado por la empresa transportista; mantiene paradas ordenadas y puede tener varios horarios habituales.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `nombre text NOT NULL`; `descripcion text`; `estado text NOT NULL`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `empresa_id -> empresas.id`.
- **Restricciones:** `UNIQUE (id, empresa_id)` para FKs compuestas; `empresa_id` debe tener capacidad transportista; nombre único por empresa; estado controlado.
- **Índices:** único `(empresa_id, nombre)`; `(empresa_id, estado)`.

#### `horarios_ruta`

Horas habituales recurrentes de una ruta fija, diferenciadas por día de la semana y vigencia.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `ruta_id uuid NOT NULL FK -> rutas.id`; `dia_semana smallint NOT NULL`; `hora_salida time NOT NULL`; `hora_llegada_estimada time`; `vigente_desde date`; `vigente_hasta date`; `estado text NOT NULL`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `(ruta_id, empresa_id)` debe referir a una ruta de la misma transportista.
- **Restricciones:** `UNIQUE (id, empresa_id)`; `dia_semana BETWEEN 1 AND 7`; fin de vigencia no anterior a inicio; estado controlado. Puede haber más de un horario para una ruta/día, por lo que la clave única exacta depende de cómo se identifiquen turnos repetidos.
- **Índices:** `(empresa_id, ruta_id, dia_semana, estado)`; `(ruta_id, vigente_desde, vigente_hasta)`.

#### `paradas`

Parada con orden y datos geográficos dentro de una ruta. Se conserva como componente de la ruta; los cambios históricos de recorrido requieren definir versionado.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `ruta_id uuid NOT NULL FK -> rutas.id`; `orden smallint NOT NULL`; `nombre text NOT NULL`; `direccion text`; `latitud numeric(9,6)`; `longitud numeric(9,6)`; `hora_referencia time`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `(ruta_id, empresa_id) -> rutas(id, empresa_id)` mediante clave única compuesta en `rutas`.
- **Restricciones:** `UNIQUE (ruta_id, orden)`; orden mayor que cero; latitud entre -90 y 90 y longitud entre -180 y 180; ambas coordenadas nulas o ambas presentes.
- **Índices:** único `(ruta_id, orden)`; `(empresa_id, ruta_id)`.

#### `servicios`

Servicio planificado entre una empresa cliente y una transportista con acuerdo vigente obligatorio. Puede usar una ruta fija/horario habitual, ser hora extraordinaria, no planificado o un traslado especial a otra ciudad. `estado` representa su ciclo administrativo; `estado_ejecucion` representa lo ocurrido durante el viaje.

- **Columnas:** `id uuid PK`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `empresa_cliente_id uuid NOT NULL FK -> empresas.id`; `acuerdo_id uuid NOT NULL FK -> acuerdos_transporte.id`; `ruta_id uuid NULL FK -> rutas.id`; `horario_ruta_id uuid NULL FK -> horarios_ruta.id`; `codigo text`; `tipo text NOT NULL`; `fecha_servicio date NOT NULL`; `hora_salida timestamptz NOT NULL`; `hora_llegada_estimada timestamptz`; `salida_real_en timestamptz`; `llegada_real_en timestamptz`; `origen_nombre text`; `origen_latitud numeric(9,6)`; `origen_longitud numeric(9,6)`; `destino_nombre text`; `destino_latitud numeric(9,6)`; `destino_longitud numeric(9,6)`; `estado text NOT NULL`; `estado_ejecucion text NOT NULL`; `creado_por uuid NULL FK -> usuarios.id`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `UNIQUE (id, empresa_transportista_id)`; `UNIQUE (id, empresa_transportista_id, empresa_cliente_id)`; `UNIQUE (id, empresa_transportista_id, empresa_cliente_id, acuerdo_id)` para referencias compuestas; `(ruta_id, empresa_transportista_id) -> rutas(id, empresa_id)`; `(horario_ruta_id, empresa_transportista_id) -> horarios_ruta(id, empresa_id)`; `(acuerdo_id, empresa_transportista_id, empresa_cliente_id) -> acuerdos_transporte(id, empresa_transportista_id, empresa_cliente_id)`.
- **Restricciones:** el acuerdo debe estar vigente para la fecha del servicio y enlazar exactamente a la empresa cliente y transportista del servicio; un trigger rechaza la inserción/modificación si no cumple esta condición. `tipo IN ('habitual', 'hora_extra', 'no_planificado', 'traslado_especial')`; los servicios no planificados/traslados especiales pueden omitir ruta, pero no el acuerdo; exigir origen/destino explícitos cuando no haya ruta; coordenadas dentro de rango; hora estimada no anterior a salida; `estado` controla planificación/asignación/cancelación; `estado_ejecucion IN ('pendiente', 'salida_registrada', 'en_curso', 'llegada_registrada', 'completado', 'interrumpido')`; llegada real no anterior a salida real. Un trigger valida transiciones permitidas y actualiza tiempos reales. La variación de pasajeros se representa en `pasajeros_servicio`.
- **Índices:** `(empresa_transportista_id, fecha_servicio, estado)`; `(empresa_cliente_id, fecha_servicio, estado)`; `(acuerdo_id, fecha_servicio)`; `(ruta_id, fecha_servicio)`; índice único `(empresa_transportista_id, codigo)` si se usa código.

#### `asignaciones`

Propuesta de asignación de conductor y vehículo. La aceptación o el rechazo del conductor queda en el estado de la asignación y cada cambio, incluida una reasignación rápida, conserva eventos históricos.

- **Columnas:** `id uuid PK`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `servicio_id uuid NOT NULL FK -> servicios.id`; `conductor_transportista_id uuid NOT NULL FK -> conductor_transportista.id`; `conductor_id uuid NOT NULL FK -> conductores.id`; `vehiculo_id uuid NOT NULL FK -> vehiculos.id`; `estado text NOT NULL`; `propuesta_en timestamptz NOT NULL`; `respondida_en timestamptz`; `respuesta_motivo text`; `asignado_desde timestamptz`; `asignado_hasta timestamptz`; `asignado_por uuid NULL FK -> usuarios.id`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `(servicio_id, empresa_transportista_id) -> servicios(id, empresa_transportista_id)`; `(conductor_transportista_id, empresa_transportista_id, conductor_id) -> conductor_transportista(id, empresa_transportista_id, conductor_id)`; `(vehiculo_id, empresa_transportista_id) -> vehiculos(id, empresa_id)`.
- **Restricciones:** `UNIQUE (id, empresa_transportista_id)` para referencias compuestas; `conductor_id` debe coincidir con la identidad de `conductor_transportista_id`, mediante FK compuesta; `estado IN ('pendiente', 'aceptada', 'rechazada', 'cancelada', 'reemplazada')`; respuesta obligatoria para aceptar/rechazar; rechazo con motivo; fin no anterior al inicio; una sola asignación aceptada/activa por servicio; solapamientos de conductor/vehículo se impiden con restricciones de exclusión o triggers transaccionales. Un trigger ante transición a `rechazada` crea una incidencia `tipo='rechazo'` para el servicio y una notificación al coordinador. Una reasignación crea nueva fila y no sobrescribe la asignación previa.
- **Índices:** índice parcial para una asignación vigente por servicio (estados pendiente/aceptada); `(empresa_transportista_id, conductor_id, asignado_desde)`; `(empresa_transportista_id, vehiculo_id, asignado_desde)`; `(servicio_id, propuesta_en DESC)`.

#### `eventos_asignacion`

Historial append-only de propuestas, respuestas, cambios y reasignaciones, incluyendo quién actuó y cuándo.

- **Columnas:** `id uuid PK`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `asignacion_id uuid NOT NULL FK -> asignaciones.id`; `actor_usuario_id uuid NULL FK -> usuarios.id`; `tipo text NOT NULL`; `motivo text`; `datos_anteriores jsonb`; `datos_nuevos jsonb`; `ocurrido_en timestamptz NOT NULL`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** `(asignacion_id, empresa_transportista_id) -> asignaciones(id, empresa_transportista_id)` y actor si existe.
- **Restricciones y permisos DB:** `tipo IN ('propuesta', 'aceptacion', 'rechazo', 'cancelacion', 'reasignacion', 'modificacion')`; el rol de aplicación recibe únicamente `INSERT` y `SELECT`, sin `UPDATE`, `DELETE`, `TRUNCATE` ni permisos de alteración. RLS limita `SELECT` al actor y a usuarios autorizados de la empresa transportista; el backend puede insertar solo tras validar la asignación y el permiso. El trigger de rechazo registra la incidencia relacionada.
- **Índices:** `(empresa_transportista_id, asignacion_id, ocurrido_en)`; `(actor_usuario_id, ocurrido_en DESC)`.

#### `pasajeros_servicio`

Relación de empleados habilitados para un servicio. El QR pertenece al empleado y no se emite un QR distinto por servicio.

- **Columnas:** `id uuid PK`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `empresa_cliente_id uuid NOT NULL FK -> empresas.id`; `acuerdo_id uuid NOT NULL FK -> acuerdos_transporte.id`; `servicio_id uuid NOT NULL FK -> servicios.id`; `empleado_id uuid NOT NULL FK -> empleados.id`; `parada_subida_id uuid NULL FK -> paradas.id`; `parada_bajada_id uuid NULL FK -> paradas.id`; `estado text NOT NULL`; `estado_viaje text NOT NULL DEFAULT 'no_abordado'`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `(servicio_id, empresa_transportista_id, empresa_cliente_id, acuerdo_id) -> servicios(id, empresa_transportista_id, empresa_cliente_id, acuerdo_id)`; `(acuerdo_id, empresa_transportista_id, empresa_cliente_id) -> acuerdos_transporte(id, empresa_transportista_id, empresa_cliente_id)`; `(empleado_id, empresa_cliente_id) -> empleados(id, empresa_id)`; paradas, si se informan, deben pertenecer a la ruta del servicio mediante claves compuestas.
- **Restricciones:** `UNIQUE (empresa_cliente_id, servicio_id, empleado_id)` impide duplicar al empleado en el mismo servicio/cliente; `estado_viaje IN ('no_abordado', 'abordado', 'descendido')`; las inscripciones quedan ligadas al mismo acuerdo, cliente, transportista y servicio. Escanear el QR no implica por sí solo que el empleado esté incluido en el servicio. Los reportes de pasajeros cuentan empleados distintos (`COUNT(DISTINCT empleado_id)`), no validaciones ni abordajes.
- **Índices:** único `(empresa_cliente_id, servicio_id, empleado_id)`; `(empresa_transportista_id, servicio_id, estado)`; `(empresa_cliente_id, servicio_id)`; `(empleado_id, servicio_id)`.

#### `validaciones_qr`

Registro inmutable de cada intento de lectura, incluso cuando el empleado no está inscrito o su QR fue revocado. Los rechazos también se conservan para diagnóstico y auditoría.

- **Columnas:** `id uuid PK`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `empresa_cliente_id uuid NOT NULL FK -> empresas.id`; `servicio_id uuid NOT NULL FK -> servicios.id`; `pasajero_servicio_id uuid NULL`; `empleado_id uuid NOT NULL FK -> empleados.id`; `empleado_qr_id uuid NULL FK -> empleado_qr.id`; `tipo text NOT NULL`; `resultado text NOT NULL`; `motivo text`; `idempotency_key uuid NOT NULL`; `dispositivo_id uuid NOT NULL FK -> dispositivos.id`; `conductor_id uuid NULL FK -> conductores.id`; `conductor_transportista_id uuid NULL FK -> conductor_transportista.id`; `validado_por uuid NULL FK -> usuarios.id`; `ocurrido_en timestamptz NOT NULL`; `recibido_en timestamptz NOT NULL`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** `(servicio_id, empresa_transportista_id, empresa_cliente_id) -> servicios(id, empresa_transportista_id, empresa_cliente_id)`; `(pasajero_servicio_id, empresa_transportista_id, empresa_cliente_id, servicio_id, empleado_id)` referencia la inscripción correspondiente; `(empleado_id, empresa_cliente_id) -> empleados(id, empresa_id)`; QR, dispositivo y actor si existen. `pasajero_servicio_id` nullable permite registrar intentos no inscritos y `empleado_qr_id` referencia también credenciales revocadas.
- **Restricciones y permisos DB:** `UNIQUE (empresa_transportista_id, idempotency_key)` es el anti-duplicado para reintentos del mismo evento; no imponer unicidad por empleado y tipo. `tipo IN ('abordaje', 'descenso')`; `resultado IN ('validado', 'duplicado', 'no_inscrito', 'qr_revocado', 'servicio_no_valido', 'rechazado', 'pendiente_confirmacion')`. Un trigger transaccional aplica secuencia: abordaje solo desde `no_abordado` o `descendido`, y descenso solo desde `abordado`; permite reabordaje después del descenso y actualiza `pasajeros_servicio.estado_viaje`. Las validaciones offline se insertan como `pendiente_confirmacion`; al sincronizar, el trigger las confirma, rechaza o marca conflicto según secuencia vigente. El rol de aplicación recibe únicamente `INSERT` y `SELECT`, sin `UPDATE`, `DELETE`, `TRUNCATE` ni permisos de alteración; RLS limita acceso por acuerdo, empresa y rol.
- **Índices:** único `(empresa_transportista_id, idempotency_key)`; `(empresa_transportista_id, servicio_id, ocurrido_en)`; `(empresa_cliente_id, empleado_id, servicio_id, ocurrido_en)`; índice para consultas por resultado/confirmación pendiente.

#### `posiciones_gps`

Trazas de ubicación recibidas desde un dispositivo durante una asignación. Los tiempos del evento y de recepción permiten calcular antigüedad y distinguir posiciones sincronizadas con retraso de la ubicación actual. Una posición antigua nunca se presenta como actual.

- **Columnas:** `(id uuid, ocurrido_en timestamptz) PK compuesta`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `asignacion_id uuid NOT NULL`; `latitud numeric(9,6) NOT NULL`; `longitud numeric(9,6) NOT NULL`; `precision_metros numeric(8,2)`; `velocidad_mps numeric(8,2)`; `rumbo_grados numeric(6,2)`; `ocurrido_en timestamptz NOT NULL`; `recibido_en timestamptz NOT NULL`; `dispositivo_id uuid NOT NULL FK -> dispositivos.id`; `id_cliente uuid NOT NULL`; `estado_sincronizacion text NOT NULL`.
- **Claves foráneas:** `(asignacion_id, empresa_transportista_id) -> asignaciones(id, empresa_transportista_id)`.
- **Restricciones:** rangos válidos de coordenadas, precisión y rumbo; la clave de idempotencia del cliente se deduplica por `(empresa_transportista_id, dispositivo_id, id_cliente, ocurrido_en)` porque PostgreSQL exige que las claves únicas de una tabla particionada incluyan la clave de partición. `estado_sincronizacion IN ('pendiente', 'sincronizada', 'conflicto')`. La antigüedad se calcula con `ocurrido_en`; el cliente almacena localmente y carga después, preservando tiempos de evento y recepción.
- **Particionado e índices:** particionar por rango mensual de `ocurrido_en`; crear particiones mensuales con anticipación y una política de retención aprobada. Índices locales `(empresa_transportista_id, asignacion_id, ocurrido_en DESC)` y `(empresa_transportista_id, ocurrido_en DESC)`. La PK y cualquier restricción única incluyen `ocurrido_en`.

#### `ultima_posicion`

Proyección de la ubicación más reciente recibida por asignación para mostrar el seguimiento actual y su frescura sin escanear todo el histórico.

- **Columnas:** `asignacion_id uuid PK`; `empresa_transportista_id uuid NOT NULL FK -> empresas.id`; `posicion_id uuid NOT NULL`; `posicion_ocurrido_en timestamptz NOT NULL`; `actualizada_en timestamptz NOT NULL`.
- **Claves foráneas:** `(asignacion_id, empresa_transportista_id) -> asignaciones(id, empresa_transportista_id)`; `(posicion_id, posicion_ocurrido_en) -> posiciones_gps(id, ocurrido_en)`.
- **Restricciones:** reemplazar la proyección solo cuando la nueva posición tenga un `ocurrido_en` posterior, mediante trigger transaccional; la interfaz marca como antigua según umbral configurado y nunca la presenta como actual si supera dicho umbral.
- **Índices:** `(empresa_transportista_id, posicion_ocurrido_en DESC)`; `(posicion_ocurrido_en DESC)`.

#### `incidencias`

Incidencias tipificadas vinculadas a un servicio/asignación, filtrables por empresa, conductor, vehículo, ruta, fecha, servicio y tipo.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `servicio_id uuid NULL FK -> servicios.id`; `asignacion_id uuid NULL FK -> asignaciones.id`; `reportada_por uuid NULL FK -> usuarios.id`; `tipo text NOT NULL`; `severidad text NOT NULL`; `descripcion text NOT NULL`; `estado text NOT NULL`; `responsable_id uuid NULL FK -> usuarios.id`; `ocurrido_en timestamptz NOT NULL`; `resuelta_en timestamptz`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** referencias opcionales deben corresponder al mismo tenant.
- **Restricciones:** `tipo IN ('rechazo', 'retraso', 'accidente', 'problema_pasajero', 'cambio_ruta', 'fallo_operativo', 'observacion')`; debe haber servicio o asignación vinculada, salvo incidencia general autorizada; severidad y estado controlados; resolución no anterior al reporte. Conductor, vehículo y ruta se obtienen de la asignación/servicio para mantener integridad, sin duplicar identificadores.
- **Índices:** `(empresa_id, estado, severidad)`; `(empresa_id, tipo, ocurrido_en DESC)`; `(servicio_id, ocurrido_en DESC)`; índice parcial por `responsable_id` para pendientes; índices adecuados para filtros/reportes por asignación y ruta.

### Comunicación, sincronización y control

#### `dispositivos`

Dispositivos autorizados para la app de conductores y la sincronización. El almacenamiento de operaciones offline reside en el dispositivo y no se sustituye con esta tabla.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `usuario_id uuid NOT NULL FK -> usuarios.id`; `identificador_instalacion text NOT NULL`; `plataforma text NOT NULL`; `estado text NOT NULL`; `ultimo_contacto_en timestamptz`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `(usuario_id, empresa_id)` debe corresponder a una membresía del usuario.
- **Restricciones:** `UNIQUE (empresa_id, identificador_instalacion)`; plataforma controlada (`android`, `web`); estado activo o revocado; no almacenar tokens de sesión en claro. Trigger invalida sesiones asociadas al revocar el dispositivo si esta es la política adoptada.
- **Índices:** `(empresa_id, usuario_id, estado)`; `(empresa_id, ultimo_contacto_en DESC)`.

#### `notificaciones`

Notificación destinada a uno o más usuarios. Este diseño inicial modela una fila por destinatario para consultar estado individual.

- **Columnas:** `id uuid PK`; `empresa_id uuid NULL FK -> empresas.id`; `usuario_id uuid NOT NULL FK -> usuarios.id`; `tipo text NOT NULL`; `titulo text NOT NULL`; `contenido text NOT NULL`; `canal text NOT NULL`; `estado text NOT NULL`; `referencia_tipo text`; `referencia_id uuid`; `programada_para timestamptz`; `enviada_en timestamptz`; `leida_en timestamptz`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** empresa opcional (nulo para comunicaciones globales de plataforma); usuario destinatario.
- **Restricciones:** canal y estado controlados; si se trata de una notificación empresarial, el destinatario debe tener membresía pertinente.
- **Índices:** `(usuario_id, estado, created_at DESC)`; `(empresa_id, created_at DESC)`; índice parcial por `(estado, programada_para)` para envíos pendientes.

#### `eventos_sincronizacion`

Cola/bitácora de operaciones del cliente, incluyendo registros offline, su clave idempotente, estado de procesamiento y resultado.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `usuario_id uuid NULL FK -> usuarios.id`; `dispositivo_id uuid NOT NULL FK -> dispositivos.id`; `id_cliente uuid NOT NULL`; `entidad text NOT NULL`; `operacion text NOT NULL`; `ocurrido_en timestamptz NOT NULL`; `recibido_en timestamptz NOT NULL`; `estado text NOT NULL`; `payload jsonb NOT NULL`; `resultado jsonb`; `error_codigo text`; `procesado_en timestamptz`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** empresa; usuario opcional.
- **Restricciones:** `UNIQUE (empresa_id, dispositivo_id, id_cliente)`; operación limitada a crear/actualizar/eliminar según contratos API; estado limitado a pendiente/procesando/aplicado/rechazado; aplicar payload mediante validación de esquema y autorización de servidor.
- **Índices:** único `(empresa_id, dispositivo_id, id_cliente)`; `(empresa_id, estado, recibido_en)`; `(empresa_id, entidad, id_cliente)`.

#### `solicitudes_web`

Solicitudes de demo y mensajes de contacto recibidos por el sitio comercial y guardados en el backend real.

- **Columnas:** `id uuid PK`; `tipo text NOT NULL`; `nombre text NOT NULL`; `empresa text`; `email text NOT NULL`; `telefono text`; `mensaje text`; `estado text NOT NULL`; `recibida_en timestamptz NOT NULL`; `gestionada_por uuid NULL FK -> usuarios.id`; `gestionada_en timestamptz`; `created_at timestamptz NOT NULL`.
- **Claves foráneas:** usuario responsable opcional.
- **Restricciones:** `tipo IN ('demo', 'contacto')`; estados controlados; validar entradas y limitar solicitudes en backend; no almacenar más datos personales de los necesarios.
- **Índices:** `(tipo, estado, recibida_en DESC)`; `(email, recibida_en DESC)`.

#### `auditoria`

Registro append-only de acciones sensibles y cambios relevantes, incluyendo accesos y operaciones de plataforma, autenticación/autorización, exportaciones y cambios en empresas, roles, asignaciones, QR, incidencias y suscripciones.

- **Columnas:** `id uuid PK`; `empresa_id uuid NULL FK -> empresas.id`; `actor_usuario_id uuid NULL FK -> usuarios.id`; `actor_tipo text NOT NULL`; `accion text NOT NULL`; `entidad text NOT NULL`; `entidad_id uuid`; `ocurrido_en timestamptz NOT NULL`; `ip inet`; `dispositivo_id uuid NULL FK -> dispositivos.id`; `correlation_id uuid`; `antes jsonb`; `despues jsonb`; `metadatos jsonb`.
- **Claves foráneas:** empresa y usuario actor opcionales para eventos de plataforma o sistema.
- **Restricciones y permisos DB:** tabla append-only. El rol de aplicación recibe únicamente `INSERT` y `SELECT`; no recibe `UPDATE`, `DELETE`, `TRUNCATE` ni permisos de alteración. RLS restringe `SELECT` al ámbito autorizado; escrituras se generan en transacciones del backend o triggers de auditoría. Evitar guardar secretos, hashes de credenciales o datos personales innecesarios en JSON.
- **Índices:** `(empresa_id, ocurrido_en DESC)`; `(actor_usuario_id, ocurrido_en DESC)`; `(entidad, entidad_id, ocurrido_en DESC)`; `(correlation_id)`.

### Planes y suscripciones

#### `planes`

Catálogo SaaS administrado en ámbito de plataforma y fuente configurable de planes y precios publicados por el sitio comercial.

- **Columnas:** `id uuid PK`; `codigo text NOT NULL`; `nombre text NOT NULL`; `descripcion text`; `precio numeric(12,2)`; `moneda char(3)`; `periodo text NOT NULL`; `limites jsonb NOT NULL DEFAULT '{}'`; `caracteristicas jsonb NOT NULL DEFAULT '{}'`; `visible_publicamente boolean NOT NULL DEFAULT false`; `orden_publicacion integer`; `estado text NOT NULL`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** ninguna.
- **Restricciones:** `UNIQUE (codigo)`; precio no negativo si está presente; periodo y estado controlados.
- **Índices:** único por `codigo`; `(estado, periodo)`.

#### `suscripciones`

Contratación SaaS de un plan por una empresa **transportista** (modelo B2B principal: quien paga es la transportista que gestiona su operación con la plataforma). El estado local controla el acceso y se reconcilia con el proveedor de pago si se integra uno. En el futuro una empresa cliente podría contratar módulos o una suscripción propia; no se implementa ahora y no habrá doble facturación ni cobros automáticos hasta definir las condiciones comerciales: la tabla solo guarda el estado.

- **Columnas:** `id uuid PK`; `empresa_id uuid NOT NULL FK -> empresas.id`; `plan_id uuid NOT NULL FK -> planes.id`; `estado text NOT NULL`; `inicia_en timestamptz NOT NULL`; `termina_en timestamptz`; `prueba_hasta timestamptz`; `precio_acordado numeric(12,2)`; `moneda char(3)`; `periodo text`; `referencia_proveedor text`; `created_at timestamptz NOT NULL`; `updated_at timestamptz NOT NULL`.
- **Claves foráneas:** `empresa_id -> empresas.id` (transportista); `plan_id -> planes.id`. Un trigger exige que `empresa_id` tenga capacidad `transportista`.
- **Restricciones:** estados controlados (prueba, activa, impaga, suspendida, cancelada, vencida); periodos válidos; conservar precio y moneda contratados aunque cambie el catálogo; el proveedor de pago no debe ser fuente única de verdad sin reconciliación.
- **Índices:** `(empresa_id, estado)`; `(empresa_id, inicia_en DESC)`; índice único parcial para una sola suscripción activa por empresa si se confirma que no hay contratos paralelos.

## Estrategia multiempresa y permisos

### Propiedad y separación

- `empresas` es el registro de organizaciones. `empresa_capacidades` permite que una organización actúe como cliente, transportista o ambas.
- Las tablas operativas tienen un ámbito propietario para el aislamiento RLS. La empresa transportista es dueña de sus rutas, vehículos, conductores y servicios.
- El servicio registra explícitamente `empresa_transportista_id` y `empresa_cliente_id`, y referencia un acuerdo que conecta exactamente a ambas cuando corresponda. Un empleado pertenece al cliente; el pasajero enlaza al empleado con el servicio prestado por la transportista.
- Los contratos entre empresas no convierten a una en propietaria de los datos de la otra. Acceso del cliente al servicio, pasajeros y seguimiento se otorga mediante políticas y permisos explícitos, limitados al acuerdo/servicio correspondiente.
- Las identidades `usuarios` son globales; `membresias` y `usuario_roles` conceden contexto de empresa. Ningún rol empresarial debe otorgar permisos de plataforma.
- El `supervisor_empresa_cliente` solo accede a los datos autorizados de su propia empresa cliente; no puede consultar otras empresas ni modificar asignaciones salvo permiso explícito. El `coordinador_transporte` queda limitado a su empresa transportista. El `conductor` solo accede a servicios que le hayan sido asignados. El `administrador_general` opera en ámbito plataforma. La aplicación valida estos permisos en el backend, además de aplicar RLS.

### Row Level Security (RLS)

- Habilitar y forzar RLS en cada tabla con datos de tenant. En `servicios`, permitir `SELECT` si el contexto autenticado corresponde a `empresa_transportista_id` con rol `coordinador_transporte`, o a `empresa_cliente_id` con rol `supervisor_empresa_cliente` y existe un `acuerdo_transporte` vigente que vincula esa pareja. La política nunca habilita acceso a otra empresa cliente.
- El conductor puede leer únicamente servicios enlazados a sus asignaciones, mediante `EXISTS` que une `asignaciones.conductor_id` con `conductores.id` y verifica `conductores.usuario_id = usuario autenticado`; asignación y servicio deben pertenecer a la misma `empresa_transportista_id`. Solo puede responder a su asignación; no editar pasajeros, ruta ni el resto del servicio.
- Para `asignaciones`, `pasajeros_servicio`, `eventos_asignacion`, `validaciones_qr`, `posiciones_gps` y `ultima_posicion`, las políticas consultan el servicio padre y aplican el mismo ámbito por rol: transportista propietaria, cliente por acuerdo vigente, o conductor ligado a la asignación/servicio. Los IDs de empresa nunca se toman como autoridad por venir en el payload.
- Establecer el contexto de usuario, rol y empresa por transacción en el servidor, después de autenticar y comprobar membresía; limpiar el contexto al terminar la transacción para evitar filtraciones por reutilización de conexiones.
- `empresas`, `usuarios` y catálogos globales tienen políticas específicas: usuarios ven su propia identidad; empresas se consultan por membresía; permisos/planes pueden tener lectura global según el producto. Operaciones de plataforma deben estar separadas y auditadas.
- El rol de conexión de la aplicación no debe ser superusuario, dueño de tablas ni tener `BYPASSRLS`. El rol propietario de migraciones debe estar separado del rol de ejecución.
- Integridad de pertenencia y ámbitos se fuerza con claves foráneas compuestas, restricciones `CHECK` y triggers para reglas entre filas, transiciones y efectos colaterales; no se deja como comprobación exclusiva de la capa de servicio. RLS no sustituye las restricciones ni la autorización del backend.

### Plataforma

El acceso de plataforma se representa con roles de `ambito = 'plataforma'` y permisos del mismo ámbito; su asignación en `usuario_roles` no tiene `empresa_id`. Estos permisos son distintos de los roles de empresa y deben ser limitados, auditados y asignados solo al personal autorizado. Las tablas globales como `planes` y operaciones administrativas se habilitan mediante políticas explícitas, no por omitir silenciosamente la seguridad RLS.

### Permisos de base de datos para tablas inmutables

- En `auditoria`, `eventos_asignacion` y `validaciones_qr`, el rol de aplicación recibe únicamente `INSERT` y `SELECT`; se revocan `UPDATE`, `DELETE` y `TRUNCATE`. Las políticas RLS filtran `SELECT` por empresa, acuerdo vigente y rol; el backend solo inserta tras autorización.
- El trigger de auditoría y el trigger de rechazo pueden insertar eventos/incidencias dentro de sus transacciones. No se concede al rol de aplicación permiso general de actualización o borrado sobre estas tablas. Los roles de migración/esquema son independientes del rol runtime.

## QR, duplicados y operación offline

### Credenciales y validaciones QR

1. Emitir un QR único por empleado y guardar solo su hash en `empleado_qr`, nunca el token en claro. Puede presentarse impreso o en pantalla. El mismo QR identifica al empleado entre servicios, pero no autoriza el viaje sin inscripción.
2. `UNIQUE (token_hash)` impide repetir códigos QR; un índice único parcial garantiza un único QR activo por empleado. `UNIQUE (empresa_cliente_id, servicio_id, empleado_id)` evita duplicar al empleado inscrito. La validación comprueba QR, inscripción, servicio y empresa.
3. Cada escaneo genera `idempotency_key` UUID en el dispositivo. La restricción `UNIQUE (empresa_transportista_id, idempotency_key)` hace que reintentar la misma petición no cree una segunda validación; el servidor devuelve el resultado original si la clave ya fue procesada.
4. Una restricción única parcial para validaciones aceptadas `(empresa_cliente_id, servicio_id, empleado_id, tipo)` impide que dos dispositivos acepten concurrentemente la misma acción de abordaje/descenso cuando dicha acción sea de una sola ocurrencia. Los intentos rechazados se guardan y no consumen esa unicidad.
5. Comprobar que la credencial pertenece al empleado, está vigente/no revocada, existe inscripción, el servicio permite validar y quien escanea tiene autorización. El historial de QR permite revocar o sustituir una credencial conservando auditoría.

### Sincronización offline

- Generar UUID en el cliente para cada entidad/evento creado offline y mantener el mismo UUID en todos los reintentos. Esto permite que el cliente reconozca el mismo objeto antes y después de sincronizar.
- Cada operación de sincronización incluye `dispositivo_id`, `id_cliente`, `empresa_id`, `entidad`, `operacion`, marca temporal del cliente, clave idempotente y versión/esquema del payload. La clave única `(empresa_id, dispositivo_id, id_cliente)` detecta reenvíos.
- Procesar eventos de forma transaccional: reservar/procesar la clave idempotente, validar identidad, membresía, permiso, referencias y reglas de negocio; aplicar la mutación; persistir respuesta y estado. Repetir un evento ya aplicado devuelve su resultado guardado, sin repetir efectos secundarios.
- Mantener separado el tiempo declarado por el dispositivo (`ocurrido_en`) y el tiempo de recepción confiable del servidor (`recibido_en`). No usar el reloj del cliente para autorizar, ordenar globalmente ni resolver conflictos por sí solo.
- Definir resolución de conflictos por entidad. En particular, no aceptar actualizaciones offline que cambien asignaciones, permisos, estados finales o datos sensibles sin revalidar el estado actual del servidor. Evitar la política genérica de “última escritura gana” sin versionado.
- Los UUID del cliente no permiten omitir autorización: el servidor valida tenant, usuario, referencias y transiciones permitidas. Eventos inválidos quedan `rechazados` con código estable; reintentar requiere corregir el dato o emitir un nuevo evento según el contrato API.
- La app conserva localmente operaciones GPS y otros datos admitidos mientras no haya conexión, y los carga después. `ocurrido_en` es la hora del dato y `recibido_en` la recepción del servidor. La antigüedad de la última posición se deriva de `ocurrido_en`; se expone conectividad y frescura, y nunca se muestra una posición antigua como actual.

## Diagrama

```mermaid
erDiagram
    EMPRESAS ||--o{ EMPRESA_CAPACIDADES : tiene
    EMPRESAS ||--o{ MEMBRESIAS : incorpora
    USUARIOS ||--o{ MEMBRESIAS : pertenece
    ROLES ||--o{ USUARIO_ROLES : asignado
    USUARIOS ||--o{ USUARIO_ROLES : recibe
    ROLES ||--o{ ROL_PERMISOS : agrupa
    PERMISOS ||--o{ ROL_PERMISOS : incluye

    EMPRESAS ||--o{ ACUERDOS_TRANSPORTE : cliente
    EMPRESAS ||--o{ ACUERDOS_TRANSPORTE : transportista
    EMPRESAS ||--o{ CONDUCTOR_TRANSPORTISTA : contrata
    CONDUCTORES ||--o{ CONDUCTOR_TRANSPORTISTA : trabaja_para
    EMPRESAS ||--o{ VEHICULOS : administra
    EMPRESAS ||--o{ EMPLEADOS : incorpora
    EMPRESAS ||--o{ RUTAS : define
    RUTAS ||--o{ PARADAS : contiene
    RUTAS ||--o{ HORARIOS_RUTA : programa

    ACUERDOS_TRANSPORTE ||--o{ SERVICIOS : habilita
    RUTAS ||--o{ SERVICIOS : utiliza
    EMPRESAS ||--o{ SERVICIOS : transportista
    EMPRESAS ||--o{ SERVICIOS : cliente
    SERVICIOS ||--o{ ASIGNACIONES : tiene
    ASIGNACIONES ||--o{ EVENTOS_ASIGNACION : historial
    CONDUCTOR_TRANSPORTISTA ||--o{ ASIGNACIONES : conduce
    VEHICULOS ||--o{ ASIGNACIONES : utiliza
    SERVICIOS ||--o{ PASAJEROS_SERVICIO : incluye
    EMPLEADOS ||--o{ PASAJEROS_SERVICIO : viaja
    EMPLEADOS ||--o{ EMPLEADO_QR : credenciales
    EMPLEADOS ||--o{ VALIDACIONES_QR : identifica
    PASAJEROS_SERVICIO ||--o{ VALIDACIONES_QR : valida
    ASIGNACIONES ||--o{ POSICIONES_GPS : registra
    ASIGNACIONES ||--o| ULTIMA_POSICION : ultima
    SERVICIOS ||--o{ INCIDENCIAS : genera
    ASIGNACIONES ||--o{ INCIDENCIAS : rechazo

    EMPRESAS ||--o{ EVENTOS_SINCRONIZACION : recibe
    EMPRESAS ||--o{ DISPOSITIVOS : autoriza
    USUARIOS ||--o{ DISPOSITIVOS : utiliza
    USUARIOS ||--o{ CREDENCIALES : autentica
    USUARIOS ||--o{ SESIONES : abre
    USUARIOS ||--o{ SOLICITUDES_WEB : gestiona
    EMPRESAS ||--o{ AUDITORIA : registra
    EMPRESAS ||--o{ NOTIFICACIONES : envia
    PLANES ||--o{ SUSCRIPCIONES : contratado
    EMPRESAS ||--o{ SUSCRIPCIONES : suscrita
```

## Decisiones tomadas

Estas decisiones funcionales se consideran confirmadas por el contexto maestro del proyecto; no se agregan decisiones de producto no presentes en ese documento.

- SaaS multiempresa con una base de datos y backend compartidos; empresas cliente aisladas y nuevos clientes incorporables sin desplegar otra aplicación.
- Roles mínimos: administrador general, supervisor de empresa cliente (solo su empresa), coordinador de transporte y conductor (solo sus servicios); permisos comprobados en backend.
- Rutas fijas con horarios habituales; servicios de hora extra, no planificados y traslados especiales; asignación de conductor/vehículo con aceptación o rechazo, alertas al coordinador, reasignación rápida e historial.
- Cada empleado tiene identificador y QR único; la validación comprueba empleado-servicio-empresa, detecta duplicados y admite QR impreso o en pantalla.
- La operación offline conserva localmente datos previamente sincronizados y operaciones pendientes, y resuelve conflictos al reconectar.
- GPS conserva última posición e histórico, sincroniza ubicaciones diferidas offline, muestra conectividad y antigüedad y nunca presenta posiciones antiguas como actuales.
- Incidencias mínimas: rechazo, retraso, accidente, problema con pasajero, cambio de ruta, fallo operativo y observación.
- Los reportes deben poder filtrarse por empresa, conductor, vehículo, ruta, fecha, servicio y tipo, y exportarse a Excel y PDF.
- Los datos y cuentas de demostración se identifican claramente como ficticios; no se presentan simulaciones como capacidades reales.
- Las empresas/cuentas y datos de demostración deben marcarse explícitamente con `es_demo` o un indicador equivalente.

## Decisiones abiertas para aprobación

1. **Tipos de empresa:** ¿una empresa puede ser cliente y transportista simultáneamente? La propuesta lo permite.
2. **Identificación legal:** ¿qué países y tipos de identificador fiscal deben admitirse, y su unicidad debe ser global o por país?
3. **Relación comercial:** ¿se requiere contrato formal, vigencias, tarifas y documentos, o basta con habilitar una relación operativa cliente-transportista?
4. **Propiedad/acceso:** ¿qué datos puede consultar cada cliente sobre servicios, vehículos, conductores, pasajeros, incidentes y ubicaciones? ¿El acceso termina al cerrar el servicio o acuerdo?
5. **Usuarios y autenticación:** ¿usuarios pueden pertenecer a varias empresas? ¿Cómo se autentican conductores y pasajeros (cuentas propias, PIN, enlace, SSO)? ¿Qué políticas de MFA y recuperación se requieren?
6. **Roles:** los cuatro roles mínimos y sus ámbitos están definidos en el contexto; ¿se permitirán roles personalizados además de esos mínimos? ¿Qué acciones específicas incluye cada permiso?
7. **Datos personales:** ¿qué identificadores de empleados/conductores son obligatorios? ¿Cuánto tiempo se conservan y quién puede verlos?
8. **Rutas y horarios:** ¿cómo se versionan cambios de ruta para servicios ya creados? ¿Qué zona horaria, días laborables y reglas de feriados aplican a los horarios habituales?
9. **Servicios:** quedan definidos habitual, hora extra, no planificado y traslado especial; ¿cuáles son los estados y transiciones permitidos y qué autorización permite crear servicios sin acuerdo vigente?
10. **Asignaciones:** ¿se permiten varios conductores/vehículos activos por servicio? ¿Qué plazos y reglas aplican para responder a una asignación rechazada?
11. **QR offline:** el QR por empleado y su historial están definidos; falta concretar cómo se resuelve el conflicto si dos dispositivos registran el mismo abordaje mientras están desconectados.
12. **GPS:** ¿frecuencia de captura, umbral de posición obsoleta, precisión mínima y retención? ¿Cómo se detecta ubicación falsificada y qué volumen se espera para particionar?
13. **Incidencias/notificaciones:** están definidos los tipos mínimos; ¿qué severidades, responsables, canales y escalamiento aplican? ¿Se conserva historial de cada cambio de estado?
14. **Sincronización offline:** ¿qué operaciones deben funcionar offline, cuánto tiempo puede permanecer un dispositivo desconectado y qué política de conflicto aplica por entidad? ¿Se requiere revocación remota de dispositivos?
15. **Auditoría:** ¿qué eventos son obligatorios, cuánto se retienen y qué campos deben redactarse o excluirse?
16. **Planes y facturación:** ¿quién se suscribe (cliente, transportista o ambos), se admite más de una suscripción activa, qué moneda/impuestos/proveedor de pago se usan y qué límites aplica cada plan?
17. **Zona horaria y calendario:** ¿qué zona horaria define la operación y cómo se representan feriados, cambios de horario y servicios que cruzan medianoche?
18. **Borrado y retención:** ¿qué datos pueden anonimizarse o eliminarse por solicitud legal y cuáles deben preservarse por obligación contractual, laboral o fiscal?

## Próximo paso sugerido

Resolver primero las preguntas 3, 4, 9, 11 y 14. Esas decisiones determinan la exposición de datos, excepciones a los acuerdos y las reglas de conflicto para QR/sincronización que deben acordarse antes de diseñar migraciones.

## Cambios respecto a la versión anterior

- Se alinearon los roles con los cuatro mínimos del contexto: administrador general de plataforma, supervisor cliente limitado a su empresa, coordinador de transporte de su empresa y conductor limitado a servicios asignados.
- Se modelaron rutas fijas y horarios habituales, y se añadieron los tipos de servicio de hora extra, no planificado y traslado especial.
- Se reforzó el ciclo de asignación para registrar aceptación o rechazo, motivo, notificación operativa e historial append-only de modificaciones y reasignaciones.
- El QR pasó a `empleado_qr`, con historial y un único QR activo por empleado; la inscripción por servicio conserva una restricción anti duplicados por empresa cliente, servicio y empleado.
- Se explicitó la carga diferida de GPS offline, la diferencia entre hora del dato y recepción, el cálculo de antigüedad y la prohibición de presentar una posición antigua como actual.
- Se enumeraron los tipos de incidencia exigidos y las dimensiones de filtrado de reportes.
- Se detalló el catálogo SaaS de planes/precios y la suscripción con estado, periodo y precio contratado; se incluyeron solicitudes persistidas de demo/contacto, dispositivos autorizados y auditoría de exportaciones.
- Se añadieron credenciales con hashes Argon2, sesiones revocables, referencia de dispositivos por FK, proyección `ultima_posicion` y particionado mensual de GPS.
- Se añadieron claves foráneas compuestas/triggers para integridad entre tenants, políticas RLS específicas por cliente/transportista/conductor y permisos runtime exclusivamente `INSERT`/`SELECT` para auditoría, eventos de asignación y validaciones QR.

## Requisitos del documento maestro que aún no cubre el modelo

- **Experiencia del sitio comercial:** contenido de producto/beneficios, responsive, accesibilidad, SEO, privacidad y términos son requisitos de interfaz y contenido, no entidades relacionales. `planes` y `solicitudes_web` cubren únicamente precios publicados y persistencia de formularios.
- **Autenticación segura:** se modelan hashes Argon2 y sesiones revocables, pero no se especifican recuperación de cuenta, MFA, parámetros de hashing, política de expiración/renovación ni límite de solicitudes. Deben definirse como controles de seguridad y backend.
- **Aplicación Android/Expo:** generar y probar el APK en un celular real, pantallas, notificaciones, interfaz y almacenamiento local pertenecen a la aplicación. El modelo solo registra dispositivos y eventos recibidos, no implementa operación offline.
- **Cierre de asignación:** el flujo contempla aceptación/rechazo y estados, pero falta acordar si el conductor reporta separadamente inicio, salida, llegada y cierre, y cómo se tratan servicios interrumpidos.
- **Reportes y exportación:** el modelo aporta datos y dimensiones para filtrar por empresa, conductor, vehículo, ruta, fecha, servicio y tipo; no define plantillas, agregaciones, generación de Excel/PDF, entrega de archivos ni permisos detallados de exportación. Esos accesos deben auditarse.
- **Valores operativos por acordar:** estados/transiciones completos, zona horaria, ventanas de horarios, umbral de posición GPS obsoleta, frecuencia y retención de GPS, política de conflictos offline, severidades y escalamiento de incidencias, e impuestos/proveedor de pago.
- **Despliegue y operación:** hosting/costes, dominio/DNS, HTTPS, contenedores, variables seguras, migraciones productivas, copias y pruebas de restauración, logs, monitorización y procedimiento de actualización no se resuelven con el esquema.
- **Demostración e integridad del producto:** cuentas y datos ficticios identificados, persistencia real, consistencia entre dispositivos, pruebas en PC/celular y no presentar simulaciones como capacidades reales son criterios de implementación y aceptación, no de diseño de tablas.
