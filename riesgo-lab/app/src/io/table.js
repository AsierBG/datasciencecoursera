// Interpretación de una tabla en bruto (ver parse.js): dónde está la cabecera, de qué tipo es cada
// columna, en qué formato vienen fechas y números y qué disposición tiene (ancha o larga).
// El resultado de `analyzeTable` es una PROPUESTA que la interfaz enseña y el usuario corrige;
// series.js la usa para construir las series.
//
// Convenio de tiempos: epoch ms en hora de pared codificada como UTC (engine/core/time.js).
// Una fecha con desfase ("2024-03-31T02:00:00+02:00") conserva la hora tal como está escrita.

import { MS } from '../engine/core/time.js';

const DAY = MS.DAY;
const HOUR = MS.HOUR;
const MIN = MS.MIN;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30); // día 0 del calendario de Excel
const SAMPLE = 2000;

// ───────────────────────────────────────────────────────────── celdas ─────

/** ¿Es una celda de fecha de Excel (`{ t: ms }`)? */
export function isDateCell(v) {
  return v !== null && typeof v === 'object' && typeof v.t === 'number';
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

/** "31/03/2024" o "31/03/2024 02:00" (con segundos solo si los hay). */
export function formatTime(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  let s = `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  const h = d.getUTCHours();
  const mi = d.getUTCMinutes();
  const se = d.getUTCSeconds();
  if (h || mi || se) s += ` ${pad2(h)}:${pad2(mi)}${se ? `:${pad2(se)}` : ''}`;
  return s;
}

/** Texto de una celda para enseñarla (las fechas de Excel como dd/mm/aaaa [HH:MM]). */
export function cellToString(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (isDateCell(v)) {
    if (v.t >= EXCEL_EPOCH && v.t < EXCEL_EPOCH + 2 * DAY) { // solo hora
      const tod = v.t - EXCEL_EPOCH;
      return `${pad2(Math.floor(tod / HOUR))}:${pad2(Math.floor((tod % HOUR) / MIN))}`;
    }
    return formatTime(v.t);
  }
  return String(v);
}

function isBlankCell(v) {
  return v === null || v === undefined || (typeof v === 'string' && (v === '' || v.trim() === ''));
}

function isBlankRow(row) {
  if (!row) return true;
  for (let j = 0; j < row.length; j++) if (!isBlankCell(row[j])) return false;
  return true;
}

function normText(s) {
  return String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9#%€$]+/g, ' ').trim();
}

// ─────────────────────────────────────────────────── datos faltantes ─────

const MISSING = new Set([
  '', '-', '--', '---', '–', '—', '.', '..', '...', '…', '*', '**', '?', '#####',
  'n.d.', 'n.d', 'nd', 'n/d', 'n.a.', 'n.a', 'na', 'n/a', 'nan', 'null', 'nulo', 'nil', 'none', 'missing',
  's/d', 's.d.', 'sd', 'sin dato', 'sin datos', 'no disponible', 'n.disp.', 'no data',
  '#n/a', '#n/d', '#na', '#n/a n/a', 'inf', '-inf', '+inf', 'infinity', '-infinity',
]);
const RE_ERROR_CELL = /^#[^\s]+[!?]$|^#n\/[ad]/;

/**
 * ¿La celda es un "dato faltante"? Vacía, null, NaN, o un marcador habitual:
 * "-", "n.d.", "NA", "#N/A", "#¡DIV/0!", "sin datos"…
 */
export function isMissing(v) {
  if (v === null || v === undefined) return true;
  if (typeof v === 'number') return !Number.isFinite(v);
  if (typeof v !== 'string') return false;
  if (v === '') return true;
  const c = v.charCodeAt(0);
  if (c >= 48 && c <= 57) return false; // empieza por dígito
  const s = v.trim().toLowerCase();
  return MISSING.has(s) || (s.charCodeAt(0) === 35 && RE_ERROR_CELL.test(s));
}

// ──────────────────────────────────────────────────────────── números ─────

const DEFAULT_NF = { decimal: ',', thousands: '.' };
const CUR = '(?:€|\\$|£|¥|US\\$|EUR|USD|GBP|CHF|JPY)';
const RE_FAST_COMMA = /^[+-]?\d+(?:,\d+)?$/;
const RE_FAST_POINT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
// 1 signo · 2 "(" · 3 signo · 4 cuerpo · 5 exponente · 6 espacio · 7 ")" · 8 signo final · 9 espacio · 10 unidad
const RE_NUMBER = new RegExp(
  `^([-+]?)\\s*(?:${CUR})?\\s*(\\()?\\s*([-+]?)\\s*(?:${CUR})?\\s*` +
  `(\\d[\\d.,' ]*|[.,]\\d+)(?:e([-+]?\\d+))?(\\s*)(\\))?\\s*(-)?(\\s*)` +
  `(%|‰|${CUR}(?:/[^\\s()]{1,12})?|[a-zµ°º][^\\s()]{0,15})?$`, 'i');
const RE_SPACE_GROUPS = /^\d{1,3}(?:[ ']\d{3})+(?:[.,]\d+)?$/;
const RE_UNIT_NEEDS_SPACE = /^[a-zµ°º]/i;

function validGroups(s, ch) {
  const parts = s.split(ch);
  if (parts.length < 2) return false;
  if (parts[0].length < 1 || parts[0].length > 3) return false;
  for (let i = 1; i < parts.length; i++) if (parts[i].length !== 3) return false;
  return true;
}

function countCh(s, ch) {
  let c = 0;
  for (let i = s.indexOf(ch); i !== -1; i = s.indexOf(ch, i + 1)) c++;
  return c;
}

/** Camino lento de parseNumber. Devuelve `{ value, unit, body }` o null si no es un número. */
function numberDetail(raw, dec, thou, percentMode) {
  let s = raw.replace(/[\u00a0\u202f\u2009\u2007]/g, ' ').trim();
  if (s === '' || s.length > 48) return null;
  s = s.replace(/[\u2212\u2013\u2014]/g, '-');
  const m = RE_NUMBER.exec(s);
  if (!m) return null;
  if ((m[2] === undefined) !== (m[7] === undefined)) return null; // paréntesis desparejado
  const unit = m[10] ?? '';
  if (unit && RE_UNIT_NEEDS_SPACE.test(unit) && !/^(?:eur|usd|gbp|chf|jpy)\b/i.test(unit)) {
    // Una unidad con letras debe ir separada por un espacio ("100 MWh" sí, "3M" o "1T24" no).
    if (!(m[4].endsWith(' ') || m[6] || m[9])) return null;
  }
  let body = m[4].trim().replace(/[.,]+$/, '');
  if (body === '') return null;
  const hadSpaces = body.indexOf(' ') !== -1 || body.indexOf("'") !== -1;
  if (hadSpaces) {
    if (!RE_SPACE_GROUPS.test(body)) return null;
    body = body.replace(/[ ']/g, '');
  }
  const cleanBody = body;
  const nd = countCh(body, '.');
  const nc = countCh(body, ',');
  let intPart = body;
  let fracPart = '';
  if (nd > 0 && nc > 0) {
    // Con los dos separadores, el último es el decimal (la estructura manda sobre la configuración).
    const pos = Math.max(body.lastIndexOf('.'), body.lastIndexOf(','));
    const decCh = body[pos];
    if (countCh(body, decCh) !== 1) return null;
    intPart = body.slice(0, pos);
    fracPart = body.slice(pos + 1);
    const thCh = decCh === '.' ? ',' : '.';
    if (!validGroups(intPart, thCh)) return null;
    intPart = intPart.split(thCh).join('');
  } else if (nd + nc > 0) {
    const ch = nd > 0 ? '.' : ',';
    const k = nd + nc;
    const grouped = validGroups(body, ch);
    let asDecimal;
    if (k > 1) {
      if (!grouped) return null; // "1.2.3" no es un número
      asDecimal = false;
    } else if (ch === dec) {
      asDecimal = true;
    } else {
      // El "otro" separador, una sola vez: es de miles solo si agrupa bien y así está configurado.
      asDecimal = !(grouped && thou === ch && body[0] !== '0');
    }
    if (asDecimal) {
      const pos = body.indexOf(ch);
      intPart = body.slice(0, pos);
      fracPart = body.slice(pos + 1);
    } else {
      intPart = body.split(ch).join('');
    }
  }
  let value = Number(`${intPart || '0'}${fracPart ? `.${fracPart}` : ''}${m[5] ? `e${m[5]}` : ''}`);
  if (!Number.isFinite(value)) return null;
  if (m[1] === '-' || m[3] === '-' || m[2] !== undefined || m[8] !== undefined) value = -value;
  if (percentMode === 'fraction') {
    if (unit === '%') value /= 100;
    else if (unit === '‰') value /= 1000;
  }
  return { value, unit, body: cleanBody, hadSpaces };
}

/**
 * Texto → número según el formato numérico del fichero.
 * Admite separador de miles (punto, coma, espacio, apóstrofo), signo delante o detrás ("123-"),
 * negativos entre paréntesis, símbolos de moneda y unidades ("45,3 €/MWh"), notación científica
 * y porcentajes: "12,5 %" → 12.5 (el número tal como está escrito; con
 * `numberFormat.percent = 'fraction'` → 0.125).
 * Devuelve NaN si el texto es un dato faltante o no es un número (distínguelos con `isMissing`).
 * Si el separador "de miles" aparece de forma incompatible con miles ("1.5" con decimal coma),
 * se interpreta como decimal.
 *
 * @param {string|number} value
 * @param {{ decimal: ','|'.', thousands?: '.'|','|' '|'', percent?: 'keep'|'fraction' }} [numberFormat]
 * @returns {number}
 */
export function parseNumber(value, numberFormat = DEFAULT_NF) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return NaN;
  const dec = numberFormat?.decimal === '.' ? '.' : ',';
  if (dec === ',') {
    if (RE_FAST_COMMA.test(value)) return value.indexOf(',') === -1 ? +value : +value.replace(',', '.');
  } else if (RE_FAST_POINT.test(value)) {
    return +value;
  }
  const thou = numberFormat?.thousands ?? (dec === ',' ? '.' : ',');
  const d = numberDetail(value, dec, thou, numberFormat?.percent);
  return d ? d.value : NaN;
}

/** Pista sobre el separador decimal que da un texto numérico. */
function numberEvidence(body, acc) {
  const nd = countCh(body, '.');
  const nc = countCh(body, ',');
  if (nd === 0 && nc === 0) {
    if (body.length >= 4) acc.intLong++; else acc.intShort++;
    return;
  }
  if (nd > 0 && nc > 0) {
    if (body.lastIndexOf(',') > body.lastIndexOf('.')) acc.strongComma++; else acc.strongPoint++;
    return;
  }
  const ch = nd > 0 ? '.' : ',';
  const k = nd + nc;
  if (k > 1) { // varios iguales: son de miles → el decimal es el otro
    if (ch === '.') acc.strongComma++; else acc.strongPoint++;
    return;
  }
  const pos = body.indexOf(ch);
  const before = pos;
  const after = body.length - pos - 1;
  if (after !== 3 || before > 3 || before === 0 || body[0] === '0') {
    if (ch === ',') acc.strongComma++; else acc.strongPoint++;
  } else if (ch === ',') acc.ambComma++;
  else acc.ambPoint++;
}

function newEvidence() {
  return { strongComma: 0, strongPoint: 0, ambComma: 0, ambPoint: 0, intShort: 0, intLong: 0, spaces: 0, n: 0 };
}

function gatherEvidence(strings) {
  const acc = newEvidence();
  for (const s of strings) {
    if (typeof s !== 'string') continue;
    const d = numberDetail(s, ',', '.', 'keep');
    if (!d) continue;
    acc.n++;
    if (d.hadSpaces) acc.spaces++;
    numberEvidence(d.body, acc);
  }
  return acc;
}

function decideNumberFormat(evidences, hintDelimiter) {
  let strongComma = 0;
  let strongPoint = 0;
  let spaces = 0;
  let anyAmb = false;
  for (const e of evidences) {
    strongComma += e.strongComma;
    strongPoint += e.strongPoint;
    spaces += e.spaces;
    if (e.ambComma + e.ambPoint > 0) anyAmb = true;
  }
  const fallback = hintDelimiter === ',' ? '.' : ',';
  let decimal;
  let ambiguous = false;
  let ambChar = null;
  if (strongComma + strongPoint > 0) {
    decimal = strongComma === strongPoint ? fallback : (strongComma > strongPoint ? ',' : '.');
  } else if (anyAmb) {
    // Solo hay casos del tipo "1.234" / "32,455": ¿miles o tres decimales?
    let voteComma = 0;
    let votePoint = 0;
    for (const e of evidences) {
      const amb = e.ambComma + e.ambPoint;
      if (amb === 0) continue;
      const ch = e.ambComma >= e.ambPoint ? ',' : '.';
      const other = ch === ',' ? '.' : ',';
      let dec;
      let w = 1;
      if (e.intLong > 0) { dec = ch; w = 2; } // hay enteros de 4+ cifras sin separador: no se usan miles
      else if (e.intShort > 0) dec = other; // mezcla de "950" y "1.234": son miles
      else if (ch === '.' && hintDelimiter === ';') dec = other; // CSV con «;» (configuración con coma decimal): el punto es de miles
      else dec = ch; // todas las celdas con tres cifras detrás: decimales
      if (dec === ',') voteComma += w; else votePoint += w;
      ambChar = ch;
    }
    decimal = voteComma === votePoint ? fallback : (voteComma > votePoint ? ',' : '.');
    ambiguous = true;
  } else {
    decimal = fallback;
  }
  const mixed = strongComma > 0 && strongPoint > 0 && Math.min(strongComma, strongPoint) > 0.02 * (strongComma + strongPoint);
  let thousands = decimal === ',' ? '.' : ',';
  if (mixed) thousands = '';
  return { decimal, thousands, ambiguous, ambChar, mixed, spaces: spaces > 0 };
}

/**
 * Detecta el formato numérico de una muestra de textos.
 * @returns {{ decimal: ','|'.', thousands: '.'|','|'', ambiguous: boolean }}
 *   `ambiguous`: solo había casos como "1.234" (¿miles o tres decimales?) y se ha decidido por indicios.
 */
export function detectNumberFormat(strings, hintDelimiter) {
  const r = decideNumberFormat([gatherEvidence(strings)], hintDelimiter);
  return { decimal: r.decimal, thousands: r.thousands, ambiguous: r.ambiguous };
}

// ───────────────────────────────────────────────────────────── fechas ─────

/** Formatos de fecha que entiende `parseDate` (para el selector de la interfaz). */
export const DATE_FORMATS = [
  { id: 'dd/mm/yyyy', label: 'día/mes/año', example: '31/01/2024 · 31-01-24 · 31.01.2024 13:00' },
  { id: 'mm/dd/yyyy', label: 'mes/día/año (EE. UU.)', example: '01/31/2024' },
  { id: 'yyyy-mm-dd', label: 'año-mes-día (ISO)', example: '2024-01-31 · 2024-01-31T13:00:00+01:00' },
  { id: 'yyyymmdd', label: 'añomesdía sin separadores', example: '20240131' },
  { id: 'dd-mmm-yyyy', label: 'día, mes con nombre y año', example: '31-ene-2024 · 31 de enero de 2024' },
  { id: 'mmm dd, yyyy', label: 'mes con nombre, día y año (inglés)', example: 'Jan 31, 2024' },
  { id: 'mm/yyyy', label: 'mes/año', example: '01/2024' },
  { id: 'yyyy-mm', label: 'año-mes', example: '2024-01 · 2024M01' },
  { id: 'yyyymm', label: 'añomes sin separadores', example: '202401' },
  { id: 'mmm-yyyy', label: 'mes con nombre y año', example: 'ene-24 · enero 2024' },
  { id: 'yyyy-Qq', label: 'trimestre', example: '2024-Q1 · T1 2024 · 1T24' },
  { id: 'yyyy', label: 'año', example: '2024' },
  { id: 'excel', label: 'número de serie de Excel', example: '45322' },
  { id: 'unix-s', label: 'segundos desde 1970 (Unix)', example: '1706659200' },
  { id: 'unix-ms', label: 'milisegundos desde 1970', example: '1706659200000' },
];

const FORMAT_ALIASES = {
  'dd/mm/yyyy': 'dd/mm/yyyy', 'dd-mm-yyyy': 'dd/mm/yyyy', 'dd.mm.yyyy': 'dd/mm/yyyy', 'd/m/yy': 'dd/mm/yyyy',
  'd/m/yyyy': 'dd/mm/yyyy', 'dd/mm/yy': 'dd/mm/yyyy', 'd-m-yy': 'dd/mm/yyyy', 'd.m.yy': 'dd/mm/yyyy', dmy: 'dd/mm/yyyy',
  'mm/dd/yyyy': 'mm/dd/yyyy', 'm/d/yy': 'mm/dd/yyyy', 'm/d/yyyy': 'mm/dd/yyyy', 'mm-dd-yyyy': 'mm/dd/yyyy', 'mm/dd/yy': 'mm/dd/yyyy', mdy: 'mm/dd/yyyy',
  'yyyy-mm-dd': 'yyyy-mm-dd', 'yyyy/mm/dd': 'yyyy-mm-dd', 'yyyy.mm.dd': 'yyyy-mm-dd', iso: 'yyyy-mm-dd', iso8601: 'yyyy-mm-dd', ymd: 'yyyy-mm-dd',
  yyyymmdd: 'yyyymmdd',
  'dd-mmm-yyyy': 'dd-mmm-yyyy', 'dd mmm yyyy': 'dd-mmm-yyyy', 'd-mmm-yy': 'dd-mmm-yyyy', 'dd-mmm-yy': 'dd-mmm-yyyy',
  'mmm dd, yyyy': 'mmm dd, yyyy', 'mmm d, yyyy': 'mmm dd, yyyy',
  'mm/yyyy': 'mm/yyyy', 'mm-yyyy': 'mm/yyyy', 'm/yyyy': 'mm/yyyy', 'mm.yyyy': 'mm/yyyy',
  'yyyy-mm': 'yyyy-mm', 'yyyy/mm': 'yyyy-mm', yyyymm: 'yyyymm',
  'mmm-yyyy': 'mmm-yyyy', 'mmm-yy': 'mmm-yyyy', 'mmm yyyy': 'mmm-yyyy', 'yyyy-mmm': 'mmm-yyyy',
  'yyyy-qq': 'yyyy-Qq', 'yyyy-q': 'yyyy-Qq', 'qq yyyy': 'yyyy-Qq', 'yyyy-tt': 'yyyy-Qq', quarter: 'yyyy-Qq', trimestre: 'yyyy-Qq',
  yyyy: 'yyyy', year: 'yyyy',
  excel: 'excel', 'excel-serial': 'excel', serial: 'excel',
  'unix-s': 'unix-s', unix: 'unix-s', 'unix-ms': 'unix-ms',
};

function canonicalFormat(format) {
  if (!format) return null;
  const key = String(format).trim().toLowerCase().replace(/\s+hh:mm(:ss)?$/, '');
  return FORMAT_ALIASES[key] ?? null;
}

const MONTHS = {
  // castellano
  ene: 1, enero: 1, feb: 2, febrero: 2, mar: 3, marzo: 3, abr: 4, abril: 4, may: 5, mayo: 5, jun: 6, junio: 6,
  jul: 7, julio: 7, ago: 8, agosto: 8, sep: 9, sept: 9, set: 9, septiembre: 9, setiembre: 9, oct: 10, octubre: 10,
  nov: 11, noviembre: 11, dic: 12, diciembre: 12,
  // inglés
  jan: 1, january: 1, february: 2, march: 3, apr: 4, april: 4, june: 6, july: 7, aug: 8, august: 8,
  september: 9, october: 10, november: 11, dec: 12, december: 12,
  // portugués (OMIP), catalán, alemán
  janeiro: 1, fev: 2, fevereiro: 2, marco: 3, mai: 5, maio: 5, junho: 6, julho: 7, setembro: 9, out: 10, outubro: 10,
  novembro: 11, dez: 12, dezembro: 12,
  gen: 1, gener: 1, febr: 2, febrer: 2, marc: 3, maig: 5, juny: 6, juliol: 7, agost: 8, setembre: 9, des: 12, desembre: 12,
  mrz: 3, okt: 10,
};

function monthFromName(s) {
  const k = s.normalize('NFD').replace(/[\u0300-\u036f.]/g, '').toLowerCase();
  return MONTHS[k] || 0;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function daysInMonth(y, m) {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return DAYS_IN_MONTH[m - 1];
}

function fullYear(str) {
  const y = +str;
  if (str.length <= 2) return y < 70 ? 2000 + y : 1900 + y;
  return y;
}

function makeDate(y, m, d) {
  if (!(y >= 1700 && y <= 2300) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= daysInMonth(y, m))) return NaN;
  return Date.UTC(y, m - 1, d);
}

/** Parte horaria capturada por TIME: (h, min, s, am/pm) → ms desde medianoche, o NaN. */
function timeMs(h, mi, se, ap) {
  if (h === undefined) return 0;
  let hh = +h;
  const mm = mi === undefined ? 0 : +mi;
  const ss = se === undefined ? 0 : +se;
  if (ap) {
    const pm = ap === 'p' || ap === 'P';
    if (hh < 1 || hh > 12) return NaN;
    if (hh === 12) hh = pm ? 12 : 0;
    else if (pm) hh += 12;
  }
  if (hh > 24 || mm > 59 || ss > 59 || (hh === 24 && (mm > 0 || ss > 0))) return NaN;
  return hh * HOUR + mm * MIN + ss * 1000;
}

const L = 'a-zñáéíóúàèòüçû';
const TIME = '(?:,?[T\\s]\\s*(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,]\\d+)?)?\\s*h?\\s*(?:([ap])\\.?\\s?m\\.?)?\\s*(?:Z|UTC|GMT|[+-]\\d{2}(?::?\\d{2})?)?)?';
const RE_YMD = new RegExp(`^(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})${TIME}$`, 'i');
const RE_DMY = new RegExp(`^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})${TIME}$`, 'i');
const RE_COMPACT = new RegExp(`^(\\d{4})(\\d{2})(\\d{2})${TIME}$`, 'i');
const RE_DMONY = new RegExp(`^(?:[${L}]{2,10}\\.?,?\\s+)?(\\d{1,2})[\\s\\-/.]*(?:de\\s+)?([${L}]{2,10})\\.?[\\s\\-/.,]*(?:de\\s+)?(\\d{4}|\\d{2})${TIME}$`, 'i');
const RE_MONDY = new RegExp(`^(?:[a-z]{2,10}\\.?,?\\s+)?([a-z]{3,10})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})${TIME}$`, 'i');
const RE_MONY = new RegExp(`^([${L}]{2,10})\\.?[\\s\\-/.,']*(?:de\\s+)?(\\d{4}|\\d{2})$`, 'i');
const RE_YMON = new RegExp(`^(\\d{4})[\\s\\-/.]*([${L}]{3,10})\\.?$`, 'i');
const RE_MY = /^(\d{1,2})([-/.])(\d{4})$/;
const RE_YM = /^(\d{4})([-/.]|[-\s]?[Mm])(\d{1,2})$/;
const RE_YYYYMM = /^(\d{4})(\d{2})$/;
const RE_YQ1 = /^(\d{4})[\s\-/_.]*[QqTt]([1-4])$/;
const RE_YQ2 = /^[QqTt]([1-4])[\s\-/_.']*(\d{4}|\d{2})$/;
const RE_YQ3 = /^([1-4])[QqTt][\s\-/_.']*(\d{4}|\d{2})$/;
const RE_YQ4 = /^(\d{4})[\s\-/_.]*([1-4])[QqTt]$/;
const RE_Y = /^(\d{4})$/;
const RE_TIME_ONLY = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*h?\s*(?:([ap])\.?\s?m\.?)?$/i;
const RE_TIME_INTERVAL = /^(\d{1,2})(?::(\d{2}))?\s*h?\s*(?:-|–|a|to|hasta)\s*(\d{1,2})(?::(\d{2}))?\s*h?$/i;
const RE_PERIOD = /^(?:h|p|q|qh|per\.?|periodo|período|hora)?\s*0*(\d{1,3})\s*h?$/i;
const RE_UTC_SUFFIX = /\d\s*(?:Z|UTC|GMT)$/i;

// Cada familia: m = resultado del exec; devuelve ms o NaN.
function fromYMD(m) {
  const d = makeDate(+m[1], +m[3], +m[4]);
  return d + timeMs(m[5], m[6], m[7], m[8]);
}
function fromDMY(m, monthFirst) {
  const a = +m[1];
  const b = +m[3];
  const d = monthFirst ? makeDate(fullYear(m[4]), a, b) : makeDate(fullYear(m[4]), b, a);
  return d + timeMs(m[5], m[6], m[7], m[8]);
}
function fromCompact(m) {
  return makeDate(+m[1], +m[2], +m[3]) + timeMs(m[4], m[5], m[6], m[7]);
}
function fromDMonY(m) {
  const mo = monthFromName(m[2]);
  if (!mo) return NaN;
  return makeDate(fullYear(m[3]), mo, +m[1]) + timeMs(m[4], m[5], m[6], m[7]);
}
function fromMonDY(m) {
  const mo = monthFromName(m[1]);
  if (!mo) return NaN;
  return makeDate(+m[3], mo, +m[2]) + timeMs(m[4], m[5], m[6], m[7]);
}
function fromMonY(m) {
  const mo = monthFromName(m[1]);
  return mo ? makeDate(fullYear(m[2]), mo, 1) : NaN;
}
function fromYMon(m) {
  const mo = monthFromName(m[2]);
  return mo ? makeDate(+m[1], mo, 1) : NaN;
}
function fromQuarter(s) {
  let m;
  let y;
  let q;
  if ((m = RE_YQ1.exec(s)) || (m = RE_YQ4.exec(s))) { y = +m[1]; q = +m[2]; }
  else if ((m = RE_YQ2.exec(s)) || (m = RE_YQ3.exec(s))) { y = fullYear(m[2]); q = +m[1]; }
  else return NaN;
  return makeDate(y, (q - 1) * 3 + 1, 1);
}

function excelSerialToMs(serial) {
  if (!Number.isFinite(serial)) return NaN;
  return Math.round((serial - 25569) * 86400) * 1000;
}

/** Prueba las familias sin ambigüedad (para celdas que no siguen el formato de su columna). */
function parseUnambiguous(s) {
  let m;
  if ((m = RE_YMD.exec(s))) return fromYMD(m);
  if ((m = RE_DMONY.exec(s))) return fromDMonY(m);
  if ((m = RE_MONDY.exec(s))) return fromMonDY(m);
  return NaN;
}

function parseDateString(s, fmt) {
  let m;
  switch (fmt) {
    case 'dd/mm/yyyy': return (m = RE_DMY.exec(s)) ? fromDMY(m, false) : parseUnambiguous(s);
    case 'mm/dd/yyyy': return (m = RE_DMY.exec(s)) ? fromDMY(m, true) : parseUnambiguous(s);
    case 'yyyy-mm-dd': return (m = RE_YMD.exec(s)) ? fromYMD(m) : parseUnambiguous(s);
    case 'yyyymmdd': return (m = RE_COMPACT.exec(s)) ? fromCompact(m) : parseUnambiguous(s);
    case 'dd-mmm-yyyy': return (m = RE_DMONY.exec(s)) ? fromDMonY(m) : parseUnambiguous(s);
    case 'mmm dd, yyyy': return (m = RE_MONDY.exec(s)) ? fromMonDY(m) : parseUnambiguous(s);
    case 'mm/yyyy': return (m = RE_MY.exec(s)) ? makeDate(+m[3], +m[1], 1) : NaN;
    case 'yyyy-mm': return (m = RE_YM.exec(s)) ? makeDate(+m[1], +m[3], 1) : NaN;
    case 'yyyymm': return (m = RE_YYYYMM.exec(s)) ? makeDate(+m[1], +m[2], 1) : NaN;
    case 'mmm-yyyy': return (m = RE_MONY.exec(s)) ? fromMonY(m) : ((m = RE_YMON.exec(s)) ? fromYMon(m) : NaN);
    case 'yyyy-Qq': return fromQuarter(s);
    case 'yyyy': return (m = RE_Y.exec(s)) ? makeDate(+m[1], 1, 1) : NaN;
    case 'excel': return excelSerialToMs(parseNumber(s, s.indexOf(',') !== -1 ? { decimal: ',' } : { decimal: '.', thousands: '' }));
    case 'unix-s': { const v = Number(s); return Number.isFinite(v) && s !== '' ? Math.round(v) * 1000 : NaN; }
    case 'unix-ms': { const v = Number(s); return Number.isFinite(v) && s !== '' ? Math.round(v) : NaN; }
    default: return parseAuto(s);
  }
}

/** Familia de fecha de un texto: `{ family, weak }` o null. `weak` = también podría ser un número. */
function matchFamily(s) {
  const c = s.charCodeAt(0);
  let m;
  if (c >= 48 && c <= 57) {
    if ((m = RE_YMD.exec(s))) return Number.isNaN(fromYMD(m)) ? null : FAM.ymd;
    if ((m = RE_DMY.exec(s))) {
      const okD = !Number.isNaN(fromDMY(m, false));
      const okM = !Number.isNaN(fromDMY(m, true));
      return okD || okM ? FAM.dmy : null;
    }
    if (s.length === 4 && RE_Y.test(s)) return +s >= 1900 && +s <= 2100 ? FAM.y : null;
    if ((m = RE_COMPACT.exec(s))) return Number.isNaN(fromCompact(m)) || +m[1] < 1900 || +m[1] > 2100 ? null : FAM.compact;
    if ((m = RE_MY.exec(s))) return Number.isNaN(makeDate(+m[3], +m[1], 1)) ? null : (m[2] === '.' ? FAM.myDot : FAM.my);
    if ((m = RE_YM.exec(s))) return Number.isNaN(makeDate(+m[1], +m[3], 1)) ? null : (m[2] === '.' ? FAM.ymDot : FAM.ym);
    if (s.length === 6 && (m = RE_YYYYMM.exec(s))) return +m[1] >= 1900 && +m[1] <= 2100 && +m[2] >= 1 && +m[2] <= 12 ? FAM.yyyymm : null;
    if (!Number.isNaN(fromQuarter(s))) return FAM.yq;
    if ((m = RE_DMONY.exec(s))) return Number.isNaN(fromDMonY(m)) ? null : FAM.dmony;
    if ((m = RE_YMON.exec(s))) return Number.isNaN(fromYMon(m)) ? null : FAM.mony;
    return null;
  }
  if ((m = RE_MONY.exec(s))) { if (!Number.isNaN(fromMonY(m))) return FAM.mony; }
  if (!Number.isNaN(fromQuarter(s))) return FAM.yq;
  if ((m = RE_DMONY.exec(s))) { if (!Number.isNaN(fromDMonY(m))) return FAM.dmony; }
  if ((m = RE_MONDY.exec(s))) { if (!Number.isNaN(fromMonDY(m))) return FAM.mondy; }
  return null;
}

const FAM = {
  ymd: { family: 'ymd', format: 'yyyy-mm-dd', weak: false },
  dmy: { family: 'dmy', format: 'dd/mm/yyyy', weak: false },
  compact: { family: 'compact', format: 'yyyymmdd', weak: true },
  dmony: { family: 'dmony', format: 'dd-mmm-yyyy', weak: false },
  mondy: { family: 'mondy', format: 'mmm dd, yyyy', weak: false },
  mony: { family: 'mony', format: 'mmm-yyyy', weak: false },
  my: { family: 'my', format: 'mm/yyyy', weak: false },
  myDot: { family: 'my', format: 'mm/yyyy', weak: true },
  ym: { family: 'ym', format: 'yyyy-mm', weak: false },
  ymDot: { family: 'ym', format: 'yyyy-mm', weak: true },
  yyyymm: { family: 'yyyymm', format: 'yyyymm', weak: true },
  yq: { family: 'yq', format: 'yyyy-Qq', weak: false },
  y: { family: 'y', format: 'yyyy', weak: true },
};

function parseAuto(s) {
  const f = matchFamily(s);
  if (!f) return NaN;
  if (f.family === 'dmy') {
    const m = RE_DMY.exec(s);
    const d = fromDMY(m, false);
    return Number.isNaN(d) ? fromDMY(m, true) : d;
  }
  return parseDateString(s, f.format);
}

/**
 * Texto (o celda) → epoch ms en hora de pared codificada como UTC. NaN si no es una fecha válida.
 * `format` es uno de los `id` de DATE_FORMATS (se aceptan variantes como 'dd-mm-yyyy', 'd/m/yy',
 * 'dd.mm.yyyy' o con sufijo ' HH:MM'). Sin `format` se deduce de la propia cadena, con el día
 * primero en caso de duda. Cada formato acepta `/`, `-` o `.` como separador, año de 2 o 4
 * cifras y una hora opcional `HH:MM[:SS]` (también "T", "a. m./p. m.", y un desfase `Z`/`+01:00`
 * que se ignora: se conserva la hora tal como está escrita). Los formatos mensuales, trimestrales
 * y anuales devuelven el primer día del periodo.
 * @param {string|number|{t:number}} value
 * @param {string} [format]
 * @returns {number}
 */
export function parseDate(value, format) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'object') return isDateCell(value) ? value.t : NaN;
  const fmt = canonicalFormat(format);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return NaN;
    switch (fmt) {
      case 'excel': return excelSerialToMs(value);
      case 'unix-s': return Math.round(value) * 1000;
      case 'unix-ms': return Math.round(value);
      case 'yyyymmdd': case 'yyyy': case 'yyyymm': return Number.isInteger(value) ? parseDateString(String(value), fmt) : NaN;
      default: return NaN;
    }
  }
  if (typeof value !== 'string') return NaN;
  let s = value;
  const c0 = s.charCodeAt(0);
  const cn = s.charCodeAt(s.length - 1);
  if (c0 <= 32 || cn <= 32 || c0 === 0xa0 || cn === 0xa0) s = s.replace(/\u00a0/g, ' ').trim();
  if (s === '') return NaN;
  return parseDateString(s, fmt);
}

/**
 * Hora del día de una celda → ms desde medianoche (NaN si no lo es).
 * Admite "13:00", "13:00:00", "1:00 p. m.", intervalos "00:00-01:00" / "0-1" (se toma el inicio)
 * y celdas de hora de Excel. "24:00" = 24 h (medianoche del día siguiente).
 */
export function parseTimeOfDay(value) {
  if (value === null || value === undefined) return NaN;
  if (isDateCell(value)) {
    const tod = value.t - EXCEL_EPOCH;
    if (tod >= 0 && tod <= DAY) return tod;
    return ((value.t % DAY) + DAY) % DAY; // fecha completa: solo su parte horaria
  }
  if (typeof value === 'number') return value >= 0 && value <= 1 ? Math.round(value * 86400) * 1000 : NaN; // fracción de día
  if (typeof value !== 'string') return NaN;
  const s = value.trim();
  let m = RE_TIME_ONLY.exec(s);
  if (m) return timeMs(m[1], m[2], m[3], m[4]);
  m = RE_TIME_INTERVAL.exec(s);
  if (m) {
    const a = timeMs(m[1], m[2] ?? '00');
    const b = timeMs(m[3], m[4] ?? '00');
    if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
    return a;
  }
  return NaN;
}

/** Periodo entero de una celda ("7", 7, "H07", "7h", "P7") o NaN. */
export function parsePeriod(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const m = RE_PERIOD.exec(value.trim());
  return m ? +m[1] : NaN;
}

/** Lector de fechas de una columna (celda → ms). Las celdas de fecha de Excel pasan tal cual. */
export function cellDate(v, format) {
  if (v === null || v === undefined) return NaN;
  if (typeof v === 'object') return isDateCell(v) ? v.t : NaN;
  return parseDate(v, format);
}

/** Lector numérico de una columna (celda → número; NaN si falta o no es numérica). */
export function cellNumber(v, numberFormat) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return parseNumber(v, numberFormat);
  return NaN;
}

// ───────────────────────────────────────────────── detección de fechas ─────

/** Regularidad de una secuencia de tiempos: fracción de pasos parecidos al paso mediano. */
function regularity(times) {
  const steps = [];
  for (let i = 1; i < times.length; i++) {
    const d = Math.abs(times[i] - times[i - 1]);
    if (d > 0 && Number.isFinite(d)) steps.push(d);
  }
  if (steps.length < 2) return 0;
  const sorted = steps.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  let ok = 0;
  for (const d of steps) if (Math.abs(d - med) <= 0.12 * med) ok++;
  return ok / steps.length;
}

/**
 * Detecta el formato de fecha de una muestra de textos (en el orden del fichero).
 * @returns {null | { format: string, share: number, weak: boolean, ambiguous: boolean }}
 *   `share` = fracción de la muestra que encaja; `weak` = las cadenas también podrían ser números
 *   (años, "20240131"); `ambiguous` = no se ha podido distinguir día/mes de mes/día (se asume día/mes).
 */
export function detectDateFormat(strings) {
  const tally = new Map();
  let total = 0;
  for (const raw of strings) {
    if (typeof raw !== 'string') continue;
    const s = raw.trim();
    if (s === '') continue;
    total++;
    const f = matchFamily(s);
    if (!f) continue;
    const e = tally.get(f.family) ?? { n: 0, weakN: 0, fam: f };
    e.n++;
    if (f.weak) e.weakN++;
    tally.set(f.family, e);
  }
  if (total === 0 || tally.size === 0) return null;
  let best = null;
  for (const e of tally.values()) if (!best || e.n > best.n) best = e;
  // Las familias sin ambigüedad se entienden entre sí (parseUnambiguous), así que suman.
  let matched = best.n;
  if (['ymd', 'dmy', 'dmony', 'mondy', 'compact'].includes(best.fam.family)) {
    for (const e of tally.values()) if (e !== best && ['ymd', 'dmony', 'mondy'].includes(e.fam.family)) matched += e.n;
  }
  let format = best.fam.format;
  let ambiguous = false;
  if (best.fam.family === 'dmy') {
    let dayFirst = 0;
    let monthFirst = 0;
    const tD = [];
    const tM = [];
    for (const raw of strings) {
      if (typeof raw !== 'string') continue;
      const m = RE_DMY.exec(raw.trim());
      if (!m) continue;
      if (+m[1] > 12) dayFirst++;
      if (+m[3] > 12) monthFirst++;
      tD.push(fromDMY(m, false));
      tM.push(fromDMY(m, true));
    }
    if (monthFirst > dayFirst) format = 'mm/dd/yyyy';
    else if (dayFirst === 0 && monthFirst === 0) {
      // Ningún valor > 12: gana la lectura que da pasos más regulares; si empatan, día/mes.
      const rD = regularity(tD);
      const rM = regularity(tM);
      if (rM > rD + 0.05) format = 'mm/dd/yyyy';
      else if (!(rD > rM + 0.05)) ambiguous = true;
    }
  }
  return { format, share: matched / total, weak: best.weakN === best.n, ambiguous };
}

// ─────────────────────────────────────────────────── análisis de la tabla ─────

const HEADER_DATE = /^(fecha|fechas|date|dates|datetime|fecha hora|fecha y hora|dia|day|periodo|period|time|timestamp|tiempo|mes|month|ano|anio|year|trimestre|quarter|delivery|entrega|sesion|session|trading day|dia de negociacion|fecha de negociacion|fecha negociacion|data)\b/;
const HEADER_EXCEL_DATE = /^(fecha|fechas|date|dates|datetime|fecha hora|dia|day|time|timestamp|tiempo|sesion|data)\b/;
const HEADER_UNIX = /(timestamp|epoch|unix|time)/;
const HEADER_HOUR = /^(hora|horas|hour|hours|h|hr|he|hod|periodo|period|per|tramo|tramo horario|hora del dia|hour ending|bloque|periodo horario)$/;
const HEADER_QUARTER = /^(cuarto|cuartos|cuarto de hora|cuarto horario|cuartohorario|qh|q|quarter|quarter hour|periodo|period|per|ptu|isp|mtu|intervalo|tramo|periodo cuartohorario)$/;
const HEADER_YEAR = /^(ano|anio|year|any|ejercicio)$/;
const HEADER_MONTH = /^(mes|month|mm)$/;
const HEADER_DAY = /^(dia|day|dd)$/;
const HEADER_AUX = /^(ano|anio|year|mes|month|dia|day|semana|week|trimestre|quarter|dia semana|dia de la semana|weekday|dow|id|n|no|num|numero|indice|index|#|fila|row|geoid|geo id|codigo|code|cod|\w+ id|id \w+)$/;
const HEADER_VALUE = /(precio|price|valor|value|cierre|close|settle|liquidacion|cotizacion|importe|last|ultimo)/;
const RE_UNIT_IN_HEADER = /[([]\s*([^()[\]]{1,16}?)\s*[)\]]\s*$/;
const RE_UNITISH = /[€$£%/°]|^(?:[kMGT]?Wh?|MMBtu|therm|bbl|t|tCO2|EUR|USD|GBP|m3|Nm3|GJ|MJ|kg|c€|p)$/i;

/** Clase rápida de una celda: e (vacía/faltante), d (fecha), t (hora), n (número), x (texto). */
function quickClass(v) {
  if (v === null || v === undefined) return 'e';
  if (typeof v === 'number') return Number.isFinite(v) ? 'n' : 'e';
  if (typeof v === 'object') {
    if (!isDateCell(v)) return 'x';
    return v.t >= EXCEL_EPOCH && v.t <= EXCEL_EPOCH + DAY ? 't' : 'd';
  }
  if (typeof v !== 'string') return 'x';
  const s = v.trim();
  if (s === '' || isMissing(s)) return 'e';
  const f = matchFamily(s);
  if (f && !f.weak) return 'd';
  if (!Number.isNaN(parseNumber(s, DEFAULT_NF))) return 'n';
  if (!Number.isNaN(parseTimeOfDay(s))) return 't';
  return 'x';
}

function maxWidth(rows, from = 0) {
  let w = 0;
  for (let i = from; i < rows.length; i++) {
    const r = rows[i];
    if (r && r.length > w) w = r.length;
  }
  return Math.min(w, 5000);
}

/** Localiza cabecera y primera fila de datos. */
function locateHeader(rows, nCols, opts) {
  const n = rows.length;
  // Clase dominante de cada columna sobre una muestra repartida por toda la tabla.
  const dominant = new Array(nCols).fill('e');
  const tallies = Array.from({ length: nCols }, () => ({ d: 0, t: 0, n: 0, x: 0 }));
  const step = Math.max(1, Math.floor(n / 400));
  for (let i = 0; i < n; i += step) {
    const r = rows[i];
    if (!r) continue;
    for (let j = 0; j < nCols && j < r.length; j++) {
      const c = quickClass(r[j]);
      if (c !== 'e') tallies[j][c]++;
    }
  }
  let typed = 0;
  let anyDate = false;
  for (let j = 0; j < nCols; j++) {
    const t = tallies[j];
    const tot = t.d + t.t + t.n + t.x;
    if (tot === 0) continue;
    let best = 'x';
    let bestN = t.x;
    for (const k of ['n', 'd', 't']) if (t[k] > bestN) { best = k; bestN = t[k]; }
    dominant[j] = best;
    if (best !== 'x') typed++;
    if (best === 'd') anyDate = true;
  }

  const isData = (r) => {
    if (!r) return false;
    let matchD = 0;
    let matchN = 0;
    let presentN = 0;
    for (let j = 0; j < nCols && j < r.length; j++) {
      const dom = dominant[j];
      if (dom === 'x' || dom === 'e') continue;
      const c = quickClass(r[j]);
      if (c === 'e') continue;
      if (dom === 'd') { if (c === 'd') matchD++; }
      else { presentN++; if (c === dom) matchN++; }
    }
    if (anyDate) return matchD >= 1 && (presentN === 0 || matchN / presentN >= 0.5);
    return matchN >= 1 && matchN / presentN >= 0.5;
  };

  const nextNonBlank = (i) => {
    let k = i;
    while (k < n && isBlankRow(rows[k])) k++;
    return k;
  };

  const forcedHeader = Number.isInteger(opts.headerRow) ? opts.headerRow : null;
  if (forcedHeader !== null && forcedHeader >= 0 && forcedHeader < n) {
    const ds = Number.isInteger(opts.dataStart) ? opts.dataStart : nextNonBlank(forcedHeader + 1);
    return { headerRows: [forcedHeader], dataStart: Math.min(Math.max(ds, forcedHeader + 1), n) };
  }

  let dataStart = -1;
  if (Number.isInteger(opts.dataStart)) dataStart = Math.min(Math.max(opts.dataStart, 0), n);
  else if (typed > 0) {
    const limit = Math.min(n, 2000);
    for (let i = 0; i < limit; i++) {
      if (isBlankRow(rows[i]) || !isData(rows[i])) continue;
      const k = nextNonBlank(i + 1);
      if (k >= n || isData(rows[k])) { dataStart = i; break; }
    }
  }
  if (forcedHeader === -1) {
    return { headerRows: [], dataStart: dataStart === -1 ? nextNonBlank(0) : dataStart };
  }
  if (dataStart === -1) {
    // Sin filas de datos reconocibles: la primera fila no vacía hace de cabecera.
    const h = nextNonBlank(0);
    if (h >= n) return { headerRows: [], dataStart: n };
    return { headerRows: [h], dataStart: typed > 0 ? n : nextNonBlank(h + 1) };
  }

  // Cabecera: filas no vacías justo encima de los datos que cubren al menos la mitad de las columnas.
  let usedCols = 0;
  for (let j = 0; j < nCols; j++) if (dominant[j] !== 'e') usedCols++;
  const need = Math.max(1, Math.ceil(usedCols / 2));
  const filled = (r) => {
    let c = 0;
    for (let j = 0; j < nCols && j < r.length; j++) if (!isBlankCell(r[j])) c++;
    return c;
  };
  const headerRows = [];
  let i = dataStart - 1;
  while (i >= 0 && isBlankRow(rows[i]) && dataStart - i <= 2) i--;
  const maxHeaderRows = usedCols >= 3 ? 3 : 1;
  while (i >= 0 && headerRows.length < maxHeaderRows) {
    const r = rows[i];
    if (isBlankRow(r) || filled(r) < need) break;
    if (headerRows.length > 0 && filled(r) < Math.max(2, need)) break;
    headerRows.unshift(i);
    i--;
  }
  return { headerRows, dataStart };
}

function buildNames(rows, headerRows, nCols) {
  const names = new Array(nCols).fill('');
  if (headerRows.length > 0) {
    const last = rows[headerRows[headerRows.length - 1]] ?? [];
    for (let h = 0; h < headerRows.length; h++) {
      const r = rows[headerRows[h]] ?? [];
      const isLast = h === headerRows.length - 1;
      let carry = '';
      for (let j = 0; j < nCols; j++) {
        let s = cellToString(r[j]).replace(/\s+/g, ' ').trim();
        if (!isLast) {
          // Cabeceras agrupadas: el rótulo de arriba se extiende sobre las columnas que cubre.
          if (s) carry = s;
          else if (!isBlankCell(last[j])) s = carry;
        }
        if (s && !names[j].split(' · ').includes(s)) names[j] = names[j] ? `${names[j]} · ${s}` : s;
      }
    }
  }
  const seen = new Map();
  for (let j = 0; j < nCols; j++) {
    let name = names[j] || `Columna ${j + 1}`;
    const k = name.toLowerCase();
    const c = (seen.get(k) ?? 0) + 1;
    seen.set(k, c);
    if (c > 1) name = `${name} (${c})`;
    names[j] = name;
  }
  return names;
}

/** Recorre una columna y la clasifica. */
function profileColumn(rows, dataStart, j, name) {
  const n = rows.length;
  const present = new Int32Array(Math.max(n - dataStart, 0));
  let nPresent = 0;
  let missingCount = 0;
  for (let i = dataStart; i < n; i++) {
    const r = rows[i];
    if (!r) continue;
    const v = j < r.length ? r[j] : undefined;
    if (v === null || v === undefined || v === '') { if (!isBlankRow(r)) missingCount++; continue; }
    if (typeof v === 'string' && (v.trim() === '' || isMissing(v))) { missingCount++; continue; }
    if (typeof v === 'number' && !Number.isFinite(v)) { missingCount++; continue; }
    present[nPresent++] = i;
  }
  const col = { index: j, name, type: 'empty', sample: [], validCount: 0, invalidCount: 0, missingCount };
  if (nPresent === 0) return { col, present, nPresent, evidence: newEvidence() };

  for (let k = 0; k < nPresent && col.sample.length < 5; k++) col.sample.push(cellToString(rows[present[k]][j]));

  // Muestra repartida de las celdas presentes.
  const step = Math.max(1, Math.ceil(nPresent / SAMPLE));
  const strings = [];
  let nSample = 0;
  let nNative = 0;
  let nNativeTime = 0;
  let nNumber = 0;
  for (let k = 0; k < nPresent; k += step) {
    const v = rows[present[k]][j];
    nSample++;
    if (typeof v === 'number') nNumber++;
    else if (isDateCell(v)) { nNative++; if (v.t >= EXCEL_EPOCH && v.t <= EXCEL_EPOCH + DAY) nNativeTime++; }
    else if (typeof v === 'string') strings.push(v.trim());
  }
  let nNumLike = nNumber;
  let nTimeLike = 0;
  let nPeriodLike = 0;
  for (const s of strings) {
    if (!Number.isNaN(parseNumber(s, DEFAULT_NF))) nNumLike++;
    else if (!Number.isNaN(parseTimeOfDay(s))) nTimeLike++;
    else if (!Number.isNaN(parsePeriod(s))) nPeriodLike++;
  }
  const dateInfo = strings.length > 0 ? detectDateFormat(strings) : null;
  const strongDates = dateInfo && !dateInfo.weak ? Math.round(dateInfo.share * strings.length) : 0;
  const evidence = gatherEvidence(strings);

  const info = { col, present, nPresent, evidence, dateInfo, nSample, strings };
  if (nNativeTime / nSample >= 0.8 || (nTimeLike + nNativeTime) / nSample >= 0.8) col.type = 'time';
  else if ((nNative + strongDates) / nSample >= 0.8) {
    col.type = 'date';
    col.dateFormat = strings.length > 0 && dateInfo ? dateInfo.format : 'excel';
    info.dateAmbiguous = !!dateInfo?.ambiguous && nNative === 0;
  } else if ((nNumLike + nPeriodLike) / nSample >= 0.8) {
    col.type = 'number';
    info.periodLabels = nPeriodLike > 0;
    info.weakDate = dateInfo && dateInfo.weak && dateInfo.share >= 0.95 && nNumber === 0 ? dateInfo.format : null;
  } else col.type = 'text';
  return info;
}

function typedPass(rows, info, numberFormat) {
  const { col, present, nPresent } = info;
  const j = col.index;
  let valid = 0;
  if (col.type === 'number') {
    const nf = numberFormat;
    let allInt = true;
    let min = Infinity;
    let max = -Infinity;
    let stepOk = 0;
    let steps = 0;
    let prev = NaN;
    let unit = '';
    const distinct = new Set();
    for (let k = 0; k < nPresent; k++) {
      const v = rows[present[k]][j];
      let x = typeof v === 'number' ? v : parseNumber(v, nf);
      if (Number.isNaN(x) && info.periodLabels) x = parsePeriod(v);
      if (Number.isNaN(x)) { prev = NaN; continue; }
      valid++;
      if (allInt) {
        if (!Number.isInteger(x)) allInt = false;
        else if (distinct.size <= 120) distinct.add(x);
      }
      if (x < min) min = x;
      if (x > max) max = x;
      if (!Number.isNaN(prev)) {
        steps++;
        const d = x - prev;
        if (d === 1 || d === 0 || (d < 0 && x <= 1)) stepOk++;
      }
      prev = x;
      if (!unit && k < 200 && typeof v === 'string') {
        const d = numberDetail(v, nf.decimal, nf.thousands, 'keep');
        if (d?.unit) unit = d.unit;
      }
    }
    info.ints = { allInt: allInt && valid > 0, min, max, cyclic: steps > 0 ? stepOk / steps : 0, distinct: distinct.size };
    if (unit) col.unit = unit;
  } else if (col.type === 'date') {
    const fmt = col.dateFormat;
    let hasTime = false;
    let utc = false;
    for (let k = 0; k < nPresent; k++) {
      const v = rows[present[k]][j];
      const t = cellDate(v, fmt);
      if (Number.isNaN(t)) continue;
      valid++;
      if (!hasTime && t % DAY !== 0) hasTime = true;
      if (!utc && k < 50 && typeof v === 'string' && RE_UTC_SUFFIX.test(v.trim())) utc = true;
    }
    if (hasTime) col.type = 'datetime';
    info.utc = utc;
  } else if (col.type === 'time') {
    for (let k = 0; k < nPresent; k++) if (!Number.isNaN(parseTimeOfDay(rows[present[k]][j]))) valid++;
  } else {
    valid = nPresent;
  }
  col.validCount = valid;
  col.invalidCount = nPresent - valid;
}

function emptyAnalysis(warnings) {
  return {
    headerRow: -1, headerRows: [], dataStart: 0, rowCount: 0, columns: [], layout: 'wide',
    suggestion: { dateCol: null, hourCol: null, quarterCol: null, timeCol: null, dateParts: null, valueCols: [], seriesCol: null, valueCol: null },
    numberFormat: { ...DEFAULT_NF }, warnings,
  };
}

/**
 * Analiza una tabla en bruto y propone cómo leerla.
 *
 * @param {any[][]} rows   filas tal como las devuelven parse.js (`sheets[i].rows`)
 * @param {object} [opts]
 * @param {number} [opts.headerRow]   fuerza la fila de cabecera (−1 = la tabla no tiene cabecera)
 * @param {number} [opts.dataStart]   fuerza la primera fila de datos
 * @param {{decimal, thousands}} [opts.numberFormat]  fuerza el formato numérico
 * @param {{[col:number]: string}} [opts.dateFormats]  fuerza el formato de fecha de una columna
 * @param {string} [opts.delimiter]   delimitador del CSV (pista para el formato numérico)
 * @returns {{
 *   headerRow: number,            // primera fila de la cabecera (−1 si no hay)
 *   headerRows: number[],         // todas las filas que forman la cabecera (puede haber 2–3)
 *   dataStart: number,            // primera fila de datos
 *   rowCount: number,             // filas de datos no vacías
 *   columns: Array<{ index, name, type: 'date'|'datetime'|'time'|'hour'|'quarter'|'number'|'text'|'empty',
 *                    dateFormat?, decimal?, unit?, role?: 'year'|'month'|'day',
 *                    sample: string[], validCount, invalidCount, missingCount }>,
 *   layout: 'wide'|'long',
 *   suggestion: { dateCol, hourCol, quarterCol, timeCol, dateParts: null|{ yearCol, monthCol, dayCol },
 *                 valueCols: number[], seriesCol, valueCol },
 *   numberFormat: { decimal: ','|'.', thousands: '.'|','|' '|'' },
 *   warnings: string[]
 * }}
 *   `suggestion` se puede pasar tal cual como `mapping` a `buildSeries`.
 */
export function analyzeTable(rows, opts = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return emptyAnalysis(['La tabla está vacía.']);
  const warnings = [];
  const nColsAll = maxWidth(rows);
  if (nColsAll === 0) return emptyAnalysis(['La tabla está vacía.']);
  const { headerRows, dataStart } = locateHeader(rows, nColsAll, opts);
  const firstUsed = headerRows.length ? headerRows[0] : dataStart;
  const nCols = Math.max(maxWidth(rows, Math.min(firstUsed, rows.length - 1)), 1);
  const names = buildNames(rows, headerRows, nCols);

  let skipped = 0;
  for (let i = 0; i < firstUsed && i < rows.length; i++) if (!isBlankRow(rows[i])) skipped++;
  if (skipped > 0) warnings.push(`Se ${skipped === 1 ? 'ha saltado 1 línea' : `han saltado ${skipped} líneas`} de título antes de la tabla.`);
  if (headerRows.length === 0) warnings.push('No se ha encontrado una fila de cabecera: las columnas se han numerado.');
  else if (headerRows.length > 1) warnings.push(`La cabecera ocupa ${headerRows.length} filas; los nombres de columna las combinan.`);

  let rowCount = 0;
  for (let i = dataStart; i < rows.length; i++) if (!isBlankRow(rows[i])) rowCount++;

  // 1) Perfil de cada columna.
  const infos = [];
  for (let j = 0; j < nCols; j++) infos.push(profileColumn(rows, dataStart, j, names[j]));
  const columns = infos.map((f) => f.col);

  // 2) Formato numérico del fichero.
  const nfDecision = decideNumberFormat(infos.filter((f) => f.col.type === 'number').map((f) => f.evidence), opts.delimiter);
  const numberFormat = opts.numberFormat?.decimal
    ? { decimal: opts.numberFormat.decimal === '.' ? '.' : ',', thousands: opts.numberFormat.thousands ?? (opts.numberFormat.decimal === '.' ? ',' : '.') }
    : { decimal: nfDecision.decimal, thousands: nfDecision.thousands };
  if (!opts.numberFormat?.decimal) {
    if (nfDecision.ambiguous) {
      const sep = nfDecision.ambChar ?? numberFormat.decimal;
      warnings.push(`No está claro si los números usan «${sep}» como separador decimal o de miles (p. ej. «1${sep}234»); `
        + `se ha tomado como separador ${sep === numberFormat.decimal ? 'decimal' : 'de miles'}. Compruébalo en la vista previa y cámbialo si no es así.`);
    }
    if (nfDecision.mixed) warnings.push('El archivo mezcla números con coma decimal y con punto decimal; revisa las columnas numéricas.');
  }

  // 3) Formatos forzados y recuento completo por columna.
  for (const f of infos) {
    const forced = opts.dateFormats?.[f.col.index];
    if (forced && canonicalFormat(forced)) {
      f.col.type = 'date';
      f.col.dateFormat = canonicalFormat(forced);
      f.dateAmbiguous = false;
      f.weakDate = null;
    }
    if (f.col.type === 'number') {
      const e = f.evidence;
      const own = e.strongComma + e.strongPoint > 0 ? (e.strongComma >= e.strongPoint ? ',' : '.') : numberFormat.decimal;
      const dec = opts.numberFormat?.decimal ? numberFormat.decimal : own;
      if (e.n > 0) f.col.decimal = dec;
      f.nf = dec === numberFormat.decimal ? numberFormat : { decimal: dec, thousands: dec === ',' ? '.' : ',' };
      typedPass(rows, f, f.nf);
    } else typedPass(rows, f, numberFormat);
  }

  const hname = columns.map((c) => normText(c.name.replace(RE_UNIT_IN_HEADER, '')));
  const hasHeader = headerRows.length > 0;
  for (const c of columns) {
    if (c.unit || !hasHeader) continue;
    const m = RE_UNIT_IN_HEADER.exec(c.name);
    if (m && RE_UNITISH.test(m[1].trim())) c.unit = m[1].trim();
  }

  // 4) Fecha por partes (año · mes · día en columnas separadas, como los ficheros de OMIE).
  const isIntCol = (f, lo, hi) => f.col.type === 'number' && f.ints?.allInt && f.ints.min >= lo && f.ints.max <= hi;
  let strongDateCols = infos.filter((f) => f.col.type === 'date' || f.col.type === 'datetime');
  let dateParts = null;
  if (strongDateCols.length === 0) {
    let y = -1;
    let mo = -1;
    let d = -1;
    if (hasHeader) {
      y = infos.findIndex((f, j) => HEADER_YEAR.test(hname[j]) && isIntCol(f, 1700, 2300));
      mo = infos.findIndex((f, j) => HEADER_MONTH.test(hname[j]) && isIntCol(f, 1, 12));
      d = infos.findIndex((f, j) => HEADER_DAY.test(hname[j]) && isIntCol(f, 1, 31));
    }
    if (y === -1 || mo === -1) {
      // Sin cabecera: tres primeras columnas enteras con rangos de año, mes y día.
      const firstNum = infos.findIndex((f) => f.col.type !== 'empty');
      if (firstNum !== -1 && firstNum + 2 < infos.length && isIntCol(infos[firstNum], 1900, 2100)
        && isIntCol(infos[firstNum + 1], 1, 12) && isIntCol(infos[firstNum + 2], 1, 31)
        && infos[firstNum].ints.distinct <= 120 && !HEADER_HOUR.test(hname[firstNum + 2])) {
        y = firstNum; mo = firstNum + 1; d = firstNum + 2;
      }
    }
    if (y !== -1 && mo !== -1) {
      dateParts = { yearCol: y, monthCol: mo, dayCol: d === -1 ? null : d };
      columns[y].role = 'year';
      columns[mo].role = 'month';
      if (d !== -1) columns[d].role = 'day';
    }
  }

  // 5) Fechas "débiles": columnas que también valdrían como números (años, 20240131, nº de serie).
  if (strongDateCols.length === 0 && !dateParts) {
    const numberCols = infos.filter((f) => f.col.type === 'number');
    const firstUsedCol = infos.findIndex((f) => f.col.type !== 'empty');
    let promoted = null;
    for (const f of numberCols) {
      const j = f.col.index;
      const named = hasHeader && HEADER_DATE.test(hname[j]);
      const first = j === firstUsedCol;
      let fmt = f.weakDate;
      if (!fmt && f.ints) {
        const { min, max, allInt } = f.ints;
        if (allInt && min >= 1900 && max <= 2100 && f.evidence.n === 0) fmt = 'yyyy';
        else if (allInt && min >= 19000101 && max <= 21001231) fmt = 'yyyymmdd';
        else if (allInt && min >= 190001 && max <= 210012 && named) fmt = 'yyyymm';
        else if (min >= 20000 && max <= 80000 && hasHeader && HEADER_EXCEL_DATE.test(hname[j])) fmt = 'excel';
        else if (allInt && min >= 6e8 && max <= 4.2e9 && hasHeader && HEADER_UNIX.test(hname[j])) fmt = 'unix-s';
        else if (allInt && min >= 6e11 && max <= 4.2e12 && hasHeader && HEADER_UNIX.test(hname[j])) fmt = 'unix-ms';
      }
      if (!fmt) continue;
      if (!(named || (first && numberCols.length > 1 && f.ints && f.ints.cyclic < 2))) continue;
      if (fmt === 'yyyy' && numberCols.length < 2 && !named) continue;
      // Tiene que parsear casi todo y estar ordenada (creciente o decreciente).
      let ok = 0;
      let inc = 0;
      let dec = 0;
      let prev = NaN;
      const stepK = Math.max(1, Math.ceil(f.nPresent / SAMPLE));
      let cnt = 0;
      for (let k = 0; k < f.nPresent; k += stepK) {
        const t = cellDate(rows[f.present[k]][j], fmt);
        cnt++;
        if (Number.isNaN(t)) continue;
        ok++;
        if (!Number.isNaN(prev)) { if (t >= prev) inc++; if (t <= prev) dec++; }
        prev = t;
      }
      if (ok / cnt < 0.95) continue;
      if (!named && Math.max(inc, dec) < 0.95 * (ok - 1)) continue;
      promoted = { f, fmt };
      break;
    }
    if (promoted) {
      const { f, fmt } = promoted;
      f.col.type = 'date';
      f.col.dateFormat = fmt;
      delete f.col.decimal;
      delete f.col.unit;
      typedPass(rows, f, numberFormat);
      strongDateCols = [f];
    }
  }

  // 6) Columna de fecha propuesta: la de más resolución; a igualdad, la de más a la izquierda.
  const rank = (f) => (f.col.type === 'datetime' ? 3 : (['mm/yyyy', 'yyyy-mm', 'yyyymm', 'mmm-yyyy', 'yyyy-Qq', 'yyyy'].includes(f.col.dateFormat) ? 1 : 2));
  let dateInfoCol = null;
  for (const f of strongDateCols) {
    if (f.col.validCount === 0) continue;
    if (!dateInfoCol || rank(f) > rank(dateInfoCol)) dateInfoCol = f;
  }
  const dateCol = dateInfoCol ? dateInfoCol.col.index : null;
  const haveDate = dateCol !== null || dateParts !== null;
  const dateIsDaily = haveDate && (!dateInfoCol || dateInfoCol.col.type === 'date') && (!dateInfoCol || rank(dateInfoCol) === 2) && (!dateParts || dateParts.dayCol !== null);
  if (dateInfoCol?.dateAmbiguous) warnings.push(`Las fechas de «${dateInfoCol.col.name}» son ambiguas (día/mes o mes/día); se ha asumido día/mes/año.`);
  if (dateInfoCol?.utc) warnings.push('Las marcas de tiempo terminan en «Z» (UTC). Se conservan tal como están escritas, sin convertir a hora local.');

  // 7) Columnas de hora, cuarto de hora y hora del día.
  const usedCols = new Set();
  if (dateCol !== null) usedCols.add(dateCol);
  if (dateParts) for (const k of [dateParts.yearCol, dateParts.monthCol, dateParts.dayCol]) if (k !== null) usedCols.add(k);
  let hourCol = null;
  let quarterCol = null;
  let timeCol = null;
  if (dateIsDaily) {
    const tc = infos.find((f) => f.col.type === 'time' && f.col.validCount > 0);
    if (tc) { timeCol = tc.col.index; usedCols.add(timeCol); }
    else {
      const cand = infos.filter((f) => !usedCols.has(f.col.index) && f.col.type === 'number' && f.ints?.allInt && f.ints.min >= 0);
      const many = rowCount >= 48;
      // Cuarto de hora del día (1–96; hasta 100 el día de 25 horas).
      const q = cand.find((f) => f.ints.max > 25 && f.ints.max <= 100
        && ((hasHeader && HEADER_QUARTER.test(hname[f.col.index])) || (many && f.ints.cyclic >= 0.97 && f.ints.distinct >= 92)));
      if (q) { quarterCol = q.col.index; usedCols.add(quarterCol); }
      else {
        const h = cand.find((f) => f.ints.max <= 25
          && ((hasHeader && HEADER_HOUR.test(hname[f.col.index]) && f.ints.max > 1) || (many && f.ints.cyclic >= 0.97 && f.ints.distinct >= 23)));
        if (h) {
          hourCol = h.col.index;
          usedCols.add(hourCol);
          // Cuarto dentro de la hora (1–4) junto a la columna de hora.
          const q4 = cand.find((f) => f !== h && f.ints.max <= 4 && f.ints.max >= 3 && hasHeader && HEADER_QUARTER.test(hname[f.col.index]));
          if (q4) { quarterCol = q4.col.index; usedCols.add(quarterCol); }
        }
      }
    }
  }
  if (hourCol !== null) columns[hourCol].type = 'hour';
  if (quarterCol !== null) columns[quarterCol].type = 'quarter';
  for (const k of [hourCol, quarterCol]) if (k !== null) { delete columns[k].decimal; delete columns[k].unit; }

  // 8) Columnas de valores y disposición.
  // Se apartan las columnas auxiliares (contadores, identificadores, partes de calendario) y las
  // enteras constantes, salvo que no quede ninguna otra candidata.
  let valueCols = [];
  const auxCols = [];
  for (const f of infos) {
    const j = f.col.index;
    if (usedCols.has(j) || f.col.type !== 'number' || f.col.validCount === 0) continue;
    const aux = haveDate && f.ints?.allInt
      && ((hasHeader && HEADER_AUX.test(hname[j])) || (f.ints.distinct === 1 && f.col.validCount >= 10));
    if (aux) auxCols.push(j); else valueCols.push(j);
  }
  if (valueCols.length === 0 && auxCols.length > 0) valueCols = auxCols;

  let layout = 'wide';
  let seriesCol = null;
  let valueCol = null;
  if (haveDate && valueCols.length >= 1 && rowCount >= 4) {
    const timeCols = [...usedCols].sort((a, b) => a - b);
    const cands = infos.filter((f) => !usedCols.has(f.col.index)
      && (f.col.type === 'text' || ((f.col.type === 'date' || f.col.type === 'datetime') && f.col.index !== dateCol)));
    if (cands.length > 0) {
      const timeKeys = new Set();
      const keyOf = (r) => {
        let k = '';
        for (const c of timeCols) k += `${cellToString(r[c])}\u0001`;
        return k;
      };
      let nRows = 0;
      for (let i = dataStart; i < rows.length; i++) {
        const r = rows[i];
        if (isBlankRow(r)) continue;
        nRows++;
        timeKeys.add(keyOf(r));
      }
      if (nRows - timeKeys.size >= 0.3 * nRows) {
        let best = null;
        for (const f of cands) {
          const j = f.col.index;
          const labels = new Set();
          const pairs = new Set();
          let cnt = 0;
          for (let i = dataStart; i < rows.length; i++) {
            const r = rows[i];
            if (isBlankRow(r) || isBlankCell(r[j])) continue;
            cnt++;
            const lab = cellToString(r[j]).trim();
            if (labels.size <= 2000) labels.add(lab);
            pairs.add(`${keyOf(r)}${lab}`);
          }
          if (labels.size < 2 || labels.size > 2000 || labels.size > cnt / 2) continue;
          const uniq = pairs.size / cnt;
          if (uniq >= 0.95 && (!best || uniq > best.uniq)) best = { j, uniq };
        }
        if (best) {
          layout = 'long';
          seriesCol = best.j;
          valueCol = valueCols.find((j) => HEADER_VALUE.test(hname[j])) ?? valueCols[0];
          valueCols = [valueCol];
        }
      }
    }
  }

  // 9) Avisos.
  if (rowCount === 0) warnings.push('La tabla no tiene filas de datos.');
  else {
    if (!haveDate) {
      const named = hasHeader ? columns.find((c, j) => c.type === 'text' && HEADER_DATE.test(hname[j])) : null;
      if (named) warnings.push(`La columna «${named.name}» parece de fechas, pero no se reconoce su formato. Elige el formato a mano.`);
      else warnings.push('No se ha encontrado ninguna columna de fechas: indica la fecha de inicio y la frecuencia para generar el eje temporal.');
    }
    if (valueCols.length === 0) warnings.push('No se ha encontrado ninguna columna numérica con valores.');
    for (const j of valueCols) {
      const c = columns[j];
      if (c.invalidCount > 0) warnings.push(`«${c.name}»: ${c.invalidCount} ${c.invalidCount === 1 ? 'celda no es numérica y se tratará' : 'celdas no son numéricas y se tratarán'} como dato faltante.`);
    }
    if (dateInfoCol && dateInfoCol.col.invalidCount > 0) {
      const k = dateInfoCol.col.invalidCount;
      warnings.push(`«${dateInfoCol.col.name}»: ${k} ${k === 1 ? 'fila tiene una fecha no reconocida y se descartará' : 'filas tienen una fecha no reconocida y se descartarán'}.`);
    }
  }

  return {
    headerRow: headerRows.length ? headerRows[0] : -1,
    headerRows,
    dataStart,
    rowCount,
    columns,
    layout,
    suggestion: { dateCol, hourCol, quarterCol, timeCol, dateParts, valueCols, seriesCol, valueCol },
    numberFormat,
    warnings,
  };
}

// ──────────────────────────────────────────────── nombres y unidades ─────

const CURRENCY_SYMBOL = { eur: '€', euro: '€', euros: '€', '€': '€', usd: '$', us$: '$', $: '$', gbp: '£', '£': '£', chf: 'CHF', jpy: '¥', '¥': '¥' };
const UNIT_CASE = {
  mwh: 'MWh', kwh: 'kWh', gwh: 'GWh', twh: 'TWh', wh: 'Wh', mw: 'MW', kw: 'kW', gw: 'GW', mmbtu: 'MMBtu', mbtu: 'MBtu', btu: 'Btu',
  therm: 'therm', th: 'th', bbl: 'bbl', t: 't', tn: 't', ton: 't', tco2: 'tCO2', tco2e: 'tCO2e', kg: 'kg', m3: 'm³', 'm³': 'm³', nm3: 'Nm³', hm3: 'hm³',
  gj: 'GJ', mj: 'MJ', l: 'l', mwhd: 'MWh/d', dia: 'día', 'día': 'día', day: 'día', d: 'd', h: 'h', ano: 'año', 'año': 'año', year: 'año',
  pb: 'pb', bps: 'pb', pp: 'pp', 'ºc': '°C', '°c': '°C', c: 'c', ct: 'c€', cts: 'c€', 'c€': 'c€', cent: 'c€', centimos: 'c€', 'céntimos': 'c€', p: 'p',
};
const CUR_WORD = '(?:€|\\$|£|¥|US\\$|EUR|EUROS?|USD|GBP|CHF|JPY|c€|cts?|cent)';
const DEN_WORD = '(?:[kMGT]?Wh|MMBtu|MBtu|therm|th|bbl|tCO2e?|tn?|ton|kg|N?m3|m³|hm3|GJ|MJ|l|MWh/d)';
const PHYS_UNIT = '(?:[kMGT]?Wh(?:/d[ií]a|/d|/h)?|[kMG]W|MMBtu|bbl|tCO2e?|N?m3|m³|hm3|GJ|MJ|[ºo°]C|pb|bps|pp)';
const RE_UNIT_PAREN = /\s*[([{]\s*([^()[\]{}]{1,20}?)\s*[)\]}]\s*$/;
const RE_UNIT_TAIL_RATIO = new RegExp(`(?:^|[\\s,;:_-]+)(?:en\\s+|in\\s+)?(${CUR_WORD})\\s*[/_]\\s*(${DEN_WORD})\\s*$`, 'i');
const RE_UNIT_TAIL_WORDS = new RegExp(`[\\s_]+(eur|usd|gbp)[\\s_]+(mwh|kwh|gwh|mmbtu|therm|bbl|tco2|t)\\s*$`, 'i');
const RE_UNIT_TAIL_SINGLE = new RegExp(`(?:^|[\\s,;:_-]+)(?:en\\s+|in\\s+)?(${PHYS_UNIT}|%|€|\\$|£|EUR|USD|GBP)\\s*$`);
const RE_GENERIC_SHEET = /^(?:hoja|sheet|feuil|feuille|tabelle|planilha|datos|data|tabla|table|export|exportacion|worksheet|libro|book)\s*[-_]?\s*\d*$/;
const RE_GENERIC_COL = /^(?:columna|column|col|unnamed|campo|field|var|variable|serie|series)\s*:?\s*\d*$/;
const GENERIC_WORDS = new Set([
  'precio', 'precios', 'price', 'prices', 'valor', 'valores', 'value', 'values', 'importe', 'importes', 'amount', 'cierre', 'close', 'closing',
  'settle', 'settlement', 'liquidacion', 'last', 'ultimo', 'dato', 'datos', 'data', 'serie', 'series', 'cotizacion', 'cotizaciones',
  'medio', 'media', 'promedio', 'mean', 'average', 'avg', 'px', 'val', 'y', 'v', 'x', 'de', 'del', 'la', 'el', 'the', 'of',
  'diario', 'diaria', 'horario', 'horaria', 'mensual', 'daily', 'hourly', 'monthly', 'observado', 'observacion', 'obs', 'nivel', 'level',
]);

function normalizeUnitPart(s) {
  const k = s.trim().toLowerCase();
  if (Object.hasOwn(CURRENCY_SYMBOL, k)) return CURRENCY_SYMBOL[k];
  const plain = k.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (Object.hasOwn(UNIT_CASE, k)) return UNIT_CASE[k];
  if (Object.hasOwn(UNIT_CASE, plain)) return UNIT_CASE[plain];
  return s.trim();
}

/**
 * Unidad en forma canónica: "EUR/MWh" → "€/MWh", "usd/bbl" → "$/bbl", "mwh" → "MWh".
 * Lo que no se reconoce se devuelve tal cual (recortado).
 */
export function normalizeUnit(unit) {
  const s = String(unit ?? '').replace(/\s+/g, ' ').trim();
  if (s === '') return '';
  if (s.length > 24) return s;
  return s.split('/').map((p) => normalizeUnitPart(p)).join('/');
}

function looksLikeUnit(s) {
  const t = s.trim();
  if (t === '' || t.length > 20) return false;
  if (/[€$£¥%°º]/.test(t)) return true;
  const parts = t.split('/');
  if (parts.length > 3) return false;
  let known = 0;
  for (const p of parts) {
    const k = p.trim().toLowerCase();
    const plain = k.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (Object.hasOwn(CURRENCY_SYMBOL, k) || Object.hasOwn(UNIT_CASE, k) || Object.hasOwn(UNIT_CASE, plain)) known++;
  }
  return known === parts.length || (parts.length > 1 && known >= 1);
}

/** ¿La cabecera entera es una unidad ("MWh", "EUR/MWh", "%")? Las letras sueltas ("t", "h") no cuentan. */
function isPureUnit(s) {
  const t = s.trim();
  if (t === '' || t.length > 14 || /\s/.test(t)) return false;
  if (t === '%' || t === '€' || t === '$') return true;
  const parts = t.split('/');
  if (parts.length === 1 && t.length < 2) return false;
  for (const p of parts) {
    const k = p.toLowerCase();
    if (!(Object.hasOwn(CURRENCY_SYMBOL, k) || (Object.hasOwn(UNIT_CASE, k) && (k.length > 1 || parts.length > 1)))) return false;
  }
  return parts.length > 1 || /^(?:[kMGT]?Wh|[kMG]W|MMBtu|EUR|USD|GBP|bbl|tCO2e?)$/i.test(t);
}

function isGenericHeader(name) {
  const k = normText(name);
  if (k === '') return true;
  if (RE_GENERIC_COL.test(k)) return true;
  for (const w of k.split(' ')) if (!GENERIC_WORDS.has(w) && !/^\d+$/.test(w)) return false;
  return true;
}

function cleanFileName(fileName) {
  let s = String(fileName ?? '').replace(/^.*[\\/]/, '');
  const dot = s.lastIndexOf('.');
  if (dot > 0 && s.length - dot <= 6) s = s.slice(0, dot);
  s = s.replace(/[_]+/g, ' ').replace(/\s*\(\d+\)\s*$/, '')
    .replace(/[\s-]+(?:19|20)\d{2}[-.]?(?:0[1-9]|1[0-2])(?:[-.]?(?:0[1-9]|[12]\d|3[01]))?\s*$/, '') // sello de fecha al final
    .replace(/\s+/g, ' ').trim();
  if (s === '') return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Convierte un nombre en un símbolo válido para fórmulas y columnas de salida:
 * /^[A-Za-z_][A-Za-z0-9_]*$/, sin acentos, de 24 caracteres como mucho.
 * `taken` (opcional): símbolos ya usados; si hay choque se añade _2, _3…
 */
export function suggestSymbol(name, taken) {
  let s = String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/€/g, 'EUR').replace(/\$/g, 'USD').replace(/%/g, 'pct')
    .replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (s === '') s = 'X';
  if (/^\d/.test(s)) s = `v_${s}`;
  if (s.length > 24) s = s.slice(0, 24).replace(/_+$/, '');
  if (!taken) return s;
  const used = taken instanceof Set ? taken : new Set(taken);
  const has = (x) => { for (const u of used) if (String(u).toLowerCase() === x.toLowerCase()) return true; return false; };
  if (!has(s)) return s;
  for (let k = 2; ; k++) {
    const suffix = `_${k}`;
    const cand = `${s.slice(0, 24 - suffix.length)}${suffix}`;
    if (!has(cand)) return cand;
  }
}

/**
 * Propone un nombre limpio de variable y su unidad a partir de la cabecera de la columna.
 *   "Precio (EUR/MWh)" + archivo "spot_es_diario.csv"  → { name: 'Spot es diario', unit: '€/MWh' }
 *   "TTF Cal+1 €/MWh"                                   → { name: 'TTF Cal+1', unit: '€/MWh' }
 *   "volume_MWh"                                        → { name: 'volume', unit: 'MWh' }
 * Si la cabecera es genérica ("Precio", "Valor", "Cierre", "Columna 2", vacía…) se usa el nombre
 * de la hoja cuando dice algo (no "Hoja1") y, si no, el del archivo sin extensión.
 * @param {string} header     cabecera de la columna (`analysis.columns[j].name`)
 * @param {string} [fileName]
 * @param {string} [sheetName]
 * @returns {{ name: string, unit: string, symbol: string, generic: boolean }}
 *   `generic`: la cabecera no aportaba nombre y se ha tomado del archivo o de la hoja.
 */
export function suggestNames(header, fileName, sheetName) {
  let h = String(header ?? '').replace(/[\u00a0\s]+/g, ' ').trim();
  let unit = '';
  // Sufijo " (2)" que añade analyzeTable a las cabeceras repetidas: se aparta y se repone al final.
  let dupSuffix = '';
  let m = /\s\((\d{1,2})\)$/.exec(h);
  if (m && /[)\]]$/.test(h.slice(0, m.index))) {
    dupSuffix = ` (${m[1]})`;
    h = h.slice(0, m.index);
  }
  m = RE_UNIT_PAREN.exec(h);
  if (isPureUnit(h)) {
    unit = normalizeUnit(h); // la cabecera es solo la unidad ("MWh", "EUR/MWh")
    h = '';
  } else if (m && looksLikeUnit(m[1])) {
    unit = normalizeUnit(m[1]);
    h = h.slice(0, m.index).trim();
  } else if ((m = RE_UNIT_TAIL_RATIO.exec(h))) {
    unit = normalizeUnit(`${m[1]}/${m[2]}`);
    h = h.slice(0, m.index).trim();
  } else if ((m = RE_UNIT_TAIL_WORDS.exec(h))) {
    unit = normalizeUnit(`${m[1]}/${m[2]}`);
    h = h.slice(0, m.index).trim();
  } else if ((m = RE_UNIT_TAIL_SINGLE.exec(h)) && m.index > 0) {
    unit = normalizeUnit(m[1]);
    h = h.slice(0, m.index).trim();
  }
  h = h.replace(/[\s,;:·\-_/]+$/, '').replace(/^[\s,;:·\-_/]+/, '').replace(/\s+(?:en|in)$/i, '').trim();

  const generic = isGenericHeader(h);
  let name = h;
  if (generic) {
    const file = cleanFileName(fileName);
    const sheet = String(sheetName ?? '').replace(/\s+/g, ' ').trim();
    const sheetInformative = sheet !== '' && !RE_GENERIC_SHEET.test(normText(sheet))
      && normText(sheet) !== normText(file) && normText(sheet) !== normText(String(fileName ?? '').replace(/\.[A-Za-z0-9]+$/, ''));
    name = sheetInformative ? sheet : (file || h || 'Variable');
  }
  if (dupSuffix && !generic) name += dupSuffix;
  if (name.length > 60) name = `${name.slice(0, 59).trim()}…`;
  return { name, unit, symbol: suggestSymbol(name), generic };
}
