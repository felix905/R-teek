import assert from "node:assert/strict";
import test from "node:test";
import { ErrorApi } from "../../mobile/src/api.js";
import {
  crearSolicitud,
  sincronizarOperaciones,
  type OperacionPendiente,
} from "../../mobile/src/queueCore.js";

function operacion(key: string): OperacionPendiente {
  return {
    idempotency_key: key,
    owner_id: "driver-company-a",
    tipo: "ejecucion",
    payload: {
      servicio_id: "service-a",
      estado: "en_curso",
      ocurrido_en: "2026-11-01T10:00:00.000Z",
    },
    estado: "pendiente_confirmacion",
    error: null,
  };
}

test("la cola conserva operaciones sin conexión y no las confirma localmente", async () => {
  const pending = operacion("offline-operation");
  let confirmations = 0;
  let reviews = 0;

  await sincronizarOperaciones([pending], {
    enviar: async () => { throw new ErrorApi("Sin conexión", 0); },
    confirmar: async () => { confirmations++; },
    marcarRevision: async () => { reviews++; },
    bloquearPosteriores: async () => { reviews++; },
  });

  assert.equal(pending.estado, "pendiente_confirmacion");
  assert.equal(confirmations, 0);
  assert.equal(reviews, 0);
});

test("reintenta con la misma idempotency_key y resuelve pendiente_confirmacion tras confirmación", async () => {
  const pending = operacion("stable-idempotency-key");
  const queue = [pending];
  const attempts: string[] = [];
  const acceptedKeys = new Set<string>();
  let appliedEffects = 0;
  let networkLostAfterAcceptance = true;
  let confirmations = 0;

  const dependencies = {
    enviar: async (operation: OperacionPendiente) => {
      const request = crearSolicitud(operation);
      const key = request.cuerpo.idempotency_key as string;
      attempts.push(key);
      if (!acceptedKeys.has(key)) {
        acceptedKeys.add(key);
        appliedEffects++;
      }
      if (networkLostAfterAcceptance) {
        networkLostAfterAcceptance = false;
        throw new ErrorApi("Respuesta perdida tras aceptar", 0);
      }
    },
    confirmar: async (operation: OperacionPendiente) => {
      confirmations++;
      const index = queue.findIndex((item) => item.idempotency_key === operation.idempotency_key);
      if (index !== -1) queue.splice(index, 1);
    },
    marcarRevision: async () => assert.fail("No debe requerir revisión"),
    bloquearPosteriores: async () => assert.fail("No debe bloquear operaciones"),
  };

  await sincronizarOperaciones(queue, dependencies);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].estado, "pendiente_confirmacion");
  assert.equal(confirmations, 0);

  await sincronizarOperaciones(queue, dependencies);
  assert.deepEqual(attempts, ["stable-idempotency-key", "stable-idempotency-key"]);
  assert.equal(appliedEffects, 1);
  assert.equal(confirmations, 1);
  assert.equal(queue.length, 0);
});

test("una respuesta 4xx pasa a requiere_revision y detiene operaciones posteriores", async () => {
  const first = operacion("invalid-operation");
  const next = operacion("dependent-operation");
  const events: string[] = [];

  await sincronizarOperaciones([first, next], {
    enviar: async () => {
      events.push("send");
      throw new ErrorApi("Transición no válida", 422);
    },
    confirmar: async () => assert.fail("Una operación 4xx no se confirma"),
    marcarRevision: async (operation, reason) => {
      operation.estado = "requiere_revision";
      operation.error = reason;
      events.push("review");
    },
    bloquearPosteriores: async () => {
      next.estado = "requiere_revision";
      next.error = "bloqueada_por_operacion_anterior";
      events.push("block");
    },
  });

  assert.deepEqual(events, ["send", "review", "block"]);
  assert.equal(first.estado, "requiere_revision");
  assert.equal(next.estado, "requiere_revision");
});
