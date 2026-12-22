// Exportación: trayectorias simuladas a CSV, Excel (.xlsx) y JSON; paquetes .zip; tablas pequeñas;
// históricos del paquete reproducible y guardado/carga del proyecto.
//
// Las trayectorias llegan por trozos para no tener nunca todo a la vez en forma de texto:
//   source = {
//     nPaths, nSteps,
//     times: Float64Array(nSteps),          // epoch ms, hora de pared codificada como UTC
//     freq,                                  // 'QH','H','D','B','W','M','Q','Y'
//     variables: [{ id, symbol, name, unit }],
//     getChunk(pathStart, count) → Promise<{ [id]: Float64Array(count·nSteps) }>   // por trayectoria (row-major)
//   }
// Dos disposiciones:
//   'long' (larga): una fila por (trayectoria, paso): trayectoria;paso;fecha;<SYM1>;<SYM2>…
//   'wide' (ancha): una tabla por variable, una fila por paso (paso;fecha) y una columna por
//                   trayectoria (t1…tN).
// La disposición ancha necesita la matriz completa de cada variable (8 bytes por valor en memoria);
// la larga y el JSON se escriben trozo a trozo.
//
// El .xlsx lo escribe un generador propio de SpreadsheetML sobre el Zip en streaming de fflate
// (ExcelJS es demasiado lento y voraz para millones de celdas). Corre igual en navegador y en Node 22.

import { Zip, ZipDeflate, ZipPassThrough } from '../../vendor/fflate.js';

// ───────────────────────────────────────────────────────────── límites ─────

/** Filas máximas de una hoja de Excel. */
export const EXCEL_MAX_ROWS = 1_048_576;
/** Columnas máximas de una hoja de Excel. */
export const EXCEL_MAX_COLS = 16_384;
/** Por encima de este nº de valores (trayectorias × pasos × variables) se avisa. */
export const WARN_VALUES = 5_000_000;
/** Por encima de este nº de valores no se exporta desde el navegador. */
export const BLOCK_VALUES = 40_000_000;
/** Por encima de este nº de celdas un libro de Excel se vuelve muy pesado de abrir. */
export const EXCEL_HEAVY_CELLS = 5_000_000;

export const TRAJECTORIES_FORMAT = 'riesgo-lab/trayectorias';
export const TRAJECTORIES_VERSION = 1;
export const PROJECT_FORMAT = 'riesgo-lab/proyecto';
export const PROJECT_VERSION = 1;

export const MIME = {
  csv: 'text/csv;charset=utf-8',
  json: 'application/json',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
};

const DAY = 86_400_000;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const BLOCKED_MSG = 'Son demasiados valores para exportarlos desde el navegador (más de 40 millones). '
  + 'Genera las trayectorias con el script de Python del paquete reproducible, que no tiene este límite, o reduce el número de trayectorias.';

