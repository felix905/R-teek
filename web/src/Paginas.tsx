import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, mensajeError, type Sesion } from "./api";

type Fila = Record<string, string | number | boolean | null>;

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
  acciones?: (f: Fila, ctx: CtxAccion) => ReactNode;
}

function valor(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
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
                      {puedeEditar && (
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
  ruta: string; actual: string; estados: string[]; ctx: CtxAccion; alError?: (e: unknown) => string;
}) {
  async function cambiar(nuevo: string) {
    try {
      await api(p.ruta, { method: "PATCH", body: { estado: nuevo }, token: p.ctx.token });
      p.ctx.recargar();
    } catch (e) {
      p.ctx.aviso((p.alError ?? mensajeError)(e));
    }
  }
  return (
    <select aria-label="Cambiar estado" value={p.actual} onChange={(e) => void cambiar(e.target.value)}>
      {p.estados.map((s) => <option key={s} value={s}>{s}</option>)}
    </select>
  );
}

export function Empresas(p: PaginaProps) {
  return (
    <Crud
      {...p}
      titulo="Empresas"
      ayuda="Empresas clientes y transportistas de la plataforma. Solo el administrador general puede crearlas."
      ruta="/api/empresas"
      cols={[
        { k: "razon_social", label: "Razón social" },
        { k: "identificador_fiscal", label: "Identificador fiscal" },
        { k: "pais", label: "País" },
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
    />
  );
}

export function Empleados(p: PaginaProps) {
  return (
    <Crud
      {...p}
      titulo="Empleados"
      ayuda="Personas de tu empresa que usan el transporte. Cada empleado recibe un código QR único."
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
          <button
            type="button"
            onClick={() => {
              api<{ qr_token: string }>(`/api/empleados/${String(f.id)}/qr/renovar`, { method: "POST", token: ctx.token })
                .then((r) => ctx.aviso(`Nuevo QR (se muestra una sola vez): ${r.qr_token}`))
                .catch((e: unknown) => ctx.aviso(mensajeError(e)));
            }}
          >
            Renovar QR
          </button>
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

interface EmpresaOpcion {
  id: string;
  razon_social: string;
}

export function Acuerdos(p: PaginaProps) {
  const [empresas, setEmpresas] = useState<OpcionValor[]>([]);

  useEffect(() => {
    api<EmpresaOpcion[]>("/api/empresas", { token: p.sesion.token })
      .then((xs) => setEmpresas(xs.map((x) => ({ valor: x.id, etiqueta: x.razon_social }))))
      .catch(() => setEmpresas([]));
  }, [p.sesion.token]);

  const soloPlataforma = p.sesion.plataforma;
  const explicarError = (e: unknown) => {
    if (e instanceof ApiError) {
      if (e.status === 403) return "Solo la plataforma puede crear o cambiar acuerdos.";
      if (e.status === 409) return "Ya existe un acuerdo vigente para esa pareja de empresas.";
      if (e.status === 422) {
        return "La empresa elegida no tiene la capacidad requerida (cliente o transportista) o las fechas no son válidas.";
      }
    }
    return mensajeError(e);
  };

  return (
    <Crud
      sesion={p.sesion}
      onExpira={p.onExpira}
      titulo="Acuerdos"
      ayuda="Relación entre una empresa cliente y una transportista. Solo la plataforma crea acuerdos y cambia su estado."
      ruta="/api/acuerdos"
      ocultarFormulario={!soloPlataforma}
      mensajeErrorForm={explicarError}
      cols={[
        { k: "empresa_cliente_nombre", label: "Cliente" },
        { k: "empresa_transportista_nombre", label: "Transportista" },
        { k: "referencia", label: "Referencia" },
        { k: "vigente_desde", label: "Desde" },
        { k: "vigente_hasta", label: "Hasta" },
        { k: "estado", label: "Estado" },
      ]}
      campos={[
        { k: "empresa_cliente_id", label: "Empresa cliente", tipo: "select", requerido: true, opcionesValor: empresas },
        { k: "empresa_transportista_id", label: "Empresa transportista", tipo: "select", requerido: true, opcionesValor: empresas },
        { k: "referencia", label: "Referencia", max: 200 },
        { k: "vigente_desde", label: "Vigente desde", tipo: "date" },
        { k: "vigente_hasta", label: "Vigente hasta", tipo: "date" },
      ]}
      acciones={soloPlataforma ? (f, ctx) => (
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
