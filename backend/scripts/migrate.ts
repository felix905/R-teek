import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  console.error("Falta MIGRATOR_DATABASE_URL");
  process.exit(1);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

const client = new pg.Client({ connectionString: url });
await client.connect();

try {
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (nombre text PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())",
  );
  const hechas = new Set(
    (await client.query("SELECT nombre FROM schema_migrations")).rows.map((r) => r.nombre as string),
  );
  for (const f of files) {
    if (hechas.has(f)) {
      console.log(`omitida  ${f}`);
      continue;
    }
    await client.query("BEGIN");
    try {
      await client.query(readFileSync(join(dir, f), "utf8"));
      await client.query("INSERT INTO schema_migrations (nombre) VALUES ($1)", [f]);
      await client.query("COMMIT");
      console.log(`aplicada ${f}`);
    } catch (e) {
      await client.query("ROLLBACK");
      console.error(`FALLO ${f}:`, e instanceof Error ? e.message : e);
      process.exitCode = 1;
      break;
    }
  }
} finally {
  await client.end();
}
