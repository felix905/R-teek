// Crea datos de DEMOSTRACION ficticios (identificados como tales) en la base de desarrollo.
// Dos empresas (cliente y transportista) y un usuario por empresa. Ejecutar una sola vez.
import pg from "pg";
import { ponerClaveDesarrollo, CUENTAS_DEMO, validarEntornoDesarrollo } from "./dev-clave.js";

const url = validarEntornoDesarrollo();

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.plataforma','on',true)");

  const ya = await client.query("SELECT 1 FROM empresas WHERE identificador_fiscal IN ('DEMO-CLIENTE','DEMO-TRANSPORTISTA')");
  if (ya.rowCount) {
    const total = await ponerClaveDesarrollo(client, CUENTAS_DEMO);
    await client.query("COMMIT");
    console.log(`Los datos de demostracion ya existen; se actualizó la clave de ${total} cuenta(s) demo.`);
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
    const total = await ponerClaveDesarrollo(client, CUENTAS_DEMO);
    await client.query("COMMIT");

    console.log("Datos de demostracion creados (ficticios):");
    console.log("  supervisor@demo.invalid   -> ve Empleados  (empresa cliente)");
    console.log("  coordinador@demo.invalid  -> ve Vehiculos y Conductores (transportista)");
    console.log(`  Clave de ambas cuentas: 12345678 (${total} cuentas actualizadas)`);
  }
} catch (e) {
  await client.query("ROLLBACK");
  console.error("FALLO (sin cambios):", e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await client.end();
}