function fmtInt(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function fmtMillions(n) {
  if (n >= 1e6) return `${String(Math.round(n / 1e5) / 10).replace('.', ',')} millones`;
  return fmtInt(n);
}

/**
 * Qué cabe y qué conviene antes de exportar.
 * @param {{ nPaths: number, nSteps: number, nVars: number }} size
 * @returns {{
 *   values: number,                       // trayectorias × pasos × variables
 *   approxCsvBytes: number,               // tamaño aproximado del CSV largo (6 cifras significativas)
 *   approxXlsxBytes: number, approxJsonBytes: number,
 *   long: { rows, cols, okExcel, sheets },             // filas y columnas con cabecera; hojas que harían falta
 *   wide: { rows, cols, okExcel, sheetsPerVariable },
 *   recommended: { csv: 'long'|'wide', xlsx: 'wide'|'long' },
 *   warnings: string[],
 *   blocked: boolean                      // true: no exportar desde el navegador (ver warnings[0])
 * }}
 */
export function exportPlan({ nPaths, nSteps, nVars } = {}) {
  const P = Math.max(0, Math.floor(nPaths || 0));
  const H = Math.max(0, Math.floor(nSteps || 0));
  const V = Math.max(0, Math.floor(nVars || 0));
  const values = P * H * V;
  const warnings = [];
  const long = { rows: P * H + 1, cols: 3 + V };
  long.okExcel = long.rows <= EXCEL_MAX_ROWS && long.cols <= EXCEL_MAX_COLS;
  long.sheets = Math.max(1, Math.ceil((P * H) / (EXCEL_MAX_ROWS - 1)));
  const wide = { rows: H + 1, cols: P + 2 };
  wide.okExcel = wide.rows <= EXCEL_MAX_ROWS && wide.cols <= EXCEL_MAX_COLS;
  wide.sheetsPerVariable = Math.max(1, Math.ceil(P / (EXCEL_MAX_COLS - 2)));
  const digitsOf = (n) => String(Math.max(n, 1)).length;
  const approxCsvBytes = Math.round(P * H * (digitsOf(P) + digitsOf(H) + 13) + values * 8 + 64);
  const approxXlsxBytes = Math.round(values * 9.5 + 20_000);
  const approxJsonBytes = Math.round(values * 19 + H * 24 + 1_000);
  const blocked = values > BLOCK_VALUES;
  if (blocked) warnings.push(`${BLOCKED_MSG} (Ahora son ${fmtMillions(values)}.)`);
  else if (values > WARN_VALUES) {
    warnings.push(`La exportación tiene ${fmtMillions(values)} de valores: tardará un rato y ocupará bastante memoria del navegador. `
      + 'Si no necesitas todas las trayectorias, exporta menos; para tiradas grandes es mejor el script de Python.');
  }
  let xlsx = 'wide';
  if (!wide.okExcel) {
    if (long.okExcel) {
      xlsx = 'long';
      warnings.push(`En disposición ancha harían falta ${fmtInt(wide.cols)} columnas y una hoja de Excel admite ${fmtInt(EXCEL_MAX_COLS)}: para Excel se recomienda la disposición larga.`);
    } else if (wide.rows > EXCEL_MAX_ROWS) {
      warnings.push(`Hay más pasos (${fmtInt(H)}) que filas admite una hoja de Excel (${fmtInt(EXCEL_MAX_ROWS)}): usa CSV o JSON en lugar de Excel.`);
    } else {
      warnings.push(`Las trayectorias no caben en una sola hoja de Excel (${fmtInt(wide.cols)} columnas en ancho, ${fmtInt(long.rows)} filas en largo): `
        + `el libro repartirá cada variable en ${wide.sheetsPerVariable} hojas. Para trabajar con todas a la vez es más cómodo el CSV.`);
    }
  }
  if (!blocked && values > EXCEL_HEAVY_CELLS) warnings.push('Un libro de Excel con tantas celdas tarda mucho en abrirse; valora usar el CSV.');
  return { values, approxCsvBytes, approxXlsxBytes, approxJsonBytes, long, wide, recommended: { csv: 'long', xlsx }, warnings, blocked };
}

// ───────────────────────────────────────────────── cancelación y pausas ─────

/** Error que lanzan las exportaciones cuando `shouldCancel()` devuelve true. */
export class ExportCancelledError extends Error {
  constructor() {
    super('Exportación cancelada.');
    this.name = 'ExportCancelledError';
    this.cancelled = true;
  }
}

/** ¿El error viene de haber cancelado una exportación? */
export function isCancelled(err) {
  return !!err && err.cancelled === true;
}

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/** Devuelve una función que comprueba la cancelación y cede el hilo cada ~`everyMs`. */
function makePacer(shouldCancel, everyMs = 40) {
  let last = nowMs();
  const check = () => {
    if (typeof shouldCancel === 'function' && shouldCancel()) throw new ExportCancelledError();
  };
  const pace = async () => {
    check();
    if (nowMs() - last < everyMs) return;
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    last = nowMs();
    check();
  };
  pace.check = check;
  return pace;
}

function report(onProgress, fraction, stage) {
  if (typeof onProgress === 'function') onProgress(Math.min(Math.max(fraction, 0), 1), stage);
}

// ─────────────────────────────────────────────────────────── el origen ─────

function checkSource(source, force) {
  if (!source || typeof source.getChunk !== 'function') throw new TypeError('Origen de trayectorias no válido: falta getChunk().');
  const nPaths = Math.floor(source.nPaths);
  const nSteps = Math.floor(source.nSteps);
  const variables = Array.isArray(source.variables) ? source.variables : [];
  if (!(nPaths > 0) || !(nSteps > 0) || variables.length === 0) throw new Error('No hay trayectorias que exportar.');
  if (!source.times || source.times.length < nSteps) throw new Error('El eje temporal de las trayectorias no tiene un instante por paso.');
  if (!force && nPaths * nSteps * variables.length > BLOCK_VALUES) throw new Error(BLOCKED_MSG);
  const seen = new Set();
  const vars = variables.map((v, i) => {
    let symbol = String(v.symbol || v.id || `V${i + 1}`);
    let unique = symbol;
    for (let k = 2; seen.has(unique.toLowerCase()); k++) unique = `${symbol}_${k}`;
    seen.add(unique.toLowerCase());
    return { id: v.id ?? symbol, symbol: unique, name: v.name ?? unique, unit: v.unit ?? '' };
  });
  return { nPaths, nSteps, vars, times: source.times, freq: source.freq ?? null };
}

/** Nº de trayectorias por trozo: ~250.000 valores (o lo que prefiera el origen con `chunkPaths`). */
function chunkPathsOf(source, nPaths, nSteps, nVars) {
  const pref = Math.floor(source.chunkPaths);
  if (pref > 0) return Math.min(pref, nPaths);
  return Math.min(nPaths, Math.max(1, Math.floor(250_000 / (nSteps * nVars))));
}

async function readChunk(source, vars, nSteps, p0, count) {
  const chunk = await source.getChunk(p0, count);
  const arrays = new Array(vars.length);
  for (let v = 0; v < vars.length; v++) {
    const a = chunk?.[vars[v].id];
    if (!a || a.length < count * nSteps) throw new Error(`El origen de trayectorias no ha devuelto los datos de «${vars[v].symbol}» (trayectorias ${p0 + 1}–${p0 + count}).`);
    arrays[v] = a;
  }
  return arrays;
}

/** Lee todas las trayectorias a memoria: una matriz por variable, por trayectoria (row-major). */
async function gatherAll(source, info, pace, onProgress, share) {
  const { nPaths, nSteps, vars } = info;
  const all = vars.map(() => new Float64Array(nPaths * nSteps));
  const per = chunkPathsOf(source, nPaths, nSteps, vars.length);
  for (let p0 = 0; p0 < nPaths; p0 += per) {
    await pace();
    const count = Math.min(per, nPaths - p0);
    const arrays = await readChunk(source, vars, nSteps, p0, count);
    for (let v = 0; v < vars.length; v++) {
      const a = arrays[v];
      all[v].set(a.length === count * nSteps ? a : a.subarray(0, count * nSteps), p0 * nSteps);
    }
    report(onProgress, (share * (p0 + count)) / nPaths, 'leer');
  }
  return all;
}

// ─────────────────────────────────────────────────── números y fechas ─────

const POW10 = new Float64Array(23);
const NEG10 = new Float64Array(23);
for (let i = 0; i < 23; i++) {
  POW10[i] = Number(`1e${i}`);
  NEG10[i] = Number(`1e-${i}`);
}
const ZEROS = ['', '0', '00', '000', '0000', '00000', '000000', '0000000', '00000000', '000000000', '0000000000',
  '00000000000', '000000000000', '0000000000000', '00000000000000', '000000000000000', '0000000000000000',
  '00000000000000000', '000000000000000000', '0000000000000000000', '00000000000000000000',
  '000000000000000000000', '0000000000000000000000'];

/**
 * Crea un formateador rápido de números (sin Intl): `digits` cifras significativas (null o
 * undefined = precisión completa, la representación más corta que reproduce el número) y
 * `decimal` como separador. Sin separador de miles, sin ceros de relleno. NaN e infinitos → ''.
 * @returns {(x: number) => string}
 */
export function numberFormatter(digits = null, decimal = '.') {
  const comma = decimal !== '.';
  if (digits === null || digits === undefined) {
    if (!comma) return (x) => (x - x === 0 ? `${x}` : '');
    return (x) => {
      if (x - x !== 0) return '';
      const s = `${x}`;
      const i = s.indexOf('.');
      return i === -1 ? s : s.slice(0, i) + decimal + s.slice(i + 1);
    };
  }
  const D = Math.min(Math.max(Math.floor(digits), 1), 17);
  const slow = (x) => {
    const s = String(Number(x.toPrecision(D)));
    return comma ? s.replace('.', decimal) : s;
  };
  if (D > 15) return (x) => (x - x === 0 ? slow(x) : '');
  return (x) => {
    if (x - x !== 0) return ''; // NaN, ±Infinity
    if (x === 0) return '0';
    const neg = x < 0;
    const a = neg ? -x : x;
    if (a < 1e-7 || a >= 1e15) return slow(x);
    let e;
    if (a >= 1) {
      e = 0;
      while (a >= POW10[e + 1]) e++;
    } else {
      e = -1;
      while (a < NEG10[-e]) e--;
    }
    const d = D - 1 - e; // decimales
    if (d <= 0) {
      const m = POW10[-d];
      const r = Math.round(a / m) * m;
      return neg ? `-${r}` : `${r}`;
    }
    if (d > 22) return slow(x);
    const scale = POW10[d];
    const scaled = Math.round(a * scale);
    const ip = Math.floor(scaled / scale);
    let fp = scaled - ip * scale;
    if (fp === 0) return neg ? `-${ip}` : `${ip}`;
    let dd = d;
    while (fp % 10 === 0) { fp /= 10; dd--; }
    const fs = `${fp}`;
    const pad = dd - fs.length;
    return `${neg ? '-' : ''}${ip}${decimal}${pad > 0 ? ZEROS[pad] : ''}${fs}`;
  };
}

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

/** ¿Algún instante tiene hora distinta de medianoche? (o la frecuencia es intradiaria) */
function timesHaveClock(times, freq, n = times.length) {
  if (freq === 'QH' || freq === 'H') return true;
  for (let i = 0; i < n; i++) if (times[i] % DAY !== 0) return true;
  return false;
}

/**
 * ms (hora de pared en UTC) → texto de fecha.
 * style 'iso': "2027-01-15" / "2027-01-15 13:00" (con `sep = 'T'`: "2027-01-15T13:00:00")
 * style 'es' : "15/01/2027" / "15/01/2027 13:00"
 */
export function formatDate(ms, { withTime = false, style = 'iso', sep = ' ' } = {}) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = pad2(d.getUTCMonth() + 1);
  const da = pad2(d.getUTCDate());
  let s = style === 'es' ? `${da}/${mo}/${y}` : `${y}-${mo}-${da}`;
  if (withTime) {
    const se = d.getUTCSeconds();
    s += `${sep}${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
    if (se !== 0 || sep === 'T') s += `:${pad2(se)}`;
  }
  return s;
}

/** ms → número de serie de Excel (días desde el 30/12/1899). */
export function excelSerial(ms) {
  return (ms - EXCEL_EPOCH) / DAY;
}

function dateStrings(times, n, freq, style) {
  const withTime = timesHaveClock(times, freq, n);
  const out = new Array(n);
  for (let k = 0; k < n; k++) out[k] = formatDate(times[k], { withTime, style });
  return out;
}

// ──────────────────────────────────────────────────────────────── CSV ─────

function csvQuoter(delimiter) {
  return (value) => {
    const s = value === null || value === undefined ? '' : String(value);
    if (s === '') return s;
    if (s.indexOf(delimiter) !== -1 || s.indexOf('"') !== -1 || s.indexOf('\n') !== -1 || s.indexOf('\r') !== -1
      || s.charCodeAt(0) <= 32 || s.charCodeAt(s.length - 1) <= 32) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
}

function checkCsvOptions(delimiter, decimal) {
  if (typeof delimiter !== 'string' || delimiter.length !== 1) throw new Error('El delimitador del CSV debe ser un solo carácter.');
  if (decimal !== ',' && decimal !== '.') throw new Error('El separador decimal debe ser «,» o «.».');
  if (delimiter === decimal) throw new Error('El delimitador de columnas y el separador decimal no pueden ser el mismo carácter.');
}

function inferType(col) {
  if (col.type === 'number' || col.type === 'text' || col.type === 'date') return col.type;
  const v = col.values;
  if (ArrayBuffer.isView(v)) return 'number';
  let numbers = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (x === null || x === undefined || x === '') continue;
    if (typeof x !== 'number') return 'text';
    numbers++;
  }
  return numbers > 0 ? 'number' : 'text';
}

function columnHasClock(col) {
  if (col.freq === 'QH' || col.freq === 'H') return true;
  const v = col.values;
  for (let i = 0; i < v.length; i++) if (typeof v[i] === 'number' && Number.isFinite(v[i]) && v[i] % DAY !== 0) return true;
  return false;
}

/**
 * Tabla pequeña → texto CSV.
 * @param {{ columns: Array<{ header: string, values: ArrayLike<any>, type?: 'number'|'text'|'date', freq?: string, digits?: number|null }> }} table
 *   `type` se deduce si falta (array tipado o todo números → 'number'). Las columnas 'date' llevan
 *   epoch ms y se escriben como "aaaa-mm-dd" (con " HH:MM" si la frecuencia es intradiaria o algún
 *   valor tiene hora). Las columnas pueden tener longitudes distintas (se rellena con vacío).
 * @param {{ delimiter?: string, decimal?: ','|'.', bom?: boolean, digits?: number|null, dateStyle?: 'iso'|'es', eol?: string }} [opts]
 *   Por defecto `;`, coma decimal y BOM (lo que abre bien Excel en español); `digits` null = precisión completa.
 * @returns {string}
 */
export function toCSV(table, opts = {}) {
  const { delimiter = ';', decimal = ',', bom = true, digits = null, dateStyle = 'iso', eol = '\n' } = opts;
  checkCsvOptions(delimiter, decimal);
  const columns = Array.isArray(table?.columns) ? table.columns : [];
  const quote = csvQuoter(delimiter);
  let nRows = 0;
  const cols = columns.map((c) => {
    const values = c.values ?? [];
    if (values.length > nRows) nRows = values.length;
    const type = inferType({ ...c, values });
    let fmt;
    if (type === 'number') {
      const f = numberFormatter(c.digits === undefined ? digits : c.digits, decimal);
      fmt = (x) => (typeof x === 'number' ? f(x) : (x === null || x === undefined || x === '' ? '' : quote(x)));
    } else if (type === 'date') {
      const withTime = columnHasClock({ ...c, values });
      fmt = (x) => (typeof x === 'number' ? formatDate(x, { withTime, style: dateStyle }) : (x === null || x === undefined ? '' : quote(x)));
    } else fmt = quote;
    return { header: quote(c.header ?? ''), values, fmt };
  });
  const lines = new Array(nRows + 1);
  lines[0] = cols.map((c) => c.header).join(delimiter);
  for (let i = 0; i < nRows; i++) {
    let line = '';
    for (let j = 0; j < cols.length; j++) {
      const c = cols[j];
      if (j > 0) line += delimiter;
      if (i < c.values.length) line += c.fmt(c.values[i]);
    }
    lines[i + 1] = line;
  }
  return `${bom ? '\ufeff' : ''}${lines.join(eol)}${eol}`;
}

/**
 * Trayectorias → CSV.
 * @param {object} source  ver la cabecera de este archivo
 * @param {object} [opts]
 * @param {'long'|'wide'} [opts.layout='long']
 * @param {string} [opts.delimiter=';']
 * @param {','|'.'} [opts.decimal=',']
 * @param {boolean} [opts.bom=true]       BOM UTF-8 al principio (Excel lo necesita para los acentos)
 * @param {number|null} [opts.digits=6]   cifras significativas; null = precisión completa
 * @param {'iso'|'es'} [opts.dateStyle='iso']  "2027-01-15 13:00" o "15/01/2027 13:00"
 * @param {(fraction: number, stage: string) => void} [opts.onProgress]  fracción 0–1
 * @param {() => boolean} [opts.shouldCancel]  si devuelve true se lanza ExportCancelledError
 * @param {boolean} [opts.force]          salta el bloqueo por tamaño (BLOCK_VALUES)
 * @returns {Promise<Blob>}  con 'long': un único CSV `trayectoria;paso;fecha;<SYM…>`.
 *          {Promise<Array<{ name: string, blob: Blob, symbol: string }>>}  con 'wide': un CSV por
 *          variable (`<SYM>.csv`) con `paso;fecha;t1;…;tN`.
 */
export async function pathsToCsv(source, opts = {}) {
  const { layout = 'long', delimiter = ';', decimal = ',', bom = true, digits = 6, dateStyle = 'iso', onProgress, shouldCancel, force = false } = opts;
  if (layout !== 'long' && layout !== 'wide') throw new Error('Disposición desconocida: usa «long» (larga) o «wide» (ancha).');
  checkCsvOptions(delimiter, decimal);
  const info = checkSource(source, force);
  const { nPaths, nSteps, vars, times, freq } = info;
  const pace = makePacer(shouldCancel);
  const fmt = numberFormatter(digits, decimal);
  const quote = csvQuoter(delimiter);
  const dates = dateStrings(times, nSteps, freq, dateStyle);
  const nV = vars.length;
  report(onProgress, 0, 'leer');

  // Cada trozo de texto se pasa a bytes en cuanto está listo: una cadena construida por
  // concatenación ocupa en memoria varias veces su tamaño hasta que se aplana.
  const encoder = new TextEncoder();
  if (layout === 'long') {
    const parts = [`${bom ? '\ufeff' : ''}${['trayectoria', 'paso', 'fecha', ...vars.map((v) => quote(v.symbol))].join(delimiter)}\n`];
    const stepPrefix = new Array(nSteps);
    for (let k = 0; k < nSteps; k++) stepPrefix[k] = `${delimiter}${k + 1}${delimiter}${dates[k]}`;
    const per = chunkPathsOf(source, nPaths, nSteps, nV);
    for (let p0 = 0; p0 < nPaths; p0 += per) {
      await pace();
      const count = Math.min(per, nPaths - p0);
      const arrays = await readChunk(source, vars, nSteps, p0, count);
      let text = '';
      for (let p = 0; p < count; p++) {
        const base = p * nSteps;
        const label = `${p0 + p + 1}`;
        for (let k = 0; k < nSteps; k++) {
          let line = label + stepPrefix[k];
          for (let v = 0; v < nV; v++) line += delimiter + fmt(arrays[v][base + k]);
          text += `${line}\n`;
        }
      }
      parts.push(encoder.encode(text));
      report(onProgress, (p0 + count) / nPaths, 'escribir');
    }
    return new Blob(parts, { type: MIME.csv });
  }

  // Ancha: hace falta la matriz completa de cada variable.
  const all = await gatherAll(source, info, pace, onProgress, 0.3);
  let header = `paso${delimiter}fecha`;
  for (let p = 0; p < nPaths; p++) header += `${delimiter}t${p + 1}`;
  const files = [];
  const rowsPerBlock = Math.max(1, Math.floor(100_000 / nPaths));
  for (let v = 0; v < nV; v++) {
    const a = all[v];
    const parts = [`${bom ? '\ufeff' : ''}${header}\n`];
    for (let k0 = 0; k0 < nSteps; k0 += rowsPerBlock) {
      await pace();
      const k1 = Math.min(nSteps, k0 + rowsPerBlock);
      let text = '';
      for (let k = k0; k < k1; k++) {
        let line = `${k + 1}${delimiter}${dates[k]}`;
        for (let p = 0, i = k; p < nPaths; p++, i += nSteps) line += delimiter + fmt(a[i]);
        text += `${line}\n`;
      }
      parts.push(encoder.encode(text));
      report(onProgress, 0.3 + (0.7 * (v + k1 / nSteps)) / nV, 'escribir');
    }
    files.push({ name: `${safeFileName(vars[v].symbol)}.csv`, blob: new Blob(parts, { type: MIME.csv }), symbol: vars[v].symbol });
  }
  return files;
}

function safeFileName(name) {
  const s = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+/, '').trim();
  return s === '' ? 'archivo' : s.slice(0, 120);
}

/**
 * Históricos → CSV `fecha;<SYM1>;<SYM2>…` (unión de todas las fechas; vacío donde una serie no
 * tiene dato). Es el fichero de datos de entrada del paquete reproducible: sin BOM, con precisión
 * completa, fechas ISO ("aaaa-mm-dd" o "aaaa-mm-dd HH:MM"), y se lee en Python con
 * `pandas.read_csv(ruta, sep=';', decimal=',', parse_dates=['fecha'])`.
 * @param {Array<{ symbol: string, t: Float64Array, y: Float64Array }>} seriesList  ordenadas por tiempo
 * @param {{ delimiter?: string, decimal?: ','|'.' }} [opts]
 * @returns {string}
 */
export function historiesToCsv(seriesList, opts = {}) {
  const { delimiter = ';', decimal = ',' } = opts;
  checkCsvOptions(delimiter, decimal);
  const list = Array.isArray(seriesList) ? seriesList : [];
  const quote = csvQuoter(delimiter);
  const fmt = numberFormatter(null, decimal);
  const k = list.length;
  let withTime = false;
  let total = 0;
  for (const s of list) {
    total += s.t.length;
    if (!withTime && timesHaveClock(s.t, s.freq)) withTime = true;
  }
  const lines = [['fecha', ...list.map((s, i) => quote(s.symbol ?? `V${i + 1}`))].join(delimiter)];
  const pos = new Int32Array(k);
  for (let guard = 0; guard <= total; guard++) {
    let tmin = Infinity;
    for (let i = 0; i < k; i++) {
      const p = pos[i];
      if (p < list[i].t.length && list[i].t[p] < tmin) tmin = list[i].t[p];
    }
    if (tmin === Infinity) break;
    let line = formatDate(tmin, { withTime });
    for (let i = 0; i < k; i++) {
      line += delimiter;
      const s = list[i];
      if (pos[i] < s.t.length && s.t[pos[i]] === tmin) {
        line += fmt(s.y[pos[i]]);
        pos[i]++;
        while (pos[i] < s.t.length && s.t[pos[i]] === tmin) pos[i]++; // repetidos: se queda el primero
      }
    }
    lines.push(line);
  }
  return `${lines.join('\n')}\n`;
}

// ─────────────────────────────────────────────────────────────── XLSX ─────

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

// Estilos de celda (índices de cellXfs en styles.xml).
const STYLE = { normal: 0, header: 1, date: 2, datetime: 3, wrap: 4 };

const STYLES_XML = `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">`
  + '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy\\ hh:mm"/></numFmts>'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'
  + '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF4"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
  + '<border><left/><right/><top/><bottom style="thin"><color rgb="FF8A99A8"/></bottom><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="5">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>'
  + '</cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  + '</styleSheet>';

const COL_NAMES = [];
function colName(index) {
  // 0 → A, 25 → Z, 26 → AA …
  let s = COL_NAMES[index];
  if (s !== undefined) return s;
  s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  COL_NAMES[index] = s;
  return s;
}

const RE_XML_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const RE_XML_BAD_ANY = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;
const RE_XML_ESC = /[&<>"]/;

function xmlEscape(value) {
  let s = String(value);
  if (RE_XML_BAD_ANY.test(s)) s = s.replace(RE_XML_BAD, '');
  if (!RE_XML_ESC.test(s)) return s;
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function textCell(ref, value, style) {
  let s = String(value);
  if (s.length > 32767) s = s.slice(0, 32767);
  const keep = s.charCodeAt(0) <= 32 || s.charCodeAt(s.length - 1) <= 32 || s.indexOf('\n') !== -1 || s.indexOf('  ') !== -1;
  return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t${keep ? ' xml:space="preserve"' : ''}>${xmlEscape(s)}</t></is></c>`;
}

/**
 * Nombres de hoja válidos para Excel: 31 caracteres como mucho, sin \ / ? * [ ] :, sin apóstrofo
 * al principio ni al final, no vacíos, distintos de "History" y únicos sin distinguir mayúsculas.
 * @param {string[]} names
 * @returns {string[]}
 */
export function sanitizeSheetNames(names) {
  const used = new Set();
  return names.map((raw, i) => {
    let s = String(raw ?? '').replace(/[\\/?*[\]:\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '').trim();
    if (s === '') s = `Hoja ${i + 1}`;
    if (s.toLowerCase() === 'history') s = `${s}_`;
    if (s.length > 31) s = s.slice(0, 31).trim();
    let out = s;
    for (let k = 2; used.has(out.toLowerCase()); k++) {
      const suffix = ` (${k})`;
      out = `${s.slice(0, 31 - suffix.length).trim()}${suffix}`;
    }
    used.add(out.toLowerCase());
    return out;
  });
}

/** Escritor mínimo de .xlsx en streaming: las hojas se escriben una detrás de otra, fila a fila. */
class XlsxWriter {
  /**
   * @param {string[]} sheetNames  nombres ya saneados, en el orden del libro
   * @param {{ level?: number, mtime?: Date|number }} [opts]
   */
  constructor(sheetNames, opts = {}) {
    this.level = opts.level ?? 1;
    this.mtime = opts.mtime ?? new Date();
    this.out = [];
    this.error = null;
    this.encoder = new TextEncoder();
    this.zip = new Zip((err, data) => {
      if (err) this.error = err;
      else this.out.push(data);
    });
    this.file = null;
    this.buf = '';
    this.sheetIndex = 0;
    const n = sheetNames.length;
    let types = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
    let sheets = '';
    let rels = '';
    for (let i = 1; i <= n; i++) {
      types += `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
      sheets += `<sheet name="${xmlEscape(sheetNames[i - 1])}" sheetId="${i}" r:id="rId${i}"/>`;
      rels += `<Relationship Id="rId${i}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`;
    }
    types += '</Types>';
    this.addFile('[Content_Types].xml', types);
    this.addFile('_rels/.rels', `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    this.addFile('xl/workbook.xml', `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15000"/></bookViews><sheets>${sheets}</sheets></workbook>`);
    this.addFile('xl/_rels/workbook.xml.rels', `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">${rels}<Relationship Id="rId${n + 1}" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>`);
    this.addFile('xl/styles.xml', STYLES_XML);
  }

  fail() {
    if (this.error) throw new Error('No se ha podido generar el archivo de Excel.', { cause: this.error });
  }

  addFile(path, text) {
    const f = new ZipDeflate(path, { level: 6 });
    f.mtime = this.mtime;
    this.zip.add(f);
    f.push(this.encoder.encode(text), true);
    this.fail();
  }

  /**
   * Abre la hoja siguiente.
   * @param {{ widths?: Array<number|{ min, max, width }>, frozenRows?: number, frozenCols?: number, nRows?: number, nCols?: number }} [o]
   *   `widths`: ancho de cada columna (en caracteres) o tramos `{ min, max, width }` (1-based).
   */
  beginSheet(o = {}) {
    this.sheetIndex++;
    const f = new ZipDeflate(`xl/worksheets/sheet${this.sheetIndex}.xml`, { level: this.level });
    f.mtime = this.mtime;
    this.zip.add(f);
    this.file = f;
    this.buf = '';
    const fr = o.frozenRows ?? 1;
    const fc = o.frozenCols ?? 0;
    let s = `${XML_HEAD}<worksheet xmlns="${NS_MAIN}">`;
    if (o.nRows > 0 && o.nCols > 0) s += `<dimension ref="A1:${colName(o.nCols - 1)}${o.nRows}"/>`;
    s += `<sheetViews><sheetView workbookViewId="0"${this.sheetIndex === 1 ? ' tabSelected="1"' : ''}>`;
    if (fr > 0 || fc > 0) {
      const cell = `${colName(fc)}${fr + 1}`;
      const pane = fr > 0 && fc > 0 ? 'bottomRight' : (fr > 0 ? 'bottomLeft' : 'topRight');
      s += `<pane${fc > 0 ? ` xSplit="${fc}"` : ''}${fr > 0 ? ` ySplit="${fr}"` : ''} topLeftCell="${cell}" activePane="${pane}" state="frozen"/>`;
      s += `<selection pane="${pane}" activeCell="${cell}" sqref="${cell}"/>`;
    }
    s += '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>';
    if (o.widths && o.widths.length) {
      s += '<cols>';
      o.widths.forEach((w, i) => {
        const span = typeof w === 'number' ? { min: i + 1, max: i + 1, width: w } : w;
        s += `<col min="${span.min}" max="${span.max}" width="${Math.round(span.width * 100) / 100}" customWidth="1"/>`;
      });
      s += '</cols>';
    }
    s += '<sheetData>';
    this.buf = s;
  }

  /** Añade XML de filas ya formado. */
  write(xml) {
    this.buf += xml;
    if (this.buf.length >= 65_536) this.flush(false);
  }

  flush(final) {
    const bytes = this.encoder.encode(this.buf);
    this.buf = '';
    // fflate copia el trozo a su ventana interna; en trozos de 64 kB no la hace crecer.
    const STEP = 65_536;
    if (bytes.length <= STEP) this.file.push(bytes, final);
    else {
      for (let i = 0; i < bytes.length; i += STEP) {
        const end = Math.min(bytes.length, i + STEP);
        this.file.push(bytes.subarray(i, end), final && end === bytes.length);
      }
    }
    this.fail();
  }

  endSheet() {
    this.buf += '</sheetData></worksheet>';
    this.flush(true);
    this.file = null;
  }

  /** Cierra el zip y devuelve los trozos del archivo. */
  finish() {
    this.zip.end();
    this.fail();
    return this.out;
  }
}

function estimateWidth(header, values, type, hasClock) {
  if (type === 'date') return hasClock ? 17 : 12;
  let w = String(header ?? '').length + 2;
  const n = Math.min(values.length, 400);
  for (let i = 0; i < n; i++) {
    const x = values[i];
    if (x === null || x === undefined) continue;
    let len;
    if (typeof x === 'number') len = Math.min(String(x).length, 14) + 1;
    else {
      len = 0;
      for (const line of String(x).split('\n')) if (line.length > len) len = line.length;
      len += 1;
    }
    if (len > w) w = len;
  }
  return Math.min(Math.max(w, 6), 90);
}

/** Escribe una hoja a partir de columnas `{ header, values, type }`. */
function writeColumnsSheet(writer, sheet) {
  const columns = Array.isArray(sheet.columns) ? sheet.columns : [];
  let nRows = 0;
  const cols = columns.map((c) => {
    const values = c.values ?? [];
    if (values.length > nRows) nRows = values.length;
    const type = inferType({ ...c, values });
    const clock = type === 'date' && columnHasClock({ ...c, values });
    return { header: c.header ?? '', values, type, clock, width: c.width ?? estimateWidth(c.header, values, type, clock) };
  });
  if (nRows + 1 > EXCEL_MAX_ROWS) throw new Error(`La hoja «${sheet.name ?? ''}» tiene más filas (${fmtInt(nRows + 1)}) de las que admite Excel (${fmtInt(EXCEL_MAX_ROWS)}).`);
  if (cols.length > EXCEL_MAX_COLS) throw new Error(`La hoja «${sheet.name ?? ''}» tiene más columnas de las que admite Excel (${fmtInt(EXCEL_MAX_COLS)}).`);
  writer.beginSheet({ widths: cols.map((c) => c.width), frozenRows: sheet.frozenRows ?? 1, frozenCols: sheet.frozenCols ?? 0, nRows: nRows + 1, nCols: Math.max(cols.length, 1) });
  let row = '<row r="1">';
  for (let j = 0; j < cols.length; j++) if (cols[j].header !== '') row += textCell(`${colName(j)}1`, cols[j].header, STYLE.header);
  writer.write(`${row}</row>`);
  for (let i = 0; i < nRows; i++) {
    const r = i + 2;
    row = `<row r="${r}">`;
    for (let j = 0; j < cols.length; j++) {
      const c = cols[j];
      if (i >= c.values.length) continue;
      const x = c.values[i];
      if (x === null || x === undefined || x === '') continue;
      const ref = `${colName(j)}${r}`;
      if (typeof x === 'number') {
        if (x - x !== 0) continue;
        if (c.type === 'date') row += `<c r="${ref}" s="${c.clock ? STYLE.datetime : STYLE.date}"><v>${excelSerial(x)}</v></c>`;
        else row += `<c r="${ref}"><v>${x}</v></c>`;
      } else if (typeof x === 'boolean') row += `<c r="${ref}" t="b"><v>${x ? 1 : 0}</v></c>`;
      else {
        const s = String(x);
        row += textCell(ref, s, s.length > 80 || s.indexOf('\n') !== -1 ? STYLE.wrap : 0);
      }
    }
    writer.write(`${row}</row>`);
  }
  writer.endSheet();
}

/**
 * Tablas pequeñas → libro .xlsx (síncrono).
 * @param {Array<{ name: string, columns: Array<{ header: string, values: ArrayLike<any>, type?: 'number'|'text'|'date', freq?: string, width?: number }>,
 *                 frozenRows?: number, frozenCols?: number }>} sheets
 *   Cabecera en negrita e inmovilizada; números como números; las columnas 'date' (epoch ms) como
 *   fechas de Excel con formato dd/mm/aaaa [hh:mm]; null, '' y NaN quedan como celdas vacías.
 * @param {{ mtime?: Date|number }} [opts]
 * @returns {Blob}
 */
export function toXLSX(sheets, opts = {}) {
  const list = Array.isArray(sheets) ? sheets : [];
  if (list.length === 0) throw new Error('El libro de Excel necesita al menos una hoja.');
  const names = sanitizeSheetNames(list.map((s) => s.name));
  const writer = new XlsxWriter(names, { level: 6, mtime: opts.mtime });
  for (const sheet of list) writeColumnsSheet(writer, sheet);
  return new Blob(writer.finish(), { type: MIME.xlsx });
}

/**
 * Trayectorias → libro .xlsx.
 * @param {object} source  ver la cabecera de este archivo
 * @param {object} [opts]
 * @param {'wide'|'long'} [opts.layout='wide']
 *   'wide': una hoja por variable (nombre = símbolo), una fila por paso con `paso`, `fecha` (fecha
 *           de Excel) y `t1…tN`; cabecera y dos primeras columnas inmovilizadas. Si hay más de
 *           16.382 trayectorias, cada variable se reparte en varias hojas («SYM», «SYM (2)»…).
 *   'long': hoja «Trayectorias» con `trayectoria`, `paso`, `fecha` y una columna por variable; si
 *           pasa de 1.048.575 filas continúa en «Trayectorias (2)»…
 * @param {Array<{ name, columns: [{ header, values, type }], position?: 'start'|'end' }>} [opts.extraSheets]
 *   hojas adicionales (p. ej. «Léeme», «Resumen», «Parámetros»); van delante de las de datos salvo
 *   las que lleven `position: 'end'`.
 * @param {number|null} [opts.digits=null]  cifras significativas de los valores; null = precisión completa
 * @param {(fraction: number, stage: string) => void} [opts.onProgress]
 * @param {() => boolean} [opts.shouldCancel]
 * @param {number} [opts.level=1]   nivel de compresión de las hojas de datos (1 rápido … 9 pequeño)
 * @param {boolean} [opts.force]
 * @returns {Promise<Blob>}
 */
export async function pathsToXlsx(source, opts = {}) {
  const { layout = 'wide', extraSheets = [], digits = null, onProgress, shouldCancel, force = false, level = 1, mtime } = opts;
  if (layout !== 'long' && layout !== 'wide') throw new Error('Disposición desconocida: usa «wide» (ancha) o «long» (larga).');
  const info = checkSource(source, force);
  const { nPaths, nSteps, vars, times, freq } = info;
  const nV = vars.length;
  const pace = makePacer(shouldCancel);
  const fmt = numberFormatter(digits, '.');
  const clock = timesHaveClock(times, freq, nSteps);
  const dateStyle = clock ? STYLE.datetime : STYLE.date;
  const serials = new Array(nSteps);
  for (let k = 0; k < nSteps; k++) serials[k] = Number.isFinite(times[k]) ? `${excelSerial(times[k])}` : '';
  if (nSteps + 1 > EXCEL_MAX_ROWS && layout === 'wide') {
    throw new Error(`Hay más pasos (${fmtInt(nSteps)}) que filas admite una hoja de Excel (${fmtInt(EXCEL_MAX_ROWS)}). Usa CSV o JSON.`);
  }
  if (layout === 'long' && 3 + nV > EXCEL_MAX_COLS) throw new Error('Hay más variables que columnas admite una hoja de Excel. Usa CSV o JSON.');

  // Plan de hojas.
  const before = extraSheets.filter((s) => s && s.position !== 'end');
  const after = extraSheets.filter((s) => s && s.position === 'end');
  const dataSheets = [];
  if (layout === 'wide') {
    const maxPaths = EXCEL_MAX_COLS - 2;
    for (let v = 0; v < nV; v++) {
      for (let p0 = 0, part = 1; p0 < nPaths; p0 += maxPaths, part++) {
        dataSheets.push({ name: part === 1 ? vars[v].symbol : `${vars[v].symbol} (${part})`, v, p0, p1: Math.min(nPaths, p0 + maxPaths) });
      }
    }
  } else {
    const maxRows = EXCEL_MAX_ROWS - 1;
    const pathsPerSheet = Math.max(1, Math.floor(maxRows / nSteps));
    if (nSteps > maxRows) throw new Error(`Hay más pasos (${fmtInt(nSteps)}) que filas admite una hoja de Excel. Usa CSV o JSON.`);
    for (let p0 = 0, part = 1; p0 < nPaths; p0 += pathsPerSheet, part++) {
      dataSheets.push({ name: part === 1 ? 'Trayectorias' : `Trayectorias (${part})`, p0, p1: Math.min(nPaths, p0 + pathsPerSheet) });
    }
  }
  const names = sanitizeSheetNames([...before.map((s) => s.name), ...dataSheets.map((s) => s.name), ...after.map((s) => s.name)]);
  const writer = new XlsxWriter(names, { level, mtime });
  report(onProgress, 0, 'leer');
  for (const s of before) writeColumnsSheet(writer, s);

  const dateWidth = clock ? 17 : 12;
  if (layout === 'wide') {
    const all = await gatherAll(source, info, pace, onProgress, 0.25);
    const totalCells = nV * nSteps * nPaths;
    let doneCells = 0;
    for (const sh of dataSheets) {
      await pace();
      const a = all[sh.v];
      const nCols = sh.p1 - sh.p0 + 2;
      writer.beginSheet({
        widths: [{ min: 1, max: 1, width: 7 }, { min: 2, max: 2, width: dateWidth }, { min: 3, max: nCols, width: 12 }],
        frozenRows: 1, frozenCols: 2, nRows: nSteps + 1, nCols,
      });
      // Prefijo de cada celda por columna: <c r="AB
      const pre = new Array(nCols);
      for (let j = 0; j < nCols; j++) pre[j] = `<c r="${colName(j)}`;
      let row = `<row r="1">${textCell('A1', 'paso', STYLE.header)}${textCell('B1', 'fecha', STYLE.header)}`;
      for (let p = sh.p0, j = 2; p < sh.p1; p++, j++) row += `${pre[j]}1" t="inlineStr" s="1"><is><t>t${p + 1}</t></is></c>`;
      writer.write(`${row}</row>`);
      for (let k = 0; k < nSteps; k++) {
        const r = k + 2;
        const tail = `${r}"><v>`;
        row = `<row r="${r}">${pre[0]}${tail}${k + 1}</v></c>`;
        if (serials[k] !== '') row += `${pre[1]}${r}" s="${dateStyle}"><v>${serials[k]}</v></c>`;
        for (let p = sh.p0, j = 2, i = sh.p0 * nSteps + k; p < sh.p1; p++, j++, i += nSteps) {
          const x = a[i];
          if (x - x === 0) row += `${pre[j]}${tail}${fmt(x)}</v></c>`;
        }
        writer.write(`${row}</row>`);
        doneCells += sh.p1 - sh.p0;
        if ((k & 7) === 7 || nPaths > 2000) {
          await pace();
          report(onProgress, 0.25 + (0.75 * doneCells) / totalCells, 'escribir');
        }
      }
      writer.endSheet();
    }
  } else {
    const per = chunkPathsOf(source, nPaths, nSteps, nV);
    const pre = new Array(3 + nV);
    for (let j = 0; j < pre.length; j++) pre[j] = `<c r="${colName(j)}`;
    for (const sh of dataSheets) {
      const nRows = (sh.p1 - sh.p0) * nSteps + 1;
      writer.beginSheet({
        widths: [{ min: 1, max: 1, width: 12 }, { min: 2, max: 2, width: 7 }, { min: 3, max: 3, width: dateWidth }, { min: 4, max: 3 + nV, width: 14 }],
        frozenRows: 1, frozenCols: 0, nRows, nCols: 3 + nV,
      });
      let row = `<row r="1">${textCell('A1', 'trayectoria', STYLE.header)}${textCell('B1', 'paso', STYLE.header)}${textCell('C1', 'fecha', STYLE.header)}`;
      for (let v = 0; v < nV; v++) row += textCell(`${colName(3 + v)}1`, vars[v].symbol, STYLE.header);
      writer.write(`${row}</row>`);
      let r = 2;
      for (let p0 = sh.p0; p0 < sh.p1; p0 += per) {
        await pace();
        const count = Math.min(per, sh.p1 - p0);
        const arrays = await readChunk(source, vars, nSteps, p0, count);
        let xml = '';
        for (let p = 0; p < count; p++) {
          const base = p * nSteps;
          const label = p0 + p + 1;
          for (let k = 0; k < nSteps; k++, r++) {
            const tail = `${r}"><v>`;
            xml += `<row r="${r}">${pre[0]}${tail}${label}</v></c>${pre[1]}${tail}${k + 1}</v></c>`;
            if (serials[k] !== '') xml += `${pre[2]}${r}" s="${dateStyle}"><v>${serials[k]}</v></c>`;
            for (let v = 0; v < nV; v++) {
              const x = arrays[v][base + k];
              if (x - x === 0) xml += `${pre[3 + v]}${tail}${fmt(x)}</v></c>`;
            }
            xml += '</row>';
          }
          if (xml.length > 200_000) { writer.write(xml); xml = ''; }
        }
        writer.write(xml);
        report(onProgress, (p0 + count) / nPaths, 'escribir');
      }
      writer.endSheet();
    }
  }
  for (const s of after) writeColumnsSheet(writer, s);
  pace.check();
  const blob = new Blob(writer.finish(), { type: MIME.xlsx });
  report(onProgress, 1, 'escribir');
  return blob;
}

// ─────────────────────────────────────────────────────────────── JSON ─────

function hasNonFinite(a, from, to) {
  for (let i = from; i < to; i++) if (a[i] - a[i] !== 0) return true;
  return false;
}

/**
 * Trayectorias → JSON:
 *   { "format": "riesgo-lab/trayectorias", "version": 1, "meta": …, "freq": "D", "nPaths": N,
 *     "nSteps": H, "times": ["2027-01-15", …], "variables": [{ id, symbol, name, unit }],
 *     "paths": { "<SYM>": [[…H valores] × N] } }
 * `times` son textos ISO sin huso ("aaaa-mm-dd", o "aaaa-mm-ddTHH:MM:SS" si hay horas): hora de
 * pared. Los valores no finitos se escriben como null. Se construye trozo a trozo.
 * @param {object} source
 * @param {{ meta?: any, digits?: number|null, onProgress?, shouldCancel?, force?: boolean }} [opts]
 *   `digits` null (por defecto) = precisión completa.
 * @returns {Promise<Blob>}
 */
export async function pathsToJson(source, opts = {}) {
  const { meta = null, digits = null, onProgress, shouldCancel, force = false } = opts;
  const info = checkSource(source, force);
  const { nPaths, nSteps, vars, times, freq } = info;
  const nV = vars.length;
  const pace = makePacer(shouldCancel);
  const fmt = digits === null || digits === undefined ? null : numberFormatter(digits, '.');
  const clock = timesHaveClock(times, freq, nSteps);
  const timeStrings = new Array(nSteps);
  for (let k = 0; k < nSteps; k++) timeStrings[k] = formatDate(times[k], { withTime: clock, sep: 'T' });
  const head = `{"format":${JSON.stringify(TRAJECTORIES_FORMAT)},"version":${TRAJECTORIES_VERSION},"meta":${JSON.stringify(meta ?? null)}`
    + `,"freq":${JSON.stringify(freq)},"nPaths":${nPaths},"nSteps":${nSteps},"times":${JSON.stringify(timeStrings)}`
    + `,"variables":${JSON.stringify(vars.map((v) => ({ id: v.id, symbol: v.symbol, name: v.name, unit: v.unit })))},"paths":{`;
  const parts = vars.map(() => []);
  const encoder = new TextEncoder();
  const per = chunkPathsOf(source, nPaths, nSteps, nV);
  report(onProgress, 0, 'leer');
  for (let p0 = 0; p0 < nPaths; p0 += per) {
    await pace();
    const count = Math.min(per, nPaths - p0);
    const arrays = await readChunk(source, vars, nSteps, p0, count);
    for (let v = 0; v < nV; v++) {
      const a = arrays[v];
      let text = '';
      for (let p = 0; p < count; p++) {
        const from = p * nSteps;
        const to = from + nSteps;
        let rowText;
        if (fmt === null && !hasNonFinite(a, from, to)) rowText = a.subarray(from, to).join(',');
        else {
          rowText = '';
          for (let i = from; i < to; i++) {
            const x = a[i];
            rowText += `${i > from ? ',' : ''}${x - x === 0 ? (fmt ? fmt(x) : `${x}`) : 'null'}`;
          }
        }
        text += `${p0 + p > 0 ? ',' : ''}[${rowText}]`;
      }
      parts[v].push(encoder.encode(text));
    }
    report(onProgress, (p0 + count) / nPaths, 'escribir');
  }
  const out = [head];
  for (let v = 0; v < nV; v++) {
    out.push(`${v > 0 ? ',' : ''}${JSON.stringify(vars[v].symbol)}:[`);
    for (const s of parts[v]) out.push(s);
    out.push(']');
  }
  out.push('}}\n');
  return new Blob(out, { type: MIME.json });
}

// ──────────────────────────────────────────────────────────────── ZIP ─────

const STORED_EXTENSIONS = /\.(?:xlsx|xlsm|docx|pptx|zip|gz|png|jpe?g|gif|webp|pdf|7z)$/i;

function zipEntryName(name, used) {
  let s = String(name ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  s = s.split('/').filter((seg) => seg !== '' && seg !== '.' && seg !== '..').join('/');
  if (s === '') s = 'archivo';
  let out = s;
  for (let k = 2; used.has(out.toLowerCase()); k++) {
    const dot = s.lastIndexOf('.');
    const slash = s.lastIndexOf('/');
    out = dot > slash + 1 ? `${s.slice(0, dot)} (${k})${s.slice(dot)}` : `${s} (${k})`;
  }
  used.add(out.toLowerCase());
  return out;
}

async function toBytes(data) {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data && typeof data.arrayBuffer === 'function') return new Uint8Array(await data.arrayBuffer());
  throw new TypeError('Contenido no válido para el zip: se esperaba texto, Uint8Array o Blob.');
}

/**
 * Empaqueta varios archivos en un .zip (nombres en UTF-8; se admiten carpetas con «/»).
 * Los formatos ya comprimidos (.xlsx, .zip, .png…) se guardan sin recomprimir.
 * @param {Array<{ name: string, data: string|Uint8Array|ArrayBuffer|Blob }>} files
 * @param {{ onProgress?: (fraction: number, name: string) => void, shouldCancel?: () => boolean, level?: number, mtime?: Date|number }} [opts]
 *   `level`: nivel de compresión 0–9 (por defecto 6, o 3 para ficheros de más de 8 MB).
 * @returns {Promise<Blob>}
 */
export async function zipFiles(files, opts = {}) {
  const list = Array.isArray(files) ? files : [];
  const { onProgress, shouldCancel, level } = opts;
  const mtime = opts.mtime ?? new Date();
  const pace = makePacer(shouldCancel);
  const out = [];
  let error = null;
  const zip = new Zip((err, data) => {
    if (err) error = err;
    else out.push(data);
  });
  const used = new Set();
  let total = 0;
  for (const f of list) total += typeof f.data === 'string' ? f.data.length : (f.data?.size ?? f.data?.byteLength ?? 0);
  let done = 0;
  const STEP = 1 << 20;
  for (const f of list) {
    await pace();
    const name = zipEntryName(f.name, used);
    const bytes = await toBytes(f.data);
    // Nivel 6 para lo pequeño; los ficheros grandes (decenas de MB de CSV o JSON) a nivel 3, bastante más rápido.
    const entry = STORED_EXTENSIONS.test(name) ? new ZipPassThrough(name) : new ZipDeflate(name, { level: level ?? (bytes.length > 8_000_000 ? 3 : 6) });
    entry.mtime = mtime;
    zip.add(entry);
    if (bytes.length === 0) entry.push(new Uint8Array(0), true);
    for (let i = 0; i < bytes.length; i += STEP) {
      const end = Math.min(bytes.length, i + STEP);
      entry.push(bytes.subarray(i, end), end === bytes.length);
      if (error) throw new Error('No se ha podido generar el archivo .zip.', { cause: error });
      done += end - i;
      if (typeof onProgress === 'function') onProgress(total > 0 ? Math.min(done / total, 1) : 1, name);
      await pace();
    }
  }
  zip.end();
  if (error) throw new Error('No se ha podido generar el archivo .zip.', { cause: error });
  if (typeof onProgress === 'function') onProgress(1, '');
  return new Blob(out, { type: MIME.zip });
}

// ─────────────────────────────────────── base64 de Float64 (little-endian) ─────

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + CHUNK)));
  return btoa(bin);
}

