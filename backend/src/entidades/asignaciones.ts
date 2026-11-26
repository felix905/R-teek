import type pg from "pg";
import { withContext } from "../db.js";
import { mapear, auditar, uuidParam, ReglaError, eventoAsignacion } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarAsignaciones(herramientas: Herramientas) {
  const { app, ctxDe, requiere, mapear, auditar, uuidParam, ReglaError } = herramientas;

  interface AsignacionBody {
    servicio_id: string;
    conductor_transportista_id: string;
    vehiculo_id: string;
  }

  interface ReasignacionBody {
    conductor_transportista_id: string;
    vehiculo_id: string;
    motivo?: string;
  }

  const asignacionSelect = `
    SELECT a.id, a.estado, a.propuesta_en, a.respondida_en, a.respuesta_motivo,
           a.asignado_desde, a.asignado_hasta,
           a.empresa_transportista_id, a.servicio_id,
           a.conductor_transportista_id, a.conductor_id, a.vehiculo_id,
           s.codigo, s.fecha_servicio::text AS fecha_servicio, s.tipo,
           s.hora_salida, s.hora_llegada_estimada,
           s.estado AS servicio_estado, s.estado_ejecucion,
           s.origen_nombre, s.destino_nombre,
           ec.razon_social AS empresa_cliente_nombre,
           r.nombre AS ruta_nombre,
           c.nombres || ' ' || c.apellidos AS conductor_nombre, c.telefono AS conductor_telefono,
           ct.licencia_numero, ct.licencia_vencimiento::text AS licencia_vencimiento,
           v.placa AS vehiculo_placa, v.marca AS vehiculo_marca, v.modelo AS vehiculo_modelo, v.capacidad AS vehiculo_capacidad
      FROM asignaciones a
      JOIN servicios s ON s.id = a.servicio_id
      JOIN empresas ec ON ec.id = s.empresa_cliente_id
      JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
      JOIN conductores c ON c.id = a.conductor_id
      JOIN vehiculos v ON v.id = a.vehiculo_id
      LEFT JOIN rutas r ON r.id = s.ruta_id`;

  async function bloqueoAgenda(
    c: pg.PoolClient, empresaId: string, conductorRelId: string, vehiculoId: string, servicioId: string,
  ): Promise<"conductor_ocupado" | "vehiculo_ocupado" | null> {
    const r = await c.query(
      `WITH nuevo AS (
         SELECT hora_salida AS ini,
                COALESCE(hora_llegada_estimada, hora_salida + interval '2 hours') AS fin
           FROM servicios WHERE id = $1
       )
       SELECT
         EXISTS (
           SELECT 1 FROM asignaciones a
             JOIN servicios s ON s.id = a.servicio_id
             CROSS JOIN nuevo n
            WHERE a.empresa_transportista_id = $2
              AND a.estado IN ('pendiente','aceptada')
              AND a.servicio_id <> $1
              AND s.estado <> 'cancelado'
              AND a.conductor_transportista_id = $3
              AND s.hora_salida < n.fin
              AND n.ini < COALESCE(s.hora_llegada_estimada, s.hora_salida + interval '2 hours')
         ) AS conductor,
         EXISTS (
           SELECT 1 FROM asignaciones a
             JOIN servicios s ON s.id = a.servicio_id
             CROSS JOIN nuevo n
            WHERE a.empresa_transportista_id = $2
              AND a.estado IN ('pendiente','aceptada')
              AND a.servicio_id <> $1
              AND s.estado <> 'cancelado'
              AND a.vehiculo_id = $4
              AND s.hora_salida < n.fin
              AND n.ini < COALESCE(s.hora_llegada_estimada, s.hora_salida + interval '2 hours')
         ) AS vehiculo`,
      [servicioId, empresaId, conductorRelId, vehiculoId],
    );
    if (r.rows[0].conductor) return "conductor_ocupado";
    if (r.rows[0].vehiculo) return "vehiculo_ocupado";
    return null;
  }

  async function validarRecursos(
    c: pg.PoolClient, empresaId: string, conductorRelId: string, vehiculoId: string,
  ): Promise<void> {
    const ct = await c.query(
      `SELECT conductor_id, estado, licencia_vencimiento
         FROM conductor_transportista
        WHERE id = $1 AND empresa_transportista_id = $2`,
      [conductorRelId, empresaId],
    );
    if (!ct.rows[0]) throw new ReglaError(422, "conductor_no_disponible");
    if (ct.rows[0].estado !== "activo") throw new ReglaError(422, "conductor_no_disponible");
    const licencia = ct.rows[0].licencia_vencimiento as string | null;
    if (licencia && licencia < new Date().toISOString().slice(0, 10)) {
      throw new ReglaError(422, "conductor_no_disponible");
    }
    const v = await c.query("SELECT estado FROM vehiculos WHERE id = $1 AND empresa_id = $2", [vehiculoId, empresaId]);
    if (!v.rows[0] || v.rows[0].estado !== "activo") throw new ReglaError(422, "vehiculo_no_disponible");
  }

  app.get("/api/asignaciones", { preHandler: requiere("asignaciones.ver") }, async (req) => {
    const r = await withContext(ctxDe(req.sesion!), (c) =>
      c.query(`${asignacionSelect} ORDER BY s.fecha_servicio DESC, s.hora_salida DESC`),
    );
    return r.rows;
  });

  app.post(
    "/api/asignaciones",
    {
      preHandler: requiere("asignaciones.gestionar"),
      schema: {
        body: {
          type: "object", required: ["servicio_id", "conductor_transportista_id", "vehiculo_id"], additionalProperties: false,
          properties: {
            servicio_id: { type: "string", format: "uuid" },
            conductor_transportista_id: { type: "string", format: "uuid" },
            vehiculo_id: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const b = req.body as AsignacionBody;
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const serv = await c.query(
            "SELECT empresa_transportista_id, estado FROM servicios WHERE id = $1",
            [b.servicio_id],
          );
          if (!serv.rows[0]) throw new ReglaError(404, "no_encontrado");
          const empresaId = serv.rows[0].empresa_transportista_id as string;
          if (!s.plataforma && empresaId !== s.empresaId) throw new ReglaError(404, "no_encontrado");
          if (serv.rows[0].estado === "cancelado") throw new ReglaError(422, "servicio_cancelado");

          const vigente = await c.query(
            "SELECT 1 FROM asignaciones WHERE servicio_id = $1 AND estado IN ('pendiente','aceptada')",
            [b.servicio_id],
          );
          if (vigente.rows[0]) throw new ReglaError(409, "asignacion_duplicada");

          await validarRecursos(c, empresaId, b.conductor_transportista_id, b.vehiculo_id);
          const choque = await bloqueoAgenda(c, empresaId, b.conductor_transportista_id, b.vehiculo_id, b.servicio_id);
          if (choque) throw new ReglaError(409, choque);

          const ct = await c.query("SELECT conductor_id FROM conductor_transportista WHERE id = $1", [b.conductor_transportista_id]);
          const ins = await c.query(
            `INSERT INTO asignaciones (empresa_transportista_id, servicio_id, conductor_transportista_id,
                                       conductor_id, vehiculo_id, asignado_por)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [empresaId, b.servicio_id, b.conductor_transportista_id, ct.rows[0].conductor_id, b.vehiculo_id, s.usuarioId],
          );
          const asignacionId = ins.rows[0].id as string;
          await eventoAsignacion(c, empresaId, asignacionId, s.usuarioId, "propuesta", null, {
            servicio_id: b.servicio_id,
            conductor_transportista_id: b.conductor_transportista_id,
            vehiculo_id: b.vehiculo_id,
          });
          await auditar(c, s, req.ip, "crear", "asignacion", asignacionId, {
            servicio_id: b.servicio_id,
            conductor_transportista_id: b.conductor_transportista_id,
            vehiculo_id: b.vehiculo_id,
            estado: "pendiente",
          });
          return asignacionId;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/asignaciones/:id/reasignar",
    {
      preHandler: requiere("asignaciones.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["conductor_transportista_id", "vehiculo_id"], additionalProperties: false,
          properties: {
            conductor_transportista_id: { type: "string", format: "uuid" },
            vehiculo_id: { type: "string", format: "uuid" },
            motivo: { type: "string", maxLength: 300 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as ReasignacionBody;
      try {
        const nuevoId = await withContext(ctxDe(s), async (c) => {
          const a = await c.query(
            `SELECT id, empresa_transportista_id, servicio_id, estado
               FROM asignaciones WHERE id = $1 FOR UPDATE`,
            [id],
          );
          if (!a.rows[0]) throw new ReglaError(404, "no_encontrado");
          if (!["pendiente", "aceptada"].includes(a.rows[0].estado as string)) {
            throw new ReglaError(422, "transicion_invalida");
          }
          const empresaId = a.rows[0].empresa_transportista_id as string;
          const servicioId = a.rows[0].servicio_id as string;
          const serv = await c.query("SELECT estado FROM servicios WHERE id = $1", [servicioId]);
          if (serv.rows[0]?.estado === "cancelado") throw new ReglaError(422, "servicio_cancelado");

          await validarRecursos(c, empresaId, b.conductor_transportista_id, b.vehiculo_id);

          await c.query(
            `UPDATE asignaciones
                SET estado = 'reemplazada',
                    asignado_hasta = CASE WHEN estado = 'aceptada' THEN now() ELSE asignado_hasta END
              WHERE id = $1`,
            [id],
          );
          const choque = await bloqueoAgenda(c, empresaId, b.conductor_transportista_id, b.vehiculo_id, servicioId);
          if (choque) throw new ReglaError(409, choque);

          const ct = await c.query("SELECT conductor_id FROM conductor_transportista WHERE id = $1", [b.conductor_transportista_id]);
          const ins = await c.query(
            `INSERT INTO asignaciones (empresa_transportista_id, servicio_id, conductor_transportista_id,
                                       conductor_id, vehiculo_id, asignado_por)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [empresaId, servicioId, b.conductor_transportista_id, ct.rows[0].conductor_id, b.vehiculo_id, s.usuarioId],
          );
          const asignacionId = ins.rows[0].id as string;
          await eventoAsignacion(c, empresaId, id, s.usuarioId, "reasignacion", b.motivo ?? null, {
            reemplazada_por: asignacionId,
          });
          await eventoAsignacion(c, empresaId, asignacionId, s.usuarioId, "propuesta", b.motivo ?? null, {
            servicio_id: servicioId,
            reemplaza: id,
            conductor_transportista_id: b.conductor_transportista_id,
            vehiculo_id: b.vehiculo_id,
          });
          await c.query(
            "UPDATE servicios SET estado = 'planificado' WHERE id = $1 AND estado = 'asignado'",
            [servicioId],
          );
          await auditar(c, s, req.ip, "reasignar", "asignacion", asignacionId, {
            reemplaza: id,
            servicio_id: servicioId,
            conductor_transportista_id: b.conductor_transportista_id,
            vehiculo_id: b.vehiculo_id,
            motivo: b.motivo ?? null,
          });
          return asignacionId;
        });
        return reply.code(201).send({ id: nuevoId });
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/asignaciones/:id/cancelar",
    {
      preHandler: requiere("asignaciones.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: ["object", "null"], additionalProperties: false,
          properties: { motivo: { type: "string", maxLength: 300 } },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const { motivo } = (req.body ?? {}) as { motivo?: string };
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          const a = await c.query(
            "SELECT id, empresa_transportista_id, servicio_id, estado FROM asignaciones WHERE id = $1 FOR UPDATE",
            [id],
          );
          if (!a.rows[0]) throw new ReglaError(404, "no_encontrado");
          if (!["pendiente", "aceptada"].includes(a.rows[0].estado as string)) {
            throw new ReglaError(422, "transicion_invalida");
          }
          const empresaId = a.rows[0].empresa_transportista_id as string;
          const servicioId = a.rows[0].servicio_id as string;
          const u = await c.query(
            `UPDATE asignaciones
                SET estado = 'cancelada',
                    asignado_hasta = CASE WHEN estado = 'aceptada' THEN now() ELSE asignado_hasta END
              WHERE id = $1 RETURNING id, estado`,
            [id],
          );
          await eventoAsignacion(c, empresaId, id, s.usuarioId, "cancelacion", motivo ?? null, { estado: "cancelada" });
          await c.query(
            "UPDATE servicios SET estado = 'planificado' WHERE id = $1 AND estado = 'asignado'",
            [servicioId],
          );
          await auditar(c, s, req.ip, "cancelar", "asignacion", id, { estado: "cancelada", motivo: motivo ?? null });
          return u.rows[0];
        });
        return fila;
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.get("/api/conductor/asignaciones", { preHandler: requiere("conductor.perfil_propio") }, async (req) => {
    const r = await withContext(ctxDe(req.sesion!), (c) =>
      c.query(
        `${asignacionSelect}
          ORDER BY (a.estado IN ('pendiente','aceptada')) DESC, s.fecha_servicio, s.hora_salida`,
      ),
    );
    return r.rows;
  });

  app.patch(
    "/api/asignaciones/:id/responder",
    {
      preHandler: requiere("conductor.perfil_propio"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["aceptar"], additionalProperties: false,
          properties: {
            aceptar: { type: "boolean" },
            motivo: { type: "string", maxLength: 300 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const { aceptar, motivo } = req.body as { aceptar: boolean; motivo?: string };
      if (!aceptar && !motivo?.trim()) return reply.code(400).send({ error: "motivo_requerido" });
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          const a = await c.query(
            `SELECT a.id, a.estado, a.empresa_transportista_id, a.servicio_id
               FROM asignaciones a
               JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
              WHERE a.id = $1 AND ct.usuario_id = $2
              FOR UPDATE OF a`,
            [id, s.usuarioId],
          );
          if (!a.rows[0]) throw new ReglaError(404, "no_encontrado");
          if (a.rows[0].estado !== "pendiente") throw new ReglaError(422, "transicion_invalida");
          const empresaId = a.rows[0].empresa_transportista_id as string;
          const servicioId = a.rows[0].servicio_id as string;
          const serv = await c.query("SELECT estado FROM servicios WHERE id = $1", [servicioId]);
          if (serv.rows[0]?.estado === "cancelado") throw new ReglaError(422, "servicio_cancelado");

          const estado = aceptar ? "aceptada" : "rechazada";
          const u = await c.query(
            `UPDATE asignaciones
                SET estado = $1,
                    respondida_en = now(),
                    respuesta_motivo = $2,
                    asignado_desde = CASE WHEN $3 THEN now() ELSE NULL END
              WHERE id = $4 RETURNING id, estado`,
            [estado, aceptar ? null : motivo!.trim(), aceptar, id],
          );
          await eventoAsignacion(c, empresaId, id, s.usuarioId, aceptar ? "aceptacion" : "rechazo", motivo?.trim() ?? null, {
            estado,
          });
          if (aceptar) {
            await c.query(
              "UPDATE servicios SET estado = 'asignado' WHERE id = $1 AND estado = 'planificado'",
              [servicioId],
            );
          }
          await auditar(c, s, req.ip, aceptar ? "aceptar_asignacion" : "rechazar_asignacion", "asignacion", id, {
            estado,
            motivo: motivo?.trim() ?? null,
          });
          return u.rows[0];
        });
        return fila;
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  // La plataforma enlaza la cuenta de usuario con la identidad global del conductor.
  app.patch(
    "/api/conductores/:id/vinculo",
    {
      preHandler: requiere("conductores.vincular"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["usuario_id"], additionalProperties: false,
          properties: { usuario_id: { anyOf: [{ type: "string", format: "uuid" }, { type: "null" }] } },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const { usuario_id } = req.body as { usuario_id: string | null };
      try {
        await withContext(ctxDe(s), async (c) => {
          const existe = await c.query("SELECT 1 FROM conductores WHERE id = $1", [id]);
          if (!existe.rows[0]) throw new ReglaError(404, "no_encontrado");
          if (usuario_id) {
            const relaciones = await c.query(
              "SELECT count(*)::int AS total FROM conductor_transportista WHERE conductor_id = $1 AND estado = 'activo'",
              [id],
            );
            if (!relaciones.rows[0].total) throw new ReglaError(422, "conductor_sin_relacion");
            const faltan = await c.query(
              `SELECT 1
                 FROM conductor_transportista ct
                WHERE ct.conductor_id = $1 AND ct.estado = 'activo'
                  AND NOT EXISTS (
                    SELECT 1 FROM membresias m
                     WHERE m.usuario_id = $2 AND m.empresa_id = ct.empresa_transportista_id AND m.estado = 'activa'
                  )
                LIMIT 1`,
              [id, usuario_id],
            );
            if (faltan.rows[0]) throw new ReglaError(422, "usuario_sin_membresia");
            const sinRol = await c.query(
              `SELECT 1
                 FROM conductor_transportista ct
                WHERE ct.conductor_id = $1 AND ct.estado = 'activo'
                  AND NOT EXISTS (
                    SELECT 1
                      FROM usuario_roles ur
                      JOIN roles r ON r.id = ur.rol_id
                     WHERE ur.usuario_id = $2
                       AND ur.empresa_id = ct.empresa_transportista_id
                       AND r.nombre = 'conductor'
                  )
                LIMIT 1`,
              [id, usuario_id],
            );
            if (sinRol.rows[0]) throw new ReglaError(422, "usuario_sin_rol_conductor");
          }
          await c.query("UPDATE conductores SET usuario_id = $1 WHERE id = $2", [usuario_id, id]);
          await auditar(c, s, req.ip, "vincular_usuario", "conductor", id, { usuario_id });
        });
        return { conductor_id: id, usuario_id };
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );
}
