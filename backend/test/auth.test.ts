import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const CLAVE = `Clave-prueba-${sfx}`;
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

const app = await buildApp({ loginMax: 100, logger: false });
let empA = "";
let empB = "";

const login = (email: string, password: string, a = app) =>
  a.inject({ method: "POST", url: "/api/auth/login", payload: { email, password } });
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

before(async () => {
  empA = (await sql("INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ('Test A',$1,'VE',true) RETURNING id", [`TEST-A-${sfx}`])).rows[0].id;
  empB = (await sql("INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ('Test B',$1,'VE',true) RETURNING id", [`TEST-B-${sfx}`])).rows[0].id;
  const hash = await hashPassword(CLAVE);
  for (const n of ["plat", "sup", "lock"]) {
    const u = (await sql("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [mail(n), `Test ${n}`])).rows[0].id;
    await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [u, hash]);
    if (n === "plat") {
      await sql("INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE nombre='administrador_general'", [u]);
    }
    if (n === "sup") {
      await sql("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [empA, u]);
      await sql("INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre='supervisor_empresa_cliente'", [u, empA]);
    }
  }
});

/** auditoria y usuarios no permiten DELETE bajo RLS forzada: el propietario la quita solo dentro de esta transaccion. */
async function borrarUsuariosDePrueba() {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    await c.query("ALTER TABLE auditoria NO FORCE ROW LEVEL SECURITY");
    await c.query("ALTER TABLE usuarios NO FORCE ROW LEVEL SECURITY");
    await c.query(
      "DELETE FROM auditoria WHERE actor_usuario_id IN (SELECT id FROM usuarios WHERE email LIKE $1) OR empresa_id IN (SELECT id FROM empresas WHERE identificador_fiscal LIKE $2)",
      [patron, `%${sfx}`],
    );
    await c.query("DELETE FROM usuarios WHERE email LIKE $1", [patron]);
    await c.query("ALTER TABLE usuarios FORCE ROW LEVEL SECURITY");
    await c.query("ALTER TABLE auditoria FORCE ROW LEVEL SECURITY");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS FALLO:", e);
  } finally {
    c.release();
  }
}
after(async () => {
  await sql("DELETE FROM sesiones WHERE usuario_id IN (SELECT id FROM usuarios WHERE email LIKE $1)", [patron]);
  await sql("DELETE FROM usuario_roles WHERE usuario_id IN (SELECT id FROM usuarios WHERE email LIKE $1)", [patron]);
  await sql("DELETE FROM membresias WHERE usuario_id IN (SELECT id FROM usuarios WHERE email LIKE $1)", [patron]);
  await sql("DELETE FROM credenciales WHERE usuario_id IN (SELECT id FROM usuarios WHERE email LIKE $1)", [patron]);
  await borrarUsuariosDePrueba();
  await sql("DELETE FROM empresa_capacidades WHERE empresa_id IN (SELECT id FROM empresas WHERE identificador_fiscal LIKE $1)", [`%${sfx}`]);
  await sql("DELETE FROM empresas WHERE identificador_fiscal LIKE $1", [`%${sfx}`]);
  await app.close();
  await admin.end();
  await pool.end();
});

test("sin token: 401", async () => {
  assert.equal((await app.inject({ method: "GET", url: "/api/me" })).statusCode, 401);
});

test("login correcto, /api/me y logout revocan la sesion", async () => {
  const r = await login(mail("sup"), CLAVE);
  assert.equal(r.statusCode, 200);
  const { token } = r.json();
  assert.ok(token);
  assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: auth(token) })).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: "/api/auth/logout", headers: auth(token) })).statusCode, 204);
  assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: auth(token) })).statusCode, 401);
});

test("la sesion creada expira en 12 horas", async () => {
  const r = await login(mail("sup"), CLAVE);
  assert.equal(r.statusCode, 200);
  const { expira_en } = r.json() as { expira_en: string };
  const ms = new Date(expira_en).getTime() - Date.now();
  const doceHoras = 12 * 60 * 60 * 1000;
  assert.ok(ms > doceHoras - 10 * 60 * 1000, `expira muy pronto: ${ms} ms`);
  assert.ok(ms < doceHoras + 10 * 60 * 1000, `expira muy tarde: ${ms} ms`);
});

test("clave incorrecta o usuario inexistente: mismo 401 generico", async () => {
  const a = await login(mail("sup"), "incorrecta");
  const b = await login(`nadie-${sfx}@test.invalid`, "incorrecta");
  assert.equal(a.statusCode, 401);
  assert.equal(b.statusCode, 401);
  assert.deepEqual(a.json(), b.json());
});

test("5 fallos bloquean la cuenta aunque luego llegue la clave correcta", async () => {
  for (let i = 0; i < 5; i++) await login(mail("lock"), "incorrecta");
  assert.equal((await login(mail("lock"), CLAVE)).statusCode, 401);
});

test("limite de solicitudes en login devuelve 429", async () => {
  const app2 = await buildApp({ loginMax: 3, logger: false });
  try {
    const codigos: number[] = [];
    for (let i = 0; i < 4; i++) codigos.push((await login(`x-${sfx}@test.invalid`, "x", app2)).statusCode);
    assert.equal(codigos[3], 429);
  } finally {
    await app2.close();
  }
});

test("aislamiento por API: supervisor ve solo su empresa y no crea empresas", async () => {
  const sup = (await login(mail("sup"), CLAVE)).json().token as string;
  const lista = (await app.inject({ method: "GET", url: "/api/empresas", headers: auth(sup) })).json() as { id: string }[];
  assert.deepEqual(lista.map((e) => e.id), [empA]);

  const crear = await app.inject({
    method: "POST", url: "/api/empresas", headers: auth(sup),
    payload: { razon_social: "X", identificador_fiscal: `TEST-X-${sfx}`, pais: "VE", capacidades: ["cliente"] },
  });
  assert.equal(crear.statusCode, 403);
});

test("administrador de plataforma ve todas y crea empresas", async () => {
  const plat = (await login(mail("plat"), CLAVE)).json().token as string;
  const lista = (await app.inject({ method: "GET", url: "/api/empresas", headers: auth(plat) })).json() as { id: string }[];
  const ids = lista.map((e) => e.id);
  assert.ok(ids.includes(empA) && ids.includes(empB));

  const crear = await app.inject({
    method: "POST", url: "/api/empresas", headers: auth(plat),
    payload: { razon_social: "Test C", identificador_fiscal: `TEST-C-${sfx}`, pais: "ve", capacidades: ["cliente", "transportista"], es_demo: true },
  });
  assert.equal(crear.statusCode, 201);
  const dup = await app.inject({
    method: "POST", url: "/api/empresas", headers: auth(plat),
    payload: { razon_social: "Test C", identificador_fiscal: `TEST-C-${sfx}`, pais: "VE", capacidades: ["cliente"] },
  });
  assert.equal(dup.statusCode, 409);
});
