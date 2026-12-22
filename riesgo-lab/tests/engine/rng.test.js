// Tests de core/rng.js: determinismo, semillas de texto, independencia de flujos y de
// `fork`, y momentos de cada distribución.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRng } from '../../app/src/engine/core/rng.js';

function moments(n, draw) {
  let s = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const x = draw(); s += x; s2 += x * x; }
  const mean = s / n;
  return { mean, variance: s2 / n - mean * mean };
}

function corr(a, b) {
  const n = a.length;
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; sab += a[i] * b[i]; }
  return (sab / n - (sa / n) * (sb / n)) / Math.sqrt((saa / n - (sa / n) ** 2) * (sbb / n - (sb / n) ** 2));
}

test('determinismo: misma semilla y flujo → misma secuencia', () => {
  const a = createRng(123), b = createRng(123);
  for (let i = 0; i < 1000; i++) assert.equal(a.next(), b.next());
  const c = createRng(123, 1), d = createRng(124);
  const x = createRng(123);
  let sameC = 0, sameD = 0;
  for (let i = 0; i < 100; i++) { const v = x.next(); if (v === c.next()) sameC++; if (v === d.next()) sameD++; }
  assert.equal(sameC, 0);
  assert.equal(sameD, 0);
});

test('semillas y flujos de texto', () => {
  assert.equal(createRng('proyecto-A').next(), createRng('proyecto-A').next());
  assert.notEqual(createRng('proyecto-A').next(), createRng('proyecto-B').next());
  assert.equal(createRng('20260101').next(), createRng(20260101).next());
  assert.equal(createRng(1, 'bootstrap').next(), createRng(1, 'bootstrap').next());
  assert.notEqual(createRng(1, 'bootstrap').next(), createRng(1, 'piloto').next());
  assert.equal(createRng('x').seed, createRng('x').seed);
});

test('next y nextU32: rango y mezcla coherente de consumos', () => {
  const r = createRng(5);
  for (let i = 0; i < 10000; i++) { const u = r.next(); assert.ok(u > 0 && u < 1); }
  for (let i = 0; i < 1000; i++) { const w = r.nextU32(); assert.ok(Number.isInteger(w) && w >= 0 && w <= 4294967295); }
  // la secuencia es reproducible aunque se alternen los dos tipos de petición
  const a = createRng(9), b = createRng(9);
  const seqA = [], seqB = [];
  for (let i = 0; i < 50; i++) { seqA.push(a.nextU32(), a.next(), a.nextU32()); seqB.push(b.nextU32(), b.next(), b.nextU32()); }
  assert.deepEqual(seqA, seqB);
});

test('uniformes: media, varianza y bits altos de nextU32', () => {
  const r = createRng(2026);
  const n = 200000;
  const m = moments(n, () => r.next());
  assert.ok(Math.abs(m.mean - 0.5) < 4 * Math.sqrt(1 / 12 / n));
  assert.ok(Math.abs(m.variance - 1 / 12) < 0.001);
  let ones = 0;
  for (let i = 0; i < 100000; i++) ones += r.nextU32() >>> 31;
  assert.ok(Math.abs(ones / 100000 - 0.5) < 0.008);
});

test('int(n): uniforme en 0…n−1', () => {
  const r = createRng(77);
  const n = 7, N = 140000;
  const counts = new Array(n).fill(0);
  for (let i = 0; i < N; i++) { const k = r.int(n); assert.ok(Number.isInteger(k) && k >= 0 && k < n); counts[k]++; }
  let chi = 0;
  for (const c of counts) chi += (c - N / n) ** 2 / (N / n);
  assert.ok(chi < 30, `ji-cuadrado ${chi} (6 g. l.)`);
  assert.equal(r.int(1), 0);
  assert.equal(r.int(0), 0);
  const big = r.int(1e9);
  assert.ok(big >= 0 && big < 1e9);
});

test('normal: momentos', () => {
  const r = createRng(31);
  const n = 200000;
  let s = 0, s2 = 0, s3 = 0, s4 = 0;
  for (let i = 0; i < n; i++) { const z = r.normal(); s += z; s2 += z * z; s3 += z ** 3; s4 += z ** 4; }
  assert.ok(Math.abs(s / n) < 4 / Math.sqrt(n));
  assert.ok(Math.abs(s2 / n - 1) < 0.015);
  assert.ok(Math.abs(s3 / n) < 0.03);
  assert.ok(Math.abs(s4 / n - 3) < 0.08);
});

