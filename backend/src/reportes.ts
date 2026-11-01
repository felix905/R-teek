import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { withContext } from "./db.js";
import type { Herramientas } from "./entidades/compartido.js";

const columnas = [
  ["codigo", "Código"],
  ["fecha_servicio", "Fecha"],
  ["tipo", "Tipo"],
  ["empresa_cliente", "Cliente"],
  ["empresa_transportista", "Transportista"],
  ["ruta", "Ruta"],
  ["conductor", "Conductor"],
  ["vehiculo", "Vehículo"],
  ["estado", "Estado administrativo"],
  ["estado_ejecucion", "Estado de ejecución"],
  ["pasajeros_autorizados", "Pasajeros autorizados"],
  ["pasajeros_abordados", "Pasajeros abordados"],
  ["incidencias", "Incidencias"],
  ["ultima_actualizacion_gps", "Última actualización GPS"],
] as const;

type Columna = typeof columnas[number][0];
type FilaReporte = Record<Columna, string | number | null>;

interface FiltrosReporte {
  desde: string;
  hasta: string;
  servicio_id?: string;
  ruta_id?: string;
  conductor_transportista_id?: string;
  vehiculo_id?: string;
  tipo?: string;
}

const esquemaFiltros = {
  type: "object",
  required: ["desde","hasta"],
  additionalProperties: false,
  properties: {
    desde: { type: "string", format: "date" },
    hasta: { type: "string", format: "date" },
    servicio_id: { type: "string", format: "uuid" },
    ruta_id: { type: "string", format: "uuid" },
    conductor_transportista_id: { type: "string", format: "uuid" },
    vehiculo_id: { type: "string", format: "uuid" },
    tipo: { type: "string", enum: ["habitual","hora_extra","no_planificado","traslado_especial"] },
  },
} as const;

function escaparXml(value: string) {
  return value.replace(/[<>&"']/g, (char) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&apos;",
  })[char]!);
}

function excelXml(rows: FilaReporte[]) {
  const headers = columnas.map(([, label]) => label);
  const cells = (values: (string | number | null)[]) =>
    `<Row>${values.map((v) =>
      `<Cell><Data ss:Type="${typeof v === "number" ? "Number" : "String"}">${escaparXml(v === null ? "" : String(v))}</Data></Cell>`,
    ).join("")}</Row>`;
  const data = rows.map((row) => columnas.map(([key]) => row[key]));
  return `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Worksheet ss:Name="Operación"><Table>${cells(headers)}${data.map(cells).join("")}</Table></Worksheet></Workbook>`;
}

function normalizarPdf(value: string | number | null) {
  return String(value ?? "—")
    .replace(/[\r\n\t]+/g, " ")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^\x20-\x7E]/g, "?");
}

