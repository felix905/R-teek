import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const CLAVE = `Clave-org-${sfx}`;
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
const emails: Record<string, string> = {};

async function empresa(clave: string, caps: string[]) {
  const id = (await sql(
    "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
    [`Test ${clave}`, `TEST-${clave}-${sfx}`],
  )).rows[0].id as string;
  for (const c of caps) await sql("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,$2)", [id, c]);
  ids[clave] = id;
}

async function usuario(n: string, empresaId: string, rol: string, hash: string) {
  emails[n] = mail(n);
  const u = (await sql("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [emails[n], `Test ${n}`])).rows[0].id as string;
  await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [u, hash]);
  await sql("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [empresaId, u]);
  await sql("INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre = $3", [u, empresaId, rol]);
  ids[n] = u;
  return u;
}

async function usuarioPlataforma(n: string, hash: string) {
  emails[n] = mail(n);
  const u = (await sql("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [emails[n], `Test ${n}`])).rows[0].id as string;
  await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [u, hash]);
  await sql("INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE nombre = 'administrador_general'", [u]);
  ids[n] = u;
  return u;
}

async function token(n: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: emails[n], password: CLAVE } });
  assert.equal(r.statusCode, 200, `login de ${n}`);
  return r.json().token as string;
}

const h = (t: string) => ({ authorization: `Bearer ${t}` });

interface Vista {
  token?: string;
  empresa_id: string | null;
  empresa: { id: string; razon_social: string; capacidades: string[] } | null;
  empresas: { id: string; razon_social: string; capacidades: string[] }[];
  plataforma: boolean;
  roles: string[];
  permisos: string[];
}

interface UsuarioApi {
  id: string;
  nombre: string;
  email: string;
  estado: string;
  membresia_estado: string;
  roles: string[];
}

before(async () => {
  await empresa("T1", ["transportista"]);
  await empresa("T2", ["transportista"]);
  await empresa("C1", ["cliente"]);
  const hash = await hashPassword(CLAVE);
  await usuario("admT1", ids.T1, "administrador_transportista", hash);
  await usuario("admT2", ids.T2, "administrador_transportista", hash);
  await usuario("coordT1", ids.T1, "coordinador_transporte", hash);
  await usuario("supC1", ids.C1, "supervisor_empresa_cliente", hash);
  await usuarioPlataforma("plat", hash);

  const doble = await usuario("doble", ids.T1, "coordinador_transporte", hash);
  await sql("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [ids.T2, doble]);
  await sql("INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre = 'coordinador_transporte'", [doble, ids.T2]);
});

after(async () => {
  const emp = "(SELECT id FROM empresas WHERE identificador_fiscal ILIKE $1)";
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
    await limpiar("empresas", "identificador_fiscal ILIKE $1", f);
  } catch (e) {
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS DE ORGANIZACION FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("login y /api/me devuelven empresa, capacidades y permisos efectivos", async () => {
  const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: emails.admT1, password: CLAVE } });
  assert.equal(r.statusCode, 200);
  const s = r.json() as Vista;
  assert.equal(s.empresa_id, ids.T1);
  assert.equal(s.empresa?.razon_social, "Test T1");
  assert.deepEqual(s.empresa?.capacidades, ["transportista"]);
  assert.equal(s.empresas.length, 1);
  assert.equal(s.plataforma, false);
  assert.ok(s.permisos.includes("clientes.gestionar"));
  assert.ok(s.permisos.includes("acuerdos.gestionar_propios"));
  assert.ok(s.permisos.includes("usuarios.gestionar"));

  const me = (await app.inject({ method: "GET", url: "/api/me", headers: h(s.token!) })).json() as Vista;
  assert.equal(me.empresa_id, ids.T1);
  assert.deepEqual(me.permisos, s.permisos);
});

test("cambio de empresa: solo entre membresias activas", async () => {
  const t = await token("doble");
  const inicial = (await app.inject({ method: "GET", url: "/api/me", headers: h(t) })).json() as Vista;
  assert.equal(inicial.empresas.length, 2);

  const cambio = await app.inject({
    method: "POST", url: "/api/auth/cambiar-empresa", headers: h(t), payload: { empresaId: ids.T2 },
  });
  assert.equal(cambio.statusCode, 200);
  const enT2 = cambio.json() as Vista;
  assert.equal(enT2.empresa_id, ids.T2);
  assert.equal(enT2.empresa?.razon_social, "Test T2");

  const me = (await app.inject({ method: "GET", url: "/api/me", headers: h(t) })).json() as Vista;
  assert.equal(me.empresa_id, ids.T2);

  const ajeno = await app.inject({
    method: "POST", url: "/api/auth/cambiar-empresa", headers: h(t), payload: { empresaId: ids.C1 },
  });
  assert.equal(ajeno.statusCode, 403);

  const plat = await token("plat");
  const global = await app.inject({
    method: "POST", url: "/api/auth/cambiar-empresa", headers: h(plat), payload: { empresaId: null },
  });
  assert.equal(global.statusCode, 200);
  assert.equal((global.json() as Vista).empresa_id, null);
});

