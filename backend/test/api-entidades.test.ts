import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const CLAVE = `Clave-api-${sfx}`;
const mail = (n: string) => `${n}-${sfx}@test.invalid`;
const patron = `%-${sfx}@test.invalid`;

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

/** Limpieza de pruebas: el dueño quita FORCE RLS solo dentro de la transaccion y lo restituye antes del COMMIT. */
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

const app = await buildApp({ loginMax: 1000, logger: false });
const ids: Record<string, string> = {};

async function empresa(clave: string, caps: string[]) {
  const id = (await sql(
    "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
    [`Test ${clave}`, `TEST-${clave}-${sfx}`],
  )).rows[0].id as string;
  for (const c of caps) await sql("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,$2)", [id, c]);
  ids[clave] = id;
}

async function usuario(n: string, empresaId: string, rol: string, hash: string) {
  const u = (await sql("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [mail(n), `Test ${n}`])).rows[0].id;
  await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [u, hash]);
  await sql("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [empresaId, u]);
  await sql("INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre = $3", [u, empresaId, rol]);
}

async function token(n: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail(n), password: CLAVE } });
  assert.equal(r.statusCode, 200);
  return r.json().token as string;
}

async function vincularEmpleado(tokenAdmin: string, id: string, n: string) {
  const email = mail(n);
  const password = `Clave-empleado-${sfx}`;
  const invitacion = await app.inject({
    method: "POST",
    url: "/api/invitaciones",
    headers: h(tokenAdmin),
    payload: { tipo_sujeto: "empleado", empleado_id: id, email },
  });
  assert.equal(invitacion.statusCode, 201, invitacion.body);
  const canje = await app.inject({
    method: "POST",
    url: "/api/invitaciones/canjear",
    payload: { codigo: invitacion.json().codigo, nombre: `Test ${n}`, password },
  });
  assert.equal(canje.statusCode, 201, canje.body);
  return { ...canje.json(), email, password } as {
    qr_token: string;
    token: string;
    email: string;
    password: string;
  };
}

const h = (t: string) => ({ authorization: `Bearer ${t}` });

before(async () => {
  await empresa("A", ["cliente"]);
  await empresa("B", ["cliente"]);
  await empresa("T", ["transportista"]);
  const hash = await hashPassword(CLAVE);
  await usuario("supA", ids.A, "supervisor_empresa_cliente", hash);
  await usuario("supB", ids.B, "supervisor_empresa_cliente", hash);
  await usuario("coord", ids.T, "coordinador_transporte", hash);
  await usuario("admT", ids.T, "administrador_transportista", hash);
});

after(async () => {
  const emp = "(SELECT id FROM empresas WHERE identificador_fiscal LIKE $1)";
  const usr = "(SELECT id FROM usuarios WHERE email LIKE $1)";
  const f = [`%-${sfx}`];
  await limpiar("auditoria", `empresa_id IN ${emp}`, f);
  await limpiar("invitaciones", `empresa_id IN ${emp}`, f);
  await limpiar("empleado_qr", `empresa_id IN ${emp}`, f);
  await limpiar("empleados", `empresa_id IN ${emp}`, f);
  await limpiar("vehiculos", `empresa_id IN ${emp}`, f);
  await limpiar("conductor_transportista", `empresa_transportista_id IN ${emp}`, f);
  await limpiar("conductores", "documento_numero LIKE $1", f);
  await limpiar("sesiones", `usuario_id IN ${usr}`, [patron]);
  await limpiar("usuario_roles", `usuario_id IN ${usr}`, [patron]);
  await limpiar("membresias", `usuario_id IN ${usr}`, [patron]);
  await limpiar("credenciales", `usuario_id IN ${usr}`, [patron]);
  await limpiar("usuarios", "email LIKE $1", [patron]);
  await limpiar("empresa_capacidades", `empresa_id IN ${emp}`, f);
  await limpiar("empresas", "identificador_fiscal LIKE $1", f);
  await app.close();
  await admin.end();
  await pool.end();
});

test("empleados: alta sin QR, invitacion, auditoria, aislamiento entre clientes y permisos", async () => {
  const a = await token("supA");
  const b = await token("supB");

  const crear = await app.inject({
    method: "POST", url: "/api/empleados", headers: h(a),
    payload: { nombres: "Ana", apellidos: "Prueba", codigo_empleado: `E-${sfx}` },
  });
  assert.equal(crear.statusCode, 201);
  const { id } = crear.json() as { id: string };
  assert.equal("qr_token" in crear.json(), false);
  assert.equal((await sql("SELECT 1 FROM empleado_qr WHERE empleado_id = $1", [id])).rowCount, 0);

  const vinculacion = await vincularEmpleado(a, id, "empleado1");
  const qr = await sql("SELECT token_hash FROM empleado_qr WHERE empleado_id = $1", [id]);
  assert.equal(qr.rowCount, 1);
  assert.notEqual(qr.rows[0].token_hash, vinculacion.qr_token);

  // Auditoria registrada.
  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'empleado' AND entidad_id = $1 AND accion = 'crear'", [id]);
  assert.equal(aud.rowCount, 1);

  // A lo ve; B no.
  const listaA = (await app.inject({ method: "GET", url: "/api/empleados", headers: h(a) })).json() as unknown[];
  const listaB = (await app.inject({ method: "GET", url: "/api/empleados", headers: h(b) })).json() as unknown[];
  assert.equal(listaA.length, 1);
  assert.equal(listaB.length, 0);

  // B no puede tocar el empleado de A: 404, no 403 (no revela existencia).
  const patch = await app.inject({ method: "PATCH", url: `/api/empleados/${id}/estado`, headers: h(b), payload: { estado: "inactivo" } });
  assert.equal(patch.statusCode, 404);
  const renovarB = await app.inject({ method: "POST", url: "/api/empleado/qr/renovar", headers: h(b) });
  assert.equal(renovarB.statusCode, 403);

  // La transportista no tiene permiso sobre empleados.
  const coord = await token("coord");
  assert.equal((await app.inject({ method: "GET", url: "/api/empleados", headers: h(coord) })).statusCode, 403);

  // Sin token.
  assert.equal((await app.inject({ method: "GET", url: "/api/empleados" })).statusCode, 401);

  // Desactivar propio.
  const off = await app.inject({ method: "PATCH", url: `/api/empleados/${id}/estado`, headers: h(a), payload: { estado: "inactivo" } });
  assert.equal(off.statusCode, 200);
});

