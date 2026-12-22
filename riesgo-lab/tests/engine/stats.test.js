// Pruebas de app/src/engine/core/stats.js frente a numpy, scipy, pandas y statsmodels.
//
// Referencias: tests/reference/core_b.json, generado por tests/reference/gen_core_b.py
// (las versiones de las bibliotecas están en REF.meta). Las series largas (n = 20 000) no
// están en el JSON: se generan aquí con el mismo generador congruencial exacto que usa el
// script de Python y se comprueba su huella antes de comparar nada.
//
// Ejecutar:  node --test tests/engine/stats.test.js      (desde riesgo-lab/)
//
// TOLERANCIAS. Una comparación pasa si |obtenido − esperado| ≤ atol + rtol·|esperado| en
// todos los elementos; donde la referencia es NaN el resultado debe ser NaN. Cada prueba
// escribe como diagnóstico el peor error observado.
//
//   EXACT    rtol 0,     atol 0      mismos dobles bit a bit (cuantiles, bordes y cuentas
//                                    del histograma, rangos, cumsum, diff, mín, máx…)
//   SUMS     rtol 1e-15              suma y media (referencia: math.fsum)
//   MOMENT   rtol 1e-13              varianza, desviación, covarianzas, z, MAD
//   SHAPE    rtol 1e-11, atol 1e-13  asimetría y curtosis (potencias 3ª y 4ª)
//   CORR     atol 1e-13              ACF, PACF, CCF, Pearson, Spearman, Kendall, matrices
//   LOGRET   atol 1e-14              ln(b/a) frente a ln b − ln a de numpy
//   DENSITY  rtol 1e-14              densidad del histograma (cuentas/(n·ancho))
//   KDE      rtol 1e-12, atol 1e-15  KDE exacta frente a scipy.stats.gaussian_kde
//   KDE_BIN  |Δ| ≤ 1e-5·máx(y) + 1e-3·y   KDE por agrupación lineal frente a la exacta
//   ROLL     rtol 1e-12, atol 1e-12  ventanas móviles frente a numpy ventana a ventana
//   ROLL_X   rtol 1e-13, atol 1e-13  ventanas móviles frente a aritmética racional exacta
//   PANDAS   rtol 1e-9,  atol 1e-12  frente a pandas.rolling (pandas actualiza sus sumas
//                                    de forma incremental y arrastra error propio ~1e-11)
//   EWMA     rtol 1e-12              recursión EWMA
//   Tiempos (el mejor de 3 intentos; límites holgados para máquinas cargadas):
//     kendall n = 20 000 < 500 ms · rollingCorr n = 20 000 < 200 ms · kde n = 20 000 < 500 ms
//     kendall n = 30 000 < 750 ms · kde n = 100 000 < 1000 ms · rollingCorr n = 100 000 < 500 ms

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as S from '../../app/src/engine/core/stats.js';

const REF = JSON.parse(readFileSync(new URL('../reference/core_b.json', import.meta.url), 'utf8'));
const R = REF.stats;

const EXACT = { rtol: 0, atol: 0 };
const SUMS = { rtol: 1e-15, atol: 0 };
const MOMENT = { rtol: 1e-13, atol: 0 };
const SHAPE = { rtol: 1e-11, atol: 1e-13 };
const CORR = { rtol: 0, atol: 1e-13 };
const LOGRET = { rtol: 0, atol: 1e-14 };
const DENSITY = { rtol: 1e-14, atol: 0 };
const KDE = { rtol: 1e-12, atol: 1e-15 };
const ROLL = { rtol: 1e-12, atol: 1e-12 };
const ROLL_X = { rtol: 1e-13, atol: 1e-13 };
const PANDAS = { rtol: 1e-9, atol: 1e-12 };
const EWMA = { rtol: 1e-12, atol: 0 };

// ───────────────────────── utilidades de comparación ─────────────────────────

function flatten(v, out = []) {
  if (v === null || typeof v === 'number') out.push(v);
  else for (let i = 0; i < v.length; i++) flatten(v[i], out);
  return out;
}

/**
 * Comprueba |a − e| ≤ atol + rtol·|e| elemento a elemento (null en la referencia ⇔ NaN).
 * Devuelve el peor error absoluto y relativo para los diagnósticos.
 */
function close(actual, expected, tol, label) {
  const a = flatten(actual);
  const e = flatten(expected);
  assert.equal(a.length, e.length, `${label}: longitud ${a.length}, se esperaba ${e.length}`);
  let maxAbs = 0;
  let maxRel = 0;
  for (let i = 0; i < e.length; i++) {
    if (e[i] === null || Number.isNaN(e[i])) {
      assert.ok(Number.isNaN(a[i]), `${label}[${i}]: se esperaba NaN y se obtuvo ${a[i]}`);
      continue;
    }
    const d = Math.abs(a[i] - e[i]);
    const lim = tol.atol + tol.rtol * Math.abs(e[i]);
    assert.ok(d <= lim, `${label}[${i}]: ${a[i]} frente a ${e[i]} (|Δ| = ${d}, límite ${lim})`);
    if (d > maxAbs) maxAbs = d;
    if (d > 0 && e[i] !== 0 && d / Math.abs(e[i]) > maxRel) maxRel = d / Math.abs(e[i]);
  }
  return { maxAbs, maxRel };
}

/** Agrupa comparaciones y escribe un diagnóstico con el peor caso. */
function checker(t, tolName, tol) {
  let maxAbs = 0;
  let maxRel = 0;
  let count = 0;
  return {
    eq(actual, expected, label) {
      const r = close(actual, expected, tol, label);
      maxAbs = Math.max(maxAbs, r.maxAbs);
      maxRel = Math.max(maxRel, r.maxRel);
      count++;
    },
    done(what) {
      t.diagnostic(`${what}: ${count} comparaciones, peor |Δ| = ${maxAbs.toExponential(2)}, peor Δ relativo = ${maxRel.toExponential(2)} ` +
        `(tolerancia ${tolName}: rtol ${tol.rtol}, atol ${tol.atol})`);
    },
  };
}

const f64 = (a) => Float64Array.from(a, (v) => (v === null ? NaN : v));

function throwsCode(fn, code) {
  assert.throws(fn, (err) => err instanceof Error && err.code === code && typeof err.message === 'string' && err.message.length > 0);
}

/** Mejor tiempo (ms) de `reps` ejecuciones y el último resultado. */
function bestTime(fn, reps = 3) {
  let best = Infinity;
  let result;
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    result = fn();
    best = Math.min(best, performance.now() - t0);
  }
  return { ms: best, result };
}

// ─────────────── generador compartido con Python (aritmética exacta) ───────────────

function lehmer(seed, n) {
  let s = seed;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 48271) % 2147483647;
    out[i] = s / 2147483647;
  }
  return out;
}

function gauss12(seed, n) {
  const u = lehmer(seed, 12 * n);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < 12; j++) s += u[12 * i + j];
    out[i] = s - 6;
  }
  return out;
}

function fingerprint(x) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i];
  return { n: x.length, sum: s, first: x[0], mid: x[x.length >> 1], last: x[x.length - 1] };
}

// Series pequeñas guardadas en el JSON.
const D = Object.fromEntries(Object.entries(R.data).map(([k, v]) => [k, f64(v)]));

// Series largas (n = 20 000), como en gen_core_b.py.
const LONG = (() => {
  const n = R.long.n;
  const zx = gauss12(101, n);
  const zy = gauss12(202, n);
  const ze = gauss12(303, n);
  const lx = Float64Array.from(zx, (z) => z + 0.1 * z * z * z); // colas algo pesadas
  const ly = Float64Array.from(lx, (v, i) => 0.6 * v + 0.8 * zy[i]);
  const tx = Float64Array.from(lx, (v) => Math.floor(v * 4) / 4); // empates masivos
  const ty = Float64Array.from(ly, (v) => Math.floor(v * 2) / 2);
  const walk = new Float64Array(n); // paseo aleatorio (nivel ~50)
  let p = 50;
  for (let i = 0; i < n; i++) {
    p = p + 0.4 * ze[i];
    walk[i] = p;
  }
  const heavy = Float64Array.from(zx, (z) => z * z * z * z * z);
  return { n, zx, lx, ly, tx, ty, walk, heavy };
})();

