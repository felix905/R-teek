import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const VIGENTE_DESDE = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const VIGENTE_HASTA = new Date(Date.now() + 2 * 365 * 86_400_000).toISOString().slice(0, 10);
const CLAVE = `Clave-acuerdos-${sfx}`;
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
let acuerdoId = "";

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

async function usuarioPlataforma(n: string, hash: string) {
  const u = (await sql("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [mail(n), `Test ${n}`])).rows[0].id;
  await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [u, hash]);
  await sql("INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE nombre = 'administrador_general'", [u]);
}

async function token(n: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail(n), password: CLAVE } });
  assert.equal(r.statusCode, 200);
  return r.json().token as string;
}
const h = (t: string) => ({ authorization: `Bearer ${t}` });

interface Acuerdo {
  id: string;
  estado: string;
  referencia: string | null;
  vigente_desde: string | null;
  vigente_hasta: string | null;
  empresa_cliente_id: string;
  empresa_transportista_id: string;
  empresa_cliente_nombre: string;
  empresa_transportista_nombre: string;
}

before(async () => {
  await empresa("A", ["cliente"]);
  await empresa("B", ["cliente"]);
  await empresa("T", ["transportista"]);
  await empresa("T2", ["transportista"]);
  const hash = await hashPassword(CLAVE);
  await usuario("supA", ids.A, "supervisor_empresa_cliente", hash);
  await usuario("supB", ids.B, "supervisor_empresa_cliente", hash);
  await usuario("coord", ids.T, "coordinador_transporte", hash);
  await usuario("admT", ids.T, "administrador_transportista", hash);
  await usuario("coord2", ids.T2, "coordinador_transporte", hash);
  await usuario("chofer", ids.T, "conductor", hash);
  await usuarioPlataforma("plat", hash);
  ids.cliT = (await sql(
    "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo, creado_por_empresa_id) VALUES ('Cliente de T',$1,'VE',true,$2) RETURNING id",
    [`TEST-CLI-T-${sfx}`, ids.T],
  )).rows[0].id as string;
  await sql("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,'cliente')", [ids.cliT]);
});

after(async () => {
  const emp = "(SELECT id FROM empresas WHERE identificador_fiscal LIKE $1)";
  const usr = "(SELECT id FROM usuarios WHERE email LIKE $1)";
  const f = [`%-${sfx}`];
  try {
    await limpiar("auditoria", `empresa_id IN ${emp}`, f);
    await limpiar("auditoria", `actor_usuario_id IN ${usr}`, [patron]);
    await limpiar("acuerdos_transporte", `empresa_cliente_id IN ${emp} OR empresa_transportista_id IN ${emp}`, f);
    await limpiar("sesiones", `usuario_id IN ${usr}`, [patron]);
    await limpiar("usuario_roles", `usuario_id IN ${usr}`, [patron]);
    await limpiar("membresias", `usuario_id IN ${usr}`, [patron]);
    await limpiar("credenciales", `usuario_id IN ${usr}`, [patron]);
    await limpiar("usuarios", "email LIKE $1", [patron]);
    await limpiar("empresa_capacidades", `empresa_id IN ${emp}`, f);
    await limpiar("empresas", "identificador_fiscal LIKE $1", f);
  } catch (e) {
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS DE ACUERDOS FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("plataforma crea el acuerdo; ambas partes lo ven con los nombres y terceros no", async () => {
  const plat = await token("plat");
  const crear = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(plat),
    payload: {
      empresa_cliente_id: ids.A, empresa_transportista_id: ids.T,
      referencia: `AC-${sfx}`, vigente_desde: VIGENTE_DESDE, vigente_hasta: VIGENTE_HASTA,
    },
  });
  assert.equal(crear.statusCode, 201);
  acuerdoId = (crear.json() as { id: string }).id;
  assert.ok(acuerdoId);

  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'acuerdo' AND entidad_id = $1 AND accion = 'crear'", [acuerdoId]);
  assert.equal(aud.rowCount, 1);

  const ver = async (n: string) =>
    (await app.inject({ method: "GET", url: "/api/acuerdos", headers: h(await token(n)) })).json() as Acuerdo[];

  const deTransportista = await ver("coord");
  assert.equal(deTransportista.length, 1);
  assert.equal(deTransportista[0].id, acuerdoId);
  assert.equal(deTransportista[0].empresa_cliente_id, ids.A);
  assert.equal(deTransportista[0].empresa_transportista_id, ids.T);
  assert.equal(deTransportista[0].empresa_cliente_nombre, "Test A");
  assert.equal(deTransportista[0].empresa_transportista_nombre, "Test T");
  assert.equal(deTransportista[0].referencia, `AC-${sfx}`);
  assert.equal(deTransportista[0].vigente_desde, VIGENTE_DESDE);
  assert.equal(deTransportista[0].vigente_hasta, VIGENTE_HASTA);

  const delCliente = await ver("supA");
  assert.equal(delCliente.length, 1);
  assert.equal(delCliente[0].id, acuerdoId);
  assert.equal(delCliente[0].empresa_cliente_nombre, "Test A");
  assert.equal(delCliente[0].empresa_transportista_nombre, "Test T");

  assert.deepEqual(await ver("supB"), []);
  assert.deepEqual(await ver("coord2"), []);

  const chofer = await token("chofer");
  assert.equal((await app.inject({ method: "GET", url: "/api/acuerdos", headers: h(chofer) })).statusCode, 403);
});

test("las partes no pueden crear ni cambiar estado; un tercero no ve el acuerdo", async () => {
  const supA = await token("supA");
  const coord = await token("coord");
  const alta = {
    empresa_cliente_id: ids.A, empresa_transportista_id: ids.T, referencia: `OTRO-${sfx}`,
  };
  assert.equal((await app.inject({ method: "POST", url: "/api/acuerdos", headers: h(supA), payload: alta })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/api/acuerdos", headers: h(coord), payload: alta })).statusCode, 403);
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/acuerdos/${acuerdoId}/estado`, headers: h(supA), payload: { estado: "suspendido" } })).statusCode,
    403,
  );
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/acuerdos/${acuerdoId}/estado`, headers: h(coord), payload: { estado: "suspendido" } })).statusCode,
    403,
  );

  const coord2 = await token("coord2");
  const lista = (await app.inject({ method: "GET", url: "/api/acuerdos", headers: h(coord2) })).json() as Acuerdo[];
  assert.deepEqual(lista, []);
});

