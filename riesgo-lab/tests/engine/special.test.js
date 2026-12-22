// Tests de core/special.js frente a tests/reference/core_a.json (scipy.special + árbitro decimal).
// Ejecutar desde riesgo-lab/:  node --test tests/engine/special.test.js
//
// Tolerancias: «rel» es error relativo |got − ref| / |ref|; «abs» se suma como suelo absoluto
// (necesario solo donde la función pasa por cero o la referencia es un denormal).
// Donde scipy es menos preciso que la implementación (documentado en gen_core_a.py) la
// tolerancia frente a scipy es más holgada y la comprobación fina se hace contra el árbitro
// decimal de 60+ dígitos o contra formas cerradas.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as sp from '../../app/src/engine/core/special.js';

const REF = JSON.parse(readFileSync(new URL('../reference/core_a.json', import.meta.url), 'utf8')).special;

const num = (v) => (v === 'inf' ? Infinity : v === '-inf' ? -Infinity : v === null ? NaN : v);

/**
 * Compara fn(...args) con la última columna (o `col`) de cada fila.
 * Devuelve el peor error relativo y falla si alguna fila supera la tolerancia.
 */
function checkGrid(t, label, fn, rows, { rel, abs = 0, nargs = null, col = -1, skip = null } = {}) {
  assert.ok(Array.isArray(rows) && rows.length > 0, `${label}: sin filas de referencia`);
  let worst = 0;
  let worstRow = null;
  let n = 0;
  const failures = [];
  for (const row of rows) {
    const k = nargs ?? row.length - 1;
    const args = row.slice(0, k).map(num);
    const want = num(col < 0 ? row[row.length - 1] : row[col]);
    if (skip && skip(args, want)) continue;
    n++;
    const got = fn(...args);
    let err;
    if (Number.isNaN(want)) err = Number.isNaN(got) ? 0 : Infinity;
    else if (got === want) err = 0;
    else if (!Number.isFinite(want) || !Number.isFinite(got)) err = Infinity;
    else {
      const d = Math.abs(got - want);
      err = d <= abs ? 0 : d / Math.abs(want);
    }
    if (err > worst) { worst = err; worstRow = { args, want, got }; }
    if (!(err <= rel)) failures.push({ args, want, got, err });
  }
  t.diagnostic(`${label}: ${n} puntos, peor error relativo ${worst.toExponential(2)}` +
    (worstRow && worst > 0 ? ` en (${worstRow.args.join(', ')})` : ''));
  assert.equal(failures.length, 0,
    `${label}: ${failures.length} de ${n} puntos fuera de tolerancia ${rel}. Primeros: ` +
    JSON.stringify(failures.slice(0, 4)));
  return worst;
}

/** Excluye resultados denormales (la precisión relativa ahí no significa nada). */
const denormal = (_args, want) => want !== 0 && Math.abs(want) < 1e-290;

// ───────────────────────── normal ─────────────────────────

test('erf y erfc frente a scipy', (t) => {
  checkGrid(t, 'erf', sp.erf, REF.erf, { rel: 5e-15 });
  checkGrid(t, 'erfc', sp.erfc, REF.erfc, { rel: 2e-14, skip: denormal });
  assert.equal(sp.erf(0), 0);
  assert.equal(sp.erfc(0), 1);
  assert.equal(sp.erf(Infinity), 1);
  assert.equal(sp.erf(-Infinity), -1);
  assert.equal(sp.erfc(Infinity), 0);
  assert.equal(sp.erfc(-Infinity), 2);
  assert.ok(Number.isNaN(sp.erf(NaN)) && Number.isNaN(sp.erfc(NaN)));
  for (const x of [0.1, 0.46875, 1, 3, 5.5]) assert.equal(sp.erf(-x), -sp.erf(x));
});

