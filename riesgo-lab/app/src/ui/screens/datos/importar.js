// Importación de históricos: lectura de archivos, propuesta de lectura y revisión antes de añadir
// las series al proyecto.
//
// Una revisión es un objeto inmutable (se sustituye entero en cada cambio):
//   review = { projectId, unify, files: [FileEntry] }
//   FileEntry = { key, name, ok, error?, kind, meta, sheets: [{ name, rows, hidden }], active: [índice de hoja],
//                 tables: { [índice de hoja]: Table } }
//   Table = { analysis, mapping, mappingTouched, opts, built, error, needsAxis, series: [Row] }
//   Row = { key, include, name, symbol, symbolBase, symbolTouched, unit, category, canBeNegative,
//           description, agg, toFreq, byClaude, series }      // series: la que devuelve buildSeries
//
// Exporta: readSources, pastedSource, emptyReview, appendFiles, stashReview, stashedReview,
//          sourceOf, listDetected, ImportReview.

import { html, useEffect, useMemo, useState } from '../../../../vendor/htm-preact.js';
import { FREQS, FREQ_ORDER } from '../../../engine/core/time.js';
import { readFiles, parsePasted } from '../../../io/parse.js';
import { analyzeTable, cellToString, DATE_FORMATS } from '../../../io/table.js';
import { buildSeries, resample } from '../../../io/series.js';
import { getState, logDecision, useStore } from '../../store.js';
import { addHistoricalVariables } from '../../actions.js';
import { suggestColumns } from '../../assistant.js';
import { claudeErrorMessage } from '../../platform.js';
import {
  Button, ChoiceList, Explain, Icon, Notice, NumberInput, Pill, RichText, Segmented, Select, Spinner, TextInput, Toggle, toast,
} from '../../components.js';
import { Sparkline } from '../../charts.js';
import { auto, int } from '../../fmt.js';
import { applyProjectFrequency } from './frecuencia.js';
import {
  AGG_HELP, AGG_OPTIONS, AGG_TEXT, CATEGORY_OPTIONS, coarsest, defaultAgg, freeSymbol, freqLow, freqName,
  fromDateInput, guessCategory, isFiner, nextPaint, periodText, symbolProblem, toDateInput,
} from './comun.js';

const MAX_SHEETS = 12;
const MAX_ACTIVE_SHEETS = 6;
const PREVIEW_ROWS = 5;
const PREVIEW_COLS = 12;
const BIG_TABLE = 20_000;

let seq = 0;

const DEFAULT_OPTS = { decimal: 'auto', dateFormat: 'auto', duplicates: 'mean', headerRow: null, start: null, freq: 'D' };

const CHECKLIST = `Un dato mal leído no da error: da una volatilidad falsa. Mira cuatro cosas en cada serie.

- **Los valores.** El rango (de… a…) tiene que ser del orden que esperas. Si un precio de 64,00 aparece como 6.400, el separador decimal está mal: corrígelo en «Corrige cómo se lee esta tabla».
- **Las fechas.** La primera y la última tienen que ser las del archivo. Si el día y el mes están cambiados, el periodo sale raro o con huecos enormes.
- **La hora.** Si el archivo trae la hora o el cuarto de hora en una columna aparte (1–24, 1–96), comprueba que la app la ha reconocido: la serie debe salir horaria o cuartohoraria, no diaria con duplicados.
- **La frecuencia.** Si un spot, que tiene precio los siete días, sale como «diaria (días laborables)», en el archivo faltan los fines de semana.`;

const NO_AXIS = 'Esta tabla no tiene columna de fechas. Indica en «Corregir la lectura» la fecha del primer dato y la frecuencia, y la app generará el eje temporal.';

// ── Lectura e interpretación ─────────────────────────────────────────────────

function cloneMapping(m) {
  return {
    dateCol: m.dateCol ?? null, hourCol: m.hourCol ?? null, quarterCol: m.quarterCol ?? null, timeCol: m.timeCol ?? null,
    dateParts: m.dateParts ? { ...m.dateParts } : null, valueCols: (m.valueCols || []).slice(),
    seriesCol: m.seriesCol ?? null, valueCol: m.valueCol ?? null,
  };
}

function rowKey(s) {
  return `${s.source?.column ?? ''}\u0001${s.source?.label ?? ''}`;
}

/** Frecuencia a la que agregar una serie de intervalos irregulares: la primera que cubre su paso mediano. */
function fallbackFreq(stats) {
  const step = stats?.medianStepMs;
  if (!Number.isFinite(step)) return null;
  for (const f of FREQ_ORDER) if (f !== 'B' && FREQS[f].ms >= step * 0.9) return f;
  return 'Y';
}

/** ¿Hay ya en el proyecto una variable cargada de este mismo archivo, hoja y columna? */
function alreadyLoaded(s, file, sheet) {
  const st = getState();
  if (!st.project) return false;
  const sheetName = file.kind === 'xlsx' ? sheet.name : null;
  for (const v of st.project.variables) {
    const src = st.series[v.seriesId]?.source;
    if (src && src.fileName === file.name && (src.sheet ?? null) === sheetName
      && (src.column ?? null) === (s.source?.column ?? null) && (src.label ?? null) === (s.source?.label ?? null)) return true;
  }
  return false;
}

function makeRow(s, file, sheet, old) {
  if (old) return { ...old, series: s, toFreq: s.freq ? null : (old.toFreq || fallbackFreq(s.stats)) };
  const category = guessCategory(s.name, s.unit, file.name);
  const dup = alreadyLoaded(s, file, sheet);
  return {
    key: rowKey(s), include: s.stats.n >= 3 && !dup, dup, name: s.name, symbol: s.symbol, symbolBase: s.symbol, symbolTouched: false,
    unit: s.unit || '', category, canBeNegative: s.stats.negatives > 0 || category === 'spread', description: '',
    agg: defaultAgg(category), toFreq: s.freq ? null : fallbackFreq(s.stats), byClaude: false, series: s,
  };
}

/** Interpreta una hoja: analiza (si hace falta), construye las series y conserva lo que el usuario ya editó. */
async function computeTable(file, sheetIndex, prev = null) {
  const sheet = file.sheets[sheetIndex];
  const opts = prev?.opts ? { ...DEFAULT_OPTS, ...prev.opts } : { ...DEFAULT_OPTS };
  const big = sheet.rows.length > BIG_TABLE;
  let analysis = prev?.analysis || null;
  let mapping = prev?.mapping || null;
  if (!analysis) {
    analysis = analyzeTable(sheet.rows, {
      delimiter: file.meta?.delimiter,
      numberFormat: opts.decimal === 'auto' ? undefined : { decimal: opts.decimal },
      headerRow: opts.headerRow === null ? undefined : opts.headerRow,
    });
    if (big) await nextPaint();
  }
  if (!mapping) mapping = cloneMapping(analysis.suggestion);
  let built = null;
  let error = null;
  const needsAxis = mapping.dateCol === null && !mapping.dateParts;
  if (analysis.rowCount === 0) error = 'La tabla no tiene filas de datos.';
  else if (needsAxis && !Number.isFinite(opts.start)) error = NO_AXIS;
  else {
    try {
      built = buildSeries(sheet.rows, mapping, {
        analysis, duplicates: opts.duplicates, delimiter: file.meta?.delimiter,
        fileName: file.name.replace(/^.*›\s*/, ''), sheetName: file.kind === 'xlsx' ? sheet.name : '',
        dateFormat: opts.dateFormat === 'auto' ? undefined : opts.dateFormat,
        numberFormat: opts.decimal === 'auto' ? undefined : { decimal: opts.decimal },
        start: needsAxis ? opts.start : undefined, freq: needsAxis ? opts.freq : undefined,
      });
    } catch (e) {
      error = e && e.message ? e.message : 'No se ha podido interpretar la tabla.';
    }
  }
  const old = new Map((prev?.series || []).map((r) => [r.key, r]));
  const series = (built?.series || []).map((s) => makeRow(s, file, sheet, old.get(rowKey(s))));
  if (built && series.length === 0 && !error) error = built.warnings[0] || 'No se ha encontrado ninguna serie en esta tabla.';
  return { analysis, mapping, mappingTouched: !!prev?.mappingTouched, opts, built, error, needsAxis, series };
}

