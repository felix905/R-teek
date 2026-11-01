import { withContext } from "../db.js";
import { mapear, auditar, uuidParam } from "./compartido.js";
import type { Herramientas } from "./compartido.js";

export async function registrarEstados(herramientas: Herramientas) {
  const { app, ctxDe, requiere, mapear, auditar, uuidParam } = herramientas;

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