function base64ToBytes(text) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
  const bin = atob(text);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function swap8(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 8) for (let k = 0; k < 8; k++) out[i + k] = bytes[i + 7 - k];
  return out;
}

/** Float64Array (o lista de números) → base64 de sus bytes en little-endian. Exacto bit a bit. */
export function encodeF64(arr) {
  const a = arr instanceof Float64Array ? arr : Float64Array.from(arr ?? []);
  let bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  if (!LITTLE_ENDIAN) bytes = swap8(bytes);
  return bytesToBase64(bytes);
}

/** Inversa de `encodeF64`. */
export function decodeF64(text) {
  if (typeof text !== 'string') throw new Error('Datos numéricos dañados: se esperaba texto en base64.');
  let bytes;
  try {
    bytes = base64ToBytes(text);
  } catch (err) {
    throw new Error('Datos numéricos dañados: el base64 no es válido.', { cause: err });
  }
  if (bytes.length % 8 !== 0) throw new Error('Datos numéricos dañados: la longitud no es múltiplo de 8 bytes.');
  if (!LITTLE_ENDIAN) bytes = swap8(bytes);
  const out = new Float64Array(bytes.length / 8);
  new Uint8Array(out.buffer).set(bytes);
  return out;
}

/**
 * Trocea un Float64Array en textos base64 de `maxPoints` puntos como mucho (para almacenes con
 * límite de tamaño por clave). Un array vacío da `[]`.
 * @returns {string[]}
 */