async function prepareFile(r) {
  const key = `f${++seq}`;
  if (!r.ok) return { key, name: r.name, ok: false, error: r.error, kind: null, meta: {}, sheets: [], active: [], tables: {} };
  const file = { key, name: r.name, ok: true, error: null, kind: r.kind, meta: r.meta || {}, sheets: r.sheets, active: [], tables: {} };
  const candidates = [];
  for (let i = 0; i < file.sheets.length && candidates.length < MAX_SHEETS; i++) {
    if (file.sheets[i].rows.length > 0) candidates.push(i);
  }
  for (const i of candidates) {
    file.tables[i] = await computeTable(file, i);
    if (file.sheets[i].rows.length > 2000) await nextPaint();
  }
  const withSeries = candidates.filter((i) => !file.sheets[i].hidden && file.tables[i].series.length > 0);
  file.active = withSeries.length ? withSeries.slice(0, MAX_ACTIVE_SHEETS) : candidates.slice(0, 1);
  if (candidates.length === 0) { file.ok = false; file.error = 'El archivo no tiene ninguna tabla con datos.'; }
  return file;
}

/**
 * Lee e interpreta los archivos elegidos, de uno en uno y cediendo el hilo entre pasos para que
 * la pantalla siga viva. Devuelve las entradas listas para la revisión.
 */
export async function readSources(fileList, onProgress) {
  const list = Array.from(fileList || []);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const name = list[i]?.name || `Archivo ${i + 1}`;
    if (onProgress) onProgress({ label: `Leyendo ${name}…`, value: i / list.length });
    await nextPaint();
    const results = await readFiles([list[i]]);
    for (let k = 0; k < results.length; k++) {
      if (onProgress) onProgress({ label: `Interpretando ${results[k].name}…`, value: (i + (k + 1) / (results.length + 1)) / list.length });
      await nextPaint();
      out.push(await prepareFile(results[k]));
    }
  }
  if (onProgress) onProgress({ label: 'Listo', value: 1 });
  return out;
}

/** Tabla pegada desde el portapapeles → entrada de revisión. Lanza un error en castellano si no hay nada. */
export async function pastedSource(text) {
  const r = parsePasted(text);
  return prepareFile({ ok: true, name: 'Tabla pegada', kind: r.kind, sheets: r.sheets, meta: { ...r.meta, pasted: true } });
}

export function emptyReview(projectId) {
  return { projectId, unify: true, files: [] };
}

// La revisión en curso sobrevive a un cambio de pantalla (p. ej. ir a Aprender y volver).
let stash = null;
export function stashReview(review) { stash = review && review.files.length ? review : null; }
export function stashedReview(projectId) { return stash && stash.projectId === projectId ? stash : null; }

// ── Recorridos y símbolos ────────────────────────────────────────────────────

function activeTables(review) {
  const out = [];
  review.files.forEach((file, fi) => {
    if (!file.ok) return;
    for (const si of file.active) if (file.tables[si]) out.push({ file, fi, si, table: file.tables[si] });
  });
  return out;
}

function mapRows(review, fn) {
  let changed = false;
  const files = review.files.map((file) => {
    let fileChanged = false;
    const tables = {};
    for (const [si, table] of Object.entries(file.tables)) {
      const active = file.active.includes(Number(si));
      let tableChanged = false;
      const series = table.series.map((r) => {
        const n = fn(r, active);
        if (n !== r) tableChanged = true;
        return n;
      });
      tables[si] = tableChanged ? { ...table, series } : table;
      if (tableChanged) fileChanged = true;
    }
    if (fileChanged) changed = true;
    return fileChanged ? { ...file, tables } : file;
  });
  return changed ? { ...review, files } : review;
}

/** Da a cada serie un símbolo libre (los que el usuario ha escrito a mano no se tocan). */
function finalizeSymbols(review) {
  const taken = new Set();
  mapRows(review, (r, active) => { if (active && r.symbolTouched && r.include) taken.add(r.symbol.toLowerCase()); return r; });
  return mapRows(review, (r, active) => {
    if (r.symbolTouched || !active) return r;
    const sym = freeSymbol(r.symbolBase || r.name, taken);
    taken.add(sym.toLowerCase());
    return sym === r.symbol ? r : { ...r, symbol: sym };
  });
}

export function appendFiles(review, entries) {
  return finalizeSymbols({ ...review, files: [...review.files, ...entries] });
}

function replaceFile(review, key, fn) {
  return { ...review, files: review.files.map((f) => (f.key === key ? fn(f) : f)) };
}

// ── Frecuencia ───────────────────────────────────────────────────────────────

const effFreq = (r) => r.series.freq || r.toFreq || null;

/** Qué frecuencia tendrá el proyecto y qué series no encajan en ella. */
function frequencyPlan(review, projectFreq) {
  const rows = [];
  for (const { file, table } of activeTables(review)) {
    for (const r of table.series) if (r.include && effFreq(r)) rows.push({ row: r, file });
  }
  const target = projectFreq || coarsest(rows.map((x) => effFreq(x.row)));
  const finer = rows.filter((x) => effFreq(x.row) !== target && isFiner(effFreq(x.row), target));
  const coarser = rows.filter((x) => effFreq(x.row) !== target && !isFiner(effFreq(x.row), target));
  const tally = new Map();
  for (const x of rows) tally.set(effFreq(x.row), (tally.get(effFreq(x.row)) || 0) + 1);
  return { target, fixed: !!projectFreq, finer, coarser, mixed: finer.length + coarser.length > 0, tally, total: rows.length };
}

/** Frecuencia con la que la serie entrará en el proyecto. */
function finalFreq(row, plan, unify) {
  const eff = effFreq(row);
  if (unify && plan.target && eff !== plan.target && isFiner(eff, plan.target)) return plan.target;
  return eff;
}

function tallyText(tally) {
  const parts = [];
  for (const f of FREQ_ORDER) if (tally.has(f)) parts.push(`${int(tally.get(f))} ${freqLow(f)}`);
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
}

// ── Validación y confirmación ────────────────────────────────────────────────

