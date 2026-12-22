// Núcleo de la biblioteca de gráficos: tema (tokens → ECharts), marco común, tabla de
// datos, leyenda, tooltip y utilidades numéricas. Los gráficos concretos viven en los
// módulos hermanos y se exportan desde ../charts.js.
//
// Reglas que aquí se hacen cumplir para todos los gráficos:
//  · un solo eje de valores por gráfico; rejilla de filete continuo y discreta;
//  · el color sale solo de los tokens (css/tokens.css + css/charts.css);
//  · el texto nunca lleva color de serie: siempre tokens de texto;
//  · tooltip construido con nodos DOM y textContent (los nombres vienen de ficheros
//    del usuario); todo valor del tooltip está también en la vista «Ver datos»;
//  · sin animaciones de ECharts: solo un fundido inicial por CSS.

import {
  html, createContext, useContext, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback,
} from '../../../vendor/htm-preact.js';
import { auto, num, int, pct, dateFor, MONTH_ABBR } from '../fmt.js';

export const COMPACT_W = 520;        // por debajo de este ancho de lienzo: disposición de móvil
export const TABLE_MAX_ROWS = 300;

// ───────────────────────────── color ─────────────────────────────

let scratchCtx = null;
function ctx2d() {
  if (!scratchCtx && typeof document !== 'undefined') {
    scratchCtx = document.createElement('canvas').getContext('2d');
  }
  return scratchCtx;
}

