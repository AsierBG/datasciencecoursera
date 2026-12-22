// Exportación: CSV, Excel y JSON de trayectorias; zip; tablas pequeñas; históricos; proyecto.
// Los .xlsx se validan leyéndolos con ExcelJS (readWorkbook) y con openpyxl (Python).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { unzipSync, strFromU8 } from '../../app/vendor/fflate.js';
import { parseDelimited, readWorkbook, readBuffer } from '../../app/src/io/parse.js';
import { parseNumber, parseDate, analyzeTable } from '../../app/src/io/table.js';
import { buildSeries } from '../../app/src/io/series.js';
import {
  EXCEL_MAX_ROWS, EXCEL_MAX_COLS, WARN_VALUES, BLOCK_VALUES, exportPlan, pathsToCsv, pathsToXlsx, pathsToJson, zipFiles, toCSV, toXLSX,
  historiesToCsv, serializeProject, deserializeProject, encodeF64, decodeF64, chunkF64, joinF64, numberFormatter, formatDate, excelSerial,
  sanitizeSheetNames, ExportCancelledError, isCancelled, MIME, PROJECT_FORMAT, TRAJECTORIES_FORMAT,
} from '../../app/src/io/export.js';

const PY = '/opt/riesgo-venv/bin/python';
const hasPython = existsSync(PY);
const DAY = 86_400_000;
const utc = (...a) => Date.UTC(...a);
const tmp = mkdtempSync(join(tmpdir(), 'riesgo-io-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

async function save(name, blob) {
  const path = join(tmp, name);
  writeFileSync(path, Buffer.from(await blob.arrayBuffer()));
  return path;
}
function python(code, ...args) {
  const r = spawnSync(PY, ['-c', code, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`python falló: ${r.stderr}`);
  return JSON.parse(r.stdout);
}
const OPENPYXL_DUMP = `
import sys, json, datetime, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
def conv(v):
    if isinstance(v, datetime.datetime): return {'dt': v.strftime('%Y-%m-%dT%H:%M:%S')}
    if isinstance(v, datetime.date): return {'dt': v.isoformat()}
    return v
out = []
for ws in wb.worksheets:
    out.append({'title': ws.title, 'dims': ws.dimensions, 'freeze': ws.freeze_panes,
                'rows': [[conv(c.value) for c in row] for row in ws.iter_rows()],
                'bold': [bool(c.font.b) for c in ws[1]],
                'fmt': [c.number_format for c in ws[2]] if ws.max_row >= 2 else [],
                'widths': {k: v.width for k, v in ws.column_dimensions.items()}})
print(json.dumps(out))
`;

/** Valor determinista de la variable v, trayectoria p, paso k. */
const val = (v, p, k) => (50 + 10 * v) * (1 + 0.5 * Math.sin(p * 12.9898 + k * 78.233 + v * 37.719));

function makeSource({ nPaths, nSteps, nVars, freq = 'D', start = utc(2027, 0, 1), stepMs = DAY, symbols, value = val }) {
  const times = new Float64Array(nSteps);
  for (let k = 0; k < nSteps; k++) times[k] = start + k * stepMs;
  const variables = Array.from({ length: nVars }, (_, i) => ({ id: `id${i}`, symbol: symbols?.[i] ?? `VAR_${i + 1}`, name: `Variable ${i + 1}`, unit: '€/MWh' }));
  const calls = [];
  return {
    nPaths, nSteps, times, freq, variables, calls,
    async getChunk(p0, count) {
      calls.push([p0, count]);
      const out = {};
      for (let v = 0; v < nVars; v++) {
        const a = new Float64Array(count * nSteps);
        for (let p = 0; p < count; p++) for (let k = 0; k < nSteps; k++) a[p * nSteps + k] = value(v, p0 + p, k);
        out[`id${v}`] = a;
      }
      return out;
    },
  };
}
const relClose = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol * Math.max(Math.abs(b), 1e-300), `${a} ≠ ${b}`);

// ── exportPlan ───────────────────────────────────────────────────────────────

test('exportPlan: límites de Excel y del navegador', () => {
  assert.deepEqual([EXCEL_MAX_ROWS, EXCEL_MAX_COLS, WARN_VALUES, BLOCK_VALUES], [1_048_576, 16_384, 5_000_000, 40_000_000]);
  const typical = exportPlan({ nPaths: 5000, nSteps: 90, nVars: 7 });
  assert.equal(typical.values, 3_150_000);
  assert.deepEqual(typical.long, { rows: 450_001, cols: 10, okExcel: true, sheets: 1 });
  assert.deepEqual(typical.wide, { rows: 91, cols: 5002, okExcel: true, sheetsPerVariable: 1 });
  assert.deepEqual(typical.recommended, { csv: 'long', xlsx: 'wide' });
  assert.deepEqual(typical.warnings, []);
  assert.equal(typical.blocked, false);
  assert.ok(typical.approxCsvBytes > 20e6 && typical.approxCsvBytes < 50e6);

  // Justo en el límite de columnas (16.382 trayectorias + paso + fecha) y uno más.
  assert.equal(exportPlan({ nPaths: 16_382, nSteps: 10, nVars: 1 }).wide.okExcel, true);
  const over = exportPlan({ nPaths: 16_383, nSteps: 10, nVars: 1 });
  assert.equal(over.wide.okExcel, false);
  assert.equal(over.wide.sheetsPerVariable, 2);
  assert.equal(over.recommended.xlsx, 'long');
  assert.ok(over.warnings.some((w) => /16\.385 columnas.*disposición larga/.test(w)));

  // Límite de filas en largo: 1.048.575 filas de datos + cabecera.
  assert.equal(exportPlan({ nPaths: 1_048_575, nSteps: 1, nVars: 1 }).long.okExcel, true);
  assert.equal(exportPlan({ nPaths: 1_048_576, nSteps: 1, nVars: 1 }).long.okExcel, false);
  const neither = exportPlan({ nPaths: 20_000, nSteps: 100, nVars: 2 });
  assert.deepEqual([neither.wide.okExcel, neither.long.okExcel, neither.recommended.xlsx, neither.long.sheets], [false, false, 'wide', 2]);
  assert.ok(neither.warnings.some((w) => /repartirá cada variable en 2 hojas/.test(w)));

  const warn = exportPlan({ nPaths: 10_000, nSteps: 365, nVars: 2 });
  assert.equal(warn.values, 7_300_000);
  assert.equal(warn.blocked, false);
  assert.ok(warn.warnings.some((w) => /7,3 millones de valores/.test(w)));
  assert.equal(exportPlan({ nPaths: 5000, nSteps: 1000, nVars: 1 }).warnings.length, 0); // 5 M justos: sin aviso

  const blocked = exportPlan({ nPaths: 100_000, nSteps: 365, nVars: 7 });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.warnings[0], /script de Python/);
  assert.equal(exportPlan({ nPaths: 40_000, nSteps: 1000, nVars: 1 }).blocked, false); // 40 M justos
  assert.equal(exportPlan({ nPaths: 40_001, nSteps: 1000, nVars: 1 }).blocked, true);
  assert.equal(exportPlan({}).values, 0);
});

// ── formato de números y fechas ──────────────────────────────────────────────

test('numberFormatter: cifras significativas rápidas, coma decimal y precisión completa', () => {
  const f6 = numberFormatter(6, ',');
  const cases = [[83.4726153, '83,4726'], [0, '0'], [-0.5, '-0,5'], [1234567.8, '1234570'], [9.9999996, '10'], [0.000123456789, '0,000123457'],
    [100, '100'], [-45.3, '-45,3'], [1e-9, '1e-9'], [1.5e21, '1,5e+21'], [NaN, ''], [Infinity, ''], [-Infinity, ''], [0.1 + 0.2, '0,3'], [123456.5, '123457'],
    [5e-7, '0,0000005'], [999999.5, '1000000'], [12.000001, '12']];
  for (const [x, expected] of cases) assert.equal(f6(x), expected, String(x));
  assert.equal(numberFormatter(6, '.')(83.4726153), '83.4726');
  assert.equal(numberFormatter(3, '.')(-0.012345), '-0.0123');
  assert.equal(numberFormatter(15, '.')(Math.PI), '3.14159265358979');
  // Precisión completa: la representación más corta que reproduce el número.
  const full = numberFormatter(null, ',');
  assert.equal(full(0.1 + 0.2), '0,30000000000000004');
  assert.equal(full(-12), '-12');
  assert.equal(full(1e21), '1e+21');
  assert.equal(full(NaN), '');
  assert.equal(numberFormatter(null, '.')(1 / 3), '0.3333333333333333');
  assert.equal(numberFormatter()(2.5), '2.5');

  // Contra toPrecision en 200.000 números de todas las magnitudes: como mucho una unidad de la última cifra.
  let seed = 12345;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  for (const digits of [4, 6, 9, 12]) {
    const f = numberFormatter(digits, '.');
    let exact = 0;
    const N = 50_000;
    for (let i = 0; i < N; i++) {
      const x = (rnd() - 0.5) * 10 ** Math.floor(rnd() * 14 - 5);
      const s = f(x);
      const ref = Number(x.toPrecision(digits));
      if (Number(s) === ref) exact++;
      else relClose(Number(s), ref, 1.01 * 10 ** (1 - digits));
      assert.ok((Math.abs(x) < 1e-7 || !/e/.test(s)) && !/\.\d*0$/.test(s), s); // sin exponente (salvo números diminutos) ni ceros de relleno
    }
    assert.ok(exact / N > 0.999, `${digits} cifras: ${exact}/${N} idénticos a toPrecision`);
  }
});

test('formatDate y excelSerial', () => {
  assert.equal(formatDate(utc(2027, 0, 5)), '2027-01-05');
  assert.equal(formatDate(utc(2027, 0, 5, 13, 15), { withTime: true }), '2027-01-05 13:15');
  assert.equal(formatDate(utc(2027, 0, 5, 13, 15, 30), { withTime: true }), '2027-01-05 13:15:30');
  assert.equal(formatDate(utc(2027, 0, 5, 13, 15), { withTime: true, sep: 'T' }), '2027-01-05T13:15:00');
  assert.equal(formatDate(utc(2027, 0, 5, 13, 15), { withTime: true, style: 'es' }), '05/01/2027 13:15');
  assert.equal(formatDate(utc(2027, 0, 5), { style: 'es' }), '05/01/2027');
  assert.equal(formatDate(NaN), '');
  assert.equal(excelSerial(utc(2024, 0, 31)), 45322);
  assert.equal(excelSerial(utc(2024, 0, 31, 12)), 45322.5);
  // Lo que escribimos lo entiende nuestro propio lector de fechas.
  assert.equal(parseDate(formatDate(utc(2027, 0, 5, 13, 15), { withTime: true })), utc(2027, 0, 5, 13, 15));
});

// ── CSV ──────────────────────────────────────────────────────────────────────

test('pathsToCsv largo: ida y vuelta, cabecera, BOM, coma decimal y precisión', async () => {
  const src = makeSource({ nPaths: 7, nSteps: 5, nVars: 3, symbols: ['Spot', 'Gas', 'CO2'] });
  const progress = [];
  const blob = await pathsToCsv(src, { layout: 'long', digits: null, onProgress: (f, stage) => progress.push([f, stage]) });
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, MIME.csv);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(Array.from(bytes.subarray(0, 3)), [0xef, 0xbb, 0xbf]);
  const parsed = parseDelimited(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)); // Blob.text() se come el BOM
  assert.equal(parsed.delimiter, ';');
  assert.equal(parsed.hadBom, true);
  assert.deepEqual(parsed.rows[0], ['trayectoria', 'paso', 'fecha', 'Spot', 'Gas', 'CO2']);
  assert.equal(parsed.rows.length, 1 + 7 * 5);
  for (let p = 0; p < 7; p++) {
    for (let k = 0; k < 5; k++) {
      const row = parsed.rows[1 + p * 5 + k];
      assert.deepEqual(row.slice(0, 3), [String(p + 1), String(k + 1), `2027-01-0${k + 1}`]);
      for (let v = 0; v < 3; v++) assert.equal(parseNumber(row[3 + v], { decimal: ',', thousands: '' }), val(v, p, k)); // exacto
    }
  }
  assert.equal(progress[0][0], 0);
  assert.equal(progress[progress.length - 1][0], 1);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i][0] >= progress[i - 1][0]);

  // Por defecto, 6 cifras significativas; opciones a la inglesa sin BOM.
  const def = parseDelimited(await (await pathsToCsv(src)).text());
  relClose(parseNumber(def.rows[1][3], { decimal: ',' }), val(0, 0, 0), 1e-5);
  assert.ok(def.rows[1][3].replace(/[-,]/g, '').replace(/^0+/, '').length <= 6);
  const en = await (await pathsToCsv(src, { delimiter: ',', decimal: '.', bom: false, digits: 4, dateStyle: 'es' })).text();
  assert.ok(en.startsWith('trayectoria,paso,fecha,Spot,Gas,CO2\n1,1,01/01/2027,'));
  assert.equal(en.split('\n')[1].split(',')[3], Number(val(0, 0, 0).toPrecision(4)).toString());
  await assert.rejects(pathsToCsv(src, { delimiter: ',', decimal: ',' }), /no pueden ser el mismo carácter/);
  await assert.rejects(pathsToCsv(src, { layout: 'diagonal' }), /Disposición desconocida/);
});

