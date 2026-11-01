# Bloqueos y dependencias externas

## Pendientes de decisión

- No quedan decisiones funcionales pendientes para H2. La vigencia de las
  invitaciones quedó fijada en siete días y se implementó en la migración 017.
- La selección del proveedor de despliegue no bloquea la preparación local de
  H7; cualquier contratación o configuración pública requiere una decisión
  posterior.

## Pendientes de dispositivo o cuenta

- **H5 — dispositivo Android:** el usuario debe abrir la app con Expo Go en un
  teléfono Android y probar inicio de sesión, captura/validación QR, ubicación,
  pérdida y recuperación de red, cola offline y sincronización. Pasos:
  instalar Expo Go desde Google Play, iniciar el backend y la web local en una
  red accesible desde el teléfono, iniciar Expo con `pnpm --filter
  @pb-transporte/mobile start -- --lan`, escanear el QR de Metro, iniciar
  sesión con una cuenta de demostración habilitada, validar un pasajero y
  revisar que los eventos pendientes se confirmen al recuperar conectividad.
  Los permisos Android de cámara y ubicación deben concederse durante la prueba.
- **H5 — dispositivo Android:** para aceptar el hito móvil se requiere probar
  inicio de sesión, cámara/escáner QR, ubicación y pérdida/recuperación de red
  en un teléfono Android real. El desarrollo y typecheck local pueden avanzar.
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
