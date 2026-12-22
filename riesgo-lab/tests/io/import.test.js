// Importación de extremo a extremo: bytes del fichero → tabla → análisis → series.
// Los ficheros de tests/io/fixtures/ los genera gen_fixtures.py con valores deterministas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { readBuffer, readFiles, MSG } from '../../app/src/io/parse.js';
import { analyzeTable } from '../../app/src/io/table.js';
import { buildSeries, fillGaps, alignmentReport } from '../../app/src/io/series.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const QH = 900_000;
const utc = (...a) => Date.UTC(...a);
const bytes = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)));

/** Lee un fichero y construye las series de una hoja con el mapeo propuesto. */
async function load(rel, { sheet = 0, mapping = null, opts = {} } = {}) {
  const name = rel.split('/').pop();
  const file = await readBuffer(bytes(rel), name);
  const sh = file.sheets[sheet];
  const analysis = analyzeTable(sh.rows, { delimiter: file.meta.delimiter });
  const built = buildSeries(sh.rows, mapping, { analysis, fileName: name, sheetName: sh.name, ...opts });
  return { file, sheetName: sh.name, rows: sh.rows, analysis, ...built };
}
const fx = (name, o) => load(`./fixtures/${name}`, o);
const app = (name, o) => load(`../../app/data/${name}`, o);

/** Valor de la serie en un instante (undefined si no existe). */
function at(s, ms) {
  let lo = 0;
  let hi = s.t.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid] === ms) return s.y[mid];
    if (s.t[mid] < ms) lo = mid + 1; else hi = mid - 1;
  }
  return undefined;
}
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);
function assertClean(s) {
  assert.ok(s.t instanceof Float64Array && s.y instanceof Float64Array);
  assert.equal(s.t.length, s.y.length);
  assert.equal(s.stats.n, s.t.length);
  for (let i = 1; i < s.t.length; i++) assert.ok(s.t[i] > s.t[i - 1], 'tiempos estrictamente crecientes');
  for (let i = 0; i < s.y.length; i++) assert.ok(Number.isFinite(s.y[i]));
  assert.equal(s.stats.start, s.t[0]);
  assert.equal(s.stats.end, s.t[s.t.length - 1]);
  assert.match(s.symbol, /^[A-Za-z_][A-Za-z0-9_]*$/);
}

test('horario con ; y coma decimal, fecha + hora 1–24, un día de 23 h y otro de 25 h', async () => {
  const r = await fx('horario_es.csv');
  assert.equal(r.file.meta.delimiter, ';');
  assert.deepEqual(r.analysis.columns.map((c) => c.type), ['date', 'hour', 'number']);
  assert.deepEqual(r.info.mapping.valueCols, [2]);
  assert.equal(r.info.mapping.hourCol, 1);
  assert.equal(r.series.length, 1);
  const s = r.series[0];
  assertClean(s);
  assert.equal(s.name, 'Horario es');
  assert.equal(s.unit, '€/MWh');
  assert.equal(s.freq, 'H');
  assert.equal(r.info.rows, 5376);
  // 5.376 filas − 1 (la hora repetida de octubre se funde en una).
  assert.deepEqual([s.stats.n, s.stats.duplicates, s.stats.gaps, s.stats.gapSteps, s.stats.missing], [5375, 1, 1, 1, 0]);
  assert.equal(s.stats.start, utc(2024, 2, 25, 0));
  assert.equal(s.stats.end, utc(2024, 10, 3, 23));
  assert.equal(s.y[0], 40);
  assert.equal(s.y[s.y.length - 1], 52.5);
  assert.equal(at(s, utc(2024, 2, 25, 1)), 41.25); // hora 2 → 01:00

  // Marzo (23 periodos): los periodos van en orden a las horas que existen; las 02:00 no existen.
  assert.deepEqual(r.info.clockChange.springDays, [utc(2024, 2, 31)]);
  assert.equal(at(s, utc(2024, 2, 31, 1)), 82.5); // periodo 2
  assert.equal(at(s, utc(2024, 2, 31, 2)), undefined);
  assert.equal(at(s, utc(2024, 2, 31, 3)), 83.75); // periodo 3
  assert.equal(at(s, utc(2024, 2, 31, 23)), 62.5); // periodo 23
  assert.equal(at(s, utc(2024, 3, 1, 0)), 63.75);

  // Octubre (25 periodos): los periodos 3 y 4 son las 02:00 (media); el 25 son las 23:00.
  assert.deepEqual(r.info.clockChange.fallDays, [utc(2024, 9, 27)]);
  assert.equal(at(s, utc(2024, 9, 27, 2)), (46.25 + 47.5) / 2);
  assert.equal(at(s, utc(2024, 9, 27, 3)), 48.75); // periodo 5
  assert.equal(at(s, utc(2024, 9, 27, 23)), 73.75); // periodo 25
  assert.equal(at(s, utc(2024, 9, 28, 0)), 75); // el día siguiente no se desplaza
  assert.ok(r.warnings.some((w) => /Cambio de hora de octubre: 1 día con 25 horas \(27\/10\/2024\)/.test(w)));
  assert.ok(r.warnings.some((w) => /Cambio de hora de marzo: 1 día con 23 horas \(31\/03\/2024\)/.test(w)));
  assert.ok(!r.warnings.some((w) => /no estaban ordenadas/.test(w)));

  // Otros criterios para la hora repetida.
  assert.equal(at((await fx('horario_es.csv', { opts: { duplicates: 'first' } })).series[0], utc(2024, 9, 27, 2)), 46.25);
  assert.equal(at((await fx('horario_es.csv', { opts: { duplicates: 'last' } })).series[0], utc(2024, 9, 27, 2)), 47.5);

  // Rellenar el hueco de marzo deja la serie regular.
  const filled = fillGaps(s, 'linear');
  assert.deepEqual([filled.stats.n, filled.stats.gaps, filled.stats.filled, filled.stats.regular], [5376, 0, 1, true]);
  assert.equal(at(filled, utc(2024, 2, 31, 2)), (82.5 + 83.75) / 2);
  assert.equal(at(fillGaps(s, 'ffill'), utc(2024, 2, 31, 2)), 82.5);
});

