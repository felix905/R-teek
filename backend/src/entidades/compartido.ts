import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import type { Sesion } from "../app.js";
import { withContext, type Ctx } from "../db.js";

export type Autenticar = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export type ContextoEmpresa = (s: Sesion) => Ctx;
export type Requiere = (...codigos: string[]) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export interface Herramientas {
  app: FastifyInstance;
  ctxDe: ContextoEmpresa;
  requiere: Requiere;
  sinEmpresa: (reply: FastifyReply) => FastifyReply;
  mapear: (reply: FastifyReply, e: unknown) => FastifyReply;
  auditar: (c: pg.PoolClient, s: Sesion, ip: string, accion: string, entidad: string, entidadId: string, despues: unknown) => Promise<void>;
  uuidParam: { readonly type: "object"; readonly required: readonly ["id"]; readonly properties: { readonly id: { readonly type: "string"; readonly format: "uuid" } } };
  ReglaError: typeof ReglaError;
}

export const SIN_PERMISO = { error: "sin_permiso" };

export class ReglaError extends Error {
  constructor(readonly status: number, readonly codigo: string) {
    super(codigo);
  }
}

export function mapear(reply: FastifyReply, e: unknown) {
  const code = (e as { code?: string }).code;
  if (code === "23505") return reply.code(409).send({ error: "duplicado" });
  if (code === "42501") return reply.code(403).send(SIN_PERMISO);
  if (code === "23514" || code === "23503") return reply.code(422).send({ error: "regla_incumplida" });
  throw e;
}

export async function auditar(
  c: pg.PoolClient, s: Sesion, ip: string, accion: string, entidad: string, entidadId: string, despues: unknown,
) {
  await c.query(
    `INSERT INTO auditoria (empresa_id, actor_usuario_id, actor_tipo, accion, entidad, entidad_id, ip, despues)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [s.empresaId, s.usuarioId, s.plataforma ? "plataforma" : "usuario", accion, entidad, entidadId, ip, JSON.stringify(despues)],
  );
}

export async function eventoAsignacion(
  c: pg.PoolClient, empresaId: string, asignacionId: string, actorId: string | null,
  tipo: string, motivo: string | null, datos: unknown,
) {
  await c.query(
    `INSERT INTO eventos_asignacion (empresa_transportista_id, asignacion_id, actor_usuario_id, tipo, motivo, datos_nuevos)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [empresaId, asignacionId, actorId, tipo, motivo, JSON.stringify(datos)],
  );
}

export const uuidParam = {
  type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } },
} as const;

export function crearHerramientas(
  app: FastifyInstance,
  autenticar: Autenticar,
  ctxDe: ContextoEmpresa,
): Herramientas {
  const requiere: Requiere = (...codigos) => async (req, reply) => {
    await autenticar(req, reply);
    if (reply.sent) return reply;
    const s = req.sesion!;
    if (s.plataforma) return;
    if (!codigos.some((c) => s.permisos.includes(c))) return reply.code(403).send(SIN_PERMISO);
  };
  const sinEmpresa = (reply: FastifyReply) => reply.code(400).send({ error: "empresa_requerida" });
  return { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam, ReglaError };
}