test('pathsToCsv ancho: un CSV por variable con una columna por trayectoria; horas en intradiario', async () => {
  const src = makeSource({ nPaths: 6, nSteps: 4, nVars: 2, freq: 'H', start: utc(2027, 2, 28, 0), stepMs: 3_600_000, symbols: ['Spot', 'Gas'] });
  const files = await pathsToCsv(src, { layout: 'wide', digits: null });
  assert.deepEqual(files.map((f) => [f.name, f.symbol, f.blob instanceof Blob]), [['Spot.csv', 'Spot', true], ['Gas.csv', 'Gas', true]]);
  for (let v = 0; v < 2; v++) {
    const rows = parseDelimited(await files[v].blob.text()).rows;
    assert.deepEqual(rows[0], ['paso', 'fecha', 't1', 't2', 't3', 't4', 't5', 't6']);
    assert.equal(rows.length, 5);
    for (let k = 0; k < 4; k++) {
      assert.deepEqual(rows[k + 1].slice(0, 2), [String(k + 1), `2027-03-28 0${k}:00`]);
      for (let p = 0; p < 6; p++) assert.equal(parseNumber(rows[k + 1][2 + p], { decimal: ',', thousands: '' }), val(v, p, k));
    }
  }
  // El CSV ancho se puede volver a importar como histórico: una serie por trayectoria.
  const back = await readBuffer(new Uint8Array(await files[0].blob.arrayBuffer()), 'Spot.csv');
  const analysis = analyzeTable(back.sheets[0].rows, { delimiter: back.meta.delimiter });
  assert.deepEqual([analysis.suggestion.dateCol, analysis.columns[1].type], [1, 'datetime']);
  const built = buildSeries(back.sheets[0].rows, { dateCol: 1, valueCols: [2, 3] }, { analysis });
  assert.deepEqual([built.series[0].t[0], built.series[0].t[3], built.series[1].y[2]], [utc(2027, 2, 28, 0), utc(2027, 2, 28, 3), val(0, 1, 2)]);
});