test('cuartohorario con fecha + periodo 1–96 (92 en marzo, 100 en octubre)', async () => {
  const m = await fx('qh_marzo.csv');
  assert.deepEqual(m.analysis.columns.map((c) => c.type), ['date', 'quarter', 'number']);
  const s = m.series[0];
  assertClean(s);
  assert.equal(s.freq, 'QH');
  assert.equal(s.unit, '€/MWh');
  assert.deepEqual([s.stats.n, s.stats.duplicates, s.stats.gaps, s.stats.gapSteps], [476, 0, 1, 4]);
  assert.equal(s.stats.start, utc(2025, 2, 28));
  assert.equal(s.stats.end, utc(2025, 3, 1, 23, 45));
  assert.equal(at(s, utc(2025, 2, 28, 0, 15)), 10.5); // periodo 2
  assert.equal(at(s, utc(2025, 2, 30, 1, 45)), 34.5); // periodo 8
  for (const mm of [0, 15, 30, 45]) assert.equal(at(s, utc(2025, 2, 30, 2, mm)), undefined);
  assert.equal(at(s, utc(2025, 2, 30, 3, 0)), 10); // periodo 9
  assert.deepEqual(m.info.clockChange.springDays, [utc(2025, 2, 30)]);
  assert.equal(fillGaps(s, 'linear').stats.n, 480);

  const o = await fx('qh_octubre.csv');
  const q = o.series[0];
  assertClean(q);
  assert.equal(q.freq, 'QH');
  assert.deepEqual([q.stats.n, q.stats.duplicates, q.stats.gaps], [480, 4, 0]);
  assert.equal(q.stats.regular, true);
  assert.deepEqual(o.info.clockChange.fallDays, [utc(2025, 9, 26)]);
  assert.equal(at(q, utc(2025, 9, 26, 2, 0)), 11); // media de los periodos 9 y 13
  assert.equal(at(q, utc(2025, 9, 26, 2, 45)), 12.5); // media de 12 y 16
  assert.equal(at(q, utc(2025, 9, 26, 3, 0)), 14); // periodo 17
  assert.equal(at(q, utc(2025, 9, 26, 23, 45)), 30.5); // periodo 100
  assert.ok(!o.warnings.some((w) => /no estaban ordenadas/.test(w)));
  assert.ok(o.warnings.some((w) => /100 cuartos de hora/.test(w)));
});

