// Tests de engine/tests.js frente a tests/reference/tests.json (statsmodels, scipy, arch y
// fórmulas escritas aparte; lo genera tests/reference/gen_tests.py).
// Ejecutar desde riesgo-lab/:  node --test tests/engine/tests.test.js
//
// Tolerancias (error = |obtenido − referencia| / max(1, |referencia|)):
//   · estadísticos, valores críticos, criterios de información: 1e-8
//   · p-valores: 1e-8 (los del ADF, por la superficie de respuesta de MacKinnon: 1e-6)
//   · retardos elegidos y nº de observaciones: exactos
// Cada test deja en su diagnóstico el peor error observado.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as T from '../../app/src/engine/tests.js';
import { normCdf, tCdf } from '../../app/src/engine/core/special.js';

const REF = JSON.parse(readFileSync(new URL('../reference/tests.json', import.meta.url), 'utf8'));
const DATA = new URL('../../app/data/', import.meta.url);

const TOL_STAT = 1e-8;
const TOL_P = 1e-8;
const TOL_P_ADF = 1e-6;

/** Columna numérica de un CSV con `;` y coma decimal (salta `skip` líneas de título). */
function readColumn(file, skip, column) {
  const lines = readFileSync(new URL(file, DATA), 'utf8').split(/\r?\n/).filter((l) => l.trim());
  return Float64Array.from(lines.slice(skip + 1), (l) => Number(l.split(';')[column].replace(',', '.')));
}

const CASES = Object.entries(REF.cases).map(([name, c]) => {
  const x = c.x ? Float64Array.from(c.x) : readColumn(c.file, c.skip, c.column);
  const d = new Float64Array(x.length - 1);
  for (let i = 1; i < x.length; i++) d[i - 1] = c.diffKind === 'log' ? Math.log(x[i]) - Math.log(x[i - 1]) : x[i] - x[i - 1];
  return { name, c, x, d, lx: c.diffKind === 'log' ? x.map(Math.log) : x };
});

/** Acumula el peor error de un grupo de comparaciones. */
function tracker() {
  const worst = {};
  const fails = [];
  return {
    cmp(key, got, want, tol, label) {
      let err;
      if (want === null || want === undefined) err = Number.isNaN(got) || got === null || got === undefined ? 0 : Infinity;
      else if (got === want) err = 0;
      else if (!Number.isFinite(got)) err = Infinity;
      else err = Math.abs(got - want) / Math.max(1, Math.abs(want));
      if (!(key in worst) || err > worst[key].err) worst[key] = { err, label };
      if (!(err <= tol)) fails.push({ key, label, got, want, err });
    },
    exact(key, got, want, label) {
      if (!(key in worst)) worst[key] = { err: 0, label };
      if (got !== want) {
        worst[key] = { err: Infinity, label };
        fails.push({ key, label, got, want });
      }
    },
    done(t) {
      t.diagnostic(Object.entries(worst).map(([k, v]) => `${k} ${v.err.toExponential(1)}`).join(' · '));
      assert.equal(fails.length, 0, `${fails.length} comparaciones fuera de tolerancia: ${JSON.stringify(fails.slice(0, 5))}`);
    },
  };
}

test('las series de referencia cubren los casos pedidos', () => {
  const names = CASES.map((c) => c.name);
  for (const n of ['wn', 'rw', 'ar1', 'garch', 'trend', 'short', 'spot_diario', 'futuros_0', 'futuros_1', 'futuros_2']) {
    assert.ok(names.includes(n), `falta la serie ${n}`);
  }
  assert.equal(CASES.find((c) => c.name === 'short').x.length, 40);
  assert.equal(CASES.find((c) => c.name === 'spot_diario').x.length, 1818);
});