export function chunkF64(arr, maxPoints = 50_000) {
  const a = arr instanceof Float64Array ? arr : Float64Array.from(arr ?? []);
  const size = Math.max(1, Math.floor(maxPoints));
  const out = [];
  for (let i = 0; i < a.length; i += size) out.push(encodeF64(a.subarray(i, Math.min(a.length, i + size))));
  return out;
}

/** Inversa de `chunkF64`: une los trozos en un solo Float64Array. */
export function joinF64(chunks) {
  const list = (Array.isArray(chunks) ? chunks : []).map((c) => decodeF64(c));
  let n = 0;
  for (const a of list) n += a.length;
  const out = new Float64Array(n);
  let pos = 0;
  for (const a of list) { out.set(a, pos); pos += a.length; }
  return out;
}

// ──────────────────────────────────────────────────────────── proyecto ─────

const TYPED = {
  Float32Array, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
};

function projectReplacer(key, value) {
  if (typeof value === 'number') {
    if (value - value === 0) return value;
    return { $num: Number.isNaN(value) ? 'NaN' : (value > 0 ? 'Infinity' : '-Infinity') };
  }
  if (value instanceof Float64Array) return { $f64: encodeF64(value) };
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    const name = value.constructor.name;
    if (Object.hasOwn(TYPED, name)) {
      if (!LITTLE_ENDIAN && value.BYTES_PER_ELEMENT > 1) return { $f64: encodeF64(Float64Array.from(value)), $as: name };
      return { $typed: name, b64: bytesToBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
    }
    return Array.from(value, (x) => (typeof x === 'bigint' ? String(x) : x));
  }
  return value;
}

