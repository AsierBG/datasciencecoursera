// LineChart — series temporales (histórico, volatilidad móvil, correlación móvil…).
// MultiLine — pequeños múltiplos: una serie por panel cuando comparten poco rango.

import {
  html, useState, useMemo, useStable, EChart, tipEl, overlaySeries, hiddenAxis, zoomX, ZOOM_SLIDER_SPACE,
  axisTickFormatter, timeTickFormatter, timeSplits, estimateYLabelWidth, valueFormat, extent, lowerBound, nearestIndex, lastFinite, spreadIndices, tableNote, len,
  seriesColor, seriesVar, alpha, textWidth, uiFont, numFont, fitText, textEl, flagElements, estimateFlagRows,
  FLAG_ROW_H, unitGraphic, dateFor, int, auto,
} from './core.js';

const xyCache = new WeakMap();

/** [t0, y0, t1, y1, …] en Float64Array (lo que ECharts recorre más rápido); con caché por serie. */
function interleave(t, y, n, log) {
  let hit = y && typeof y === 'object' ? xyCache.get(y) : null;
  if (hit && hit.t === t && hit.n === n && hit.log === log) return hit.data;
  const data = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const v = y[i];
    data[2 * i] = t[i];
    data[2 * i + 1] = log ? (v > 0 ? Math.log10(v) : NaN) : (Number.isFinite(v) ? v : NaN);
  }
  hit = { t, n, log, data };
  if (y && typeof y === 'object') xyCache.set(y, hit);
  return data;
}

/** Marcas «redondas» (1-2-5) para un eje logarítmico entre lo y hi (> 0). */
function logTicks(lo, hi) {
  const out = [];
  const decades = Math.log10(hi / lo);
  const mult = decades > 4 ? [1] : decades > 1.6 ? [1, 2, 5] : decades > 0.5 ? [1, 1.5, 2, 3, 5, 7] : [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9];
  for (let k = Math.floor(Math.log10(lo)); k <= Math.ceil(Math.log10(hi)); k++) {
    for (const m of mult) {
      const v = m * 10 ** k;
      if (v >= lo * 0.999 && v <= hi * 1.001) out.push(Math.log10(v));
    }
  }
  return out;
}

/**
 * Serie(s) temporal(es) sobre un único eje de valores.
 * props: series [{ name, t, y, color?: 1–8, dashed?, emphasis? }], freq, unit, percent,
 *        marks [{ t, label }], bandsY [{ from, to, label }], logScale, zoom (true),
 *        endLabels ('auto' | false), title, subtitle, caption, height, ariaLabel
 */