test('CSV de trayectorias legible con pandas.read_csv(sep=";", decimal=",")', { skip: !hasPython }, async () => {
  const src = makeSource({ nPaths: 4, nSteps: 3, nVars: 2, symbols: ['Spot', 'Gas'] });
  const path = await save('largo.csv', await pathsToCsv(src, { digits: null }));
  const out = python(`
import sys, json, pandas as pd
df = pd.read_csv(sys.argv[1], sep=';', decimal=',', parse_dates=['fecha'])
print(json.dumps({'cols': list(df.columns), 'dtypes': [str(t) for t in df.dtypes], 'n': len(df),
                  'spot': df['Spot'].tolist(), 'gas': df['Gas'].tolist(), 'fecha': df['fecha'].dt.strftime('%Y-%m-%d').tolist()[:3]}))
`, path);
  assert.deepEqual(out.cols, ['trayectoria', 'paso', 'fecha', 'Spot', 'Gas']);
  assert.equal(out.n, 12);
  assert.ok(out.dtypes[2].startsWith('datetime64'));
  assert.ok(out.dtypes[3] === 'float64' && out.dtypes[0] === 'int64');
  assert.deepEqual(out.fecha, ['2027-01-01', '2027-01-02', '2027-01-03']);
  for (let p = 0; p < 4; p++) for (let k = 0; k < 3; k++) {
    relClose(out.spot[p * 3 + k], val(0, p, k), 1e-15);
    relClose(out.gas[p * 3 + k], val(1, p, k), 1e-15);
  }
});

test('toCSV: tabla pequeña con números, fechas, texto con delimitadores y columnas desiguales', () => {
  const table = {
    columns: [
      { header: 'fecha', values: [utc(2027, 0, 1), utc(2027, 0, 2), null], type: 'date' },
      { header: 'Precio; medio', values: new Float64Array([1.5, NaN, -1234.5678]) },
      { header: 'nota', values: ['simple', 'con ; y "comillas"', ' espacios ', 'extra'] },
      { header: 'n', values: [1, 2] },
      { header: 'instante', values: [utc(2027, 0, 1, 13, 30)], type: 'date' },
    ],
  };
  const csv = toCSV(table);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  const rows = parseDelimited(csv).rows;
  assert.deepEqual(rows, [
    ['fecha', 'Precio; medio', 'nota', 'n', 'instante'],
    ['2027-01-01', '1,5', 'simple', '1', '2027-01-01 13:30'],
    ['2027-01-02', '', 'con ; y "comillas"', '2', ''],
    ['', '-1234,5678', ' espacios ', '', ''],
    ['', '', 'extra', '', ''],
  ]);
  const en = toCSV(table, { delimiter: ',', decimal: '.', bom: false, digits: 3, dateStyle: 'es' });
  assert.ok(en.startsWith('fecha,Precio; medio,nota,n,instante\n01/01/2027,1.5,simple,1,01/01/2027 13:30\n'));
  assert.ok(en.includes('-1230'));
  assert.equal(toCSV({ columns: [] }, { bom: false }), '\n');
  assert.throws(() => toCSV(table, { delimiter: ';;' }), /un solo carácter/);
});