// ─────────── referencias por fuerza bruta escritas aquí (casos aleatorios) ───────────

/** tau-b de Kendall por definición, O(n²). */
function kendallBrute(x, y) {
  const n = x.length;
  let conc = 0;
  let disc = 0;
  let tx = 0;
  let ty = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = Math.sign(x[i] - x[j]);
      const b = Math.sign(y[i] - y[j]);
      if (a === 0) tx++;
      if (b === 0) ty++;
      if (a * b > 0) conc++;
      else if (a * b < 0) disc++;
    }
  }
  const tot = (n * (n - 1)) / 2;
  const den = Math.sqrt((tot - tx) * (tot - ty));
  return den > 0 ? (conc - disc) / den : NaN;
}

/**
 * Media, desviación (ddof = 1) y correlación de cada ventana, calculadas de forma
 * independiente: centrado en el primer valor de la ventana, dos pasadas y corrección de
 * la media (exacto a ~1e-15 incluso con saltos de nivel).
 */
function rollingBrute(x, y, w) {
  const n = x.length;
  const mean = new Float64Array(n).fill(NaN);
  const std = new Float64Array(n).fill(NaN);
  const corr = new Float64Array(n).fill(NaN);
  for (let i = w - 1; i < n; i++) {
    const x0 = x[i - w + 1];
    const y0 = y[i - w + 1];
    let mx = 0;
    let my = 0;
    for (let j = i - w + 1; j <= i; j++) {
      mx += x[j] - x0;
      my += y[j] - y0;
    }
    mx /= w;
    my /= w;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    let cx = 0;
    let cy = 0;
    for (let j = i - w + 1; j <= i; j++) {
      const a = (x[j] - x0) - mx;
      const b = (y[j] - y0) - my;
      sxx += a * a;
      syy += b * b;
      sxy += a * b;
      cx += a;
      cy += b;
    }
    sxx -= (cx * cx) / w;
    syy -= (cy * cy) / w;
    sxy -= (cx * cy) / w;
    mean[i] = x0 + mx;
    if (w > 1) std[i] = Math.sqrt(Math.max(0, sxx) / (w - 1));
    if (w > 1 && sxx > 0 && syy > 0) corr[i] = sxy / Math.sqrt(sxx * syy);
  }
  return { mean, std, corr };
}

// ─────────────────────────────── pruebas ───────────────────────────────

test('generador compartido con Python y huellas de las series largas', () => {
  assert.deepEqual(Array.from(lehmer(12345, 5)), REF.lehmerCheck);
  for (const k of ['lx', 'ly', 'tx', 'ty', 'walk']) {
    assert.deepEqual(fingerprint(LONG[k]), R.long.fingerprints[k], `huella de ${k}`);
  }
  assert.deepEqual(fingerprint(LONG.heavy), R.long.histogram_heavy_fd.fingerprint);
});

test('momentos: sum, mean, variance, std, min, max, median, mad (math.fsum / numpy / scipy)', (t) => {
  const sums = checker(t, 'SUMS', SUMS);
  const mom = checker(t, 'MOMENT', MOMENT);
  const exact = checker(t, 'EXACT', EXACT);
  const all = { ...R.moments, lx: R.long.moments_lx };
  const data = { ...D, lx: LONG.lx };
  for (const [k, m] of Object.entries(all)) {
    const x = data[k];
    assert.equal(x.length, m.n);
    sums.eq(S.sum(x), m.sum, `sum(${k})`);
    sums.eq(S.mean(x), m.mean, `mean(${k})`);
    mom.eq(S.variance(x), m.var1, `variance(${k})`);
    mom.eq(S.variance(x, 1), m.var1, `variance(${k}, 1)`);
    mom.eq(S.variance(x, 0), m.var0, `variance(${k}, 0)`);
    mom.eq(S.std(x), m.std1, `std(${k})`);
    mom.eq(S.std(x, 0), m.std0, `std(${k}, 0)`);
    mom.eq(S.mad(x), m.mad, `mad(${k})`);
    mom.eq(S.mad(x, false), m.madRaw, `mad(${k}, false)`);
    exact.eq(S.min(x), m.min, `min(${k})`);
    exact.eq(S.max(x), m.max, `max(${k})`);
    exact.eq(S.median(x), m.median, `median(${k})`);
  }
  mom.eq(S.covariance(D.x, D.y), R.corr.covariance_xy, 'covariance(x, y)');
  mom.eq(S.covariance(D.x, D.x), R.moments.x.var1, 'covariance(x, x) = variance');
  sums.done('sum/mean');
  mom.done('variance/std/mad/covariance');
  exact.done('min/max/median');

  // La suma compensada no pierde los sumandos pequeños.
  assert.equal(S.sum([1e16, 1, -1e16, 1]), 2);
  assert.equal(S.sum([0.1, 0.2, 0.3]), 0.6);
});

test('skewness y kurtosis: scipy.stats.skew / kurtosis (por defecto y bias=False)', (t) => {
  const c = checker(t, 'SHAPE', SHAPE);
  const all = { ...R.moments, lx: R.long.moments_lx };
  const data = { ...D, lx: LONG.lx };
  for (const [k, m] of Object.entries(all)) {
    c.eq(S.skewness(data[k]), m.skew, `skewness(${k})`);
    c.eq(S.kurtosis(data[k]), m.kurt, `kurtosis(${k})`);
    c.eq(S.skewness(data[k], true), m.skewAdj, `skewness(${k}, true)`);
    c.eq(S.kurtosis(data[k], true), m.kurtAdj, `kurtosis(${k}, true)`);
  }
  c.done('skewness/kurtosis');
  // Valores de libro: una normal tiene exceso 0; aquí {1,2,3,4,5} → g1 = 0, g2 = −1,3.
  assert.equal(S.skewness([1, 2, 3, 4, 5]), 0);
  assert.ok(Math.abs(S.kurtosis([1, 2, 3, 4, 5]) + 1.3) < 1e-15);
});

test('quantile: mismos dobles que numpy.quantile (método "linear") en 3 913 casos', (t) => {
  const q = R.quantileExact;
  const ps = [...Array.from({ length: q.psGrid }, (_, k) => k / 100), ...lehmer(q.psSeed, q.psRandom)];
  let total = 0;
  for (const n of q.sizes) {
    // Misma muestra que gen_core_b.py: escala 10^((n mod 7) − 3) y, en los tamaños pares,
    // redondeo previo a 1 decimal (empates); "+ 0" evita los ceros negativos.
    const scale = 10 ** ((n % 7) - 3);
    const z = gauss12(5000 + n, n);
    const x = n % 2 === 0
      ? Float64Array.from(z, (v) => Number(v.toFixed(1)) * scale + 0)
      : Float64Array.from(z, (v) => v * scale);
    const sorted = S.sortedCopy(x);
    assert.deepEqual(fingerprint(sorted), q.fingerprints[n], `huella de la muestra n = ${n}`);
    const expected = q.values[n];
    assert.equal(expected.length, ps.length);
    for (let i = 0; i < ps.length; i++) {
      const got = S.quantile(sorted, ps[i]);
      assert.ok(got === expected[i], `n = ${n}, p = ${ps[i]}: ${got} frente a ${expected[i]} de numpy`);
      total++;
    }
    close(S.quantiles(x, ps), expected, EXACT, `quantiles, n = ${n}`);
  }
  // Series guardadas (una con muchos empates) y la serie larga.
  close(S.quantiles(D.x, R.quantiles.ps), R.quantiles.x, EXACT, 'quantiles(x)');
  close(S.quantiles(D.xt, R.quantiles.ps), R.quantiles.xt, EXACT, 'quantiles(xt)');
  close(S.quantiles(LONG.lx, R.long.quantiles.ps), R.long.quantiles.lx, EXACT, 'quantiles(lx)');
  t.diagnostic(`quantile: ${total} cuantiles idénticos bit a bit a numpy (tolerancia EXACT)`);

  // Extremos y argumentos fuera de rango.
  const s4 = [1, 2, 3, 4];
  assert.equal(S.quantile(s4, 0), 1);
  assert.equal(S.quantile(s4, 1), 4);
  assert.equal(S.quantile(s4, 0.5), 2.5);
  assert.equal(S.quantile([7], 0.3), 7);
  assert.ok(Number.isNaN(S.quantile(s4, -0.01)));
  assert.ok(Number.isNaN(S.quantile(s4, 1.01)));
  assert.ok(Number.isNaN(S.quantile(s4, NaN)));
  assert.ok(Number.isNaN(S.quantile([], 0.5)));
  // Monótona en p (necesario para muestrear la distribución empírica por inversión).
  const sorted = S.sortedCopy(D.x);
  let prev = -Infinity;
  for (let k = 0; k <= 5000; k++) {
    const v = S.quantile(sorted, k / 5000);
    assert.ok(v >= prev);
    prev = v;
  }
});