test('adf: estadístico, p-valor, retardo, observaciones, valores críticos e IC (statsmodels adfuller)', (t) => {
  const k = tracker();
  let n = 0;
  for (const { name, c, x } of CASES) {
    for (const r of c.adf) {
      const label = `${name} ${r.regression} autolag=${r.autolag} maxLag=${r.maxLag}`;
      const o = T.adf(x, { regression: r.regression, autolag: r.autolag, maxLag: r.maxLag ?? undefined });
      k.cmp('stat', o.stat, r.stat, TOL_STAT, label);
      k.cmp('pValue', o.pValue, r.pValue, TOL_P_ADF, label);
      k.exact('usedLag', o.usedLag, r.usedLag, label);
      k.exact('nObs', o.nObs, r.nObs, label);
      for (const lv of ['1%', '5%', '10%']) k.cmp('critical', o.critical[lv], r.critical[lv], TOL_STAT, label);
      if (r.icBest !== null) k.cmp('icBest', o.icBest, r.icBest, TOL_STAT, label);
      assert.equal(o.reject, r.pValue < 0.05, label);
      assert.equal(o.id, 'adf');
      n++;
    }
  }
  t.diagnostic(`${n} combinaciones (10 series × 3 regresiones × 6 esquemas de retardos)`);
  k.done(t);
});

test('adf: superficie de MacKinnon y valores críticos en puntos sueltos', () => {
  // valores asintóticos de la tabla de MacKinnon (2010), N = 1
  const c = T.mackinnonCrit('c', Infinity);
  assert.equal(c['1%'], -3.43035);
  assert.equal(c['5%'], -2.86154);
  assert.equal(c['10%'], -2.56677);
  assert.equal(T.mackinnonCrit('ct', Infinity)['5%'], -3.41049);
  assert.equal(T.mackinnonCrit('n', Infinity)['5%'], -1.941);
  // fuera del rango tabulado
  assert.equal(T.mackinnonP(3, 'c'), 1);
  assert.equal(T.mackinnonP(-20, 'c'), 0);
  assert.ok(Number.isNaN(T.mackinnonP(NaN, 'c')));
  // el p-valor del 5 % cae cerca del valor crítico asintótico del 5 %
  assert.ok(Math.abs(T.mackinnonP(-2.86154, 'c') - 0.05) < 2e-3);
  assert.ok(Math.abs(T.mackinnonP(-3.41049, 'ct') - 0.05) < 2e-3);
  assert.ok(Math.abs(T.mackinnonP(-1.941, 'n') - 0.05) < 2e-3);
  // monótono
  let prev = 0;
  for (let s = -6; s <= 2; s += 0.25) {
    const p = T.mackinnonP(s, 'c');
    assert.ok(p >= prev, `no monótono en ${s}`);
    prev = p;
  }
});

test('adf: la vía rápida (momentos) y la regresión explícita coinciden en series mal escaladas', (t) => {
  // misma serie con un desplazamiento enorme: el estadístico no debe cambiar
  const { x } = CASES.find((c) => c.name === 'ar1');
  const base = T.adf(x);
  let worst = 0;
  for (const shift of [1e3, 1e6, 1e9]) {
    const o = T.adf(x.map((v) => v + shift));
    worst = Math.max(worst, Math.abs(o.stat - base.stat) / Math.abs(base.stat));
    assert.equal(o.usedLag, base.usedLag);
  }
  t.diagnostic(`peor diferencia relativa con desplazamientos hasta 1e9: ${worst.toExponential(1)}`);
  assert.ok(worst < 1e-5);
  // y con un cambio de escala
  const o2 = T.adf(x.map((v) => v * 1e-9));
  assert.ok(Math.abs(o2.stat - base.stat) < 1e-9 * Math.abs(base.stat));
});

test('adf: entradas degeneradas no lanzan error', () => {
  for (const x of [[], [1], [1, 2, 3], new Float64Array(50).fill(7), [1, 2, NaN, 4, 5, 6, 7, 8]]) {
    const o = T.adf(x);
    assert.ok(Number.isNaN(o.stat) && Number.isNaN(o.pValue) && o.reject === false, JSON.stringify(Array.from(x).slice(0, 4)));
    assert.equal(typeof o.error, 'string');
  }
  // tendencia determinista exacta: regresores colineales o ajuste perfecto
  const lin = Float64Array.from({ length: 60 }, (_, i) => 3 + 0.5 * i);
  const o = T.adf(lin);
  assert.ok(Number.isNaN(o.stat) && typeof o.error === 'string');
  assert.throws(() => T.adf([1, 2, 3, 4, 5], { regression: 'zz' }), { code: 'ARGUMENT' });
  assert.throws(() => T.adf([1, 2, 3, 4, 5], { autolag: 'HQIC' }), { code: 'ARGUMENT' });
  // maxLag excesivo: se recorta en vez de fallar
  const x = CASES.find((c) => c.name === 'short').x;
  const big = T.adf(x, { maxLag: 500, autolag: null });
  assert.equal(big.usedLag, Math.floor(x.length / 2) - 2);
  assert.ok(Number.isFinite(big.stat));
});