test('historiesToCsv: unión de fechas, vacío donde falta, sin BOM, precisión completa', async () => {
  const a = { symbol: 'Spot', t: Float64Array.of(utc(2024, 0, 1), utc(2024, 0, 2), utc(2024, 0, 4)), y: Float64Array.of(10.5, 0.1 + 0.2, -3) };
  const b = { symbol: 'Gas', t: Float64Array.of(utc(2024, 0, 2), utc(2024, 0, 3)), y: Float64Array.of(30, 31.25) };
  const csv = historiesToCsv([a, b]);
  assert.equal(csv, 'fecha;Spot;Gas\n2024-01-01;10,5;\n2024-01-02;0,30000000000000004;30\n2024-01-03;;31,25\n2024-01-04;-3;\n');
  // Intradiario: con hora. Y con otro separador.
  const h = { symbol: 'H', t: Float64Array.of(utc(2024, 0, 1, 0), utc(2024, 0, 1, 1)), y: Float64Array.of(1, 2), freq: 'H' };
  assert.equal(historiesToCsv([h, b], { delimiter: ',', decimal: '.' }), 'fecha,H,Gas\n2024-01-01 00:00,1,\n2024-01-01 01:00,2,\n2024-01-02 00:00,,30\n2024-01-03 00:00,,31.25\n');
  assert.equal(historiesToCsv([]), 'fecha\n');
  // Ida y vuelta con el importador de la aplicación.
  const rows = parseDelimited(csv).rows;
  const built = buildSeries(rows, null, { delimiter: ';' });
  assert.deepEqual(built.series.map((s) => [s.name, Array.from(s.t), Array.from(s.y)]), [
    ['Spot', Array.from(a.t), Array.from(a.y)], ['Gas', Array.from(b.t), Array.from(b.y)],
  ]);
  if (hasPython) {
    const path = join(tmp, 'historicos.csv');
    writeFileSync(path, csv, 'utf8');
    const out = python(`
import sys, json, pandas as pd
df = pd.read_csv(sys.argv[1], sep=';', decimal=',')
print(json.dumps({'cols': list(df.columns), 'spot': [None if pd.isna(x) else x for x in df['Spot']], 'gas': [None if pd.isna(x) else x for x in df['Gas']], 'fecha': df['fecha'].tolist()}))
`, path);
    assert.deepEqual(out, { cols: ['fecha', 'Spot', 'Gas'], spot: [10.5, 0.1 + 0.2, null, -3], gas: [null, 30, 31.25, null], fecha: ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04'] });
  }
});

// ── XLSX ─────────────────────────────────────────────────────────────────────

const EXTRA = [
  { name: 'Léeme', columns: [
    { header: 'Concepto', values: ['Proyecto', 'Nota <&> "rara"', ' con espacios ', 'Párrafo largo. '.repeat(12).trim(), 'dos\nlíneas'] },
    { header: 'Valor', values: [1.5, null, NaN, 3, -0.25], type: 'number' },
    { header: 'Fecha', values: [utc(2027, 0, 15), utc(2027, 1, 28), null, utc(2030, 11, 31)], type: 'date' },
    { header: 'Instante', values: [utc(2027, 0, 15, 13, 45)], type: 'date' },
  ] },
  { name: 'Parámetros/2: [x]', position: 'end', columns: [{ header: 'k', values: new Float64Array([1, 2, 3]) }, { header: 'activo', values: [true, false, true] }] },
];

test('pathsToXlsx ancho: una hoja por variable; valores y fechas idénticos al leer con ExcelJS', async () => {
  const src = makeSource({ nPaths: 9, nSteps: 6, nVars: 3, symbols: ['Spot', 'Gas', 'CO2'], value: (v, p, k) => (v === 1 && p === 2 && k === 3 ? NaN : val(v, p, k)) });
  const progress = [];
  const blob = await pathsToXlsx(src, { extraSheets: EXTRA, onProgress: (f) => progress.push(f) });
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, MIME.xlsx);
  assert.equal(progress[progress.length - 1], 1);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i] >= progress[i - 1]);
  const sheets = await readWorkbook(await blob.arrayBuffer());
  assert.deepEqual(sheets.map((s) => s.name), ['Léeme', 'Spot', 'Gas', 'CO2', 'Parámetros 2 x']);
  for (let v = 0; v < 3; v++) {
    const rows = sheets[1 + v].rows;
    assert.equal(rows.length, 7);
    assert.deepEqual(rows[0], ['paso', 'fecha', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9']);
    for (let k = 0; k < 6; k++) {
      assert.equal(rows[k + 1][0], k + 1);
      assert.deepEqual(rows[k + 1][1], { t: utc(2027, 0, 1 + k) }); // fecha de Excel de verdad
      for (let p = 0; p < 9; p++) {
        if (v === 1 && p === 2 && k === 3) assert.equal(rows[k + 1][2 + p], null); // NaN → celda vacía
        else assert.equal(rows[k + 1][2 + p], val(v, p, k)); // exacto bit a bit
      }
    }
  }
  const info = sheets[0].rows;
  assert.deepEqual(info[0], ['Concepto', 'Valor', 'Fecha', 'Instante']);
  assert.deepEqual(info[1], ['Proyecto', 1.5, { t: utc(2027, 0, 15) }, { t: utc(2027, 0, 15, 13, 45) }]);
  assert.deepEqual(info[2], ['Nota <&> "rara"', null, { t: utc(2027, 1, 28) }, null]);
  assert.deepEqual(info[3], [' con espacios ', null, null, null]);
  assert.equal(info[5][0], 'dos\nlíneas');
  assert.deepEqual(sheets[4].rows, [['k', 'activo'], [1, 'VERDADERO'], [2, 'FALSO'], [3, 'VERDADERO']]);
});

test('pathsToXlsx: validación con openpyxl (ancho y largo, cuartohorario)', { skip: !hasPython }, async () => {
  const src = makeSource({ nPaths: 5, nSteps: 8, nVars: 2, freq: 'QH', start: utc(2027, 2, 28, 1, 30), stepMs: 900_000, symbols: ['Spot', 'Gas'] });
  const wide = python(OPENPYXL_DUMP, await save('ancho.xlsx', await pathsToXlsx(src, { layout: 'wide', extraSheets: EXTRA })));
  assert.deepEqual(wide.map((s) => s.title), ['Léeme', 'Spot', 'Gas', 'Parámetros 2 x']);
  for (let v = 0; v < 2; v++) {
    const s = wide[1 + v];
    assert.equal(s.dims, 'A1:G9');
    assert.equal(s.freeze, 'C2'); // cabecera y columnas paso/fecha inmovilizadas
    assert.deepEqual(s.rows[0], ['paso', 'fecha', 't1', 't2', 't3', 't4', 't5']);
    assert.ok(s.bold.every(Boolean));
    assert.equal(s.fmt[1], 'dd/mm/yyyy\\ hh:mm');
    assert.equal(s.fmt[2], 'General');
    assert.deepEqual(s.widths, { A: 7, B: 17, C: 12 });
    const stamps = ['2027-03-28T01:30:00', '2027-03-28T01:45:00', '2027-03-28T02:00:00', '2027-03-28T02:15:00'];
    for (let k = 0; k < 8; k++) {
      assert.equal(s.rows[k + 1][0], k + 1);
      if (k < 4) assert.deepEqual(s.rows[k + 1][1], { dt: stamps[k] });
      for (let p = 0; p < 5; p++) assert.equal(s.rows[k + 1][2 + p], val(v, p, k));
    }
  }
  assert.equal(wide[0].freeze, 'A2');
  assert.equal(wide[0].fmt[2], 'dd/mm/yyyy');
  assert.equal(wide[0].fmt[3], 'dd/mm/yyyy\\ hh:mm');
  assert.deepEqual(wide[0].rows[1], ['Proyecto', 1.5, { dt: '2027-01-15T00:00:00' }, { dt: '2027-01-15T13:45:00' }]);
  assert.deepEqual(wide[3].rows, [['k', 'activo'], [1, true], [2, false], [3, true]]);

  const long = python(OPENPYXL_DUMP, await save('largo.xlsx', await pathsToXlsx(src, { layout: 'long' })));
  assert.deepEqual(long.map((s) => s.title), ['Trayectorias']);
  const t = long[0];
  assert.equal(t.dims, 'A1:E41');
  assert.equal(t.freeze, 'A2');
  assert.deepEqual(t.rows[0], ['trayectoria', 'paso', 'fecha', 'Spot', 'Gas']);
  for (let p = 0; p < 5; p++) for (let k = 0; k < 8; k++) {
    const row = t.rows[1 + p * 8 + k];
    assert.deepEqual([row[0], row[1], row[3], row[4]], [p + 1, k + 1, val(0, p, k), val(1, p, k)]);
  }
  assert.deepEqual(t.rows[1][2], { dt: '2027-03-28T01:30:00' });
});

test('pathsToXlsx largo con ExcelJS, cifras significativas y hojas partidas al pasar los límites de Excel', async () => {
  const src = makeSource({ nPaths: 4, nSteps: 3, nVars: 2, symbols: ['Spot', 'Gas'] });
  const sheets = await readWorkbook(await (await pathsToXlsx(src, { layout: 'long', digits: 5 })).arrayBuffer());
  assert.deepEqual(sheets.map((s) => s.name), ['Trayectorias']);
  assert.deepEqual(sheets[0].rows[0], ['trayectoria', 'paso', 'fecha', 'Spot', 'Gas']);
  assert.deepEqual(sheets[0].rows[5], [2, 2, { t: utc(2027, 0, 2) }, Number(val(0, 1, 1).toPrecision(5)), Number(val(1, 1, 1).toPrecision(5))]);
  assert.equal(sheets[0].rows.length, 13);

  // Más de 16.382 trayectorias: cada variable se reparte en dos hojas.
  const many = makeSource({ nPaths: 16_390, nSteps: 2, nVars: 1, symbols: ['Spot'], value: (v, p, k) => p + k / 10 });
  const wide = await readWorkbook(await (await pathsToXlsx(many, { layout: 'wide' })).arrayBuffer());
  assert.deepEqual(wide.map((s) => [s.name, s.rows.length, s.rows[0].length]), [['Spot', 3, 16_384], ['Spot (2)', 3, 10]]);
  assert.deepEqual([wide[0].rows[0][16_383], wide[0].rows[2][16_383], wide[1].rows[0][2], wide[1].rows[1][2], wide[1].rows[2][9]], ['t16382', 16381.1, 't16383', 16382, 16389.1]);

  // Más de 1.048.575 filas en largo: continúa en otra hoja (se comprueba el XML directamente).
  const tall = makeSource({ nPaths: 3, nSteps: 400_000, nVars: 1, symbols: ['X'], value: (v, p, k) => p * 1e6 + k });
  const files = unzipSync(new Uint8Array(await (await pathsToXlsx(tall, { layout: 'long' })).arrayBuffer()));
  const book = strFromU8(files['xl/workbook.xml']);
  assert.ok(book.includes('name="Trayectorias"') && book.includes('name="Trayectorias (2)"'));
  const s1 = strFromU8(files['xl/worksheets/sheet1.xml']);
  const s2 = strFromU8(files['xl/worksheets/sheet2.xml']);
  assert.ok(s1.includes('<dimension ref="A1:D800001"/>') && s2.includes('<dimension ref="A1:D400001"/>'));
  assert.ok(s1.endsWith('<c r="D800001"><v>1399999</v></c></row></sheetData></worksheet>'));
  assert.ok(s2.includes('<row r="2"><c r="A2"><v>3</v></c><c r="B2"><v>1</v></c>'));
  assert.ok(s2.endsWith('<c r="D400001"><v>2399999</v></c></row></sheetData></worksheet>'));
});

test('toXLSX: tablas pequeñas (síncrono) y nombres de hoja saneados', async () => {
  const blob = toXLSX([
    { name: 'Resumen', columns: [
      { header: 'Variable', values: ['Spot', 'Gas'] },
      { header: 'Media', values: [61.25, 30.5] },
      { header: 'Desde', values: [utc(2022, 0, 1), utc(2023, 11, 28)], type: 'date' },
    ] },
    { name: 'resumen', columns: [{ header: 'x', values: [] }] },
    { name: '', columns: [] },
  ]);
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, MIME.xlsx);
  const sheets = await readWorkbook(await blob.arrayBuffer());
  assert.deepEqual(sheets.map((s) => s.name), ['Resumen', 'resumen (2)', 'Hoja 3']);
  assert.deepEqual(sheets[0].rows, [['Variable', 'Media', 'Desde'], ['Spot', 61.25, { t: utc(2022, 0, 1) }], ['Gas', 30.5, { t: utc(2023, 11, 28) }]]);
  assert.deepEqual(sheets[1].rows, [['x']]);
  assert.throws(() => toXLSX([]), /al menos una hoja/);

  assert.deepEqual(
    sanitizeSheetNames(['a/b\\c?d*e[f]g:h', "'comillas'", '', 'History', 'x'.repeat(40), 'x'.repeat(40), 'Dato', 'DATO']),
    ['a b c d e f g h', 'comillas', 'Hoja 3', 'History_', 'x'.repeat(31), `${'x'.repeat(27)} (2)`, 'Dato', 'DATO (2)'],
  );
  // El libro que escribimos se vuelve a importar como histórico con la aplicación.
  const back = await readBuffer(await blob.arrayBuffer(), 'resumen.xlsx');
  assert.equal(back.kind, 'xlsx');
  const a = analyzeTable(back.sheets[0].rows);
  assert.deepEqual(a.columns.map((c) => c.type), ['text', 'number', 'date']);
});

