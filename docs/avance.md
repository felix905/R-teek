# Avance de implementación

## A — Auditoría previa al despliegue (sin push)

- **Hecho:** se auditó la base de desarrollo con consultas de catálogo de
  PostgreSQL. Las 32 tablas de negocio existentes tienen RLS habilitada y
  forzada; `schema_migrations` es una tabla técnica y queda fuera de ese
  requisito. `pb_app` no tiene `DELETE` ni `TRUNCATE` en ninguna tabla revisada.
  `solicitudes_web` solo permite insertar sin sesión en contexto público
  explícito; sus políticas de lectura y actualización requieren plataforma.
- **Secretos:** el escaneo de archivos versionados con patrones de claves
  privadas y tokens de proveedores devolvió 0 coincidencias.
- **Autorización web:** ambos caminos de `web/src/api.ts` usan el encabezado
  Bearer normal; se quitó la construcción fragmentada del helper de descarga.
- **Herramienta de claves:** se versionó `backend/scripts/reset-clave.ts` en un
  commit dedicado y se comprobó el resultado de copiar al portapapeles antes
  de confirmar la transacción.
- **Validación:** `pnpm migrar` terminó correctamente; `pnpm typecheck`
  terminó correctamente en backend, shared y web; `pnpm --filter
  @pb-transporte/web build` terminó correctamente; suite backend completa:
  72 pruebas aprobadas, 0 fallidas.
- **Queda:** entregar el inventario completo de endpoints y repetir el escaneo
  de seguridad contra el estado final antes de cualquier eventual push. No se
  hizo push.

## T0 — Separación de handlers por dominio

- **Hecho:** `backend/src/entidades.ts` ahora delega el registro de rutas a módulos
  por dominio en `backend/src/entidades/`. Las funciones compartidas de permisos,
  auditoría, errores e identificadores quedaron en `compartido.ts`. Se preservó
  el orden de registro de rutas.
- **Validación:** `pnpm migrar` terminó correctamente; las migraciones 001–011
  ya estaban aplicadas. `pnpm typecheck` terminó correctamente en backend,
  shared y web. La suite completa terminó con 63 pruebas aprobadas y 0 fallidas.
- **Queda:** T1, agregar un comando de cambio de claves de desarrollo protegido
  contra ejecución en producción y bases no locales.

## T1 — Clave fija para cuentas de desarrollo

- **Hecho:** se agregó `backend/scripts/dev-clave.ts` y el comando
  `pnpm --filter @pb-transporte/backend dev-clave`. Rechaza `NODE_ENV=production`,
  hosts no locales y bases distintas de `pb_transporte_dev`; restablece la clave
  solicitada y revoca las sesiones de las cuentas afectadas. `scripts/demo.ts`
  usa la misma rutina y guardas para sus cuentas ficticias. La API de login no
  cambió.
- **Ejecución local:** el script actualizó 3 cuentas autorizadas en la base
  local; no imprimió correos ni hashes. La prueba de guardas rechazó producción.
- **Validación:** `pnpm migrar` terminó correctamente; `pnpm typecheck` terminó
  correctamente en backend, shared y web. La suite completa terminó con 66
  pruebas aprobadas y 0 fallidas.
- **Queda:** H1, especificar el producto v2, sus tablas, endpoints, fases y
  criterios de aceptación.

## H1 — Especificación del producto v2

- **Hecho:** se documentó el flujo de punta a punta, separando las capacidades
  actuales de las pendientes; se detallaron el modelo aditivo de invitaciones y
  solicitudes, la operación de viaje, los endpoints objetivo, QR y criterios
  de aceptación por fase en `docs/producto-v2.md`.
- **Bloqueos registrados:** falta fijar la vigencia exacta de invitaciones;
  la validación final de H5 requiere teléfono Android y algunas operaciones
  EAS requieren cuenta del propietario. Ver `docs/bloqueos.md`.
- **Validación:** `pnpm migrar` terminó correctamente y confirmó aplicadas las
  migraciones 001–011. `pnpm typecheck` terminó correctamente en backend,
  shared y web. La suite completa terminó con 66 pruebas aprobadas y 0 fallidas.
- **Queda:** H2 está condicionado a resolver el plazo de invitación; H3 puede
  avanzar de forma independiente.

## H3 — Solicitudes de servicio del cliente