test('normCdf: colas lejanas con el árbitro decimal y rejilla de scipy', (t) => {
  // el árbitro decimal es exacto a 400 dígitos: objetivo 1e-13 relativo incluida la cola
  const w = checkGrid(t, 'normCdf (decimal)', sp.normCdf, REF.normCdfExact, { rel: 5e-15 });
  assert.ok(w < 1e-13);
  // scipy.ndtr pierde ~x²·ε en la cola lejana: de ahí la tolerancia 5e-13
  checkGrid(t, 'normCdf (scipy)', sp.normCdf, REF.normCdf, { rel: 5e-13, skip: denormal });
  checkGrid(t, 'normPdf', sp.normPdf, REF.normPdf, { rel: 2e-15, skip: denormal });
  assert.equal(sp.normCdf(0), 0.5);
  assert.equal(sp.normCdf(-Infinity), 0);
  assert.equal(sp.normCdf(Infinity), 1);
  assert.equal(sp.normCdf(-40), 0);
  assert.equal(sp.normCdf(40), 1);
  assert.ok(Number.isNaN(sp.normCdf(NaN)));
  // monótona y simétrica
  let prev = 0;
  for (let x = -38; x <= 8; x += 0.37) {
    const v = sp.normCdf(x);
    assert.ok(v >= prev, `normCdf no monótona en ${x}`);
    prev = v;
  }
  for (const x of [0.3, 1, 2.5, 6]) assert.ok(Math.abs(sp.normCdf(x) + sp.normCdf(-x) - 1) < 2e-16);
});

test('normInv es AS241 (PPND16) y coincide con scipy.ndtri', (t) => {
  checkGrid(t, 'normInv (scipy.ndtri)', sp.normInv, REF.normInv, { rel: 5e-15 });
  // Transcripción literal de PPND16 en Python: mismos polinomios y mismo orden de operaciones.
  // Solo puede diferir por el último bit de log() entre V8 y la libm de Python.
  checkGrid(t, 'normInv (AS241 en Python)', sp.normInv, REF.normInvAS241, { rel: 2e-15 });
  let identical = 0;
  for (const [p, want] of REF.normInvAS241) if (sp.normInv(p) === num(want)) identical++;
  t.diagnostic(`normInv idéntico bit a bit a la transcripción Python en ${identical} de ${REF.normInvAS241.length} puntos`);
  assert.ok(identical >= REF.normInvAS241.length - 6);
  assert.equal(sp.normInv(0.5), 0);
  assert.equal(sp.normInv(0), -Infinity);
  assert.equal(sp.normInv(1), Infinity);
  for (const bad of [-0.1, 1.1, NaN]) assert.ok(Number.isNaN(sp.normInv(bad)));
  // antisimetría (exacta cuando p − ½ lo es) e ida y vuelta en las colas
  for (const q of [0.0078125, 0.125, 0.25, 0.375]) assert.equal(sp.normInv(0.5 + q), -sp.normInv(0.5 - q));
  for (const q of [0.01, 0.1, 0.3, 0.42, 0.49]) {
    assert.ok(Math.abs(sp.normInv(0.5 + q) + sp.normInv(0.5 - q)) <= 2e-15 * sp.normInv(0.5 + q));
  }
  for (const p of [1e-300, 1e-100, 1e-20, 1e-10, 1e-5, 0.01, 0.2, 0.5, 0.7]) {
    const back = sp.normCdf(sp.normInv(p));
    assert.ok(Math.abs(back - p) <= 2e-13 * p, `Φ(Φ⁻¹(${p})) = ${back}`);
  }
});

// ───────────────────────── gamma ─────────────────────────