function validate(review, projectSymbols) {
  const count = new Map();
  const tables = activeTables(review);
  for (const { table } of tables) for (const r of table.series) if (r.include) count.set(r.symbol.toLowerCase(), (count.get(r.symbol.toLowerCase()) || 0) + 1);
  const errors = new Map();
  let included = 0;
  let total = 0;
  for (const { table } of tables) {
    for (const r of table.series) {
      total++;
      if (!r.include) continue;
      included++;
      const e = {};
      if (!r.name.trim()) e.name = 'Ponle un nombre.';
      const taken = new Set(projectSymbols);
      if ((count.get(r.symbol.toLowerCase()) || 0) > 1) taken.add(r.symbol.toLowerCase());
      const sp = symbolProblem(r.symbol, taken);
      if (sp) e.symbol = sp;
      if (!effFreq(r)) e.freq = 'No se reconoce su frecuencia.';
      if (e.name || e.symbol || e.freq) errors.set(r, e);
    }
  }
  return { included, total, errors };
}

/** De dónde sale una serie y qué se hizo al leerla (se guarda con ella y lo enseña su ficha). */
export function sourceOf(file, sheet, table, src, resampled = null, now = Date.now()) {
  return {
    fileName: file.name, sheet: file.kind === 'xlsx' ? sheet.name : null, column: src.source?.column ?? null,
    ...(src.source?.label ? { label: src.source.label } : {}), importedAt: now,
    imported: {
      rows: src.stats.n, duplicates: src.stats.duplicates, missing: src.stats.missing, invalid: src.stats.invalid,
      duplicatesPolicy: table.opts.duplicates,
      fallDays: table.built?.info?.clockChange?.fallDays?.length || 0,
      springDays: table.built?.info?.clockChange?.springDays?.length || 0,
      resampled,
    },
  };
}

/** Todas las series que la app ha encontrado en unas entradas ya leídas (para sustituir los datos de una variable). */
export function listDetected(entries) {
  const out = [];
  for (const file of entries) {
    if (!file.ok) continue;
    for (const si of file.active) {
      const table = file.tables[si];
      if (!table) continue;
      for (const row of table.series) out.push({ file, sheet: file.sheets[si], table, row });
    }
  }
  return out;
}

/** Añade al proyecto las series marcadas. Devuelve { ids, resampled }. */
function commitReview(review, projectFreq) {
  const plan = frequencyPlan(review, projectFreq);
  const items = [];
  const notes = [];
  const now = Date.now();
  for (const { file, si, table } of activeTables(review)) {
    const sheet = file.sheets[si];
    for (const r of table.series) {
      if (!r.include) continue;
      const src = r.series;
      const to = finalFreq(r, plan, review.unify);
      let s = src;
      let resampled = null;
      if (to && to !== src.freq) {
        s = resample(src, to, r.agg);
        if (s.y.length < 3) {
          throw new Error(`«${r.name.trim()}» se quedaría con ${s.y.length === 1 ? '1 dato' : `${s.y.length} datos`} al agregarla a frecuencia ${freqLow(to)}. Desmárcala o elige añadirla como está.`);
        }
        resampled = { from: src.freq || null, to, agg: r.agg, before: src.y.length, after: s.y.length };
        notes.push({ index: items.length, name: r.name.trim(), ...resampled });
      }
      items.push({
        series: { t: s.t, y: s.y, freq: s.freq, source: sourceOf(file, sheet, table, src, resampled, now) },
        name: r.name.trim(), symbol: r.symbol, unit: r.unit.trim(), description: r.description.trim(),
        category: r.category, canBeNegative: r.canBeNegative,
      });
    }
  }
  const ids = addHistoricalVariables(items);
  // Primeros históricos del proyecto: su frecuencia pasa a ser la del proyecto (y la de las
  // variables sin histórico que ya hubiera).
  const finals = [...new Set(items.map((it) => it.series.freq))];
  if (!projectFreq && finals.length === 1) applyProjectFrequency(finals[0], 'Es la frecuencia de los históricos cargados.');
  for (const n of notes) {
    logDecision({
      scope: `variable:${ids[n.index]}`, key: 'datos',
      title: `«${n.name}» se agrega a frecuencia ${freqLow(n.to)} al cargarla`,
      detail: `${n.from ? `De ${freqLow(n.from)} a ${freqLow(n.to)}` : `A ${freqLow(n.to)}`} tomando ${AGG_TEXT[n.agg] || n.agg} de cada intervalo: de ${int(n.before)} a ${int(n.after)} datos.`,
    });
  }
  return { ids, resampled: notes.length };
}

// ── Textos ───────────────────────────────────────────────────────────────────

const DELIMITER_NAME = { ';': 'punto y coma', ',': 'coma', '\t': 'tabulador', '|': 'barra vertical' };

function colName(analysis, j) {
  return analysis.columns[j]?.name ?? `Columna ${j + 1}`;
}

