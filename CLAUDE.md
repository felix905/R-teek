# Transruta / PB Transporte: instrucciones para el agente

## Contexto
- Producto: plataforma SaaS multiempresa de transporte de personal. Léelo antes de diseñar o programar: docs/contexto-maestro.md.
- Decisiones de negocio: docs/decisiones/. Modelo de datos: docs/modelo-de-datos.md.
- Stack: pnpm monorepo, Fastify + PostgreSQL con RLS forzada, React + Vite, Expo (pendiente).
- Ruta del proyecto: H:\proyectos\transruta. Terminal: PowerShell 5.1, sin && (usa ; o líneas separadas).
- Base de desarrollo local: pb_transporte_dev. Es desechable: se pueden correr migraciones y pruebas.

## Forma de trabajo
- Trabaja por hitos. Haz commits locales pequeños sin preguntar uno por uno.
- Al terminar cada hito ejecuta migrar, typecheck y pruebas, y muestra la salida real.
- Espera mi aprobación antes de cualquier git push.
- No declares algo terminado sin esa salida real.
- Informes cortos: qué hiciste, qué salió, qué sigue.

## Secretos
- Puedes ejecutar comandos que usen backend\.env (migrar, pruebas, servidor), pero no imprimas ni copies su contenido a otros archivos o a la conversación.
- No leas ni toques C:\Users\arnal\.pb-secretos: contiene la clave de administración de PostgreSQL.
- Nunca pongas secretos en el código ni en archivos versionados. Variables nuevas solo en .env.example con valores de ejemplo.

## Prohibido sin mi autorización expresa
- Tocar pg_hba.conf, la configuración del servicio PostgreSQL o los roles pb_migrator y pb_app (salvo migraciones del repositorio).
- git push, git push --force, git reset --hard.
- Borrar datos fuera de las pruebas.
- Contratar o configurar servicios de pago.