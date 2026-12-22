// Tests de simulate.js: invariancia por trozos, determinismo, corrección estadística de lo
// simulado (cópulas, marginales, GARCH, AR(1), saltos, remuestreo histórico, variables iid),
// tablas internas y el resumen (`summarize`). La igualdad con Python está en tests/parity/.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  simulate, summarize, shockedIds, canonicalIid, iidQuantile, quantile7, poissonTable,
  tScoreTable, evalTScore, IID_PARAMS,
} from '../../app/src/engine/simulate.js';
import { normCdf, normInv, tInv, tCdf, gammaInv, lgamma } from '../../app/src/engine/core/special.js';
import { uniformAt } from '../../app/src/engine/core/philox.js';
import { spearman } from '../../app/src/engine/core/stats.js';
import { createRng } from '../../app/src/engine/core/rng.js';
import {
  fixtureNames, loadFixture, settings, dynVar, shockVar, iidVar, detVar, dep, makeRecipe, equi,
  constVol, vol, meanVar, pearson, fakeResiduals,
} from './kernel.helpers.js';

const NORMAL = { dist: 'normal', nu: null, sample: null };

/** Media y varianza de la distribución lineal a trozos (cuantil tipo 7) de una muestra ordenada. */
function piecewiseMoments(s) {
  let m = 0, m2 = 0;
  for (let i = 0; i + 1 < s.length; i++) { const a = s[i], b = s[i + 1]; m += (a + b) / 2; m2 += (a * a + a * b + b * b) / 3; }
  m /= s.length - 1;
  m2 /= s.length - 1;
  return [m, m2 - m * m];
}
const tInnov = (nu) => ({ dist: 't', nu, sample: null });
const empInnov = (n = 400) => ({ dist: 'empirical', nu: null, sample: fakeResiduals(n) });

// ───────────────────────────────────────────────────────────── forma y pureza ─────

test('simulate: forma de la salida y variables deterministas y por trayectoria', () => {
  const H = 12, N = 30;
  const values = Array.from({ length: H }, (_, k) => 3 + k);
  const vars = [dynVar('a', H, { level: 10 }), detVar('d', values), iidVar('p', 'uniform', { min: 2, max: 5 }, 'perPath'), iidVar('s', 'uniform', { min: 2, max: 5 })];
  const recipe = makeRecipe(settings(H, N), vars);
  const out = simulate(recipe);
  assert.deepEqual(Object.keys(out), ['a', 'd', 'p', 's']);
  for (const id of Object.keys(out)) {
    assert.ok(out[id] instanceof Float64Array);
    assert.equal(out[id].length, N * H);
  }
  const perPath = new Set();
  for (let p = 0; p < N; p++) {
    for (let k = 0; k < H; k++) {
      assert.equal(out.d[p * H + k], values[k]);
      assert.equal(out.p[p * H + k], out.p[p * H]);
      assert.ok(out.s[p * H + k] > 2 && out.s[p * H + k] < 5);
    }
    perPath.add(out.p[p * H]);
  }
  assert.equal(perPath.size, N);
  assert.deepEqual(shockedIds(recipe), ['a', 's']);
  // pathCount por defecto = nPaths − pathStart; pathCount 0 → arrays vacíos
  assert.equal(simulate(recipe, { pathStart: 25 }).a.length, 5 * H);
  assert.equal(simulate(recipe, { pathStart: 3, pathCount: 0 }).a.length, 0);
  assert.throws(() => simulate(recipe, { pathCount: -1 }));
});

test('invariancia por trozos: cualquier trozo coincide bit a bit con la tirada completa (todas las recetas)', () => {
  for (const name of fixtureNames()) {
    const recipe = loadFixture(name);
    const H = recipe.settings.nSteps;
    const total = Math.min(recipe.settings.nPaths, 24);
    const full = simulate(recipe, { pathStart: 0, pathCount: total });
    const cuts = total >= 20 ? [[10, 10], [0, 1], [total - 1, 1], [7, 5]] : [[0, 1], [total - 1, 1]];
    for (const [start, count] of cuts) {
      const part = simulate(recipe, { pathStart: start, pathCount: count });
      for (const v of recipe.variables) {
        assert.deepEqual(part[v.id], full[v.id].slice(start * H, (start + count) * H), `${name}/${v.symbol} trozo ${start}+${count}`);
      }
    }
  }
});

test('determinismo: misma receta → mismas cifras; otra semilla → otras', () => {
  for (const name of ['mixed7_gauss', 'mixed7_t', 'mixed7_hist', 'indep_iid']) {
    const recipe = loadFixture(name);
    const a = simulate(recipe, { pathCount: 16 });
    const b = simulate(JSON.parse(JSON.stringify(recipe)), { pathCount: 16 });
    const other = JSON.parse(JSON.stringify(recipe));
    other.settings.seed = recipe.settings.seed + 1;
    const c = simulate(other, { pathCount: 16 });
    for (const v of recipe.variables) {
      assert.deepEqual(a[v.id], b[v.id]);
      if (v.kind === 'det') {
        assert.deepEqual(a[v.id], c[v.id]);
      } else {
        let equal = 0;
        for (let i = 0; i < a[v.id].length; i++) if (a[v.id][i] === c[v.id][i]) equal++;
        const discrete = v.kind === 'iid' && ['bernoulli', 'poisson'].includes(v.iid.dist);
        assert.ok(equal < (discrete ? 0.9 : 0.01) * a[v.id].length, `${name}/${v.symbol}: ${equal} valores iguales con otra semilla`);
      }
    }
  }
  // las trayectorias más allá de nPaths existen y son distintas de las primeras
  const recipe = loadFixture('mixed7_gauss');
  const beyond = simulate(recipe, { pathStart: recipe.settings.nPaths, pathCount: 2 });
  assert.ok(Number.isFinite(beyond.spot[0]));
  assert.notEqual(beyond.spot[0], simulate(recipe, { pathCount: 1 }).spot[0]);
  // semilla de texto y su equivalente numérica
  const s1 = makeRecipe(settings(5, 3, '20260101'), [dynVar('a', 5)]);
  const s2 = makeRecipe(settings(5, 3, 20260101), [dynVar('a', 5)]);
  assert.deepEqual(simulate(s1).a, simulate(s2).a);
});

// ─────────────────────────────────────────────── corrección estadística ─────

