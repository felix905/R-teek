import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import pg from "pg";

// Corre como pb_app (DATABASE_URL). Cada prueba abre su transaccion y la deshace: no deja datos.
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
after(() => pool.end());

interface Mundo {
  T1: string; T2: string; C1: string; C2: string;
  coordT1: string; adminT1: string; coordT2: string; supC1: string; supC2: string; condA: string;
  condAId: string; condBId: string; docA: string; ctA1: string; ctA2: string; ctB1: string;
  vehT1: string; vehT2: string; empC1: string; empC2: string;
}

type Ctx = { usuario?: string; empresa?: string; plataforma?: boolean };

async function ctx(c: pg.PoolClient, x: Ctx) {
  // La prueba fija el contexto como lo haria el backend; los permisos efectivos se
  // calculan antes de apagar el modo plataforma para poder leer las tablas de identidad.
  await c.query("SELECT set_config('app.plataforma','on',true)");
  const permisos = x.usuario
    ? (
        await c.query(
          `SELECT COALESCE(string_agg(DISTINCT p.codigo, ','), '') AS codigos
             FROM usuario_roles ur
             JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
             JOIN permisos p ON p.id = rp.permiso_id
            WHERE ur.usuario_id = $1
              AND (ur.empresa_id IS NULL OR ur.empresa_id = $2)`,
          [x.usuario, x.empresa ?? null],
        )
      ).rows[0].codigos as string
    : "";
  await c.query(
    "SELECT set_config('app.usuario_id',$1,true), set_config('app.empresa_id',$2,true), set_config('app.plataforma',$3,true), set_config('app.permisos',$4,true)",
    [x.usuario ?? "", x.empresa ?? "", x.plataforma ? "on" : "off", permisos],
  );
}

async function rechaza(c: pg.PoolClient, q: string, p: unknown[] = [], code?: string) {
  await c.query("SAVEPOINT s");
  try {
    await c.query(q, p);
  } catch (e) {
    await c.query("ROLLBACK TO SAVEPOINT s");
    if (code) assert.equal((e as { code?: string }).code, code, `codigo esperado ${code}`);
    return;
  }
  await c.query("ROLLBACK TO SAVEPOINT s");
  assert.fail(`se esperaba rechazo: ${q}`);
}

async function enTx(fn: (c: pg.PoolClient, m: Mundo) => Promise<void>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const m = await montar(c);
    await fn(c, m);
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
}

