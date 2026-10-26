// Desactiva (no borra) los usuarios ficticios creados por error y los usuarios de pruebas (@test.invalid).
// Por defecto es una SIMULACION: lista lo que cambiaria. Para aplicar: --aplicar
// Uso (desde la carpeta backend):
//   node --env-file=.env --import tsx scripts/desactivar-usuarios-ficticios.ts
//   node --env-file=.env --import tsx scripts/desactivar-usuarios-ficticios.ts --aplicar
import pg from "pg";

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  console.error("Falta MIGRATOR_DATABASE_URL");
  process.exit(1);
}
const aplicar = process.argv.includes("--aplicar");

// Cuentas que nunca se tocan.
const PROTEGIDOS = ["felixska311@gmail.com"];
// Correos ficticios conocidos (en minusculas).
const FICTICIOS = ["14674905", "tucorreo@real.com", "tu_correo_verdadero", "tu-correo@dominio.com", "tu_correo_real"];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.plataforma','on',true)");

  const prot = await client.query("SELECT email, estado FROM usuarios WHERE lower(email) = ANY($1)", [PROTEGIDOS]);
  if (prot.rowCount !== PROTEGIDOS.length) {
    throw new Error("No se encontro la cuenta protegida; se cancela por seguridad.");
  }

  const objetivo = await client.query(
    `SELECT id, email, nombre, estado FROM usuarios
      WHERE (lower(email) = ANY($1) OR lower(email) LIKE '%@test.invalid')
        AND lower(email) <> ALL($2)
        AND estado <> 'inactivo'
      ORDER BY created_at`,
    [FICTICIOS, PROTEGIDOS],
  );
  console.log(aplicar ? "APLICANDO sobre:" : "SIMULACION (no se cambia nada). Afectaria a:");
  console.table(objetivo.rows.map((r) => ({ email: r.email, nombre: r.nombre, estado: r.estado })));

  if (objetivo.rowCount === 0) {
    console.log("Nada que desactivar.");
    await client.query("ROLLBACK");
  } else if (!aplicar) {
    await client.query("ROLLBACK");
    console.log("Para aplicar, vuelve a ejecutar agregando --aplicar al final del comando.");
  } else {
    const ids = objetivo.rows.map((r) => r.id as string);
    const u = await client.query("UPDATE usuarios SET estado = 'inactivo' WHERE id = ANY($1::uuid[])", [ids]);
    const s = await client.query(
      "UPDATE sesiones SET revocada_en = now() WHERE usuario_id = ANY($1::uuid[]) AND revocada_en IS NULL",
      [ids],
    );
    await client.query("COMMIT");
    console.log(`Usuarios desactivados: ${u.rowCount}. Sesiones revocadas: ${s.rowCount}.`);
  }
} catch (e) {
  await client.query("ROLLBACK").catch(() => undefined);
  console.error("FALLO:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await client.end();
}