test('futuros diarios con dos líneas de título, cuatro productos, miles con punto y celdas sin dato', async () => {
  const r = await fx('futuros_titulo.csv');
  assert.equal(r.analysis.headerRow, 3);
  assert.equal(r.analysis.dataStart, 4);
  assert.deepEqual(r.analysis.numberFormat, { decimal: ',', thousands: '.' });
  assert.ok(r.analysis.warnings.some((w) => /saltado 2 líneas de título/.test(w)));
  assert.deepEqual(r.series.map((s) => [s.name, s.unit, s.symbol, s.freq, s.stats.n, s.stats.missing, s.stats.gaps]), [
    ['Electricidad Cal+1', '€/MWh', 'Electricidad_Cal_1', 'B', 120, 0, 0],
    ['Gas TTF Cal+1', '€/MWh', 'Gas_TTF_Cal_1', 'B', 118, 2, 2],
    ['Brent', '$/bbl', 'Brent', 'B', 119, 1, 1],
    ['Carbón API2', '$/t', 'Carbon_API2', 'B', 120, 0, 0],
  ]);
  r.series.forEach(assertClean);
  const [elec, gas, brent, coal] = r.series;
  assert.equal(elec.stats.start, utc(2024, 0, 2));
  assert.equal(elec.stats.end, utc(2024, 5, 17));
  assert.deepEqual([elec.y[0], elec.y[119]], [60, 89.75]);
  assert.deepEqual([coal.y[0], coal.y[1], coal.y[119]], [1100, 1102.5, 1397.5]); // "1.100,00"
  assert.equal(at(gas, utc(2024, 0, 16)), undefined); // "n.d." (10.ª sesión)
  assert.equal(at(gas, utc(2024, 0, 30)), undefined); // celda vacía
  assert.equal(at(brent, utc(2024, 1, 13)), undefined); // "-"
  assert.equal(at(gas, utc(2024, 0, 15)), 34.5);
  assert.deepEqual(elec.source, { fileName: 'futuros_titulo.csv', sheet: 'futuros_titulo', column: 'Electricidad Cal+1 (EUR/MWh)' });
  assert.ok(r.warnings.some((w) => w.startsWith('«Gas TTF Cal+1»: se han descartado 2 filas sin dato')));

  // Informe de solape: misma frecuencia, 117 sesiones comunes (120 − 2 − 1).
  const rep = alignmentReport(r.series);
  assert.equal(rep.sameFreq, true);
  assert.equal(rep.commonCount, 117);
  assert.deepEqual(rep.perSeries.map((p) => p.missingInCommon), [0, 2, 1, 0]);
});

test('fichero inglés: coma, punto decimal, ISO 8601 con T y desfase, cabecera entrecomillada, NA', async () => {
  const r = await fx('english_iso.csv');
  assert.equal(r.file.meta.delimiter, ',');
  assert.deepEqual(r.analysis.numberFormat, { decimal: '.', thousands: ',' });
  assert.equal(r.analysis.columns[0].type, 'datetime');
  assert.deepEqual(r.series.map((s) => [s.name, s.unit, s.freq, s.stats.n, s.stats.missing]), [
    ['Price, day-ahead', '€/MWh', 'H', 71, 1], ['volume', 'MWh', 'H', 72, 0],
  ]);
  const [price, vol] = r.series;
  // La hora de pared se conserva tal como está escrita, con +01:00 o con +02:00.
  assert.equal(price.stats.start, utc(2024, 2, 30, 0));
  assert.equal(vol.stats.end, utc(2024, 3, 1, 23));
  assert.equal(at(price, utc(2024, 2, 30, 5)), undefined);
  assert.equal(at(price, utc(2024, 2, 30, 6)), 64);
  assert.equal(at(vol, utc(2024, 2, 31, 2)), 1000 + 26 * 10.5); // escrita como …T02:00:00+02:00
  assert.equal(vol.y[71], 1745.5);
});

test('fechas mes/día/año de EE. UU. deducidas de los datos', async () => {
  const r = await fx('us_dates.csv');
  assert.equal(r.analysis.columns[0].dateFormat, 'mm/dd/yyyy');
  const s = r.series[0];
  assert.deepEqual([s.freq, s.stats.n, s.stats.start, s.stats.end, s.y[0], s.y[59]], ['D', 60, utc(2024, 0, 1), utc(2024, 1, 29), 100, 129.5]);
});

test('mensual (mm/yyyy y nombres de mes), trimestral y anual', async () => {
  const m = (await fx('mensual.csv')).series[0];
  assert.deepEqual([m.name, m.unit, m.freq, m.stats.n, m.stats.gaps], ['Índice precios', '%', 'M', 36, 0]);
  assert.deepEqual([m.stats.start, m.stats.end], [utc(2021, 0, 1), utc(2023, 11, 1)]);
  close(at(m, utc(2021, 1, 1)), 1.3);
  const n = (await fx('mensual_nombres.csv')).series[0];
  assert.deepEqual([n.name, n.freq, n.stats.n, n.stats.start, n.stats.end, n.y[35]], ['IPC general', 'M', 36, utc(2021, 0, 1), utc(2023, 11, 1), 114]);
  const q = (await fx('trimestral.csv')).series[0];
  assert.deepEqual([q.name, q.freq, q.stats.n, q.stats.start, q.stats.end, q.y[15]], ['PIB', 'Q', 16, utc(2020, 0, 1), utc(2023, 9, 1), 272.5]);
  const y = await fx('anual.csv');
  assert.deepEqual([y.analysis.columns[0].type, y.analysis.columns[0].dateFormat], ['date', 'yyyy']);
  const a = y.series[0];
  assert.deepEqual([a.name, a.unit, a.freq, a.stats.n, a.stats.start, a.stats.end, a.y[0], a.y[19]], ['Anual', '€/MWh', 'Y', 20, utc(2005, 0, 1), utc(2024, 0, 1), 40, 87.5]);
});