async function montar(c: pg.PoolClient): Promise<Mundo> {
  await ctx(c, { plataforma: true });
  const sfx = randomUUID().slice(0, 8);
  const q = async (s: string, p: unknown[] = []) => (await c.query(s, p)).rows[0].id as string;

  const empresa = async (n: string, caps: string[]) => {
    const id = await q(
      "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ($1,$2,'VE',true) RETURNING id",
      [n, `${n}-${sfx}`],
    );
    for (const cap of caps) await c.query("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,$2)", [id, cap]);
    return id;
  };
  const T1 = await empresa("T1", ["transportista"]);
  const T2 = await empresa("T2", ["transportista"]);
  const C1 = await empresa("C1", ["cliente"]);
  const C2 = await empresa("C2", ["cliente"]);

  const usuario = async (n: string, empresaId: string, rol: string) => {
    const id = await q("INSERT INTO usuarios (email, nombre, estado) VALUES ($1,$2,'activo') RETURNING id", [`${n}-${sfx}@test.invalid`, n]);
    await c.query("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [empresaId, id]);
    await c.query("INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre = $3", [id, empresaId, rol]);
    return id;
  };
  const coordT1 = await usuario("coordT1", T1, "coordinador_transporte");
  const adminT1 = await usuario("adminT1", T1, "administrador_transportista");
  const coordT2 = await usuario("coordT2", T2, "coordinador_transporte");
  const supC1 = await usuario("supC1", C1, "supervisor_empresa_cliente");
  const supC2 = await usuario("supC2", C2, "supervisor_empresa_cliente");
  const condA = await usuario("condA", T1, "conductor");
  // El conductor A tambien es miembro de T2 con rol conductor.
  await c.query("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [T2, condA]);
  await c.query("INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id) SELECT $1, id, $2 FROM roles WHERE nombre = 'conductor'", [condA, T2]);

  const condAId = await q(
    "INSERT INTO conductores (usuario_id, nombres, apellidos, documento_tipo, documento_numero) VALUES ($1,'Ana','A','V',$2) RETURNING id",
    [condA, `A-${sfx}`],
  );
  const condBId = await q(
    "INSERT INTO conductores (nombres, apellidos, documento_tipo, documento_numero) VALUES ('Beto','B','V',$1) RETURNING id",
    [`B-${sfx}`],
  );
  const ct = (e: string, cd: string, u: string | null) =>
    q("INSERT INTO conductor_transportista (empresa_transportista_id, conductor_id, usuario_id) VALUES ($1,$2,$3) RETURNING id", [e, cd, u]);
  const ctA1 = await ct(T1, condAId, condA);
  const ctA2 = await ct(T2, condAId, condA);
  const ctB1 = await ct(T1, condBId, null);

  await c.query("INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id, referencia) VALUES ($1,$2,'T1-C1')", [C1, T1]);

  const veh = (e: string, placa: string) =>
    q("INSERT INTO vehiculos (empresa_id, placa, capacidad) VALUES ($1,$2,20) RETURNING id", [e, `${placa}-${sfx}`]);
  const vehT1 = await veh(T1, "AAA111");
  const vehT2 = await veh(T2, "BBB222");
  const emp = (e: string, n: string) =>
    q("INSERT INTO empleados (empresa_id, nombres, apellidos, codigo_empleado) VALUES ($1,$2,'X',$2) RETURNING id", [e, n]);
  const empC1 = await emp(C1, "E1");
  const empC2 = await emp(C2, "E2");

  return { T1, T2, C1, C2, coordT1, adminT1, coordT2, supC1, supC2, condA, condAId, condBId, docA: `A-${sfx}`, ctA1, ctA2, ctB1, vehT1, vehT2, empC1, empC2 };
}

const ids = (r: pg.QueryResult) => r.rows.map((x) => x.id as string).sort();

test("siembra: seis roles y permisos coherentes por ambito", async () => {
  await enTx(async (c) => {
    const roles = await c.query("SELECT nombre FROM roles ORDER BY nombre");
    assert.deepEqual(roles.rows.map((r) => r.nombre), [
      "administrador_general", "administrador_transportista", "conductor",
      "coordinador_transporte", "empleado_pasajero", "supervisor_empresa_cliente",
    ]);
    const malos = await c.query(
      "SELECT 1 FROM rol_permisos rp JOIN roles r ON r.id=rp.rol_id JOIN permisos p ON p.id=rp.permiso_id WHERE r.ambito <> p.ambito",
    );
    assert.equal(malos.rowCount, 0);
    await rechaza(c, "INSERT INTO rol_permisos (rol_id, permiso_id) SELECT r.id, p.id FROM roles r, permisos p WHERE r.nombre='conductor' AND p.codigo='empresas.gestionar'", [], "23514");
  });
});

test("transportista: ve y escribe solo lo suyo (vehiculos)", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    assert.deepEqual(ids(await c.query("SELECT id FROM vehiculos")), [m.vehT1]);
    const nuevo = await c.query("INSERT INTO vehiculos (empresa_id, placa, capacidad) VALUES ($1,'ZZZ999',10) RETURNING id", [m.T1]);
    assert.equal(nuevo.rowCount, 1);
    await rechaza(c, "INSERT INTO vehiculos (empresa_id, placa, capacidad) VALUES ($1,'HACK1',10)", [m.T2]);
    const upd = await c.query("UPDATE vehiculos SET estado='inactivo' WHERE id=$1", [m.vehT2]);
    assert.equal(upd.rowCount, 0, "no puede actualizar vehiculos de otra transportista");
    await rechaza(c, "UPDATE vehiculos SET empresa_id=$1 WHERE id=$2", [m.T2, m.vehT1]);
    await rechaza(c, "INSERT INTO vehiculos (empresa_id, placa, capacidad) VALUES ($1,'zzz999',10)", [m.T1], "23505");
  });
});

