import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, cargarSesion, guardarSesion, mensajeError, type Sesion, type VistaSesion } from "./api";
import { Acuerdos, Asignaciones, Clientes, Conductores, Empleados, Empresas, Invitaciones, MisServicios, Rutas, Servicios, SolicitudesServicio, Usuarios, Vehiculos } from "./Paginas";
import { Publico } from "./Publico";
import { Reportes } from "./Reportes";
import "./App.css";

type Salud = "cargando" | "ok" | "error";

function Login(p: { onEntrar: (s: Sesion) => void; onVolver: () => void }) {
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
      <button className="publico-volver" type="button" onClick={p.onVolver}>← Volver a Transruta</button>
      <h1>Transruta</h1>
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
  const [errorContexto, setErrorContexto] = useState<string | null>(null);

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

  useEffect(() => {
    if (!sesion) return;
    let vivo = true;
    api<VistaSesion>("/api/me", { token: sesion.token })
      .then((v) => {
        if (!vivo) return;
        setSesion((actual) => {
          if (!actual || actual.token !== sesion.token) return actual;
          const nueva = { ...actual, ...v };
          guardarSesion(nueva);
          return nueva;
        });
      })
      .catch((e: unknown) => {
        if (vivo && e instanceof ApiError && e.status === 401) salir();
      });
    return () => {
      vivo = false;
    };
  }, [sesion?.token, salir]);

  const cambiarEmpresa = useCallback(async (empresaId: string) => {
    if (!sesion) return;
    setErrorContexto(null);
    try {
      const v = await api<VistaSesion>("/api/auth/cambiar-empresa", {
        method: "POST",
        body: { empresaId },
        token: sesion.token,
      });
      const nueva = { ...sesion, ...v };
      guardarSesion(nueva);
      setSesion(nueva);
      setTab("");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) salir();
      else setErrorContexto(mensajeError(e));
    }
  }, [sesion, salir]);

  if (location.pathname === "/privacidad") return <Publico pagina="privacidad" />;
  if (location.pathname === "/terminos") return <Publico pagina="terminos" />;
  if (!sesion && location.pathname !== "/login") {
    return <Publico pagina="inicio" onLogin={() => location.assign("/login")} />;
  }
  if (!sesion) return <Login onEntrar={entrar} onVolver={() => location.assign("/")} />;

  const cerrarSesion = () => {
    api("/api/auth/logout", { method: "POST", token: sesion.token }).catch(() => undefined).finally(salir);
  };

  const permisos = sesion.permisos ?? [];
  const empresas = sesion.empresas ?? [];
  const tiene = (...codigos: string[]) => codigos.some((c) => permisos.includes(c));

  const tabs: { id: string; label: string }[] = [];
  if (sesion.plataforma) tabs.push({ id: "empresas", label: "Empresas" });
  if (!sesion.plataforma && tiene("clientes.ver", "clientes.gestionar")) tabs.push({ id: "clientes", label: "Clientes" });
  if (sesion.plataforma || tiene("acuerdos.ver", "acuerdos.gestionar", "acuerdos.gestionar_propios")) {
    tabs.push({ id: "acuerdos", label: "Acuerdos" });
  }
  if (tiene("empleados.ver", "empleados.gestionar")) tabs.push({ id: "empleados", label: "Empleados" });
  if (tiene("invitaciones.ver", "invitaciones.gestionar_empleados", "invitaciones.gestionar_conductores")) {
    tabs.push({ id: "invitaciones", label: "Invitaciones" });
  }
  if (tiene("vehiculos.ver", "vehiculos.gestionar")) tabs.push({ id: "vehiculos", label: "Vehículos" });
  if (tiene("conductores.ver", "conductores.gestionar")) tabs.push({ id: "conductores", label: "Conductores" });
  if (tiene("rutas.ver", "rutas.gestionar")) tabs.push({ id: "rutas", label: "Rutas" });
  if (sesion.plataforma || tiene("servicios.ver", "servicios.gestionar")) tabs.push({ id: "servicios", label: "Servicios" });
  if (sesion.plataforma || tiene("servicios.ver")) tabs.push({ id: "reportes", label: "Reportes" });
  if (tiene("solicitudes_servicio.ver", "solicitudes_servicio.crear", "solicitudes_servicio.gestionar")) {
    tabs.push({ id: "solicitudes", label: "Solicitudes" });
  }
  if (sesion.plataforma || tiene("asignaciones.ver", "asignaciones.gestionar")) tabs.push({ id: "asignaciones", label: "Asignaciones" });
  if (tiene("conductor.perfil_propio")) tabs.push({ id: "mis-servicios", label: "Mis servicios" });
  if (sesion.plataforma || tiene("usuarios.ver", "usuarios.gestionar")) tabs.push({ id: "usuarios", label: "Usuarios" });
  const activa = tabs.find((t) => t.id === tab)?.id ?? tabs[0]?.id;

  return (
    <div className="app">
      <header>
        <div>
          <strong>Transruta</strong>
          <span className="pill">{sesion.plataforma ? "Plataforma" : sesion.empresa?.razon_social ?? "Sin empresa"}</span>
          <span className={`pill ${salud}`}>
            {salud === "ok" ? "Sistema en línea" : salud === "error" ? "Sistema con problemas" : "Comprobando…"}
          </span>
        </div>
        <div className="usuario">
          {empresas.length > 1 && (
            <label className="contexto">
              <span>Empresa</span>
              <select value={sesion.empresa_id ?? ""} onChange={(e) => void cambiarEmpresa(e.target.value)}>
                {empresas.map((e) => <option key={e.id} value={e.id}>{e.razon_social}</option>)}
              </select>
            </label>
          )}
          <span>{sesion.usuario.nombre} · {sesion.roles.map((r) => r.replace(/_/g, " ")).join(", ") || "sin rol"}</span>
          <button type="button" onClick={cerrarSesion}>Salir</button>
        </div>
      </header>

      {errorContexto && <p className="error" role="alert">{errorContexto}</p>}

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
        {activa === "clientes" && <Clientes sesion={sesion} onExpira={salir} />}
        {activa === "acuerdos" && <Acuerdos sesion={sesion} onExpira={salir} />}
        {activa === "empleados" && <Empleados sesion={sesion} onExpira={salir} />}
        {activa === "invitaciones" && <Invitaciones sesion={sesion} onExpira={salir} />}
        {activa === "vehiculos" && <Vehiculos sesion={sesion} onExpira={salir} />}
        {activa === "conductores" && <Conductores sesion={sesion} onExpira={salir} />}
        {activa === "rutas" && <Rutas sesion={sesion} onExpira={salir} />}
        {activa === "servicios" && <Servicios sesion={sesion} onExpira={salir} />}
        {activa === "reportes" && <Reportes sesion={sesion} onExpira={salir} />}
        {activa === "solicitudes" && <SolicitudesServicio sesion={sesion} onExpira={salir} />}
        {activa === "asignaciones" && <Asignaciones sesion={sesion} onExpira={salir} />}
        {activa === "mis-servicios" && <MisServicios sesion={sesion} onExpira={salir} />}
        {activa === "usuarios" && <Usuarios sesion={sesion} onExpira={salir} />}
      </main>
    </div>
  );
}