test('kpss: estadístico, p-valor y retardos (statsmodels kpss)', (t) => {
  const k = tracker();
  let lower = 0;
  let upper = 0;
  let inner = 0;
  for (const { name, c, x } of CASES) {
    for (const r of c.kpss) {
      const label = `${name} ${r.regression} nlags=${r.nlags}`;
      const o = T.kpss(x, { regression: r.regression, nlags: r.nlags });
      k.cmp('stat', o.stat, r.stat, TOL_STAT, label);
      k.cmp('pValue', o.pValue, r.pValue, TOL_P, label);
      k.exact('lags', o.lags, r.lags, label);
      for (const lv of ['10%', '5%', '2.5%', '1%']) k.exact('critical', o.critical[lv], r.critical[lv], label);
      assert.ok(o.pValue >= 0.01 && o.pValue <= 0.1, label);
      if (o.pValueBound === 'lower') { lower++; assert.equal(o.pValue, 0.1); assert.ok(o.stat <= o.critical['10%']); }
      else if (o.pValueBound === 'upper') { upper++; assert.equal(o.pValue, 0.01); assert.ok(o.stat >= o.critical['1%']); }
      else { inner++; assert.ok(o.pValue > 0.01 && o.pValue < 0.1); }
    }
  }
  t.diagnostic(`p-valor en el tope inferior de la tabla (≥ 0,10): ${lower}; en el superior (≤ 0,01): ${upper}; interpolado: ${inner}`);
  assert.ok(lower > 0 && upper > 0 && inner > 0, 'los tres regímenes del p-valor deben estar cubiertos');
  k.done(t);
});

test('kpss: entradas degeneradas', () => {
  for (const x of [[], [1, 2], new Float64Array(30).fill(2), [1, 2, Infinity, 4, 5]]) {
    const o = T.kpss(x);
    assert.ok(Number.isNaN(o.stat) && o.reject === false && typeof o.error === 'string');
  }
  assert.throws(() => T.kpss([1, 2, 3, 4, 5], { regression: 'n' }), { code: 'ARGUMENT' });
  assert.throws(() => T.kpss([1, 2, 3, 4, 5], { nlags: 'x' }), { code: 'ARGUMENT' });
  assert.equal(typeof T.kpss([1, 2, 3, 4, 5], { nlags: 9 }).error, 'string');
});

test('jarqueBera (statsmodels jarque_bera)', (t) => {
  const k = tracker();
  for (const { name, c, x, d } of CASES) {
    for (const [which, v] of [['level', x], ['diff', d]]) {
      const o = T.jarqueBera(v);
      const r = c.jb[which];
      k.cmp('stat', o.stat, r.stat, TOL_STAT, `${name} ${which}`);
      k.cmp('pValue', o.pValue, r.pValue, TOL_P, `${name} ${which}`);
      k.cmp('skew', o.skew, r.skew, TOL_STAT, `${name} ${which}`);
      k.cmp('kurtosis', o.kurtosis, r.kurtosis, TOL_STAT, `${name} ${which}`);
      assert.ok(Math.abs(o.excessKurtosis - (o.kurtosis - 3)) < 1e-12);
    }
  }
  k.done(t);
  assert.ok(Number.isNaN(T.jarqueBera([1]).stat));
  assert.ok(Number.isNaN(T.jarqueBera([2, 2, 2, 2]).stat));
});