function projectReviver(key, value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  if (typeof value.$f64 === 'string') {
    const a = decodeF64(value.$f64);
    return typeof value.$as === 'string' && Object.hasOwn(TYPED, value.$as) ? TYPED[value.$as].from(a) : a;
  }
  if (typeof value.$num === 'string') {
    if (value.$num === 'NaN') return NaN;
    if (value.$num === 'Infinity') return Infinity;
    if (value.$num === '-Infinity') return -Infinity;
    return value;
  }
  if (typeof value.$typed === 'string' && typeof value.b64 === 'string' && Object.hasOwn(TYPED, value.$typed)) {
    const bytes = base64ToBytes(value.b64);
    const Ctor = TYPED[value.$typed];
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return new Ctor(copy.buffer, 0, Math.floor(bytes.length / Ctor.BYTES_PER_ELEMENT));
  }
  return value;
}

/**
 * Proyecto + series → texto JSON para guardar en disco.
 * Los Float64Array (en las series o en cualquier parte del proyecto) se guardan como base64 de
 * sus bytes little-endian (`{"$f64": "…"}`), así que la ida y vuelta es exacta bit a bit; los
 * NaN e infinitos sueltos se conservan como `{"$num": "NaN"}`.
 * @param {object} project
 * @param {{ [id: string]: object } | Map<string, object>} seriesById   Series = { id, t, y, freq, source, … }
 * @param {{ savedAt?: number|Date, pretty?: boolean }} [opts]
 * @returns {string}  `{ "format": "riesgo-lab/proyecto", "version": 1, "app", "savedAt", "project", "series" }`
 */
