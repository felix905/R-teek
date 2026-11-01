import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import type { Sesion } from "./app.js";
import { hashPassword, hashToken, nuevoToken } from "./auth.js";
import { withContext, type Ctx } from "./db.js";

type Autenticar = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

const SIN_PERMISO = { error: "sin_permiso" };

class ReglaError extends Error {
  constructor(readonly status: number, readonly codigo: string) {
    super(codigo);
  }
}

function mapear(reply: FastifyReply, e: unknown) {
  const code = (e as { code?: string }).code;
  if (code === "23505") return reply.code(409).send({ error: "duplicado" });
  if (code === "42501") return reply.code(403).send(SIN_PERMISO);
  if (code === "23514" || code === "23503") return reply.code(422).send({ error: "regla_incumplida" });
  throw e;
}

async function auditar(
  c: pg.PoolClient, s: Sesion, ip: string, accion: string, entidad: string, entidadId: string, despues: unknown,
) {
  await c.query(
    `INSERT INTO auditoria (empresa_id, actor_usuario_id, actor_tipo, accion, entidad, entidad_id, ip, despues)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [s.empresaId, s.usuarioId, s.plataforma ? "plataforma" : "usuario", accion, entidad, entidadId, ip, JSON.stringify(despues)],
  );
}

const uuidParam = {
  type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } },
} as const;

export async function registrarEntidades(
  app: FastifyInstance,
  autenticar: Autenticar,
  ctxDe: (s: Sesion) => Ctx,
) {
  /** preHandler: autentica y exige al menos uno de los permisos indicados. */
  const requiere = (...codigos: string[]) => async (req: FastifyRequest, reply: FastifyReply) => {
    await autenticar(req, reply);
    if (reply.sent) return reply;
    const s = req.sesion!;
    if (s.plataforma) return;
    if (!codigos.some((c) => s.permisos.includes(c))) return reply.code(403).send(SIN_PERMISO);
  };

  const sinEmpresa = (reply: FastifyReply) => reply.code(400).send({ error: "empresa_requerida" });

  // ---------------- Acuerdos cliente <-> transportista ----------------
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

  // ---------------- Clientes de la transportista ----------------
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

  // ---------------- Usuarios y membresias de una empresa ----------------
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

  // ---------------- Empleados (empresa cliente) ----------------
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
      const token = nuevoToken();
      try {
        await withContext(ctxDe(s), async (c) => {
          await c.query(
            `INSERT INTO empleados (id, empresa_id, codigo_empleado, nombres, apellidos, documento_tipo, documento_numero, telefono)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [id, s.empresaId, b.codigo_empleado ?? null, b.nombres, b.apellidos, b.documento_tipo ?? null, b.documento_numero ?? null, b.telefono ?? null],
          );
          await c.query("INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,$3)", [s.empresaId, id, hashToken(token)]);
          await auditar(c, s, req.ip, "crear", "empleado", id, { codigo_empleado: b.codigo_empleado ?? null });
        });
      } catch (e) {
        return mapear(reply, e);
      }
      return reply.code(201).send({ id, qr_token: token }); // el token se muestra una sola vez
    },
  );

  app.post(
    "/api/empleados/:id/qr/renovar",
    { preHandler: requiere("qr.gestionar"), schema: { params: uuidParam } },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const token = nuevoToken();
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          const e = await c.query("SELECT empresa_id FROM empleados WHERE id = $1", [id]);
          if (!e.rows[0]) return false;
          await c.query(
            "UPDATE empleado_qr SET revocado_en = now(), motivo_revocacion = 'renovacion' WHERE empleado_id = $1 AND revocado_en IS NULL",
            [id],
          );
          await c.query("INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,$3)", [e.rows[0].empresa_id, id, hashToken(token)]);
          await auditar(c, s, req.ip, "renovar_qr", "empleado", id, null);
          return true;
        });
        if (!ok) return reply.code(404).send({ error: "no_encontrado" });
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

  // ---------------- Vehiculos (empresa transportista) ----------------
  interface VehiculoBody { placa: string; marca?: string; modelo?: string; anio?: number; capacidad: number }

  app.get("/api/vehiculos", { preHandler: requiere("vehiculos.ver") }, async (req) => {
    const r = await withContext(ctxDe(req.sesion!), (c) =>
      c.query("SELECT id, empresa_id, placa, marca, modelo, anio, capacidad, estado FROM vehiculos ORDER BY placa"),
    );
    return r.rows;
  });

  app.post(
    "/api/vehiculos",
    {
      preHandler: requiere("vehiculos.gestionar"),
      schema: {
        body: {
          type: "object", required: ["placa", "capacidad"], additionalProperties: false,
          properties: {
            placa: { type: "string", minLength: 1, maxLength: 20 },
            marca: { type: "string", maxLength: 60 },
            modelo: { type: "string", maxLength: 60 },
            anio: { type: "integer", minimum: 1950, maximum: 2100 },
            capacidad: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const b = req.body as VehiculoBody;
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const r = await c.query(
            `INSERT INTO vehiculos (empresa_id, placa, marca, modelo, anio, capacidad)
             VALUES ($1, upper($2), $3, $4, $5, $6) RETURNING id`,
            [s.empresaId, b.placa, b.marca ?? null, b.modelo ?? null, b.anio ?? null, b.capacidad],
          );
          await auditar(c, s, req.ip, "crear", "vehiculo", r.rows[0].id, { placa: b.placa.toUpperCase() });
          return r.rows[0].id as string;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/vehiculos/:id",
    {
      preHandler: requiere("vehiculos.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            placa: { type: "string", minLength: 1, maxLength: 20 },
            marca: { type: "string", maxLength: 60 },
            modelo: { type: "string", maxLength: 60 },
            anio: { type: "integer", minimum: 1950, maximum: 2100 },
            capacidad: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as Partial<VehiculoBody>;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const asignar = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      if (b.placa !== undefined) {
        vals.push(b.placa);
        sets.push(`placa = upper($${vals.length})`);
      }
      if (b.marca !== undefined) asignar("marca", b.marca);
      if (b.modelo !== undefined) asignar("modelo", b.modelo);
      if (b.anio !== undefined) asignar("anio", b.anio);
      if (b.capacidad !== undefined) asignar("capacidad", b.capacidad);
      if (!sets.length) return reply.code(400).send({ error: "cuerpo_vacio" });
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          vals.push(id);
          const u = await c.query(
            `UPDATE vehiculos SET ${sets.join(", ")} WHERE id = $${vals.length}
             RETURNING id, empresa_id, placa, marca, modelo, anio, capacidad, estado`,
            vals,
          );
          if (!u.rows[0]) return null;
          await auditar(c, s, req.ip, "editar", "vehiculo", id, u.rows[0]);
          return u.rows[0];
        });
        if (!fila) return reply.code(404).send({ error: "no_encontrado" });
        return fila;
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  // ---------------- Conductores (identidad global + relacion con la transportista) ----------------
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

  // ---------------- Rutas y paradas de la transportista ----------------
  interface ParadaBody {
    nombre: string;
    direccion?: string;
    latitud?: number;
    longitud?: number;
    hora_referencia?: string;
  }

  interface RutaBody {
    nombre: string;
    descripcion?: string;
    paradas?: ParadaBody[];
  }

  const paradaSchema = {
    type: "object",
    required: ["nombre"],
    additionalProperties: false,
    properties: {
      nombre: { type: "string", minLength: 1, maxLength: 120 },
      direccion: { type: "string", maxLength: 300 },
      latitud: { type: "number", minimum: -90, maximum: 90 },
      longitud: { type: "number", minimum: -180, maximum: 180 },
      hora_referencia: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$" },
    },
  } as const;

  app.get(
    "/api/rutas",
    { preHandler: requiere("rutas.ver", "rutas.gestionar") },
    async (req) => {
      const s = req.sesion!;
      const r = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT r.id, r.empresa_id, r.nombre, r.descripcion, r.estado,
                  (SELECT count(*)::int FROM paradas p WHERE p.ruta_id = r.id) AS paradas
             FROM rutas r
            ORDER BY r.nombre`,
        ),
      );
      return r.rows;
    },
  );

  app.get(
    "/api/rutas/:id/paradas",
    { preHandler: requiere("rutas.ver", "rutas.gestionar"), schema: { params: uuidParam } },
    async (req) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const r = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT id, orden, nombre, direccion, latitud, longitud, hora_referencia::text AS hora_referencia
             FROM paradas
            WHERE ruta_id = $1
            ORDER BY orden`,
          [id],
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/rutas",
    {
      preHandler: requiere("rutas.gestionar"),
      schema: {
        body: {
          type: "object",
          required: ["nombre"],
          additionalProperties: false,
          properties: {
            nombre: { type: "string", minLength: 1, maxLength: 120 },
            descripcion: { type: "string", maxLength: 500 },
            paradas: { type: "array", maxItems: 100, items: paradaSchema },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const b = req.body as RutaBody;
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const r = await c.query(
            "INSERT INTO rutas (empresa_id, nombre, descripcion) VALUES ($1,$2,$3) RETURNING id",
            [s.empresaId, b.nombre, b.descripcion ?? null],
          );
          const rutaId = r.rows[0].id as string;
          const paradas = b.paradas ?? [];
          for (let i = 0; i < paradas.length; i++) {
            const p = paradas[i];
            await c.query(
              `INSERT INTO paradas (empresa_id, ruta_id, orden, nombre, direccion, latitud, longitud, hora_referencia)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [s.empresaId, rutaId, i + 1, p.nombre, p.direccion ?? null, p.latitud ?? null, p.longitud ?? null, p.hora_referencia ?? null],
            );
          }
          await auditar(c, s, req.ip, "crear", "ruta", rutaId, { nombre: b.nombre, paradas: paradas.length });
          return rutaId;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.post(
    "/api/rutas/:id/paradas",
    {
      preHandler: requiere("rutas.gestionar"),
      schema: { params: uuidParam, body: paradaSchema },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.empresaId) return sinEmpresa(reply);
      const { id } = req.params as { id: string };
      const b = req.body as ParadaBody;
      try {
        const fila = await withContext(ctxDe(s), async (c) => {
          const ruta = await c.query("SELECT 1 FROM rutas WHERE id = $1 FOR UPDATE", [id]);
          if (!ruta.rows[0]) return null;
          const orden = (await c.query(
            "SELECT COALESCE(max(orden), 0) + 1 AS siguiente FROM paradas WHERE ruta_id = $1",
            [id],
          )).rows[0].siguiente as number;
          const p = await c.query(
            `INSERT INTO paradas (empresa_id, ruta_id, orden, nombre, direccion, latitud, longitud, hora_referencia)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             RETURNING id, orden, nombre, direccion, latitud, longitud, hora_referencia::text AS hora_referencia`,
            [s.empresaId, id, orden, b.nombre, b.direccion ?? null, b.latitud ?? null, b.longitud ?? null, b.hora_referencia ?? null],
          );
          await auditar(c, s, req.ip, "crear", "parada", p.rows[0].id, { ruta_id: id, orden });
          return p.rows[0];
        });
        if (!fila) return reply.code(404).send({ error: "no_encontrado" });
        return reply.code(201).send(fila);
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/rutas/:id",
    {
      preHandler: requiere("rutas.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            nombre: { type: "string", minLength: 1, maxLength: 120 },
            descripcion: { type: "string", maxLength: 500 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as { nombre?: string; descripcion?: string };
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (b.nombre !== undefined) {
        vals.push(b.nombre);
        sets.push(`nombre = $${vals.length}`);
      }
      if (b.descripcion !== undefined) {
        vals.push(b.descripcion);
        sets.push(`descripcion = $${vals.length}`);
      }
      if (!sets.length) return reply.code(400).send({ error: "cuerpo_vacio" });
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          vals.push(id);
          const u = await c.query(`UPDATE rutas SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING id`, vals);
          if (!u.rows[0]) return false;
          await auditar(c, s, req.ip, "editar", "ruta", id, b);
          return true;
        });
        if (!ok) return reply.code(404).send({ error: "no_encontrado" });
        return { id };
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/paradas/:id",
    {
      preHandler: requiere("rutas.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", minProperties: 1, additionalProperties: false,
          properties: {
            nombre: { type: "string", minLength: 1, maxLength: 120 },
            direccion: { type: "string", maxLength: 300 },
            latitud: { type: "number", minimum: -90, maximum: 90 },
            longitud: { type: "number", minimum: -180, maximum: 180 },
            hora_referencia: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$" },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const b = req.body as Partial<ParadaBody>;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const asignar = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      if (b.nombre !== undefined) asignar("nombre", b.nombre);
      if (b.direccion !== undefined) asignar("direccion", b.direccion);
      if (b.latitud !== undefined) asignar("latitud", b.latitud);
      if (b.longitud !== undefined) asignar("longitud", b.longitud);
      if (b.hora_referencia !== undefined) asignar("hora_referencia", b.hora_referencia);
      if (!sets.length) return reply.code(400).send({ error: "cuerpo_vacio" });
      try {
        const ok = await withContext(ctxDe(s), async (c) => {
          vals.push(id);
          const u = await c.query(`UPDATE paradas SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING id`, vals);
          if (!u.rows[0]) return false;
          await auditar(c, s, req.ip, "editar", "parada", id, b);
          return true;
        });
        if (!ok) return reply.code(404).send({ error: "no_encontrado" });
        return { id };
      } catch (e) {
        return mapear(reply, e);
      }
    },
  );

  // ---------------- Horarios habituales de cada ruta ----------------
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

  // ---------------- Servicios planificados ----------------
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

  // ---------------- Asignaciones de conductor y vehiculo ----------------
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

  async function eventoAsignacion(
    c: pg.PoolClient, empresaId: string, asignacionId: string, actorId: string | null,
    tipo: string, motivo: string | null, datos: unknown,
  ) {
    await c.query(
      `INSERT INTO eventos_asignacion (empresa_transportista_id, asignacion_id, actor_usuario_id, tipo, motivo, datos_nuevos)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [empresaId, asignacionId, actorId, tipo, motivo, JSON.stringify(datos)],
    );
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

  // ---------------- Activar / desactivar (nunca se borra) ----------------
  function rutaEstado(ruta: string, tabla: string, colEmpresa: string, entidad: string, permisos: string[], estados: string[]) {
    app.patch(
      ruta,
      {
        preHandler: requiere(...permisos),
        schema: {
          params: uuidParam,
          body: {
            type: "object", required: ["estado"], additionalProperties: false,
            properties: { estado: { type: "string", enum: estados } },
          },
        },
      },
      async (req, reply) => {
        const s = req.sesion!;
        const { id } = req.params as { id: string };
        const { estado } = req.body as { estado: string };
        try {
          const r = await withContext(ctxDe(s), async (c) => {
            const u = await c.query(`UPDATE ${tabla} SET estado = $1 WHERE id = $2 RETURNING ${colEmpresa} AS empresa`, [estado, id]);
            if (!u.rows[0]) return null;
            await auditar(c, s, req.ip, "cambiar_estado", entidad, id, { estado });
            return u.rows[0];
          });
          if (!r) return reply.code(404).send({ error: "no_encontrado" });
        } catch (e) {
          return mapear(reply, e);
        }
        return { id, estado };
      },
    );
  }
  rutaEstado("/api/empresas/:id/estado", "empresas", "id", "empresa", ["empresas.gestionar"], ["activa", "suspendida", "cerrada"]);
  rutaEstado("/api/acuerdos/:id/estado", "acuerdos_transporte", "empresa_transportista_id", "acuerdo", ["acuerdos.gestionar", "acuerdos.gestionar_propios"], ["vigente", "suspendido", "terminado"]);
  rutaEstado("/api/empleados/:id/estado", "empleados", "empresa_id", "empleado", ["empleados.gestionar"], ["activo", "inactivo"]);
  rutaEstado("/api/vehiculos/:id/estado", "vehiculos", "empresa_id", "vehiculo", ["vehiculos.gestionar"], ["activo", "mantenimiento", "inactivo"]);
  rutaEstado("/api/conductores/:id/estado", "conductor_transportista", "empresa_transportista_id", "conductor_transportista", ["conductores.gestionar"], ["activo", "suspendido", "terminado"]);
  rutaEstado("/api/rutas/:id/estado", "rutas", "empresa_id", "ruta", ["rutas.gestionar"], ["activa", "inactiva"]);
  rutaEstado("/api/horarios/:id/estado", "horarios_ruta", "empresa_id", "horario", ["horarios.gestionar"], ["activo", "inactivo"]);
}
