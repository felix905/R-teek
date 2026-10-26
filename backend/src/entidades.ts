import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import type { Sesion } from "./app.js";
import { hashToken, nuevoToken } from "./auth.js";
import { withContext, type Ctx } from "./db.js";

type Autenticar = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

const SIN_PERMISO = { error: "sin_permiso" };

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
  /** Permisos efectivos del usuario en la empresa de su sesion (roles de plataforma + roles de esa empresa). */
  async function permisosDe(s: Sesion): Promise<Set<string>> {
    const r = await withContext(ctxDe(s), (c) =>
      c.query(
        `SELECT DISTINCT p.codigo
           FROM usuario_roles ur
           JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
           JOIN permisos p ON p.id = rp.permiso_id
          WHERE ur.usuario_id = $1 AND (ur.empresa_id IS NULL OR ur.empresa_id = $2)`,
        [s.usuarioId, s.empresaId],
      ),
    );
    return new Set(r.rows.map((x) => x.codigo as string));
  }

  /** preHandler: autentica y exige al menos uno de los permisos indicados. */
  const requiere = (...codigos: string[]) => async (req: FastifyRequest, reply: FastifyReply) => {
    await autenticar(req, reply);
    if (reply.sent) return reply;
    const tiene = await permisosDe(req.sesion!);
    if (!codigos.some((c) => tiene.has(c))) return reply.code(403).send(SIN_PERMISO);
  };

  const sinEmpresa = (reply: FastifyReply) => reply.code(400).send({ error: "empresa_requerida" });

  // ---------------- Acuerdos cliente <-> transportista ----------------
  interface AcuerdoBody {
    empresa_cliente_id: string; empresa_transportista_id: string;
    referencia?: string; vigente_desde?: string; vigente_hasta?: string;
  }

  app.get("/api/acuerdos", { preHandler: requiere("acuerdos.ver", "acuerdos.gestionar") }, async (req) => {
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
  });

  app.post(
    "/api/acuerdos",
    {
      preHandler: requiere("acuerdos.gestionar"),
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
      try {
        const id = await withContext(ctxDe(s), async (c) => {
          const r = await c.query(
            `INSERT INTO acuerdos_transporte (empresa_cliente_id, empresa_transportista_id, referencia, vigente_desde, vigente_hasta)
             VALUES ($1,$2,$3,$4,$5) RETURNING id`,
            [b.empresa_cliente_id, b.empresa_transportista_id, b.referencia ?? null, b.vigente_desde ?? null, b.vigente_hasta ?? null],
          );
          await auditar(c, s, req.ip, "crear", "acuerdo", r.rows[0].id, {
            empresa_cliente_id: b.empresa_cliente_id,
            empresa_transportista_id: b.empresa_transportista_id,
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
                c.id AS conductor_id, c.nombres, c.apellidos, c.documento_tipo, c.documento_numero, c.telefono
           FROM conductor_transportista ct JOIN conductores c ON c.id = ct.conductor_id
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

  // ---------------- Activar / desactivar (nunca se borra) ----------------
  function rutaEstado(ruta: string, tabla: string, colEmpresa: string, entidad: string, permiso: string, estados: string[]) {
    app.patch(
      ruta,
      {
        preHandler: requiere(permiso),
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
  rutaEstado("/api/acuerdos/:id/estado", "acuerdos_transporte", "empresa_transportista_id", "acuerdo", "acuerdos.gestionar", ["vigente", "suspendido", "terminado"]);
  rutaEstado("/api/empleados/:id/estado", "empleados", "empresa_id", "empleado", "empleados.gestionar", ["activo", "inactivo"]);
  rutaEstado("/api/vehiculos/:id/estado", "vehiculos", "empresa_id", "vehiculo", "vehiculos.gestionar", ["activo", "mantenimiento", "inactivo"]);
  rutaEstado("/api/conductores/:id/estado", "conductor_transportista", "empresa_transportista_id", "conductor_transportista", "conductores.gestionar", ["activo", "suspendido", "terminado"]);
}