test("cliente: no ve ni toca vehiculos, conductores ni relaciones de transportistas", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.supC1, empresa: m.C1 });
    assert.equal((await c.query("SELECT 1 FROM vehiculos")).rowCount, 0);
    assert.equal((await c.query("SELECT 1 FROM conductores")).rowCount, 0);
    assert.equal((await c.query("SELECT 1 FROM conductor_transportista")).rowCount, 0);
    await rechaza(c, "INSERT INTO vehiculos (empresa_id, placa, capacidad) VALUES ($1,'X1',5)", [m.C1]);
  });
});

test("empleados: cada cliente ve y escribe solo los suyos; la transportista no los ve", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.supC1, empresa: m.C1 });
    assert.deepEqual(ids(await c.query("SELECT id FROM empleados")), [m.empC1]);
    await rechaza(c, "INSERT INTO empleados (empresa_id, nombres, apellidos) VALUES ($1,'Intruso','X')", [m.C2]);
    assert.equal((await c.query("UPDATE empleados SET estado='inactivo' WHERE id=$1", [m.empC2])).rowCount, 0);
    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    assert.equal((await c.query("SELECT 1 FROM empleados")).rowCount, 0);
    await rechaza(c, "INSERT INTO empleados (empresa_id, nombres, apellidos) VALUES ($1,'Z','Z')", [m.T1]);
  });
});

test("conductor multi-transportista: cada sesion ve solo su relacion y su identidad", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.condA, empresa: m.T1 });
    assert.deepEqual(ids(await c.query("SELECT id FROM conductor_transportista")), [m.ctA1]);
    assert.deepEqual(ids(await c.query("SELECT id FROM conductores")), [m.condAId]);
    assert.equal((await c.query("SELECT 1 FROM vehiculos")).rowCount, 0);
    assert.equal((await c.query("UPDATE conductor_transportista SET estado='terminado' WHERE id=$1", [m.ctA1])).rowCount, 0);

    await ctx(c, { usuario: m.condA, empresa: m.T2 });
    assert.deepEqual(ids(await c.query("SELECT id FROM conductor_transportista")), [m.ctA2]);

    // Cada transportista ve solo a sus conductores.
    await ctx(c, { usuario: m.coordT2, empresa: m.T2 });
    assert.deepEqual(ids(await c.query("SELECT id FROM conductor_transportista")), [m.ctA2]);
    assert.deepEqual(ids(await c.query("SELECT id FROM conductores")), [m.condAId]);
    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    assert.deepEqual(ids(await c.query("SELECT id FROM conductor_transportista")), [m.ctA1, m.ctB1].sort());
    assert.deepEqual(ids(await c.query("SELECT id FROM conductores")), [m.condAId, m.condBId].sort());
  });
});