/** Cualquier color CSS → [r, g, b] (0–255). */
export function rgbOf(color) {
  const s = String(color || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [...m[1]].map((c) => parseInt(c + c, 16));
  m = /^#([0-9a-f]{6})/i.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const c = ctx2d();
  if (c) {
    c.fillStyle = '#000000';
    c.fillStyle = s;
    const out = String(c.fillStyle);
    if (out !== s) return rgbOf(out);
  }
  return [0, 0, 0];
}

const hex2 = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
export const toHex = ([r, g, b]) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** Color con transparencia. */
export function alpha(color, a) {
  const [r, g, b] = rgbOf(color);
  return `rgba(${r},${g},${b},${a})`;
}

/** Mezcla lineal en sRGB: t = 0 → a, t = 1 → b. */
export function mix(a, b, t) {
  const A = rgbOf(a), B = rgbOf(b);
  return toHex([0, 1, 2].map((i) => A[i] + (B[i] - A[i]) * t));
}

/** Luminancia relativa WCAG (0–1). */
export function luminance(color) {
  const lin = rgbOf(color).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

// Contraste percibido APCA (Lc) de un texto sobre un fondo; negativo = texto claro sobre oscuro.
function apcaLc(text, bg) {
  const Y = (c) => {
    const [r, g, b] = rgbOf(c).map((v) => (v / 255) ** 2.4);
    const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
    return y > 0.022 ? y : y + (0.022 - y) ** 1.414;
  };
  const yt = Y(text), yb = Y(bg);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  if (yb > yt) { const s = (yb ** 0.56 - yt ** 0.57) * 1.14; return s < 0.1 ? 0 : (s - 0.027) * 100; }
  const s = (yb ** 0.65 - yt ** 0.62) * 1.14;
  return s > -0.1 ? 0 : (s + 0.027) * 100;
}

/** Tinta para un rótulo dentro de un relleno: blanco o casi negro, la que mejor se lea (APCA). */
export function inkOn(fill) {
  return Math.abs(apcaLc('#ffffff', fill)) >= Math.abs(apcaLc('#0b0b0b', fill)) ? '#ffffff' : '#0b0b0b';
}

// ───────────────────────────── tema ─────────────────────────────

let paletteCache = null;
let paletteKey = '';
let themeVersion = 0;
let watching = false;
let themeObserver = null;
const themeListeners = new Set();

function readPalette() {
  const cs = getComputedStyle(document.documentElement);
  const vars = {};
  const v = (name, fallback) => {
    const val = (cs.getPropertyValue(name) || '').trim() || fallback;
    vars[name] = val;
    return val;
  };
  const surface = v('--chart-surface', '#ffffff');
  const dark = luminance(surface) < 0.2;
  const series = [];
  for (let i = 1; i <= 8; i++) series.push(v(`--series-${i}`, '#257de0'));
  const seq = [];
  for (let i = 1; i <= 6; i++) seq.push(v(`--seq-${i}`, '#6aabf1'));
  return {
    dark,
    surface,
    text: v('--chart-text', dark ? '#e8eeec' : '#141c1b'),
    text2: v('--chart-text-2', dark ? '#9ba6a4' : '#5d6866'),
    grid: v('--chart-grid', dark ? '#2a3231' : '#e6ebe9'),
    axis: v('--chart-axis', dark ? '#454f4d' : '#c0c9c6'),
    history: v('--chart-history', dark ? '#c5cfcd' : '#3b4644'),
    ref: v('--chart-ref', '#7b8684'),
    muted: v('--chart-muted', dark ? '#566260' : '#b3bdba'),
    series,
    seq,
    div: { neg: v('--div-neg', series[0]), mid: v('--div-mid', dark ? '#383838' : '#efefef'), pos: v('--div-pos', series[7]) },
    tipBg: dark ? v('--surface-3', '#262f2d') : v('--surface-1', '#ffffff'),
    tipBorder: v('--line-strong', dark ? '#3c4745' : '#bfc9c6'),
    fontUi: v('--font-ui', 'system-ui, sans-serif'),
    fontNum: v('--font-num', 'ui-monospace, monospace'),
    fontRead: v('--font-read', 'Georgia, serif'),
    vars,
  };
}

// force = true cuando cambian las fuentes: los valores son los mismos pero hay que volver a pintar.
function bumpTheme(force) {
  let next = null;
  try { next = readPalette(); } catch { /* sin DOM */ }
  const key = next ? JSON.stringify(next) : '';
  if (!force && paletteCache && key === paletteKey) return;
  paletteCache = next ? Object.freeze(next) : null;
  paletteKey = key;
  themeVersion++;
  for (const fn of [...themeListeners]) fn(themeVersion);
}

let bumpTimer = 0;
let bumpForce = false;
function bumpSoon(force) {
  bumpForce = bumpForce || force === true;
  clearTimeout(bumpTimer);
  bumpTimer = setTimeout(() => { const f = bumpForce; bumpForce = false; bumpTheme(f); }, 40);
}

function watchTheme() {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  const root = document.documentElement;
  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => bumpSoon(false));
    themeObserver.observe(root, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
  }
  if (typeof matchMedia === 'function') {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => bumpSoon(false);
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }
  // El lienzo mide el texto con la fuente disponible en ese momento: cuando llegan las
  // fuentes web hay que volver a pintar (solo si son las de los gráficos).
  loadChartFonts().then((loaded) => { if (loaded) bumpSoon(true); });
  const fonts = document.fonts;
  if (fonts && fonts.addEventListener) {
    const family = (s) => String(s || '').split(',')[0].trim().replace(/^["']|["']$/g, '').toLowerCase();
    fonts.addEventListener('loadingdone', (e) => {
      const pal = chartPalette();
      const mine = [family(pal.fontUi), family(pal.fontNum)];
      if (e && e.fontfaces && e.fontfaces.some((f) => mine.includes(family(f.family)))) bumpSoon(true);
    });
  }
}

let fontsPromise = null;
/** Pide las fuentes que usa el lienzo; resuelve a true si hubo que cargar alguna. */
export function loadChartFonts() {
  if (fontsPromise) return fontsPromise;
  const fonts = typeof document !== 'undefined' ? document.fonts : null;
  if (!fonts || !fonts.load) return Promise.resolve(false);
  const pal = chartPalette();
  const first = (stack) => stack.split(',')[0].trim();
  const specs = [`11px ${first(pal.fontUi)}`, `500 11px ${first(pal.fontUi)}`, `600 11px ${first(pal.fontUi)}`, `11px ${first(pal.fontNum)}`, `500 11px ${first(pal.fontNum)}`];
  let missing = false;
  try { missing = specs.some((s) => !fonts.check(s)); } catch { missing = true; }
  fontsPromise = Promise.all(specs.map((s) => fonts.load(s).catch(() => null))).then(() => missing, () => false);
  return fontsPromise;
}

/** Valores actuales de los tokens de gráfico (objeto inmutable hasta que cambie el tema). */
export function chartPalette() {
  if (!paletteCache) {
    const p = readPalette();
    paletteCache = Object.freeze(p);
    paletteKey = JSON.stringify(p);
  }
  return paletteCache;
}

/**
 * Paleta de un tema concreto ('light' | 'dark'), sea cual sea el de la página. Cambia un
 * instante el atributo data-theme de <html> para leer los tokens y lo restaura en el mismo
 * tick (no llega a pintarse); las mutaciones se descartan para no repintar los gráficos.
 */
export function paletteFor(theme) {
  const root = document.documentElement;
  const had = root.hasAttribute('data-theme');
  const prev = root.getAttribute('data-theme');
  const want = theme === 'dark' ? 'dark' : 'light';
  if (prev === want) return chartPalette();
  chartPalette();                       // fija la caché del tema real antes de tocar nada
  let pal;
  try {
    root.setAttribute('data-theme', want);
    pal = Object.freeze(readPalette());
  } finally {
    if (had) root.setAttribute('data-theme', prev); else root.removeAttribute('data-theme');
    if (themeObserver) themeObserver.takeRecords();
  }
  return pal;
}

/**
 * Contexto de render estático (exportación a imagen): { pal, width, height, onReady, onEmpty }.
 * Dentro de él los gráficos usan esa paleta, no escuchan el tema ni el tamaño, y pintan
 * título y leyenda dentro del lienzo.
 */
export const ChartEnv = createContext(null);

/** Hook: devuelve la paleta y vuelve a renderizar cuando cambia el tema (o llegan las fuentes). */
export function useChartTheme() {
  const env = useContext(ChartEnv);
  const [, setV] = useState(themeVersion);
  useEffect(() => {
    if (env) return undefined;
    watchTheme();
    themeListeners.add(setV);
    setV(themeVersion);
    return () => themeListeners.delete(setV);
  }, [env]);
  return env ? env.pal : chartPalette();
}

/** Color categórico de un hueco 1–8. Fuera de rango no se cicla: gris de «otros». */
export function seriesColor(pal, slot) {
  const i = Math.round(slot) - 1;
  return i >= 0 && i < pal.series.length ? pal.series[i] : pal.muted;
}
export const seriesVar = (slot) => (slot >= 1 && slot <= 8 ? `var(--series-${Math.round(slot)})` : 'var(--chart-muted)');

/** Resuelve «var(--token)» con la paleta (para pintar en lienzo lo que en HTML va por CSS). */
export function cssColor(pal, color) {
  const m = /^var\(\s*(--[\w-]+)\s*\)$/.exec(String(color || '').trim());
  if (!m) return color;
  return pal.vars[m[1]] || pal.ref;
}

/** Tema de ECharts derivado de la paleta: lo usan todos los gráficos, también los sueltos. */
export function ecTheme(p) {
  const axisCommon = {
    axisLine: { show: false, lineStyle: { color: p.axis, width: 1 } },
    axisTick: { show: false, lineStyle: { color: p.axis, width: 1 } },
    axisLabel: { color: p.text2, fontFamily: p.fontNum, fontSize: 11, margin: 8, hideOverlap: true },
    splitLine: { show: true, lineStyle: { color: p.grid, width: 1, type: 'solid' } },
    splitArea: { show: false },
    nameTextStyle: { color: p.text2, fontFamily: p.fontUi, fontSize: 11 },
    axisPointer: { label: { show: false }, lineStyle: { color: p.ref, width: 1, type: 'solid' } },
  };
  const xLike = {
    ...axisCommon,
    axisLine: { show: true, lineStyle: { color: p.axis, width: 1 } },
    axisLabel: { ...axisCommon.axisLabel, fontFamily: p.fontUi },
    splitLine: { show: false, lineStyle: { color: p.grid, width: 1, type: 'solid' } },
  };
  return {
    color: p.series.slice(),
    backgroundColor: 'transparent',
    animation: false,
    useUTC: true,
    textStyle: { fontFamily: p.fontUi, fontSize: 12, color: p.text },
    grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
    valueAxis: { ...axisCommon, axisLabel: { ...axisCommon.axisLabel, formatter: (v) => formatTick(v, NaN, NaN) } },
    logAxis: { ...axisCommon, axisLabel: { ...axisCommon.axisLabel, formatter: (v) => formatTick(v, NaN, NaN) } },
    timeAxis: { ...xLike, axisLabel: { ...xLike.axisLabel, showMinLabel: false, showMaxLabel: false, formatter: (v) => timeTick(v) } },
    categoryAxis: xLike,
    line: { symbol: 'none', lineStyle: { width: 2, cap: 'round', join: 'round' }, emphasis: { disabled: true } },
    bar: { barMaxWidth: 24, itemStyle: { borderRadius: [4, 4, 0, 0] } },
    scatter: { symbolSize: 6 },
    tooltip: {
      confine: true,
      backgroundColor: p.tipBg,
      borderColor: p.tipBorder,
      borderWidth: 1,
      padding: [8, 10],
      transitionDuration: 0,
      textStyle: { color: p.text, fontFamily: p.fontUi, fontSize: 12 },
      extraCssText: 'border-radius:3px;box-shadow:var(--shadow-pop);max-width:min(300px,92%);white-space:normal;pointer-events:none;',
      axisPointer: { type: 'line', snap: true, lineStyle: { color: p.ref, width: 1, type: 'solid' }, label: { show: false } },
    },
    dataZoom: { textStyle: { color: p.text2, fontFamily: p.fontUi, fontSize: 11 } },
  };
}

// ───────────────────────────── números y fechas ─────────────────────────────

const pad2 = (n) => String(n).padStart(2, '0');

/** Rótulo de marca de un eje temporal (hora de pared en UTC), según dónde cae la marca. */
export function timeTick(ms) {
  const d = new Date(ms);
  const h = d.getUTCHours(), mi = d.getUTCMinutes();
  if (h || mi) return `${pad2(h)}:${pad2(mi)}`;
  if (d.getUTCDate() !== 1) return `${d.getUTCDate()} ${MONTH_ABBR[d.getUTCMonth()]}`;
  if (d.getUTCMonth() !== 0) return MONTH_ABBR[d.getUTCMonth()];
  return String(d.getUTCFullYear());
}

/**
 * Formateador de marcas de un eje temporal que añade el año a la primera marca de mes
 * cuando la ventana visible no cruza ningún 1 de enero (si no, el año no aparecería).
 */
export function timeTickFormatter(getChart, axisIndex = 0) {
  return (value) => {
    const base = timeTick(value);
    const d = new Date(value);
    if (d.getUTCHours() || d.getUTCMinutes() || d.getUTCDate() !== 1 || d.getUTCMonth() === 0) return base;
    try {
      const [lo, hi] = getChart().getModel().getComponent('xAxis', axisIndex).axis.scale.getExtent();
      const a = new Date(lo), b = new Date(hi);
      if (b.getUTCFullYear() > a.getUTCFullYear()) return base;
      const monthStart = Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), 1);
      const first = lo > monthStart ? Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 1) : monthStart;
      if (value === first) return `${base} ${d.getUTCFullYear()}`;
    } catch { /* primera pasada: aún no hay escala */ }
    return base;
  };
}

