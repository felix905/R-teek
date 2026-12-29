import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { inflateRawSync } from "node:zlib";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth.js";
import { pool } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const CLAVE = `Clave-asig-${sfx}`;
const mail = (n: string) => `${n}-${sfx}@test.invalid`;
const patron = `%-${sfx}@test.invalid`;
const doc = (n: string) => `DOC-${n}-${sfx}`;
const dia = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

function extraerZip(buffer: Buffer) {
  const entries = new Map<string, Buffer>();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const metodo = buffer.readUInt16LE(offset + 8);
    const longitudComprimida = buffer.readUInt32LE(offset + 18);
    const longitudNombre = buffer.readUInt16LE(offset + 26);
    const longitudExtra = buffer.readUInt16LE(offset + 28);
    const inicioNombre = offset + 30;
    const nombre = buffer.toString("utf8", inicioNombre, inicioNombre + longitudNombre);
    const inicioDatos = inicioNombre + longitudNombre + longitudExtra;
    const comprimido = buffer.subarray(inicioDatos, inicioDatos + longitudComprimida);
    assert.equal(metodo, 8);
    entries.set(nombre, inflateRawSync(comprimido));
    offset = inicioDatos + longitudComprimida;
  }
  assert.equal(buffer.readUInt32LE(buffer.length - 22), 0x06054b50);
  return entries;
}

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
const usuarios: Record<string, string> = {};

async function empresa(clave: string, caps: string[]) {
  const id = (await sql(
    "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
    [`Test ${clave}`, `TEST-${clave}-${sfx}`],
  )).rows[0].id as string;
  for (const c of caps) await sql("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,$2)", [id, c]);
  ids[clave] = id;
}

async function usuario(n: string, empresaId: string, rol: string, hash: string) {
  const u = (await sql("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [mail(n), `Test ${n}`])).rows[0].id as string;
  usuarios[n] = u;
  await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [u, hash]);
  await sql("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [empresaId, u]);
  await sql("INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre = $3", [u, empresaId, rol]);
}

async function usuarioPlataforma(n: string, hash: string) {
  const u = (await sql("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [mail(n), `Test ${n}`])).rows[0].id as string;
  usuarios[n] = u;
  await sql("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [u, hash]);
  await sql("INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE nombre = 'administrador_general'", [u]);
}

async function token(n: string): Promise<string> {
  const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: mail(n), password: CLAVE } });
  assert.equal(r.statusCode, 200, `login de ${n}`);
  return r.json().token as string;
}

async function vincularEmpleado(tokenAdmin: string, id: string) {
  const email = mail("pasajero");
  const password = `Clave-pasajero-${sfx}`;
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
    payload: { codigo: invitacion.json().codigo, nombre: "Pasajera", password },
  });
  assert.equal(canje.statusCode, 201, canje.body);
  return canje.json() as { qr_token: string; token: string };
}

const h = (t: string) => ({ authorization: `Bearer ${t}` });

interface Asignacion {
  id: string;
  estado: string;
  servicio_id: string;
  servicio_estado: string;
  estado_ejecucion: string;
  conductor_id: string;
  conductor_nombre: string;
  vehiculo_placa: string;
  empresa_cliente_nombre: string;
  respuesta_motivo: string | null;
}

let d1 = { conductor_id: "", relacion_id: "" };
let d2 = { conductor_id: "", relacion_id: "" };
let d3 = { conductor_id: "", relacion_id: "" };
let v1 = "";
let v2 = "";
let v3 = "";
const servicios: Record<string, string> = {};
const asignaciones: Record<string, string> = {};

async function crearServicio(n: string, fecha: string, salida: string, llegada: string, tok: string, cliente = "A") {
  const r = await app.inject({
    method: "POST", url: "/api/servicios", headers: h(tok),
    payload: {
      empresa_cliente_id: ids[cliente],
      tipo: "no_planificado",
      fecha_servicio: fecha,
      hora_salida: `${fecha}T${salida}:00.000Z`,
      hora_llegada_estimada: `${fecha}T${llegada}:00.000Z`,
      origen_nombre: "Origen prueba",
      destino_nombre: "Destino prueba",
      codigo: `${n}-${sfx}`,
    },
  });
  assert.equal(r.statusCode, 201, `alta de servicio ${n}`);
  servicios[n] = (r.json() as { id: string }).id;
}

