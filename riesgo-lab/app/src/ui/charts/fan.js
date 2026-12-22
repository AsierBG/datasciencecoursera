// FanChart — abanico de percentiles de una simulación a lo largo del horizonte.
// Bandas anidadas en azul secuencial (la más ancha, la más clara), mediana en línea de 2 px,
// histórico reciente antes de «hoy», trayectorias de ejemplo opcionales y un paso
// seleccionable (para enseñar al lado la distribución en ese punto del horizonte).

import {
  html, useState, useMemo, useRef, useStable, EChart, tipEl, overlaySeries, hiddenAxis, zoomX, ZOOM_SLIDER_SPACE, gridRect,
  axisTickFormatter, timeTickFormatter, timeSplits, estimateYLabelWidth, valueFormat, extent, lowerBound, nearestIndex, lastFinite, spreadIndices, tableNote, len,
  alpha, textWidth, uiFont, textEl, unitGraphic, dateFor, int, auto,
} from './core.js';

const PREFERRED_PAIRS = [[1, 99], [5, 95], [25, 75]];

function pickPairs(p) {
  const has = (q) => p.indexOf(q) >= 0;
  let pairs = PREFERRED_PAIRS.filter(([a, b]) => has(a) && has(b));
  if (!pairs.length) {
    pairs = p.filter((q) => q < 50 && has(100 - q)).sort((a, b) => a - b).slice(0, 3).map((q) => [q, 100 - q]);
  }
  return pairs;
}

/** [t, y] intercalado con el punto de origen (último dato observado) por delante. */
function lineData(T, y, n, origin) {
  const off = origin ? 1 : 0;
  const d = new Float64Array((n + off) * 2);
  if (origin) { d[0] = origin.t; d[1] = origin.y; }
  for (let i = 0; i < n; i++) {
    const v = y[i];
    d[2 * (i + off)] = T[i];
    d[2 * (i + off) + 1] = Number.isFinite(v) ? v : NaN;
  }
  return d;
}

/** Polígono de una banda en píxeles, reducido a un punto por píxel con envolvente mín/máx. */
function bandPoints(proj, rect, T, lo, hi, n, origin) {
  const i0 = Math.max(0, lowerBound(T, proj.xMin, 0, n) - 1);
  const i1 = Math.min(n - 1, lowerBound(T, proj.xMax, 0, n));
  if (i1 < i0) return null;
  const bucket = Math.max(1, Math.floor((i1 - i0 + 1) / Math.max(1, rect.width)));
  const up = [], down = [];
  if (origin && i0 === 0) {
    const p = [proj.x(origin.t), proj.y(origin.y)];
    up.push(p); down.push(p);
  }
  for (let i = i0; i <= i1; i += bucket) {
    const e = Math.min(i1 + 1, i + bucket);
    let mn = Infinity, mx = -Infinity;
    for (let j = i; j < e; j++) {
      const a = lo[j], b = hi[j];
      if (a < mn) mn = a;
      if (b > mx) mx = b;
    }
    if (!(mn <= mx) || mn === -Infinity || mx === Infinity) continue;
    const x = proj.x(T[bucket === 1 ? i : Math.min(i1, i + (bucket >> 1))]);
    up.push([x, proj.y(mx)]);
    down.push([x, proj.y(mn)]);
  }
  if (up.length < 2) return null;
  return up.concat(down.reverse());
}

const coverLabel = (a, b) => `${b - a} %${b - a === 50 ? ' central' : ''}`;

/**
 * props: times (Float64Array, futuros), bands { p: number[], values: Float32Array[] },
 *        mean?, central?, samplePaths?: Float32Array[], history?: { t, y }, freq, unit, percent,
 *        selectedStep?: índice 0…n−1, onStepSelect?(k),
 *        showPaths (false), maxPaths (30), historyFraction (0.6: tramo de histórico ≤ 60 % del horizonte),
 *        zoom (true), title, subtitle, caption, height, ariaLabel
 */
