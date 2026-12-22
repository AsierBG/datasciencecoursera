// De la tabla en bruto a series temporales limpias, y utilidades para prepararlas antes de modelar:
// rellenar huecos, cambiar de frecuencia, recortar, alinear y diagnosticar el solape entre series.
//
// Una serie es `{ name, unit, symbol, t: Float64Array, y: Float64Array, freq, stats, source }`.
// Tiempos: epoch ms en hora de pared codificada como UTC (engine/core/time.js), siempre crecientes
// y sin repetidos.
//
// ── Columna de hora o de cuarto de hora y cambios de hora ────────────────────────────────────────
// Los ficheros del mercado eléctrico dan la fecha y, aparte, el periodo del día: hora 1–24 (la
// hora h cubre de h−1 a h) o cuarto de hora 1–96. La marca de tiempo es el INICIO del periodo en
// hora de pared: periodo h → fecha + (h−1) horas. Dos días al año no tienen 24 horas:
//   · Último domingo de marzo, 23 periodos (92 cuartos): la hora de pared 02:00–03:00 no existe.
//     Los periodos se asignan en orden a las horas que sí existen (00, 01, 03, 04 … 23), de modo
//     que en la serie queda un hueco en las 02:00 (lo rellena `fillGaps` si se quiere).
//   · Último domingo de octubre, 25 periodos (100 cuartos): la hora 02:00–03:00 ocurre dos veces.
//     Los periodos 3 y 4 caen los dos en las 02:00 de pared y los periodos 5…25 en las 03:00…23:00.
//     Es decir, el periodo 25 es las 23:00 y la hora repetida se funde en un solo dato con el
//     criterio de duplicados (por defecto la media de los dos). El día queda con 24 puntos.
// Así el patrón horario (la hora 20 es siempre la hora 20 de pared) no se desplaza nunca.
// Una columna de hora 0–23 se entiende como hora de pared tal cual (sin corrección).

import { detectFreq, nextTime, FREQS, MS, dowMon0 } from '../engine/core/time.js';
import {
  analyzeTable, cellDate, cellNumber, parsePeriod, parseTimeOfDay, isMissing, suggestNames, suggestSymbol,
  normalizeUnit, formatTime, cellToString,
} from './table.js';

const { MIN, HOUR, DAY } = MS;
const QH = 15 * MIN;
const MAX_FILL_POINTS = 5_000_000;

/** Orden de las frecuencias de más fina a más gruesa (para `resample`). */
export const FREQ_RANK = { QH: 0, H: 1, D: 2, B: 3, W: 4, M: 5, Q: 6, Y: 7 };

