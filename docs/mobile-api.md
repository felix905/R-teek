# Pantallas móviles y API

Inventario de llamadas de `mobile/` contrastado con rutas registradas en
`backend/src/app.ts` y `backend/src/entidades/`. Describe integración de código,
no una prueba en teléfono.

## Acceso compartido

| Pantalla/acción | Endpoint | Acceso |
|---|---|---|
| Iniciar sesión | `POST /api/auth/login` | Público; valida credenciales y devuelve rol y permisos reales. |
| Canjear invitación y crear/vincular cuenta | `POST /api/invitaciones/canjear` | Público para código nuevo; con sesión para una cuenta existente. |
| Restaurar sesión | `GET /api/me` | Sesión autenticada; confirma identidad, empresa, roles y permisos. |
| Cerrar sesión | `POST /api/auth/logout` | Sesión autenticada. |
| Panel de canje en sesión | `POST /api/invitaciones/canjear` | Cuenta autenticada; el backend valida el correo de la invitación. |

`app/index.tsx` muestra las experiencias según roles de la sesión: `conductor`,
`empleado_pasajero` y `supervisor_empresa_cliente`. Si una cuenta tiene varios
de esos roles, permite cambiar de perfil.

## Conductor

Pantalla: `mobile/src/screens/DriverScreen.tsx`; la cola durable y las
solicitudes se implementan en `mobile/src/queue.ts` y
`mobile/src/queueCore.ts`.

| Función | Endpoint | Permiso/validación del backend |
|---|---|---|
| Listar asignaciones y datos operativos | `GET /api/conductor/servicios` | `conductor.perfil_propio`; filtra por usuario conductor. |
| Aceptar/rechazar asignación | `PATCH /api/asignaciones/:id/responder` | `conductor.perfil_propio`; rechazo incluye motivo. |
| Transiciones de ejecución | `POST /api/conductor/servicios/:id/ejecucion` | `conductor.perfil_propio`; estado, hora e `idempotency_key`. |
| Abordaje/descenso QR | `POST /api/conductor/servicios/:id/validaciones-qr` | `conductor.perfil_propio`; token QR, secuencia e idempotencia. |
| Posición GPS | `POST /api/conductor/posiciones` | `conductor.perfil_propio`; asignación activa, coordenadas, ocurrido/recibido e idempotencia. |
| Incidencias | `POST /api/conductor/incidencias` | `incidencias.reportar`; servicio asignado y clave idempotente. |

La aplicación deja en SQLite las operaciones aún no confirmadas; el token QR
pendiente se conserva en SecureStore. La tarea de ubicación puede sincronizar
las posiciones cuando el sistema reanuda el proceso. Las respuestas 4xx marcan
revisión y detienen operaciones posteriores; los errores de red conservan la
operación para reintentar con la misma clave.

## Empleado/pasajero

Pantalla: `mobile/src/screens/EmployeeScreen.tsx`.

| Función | Endpoint | Permiso/validación del backend |
|---|---|---|
| Próximos traslados autorizados | `GET /api/empleado/servicios` | `empleado.servicios.ver`; RLS limita a pasajeros vinculados y autorizados. |
| Renovar credencial QR | `POST /api/empleado/qr/renovar` | `empleado.qr.renovar`; revoca el anterior y entrega el token una vez. |

El QR vigente se muestra desde SecureStore. El cliente no consulta ni recibe
hashes del QR.

## Empresa cliente solicitante

Pantalla: `mobile/src/screens/ClientScreen.tsx`.

| Función | Endpoint | Permiso/validación del backend |
|---|---|---|
| Acuerdos vigentes disponibles | `GET /api/solicitudes-servicio/acuerdos` | `solicitudes_servicio.crear`; empresa cliente de la sesión. |
| Consultar solicitudes | `GET /api/solicitudes-servicio` | `solicitudes_servicio.ver` o `solicitudes_servicio.gestionar`; RLS por empresa. |
| Consultar servicios contratados | `GET /api/servicios` | `servicios.ver`/`servicios.gestionar`; RLS por empresa. |
| Crear solicitud de transporte | `POST /api/solicitudes-servicio` | `solicitudes_servicio.crear`; requiere acuerdo vigente y datos validados. |
| Consultar última ubicación | `GET /api/servicios/:id/seguimiento` | `servicios.ver` o `conductor.perfil_propio`; alcance RLS. |

Las rutas y permisos de las llamadas del cliente existen en la API. La app móvil
cliente es ligera: no administra pasajeros, acuerdos ni asignaciones; esas
operaciones permanecen en la plataforma web.

## Verificación y límites

- Se contrastaron métodos, rutas, permisos y campos obligatorios de las
  llamadas anteriores con los handlers actuales del backend; no se encontró
  una llamada móvil a una ruta inexistente.
- Las pruebas de backend cubren reglas, aislamiento e idempotencia. Las pruebas
  unitarias sin dispositivo cubren el core de la cola, no el runtime de Expo.
- El escaneo de cámara, GPS en primer/segundo plano, modo avión real,
  SecureStore nativo y el diálogo de impresión se deben verificar en
  dispositivos/navegadores físicos. Los pasos están en
  `docs/bloqueos.md`.
