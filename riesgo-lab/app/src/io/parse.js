// Lectura de ficheros: texto delimitado (CSV, TSV, pegado desde Excel) y libros .xlsx → tabla en bruto.
//
// Una "tabla en bruto" es `rows: any[][]` (filas de celdas, posiblemente de longitud desigual).
// Tipos de celda:
//   · CSV / pegado: siempre `string` (tal cual viene en el fichero, sin recortar).
//   · Excel: `number`, `string`, `null` (vacía) o una fecha etiquetada `{ t: ms }`, donde `ms` es
//     epoch ms en HORA DE PARED CODIFICADA COMO UTC (el convenio de engine/core/time.js): la celda
//     que Excel muestra como "31/03/2024 02:00" llega como { t: Date.UTC(2024, 2, 31, 2) }.
//     Las celdas con fórmula dan su resultado en caché; los errores (#N/A…) llegan como texto;
//     los booleanos como 'VERDADERO' / 'FALSO'; las celdas combinadas solo conservan el valor en
//     la celda superior izquierda (el resto, null).
// La interpretación (cabecera, tipos de columna, fechas, números) la hace table.js.
//
// Punto de entrada habitual: `readFiles(files)` (varios archivos a la vez, cada uno por separado;
// un .zip con CSV o Excel dentro se despliega). `readFile`/`readBuffer` leen un solo archivo.

import { unzipSync } from '../../vendor/fflate.js';

const CANDIDATE_DELIMITERS = ['\t', ';', '|', ','];
const DELIMITER_SAMPLE_LINES = 50;

export const MSG = {
  empty: 'El archivo está vacío.',
  xls: 'El formato .xls antiguo (Excel 97-2003) no es compatible. Abre el archivo en Excel y guárdalo como «Libro de Excel (.xlsx)» o como CSV, y vuelve a cargarlo.',
  xlsb: 'El formato binario .xlsb no es compatible. Guarda el archivo como «Libro de Excel (.xlsx)» o como CSV y vuelve a cargarlo.',
  ods: 'El formato .ods (OpenDocument) no es compatible. Guarda el archivo como .xlsx o como CSV y vuelve a cargarlo.',
  pdf: 'El archivo es un PDF. Solo se pueden cargar tablas en CSV, texto o Excel (.xlsx).',
  notWorkbook: 'El archivo no es un libro de Excel (.xlsx) válido o está dañado.',
  binary: 'El archivo no parece una tabla de texto ni un libro de Excel (.xlsx). Formatos admitidos: CSV, TXT, TSV y XLSX.',
  noExcelLib: 'No se ha podido cargar la biblioteca de Excel. Comprueba que la aplicación está completa (vendor/exceljs.min.js) o usa un archivo CSV.',
  encrypted: 'El libro de Excel está protegido con contraseña. Quita la protección o guárdalo como CSV.',
  zip: 'El archivo es un .zip con varios ficheros dentro. Cárgalo junto con los demás archivos (se desplegará solo) o descomprímelo antes.',
  zipEmpty: 'El archivo .zip no contiene ninguna tabla (CSV, TXT o XLSX).',
  zipTooBig: 'El contenido del .zip es demasiado grande para cargarlo de una vez (más de 300 MB). Descomprímelo y carga los archivos por separado.',
};

const ZIP_MAX_ENTRIES = 200;
const ZIP_MAX_BYTES = 300 * 1024 * 1024;

// ───────────────────────────────────────────── ExcelJS (carga perezosa) ─────

let excelLoader = null;
let excelUrl = './vendor/exceljs.min.js';
let excelUrlConfigured = false;
let excelPromise = null;

/**
 * Configura cómo se obtiene ExcelJS. `loader`: función (async) que devuelve el objeto ExcelJS
 * (útil en tests o en un worker). `url`: ruta del script UMD en el navegador, relativa a la
 * página (por defecto './vendor/exceljs.min.js').
 */
export function configureExcelJS({ loader, url } = {}) {
  if (loader !== undefined) excelLoader = loader;
  if (url !== undefined) { excelUrl = url; excelUrlConfigured = true; }
  excelPromise = null;
}

function injectScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { s.remove(); reject(new Error(MSG.noExcelLib)); };
    document.head.appendChild(s);
  });
}

