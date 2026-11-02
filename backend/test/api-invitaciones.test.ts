import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const app = await buildApp({ loginMax: 1000, logger: false });
const sfx = randomUUID().slice(0, 8);
const clave = `Clave-invitaciones-${sfx}`;
const patron = `%-${sfx}@test.invalid`;
const mail = (n: string) => `${n}-${sfx}@test.invalid`;
const empresas: Record<string, string> = {};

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

async function limpiar(tabla: string, where: string, params: unknown[] = []) {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    await c.query(`ALTER TABLE ${tabla} NO FORCE ROW LEVEL SECURITY`);
    await c.query(`DELETE FROM ${tabla} WHERE ${where}`, params);
    await c.query(`ALTER TABLE ${tabla} FORCE ROW LEVEL SECURITY`);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

async function crearEmpresa(nombre: string) {
  const id = (await sql(
    "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
    [`Invitaciones ${nombre}`, `INV-${nombre}-${sfx}`],
  )).rows[0].id as string;
  await sql("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,'cliente')", [id]);
  empresas[nombre] = id;
}

async function crearEmpresaTransportista() {
  const id = (await sql(
    "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
    [`Invitaciones Transportista`, `INV-T-${sfx}`],
  )).rows[0].id as string;
  await sql("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,'transportista')", [id]);
  empresas.T = id;
}

async function crearUsuario(nombre: string, empresaId: string, rol = "supervisor_empresa_cliente") {
  const id = (await sql(
    "INSERT INTO usuarios (email,nombre,estado) VALUES ($1,$2,'activo') RETURNING id",
    [mail(nombre), nombre],
  )).rows[0].id as string;
  await sql("INSERT INTO credenciales (usuario_id,password_hash) VALUES ($1,$2)", [id, await hashPassword(clave)]);
  await sql("INSERT INTO membresias (empresa_id,usuario_id,estado) VALUES ($1,$2,'activa')", [empresaId, id]);
  await sql(
    "INSERT INTO usuario_roles (usuario_id,rol_id,empresa_id) SELECT $1,id,$2 FROM roles WHERE nombre=$3",
    [id, empresaId, rol],
  );
}

async function bearer(nombre: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email: mail(nombre), password: clave },
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().token as string;
}

const headers = (token: string) => ({ authorization: `Bearer ${token}` });

async function crearEmpleado(token: string, nombre: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/empleados",
    headers: headers(token),
    payload: { nombres: nombre, apellidos: `Invitacion-${sfx}` },
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json().id as string;
}

async function invitar(token: string, employeeId: string, nombre: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/invitaciones",
    headers: headers(token),
    payload: { tipo_sujeto: "empleado", empleado_id: employeeId, email: mail(nombre) },
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json() as { id: string; codigo: string };
}

