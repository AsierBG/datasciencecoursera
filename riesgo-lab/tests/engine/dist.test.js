// Tests de core/dist.js frente a tests/reference/core_a.json (scipy.stats, numpy.quantile).
// Ejecutar desde riesgo-lab/:  node --test tests/engine/dist.test.js
//
// Tolerancias (error relativo salvo que se diga otra cosa):
//   pdf / logPdf / cdf   1e-10  (suelo absoluto 1e-300; logPdf con suelo absoluto 1e-12)
//   quantile             1e-9
//   media / varianza     1e-12
//   ajustes MLE          parámetros a 1e-6 del óptimo pulido en Python; a 2e-3 del `.fit` de
//                        scipy tal cual sale (que para con xtol = 1e-4); logLik a 1e-8 relativo
//   KS                   estadístico a 1e-10; p-valor asintótico a 1e-9 de scipy.special.kolmogorov
//                        con la misma λ, y a 0,02 absoluto del p-valor exacto de scipy.stats.kstest
//   muestreo             momentos dentro de 4–5 errores típicos con 200 000 tiradas

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as D from '../../app/src/engine/core/dist.js';
import { createRng } from '../../app/src/engine/core/rng.js';

const REF = JSON.parse(readFileSync(new URL('../reference/core_a.json', import.meta.url), 'utf8')).dist;
const num = (v) => (v === 'inf' ? Infinity : v === '-inf' ? -Infinity : v === null ? NaN : v);

function relErr(got, want, abs = 0) {
  if (Number.isNaN(want)) return Number.isNaN(got) ? 0 : Infinity;
  if (got === want) return 0;
  if (!Number.isFinite(want) || !Number.isFinite(got)) return Infinity;
  const d = Math.abs(got - want);
  if (d <= abs) return 0;
  return d / Math.abs(want);
}

/**
 * Holgura por condicionamiento: cuánto cambia fn si x se mueve 8 ulp. Junto a un extremo no
 * nulo del soporte (p. ej. la triangular en a + 7e-12 con a = −5) el propio x solo lleva unos
 * pocos dígitos de la distancia al extremo, y ese error no es de la implementación.
 */
function cond(fn, x) {
  const dx = 8 * 2.220446049250313e-16 * Math.abs(x);
  const a = fn(x + dx);
  const b = fn(x - dx);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) : 0;
}

const specLabel = (spec) => `${spec.dist}(${Object.entries(spec.params).map(([k, v]) => `${k}=${v}`).join(', ')})`;

// ───────────────────────── pdf / cdf / quantile frente a scipy ─────────────────────────

test('pdf, logPdf, cdf, quantile, media y varianza frente a scipy.stats', (t) => {
  const worst = { pdf: 0, logPdf: 0, cdf: 0, quantile: 0 };
  const where = {};
  const note = (kind, e, label, x) => { if (e > worst[kind]) { worst[kind] = e; where[kind] = `${label} en ${x}`; } };
  for (const c of REF.cases) {
    const d = D.fromSpec(c.spec);
    const label = specLabel(c.spec);
    assert.equal(d.discrete, c.discrete, label);
    for (let i = 0; i < c.x.length; i++) {
      const x = num(c.x[i]);
      const pdf = num(c.pdf[i]);
      const logpdf = num(c.logpdf[i]);
      const cdf = num(c.cdf[i]);
      const ePdf = relErr(d.pdf(x), pdf, 1e-300 + cond(d.pdf, x));
      const eLog = relErr(d.logPdf(x), logpdf, 1e-12 + cond(d.logPdf, x));
      const eCdf = relErr(d.cdf(x), cdf, 1e-300 + cond(d.cdf, x));
      note('pdf', ePdf, label, x);
      note('logPdf', eLog, label, x);
      note('cdf', eCdf, label, x);
      assert.ok(ePdf <= 1e-10, `${label}: pdf(${x}) = ${d.pdf(x)}, scipy ${pdf}`);
      assert.ok(eLog <= 1e-10, `${label}: logPdf(${x}) = ${d.logPdf(x)}, scipy ${logpdf}`);
      assert.ok(eCdf <= 1e-10, `${label}: cdf(${x}) = ${d.cdf(x)}, scipy ${cdf}`);
    }
    for (let i = 0; i < c.p.length; i++) {
      const p = c.p[i];
      const want = num(c.ppf[i]);
      const got = d.quantile(p);
      const e = relErr(got, want, 1e-300);
      note('quantile', e, label, p);
      assert.ok(e <= 1e-9, `${label}: quantile(${p}) = ${got}, scipy ${want}`);
    }
    // con nu ≤ 1 la media de la t no existe: aquí NaN, scipy devuelve inf
    const meanRef = c.spec.dist === 't' && c.spec.params.nu <= 1 ? NaN : num(c.mean);
    assert.ok(relErr(d.mean, meanRef, 1e-15) <= 1e-12, `${label}: media ${d.mean}, scipy ${c.mean}`);
    assert.ok(relErr(d.variance, num(c.var), 1e-15) <= 1e-12, `${label}: varianza ${d.variance}, scipy ${c.var}`);
  }
  t.diagnostic(`${REF.cases.length} distribuciones. Peor error relativo: ` +
    Object.keys(worst).map((k) => `${k} ${worst[k].toExponential(2)} (${where[k] ?? '—'})`).join(' · '));
});

