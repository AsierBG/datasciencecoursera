// Utilidades sobre series ya construidas: huecos, cambio de frecuencia, recorte, alineación.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { nextTime } from '../../app/src/engine/core/time.js';
import {
  fillGaps, resample, trimRange, alignSeries, alignmentReport, seriesStats, bucketStart, buildSeries, FREQ_RANK,
} from '../../app/src/io/series.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const utc = (...a) => Date.UTC(...a);

/** Serie regular de n puntos desde `start` con valores f(i). */
function make(name, freq, start, n, f = (i) => i) {
  const t = new Float64Array(n);
  const y = new Float64Array(n);
  let cur = start;
  for (let i = 0; i < n; i++) { t[i] = cur; y[i] = f(i); cur = nextTime(cur, freq); }
  return { name, unit: '', symbol: name, t, y, freq, stats: seriesStats(t, y, freq) };
}
/** Quita los índices indicados. */
function drop(s, idx) {
  const keep = [];
  for (let i = 0; i < s.t.length; i++) if (!idx.includes(i)) keep.push(i);
  const t = Float64Array.from(keep, (i) => s.t[i]);
  const y = Float64Array.from(keep, (i) => s.y[i]);
  return { ...s, t, y, stats: seriesStats(t, y, s.freq) };
}

test('seriesStats: huecos, pasos que faltan y valores no positivos', () => {
  const s = drop(make('x', 'D', utc(2024, 0, 1), 20, (i) => i - 2), [5, 6, 12]);
  assert.deepEqual(
    [s.stats.n, s.stats.gaps, s.stats.gapSteps, s.stats.nonPositive, s.stats.negatives, s.stats.zeros, s.stats.min, s.stats.max, s.stats.regular],
    [17, 2, 3, 3, 2, 1, -2, 17, false],
  );
  const empty = seriesStats(new Float64Array(0), new Float64Array(0), 'D');
  assert.equal(empty.n, 0);
  assert.ok(Number.isNaN(empty.start));
  // En días laborables el fin de semana no es un hueco, un festivo sí.
  const b = drop(make('b', 'B', utc(2024, 0, 1), 15), [3]);
  assert.deepEqual([b.stats.gaps, b.stats.gapSteps], [1, 1]);
});

test('fillGaps: none, ffill y linear; respeta la rejilla de cada frecuencia', () => {
  const base = make('h', 'H', utc(2024, 2, 30, 20), 12, (i) => 10 * i);
  const s = drop(base, [3, 4, 5, 9]);
  assert.equal(fillGaps(s, 'none'), s);
  const ff = fillGaps(s, 'ffill');
  assert.deepEqual(Array.from(ff.t), Array.from(base.t));
  assert.deepEqual(Array.from(ff.y), [0, 10, 20, 20, 20, 20, 60, 70, 80, 80, 100, 110]);
  assert.deepEqual([ff.stats.n, ff.stats.gaps, ff.stats.filled, ff.stats.regular], [12, 0, 4, true]);
  const lin = fillGaps(s, 'linear');
  assert.deepEqual(Array.from(lin.y), [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110]);
  assert.notEqual(lin.t, s.t);
  assert.equal(s.t.length, 8); // no modifica la original

  // Días laborables: se rellena el festivo, no el fin de semana.
  const b = drop(make('b', 'B', utc(2024, 0, 1), 10, (i) => i), [3]); // falta el jueves 4
  const fb = fillGaps(b, 'linear');
  assert.equal(fb.stats.n, 10);
  assert.equal(fb.t[3], utc(2024, 0, 4));
  assert.equal(fb.y[3], 3);
  for (const ms of fb.t) assert.ok([1, 2, 3, 4, 5].includes(new Date(ms).getUTCDay()));

  // Mensual: interpola en el tiempo (meses de distinta longitud).
  const m = drop(make('m', 'M', utc(2024, 0, 1), 4, (i) => [0, 0, 0, 91][i]), [1, 2]);
  const fm = fillGaps(m, 'linear');
  assert.deepEqual(Array.from(fm.t), [utc(2024, 0, 1), utc(2024, 1, 1), utc(2024, 2, 1), utc(2024, 3, 1)]);
  assert.deepEqual(Array.from(fm.y), [0, 31, 60, 91]);

  const nothing = fillGaps(base, 'linear');
  assert.equal(nothing.stats.filled, 0);
  assert.throws(() => fillGaps(s, 'spline'), /Método de relleno desconocido/);
  assert.throws(() => fillGaps({ t: Float64Array.of(0, 5, 1000, 4000), y: new Float64Array(4), freq: null }, 'ffill'), /no tiene una frecuencia reconocida/);
  const huge = { t: Float64Array.of(utc(1990, 0, 1), utc(1990, 0, 1, 0, 15), utc(1990, 0, 1, 0, 30), utc(2200, 0, 1)), y: new Float64Array(4), freq: 'QH' };
  assert.throws(() => fillGaps(huge, 'ffill'), /demasiado grandes/);
});

