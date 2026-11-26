import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toDataURL } from "qrcode";
import { api, ApiError, mensajeError, type Sesion } from "./api";

type Fila = Record<string, string | number | boolean | string[] | null>;

interface OpcionValor {
  valor: string;
  etiqueta: string;
}

interface Campo {
  k: string;
  label: string;
  tipo?: "text" | "number" | "date" | "select";
  requerido?: boolean;
  opciones?: string[];
  opcionesValor?: OpcionValor[];
  max?: number;
}

interface Col {
  k: string;
  label: string;
}

interface CtxAccion {
  token: string;
  recargar: () => void;
  aviso: (m: string) => void;
}

interface CrudProps {
  sesion: Sesion;
  onExpira: () => void;
  titulo: string;
  ayuda?: string;
  ruta: string;
  cols: Col[];
  campos: Campo[];
  ocultarFormulario?: boolean;
  mensajeErrorForm?: (e: unknown) => string;
  armar?: (b: Record<string, unknown>) => Record<string, unknown>;
  camposEdicion?: Campo[];
  rutaEdicion?: (f: Fila) => string;
  puedeEditarFila?: (f: Fila) => boolean;
  acciones?: (f: Fila, ctx: CtxAccion) => ReactNode;
}

function valor(v: string | number | boolean | string[] | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
  if (typeof v === "boolean") return v ? "Sí" : "No";
  return String(v);
}

