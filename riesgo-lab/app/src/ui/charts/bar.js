// BarChart — perfiles estacionales (24 horas, 7 días, 12 meses) y comparaciones pequeñas.
// Barras finas (≤ 24 px) con el extremo redondeado, barras de error opcionales y una
// segunda serie dibujada como marcadores.

import {
  html, useMemo, useStable, EChart, tipEl, axisTickFormatter, valueFormat, len, seriesColor, seriesVar, alpha, textWidth, numFont,
  unitGraphic, int,
} from './core.js';

/**
 * props: categories (string[]), values (number[]), horizontal (false), unit, percent,
 *        errorLow, errorHigh (límites absolutos, no desviaciones), highlight (índice | nombre | lista),
 *        compare { name, values } (marcadores), name ('Valor'), color (hueco 1–8),
 *        labels ('auto' | true | false), xLabel (título del eje de categorías),
 *        title, subtitle, caption, height, ariaLabel
 */
export function BarChart(props) {
  const {
    horizontal = false, unit = '', percent = false,
    name = 'Valor', color = 1, labels = 'auto', xLabel,
    title, subtitle, caption, height, compactHeight, ariaLabel,
  } = props;
  const categories = useStable(props.categories), values = useStable(props.values), compare = useStable(props.compare);
  const errorLow = useStable(props.errorLow), errorHigh = useStable(props.errorHigh), highlight = useStable(props.highlight);

  const model = useMemo(() => {
    const n = Math.min(len(categories), len(values));
    if (!n) return null;
    const cats = Array.from({ length: n }, (_, i) => String(categories[i]));
    const v = Float64Array.from({ length: n }, (_, i) => { const a = Number(values[i]); return Number.isFinite(a) ? a : NaN; });
    let finite = 0, iMax = -1, iMin = -1;
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(v[i])) continue;
      finite++;
      if (iMax < 0 || v[i] > v[iMax]) iMax = i;
      if (iMin < 0 || v[i] < v[iMin]) iMin = i;
    }
    if (!finite) return null;
    const hasErr = len(errorLow) >= n && len(errorHigh) >= n;
    const cmp = compare && len(compare.values) >= n ? { name: compare.name || 'Comparación', values: compare.values } : null;
    const hl = new Set();
    for (const h of [].concat(highlight ?? [])) {
      if (Number.isInteger(h) && h >= 0 && h < n) hl.add(h);
      else { const k = cats.indexOf(String(h)); if (k >= 0) hl.add(k); }
    }
    return { n, cats, v, hasErr, cmp, hl, iMax, iMin };
  }, [categories, values, errorLow, errorHigh, highlight, compare]);

  const vf = useMemo(() => valueFormat({ unit, percent, ref: model ? Math.max(Math.abs(model.v[model.iMax]), Math.abs(model.v[model.iMin])) : undefined }), [unit, percent, model]);

  const option = useMemo(() => {
    if (!model) return null;
    const { n, cats, v, hasErr, cmp, hl, iMax, iMin } = model;
    return (ctx) => {
      const { pal, compact, width, chart } = ctx;
      const main = seriesColor(pal, color), c2 = seriesColor(pal, color + 1);
      const colorOf = (i) => (hl.size && !hl.has(i) ? pal.muted : main);
      // Rótulos con mesura: todas si son pocas; si no, solo las destacadas o los dos extremos.
      const showAll = labels === true || (labels === 'auto' && n <= 8 && !hasErr && !cmp);
      const showSome = labels === 'auto' && !showAll && !hasErr && !cmp;
      const labelled = (i) => showAll || (showSome && (hl.size ? hl.has(i) : (i === iMax || (i === iMin && iMin !== iMax))));
      const lblFont = numFont(pal, 11, 500);
      let lblW = 0;
      for (let i = 0; i < n; i++) if (labelled(i)) lblW = Math.max(lblW, textWidth(vf.short(v[i]), lblFont));
      const radius = (val) => (horizontal ? (val >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4]) : (val >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4]));
      const data = Array.from(v, (val, i) => ({
        value: Number.isFinite(val) ? val : null,
        itemStyle: { color: colorOf(i), borderRadius: radius(val) },
        label: {
          show: labelled(i) && Number.isFinite(val),
          position: horizontal ? (val >= 0 ? 'right' : 'left') : (val >= 0 ? 'top' : 'bottom'),
        },
      }));
      const catAxis = {
        type: 'category', data: cats, inverse: horizontal, axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: horizontal
          ? { fontFamily: pal.fontUi, width: Math.round(Math.min(180, Math.max(96, width * 0.4))), overflow: 'truncate', ellipsis: '…', interval: 0 }
          : { fontFamily: pal.fontUi, hideOverlap: true, interval: n <= 12 || width / n >= 26 ? 0 : 'auto' },
        axisPointer: { type: 'shadow', shadowStyle: { color: alpha(pal.text2, 0.1) } },
      };
      if (!horizontal && xLabel) Object.assign(catAxis, { name: xLabel, nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: pal.text2, fontFamily: pal.fontUi, fontSize: 11 } });
      const valAxis = {
        type: 'value', splitNumber: compact ? 4 : 5,
        axisLabel: { formatter: axisTickFormatter(chart, horizontal ? 'xAxis' : 'yAxis', 0, { percent }) },
        axisPointer: { show: false },
      };
      // en horizontal, la unidad acompaña a su eje (abajo), no a la esquina superior
      if (horizontal && vf.unitLabel) Object.assign(valAxis, { name: vf.unitLabel, nameLocation: 'middle', nameGap: 24, nameTextStyle: { color: pal.text2, fontFamily: pal.fontUi, fontSize: 11 } });
      const series = [{
        type: 'bar', id: 'barras', name, data, barMaxWidth: 24, barMinHeight: 0, barCategoryGap: n > 16 ? '28%' : '36%', z: 2, cursor: 'default',
        label: { color: pal.text, fontFamily: pal.fontNum, fontSize: 11, fontWeight: 500, distance: 4, formatter: (p) => vf.short(p.value) },
        labelLayout: { hideOverlap: true },
        emphasis: { disabled: true },
        markLine: {
          silent: true, symbol: 'none', animation: false, label: { show: false },
          lineStyle: { color: pal.axis, width: 1, type: 'solid' },
          data: [horizontal ? { xAxis: 0 } : { yAxis: 0 }],
        },
      }];
      if (hasErr) {
        series.push({
          type: 'custom', id: 'error', name: 'Intervalo', silent: true, z: 3, clip: true, tooltip: { show: false },
          data: Array.from({ length: n }, (_, i) => [i, Number(errorLow[i]), Number(errorHigh[i])]),
          encode: horizontal ? { y: 0, x: [1, 2] } : { x: 0, y: [1, 2] },
          renderItem: (params, api) => {
            const lo = api.value(1), hi = api.value(2);
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
            const a = api.coord(horizontal ? [lo, api.value(0)] : [api.value(0), lo]);
            const b = api.coord(horizontal ? [hi, api.value(0)] : [api.value(0), hi]);
            const cap = 3;
            const st = { stroke: pal.text, lineWidth: 1.5, lineCap: 'butt' };
            const ln = (x1, y1, x2, y2) => ({ type: 'line', shape: { x1, y1, x2, y2 }, style: st });
            return {
              type: 'group',
              children: horizontal
                ? [ln(a[0], a[1], b[0], b[1]), ln(a[0], a[1] - cap, a[0], a[1] + cap), ln(b[0], b[1] - cap, b[0], b[1] + cap)]
                : [ln(a[0], a[1], b[0], b[1]), ln(a[0] - cap, a[1], a[0] + cap, a[1]), ln(b[0] - cap, b[1], b[0] + cap, b[1])],
            };
          },
        });
      }
      if (cmp) {
        const dense = (horizontal ? ctx.height : width) / n < 16;
        series.push({
          type: 'scatter', id: 'comparacion', name: cmp.name, silent: true, z: 4,
          data: Array.from({ length: n }, (_, i) => { const c = Number(cmp.values[i]); return Number.isFinite(c) ? (horizontal ? [c, i] : [i, c]) : null; }).filter(Boolean),
          symbol: 'circle', symbolSize: dense ? 7 : 10,
          itemStyle: { color: c2, borderColor: pal.surface, borderWidth: dense ? 1 : 2 },
          emphasis: { disabled: true },
        });
      }
      const tooltipFormatter = (params) => {
        const p = (Array.isArray(params) ? params : [params]).find((q) => q && q.seriesId === 'barras');
        if (!p) return '';
        const i = p.dataIndex;
        const rows = [{ name, value: vf.tip(v[i]), color: colorOf(i), key: 'rect', strong: true }];
        if (hasErr) rows.push({ name: 'Intervalo', value: `${vf.plain(Number(errorLow[i]))} – ${vf.tip(Number(errorHigh[i]))}`, color: pal.text, key: 'thin' });
        if (cmp) rows.push({ name: cmp.name, value: vf.tip(Number(cmp.values[i])), color: c2, key: 'dot' });
        return tipEl({ title: xLabel ? `${xLabel}: ${cats[i]}` : cats[i], rows });
      };
      const grid = {
        left: 4, right: 14 + (horizontal ? Math.ceil(lblW) + (lblW ? 6 : 0) : 0), top: horizontal ? 6 : 24,
        bottom: (!horizontal && xLabel) || (horizontal && vf.unitLabel) ? 22 : 4, containLabel: true,
      };
      if (!horizontal && lblW) grid.top = Math.max(grid.top, 28);
      return {
        grid,
        xAxis: horizontal ? { ...valAxis, splitLine: { show: true } } : catAxis,
        yAxis: horizontal ? { ...catAxis, splitLine: { show: false } } : valAxis,
        tooltip: { trigger: 'axis', formatter: tooltipFormatter },
        graphic: horizontal ? [] : unitGraphic(pal, vf.unitLabel),
        series,
      };
    };
  }, [model, vf, horizontal, color, labels, name, xLabel, errorLow, errorHigh, percent]);

  const legend = useMemo(() => {
    if (!model || (!model.cmp && !model.hasErr)) return null;
    const items = [{ label: name, color: seriesVar(color), key: 'rect' }];
    if (model.hasErr) items.push({ label: 'Intervalo', color: 'var(--chart-text)', key: 'thin' });
    if (model.cmp) items.push({ label: model.cmp.name, color: seriesVar(color + 1), key: 'dot' });
    return items;
  }, [model, name, color]);

  const table = useMemo(() => {
    if (!model) return null;
    return () => {
      const { n, cats, v, hasErr, cmp } = model;
      const u = vf.unitLabel ? ` (${vf.unitLabel})` : '';
      const columns = [{ label: xLabel || 'Categoría' }, { label: `${name}${u}`, num: true }];
      if (hasErr) columns.push({ label: 'Límite inferior', num: true }, { label: 'Límite superior', num: true });
      if (cmp) columns.push({ label: `${cmp.name}${u}`, num: true });
      const rows = [];
      for (let i = 0; i < n; i++) {
        const r = [cats[i], vf.table(v[i])];
        if (hasErr) r.push(vf.table(Number(errorLow[i])), vf.table(Number(errorHigh[i])));
        if (cmp) r.push(vf.table(Number(cmp.values[i])));
        rows.push(r);
      }
      return { columns, rows };
    };
  }, [model, vf, name, xLabel, errorLow, errorHigh]);

  const aria = model
    ? `${ariaLabel || title || 'Gráfico de barras'}. ${int(model.n)} categorías; el máximo es ${model.cats[model.iMax]} (${vf.tip(model.v[model.iMax])}) y el mínimo, ${model.cats[model.iMin]} (${vf.tip(model.v[model.iMin])})`
    : ariaLabel;

  const autoH = horizontal && model ? Math.max(140, model.n * 30 + 40) : null;
  return html`<${EChart} option=${option} empty=${!model} title=${title} subtitle=${subtitle} caption=${caption}
    ariaLabel=${aria} legend=${legend} table=${table} responsive="width"
    keyNav=${model ? { items: model.n, seriesIndex: 0 } : null}
    height=${height || autoH || 280} compactHeight=${compactHeight || (autoH ? Math.min(autoH, 420) : Math.min(height || 240, 240))} />`;
}