test('ida y vuelta quantile(cdf(x)) y cdf(quantile(p)) en las continuas', (t) => {
  let worstQ = 0;
  let worstP = 0;
  for (const c of REF.cases) {
    if (c.discrete) continue;
    const d = D.fromSpec(c.spec);
    const label = specLabel(c.spec);
    for (const p of [1e-10, 1e-6, 1e-3, 0.02, 0.2, 0.5, 0.8, 0.98, 0.999, 1 - 1e-6]) {
      const x = d.quantile(p);
      const back = d.cdf(x);
      const e = Math.max(0, Math.abs(back - p) - cond(d.cdf, x)) / Math.min(p, 1 - p);
      // la cola superior solo puede representarse con error absoluto ~1e-16 en p
      const tolP = p > 0.5 ? 1e-9 + 3e-16 / (1 - p) : 1e-9;
      worstP = Math.max(worstP, p > 0.5 ? 0 : e);
      assert.ok(e <= tolP, `${label}: cdf(quantile(${p})) = ${back}`);
      // y al revés, solo donde la cdf no ha perdido la información (p ≤ 0,5)
      if (p <= 0.5 && Number.isFinite(x) && x !== 0) {
        const x2 = d.quantile(back);
        const eq = Math.max(0, Math.abs(x2 - x) - 16 * 2.220446049250313e-16 * Math.abs(x)) / Math.abs(x);
        worstQ = Math.max(worstQ, eq);
        assert.ok(eq <= 1e-9, `${label}: quantile(cdf(${x})) = ${x2}`);
      }
    }
    // extremos y fuera de dominio
    assert.equal(d.quantile(0), d.support[0], `${label}: quantile(0)`);
    assert.equal(d.quantile(1), d.support[1], `${label}: quantile(1)`);
    for (const bad of [-0.1, 1.1, NaN]) assert.ok(Number.isNaN(d.quantile(bad)), `${label}: quantile(${bad})`);
    assert.ok(Number.isNaN(d.cdf(NaN)) && Number.isNaN(d.pdf(NaN)), `${label}: NaN`);
    assert.equal(d.cdf(-Infinity), 0);
    assert.equal(d.cdf(Infinity), 1);
    // la densidad integra la cdf: derivada numérica en la mediana
    for (const pc of [0.37, 0.61, 0.83]) {      // lejos de los picos de las triangulares
      const xc = d.quantile(pc);
      const h = 1e-4 * (d.quantile(0.75) - d.quantile(0.25));
      const numDer = (d.cdf(xc + h) - d.cdf(xc - h)) / (2 * h);
      assert.ok(Math.abs(numDer - d.pdf(xc)) <= 1e-6 * d.pdf(xc), `${label}: pdf ≠ d(cdf)/dx en el cuantil ${pc}`);
    }
  }
  t.diagnostic(`peor error relativo: cdf(quantile(p)) ${worstP.toExponential(2)} (p ≤ 0,5) · quantile(cdf(x)) ${worstQ.toExponential(2)}`);
});

test('stdT: varianza 1 y relación con tInv', () => {
  for (const nu of [2.1, 3, 5, 8, 30]) {
    const d = D.stdT(nu);
    assert.equal(d.variance, 1);
    assert.equal(d.mean, 0);
    assert.deepEqual(d.params, { nu });
    const tt = D.studentT(nu);
    const s = Math.sqrt((nu - 2) / nu);
    for (const p of [0.001, 0.05, 0.3, 0.5, 0.9, 0.9999]) {
      assert.equal(d.quantile(p), tt.quantile(p) * s);
      assert.ok(Math.abs(d.cdf(d.quantile(p)) - p) < 1e-13);
    }
    // varianza por integración numérica de x²·pdf (regla del trapecio en el cuantil)
    let acc = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) { const q = d.quantile((i + 0.5) / N); acc += q * q; }
    if (nu >= 5) assert.ok(Math.abs(acc / N - 1) < 0.02, `nu=${nu}: ${acc / N}`);
  }
  assert.throws(() => D.stdT(2), /mayor que 2/);
  assert.throws(() => D.stdT(1.5), /mayor que 2/);
});

