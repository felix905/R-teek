El contexto funcional completo está en `docs/contexto-maestro.md` y debe leerse antes de diseñar o programar.

## Reglas de seguridad para el agente
- Nunca leas, imprimas ni modifiques backend\.env ni archivos en C:\Users\arnal\.pb-secretos.
- Nunca toques pg_hba.conf ni la configuración del servicio PostgreSQL.
- Para variables de entorno, usa solo .env.example con valores de ejemplo.
- No ejecutes operaciones destructivas (borrar datos, git reset --hard, push --force) sin pedirme autorización.
- Mi terminal es PowerShell 5.1: no uses && ; usa ; o líneas separadas.
- Haz commits pequeños y pregúntame antes de cada commit.
- No declares algo terminado sin ejecutar typecheck y pruebas, y muéstrame la salida real.