test("QR: renovar deja un unico activo y conserva el historial", async () => {
  const a = await token("supA");
  const e = (await app.inject({
    method: "POST", url: "/api/empleados", headers: h(a),
    payload: { nombres: "Luis", apellidos: "Prueba", codigo_empleado: `E2-${sfx}` },
  })).json() as { id: string };
  const empleado = await vincularEmpleado(a, e.id, "empleado2");
  const r = await app.inject({ method: "POST", url: "/api/empleado/qr/renovar", headers: h(empleado.token) });
  assert.equal(r.statusCode, 200);
  assert.notEqual(r.json().qr_token, empleado.qr_token);
  const filas = await sql("SELECT count(*)::int AS total, count(*) FILTER (WHERE revocado_en IS NULL)::int AS activos FROM empleado_qr WHERE empleado_id = $1", [e.id]);
  assert.equal(filas.rows[0].total, 2);
  assert.equal(filas.rows[0].activos, 1);
});

test("empleados: datos invalidos y duplicados", async () => {
  const a = await token("supA");
  const sinNombre = await app.inject({ method: "POST", url: "/api/empleados", headers: h(a), payload: { apellidos: "X" } });
  assert.equal(sinNombre.statusCode, 400);
  const dup = await app.inject({
    method: "POST", url: "/api/empleados", headers: h(a),
    payload: { nombres: "Otro", apellidos: "Prueba", codigo_empleado: `E-${sfx}` },
  });
  assert.equal(dup.statusCode, 409);
});

test("vehiculos: la transportista crea y lista; el cliente no tiene acceso", async () => {
  const coord = await token("coord");
  const crear = await app.inject({
    method: "POST", url: "/api/vehiculos", headers: h(coord),
    payload: { placa: `ab-${sfx}`, marca: "Prueba", capacidad: 20 },
  });
  assert.equal(crear.statusCode, 201);
  const dup = await app.inject({ method: "POST", url: "/api/vehiculos", headers: h(coord), payload: { placa: `AB-${sfx}`, capacidad: 10 } });
  assert.equal(dup.statusCode, 409);

  const lista = (await app.inject({ method: "GET", url: "/api/vehiculos", headers: h(coord) })).json() as { placa: string }[];
  assert.equal(lista.length, 1);
  assert.equal(lista[0].placa, `AB-${sfx.toUpperCase()}`);

  const a = await token("supA");
  assert.equal((await app.inject({ method: "GET", url: "/api/vehiculos", headers: h(a) })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/api/vehiculos", headers: h(a), payload: { placa: "X1", capacidad: 5 } })).statusCode, 403);

  const id = crear.json().id as string;
  const off = await app.inject({ method: "PATCH", url: `/api/vehiculos/${id}/estado`, headers: h(coord), payload: { estado: "inactivo" } });
  assert.equal(off.statusCode, 200);
});

test("conductores: alta con relacion, visible para la transportista y duplicado 409", async () => {
  const coord = await token("coord");
  const adm = await token("admT");
  const doc = `D-${sfx}`;
  const crear = await app.inject({
    method: "POST", url: "/api/conductores", headers: h(coord),
    payload: { nombres: "Carlos", apellidos: "Prueba", documento_tipo: "V", documento_numero: doc, licencia_numero: "L1" },
  });
  assert.equal(crear.statusCode, 201);

  const l1 = (await app.inject({ method: "GET", url: "/api/conductores", headers: h(coord) })).json() as unknown[];
  const l2 = (await app.inject({ method: "GET", url: "/api/conductores", headers: h(adm) })).json() as unknown[];
  assert.equal(l1.length, 1);
  assert.equal(l2.length, 1);

  const dup = await app.inject({
    method: "POST", url: "/api/conductores", headers: h(coord),
    payload: { nombres: "Carlos", apellidos: "Prueba", documento_tipo: "V", documento_numero: doc },
  });
  assert.equal(dup.statusCode, 409);

  const a = await token("supA");
  assert.equal((await app.inject({ method: "GET", url: "/api/conductores", headers: h(a) })).statusCode, 403);

  const off = await app.inject({
    method: "PATCH", url: `/api/conductores/${crear.json().relacion_id}/estado`, headers: h(coord), payload: { estado: "suspendido" },
  });
  assert.equal(off.statusCode, 200);
});
