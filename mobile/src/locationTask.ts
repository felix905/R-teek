import * as Location from "expo-location";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";
import { encolarPosicion, sincronizarPendientes } from "./queue";
import { TOPE_SEGUIMIENTO_MS, activeServiceKey, cargarSesion, contextoKey, trackingKey } from "./session";

export const LOCATION_TASK = "transruta-driver-location";

TaskManager.defineTask(LOCATION_TASK, async ({ data, error }) => {
  if (error) {
    console.error("Falló la tarea de ubicación de Transruta", error);
    return;
  }
  const locations = (data as { locations?: Location.LocationObject[] } | undefined)?.locations ?? [];
  const session = await cargarSesion();
  if (!session) return;
  const ownerId = contextoKey(session);
  const serviceId = await SecureStore.getItemAsync(activeServiceKey(session));
  if (!serviceId) return;
  const inicio = await SecureStore.getItemAsync(trackingKey(session));
  if (!inicio) return;
  if (Date.now() - new Date(inicio).getTime() > TOPE_SEGUIMIENTO_MS) {
    // Tope de 12 h alcanzado: se corta el seguimiento para no dejar el GPS activo de forma indefinida.
    try {
      if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
        await Location.stopLocationUpdatesAsync(LOCATION_TASK);
      }
    } finally {
      await SecureStore.deleteItemAsync(trackingKey(session));
    }
    return;
  }
  for (const location of locations) {
    await encolarPosicion(
      ownerId,
      serviceId,
      location.coords.latitude,
      location.coords.longitude,
      location.coords.accuracy ?? undefined,
      new Date(location.timestamp).toISOString(),
    );
  }
  await sincronizarPendientes(session.token, ownerId);
});
