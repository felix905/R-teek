import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword, hashToken } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const CLAVE = `Clave-edicion-${sfx}`;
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

async function vincularEmpleado(tokenAdmin: string, id: string) {
  const email = mail("empleado");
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
    payload: { codigo: invitacion.json().codigo, nombre: "Empleado QR", password },
  });
  assert.equal(canje.statusCode, 201, canje.body);
  return canje.json() as { qr_token: string; token: string };
}

const h = (t: string) => ({ authorization: `Bearer ${t}` });

interface Empleado { id: string; nombres: string; apellidos: string; codigo_empleado: string | null; documento_tipo: string | null; documento_numero: string | null; telefono: string | null }
interface Vehiculo { id: string; placa: string; marca: string | null; modelo: string | null; anio: number | null; capacidad: number; estado: string }
interface Conductor { relacion_id: string; conductor_id: string; nombres: string; apellidos: string; documento_tipo: string; documento_numero: string; telefono: string | null; licencia_numero: string | null; licencia_vencimiento: string | null }

before(async () => {
  await empresa("A", ["cliente"]);
  await empresa("B", ["cliente"]);
  await empresa("T", ["transportista"]);
  await empresa("T2", ["transportista"]);
  const hash = await hashPassword(CLAVE);
  await usuario("supA", ids.A, "supervisor_empresa_cliente", hash);
  await usuario("supB", ids.B, "supervisor_empresa_cliente", hash);
  await usuario("coord", ids.T, "coordinador_transporte", hash);
  await usuario("coord2", ids.T2, "coordinador_transporte", hash);
});