function CampoFormulario(p: {
  campo: Campo;
  valores: Record<string, string>;
  setValores: (v: Record<string, string>) => void;
  requerido?: boolean;
}) {
  const { campo: c, valores, setValores: set } = p;
  const requerido = p.requerido ?? c.requerido ?? false;
  return (
    <label>
      <span>{c.label}{requerido ? " *" : ""}</span>
      {c.tipo === "select" ? (
        <select required={requerido} value={valores[c.k] ?? ""} onChange={(e) => set({ ...valores, [c.k]: e.target.value })}>
          <option value="">Seleccione…</option>
          {c.opcionesValor
            ? c.opcionesValor.map((o) => <option key={o.valor} value={o.valor}>{o.etiqueta}</option>)
            : c.opciones?.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <input
          type={c.tipo ?? "text"}
          required={requerido}
          maxLength={c.max}
          value={valores[c.k] ?? ""}
          onChange={(e) => set({ ...valores, [c.k]: e.target.value })}
        />
      )}
    </label>
  );
}

function Crud(p: CrudProps) {
  const { sesion, onExpira, ruta } = p;
  const [filas, setFilas] = useState<Fila[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [valores, setValores] = useState<Record<string, string>>({});
  const [editando, setEditando] = useState<Fila | null>(null);
  const [valoresEdicion, setValoresEdicion] = useState<Record<string, string>>({});
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setFilas(await api<Fila[]>(ruta, { token: sesion.token }));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpira();
      else setError(mensajeError(e));
    } finally {
      setCargando(false);
    }
  }, [ruta, sesion.token, onExpira]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function enviar(ev: FormEvent) {
    ev.preventDefault();
    setEnviando(true);
    setError(null);
    setAviso(null);
    const body: Record<string, unknown> = {};
    for (const c of p.campos) {
      const v = (valores[c.k] ?? "").trim();
      if (!v) continue;
      body[c.k] = c.tipo === "number" ? Number(v) : v;
    }
    try {
      const r = await api<{ qr_token?: string }>(ruta, {
        method: "POST",
        body: p.armar ? p.armar(body) : body,
        token: sesion.token,
      });
      setAviso(r.qr_token ? `Alta correcta. Código QR (se muestra una sola vez): ${r.qr_token}` : "Alta correcta.");
      setValores({});
      await cargar();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpira();
      else setError((p.mensajeErrorForm ?? mensajeError)(e));
    } finally {
      setEnviando(false);
    }
  }

  function iniciarEdicion(f: Fila) {
    const inicial: Record<string, string> = {};
    for (const c of p.camposEdicion ?? []) {
      const v = f[c.k];
      inicial[c.k] = v === null || v === undefined
        ? ""
        : c.tipo === "date" ? String(v).slice(0, 10) : String(v);
    }
    setEditando(f);
    setValoresEdicion(inicial);
    setError(null);
    setAviso(null);
  }

  async function guardarEdicion(ev: FormEvent) {
    ev.preventDefault();
    if (!editando || !p.rutaEdicion) return;
    const body: Record<string, unknown> = {};
    for (const c of p.camposEdicion ?? []) {
      const v = (valoresEdicion[c.k] ?? "").trim();
      if (!v) continue;
      body[c.k] = c.tipo === "number" ? Number(v) : v;
    }
    if (Object.keys(body).length === 0) {
      setError("Indica al menos un campo para guardar.");
      return;
    }
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      await api(p.rutaEdicion(editando), { method: "PATCH", body, token: sesion.token });
      setAviso("Cambios guardados.");
      setEditando(null);
      setValoresEdicion({});
      await cargar();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpira();
      else setError((p.mensajeErrorForm ?? mensajeError)(e));
    } finally {
      setEnviando(false);
    }
  }

  const ctx: CtxAccion = { token: sesion.token, recargar: () => void cargar(), aviso: (m) => setAviso(m) };
  const puedeEditar = Boolean(p.camposEdicion && p.rutaEdicion);
  const tieneAcciones = Boolean(p.acciones || puedeEditar);

  return (
    <section>
      <h2>{p.titulo}</h2>
      {p.ayuda && <p className="ayuda">{p.ayuda}</p>}

      {!p.ocultarFormulario && (
        <form className="formulario" onSubmit={(e) => void enviar(e)}>
          {p.campos.map((c) => (
            <CampoFormulario key={c.k} campo={c} valores={valores} setValores={setValores} />
          ))}
          <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Agregar"}</button>
        </form>
      )}

      {editando && p.camposEdicion && p.rutaEdicion && (
        <form className="formulario edicion" onSubmit={(e) => void guardarEdicion(e)}>
          <p className="ayuda ancho">Editando registro. Deja vacío un campo para no cambiarlo.</p>
          {p.camposEdicion.map((c) => (
            <CampoFormulario key={c.k} campo={c} valores={valoresEdicion} setValores={setValoresEdicion} requerido={false} />
          ))}
          <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Guardar cambios"}</button>
          <button type="button" className="cancelar" onClick={() => setEditando(null)}>Cancelar</button>
        </form>
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {aviso && <p className="aviso" role="status">{aviso}</p>}

      <div className="tabla-caja">
        <table>
          <thead>
            <tr>
              {p.cols.map((c) => <th key={c.k}>{c.label}</th>)}
              {tieneAcciones && <th>Acciones</th>}
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={String(f.id ?? f.relacion_id)}>
                {p.cols.map((c) => <td key={c.k}>{valor(f[c.k])}</td>)}
                {tieneAcciones && (
                  <td>
                    <span className="acciones">
                      {puedeEditar && (!p.puedeEditarFila || p.puedeEditarFila(f)) && (
                        <button type="button" onClick={() => iniciarEdicion(f)}>Editar</button>
                      )}
                      {p.acciones?.(f, ctx)}
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && filas.length === 0 && <p className="vacio">Aún no hay registros.</p>}
        {cargando && <p className="vacio">Cargando…</p>}
      </div>
    </section>
  );
}

interface PaginaProps {
  sesion: Sesion;
  onExpira: () => void;
}

function SelectorEstado(p: {
  ruta: string; actual: string; estados: string[]; ctx: CtxAccion;
  alError?: (e: unknown) => string;
  etiqueta?: string;
  extra?: Record<string, unknown>;
}) {
  async function cambiar(nuevo: string) {
    try {
      await api(p.ruta, { method: "PATCH", body: { estado: nuevo, ...p.extra }, token: p.ctx.token });
      p.ctx.recargar();
    } catch (e) {
      p.ctx.aviso((p.alError ?? mensajeError)(e));
    }
  }
  return (
    <select aria-label={p.etiqueta ?? "Cambiar estado"} value={p.actual} onChange={(e) => void cambiar(e.target.value)}>
      {p.estados.map((s) => <option key={s} value={s}>{s}</option>)}
    </select>
  );
}

function AccionCarnet(p: { empleado: Fila; ctx: CtxAccion }) {
  const [qr, setQr] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nombre = `${String(p.empleado.nombres ?? "")} ${String(p.empleado.apellidos ?? "")}`.trim();

  async function emitir() {
    if (!confirm("Se revocará el QR vigente y se emitirá uno nuevo. El empleado tendrá que usar este carné. ¿Continuar?")) return;
    setCargando(true);
    setError(null);
    setQr(null);
    let emitido = false;
    try {
      const resultado = await api<{ qr_token: string }>(
        `/api/empleados/${String(p.empleado.id)}/qr/imprimir`,
        { method: "POST", token: p.ctx.token },
      );
      emitido = true;
      setQr(await toDataURL(resultado.qr_token, { errorCorrectionLevel: "M", margin: 2, width: 240 }));
      p.ctx.aviso("Nuevo QR emitido. El código anterior quedó revocado.");
    } catch (e) {
      setError(emitido
        ? "El QR se emitió pero no se pudo preparar la impresión. Emite uno nuevo para reemplazarlo."
        : mensajeError(e));
    } finally {
      setCargando(false);
    }
  }

  return (
    <>
      <button type="button" disabled={cargando} onClick={() => void emitir()}>
        {cargando ? "Emitiendo…" : "Emitir carné"}
      </button>
      {error && <p className="error" role="alert">{error}</p>}
      {qr && (
        <section className="carnet-impresion" role="dialog" aria-modal="true" aria-label="Carné de transporte">
          <div className="carnet-acciones">
            <button type="button" onClick={() => window.print()}>Imprimir carné</button>
            <button type="button" className="cancelar" onClick={() => setQr(null)}>Cerrar</button>
          </div>
          <article className="carnet-tarjeta">
            <strong>Transruta</strong>
            <h2>{nombre}</h2>
            <img src={qr} alt={`Código QR personal de ${nombre}`} />
            <p>Credencial de transporte</p>
          </article>
        </section>
      )}
    </>
  );
}

export function Empresas(p: PaginaProps) {
  return (
    <Crud
      {...p}
      titulo="Empresas"
      ayuda="Transportistas (inquilinos) y empresas clientes de la plataforma. Solo el administrador general las crea."
      ruta="/api/empresas"
      cols={[
        { k: "razon_social", label: "Razón social" },
        { k: "identificador_fiscal", label: "Identificador fiscal" },
        { k: "pais", label: "País" },
        { k: "capacidades", label: "Tipo" },
        { k: "zona_horaria", label: "Zona horaria" },
        { k: "es_demo", label: "Demo" },
        { k: "estado", label: "Estado" },
      ]}
      campos={[
        { k: "razon_social", label: "Razón social", requerido: true, max: 200 },
        { k: "nombre_comercial", label: "Nombre comercial", max: 200 },
        { k: "identificador_fiscal", label: "Identificador fiscal", requerido: true, max: 50 },
        { k: "pais", label: "País (2 letras)", requerido: true, max: 2 },
        { k: "tipo", label: "Tipo", tipo: "select", requerido: true, opciones: ["cliente", "transportista", "ambas"] },
      ]}
      armar={(b) => {
        const { tipo, ...resto } = b;
        return { ...resto, capacidades: tipo === "ambas" ? ["cliente", "transportista"] : [tipo] };
      }}
      acciones={(f, ctx) => (
        <SelectorEstado
          ruta={`/api/empresas/${String(f.id)}/estado`}
          actual={String(f.estado)}
          estados={["activa", "suspendida", "cerrada"]}
          ctx={ctx}
        />
      )}
    />
  );
}

export function Clientes(p: PaginaProps) {
  const puedeGestionar = (p.sesion.permisos ?? []).includes("clientes.gestionar");
  return (
    <Crud
      {...p}
      titulo="Clientes"
      ayuda="Empresas que atiende tu transportista. Puedes editar solo las que registró tu empresa."
      ruta="/api/clientes"
      ocultarFormulario={!puedeGestionar}
      cols={[
        { k: "razon_social", label: "Razón social" },
        { k: "identificador_fiscal", label: "Identificador fiscal" },
        { k: "pais", label: "País" },
        { k: "zona_horaria", label: "Zona horaria" },
        { k: "capacidades", label: "Tipo" },
        { k: "estado", label: "Estado" },
      ]}
      campos={[
        { k: "razon_social", label: "Razón social", requerido: true, max: 200 },
        { k: "nombre_comercial", label: "Nombre comercial", max: 200 },
        { k: "identificador_fiscal", label: "Identificador fiscal", requerido: true, max: 50 },
        { k: "pais", label: "País (2 letras)", requerido: true, max: 2 },
        { k: "zona_horaria", label: "Zona horaria", max: 64 },
      ]}
      camposEdicion={[
        { k: "razon_social", label: "Razón social", max: 200 },
        { k: "nombre_comercial", label: "Nombre comercial", max: 200 },
        { k: "identificador_fiscal", label: "Identificador fiscal", max: 50 },
        { k: "pais", label: "País (2 letras)", max: 2 },
        { k: "zona_horaria", label: "Zona horaria", max: 64 },
      ]}
      rutaEdicion={(f) => `/api/clientes/${String(f.id)}`}
      puedeEditarFila={(f) => Boolean(f.gestionable)}
    />
  );
}

export function Empleados(p: PaginaProps) {
  return (
    <Crud
      {...p}
      titulo="Empleados"
      ayuda="Personas autorizadas para usar el transporte. Vincula cada cuenta con una invitación."
      ruta="/api/empleados"
      cols={[
        { k: "codigo_empleado", label: "Código" },
        { k: "nombres", label: "Nombres" },
        { k: "apellidos", label: "Apellidos" },
        { k: "documento_numero", label: "Documento" },
        { k: "estado", label: "Estado" },
      ]}
      campos={[
        { k: "nombres", label: "Nombres", requerido: true, max: 120 },
        { k: "apellidos", label: "Apellidos", requerido: true, max: 120 },
        { k: "codigo_empleado", label: "Código de empleado", max: 50 },
        { k: "documento_tipo", label: "Tipo de documento", max: 20 },
        { k: "documento_numero", label: "Número de documento", max: 40 },
        { k: "telefono", label: "Teléfono", max: 40 },
      ]}
      camposEdicion={[
        { k: "codigo_empleado", label: "Código de empleado", max: 50 },
        { k: "nombres", label: "Nombres", max: 120 },
        { k: "apellidos", label: "Apellidos", max: 120 },
        { k: "documento_tipo", label: "Tipo de documento", max: 20 },
        { k: "documento_numero", label: "Número de documento", max: 40 },
        { k: "telefono", label: "Teléfono", max: 40 },
      ]}
      rutaEdicion={(f) => `/api/empleados/${String(f.id)}`}
      acciones={(f, ctx) => (
        <>
          <SelectorEstado ruta={`/api/empleados/${String(f.id)}/estado`} actual={String(f.estado)} estados={["activo", "inactivo"]} ctx={ctx} />
          {p.sesion.permisos.includes("empleado.qr.imprimir") && <AccionCarnet empleado={f} ctx={ctx} />}
          <button
            type="button"
            onClick={() => {
              if (!confirm("¿Revocar el QR activo de este empleado? No podrá validar hasta que se renueve.")) return;
              api(`/api/empleados/${String(f.id)}/qr/revocar`, { method: "POST", token: ctx.token })
                .then(() => ctx.aviso("QR revocado. Puedes renovarlo cuando lo necesites."))
                .catch((e: unknown) => ctx.aviso(e instanceof ApiError && e.status === 404
                  ? "El empleado no tiene un QR activo."
                  : mensajeError(e)));
            }}
          >
            Revocar QR
          </button>
        </>
      )}
    />
  );
}

interface InvitacionFila {
  id: string;
  tipo_sujeto: "empleado" | "conductor";
  email: string;
  estado: string;
  expira_en: string;
  nombre_sujeto: string;
}

interface SujetoInvitable {
  id: string;
  nombre: string;
  estado: string;
}

export function Invitaciones(p: PaginaProps) {
  const puedeInvitarEmpleado = p.sesion.permisos.includes("invitaciones.gestionar_empleados");
  const puedeInvitarConductor = p.sesion.permisos.includes("invitaciones.gestionar_conductores");
  const [tipo, setTipo] = useState<"empleado" | "conductor">(puedeInvitarEmpleado ? "empleado" : "conductor");
  const [email, setEmail] = useState("");
  const [sujetoId, setSujetoId] = useState("");
  const [sujetos, setSujetos] = useState<SujetoInvitable[]>([]);
  const [invitaciones, setInvitaciones] = useState<InvitacionFila[]>([]);
  const [codigo, setCodigo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const lista = await api<InvitacionFila[]>("/api/invitaciones", { token: p.sesion.token });
      setInvitaciones(lista);
      if (tipo === "empleado" ? !puedeInvitarEmpleado : !puedeInvitarConductor) {
        setSujetos([]);
        setSujetoId("");
        return;
      }
      const ruta = tipo === "empleado" ? "/api/empleados" : "/api/conductores";
      const filas = await api<Record<string, unknown>[]>(ruta, { token: p.sesion.token });
      const opciones = filas
        .filter((f) => f.estado === "activo")
        .map((f) => ({
          id: String(tipo === "empleado" ? f.id : f.relacion_id),
          nombre: `${String(f.nombres ?? "")} ${String(f.apellidos ?? "")}`.trim(),
          estado: String(f.estado),
        }));
      setSujetos(opciones);
      setSujetoId((actual) => opciones.some((x) => x.id === actual) ? actual : opciones[0]?.id ?? "");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) p.onExpira();
      else setError(mensajeError(e));
    } finally {
      setCargando(false);
    }
  }, [p.sesion.token, p.onExpira, tipo, puedeInvitarEmpleado, puedeInvitarConductor]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function invitar(ev: FormEvent) {
    ev.preventDefault();
    setEnviando(true);
    setError(null);
    setAviso(null);
    setCodigo(null);
    try {
      const body = tipo === "empleado"
        ? { tipo_sujeto: tipo, email: email.trim(), empleado_id: sujetoId }
        : { tipo_sujeto: tipo, email: email.trim(), conductor_transportista_id: sujetoId };
      const respuesta = await api<{ codigo: string }>("/api/invitaciones", {
        method: "POST",
        body,
        token: p.sesion.token,
      });
      setCodigo(respuesta.codigo);
      setEmail("");
      setAviso("Invitación creada. Copia el código ahora y entrégalo por un canal seguro; no volverá a mostrarse.");
      await cargar();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) p.onExpira();
      else setError(mensajeError(e));
    } finally {
      setEnviando(false);
    }
  }

  async function revocar(id: string) {
    setError(null);
    try {
      await api(`/api/invitaciones/${id}/revocar`, { method: "POST", token: p.sesion.token });
      setAviso("Invitación revocada.");
      await cargar();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) p.onExpira();
      else setError(mensajeError(e));
    }
  }

  const tiposDisponibles = [
    ...(puedeInvitarEmpleado ? [{ id: "empleado" as const, etiqueta: "Empleado pasajero" }] : []),
    ...(puedeInvitarConductor ? [{ id: "conductor" as const, etiqueta: "Conductor" }] : []),
  ];
  const puedeRevocar = (x: InvitacionFila) =>
    x.tipo_sujeto === "empleado" ? puedeInvitarEmpleado : puedeInvitarConductor;

  return (
    <section>
      <h2>Invitaciones</h2>
      <p className="ayuda">Los códigos vencen en siete días y solo se muestran una vez. El QR personal se entrega al canjear una invitación de empleado.</p>
      {tiposDisponibles.length > 0 && <form className="formulario" onSubmit={(e) => void invitar(e)}>
        {tiposDisponibles.length > 1 && (
          <label>
            <span>Perfil</span>
            <select value={tipo} onChange={(e) => setTipo(e.target.value as "empleado" | "conductor")}>
              {tiposDisponibles.map((x) => <option key={x.id} value={x.id}>{x.etiqueta}</option>)}
            </select>
          </label>
        )}
        <label>
          <span>{tipo === "empleado" ? "Empleado" : "Conductor"}</span>
          <select required value={sujetoId} onChange={(e) => setSujetoId(e.target.value)}>
            <option value="">Selecciona un perfil activo…</option>
            {sujetos.map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
          </select>
        </label>
        <label>
          <span>Correo de invitación</span>
          <input type="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <button type="submit" disabled={enviando || !sujetoId}>
          {enviando ? "Creando…" : "Crear invitación"}
        </button>
      </form>}
      {codigo && <p className="aviso" role="status"><strong>Código de un solo uso:</strong> <code>{codigo}</code></p>}
      {aviso && <p className="aviso" role="status">{aviso}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="tabla-caja">
        <table>
          <thead><tr><th>Perfil</th><th>Persona</th><th>Correo</th><th>Estado</th><th>Vence</th><th>Acciones</th></tr></thead>
          <tbody>
            {invitaciones.map((x) => (
              <tr key={x.id}>
                <td>{x.tipo_sujeto === "empleado" ? "Empleado" : "Conductor"}</td>
                <td>{x.nombre_sujeto || "—"}</td>
                <td>{x.email}</td>
                <td>{x.estado}</td>
                <td>{new Date(x.expira_en).toLocaleString()}</td>
                <td>
                  {x.estado === "pendiente" && puedeRevocar(x) && (
                    <button type="button" onClick={() => void revocar(x.id)}>Revocar</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && invitaciones.length === 0 && <p className="vacio">Aún no hay invitaciones.</p>}
        {cargando && <p className="vacio">Cargando…</p>}
      </div>
    </section>
  );
}

export function Vehiculos(p: PaginaProps) {
  return (
    <Crud
      {...p}
      titulo="Vehículos"
      ayuda="Unidades de tu empresa transportista."
      ruta="/api/vehiculos"
      cols={[
        { k: "placa", label: "Placa" },
        { k: "marca", label: "Marca" },
        { k: "modelo", label: "Modelo" },
        { k: "anio", label: "Año" },
        { k: "capacidad", label: "Capacidad" },
        { k: "estado", label: "Estado" },
      ]}
      campos={[
        { k: "placa", label: "Placa", requerido: true, max: 20 },
        { k: "marca", label: "Marca", max: 60 },
        { k: "modelo", label: "Modelo", max: 60 },
        { k: "anio", label: "Año", tipo: "number" },
        { k: "capacidad", label: "Capacidad (pasajeros)", tipo: "number", requerido: true },
      ]}
      camposEdicion={[
        { k: "placa", label: "Placa", max: 20 },
        { k: "marca", label: "Marca", max: 60 },
        { k: "modelo", label: "Modelo", max: 60 },
        { k: "anio", label: "Año", tipo: "number" },
        { k: "capacidad", label: "Capacidad (pasajeros)", tipo: "number" },
      ]}
      rutaEdicion={(f) => `/api/vehiculos/${String(f.id)}`}
      acciones={(f, ctx) => (
        <SelectorEstado ruta={`/api/vehiculos/${String(f.id)}/estado`} actual={String(f.estado)} estados={["activo", "mantenimiento", "inactivo"]} ctx={ctx} />
      )}
    />
  );
}

export function Conductores(p: PaginaProps) {
  return (
    <Crud
      {...p}
      titulo="Conductores"
      ayuda="Conductores vinculados a tu empresa transportista."
      ruta="/api/conductores"
      cols={[
        { k: "nombres", label: "Nombres" },
        { k: "apellidos", label: "Apellidos" },
        { k: "documento_tipo", label: "Tipo doc." },
        { k: "documento_numero", label: "Documento" },
        { k: "licencia_numero", label: "Licencia" },
        { k: "estado", label: "Estado" },
      ]}
      campos={[
        { k: "nombres", label: "Nombres", requerido: true, max: 120 },
        { k: "apellidos", label: "Apellidos", requerido: true, max: 120 },
        { k: "documento_tipo", label: "Tipo de documento", requerido: true, max: 20 },
        { k: "documento_numero", label: "Número de documento", requerido: true, max: 40 },
        { k: "telefono", label: "Teléfono", max: 40 },
        { k: "licencia_numero", label: "Licencia", max: 40 },
        { k: "licencia_vencimiento", label: "Vence licencia", tipo: "date" },
      ]}
      camposEdicion={[
        { k: "nombres", label: "Nombres", max: 120 },
        { k: "apellidos", label: "Apellidos", max: 120 },
        { k: "telefono", label: "Teléfono", max: 40 },
        { k: "licencia_numero", label: "Licencia", max: 40 },
        { k: "licencia_vencimiento", label: "Vence licencia", tipo: "date" },
      ]}
      rutaEdicion={(f) => `/api/conductores/${String(f.relacion_id)}`}
      acciones={(f, ctx) => (
        <SelectorEstado ruta={`/api/conductores/${String(f.relacion_id)}/estado`} actual={String(f.estado)} estados={["activo", "suspendido", "terminado"]} ctx={ctx} />
      )}
    />
  );
}

interface RutaFila {
  id: string;
  nombre: string;
  descripcion: string | null;
  estado: string;
  paradas: number;
}

interface ParadaFila {
  id: string;
  orden: number;
  nombre: string;
  direccion: string | null;
  latitud: string | null;
  longitud: string | null;
  hora_referencia: string | null;
}

function explicarRuta(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 404) return "El registro ya no está disponible.";
    if (e.status === 409) return "Ya existe una ruta con ese nombre.";
    if (e.status === 422) return "Revisa las coordenadas: latitud y longitud deben ir juntas y dentro de rango.";
  }
  return mensajeError(e);
}

function cuerpoParada(v: {
  nombre: string; direccion: string; hora_referencia: string; latitud: string; longitud: string;
}): Record<string, unknown> {
  const b: Record<string, unknown> = { nombre: v.nombre.trim() };
  if (v.direccion.trim()) b.direccion = v.direccion.trim();
  if (v.hora_referencia) b.hora_referencia = v.hora_referencia;
  if (v.latitud.trim()) b.latitud = Number(v.latitud);
  if (v.longitud.trim()) b.longitud = Number(v.longitud);
  return b;
}

const PARADA_VACIA = { nombre: "", direccion: "", hora_referencia: "", latitud: "", longitud: "" };

interface HorarioFila {
  id: string;
  dia_semana: number;
  hora_salida: string;
  hora_llegada_estimada: string | null;
  vigente_desde: string | null;
  vigente_hasta: string | null;
  estado: string;
}

const DIAS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const HORARIO_VACIO = {
  dia_semana: "1", hora_salida: "", hora_llegada_estimada: "", vigente_desde: "", vigente_hasta: "",
};
const diaTexto = (n: number) => DIAS[n - 1] ?? String(n);

export function Rutas(p: PaginaProps) {
  const gestionar = (p.sesion.permisos ?? []).includes("rutas.gestionar");
  const gestionarHorarios = (p.sesion.permisos ?? []).includes("horarios.gestionar");
  const [rutas, setRutas] = useState<RutaFila[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [nueva, setNueva] = useState({ nombre: "", descripcion: "" });
  const [editando, setEditando] = useState<{ id: string; nombre: string; descripcion: string } | null>(null);
  const [sel, setSel] = useState("");
  const [panel, setPanel] = useState<"paradas" | "horarios">("paradas");
  const [paradas, setParadas] = useState<ParadaFila[]>([]);
  const [cargandoParadas, setCargandoParadas] = useState(false);
  const [nuevaParada, setNuevaParada] = useState(PARADA_VACIA);
  const [editParada, setEditParada] = useState<(typeof PARADA_VACIA & { id: string }) | null>(null);
  const [horarios, setHorarios] = useState<HorarioFila[]>([]);
  const [cargandoHorarios, setCargandoHorarios] = useState(false);
  const [nuevoHorario, setNuevoHorario] = useState(HORARIO_VACIO);
  const [editHorario, setEditHorario] = useState<(typeof HORARIO_VACIO & { id: string }) | null>(null);
  const [enviando, setEnviando] = useState(false);

  const fallo = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) p.onExpira();
    else setError(explicarRuta(e));
  };

  const cargarRutas = useCallback(async () => {
    setCargando(true);
    try {
      const xs = await api<RutaFila[]>("/api/rutas", { token: p.sesion.token });
      setRutas(xs);
      setError(null);
      setSel((actual) => (actual && xs.some((x) => x.id === actual) ? actual : ""));
    } catch (e) {
      fallo(e);
    } finally {
      setCargando(false);
    }
  }, [p.sesion.token, p.onExpira]);

  const cargarParadas = useCallback(async (rutaId: string) => {
    setCargandoParadas(true);
    try {
      setParadas(await api<ParadaFila[]>(`/api/rutas/${rutaId}/paradas`, { token: p.sesion.token }));
      setError(null);
    } catch (e) {
      fallo(e);
    } finally {
      setCargandoParadas(false);
    }
  }, [p.sesion.token, p.onExpira]);

  const cargarHorarios = useCallback(async (rutaId: string) => {
    setCargandoHorarios(true);
    try {
      setHorarios(await api<HorarioFila[]>(`/api/rutas/${rutaId}/horarios`, { token: p.sesion.token }));
      setError(null);
    } catch (e) {
      fallo(e);
    } finally {
      setCargandoHorarios(false);
    }
  }, [p.sesion.token, p.onExpira]);

  useEffect(() => {
    void cargarRutas();
  }, [cargarRutas]);

  useEffect(() => {
    if (sel) void cargarParadas(sel);
    else setParadas([]);
  }, [sel, cargarParadas]);

  useEffect(() => {
    if (sel) void cargarHorarios(sel);
    else setHorarios([]);
  }, [sel, cargarHorarios]);

  async function crear(ev: FormEvent) {
    ev.preventDefault();
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      const r = await api<{ id: string }>("/api/rutas", {
        method: "POST",
        body: { nombre: nueva.nombre.trim(), ...(nueva.descripcion.trim() ? { descripcion: nueva.descripcion.trim() } : {}) },
        token: p.sesion.token,
      });
      setNueva({ nombre: "", descripcion: "" });
      setAviso("Ruta creada.");
      await cargarRutas();
      setSel(r.id);
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  async function guardarRuta(ev: FormEvent) {
    ev.preventDefault();
    if (!editando) return;
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      await api(`/api/rutas/${editando.id}`, {
        method: "PATCH",
        body: { nombre: editando.nombre.trim(), descripcion: editando.descripcion.trim() },
        token: p.sesion.token,
      });
      setEditando(null);
      setAviso("Ruta actualizada.");
      await cargarRutas();
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  async function agregarParada(ev: FormEvent) {
    ev.preventDefault();
    if (!sel) return;
    if (Boolean(nuevaParada.latitud.trim()) !== Boolean(nuevaParada.longitud.trim())) {
      setError("Indica latitud y longitud juntas, o deja ambas vacías.");
      return;
    }
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      await api(`/api/rutas/${sel}/paradas`, { method: "POST", body: cuerpoParada(nuevaParada), token: p.sesion.token });
      setNuevaParada(PARADA_VACIA);
      setAviso("Parada agregada.");
      await Promise.all([cargarRutas(), cargarParadas(sel)]);
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  async function guardarParada(ev: FormEvent) {
    ev.preventDefault();
    if (!editParada) return;
    if (Boolean(editParada.latitud.trim()) !== Boolean(editParada.longitud.trim())) {
      setError("Indica latitud y longitud juntas, o deja ambas vacías.");
      return;
    }
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      await api(`/api/paradas/${editParada.id}`, { method: "PATCH", body: cuerpoParada(editParada), token: p.sesion.token });
      setEditParada(null);
      setAviso("Parada actualizada.");
      if (sel) await cargarParadas(sel);
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  async function agregarHorario(ev: FormEvent) {
    ev.preventDefault();
    if (!sel) return;
    if (nuevoHorario.vigente_desde && nuevoHorario.vigente_hasta && nuevoHorario.vigente_hasta < nuevoHorario.vigente_desde) {
      setError("La vigencia no puede terminar antes de empezar.");
      return;
    }
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      await api(`/api/rutas/${sel}/horarios`, {
        method: "POST",
        body: {
          dia_semana: Number(nuevoHorario.dia_semana),
          hora_salida: nuevoHorario.hora_salida,
          ...(nuevoHorario.hora_llegada_estimada ? { hora_llegada_estimada: nuevoHorario.hora_llegada_estimada } : {}),
          ...(nuevoHorario.vigente_desde ? { vigente_desde: nuevoHorario.vigente_desde } : {}),
          ...(nuevoHorario.vigente_hasta ? { vigente_hasta: nuevoHorario.vigente_hasta } : {}),
        },
        token: p.sesion.token,
      });
      setNuevoHorario(HORARIO_VACIO);
      setAviso("Horario agregado.");
      await cargarHorarios(sel);
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  async function guardarHorario(ev: FormEvent) {
    ev.preventDefault();
    if (!editHorario || !sel) return;
    if (editHorario.vigente_desde && editHorario.vigente_hasta && editHorario.vigente_hasta < editHorario.vigente_desde) {
      setError("La vigencia no puede terminar antes de empezar.");
      return;
    }
    setEnviando(true);
    setError(null);
    setAviso(null);
    try {
      await api(`/api/horarios/${editHorario.id}`, {
        method: "PATCH",
        body: {
          dia_semana: Number(editHorario.dia_semana),
          hora_salida: editHorario.hora_salida,
          ...(editHorario.hora_llegada_estimada ? { hora_llegada_estimada: editHorario.hora_llegada_estimada } : {}),
          ...(editHorario.vigente_desde ? { vigente_desde: editHorario.vigente_desde } : {}),
          ...(editHorario.vigente_hasta ? { vigente_hasta: editHorario.vigente_hasta } : {}),
        },
        token: p.sesion.token,
      });
      setEditHorario(null);
      setAviso("Horario actualizado.");
      await cargarHorarios(sel);
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  function editarHorario(h: HorarioFila) {
    setEditHorario({
      id: h.id,
      dia_semana: String(h.dia_semana),
      hora_salida: h.hora_salida.slice(0, 5),
      hora_llegada_estimada: h.hora_llegada_estimada?.slice(0, 5) ?? "",
      vigente_desde: h.vigente_desde ?? "",
      vigente_hasta: h.vigente_hasta ?? "",
    });
    setError(null);
    setAviso(null);
  }

  function editar(f: RutaFila) {
    setEditando({ id: f.id, nombre: f.nombre, descripcion: f.descripcion ?? "" });
    setError(null);
    setAviso(null);
  }

  function editarUna(pd: ParadaFila) {
    setEditParada({
      id: pd.id,
      nombre: pd.nombre,
      direccion: pd.direccion ?? "",
      hora_referencia: pd.hora_referencia?.slice(0, 5) ?? "",
      latitud: pd.latitud ?? "",
      longitud: pd.longitud ?? "",
    });
    setError(null);
    setAviso(null);
  }

  const ctx: CtxAccion = { token: p.sesion.token, recargar: () => void cargarRutas(), aviso: (m) => setAviso(m) };
  const ctxHorarios: CtxAccion = {
    token: p.sesion.token,
    recargar: () => { if (sel) void cargarHorarios(sel); },
    aviso: (m) => setAviso(m),
  };
  const seleccionada = rutas.find((r) => r.id === sel) ?? null;

  return (
    <section>
      <h2>Rutas</h2>
      <p className="ayuda">Recorridos de tu transportista. Cada parada se ordena según el momento en que se agrega.</p>

      {gestionar && (
        <form className="formulario" onSubmit={(e) => void crear(e)}>
          <label>
            <span>Nombre *</span>
            <input required maxLength={120} value={nueva.nombre} onChange={(e) => setNueva({ ...nueva, nombre: e.target.value })} />
          </label>
          <label>
            <span>Descripción</span>
            <input maxLength={500} value={nueva.descripcion} onChange={(e) => setNueva({ ...nueva, descripcion: e.target.value })} />
          </label>
          <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Agregar ruta"}</button>
        </form>
      )}

      {editando && (
        <form className="formulario edicion" onSubmit={(e) => void guardarRuta(e)}>
          <label>
            <span>Nombre *</span>
            <input required maxLength={120} value={editando.nombre} onChange={(e) => setEditando({ ...editando, nombre: e.target.value })} />
          </label>
          <label>
            <span>Descripción</span>
            <input maxLength={500} value={editando.descripcion} onChange={(e) => setEditando({ ...editando, descripcion: e.target.value })} />
          </label>
          <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Guardar ruta"}</button>
          <button type="button" className="cancelar" onClick={() => setEditando(null)}>Cancelar</button>
        </form>
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {aviso && <p className="aviso" role="status">{aviso}</p>}

      <div className="tabla-caja">
        <table>
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Descripción</th>
              <th>Paradas</th>
              <th>Estado</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {rutas.map((r) => (
              <tr key={r.id}>
                <td>{r.nombre}</td>
                <td>{valor(r.descripcion)}</td>
                <td>{r.paradas}</td>
                <td>{r.estado}</td>
                <td>
                  <span className="acciones">
                    <button type="button" onClick={() => setSel(sel === r.id ? "" : r.id)}>
                      {sel === r.id ? "Ocultar detalle" : "Ver detalle"}
                    </button>
                    {gestionar && <button type="button" onClick={() => editar(r)}>Editar</button>}
                    {gestionar && (
                      <SelectorEstado ruta={`/api/rutas/${r.id}/estado`} actual={r.estado} estados={["activa", "inactiva"]} ctx={ctx} />
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && rutas.length === 0 && <p className="vacio">Aún no hay rutas.</p>}
        {cargando && <p className="vacio">Cargando…</p>}
      </div>

      {seleccionada && (
        <section>
          <h3>Detalle de {seleccionada.nombre}</h3>
          <div className="acciones">
            <button type="button" className={panel === "paradas" ? "activa" : ""} onClick={() => setPanel("paradas")}>Paradas</button>
            <button type="button" className={panel === "horarios" ? "activa" : ""} onClick={() => setPanel("horarios")}>Horarios</button>
          </div>

          {panel === "paradas" && (
            <>
          {gestionar && (
            <form className="formulario" onSubmit={(e) => void agregarParada(e)}>
              <label>
                <span>Parada *</span>
                <input required maxLength={120} value={nuevaParada.nombre} onChange={(e) => setNuevaParada({ ...nuevaParada, nombre: e.target.value })} />
              </label>
              <label>
                <span>Dirección</span>
                <input maxLength={300} value={nuevaParada.direccion} onChange={(e) => setNuevaParada({ ...nuevaParada, direccion: e.target.value })} />
              </label>
              <label>
                <span>Hora de referencia</span>
                <input type="time" value={nuevaParada.hora_referencia} onChange={(e) => setNuevaParada({ ...nuevaParada, hora_referencia: e.target.value })} />
              </label>
              <label>
                <span>Latitud</span>
                <input type="number" step="0.000001" min={-90} max={90} value={nuevaParada.latitud} onChange={(e) => setNuevaParada({ ...nuevaParada, latitud: e.target.value })} />
              </label>
              <label>
                <span>Longitud</span>
                <input type="number" step="0.000001" min={-180} max={180} value={nuevaParada.longitud} onChange={(e) => setNuevaParada({ ...nuevaParada, longitud: e.target.value })} />
              </label>
              <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Agregar parada"}</button>
            </form>
          )}

          {editParada && (
            <form className="formulario edicion" onSubmit={(e) => void guardarParada(e)}>
              <p className="ayuda ancho">Editando la parada. El orden no cambia.</p>
              <label>
                <span>Nombre *</span>
                <input required maxLength={120} value={editParada.nombre} onChange={(e) => setEditParada({ ...editParada, nombre: e.target.value })} />
              </label>
              <label>
                <span>Dirección</span>
                <input maxLength={300} value={editParada.direccion} onChange={(e) => setEditParada({ ...editParada, direccion: e.target.value })} />
              </label>
              <label>
                <span>Hora de referencia</span>
                <input type="time" value={editParada.hora_referencia} onChange={(e) => setEditParada({ ...editParada, hora_referencia: e.target.value })} />
              </label>
              <label>
                <span>Latitud</span>
                <input type="number" step="0.000001" min={-90} max={90} value={editParada.latitud} onChange={(e) => setEditParada({ ...editParada, latitud: e.target.value })} />
              </label>
              <label>
                <span>Longitud</span>
                <input type="number" step="0.000001" min={-180} max={180} value={editParada.longitud} onChange={(e) => setEditParada({ ...editParada, longitud: e.target.value })} />
              </label>
              <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Guardar parada"}</button>
              <button type="button" className="cancelar" onClick={() => setEditParada(null)}>Cancelar</button>
            </form>
          )}

          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>Orden</th>
                  <th>Parada</th>
                  <th>Dirección</th>
                  <th>Hora</th>
                  <th>Coordenadas</th>
                  {gestionar && <th>Acciones</th>}
                </tr>
              </thead>
              <tbody>
                {paradas.map((pd) => (
                  <tr key={pd.id}>
                    <td>{pd.orden}</td>
                    <td>{pd.nombre}</td>
                    <td>{valor(pd.direccion)}</td>
                    <td>{pd.hora_referencia ? pd.hora_referencia.slice(0, 5) : "—"}</td>
                    <td>{pd.latitud !== null && pd.longitud !== null ? `${pd.latitud}, ${pd.longitud}` : "—"}</td>
                    {gestionar && (
                      <td>
                        <span className="acciones">
                          <button type="button" onClick={() => editarUna(pd)}>Editar</button>
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {!cargandoParadas && paradas.length === 0 && <p className="vacio">Esta ruta aún no tiene paradas.</p>}
            {cargandoParadas && <p className="vacio">Cargando…</p>}
          </div>
            </>
          )}

          {panel === "horarios" && (
            <>
              {gestionarHorarios && (
                <form className="formulario" onSubmit={(e) => void agregarHorario(e)}>
                  <label>
                    <span>Día *</span>
                    <select required value={nuevoHorario.dia_semana} onChange={(e) => setNuevoHorario({ ...nuevoHorario, dia_semana: e.target.value })}>
                      {DIAS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>Salida *</span>
                    <input type="time" required value={nuevoHorario.hora_salida} onChange={(e) => setNuevoHorario({ ...nuevoHorario, hora_salida: e.target.value })} />
                  </label>
                  <label>
                    <span>Llegada estimada</span>
                    <input type="time" value={nuevoHorario.hora_llegada_estimada} onChange={(e) => setNuevoHorario({ ...nuevoHorario, hora_llegada_estimada: e.target.value })} />
                  </label>
                  <label>
                    <span>Vigente desde</span>
                    <input type="date" value={nuevoHorario.vigente_desde} onChange={(e) => setNuevoHorario({ ...nuevoHorario, vigente_desde: e.target.value })} />
                  </label>
                  <label>
                    <span>Vigente hasta</span>
                    <input type="date" value={nuevoHorario.vigente_hasta} onChange={(e) => setNuevoHorario({ ...nuevoHorario, vigente_hasta: e.target.value })} />
                  </label>
                  <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Agregar horario"}</button>
                </form>
              )}

              {editHorario && (
                <form className="formulario edicion" onSubmit={(e) => void guardarHorario(e)}>
                  <p className="ayuda ancho">Editando el horario. Deja vacío un campo opcional para no cambiarlo.</p>
                  <label>
                    <span>Día *</span>
                    <select required value={editHorario.dia_semana} onChange={(e) => setEditHorario({ ...editHorario, dia_semana: e.target.value })}>
                      {DIAS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>Salida *</span>
                    <input type="time" required value={editHorario.hora_salida} onChange={(e) => setEditHorario({ ...editHorario, hora_salida: e.target.value })} />
                  </label>
                  <label>
                    <span>Llegada estimada</span>
                    <input type="time" value={editHorario.hora_llegada_estimada} onChange={(e) => setEditHorario({ ...editHorario, hora_llegada_estimada: e.target.value })} />
                  </label>
                  <label>
                    <span>Vigente desde</span>
                    <input type="date" value={editHorario.vigente_desde} onChange={(e) => setEditHorario({ ...editHorario, vigente_desde: e.target.value })} />
                  </label>
                  <label>
                    <span>Vigente hasta</span>
                    <input type="date" value={editHorario.vigente_hasta} onChange={(e) => setEditHorario({ ...editHorario, vigente_hasta: e.target.value })} />
                  </label>
                  <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Guardar horario"}</button>
                  <button type="button" className="cancelar" onClick={() => setEditHorario(null)}>Cancelar</button>
                </form>
              )}

              <div className="tabla-caja">
                <table>
                  <thead>
                    <tr>
                      <th>Día</th>
                      <th>Salida</th>
                      <th>Llegada</th>
                      <th>Vigencia</th>
                      <th>Estado</th>
                      {gestionarHorarios && <th>Acciones</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {horarios.map((hr) => (
                      <tr key={hr.id}>
                        <td>{diaTexto(hr.dia_semana)}</td>
                        <td>{hr.hora_salida.slice(0, 5)}</td>
                        <td>{hr.hora_llegada_estimada ? hr.hora_llegada_estimada.slice(0, 5) : "—"}</td>
                        <td>{hr.vigente_desde || hr.vigente_hasta ? `${hr.vigente_desde ?? "…"} → ${hr.vigente_hasta ?? "…"}` : "—"}</td>
                        <td>{hr.estado}</td>
                        {gestionarHorarios && (
                          <td>
                            <span className="acciones">
                              <button type="button" onClick={() => editarHorario(hr)}>Editar</button>
                              <SelectorEstado
                                ruta={`/api/horarios/${hr.id}/estado`}
                                actual={hr.estado}
                                estados={["activo", "inactivo"]}
                                ctx={ctxHorarios}
                              />
                            </span>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!cargandoHorarios && horarios.length === 0 && <p className="vacio">Esta ruta aún no tiene horarios.</p>}
                {cargandoHorarios && <p className="vacio">Cargando…</p>}
              </div>
            </>
          )}
        </section>
      )}
    </section>
  );
}

interface EmpresaOpcion {
  id: string;
  razon_social: string;
  capacidades: string[];
}

export function Usuarios(p: PaginaProps) {
  const plataforma = p.sesion.plataforma;
  const puedeGestionar = plataforma || (p.sesion.permisos ?? []).includes("usuarios.gestionar");
  const [empresas, setEmpresas] = useState<OpcionValor[]>([]);
  const [empresaId, setEmpresaId] = useState("");
  const [roles, setRoles] = useState<OpcionValor[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!plataforma) return;
    api<EmpresaOpcion[]>("/api/empresas", { token: p.sesion.token })
      .then((xs) => {
        const ops = xs.map((x) => ({ valor: x.id, etiqueta: x.razon_social }));
        setEmpresas(ops);
        setEmpresaId((actual) => actual || ops[0]?.valor || "");
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) p.onExpira();
        else setError(mensajeError(e));
      });
  }, [plataforma, p.sesion.token, p.onExpira]);

  const consulta = plataforma && empresaId ? `?empresa_id=${encodeURIComponent(empresaId)}` : "";

  useEffect(() => {
    if (plataforma && !empresaId) {
      setRoles([]);
      return;
    }
    api<{ nombre: string; descripcion: string }[]>(`/api/roles${consulta}`, { token: p.sesion.token })
      .then((xs) => setRoles(xs.map((x) => ({ valor: x.nombre, etiqueta: x.nombre.replace(/_/g, " ") }))))
      .catch((e: unknown) => {
        setRoles([]);
        if (e instanceof ApiError && e.status === 401) p.onExpira();
      });
  }, [consulta, plataforma, empresaId, p.sesion.token, p.onExpira]);

  return (
    <div>
      {plataforma && (
        <div className="formulario">
          <label>
            <span>Empresa</span>
            <select value={empresaId} onChange={(e) => setEmpresaId(e.target.value)}>
              <option value="">Seleccione…</option>
              {empresas.map((e) => <option key={e.valor} value={e.valor}>{e.etiqueta}</option>)}
            </select>
          </label>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {plataforma && !empresaId ? (
        <p className="vacio">Selecciona una empresa para administrar sus usuarios.</p>
      ) : (
        <Crud
          key={empresaId || "propia"}
          sesion={p.sesion}
          onExpira={p.onExpira}
          titulo="Usuarios"
          ayuda="Personas con acceso a esta empresa. El rol debe corresponder al tipo de empresa."
          ruta={`/api/usuarios${consulta}`}
          ocultarFormulario={!puedeGestionar}
          cols={[
            { k: "nombre", label: "Nombre" },
            { k: "email", label: "Correo" },
            { k: "roles", label: "Roles" },
            { k: "membresia_estado", label: "Membresía" },
            { k: "estado", label: "Estado" },
          ]}
          campos={[
            { k: "nombre", label: "Nombre", requerido: true, max: 120 },
            { k: "email", label: "Correo", requerido: true, max: 254 },
            { k: "password", label: "Clave inicial (8+)", requerido: true, max: 200 },
            { k: "rol", label: "Rol", tipo: "select", requerido: true, opcionesValor: roles },
          ]}
          armar={(b) => (plataforma ? { ...b, empresa_id: empresaId } : b)}
          mensajeErrorForm={(e) => {
            if (e instanceof ApiError && e.status === 422) return "El rol no corresponde al tipo de empresa.";
            return mensajeError(e);
          }}
          acciones={puedeGestionar ? (f, ctx) => (
            <>
              <SelectorEstado
                ruta={`/api/usuarios/${String(f.id)}/estado`}
                actual={String(f.estado)}
                estados={["activo", "inactivo"]}
                ctx={ctx}
                etiqueta="Estado del usuario"
              />
              <SelectorEstado
                ruta={`/api/usuarios/${String(f.id)}/membresia`}
                actual={String(f.membresia_estado)}
                estados={["activa", "suspendida", "revocada"]}
                ctx={ctx}
                etiqueta="Estado de la membresía"
                extra={plataforma ? { empresa_id: empresaId } : undefined}
              />
            </>
          ) : undefined}
        />
      )}
    </div>
  );
}

interface ServicioFila {
  id: string;
  codigo: string | null;
  tipo: string;
  fecha_servicio: string;
  hora_salida: string;
  estado: string;
  estado_ejecucion: string;
  empresa_cliente_id: string;
  empresa_cliente_nombre: string;
  empresa_transportista_id: string;
  empresa_transportista_nombre: string;
  ruta_id: string | null;
  ruta_nombre: string | null;
  horario_ruta_id: string | null;
  origen_nombre: string | null;
  destino_nombre: string | null;
}

interface RutaOpcion {
  id: string;
  nombre: string;
  empresa_id: string;
}

interface HorarioOpcion {
  id: string;
  dia_semana: number;
  hora_salida: string;
  estado: string;
}

const TIPOS_SERVICIO: OpcionValor[] = [
  { valor: "habitual", etiqueta: "Habitual" },
  { valor: "hora_extra", etiqueta: "Hora extra" },
  { valor: "no_planificado", etiqueta: "No planificado" },
  { valor: "traslado_especial", etiqueta: "Traslado especial" },
];
const tipoTexto = (t: string) => TIPOS_SERVICIO.find((x) => x.valor === t)?.etiqueta ?? t;

const SERVICIO_VACIO = {
  empresa_cliente_id: "",
  empresa_transportista_id: "",
  tipo: "habitual",
  salida: "",
  llegada: "",
  ruta_id: "",
  horario_ruta_id: "",
  codigo: "",
  origen_nombre: "",
  destino_nombre: "",
};

const fechaHora = (iso: string) =>
  new Date(iso).toLocaleString("es-VE", { dateStyle: "short", timeStyle: "short" });

export function Servicios(p: PaginaProps) {
  const plataforma = p.sesion.plataforma;
  const permisos = p.sesion.permisos ?? [];
  const puedeCrear = plataforma || permisos.includes("servicios.gestionar");
  const [filas, setFilas] = useState<ServicioFila[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [form, setForm] = useState(SERVICIO_VACIO);
  const [clientes, setClientes] = useState<OpcionValor[]>([]);
  const [transportistas, setTransportistas] = useState<OpcionValor[]>([]);
  const [rutas, setRutas] = useState<RutaOpcion[]>([]);
  const [horarios, setHorarios] = useState<HorarioOpcion[]>([]);

  const fallo = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) p.onExpira();
    else setError(mensajeError(e));
  };

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setFilas(await api<ServicioFila[]>("/api/servicios", { token: p.sesion.token }));
      setError(null);
    } catch (e) {
      fallo(e);
    } finally {
      setCargando(false);
    }
  }, [p.sesion.token, p.onExpira]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    if (!puedeCrear) return;
    if (plataforma) {
      api<EmpresaOpcion[]>("/api/empresas", { token: p.sesion.token })
        .then((xs) => {
          setClientes(xs.filter((x) => x.capacidades.includes("cliente")).map((x) => ({ valor: x.id, etiqueta: x.razon_social })));
          setTransportistas(xs.filter((x) => x.capacidades.includes("transportista")).map((x) => ({ valor: x.id, etiqueta: x.razon_social })));
        })
        .catch((e: unknown) => {
          setClientes([]);
          setTransportistas([]);
          if (e instanceof ApiError && e.status === 401) p.onExpira();
        });
    } else {
      api<{ id: string; razon_social: string }[]>("/api/clientes", { token: p.sesion.token })
        .then((xs) => setClientes(xs.map((x) => ({ valor: x.id, etiqueta: x.razon_social }))))
        .catch((e: unknown) => {
          setClientes([]);
          if (e instanceof ApiError && e.status === 401) p.onExpira();
        });
    }
    api<RutaOpcion[]>("/api/rutas", { token: p.sesion.token })
      .then(setRutas)
      .catch((e: unknown) => {
        setRutas([]);
        if (e instanceof ApiError && e.status === 401) p.onExpira();
      });
  }, [puedeCrear, plataforma, p.sesion.token, p.onExpira]);

  useEffect(() => {
    if (!form.ruta_id) {
      setHorarios([]);
      return;
    }
    api<HorarioOpcion[]>(`/api/rutas/${form.ruta_id}/horarios`, { token: p.sesion.token })
      .then((xs) => setHorarios(xs.filter((x) => x.estado === "activo")))
      .catch((e: unknown) => {
        setHorarios([]);
        if (e instanceof ApiError && e.status === 401) p.onExpira();
      });
  }, [form.ruta_id, p.sesion.token, p.onExpira]);

  const rutasVisibles = plataforma && form.empresa_transportista_id
    ? rutas.filter((r) => r.empresa_id === form.empresa_transportista_id)
    : rutas;

  async function crear(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    setAviso(null);
    const sinRuta = form.tipo === "no_planificado" || form.tipo === "traslado_especial";
    if (!form.empresa_cliente_id || !form.salida) {
      setError("Selecciona el cliente e indica la salida.");
      return;
    }
    if (plataforma && !form.empresa_transportista_id) {
      setError("Selecciona la empresa transportista.");
      return;
    }
    if (!sinRuta && !form.ruta_id) {
      setError("Selecciona una ruta para este tipo de servicio.");
      return;
    }
    if (!form.ruta_id && (!form.origen_nombre.trim() || !form.destino_nombre.trim())) {
      setError("Indica origen y destino para un servicio sin ruta.");
      return;
    }
    if (form.llegada && new Date(form.llegada) < new Date(form.salida)) {
      setError("La llegada estimada no puede ser anterior a la salida.");
      return;
    }
    setEnviando(true);
    try {
      await api("/api/servicios", {
        method: "POST",
        body: {
          empresa_cliente_id: form.empresa_cliente_id,
          ...(plataforma ? { empresa_transportista_id: form.empresa_transportista_id } : {}),
          tipo: form.tipo,
          fecha_servicio: form.salida.slice(0, 10),
          hora_salida: new Date(form.salida).toISOString(),
          ...(form.llegada ? { hora_llegada_estimada: new Date(form.llegada).toISOString() } : {}),
          ...(form.ruta_id ? { ruta_id: form.ruta_id } : {}),
          ...(form.horario_ruta_id ? { horario_ruta_id: form.horario_ruta_id } : {}),
          ...(form.codigo.trim() ? { codigo: form.codigo.trim() } : {}),
          ...(!form.ruta_id
            ? { origen_nombre: form.origen_nombre.trim(), destino_nombre: form.destino_nombre.trim() }
            : {}),
        },
        token: p.sesion.token,
      });
      setForm({ ...SERVICIO_VACIO, empresa_transportista_id: plataforma ? form.empresa_transportista_id : "" });
      setAviso("Servicio registrado.");
      await cargar();
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  async function cancelar(f: ServicioFila) {
    if (!window.confirm(`¿Cancelar el servicio del ${f.fecha_servicio} para ${f.empresa_cliente_nombre}?`)) return;
    setError(null);
    setAviso(null);
    try {
      await api(`/api/servicios/${f.id}/estado`, { method: "PATCH", body: { estado: "cancelado" }, token: p.sesion.token });
      setAviso("Servicio cancelado.");
      await cargar();
    } catch (e) {
      fallo(e);
    }
  }

  return (
    <section>
      <h2>Servicios</h2>
      <p className="ayuda">
        Servicios planificados entre una transportista y su cliente, con acuerdo vigente.
        {puedeCrear ? " Elige la ruta y, si aplica, el horario habitual." : ""}
      </p>

      {puedeCrear && (
        <form className="formulario" onSubmit={(e) => void crear(e)}>
          {plataforma && (
            <label>
              <span>Empresa transportista *</span>
              <select
                required
                value={form.empresa_transportista_id}
                onChange={(e) => setForm({ ...form, empresa_transportista_id: e.target.value, ruta_id: "", horario_ruta_id: "" })}
              >
                <option value="">Seleccione…</option>
                {transportistas.map((o) => <option key={o.valor} value={o.valor}>{o.etiqueta}</option>)}
              </select>
            </label>
          )}
          <label>
            <span>Cliente *</span>
            <select required value={form.empresa_cliente_id} onChange={(e) => setForm({ ...form, empresa_cliente_id: e.target.value })}>
              <option value="">Seleccione…</option>
              {clientes.map((o) => <option key={o.valor} value={o.valor}>{o.etiqueta}</option>)}
            </select>
          </label>
          <label>
            <span>Tipo *</span>
            <select value={form.tipo} onChange={(e) => setForm({ ...form, tipo: e.target.value })}>
              {TIPOS_SERVICIO.map((o) => <option key={o.valor} value={o.valor}>{o.etiqueta}</option>)}
            </select>
          </label>
          <label>
            <span>Salida *</span>
            <input type="datetime-local" required value={form.salida} onChange={(e) => setForm({ ...form, salida: e.target.value })} />
          </label>
          <label>
            <span>Llegada estimada</span>
            <input type="datetime-local" value={form.llegada} onChange={(e) => setForm({ ...form, llegada: e.target.value })} />
          </label>
          <label>
            <span>Ruta{(form.tipo === "habitual" || form.tipo === "hora_extra") ? " *" : ""}</span>
            <select value={form.ruta_id} onChange={(e) => setForm({ ...form, ruta_id: e.target.value, horario_ruta_id: "" })}>
              <option value="">Sin ruta</option>
              {rutasVisibles.map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
            </select>
          </label>
          {form.ruta_id && (
            <label>
              <span>Horario habitual</span>
              <select value={form.horario_ruta_id} onChange={(e) => setForm({ ...form, horario_ruta_id: e.target.value })}>
                <option value="">Sin horario</option>
                {horarios.map((h) => (
                  <option key={h.id} value={h.id}>{diaTexto(h.dia_semana)} {h.hora_salida.slice(0, 5)}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            <span>Código</span>
            <input maxLength={60} value={form.codigo} onChange={(e) => setForm({ ...form, codigo: e.target.value })} />
          </label>
          {!form.ruta_id && (
            <>
              <label>
                <span>Origen *</span>
                <input required maxLength={200} value={form.origen_nombre} onChange={(e) => setForm({ ...form, origen_nombre: e.target.value })} />
              </label>
              <label>
                <span>Destino *</span>
                <input required maxLength={200} value={form.destino_nombre} onChange={(e) => setForm({ ...form, destino_nombre: e.target.value })} />
              </label>
            </>
          )}
          <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Registrar servicio"}</button>
        </form>
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {aviso && <p className="aviso" role="status">{aviso}</p>}

      <div className="tabla-caja">
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Salida</th>
              <th>Cliente</th>
              {plataforma && <th>Transportista</th>}
              <th>Tipo</th>
              <th>Recorrido</th>
              <th>Estado</th>
              <th>Ejecución</th>
              {puedeCrear && <th>Acciones</th>}
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.id}>
                <td>{f.fecha_servicio}</td>
                <td>{fechaHora(f.hora_salida)}</td>
                <td>{f.empresa_cliente_nombre}</td>
                {plataforma && <td>{f.empresa_transportista_nombre}</td>}
                <td>{tipoTexto(f.tipo)}</td>
                <td>{f.ruta_nombre ?? ([f.origen_nombre, f.destino_nombre].filter(Boolean).join(" → ") || "—")}</td>
                <td>{f.estado}</td>
                <td>{f.estado_ejecucion}</td>
                {puedeCrear && (
                  <td>
                    <span className="acciones">
                      {f.estado !== "cancelado" && (
                        <button type="button" onClick={() => void cancelar(f)}>Cancelar</button>
                      )}
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && filas.length === 0 && <p className="vacio">Aún no hay servicios.</p>}
        {cargando && <p className="vacio">Cargando…</p>}
      </div>
    </section>
  );
}

interface AsignacionFila {
  id: string;
  estado: string;
  propuesta_en: string;
  respondida_en: string | null;
  respuesta_motivo: string | null;
  servicio_id: string;
  codigo: string | null;
  fecha_servicio: string;
  tipo: string;
  hora_salida: string;
  hora_llegada_estimada: string | null;
  servicio_estado: string;
  estado_ejecucion: string;
  origen_nombre: string | null;
  destino_nombre: string | null;
  empresa_cliente_nombre: string;
  ruta_nombre: string | null;
  conductor_transportista_id: string;
  conductor_nombre: string;
  conductor_telefono: string | null;
  licencia_numero: string | null;
  vehiculo_id: string;
  vehiculo_placa: string;
  vehiculo_marca: string | null;
  vehiculo_modelo: string | null;
  vehiculo_capacidad: number;
}

interface ConductorOpcion {
  relacion_id: string;
  empresa_transportista_id: string;
  estado: string;
  nombres: string;
  apellidos: string;
  licencia_vencimiento: string | null;
}

interface VehiculoOpcion {
  id: string;
  empresa_id: string;
  placa: string;
  marca: string | null;
  modelo: string | null;
  capacidad: number;
  estado: string;
}

const ASIGNACION_VACIA = { servicio_id: "", conductor_transportista_id: "", vehiculo_id: "" };
const REASIGNACION_VACIA = { conductor_transportista_id: "", vehiculo_id: "", motivo: "" };

const recorrido = (f: AsignacionFila) =>
  f.ruta_nombre ?? ([f.origen_nombre, f.destino_nombre].filter(Boolean).join(" → ") || "—");

const conductorEtiqueta = (c: ConductorOpcion) => `${c.apellidos}, ${c.nombres}`;
const vehiculoEtiqueta = (v: VehiculoOpcion) =>
  `${v.placa}${v.marca ? ` · ${v.marca}` : ""}${v.modelo ? ` ${v.modelo}` : ""} · ${v.capacidad} puestos`;

export function Asignaciones(p: PaginaProps) {
  const permisos = p.sesion.permisos ?? [];
  const puedeGestionar = p.sesion.plataforma || permisos.includes("asignaciones.gestionar");
  const [filas, setFilas] = useState<AsignacionFila[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [form, setForm] = useState(ASIGNACION_VACIA);
  const [servicios, setServicios] = useState<ServicioFila[]>([]);
  const [conductores, setConductores] = useState<ConductorOpcion[]>([]);
  const [vehiculos, setVehiculos] = useState<VehiculoOpcion[]>([]);
  const [reasignando, setReasignando] = useState<AsignacionFila | null>(null);
  const [reasignarForm, setReasignarForm] = useState(REASIGNACION_VACIA);

  const fallo = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) p.onExpira();
    else setError(mensajeError(e));
  };

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setFilas(await api<AsignacionFila[]>("/api/asignaciones", { token: p.sesion.token }));
      setError(null);
    } catch (e) {
      fallo(e);
    } finally {
      setCargando(false);
    }
  }, [p.sesion.token, p.onExpira]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    if (!puedeGestionar) return;
    api<ServicioFila[]>("/api/servicios", { token: p.sesion.token })
      .then(setServicios)
      .catch(() => setServicios([]));
    api<ConductorOpcion[]>("/api/conductores", { token: p.sesion.token })
      .then((xs) => setConductores(xs.filter((x) => x.estado === "activo")))
      .catch(() => setConductores([]));
    api<VehiculoOpcion[]>("/api/vehiculos", { token: p.sesion.token })
      .then((xs) => setVehiculos(xs.filter((x) => x.estado === "activo")))
      .catch(() => setVehiculos([]));
  }, [puedeGestionar, p.sesion.token]);

  const conAsignacionVigente = new Set(
    filas.filter((a) => a.estado === "pendiente" || a.estado === "aceptada").map((a) => a.servicio_id),
  );
  const serviciosDisponibles = servicios.filter(
    (s) => s.estado === "planificado" && !conAsignacionVigente.has(s.id),
  );
  const servicioElegido = servicios.find((s) => s.id === form.servicio_id);

  const conductoresVisibles = servicioElegido
    ? conductores.filter((c) => c.empresa_transportista_id === servicioElegido.empresa_transportista_id)
    : conductores;
  const vehiculosVisibles = servicioElegido
    ? vehiculos.filter((v) => v.empresa_id === servicioElegido.empresa_transportista_id)
    : vehiculos;

  async function proponer(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    setAviso(null);
    if (!form.servicio_id || !form.conductor_transportista_id || !form.vehiculo_id) {
      setError("Selecciona el servicio, el conductor y el vehículo.");
      return;
    }
    setEnviando(true);
    try {
      await api("/api/asignaciones", { method: "POST", body: form, token: p.sesion.token });
      setForm(ASIGNACION_VACIA);
      setAviso("Asignación propuesta. El conductor debe aceptarla.");
      await cargar();
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  async function cancelar(f: AsignacionFila) {
    const motivo = window.prompt(`Motivo para cancelar la asignación de ${f.conductor_nombre} (opcional)`);
    if (motivo === null) return;
    setError(null);
    setAviso(null);
    try {
      await api(`/api/asignaciones/${f.id}/cancelar`, {
        method: "PATCH",
        body: motivo.trim() ? { motivo: motivo.trim() } : {},
        token: p.sesion.token,
      });
      setAviso("Asignación cancelada.");
      await cargar();
    } catch (e) {
      fallo(e);
    }
  }

  function iniciarReasignacion(f: AsignacionFila) {
    setReasignando(f);
    setReasignarForm({
      conductor_transportista_id: f.conductor_transportista_id,
      vehiculo_id: f.vehiculo_id,
      motivo: "",
    });
    setError(null);
    setAviso(null);
  }

  async function reasignar(ev: FormEvent) {
    ev.preventDefault();
    if (!reasignando) return;
    setError(null);
    setAviso(null);
    setEnviando(true);
    try {
      await api(`/api/asignaciones/${reasignando.id}/reasignar`, {
        method: "PATCH",
        body: {
          conductor_transportista_id: reasignarForm.conductor_transportista_id,
          vehiculo_id: reasignarForm.vehiculo_id,
          ...(reasignarForm.motivo.trim() ? { motivo: reasignarForm.motivo.trim() } : {}),
        },
        token: p.sesion.token,
      });
      setAviso("Reasignación propuesta. El nuevo conductor debe aceptarla.");
      setReasignando(null);
      await cargar();
    } catch (e) {
      fallo(e);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <section>
      <h2>Asignaciones</h2>
      <p className="ayuda">
        Propón un conductor y un vehículo para cada servicio. El conductor confirma desde su cuenta y solo
        entonces el servicio queda asignado.
      </p>

      {puedeGestionar && (
        <form className="formulario" onSubmit={(e) => void proponer(e)}>
          <label>
            <span>Servicio *</span>
            <select
              required
              value={form.servicio_id}
              onChange={(e) => setForm({ ...ASIGNACION_VACIA, servicio_id: e.target.value })}
            >
              <option value="">Seleccione…</option>
              {serviciosDisponibles.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fecha_servicio} · {fechaHora(s.hora_salida)} · {s.empresa_cliente_nombre} · {s.ruta_nombre ?? ([s.origen_nombre, s.destino_nombre].filter(Boolean).join(" → ") || "sin recorrido")}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Conductor *</span>
            <select
              required
              value={form.conductor_transportista_id}
              onChange={(e) => setForm({ ...form, conductor_transportista_id: e.target.value })}
            >
              <option value="">Seleccione…</option>
              {conductoresVisibles.map((c) => <option key={c.relacion_id} value={c.relacion_id}>{conductorEtiqueta(c)}</option>)}
            </select>
          </label>
          <label>
            <span>Vehículo *</span>
            <select required value={form.vehiculo_id} onChange={(e) => setForm({ ...form, vehiculo_id: e.target.value })}>
              <option value="">Seleccione…</option>
              {vehiculosVisibles.map((v) => <option key={v.id} value={v.id}>{vehiculoEtiqueta(v)}</option>)}
            </select>
          </label>
          <button type="submit" disabled={enviando || serviciosDisponibles.length === 0}>
            {enviando ? "Guardando…" : "Proponer asignación"}
          </button>
          {serviciosDisponibles.length === 0 && (
            <p className="ayuda ancho">No hay servicios planificados sin asignación vigente.</p>
          )}
        </form>
      )}

      {reasignando && (
        <form className="formulario edicion" onSubmit={(e) => void reasignar(e)}>
          <p className="ayuda ancho">
            Reasignar el servicio del {reasignando.fecha_servicio} ({reasignando.empresa_cliente_nombre}).
            La propuesta anterior queda en el historial.
          </p>
          <label>
            <span>Nuevo conductor *</span>
            <select
              required
              value={reasignarForm.conductor_transportista_id}
              onChange={(e) => setReasignarForm({ ...reasignarForm, conductor_transportista_id: e.target.value })}
            >
              <option value="">Seleccione…</option>
              {conductoresVisibles.map((c) => <option key={c.relacion_id} value={c.relacion_id}>{conductorEtiqueta(c)}</option>)}
            </select>
          </label>
          <label>
            <span>Nuevo vehículo *</span>
            <select
              required
              value={reasignarForm.vehiculo_id}
              onChange={(e) => setReasignarForm({ ...reasignarForm, vehiculo_id: e.target.value })}
            >
              <option value="">Seleccione…</option>
              {vehiculosVisibles.map((v) => <option key={v.id} value={v.id}>{vehiculoEtiqueta(v)}</option>)}
            </select>
          </label>
          <label>
            <span>Motivo</span>
            <input maxLength={300} value={reasignarForm.motivo} onChange={(e) => setReasignarForm({ ...reasignarForm, motivo: e.target.value })} />
          </label>
          <button type="submit" disabled={enviando}>{enviando ? "Guardando…" : "Confirmar reasignación"}</button>
          <button type="button" className="cancelar" onClick={() => setReasignando(null)}>Cancelar</button>
        </form>
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {aviso && <p className="aviso" role="status">{aviso}</p>}

      <div className="tabla-caja">
        <table>
          <thead>
            <tr>
              <th>Servicio</th>
              <th>Cliente</th>
              <th>Recorrido</th>
              <th>Conductor</th>
              <th>Vehículo</th>
              <th>Estado</th>
              <th>Propuesta</th>
              <th>Respuesta</th>
              {puedeGestionar && <th>Acciones</th>}
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.id}>
                <td>{f.fecha_servicio} · {fechaHora(f.hora_salida)}</td>
                <td>{f.empresa_cliente_nombre}</td>
                <td>{recorrido(f)}</td>
                <td>{f.conductor_nombre}</td>
                <td>{f.vehiculo_placa}</td>
                <td>{f.estado}</td>
                <td>{fechaHora(f.propuesta_en)}</td>
                <td>
                  {f.respondida_en
                    ? `${f.estado} · ${fechaHora(f.respondida_en)}${f.respuesta_motivo ? ` · ${f.respuesta_motivo}` : ""}`
                    : "Sin respuesta"}
                </td>
                {puedeGestionar && (
                  <td>
                    <span className="acciones">
                      {(f.estado === "pendiente" || f.estado === "aceptada") && (
                        <>
                          <button type="button" onClick={() => iniciarReasignacion(f)}>Reasignar</button>
                          <button type="button" onClick={() => void cancelar(f)}>Cancelar</button>
                        </>
                      )}
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && filas.length === 0 && <p className="vacio">Aún no hay asignaciones.</p>}
        {cargando && <p className="vacio">Cargando…</p>}
      </div>
    </section>
  );
}

export function MisServicios(p: PaginaProps) {
  const [filas, setFilas] = useState<AsignacionFila[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [respondiendo, setRespondiendo] = useState<string | null>(null);

  const fallo = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) p.onExpira();
    else setError(mensajeError(e));
  };

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setFilas(await api<AsignacionFila[]>("/api/conductor/asignaciones", { token: p.sesion.token }));
      setError(null);
    } catch (e) {
      fallo(e);
    } finally {
      setCargando(false);
    }
  }, [p.sesion.token, p.onExpira]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  async function responder(f: AsignacionFila, aceptar: boolean) {
    let motivo: string | undefined;
    if (!aceptar) {
      const r = window.prompt("Indica el motivo del rechazo");
      if (r === null) return;
      if (!r.trim()) {
        setError("El rechazo requiere un motivo.");
        return;
      }
      motivo = r.trim();
    }
    setRespondiendo(f.id);
    setError(null);
    setAviso(null);
    try {
      await api(`/api/asignaciones/${f.id}/responder`, {
        method: "PATCH",
        body: aceptar ? { aceptar: true } : { aceptar: false, motivo },
        token: p.sesion.token,
      });
      setAviso(aceptar ? "Servicio aceptado." : "Servicio rechazado; se registró una incidencia.");
      await cargar();
    } catch (e) {
      fallo(e);
    } finally {
      setRespondiendo(null);
    }
  }

  return (
    <section>
      <h2>Mis servicios</h2>
      <p className="ayuda">
        Servicios que tu transportista te propuso. Acepta o rechaza cada propuesta; al rechazar se crea una
        incidencia para la empresa.
      </p>

      {error && <p className="error" role="alert">{error}</p>}
      {aviso && <p className="aviso" role="status">{aviso}</p>}

      <div className="tabla-caja">
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Salida</th>
              <th>Cliente</th>
              <th>Recorrido</th>
              <th>Vehículo</th>
              <th>Estado</th>
              <th>Respuesta</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.id}>
                <td>{f.fecha_servicio}</td>
                <td>{fechaHora(f.hora_salida)}{f.hora_llegada_estimada ? ` → ${fechaHora(f.hora_llegada_estimada)}` : ""}</td>
                <td>{f.empresa_cliente_nombre}</td>
                <td>{recorrido(f)}</td>
                <td>{f.vehiculo_placa}</td>
                <td>{f.estado}</td>
                <td>{f.respondida_en ? `${fechaHora(f.respondida_en)}${f.respuesta_motivo ? ` · ${f.respuesta_motivo}` : ""}` : "Sin respuesta"}</td>
                <td>
                  <span className="acciones">
                    {f.estado === "pendiente" && (
                      <>
                        <button type="button" disabled={respondiendo === f.id} onClick={() => void responder(f, true)}>Aceptar</button>
                        <button type="button" disabled={respondiendo === f.id} onClick={() => void responder(f, false)}>Rechazar</button>
                      </>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && filas.length === 0 && <p className="vacio">No tienes servicios asignados.</p>}
        {cargando && <p className="vacio">Cargando…</p>}
      </div>
    </section>
  );
}

export function Acuerdos(p: PaginaProps) {
  const plataforma = p.sesion.plataforma;
  const permisos = p.sesion.permisos ?? [];
  const gestionaPropios = permisos.includes("acuerdos.gestionar_propios");
  const puedeCrear = plataforma || gestionaPropios;
  const puedeCambiar = plataforma || permisos.includes("acuerdos.gestionar") || gestionaPropios;
  const [transportistas, setTransportistas] = useState<OpcionValor[]>([]);
  const [clientes, setClientes] = useState<OpcionValor[]>([]);

  useEffect(() => {
    if (!plataforma) return;
    api<EmpresaOpcion[]>("/api/empresas", { token: p.sesion.token })
      .then((xs) => {
        setTransportistas(xs.filter((x) => x.capacidades.includes("transportista")).map((x) => ({ valor: x.id, etiqueta: x.razon_social })));
        setClientes(xs.filter((x) => x.capacidades.includes("cliente")).map((x) => ({ valor: x.id, etiqueta: x.razon_social })));
      })
      .catch(() => {
        setTransportistas([]);
        setClientes([]);
      });
  }, [plataforma, p.sesion.token]);

  useEffect(() => {
    if (plataforma || !puedeCrear) return;
    api<{ id: string; razon_social: string; gestionable: boolean }[]>("/api/clientes", { token: p.sesion.token })
      .then((xs) => setClientes(xs.filter((x) => x.gestionable).map((x) => ({ valor: x.id, etiqueta: x.razon_social }))))
      .catch(() => setClientes([]));
  }, [plataforma, puedeCrear, p.sesion.token]);

  const explicarError = (e: unknown) => {
    if (e instanceof ApiError) {
      if (e.status === 403) {
        return plataforma
          ? "Solo la plataforma puede crear o cambiar acuerdos."
          : "Solo puedes crear acuerdos de los clientes que registró tu transportista.";
      }
      if (e.status === 409) return "Ya existe un acuerdo vigente para esa pareja de empresas.";
      if (e.status === 422) {
        return "La empresa elegida no tiene la capacidad requerida (cliente o transportista) o las fechas no son válidas.";
      }
    }
    return mensajeError(e);
  };

  const campoTransportista: Campo = {
    k: "empresa_transportista_id",
    label: "Empresa transportista",
    tipo: "select",
    requerido: true,
    opcionesValor: transportistas,
  };
  const camposAcuerdo: Campo[] = [
    { k: "empresa_cliente_id", label: "Empresa cliente", tipo: "select", requerido: true, opcionesValor: clientes },
    ...(plataforma ? [campoTransportista] : []),
    { k: "referencia", label: "Referencia", max: 200 },
    { k: "vigente_desde", label: "Vigente desde", tipo: "date" },
    { k: "vigente_hasta", label: "Vigente hasta", tipo: "date" },
  ];

  return (
    <Crud
      sesion={p.sesion}
      onExpira={p.onExpira}
      titulo="Acuerdos"
      ayuda={plataforma
        ? "Relación entre una empresa cliente y una transportista. La plataforma asigna cualquier pareja y cambia su estado."
        : "Acuerdos entre tu transportista y sus clientes. Solo puedes crear acuerdos de los clientes que registró tu empresa."}
      ruta="/api/acuerdos"
      ocultarFormulario={!puedeCrear}
      mensajeErrorForm={explicarError}
      cols={[
        { k: "empresa_cliente_nombre", label: "Cliente" },
        { k: "empresa_transportista_nombre", label: "Transportista" },
        { k: "referencia", label: "Referencia" },
        { k: "vigente_desde", label: "Desde" },
        { k: "vigente_hasta", label: "Hasta" },
        { k: "estado", label: "Estado" },
      ]}
      campos={camposAcuerdo}
      armar={plataforma ? undefined : (b) => ({ ...b, empresa_transportista_id: p.sesion.empresa_id })}
      acciones={puedeCambiar ? (f, ctx) => (
        <SelectorEstado
          ruta={`/api/acuerdos/${String(f.id)}/estado`}
          actual={String(f.estado)}
          estados={["vigente", "suspendido", "terminado"]}
          ctx={ctx}
          alError={explicarError}
        />
      ) : undefined}
    />
  );
}

interface SolicitudServicioFila {
  id: string;
  empresa_cliente_nombre: string;
  empresa_transportista_nombre: string;
  acuerdo_id: string;
  tipo: string;
  fecha_servicio: string;
  hora_salida: string;
  hora_llegada_estimada: string | null;
  origen_nombre: string;
  destino_nombre: string;
  pasajeros_cantidad: number;
  notas: string | null;
  estado: string;
  motivo_decision: string | null;
  servicio_id: string | null;
}

interface AcuerdoSolicitudOpcion {
  acuerdo_id: string;
  empresa_transportista_id: string;
  empresa_transportista_nombre: string;
}

const SOLICITUD_VACIA = {
  acuerdo_id: "",
  tipo: "no_planificado",
  salida: "",
  llegada: "",
  origen_nombre: "",
  destino_nombre: "",
  pasajeros_cantidad: "1",
  notas: "",
};

export function SolicitudesServicio(p: PaginaProps) {
  const permisos = p.sesion.permisos ?? [];
  const puedeSolicitar = permisos.includes("solicitudes_servicio.crear");
  const puedeGestionar = permisos.includes("solicitudes_servicio.gestionar");
  const [filas, setFilas] = useState<SolicitudServicioFila[]>([]);
  const [acuerdos, setAcuerdos] = useState<AcuerdoSolicitudOpcion[]>([]);
  const [rutas, setRutas] = useState<RutaOpcion[]>([]);
  const [form, setForm] = useState(SOLICITUD_VACIA);
  const [rutasPorSolicitud, setRutasPorSolicitud] = useState<Record<string, string>>({});
  const [cargando, setCargando] = useState(true);
  const [ocupada, setOcupada] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const fallo = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) p.onExpira();
    else setError(mensajeError(e));
  };

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setFilas(await api<SolicitudServicioFila[]>("/api/solicitudes-servicio", { token: p.sesion.token }));
      setError(null);
    } catch (e) {
      fallo(e);
    } finally {
      setCargando(false);
    }
  }, [p.sesion.token, p.onExpira]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    if (puedeSolicitar) {
      api<AcuerdoSolicitudOpcion[]>("/api/solicitudes-servicio/acuerdos", { token: p.sesion.token })
        .then(setAcuerdos)
        .catch(fallo);
    }
    if (puedeGestionar) {
      api<RutaOpcion[]>("/api/rutas", { token: p.sesion.token })
        .then(setRutas)
        .catch(fallo);
    }
  }, [puedeSolicitar, puedeGestionar, p.sesion.token, p.onExpira]);

  async function solicitar(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    setAviso(null);
    if (form.llegada && new Date(form.llegada) < new Date(form.salida)) {
      setError("La llegada estimada no puede ser anterior a la salida.");
      return;
    }
    setOcupada("crear");
    try {
      await api("/api/solicitudes-servicio", {
        method: "POST",
        token: p.sesion.token,
        body: {
          acuerdo_id: form.acuerdo_id,
          tipo: form.tipo,
          fecha_servicio: form.salida.slice(0, 10),
          hora_salida: new Date(form.salida).toISOString(),
          ...(form.llegada ? { hora_llegada_estimada: new Date(form.llegada).toISOString() } : {}),
          origen_nombre: form.origen_nombre.trim(),
          destino_nombre: form.destino_nombre.trim(),
          pasajeros_cantidad: Number(form.pasajeros_cantidad),
          ...(form.notas.trim() ? { notas: form.notas.trim() } : {}),
        },
      });
      setForm(SOLICITUD_VACIA);
      setAviso("Solicitud enviada al transportista.");
      await cargar();
    } catch (e) {
      fallo(e);
    } finally {
      setOcupada(null);
    }
  }

  async function decidir(f: SolicitudServicioFila, estado: "aceptada" | "rechazada") {
    const motivo = estado === "rechazada"
      ? window.prompt("Indica el motivo del rechazo:")?.trim()
      : undefined;
    if (estado === "rechazada" && !motivo) return;
    setError(null);
    setAviso(null);
    setOcupada(f.id);
    try {
      await api(`/api/solicitudes-servicio/${f.id}/decision`, {
        method: "PATCH",
        token: p.sesion.token,
        body: { estado, ...(motivo ? { motivo } : {}) },
      });
      setAviso(estado === "aceptada" ? "Solicitud aceptada; completa su planificación." : "Solicitud rechazada.");
      await cargar();
    } catch (e) {
      fallo(e);
    } finally {
      setOcupada(null);
    }
  }

  async function crearServicio(f: SolicitudServicioFila) {
    const rutaId = rutasPorSolicitud[f.id] || undefined;
    if (!rutaId && !["no_planificado", "traslado_especial"].includes(f.tipo)) {
      setError("Selecciona una ruta para planificar este tipo de servicio.");
      return;
    }
    setError(null);
    setAviso(null);
    setOcupada(f.id);
    try {
      await api(`/api/solicitudes-servicio/${f.id}/crear-servicio`, {
        method: "POST",
        token: p.sesion.token,
        body: rutaId ? { ruta_id: rutaId } : {},
      });
      setAviso("Servicio creado y vinculado a la solicitud.");
      await cargar();
    } catch (e) {
      fallo(e);
    } finally {
      setOcupada(null);
    }
  }

  return (
    <section>
      <h2>Solicitudes de transporte</h2>
      <p className="ayuda">
        El cliente solicita traslados bajo un acuerdo; la transportista conserva la decisión y planificación operativa.
      </p>

      {puedeSolicitar && (
        <form className="formulario" onSubmit={(e) => void solicitar(e)}>
          <label>
            <span>Acuerdo / transportista *</span>
            <select required value={form.acuerdo_id} onChange={(e) => setForm({ ...form, acuerdo_id: e.target.value })}>
              <option value="">Seleccione…</option>
              {acuerdos.map((a) => (
                <option key={a.acuerdo_id} value={a.acuerdo_id}>{a.empresa_transportista_nombre}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Tipo solicitado *</span>
            <select required value={form.tipo} onChange={(e) => setForm({ ...form, tipo: e.target.value })}>
              {TIPOS_SERVICIO.map((t) => <option key={t.valor} value={t.valor}>{t.etiqueta}</option>)}
            </select>
          </label>
          <label>
            <span>Salida solicitada *</span>
            <input type="datetime-local" required value={form.salida} onChange={(e) => setForm({ ...form, salida: e.target.value })} />
          </label>
          <label>
            <span>Llegada estimada</span>
            <input type="datetime-local" value={form.llegada} onChange={(e) => setForm({ ...form, llegada: e.target.value })} />
          </label>
          <label>
            <span>Origen *</span>
            <input required maxLength={200} value={form.origen_nombre} onChange={(e) => setForm({ ...form, origen_nombre: e.target.value })} />
          </label>
          <label>
            <span>Destino *</span>
            <input required maxLength={200} value={form.destino_nombre} onChange={(e) => setForm({ ...form, destino_nombre: e.target.value })} />
          </label>
          <label>
            <span>Pasajeros *</span>
            <input type="number" min={1} max={10000} required value={form.pasajeros_cantidad} onChange={(e) => setForm({ ...form, pasajeros_cantidad: e.target.value })} />
          </label>
          <label className="ancho">
            <span>Notas operativas</span>
            <input maxLength={2000} value={form.notas} onChange={(e) => setForm({ ...form, notas: e.target.value })} />
          </label>
          <button type="submit" disabled={ocupada === "crear" || acuerdos.length === 0}>
            {ocupada === "crear" ? "Enviando…" : "Enviar solicitud"}
          </button>
          {acuerdos.length === 0 && <p className="vacio ancho">No hay acuerdos vigentes disponibles para solicitar.</p>}
        </form>
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {aviso && <p className="aviso" role="status">{aviso}</p>}

      <div className="tabla-caja">
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Salida</th>
              {puedeGestionar && <th>Cliente</th>}
              <th>Transportista</th>
              <th>Recorrido</th>
              <th>Pasajeros</th>
              <th>Estado</th>
              {puedeGestionar && <th>Acciones</th>}
            </tr>
          </thead>
          <tbody>
            {filas.map((f) => (
              <tr key={f.id}>
                <td>{f.fecha_servicio}</td>
                <td>{fechaHora(f.hora_salida)}</td>
                {puedeGestionar && <td>{f.empresa_cliente_nombre}</td>}
                <td>{f.empresa_transportista_nombre}</td>
                <td>{f.origen_nombre} → {f.destino_nombre}</td>
                <td>{f.pasajeros_cantidad}</td>
                <td>{f.estado}{f.motivo_decision ? `: ${f.motivo_decision}` : ""}</td>
                {puedeGestionar && (
                  <td>
                    <span className="acciones">
                      {f.estado === "pendiente" && (
                        <>
                          <button type="button" disabled={ocupada === f.id} onClick={() => void decidir(f, "aceptada")}>Aceptar</button>
                          <button type="button" className="cancelar" disabled={ocupada === f.id} onClick={() => void decidir(f, "rechazada")}>Rechazar</button>
                        </>
                      )}
                      {f.estado === "aceptada" && (
                        <>
                          {!["no_planificado", "traslado_especial"].includes(f.tipo) && (
                            <select
                              aria-label={`Ruta para solicitud del ${f.fecha_servicio}`}
                              value={rutasPorSolicitud[f.id] ?? ""}
                              onChange={(e) => setRutasPorSolicitud({ ...rutasPorSolicitud, [f.id]: e.target.value })}
                            >
                              <option value="">Seleccione ruta…</option>
                              {rutas.map((r) => <option key={r.id} value={r.id}>{r.nombre}</option>)}
                            </select>
                          )}
                          <button type="button" disabled={ocupada === f.id} onClick={() => void crearServicio(f)}>Crear servicio</button>
                        </>
                      )}
                      {f.estado === "convertida" && f.servicio_id && <span>Servicio creado</span>}
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && filas.length === 0 && <p className="vacio">Aún no hay solicitudes.</p>}
        {cargando && <p className="vacio">Cargando…</p>}
      </div>
    </section>
  );
}