before(async () => {
  await empresa("T", ["transportista"]);
  await empresa("T2", ["transportista"]);
  await empresa("A", ["cliente"]);
  await empresa("B", ["cliente"]);
  const hash = await hashPassword(CLAVE);
  await usuario("coord", ids.T, "coordinador_transporte", hash);
  await usuario("admT", ids.T, "administrador_transportista", hash);
  await usuario("coord2", ids.T2, "coordinador_transporte", hash);
  await usuario("supA", ids.A, "supervisor_empresa_cliente", hash);
  await usuario("supB", ids.B, "supervisor_empresa_cliente", hash);
  await usuario("cond1", ids.T, "conductor", hash);
  await usuario("cond2", ids.T, "conductor", hash);
  await usuario("cond3", ids.T2, "conductor", hash);
  await usuarioPlataforma("plat", hash);

  await sql(
    "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id, referencia) VALUES ($1,$2,$3)",
    [ids.A, ids.T, `ACU-A-${sfx}`],
  );

  const coord = await token("coord");
  for (const [n, tok, nombre] of [["1", coord, "Uno"], ["2", coord, "Dos"]] as const) {
    const r = await app.inject({
      method: "POST", url: "/api/conductores", headers: h(tok),
      payload: {
        nombres: `Conductor ${nombre}`, apellidos: `Prueba ${n}`,
        documento_tipo: "CEDULA", documento_numero: doc(n),
        licencia_numero: `LIC-${n}-${sfx}`, licencia_vencimiento: "2030-01-01",
      },
    });
    assert.equal(r.statusCode, 201, `alta de conductor ${n}`);
    const j = r.json() as { conductor_id: string; relacion_id: string };
    if (n === "1") d1 = { conductor_id: j.conductor_id, relacion_id: j.relacion_id };
    else d2 = { conductor_id: j.conductor_id, relacion_id: j.relacion_id };
  }

  const coord2 = await token("coord2");
  const r3 = await app.inject({
    method: "POST", url: "/api/conductores", headers: h(coord2),
    payload: {
      nombres: "Conductor T2", apellidos: "Prueba",
      documento_tipo: "CEDULA", documento_numero: doc("3"),
      licencia_vencimiento: "2030-01-01",
    },
  });
  assert.equal(r3.statusCode, 201);
  const j3 = r3.json() as { conductor_id: string; relacion_id: string };
  d3 = { conductor_id: j3.conductor_id, relacion_id: j3.relacion_id };

  for (const [n, tok, placa] of [["1", coord, `P1${sfx}`], ["2", coord, `P2${sfx}`], ["3", coord2, `P3${sfx}`]] as const) {
    const r = await app.inject({
      method: "POST", url: "/api/vehiculos", headers: h(tok),
      payload: { placa, marca: "Marca", modelo: "Modelo", capacidad: 20 },
    });
    assert.equal(r.statusCode, 201, `alta de vehiculo ${n}`);
    const vid = (r.json() as { id: string }).id;
    if (n === "1") v1 = vid;
    else if (n === "2") v2 = vid;
    else v3 = vid;
  }

  const plat = await token("plat");
  for (const [c, u] of [[d1, "cond1"], [d2, "cond2"], [d3, "cond3"]] as const) {
    const r = await app.inject({
      method: "PATCH", url: `/api/conductores/${c.conductor_id}/vinculo`, headers: h(plat),
      payload: { usuario_id: usuarios[u] },
    });
    assert.equal(r.statusCode, 200, `vinculo de ${u}`);
  }

  await crearServicio("s1", dia(1), "12:00", "14:00", coord);
  await crearServicio("s2", dia(1), "16:00", "18:00", coord);
  await crearServicio("s3", dia(1), "13:00", "15:00", coord);
  await crearServicio("s4", dia(2), "12:00", "14:00", coord);
  await crearServicio("s5", dia(3), "12:00", "14:00", coord);
  await crearServicio("s6", dia(4), "12:00", "14:00", coord);
});

after(async () => {
  const emp = "(SELECT id FROM empresas WHERE identificador_fiscal ILIKE $1)";
  const usr = "(SELECT id FROM usuarios WHERE email ILIKE $1)";
  const f = [`%-${sfx}`];
  try {
    await limpiar("auditoria", `empresa_id IN ${emp}`, f);
    await limpiar("auditoria", `actor_usuario_id IN ${usr}`, [patron]);
    await limpiar("notificaciones", `empresa_id IN ${emp}`, f);
    await limpiar("eventos_sincronizacion", `empresa_transportista_id IN ${emp}`, f);
    await limpiar("ultima_posicion", `empresa_transportista_id IN ${emp}`, f);
    await limpiar("posiciones_gps", `empresa_transportista_id IN ${emp}`, f);
    await limpiar("validaciones_qr", `empresa_transportista_id IN ${emp}`, f);
    await limpiar("pasajeros_servicio", `empresa_transportista_id IN ${emp} OR empresa_cliente_id IN ${emp}`, f);
    await limpiar("invitaciones", `empresa_id IN ${emp}`, f);
    await limpiar("empleado_qr", `empresa_id IN ${emp}`, f);
    await limpiar("empleados", `empresa_id IN ${emp}`, f);
    await limpiar("incidencias", `empresa_id IN ${emp}`, f);
    await limpiar("eventos_asignacion", `empresa_transportista_id IN ${emp}`, f);
    await limpiar("asignaciones", `empresa_transportista_id IN ${emp}`, f);
    await limpiar("servicios", `empresa_transportista_id IN ${emp} OR empresa_cliente_id IN ${emp}`, f);
    await limpiar("conductor_transportista", `empresa_transportista_id IN ${emp}`, f);
    await limpiar("conductores", "documento_numero LIKE $1", [`DOC-%-${sfx}`]);
    await limpiar("vehiculos", `empresa_id IN ${emp}`, f);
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
    console.error("LIMPIEZA DE PRUEBAS DE ASIGNACIONES FALLO:", e);
  } finally {
    await app.close();
    await admin.end();
    await pool.end();
  }
});