after(async () => {
  const emp = "(SELECT id FROM empresas WHERE identificador_fiscal LIKE $1)";
  const usr = "(SELECT id FROM usuarios WHERE email LIKE $1)";
  const f = [`%-${sfx}`];
  try {
    await limpiar("auditoria", `empresa_id IN ${emp}`, f);
    await limpiar("auditoria", `actor_usuario_id IN ${usr}`, [patron]);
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
  } catch (e) {
    process.exitCode = 1;
    console.error("LIMPIEZA DE PRUEBAS DE EDICION/QR FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("QR: revocar, segundo intento 404, renovar deja activo nuevo y conserva historial", async () => {
  const a = await token("supA");
  const crear = await app.inject({
    method: "POST", url: "/api/empleados", headers: h(a),
    payload: { nombres: "Luis", apellidos: "Qr", codigo_empleado: `Q-${sfx}` },
  });
  assert.equal(crear.statusCode, 201);
  const { id } = crear.json() as { id: string };
  const empleado = await vincularEmpleado(a, id);

  const revocar = await app.inject({
    method: "POST", url: `/api/empleados/${id}/qr/revocar`, headers: h(a), payload: { motivo: "prueba" },
  });
  assert.equal(revocar.statusCode, 200);

  const qr = await sql("SELECT count(*)::int AS total, count(*) FILTER (WHERE revocado_en IS NULL)::int AS activos, max(motivo_revocacion) AS motivo FROM empleado_qr WHERE empleado_id = $1", [id]);
  assert.equal(qr.rows[0].total, 1);
  assert.equal(qr.rows[0].activos, 0);
  assert.equal(qr.rows[0].motivo, "prueba");

  const otraVez = await app.inject({ method: "POST", url: `/api/empleados/${id}/qr/revocar`, headers: h(a) });
  assert.equal(otraVez.statusCode, 404);

  const renovar = await app.inject({ method: "POST", url: "/api/empleado/qr/renovar", headers: h(empleado.token) });
  assert.equal(renovar.statusCode, 200);
  assert.notEqual((renovar.json() as { qr_token: string }).qr_token, empleado.qr_token);

  const despues = await sql(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE revocado_en IS NULL)::int AS activos,
            count(*) FILTER (WHERE revocado_en IS NOT NULL AND motivo_revocacion = 'prueba')::int AS revocados
       FROM empleado_qr WHERE empleado_id = $1`,
    [id],
  );
  assert.equal(despues.rows[0].total, 2);
  assert.equal(despues.rows[0].activos, 1);
  assert.equal(despues.rows[0].revocados, 1);

  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'empleado' AND entidad_id = $1 AND accion = 'revocar_qr'", [id]);
  assert.equal(aud.rowCount, 1);

  // El cuerpo es opcional.
  const sinMotivo = await app.inject({
    method: "POST", url: `/api/empleados/${id}/qr/revocar`, headers: h(a),
  });

  assert.equal(sinMotivo.statusCode, 200);

  // Otra empresa no revoca: 404.
  const b = await token("supB");
  const ajeno = await app.inject({ method: "POST", url: `/api/empleados/${id}/qr/revocar`, headers: h(b) });
  assert.equal(ajeno.statusCode, 404);
});

test("carné impreso emite QR de un solo uso, revoca el anterior y aísla empresas", async () => {
  const supervisorA = await token("supA");
  const supervisorB = await token("supB");
  const coordinador = await token("coord");
  const creado = await app.inject({
    method: "POST",
    url: "/api/empleados",
    headers: h(supervisorA),
    payload: { nombres: "María", apellidos: `Carnet-${sfx}` },
  });
  assert.equal(creado.statusCode, 201, creado.body);
  const empleadoId = (creado.json() as { id: string }).id;

  const primero = await app.inject({
    method: "POST",
    url: `/api/empleados/${empleadoId}/qr/imprimir`,
    headers: h(supervisorA),
  });
  assert.equal(primero.statusCode, 200, primero.body);
  const tokenAnterior = (primero.json() as { qr_token: string }).qr_token;
  const estadoAnterior = await sql(
    "SELECT token_hash, revocado_en, motivo_revocacion FROM empleado_qr WHERE empleado_id=$1",
    [empleadoId],
  );
  assert.equal(estadoAnterior.rowCount, 1);
  assert.equal(estadoAnterior.rows[0].token_hash, hashToken(tokenAnterior));
  assert.equal(estadoAnterior.rows[0].revocado_en, null);

  const segundo = await app.inject({
    method: "POST",
    url: `/api/empleados/${empleadoId}/qr/imprimir`,
    headers: h(supervisorA),
  });
  assert.equal(segundo.statusCode, 200, segundo.body);
  const tokenNuevo = (segundo.json() as { qr_token: string }).qr_token;
  assert.notEqual(tokenNuevo, tokenAnterior);
  const estadoFinal = await sql(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE revocado_en IS NULL)::int AS activos,
            count(*) FILTER (
              WHERE token_hash=$2 AND motivo_revocacion='impresion_por_supervisor'
            )::int AS anterior_revocado,
            count(*) FILTER (WHERE token_hash=$3 AND revocado_en IS NULL)::int AS nuevo_activo
       FROM empleado_qr WHERE empleado_id=$1`,
    [empleadoId, hashToken(tokenAnterior), hashToken(tokenNuevo)],
  );
  assert.deepEqual(estadoFinal.rows[0], {
    total: 2,
    activos: 1,
    anterior_revocado: 1,
    nuevo_activo: 1,
  });

  const auditoria = await sql(
    "SELECT count(*)::int AS total FROM auditoria WHERE entidad='empleado' AND entidad_id=$1 AND accion='imprimir_qr'",
    [empleadoId],
  );
  assert.equal(auditoria.rows[0].total, 2);

  const empresaAjena = await app.inject({
    method: "POST",
    url: `/api/empleados/${empleadoId}/qr/imprimir`,
    headers: h(supervisorB),
  });
  assert.equal(empresaAjena.statusCode, 404);
  const rolSinPermiso = await app.inject({
    method: "POST",
    url: `/api/empleados/${empleadoId}/qr/imprimir`,
    headers: h(coordinador),
  });
  assert.equal(rolSinPermiso.statusCode, 403);
});

test("vehiculos: edicion, placa en mayusculas, duplicado 409, permisos y aislamiento", async () => {
  const coord = await token("coord");
  const v1 = (await app.inject({
    method: "POST", url: "/api/vehiculos", headers: h(coord),
    payload: { placa: `ab-${sfx}`, marca: "Vieja", capacidad: 10 },
  })).json() as { id: string };
  await app.inject({
    method: "POST", url: "/api/vehiculos", headers: h(coord),
    payload: { placa: `cd-${sfx}`, capacidad: 20 },
  });

  const editar = await app.inject({
    method: "PATCH", url: `/api/vehiculos/${v1.id}`, headers: h(coord),
    payload: { placa: `zz-${sfx}`, marca: "Nueva", modelo: "M2", anio: 2020, capacidad: 30 },
  });
  assert.equal(editar.statusCode, 200);
  const fila = editar.json() as Vehiculo;
  assert.equal(fila.placa, `ZZ-${sfx.toUpperCase()}`);
  assert.equal(fila.marca, "Nueva");
  assert.equal(fila.modelo, "M2");
  assert.equal(fila.anio, 2020);
  assert.equal(fila.capacidad, 30);

  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'vehiculo' AND entidad_id = $1 AND accion = 'editar'", [v1.id]);
  assert.equal(aud.rowCount, 1);

  const duplicada = await app.inject({
    method: "PATCH", url: `/api/vehiculos/${v1.id}`, headers: h(coord), payload: { placa: `cd-${sfx}` },
  });
  assert.equal(duplicada.statusCode, 409);

  assert.equal((await app.inject({ method: "PATCH", url: `/api/vehiculos/${v1.id}`, headers: h(coord), payload: {} })).statusCode, 400);

  const cliente = await token("supA");
  assert.equal((await app.inject({ method: "PATCH", url: `/api/vehiculos/${v1.id}`, headers: h(cliente), payload: { marca: "X" } })).statusCode, 403);

  const otra = await token("coord2");
  assert.equal((await app.inject({ method: "PATCH", url: `/api/vehiculos/${v1.id}`, headers: h(otra), payload: { marca: "X" } })).statusCode, 404);
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/vehiculos/${randomUUID()}`, headers: h(coord), payload: { marca: "X" } })).statusCode,
    404,
  );
});

test("empleados: edicion, documento en pareja, duplicado y aislamiento", async () => {
  const a = await token("supA");
  const e1 = (await app.inject({
    method: "POST", url: "/api/empleados", headers: h(a),
    payload: { nombres: "Ana", apellidos: "Uno", codigo_empleado: `A-${sfx}`, documento_tipo: "V", documento_numero: `1-${sfx}` },
  })).json() as { id: string };
  const e2 = (await app.inject({
    method: "POST", url: "/api/empleados", headers: h(a),
    payload: { nombres: "Beto", apellidos: "Dos", codigo_empleado: `B-${sfx}`, documento_tipo: "V", documento_numero: `2-${sfx}` },
  })).json() as { id: string };
  assert.ok(e2.id);

  const editar = await app.inject({
    method: "PATCH", url: `/api/empleados/${e1.id}`, headers: h(a),
    payload: {
      nombres: "Ana Maria", apellidos: "Editada", telefono: "0414-000",
      documento_tipo: "E", documento_numero: `9-${sfx}`,
    },
  });
  assert.equal(editar.statusCode, 200);
  const fila = editar.json() as Empleado;
  assert.equal(fila.nombres, "Ana Maria");
  assert.equal(fila.apellidos, "Editada");
  assert.equal(fila.telefono, "0414-000");
  assert.equal(fila.documento_tipo, "E");
  assert.equal(fila.documento_numero, `9-${sfx}`);

  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'empleado' AND entidad_id = $1 AND accion = 'editar'", [e1.id]);
  assert.equal(aud.rowCount, 1);

  const soloTipo = await app.inject({
    method: "PATCH", url: `/api/empleados/${e1.id}`, headers: h(a), payload: { documento_tipo: "V" },
  });
  assert.equal(soloTipo.statusCode, 400);
  assert.equal((soloTipo.json() as { error: string }).error, "documento_incompleto");

  const codigoDuplicado = await app.inject({
    method: "PATCH", url: `/api/empleados/${e1.id}`, headers: h(a), payload: { codigo_empleado: `B-${sfx}` },
  });
  assert.equal(codigoDuplicado.statusCode, 409);

  assert.equal((await app.inject({ method: "PATCH", url: `/api/empleados/${e1.id}`, headers: h(a), payload: {} })).statusCode, 400);
  assert.equal((await app.inject({ method: "PATCH", url: `/api/empleados/${e1.id}`, headers: h(a), payload: { nombres: "" } })).statusCode, 400);

  const b = await token("supB");
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/empleados/${e1.id}`, headers: h(b), payload: { nombres: "Intruso" } })).statusCode,
    404,
  );
});