test('ljungBox (statsmodels acorr_ljungbox, con y sin ajuste de grados de libertad)', (t) => {
  const k = tracker();
  for (const { name, c, x, d } of CASES) {
    for (const [which, v] of [['level', x], ['diff', d]]) {
      for (const r of c.ljungBox[which]) {
        const label = `${name} ${which} lags=${r.lags} df=${r.dfAdjust}`;
        const o = T.ljungBox(v, r.lags ?? undefined, r.dfAdjust);
        k.cmp('stat', o.stat, r.stat, TOL_STAT, label);
        k.cmp('pValue', o.pValue, r.pValue, TOL_P, label);
        if (r.lags === null) k.exact('lagsPorDefecto', o.lags, r.usedLags, label);
        assert.equal(o.df, o.lags - r.dfAdjust);
      }
    }
  }
  k.done(t);
  assert.ok(Number.isNaN(T.ljungBox([1, 2, 3, 4, 5, 6], 2, 2).pValue), 'sin grados de libertad no hay p-valor');
  assert.ok(Number.isNaN(T.ljungBox(new Float64Array(20).fill(1), 3).stat));
  assert.throws(() => T.ljungBox([1, 2, 3], 0), { code: 'ARGUMENT' });
});

test('archLM (statsmodels het_arch sobre la serie centrada y sin centrar)', (t) => {
  const k = tracker();
  for (const { name, c, d } of CASES) {
    for (const r of c.archLM.diff) {
      const label = `${name} lags=${r.lags}`;
      const o = T.archLM(d, r.lags);
      k.cmp('stat', o.stat, r.stat, TOL_STAT, label);
      k.cmp('pValue', o.pValue, r.pValue, TOL_P, label);
      k.cmp('fStat', o.fStat, r.fStat, TOL_STAT, label);
      k.cmp('fPValue', o.fPValue, r.fPValue, TOL_P, label);
      const raw = T.archLM(d, r.lags, { demean: false });
      k.cmp('sinCentrar', raw.stat, r.statRaw, TOL_STAT, label);
      k.cmp('sinCentrar.p', raw.pValue, r.pValueRaw, TOL_P, label);
      assert.equal(o.nObs, d.length - r.lags);
    }
  }
  k.done(t);
  // la serie GARCH debe mostrar efectos ARCH y el ruido blanco no
  assert.equal(T.archLM(CASES.find((c) => c.name === 'garch').d, 5).reject, true);
  assert.equal(T.archLM(CASES.find((c) => c.name === 'wn').x, 5).reject, false);
  assert.ok(Number.isNaN(T.archLM(new Float64Array(40).fill(3), 2).stat));
  assert.ok(Number.isNaN(T.archLM([1, 2, 3], 5).stat));
});

test('ksTest (scipy kstest, method = asymp)', (t) => {
  const k = tracker();
  for (const { name, c, d } of CASES) {
    for (const r of c.ks.diff) {
      const s = r.cdf;
      const cdf = s.type === 'norm' ? (v) => normCdf((v - s.loc) / s.scale) : (v) => tCdf((v - s.loc) / s.scale, s.nu);
      const o = T.ksTest(d, cdf);
      k.cmp('stat', o.stat, r.stat, TOL_STAT, `${name} ${s.type}`);
      k.cmp('pValue', o.pValue, r.pValue, TOL_P, `${name} ${s.type}`);
      assert.ok(Math.abs(o.stat - Math.max(o.dPlus, o.dMinus)) === 0);
    }
  }
  k.done(t);
  assert.throws(() => T.ksTest([1, 2, 3], 0.5), { code: 'ARGUMENT' });
  assert.ok(Number.isNaN(T.ksTest([], normCdf).stat));
});

test('kruskalWallis (scipy kruskal, con empates y grupos desiguales)', (t) => {
  const k = tracker();
  let withTies = 0;
  for (const { name, c, x, d } of CASES) {
    for (const [which, v0] of [['level', x], ['diff', d]]) {
      // los log-rendimientos se redondean a 8 decimales (igual que en la referencia)
      const f8 = 10 ** (c.kwDiffRound ?? 0);
      const v = which === 'diff' && c.kwDiffRound ? v0.map((a) => Math.floor(a * f8 + 0.5) / f8) : v0;
      for (const r of c.kruskal[which]) {
        let groups;
        let label;
        if (r.k) {
          const f = 10 ** (r.decimals ?? 0);
          const vv = r.decimals === null ? v : v.map((a) => Math.floor(a * f + 0.5) / f);
          groups = Array.from({ length: r.k }, (_, g) => vv.filter((_, i) => i % r.k === g));
          label = `${name} ${which} k=${r.k} dec=${r.decimals}`;
        } else {
          groups = [0, 1, 2].map((g) => v.slice(r.cuts[g], r.cuts[g + 1]).map((a) => a + g * r.shift));
          label = `${name} ${which} cortes`;
        }
        const o = T.kruskalWallis(groups);
        k.cmp('stat', o.stat, r.stat, TOL_STAT, label);
        k.cmp('pValue', o.pValue, r.pValue, TOL_P, label);
        if (o.tieCorrection < 1) withTies++;
        assert.equal(o.df, groups.length - 1);
      }
    }
  }
  t.diagnostic(`casos con empates: ${withTies}`);
  assert.ok(withTies > 10);
  k.done(t);
  // los grupos vacíos se ignoran; todo igual → sin resultado
  const a = T.kruskalWallis([[1, 2, 3], [], [4, 5, 6]]);
  const b = T.kruskalWallis([[1, 2, 3], [4, 5, 6]]);
  assert.equal(a.stat, b.stat);
  assert.equal(a.nGroups, 2);
  assert.ok(Number.isNaN(T.kruskalWallis([[1, 1], [1, 1]]).stat));
  assert.ok(Number.isNaN(T.kruskalWallis([[1, 2, 3]]).stat));
});