// ── JSON ─────────────────────────────────────────────────────────────────────

test('pathsToJson: estructura, tiempos ISO, valores exactos, null para no finitos', async () => {
  const src = makeSource({ nPaths: 5, nSteps: 4, nVars: 2, freq: 'H', start: utc(2027, 0, 1, 22), stepMs: 3_600_000, symbols: ['Spot', 'Gas'],
    value: (v, p, k) => (v === 0 && p === 1 && k === 2 ? NaN : (v === 1 && p === 4 && k === 0 ? Infinity : val(v, p, k))) });
  src.chunkPaths = 2; // varios trozos
  const blob = await pathsToJson(src, { meta: { proyecto: 'Prueba "α"', seed: 20260101 } });
  assert.equal(blob.type, MIME.json);
  const doc = JSON.parse(await blob.text());
  assert.deepEqual(Object.keys(doc), ['format', 'version', 'meta', 'freq', 'nPaths', 'nSteps', 'times', 'variables', 'paths']);
  assert.deepEqual([doc.format, doc.version, doc.freq, doc.nPaths, doc.nSteps], [TRAJECTORIES_FORMAT, 1, 'H', 5, 4]);
  assert.deepEqual(doc.meta, { proyecto: 'Prueba "α"', seed: 20260101 });
  assert.deepEqual(doc.times, ['2027-01-01T22:00:00', '2027-01-01T23:00:00', '2027-01-02T00:00:00', '2027-01-02T01:00:00']);
  assert.deepEqual(doc.variables, [{ id: 'id0', symbol: 'Spot', name: 'Variable 1', unit: '€/MWh' }, { id: 'id1', symbol: 'Gas', name: 'Variable 2', unit: '€/MWh' }]);
  assert.deepEqual(Object.keys(doc.paths), ['Spot', 'Gas']);
  assert.deepEqual(src.calls, [[0, 2], [2, 2], [4, 1]]);
  for (let v = 0; v < 2; v++) {
    const m = doc.paths[v === 0 ? 'Spot' : 'Gas'];
    assert.equal(m.length, 5);
    for (let p = 0; p < 5; p++) {
      assert.equal(m[p].length, 4);
      for (let k = 0; k < 4; k++) {
        if ((v === 0 && p === 1 && k === 2) || (v === 1 && p === 4 && k === 0)) assert.equal(m[p][k], null);
        else assert.equal(m[p][k], val(v, p, k));
      }
    }
  }
  const daily = JSON.parse(await (await pathsToJson(makeSource({ nPaths: 2, nSteps: 2, nVars: 1 }), { digits: 4 })).text());
  assert.deepEqual(daily.times, ['2027-01-01', '2027-01-02']);
  assert.equal(daily.meta, null);
  assert.equal(daily.paths.VAR_1[1][1], Number(val(0, 1, 1).toPrecision(4)));
});