function pdfTexto(rows: FilaReporte[]) {
  const allLines = [
    "Transruta - Reporte operativo",
    columnas.map(([, label]) => label).join(" | "),
    ...rows.map((row) => columnas.map(([key]) => normalizarPdf(row[key])).join(" | ")),
  ].flatMap((line) => {
    const parts: string[] = [];
    for (let i = 0; i < line.length; i += 110) parts.push(line.slice(i, i + 110));
    return parts.length ? parts : [""];
  });
  const pages: string[][] = [];
  for (let i = 0; i < allLines.length; i += 50) pages.push(allLines.slice(i, i + 50));
  if (!pages.length) pages.push(["Transruta - Reporte operativo", "Sin resultados para los filtros seleccionados."]);

  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  const pageRefs = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects[2] = `<< /Type /Pages /Kids [${pageRefs}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((lines, index) => {
    const pageNumber = 4 + index * 2;
    const contentNumber = pageNumber + 1;
    const text = [
      "BT",
      "/F1 8 Tf",
      "40 800 Td",
      "14 TL",
      ...lines.flatMap((line) => [`(${line.replace(/[\\()]/g, "\\$&")}) Tj`, "T*"]),
      "ET",
    ].join("\n");
    const length = Buffer.byteLength(text, "ascii");
    objects[pageNumber] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNumber} 0 R >>`;
    objects[contentNumber] = `<< /Length ${length} >>\nstream\n${text}\nendstream`;
  });

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets = [0];
  let length = chunks[0].length;
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = length;
    const object = Buffer.from(`${i} 0 obj\n${objects[i]}\nendobj\n`, "ascii");
    chunks.push(object);
    length += object.length;
  }
  const xrefOffset = length;
  const xref = [
    `xref\n0 ${objects.length}\n`,
    "0000000000 65535 f \n",
    ...offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`,
  ].join("");
  chunks.push(Buffer.from(xref, "ascii"));
  return Buffer.concat(chunks);
}

const esquemaQuery = { querystring: esquemaFiltros };

export async function registrarReportes(herramientas: Herramientas) {
  const { app, ctxDe, requiere, auditar } = herramientas;

  async function consultar(req: FastifyRequest, reply: FastifyReply): Promise<FilaReporte[] | FastifyReply> {
    const s = req.sesion!;
    const f = req.query as FiltrosReporte;
    if (f.desde > f.hasta) return reply.code(400).send({ error: "rango_fechas_invalido" });
    const rows = await withContext(ctxDe(s), async (c) => {
      const result = await c.query(
        `SELECT s.codigo, s.fecha_servicio::text AS fecha_servicio, s.tipo,
                ec.razon_social AS empresa_cliente, et.razon_social AS empresa_transportista,
                r.nombre AS ruta,
                NULLIF(concat_ws(' ', d.nombres, d.apellidos), '') AS conductor,
                v.placa AS vehiculo, s.estado, s.estado_ejecucion,
                (SELECT count(*)::int FROM pasajeros_servicio ps
                  WHERE ps.servicio_id = s.id AND ps.estado = 'autorizado') AS pasajeros_autorizados,
                (SELECT count(DISTINCT q.empleado_id)::int FROM validaciones_qr q
                  WHERE q.servicio_id = s.id AND q.tipo = 'abordaje' AND q.resultado = 'confirmada') AS pasajeros_abordados,
                (SELECT count(*)::int FROM incidencias i WHERE i.servicio_id = s.id) AS incidencias,
                (SELECT u.ocurrido_en::text FROM ultima_posicion u WHERE u.servicio_id = s.id) AS ultima_actualizacion_gps
           FROM servicios s
           JOIN empresas ec ON ec.id = s.empresa_cliente_id
           JOIN empresas et ON et.id = s.empresa_transportista_id
           LEFT JOIN rutas r ON r.id = s.ruta_id
           LEFT JOIN LATERAL (
             SELECT a.conductor_id, a.vehiculo_id
               FROM asignaciones a
              WHERE a.servicio_id = s.id AND a.estado IN ('pendiente','aceptada')
              ORDER BY a.propuesta_en DESC LIMIT 1
           ) a ON true
           LEFT JOIN conductores d ON d.id = a.conductor_id
           LEFT JOIN vehiculos v ON v.id = a.vehiculo_id
          WHERE s.fecha_servicio BETWEEN $1::date AND $2::date
            AND ($3::uuid IS NULL OR s.id = $3)
            AND ($4::uuid IS NULL OR s.ruta_id = $4)
            AND ($5::uuid IS NULL OR EXISTS (
              SELECT 1 FROM asignaciones af
               WHERE af.servicio_id = s.id AND af.conductor_transportista_id = $5
                 AND af.estado IN ('pendiente','aceptada')
            ))
            AND ($6::uuid IS NULL OR EXISTS (
              SELECT 1 FROM asignaciones af
               WHERE af.servicio_id = s.id AND af.vehiculo_id = $6
                 AND af.estado IN ('pendiente','aceptada')
            ))
            AND ($7::text IS NULL OR s.tipo = $7)
          ORDER BY s.fecha_servicio DESC, s.hora_salida DESC
          LIMIT 1000`,
        [
          f.desde, f.hasta, f.servicio_id ?? null, f.ruta_id ?? null,
          f.conductor_transportista_id ?? null, f.vehiculo_id ?? null, f.tipo ?? null,
        ],
      );
      await auditar(c, s, req.ip, "exportar", "reporte_operacion", randomUUID(), {
        filtros: f,
        registros: result.rowCount,
      });
      return result.rows;
    });
    return rows as FilaReporte[];
  }

  app.get(
    "/api/reportes/operacion.xls",
    { preHandler: requiere("servicios.ver"), schema: esquemaQuery },
    async (req, reply) => {
      const rows = await consultar(req, reply);
      if (reply.sent) return reply;
      const filtros = req.query as FiltrosReporte;
      return reply
        .type("application/vnd.ms-excel; charset=utf-8")
        .header("content-disposition", `attachment; filename="transruta-operacion-${filtros.desde}-${filtros.hasta}.xls"`)
        .send(Buffer.from(excelXml(rows as FilaReporte[]), "utf8"));
    },
  );

  app.get(
    "/api/reportes/operacion.pdf",
    { preHandler: requiere("servicios.ver"), schema: esquemaQuery },
    async (req, reply) => {
      const rows = await consultar(req, reply);
      if (reply.sent) return reply;
      const filtros = req.query as FiltrosReporte;
      return reply
        .type("application/pdf")
        .header("content-disposition", `attachment; filename="transruta-operacion-${filtros.desde}-${filtros.hasta}.pdf"`)
        .send(pdfTexto(rows as FilaReporte[]));
    },
  );
}
