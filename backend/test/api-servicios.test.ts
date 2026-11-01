import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const CLAVE = `Clave-servicios-${sfx}`;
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

interface Horario {
  id: string;
  dia_semana: number;
  hora_salida: string;
  hora_llegada_estimada: string | null;
  vigente_desde: string | null;
  vigente_hasta: string | null;
  estado: string;
}

interface Servicio {
  id: string;
  codigo: string | null;
  tipo: string;
  fecha_servicio: string;
  hora_salida: string;
  estado: string;
  estado_ejecucion: string;
  empresa_cliente_id: string;
  empresa_cliente_nombre: string;
  empresa_transportista_id: string;
  empresa_transportista_nombre: string;
  acuerdo_id: string;
  ruta_id: string | null;
  ruta_nombre: string | null;
  horario_ruta_id: string | null;
  origen_nombre: string | null;
  destino_nombre: string | null;
}

let rutaT = "";
let rutaT2 = "";
let horarioT = "";
let horarioT2 = "";
let servicio1 = "";
let servicioSinRuta = "";
let servicioC = "";

before(async () => {
  await empresa("T", ["transportista"]);
  await empresa("T2", ["transportista"]);
  await empresa("A", ["cliente"]);
  await empresa("B", ["cliente"]);
  await empresa("C", ["cliente"]);
  const hash = await hashPassword(CLAVE);
  await usuario("coord", ids.T, "coordinador_transporte", hash);
  await usuario("admT", ids.T, "administrador_transportista", hash);
  await usuario("coord2", ids.T2, "coordinador_transporte", hash);
  await usuario("supA", ids.A, "supervisor_empresa_cliente", hash);
  await usuario("supB", ids.B, "supervisor_empresa_cliente", hash);
  await usuario("supC", ids.C, "supervisor_empresa_cliente", hash);
  await usuarioPlataforma("plat", hash);

  await sql(
    "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id, referencia) VALUES ($1,$2,$3)",
    [ids.A, ids.T, `ACU-A-${sfx}`],
  );
  await sql(
    "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id, referencia, vigente_desde, vigente_hasta) VALUES ($1,$2,$3,$4,$5)",
    [ids.C, ids.T, `ACU-C-${sfx}`, "2026-01-01", "2026-12-31"],
  );
  await sql(
    "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id, referencia) VALUES ($1,$2,$3)",
    [ids.B, ids.T2, `ACU-B-${sfx}`],
  );
});

