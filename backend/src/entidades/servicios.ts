import { withContext } from "../db.js";
import { mapear, auditar, uuidParam, ReglaError, SIN_PERMISO, eventoAsignacion } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarServicios(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam, ReglaError } = herramientas;

  interface ServicioBody {
    empresa_cliente_id: string;
    empresa_transportista_id?: string;
    acuerdo_id?: string;
    ruta_id?: string;
    horario_ruta_id?: string;
    codigo?: string;
    tipo: "habitual" | "hora_extra" | "no_planificado" | "traslado_especial";
    fecha_servicio: string;
    hora_salida: string;
    hora_llegada_estimada?: string;
    origen_nombre?: string;
    origen_latitud?: number;
    origen_longitud?: number;
    destino_nombre?: string;
    destino_latitud?: number;
    destino_longitud?: number;
  }

  const servicioSelect = `
    SELECT s.id, s.codigo, s.tipo, s.fecha_servicio::text AS fecha_servicio,
           s.hora_salida, s.hora_llegada_estimada, s.salida_real_en, s.llegada_real_en,
           s.estado, s.estado_ejecucion,
           s.empresa_cliente_id, ec.razon_social AS empresa_cliente_nombre,
           s.empresa_transportista_id, et.razon_social AS empresa_transportista_nombre,
           s.acuerdo_id, s.ruta_id, r.nombre AS ruta_nombre, s.horario_ruta_id,
           s.origen_nombre, s.destino_nombre
      FROM servicios s
      JOIN empresas ec ON ec.id = s.empresa_cliente_id
      JOIN empresas et ON et.id = s.empresa_transportista_id
      LEFT JOIN rutas r ON r.id = s.ruta_id`;

  app.get(
    "/api/servicios",
    { preHandler: requiere("servicios.ver", "servicios.gestionar") },
    async (req) => {
      const s = req.sesion!;
      const r = await withContext(ctxDe(s), (c) =>
        c.query(`${servicioSelect} ORDER BY s.fecha_servicio DESC, s.hora_salida DESC`),
      );
      return r.rows;
    },
  );

  app.get(
    "/api/servicios/:id",
    { preHandler: requiere("servicios.ver", "servicios.gestionar"), schema: { params: uuidParam } },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const r = await withContext(ctxDe(s), (c) => c.query(`${servicioSelect} WHERE s.id = $1`, [id]));
      if (!r.rows[0]) return reply.code(404).send({ error: "no_encontrado" });
      return r.rows[0];
    },
  );

  app.post(
    "/api/servicios",
    {
      preHandler: requiere("servicios.gestionar"),
      schema: {
        body: {
          type: "object",
          required: ["empresa_cliente_id", "tipo", "fecha_servicio", "hora_salida"],
          additionalProperties: false,
          properties: {
            empresa_cliente_id: { type: "string", format: "uuid" },
            empresa_transportista_id: { type: "string", format: "uuid" },
            acuerdo_id: { type: "string", format: "uuid" },
            ruta_id: { type: "string", format: "uuid" },
            horario_ruta_id: { type: "string", format: "uuid" },
            codigo: { type: "string", minLength: 1, maxLength: 60 },
            tipo: { type: "string", enum: ["habitual", "hora_extra", "no_planificado", "traslado_especial"] },
            fecha_servicio: { type: "string", format: "date" },
            hora_salida: { type: "string", format: "date-time" },
            hora_llegada_estimada: { type: "string", format: "date-time" },
            origen_nombre: { type: "string", maxLength: 200 },
            origen_latitud: { type: "number", minimum: -90, maximum: 90 },
            origen_longitud: { type: "number", minimum: -180, maximum: 180 },
            destino_nombre: { type: "string", maxLength: 200 },
            destino_latitud: { type: "number", minimum: -90, maximum: 90 },
            destino_longitud: { type: "number", minimum: -180, maximum: 180 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const b = req.body as ServicioBody;
      const transportistaId = s.plataforma ? b.empresa_transportista_id : s.empresaId;
      if (!transportistaId) return sinEmpresa(reply);
      if (!s.plataforma && b.empresa_transportista_id && b.empresa_transportista_id !== s.empresaId) {
        return reply.code(403).send(SIN_PERMISO);
      }
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const acuerdo = await c.query(
            `SELECT id FROM acuerdos_transporte
              WHERE ($1::uuid IS NULL OR id = $1)
                AND empresa_cliente_id = $2
                AND empresa_transportista_id = $3
                AND estado = 'vigente'
                AND (vigente_desde IS NULL OR vigente_desde <= $4)
                AND (vigente_hasta IS NULL OR vigente_hasta >= $4)
              ORDER BY created_at
              LIMIT 1`,
            [b.acuerdo_id ?? null, b.empresa_cliente_id, transportistaId, b.fecha_servicio],
          );
          if (!acuerdo.rows[0]) throw new ReglaError(422, "acuerdo_no_vigente");
          const acuerdoId = acuerdo.rows[0].id as string;

          let rutaId = b.ruta_id ?? null;
          if (b.horario_ruta_id) {
            const h = await c.query("SELECT ruta_id FROM horarios_ruta WHERE id = $1", [b.horario_ruta_id]);
            if (!h.rows[0]) throw new ReglaError(422, "horario_no_corresponde");
            if (rutaId && h.rows[0].ruta_id !== rutaId) throw new ReglaError(422, "horario_no_corresponde");
            rutaId = h.rows[0].ruta_id as string;
          }
          const sinRuta = b.tipo === "no_planificado" || b.tipo === "traslado_especial";
          if (!rutaId && !sinRuta) throw new ReglaError(422, "ruta_requerida");
          if (!rutaId && (!b.origen_nombre?.trim() || !b.destino_nombre?.trim())) {
            throw new ReglaError(422, "origen_destino_requeridos");
          }

          const ins = await c.query(
            `INSERT INTO servicios (empresa_transportista_id, empresa_cliente_id, acuerdo_id, ruta_id, horario_ruta_id,
                                    codigo, tipo, fecha_servicio, hora_salida, hora_llegada_estimada, creado_por,
                                    origen_nombre, origen_latitud, origen_longitud, destino_nombre, destino_latitud, destino_longitud)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
             RETURNING id`,
            [
              transportistaId, b.empresa_cliente_id, acuerdoId, rutaId, b.horario_ruta_id ?? null,
              b.codigo ?? null, b.tipo, b.fecha_servicio, b.hora_salida, b.hora_llegada_estimada ?? null, s.usuarioId,
              b.origen_nombre ?? null, b.origen_latitud ?? null, b.origen_longitud ?? null,
              b.destino_nombre ?? null, b.destino_latitud ?? null, b.destino_longitud ?? null,
            ],
          );
          const servicioId = ins.rows[0].id as string;
          await auditar(c, s, req.ip, "crear", "servicio", servicioId, {
            empresa_cliente_id: b.empresa_cliente_id,
            empresa_transportista_id: transportistaId,
            acuerdo_id: acuerdoId,
            tipo: b.tipo,
            fecha_servicio: b.fecha_servicio,
          });
          return servicioId;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/servicios/:id/estado",
    {
      preHandler: requiere("servicios.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["estado"], additionalProperties: false,
          properties: { estado: { type: "string", enum: ["cancelado"] } },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          const u = await c.query(
            `UPDATE servicios SET estado = 'cancelado'
              WHERE id = $1 AND estado <> 'cancelado'
              RETURNING id, estado, empresa_transportista_id`,
            [id],
          );
          if (!u.rows[0]) {
            const existe = await c.query("SELECT 1 FROM servicios WHERE id = $1", [id]);
            if (!existe.rows[0]) return null;
            throw new ReglaError(422, "transicion_invalida");
          }
          const activas = await c.query(
            "SELECT id FROM asignaciones WHERE servicio_id = $1 AND estado IN ('pendiente','aceptada') FOR UPDATE",
            [id],
          );
          for (const a of activas.rows) {
            await c.query(
              `UPDATE asignaciones
                  SET estado = 'cancelada',
                      asignado_hasta = CASE WHEN estado = 'aceptada' THEN now() ELSE asignado_hasta END
                WHERE id = $1`,
              [a.id],
            );
            await eventoAsignacion(
              c, u.rows[0].empresa_transportista_id as string, a.id as string, s.usuarioId,
              "cancelacion", "servicio_cancelado", { estado: "cancelada" },
            );
          }
          await auditar(c, s, req.ip, "cambiar_estado", "servicio", id, { estado: "cancelado" });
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
}
