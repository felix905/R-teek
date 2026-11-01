# Bloqueos y dependencias externas

## Pendientes de decisión

- **H2 — vigencia de invitaciones:** falta definir el plazo exacto de caducidad.
  La invitación será de un solo uso y tendrá expiración obligatoria; no fijar el
  valor definitivo hasta resolverlo. H3 no depende de invitaciones y su
  migración 013 usa únicamente objetos de 001–011; la migración 012 posterior
  deberá permanecer independiente de H3.

## Pendientes de dispositivo o cuenta

- **H5 — autorización de dependencias:** `mobile/` solo contiene el marcador
  inicial y no hay Expo, Expo Router, SQLite, SecureStore ni React Native en el
  lockfile. No se puede construir ni validar una app Expo sin añadir e instalar
  esas dependencias. La regla vigente prohíbe instalarlas sin autorización; H5
  queda bloqueado hasta autorizar su incorporación. No se cambió
  `node-linker`: la configuración actual no usa hoisting y su necesidad debe
  probarse con Metro una vez aprobadas las dependencias.
- **H5 — dispositivo Android:** para aceptar el hito móvil se requiere probar
  inicio de sesión, cámara/escáner QR, ubicación y pérdida/recuperación de red
  en un teléfono Android real. El desarrollo y typecheck local pueden avanzar.
- **H5 — cuenta de Expo:** no se necesita para ejecutar Expo Go localmente; sí
  será necesaria si se solicita compilar o publicar con EAS bajo una cuenta.

## Decisiones no requeridas para los hitos actuales

- El proveedor de hosting se compara en H7 sin contratar ni configurar
  servicios. La elección y credenciales del despliegue público quedan para una
  autorización posterior.
- **H7 — validación de contenedor:** este entorno no tiene el comando `docker`
  instalado (`docker` no se reconoce en PowerShell), por lo que no se pudo
  construir ni ejecutar la imagen. Se validará con Docker disponible; mientras
  tanto, se comprueba la compilación TypeScript local y el build web.
