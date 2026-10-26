import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyError, type FastifyReply, type FastifyRequest } from "fastify";
import { hashPassword, hashToken, nuevoToken, verifyPassword } from "./auth.js";
import { pool, withContext, type Ctx } from "./db.js";
import { registrarEntidades } from "./entidades.js";

interface RolSesion {
  nombre: string;
  ambito: string;
  empresa_id: string | null;
}

export interface Sesion {
  sesionId: string;
  usuarioId: string;
  nombre: string;
  email: string;
  empresaId: string | null;
  plataforma: boolean;
  roles: RolSesion[];
}

declare module "fastify" {
  interface FastifyRequest {
    sesion?: Sesion;
  }
}

export interface AppOpts {
  loginMax?: number;
  logger?: boolean;
}

const CTX_AUTH: Ctx = { usuarioId: null, empresaId: null, plataforma: false, modoAuth: true };
// Hash ficticio para igualar tiempos cuando el usuario no existe.
const HASH_FICTICIO = await hashPassword("ficticio-no-usar");

const ctxDe = (s: Sesion): Ctx => ({ usuarioId: s.usuarioId, empresaId: s.empresaId, plataforma: s.plataforma });

export async function buildApp(opts: AppOpts = {}) {
  const app = Fastify({
    logger: opts.logger ?? true,
    trustProxy: process.env.TRUST_PROXY === "true",
  });
  await app.register(rateLimit, { global: false });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      req.log.error({ name: err.name, code: err.code }, "error interno");
      return reply.code(500).send({ error: "error_interno" });
    }
    return reply.code(status).send({ error: err.message });
  });

  // ---------- Salud ----------
  const healthHandler = async () => {
    try {
      await pool.query("SELECT 1");
      return { estado: "ok", base: "ok" };
    } catch (error) {
      const e = error as { name?: string; code?: string };
      app.log.error({ error: { name: e.name, code: e.code } }, "PostgreSQL health check failed");
      return { estado: "ok", base: "error" };
    }
  };
  app.get("/salud", healthHandler);
  app.get("/api/salud", healthHandler);

  // ---------- Autenticacion ----------
  async function autenticar(req: FastifyRequest, reply: FastifyReply) {
    const h = req.headers.authorization;
    if (!h?.startsWith("Bearer ")) return reply.code(401).send({ error: "no_autenticado" });
    const hash = hashToken(h.slice(7).trim());
    const s = await withContext(CTX_AUTH, async (c) => {
      const r = await c.query(
        `SELECT s.id, s.usuario_id, s.empresa_id, u.nombre, u.email
           FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
          WHERE s.refresh_hash = $1 AND s.revocada_en IS NULL AND s.expira_en > now() AND u.estado = 'activo'`,
        [hash],
      );
      const row = r.rows[0];
      if (!row) return null;
      const roles = await c.query(
        `SELECT r.nombre, r.ambito, ur.empresa_id
           FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1`,
        [row.usuario_id],
      );
      return { row, roles: roles.rows as RolSesion[] };
    });
    if (!s) return reply.code(401).send({ error: "no_autenticado" });
    const empresaId = s.row.empresa_id as string | null;
    req.sesion = {
      sesionId: s.row.id,
      usuarioId: s.row.usuario_id,
      nombre: s.row.nombre,
      email: s.row.email,
      empresaId,
      plataforma: s.roles.some((r) => r.ambito === "plataforma"),
      roles: s.roles.filter((r) => r.empresa_id === null || r.empresa_id === empresaId),
    };
  }

  interface LoginBody {
    email: string;
    password: string;
    empresaId?: string;
  }

  app.post(
    "/api/auth/login",
    {
      config: { rateLimit: { max: opts.loginMax ?? 5, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["email", "password"],
          additionalProperties: false,
          properties: {
            email: { type: "string", maxLength: 254 },
            password: { type: "string", minLength: 1, maxLength: 200 },
            empresaId: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (req, reply) => {
      const { email, password, empresaId } = req.body as LoginBody;
      const res = await withContext(CTX_AUTH, async (c) => {
        const u = (
          await c.query(
            `SELECT u.id, u.nombre, u.email, u.estado, k.password_hash, k.bloqueado_hasta
               FROM usuarios u LEFT JOIN credenciales k ON k.usuario_id = u.id
              WHERE lower(u.email) = lower($1)`,
            [email],
          )
        ).rows[0];
        const ok = await verifyPassword(u?.password_hash ?? HASH_FICTICIO, password);
        const bloqueado = !!u?.bloqueado_hasta && new Date(u.bloqueado_hasta) > new Date();
        if (!u || !u.password_hash || !ok || bloqueado || u.estado !== "activo") {
          if (u?.password_hash && !ok && !bloqueado) {
            await c.query(
              `UPDATE credenciales
                  SET intentos_fallidos = intentos_fallidos + 1,
                      bloqueado_hasta = CASE WHEN intentos_fallidos + 1 >= 5 THEN now() + interval '15 minutes' ELSE bloqueado_hasta END
                WHERE usuario_id = $1`,
              [u.id],
            );
          }
          return null;
        }
        await c.query("UPDATE credenciales SET intentos_fallidos = 0, bloqueado_hasta = NULL WHERE usuario_id = $1", [u.id]);

        const roles = (
          await c.query(
            `SELECT r.nombre, r.ambito, ur.empresa_id
               FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1`,
            [u.id],
          )
        ).rows as RolSesion[];
        const membresias = (
          await c.query(
            "SELECT empresa_id FROM membresias WHERE usuario_id = $1 AND estado = 'activa' ORDER BY created_at",
            [u.id],
          )
        ).rows.map((m) => m.empresa_id as string);

        const plataforma = roles.some((r) => r.ambito === "plataforma");
        const emp = empresaId ?? membresias[0] ?? null;
        if (empresaId && !membresias.includes(empresaId)) return null;
        if (!emp && !plataforma) return null;

        const token = nuevoToken();
        const ses = (
          await c.query(
            `INSERT INTO sesiones (usuario_id, empresa_id, refresh_hash, expira_en, ip, user_agent)
             VALUES ($1, $2, $3, now() + interval '8 hours', $4, $5) RETURNING expira_en`,
            [u.id, emp, hashToken(token), req.ip, (req.headers["user-agent"] ?? "").slice(0, 300)],
          )
        ).rows[0];
        return {
          token,
          expira_en: ses.expira_en as string,
          usuario: { id: u.id as string, nombre: u.nombre as string, email: u.email as string },
          empresa_id: emp,
          plataforma,
          roles: roles.filter((r) => r.empresa_id === null || r.empresa_id === emp).map((r) => r.nombre),
        };
      });
      if (!res) return reply.code(401).send({ error: "credenciales_invalidas" });
      return res;
    },
  );

  app.post("/api/auth/logout", { preHandler: autenticar }, async (req, reply) => {
    const s = req.sesion!;
    await withContext(ctxDe(s), (c) =>
      c.query("UPDATE sesiones SET revocada_en = now() WHERE id = $1", [s.sesionId]),
    );
    return reply.code(204).send();
  });

  app.get("/api/me", { preHandler: autenticar }, async (req) => {
    const s = req.sesion!;
    return {
      usuario: { id: s.usuarioId, nombre: s.nombre, email: s.email },
      empresa_id: s.empresaId,
      plataforma: s.plataforma,
      roles: s.roles.map((r) => r.nombre),
    };
  });

  // ---------- Empresas (primer recurso bajo RLS) ----------
  app.get("/api/empresas", { preHandler: autenticar }, async (req) => {
    const s = req.sesion!;
    const r = await withContext(ctxDe(s), (c) =>
      c.query(
        `SELECT id, razon_social, nombre_comercial, pais, zona_horaria, es_demo, estado
           FROM empresas ORDER BY razon_social`,
      ),
    );
    return r.rows;
  });

  interface EmpresaBody {
    razon_social: string;
    identificador_fiscal: string;
    pais: string;
    nombre_comercial?: string;
    zona_horaria?: string;
    es_demo?: boolean;
    capacidades: string[];
  }

  app.post(
    "/api/empresas",
    {
      preHandler: autenticar,
      schema: {
        body: {
          type: "object",
          required: ["razon_social", "identificador_fiscal", "pais", "capacidades"],
          additionalProperties: false,
          properties: {
            razon_social: { type: "string", minLength: 1, maxLength: 200 },
            identificador_fiscal: { type: "string", minLength: 1, maxLength: 50 },
            pais: { type: "string", minLength: 2, maxLength: 2 },
            nombre_comercial: { type: "string", maxLength: 200 },
            zona_horaria: { type: "string", maxLength: 64 },
            es_demo: { type: "boolean" },
            capacidades: {
              type: "array",
              minItems: 1,
              uniqueItems: true,
              items: { type: "string", enum: ["cliente", "transportista"] },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      if (!s.plataforma) return reply.code(403).send({ error: "sin_permiso" });
      const b = req.body as EmpresaBody;
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const e = await c.query(
            `INSERT INTO empresas (razon_social, nombre_comercial, identificador_fiscal, pais, zona_horaria, es_demo)
             VALUES ($1, $2, $3, upper($4), COALESCE($5, 'America/Caracas'), COALESCE($6, false)) RETURNING id`,
            [b.razon_social, b.nombre_comercial ?? null, b.identificador_fiscal, b.pais, b.zona_horaria ?? null, b.es_demo ?? null],
          );
          for (const cap of b.capacidades) {
            await c.query("INSERT INTO empresa_capacidades (empresa_id, capacidad) VALUES ($1, $2)", [e.rows[0].id, cap]);
          }
          return e.rows[0].id as string;
        });
        return reply.code(201).send({ id });
      } catch (e) {
        if ((e as { code?: string }).code === "23505") return reply.code(409).send({ error: "empresa_duplicada" });
        throw e;
      }
    },
  );

  await registrarEntidades(app, autenticar, ctxDe);

  return app;
}