/** Decimales necesarios para escribir sin error los múltiplos de `step`. */
export function stepDecimals(step) {
  if (!Number.isFinite(step) || step <= 0) return 2;
  for (let d = 0; d <= 8; d++) {
    const s = step * 10 ** d;
    if (Math.abs(s - Math.round(s)) < 1e-6 * Math.max(1, s)) return d;
  }
  return 8;
}

/**
 * Rótulo de una marca numérica. Un mismo estilo para todo el eje: en claro por debajo de
 * 10.000 y compacto ("20 mil", "1,5 M") cuando el eje alcanza esa cifra.
 */
export function formatTick(v, step, maxAbs) {
  if (!Number.isFinite(v)) return '';
  if (v === 0) return '0';
  const m = Number.isFinite(maxAbs) ? maxAbs : Math.abs(v);
  if (m >= 1e9) return `${num(v / 1e9, Math.min(3, stepDecimals(step / 1e9)))} mil M`;
  if (m >= 1e6) return `${num(v / 1e6, Math.min(3, stepDecimals(step / 1e6)))} M`;
  if (m >= 1e4) return `${num(v / 1e3, Math.min(3, stepDecimals(step / 1e3)))} mil`;
  if (Number.isFinite(step) && step > 0) return num(v, stepDecimals(step));
  return auto(v, 3);
}

/**
 * Formateador de marcas para un eje de valores de ECharts. Lee el paso y el alcance reales
 * del eje (cambian con el zoom) para dar a todas las marcas los mismos decimales.
 */
export function axisTickFormatter(getChart, axisKind = 'yAxis', axisIndex = 0, { percent = false, log = false } = {}) {
  return (value) => {
    if (log) return auto(10 ** value, 3);
    let step = NaN, maxAbs = NaN;
    try {
      const scale = getChart().getModel().getComponent(axisKind, axisIndex).axis.scale;
      const ext = scale.getExtent();
      maxAbs = Math.max(Math.abs(ext[0]), Math.abs(ext[1]));
      if (scale.getInterval) step = scale.getInterval();
    } catch { /* primera pasada: aún no hay escala */ }
    // en ejes de porcentaje la marca lleva solo la cifra: el «%» va en el rótulo del eje
    if (percent) return formatTick(value * 100, step * 100, maxAbs * 100);
    return formatTick(value, step, maxAbs);
  };
}

/**
 * Formateadores de valor para tooltip y tabla. Con `ref` (el mayor valor absoluto de lo
 * dibujado) todos los números llevan los mismos decimales —unas cuatro cifras significativas
 * para el mayor— y así se alinean en columna.
 */
export function valueFormat({ unit = '', percent = false, sig = 5, ref } = {}) {
  const dec = Number.isFinite(ref) && ref > 0 ? Math.max(0, Math.min(7, 3 - Math.floor(Math.log10(ref)))) : null;
  const base = (v, extra) => (percent ? pct(v, 2) : dec !== null ? num(v, Math.min(8, dec + extra)) : auto(v, sig + extra));
  return {
    tip: (v) => (Number.isFinite(v) ? `${base(v, 0)}${unit && !percent ? ` ${unit}` : ''}` : '—'),
    plain: (v) => (Number.isFinite(v) ? base(v, 0) : '—'),
    short: (v) => (Number.isFinite(v) ? (percent ? pct(v, Math.abs(v) >= 0.1 ? 1 : 2) : auto(v, 3)) : '—'),
    table: (v) => (Number.isFinite(v) ? base(v, 1) : '—'),
    unitLabel: percent ? (unit || '%') : unit,
  };
}

/** Escala «redonda» (pasos 1-2-2,5-5) que cubre [lo, hi] con ≈ target divisiones. */
export function niceScale(lo, hi, target = 6) {
  if (!(Number.isFinite(lo) && Number.isFinite(hi))) return { min: 0, max: 1, step: 0.2 };
  if (hi < lo) [lo, hi] = [hi, lo];
  if (hi === lo) { const d = Math.abs(lo) > 0 ? Math.abs(lo) * 0.1 : 1; lo -= d; hi += d; }
  const raw = (hi - lo) / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
  const fix = (v) => Number((Math.round(v / step) * step).toPrecision(12));
  return { min: fix(Math.floor(lo / step + 1e-9) * step), max: fix(Math.ceil(hi / step - 1e-9) * step), step };
}

/** Marcas «redondas» dentro de [lo, hi] (sin ampliar el eje): { values, step }. */
export function tickValues(lo, hi, target = 6) {
  // el paso «redondo» más cercano al ideal (no el siguiente por arriba, que dejaría pocas marcas)
  const raw = (hi - lo) / Math.max(1, target);
  let step = 1;
  if (raw > 0 && Number.isFinite(raw)) {
    const mag = 10 ** Math.floor(Math.log10(raw));
    let best = Infinity;
    for (const m of [1, 2, 2.5, 5, 10]) { const d = Math.abs(Math.log(m * mag / raw)); if (d < best) { best = d; step = m * mag; } }
  }
  const values = [];
  const first = Math.ceil(lo / step - 1e-9);
  for (let k = first; k * step <= hi + step * 1e-9 && values.length < 200; k++) values.push(Number((k * step).toPrecision(12)));
  return { values, step };
}

/** Nº de divisiones de un eje temporal según el ancho disponible. */
export const timeSplits = (width) => Math.max(3, Math.min(8, Math.round(width / 120)));

/** Ancho aproximado de los rótulos del eje de valores (para alinear lo que cuelga del área de trazado). */
export function estimateYLabelWidth(pal, lo, hi, splits = 5, { percent = false } = {}) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return 28;
  const k = percent ? 100 : 1;
  const sc = niceScale(lo * k, hi * k, splits);
  const maxAbs = Math.max(Math.abs(sc.min), Math.abs(sc.max));
  const font = numFont(pal, 11);
  return Math.ceil(Math.max(textWidth(formatTick(sc.min, sc.step, maxAbs), font), textWidth(formatTick(sc.max, sc.step, maxAbs), font)));
}

// ───────────────────────────── utilidades de datos ─────────────────────────────

export const len = (a) => (a && typeof a.length === 'number' ? a.length : 0);

/** [mín, máx, nº de valores finitos]. */
export function extent(arr, lo = 0, hi = len(arr)) {
  let mn = Infinity, mx = -Infinity, n = 0;
  for (let i = lo; i < hi; i++) {
    const v = arr[i];
    if (v === v && v !== Infinity && v !== -Infinity && v !== null) {
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      n++;
    }
  }
  return [mn, mx, n];
}