const mod = (a, b) => ((a % b) + b) % b;
const floorTo = (ms, step) => ms - mod(ms, step);
const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many}`;

function fmtInt(n) {
  const s = String(Math.round(n));
  return s.length > 4 ? s.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : s;
}

function freqLabel(freq) {
  return FREQS[freq]?.label.toLowerCase() ?? 'desconocida';
}

function isBlankRow(row) {
  if (!row) return true;
  for (let j = 0; j < row.length; j++) {
    const v = row[j];
    if (!(v === null || v === undefined || (typeof v === 'string' && (v === '' || v.trim() === '')))) return false;
  }
  return true;
}

function lastSundayOf(year, month0) {
  const last = Date.UTC(year, month0 + 1, 0);
  return last - new Date(last).getUTCDay() * DAY;
}

/** ¿Es el día (ms a medianoche) el último domingo de marzo (adelanto de hora en la UE)? */
function isSpringForwardDay(day) {
  const d = new Date(day);
  return d.getUTCMonth() === 2 && lastSundayOf(d.getUTCFullYear(), 2) === day;
}

/** Inicio del periodo (mes, trimestre o año) que contiene `ms`. */
function periodStart(ms, freq) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  if (freq === 'M') return Date.UTC(y, m, 1);
  if (freq === 'Q') return Date.UTC(y, m - (m % 3), 1);
  return Date.UTC(y, 0, 1);
}

/** Inicio del intervalo de la frecuencia `freq` que contiene `ms` (la etiqueta que usa `resample`). */
export function bucketStart(ms, freq) {
  switch (freq) {
    case 'QH': return floorTo(ms, QH);
    case 'H': return floorTo(ms, HOUR);
    case 'D':
    case 'B': return floorTo(ms, DAY);
    case 'W': { const d = floorTo(ms, DAY); return d - dowMon0(d) * DAY; } // lunes
    case 'M':
    case 'Q':
    case 'Y': return periodStart(ms, freq);
    default: return ms;
  }
}

// ─────────────────────────────────────────────────────────── estadísticas ─────

/**
 * Estadísticas descriptivas de una serie ya limpia (ordenada y sin repetidos).
 * @returns {{ n, start, end, missing, duplicates, gaps, gapSteps, nonPositive, negatives, zeros, min, max, mean,
 *             invalid, regular, medianStepMs }}  `start`/`end` son NaN si la serie está vacía.
 */
export function seriesStats(t, y, freq, counts = {}) {
  const n = t.length;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let negatives = 0;
  let zeros = 0;
  for (let i = 0; i < n; i++) {
    const v = y[i];
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    if (v < 0) negatives++;
    else if (v === 0) zeros++;
  }
  let gaps = 0;
  let gapSteps = 0;
  let medianStepMs = NaN;
  let regular = false;
  if (n >= 3) {
    const det = detectFreq(t);
    medianStepMs = det.medianStepMs;
    const f = freq ?? det.freq;
    if (f) {
      let guard = 0;
      for (let i = 1; i < n; i++) {
        let g = nextTime(t[i - 1], f);
        if (t[i] > g + 1000) {
          gaps++;
          while (g < t[i] - 1000 && guard < 2_000_000) { gapSteps++; guard++; g = nextTime(g, f); }
        }
      }
      regular = gaps === 0;
    }
  }
  return {
    n,
    start: n ? t[0] : NaN,
    end: n ? t[n - 1] : NaN,
    missing: counts.missing ?? 0,
    duplicates: counts.duplicates ?? 0,
    gaps,
    gapSteps,
    nonPositive: negatives + zeros,
    negatives,
    zeros,
    min: n ? min : NaN,
    max: n ? max : NaN,
    mean: n ? sum / n : NaN,
    invalid: counts.invalid ?? 0,
    regular,
    medianStepMs,
  };
}

function withStats(base, t, y, freq, counts) {
  return { ...base, t, y, freq, stats: seriesStats(t, y, freq, counts) };
}

// ────────────────────────────────────────────────────────── construcción ─────

function colIndex(v, nCols, what) {
  if (v === null || v === undefined) return null;
  if (!Number.isInteger(v) || v < 0 || v >= Math.max(nCols, 1)) throw new Error(`La columna indicada para ${what} no existe en la tabla.`);
  return v;
}

function resolveMapping(mapping, analysis) {
  const src = mapping ?? analysis.suggestion ?? {};
  const nCols = analysis.columns.length;
  const m = {
    dateCol: colIndex(src.dateCol, nCols, 'la fecha'),
    hourCol: colIndex(src.hourCol, nCols, 'la hora'),
    quarterCol: colIndex(src.quarterCol, nCols, 'el cuarto de hora'),
    timeCol: colIndex(src.timeCol, nCols, 'la hora del día'),
    dateParts: null,
    seriesCol: colIndex(src.seriesCol, nCols, 'el nombre de la serie'),
    valueCol: colIndex(src.valueCol, nCols, 'el valor'),
    valueCols: [],
  };
  if (src.dateParts && src.dateParts.yearCol !== null && src.dateParts.yearCol !== undefined) {
    m.dateParts = {
      yearCol: colIndex(src.dateParts.yearCol, nCols, 'el año'),
      monthCol: colIndex(src.dateParts.monthCol, nCols, 'el mes'),
      dayCol: colIndex(src.dateParts.dayCol ?? null, nCols, 'el día'),
    };
  }
  const list = Array.isArray(src.valueCols) ? src.valueCols : [];
  for (const c of list) {
    const j = colIndex(c, nCols, 'los valores');
    if (j !== null && !m.valueCols.includes(j)) m.valueCols.push(j);
  }
  m.long = m.seriesCol !== null;
  if (m.long) {
    if (m.valueCol === null) m.valueCol = m.valueCols.length ? m.valueCols[0] : null;
    if (m.valueCol === null) throw new Error('En la disposición larga hay que indicar la columna de valores.');
    m.valueCols = [m.valueCol];
  } else if (m.valueCols.length === 0 && m.valueCol !== null) m.valueCols = [m.valueCol];
  return m;
}

function numberFormatFor(analysis, j, opts) {
  const nf = opts.numberFormat?.decimal ? opts.numberFormat : analysis.numberFormat;
  const dec = opts.numberFormat?.decimal ? nf.decimal : (analysis.columns[j]?.decimal ?? nf.decimal);
  const out = dec === nf.decimal
    ? { decimal: nf.decimal, thousands: nf.thousands ?? (nf.decimal === ',' ? '.' : ',') }
    : { decimal: dec, thousands: dec === ',' ? '.' : ',' };
  if (opts.percent) out.percent = opts.percent;
  return out;
}

/**
 * Calcula la marca de tiempo de cada fila de datos.
 * @returns {{ rowIdx: Int32Array, t: Float64Array, n: number, badDates: number, badExamples: string[],
 *             fallDays: number[], springDays: number[], hourBase: 0|1|null, quarterBase: 0|1|null }}
 */
function computeTimes(rows, analysis, map, opts) {
  const start = Math.min(Math.max(analysis.dataStart ?? 0, 0), rows.length);
  const cap = rows.length - start;
  const rowIdx = new Int32Array(cap);
  const t = new Float64Array(cap);
  let n = 0;
  for (let i = start; i < rows.length; i++) if (!isBlankRow(rows[i])) rowIdx[n++] = i;
  const res = { rowIdx, t, n, badDates: 0, badExamples: [], fallDays: [], springDays: [], hourBase: null, quarterBase: null };

  // Sin columna de fecha: eje sintético a partir de una fecha de inicio y una frecuencia.
  if (map.dateCol === null && !map.dateParts) {
    const freq = opts.freq;
    const s = typeof opts.start === 'number' ? opts.start : (opts.start instanceof Date ? opts.start.getTime() : cellDate(opts.start));
    if (!FREQS[freq] || !Number.isFinite(s)) {
      throw new Error('La tabla no tiene columna de fechas: indica la fecha del primer dato y la frecuencia para generar el eje temporal.');
    }
    let cur = bucketStart(s, freq === 'QH' || freq === 'H' ? freq : 'D');
    if (freq === 'M' || freq === 'Q' || freq === 'Y') cur = periodStart(cur, freq);
    if (freq === 'B') while (dowMon0(cur) > 4) cur += DAY;
    for (let k = 0; k < n; k++) {
      t[k] = cur;
      cur = nextTime(cur, freq);
    }
    return res;
  }

  const dateFmt = map.dateCol !== null ? (opts.dateFormat ?? opts.dateFormats?.[map.dateCol] ?? analysis.columns[map.dateCol]?.dateFormat) : undefined;
  const hasPeriod = map.hourCol !== null || map.quarterCol !== null;
  const hasSub = hasPeriod || map.timeCol !== null;
  const dp = map.dateParts;
  const nfInt = { decimal: '.', thousands: '' };
  const day = hasSub ? new Float64Array(n) : null;
  const hp = map.hourCol !== null ? new Float64Array(n) : null;
  const qp = map.quarterCol !== null ? new Float64Array(n) : null;
  let hMin = Infinity;
  let qMin = Infinity;
  let qMaxAll = -Infinity;

  for (let k = 0; k < n; k++) {
    const r = rows[rowIdx[k]];
    let base;
    if (map.dateCol !== null) base = cellDate(r[map.dateCol], dateFmt);
    else {
      const y = cellNumber(r[dp.yearCol], nfInt);
      const mo = cellNumber(r[dp.monthCol], nfInt);
      const d = dp.dayCol === null ? 1 : cellNumber(r[dp.dayCol], nfInt);
      base = Number.isInteger(y) && Number.isInteger(mo) && Number.isInteger(d) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31
        && new Date(Date.UTC(y, mo - 1, d)).getUTCDate() === d ? Date.UTC(y, mo - 1, d) : NaN;
    }
    if (!hasSub) { t[k] = base; continue; }
    day[k] = Number.isNaN(base) ? NaN : floorTo(base, DAY);
    t[k] = NaN;
    if (hp) {
      const h = parsePeriod(r[map.hourCol]);
      hp[k] = h;
      if (h < hMin) hMin = h;
    }
    if (qp) {
      const q = parsePeriod(r[map.quarterCol]);
      qp[k] = q;
      if (q < qMin) qMin = q;
      if (q > qMaxAll) qMaxAll = q;
    }
    if (!hasPeriod) {
      const tod = parseTimeOfDay(r[map.timeCol]);
      t[k] = day[k] + tod;
    }
  }

  if (hasPeriod) {
    const hourBase = hp ? (opts.hourBase === 0 || opts.hourBase === 1 ? opts.hourBase : (hMin === 0 ? 0 : 1)) : null;
    const quarterInHour = hp !== null && qp !== null && qMaxAll <= 4;
    const quarterBase = qp ? (opts.quarterBase === 0 || opts.quarterBase === 1 ? opts.quarterBase : (qMin === 0 ? 0 : 1)) : null;
    res.hourBase = hourBase;
    res.quarterBase = quarterBase;
    // Nº de periodos de cada día (el mayor periodo que aparece) para reconocer los días de 23 y 25 horas.
    const perDay = new Map();
    for (let k = 0; k < n; k++) {
      const d = day[k];
      if (Number.isNaN(d)) continue;
      let e = perDay.get(d);
      if (!e) { e = { hMax: -Infinity, qMax: -Infinity }; perDay.set(d, e); }
      if (hp && hp[k] > e.hMax) e.hMax = hp[k];
      if (qp && qp[k] > e.qMax) e.qMax = qp[k];
    }
    for (const [d, e] of perDay) {
      e.fall = false;
      e.spring = false;
      if (hp && hourBase === 1) {
        if (e.hMax === 25) e.fall = true;
        else if (e.hMax === 23 && isSpringForwardDay(d)) e.spring = true;
      } else if (!hp && qp && quarterBase === 1) {
        if (e.qMax > 96 && e.qMax <= 100) e.fall = true;
        else if (e.qMax === 92 && isSpringForwardDay(d)) e.spring = true;
      }
      if (e.fall) res.fallDays.push(d);
      if (e.spring) res.springDays.push(d);
    }
    res.fallDays.sort((a, b) => a - b);
    res.springDays.sort((a, b) => a - b);
    let lastDay = NaN;
    let info = null;
    for (let k = 0; k < n; k++) {
      const d = day[k];
      if (Number.isNaN(d)) continue;
      if (d !== lastDay) { lastDay = d; info = perDay.get(d); }
      let slots; // cuartos de hora desde medianoche
      if (hp) {
        const h = hp[k];
        if (!Number.isInteger(h)) continue;
        let off;
        if (hourBase === 0) {
          if (h < 0 || h > 23) continue;
          off = h;
        } else {
          if (h < 1 || h > 25) continue;
          if (info.fall) off = h <= 3 ? h - 1 : h - 2;
          else if (info.spring) off = h <= 2 ? h - 1 : h;
          else off = h - 1;
        }
        slots = off * 4;
        if (qp) {
          if (!quarterInHour) continue; // hora + cuarto del día: combinación incoherente
          const q = qp[k] - quarterBase;
          if (!Number.isInteger(q) || q < 0 || q > 3) continue;
          slots += q;
        }
      } else {
        const q = qp[k];
        if (!Number.isInteger(q)) continue;
        if (quarterBase === 0) {
          if (q < 0 || q > 95) continue;
          slots = q;
        } else {
          if (q < 1 || q > 100) continue;
          if (info.fall) slots = q <= 12 ? q - 1 : q - 5;
          else if (info.spring) slots = q <= 8 ? q - 1 : q + 3;
          else slots = q - 1;
        }
      }
      t[k] = d + slots * QH;
    }
  }
  return res;
}

/** Ordena por tiempo las filas con fecha válida (estable: a igualdad, orden del fichero). */
function sortedOrder(t, n, fallDays) {
  let valid = 0;
  for (let k = 0; k < n; k++) if (!Number.isNaN(t[k])) valid++;
  const ord = new Int32Array(valid);
  const fall = fallDays && fallDays.length ? new Set(fallDays) : null;
  let m = 0;
  let ascending = true;
  let disordered = false; // retrocesos que no explica la hora repetida del cambio de hora de octubre
  let prev = -Infinity;
  for (let k = 0; k < n; k++) {
    const v = t[k];
    if (Number.isNaN(v)) continue;
    ord[m++] = k;
    if (v < prev) {
      ascending = false;
      if (!(fall && prev - v <= HOUR && fall.has(floorTo(v, DAY)))) disordered = true;
    }
    prev = v;
  }
  if (!ascending) ord.sort((a, b) => (t[a] - t[b]) || (a - b));
  return { ord, ascending: !disordered };
}

/** Quita los datos faltantes y funde las marcas de tiempo repetidas. */
function assemble(ord, t, y, policy) {
  const n = ord.length;
  const T = new Float64Array(n);
  const Y = new Float64Array(n);
  let m = 0;
  let missing = 0;
  let duplicates = 0;
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    const k = ord[i];
    const v = y[k];
    if (!Number.isFinite(v)) { missing++; continue; }
    const tk = t[k];
    if (m > 0 && T[m - 1] === tk) {
      duplicates++;
      if (policy === 'last') Y[m - 1] = v;
      else if (policy !== 'first') { sum += v; cnt++; Y[m - 1] = sum / cnt; }
    } else {
      T[m] = tk;
      Y[m] = v;
      m++;
      sum = v;
      cnt = 1;
    }
  }
  return { t: T.slice(0, m), y: Y.slice(0, m), missing, duplicates };
}

/** Funde repetidos de una serie ya ordenada (tras normalizar fechas). */
function mergeSorted(t, y, policy) {
  const ord = new Int32Array(t.length);
  for (let i = 0; i < ord.length; i++) ord[i] = i;
  return assemble(ord, t, y, policy);
}

const DUP_TEXT = { mean: 'se ha tomado la media de los valores repetidos', last: 'se ha conservado el último valor', first: 'se ha conservado el primer valor' };

/**
 * Termina una serie: detecta la frecuencia, normaliza las fechas de series diarias o más gruesas
 * (medianoche; inicio de mes, trimestre o año) y calcula las estadísticas.
 */
function finishSeries(base, t, y, counts, policy, warn) {
  let det = detectFreq(t);
  let freq = det.freq;
  if (freq && freq !== 'QH' && freq !== 'H') {
    let changed = false;
    const coarse = freq === 'M' || freq === 'Q' || freq === 'Y';
    for (let i = 0; i < t.length; i++) {
      const s = coarse ? periodStart(t[i], freq) : floorTo(t[i], DAY);
      if (s !== t[i]) { if (!changed) { t = Float64Array.from(t); changed = true; } t[i] = s; }
    }
    if (changed) {
      const merged = mergeSorted(t, y, policy);
      t = merged.t;
      y = merged.y;
      counts.duplicates += merged.duplicates;
      warn(coarse
        ? `las fechas se han llevado al primer día de cada ${FREQS[freq].unit} (la serie es ${freqLabel(freq)}).`
        : 'la serie es diaria: se ha descartado la hora de las marcas de tiempo.');
      det = detectFreq(t);
      freq = det.freq ?? freq;
    }
  }
  return withStats(base, t, y, freq, counts);
}

function describeSeriesWarnings(s, policy, warn) {
  const st = s.stats;
  if (st.duplicates > 0) warn(`${plural(st.duplicates, 'marca de tiempo repetida', 'marcas de tiempo repetidas')}; ${DUP_TEXT[policy]}.`);
  if (st.missing > 0) {
    warn(`se ${st.missing === 1 ? 'ha descartado 1 fila' : `han descartado ${fmtInt(st.missing)} filas`} sin dato`
      + `${st.invalid > 0 ? ` (${fmtInt(st.invalid)} con texto no numérico)` : ''}.`);
  }
  if (st.n > 0 && st.n < 3) warn(`solo tiene ${plural(st.n, 'dato', 'datos')}: no se puede reconocer la frecuencia.`);
  else if (!s.freq) warn('no se ha podido reconocer la frecuencia (los intervalos entre datos son irregulares). Indícala a mano o agrega la serie.');
  else if (st.gaps > 0) {
    warn(`${plural(st.gaps, 'hueco', 'huecos')} en el eje temporal (${plural(st.gapSteps, `${FREQS[s.freq].unit} sin dato`, `${FREQS[s.freq].units} sin dato`)}).`
      + `${s.freq === 'B' ? ' En una serie de días laborables suelen ser festivos.' : ''}`);
  }
  if (st.nonPositive > 0) {
    warn(`${plural(st.nonPositive, 'valor', 'valores')} ≤ 0 (${fmtInt(st.negatives)} ${st.negatives === 1 ? 'negativo' : 'negativos'}, ${fmtInt(st.zeros)} ${st.zeros === 1 ? 'cero' : 'ceros'}): `
      + 'no se podrá modelizar en logaritmos tal cual.');
  }
  if (st.n >= 3 && st.n < 30) warn(`solo tiene ${fmtInt(st.n)} datos: cualquier ajuste será muy impreciso.`);
}

function dayList(days) {
  const shown = days.slice(0, 4).map((d) => formatTime(d)).join(', ');
  return days.length > 4 ? `${shown}…` : shown;
}

/**
 * Construye series temporales a partir de una tabla en bruto y de un mapeo de columnas.
 *
 * @param {any[][]} rows   filas de `parse.js` (`sheets[i].rows`)
 * @param {object|null} [mapping]  qué columna es cada cosa (índices de columna). Si se omite se usa
 *   la propuesta de `analyzeTable` (`analysis.suggestion`).
 *   · Disposición ancha: `{ dateCol, hourCol?, quarterCol?, timeCol?, dateParts?, valueCols: [j…] }`
 *     → una serie por columna de valores.
 *   · Disposición larga: `{ dateCol, seriesCol, valueCol }` → una serie por cada etiqueta distinta
 *     de `seriesCol`.
 *   · Sin fechas: `{ dateCol: null, valueCols }` con `opts.start` y `opts.freq`: cada fila de datos
 *     ocupa un paso del eje, que empieza en `opts.start`.
 * @param {object} [opts]
 * @param {object} [opts.analysis]     resultado de `analyzeTable(rows)` si ya se tiene (evita repetirlo)
 * @param {number} [opts.headerRow]    se pasan a `analyzeTable` si no se da `analysis`
 * @param {number} [opts.dataStart]
 * @param {string} [opts.delimiter]
 * @param {{decimal, thousands}} [opts.numberFormat]  fuerza el formato numérico
 * @param {string} [opts.dateFormat]   fuerza el formato de la columna de fecha (ver DATE_FORMATS)
 * @param {'mean'|'last'|'first'} [opts.duplicates='mean']  qué hacer con marcas de tiempo repetidas
 * @param {number|Date|string} [opts.start]  fecha del primer dato (solo sin columna de fecha)
 * @param {string} [opts.freq]         frecuencia del eje sintético ('QH','H','D','B','W','M','Q','Y')
 * @param {0|1} [opts.hourBase]        fuerza la convención de la columna de hora (1 = 1–24, 0 = 0–23)
 * @param {0|1} [opts.quarterBase]     ídem para el cuarto de hora
 * @param {'keep'|'fraction'} [opts.percent]  "12,5 %" → 12.5 (por defecto) o 0.125
 * @param {string} [opts.fileName]     para proponer nombres cuando la cabecera es genérica
 * @param {string} [opts.sheetName]
 * @param {{[col:number]: string}|{[label:string]: string}} [opts.names]  nombres forzados (por índice
 *   de columna en la disposición ancha; por etiqueta en la larga)
 * @param {{[col:number]: string}} [opts.units]  unidades forzadas
 * @returns {{
 *   series: Array<{ name: string, unit: string, symbol: string, t: Float64Array, y: Float64Array,
 *                   freq: string|null,
 *                   stats: { n, start, end, missing, duplicates, gaps, gapSteps, nonPositive, negatives, zeros,
 *                            min, max, mean, invalid, regular, medianStepMs },
 *                   source: { fileName, sheet, column, label? } }>,
 *   warnings: string[],
 *   info: { rows: number, badDates: number, sorted: boolean, layout: 'wide'|'long',
 *           clockChange: { fallDays: number[], springDays: number[] }, mapping: object }
 * }}
 *   `stats.missing` = filas descartadas por no tener dato (vacías, "n.d.", texto…), de las cuales
 *   `invalid` tenían texto no numérico; `duplicates` = filas que repetían una marca de tiempo ya
 *   vista; `gaps` = huecos del eje (y `gapSteps` los pasos que faltan en total); `nonPositive` =
 *   valores ≤ 0.
 */
export function buildSeries(rows, mapping, opts = {}) {
  const warnings = [];
  const policy = opts.duplicates === 'last' || opts.duplicates === 'first' ? opts.duplicates : 'mean';
  const empty = (msg) => ({
    series: [],
    warnings: msg ? [msg, ...warnings] : warnings,
    info: { rows: 0, badDates: 0, sorted: true, layout: 'wide', clockChange: { fallDays: [], springDays: [] }, mapping: null },
  });
  if (!Array.isArray(rows) || rows.length === 0) return empty('La tabla está vacía.');
  const analysis = opts.analysis ?? analyzeTable(rows, {
    headerRow: opts.headerRow, dataStart: opts.dataStart, numberFormat: opts.numberFormat, delimiter: opts.delimiter,
    dateFormats: opts.dateFormats,
  });
  if (!analysis.columns || analysis.columns.length === 0) return empty('La tabla está vacía.');
  const map = resolveMapping(mapping, analysis);
  if (map.valueCols.length === 0) return empty(analysis.rowCount === 0 ? 'La tabla no tiene filas de datos.' : 'No se ha indicado ninguna columna de valores.');

  const times = computeTimes(rows, analysis, map, opts);
  const { rowIdx, t, n } = times;
  if (n === 0) return empty('La tabla no tiene filas de datos.');

  // Fechas no reconocidas.
  let badDates = 0;
  const badExamples = [];
  for (let k = 0; k < n; k++) {
    if (!Number.isNaN(t[k])) continue;
    badDates++;
    if (badExamples.length < 3 && map.dateCol !== null) {
      const r = rows[rowIdx[k]];
      let txt = cellToString(r[map.dateCol]);
      if (map.hourCol !== null) txt += ` · ${cellToString(r[map.hourCol])}`;
      if (map.quarterCol !== null) txt += ` · ${cellToString(r[map.quarterCol])}`;
      if (map.timeCol !== null) txt += ` · ${cellToString(r[map.timeCol])}`;
      badExamples.push(`«${txt.slice(0, 40)}»`);
    }
  }
  if (badDates === n) {
    return empty('No se ha podido leer ninguna fecha con el formato indicado. Revisa la columna de fechas y su formato.');
  }
  if (badDates > 0) {
    warnings.push(`Se ${badDates === 1 ? 'ha descartado 1 fila' : `han descartado ${fmtInt(badDates)} filas`} con fecha u hora no reconocida`
      + `${badExamples.length ? ` (p. ej. ${badExamples.join(', ')})` : ''}.`);
  }
  if (times.fallDays.length > 0) {
    const unit = map.hourCol !== null ? '25 horas' : '100 cuartos de hora';
    warnings.push(`Cambio de hora de octubre: ${plural(times.fallDays.length, `día con ${unit}`, `días con ${unit}`)} (${dayList(times.fallDays)}). `
      + `La hora repetida (02:00–03:00) da marcas de tiempo duplicadas, que se resuelven con el criterio de duplicados (${policy === 'mean' ? 'media' : policy === 'last' ? 'último valor' : 'primer valor'}); el día queda con 24 horas.`);
  }
  if (times.springDays.length > 0) {
    const unit = map.hourCol !== null ? '23 horas' : '92 cuartos de hora';
    warnings.push(`Cambio de hora de marzo: ${plural(times.springDays.length, `día con ${unit}`, `días con ${unit}`)} (${dayList(times.springDays)}). `
      + 'La hora 02:00–03:00 no existe ese día y queda como hueco en la serie (se puede rellenar después).');
  }

  const { ord, ascending } = sortedOrder(t, n, times.fallDays);
  if (!ascending) warnings.push('Las filas no estaban ordenadas por fecha: se han ordenado de la más antigua a la más reciente.');

  const fileName = opts.fileName ?? '';
  const sheetName = opts.sheetName ?? '';
  const series = [];
  const usedNames = new Set();
  const usedSymbols = new Set();
  const uniqueName = (name) => {
    let out = name;
    for (let k = 2; usedNames.has(out.toLowerCase()); k++) out = `${name} (${k})`;
    usedNames.add(out.toLowerCase());
    return out;
  };
  const several = map.long || map.valueCols.length > 1;
  const push = (base, y, counts) => {
    const res = assemble(ord, t, y, policy);
    counts.missing = res.missing;
    counts.duplicates = res.duplicates;
    const local = [];
    const warn = (msg) => local.push(msg);
    if (res.t.length === 0) {
      warnings.push(`«${base.name}»: no tiene ningún dato numérico válido y se ha omitido.`);
      return;
    }
    base.name = uniqueName(base.name);
    base.symbol = suggestSymbol(base.name, usedSymbols);
    usedSymbols.add(base.symbol);
    const s = finishSeries(base, res.t, res.y, counts, policy, warn);
    describeSeriesWarnings(s, policy, warn);
    for (const w of local) warnings.push(several ? `«${s.name}»: ${w}` : w.charAt(0).toUpperCase() + w.slice(1));
    series.push(s);
  };

  if (!map.long) {
    for (const j of map.valueCols) {
      const col = analysis.columns[j];
      const nf = numberFormatFor(analysis, j, opts);
      const y = new Float64Array(n);
      let invalid = 0;
      for (let k = 0; k < n; k++) {
        const r = rows[rowIdx[k]];
        const v = j < r.length ? r[j] : null;
        const x = typeof v === 'number' ? v : cellNumber(v, nf);
        y[k] = x;
        if (Number.isNaN(x) && !Number.isNaN(t[k]) && !isMissing(v) && !(typeof v === 'string' && v.trim() === '')) invalid++;
      }
      const sug = suggestNames(analysis.headerRow >= 0 ? col.name : '', fileName, sheetName);
      let name = opts.names?.[j] ?? sug.name;
      if (!opts.names?.[j] && sug.generic) {
        // Varias columnas genéricas del mismo archivo: se distinguen con su cabecera.
        if (map.valueCols.length > 1 && analysis.headerRow >= 0 && col.name && !/^Columna \d+$/.test(col.name)) {
          const head = suggestNames(col.name, '', '').unit ? col.name.replace(/\s*[([][^()[\]]*[)\]]\s*$/, '').trim() : col.name;
          if (head) name = `${sug.name} · ${head}`;
        }
      }
      const unit = opts.units?.[j] ?? (sug.unit || normalizeUnit(col.unit ?? ''));
      push({ name, unit, symbol: '', source: { fileName, sheet: sheetName, column: col.name } }, y, { invalid });
    }
  } else {
    const j = map.valueCol;
    const col = analysis.columns[j];
    const nf = numberFormatFor(analysis, j, opts);
    const sug = suggestNames(analysis.headerRow >= 0 ? col.name : '', '', '');
    const unit = opts.units?.[j] ?? (sug.unit || normalizeUnit(col.unit ?? ''));
    // Una pasada: etiqueta → filas.
    const groups = new Map();
    for (let k = 0; k < n; k++) {
      const r = rows[rowIdx[k]];
      const label = cellToString(r[map.seriesCol]).replace(/\s+/g, ' ').trim();
      if (label === '') continue;
      let g = groups.get(label);
      if (!g) { g = []; groups.set(label, g); }
      g.push(k);
    }
    if (groups.size > 200) {
      warnings.push(`La columna de series tiene ${fmtInt(groups.size)} etiquetas distintas; solo se cargan las 200 primeras. Comprueba que es la columna correcta.`);
    }
    let count = 0;
    for (const [label, ks] of groups) {
      if (++count > 200) break;
      const y = new Float64Array(n).fill(NaN);
      const inGroup = new Uint8Array(n);
      let invalid = 0;
      for (const k of ks) {
        const r = rows[rowIdx[k]];
        const v = j < r.length ? r[j] : null;
        const x = typeof v === 'number' ? v : cellNumber(v, nf);
        y[k] = x;
        inGroup[k] = 1;
        if (Number.isNaN(x) && !Number.isNaN(t[k]) && !isMissing(v) && !(typeof v === 'string' && v.trim() === '')) invalid++;
      }
      // Solo las filas del grupo cuentan como "sin dato".
      const sub = ord.filter((k) => inGroup[k] === 1);
      const res = assemble(sub, t, y, policy);
      const base = { name: opts.names?.[label] ?? label, unit, symbol: '', source: { fileName, sheet: sheetName, column: col.name, label } };
      if (res.t.length === 0) {
        warnings.push(`«${base.name}»: no tiene ningún dato numérico válido y se ha omitido.`);
        continue;
      }
      base.name = uniqueName(base.name);
      base.symbol = suggestSymbol(base.name, usedSymbols);
      usedSymbols.add(base.symbol);
      const local = [];
      const warn = (msg) => local.push(msg);
      const s = finishSeries(base, res.t, res.y, { missing: res.missing, duplicates: res.duplicates, invalid }, policy, warn);
      describeSeriesWarnings(s, policy, warn);
      for (const w of local) warnings.push(`«${s.name}»: ${w}`);
      series.push(s);
    }
  }

  if (series.length === 0 && !warnings.some((w) => w.includes('ningún dato'))) warnings.push('No se ha podido construir ninguna serie con las columnas indicadas.');
  return {
    series,
    warnings,
    info: {
      rows: n,
      badDates,
      sorted: ascending,
      layout: map.long ? 'long' : 'wide',
      clockChange: { fallDays: times.fallDays, springDays: times.springDays },
      mapping: {
        dateCol: map.dateCol, hourCol: map.hourCol, quarterCol: map.quarterCol, timeCol: map.timeCol, dateParts: map.dateParts,
        valueCols: map.valueCols, seriesCol: map.seriesCol, valueCol: map.valueCol,
      },
    },
  };
}

// ─────────────────────────────────────────────────────── huecos y rejilla ─────

/**
 * Rellena los huecos del eje temporal de una serie (los pasos de su frecuencia que no tienen dato).
 * @param {{ t, y, freq }} series
 * @param {'none'|'ffill'|'linear'} method
 *   'none'   no hace nada (devuelve la misma serie)
 *   'ffill'  repite el último valor conocido
 *   'linear' interpola linealmente en el tiempo entre el dato anterior y el siguiente
 * @returns la serie con los huecos rellenos (nuevos arrays) y `stats.filled` = nº de puntos añadidos.
 *   En una serie de días laborables ('B') los fines de semana no son huecos.
 */
export function fillGaps(series, method = 'none') {
  if (method === 'none' || method === undefined || method === null) return series;
  if (method !== 'ffill' && method !== 'linear') throw new Error('Método de relleno desconocido: usa «none», «ffill» o «linear».');
  const { t, y } = series;
  const freq = series.freq ?? detectFreq(t).freq;
  if (!freq || !FREQS[freq]) throw new Error('No se pueden rellenar huecos: la serie no tiene una frecuencia reconocida.');
  const n = t.length;
  if (n < 2) return { ...series, stats: { ...(series.stats ?? seriesStats(t, y, freq)), filled: 0 } };
  // 1) Contar.
  let extra = 0;
  for (let i = 1; i < n; i++) {
    let g = nextTime(t[i - 1], freq);
    while (g < t[i] - 1000) {
      extra++;
      if (n + extra > MAX_FILL_POINTS) throw new Error('Los huecos son demasiado grandes para rellenarlos (saldrían más de 5 millones de puntos). Recorta antes el periodo.');
      g = nextTime(g, freq);
    }
  }
  if (extra === 0) return { ...series, freq, stats: { ...(series.stats ?? seriesStats(t, y, freq)), filled: 0 } };
  // 2) Rellenar.
  const T = new Float64Array(n + extra);
  const Y = new Float64Array(n + extra);
  let m = 0;
  T[m] = t[0];
  Y[m++] = y[0];
  for (let i = 1; i < n; i++) {
    let g = nextTime(t[i - 1], freq);
    const span = t[i] - t[i - 1];
    while (g < t[i] - 1000) {
      T[m] = g;
      Y[m++] = method === 'ffill' ? y[i - 1] : y[i - 1] + ((y[i] - y[i - 1]) * (g - t[i - 1])) / span;
      g = nextTime(g, freq);
    }
    T[m] = t[i];
    Y[m++] = y[i];
  }
  const prev = series.stats ?? {};
  const out = withStats(series, T, Y, freq, { missing: prev.missing ?? 0, duplicates: prev.duplicates ?? 0, invalid: prev.invalid ?? 0 });
  out.stats.filled = extra;
  return out;
}

// ──────────────────────────────────────────────────────────── remuestreo ─────

const AGG_LABEL = { mean: 'media', last: 'último', first: 'primero', sum: 'suma', min: 'mínimo', max: 'máximo' };

/**
 * Lleva una serie a una frecuencia más gruesa agregando los datos de cada intervalo.
 * Cadena: QH → H → D → B → W → M → Q → Y. Cada intervalo se etiqueta con su INICIO (la hora en
 * punto, la medianoche, el lunes, el día 1 del mes/trimestre/año). D → B (o H → B…) descarta
 * sábados y domingos. No se inventan intervalos vacíos: si un día no tiene datos, no aparece.
 * @param {{ t, y, freq }} series
 * @param {string} toFreq  'H','D','B','W','M','Q','Y'
 * @param {'mean'|'last'|'first'|'sum'|'min'|'max'} [agg='mean']
 * @returns la serie agregada, con `stats.partialBuckets` = nº de intervalos con menos datos que
 *   el intervalo típico (p. ej. el primer y el último día incompletos, o el día de 23 horas).
 * @throws {Error} (en castellano) si `toFreq` es más fina que la frecuencia de la serie.
 */
export function resample(series, toFreq, agg = 'mean') {
  if (!FREQS[toFreq]) throw new Error(`Frecuencia de destino desconocida: «${toFreq}».`);
  if (!Object.hasOwn(AGG_LABEL, agg)) throw new Error(`Agregación desconocida: «${agg}». Usa media, último, primero, suma, mínimo o máximo.`);
  const { t, y } = series;
  const from = series.freq ?? detectFreq(t).freq;
  if (from && FREQ_RANK[toFreq] < FREQ_RANK[from]) {
    throw new Error(`No se puede pasar de frecuencia ${freqLabel(from)} a ${freqLabel(toFreq)}: el destino es más fino que los datos. `
      + 'Solo se puede agregar hacia frecuencias más gruesas (cuartohoraria → horaria → diaria → semanal → mensual → trimestral → anual).');
  }
  const n = t.length;
  if (from === toFreq) return { ...series, t: Float64Array.from(t), y: Float64Array.from(y), freq: from, stats: { ...(series.stats ?? seriesStats(t, y, from)), partialBuckets: 0 } };
  const T = new Float64Array(n);
  const Y = new Float64Array(n);
  const C = new Int32Array(n);
  let m = -1;
  let cur = NaN;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const b = bucketStart(t[i], toFreq);
    if (toFreq === 'B' && dowMon0(b) > 4) continue;
    const v = y[i];
    if (b !== cur) {
      m++;
      cur = b;
      T[m] = b;
      C[m] = 1;
      acc = v;
      Y[m] = v;
    } else {
      C[m]++;
      switch (agg) {
        case 'mean': acc += v; Y[m] = acc / C[m]; break;
        case 'sum': acc += v; Y[m] = acc; break;
        case 'last': Y[m] = v; break;
        case 'min': if (v < Y[m]) Y[m] = v; break;
        case 'max': if (v > Y[m]) Y[m] = v; break;
        default: break; // first
      }
    }
  }
  const size = m + 1;
  // Intervalos incompletos respecto al tamaño típico.
  let partial = 0;
  if (size > 0) {
    const tally = new Map();
    for (let i = 0; i < size; i++) tally.set(C[i], (tally.get(C[i]) ?? 0) + 1);
    let mode = 0;
    let modeN = 0;
    for (const [c, k] of tally) if (k > modeN || (k === modeN && c > mode)) { mode = c; modeN = k; }
    const calendar = toFreq === 'M' || toFreq === 'Q' || toFreq === 'Y';
    for (let i = 0; i < size; i++) if (calendar ? C[i] < 0.9 * mode : C[i] < mode) partial++;
  }
  const prev = series.stats ?? {};
  const out = withStats(series, T.slice(0, size), Y.slice(0, size), toFreq, { missing: prev.missing ?? 0, duplicates: prev.duplicates ?? 0, invalid: prev.invalid ?? 0 });
  out.stats.partialBuckets = partial;
  out.resampled = { from: from ?? null, to: toFreq, agg };
  return out;
}

/**
 * Recorta una serie al intervalo [fromMs, toMs] (ambos incluidos; null o undefined = sin límite).
 */
export function trimRange(series, fromMs, toMs) {
  const { t, y } = series;
  const lo = fromMs === null || fromMs === undefined || Number.isNaN(fromMs) ? -Infinity : fromMs;
  const hi = toMs === null || toMs === undefined || Number.isNaN(toMs) ? Infinity : toMs;
  let a = 0;
  let b = t.length;
  while (a < b && t[a] < lo) a++;
  while (b > a && t[b - 1] > hi) b--;
  const prev = series.stats ?? {};
  return withStats(series, t.slice(a, b), y.slice(a, b), series.freq ?? null, { missing: prev.missing ?? 0, duplicates: prev.duplicates ?? 0, invalid: prev.invalid ?? 0 });
}

// ───────────────────────────────────────────────────────────── alineación ─────

/**
 * Alinea varias series por marca de tiempo exacta (intersección: solo los instantes que están
 * en todas). Las series deben estar ordenadas y sin repetidos (como las da `buildSeries`).
 * @param {Array<{ t: Float64Array, y: Float64Array }>} list
 * @returns {{ t: Float64Array, ys: Float64Array[] }}  `ys[i]` son los valores de `list[i]` en `t`.
 */
export function alignSeries(list) {
  const k = list?.length ?? 0;
  if (k === 0) return { t: new Float64Array(0), ys: [] };
  if (k === 1) return { t: Float64Array.from(list[0].t), ys: [Float64Array.from(list[0].y)] };
  let minLen = Infinity;
  for (const s of list) if (s.t.length < minLen) minLen = s.t.length;
  const T = new Float64Array(minLen);
  const Y = list.map(() => new Float64Array(minLen));
  const pos = new Int32Array(k);
  let m = 0;
  outer: for (;;) {
    // Candidato: el mayor de los tiempos actuales.
    let target = -Infinity;
    for (let i = 0; i < k; i++) {
      if (pos[i] >= list[i].t.length) break outer;
      const v = list[i].t[pos[i]];
      if (v > target) target = v;
    }
    let all = true;
    for (let i = 0; i < k; i++) {
      const ti = list[i].t;
      let p = pos[i];
      while (p < ti.length && ti[p] < target) p++;
      pos[i] = p;
      if (p >= ti.length) break outer;
      if (ti[p] !== target) all = false;
    }
    if (!all) continue;
    T[m] = target;
    for (let i = 0; i < k; i++) Y[i][m] = list[i].y[pos[i]++];
    m++;
  }
  return { t: T.slice(0, m), ys: Y.map((a) => a.slice(0, m)) };
}

function countInRange(t, lo, hi) {
  let c = 0;
  for (let i = 0; i < t.length; i++) if (t[i] >= lo && t[i] <= hi) c++;
  return c;
}

/**
 * Informe de cómo se solapan varias series antes de modelar su dependencia.
 * @param {Array<{ name, t, y, freq }>} list
 * @returns {{
 *   freqs: Array<{ name, freq }>,
 *   sameFreq: boolean,
 *   suggestedFreq: string|null,      // la más gruesa: a la que habría que agregar las demás
 *   commonStart: number|null, commonEnd: number|null,   // ventana en la que todas tienen datos (ms)
 *   commonCount: number,             // instantes presentes en TODAS las series
 *   unionCount: number,              // instantes de la ventana común presentes en alguna serie
 *   perSeries: Array<{ name, start, end, n, inCommon, missingInCommon, lostShare }>,
 *   warnings: string[]
 * }}
 *   `inCommon` = datos de la serie dentro de la ventana común; `missingInCommon` = instantes de la
 *   ventana común que tienen otras series (de su misma frecuencia) y esta no; `lostShare` =
 *   fracción de los datos de la serie que se pierde al quedarse con los instantes comunes.
 */
export function alignmentReport(list) {
  const items = Array.isArray(list) ? list : [];
  const warnings = [];
  const freqs = items.map((s) => ({ name: s.name ?? '', freq: s.freq ?? detectFreq(s.t).freq ?? null }));
  const known = freqs.filter((f) => f.freq);
  const distinct = [...new Set(freqs.map((f) => f.freq))];
  const sameFreq = items.length > 0 && distinct.length === 1 && distinct[0] !== null;
  let suggestedFreq = null;
  for (const f of known) if (suggestedFreq === null || FREQ_RANK[f.freq] > FREQ_RANK[suggestedFreq]) suggestedFreq = f.freq;
  // D y B juntas: la común es B (la serie diaria pierde los fines de semana).
  const report = {
    freqs, sameFreq, suggestedFreq, commonStart: null, commonEnd: null, commonCount: 0, unionCount: 0, perSeries: [], warnings,
  };
  if (items.length === 0) return report;

  let start = -Infinity;
  let end = Infinity;
  let anyEmpty = false;
  for (const s of items) {
    if (s.t.length === 0) { anyEmpty = true; continue; }
    if (s.t[0] > start) start = s.t[0];
    if (s.t[s.t.length - 1] < end) end = s.t[s.t.length - 1];
  }
  const overlap = !anyEmpty && start <= end;
  if (overlap) {
    report.commonStart = start;
    report.commonEnd = end;
  }
  const aligned = overlap ? alignSeries(items) : { t: new Float64Array(0) };
  report.commonCount = aligned.t.length;

  // Unión de instantes en la ventana común, por frecuencia.
  const unionByFreq = new Map();
  const unionAll = new Set();
  if (overlap) {
    items.forEach((s, i) => {
      const f = freqs[i].freq;
      let set = unionByFreq.get(f);
      if (!set) { set = new Set(); unionByFreq.set(f, set); }
      for (let k = 0; k < s.t.length; k++) {
        const v = s.t[k];
        if (v >= start && v <= end) { set.add(v); unionAll.add(v); }
      }
    });
  }
  report.unionCount = unionAll.size;
  items.forEach((s, i) => {
    const n = s.t.length;
    const inCommon = overlap ? countInRange(s.t, start, end) : 0;
    const union = overlap ? (unionByFreq.get(freqs[i].freq)?.size ?? 0) : 0;
    report.perSeries.push({
      name: s.name ?? '',
      start: n ? s.t[0] : null,
      end: n ? s.t[n - 1] : null,
      n,
      inCommon,
      missingInCommon: Math.max(union - inCommon, 0),
      lostShare: n ? 1 - report.commonCount / n : 0,
    });
  });

  if (items.length < 2) return report;
  if (anyEmpty) warnings.push('Alguna serie está vacía: no hay nada que alinear.');
  else if (!overlap) warnings.push('Las series no coinciden en el tiempo: no hay ningún periodo en el que todas tengan datos, así que no se puede estimar su correlación.');
  if (!sameFreq && known.length > 0) {
    const labels = [...new Set(known.map((f) => freqLabel(f.freq)))];
    const onlyDB = distinct.every((f) => f === 'D' || f === 'B');
    if (onlyDB) {
      warnings.push('Unas series tienen datos todos los días y otras solo en días laborables: al alinearlas solo quedan los días laborables. Puedes convertir las diarias a días laborables para tratarlas igual.');
    } else if (labels.length > 1) {
      warnings.push(`Las series tienen frecuencias distintas (${labels.join(', ')}). Para modelar su dependencia hay que llevarlas a la misma: agrega las más finas a frecuencia ${freqLabel(suggestedFreq)}.`);
    }
    if (freqs.some((f) => !f.freq)) warnings.push('No se ha reconocido la frecuencia de alguna serie: revísala antes de combinarla con las demás.');
  }
  if (overlap) {
    if (report.commonCount === 0) warnings.push('Aunque los periodos se solapan, ninguna marca de tiempo coincide exactamente entre todas las series (revisa las frecuencias y las horas).');
    else if (report.commonCount < 30) warnings.push(`Solo hay ${plural(report.commonCount, 'observación común', 'observaciones comunes')} entre todas las series: la correlación estimada será muy poco fiable.`);
    else if (report.commonCount < 100) warnings.push(`Hay ${fmtInt(report.commonCount)} observaciones comunes: la correlación se estimará con bastante incertidumbre.`);
    if (sameFreq && report.commonCount > 0) {
      for (const p of report.perSeries) {
        if (p.lostShare > 0.25) {
          warnings.push(`«${p.name}» pierde el ${Math.round(p.lostShare * 100)} % de sus datos al quedarse con el periodo común (${formatTime(start)} – ${formatTime(end)}).`);
        } else if (p.missingInCommon > 0 && p.missingInCommon > 0.02 * report.unionCount) {
          warnings.push(`A «${p.name}» le faltan ${plural(p.missingInCommon, 'dato', 'datos')} dentro del periodo común que otras series sí tienen.`);
        }
      }
    }
  }
  return report;
}
