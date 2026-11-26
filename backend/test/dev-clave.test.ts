import assert from "node:assert/strict";
import test from "node:test";
import { validarEntornoDesarrollo } from "../scripts/dev-clave.js";

const local = {
  NODE_ENV: "development",
  MIGRATOR_DATABASE_URL: "postgresql://test:test@127.0.0.1:5432/pb_transporte_dev",
};

test("dev-clave acepta solo localhost y la base de desarrollo", () => {
  assert.equal(validarEntornoDesarrollo(local), local.MIGRATOR_DATABASE_URL);
  assert.equal(validarEntornoDesarrollo({
    ...local,
    MIGRATOR_DATABASE_URL: "postgres://test:test@[::1]:5432/pb_transporte_dev",
  }), "postgres://test:test@[::1]:5432/pb_transporte_dev");
});

test("dev-clave se niega en producción", () => {
  assert.throws(
    () => validarEntornoDesarrollo({ ...local, NODE_ENV: "production" }),
    /prohibido en producción/,
  );
});

test("dev-clave se niega para hosts remotos y bases diferentes", () => {
  assert.throws(
    () => validarEntornoDesarrollo({
      ...local,
      MIGRATOR_DATABASE_URL: "postgres://test:test@db.example.com:5432/pb_transporte_dev",
    }),
    /host de base de datos local/,
  );
  assert.throws(
    () => validarEntornoDesarrollo({
      ...local,
      MIGRATOR_DATABASE_URL: "postgres://test:test@localhost:5432/otra_base",
    }),
    /pb_transporte_dev/,
  );
});
