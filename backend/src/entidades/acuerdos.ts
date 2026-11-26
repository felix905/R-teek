import { withContext } from "../db.js";
import { mapear, auditar, SIN_PERMISO } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarAcuerdos(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar } = herramientas;

  interface AcuerdoBody {
    empresa_cliente_id: string; empresa_transportista_id: string;
    referencia?: string; vigente_desde?: string; vigente_hasta?: string;
  }

  app.get(
    "/api/acuerdos",
    { preHandler: requiere("acuerdos.ver", "acuerdos.gestionar", "acuerdos.gestionar_propios") },
    async (req) => {
      const r = await withContext(ctxDe(req.sesion!), (c) =>
        c.query(
          `SELECT a.id, a.estado, a.referencia, a.vigente_desde::text AS vigente_desde,
                  a.vigente_hasta::text AS vigente_hasta,
                  a.empresa_cliente_id, ec.razon_social AS empresa_cliente_nombre,
                  a.empresa_transportista_id, et.razon_social AS empresa_transportista_nombre
             FROM acuerdos_transporte a
             JOIN empresas ec ON ec.id = a.empresa_cliente_id
             JOIN empresas et ON et.id = a.empresa_transportista_id
            ORDER BY a.estado, ec.razon_social, et.razon_social`,
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/acuerdos",
    {
      preHandler: requiere("acuerdos.gestionar", "acuerdos.gestionar_propios"),
      schema: {
        body: {
          type: "object", required: ["empresa_cliente_id", "empresa_transportista_id"], additionalProperties: false,
          properties: {
            empresa_cliente_id: { type: "string", format: "uuid" },
            empresa_transportista_id: { type: "string", format: "uuid" },
            referencia: { type: "string", maxLength: 200 },
            vigente_desde: { type: "string", format: "date" },
            vigente_hasta: { type: "string", format: "date" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const b = req.body as AcuerdoBody;
      const transportistaId = s.plataforma ? b.empresa_transportista_id : s.empresaId;
      if (!transportistaId) return sinEmpresa(reply);
      if (!s.plataforma && b.empresa_transportista_id !== s.empresaId) {
        return reply.code(403).send(SIN_PERMISO);
      }
      try {
        if (!s.plataforma) {
          const propio = await withContext(ctxDe(s), (c) =>
            c.query("SELECT 1 FROM empresas WHERE id = $1 AND creado_por_empresa_id = $2", [
              b.empresa_cliente_id,
              s.empresaId,
            ]),
          );
          if (!propio.rows[0]) return reply.code(403).send({ error: "cliente_no_gestionado" });
        }
        const id = await withContext(ctxDe(s), async (c) => {
          const r = await c.query(
            `INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id, referencia, vigente_desde, vigente_hasta)
             VALUES ($1,$2,$3,$4,$5) RETURNING id`,
            [b.empresa_cliente_id, transportistaId, b.referencia ?? null, b.vigente_desde ?? null, b.vigente_hasta ?? null],
          );
          await auditar(c, s, req.ip, "crear", "acuerdo", r.rows[0].id, {
            empresa_cliente_id: b.empresa_cliente_id,
            empresa_transportista_id: transportistaId,
            referencia: b.referencia ?? null,
            estado: "vigente",
          });
          return r.rows[0].id as string;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );
}