export function FanChart(props) {
  const {
    mean, central, freq = 'D', unit = '', percent = false,
    selectedStep, onStepSelect,
    showPaths = false, historyFraction = 0.6, zoom = true, maxPaths = 30,
    title, subtitle, caption, height, compactHeight, ariaLabel,
  } = props;
  const times = useStable(props.times, 0);
  const bands = useStable(props.bands), history = useStable(props.history), samplePaths = useStable(props.samplePaths, 1);
  const [paths, setPaths] = useState(!!showPaths);

  const model = useMemo(() => {
    const P = bands && Array.isArray(bands.p) ? bands.p : [];
    const V = bands && Array.isArray(bands.values) ? bands.values : [];
    let n = len(times);
    for (let k = 0; k < P.length; k++) n = Math.min(n, len(V[k]));
    if (!n || !P.length) return null;
    const by = new Map(P.map((p, k) => [p, V[k]]));
    const pairs = pickPairs(P);
    const median = by.get(50) || null;
    if (!pairs.length && !median) return null;
    let cnt = 0, lo = Infinity, hi = -Infinity;
    for (const arr of V) { const [a, b, c] = extent(arr, 0, n); if (c) { cnt += c; lo = Math.min(lo, a); hi = Math.max(hi, b); } }
    if (!cnt) return null;
    const t0 = times[0], t1 = times[n - 1];
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
    // tramo final del histórico
    let hist = null, origin = null;
    if (history && len(history.t) && len(history.y)) {
      const hn = Math.min(len(history.t), len(history.y));
      const last = lastFinite(history.y, hn);
      if (last >= 0 && history.t[last] < t0) {
        const from = Number.isFinite(historyFraction) ? history.t[last] - Math.max(t1 - t0, 1) * historyFraction : -Infinity;
        const i0 = Math.max(0, lowerBound(history.t, from, 0, last + 1));
        hist = { t: history.t, y: history.y, i0, i1: last };
        origin = { t: history.t[last], y: history.y[last] };
      }
    }
    // tonos: la banda más ancha, el más claro
    const colors = pairs.length === 3 ? [0, 1, 2] : pairs.length === 2 ? [0, 2] : [1];
    return { n, P, V, by, pairs, colors, median, t0, t1, hist, origin, lo, hi };
  }, [times, bands, history, historyFraction]);

  const vf = useMemo(() => valueFormat({ unit, percent, ref: model ? Math.max(Math.abs(model.lo), Math.abs(model.hi)) : undefined }), [unit, percent, model]);
  const hasPaths = Array.isArray(samplePaths) && samplePaths.length > 0;
  const sel = model && Number.isInteger(selectedStep) && selectedStep >= 0 && selectedStep < model.n ? selectedStep : null;
  const selectable = typeof onStepSelect === 'function';
  // El paso seleccionado se lee en vivo al pintar: moverlo no reconstruye el gráfico.
  const selRef = useRef(sel);
  selRef.current = sel;
  const hasSel = sel !== null;

  const option = useMemo(() => {
    if (!model) return null;
    const { n, by, pairs, colors, median, hist, origin, t0, t1 } = model;
    const T = times;
    const meanOk = len(mean) >= n ? mean : null;
    const centralOk = len(central) >= n ? central : null;
    return (ctx) => {
      const { pal, compact, width, chart } = ctx;
      const cMedian = pal.seq[5], cEdge = pal.seq[3];
      const cPath = alpha(pal.seq[5], pal.dark ? 0.42 : 0.34);
      const bandColor = (k) => pal.seq[colors[k]];
      const line = (id, y, style, extra) => ({
        type: 'line', id, name: id, xAxisIndex: 0, yAxisIndex: 0, data: lineData(T, y, n, origin), dimensions: ['t', 'y'], encode: { x: 0, y: 1 },
        showSymbol: false, symbol: 'none', sampling: 'lttb', silent: true, tooltip: { show: false }, lineStyle: { cap: 'butt', join: 'round', ...style }, ...extra,
      });
      const series = [];
      if (hist) {
        const m = hist.i1 - hist.i0 + 1;
        const d = new Float64Array(m * 2);
        for (let i = 0; i < m; i++) { d[2 * i] = hist.t[hist.i0 + i]; const v = hist.y[hist.i0 + i]; d[2 * i + 1] = Number.isFinite(v) ? v : NaN; }
        series.push({
          type: 'line', id: 'historico', name: 'Histórico', xAxisIndex: 0, yAxisIndex: 0, data: d, dimensions: ['t', 'y'], encode: { x: 0, y: 1 },
          showSymbol: false, symbol: 'none', sampling: 'lttb', silent: true, z: 5, lineStyle: { color: pal.history, width: 2, join: 'round' },
        });
      }
      // Bordes de la banda exterior: fijan el alcance del eje y separan el abanico del fondo
      // (el tono más claro no llega por sí solo a 2:1 contra la superficie).
      if (pairs.length) {
        const [a, b] = pairs[0];
        series.push(line('borde-inf', by.get(a), { color: cEdge, width: 1 }, { z: 2 }));
        series.push(line('borde-sup', by.get(b), { color: cEdge, width: 1 }, { z: 2 }));
      }
      if (paths && hasPaths) {
        samplePaths.slice(0, maxPaths).forEach((y, k) => {
          if (len(y) >= n) series.push(line(`tray-${k}`, y, { color: cPath, width: 1 }, { z: 3 }));
        });
      }
      if (centralOk) series.push(line('central', centralOk, { color: pal.history, width: 1.5, type: [2, 3] }, { z: 4 }));
      if (meanOk) series.push(line('media', meanOk, { color: cMedian, width: 1.5, type: [6, 4] }, { z: 4 }));
      if (median) {
        series.push(line('mediana', median, { color: cMedian, width: 2, cap: 'round' }, {
          z: 5, tooltip: { show: true },
          ...(n === 1 && !origin ? { showSymbol: true, symbol: 'circle', symbolSize: 8, itemStyle: { color: cMedian, borderColor: pal.surface, borderWidth: 2 } } : null),
        }));
      }
      else if (pairs.length) series[hist ? 1 : 0].tooltip = { show: true };

      const bandLayer = overlaySeries('abanico', chart, ({ rect, proj }) => pairs.map(([a, b], k) => {
        if (n === 1 && !origin) {
          // un solo paso y sin histórico: no hay abanico que abrir, se dibuja como columnas anidadas
          const x = proj.x(T[0]), y1 = proj.y(by.get(b)[0]), y0 = proj.y(by.get(a)[0]);
          const w = 36 - k * 10;
          return Number.isFinite(y0) && Number.isFinite(y1) ? { type: 'rect', silent: true, shape: { x: x - w / 2, y: Math.min(y0, y1), width: w, height: Math.abs(y0 - y1) }, style: { fill: bandColor(k) } } : null;
        }
        const pts = bandPoints(proj, rect, T, by.get(a), by.get(b), n, origin);
        return pts ? { type: 'polygon', silent: true, shape: { points: pts }, style: { fill: bandColor(k) } } : null;
      }), { clip: true, z: 1 });

      const medianLabel = compact ? 'P50' : 'mediana';
      const labelFont = uiFont(pal, 11, 500);
      const rightPad = Math.ceil(textWidth(median ? medianLabel : 'P99', labelFont)) + 12;
      const topBand = origin || selectable || hasSel ? 16 : 0;

      const noteLayer = overlaySeries('rotulos', chart, ({ rect, proj }) => {
        const out = [];
        const sel = selRef.current;
        const right = rect.x + rect.width;
        const txt = { fontSize: 11, fontFamily: pal.fontUi, verticalAlign: 'bottom' };
        // «hoy»: dónde irá su rótulo (a la izquierda de la frontera si cabe)
        let hoyBox = null, hoyLeft = true;
        const pxO = origin ? proj.x(origin.t) : NaN;
        if (origin && pxO >= rect.x - 0.5 && pxO <= right + 0.5) {
          const w = textWidth('hoy', uiFont(pal, 11));
          hoyLeft = pxO - 4 - w >= rect.x;
          hoyBox = hoyLeft ? [pxO - 4 - w, pxO - 4] : [pxO + 4, pxO + 4 + w];
        }
        // paso seleccionado: filete, punto sobre la mediana y rótulo que no pise «hoy»
        if (sel !== null) {
          const px = proj.x(T[sel]);
          if (px >= rect.x - 0.5 && px <= right + 0.5) {
            out.push({ type: 'line', silent: true, shape: { x1: px, y1: rect.y - 3, x2: px, y2: rect.y + rect.height }, style: { stroke: pal.text, lineWidth: 1 } });
            const texts = [`paso ${int(sel + 1)} · ${dateFor(T[sel], freq)}`, `paso ${int(sel + 1)}`];
            let placed = null;
            for (const label of texts) {
              const w = textWidth(label, labelFont);
              for (const toRight of [true, false]) {
                const box = toRight ? [px + 5, px + 5 + w] : [px - 5 - w, px - 5];
                if (box[0] < rect.x || box[1] > right + rightPad - 2) continue;
                if (hoyBox && box[0] < hoyBox[1] + 6 && box[1] > hoyBox[0] - 6) continue;
                placed = { label, toRight };
                break;
              }
              if (placed) break;
            }
            if (placed) out.push(textEl(placed.toRight ? px + 5 : px - 5, rect.y - 4, placed.label, { ...txt, fill: pal.text, fontWeight: 500, align: placed.toRight ? 'left' : 'right' }));
            if (median) {
              const py = proj.y(median[sel]);
              if (py >= rect.y && py <= rect.y + rect.height) {
                out.push({ type: 'circle', silent: true, shape: { cx: px, cy: py, r: 4 }, style: { fill: cMedian, stroke: pal.surface, lineWidth: 2 } });
              }
            }
          }
        }
        // «hoy»: frontera entre lo observado y lo simulado
        if (hoyBox) {
          const px = pxO;
          {
            out.push({ type: 'line', silent: true, shape: { x1: px, y1: rect.y - 3, x2: px, y2: rect.y + rect.height }, style: { stroke: pal.axis, lineWidth: 1 } });
            out.push(textEl(hoyLeft ? px - 4 : px + 4, rect.y - 4, 'hoy', { ...txt, fill: pal.text2, align: hoyLeft ? 'right' : 'left' }));
            const py = proj.y(origin.y);
            if (py >= rect.y && py <= rect.y + rect.height) {
              out.push({ type: 'circle', silent: true, shape: { cx: px, cy: py, r: 4 }, style: { fill: pal.history, stroke: pal.surface, lineWidth: 2 } });
            }
          }
        }
        // Rótulos directos en el borde derecho; si no caben, ceden los menos importantes.
        const iR = Math.min(n, lowerBound(T, proj.xMax + (t1 - t0) * 1e-9 + 1e-6, 0, n)) - 1;
        if (iR >= 0 && T[iR] >= proj.xMin) {
          const x = Math.min(proj.x(T[iR]), right) + 6;
          const cand = [];
          if (median) cand.push({ text: medianLabel, v: median[iR], strong: true });
          const order = pairs.length === 3 ? [1, 0, 2] : pairs.map((_, k) => k);
          for (const k of order) {
            const [a, b] = pairs[k];
            cand.push({ text: `P${b}`, v: by.get(b)[iR] }, { text: `P${a}`, v: by.get(a)[iR] });
          }
          const used = [];
          for (const c of cand) {
            const py = proj.y(c.v);
            if (!Number.isFinite(py) || py < rect.y - 2 || py > rect.y + rect.height + 2) continue;
            if (used.some((u) => Math.abs(u - py) < 13)) continue;
            used.push(py);
            out.push(textEl(x, py, c.text, {
              fill: c.strong ? pal.text : pal.text2, fontSize: 11, fontWeight: c.strong ? 500 : 400, fontFamily: pal.fontUi, align: 'left', verticalAlign: 'middle',
            }));
          }
        }
        return out;
      }, { clip: false, z: 7 });

      const tooltipFormatter = (params) => {
        const p = Array.isArray(params) ? params[0] : params;
        const tv = p && (p.axisValue ?? (p.value && p.value[0]));
        if (!Number.isFinite(tv)) return '';
        if (hist && origin && tv <= origin.t) {
          let j = lowerBound(hist.t, tv, hist.i0, hist.i1 + 1);
          if (j > hist.i1) j = hist.i1;
          else if (j > hist.i0 && tv - hist.t[j - 1] <= hist.t[j] - tv) j--;
          return tipEl({ title: dateFor(hist.t[j], freq), rows: [{ name: 'Observado', value: vf.tip(hist.y[j]), color: pal.history, key: 'line', strong: true }] });
        }
        const i = nearestIndex(T, tv, n);
        const rows = [];
        if (median) rows.push({ name: compact ? 'Mediana' : 'Mediana (P50)', value: vf.plain(median[i]), color: cMedian, key: 'line', strong: true });
        const lows = model.P.filter((q) => q < 50).sort((a, b) => b - a);
        const done = new Set([50]);
        for (const q of lows) {
          if (!by.has(100 - q)) continue;
          const k = pairs.findIndex(([a]) => a === q);
          rows.push({
            // en el móvil, solo los percentiles: la leyenda ya dice qué parte de las trayectorias encierra cada banda
            name: compact ? `P${q}–P${100 - q}` : `${coverLabel(q, 100 - q)} · P${q}–P${100 - q}`, value: `${vf.plain(by.get(q)[i])} – ${vf.plain(by.get(100 - q)[i])}`,
            color: k >= 0 ? bandColor(k) : null, key: 'rect',
          });
          done.add(q); done.add(100 - q);
        }
        for (const q of model.P.filter((x) => !done.has(x)).sort((a, b) => a - b)) rows.push({ name: `P${q}`, value: vf.plain(by.get(q)[i]) });
        if (meanOk) rows.push({ name: 'Media', value: vf.plain(meanOk[i]), color: cMedian, key: 'dash' });
        if (centralOk) rows.push({ name: 'Senda central', value: vf.plain(centralOk[i]), color: pal.history, key: 'dash' });
        return tipEl({ title: `${dateFor(T[i], freq)} · paso ${int(i + 1)} de ${int(n)}`, rows, note: vf.unitLabel && !compact ? `Valores en ${vf.unitLabel}` : undefined });
      };

      const slider = zoom && !compact && !ctx.static;
      return {
        grid: { left: 4, right: rightPad, top: (vf.unitLabel ? 20 : 8) + topBand, bottom: slider ? ZOOM_SLIDER_SPACE : 4, containLabel: true },
        xAxis: [{ type: 'time', min: 'dataMin', max: 'dataMax', splitNumber: timeSplits(width - rightPad - 40), axisLabel: { formatter: timeTickFormatter(chart) } }, hiddenAxis()],
        yAxis: [{ type: 'value', scale: true, splitNumber: compact ? 4 : 5, axisLabel: { formatter: axisTickFormatter(chart, 'yAxis', 0, { percent }) } }, hiddenAxis()],
        dataZoom: zoom && !ctx.static ? zoomX(pal, compact, { left: 12 + estimateYLabelWidth(pal, model.lo, model.hi, 5, { percent }), right: rightPad }) : undefined,
        tooltip: {
          trigger: 'axis', formatter: tooltipFormatter,
          // en pantallas estrechas el cuadro va arriba y al lado contrario del dedo, para tapar lo menos posible
          ...(compact ? { position: (point, params, dom, rect, size) => [point[0] < size.viewSize[0] / 2 ? size.viewSize[0] - size.contentSize[0] - 4 : 4, 4] } : null),
        },
        graphic: unitGraphic(pal, vf.unitLabel),
        series: [bandLayer, ...series, noteLayer],
      };
    };
  }, [model, times, mean, central, samplePaths, paths, hasPaths, vf, freq, zoom, percent, maxPaths, hasSel, selectable]);

  const legend = useMemo(() => {
    if (!model) return null;
    const items = [];
    const seqVar = (k) => `var(--seq-${model.colors[k] + 1})`;
    for (let k = model.pairs.length - 1; k >= 0; k--) {
      const [a, b] = model.pairs[k];
      items.push({ label: coverLabel(a, b), detail: `(P${a}–P${b})`, color: seqVar(k), key: 'rect' });
    }
    if (model.median) items.push({ label: 'Mediana', color: 'var(--seq-6)', key: 'line' });
    if (len(mean) >= model.n) items.push({ label: 'Media', color: 'var(--seq-6)', key: 'dash' });
    if (len(central) >= model.n) items.push({ label: 'Senda central', color: 'var(--chart-history)', key: 'dots' });
    if (model.hist) items.push({ label: 'Histórico', color: 'var(--chart-history)', key: 'line' });
    if (paths && hasPaths) items.push({ label: 'Trayectorias de ejemplo', color: 'var(--seq-6)', key: 'thin' });
    return items;
  }, [model, mean, central, paths, hasPaths]);

  const table = useMemo(() => {
    if (!model) return null;
    return () => {
      const { n, P, V } = model;
      const idx = spreadIndices(n);
      const order = P.map((p, k) => [p, k]).sort((a, b) => a[0] - b[0]);
      const cols = [{ label: 'Paso', num: true }, { label: 'Fecha' }, ...order.map(([p]) => ({ label: `P${p}`, num: true }))];
      const extra = [];
      if (len(mean) >= n) { cols.push({ label: 'Media', num: true }); extra.push(mean); }
      if (len(central) >= n) { cols.push({ label: 'Senda central', num: true }); extra.push(central); }
      return {
        columns: cols,
        rows: idx.map((i) => [int(i + 1), dateFor(times[i], freq), ...order.map(([, k]) => vf.table(V[k][i])), ...extra.map((a) => vf.table(a[i]))]),
        note: [vf.unitLabel ? `Valores en ${vf.unitLabel}.` : '', tableNote(idx.length, n, 'pasos')].filter(Boolean).join(' '),
      };
    };
  }, [model, times, mean, central, vf, freq]);

  const pick = (px, chart) => {
    if (!selectable || !model) return;
    const tv = chart.convertFromPixel({ xAxisIndex: 0, yAxisIndex: 0 }, [px, 0])[0];
    if (!Number.isFinite(tv)) return;
    if (model.origin && tv < (model.origin.t + model.t0) / 2) return;      // zona del histórico
    const k = nearestIndex(times, tv, model.n);
    if (k >= 0) onStepSelect(k);
  };
  const events = {
    'zr:click': (e, chart) => {
      const r = gridRect(chart);
      if (e.offsetX < r.x - 4 || e.offsetX > r.x + r.width + 4 || e.offsetY < r.y - 18 || e.offsetY > r.y + r.height) return;
      pick(Math.max(r.x, Math.min(r.x + r.width, e.offsetX)), chart);
    },
  };

  const tools = hasPaths && model
    ? html`<button type="button" class="chart-btn" aria-pressed=${paths ? 'true' : 'false'} onClick=${() => setPaths((v) => !v)}>Ver trayectorias</button>`
    : null;

  let aria = ariaLabel;
  if (model) {
    const last = model.n - 1;
    const parts = [`${ariaLabel || title || 'Abanico de simulación'}. Horizonte de ${int(model.n)} pasos, del ${dateFor(model.t0, freq)} al ${dateFor(model.t1, freq)}`];
    if (model.median) parts.push(`mediana final ${auto(model.median[last])}${unit ? ` ${unit}` : ''}`);
    if (model.pairs.length) {
      const [a, b] = model.pairs[0];
      parts.push(`entre ${auto(model.by.get(a)[last])} y ${auto(model.by.get(b)[last])} en el ${b - a} % de las trayectorias al final`);
    }
    if (selectable) parts.push('pulsa en el gráfico, o Intro tras moverte con las flechas, para elegir un paso');
    aria = parts.join('; ');
  }

  return html`<${EChart} option=${option} empty=${!model} title=${title} subtitle=${subtitle} caption=${caption}
    ariaLabel=${aria} legend=${legend} table=${table} tools=${tools} events=${events}
    keyNav=${{ yFrac: 0.5, onEnter: pick }} refreshKey=${sel}
    height=${height || 380} compactHeight=${compactHeight || Math.min(height || 300, 300)} pan=${zoom}
    zoomKey=${model ? `${model.t0}|${model.t1}|${model.n}` : ''} />`;
}