test("transportista da de alta cliente y acuerdo; el cliente lo ve y T2 no", async () => {
  const admT1 = await token("admT1");
  const crearCliente = await app.inject({
    method: "POST", url: "/api/clientes", headers: h(admT1),
    payload: { razon_social: "Cliente Nuevo", identificador_fiscal: `CLI-${sfx}`, pais: "ve" },
  });
  assert.equal(crearCliente.statusCode, 201);
  const clienteId = (crearCliente.json() as { id: string }).id;

  const clientes = (await app.inject({ method: "GET", url: "/api/clientes", headers: h(admT1) })).json() as {
    id: string; gestionable: boolean; capacidades: string[];
  }[];
  const nuevo = clientes.find((c) => c.id === clienteId);
  assert.ok(nuevo);
  assert.equal(nuevo.gestionable, true);
  assert.deepEqual(nuevo.capacidades, ["cliente"]);

  const crearAcuerdo = await app.inject({
    method: "POST", url: "/api/acuerdos", headers: h(admT1),
    payload: { empresa_cliente_id: clienteId, empresa_transportista_id: ids.T1, referencia: `AC-${sfx}` },
  });
  assert.equal(crearAcuerdo.statusCode, 201);
  const acuerdoId = (crearAcuerdo.json() as { id: string }).id;

  const plat = await token("plat");
  const roles = (await app.inject({
    method: "GET", url: `/api/roles?empresa_id=${clienteId}`, headers: h(plat),
  })).json() as { nombre: string }[];
  assert.deepEqual(roles.map((r) => r.nombre), ["supervisor_empresa_cliente"]);

  const crearSup = await app.inject({
    method: "POST", url: "/api/usuarios", headers: h(plat),
    payload: {
      nombre: "Supervisor Nuevo", email: mail("supNuevo"), password: CLAVE,
      rol: "supervisor_empresa_cliente", empresa_id: clienteId,
    },
  });
  assert.equal(crearSup.statusCode, 201);

  const loginSup = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail("supNuevo"), password: CLAVE } });
  assert.equal(loginSup.statusCode, 200);
  const tSup = loginSup.json().token as string;
  const vista = (await app.inject({ method: "GET", url: "/api/me", headers: h(tSup) })).json() as Vista;
  assert.equal(vista.empresa_id, clienteId);
  assert.ok(vista.permisos.includes("usuarios.gestionar"));

  const acuerdos = (await app.inject({ method: "GET", url: "/api/acuerdos", headers: h(tSup) })).json() as { id: string }[];
  assert.ok(acuerdos.some((a) => a.id === acuerdoId));

  const empresas = (await app.inject({ method: "GET", url: "/api/empresas", headers: h(tSup) })).json() as { id: string; identificador_fiscal: string }[];
  assert.ok(empresas.some((e) => e.id === clienteId && e.identificador_fiscal === `CLI-${sfx.toUpperCase()}`));

  const admT2 = await token("admT2");
  const acuerdosT2 = (await app.inject({ method: "GET", url: "/api/acuerdos", headers: h(admT2) })).json() as { id: string }[];
  assert.ok(!acuerdosT2.some((a) => a.id === acuerdoId));
  const clientesT2 = (await app.inject({ method: "GET", url: "/api/clientes", headers: h(admT2) })).json() as { id: string }[];
  assert.ok(!clientesT2.some((c) => c.id === clienteId));
});