// ── cancelación y errores del origen ─────────────────────────────────────────

test('cancelar a mitad de exportación: se detiene pronto y lanza ExportCancelledError', async () => {
  for (const [name, run] of [
    ['csv largo', (src, o) => pathsToCsv(src, { layout: 'long', ...o })],
    ['csv ancho', (src, o) => pathsToCsv(src, { layout: 'wide', ...o })],
    ['xlsx ancho', (src, o) => pathsToXlsx(src, { layout: 'wide', ...o })],
    ['xlsx largo', (src, o) => pathsToXlsx(src, { layout: 'long', ...o })],
    ['json', (src, o) => pathsToJson(src, o)],
  ]) {
    const src = makeSource({ nPaths: 400, nSteps: 50, nVars: 2 });
    src.chunkPaths = 20; // 20 trozos
    let cancel = false;
    const promise = run(src, { shouldCancel: () => cancel, onProgress: () => { if (src.calls.length >= 3) cancel = true; } });
    await assert.rejects(promise, (err) => err instanceof ExportCancelledError && isCancelled(err) && err.message === 'Exportación cancelada.', name);
    assert.ok(src.calls.length >= 3 && src.calls.length <= 5, `${name}: ${src.calls.length} trozos leídos de 20`);
  }
  // Cancelado antes de empezar: no se llega a pedir ningún trozo.
  const src = makeSource({ nPaths: 10, nSteps: 5, nVars: 1 });
  await assert.rejects(pathsToXlsx(src, { shouldCancel: () => true }), ExportCancelledError);
  assert.equal(src.calls.length, 0);
  assert.equal(isCancelled(new Error('otra cosa')), false);
  // Cancelar en la fase de escritura del xlsx ancho (después de leer todo).
  const big = makeSource({ nPaths: 3000, nSteps: 40, nVars: 3 });
  let stage = '';
  await assert.rejects(pathsToXlsx(big, { shouldCancel: () => stage === 'escribir', onProgress: (f, s) => { stage = s; } }), ExportCancelledError);
});

test('errores del origen y bloqueo por tamaño, en castellano', async () => {
  await assert.rejects(pathsToCsv(null), /Origen de trayectorias no válido/);
  await assert.rejects(pathsToJson({ nPaths: 0, nSteps: 5, variables: [{ id: 'a', symbol: 'A' }], times: new Float64Array(5), getChunk: async () => ({}) }), /No hay trayectorias que exportar/);
  const missing = makeSource({ nPaths: 3, nSteps: 2, nVars: 2 });
  missing.getChunk = async () => ({ id0: new Float64Array(6) });
  await assert.rejects(pathsToCsv(missing), /no ha devuelto los datos de «VAR_2»/);
  const huge = { nPaths: 1_000_000, nSteps: 100, times: new Float64Array(100), freq: 'D', variables: [{ id: 'a', symbol: 'A' }], getChunk: async () => { throw new Error('no debería llamarse'); } };
  for (const run of [pathsToCsv, pathsToXlsx, pathsToJson]) await assert.rejects(run(huge), /demasiados valores para exportarlos desde el navegador.*script de Python/);
  // Símbolos repetidos o vacíos no rompen la cabecera.
  const dup = makeSource({ nPaths: 1, nSteps: 1, nVars: 3, symbols: ['A', 'a', ''] });
  dup.variables[2].symbol = '';
  assert.ok((await (await pathsToCsv(dup, { bom: false })).text()).startsWith('trayectoria;paso;fecha;A;a_2;id2\n'));
});

// ── ZIP ──────────────────────────────────────────────────────────────────────

test('zipFiles: texto, bytes y Blob; nombres UTF-8 y carpetas; duplicados', async () => {
  const xlsx = toXLSX([{ name: 'A', columns: [{ header: 'x', values: [1, 2, 3] }] }]);
  const big = 'línea repetida con acentos áéíóú ñ €\n'.repeat(60_000); // > 2 MB: varios trozos
  const progress = [];
  const blob = await zipFiles([
    { name: 'LÉEME.txt', data: 'Paquete reproducible — instrucciones' },
    { name: 'datos/históricos.csv', data: big },
    { name: 'código/simulación.py', data: new TextEncoder().encode('print("hola")\n') },
    { name: 'salidas/trayectorias.xlsx', data: xlsx },
    { name: 'LÉEME.txt', data: 'segundo' },
    { name: '/../raro\\vacío.txt', data: '' },
  ], { onProgress: (f, name) => progress.push([f, name]) });
  assert.ok(blob instanceof Blob);
  assert.equal(blob.type, MIME.zip);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const files = unzipSync(bytes);
  assert.deepEqual(Object.keys(files), ['LÉEME.txt', 'datos/históricos.csv', 'código/simulación.py', 'salidas/trayectorias.xlsx', 'LÉEME (2).txt', 'raro/vacío.txt']);
  assert.equal(strFromU8(files['LÉEME.txt']), 'Paquete reproducible — instrucciones');
  assert.equal(strFromU8(files['datos/históricos.csv']), big);
  assert.equal(strFromU8(files['código/simulación.py']), 'print("hola")\n');
  assert.equal(strFromU8(files['LÉEME (2).txt']), 'segundo');
  assert.equal(files['raro/vacío.txt'].length, 0);
  assert.deepEqual(Array.from(files['salidas/trayectorias.xlsx']), Array.from(new Uint8Array(await xlsx.arrayBuffer())));
  assert.ok(bytes.length < big.length / 10); // el texto se comprime
  assert.equal(progress[progress.length - 1][0], 1);
  assert.ok(progress.some((p) => p[1] === 'datos/históricos.csv' && p[0] > 0 && p[0] < 1));
  assert.equal(Object.keys(unzipSync(new Uint8Array(await (await zipFiles([])).arrayBuffer()))).length, 0);
  await assert.rejects(zipFiles([{ name: 'x', data: 42 }]), /Contenido no válido para el zip/);
  await assert.rejects(zipFiles([{ name: 'a', data: big }, { name: 'b', data: big }], { shouldCancel: () => true }), ExportCancelledError);

  if (hasPython) {
    const path = await save('paquete.zip', blob);
    const out = python(`
import sys, json, zipfile
z = zipfile.ZipFile(sys.argv[1])
print(json.dumps({'bad': z.testzip(), 'names': z.namelist(), 'py': z.read('código/simulación.py').decode('utf-8'),
                  'utf8': [bool(i.flag_bits & 0x800) for i in z.infolist()], 'stored': [i.compress_type == 0 for i in z.infolist()]}))
`, path);
    assert.equal(out.bad, null);
    assert.deepEqual(out.names, ['LÉEME.txt', 'datos/históricos.csv', 'código/simulación.py', 'salidas/trayectorias.xlsx', 'LÉEME (2).txt', 'raro/vacío.txt']);
    assert.equal(out.py, 'print("hola")\n');
    assert.deepEqual(out.utf8, [true, true, true, false, true, true]);
    assert.deepEqual(out.stored, [false, false, false, true, false, false]); // el .xlsx no se recomprime
  }
});