test('discretas: semántica de pmf, cdf y cuantil (menor n con cdf(n) ≥ p)', () => {
  for (const lambda of [0.05, 0.3, 1, 4, 25, 800]) {
    const d = D.poisson(lambda);
    assert.equal(d.discrete, true);
    assert.equal(d.pdf(1.5), 0);
    assert.equal(d.pdf(-1), 0);
    assert.equal(d.logPdf(2.5), -Infinity);
    assert.equal(d.cdf(-0.5), 0);
    assert.equal(d.cdf(3.9), d.cdf(3));
    assert.equal(d.quantile(0), 0);
    assert.equal(d.quantile(1), Infinity);
    for (const p of [1e-12, 1e-5, 0.01, 0.2, 0.5, 0.77, 0.99, 1 - 1e-9]) {
      const n = d.quantile(p);
      assert.ok(Number.isInteger(n) && n >= 0);
      assert.ok(d.cdf(n) >= p, `λ=${lambda}: cdf(${n}) < ${p}`);
      if (n > 0) assert.ok(d.cdf(n - 1) < p, `λ=${lambda}: ${n} no es el menor`);
    }
    // justo en los escalones de la cdf
    for (let k = 0; k < 6; k++) {
      const c = d.cdf(k);
      if (c > 0 && c < 1 && (k === 0 || c > d.cdf(k - 1))) assert.equal(d.quantile(c), k);
    }
  }
  assert.equal(D.poisson(0).quantile(0.99), 0);
  assert.equal(D.poisson(0).pdf(0), 1);
  const b = D.bernoulli(0.3);
  assert.equal(b.pdf(0), 0.7);
  assert.equal(b.pdf(1), 0.3);
  assert.equal(b.pdf(0.5), 0);
  assert.equal(b.cdf(-1), 0);
  assert.equal(b.cdf(0), 0.7);
  assert.equal(b.cdf(0.99), 0.7);
  assert.equal(b.cdf(1), 1);
  assert.equal(b.quantile(0), 0);
  assert.equal(b.quantile(0.7), 0);
  assert.equal(b.quantile(0.7000001), 1);
  assert.equal(b.quantile(1), 1);
  assert.equal(b.mean, 0.3);
  assert.ok(Math.abs(b.variance - 0.21) < 1e-16);
  assert.equal(D.bernoulli(0).quantile(1), 0);
  assert.equal(D.bernoulli(1).quantile(1e-12), 1);
});

// ───────────────────────── empírica ─────────────────────────

test('empirical: cuantil idéntico a numpy.quantile (lineal), cdf inversa, momentos', (t) => {
  let identical = 0;
  let total = 0;
  for (const e of REF.empirical) {
    const d = D.empirical(e.sample);
    const n = e.sample.length;
    // copia ordenada, sin tocar el original
    assert.ok(d.params.sample instanceof Float64Array);
    assert.equal(d.params.sample.length, n);
    for (let i = 1; i < n; i++) assert.ok(d.params.sample[i - 1] <= d.params.sample[i]);
    for (let i = 0; i < e.p.length; i++) {
      const got = d.quantile(e.p[i]);
      total++;
      if (got === e.q[i]) identical++;
      assert.ok(Math.abs(got - e.q[i]) <= 4e-16 * Math.max(1, Math.abs(e.q[i])), `n=${n}: quantile(${e.p[i]}) = ${got}, numpy ${e.q[i]}`);
    }
    assert.ok(Math.abs(d.mean - e.mean) <= 1e-12 * Math.max(1, Math.abs(e.mean)));
    assert.ok(Math.abs(d.variance - e.var) <= 1e-11 * Math.max(1, Math.abs(e.var)));
    assert.equal(d.quantile(0), d.support[0]);
    assert.equal(d.quantile(1), d.support[1]);
    assert.equal(d.cdf(d.support[0] - 1), 0);
    assert.equal(d.cdf(d.support[1] + 1), 1);
    if (n > 1) {
      for (const p of [0.001, 0.1, 0.37, 0.5, 0.731, 0.95, 0.999]) {
        const x = d.quantile(p);
        // con empates el cuantil es constante en un tramo: cdf devuelve su extremo derecho
        assert.ok(d.cdf(x) >= p - 1e-12, `n=${n}: cdf(quantile(${p}))`);
        assert.ok(Math.abs(d.quantile(d.cdf(x)) - x) <= 1e-12 * Math.max(1, Math.abs(x)));
      }
      // monótona
      let prev = -1;
      const lo = d.support[0];
      const hi = d.support[1];
      for (let i = 0; i <= 200; i++) {
        const v = d.cdf(lo + (hi - lo) * i / 200);
        assert.ok(v >= prev);
        prev = v;
      }
    }
  }
  t.diagnostic(`cuantiles idénticos bit a bit a numpy.quantile: ${identical} de ${total}`);
  assert.equal(identical, total);
  // la muestra original no se modifica
  const raw = [3, 1, 2];
  D.empirical(raw);
  assert.deepEqual(raw, [3, 1, 2]);
  assert.throws(() => D.empirical([]), /vacía/);
  assert.throws(() => D.empirical([1, NaN, 2]), /no finito/);
  assert.throws(() => D.empirical(null), /array/);
});

