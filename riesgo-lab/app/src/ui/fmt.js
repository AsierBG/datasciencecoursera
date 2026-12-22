// Formato de números y fechas en castellano (es-ES). Sin dependencias; sirve también en Node.

const nf = new Map();
function numberFormat(min, max) {
  const key = `${min}|${max}`;
  let f = nf.get(key);
  if (!f) {
    f = new Intl.NumberFormat('es-ES', { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: true });
    nf.set(key, f);
  }
  return f;
}

/** Número con `digits` decimales fijos. Devuelve "—" si no es finito. */
export function num(x, digits = 2) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return numberFormat(digits, digits).format(x).replace(/^-/, '−');
}

/**
 * Número con decimales adaptados a su magnitud (≈ `sig` cifras significativas),
 * sin notación científica salvo en extremos.
 */
export function auto(x, sig = 4) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const a = Math.abs(x);
  if (a >= 1e9 || a < 1e-6) return x.toExponential(Math.max(0, sig - 1)).replace('.', ',').replace(/^-/, '−');
  const mag = Math.floor(Math.log10(a));
  const digits = Math.max(0, Math.min(8, sig - 1 - mag));
  return numberFormat(0, digits).format(x).replace(/^-/, '−');
}

/** Entero con separador de miles. */
export function int(x) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return numberFormat(0, 0).format(Math.round(x)).replace(/^-/, '−');
}

/** Proporción (0,123) como porcentaje ("12,3 %"). */
export function pct(x, digits = 1) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return `${num(x * 100, digits)} %`;
}

/** Valor con signo explícito ("+3,2" / "−1,5"). */
export function signed(x, digits = 2) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return (x > 0 ? '+' : '') + num(x, digits);
}

/** Valor con unidad ("52,30 €/MWh"). */
export function withUnit(x, unit, digits) {
  const s = digits === undefined ? auto(x) : num(x, digits);
  return unit ? `${s} ${unit}` : s;
}

/** p-valor legible: "< 0,001" o "0,032". */
export function pval(p) {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  if (p < 0.001) return '< 0,001';
  return num(p, 3);
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const pad = (n) => String(n).padStart(2, '0');

/** Fecha (hora de pared codificada como UTC) → "05 mar 2024". */
export function date(ms) {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Fecha y hora → "05 mar 2024 14:00". */
export function dateTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${date(ms)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Fecha adecuada a la frecuencia de la serie. */
export function dateFor(ms, freq) {
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  switch (freq) {
    case 'QH':
    case 'H': return dateTime(ms);
    case 'M': return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    case 'Q': return `T${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
    case 'Y': return String(d.getUTCFullYear());
    default: return date(ms);
  }
}

/** ISO compacto para exportar: "2024-03-05" o "2024-03-05 14:00". */
export function isoFor(ms, freq) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (freq === 'QH' || freq === 'H') return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return day;
}

/** Duración en ms → "1,2 s" / "350 ms". */
export function duration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${num(ms / 1000, 1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const MONTH_ABBR = MONTHS;
export const DOW_NAMES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
export const DOW_ABBR = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
