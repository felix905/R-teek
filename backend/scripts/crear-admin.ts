import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { hashPassword } from "../src/auth.js";

const [email, nombre] = process.argv.slice(2);
const url = process.env.MIGRATOR_DATABASE_URL;
if (!email || !nombre || !url) {
  console.error('Uso: pnpm crear-admin correo@dominio.com "Nombre Apellido"  (requiere MIGRATOR_DATABASE_URL)');
  process.exit(1);
}

const clave = randomBytes(18).toString("base64url");
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.plataforma','on',true)");
  const u = await client.query("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [email, nombre]);
  const id = u.rows[0].id as string;
  await client.query("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [id, await hashPassword(clave)]);
  await client.query(
    "INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE nombre = 'administrador_general'",
    [id],
  );
  await client.query("COMMIT");
  spawnSync("clip", { input: clave });
  console.log("Administrador creado. La clave esta en el portapapeles: guardala ahora en tu gestor.");
} catch (e) {
  await client.query("ROLLBACK");
  console.error("FALLO:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await client.end();
}