/** Lo que la app ha entendido de la tabla, en una frase. */
function describeDetection(file, sheet, table) {
  const { analysis: a, mapping: m } = table;
  const parts = [];
  if (file.kind === 'xlsx') parts.push('Libro de Excel');
  else if (file.meta?.pasted) parts.push('Tabla pegada');
  else if (DELIMITER_NAME[file.meta?.delimiter]) parts.push(`Separador ${DELIMITER_NAME[file.meta.delimiter]}`);
  if (file.kind !== 'xlsx' && m.valueCols.length) parts.push(a.numberFormat.decimal === ',' ? 'coma decimal' : 'punto decimal');
  parts.push(a.headerRow >= 0 ? `cabecera en la fila ${a.headerRow + 1}` : 'sin fila de cabecera');
  if (m.dateCol !== null) {
    let d = `fechas en la columna «${colName(a, m.dateCol)}»`;
    if (m.hourCol !== null) d += ` con horas en «${colName(a, m.hourCol)}»`;
    else if (m.quarterCol !== null) d += ` con cuartos de hora en «${colName(a, m.quarterCol)}»`;
    else if (m.timeCol !== null) d += ` con la hora en «${colName(a, m.timeCol)}»`;
    parts.push(d);
  } else if (m.dateParts) parts.push('fecha repartida en columnas de año, mes y día');
  else parts.push('sin columna de fechas');
  if (m.seriesCol !== null) parts.push(`una serie por cada valor de «${colName(a, m.seriesCol)}»`);
  else parts.push(`${m.valueCols.length} ${m.valueCols.length === 1 ? 'columna de valores' : 'columnas de valores'}`);
  if (file.meta?.encoding === 'windows-1252') parts.push('codificación Windows-1252');
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function roleOf(mapping, j) {
  if (j === mapping.dateCol) return 'fecha';
  if (mapping.dateParts && [mapping.dateParts.yearCol, mapping.dateParts.monthCol, mapping.dateParts.dayCol].includes(j)) return 'fecha';
  if (j === mapping.hourCol || j === mapping.timeCol) return 'hora';
  if (j === mapping.quarterCol) return 'cuarto';
  if (j === mapping.seriesCol) return 'serie';
  if (mapping.seriesCol !== null ? j === mapping.valueCol : mapping.valueCols.includes(j)) return 'valor';
  return null;
}

// ── Vista previa ─────────────────────────────────────────────────────────────

function Preview({ table, sheet }) {
  const { analysis, mapping } = table;
  const rows = useMemo(() => {
    const out = [];
    for (let i = analysis.dataStart; i < sheet.rows.length && out.length < PREVIEW_ROWS; i++) {
      const r = sheet.rows[i];
      if (r && r.some((c) => c !== null && c !== undefined && String(typeof c === 'object' ? 'x' : c).trim() !== '')) out.push({ i, r });
    }
    return out;
  }, [sheet.rows, analysis.dataStart]);
  const cols = analysis.columns.slice(0, PREVIEW_COLS);
  const more = analysis.columns.length - cols.length;
  return html`<div class="imp-preview">
    <div class="table-wrap">
      <table class="table dense">
        <caption class="sr-only">Primeras filas de la tabla, con el papel de cada columna</caption>
        <thead><tr>
          <th scope="col" class="num">fila</th>
          ${cols.map((c) => {
            const role = roleOf(mapping, c.index);
            return html`<th scope="col" class=${role ? '' : 'imp-off'}><span class="imp-col">${c.name}</span>
              <span class=${`imp-role${role ? ` is-${role}` : ''}`}>${role || 'no se usa'}</span></th>`;
          })}
        </tr></thead>
        <tbody>${rows.map(({ i, r }) => html`<tr>
          <td class="num faint">${i + 1}</td>
          ${cols.map((c) => {
            const role = roleOf(mapping, c.index);
            return html`<td class=${`${role === 'valor' ? 'num' : 'imp-cell'}${role ? '' : ' imp-off'}`}>${cellToString(r[c.index])}</td>`;
          })}
        </tr>`)}</tbody>
      </table>
    </div>
    <p class="tiny faint">Primeras ${rows.length} filas de ${int(analysis.rowCount)}${more > 0 ? ` · se muestran ${cols.length} de ${analysis.columns.length} columnas` : ''}. Los valores aparecen tal como están escritos en el archivo.</p>
  </div>`;
}

// ── Corregir la lectura ──────────────────────────────────────────────────────

function Corrections({ idp, file, table, onRebuild, open }) {
  const { analysis: a, mapping: m, opts } = table;
  const [isOpen, setIsOpen] = useState(!!open);
  useEffect(() => { if (open) setIsOpen(true); }, [open]);
  const colOpts = a.columns.filter((c) => c.type !== 'empty').map((c) => ({
    value: String(c.index), label: `«${c.name.length > 36 ? `${c.name.slice(0, 35)}…` : c.name}»${c.sample?.[0] ? ` · p. ej. ${String(c.sample[0]).slice(0, 18)}` : ''}`,
  }));
  const dateValue = m.dateParts ? 'parts' : m.dateCol === null ? 'none' : String(m.dateCol);
  const subCol = m.hourCol ?? m.quarterCol ?? m.timeCol;
  const subKind = m.hourCol !== null ? 'hour' : m.quarterCol !== null ? 'quarter' : m.timeCol !== null ? 'time' : 'hour';
  const long = m.seriesCol !== null;
  const usedTime = new Set([m.dateCol, m.hourCol, m.quarterCol, m.timeCol].filter((x) => x !== null));
  if (m.dateParts) for (const k of [m.dateParts.yearCol, m.dateParts.monthCol, m.dateParts.dayCol]) if (k !== null && k !== undefined) usedTime.add(k);
  const dateCol = m.dateCol !== null ? a.columns[m.dateCol] : null;
  const detectedFmt = DATE_FORMATS.find((f) => f.id === dateCol?.dateFormat);
  const excelDates = dateCol?.dateFormat === 'excel' && file.kind === 'xlsx';

  const setMap = (patch) => onRebuild({ mapping: patch });
  const setDate = (v) => {
    if (v === 'none') setMap({ dateCol: null, dateParts: null, hourCol: null, quarterCol: null, timeCol: null });
    else if (v === 'parts') setMap({ dateCol: null, dateParts: a.suggestion.dateParts });
    else setMap({ dateCol: Number(v), dateParts: null, valueCols: m.valueCols.filter((c) => c !== Number(v)) });
  };
  const subPatch = (col, kind) => ({
    hourCol: kind === 'hour' ? col : null, quarterCol: kind === 'quarter' ? col : null, timeCol: kind === 'time' ? col : null,
    valueCols: m.valueCols.filter((c) => c !== col),
  });
  const setSub = (v) => {
    if (v === 'none') { setMap({ hourCol: null, quarterCol: null, timeCol: null }); return; }
    const col = Number(v);
    const type = a.columns[col]?.type;
    setMap(subPatch(col, type === 'quarter' ? 'quarter' : type === 'time' ? 'time' : subCol !== null && subCol !== undefined ? subKind : 'hour'));
  };
  const toggleValue = (j, on) => {
    const set = new Set(m.valueCols);
    if (on) set.add(j); else set.delete(j);
    setMap({ valueCols: [...set].sort((x, y) => x - y) });
  };
  const setLayout = (v) => {
    if (v === 'long') {
      const text = a.columns.find((c) => c.type === 'text' && !usedTime.has(c.index));
      const seriesCol = a.suggestion.seriesCol ?? text?.index ?? a.columns.find((c) => !usedTime.has(c.index))?.index ?? null;
      const valueCol = a.suggestion.valueCol ?? m.valueCols.find((c) => c !== seriesCol) ?? a.columns.find((c) => c.type === 'number' && !usedTime.has(c.index) && c.index !== seriesCol)?.index ?? null;
      if (seriesCol === null || valueCol === null) { toast('Para la disposición larga hacen falta una columna con el nombre de la serie y otra con el valor.', 'critical'); return; }
      setMap({ seriesCol, valueCol, valueCols: [valueCol] });
    } else {
      setMap({ seriesCol: null, valueCol: null, valueCols: a.suggestion.seriesCol === null ? a.suggestion.valueCols.slice() : a.columns.filter((c) => c.type === 'number' && !usedTime.has(c.index)).map((c) => c.index) });
    }
  };
  const valueCandidates = a.columns.filter((c) => c.type !== 'empty' && !usedTime.has(c.index));

  return html`<details class="explain imp-fix" open=${isOpen} onToggle=${(e) => setIsOpen(e.currentTarget.open)}>
    <summary>¿No es así? Corrige cómo se lee esta tabla</summary>
    <div class="imp-fix-body">
      <p class="small muted">Cada cambio vuelve a leer la tabla y actualiza las series de abajo. Lo que ya hayas escrito en ellas se conserva.</p>
      <div class="imp-fix-grid">
        <${Select} id=${`${idp}-fecha`} label="Columna de fecha" value=${dateValue} onChange=${setDate}
          options=${[...colOpts, ...(a.suggestion.dateParts ? [{ value: 'parts', label: 'Año, mes y día en columnas separadas' }] : []), { value: 'none', label: 'No hay columna de fecha' }]} />
        ${m.dateCol !== null ? html`<${Select} id=${`${idp}-hora`} label="Hora o cuarto de hora en otra columna"
          value=${subCol === null || subCol === undefined ? 'none' : String(subCol)} onChange=${setSub}
          options=${[{ value: 'none', label: 'No: la hora, si la hay, va dentro de la fecha' }, ...colOpts.filter((o) => Number(o.value) !== m.dateCol)]} />` : null}
        ${m.dateCol !== null && subCol !== null && subCol !== undefined ? html`<div id=${`${idp}-hora-tipo`}><${Segmented} label="Esa columna contiene" value=${subKind}
          onChange=${(k) => setMap(subPatch(subCol, k))}
          options=${[{ value: 'hour', label: 'Hora (1–24 o 0–23)' }, { value: 'quarter', label: 'Cuarto de hora (1–96)' }, { value: 'time', label: 'Hora de reloj (13:00)' }]} /></div>` : null}
        ${m.dateCol !== null && !excelDates ? html`<${Select} id=${`${idp}-formato-fecha`} label="Orden de las fechas" value=${opts.dateFormat}
          onChange=${(v) => onRebuild({ opts: { dateFormat: v } })}
          hint="Si el día y el mes se confunden (03/04 ¿es 3 de abril o 4 de marzo?), fíjalo aquí."
          options=${[
            { value: 'auto', label: `Automático${detectedFmt ? `: ${detectedFmt.label}` : ''}` },
            ...DATE_FORMATS.filter((f) => !['excel', 'unix-s', 'unix-ms'].includes(f.id)).map((f) => ({ value: f.id, label: `${f.label} · ${f.example.split(' · ')[0]}` })),
          ]} />` : null}
        ${file.kind !== 'xlsx' ? html`<${Select} id=${`${idp}-decimal`} label="Separador decimal" value=${opts.decimal}
          onChange=${(v) => onRebuild({ opts: { decimal: v }, reanalyze: true })}
          options=${[
            { value: 'auto', label: `Automático: ${a.numberFormat.decimal === ',' ? 'coma' : 'punto'}` },
            { value: ',', label: 'Coma · 1.234,5' }, { value: '.', label: 'Punto · 1,234.5' },
          ]} />` : null}
        <${Select} id=${`${idp}-duplicados`} label="Si una fecha se repite" value=${opts.duplicates}
          onChange=${(v) => onRebuild({ opts: { duplicates: v } })}
          options=${[{ value: 'mean', label: 'Tomar la media de los valores' }, { value: 'last', label: 'Quedarse con el último' }, { value: 'first', label: 'Quedarse con el primero' }]} />
        <${NumberInput} id=${`${idp}-cabecera`} label="Fila de la cabecera" value=${a.headerRow + 1} integer min=${0} max=${500}
          hint="0 si la tabla no tiene cabecera." onChange=${(v) => onRebuild({ opts: { headerRow: v - 1 }, reanalyze: true, resetMapping: true })} />
        <${Select} id=${`${idp}-disposicion`} label="Disposición" value=${long ? 'long' : 'wide'} onChange=${setLayout}
          options=${[{ value: 'wide', label: 'Ancha: una columna por serie' }, { value: 'long', label: 'Larga: una columna nombra la serie y otra da el valor' }]} />
        ${long ? html`<${Select} id=${`${idp}-col-serie`} label="Columna con el nombre de la serie" value=${String(m.seriesCol)}
          onChange=${(v) => setMap({ seriesCol: Number(v) })} options=${colOpts.filter((o) => !usedTime.has(Number(o.value)))} />` : null}
        ${long ? html`<${Select} id=${`${idp}-col-valor`} label="Columna con el valor" value=${String(m.valueCol)}
          onChange=${(v) => setMap({ valueCol: Number(v), valueCols: [Number(v)] })} options=${colOpts.filter((o) => !usedTime.has(Number(o.value)) && Number(o.value) !== m.seriesCol)} />` : null}
        ${table.needsAxis ? html`<div class="field"><label for=${`${idp}-inicio`}>Fecha del primer dato</label>
          <input id=${`${idp}-inicio`} class="input" type="date" value=${toDateInput(opts.start)}
            onChange=${(e) => { const ms = fromDateInput(e.target.value); if (ms !== null) onRebuild({ opts: { start: ms } }); }} />
          <div class="field-hint">Cada fila ocupará un paso a partir de esta fecha.</div></div>` : null}
        ${table.needsAxis ? html`<${Select} id=${`${idp}-frecuencia`} label="Frecuencia de los datos" value=${opts.freq}
          onChange=${(v) => onRebuild({ opts: { freq: v } })} options=${FREQ_ORDER.map((f) => ({ value: f, label: FREQS[f].label }))} />` : null}
      </div>
      ${!long ? html`<fieldset class="imp-cols">
        <legend>Columnas de valores (una serie por columna)</legend>
        <div class="imp-cols-list">
          ${valueCandidates.map((c) => html`<label class="imp-colcheck" for=${`${idp}-valor-${c.index}`}>
            <input id=${`${idp}-valor-${c.index}`} type="checkbox" checked=${m.valueCols.includes(c.index)}
              onChange=${(e) => toggleValue(c.index, e.target.checked)} />
            <span>${c.name}</span>${c.type !== 'number' ? html`<span class="tiny faint">${c.type === 'text' ? 'texto' : 'no numérica'}</span>` : null}
          </label>`)}
        </div>
      </fieldset>` : null}
    </div>
  </details>`;
}

// ── Una serie detectada ──────────────────────────────────────────────────────

function SeriesItem({ idp, row, error, plan, unify, onPatch }) {
  const s = row.series;
  const to = finalFreq(row, plan, unify);
  const willResample = row.include && to && to !== s.freq;
  const after = useMemo(() => {
    if (!willResample) return null;
    try { return resample(s, to, row.agg).y.length; } catch { return null; }
  }, [s, to, row.agg, willResample]);
  const tooShort = s.stats.n < 3;
  const off = plan.target && effFreq(row) && effFreq(row) !== plan.target && !willResample;
  const origin = s.source?.label ? `Serie «${s.source.label}»` : `Columna «${s.source?.column || s.name}»`;
  return html`<li class=${`imp-serie${row.include ? '' : ' is-off'}`} data-n=${s.stats.n} data-freq=${s.freq || ''} data-symbol=${row.symbol}>
    <div class="imp-serie-head">
      <label class="imp-inc" for=${`${idp}-incluir`}>
        <input id=${`${idp}-incluir`} type="checkbox" checked=${row.include} disabled=${tooShort}
          onChange=${(e) => onPatch({ include: e.target.checked })} />
        <span class="imp-origin">${origin}</span>
      </label>
      <${Sparkline} y=${s.y} width=${132} height=${34} ariaLabel=${row.name} />
    </div>
    <div class="imp-facts">
      <span class="num"><strong>${int(s.stats.n)}</strong> datos</span>
      <span class="num">${periodText(s.stats.start, s.stats.end, s.freq)}</span>
      <span class="num">de ${auto(s.stats.min)} a ${auto(s.stats.max)}${row.unit ? ` ${row.unit}` : ''}</span>
      <${Pill} tone=${s.freq ? (off ? 'warn' : 'neutral') : 'warn'} icon=${s.freq && !off ? false : 'warn'}>${freqName(s.freq)}<//>
      ${row.dup ? html`<${Pill} tone="warn">ya está en el proyecto<//>` : null}
      ${willResample ? html`<${Pill} tone=${after !== null && after < 3 ? 'critical' : 'info'} icon=${after !== null && after < 3 ? 'alert' : 'refresh'}>${after !== null && after < 3
        ? `agregada a ${freqLow(to)} se quedaría con ${after === 1 ? '1 dato' : `${int(after)} datos`}`
        : `se agregará a ${freqLow(to)}${after !== null ? `: ${int(after)} datos` : ''}`}<//>` : null}
      ${row.byClaude ? html`<${Pill} tone="info" icon="spark">propuesto por Claude<//>` : null}
      ${tooShort ? html`<${Pill} tone="critical">menos de 3 datos: no se puede usar<//>` : null}
    </div>
    ${row.dup ? html`<p class="small muted">${row.include ? 'Se añadirá otra vez, como variable nueva.' : 'La hemos dejado sin marcar para no duplicarla.'} Para actualizar la que ya tienes, usa «Sustituir los datos» en su ficha.</p>` : null}
    ${row.include ? html`<div class="imp-fields">
      <${TextInput} id=${`${idp}-name`} label="Nombre" value=${row.name} maxLength=${60} error=${error?.name}
        onInput=${(v) => onPatch({ name: v })} />
      <${TextInput} id=${`${idp}-symbol`} label="Símbolo" mono value=${row.symbol} maxLength=${28} error=${error?.symbol}
        onInput=${(v) => onPatch({ symbol: v.trim(), symbolTouched: true })} />
      <${TextInput} id=${`${idp}-unit`} label="Unidad" value=${row.unit} maxLength=${16} placeholder="€/MWh"
        onInput=${(v) => onPatch({ unit: v })} />
      <${Select} id=${`${idp}-category`} label="Naturaleza" value=${row.category} options=${CATEGORY_OPTIONS}
        onChange=${(v) => onPatch({ category: v, ...(row.agg === defaultAgg(row.category) ? { agg: defaultAgg(v) } : {}) })} />
      <div class="imp-neg"><${Toggle} id=${`${idp}-negativa`} checked=${row.canBeNegative} label="Puede ser negativa"
        onChange=${(v) => onPatch({ canBeNegative: v })} />
        <span class="tiny faint">${s.stats.negatives > 0 ? `${int(s.stats.negatives)} datos negativos` : s.stats.zeros > 0 ? `sin negativos, ${int(s.stats.zeros)} ceros` : 'sin negativos ni ceros'}</span></div>
      ${row.description || row.byClaude ? html`<div class="imp-desc"><${TextInput} id=${`${idp}-desc`} label="Descripción" value=${row.description} maxLength=${200}
        onInput=${(v) => onPatch({ description: v })} /></div>` : null}
      ${!s.freq ? html`<div class="imp-desc"><${Select} id=${`${idp}-agregar`} label="Sus intervalos son irregulares: agregar a frecuencia"
        value=${row.toFreq || ''} onChange=${(v) => onPatch({ toFreq: v })}
        hint="Sin una frecuencia regular no se puede modelizar. Cada intervalo se resume en un dato."
        options=${FREQ_ORDER.filter((f) => f !== 'B' && FREQS[f].ms >= (s.stats.medianStepMs || 0) * 0.9).map((f) => ({ value: f, label: FREQS[f].label }))} /></div>` : null}
    </div>` : null}
  </li>`;
}

// ── Una tabla (archivo u hoja) ───────────────────────────────────────────────

function TableBlock({ file, fi, si, table, busy, plan, unify, errors, claude, onRebuild, onPatchRow, onPatchRows }) {
  const sheet = file.sheets[si];
  const idp = `imp-${fi}-${si}`;
  const [ai, setAi] = useState({ busy: false, error: null });
  const warnings = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const w of [...(table.analysis.warnings || []), ...(table.built?.warnings || [])]) {
      if (!seen.has(w) && w !== table.error) { seen.add(w); out.push(w); }
    }
    return out;
  }, [table.analysis, table.built, table.error]);
  const [allWarnings, setAllWarnings] = useState(false);
  const shown = allWarnings ? warnings : warnings.slice(0, 4);

  const interpret = async () => {
    setAi({ busy: true, error: null });
    try {
      const out = await suggestColumns({
        fileName: file.name, sheet: file.kind === 'xlsx' ? sheet.name : null,
        columns: table.series.map((r, i) => ({
          index: i, header: r.series.source?.label ? `${r.series.source.label} (${r.series.source.column})` : (r.series.source?.column || r.name),
          sample: Array.from(r.series.y.subarray(0, 5), (v) => auto(v)),
        })),
      });
      const list = Array.isArray(out) ? out : Array.isArray(out?.columns) ? out.columns : [];
      const cats = new Set(CATEGORY_OPTIONS.map((c) => c.value));
      const patches = table.series.map((r, i) => {
        const o = list.find((x) => Number(x?.column) === i) || list[i];
        if (!o || typeof o !== 'object') return null;
        const p = { byClaude: true };
        if (typeof o.name === 'string' && o.name.trim()) p.name = o.name.trim().slice(0, 60);
        if (typeof o.symbol === 'string' && o.symbol.trim()) p.symbolProposed = o.symbol.trim();
        if (typeof o.unit === 'string') p.unit = o.unit.trim().slice(0, 16) || r.unit;
        if (cats.has(o.category)) p.category = o.category;
        if (typeof o.canBeNegative === 'boolean') p.canBeNegative = o.canBeNegative || r.series.stats.negatives > 0;
        if (typeof o.description === 'string') p.description = o.description.trim().slice(0, 200);
        return p;
      });
      if (!patches.some(Boolean)) throw new Error('Claude no ha devuelto una propuesta utilizable. Puedes rellenar los campos a mano.');
      onPatchRows(patches);
      setAi({ busy: false, error: null });
      toast('Claude ha propuesto nombres, unidades y naturaleza. Revísalos: puedes cambiar cualquiera.');
    } catch (e) {
      setAi({ busy: false, error: e && e.code ? claudeErrorMessage(e) : (e?.message || claudeErrorMessage(e)) });
    }
  };

  return html`<div class="imp-table" id=${idp}>
    ${file.sheets.length > 1 ? html`<h4 class="imp-sheet-title"><${Icon} name="table" size=${14} /> Hoja «${sheet.name}»</h4>` : null}
    <p class="imp-detected"><span class="imp-detected-icon"><${Icon} name="check" size=${14} /></span><span>${describeDetection(file, sheet, table)}.</span></p>
    ${table.error ? html`<${Notice} tone=${table.needsAxis ? 'warn' : 'critical'}>${table.error}<//>` : null}
    ${warnings.length ? html`<div class="imp-warnings">
      <ul>${shown.map((w) => html`<li><${Icon} name="info" size=${13} /><span>${w}</span></li>`)}</ul>
      ${warnings.length > shown.length ? html`<${Button} small variant="ghost" onClick=${() => setAllWarnings(true)}>${warnings.length - shown.length === 1 ? 'Ver 1 aviso más' : `Ver ${warnings.length - shown.length} avisos más`}<//>` : null}
    </div>` : null}
    <${Preview} table=${table} sheet=${sheet} />
    <${Corrections} idp=${idp} file=${file} table=${table} onRebuild=${onRebuild} open=${!!table.error || table.series.length === 0} />
    ${busy ? html`<${Spinner} label="Leyendo la tabla otra vez…" />` : null}
    ${table.series.length ? html`<p class="small muted imp-series-note">${table.series.length === 1 ? '1 serie detectada' : `${table.series.length} series detectadas`}. Desmarca lo que no quieras añadir.
      El <strong>símbolo</strong> será el nombre de su columna en los datos, el código Python y el informe: letras, números y guion bajo.</p>` : null}
    ${table.series.length ? html`<ul class="imp-series" aria-label="Series detectadas">
      ${table.series.map((r, ri) => html`<${SeriesItem} key=${r.key} idp=${`${idp}-s${ri}`} row=${r} error=${errors.get(r)} plan=${plan} unify=${unify}
        onPatch=${(patch) => onPatchRow(r.key, patch)} />`)}
    </ul>` : null}
    ${claude !== false && table.series.length ? html`<div class="row tight">
      <${Button} small variant="claude" icon="spark" busy=${ai.busy} onClick=${interpret}>Interpretar las columnas con Claude<//>
      <span class="small muted">Propone nombre, símbolo, unidad y naturaleza a partir de las cabeceras. Tú decides.</span>
    </div>` : null}
    ${ai.error ? html`<${Notice} tone="warn">${ai.error}<//>` : null}
  </div>`;
}

function FileBlock({ file, fi, busyKey, plan, unify, errors, claude, onRemove, onToggleSheet, onRebuild, onPatchRow, onPatchRows }) {
  const nRows = file.ok ? file.active.reduce((a, si) => a + (file.tables[si]?.analysis.rowCount || 0), 0) : 0;
  const sheetList = file.ok ? file.sheets.map((sh, i) => ({ sh, i })).filter(({ sh, i }) => sh.rows.length > 0 && i < 40) : [];
  return html`<section class="imp-file" aria-label=${`Archivo ${file.name}`}>
    <header class="imp-file-head">
      <span class=${`imp-file-icon${file.ok ? '' : ' is-bad'}`}><${Icon} name=${file.ok ? 'doc' : 'alert'} /></span>
      <div class="imp-file-titles"><strong>${file.name}</strong>
        ${file.ok ? html`<span class="small muted">${int(nRows)} filas de datos</span>` : null}</div>
      <${Button} small variant="ghost" icon="x" title=${`Quitar ${file.name} de la revisión`} onClick=${onRemove} />
    </header>
    ${!file.ok ? html`<${Notice} tone="critical">${file.error} <span class="muted">Los demás archivos no se ven afectados.</span><//>` : null}
    ${sheetList.length > 1 ? html`<div class="imp-sheets" role="group" aria-label="Hojas del libro">
      <span class="small muted">Hojas que se leen:</span>
      ${sheetList.map(({ sh, i }) => html`<button type="button" class="chip" aria-pressed=${String(file.active.includes(i))}
        onClick=${() => onToggleSheet(i)}>${sh.name}${sh.hidden ? ' (oculta)' : ''}</button>`)}
    </div>` : null}
    ${file.ok ? file.active.map((si) => (file.tables[si] ? html`<${TableBlock} key=${si} file=${file} fi=${fi} si=${si} table=${file.tables[si]}
      busy=${busyKey === `${file.key}:${si}`} plan=${plan} unify=${unify} errors=${errors} claude=${claude}
      onRebuild=${(change) => onRebuild(si, change)} onPatchRow=${(key, patch) => onPatchRow(si, key, patch)}
      onPatchRows=${(patches) => onPatchRows(si, patches)} />` : html`<${Spinner} key=${si} label="Leyendo la hoja…" />`)) : null}
  </section>`;
}

// ── Una sola frecuencia (al importar) ────────────────────────────────────────

function FrequencyBlock({ plan, unify, onUnify, onAgg }) {
  if (!plan.mixed || !plan.target) return null;
  const target = plan.target;
  const onlyWeekends = plan.finer.length > 0 && plan.finer.every((x) => effFreq(x.row) === 'D') && target === 'B';
  return html`<section class="imp-freq" id="imp-frecuencia" aria-label="Una sola frecuencia">
    <div class="imp-freq-head"><span class="recommend-tag">Decisión</span><strong>Una sola frecuencia</strong></div>
    <p class="dprose">${plan.fixed
      ? html`El proyecto trabaja en frecuencia <strong>${freqLow(target)}</strong> y algunas de estas series tienen otra (${tallyText(plan.tally)}). Todas las variables avanzan con el mismo paso, que será el de las trayectorias.`
      : html`Vas a añadir series de frecuencias distintas: ${tallyText(plan.tally)}. El proyecto trabaja con una sola, que será la granularidad de las trayectorias. Una serie no se puede afinar, así que la común es la más gruesa: <strong>${freqLow(target)}</strong>.`}</p>
    ${plan.finer.length ? html`<${ChoiceList} ariaLabel="Qué hacer con las series más finas" value=${unify ? 'unify' : 'keep'} onChange=${(v) => onUnify(v === 'unify')}
      options=${[
        { value: 'unify', title: `Agregar las más finas a ${freqLow(target)}`, badge: html`<${Pill} tone="info" icon=${false}>recomendado<//>`,
          text: onlyWeekends ? 'Se descartan los sábados y domingos de las series diarias; el resto no cambia.' : `Cada intervalo (${FREQS[target].unit}) se resume en un dato. Abajo eliges cómo.` },
        { value: 'keep', title: 'Añadirlas como están y decidirlo después',
          text: 'El proyecto quedará con frecuencias mezcladas. Te lo recordaremos en «Una sola frecuencia», donde se resuelve igual.' },
      ]} />` : null}
    ${unify && plan.finer.length && !onlyWeekends ? html`<div class="imp-freq-rows">
      ${plan.finer.map((x, i) => html`<div class="imp-freq-row" key=${x.row.key + i}>
        <span><strong>${x.row.name || x.row.symbol}</strong> <span class="muted small">${freqLow(effFreq(x.row))} → ${freqLow(target)}</span></span>
        <div id=${`imp-agg-${i}`}><${Segmented} ariaLabel=${`Cómo agregar ${x.row.name}`} value=${x.row.agg} onChange=${(v) => onAgg(x.row, v)} options=${AGG_OPTIONS} /></div>
      </div>`)}
      <${RichText} class="small" text=${AGG_HELP} />
    </div>` : null}
    ${plan.coarser.length ? html`<${Notice} tone="warn">${plan.coarser.map((x) => `«${x.row.name}» (${freqLow(effFreq(x.row))})`).join(', ')}
      ${plan.coarser.length === 1 ? ' es más gruesa' : ' son más gruesas'} que la frecuencia del proyecto y no se ${plan.coarser.length === 1 ? 'puede' : 'pueden'} afinar.
      Si ${plan.coarser.length === 1 ? 'la añades' : 'las añades'}, después habrá que llevar las demás variables a su frecuencia (te lo propondremos en «Una sola frecuencia»). Si no, desmárca${plan.coarser.length === 1 ? 'la' : 'las'}.<//>` : null}
  </section>`;
}

// ── La revisión completa ─────────────────────────────────────────────────────

/**
 * Panel de revisión. props:
 *   review, onChange(review | (prev) => review), onClose() (descartar), onDone({ ids, resampled }), onAddFiles()
 */
export function ImportReview({ review, onChange, onClose, onDone, onAddFiles, reading }) {
  const { projectFreq, symbolsKey, claude } = useStore((s) => ({
    // La frecuencia del proyecto solo manda si ya hay históricos: la de un proyecto que solo tiene
    // variables sin histórico se elige a mano y cede ante la de los datos que se carguen.
    projectFreq: s.project && s.project.variables.some((v) => v.kind === 'historical' && s.series[v.seriesId]) ? s.project.settings.freq : null,
    symbolsKey: s.project ? s.project.variables.map((v) => v.symbol.toLowerCase()).join('|') : '',
    claude: s.caps.claude,
  }));
  const [busyKey, setBusyKey] = useState(null);
  const [saving, setSaving] = useState(false);
  const projectSymbols = useMemo(() => new Set(symbolsKey ? symbolsKey.split('|') : []), [symbolsKey]);
  const plan = useMemo(() => frequencyPlan(review, projectFreq), [review, projectFreq]);
  const check = useMemo(() => validate(review, projectSymbols), [review, projectSymbols]);
  const failed = review.files.filter((f) => !f.ok).length;

  const patchRow = (fileKey, si, key, patch) => onChange((prev) => {
    const next = replaceFile(prev, fileKey, (f) => ({ ...f, tables: { ...f.tables, [si]: { ...f.tables[si], series: f.tables[si].series.map((r) => {
      if (r.key !== key) return r;
      const n = { ...r, ...patch };
      if ('name' in patch && !n.symbolTouched) n.symbolBase = patch.name;
      return n;
    }) } } }));
    return 'name' in patch || 'symbol' in patch || 'include' in patch ? finalizeSymbols(next) : next;
  });
  // Propuestas de Claude para una tabla. Un símbolo propuesto se queda fijo (como si lo hubiera
  // escrito el usuario), pero antes se hace válido y único frente al resto de la revisión.
  const patchRows = (fileKey, si, patches) => onChange((prev) => {
    const taken = new Set();
    for (const { file, si: sj, table } of activeTables(prev)) {
      table.series.forEach((r, i) => {
        const replaced = file.key === fileKey && sj === si && patches[i] && patches[i].symbolProposed;
        if (r.symbolTouched && r.include && !replaced) taken.add(r.symbol.toLowerCase());
      });
    }
    return finalizeSymbols(replaceFile(prev, fileKey, (f) => ({
      ...f,
      tables: { ...f.tables, [si]: { ...f.tables[si], series: f.tables[si].series.map((r, i) => {
        const patch = patches[i];
        if (!patch) return r;
        const { symbolProposed, ...rest } = patch;
        const n = { ...r, ...rest };
        if (symbolProposed) {
          n.symbol = freeSymbol(symbolProposed, taken);
          n.symbolTouched = true;
          taken.add(n.symbol.toLowerCase());
        } else if (rest.name && !n.symbolTouched) n.symbolBase = rest.name;
        return n;
      }) } },
    })));
  });

  const rebuild = async (file, si, change) => {
    const key = `${file.key}:${si}`;
    setBusyKey(key);
    await nextPaint();
    try {
      const prev = file.tables[si];
      // Al volver a analizar (otro separador decimal, otra cabecera) se toma la nueva propuesta de
      // columnas, salvo que el usuario ya las hubiera elegido a mano.
      const resetMap = !!change.resetMapping || (!!change.reanalyze && !prev.mappingTouched);
      const table = await computeTable(file, si, {
        opts: { ...prev.opts, ...(change.opts || {}) },
        mapping: resetMap ? null : { ...prev.mapping, ...(change.mapping || {}) },
        analysis: change.reanalyze ? null : prev.analysis,
        series: prev.series,
        mappingTouched: resetMap ? false : prev.mappingTouched || !!change.mapping,
      });
      onChange((cur) => finalizeSymbols(replaceFile(cur, file.key, (f) => ({ ...f, tables: { ...f.tables, [si]: table } }))));
    } catch (e) {
      toast(e?.message || 'No se ha podido volver a leer la tabla.', 'critical');
    } finally {
      setBusyKey(null);
    }
  };

  const toggleSheet = async (file, si) => {
    if (file.active.includes(si)) {
      onChange((cur) => finalizeSymbols(replaceFile(cur, file.key, (f) => ({ ...f, active: f.active.filter((x) => x !== si) }))));
      return;
    }
    onChange((cur) => replaceFile(cur, file.key, (f) => ({ ...f, active: [...f.active, si].sort((a, b) => a - b) })));
    if (!file.tables[si]) {
      setBusyKey(`${file.key}:${si}`);
      await nextPaint();
      const table = await computeTable(file, si);
      onChange((cur) => finalizeSymbols(replaceFile(cur, file.key, (f) => ({ ...f, tables: { ...f.tables, [si]: table } }))));
      setBusyKey(null);
    } else onChange((cur) => finalizeSymbols(cur));
  };

  const confirm = async () => {
    if (saving || check.included === 0 || check.errors.size) return;
    setSaving(true);
    await nextPaint();
    try {
      const out = commitReview(review, projectFreq);
      onDone(out);
    } catch (e) {
      toast(e?.message || 'No se han podido añadir las variables.', 'critical');
    } finally {
      setSaving(false);
    }
  };

  const nFiles = review.files.length;
  const nSeries = check.total;
  const firstError = check.errors.size ? [...check.errors.values()][0] : null;
  const uniform = !plan.mixed || (review.unify && plan.coarser.length === 0);
  return html`<section class="card imp" id="imp-revision" aria-label="Revisar lo que se ha entendido">
    <header class="card-head">
      <div class="titles">
        <div class="card-kicker">Revisión de la carga</div>
        <h3 class="card-title">Esto es lo que ha entendido la app</h3>
        <div class="card-sub">${nSeries === 1 ? '1 serie' : `${int(nSeries)} series`} en ${nFiles === 1 ? '1 archivo' : `${nFiles} archivos`}${failed ? ` · ${failed} sin leer` : ''}.
          Comprueba fechas, valores y nombres antes de añadirlas: nada entra en el proyecto hasta que lo confirmes.</div>
      </div>
    </header>
    <div class="card-body">
      <${Explain} title="Qué conviene comprobar antes de añadir" text=${CHECKLIST} />
      ${review.files.map((file, fi) => html`<${FileBlock} key=${file.key} file=${file} fi=${fi} busyKey=${busyKey} plan=${plan} unify=${review.unify}
        errors=${check.errors} claude=${claude}
        onRemove=${() => onChange((cur) => finalizeSymbols({ ...cur, files: cur.files.filter((f) => f.key !== file.key) }))}
        onToggleSheet=${(si) => toggleSheet(file, si)} onRebuild=${(si, change) => rebuild(file, si, change)}
        onPatchRow=${(si, key, patch) => patchRow(file.key, si, key, patch)} onPatchRows=${(si, patches) => patchRows(file.key, si, patches)} />`)}
      <${FrequencyBlock} plan=${plan} unify=${review.unify} onUnify=${(v) => onChange((cur) => ({ ...cur, unify: v }))}
        onAgg=${(row, agg) => onChange((cur) => mapRows(cur, (r) => (r === row ? { ...r, agg } : r)))} />
    </div>
    <footer class="imp-bar">
      <div class="imp-bar-text" role="status">
        ${check.included === 0 ? html`<span class="muted">No hay ninguna serie marcada.</span>`
          : firstError ? html`<span class="imp-bar-error"><${Icon} name="alert" size=${14} /> ${check.errors.size === 1 ? 'Hay una serie' : `Hay ${check.errors.size} series`} con algo por corregir: ${firstError.name || firstError.symbol || firstError.freq}</span>`
            : html`<span>${check.included === 1 ? 'Se añadirá 1 variable' : `Se añadirán ${check.included} variables`}${!plan.target ? null
              : uniform ? html` · ${check.included === 1 && !plan.fixed ? '' : 'todas '}en frecuencia <strong>${freqLow(plan.target)}</strong>`
                : html` · <strong>quedarán frecuencias mezcladas</strong>`}</span>`}
      </div>
      <div class="row tight">
        <${Button} variant="ghost" id="imp-descartar" onClick=${onClose}>Descartar<//>
        <${Button} icon="plus" id="imp-mas" busy=${reading} onClick=${onAddFiles}>Añadir más archivos<//>
        <${Button} variant="primary" icon="check" id="imp-confirmar" busy=${saving} disabled=${check.included === 0 || check.errors.size > 0 || !!busyKey}
          onClick=${confirm}>${check.included === 1 ? 'Añadir 1 variable al proyecto' : `Añadir ${check.included} variables al proyecto`}<//>
      </div>
    </footer>
  </section>`;
}
