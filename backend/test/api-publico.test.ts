import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool, withContext } from "../src/db.js";

const admin = new pg.Pool({ connectionString: process.env.MIGRATOR_DATABASE_URL });
const sfx = randomUUID().slice(0, 8);
const patron = `%-${sfx}@example.invalid`;
const appValidation = await buildApp({ logger: false });
const app = await buildApp({ logger: false });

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

async function limpiar() {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.plataforma','on',true)");
    await c.query("ALTER TABLE solicitudes_web NO FORCE ROW LEVEL SECURITY");
    await c.query("DELETE FROM solicitudes_web WHERE email LIKE $1", [patron]);
    await c.query("ALTER TABLE solicitudes_web FORCE ROW LEVEL SECURITY");
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

after(async () => {
  try {
    await limpiar();
  } finally {
    await appValidation.close();
    await app.close();
    await admin.end();
    await pool.end();
  }
});

test("el contacto público valida datos y consentimiento", async () => {
  const invalid = await appValidation.inject({
    method: "POST",
    url: "/api/publico/contacto",
    payload: {
      nombre: "Prueba", email: `test-${sfx}@example.invalid`, empresa: "Demo",
      mensaje: "Consulta de prueba suficientemente larga", acepto_privacidad: false,
    },
  });
  assert.equal(invalid.statusCode, 400);
});

test("el formulario persiste el contacto, limita solicitudes y no expone datos", async () => {
  for (let i = 0; i < 5; i++) {
    const response = await app.inject({
      method: "POST",
      url: "/api/publico/contacto",
      payload: {
        nombre: `Contacto ${i}`,
        email: `User${i}-${sfx}@Example.Invalid`,
        empresa: "Empresa de prueba",
        telefono: "000-000",
        mensaje: "Consulta ficticia para probar el formulario público.",
        acepto_privacidad: true,
      },
    });
    assert.equal(response.statusCode, 201, response.body);
    assert.deepEqual(response.json(), { recibido: true });
  }
  const limite = await app.inject({
    method: "POST",
    url: "/api/publico/contacto",
    payload: {
      nombre: "Contacto extra", email: `extra-${sfx}@example.invalid`,
      empresa: "Empresa de prueba",
      mensaje: "Esta consulta debe superar el límite configurado.",
      acepto_privacidad: true,
    },
  });
  assert.equal(limite.statusCode, 429);

  const guardadas = await sql(
    "SELECT count(*)::int AS total FROM solicitudes_web WHERE email LIKE $1",
    [patron],
  );
  assert.equal(guardadas.rows[0].total, 5);
  const anonimo = await withContext(
    { usuarioId: null, empresaId: null, plataforma: false, modoPublico: true },
    (c) => c.query("SELECT id FROM solicitudes_web"),
  );
  assert.equal(anonimo.rowCount, 0);
  const deleteGrant = await sql(
    "SELECT has_table_privilege('pb_app', 'solicitudes_web', 'DELETE') AS permitido",
  );
  assert.equal(deleteGrant.rows[0].permitido, false);
});
