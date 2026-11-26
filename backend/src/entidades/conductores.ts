import { randomUUID } from "node:crypto";
import { withContext } from "../db.js";
import { mapear, auditar, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarConductores(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam } = herramientas;

  interface ConductorBody {
    nombres: string; apellidos: string; documento_tipo: string; documento_numero: string;
    telefono?: string; licencia_numero?: string; licencia_vencimiento?: string;
  }

  app.get("/api/conductores", { preHandler: requiere("conductores.ver") }, async (req) => {
    const r = await withContext(ctxDe(req.sesion!), (c) =>
      c.query(
        `SELECT ct.id AS relacion_id, ct.empresa_transportista_id, ct.estado, ct.licencia_numero,
                ct.licencia_vencimiento::text AS licencia_vencimiento,
                c.id AS conductor_id, c.nombres, c.apellidos, c.documento_tipo, c.documento_numero, c.telefono,
                c.usuario_id, u.email AS usuario_email
           FROM conductor_transportista ct
           JOIN conductores c ON c.id = ct.conductor_id
           LEFT JOIN usuarios u ON u.id = c.usuario_id
          ORDER BY c.apellidos, c.nombres`,
      ),
    );
    return r.rows;
  });

  app.post(
    "/api/conductores",
    {
      preHandler: requiere("conductores.gestionar"),
      schema: {
        body: {
          type: "object", required: ["nombres", "apellidos", "documento_tipo", "documento_numero"], additionalProperties: false,
          properties: {
            nombres: { type: "string", minLength: 1, maxLength: 120 },
            apellidos: { type: "string", minLength: 1, maxLength: 120 },
            documento_tipo: { type: "string", minLength: 1, maxLength: 20 },
            documento_numero: { type: "string", minLength: 1, maxLength: 40 },
            telefono: { type: "string", maxLength: 40 },
            licencia_numero: { type: "string", maxLength: 40 },
            licencia_vencimiento: { type: "string", format: "date" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const b = req.body as ConductorBody;
      const conductorId = randomUUID();
      try {
        const relacionId = await withContext(ctxDe(s), async (c) => {
          // Sin RETURNING: la identidad solo es visible una vez creada la relacion.
          await c.query(
            `INSERT INTO conductores (id, nombres, apellidos, documento_tipo, documento_numero, telefono)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [conductorId, b.nombres, b.apellidos, b.documento_tipo, b.documento_numero, b.telefono ?? null],
          );
          const r = await c.query(
            `INSERT INTO conductor_transportista (empresa_transportista_id, conductor_id, licencia_numero, licencia_vencimiento, vigente_desde)
             VALUES ($1,$2,$3,$4,current_date) RETURNING id`,
            [s.empresaId, conductorId, b.licencia_numero ?? null, b.licencia_vencimiento ?? null],
          );
          await auditar(c, s, req.ip, "crear", "conductor_transportista", r.rows[0].id, null);
          return r.rows[0].id as string;
        });
        return reply.code(201).send({ conductor_id: conductorId, relacion_id: relacionId });
      } catch (e) {
        // 409: documento ya registrado (posible conductor de otra transportista); lo vincula la plataforma.
        return mapear(reply, e);
      }
    },
  );

  interface ConductorEdicion {
    nombres?: string; apellidos?: string; telefono?: string;
    licencia_numero?: string; licencia_vencimiento?: string;
  }

  app.patch(
    "/api/conductores/:id",
    {
      preHandler: requiere("conductores.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            nombres: { type: "string", minLength: 1, maxLength: 120 },
            apellidos: { type: "string", minLength: 1, maxLength: 120 },
            telefono: { type: "string", maxLength: 40 },
            licencia_numero: { type: "string", maxLength: 40 },
            licencia_vencimiento: { type: "string", format: "date" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as ConductorEdicion;
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          const rel = await c.query("SELECT conductor_id FROM conductor_transportista WHERE id = $1", [id]);
          if (!rel.rows[0]) return null;
          const conductorId = rel.rows[0].conductor_id as string;

          const ctSets: string[] = [];
          const ctVals: unknown[] = [];
          const enRelacion = (col: string, v: unknown) => {
            ctVals.push(v);
            ctSets.push(`${col} = $${ctVals.length}`);
          };
          if (b.licencia_numero !== undefined) enRelacion("licencia_numero", b.licencia_numero);
          if (b.licencia_vencimiento !== undefined) enRelacion("licencia_vencimiento", b.licencia_vencimiento);
          if (ctSets.length) {
            ctVals.push(id);
            await c.query(`UPDATE conductor_transportista SET ${ctSets.join(", ")} WHERE id = $${ctVals.length}`, ctVals);
          }

          const cSets: string[] = [];
          const cVals: unknown[] = [];
          const enConductor = (col: string, v: unknown) => {
            cVals.push(v);
            cSets.push(`${col} = $${cVals.length}`);
          };
          if (b.nombres !== undefined) enConductor("nombres", b.nombres);
          if (b.apellidos !== undefined) enConductor("apellidos", b.apellidos);
          if (b.telefono !== undefined) enConductor("telefono", b.telefono);
          if (cSets.length) {
            cVals.push(conductorId);
            await c.query(`UPDATE conductores SET ${cSets.join(", ")} WHERE id = $${cVals.length}`, cVals);
          }

          const out = await c.query(
            `SELECT ct.id AS relacion_id, ct.empresa_transportista_id, ct.estado, ct.licencia_numero,
                    ct.licencia_vencimiento::text AS licencia_vencimiento,
                    c.id AS conductor_id, c.nombres, c.apellidos, c.documento_tipo, c.documento_numero, c.telefono
               FROM conductor_transportista ct JOIN conductores c ON c.id = ct.conductor_id
              WHERE ct.id = $1`,
            [id],
          );
          await auditar(c, s, req.ip, "editar", "conductor_transportista", id, out.rows[0]);
          return out.rows[0];
        });
        if (!fila) return reply.code(404).send({ error: "no_encontrado" });
        return fila;
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );
}