test('lgamma, lbeta, digamma, trigamma', (t) => {
  // scipy.gammaln tiene error ABSOLUTO ~1e-16 junto a los ceros (x = 1, 2): suelo absoluto
  checkGrid(t, 'lgamma (scipy)', sp.lgamma, REF.lgamma, { rel: 1e-12, abs: 5e-16 });
  checkGrid(t, 'lgamma (decimal)', sp.lgamma, REF.lgammaExact, { rel: 2e-15 });
  // precisión RELATIVA junto a los ceros: serie analítica
  let worst = 0;
  for (const [base, d, want] of REF.lgammaNearZeros) {
    const x = base + d;
    const dTrue = x - base;                    // el double x puede no ser exactamente base + d
    const got = sp.lgamma(x);
    const err = Math.abs(got - want * (dTrue / d)) / Math.abs(want);
    worst = Math.max(worst, err);
  }
  t.diagnostic(`lgamma junto a x = 1 y x = 2: peor error relativo ${worst.toExponential(2)}`);
  assert.ok(worst < 1e-9, `lgamma pierde precisión relativa junto a sus ceros: ${worst}`);

  checkGrid(t, 'lbeta (decimal)', sp.lbeta, REF.lbeta, { rel: 1e-13, abs: 2e-15 });
  // ψ pasa por cero en x ≈ 1,4616: suelo absoluto
  checkGrid(t, 'digamma (scipy)', sp.digamma, REF.digamma, { rel: 1e-13, abs: 1e-15 });
  checkGrid(t, 'digamma junto a los polos', sp.digamma, REF.digammaNearPole, { rel: 1e-14 });
  checkGrid(t, 'trigamma (scipy)', sp.trigamma, REF.trigamma, { rel: 5e-15 });

  assert.equal(sp.lgamma(1), 0);
  assert.equal(sp.lgamma(2), 0);
  assert.equal(sp.lgamma(0), Infinity);
  assert.equal(sp.lgamma(-3), Infinity);
  assert.equal(sp.lgamma(Infinity), Infinity);
  assert.ok(Number.isNaN(sp.lgamma(NaN)));
  assert.ok(Math.abs(sp.lgamma(0.5) - 0.5 * Math.log(Math.PI)) < 1e-15);
  assert.ok(Math.abs(sp.lgamma(11) - Math.log(3628800)) < 1e-14);
  assert.ok(Number.isNaN(sp.lbeta(0, 1)) && Number.isNaN(sp.lbeta(1, -1)));
  assert.ok(Math.abs(sp.lbeta(1e5, 1) + Math.log(1e5)) < 1e-14);
  assert.ok(Number.isNaN(sp.digamma(0)) && Number.isNaN(sp.digamma(-2)));
  assert.ok(Math.abs(sp.digamma(1) + 0.5772156649015329) < 1e-15);
});

test('gammaP y gammaQ: scipy + árbitro decimal', (t) => {
  // scipy mismo se desvía hasta ~8e-12 de la verdad con a = 3000 en colas de 1e-250
  checkGrid(t, 'gammaP (scipy)', sp.gammaP, REF.gammaP, { rel: 1e-10, skip: denormal });
  checkGrid(t, 'gammaQ (scipy)', sp.gammaQ, REF.gammaQ, { rel: 1e-10, skip: denormal });
  checkGrid(t, 'gammaP (decimal)', sp.gammaP, REF.gammaExact, { rel: 1e-12, nargs: 2, col: 2, skip: denormal });
  checkGrid(t, 'gammaQ (decimal)', sp.gammaQ, REF.gammaExact, { rel: 1e-12, nargs: 2, col: 3, skip: denormal });
  checkGrid(t, 'gammaP (decimal, a no semientero)', sp.gammaP, REF.gammaExactP, { rel: 1e-12 });
  assert.equal(sp.gammaP(2, 0), 0);
  assert.equal(sp.gammaQ(2, 0), 1);
  assert.equal(sp.gammaP(2, Infinity), 1);
  assert.equal(sp.gammaQ(2, Infinity), 0);
  for (const [a, x] of [[0, 1], [-1, 1], [1, -1], [NaN, 1], [1, NaN]]) {
    assert.ok(Number.isNaN(sp.gammaP(a, x)), `gammaP(${a}, ${x})`);
    assert.ok(Number.isNaN(sp.gammaQ(a, x)), `gammaQ(${a}, ${x})`);
  }
  // P + Q = 1 y casos cerrados: a = 1 → 1 − e^{−x}
  for (const a of [0.3, 1, 4.5, 50, 800]) {
    for (const f of [0.2, 0.9, 1, 1.1, 3]) {
      const x = a * f;
      assert.ok(Math.abs(sp.gammaP(a, x) + sp.gammaQ(a, x) - 1) < 4e-16);
    }
  }
  for (const x of [1e-8, 0.3, 2, 30]) assert.ok(Math.abs(sp.gammaQ(1, x) - Math.exp(-x)) <= 1e-14 * Math.exp(-x));
});