test("duplicado vigente 409 y empresa sin capacidad 422", async () => {
  const plat = await token("plat");
  const duplicado = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(plat),
    payload: { empresa_cliente_id: ids.A, empresa_transportista_id: ids.T },
  });
  assert.equal(duplicado.statusCode, 409);

  const sinCapacidad = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(plat),
    payload: { empresa_cliente_id: ids.A, empresa_transportista_id: ids.B },
  });
  assert.equal(sinCapacidad.statusCode, 422);

  const mismaEmpresa = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(plat),
    payload: { empresa_cliente_id: ids.A, empresa_transportista_id: ids.A },
  });
  assert.equal(mismaEmpresa.statusCode, 422);
});

test("plataforma cambia estado y luego puede crear otro vigente", async () => {
  const plat = await token("plat");
  const suspender = await app.inject({
    method: "PATCH", url: `/api/acuerdos/${acuerdoId}/estado`, headers: h(plat), payload: { estado: "suspendido" },
  });
  assert.equal(suspender.statusCode, 200);

  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'acuerdo' AND entidad_id = $1 AND accion = 'cambiar_estado'", [acuerdoId]);
  assert.equal(aud.rowCount, 1);

  const nuevo = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(plat),
    payload: { empresa_cliente_id: ids.A, empresa_transportista_id: ids.T, referencia: `NUEVO-${sfx}` },
  });
  assert.equal(nuevo.statusCode, 201);
  const nuevoId = (nuevo.json() as { id: string }).id;

  const terminar = await app.inject({
    method: "PATCH", url: `/api/acuerdos/${nuevoId}/estado`, headers: h(plat), payload: { estado: "terminado" },
  });
  assert.equal(terminar.statusCode, 200);

  const tercero = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(plat),
    payload: { empresa_cliente_id: ids.A, empresa_transportista_id: ids.T, referencia: `VIGENTE-${sfx}` },
  });
  assert.equal(tercero.statusCode, 201);

  const lista = ((await app.inject({ method: "GET", url: "/api/acuerdos", headers: h(plat) })).json() as Acuerdo[])
    .filter((a) => a.referencia?.endsWith(`-${sfx}`));
  assert.equal(lista.length, 3);
  assert.equal(lista.filter((a) => a.estado === "vigente").length, 1);
});

test("la transportista administra acuerdos solo de sus propios clientes", async () => {
  const admT = await token("admT");

  const crear = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(admT),
    payload: { empresa_cliente_id: ids.cliT, empresa_transportista_id: ids.T, referencia: `PROPIO-${sfx}` },
  });
  assert.equal(crear.statusCode, 201);
  const propioId = (crear.json() as { id: string }).id;

  const ajeno = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(admT),
    payload: { empresa_cliente_id: ids.A, empresa_transportista_id: ids.T },
  });
  assert.equal(ajeno.statusCode, 403);

  const estado = await app.inject({
    method: "PATCH", url: `/api/acuerdos/${propioId}/estado`, headers: h(admT), payload: { estado: "suspendido" },
  });
  assert.equal(estado.statusCode, 200);

  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'acuerdo' AND entidad_id = $1 AND accion = 'crear'", [propioId]);
  assert.equal(aud.rowCount, 1);

  const lista = (await app.inject({ method: "GET", url: "/api/acuerdos", headers: h(admT) })).json() as Acuerdo[];
  assert.ok(lista.every((a) => a.empresa_transportista_id === ids.T));
  assert.ok(lista.some((a) => a.id === propioId && a.estado === "suspendido"));
});