test('resample: cuartohorario → horario → diario, con las seis agregaciones', () => {
  // 3 días de cuartos de hora, valor = índice del cuarto dentro del día (0…95).
  const qh = make('q', 'QH', utc(2024, 0, 1), 3 * 96, (i) => i % 96);
  const h = resample(qh, 'H', 'mean');
  assert.equal(h.freq, 'H');
  assert.equal(h.stats.n, 72);
  assert.deepEqual([h.t[0], h.t[1], h.t[71]], [utc(2024, 0, 1, 0), utc(2024, 0, 1, 1), utc(2024, 0, 3, 23)]); // etiqueta = inicio
  assert.deepEqual([h.y[0], h.y[1], h.y[23]], [1.5, 5.5, 93.5]);
  assert.deepEqual(h.resampled, { from: 'QH', to: 'H', agg: 'mean' });
  assert.equal(h.stats.partialBuckets, 0);
  const d = (agg) => resample(qh, 'D', agg);
  assert.deepEqual(Array.from(d('mean').t), [utc(2024, 0, 1), utc(2024, 0, 2), utc(2024, 0, 3)]);
  assert.deepEqual(Array.from(d('mean').y), [47.5, 47.5, 47.5]);
  assert.deepEqual(Array.from(d('sum').y), [4560, 4560, 4560]);
  assert.deepEqual(Array.from(d('first').y), [0, 0, 0]);
  assert.deepEqual(Array.from(d('last').y), [95, 95, 95]);
  assert.deepEqual(Array.from(d('min').y), [0, 0, 0]);
  assert.deepEqual(Array.from(d('max').y), [95, 95, 95]);
  // Encadenado QH → H → D da lo mismo que directo (medias de grupos iguales).
  assert.deepEqual(Array.from(resample(h, 'D', 'mean').y), [47.5, 47.5, 47.5]);
  // Un día incompleto se cuenta como intervalo parcial.
  const cut = trimRange(qh, utc(2024, 0, 1, 6), null);
  assert.equal(resample(cut, 'D', 'sum').stats.partialBuckets, 1);
});