test('fechas de fin de mes: se llevan al día 1 para que la rejilla mensual sea regular', () => {
  const rows = [['Fecha', 'Índice general']];
  for (let m = 0; m < 24; m++) {
    const d = new Date(utc(2022, m + 1, 0));
    rows.push([`${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`, String(100 + m)]);
  }
  const r = buildSeries(rows, null, { fileName: 'ipc.csv' });
  const s = r.series[0];
  assert.deepEqual([s.freq, s.stats.n, s.stats.gaps, s.stats.start, s.stats.end], ['M', 24, 0, utc(2022, 0, 1), utc(2023, 11, 1)]);
  assert.ok(r.warnings.some((w) => /primer día de cada mes/.test(w)));
});

test('disposición larga (fecha, producto, valor)', async () => {
  const r = await fx('largo.csv');
  assert.equal(r.analysis.layout, 'long');
  assert.equal(r.info.layout, 'long');
  assert.deepEqual(r.series.map((s) => [s.name, s.symbol, s.freq, s.stats.n, s.stats.gaps, s.y[0], s.y[s.y.length - 1]]), [
    ['Cal-25', 'Cal_25', 'D', 40, 0, 50, 69.5], ['Q3-24', 'Q3_24', 'D', 40, 0, 60, 79.5], ['M+1', 'M_1', 'D', 39, 1, 70, 89.5],
  ]);
  r.series.forEach(assertClean);
  assert.equal(at(r.series[2], utc(2024, 4, 8)), undefined);
  assert.equal(r.series[0].source.label, 'Cal-25');
  // El mismo fichero leído "a lo ancho" por error mezcla productos: se ve en los duplicados.
  const wide = buildSeries(r.rows, { dateCol: 0, valueCols: [2] }, { analysis: r.analysis, fileName: 'largo.csv' });
  assert.equal(wide.series[0].stats.duplicates, 79);
});

test('windows-1252 con cabeceras acentuadas, símbolo del euro y miles', async () => {
  const r = await fx('cp1252.csv');
  assert.equal(r.file.meta.encoding, 'windows-1252');
  assert.deepEqual(r.series.map((s) => [s.name, s.unit, s.freq, s.stats.n]), [
    ['Precio electricidad España', '€/MWh', 'D', 30], ['Demanda península', 'MWh', 'D', 30],
  ]);
  assert.deepEqual([r.series[1].y[0], r.series[1].y[1], r.series[1].y[29]], [650000, 651234.5, 685800.5]);
});

test('duplicados, huecos, marcadores de dato faltante, filas desordenadas y fila de totales', async () => {
  const r = await fx('duplicados_huecos.csv');
  const s = r.series[0];
  assertClean(s);
  assert.equal(s.freq, 'D');
  assert.deepEqual(
    { n: s.stats.n, missing: s.stats.missing, duplicates: s.stats.duplicates, gaps: s.stats.gaps, gapSteps: s.stats.gapSteps, nonPositive: s.stats.nonPositive, negatives: s.stats.negatives, zeros: s.stats.zeros },
    { n: 25, missing: 5, duplicates: 2, gaps: 2, gapSteps: 8, nonPositive: 2, negatives: 1, zeros: 1 },
  );
  assert.deepEqual([r.info.badDates, r.info.sorted], [1, false]);
  assert.equal(s.stats.start, utc(2024, 0, 31)); // la fila desordenada del final
  assert.equal(s.y[0], 5);
  assert.equal(s.stats.end, utc(2024, 2, 3));
  assert.equal(s.y[24], -3.5);
  close(at(s, utc(2024, 1, 10)), (19 + 100 + 60) / 3);
  for (const d of [4, 5, 6, 7, 8, 16, 17, 18]) assert.equal(at(s, utc(2024, 1, d)), undefined);
  assert.equal(at(s, utc(2024, 1, 9)), 18);
  assert.equal(at(s, utc(2024, 1, 19)), 28);
  const text = r.warnings.join('\n');
  assert.match(text, /Se ha descartado 1 fila con fecha u hora no reconocida \(p\. ej\. «Total»\)/);
  assert.match(text, /no estaban ordenadas por fecha/);
  assert.match(text, /2 marcas de tiempo repetidas; se ha tomado la media/);
  assert.match(text, /Se han descartado 5 filas sin dato/);
  assert.match(text, /2 huecos en el eje temporal \(8 días sin dato\)/);
  assert.match(text, /2 valores ≤ 0/);

  assert.equal(at((await fx('duplicados_huecos.csv', { opts: { duplicates: 'last' } })).series[0], utc(2024, 1, 10)), 60);
  assert.equal(at((await fx('duplicados_huecos.csv', { opts: { duplicates: 'first' } })).series[0], utc(2024, 1, 10)), 19);

  const ff = fillGaps(s, 'ffill');
  assert.deepEqual([ff.stats.n, ff.stats.gaps, ff.stats.filled], [33, 0, 8]);
  assert.equal(at(ff, utc(2024, 1, 6)), 12);
  const lin = fillGaps(s, 'linear');
  close(at(lin, utc(2024, 1, 6)), 12 + (18 - 12) * (3 / 6));
  assert.equal(fillGaps(s, 'none'), s);
});

