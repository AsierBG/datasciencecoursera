// Utilidades compartidas por los tests de la capa de calibración (no es un fichero de tests).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const DATA = join(ROOT, 'app', 'data');
const DAY = 86_400_000;

let refCache = null;
/** tests/reference/models.json (lo genera tests/reference/gen_models.py). */
export function loadRef() {
  if (!refCache) refCache = JSON.parse(readFileSync(join(ROOT, 'tests', 'reference', 'models.json'), 'utf8'));
  return refCache;
}

const num = (s) => Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
function dateMs(s) {
  const [d, m, y] = s.split('/').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Precio spot diario: { t, y } (dos líneas de título + cabecera; `;` y coma decimal). */
export function loadSpotDiario() {
  const lines = readFileSync(join(DATA, 'spot_es_diario.csv'), 'utf8').trim().split('\n').slice(3);
  const t = new Float64Array(lines.length);
  const y = new Float64Array(lines.length);
  lines.forEach((ln, i) => { const [a, b] = ln.trim().split(';'); t[i] = dateMs(a); y[i] = num(b); });
  return { t, y, freq: 'D' };
}

/** Futuros sintéticos: { t, cols: [elec, gas, co2] }. */
export function loadFuturos() {
  const lines = readFileSync(join(DATA, 'futuros_sinteticos.csv'), 'utf8').trim().split('\n').slice(1);
  const t = new Float64Array(lines.length);
  const cols = [0, 1, 2].map(() => new Float64Array(lines.length));
  lines.forEach((ln, i) => {
    const p = ln.trim().split(';');
    t[i] = dateMs(p[0]);
    for (let j = 0; j < 3; j++) cols[j][i] = num(p[1 + j]);
  });
  return { t, cols, freq: 'B' };
}

/** Precio spot horario: Fecha;Hora;Precio con hora 1–24(25) → fecha + (hora−1) h. */
export function loadSpotHorario() {
  const lines = readFileSync(join(DATA, 'spot_es_horario.csv'), 'utf8').trim().split('\n').slice(1);
  const t = new Float64Array(lines.length);
  const y = new Float64Array(lines.length);
  lines.forEach((ln, i) => {
    const [a, h, b] = ln.trim().split(';');
    t[i] = dateMs(a) + (Number(h) - 1) * 3_600_000;
    y[i] = num(b);
  });
  return { t, y, freq: 'H' };
}

/** Precio spot cuartohorario: "dd/mm/aaaa hh:mm;precio". */
export function loadSpotCuartohorario() {
  const lines = readFileSync(join(DATA, 'spot_es_cuartohorario.csv'), 'utf8').trim().split('\n').slice(1);
  const t = new Float64Array(lines.length);
  const y = new Float64Array(lines.length);
  lines.forEach((ln, i) => {
    const [a, b] = ln.trim().split(';');
    const [d, hm] = a.split(' ');
    const [hh, mm] = hm.split(':').map(Number);
    t[i] = dateMs(d) + hh * 3_600_000 + mm * 60_000;
    y[i] = num(b);
  });
  return { t, y, freq: 'QH' };
}

let seriesCache = null;
/** Las series de los casos de referencia, por id (en el espacio en que se modelizan). */
export function refSeries() {
  if (seriesCache) return seriesCache;
  const ref = loadRef();
  const spot = loadSpotDiario();
  const fut = loadFuturos();
  const log = (a) => Float64Array.from(a, Math.log);
  const dailyT = (n) => Float64Array.from({ length: n }, (_, i) => Date.UTC(2020, 0, 1) + i * DAY);
  const s = {
    spot_log: { u: log(spot.y), t: spot.t, y: spot.y, freq: 'D', transform: 'log' },
    spot_level: { u: spot.y, t: spot.t, y: spot.y, freq: 'D', transform: 'none' },
    fut_elec_log: { u: log(fut.cols[0]), t: fut.t, y: fut.cols[0], freq: 'B', transform: 'log' },
    fut_gas_log: { u: log(fut.cols[1]), t: fut.t, y: fut.cols[1], freq: 'B', transform: 'log' },
    fut_co2_log: { u: log(fut.cols[2]), t: fut.t, y: fut.cols[2], freq: 'B', transform: 'log' },
  };
  for (const [id, v] of Object.entries(ref.series)) {
    const u = Float64Array.from(v.u);
    s[id] = { u, t: dailyT(u.length), y: u, freq: 'D', transform: 'none', truth: v.truth };
  }
  seriesCache = s;
  return s;
}

/** Diferencia relativa |a − b| / max(|b|, floor). */
export function relDiff(a, b, floor = 1e-12) {
  return Math.abs(a - b) / Math.max(Math.abs(b), floor);
}

/** Generador determinista sencillo (mulberry32 + Box–Muller) para series de prueba. */
export function testRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return (((x ^ (x >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
  return { next, normal };
}