test('gammaInv y gammaInvQ (inversas de la gamma incompleta)', (t) => {
  // gammaInv(p, a) = scipy.special.gammaincinv(a, p)
  checkGrid(t, 'gammaInv', sp.gammaInv, REF.gammaInv, { rel: 2e-12 });
  checkGrid(t, 'gammaInvQ', sp.gammaInvQ, REF.gammaInvQ, { rel: 2e-12 });
  assert.equal(sp.gammaInv(0, 3), 0);
  assert.equal(sp.gammaInv(1, 3), Infinity);
  assert.equal(sp.gammaInvQ(0, 3), Infinity);
  assert.equal(sp.gammaInvQ(1, 3), 0);
  assert.equal(sp.gammaInv(1e-300, 0.1), 0);        // la raíz (1e-3000) subdesborda: 0 es lo correcto
  for (const [p, a] of [[-0.1, 1], [1.1, 1], [0.5, 0], [0.5, -2], [NaN, 1]]) assert.ok(Number.isNaN(sp.gammaInv(p, a)));
  // ida y vuelta en la cola pequeña
  let worst = 0;
  for (const a of [0.1, 0.5, 1, 2.5, 4, 17, 250, 1e4]) {
    for (const p of [1e-10, 1e-6, 1e-3, 0.1, 0.5, 0.9, 0.999, 1 - 1e-6, 1 - 1e-10]) {
      const x = sp.gammaInv(p, a);
      const err = p <= 0.5 ? Math.abs(sp.gammaP(a, x) - p) / p : Math.abs(sp.gammaQ(a, x) - (1 - p)) / (1 - p);
      worst = Math.max(worst, err);
    }
  }
  t.diagnostic(`gammaP(a, gammaInv(p, a)) = p: peor error relativo en la cola ${worst.toExponential(2)}`);
  assert.ok(worst < 1e-11);
});

// ───────────────────────── beta ─────────────────────────

test('betaI y betaIc: scipy + árbitro decimal', (t) => {
  checkGrid(t, 'betaI (scipy)', sp.betaI, REF.betaI, { rel: 1e-11, skip: denormal });
  // scipy.betaincc(0.5, 0.5, 2.5e-24) devuelve 1 en vez de 1 − 1e-12: de ahí la holgura
  checkGrid(t, 'betaIc (scipy)', sp.betaIc, REF.betaIc, { rel: 1e-11, skip: denormal });
  checkGrid(t, 'betaI (decimal)', sp.betaI, REF.betaExact, { rel: 1e-12, nargs: 3, col: 3, skip: denormal });
  checkGrid(t, 'betaIc (decimal)', sp.betaIc, REF.betaExact, { rel: 1e-12, nargs: 3, col: 4, skip: (_a, w) => w < 1e-40 });
  assert.equal(sp.betaI(0, 2, 3), 0);
  assert.equal(sp.betaI(1, 2, 3), 1);
  assert.equal(sp.betaIc(0, 2, 3), 1);
  assert.equal(sp.betaIc(1, 2, 3), 0);
  for (const [x, a, b] of [[-0.1, 1, 1], [1.1, 1, 1], [0.5, 0, 1], [0.5, 1, -1], [NaN, 1, 1]]) {
    assert.ok(Number.isNaN(sp.betaI(x, a, b)));
  }
  // formas cerradas: I_x(1, b) = 1 − (1−x)^b ; I_x(a, 1) = x^a ; I_x(½, ½) = (2/π)·asin(√x)
  for (const x of [1e-6, 0.2, 0.5, 0.93]) {
    assert.ok(Math.abs(sp.betaI(x, 3.3, 1) - Math.pow(x, 3.3)) <= 1e-14 * Math.pow(x, 3.3));
    assert.ok(Math.abs(sp.betaIc(x, 1, 2.7) - Math.pow(1 - x, 2.7)) <= 1e-14 * Math.pow(1 - x, 2.7));
    assert.ok(Math.abs(sp.betaI(x, 0.5, 0.5) - (2 / Math.PI) * Math.asin(Math.sqrt(x))) < 1e-14);
  }
  // simetría I_x(a, b) = 1 − I_{1−x}(b, a)
  for (const [x, a, b] of [[0.3, 2, 5], [0.25, 0.4, 7], [0.5, 300, 310], [0.75, 12, 3]]) {
    assert.ok(Math.abs(sp.betaI(x, a, b) + sp.betaI(1 - x, b, a) - 1) < 5e-16);
  }
});