export function LineChart(props) {
  const {
    freq = 'D', unit = '', percent = false, logScale = false, zoom = true, endLabels = 'auto',
    title, subtitle, caption, height, compactHeight, ariaLabel, tools,
  } = props;
  const series = useStable(props.series), marks = useStable(props.marks), bandsY = useStable(props.bandsY);
  const [hidden, setHidden] = useState(() => new Set());

  const model = useMemo(() => {
    const S = [];
    (series || []).forEach((s, i) => {
      if (!s) return;
      const n = Math.min(len(s.t), len(s.y));
      if (!n) return;
      const [mn, mx, cnt] = extent(s.y, 0, n);
      if (!cnt) return;
      const [t0, t1, tc] = extent(s.t, 0, n);
      if (!tc) return;
      // puntos sueltos (entre dos huecos): una línea no los pintaría
      const iso = [];
      if (cnt < n) {
        for (let k = 0; k < n && iso.length < 4000; k++) {
          if (Number.isFinite(s.y[k]) && !(k > 0 && Number.isFinite(s.y[k - 1])) && !(k + 1 < n && Number.isFinite(s.y[k + 1]))) iso.push(k);
        }
      }
      S.push({
        i, name: s.name || `Serie ${i + 1}`, t: s.t, y: s.y, n, slot: s.color || i + 1, dashed: !!s.dashed,
        emphasis: !!s.emphasis, mn, mx, t0, t1, last: lastFinite(s.y, n), step: n > 1 ? (t1 - t0) / (n - 1) : 0, iso,
      });
    });
    if (!S.length) return null;
    const anyEmphasis = S.some((s) => s.emphasis);
    for (const s of S) s.muted = anyEmphasis && !s.emphasis;
    let yMin = Infinity, yMax = -Infinity, tMin = Infinity, tMax = -Infinity;
    for (const s of S) { yMin = Math.min(yMin, s.mn); yMax = Math.max(yMax, s.mx); tMin = Math.min(tMin, s.t0); tMax = Math.max(tMax, s.t1); }
    return { S, yMin, yMax, tMin, tMax, anyEmphasis };
  }, [series]);

  const vf = useMemo(() => valueFormat({ unit, percent, ref: model ? Math.max(Math.abs(model.yMin), Math.abs(model.yMax)) : undefined }), [unit, percent, model]);
  const log = !!(logScale && model && model.yMin > 0 && model.yMax > model.yMin);

  const option = useMemo(() => {
    if (!model) return null;
    const { S, tMin, tMax } = model;
    const marksOk = (marks || []).filter((m) => m && Number.isFinite(m.t));
    const bands = (bandsY || []).filter((b) => b && Number.isFinite(b.from) && Number.isFinite(b.to));
    return (ctx) => {
      const { pal, compact, width, chart } = ctx;
      const vis = S.filter((s) => !hidden.has(s.i));
      const colorOf = (s) => (s.muted ? pal.muted : seriesColor(pal, s.slot));
      const fy = log ? (v) => (v > 0 ? Math.log10(v) : NaN) : (v) => v;
      const unitText = [vf.unitLabel, log ? 'escala logarítmica' : ''].filter(Boolean).join(' · ');
      const flags = marksOk.map((m) => ({ x: m.t, text: m.label || '', kind: 'ref' }));
      const span = tMax - tMin || 1;
      const rows = estimateFlagRows(pal, flags, (x) => (x - tMin) / span, width, { maxRows: compact ? 3 : 4, left: 44, right: 60 });
      const topBand = rows * FLAG_ROW_H;
      const slider = zoom && !compact && !ctx.static;

      // Rótulos directos en el extremo derecho: valor (una serie) o nombre (varias, si no convergen).
      const lblFont = vis.length === 1 ? numFont(pal, 11, 500) : uiFont(pal, 11, 500);
      let endMode = 'none';
      let endWidth = 0;
      if (endLabels !== false && vis.length === 1) {
        endMode = 'value';
        const s = vis[0];
        endWidth = Math.max(textWidth(vf.short(s.mn), lblFont), textWidth(vf.short(s.mx), lblFont), textWidth(vf.short(s.y[s.last]), lblFont));
      } else if (endLabels !== false && !compact && vis.length >= 2 && vis.length <= 4) {
        const lo = Math.min(...vis.map((s) => fy(s.mn))), hi = Math.max(...vis.map((s) => fy(s.mx)));
        const ys = vis.map((s) => fy(s.y[s.last])).sort((a, b) => a - b);
        let gap = Infinity;
        for (let k = 1; k < ys.length; k++) gap = Math.min(gap, ys[k] - ys[k - 1]);
        const plotH = ctx.height - 70 - topBand;
        if ((gap / (hi - lo || 1)) * plotH >= 15) {
          endMode = 'name';
          endWidth = Math.max(...vis.map((s) => Math.min(110, textWidth(s.name, lblFont))));
        }
      }

      const lines = vis.map((s) => {
        const color = colorOf(s);
        return {
          type: 'line', name: s.name, id: `s${s.i}`, xAxisIndex: 0, yAxisIndex: 0,
          data: interleave(s.t, s.y, s.n, log), dimensions: ['t', 'y'], encode: { x: 0, y: 1 },
          showSymbol: s.n === 1, symbol: s.n === 1 ? 'circle' : 'none', symbolSize: 8,
          sampling: 'lttb', connectNulls: false, silent: true, z: s.muted ? 2 : 3,
          lineStyle: { color, width: s.muted ? 1.5 : 2, type: s.dashed ? [6, 4] : 'solid', cap: s.dashed ? 'butt' : 'round', join: 'round' },
          itemStyle: { color },
        };
      });

      const bandLayer = bands.length ? overlaySeries('bandas', chart, ({ rect, proj }) => {
        const out = [];
        for (const b of bands) {
          const a = proj.y(fy(Math.max(b.from, b.to))), c = proj.y(fy(Math.min(b.from, b.to)));
          if (!Number.isFinite(a) || !Number.isFinite(c)) continue;
          const y0 = Math.max(rect.y, Math.min(a, c)), y1 = Math.min(rect.y + rect.height, Math.max(a, c));
          if (y1 <= y0) continue;
          out.push({ type: 'rect', silent: true, shape: { x: rect.x, y: y0, width: rect.width, height: y1 - y0 }, style: { fill: alpha(pal.text2, 0.1) } });
        }
        return out;
      }, { clip: true, z: 1 }) : null;
      // Los rótulos de las franjas van por encima de las líneas, con un fondo que las deja leer.
      const bandLabels = ({ rect, proj }) => {
        const out = [];
        for (const b of bands) {
          if (!b.label) continue;
          const a = proj.y(fy(Math.max(b.from, b.to))), c = proj.y(fy(Math.min(b.from, b.to)));
          const y0 = Math.max(rect.y, Math.min(a, c)), y1 = Math.min(rect.y + rect.height, Math.max(a, c));
          if (!(y1 - y0 >= 18)) continue;
          out.push(textEl(rect.x + 4, y0 + 3, fitText(b.label, uiFont(pal, 11), rect.width - 16), {
            fill: pal.text2, fontSize: 11, fontFamily: pal.fontUi, verticalAlign: 'top', align: 'left',
            backgroundColor: alpha(pal.surface, 0.78), padding: [2, 4], borderRadius: 2,
          }));
        }
        return out;
      };

      const noteLayer = overlaySeries('anotaciones', chart, ({ rect, proj }) => {
        const out = bandLabels({ rect, proj }).concat(flagElements({ pal, proj, rect, markers: flags, topBand }));
        for (const s of vis) {
          if (s.n === 1) continue;
          for (const k of s.iso) {
            const px = proj.x(s.t[k]), py = proj.y(fy(s.y[k]));
            if (px >= rect.x - 1 && px <= rect.x + rect.width + 1 && py >= rect.y - 1 && py <= rect.y + rect.height + 1) {
              out.push({ type: 'circle', silent: true, shape: { cx: px, cy: py, r: 2.5 }, style: { fill: colorOf(s) } });
            }
          }
        }
        const ends = [];
        for (const s of vis) {
          let i = Math.min(s.n, lowerBound(s.t, proj.xMax + 1e-6 * span, 0, s.n)) - 1;
          i = lastFinite(s.y, i + 1);
          if (i < 0) continue;
          const px = proj.x(s.t[i]), py = proj.y(fy(s.y[i]));
          if (!(px >= rect.x - 1 && px <= rect.x + rect.width + 1 && py >= rect.y - 1 && py <= rect.y + rect.height + 1)) continue;
          ends.push({ s, px, py, v: s.y[i] });
        }
        if (vis.length <= 4) {
          for (const e of ends) {
            out.push({ type: 'circle', silent: true, shape: { cx: e.px, cy: e.py, r: 4 }, style: { fill: colorOf(e.s), stroke: pal.surface, lineWidth: 2 } });
          }
        }
        if (endMode !== 'none' && ends.length === vis.length) {
          const sorted = ends.slice().sort((a, b) => a.py - b.py);
          let clash = false;
          for (let k = 1; k < sorted.length; k++) if (sorted[k].py - sorted[k - 1].py < 13) clash = true;
          if (!clash) {
            for (const e of ends) {
              const text = endMode === 'value' ? vf.short(e.v) : fitText(e.s.name, lblFont, 110);
              out.push(textEl(e.px + 9, e.py, text, {
                fill: endMode === 'value' ? pal.text : pal.text2, fontSize: 11, fontWeight: 500,
                fontFamily: endMode === 'value' ? pal.fontNum : pal.fontUi, align: 'left', verticalAlign: 'middle',
              }));
            }
          }
        }
        return out;
      }, { clip: false, z: 6 });

      const tooltipFormatter = (params) => {
        const p = Array.isArray(params) ? params[0] : params;
        const tv = p && (p.axisValue ?? (p.value && p.value[0]));
        if (!Number.isFinite(tv)) return '';
        const rowsTip = [];
        for (const s of vis) {
          if (tv < s.t0 - s.step * 0.75 || tv > s.t1 + s.step * 0.75) continue;
          const i = nearestIndex(s.t, tv, s.n);
          rowsTip.push({ name: s.name, value: vf.tip(s.y[i]), color: colorOf(s), key: s.dashed ? 'dash' : 'line' });
        }
        const near = marksOk.find((m) => Math.abs(m.t - tv) <= (S[0].step || 1) * 0.5 && m.label);
        return tipEl({ title: dateFor(tv, freq), rows: rowsTip, note: near ? near.label : undefined });
      };

      const yAxis0 = {
        type: 'value', scale: true, splitNumber: compact ? 4 : 5,
        axisLabel: { formatter: axisTickFormatter(chart, 'yAxis', 0, { percent, log }) },
      };
      if (log) {
        const ticks = logTicks(model.yMin, model.yMax);
        if (ticks.length >= 2) {
          yAxis0.min = Math.min(ticks[0], Math.log10(model.yMin));
          yAxis0.max = Math.max(ticks[ticks.length - 1], Math.log10(model.yMax));
          yAxis0.axisTick = { show: false, customValues: ticks };
          yAxis0.axisLabel.customValues = ticks;
          yAxis0.axisLabel.showMinLabel = true;
          yAxis0.axisLabel.showMaxLabel = true;
        }
      }
      const rightPad = 14 + (endMode !== 'none' ? Math.ceil(endWidth) + 6 : 0);
      const yLabelW = log ? 30 : estimateYLabelWidth(pal, model.yMin, model.yMax, compact ? 4 : 5, { percent });
      return {
        grid: {
          left: 4, right: rightPad,
          top: (unitText ? 20 : 8) + topBand + (rows ? 2 : 0), bottom: slider ? ZOOM_SLIDER_SPACE : 4, containLabel: true,
        },
        xAxis: [{ type: 'time', min: 'dataMin', max: 'dataMax', splitNumber: timeSplits(width - rightPad - 40), axisLabel: { formatter: timeTickFormatter(chart) } }, hiddenAxis()],
        yAxis: [yAxis0, hiddenAxis()],
        dataZoom: zoom && !ctx.static ? zoomX(pal, compact, { left: 12 + yLabelW, right: rightPad }) : undefined,
        tooltip: { trigger: 'axis', formatter: tooltipFormatter },
        graphic: unitGraphic(pal, unitText),
        series: [...lines, bandLayer, noteLayer].filter(Boolean),
      };
    };
  }, [model, hidden, marks, bandsY, vf, log, freq, zoom, endLabels, percent]);

  const legend = useMemo(() => {
    if (!model || model.S.length < 2) return null;
    return model.S.map((s) => ({
      label: s.name, color: s.muted ? 'var(--chart-muted)' : seriesVar(s.slot), key: s.dashed ? 'dash' : 'line',
      off: hidden.has(s.i),
      onToggle: () => setHidden((h) => {
        const next = new Set(h);
        if (next.has(s.i)) next.delete(s.i); else if (next.size < model.S.length - 1) next.add(s.i);
        return next;
      }),
    }));
  }, [model, hidden]);

  const table = useMemo(() => {
    if (!model) return null;
    return () => {
      const { S } = model;
      const base = S.reduce((a, b) => (b.n > a.n ? b : a), S[0]);
      const idx = spreadIndices(base.n);
      const u = vf.unitLabel ? ` (${vf.unitLabel})` : '';
      return {
        columns: [{ label: 'Fecha' }, ...S.map((s) => ({ label: `${s.name}${u}`, num: true }))],
        rows: idx.map((i) => {
          const tv = base.t[i];
          return [dateFor(tv, freq), ...S.map((s) => {
            if (s === base) return vf.table(s.y[i]);
            const j = nearestIndex(s.t, tv, s.n);
            return j >= 0 && Math.abs(s.t[j] - tv) <= (s.step || 1) * 0.5 ? vf.table(s.y[j]) : '—';
          })];
        }),
        note: tableNote(idx.length, base.n),
      };
    };
  }, [model, vf, freq]);

  const aria = model
    ? `${ariaLabel || title || 'Serie temporal'}. ${model.S.length === 1 ? 'Una serie' : `${model.S.length} series`}, ${int(Math.max(...model.S.map((s) => s.n)))} puntos, del ${dateFor(model.tMin, freq)} al ${dateFor(model.tMax, freq)}; mínimo ${auto(model.yMin)} y máximo ${auto(model.yMax)}${unit ? ` ${unit}` : ''}`
    : ariaLabel;
  const note = logScale && model && !log && !(model.yMin > 0) ? 'La escala logarítmica no se aplica: la serie tiene valores nulos o negativos.' : null;

  return html`<${EChart} option=${option} empty=${!model} title=${title} subtitle=${subtitle} caption=${caption}
    ariaLabel=${aria} legend=${legend} table=${table} note=${note} tools=${tools}
    height=${height || 320} compactHeight=${compactHeight || Math.min(height || 260, 260)} pan=${zoom}
    zoomKey=${model ? `${model.tMin}|${model.tMax}` : ''} />`;
}

/**
 * Pequeños múltiplos: un LineChart compacto por serie, cada uno con su eje.
 * props: panels [{ title, series, unit, percent, … }] + props comunes de LineChart.
 */
export function MultiLine({ panels, height = 180, ...common }) {
  const list = (panels || []).filter(Boolean);
  if (!list.length) return html`<${EChart} empty=${true} title=${common.title} />`;
  return html`<div class="chart-multi">
    ${list.map((p, i) => html`<${LineChart} key=${p.key || p.title || i} ...${common} zoom=${false} height=${height} compactHeight=${height} ...${p} />`)}
  </div>`;
}
