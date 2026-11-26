import { pathToFileURL } from "node:url";
import pg from "pg";
import { hashPassword, hashToken, nuevoToken } from "../src/auth.js";
import { CUENTAS_DEMO, ponerClaveDesarrollo, validarEntornoDesarrollo } from "./dev-clave.js";

const CUENTAS_FLUJO = [
  ...CUENTAS_DEMO,
  "admin@demo.invalid",
  "conductor@demo.invalid",
  "empleado@demo.invalid",
] as const;

async function main() {
  const connectionString = validarEntornoDesarrollo();
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.plataforma','on',true)");

    const empresa = async (nombre: string, identificador: string, capacidad: string) => {
      const actual = await client.query("SELECT id FROM empresas WHERE identificador_fiscal=$1", [identificador]);
      let id = actual.rows[0]?.id as string | undefined;
      if (id) {
        const demo = await client.query("SELECT es_demo FROM empresas WHERE id=$1", [id]);
        if (demo.rows[0]?.es_demo !== true) {
          throw new Error(`La empresa ${identificador} existe y no está marcada como demo.`);
        }
      } else {
        const creada = await client.query(
          `INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo)
           VALUES ($1,$2,'VE',true) RETURNING id`,
          [nombre, identificador],
        );
        id = creada.rows[0].id as string;
      }
      await client.query(
        "INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,$2) ON CONFLICT DO NOTHING",
        [id, capacidad],
      );
      return id;
    };

    const usuario = async (email: string, nombre: string, empresaId: string, rol: string) => {
      const existente = await client.query("SELECT id FROM usuarios WHERE lower(email)=lower($1)", [email]);
      const id = (existente.rows[0]?.id as string | undefined) ?? (
        await client.query(
          "INSERT INTO usuarios (email,nombre,estado) VALUES ($1,$2,'activo') RETURNING id",
          [email, nombre],
        )
      ).rows[0].id as string;
      await client.query(
        "INSERT INTO membresias (empresa_id,usuario_id,estado) VALUES ($1,$2,'activa') ON CONFLICT DO NOTHING",
        [empresaId, id],
      );
      await client.query(
        `INSERT INTO usuario_roles (usuario_id,rol_id,empresa_id)
         SELECT $1,id,$2 FROM roles WHERE nombre=$3
         ON CONFLICT DO NOTHING`,
        [id, empresaId, rol],
      );
      return id;
    };
    const usuarioPlataforma = async () => {
      const email = "admin@demo.invalid";
      const existente = await client.query("SELECT id FROM usuarios WHERE lower(email)=lower($1)", [email]);
      const id = (existente.rows[0]?.id as string | undefined) ?? (
        await client.query(
          "INSERT INTO usuarios (email,nombre,estado) VALUES ($1,'Administrador Demo (ficticio)','activo') RETURNING id",
          [email],
        )
      ).rows[0].id as string;
      await client.query(
        `INSERT INTO usuario_roles (usuario_id,rol_id,empresa_id)
         SELECT $1,id,NULL FROM roles WHERE nombre='administrador_general'
         ON CONFLICT DO NOTHING`,
        [id],
      );
      return id;
    };

    const cliente = await empresa("Demo Cliente (ficticia)", "DEMO-CLIENTE", "cliente");
    const transportista = await empresa("Demo Transportista (ficticia)", "DEMO-TRANSPORTISTA", "transportista");
    await usuarioPlataforma();
    const supervisorId = await usuario("supervisor@demo.invalid", "Supervisor Demo (ficticio)", cliente, "supervisor_empresa_cliente");
    const coordinadorId = await usuario("coordinador@demo.invalid", "Coordinador Demo (ficticio)", transportista, "coordinador_transporte");
    const conductorUsuarioId = await usuario("conductor@demo.invalid", "Conductor Demo (ficticio)", transportista, "conductor");
    const empleadoUsuarioId = await usuario("empleado@demo.invalid", "Empleado Demo (ficticio)", cliente, "empleado_pasajero");
    const passwordHash = await hashPassword("12345678");
    await client.query(
      `INSERT INTO credenciales (usuario_id,password_hash)
       SELECT id,$1 FROM usuarios WHERE lower(email)=ANY($2::text[])
       ON CONFLICT (usuario_id) DO UPDATE SET password_hash=EXCLUDED.password_hash,
          intentos_fallidos=0,bloqueado_hasta=NULL,actualizado_en=now()`,
      [passwordHash, CUENTAS_FLUJO],
    );
    await client.query(
      `UPDATE sesiones SET revocada_en=now()
        WHERE revocada_en IS NULL
          AND usuario_id IN (SELECT id FROM usuarios WHERE lower(email)=ANY($1::text[]))`,
      [CUENTAS_FLUJO],
    );

    const acuerdoExistente = await client.query(
      `SELECT id FROM acuerdos_transporte
        WHERE empresa_cliente_id=$1 AND empresa_transportista_id=$2 AND estado='vigente'`,
      [cliente, transportista],
    );
    const acuerdoId = (acuerdoExistente.rows[0]?.id as string | undefined) ?? (
      await client.query(
        `INSERT INTO acuerdos_transporte
           (empresa_cliente_id,empresa_transportista_id,referencia,vigente_desde)
         VALUES ($1,$2,'DEMO-FICTICIO',current_date) RETURNING id`,
        [cliente, transportista],
      )
    ).rows[0].id as string;

    const rutaExistente = await client.query(
      "SELECT id FROM rutas WHERE empresa_id=$1 AND nombre='Ruta Demo Ficticia'",
      [transportista],
    );
    const rutaId = (rutaExistente.rows[0]?.id as string | undefined) ?? (
      await client.query(
        "INSERT INTO rutas (empresa_id,nombre,descripcion) VALUES ($1,'Ruta Demo Ficticia','Datos ficticios para demostración') RETURNING id",
        [transportista],
      )
    ).rows[0].id as string;
    for (const [orden, nombre, direccion, lat, lng] of [
      [1, "Parada Demo Norte", "Punto ficticio A", 10.5001, -66.9001],
      [2, "Destino Demo", "Punto ficticio B", 10.5101, -66.9101],
    ] as const) {
      await client.query(
        `INSERT INTO paradas (empresa_id,ruta_id,orden,nombre,direccion,latitud,longitud)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (ruta_id,orden) DO NOTHING`,
        [transportista, rutaId, orden, nombre, direccion, lat, lng],
      );
    }

    const conductorExistente = await client.query(
      "SELECT id FROM conductores WHERE documento_tipo='DEMO' AND documento_numero='DEMO-CONDUCTOR'",
    );
    const conductorId = (conductorExistente.rows[0]?.id as string | undefined) ?? (
      await client.query(
        `INSERT INTO conductores (nombres,apellidos,documento_tipo,documento_numero,usuario_id)
         VALUES ('Conductor','Ficticio','DEMO','DEMO-CONDUCTOR',$1) RETURNING id`,
        [conductorUsuarioId],
      )
    ).rows[0].id as string;
    if (conductorExistente.rows[0]) {
      await client.query("UPDATE conductores SET usuario_id=$1 WHERE id=$2 AND usuario_id IS NULL", [conductorUsuarioId, conductorId]);
    }
    const relacionExistente = await client.query(
      "SELECT id FROM conductor_transportista WHERE empresa_transportista_id=$1 AND conductor_id=$2",
      [transportista, conductorId],
    );
    const relacionId = (relacionExistente.rows[0]?.id as string | undefined) ?? (
      await client.query(
        `INSERT INTO conductor_transportista
           (empresa_transportista_id,conductor_id,usuario_id,licencia_numero,estado)
         VALUES ($1,$2,$3,'DEMO-LICENCIA','activo') RETURNING id`,
        [transportista, conductorId, conductorUsuarioId],
      )
    ).rows[0].id as string;

    const vehiculoExistente = await client.query(
      "SELECT id FROM vehiculos WHERE empresa_id=$1 AND placa='DEMO-001'",
      [transportista],
    );
    const vehiculoId = (vehiculoExistente.rows[0]?.id as string | undefined) ?? (
      await client.query(
        `INSERT INTO vehiculos (empresa_id,placa,marca,modelo,capacidad)
         VALUES ($1,'DEMO-001','Ficticia','Demo',20) RETURNING id`,
        [transportista],
      )
    ).rows[0].id as string;

    const empleadoExistente = await client.query(
      "SELECT id FROM empleados WHERE empresa_id=$1 AND codigo_empleado='DEMO-EMPLEADO'",
      [cliente],
    );
    const empleadoId = (empleadoExistente.rows[0]?.id as string | undefined) ?? (
      await client.query(
        `INSERT INTO empleados (empresa_id,usuario_id,codigo_empleado,nombres,apellidos)
         VALUES ($1,$2,'DEMO-EMPLEADO','Empleado','Ficticio') RETURNING id`,
        [cliente, empleadoUsuarioId],
      )
    ).rows[0].id as string;
    if (empleadoExistente.rows[0]) {
      await client.query("UPDATE empleados SET usuario_id=$1 WHERE id=$2 AND usuario_id IS NULL", [empleadoUsuarioId, empleadoId]);
    }
    const qrExistente = await client.query(
      "SELECT 1 FROM empleado_qr WHERE empleado_id=$1 AND revocado_en IS NULL",
      [empleadoId],
    );
    if (!qrExistente.rowCount) {
      await client.query(
        "INSERT INTO empleado_qr (empresa_id,empleado_id,token_hash) VALUES ($1,$2,$3)",
        [cliente, empleadoId, hashToken(nuevoToken())],
      );
    }

    const servicioExistente = await client.query(
      "SELECT id FROM servicios WHERE empresa_transportista_id=$1 AND codigo='DEMO-SERVICIO-001'",
      [transportista],
    );
    const servicioId = (servicioExistente.rows[0]?.id as string | undefined) ?? (
      await client.query(
        `INSERT INTO servicios
           (empresa_transportista_id,empresa_cliente_id,acuerdo_id,ruta_id,codigo,tipo,
            fecha_servicio,hora_salida,hora_llegada_estimada,origen_nombre,destino_nombre,creado_por)
         VALUES ($1,$2,$3,$4,'DEMO-SERVICIO-001','habitual',
                 current_date+2,(current_date+2)::timestamptz+time '08:00',
                 (current_date+2)::timestamptz+time '10:00',
                 'Parada Demo Norte','Destino Demo',$5)
         RETURNING id`,
        [transportista, cliente, acuerdoId, rutaId, coordinadorId],
      )
    ).rows[0].id as string;

    const asignacionExistente = await client.query(
      "SELECT id FROM asignaciones WHERE servicio_id=$1 AND estado IN ('pendiente','aceptada')",
      [servicioId],
    );
    let asignacionId = asignacionExistente.rows[0]?.id as string | undefined;
    if (!asignacionId) {
      const asignacion = await client.query(
        `INSERT INTO asignaciones
           (empresa_transportista_id,servicio_id,conductor_transportista_id,conductor_id,vehiculo_id,asignado_por)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [transportista, servicioId, relacionId, conductorId, vehiculoId, coordinadorId],
      );
      asignacionId = asignacion.rows[0].id as string;
      await client.query(
        `INSERT INTO eventos_asignacion
           (empresa_transportista_id,asignacion_id,actor_usuario_id,tipo,datos_nuevos)
         VALUES ($1,$2,$3,'propuesta',$4)`,
        [transportista, asignacionId, coordinadorId, JSON.stringify({ demo_ficticio: true })],
      );
    }

    await client.query(
      `INSERT INTO pasajeros_servicio
         (empresa_transportista_id,empresa_cliente_id,servicio_id,acuerdo_id,empleado_id,creado_por)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [transportista, cliente, servicioId, acuerdoId, empleadoId, supervisorId],
    );
    for (const [empresaId, actor, accion, entidad, entidadId, datos] of [
      [cliente, supervisorId, "crear", "empleado", empleadoId, { demo_ficticio: true }],
      [transportista, coordinadorId, "crear", "servicio", servicioId, { codigo: "DEMO-SERVICIO-001" }],
      [transportista, coordinadorId, "asignar", "asignacion", asignacionId, { estado: "pendiente", demo_ficticio: true }],
    ] as const) {
      await client.query(
        `INSERT INTO auditoria (empresa_id,actor_usuario_id,actor_tipo,accion,entidad,entidad_id,despues)
         SELECT $1,$2,'usuario',$3,$4,$5,$6::jsonb
          WHERE NOT EXISTS (
            SELECT 1 FROM auditoria WHERE entidad=$4 AND entidad_id=$5 AND accion=$3
          )`,
        [empresaId, actor, accion, entidad, entidadId, JSON.stringify(datos)],
      );
    }

    const total = await ponerClaveDesarrollo(client, CUENTAS_FLUJO);
    await client.query("COMMIT");
    console.log("Escenario de demostración preparado. Todos los datos son ficticios.");
    console.log("Plataforma: admin@demo.invalid");
    console.log("Cliente: supervisor@demo.invalid");
    console.log("Transportista: coordinador@demo.invalid");
    console.log("Conductor: conductor@demo.invalid");
    console.log("Empleado: empleado@demo.invalid");
    console.log("Clave de desarrollo: 12345678");
    console.log(`Cuentas actualizadas: ${total}. Servicio DEMO-SERVICIO-001; asignación pendiente de respuesta del conductor.`);
    console.log("El empleado debe renovar su QR al iniciar sesión para recibir el token en el almacén seguro del móvil.");
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("No se pudo preparar la demo; transacción revertida:", error instanceof Error ? error.message : "error desconocido");
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error("No se pudo ejecutar la demo:", error instanceof Error ? error.message : "error desconocido");
    process.exitCode = 1;
  });
}