- **Hecho:** migración 013 incorpora solicitudes tenant-scoped con RLS forzada,
  FKs compuestas, transiciones limitadas, auditoría y sin permiso `DELETE` para
  `pb_app`. La API permite al cliente listar acuerdos disponibles y solicitar
  un traslado; la transportista lista, acepta/rechaza (motivo obligatorio al
  rechazar) y convierte una solicitud aceptada en un servicio una sola vez. La
  web expone el portal de solicitudes según permisos; los clientes conservan
  también su vista de servicios existentes.
- **Seguridad probada:** aislamiento entre dos clientes y transportistas,
  decisión ajena devuelve 404, el cliente no puede decidir, y `pb_app` no puede
  borrar solicitudes.
- **Validación final:** `pnpm migrar` terminó correctamente y confirmó aplicadas
  las migraciones 001–011 y 013. `pnpm typecheck` terminó correctamente en
  backend, shared y web. La suite backend completa terminó con 68 pruebas
  aprobadas y 0 fallidas. `pnpm --filter @pb-transporte/web build` terminó
  correctamente.
- **Queda:** H2 sigue bloqueado por la duración de invitaciones. H4 es el
  siguiente flujo de operación del conductor.

## H4 — Operación del conductor en la API

- **Hecho:** migración 014 añade roster de pasajeros por servicio, historial de
  validaciones QR, posiciones GPS, última posición, registro idempotente de
  sincronización y bandeja interna de notificaciones. Migración 015 protege la
  inmutabilidad de sus datos al marcar notificaciones como leídas. RLS está
  forzada; las relaciones entre transportista, cliente, servicio, asignación y
  empleado usan claves compuestas; `pb_app` no tiene `DELETE`.
- **API:** se reutilizan las respuestas de asignación existentes. El conductor
  consulta sus servicios, avanza estados de ejecución con auditoría y marcas
  temporales, valida abordaje/descenso con QR vigente y empleado autorizado,
  informa GPS/incidencias y consulta seguimiento e incidencias autorizadas. La
  clave idempotente devuelve el resultado original y rechaza payloads distintos.
  El cliente gestiona la autorización de pasajeros; hay bandeja interna de
  notificaciones.
- **Seguridad probada:** conductor ajeno no accede al servicio; cliente ajeno
  no puede autorizar pasajeros; QR inválido/revocado y secuencia inválida quedan
  registrados; reabordaje es trazable; posición antigua no reemplaza la última;
  operación repetida no duplica efectos; `pb_app` no puede borrar historiales.
- **Validación final:** `pnpm migrar` terminó correctamente y omitió las
  migraciones 001–011 y 013–015 ya aplicadas. `pnpm typecheck` terminó
  correctamente en backend, shared y web. La suite backend completa terminó
  con 69 pruebas aprobadas y 0 fallidas.
- **Queda:** la cola móvil local y su estado visible `pendiente_confirmacion`
  pertenecen a H5. El servidor no valida QR offline: al sincronizar, valida el
  token opaco contra el hash vigente y devuelve el resultado autoritativo.
  También faltan la experiencia móvil, reportes y sitio público.

## H5 — Aplicación móvil Expo

- **Conductor:** se creó la aplicación Android con autenticación y permisos
  según roles devueltos por la API; lista y responde asignaciones, registra
  estados de ejecución, valida QR contra el servidor, reporta incidencias y
  comparte GPS durante un servicio activo. Las operaciones idempotentes quedan
  en SQLite por usuario, sin tokens QR en texto claro; los tokens pendientes
  viven en SecureStore. La sincronización distingue pendiente de confirmación
  y requiere revisión, bloquea operaciones posteriores a un error y permite
  eliminar una operación local solo tras confirmación explícita.
- **Empleado y cliente:** el empleado consulta sus traslados, muestra su QR
  desde SecureStore y puede renovarlo; el cliente solicita traslados, consulta
  sus estados y solicita la última ubicación del servicio. El canje de
  invitaciones para cuentas existentes se ofrece dentro de la sesión.
- **Tecnología:** se instaló Expo Router, SQLite, SecureStore, cámara,
  ubicación/tareas en segundo plano, renderizado QR y sus dependencias
  compatibles con el SDK Expo del proyecto. `.npmrc` mantiene
  `shamefully-hoist=false`; la compilación/exportación de Metro determinará si
  hace falta cambiar el linker.
- **Validación final:** `pnpm migrar` terminó correctamente y omitió las
  migraciones ya aplicadas 001–011 y 013–019; `pnpm typecheck` pasó en backend,
  mobile, shared y web; la suite backend completa terminó con 76 pruebas
  aprobadas y 0 fallidas; el build web terminó correctamente; `expo export
  --platform android` agrupó 1514 módulos y exportó el bundle Android de 3.5 MB
  a `mobile/dist`.