async function loadExcelJS() {
  if (excelLoader) return excelLoader();
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    // Navegador: script UMD que define el global `ExcelJS` (~860 kB, por eso es perezoso).
    await injectScript(excelUrl);
    return globalThis.ExcelJS;
  }
  const vendored = new URL('../../vendor/exceljs.min.js', import.meta.url).href;
  const inNode = typeof process !== 'undefined' && !!process.versions?.node;
  if (!inNode) {
    // Worker: las rutas relativas se resuelven contra el script del worker, así que se usa la ruta
    // del vendor relativa a este módulo. En un worker clásico vale importScripts; en uno de
    // módulos, el import dinámico del UMD (que define self.ExcelJS).
    const url = excelUrlConfigured ? excelUrl : vendored;
    try {
      importScripts(url);
    } catch {
      await import(url);
    }
    return globalThis.ExcelJS;
  }
  // Node (tests): paquete npm; si no está, el UMD vendorizado (define globalThis.ExcelJS).
  try {
    const spec = 'exceljs';
    const mod = await import(spec);
    return mod.default ?? mod;
  } catch {
    await import(vendored);
    return globalThis.ExcelJS;
  }
}

/** Devuelve el objeto ExcelJS, cargándolo la primera vez que hace falta. */
export async function getExcelJS() {
  if (globalThis.ExcelJS?.Workbook) return globalThis.ExcelJS;
  if (!excelPromise) {
    excelPromise = loadExcelJS().then((lib) => {
      if (!lib?.Workbook) throw new Error(MSG.noExcelLib);
      return lib;
    }).catch((err) => {
      excelPromise = null; // permite reintentar
      throw err instanceof Error && err.message === MSG.noExcelLib ? err : new Error(MSG.noExcelLib, { cause: err });
    });
  }
  return excelPromise;
}

// ───────────────────────────────────────────────────────── bytes y texto ─────

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data && typeof data.byteLength === 'number' && typeof data.slice === 'function') return new Uint8Array(data);
  throw new TypeError('Se esperaba un ArrayBuffer o un Uint8Array.');
}

const isZip = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05) && (b[3] === 0x04 || b[3] === 0x06);
const isOle = (b) => b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0 && b[4] === 0xa1 && b[5] === 0xb1 && b[6] === 0x1a && b[7] === 0xe1;
const isPdf = (b) => b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

// Windows-1252: los bytes 0x80–0x9F no coinciden con Latin-1.
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];

function decodeCp1252(bytes) {
  try {
    return new TextDecoder('windows-1252').decode(bytes);
  } catch {
    // Entornos sin esa tabla: decodificación manual.
    const parts = [];
    const CHUNK = 8192;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const end = Math.min(bytes.length, i + CHUNK);
      const codes = new Array(end - i);
      for (let j = i; j < end; j++) {
        const b = bytes[j];
        codes[j - i] = b >= 0x80 && b <= 0x9f ? CP1252_HIGH[b - 0x80] : b;
      }
      parts.push(String.fromCharCode.apply(null, codes));
    }
    return parts.join('');
  }
}

/** UTF-16 sin BOM: muchos ceros en posiciones pares (BE) o impares (LE). */
function sniffUtf16(bytes) {
  const n = Math.min(bytes.length, 2000) & ~1;
  if (n < 8) return null;
  let zeroEven = 0;
  let zeroOdd = 0;
  for (let i = 0; i < n; i += 2) {
    if (bytes[i] === 0) zeroEven++;
    if (bytes[i + 1] === 0) zeroOdd++;
  }
  const half = n / 2;
  if (zeroOdd > 0.6 * half && zeroEven < 0.05 * half) return 'utf-16le';
  if (zeroEven > 0.6 * half && zeroOdd < 0.05 * half) return 'utf-16be';
  return null;
}

/**
 * Decodifica bytes de texto detectando la codificación.
 * @returns {{ text: string, encoding: 'utf-8'|'utf-16le'|'utf-16be'|'windows-1252', hadBom: boolean }}
 *   `text` nunca lleva BOM.
 */
export function decodeTextInfo(arrayBuffer) {
  const bytes = toBytes(arrayBuffer);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8', hadBom: true };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le', hadBom: true };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be', hadBom: true };
  }
  const utf16 = sniffUtf16(bytes);
  if (utf16) return { text: new TextDecoder(utf16).decode(bytes), encoding: utf16, hadBom: false };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8', hadBom: false };
  } catch {
    // Bytes que no son UTF-8 válido: casi siempre una exportación en ANSI (windows-1252).
    return { text: decodeCp1252(bytes), encoding: 'windows-1252', hadBom: false };
  }
}

