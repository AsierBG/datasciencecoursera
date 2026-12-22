// QQPlot — cuantiles de la muestra frente a los de una distribución teórica.
// Si los puntos siguen la recta, la muestra se parece a esa distribución; lo que se separa
// en los extremos son las colas.

import {
  html, useMemo, EChart, tipEl, overlaySeries, hiddenAxis, axisTickFormatter, valueFormat, niceScale,
  sortedFinite, quantileSorted, normInv, tableNote, len, seriesColor, alpha, unitGraphic, xTitle, int, num,
} from './core.js';

const MAX_POINTS = 2000;
const TAIL_KEEP = 200;

/** Índices de 0…n−1: todos los de las dos colas y el centro repartido por igual. */
function tailPreservingIndices(n, max = MAX_POINTS, tail = TAIL_KEEP) {
  if (n <= max) return Int32Array.from({ length: n }, (_, i) => i);
  const out = new Int32Array(max);
  let k = 0;
  for (let i = 0; i < tail; i++) out[k++] = i;
  const mid = max - 2 * tail;
  const a = tail, b = n - tail - 1;
  for (let j = 0; j < mid; j++) out[k++] = Math.round(a + ((j + 0.5) * (b - a)) / mid);
  for (let i = n - tail; i < n; i++) out[k++] = i;
  return out;
}

/**
 * props: sample (Float64Array), dist ('normal') | theoretical (cuantiles teóricos, cualquier orden),
 *        distName (nombre de la distribución teórica), unit, percent,
 *        title, subtitle, caption, height, ariaLabel
 */
