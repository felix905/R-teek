export interface UsuarioMovil {
  id: string;
  nombre: string;
  email: string;
}

export interface SesionMovil {
  token: string;
  usuario: UsuarioMovil;
  empresa_id: string | null;
  roles: string[];
  permisos: string[];
}

export class ErrorApi extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ErrorApi";
  }
}

const apiBase = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000").replace(/\/+$/, "");

export async function api<T>(
  path: string,
  token?: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      method: options.method ?? "GET",
      headers: {
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch (error) {
    throw new ErrorApi(error instanceof Error ? error.message : "Sin conexión con el servidor", 0);
  }

  if (!response.ok) {
    let detail = `Error HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) detail = body.error;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    throw new ErrorApi(detail, response.status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function mensajeError(error: unknown): string {
  return error instanceof Error ? error.message : "Ocurrió un error inesperado";
}