/**
 * Bytes → texto. Detecta UTF-8 (con o sin BOM), UTF-16 LE/BE y, si los bytes no son UTF-8
 * válido, cae a windows-1252 (lo habitual en exportaciones españolas antiguas).
 */
export function decodeText(arrayBuffer) {
  return decodeTextInfo(arrayBuffer).text;
}

// ───────────────────────────────────────────────────── texto delimitado ─────

const RE_DECIMAL_TOKEN = /(^|[^\d,.])([-+]?\d[\d.]*,\d+)(?=$|[^\d,.])/g;
const RE_WHOLE_DECIMAL = /^\s*[-+]?\d{1,3}(?:\.\d{3})*,\d+\s*%?\s*$|^\s*[-+]?\d+,\d+\s*%?\s*$/;

function countChar(s, ch) {
  let c = 0;
  for (let i = s.indexOf(ch); i !== -1; i = s.indexOf(ch, i + 1)) c++;
  return c;
}

/**
 * Detecta el delimitador entre `;`, `,`, tabulador y `|` por consistencia en las primeras
 * ~50 líneas no vacías. Sabe de coma decimal: en una línea que ya contiene otro candidato
 * (`;`, tabulador, `|`), las comas que están dentro de un número ("45,3") no cuentan; y un
 * fichero cuyas líneas son un único número con coma decimal se trata como de una sola columna.
 * Si no hay delimitador (una sola columna) devuelve ';'.
 */
export function detectDelimiter(text) {
  const lines = [];
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const n = Math.min(text.length, 400_000);
  while (pos < n && lines.length < DELIMITER_SAMPLE_LINES) {
    let end = pos;
    while (end < n) {
      const c = text.charCodeAt(end);
      if (c === 10 || c === 13) break;
      end++;
    }
    let line = text.slice(pos, Math.min(end, pos + 5000));
    pos = end + 1;
    if (line.trim() === '') continue;
    if (line.indexOf('"') !== -1) line = line.replace(/"(?:[^"]|"")*"?/g, '""'); // el contenido entrecomillado no cuenta
    lines.push(line);
  }
  if (lines.length === 0) return ';';

  const counts = { '\t': [], ';': [], '|': [], ',': [] };
  let commaLines = 0;
  let wholeDecimalLines = 0;
  for (const line of lines) {
    const tab = countChar(line, '\t');
    const semi = countChar(line, ';');
    const pipe = countChar(line, '|');
    let comma = countChar(line, ',');
    if (comma > 0) {
      commaLines++;
      if (RE_WHOLE_DECIMAL.test(line)) wholeDecimalLines++;
      if (tab + semi + pipe > 0) comma = countChar(line.replace(RE_DECIMAL_TOKEN, '$1'), ',');
    }
    counts['\t'].push(tab);
    counts[';'].push(semi);
    counts['|'].push(pipe);
    counts[','].push(comma);
  }

  let best = null;
  for (const d of CANDIDATE_DELIMITERS) { // orden = prioridad en caso de empate
    const freq = new Map();
    for (const c of counts[d]) if (c > 0) freq.set(c, (freq.get(c) || 0) + 1);
    let modeN = 0;
    for (const k of freq.values()) if (k > modeN) modeN = k;
    const consistency = modeN / lines.length;
    if (consistency > 0 && (!best || consistency > best.consistency + 0.1)) best = { d, consistency };
  }
  if (!best) return ';';
  if (best.d === ',' && commaLines > 0 && wholeDecimalLines === commaLines) return ';'; // columna única con coma decimal
  return best.d;
}

function splitLines(text) {
  if (text.indexOf('\r') === -1) return text.split('\n');
  return text.split(/\r\n|\n|\r/);
}

/**
 * Parser de texto delimitado al estilo RFC 4180: campos entre comillas, comillas dobladas,
 * delimitadores y saltos de línea dentro de comillas, CRLF / LF / CR.
 * Las líneas vacías intermedias se conservan como filas `[]` (las del final se descartan),
 * de modo que el índice de fila coincide con el número de línea salvo saltos entrecomillados.
 *
 * @param {string} text
 * @param {{ delimiter?: string, maxRows?: number }} [opts]  `delimiter` fuerza el separador;
 *   `maxRows` corta tras ese número de filas (vista previa rápida).
 * @returns {{ rows: string[][], delimiter: string, hadBom: boolean, lineCount: number }}
 *   `lineCount` = líneas físicas leídas (sin contar las vacías del final).
 */