/** Primer índice con arr[i] >= x (arr creciente). */
export function lowerBound(arr, x, lo = 0, hi = len(arr)) {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Índice del elemento más cercano a x entre los n primeros (arr creciente); −1 si está vacío. */
export function nearestIndex(arr, x, n = len(arr)) {
  if (!n) return -1;
  const i = lowerBound(arr, x, 0, n);
  if (i <= 0) return 0;
  if (i >= n) return n - 1;
  return x - arr[i - 1] <= arr[i] - x ? i - 1 : i;
}

/** Último índice con valor finito, o −1. */
export function lastFinite(arr, hi = len(arr)) {
  for (let i = hi - 1; i >= 0; i--) if (Number.isFinite(arr[i])) return i;
  return -1;
}

/** Hasta `max` índices repartidos por igual, incluyendo primero y último. */
export function spreadIndices(n, max = TABLE_MAX_ROWS) {
  if (n <= max) return Array.from({ length: n }, (_, i) => i);
  const out = new Array(max);
  for (let k = 0; k < max; k++) out[k] = Math.round((k * (n - 1)) / (max - 1));
  return out;
}

export function tableNote(shown, total, what = 'filas') {
  return shown < total ? `Se muestran ${int(shown)} de ${int(total)} ${what}, repartidas por igual.` : '';
}

/** Copia ordenada (ignora no finitos). */
export function sortedFinite(arr) {
  const n = len(arr);
  const out = new Float64Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) { const v = arr[i]; if (Number.isFinite(v)) out[k++] = v; }
  const s = out.subarray(0, k);
  s.sort();
  return s;
}

/** Cuantil con interpolación lineal sobre una muestra ya ordenada. */
export function quantileSorted(s, p) {
  const n = s.length;
  if (!n) return NaN;
  const h = (n - 1) * Math.min(1, Math.max(0, p));
  const i = Math.floor(h);
  return i + 1 < n ? s[i] + (h - i) * (s[i + 1] - s[i]) : s[n - 1];
}

/** Inversa de la normal estándar (Acklam; error relativo < 1,2e−9). */
export function normInv(p) {
  if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const pl = 0.02425;
  let q, r;
  if (p < pl) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  q = p - 0.5;
  r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Ancho en píxeles de un texto con una fuente CSS ("500 11px Familia"). */
export function textWidth(text, font) {
  const c = ctx2d();
  if (!c) return String(text).length * 6.5;
  c.font = font;
  return c.measureText(String(text)).width;
}

export const uiFont = (pal, size = 11, weight = 400) => `${weight} ${size}px ${pal.fontUi}`;
export const numFont = (pal, size = 11, weight = 400) => `${weight} ${size}px ${pal.fontNum}`;

/** Recorta un texto con "…" para que quepa en `maxWidth` píxeles. */
export function fitText(text, font, maxWidth) {
  const s = String(text);
  if (textWidth(s, font) <= maxWidth) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (textWidth(`${s.slice(0, mid)}…`, font) <= maxWidth) lo = mid; else hi = mid - 1;
  }
  return lo > 0 ? `${s.slice(0, lo).trimEnd()}…` : '';
}

/** Parte un texto en líneas que caben en `maxWidth` (por palabras). */
export function wrapText(text, font, maxWidth, maxLines = 3) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (!cur || textWidth(next, font) <= maxWidth) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = fitText(`${kept[maxLines - 1]} ${lines.slice(maxLines).join(' ')}`, font, maxWidth);
    return kept;
  }
  return lines.map((l) => fitText(l, font, maxWidth));
}

// ───────────────────────────── tooltip ─────────────────────────────

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

/**
 * Contenido de tooltip como nodo DOM (nunca innerHTML).
 * rows: [{ name, value, color?, key?: 'line'|'dash'|'dot'|'rect'|'thin', strong? }]
 * El valor va primero en la jerarquía visual (fuerte) y el nombre en secundario.
 */
export function tipEl({ title, rows = [], note } = {}) {
  const root = el('div', 'chart-tip');
  if (title) root.appendChild(el('div', 'chart-tip__title', title));
  for (const r of rows) {
    if (!r) continue;
    const row = el('div', `chart-tip__row${r.strong ? ' is-strong' : ''}`);
    const key = el('span', `chart-key chart-key--${r.color ? (r.key || 'line') : 'none'}`);
    if (r.color) key.style.setProperty('--k', r.color);
    row.appendChild(key);
    row.appendChild(el('span', 'chart-tip__name', r.name));
    row.appendChild(el('span', 'chart-tip__value', r.value));
    root.appendChild(row);
  }
  if (note) root.appendChild(el('div', 'chart-tip__note', note));
  return root;
}

// ───────────────────────────── capa de anotaciones ─────────────────────────────

/** Par de ejes ocultos [0,1]×[0,1]: sobre ellos se pintan las capas personalizadas, a salvo del filtro del zoom. */
export const hiddenAxis = () => ({
  type: 'value', min: 0, max: 1, show: false,
  axisPointer: { show: false, type: 'none', triggerTooltip: false, label: { show: false } },
});

/**
 * Proyección datos → píxeles del sistema cartesiano principal (ejes 0), válida dentro de
 * renderItem. Solo para ejes lineales (valor o tiempo).
 */
export function projector(chart, rect) {
  const finder = { xAxisIndex: 0, yAxisIndex: 0 };
  const tl = chart.convertFromPixel(finder, [rect.x, rect.y]);
  const br = chart.convertFromPixel(finder, [rect.x + rect.width, rect.y + rect.height]);
  const kx = rect.width / (br[0] - tl[0]);
  const ky = rect.height / (br[1] - tl[1]);
  const ok = Number.isFinite(kx) && Number.isFinite(ky);
  return {
    ok,
    rect,
    xMin: Math.min(tl[0], br[0]), xMax: Math.max(tl[0], br[0]),
    yMin: Math.min(tl[1], br[1]), yMax: Math.max(tl[1], br[1]),
    x: (v) => rect.x + (v - tl[0]) * kx,
    y: (v) => rect.y + (v - tl[1]) * ky,
  };
}

/**
 * Serie personalizada que pinta una capa libre. `render({ rect, proj, chart })` devuelve
 * una lista de elementos de zrender. Con `clip` se recorta al área de trazado.
 */
export function overlaySeries(id, getChart, render, { clip = true, z = 4 } = {}) {
  return {
    id, name: id, type: 'custom', coordinateSystem: 'cartesian2d', xAxisIndex: 1, yAxisIndex: 1,
    data: [[0.5, 0.5]], silent: true, clip, z, animation: false,
    tooltip: { show: false },
    renderItem: (params) => {
      const rect = params.coordSys;
      let children = [];
      try {
        const chart = getChart();
        const proj = chart ? projector(chart, rect) : null;
        if (proj && proj.ok) children = render({ rect, proj, chart }) || [];
      } catch (err) {
        console.error('[charts] capa de anotaciones:', err);
      }
      return { type: 'group', children: children.filter(Boolean) };
    },
  };
}

export const textEl = (x, y, text, style) => ({ type: 'text', x, y, silent: true, style: { text, ...style } });

/**
 * Coloca rótulos de líneas verticales en filas escalonadas sobre el área de trazado para
 * que no se pisen entre sí ni los cruce la línea de otro marcador.
 * items: [{ px, text, width }] → devuelve [{ row, side: 'right'|'left', x0, x1 } | null]
 */
