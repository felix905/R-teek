import { useState } from "react";
import * as SecureStore from "expo-secure-store";
import { api, mensajeError, type SesionMovil } from "../api";
import { guardarSesion, qrKey } from "../session";
import { Button, Feedback, Field, Page, Panel, Title, Body } from "../ui";

interface LoginResponse extends SesionMovil {
  qr_token?: string | null;
}

export function LoginScreen({ onAuthenticated }: { onAuthenticated: (session: SesionMovil) => void }) {
  const [modoCanje, setModoCanje] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [codigo, setCodigo] = useState("");
  const [nombre, setNombre] = useState("");
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(false);

  async function completar(respuesta: LoginResponse) {
    const session = {
      token: respuesta.token,
      usuario: respuesta.usuario,
      empresa_id: respuesta.empresa_id,
      roles: respuesta.roles,
      permisos: respuesta.permisos,
    };
    await guardarSesion(session);
    if (respuesta.qr_token) {
      await SecureStore.setItemAsync(qrKey(respuesta.usuario.id, respuesta.empresa_id), respuesta.qr_token);
    }
    onAuthenticated(session);
  }

  async function ingresar() {
    setCargando(true);
    setError("");
    try {
      if (modoCanje) {
        const respuesta = await api<LoginResponse>("/api/invitaciones/canjear", undefined, {
          method: "POST",
          body: { codigo: codigo.trim(), nombre: nombre.trim(), password },
        });
        await completar(respuesta);
      } else {
        const respuesta = await api<LoginResponse>("/api/auth/login", undefined, {
          method: "POST",
          body: { email: email.trim(), password },
        });
        await completar(respuesta);
      }
    } catch (reason) {
      setError(mensajeError(reason));
    } finally {
      setCargando(false);
    }
  }

  return (
    <Page>
      <Panel>
        <Title>Transruta</Title>
        <Body>Accede con la cuenta y el rol habilitados por tu empresa.</Body>
        {modoCanje ? (
          <>
            <Field label="Código de invitación" value={codigo} onChangeText={setCodigo} />
            <Field label="Nombre" value={nombre} onChangeText={setNombre} />
          </>
        ) : (
          <Field label="Correo" keyboardType="email-address" value={email} onChangeText={setEmail} />
        )}
        <Field label="Contraseña" secureTextEntry value={password} onChangeText={setPassword} />
        <Feedback text={error} error />
        <Button
          title={cargando ? "Procesando…" : modoCanje ? "Canjear invitación" : "Iniciar sesión"}
          onPress={() => void ingresar()}
          disabled={cargando || !password || (modoCanje ? !codigo || !nombre : !email)}
        />
        <Button
          title={modoCanje ? "Ya tengo una cuenta" : "Canjear invitación"}
          onPress={() => {
            setModoCanje(!modoCanje);
            setError("");
          }}
          secondary
        />
      </Panel>
    </Page>
  );
}
