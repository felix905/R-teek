# Especificación de producto v2

## Alcance y estado

Este documento organiza la entrega funcional del producto existente; no declara
implementados los módulos descritos como futuros. El backend y PostgreSQL son
compartidos por el panel web y la futura aplicación Expo. Transruta administra la
plataforma; cada transportista organiza su operación; cada cliente solicita y
consulta únicamente sus traslados autorizados. No existe marketplace ni
distribución central de servicios.

La referencia de lo que está construido es el código de `backend/src/entidades/`,
sus migraciones y las pantallas de `web/src/`. A la fecha de esta actualización
están implementadas la autenticación empresarial, el aislamiento RLS, los
acuerdos, clientes, empleados, conductores, vehículos, rutas, horarios,
servicios planificados, asignaciones y respuesta del conductor, solicitudes de
transporte, la API de ejecución, pasajeros autorizados, validación QR,
seguimiento GPS, incidencias y notificaciones internas, reportes operativos y
el sitio público con formulario de contacto. También están implementadas las
invitaciones con vinculación segura de usuarios y la aplicación móvil Expo.
Continúan pendientes la validación en un teléfono Android real y la preparación
de despliegue.

## Flujo de punta a punta

1. El administrador de Transruta habilita una empresa transportista y su
   administrador/coordinador mediante invitación.
2. El coordinador registra vehículos, conductores y clientes, y configura un
   acuerdo vigente entre cada cliente y la transportista.
3. El cliente invita a sus empleados. El empleado canjea su invitación, queda
   vinculado a su registro y recibe una sola vez el token QR opaco.
4. El supervisor del cliente solicita un servicio dentro de un acuerdo vigente,
   con fecha, horario, origen, destino y cantidad de pasajeros. La solicitud
   queda pendiente de decisión operativa.
5. El coordinador acepta o rechaza la solicitud. Al aceptarla, confirma los
   datos, crea el servicio y lo planifica; el cliente no asigna recursos.
6. El coordinador asigna conductor y vehículo. La API valida pertenencia,
   disponibilidad, licencia, conflictos de horario y duplicados. El conductor
   ve solo sus asignaciones y acepta o rechaza cada propuesta.
7. El supervisor del cliente autoriza empleados concretos en el servicio. El
   conductor inicia el viaje, registra abordajes y descensos con QR, reporta
   incidencias y envía ubicaciones. La API valida cada operación y acepta
   `idempotency_key` para evitar duplicados.
8. El conductor completa o interrumpe la ejecución. El cliente y la
   transportista consultan el estado autorizado, la última ubicación con su
   antigüedad, incidencias y reportes. La auditoría conserva los actores y
   operaciones relevantes.

La API solo confirma abordajes cuando valida el QR contra el hash vigente del
servidor y la autorización del pasajero para ese servicio. Si no hay red, la
futura app conserva el evento en su cola local como `pendiente_confirmacion`;
al sincronizar, el servidor valida y devuelve el resultado definitivo. No se
afirma validación QR offline: requeriría un mecanismo firmado diseñado para ello.

El estado administrativo (solicitud, planificación, asignación y cancelación)
es independiente del estado de ejecución (salida, viaje y cierre). Una
reasignación conserva el historial anterior.

## Identidad, invitaciones y QR

- Los usuarios tienen identidad global; membresías y roles pertenecen a un
  ámbito empresarial. Los roles se asignan por invitación y nunca mediante una
  autoselección del usuario.
- Una invitación referencia exactamente a un sujeto ya creado: una relación
  `conductor_transportista` para un conductor o un registro `empleados` para un
  pasajero. La invitación no permite elegir otra empresa o sujeto al canjear.
- El código de invitación se genera aleatoriamente, se entrega en claro solo al
  crearla y se almacena como hash SHA-256. Es de un solo uso, caduca exactamente a los
  siete días y registra estado, emisor, destinatario y canje.
- Si el correo ya corresponde a una cuenta, el canje exige una sesión de esa
  identidad y coincidencia exacta del correo invitado. Si no existe cuenta, el
  canje crea la identidad y su credencial; el usuario no escoge un rol.
- Al canjear una invitación de empleado, el servidor revoca cualquier QR previo,
  emite uno nuevo, devuelve el token una única vez y almacena solo su hash. La
  app lo conserva en SecureStore. El QR contiene un identificador opaco, nunca
  datos personales. La renovación requiere autenticación del empleado y revoca
  el token anterior.
- El conductor no obtiene nuevos permisos por registrar un dispositivo o
  seleccionar una empresa. La vinculación con la relación autorizada se hace
  en backend.

