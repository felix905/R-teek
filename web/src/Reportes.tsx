import { useState } from "react";
import { ApiError, descargarArchivo, mensajeError, type Sesion } from "./api";

function hoyLocal() {
  const ahora = new Date();
  return [
    ahora.getFullYear(),
    String(ahora.getMonth() + 1).padStart(2, "0"),
    String(ahora.getDate()).padStart(2, "0"),
  ].join("-");
}

export function Reportes(p: { sesion: Sesion; onExpira: () => void }) {
  const hoy = hoyLocal();
  const [desde, setDesde] = useState(hoy);
  const [hasta, setHasta] = useState(hoy);
  const [servicioId, setServicioId] = useState("");
  const [rutaId, setRutaId] = useState("");
  const [conductorId, setConductorId] = useState("");
  const [vehiculoId, setVehiculoId] = useState("");
  const [tipo, setTipo] = useState("");
  const [formato, setFormato] = useState<"xlsx" | "pdf" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function descargar(tipoArchivo: "xlsx" | "pdf") {
    if (desde > hasta) {
      setError("La fecha inicial no puede ser posterior a la fecha final.");
      return;
    }
    const parametros = new URLSearchParams({ desde, hasta });
    for (const [k, v] of [
      ["servicio_id", servicioId],
      ["ruta_id", rutaId],
      ["conductor_transportista_id", conductorId],
      ["vehiculo_id", vehiculoId],
      ["tipo", tipo],
    ]) {
      if (v.trim()) parametros.set(k, v.trim());
    }
    setFormato(tipoArchivo);
    setError(null);
    try {
      await descargarArchivo(`/api/reportes/operacion.${tipoArchivo}?${parametros.toString()}`, p.sesion.token);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) p.onExpira();
      else if (e instanceof ApiError && e.codigo === "rango_fechas_invalido") {
        setError("La fecha inicial no puede ser posterior a la fecha final.");
      } else {
        setError(mensajeError(e));
      }
    } finally {
      setFormato(null);
    }
  }

  return (
    <section className="reportes">
      <h2>Reportes operativos</h2>
      <p className="ayuda">
        El reporte incluye únicamente los servicios visibles para tu empresa y
        registra cada exportación en la auditoría.
      </p>
      <form className="formulario" onSubmit={(e) => e.preventDefault()}>
        <label>
          <span>Desde</span>
          <input type="date" required value={desde} onChange={(e) => setDesde(e.target.value)} />
        </label>
        <label>
          <span>Hasta</span>
          <input type="date" required value={hasta} onChange={(e) => setHasta(e.target.value)} />
        </label>
        <label>
          <span>ID de servicio (opcional)</span>
          <input maxLength={36} value={servicioId} onChange={(e) => setServicioId(e.target.value)} />
        </label>
        <label>
          <span>ID de ruta (opcional)</span>
          <input maxLength={36} value={rutaId} onChange={(e) => setRutaId(e.target.value)} />
        </label>
        <label>
          <span>ID de conductor (opcional)</span>
          <input maxLength={36} value={conductorId} onChange={(e) => setConductorId(e.target.value)} />
        </label>
        <label>
          <span>ID de vehículo (opcional)</span>
          <input maxLength={36} value={vehiculoId} onChange={(e) => setVehiculoId(e.target.value)} />
        </label>
        <label>
          <span>Tipo de servicio</span>
          <select value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="">Todos</option>
            <option value="habitual">Habitual</option>
            <option value="hora_extra">Hora extra</option>
            <option value="no_planificado">No planificado</option>
            <option value="traslado_especial">Traslado especial</option>
          </select>
        </label>
        <div className="reportes-acciones">
          <button type="button" disabled={formato !== null} onClick={() => void descargar("xlsx")}>
            {formato === "xlsx" ? "Preparando Excel…" : "Exportar a Excel"}
          </button>
          <button type="button" disabled={formato !== null} onClick={() => void descargar("pdf")}>
            {formato === "pdf" ? "Preparando PDF…" : "Exportar a PDF"}
          </button>
        </div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
