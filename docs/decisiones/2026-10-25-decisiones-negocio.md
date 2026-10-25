# Decisiones de negocio - PB Transporte (2026-10-25)

1. Reabordaje: SI. Un empleado puede abordar, bajar y volver a abordar en el mismo servicio. Cada evento se registra con fecha, hora, servicio, empleado y dispositivo. Se distingue nuevo abordaje de duplicado accidental. Los reportes no cuentan dos veces al mismo empleado.
2. QR: estatico por empleado, impreso o en telefono, con revocacion y renovacion. No contiene datos personales. Se valida empleado, servicio y empresa. Offline usa datos sincronizados y deja validaciones pendientes de confirmacion.
3. Clientes con varias transportistas: SI, simultaneamente, con servicios, rutas, empleados y asignaciones definidos por cada relacion contractual.
4. Conductor en varias transportistas: SI, si lo autorizan. Identidad unica y relacion propia con cada transportista; datos y permisos delimitados por empresa.
5. Suscripcion: la paga la empresa transportista (B2B). El clliente podra contratar modulos propios en el futuro. Sin doble facturacion ni cobros automaticos hasta definir condiciones comerciales.
6. Zona horaria inicial: America/Caracas. Guardar en UTC y mostrar segun la zona configurada por operacion; otros paises usaran su propia zona.
