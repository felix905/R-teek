import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, cargarSesion, guardarSesion, mensajeError, type Sesion } from "./api";
import { Acuerdos, Conductores, Empleados, Empresas, Vehiculos } from "./Paginas";
import "./App.css";

type Salud = "cargando" | "ok" | "error";

function Login(p: { onEntrar: (s: Sesion) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function enviar(ev: FormEvent) {
    ev.preventDefault();
    setEnviando(true);
    setError(null);
    try {
      p.onEntrar(await api<Sesion>("/api/auth/login", { method: "POST", body: { email: email.trim(), password } }));
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="login">
      <h1>PB Transporte</h1>
      <p className="ayuda">Inicia sesión para continuar.</p>
      <form onSubmit={(e) => void enviar(e)}>
        <label>
          <span>Correo</span>
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          <span>Clave</span>
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button type="submit" disabled={enviando}>{enviando ? "Entrando…" : "Entrar"}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </main>
  );
}

export default function App() {
  const [sesion, setSesion] = useState<Sesion | null>(cargarSesion);
  const [tab, setTab] = useState("");
  const [salud, setSalud] = useState<Salud>("cargando");

  useEffect(() => {
    api<{ base: string }>("/api/salud")
      .then((r) => setSalud(r.base === "ok" ? "ok" : "error"))
      .catch(() => setSalud("error"));
  }, []);

  const entrar = useCallback((s: Sesion) => {
    guardarSesion(s);
    setSesion(s);
    setTab("");
  }, []);

  const salir = useCallback(() => {
    guardarSesion(null);
    setSesion(null);
    setTab("");
  }, []);

  if (!sesion) return <Login onEntrar={entrar} />;

  const cerrarSesion = () => {
    api("/api/auth/logout", { method: "POST", token: sesion.token }).catch(() => undefined).finally(salir);
  };

  const tabs: { id: string; label: string }[] = [];
  if (sesion.plataforma) tabs.push({ id: "empresas", label: "Empresas" });
  if (
    sesion.plataforma
    || sesion.roles.some((r) => r === "supervisor_empresa_cliente" || r === "coordinador_transporte" || r === "administrador_transportista")
  ) {
    tabs.push({ id: "acuerdos", label: "Acuerdos" });
  }
  if (sesion.roles.includes("supervisor_empresa_cliente")) tabs.push({ id: "empleados", label: "Empleados" });
  if (sesion.roles.some((r) => r === "coordinador_transporte" || r === "administrador_transportista")) {
    tabs.push({ id: "vehiculos", label: "Vehículos" }, { id: "conductores", label: "Conductores" });
  }
  const activa = tabs.find((t) => t.id === tab)?.id ?? tabs[0]?.id;

  return (
    <div className="app">
      <header>
        <div>
          <strong>PB Transporte</strong>
          <span className={`pill ${salud}`}>
            {salud === "ok" ? "Sistema en línea" : salud === "error" ? "Sistema con problemas" : "Comprobando…"}
          </span>
        </div>
        <div className="usuario">
          <span>{sesion.usuario.nombre} · {sesion.roles.map((r) => r.replace(/_/g, " ")).join(", ") || "sin rol"}</span>
          <button type="button" onClick={cerrarSesion}>Salir</button>
        </div>
      </header>

      <nav aria-label="Secciones">
        {tabs.map((t) => (
          <button key={t.id} type="button" className={t.id === activa ? "activa" : ""} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      <main>
        {tabs.length === 0 && <p className="vacio">Tu usuario no tiene secciones disponibles todavía.</p>}
        {activa === "empresas" && <Empresas sesion={sesion} onExpira={salir} />}
        {activa === "acuerdos" && <Acuerdos sesion={sesion} onExpira={salir} />}
        {activa === "empleados" && <Empleados sesion={sesion} onExpira={salir} />}
        {activa === "vehiculos" && <Vehiculos sesion={sesion} onExpira={salir} />}
        {activa === "conductores" && <Conductores sesion={sesion} onExpira={salir} />}
      </main>
    </div>
  );
}
