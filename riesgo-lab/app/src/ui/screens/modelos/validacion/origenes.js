// OriginsChart — el backtest origen a origen: el valor que ocurrió frente a la mediana y la
// banda que el modelo simuló para esa fecha. Gráfico suelto sobre EChart (un solo eje).
//
// El lenguaje visual es el del abanico: azul = lo simulado, tinta = lo que pasó. Los valores
// que quedaron fuera de la banda van en otro color y con otra forma (rombo).

import { html, useMemo } from '../../../../../vendor/htm-preact.js';
import {
  EChart, tipEl, overlaySeries, hiddenAxis, axisTickFormatter, timeTickFormatter, valueFormat, unitGraphic, seriesColor,
} from '../../../charts.js';
import { dateFor, int, num } from '../../../fmt.js';

function nearest(T, x) {
  let lo = 0;
  let hi = T.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >>> 1; if (T[mid] <= x) lo = mid; else hi = mid; }
  return Math.abs(T[lo] - x) <= Math.abs(T[hi] - x) ? lo : hi;
}

/**
 * props: origins (BacktestResult.origins), level (0.9), freq, unit, title, caption, height
 */
export function OriginsChart({ origins, level = 0.9, freq = 'D', unit = '', title, caption, height = 340 }) {
  const key = String(level);
  const model = useMemo(() => {
    const rows = (origins || []).filter((o) => o && Number.isFinite(o.tH) && Number.isFinite(o.realized) && o.bands && Array.isArray(o.bands[key])
      && Number.isFinite(o.bands[key][0]) && Number.isFinite(o.bands[key][1])).slice().sort((a, b) => a.tH - b.tH);
    const m = rows.length;
    if (m < 2) return null;
    const T = new Float64Array(m);
    const lo = new Float64Array(m);
    const hi = new Float64Array(m);
    let misses = 0;
    for (let i = 0; i < m; i++) {
      T[i] = rows[i].tH;
      lo[i] = rows[i].bands[key][0];
      hi[i] = rows[i].bands[key][1];
      if (rows[i].realized < lo[i] || rows[i].realized > hi[i]) misses++;
    }
    return { rows, m, T, lo, hi, misses };
  }, [origins, key]);

  const vf = useMemo(() => valueFormat({ unit }), [unit]);
  const pctLabel = `${num(level * 100, 0)} %`;

  const option = useMemo(() => {
    if (!model) return null;
    const { rows, m, T, lo, hi } = model;
    const out = (o, i) => o.realized < lo[i] || o.realized > hi[i];
    return (ctx) => {
      const { pal, compact, width, chart } = ctx;
      const cBand = pal.seq[1];
      const cMedian = pal.seq[4];
      const cReal = pal.history;
      const cMiss = seriesColor(pal, 2);
      const pad = (T[m - 1] - T[0]) * (compact ? 0.03 : 0.02) || 1;
      const band = overlaySeries('banda', chart, ({ proj }) => {
        const up = [];
        const down = [];
        for (let i = 0; i < m; i++) { const x = proj.x(T[i]); up.push([x, proj.y(hi[i])]); down.push([x, proj.y(lo[i])]); }
        return [{ type: 'polygon', silent: true, shape: { points: up.concat(down.reverse()) }, style: { fill: cBand, opacity: pal.dark ? 0.85 : 0.75 } }];
      }, { clip: true, z: 1 });
      const inside = [];
      const outside = [];
      rows.forEach((o, i) => (out(o, i) ? outside : inside).push([o.tH, o.realized, i]));
      const tooltipFormatter = (params) => {
        const p = Array.isArray(params) ? params[0] : params;
        const tv = p && (p.axisValue ?? (p.value && p.value[0]));
        if (!Number.isFinite(tv)) return '';
        const i = nearest(T, tv);
        const o = rows[i];
        const miss = out(o, i);
        const where = !miss ? 'El valor real cayó dentro de la banda.' : o.realized > hi[i] ? 'El valor real quedó por encima de la banda.' : 'El valor real quedó por debajo de la banda.';
        return tipEl({
          title: dateFor(o.tH, freq),
          rows: [
            { name: 'Valor real', value: vf.tip(o.realized), color: miss ? cMiss : cReal, key: 'dot', strong: true },
            { name: 'Mediana simulada', value: vf.tip(o.median), color: cMedian, key: 'line' },
            { name: `Banda del ${pctLabel}`, value: `${vf.plain(lo[i])} – ${vf.tip(hi[i])}`, color: cBand, key: 'rect' },
          ],
          note: `Simulado desde el ${dateFor(o.t0, freq)}. ${where}${Number.isFinite(o.pit) ? ` Percentil ${num(o.pit * 100, 0)} de lo simulado.` : ''}`,
        });
      };
      const dot = compact || m > 80 ? 5 : 6;
      return {
        grid: { left: 4, right: 14, top: vf.unitLabel ? 20 : 10, bottom: 4, containLabel: true },
        xAxis: [{ type: 'time', min: T[0] - pad, max: T[m - 1] + pad, splitNumber: Math.max(3, Math.min(8, Math.round((width - 60) / 120))), axisLabel: { formatter: timeTickFormatter(chart) } }, hiddenAxis()],
        yAxis: [{ type: 'value', scale: true, splitNumber: compact ? 4 : 5, axisLabel: { formatter: axisTickFormatter(chart, 'yAxis', 0) } }, hiddenAxis()],
        tooltip: { trigger: 'axis', formatter: tooltipFormatter },
        graphic: unitGraphic(pal, vf.unitLabel),
        series: [
          band,
          {
            type: 'line', id: 'mediana', name: 'Mediana simulada', xAxisIndex: 0, yAxisIndex: 0, data: rows.map((o) => [o.tH, o.median]),
            showSymbol: false, symbol: 'none', silent: true, z: 2, lineStyle: { color: cMedian, width: 1.5, cap: 'round', join: 'round' }, itemStyle: { color: cMedian },
          },
          // Los extremos de la banda como series invisibles: fijan la escala del eje y entran en el teclado.
          { type: 'line', id: 'lo', name: 'lo', xAxisIndex: 0, yAxisIndex: 0, data: rows.map((o, i) => [o.tH, lo[i]]), showSymbol: false, silent: true, lineStyle: { opacity: 0 }, tooltip: { show: false } },
          { type: 'line', id: 'hi', name: 'hi', xAxisIndex: 0, yAxisIndex: 0, data: rows.map((o, i) => [o.tH, hi[i]]), showSymbol: false, silent: true, lineStyle: { opacity: 0 }, tooltip: { show: false } },
          {
            type: 'scatter', id: 'dentro', name: 'Valor real dentro de la banda', xAxisIndex: 0, yAxisIndex: 0, data: inside, encode: { x: 0, y: 1 },
            symbol: 'circle', symbolSize: dot, silent: true, z: 4, itemStyle: { color: cReal, borderColor: pal.surface, borderWidth: 1 }, emphasis: { disabled: true },
          },
          {
            type: 'scatter', id: 'fuera', name: 'Valor real fuera de la banda', xAxisIndex: 0, yAxisIndex: 0, data: outside, encode: { x: 0, y: 1 },
            symbol: 'diamond', symbolSize: dot + 6, silent: true, z: 5, itemStyle: { color: cMiss, borderColor: pal.surface, borderWidth: 1.5 }, emphasis: { disabled: true },
          },
        ],
      };
    };
  }, [model, vf, freq, pctLabel]);

  const legend = model ? [
    { label: 'Valor real, dentro de la banda', color: 'var(--chart-history)', key: 'dot' },
    model.misses ? { label: 'Valor real, fuera de la banda', detail: '(rombo)', color: 'var(--series-2)', key: 'dot' } : null,
    { label: 'Mediana simulada', color: 'var(--seq-5)', key: 'line' },
    { label: `Banda simulada del ${pctLabel}`, color: 'var(--seq-2)', key: 'rect' },
  ].filter(Boolean) : null;

  const table = useMemo(() => {
    if (!model) return null;
    return () => {
      const u = vf.unitLabel ? ` (${vf.unitLabel})` : '';
      return {
        columns: [{ label: 'Simulado desde' }, { label: 'Fecha comparada' }, { label: `Valor real${u}`, num: true }, { label: `Mediana simulada${u}`, num: true },
          { label: `Banda ${pctLabel}: desde`, num: true }, { label: 'hasta', num: true }, { label: '¿Dentro?' }, { label: 'Percentil', num: true }],
        rows: model.rows.map((o, i) => [dateFor(o.t0, freq), dateFor(o.tH, freq), vf.table(o.realized), vf.table(o.median), vf.table(model.lo[i]), vf.table(model.hi[i]),
          o.realized < model.lo[i] ? 'no: por debajo' : o.realized > model.hi[i] ? 'no: por encima' : 'sí', Number.isFinite(o.pit) ? num(o.pit * 100, 1) : '—']),
        note: `${int(model.m)} orígenes; ${int(model.misses)} fuera de la banda del ${pctLabel}.`,
      };
    };
  }, [model, vf, freq, pctLabel]);

  const aria = model
    ? `${title || 'Backtest origen a origen'}. ${int(model.m)} orígenes entre ${dateFor(model.T[0], freq)} y ${dateFor(model.T[model.m - 1], freq)}; el valor real quedó fuera de la banda del ${pctLabel} en ${int(model.misses)}`
    : title;

  return html`<${EChart} option=${option} empty=${!model} emptyText="No hay orígenes que dibujar" title=${title} caption=${caption}
    ariaLabel=${aria} legend=${legend} table=${table} height=${height} compactHeight=${Math.min(height, 280)} />`;
}