test('varianceRatio (Lo-MacKinlay: arch.unitroot.VarianceRatio y fórmulas escritas aparte)', (t) => {
  const k = tracker();
  for (const { name, c, lx } of CASES) {
    for (const r of c.vr) {
      const o = T.varianceRatio(lx, r.q);
      const label = `${name} q=${r.q}`;
      k.cmp('vr', o.vr, r.vr, TOL_STAT, label);
      k.cmp('stat', o.stat, r.stat, TOL_STAT, label);
      k.cmp('pValue', o.pValue, r.pValue, TOL_P, label);
      k.cmp('statHomo', o.statHomo, r.statHomo, TOL_STAT, label);
      k.cmp('pValueHomo', o.pValueHomo, r.pValueHomo, TOL_P, label);
    }
  }
  k.done(t);
  // lectura: el AR(1) estacionario da VR < 1 (reversión); el paseo aleatorio no se rechaza
  const ar = T.varianceRatio(CASES.find((c) => c.name === 'ar1').x, 8);
  assert.ok(ar.vr < 1 && ar.reject);
  assert.equal(T.varianceRatio(CASES.find((c) => c.name === 'rw').x, 8).reject, false);
  assert.throws(() => T.varianceRatio([1, 2, 3, 4], 1), { code: 'ARGUMENT' });
  assert.ok(Number.isNaN(T.varianceRatio([1, 2, 3, 4], 8).stat));
  assert.ok(Number.isNaN(T.varianceRatio(Float64Array.from({ length: 30 }, (_, i) => i), 2).stat), 'incrementos constantes');
});

test('kupiecPOF (razón de verosimilitudes escrita aparte)', (t) => {
  const k = tracker();
  for (const r of REF.kupiec) {
    const o = T.kupiecPOF(r.x, r.n, r.p);
    k.cmp('stat', o.stat, r.stat, TOL_STAT, JSON.stringify(r));
    k.cmp('pValue', o.pValue, r.pValue, TOL_P, JSON.stringify(r));
    assert.equal(o.rate, r.x / r.n);
    assert.equal(o.expected, r.n * r.p);
  }
  k.done(t);
  // frecuencia observada = teórica → estadístico 0, p-valor 1
  const eq = T.kupiecPOF(50, 1000, 0.05);
  assert.ok(Math.abs(eq.stat) < 1e-12 && Math.abs(eq.pValue - 1) < 1e-6);
  for (const bad of [[5, 0, 0.05], [-1, 10, 0.05], [11, 10, 0.05], [1, 10, 0], [1, 10, 1]]) {
    assert.ok(Number.isNaN(T.kupiecPOF(...bad).stat), JSON.stringify(bad));
  }
});