test('formatos numéricos: moneda, porcentaje, negativos entre paréntesis y miles con espacio', async () => {
  const r = await fx('formatos_numeros.csv');
  assert.deepEqual(r.series.map((s) => [s.unit, s.y[0], s.y[1], s.y[11]]), [
    ['€', 45.3, 46.3, 56.3], ['%', -2.5, -2, 3], ['', 1500, -1600, -2600], ['', 12000, 12250, 14750],
  ]);
});

test('UTF-16 con tabuladores ("texto Unicode" de Excel)', async () => {
  const r = await fx('utf16.txt');
  const s = r.series[0];
  assert.deepEqual([s.freq, s.stats.n, s.y[0], s.y[9], s.stats.end], ['D', 10, 30, 39, utc(2024, 0, 10)]);
});

test('casos límite: vacío, solo cabecera, una sola columna y sin columna de fecha', async () => {
  await assert.rejects(fx('vacio.csv'), { message: MSG.empty });

  const h = await fx('solo_cabecera.csv');
  assert.deepEqual(h.series, []);
  assert.deepEqual(h.warnings, ['La tabla no tiene filas de datos.']);

  // Una columna de números sin fechas: hace falta decir cuándo empieza y cada cuánto.
  await assert.rejects(fx('una_columna.csv'), /no tiene columna de fechas: indica la fecha del primer dato y la frecuencia/);
  const one = await fx('una_columna.csv', { opts: { start: utc(2024, 0, 1), freq: 'D' } });
  assert.equal(one.analysis.suggestion.dateCol, null);
  const s = one.series[0];
  assert.deepEqual([s.name, s.freq, s.stats.n, s.stats.start, s.stats.end, s.y[0], s.y[39]], ['Una columna', 'D', 40, utc(2024, 0, 1), utc(2024, 1, 9), 20, 39.5]);

  // Dos columnas numéricas, eje de días laborables que empieza en sábado → primer lunes.
  const two = await fx('sin_fecha.csv', { opts: { start: '06/01/2024', freq: 'B' } });
  assert.deepEqual(two.series.map((x) => [x.name, x.freq, x.stats.n, x.stats.start]), [
    ['Sin fecha · Precio', 'B', 40, utc(2024, 0, 8)], ['Volumen', 'B', 40, utc(2024, 0, 8)],
  ]);
  const hourly = await fx('una_columna.csv', { opts: { start: utc(2024, 0, 1, 5, 20), freq: 'H' } });
  assert.deepEqual([hourly.series[0].freq, hourly.series[0].stats.start, hourly.series[0].stats.end], ['H', utc(2024, 0, 1, 5), utc(2024, 0, 2, 20)]);

  // Mapeos imposibles: errores en castellano.
  assert.throws(() => buildSeries(one.rows, { dateCol: 7, valueCols: [0] }), /La columna indicada para la fecha no existe/);
  assert.deepEqual(buildSeries(one.rows, { dateCol: null, valueCols: [] }).warnings, ['No se ha indicado ninguna columna de valores.']);
  assert.deepEqual(buildSeries([], null).warnings, ['La tabla está vacía.']);
  // Columna de fechas que no lo es: ninguna fecha legible.
  const bad = buildSeries(two.rows, { dateCol: 0, valueCols: [1] }, { dateFormat: 'yyyy-mm-dd' });
  assert.deepEqual(bad.series, []);
  assert.match(bad.warnings[0], /No se ha podido leer ninguna fecha/);
});

