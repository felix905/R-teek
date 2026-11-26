import { createHash } from "node:crypto";
import type pg from "pg";
import { hashToken } from "../auth.js";
import { withContext } from "../db.js";
import { mapear, auditar, uuidParam, ReglaError } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

interface OperacionConductor {
  id: string;
  empresa_transportista_id: string;
  empresa_cliente_id: string;
  servicio_id: string;
  estado: string;
  estado_ejecucion: string;
  salida_real_en: Date | null;
  llegada_real_en: Date | null;
}

interface Idempotencia {
  id: string;
  entidad: "ejecucion" | "validacion_qr" | "posicion_gps" | "incidencia";
  payload_hash: string;
  respuesta: Record<string, unknown>;
}

const hashPayload = (payload: unknown) =>
  createHash("sha256").update(JSON.stringify(payload)).digest("hex");

export async function registrarOperacionConductor(herramientas: Herramientas) {
  const { app, ctxDe, requiere, mapear, auditar, ReglaError } = herramientas;

  async function obtenerAsignacion(
    c: pg.PoolClient,
    usuarioId: string,
    empresaId: string,
    servicioId: string,
    estadosEjecucion?: string[],
  ): Promise<OperacionConductor> {
    const r = await c.query(
      `SELECT a.id, a.empresa_transportista_id, s.empresa_cliente_id, a.servicio_id,
              a.estado, s.estado_ejecucion, s.salida_real_en, s.llegada_real_en
         FROM asignaciones a
         JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
         JOIN servicios s ON s.id = a.servicio_id
        WHERE a.servicio_id = $1
          AND ct.usuario_id = $2
          AND a.empresa_transportista_id = $3
          AND a.estado = 'aceptada'
          AND s.estado <> 'cancelado'
          AND ($4::text[] IS NULL OR s.estado_ejecucion = ANY($4))
        FOR UPDATE OF a, s`,
      [servicioId, usuarioId, empresaId, estadosEjecucion ?? null],
    );
    if (!r.rows[0]) throw new ReglaError(404, "no_encontrado");
    return r.rows[0] as OperacionConductor;
  }

  async function iniciarIdempotencia(
    c: pg.PoolClient,
    empresaId: string,
    clave: string,
    entidad: Idempotencia["entidad"],
    payload: unknown,
  ): Promise<Idempotencia | null> {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${empresaId}:${clave}`]);
    const existente = await c.query(
      `SELECT id, entidad, payload_hash, respuesta
         FROM eventos_sincronizacion
        WHERE empresa_transportista_id = $1 AND idempotency_key = $2`,
      [empresaId, clave],
    );
    if (!existente.rows[0]) return null;
    const fila = existente.rows[0] as Idempotencia;
    if (fila.entidad !== entidad || fila.payload_hash !== hashPayload(payload)) {
      throw new ReglaError(409, "idempotency_key_reutilizada");
    }
    return fila;
  }

  async function finalizarIdempotencia(
    c: pg.PoolClient,
    s: NonNullable<Parameters<typeof ctxDe>[0]>,
    asignacion: OperacionConductor,
    clave: string,
    entidad: Idempotencia["entidad"],
    payload: unknown,
    resultado: string,
    respuesta: Record<string, unknown>,
    ocurridoEn: string,
  ) {
    await c.query(
      `INSERT INTO eventos_sincronizacion
         (empresa_transportista_id, servicio_id, asignacion_id, actor_usuario_id,
          idempotency_key, entidad, payload_hash, resultado, respuesta, ocurrido_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        asignacion.empresa_transportista_id, asignacion.servicio_id, asignacion.id, s.usuarioId,
        clave, entidad, hashPayload(payload), resultado, JSON.stringify(respuesta), ocurridoEn,
      ],
    );
  }

  async function notificarEquipo(
    c: pg.PoolClient,
    s: NonNullable<Parameters<typeof ctxDe>[0]>,
    empresaId: string,
    tipo: string,
    referenciaTipo: string,
    referenciaId: string,
    datos: Record<string, unknown>,
  ) {
    const destinatarios = await c.query(
      `SELECT DISTINCT ur.usuario_id
         FROM usuario_roles ur
         JOIN membresias m ON m.usuario_id = ur.usuario_id AND m.empresa_id = ur.empresa_id
         JOIN rol_permisos rp ON rp.rol_id = ur.rol_id
         JOIN permisos p ON p.id = rp.permiso_id
        WHERE ur.empresa_id = $1
          AND m.estado = 'activa'
          AND p.codigo = 'notificaciones.ver'
          AND ur.usuario_id <> $2`,
      [empresaId, s.usuarioId],
    );
    for (const destino of destinatarios.rows) {
      await c.query(
        `INSERT INTO notificaciones
           (empresa_id, destinatario_usuario_id, creada_por, tipo, referencia_tipo, referencia_id, datos)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [empresaId, destino.usuario_id, s.usuarioId, tipo, referenciaTipo, referenciaId, JSON.stringify(datos)],
      );
    }
  }

  app.get(
    "/api/conductor/servicios",
    { preHandler: requiere("conductor.perfil_propio") },
    async (req) => {
      const s = req.sesion!;
      const r = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT a.id AS asignacion_id, a.estado AS asignacion_estado, a.propuesta_en,
                  a.respondida_en, a.respuesta_motivo, a.asignado_desde,
                  s.id, s.codigo, s.tipo, s.fecha_servicio::text AS fecha_servicio,
                  s.hora_salida, s.hora_llegada_estimada, s.salida_real_en, s.llegada_real_en,
                  s.estado, s.estado_ejecucion, s.origen_nombre, s.destino_nombre,
                  ec.razon_social AS empresa_cliente_nombre, r.nombre AS ruta_nombre,
                  v.placa AS vehiculo_placa, v.marca AS vehiculo_marca, v.modelo AS vehiculo_modelo,
                  COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                      'orden', p.orden, 'nombre', p.nombre, 'direccion', p.direccion,
                      'latitud', p.latitud, 'longitud', p.longitud
                    ) ORDER BY p.orden)
                    FROM paradas p WHERE p.ruta_id = s.ruta_id
                  ), '[]'::jsonb) AS paradas
             FROM asignaciones a
             JOIN conductor_transportista ct ON ct.id = a.conductor_transportista_id
             JOIN servicios s ON s.id = a.servicio_id
             JOIN empresas ec ON ec.id = s.empresa_cliente_id
             JOIN vehiculos v ON v.id = a.vehiculo_id
             LEFT JOIN rutas r ON r.id = s.ruta_id
            WHERE ct.usuario_id = $1
              AND a.estado IN ('pendiente','aceptada')
              AND s.estado <> 'cancelado'
            ORDER BY s.hora_salida, a.propuesta_en`,
          [s.usuarioId],
        ),
      );
      return r.rows;
    },
  );

  app.post(
    "/api/conductor/servicios/:id/ejecucion",
    {
      preHandler: requiere("conductor.perfil_propio"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["estado", "ocurrido_en", "idempotency_key"], additionalProperties: false,
          properties: {
            estado: { type: "string", enum: ["salida_registrada","en_curso","llegada_registrada","completado","interrumpido"] },
            ocurrido_en: { type: "string", format: "date-time" },
            idempotency_key: { type: "string", minLength: 1, maxLength: 120 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id: servicioId } = req.params as { id: string };
      const b = req.body as { estado: string; ocurrido_en: string; idempotency_key: string };
      try {
        const respuesta = await withContext(ctxDe(s), async (c) => {
          const payload = { servicio_id: servicioId, estado: b.estado, ocurrido_en: b.ocurrido_en };
          const previa = await iniciarIdempotencia(c, s.empresaId!, b.idempotency_key, "ejecucion", payload);
          if (previa) return previa.respuesta;
          const asignacion = await obtenerAsignacion(c, s.usuarioId, s.empresaId!, servicioId);
          const transiciones: Record<string, string[]> = {
            pendiente: ["salida_registrada"],
            salida_registrada: ["en_curso","interrumpido"],
            en_curso: ["llegada_registrada","interrumpido"],
            llegada_registrada: ["completado","interrumpido"],
          };
          if (!transiciones[asignacion.estado_ejecucion]?.includes(b.estado)) {
            throw new ReglaError(422, "transicion_invalida");
          }
          const ocurrido = new Date(b.ocurrido_en);
          const anterior = b.estado === "salida_registrada"
            ? null
            : asignacion.estado_ejecucion === "salida_registrada" || asignacion.estado_ejecucion === "en_curso"
              ? asignacion.salida_real_en
              : asignacion.llegada_real_en;
          if (anterior && ocurrido < new Date(anterior)) throw new ReglaError(422, "hora_anterior_a_transicion");
          const actualizada = await c.query(
            `UPDATE servicios
                SET estado_ejecucion = $1,
                    salida_real_en = CASE WHEN $1 = 'salida_registrada' THEN $2::timestamptz ELSE salida_real_en END,
                    llegada_real_en = CASE WHEN $1 = 'llegada_registrada' THEN $2::timestamptz ELSE llegada_real_en END
              WHERE id = $3
              RETURNING estado_ejecucion, salida_real_en, llegada_real_en`,
            [b.estado, b.ocurrido_en, servicioId],
          );
          const result = {
            servicio_id: servicioId,
            estado_ejecucion: actualizada.rows[0].estado_ejecucion,
            salida_real_en: actualizada.rows[0].salida_real_en,
            llegada_real_en: actualizada.rows[0].llegada_real_en,
          };
          await auditar(c, s, req.ip, "cambiar_estado_ejecucion", "servicio", servicioId, result);
          await notificarEquipo(c, s, asignacion.empresa_transportista_id, "ejecucion_actualizada", "servicio", servicioId, {
            estado_ejecucion: b.estado,
          });
          await finalizarIdempotencia(c, s, asignacion, b.idempotency_key, "ejecucion", payload, b.estado, result, b.ocurrido_en);
          return result;
        });
        return respuesta;
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.post(
    "/api/conductor/servicios/:id/validaciones-qr",
    {
      preHandler: requiere("conductor.perfil_propio"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["token", "tipo", "ocurrido_en", "idempotency_key"], additionalProperties: false,
          properties: {
            token: { type: "string", minLength: 1, maxLength: 300 },
            tipo: { type: "string", enum: ["abordaje","descenso"] },
            ocurrido_en: { type: "string", format: "date-time" },
            idempotency_key: { type: "string", minLength: 1, maxLength: 120 },
            dispositivo_id: { type: "string", maxLength: 200 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id: servicioId } = req.params as { id: string };
      const b = req.body as {
        token: string; tipo: "abordaje" | "descenso"; ocurrido_en: string;
        idempotency_key: string; dispositivo_id?: string;
      };
      try {
        const respuesta = await withContext(ctxDe(s), async (c) => {
          const payload = {
            servicio_id: servicioId, token_hash: hashToken(b.token), tipo: b.tipo,
            ocurrido_en: b.ocurrido_en, dispositivo_id: b.dispositivo_id ?? null,
          };
          const previa = await iniciarIdempotencia(c, s.empresaId!, b.idempotency_key, "validacion_qr", payload);
          if (previa) return previa.respuesta;
          const asignacion = await obtenerAsignacion(c, s.usuarioId, s.empresaId!, servicioId);
          if (!["salida_registrada","en_curso"].includes(asignacion.estado_ejecucion)) {
            throw new ReglaError(422, "servicio_fuera_de_ejecucion");
          }

          await c.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            [`${servicioId}:${payload.token_hash}`],
          );
          const qr = await c.query(
            `SELECT q.empleado_id, q.revocado_en, ps.estado AS pasajero_estado
               FROM empleado_qr q
               JOIN pasajeros_servicio ps
                 ON ps.empleado_id = q.empleado_id AND ps.empresa_cliente_id = q.empresa_id
              WHERE q.token_hash = $1
                AND ps.servicio_id = $2
                AND ps.empresa_transportista_id = $3
                AND ps.empresa_cliente_id = $4
              LIMIT 1`,
            [payload.token_hash, servicioId, asignacion.empresa_transportista_id, asignacion.empresa_cliente_id],
          );
          let resultado: string;
          let empleadoId: string | null = null;
          if (!qr.rows[0]) {
            resultado = "qr_invalido";
          } else {
            empleadoId = qr.rows[0].empleado_id as string;
            if (qr.rows[0].revocado_en) {
              resultado = "qr_revocado";
            } else if (qr.rows[0].pasajero_estado !== "autorizado") {
              resultado = "no_autorizado";
            } else {
              const ultima = await c.query(
                `SELECT tipo, ocurrido_en
                   FROM validaciones_qr
                  WHERE servicio_id = $1 AND empleado_id = $2 AND resultado = 'confirmada'
                  ORDER BY recibido_en DESC, id DESC
                  LIMIT 1`,
                [servicioId, empleadoId],
              );
              const ultimaTipo = ultima.rows[0]?.tipo as string | undefined;
              if (ultima.rows[0] && new Date(b.ocurrido_en) < new Date(ultima.rows[0].ocurrido_en)) {
                resultado = "secuencia_invalida";
              } else if ((b.tipo === "descenso" && ultimaTipo !== "abordaje")
                  || (b.tipo === "abordaje" && ultimaTipo === "abordaje")) {
                resultado = "secuencia_invalida";
              } else {
                resultado = "confirmada";
              }
            }
          }
          const insertada = await c.query(
            `INSERT INTO validaciones_qr
               (empresa_transportista_id, empresa_cliente_id, servicio_id, asignacion_id,
                empleado_id, tipo, resultado, dispositivo_id, ocurrido_en, actor_usuario_id, idempotency_key)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
             RETURNING id, recibido_en`,
            [
              asignacion.empresa_transportista_id, asignacion.empresa_cliente_id,
              servicioId, asignacion.id, empleadoId, b.tipo, resultado,
              b.dispositivo_id ?? null, b.ocurrido_en, s.usuarioId, b.idempotency_key,
            ],
          );
          const result = {
            validacion_id: insertada.rows[0].id,
            servicio_id: servicioId,
            resultado,
            tipo: b.tipo,
            ocurrido_en: b.ocurrido_en,
            recibido_en: insertada.rows[0].recibido_en,
          };
          await auditar(c, s, req.ip, "validar_qr", "validacion_qr", result.validacion_id as string, {
            servicio_id: servicioId, resultado, tipo: b.tipo,
          });
          await finalizarIdempotencia(c, s, asignacion, b.idempotency_key, "validacion_qr", payload, resultado, result, b.ocurrido_en);
          return result;
        });
        return respuesta;
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.post(
    "/api/conductor/posiciones",
    {
      preHandler: requiere("conductor.perfil_propio"),
      schema: {
        body: {
          type: "object", required: ["servicio_id","latitud","longitud","ocurrido_en","idempotency_key"], additionalProperties: false,
          properties: {
            servicio_id: { type: "string", format: "uuid" },
            latitud: { type: "number", minimum: -90, maximum: 90 },
            longitud: { type: "number", minimum: -180, maximum: 180 },
            precision_metros: { type: "number", minimum: 0 },
            ocurrido_en: { type: "string", format: "date-time" },
            idempotency_key: { type: "string", minLength: 1, maxLength: 120 },
            dispositivo_id: { type: "string", maxLength: 200 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const b = req.body as {
        servicio_id: string; latitud: number; longitud: number; precision_metros?: number;
        ocurrido_en: string; idempotency_key: string; dispositivo_id?: string;
      };
      try {
        const respuesta = await withContext(ctxDe(s), async (c) => {
          const payload = {
            servicio_id: b.servicio_id, latitud: b.latitud, longitud: b.longitud,
            precision_metros: b.precision_metros ?? null,
            ocurrido_en: b.ocurrido_en, dispositivo_id: b.dispositivo_id ?? null,
          };
          const previa = await iniciarIdempotencia(c, s.empresaId!, b.idempotency_key, "posicion_gps", payload);
          if (previa) return previa.respuesta;
          const asignacion = await obtenerAsignacion(c, s.usuarioId, s.empresaId!, b.servicio_id);
          if (!["salida_registrada","en_curso","llegada_registrada"].includes(asignacion.estado_ejecucion)) {
            throw new ReglaError(422, "servicio_fuera_de_ejecucion");
          }
          const posicion = await c.query(
            `INSERT INTO posiciones_gps
               (empresa_transportista_id, servicio_id, asignacion_id, latitud, longitud,
                precision_metros, dispositivo_id, ocurrido_en, actor_usuario_id, idempotency_key)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             RETURNING id, recibido_en`,
            [
              asignacion.empresa_transportista_id, asignacion.servicio_id, asignacion.id,
              b.latitud, b.longitud, b.precision_metros ?? null, b.dispositivo_id ?? null,
              b.ocurrido_en, s.usuarioId, b.idempotency_key,
            ],
          );
          const p = posicion.rows[0];
          const upsert = await c.query(
            `INSERT INTO ultima_posicion
               (asignacion_id, empresa_transportista_id, servicio_id, posicion_id,
                latitud, longitud, precision_metros, dispositivo_id, ocurrido_en, recibido_en)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             ON CONFLICT (asignacion_id) DO UPDATE
               SET posicion_id = EXCLUDED.posicion_id,
                   latitud = EXCLUDED.latitud,
                   longitud = EXCLUDED.longitud,
                   precision_metros = EXCLUDED.precision_metros,
                   dispositivo_id = EXCLUDED.dispositivo_id,
                   ocurrido_en = EXCLUDED.ocurrido_en,
                   recibido_en = EXCLUDED.recibido_en
             WHERE EXCLUDED.ocurrido_en > ultima_posicion.ocurrido_en
             RETURNING posicion_id`,
            [
              asignacion.id, asignacion.empresa_transportista_id, asignacion.servicio_id,
              p.id, b.latitud, b.longitud, b.precision_metros, b.dispositivo_id,
              b.ocurrido_en, p.recibido_en,
            ],
          );
          const latest = await c.query(
            "SELECT ocurrido_en, recibido_en FROM ultima_posicion WHERE asignacion_id = $1",
            [asignacion.id],
          );
          const result = {
            posicion_id: p.id,
            recibido_en: p.recibido_en,
            actualizada_ultima_posicion: upsert.rowCount === 1,
            ultima_ocurrida_en: latest.rows[0].ocurrido_en,
            ultima_recibida_en: latest.rows[0].recibido_en,
          };
          await finalizarIdempotencia(c, s, asignacion, b.idempotency_key, "posicion_gps", payload, "registrada", result, b.ocurrido_en);
          return result;
        });
        return reply.code(201).send(respuesta);
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.get(
    "/api/servicios/:id/seguimiento",
    {
      preHandler: requiere("servicios.ver","conductor.perfil_propio"),
      schema: { params: uuidParam },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const result = await withContext(ctxDe(s), async (c) => {
        const servicio = await c.query("SELECT id FROM servicios WHERE id = $1", [id]);
        if (!servicio.rows[0]) return null;
        const posicion = await c.query(
          `SELECT u.latitud, u.longitud, u.precision_metros, u.dispositivo_id,
                  u.ocurrido_en AS actualizada_en, u.recibido_en,
                  floor(extract(epoch FROM (now() - u.ocurrido_en)))::bigint AS antiguedad_segundos
             FROM ultima_posicion u
            WHERE u.servicio_id = $1`,
          [id],
        );
        return { servicio_id: id, ultima_posicion: posicion.rows[0] ?? null };
      });
      if (!result) return reply.code(404).send({ error: "no_encontrado" });
      return result;
    },
  );

  app.post(
    "/api/conductor/incidencias",
    {
      preHandler: requiere("incidencias.reportar"),
      schema: {
        body: {
          type: "object", required: ["servicio_id","tipo","descripcion","ocurrido_en","idempotency_key"], additionalProperties: false,
          properties: {
            servicio_id: { type: "string", format: "uuid" },
            tipo: { type: "string", enum: ["retraso","accidente","problema_pasajero","cambio_ruta","fallo_operativo","observacion"] },
            severidad: { type: "string", enum: ["baja","media","alta","critica"] },
            descripcion: { type: "string", minLength: 1, maxLength: 2000 },
            ocurrido_en: { type: "string", format: "date-time" },
            idempotency_key: { type: "string", minLength: 1, maxLength: 120 },
          },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const b = req.body as {
        servicio_id: string; tipo: string; severidad?: string; descripcion: string;
        ocurrido_en: string; idempotency_key: string;
      };
      try {
        const respuesta = await withContext(ctxDe(s), async (c) => {
          const payload = {
            servicio_id: b.servicio_id, tipo: b.tipo, severidad: b.severidad ?? "media",
            descripcion: b.descripcion.trim(), ocurrido_en: b.ocurrido_en,
          };
          const previa = await iniciarIdempotencia(c, s.empresaId!, b.idempotency_key, "incidencia", payload);
          if (previa) return previa.respuesta;
          const asignacion = await obtenerAsignacion(c, s.usuarioId, s.empresaId!, b.servicio_id);
          if (!payload.descripcion) throw new ReglaError(400, "descripcion_requerida");
          const incidencia = await c.query(
            `INSERT INTO incidencias
               (empresa_id, servicio_id, asignacion_id, reportada_por, tipo, severidad, descripcion, ocurrido_en)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             RETURNING id, estado, ocurrido_en`,
            [
              asignacion.empresa_transportista_id, asignacion.servicio_id, asignacion.id,
              s.usuarioId, b.tipo, payload.severidad, payload.descripcion, b.ocurrido_en,
            ],
          );
          const result = { ...incidencia.rows[0], servicio_id: b.servicio_id };
          await auditar(c, s, req.ip, "reportar_incidencia", "incidencia", result.id, {
            servicio_id: b.servicio_id, tipo: b.tipo, severidad: payload.severidad,
          });
          await notificarEquipo(c, s, asignacion.empresa_transportista_id, "incidencia_reportada", "incidencia", result.id, {
            tipo: b.tipo, severidad: payload.severidad,
          });
          await finalizarIdempotencia(c, s, asignacion, b.idempotency_key, "incidencia", payload, "registrada", result, b.ocurrido_en);
          return result;
        });
        return reply.code(201).send(respuesta);
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.get(
    "/api/incidencias",
    { preHandler: requiere("incidencias.ver","incidencias.reportar") },
    async (req) => {
      const r = await withContext(ctxDe(req.sesion!), (c) =>
        c.query(
          `SELECT i.id, i.servicio_id, i.asignacion_id, i.tipo, i.severidad,
                  i.descripcion, i.estado, i.reportada_por, i.ocurrido_en,
                  i.responsable_id, i.resuelta_en, s.codigo AS servicio_codigo
             FROM incidencias i
             LEFT JOIN servicios s ON s.id = i.servicio_id
            ORDER BY i.ocurrido_en DESC, i.id DESC`,
        ),
      );
      return r.rows;
    },
  );

  app.get(
    "/api/notificaciones",
    { preHandler: requiere("notificaciones.ver") },
    async (req) => {
      const r = await withContext(ctxDe(req.sesion!), (c) =>
        c.query(
          `SELECT id, tipo, referencia_tipo, referencia_id, datos, estado, creada_en, leida_en
             FROM notificaciones
            WHERE destinatario_usuario_id = $1
            ORDER BY creada_en DESC
            LIMIT 100`,
          [req.sesion!.usuarioId],
        ),
      );
      return r.rows;
    },
  );

  app.patch(
    "/api/notificaciones/:id/leida",
    { preHandler: requiere("notificaciones.ver"), schema: { params: uuidParam } },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const changed = await withContext(ctxDe(s), (c) =>
        c.query(
          `UPDATE notificaciones SET estado = 'leida', leida_en = now()
            WHERE id = $1 AND destinatario_usuario_id = $2 AND estado = 'no_leida'
            RETURNING id, estado, leida_en`,
          [id, s.usuarioId],
        ),
      );
      if (!changed.rows[0]) return reply.code(404).send({ error: "no_encontrado" });
      return changed.rows[0];
    },
  );

  app.get(
    "/api/portal/servicios/:id/pasajeros",
    { preHandler: requiere("pasajeros.gestionar"), schema: { params: uuidParam } },
    async (req, reply) => {
      const s = req.sesion!;
      const { id } = req.params as { id: string };
      const rows = await withContext(ctxDe(s), (c) =>
        c.query(
          `SELECT ps.id, ps.empleado_id, ps.estado, ps.creado_en, ps.revocado_en,
                  e.codigo_empleado, e.nombres, e.apellidos
             FROM pasajeros_servicio ps
             JOIN empleados e ON e.id = ps.empleado_id
            WHERE ps.servicio_id = $1
            ORDER BY e.apellidos, e.nombres`,
          [id],
        ),
      );
      return rows.rows;
    },
  );

  app.post(
    "/api/portal/servicios/:id/pasajeros",
    {
      preHandler: requiere("pasajeros.gestionar"),
      schema: {
        params: uuidParam,
        body: {
          type: "object", required: ["empleado_id"], additionalProperties: false,
          properties: { empleado_id: { type: "string", format: "uuid" } },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id: servicioId } = req.params as { id: string };
      const { empleado_id } = req.body as { empleado_id: string };
      try {
        const created = await withContext(ctxDe(s), async (c) => {
          const service = await c.query(
            `SELECT empresa_transportista_id, empresa_cliente_id, acuerdo_id, estado
               FROM servicios WHERE id = $1`,
            [servicioId],
          );
          if (!service.rows[0] || service.rows[0].empresa_cliente_id !== s.empresaId) {
            throw new ReglaError(404, "no_encontrado");
          }
          if (service.rows[0].estado === "cancelado") throw new ReglaError(422, "servicio_cancelado");
          const inserted = await c.query(
            `INSERT INTO pasajeros_servicio
               (empresa_transportista_id, empresa_cliente_id, servicio_id, acuerdo_id, empleado_id, creado_por)
             VALUES ($1,$2,$3,$4,$5,$6)
             RETURNING id, empleado_id, estado, creado_en`,
            [
              service.rows[0].empresa_transportista_id, service.rows[0].empresa_cliente_id,
              servicioId, service.rows[0].acuerdo_id, empleado_id, s.usuarioId,
            ],
          );
          await auditar(c, s, req.ip, "autorizar_pasajero", "pasajero_servicio", inserted.rows[0].id, {
            servicio_id: servicioId, empleado_id,
          });
          return inserted.rows[0];
        });
        return reply.code(201).send(created);
      } catch (e) {
        if (e instanceof ReglaError) return reply.code(e.status).send({ error: e.codigo });
        return mapear(reply, e);
      }
    },
  );

  app.patch(
    "/api/portal/servicios/:id/pasajeros/:pasajeroId/revocar",
    {
      preHandler: requiere("pasajeros.gestionar"),
      schema: {
        params: {
          type: "object", required: ["id","pasajeroId"], additionalProperties: false,
          properties: { id: { type: "string", format: "uuid" }, pasajeroId: { type: "string", format: "uuid" } },
        },
      },
    },
    async (req, reply) => {
      const s = req.sesion!;
      const { id, pasajeroId } = req.params as { id: string; pasajeroId: string };
      const result = await withContext(ctxDe(s), async (c) => {
        const updated = await c.query(
          `UPDATE pasajeros_servicio
              SET estado = 'revocado', revocado_por = $1, revocado_en = now()
            WHERE id = $2 AND servicio_id = $3 AND estado = 'autorizado'
            RETURNING id, estado, revocado_en`,
          [s.usuarioId, pasajeroId, id],
        );
        if (!updated.rows[0]) return null;
        await auditar(c, s, req.ip, "revocar_pasajero", "pasajero_servicio", pasajeroId, { servicio_id: id });
        return updated.rows[0];
      });
      if (!result) return reply.code(404).send({ error: "no_encontrado" });
      return result;
    },
  );
}
