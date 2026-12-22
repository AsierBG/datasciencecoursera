// ScatterChart — dependencia entre dos variables (p. ej. los shocks de dos precios).
// Hasta 3.000 puntos; recta de ajuste opcional y, con `highlightTails`, los puntos en que
// las dos variables caen a la vez en su 5 % más bajo o más alto.

import {
  html, useMemo, useRef, useStable, EChart, tipEl, overlaySeries, hiddenAxis, axisTickFormatter, valueFormat, niceScale, gridRect,
  sortedFinite, quantileSorted, spreadIndices, tableNote, len, seriesColor, alpha, unitGraphic, xTitle, int, num, pct,
} from './core.js';

/**
 * props: x, y (arrays de igual longitud), xLabel, yLabel, unit, percent,
 *        fitLine (true = mínimos cuadrados | { slope, intercept, label }),
 *        highlightTails (false), tailLevel (0.05), maxPoints (3000),
 *        title, subtitle, caption, height, ariaLabel
 */
export function ScatterChart(props) {
  const {
    x, y, xLabel = 'x', yLabel = 'y', unit = '', percent = false, highlightTails = false, tailLevel = 0.05, maxPoints = 3000,
    title, subtitle, caption, height, compactHeight, ariaLabel,
  } = props;
  const fitLine = useStable(props.fitLine);

  const model = useMemo(() => {
    const n0 = Math.min(len(x), len(y));
    const ok = [];
    for (let i = 0; i < n0; i++) if (Number.isFinite(x[i]) && Number.isFinite(y[i])) ok.push(i);
    const n = ok.length;
    if (!n) return null;
    // estadísticos sobre la muestra completa
    let sx = 0, sy = 0;
    for (const i of ok) { sx += x[i]; sy += y[i]; }
    const mx = sx / n, my = sy / n;
    let sxx = 0, syy = 0, sxy = 0;
    for (const i of ok) { const dx = x[i] - mx, dy = y[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const r = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
    let fit = null;
    if (fitLine && typeof fitLine === 'object' && Number.isFinite(fitLine.slope) && Number.isFinite(fitLine.intercept)) {
      fit = { slope: fitLine.slope, intercept: fitLine.intercept, label: fitLine.label || 'Recta de ajuste' };
    } else if (fitLine && sxx > 0) {
      const slope = sxy / sxx;
      fit = { slope, intercept: my - slope * mx, label: `Ajuste lineal (correlación ${num(r, 2)})` };
    }
    // colas conjuntas
    let tails = null;
    const q = Math.min(0.49, Math.max(0.001, tailLevel));
    if (highlightTails && n >= 20) {
      const xsS = sortedFinite(Float64Array.from(ok, (i) => x[i])), ysS = sortedFinite(Float64Array.from(ok, (i) => y[i]));
      tails = { q, xl: quantileSorted(xsS, q), xh: quantileSorted(xsS, 1 - q), yl: quantileSorted(ysS, q), yh: quantileSorted(ysS, 1 - q), lower: 0, upper: 0 };
    }
    const tailOf = (i) => {
      if (!tails) return 0;
      if (x[i] <= tails.xl && y[i] <= tails.yl) return -1;
      if (x[i] >= tails.xh && y[i] >= tails.yh) return 1;
      return 0;
    };
    const tailIdx = [], restIdx = [];
    for (const i of ok) {
      const t = tailOf(i);
      if (t) { tailIdx.push(i); if (t < 0) tails.lower++; else tails.upper++; } else restIdx.push(i);
    }
    // muestra a dibujar: todas las de cola y el resto repartido por igual
    const room = Math.max(0, maxPoints - tailIdx.length);
    const keepRest = restIdx.length <= room ? restIdx : spreadIndices(restIdx.length, room).map((k) => restIdx[k]);
    const keepTail = tailIdx.length <= maxPoints ? tailIdx : spreadIndices(tailIdx.length, maxPoints).map((k) => tailIdx[k]);
    const pts = keepRest.map((i) => ({ x: x[i], y: y[i], t: 0 })).concat(keepTail.map((i) => ({ x: x[i], y: y[i], t: tailOf(i) })));
    pts.sort((a, b) => a.x - b.x);
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    for (const p of pts) { if (p.x < xMin) xMin = p.x; if (p.x > xMax) xMax = p.x; if (p.y < yMin) yMin = p.y; if (p.y > yMax) yMax = p.y; }
    return { n, pts, r, fit, tails, xMin, xMax, yMin, yMax };
  }, [x, y, fitLine, highlightTails, tailLevel, maxPoints]);

  const vf = useMemo(() => valueFormat({
    unit, percent, ref: model ? Math.max(Math.abs(model.xMin), Math.abs(model.xMax), Math.abs(model.yMin), Math.abs(model.yMax)) : undefined,
  }), [unit, percent, model]);
  const hit = useRef(null);       // geometría para buscar el punto más cercano al puntero

  const option = useMemo(() => {
    if (!model) return null;
    const { pts, fit, tails } = model;
    return (ctx) => {
      const { pal, compact, chart } = ctx;
      const c1 = seriesColor(pal, 1), c2 = seriesColor(pal, 2);
      const xs = niceScale(model.xMin, model.xMax, compact ? 4 : 7);
      const ys = niceScale(model.yMin, model.yMax, compact ? 4 : 5);
      const rest = [], tail = [], map = [];
      pts.forEach((p) => {
        if (p.t) { map.push([1, tail.length]); tail.push([p.x, p.y]); } else { map.push([0, rest.length]); rest.push([p.x, p.y]); }
      });
      hit.current = { map, pts };
      const dense = pts.length > 800;
      const size = compact ? (dense ? 3.5 : 5) : (dense ? 4.5 : 6);

      const overlay = overlaySeries('guias', chart, ({ rect, proj }) => {
        const out = [];
        if (tails) {
          const zone = { fill: alpha(pal.text2, 0.08) };
          const xl = proj.x(tails.xl), xh = proj.x(tails.xh), yl = proj.y(tails.yl), yh = proj.y(tails.yh);
          out.push({ type: 'rect', silent: true, shape: { x: rect.x, y: yl, width: Math.max(0, xl - rect.x), height: Math.max(0, rect.y + rect.height - yl) }, style: zone });
          out.push({ type: 'rect', silent: true, shape: { x: xh, y: rect.y, width: Math.max(0, rect.x + rect.width - xh), height: Math.max(0, yh - rect.y) }, style: zone });
        }
        if (fit) {
          out.push({
            type: 'line', silent: true,
            shape: { x1: proj.x(xs.min), y1: proj.y(fit.intercept + fit.slope * xs.min), x2: proj.x(xs.max), y2: proj.y(fit.intercept + fit.slope * xs.max) },
            style: { stroke: pal.text2, lineWidth: 1.5, lineDash: [6, 4] },
          });
        }
        return out;
      }, { clip: true, z: 1 });

      const tooltipFormatter = (p) => {
        if (!p || !p.data) return '';
        const [vx, vy] = p.data;
        const isTail = p.seriesId === 'colas';
        const rows = [
          { name: xLabel, value: vf.tip(vx), strong: true },
          { name: yLabel, value: vf.tip(vy), strong: true },
        ];
        return tipEl({ rows, note: isTail ? `Las dos están a la vez en su ${pct(tails.q, 0)} más ${vx <= tails.xl ? 'bajo' : 'alto'}` : undefined });
      };

      const common = {
        type: 'scatter', xAxisIndex: 0, yAxisIndex: 0, symbol: 'circle', silent: true, large: false, cursor: 'default',
        emphasis: { scale: 1.8, itemStyle: { borderColor: pal.text, borderWidth: 1.5, opacity: 1 } },
      };
      return {
        grid: { left: 4, right: 14, top: 20, bottom: 22, containLabel: true },
        xAxis: [{
          type: 'value', min: xs.min, max: xs.max, interval: xs.step, splitLine: { show: true },
          axisLabel: { fontFamily: pal.fontNum, formatter: axisTickFormatter(chart, 'xAxis', 0, { percent }) },
          axisPointer: { show: false },
          ...xTitle(pal, `${xLabel}${vf.unitLabel ? ` (${vf.unitLabel})` : ''}`),
        }, hiddenAxis()],
        yAxis: [{ type: 'value', min: ys.min, max: ys.max, interval: ys.step, axisLabel: { formatter: axisTickFormatter(chart, 'yAxis', 0, { percent }) }, axisPointer: { show: false } }, hiddenAxis()],
        tooltip: { trigger: 'item', triggerOn: 'none', formatter: tooltipFormatter },
        graphic: unitGraphic(pal, `${yLabel}${vf.unitLabel ? ` (${vf.unitLabel})` : ''}`),
        series: [
          { ...common, id: 'puntos', name: 'Observaciones', data: rest, symbolSize: size, z: 2, itemStyle: { color: alpha(c1, dense ? 0.5 : 0.7) } },
          { ...common, id: 'colas', name: 'Colas conjuntas', data: tail, symbolSize: size + 2.5, z: 3, itemStyle: { color: c2, borderColor: pal.surface, borderWidth: 1 } },
          overlay,
        ],
      };
    };
  }, [model, vf, xLabel, yLabel, percent]);

  // Punto más cercano al puntero (el blanco es todo el entorno del punto, no sus 6 px).
  const last = useRef(null);
  const showAt = (k, chart) => {
    const h = hit.current;
    if (!h || k < 0 || k >= h.map.length) return;
    const [seriesIndex, dataIndex] = h.map[k];
    if (last.current) chart.dispatchAction({ type: 'downplay', seriesIndex: last.current[0], dataIndex: last.current[1] });
    chart.dispatchAction({ type: 'highlight', seriesIndex, dataIndex });
    chart.dispatchAction({ type: 'showTip', seriesIndex, dataIndex });
    last.current = [seriesIndex, dataIndex];
  };
  const hide = (chart) => {
    if (last.current) chart.dispatchAction({ type: 'downplay', seriesIndex: last.current[0], dataIndex: last.current[1] });
    last.current = null;
    chart.dispatchAction({ type: 'hideTip' });
  };
  const nearest = (e, chart) => {
    const h = hit.current;
    if (!h) return;
    const r = gridRect(chart);
    if (e.offsetX < r.x - 6 || e.offsetX > r.x + r.width + 6 || e.offsetY < r.y - 6 || e.offsetY > r.y + r.height + 6) { hide(chart); return; }
    const finder = { xAxisIndex: 0, yAxisIndex: 0 };
    const a = chart.convertFromPixel(finder, [r.x, r.y]);
    const b = chart.convertFromPixel(finder, [r.x + r.width, r.y + r.height]);
    const kx = r.width / (b[0] - a[0]), ky = r.height / (b[1] - a[1]);
    let best = -1, bd = 40 * 40;
    for (let k = 0; k < h.pts.length; k++) {
      const dx = r.x + (h.pts[k].x - a[0]) * kx - e.offsetX, dy = r.y + (h.pts[k].y - a[1]) * ky - e.offsetY;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = k; }
    }
    if (best >= 0) showAt(best, chart); else hide(chart);
  };
  const events = { 'zr:mousemove': nearest, 'zr:click': nearest, 'zr:globalout': (e, chart) => hide(chart) };

  const legend = useMemo(() => {
    if (!model || (!model.tails && !model.fit)) return null;
    const items = [{ label: 'Observaciones', color: 'var(--series-1)', key: 'dot' }];
    if (model.tails) items.push({ label: `Las dos a la vez en su ${pct(model.tails.q, 0)} extremo`, color: 'var(--series-2)', key: 'dot' });
    if (model.fit) items.push({ label: model.fit.label, color: 'var(--chart-text-2)', key: 'ref' });
    return items;
  }, [model]);

  const table = useMemo(() => {
    if (!model) return null;
    return () => {
      const { pts, tails } = model;
      const idx = spreadIndices(pts.length);
      const u = vf.unitLabel ? ` (${vf.unitLabel})` : '';
      const columns = [{ label: `${xLabel}${u}`, num: true }, { label: `${yLabel}${u}`, num: true }];
      if (tails) columns.push({ label: 'Cola conjunta' });
      return {
        columns,
        rows: idx.map((k) => { const p = pts[k]; const row = [vf.table(p.x), vf.table(p.y)]; if (tails) row.push(p.t < 0 ? 'inferior' : p.t > 0 ? 'superior' : '—'); return row; }),
        note: [`Ordenadas por ${xLabel}.`, tableNote(idx.length, model.n, 'observaciones')].filter(Boolean).join(' '),
      };
    };
  }, [model, vf, xLabel, yLabel]);

  let note = null, aria = ariaLabel;
  if (model) {
    const parts = [];
    if (model.tails) {
      const { q, lower, upper } = model.tails;
      parts.push(`Caen a la vez en su ${pct(q, 0)} más bajo el ${pct(lower / model.n, 1)} de las observaciones y en su ${pct(q, 0)} más alto el ${pct(upper / model.n, 1)}; si fueran independientes se esperaría el ${pct(q * q, 2)} en cada esquina.`);
    }
    if (model.pts.length < model.n) parts.push(`Se dibujan ${int(model.pts.length)} de ${int(model.n)} observaciones.`);
    note = parts.join(' ') || null;
    aria = `${ariaLabel || title || 'Diagrama de dispersión'}. ${yLabel} frente a ${xLabel}, ${int(model.n)} observaciones${Number.isFinite(model.r) ? `, correlación ${num(model.r, 2)}` : ''}. ${note || ''}`;
  }

  return html`<${EChart} option=${option} empty=${!model} title=${title} subtitle=${subtitle} caption=${caption}
    ariaLabel=${aria} legend=${legend} table=${table} note=${note} events=${events}
    keyNav=${model ? { items: model.pts.length, show: showAt } : null}
    height=${height || 340} compactHeight=${compactHeight || Math.min(height || 300, 300)} />`;
}
