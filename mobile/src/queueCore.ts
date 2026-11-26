import { ErrorApi } from "./api";

export type TipoOperacion = "ejecucion" | "qr" | "posicion" | "incidencia";

export interface OperacionPendiente {
  idempotency_key: string;
  owner_id: string;
  tipo: TipoOperacion;
  payload: Record<string, unknown>;
  estado: "pendiente_confirmacion" | "requiere_revision";
  error: string | null;
}

export interface SolicitudOperacion {
  ruta: string;
  metodo: "POST";
  cuerpo: Record<string, unknown>;
}

export interface ValidacionQr {
  validacion_id: string;
  servicio_id: string;
  resultado: "confirmada" | "qr_invalido" | "qr_revocado" | "no_autorizado" | "secuencia_invalida";
  tipo: "abordaje" | "descenso";
  ocurrido_en: string;
  recibido_en: string;
}

export interface ResultadoQrConfirmado {
  idempotency_key: string;
  validacion: ValidacionQr;
}

export function crearSolicitud(
  operation: OperacionPendiente,
  qrToken?: string,
): SolicitudOperacion {
  const { servicio_id: serviceId, ...body } = operation.payload;
  const id = encodeURIComponent(String(serviceId));
  const idempotencyKey = operation.idempotency_key;

  switch (operation.tipo) {
    case "ejecucion":
      return {
        ruta: `/api/conductor/servicios/${id}/ejecucion`,
        metodo: "POST",
        cuerpo: { ...body, idempotency_key: idempotencyKey },
      };
    case "qr":
      if (!qrToken) throw new ErrorApi("No se encontró el QR seguro de esta operación", 400);
      return {
        ruta: `/api/conductor/servicios/${id}/validaciones-qr`,
        metodo: "POST",
        cuerpo: { ...body, token: qrToken, idempotency_key: idempotencyKey },
      };
    case "posicion":
      return {
        ruta: "/api/conductor/posiciones",
        metodo: "POST",
        cuerpo: { ...body, servicio_id: serviceId, idempotency_key: idempotencyKey },
      };
    case "incidencia":
      return {
        ruta: "/api/conductor/incidencias",
        metodo: "POST",
        cuerpo: { ...body, servicio_id: serviceId, idempotency_key: idempotencyKey },
      };
  }
}

export interface DependenciasSincronizacion {
  enviar: (operation: OperacionPendiente) => Promise<unknown>;
  confirmar: (operation: OperacionPendiente, respuesta: unknown) => Promise<void>;
  marcarRevision: (operation: OperacionPendiente, motivo: string) => Promise<void>;
  bloquearPosteriores: (operation: OperacionPendiente) => Promise<void>;
}

export async function sincronizarOperaciones(
  operations: OperacionPendiente[],
  dependencies: DependenciasSincronizacion,
): Promise<void> {
  for (const operation of operations) {
    if (operation.estado === "requiere_revision") continue;
    try {
      const respuesta = await dependencies.enviar(operation);
      await dependencies.confirmar(operation, respuesta);
    } catch (error) {
      if (error instanceof ErrorApi && [401, 403, 408, 429].includes(error.status)) throw error;
      if (error instanceof ErrorApi && error.status >= 400 && error.status < 500) {
        await dependencies.marcarRevision(operation, error.message);
        await dependencies.bloquearPosteriores(operation);
        return;
      }
      if (error instanceof ErrorApi && error.status === 0) return;
      throw error;
    }
  }
}
