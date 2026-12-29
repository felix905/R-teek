import { Alert, AppState } from "react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Location from "expo-location";
import * as SecureStore from "expo-secure-store";
import * as TaskManager from "expo-task-manager";
import { api, ErrorApi, mensajeError, type SesionMovil } from "../api";
import { LOCATION_TASK } from "../locationTask";
import { encolarEjecucion, encolarIncidencia, encolarQr, ejecucionPendiente, eliminarPendiente, guardarCache, leerCache, listarPendientes, resultadoQrKey, sincronizarPendientes, type OperacionPendiente, type ResultadoQrConfirmado } from "../queue";
import { activeServiceKey, contextoKey, trackingKey } from "../session";
import { Button, Body, Feedback, Field, Loading, Page, Panel, Title } from "../ui";

interface ServicioConductor {
  asignacion_id: string;
  asignacion_estado: string;
  id: string;
  codigo: string;
  fecha_servicio: string;
  hora_salida: string;
  estado_ejecucion: string;
  origen_nombre: string;
  destino_nombre: string;
  empresa_cliente_nombre: string;
  vehiculo_placa: string;
  paradas: { orden: number; nombre: string; direccion: string | null }[];
}

const transiciones: Record<string, string[]> = {
  pendiente: ["salida_registrada"],
  salida_registrada: ["en_curso", "interrumpido"],
  en_curso: ["llegada_registrada", "interrumpido"],
  llegada_registrada: ["completado", "interrumpido"],
};

const nombreEstado: Record<string, string> = {
  salida_registrada: "Registrar salida",
  en_curso: "Iniciar traslado",
  llegada_registrada: "Registrar llegada",
  completado: "Completar servicio",
  interrumpido: "Interrumpir servicio",
};
const tiposIncidencia = ["retraso", "accidente", "problema_pasajero", "cambio_ruta", "fallo_operativo", "observacion"];
const mensajesResultadoQr: Record<ResultadoQrConfirmado["validacion"]["resultado"], string> = {
  confirmada: "Validación confirmada por el servidor.",
  qr_invalido: "QR inválido. Validación rechazada.",
  qr_revocado: "QR revocado. Validación rechazada.",
  no_autorizado: "Pasajero no autorizado. Validación rechazada.",
  secuencia_invalida: "Secuencia de abordaje/descenso inválida. Validación rechazada.",
};