test('cópula gaussiana: la correlación de los shocks reproduce la matriz objetivo', () => {
  const H = 10, N = 20000;
  const R = [
    [1, 0.7, -0.4, 0.2],
    [0.7, 1, -0.1, 0.5],
    [-0.4, -0.1, 1, 0.3],
    [0.2, 0.5, 0.3, 1],
  ];
  // marginales normales: correlación de Pearson = R
  let vars = ['a', 'b', 'c', 'd'].map((id) => shockVar(id, H));
  let out = simulate(makeRecipe(settings(H, N, 11), vars, dep('gaussian', vars, { matrix: R })));
  const se = 1 / Math.sqrt(N * H);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < i; j++) {
      const r = pearson(out[vars[i].id], out[vars[j].id]);
      assert.ok(Math.abs(r - R[i][j]) < 4.5 * se, `Pearson(${i},${j}) = ${r} frente a ${R[i][j]}`);
    }
  }
  // marginales distintas (normal, t, empírica, gamma iid): se conserva la correlación de rangos
  vars = [shockVar('a', H), shockVar('b', H, tInnov(4)), shockVar('c', H, empInnov()), iidVar('d', 'gamma', { shape: 2, scale: 1 })];
  out = simulate(makeRecipe(settings(H, 6000, 12), vars, dep('gaussian', vars, { matrix: R })));
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < i; j++) {
      const rs = spearman(out[vars[i].id], out[vars[j].id]);
      const target = (6 / Math.PI) * Math.asin(R[i][j] / 2);
      assert.ok(Math.abs(rs - target) < 5 / Math.sqrt(6000 * H), `Spearman(${i},${j}) = ${rs} frente a ${target}`);
    }
  }
  // el orden de dependence.ids puede ser distinto del de las variables
  const perm = ['c', 'a', 'd', 'b'];
  const idx = perm.map((id) => ['a', 'b', 'c', 'd'].indexOf(id));
  const Rp = idx.map((i) => idx.map((j) => R[i][j]));
  vars = ['a', 'b', 'c', 'd'].map((id) => shockVar(id, H));
  out = simulate(makeRecipe(settings(H, N, 13), vars, dep('gaussian', vars, { matrix: Rp, ids: perm })));
  assert.ok(Math.abs(pearson(out.a, out.b) - 0.7) < 4.5 * se);
  assert.ok(Math.abs(pearson(out.c, out.d) - 0.3) < 4.5 * se);
});

test('los shocks z tienen media 0 y varianza 1 con cada marginal y en cada modo de dependencia', () => {
  const H = 10, N = 20000;
  const innovs = { normal: NORMAL, t6: tInnov(6), t30: tInnov(30), emp: empInnov(800) };
  const ids = Object.keys(innovs);
  const R = equi(ids.length, 0.35);
  const modes = {
    independent: (vars) => dep('independent', vars),
    gaussian: (vars) => dep('gaussian', vars, { matrix: R }),
    t5: (vars) => dep('t', vars, { matrix: R, nu: 5 }),
    t6: (vars) => dep('t', vars, { matrix: R, nu: 6 }),          // mismo ν que la marginal t6 (atajo)
  };
  for (const [mode, build] of Object.entries(modes)) {
    const vars = ids.map((id) => shockVar(id, H, innovs[id]));
    const out = simulate(makeRecipe(settings(H, N, 21), vars, build(vars)));
    for (const id of ids) {
      const { mean, variance } = meanVar(out[id]);
      const tolVar = id === 't6' ? 0.05 : 0.02;       // la t(6) tiene curtosis 6: su varianza muestral es más ruidosa
      // la marginal empírica es la distribución lineal a trozos (tipo 7) de la muestra: su
      // varianza es algo menor que la de la muestra (aquí 1) porque interpola entre residuos
      const [m0, v0] = id === 'emp' ? piecewiseMoments(innovs.emp.sample) : [0, 1];
      assert.ok(Math.abs(mean - m0) < 0.012, `${mode}/${id}: media ${mean}`);
      assert.ok(Math.abs(variance - v0) < tolVar, `${mode}/${id}: varianza ${variance} frente a ${v0}`);
      if (id === 'emp') assert.ok(v0 > 0.95 && v0 < 1, `varianza de la marginal empírica ${v0}`);
    }
    // la marginal t tiene colas más gruesas que la normal
    const kurt = (x) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] ** 4; return s / x.length; };
    assert.ok(kurt(out.t6) > 4.2 && Math.abs(kurt(out.normal) - 3) < 0.15, `${mode}: curtosis`);
  }
});

test('cópula t: más dependencia en las colas que la gaussiana (misma correlación)', () => {
  const H = 10, N = 20000;
  const R = equi(2, 0.5);
  const build = (mode, nu) => {
    const vars = [shockVar('a', H), shockVar('b', H)];
    return simulate(makeRecipe(settings(H, N, 31), vars, dep(mode, vars, { matrix: R, nu })));
  };
  const q = normInv(0.02);
  const joint = (out) => {
    let both = 0, one = 0;
    for (let i = 0; i < out.a.length; i++) {
      if (out.a[i] < q) { one++; if (out.b[i] < q) both++; }
    }
    return both / one;                       // P(b extremo | a extremo)
  };
  const g = joint(build('gaussian'));
  const t3 = joint(build('t', 3));
  const t30 = joint(build('t', 30));
  assert.ok(g > 0.1 && g < 0.2, `gaussiana ${g}`);                 // ≈ 0,15 para ρ = 0,5 y q = 2 %
  assert.ok(t3 > g + 0.12, `t(3) ${t3} frente a gaussiana ${g}`);    // dependencia de cola de la t(3) con ρ = 0,5: 0,31
  assert.ok(t30 > g - 0.02 && t30 < t3, `t(30) ${t30}`);
  // y la correlación de rangos sigue siendo la de la matriz
  const out = build('t', 3);
  assert.ok(Math.abs(spearman(out.a.subarray(0, 60000), out.b.subarray(0, 60000)) - (6 / Math.PI) * Math.asin(0.25)) < 0.03);
});