// ───────────────────────── fromSpec, catálogo y momentos ─────────────────────────

test('fromSpec: construye todas las distribuciones y da errores claros en castellano', () => {
  const ok = [
    ['normal', { mu: 1, sigma: 2 }], ['lognormal', { mu: 0, sigma: 0.5 }], ['t', { nu: 4 }], ['t', { nu: 4, loc: 1, scale: 3 }],
    ['uniform', { a: 0, b: 2 }], ['triangular', { a: 0, c: 1, b: 4 }], ['pert', { a: 0, m: 1, b: 4 }],
    ['pert', { a: 0, m: 1, b: 4, lambda: 6 }], ['gamma', { k: 2, theta: 3 }], ['beta', { a: 2, b: 3 }],
    ['beta', { a: 2, b: 3, lo: -1, hi: 5 }], ['weibull', { k: 1.5, lambda: 2 }], ['exponential', { rate: 0.5 }],
    ['poisson', { lambda: 3 }], ['bernoulli', { p: 0.2 }], ['empirical', { sample: [1, 5, 2] }],
    ['stdT', { nu: 5 }], ['chi2', { k: 3 }], ['f', { d1: 3, d2: 9 }],
  ];
  for (const [dist, params] of ok) {
    const d = D.fromSpec({ dist, params });
    assert.equal(d.name, dist);
    for (const k of ['pdf', 'logPdf', 'cdf', 'quantile', 'sample']) assert.equal(typeof d[k], 'function', `${dist}.${k}`);
    assert.equal(typeof d.mean, 'number');
    assert.equal(typeof d.variance, 'number');
    // los parámetros devueltos reconstruyen la misma distribución
    const d2 = D.fromSpec({ dist: d.name, params: d.params });
    assert.equal(d2.quantile(0.3), d.quantile(0.3));
  }
  // valores por defecto
  assert.deepEqual(D.fromSpec({ dist: 't', params: { nu: 4 } }).params, { nu: 4, loc: 0, scale: 1 });
  assert.deepEqual(D.fromSpec({ dist: 'pert', params: { a: 0, m: 1, b: 4 } }).params, { a: 0, m: 1, b: 4, lambda: 4 });
  assert.deepEqual(D.fromSpec({ dist: 'beta', params: { a: 2, b: 3 } }).params, { a: 2, b: 3, lo: 0, hi: 1 });

  const bad = [
    [{ dist: 'normal', params: { mu: 0, sigma: 0 } }, /sigma.*mayor que 0/],
    [{ dist: 'normal', params: { mu: 0, sigma: -1 } }, /sigma.*mayor que 0/],
    [{ dist: 'normal', params: { sigma: 1 } }, /falta el parámetro «mu»/],
    [{ dist: 'pert', params: { a: 0, b: 1 } }, /falta el parámetro «m»/],
    [{ dist: 'empirical', params: {} }, /falta el parámetro «sample»/],
    [{ dist: 'normal', params: { mu: '3', sigma: 1 } }, /«mu».*número finito/],
    [{ dist: 'lognormal', params: { mu: NaN, sigma: 1 } }, /«mu».*número finito/],
    [{ dist: 't', params: { nu: 0 } }, /«nu».*mayor que 0/],
    [{ dist: 't', params: { nu: 3, scale: 0 } }, /«scale».*mayor que 0/],
    [{ dist: 'stdT', params: { nu: 2 } }, /mayor que 2/],
    [{ dist: 'uniform', params: { a: 2, b: 2 } }, /mínimo.*menor que el máximo/],
    [{ dist: 'triangular', params: { a: 0, c: 5, b: 4 } }, /moda.*entre el mínimo y el máximo/],
    [{ dist: 'triangular', params: { a: 4, c: 4, b: 4 } }, /mínimo.*menor que el máximo/],
    [{ dist: 'pert', params: { a: 0, m: -1, b: 4 } }, /más probable.*entre el mínimo y el máximo/],
    [{ dist: 'gamma', params: { k: -2, theta: 1 } }, /«k».*mayor que 0/],
    [{ dist: 'beta', params: { a: 1, b: 1, lo: 3, hi: 1 } }, /«lo».*menor que.*«hi»/],
    [{ dist: 'weibull', params: { k: 1, lambda: Infinity } }, /«lambda».*número finito/],
    [{ dist: 'exponential', params: { rate: 0 } }, /«rate».*mayor que 0/],
    [{ dist: 'poisson', params: { lambda: -1 } }, /no puede ser negativa/],
    [{ dist: 'bernoulli', params: { p: 1.2 } }, /entre 0 y 1/],
    [{ dist: 'empirical', params: { sample: [] } }, /vacía/],
    [{ dist: 'cauchy', params: {} }, /Distribución desconocida: «cauchy»/],
    [{ dist: 'normal' }, /faltan los parámetros/],
    [null, /no válida/],
    [{ dist: 'constructor', params: {} }, /Distribución desconocida/],
  ];
  for (const [spec, re] of bad) assert.throws(() => D.fromSpec(spec), re, JSON.stringify(spec));
});