test("conductores: la transportista crea sin usuario y no cambia la identidad global", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    const id = randomUUID(); // UUID generado por el cliente: RETURNING no se ve hasta existir la relacion
    await c.query("INSERT INTO conductores (id, nombres, apellidos, documento_tipo, documento_numero) VALUES ($1,'Nuevo','N','V',$2)", [id, `N-${id}`]);
    await c.query("INSERT INTO conductor_transportista (empresa_transportista_id, conductor_id) VALUES ($1,$2)", [m.T1, id]);
    assert.ok((await c.query("SELECT 1 FROM conductores WHERE id=$1", [id])).rowCount === 1);

    await rechaza(c, "INSERT INTO conductores (nombres, apellidos, documento_tipo, documento_numero, usuario_id) VALUES ('A','B','V','999',$1)", [m.supC1]);
    await rechaza(c, "INSERT INTO conductores (nombres, apellidos, documento_tipo, documento_numero) VALUES ('Dup','D','V',$1)", [m.docA], "23505");
    await rechaza(c, "UPDATE conductores SET documento_numero='CAMBIADO' WHERE id=$1", [id], "42501");
    await rechaza(c, "UPDATE conductores SET usuario_id=$1 WHERE id=$2", [m.supC1, id], "42501");
    assert.equal((await c.query("UPDATE conductores SET telefono='0414' WHERE id=$1", [id])).rowCount, 1);
    assert.equal((await c.query("UPDATE conductores SET telefono='0414' WHERE id=$1", [m.condBId])).rowCount, 1, "B es de T1");
    await ctx(c, { usuario: m.coordT2, empresa: m.T2 });
    assert.equal((await c.query("UPDATE conductores SET telefono='x' WHERE id=$1", [m.condBId])).rowCount, 0, "T2 no ve a B");
  });
});

test("plataforma enlaza usuario a conductor y se replica en sus relaciones", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { plataforma: true });
    await c.query("UPDATE conductores SET usuario_id=$1 WHERE id=$2", [m.supC2, m.condBId]);
    const r = await c.query("SELECT usuario_id FROM conductor_transportista WHERE id=$1", [m.ctB1]);
    assert.equal(r.rows[0].usuario_id, m.supC2);
  });
});

test("acuerdos: ambas partes los ven, terceros no; la transportista escribe solo los de sus clientes", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.supC1, empresa: m.C1 });
    assert.equal((await c.query("SELECT 1 FROM acuerdos_transporte")).rowCount, 1);
    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    assert.equal((await c.query("SELECT 1 FROM acuerdos_transporte")).rowCount, 1);
    await ctx(c, { usuario: m.supC2, empresa: m.C2 });
    assert.equal((await c.query("SELECT 1 FROM acuerdos_transporte")).rowCount, 0);
    await ctx(c, { usuario: m.coordT2, empresa: m.T2 });
    assert.equal((await c.query("SELECT 1 FROM acuerdos_transporte")).rowCount, 0);

    // Cliente creado por la plataforma: la transportista no puede firmar el acuerdo.
    await ctx(c, { usuario: m.adminT1, empresa: m.T1 });
    await rechaza(c, "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id) VALUES ($1,$2)", [m.C2, m.T1]);

    // Cliente dado de alta por la propia transportista: si puede crear y cambiar el acuerdo.
    await ctx(c, { plataforma: true });
    const clientePropio = (
      await c.query(
        "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo, creado_por_empresa_id) VALUES ('Cliente T1',$1,'VE',true,$2) RETURNING id",
        [`CT1-${randomUUID().slice(0, 8)}`, m.T1],
      )
    ).rows[0].id as string;
    await c.query("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,'cliente')", [clientePropio]);

    await ctx(c, { usuario: m.adminT1, empresa: m.T1 });
    const creado = await c.query(
      "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id) VALUES ($1,$2) RETURNING id",
      [clientePropio, m.T1],
    );
    assert.equal(creado.rowCount, 1);
    const actualizado = await c.query(
      "UPDATE acuerdos_transporte SET estado='terminado' WHERE empresa_transportista_id=$1",
      [m.T1],
    );
    assert.equal(actualizado.rowCount, 2, "actualiza los dos acuerdos visibles de T1");

    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    assert.equal((await c.query("UPDATE acuerdos_transporte SET estado='terminado'")).rowCount, 0);
  });
});

test("empresas: se ve a la contraparte del acuerdo y a nadie mas", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    assert.deepEqual(ids(await c.query("SELECT id FROM empresas")), [m.T1, m.C1].sort());
    await ctx(c, { usuario: m.supC1, empresa: m.C1 });
    assert.deepEqual(ids(await c.query("SELECT id FROM empresas")), [m.T1, m.C1].sort());
    await ctx(c, { usuario: m.supC2, empresa: m.C2 });
    assert.deepEqual(ids(await c.query("SELECT id FROM empresas")), [m.C2]);
    await ctx(c, { usuario: m.coordT2, empresa: m.T2 });
    assert.deepEqual(ids(await c.query("SELECT id FROM empresas")), [m.T2]);
  });
});

