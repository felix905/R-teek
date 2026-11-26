import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import { api } from "./api";
import {
  crearSolicitud,
  sincronizarOperaciones,
  type OperacionPendiente,
  type TipoOperacion,
  type ValidacionQr,
} from "./queueCore";
export type { OperacionPendiente, TipoOperacion, ResultadoQrConfirmado } from "./queueCore";

const db = SQLite.openDatabaseAsync("transruta.db");
const secureQrKey = (id: string) => `transruta.pending-qr.${id}`;
export const resultadoQrKey = (ownerId: string) => `conductor.validacion-qr.${ownerId}`;
const ownersSyncing = new Set<string>();

async function inicializar(): Promise<SQLite.SQLiteDatabase> {
  const database = await db;
  await database.execAsync(`
    CREATE TABLE IF NOT EXISTS operaciones_pendientes (
      idempotency_key TEXT PRIMARY KEY NOT NULL,
      owner_id TEXT NOT NULL,
      tipo TEXT NOT NULL,
      payload TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'pendiente_confirmacion',
      error TEXT,
      creada_en TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS datos_cache (
      clave TEXT PRIMARY KEY NOT NULL,
      contenido TEXT NOT NULL,
      actualizado_en TEXT NOT NULL
    );
  `);
  return database;
}

function nuevaClave(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
}

async function agregar(
  ownerId: string,
  tipo: TipoOperacion,
  payload: Record<string, unknown>,
  qrToken?: string,
): Promise<string> {
  const id = nuevaClave();
  if (qrToken) await SecureStore.setItemAsync(secureQrKey(id), qrToken);
  try {
    const database = await inicializar();
    await database.runAsync(
      `INSERT INTO operaciones_pendientes (idempotency_key, owner_id, tipo, payload, creada_en)
       VALUES (?, ?, ?, ?, ?)`,
      id,
      ownerId,
      tipo,
      JSON.stringify(payload),
      new Date().toISOString(),
    );
  } catch (error) {
    if (qrToken) await SecureStore.deleteItemAsync(secureQrKey(id));
    throw error;
  }
  return id;
}

export async function encolarEjecucion(
  ownerId: string,
  servicioId: string,
  estado: string,
  ocurridoEn = new Date().toISOString(),
): Promise<void> {
  await agregar(ownerId, "ejecucion", { servicio_id: servicioId, estado, ocurrido_en: ocurridoEn });
}

export async function encolarQr(
  ownerId: string,
  servicioId: string,
  qrToken: string,
  tipo: "abordaje" | "descenso",
  ocurridoEn = new Date().toISOString(),
): Promise<string> {
  return agregar(
    ownerId,
    "qr",
    { servicio_id: servicioId, tipo, ocurrido_en: ocurridoEn, dispositivo_id: "transruta-mobile" },
    qrToken,
  );
}

export async function encolarPosicion(
  ownerId: string,
  servicioId: string,
  latitud: number,
  longitud: number,
  precisionMetros?: number,
  ocurridoEn = new Date().toISOString(),
): Promise<void> {
  await agregar(ownerId, "posicion", {
    servicio_id: servicioId,
    latitud,
    longitud,
    precision_metros: precisionMetros,
    ocurrido_en: ocurridoEn,
    dispositivo_id: "transruta-mobile",
  });
}

export async function encolarIncidencia(
  ownerId: string,
  servicioId: string,
  tipo: string,
  severidad: string,
  descripcion: string,
  ocurridoEn = new Date().toISOString(),
): Promise<void> {
  await agregar(ownerId, "incidencia", {
    servicio_id: servicioId,
    tipo,
    severidad,
    descripcion,
    ocurrido_en: ocurridoEn,
  });
}

export async function listarPendientes(ownerId: string): Promise<OperacionPendiente[]> {
  const database = await inicializar();
  const rows = await database.getAllAsync<Omit<OperacionPendiente, "payload"> & { payload: string }>(
    `SELECT idempotency_key, owner_id, tipo, payload, estado, error
       FROM operaciones_pendientes WHERE owner_id = ? ORDER BY creada_en`,
    ownerId,
  );
  return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as Record<string, unknown> }));
}

