# Preparación de despliegue

Estado: preparación técnica; no se ha contratado ni configurado ningún
proveedor. La elección de región, dominio, proveedor y presupuesto queda en
manos del propietario. Precios consultados el **2026-11-01**, en USD, sin
impuestos y sujetos a cambios. El coste real depende del tráfico, disponibilidad,
almacenamiento, respaldos, transferencia y retención.

## Arquitectura recomendada

- Una sola instancia de PostgreSQL compartida por los transportistas y clientes.
  Las políticas RLS y las reglas de la API mantienen el aislamiento; no crear
  una base de datos por empresa.
- Backend Fastify en contenedor, accesible mediante HTTPS. La imagen se construye
  desde la raíz del monorepo:

  ```powershell
  docker build -f backend/Dockerfile -t transruta-api .
  ```

- `backend/Dockerfile` usa Node 22 y pnpm 10.18.0, compila TypeScript en una
  etapa de build y en runtime instala solo dependencias de producción. No copia
  `.env`, scripts de pruebas ni las credenciales de migración.
- Variables de ejecución del backend: `DATABASE_URL`, `HOST`, `PORT`,
  `TRUST_PROXY`, `LOGIN_RATE_MAX` y `NODE_ENV`. El contenedor escucha en
  `0.0.0.0`; la plataforma puede inyectar `PORT`. `TRUST_PROXY` permanece en
  `false` por defecto. Activarlo solo detrás de un proxy confiable que establezca
  correctamente las cabeceras de origen; no confiar en cabeceras reenviadas
  desde clientes directos.
- `MIGRATOR_DATABASE_URL` es solo para una ejecución puntual de migraciones con
  un rol separado, nunca se entrega al proceso de la API. Ejecutar `pnpm migrar`
  como paso previo al despliegue con el rol autorizado para DDL. No aplicar
  migraciones automáticamente al iniciar cada réplica.
- Sitio web: construir desde la raíz con
  `pnpm --filter @pb-transporte/web build`; el artefacto está en `web/dist`.
  La web usa rutas `/api`; en producción se debe servir con el backend bajo el
  mismo origen o configurar un proxy HTTPS `/api` hacia el backend. No se ha
  configurado un dominio ni un proxy específico de proveedor.
- Mantener las conexiones dentro de la misma región y limitar el tamaño máximo
  de pool considerando `pool_size × réplicas` y el límite de conexiones del
  PostgreSQL administrado.

## Comparativa de costes

| Componente | Referencia pública | Lectura para Transruta |
|---|---|---|
| Neon PostgreSQL | Free: $0 con cuotas limitadas; Launch por consumo, compute a $0.106/CU-h y almacenamiento a $0.35/GB-mes. Neon publica un ejemplo de alrededor de $15/mes para una base pequeña. | Adecuado para iniciar y escalar por consumo; revisar suspensión por inactividad, límites de la cuota gratuita y restauración según plan. |
| Supabase PostgreSQL | Free: $0, 500 MB; los proyectos gratuitos pueden pausarse tras una semana inactivos. Pro: desde $25/mes, incluye $10 de crédito de compute, suficiente para un proyecto Micro. | Coste base más predecible para un proyecto activo; confirmar coste de compute adicional, backups y retención antes de producción. |
| Railway | Hobby: $5/mes, incluye $5 de uso. Pro: $20/mes con $20 de crédito. Uso de referencia: $10/GB-mes de RAM, $20/vCPU-mes y $0.05/GB de salida. | Sencillo para el contenedor. El coste final depende de recursos; mantener PostgreSQL gestionado y no confundir un servicio Postgres de plantilla con backups/HA contratados. |
| Render | Ofrece servicios gratuitos para pruebas, con limitaciones importantes; su documentación advierte no usarlos en producción. Los servicios pagos dependen del tipo/tamaño elegido en la calculadora y el panel. | Despliegue simple de contenedor y red privada entre servicios; estimar API y PostgreSQL por separado y comprobar retención/backup del plan elegido. |
| Fly.io | Sin cuota de plataforma; una máquina `shared-cpu-1x` de 256 MB cuesta $2.19/mes si está encendida todo el mes. La base PostgreSQL administrada Basic parte de $38/mes más $0.28/GB-mes; el ejemplo oficial de aplicación pequeña suma unos $43.67/mes. | Flexible y regional; la base administrada es una parte importante del coste. Revisar región, volúmenes y alta disponibilidad. |
| Vercel (web) | Hobby: $0/mes; Pro: $20/mes, más uso por encima de cuotas. | Opción para `web/dist`; para este monorepo usar raíz del repo, build `pnpm --filter @pb-transporte/web build` y output `web/dist`. Requiere proxy `/api` a un backend accesible por HTTPS. |

Estos importes no son cotizaciones ni presupuestos de Transruta. No se ha elegido
una combinación definitiva. Antes de contratar, estimar usuarios concurrentes,
frecuencia GPS, tamaño de base y egreso; confirmar regiones, cuotas, impuestos,
backups automáticos, recuperación puntual, soporte, límites de conexiones y
condiciones de los tiers gratuitos.

## Configuración y operación

- Los ejemplos de variables están en [backend/.env.example](../backend/.env.example).
  Copiarlo solo a un `.env` local ignorado por Git; en hosting, cargar los
  secretos desde el gestor de variables del proveedor. No versionar URLs reales
  ni reutilizar el rol de migración como `DATABASE_URL`.
- Para ejecución local se conservan `HOST=127.0.0.1`, `PORT=3000` y
  `TRUST_PROXY=false`. El contenedor usa `HOST=0.0.0.0`; en hosting respetar el
  puerto inyectado por la plataforma.
- La prueba de salud está disponible en `/api/salud`. Configurar el health check
  del proveedor para esa ruta y no usar el endpoint como prueba de disponibilidad
  de la base si se necesita comprobar dependencias externas.
- Mantener TLS entre aplicación y PostgreSQL según lo exija el proveedor. Guardar
  backups con retención acordada y ensayar restauraciones periódicas en un
  entorno aislado antes de confiar en ellos. No restaurar sobre producción como
  prueba.
- Los registros de aplicación no deben incluir tokens, QR, credenciales ni datos
  personales innecesarios. Configurar alertas para errores de migración,
  agotamiento de conexiones, latencia y almacenamiento.
- Aún se requiere elegir proveedor y dominio, configurar variables/secretos,
  proxy de `/api`, límites y backups, y validar un despliegue real. Ninguna
  cuenta, servicio ni recurso externo se creó en este hito.

## Fuentes oficiales consultadas

- [Neon — precios](https://neon.com/pricing)
- [Supabase — precios](https://supabase.com/pricing)
- [Railway — precios](https://railway.com/pricing)
- [Render — planes gratuitos](https://render.com/docs/free)
- [Render — servicios web y puertos](https://render.com/docs/web-services)
- [Render — PostgreSQL administrado](https://render.com/docs/postgresql)
- [Fly.io — precios y ejemplos de máquinas/Postgres](https://fly.io/docs/about/pricing/)
- [Vercel — precios](https://vercel.com/pricing)