export function layoutFlags(items, left, right, maxRows = 4, gap = 8) {
  const order = items.map((_, i) => i).sort((a, b) => items[a].px - items[b].px);
  const placed = new Array(items.length).fill(null);
  const hits = (i, row, x0, x1) => {
    for (let j = 0; j < items.length; j++) {
      const q = placed[j];
      if (!q || j === i) continue;
      if (q.row === row && x0 < q.x1 + gap && x1 > q.x0 - gap) return true;
      // la línea de j baja atravesando las filas inferiores a la suya
      if (q.row < row && items[j].px > x0 - 3 && items[j].px < x1 + 3) return true;
      // la línea de i atravesaría el rótulo de j si j está más abajo
      if (q.row > row && items[i].px > q.x0 - 3 && items[i].px < q.x1 + 3) return true;
    }
    return false;
  };
  for (const i of order) {
    const it = items[i];
    if (!(it.px >= left - 1 && it.px <= right + 1) || !it.text) continue;
    const w = it.width;
    const cand = [];
    if (it.px + 5 + w <= right) cand.push({ side: 'right', x0: it.px + 5, x1: it.px + 5 + w });
    if (it.px - 5 - w >= left) cand.push({ side: 'left', x0: it.px - 5 - w, x1: it.px - 5 });
    if (!cand.length) continue;        // no cabe a ningún lado: el rótulo queda en el tooltip y la tabla
    let done = false;
    for (let row = 0; row < maxRows && !done; row++) {
      for (const c of cand) {
        if (!hits(i, row, c.x0, c.x1)) { placed[i] = { row, ...c }; done = true; break; }
      }
    }
  }
  return placed;
}

/** Nº de filas que ocupa una colocación de layoutFlags. */
export const flagRows = (placed) => placed.reduce((m, p) => (p ? Math.max(m, p.row + 1) : m), 0);

export const FLAG_ROW_H = 16;

/** Estilos de las líneas de referencia verticales por tipo (nunca color de serie ni de estado). */
export function markerStyle(pal, kind) {
  switch (kind) {
    case 'mean': return { stroke: pal.text, lineWidth: 1.5, lineDash: [6, 4] };
    case 'threshold': return { stroke: pal.text2, lineWidth: 1.5, lineDash: [2, 3] };
    default: return { stroke: pal.text2, lineWidth: 1.5, lineDash: [6, 4] };
  }
}

/**
 * Elementos de zrender para marcadores verticales con rótulo escalonado.
 * markers: [{ x (dato), text, kind }] · topBand: píxeles reservados sobre el trazado.
 */
export function flagElements({ pal, proj, rect, markers, topBand }) {
  const font = uiFont(pal, 11, 500);
  const items = markers.map((m) => ({ px: proj.x(m.x), text: m.text, width: m.text ? textWidth(m.text, font) : 0 }));
  const avail = Math.max(1, Math.floor(topBand / FLAG_ROW_H));
  const placed = layoutFlags(items, rect.x, rect.x + rect.width, avail);
  const used = flagRows(placed);
  const out = [];
  markers.forEach((m, i) => {
    const px = items[i].px;
    if (!(px >= rect.x - 0.5 && px <= rect.x + rect.width + 0.5)) return;
    const p = placed[i];
    const rowTop = p ? rect.y - (used - p.row) * FLAG_ROW_H : rect.y;    // fila 0 = la más alta; la última, pegada al trazado
    out.push({
      type: 'line', silent: true,
      shape: { x1: px, y1: p ? rowTop + 2 : rect.y, x2: px, y2: rect.y + rect.height },
      style: { ...markerStyle(pal, m.kind), lineCap: 'butt' },
    });
    if (p) {
      out.push(textEl(p.side === 'right' ? px + 5 : px - 5, rowTop + FLAG_ROW_H / 2, m.text, {
        fill: pal.text, fontSize: 11, fontWeight: 500, fontFamily: pal.fontUi,
        align: p.side === 'right' ? 'left' : 'right', verticalAlign: 'middle',
      }));
    }
  });
  return out;
}

/** Filas a reservar para los rótulos de unos marcadores, estimando el área de trazado. */
export function estimateFlagRows(pal, markers, xOf, width, { left = 48, right = 14, maxRows = 4 } = {}) {
  const withText = markers.filter((m) => m.text);
  if (!withText.length) return 0;
  const font = uiFont(pal, 11, 500);
  const x0 = left, x1 = width - right;
  const items = withText.map((m) => ({ px: x0 + xOf(m.x) * (x1 - x0), text: m.text, width: textWidth(m.text, font) }));
  return Math.min(maxRows, Math.max(1, flagRows(layoutFlags(items, x0, x1, maxRows))));
}

/** Rótulo de la unidad del eje de valores, arriba a la izquierda del lienzo. */
export function unitGraphic(pal, text) {
  if (!text) return [];
  return [{ type: 'text', left: 0, top: 0, silent: true, z: 10, style: { text, fill: pal.text2, fontSize: 11, fontFamily: pal.fontUi } }];
}

/** Título del eje horizontal, centrado bajo el trazado. */
export function xTitle(pal, text) {
  if (!text) return null;
  return { name: text, nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: pal.text2, fontFamily: pal.fontUi, fontSize: 11 } };
}

// ───────────────────────────── render estático (imagen) ─────────────────────────────

const STATIC_PAD = 16;

function keyElements(kind, x, cy, color) {
  const ln = (lineWidth, lineDash) => [{ type: 'line', silent: true, shape: { x1: x, y1: cy, x2: x + 16, y2: cy }, style: { stroke: color, lineWidth, lineDash } }];
  switch (kind) {
    case 'rect': return [{ type: 'rect', silent: true, shape: { x, y: cy - 5, width: 10, height: 10, r: 2 }, style: { fill: color } }];
    case 'dot': return [{ type: 'circle', silent: true, shape: { cx: x + 4, cy, r: 4 }, style: { fill: color } }];
    case 'stem': return [
      { type: 'line', silent: true, shape: { x1: x + 4, y1: cy - 3, x2: x + 4, y2: cy + 6 }, style: { stroke: color, lineWidth: 2 } },
      { type: 'circle', silent: true, shape: { cx: x + 4, cy: cy - 3, r: 3 }, style: { fill: color } }];
    case 'thin': return ln(1);
    case 'dash': return ln(2, [6, 4]);
    case 'ref': return ln(1.5, [5, 3]);
    case 'dots': return ln(1.5, [2, 3]);
    default: return ln(2);
  }
}
const keyWidth = (kind) => (kind === 'rect' ? 10 : kind === 'dot' || kind === 'stem' ? 8 : 16);

