// Histogram — distribución de una muestra (rendimientos, valor simulado en un paso…).
// Barras con 2 px de separación; curvas de densidad ajustadas, líneas de referencia con
// rótulo y una segunda muestra en escalón para comparar (p. ej. simulado frente a histórico).

import {
  html, useMemo, useRef, useStable, EChart, tipEl, overlaySeries, hiddenAxis, axisTickFormatter, formatTick, valueFormat, niceScale, tickValues,
  sortedFinite, quantileSorted, len, seriesColor, seriesVar, mix, flagElements, estimateFlagRows, FLAG_ROW_H,
  unitGraphic, xTitle, int, pct, auto,
} from './core.js';

const NICE = [1, 2, 2.5, 5, 10];
function niceWidth(h) {
  const mag = 10 ** Math.floor(Math.log10(h));
  const f = h / mag;
  for (const m of NICE) if (f <= m * (1 + 1e-9)) return m * mag;
  return 10 * mag;
}

/** Intervalos de Freedman–Diaconis, redondeados a un ancho «redondo» y con tope de `cap`. */
function fdEdges(sorted, lo, hi, cap) {
  const n = sorted.length;
  if (!(hi > lo)) { const d = Math.abs(lo) > 0 ? Math.abs(lo) * 0.05 : 0.5; lo -= d; hi += d; }
  const iqr = quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25);
  let h = iqr > 0 ? (2 * iqr) / Math.cbrt(n) : (hi - lo) / Math.max(1, Math.ceil(Math.log2(n) + 1));
  h = niceWidth(Math.max(h, (hi - lo) / Math.max(1, cap)));
  let start = Math.floor(lo / h + 1e-9) * h;
  let m = Math.max(1, Math.ceil((hi - start) / h - 1e-9));
  while (m > cap && cap >= 1) {                  // el redondeo de los bordes puede añadir un intervalo
    h = niceWidth(h * 1.01);
    start = Math.floor(lo / h + 1e-9) * h;
    m = Math.max(1, Math.ceil((hi - start) / h - 1e-9));
  }
  const edges = new Float64Array(m + 1);
  for (let i = 0; i <= m; i++) edges[i] = Number((start + i * h).toPrecision(12));
  return edges;
}

/** Recuento por intervalo de una muestra (ordenada o no). Devuelve también cuántos quedan fuera. */
function countInto(values, edges) {
  const m = edges.length - 1;
  const counts = new Float64Array(m);
  const lo = edges[0], hi = edges[m];
  const uniform = m > 0 ? (hi - lo) / m : 1;
  let regular = true;
  for (let i = 0; i < m && regular; i++) if (Math.abs(edges[i + 1] - edges[i] - uniform) > uniform * 1e-6) regular = false;
  let total = 0, outside = 0;
  for (let k = 0; k < values.length; k++) {
    const v = values[k];
    if (!Number.isFinite(v)) continue;
    total++;
    if (v < lo || v > hi) { outside++; continue; }
    let i;
    if (regular) i = Math.min(m - 1, Math.max(0, Math.floor((v - lo) / uniform)));
    else {
      let a = 0, b = m;
      while (a < b) { const mid = (a + b) >>> 1; if (edges[mid + 1] <= v) a = mid + 1; else b = mid; }
      i = Math.min(m - 1, a);
    }
    // corrige el redondeo en los bordes
    if (i > 0 && v < edges[i]) i--;
    else if (i < m - 1 && v >= edges[i + 1]) i++;
    counts[i]++;
  }
  return { counts, total, outside };
}

const BIN_CAPS = [12, 16, 20, 24, 32, 40, 48, 64, 80, 120, 160];

/**
 * props: values (Float64Array) | bins { edges, counts },
 *        curves [{ name, x, y, color?, dashed? }]  (densidades; con ellas el eje pasa a densidad),
 *        markers [{ x, label, kind: 'mean'|'ref'|'threshold', showValue? }],
 *        compare { name, values },  name ('Muestra'), unit, percent, xLabel,
 *        range ('auto' | 'full' | [lo, hi]), density (forzar densidad), maxBins (80), color (hueco 1–8),
 *        title, subtitle, caption, height, ariaLabel
 */
