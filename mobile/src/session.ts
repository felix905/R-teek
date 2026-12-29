import * as SecureStore from "expo-secure-store";
import type { SesionMovil } from "./api";

const SESSION_KEY = "transruta.session";
export const contextoKey = (session: Pick<SesionMovil, "usuario" | "empresa_id">) =>
  `${session.usuario.id}:${session.empresa_id ?? "plataforma"}`;
export const qrKey = (userId: string, companyId: string | null) =>
  `transruta.employee.qr.${userId}.${companyId ?? "plataforma"}`;
export const activeServiceKey = (session: Pick<SesionMovil, "usuario" | "empresa_id">) =>
  `transruta.active-service.${session.usuario.id}.${session.empresa_id ?? "plataforma"}`;
export const trackingKey = (session: Pick<SesionMovil, "usuario" | "empresa_id">) =>
  `transruta.tracking-inicio.${session.usuario.id}.${session.empresa_id ?? "plataforma"}`;
/** Tope de seguridad: el seguimiento GPS nunca corre más de 12 horas seguidas. */
export const TOPE_SEGUIMIENTO_MS = 12 * 60 * 60 * 1000;

export async function guardarSesion(session: SesionMovil): Promise<void> {
  await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
}

export async function cargarSesion(): Promise<SesionMovil | null> {
  const raw = await SecureStore.getItemAsync(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SesionMovil;
  } catch (error) {
    await SecureStore.deleteItemAsync(SESSION_KEY);
    throw new Error(`No se pudo leer la sesión segura: ${String(error)}`);
  }
}

export async function borrarSesion(): Promise<void> {
  await SecureStore.deleteItemAsync(SESSION_KEY);
}
