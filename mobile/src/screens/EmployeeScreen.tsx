import { useCallback, useEffect, useState } from "react";
import * as SecureStore from "expo-secure-store";
import QRCode from "react-native-qrcode-svg";
import { api, mensajeError, type SesionMovil } from "../api";
import { qrKey } from "../session";
import { Body, Button, Feedback, Loading, Page, Panel, Title } from "../ui";

interface ServicioEmpleado {
  servicio_id: string;
  codigo: string;
  fecha_servicio: string;
  hora_salida: string;
  origen_nombre: string;
  destino_nombre: string;
}

export function EmployeeScreen({ session, onLogout }: { session: SesionMovil; onLogout: () => void }) {
  const [servicios, setServicios] = useState<ServicioEmpleado[]>([]);
  const [qr, setQr] = useState("");
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(true);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError("");
    try {
      const token = await SecureStore.getItemAsync(qrKey(session.usuario.id, session.empresa_id));
      setQr(token ?? "");
    } catch (reason) {
      setError(mensajeError(reason));
    }
    try {
      const rows = await api<ServicioEmpleado[]>("/api/empleado/servicios", session.token);
      setServicios(rows);
    } catch (reason) {
      setError((current) => [current, mensajeError(reason)].filter(Boolean).join("\n"));
    } finally {
      setCargando(false);
    }
  }, [session.token, session.usuario.id, session.empresa_id]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function renovarQr() {
    try {
      const response = await api<{ qr_token: string }>("/api/empleado/qr/renovar", session.token, { method: "POST" });
      await SecureStore.setItemAsync(qrKey(session.usuario.id, session.empresa_id), response.qr_token);
      setQr(response.qr_token);
      setError("");
    } catch (reason) {
      setError(mensajeError(reason));
    }
  }

  return (
    <Page>
      <Panel>
        <Title>Mis traslados</Title>
        <Body>{session.usuario.nombre}</Body>
        <Button title="Actualizar servicios" onPress={() => void cargar()} secondary />
        <Button title="Cerrar sesión" onPress={onLogout} secondary />
        <Feedback text={error} error />
      </Panel>
      <Panel>
        <Title>Credencial QR</Title>
        <Body>El token queda guardado en el almacén seguro del teléfono y solo se muestra aquí.</Body>
        {qr ? <QRCode value={qr} size={210} /> : <Body>No hay una credencial QR guardada en este dispositivo.</Body>}
        <Button title={qr ? "Renovar credencial" : "Obtener credencial"} onPress={() => void renovarQr()} />
      </Panel>
      {cargando ? <Loading /> : null}
      {servicios.length === 0 && !cargando ? <Panel><Body>No tienes próximos traslados autorizados.</Body></Panel> : null}
      {servicios.map((service) => (
        <Panel key={service.servicio_id}>
          <Title>{service.codigo}</Title>
          <Body>{service.fecha_servicio} · {service.hora_salida}</Body>
          <Body>{service.origen_nombre} → {service.destino_nombre}</Body>
        </Panel>
      ))}
    </Page>
  );
}