export function parseDelimited(text, opts = {}) {
  if (typeof text !== 'string') text = text === null || text === undefined ? '' : String(text);
  let hadBom = false;
  if (text.charCodeAt(0) === 0xfeff) {
    hadBom = true;
    text = text.slice(1);
  }
  const delimiter = typeof opts.delimiter === 'string' && opts.delimiter.length > 0 ? opts.delimiter : detectDelimiter(text);
  const maxRows = Number.isFinite(opts.maxRows) && opts.maxRows > 0 ? Math.floor(opts.maxRows) : Infinity;
  const rows = [];
  let lineCount = 0;

  if (text.indexOf('"') === -1) {
    // Camino rápido: sin comillas, basta partir por líneas y por delimitador.
    const lines = splitLines(text);
    const limit = Math.min(lines.length, maxRows);
    for (let i = 0; i < limit; i++) {
      const line = lines[i];
      rows.push(line === '' ? [] : line.split(delimiter));
    }
    lineCount = rows.length;
  } else {
    const n = text.length;
    const dlen = delimiter.length;
    const d0 = delimiter.charCodeAt(0);
    let i = 0;
    let row = [];
    let extraLines = 0; // saltos de línea dentro de comillas
    while (i <= n && rows.length < maxRows) {
      let field;
      if (i < n && text.charCodeAt(i) === 34) {
        // Campo entrecomillado.
        let j = i + 1;
        field = '';
        for (;;) {
          const q = text.indexOf('"', j);
          if (q === -1) { field += text.slice(j); j = n; break; } // comilla sin cerrar: hasta el final
          field += text.slice(j, q);
          if (text.charCodeAt(q + 1) === 34) { field += '"'; j = q + 2; continue; }
          j = q + 1;
          break;
        }
        for (let k = field.indexOf('\n'); k !== -1; k = field.indexOf('\n', k + 1)) extraLines++;
        // Texto suelto tras la comilla de cierre (tolerado): se añade hasta el siguiente separador.
        const start = j;
        while (j < n) {
          const c = text.charCodeAt(j);
          if (c === 10 || c === 13 || (c === d0 && (dlen === 1 || text.startsWith(delimiter, j)))) break;
          j++;
        }
        if (j > start) field += text.slice(start, j);
        i = j;
      } else {
        let j = i;
        while (j < n) {
          const c = text.charCodeAt(j);
          if (c === 10 || c === 13 || (c === d0 && (dlen === 1 || text.startsWith(delimiter, j)))) break;
          j++;
        }
        field = text.slice(i, j);
        i = j;
      }
      if (i < n && text.charCodeAt(i) === d0 && (dlen === 1 || text.startsWith(delimiter, i))) {
        row.push(field);
        i += dlen;
        continue;
      }
      // Fin de línea o de texto.
      if (row.length === 0 && field === '') rows.push([]);
      else { row.push(field); rows.push(row); }
      row = [];
      if (i >= n) break;
      if (text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10) i += 2;
      else i += 1;
      if (i >= n) break; // salto de línea final: no abre una fila nueva
    }
    lineCount = rows.length + extraLines;
  }

  while (rows.length > 0) {
    const last = rows[rows.length - 1];
    if (last.length === 0 || (last.length === 1 && last[0].trim() === '')) { rows.pop(); lineCount--; } else break;
  }
  return { rows, delimiter, hadBom, lineCount: Math.max(lineCount, 0) };
}

// ──────────────────────────────────────── tabla HTML disfrazada de .xls ─────

const HTML_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", euro: '€', deg: '°', ordm: 'º', ordf: 'ª', middot: '·',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', uuml: 'ü', ccedil: 'ç',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', Uuml: 'Ü', Ccedil: 'Ç',
  agrave: 'à', egrave: 'è', ograve: 'ò', minus: '−', ndash: '–', mdash: '—',
};

