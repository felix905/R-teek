import assert from "node:assert/strict";
import test, { after } from "node:test";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
after(() => pool.end());

test("pb_app no es superusuario ni evita RLS", async () => {
  const r = await pool.query(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
  );
  assert.equal(r.rows[0].rolsuper, false);
  assert.equal(r.rows[0].rolbypassrls, false);
});

test("una empresa no lee ni escribe datos de otra", async () => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    const a = (await c.query(
      "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ('Demo A','TEST-A','VE',true) RETURNING id",
    )).rows[0].id as string;
    const b = (await c.query(
      "INSERT INTO empresas (razon_social, identificador_fiscal, pais, es_demo) VALUES ('Demo B','TEST-B','VE',true) RETURNING id",
    )).rows[0].id as string;
    const u = (await c.query(
      "INSERT INTO usuarios (email, nombre) VALUES ('demo-b@test.invalid','Demo B') RETURNING id",
    )).rows[0].id as string;
    await c.query("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [b, u]);

    // Contexto: empresa A, sin plataforma.
    await c.query("SELECT set_config('app.plataforma','off',true), set_config('app.empresa_id',$1,true)", [a]);

    const empresas = await c.query("SELECT id FROM empresas");
    assert.deepEqual(empresas.rows.map((r) => r.id), [a]);

    const membresias = await c.query("SELECT 1 FROM membresias");
    assert.equal(membresias.rowCount, 0);

    const usuarios = await c.query("SELECT 1 FROM usuarios");
    assert.equal(usuarios.rowCount, 0);

    await assert.rejects(() =>
      c.query("INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')", [b, u]),
    );
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
});