test('GARCH, GJR y EWMA: varianza y agrupamiento de volatilidad', () => {
  const H = 1500, N = 150;
  const cases = [
    { name: 'garch', v: vol('garch', { omega: 0.05, alpha: 0.1, beta: 0.8, sigma2Next: 0.5 }), target: 0.05 / (1 - 0.9) },
    { name: 'gjr', v: vol('gjr', { omega: 0.05, alpha: 0.05, gamma: 0.1, beta: 0.8, sigma2Next: 0.5 }), target: 0.05 / (1 - 0.05 - 0.05 - 0.8) },
  ];
  for (const c of cases) {
    const vars = [dynVar('a', H, { phi: 0, vol: c.v })];
    const e = simulate(makeRecipe(settings(H, N, 41), vars)).a;      // con φ = 0 la salida es e_k
    const { mean, variance } = meanVar(e);
    assert.ok(Math.abs(mean) < 0.01, `${c.name}: media ${mean}`);
    assert.ok(Math.abs(variance / c.target - 1) < 0.06, `${c.name}: varianza ${variance} frente a ${c.target}`);
    // agrupamiento: autocorrelación positiva de e²
    let s = 0, n = 0;
    const m2 = variance;
    let v4 = 0;
    for (let p = 0; p < N; p++) {
      for (let k = 1; k < H; k++) { s += (e[p * H + k] ** 2 - m2) * (e[p * H + k - 1] ** 2 - m2); n++; }
      for (let k = 0; k < H; k++) v4 += (e[p * H + k] ** 2 - m2) ** 2;
    }
    const acf1 = (s / n) / (v4 / (N * H));
    assert.ok(acf1 > 0.05, `${c.name}: autocorrelación de e² = ${acf1}`);
  }
  // EWMA: E[σ²_k] se conserva paso a paso (σ² es una martingala). A horizontes largos casi
  // todas las trayectorias se van a volatilidad nula, así que se comprueba en los primeros pasos.
  {
    const He = 6, Ne = 60000;
    const ve = [dynVar('a', He, { phi: 0, vol: vol('ewma', { lambda: 0.9, sigma2Next: 0.7 }) })];
    const ee = simulate(makeRecipe(settings(He, Ne, 43), ve)).a;
    for (let k = 0; k < He; k++) {
      let s2 = 0;
      for (let p = 0; p < Ne; p++) s2 += ee[p * He + k] ** 2;
      assert.ok(Math.abs(s2 / Ne / 0.7 - 1) < 0.03, `ewma paso ${k + 1}: E[e²] = ${s2 / Ne}`);
    }
  }
  // GJR: tras un shock negativo la varianza siguiente es mayor que tras uno positivo
  const vars = [dynVar('a', H, { phi: 0, vol: cases[1].v })];
  const e = simulate(makeRecipe(settings(H, N, 42), vars)).a;
  let neg = 0, nNeg = 0, pos = 0, nPos = 0;
  for (let p = 0; p < N; p++) {
    for (let k = 1; k < H; k++) {
      const prev = e[p * H + k - 1], sq = e[p * H + k] ** 2;
      if (prev < -0.5) { neg += sq; nNeg++; } else if (prev > 0.5) { pos += sq; nPos++; }
    }
  }
  assert.ok(neg / nNeg > 1.1 * (pos / nPos), 'efecto apalancamiento del GJR');
});

test('EGARCH: E[ln σ²] = ω/(1−β) y volatilidad constante exacta', () => {
  // Con α = γ = 0 la recursión es determinista: ln σ²_k → ω/(1−β)
  const H = 400;
  let vars = [dynVar('a', H, { phi: 0, vol: vol('egarch', { omega: -0.2, alpha: 0, gamma: 0, beta: 0.9, absZMean: Math.sqrt(2 / Math.PI), sigma2Next: 1 }) })];
  let e = simulate(makeRecipe(settings(H, 4000, 51), vars)).a;
  let s = 0;
  for (let p = 0; p < 4000; p++) s += e[p * H + H - 1] ** 2;
  assert.ok(Math.abs(s / 4000 / Math.exp(-0.2 / 0.1) - 1) < 0.08);
  // volatilidad constante: Var(e) = σ² y el primer paso usa sigma2Next
  vars = [dynVar('a', 3, { phi: 0, vol: { ...constVol(2), sigma2Next: 9 } })];
  e = simulate(makeRecipe(settings(3, 40000, 52), vars)).a;
  const col = (k) => meanVar(Float64Array.from({ length: 40000 }, (_, p) => e[p * 3 + k])).variance;
  assert.ok(Math.abs(col(0) / 9 - 1) < 0.03);
  assert.ok(Math.abs(col(1) / 4 - 1) < 0.03);
  assert.ok(Math.abs(col(2) / 4 - 1) < 0.03);
});

test('AR(1): la desviación inicial d0 decae como φ^k y la varianza converge a σ²/(1−φ²)', () => {
  const H = 60, N = 8000, phi = 0.9, d0 = 5, sigma = 0.5;
  const center = Array.from({ length: H }, (_, k) => 20 + 0.1 * k);
  const vars = [dynVar('a', H, { phi, d0, sigma, center })];
  const x = simulate(makeRecipe(settings(H, N, 61), vars)).a;
  for (const k of [0, 1, 4, 9, 19, 39, 59]) {
    let s = 0, s2 = 0;
    for (let p = 0; p < N; p++) { const d = x[p * H + k] - center[k]; s += d; s2 += d * d; }
    const mean = s / N;
    const expected = d0 * phi ** (k + 1);
    const varK = sigma * sigma * (1 - phi ** (2 * (k + 1))) / (1 - phi * phi);
    assert.ok(Math.abs(mean - expected) < 4.5 * Math.sqrt(varK / N), `paso ${k + 1}: media ${mean} frente a ${expected}`);
    assert.ok(Math.abs((s2 / N - mean * mean) / varK - 1) < 0.08, `paso ${k + 1}: varianza`);
  }
  // paseo aleatorio en logaritmos: la mediana sigue exp(centro) y la varianza del log crece linealmente
  const vars2 = [dynVar('b', H, { transform: 'log', sigma: 0.02, level: Math.log(50) })];
  const y = simulate(makeRecipe(settings(H, N, 62), vars2)).b;
  const lastLog = Float64Array.from({ length: N }, (_, p) => Math.log(y[p * H + H - 1]));
  const mv = meanVar(lastLog);
  assert.ok(Math.abs(mv.mean - Math.log(50)) < 4.5 * Math.sqrt(H * 0.0004 / N));
  assert.ok(Math.abs(mv.variance / (H * 0.0004) - 1) < 0.07);
  assert.ok(y.every((v) => v > 0));
});

test('saltos: frecuencia de Poisson, compensación de la media y varianza', () => {
  const H = 50, N = 4000, lambda = 0.15, mu = 0.4, sj = 0.3;
  // sin difusión (σ = 0): e_k = J_k − λμ, así que los pasos sin salto valen exactamente −λμ
  const vars = [dynVar('a', H, { phi: 0, vol: constVol(0), jumps: { lambda, mu, sigma: sj } })];
  const e = simulate(makeRecipe(settings(H, N, 71), vars)).a;
  let withJump = 0;
  for (let i = 0; i < e.length; i++) if (e[i] !== -lambda * mu) withJump++;
  const freq = withJump / e.length;
  const expected = 1 - Math.exp(-lambda);
  assert.ok(Math.abs(freq - expected) < 4.5 * Math.sqrt(expected * (1 - expected) / e.length), `frecuencia ${freq} frente a ${expected}`);
  const { mean, variance } = meanVar(e);
  const varJ = lambda * (mu * mu + sj * sj);
  assert.ok(Math.abs(mean) < 4.5 * Math.sqrt(varJ / e.length), `media compensada ${mean}`);
  assert.ok(Math.abs(variance / varJ - 1) < 0.05, `varianza ${variance} frente a ${varJ}`);
  // muchos saltos por paso: N ~ Poisson(6) → media de J = 6μ, varianza 6(μ² + σ²)
  const vars2 = [dynVar('a', H, { phi: 0, vol: constVol(0), jumps: { lambda: 6, mu: 1, sigma: 0.5 } })];
  const e2 = simulate(makeRecipe(settings(H, N, 72), vars2)).a;
  const m2 = meanVar(e2);
  assert.ok(Math.abs(m2.mean) < 4.5 * Math.sqrt(7.5 / e2.length));
  assert.ok(Math.abs(m2.variance / 7.5 - 1) < 0.04);
  // λ = 0: nunca hay saltos
  const vars3 = [dynVar('a', 5, { phi: 0, vol: constVol(0), jumps: { lambda: 0, mu: 1, sigma: 1 } })];
  assert.ok(simulate(makeRecipe(settings(5, 100, 73), vars3)).a.every((v) => v === 0));
});