async function asignar(tok: string, servicioId: string, conductorRel: string, vehiculo: string) {
  return app.inject({
    method: "POST", url: "/api/asignaciones", headers: h(tok),
    payload: { servicio_id: servicioId, conductor_transportista_id: conductorRel, vehiculo_id: vehiculo },
  });
}

test("la coordinadora propone una asignacion y queda pendiente con evento y auditoria", async () => {
  const coord = await token("coord");
  const r = await asignar(coord, servicios.s1, d1.relacion_id, v1);
  assert.equal(r.statusCode, 201);
  asignaciones.s1 = (r.json() as { id: string }).id;

  const lista = (await app.inject({ method: "GET", url: "/api/asignaciones", headers: h(coord) })).json() as Asignacion[];
  const a = lista.find((x) => x.id === asignaciones.s1);
  assert.ok(a);
  assert.equal(a.estado, "pendiente");
  assert.equal(a.servicio_estado, "planificado");
  assert.equal(a.conductor_nombre, "Conductor Uno Prueba 1");
  assert.equal(a.vehiculo_placa, `P1${sfx}`.toUpperCase());

  const ev = await sql("SELECT tipo FROM eventos_asignacion WHERE asignacion_id = $1", [asignaciones.s1]);
  assert.deepEqual(ev.rows.map((x) => x.tipo), ["propuesta"]);
  const aud = await sql("SELECT accion FROM auditoria WHERE entidad_id = $1 AND entidad = 'asignacion'", [asignaciones.s1]);
  assert.ok(aud.rows.some((x) => x.accion === "crear"));
});

