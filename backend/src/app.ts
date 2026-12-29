import { randomUUID } from "node:crypto";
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

class InvitacionError extends Error {}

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
             VALUES ($1, $2, $3, now() + interval '12 hours', $4, $5) RETURNING expira_en`,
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

  app.post(
    "/api/invitaciones/canjear",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 hour", keyGenerator: (req) => req.ip } },
      schema: {
        body: {
          type: "object",
          required: ["codigo"],
          additionalProperties: false,
          properties: {
            codigo: { type: "string", minLength: 32, maxLength: 100 },
            nombre: { type: "string", minLength: 1, maxLength: 200 },
            password: { type: "string", minLength: 12, maxLength: 200 },
          },
        },
      },
    },
    async (req, reply) => {
      if (req.headers.authorization) {
        await autenticar(req, reply);
        if (reply.sent) return reply;
      }
      const body = req.body as { codigo: string; nombre?: string; password?: string };
      const invitationHash = hashToken(body.codigo);
      const result = await withContext(
        {
          usuarioId: req.sesion?.usuarioId ?? null,
          empresaId: null,
          plataforma: false,
          modoCanjeInvitacion: true,
          invitacionHash: invitationHash,
        },
        async (c) => {
          const found = await c.query(
            `SELECT id, empresa_id, tipo_sujeto, empleado_id, conductor_transportista_id,
                    email, rol_id, estado, expira_en
               FROM invitaciones
              WHERE codigo_hash = $1
               `,
            [invitationHash],
          );
          const invitation = found.rows[0] as {
            id: string;
            empresa_id: string;
            tipo_sujeto: "empleado" | "conductor";
            empleado_id: string | null;
            conductor_transportista_id: string | null;
            email: string;
            rol_id: string;
            estado: string;
            expira_en: Date;
          } | undefined;
          if (!invitation) return { kind: "invalida" as const };

          await c.query(
            `SELECT set_config('app.invitacion_id',$1,true),
                    set_config('app.invitacion_email',$2,true),
                    set_config('app.empresa_id',$3,true)`,
            [invitation.id, invitation.email, invitation.empresa_id],
          );
          const locked = await c.query(
            `SELECT estado FROM invitaciones
              WHERE id = $1 AND codigo_hash = $2
              FOR UPDATE`,
            [invitation.id, invitationHash],
          );
          if (!locked.rows[0] || locked.rows[0].estado !== "pendiente") return { kind: "invalida" as const };
          const vigencia = await c.query("SELECT expira_en > now() AS vigente FROM invitaciones WHERE id = $1", [
            invitation.id,
          ]);
          if (!vigencia.rows[0]?.vigente) {
            await c.query("UPDATE invitaciones SET estado = 'caducada' WHERE id = $1", [invitation.id]);
            await c.query(
              `INSERT INTO auditoria
                 (empresa_id, actor_usuario_id, actor_tipo, accion, entidad, entidad_id, ip, despues)
               VALUES ($1,NULL,'sistema','caducar','invitacion',$2,$3,$4)`,
              [invitation.empresa_id, invitation.id, req.ip, JSON.stringify({ motivo: "expirada_al_canjear" })],
            );
            return { kind: "caducada" as const };
          }

          const existing = await c.query(
            "SELECT id, nombre, estado FROM usuarios WHERE lower(email) = $1",
            [invitation.email],
          );
          let usuarioId: string;
          if (existing.rows[0]) {
            if (!req.sesion) return { kind: "requiere_sesion" as const };
            if (req.sesion.email.toLowerCase() !== invitation.email) {
              return { kind: "correo_no_coincide" as const };
            }
            usuarioId = req.sesion.usuarioId;
          } else {
            if (req.sesion) return { kind: "correo_no_coincide" as const };
            if (!body.nombre || !body.password) return { kind: "datos_registro_requeridos" as const };
            usuarioId = randomUUID();
            await c.query("SELECT set_config('app.usuario_id',$1,true)", [usuarioId]);
            await c.query(
              "INSERT INTO usuarios (id, email, nombre, estado) VALUES ($1,$2,$3,'activo')",
              [usuarioId, invitation.email, body.nombre.trim()],
            );
            await c.query(
              "INSERT INTO credenciales (usuario_id, password_hash) VALUES ($1,$2)",
              [usuarioId, await hashPassword(body.password)],
            );
          }

          await c.query("SELECT set_config('app.usuario_id',$1,true)", [usuarioId]);
          const membership = await c.query(
            "SELECT estado FROM membresias WHERE empresa_id = $1 AND usuario_id = $2",
            [invitation.empresa_id, usuarioId],
          );
          if (membership.rows[0] && membership.rows[0].estado !== "activa") {
            return { kind: "membresia_no_activa" as const };
          }
          if (!membership.rows[0]) {
            await c.query(
              "INSERT INTO membresias (empresa_id, usuario_id, estado) VALUES ($1,$2,'activa')",
              [invitation.empresa_id, usuarioId],
            );
          }
          await c.query(
            `INSERT INTO usuario_roles (usuario_id, rol_id, empresa_id)
             VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
            [usuarioId, invitation.rol_id, invitation.empresa_id],
          );

          const used = await c.query(
            `UPDATE invitaciones
                SET estado = 'canjeada', canjeada_por = $2, canjeada_en = now()
              WHERE id = $1 AND estado = 'pendiente' AND expira_en > now()
              RETURNING id`,
            [invitation.id, usuarioId],
          );
          if (!used.rows[0]) throw new Error("No se pudo consumir la invitacion en forma atomica");

          if (invitation.tipo_sujeto === "empleado") {
            const linked = await c.query(
              `UPDATE empleados SET usuario_id = $2
                WHERE id = $1 AND estado = 'activo' AND (usuario_id IS NULL OR usuario_id = $2)`,
              [invitation.empleado_id, usuarioId],
            );
            if (linked.rowCount !== 1) throw new InvitacionError("sujeto_no_disponible");
          } else {
            const linked = await c.query(
              `UPDATE conductores SET usuario_id = $2
                WHERE id = (
                  SELECT conductor_id FROM conductor_transportista
                   WHERE id = $1 AND estado = 'activo'
                )
                  AND (usuario_id IS NULL OR usuario_id = $2)`,
              [invitation.conductor_transportista_id, usuarioId],
            );
            if (linked.rowCount !== 1) throw new InvitacionError("sujeto_no_disponible");
          }

          let qrToken: string | null = null;
          if (invitation.tipo_sujeto === "empleado") {
            qrToken = nuevoToken();
            await c.query(
              `UPDATE empleado_qr
                  SET revocado_en = now(), motivo_revocacion = 'emision_por_canje'
                WHERE empleado_id = $1 AND revocado_en IS NULL`,
              [invitation.empleado_id],
            );
            await c.query(
              "INSERT INTO empleado_qr (empresa_id, empleado_id, token_hash) VALUES ($1,$2,$3)",
              [invitation.empresa_id, invitation.empleado_id, hashToken(qrToken)],
            );
          }

          const sesion = await contextoDeUsuario(c, usuarioId, invitation.empresa_id);
          if (!sesion) throw new Error("No se pudo crear el contexto de la cuenta vinculada");
          const token = nuevoToken();
          const sessionRow = (
            await c.query(
              `INSERT INTO sesiones (usuario_id, empresa_id, refresh_hash, expira_en, ip, user_agent)
               VALUES ($1,$2,$3,now() + interval '12 hours',$4,$5)
               RETURNING expira_en`,
              [usuarioId, invitation.empresa_id, hashToken(token), req.ip, (req.headers["user-agent"] ?? "").slice(0, 300)],
            )
          ).rows[0];
          await c.query(
            `INSERT INTO auditoria
               (empresa_id, actor_usuario_id, actor_tipo, accion, entidad, entidad_id, ip, despues)
             VALUES ($1,$2,'usuario','canjear','invitacion',$3,$4,$5)`,
            [
              invitation.empresa_id,
              usuarioId,
              invitation.id,
              req.ip,
              JSON.stringify({ tipo_sujeto: invitation.tipo_sujeto }),
            ],
          );
          const session: Sesion = {
            sesionId: "",
            usuarioId,
            nombre: (existing.rows[0]?.nombre as string | undefined) ?? body.nombre?.trim() ?? "",
            email: invitation.email,
            empresaId: invitation.empresa_id,
            plataforma: sesion.plataforma,
            roles: sesion.roles.filter((r) => r.empresa_id === null || r.empresa_id === invitation.empresa_id),
            empresa: sesion.empresa ? soloEmpresa(sesion.empresa) : null,
            empresas: sesion.empresas.map(soloEmpresa),
            permisos: sesion.permisos,
          };
          return {
            kind: "canjeada" as const,
            respuesta: {
              token,
              expira_en: sessionRow.expira_en as string,
              ...vistaSesion(session),
              qr_token: qrToken,
            },
          };
        },
      ).catch((e: unknown) => {
        if (e instanceof InvitacionError) return { kind: "sujeto_no_disponible" as const };
        throw e;
      });
      if (result.kind === "invalida") return reply.code(410).send({ error: "invitacion_no_valida" });
      if (result.kind === "caducada") return reply.code(410).send({ error: "invitacion_caducada" });
      if (result.kind === "requiere_sesion") return reply.code(401).send({ error: "invitacion_requiere_sesion" });
      if (result.kind === "correo_no_coincide") return reply.code(403).send({ error: "correo_invitacion_no_coincide" });
      if (result.kind === "datos_registro_requeridos") {
        return reply.code(400).send({ error: "datos_registro_requeridos" });
      }
      if (result.kind === "membresia_no_activa") {
        return reply.code(403).send({ error: "membresia_no_activa" });
      }
      if (result.kind === "sujeto_no_disponible") {
        return reply.code(409).send({ error: "sujeto_no_disponible" });
      }
      return reply.code(201).send(result.respuesta);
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