export function Histogram(props) {
  const {
    values, name = 'Muestra', unit = '', percent = false, xLabel, range = 'auto', density,
    maxBins = 80, color = 1, title, subtitle, caption, height, compactHeight, ariaLabel,
  } = props;
  const bins = useStable(props.bins), curves = useStable(props.curves), markers = useStable(props.markers), compare = useStable(props.compare);

  const base = useMemo(() => {
    const cmpSorted = compare && len(compare.values) ? sortedFinite(compare.values) : null;
    if (bins && len(bins.edges) >= 2 && len(bins.counts) >= len(bins.edges) - 1) {
      const m = len(bins.edges) - 1;
      let total = 0;
      for (let i = 0; i < m; i++) total += Number.isFinite(bins.counts[i]) ? bins.counts[i] : 0;
      if (!(total > 0)) return null;
      return { fixed: { edges: Float64Array.from(bins.edges), counts: Float64Array.from(Array.from(bins.counts).slice(0, m), (v) => (Number.isFinite(v) ? v : 0)), total, outside: 0 }, cmpSorted };
    }
    const sorted = sortedFinite(values || []);
    if (!sorted.length) return null;
    return { sorted, cmpSorted };
  }, [values, bins, compare]);

  const rangeKey = Array.isArray(range) ? range.join('|') : String(range);
  const cache = useRef(null);
  if (!cache.current || cache.current.base !== base || cache.current.rangeKey !== rangeKey) cache.current = { base, rangeKey, map: new Map(), last: null };

  const getModel = (cap) => {
    if (!base) return null;
    const c = cache.current;
    if (c.map.has(cap)) return c.map.get(cap);
    let main, edges;
    if (base.fixed) {
      main = base.fixed; edges = main.edges;
    } else {
      const s = base.sorted;
      let lo = s[0], hi = s[s.length - 1];
      if (base.cmpSorted && base.cmpSorted.length) { lo = Math.min(lo, base.cmpSorted[0]); hi = Math.max(hi, base.cmpSorted[base.cmpSorted.length - 1]); }
      if (Array.isArray(range) && Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[1] > range[0]) { lo = range[0]; hi = range[1]; }
      else if (range !== 'full') {
        // Unos pocos valores extremos no deben aplastar el dibujo: si el 99,8 % central ocupa
        // menos de la mitad del recorrido, se muestra ese tramo y se avisa de lo que queda fuera.
        let qlo = quantileSorted(s, 0.001), qhi = quantileSorted(s, 0.999);
        if (base.cmpSorted && base.cmpSorted.length) { qlo = Math.min(qlo, quantileSorted(base.cmpSorted, 0.001)); qhi = Math.max(qhi, quantileSorted(base.cmpSorted, 0.999)); }
        if (qhi > qlo && hi - lo > 2 * (qhi - qlo)) { lo = qlo; hi = qhi; }
      }
      edges = fdEdges(s, lo, hi, cap);
      main = { edges, ...countInto(s, edges) };
    }
    const m = edges.length - 1;
    const cmp = base.cmpSorted && base.cmpSorted.length ? countInto(base.cmpSorted, edges) : null;
    const dens = (cnt, total) => {
      const d = new Float64Array(m);
      for (let i = 0; i < m; i++) d[i] = total > 0 ? cnt[i] / (total * (edges[i + 1] - edges[i])) : 0;
      return d;
    };
    const model = {
      edges, m, counts: main.counts, total: main.total, outside: main.outside, dens: dens(main.counts, main.total),
      cmp: cmp ? { ...cmp, dens: dens(cmp.counts, cmp.total) } : null,
      min: base.sorted ? base.sorted[0] : edges[0], max: base.sorted ? base.sorted[base.sorted.length - 1] : edges[m],
    };
    c.map.set(cap, model);
    return model;
  };

  const curveList = useMemo(() => (curves || []).filter((c) => c && len(c.x) >= 2 && len(c.y) >= 2), [curves]);
  const hasCompare = !!(base && base.cmpSorted && base.cmpSorted.length);
  const asDensity = !!(density || curveList.length || hasCompare);
  const vf = useMemo(() => valueFormat({ unit, percent }), [unit, percent]);
  const slots = useMemo(() => {
    let next = color + 1;
    const cmpSlot = hasCompare ? next++ : null;
    return { main: color, cmp: cmpSlot, curves: curveList.map((c) => c.color || next++) };
  }, [color, hasCompare, curveList]);

  const curveAt = (c, x) => {
    const n = Math.min(len(c.x), len(c.y));
    if (x < c.x[0] || x > c.x[n - 1]) return NaN;
    let a = 0, b = n - 1;
    while (b - a > 1) { const mid = (a + b) >>> 1; if (c.x[mid] <= x) a = mid; else b = mid; }
    const w = (x - c.x[a]) / (c.x[b] - c.x[a] || 1);
    return c.y[a] + w * (c.y[b] - c.y[a]);
  };

  const option = useMemo(() => {
    if (!base) return null;
    const marks = (markers || []).filter((mk) => mk && Number.isFinite(mk.x));
    return (ctx) => {
      const { pal, compact, width, chart } = ctx;
      const want = Math.floor((width - 64) / 6);
      let cap = BIN_CAPS[0];
      for (const c of BIN_CAPS) if (c <= Math.min(want, maxBins)) cap = c;
      if (maxBins < cap) cap = Math.max(1, maxBins);
      const model = getModel(cap);
      cache.current.last = model;
      const { edges, m } = model;
      const h = asDensity ? model.dens : model.counts;
      const fill = seriesColor(pal, slots.main);
      const fillHover = mix(fill, pal.dark ? '#ffffff' : '#000000', 0.18);

      let yMax = 0;
      for (let i = 0; i < m; i++) if (h[i] > yMax) yMax = h[i];
      if (model.cmp) for (let i = 0; i < m; i++) if (model.cmp.dens[i] > yMax) yMax = model.cmp.dens[i];
      for (const c of curveList) {
        const n = Math.min(len(c.x), len(c.y));
        for (let i = 0; i < n; i++) if (c.x[i] >= edges[0] && c.x[i] <= edges[m] && c.y[i] > yMax) yMax = c.y[i];
      }
      const ys = niceScale(0, yMax > 0 ? yMax : 1, compact ? 4 : 5);
      if (!asDensity && ys.step < 1) { ys.step = 1; ys.max = Math.max(1, Math.ceil(yMax)); }     // recuentos: marcas enteras
      const pad = (edges[m] - edges[0]) * 0.012;
      const xMin = edges[0] - pad, xMax = edges[m] + pad;
      const xt = tickValues(edges[0], edges[m], Math.max(3, Math.min(9, Math.round((width - 60) / 80))));
      const k100 = percent ? 100 : 1;
      const xAbs = Math.max(Math.abs(edges[0]), Math.abs(edges[m])) * k100;

      const data = new Array(m);
      for (let i = 0; i < m; i++) data[i] = [(edges[i] + edges[i + 1]) / 2, h[i], edges[i], edges[i + 1]];

      const flags = marks.map((mk) => ({
        x: mk.x, kind: mk.kind || 'ref',
        text: [mk.label, mk.showValue === false ? '' : vf.short(mk.x)].filter(Boolean).join(' '),
      }));
      const rows = estimateFlagRows(pal, flags, (x) => (x - xMin) / (xMax - xMin || 1), width, { maxRows: compact ? 3 : 4, left: 44, right: 18 });
      const topBand = rows * FLAG_ROW_H;

      const bars = {
        type: 'custom', id: 'barras', name, xAxisIndex: 0, yAxisIndex: 0, data, encode: { x: 0, y: 1 }, clip: true, z: 2,
        renderItem: (params, api) => {
          const p0 = api.coord([api.value(2), 0]);
          const p1 = api.coord([api.value(3), api.value(1)]);
          const full = p1[0] - p0[0];
          const gap = full >= 4 ? 2 : full >= 2.5 ? 1 : 0;
          const w = Math.max(1, full - gap);
          const hh = p0[1] - p1[1];
          if (!(hh > 0)) return null;
          const r = Math.max(0, Math.min(4, w / 2, hh));
          return {
            type: 'rect', shape: { x: p0[0] + gap / 2, y: p1[1], width: w, height: hh, r: [r, r, 0, 0] },
            style: { fill }, emphasis: { style: { fill: fillHover } },
          };
        },
      };

      const overlay = overlaySeries('curvas', chart, ({ rect, proj }) => {
        const out = [];
        if (model.cmp) {
          const pts = [];
          for (let i = 0; i < m; i++) {
            const y = proj.y(model.cmp.dens[i]);
            pts.push([proj.x(edges[i]), y], [proj.x(edges[i + 1]), y]);
          }
          const y0 = proj.y(0);
          pts.unshift([proj.x(edges[0]), y0]);
          pts.push([proj.x(edges[m]), y0]);
          out.push({ type: 'polyline', silent: true, shape: { points: pts }, style: { stroke: seriesColor(pal, slots.cmp), lineWidth: 2, fill: 'none', lineJoin: 'round' } });
        }
        curveList.forEach((c, k) => {
          const n = Math.min(len(c.x), len(c.y));
          const stride = Math.max(1, Math.floor(n / 1500));
          const pts = [];
          for (let i = 0; i < n; i += stride) {
            if (!Number.isFinite(c.x[i]) || !Number.isFinite(c.y[i]) || c.x[i] < xMin || c.x[i] > xMax) continue;
            pts.push([proj.x(c.x[i]), proj.y(c.y[i])]);
          }
          if (pts.length > 1) {
            out.push({ type: 'polyline', silent: true, shape: { points: pts }, style: { stroke: seriesColor(pal, slots.curves[k]), lineWidth: 2, fill: 'none', lineJoin: 'round', lineCap: 'round', lineDash: c.dashed ? [6, 4] : null } });
          }
        });
        return out;
      }, { clip: true, z: 4 });

      const flagLayer = flags.length ? overlaySeries('marcas', chart, ({ rect, proj }) => flagElements({ pal, proj, rect, markers: flags, topBand }), { clip: false, z: 6 }) : null;

      const tooltipFormatter = (params) => {
        const p = (Array.isArray(params) ? params : [params]).find((q) => q && q.seriesId === 'barras');
        if (!p) return '';
        const i = p.dataIndex;
        const wI = edges[i + 1] - edges[i];
        const share = model.total > 0 ? model.counts[i] / model.total : NaN;
        const rowsTip = [{ name, value: `${int(model.counts[i])} · ${pct(share, 1)}`, color: fill, key: 'rect', strong: true }];
        if (model.cmp) rowsTip.push({ name: compare.name || 'Comparación', value: `${int(model.cmp.counts[i])} · ${pct(model.cmp.total > 0 ? model.cmp.counts[i] / model.cmp.total : NaN, 1)}`, color: seriesColor(pal, slots.cmp), key: 'line' });
        curveList.forEach((c, k) => {
          const d = curveAt(c, (edges[i] + edges[i + 1]) / 2);
          if (Number.isFinite(d)) rowsTip.push({ name: c.name || `Curva ${k + 1}`, value: `≈ ${pct(d * wI, 1)}`, color: seriesColor(pal, slots.curves[k]), key: c.dashed ? 'dash' : 'line' });
        });
        return tipEl({
          title: `De ${vf.plain(edges[i])} a ${vf.tip(edges[i + 1])}`, rows: rowsTip,
          note: asDensity ? `Observaciones en el intervalo y % del total${curveList.length ? '; para las curvas, el % que esperarían' : ''}. Densidad: ${auto(model.dens[i], 3)}` : 'Observaciones en el intervalo y % del total',
        });
      };

      const yUnit = asDensity ? 'densidad' : 'n.º de observaciones';
      const xName = xLabel ? `${xLabel}${vf.unitLabel ? ` (${vf.unitLabel})` : ''}` : vf.unitLabel;
      return {
        grid: { left: 4, right: 14, top: 20 + topBand + (rows ? 2 : 0), bottom: xName ? 22 : 4, containLabel: true },
        xAxis: [{
          type: 'value', min: xMin, max: xMax, splitLine: { show: false },
          axisLine: { show: true, lineStyle: { color: pal.axis } },
          axisTick: { show: false, customValues: xt.values },
          axisLabel: { fontFamily: pal.fontNum, customValues: xt.values, formatter: (v) => formatTick(v * k100, xt.step * k100, xAbs) },
          axisPointer: { type: 'none', snap: true },
          ...xTitle(pal, xName),
        }, hiddenAxis()],
        yAxis: [{ type: 'value', min: 0, max: ys.max, interval: ys.step, axisLabel: { formatter: axisTickFormatter(chart, 'yAxis', 0) } }, hiddenAxis()],
        tooltip: { trigger: 'axis', formatter: tooltipFormatter },
        graphic: unitGraphic(pal, yUnit),
        series: [bars, overlay, flagLayer].filter(Boolean),
      };
    };
  }, [base, rangeKey, markers, curveList, asDensity, vf, slots, name, compare, xLabel, maxBins, percent]);

  const legend = useMemo(() => {
    if (!base || (!hasCompare && !curveList.length)) return null;
    const items = [{ label: name, color: seriesVar(slots.main), key: 'rect' }];
    if (hasCompare) items.push({ label: compare.name || 'Comparación', color: seriesVar(slots.cmp), key: 'line' });
    curveList.forEach((c, k) => items.push({ label: c.name || `Curva ${k + 1}`, color: seriesVar(slots.curves[k]), key: c.dashed ? 'dash' : 'line' }));
    return items;
  }, [base, hasCompare, curveList, slots, name, compare]);

  const table = useMemo(() => {
    if (!base) return null;
    return () => {
      const model = cache.current.last || getModel(Math.min(maxBins, 80));
      const { edges, m } = model;
      const u = vf.unitLabel ? ` (${vf.unitLabel})` : '';
      const columns = [{ label: `Desde${u}`, num: true }, { label: `Hasta${u}`, num: true }, { label: `${name}: n.º`, num: true }, { label: `${name}: %`, num: true }];
      if (asDensity) columns.push({ label: 'Densidad', num: true });
      if (model.cmp) columns.push({ label: `${compare.name || 'Comparación'}: %`, num: true });
      curveList.forEach((c, k) => columns.push({ label: `${c.name || `Curva ${k + 1}`} (densidad)`, num: true }));
      const rows = [];
      for (let i = 0; i < m; i++) {
        const r = [vf.plain(edges[i]), vf.plain(edges[i + 1]), int(model.counts[i]), pct(model.counts[i] / model.total, 2)];
        if (asDensity) r.push(auto(model.dens[i], 4));
        if (model.cmp) r.push(pct(model.cmp.total > 0 ? model.cmp.counts[i] / model.cmp.total : NaN, 2));
        curveList.forEach((c) => r.push(auto(curveAt(c, (edges[i] + edges[i + 1]) / 2), 4)));
        rows.push(r);
      }
      const notes = [`${int(model.total)} observaciones en ${int(m)} intervalos.`];
      for (const mk of (markers || [])) if (mk && Number.isFinite(mk.x)) notes.push(`${mk.label || 'Referencia'}: ${vf.tip(mk.x)}.`);
      return { columns, rows, note: notes.join(' ') };
    };
  }, [base, rangeKey, curveList, asDensity, vf, name, compare, markers, maxBins]);

  let note = null;
  let aria = ariaLabel;
  if (base) {
    const model = getModel(Math.min(maxBins, 80));
    const parts = [];
    if (model.outside > 0) parts.push(`${int(model.outside)} observaciones (${pct(model.outside / model.total, model.outside / model.total < 0.001 ? 2 : 1)}) quedan fuera del tramo mostrado; la muestra completa va de ${vf.plain(model.min)} a ${vf.tip(model.max)}.`);
    if (model.cmp && model.cmp.outside > 0) parts.push(`De «${compare.name || 'Comparación'}» quedan fuera ${int(model.cmp.outside)}.`);
    note = parts.join(' ') || null;
    let top = 0;
    for (let i = 1; i < model.m; i++) if (model.counts[i] > model.counts[top]) top = i;
    aria = `${ariaLabel || title || 'Histograma'}. ${int(model.total)} observaciones entre ${vf.plain(model.edges[0])} y ${vf.tip(model.edges[model.m])}; el intervalo más frecuente va de ${vf.plain(model.edges[top])} a ${vf.plain(model.edges[top + 1])}`;
  }

  return html`<${EChart} option=${option} empty=${!base} title=${title} subtitle=${subtitle} caption=${caption}
    ariaLabel=${aria} legend=${legend} table=${table} note=${note} responsive="width"
    height=${height || 300} compactHeight=${compactHeight || Math.min(height || 250, 250)} />`;
}