test('DIST_CATALOG: metadatos completos y coherentes con fromSpec', () => {
  const expected = ['normal', 'lognormal', 't', 'uniform', 'triangular', 'pert', 'gamma', 'beta', 'weibull',
    'exponential', 'poisson', 'bernoulli'];
  assert.deepEqual(D.DIST_CATALOG.map((e) => e.id).sort(), [...expected].sort());
  for (const e of D.DIST_CATALOG) {
    assert.ok(typeof e.name === 'string' && e.name.length > 0);
    assert.ok(typeof e.description === 'string' && e.description.length > 20 && e.description.trim().endsWith('.'));
    assert.equal(typeof e.discrete, 'boolean');
    assert.ok(typeof e.support === 'string' && e.support.length > 0);
    assert.ok(Array.isArray(e.params) && e.params.length > 0);
    const params = {};
    for (const p of e.params) {
      for (const k of ['key', 'label', 'default', 'min', 'max', 'step']) assert.ok(k in p, `${e.id}.${p.key ?? '?'}: falta ${k}`);
      assert.ok(typeof p.label === 'string' && p.label.length > 0);
      assert.ok(typeof p.default === 'number' && Number.isFinite(p.default));
      assert.ok(p.step > 0);
      if (p.min !== null) assert.ok(p.minExclusive ? p.default > p.min : p.default >= p.min, `${e.id}.${p.key}`);
      if (p.max !== null) assert.ok(p.default <= p.max);
      params[p.key] = p.default;
    }
    // los valores por defecto construyen una distribución válida, con las mismas claves
    const d = D.fromSpec({ dist: e.id, params });
    assert.equal(d.discrete, e.discrete);
    assert.deepEqual(Object.keys(d.params).sort(), Object.keys(params).sort(), e.id);
    assert.ok(Number.isFinite(d.quantile(0.5)));
  }
});

test('lognormalFromMoments, gammaFromMoments, betaFromMoments', () => {
  const ln = D.lognormalFromMoments(50, 12);
  assert.equal(ln.name, 'lognormal');
  assert.ok(Math.abs(ln.mean - 50) < 1e-12 && Math.abs(Math.sqrt(ln.variance) - 12) < 1e-12);
  const g = D.gammaFromMoments(7, 2.5);
  assert.equal(g.name, 'gamma');
  assert.ok(Math.abs(g.mean - 7) < 1e-13 && Math.abs(Math.sqrt(g.variance) - 2.5) < 1e-13);
  const b = D.betaFromMoments(0.3, 0.1);
  assert.equal(b.name, 'beta');
  assert.ok(Math.abs(b.mean - 0.3) < 1e-14 && Math.abs(Math.sqrt(b.variance) - 0.1) < 1e-14);
  const b2 = D.betaFromMoments(40, 5, 10, 60);
  assert.deepEqual(b2.support, [10, 60]);
  assert.ok(Math.abs(b2.mean - 40) < 1e-12 && Math.abs(Math.sqrt(b2.variance) - 5) < 1e-12);
  assert.throws(() => D.betaFromMoments(0.5, 0.6), /desviación típica debe ser menor que/);
  assert.throws(() => D.betaFromMoments(1.5, 0.1), /media debe estar estrictamente entre/);
  assert.throws(() => D.lognormalFromMoments(-1, 1), /mayor que 0/);
  assert.throws(() => D.gammaFromMoments(1, 0), /mayor que 0/);
});

// ───────────────────────── ajustes por máxima verosimilitud ─────────────────────────