async function caducarInvitation(id: string) {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    await c.query("ALTER TABLE invitaciones DISABLE TRIGGER invitaciones_guard_trg");
    await c.query(
      "UPDATE invitaciones SET creada_en=now()-interval '8 days', expira_en=now()-interval '1 day' WHERE id=$1",
      [id],
    );
    await c.query("ALTER TABLE invitaciones ENABLE TRIGGER invitaciones_guard_trg");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

before(async () => {
  await crearEmpresa("A");
  await crearEmpresa("B");
  await crearEmpresaTransportista();
  await crearUsuario("supervisorA", empresas.A);
  await crearUsuario("supervisorB", empresas.B);
  await crearUsuario("coordinadorT", empresas.T, "coordinador_transporte");
});

after(async () => {
  const empresasTest = "(SELECT id FROM empresas WHERE identificador_fiscal LIKE $1)";
  const usuariosTest = "(SELECT id FROM usuarios WHERE email LIKE $1)";
  const patronEmpresa = [`INV-%-${sfx}`];
  try {
    await limpiar("auditoria", `empresa_id IN ${empresasTest}`, patronEmpresa);
    await limpiar("invitaciones", `empresa_id IN ${empresasTest}`, patronEmpresa);
    await limpiar("empleado_qr", `empresa_id IN ${empresasTest}`, patronEmpresa);
    await limpiar("empleados", `empresa_id IN ${empresasTest}`, patronEmpresa);
    await limpiar("conductor_transportista", `empresa_transportista_id IN ${empresasTest}`, patronEmpresa);
    await limpiar("conductores", "documento_numero = $1", [`CI-${sfx}`]);
    await limpiar("sesiones", `usuario_id IN ${usuariosTest}`, [patron]);
    await limpiar("usuario_roles", `usuario_id IN ${usuariosTest}`, [patron]);
    await limpiar("membresias", `usuario_id IN ${usuariosTest}`, [patron]);
    await limpiar("credenciales", `usuario_id IN ${usuariosTest}`, [patron]);
    await limpiar("usuarios", "email LIKE $1", [patron]);
    await limpiar("empresa_capacidades", `empresa_id IN ${empresasTest}`, patronEmpresa);
    await limpiar("empresas", "identificador_fiscal LIKE $1", patronEmpresa);
  } catch (e) {
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS DE INVITACIONES FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("canje vincula empleado, limita el codigo por correo, entrega QR una vez y permite renovarlo", async () => {
  const adminA = await bearer("supervisorA");
  const adminB = await bearer("supervisorB");
  const empleadoId = await crearEmpleado(adminA, "Ana");
  const invite = await invitar(adminA, empleadoId, "pasajera");

  const canjeAjeno = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    headers: headers(adminB),
    remoteAddress: "198.51.100.11",
    payload: { codigo: invite.codigo },
  });
  assert.equal(canjeAjeno.statusCode, 403);
  assert.equal((await sql("SELECT 1 FROM usuarios WHERE email=$1", [mail("pasajera")])).rowCount, 0);

  const canje = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    remoteAddress: "198.51.100.12",
    payload: { codigo: invite.codigo, nombre: "Ana Pasajera", password: clave },
  });
  assert.equal(canje.statusCode, 201, canje.body);
  const body = canje.json() as { token: string; qr_token: string; roles: string[] };
  assert.ok(body.qr_token);
  assert.ok(body.roles.includes("empleado_pasajero"));
  const empleado = await sql("SELECT usuario_id FROM empleados WHERE id=$1", [empleadoId]);
  assert.equal(empleado.rows[0].usuario_id !== null, true);
  const qr = await sql("SELECT token_hash FROM empleado_qr WHERE empleado_id=$1 AND revocado_en IS NULL", [empleadoId]);
  assert.equal(qr.rowCount, 1);
  assert.notEqual(qr.rows[0].token_hash, body.qr_token);

  const repetido = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    remoteAddress: "198.51.100.13",
    payload: { codigo: invite.codigo, nombre: "Ana Pasajera", password: clave },
  });
  assert.equal(repetido.statusCode, 410);
  assert.equal((await sql("SELECT count(*)::int AS n FROM empleado_qr WHERE empleado_id=$1", [empleadoId])).rows[0].n, 1);

  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { email: mail("pasajera"), password: clave },
  });
  assert.equal(login.statusCode, 200, login.body);
  const renovar = await app.inject({
    method: "POST",
    url: "/api/empleado/qr/renovar",
    headers: headers(login.json().token),
  });
  assert.equal(renovar.statusCode, 200, renovar.body);
  assert.notEqual((renovar.json() as { qr_token: string }).qr_token, body.qr_token);
});

test("los códigos de invitación tienen 256 bits y el canje limita diez solicitudes por IP", async () => {
  const adminA = await bearer("supervisorA");
  const empleadoId = await crearEmpleado(adminA, "Entropia");
  const invite = await invitar(adminA, empleadoId, "entropia");
  assert.match(invite.codigo, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(invite.codigo, "base64url").byteLength, 32);

  const ip = "198.51.100.41";
  for (let intento = 0; intento < 10; intento++) {
    const response = await app.inject({
      method: "POST",
      url: "/api/invitaciones/canjear",
      remoteAddress: ip,
      payload: { codigo: "A".repeat(43) },
    });
    assert.equal(response.statusCode, 410, response.body);
  }
  const bloqueada = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    remoteAddress: ip,
    payload: { codigo: "A".repeat(43) },
  });
  assert.equal(bloqueada.statusCode, 429, bloqueada.body);
});