- **pnpm/Metro:** se conservó `shamefully-hoist=false`; el export Android pasó
  usando el linker existente, por lo que no se cambió `.npmrc`.
- **Bloqueo de aceptación:** no se ejecutó Expo Go en un teléfono Android real.
  La cámara, ubicación en segundo plano y pérdida/recuperación de red deben
  probarse allí; los pasos exactos están en `docs/bloqueos.md`.

## H6 — Reportes y sitio público

- **Hecho:** migración 016 añade `solicitudes_web` con RLS forzada, inserción
  únicamente en contexto público explícito, lectura y gestión limitadas a
  plataforma, protección de datos recibidos y sin `DELETE` para `pb_app`.
  `POST /api/publico/contacto` valida y normaliza los datos, requiere aceptación
  de privacidad y limita el envío a cinco solicitudes por hora. La web incluye
  inicio comercial, formulario conectado a la API y páginas provisionales de
  privacidad y términos.
- **Reportes:** se añadieron filtros por fecha, servicio, ruta, conductor,
  vehículo y tipo; las consultas respetan RLS y cada exportación queda
  auditada. Excel se descarga como libro `.xlsx` OOXML real y PDF se genera en
  el servidor, sin dependencias nuevas. La pantalla web expone los filtros y
  ambas descargas.
- **Validación final:** `pnpm migrar` terminó correctamente y confirmó
  migración 016 aplicada. `pnpm typecheck` terminó correctamente en backend,
  shared y web. La suite backend completa terminó con 72 pruebas aprobadas y
  0 fallidas. `pnpm --filter @pb-transporte/web build` terminó correctamente.
  `git diff --check` terminó sin errores.
- **Quedaba al cierre de H6:** H5 aún esperaba autorización de dependencias y
  un teléfono de prueba; H2 esperaba definir la caducidad. La autorización y el
  plazo de siete días se resolvieron después, como se registra en H5 y H2.

## H7 — Preparación de despliegue

- **Hecho:** se añadió `backend/Dockerfile` multi-stage para Node 22/pnpm
  10.18.0, compilación TypeScript y runtime con dependencias de producción.
  `.dockerignore` excluye `.env`, artefactos, `.git` y el script local de claves
  no versionado. El backend ya leía `HOST`, `PORT` y `TRUST_PROXY`; se
  conservaron esos controles y el contenedor define `HOST=0.0.0.0`, puerto
  predeterminado 3000 y `TRUST_PROXY=false`. El `.env.example` existente cubre
  las variables de backend, conexión, migración y rate limit, con valores de
  ejemplo.
- **Documentación:** `docs/despliegue.md` detalla comandos de build, separación
  entre conexión de runtime y migrador, health check, proxy, límites de pool,
  respaldos y una comparativa de Neon/Supabase, Railway/Render/Fly.io y Vercel
  con fuentes oficiales consultadas el 2026-11-01. No se contrató ni configuró
  ningún proveedor.
- **Validación:** `pnpm --filter @pb-transporte/backend build` terminó
  correctamente; `pnpm --filter @pb-transporte/web build` terminó
  correctamente. `pnpm migrar` terminó correctamente y confirmó aplicadas las
  migraciones existentes hasta 016. `pnpm typecheck` terminó correctamente en
  backend, shared y web. La suite backend completa terminó con 72 pruebas
  aprobadas y 0 fallidas.
- **Bloqueo de validación:** no se pudo ejecutar `docker build` porque Docker
  CLI no está instalado en este entorno. Se registró en `docs/bloqueos.md`; la
  imagen aún debe construirse y probarse en una máquina con Docker.
- **Queda:** selección del proveedor, región y dominio; configuración real de
  secretos, proxy `/api`, límites y backups. H5 queda autorizado y pendiente de
  implementación; el teléfono Android sigue siendo necesario para su aceptación.
  H2 se cerró después, con detalle en su entrada al final del diario.

## H2 — Invitaciones, vinculación y QR

- **Hecho:** las migraciones 017–019 agregan invitaciones de un uso con hash
  SHA-256, caducidad exacta a siete días, estados pendiente/canjeada/revocada/
  caducada, claves compuestas y RLS forzada. Las políticas de lectura y vínculo
  durante el canje quedan limitadas al código y sujeto exactos. El rol
  `empleado_pasajero` solo consulta sus servicios autorizados y administra su
  propio QR.
