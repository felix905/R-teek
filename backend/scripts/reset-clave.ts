// Restablece la clave de un usuario existente. La nueva clave va al portapapeles (no se imprime).
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { hashPassword } from "../src/auth.js";

const [email] = process.argv.slice(2);
const url = process.env.MIGRATOR_DATABASE_URL;
if (!email || !url) {
  console.error("Uso: reset-clave.ts correo@dominio.com  (requiere MIGRATOR_DATABASE_URL)");
  process.exit(1);
}

const clave = randomBytes(18).toString("base64url");
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.plataforma','on',true)");
  const u = await client.query("SELECT id FROM usuarios WHERE lower(email) = lower($1)", [email]);
  if (!u.rows[0]) throw new Error("No existe un usuario con ese correo");
  const id = u.rows[0].id as string;
  await client.query(
    `INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)
     ON CONFLICT (usuario_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, intentos_fallidos = 0, bloqueado_hasta = NULL, actualizado_en = now()`,
    [id, await hashPassword(clave)],
  );
  await client.query("UPDATE sesiones SET revocada_en = now() WHERE usuario_id = $1 AND revocada_en IS NULL", [id]);
  const copia = spawnSync("clip", { input: clave });
  if (copia.error || copia.status !== 0) {
    throw new Error("No se pudo copiar la clave al portapapeles; no se aplicaron cambios");
  }
  await client.query("COMMIT");
  console.log("Clave restablecida. Esta en el portapapeles: guardala ahora en tu gestor.");
} catch (e) {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    console.error("No se pudo revertir la transaccion:", rollbackError instanceof Error ? rollbackError.message : rollbackError);
  }
  console.error("FALLO (sin cambios):", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await client.end();
}