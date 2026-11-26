import { useState, type FormEvent } from "react";
import { api, ApiError, mensajeError } from "./api";

type PaginaPublica = "inicio" | "privacidad" | "terminos";

export function Publico(p: { pagina: PaginaPublica; onLogin?: () => void }) {
  const [nombre, setNombre] = useState("");
  const [email, setEmail] = useState("");
  const [empresa, setEmpresa] = useState("");
  const [telefono, setTelefono] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [acepta, setAcepta] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exito, setExito] = useState(false);

  async function enviar(ev: FormEvent) {
    ev.preventDefault();
    setEnviando(true);
    setError(null);
    setExito(false);
    try {
      await api("/api/publico/contacto", {
        method: "POST",
        body: {
          nombre: nombre.trim(),
          email: email.trim(),
          empresa: empresa.trim(),
          telefono: telefono.trim() || undefined,
          mensaje: mensaje.trim(),
          acepto_privacidad: acepta,
        },
      });
      setNombre("");
      setEmail("");
      setEmpresa("");
      setTelefono("");
      setMensaje("");
      setAcepta(false);
      setExito(true);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 429
        ? "Se alcanzó el límite de solicitudes. Inténtalo más tarde."
        : mensajeError(e));
    } finally {
      setEnviando(false);
    }
  }

  if (p.pagina !== "inicio") {
    const privacidad = p.pagina === "privacidad";
    return (
      <main className="publico legal">
        <header className="publico-header">
          <a className="marca" href="/">Transruta</a>
          <nav aria-label="Navegación pública">
            <a href="/">Inicio</a>
            <a href="/terminos">Términos</a>
            <a href="/login">Iniciar sesión</a>
          </nav>
        </header>
        <article>
          <span className="provisional">Documento provisional</span>
          <h1>{privacidad ? "Aviso de privacidad" : "Términos de uso"}</h1>
          <p>Este contenido es provisional y no sustituye una revisión legal.</p>
          {privacidad ? (
            <>
              <h2>Datos del formulario de contacto</h2>
              <p>
                Si envías una consulta, Transruta recibe tu nombre, correo,
                empresa, teléfono opcional y mensaje para responder a esa
                solicitud. El formulario registra la aceptación de este aviso.
              </p>
              <h2>Uso y conservación</h2>
              <p>
                Los datos se usan para atender la consulta y se conservan
                mientras sea necesario para darle seguimiento. No incluyas
                contraseñas, documentos de identidad ni información sensible
                en el formulario.
              </p>
              <h2>Contacto y derechos</h2>
              <p>
                El canal de contacto de privacidad y los plazos definitivos
                están pendientes de aprobación y publicación.
              </p>
            </>
          ) : (
            <>
              <h2>Alcance del servicio</h2>
              <p>
                Transruta es una plataforma de gestión para empresas
                transportistas y sus clientes. Cada empresa opera dentro de
                los permisos y acuerdos que tenga autorizados.
              </p>
              <h2>Uso responsable</h2>
              <p>
                El acceso a las funciones de gestión requiere una cuenta
                autorizada. El usuario debe proteger sus credenciales y
                proporcionar información exacta en las operaciones.
              </p>
              <h2>Condiciones definitivas</h2>
              <p>
                Las condiciones comerciales, responsabilidades y mecanismos de
                atención están pendientes de revisión y aprobación legal.
              </p>
            </>
          )}
        </article>
        <footer><a href="/">Volver al inicio</a></footer>
      </main>
    );
  }

  return (
    <main className="publico">
      <header className="publico-header">
        <a className="marca" href="/">Transruta</a>
        <nav aria-label="Navegación principal">
          <a href="#plataforma">Plataforma</a>
          <a href="#contacto">Contacto</a>
          <a href="/privacidad">Privacidad</a>
          <a href="/terminos">Términos</a>
          {p.onLogin && <button type="button" onClick={p.onLogin}>Iniciar sesión</button>}
        </nav>
      </header>

      <section className="publico-hero">
        <p className="sobrelinea">Gestión de transporte empresarial</p>
        <h1>Coordina cada traslado desde una plataforma compartida.</h1>
        <p>
          Solicitudes, planificación y operación conectadas para empresas
          transportistas y sus clientes, con permisos y datos separados por empresa.
        </p>
        <a className="boton-enlace" href="#contacto">Solicitar información</a>
      </section>

      <section id="plataforma" className="publico-caracteristicas">
        <article>
          <h2>Operación coordinada</h2>
          <p>Organiza servicios, conductores, vehículos y asignaciones desde la gestión web.</p>
        </article>
        <article>
          <h2>Acceso por empresa</h2>
          <p>Transportistas y clientes trabajan con permisos adecuados a cada función.</p>
        </article>
        <article>
          <h2>Seguimiento operativo</h2>
          <p>Consulta estados, incidencias y la última ubicación disponible del traslado.</p>
        </article>
      </section>

      <section id="contacto" className="publico-contacto">
        <div>
          <p className="sobrelinea">Hablemos</p>
          <h2>Cuéntanos qué operación necesitas coordinar.</h2>
          <p>Enviaremos tu consulta al equipo de Transruta.</p>
        </div>
        <form onSubmit={(e) => void enviar(e)}>
          <label>
            <span>Nombre</span>
            <input required minLength={2} maxLength={150} autoComplete="name" value={nombre} onChange={(e) => setNombre(e.target.value)} />
          </label>
          <label>
            <span>Correo de trabajo</span>
            <input required type="email" maxLength={254} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            <span>Empresa</span>
            <input required minLength={2} maxLength={200} autoComplete="organization" value={empresa} onChange={(e) => setEmpresa(e.target.value)} />
          </label>
          <label>
            <span>Teléfono (opcional)</span>
            <input type="tel" maxLength={40} autoComplete="tel" value={telefono} onChange={(e) => setTelefono(e.target.value)} />
          </label>
          <label className="mensaje">
            <span>¿Cómo podemos ayudarte?</span>
            <textarea required minLength={10} maxLength={3000} rows={5} value={mensaje} onChange={(e) => setMensaje(e.target.value)} />
          </label>
          <label className="aceptacion">
            <input required type="checkbox" checked={acepta} onChange={(e) => setAcepta(e.target.checked)} />
            <span>He leído el <a href="/privacidad">aviso provisional de privacidad</a>.</span>
          </label>
          <button type="submit" disabled={enviando}>{enviando ? "Enviando…" : "Enviar consulta"}</button>
          {error && <p className="error" role="alert">{error}</p>}
          {exito && <p className="aviso" role="status">Consulta recibida. Gracias por escribirnos.</p>}
        </form>
      </section>

      <footer>
        <span>Transruta · Gestión de transporte empresarial</span>
        <nav aria-label="Enlaces legales">
          <a href="/privacidad">Privacidad (provisional)</a>
          <a href="/terminos">Términos (provisionales)</a>
        </nav>
      </footer>
    </main>
  );
}