test('finiteOnly, sortedCopy, argsort, ecdf, ecdfAt', () => {
  assert.deepEqual(Array.from(S.finiteOnly([1, NaN, 2, Infinity, -Infinity, 3])), [1, 2, 3]);
  assert.ok(S.finiteOnly([NaN]) instanceof Float64Array);
  const x = [3, -1, 2, -1, 10];
  assert.deepEqual(Array.from(S.sortedCopy(x)), [-1, -1, 2, 3, 10]);
  assert.deepEqual(x, [3, -1, 2, -1, 10]);
  assert.deepEqual(Array.from(S.argsort(x)), [1, 3, 2, 0, 4]); // estable en los empates
  // Orden numérico, no lexicográfico.
  assert.deepEqual(Array.from(S.sortedCopy([10, 9, 100, -5])), [-5, 9, 10, 100]);
  const e = S.ecdf(x);
  assert.deepEqual(Array.from(e.x), [-1, -1, 2, 3, 10]);
  assert.deepEqual(Array.from(e.p), [0.2, 0.4, 0.6, 0.8, 1]);
  assert.equal(S.ecdfAt(e.x, -2), 0);
  assert.equal(S.ecdfAt(e.x, -1), 0.4);
  assert.equal(S.ecdfAt(e.x, 2.5), 0.6);
  assert.equal(S.ecdfAt(e.x, 10), 1);
  // ecdf de la serie de referencia: p = (i+1)/n sobre la muestra ordenada.
  const ex = S.ecdf(D.x);
  assert.equal(ex.x.length, D.x.length);
  assert.equal(ex.p[D.x.length - 1], 1);
  for (let i = 1; i < ex.x.length; i++) assert.ok(ex.x[i] >= ex.x[i - 1] && ex.p[i] > ex.p[i - 1]);
});

test('cumsum, diff, logReturns, simpleReturns, standardize (numpy / scipy.stats.zscore)', (t) => {
  const exact = checker(t, 'EXACT', EXACT);
  exact.eq(S.cumsum(D.x), R.cumsum_x, 'cumsum');
  exact.eq(S.diff(D.x), R.diff1_x, 'diff lag 1');
  exact.eq(S.diff(D.x, 5), R.diff5_x, 'diff lag 5');
  exact.eq(S.simpleReturns(D.price), R.simpleret_price, 'simpleReturns');
  exact.done('cumsum/diff/simpleReturns');
  const lr = checker(t, 'LOGRET', LOGRET);
  lr.eq(S.logReturns(D.price), R.logret_price, 'logReturns');
  lr.done('logReturns');
  const z = checker(t, 'MOMENT', MOMENT);
  z.eq(S.standardize(D.x), R.zscore_x, 'standardize');
  z.done('standardize');

  assert.equal(S.diff(D.x).length, D.x.length - 1);
  assert.equal(S.diff(D.x, 5).length, D.x.length - 5);
  assert.equal(S.diff([1], 1).length, 0);
  assert.equal(S.logReturns(D.price).length, D.price.length - 1);
  // Precios no positivos → NaN (no hay logaritmo), división por cero → NaN.
  close(S.logReturns([1, Math.E, 0, 2, -1, 3]), [1, null, null, null, null], LOGRET, 'logReturns con ceros');
  close(S.simpleReturns([1, 2, 0, 3]), [1, -1, null], EXACT, 'simpleReturns con cero');
  assert.deepEqual(Array.from(S.cumsum([1, 2, 3])), [1, 3, 6]);
});

test('autocov, acf y pacf: statsmodels acovf / acf(adjusted=False, fft=False) / pacf(method="ldb")', (t) => {
  const c = checker(t, 'CORR', CORR);
  const a = R.acf;
  const L = a.maxLag;
  c.eq(S.autocov(D.ar, L), a.autocov_ar, 'autocov(ar)');
  c.eq(S.acf(D.ar, L), a.acf_ar, 'acf(ar)');
  c.eq(S.pacf(D.ar, L), a.pacf_ar, 'pacf(ar)');
  c.eq(S.acf(D.x, L), a.acf_x, 'acf(x)');
  c.eq(S.pacf(D.x, L), a.pacf_x, 'pacf(x)');
  c.eq(S.pacfFromAcf(a.acf_ar), a.pacf_ar, 'pacfFromAcf');
  c.eq(S.acf(LONG.walk, 50), R.long.acf_walk, 'acf(paseo, n = 20 000)');
  c.eq(S.pacf(LONG.lx, 50), R.long.pacf_lx, 'pacf(lx, n = 20 000)');
  c.done('autocov/acf/pacf');

  const r = S.acf(D.ar, L);
  assert.ok(r instanceof Float64Array);
  assert.equal(r.length, L + 1);
  assert.equal(r[0], 1);
  const p = S.pacf(D.ar, L);
  assert.equal(p.length, L + 1);
  assert.equal(p[0], 1);
  assert.ok(Math.abs(p[1] - r[1]) < 1e-15); // pacf(1) = acf(1)
  assert.ok(p[1] > 0.7 && Math.abs(p[2]) < 0.15); // AR(1) con φ = 0,8: corte tras el retardo 1
  assert.equal(S.autocov(D.ar, 0)[0], S.variance(D.ar, 0));
  // Retardos ≥ n: autocovarianza 0.
  assert.deepEqual(Array.from(S.acf([1, 2, 4, 3], 6)).slice(4), [0, 0, 0]);
});

test('ccf: statsmodels ccf(adjusted=False) en ambos sentidos y orientación del retardo', (t) => {
  const c = checker(t, 'CORR', CORR);
  const L = R.ccf.maxLag;
  const ab = S.ccf(D.a, D.b, L);
  const ba = S.ccf(D.b, D.a, L);
  c.eq(ab.values, R.ccf.ab, 'ccf(a, b)');
  c.eq(ba.values, R.ccf.ba, 'ccf(b, a)');
  c.done('ccf');
  assert.equal(ab.values.length, 2 * L + 1);
  assert.deepEqual(Array.from(ab.lags), Array.from({ length: 2 * L + 1 }, (_, i) => i - L));
  assert.ok(Math.abs(ab.values[L] - S.pearson(D.a, D.b)) < 1e-14); // retardo 0 = Pearson
  // b_t = 0,7·a_{t−3} + ruido: a va 3 periodos por delante.
  // values[k] = corr(x_{t+k}, y_t): con x = a, y = b el máximo está en k = −3; al revés, en +3.
  const argmax = (v) => v.reduce((best, val, i) => (Math.abs(val) > Math.abs(v[best]) ? i : best), 0);
  assert.equal(ab.lags[argmax(ab.values)], -3);
  assert.equal(ba.lags[argmax(ba.values)], 3);
  assert.ok(ab.values[argmax(ab.values)] > 0.7);
  // Simetría: ccf(x, y)[k] = ccf(y, x)[−k].
  for (let i = 0; i <= 2 * L; i++) assert.ok(Math.abs(ab.values[i] - ba.values[2 * L - i]) < 1e-15);
});

