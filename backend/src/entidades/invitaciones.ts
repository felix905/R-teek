import { hashToken, nuevoToken } from "../auth.js";
import { withContext } from "../db.js";
import { auditar, mapear, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

type TipoSujeto = "empleado" | "conductor";

export async function registrarInvitaciones(herramientas: Herramientas) {
  const { app, ctxDe, requiere, auditar } = herramientas;

  app.get(
    "/api/invitaciones",
    { preHandler: requiere("invitaciones.ver") },
    async (req) => {
      const r = await withContext(ctxDe(req.sesion!), (c) =>
        c.query(
          `SELECT i.id, i.empresa_id, i.tipo_sujeto, i.empleado_id, i.conductor_transportista_id,
                  i.email,
                  CASE WHEN i.estado = 'pendiente' AND i.expira_en <= now()
                       THEN 'caducada' ELSE i.estado END AS estado,
                  i.creada_en, i.expira_en, i.canjeada_en,
                  CASE WHEN i.tipo_sujeto = 'empleado'
                       THEN concat_ws(' ', e.nombres, e.apellidos)
                       ELSE concat_ws(' ', d.nombres, d.apellidos)
                  END AS nombre_sujeto
             FROM invitaciones i
             LEFT JOIN empleados e ON e.id = i.empleado_id
             LEFT JOIN conductor_transportista ct ON ct.id = i.conductor_transportista_id
             LEFT JOIN conductores d ON d.id = ct.conductor_id
            ORDER BY i.creada_en DESC
            LIMIT 500`,
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/invitaciones",
    {
      preHandler: requiere("invitaciones.gestionar_empleados", "invitaciones.gestionar_conductores"),
      schema: {
        body: {
          type: "object",
          required: ["tipo_sujeto", "email"],
          additionalProperties: false,
          properties: {
            tipo_sujeto: { type: "string", enum: ["empleado", "conductor"] },
            email: { type: "string", format: "email", maxLength: 254 },
            empleado_id: { type: "string", format: "uuid" },
            conductor_transportista_id: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return reply.code(400).send({ error: "empresa_requerida" });
      const body = req.body as {
        tipo_sujeto: TipoSujeto;
        email: string;
        empleado_id?: string;
        conductor_transportista_id?: string;
      };
      if (
        (body.tipo_sujeto === "empleado" && (!body.empleado_id || body.conductor_transportista_id)) ||
        (body.tipo_sujeto === "conductor" && (!body.conductor_transportista_id || body.empleado_id))
      ) {
        return reply.code(400).send({ error: "sujeto_invalido" });
      }

      const email = body.email.trim().toLowerCase();
      const codigo = nuevoToken();
      const rolNombre = body.tipo_sujeto === "empleado" ? "empleado_pasajero" : "conductor";
      try {
        const invitacion = await withContext(ctxDe(s), async (c) => {
          const subject = body.tipo_sujeto === "empleado"
            ? await c.query(
              "SELECT id, empresa_id, usuario_id, estado FROM empleados WHERE id = $1",
              [body.empleado_id],
            )
            : await c.query(
              "SELECT id, empresa_transportista_id AS empresa_id, usuario_id, estado FROM conductor_transportista WHERE id = $1",
              [body.conductor_transportista_id],
            );
          const row = subject.rows[0] as
            | { id: string; empresa_id: string; usuario_id: string | null; estado: string }
            | undefined;
          if (!row || row.empresa_id !== s.empresaId) return null;
          if (row.estado !== "activo") throw new Error("sujeto_no_activo");
          if (row.usuario_id) throw new Error("sujeto_ya_vinculado");

          await c.query(
            `UPDATE invitaciones SET estado = 'caducada'
              WHERE empresa_id = $1 AND estado = 'pendiente' AND expira_en <= now()
                AND tipo_sujeto = $2 AND
                (($2 = 'empleado' AND empleado_id = $3::uuid)
                 OR ($2 = 'conductor' AND conductor_transportista_id = $3::uuid))`,
            [s.empresaId, body.tipo_sujeto, row.id],
          );
          const role = await c.query("SELECT id FROM roles WHERE nombre = $1 AND ambito = 'empresa'", [rolNombre]);
          if (!role.rows[0]) throw new Error("rol_invitacion_inexistente");
          const created = await c.query(
            `INSERT INTO invitaciones
               (empresa_id, tipo_sujeto, empleado_id, conductor_transportista_id,
                email, rol_id, codigo_hash, creada_por)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             RETURNING id, expira_en`,
            [
              s.empresaId,
              body.tipo_sujeto,
              body.empleado_id ?? null,
              body.conductor_transportista_id ?? null,
              email,
              role.rows[0].id,
              hashToken(codigo),
              s.usuarioId,
            ],
          );
          const id = created.rows[0].id as string;
          await auditar(c, s, req.ip, "crear", "invitacion", id, {
            tipo_sujeto: body.tipo_sujeto,
            sujeto_id: row.id,
            expira_en: created.rows[0].expira_en,
          });
          return created.rows[0] as { id: string; expira_en: string };
        });
        if (!invitacion) return reply.code(404).send({ error: "sujeto_no_encontrado" });
        return reply.code(201).send({ ...invitacion, codigo });
      } catch (e) {
        if (e instanceof Error && e.message === "sujeto_no_activo") {
          return reply.code(422).send({ error: "sujeto_no_activo" });
        }
        if (e instanceof Error && e.message === "sujeto_ya_vinculado") {
          return reply.code(409).send({ error: "sujeto_ya_vinculado" });
        }
        if (e instanceof Error && e.message === "rol_invitacion_inexistente") {
          throw e;
        }
        return mapear(reply, e);
      }
    },
  );

  app.post(
    "/api/invitaciones/:id/revocar",
    {
      preHandler: requiere("invitaciones.gestionar_empleados", "invitaciones.gestionar_conductores"),
      schema: { params: uuidParam },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      try {
        const row = await withContext(ctxDe(s), async (c) => {
          const result = await c.query(
            `UPDATE invitaciones SET estado = 'revocada'
              WHERE id = $1 AND empresa_id = $2 AND estado = 'pendiente'
              RETURNING id, tipo_sujeto`,
            [id, s.empresaId],
          );
          if (!result.rows[0]) return null;
          await auditar(c, s, req.ip, "revocar", "invitacion", id, {
            tipo_sujeto: result.rows[0].tipo_sujeto,
          });
          return result.rows[0];
        });
        if (!row) return reply.code(404).send({ error: "invitacion_no_encontrada" });
        return { id, estado: "revocada" };
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );
}