after(async () => {
  const emp = "(SELECT id FROM empresas WHERE identificador_fiscal ILIKE $1)";
  const usr = "(SELECT id FROM usuarios WHERE email ILIKE $1)";
  const f = [`%-${sfx}`];
  try {
    await limpiar("auditoria", `empresa_id IN ${emp}`, f);
    await limpiar("auditoria", `actor_usuario_id IN ${usr}`, [patron]);
    await limpiar("servicios", `empresa_transportista_id IN ${emp} OR empresa_cliente_id IN ${emp}`, f);
    await limpiar("horarios_ruta", `empresa_id IN ${emp}`, f);
    await limpiar("paradas", `empresa_id IN ${emp}`, f);
    await limpiar("rutas", `empresa_id IN ${emp}`, f);
    await limpiar("acuerdos_transporte", `empresa_cliente_id IN ${emp} OR empresa_transportista_id IN ${emp}`, f);
    await limpiar("sesiones", `usuario_id IN ${usr}`, [patron]);
    await limpiar("usuario_roles", `usuario_id IN ${usr}`, [patron]);
    await limpiar("membresias", `usuario_id IN ${usr}`, [patron]);
    await limpiar("credenciales", `usuario_id IN ${usr}`, [patron]);
    await limpiar("usuarios", "email ILIKE $1", [patron]);
    await limpiar("empresa_capacidades", `empresa_id IN ${emp}`, f);
    await limpiar("empresas", "identificador_fiscal ILIKE $1", f);
  } catch (e) {
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS DE SERVICIOS FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("horarios: alta, consulta, validaciones, estado y auditoria", async () => {
  const coord = await token("coord");
  const creadaT = await app.inject({
    method: "POST", url: "/api/rutas", headers: h(coord), payload: { nombre: `Ruta T ${sfx}` },
  });
  assert.equal(creadaT.statusCode, 201);
  rutaT = (creadaT.json() as { id: string }).id;

  const coord2 = await token("coord2");
  const creadaT2 = await app.inject({
    method: "POST", url: "/api/rutas", headers: h(coord2), payload: { nombre: `Ruta T2 ${sfx}` },
  });
  assert.equal(creadaT2.statusCode, 201);
  rutaT2 = (creadaT2.json() as { id: string }).id;

  const alta = await app.inject({
    method: "POST", url: `/api/rutas/${rutaT}/horarios`, headers: h(coord),
    payload: {
      dia_semana: 1, hora_salida: "06:30", hora_llegada_estimada: "07:30",
      vigente_desde: "2026-01-01", vigente_hasta: "2026-12-31",
    },
  });
  assert.equal(alta.statusCode, 201);
  const horario = alta.json() as Horario;
  horarioT = horario.id;
  assert.equal(horario.dia_semana, 1);
  assert.equal(horario.estado, "activo");
  assert.equal(horario.vigente_desde, "2026-01-01");

  const altaT2 = await app.inject({
    method: "POST", url: `/api/rutas/${rutaT2}/horarios`, headers: h(coord2),
    payload: { dia_semana: 2, hora_salida: "08:00" },
  });
  assert.equal(altaT2.statusCode, 201);
  horarioT2 = (altaT2.json() as { id: string }).id;

  const lista = (await app.inject({ method: "GET", url: `/api/rutas/${rutaT}/horarios`, headers: h(coord) })).json() as Horario[];
  assert.equal(lista.length, 1);
  assert.equal(lista[0].hora_salida, "06:30:00");

  const aislamiento = (await app.inject({ method: "GET", url: `/api/rutas/${rutaT}/horarios`, headers: h(coord2) })).json() as Horario[];
  assert.deepEqual(aislamiento, []);

  const supA = await token("supA");
  assert.equal((await app.inject({ method: "GET", url: `/api/rutas/${rutaT}/horarios`, headers: h(supA) })).statusCode, 403);

  const diaInvalido = await app.inject({
    method: "POST", url: `/api/rutas/${rutaT}/horarios`, headers: h(coord),
    payload: { dia_semana: 8, hora_salida: "09:00" },
  });
  assert.equal(diaInvalido.statusCode, 400);

  const vigenciaInvalida = await app.inject({
    method: "POST", url: `/api/rutas/${rutaT}/horarios`, headers: h(coord),
    payload: { dia_semana: 3, hora_salida: "09:00", vigente_desde: "2026-06-01", vigente_hasta: "2026-01-01" },
  });
  assert.equal(vigenciaInvalida.statusCode, 422);

  const rutaAjena = await app.inject({
    method: "POST", url: `/api/rutas/${rutaT2}/horarios`, headers: h(coord),
    payload: { dia_semana: 3, hora_salida: "09:00" },
  });
  assert.equal(rutaAjena.statusCode, 404);

  const editar = await app.inject({
    method: "PATCH", url: `/api/horarios/${horarioT}`, headers: h(coord),
    payload: { hora_salida: "07:00" },
  });
  assert.equal(editar.statusCode, 200);

  const estado = await app.inject({
    method: "PATCH", url: `/api/horarios/${horarioT}/estado`, headers: h(coord), payload: { estado: "inactivo" },
  });
  assert.equal(estado.statusCode, 200);

  const auditoria = await sql("SELECT accion FROM auditoria WHERE entidad = 'horario' AND entidad_id = $1", [horarioT]);
  assert.ok(auditoria.rows.some((r) => r.accion === "crear"));
  assert.ok(auditoria.rows.some((r) => r.accion === "editar"));
  assert.ok(auditoria.rows.some((r) => r.accion === "cambiar_estado"));
});

test("servicios: alta con acuerdo vigente y consulta por ambas partes", async () => {
  const coord = await token("coord");
  const alta = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, ruta_id: rutaT, horario_ruta_id: horarioT,
      codigo: `S-${sfx}-1`, tipo: "habitual", fecha_servicio: "2026-11-02",
      hora_salida: "2026-11-02T06:30:00-04:00", hora_llegada_estimada: "2026-11-02T07:30:00-04:00",
    },
  });
  assert.equal(alta.statusCode, 201);
  servicio1 = (alta.json() as { id: string }).id;

  const detalle = await app.inject({ method: "GET", url: `/api/servicios/${servicio1}`, headers: h(coord) });
  assert.equal(detalle.statusCode, 200);
  const servicio = detalle.json() as Servicio;
  assert.equal(servicio.estado, "planificado");
  assert.equal(servicio.estado_ejecucion, "pendiente");
  assert.equal(servicio.empresa_cliente_id, ids.A);
  assert.equal(servicio.empresa_transportista_id, ids.T);
  assert.equal(servicio.empresa_cliente_nombre, `Test A`);
  assert.equal(servicio.ruta_nombre, `Ruta T ${sfx}`);

  const supA = await token("supA");
  const listaA = (await app.inject({ method: "GET", url: "/api/servicios", headers: h(supA) })).json() as Servicio[];
  assert.ok(listaA.some((s) => s.id === servicio1));
  assert.equal((await app.inject({ method: "GET", url: `/api/servicios/${servicio1}`, headers: h(supA) })).statusCode, 200);

  const supB = await token("supB");
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/servicios", headers: h(supB) })).json(), []);
  assert.equal((await app.inject({ method: "GET", url: `/api/servicios/${servicio1}`, headers: h(supB) })).statusCode, 404);

  const coord2 = await token("coord2");
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/servicios", headers: h(coord2) })).json(), []);
  assert.equal((await app.inject({ method: "GET", url: `/api/servicios/${servicio1}`, headers: h(coord2) })).statusCode, 404);

  const clienteNoCrea = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(supA),
    payload: { empresa_cliente_id: ids.A, tipo: "habitual", fecha_servicio: "2026-11-02", hora_salida: "2026-11-02T06:30:00-04:00" },
  });
  assert.equal(clienteNoCrea.statusCode, 403);

  const transportistaAjena = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, empresa_transportista_id: ids.T2, ruta_id: rutaT, tipo: "habitual",
      fecha_servicio: "2026-11-02", hora_salida: "2026-11-02T06:30:00-04:00",
    },
  });
  assert.equal(transportistaAjena.statusCode, 403);
});

