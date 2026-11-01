import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyError, type FastifyReply, type FastifyRequest } from "fastify";
import type pg from "pg";
import { hashPassword, hashToken, nuevoToken, verifyPassword } from "./auth.js";
import { pool, withContext, type Ctx } from "./db.js";
import { registrarEntidades } from "./entidades.js";

interface RolSesion {
  nombre: string;
  ambito: string;
  empresa_id: string | null;
}

interface EmpresaSesion {
  id: string;
  razon_social: string;
  capacidades: string[];
}

interface EmpresaFila extends EmpresaSesion {
  estado: string;
}

export interface Sesion {
  sesionId: string;
  usuarioId: string;
  nombre: string;
  email: string;
  empresaId: string | null;
  plataforma: boolean;
  roles: RolSesion[];
  empresa: EmpresaSesion | null;
  empresas: EmpresaSesion[];
  permisos: string[];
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

const ctxDe = (s: Sesion): Ctx => ({
  usuarioId: s.usuarioId,
  empresaId: s.empresaId,
  plataforma: s.plataforma,
  permisos: s.permisos,
});

const soloEmpresa = (e: EmpresaFila): EmpresaSesion => ({
  id: e.id,
  razon_social: e.razon_social,
  capacidades: e.capacidades,
});

async function cargarRoles(c: pg.PoolClient, usuarioId: string): Promise<RolSesion[]> {
  const r = await c.query(
    `SELECT r.nombre, r.ambito, ur.empresa_id
       FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
      WHERE ur.usuario_id = $1
      ORDER BY r.ambito, r.nombre`,
    [usuarioId],
  );
  return r.rows as RolSesion[];
}

async function cargarEmpresas(c: pg.PoolClient, usuarioId: string): Promise<EmpresaFila[]> {
  const r = await c.query(
    `SELECT e.id, e.razon_social, e.estado,
            COALESCE(array_agg(ec.capacidad) FILTER (WHERE ec.capacidad IS NOT NULL), '{}') AS capacidades
       FROM membresias m
       JOIN empresas e ON e.id = m.empresa_id
       LEFT JOIN empresa_capacidades ec ON ec.empresa_id = e.id
      WHERE m.usuario_id = $1 AND m.estado = 'activa' AND e.estado = 'activa'
      GROUP BY e.id, e.razon_social, e.estado
      ORDER BY e.razon_social`,
    [usuarioId],
  );
  return r.rows as EmpresaFila[];
}

async function cargarPermisos(c: pg.PoolClient, usuarioId: string, empresaId: string | null): Promise<string[]> {
  const r = await c.query(
    `SELECT DISTINCT p.codigo
       FROM usuario_roles ur
       JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
       JOIN permisos p ON p.id = rp.permiso_id
      WHERE ur.usuario_id = $1
        AND (
          ur.empresa_id IS NULL
          OR (
            ur.empresa_id = $2
            AND EXISTS (
              SELECT 1 FROM membresias m
               WHERE m.usuario_id = $1 AND m.empresa_id = $2 AND m.estado = 'activa'
            )
          )
        )
      ORDER BY p.codigo`,
    [usuarioId, empresaId],
  );
  return r.rows.map((x) => x.codigo as string);
}

interface ContextoUsuario {
  roles: RolSesion[];
  empresas: EmpresaFila[];
  plataforma: boolean;
  permisos: string[];
  empresa: EmpresaFila | null;
}

async function contextoDeUsuario(
  c: pg.PoolClient,
  usuarioId: string,
  empresaId: string | null,
): Promise<ContextoUsuario | null> {
  const roles = await cargarRoles(c, usuarioId);
  const empresas = await cargarEmpresas(c, usuarioId);
  const plataforma = roles.some((r) => r.ambito === "plataforma");
  const empresa = empresaId ? empresas.find((e) => e.id === empresaId) ?? null : null;
  if (empresaId && !empresa) return null;
  if (!empresaId && !plataforma) return null;
  const permisos = await cargarPermisos(c, usuarioId, empresaId);
  return { roles, empresas, plataforma, permisos, empresa };
}

function vistaSesion(s: Sesion) {
  return {
    usuario: { id: s.usuarioId, nombre: s.nombre, email: s.email },
    empresa_id: s.empresaId,
    empresa: s.empresa,
    empresas: s.empresas,
    plataforma: s.plataforma,
    roles: s.roles.map((r) => r.nombre),
    permisos: s.permisos,
  };
}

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

