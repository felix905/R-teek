import { isIP } from "node:net";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { hashPassword } from "../src/auth.js";

export const CLAVE_DESARROLLO = "12345678";
export const CUENTAS_DEMO = ["supervisor@demo.invalid", "coordinador@demo.invalid"] as const;
export const CUENTA_PRINCIPAL = "felixska311@gmail.com";
const BASE_DESARROLLO = "pb_transporte_dev";
const CORREOS_DESARROLLO = [...CUENTAS_DEMO, CUENTA_PRINCIPAL];

export function validarEntornoDesarrollo(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NODE_ENV?.toLowerCase() === "production") {
    throw new Error("El cambio de claves de desarrollo está prohibido en producción.");
  }

  const connectionString = env.MIGRATOR_DATABASE_URL;
  if (!connectionString) throw new Error("Falta MIGRATOR_DATABASE_URL.");

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("MIGRATOR_DATABASE_URL debe ser una URL PostgreSQL para validar el host local.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("MIGRATOR_DATABASE_URL debe usar PostgreSQL.");
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const esLocal = host === "localhost" || host === "::1"
    || (isIP(host) === 4 && host.startsWith("127."));
  if (!esLocal) throw new Error("El cambio de claves se permite únicamente en un host de base de datos local.");

  const base = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (base !== BASE_DESARROLLO) {
    throw new Error(`El cambio de claves se limita a la base local ${BASE_DESARROLLO}.`);
  }

  return connectionString;
}

export async function ponerClaveDesarrollo(c: pg.PoolClient | pg.Client, correos: readonly string[] = CORREOS_DESARROLLO) {
  const hash = await hashPassword(CLAVE_DESARROLLO);
  const r = await c.query(
    `INSERT INTO credenciales (usuario_id, password_hash)
     SELECT u.id, $1 FROM usuarios u WHERE lower(u.email) = ANY($2::text[])
     ON CONFLICT (usuario_id) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           intentos_fallidos = 0,
           bloqueado_hasta = NULL,
           actualizado_en = now()
     RETURNING usuario_id`,
    [hash, correos.map((email) => email.toLowerCase())],
  );
  if (!r.rowCount) throw new Error("No se encontró ninguna cuenta de desarrollo autorizada.");

  await c.query(
    `UPDATE sesiones s SET revocada_en = now()
       FROM usuarios u
      WHERE s.usuario_id = u.id
        AND lower(u.email) = ANY($1::text[])
        AND s.revocada_en IS NULL`,
    [correos.map((email) => email.toLowerCase())],
  );
  return r.rowCount;
}

async function main() {
  const connectionString = validarEntornoDesarrollo();
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.plataforma','on',true)");
    const total = await ponerClaveDesarrollo(client);
    await client.query("COMMIT");
    console.log(`Clave de desarrollo aplicada a ${total} cuenta(s) local(es).`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error("No se pudo aplicar la clave de desarrollo:", error instanceof Error ? error.message : "error desconocido");
    process.exitCode = 1;
  });
}