test('resample: diario → laborables, semanal, mensual, trimestral y anual', () => {
  // 2024 entero, valor = día del año (1…366).
  const d = make('d', 'D', utc(2024, 0, 1), 366, (i) => i + 1);
  const b = resample(d, 'B', 'mean');
  assert.equal(b.freq, 'B');
  assert.equal(b.stats.n, 262); // laborables de 2024
  assert.deepEqual([b.t[0], b.t[4], b.t[5], b.y[5]], [utc(2024, 0, 1), utc(2024, 0, 5), utc(2024, 0, 8), 8]); // se salta el fin de semana
  assert.equal(b.stats.gaps, 0);

  const w = resample(d, 'W', 'last');
  assert.equal(w.freq, 'W');
  assert.deepEqual([w.t[0], w.t[1], w.y[0], w.y[1]], [utc(2024, 0, 1), utc(2024, 0, 8), 7, 14]); // el 1/1/2024 es lunes
  assert.equal(w.stats.n, 53);
  assert.equal(w.stats.partialBuckets, 1); // la última semana solo tiene lunes y martes
  // Una fecha a mitad de semana se etiqueta con su lunes.
  assert.equal(bucketStart(utc(2024, 0, 11, 15, 30), 'W'), utc(2024, 0, 8));

  const m = resample(d, 'M', 'mean');
  assert.equal(m.stats.n, 12);
  assert.deepEqual([m.t[0], m.t[1], m.t[11]], [utc(2024, 0, 1), utc(2024, 1, 1), utc(2024, 11, 1)]);
  assert.deepEqual([m.y[0], m.y[1]], [16, 46]); // medias de 1…31 y de 32…60
  assert.equal(m.stats.gaps, 0);
  assert.equal(m.stats.partialBuckets, 0);

  const q = resample(d, 'Q', 'sum');
  assert.deepEqual(Array.from(q.t), [utc(2024, 0, 1), utc(2024, 3, 1), utc(2024, 6, 1), utc(2024, 9, 1)]);
  assert.equal(q.y[0], (91 * 92) / 2);
  const y = resample(d, 'Y', 'max');
  assert.deepEqual([Array.from(y.t), Array.from(y.y)], [[utc(2024, 0, 1)], [366]]);
  // Mensual → trimestral → anual.
  assert.deepEqual(Array.from(resample(resample(m, 'Q', 'first'), 'Y', 'first').y), [16]);
  // De laborables a mensual.
  assert.equal(resample(b, 'M', 'first').y[1], 32); // 1 de febrero de 2024, jueves
  // Horario directamente a laborables: agrupa por día y descarta sábados y domingos.
  const hourly = make('h', 'H', utc(2024, 0, 5), 4 * 24, (i) => Math.floor(i / 24)); // vie, sáb, dom, lun
  const hb = resample(hourly, 'B', 'mean');
  assert.deepEqual([Array.from(hb.t), Array.from(hb.y)], [[utc(2024, 0, 5), utc(2024, 0, 8)], [0, 3]]);
});

test('resample: se niega a ir hacia frecuencias más finas y valida argumentos', () => {
  const d = make('d', 'D', utc(2024, 0, 1), 30);
  assert.throws(() => resample(d, 'H'), /No se puede pasar de frecuencia diaria \(todos los días\) a horaria: el destino es más fino/);
  assert.throws(() => resample(make('m', 'M', utc(2024, 0, 1), 12), 'D'), /más fino que los datos/);
  assert.throws(() => resample(make('b', 'B', utc(2024, 0, 1), 12), 'D'), /más fino que los datos/);
  assert.throws(() => resample(d, 'Z'), /Frecuencia de destino desconocida/);
  assert.throws(() => resample(d, 'W', 'mediana'), /Agregación desconocida/);
  // Misma frecuencia: copia.
  const same = resample(d, 'D');
  assert.notEqual(same.t, d.t);
  assert.deepEqual(Array.from(same.y), Array.from(d.y));
  assert.ok(FREQ_RANK.QH < FREQ_RANK.H && FREQ_RANK.D < FREQ_RANK.B && FREQ_RANK.Q < FREQ_RANK.Y);
});