// ── base64 y proyecto ────────────────────────────────────────────────────────

const sameBits = (a, b) => {
  assert.equal(a.length, b.length);
  const x = new BigUint64Array(a.buffer, a.byteOffset, a.length);
  const y = new BigUint64Array(b.buffer, b.byteOffset, b.length);
  for (let i = 0; i < x.length; i++) assert.equal(x[i], y[i], `elemento ${i}`);
};
const TRICKY = Float64Array.of(0, -0, 1, -1, 0.1 + 0.2, Math.PI, 5e-324, -5e-324, 2.2250738585072014e-308, Number.MAX_VALUE, -Number.MAX_VALUE,
  Number.MAX_SAFE_INTEGER, Infinity, -Infinity, NaN, 1e-7, 123456789.123456789);

test('encodeF64 / decodeF64 / chunkF64 / joinF64: exactos bit a bit', () => {
  assert.equal(encodeF64(Float64Array.of(1)), 'AAAAAAAA8D8='); // little-endian
  assert.equal(encodeF64(new Float64Array(0)), '');
  sameBits(decodeF64(encodeF64(TRICKY)), TRICKY);
  assert.ok(Object.is(decodeF64(encodeF64(TRICKY))[1], -0));
  // Vista sobre un buffer mayor y lista de números.
  const view = new Float64Array(TRICKY.buffer, 16, 3);
  sameBits(decodeF64(encodeF64(view)), Float64Array.of(1, -1, 0.1 + 0.2));
  sameBits(decodeF64(encodeF64([1.5, 2.5])), Float64Array.of(1.5, 2.5));
  const big = new Float64Array(250_001);
  for (let i = 0; i < big.length; i++) big[i] = Math.sin(i) * 1e6;
  sameBits(decodeF64(encodeF64(big)), big);
  const chunks = chunkF64(big, 60_000);
  assert.equal(chunks.length, 5);
  assert.ok(chunks.every((c) => typeof c === 'string'));
  assert.deepEqual(chunks.map((c) => decodeF64(c).length), [60_000, 60_000, 60_000, 60_000, 10_001]);
  sameBits(joinF64(chunks), big);
  assert.deepEqual(chunkF64(new Float64Array(0), 10), []);
  assert.equal(joinF64([]).length, 0);
  assert.equal(chunkF64(Float64Array.of(1, 2, 3), 3).length, 1);
  assert.throws(() => decodeF64('AAAA'), /no es múltiplo de 8 bytes/);
  assert.throws(() => decodeF64('***no es base64***'), /Datos numéricos dañados/);
  assert.throws(() => decodeF64(null), /Datos numéricos dañados/);
});

test('serializeProject / deserializeProject: ida y vuelta exacta y errores con archivos ajenos', () => {
  const t = new Float64Array(1000);
  const y = new Float64Array(1000);
  for (let i = 0; i < 1000; i++) { t[i] = utc(2022, 0, 1) + i * DAY; y[i] = 100 * Math.exp(Math.sin(i * 0.37)) - 50; }
  const project = {
    schema: 2, id: 'p1', name: 'Proyecto «España» ñ €', description: 'línea 1\nlínea 2', createdAt: 1_800_000_000_000, updatedAt: 1_800_000_100_000,
    settings: { freq: 'D', nSteps: 90, nPaths: 5000, seed: 20260101, start: { mode: 'afterHistory', date: null } },
    variables: [
      { id: 'v1', name: 'Spot', symbol: 'Spot', unit: '€/MWh', kind: 'historical', seriesId: 's1', model: null,
        fit: { logLik: -1234.5678901234567, stderr: { phi: NaN }, derived: { halfLife: Infinity, floor: -Infinity }, quantiles: Float64Array.of(0.01, 0.5, 0.99) }, notes: {} },
      { id: 'v2', name: 'Gas', symbol: 'Gas', unit: '€/MWh', kind: 'historical', seriesId: 's2', model: { family: 'dynamic', params: { c: 1e-17, phi: 0.9999999999999999 } } },
    ],
    dependence: { mode: 'gaussian', order: ['v1', 'v2'], matrix: [[1, 0.6200000000000001], [0.6200000000000001, 1]], codes: Int32Array.of(-1, 2, 3), mask: Uint8Array.of(0, 255) },
    decisions: [{ ts: 1, scope: 'v1', key: 'transform', title: 'Transformación', detail: '', choice: 'log', source: 'usuario' }],
  };
  const seriesById = {
    s1: { id: 's1', t, y, freq: 'D', source: { fileName: 'spot_es_diario.csv', sheet: 'spot_es_diario', column: 'Precio (EUR/MWh)', importedAt: 1_800_000_000_500 } },
    s2: { id: 's2', t: TRICKY.map((_, i) => i), y: TRICKY, freq: null, source: null },
  };
  const text = serializeProject(project, seriesById, { savedAt: utc(2026, 11, 22, 10, 0) });
  assert.equal(typeof text, 'string');
  const raw = JSON.parse(text);
  assert.deepEqual([raw.format, raw.version, raw.app, raw.savedAt], [PROJECT_FORMAT, 1, 'Laboratorio de trayectorias', '2026-12-22T10:00:00.000Z']);
  assert.equal(typeof raw.series.s1.t.$f64, 'string');
  assert.ok(!text.includes('NaN') || text.includes('"$num":"NaN"'));

  const back = deserializeProject(text);
  assert.deepEqual([back.version, back.savedAt], [1, '2026-12-22T10:00:00.000Z']);
  assert.deepEqual(Object.keys(back.seriesById), ['s1', 's2']);
  for (const id of ['s1', 's2']) {
    assert.ok(back.seriesById[id].t instanceof Float64Array && back.seriesById[id].y instanceof Float64Array);
    sameBits(back.seriesById[id].t, seriesById[id].t);
    sameBits(back.seriesById[id].y, seriesById[id].y);
  }
  assert.deepEqual(back.seriesById.s1.source, seriesById.s1.source);
  assert.equal(back.seriesById.s2.freq, null);
  assert.deepEqual(back.project, project); // deepEqual estricto: tipos, NaN, ±Infinity y arrays tipados incluidos
  assert.ok(back.project.variables[0].fit.quantiles instanceof Float64Array);
  assert.ok(back.project.dependence.codes instanceof Int32Array && back.project.dependence.mask instanceof Uint8Array);
  assert.ok(Number.isNaN(back.project.variables[0].fit.stderr.phi));
  assert.equal(back.project.variables[1].model.params.phi, 0.9999999999999999);
  // Estable: volver a guardar lo cargado da el mismo texto.
  assert.equal(serializeProject(back.project, back.seriesById, { savedAt: utc(2026, 11, 22, 10, 0) }), text);
  // Acepta un Map y un BOM delante.
  const viaMap = deserializeProject(`\ufeff${serializeProject(project, new Map(Object.entries(seriesById)))}`);
  sameBits(viaMap.seriesById.s1.y, y);
  assert.deepEqual(deserializeProject(serializeProject({ name: 'vacío' }, {})).seriesById, {});

  // Archivos que no son un proyecto.
  assert.throws(() => deserializeProject(''), /está vacío/);
  assert.throws(() => deserializeProject('Fecha;Precio\n01/01/2024;45,3\n'), /no es un proyecto del Laboratorio de trayectorias \(no es un JSON válido\)/);
  assert.throws(() => deserializeProject('[1,2,3]'), /no es un proyecto del Laboratorio de trayectorias/);
  assert.throws(() => deserializeProject('{"nombre":"otra aplicación"}'), /no es un proyecto del Laboratorio de trayectorias/);
  assert.throws(() => deserializeProject(JSON.stringify({ format: TRAJECTORIES_FORMAT, version: 1 })), /contiene trayectorias exportadas, no un proyecto/);
  assert.throws(() => deserializeProject(JSON.stringify({ format: 'riesgo-lab/receta', version: 1 })), /receta de simulación, no un proyecto/);
  assert.throws(() => deserializeProject(JSON.stringify({ format: PROJECT_FORMAT, version: 99, project: {} })), /versión más reciente de la aplicación/);
  assert.throws(() => deserializeProject(JSON.stringify({ format: PROJECT_FORMAT, version: 1 })), /falta el proyecto/);
  assert.throws(() => deserializeProject(text.replace(raw.series.s1.y.$f64, 'AAAA')), /está dañado/);
  assert.throws(() => deserializeProject(JSON.stringify({ format: PROJECT_FORMAT, version: 1, project: {}, series: { s9: { t: [1, 2], y: [3, 4] } } })), /la serie «s9» no se ha podido recuperar/);
  assert.throws(() => serializeProject(null, {}), TypeError);
});

