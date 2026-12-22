// Frecuencias y calendario.
// Convenio: los tiempos son epoch ms en "hora de pared codificada como UTC".
// Es decir, "2024-03-31 02:00" se guarda como Date.UTC(2024, 2, 31, 2) y siempre se
// leen con getUTC*. Así ni el huso ni el cambio de hora alteran los patrones horarios.

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Catálogo de frecuencias. `ppy` = periodos por año (para anualizar). */
export const FREQS = {
  QH: { code: 'QH', label: 'Cuartohoraria', unit: 'cuarto de hora', units: 'cuartos de hora', ppy: 35040, ms: 15 * MIN },
  H: { code: 'H', label: 'Horaria', unit: 'hora', units: 'horas', ppy: 8760, ms: HOUR },
  D: { code: 'D', label: 'Diaria (todos los días)', unit: 'día', units: 'días', ppy: 365, ms: DAY },
  B: { code: 'B', label: 'Diaria (días laborables)', unit: 'sesión', units: 'sesiones', ppy: 252, ms: DAY },
  W: { code: 'W', label: 'Semanal', unit: 'semana', units: 'semanas', ppy: 52, ms: 7 * DAY },
  M: { code: 'M', label: 'Mensual', unit: 'mes', units: 'meses', ppy: 12, ms: 30.4375 * DAY },
  Q: { code: 'Q', label: 'Trimestral', unit: 'trimestre', units: 'trimestres', ppy: 4, ms: 91.3125 * DAY },
  Y: { code: 'Y', label: 'Anual', unit: 'año', units: 'años', ppy: 1, ms: 365.25 * DAY },
};

export const FREQ_ORDER = ['QH', 'H', 'D', 'B', 'W', 'M', 'Q', 'Y'];

/** Periodos por año de una frecuencia (1 si es desconocida). */
export function periodsPerYear(freq) {
  return FREQS[freq]?.ppy ?? 1;
}

/** Fracción de año que dura un paso. */
export function stepYears(freq) {
  return 1 / periodsPerYear(freq);
}

/** "90 días", "1 hora"… */
export function stepsLabel(n, freq) {
  const f = FREQS[freq];
  if (!f) return `${n} pasos`;
  return `${n} ${n === 1 ? f.unit : f.units}`;
}

/** Día de la semana con lunes = 0 … domingo = 6. */
export function dowMon0(ms) {
  return (new Date(ms).getUTCDay() + 6) % 7;
}

function addMonths(ms, k) {
  const d = new Date(ms);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1,
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.getTime();
}

/** Siguiente instante de la rejilla de una frecuencia. */
export function nextTime(ms, freq) {
  switch (freq) {
    case 'QH': return ms + 15 * MIN;
    case 'H': return ms + HOUR;
    case 'D': return ms + DAY;
    case 'B': {
      let t = ms + DAY;
      while (dowMon0(t) > 4) t += DAY;
      return t;
    }
    case 'W': return ms + 7 * DAY;
    case 'M': return addMonths(ms, 1);
    case 'Q': return addMonths(ms, 3);
    case 'Y': return addMonths(ms, 12);
    default: return ms + DAY;
  }
}

/** Los `n` instantes siguientes a `lastT` (sin incluirlo). */
export function nextTimes(lastT, freq, n) {
  const out = new Float64Array(n);
  let t = lastT;
  for (let i = 0; i < n; i++) {
    t = nextTime(t, freq);
    out[i] = t;
  }
  return out;
}

/**
 * Detecta la frecuencia de una serie de tiempos ordenados.
 * @returns {{ freq: string|null, medianStepMs: number, regular: boolean, gaps: number, weekend: boolean }}
 *   gaps = nº de huecos (pasos mayores que el esperado); weekend = hay datos en sábado/domingo.
 */
export function detectFreq(t) {
  const n = t.length;
  if (n < 3) return { freq: null, medianStepMs: NaN, regular: false, gaps: 0, weekend: false };
  const steps = new Float64Array(n - 1);
  let weekend = false;
  for (let i = 1; i < n; i++) steps[i - 1] = t[i] - t[i - 1];
  for (let i = 0; i < n; i++) if (dowMon0(t[i]) > 4) { weekend = true; break; }
  const sorted = Float64Array.from(steps).sort();
  const med = sorted[Math.floor(sorted.length / 2)];
  let freq = null;
  if (near(med, 15 * MIN, 0.05)) freq = 'QH';
  else if (near(med, HOUR, 0.05)) freq = 'H';
  else if (near(med, DAY, 0.05)) freq = weekend ? 'D' : 'B';
  else if (near(med, 7 * DAY, 0.1)) freq = 'W';
  else if (med >= 27 * DAY && med <= 32 * DAY) freq = 'M';
  else if (med >= 88 * DAY && med <= 93 * DAY) freq = 'Q';
  else if (med >= 360 * DAY && med <= 367 * DAY) freq = 'Y';
  let gaps = 0;
  if (freq) {
    for (let i = 1; i < n; i++) {
      const expected = nextTime(t[i - 1], freq);
      if (t[i] > expected + 1000) gaps++;
    }
  }
  return { freq, medianStepMs: med, regular: freq !== null && gaps === 0, gaps, weekend };
}

function near(x, target, tol) {
  return Math.abs(x - target) <= tol * target;
}

/**
 * Rasgos de calendario de cada instante (para estacionalidad y fórmulas).
 * hour 0–23 · qh 0–95 (cuarto de hora del día) · dow 0–6 (lunes = 0) · month 0–11 ·
 * workday 1 si lunes–viernes · doy 0–365 (día del año).
 */
export function timeFeatures(t) {
  const n = t.length;
  const hour = new Int8Array(n);
  const qh = new Int8Array(n);
  const dow = new Int8Array(n);
  const month = new Int8Array(n);
  const workday = new Int8Array(n);
  const doy = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const d = new Date(t[i]);
    hour[i] = d.getUTCHours();
    qh[i] = d.getUTCHours() * 4 + Math.floor(d.getUTCMinutes() / 15);
    dow[i] = (d.getUTCDay() + 6) % 7;
    month[i] = d.getUTCMonth();
    workday[i] = dow[i] <= 4 ? 1 : 0;
    doy[i] = Math.floor((t[i] - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY);
  }
  return { hour, qh, dow, month, workday, doy };
}

/** Componentes estacionales que tienen sentido para una frecuencia. */
export function seasonalComponentsFor(freq) {
  switch (freq) {
    case 'QH':
    case 'H': return ['hod', 'dow', 'moy'];
    case 'D': return ['dow', 'moy'];
    case 'B': return ['dow', 'moy'];
    case 'W': return ['moy'];
    case 'M': return ['moy'];
    case 'Q': return ['moy'];
    default: return [];
  }
}

/** Convierte un horizonte en pasos a días naturales aproximados. */
export function stepsToDays(n, freq) {
  return (n * 365.25) / periodsPerYear(freq);
}

export const MS = { MIN, HOUR, DAY };
