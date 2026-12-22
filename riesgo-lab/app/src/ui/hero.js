// Abanico de trayectorias animado para la portada: la imagen que resume el laboratorio.
// Un histórico a la izquierda, "hoy" en el centro y, a la derecha, las trayectorias
// simuladas que se van abriendo con sus bandas de percentiles.
// Canvas puro; lee los colores de los tokens; respeta prefers-reduced-motion.

import { html, useEffect, useRef } from '../../vendor/htm-preact.js';

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rnd) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Genera histórico + trayectorias con volatilidad que se agrupa (GARCH) y leve reversión. */
function simulate(seed, nHist, nSteps, nPaths) {
  const rnd = mulberry(seed);
  const step = (x, s2) => {
    const z = gauss(rnd);
    const eps = Math.sqrt(s2) * z;
    const nx = x + 0.012 * (Math.log(60) - x) + eps;
    const ns2 = 0.000012 + 0.09 * eps * eps + 0.88 * s2;
    return [nx, ns2];
  };
  const hist = new Float64Array(nHist);
  let x = Math.log(56);
  let s2 = 0.0004;
  for (let i = 0; i < nHist; i++) { [x, s2] = step(x, s2); hist[i] = Math.exp(x); }
  const paths = [];
  for (let p = 0; p < nPaths; p++) {
    const path = new Float64Array(nSteps);
    let px = x;
    let ps2 = s2;
    for (let k = 0; k < nSteps; k++) { [px, ps2] = step(px, ps2); path[k] = Math.exp(px); }
    paths.push(path);
  }
  const qs = [0.05, 0.25, 0.5, 0.75, 0.95];
  const bands = qs.map(() => new Float64Array(nSteps));
  const col = new Float64Array(nPaths);
  for (let k = 0; k < nSteps; k++) {
    for (let p = 0; p < nPaths; p++) col[p] = paths[p][k];
    const sorted = Float64Array.from(col).sort();
    qs.forEach((q, i) => { bands[i][k] = sorted[Math.min(nPaths - 1, Math.floor(q * nPaths))]; });
  }
  return { hist, paths, bands };
}

function token(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export function HeroFan({ height = 260, seed = 7 }) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    const nHist = 110;
    const nSteps = 90;
    const data = simulate(seed, nHist, nSteps, 160);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let start = 0;
    let progress = reduce ? 1 : 0.18;
    let width = 0;

    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      width = w;
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const c = {
        grid: token('--chart-grid', '#e6ebe9'), axis: token('--chart-axis', '#c0c9c6'), text: token('--chart-text-2', '#5d6866'),
        hist: token('--chart-history', '#3b4644'), b1: token('--seq-1', '#cce3fd'), b2: token('--seq-2', '#9dc8f7'),
        med: token('--seq-5', '#1b64be'), path: token('--seq-4', '#338ced'), font: token('--font-num', 'monospace'),
      };
      const padL = 8;
      const padR = 44;
      const padT = 14;
      const padB = 22;
      let lo = Infinity;
      let hi = -Infinity;
      for (const v of data.hist) { if (v < lo) lo = v; if (v > hi) hi = v; }
      for (let k = 0; k < nSteps; k++) { lo = Math.min(lo, data.bands[0][k] * 0.94); hi = Math.max(hi, data.bands[4][k] * 1.06); }
      const total = nHist + nSteps;
      const X = (i) => padL + (i / (total - 1)) * (w - padL - padR);
      const Y = (v) => padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB);

      // rejilla
      ctx.strokeStyle = c.grid;
      ctx.lineWidth = 1;
      ctx.font = `11px ${c.font}`;
      ctx.fillStyle = c.text;
      ctx.textBaseline = 'middle';
      const ticks = 4;
      for (let i = 0; i <= ticks; i++) {
        const v = lo + ((hi - lo) * i) / ticks;
        const y = Math.round(Y(v)) + 0.5;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
        ctx.fillText(String(Math.round(v)), w - padR + 6, y);
      }

      const upto = Math.max(2, Math.floor(progress * nSteps));
      const x0 = X(nHist - 1);
      const last = data.hist[nHist - 1];
      const band = (loArr, hiArr, color) => {
        ctx.beginPath();
        ctx.moveTo(x0, Y(last));
        for (let k = 0; k < upto; k++) ctx.lineTo(X(nHist + k), Y(hiArr[k]));
        for (let k = upto - 1; k >= 0; k--) ctx.lineTo(X(nHist + k), Y(loArr[k]));
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      };
      band(data.bands[0], data.bands[4], c.b1);
      band(data.bands[1], data.bands[3], c.b2);

      // trayectorias
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.path;
      ctx.globalAlpha = 0.22;
      for (let p = 0; p < 26; p++) {
        ctx.beginPath();
        ctx.moveTo(x0, Y(last));
        const path = data.paths[p];
        for (let k = 0; k < upto; k++) ctx.lineTo(X(nHist + k), Y(path[k]));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // mediana
      ctx.strokeStyle = c.med;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x0, Y(last));
      for (let k = 0; k < upto; k++) ctx.lineTo(X(nHist + k), Y(data.bands[2][k]));
      ctx.stroke();

      // histórico
      ctx.strokeStyle = c.hist;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < nHist; i++) { if (i === 0) ctx.moveTo(X(i), Y(data.hist[i])); else ctx.lineTo(X(i), Y(data.hist[i])); }
      ctx.stroke();

      // hoy
      ctx.strokeStyle = c.axis;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(Math.round(x0) + 0.5, padT); ctx.lineTo(Math.round(x0) + 0.5, h - padB); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = c.text;
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'center';
      ctx.fillText('hoy', x0, h - 6);
      ctx.textAlign = 'left';
      ctx.fillText('histórico', padL + 2, h - 6);
      ctx.textAlign = 'right';
      ctx.fillText('simulación a 90 días', w - padR, h - 6);
      ctx.textAlign = 'left';
    };

    const tick = (ts) => {
      if (!start) start = ts;
      const t = Math.min(1, (ts - start) / 2600);
      progress = 0.18 + 0.82 * (1 - (1 - t) ** 3);
      draw();
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    draw();
    if (!reduce) raf = requestAnimationFrame(tick);

    const ro = new ResizeObserver(() => { if (canvas.clientWidth !== width) draw(); });
    ro.observe(canvas);
    const mo = new MutationObserver(draw);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (mq && mq.addEventListener) mq.addEventListener('change', draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      if (mq && mq.removeEventListener) mq.removeEventListener('change', draw);
    };
  }, [seed]);
  return html`<canvas ref=${ref} class="hero-fan" style=${`width:100%;height:${height}px;display:block`}
    role="img" aria-label="Ejemplo: histórico de un precio y abanico de trayectorias simuladas a 90 días con sus bandas de percentiles" />`;
}
