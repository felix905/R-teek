import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const CLAVE = `Clave-rutas-${sfx}`;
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
  assert.equal(r.statusCode, 200, `login de ${n}`);
  return r.json().token as string;
}
const h = (t: string) => ({ authorization: `Bearer ${t}` });

interface Ruta {
  id: string;
  nombre: string;
  descripcion: string | null;
  estado: string;
  paradas: number;
}

interface Parada {
  id: string;
  orden: number;
  nombre: string;
  direccion: string | null;
  latitud: string | null;
  longitud: string | null;
  hora_referencia: string | null;
}

let rutaId = "";
let primeraParadaId = "";

before(async () => {
  await empresa("T", ["transportista"]);
  await empresa("T2", ["transportista"]);
  await empresa("C", ["cliente"]);
  const hash = await hashPassword(CLAVE);
  await usuario("coord", ids.T, "coordinador_transporte", hash);
  await usuario("admT", ids.T, "administrador_transportista", hash);
  await usuario("coord2", ids.T2, "coordinador_transporte", hash);
  await usuario("supC", ids.C, "supervisor_empresa_cliente", hash);
  await usuarioPlataforma("plat", hash);
});

after(async () => {
  const emp = "(SELECT id FROM empresas WHERE identificador_fiscal ILIKE $1)";
  const usr = "(SELECT id FROM usuarios WHERE email ILIKE $1)";
  const f = [`%-${sfx}`];
  try {
    await limpiar("auditoria", `empresa_id IN ${emp}`, f);
    await limpiar("auditoria", `actor_usuario_id IN ${usr}`, [patron]);
    await limpiar("paradas", `empresa_id IN ${emp}`, f);
    await limpiar("rutas", `empresa_id IN ${emp}`, f);
    await limpiar("sesiones", `usuario_id IN ${usr}`, [patron]);
    await limpiar("usuario_roles", `usuario_id IN ${usr}`, [patron]);
    await limpiar("membresias", `usuario_id IN ${usr}`, [patron]);
    await limpiar("credenciales", `usuario_id IN ${usr}`, [patron]);
    await limpiar("usuarios", "email ILIKE $1", [patron]);
    await limpiar("empresa_capacidades", `empresa_id IN ${emp}`, f);
    await limpiar("empresas", "identificador_fiscal ILIKE $1", f);
  } catch (e) {
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS DE RUTAS FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("la transportista crea una ruta con paradas ordenadas y las consulta", async () => {
  const coord = await token("coord");
  const crear = await app.inject({
    method: "POST", url: "/api/rutas", headers: h(coord),
    payload: {
      nombre: `Ruta Norte ${sfx}`,
      descripcion: "Recorrido de prueba",
      paradas: [
        { nombre: "Terminal", latitud: 10.5, longitud: -66.9, hora_referencia: "06:30" },
        { nombre: "Plaza", direccion: "Av. Principal" },
        { nombre: "Destino", latitud: 10.6, longitud: -66.8, hora_referencia: "07:15" },
      ],
    },
  });
  assert.equal(crear.statusCode, 201);
  rutaId = (crear.json() as { id: string }).id;

  const lista = (await app.inject({ method: "GET", url: "/api/rutas", headers: h(coord) })).json() as Ruta[];
  const ruta = lista.find((r) => r.id === rutaId);
  assert.ok(ruta);
  assert.equal(ruta.nombre, `Ruta Norte ${sfx}`);
  assert.equal(ruta.estado, "activa");
  assert.equal(ruta.paradas, 3);

  const paradas = (await app.inject({ method: "GET", url: `/api/rutas/${rutaId}/paradas`, headers: h(coord) })).json() as Parada[];
  assert.deepEqual(paradas.map((p) => p.orden), [1, 2, 3]);
  assert.deepEqual(paradas.map((p) => p.nombre), ["Terminal", "Plaza", "Destino"]);
  assert.equal(paradas[0].hora_referencia, "06:30:00");
  assert.equal(paradas[1].direccion, "Av. Principal");
  primeraParadaId = paradas[0].id;
});

test("agregar parada la coloca al final y valida coordenadas y nombre unico", async () => {
  const admT = await token("admT");
  const agregar = await app.inject({
    method: "POST", url: `/api/rutas/${rutaId}/paradas`, headers: h(admT),
    payload: { nombre: "Anexo", latitud: 10.7, longitud: -66.7 },
  });
  assert.equal(agregar.statusCode, 201);
  assert.equal((agregar.json() as Parada).orden, 4);

  const soloLatitud = await app.inject({
    method: "POST", url: `/api/rutas/${rutaId}/paradas`, headers: h(admT),
    payload: { nombre: "Incompleta", latitud: 10.1 },
  });
  assert.equal(soloLatitud.statusCode, 422);

  const duplicada = await app.inject({
    method: "POST", url: "/api/rutas", headers: h(admT),
    payload: { nombre: `ruta norte ${sfx}` },
  });
  assert.equal(duplicada.statusCode, 409);
});

test("editar ruta y parada; cambiar estado; auditoria", async () => {
  const coord = await token("coord");
  const editarRuta = await app.inject({
    method: "PATCH", url: `/api/rutas/${rutaId}`, headers: h(coord),
    payload: { descripcion: "Recorrido actualizado" },
  });
  assert.equal(editarRuta.statusCode, 200);

  const editarParada = await app.inject({
    method: "PATCH", url: `/api/paradas/${primeraParadaId}`, headers: h(coord),
    payload: { nombre: "Terminal principal" },
  });
  assert.equal(editarParada.statusCode, 200);

  const estado = await app.inject({
    method: "PATCH", url: `/api/rutas/${rutaId}/estado`, headers: h(coord),
    payload: { estado: "inactiva" },
  });
  assert.equal(estado.statusCode, 200);

  const paradas = (await app.inject({ method: "GET", url: `/api/rutas/${rutaId}/paradas`, headers: h(coord) })).json() as Parada[];
  assert.equal(paradas[0].nombre, "Terminal principal");

  const aud = await sql(
    "SELECT accion, entidad FROM auditoria WHERE entidad_id IN ($1,$2) ORDER BY ocurrido_en",
    [rutaId, primeraParadaId],
  );
  assert.ok(aud.rows.some((r) => r.accion === "crear" && r.entidad === "ruta"));
  assert.ok(aud.rows.some((r) => r.accion === "editar" && r.entidad === "parada"));
  assert.ok(aud.rows.some((r) => r.accion === "cambiar_estado" && r.entidad === "ruta"));

  const invalido = await app.inject({
    method: "PATCH", url: `/api/rutas/${rutaId}/estado`, headers: h(coord),
    payload: { estado: "borrada" },
  });
  assert.equal(invalido.statusCode, 400);
});

test("aislamiento: otra transportista y el cliente no ven ni tocan la ruta", async () => {
  const coord2 = await token("coord2");
  const listaT2 = (await app.inject({ method: "GET", url: "/api/rutas", headers: h(coord2) })).json() as Ruta[];
  assert.deepEqual(listaT2, []);
  assert.deepEqual(
    (await app.inject({ method: "GET", url: `/api/rutas/${rutaId}/paradas`, headers: h(coord2) })).json(),
    [],
  );
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/rutas/${rutaId}`, headers: h(coord2), payload: { nombre: "Robada" } })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "POST", url: `/api/rutas/${rutaId}/paradas`, headers: h(coord2), payload: { nombre: "Intrusa" } })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/rutas", headers: h(coord2), payload: { nombre: "Ajena", paradas: [] } })).statusCode,
    201,
  );

  const supC = await token("supC");
  assert.equal((await app.inject({ method: "GET", url: "/api/rutas", headers: h(supC) })).statusCode, 403);
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/rutas", headers: h(supC), payload: { nombre: "Cliente" } })).statusCode,
    403,
  );
});

test("plataforma ve rutas y puede cambiar su estado", async () => {
  const plat = await token("plat");
  const lista = (await app.inject({ method: "GET", url: "/api/rutas", headers: h(plat) })).json() as Ruta[];
  assert.ok(lista.some((r) => r.id === rutaId));
  const estado = await app.inject({
    method: "PATCH", url: `/api/rutas/${rutaId}/estado`, headers: h(plat), payload: { estado: "activa" },
  });
  assert.equal(estado.statusCode, 200);
});

test("pb_app no puede borrar rutas ni paradas", async () => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    for (const t of ["paradas", "rutas"]) {
      await c.query("SAVEPOINT s");
      try {
        await assert.rejects(
          () => c.query(`DELETE FROM ${t}`),
          (e: { code?: string }) => e.code === "42501",
        );
      } finally {
        await c.query("ROLLBACK TO SAVEPOINT s");
      }
    }
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});
