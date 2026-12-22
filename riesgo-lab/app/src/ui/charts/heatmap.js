// Heatmap — matriz de correlaciones. Escala divergente centrada en 0 sobre [−1, 1]
// (azul = se mueven al revés, gris = sin relación, rojo = se mueven juntas), valor escrito
// en cada celda y celdas pulsables.

import {
  html, useMemo, useStable, EChart, tipEl, useChartTheme, len, mix, inkOn, textWidth, uiFont, numFont, num, int,
} from './core.js';

const GAP = 2;

function valueAt(matrix, i, j) {
  const row = matrix && matrix[i];
  const v = row ? Number(row[j]) : NaN;
  return Number.isFinite(v) ? v : NaN;
}

/** Geometría de la matriz para un ancho de lienzo dado (y, al exportar, también un alto máximo). */
function layout(pal, labels, width, maxCell, maxHeight) {
  const N = labels.length;
  const font = uiFont(pal, 11);
  let maxLabel = 0;
  for (const l of labels) maxLabel = Math.max(maxLabel, textWidth(l, font));
  const yText = Math.ceil(Math.min(maxLabel, width < 520 ? 84 : 150)) + 2;
  const yLabelW = yText + 10;
  // la celda mínima deja escribir la cifra con un decimal; si no caben todas, la matriz se desplaza
  const minCell = Math.max(26, Math.ceil(textWidth('−0,0', numFont(pal, 10))) + GAP + 6);
  let cell = Math.max(minCell, Math.min(maxCell, Math.floor((width - yLabelW - 4) / N)));
  if (maxHeight) {
    // imagen de tamaño fijo: la matriz entera tiene que caber, aunque las celdas queden pequeñas
    const head = Math.ceil(Math.min(maxLabel, 96) * 0.71) + 16;
    cell = Math.max(8, Math.min(cell, Math.floor((maxHeight - head - 40) / N), Math.floor((width - yLabelW - 4) / N)));
  }
  // rótulos de columna: horizontales si caben; si no, inclinados, y verticales como último recurso
  const xText = Math.ceil(Math.min(maxLabel, 96)) + 2;
  const fits = maxLabel <= cell - 6;
  const slant = !fits && yLabelW + cell / 2 - xText * 0.71 >= 2;      // el rótulo inclinado acaba en su columna y vuela hacia la izquierda
  const rotate = fits ? 0 : slant ? 45 : 90;
  const topBand = fits ? 22 : slant ? Math.ceil(xText * 0.71) + 14 : xText + 10;
  return { N, yLabelW, yText, cell, rotate, xText: fits ? cell - 4 : xText, topBand, minWidth: yLabelW + N * minCell + 4, height: topBand + N * cell + 40 };
}

/**
 * props: labels (string[]), matrix (number[][], simétrica, valores en [−1, 1]),
 *        onCellClick?(i, j), selected?: [i, j], valueName ('Correlación'), maxCell (56),
 *        title, subtitle, caption, ariaLabel
 */