  app.post(
    "/api/publico/contacto",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        body: {
          type: "object",
          required: ["nombre","email","empresa","mensaje","acepto_privacidad"],
          additionalProperties: false,
          properties: {
            nombre: { type: "string", minLength: 2, maxLength: 150 },
            email: { type: "string", format: "email", maxLength: 254 },
            empresa: { type: "string", minLength: 2, maxLength: 200 },
            telefono: { type: "string", maxLength: 40 },
            mensaje: { type: "string", minLength: 10, maxLength: 3000 },
            acepto_privacidad: { type: "boolean", const: true },
          },
        },
      },
    },
    async (req, reply) => {
      const b = req.body as {
        nombre: string; email: string; empresa: string; telefono?: string;
        mensaje: string; acepto_privacidad: true;
      };
      const nombre = b.nombre.trim();
      const email = b.email.trim().toLowerCase();
      const empresa = b.empresa.trim();
      const mensaje = b.mensaje.trim();
      if (nombre.length < 2 || !email || empresa.length < 2 || mensaje.length < 10) {
        return reply.code(400).send({ error: "datos_invalidos" });
      }
      await withContext(
        { usuarioId: null, empresaId: null, plataforma: false, modoPublico: true },
        (c) => c.query(
          `INSERT INTO solicitudes_web (nombre, email, empresa, telefono, mensaje, version_privacidad)
           VALUES ($1,$2,$3,$4,$5,'provisional-v1')`,
          [nombre, email, empresa, b.telefono?.trim() || null, mensaje],
        ),
      );
      return reply.code(201).send({ recibido: true });
    },
  );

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
      const ctx = await contextoDeUsuario(c, row.usuario_id as string, row.empresa_id as string | null);
      if (!ctx) {
        // La membresia o la empresa dejaron de ser validas: la sesion no debe sobrevivir.
        await c.query("UPDATE sesiones SET revocada_en = now() WHERE id = $1", [row.id]);
        return null;
      }
      return { row, ...ctx };
    });
    if (!s) return reply.code(401).send({ error: "no_autenticado" });
    const empresaId = s.row.empresa_id as string | null;
    req.sesion = {
      sesionId: s.row.id,
      usuarioId: s.row.usuario_id,
      nombre: s.row.nombre,
      email: s.row.email,
      empresaId,
      plataforma: s.plataforma,
      roles: s.roles.filter((r) => r.empresa_id === null || r.empresa_id === empresaId),
      empresa: s.empresa ? soloEmpresa(s.empresa) : null,
      empresas: s.empresas.map(soloEmpresa),
      permisos: s.permisos,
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

        const roles = await cargarRoles(c, u.id as string);
        const empresas = await cargarEmpresas(c, u.id as string);
        const plataforma = roles.some((r) => r.ambito === "plataforma");

        if (empresaId && !empresas.some((e) => e.id === empresaId)) return null;
        const emp = empresaId ?? empresas[0]?.id ?? null;
        if (!emp && !plataforma) return null;

        const empresa = emp ? empresas.find((e) => e.id === emp) ?? null : null;
        const permisos = await cargarPermisos(c, u.id as string, emp);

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
          empresa: empresa ? soloEmpresa(empresa) : null,
          empresas: empresas.map(soloEmpresa),
          plataforma,
          roles: roles.filter((r) => r.empresa_id === null || r.empresa_id === emp).map((r) => r.nombre),
          permisos,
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

  app.get("/api/me", { preHandler: autenticar }, async (req) => vistaSesion(req.sesion!));

  app.post(
    "/api/auth/cambiar-empresa",
    {
      preHandler: autenticar,
      schema: {
        body: {
          type: "object",
          required: ["empresaId"],
          additionalProperties: false,
          properties: {
            empresaId: { anyOf: [{ type: "string", format: "uuid" }, { type: "null" }] },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { empresaId } = req.body as { empresaId: string | null };
      if (empresaId === null) {
        if (!s.plataforma) return reply.code(403).send({ error: "sin_permiso" });
      } else if (!s.empresas.some((e) => e.id === empresaId)) {
        return reply.code(403).send({ error: "empresa_no_disponible" });
      }
      await withContext(ctxDe(s), (c) =>
        c.query("UPDATE sesiones SET empresa_id = $1 WHERE id = $2", [empresaId, s.sesionId]),
      );
      await autenticar(req, reply);
      if (reply.sent) return reply;
      return vistaSesion(req.sesion!);
    },
  );

  // ---------- Empresas (primer recurso bajo RLS) ----------
  app.get("/api/empresas", { preHandler: autenticar }, async (req) => {
    const s = req.sesion!;
    const r = await withContext(ctxDe(s), (c) =>
      c.query(
        `SELECT e.id, e.razon_social, e.nombre_comercial, e.identificador_fiscal, e.pais,
                e.zona_horaria, e.es_demo, e.estado, e.creado_por_empresa_id,
                COALESCE(array_agg(ec.capacidad) FILTER (WHERE ec.capacidad IS NOT NULL), '{}') AS capacidades
           FROM empresas e
           LEFT JOIN empresa_capacidades ec ON ec.empresa_id = e.id
          GROUP BY e.id
          ORDER BY e.razon_social`,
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
             VALUES ($1, $2, upper($3), upper($4), COALESCE($5, 'America/Caracas'), COALESCE($6, false)) RETURNING id`,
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