test('fitDist frente a scipy.stats.<dist>.fit en muestras con semilla', (t) => {
  const lines = [];
  for (const f of REF.fits) {
    const r = D.fitDist(f.name, f.x);
    const label = `${f.name} (n = ${f.x.length})`;
    assert.equal(r.ok, true, `${label}: ${r.reason}`);
    assert.equal(r.name, f.name);
    assert.equal(r.nParams, f.nParams);
    assert.equal(r.n, f.x.length);
    let worst = 0;
    if (f.name === 'triangular') {
      // verosimilitud no suave (la moda cae en un dato): se exige una verosimilitud al menos tan
      // buena como la mejor encontrada en Python con 5 arranques, y mejor que la de scipy.fit
      assert.ok(r.logLik >= f.logLik - 1e-6 * Math.abs(f.logLik), `${label}: logLik ${r.logLik} < ${f.logLik}`);
      assert.ok(r.logLik >= num(f.logLik_scipy_fit) - 1e-9, `${label}: peor que scipy.fit`);
      const range = f.params.b - f.params.a;
      for (const k of ['a', 'c', 'b']) worst = Math.max(worst, Math.abs(r.params[k] - f.params[k]) / range);
      assert.ok(worst < 2e-2, `${label}: parámetros lejos del óptimo de referencia (${worst})`);
      lines.push(`${label}: logLik ${r.logLik.toFixed(6)} (Python ${f.logLik.toFixed(6)}, scipy.fit ${num(f.logLik_scipy_fit).toFixed(6)})`);
    } else {
      for (const k of Object.keys(f.params)) {
        // la posición se compara en unidades de la escala (puede valer casi 0)
        const scale = (k === 'loc' || k === 'mu') ? (f.params.scale ?? f.params.sigma ?? 1) : Math.abs(f.params[k]);
        const e = Math.abs(r.params[k] - f.params[k]) / scale;
        worst = Math.max(worst, e);
        assert.ok(e <= 1e-6, `${label}: ${k} = ${r.params[k]}, referencia ${f.params[k]} (error ${e})`);
      }
      let rawNote = '';
      if (f.scipy_raw) {
        // `.fit` de scipy tal cual: nunca debe dar más verosimilitud que el ajuste de aquí…
        const llRaw = num(f.logLik_scipy_fit);
        assert.ok(r.logLik >= llRaw - 1e-7 * Math.abs(llRaw), `${label}: logLik ${r.logLik} < scipy.fit ${llRaw}`);
        // …y cuando scipy sí llegó al óptimo, los parámetros coinciden a 2e-3
        let eRaw = 0;
        for (const k of Object.keys(f.scipy_raw)) {
          const scale = k === 'loc' ? f.params.scale : Math.abs(f.scipy_raw[k]);
          eRaw = Math.max(eRaw, Math.abs(r.params[k] - f.scipy_raw[k]) / scale);
        }
        const scipyConverged = f.logLik - llRaw <= 1e-6;
        if (scipyConverged) assert.ok(eRaw <= 2e-3, `${label}: parámetros a ${eRaw} de scipy.fit`);
        rawNote = scipyConverged ? `, a ${eRaw.toExponential(1)} de scipy.fit`
          : `; scipy.fit se quedó ${(f.logLik - llRaw).toExponential(1)} unidades de logLik por debajo` +
            (f.scipy_raw.nu !== undefined ? ` (su nu = ${f.scipy_raw.nu.toFixed(3)})` : '');
      }
      assert.ok(Math.abs(r.logLik - f.logLik) <= 1e-8 * Math.abs(f.logLik), `${label}: logLik ${r.logLik} vs ${f.logLik}`);
      assert.ok(r.logLik >= f.logLik - 1e-7, `${label}: logLik por debajo del óptimo de referencia`);
      assert.ok(Math.abs(r.aic - f.aic) <= 1e-8 * Math.abs(f.aic));
      assert.ok(Math.abs(r.bic - f.bic) <= 1e-8 * Math.abs(f.bic));
      assert.ok(Math.abs(r.ks.stat - f.ks.stat) <= 1e-7, `${label}: KS ${r.ks.stat} vs ${f.ks.stat}`);
      // el p-valor asintótico (Stephens) frente al exacto de scipy
      assert.ok(Math.abs(r.ks.pValue - f.ks.pValue) <= 0.02, `${label}: p-valor KS ${r.ks.pValue} vs exacto ${f.ks.pValue}`);
      lines.push(`${label}: peor error relativo de parámetros ${worst.toExponential(1)}, ΔlogLik ${(r.logLik - f.logLik).toExponential(1)}${rawNote}`);
    }
    assert.equal(r.aic, 2 * r.nParams - 2 * r.logLik);
    assert.equal(r.bic, r.nParams * Math.log(r.n) - 2 * r.logLik);
    // los parámetros sirven directamente para fromSpec
    const d = D.fromSpec({ dist: r.name, params: r.params });
    assert.ok(Number.isFinite(d.quantile(0.5)));
  }
  for (const l of lines) t.diagnostic(l);
});