test('betaInv y betaInvQ', (t) => {
  // Si la raíz subdesborda, scipy devuelve el menor double normal (2,2e-308) y aquí sale 0.
  const underflow = (_a, want) => want <= 2.3e-308;
  // La inversa de scipy (Boost) deja residuos de hasta 1e-9 en probabilidad con a, b ~ 1e3–1e4;
  // la de aquí, < 1e-12 (ver la ida y vuelta de abajo). Por eso la tolerancia es 1e-10.
  checkGrid(t, 'betaInv (scipy)', sp.betaInv, REF.betaInv, { rel: 1e-10, skip: underflow });
  checkGrid(t, 'betaInvQ (scipy)', sp.betaInvQ, REF.betaInvQ, { rel: 1e-10, skip: underflow });
  for (const row of REF.betaInv) {
    if (num(row[3]) <= 2.3e-308) assert.ok(sp.betaInv(row[0], row[1], row[2]) < 1e-300);
  }
  assert.equal(sp.betaInv(0, 2, 3), 0);
  assert.equal(sp.betaInv(1, 2, 3), 1);
  assert.ok(Number.isNaN(sp.betaInv(0.5, 0, 1)) && Number.isNaN(sp.betaInv(-1, 1, 1)));
  let worst = 0;
  let where = null;
  for (const a of [0.1, 0.5, 1, 2, 5.5, 20, 100, 1e3, 1e4]) {
    for (const b of [0.1, 0.5, 1, 2, 5.5, 20, 100, 1e3, 1e4]) {
      for (const p of [1e-10, 1e-6, 1e-3, 0.05, 0.3, 0.5, 0.8, 0.99, 1 - 1e-6, 1 - 1e-10]) {
        const x = sp.betaInv(p, a, b);
        assert.ok(x >= 0 && x <= 1);
        if (x === 0 || x === 1) continue;                 // raíz fuera de lo representable
        if (x < 1e-300 || 1 - x < 1e-15) continue;
        // error en probabilidad, relativo a la cola pequeña; x cerca de 1 no puede afinarse más
        // que 1 ulp, lo que se traduce en un error relativo en la cola de ~ε·b/(1−x)
        const q = 1 - p;
        const err = p <= 0.5 ? Math.abs(sp.betaI(x, a, b) - p) / p : Math.abs(sp.betaIc(x, a, b) - q) / q;
        const cond = 1.2e-16 * (b / (1 - x) + a / x);
        if (err - cond > worst) { worst = err - cond; where = [p, a, b, x, err]; }
      }
    }
  }
  t.diagnostic(`betaI(betaInv(p)) = p: peor error relativo en la cola (descontado el condicionamiento) ${worst.toExponential(2)} ${where ? JSON.stringify(where) : ''}`);
  assert.ok(worst < 1e-11);
  // betaInvQ con colas que betaInv no puede expresar (q = 1e-100 → p = 1)
  for (const [q, a, b] of [[1e-100, 5.5, 100], [1e-30, 2, 100], [1e-200, 3, 800]]) {
    const x = sp.betaInvQ(q, a, b);
    assert.ok(Math.abs(sp.betaIc(x, a, b) - q) <= 1e-10 * q, `betaInvQ(${q}, ${a}, ${b}) = ${x}`);
  }
});

