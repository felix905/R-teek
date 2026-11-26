import { withContext } from "../db.js";
import { mapear, auditar, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarRutas(herramientas: Herramientas) {
  const { app, ctxDe, requiere, sinEmpresa, mapear, auditar, uuidParam } = herramientas;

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
}