test('ksStatistic: estadístico exacto y p-valor asintótico', () => {
  for (const f of REF.fits) {
    if (f.name === 'triangular') continue;
    const d = D.fromSpec({ dist: f.name, params: f.params });
    const ks = D.ksStatistic(f.x, d.cdf);
    assert.ok(Math.abs(ks.stat - f.ks.stat) <= 1e-10, `${f.name}: D = ${ks.stat}, scipy ${f.ks.stat}`);
    assert.ok(ks.pValue >= 0 && ks.pValue <= 1);
    assert.ok(Math.abs(ks.pValue - f.ks.pValue) <= 0.02, `${f.name}: p = ${ks.pValue}, exacto ${f.ks.pValue}`);
  }
  // datos claramente de otra distribución → p-valor diminuto
  const x = Array.from({ length: 400 }, (_, i) => Math.exp(3 * (i + 0.5) / 400));
  assert.ok(D.ksStatistic(x, D.normal(0, 1).cdf).pValue < 1e-10);
  assert.ok(Number.isNaN(D.ksStatistic([], D.normal().cdf).stat));
});

test('fitDist: datos fuera del soporte, muestras degeneradas y nombres desconocidos', () => {
  const withNeg = [-1.2, 0.5, 2, 3.1, 0.7, 1.9, 2.2];
  for (const name of ['lognormal', 'gamma', 'weibull']) {
    const r = D.fitDist(name, withNeg);
    assert.equal(r.ok, false);
    assert.match(r.reason, /solo admite valores estrictamente positivos/);
    assert.equal(r.params, null);
    assert.equal(r.aic, Infinity);
    assert.equal(r.logLik, -Infinity);
  }
  assert.match(D.fitDist('exponential', withNeg).reason, /no negativos/);
  assert.match(D.fitDist('gamma', [0, 1, 2, 3]).reason, /estrictamente positivos/);
  assert.equal(D.fitDist('exponential', [0, 1, 2, 3]).ok, true);
  for (const name of D.FIT_DISTS) {
    assert.match(D.fitDist(name, [1, 2]).reason, /al menos 3 observaciones/);
    assert.match(D.fitDist(name, [4, 4, 4, 4]).reason, /Todos los valores son iguales/);
    assert.match(D.fitDist(name, [1, 2, NaN, 4]).reason, /no numérico o no finito/);
    assert.equal(D.fitDist(name, [1, 2, Infinity, 4]).ok, false);
  }
  assert.throws(() => D.fitDist('cauchy', [1, 2, 3]), /no se sabe ajustar/);
  assert.throws(() => D.fitDist('normal', null), /array/);
  // admite Float64Array y no modifica los datos
  const fa = Float64Array.from([3.1, 0.2, 1.4, 2.2, 0.9, 5.3, 1.1]);
  const copy = Float64Array.from(fa);
  for (const name of D.FIT_DISTS) {
    const r = D.fitDist(name, fa);
    assert.equal(r.ok, true, `${name}: ${r.reason}`);
    assert.ok(Number.isFinite(r.logLik), name);
  }
  assert.deepEqual(fa, copy);
});

test('fitAll: ordena por AIC y deja los fallidos al final', () => {
  const rng = createRng(7, 3);
  const g = D.gamma(3, 2);
  const x = Array.from({ length: 600 }, () => g.sample(rng));
  const all = D.fitAll(x);
  assert.equal(all.length, D.FIT_DISTS.length);
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].aic <= all[i].aic);
  assert.ok(all.every((r) => r.ok));
  // la gamma (o una vecina muy parecida) debe quedar entre las tres primeras
  assert.ok(all.slice(0, 3).some((r) => r.name === 'gamma'), all.map((r) => r.name).join(','));
  const sub = D.fitAll(x, ['normal', 'gamma']);
  assert.deepEqual(sub.map((r) => r.name), ['gamma', 'normal']);
  // con negativos: las de soporte positivo fallan y van al final
  const n = D.normal(0, 1);
  const y = Array.from({ length: 300 }, () => n.sample(rng));
  const res = D.fitAll(y);
  const firstFail = res.findIndex((r) => !r.ok);
  assert.ok(firstFail > 0);
  assert.ok(res.slice(firstFail).every((r) => !r.ok && r.aic === Infinity));
  assert.deepEqual(res.filter((r) => !r.ok).map((r) => r.name).sort(), ['exponential', 'gamma', 'lognormal', 'weibull']);
  assert.ok(['normal', 't'].includes(res[0].name), res[0].name);
});