test('remuestreo histórico: cada paso toma una fila entera del histórico; bloques consecutivos', () => {
  const rows = 50, H = 40, N = 2000;
  const rng = createRng(5);
  const Z = { a: Array.from({ length: rows }, () => rng.normal()), b: [] };
  Z.b = Z.a.map((x, i) => 1000 * (i + 1) + x);                 // identifica la fila sin ambigüedad
  const vars = [shockVar('a', H), shockVar('b', H), shockVar('c', H, tInnov(5))];
  for (const blockLength of [1, 5]) {
    const out = simulate(makeRecipe(settings(H, N, 81), vars, dep('historical', vars, { rows, blockLength, Z })));
    const counts = new Float64Array(rows);
    let consecutive = 0, pairs = 0;
    for (let p = 0; p < N; p++) {
      let prev = -1;
      for (let k = 0; k < H; k++) {
        const b = out.b[p * H + k];
        const r = Math.round(b / 1000) - 1;
        assert.ok(r >= 0 && r < rows);
        assert.equal(b, Z.b[r]);
        assert.equal(out.a[p * H + k], Z.a[r]);               // misma fila para las dos variables
        counts[r]++;
        if (k > 0) { pairs++; if (r === (prev + 1) % rows) consecutive++; }
        prev = r;
      }
    }
    // todas las filas se usan con frecuencia parecida
    let chi = 0;
    for (let r = 0; r < rows; r++) chi += (counts[r] - (N * H) / rows) ** 2 / ((N * H) / rows);
    assert.ok(chi < (blockLength === 1 ? 110 : 400), `ji-cuadrado ${chi}`);
    const expected = blockLength === 1 ? 1 / rows : (1 - 1 / blockLength) + (1 / blockLength) / rows;
    assert.ok(Math.abs(consecutive / pairs - expected) < 0.01, `bloque ${blockLength}: filas consecutivas ${consecutive / pairs} frente a ${expected}`);
    // la variable sin columna se sortea aparte con su marginal (varianza 1) e independiente
    const mv = meanVar(out.c);
    assert.ok(Math.abs(mv.mean) < 0.02 && Math.abs(mv.variance - 1) < 0.08);
    assert.ok(Math.abs(pearson(out.c, out.a)) < 0.02);
  }
});

test('variables iid: media y varianza teóricas de cada distribución', () => {
  const H = 20, N = 4000;
  const G = (x) => Math.exp(lgamma(x));
  const emp = [-3.1, -1.2, -0.4, 0, 0.3, 0.35, 0.9, 1.7, 2.2, 6.5];
  const cases = {
    normal: [{ mu: 5, sigma: 2 }, 5, 4],
    lognormal: [{ mu: 0.5, sigma: 0.4 }, Math.exp(0.5 + 0.08), (Math.exp(0.16) - 1) * Math.exp(1 + 0.16)],
    t: [{ nu: 6, loc: 1, scale: 2 }, 1, 4 * 6 / 4],
    uniform: [{ min: 2, max: 7 }, 4.5, 25 / 12],
    triangular: [{ min: 1, mode: 3, max: 8 }, 4, (1 + 9 + 64 - 3 - 8 - 24) / 18],
    pert: [{ min: 1, mode: 3, max: 8, lambda: 4 }, (1 + 12 + 8) / 6, ((21 / 6 - 1) * (8 - 21 / 6)) / 7],
    beta: [{ alpha: 2, beta: 5, min: 10, max: 20 }, 10 + 10 * 2 / 7, 100 * (2 * 5) / (49 * 8)],
    gamma: [{ shape: 2.5, scale: 1.5 }, 3.75, 2.5 * 2.25],
    weibull: [{ shape: 1.8, scale: 3 }, 3 * G(1 + 1 / 1.8), 9 * (G(1 + 2 / 1.8) - G(1 + 1 / 1.8) ** 2)],
    exponential: [{ rate: 0.4 }, 2.5, 6.25],
    bernoulli: [{ p: 0.3 }, 0.3, 0.21],
    poisson: [{ lambda: 2.2 }, 2.2, 2.2],
    empirical: [{ sample: emp }, ...piecewiseMoments(emp)],
  };
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(IID_PARAMS).sort());
  const names = Object.keys(cases);
  const R = equi(names.length, 0.2);
  for (const mode of ['independent', 'gaussian', 't']) {
    const vars = names.map((d) => iidVar(d, d, cases[d][0]));
    const out = simulate(makeRecipe(settings(H, N, 91), vars, dep(mode, vars, { matrix: R, nu: 7 })));
    for (const d of names) {
      const [, m, v] = cases[d];
      const got = meanVar(out[d]);
      const kurtAllowance = d === 't' || d === 'lognormal' ? 3 : 1;
      assert.ok(Math.abs(got.mean - m) < 4.5 * kurtAllowance * Math.sqrt(v / (N * H)), `${mode}/${d}: media ${got.mean} frente a ${m}`);
      assert.ok(Math.abs(got.variance / v - 1) < 0.06 * kurtAllowance, `${mode}/${d}: varianza ${got.variance} frente a ${v}`);
    }
    // soportes
    assert.ok(out.uniform.every((x) => x > 2 && x < 7));
    assert.ok(out.triangular.every((x) => x >= 1 && x <= 8));
    assert.ok(out.pert.every((x) => x >= 1 && x <= 8));
    assert.ok(out.beta.every((x) => x >= 10 && x <= 20));
    assert.ok(out.bernoulli.every((x) => x === 0 || x === 1));
    assert.ok(out.poisson.every((x) => Number.isInteger(x) && x >= 0));
    assert.ok(out.empirical.every((x) => x >= -3.1 && x <= 6.5));
    assert.ok(out.gamma.every((x) => x > 0) && out.weibull.every((x) => x > 0) && out.exponential.every((x) => x > 0) && out.lognormal.every((x) => x > 0));
  }
  // por trayectoria: mismas distribuciones, un valor por trayectoria
  const vars = names.map((d) => iidVar(d, d, cases[d][0], 'perPath'));
  const out = simulate(makeRecipe(settings(2, 40000, 92), vars));
  for (const d of names) {
    const first = Float64Array.from({ length: 40000 }, (_, p) => out[d][2 * p]);
    assert.ok(first.every((x, p) => x === out[d][2 * p + 1]));
    const [, m, v] = cases[d];
    const got = meanVar(first);
    assert.ok(Math.abs(got.mean - m) < 4.5 * 3 * Math.sqrt(v / 40000), `perPath/${d}: media ${got.mean} frente a ${m}`);
  }
});