export function Heatmap(props) {
  const {
    onCellClick, valueName = 'Correlación', maxCell = 56,
    title, subtitle, caption, ariaLabel,
  } = props;
  const labels = useStable(props.labels), matrix = useStable(props.matrix), selected = useStable(props.selected);
  const pal0 = useChartTheme();

  const model = useMemo(() => {
    const N = len(labels);
    if (!N || len(matrix) < N) return null;
    const names = Array.from(labels, (l) => String(l));
    let finite = 0, hasNeg = false, best = null, worst = null;
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        const v = valueAt(matrix, i, j);
        if (!Number.isFinite(v)) continue;
        finite++;
        if (v < 0) hasNeg = true;
        if (j > i) {
          if (!best || v > best.v) best = { i, j, v };
          if (!worst || v < worst.v) worst = { i, j, v };
        }
      }
    }
    if (!finite) return null;
    return { N, names, hasNeg, best, worst };
  }, [labels, matrix]);

  const option = useMemo(() => {
    if (!model) return null;
    const { N, names, hasNeg } = model;
    const data = [];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) data.push([j, i, valueAt(matrix, i, j)]);
    const sel = Array.isArray(selected) && selected.length === 2 ? selected : null;
    const isSel = (i, j) => !!sel && ((sel[0] === i && sel[1] === j) || (sel[0] === j && sel[1] === i));
    return (ctx) => {
      const { pal } = ctx;
      const L = layout(pal, names, ctx.inner.width, maxCell, ctx.static ? ctx.inner.height : 0);
      const colorOf = (v) => (!Number.isFinite(v) ? pal.grid : v >= 0 ? mix(pal.div.mid, pal.div.pos, Math.min(1, v)) : mix(pal.div.mid, pal.div.neg, Math.min(1, -v)));
      const fontSize = L.cell < 34 ? 10 : 11;
      const font = numFont(pal, fontSize);
      const room = L.cell - GAP - 6;
      const probe = (d) => textWidth(`${hasNeg ? '−' : ''}0,${'0'.repeat(d)}`, font);
      const decimals = probe(2) <= room ? 2 : probe(1) <= room ? 1 : -1;
      const side = N * L.cell;
      const axisLabel = { interval: 0, color: pal.text2, fontFamily: pal.fontUi, fontSize: 11, hideOverlap: false, overflow: 'truncate', ellipsis: '…' };

      // escala de color bajo la matriz
      const sy = L.topBand + side + 14;
      const sx = L.yLabelW;
      const barW = Math.max(80, Math.min(160, side - 44));
      const stops = [{ offset: 0, color: pal.div.neg }, { offset: 0.5, color: pal.div.mid }, { offset: 1, color: pal.div.pos }];
      const scale = {
        type: 'group', left: sx, top: sy - 6, silent: true,
        children: [
          { type: 'text', x: 0, y: 10, style: { text: '−1', fill: pal.text2, fontSize: 11, fontFamily: pal.fontNum, verticalAlign: 'middle' } },
          { type: 'rect', shape: { x: 22, y: 6, width: barW, height: 8, r: 2 }, style: { fill: { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops: stops } } },
          { type: 'rect', shape: { x: 22 + barW / 2 - 0.5, y: 3, width: 1, height: 14 }, style: { fill: pal.text2 } },
          { type: 'text', x: 22 + barW + 6, y: 10, style: { text: '+1', fill: pal.text2, fontSize: 11, fontFamily: pal.fontNum, verticalAlign: 'middle' } },
          { type: 'text', x: 22 + barW / 2, y: 26, style: { text: '0', fill: pal.text2, fontSize: 11, fontFamily: pal.fontNum, align: 'center', verticalAlign: 'middle' } },
        ],
      };

      return {
        grid: { left: L.yLabelW, top: L.topBand, width: side, height: side, containLabel: false },
        xAxis: {
          type: 'category', data: names, position: 'top', axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: { ...axisLabel, rotate: L.rotate, width: L.xText, margin: 6 },
        },
        yAxis: {
          type: 'category', data: names, inverse: true, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: { ...axisLabel, width: L.yText, margin: 8 },
        },
        tooltip: {
          trigger: 'item',
          formatter: (p) => {
            if (!p || !p.data) return '';
            const [j, i, v] = p.data;
            if (i === j) return tipEl({ title: names[i], rows: [{ name: 'Consigo misma', value: '1' }] });
            return tipEl({
              title: `${names[i]} × ${names[j]}`,
              rows: [{ name: valueName, value: Number.isFinite(v) ? num(v, 3) : '—', color: colorOf(v), key: 'rect', strong: true }],
              note: onCellClick ? 'Pulsa para ver el detalle de este par' : undefined,
            });
          },
        },
        graphic: [scale],
        series: [{
          type: 'custom', id: 'celdas', name: valueName, data, encode: { x: 0, y: 1 }, clip: false,
          renderItem: (params, api) => {
            const j = api.value(0), i = api.value(1), v = api.value(2);
            const c = api.coord([j, i]);
            const size = L.cell - GAP;
            const diag = i === j;
            const fill = diag ? pal.grid : colorOf(v);
            const chosen = !diag && isSel(i, j);
            const children = [{
              type: 'rect', shape: { x: c[0] - size / 2, y: c[1] - size / 2, width: size, height: size, r: 2 },
              style: { fill, stroke: chosen ? pal.text : null, lineWidth: chosen ? 2 : 0 },
              emphasis: { style: { stroke: pal.text, lineWidth: 1.5 } },
            }];
            if (decimals >= 0 || diag) {
              const text = diag ? '1' : Number.isFinite(v) ? num(v, decimals) : '—';
              children.push({
                type: 'text', silent: true,
                style: { text, x: c[0], y: c[1] + 0.5, align: 'center', verticalAlign: 'middle', fill: diag ? pal.text2 : inkOn(fill), fontSize, fontFamily: pal.fontNum },
              });
            }
            return { type: 'group', children };
          },
        }],
      };
    };
  }, [model, matrix, selected, maxCell, valueName, !!onCellClick]);

  const table = useMemo(() => {
    if (!model) return null;
    return () => ({
      columns: [{ label: '' }, ...model.names.map((l) => ({ label: l, num: true }))],
      rows: model.names.map((l, i) => [l, ...model.names.map((_, j) => num(valueAt(matrix, i, j), 3))]),
    });
  }, [model, matrix]);

  const L0 = model ? layout(pal0, model.names, 320, maxCell) : null;
  const pairText = (p) => `${model.names[p.i]} y ${model.names[p.j]} (${num(p.v, 2)})`;
  const aria = model
    ? `${ariaLabel || title || 'Matriz de correlaciones'}. ${int(model.N)} variables${model.best && model.N > 2 ? `; el par más correlacionado es ${pairText(model.best)} y el menos, ${pairText(model.worst)}` : model.best ? `; ${pairText(model.best)}` : ''}`
    : ariaLabel;

  const fire = (i, j) => { if (onCellClick && i !== j) onCellClick(i, j); };
  const events = { click: (p) => { if (p && p.seriesId === 'celdas' && p.data) fire(p.data[1], p.data[0]); } };

  return html`<${EChart} option=${option} empty=${!model} title=${title} subtitle=${subtitle} caption=${caption}
    ariaLabel=${aria} table=${table} events=${events} responsive="width"
    minWidth=${L0 ? L0.minWidth : undefined}
    height=${(w) => (model ? layout(pal0, model.names, Math.max(w, L0.minWidth), maxCell).height : 200)}
    keyNav=${model ? { items: model.N * model.N, seriesIndex: 0, onEnter: (k) => fire(Math.floor(k / model.N), k % model.N) } : null} />`;
}
