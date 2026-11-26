# Guion de demostración

## Preparación

Usar únicamente la base local de desarrollo. El script valida que el entorno no
sea producción y que el host de PostgreSQL sea local. No borra registros; crea
datos ficticios o reutiliza los identificadores `DEMO-*`. Si encuentra una
empresa con esos identificadores que no esté marcada como demo, se detiene.

Desde la raíz del repositorio, en terminales PowerShell separadas:

1. `pnpm migrar`
2. `pnpm --filter @pb-transporte/backend demo-flujo`
3. `pnpm --filter @pb-transporte/backend dev`
4. `pnpm --filter @pb-transporte/web dev`
5. Para intentar la app Android: `pnpm --filter @pb-transporte/mobile start`

La app móvil necesita que el teléfono pueda alcanzar el backend local. La
configuración de red y las comprobaciones físicas pendientes están detalladas
en [bloqueos.md](./bloqueos.md).

Todas las cuentas del escenario usan la clave ficticia `12345678`:

| Perfil | Cuenta |
|---|---|
| Administrador de plataforma | `admin@demo.invalid` |
| Supervisor de empresa cliente | `supervisor@demo.invalid` |
| Coordinador de empresa transportista | `coordinador@demo.invalid` |
| Conductor | `conductor@demo.invalid` |
| Empleado pasajero | `empleado@demo.invalid` |

El servicio es `DEMO-SERVICIO-001`; el conductor tiene una asignación pendiente
de respuesta. El empleado debe renovar su QR al iniciar sesión para recibir el
token de un solo uso en el almacén seguro del dispositivo. No se debe mostrar
el hash guardado por el servidor como si fuera el QR del empleado.

## Orden y estado de los 15 pasos

Los estados reflejan la evidencia disponible al preparar este guion, no una
promesa de funcionamiento en producción. **Funciona** significa que el
resultado concreto fue ejecutado y comprobado; **parcial** indica que hay
implementación integrada pero no se completó el recorrido de demostración;
**pendiente** indica que falta una comprobación requerida en equipo físico.

| # | Paso de la sección 10 | Estado | Evidencia y límite |
|---:|---|---|---|
| 1 | Sitio público | Parcial | El sitio y el formulario real están implementados. Las páginas legales son provisionales y no hay despliegue público verificado. |
| 2 | Login admin | Parcial | El rol de plataforma, la web y la cuenta ficticia están preparados; falta ejecutar el acceso completo en navegador. |
| 3 | Crear empresa y usuarios | Parcial | La web/API permiten la gestión y el script prepara cliente, transportista y cuentas; no se hizo el recorrido manual desde el panel. |
| 4 | Registrar empleados, conductores y vehículos | Parcial | CRUD, invitaciones y vinculación existen; el script crea registros ficticios y no sustituye la validación del flujo manual. |
| 5 | Crear ruta y asignar servicio | Parcial | El script persiste ruta, paradas, servicio y asignación pendiente. Falta completar la asignación desde el panel y la respuesta del conductor como demostración end-to-end. |
| 6 | Login de empresa y verificar permisos | Parcial | Portal, permisos de backend y aislamiento tienen implementación y pruebas; no se ejecutó el recorrido en navegador con dos empresas. |
| 7 | Login de conductor | Pendiente | Pantallas y autenticación móvil están implementadas; falta probar el acceso en Expo Go en un teléfono. |
| 8 | Aceptar o rechazar asignación | Parcial | Operaciones de API y pruebas existen; falta comprobar la acción desde el dispositivo Android. |
| 9 | Registrar pasajeros y validar QR | Parcial | El pasajero, el canje/renovación QR y la validación están implementados; falta validar el escaneo con cámara real durante el flujo completo. |
| 10 | GPS real | Pendiente | La integración móvil y API existen; no se ha comprobado ubicación real, permisos ni actualización durante un servicio en teléfono. |
| 11 | Incidencias | Parcial | API, persistencia y pantalla móvil existen; falta probar creación y consulta desde el teléfono. |
| 12 | Reportes y exportación | Parcial | API de reportes y exportación XLSX/PDF están implementadas; falta descargar y abrir los archivos en una aplicación de escritorio durante la demo. |
| 13 | Persistencia | Funciona | `demo-flujo` ejecutó la transacción y confirmó la persistencia del escenario ficticio en PostgreSQL local. |
| 14 | Sincronización offline en dispositivo real | Pendiente | La cola e idempotencia tienen pruebas sin dispositivo; falta modo avión, reconexión y resolución de pendientes en teléfono. |
| 15 | Consistencia entre dispositivos | Pendiente | Las interfaces usan el backend compartido; falta comprobar los cambios en web y Android durante una sesión real de demostración. |

Los pasos pendientes no deben presentarse como verificados. Los pasos parciales
requieren completar los recorridos indicados antes de una demostración que los
muestre como funcionales.
