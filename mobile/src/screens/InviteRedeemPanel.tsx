import { useState } from "react";
import * as SecureStore from "expo-secure-store";
import { api, mensajeError, type SesionMovil } from "../api";
import { guardarSesion, qrKey } from "../session";
import { Button, Feedback, Field, Panel } from "../ui";

interface CanjeResponse extends SesionMovil {
  qr_token?: string | null;
}

export function InviteRedeemPanel({
  session,
  onRedeemed,
}: {
  session: SesionMovil;
  onRedeemed: (nextSession: SesionMovil) => void;
}) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);

  async function redeem() {
    try {
      const response = await api<CanjeResponse>("/api/invitaciones/canjear", session.token, {
        method: "POST",
        body: { codigo: code.trim() },
      });
      const nextSession: SesionMovil = {
        token: response.token,
        usuario: response.usuario,
        empresa_id: response.empresa_id,
        roles: response.roles,
        permisos: response.permisos,
      };
      await guardarSesion(nextSession);
      if (response.qr_token) {
        await SecureStore.setItemAsync(qrKey(response.usuario.id, response.empresa_id), response.qr_token);
      }
      onRedeemed(nextSession);
      setCode("");
      setMessage("Invitación canjeada.");
      setIsError(false);
    } catch (error) {
      setMessage(mensajeError(error));
      setIsError(true);
    }
  }

  return (
    <Panel>
      <Field label="Canjear invitación vinculada a esta cuenta" value={code} onChangeText={setCode} />
      <Button title="Canjear código" onPress={() => void redeem()} disabled={code.trim().length < 32} secondary />
      <Feedback text={message} error={isError} />
    </Panel>
  );
}