## Modelo de datos por fases

Las migraciones 001–011 existentes son la base operativa. Las migraciones
anteriores no se reescriben; los cambios se agregan en migraciones nuevas.

### H2 — Invitaciones y vínculos (migraciones 017–019, implementado)

`invitaciones`:

- `id uuid PK`, `empresa_id uuid NOT NULL`, `email text NOT NULL`, `tipo_sujeto`
  (`empleado` o `conductor`), `empleado_id uuid NULL`, `conductor_transportista_id
  uuid NULL`, `rol_id uuid NOT NULL`, `codigo_hash text NOT NULL UNIQUE`,
  `estado` (`pendiente`, `canjeada`, `revocada`, `caducada`),
  `creada_por uuid NOT NULL`, `creada_en timestamptz NOT NULL`,
  `expira_en timestamptz NOT NULL` (exactamente siete días),
  `canjeada_por uuid NULL`, `canjeada_en timestamptz NULL`.
- Restricciones: exactamente un sujeto según el tipo; sujeto y rol pertenecen
  al ámbito de `empresa_id`; el rol es el permitido para ese sujeto; una
  invitación pendiente por sujeto/correo; token no reutilizable y expiración
  posterior a creación.
- Las FKs compuestas conservan la empresa en las referencias a empleados y
  relaciones de conductor. Índices para empresa/estado/expiración y correo
  normalizado.
- RLS habilitada y forzada. Las migraciones 018–019 limitan la lectura y vínculo
  durante el canje al sujeto exacto de la invitación. El coordinador invita
  conductores y el supervisor invita empleados. Los códigos ajenos, vencidos,
  revocados o usados se rechazan; una cuenta existente requiere sesión y correo
  coincidente. `pb_app` no recibe `DELETE`. Emisión, revocación, caducidad y
  canje quedan auditados.

Roles/permisos: agregar el rol de pasajero `empleado_pasajero` y permisos mínimos
para consultar sus servicios y renovar su propio QR. El conductor conserva el
rol existente y obtiene solo sus asignaciones. Los roles empresariales siempre
se crean con `empresa_id` y membresía; los roles globales no se amplían.

### H3 — Solicitudes del cliente (migración 013)

`solicitudes_servicio`:

- `id uuid PK`, `empresa_transportista_id uuid NOT NULL`,
  `empresa_cliente_id uuid NOT NULL`, `acuerdo_id uuid NOT NULL`,
  `solicitada_por uuid NOT NULL`, fecha/horas solicitadas, tipo, origen/destino,
  número de pasajeros, notas operativas, estado (`pendiente`, `aceptada`,
  `rechazada`, `cancelada`, `convertida`), motivo de decisión, actor/fecha de
  decisión, `servicio_id uuid NULL`, `created_at`, `updated_at`.
- FKs compuestas obligan a que acuerdo y empresas coincidan; empresa cliente y
  transportista son las dos partes del servicio. Una conversión apunta a un
  único servicio. Se conservan solicitudes rechazadas/canceladas como historial.
- RLS permite al cliente crear y leer sus propias solicitudes y a la
  transportista contratada leer y resolverlas. Terceros y otras transportistas
  no las ven. La plataforma tiene acceso únicamente por permiso explícito.
- Índices por transportista/estado/fecha y cliente/fecha. `pb_app` no recibe
  `DELETE`; todas las transiciones se auditan.

### H4 — Ejecución, abordaje, ubicación y comunicación (API implementada)

La migración 014 añade los datos operativos; la 015 restringe la modificación de
notificaciones a su lectura. La API reutiliza `servicios.estado_ejecucion` e
`incidencias`, sin duplicar el estado administrativo ni el catálogo de
incidencias. Las tablas tenant-scoped usan RLS forzada, FKs compuestas y no
conceden `DELETE` a `pb_app`:

- `pasajeros_servicio`: empleados autorizados en un servicio, únicos por
  empresa cliente/servicio/empleado, ligados al acuerdo de esas dos empresas.
- `validaciones_qr`: registro append-only de servicio, asignación, empleado,
  tipo (`abordaje`/`descenso`), resultado, dispositivo, hora ocurrida/recibida,
  actor y `idempotency_key`. Unicidad idempotente por empresa y clave. El
  reabordaje es válido y conserva eventos; los reportes cuentan empleados
  distintos.
- `posiciones_gps`: asignación, latitud/longitud, precisión opcional,
  `ocurrido_en`, `recibido_en`, dispositivo e idempotencia. Índice por
  asignación/tiempo; particionado cuando el volumen lo justifique.