test("rechaza duplicados, solapamientos y recursos no disponibles", async () => {
  const coord = await token("coord");
  assert.equal((await asignar(coord, servicios.s1, d2.relacion_id, v2)).statusCode, 409);

  const solapaConductor = await asignar(coord, servicios.s3, d1.relacion_id, v2);
  assert.equal(solapaConductor.statusCode, 409);
  assert.equal((solapaConductor.json() as { error: string }).error, "conductor_ocupado");

  const solapaVehiculo = await asignar(coord, servicios.s3, d2.relacion_id, v1);
  assert.equal(solapaVehiculo.statusCode, 409);
  assert.equal((solapaVehiculo.json() as { error: string }).error, "vehiculo_ocupado");

  const libre = await asignar(coord, servicios.s3, d2.relacion_id, v2);
  assert.equal(libre.statusCode, 201);
  const libreId = (libre.json() as { id: string }).id;
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/asignaciones/${libreId}/cancelar`, headers: h(coord), payload: {} })).statusCode,
    200,
  );

  assert.equal(
    (await app.inject({
      method: "PATCH", url: `/api/conductores/${d1.relacion_id}/estado`, headers: h(coord), payload: { estado: "suspendido" },
    })).statusCode,
    200,
  );
  const suspendido = await asignar(coord, servicios.s4, d1.relacion_id, v1);
  assert.equal(suspendido.statusCode, 422);
  assert.equal((suspendido.json() as { error: string }).error, "conductor_no_disponible");
  await app.inject({
    method: "PATCH", url: `/api/conductores/${d1.relacion_id}/estado`, headers: h(coord), payload: { estado: "activo" },
  });

  assert.equal(
    (await app.inject({
      method: "PATCH", url: `/api/vehiculos/${v1}/estado`, headers: h(coord), payload: { estado: "mantenimiento" },
    })).statusCode,
    200,
  );
  const vehiculoMalo = await asignar(coord, servicios.s4, d1.relacion_id, v1);
  assert.equal(vehiculoMalo.statusCode, 422);
  assert.equal((vehiculoMalo.json() as { error: string }).error, "vehiculo_no_disponible");
  await app.inject({
    method: "PATCH", url: `/api/vehiculos/${v1}/estado`, headers: h(coord), payload: { estado: "activo" },
  });
});

test("aislamiento entre transportistas, cliente y plataforma", async () => {
  const coord2 = await token("coord2");
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/asignaciones", headers: h(coord2) })).json(), []);
  assert.equal((await asignar(coord2, servicios.s1, d3.relacion_id, v3)).statusCode, 404);

  const supA = await token("supA");
  assert.equal((await app.inject({ method: "GET", url: "/api/asignaciones", headers: h(supA) })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: `/api/servicios/${servicios.s1}`, headers: h(supA) })).statusCode, 200);

  const plat = await token("plat");
  const lista = (await app.inject({ method: "GET", url: "/api/asignaciones", headers: h(plat) })).json() as Asignacion[];
  assert.ok(lista.some((a) => a.id === asignaciones.s1));

  const ajeno = await asignar(plat, servicios.s6, d3.relacion_id, v3);
  assert.equal(ajeno.statusCode, 422);
  assert.equal((ajeno.json() as { error: string }).error, "conductor_no_disponible");

  const propio = await asignar(plat, servicios.s6, d1.relacion_id, v1);
  assert.equal(propio.statusCode, 201);
  asignaciones.s6 = (propio.json() as { id: string }).id;
});

test("el conductor ve solo su propuesta y la acepta; el servicio pasa a asignado", async () => {
  const c1 = await token("cond1");
  const c2 = await token("cond2");
  const rl1 = await app.inject({ method: "GET", url: "/api/conductor/asignaciones", headers: h(c1) });
  const lista1 = rl1.json() as Asignacion[];
  assert.ok(lista1.some((a) => a.id === asignaciones.s1), `lista cond1: ${rl1.statusCode} ${rl1.body}`);
  assert.ok(lista1.some((a) => a.id === asignaciones.s6), "cond1 ve su propia propuesta de s6");
  const lista2 = (await app.inject({ method: "GET", url: "/api/conductor/asignaciones", headers: h(c2) })).json() as Asignacion[];
  assert.ok(!lista2.some((a) => a.id === asignaciones.s1), "cond2 no ve la propuesta de cond1");
  assert.ok(!lista2.some((a) => a.id === asignaciones.s6), "cond2 no ve la propuesta de cond1 en s6");

  const ajeno = await app.inject({
    method: "PATCH", url: `/api/asignaciones/${asignaciones.s1}/responder`, headers: h(c2), payload: { aceptar: true },
  });
  assert.equal(ajeno.statusCode, 404);

  const acepta = await app.inject({
    method: "PATCH", url: `/api/asignaciones/${asignaciones.s1}/responder`, headers: h(c1), payload: { aceptar: true },
  });
  assert.equal(acepta.statusCode, 200, `aceptar: ${acepta.body}`);
  assert.equal((acepta.json() as { estado: string }).estado, "aceptada");

  const coord = await token("coord");
  const servicio = (await app.inject({ method: "GET", url: `/api/servicios/${servicios.s1}`, headers: h(coord) })).json() as { estado: string };
  assert.equal(servicio.estado, "asignado");

  const otraVez = await app.inject({
    method: "PATCH", url: `/api/asignaciones/${asignaciones.s1}/responder`, headers: h(c1), payload: { aceptar: true },
  });
  assert.equal(otraVez.statusCode, 422);

  const ev = await sql("SELECT tipo FROM eventos_asignacion WHERE asignacion_id = $1 ORDER BY ocurrido_en", [asignaciones.s1]);
  assert.deepEqual(ev.rows.map((x) => x.tipo), ["propuesta", "aceptacion"]);
  const aud = await sql("SELECT accion FROM auditoria WHERE entidad_id = $1 AND entidad = 'asignacion'", [asignaciones.s1]);
  assert.ok(aud.rows.some((x) => x.accion === "aceptar_asignacion"));
});

test("el conductor ejecuta el servicio, valida QR, sincroniza GPS y reporta incidencias", async () => {
  const coord = await token("coord");
  const conductor = await token("cond1");
  const cliente = await token("supA");
  if (!asignaciones.s1) {
    const propuesta = await asignar(coord, servicios.s1, d1.relacion_id, v1);
    assert.equal(propuesta.statusCode, 201);
    asignaciones.s1 = (propuesta.json() as { id: string }).id;
    const aceptada = await app.inject({
      method: "PATCH", url: `/api/asignaciones/${asignaciones.s1}/responder`, headers: h(conductor),
      payload: { aceptar: true },
    });
    assert.equal(aceptada.statusCode, 200, aceptada.body);
  }
  const servicioId = servicios.s1;
  const t0 = Date.now() - 60_000;
  const fecha = (offset: number) => new Date(t0 + offset).toISOString();

  const servicioAjeno = await app.inject({
    method: "POST", url: "/api/conductor/servicios/00000000-0000-4000-8000-000000000001/ejecucion",
    headers: h(conductor),
    payload: { estado: "salida_registrada", ocurrido_en: fecha(1), idempotency_key: `exec-foreign-${sfx}` },
  });
  assert.equal(servicioAjeno.statusCode, 404);
  const conductorOtraEmpresa = await app.inject({
    method: "POST", url: `/api/conductor/servicios/${servicios.s1}/ejecucion`, headers: h(await token("cond3")),
    payload: { estado: "salida_registrada", ocurrido_en: fecha(1), idempotency_key: `exec-other-tenant-${sfx}` },
  });
  assert.equal(conductorOtraEmpresa.statusCode, 404);

  const misServicios = await app.inject({ method: "GET", url: "/api/conductor/servicios", headers: h(conductor) });
  assert.equal(misServicios.statusCode, 200);
  assert.ok((misServicios.json() as { id: string }[]).some((x) => x.id === servicioId));

  const altaEmpleado = await app.inject({
    method: "POST", url: "/api/empleados", headers: h(cliente),
    payload: { nombres: "Pasajera", apellidos: `H4-${sfx}`, codigo_empleado: `H4-${sfx}` },
  });
  assert.equal(altaEmpleado.statusCode, 201);
  const empleado = altaEmpleado.json() as { id: string };
  const vinculoEmpleado = await vincularEmpleado(cliente, empleado.id);
  const altaPasajero = await app.inject({
    method: "POST", url: `/api/portal/servicios/${servicioId}/pasajeros`, headers: h(cliente),
    payload: { empleado_id: empleado.id },
  });
  assert.equal(altaPasajero.statusCode, 201, altaPasajero.body);
  const altaOtroEmpleado = await app.inject({
    method: "POST", url: "/api/empleados", headers: h(cliente),
    payload: { nombres: "Otra", apellidos: `H4-${sfx}`, codigo_empleado: `H4-otro-${sfx}` },
  });
  assert.equal(altaOtroEmpleado.statusCode, 201, altaOtroEmpleado.body);
  const otroEmpleadoId = (altaOtroEmpleado.json() as { id: string }).id;
  const otroPasajero = await app.inject({
    method: "POST", url: `/api/portal/servicios/${servicioId}/pasajeros`, headers: h(cliente),
    payload: { empleado_id: otroEmpleadoId },
  });
  assert.equal(otroPasajero.statusCode, 201, otroPasajero.body);
  const serviciosEmpleado = await app.inject({
    method: "GET",
    url: "/api/empleado/servicios",
    headers: h(vinculoEmpleado.token),
  });
  assert.equal(serviciosEmpleado.statusCode, 200, serviciosEmpleado.body);
  assert.deepEqual(
    (serviciosEmpleado.json() as { servicio_id: string }[]).map((x) => x.servicio_id),
    [servicioId],
    "el empleado solo ve su traslado autorizado, no el de otro empleado de la misma empresa",
  );

  const ajeno = await app.inject({
    method: "POST", url: `/api/portal/servicios/${servicioId}/pasajeros`, headers: h(await token("supB")),
    payload: { empleado_id: empleado.id },
  });
  assert.equal(ajeno.statusCode, 404);
  const seguimientoAjeno = await app.inject({
    method: "GET", url: `/api/servicios/${servicioId}/seguimiento`, headers: h(await token("supB")),
  });
  assert.equal(seguimientoAjeno.statusCode, 404);

  const iniciar = await app.inject({
    method: "POST", url: `/api/conductor/servicios/${servicioId}/ejecucion`, headers: h(conductor),
    payload: { estado: "salida_registrada", ocurrido_en: fecha(1), idempotency_key: `exec-start-${sfx}` },
  });
  assert.equal(iniciar.statusCode, 200, iniciar.body);
  assert.equal((iniciar.json() as { estado_ejecucion: string }).estado_ejecucion, "salida_registrada");
  const reintentoInicio = await app.inject({
    method: "POST", url: `/api/conductor/servicios/${servicioId}/ejecucion`, headers: h(conductor),
    payload: { estado: "salida_registrada", ocurrido_en: fecha(1), idempotency_key: `exec-start-${sfx}` },
  });
  assert.deepEqual(reintentoInicio.json(), iniciar.json());
  const claveConflicto = await app.inject({
    method: "POST", url: `/api/conductor/servicios/${servicioId}/ejecucion`, headers: h(conductor),
    payload: { estado: "en_curso", ocurrido_en: fecha(1), idempotency_key: `exec-start-${sfx}` },
  });
  assert.equal(claveConflicto.statusCode, 409);

  const transicionInvalida = await app.inject({
    method: "POST", url: `/api/conductor/servicios/${servicioId}/ejecucion`, headers: h(conductor),
    payload: { estado: "completado", ocurrido_en: fecha(1), idempotency_key: `exec-invalid-${sfx}` },
  });
  assert.equal(transicionInvalida.statusCode, 422);

  const enCurso = await app.inject({
    method: "POST", url: `/api/conductor/servicios/${servicioId}/ejecucion`, headers: h(conductor),
    payload: { estado: "en_curso", ocurrido_en: fecha(2), idempotency_key: `exec-course-${sfx}` },
  });
  assert.equal(enCurso.statusCode, 200, enCurso.body);

  const validar = async (tokenQr: string, tipo: "abordaje" | "descenso", key: string, offset: number) =>
    app.inject({
      method: "POST", url: `/api/conductor/servicios/${servicioId}/validaciones-qr`, headers: h(conductor),
      payload: {
        token: tokenQr, tipo, ocurrido_en: fecha(offset), idempotency_key: key,
        dispositivo_id: `device-${sfx}`,
      },
    });
  const abordaje = await validar(vinculoEmpleado.qr_token, "abordaje", `qr-board-${sfx}`, 3);
  assert.equal(abordaje.statusCode, 200, abordaje.body);
  assert.equal((abordaje.json() as { resultado: string }).resultado, "confirmada");
  const abordajeRetry = await validar(vinculoEmpleado.qr_token, "abordaje", `qr-board-${sfx}`, 3);
  assert.deepEqual(abordajeRetry.json(), abordaje.json());

  const secuencia = await validar(vinculoEmpleado.qr_token, "abordaje", `qr-double-${sfx}`, 4);
  assert.equal((secuencia.json() as { resultado: string }).resultado, "secuencia_invalida");
  assert.equal((await validar(vinculoEmpleado.qr_token, "descenso", `qr-drop-${sfx}`, 5)).statusCode, 200);
  assert.equal(
    (await validar(vinculoEmpleado.qr_token, "abordaje", `qr-reboard-${sfx}`, 6)).json().resultado,
    "confirmada",
  );
  assert.equal(
    (await validar(`qr-no-valido-${sfx}`, "abordaje", `qr-invalid-${sfx}`, 7)).json().resultado,
    "qr_invalido",
  );

  const posicionNueva = await app.inject({
    method: "POST", url: "/api/conductor/posiciones", headers: h(conductor),
    payload: {
      servicio_id: servicioId, latitud: 10.5, longitud: -66.9,
      ocurrido_en: fecha(9), idempotency_key: `gps-new-${sfx}`, dispositivo_id: `device-${sfx}`,
    },
  });
  assert.equal(posicionNueva.statusCode, 201, posicionNueva.body);
  const posicionNuevaResultado = posicionNueva.json();
  const posicionAnterior = await app.inject({
    method: "POST", url: "/api/conductor/posiciones", headers: h(conductor),
    payload: {
      servicio_id: servicioId, latitud: 10.4, longitud: -66.8,
      ocurrido_en: fecha(8), idempotency_key: `gps-old-${sfx}`,
    },
  });
  assert.equal(posicionAnterior.statusCode, 201, posicionAnterior.body);
  assert.equal((posicionAnterior.json() as { actualizada_ultima_posicion: boolean }).actualizada_ultima_posicion, false);

  const seguimiento = await app.inject({
    method: "GET", url: `/api/servicios/${servicioId}/seguimiento`, headers: h(cliente),
  });
  assert.equal(seguimiento.statusCode, 200, seguimiento.body);
  assert.equal(Number((seguimiento.json() as { ultima_posicion: { latitud: string } }).ultima_posicion.latitud), 10.5);

  const incidencia = await app.inject({
    method: "POST", url: "/api/conductor/incidencias", headers: h(conductor),
    payload: {
      servicio_id: servicioId, tipo: "retraso", severidad: "baja",
      descripcion: "Retraso por trafico", ocurrido_en: fecha(10),
      idempotency_key: `incident-${sfx}`,
    },
  });
  assert.equal(incidencia.statusCode, 201, incidencia.body);
  const consultaIncidencias = await app.inject({
    method: "GET", url: "/api/incidencias", headers: h(coord),
  });
  assert.equal(consultaIncidencias.statusCode, 200);
  assert.ok((consultaIncidencias.json() as { id: string }[]).some(
    (x) => x.id === (incidencia.json() as { id: string }).id,
  ));
  const coordinadorInbox = await app.inject({ method: "GET", url: "/api/notificaciones", headers: h(coord) });
  assert.equal(coordinadorInbox.statusCode, 200, coordinadorInbox.body);
  assert.ok((coordinadorInbox.json() as { tipo: string }[]).some((x) => x.tipo === "incidencia_reportada"));

  const revoke = await app.inject({
    method: "POST", url: `/api/empleados/${empleado.id}/qr/revocar`, headers: h(cliente),
    payload: { motivo: "prueba H4" },
  });
  assert.equal(revoke.statusCode, 200);
  const revokedValidation = await validar(vinculoEmpleado.qr_token, "descenso", `qr-revoked-${sfx}`, 11);
  assert.equal(revokedValidation.statusCode, 200, revokedValidation.body);
  assert.equal((revokedValidation.json() as { resultado: string }).resultado, "qr_revocado");

  for (const [estado, offset] of [["llegada_registrada", 12], ["completado", 13]] as const) {
    const r = await app.inject({
      method: "POST", url: `/api/conductor/servicios/${servicioId}/ejecucion`, headers: h(conductor),
      payload: { estado, ocurrido_en: fecha(offset), idempotency_key: `exec-${estado}-${sfx}` },
    });
    assert.equal(r.statusCode, 200, r.body);
  }
  const serviceState = (await app.inject({
    method: "GET", url: `/api/servicios/${servicioId}`, headers: h(coord),
  })).json() as { estado: string; estado_ejecucion: string; llegada_real_en: string };
  assert.equal(serviceState.estado, "asignado");
  assert.equal(serviceState.estado_ejecucion, "completado");
  assert.equal(new Date(serviceState.llegada_real_en).toISOString(), fecha(12));

  const inicioReplay = await app.inject({
    method: "POST", url: `/api/conductor/servicios/${servicioId}/ejecucion`, headers: h(conductor),
    payload: { estado: "salida_registrada", ocurrido_en: fecha(1), idempotency_key: `exec-start-${sfx}` },
  });
  assert.deepEqual(inicioReplay.json(), iniciar.json());
  const posicionReplay = await app.inject({
    method: "POST", url: "/api/conductor/posiciones", headers: h(conductor),
    payload: {
      servicio_id: servicioId, latitud: 10.5, longitud: -66.9,
      ocurrido_en: fecha(9), idempotency_key: `gps-new-${sfx}`, dispositivo_id: `device-${sfx}`,
    },
  });
  assert.deepEqual(posicionReplay.json(), posicionNuevaResultado);

  const events = await sql(
    "SELECT entidad FROM eventos_sincronizacion WHERE idempotency_key LIKE $1",
    [`%-${sfx}`],
  );
  assert.ok(events.rowCount >= 10);
});

test("los reportes filtrados exportan Excel y PDF con auditoría y aislamiento", async () => {
  const coord = await token("coord");
  const desde = dia(1);
  const hasta = dia(1);
  const filtro = `desde=${desde}&hasta=${hasta}`;
  const excel = await app.inject({
    method: "GET", url: `/api/reportes/operacion.xlsx?${filtro}`, headers: h(coord),
  });
  assert.equal(excel.statusCode, 200, excel.body);
  assert.match(excel.headers["content-type"] as string, /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
  assert.match(excel.headers["content-disposition"] as string, /\.xlsx"/);
  assert.equal(excel.rawPayload.readUInt32LE(0), 0x04034b50);
  const entradas = extraerZip(excel.rawPayload);
  assert.ok(entradas.has("[Content_Types].xml"));
  assert.ok(entradas.has("xl/workbook.xml"));
  const hoja = entradas.get("xl/worksheets/sheet1.xml")?.toString("utf8");
  assert.ok(hoja?.includes("<sheetData>"));
  assert.ok(hoja?.includes(`s1-${sfx}`));
  assert.ok(hoja?.includes("Estado administrativo"));

  const pdf = await app.inject({
    method: "GET", url: `/api/reportes/operacion.pdf?${filtro}`, headers: h(coord),
  });
  assert.equal(pdf.statusCode, 200, pdf.body);
  assert.match(pdf.headers["content-type"] as string, /application\/pdf/);
  assert.ok(pdf.body.startsWith("%PDF-1.4"));
  assert.ok(pdf.body.endsWith("%%EOF"));

  const vehiculoAjeno = await app.inject({
    method: "GET",
    url: `/api/reportes/operacion.xlsx?${filtro}&conductor_transportista_id=${encodeURIComponent(d3.relacion_id)}`,
    headers: h(coord),
  });
  assert.equal(vehiculoAjeno.statusCode, 200);
  const hojaVehiculoAjeno = extraerZip(vehiculoAjeno.rawPayload).get("xl/worksheets/sheet1.xml")?.toString("utf8");
  assert.ok(!hojaVehiculoAjeno?.includes(`s1-${sfx}`));

  const clienteAjeno = await app.inject({
    method: "GET", url: `/api/reportes/operacion.xlsx?${filtro}`, headers: h(await token("supB")),
  });
  assert.equal(clienteAjeno.statusCode, 200);
  const hojaClienteAjeno = extraerZip(clienteAjeno.rawPayload).get("xl/worksheets/sheet1.xml")?.toString("utf8");
  assert.ok(!hojaClienteAjeno?.includes(`s1-${sfx}`));

  const rangoInvalido = await app.inject({
    method: "GET", url: "/api/reportes/operacion.pdf?desde=2026-11-11&hasta=2026-11-10",
    headers: h(coord),
  });
  assert.equal(rangoInvalido.statusCode, 400);
  const audit = await sql(
    "SELECT count(*)::int AS total FROM auditoria WHERE actor_usuario_id = $1 AND accion = 'exportar' AND entidad = 'reporte_operacion'",
    [usuarios.coord],
  );
  assert.equal(audit.rows[0].total, 3);
});

test("rechazo con motivo crea incidencia y exige motivo", async () => {
  const coord = await token("coord");
  const r = await asignar(coord, servicios.s4, d2.relacion_id, v2);
  assert.equal(r.statusCode, 201);
  const id = (r.json() as { id: string }).id;

  const c2 = await token("cond2");
  const sinMotivo = await app.inject({
    method: "PATCH", url: `/api/asignaciones/${id}/responder`, headers: h(c2), payload: { aceptar: false },
  });
  assert.equal(sinMotivo.statusCode, 400);
  assert.equal((sinMotivo.json() as { error: string }).error, "motivo_requerido");

  const rechaza = await app.inject({
    method: "PATCH", url: `/api/asignaciones/${id}/responder`, headers: h(c2),
    payload: { aceptar: false, motivo: "Vehiculo con falla reportada" },
  });
  assert.equal(rechaza.statusCode, 200);
  assert.equal((rechaza.json() as { estado: string }).estado, "rechazada");

  const inc = await sql("SELECT tipo, descripcion, estado FROM incidencias WHERE asignacion_id = $1", [id]);
  assert.equal(inc.rows[0].tipo, "rechazo");
  assert.equal(inc.rows[0].estado, "abierta");
  assert.match(inc.rows[0].descripcion as string, /falla/);

  const servicio = (await app.inject({ method: "GET", url: `/api/servicios/${servicios.s4}`, headers: h(coord) })).json() as { estado: string };
  assert.equal(servicio.estado, "planificado");

  const ev = await sql("SELECT tipo FROM eventos_asignacion WHERE asignacion_id = $1 ORDER BY ocurrido_en", [id]);
  assert.deepEqual(ev.rows.map((x) => x.tipo), ["propuesta", "rechazo"]);
});

test("reasignar conserva historial y cancelar libera el servicio", async () => {
  const coord = await token("coord");
  const c1 = await token("cond1");
  const c2 = await token("cond2");

  const r = await asignar(coord, servicios.s2, d1.relacion_id, v1);
  assert.equal(r.statusCode, 201);
  const vieja = (r.json() as { id: string }).id;
  const respA = await app.inject({ method: "PATCH", url: `/api/asignaciones/${vieja}/responder`, headers: h(c1), payload: { aceptar: true } });
  assert.equal(respA.statusCode, 200, `aceptar vieja: ${respA.body}`);

  const re = await app.inject({
    method: "PATCH", url: `/api/asignaciones/${vieja}/reasignar`, headers: h(coord),
    payload: { conductor_transportista_id: d2.relacion_id, vehiculo_id: v2, motivo: "Cambio de turno" },
  });
  assert.equal(re.statusCode, 201);
  const nueva = (re.json() as { id: string }).id;

  const lista = (await app.inject({ method: "GET", url: "/api/asignaciones", headers: h(coord) })).json() as Asignacion[];
  assert.equal(lista.find((a) => a.id === vieja)?.estado, "reemplazada");
  assert.equal(lista.find((a) => a.id === nueva)?.estado, "pendiente");

  const servicio = (await app.inject({ method: "GET", url: `/api/servicios/${servicios.s2}`, headers: h(coord) })).json() as { estado: string };
  assert.equal(servicio.estado, "planificado");

  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/asignaciones/${nueva}/responder`, headers: h(c2), payload: { aceptar: true } })).statusCode,
    200,
  );
  const cancelada = await app.inject({
    method: "PATCH", url: `/api/asignaciones/${nueva}/cancelar`, headers: h(coord), payload: { motivo: "Cliente reprogramo" },
  });
  assert.equal(cancelada.statusCode, 200);
  assert.equal((cancelada.json() as { estado: string }).estado, "cancelada");

  const servicio2 = (await app.inject({ method: "GET", url: `/api/servicios/${servicios.s2}`, headers: h(coord) })).json() as { estado: string };
  assert.equal(servicio2.estado, "planificado");

  const ev = await sql("SELECT tipo FROM eventos_asignacion WHERE asignacion_id = $1 ORDER BY ocurrido_en", [nueva]);
  assert.deepEqual(ev.rows.map((x) => x.tipo), ["propuesta", "aceptacion", "cancelacion"]);
});

