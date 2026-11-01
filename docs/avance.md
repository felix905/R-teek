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