function htmlText(fragment) {
  return fragment
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
      if (code[0] === '#') {
        const cp = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      }
      return Object.hasOwn(HTML_ENTITIES, code) ? HTML_ENTITIES[code] : all;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extrae las tablas de un HTML (algunos portales exportan ".xls" que en realidad es HTML). */
function parseHtmlTables(html) {
  const sheets = [];
  const reTable = /<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi;
  let mt;
  while ((mt = reTable.exec(html))) {
    const rows = [];
    const reRow = /<tr\b[^>]*>([\s\S]*?)(?=<\/tr\s*>|<tr\b|$)/gi;
    let mr;
    while ((mr = reRow.exec(mt[1]))) {
      const row = [];
      const reCell = /<t[dh]\b([^>]*)>([\s\S]*?)(?=<\/t[dh]\s*>|<t[dh]\b|$)/gi;
      let mc;
      while ((mc = reCell.exec(mr[1]))) {
        row.push(htmlText(mc[2]));
        const span = /colspan\s*=\s*["']?(\d+)/i.exec(mc[1]);
        for (let k = 1; span && k < Math.min(+span[1], 200); k++) row.push('');
      }
      rows.push(row);
    }
    while (rows.length && rows[rows.length - 1].every((c) => c === '')) rows.pop();
    if (rows.length) sheets.push({ name: `Tabla ${sheets.length + 1}`, rows });
  }
  return sheets;
}

// ───────────────────────────────────────────────────────────────── Excel ─────

function normValue(v) {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case 'number': return Number.isFinite(v) ? v : null;
    case 'string': return v === '' ? null : v;
    case 'boolean': return v ? 'VERDADERO' : 'FALSO';
    case 'object': {
      if (Object.prototype.toString.call(v) === '[object Date]') {
        const ms = v.getTime();
        // ExcelJS convierte el número de serie a epoch como si fuera UTC: ya es hora de pared en UTC.
        // Se redondea al segundo para absorber el ruido de coma flotante de las fracciones de día.
        return Number.isFinite(ms) ? { t: Math.round(ms / 1000) * 1000 } : null;
      }
      if ('result' in v || 'formula' in v || 'sharedFormula' in v) return normValue(v.result); // fórmula → valor en caché
      if (typeof v.error === 'string') return v.error; // '#N/A', '#DIV/0!'… (table.js los trata como dato faltante)
      if (Array.isArray(v.richText)) return v.richText.map((r) => r?.text ?? '').join('') || null;
      if ('text' in v) return normValue(v.text); // hipervínculo
      if (typeof v.hyperlink === 'string') return v.hyperlink;
      return null;
    }
    default: return null;
  }
}

/**
 * Lee un libro .xlsx.
 * @param {ArrayBuffer|Uint8Array} arrayBuffer
 * @returns {Promise<Array<{ name: string, rows: any[][], hidden: boolean }>>} una entrada por hoja,
 *   en el orden del libro. `rows` es rectangular (rellena con null), sin filas ni columnas vacías
 *   al final. Tipos de celda: ver la cabecera de este archivo (fechas como `{ t: ms }`).
 */
export async function readWorkbook(arrayBuffer) {
  const bytes = toBytes(arrayBuffer);
  if (bytes.length === 0) throw new Error(MSG.empty);
  if (isOle(bytes)) throw new Error(MSG.xls);
  if (!isZip(bytes)) throw new Error(MSG.notWorkbook);
  const ExcelJS = await getExcelJS();
  const wb = new ExcelJS.Workbook();
  try {
    const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await wb.xlsx.load(buf);
  } catch (err) {
    throw new Error(MSG.notWorkbook, { cause: err });
  }
  if (!wb.worksheets || wb.worksheets.length === 0) throw new Error(MSG.notWorkbook);
  const MERGE = ExcelJS.ValueType?.Merge ?? 1;
  const sheets = [];
  for (const ws of wb.worksheets) {
    const rows = [];
    let width = 0;
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const out = [];
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const v = cell.type === MERGE ? null : normValue(cell.value);
        if (v === null) return;
        while (out.length < colNumber - 1) out.push(null);
        out[colNumber - 1] = v;
      });
      if (out.length === 0) return;
      while (rows.length < rowNumber - 1) rows.push([]);
      rows[rowNumber - 1] = out;
      if (out.length > width) width = out.length;
    });
    for (const r of rows) while (r.length < width) r.push(null);
    sheets.push({ name: String(ws.name ?? `Hoja ${sheets.length + 1}`), rows, hidden: ws.state !== undefined && ws.state !== 'visible' });
  }
  return sheets;
}

