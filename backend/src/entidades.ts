import { registrarAcuerdos } from "./entidades/acuerdos.js";
import { registrarClientes } from "./entidades/clientes.js";
import { registrarUsuarios } from "./entidades/usuarios.js";
import { registrarEmpleados } from "./entidades/empleados.js";
import { registrarVehiculos } from "./entidades/vehiculos.js";
import { registrarConductores } from "./entidades/conductores.js";
import { registrarRutas } from "./entidades/rutas.js";
import { registrarHorarios } from "./entidades/horarios.js";
import { registrarServicios } from "./entidades/servicios.js";
import { registrarAsignaciones } from "./entidades/asignaciones.js";
import { registrarEstados } from "./entidades/estados.js";
import { registrarSolicitudes } from "./entidades/solicitudes.js";
import { registrarOperacionConductor } from "./entidades/operacion.js";
import { registrarReportes } from "./reportes.js";
import { registrarInvitaciones } from "./entidades/invitaciones.js";
import { crearHerramientas, type Autenticar, type ContextoEmpresa } from "./entidades/compartido.js";
import type { FastifyInstance } from "fastify";

export async function registrarEntidades(
  app: FastifyInstance,
  autenticar: Autenticar,
  ctxDe: ContextoEmpresa,
) {
  const herramientas = crearHerramientas(app, autenticar, ctxDe);
  await registrarAcuerdos(herramientas);
  await registrarClientes(herramientas);
  await registrarUsuarios(herramientas);
  await registrarEmpleados(herramientas);
  await registrarVehiculos(herramientas);
  await registrarConductores(herramientas);
  await registrarRutas(herramientas);
  await registrarHorarios(herramientas);
  await registrarServicios(herramientas);
  await registrarAsignaciones(herramientas);
  await registrarEstados(herramientas);
  await registrarSolicitudes(herramientas);
  await registrarOperacionConductor(herramientas);
  await registrarInvitaciones(herramientas);
  await registrarReportes(herramientas);
}