export function DriverScreen({ session, onLogout }: { session: SesionMovil; onLogout: () => void }) {
  const [servicios, setServicios] = useState<ServicioConductor[]>([]);
  const [pendientes, setPendientes] = useState(0);
  const [operaciones, setOperaciones] = useState<OperacionPendiente[]>([]);
  const [resultadoQr, setResultadoQr] = useState<ResultadoQrConfirmado | null>(null);
  const [seleccion, setSeleccion] = useState<ServicioConductor | null>(null);
  const [escaneando, setEscaneando] = useState(false);
  const [tipoQr, setTipoQr] = useState<"abordaje" | "descenso">("abordaje");
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const qrReadInProgress = useRef(false);
  const executionInProgress = useRef(false);
  const [tipoIncidencia, setTipoIncidencia] = useState("observacion");
  const [descripcion, setDescripcion] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [esError, setEsError] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [guardandoEjecucion, setGuardandoEjecucion] = useState(false);

  const ownerId = contextoKey(session);
  const cacheKey = `conductor.servicios.${ownerId}`;

  const actualizarPendientes = useCallback(async () => {
    const list = await listarPendientes(ownerId);
    setPendientes(list.length);
    setOperaciones(list);
    setResultadoQr(await leerCache<ResultadoQrConfirmado>(resultadoQrKey(ownerId)));
    return list;
  }, [ownerId]);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      await sincronizarPendientes(session.token, ownerId);
      const rows = await api<ServicioConductor[]>("/api/conductor/servicios", session.token);
      setServicios(rows);
      await guardarCache(cacheKey, rows);
      const queued = await actualizarPendientes();
      if (queued.some((item) => item.estado === "requiere_revision")) {
        setMensaje("Hay operaciones que requieren revisión y no se reenviarán automáticamente.");
        setEsError(true);
      } else if (queued.length > 0) {
        setMensaje(`${queued.length} operación(es) pendientes de confirmación.`);
        setEsError(false);
      } else {
        setMensaje("");
        setEsError(false);
      }
    } catch (error) {
      if (error instanceof ErrorApi && error.status === 0) {
        const cached = await leerCache<ServicioConductor[]>(cacheKey);
        if (cached) setServicios(cached);
        setMensaje(cached
          ? "Sin conexión: se muestran los últimos servicios guardados; las operaciones quedan pendientes de confirmación."
          : "Sin conexión y sin servicios guardados en este dispositivo.");
        setEsError(false);
      } else {
        setMensaje(mensajeError(error));
        setEsError(true);
      }
      await actualizarPendientes();
    } finally {
      setCargando(false);
    }
  }, [session.token, ownerId, cacheKey, actualizarPendientes]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    const timer = setInterval(() => {
      void cargar();
    }, 45000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void cargar();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [cargar]);

  async function ejecutar(estado: string) {
    if (!seleccion || executionInProgress.current) return;
    executionInProgress.current = true;
    setGuardandoEjecucion(true);
    try {
      if (await ejecucionPendiente(ownerId, seleccion.id)) {
        throw new Error("Ya hay un cambio de estado pendiente para este servicio.");
      }
      await encolarEjecucion(ownerId, seleccion.id, estado);
      await actualizarPendientes();
      try {
        await sincronizarPendientes(session.token, ownerId);
        const remaining = await actualizarPendientes();
        if (remaining.some((item) => item.estado === "requiere_revision")) {
          setMensaje("La operación requiere revisión; no se reintentará automáticamente.");
          setEsError(true);
        } else if (remaining.length > 0) {
          setMensaje("Estado pendiente de confirmación.");
          setEsError(false);
        } else {
          setMensaje("Estado confirmado por el servidor.");
          setEsError(false);
        }
      } catch (error) {
        if (error instanceof ErrorApi && error.status === 0) {
          setMensaje("Pendiente de confirmación: se sincronizará al recuperar la conexión.");
          setEsError(false);
        } else {
          throw error;
        }
      }
      setSeleccion(null);
      await cargar();
      if (["completado", "interrumpido"].includes(estado)) {
        const activeService = await SecureStore.getItemAsync(activeServiceKey(session));
        if (activeService === seleccion.id) await detenerUbicacion();
      }
    } catch (error) {
      setMensaje(mensajeError(error));
      setEsError(true);
    } finally {
      executionInProgress.current = false;
      setGuardandoEjecucion(false);
    }
  }

  async function responder(assignmentId: string, aceptar: boolean) {
    try {
      await api(`/api/asignaciones/${assignmentId}/responder`, session.token, {
        method: "PATCH",
        body: { aceptar, ...(aceptar ? {} : { motivo: "No disponible desde la aplicación" }) },
      });
      setMensaje(aceptar ? "Asignación aceptada." : "Asignación rechazada.");
      setEsError(false);
      await cargar();
    } catch (error) {
      setMensaje(mensajeError(error));
      setEsError(true);
    }
  }

  async function validarQr(data: string) {
    if (!seleccion) return;
    setEscaneando(false);
    try {
      const id = await encolarQr(ownerId, seleccion.id, data, tipoQr);
      await actualizarPendientes();
      await sincronizarPendientes(session.token, ownerId);
      const remaining = await actualizarPendientes();
      const resultado = await leerCache<ResultadoQrConfirmado>(resultadoQrKey(ownerId));
      if (resultado?.idempotency_key === id) {
        setMensaje(mensajesResultadoQr[resultado.validacion.resultado]);
        setEsError(resultado.validacion.resultado !== "confirmada");
      } else if (remaining.find((item) => item.idempotency_key === id)?.estado === "requiere_revision") {
        setMensaje("La validación requiere revisión. No se autoriza el abordaje hasta confirmar con el servidor.");
        setEsError(true);
      } else {
        setMensaje("Validación pendiente de confirmación del servidor. No se autoriza el abordaje.");
        setEsError(false);
      }
    } catch (error) {
      if (error instanceof ErrorApi && error.status === 0) {
        setMensaje("QR pendiente de confirmación. El resultado se mostrará al sincronizar con el servidor.");
        setEsError(false);
      } else {
        setMensaje(mensajeError(error));
        setEsError(true);
      }
    }
  }

  async function compartirUbicacion(service: ServicioConductor) {
    try {
      if (!["salida_registrada", "en_curso", "llegada_registrada"].includes(service.estado_ejecucion)) {
        throw new Error("La ubicación solo se comparte durante la ejecución de un servicio.");
      }
      const foreground = await Location.requestForegroundPermissionsAsync();
      if (foreground.status !== "granted") throw new Error("Se requiere permiso de ubicación en primer plano.");
      const background = await Location.requestBackgroundPermissionsAsync();
      if (background.status !== "granted") throw new Error("Se requiere permiso de ubicación en segundo plano.");
      await SecureStore.setItemAsync(activeServiceKey(session), service.id);
      if (!(await SecureStore.getItemAsync(trackingKey(session)))) {
        await SecureStore.setItemAsync(trackingKey(session), new Date().toISOString());
      }
      const running = await TaskManager.isTaskRegisteredAsync(LOCATION_TASK);
      if (!running || !(await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK))) {
        await Location.startLocationUpdatesAsync(LOCATION_TASK, {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 30000,
          distanceInterval: 50,
          foregroundService: {
            notificationTitle: "Transruta: ubicación del servicio",
            notificationBody: "La ubicación se comparte mientras el servicio está activo.",
          },
        });
      }
      setMensaje("Seguimiento activado para este servicio. La última posición se sincroniza cuando hay red.");
      setEsError(false);
    } catch (error) {
      setMensaje(mensajeError(error));
      setEsError(true);
    }
  }

  async function detenerUbicacion() {
    try {
      if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
        await Location.stopLocationUpdatesAsync(LOCATION_TASK);
      }
      await SecureStore.deleteItemAsync(activeServiceKey(session));
      await SecureStore.deleteItemAsync(trackingKey(session));
      setMensaje("Seguimiento de ubicación detenido.");
      setEsError(false);
    } catch (error) {
      setMensaje(mensajeError(error));
      setEsError(true);
    }
  }

  async function salir() {
    await detenerUbicacion();
    onLogout();
  }

  function descartarOperacion(operation: OperacionPendiente) {
    Alert.alert(
      "Eliminar operación local",
      "Esta acción solo elimina la operación guardada en este teléfono. Si no fue confirmada por el servidor, no quedará registrada.",
      [
        { text: "Conservar", style: "cancel" },
        {
          text: "Eliminar",
          style: "destructive",
          onPress: () => {
            void eliminarPendiente(ownerId, operation.idempotency_key).then(actualizarPendientes).catch((error: unknown) => {
              setMensaje(mensajeError(error));
              setEsError(true);
            });
          },
        },
      ],
    );
  }

  async function reportarIncidencia() {
    if (!seleccion || !descripcion.trim()) return;
    try {
      await encolarIncidencia(ownerId, seleccion.id, tipoIncidencia, "media", descripcion.trim());
      setDescripcion("");
      await sincronizarPendientes(session.token, ownerId);
      const remaining = await actualizarPendientes();
      setMensaje(remaining.length > 0
        ? "Incidencia pendiente de confirmación o revisión."
        : "Incidencia confirmada por el servidor.");
      setEsError(remaining.some((item) => item.estado === "requiere_revision"));
    } catch (error) {
      if (error instanceof ErrorApi && error.status === 0) {
        setMensaje("Incidencia pendiente de confirmación.");
        setEsError(false);
        await actualizarPendientes();
      } else {
        setMensaje(mensajeError(error));
        setEsError(true);
      }
    }
  }

  if (cargando && servicios.length === 0) return <Page><Loading /></Page>;

  if (escaneando) {
    return (
      <Page>
        <Panel>
          <Title>Validar pasajero</Title>
          <Body>El QR se valida con el servidor. Sin conexión queda pendiente y no se autoriza el abordaje hasta su confirmación.</Body>
          <Button title={`Cambiar a ${tipoQr === "abordaje" ? "descenso" : "abordaje"}`} onPress={() => setTipoQr(tipoQr === "abordaje" ? "descenso" : "abordaje")} secondary />
          {cameraPermission?.granted ? (
            <CameraView
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={({ data }) => {
                if (qrReadInProgress.current) return;
                qrReadInProgress.current = true;
                void validarQr(data).finally(() => {
                  qrReadInProgress.current = false;
                });
              }}
              style={{ height: 360, borderRadius: 12 }}
            />
          ) : (
            <Button title="Permitir cámara" onPress={() => void requestCameraPermission()} />
          )}
          <Button title="Cancelar" onPress={() => setEscaneando(false)} secondary />
        </Panel>
      </Page>
    );
  }

  return (
    <Page>
      <Panel>
        <Title>Conductor</Title>
        <Body>{session.usuario.nombre}</Body>
        <Button title={`Sincronizar (${pendientes} pendientes)`} onPress={() => void cargar()} secondary />
        {operaciones.map((operation) => operation.estado === "requiere_revision" ? (
          <Panel key={operation.idempotency_key}>
            <Body>{operation.tipo}: {operation.error ?? "requiere revisión"}</Body>
            <Button title="Eliminar operación local" onPress={() => descartarOperacion(operation)} secondary />
          </Panel>
        ) : null)}
        <Button title="Detener seguimiento GPS" onPress={() => void detenerUbicacion()} secondary />
        <Button title="Cerrar sesión" onPress={() => void salir()} secondary />
        <Feedback text={mensaje} error={esError} />
      </Panel>
      {resultadoQr ? (
        <Panel>
          <Title>Última validación QR recibida</Title>
          <Body>Servicio: {servicios.find((service) => service.id === resultadoQr.validacion.servicio_id)?.codigo ?? resultadoQr.validacion.servicio_id}</Body>
          <Body>{resultadoQr.validacion.tipo} · {resultadoQr.validacion.ocurrido_en}</Body>
          <Body>Validación: {resultadoQr.validacion.validacion_id}</Body>
          <Feedback text={mensajesResultadoQr[resultadoQr.validacion.resultado]} error={resultadoQr.validacion.resultado !== "confirmada"} />
        </Panel>
      ) : null}
      {servicios.length === 0 ? <Panel><Body>No tienes servicios asignados disponibles.</Body></Panel> : null}
      {servicios.map((service) => (
        <Panel key={service.asignacion_id}>
          <Title>{service.codigo}</Title>
          <Body>{service.empresa_cliente_nombre} · {service.fecha_servicio} · {service.hora_salida}</Body>
          <Body>{service.origen_nombre} → {service.destino_nombre}</Body>
          <Body>Vehículo: {service.vehiculo_placa} · Ejecución: {service.estado_ejecucion}</Body>
          {service.paradas?.map((stop) => <Body key={`${service.id}-${stop.orden}`}>{stop.orden}. {stop.nombre}{stop.direccion ? ` — ${stop.direccion}` : ""}</Body>)}
          {service.asignacion_estado === "pendiente" ? (
            <>
              <Button title="Aceptar asignación" onPress={() => void responder(service.asignacion_id, true)} />
              <Button title="Rechazar asignación" onPress={() => void responder(service.asignacion_id, false)} secondary />
            </>
          ) : null}
          <Button title="Abrir operación" onPress={() => setSeleccion(service)} />
        </Panel>
      ))}
      {seleccion ? (
        <Panel>
          <Title>Operación · {seleccion.codigo}</Title>
          {transiciones[seleccion.estado_ejecucion]?.map((estado) => (
            <Button
              key={estado}
              title={nombreEstado[estado] ?? estado}
              onPress={() => void ejecutar(estado)}
              disabled={guardandoEjecucion}
            />
          ))}
          <Button
            title="Escanear QR de abordaje/descenso"
            onPress={() => {
              qrReadInProgress.current = false;
              setEscaneando(true);
            }}
            disabled={!["salida_registrada", "en_curso"].includes(seleccion.estado_ejecucion)}
          />
          <Button
            title="Compartir ubicación"
            onPress={() => void compartirUbicacion(seleccion)}
            disabled={!["salida_registrada", "en_curso", "llegada_registrada"].includes(seleccion.estado_ejecucion)}
            secondary
          />
          <Button
            title={`Tipo de incidencia: ${tipoIncidencia}`}
            onPress={() => setTipoIncidencia(tiposIncidencia[(tiposIncidencia.indexOf(tipoIncidencia) + 1) % tiposIncidencia.length])}
            secondary
          />
          <Field label="Descripción de la incidencia" value={descripcion} onChangeText={setDescripcion} multiline />
          <Button title="Reportar incidencia" onPress={() => void reportarIncidencia()} disabled={!descripcion.trim()} />
          <Button title="Cerrar operación" onPress={() => setSeleccion(null)} secondary />
        </Panel>
      ) : null}
    </Page>
  );
}