test("canje de invitacion vencida la marca caducada y no crea la cuenta", async () => {
  const adminA = await bearer("supervisorA");
  const empleadoId = await crearEmpleado(adminA, "Luis");
  const invite = await invitar(adminA, empleadoId, "vencida");
  await caducarInvitation(invite.id);
  const expiracion = await sql("SELECT creada_en, expira_en, expira_en < now() AS vencida FROM invitaciones WHERE id=$1", [invite.id]);
  assert.equal(expiracion.rows[0].vencida, true, JSON.stringify(expiracion.rows[0]));

  const response = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    remoteAddress: "198.51.100.21",
    payload: { codigo: invite.codigo, nombre: "Luis", password: clave },
  });
  assert.equal(response.statusCode, 410, response.body);
  assert.equal(response.json().error, "invitacion_caducada");
  assert.equal((await sql("SELECT estado FROM invitaciones WHERE id=$1", [invite.id])).rows[0].estado, "caducada");
  assert.equal((await sql("SELECT 1 FROM usuarios WHERE email=$1", [mail("vencida")])).rowCount, 0);
});

test("canje de conductor vincula solo la relacion con su empresa transportista", async () => {
  const coordinador = await bearer("coordinadorT");
  const creado = await app.inject({
    method: "POST",
    url: "/api/conductores",
    headers: headers(coordinador),
    payload: {
      nombres: "Carlos",
      apellidos: `Conductor-${sfx}`,
      documento_tipo: "CI",
      documento_numero: `CI-${sfx}`,
      licencia_numero: `LIC-${sfx}`,
    },
  });
  assert.equal(creado.statusCode, 201, creado.body);
  const relacionId = creado.json().relacion_id as string;
  const invite = await app.inject({
    method: "POST",
    url: "/api/invitaciones",
    headers: headers(coordinador),
    payload: {
      tipo_sujeto: "conductor",
      conductor_transportista_id: relacionId,
      email: mail("conductor"),
    },
  });
  assert.equal(invite.statusCode, 201, invite.body);
  const canje = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    remoteAddress: "198.51.100.31",
    payload: { codigo: invite.json().codigo, nombre: "Carlos Conductor", password: clave },
  });
  assert.equal(canje.statusCode, 201, canje.body);
  assert.ok((canje.json().roles as string[]).includes("conductor"));
  const vinculo = await sql("SELECT usuario_id FROM conductor_transportista WHERE id=$1", [relacionId]);
  assert.equal(vinculo.rows[0].usuario_id !== null, true);
});

test("canje de una cuenta existente exige su sesion y el correo exacto", async () => {
  const adminA = await bearer("supervisorA");
  const empleadoId = await crearEmpleado(adminA, "Julia");
  const invite = await invitar(adminA, empleadoId, "supervisorA");

  const sinSesion = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    remoteAddress: "198.51.100.51",
    payload: { codigo: invite.codigo },
  });
  assert.equal(sinSesion.statusCode, 401);

  const canje = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    headers: headers(adminA),
    remoteAddress: "198.51.100.52",
    payload: { codigo: invite.codigo },
  });
  assert.equal(canje.statusCode, 201, canje.body);
  const usuario = await sql("SELECT id FROM usuarios WHERE email=$1", [mail("supervisorA")]);
  assert.equal(canje.json().usuario.id, usuario.rows[0].id);
  assert.equal((await sql("SELECT usuario_id FROM empleados WHERE id=$1", [empleadoId])).rows[0].usuario_id, usuario.rows[0].id);
});
