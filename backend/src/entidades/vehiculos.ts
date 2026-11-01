import { withContext } from "../db.js";
import { mapear, auditar, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarVehiculos(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam } = herramientas;

  interface VehiculoBody { placa: string; marca?: string; modelo?: string; anio?: number; capacidad: number }

  app.get("/api/vehiculos", { preHandler: requiere("vehiculos.ver") }, async (req) => {
    const r = await withContext(ctxDe(req.sesion!), (c) =>
      c.query("SELECT id, empresa_id, placa, marca, modelo, anio, capacidad, estado FROM vehiculos ORDER BY placa"),
    );
    return r.rows;
  });

  app.post(
    "/api/vehiculos",
    {
      preHandler: requiere("vehiculos.gestionar"),
      schema: {
        body: {
          type: "object", required: ["placa", "capacidad"], additionalProperties: false,
          properties: {
            placa: { type: "string", minLength: 1, maxLength: 20 },
            marca: { type: "string", maxLength: 60 },
            modelo: { type: "string", maxLength: 60 },
            anio: { type: "integer", minimum: 1950, maximum: 2100 },
            capacidad: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const b = req.body as VehiculoBody;
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const r = await c.query(
            `INSERT INTO vehiculos (empresa_id, placa, marca, modelo, anio, capacidad)
             VALUES ($1, upper($2), $3, $4, $5, $6) RETURNING id`,
            [s.empresaId, b.placa, b.marca ?? null, b.modelo ?? null, b.anio ?? null, b.capacidad],
          );
          await auditar(c, s, req.ip, "crear", "vehiculo", r.rows[0].id, { placa: b.placa.toUpperCase() });
          return r.rows[0].id as string;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/vehiculos/:id",
    {
      preHandler: requiere("vehiculos.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            placa: { type: "string", minLength: 1, maxLength: 20 },
            marca: { type: "string", maxLength: 60 },
            modelo: { type: "string", maxLength: 60 },
            anio: { type: "integer", minimum: 1950, maximum: 2100 },
            capacidad: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as Partial<VehiculoBody>;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const asignar = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      if (b.placa !== undefined) {
        vals.push(b.placa);
        sets.push(`placa = upper($${vals.length})`);
      }
      if (b.marca !== undefined) asignar("marca", b.marca);
      if (b.modelo !== undefined) asignar("modelo", b.modelo);
      if (b.anio !== undefined) asignar("anio", b.anio);
      if (b.capacidad !== undefined) asignar("capacidad", b.capacidad);
      if (!sets.length) return reply.code(400).send({ error: "cuerpo_vacio" });
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          vals.push(id);
          const u = await c.query(
            `UPDATE vehiculos SET ${sets.join(", ")} WHERE id = $${vals.length}
             RETURNING id, empresa_id, placa, marca, modelo, anio, capacidad, estado`,
            vals,
          );
          if (!u.rows[0]) return null;
          await auditar(c, s, req.ip, "editar", "vehiculo", id, u.rows[0]);
          return u.rows[0];
        });
        if (!fila) return reply.code(404).send({ error: "no_encontrado" });
        return fila;
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );
}
