import { randomUUID } from "node:crypto";
import { hashToken, nuevoToken } from "../auth.js";
import { withContext } from "../db.js";
import { mapear, auditar, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarEmpleados(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam } = herramientas;

  interface EmpleadoBody {
    codigo_empleado?: string; nombres: string; apellidos: string;
    documento_tipo?: string; documento_numero?: string; telefono?: string;
  }

  app.get("/api/empleados", { preHandler: requiere("empleados.ver") }, async (req) => {
    const r = await withContext(ctxDe(req.sesion!), (c) =>
      c.query(`SELECT id, empresa_id, codigo_empleado, nombres, apellidos, documento_tipo, documento_numero, telefono, estado
                 FROM empleados ORDER BY apellidos, nombres`),
    );
    return r.rows;
  });

  app.get(
    "/api/empleado/servicios",
    { preHandler: requiere("empleado.servicios.ver") },
    async (req) => {
      const s = req.sesion!;
      const r = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT ps.servicio_id, ps.estado AS autorizacion_estado,
                  s.codigo, s.tipo, s.fecha_servicio::text AS fecha_servicio,
                  s.hora_salida, s.hora_llegada_estimada, s.estado,
                  s.estado_ejecucion, s.origen_nombre, s.destino_nombre
             FROM pasajeros_servicio ps
             JOIN servicios s ON s.id = ps.servicio_id
            WHERE ps.estado = 'autorizado'
              AND s.fecha_servicio >= current_date
              AND s.estado <> 'cancelado'
              AND s.estado_ejecucion NOT IN ('completado', 'interrumpido')
            ORDER BY s.fecha_servicio, s.hora_salida
            LIMIT 100`,
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/empleados",
    {
      preHandler: requiere("empleados.gestionar"),
      schema: {
        body: {
          type: "object", required: ["nombres", "apellidos"], additionalProperties: false,
          properties: {
            codigo_empleado: { type: "string", maxLength: 50 },
            nombres: { type: "string", minLength: 1, maxLength: 120 },
            apellidos: { type: "string", minLength: 1, maxLength: 120 },
            documento_tipo: { type: "string", maxLength: 20 },
            documento_numero: { type: "string", maxLength: 40 },
            telefono: { type: "string", maxLength: 40 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const b = req.body as EmpleadoBody;
      const id = randomUUID();
      try {
        await withContext(ctxDe(s), async (c) => {
          await c.query(
            `INSERT INTO empleados (id, empresa_id, codigo_empleado, nombres, apellidos, documento_tipo, documento_numero, telefono)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [id, s.empresaId, b.codigo_empleado ?? null, b.nombres, b.apellidos, b.documento_tipo ?? null, b.documento_numero ?? null, b.telefono ?? null],
          );
          await auditar(c, s, req.ip, "crear", "empleado", id, { codigo_empleado: b.codigo_empleado ?? null });
        });
      } catch (e) {
        return mapear(reply, e);
      }
      return reply.code(201).send({ id });
    },
  );

  app.post(
    "/api/empleado/qr/renovar",
    { preHandler: requiere("empleado.qr.renovar") },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const token = nuevoToken();
      try {
        const empleadoId = await withContext(ctxDe(s), async (c) => {
          const e = await c.query(
            "SELECT id, empresa_id FROM empleados WHERE usuario_id = $1 AND estado = 'activo'",
            [s.usuarioId],
          );
          if (!e.rows[0]) return null;
          await c.query(
            "UPDATE empleado_qr SET revocado_en = now(), motivo_revocacion = 'renovacion' WHERE empleado_id = $1 AND revocado_en IS NULL",
            [e.rows[0].id],
          );
          await c.query(
            "INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,$3)",
            [e.rows[0].empresa_id, e.rows[0].id, hashToken(token)],
          );
          await auditar(c, s, req.ip, "renovar_qr", "empleado", e.rows[0].id as string, null);
          return e.rows[0].id as string;
        });
        if (!empleadoId) return reply.code(404).send({ error: "no_encontrado" });
      } catch (e) {
        return mapear(reply, e);
      }
      return { qr_token: token };
    },
  );

  app.post(
    "/api/empleados/:id/qr/imprimir",
    {
      preHandler: requiere("empleado.qr.imprimir"),
      schema: { params: uuidParam },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const { id } = req.params as { id: string };
      const token = nuevoToken();
      try {
        const emitido = await withContext(ctxDe(s), async (c) => {
          const empleado = await c.query(
            "SELECT id, empresa_id FROM empleados WHERE id = $1 AND estado = 'activo'",
            [id],
          );
          if (!empleado.rows[0]) return false;
          await c.query(
            `UPDATE empleado_qr
                SET revocado_en = now(), motivo_revocacion = 'impresion_por_supervisor'
              WHERE empleado_id = $1 AND empresa_id = $2 AND revocado_en IS NULL`,
            [id, empleado.rows[0].empresa_id],
          );
          await c.query(
            "INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,$3)",
            [empleado.rows[0].empresa_id, id, hashToken(token)],
          );
          await auditar(c, s, req.ip, "imprimir_qr", "empleado", id, {
            motivo: "emision_por_supervisor",
          });
          return true;
        });
        if (!emitido) return reply.code(404).send({ error: "no_encontrado" });
      } catch (e) {
        return mapear(reply, e);
      }
      return { qr_token: token };
    },
  );

  app.post(
    "/api/empleados/:id/qr/revocar",
    {
      preHandler: requiere("qr.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: ["object", "null"], additionalProperties: false,
          properties: { motivo: { type: "string", maxLength: 200 } },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const { motivo } = (req.body ?? {}) as { motivo?: string };
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          const u = await c.query(
            `UPDATE empleado_qr SET revocado_en = now(), motivo_revocacion = $1
              WHERE empleado_id = $2 AND revocado_en IS NULL RETURNING empresa_id`,
            [motivo ?? null, id],
          );
          if (!u.rows[0]) return false;
          await auditar(c, s, req.ip, "revocar_qr", "empleado", id, { motivo: motivo ?? null });
          return true;
        });
        if (!ok) return reply.code(404).send({ error: "no_encontrado" });
      } catch (e) {
        return mapear(reply, e);
      }
      return { id, revocado: true };
    },
  );

  app.patch(
    "/api/empleados/:id",
    {
      preHandler: requiere("empleados.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            codigo_empleado: { type: "string", maxLength: 50 },
            nombres: { type: "string", minLength: 1, maxLength: 120 },
            apellidos: { type: "string", minLength: 1, maxLength: 120 },
            documento_tipo: { type: "string", maxLength: 20 },
            documento_numero: { type: "string", maxLength: 40 },
            telefono: { type: "string", maxLength: 40 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as Partial<EmpleadoBody>;
      if ((b.documento_tipo !== undefined) !== (b.documento_numero !== undefined)) {
        return reply.code(400).send({ error: "documento_incompleto" });
      }
      const sets: string[] = [];
      const vals: unknown[] = [];
      const asignar = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      if (b.codigo_empleado !== undefined) asignar("codigo_empleado", b.codigo_empleado);
      if (b.nombres !== undefined) asignar("nombres", b.nombres);
      if (b.apellidos !== undefined) asignar("apellidos", b.apellidos);
      if (b.documento_tipo !== undefined) asignar("documento_tipo", b.documento_tipo);
      if (b.documento_numero !== undefined) asignar("documento_numero", b.documento_numero);
      if (b.telefono !== undefined) asignar("telefono", b.telefono);
      if (!sets.length) return reply.code(400).send({ error: "cuerpo_vacio" });
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          vals.push(id);
          const u = await c.query(
            `UPDATE empleados SET ${sets.join(", ")} WHERE id = $${vals.length}
             RETURNING id, empresa_id, codigo_empleado, nombres, apellidos, documento_tipo, documento_numero, telefono, estado`,
            vals,
          );
          if (!u.rows[0]) return null;
          await auditar(c, s, req.ip, "editar", "empleado", id, u.rows[0]);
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