- **API:** coordinadores invitan conductores y supervisores invitan empleados;
  el código claro se devuelve una vez al creador. El canje requiere correo
  coincidente para cuentas existentes o crea identidad/credencial para nuevas,
  asigna membresía y rol, vincula el sujeto, emite sesión y audita. El QR se
  genera al canjear; su renovación exige la cuenta del empleado y revoca el
  token anterior. La creación administrativa del empleado ya no crea QR.
- **Web:** nueva sección para emitir invitaciones, copiar el código una vez,
  consultar destinatario/estado/vencimiento y revocar invitaciones pendientes.
  La administración de empleados ya no expone secretos QR.
- **Pruebas de seguridad:** 4 pruebas focalizadas cubren correo/sesión, código
  ajeno, expiración, reutilización, vínculo de empleado y conductor y renovación
  QR. La suite existente de QR y operación del conductor sigue en verde.
- **Validación final:** `pnpm migrar` terminó correctamente y confirmó aplicadas
  las migraciones 017–019; `pnpm typecheck` terminó correctamente en backend,
  shared y web; `pnpm --filter @pb-transporte/web build` terminó correctamente;
  `pnpm --filter @pb-transporte/backend test` terminó con 76 pruebas aprobadas
  y 0 fallidas.
- **Queda:** validar la app móvil en un teléfono Android real; los pasos están
  en `docs/bloqueos.md`.

## D — Exportación Excel en formato `.xlsx`

- **Hecho:** la exportación operativa ahora produce un ZIP OOXML válido con
  libro, relaciones y hoja de cálculo; el endpoint y la descarga web usan
  extensión y MIME `.xlsx`. Se conservan filtros, aislamiento, auditoría y PDF.
- **Pruebas añadidas:** la prueba del endpoint abre las entradas ZIP, comprueba
  la estructura OOXML y verifica que el filtro no exponga servicios ajenos.
- **Validación real:** `pnpm migrar` terminó correctamente y confirmó aplicadas
  las migraciones existentes; `pnpm typecheck` pasó en backend, mobile, shared
  y web; `pnpm --filter @pb-transporte/backend test` terminó con 76 pruebas
  aprobadas y 0 fallidas; `pnpm --filter @pb-transporte/web build` terminó
  correctamente. `git diff --check` no reportó errores.
- **Queda:** aceptar la exportación en Excel/LibreOffice y probar H5 en un
  teléfono Android real; ver `docs/bloqueos.md`.

## 1 — Seguridad del canje de invitaciones

- **Hecho:** el generador existente usa 32 bytes aleatorios criptográficos por
  código (256 bits); el canje aplica explícitamente 10 intentos por hora y por
  IP. Se añadió una prueba que verifica el tamaño del código y la respuesta 429.
- **Documentación:** [rls-invitaciones.md](./rls-invitaciones.md) enumera las
  políticas RLS incorporadas por 017–019, con su alcance de lectura/escritura.
- **Validación real:** `pnpm migrar` terminó correctamente; `pnpm typecheck`
  pasó en backend, mobile, shared y web; la suite backend terminó con 77
  aprobadas y 0 fallidas. El build de backend pasó, Vite completó el build web
  (21 módulos) y Expo exportó Android (1514 módulos, bundle Hermes de 3.5 MB).

## 2 — Carné impreso de empleado

- **Hecho:** migración 020 agrega `empleado.qr.imprimir` al rol supervisor de
  empresa cliente y políticas RLS de inserción/actualización limitadas al
  empleado activo de la empresa. `POST /api/empleados/:id/qr/imprimir` revoca el
  token anterior, guarda solo el hash, audita y devuelve el nuevo token una vez.
  La tabla web Empleados genera la imagen QR localmente y permite imprimir el
  carné; el QR se elimina de la pantalla al cerrarla.
- **Aislamiento probado:** el segundo QR revoca el primero y deja uno activo;
  la prueba comprueba hash, auditoría, 404 para otra empresa y 403 para un rol
  sin el permiso explícito.
- **Validación real:** `pnpm migrar` aplicó 020 y luego confirmó el esquema;
  `pnpm typecheck` pasó en backend, mobile, shared y web; suite backend: 78
  aprobadas, 0 fallidas; build backend correcto; build web Vite correcto (49
  módulos); Expo export Android correcto (1514 módulos, 3.5 MB).
- **Pendiente:** probar el flujo de impresión en un navegador y una impresora
  reales.

## 3 — Pruebas móviles sin dispositivo