test('gamma, ji-cuadrado y exponencial: media y varianza', () => {
  const r = createRng(404);
  const n = 120000;
  for (const shape of [0.4, 1, 2.5, 9, 60]) {
    const m = moments(n, () => r.gamma(shape));
    assert.ok(Math.abs(m.mean - shape) < 5 * Math.sqrt(shape / n), `gamma(${shape}) media ${m.mean}`);
    assert.ok(Math.abs(m.variance / shape - 1) < 0.06, `gamma(${shape}) varianza ${m.variance}`);
  }
  assert.ok(Number.isNaN(r.gamma(0)));
  for (const k of [1, 4, 30]) {
    const m = moments(n, () => r.chi2(k));
    assert.ok(Math.abs(m.mean - k) < 5 * Math.sqrt(2 * k / n), `chi2(${k}) media ${m.mean}`);
    assert.ok(Math.abs(m.variance / (2 * k) - 1) < 0.07, `chi2(${k}) varianza ${m.variance}`);
  }
  const e = moments(n, () => r.exponential());
  assert.ok(Math.abs(e.mean - 1) < 5 / Math.sqrt(n));
  assert.ok(Math.abs(e.variance - 1) < 0.05);
});

test('poisson: media = varianza = λ (algoritmo pequeño y PTRS)', () => {
  const r = createRng(808);
  const n = 120000;
  for (const lambda of [0.3, 4, 9.99, 10, 55, 700]) {
    let allInt = true;
    const m = moments(n, () => { const k = r.poisson(lambda); if (!Number.isInteger(k) || k < 0) allInt = false; return k; });
    assert.ok(allInt);
    assert.ok(Math.abs(m.mean - lambda) < 5 * Math.sqrt(lambda / n), `poisson(${lambda}) media ${m.mean}`);
    assert.ok(Math.abs(m.variance / lambda - 1) < 0.05, `poisson(${lambda}) varianza ${m.variance}`);
  }
  assert.equal(r.poisson(0), 0);
  assert.ok(Number.isNaN(r.poisson(-1)));
  // frecuencia de ceros con λ pequeño = e^{-λ}
  let zeros = 0;
  for (let i = 0; i < n; i++) if (r.poisson(0.7) === 0) zeros++;
  assert.ok(Math.abs(zeros / n - Math.exp(-0.7)) < 0.006);
});

test('fillUniform y fillNormal equivalen a pedir uno a uno', () => {
  const a = createRng(3), b = createRng(3);
  const u = a.fillUniform(new Float64Array(101));
  for (let i = 0; i < u.length; i++) assert.equal(u[i], b.next());
  const z = a.fillNormal(new Array(50).fill(0));
  for (let i = 0; i < z.length; i++) assert.equal(z[i], b.normal());
});

test('fork: no depende de lo consumido por el padre y es independiente', () => {
  const p1 = createRng(1);
  const first = p1.fork('bootstrap');
  const p2 = createRng(1);
  for (let i = 0; i < 1234; i++) p2.next();
  p2.nextU32();
  const later = p2.fork('bootstrap');
  for (let i = 0; i < 200; i++) assert.equal(first.next(), later.next());

  // etiquetas distintas, padres distintos y nietos → secuencias distintas
  const base = createRng(1);
  const seqs = [base.fork('a'), base.fork('b'), createRng(2).fork('a'), createRng(1, 5).fork('a'), base.fork('a').fork('a'), createRng(1)]
    .map((g) => Array.from({ length: 20 }, () => g.next()));
  for (let i = 0; i < seqs.length; i++) {
    for (let j = i + 1; j < seqs.length; j++) assert.notDeepEqual(seqs[i], seqs[j]);
  }
  // el nieto también es reproducible
  assert.equal(createRng(1).fork('a').fork('z').next(), createRng(1).fork('a').fork('z').next());
  // etiquetas numéricas y de texto equivalentes
  assert.equal(createRng(1).fork(7).next(), createRng(1).fork('7').next());

  // sin correlación entre padre e hijo ni entre hermanos
  const n = 50000;
  const parent = createRng(99);
  const c1 = parent.fork('uno'), c2 = parent.fork('dos');
  const xa = new Float64Array(n), xb = new Float64Array(n), xc = new Float64Array(n);
  for (let i = 0; i < n; i++) { xa[i] = parent.next(); xb[i] = c1.next(); xc[i] = c2.next(); }
  assert.ok(Math.abs(corr(xa, xb)) < 4.5 / Math.sqrt(n));
  assert.ok(Math.abs(corr(xb, xc)) < 4.5 / Math.sqrt(n));
});