test("conductores: edicion de nombres y licencia sin cambiar documento; aislamiento", async () => {
  const coord = await token("coord");
  const crear = await app.inject({
    method: "POST", url: "/api/conductores", headers: h(coord),
    payload: { nombres: "Carlos", apellidos: "Prueba", documento_tipo: "V", documento_numero: `D-${sfx}`, licencia_numero: "L1" },
  });
  assert.equal(crear.statusCode, 201);
  const { relacion_id } = crear.json() as { relacion_id: string };

  const editar = await app.inject({
    method: "PATCH", url: `/api/conductores/${relacion_id}`, headers: h(coord),
    payload: {
      nombres: "Carlos Edit", apellidos: "Prueba Edit", telefono: "0424-000",
      licencia_numero: "L2", licencia_vencimiento: "2027-06-30",
    },
  });
  assert.equal(editar.statusCode, 200);
  const fila = editar.json() as Conductor;
  assert.equal(fila.nombres, "Carlos Edit");
  assert.equal(fila.apellidos, "Prueba Edit");
  assert.equal(fila.telefono, "0424-000");
  assert.equal(fila.licencia_numero, "L2");
  assert.equal(fila.licencia_vencimiento, "2027-06-30");
  assert.equal(fila.documento_tipo, "V");
  assert.equal(fila.documento_numero, `D-${sfx}`);

  const lista = (await app.inject({ method: "GET", url: "/api/conductores", headers: h(coord) })).json() as Conductor[];
  assert.equal(lista[0].licencia_vencimiento, "2027-06-30");

  const aud = await sql("SELECT 1 FROM auditoria WHERE entidad = 'conductor_transportista' AND entidad_id = $1 AND accion = 'editar'", [relacion_id]);
  assert.equal(aud.rowCount, 1);

  // El documento no es editable por esta ruta: el campo se descarta y no cambia.
  const intento = await app.inject({
    method: "PATCH", url: `/api/conductores/${relacion_id}`, headers: h(coord),
    payload: { documento_tipo: "E", documento_numero: `OTRO-${sfx}`, nombres: "Carlos Dos" },
  });
  assert.equal(intento.statusCode, 200);
  const trasIntento = intento.json() as Conductor;
  assert.equal(trasIntento.nombres, "Carlos Dos");
  assert.equal(trasIntento.documento_tipo, "V");
  assert.equal(trasIntento.documento_numero, `D-${sfx}`);

  assert.equal((await app.inject({ method: "PATCH", url: `/api/conductores/${relacion_id}`, headers: h(coord), payload: {} })).statusCode, 400);

  const otra = await token("coord2");
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/conductores/${relacion_id}`, headers: h(otra), payload: { nombres: "Ajeno" } })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/conductores/${randomUUID()}`, headers: h(coord), payload: { nombres: "Nadie" } })).statusCode,
    404,
  );
});
