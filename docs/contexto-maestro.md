# CONTEXTO MAESTRO: PB TRANSPORTE (version condensada)

## 1. Mision
Plataforma SaaS multiempresa de coordinacion y control de transporte de personal para Inversiones PB 2018 C.A., comercializable luego a otras empresas. Producto completo, con base de datos real, desplegado en internet y probable desde PC y celular. No se declara terminada una funcion solo porque exista su interfaz o compile.

## 2. Forma de trabajo
- El propietario decide el producto, aprueba gastos y operaciones destructivas, y controla repo, dominios, cuentas y credenciales.
- Terminal: Warp con PowerShell 5.1 (sin &&).
- No inventar resultados de comandos ni afirmar pruebas no realizadas.
- Cambios pequenos, versionados en Git, con commit solo tras aprobacion.

## 3. Objetivo comercial
Primer caso: Inversiones PB 2018 C.A. Coordinar transporte de empleados de varias empresas clientes: rutas, asignaciones, pasajeros, GPS, validacion por QR, incidencias y reportes. Cada cliente con su informacion y permisos. Nuevos clientes sin crear una aplicacion nueva. No inventar clientes, ventas, metricas ni testimonios.

## 4. Componentes
A. Sitio web comercial: producto, funciones, beneficios, planes y precios configurables, solicitud de demo, formulario de contacto funcional con backend real, privacidad y terminos, responsive, accesible, SEO basico.
B. Panel administrativo: empresas clientes, usuarios, roles y permisos, conductores, vehiculos, empleados, rutas y paradas, servicios, asignacion y reasignacion, aceptacion o rechazo, GPS e historico, incidencias, reportes y exportacion, auditoria, administracion SaaS con permisos de plataforma.
C. Portal de empresa cliente: empleados propios, QR, servicios y reportes autorizados, usuarios propios si se permite. Un supervisor no ve datos de otras empresas ni modifica asignaciones sin autorizacion.
D. App Android para conductores: login, servicios asignados, ruta, horario, destino y pasajeros, aceptar o rechazar, notificaciones, registro de pasajeros, escaneo QR, incidencias, GPS durante servicios, historial, almacenamiento local, modo offline y sincronizacion. APK probado en celular real.
E. Backend y base de datos unicos para todas las interfaces.

## 5. Reglas de negocio
Roles minimos: 1) Administrador general, 2) Supervisor de empresa cliente (solo su empresa), 3) Coordinador de transporte, 4) Conductor (solo sus servicios). Los permisos se validan en el backend.
Rutas y asignaciones: rutas fijas, horarios habituales, horas extraordinarias, variacion de pasajeros, servicios no planificados, traslados especiales a otras ciudades, asignacion de conductor y vehiculo, salida y llegada prevista, aceptacion o rechazo, alertas al coordinador, reasignacion rapida, historial de modificaciones.
QR y pasajeros: cada empleado tiene identificador y QR unico. Control de duplicados y validacion empleado-servicio-empresa. Funciona impreso o en pantalla. Offline: datos previamente sincronizados, operaciones guardadas localmente, resolucion de conflictos al reconectar.
GPS: seguimiento con conectividad, ultima posicion, recorridos historicos, almacenamiento local sin conexion y sincronizacion posterior, indicadores de conectividad y antiguedad. Nunca mostrar posiciones antiguas como actuales.
Incidencias: rechazos, retrasos, accidentes, problemas con pasajeros, cambios de ruta, fallos operativos, observaciones. Reportes filtrables por empresa, conductor, vehiculo, ruta, fecha, servicio y tipo; exportacion a Excel y PDF.

## 6. Tecnologias
Conservar lo existente: pnpm monorepo, Node + TypeScript + Fastify, React + Vite + TypeScript, Expo/React Native, PostgreSQL, Git, Docker si ayuda, HTTPS. Documentar decisiones con costes y limitaciones.

## 7. Base de datos
Entidades: empresas, usuarios, roles y permisos, conductores, vehiculos, empleados, rutas, paradas, servicios, asignaciones, pasajeros por servicio, validaciones QR, posiciones GPS, incidencias, notificaciones, eventos de sincronizacion, auditoria, planes y suscripciones. Relaciones, restricciones, indices y migraciones versionadas. Persistencia real en PostgreSQL. Datos de prueba identificados como tales.

## 8. Despliegue
Desarrollar y probar local; probar en PC y celular; generar APK; desplegar web, backend y base; verificar desde internet; preparar demo. Comparar hosting con costes mensuales antes de contratar. Incluir dominio, DNS, HTTPS, variables seguras, migraciones de produccion, copias de seguridad y pruebas de restauracion, logs, monitorizacion, procedimiento de actualizacion.

## 9. Seguridad
Sin secretos en el codigo; .env.example documentado. Contrasenas protegidas, autenticacion segura, autorizacion en backend, aislamiento multiempresa, validacion de entradas, auditoria, control de acceso a archivos y reportes, limite de solicitudes, copias de seguridad, errores sin informacion sensible. No usar datos reales de empleados hasta verificar controles.

## 10. Flujo de demostracion a inversores
1 Sitio publico. 2 Login admin. 3 Crear empresa y usuarios. 4 Registrar empleados, conductores y vehiculos. 5 Crear ruta y asignar servicio. 6 Login de empresa y verificar permisos. 7 Login de conductor. 8 Aceptar o rechazar asignacion. 9 Registrar pasajeros y validar QR. 10 GPS real. 11 Incidencias. 12 Reportes y exportacion. 13 Persistencia. 14 Sincronizacion offline en dispositivo real. 15 Consistencia entre dispositivos. Cuentas y datos de demo identificados como ficticios. No presentar simulaciones como capacidades reales.
