# Bloqueos y dependencias externas

## Pendientes de decisión

- No quedan decisiones funcionales pendientes para H2. La vigencia de las
  invitaciones quedó fijada en siete días y se implementó en la migración 017.
- La selección del proveedor de despliegue no bloquea la preparación local de
  H7; cualquier contratación o configuración pública requiere una decisión
  posterior.

## Pendientes de dispositivo o cuenta

- **H5 — dispositivo Android:** para aceptar el hito móvil, instalar Expo Go
  desde Google Play; en PowerShell, definir
  `$env:EXPO_PUBLIC_API_URL = "http://<IP_LAN_DEL_PC>:3000"` con la IP del
  equipo que ejecuta el backend (no `localhost` del teléfono); iniciar el
  backend accesible desde la LAN; ejecutar
  `pnpm --filter @pb-transporte/mobile exec expo start --lan`; escanear el QR
  de Metro; iniciar sesión con una cuenta invitada; probar respuesta de
  asignación, estados, QR autorizado e inválido, GPS durante el traslado, modo
  avión y sincronización al recuperar red. Conceder permisos de cámara,
  ubicación en primer plano y segundo plano. El entorno de desarrollo y sus
  builds no sustituyen esa prueba real.
- **H5 — cuenta de Expo:** no se necesita para ejecutar Expo Go localmente; sí
  será necesaria si se solicita compilar o publicar con EAS bajo una cuenta.
  Si se autoriza EAS: iniciar sesión con la cuenta propietaria mediante
  `eas login`, confirmar el proyecto y su identificador, configurar credenciales
  de Android y lanzar el build de prueba; no guardar credenciales en el repo.

## Decisiones no requeridas para los hitos actuales

- El proveedor de hosting se compara en H7 sin contratar ni configurar
  servicios. La elección y credenciales del despliegue público quedan para una
  autorización posterior.
- **H7 — validación de contenedor:** este entorno no tiene el comando `docker`
  instalado (`docker` no se reconoce en PowerShell), por lo que no se pudo
  construir ni ejecutar la imagen. Se validará con Docker disponible; mientras
  tanto, se comprueba la compilación TypeScript local y el build web.