export async function ejecucionPendiente(ownerId: string, servicioId: string): Promise<boolean> {
  const operations = await listarPendientes(ownerId);
  return operations.some(
    (operation) => operation.tipo === "ejecucion" && operation.payload.servicio_id === servicioId,
  );
}

export async function eliminarPendiente(ownerId: string, id: string): Promise<void> {
  const database = await inicializar();
  const row = await database.getFirstAsync<{ tipo: TipoOperacion }>(
    "SELECT tipo FROM operaciones_pendientes WHERE owner_id = ? AND idempotency_key = ?",
    ownerId,
    id,
  );
  await database.runAsync(
    "DELETE FROM operaciones_pendientes WHERE owner_id = ? AND idempotency_key = ?",
    ownerId,
    id,
  );
  if (row?.tipo === "qr") await SecureStore.deleteItemAsync(secureQrKey(id));
}

export async function guardarCache<T>(key: string, value: T): Promise<void> {
  const database = await inicializar();
  await database.runAsync(
    `INSERT INTO datos_cache (clave, contenido, actualizado_en) VALUES (?, ?, ?)
     ON CONFLICT(clave) DO UPDATE SET contenido = excluded.contenido, actualizado_en = excluded.actualizado_en`,
    key,
    JSON.stringify(value),
    new Date().toISOString(),
  );
}

export async function leerCache<T>(key: string): Promise<T | null> {
  const database = await inicializar();
  const row = await database.getFirstAsync<{ contenido: string }>(
    "SELECT contenido FROM datos_cache WHERE clave = ?",
    key,
  );
  return row ? JSON.parse(row.contenido) as T : null;
}

async function enviar(token: string, operation: OperacionPendiente): Promise<unknown> {
  const qrToken = operation.tipo === "qr"
    ? await SecureStore.getItemAsync(secureQrKey(operation.idempotency_key))
    : undefined;
  const request = crearSolicitud(operation, qrToken ?? undefined);
  const respuesta = await api<unknown>(request.ruta, token, { method: request.metodo, body: request.cuerpo });
  if (operation.tipo === "qr") {
    const validacion = respuesta as ValidacionQr | null | undefined;
    if (
      !validacion ||
      typeof validacion.validacion_id !== "string" ||
      validacion.servicio_id !== operation.payload.servicio_id ||
      validacion.tipo !== operation.payload.tipo ||
      !["confirmada", "qr_invalido", "qr_revocado", "no_autorizado", "secuencia_invalida"].includes(validacion.resultado)
    ) {
      throw new Error("Respuesta QR no válida: no se autoriza el abordaje y la operación queda pendiente.");
    }
  }
  return respuesta;
}

export async function sincronizarPendientes(token: string, ownerId: string): Promise<void> {
  if (ownersSyncing.has(ownerId)) return;
  ownersSyncing.add(ownerId);
  try {
    const database = await inicializar();
    const pendientes = await listarPendientes(ownerId);
    await sincronizarOperaciones(pendientes, {
      enviar: (operation) => enviar(token, operation),
      confirmar: async (operation, respuesta) => {
        if (operation.tipo === "qr") {
          await guardarCache(resultadoQrKey(ownerId), {
            idempotency_key: operation.idempotency_key,
            validacion: respuesta,
          });
        }
        await database.runAsync(
          "DELETE FROM operaciones_pendientes WHERE idempotency_key = ?",
          operation.idempotency_key,
        );
        if (operation.tipo === "qr") {
          await SecureStore.deleteItemAsync(secureQrKey(operation.idempotency_key));
        }
      },
      marcarRevision: async (operation, motivo) => {
        await database.runAsync(
          "UPDATE operaciones_pendientes SET estado = 'requiere_revision', error = ? WHERE idempotency_key = ?",
          motivo,
          operation.idempotency_key,
        );
      },
      bloquearPosteriores: async (operation) => {
        await database.runAsync(
          `UPDATE operaciones_pendientes
              SET estado = 'requiere_revision', error = 'bloqueada_por_operacion_anterior'
            WHERE owner_id = ? AND estado = 'pendiente_confirmacion'
              AND creada_en > (
                SELECT creada_en FROM operaciones_pendientes WHERE idempotency_key = ?
              )`,
          ownerId,
          operation.idempotency_key,
        );
      },
    });
  } finally {
    ownersSyncing.delete(ownerId);
  }
}