// ───────────────────────── t, ji-cuadrado, F ─────────────────────────

test('tCdf: referencia por beta incompleta, formas cerradas (nu = 1, 2) y colas', (t) => {
  // referencia = betainc/betaincc de scipy (Boost) en la forma bien condicionada
  checkGrid(t, 'tCdf (scipy.betainc)', sp.tCdf, REF.tCdf, { rel: 1e-11, skip: denormal });
  checkGrid(t, 'tCdf (formas cerradas nu = 1, 2)', sp.tCdf, REF.tCdfClosed, { rel: 1e-13, skip: denormal });
  // scipy.special.stdtr solo como información: tiene errores de ~3e-9 en nu = 1, |x| = 1e-8
  let worstScipy = 0;
  for (const [x, nu, want] of REF.tCdfScipy) {
    if (want < 1e-290) continue;
    worstScipy = Math.max(worstScipy, Math.abs(sp.tCdf(x, nu) - want) / want);
  }
  t.diagnostic(`tCdf frente a scipy.special.stdtr (informativo): peor diferencia relativa ${worstScipy.toExponential(2)}`);
  assert.ok(worstScipy < 1e-8);
  assert.equal(sp.tCdf(0, 5), 0.5);
  assert.equal(sp.tCdf(-Infinity, 5), 0);
  assert.equal(sp.tCdf(Infinity, 5), 1);
  assert.equal(sp.tCdf(1.3, Infinity), sp.normCdf(1.3));
  assert.ok(Number.isNaN(sp.tCdf(1, 0)) && Number.isNaN(sp.tCdf(NaN, 3)) && Number.isNaN(sp.tCdf(1, -1)));
  // nu enorme → normal (la diferencia verdadera es ~x⁴/(4·nu) en términos relativos)
  for (const x of [-6, -2, -0.3, 0.8, 3]) {
    assert.ok(Math.abs(sp.tCdf(x, 1e15) - sp.normCdf(x)) <= 1e-11 * sp.normCdf(x), `tCdf(${x}, 1e15)`);
  }
});