test('christoffersen: independencia y cobertura condicional', (t) => {
  const k = tracker();
  for (const r of REF.christoffersen) {
    const o = T.christoffersen(r.hits, r.p);
    for (const key of ['n00', 'n01', 'n10', 'n11']) k.exact('transiciones', o[key], r[key], r.name);
    k.cmp('ind.stat', o.independence.stat, r.ind.stat, TOL_STAT, r.name);
    k.cmp('ind.pValue', o.independence.pValue, r.ind.pValue, TOL_P, r.name);
    k.cmp('uc.stat', o.unconditional.stat, r.uc.stat, TOL_STAT, r.name);
    k.cmp('cc.stat', o.conditionalCoverage.stat, r.cc.stat, TOL_STAT, r.name);
    k.cmp('cc.pValue', o.conditionalCoverage.pValue, r.cc.pValue, TOL_P, r.name);
    assert.equal(o.stat, o.independence.stat);
    assert.equal(o.pValue, o.independence.pValue);
    // sin p solo hay contraste de independencia
    const o2 = T.christoffersen(r.hits);
    assert.equal(o2.conditionalCoverage, undefined);
    assert.equal(o2.independence.stat, o.independence.stat);
  }
  k.done(t);
  // lectura: las excedencias de la cadena de Markov llegan en rachas; las iid, no
  const by = Object.fromEntries(REF.christoffersen.map((r) => [r.name, T.christoffersen(r.hits, r.p)]));
  assert.equal(by.markov.independence.reject, true);
  assert.equal(by.iid_5pct.independence.reject, false);
  assert.equal(by.iid_5pct.conditionalCoverage.reject, false);
  assert.equal(by.iid_vs_1pct.unconditional.reject, true);
  // booleanos y entradas mínimas
  assert.equal(T.christoffersen([true, false, false, true, true]).n11, 1);
  assert.ok(Number.isNaN(T.christoffersen([1]).stat));
  assert.ok(Number.isNaN(T.christoffersen([]).independence.stat));
});

test('todos los contrastes devuelven { id, name, h0, stat, pValue, reject }', () => {
  const x = CASES.find((c) => c.name === 'garch').d;
  const lv = CASES.find((c) => c.name === 'garch').lx;
  const outs = [
    T.adf(lv), T.kpss(lv), T.jarqueBera(x), T.ljungBox(x, 10), T.archLM(x, 5), T.ksTest(x, normCdf),
    T.kruskalWallis([x.subarray(0, 300), x.subarray(300)]), T.varianceRatio(lv, 4),
    T.kupiecPOF(7, 250, 0.01), T.christoffersen(Array.from(x, (v) => (v < -0.02 ? 1 : 0)), 0.05),
  ];
  const ids = new Set();
  for (const o of outs) {
    assert.equal(typeof o.id, 'string');
    assert.equal(typeof o.name, 'string');
    assert.ok(o.h0.length > 10, `${o.id}: falta la hipótesis nula`);
    assert.ok(Number.isFinite(o.stat), o.id);
    assert.ok(o.pValue >= 0 && o.pValue <= 1, o.id);
    assert.equal(o.reject, o.pValue < T.ALPHA, o.id);
    assert.equal(o.error, undefined);
    ids.add(o.id);
  }
  assert.equal(ids.size, 10);
});

test('no modifican sus argumentos', () => {
  const x = CASES.find((c) => c.name === 'ar1').x;
  const copy = Float64Array.from(x);
  T.adf(x); T.kpss(x); T.jarqueBera(x); T.ljungBox(x, 5); T.archLM(x, 3); T.ksTest(x, normCdf);
  T.kruskalWallis([x.subarray(0, 100), x.subarray(100)]); T.varianceRatio(x, 4);
  assert.deepEqual(x, copy);
});

test('rendimiento: ADF y KPSS con 35 040 puntos', (t) => {
  const n = 35040;
  const x = new Float64Array(n);
  let s = 12345;
  let v = 0;
  for (let i = 0; i < n; i++) {
    s = (s * 48271) % 2147483647;
    v = 0.99 * v + (s / 2147483647 - 0.5);
    x[i] = 50 + v + 5 * Math.sin((2 * Math.PI * i) / 96);
  }
  const t0 = performance.now();
  const a = T.adf(x);
  const t1 = performance.now();
  const k = T.kpss(x);
  const t2 = performance.now();
  t.diagnostic(`adf ${(t1 - t0).toFixed(0)} ms (maxLag ${a.maxLag}, usado ${a.usedLag}) · kpss ${(t2 - t1).toFixed(0)} ms (${k.lags} retardos)`);
  assert.ok(Number.isFinite(a.stat) && Number.isFinite(k.stat));
  assert.ok(t1 - t0 < 500 && t2 - t1 < 500);
});