- **Hecho:** la lógica de solicitud e idempotencia y el procesamiento de cola
  se extrajeron a `mobile/src/queueCore.ts`, que usa la aplicación Expo y se
  prueba con Node sin módulos nativos. Se cubren desconexión, respuesta perdida
  después de aceptación con reintento de la misma clave, resolución al
  confirmar, y respuesta 4xx que exige revisión y bloquea operaciones
  posteriores.
- **Validación real:** `pnpm migrar` terminó correctamente; `pnpm typecheck`
  pasó en backend, mobile, shared y web; suite backend: 81 aprobadas y 0
  fallidas (incluye las 3 pruebas nuevas); build backend correcto; build web
  Vite correcto (49 módulos); Expo export Android correcto (1515 módulos,
  bundle Hermes de 3.5 MB).
- **Límite:** estas pruebas cubren la lógica pura; el acceso real a SQLite,
  SecureStore y la conectividad del teléfono sigue sujeto a la prueba Android
  documentada en `docs/bloqueos.md`.

## 4 — Revisión de pantallas móviles contra la API

- **Hecho:** [mobile-api.md](./mobile-api.md) relaciona cada pantalla y acción
  con el método, ruta y permiso de backend, incluyendo login/canje y cola
  offline. Se contrastaron handlers reales; todas las llamadas móviles usan
  rutas existentes. La pantalla cliente es deliberadamente ligera y no ofrece
  administración de empleados/acuerdos/asignaciones.
- **Bloqueos físicos:** `docs/bloqueos.md` contiene instrucciones para Expo Go,
  LAN, permisos de cámara/GPS, segundo plano, modo avión y recuperación, más la
  prueba de impresión del carné en navegador. No se afirma que esas pruebas se
  ejecutaron en hardware real.
- **Validación real:** `pnpm migrar` terminó correctamente; typecheck pasó en
  los cuatro paquetes; suite backend: 81 aprobadas y 0 fallidas; build backend
  correcto; build web Vite correcto (49 módulos); Expo export Android correcto
  (1515 módulos, 3.5 MB).

## 5 — Escenario de demostración

- **Hecho:** `backend/scripts/demo-flujo.ts` prepara datos ficticios para
  plataforma, cliente, transportista, coordinador, supervisor, conductor,
  empleado, acuerdo, ruta, paradas, vehículo, servicio, asignación pendiente,
  pasajero autorizado y auditoría. Crea o reutiliza únicamente empresas demo;
  no elimina datos. Se añadió la cuenta global `admin@demo.invalid`.
- **Ejecución:** el script se ejecutó correctamente en la base local y mostró
  que el escenario quedó preparado. Las cuentas de demo usan
  `12345678`; el servicio creado es `DEMO-SERVICIO-001`. El QR almacenado por
  el script es solo un hash; el empleado debe renovar el QR para recibir su
  token en SecureStore.
- **Documentación:** [guion-demo.md](./guion-demo.md) registra el orden exacto
  de los 15 pasos de la sección 10 y el estado sustentado de cada uno.
- **Queda:** completar las pruebas físicas de cámara, GPS, modo offline,
  impresión y consistencia web/móvil descritas en `docs/bloqueos.md`.
- **Validación real al cierre:** `pnpm migrar` correcto (migraciones existentes
  omitidas); `pnpm typecheck` correcto en backend, mobile, shared y web; suite
  backend: 81 aprobadas, 0 fallidas; build backend correcto; build web correcto
  (49 módulos, 2.03 s); build Android correcto (1515 módulos, exportado a
  `mobile/dist`).

## 6 — Estado de los pasos de la demo

- **Hecho:** se imprimió y quedó documentado el estado de cada uno de los
  15 pasos de la sección 10 en [guion-demo.md](./guion-demo.md). Resultado:
  paso 13 funciona; pasos 1–6, 8–9, 11–12 son parciales; pasos 7, 10, 14 y 15
  están pendientes de las comprobaciones físicas especificadas.
- **Alcance:** no se presentaron las pruebas automatizadas ni el bundle como
  sustitutos de una prueba de Android real, ni se afirma que la demo completa
  se haya ejecutado de principio a fin.
- **Queda:** realizar en un teléfono Android los pasos pendientes antes de
  declarar completa la demostración a inversores.
- **Validación real al cierre:** `pnpm migrar` correcto; `pnpm typecheck`
  correcto en los cuatro paquetes; suite backend: 81 aprobadas, 0 fallidas;
  build backend correcto; build web correcto (49 módulos, 524 ms); build
  Android correcto (1515 módulos, exportado a `mobile/dist`).