// ── tamaño real: 5.000 trayectorias × 90 pasos × 7 variables ─────────────────

test('tamaño típico (5.000 × 90 × 7 = 3,15 millones de valores): tiempos de CSV largo, XLSX ancho y JSON', async (t) => {
  const nPaths = 5000;
  const nSteps = 90;
  const nVars = 7;
  const src = makeSource({ nPaths, nSteps, nVars });
  const timed = async (label, limitMs, run) => {
    const t0 = performance.now();
    const blob = await run();
    const ms = performance.now() - t0;
    t.diagnostic(`${label}: ${(ms / 1000).toFixed(2)} s, ${(blob.size / 1e6).toFixed(1)} MB`);
    assert.ok(ms < limitMs, `${label} tardó ${(ms / 1000).toFixed(1)} s (límite ${limitMs / 1000} s)`);
    return blob;
  };

  // CSV largo, 6 cifras.
  const csv = await timed('CSV largo', 10_000, () => pathsToCsv(src, { layout: 'long' }));
  const text = await csv.text();
  const lines = text.split('\n');
  assert.equal(lines.length, 1 + nPaths * nSteps + 1);
  assert.equal(lines[0], 'trayectoria;paso;fecha;VAR_1;VAR_2;VAR_3;VAR_4;VAR_5;VAR_6;VAR_7'); // Blob.text() quita el BOM
  assert.deepEqual(Array.from(new Uint8Array(await csv.slice(0, 3).arrayBuffer())), [0xef, 0xbb, 0xbf]);
  for (const [p, k] of [[0, 0], [17, 33], [2499, 89], [4999, 0], [4999, 89]]) {
    const cells = lines[1 + p * nSteps + k].split(';');
    assert.deepEqual(cells.slice(0, 2), [String(p + 1), String(k + 1)]);
    assert.equal(parseDate(cells[2]), src.times[k]);
    for (let v = 0; v < nVars; v++) relClose(Number(cells[3 + v].replace(',', '.')), val(v, p, k), 1e-5);
  }

  // XLSX ancho, precisión completa: objetivo ≤ 15 s para 3 millones de celdas.
  const xlsx = await timed('XLSX ancho', 15_000, () => pathsToXlsx(src, { layout: 'wide', extraSheets: [{ name: 'Léeme', columns: [{ header: 'Nota', values: ['prueba de tamaño'] }] }] }));
  const zipped = new Uint8Array(await xlsx.arrayBuffer());
  const book = strFromU8(unzipSync(zipped, { filter: (f) => f.name === 'xl/workbook.xml' })['xl/workbook.xml']);
  assert.deepEqual([...book.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]), ['Léeme', 'VAR_1', 'VAR_2', 'VAR_3', 'VAR_4', 'VAR_5', 'VAR_6', 'VAR_7']);
  const colName = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  for (const v of [0, 6]) {
    const name = `xl/worksheets/sheet${v + 2}.xml`;
    const xml = strFromU8(unzipSync(zipped, { filter: (f) => f.name === name })[name]);
    assert.ok(xml.includes('<dimension ref="A1:GJJ91"/>'));
    assert.ok(xml.endsWith('</sheetData></worksheet>'));
    assert.equal(xml.split('<row ').length - 1, nSteps + 1);
    assert.equal(xml.split('<c r="').length - 1, (nSteps + 1) * (nPaths + 2));
    for (const [p, k] of [[0, 0], [17, 33], [2499, 89], [4999, 0], [4999, 89]]) {
      const ref = `${colName(p + 2)}${k + 2}`;
      const m = new RegExp(`<c r="${ref}"><v>([^<]+)</v></c>`).exec(xml);
      assert.ok(m, ref);
      assert.equal(Number(m[1]), val(v, p, k)); // exacto
    }
    assert.ok(xml.includes(`<c r="B2" s="2"><v>${excelSerial(src.times[0])}</v></c>`));
  }

  // JSON, precisión completa: todos los valores exactos.
  const json = await timed('JSON', 10_000, () => pathsToJson(src, { meta: { nota: 'prueba de tamaño' } }));
  const doc = JSON.parse(await json.text());
  assert.deepEqual([doc.nPaths, doc.nSteps, doc.times.length, Object.keys(doc.paths).length], [nPaths, nSteps, nSteps, nVars]);
  let bad = 0;
  for (let v = 0; v < nVars; v++) {
    const m = doc.paths[`VAR_${v + 1}`];
    assert.equal(m.length, nPaths);
    for (let p = 0; p < nPaths; p++) {
      const row = m[p];
      if (row.length !== nSteps) bad++;
      for (let k = 0; k < nSteps; k++) if (row[k] !== val(v, p, k)) bad++;
    }
  }
  assert.equal(bad, 0);
  t.diagnostic(`memoria residente al terminar: ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
});
