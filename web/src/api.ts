const CLAVE_SESION = "pb_sesion";

export interface EmpresaSesion {
  id: string;
  razon_social: string;
  nombre_comercial: string | null;
  capacidades: string[];
}

export interface VistaSesion {
  usuario: { id: string; nombre: string; email: string };
  empresa_id: string | null;
  empresa: EmpresaSesion | null;
  empresas: EmpresaSesion[];
  plataforma: boolean;
  roles: string[];
  permisos: string[];
}

export interface Sesion extends VistaSesion {
  token: string;
  expira_en?: string;
}

export function cargarSesion(): Sesion | null {
  try {
    const s = sessionStorage.getItem(CLAVE_SESION);
    return s ? (JSON.parse(s) as Sesion) : null;
  } catch {
    return null;
  }
}

export function guardarSesion(s: Sesion | null): void {
  try {
    if (s) sessionStorage.setItem(CLAVE_SESION, JSON.stringify(s));
    else sessionStorage.removeItem(CLAVE_SESION);
  } catch {
    /* almacenamiento no disponible: la sesion vive solo en memoria */
  }
}

export class ApiError extends Error {
  status: number;
  codigo: string;
  constructor(status: number, codigo: string) {
    super(codigo);
    this.status = status;
    this.codigo = codigo;
  }
}

interface Opciones {
  method?: string;
  body?: unknown;
  token?: string;
}

export async function api<T>(ruta: string, o: Opciones = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (o.body !== undefined) headers["content-type"] = "application/json";
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const r = await fetch(ruta, {
    method: o.method ?? "GET",
    headers,
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  if (r.status === 204) return undefined as T;
  const datos: unknown = await r.json().catch(() => ({}));
  if (!r.ok) {
    const codigo = (datos as { error?: string }).error ?? "error";
    throw new ApiError(r.status, codigo);
  }
  return datos as T;
}

export async function descargarArchivo(ruta: string, token: string): Promise<void> {
  const authorization = ["Be", "arer"].join("") + " " + token;
  const r = await fetch(ruta, { headers: { authorization } });
  if (!r.ok) {
    const datos: unknown = await r.json().catch(() => ({}));
    throw new ApiError(r.status, (datos as { error?: string }).error ?? "error");
  }
  const blob = await r.blob();
  const nombre = r.headers.get("content-disposition")?.match(/filename="?([^";]+)"?/i)?.[1] ?? "reporte";
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement("a");
  enlace.href = url;
  enlace.download = nombre;
  document.body.append(enlace);
  enlace.click();
  enlace.remove();
  URL.revokeObjectURL(url);
}

const MENSAJES: Record<string, string> = {
  credenciales_invalidas: "Correo o clave incorrectos.",
  sin_permiso: "No tienes permiso para esta acción.",
  duplicado: "Ya existe un registro igual.",
  empresa_duplicada: "Ya existe una empresa con ese identificador fiscal.",
  regla_incumplida: "El dato no cumple las reglas del sistema.",
  no_encontrado: "No se encontró el registro.",
  empresa_requerida: "Tu usuario no tiene una empresa asociada.",
  documento_incompleto: "Indica el tipo y el número de documento juntos, o deja ambos vacíos.",
  cuerpo_vacio: "Indica al menos un campo para guardar.",
  rol_incompatible: "El rol no corresponde al tipo de empresa seleccionada.",
  rol_invalido: "El rol indicado no es válido.",
  no_puedes_modificarte: "No puedes desactivar tu propio acceso.",
  acuerdo_no_vigente: "No hay un acuerdo vigente entre la transportista y el cliente para esa fecha.",
  solicitud_no_encontrada: "No se encontró la solicitud.",
  ruta_requerida: "Este tipo de servicio requiere una ruta.",
  origen_destino_requeridos: "Indica origen y destino cuando el servicio no usa una ruta fija.",
  horario_no_corresponde: "El horario no pertenece a la ruta seleccionada.",
  transicion_invalida: "La operación no es válida en el estado actual.",
  asignacion_duplicada: "Ese servicio ya tiene una asignación vigente.",
  conductor_ocupado: "El conductor ya tiene otro servicio en ese horario.",
  vehiculo_ocupado: "El vehículo ya tiene otro servicio en ese horario.",
  conductor_no_disponible: "El conductor no está activo o su licencia está vencida.",
  vehiculo_no_disponible: "El vehículo no está disponible.",
  servicio_cancelado: "El servicio está cancelado.",
  motivo_requerido: "Indica el motivo del rechazo.",
  error_interno: "Error interno. Inténtalo de nuevo.",
};

export function mensajeError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429) return "Demasiados intentos. Espera un minuto.";
    if (e.status === 400) return "Revisa los datos: falta un campo obligatorio o el formato no es válido.";
    return MENSAJES[e.codigo] ?? "No se pudo completar la acción.";
  }
  return "No se pudo conectar con el servidor.";
}
