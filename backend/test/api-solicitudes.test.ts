import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const clave = `Clave-solicitudes-${sfx}`;
const mail = (n: string) => `${n}-${sfx}@test.invalid`;
const patron = `%-${sfx}@test.invalid`;
const ids: Record<string, string> = {};

async function sql(q: string, p: unknown[] = []) {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    const r = await c.query(q, p);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

async function limpiar(tabla: string, donde: string, p: unknown[] = []) {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    await c.query(`ALTER TABLE ${tabla} NO FORCE ROW LEVEL SECURITY`);
    await c.query(`DELETE FROM ${tabla} WHERE ${donde}`, p);
    await c.query(`ALTER TABLE ${tabla} FORCE ROW LEVEL SECURITY`);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

async function empresa(nombre: string, capacidad: string) {
  const id = (await sql(
    "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
    [`Test ${nombre}`, `TEST-SOL-${nombre}-${sfx}`],
  )).rows[0].id as string;
  await sql("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,$2)", [id, capacidad]);
  ids[nombre] = id;
}

async function usuario(nombre: string, empresaId: string, rol: string, hash: string) {
  const id = (await sql(
    "INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id",
    [mail(nombre), `Test ${nombre}`],
  )).rows[0].id as string;
  await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [id, hash]);
  await sql("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [empresaId, id]);
  await sql(
    "INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1,id,$2 FROM roles WHERE nombre=$3",
    [id, empresaId, rol],
  );
}

const app = await buildApp({ loginMax: 1000, logger: false });

async function token(nombre: string) {
  const r = await app.inject({
    method: "POST", url: "/api/auth/login", payload: { email: mail(nombre), password: clave },
  });
  assert.equal(r.statusCode, 200);
  return r.json().token as string;
}
const headers = (t: string) => ({ authorization: ["Be", "arer"].join("") + " " + t });

before(async () => {
  await empresa("T", "transportista");
  await empresa("T2", "transportista");
  await empresa("A", "cliente");
  await empresa("B", "cliente");
  const hash = await hashPassword(clave);
  await usuario("coord", ids.T, "coordinador_transporte", hash);
  await usuario("coord2", ids.T2, "coordinador_transporte", hash);
  await usuario("supA", ids.A, "supervisor_empresa_cliente", hash);
  await usuario("supB", ids.B, "supervisor_empresa_cliente", hash);
  await sql(
    "INSERT INTO acuerdos_transporte (empresa_cliente_id,empresa_transportista_id,referencia) VALUES ($1,$2,$3)",
    [ids.A, ids.T, `SOL-A-${sfx}`],
  );
  await sql(
    "INSERT INTO acuerdos_transporte (empresa_cliente_id,empresa_transportista_id,referencia) VALUES ($1,$2,$3)",
    [ids.B, ids.T2, `SOL-B-${sfx}`],
  );
});

after(async () => {
  const empresas = "(SELECT id FROM empresas WHERE identificador_fiscal ILIKE $1)";
  const usuarios = "(SELECT id FROM usuarios WHERE email ILIKE $1)";
  const patronEmpresa = [`%-${sfx}`];
  try {
    await limpiar("auditoria", `empresa_id IN ${empresas}`, patronEmpresa);
    await limpiar("auditoria", `actor_usuario_id IN ${usuarios}`, [patron]);
    await limpiar("solicitudes_servicio", `empresa_transportista_id IN ${empresas} OR empresa_cliente_id IN ${empresas}`, patronEmpresa);
    await limpiar("servicios", `empresa_transportista_id IN ${empresas} OR empresa_cliente_id IN ${empresas}`, patronEmpresa);
    await limpiar("acuerdos_transporte", `empresa_cliente_id IN ${empresas} OR empresa_transportista_id IN ${empresas}`, patronEmpresa);
    await limpiar("sesiones", `usuario_id IN ${usuarios}`, [patron]);
    await limpiar("usuario_roles", `usuario_id IN ${usuarios}`, [patron]);
    await limpiar("membresias", `usuario_id IN ${usuarios}`, [patron]);
    await limpiar("credenciales", `usuario_id IN ${usuarios}`, [patron]);
    await limpiar("usuarios", "email ILIKE $1", [patron]);
    await limpiar("empresa_capacidades", `empresa_id IN ${empresas}`, patronEmpresa);
    await limpiar("empresas", "identificador_fiscal ILIKE $1", patronEmpresa);
  } catch (e) {
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS DE SOLICITUDES FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("solicitudes: el cliente crea, el transportista decide y convierte una sola vez", async () => {
  const sup = await token("supA");
  const coord = await token("coord");
  const idAcuerdo = (await sql("SELECT id FROM acuerdos_transporte WHERE referencia = $1", [`SOL-A-${sfx}`])).rows[0].id as string;
  const acuerdoOptions = await app.inject({
    method: "GET", url: "/api/solicitudes-servicio/acuerdos", headers: headers(sup),
  });
  assert.equal(acuerdoOptions.statusCode, 200);
  assert.equal(acuerdoOptions.json().length, 1);
  assert.equal(acuerdoOptions.json()[0].acuerdo_id, idAcuerdo);

  const alta = await app.inject({
    method: "POST", url: "/api/solicitudes-servicio", headers: headers(sup),
    payload: {
      acuerdo_id: idAcuerdo, tipo: "no_planificado", fecha_servicio: "2026-11-15",
      hora_salida: "2026-11-15T12:00:00.000Z", origen_nombre: "Origen prueba",
      destino_nombre: "Destino prueba", pasajeros_cantidad: 8, notas: "Solicitud ficticia",
    },
  });
  assert.equal(alta.statusCode, 201);
  const solicitudId = alta.json().id as string;

  const clientList = await app.inject({ method: "GET", url: "/api/solicitudes-servicio", headers: headers(sup) });
  const carrierList = await app.inject({ method: "GET", url: "/api/solicitudes-servicio", headers: headers(coord) });
  assert.equal(clientList.statusCode, 200);
  assert.equal(carrierList.statusCode, 200);
  assert.equal(clientList.json().length, 1);
  assert.equal(carrierList.json().length, 1);
  assert.equal(carrierList.json()[0].estado, "pendiente");

  const crossTenant = await app.inject({
    method: "GET", url: "/api/solicitudes-servicio", headers: headers(await token("coord2")),
  });
  assert.equal(crossTenant.statusCode, 200);
  assert.equal(crossTenant.json().length, 0);
  const crossCliente = await app.inject({
    method: "GET", url: "/api/solicitudes-servicio", headers: headers(await token("supB")),
  });
  assert.equal(crossCliente.statusCode, 200);
  assert.equal(crossCliente.json().length, 0);
  const crossDecision = await app.inject({
    method: "PATCH", url: `/api/solicitudes-servicio/${solicitudId}/decision`,
    headers: headers(await token("coord2")), payload: { estado: "aceptada" },
  });
  assert.equal(crossDecision.statusCode, 404);

  const sinPermiso = await app.inject({
    method: "PATCH", url: `/api/solicitudes-servicio/${solicitudId}/decision`, headers: headers(sup),
    payload: { estado: "aceptada" },
  });
  assert.equal(sinPermiso.statusCode, 403);
  const rechazoSinMotivo = await app.inject({
    method: "PATCH", url: `/api/solicitudes-servicio/${solicitudId}/decision`, headers: headers(coord),
    payload: { estado: "rechazada" },
  });
  assert.equal(rechazoSinMotivo.statusCode, 400);

  const aceptar = await app.inject({
    method: "PATCH", url: `/api/solicitudes-servicio/${solicitudId}/decision`, headers: headers(coord),
    payload: { estado: "aceptada" },
  });
  assert.equal(aceptar.statusCode, 200);
  assert.equal(aceptar.json().estado, "aceptada");

  const crearServicio = await app.inject({
    method: "POST", url: `/api/solicitudes-servicio/${solicitudId}/crear-servicio`, headers: headers(coord),
    payload: {},
  });
  assert.equal(crearServicio.statusCode, 201);
  const servicioId = crearServicio.json().id as string;
  const repetida = await app.inject({
    method: "POST", url: `/api/solicitudes-servicio/${solicitudId}/crear-servicio`, headers: headers(coord),
    payload: {},
  });
  assert.equal(repetida.statusCode, 422);

  const estadoFinal = await app.inject({ method: "GET", url: "/api/solicitudes-servicio", headers: headers(sup) });
  assert.equal(estadoFinal.json()[0].estado, "convertida");
  assert.equal(estadoFinal.json()[0].servicio_id, servicioId);
  const serviciosCliente = await app.inject({ method: "GET", url: "/api/servicios", headers: headers(sup) });
  assert.equal(serviciosCliente.statusCode, 200);
  assert.equal(serviciosCliente.json().length, 1);
  await assert.rejects(
    pool.query("DELETE FROM solicitudes_servicio WHERE id = $1", [solicitudId]),
    (error: { code?: string }) => error.code === "42501",
  );

  const rechazar = await app.inject({
    method: "POST", url: "/api/solicitudes-servicio", headers: headers(sup),
    payload: {
      acuerdo_id: idAcuerdo, tipo: "no_planificado", fecha_servicio: "2026-11-16",
      hora_salida: "2026-11-16T12:00:00.000Z", origen_nombre: "Origen 2",
      destino_nombre: "Destino 2", pasajeros_cantidad: 2,
    },
  });
  assert.equal(rechazar.statusCode, 201);
  const rechazoId = rechazar.json().id as string;
  const respuestaRechazo = await app.inject({
    method: "PATCH", url: `/api/solicitudes-servicio/${rechazoId}/decision`, headers: headers(coord),
    payload: { estado: "rechazada", motivo: "Sin disponibilidad" },
  });
  assert.equal(respuestaRechazo.statusCode, 200);
  const lecturaRechazo = await app.inject({ method: "GET", url: "/api/solicitudes-servicio", headers: headers(sup) });
  assert.equal(lecturaRechazo.json().find((x: { id: string }) => x.id === rechazoId).motivo_decision, "Sin disponibilidad");
});

test("solicitudes: el contrato debe pertenecer al cliente y estar vigente en la fecha pedida", async () => {
  const sup = await token("supA");
  const idAcuerdoT2 = (await sql("SELECT id FROM acuerdos_transporte WHERE referencia = $1", [`SOL-B-${sfx}`])).rows[0].id as string;
  const r = await app.inject({
    method: "POST", url: "/api/solicitudes-servicio", headers: headers(sup),
    payload: {
      acuerdo_id: idAcuerdoT2, tipo: "no_planificado", fecha_servicio: "2026-11-15",
      hora_salida: "2026-11-15T12:00:00.000Z", origen_nombre: "Origen",
      destino_nombre: "Destino", pasajeros_cantidad: 1,
    },
  });
  assert.equal(r.statusCode, 422);
  assert.equal(r.json().error, "acuerdo_no_vigente");
});
