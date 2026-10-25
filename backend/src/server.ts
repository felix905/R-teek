import Fastify from "fastify";
import { Pool } from "pg";

const app = Fastify({ logger: true });
const databaseUrl = process.env.DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : undefined;

const healthHandler = async () => {
  if (!pool) {
    return { estado: "ok", base: "no_configurada" };
  }

  try {
    await pool.query("SELECT 1");
    return { estado: "ok", base: "ok" };
  } catch (error) {
    const details =
      error instanceof Error
        ? { name: error.name, code: "code" in error ? error.code : undefined }
        : { name: "UnknownError" };
    app.log.error({ error: details }, "PostgreSQL health check failed");
    return { estado: "ok", base: "error" };
  }
};

app.get("/salud", healthHandler);
app.get("/api/salud", healthHandler);

app.addHook("onClose", async () => {
  await pool?.end();
});

try {
  await app.listen({ host: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT ?? 3000) });
} catch (error) {
  const details =
    error instanceof Error
      ? { name: error.name, code: "code" in error ? error.code : undefined }
      : { name: "UnknownError" };
  app.log.error({ error: details }, "Failed to start backend");
  process.exitCode = 1;
}
