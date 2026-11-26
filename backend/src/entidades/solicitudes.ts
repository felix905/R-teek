import { withContext } from "../db.js";
import { auditar, mapear, ReglaError } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

type TipoServicio = "habitual" | "hora_extra" | "no_planificado" | "traslado_especial";

interface SolicitudBody {
  acuerdo_id: string;
  tipo: TipoServicio;
  fecha_servicio: string;
  hora_salida: string;
  hora_llegada_estimada?: string;
  origen_nombre: string;
  destino_nombre: string;
  pasajeros_cantidad: number;
  notas?: string;
}

interface DecisionBody {
  estado: "aceptada" | "rechazada";
  motivo?: string;
}

interface CrearServicioBody {
  ruta_id?: string;
  horario_ruta_id?: string;
  codigo?: string;
}

export async function registrarSolicitudes(herramientas: Herramientas) {
  const { app, ctxDe, requiere, auditar, mapear } = herramientas;

  const solicitudSelect = `
    SELECT ss.id, ss.empresa_cliente_id, ec.razon_social AS empresa_cliente_nombre,
           ss.empresa_transportista_id, et.razon_social AS empresa_transportista_nombre,
           ss.acuerdo_id, ss.solicitada_por, ss.tipo, ss.fecha_servicio::text AS fecha_servicio,
           ss.hora_salida, ss.hora_llegada_estimada, ss.origen_nombre, ss.destino_nombre,
           ss.pasajeros_cantidad, ss.notas, ss.estado, ss.motivo_decision,
           ss.decidida_por, ss.decidida_en, ss.servicio_id, ss.created_at
      FROM solicitudes_servicio ss
      JOIN empresas ec ON ec.id = ss.empresa_cliente_id
      JOIN empresas et ON et.id = ss.empresa_transportista_id`;

  app.get(
    "/api/solicitudes-servicio/acuerdos",
    { preHandler: requiere("solicitudes_servicio.crear") },
    async (req) => {
      const s = req.sesion!;
      const r = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT a.id AS acuerdo_id, a.empresa_transportista_id,
                  e.razon_social AS empresa_transportista_nombre,
                  a.vigente_desde::text AS vigente_desde, a.vigente_hasta::text AS vigente_hasta
             FROM acuerdos_transporte a
             JOIN empresas e ON e.id = a.empresa_transportista_id
            WHERE a.empresa_cliente_id = $1 AND a.estado = 'vigente'
            ORDER BY e.razon_social, a.created_at DESC`,
          [s.empresaId],
        ),
      );
      return r.rows;
    },
  );

  app.get(
    "/api/solicitudes-servicio",
    { preHandler: requiere("solicitudes_servicio.ver", "solicitudes_servicio.gestionar") },
    async (req) => {
      const r = await withContext(ctxDe(req.sesion!), (c) =>
        c.query(`${solicitudSelect} ORDER BY ss.created_at DESC`),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/solicitudes-servicio",
    {
      preHandler: requiere("solicitudes_servicio.crear"),
      schema: {
        body: {
          type: "object",
          required: [
            "acuerdo_id", "tipo", "fecha_servicio", "hora_salida", "origen_nombre",
            "destino_nombre", "pasajeros_cantidad",
          ],
          additionalProperties: false,
          properties: {
            acuerdo_id: { type: "string", format: "uuid" },
            tipo: { type: "string", enum: ["habitual", "hora_extra", "no_planificado", "traslado_especial"] },
            fecha_servicio: { type: "string", format: "date" },
            hora_salida: { type: "string", format: "date-time" },
            hora_llegada_estimada: { type: "string", format: "date-time" },
            origen_nombre: { type: "string", minLength: 1, maxLength: 200 },
            destino_nombre: { type: "string", minLength: 1, maxLength: 200 },
            pasajeros_cantidad: { type: "integer", minimum: 1, maximum: 10000 },
            notas: { type: "string", maxLength: 2000 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return reply.code(400).send({ error: "empresa_requerida" });
      const b = req.body as SolicitudBody;
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const acuerdo = await c.query(
            `SELECT id, empresa_transportista_id
               FROM acuerdos_transporte
              WHERE id = $1 AND empresa_cliente_id = $2 AND estado = 'vigente'
                AND (vigente_desde IS NULL OR vigente_desde <= $3)
                AND (vigente_hasta IS NULL OR vigente_hasta >= $3)`,
            [b.acuerdo_id, s.empresaId, b.fecha_servicio],
          );
          if (!acuerdo.rows[0]) throw new ReglaError(422, "acuerdo_no_vigente");

          const ins = await c.query(
            `INSERT INTO solicitudes_servicio (
               empresa_transportista_id, empresa_cliente_id, acuerdo_id, solicitada_por,
               tipo, fecha_servicio, hora_salida, hora_llegada_estimada,
               origen_nombre, destino_nombre, pasajeros_cantidad, notas
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             RETURNING id`,
            [
              acuerdo.rows[0].empresa_transportista_id, s.empresaId, b.acuerdo_id, s.usuarioId,
              b.tipo, b.fecha_servicio, b.hora_salida, b.hora_llegada_estimada ?? null,
              b.origen_nombre.trim(), b.destino_nombre.trim(), b.pasajeros_cantidad, b.notas?.trim() || null,
            ],
          );
          const solicitudId = ins.rows[0].id as string;
          await auditar(c, s, req.ip, "crear", "solicitud_servicio", solicitudId, {
            acuerdo_id: b.acuerdo_id,
            fecha_servicio: b.fecha_servicio,
            pasajeros_cantidad: b.pasajeros_cantidad,
          });
          return solicitudId;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/solicitudes-servicio/:id/decision",
    {
      preHandler: requiere("solicitudes_servicio.gestionar"),
      schema: {
        params: {
          type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object", required: ["estado"], additionalProperties: false,
          properties: {
            estado: { type: "string", enum: ["aceptada", "rechazada"] },
            motivo: { type: "string", maxLength: 1000 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as DecisionBody;
      if (b.estado === "rechazada" && !b.motivo?.trim()) {
        return reply.code(400).send({ error: "motivo_requerido" });
      }
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          const actual = await c.query(
            "SELECT estado FROM solicitudes_servicio WHERE id = $1 FOR UPDATE",
            [id],
          );
          if (!actual.rows[0]) return null;
          if (actual.rows[0].estado !== "pendiente") throw new ReglaError(422, "transicion_invalida");
          const u = await c.query(
            `UPDATE solicitudes_servicio
                SET estado = $1, motivo_decision = $2, decidida_por = $3, decidida_en = now()
              WHERE id = $4
              RETURNING id, estado, motivo_decision, decidida_en`,
            [b.estado, b.estado === "rechazada" ? b.motivo!.trim() : null, s.usuarioId, id],
          );
          await auditar(c, s, req.ip, b.estado === "aceptada" ? "aceptar" : "rechazar", "solicitud_servicio", id, {
            estado: b.estado,
            motivo: b.estado === "rechazada" ? b.motivo!.trim() : null,
          });
          return u.rows[0];
        });
        if (!fila) return reply.code(404).send({ error: "no_encontrado" });
        return fila;
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.post(
    "/api/solicitudes-servicio/:id/crear-servicio",
    {
      preHandler: requiere("solicitudes_servicio.gestionar"),
      schema: {
        params: {
          type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } },
        },
        body: {
          type: "object", additionalProperties: false,
          properties: {
            ruta_id: { type: "string", format: "uuid" },
            horario_ruta_id: { type: "string", format: "uuid" },
            codigo: { type: "string", minLength: 1, maxLength: 60 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = (req.body ?? {}) as CrearServicioBody;
      try {
        const servicioId = await withContext(ctxDe(s), async (c) => {
          const solicitud = await c.query(
            `SELECT * FROM solicitudes_servicio WHERE id = $1 FOR UPDATE`,
            [id],
          );
          if (!solicitud.rows[0]) return null;
          const row = solicitud.rows[0];
          if (row.estado !== "aceptada" || row.servicio_id) throw new ReglaError(422, "transicion_invalida");

          let rutaId = b.ruta_id ?? null;
          if (b.horario_ruta_id) {
            const horario = await c.query(
              "SELECT ruta_id FROM horarios_ruta WHERE id = $1 AND empresa_id = $2",
              [b.horario_ruta_id, row.empresa_transportista_id],
            );
            if (!horario.rows[0] || (rutaId && horario.rows[0].ruta_id !== rutaId)) {
              throw new ReglaError(422, "horario_no_corresponde");
            }
            rutaId = horario.rows[0].ruta_id as string;
          }
          if (!rutaId && !["no_planificado", "traslado_especial"].includes(row.tipo)) {
            throw new ReglaError(422, "ruta_requerida");
          }

          const ins = await c.query(
            `INSERT INTO servicios (
               empresa_transportista_id, empresa_cliente_id, acuerdo_id, ruta_id, horario_ruta_id,
               codigo, tipo, fecha_servicio, hora_salida, hora_llegada_estimada, creado_por,
               origen_nombre, destino_nombre
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
             RETURNING id`,
            [
              row.empresa_transportista_id, row.empresa_cliente_id, row.acuerdo_id, rutaId,
              b.horario_ruta_id ?? null, b.codigo ?? null, row.tipo, row.fecha_servicio,
              row.hora_salida, row.hora_llegada_estimada, s.usuarioId,
              row.origen_nombre, row.destino_nombre,
            ],
          );
          const nuevoServicioId = ins.rows[0].id as string;
          await c.query(
            `UPDATE solicitudes_servicio
                SET estado = 'convertida', servicio_id = $1
              WHERE id = $2`,
            [nuevoServicioId, id],
          );
          await auditar(c, s, req.ip, "crear", "servicio", nuevoServicioId, {
            solicitud_id: id,
            empresa_cliente_id: row.empresa_cliente_id,
            empresa_transportista_id: row.empresa_transportista_id,
          });
          await auditar(c, s, req.ip, "convertir", "solicitud_servicio", id, {
            estado: "convertida",
            servicio_id: nuevoServicioId,
          });
          return nuevoServicioId;
        });
        if (!servicioId) return reply.code(404).send({ error: "no_encontrado" });
        return reply.code(201).send({ id: servicioId });
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );
}