- `ultima_posicion`: una proyección por asignación, reemplazada solo por una
  posición con `ocurrido_en` posterior. La API entrega `actualizada_en` y la
  edad; la interfaz marca ubicaciones obsoletas, nunca las presenta como actuales.
- `notificaciones`: destinatario, empresa, tipo, referencia, estado y marcas de
  entrega/lectura; primero como bandeja interna consultable, sin depender de un
  proveedor externo.
- `eventos_sincronizacion`: idempotencia del dispositivo, hora local/recepción,
  entidad, hash del payload y respuesta final. Las operaciones aceptadas no se
  vuelven a ejecutar al repetir su clave; reutilizar la clave con otro payload
  devuelve conflicto.

Las tablas nuevas llevan `empresa_transportista_id`; cuando aplique, también
`empresa_cliente_id`. RLS se fuerza en cada tabla, las FKs compuestas impiden
cruces de tenant, las tablas de eventos son append-only y `pb_app` no recibe
permisos `DELETE` ni `BYPASSRLS`. Escrituras del conductor se validan contra su
asignación vigente y el servicio correspondiente.

### H6 — Reportes y sitio público

La migración 016 crea `solicitudes_web` con RLS forzada: el contexto público
explícito solo puede insertar; plataforma puede consultar y actualizar el
estado, mientras los datos recibidos son inmutables y `pb_app` no tiene
`DELETE`. `POST /api/publico/contacto` valida el contenido y el consentimiento,
normaliza correo y limita solicitudes a cinco por hora. El sitio ofrece inicio
comercial y páginas de privacidad y términos claramente marcadas como
provisionales.

Los reportes operativos aplican RLS y aceptan filtros de fecha, servicio, ruta,
conductor, vehículo y tipo. Incluyen estado administrativo y de ejecución,
resumen de pasajeros, incidencias y hora de última posición; exportar genera
auditoría. Excel se entrega como un libro `.xlsx` OOXML real y el PDF se genera
en el servidor sin dependencias de terceros. La web ofrece los filtros y la
descarga de ambos formatos.

## Endpoints del producto

Los endpoints existentes y los de H2–H3 están implementados. Los endpoints de
H5, H6 y H7 que aún no tienen su fase cerrada son contratos objetivo.

| Fase | Endpoint objetivo | Permiso y resultado |
|---|---|---|
| Existente | `GET/POST /api/acuerdos` | Plataforma o partes autorizadas; relaciones cliente-transportista. |
| Existente | `GET/POST/PATCH /api/clientes` | Transportista administra sus clientes. |
| Existente | `GET/POST/PATCH /api/empleados` | Administración de empleados en el contexto permitido. |
| Existente | `GET/POST/PATCH /api/rutas`, `/api/horarios` | Coordinación de la transportista. |
| Existente | `GET/POST/PATCH /api/servicios` | Planificación administrativa de servicios. |
| Existente | `GET/POST /api/asignaciones`, `PATCH /api/asignaciones/:id/responder` | Coordinador propone; conductor asignado acepta/rechaza. |
| H2 | `POST /api/invitaciones` | Permiso de invitaciones del tipo correspondiente; devuelve el código claro solo al emisor. |
| H2 | `GET /api/invitaciones` | `invitaciones.ver`; lista estado y vencimiento, nunca el hash/código. |
| H2 | `POST /api/invitaciones/:id/revocar` | Permiso de gestión del tipo; revoca invitaciones pendientes. |
| H2 | `POST /api/invitaciones/canjear` | Sesión opcional: cuenta existente exige correo coincidente; crea la identidad si no existe. Devuelve sesión y el QR una vez para empleados. |
| H2 | `POST /api/empleado/qr/renovar` | `empleado.qr.renovar`; empleado autenticado, revoca el anterior y entrega el nuevo token una sola vez. |
| H2 | `POST /api/empleados/:id/qr/imprimir` | `empleado.qr.imprimir`; supervisor emite un QR nuevo para un empleado activo de su empresa, revoca el anterior y recibe el token una sola vez para imprimir. |
| H3 | `POST /api/solicitudes-servicio` | Supervisor cliente; exige acuerdo vigente y datos de solicitud válidos. |
| H3 | `GET /api/solicitudes-servicio` | Cliente ve las propias; transportista ve las solicitudes recibidas. |
| H3 | `PATCH /api/solicitudes-servicio/:id/decision` | Transportista acepta/rechaza con motivo requerido en rechazo. |
| H3 | `POST /api/solicitudes-servicio/:id/crear-servicio` | Transportista convierte una aceptada en servicio una sola vez. |
| H3 | `GET /api/portal/servicios` | Cliente consulta sus servicios y seguimiento autorizado, sin funciones de coordinación. |
| H4 (API) | `GET /api/conductor/servicios` | Propuestas y servicios del conductor autenticado, no de toda su empresa. |
| H4 (API) | `POST /api/conductor/servicios/:id/ejecucion` | Transiciones válidas de ejecución y marcas temporales, auditadas e idempotentes. |
| H4 (API) | `GET/POST /api/portal/servicios/:id/pasajeros` | El cliente autoriza empleados concretos; puede revocar su autorización. |
| H4 (API) | `POST /api/conductor/servicios/:id/validaciones-qr` | Abordaje/descenso idempotente; QR vigente y empleado autorizado; reabordaje trazable. |
| H4 (API) | `POST /api/conductor/posiciones` | GPS ligado a asignación; registra `ocurrido_en`/`recibido_en` y conserva la última posición más reciente. |
| H4 (API) | `POST /api/conductor/incidencias`, `GET /api/incidencias` | Incidencias del conductor y consulta limitada por RLS/permisos. |
| H4 (API) | `GET /api/servicios/:id/seguimiento` | Última ubicación y antigüedad para las partes con permiso. |
| H4 (API) | `GET /api/notificaciones`, `PATCH /api/notificaciones/:id/leida` | Bandeja interna del usuario autenticado. |
| H6 | `GET /api/reportes/operacion.xlsx`, `GET /api/reportes/operacion.pdf` | Exportación limitada por rol y tenant; auditoría de descarga. |
| H6 | `POST /api/publico/contacto` | Público, validación y límite de solicitudes; respuesta no filtra datos. |