test('trimRange: límites incluidos y abiertos', () => {
  const d = make('d', 'D', utc(2024, 0, 1), 31);
  const mid = trimRange(d, utc(2024, 0, 10), utc(2024, 0, 20));
  assert.deepEqual([mid.stats.n, mid.t[0], mid.t[10], mid.y[0], mid.freq], [11, utc(2024, 0, 10), utc(2024, 0, 20), 9, 'D']);
  assert.equal(trimRange(d, null, utc(2024, 0, 5)).stats.n, 5);
  assert.equal(trimRange(d, utc(2024, 0, 30), undefined).stats.n, 2);
  assert.equal(trimRange(d, null, null).stats.n, 31);
  assert.equal(trimRange(d, utc(2025, 0, 1), null).stats.n, 0);
  assert.equal(trimRange(d, utc(2024, 0, 10, 12), utc(2024, 0, 12, 12)).stats.n, 2);
  assert.equal(d.t.length, 31);
});

test('alignSeries: intersección exacta de marcas de tiempo', () => {
  const a = make('a', 'D', utc(2024, 0, 1), 10, (i) => i);
  const b = drop(make('b', 'D', utc(2024, 0, 3), 10, (i) => 100 + i), [2]); // 3…12 de enero sin el 5
  const c = make('c', 'D', utc(2024, 0, 4), 4, (i) => 1000 + i); // 4…7
  const { t, ys } = alignSeries([a, b, c]);
  assert.deepEqual(Array.from(t), [utc(2024, 0, 4), utc(2024, 0, 6), utc(2024, 0, 7)]);
  assert.deepEqual(ys.map((y) => Array.from(y)), [[3, 5, 6], [101, 103, 104], [1000, 1002, 1003]]);
  assert.deepEqual(alignSeries([]), { t: new Float64Array(0), ys: [] });
  const one = alignSeries([a]);
  assert.deepEqual(Array.from(one.ys[0]), Array.from(a.y));
  assert.notEqual(one.t, a.t);
  const none = alignSeries([a, make('z', 'D', utc(2025, 0, 1), 5)]);
  assert.equal(none.t.length, 0);
  assert.equal(none.ys.length, 2);
});

test('alignmentReport: misma frecuencia con solape parcial', () => {
  const a = make('Spot', 'D', utc(2024, 0, 1), 400);
  const b = drop(make('Gas', 'D', utc(2024, 2, 1), 200), [10, 11, 50]);
  const r = alignmentReport([a, b]);
  assert.deepEqual(r.freqs, [{ name: 'Spot', freq: 'D' }, { name: 'Gas', freq: 'D' }]);
  assert.equal(r.sameFreq, true);
  assert.equal(r.suggestedFreq, 'D');
  assert.deepEqual([r.commonStart, r.commonEnd], [utc(2024, 2, 1), b.t[b.t.length - 1]]);
  assert.equal(r.commonCount, 197);
  assert.equal(r.unionCount, 200);
  assert.deepEqual(r.perSeries.map((p) => [p.name, p.n, p.inCommon, p.missingInCommon]), [['Spot', 400, 200, 0], ['Gas', 197, 197, 3]]);
  assert.equal(r.perSeries[0].start, utc(2024, 0, 1));
  assert.ok(r.warnings.some((w) => /«Spot» pierde el 51 % de sus datos/.test(w)));
});

