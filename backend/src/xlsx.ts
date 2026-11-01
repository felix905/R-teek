import { deflateRawSync } from "node:zlib";

type ValorCelda = string | number | null;

const tablaCrc = Uint32Array.from({ length: 256 }, (_, indice) => {
  let valor = indice;
  for (let bit = 0; bit < 8; bit++) {
    valor = (valor & 1) ? 0xedb88320 ^ (valor >>> 1) : valor >>> 1;
  }
  return valor >>> 0;
});

function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) crc = tablaCrc[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function escaparXml(value: string) {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/[<>&"']/g, (char) => ({
      "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;", "'": "&apos;",
    })[char]!);
}

function referenciaColumna(indice: number) {
  let numero = indice + 1;
  let referencia = "";
  while (numero > 0) {
    const resto = (numero - 1) % 26;
    referencia = String.fromCharCode(65 + resto) + referencia;
    numero = Math.floor((numero - 1) / 26);
  }
  return referencia;
}

function serializarFila(valores: ValorCelda[], fila: number) {
  const celdas = valores.map((valor, indice) => {
    const referencia = `${referenciaColumna(indice)}${fila}`;
    if (typeof valor === "number" && Number.isFinite(valor)) {
      return `<c r="${referencia}"><v>${valor}</v></c>`;
    }
    return `<c r="${referencia}" t="inlineStr"><is><t xml:space="preserve">${escaparXml(String(valor ?? ""))}</t></is></c>`;
  });
  return `<row r="${fila}">${celdas.join("")}</row>`;
}

function contenidoHoja(headers: string[], rows: ValorCelda[][]) {
  const contenido = [
    serializarFila(headers, 1),
    ...rows.map((row, indice) => serializarFila(row, indice + 2)),
  ].join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${contenido}</sheetData></worksheet>`;
}

interface EntradaZip {
  nombre: string;
  contenido: Buffer;
}

function entradaLocal(entry: EntradaZip, offset: number) {
  const nombre = Buffer.from(entry.nombre, "utf8");
  const comprimido = deflateRawSync(entry.contenido);
  const crc = crc32(entry.contenido);
  const cabecera = Buffer.alloc(30);
  cabecera.writeUInt32LE(0x04034b50, 0);
  cabecera.writeUInt16LE(20, 4);
  cabecera.writeUInt16LE(0x0800, 6);
  cabecera.writeUInt16LE(8, 8);
  cabecera.writeUInt16LE(0, 10);
  cabecera.writeUInt16LE(0x0021, 12);
  cabecera.writeUInt32LE(crc, 14);
  cabecera.writeUInt32LE(comprimido.length, 18);
  cabecera.writeUInt32LE(entry.contenido.length, 22);
  cabecera.writeUInt16LE(nombre.length, 26);
  cabecera.writeUInt16LE(0, 28);
  const datos = Buffer.concat([cabecera, nombre, comprimido]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0x0021, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(comprimido.length, 20);
  central.writeUInt32LE(entry.contenido.length, 24);
  central.writeUInt16LE(nombre.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(offset, 42);
  return { datos, central: Buffer.concat([central, nombre]) };
}

function empaquetarZip(entries: EntradaZip[]) {
  const archivos: Buffer[] = [];
  const directorios: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const resultado = entradaLocal(entry, offset);
    archivos.push(resultado.datos);
    directorios.push(resultado.central);
    offset += resultado.datos.length;
  }
  const directorioCentral = Buffer.concat(directorios);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(0, 4);
  fin.writeUInt16LE(0, 6);
  fin.writeUInt16LE(entries.length, 8);
  fin.writeUInt16LE(entries.length, 10);
  fin.writeUInt32LE(directorioCentral.length, 12);
  fin.writeUInt32LE(offset, 16);
  fin.writeUInt16LE(0, 20);
  return Buffer.concat([...archivos, directorioCentral, fin]);
}

export function crearXlsx(headers: string[], rows: ValorCelda[][]) {
  const partes: EntradaZip[] = [
    {
      nombre: "[Content_Types].xml",
      contenido: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`, "utf8"),
    },
    {
      nombre: "_rels/.rels",
      contenido: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`, "utf8"),
    },
    {
      nombre: "xl/workbook.xml",
      contenido: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Operación" sheetId="1" r:id="rId1"/></sheets></workbook>`, "utf8"),
    },
    {
      nombre: "xl/_rels/workbook.xml.rels",
      contenido: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`, "utf8"),
    },
    {
      nombre: "xl/worksheets/sheet1.xml",
      contenido: Buffer.from(contenidoHoja(headers, rows), "utf8"),
    },
  ];
  return empaquetarZip(partes);
}
