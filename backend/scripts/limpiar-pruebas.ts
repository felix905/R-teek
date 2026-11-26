// Borra datos de PRUEBA huerfanos (empresas TEST-*, usuarios @test.invalid) de la base de desarrollo.
// Ejecutar solo cuando no haya pruebas corriendo. Usa el dueño de las tablas y restituye FORCE RLS.
import pg from "pg";

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  console.error("Falta MIGRATOR_DATABASE_URL");
  process.exit(1);
}

const tablas = [
  "auditoria", "empleado_qr", "empleados", "vehiculos", "conductor_transportista", "conductores",
  "acuerdos_transporte", "sesiones", "usuario_roles", "membresias", "credenciales", "usuarios",
  "empresa_capacidades", "empresas",
];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.plataforma','on',true)");
  for (const t of tablas) await client.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);

  const emp = "SELECT id FROM empresas WHERE identificador_fiscal LIKE 'TEST-%'";
  const usr = "SELECT id FROM usuarios WHERE email LIKE '%@test.invalid'";
  const cond = (
    await client.query(`SELECT DISTINCT conductor_id FROM conductor_transportista WHERE empresa_transportista_id IN (${emp})`)
  ).rows.map((r) => r.conductor_id as string);

  const pasos: [string, string, unknown[]?][] = [
    ["auditoria", `empresa_id IN (${emp}) OR actor_usuario_id IN (${usr})`],
    ["empleado_qr", `empresa_id IN (${emp})`],
    ["empleados", `empresa_id IN (${emp})`],
    ["vehiculos", `empresa_id IN (${emp})`],
    ["conductor_transportista", `empresa_transportista_id IN (${emp})`],
    ["acuerdos_transporte", `empresa_cliente_id IN (${emp}) OR empresa_transportista_id IN (${emp})`],
    ["sesiones", `usuario_id IN (${usr})`],
    ["usuario_roles", `usuario_id IN (${usr})`],
    ["membresias", `usuario_id IN (${usr}) OR empresa_id IN (${emp})`],
    ["credenciales", `usuario_id IN (${usr})`],
    ["usuarios", "email LIKE '%@test.invalid'"],
    ["empresa_capacidades", `empresa_id IN (${emp})`],
    ["empresas", "identificador_fiscal LIKE 'TEST-%'"],
  ];
  for (const [t, donde] of pasos) {
    const r = await client.query(`DELETE FROM ${t} WHERE ${donde}`);
    console.log(`${t}: ${r.rowCount} filas`);
  }
  if (cond.length) {
    const r = await client.query("DELETE FROM conductores WHERE id = ANY($1::uuid[])", [cond]);
    console.log(`conductores: ${r.rowCount} filas`);
  }

  for (const t of tablas) await client.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  await client.query("COMMIT");
  console.log("Limpieza terminada; RLS forzada restituida.");
} catch (e) {
  await client.query("ROLLBACK");
  console.error("FALLO (sin cambios):", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await client.end();
}
