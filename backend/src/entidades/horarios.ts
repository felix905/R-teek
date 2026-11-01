import { withContext } from "../db.js";
import { mapear, auditar, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarHorarios(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam } = herramientas;

  interface HorarioBody {
    dia_semana: number;
    hora_salida: string;
    hora_llegada_estimada?: string;
    vigente_desde?: string;
    vigente_hasta?: string;
  }

  const horaSchema = { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$" } as const;

  app.get(
    "/api/rutas/:id/horarios",
    { preHandler: requiere("horarios.ver", "horarios.gestionar"), schema: { params: uuidParam } },
    async (req) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const r = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT id, dia_semana, hora_salida::text AS hora_salida,
                  hora_llegada_estimada::text AS hora_llegada_estimada,
                  vigente_desde::text AS vigente_desde, vigente_hasta::text AS vigente_hasta, estado
             FROM horarios_ruta
            WHERE ruta_id = $1
            ORDER BY dia_semana, hora_salida`,
          [id],
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/rutas/:id/horarios",
    {
      preHandler: requiere("horarios.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["dia_semana", "hora_salida"], additionalProperties: false,
          properties: {
            dia_semana: { type: "integer", minimum: 1, maximum: 7 },
            hora_salida: horaSchema,
            hora_llegada_estimada: horaSchema,
            vigente_desde: { type: "string", format: "date" },
            vigente_hasta: { type: "string", format: "date" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const { id } = req.params as { id: string };
      const b = req.body as HorarioBody;
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          const ruta = await c.query("SELECT 1 FROM rutas WHERE id = $1 FOR UPDATE", [id]);
          if (!ruta.rows[0]) return null;
          const r = await c.query(
            `INSERT INTO horarios_ruta (empresa_id, ruta_id, dia_semana, hora_salida, hora_llegada_estimada, vigente_desde, vigente_hasta)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             RETURNING id, dia_semana, hora_salida::text AS hora_salida,
                       hora_llegada_estimada::text AS hora_llegada_estimada,
                       vigente_desde::text AS vigente_desde, vigente_hasta::text AS vigente_hasta, estado`,
            [s.empresaId, id, b.dia_semana, b.hora_salida, b.hora_llegada_estimada ?? null, b.vigente_desde ?? null, b.vigente_hasta ?? null],
          );
          await auditar(c, s, req.ip, "crear", "horario", r.rows[0].id, { ruta_id: id, dia_semana: b.dia_semana, hora_salida: b.hora_salida });
          return r.rows[0];
        });
        if (!fila) return reply.code(404).send({ error: "no_encontrado" });
        return reply.code(201).send(fila);
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/horarios/:id",
    {
      preHandler: requiere("horarios.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            dia_semana: { type: "integer", minimum: 1, maximum: 7 },
            hora_salida: horaSchema,
            hora_llegada_estimada: horaSchema,
            vigente_desde: { type: "string", format: "date" },
            vigente_hasta: { type: "string", format: "date" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as Partial<HorarioBody>;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const asignar = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      if (b.dia_semana !== undefined) asignar("dia_semana", b.dia_semana);
      if (b.hora_salida !== undefined) asignar("hora_salida", b.hora_salida);
      if (b.hora_llegada_estimada !== undefined) asignar("hora_llegada_estimada", b.hora_llegada_estimada);
      if (b.vigente_desde !== undefined) asignar("vigente_desde", b.vigente_desde);
      if (b.vigente_hasta !== undefined) asignar("vigente_hasta", b.vigente_hasta);
      if (!sets.length) return reply.code(400).send({ error: "cuerpo_vacio" });
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          vals.push(id);
          const u = await c.query(`UPDATE horarios_ruta SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING id`, vals);
          if (!u.rows[0]) return false;
          await auditar(c, s, req.ip, "editar", "horario", id, b);
          return true;
        });
        if (!ok) return reply.code(404).send({ error: "no_encontrado" });
        return { id };
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );
}
