// Sparkline — minigráfico en línea, sin ejes, para listas de variables.
// SVG con variables CSS: cambia de tema sin JavaScript.

import { html, useMemo, len, extent, lastFinite, auto } from './core.js';

/**
 * props: y (array), width (96), height (28), color (hueco 1–8 para la línea; por defecto gris
 *        de contexto con el último punto en el color de la serie 1), ariaLabel
 */
export function Sparkline({ y, width = 96, height = 28, color, ariaLabel, class: cls }) {
  const geom = useMemo(() => {
    const n = len(y);
    const [mn, mx, cnt] = extent(y || [], 0, n);
    if (cnt < 2) return null;
    const pad = 4;
    const w = Math.max(8, width - 2 * pad), h = Math.max(4, height - 2 * pad);
    const span = mx - mn || 1;
    const px = (i) => pad + (n > 1 ? (i / (n - 1)) * w : w / 2);
    const py = (v) => pad + h - ((v - mn) / span) * h;
    // un par mín/máx por píxel: conserva los picos con series largas
    const buckets = Math.max(2, Math.floor(w));
    let d = '';
    let pen = false;
    const add = (i) => { d += `${pen ? 'L' : 'M'}${px(i).toFixed(1)} ${py(y[i]).toFixed(1)}`; pen = true; };
    if (n <= buckets * 2) {
      for (let i = 0; i < n; i++) { if (Number.isFinite(y[i])) add(i); else pen = false; }
    } else {
      for (let b = 0; b < buckets; b++) {
        const a = Math.floor((b * n) / buckets), e = Math.floor(((b + 1) * n) / buckets);
        let lo = -1, hi = -1;
        for (let i = a; i < e; i++) {
          if (!Number.isFinite(y[i])) continue;
          if (lo < 0 || y[i] < y[lo]) lo = i;
          if (hi < 0 || y[i] > y[hi]) hi = i;
        }
        if (lo < 0) { pen = false; continue; }
        if (lo < hi) { add(lo); add(hi); } else if (hi < lo) { add(hi); add(lo); } else add(lo);
      }
    }
    const last = lastFinite(y, n);
    let first = 0;
    while (first < n && !Number.isFinite(y[first])) first++;
    return { d, ex: px(last), ey: py(y[last]), mn, mx, first: y[first], last: y[last] };
  }, [y, width, height]);

  if (!geom) {
    return html`<span class=${`chart-spark chart-spark--empty${cls ? ` ${cls}` : ''}`} style=${`width:${width}px;height:${height}px`} role="img" aria-label=${`${ariaLabel || 'Evolución'}: sin datos`}></span>`;
  }
  const slot = color >= 1 && color <= 8 ? Math.round(color) : 0;
  const stroke = slot ? `var(--series-${slot})` : 'var(--chart-ref)';
  const dot = slot ? `var(--series-${slot})` : 'var(--series-1)';
  const label = `${ariaLabel || 'Evolución'}: de ${auto(geom.first)} a ${auto(geom.last)}; mínimo ${auto(geom.mn)}, máximo ${auto(geom.mx)}`;
  return html`<svg class=${`chart-spark${cls ? ` ${cls}` : ''}`} width=${width} height=${height} viewBox=${`0 0 ${width} ${height}`} role="img" aria-label=${label}>
    <path d=${geom.d} fill="none" stroke=${stroke} stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />
    <circle cx=${geom.ex.toFixed(1)} cy=${geom.ey.toFixed(1)} r="3" fill=${dot} stroke="var(--chart-surface)" stroke-width="1.5" />
  </svg>`;
}