test('fitDist t: recupera los parámetros y no depende de las unidades', () => {
  const rng = createRng(2024, 11);
  const d = D.studentT(5, 0, 1);
  const z = Array.from({ length: 3000 }, () => d.sample(rng));
  const r1 = D.fitDist('t', z);
  assert.ok(r1.ok);
  assert.ok(Math.abs(r1.params.nu - 5) < 1.2, `nu = ${r1.params.nu}`);
  assert.ok(Math.abs(r1.params.loc) < 0.08 && Math.abs(r1.params.scale - 1) < 0.08);
  // mismas observaciones en otras unidades: x = 1e-4·z + 250
  const r2 = D.fitDist('t', z.map((v) => 1e-4 * v + 250));
  assert.ok(Math.abs(r2.params.nu - r1.params.nu) <= 1e-4 * r1.params.nu, `${r2.params.nu} vs ${r1.params.nu}`);
  assert.ok(Math.abs(r2.params.scale - 1e-4 * r1.params.scale) <= 1e-9);
  assert.ok(Math.abs(r2.params.loc - (250 + 1e-4 * r1.params.loc)) <= 1e-8);
  // datos normales: nu grande (colas no pesadas) y verosimilitud ≥ la de la normal
  const nd = D.normal(0, 1);
  const g = Array.from({ length: 2000 }, () => nd.sample(rng));
  const rt = D.fitDist('t', g);
  const rn = D.fitDist('normal', g);
  assert.ok(rt.params.nu > 15, `nu = ${rt.params.nu}`);
  assert.ok(rt.logLik >= rn.logLik - 1e-6);
});

// ───────────────────────── muestreo ─────────────────────────

test('sample(rng): momentos y cuantiles de 200 000 tiradas con core/rng.js', (t) => {
  const N = 200000;
  const specs = [
    ['normal', { mu: -2, sigma: 3 }], ['lognormal', { mu: 0.5, sigma: 0.4 }], ['t', { nu: 6, loc: 1, scale: 2 }],
    ['stdT', { nu: 5 }], ['uniform', { a: -1, b: 4 }], ['triangular', { a: 0, c: 1, b: 5 }],
    ['pert', { a: 10, m: 14, b: 30, lambda: 4 }], ['beta', { a: 2, b: 5, lo: 0, hi: 1 }], ['beta', { a: 0.5, b: 0.7, lo: -2, hi: 3 }],
    ['gamma', { k: 2.5, theta: 1.5 }], ['gamma', { k: 0.4, theta: 2 }], ['weibull', { k: 1.7, lambda: 3 }],
    ['exponential', { rate: 0.25 }], ['chi2', { k: 4 }], ['f', { d1: 5, d2: 12 }], ['poisson', { lambda: 0.3 }],
    ['poisson', { lambda: 37.5 }], ['bernoulli', { p: 0.15 }],
    ['empirical', { sample: [1, 2, 2.5, 4, 7, 7.2, 9, 15] }],
  ];
  let k = 0;
  for (const [dist, params] of specs) {
    const d = D.fromSpec({ dist, params });
    const rng = createRng(20261222, 100 + k++);
    const xs = new Float64Array(N);
    let s1 = 0;
    for (let i = 0; i < N; i++) {
      const v = d.sample(rng);
      assert.ok(v >= d.support[0] && v <= d.support[1], `${dist}: ${v} fuera del soporte`);
      xs[i] = v;
      s1 += v;
    }
    const m = s1 / N;
    let s2 = 0;
    for (let i = 0; i < N; i++) s2 += (xs[i] - m) * (xs[i] - m);
    const v = s2 / (N - 1);
    const label = specLabel({ dist, params });
    // media: 4,5 errores típicos
    assert.ok(Math.abs(m - d.mean) <= 4.5 * Math.sqrt(d.variance / N), `${label}: media ${m} vs ${d.mean}`);
    // varianza: tolerancia relativa según lo pesada que sea la cola
    const tolVar = (dist === 't' || dist === 'stdT' || dist === 'f' || dist === 'lognormal') ? 0.12 : 0.03;
    assert.ok(Math.abs(v - d.variance) <= tolVar * d.variance, `${label}: varianza ${v} vs ${d.variance}`);
    // la cdf de las tiradas es uniforme: frecuencia por debajo de varios cuantiles
    if (!d.discrete) {
      for (const p of [0.01, 0.25, 0.5, 0.9, 0.99]) {
        const q = d.quantile(p);
        let c = 0;
        for (let i = 0; i < N; i++) if (xs[i] <= q) c++;
        assert.ok(Math.abs(c / N - p) <= 4.5 * Math.sqrt(p * (1 - p) / N), `${label}: P(X ≤ q${p}) = ${c / N}`);
      }
    } else {
      for (const kk of [0, 1, Math.round(d.mean)]) {
        const p = d.pdf(kk);
        let c = 0;
        for (let i = 0; i < N; i++) if (xs[i] === kk) c++;
        assert.ok(Math.abs(c / N - p) <= 4.5 * Math.sqrt(p * (1 - p) / N) + 1e-12, `${label}: P(X = ${kk}) = ${c / N} vs ${p}`);
      }
    }
  }
  t.diagnostic(`${specs.length} distribuciones × ${N} tiradas con createRng(20261222, 100…)`);
  // determinismo: misma semilla → mismas tiradas
  const a = D.gamma(2, 1).sample(createRng(5, 1));
  const b = D.gamma(2, 1).sample(createRng(5, 1));
  assert.equal(a, b);
});
