import { useEffect, useState } from "react";
import { api, ErrorApi, mensajeError, type SesionMovil } from "../src/api";
import { ClientScreen } from "../src/screens/ClientScreen";
import { DriverScreen } from "../src/screens/DriverScreen";
import { EmployeeScreen } from "../src/screens/EmployeeScreen";
import { InviteRedeemPanel } from "../src/screens/InviteRedeemPanel";
import { LoginScreen } from "../src/screens/LoginScreen";
import { borrarSesion, cargarSesion, guardarSesion } from "../src/session";
import { Button, Body, Feedback, Page, Panel, Title } from "../src/ui";

type Perfil = "conductor" | "empleado" | "cliente";

function perfiles(session: SesionMovil): Perfil[] {
  const result: Perfil[] = [];
  if (session.roles.includes("conductor")) result.push("conductor");
  if (session.roles.includes("empleado_pasajero")) result.push("empleado");
  if (session.roles.includes("supervisor_empresa_cliente")) result.push("cliente");
  return result;
}

export default function Inicio() {
  const [session, setSession] = useState<SesionMovil | null>(null);
  const [activeProfile, setActiveProfile] = useState<Perfil | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    async function restore() {
      let saved: SesionMovil | null = null;
      try {
        saved = await cargarSesion();
        if (!saved) return;
        const current = await api<Omit<SesionMovil, "token">>("/api/me", saved.token);
        const restored = { ...saved, ...current };
        if (active) {
          setSession(restored);
          await guardarSesion(restored);
          setActiveProfile(perfiles(restored)[0] ?? null);
        }
      } catch (reason) {
        if (reason instanceof ErrorApi && [401, 403].includes(reason.status)) {
          await borrarSesion();
          if (active) setError("La sesión venció o fue revocada. Inicia sesión de nuevo.");
        } else if (active && saved) {
          setSession(saved);
          setActiveProfile(perfiles(saved)[0] ?? null);
          setError(`Sin conexión; se conserva la sesión local: ${mensajeError(reason)}`);
        } else if (active) {
          setError(`No se pudo restaurar la sesión: ${mensajeError(reason)}`);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void restore();
    return () => {
      active = false;
    };
  }, []);

  async function logout() {
    if (session) {
      try {
        await api("/api/auth/logout", session.token, { method: "POST" });
      } catch (reason) {
        setError(`No se pudo cerrar la sesión en el servidor: ${mensajeError(reason)}`);
      }
    }
    await borrarSesion();
    setSession(null);
    setActiveProfile(null);
  }

  if (loading) {
    return <Page><Panel><Title>Transruta</Title><Body>Verificando sesión…</Body></Panel></Page>;
  }
  if (!session) {
    return (
      <>
        <LoginScreen onAuthenticated={(authenticated) => {
          setSession(authenticated);
          setActiveProfile(perfiles(authenticated)[0] ?? null);
          setError("");
        }} />
        <Feedback text={error} error />
      </>
    );
  }

  const availableProfiles = perfiles(session);
  if (availableProfiles.length === 0) {
    return (
      <Page>
        <Panel>
          <Title>Perfil sin aplicación móvil</Title>
          <Body>La API no devolvió un perfil móvil compatible para esta cuenta.</Body>
          <Button title="Cerrar sesión" onPress={() => void logout()} />
        </Panel>
      </Page>
    );
  }
  if (availableProfiles.length > 1 && activeProfile) {
    const Screen = activeProfile === "conductor"
      ? DriverScreen
      : activeProfile === "empleado"
        ? EmployeeScreen
        : ClientScreen;
    return (
      <>
        <InviteRedeemPanel
          session={session}
          onRedeemed={(nextSession) => {
            setSession(nextSession);
            setActiveProfile(perfiles(nextSession)[0] ?? null);
          }}
        />
        <Panel>
          <Body>Perfil activo: {activeProfile}</Body>
          <Feedback text={error} error />
          {availableProfiles.map((profile) => (
            <Button
              key={profile}
              title={profile}
              secondary={profile !== activeProfile}
              onPress={() => setActiveProfile(profile)}
            />
          ))}
        </Panel>
        <Screen session={session} onLogout={() => void logout()} />
      </>
    );
  }

  const profile = activeProfile ?? availableProfiles[0];
  const Screen = profile === "conductor"
    ? DriverScreen
    : profile === "empleado"
      ? EmployeeScreen
      : ClientScreen;
  return (
    <>
      <Feedback text={error} error />
      <InviteRedeemPanel
        session={session}
        onRedeemed={(nextSession) => {
          setSession(nextSession);
          setActiveProfile(perfiles(nextSession)[0] ?? null);
        }}
      />
      <Screen session={session} onLogout={() => void logout()} />
    </>
  );
}