// ─────────────────────────────────────────────────── zip con varios ficheros ─────

/** Entradas de un zip (sin descomprimir nada) o null si no se puede leer el índice. */
function zipEntries(bytes) {
  const entries = [];
  try {
    unzipSync(bytes, { filter: (f) => { entries.push({ name: f.name, size: f.originalSize }); return false; } });
  } catch {
    return null;
  }
  return entries;
}

/** ¿El zip es un paquete de Office (xlsx, xlsm…) y no un archivo con ficheros sueltos? */
function isOfficeZip(entries) {
  return entries === null || entries.some((e) => e.name === '[Content_Types].xml' || e.name.startsWith('xl/') || e.name === 'mimetype');
}

function isDataEntry(name) {
  if (name.endsWith('/') || name.startsWith('__MACOSX/')) return false;
  const base = name.replace(/^.*\//, '');
  if (base === '' || base.startsWith('.') || base.startsWith('~$')) return false;
  return true;
}

// ───────────────────────────────────────────────────── punto de entrada ─────

function baseName(name) {
  const s = String(name ?? '').replace(/^.*[\\/]/, '');
  const dot = s.lastIndexOf('.');
  return dot > 0 ? s.slice(0, dot) : s;
}

function extension(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name ?? ''));
  return m ? m[1].toLowerCase() : '';
}

function looksBinary(bytes) {
  const n = Math.min(bytes.length, 4000);
  let ctrl = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0 || (b < 9) || (b > 13 && b < 32 && b !== 27)) ctrl++;
  }
  return n > 0 && ctrl / n > 0.1;
}

/**
 * Lee el contenido de un fichero ya en memoria. Decide por firma (zip `PK` = xlsx; OLE = .xls
 * antiguo → error claro) y, si no, lo trata como texto delimitado.
 * @param {ArrayBuffer|Uint8Array} arrayBuffer
 * @param {string} [name]  nombre del fichero (para la extensión y el nombre de la hoja)
 * @returns {Promise<{ kind: 'csv'|'xlsx', name: string, sheets: Array<{ name: string, rows: any[][] }>,
 *   meta: { encoding?: string, delimiter?: string, hadBom?: boolean, lineCount?: number, html?: boolean } }>}
 */
export async function readBuffer(arrayBuffer, name = '') {
  const bytes = toBytes(arrayBuffer);
  const ext = extension(name);
  if (bytes.length === 0) throw new Error(MSG.empty);
  if (isOle(bytes)) throw new Error(MSG.xls);
  if (isPdf(bytes)) throw new Error(MSG.pdf);
  if (isZip(bytes)) {
    if (ext === 'xlsb') throw new Error(MSG.xlsb);
    if (ext === 'ods') throw new Error(MSG.ods);
    if (!isOfficeZip(zipEntries(bytes))) throw new Error(MSG.zip);
    const sheets = await readWorkbook(bytes);
    return { kind: 'xlsx', name, sheets, meta: {} };
  }
  if (ext === 'xlsb') throw new Error(MSG.xlsb);
  const info = decodeTextInfo(bytes);
  if (info.encoding !== 'utf-16le' && info.encoding !== 'utf-16be' && looksBinary(bytes)) throw new Error(MSG.binary);
  if (info.text.trim() === '') throw new Error(MSG.empty);
  const sheetName = baseName(name) || 'Datos';
  if (/^\s*(?:<!doctype html|<html|<table|<\?xml[^>]*>\s*<html)/i.test(info.text.slice(0, 2000)) || (ext === 'xls' && /<table\b/i.test(info.text))) {
    const tables = parseHtmlTables(info.text);
    if (tables.length === 0) throw new Error(MSG.binary);
    if (tables.length === 1) tables[0].name = sheetName;
    return { kind: 'csv', name, sheets: tables, meta: { encoding: info.encoding, hadBom: info.hadBom, html: true } };
  }
  const parsed = parseDelimited(info.text);
  return {
    kind: 'csv',
    name,
    sheets: [{ name: sheetName, rows: parsed.rows }],
    meta: { encoding: info.encoding, delimiter: parsed.delimiter, hadBom: info.hadBom || parsed.hadBom, lineCount: parsed.lineCount },
  };
}

