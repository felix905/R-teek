// Crea datos de DEMOSTRACION ficticios (identificados como tales) en la base de desarrollo.
// Dos empresas (cliente y transportista) y un usuario por empresa. Ejecutar una sola vez.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { hashPassword } from "../src/auth.js";

const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  console.error("Falta MIGRATOR_DATABASE_URL");
  process.exit(1);
}

const clave = `Demo-${randomBytes(9).toString("base64url")}`;
const hash = await hashPassword(clave);

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.plataforma','on',true)");

  const ya = await client.query("SELECT 1 FROM empresas WHERE identificador_fiscal IN ('DEMO-CLIENTE','DEMO-TRANSPORTISTA')");
  if (ya.rowCount) {
    console.log("Los datos de demostracion ya existen. No se hizo nada.");
    await client.query("ROLLBACK");
  } else {
    const empresa = async (razon: string, fiscal: string, cap: string) => {
      const id = (
        await client.query(
          "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
          [razon, fiscal],
        )
      ).rows[0].id as string;
      await client.query("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,$2)", [id, cap]);
      return id;
    };
    const usuario = async (email: string, nombre: string, empresaId: string, rol: string) => {
      const id = (
        await client.query("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [email, nombre])
      ).rows[0].id as string;
      await client.query("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [id, hash]);
      await client.query("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [empresaId, id]);
      await client.query(
        "INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre = $3",
        [id, empresaId, rol],
      );
    };

    const cliente = await empresa("Demo Cliente (ficticia)", "DEMO-CLIENTE", "cliente");
    const transp = await empresa("Demo Transportista (ficticia)", "DEMO-TRANSPORTISTA", "transportista");
    await usuario("supervisor@demo.invalid", "Supervisor Demo (ficticio)", cliente, "supervisor_empresa_cliente");
    await usuario("coordinador@demo.invalid", "Coordinador Demo (ficticio)", transp, "coordinador_transporte");
    await client.query("COMMIT");

    console.log("Datos de demostracion creados (ficticios):");
    console.log("  supervisor@demo.invalid   -> ve Empleados  (empresa cliente)");
    console.log("  coordinador@demo.invalid  -> ve Vehiculos y Conductores (transportista)");
    console.log(`  Clave de ambos: ${clave}`);
  }
} catch (e) {
  await client.query("ROLLBACK");
  console.error("FALLO (sin cambios):", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await client.end();
}