test('rank (scipy.stats.rankdata), pearson, spearman y kendall (scipy), con y sin empates', (t) => {
  assert.deepEqual(Array.from(S.rank(D.x)), R.rank.x);
  assert.deepEqual(Array.from(S.rank(D.xt)), R.rank.xt); // empates → rango medio
  assert.deepEqual(Array.from(S.rank([10, 20, 10, 30, 10])), [2, 4, 2, 5, 2]);
  assert.ok(new Set(D.xt).size < 30, 'la serie xt debe tener muchos empates');

  const c = checker(t, 'CORR', CORR);
  c.eq(S.pearson(D.x, D.y), R.corr.pearson_xy, 'pearson');
  c.eq(S.spearman(D.x, D.y), R.corr.spearman_xy, 'spearman');
  c.eq(S.kendall(D.x, D.y), R.corr.kendall_xy, 'kendall');
  c.eq(S.pearson(D.xt, D.yt), R.corr.pearson_ties, 'pearson (empates)');
  c.eq(S.spearman(D.xt, D.yt), R.corr.spearman_ties, 'spearman (empates)');
  c.eq(S.kendall(D.xt, D.yt), R.corr.kendall_ties, 'kendall tau-b (empates)');
  // n = 20 000
  c.eq(S.pearson(LONG.lx, LONG.ly), R.long.pearson, 'pearson n = 20 000');
  c.eq(S.spearman(LONG.lx, LONG.ly), R.long.spearman, 'spearman n = 20 000');
  c.eq(S.kendall(LONG.lx, LONG.ly), R.long.kendall, 'kendall n = 20 000');
  c.eq(S.spearman(LONG.tx, LONG.ty), R.long.spearman_ties, 'spearman n = 20 000 (empates)');
  c.eq(S.kendall(LONG.tx, LONG.ty), R.long.kendall_ties, 'kendall n = 20 000 (empates)');
  c.done('pearson/spearman/kendall');
  assert.equal(new Set(LONG.tx).size, R.long.distinct.tx);
  assert.equal(new Set(LONG.ty).size, R.long.distinct.ty);

  // Propiedades: simetría, signo, relación perfecta.
  assert.equal(S.kendall(D.x, D.y), S.kendall(D.y, D.x));
  assert.equal(S.kendall([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.equal(S.kendall([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  assert.equal(S.spearman([1, 2, 3, 4], [1, 8, 27, 64]), 1);
  assert.equal(S.pearson([1, 2, 3], [2, 4, 6]), 1);
});

test('kendall: coincide con la definición O(n²) en 2 000 muestras pequeñas con empates masivos', (t) => {
  let seed = 987654321;
  const u = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const ri = (a, b) => a + Math.floor(u() * (b - a + 1));
  let worst = 0;
  for (let rep = 0; rep < 2000; rep++) {
    const n = ri(0, 40);
    const levels = ri(1, 12);
    const x = Float64Array.from({ length: n }, () => (u() < 0.5 ? ri(0, levels) : 12 * u() - 6));
    const y = Float64Array.from({ length: n }, (_, i) => (u() < 0.5 ? ri(0, levels) : 0.5 * x[i] + 6 * u() - 3));
    if (u() < 0.1) x.fill(3);
    if (u() < 0.05) y.fill(-1);
    const got = S.kendall(x, y);
    const want = kendallBrute(x, y);
    if (Number.isNaN(want)) {
      assert.ok(Number.isNaN(got), `kendall debería ser NaN (n = ${n})`);
    } else {
      const d = Math.abs(got - want);
      assert.ok(d <= 1e-13, `kendall ${got} frente a ${want} (n = ${n})`);
      worst = Math.max(worst, d);
    }
    const m = S.corrMatrix([x, y], 'kendall')[0][1];
    assert.ok(Object.is(m, got) || m === got);
  }
  t.diagnostic(`kendall frente a O(n²): peor |Δ| = ${worst.toExponential(2)} (tolerancia CORR: atol 1e-13)`);
});

test('corrMatrix (pandas DataFrame.corr: pearson, spearman, kendall) y covMatrix (numpy.cov)', (t) => {
  const cols = [D.x.subarray(0, 400), D.y.subarray(0, 400), D.xt, D.yt]; // dos columnas con empates
  const c = checker(t, 'CORR', CORR);
  for (const method of ['pearson', 'spearman', 'kendall']) {
    const M = S.corrMatrix(cols, method);
    c.eq(M, R.matrices[method], `corrMatrix ${method}`);
    for (let i = 0; i < 4; i++) {
      assert.equal(M[i][i], 1);
      for (let j = 0; j < 4; j++) assert.equal(M[i][j], M[j][i]);
    }
  }
  c.eq(S.corrMatrix(cols), R.matrices.pearson, 'corrMatrix (por defecto pearson)');
  c.done('corrMatrix');
  const m = checker(t, 'MOMENT', MOMENT);
  m.eq(S.covMatrix(cols), R.matrices.cov1, 'covMatrix ddof = 1');
  m.eq(S.covMatrix(cols, 0), R.matrices.cov0, 'covMatrix ddof = 0');
  m.done('covMatrix');
  assert.ok(Array.isArray(S.corrMatrix(cols)) && Array.isArray(S.corrMatrix(cols)[0]));
  // Columna constante → correlaciones NaN, diagonal 1.
  const K = S.corrMatrix([[1, 2, 3, 4], [5, 5, 5, 5]]);
  assert.ok(Number.isNaN(K[0][1]) && Number.isNaN(K[1][0]) && K[0][0] === 1 && K[1][1] === 1);
});

test('histogram: numpy.histogram (bordes y cuentas idénticos; reglas auto/fd/sturges/sqrt/scott/rice; rango)', (t) => {
  const dens = checker(t, 'DENSITY', DENSITY);
  let cases = 0;
  const run = (name, x, h) => {
    const r = S.histogram(x, { bins: h.bins, range: h.range ?? undefined });
    assert.equal(r.counts.length, h.counts.length, `${name}: nº de intervalos`);
    assert.deepEqual(Array.from(r.edges), h.edges, `${name}: bordes`);
    assert.deepEqual(Array.from(r.counts), h.counts, `${name}: cuentas`);
    dens.eq(r.density, h.density, `${name}: densidad`);
    const nb = h.counts.length;
    assert.equal(r.edges.length, nb + 1);
    assert.equal(r.n, h.counts.reduce((a, b) => a + b, 0));
    assert.ok(Math.abs(r.binWidth - (h.edges[nb] - h.edges[0]) / nb) <= 1e-15 * Math.abs(r.binWidth));
    for (let i = 0; i < nb; i++) assert.ok(Math.abs(r.centers[i] - 0.5 * (h.edges[i] + h.edges[i + 1])) < 1e-12);
    cases++;
  };
  for (const [name, h] of Object.entries(R.histogram)) run(name, D[name.split('_')[0]], h);
  run('lx_auto (n = 20 000)', LONG.lx, R.long.histogram_auto);
  run('walk_auto (n = 20 000)', LONG.walk, R.long.histogram_walk_auto);
  dens.done(`histogram (${cases} casos; bordes y cuentas con tolerancia EXACT)`);
  // Por defecto bins = 'auto'.
  assert.deepEqual(Array.from(S.histogram(D.x).counts), R.histogram.x_auto.counts);

  // Límite de 200 intervalos en las reglas automáticas (numpy usaría 75 145 con 'fd').
  const hv = R.long.histogram_heavy_fd;
  const capped = S.histogram(LONG.heavy, { bins: 'fd' });
  assert.equal(capped.counts.length, 200);
  assert.equal(capped.counts.reduce((a, b) => a + b, 0), LONG.n);
  assert.equal(capped.edges[0], hv.firstEdges[0]);
  assert.equal(capped.edges[200], hv.lastEdges[3]);
  assert.equal(S.histogram(LONG.heavy, { bins: 'auto' }).counts.length <= 200, true);
  // Sin límite reproduce a numpy también aquí.
  const full = S.histogram(LONG.heavy, { bins: 'fd', maxBins: Infinity });
  assert.equal(full.counts.length, hv.bins);
  assert.deepEqual(Array.from(full.edges.subarray(0, 4)), hv.firstEdges);
  assert.deepEqual(Array.from(full.edges.subarray(hv.bins - 3)), hv.lastEdges);
  let checksum = 0;
  let maxCount = 0;
  for (let i = 0; i < hv.bins; i++) {
    checksum += i * full.counts[i];
    maxCount = Math.max(maxCount, full.counts[i]);
  }
  assert.equal(checksum, hv.checksum);
  assert.equal(maxCount, hv.maxCount);

  // Semántica de los intervalos: [a, b) salvo el último, [a, b]; fuera de rango se ignora.
  const h = S.histogram([0, 1, 1, 2, 3, 4, 4], { bins: 4 });
  assert.deepEqual(Array.from(h.edges), [0, 1, 2, 3, 4]);
  assert.deepEqual(Array.from(h.counts), [1, 2, 1, 3]);
  const hr = S.histogram([-5, 0, 0.5, 1, 9], { bins: 2, range: [0, 1] });
  assert.deepEqual(Array.from(hr.counts), [1, 2]);
  assert.equal(hr.n, 3);
  let integral = 0;
  for (let i = 0; i < 2; i++) integral += hr.density[i] * (hr.edges[i + 1] - hr.edges[i]);
  assert.ok(Math.abs(integral - 1) < 1e-15);
  // Serie constante o vacía: un intervalo, como numpy.
  assert.deepEqual(Array.from(S.histogram([2, 2, 2]).edges), [1.5, 2.5]);
  assert.deepEqual(Array.from(S.histogram([2, 2, 2]).counts), [3]);
  assert.deepEqual(Array.from(S.histogram([]).edges), [0, 1]);
  assert.deepEqual(Array.from(S.histogram([]).counts), [0]);
});

test('kde: scipy.stats.gaussian_kde con los anchos de banda de statsmodels (silverman, scott)', (t) => {
  const k = R.kde;
  const c = checker(t, 'KDE', KDE);
  const r1 = S.kde(D.x); // n·points ≤ 5e5 → método exacto
  c.eq(r1.bw, k.bw_silverman, 'bw silverman');
  c.eq(S.kde(D.x, { bw: 'scott' }).bw, k.bw_scott, 'bw scott');
  c.eq(r1.x, k.grid, 'rejilla por defecto [mín − 3·bw, máx + 3·bw]');
  c.eq(r1.y, k.y_silverman, 'densidad (silverman, exacta)');
  const r2 = S.kde(D.x, { bw: 0.4, points: 64, range: [-2, 6] });
  c.eq(r2.x, k.grid2, 'rejilla con range');
  c.eq(r2.y, k['y_fixed_0.4'], 'densidad (bw = 0,4, exacta)');
  assert.equal(r2.bw, 0.4);
  const lk = R.long.kde;
  const rl = S.kde(LONG.lx, { method: 'exact' });
  c.eq(rl.bw, lk.bw, 'bw n = 20 000');
  c.eq(rl.x, lk.grid, 'rejilla n = 20 000');
  c.eq(rl.y, lk.y, 'densidad exacta n = 20 000');
  c.done('kde exacta');

  assert.equal(r1.x.length, 200);
  assert.equal(r1.y.length, 200);
  assert.ok(r1.x instanceof Float64Array && r1.y instanceof Float64Array);

  // Método por agrupación lineal (el que se usa con n grande): |Δ| ≤ 1e-5·máx + 1e-3·y.
  const checkBinned = (got, want, label) => {
    const top = Math.max(...want);
    let worstAbs = 0;
    for (let i = 0; i < want.length; i++) {
      const d = Math.abs(got[i] - want[i]);
      assert.ok(d <= 1e-5 * top + 1e-3 * want[i], `${label}[${i}]: ${got[i]} frente a ${want[i]}`);
      worstAbs = Math.max(worstAbs, d / top);
    }
    return worstAbs;
  };
  const w1 = checkBinned(S.kde(D.x, { method: 'binned' }).y, k.y_silverman, 'kde binned (n = 501)');
  const w2 = checkBinned(S.kde(LONG.lx).y, lk.y, 'kde auto = binned (n = 20 000)');
  t.diagnostic(`kde por agrupación lineal: peor |Δ|/máx(y) = ${Math.max(w1, w2).toExponential(2)} (tolerancia KDE_BIN: 1e-5·máx + 1e-3·y)`);

  // La densidad integra 1 (trapecios sobre la rejilla por defecto, que cubre ±3·bw).
  let area = 0;
  for (let i = 1; i < 200; i++) area += 0.5 * (r1.y[i] + r1.y[i - 1]) * (r1.x[i] - r1.x[i - 1]);
  assert.ok(Math.abs(area - 1) < 2e-3, `área ${area}`);
});

test('rollingMean, rollingStd y rollingCorr: numpy ventana a ventana y pandas.rolling', (t) => {
  const ro = R.rolling;
  const w = ro.w;
  const c = checker(t, 'ROLL', ROLL);
  const pd = checker(t, 'PANDAS', PANDAS);
  const mean = S.rollingMean(D.x, w);
  const std = S.rollingStd(D.x, w);
  const corr = S.rollingCorr(D.x, D.y, w);
  c.eq(mean, ro.mean, 'rollingMean');
  c.eq(std, ro.std, 'rollingStd');
  c.eq(corr, ro.corr, 'rollingCorr');
  pd.eq(mean, ro.pandas_mean, 'rollingMean (pandas)');
  pd.eq(std, ro.pandas_std, 'rollingStd (pandas)');
  pd.eq(S.rollingStd(D.x, w, 0), ro.std_ddof0, 'rollingStd ddof = 0 (pandas)');
  pd.eq(corr, ro.pandas_corr, 'rollingCorr (pandas)');
  // Forma: longitud n, NaN exactamente en las w − 1 primeras posiciones.
  for (const out of [mean, std, corr]) {
    assert.ok(out instanceof Float64Array);
    assert.equal(out.length, D.x.length);
    for (let i = 0; i < D.x.length; i++) assert.equal(Number.isNaN(out[i]), i < w - 1);
  }

  // n = 20 000, w = 250: muestra de posiciones y suma de toda la salida.
  const lr = R.long.rolling;
  const pick = (a) => lr.idx.map((i) => a[i]);
  const lmean = S.rollingMean(LONG.walk, lr.w);
  const lstd = S.rollingStd(LONG.walk, lr.w);
  const lcorr = S.rollingCorr(LONG.lx, LONG.ly, lr.w);
  c.eq(pick(lmean), lr.mean, 'rollingMean n = 20 000');
  c.eq(pick(lstd), lr.std, 'rollingStd n = 20 000');
  c.eq(pick(lcorr), lr.corr, 'rollingCorr n = 20 000');
  c.eq(pick(S.rollingCorr(LONG.tx, LONG.walk, lr.w)), lr.corr_ties_walk, 'rollingCorr n = 20 000 (empates × paseo)');
  c.eq(S.sum(S.finiteOnly(lmean)), lr.sum_mean, 'Σ rollingMean');
  c.eq(S.sum(S.finiteOnly(lstd)), lr.sum_std, 'Σ rollingStd');
  c.eq(S.sum(S.finiteOnly(lcorr)), lr.sum_corr, 'Σ rollingCorr');
  pd.eq(pick(lstd), lr.pandas_std, 'rollingStd n = 20 000 (pandas)');
  pd.eq(pick(lcorr), lr.pandas_corr, 'rollingCorr n = 20 000 (pandas)');
  c.done('ventanas móviles frente a numpy');
  pd.done('ventanas móviles frente a pandas');
});

test('ventanas móviles con picos, ceros y un salto de nivel de 1e6: aritmética racional exacta', (t) => {
  const h = R.rollingHard;
  const x = f64(h.x);
  const y = f64(h.y);
  const c = checker(t, 'ROLL_X', ROLL_X);
  c.eq(S.rollingMean(x, h.w), h.mean, 'rollingMean');
  c.eq(S.rollingStd(x, h.w), h.std, 'rollingStd');
  c.eq(S.rollingCorr(x, y, h.w), h.corr, 'rollingCorr'); // incluye los NaN del tramo constante de y
  c.done('ventanas móviles (casos difíciles)');
  // El caso que motiva el algoritmo: la ventana [~1e-6, 0, 0, 0, 0, 0, 0, 0] justo después de
  // valores de cientos. Su desviación (~3,4e-7) no puede salir 0 ni contaminada por lo que ya salió.
  const std = S.rollingStd(x, h.w);
  assert.ok(x[15] > 0 && x[15] < 2e-6 && x[16] === 0 && x[22] === 0);
  assert.ok(Math.abs(std[22] / h.std[22] - 1) < 1e-13 && std[22] > 3e-7);
  // Ventana entera de ceros → exactamente 0; nivel 1e6 con ruido 1e-3 → desviación ~1e-3.
  assert.equal(std[23], 0);
  assert.equal(S.rollingMean(x, h.w)[23], 0);
  assert.ok(std[200] > 1e-4 && std[200] < 1e-2);
  // pandas (solo informativo): arrastra el error de los valores que ya salieron.
  let pandasWorst = 0;
  for (let i = 0; i < h.std.length; i++) {
    if (h.std[i] !== null && h.std[i] > 0) pandasWorst = Math.max(pandasWorst, Math.abs(h.pandas_std[i] - h.std[i]) / h.std[i]);
  }
  t.diagnostic(`(informativo) error relativo de pandas.rolling.std en esta serie: hasta ${pandasWorst.toExponential(2)}`);
});

test('ventanas móviles: 1 500 series aleatorias (paseos, niveles 1e8, discretas, saltos) frente a fuerza bruta', (t) => {
  let seed = 20240611;
  const u = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const g = () => { let s = 0; for (let j = 0; j < 12; j++) s += u(); return s - 6; };
  const ri = (a, b) => a + Math.floor(u() * (b - a + 1));
  let worstStd = 0;
  let worstCorr = 0;
  let worstMean = 0;
  for (let rep = 0; rep < 1500; rep++) {
    const n = ri(0, 120);
    const w = ri(1, 30);
    const kind = rep % 6;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    let p = 100;
    let q = 5;
    for (let i = 0; i < n; i++) {
      if (kind === 0) { x[i] = g(); y[i] = g(); } // ruido
      else if (kind === 1) { p += g(); q += 0.1 * g(); x[i] = p; y[i] = q; } // paseos
      else if (kind === 2) { x[i] = 1e8 + g(); y[i] = -1e6 + 0.5 * (x[i] - 1e8) + g(); } // nivel enorme
      else if (kind === 3) { x[i] = ri(0, 2); y[i] = ri(0, 1); } // discretas: ventanas constantes
      else if (kind === 4) { x[i] = i < n / 2 ? 7.25 : g(); y[i] = g(); } // tramo constante
      else { x[i] = 1e-9 * g() + (i > n / 2 ? 1e6 : 0); y[i] = 1e3 * g(); } // salto de nivel 1e15:1
    }
    const ref = rollingBrute(x, y, w);
    const mean = S.rollingMean(x, w);
    const std = S.rollingStd(x, w);
    const corr = S.rollingCorr(x, y, w);
    assert.equal(mean.length, n);
    assert.equal(std.length, n);
    assert.equal(corr.length, n);
    for (let i = 0; i < n; i++) {
      const where = `tipo ${kind}, n = ${n}, w = ${w}, i = ${i}`;
      if (i < w - 1) {
        assert.ok(Number.isNaN(mean[i]) && Number.isNaN(std[i]) && Number.isNaN(corr[i]), where);
        continue;
      }
      // media: error absoluto relativo a la escala de la ventana
      let scale = 0;
      for (let j = i - w + 1; j <= i; j++) scale = Math.max(scale, Math.abs(x[j]));
      const dm = Math.abs(mean[i] - ref.mean[i]);
      assert.ok(dm <= 1e-13 * scale, `media ${mean[i]} frente a ${ref.mean[i]} (${where})`);
      if (scale > 0) worstMean = Math.max(worstMean, dm / scale);
      assert.equal(Number.isNaN(std[i]), Number.isNaN(ref.std[i]), `NaN en std (${where})`);
      if (!Number.isNaN(ref.std[i])) {
        const d = Math.abs(std[i] - ref.std[i]);
        assert.ok(d <= 1e-11 * ref.std[i] + 1e-300, `std ${std[i]} frente a ${ref.std[i]} (${where})`);
        if (ref.std[i] > 0) worstStd = Math.max(worstStd, d / ref.std[i]);
      }
      assert.equal(Number.isNaN(corr[i]), Number.isNaN(ref.corr[i]), `NaN en corr: ${corr[i]} frente a ${ref.corr[i]} (${where})`);
      if (!Number.isNaN(ref.corr[i])) {
        const d = Math.abs(corr[i] - ref.corr[i]);
        assert.ok(d <= 1e-11, `corr ${corr[i]} frente a ${ref.corr[i]} (${where})`);
        assert.ok(corr[i] >= -1 && corr[i] <= 1);
        worstCorr = Math.max(worstCorr, d);
      }
    }
  }
  t.diagnostic(`fuerza bruta: peor error relativo de la media (sobre la escala de la ventana) ${worstMean.toExponential(2)} (tol 1e-13), ` +
    `de la desviación ${worstStd.toExponential(2)} (tol 1e-11), absoluto de la correlación ${worstCorr.toExponential(2)} (tol 1e-11)`);
});

test('ventanas móviles: casos límite', () => {
  const nan = (a) => Array.from(a, (v) => Number.isNaN(v));
  // w > n → todo NaN; w = n → un solo valor.
  assert.deepEqual(nan(S.rollingMean([1, 2], 5)), [true, true]);
  assert.deepEqual(nan(S.rollingStd([1, 2], 5)), [true, true]);
  assert.deepEqual(nan(S.rollingCorr([1, 2], [2, 1], 5)), [true, true]);
  assert.deepEqual(Array.from(S.rollingMean([1, 2, 6], 3)).slice(2), [3]);
  assert.equal(S.rollingMean([], 3).length, 0);
  // w = 1: la media es la propia serie; la desviación muestral no existe (ddof = 1) y la
  // poblacional es 0; la correlación de un punto no existe.
  assert.deepEqual(Array.from(S.rollingMean([3, 1, 2], 1)), [3, 1, 2]);
  assert.deepEqual(nan(S.rollingStd([3, 1, 2], 1)), [true, true, true]);
  assert.deepEqual(Array.from(S.rollingStd([3, 1, 2], 1, 0)), [0, 0, 0]);
  assert.deepEqual(nan(S.rollingCorr([3, 1, 2], [1, 2, 3], 1)), [true, true, true]);
  // w = 2: correlación ±1.
  assert.deepEqual(Array.from(S.rollingCorr([1, 2, 3], [3, 2, 1], 2)).slice(1), [-1, -1]);
  // Ventanas constantes: media exacta, desviación exactamente 0, correlación NaN.
  const c = [0.1, 0.1, 0.1, 0.1, 0.7, 0.1, 0.1, 0.1];
  assert.deepEqual(Array.from(S.rollingMean(c, 3)).slice(2, 4), [0.1, 0.1]);
  assert.deepEqual(Array.from(S.rollingStd(c, 3)).slice(2, 4), [0, 0]);
  assert.equal(S.rollingStd(c, 3)[7], 0);
  assert.equal(S.rollingMean(c, 3)[7], 0.1);
  const rc = S.rollingCorr([1, 1, 1, 2], [1, 2, 3, 5], 3);
  assert.ok(Number.isNaN(rc[2]) && Math.abs(rc[3] - 0.9449111825230679) < 1e-15);
  // Un NaN solo afecta a las ventanas que lo contienen.
  const withNaN = S.rollingMean([1, 2, NaN, 4, 5, 6, 7], 2);
  assert.deepEqual(nan(withNaN), [true, false, true, true, false, false, false]);
  assert.equal(withNaN[6], 6.5);
});

test('ewmaVariance: recursión de RiskMetrics (bucle de referencia y pandas ewm)', (t) => {
  const r = S.logReturns(D.price);
  const e = R.ewma;
  const c = checker(t, 'EWMA', EWMA);
  c.eq(S.ewmaVariance(r, e.lambda), e.mean_init, 'init = media de r²');
  c.eq(S.ewmaVariance(r), e.mean_init, 'lambda por defecto 0,94');
  c.eq(S.ewmaVariance(r, e.lambda, { init: 'first' }), e.first_init, 'init = r²[0]');
  c.eq(S.ewmaVariance(r, e.lambda, { demean: true }), e.demean_mean_init, 'demean');
  // pandas: s_t = λ·s_{t−1} + (1−λ)·r²_t con s_0 = r²_0, es decir out[t] = s_{t−1}.
  c.eq(S.ewmaVariance(r, e.lambda, { init: 'first' }).subarray(1), e.pandas_ewm_r2.slice(0, -1), 'pandas ewm(alpha = 1 − λ, adjust = False)');
  c.done('ewmaVariance');
  assert.equal(S.ewmaVariance(r, e.lambda).length, r.length);
  assert.deepEqual(Array.from(S.ewmaVariance([1, 2, 3], 0.5, { init: 4 })), [4, 2.5, 3.25]);
  assert.equal(S.ewmaVariance([], 0.9).length, 0);
});

test('describe: numpy / scipy', (t) => {
  const d = S.describe(D.x);
  const e = R.describe_x;
  assert.deepEqual(Object.keys(d), ['n', 'mean', 'std', 'min', 'p1', 'p5', 'p25', 'median', 'p75', 'p95', 'p99', 'max', 'skew', 'kurt']);
  assert.equal(d.n, e.n);
  for (const k of ['min', 'p1', 'p5', 'p25', 'median', 'p75', 'p95', 'p99', 'max']) close(d[k], e[k], EXACT, k);
  close(d.mean, e.mean, SUMS, 'mean');
  close(d.std, e.std, MOMENT, 'std');
  close(d.skew, e.skew, SHAPE, 'skew');
  close(d.kurt, e.kurt, SHAPE, 'kurt');
  // Coherencia con las funciones sueltas.
  assert.ok(Math.abs(d.std - S.std(D.x)) <= 1e-14 * d.std);
  assert.ok(Math.abs(d.skew - S.skewness(D.x)) <= 1e-13);
  assert.ok(Math.abs(d.kurt - S.kurtosis(D.x)) <= 1e-13);
  t.diagnostic('describe: percentiles EXACT, media SUMS, std MOMENT, skew/kurt SHAPE');
});

test('serie larga: tiempos de kendall, rollingCorr y kde', (t) => {
  // n = 20 000 (los resultados se contrastan con scipy/numpy en las pruebas anteriores)
  const k20 = bestTime(() => S.kendall(LONG.lx, LONG.ly));
  const k20t = bestTime(() => S.kendall(LONG.tx, LONG.ty));
  const rc20 = bestTime(() => S.rollingCorr(LONG.lx, LONG.ly, 250));
  const rs20 = bestTime(() => S.rollingStd(LONG.walk, 250));
  const kde20 = bestTime(() => S.kde(LONG.lx));
  const sp20 = bestTime(() => S.spearman(LONG.lx, LONG.ly));
  assert.ok(Math.abs(k20.result - R.long.kendall) <= 1e-13);
  assert.ok(Math.abs(k20t.result - R.long.kendall_ties) <= 1e-13);
  assert.ok(k20.ms < 500, `kendall n = 20 000: ${k20.ms.toFixed(1)} ms`);
  assert.ok(k20t.ms < 500, `kendall con empates n = 20 000: ${k20t.ms.toFixed(1)} ms`);
  assert.ok(rc20.ms < 200, `rollingCorr n = 20 000: ${rc20.ms.toFixed(1)} ms`);
  assert.ok(kde20.ms < 500, `kde n = 20 000: ${kde20.ms.toFixed(1)} ms`);

  // Tamaños mayores: kendall n = 30 000, kde y rollingCorr n = 100 000.
  const N = 100000;
  const bx = gauss12(7, N);
  const e = gauss12(8, N);
  const by = Float64Array.from(bx, (v, i) => 0.5 * v + e[i]);
  const k30 = bestTime(() => S.kendall(bx.subarray(0, 30000), by.subarray(0, 30000)));
  const kde100 = bestTime(() => S.kde(bx));
  const rc100 = bestTime(() => S.rollingCorr(bx, by, 500));
  const cm = bestTime(() => S.corrMatrix([LONG.lx, LONG.ly, LONG.tx, LONG.ty, LONG.walk], 'kendall'), 1);
  assert.ok(k30.ms < 750, `kendall n = 30 000: ${k30.ms.toFixed(1)} ms`);
  assert.ok(kde100.ms < 1000, `kde n = 100 000: ${kde100.ms.toFixed(1)} ms`);
  assert.ok(rc100.ms < 500, `rollingCorr n = 100 000: ${rc100.ms.toFixed(1)} ms`);
  // tau ≈ (2/π)·asin(ρ) con ρ = 0,5/√1,25 para normales (aquí casi normales).
  assert.ok(Math.abs(k30.result - (2 / Math.PI) * Math.asin(0.5 / Math.sqrt(1.25))) < 0.01);
  // kde n = 100 000: integra 1 y se parece a la normal estándar en el centro.
  let area = 0;
  const kd = kde100.result;
  for (let i = 1; i < kd.x.length; i++) area += 0.5 * (kd.y[i] + kd.y[i - 1]) * (kd.x[i] - kd.x[i - 1]);
  assert.ok(Math.abs(area - 1) < 2e-3);
  assert.ok(Math.abs(Math.max(...kd.y) - 0.3989) < 0.01);
  // rollingCorr es O(n): quintuplicar n no puede multiplicar el tiempo por mucho más de 5.
  t.diagnostic(`tiempos (mejor de 3): kendall 20k ${k20.ms.toFixed(1)} ms · kendall 20k con empates ${k20t.ms.toFixed(1)} ms · ` +
    `kendall 30k ${k30.ms.toFixed(1)} ms · spearman 20k ${sp20.ms.toFixed(1)} ms · rollingCorr 20k (w = 250) ${rc20.ms.toFixed(2)} ms · ` +
    `rollingStd 20k ${rs20.ms.toFixed(2)} ms · rollingCorr 100k (w = 500) ${rc100.ms.toFixed(2)} ms · kde 20k ${kde20.ms.toFixed(2)} ms · ` +
    `kde 100k ${kde100.ms.toFixed(2)} ms · corrMatrix kendall 5 × 20k ${cm.ms.toFixed(1)} ms`);
});

test('rollingCorr y rollingStd escalan linealmente con n y no dependen de w', (t) => {
  const N = 200000;
  const a = gauss12(11, N);
  const b = gauss12(12, N);
  const small = bestTime(() => S.rollingCorr(a, b, 10));
  const big = bestTime(() => S.rollingCorr(a, b, 20000));
  // Coste por elemento independiente de la ventana: con una ventana 2 000 veces mayor un
  // algoritmo O(n·w) tardaría miles de veces más (decenas de segundos); aquí se admite
  // hasta 20 veces más 100 ms para absorber el ruido de una máquina cargada.
  assert.ok(big.ms < 20 * small.ms + 100, `w = 10: ${small.ms.toFixed(1)} ms, w = 20 000: ${big.ms.toFixed(1)} ms`);
  const sd = bestTime(() => S.rollingStd(a, 20000));
  assert.ok(sd.ms < 20 * small.ms + 100, `rollingStd w = 20 000: ${sd.ms.toFixed(1)} ms`);
  t.diagnostic(`rollingCorr n = 200 000: w = 10 → ${small.ms.toFixed(1)} ms, w = 20 000 → ${big.ms.toFixed(1)} ms`);
});

test('datos insuficientes: series vacías, de un dato o constantes devuelven NaN, no lanzan', () => {
  const E = new Float64Array(0);
  for (const f of ['mean', 'variance', 'std', 'min', 'max', 'median', 'mad', 'skewness', 'kurtosis']) {
    assert.ok(Number.isNaN(S[f](E)), `${f}([])`);
  }
  assert.equal(S.sum(E), 0);
  assert.ok(Number.isNaN(S.pearson(E, E)) && Number.isNaN(S.spearman(E, E)) && Number.isNaN(S.kendall(E, E)));
  assert.equal(S.rank(E).length, 0);
  assert.equal(S.cumsum(E).length, 0);
  assert.equal(S.logReturns(E).length, 0);
  assert.equal(S.standardize(E).length, 0);
  assert.equal(S.ecdf(E).x.length, 0);
  const de = S.describe(E);
  assert.equal(de.n, 0);
  for (const k of Object.keys(de)) if (k !== 'n') assert.ok(Number.isNaN(de[k]), `describe([]).${k}`);
  assert.ok(Number.isNaN(S.acf(E, 2)[1]));
  assert.ok(Number.isNaN(S.kde(E).bw));
  assert.deepEqual(S.corrMatrix([]), []);

  // Un solo dato.
  assert.ok(Number.isNaN(S.variance([5])));
  assert.equal(S.variance([5], 0), 0);
  assert.ok(Number.isNaN(S.std([5])) && Number.isNaN(S.skewness([5])) && Number.isNaN(S.kurtosis([5])));
  assert.equal(S.median([5]), 5);
  const d1 = S.describe([5]);
  assert.equal(d1.mean, 5);
  assert.equal(d1.p1, 5);
  assert.equal(d1.p99, 5);
  assert.ok(Number.isNaN(d1.std));
  assert.ok(S.kde([5], { points: 5 }).y.every((v) => v > 0));

  // Serie constante: varianza 0 exacta, forma y correlaciones indefinidas (como scipy).
  assert.equal(S.variance([0.1, 0.1, 0.1]), 0);
  assert.ok(Number.isNaN(S.skewness([0.1, 0.1, 0.1])) && Number.isNaN(S.kurtosis([2, 2, 2, 2])));
  assert.ok(Number.isNaN(S.pearson([1, 1, 1], [1, 2, 3])));
  assert.ok(Number.isNaN(S.spearman([1, 1, 1], [1, 2, 3])));
  assert.ok(Number.isNaN(S.kendall([1, 1, 1], [1, 2, 3])));
  assert.deepEqual(Array.from(S.acf([3, 3, 3, 3], 2), (v) => Number.isNaN(v)), [false, true, true]);
  assert.ok(Number.isNaN(S.ccf([3, 3, 3], [1, 2, 3], 1).values[1]));
});

test('argumentos incoherentes: Error con err.code', () => {
  throwsCode(() => S.rollingMean([1, 2], 0), 'ARGUMENT');
  throwsCode(() => S.rollingStd([1, 2], 1.5), 'ARGUMENT');
  throwsCode(() => S.rollingCorr([1, 2], [1, 2], -1), 'ARGUMENT');
  throwsCode(() => S.rollingCorr([1, 2], [1], 2), 'DIMENSION');
  throwsCode(() => S.pearson([1], [1, 2]), 'DIMENSION');
  throwsCode(() => S.spearman([1], [1, 2]), 'DIMENSION');
  throwsCode(() => S.kendall([1], [1, 2]), 'DIMENSION');
  throwsCode(() => S.covariance([1], [1, 2]), 'DIMENSION');
  throwsCode(() => S.ccf([1, 2], [1], 1), 'DIMENSION');
  throwsCode(() => S.acf([1, 2], -1), 'ARGUMENT');
  throwsCode(() => S.autocov([1, 2], 0.5), 'ARGUMENT');
  throwsCode(() => S.diff([1, 2], 0), 'ARGUMENT');
  throwsCode(() => S.ewmaVariance([1], 1), 'ARGUMENT');
  throwsCode(() => S.ewmaVariance([1], 0.9, { init: 'x' }), 'ARGUMENT');
  throwsCode(() => S.histogram([1], { bins: 0 }), 'ARGUMENT');
  throwsCode(() => S.histogram([1], { bins: 'x' }), 'ARGUMENT');
  throwsCode(() => S.histogram([1], { range: [2, 1] }), 'ARGUMENT');
  throwsCode(() => S.kde([1, 2], { points: 1 }), 'ARGUMENT');
  throwsCode(() => S.kde([1, 2], { bw: -1 }), 'ARGUMENT');
  throwsCode(() => S.kde([1, 2], { bw: 'x' }), 'ARGUMENT');
  throwsCode(() => S.corrMatrix([[1, 2], [2, 1]], 'x'), 'ARGUMENT');
  throwsCode(() => S.corrMatrix([[1, 2], [2]]), 'DIMENSION');
  throwsCode(() => S.covMatrix([[1, 2], [2]]), 'DIMENSION');
});

test('las funciones no modifican sus argumentos y aceptan number[] igual que Float64Array', () => {
  const x = Array.from(D.x.subarray(0, 60));
  const y = Array.from(D.y.subarray(0, 60));
  const x0 = x.slice();
  const y0 = y.slice();
  const tx = Float64Array.from(x);
  const ty = Float64Array.from(y);
  const calls = {
    sum: (a) => S.sum(a), mean: (a) => S.mean(a), variance: (a) => S.variance(a), std: (a) => S.std(a),
    min: (a) => S.min(a), max: (a) => S.max(a), median: (a) => S.median(a), mad: (a) => S.mad(a),
    skewness: (a) => S.skewness(a), kurtosis: (a) => S.kurtosis(a), standardize: (a) => S.standardize(a),
    describe: (a) => S.describe(a), sortedCopy: (a) => S.sortedCopy(a), quantiles: (a) => S.quantiles(a, [0.1, 0.9]),
    ecdf: (a) => S.ecdf(a), cumsum: (a) => S.cumsum(a), diff: (a) => S.diff(a), logReturns: (a) => S.logReturns(a),
    simpleReturns: (a) => S.simpleReturns(a), autocov: (a) => S.autocov(a, 5), acf: (a) => S.acf(a, 5),
    pacf: (a) => S.pacf(a, 5), rank: (a) => S.rank(a), histogram: (a) => S.histogram(a), kde: (a) => S.kde(a, { points: 20 }),
    rollingMean: (a) => S.rollingMean(a, 7), rollingStd: (a) => S.rollingStd(a, 7), ewmaVariance: (a) => S.ewmaVariance(a),
    ccf: (a, b) => S.ccf(a, b, 4), pearson: (a, b) => S.pearson(a, b), spearman: (a, b) => S.spearman(a, b),
    kendall: (a, b) => S.kendall(a, b), covariance: (a, b) => S.covariance(a, b), rollingCorr: (a, b) => S.rollingCorr(a, b, 7),
    corrMatrix: (a, b) => S.corrMatrix([a, b], 'spearman'), covMatrix: (a, b) => S.covMatrix([a, b]),
  };
  for (const [name, fn] of Object.entries(calls)) {
    const fromArray = fn(x, y);
    const fromTyped = fn(tx, ty);
    assert.deepEqual(fromArray, fromTyped, `${name}: number[] y Float64Array deben dar lo mismo`);
    assert.deepEqual(x, x0, `${name} modificó x`);
    assert.deepEqual(y, y0, `${name} modificó y`);
  }
  // Salidas vectoriales en Float64Array.
  for (const name of ['standardize', 'sortedCopy', 'cumsum', 'diff', 'logReturns', 'simpleReturns', 'autocov', 'acf', 'pacf', 'rank', 'rollingMean', 'rollingStd', 'ewmaVariance', 'rollingCorr', 'quantiles']) {
    assert.ok(calls[name](x, y) instanceof Float64Array, `${name} debe devolver Float64Array`);
  }
});

test('contrato del módulo: exportaciones, sin dependencias, sin Math.random ni Date.now', () => {
  const required = ['finiteOnly', 'sum', 'mean', 'variance', 'std', 'min', 'max', 'median', 'skewness', 'kurtosis',
    'sortedCopy', 'quantile', 'quantiles', 'cumsum', 'diff', 'logReturns', 'simpleReturns', 'autocov', 'acf', 'pacf',
    'ccf', 'rank', 'pearson', 'spearman', 'kendall', 'corrMatrix', 'covMatrix', 'histogram', 'kde', 'ecdf',
    'rollingMean', 'rollingStd', 'rollingCorr', 'ewmaVariance', 'describe', 'standardize'];
  const extra = ['argsort', 'covariance', 'mad', 'ecdfAt', 'pacfFromAcf'];
  for (const name of [...required, ...extra]) assert.equal(typeof S[name], 'function', `falta la exportación ${name}`);
  assert.deepEqual(Object.keys(S).sort(), [...required, ...extra].sort());
  const src = readFileSync(new URL('../../app/src/engine/core/stats.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  for (const spec of imports) assert.equal(spec, './linalg.js', `stats.js solo puede importar linalg.js (importa ${spec})`);
  for (const banned of ['Math.random', 'Date.now', 'document.', 'window.', 'globalThis', 'require(']) {
    assert.ok(!src.includes(banned), `stats.js no debe usar ${banned}`);
  }
});
