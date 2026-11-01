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

## H5 — Aplicación Expo (bloqueado)

- **Inspección:** `mobile/` solo contiene `.gitkeep`; no hay paquete móvil ni
  dependencias Expo/React Native/Expo Router/SQLite/SecureStore en el
  `pnpm-lock.yaml`.
- **Bloqueo:** el usuario prohíbe instalar dependencias nuevas sin autorización.
  Sin esas dependencias no es posible construir ni probar una app Expo real; no
  se creó un prototipo que aparente estar integrado. Se registró el bloqueo en
  `docs/bloqueos.md`.
- **Decisión de pnpm:** se conserva `shamefully-hoist=false`; Metro no se ha
  ejecutado con una app Expo, por lo que cambiar el linker sería especulativo.
  Revisarlo después de autorizar dependencias y probar el bundler.
- **Queda:** autorización para añadir/instalar dependencias Expo y, para la
  aceptación final, teléfono Android. Continúo H6, que no depende de la app.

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
  auditada. Se descargan Excel compatible mediante SpreadsheetML (`.xls`) y
  PDF generado en el servidor, sin dependencias nuevas. La pantalla web expone
  los filtros y ambas descargas.
- **Validación final:** `pnpm migrar` terminó correctamente y confirmó
  migración 016 aplicada. `pnpm typecheck` terminó correctamente en backend,
  shared y web. La suite backend completa terminó con 72 pruebas aprobadas y
  0 fallidas. `pnpm --filter @pb-transporte/web build` terminó correctamente.
  `git diff --check` terminó sin errores.
- **Queda:** H5 sigue bloqueado por la autorización de dependencias Expo y el
  dispositivo para pruebas. H2 requiere definir la caducidad de invitaciones.
  H7 es el siguiente hito independiente.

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
  secretos, proxy `/api`, límites y backups. H5 sigue bloqueado por la
  autorización para añadir dependencias Expo y el teléfono Android; H2 sigue
  pendiente de decidir la caducidad de invitaciones.