test('.xlsx con celdas de fecha reales, fila de título, celda vacía y dos hojas', async () => {
  const spot = await fx('fechas_reales.xlsx', { sheet: 0 });
  assert.equal(spot.file.kind, 'xlsx');
  assert.deepEqual(spot.file.sheets.map((s) => s.name), ['Spot', 'Gas TTF']);
  assert.equal(spot.analysis.headerRow, 2);
  assert.deepEqual(spot.analysis.columns.map((c) => c.type), ['date', 'number', 'text']);
  const s = spot.series[0];
  assertClean(s);
  // Cabecera genérica ("Precio") → el nombre sale de la hoja.
  assert.deepEqual([s.name, s.unit, s.freq, s.stats.n, s.stats.missing, s.stats.gaps], ['Spot', '€/MWh', 'D', 49, 1, 1]);
  assert.deepEqual([s.stats.start, s.stats.end, s.y[0], s.y[48]], [utc(2024, 0, 1), utc(2024, 1, 19), 70, 106.75]);
  assert.equal(at(s, utc(2024, 0, 13)), undefined);

  const gas = await fx('fechas_reales.xlsx', { sheet: 1 });
  const g = gas.series[0];
  assert.equal(gas.analysis.columns[0].type, 'datetime');
  assert.deepEqual([g.name, g.unit, g.freq, g.stats.n, g.stats.start, g.stats.end], ['TTF', '€/MWh', 'H', 72, utc(2024, 2, 30, 0), utc(2024, 3, 1, 23)]);
  close(at(g, utc(2024, 2, 31, 2)), 30.2); // hora de pared de la celda, sin cambios de huso
});

test('.xlsx con fechas y números como texto, y con fecha + hora (día de 23 h)', async () => {
  const t = await fx('fechas_texto.xlsx');
  assert.deepEqual(t.analysis.columns.map((c) => [c.type, c.dateFormat ?? null]), [['date', 'dd/mm/yyyy'], ['number', null]]);
  const s = t.series[0];
  assert.deepEqual([s.name, s.freq, s.stats.n, s.stats.start, s.stats.end, s.y[0]], ['Fechas texto', 'D', 40, utc(2024, 0, 1), utc(2024, 1, 9), 25]);
  close(s.y[39], 36.7);

  const h = await fx('fecha_hora.xlsx');
  assert.deepEqual(h.analysis.columns.map((c) => c.type), ['date', 'hour', 'number']);
  const x = h.series[0];
  assertClean(x);
  assert.deepEqual([x.name, x.freq, x.stats.n, x.stats.gaps, x.stats.duplicates], ['Horario', 'H', 119, 1, 0]);
  assert.deepEqual(h.info.clockChange.springDays, [utc(2024, 2, 31)]);
  assert.equal(at(x, utc(2024, 2, 31, 2)), undefined);
  assert.equal(at(x, utc(2024, 2, 31, 3)), 40 + ((48 + 2) % 37) * 1.25); // tercer periodo del día
  assert.equal(x.stats.end, utc(2024, 3, 2, 23));
});

test('columna de hora 0–23 (hora de pared), hora del día en texto y hora + cuarto 1–4', () => {
  const mk = (header, gen) => {
    const rows = [header];
    for (let d = 1; d <= 3; d++) gen(rows, `0${d}/01/2024`);
    return rows;
  };
  const zero = mk(['Dia', 'Hora', 'PVPC'], (rows, d) => { for (let h = 0; h < 24; h++) rows.push([d, String(h), String(40 + h)]); });
  const a = buildSeries(zero, null).series[0];
  assert.deepEqual([a.name, a.freq, a.stats.n, a.stats.start, a.stats.end, at(a, utc(2024, 0, 2, 0)), at(a, utc(2024, 0, 2, 23))], ['PVPC', 'H', 72, utc(2024, 0, 1, 0), utc(2024, 0, 3, 23), 40, 63]);

  const text = mk(['Fecha', 'Hora', 'Precio spot'], (rows, d) => { for (let h = 0; h < 24; h++) rows.push([d, `${String(h).padStart(2, '0')}:00`, String(40 + h)]); });
  const b = buildSeries(text, null);
  assert.equal(b.info.mapping.timeCol, 1);
  assert.deepEqual([b.series[0].freq, b.series[0].stats.n, at(b.series[0], utc(2024, 0, 3, 13))], ['H', 72, 53]);

  const hq = mk(['Fecha', 'Hora', 'Cuarto', 'Precio spot'], (rows, d) => { for (let h = 1; h <= 24; h++) for (let q = 1; q <= 4; q++) rows.push([d, String(h), String(q), `${40 + h},${q}`]); });
  const c = buildSeries(hq, null);
  assert.deepEqual([c.info.mapping.hourCol, c.info.mapping.quarterCol], [1, 2]);
  const s = c.series[0];
  assert.deepEqual([s.freq, s.stats.n, s.stats.start, s.stats.end], ['QH', 288, utc(2024, 0, 1, 0, 0), utc(2024, 0, 3, 23, 45)]);
  assert.equal(at(s, utc(2024, 0, 1, 0, 15)), 41.2); // hora 1, cuarto 2
  assert.equal(at(s, utc(2024, 0, 2, 13, 45)), 54.4); // hora 14, cuarto 4

  // Disposición larga con columna de hora.
  const long = [['fecha', 'hora', 'sistema', 'precio']];
  for (let d = 1; d <= 3; d++) for (let h = 1; h <= 24; h++) for (const z of ['ES', 'PT']) long.push([`0${d}/01/2024`, String(h), z, String(40 + h + (z === 'PT' ? 1 : 0))]);
  const l = buildSeries(long, null);
  assert.deepEqual(l.series.map((x) => [x.name, x.freq, x.stats.n, x.stats.duplicates, at(x, utc(2024, 0, 1, 0))]), [['ES', 'H', 72, 0, 41], ['PT', 'H', 72, 0, 42]]);
});

