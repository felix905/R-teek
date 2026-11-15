import { useCallback, useEffect, useState } from "react";
import { api, mensajeError, type SesionMovil } from "../api";
import { Body, Button, Feedback, Field, Loading, Page, Panel, Title } from "../ui";

interface Acuerdo {
  acuerdo_id: string;
  empresa_transportista_nombre: string;
}

interface Solicitud {
  id: string;
  fecha_servicio: string;
  hora_salida: string;
  origen_nombre: string;
  destino_nombre: string;
  estado: string;
  motivo_decision: string | null;
}

interface Servicio {
  id: string;
  codigo: string;
  fecha_servicio: string;
  hora_salida: string;
  estado: string;
  estado_ejecucion: string;
  origen_nombre: string;
  destino_nombre: string;
}

interface Seguimiento {
  ultima_posicion: {
    latitud: number;
    longitud: number;
    actualizada_en: string;
    recibido_en: string;
    antiguedad_segundos: number;
  } | null;
}

export function ClientScreen({ session, onLogout }: { session: SesionMovil; onLogout: () => void }) {
  const now = new Date();
  const today = `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const [acuerdos, setAcuerdos] = useState<Acuerdo[]>([]);
  const [solicitudes, setSolicitudes] = useState<Solicitud[]>([]);
  const [servicios, setServicios] = useState<Servicio[]>([]);
  const [seguimientos, setSeguimientos] = useState<Record<string, Seguimiento>>({});
  const [acuerdoId, setAcuerdoId] = useState("");
  const [fecha, setFecha] = useState(today);
  const [hora, setHora] = useState("08:00");
  const [origen, setOrigen] = useState("");
  const [destino, setDestino] = useState("");
  const [pasajeros, setPasajeros] = useState("1");
  const [mensaje, setMensaje] = useState("");
  const [esError, setEsError] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const [availableAgreements, serviceRequests, serviceList] = await Promise.all([
        api<Acuerdo[]>("/api/solicitudes-servicio/acuerdos", session.token),
        api<Solicitud[]>("/api/solicitudes-servicio", session.token),
        api<Servicio[]>("/api/servicios", session.token),
      ]);
      setAcuerdos(availableAgreements);
      setSolicitudes(serviceRequests);
      setServicios(serviceList);
      setAcuerdoId((current) => availableAgreements.some((agreement) => agreement.acuerdo_id === current) ? current : availableAgreements[0]?.acuerdo_id || "");
      setMensaje("");
    } catch (error) {
      setMensaje(mensajeError(error));
      setEsError(true);
    } finally {
      setCargando(false);
    }
  }, [session.token]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function solicitar() {
    if (enviando || cargando) return;
    try {
      if (!acuerdoId || !acuerdos.some((agreement) => agreement.acuerdo_id === acuerdoId)) {
        throw new Error("Selecciona un acuerdo vigente disponible.");
      }
      if (!origen.trim() || !destino.trim()) {
        throw new Error("Completa el origen y el destino.");
      }
      if (fecha.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
        throw new Error("La fecha debe tener exactamente el formato AAAA-MM-DD.");
      }
      if (hora.length !== 5 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(hora)) {
        throw new Error("La hora debe tener el formato HH:MM, entre 00:00 y 23:59.");
      }
      const [anio, mes, dia] = fecha.split("-").map(Number);
      const [horas, minutos] = hora.split(":").map(Number);
      const salida = new Date(`${fecha}T${hora}:00`);
      if (
        !Number.isFinite(salida.getTime()) ||
        salida.getFullYear() !== anio ||
        salida.getMonth() !== mes - 1 ||
        salida.getDate() !== dia ||
        salida.getHours() !== horas ||
        salida.getMinutes() !== minutos
      ) {
        throw new Error("La fecha u hora no existe en el calendario local.");
      }
      const cantidadPasajeros = Number(pasajeros);
      if (!pasajeros || /[^0-9]/.test(pasajeros) || !Number.isSafeInteger(cantidadPasajeros) || cantidadPasajeros <= 0) {
        throw new Error("La cantidad de pasajeros debe ser un entero positivo seguro, escrito solo con dígitos.");
      }
      setEnviando(true);
      await api("/api/solicitudes-servicio", session.token, {
        method: "POST",
        body: {
          acuerdo_id: acuerdoId,
          tipo: "no_planificado",
          fecha_servicio: fecha,
          hora_salida: salida.toISOString(),
          origen_nombre: origen.trim(),
          destino_nombre: destino.trim(),
          pasajeros_cantidad: cantidadPasajeros,
        },
      });
      setMensaje("Solicitud enviada al transportista.");
      setEsError(false);
      setOrigen("");
      setDestino("");
      await cargar();
    } catch (error) {
      setMensaje(mensajeError(error));
      setEsError(true);
    } finally {
      setEnviando(false);
    }
  }

  async function consultarSeguimiento(serviceId: string) {
    try {
      const result = await api<Seguimiento>(`/api/servicios/${serviceId}/seguimiento`, session.token);
      setSeguimientos((current) => ({ ...current, [serviceId]: result }));
      setMensaje("");
    } catch (error) {
      setMensaje(mensajeError(error));
      setEsError(true);
    }
  }

  return (
    <Page>
      <Panel>
        <Title>Portal de cliente</Title>
        <Body>{session.usuario.nombre}</Body>
        <Button title="Actualizar" onPress={() => void cargar()} secondary />
        <Button title="Cerrar sesión" onPress={onLogout} secondary />
        <Feedback text={mensaje} error={esError} />
      </Panel>
      <Panel>
        <Title>Solicitar traslado</Title>
        {acuerdos.length === 0 ? <Body>No hay acuerdos vigentes disponibles.</Body> : null}
        {acuerdos.map((agreement) => (
          <Button
            key={agreement.acuerdo_id}
            title={`${acuerdoId === agreement.acuerdo_id ? "✓ " : ""}${agreement.empresa_transportista_nombre}`}
            onPress={() => setAcuerdoId(agreement.acuerdo_id)}
            secondary={acuerdoId !== agreement.acuerdo_id}
          />
        ))}
        <Field label="Fecha (AAAA-MM-DD)" value={fecha} onChangeText={setFecha} />
        <Field label="Hora de salida (HH:MM)" value={hora} onChangeText={setHora} />
        <Field label="Origen" value={origen} onChangeText={setOrigen} />
        <Field label="Destino" value={destino} onChangeText={setDestino} />
        <Field label="Cantidad de pasajeros" keyboardType="numeric" value={pasajeros} onChangeText={setPasajeros} />
        <Button title={enviando ? "Enviando…" : "Enviar solicitud"} onPress={() => void solicitar()} disabled={enviando || cargando} />
      </Panel>
      <Panel>
        <Title>Servicios contratados</Title>
        {servicios.length === 0 && !cargando ? <Body>No hay servicios disponibles.</Body> : null}
        {servicios.map((service) => {
          const position = seguimientos[service.id]?.ultima_posicion;
          return (
            <Panel key={service.id}>
              <Body>{service.codigo} · {service.fecha_servicio} · {service.hora_salida}</Body>
              <Body>{service.origen_nombre} → {service.destino_nombre}</Body>
              <Body>Administrativo: {service.estado} · Ejecución: {service.estado_ejecucion}</Body>
              <Button title="Consultar última ubicación" onPress={() => void consultarSeguimiento(service.id)} secondary />
              {seguimientos[service.id] ? (
                <Body>
                  {position
                    ? `Última posición: ${position.latitud}, ${position.longitud} · actualizada hace ${position.antiguedad_segundos} s`
                    : "Aún no hay una posición compartida."}
                </Body>
              ) : null}
            </Panel>
          );
        })}
      </Panel>
      <Panel>
        <Title>Estado de solicitudes</Title>
        {cargando ? <Loading /> : null}
        {solicitudes.length === 0 && !cargando ? <Body>Aún no hay solicitudes.</Body> : null}
        {solicitudes.map((request) => (
          <Panel key={request.id}>
            <Body>{request.fecha_servicio} · {request.hora_salida}</Body>
            <Body>{request.origen_nombre} → {request.destino_nombre}</Body>
            <Body>Estado: {request.estado}{request.motivo_decision ? ` · ${request.motivo_decision}` : ""}</Body>
          </Panel>
        ))}
      </Panel>
    </Page>
  );
}