export function serializeProject(project, seriesById, opts = {}) {
  if (!project || typeof project !== 'object') throw new TypeError('No hay proyecto que guardar.');
  const series = {};
  const entries = seriesById instanceof Map ? seriesById.entries() : Object.entries(seriesById ?? {});
  for (const [id, s] of entries) if (s && id !== '__proto__') series[id] = s;
  const savedAt = new Date(opts.savedAt ?? Date.now()).toISOString();
  const doc = { format: PROJECT_FORMAT, version: PROJECT_VERSION, app: 'Laboratorio de trayectorias', savedAt, project, series };
  return JSON.stringify(doc, projectReplacer, opts.pretty ? 1 : undefined);
}

/**
 * Inversa de `serializeProject`.
 * @param {string} text
 * @returns {{ project: object, seriesById: { [id: string]: object }, savedAt: string|null, version: number }}
 * @throws {Error} en castellano si el archivo no es un proyecto de esta aplicación, está dañado
 *   o se guardó con una versión posterior.
 */
export function deserializeProject(text) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error('El archivo está vacío: no contiene ningún proyecto.');
  let doc;
  try {
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, projectReviver);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Datos numéricos dañados')) {
      throw new Error('El archivo del proyecto está dañado: no se han podido recuperar las series.', { cause: err });
    }
    throw new Error('El archivo no es un proyecto del Laboratorio de trayectorias (no es un JSON válido).', { cause: err });
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('El archivo no es un proyecto del Laboratorio de trayectorias.');
  if (doc.format !== PROJECT_FORMAT) {
    if (doc.format === TRAJECTORIES_FORMAT) throw new Error('Este archivo contiene trayectorias exportadas, no un proyecto. Abre el archivo de proyecto (.json) que guardaste desde la aplicación.');
    if (doc.format === 'riesgo-lab/receta') throw new Error('Este archivo es una receta de simulación, no un proyecto. Abre el archivo de proyecto (.json) que guardaste desde la aplicación.');
    throw new Error('El archivo no es un proyecto del Laboratorio de trayectorias.');
  }
  if (!Number.isInteger(doc.version) || doc.version < 1) throw new Error('El archivo del proyecto no indica una versión válida.');
  if (doc.version > PROJECT_VERSION) throw new Error(`El proyecto se guardó con una versión más reciente de la aplicación (formato ${doc.version}). Actualiza la aplicación para abrirlo.`);
  if (!doc.project || typeof doc.project !== 'object') throw new Error('El archivo del proyecto está incompleto: falta el proyecto.');
  const seriesById = {};
  for (const [id, s] of Object.entries(doc.series ?? {})) {
    if (id === '__proto__') continue;
    if (!s || !(s.t instanceof Float64Array) || !(s.y instanceof Float64Array) || s.t.length !== s.y.length) {
      throw new Error(`El archivo del proyecto está dañado: la serie «${id}» no se ha podido recuperar.`);
    }
    seriesById[id] = s;
  }
  return { project: doc.project, seriesById, savedAt: typeof doc.savedAt === 'string' ? doc.savedAt : null, version: doc.version };
}
