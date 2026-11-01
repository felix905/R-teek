import { withContext } from "../db.js";
import { mapear, auditar, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarClientes(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam } = herramientas;

  interface ClienteBody {
    razon_social: string;
    nombre_comercial?: string;
    identificador_fiscal: string;
    pais: string;
    zona_horaria?: string;
    es_demo?: boolean;
  }

  app.get(
    "/api/clientes",
    { preHandler: requiere("clientes.ver", "clientes.gestionar") },
    async (req) => {
      const s = req.sesion!;
      const r = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT e.id, e.razon_social, e.nombre_comercial, e.identificador_fiscal, e.pais,
                  e.zona_horaria, e.es_demo, e.estado, e.creado_por_empresa_id,
                  (COALESCE(e.creado_por_empresa_id = $1, false) OR $2::boolean) AS gestionable,
                  COALESCE(array_agg(ec.capacidad) FILTER (WHERE ec.capacidad IS NOT NULL), '{}') AS capacidades
             FROM empresas e
             JOIN empresa_capacidades cc ON cc.empresa_id = e.id AND cc.capacidad = 'cliente'
             LEFT JOIN empresa_capacidades ec ON ec.empresa_id = e.id
            GROUP BY e.id
            ORDER BY e.razon_social`,
          [s.empresaId, s.plataforma],
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/clientes",
    {
      preHandler: requiere("clientes.gestionar"),
      schema: {
        body: {
          type: "object", required: ["razon_social", "identificador_fiscal", "pais"], additionalProperties: false,
          properties: {
            razon_social: { type: "string", minLength: 1, maxLength: 200 },
            nombre_comercial: { type: "string", maxLength: 200 },
            identificador_fiscal: { type: "string", minLength: 1, maxLength: 50 },
            pais: { type: "string", minLength: 2, maxLength: 2 },
            zona_horaria: { type: "string", maxLength: 64 },
            es_demo: { type: "boolean" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const b = req.body as ClienteBody;
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const e = await c.query(
            `INSERT INTO empresas (razon_social, nombre_comercial, identificador_fiscal, pais, zona_horaria, es_demo, creado_por_empresa_id)
             VALUES ($1,$2,upper($3),upper($4),COALESCE($5,'America/Caracas'),COALESCE($6,false),$7) RETURNING id`,
            [b.razon_social, b.nombre_comercial ?? null, b.identificador_fiscal, b.pais, b.zona_horaria ?? null, b.es_demo ?? null, s.empresaId],
          );
          await c.query("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1,'cliente')", [e.rows[0].id]);
          await auditar(c, s, req.ip, "crear", "empresa", e.rows[0].id, {
            razon_social: b.razon_social,
            identificador_fiscal: b.identificador_fiscal,
            capacidad: "cliente",
          });
          return e.rows[0].id as string;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/clientes/:id",
    {
      preHandler: requiere("clientes.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            razon_social: { type: "string", minLength: 1, maxLength: 200 },
            nombre_comercial: { type: "string", maxLength: 200 },
            identificador_fiscal: { type: "string", minLength: 1, maxLength: 50 },
            pais: { type: "string", minLength: 2, maxLength: 2 },
            zona_horaria: { type: "string", maxLength: 64 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as Partial<ClienteBody>;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const asignar = (col: string, v: unknown, transformar = false) => {
        vals.push(v);
        sets.push(`${col} = ${transformar ? "upper(" : ""}$${vals.length}${transformar ? ")" : ""}`);
      };
      if (b.razon_social !== undefined) asignar("razon_social", b.razon_social);
      if (b.nombre_comercial !== undefined) asignar("nombre_comercial", b.nombre_comercial);
      if (b.identificador_fiscal !== undefined) asignar("identificador_fiscal", b.identificador_fiscal, true);
      if (b.pais !== undefined) asignar("pais", b.pais, true);
      if (b.zona_horaria !== undefined) asignar("zona_horaria", b.zona_horaria);
      if (!sets.length) return reply.code(400).send({ error: "cuerpo_vacio" });
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          vals.push(id);
          const u = await c.query(`UPDATE empresas SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING id`, vals);
          if (!u.rows[0]) return false;
          await auditar(c, s, req.ip, "editar", "empresa", id, b);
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