/**
 * Lee un `File`/`Blob` (con `name`) elegido por el usuario.
 * @returns {Promise<{ kind: 'csv'|'xlsx', name, sheets: [{ name, rows }], meta }>}  ver readBuffer.
 */
export async function readFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new TypeError('Se esperaba un archivo (File o Blob).');
  const name = typeof file.name === 'string' ? file.name : '';
  return readBuffer(await file.arrayBuffer(), name);
}

/**
 * Lee varios archivos a la vez (lo habitual: un fichero por variable). Cada archivo se procesa
 * por separado y en orden: si uno falla, su entrada lleva `ok: false` y el mensaje de error en
 * castellano, y los demás siguen adelante.
 * @param {ArrayLike<File|Blob>|Iterable<File|Blob>} files  p. ej. `input.files` o `dataTransfer.files`
 * @param {{ onProgress?: (done: number, total: number, name: string) => void }} [opts]
 * @returns {Promise<Array<{ name: string, ok: true, kind: 'csv'|'xlsx', sheets: Array<{ name, rows }>, meta: object }
 *                        | { name: string, ok: false, error: string }>>}  en el mismo orden que `files`.
 *   Un .zip con CSV o Excel dentro se despliega: da una entrada por fichero interior, con nombre
 *   «paquete.zip › carpeta/fichero.csv» y `archive: 'paquete.zip'`.
 */
export async function readFiles(files, opts = {}) {
  const list = files ? Array.from(files) : [];
  const out = [];
  const fail = (name, err, extra) => {
    const msg = err instanceof Error && typeof err.message === 'string' && err.message !== '' ? err.message : String(err);
    out.push({ name, ok: false, error: /^[A-ZÁÉÍÓÚÑ¿¡«]/.test(msg) && !/^(TypeError|RangeError|Error|Cannot|Unexpected|Invalid)\b/.test(msg) ? msg : `No se ha podido leer el archivo: ${msg}`, ...extra });
  };
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    const name = typeof file?.name === 'string' && file.name !== '' ? file.name : `Archivo ${i + 1}`;
    try {
      if (!file || typeof file.arrayBuffer !== 'function') throw new TypeError('Se esperaba un archivo (File o Blob).');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const entries = isZip(bytes) ? zipEntries(bytes) : null;
      if (entries && !isOfficeZip(entries)) {
        // Un .zip con ficheros sueltos: cada tabla de dentro cuenta como un archivo más.
        const wanted = entries.filter((e) => isDataEntry(e.name));
        if (wanted.length === 0) throw new Error(MSG.zipEmpty);
        let total = 0;
        for (const e of wanted) total += e.size;
        if (wanted.length > ZIP_MAX_ENTRIES || total > ZIP_MAX_BYTES) throw new Error(MSG.zipTooBig);
        const names = new Set(wanted.map((e) => e.name));
        const inner = unzipSync(bytes, { filter: (f) => names.has(f.name) });
        for (const e of wanted) {
          const label = `${name} › ${e.name}`;
          try {
            const r = await readBuffer(inner[e.name], e.name);
            out.push({ name: label, ok: true, kind: r.kind, sheets: r.sheets, meta: r.meta, archive: name });
          } catch (err) {
            fail(label, err, { archive: name });
          }
        }
      } else {
        const r = await readBuffer(bytes, name);
        out.push({ name, ok: true, kind: r.kind, sheets: r.sheets, meta: r.meta });
      }
    } catch (err) {
      fail(name, err);
    }
    if (typeof opts.onProgress === 'function') opts.onProgress(i + 1, list.length, name);
  }
  return out;
}

/**
 * Texto pegado desde el portapapeles (Excel copia las celdas separadas por tabuladores).
 * Misma forma que un fichero de una sola hoja.
 */
export function parsePasted(text) {
  const s = typeof text === 'string' ? text : '';
  if (s.trim() === '') throw new Error('No hay nada que pegar: el portapapeles está vacío.');
  const parsed = parseDelimited(s, s.indexOf('\t') !== -1 ? { delimiter: '\t' } : {});
  return {
    kind: 'csv',
    name: 'Portapapeles',
    sheets: [{ name: 'Portapapeles', rows: parsed.rows }],
    meta: { encoding: 'utf-16', delimiter: parsed.delimiter, hadBom: parsed.hadBom, lineCount: parsed.lineCount },
  };
}
