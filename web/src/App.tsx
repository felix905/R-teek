import { useCallback, useEffect, useState } from "react";
import "./App.css";

type HealthResponse = {
  estado: "ok" | "error";
  base: "ok" | "error" | "no_configurada";
};

type HealthStatus = {
  backend: "cargando" | "ok" | "error";
  database: "cargando" | "ok" | "error" | "no configurada";
};

const initialStatus: HealthStatus = {
  backend: "cargando",
  database: "cargando",
};

function isHealthResponse(value: unknown): value is HealthResponse {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const response = value as Record<string, unknown>;
  return (
    (response.estado === "ok" || response.estado === "error") &&
    (response.base === "ok" ||
      response.base === "error" ||
      response.base === "no_configurada")
  );
}

export default function App() {
  const [status, setStatus] = useState<HealthStatus>(initialStatus);

  const checkHealth = useCallback(async () => {
    setStatus(initialStatus);

    try {
      const response = await fetch("/api/salud");
      if (!response.ok) {
        throw new Error();
      }

      const result: unknown = await response.json();
      if (!isHealthResponse(result)) {
        throw new Error();
      }

      setStatus({
        backend: result.estado,
        database:
          result.base === "no_configurada"
            ? "no configurada"
            : result.base,
      });
    } catch {
      setStatus({ backend: "error", database: "error" });
    }
  }, []);

  useEffect(() => {
    void checkHealth();
  }, [checkHealth]);

  return (
    <main className="page">
      <section className="status-card" aria-labelledby="page-title">
        <div className="brand-mark" aria-hidden="true">
          PB
        </div>
        <p className="eyebrow">PB Transporte</p>
        <h1 id="page-title">Estado del sistema</h1>
        <p className="intro">Estado actual de los servicios.</p>

        <div
          className="status-list"
          aria-live="polite"
          aria-busy={status.backend === "cargando"}
        >
          <StatusRow label="Backend" value={status.backend} />
          <StatusRow label="Base de datos" value={status.database} />
        </div>

        <button className="retry-button" type="button" onClick={checkHealth}>
          Reintentar
        </button>
      </section>
    </main>
  );
}

function StatusRow({
  label,
  value,
}: {
  label: string;
  value: HealthStatus["backend"] | HealthStatus["database"];
}) {
  const isLoading = value === "cargando";
  const isOk = value === "ok";
  const isError = value === "error";

  return (
    <div className="status-row">
      <span className="status-label">{label}</span>
      <span
        className={`status-value ${
          isLoading ? "is-loading" : isOk ? "is-ok" : isError ? "is-error" : "is-neutral"
        }`}
      >
        <span className="status-indicator" aria-hidden="true" />
        {value}
      </span>
    </div>
  );
}