test('fichero tipo OMIE (año;mes;día;hora;precios) con título y asterisco final', () => {
  const lines = [['MARGINALPDBC', '']];
  for (let d = 1; d <= 5; d++) for (let h = 1; h <= 24; h++) lines.push(['2024', '01', String(d).padStart(2, '0'), String(h), (60 + h * 0.5).toFixed(2), (61 + h * 0.5).toFixed(2), '']);
  lines.push(['*']);
  const r = buildSeries(lines, null, { fileName: 'marginalpdbc_20240105.1', delimiter: ';' });
  assert.equal(r.series.length, 2);
  assert.deepEqual(r.series.map((s) => [s.freq, s.stats.n, s.stats.start, s.stats.end, s.y[0]]), [
    ['H', 120, utc(2024, 0, 1, 0), utc(2024, 0, 5, 23), 60.5], ['H', 120, utc(2024, 0, 1, 0), utc(2024, 0, 5, 23), 61.5],
  ]);
  assert.equal(r.info.badDates, 1);
  assert.notEqual(r.series[0].name, r.series[1].name);
  assert.notEqual(r.series[0].symbol, r.series[1].symbol);
});

// ── Los ejemplos que trae la propia aplicación ───────────────────────────────

const catalog = JSON.parse(bytes('../../app/data/ejemplos.json').toString('utf8'));
const dataset = (id) => catalog.datasets.find((d) => d.id === id);

test('app/data/spot_es_diario.csv: dos líneas de título, diario', async () => {
  const r = await app('spot_es_diario.csv');
  const meta = dataset('spot_diario');
  assert.equal(r.analysis.headerRow, 2);
  assert.ok(r.analysis.warnings.some((w) => /saltado 2 líneas de título/.test(w)));
  assert.equal(r.series.length, 1);
  const s = r.series[0];
  assertClean(s);
  assert.equal(s.freq, meta.freq);
  assert.equal(s.stats.n, meta.rows);
  assert.equal(s.unit, meta.columns[0].unit);
  assert.deepEqual([s.stats.n, s.stats.start, s.stats.end, s.y[0], s.y[1], s.y[1817]], [1818, utc(2022, 0, 1), utc(2026, 11, 23), 122.63, 136.97, 140.97]);
  assert.deepEqual([s.stats.missing, s.stats.duplicates, s.stats.gaps, s.stats.regular], [0, 0, 0, true]);
  assert.deepEqual(r.warnings, []);
});

test('app/data/spot_es_horario.csv: Fecha;Hora;Precio con días de 23 y 25 periodos', async () => {
  const r = await app('spot_es_horario.csv');
  const meta = dataset('spot_horario');
  assert.deepEqual(r.analysis.columns.map((c) => c.type), ['date', 'hour', 'number']);
  assert.equal(r.info.rows, meta.rows);
  const s = r.series[0];
  assertClean(s);
  assert.equal(s.freq, meta.freq);
  assert.equal(s.unit, meta.columns[0].unit);
  // 17.520 filas: dos horas repetidas (octubre de 2025 y de 2026) y dos inexistentes (marzo).
  assert.deepEqual([s.stats.n, s.stats.duplicates, s.stats.gaps, s.stats.gapSteps, s.stats.missing], [17518, 2, 2, 2, 0]);
  assert.deepEqual([s.stats.start, s.stats.end, s.y[0], s.y[17517]], [utc(2024, 11, 24, 0), utc(2026, 11, 23, 23), 85.08, 151.28]);
  assert.deepEqual(r.info.clockChange, { fallDays: [utc(2025, 9, 26), utc(2026, 9, 25)], springDays: [utc(2025, 2, 30), utc(2026, 2, 29)] });
  assert.equal(at(s, utc(2024, 11, 24, 3)), 65); // hora 4
  close(at(s, utc(2025, 9, 26, 2)), (63.11 + 57.35) / 2); // periodos 3 y 4
  assert.equal(at(s, utc(2025, 9, 26, 3)), 58.55); // periodo 5
  assert.equal(at(s, utc(2025, 9, 26, 23)), 89.78); // periodo 25
  assert.equal(at(s, utc(2025, 2, 30, 2)), undefined);
  assert.equal(at(s, utc(2025, 2, 30, 22)), 25.63); // periodo 22 del día de 23
  assert.equal(at(s, utc(2025, 2, 30, 23)), 10.63); // periodo 23
  assert.ok(s.stats.nonPositive > 0 && s.stats.negatives > 0); // el spot tiene ceros y negativos
  const filled = fillGaps(s, 'linear');
  assert.deepEqual([filled.stats.n, filled.stats.regular], [17520, true]);
  assert.equal((filled.stats.end - filled.stats.start) / HOUR + 1, 17520);
});