export function QQPlot(props) {
  const {
    sample, dist = 'normal', theoretical, distName, unit = '', percent = false,
    title, subtitle, caption, height, compactHeight, ariaLabel,
  } = props;

  const model = useMemo(() => {
    const s = sortedFinite(sample || []);
    const n = s.length;
    if (n < 4) return null;
    const theo = len(theoretical) ? sortedFinite(theoretical) : null;
    if (len(theoretical) && theo.length < 2) return null;
    const pOf = (i) => (i + 1 - 0.375) / (n + 0.25);            // posiciones de Blom
    const qOf = (p) => (theo ? quantileSorted(theo, p) : normInv(p));
    const idx = tailPreservingIndices(n);
    const m = idx.length;
    const x = new Float64Array(m), y = new Float64Array(m), p = new Float64Array(m);
    for (let k = 0; k < m; k++) { const i = idx[k]; p[k] = pOf(i); x[k] = qOf(p[k]); y[k] = s[i]; }
    // recta por los cuartiles
    const x1 = qOf(0.25), x3 = qOf(0.75), y1 = quantileSorted(s, 0.25), y3 = quantileSorted(s, 0.75);
    if (!(x3 > x1)) return null;
    const slope = (y3 - y1) / (x3 - x1);
    const intercept = y1 - slope * x1;
    const name = distName || (theo ? 'distribución teórica' : 'normal');
    return { n, m, x, y, p, slope, intercept, name, isNormal: !theo && dist === 'normal', s, qOf };
  }, [sample, theoretical, dist, distName]);

  const vf = useMemo(() => valueFormat({ unit, percent, ref: model ? Math.max(Math.abs(model.y[0]), Math.abs(model.y[model.m - 1])) : undefined }), [unit, percent, model]);

  const option = useMemo(() => {
    if (!model) return null;
    const { m, x, y, p, slope, intercept } = model;
    const lineAt = (xv) => intercept + slope * xv;
    return (ctx) => {
      const { pal, compact, chart } = ctx;
      const color = seriesColor(pal, 1);
      const data = new Float64Array(m * 2);
      for (let k = 0; k < m; k++) { data[2 * k] = x[k]; data[2 * k + 1] = y[k]; }
      const xs = niceScale(x[0], x[m - 1], compact ? 4 : 8);
      const yLo = Math.min(y[0], lineAt(x[0])), yHi = Math.max(y[m - 1], lineAt(x[m - 1]));
      const ys = niceScale(yLo, yHi, compact ? 4 : 6);
      const overlay = overlaySeries('recta', chart, ({ proj }) => [{
        type: 'line', silent: true,
        shape: { x1: proj.x(xs.min), y1: proj.y(lineAt(xs.min)), x2: proj.x(xs.max), y2: proj.y(lineAt(xs.max)) },
        style: { stroke: pal.text2, lineWidth: 1.5, lineDash: [6, 4] },
      }], { clip: true, z: 2 });

      const tooltipFormatter = (params) => {
        const q = (Array.isArray(params) ? params : [params]).find((r) => r && r.seriesId === 'puntos');
        if (!q) return '';
        const k = q.dataIndex;
        const ref = lineAt(x[k]);
        return tipEl({
          title: `Percentil ${num(p[k] * 100, p[k] < 0.01 || p[k] > 0.99 ? 2 : 1)}`,
          rows: [
            { name: 'Muestra', value: vf.tip(y[k]), color, key: 'dot', strong: true },
            { name: `Si fuera ${model.name}`, value: vf.tip(ref), color: pal.text2, key: 'ref' },
            { name: 'Cuantil teórico', value: model.isNormal ? num(x[k], 2) : vf.tip(x[k]) },
          ],
        });
      };

      const xu = vf.unitLabel ? ` (${vf.unitLabel})` : '';
      const xName = model.isNormal ? 'cuantil teórico (normal estándar, en desviaciones típicas)' : `cuantil teórico: ${model.name}${xu}`;
      return {
        grid: { left: 4, right: 14, top: 20, bottom: 22, containLabel: true },
        xAxis: [{
          type: 'value', min: xs.min, max: xs.max, interval: xs.step, splitLine: { show: true },
          axisLabel: { fontFamily: pal.fontNum, formatter: axisTickFormatter(chart, 'xAxis', 0, { percent: percent && !model.isNormal }) },
          ...xTitle(pal, compact ? (model.isNormal ? 'cuantil teórico (normal estándar)' : `cuantil teórico${xu}`) : xName),
        }, hiddenAxis()],
        yAxis: [{ type: 'value', min: ys.min, max: ys.max, interval: ys.step, axisLabel: { formatter: axisTickFormatter(chart, 'yAxis', 0, { percent }) } }, hiddenAxis()],
        tooltip: { trigger: 'axis', formatter: tooltipFormatter },
        graphic: unitGraphic(pal, `cuantil de la muestra${vf.unitLabel ? ` (${vf.unitLabel})` : ''}`),
        series: [overlay, {
          type: 'scatter', id: 'puntos', name: 'Muestra', xAxisIndex: 0, yAxisIndex: 0, data, dimensions: ['x', 'y'], encode: { x: 0, y: 1 },
          symbol: 'circle', symbolSize: m <= 60 ? 8 : m <= 400 ? 6 : compact ? 4 : 5, silent: true, z: 3, large: false,
          itemStyle: { color: alpha(color, pal.dark ? 0.8 : 0.7) }, emphasis: { disabled: true },
        }],
      };
    };
  }, [model, vf, percent]);

  const legend = model ? [
    { label: 'Muestra', color: 'var(--series-1)', key: 'dot' },
    { label: `Recta por los cuartiles: lo que daría una ${model.name}`, color: 'var(--chart-text-2)', key: 'ref' },
  ] : null;

  const table = useMemo(() => {
    if (!model) return null;
    return () => {
      const { m, x, y, p, slope, intercept } = model;
      // las colas enteras importan: 100 filas de cada extremo y el resto repartido
      const keep = tailPreservingIndices(m, 300, 100);
      return {
        columns: [{ label: 'Percentil', num: true }, { label: 'Cuantil teórico', num: true }, { label: `Muestra${vf.unitLabel ? ` (${vf.unitLabel})` : ''}`, num: true }, { label: `Si fuera ${model.name}`, num: true }],
        rows: Array.from(keep, (k) => [num(p[k] * 100, 2), model.isNormal ? num(x[k], 3) : vf.table(x[k]), vf.table(y[k]), vf.table(intercept + slope * x[k])]),
        note: keep.length < model.n ? `Se muestran ${int(keep.length)} de ${int(model.n)} puntos: las dos colas completas y el centro repartido por igual.` : tableNote(keep.length, model.n, 'puntos'),
      };
    };
  }, [model, vf]);

  let note = null, aria = ariaLabel;
  if (model) {
    const lo = quantileSorted(model.s, 0.01), hi = quantileSorted(model.s, 0.99);
    const rl = model.intercept + model.slope * model.qOf(0.01), rh = model.intercept + model.slope * model.qOf(0.99);
    note = `En los extremos: el percentil 1 de la muestra es ${vf.tip(lo)} (la recta daría ${vf.tip(rl)}) y el 99, ${vf.tip(hi)} (la recta, ${vf.tip(rh)}).`;
    const heavier = lo < rl && hi > rh;
    aria = `${ariaLabel || title || 'Gráfico cuantil-cuantil'}. ${int(model.n)} observaciones frente a una ${model.name}. ${note}${heavier ? ' Las dos colas son más pesadas que la referencia.' : ''}`;
    if (model.m < model.n) note += ` Se dibujan ${int(model.m)} de ${int(model.n)} puntos (las colas, completas).`;
  }

  return html`<${EChart} option=${option} empty=${!model} emptyText=${len(sample) ? 'Hacen falta al menos 4 observaciones' : 'Sin datos'}
    title=${title} subtitle=${subtitle} caption=${caption} ariaLabel=${aria} legend=${legend} table=${table} note=${note}
    height=${height || 320} compactHeight=${compactHeight || Math.min(height || 280, 280)} />`;
}
