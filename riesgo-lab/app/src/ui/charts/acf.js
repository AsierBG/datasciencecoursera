// AcfChart — autocorrelación por retardo: tallos finos con punto y la banda ±1,96/√n que
// separa lo que es compatible con «no hay autocorrelación». Admite una segunda serie
// (p. ej. lo simulado frente a lo histórico).

import {
  html, useMemo, useStable, EChart, tipEl, axisTickFormatter, niceScale, len, seriesColor, alpha, textWidth, numFont, textEl,
  unitGraphic, xTitle, int, num,
} from './core.js';

/**
 * props: acf (retardo 0 primero; se omite), n (tamaño de la muestra, para la banda),
 *        compare { name, acf }, name ('Histórico'), maxLag (60), lagUnit ('días', 'horas'…),
 *        title, subtitle, caption, height, ariaLabel
 */
export function AcfChart(props) {
  const {
    n, name = 'Histórico', maxLag = 60, lagUnit,
    title, subtitle, caption, height, compactHeight, ariaLabel,
  } = props;
  const acf = useStable(props.acf), compare = useStable(props.compare);

  const model = useMemo(() => {
    const K = Math.min(len(acf) - 1, Math.max(1, Math.floor(maxLag)));
    if (!(K >= 1)) return null;
    const a = new Float64Array(K);
    let finite = 0;
    for (let k = 0; k < K; k++) { const v = Number(acf[k + 1]); a[k] = Number.isFinite(v) ? v : NaN; if (Number.isFinite(v)) finite++; }
    if (!finite) return null;
    let b = null;
    if (compare && len(compare.acf) > 1) {
      b = new Float64Array(K).fill(NaN);
      for (let k = 0; k < K && k + 1 < len(compare.acf); k++) { const v = Number(compare.acf[k + 1]); if (Number.isFinite(v)) b[k] = v; }
    }
    const band = Number.isFinite(n) && n > 1 ? 1.96 / Math.sqrt(n) : null;
    let lo = 0, hi = 0, outside = 0;
    for (let k = 0; k < K; k++) {
      for (const arr of [a, b]) {
        if (!arr || !Number.isFinite(arr[k])) continue;
        if (arr[k] < lo) lo = arr[k];
        if (arr[k] > hi) hi = arr[k];
      }
      if (band !== null && Math.abs(a[k]) > band) outside++;
    }
    if (band !== null) { lo = Math.min(lo, -band * 1.6); hi = Math.max(hi, band * 1.6); }
    return { K, a, b, band, lo, hi, outside, cmpName: (compare && compare.name) || 'Comparación' };
  }, [acf, n, compare, maxLag]);

  const option = useMemo(() => {
    if (!model) return null;
    const { K, a, b, band } = model;
    return (ctx) => {
      const { pal, compact, width, chart } = ctx;
      const c1 = seriesColor(pal, 1), c2 = seriesColor(pal, 2);
      const ys = niceScale(model.lo, model.hi, compact ? 4 : 5);
      const dec = band !== null && band < 0.0995 ? 3 : 2;
      const lblFont = numFont(pal, 11);
      const rightPad = band !== null ? Math.ceil(textWidth(`−${num(band, dec)}`, lblFont)) + 10 : 14;
      const bwEst = Math.max(1, (width - 56 - rightPad) / K);
      let step = 1;
      for (const s of [1, 2, 5, 10, 20, 50]) { step = s; if (s * bwEst >= 24) break; }
      const cats = Array.from({ length: K }, (_, k) => String(k + 1));

      const stems = (id, label, arr, color, side) => ({
        type: 'custom', id, name: label, xAxisIndex: 0, yAxisIndex: 0, clip: true, z: 3,
        data: Array.from(arr, (v, k) => [k, v]), encode: { x: 0, y: 1 },
        renderItem: (params, api) => {
          const v = api.value(1);
          if (!Number.isFinite(v)) return null;
          const p = api.coord([api.value(0), v]);
          const z = api.coord([api.value(0), 0]);
          const bw = api.size([1, 0])[0];
          const dx = b ? side * Math.max(1.5, Math.min(bw * 0.2, 5)) : 0;
          const r = bw < 7 ? 2 : bw < 12 ? 2.5 : bw < 18 ? 3 : 4;
          const ring = bw >= 18 ? 2 : 0;
          return {
            type: 'group',
            children: [
              { type: 'line', shape: { x1: p[0] + dx, y1: z[1], x2: p[0] + dx, y2: p[1] }, style: { stroke: color, lineWidth: bw < 7 ? 1 : 1.5, lineCap: 'butt' } },
              { type: 'circle', shape: { cx: p[0] + dx, cy: p[1], r }, style: { fill: color, stroke: ring ? pal.surface : null, lineWidth: ring } },
            ],
          };
        },
      });

      const bandLayer = band !== null ? {
        type: 'custom', id: 'banda', name: 'banda', xAxisIndex: 0, yAxisIndex: 0, data: [[0, 0]], silent: true, clip: false, z: 1,
        tooltip: { show: false },
        renderItem: (params, api) => {
          const rect = params.coordSys;
          const yT = api.coord([0, band])[1], yB = api.coord([0, -band])[1], y0 = api.coord([0, 0])[1];
          const right = rect.x + rect.width;
          const dash = { stroke: pal.text2, lineWidth: 1.5, lineDash: [6, 4] };
          const lbl = { fill: pal.text2, fontSize: 11, fontFamily: pal.fontNum, align: 'left', verticalAlign: 'middle' };
          const children = [
            { type: 'rect', shape: { x: rect.x, y: yT, width: rect.width, height: yB - yT }, style: { fill: alpha(pal.text2, 0.08) } },
            { type: 'line', shape: { x1: rect.x, y1: yT, x2: right, y2: yT }, style: dash },
            { type: 'line', shape: { x1: rect.x, y1: yB, x2: right, y2: yB }, style: dash },
            { type: 'line', shape: { x1: rect.x, y1: y0, x2: right, y2: y0 }, style: { stroke: pal.axis, lineWidth: 1 } },
          ];
          if (yB - yT >= 14) {
            children.push(textEl(right + 5, yT, `+${num(band, dec)}`, lbl), textEl(right + 5, yB, num(-band, dec), lbl));
          } else {
            children.push(textEl(right + 5, y0, `±${num(band, dec)}`, lbl));
          }
          return { type: 'group', silent: true, children };
        },
      } : {
        type: 'custom', id: 'cero', name: 'cero', xAxisIndex: 0, yAxisIndex: 0, data: [[0, 0]], silent: true, clip: false, z: 1, tooltip: { show: false },
        renderItem: (params, api) => {
          const rect = params.coordSys, y0 = api.coord([0, 0])[1];
          return { type: 'line', shape: { x1: rect.x, y1: y0, x2: rect.x + rect.width, y2: y0 }, style: { stroke: pal.axis, lineWidth: 1 } };
        },
      };

      const tooltipFormatter = (params) => {
        const p = (Array.isArray(params) ? params : [params]).find((q) => q && q.seriesId === 'acf');
        if (!p) return '';
        const k = p.dataIndex;
        const rows = [{ name, value: num(a[k], 3), color: c1, key: 'stem', strong: true }];
        if (b) rows.push({ name: model.cmpName, value: num(b[k], 3), color: c2, key: 'stem' });
        let note;
        if (band !== null) {
          note = `Banda del 95 %: ±${num(band, dec)}. ${Math.abs(a[k]) > band ? `«${name}» queda fuera: hay autocorrelación en este retardo.` : `«${name}» queda dentro: compatible con que no la haya.`}`;
        }
        return tipEl({ title: `Retardo ${int(k + 1)}${lagUnit ? ` (${lagUnit})` : ''}`, rows, note });
      };

      return {
        grid: { left: 4, right: rightPad, top: 20, bottom: 22, containLabel: true },
        xAxis: [{
          type: 'category', data: cats, boundaryGap: true, axisLine: { show: false },
          axisLabel: { fontFamily: pal.fontNum, interval: (index) => (index + 1) % step === 0 || (step > 1 && index === 0 && step * bwEst >= 44) },
          axisPointer: { type: 'shadow', shadowStyle: { color: alpha(pal.text2, 0.1) } },
          ...xTitle(pal, `retardo${lagUnit ? ` (${lagUnit})` : ''}`),
        }],
        yAxis: [{ type: 'value', min: ys.min, max: ys.max, interval: ys.step, axisLabel: { formatter: axisTickFormatter(chart, 'yAxis', 0) } }],
        tooltip: { trigger: 'axis', formatter: tooltipFormatter },
        graphic: unitGraphic(pal, 'autocorrelación'),
        series: [bandLayer, stems('acf', name, a, c1, -1), b ? stems('acf2', model.cmpName, b, c2, 1) : null].filter(Boolean),
      };
    };
  }, [model, name, lagUnit]);

  const legend = useMemo(() => {
    if (!model || (!model.b && model.band === null)) return null;
    const items = [];
    if (model.b) items.push({ label: name, color: 'var(--series-1)', key: 'stem' }, { label: model.cmpName, color: 'var(--series-2)', key: 'stem' });
    if (model.band !== null) items.push({ label: 'Banda del 95 % si no hubiera autocorrelación', detail: '(±1,96/√n)', color: 'var(--chart-text-2)', key: 'ref' });
    return items;
  }, [model, name]);

  const table = useMemo(() => {
    if (!model) return null;
    return () => {
      const { K, a, b, band } = model;
      const columns = [{ label: 'Retardo', num: true }, { label: name, num: true }];
      if (b) columns.push({ label: model.cmpName, num: true });
      if (band !== null) columns.push({ label: 'Fuera de la banda' });
      const rows = [];
      for (let k = 0; k < K; k++) {
        const r = [int(k + 1), num(a[k], 4)];
        if (b) r.push(num(b[k], 4));
        if (band !== null) r.push(Math.abs(a[k]) > band ? 'sí' : 'no');
        rows.push(r);
      }
      return { columns, rows, note: band !== null ? `Banda del 95 %: ±${num(band, 4)} (1,96/√n con n = ${int(n)}).` : '' };
    };
  }, [model, name, n]);

  const aria = model
    ? `${ariaLabel || title || 'Autocorrelación'}. ${int(model.K)} retardos${model.band !== null ? `; ${int(model.outside)} quedan fuera de la banda del 95 % (±${num(model.band, 3)})` : ''}`
    : ariaLabel;

  return html`<${EChart} option=${option} empty=${!model} title=${title} subtitle=${subtitle} caption=${caption}
    ariaLabel=${aria} legend=${legend} table=${table} responsive="width"
    height=${height || 260} compactHeight=${compactHeight || Math.min(height || 230, 230)} />`;
}