test("servicios: acuerdo, ruta, horario, codigo y datos invalidos", async () => {
  const coord = await token("coord");

  const sinAcuerdo = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.B, ruta_id: rutaT, tipo: "habitual",
      fecha_servicio: "2026-11-02", hora_salida: "2026-11-02T06:30:00-04:00",
    },
  });
  assert.equal(sinAcuerdo.statusCode, 422);
  assert.equal((sinAcuerdo.json() as { error: string }).error, "acuerdo_no_vigente");

  const fueraVigencia = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.C, ruta_id: rutaT, tipo: "habitual",
      fecha_servicio: "2027-01-15", hora_salida: "2027-01-15T06:30:00-04:00",
    },
  });
  assert.equal(fueraVigencia.statusCode, 422);
  assert.equal((fueraVigencia.json() as { error: string }).error, "acuerdo_no_vigente");

  const altaC = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.C, ruta_id: rutaT, tipo: "habitual",
      fecha_servicio: "2026-11-03", hora_salida: "2026-11-03T06:30:00-04:00",
    },
  });
  assert.equal(altaC.statusCode, 201);
  servicioC = (altaC.json() as { id: string }).id;

  const sinRuta = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, tipo: "habitual",
      fecha_servicio: "2026-11-04", hora_salida: "2026-11-04T06:30:00-04:00",
    },
  });
  assert.equal(sinRuta.statusCode, 422);
  assert.equal((sinRuta.json() as { error: string }).error, "ruta_requerida");

  const sinOrigen = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, tipo: "no_planificado",
      fecha_servicio: "2026-11-04", hora_salida: "2026-11-04T08:00:00-04:00",
    },
  });
  assert.equal(sinOrigen.statusCode, 422);
  assert.equal((sinOrigen.json() as { error: string }).error, "origen_destino_requeridos");

  const altaSinRuta = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, tipo: "no_planificado",
      fecha_servicio: "2026-11-04", hora_salida: "2026-11-04T08:00:00-04:00",
      origen_nombre: "Oficina", destino_nombre: "Aeropuerto",
    },
  });
  assert.equal(altaSinRuta.statusCode, 201);
  servicioSinRuta = (altaSinRuta.json() as { id: string }).id;
  const detalle = (await app.inject({ method: "GET", url: `/api/servicios/${servicioSinRuta}`, headers: h(coord) })).json() as Servicio;
  assert.equal(detalle.ruta_id, null);
  assert.equal(detalle.origen_nombre, "Oficina");

  const horarioAjeno = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, horario_ruta_id: horarioT2, tipo: "habitual",
      fecha_servicio: "2026-11-02", hora_salida: "2026-11-02T06:30:00-04:00",
    },
  });
  assert.equal(horarioAjeno.statusCode, 422);
  assert.equal((horarioAjeno.json() as { error: string }).error, "horario_no_corresponde");

  const rutaAjena = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, ruta_id: rutaT2, tipo: "habitual",
      fecha_servicio: "2026-11-02", hora_salida: "2026-11-02T06:30:00-04:00",
    },
  });
  assert.equal(rutaAjena.statusCode, 422);

  const llegadaInvalida = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, ruta_id: rutaT, tipo: "habitual",
      fecha_servicio: "2026-11-05", hora_salida: "2026-11-05T08:00:00-04:00",
      hora_llegada_estimada: "2026-11-05T07:00:00-04:00",
    },
  });
  assert.equal(llegadaInvalida.statusCode, 422);

  const duplicado = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, ruta_id: rutaT, codigo: `S-${sfx}-1`, tipo: "habitual",
      fecha_servicio: "2026-11-05", hora_salida: "2026-11-05T08:00:00-04:00",
    },
  });
  assert.equal(duplicado.statusCode, 409);

  const tipoInvalido = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.A, ruta_id: rutaT, tipo: "inventado",
      fecha_servicio: "2026-11-05", hora_salida: "2026-11-05T08:00:00-04:00",
    },
  });
  assert.equal(tipoInvalido.statusCode, 400);
});

