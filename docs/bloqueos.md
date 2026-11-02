# Bloqueos y dependencias externas

## Pendientes de decisión

- No quedan decisiones funcionales pendientes para H2. La vigencia de las
  invitaciones quedó fijada en siete días y se implementó en la migración 017.
- La selección del proveedor de despliegue no bloquea la preparación local de
  H7; cualquier contratación o configuración pública requiere una decisión
  posterior.

## Pendientes de dispositivo o cuenta

- **H5 — aceptación en Android físico:** requiere el teléfono del propietario.
  1. Conectar teléfono y PC a la misma red Wi-Fi; instalar Expo Go desde Google
     Play.
  2. En una terminal PowerShell del PC, iniciar el backend escuchando en LAN:
     `$env:HOST = "0.0.0.0"`; `$env:PORT = "3000"`; ejecutar
     `pnpm --filter @pb-transporte/backend dev`.
  3. En otra terminal, sustituir el marcador por la IPv4 privada del PC,
     establecer `$env:EXPO_PUBLIC_API_URL = "http://<IP_LAN_DEL_PC>:3000"` y
     ejecutar `pnpm --filter @pb-transporte/mobile exec expo start --lan`.
     Esta variable debe definirse antes de iniciar Metro. Si el firewall de
     Windows pregunta, permitir Node solo en la red privada de confianza.
  4. En el teléfono, abrir Expo Go y escanear el QR que muestra Metro. Si no
     conecta, abrir `http://<IP_LAN_DEL_PC>:3000/salud` desde el navegador del
     teléfono y revisar que PC/teléfono siguen en la misma red.
  5. Con una cuenta ficticia de conductor, aceptar/rechazar una asignación
     pendiente; avanzar salida, en curso y llegada; comprobar que no aparecen
     servicios de otra empresa.
  6. Permitir cámara; escanear un QR autorizado, inválido y revocado en
     secuencia de abordaje/descenso; verificar el resultado del servidor y no
     dar por confirmado un QR mientras esté sin conexión.
  7. Permitir ubicación en primer plano y segundo plano; iniciar GPS solo en
     un servicio activo; comprobar la última posición en el portal web, cambiar
     de app/bloquear pantalla y confirmar que muestra hora y antigüedad.
  8. Activar modo avión; encolar un cambio de estado, una validación y una
     incidencia; confirmar `pendiente de confirmación`; desactivar modo avión,
     sincronizar y verificar una sola operación por clave en backend. Probar
     también una transición 4xx y eliminarla solo tras la confirmación explícita.
  9. Con una cuenta ficticia de empleado, mostrar el QR, renovarlo y comprobar
     que el código anterior deja de validar y el nuevo sí.
  10. Con una cuenta ficticia cliente, solicitar un traslado; desde web
      aceptarlo y crear el servicio; verificar estado y última ubicación desde
      la pantalla móvil del cliente.
  11. Cerrar sesión y comprobar que la app vuelve a Login; abrir de nuevo y
      verificar la restauración de sesión segura y del perfil correcto.
  Los APK/exportaciones y pruebas unitarias no sustituyen estas comprobaciones
  de cámara, GPS, SecureStore, conectividad y ciclo de vida Android.
- **H6 — carné impreso:** en un navegador de escritorio, entrar como supervisor
  cliente, abrir Empleados, emitir el carné de un empleado de su empresa y
  probar «Imprimir carné» con vista previa y una impresora. Confirmar que el QR
  anterior ya no valida y que se puede escanear el nuevo. La generación del
  QR y el build web están verificados, pero esta prueba de navegador/impresora
  real no se ha ejecutado.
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
