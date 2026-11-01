import pg from "pg";

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export interface Ctx {
  usuarioId: string | null;
  empresaId: string | null;
  plataforma: boolean;
  permisos?: string[];
  modoAuth?: boolean;
  modoPublico?: boolean;
  modoCanjeInvitacion?: boolean;
  invitacionHash?: string;
  invitacionId?: string;
  invitacionEmail?: string;
}

/**
 * Ejecuta fn dentro de una transaccion con el contexto RLS fijado via set_config(..., true)
 * (equivale a SET LOCAL: se limpia al terminar, seguro con poolers en modo transaccion).
 */
export async function withContext<T>(ctx: Ctx, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(
      "SELECT set_config('app.usuario_id',$1,true), set_config('app.empresa_id',$2,true), set_config('app.plataforma',$3,true), set_config('app.modo',$4,true), set_config('app.permisos',$5,true)",
      [
        ctx.usuarioId ?? "",
        ctx.empresaId ?? "",
        ctx.plataforma ? "on" : "off",
        ctx.modoPublico ? "publico" : ctx.modoCanjeInvitacion ? "canje_invitacion" : ctx.modoAuth ? "auth" : "",
        (ctx.permisos ?? []).join(","),
      ],
    );
    if (ctx.invitacionHash !== undefined || ctx.invitacionId !== undefined || ctx.invitacionEmail !== undefined) {
      await c.query(
        "SELECT set_config('app.invitacion_hash',$1,true), set_config('app.invitacion_id',$2,true), set_config('app.invitacion_email',$3,true)",
        [ctx.invitacionHash ?? "", ctx.invitacionId ?? "", ctx.invitacionEmail ?? ""],
      );
    }
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