// ───────────────────────────────────────────────────────── piezas internas ─────

test('iidQuantile: valores exactos y simetría de colas', () => {
  const close = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} frente a ${b}`);
  close(iidQuantile({ dist: 'normal', params: { mu: 5, sigma: 2 } }, 0.5), 5);
  close(iidQuantile({ dist: 'normal', params: { mu: 5, sigma: 2 } }, 0.975), 5 + 2 * 1.959963984540054);
  close(iidQuantile({ dist: 'lognormal', params: { mu: 1, sigma: 0.5 } }, 0.5), Math.E);
  close(iidQuantile({ dist: 'uniform', params: { min: 2, max: 7 } }, 0.3), 3.5);
  close(iidQuantile({ dist: 'triangular', params: { min: 0, mode: 1, max: 2 } }, 0.125), 0.5);
  close(iidQuantile({ dist: 'triangular', params: { min: 0, mode: 1, max: 2 } }, 0.875), 1.5);
  close(iidQuantile({ dist: 'triangular', params: { min: 0, mode: 0, max: 2 } }, 0.75), 1);          // moda en un extremo
  close(iidQuantile({ dist: 'exponential', params: { rate: 2 } }, 1 - Math.exp(-3)), 1.5, 1e-11);
  close(iidQuantile({ dist: 'weibull', params: { shape: 2, scale: 3 } }, 1 - Math.exp(-4)), 6, 1e-11);
  close(iidQuantile({ dist: 'beta', params: { alpha: 1, beta: 1, min: 10, max: 20 } }, 0.25), 12.5, 1e-11);
  close(iidQuantile({ dist: 'beta', params: { alpha: 2, beta: 1 } }, 0.49), 0.7, 1e-11);              // F = x²
  close(iidQuantile({ dist: 'gamma', params: { shape: 1, scale: 4 } }, 1 - Math.exp(-2)), 8, 1e-11);  // exponencial
  close(iidQuantile({ dist: 'pert', params: { min: 0, mode: 0.5, max: 1 } }, 0.5), 0.5, 1e-11);       // simétrica
  close(iidQuantile({ dist: 't', params: { nu: 1, loc: 0, scale: 1 } }, 0.75), 1, 1e-11);             // Cauchy
  close(iidQuantile({ dist: 't', params: { nu: 5, loc: 2, scale: 3 } }, 0.9), 2 + 3 * tInv(0.9, 5), 1e-11);
  assert.equal(iidQuantile({ dist: 'bernoulli', params: { p: 0.3 } }, 0.7), 0);
  assert.equal(iidQuantile({ dist: 'bernoulli', params: { p: 0.3 } }, 0.7000001), 1);
  assert.equal(iidQuantile({ dist: 'poisson', params: { lambda: 2 } }, 0.1), 0);                       // F(0) = 0,1353
  assert.equal(iidQuantile({ dist: 'poisson', params: { lambda: 2 } }, 0.5), 2);                       // F(1) = 0,406, F(2) = 0,677
  close(iidQuantile({ dist: 'empirical', params: { sample: [1, 2, 4] } }, 0.75), 3);
  // colas extremas: finitas y monótonas
  for (const iid of [{ dist: 'gamma', params: { shape: 2.5, scale: 1 } }, { dist: 't', params: { nu: 3 } }, { dist: 'weibull', params: { shape: 1.5, scale: 1 } }, { dist: 'lognormal', params: { mu: 0, sigma: 1 } }]) {
    let prev = -Infinity;
    for (const u of [2 ** -54, 1e-12, 1e-6, 0.01, 0.5, 0.99, 1 - 1e-6, 1 - 1e-12, 1 - 2 ** -53]) {
      const q = iidQuantile(iid, u);
      assert.ok(Number.isFinite(q) && q > prev, `${iid.dist} en u = ${u}: ${q}`);
      prev = q;
    }
  }
});

test('tabla de la t: coincide con la evaluación directa a mejor que 1e-11', () => {
  const rng = createRng(1001);
  for (const nu of [2.05, 3, 4.5, 8, 30, 200]) {
    const table = tScoreTable(nu);
    assert.equal(tScoreTable(nu), table);                       // se reutiliza
    let worst = 0;
    for (let i = 0; i < 4000; i++) {
      const g = i < 200 ? i / 128 + (i % 2) * 1e-9 : rng.next() * 8.49;       // nodos, casi nodos y puntos al azar
      const direct = g === 0 ? 0 : -tInv(normCdf(-g), nu);
      const got = evalTScore(table, g);
      const err = direct === 0 ? Math.abs(got) : Math.abs(got - direct) / direct;
      if (err > worst) worst = err;
      assert.ok(evalTScore(table, -g) === -got);            // función impar
    }
    assert.ok(worst < 1e-11, `ν = ${nu}: peor error relativo ${worst}`);
    // fuera de la tabla: evaluación directa, continua con la tabla
    const edge = evalTScore(table, 8.4999999), out = evalTScore(table, 8.5000001), far = evalTScore(table, 12);
    assert.ok(out > edge && Math.abs(out / edge - 1) < 1e-6);
    assert.ok(Number.isFinite(far) && far > out);
  }
});

test('poissonTable y quantile7', () => {
  for (const lambda of [0.001, 0.5, 3, 25.5, 400]) {
    const { nLo, cdf } = poissonTable(lambda);
    assert.equal(cdf[cdf.length - 1], 1);
    for (let i = 1; i < cdf.length; i++) assert.ok(cdf[i] >= cdf[i - 1]);
    // comparación con la suma directa de la función de masa
    let p = Math.exp(-lambda + nLo * Math.log(lambda) - lgamma(nLo + 1));
    let acc = 0;
    if (nLo > 0) {
      // masa por debajo de nLo: despreciable (< 1e-15)
      assert.ok(cdf[0] < 1e-13 || nLo === 0);
    }
    for (let i = 0; i < cdf.length; i++) {
      acc += p;
      assert.ok(Math.abs(cdf[i] - acc) < 1e-11, `λ = ${lambda}, n = ${nLo + i}: ${cdf[i]} frente a ${acc}`);
      p = p * lambda / (nLo + i + 1);
    }
  }
  assert.deepEqual(Array.from(poissonTable(0).cdf), [1]);
  assert.throws(() => poissonTable(-1));
  const s = Float64Array.of(1, 2, 4, 8);
  assert.equal(quantile7(s, 0), 1);
  assert.equal(quantile7(s, 1), 8);
  assert.equal(quantile7(s, 0.5), 3);
  assert.equal(quantile7(s, 1 / 3), 2);
  assert.ok(Math.abs(quantile7(s, 0.9) - (4 + 0.7 * 4)) < 1e-12);
  assert.equal(quantile7(Float64Array.of(7), 0.3), 7);
  // misma aritmética que numpy.quantile (para g ≥ 0,5 usa b − (b − a)·(1 − g)): valores de
  // np.quantile en puntos donde la interpolación directa a + (b − a)·g da otro último bit
  const ref = Float64Array.of(-3.1, -1.2, -0.4, 0, 0.3, 0.35, 0.9, 1.7, 2.2, 6.5);
  for (const [u, q] of [[0.07042057615419683, -1.8958081477632343], [0.308709743204562, -0.08864492446357666], [0.061920235148452574, -2.041163978961461],
    [0.31518274714343164, -0.0653421102836461], [0.3143196287038529, -0.06844933666612966], [0.07866975863495762, -1.7547471273422248]]) {
    assert.equal(quantile7(ref, u), q);
  }
  assert.ok(Number.isNaN(quantile7(new Float64Array(0), 0.3)));
});

test('canonicalIid: alias, valores por defecto y errores en castellano', () => {
  assert.deepEqual(canonicalIid('normal', { mean: 1, sd: 2 }), { mu: 1, sigma: 2 });
  assert.deepEqual(canonicalIid('uniform', { a: 0, b: 3 }), { min: 0, max: 3 });
  assert.deepEqual(canonicalIid('triangular', { a: 0, c: 1, b: 3 }), { min: 0, mode: 1, max: 3 });
  assert.deepEqual(canonicalIid('pert', { min: 0, mode: 1, max: 3 }), { min: 0, mode: 1, max: 3, lambda: 4 });
  assert.deepEqual(canonicalIid('beta', { a: 2, b: 3 }), { alpha: 2, beta: 3, min: 0, max: 1 });
  assert.deepEqual(canonicalIid('gamma', { k: 2, theta: 3 }), { shape: 2, scale: 3 });
  assert.deepEqual(canonicalIid('gamma', { shape: 2, rate: 4 }), { shape: 2, scale: 0.25 });
  assert.deepEqual(canonicalIid('exponential', { mean: 4 }), { rate: 0.25 });
  assert.deepEqual(canonicalIid('t', { df: 5 }), { nu: 5, loc: 0, scale: 1 });
  assert.deepEqual(canonicalIid('poisson', { mean: 3 }), { lambda: 3 });
  assert.deepEqual(canonicalIid('empirical', { values: new Float64Array([3, 1, 2]) }), { sample: [1, 2, 3] });
  assert.throws(() => canonicalIid('cauchy', {}), /desconocida/);
  assert.throws(() => canonicalIid('normal', { mu: 1 }), /falta el parámetro «sigma»/);
  assert.throws(() => canonicalIid('uniform', { min: 3, max: 1 }), /max debe ser/);
  assert.throws(() => canonicalIid('triangular', { min: 0, mode: 5, max: 3 }), /moda/);
  assert.throws(() => canonicalIid('bernoulli', { p: 1.5 }), /entre 0 y 1/);
  assert.throws(() => canonicalIid('empirical', { sample: [] }), /muestra/);
});

test('recetas incoherentes: errores claros', () => {
  const H = 4;
  const ok = () => [shockVar('a', H), shockVar('b', H)];
  assert.throws(() => simulate(makeRecipe(settings(H, 2), [{ ...shockVar('a', H), kind: 'otra' }])), /tipo de variable desconocido/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), [{ ...shockVar('a', H), center: [1, 2] }])), /senda central/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), [dynVar('a', H, { vol: vol('garch', { omega: 1 }) })])), /falta vol\.alpha/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), [dynVar('a', H, { innov: { dist: 't', nu: 2 } })])), /nu > 2/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), ok(), { mode: 'gaussian', ids: ['a', 'b'], matrix: null, chol: null })), /Cholesky/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), ok(), { mode: 'gaussian', ids: ['a'], matrix: [[1]], chol: [[1]] })), /dependence\.ids/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), ok(), { mode: 'cubica', ids: ['a', 'b'] })), /modo de dependencia desconocido/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), ok(), { mode: 'historical', ids: ['a', 'b'], hist: null })), /dependence\.hist/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), [iidVar('x', 'gamma', { k: 2 })])), /parámetro numérico «shape»/);
  assert.throws(() => simulate(makeRecipe(settings(H, 2), [shockVar('a', H), shockVar('a', H)])), /repetidos/);
});

// ───────────────────────────────────────────────────────────────── resumen ─────

function exactPercentile(column, q) {
  const s = Float64Array.from(column).sort();
  return quantile7(s, q);
}

test('summarize (todo cabe): bandas exactas, media, centro, muestras y trayectorias guardadas', async () => {
  const recipe = loadFixture('mixed7_gauss');
  recipe.settings.nPaths = 300;
  const H = recipe.settings.nSteps, N = 300;
  const full = simulate(recipe);
  const progress = [];
  let ticks = 0;
  const summary = await summarize(recipe, { onProgress: (p) => progress.push(p), tick: async () => { ticks++; }, chunk: 37, now: () => 5 });
  assert.equal(summary.meta.nPaths, N);
  assert.equal(summary.meta.nSteps, H);
  assert.equal(summary.meta.seed, recipe.settings.seed);
  assert.equal(summary.meta.freq, 'D');
  assert.deepEqual(summary.meta.times, recipe.settings.times);
  assert.equal(summary.meta.elapsedMs, 0);
  assert.equal(summary.meta.bandsMethod, 'exact');
  assert.equal(summary.meta.stored, true);
  assert.ok(ticks >= Math.ceil(N / 37));
  assert.equal(progress[progress.length - 1].fraction, 1);
  assert.equal(progress[progress.length - 1].value, 1);
  assert.equal(progress[progress.length - 1].done, N);
  for (let i = 1; i < progress.length; i++) assert.ok(progress[i].done > progress[i - 1].done);
  const f32 = (x) => Math.fround(x);
  for (const v of recipe.variables) {
    const s = summary.variables[v.id];
    const x = full[v.id];
    assert.deepEqual(s.bands.p, [1, 5, 10, 25, 50, 75, 90, 95, 99]);
    assert.equal(s.bands.values.length, 9);
    assert.ok(s.stored instanceof Float32Array && s.stored.length === N * H);
    for (let i = 0; i < x.length; i += 97) assert.equal(s.stored[i], f32(x[i]));
    assert.ok(s.last instanceof Float64Array && s.last.length === N);
    for (let p = 0; p < N; p++) assert.equal(s.last[p], x[p * H + H - 1]);
    for (const k of [0, 7, H - 1]) {
      const col = Float64Array.from({ length: N }, (_, p) => f32(x[p * H + k]));
      s.bands.p.forEach((pc, q) => {
        const exact = exactPercentile(col, pc / 100);
        assert.ok(Math.abs(s.bands.values[q][k] - exact) <= 1e-6 * Math.max(1, Math.abs(exact)), `${v.symbol} p${pc} paso ${k}`);
      });
      let m = 0;
      for (let p = 0; p < N; p++) m += x[p * H + k];
      assert.ok(Math.abs(s.mean[k] - m / N) <= 1e-6 * Math.max(1, Math.abs(m / N)));
    }
    for (let q = 1; q < 9; q++) for (let k = 0; k < H; k++) assert.ok(s.bands.values[q][k] >= s.bands.values[q - 1][k]);
    assert.equal(s.samplePaths.length, 40);
    summary.meta.samplePathIndex.forEach((p, i) => {
      assert.equal(p, Math.floor(i * N / 40));
      for (const k of [0, H - 1]) assert.equal(s.samplePaths[i][k], f32(x[p * H + k]));
    });
    assert.equal(s.center.length, H);
    if (v.kind === 'dynamic') assert.equal(s.center[3], f32(v.transform === 'log' ? Math.exp(v.center[3]) : v.center[3]));
  }
  assert.equal(summary.variables.prima.center[0], f32(iidQuantile(recipe.variables[6].iid, 0.5)));
  // el tamaño de los bloques no cambia nada
  const again = await summarize(recipe, { chunk: 300, now: () => 0 });
  assert.deepEqual(again.variables.gas.bands.values[4], summary.variables.gas.bands.values[4]);
  assert.deepEqual(again.variables.gas.mean, summary.variables.gas.mean);
  // opciones: percentiles y número de muestras
  const few = await summarize(recipe, { percentiles: [50], sampleCount: 3 });
  assert.equal(few.variables.spot.bands.values.length, 1);
  assert.equal(few.variables.spot.samplePaths.length, 3);
  assert.ok(few.meta.elapsedMs >= 0);
});

test('summarize (no cabe): histograma con bordes del piloto, preciso frente a los percentiles exactos', async () => {
  const H = 30, N = 6000;
  const vars = [
    dynVar('rw', H, { transform: 'log', sigma: 0.03, level: Math.log(40) }),
    dynVar('garch', H, { phi: 0.9, d0: 2, vol: vol('garch', { omega: 0.02, alpha: 0.1, beta: 0.85, sigma2Next: 0.4 }), innov: tInnov(5), level: 10 }),
    iidVar('bern', 'bernoulli', { p: 0.3 }),
    iidVar('pois', 'poisson', { lambda: 3 }),
    detVar('det', Array.from({ length: H }, (_, k) => k)),
    iidVar('pp', 'gamma', { shape: 2, scale: 1 }, 'perPath'),
  ];
  const recipe = makeRecipe(settings(H, N, 111), vars, dep('gaussian', vars, { matrix: equi(4, 0.3) }));
  const full = simulate(recipe);
  const summary = await summarize(recipe, { storeLimit: 200000 });            // 1 080 000 valores > límite
  assert.equal(summary.meta.bandsMethod, 'histogram');
  assert.equal(summary.meta.stored, false);
  assert.ok(summary.meta.bins >= 8 && summary.meta.pilotPaths >= 32 && summary.meta.pilotPaths < N);
  for (const v of vars) {
    const s = summary.variables[v.id];
    const x = full[v.id];
    assert.equal(s.stored, null);
    assert.equal(s.last.length, N);
    assert.equal(s.last[N - 1], x[N * H - 1]);
    assert.equal(s.samplePaths.length, 40);
    for (const k of [0, 9, H - 1]) {
      const col = Float64Array.from({ length: N }, (_, p) => x[p * H + k]);
      const spread = exactPercentile(col, 0.75) - exactPercentile(col, 0.25);
      let m = 0;
      for (let p = 0; p < N; p++) m += col[p];
      assert.ok(Math.abs(s.mean[k] - m / N) <= 1e-6 * Math.max(1, Math.abs(m / N)), `${v.id}: media exacta`);
      s.bands.p.forEach((pc, q) => {
        const exact = exactPercentile(col, pc / 100);
        const got = s.bands.values[q][k];
        if (v.kind !== 'dynamic') {
          // discretas, deterministas: sin interpolar entre valores distintos más de lo que hace el percentil exacto
          assert.ok(Math.abs(got - exact) <= (v.id === 'pp' ? 0.03 * spread : 1e-6), `${v.id} p${pc} paso ${k}: ${got} frente a ${exact}`);
        } else {
          // error ≪ error de muestreo: menos del 2 % del rango intercuartílico (en la práctica ~0,1 %)
          assert.ok(Math.abs(got - exact) <= 0.02 * spread, `${v.id} p${pc} paso ${k}: ${got} frente a ${exact} (IQR ${spread})`);
        }
      });
    }
  }
});

test('summarize: cancelación y errores', async () => {
  const recipe = loadFixture('mixed7_gauss');
  recipe.settings.nPaths = 200;
  let calls = 0;
  await assert.rejects(
    summarize(recipe, { chunk: 10, shouldCancel: () => ++calls > 3 }),
    (err) => err.cancelled === true && /cancelada/.test(err.message),
  );
  assert.equal(calls, 4);                                   // se comprueba antes de cada bloque
  await assert.rejects(summarize(recipe, { shouldCancel: () => true }), (err) => err.cancelled === true);
  // también en modo histograma
  calls = 0;
  await assert.rejects(summarize(recipe, { storeLimit: 1000, chunk: 5, shouldCancel: () => ++calls > 20 }), (err) => err.cancelled === true);
  const bad = makeRecipe(settings(3, 0), [dynVar('a', 3)]);
  await assert.rejects(summarize(bad), /nPaths/);
});

// ──────────────────────────────── transcripción literal de la especificación ─────

/**
 * Implementación de referencia escrita siguiendo ARCHITECTURE.md §5–§6 al pie de la letra
 * (sin tablas, sin probabilidades de cola, Poisson sumando la función de masa): sirve para
 * comprobar que el núcleo implementa esa especificación y no solo que JS y Python coinciden.
 */
function literalSimulate(recipe, nPaths) {
  const { seed, nSteps: H } = recipe.settings;
  const vars = recipe.variables;
  const dep = recipe.dependence;
  const U = (k, p, stream) => uniformAt(seed, k - 1, p, stream, 0);
  const type7 = (s, u) => { const h = (s.length - 1) * u, lo = Math.floor(h); return lo >= s.length - 1 ? s[s.length - 1] : s[lo] + (h - lo) * (s[lo + 1] - s[lo]); };
  const Q = (v, u) => {
    if (v.kind === 'iid') {
      const P = v.iid.params;
      if (v.iid.dist === 'gamma') return P.scale * gammaInv(u, P.shape);
      if (v.iid.dist === 'uniform') return P.min + (P.max - P.min) * u;
      throw new Error('distribución no prevista en la referencia');
    }
    if (v.innov.dist === 'normal') return normInv(u);
    if (v.innov.dist === 't') return tInv(u, v.innov.nu) * Math.sqrt((v.innov.nu - 2) / v.innov.nu);
    return type7(v.innov.sample, u);
  };
  const isNormal = (v) => v.kind === 'dynamic' && v.innov.dist === 'normal';
  const pos = new Map(vars.map((v, j) => [v.id, j]));
  const shocked = vars.filter((v) => v.kind === 'dynamic' || (v.kind === 'iid' && v.iid.draw !== 'perPath'));
  const out = Object.fromEntries(vars.map((v) => [v.id, new Float64Array(nPaths * H)]));
  for (let p = 0; p < nPaths; p++) {
    const state = vars.map((v) => ({ d: v.d0, s2: v.vol ? v.vol.sigma2Next : 0 }));
    let r = 0;
    for (let k = 1; k <= H; k++) {
      const z = new Map();
      if (dep.mode === 'independent') {
        for (const v of shocked) z.set(v.id, Q(v, U(k, p, pos.get(v.id) * 16)));
      } else if (dep.mode === 'gaussian' || dep.mode === 't') {
        const e = dep.ids.map((id) => normInv(U(k, p, pos.get(id) * 16)));
        const w = dep.mode === 't' ? 2 * gammaInv(U(k, p, 0xFFFF0), dep.nu / 2) / dep.nu : 1;
        dep.ids.forEach((id, i) => {
          let g = 0;
          for (let j = 0; j <= i; j++) g += dep.chol[i][j] * e[j];
          const v = vars[pos.get(id)];
          if (dep.mode === 'gaussian') z.set(id, isNormal(v) ? g : Q(v, normCdf(g)));
          else z.set(id, Q(v, tCdf(g / Math.sqrt(w), dep.nu)));
        });
      } else {
        const { rows, blockLength, Z } = dep.hist;
        if (k === 1 || blockLength === 1 || U(k, p, 0xFFFF2) < 1 / blockLength) r = Math.floor(U(k, p, 0xFFFF1) * rows);
        else r = (r + 1) % rows;
        for (const v of shocked) z.set(v.id, Z[v.id] ? Z[v.id][r] : Q(v, U(k, p, pos.get(v.id) * 16)));
      }
      vars.forEach((v, j) => {
        let y;
        if (v.kind === 'det') y = v.values[k - 1];
        else if (v.kind === 'iid') y = v.iid.draw === 'perPath' ? Q(v, uniformAt(seed, 0, p, j * 16 + 3, 0)) : z.get(v.id);
        else {
          const st = state[j];
          const zk = z.get(v.id);
          let e = Math.sqrt(st.s2) * zk;
          if (v.jumps) {
            const u1 = U(k, p, j * 16 + 1);
            let n = 0, pmf = Math.exp(-v.jumps.lambda), cdf = pmf;
            while (cdf < u1 && n < 500) { n++; pmf *= v.jumps.lambda / n; cdf += pmf; }
            const J = n * v.jumps.mu + Math.sqrt(n) * v.jumps.sigma * normInv(U(k, p, j * 16 + 2));
            e = e + J - v.jumps.lambda * v.jumps.mu;
          }
          st.d = v.phi * st.d + e;
          const x = v.center[k - 1] + st.d;
          y = v.transform === 'log' ? Math.exp(x) : x;
          const o = v.vol;
          if (o.type === 'const') st.s2 = o.sigma * o.sigma;
          else if (o.type === 'ewma') st.s2 = o.lambda * st.s2 + (1 - o.lambda) * e * e;
          else if (o.type === 'garch') st.s2 = o.omega + o.alpha * e * e + o.beta * st.s2;
          else if (o.type === 'gjr') st.s2 = o.omega + (o.alpha + o.gamma * (e < 0 ? 1 : 0)) * e * e + o.beta * st.s2;
          else st.s2 = Math.exp(o.omega + o.beta * Math.log(st.s2) + o.alpha * (Math.abs(zk) - o.absZMean) + o.gamma * zk);
        }
        out[v.id][p * H + (k - 1)] = y;
      });
    }
  }
  return out;
}

test('el núcleo coincide con una transcripción literal de la especificación (secciones 5 y 6)', () => {
  const H = 25, N = 40;
  const center = (level) => Array.from({ length: H }, (_, k) => Math.log(level) + 0.002 * k);
  const build = () => [
    dynVar('a', H, { transform: 'log', phi: 0.9, d0: 0.2, sigma: 0.03, center: center(50), jumps: { lambda: 0.3, mu: 0.1, sigma: 0.2 } }),
    detVar('fijo', Array.from({ length: H }, (_, k) => 10 - k)),
    dynVar('b', H, { transform: 'log', innov: tInnov(4.5), vol: vol('garch', { omega: 1e-5, alpha: 0.1, beta: 0.85, sigma2Next: 4e-4 }), center: center(30) }),
    iidVar('pp', 'uniform', { min: 1, max: 2 }, 'perPath'),
    dynVar('c', H, { phi: 0.7, d0: -2, innov: empInnov(120), vol: vol('egarch', { omega: -0.1, alpha: 0.15, gamma: -0.05, beta: 0.95, absZMean: 0.8, sigma2Next: 0.2 }), level: 5 }),
    dynVar('d', H, { innov: tInnov(8), vol: vol('gjr', { omega: 0.01, alpha: 0.04, gamma: 0.1, beta: 0.85, sigma2Next: 0.3 }) }),
    dynVar('e', H, { vol: vol('ewma', { lambda: 0.94, sigma2Next: 0.5 }), jumps: { lambda: 2.5, mu: -0.2, sigma: 0.4 } }),
    iidVar('g', 'gamma', { shape: 2.5, scale: 1.5 }),
  ];
  // correlación 0,6^|i−j| con signos alternos en dos variables (definida positiva por construcción)
  const sign = [1, 1, -1, 1, -1, 1];
  const R = sign.map((si, i) => sign.map((sj, j) => (i === j ? 1 : si * sj * 0.6 ** Math.abs(i - j))));
  const ids = ['c', 'a', 'g', 'e', 'b', 'd'];                      // orden de la cópula ≠ orden de las variables
  const rng = createRng(77);
  const rows = 23;
  const Z = Object.fromEntries(['a', 'b', 'd'].map((id) => [id, Array.from({ length: rows }, () => rng.normal())]));
  const deps = {
    independent: (v) => dep('independent', v),
    gaussian: (v) => dep('gaussian', v, { matrix: R, ids }),
    t: (v) => dep('t', v, { matrix: R, ids, nu: 5.5 }),
    historical1: (v) => dep('historical', v, { rows, blockLength: 1, Z }),
    historical4: (v) => dep('historical', v, { rows, blockLength: 4, Z }),
  };
  for (const [name, make] of Object.entries(deps)) {
    const vars = build();
    const recipe = makeRecipe(settings(H, N, 987654321), vars, make(vars));
    const got = simulate(recipe);
    const expected = literalSimulate(recipe, N);
    for (const v of vars) {
      let worst = 0;
      for (let i = 0; i < N * H; i++) {
        const a = got[v.id][i], b = expected[v.id][i];
        if (a !== b) worst = Math.max(worst, Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-3));
      }
      assert.ok(worst < 1e-9, `${name}/${v.id}: diferencia ${worst}`);
    }
  }
});