test("servicios: cancelacion, transiciones y auditoria", async () => {
  const coord = await token("coord");
  const supA = await token("supA");
  const coord2 = await token("coord2");
  const plat = await token("plat");

  const cancelar = await app.inject({
    method: "PATCH", url: `/api/servicios/${servicio1}/estado`, headers: h(coord), payload: { estado: "cancelado" },
  });
  assert.equal(cancelar.statusCode, 200);
  assert.equal((cancelar.json() as { estado: string }).estado, "cancelado");

  const repetida = await app.inject({
    method: "PATCH", url: `/api/servicios/${servicio1}/estado`, headers: h(coord), payload: { estado: "cancelado" },
  });
  assert.equal(repetida.statusCode, 422);
  assert.equal((repetida.json() as { error: string }).error, "transicion_invalida");

  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/servicios/${servicio1}/estado`, headers: h(supA), payload: { estado: "cancelado" } })).statusCode,
    403,
  );
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/servicios/${servicio1}/estado`, headers: h(coord2), payload: { estado: "cancelado" } })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/servicios/${servicioSinRuta}/estado`, headers: h(plat), payload: { estado: "cancelado" } })).statusCode,
    200,
  );

  const estadoInvalido = await app.inject({
    method: "PATCH", url: `/api/servicios/${servicioC}/estado`, headers: h(coord), payload: { estado: "borrado" },
  });
  assert.equal(estadoInvalido.statusCode, 400);

  const aud = await sql(
    "SELECT accion, entidad FROM auditoria WHERE entidad = 'servicio' AND entidad_id IN ($1,$2)",
    [servicio1, servicioSinRuta],
  );
  assert.ok(aud.rows.some((r) => r.accion === "crear" && r.entidad === "servicio"));
  assert.ok(aud.rows.some((r) => r.accion === "cambiar_estado" && r.entidad === "servicio"));
});

test("plataforma: lista todo y crea servicios de cualquier transportista", async () => {
  const plat = await token("plat");
  const lista = (await app.inject({ method: "GET", url: "/api/servicios", headers: h(plat) })).json() as Servicio[];
  assert.ok(lista.some((s) => s.id === servicio1));
  assert.ok(lista.some((s) => s.id === servicioC));

  const alta = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(plat),
    payload: {
      empresa_cliente_id: ids.A, empresa_transportista_id: ids.T, ruta_id: rutaT, tipo: "habitual",
      fecha_servicio: "2026-11-06", hora_salida: "2026-11-06T06:30:00-04:00",
    },
  });
  assert.equal(alta.statusCode, 201);

  const sinTransportista = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(plat),
    payload: {
      empresa_cliente_id: ids.A, tipo: "habitual", fecha_servicio: "2026-11-06",
      hora_salida: "2026-11-06T06:30:00-04:00",
    },
  });
  assert.equal(sinTransportista.statusCode, 400);
  assert.equal((sinTransportista.json() as { error: string }).error, "empresa_requerida");

  const sinAcuerdo = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(plat),
    payload: {
      empresa_cliente_id: ids.A, empresa_transportista_id: ids.T2, tipo: "no_planificado",
      fecha_servicio: "2026-11-06", hora_salida: "2026-11-06T06:30:00-04:00",
      origen_nombre: "Origen", destino_nombre: "Destino",
    },
  });
  assert.equal(sinAcuerdo.statusCode, 422);
  assert.equal((sinAcuerdo.json() as { error: string }).error, "acuerdo_no_vigente");
});

test("acuerdo terminado: el cliente deja de ver sus servicios; la transportista si", async () => {
  const supC = await token("supC");
  const coord = await token("coord");

  const antes = (await app.inject({ method: "GET", url: "/api/servicios", headers: h(supC) })).json() as Servicio[];
  assert.ok(antes.some((s) => s.id === servicioC));

  await sql(
    "UPDATE acuerdos_transporte SET estado = 'terminado' WHERE empresa_cliente_id = $1 AND empresa_transportista_id = $2",
    [ids.C, ids.T],
  );

  assert.deepEqual((await app.inject({ method: "GET", url: "/api/servicios", headers: h(supC) })).json(), []);
  assert.equal((await app.inject({ method: "GET", url: `/api/servicios/${servicioC}`, headers: h(supC) })).statusCode, 404);

  const listaT = (await app.inject({ method: "GET", url: "/api/servicios", headers: h(coord) })).json() as Servicio[];
  assert.ok(listaT.some((s) => s.id === servicioC));

  const nuevo = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(coord),
    payload: {
      empresa_cliente_id: ids.C, ruta_id: rutaT, tipo: "habitual",
      fecha_servicio: "2026-11-09", hora_salida: "2026-11-09T06:30:00-04:00",
    },
  });
  assert.equal(nuevo.statusCode, 422);
  assert.equal((nuevo.json() as { error: string }).error, "acuerdo_no_vigente");
});

test("pb_app no puede borrar horarios ni servicios", async () => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    for (const t of ["horarios_ruta", "servicios"]) {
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
