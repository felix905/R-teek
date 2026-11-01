import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { hashPassword } from "../auth.js";
import { withContext } from "../db.js";
import { mapear, auditar, uuidParam, SIN_PERMISO } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarUsuarios(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam } = herramientas;

  const CAPACIDAD_ROL: Record<string, string> = {
    supervisor_empresa_cliente: "cliente",
    administrador_transportista: "transportista",
    coordinador_transporte: "transportista",
    conductor: "transportista",
  };

  interface UsuarioBody {
    nombre: string;
    email: string;
    password: string;
    rol: string;
    empresa_id?: string;
  }

  function empresaDe(req: FastifyRequest, empresaPedida?: string): { id: string | null; error?: string } {
    const s = req.sesion!;
    const id = s.plataforma ? empresaPedida ?? null : s.empresaId;
    if (!s.plataforma && empresaPedida && empresaPedida !== s.empresaId) return { id: null, error: "sin_permiso" };
    return { id };
  }

  const queryEmpresa = {
    type: "object", additionalProperties: false,
    properties: { empresa_id: { type: "string", format: "uuid" } },
  } as const;

  app.get(
    "/api/usuarios",
    { preHandler: requiere("usuarios.ver", "usuarios.gestionar"), schema: { querystring: queryEmpresa } },
    async (req, reply) => {
      const { empresa_id } = req.query as { empresa_id?: string };
      const target = empresaDe(req, empresa_id);
      if (target.error) return reply.code(403).send(SIN_PERMISO);
      if (!target.id) return sinEmpresa(reply);
      const r = await withContext(ctxDe(req.sesion!), (c) =>
        c.query(
          `SELECT u.id, u.nombre, u.email, u.estado,
                  m.estado AS membresia_estado,
                  COALESCE(array_agg(DISTINCT r.nombre) FILTER (WHERE r.nombre IS NOT NULL), '{}') AS roles
             FROM usuarios u
             JOIN membresias m ON m.usuario_id = u.id AND m.empresa_id = $1
             LEFT JOIN usuario_roles ur ON ur.usuario_id = u.id AND ur.empresa_id = $1
             LEFT JOIN roles r ON r.id = ur.rol_id
            GROUP BY u.id, u.nombre, u.email, u.estado, m.estado
            ORDER BY u.nombre`,
          [target.id],
        ),
      );
      return r.rows;
    },
  );

  app.get(
    "/api/roles",
    { preHandler: requiere("usuarios.ver", "usuarios.gestionar"), schema: { querystring: queryEmpresa } },
    async (req, reply) => {
      const { empresa_id } = req.query as { empresa_id?: string };
      const target = empresaDe(req, empresa_id);
      if (target.error) return reply.code(403).send(SIN_PERMISO);
      if (!target.id) return sinEmpresa(reply);
      const r = await withContext(ctxDe(req.sesion!), (c) =>
        c.query(
          `SELECT id, nombre, descripcion, ambito
             FROM roles
            WHERE ambito = 'empresa'
              AND (
                (nombre = 'supervisor_empresa_cliente' AND EXISTS (
                  SELECT 1 FROM empresa_capacidades WHERE empresa_id = $1 AND capacidad = 'cliente'
                ))
                OR (nombre IN ('administrador_transportista','coordinador_transporte','conductor') AND EXISTS (
                  SELECT 1 FROM empresa_capacidades WHERE empresa_id = $1 AND capacidad = 'transportista'
                ))
              )
            ORDER BY nombre`,
          [target.id],
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/usuarios",
    {
      preHandler: requiere("usuarios.gestionar"),
      schema: {
        body: {
          type: "object", required: ["nombre", "email", "password", "rol"], additionalProperties: false,
          properties: {
            nombre: { type: "string", minLength: 1, maxLength: 120 },
            email: { type: "string", minLength: 3, maxLength: 254 },
            password: { type: "string", minLength: 8, maxLength: 200 },
            rol: { type: "string", minLength: 1, maxLength: 64 },
            empresa_id: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const b = req.body as UsuarioBody;
      const target = empresaDe(req, b.empresa_id);
      if (target.error) return reply.code(403).send(SIN_PERMISO);
      if (!target.id) return sinEmpresa(reply);

      const capacidadRequerida = CAPACIDAD_ROL[b.rol];
      if (!capacidadRequerida) return reply.code(400).send({ error: "rol_invalido" });

      const datos = await withContext(ctxDe(s), async (c) => {
        const rol = await c.query("SELECT id FROM roles WHERE nombre = $1 AND ambito = 'empresa'", [b.rol]);
        if (!rol.rows[0]) return null;
        const cap = await c.query(
          "SELECT 1 FROM empresa_capacidades WHERE empresa_id = $1 AND capacidad = $2",
          [target.id, capacidadRequerida],
        );
        if (!cap.rows[0]) return null;
        return { rolId: rol.rows[0].id as string };
      });
      if (!datos) return reply.code(422).send({ error: "rol_incompatible" });

      const passwordHash = await hashPassword(b.password);
      const id = randomUUID();
      try {
        await withContext(ctxDe(s), async (c) => {
          await c.query(
            "INSERT INTO usuarios (id, nombre, email, estado) VALUES ($1,$2,$3,'activo')",
            [id, b.nombre, b.email],
          );
          await c.query(
            "INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')",
            [target.id, id],
          );
          await c.query("INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)", [id, passwordHash]);
          await c.query(
            "INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id, asignado_por) VALUES ($1,$2,$3,$4)",
            [id, datos.rolId, target.id, s.usuarioId],
          );
          await auditar(c, s, req.ip, "crear", "usuario", id, {
            email: b.email,
            nombre: b.nombre,
            rol: b.rol,
            empresa_id: target.id,
          });
        });
      } catch (e) {
        return mapear(reply, e);
      }
      return reply.code(201).send({ id, nombre: b.nombre, email: b.email, rol: b.rol, empresa_id: target.id });
    },
  );

  app.patch(
    "/api/usuarios/:id/estado",
    {
      preHandler: requiere("usuarios.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["estado"], additionalProperties: false,
          properties: { estado: { type: "string", enum: ["activo", "inactivo"] } },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const { estado } = req.body as { estado: string };
      if (id === s.usuarioId && estado !== "activo") {
        return reply.code(400).send({ error: "no_puedes_modificarte" });
      }
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          const u = await c.query("UPDATE usuarios SET estado = $1 WHERE id = $2 RETURNING id", [estado, id]);
          if (!u.rows[0]) return false;
          if (estado !== "activo") {
            await c.query("UPDATE sesiones SET revocada_en = now() WHERE usuario_id = $1 AND revocada_en IS NULL", [id]);
          }
          await auditar(c, s, req.ip, "cambiar_estado", "usuario", id, { estado });
          return true;
        });
        if (!ok) return reply.code(404).send({ error: "no_encontrado" });
        return { id, estado };
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/usuarios/:id/membresia",
    {
      preHandler: requiere("usuarios.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["estado"], additionalProperties: false,
          properties: {
            estado: { type: "string", enum: ["activa", "suspendida", "revocada"] },
            empresa_id: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as { estado: string; empresa_id?: string };
      const target = empresaDe(req, b.empresa_id);
      if (target.error) return reply.code(403).send(SIN_PERMISO);
      if (!target.id) return sinEmpresa(reply);
      if (id === s.usuarioId && target.id === s.empresaId && b.estado !== "activa") {
        return reply.code(400).send({ error: "no_puedes_modificarte" });
      }
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          const m = await c.query(
            "UPDATE membresias SET estado = $1 WHERE empresa_id = $2 AND usuario_id = $3 RETURNING id",
            [b.estado, target.id, id],
          );
          if (!m.rows[0]) return false;
          if (b.estado !== "activa") {
            await c.query(
              "UPDATE sesiones SET revocada_en = now() WHERE usuario_id = $1 AND empresa_id = $2 AND revocada_en IS NULL",
              [id, target.id],
            );
          }
          await auditar(c, s, req.ip, "cambiar_membresia", "usuario", id, {
            empresa_id: target.id,
            estado: b.estado,
          });
          return true;
        });
        if (!ok) return reply.code(404).send({ error: "no_encontrado" });
        return { id, empresa_id: target.id, estado: b.estado };
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );
}
