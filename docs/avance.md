# Avance de implementación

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