test("cancelar el servicio cancela su asignacion vigente", async () => {
  const coord = await token("coord");
  const c1 = await token("cond1");
  const r = await asignar(coord, servicios.s5, d1.relacion_id, v1);
  assert.equal(r.statusCode, 201);
  const id = (r.json() as { id: string }).id;
  const respB = await app.inject({ method: "PATCH", url: `/api/asignaciones/${id}/responder`, headers: h(c1), payload: { aceptar: true } });
  assert.equal(respB.statusCode, 200, `aceptar: ${respB.body}`);

  const cancel = await app.inject({
    method: "PATCH", url: `/api/servicios/${servicios.s5}/estado`, headers: h(coord), payload: { estado: "cancelado" },
  });
  assert.equal(cancel.statusCode, 200);

  const lista = (await app.inject({ method: "GET", url: "/api/asignaciones", headers: h(coord) })).json() as Asignacion[];
  assert.equal(lista.find((a) => a.id === id)?.estado, "cancelada");
  const ev = await sql(
    "SELECT tipo, motivo FROM eventos_asignacion WHERE asignacion_id = $1 AND tipo = 'cancelacion'",
    [id],
  );
  assert.equal(ev.rows[0].motivo, "servicio_cancelado");

  const nueva = await asignar(coord, servicios.s5, d2.relacion_id, v2);
  assert.equal(nueva.statusCode, 422);
  assert.equal((nueva.json() as { error: string }).error, "servicio_cancelado");
});