test("usuarios de la empresa: alta, rol compatible, aislamiento y suspension de membresia", async () => {
  const admT1 = await token("admT1");

  const rolIncompatible = await app.inject({
    method: "POST", url: "/api/usuarios", headers: h(admT1),
    payload: {
      nombre: "No", email: mail("noRol"), password: CLAVE,
      rol: "supervisor_empresa_cliente",
    },
  });
  assert.equal(rolIncompatible.statusCode, 422);

  const crear = await app.inject({
    method: "POST", url: "/api/usuarios", headers: h(admT1),
    payload: { nombre: "Coordinador Nuevo", email: mail("coordNuevo"), password: CLAVE, rol: "coordinador_transporte" },
  });
  assert.equal(crear.statusCode, 201);
  const nuevoId = (crear.json() as { id: string }).id;

  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail("coordNuevo"), password: CLAVE } });
  assert.equal(login.statusCode, 200);
  const tNuevo = login.json().token as string;

  const lista = (await app.inject({ method: "GET", url: "/api/usuarios", headers: h(admT1) })).json() as UsuarioApi[];
  const fila = lista.find((u) => u.id === nuevoId);
  assert.ok(fila);
  assert.deepEqual(fila.roles, ["coordinador_transporte"]);
  assert.equal(fila.membresia_estado, "activa");

  // El coordinador no administra usuarios.
  assert.equal((await app.inject({ method: "GET", url: "/api/usuarios", headers: h(tNuevo) })).statusCode, 403);
  assert.equal((await app.inject({
    method: "POST", url: "/api/usuarios", headers: h(tNuevo),
    payload: { nombre: "X", email: mail("x"), password: CLAVE, rol: "conductor" },
  })).statusCode, 403);

  // T2 no ve ni administra usuarios de T1.
  const admT2 = await token("admT2");
  const listaT2 = (await app.inject({ method: "GET", url: "/api/usuarios", headers: h(admT2) })).json() as UsuarioApi[];
  assert.ok(!listaT2.some((u) => u.id === nuevoId));
  assert.equal((await app.inject({
    method: "GET", url: `/api/usuarios?empresa_id=${ids.T1}`, headers: h(admT2),
  })).statusCode, 403);
  assert.equal((await app.inject({
    method: "PATCH", url: `/api/usuarios/${nuevoId}/membresia`, headers: h(admT2), payload: { estado: "suspendida" },
  })).statusCode, 404);

  const suspender = await app.inject({
    method: "PATCH", url: `/api/usuarios/${nuevoId}/membresia`, headers: h(admT1), payload: { estado: "suspendida" },
  });
  assert.equal(suspender.statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: h(tNuevo) })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail("coordNuevo"), password: CLAVE } })).statusCode, 401);

  const reactivar = await app.inject({
    method: "PATCH", url: `/api/usuarios/${nuevoId}/membresia`, headers: h(admT1), payload: { estado: "activa" },
  });
  assert.equal(reactivar.statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail("coordNuevo"), password: CLAVE } })).statusCode, 200);
});

test("suspender la empresa invalida sesiones y bloquea el login hasta reactivarla", async () => {
  const plat = await token("plat");
  const admT1 = await token("admT1");

  const suspender = await app.inject({
    method: "PATCH", url: `/api/empresas/${ids.T1}/estado`, headers: h(plat), payload: { estado: "suspendida" },
  });
  assert.equal(suspender.statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: h(admT1) })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: emails.admT1, password: CLAVE } })).statusCode, 401);

  const reactivar = await app.inject({
    method: "PATCH", url: `/api/empresas/${ids.T1}/estado`, headers: h(plat), payload: { estado: "activa" },
  });
  assert.equal(reactivar.statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: emails.admT1, password: CLAVE } })).statusCode, 200);
});

test("plataforma crea transportista y su primer administrador", async () => {
  const plat = await token("plat");
  const crearEmpresa = await app.inject({
    method: "POST", url: "/api/empresas", headers: h(plat),
    payload: {
      razon_social: "Transportista Nueva", identificador_fiscal: `TEST-NUEVA-${sfx}`,
      pais: "VE", capacidades: ["transportista"],
    },
  });
  assert.equal(crearEmpresa.statusCode, 201);
  const nuevaId = (crearEmpresa.json() as { id: string }).id;

  const crearAdmin = await app.inject({
    method: "POST", url: "/api/usuarios", headers: h(plat),
    payload: {
      nombre: "Admin Nueva", email: mail("admNueva"), password: CLAVE,
      rol: "administrador_transportista", empresa_id: nuevaId,
    },
  });
  assert.equal(crearAdmin.statusCode, 201);

  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail("admNueva"), password: CLAVE } });
  assert.equal(login.statusCode, 200);
  const vista = login.json() as Vista;
  assert.equal(vista.empresa_id, nuevaId);
  assert.ok(vista.permisos.includes("clientes.gestionar"));

  const cliente = await app.inject({
    method: "POST", url: "/api/clientes",
    headers: h(vista.token!),
    payload: { razon_social: "Cliente de la Nueva", identificador_fiscal: `CLI-N-${sfx}`, pais: "VE" },
  });
  assert.equal(cliente.statusCode, 201);
});