/** Título, subtítulo y leyenda como elementos gráficos (lo que en pantalla es HTML). */
function staticHeader(pal, width, { title, subtitle, legend }) {
  const els = [];
  const maxW = width - 2 * STATIC_PAD;
  let y = STATIC_PAD;
  const text = (x, yy, t, style) => els.push({ type: 'text', x, y: yy, silent: true, z: 20, style: { text: t, fontFamily: pal.fontUi, verticalAlign: 'top', ...style } });
  if (title) {
    for (const ln of wrapText(title, uiFont(pal, 15, 600), maxW, 2)) { text(STATIC_PAD, y, ln, { fill: pal.text, fontSize: 15, fontWeight: 600 }); y += 20; }
    y += 2;
  }
  if (subtitle) {
    for (const ln of wrapText(subtitle, uiFont(pal, 12), maxW, 2)) { text(STATIC_PAD, y, ln, { fill: pal.text2, fontSize: 12 }); y += 17; }
    y += 2;
  }
  const items = (legend || []).filter((it) => it && !it.off);
  if (items.length) {
    y += 4;
    const font = uiFont(pal, 12);
    let x = STATIC_PAD;
    for (const it of items) {
      const kw = keyWidth(it.key);
      const label = fitText(it.detail ? `${it.label} ${it.detail}` : it.label, font, maxW - kw - 6);
      const w = kw + 6 + textWidth(label, font);
      if (x > STATIC_PAD && x + w > STATIC_PAD + maxW) { x = STATIC_PAD; y += 20; }
      for (const e of keyElements(it.key || 'line', x, y + 8, cssColor(pal, it.color))) els.push({ ...e, z: 20 });
      text(x + kw + 6, y + 1, label, { fill: pal.text2, fontSize: 12 });
      x += w + 16;
    }
    y += 20;
  }
  return { els, height: y > STATIC_PAD ? y - STATIC_PAD + 8 : 0 };
}

const numOr = (v, d) => (typeof v === 'number' ? v : d);

/** Adapta una opción al render estático: sin interacción, con márgenes y cabecera dentro del lienzo. */
function prepareStatic(option, head) {
  const inset = { left: STATIC_PAD, right: STATIC_PAD, top: STATIC_PAD + head.height, bottom: STATIC_PAD };
  if (!option.grid) option.grid = {};
  for (const g of [].concat(option.grid)) {
    g.left = numOr(g.left, 4) + inset.left;
    g.right = numOr(g.right, 12) + inset.right;
    g.top = numOr(g.top, 12) + inset.top;
    g.bottom = numOr(g.bottom, 4) + inset.bottom;
  }
  const graphic = [].concat(option.graphic || []).map((g) => {
    const out = { ...g };
    for (const side of ['left', 'right', 'top', 'bottom']) if (typeof out[side] === 'number') out[side] += inset[side];
    return out;
  });
  option.graphic = graphic.concat(head.els);
  delete option.dataZoom;
  option.tooltip = { show: false };
  option.animation = false;
  for (const s of [].concat(option.series || [])) { if (s) { s.progressive = 0; s.animation = false; } }
  return option;
}

// ───────────────────────────── componentes ─────────────────────────────

const STABLE_MAX = 5000;
function sameShallow(a, b, depth) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b);
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    // arrays tipados: por contenido si son cortos (unos tiempos recalculados en cada render); si no, por identidad
    if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b) || a.constructor !== b.constructor || a.length !== b.length || a.length > STABLE_MAX) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
    return true;
  }
  if (depth <= 0 || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length || a.length > STABLE_MAX) return false;
    for (let i = 0; i < a.length; i++) if (!sameShallow(a[i], b[i], depth - 1)) return false;
    return true;
  }
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!sameShallow(a[k], b[k], depth - 1)) return false;
  return true;
}

/**
 * Devuelve la referencia anterior mientras el contenido sea el mismo (objetos y listas de
 * hasta 5.000 elementos se comparan por dentro; los arrays más largos, por identidad). Así
 * un literal escrito en el JSX —series=${[{ name, t, y }]}— no reconstruye el gráfico en
 * cada render. Las series largas conviene memoizarlas (useMemo) en quien las calcula.
 */
export function useStable(value, depth = 3) {
  const ref = useRef(value);
  if (ref.current !== value && !sameShallow(ref.current, value, depth)) ref.current = value;
  return ref.current;
}

let idSeq = 0;
function useId(prefix) {
  const ref = useRef(null);
  if (!ref.current) ref.current = `${prefix}-${++idSeq}`;
  return ref.current;
}

/**
 * Leyenda HTML. items: [{ label, detail?, color, key?, off?, onToggle? }]
 * key: 'line' | 'dash' | 'dots' | 'thin' | 'ref' | 'dot' | 'rect' | 'stem' (imita la marca del gráfico).
 * `detail` es una aclaración que se omite en pantallas estrechas.
 */
export function Legend({ items }) {
  const list = (items || []).filter(Boolean);
  if (!list.length) return null;
  return html`<ul class="chart-legend">
    ${list.map((it) => {
      const key = html`<span class=${`chart-key chart-key--${it.key || 'line'}`} style=${`--k:${it.color}`} aria-hidden="true"></span>`;
      const text = html`<span>${it.label}${it.detail ? html`<span class="chart-legend__detail">${' '}${it.detail}</span>` : null}</span>`;
      return html`<li key=${it.label}>
        ${it.onToggle
          ? html`<button type="button" class=${`chart-legend__item is-toggle${it.off ? ' is-off' : ''}`} aria-pressed=${it.off ? 'false' : 'true'}
              title=${it.off ? 'Mostrar serie' : 'Ocultar serie'} onClick=${it.onToggle}>${key}${text}</button>`
          : html`<span class="chart-legend__item">${key}${text}</span>`}
      </li>`;
    })}
  </ul>`;
}

/** Tabla accesible con los números del gráfico. table: { columns: [{ label, num? }], rows: any[][], note? } */
export function DataTable({ table, label }) {
  const t = table || { columns: [], rows: [] };
  if (!t.rows || !t.rows.length) return html`<div class="chart-empty" style="height:120px">Sin datos</div>`;
  return html`<div class="chart-table-wrap" tabindex="0" role="region" aria-label=${label || 'Datos del gráfico'}>
    <table class="chart-table">
      <thead><tr>${t.columns.map((c) => html`<th scope="col" class=${c.num ? 'num' : ''}>${c.label}</th>`)}</tr></thead>
      <tbody>
        ${t.rows.map((r) => html`<tr>${r.map((cell, j) => (j === 0 && !t.columns[0].num
          ? html`<th scope="row">${cell}</th>`
          : html`<td class=${t.columns[j] && t.columns[j].num ? 'num' : ''}>${cell}</td>`))}</tr>`)}
      </tbody>
    </table>
  </div>
  ${t.note ? html`<p class="chart-note">${t.note}</p>` : null}`;
}

export function EmptyState({ height = 200, text = 'Sin datos' }) {
  return html`<div class="chart-empty" style=${`height:${height}px`} role="status">${text || 'Sin datos'}</div>`;
}

/**
 * Marco común: título, subtítulo, herramientas, leyenda, cuerpo, nota y pie «cómo leerlo».
 * `table` (objeto o función perezosa) activa el conmutador «Ver datos».
 */
export function ChartFrame({ title, subtitle, caption, ariaLabel, legend, tools, table, note, children, class: cls }) {
  const [showTable, setShowTable] = useState(false);
  const id = useId('chart');
  const data = useMemo(() => (showTable && table ? (typeof table === 'function' ? table() : table) : null), [showTable, table]);
  const toolList = [].concat(tools || []).filter(Boolean);
  return html`<figure class=${`chart-frame${cls ? ` ${cls}` : ''}`} aria-label=${ariaLabel || title || 'Gráfico'}>
    ${(title || subtitle || table || toolList.length) ? html`<div class="chart-head">
      <div class="chart-titles">
        ${title ? html`<div class="chart-title" id=${`${id}-t`}>${title}</div>` : null}
        ${subtitle ? html`<div class="chart-sub">${subtitle}</div>` : null}
      </div>
      <div class="chart-tools">
        ${showTable ? null : toolList}
        ${table ? html`<button type="button" class="chart-btn" aria-pressed=${showTable ? 'true' : 'false'}
          onClick=${() => setShowTable((v) => !v)}>${showTable ? 'Ver gráfico' : 'Ver datos'}</button>` : null}
      </div>
    </div>` : null}
    ${showTable ? null : html`<${Legend} items=${legend} />`}
    <div class="chart-body">
      ${showTable ? html`<${DataTable} table=${data} label=${`Datos: ${title || ariaLabel || 'gráfico'}`} />` : children}
    </div>
    ${note && !showTable ? html`<p class="chart-note">${note}</p>` : null}
    ${caption ? html`<figcaption class="chart-caption">${caption}</figcaption>` : null}
  </figure>`;
}

