// Piezas comunes de la pantalla Datos: etiquetas, frecuencias, fechas de formulario y símbolos.

import { FREQS, FREQ_ORDER } from '../../../engine/core/time.js';
import { isValidSymbol, symbolFromName, uniqueSymbol } from '../../store.js';
import { date, dateFor } from '../../fmt.js';

export const CATEGORY_OPTIONS = [
  { value: 'spot', label: 'Spot' },
  { value: 'future', label: 'Futuro' },
  { value: 'spread', label: 'Diferencial' },
  { value: 'rate', label: 'Tipo' },
  { value: 'volume', label: 'Volumen' },
  { value: 'index', label: 'Índice' },
  { value: 'other', label: 'Otra' },
];
export const CATEGORY_LABEL = Object.fromEntries(CATEGORY_OPTIONS.map((c) => [c.value, c.label]));
export const CATEGORY_HINT = 'Spot: precio de entrega inmediata. Futuro: precio hoy de una entrega posterior. Diferencial: resta de dos precios. Tipo: interés o cambio. Volumen: energía, demanda, caudal. El consejero la tiene en cuenta al proponer el modelo.';

export const KIND_LABEL = { historical: 'con histórico', parametric: 'por parámetros', deterministic: 'determinista' };

export const AGG_OPTIONS = [
  { value: 'mean', label: 'Media' },
  { value: 'last', label: 'Último' },
  { value: 'sum', label: 'Suma' },
];
export const AGG_TEXT = { mean: 'la media', last: 'el último valor', sum: 'la suma' };
export const AGG_HELP = '**Media**: precios, tipos e índices (el precio medio del día). **Último**: cotizaciones de cierre y niveles, como unas existencias. **Suma**: volúmenes y energías, que se acumulan.';

const RANK = Object.fromEntries(FREQ_ORDER.map((f, i) => [f, i]));

/** "Diaria (días laborables)"; "Sin reconocer" si no hay frecuencia. */
export function freqName(freq) {
  return FREQS[freq]?.label ?? 'Sin reconocer';
}

/** La misma etiqueta en minúsculas, para ir dentro de una frase. */
export function freqLow(freq) {
  return freqName(freq).toLowerCase();
}

/** ¿Es `a` más fina que `b`? (cuartohoraria < horaria < diaria < laborables < semanal…) */
export function isFiner(a, b) {
  return a in RANK && b in RANK && RANK[a] < RANK[b];
}

/** Frecuencias a las que se puede agregar una serie de frecuencia `freq`. */
export function coarserThan(freq) {
  if (!(freq in RANK)) return FREQ_ORDER.slice();
  return FREQ_ORDER.filter((f) => RANK[f] > RANK[freq]);
}

/** La más gruesa de una lista de frecuencias (a la que se pueden llevar todas). */
export function coarsest(freqs) {
  let best = null;
  for (const f of freqs) if (f in RANK && (best === null || RANK[f] > RANK[best])) best = f;
  return best;
}

/** Agregación razonable por defecto según la naturaleza de la variable. */
export function defaultAgg(category) {
  return category === 'volume' ? 'sum' : 'mean';
}

/** "28 dic 2023 – 23 dic 2026" (meses o años si la frecuencia es gruesa). */
export function periodText(t0, t1, freq) {
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return '—';
  const f = freq === 'M' || freq === 'Q' || freq === 'Y' ? freq : 'D';
  return `${dateFor(t0, f)} – ${dateFor(t1, f)}`;
}

/** Cuánto tiempo cubre un periodo, en llano: "3 años", "14 meses", "60 días". */
export function spanText(t0, t1) {
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return '';
  const days = (t1 - t0) / 86_400_000;
  if (days >= 730) return `${String(Math.round(days / 36.525) / 10).replace('.', ',')} años`;
  if (days >= 60) return `${Math.round(days / 30.44)} meses`;
  if (days >= 2) return `${Math.round(days)} días`;
  return `${Math.max(1, Math.round(days * 24))} horas`;
}

export function toDateInput(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

export function fromDateInput(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text || '');
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** Cede el hilo para que el navegador pinte (indicador de progreso) antes de un cálculo largo. */
export function nextPaint() {
  return new Promise((resolve) => {
    let done = false;
    const go = () => { if (!done) { done = true; resolve(); } };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 60);
  });
}

export const SYMBOL_RULE = 'Letras, números y guion bajo, sin empezar por número. «fecha», «paso» y «trayectoria» están reservados.';

/** Motivo por el que un símbolo no vale, o null. `taken`: símbolos ya usados, en minúsculas. */
export function symbolProblem(symbol, taken) {
  const s = String(symbol || '');
  if (!s) return 'Falta el símbolo: será el nombre de la columna en las salidas.';
  if (!isValidSymbol(s)) return SYMBOL_RULE;
  if (taken && taken.has(s.toLowerCase())) return 'Ya hay otra variable con este símbolo.';
  return null;
}

/** Símbolo válido que no choca con el proyecto ni con los de `taken` (minúsculas). */
export function freeSymbol(base, taken, exceptId = null) {
  const root = symbolFromName(base);
  for (let i = 1; i < 500; i++) {
    const cand = uniqueSymbol(i === 1 ? root : `${root}_${i}`, undefined, exceptId);
    if (!taken || !taken.has(cand.toLowerCase())) return cand;
  }
  return uniqueSymbol(`${root}_${Date.now().toString(36)}`, undefined, exceptId);
}

const CATEGORY_RULES = [
  ['spread', /\b(spread|diferencial|spark|dark|basis)\b/],
  ['future', /\b(futuros?|forward|cal ?[+-]? ?\d+|q ?\+ ?\d|m ?\+ ?\d|y ?\+ ?\d|ttf|eua|brent|api2|omip|eex|settle|settlement)\b/],
  ['spot', /\b(spot|day ahead|dayahead|pool|omie|pvpc)\b/],
  ['rate', /\b(euribor|tipo de interes|tipo de cambio|eurusd|yield)\b/],
  ['volume', /\b(volumen|volume|demanda|produccion|generacion|consumo|caudal|load)\b/],
  ['index', /\b(indice|index|ipc|cpi|pmi)\b/],
];

/** Naturaleza probable de una serie por su nombre y su unidad (prudente: ante la duda, «otra»). */
export function guessCategory(name, unit, fileName = '') {
  const norm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[_.-]+/g, ' ');
  const own = norm(name);
  const priced = /[€$£]/.test(String(unit || '')) || /\b(precio|price)\b/.test(own);
  for (const [cat, re] of CATEGORY_RULES) if (re.test(own) && !(cat === 'volume' && priced)) return cat;
  const u = String(unit || '');
  if (/^(?:[kMGT]?Wh|[kMG]W|m³|hm³|Nm³)$/.test(u)) return 'volume';
  const file = norm(fileName);
  for (const [cat, re] of CATEGORY_RULES) if ((cat === 'spot' || cat === 'future') && re.test(file)) return cat;
  return 'other';
}

/** Fecha corta de un instante (sin hora). */
export function day(ms) {
  return date(ms);
}