test("vinculo conductor-usuario valida membresia y rol", async () => {
  const plat = await token("plat");
  const sinMembresia = await app.inject({
    method: "PATCH", url: `/api/conductores/${d1.conductor_id}/vinculo`, headers: h(plat),
    payload: { usuario_id: usuarios.coord2 },
  });
  assert.equal(sinMembresia.statusCode, 422);
  assert.equal((sinMembresia.json() as { error: string }).error, "usuario_sin_membresia");

  const sinRol = await app.inject({
    method: "PATCH", url: `/api/conductores/${d1.conductor_id}/vinculo`, headers: h(plat),
    payload: { usuario_id: usuarios.coord },
  });
  assert.equal(sinRol.statusCode, 422);
  assert.equal((sinRol.json() as { error: string }).error, "usuario_sin_rol_conductor");

  const coord = await token("coord");
  assert.equal(
    (await app.inject({ method: "PATCH", url: `/api/conductores/${d1.conductor_id}/vinculo`, headers: h(coord), payload: { usuario_id: null } })).statusCode,
    403,
  );
});

test("pb_app no puede borrar datos operativos ni historiales", async () => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    for (const t of [
      "incidencias", "eventos_asignacion", "asignaciones", "pasajeros_servicio",
      "validaciones_qr", "posiciones_gps", "ultima_posicion", "eventos_sincronizacion", "notificaciones",
    ]) {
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
