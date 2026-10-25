import { buildApp } from "./app.js";
import { pool } from "./db.js";

const app = await buildApp({ loginMax: Number(process.env.LOGIN_RATE_MAX ?? 5), logger: true });

app.addHook("onClose", async () => {
  await pool.end();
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