export function gridRect(chart) {
  try {
    const r = chart.getModel().getComponent('grid', 0).coordinateSystem.getRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  } catch {
    return { x: 0, y: 0, width: chart.getWidth(), height: chart.getHeight() };
  }
}

/** Lienzo de ECharts: tamaño, tema, zoom persistente, teclado y limpieza. Uso interno. */
function Plot({ build, height, ariaLabel, responsive, events, zoomKey, onZoom, keyNav, pan, minWidth, chartRef, header, refreshKey }) {
  const env = useContext(ChartEnv);
  const pal = useChartTheme();
  const elRef = useRef(null);
  const inst = useRef(null);
  const zoomRef = useRef(null);
  const liveRef = useRef(null);
  const cursor = useRef(null);
  const latest = useRef({});
  latest.current = { events, onZoom, zoomKey, keyNav };
  const [size, setSize] = useState(env ? { w: env.width, h: env.height } : null);

  useLayoutEffect(() => {
    const node = elRef.current;
    if (!node || env) return undefined;
    const apply = (w, h) => setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
    const r = node.getBoundingClientRect();
    apply(Math.floor(r.width), Math.floor(r.height));
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const c = entries[entries.length - 1].contentRect;
      apply(Math.floor(c.width), Math.floor(c.height));
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  const w = size ? size.w : 0;
  const h = size ? size.h : 0;
  const compact = w > 0 && w < COMPACT_W;
  // La opción se reconstruye cuando cambia el ancho: al píxel si el gráfico lo pide
  // (responsive="width"), o por tramos de 48 px para no rehacerla en cada paso de un redimensionado.
  const layoutKey = responsive === 'width' ? w : `${compact ? 'c' : 'w'}${Math.round(w / 48)}`;

  useEffect(() => {
    const node = elRef.current;
    const ec = globalThis.echarts;
    if (!node || !ec || w < 24 || h < 24) return undefined;
    let chart = inst.current;
    if (chart && chart.__pal !== pal) { chart.dispose(); chart = inst.current = null; }
    if (!chart) {
      chart = ec.init(node, ecTheme(pal), env ? { renderer: 'canvas', width: w, height: h, devicePixelRatio: 1 } : { renderer: 'canvas', width: w, height: h });
      chart.__pal = pal;
      inst.current = chart;
      if (chartRef) chartRef.current = chart;
      if (!env) {
        chart.on('datazoom', (e) => {
          const b = e.batch && e.batch.length ? e.batch[0] : e;
          if (!Number.isFinite(b.start) || !Number.isFinite(b.end)) return;
          zoomRef.current = { key: latest.current.zoomKey, start: b.start, end: b.end };
          if (latest.current.onZoom) latest.current.onZoom(b.start > 0.01 || b.end < 99.99);
        });
        chart.getZr().on('dblclick', () => {
          if (zoomRef.current) chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
        });
        for (const name of Object.keys(latest.current.events || {})) {
          const fire = (e) => { const fn = (latest.current.events || {})[name]; if (fn) fn(e, chart); };
          if (name.startsWith('zr:')) chart.getZr().on(name.slice(3), fire); else chart.on(name, fire);
        }
      }
    } else if (chart.getWidth() !== w || chart.getHeight() !== h) {
      chart.resize({ width: w, height: h });
    }
    let option;
    // En estático la cabecera (título y leyenda) y los márgenes van dentro del lienzo:
    // `inner` es lo que queda para el gráfico.
    const head = env ? staticHeader(pal, w, header || {}) : null;
    const inner = head ? { width: w - 2 * STATIC_PAD, height: h - 2 * STATIC_PAD - head.height } : { width: w, height: h };
    try {
      option = build({ pal, compact, width: w, height: h, inner, chart: () => inst.current, static: !!env });
    } catch (err) {
      console.error('[charts] no se pudo construir el gráfico:', err);
      if (env && env.onError) env.onError(err);
      return undefined;
    }
    if (!option) { if (env && env.onEmpty) env.onEmpty(); return undefined; }
    if (env) {
      prepareStatic(option, head);
      let done = false;
      const fire = () => { if (!done) { done = true; if (env.onReady) env.onReady(chart); } };
      chart.on('finished', fire);
      chart.setOption(option, { notMerge: true });
      const timer = setTimeout(fire, 400);     // con la pestaña oculta no hay fotogramas: no esperar al evento
      return () => clearTimeout(timer);
    }
    const z = zoomRef.current;
    if (option.dataZoom) {
      if (z && z.key === zoomKey) {
        for (const dz of [].concat(option.dataZoom)) { dz.start = z.start; dz.end = z.end; }
      } else if (z) {
        zoomRef.current = null;
        if (latest.current.onZoom) latest.current.onZoom(false);
      }
    }
    chart.setOption(option, { notMerge: true });
    return undefined;
  }, [pal, build, layoutKey, h, w > 23]);

  useEffect(() => {
    const chart = inst.current;
    if (chart && w >= 24 && h >= 24 && (chart.getWidth() !== w || chart.getHeight() !== h)) chart.resize({ width: w, height: h });
  }, [w, h]);

  // Repintado ligero: mismas series y mismo zoom, y el tooltip abierto se conserva. Lo usan las
  // capas que leen un valor vivo (p. ej. el paso seleccionado del abanico).
  const lastRefresh = useRef(refreshKey);
  useEffect(() => {
    if (lastRefresh.current === refreshKey) return;
    lastRefresh.current = refreshKey;
    if (inst.current && !env) inst.current.setOption({}, { lazyUpdate: false });
  }, [refreshKey]);

  useEffect(() => () => {
    if (inst.current) { inst.current.dispose(); inst.current = null; }
    if (chartRef) chartRef.current = null;
  }, []);

  // Teclado: flechas para recorrer los valores (mismo contenido que al pasar el puntero).
  const onKeyDown = useCallback((e) => {
    const chart = inst.current;
    const nav = latest.current.keyNav;
    if (!chart || !nav) return;
    const k = e.key;
    if (k === 'Escape') { chart.dispatchAction({ type: 'hideTip' }); cursor.current = null; return; }
    if ((k === 'Enter' || k === ' ') && nav.onEnter) {
      if (cursor.current !== null) { nav.onEnter(cursor.current, chart); e.preventDefault(); }
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(k)) return;
    const dir = k === 'ArrowLeft' || k === 'ArrowUp' ? -1 : 1;
    if (nav.items) {
      const n = nav.items;
      let i = cursor.current === null ? (dir > 0 ? 0 : n - 1) : cursor.current + dir * (e.shiftKey ? 5 : 1);
      if (k === 'Home') i = 0;
      if (k === 'End') i = n - 1;
      i = Math.max(0, Math.min(n - 1, i));
      cursor.current = i;
      if (nav.show) nav.show(i, chart);
      else chart.dispatchAction({ type: 'showTip', seriesIndex: nav.seriesIndex || 0, dataIndex: i });
    } else {
      if (k === 'ArrowUp' || k === 'ArrowDown') return;
      const r = gridRect(chart);
      const stepPx = e.shiftKey ? 40 : 8;
      let x = cursor.current === null ? (dir > 0 ? r.x : r.x + r.width) : cursor.current + dir * stepPx;
      if (k === 'Home') x = r.x;
      if (k === 'End') x = r.x + r.width;
      x = Math.max(r.x, Math.min(r.x + r.width, x));
      cursor.current = x;
      chart.dispatchAction({ type: 'showTip', x, y: r.y + r.height * (nav.yFrac ?? 0.5) });
    }
    e.preventDefault();
    const tip = elRef.current && elRef.current.querySelector('.chart-tip');
    if (tip && liveRef.current) {
      liveRef.current.textContent = [...tip.children].map((c) => [...c.childNodes].map((n) => n.textContent).filter(Boolean).join(' ')).join('. ');
    }
  }, []);

  if (env) {
    return html`<div ref=${elRef} class="chart-plot chart-plot--static" style=${`width:${env.width}px;height:${env.height}px`}></div>`;
  }
  const style = `height:${height}px;${minWidth ? `min-width:${minWidth}px;` : ''}`;
  const plot = html`<div ref=${elRef} class=${`chart-plot${pan ? ' chart-plot--pan' : ''}`} style=${style}
    role="img" aria-roledescription="gráfico" aria-label=${ariaLabel} tabindex=${keyNav ? 0 : undefined}
    onKeyDown=${keyNav ? onKeyDown : undefined}
    onBlur=${() => { cursor.current = null; if (inst.current) inst.current.dispatchAction({ type: 'hideTip' }); }}></div>
    <div class="chart-sr" aria-live="polite" ref=${liveRef}></div>`;
  return minWidth ? html`<div class="chart-scroll">${plot}</div>` : plot;
}

/**
 * Gráfico de ECharts dentro del marco común. Sirve para gráficos sueltos:
 *   <EChart title="…" option=${(ctx) => ({ xAxis: …, series: … })} table=${…} />
 * `option` puede ser un objeto o una función de ctx = { pal, compact, width, height, inner, chart(), static }
 * (`inner` es el espacio útil: en pantalla, todo el lienzo; al exportar, sin márgenes ni cabecera).
 * El tema (ejes, rejilla, tipografía, tooltip, paleta categórica) ya viene aplicado.
 * `height` admite un número o una función del ancho disponible.
 * `refreshKey`: al cambiar, repinta sin reconstruir la opción (para capas que leen un valor vivo).
 * Memoiza `option` (useMemo): cada identidad nueva reconstruye el gráfico entero.
 */
export function EChart(props) {
  const {
    option, height, compactHeight, title, subtitle, caption, ariaLabel, legend, tools, table, note,
    events, responsive = 'compact', zoomKey = 'z', keyNav = { yFrac: 0.5 }, pan = false, minWidth, empty = false, emptyText,
    onChart, refreshKey, class: cls,
  } = props;
  const env = useContext(ChartEnv);
  const chartRef = useRef(null);
  const [zoomed, setZoomed] = useState(false);
  const [frameW, setFrameW] = useState(() => (env ? env.width : typeof window !== 'undefined' ? Math.min(window.innerWidth, 1200) : 800));
  const frameRef = useRef(null);
  useLayoutEffect(() => {
    const node = frameRef.current;
    if (!node || env) return undefined;
    const check = () => { const wd = Math.floor(node.getBoundingClientRect().width); if (wd > 0) setFrameW(wd); };
    check();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(check);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);
  const build = useMemo(() => (typeof option === 'function' ? option : () => option), [option]);
  useEffect(() => { if (onChart) onChart(chartRef); }, []);
  useEffect(() => { if (env && empty && env.onEmpty) env.onEmpty(); }, [env, empty]);

  if (env) {
    if (empty) return null;
    return html`<${Plot} build=${build} height=${env.height} header=${{ title, subtitle, legend }} chartRef=${chartRef} responsive=${responsive} />`;
  }

  const narrow = frameW < COMPACT_W;
  const hNum = typeof height === 'function' ? height(frameW) : height;
  const hgt = Math.round(typeof height === 'function' ? (hNum || 300) : narrow ? (compactHeight || Math.min(hNum || 300, 280)) : (hNum || 320));
  const allTools = [
    zoomed ? html`<button type="button" class="chart-btn" onClick=${() => chartRef.current && chartRef.current.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })}>Ver todo</button>` : null,
  ].concat(tools || []);
  const label = `${ariaLabel || [title, subtitle].filter(Boolean).join('. ') || 'Gráfico'}. Los valores están también en «Ver datos».`;
  const scrollNote = minWidth && frameW < minWidth ? 'Desliza en horizontal para verlo entero.' : '';
  const fullNote = [note, scrollNote].filter(Boolean).join(' ');
  return html`<${ChartFrame} title=${title} subtitle=${subtitle} caption=${caption} ariaLabel=${ariaLabel || title} legend=${empty ? null : legend}
      tools=${empty ? null : allTools} table=${empty ? null : table} note=${empty ? null : fullNote} class=${cls}>
    <div ref=${frameRef} class="chart-measure">
      ${empty
        ? html`<${EmptyState} height=${Math.min(hgt, 160)} text=${emptyText} />`
        : html`<${Plot} build=${build} height=${hgt} ariaLabel=${label} responsive=${responsive} events=${events}
            zoomKey=${zoomKey} onZoom=${setZoomed} keyNav=${keyNav} pan=${pan} minWidth=${minWidth} chartRef=${chartRef} refreshKey=${refreshKey} />`}
    </div>
  <//>`;
}

/**
 * Zoom horizontal estándar: interior (arrastrar / pellizcar / Ctrl+rueda) y deslizador fino en
 * escritorio. `left` y `right` alinean el deslizador con el área de trazado.
 */
export function zoomX(pal, compact, { slider = true, left = 44, right = 16 } = {}) {
  const inside = {
    type: 'inside', xAxisIndex: [0], filterMode: 'filter', zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false,
    moveOnMouseMove: true, preventDefaultMouseMove: false, minSpan: 0.02,
  };
  if (compact || !slider) return [inside];
  return [inside, {
    type: 'slider', xAxisIndex: [0], filterMode: 'filter', height: 6, bottom: 9, left, right,
    showDataShadow: false, showDetail: false, brushSelect: false,
    borderColor: 'transparent', borderRadius: 3, backgroundColor: pal.grid, fillerColor: alpha(pal.text2, 0.3),
    handleIcon: 'path://M-6,0a6,6 0 1,0 12,0a6,6 0 1,0 -12,0', handleSize: 12,
    handleStyle: { color: pal.surface, borderColor: pal.text2, borderWidth: 1.5 },
    moveHandleSize: 0, emphasis: { handleStyle: { borderColor: pal.text, borderWidth: 1.5 } },
    dataBackground: { lineStyle: { opacity: 0 }, areaStyle: { opacity: 0 } },
    selectedDataBackground: { lineStyle: { opacity: 0 }, areaStyle: { opacity: 0 } },
  }];
}
export const ZOOM_SLIDER_SPACE = 28;

export { html, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useContext, auto, num, int, pct, dateFor };