Todo endpoint sensible autentica y autoriza en backend además de RLS. El
identificador de empresa recibido en el cuerpo no define el contexto autorizado.
Los endpoints de operaciones repetibles aceptan `idempotency_key`; una repetición
con la misma clave devuelve el resultado original y no duplica efectos.

## Fases y criterios de aceptación

| Fase | Entrega | Criterios de aceptación |
|---|---|---|
| T0 | Separar handlers por dominio sin cambiar comportamiento. | Suite existente y typecheck verdes. |
| T1 | Claves locales de desarrollo con guardas. | Rechaza producción/host remoto; no cambia login. |
| H1 | Esta especificación. | Alineada con decisiones confirmadas; diferencia existente y futuro. |
| H2 | Invitaciones, roles de pasajero, vinculación y QR. | Código de un uso/caducado/revocado rechazado; no hay autoselección; aislamiento; QR en claro solo una vez; renovación revoca anterior; auditoría. |
| H3 | Solicitudes de servicio y portal cliente. | Cliente solo solicita bajo acuerdo; transportista decide; rechazo requiere motivo; conversión única; cliente no asigna; aislamiento probado. |
| H4 | Ciclo de ejecución y sincronización. | Transiciones válidas; conductor limitado a su asignación; QR inválido/revocado/duplicado tratado; abordaje-descenso y reabordaje trazables; conflictos idempotentes; GPS antiguo se etiqueta; auditoría e aislamiento. |
| H5 | Una app Expo con pantallas por rol real del backend. | Conductor primero; SecureStore para tokens/QR; SQLite para cola; operaciones offline identificadas como pendientes y sincronizadas sin duplicados; luego empleado y cliente. Prueba en Expo Go/dispositivo documentada. |
| H6 | Reportes/exportación y sitio público. | Filtros respetan permisos; Excel/PDF descargables y auditados; contacto persistido y limitado; privacidad/términos publicados como provisionales. |
| H7 | Preparación de despliegue. | Backend configurable por entorno; builds reproducibles; secretos fuera del repositorio; documentación de coste, despliegue, backups, restauración y operación. |

Cada fase requiere migración aditiva cuando aplique, pruebas de permisos,
aislamiento entre dos transportistas y dos clientes, pruebas negativas de
transiciones/duplicados y suite completa antes de marcarse como terminada. Los
flujos offline y GPS no se consideran probados hasta validar en un dispositivo
real; los datos de demostración siempre son ficticios.

## Bloqueos externos

- H2 necesita confirmar la duración de vigencia de invitaciones antes de fijar
  el valor por defecto.
- H5 requiere teléfono Android para validar GPS/escáner y conectividad
  intermitente en dispositivo; generar o publicar una cuenta de Expo requiere
  acceso del propietario. El desarrollo local con Expo Go se prepara sin esas
  cuentas.
- H7 no requiere contratar servicios. El despliegue público queda condicionado
  a que el propietario elija proveedor y gestione sus credenciales.