test('alignmentReport: frecuencias distintas, sin solape, pocas observaciones y casos triviales', () => {
  const hourly = make('Spot horario', 'H', utc(2024, 0, 1), 24 * 60);
  const daily = make('Gas', 'D', utc(2024, 0, 1), 60);
  const r = alignmentReport([hourly, daily]);
  assert.equal(r.sameFreq, false);
  assert.equal(r.suggestedFreq, 'D');
  assert.equal(r.commonCount, 60); // las medianoches coinciden
  assert.ok(r.warnings.some((w) => /frecuencias distintas \(horaria, diaria \(todos los días\)\).*agrega las más finas a frecuencia diaria/.test(w)));
  // Tras agregar el horario a diario, todo cuadra.
  const ok = alignmentReport([resample(hourly, 'D'), daily]);
  assert.deepEqual([ok.sameFreq, ok.commonCount, ok.warnings.length], [true, 60, 1]);
  assert.match(ok.warnings[0], /60 observaciones comunes/);

  const apart = alignmentReport([make('a', 'D', utc(2020, 0, 1), 50), make('b', 'D', utc(2024, 0, 1), 50)]);
  assert.deepEqual([apart.commonStart, apart.commonEnd, apart.commonCount], [null, null, 0]);
  assert.ok(apart.warnings.some((w) => /no coinciden en el tiempo/.test(w)));

  const few = alignmentReport([make('a', 'M', utc(2023, 0, 1), 24), make('b', 'M', utc(2024, 0, 1), 24)]);
  assert.equal(few.commonCount, 12);
  assert.ok(few.warnings.some((w) => /Solo hay 12 observaciones comunes/.test(w)));

  // Horas desplazadas: se solapan pero no coincide ninguna marca.
  const shifted = make('b', 'H', utc(2024, 0, 1, 0, 30), 100);
  const off = alignmentReport([make('a', 'H', utc(2024, 0, 1), 100), shifted]);
  assert.equal(off.commonCount, 0);
  assert.ok(off.warnings.some((w) => /ninguna marca de tiempo coincide/.test(w)));

  const single = alignmentReport([daily]);
  assert.deepEqual([single.sameFreq, single.commonCount, single.warnings.length], [true, 60, 0]);
  const none = alignmentReport([]);
  assert.deepEqual([none.sameFreq, none.commonCount, none.perSeries.length], [false, 0, 0]);
  const withEmpty = alignmentReport([daily, { name: 'vacía', t: new Float64Array(0), y: new Float64Array(0), freq: null }]);
  assert.ok(withEmpty.warnings.some((w) => /está vacía/.test(w)));
});

test('buildSeries: nombres, unidades y símbolos forzados o deducidos sin choques', () => {
  const rows = [['Fecha', 'Precio', 'Precio', 'Valor (EUR/MWh)']];
  for (let d = 1; d <= 9; d++) rows.push([`0${d}/01/2024`, String(d), String(10 + d), String(20 + d)]);
  const r = buildSeries(rows, null, { fileName: 'pool.csv' });
  assert.equal(new Set(r.series.map((s) => s.name)).size, 3);
  assert.equal(new Set(r.series.map((s) => s.symbol.toLowerCase())).size, 3);
  assert.equal(r.series[2].unit, '€/MWh');
  const forced = buildSeries(rows, { dateCol: 0, valueCols: [1, 3] }, { names: { 1: 'Pool España', 3: 'Pool Portugal' }, units: { 1: '€/MWh' } });
  assert.deepEqual(forced.series.map((s) => [s.name, s.unit, s.symbol]), [['Pool España', '€/MWh', 'Pool_Espana'], ['Pool Portugal', '€/MWh', 'Pool_Portugal']]);
  // Porcentajes como fracción.
  const pct = buildSeries([['Fecha', 'Tipo'], ['01/01/2024', '2,5 %'], ['02/01/2024', '3 %'], ['03/01/2024', '3,5 %']], null, { percent: 'fraction' });
  assert.deepEqual(Array.from(pct.series[0].y), [0.025, 0.03, 0.035]);
  // Una serie diaria con hora fija (cierre a las 18:00) se normaliza a medianoche para poder alinearla.
  const closing = [['Fecha', 'Cierre TTF']];
  for (let d = 1; d <= 9; d++) closing.push([`2024-01-0${d} 18:00`, String(30 + d)]);
  const c = buildSeries(closing, null);
  assert.deepEqual([c.series[0].freq, c.series[0].t[0], c.series[0].t[8]], ['D', utc(2024, 0, 1), utc(2024, 0, 9)]);
  assert.ok(c.warnings.some((w) => /se ha descartado la hora/.test(w)));
  assert.equal(MIN * 60, HOUR);
  assert.equal(HOUR * 24, DAY);
});