test('tInv: rejilla, formas cerradas, mediana, colas extremas e ida y vuelta', (t) => {
  checkGrid(t, 'tInv (scipy.betaincinv)', sp.tInv, REF.tInv, { rel: 1e-12, abs: 1e-300 });
  checkGrid(t, 'tInv (formas cerradas nu = 1, 2, 4)', sp.tInv, REF.tInvClosed, { rel: 1e-13, abs: 1e-300 });
  checkGrid(t, 'tInv junto a la mediana (serie)', sp.tInv, REF.tInvNearMedian, { rel: 1e-12 });
  checkGrid(t, 'tInv en colas de 1e-50 a 1e-300 (decimal)', sp.tInv, REF.tInvFar, { rel: 1e-12 });
  // scipy.special.stdtrit solo como información (falla junto a la mediana y con p < 1e-100)
  let worstScipy = 0;
  let nBad = 0;
  for (const [p, nu, w] of REF.tInvScipy) {
    const want = num(w);
    if (p < 1e-9 || p > 1 - 1e-9 || !Number.isFinite(want) || want === 0) continue;
    const e = Math.abs(sp.tInv(p, nu) - want) / Math.abs(want);
    worstScipy = Math.max(worstScipy, e);
    if (e > 1e-9) nBad++;
  }
  t.diagnostic(`tInv frente a scipy.special.stdtrit (informativo): peor diferencia relativa ${worstScipy.toExponential(2)}, ${nBad} puntos > 1e-9 (defecto de stdtrit junto a p = 0,5)`);
  assert.equal(sp.tInv(0.5, 7), 0);
  assert.equal(sp.tInv(0, 7), -Infinity);
  assert.equal(sp.tInv(1, 7), Infinity);
  assert.equal(sp.tInv(0.3, Infinity), sp.normInv(0.3));
  assert.ok(Number.isNaN(sp.tInv(0.5, 0)) && Number.isNaN(sp.tInv(1.5, 3)) && Number.isNaN(sp.tInv(NaN, 3)));
  // objetivo del encargo: nu de 2,01 a 1e3 y p de 1e-10 a 1 − 1e-10, error relativo < 1e-9
  let worst = 0;
  let worstAnti = 0;
  for (const nu of [2.01, 2.5, 3, 4, 5, 6.5, 8, 12, 30, 100, 400, 1e3]) {
    for (const p of [1e-10, 1e-8, 1e-6, 1e-4, 1e-3, 0.01, 0.05, 0.2, 0.4, 0.49, 0.499999]) {
      const x = sp.tInv(p, nu);
      assert.ok(x < 0);
      worst = Math.max(worst, Math.abs(sp.tCdf(x, nu) - p) / p);
      // antisimetría: 1 − p se redondea, así que se compara contra el p efectivo
      const pUp = 1 - p;
      const xUp = sp.tInv(pUp, nu);
      const pEff = 1 - pUp;
      worstAnti = Math.max(worstAnti, Math.abs(sp.tCdf(-xUp, nu) - pEff) / pEff);
    }
  }
  t.diagnostic(`tCdf(tInv(p)) = p: peor error relativo ${worst.toExponential(2)} (cola inferior), ${worstAnti.toExponential(2)} (cola superior)`);
  assert.ok(worst < 1e-11 && worstAnti < 1e-11);
});

test('ji-cuadrado y F', (t) => {
  checkGrid(t, 'chi2Cdf', sp.chi2Cdf, REF.chi2Cdf, { rel: 1e-11, skip: denormal });
  checkGrid(t, 'chi2Sf', sp.chi2Sf, REF.chi2Sf, { rel: 1e-10, skip: denormal });
  checkGrid(t, 'chi2Inv', sp.chi2Inv, REF.chi2Inv, { rel: 1e-11 });
  checkGrid(t, 'fCdf', sp.fCdf, REF.fCdf, { rel: 1e-11, abs: 1e-300, skip: denormal });
  checkGrid(t, 'fSf', sp.fSf, REF.fSf, { rel: 1e-11, abs: 1e-300, skip: denormal });
  // scipy.stats.f.ppf(0.5, 3.5, 3.5) = 1.000000000004 (la mediana exacta es 1): tolerancia 1e-10
  checkGrid(t, 'fInv', sp.fInv, REF.fInv, { rel: 1e-10 });
  assert.equal(sp.chi2Cdf(0, 3), 0);
  assert.equal(sp.chi2Cdf(-1, 3), 0);
  assert.equal(sp.chi2Sf(0, 3), 1);
  assert.ok(Number.isNaN(sp.chi2Cdf(1, 0)) && Number.isNaN(sp.chi2Inv(0.5, -1)));
  assert.ok(Math.abs(sp.chi2Sf(5.991464547107979, 2) - 0.05) < 1e-15);       // e^{−x/2}
  assert.ok(Math.abs(sp.chi2Inv(0.95, 1) - 3.841458820694124) < 1e-12);
  assert.equal(sp.fCdf(0, 3, 4), 0);
  assert.equal(sp.fCdf(Infinity, 3, 4), 1);
  assert.ok(Math.abs(sp.fInv(0.5, 3.5, 3.5) - 1) < 1e-14);
  // F(1, d) = t(d)²
  for (const d of [3, 10, 60]) {
    const tq = sp.tInv(0.975, d);
    assert.ok(Math.abs(sp.fInv(0.95, 1, d) - tq * tq) <= 1e-12 * tq * tq);
  }
});