test("integridad: capacidades y acuerdo vigente unico", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { plataforma: true });
    await rechaza(c, "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id) VALUES ($1,$2)", [m.C1, m.T1], "23505");
    await rechaza(c, "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id) VALUES ($1,$2)", [m.T2, m.T1], "23514");
    await rechaza(c, "INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id) VALUES ($1,$1)", [m.C1], "23514");
    await rechaza(c, "INSERT INTO vehiculos (empresa_id, placa, capacidad) VALUES ($1,'CLI1',5)", [m.C1], "23514");
    await rechaza(c, "INSERT INTO empleados (empresa_id, nombres, apellidos) VALUES ($1,'T','T')", [m.T1], "23514");
    await rechaza(c, "INSERT INTO conductor_transportista (empresa_transportista_id, conductor_id) VALUES ($1,$2)", [m.C1, m.condBId], "23514");
    // Un acuerdo terminado permite crear otro vigente para la misma pareja.
    await c.query("UPDATE acuerdos_transporte SET estado='terminado' WHERE empresa_cliente_id=$1 AND empresa_transportista_id=$2", [m.C1, m.T1]);
    await c.query("INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id) VALUES ($1,$2)", [m.C1, m.T1]);
  });
});

test("QR: un unico activo, renovacion con historial, inmutable y aislado", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { usuario: m.supC1, empresa: m.C1 });
    const q1 = (await c.query("INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,'h1') RETURNING id", [m.C1, m.empC1])).rows[0].id as string;
    await rechaza(c, "INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,'h2')", [m.C1, m.empC1], "23505");
    await rechaza(c, "UPDATE empleado_qr SET token_hash='otro' WHERE id=$1", [q1], "23514");

    // Renovar = revocar el activo y emitir otro.
    await c.query("UPDATE empleado_qr SET revocado_en=now(), motivo_revocacion='perdido' WHERE id=$1", [q1]);
    await c.query("INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,'h2')", [m.C1, m.empC1]);
    assert.equal((await c.query("SELECT 1 FROM empleado_qr WHERE empleado_id=$1", [m.empC1])).rowCount, 2);
    await rechaza(c, "UPDATE empleado_qr SET revocado_en=NULL WHERE id=$1", [q1], "23514");

    // Otro cliente y la transportista no ven ni emiten QR de este empleado.
    await ctx(c, { usuario: m.supC2, empresa: m.C2 });
    assert.equal((await c.query("SELECT 1 FROM empleado_qr")).rowCount, 0);
    await rechaza(c, "INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,'h3')", [m.C1, m.empC1]);
    await ctx(c, { usuario: m.coordT1, empresa: m.T1 });
    assert.equal((await c.query("SELECT 1 FROM empleado_qr")).rowCount, 0);

    // Ni siquiera plataforma puede mezclar empresa y empleado (clave foranea compuesta).
    await ctx(c, { plataforma: true });
    const libre = (await c.query("INSERT INTO empleados (empresa_id, nombres, apellidos) VALUES ($1,'Libre','L') RETURNING id", [m.C1])).rows[0].id as string;
    await rechaza(c, "INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,'h4')", [m.C2, libre], "23503");
  });
});

test("pb_app no puede borrar historial", async () => {
  await enTx(async (c, m) => {
    await ctx(c, { plataforma: true });
    for (const t of ["vehiculos", "empleados", "empleado_qr", "conductores", "conductor_transportista", "acuerdos_transporte"]) {
      await rechaza(c, `DELETE FROM ${t}`, [], "42501");
    }
    assert.ok(m.T1);
  });
});