test('app/data/spot_es_cuartohorario.csv: marcas de tiempo duplicadas en el cambio de hora de octubre', async () => {
  const r = await app('spot_es_cuartohorario.csv');
  const meta = dataset('spot_qh');
  assert.equal(r.analysis.columns[0].type, 'datetime');
  assert.equal(r.info.rows, meta.rows);
  const s = r.series[0];
  assertClean(s);
  assert.equal(s.freq, meta.freq);
  assert.deepEqual([s.stats.n, s.stats.duplicates, s.stats.gaps, s.stats.regular], [5760, 4, 0, true]);
  assert.deepEqual([s.stats.start, s.stats.end, s.y[0], s.y[5759]], [utc(2026, 9, 25, 0, 0), utc(2026, 11, 23, 23, 45), 215.8, 142]);
  close(at(s, utc(2026, 9, 25, 2, 0)), (154.94 + 142.23) / 2);
  close(at(s, utc(2026, 9, 25, 2, 45)), (142.45 + 120.6) / 2);
  assert.equal(at(s, utc(2026, 9, 25, 3, 0)), 120);
  assert.equal((s.stats.end - s.stats.start) / QH + 1, 5760);
  assert.ok(r.warnings.some((w) => /4 marcas de tiempo repetidas/.test(w)));
});

test('app/data/futuros_sinteticos.csv: tres columnas de valores, días laborables', async () => {
  const r = await app('futuros_sinteticos.csv');
  const meta = dataset('futuros');
  assert.deepEqual(r.info.mapping.valueCols, [1, 2, 3]);
  assert.deepEqual(r.series.map((s) => [s.name, s.unit, s.freq, s.stats.n, s.y[0], s.y[779]]), [
    ['Electricidad Cal+1', '€/MWh', 'B', 780, 64, 35.67], ['Gas TTF Cal+1', '€/MWh', 'B', 780, 31, 30.89], ['CO2 EUA Dic', '€/t', 'B', 780, 72, 60.28],
  ]);
  r.series.forEach((s, i) => {
    assertClean(s);
    assert.equal(s.freq, meta.freq);
    assert.equal(s.stats.n, meta.rows);
    assert.equal(s.unit, meta.columns[i].unit);
    assert.deepEqual([s.stats.start, s.stats.end, s.stats.gaps], [utc(2023, 11, 28), utc(2026, 11, 23), 0]);
  });
  const rep = alignmentReport(r.series);
  assert.deepEqual([rep.sameFreq, rep.commonCount, rep.commonStart, rep.commonEnd], [true, 780, utc(2023, 11, 28), utc(2026, 11, 23)]);
  assert.deepEqual(rep.warnings, []);
});

test('varios archivos a la vez (uno por variable) con readFiles', async () => {
  const names = ['spot_es_diario.csv', 'futuros_sinteticos.csv'];
  const files = names.map((n) => new File([bytes(`../../app/data/${n}`)], n));
  files.push(new File([bytes('./fixtures/antiguo.xls')], 'viejo.xls'));
  const read = await readFiles(files);
  assert.deepEqual(read.map((f) => f.ok), [true, true, false]);
  const all = [];
  for (const f of read.filter((x) => x.ok)) {
    for (const sh of f.sheets) all.push(...buildSeries(sh.rows, null, { fileName: f.name, sheetName: sh.name, delimiter: f.meta.delimiter }).series);
  }
  assert.deepEqual(all.map((s) => s.name), ['Spot es diario', 'Electricidad Cal+1', 'Gas TTF Cal+1', 'CO2 EUA Dic']);
  const rep = alignmentReport(all);
  // Diario (todos los días) frente a días laborables: se avisa y la intersección son las 780 sesiones.
  assert.equal(rep.sameFreq, false);
  assert.equal(rep.commonCount, 780);
  assert.equal(rep.commonStart, utc(2023, 11, 28));
  assert.ok(rep.warnings.some((w) => /días laborables/.test(w)));
  assert.equal((rep.commonEnd - rep.commonStart) / DAY, 1091);
});