// ───────────────────────── Kolmogorov, Poisson, piezas ─────────────────────────

test('kolmogorovSf', (t) => {
  checkGrid(t, 'kolmogorovSf', sp.kolmogorovSf, REF.kolmogorovSf, { rel: 1e-13, abs: 1e-300 });
  assert.equal(sp.kolmogorovSf(0), 1);
  assert.equal(sp.kolmogorovSf(-1), 1);
  assert.ok(Number.isNaN(sp.kolmogorovSf(NaN)));
  assert.ok(Math.abs(sp.kolmogorovSf(1.3580986393225505) - 0.05) < 1e-12);
});

test('poissonCdf y poissonPmf', (t) => {
  checkGrid(t, 'poissonCdf (scipy.pdtr)', sp.poissonCdf, REF.poissonCdf, { rel: 1e-11, skip: denormal });
  checkGrid(t, 'poissonPmf (decimal)', sp.poissonPmf, REF.poissonPmf, { rel: 1e-12, skip: denormal });
  checkGrid(t, 'poissonCdf con k no entero', sp.poissonCdf, REF.poissonCdfFrac, { rel: 1e-13 });
  assert.equal(sp.poissonCdf(-1, 2), 0);
  assert.equal(sp.poissonCdf(-0.5, 2), 0);
  assert.equal(sp.poissonCdf(3, 0), 1);
  assert.equal(sp.poissonCdf(Infinity, 2), 1);
  assert.equal(sp.poissonPmf(0, 0), 1);
  assert.equal(sp.poissonPmf(2, 0), 0);
  assert.equal(sp.poissonPmf(1.5, 2), 0);
  assert.equal(sp.poissonPmf(-1, 2), 0);
  assert.ok(Number.isNaN(sp.poissonCdf(1, -1)) && Number.isNaN(sp.poissonPmf(1, NaN)));
  assert.ok(Math.abs(sp.poissonCdf(0, 0.3) - Math.exp(-0.3)) < 2e-16);
  // la CDF es la suma de la pmf; así se usa en la simulación de saltos (menor n con CDF ≥ u)
  for (const lambda of [0.02, 0.5, 3, 40]) {
    let acc = 0;
    for (let k = 0; k < 120; k++) {
      acc += sp.poissonPmf(k, lambda);
      assert.ok(Math.abs(sp.poissonCdf(k, lambda) - acc) < 5e-15, `λ=${lambda}, k=${k}`);
    }
  }
});

test('piezas de bajo nivel (stirlerr, bd0, logPoisRaw, logBinomRaw) y extras exportados', (t) => {
  checkGrid(t, 'stirlerr (decimal)', sp.stirlerr, REF.stirlerr, { rel: 1e-12 });
  checkGrid(t, 'logPoisRaw (decimal)', sp.logPoisRaw, REF.logPoisRaw, { rel: 1e-13, abs: 1e-15 });
  checkGrid(t, 'logBinomRaw (decimal)', (x, n, p) => sp.logBinomRaw(x, n, p, 1 - p), REF.logBinomRaw, { rel: 1e-13, abs: 1e-15 });
  assert.equal(sp.bd0(3, 3), 0);
  assert.ok(Math.abs(sp.bd0(2, 5) - (2 * Math.log(2 / 5) + 5 - 2)) < 1e-15);
  assert.ok(Math.abs(sp.bd0(1000, 1000.001) - 5e-10) < 1e-15);
  // nombres que otros módulos importan
  for (const name of ['erf', 'erfc', 'normPdf', 'normCdf', 'normInv', 'lgamma', 'lbeta', 'digamma', 'gammaP', 'gammaQ',
    'gammaInv', 'betaI', 'betaInv', 'tCdf', 'tInv', 'chi2Cdf', 'chi2Sf', 'chi2Inv', 'fCdf', 'kolmogorovSf',
    'poissonCdf', 'poissonPmf']) {
    assert.equal(typeof sp[name], 'function', `falta la exportación ${name}`);
  }
});
