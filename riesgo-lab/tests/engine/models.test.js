// Familia dinámica (models/dynamic.js): verosimilitud y estimación frente a implementaciones
// de referencia. Referencias en tests/reference/models.json (gen_models.py):
//   · paquete `arch` 9 con el mismo arranque de varianza (backcast = b),
//   · una implementación numpy independiente pulida con Newton ("ref"),
//   · statsmodels OLS (AR(1)), pandas (EWMA), mezcla de Poisson con scipy (saltos).
//
// Tolerancias (y lo que se consigue en la práctica, peor caso):
//   log-verosimilitud en parámetros dados  ≤ 1e-8 absoluto        (≈ 3e-11)
//   log-verosimilitud en el óptimo          ≤ 1e-6 absoluto        (≈ 1e-8; EGARCH-t 4e-6 → 2e-5)
//   parámetros frente a "ref"               ≤ 5e-3 errores estándar (≈ 1e-5; EGARCH 1e-3)
//   parámetros frente a `arch`              ≤ 2e-2 errores estándar (≈ 3e-3: tolerancia de SLSQP)
//   errores estándar frente a "ref"         ≤ 5 % relativo          (≈ 1e-5; 3 % si la hessiana es casi singular)

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fitDynamic, logLikDynamic, paramNames, absZMean, jumpTruncation, unconditionalVariance,
  volPersistence, validateDynamicSpec, checkDynamicParams, LIMITS,
} from '../../app/src/engine/models/dynamic.js';
import { loadRef, refSeries, relDiff, testRng } from './models.helpers.js';

const ref = loadRef();
const S = refSeries();

const caseId = (c) => `${c.series} · ${c.spec.mean}+${c.spec.vol}+${c.spec.dist}`;
const toParams = (p) => ({
  c: p.c, phi: p.phi, sigma: p.sigma, omega: p.omega, alpha: p.alpha, beta: p.beta,
  gamma: p.gamma, lambda: p.lambda, nu: p.nu,
});

test('las series de los tests son las mismas que usó el generador de referencias', () => {
  for (const [id, chk] of Object.entries(ref.checksums)) {
    const u = S[id].u;
    let sum = 0;
    for (let i = 0; i < u.length; i++) sum += u[i];
    assert.equal(u.length, chk.n, id);
    assert.ok(relDiff(sum, chk.sum) < 1e-12, `${id}: suma ${sum} ≠ ${chk.sum}`);
    assert.ok(relDiff(u[u.length - 1], chk.last) < 1e-14, id);
  }
});

test('paramNames, absZMean y jumpTruncation', () => {
  assert.deepEqual(paramNames({ mean: 'rw', vol: 'const', dist: 'normal' }), ['c', 'sigma']);
  assert.deepEqual(paramNames({ mean: 'ar1', vol: 'garch', dist: 't' }), ['c', 'phi', 'omega', 'alpha', 'beta', 'nu']);
  assert.deepEqual(paramNames({ mean: 'rw', vol: 'gjr', dist: 'empirical' }), ['c', 'omega', 'alpha', 'gamma', 'beta']);
  assert.deepEqual(paramNames({ mean: 'ar1', vol: 'const', dist: 'normal', jumps: true }),
    ['c', 'phi', 'sigma', 'jump.lambda', 'jump.mu', 'jump.sigma']);
  assert.ok(Math.abs(absZMean('normal') - Math.sqrt(2 / Math.PI)) < 1e-16);
  assert.equal(absZMean('empirical'), absZMean('normal'));
  // E|z| de la t estandarizada frente a integración numérica (scipy.integrate.quad).
  for (const { nu, value } of ref.absZMeanT) {
    assert.ok(relDiff(absZMean('t', nu), value) < 1e-9, `E|z| t(${nu}): ${absZMean('t', nu)} ≠ ${value}`);
  }
  // Truncamiento: la masa de Poisson despreciada es < 1e-12.
  for (const lam of [1e-6, 0.01, 0.05, 0.3, 0.5, 1, 3]) {
    const K = jumpTruncation(lam);
    let p = Math.exp(-lam);
    let tail = 0;
    for (let k = 1; k <= K + 60; k++) { p *= lam / k; if (k > K) tail += p; }
    assert.ok(tail < 1e-12, `λ=${lam}: K=${K}, cola ${tail}`);
  }
  assert.equal(jumpTruncation(0), 0);
});

test('arranque de la varianza: b = media de los cuadrados de los residuos preliminares', () => {
  for (const c of ref.garch) {
    const f = fitDynamic(S[c.series].u, { mean: c.spec.mean, vol: 'const', dist: 'normal' });
    assert.ok(relDiff(f.params.sigma2Init, c.b) < 1e-12, `${caseId(c)}: b=${f.params.sigma2Init} ref=${c.b}`);
    // Con volatilidad constante y normal, σ² de máxima verosimilitud es precisamente b.
    assert.ok(relDiff(f.params.sigma * f.params.sigma, c.b) < 1e-12);
  }
});

test('verosimilitud GARCH/GJR/EGARCH/EWMA en los parámetros de arch: misma función', () => {
  let worst = 0;
  for (const c of ref.garch) {
    const ll = logLikDynamic(S[c.series].u, c.spec, toParams(c.arch.params));
    const d = Math.abs(ll - c.llAtArch);
    worst = Math.max(worst, d);
    assert.ok(d < 1e-8, `${caseId(c)}: JS ${ll} numpy ${c.llAtArch}`);
    if (c.spec.vol === 'egarch' && c.spec.dist === 't') {
      // arch usa E|z| = √(2/π) también con t; el motor, la E|z| exacta. Con el convenio de
      // arch, la implementación independiente reproduce SU verosimilitud (hecho en Python);
      // la diferencia que queda (solo el primer paso de la recursión) es pequeña.
      assert.ok(Math.abs(c.llAtArchArchConvention - c.arch.loglik) < 1e-6, caseId(c));
      assert.ok(Math.abs(ll - c.arch.loglik) < 0.05, caseId(c));
    } else {
      assert.ok(Math.abs(ll - c.arch.loglik) < 1e-6, `${caseId(c)}: JS ${ll} arch ${c.arch.loglik}`);
    }
  }
  assert.ok(worst < 1e-8);
});

test('estimación GARCH normal y t, GJR, EGARCH, EWMA y t con volatilidad constante frente a arch', () => {
  const report = { ll: 0, parRef: 0, parArch: 0, se: 0 };
  for (const c of ref.garch) {
    const u = S[c.series].u;
    const f = fitDynamic(u, c.spec);
    const id = caseId(c);
    assert.equal(f.nObs, u.length - 1, id);
    assert.ok(Number.isFinite(f.logLik), id);
    const egarchT = c.spec.vol === 'egarch' && c.spec.dist === 't';
    if (!c.interior) {
      // El óptimo de arch está fuera de las cotas del motor (ν ≤ 200 frente a 500 en arch;
      // persistencia ≤ 0,99999 frente a ≤ 1) o arch no convergió: el motor debe quedarse en
      // la cota, avisar, y no perder verosimilitud más allá de lo que cuesta la cota.
      assert.equal(f.converged, false, id);
      assert.ok(f.onBound.length > 0, `${id}: debería estar en una cota`);
      assert.match(f.message, /límite/, id);
      assert.ok(f.logLik > c.arch.loglik - 0.25, `${id}: ℓ=${f.logLik} arch=${c.arch.loglik}`);
      for (const name of f.onBound) {
        const se = name.startsWith('jump.') ? f.stderr.jump[name.slice(5)] : f.stderr[name];
        assert.equal(se, null, `${id}: ${name} en cota no lleva error estándar`);
      }
      continue;
    }
    assert.equal(f.converged, true, `${id}: ${f.message}`);
    assert.equal(f.message, 'Estimación correcta.');
    // log-verosimilitud
    const tolLl = egarchT ? 2e-5 : 1e-6;
    assert.ok(Math.abs(f.logLik - c.ref.loglik) < tolLl, `${id}: ℓ=${f.logLik} ref=${c.ref.loglik}`);
    if (!egarchT) assert.ok(f.logLik > c.arch.loglik - 1e-6, `${id}: ℓ=${f.logLik} arch=${c.arch.loglik}`);
    report.ll = Math.max(report.ll, Math.abs(f.logLik - c.ref.loglik));
    // parámetros, en unidades de su error estándar
    for (const name of Object.keys(c.ref.params)) {
      const se = c.ref.stderr[name];
      const dRef = Math.abs(f.params[name] - c.ref.params[name]) / se;
      assert.ok(dRef < 5e-3, `${id}: ${name}=${f.params[name]} ref=${c.ref.params[name]} (${dRef} e.e.)`);
      report.parRef = Math.max(report.parRef, dRef);
      if (!egarchT || name !== 'omega') {
        const dArch = Math.abs(f.params[name] - c.arch.params[name]) / se;
        assert.ok(dArch < 2e-2, `${id}: ${name}=${f.params[name]} arch=${c.arch.params[name]} (${dArch} e.e.)`);
        report.parArch = Math.max(report.parArch, dArch);
      }
      const dSe = relDiff(f.stderr[name], se);
      assert.ok(dSe < 0.05, `${id}: e.e.(${name})=${f.stderr[name]} ref=${se}`);
      report.se = Math.max(report.se, dSe);
    }
    // varianza del paso siguiente y primera/última varianza filtrada
    assert.ok(relDiff(f.sigma2Next, c.ref.sigma2Next) < 1e-4, `${id}: sigma2Next`);
    assert.ok(relDiff(f.sigma[0] * f.sigma[0], c.ref.sigma2First) < 1e-4, `${id}: σ²_1`);
    assert.ok(relDiff(f.sigma[f.sigma.length - 1] ** 2, c.ref.sigma2Last) < 1e-4, `${id}: σ²_m`);
  }
  // Los peores casos quedan a la vista si alguien afloja las tolerancias.
  assert.ok(report.ll < 2e-5 && report.parRef < 5e-3 && report.parArch < 2e-2 && report.se < 0.05, JSON.stringify(report));
});

test('los futuros sintéticos recuperan la verdad con la que se generaron (α=0,07, β=0,91, ν=6)', () => {
  // Tres series de 779 rendimientos (nueve parámetros en total): se exige estar a menos de
  // 3,5 errores estándar. La más alejada es β del gas (0,957 ± 0,016, a 3,0 e.e.), y `arch`
  // da exactamente la misma estimación: es variabilidad muestral, no del optimizador.
  for (const id of ['fut_elec_log', 'fut_gas_log', 'fut_co2_log']) {
    const f = fitDynamic(S[id].u, { mean: 'rw', vol: 'garch', dist: 't' });
    assert.equal(f.converged, true, id);
    assert.ok(Math.abs(f.params.alpha - 0.07) < 3.5 * f.stderr.alpha, `${id}: α=${f.params.alpha} ± ${f.stderr.alpha}`);
    assert.ok(Math.abs(f.params.beta - 0.91) < 3.5 * f.stderr.beta, `${id}: β=${f.params.beta} ± ${f.stderr.beta}`);
    assert.ok(Math.abs(f.params.nu - 6) < 3.5 * f.stderr.nu, `${id}: ν=${f.params.nu} ± ${f.stderr.nu}`);
  }
});

test('las series simuladas recuperan sus parámetros (GJR-t y GARCH normal)', () => {
  const g = fitDynamic(S.sim_gjr_t.u, { mean: 'rw', vol: 'gjr', dist: 't' });
  const tg = S.sim_gjr_t.truth;
  for (const k of ['c', 'omega', 'alpha', 'gamma', 'beta', 'nu']) {
    assert.ok(Math.abs(g.params[k] - tg[k]) < 3.5 * g.stderr[k], `${k}=${g.params[k]} verdad ${tg[k]} e.e. ${g.stderr[k]}`);
  }
  const n = fitDynamic(S.sim_garch_n.u, { mean: 'rw', vol: 'garch', dist: 'normal' });
  const tn = S.sim_garch_n.truth;
  for (const k of ['c', 'omega', 'alpha', 'beta']) {
    assert.ok(Math.abs(n.params[k] - tn[k]) < 3.5 * n.stderr[k], `${k}=${n.params[k]} verdad ${tn[k]} e.e. ${n.stderr[k]}`);
  }
});

test('AR(1) con volatilidad constante frente a statsmodels OLS', () => {
  for (const r of ref.ar1) {
    const u = S[r.series].u;
    const f = fitDynamic(u, { mean: 'ar1', vol: 'const', dist: 'normal' });
    assert.equal(f.estimator, 'mco');
    assert.equal(f.converged, true, r.series);
    assert.ok(relDiff(f.params.c, r.c) < 1e-9, `${r.series}: c=${f.params.c} ref=${r.c}`);
    assert.ok(relDiff(f.params.phi, r.phi) < 1e-11, `${r.series}: φ=${f.params.phi} ref=${r.phi}`);
    assert.ok(relDiff(f.params.sigma, r.sigma) < 1e-11, `${r.series}: σ`);
    assert.ok(Math.abs(f.logLik - r.loglik) < 1e-8, `${r.series}: ℓ=${f.logLik} ref=${r.loglik}`);
    // Errores estándar (hessiana numérica) frente a los de OLS reescalados a máxima verosimilitud.
    assert.ok(relDiff(f.stderr.c, r.seC) < 1e-5, `${r.series}: e.e.(c)=${f.stderr.c} ref=${r.seC}`);
    assert.ok(relDiff(f.stderr.phi, r.sePhi) < 1e-5, `${r.series}: e.e.(φ)`);
    assert.ok(relDiff(f.stderr.sigma, r.sigma / Math.sqrt(2 * (u.length - 1))) < 1e-5, `${r.series}: e.e.(σ)`);
    assert.ok(relDiff(-Math.LN2 / Math.log(f.params.phi), r.halfLife) < 1e-9, `${r.series}: semivida`);
    assert.equal(f.sigma2Next, f.params.sigma * f.params.sigma);
  }
});

test('saltos: verosimilitud en parámetros fijos frente a una mezcla de 80 términos (scipy)', () => {
  for (const c of ref.jumps.fixed) {
    const spec = { mean: c.ar ? 'ar1' : 'rw', vol: 'const', dist: 'normal', jumps: true };
    const params = { c: c.p.c, phi: c.p.phi, sigma: c.p.sigma, jump: { lambda: c.p.lambda, mu: c.p.mu, sigma: c.p.sigmaJ } };
    const ll = logLikDynamic(S[c.series].u, spec, params);
    assert.ok(relDiff(ll, c.loglik) < 1e-12, `${c.series}: JS ${ll} ref ${c.loglik}`);
  }
});

test('saltos: se recuperan los parámetros de una serie larga simulada', () => {
  const u = S.sim_jump.u;
  const truth = ref.jumps.truth;
  const f = fitDynamic(u, { mean: 'ar1', vol: 'const', dist: 'normal', jumps: true });
  assert.equal(f.converged, true, f.message);
  assert.ok(f.logLik >= ref.jumps.loglikAtTruth, 'el máximo no puede quedar por debajo de la verdad');
  assert.ok(f.logLik - ref.jumps.loglikAtTruth < 15, 'ni muy por encima (6 parámetros)');
  const est = { c: f.params.c, phi: f.params.phi, sigma: f.params.sigma, lambda: f.params.jump.lambda, mu: f.params.jump.mu, sigmaJ: f.params.jump.sigma };
  const se = { c: f.stderr.c, phi: f.stderr.phi, sigma: f.stderr.sigma, lambda: f.stderr.jump.lambda, mu: f.stderr.jump.mu, sigmaJ: f.stderr.jump.sigma };
  const tolRel = { c: 0.05, phi: 0.01, sigma: 0.02, lambda: 0.1, mu: 0.15, sigmaJ: 0.08 };
  for (const k of Object.keys(truth)) {
    assert.ok(se[k] > 0, `e.e. de ${k}`);
    assert.ok(Math.abs(est[k] - truth[k]) < 3 * se[k], `${k}=${est[k]} verdad ${truth[k]} e.e. ${se[k]}`);
    assert.ok(relDiff(est[k], truth[k]) < tolRel[k], `${k}=${est[k]} verdad ${truth[k]}`);
  }
  // Residuo generalizado: N(0,1) si el modelo es correcto.
  const z = f.z;
  let m1 = 0;
  let m2 = 0;
  for (let i = 0; i < z.length; i++) { m1 += z[i]; m2 += z[i] * z[i]; }
  m1 /= z.length;
  m2 = m2 / z.length - m1 * m1;
  assert.ok(Math.abs(m1) < 0.03 && Math.abs(m2 - 1) < 0.05, `z: media ${m1}, varianza ${m2}`);
  // Probabilidad a posteriori de salto: su media es la fracción de pasos con algún salto.
  let pj = 0;
  for (let i = 0; i < f.jumpProb.length; i++) { assert.ok(f.jumpProb[i] >= 0 && f.jumpProb[i] <= 1); pj += f.jumpProb[i]; }
  pj /= f.jumpProb.length;
  assert.ok(Math.abs(pj - (1 - Math.exp(-f.params.jump.lambda))) < 2e-3, `P(salto) media ${pj}`);
  assert.equal(f.sigma2Next, f.params.sigma ** 2, 'sigma2Next es solo la parte difusiva');
  assert.ok(relDiff(f.sigma[0] ** 2, unconditionalVariance({ vol: 'const', jumps: true }, f.params)) < 1e-14);
});

test('saltos: degeneración de la mezcla acotada y avisada', () => {
  // Serie normal sin saltos: λ_J se va a una cota y el ajuste lo dice.
  const u = S.sim_garch_n.u;
  const f = fitDynamic(u, { mean: 'rw', vol: 'const', dist: 'normal', jumps: true });
  assert.equal(f.converged, false);
  assert.ok(f.onBound.includes('jump.lambda'));
  assert.match(f.message, /λ_J está en el límite/);
  assert.ok(f.params.sigma >= f.bounds.sigmaMin && f.params.jump.sigma >= f.bounds.jumpSigmaMin);
  assert.ok(f.params.jump.lambda <= LIMITS.jumpLambdaMax && f.params.jump.lambda >= LIMITS.jumpLambdaMin);
  assert.ok(f.bounds.sigmaMin > 0);
});

test('EWMA con λ fijo frente a pandas (ewm con alpha = 1 − λ)', () => {
  for (const r of ref.ewma) {
    const u = S[r.series].u;
    const spec = { mean: 'rw', vol: 'ewma', dist: 'normal' };
    // c y λ dados: solo se filtra.
    const f = fitDynamic(u, spec, { fixedParams: { c: r.c, lambda: r.lambda, fixed: ['c', 'lambda'] } });
    assert.equal(f.estimator, 'filtro');
    assert.equal(f.nParams, 0);
    assert.ok(relDiff(f.params.sigma2Init, r.b) < 1e-13);
    assert.ok(relDiff(f.logLik, r.loglik) < 1e-12, `${r.series}: ℓ=${f.logLik} pandas=${r.loglik}`);
    assert.ok(relDiff(f.sigma2Next, r.sigma2Next) < 1e-12);
    const m = f.sigma.length;
    for (let i = 0; i < 10; i++) {
      assert.ok(relDiff(f.sigma[i], r.sigmaHead[i]) < 1e-12, `σ[${i}]`);
      assert.ok(relDiff(f.sigma[m - 10 + i], r.sigmaTail[i]) < 1e-12, `σ[m−10+${i}]`);
    }
    // λ de RiskMetrics fija y c estimada: λ no cuenta como parámetro ni lleva error estándar.
    const g = fitDynamic(u, spec, { fixedParams: { lambda: r.lambda } });
    assert.equal(g.params.lambda, r.lambda);
    assert.deepEqual(g.params.fixed, ['lambda']);
    assert.equal(g.nParams, 1);
    assert.equal(g.stderr.lambda, null);
    assert.ok(g.stderr.c > 0);
    assert.ok(g.logLik >= f.logLik - 1e-9, 'estimar c no puede empeorar la verosimilitud');
    // λ estimada: dentro de (0,5; 0,9999) y al menos tan buena como la fija.
    const h = fitDynamic(u, spec);
    assert.ok(h.params.lambda > LIMITS.lambdaMin && h.params.lambda < LIMITS.lambdaMax);
    assert.ok(h.logLik >= g.logLik - 1e-9);
  }
});

test('fixedParams reproduce el ajuste bit a bit (todas las combinaciones)', () => {
  const u = S.fut_elec_log.u;
  const specs = [];
  for (const mean of ['rw', 'ar1']) {
    for (const vol of ['const', 'ewma', 'garch', 'gjr', 'egarch']) {
      for (const dist of ['normal', 't', 'empirical']) specs.push({ mean, vol, dist });
    }
    specs.push({ mean, vol: 'const', dist: 'normal', jumps: true });
  }
  const extra = [[S.spot_log.u, { mean: 'rw', vol: 'garch', dist: 't' }], [S.sim_garch_n.u, { mean: 'rw', vol: 'garch', dist: 't' }]];
  for (const [series, spec] of [...specs.map((s) => [u, s]), ...extra]) {
    const id = JSON.stringify(spec);
    const a = fitDynamic(series, spec);
    // Los parámetros pasan por JSON, como al guardar un proyecto.
    const b = fitDynamic(series, spec, { fixedParams: JSON.parse(JSON.stringify(a.params)) });
    assert.equal(b.estimator, 'filtro', id);
    assert.equal(b.logLik, a.logLik, id);
    assert.equal(b.sigma2Next, a.sigma2Next, id);
    assert.equal(b.nParams, a.nParams, id);
    assert.equal(b.converged, a.converged, id);
    assert.equal(b.message, a.message, id);
    assert.deepEqual(b.params, a.params, id);
    assert.deepEqual(b.stderr, a.stderr, id);
    assert.deepEqual(b.onBound, a.onBound, id);
    assert.deepEqual(b.eps, a.eps, id);
    assert.deepEqual(b.sigma, a.sigma, id);
    assert.deepEqual(b.z, a.z, id);
    assert.deepEqual(b.jumpProb, a.jumpProb, id);
    assert.equal(b.absZMean, a.absZMean, id);
    // Sin errores estándar: mismos números, stderr a null.
    const c = fitDynamic(series, spec, { fixedParams: a.params, withStderr: false });
    assert.equal(c.logLik, a.logLik, id);
    assert.equal(c.stderr.c, null, id);
  }
});

test('sigma2Next es un paso más de la recursión', () => {
  const u = S.fut_gas_log.u;
  const last = (a) => a[a.length - 1];
  for (const dist of ['normal', 't']) {
    for (const vol of ['const', 'ewma', 'garch', 'gjr', 'egarch']) {
      const f = fitDynamic(u, { mean: 'rw', vol, dist });
      const p = f.params;
      const e = last(f.eps);
      const s2 = last(f.sigma) ** 2;
      const z = last(f.z);
      let expected;
      switch (vol) {
        case 'const': expected = p.sigma ** 2; break;
        case 'ewma': expected = p.lambda * s2 + (1 - p.lambda) * e * e; break;
        case 'garch': expected = p.omega + p.alpha * e * e + p.beta * s2; break;
        case 'gjr': expected = p.omega + (p.alpha + (e < 0 ? p.gamma : 0)) * e * e + p.beta * s2; break;
        default: expected = Math.exp(p.omega + p.beta * Math.log(s2) + p.alpha * (Math.abs(z) - f.absZMean) + p.gamma * z); break;
      }
      assert.ok(relDiff(f.sigma2Next, expected) < 1e-12, `${vol}/${dist}: ${f.sigma2Next} ≠ ${expected}`);
      // y la primera varianza sale del estado previo ε² = σ² = b
      const b = p.sigma2Init;
      const first = { const: p.sigma ** 2, ewma: b, garch: p.omega + (p.alpha + p.beta) * b,
        gjr: p.omega + (p.alpha + 0.5 * p.gamma + p.beta) * b, egarch: Math.exp(p.omega + p.beta * Math.log(b)) }[vol];
      assert.ok(relDiff(f.sigma[0] ** 2, first) < 1e-12, `${vol}/${dist}: σ²_1`);
      if (vol === 'egarch') assert.ok(relDiff(f.absZMean, absZMean(dist, p.nu)) < 1e-15);
      else assert.equal(f.absZMean, null);
      // z = ε/σ
      for (let i = 0; i < f.z.length; i += 97) assert.ok(Math.abs(f.z[i] - f.eps[i] / f.sigma[i]) < 1e-15);
    }
  }
});

test('innovaciones empíricas: cuasi-máxima verosimilitud gaussiana', () => {
  const u = S.fut_elec_log.u;
  const n = fitDynamic(u, { mean: 'rw', vol: 'garch', dist: 'normal' });
  const e = fitDynamic(u, { mean: 'rw', vol: 'garch', dist: 'empirical' });
  assert.equal(e.estimator, 'cmv');
  assert.equal(n.estimator, 'mv');
  assert.equal(e.logLik, n.logLik);
  assert.deepEqual({ ...e.params }, { ...n.params });
  assert.deepEqual(e.z, n.z);
});

test('cotas: una t sobre datos normales acaba en ν = 200 y lo dice; GARCH sin efecto ARCH, en α = 0', () => {
  const rng = testRng(11);
  const n = 1500;
  const u = new Float64Array(n);
  for (let i = 1; i < n; i++) u[i] = u[i - 1] + 0.01 * rng.normal();
  const g = fitDynamic(u, { mean: 'rw', vol: 'garch', dist: 'normal' });
  const t = fitDynamic(u, { mean: 'rw', vol: 'const', dist: 't' });
  const c = fitDynamic(u, { mean: 'rw', vol: 'const', dist: 'normal' });
  // Los modelos más ricos nunca ajustan peor que el modelo que contienen.
  assert.ok(g.logLik >= c.logLik - 1e-6, `GARCH ${g.logLik} < const ${c.logLik}`);
  for (const f of [g, t]) {
    for (const v of [f.params.c, f.logLik, f.sigma2Next]) assert.ok(Number.isFinite(v));
    if (!f.converged) {
      assert.match(f.message, /límite|hessiana/);
      assert.ok(f.message.length > 20);
    }
  }
  if (t.onBound.includes('nu')) {
    assert.equal(t.params.nu, LIMITS.nuMax);
    assert.equal(t.stderr.nu, null);
    assert.match(t.message, /ν está en el límite superior/);
    // en ν = 200 la verosimilitud es casi la normal
    assert.ok(Math.abs(t.logLik - c.logLik) < 1);
  }
  if (g.onBound.includes('alpha')) {
    assert.equal(g.params.alpha, 0);
    assert.equal(g.stderr.alpha, null);
  }
});

test('persistencia y varianza incondicional', () => {
  const p = { sigma: 0.2, omega: 1e-5, alpha: 0.05, gamma: 0.06, beta: 0.9, jump: { lambda: 0.1, mu: 0.5, sigma: 2 } };
  assert.equal(unconditionalVariance({ vol: 'const' }, p), 0.2 * 0.2);
  assert.ok(relDiff(unconditionalVariance({ vol: 'const', jumps: true }, p), 0.04 + 0.1 * (0.25 + 4)) < 1e-15);
  assert.ok(relDiff(unconditionalVariance({ vol: 'garch' }, p), 1e-5 / 0.05) < 1e-12);
  assert.ok(relDiff(unconditionalVariance({ vol: 'gjr' }, p), 1e-5 / (1 - 0.05 - 0.03 - 0.9)) < 1e-12);
  assert.ok(relDiff(unconditionalVariance({ vol: 'egarch' }, { omega: -0.5, beta: 0.95 }), Math.exp(-10)) < 1e-12);
  assert.equal(unconditionalVariance({ vol: 'ewma' }, { lambda: 0.94 }), null);
  assert.equal(unconditionalVariance({ vol: 'garch' }, { omega: 1e-5, alpha: 0.2, beta: 0.85 }), null);
  assert.equal(volPersistence({ vol: 'const' }, p), null);
  assert.equal(volPersistence({ vol: 'ewma' }, p), 1);
  assert.ok(relDiff(volPersistence({ vol: 'garch' }, p), 0.95) < 1e-15);
  assert.ok(relDiff(volPersistence({ vol: 'gjr' }, p), 0.98) < 1e-15);
  assert.equal(volPersistence({ vol: 'egarch' }, p), 0.9);
});

test('anclaje de la media (opción meanTargeting): desactivado por defecto en esta capa', () => {
  // spot_level con AR(1)+GARCH: la conjunta deja c/(1−φ) ≈ 80 con una media de 96 (0,26 desv. típicas).
  const u = S.spot_level.u;
  const spec = { mean: 'ar1', vol: 'garch', dist: 'normal' };
  let uBar = 0;
  for (const v of u) uBar += v;
  uBar /= u.length;
  let sd = 0;
  for (const v of u) sd += (v - uBar) ** 2;
  sd = Math.sqrt(sd / (u.length - 1));
  const joint = fitDynamic(u, spec);
  assert.equal(joint.params.meanTargeted, false);
  assert.equal(joint.params.muJoint, null);
  assert.deepEqual(joint.meanTargeting, { applied: false, muJoint: null, uBar, sdU: sd, threshold: LIMITS.meanTargetThreshold });
  assert.equal(LIMITS.meanTargetThreshold, 0.1);
  const muJoint = joint.params.c / (1 - joint.params.phi);
  assert.ok(Math.abs(muJoint - uBar) > 0.25 * sd && Math.abs(muJoint - uBar) < 0.30 * sd);
  // Con la opción: nivel de largo plazo = media de los datos.
  const f = fitDynamic(u, spec, { meanTargeting: true });
  assert.equal(f.params.meanTargeted, true);
  assert.ok(relDiff(f.params.muJoint, muJoint) < 1e-12);
  assert.equal(f.meanTargeting.applied, true);
  assert.equal(f.params.c, (1 - f.params.phi) * uBar);
  assert.ok(relDiff(f.params.c / (1 - f.params.phi), uBar) < 1e-13);
  assert.equal(f.stderr.c, null);
  assert.ok(f.stderr.phi > 0 && f.stderr.omega > 0 && f.stderr.alpha > 0 && f.stderr.beta > 0);
  assert.equal(f.nParams, joint.nParams);
  assert.deepEqual(f.params.fixed, []);
  assert.equal(f.converged, true, f.message);
  assert.ok(f.logLik < joint.logLik && f.logLik > joint.logLik - 5);
  // Es el máximo de la verosimilitud restringida: igual que estimar sobre u − ū con c = 0.
  const centred = fitDynamic(Float64Array.from(u, (v) => v - uBar), spec, { fixedParams: { c: 0 } });
  assert.ok(Math.abs(centred.logLik - f.logLik) < 1e-7, `ℓ centrada ${centred.logLik}, anclada ${f.logLik}`);
  for (const k of ['phi', 'omega', 'alpha', 'beta']) {
    assert.ok(Math.abs(centred.params[k] - f.params[k]) < 1e-4 * f.stderr[k], `${k}: ${centred.params[k]} ≠ ${f.params[k]}`);
    assert.ok(relDiff(centred.stderr[k], f.stderr[k]) < 1e-3, `e.e. de ${k}`);
  }
  // Refiltrar con los parámetros guardados: mismos resultados, sigue anclado.
  const r = fitDynamic(u, spec, { fixedParams: JSON.parse(JSON.stringify(f.params)) });
  assert.equal(r.estimator, 'filtro');
  assert.equal(r.logLik, f.logLik);
  assert.deepEqual(r.params, f.params);
  assert.deepEqual(r.stderr, f.stderr);
  assert.equal(r.converged, f.converged);
  assert.deepEqual(r.z, f.z);
  assert.equal(r.nParams, f.nParams);
  // Donde la conjunta ya está junto a la media, la opción no cambia nada.
  const a = fitDynamic(S.sim_ar1.u, spec);
  const b = fitDynamic(S.sim_ar1.u, spec, { meanTargeting: true });
  assert.equal(b.params.meanTargeted, false);
  assert.equal(b.logLik, a.logLik);
  assert.deepEqual(b.params, a.params);
  // No aplica: paseo aleatorio, volatilidad constante, c fijado por el usuario.
  assert.equal(fitDynamic(u, { mean: 'rw', vol: 'garch', dist: 'normal' }, { meanTargeting: true }).meanTargeting, null);
  assert.equal(fitDynamic(u, { mean: 'ar1', vol: 'const', dist: 't' }, { meanTargeting: true }).meanTargeting, null);
  const fixedC = fitDynamic(u, spec, { meanTargeting: true, fixedParams: { c: joint.params.c } });
  assert.equal(fixedC.params.meanTargeted, false);
  assert.equal(fixedC.params.c, joint.params.c);
});

test('errores claros en castellano: especificaciones y datos no válidos', () => {
  const u = S.fut_elec_log.u;
  assert.throws(() => validateDynamicSpec({ mean: 'arma', vol: 'const', dist: 'normal' }), /media desconocida/);
  assert.throws(() => validateDynamicSpec({ mean: 'rw', vol: 'sv', dist: 'normal' }), /volatilidad desconocido/);
  assert.throws(() => validateDynamicSpec({ mean: 'rw', vol: 'const', dist: 'cauchy' }), /innovaciones desconocida/);
  assert.throws(() => fitDynamic(u, { mean: 'rw', vol: 'garch', dist: 'normal', jumps: true }), /saltos solo se pueden combinar con volatilidad constante/);
  assert.throws(() => fitDynamic(u, { mean: 'rw', vol: 'const', dist: 't', jumps: true }), /saltos se estima con difusión normal/);
  // serie constante, serie sin variabilidad aleatoria, valores no finitos, serie corta
  assert.throws(() => fitDynamic(new Float64Array(100).fill(3), { mean: 'rw', vol: 'const', dist: 'normal' }), /serie es constante/);
  assert.throws(() => fitDynamic(Float64Array.from({ length: 100 }, (_, i) => 2 * i), { mean: 'rw', vol: 'const', dist: 'normal' }), /no tiene variabilidad aleatoria/);
  const bad = Float64Array.from(u);
  bad[10] = NaN;
  assert.throws(() => fitDynamic(bad, { mean: 'rw', vol: 'const', dist: 'normal' }), /valores no numéricos/);
  assert.throws(() => fitDynamic(u.subarray(0, 12), { mean: 'ar1', vol: 'gjr', dist: 't' }), /demasiado corta/);
  assert.throws(() => fitDynamic(u.subarray(0, 2), { mean: 'rw', vol: 'const', dist: 'normal' }), /al menos 3/);
  // parámetros fijos no admisibles
  assert.throws(() => fitDynamic(u, { mean: 'rw', vol: 'garch', dist: 'normal' }, { fixedParams: { c: 0, omega: 1e-6, alpha: 0.5, beta: 0.7 } }), /no son admisibles/);
  assert.throws(() => checkDynamicParams({ mean: 'rw', vol: 'garch', dist: 't' }, { c: 0, omega: 1e-6, alpha: 0.05, beta: 0.9, nu: 1.5 }), /ν.*mayores que 2/);
  assert.throws(() => checkDynamicParams({ mean: 'ar1', vol: 'const', dist: 'normal' }, { c: 0, phi: 1.2, sigma: 1 }), /φ debe estar entre/);
  assert.throws(() => checkDynamicParams({ mean: 'rw', vol: 'const', dist: 'normal' }, { c: 0 }), /Faltan parámetros.*σ/);
  for (const fn of [() => fitDynamic(new Float64Array(100).fill(3), { mean: 'rw', vol: 'const', dist: 'normal' }),
    () => fitDynamic(u.subarray(0, 12), { mean: 'ar1', vol: 'gjr', dist: 't' })]) {
    try { fn(); assert.fail('debía lanzar'); } catch (e) { assert.ok(typeof e.code === 'string' && e.code.length > 0); }
  }
});

test('robustez: serie corta, con ceros y negativos, con un pico enorme — nunca parámetros NaN', () => {
  const rng = testRng(7);
  const series = {
    corta30: (() => { const y = [50]; for (let i = 1; i < 30; i++) y.push(y[i - 1] + 2 * rng.normal()); return Float64Array.from(y); })(),
    cerosYNegativos: (() => { const y = []; let x = 5; for (let i = 0; i < 400; i++) { x = 0.9 * x + 3 * rng.normal(); y.push(Math.abs(x) < 1 ? 0 : x); } return Float64Array.from(y); })(),
    pico: (() => { const y = []; let x = 50; for (let i = 0; i < 500; i++) { x = 50 + 0.8 * (x - 50) + 2 * rng.normal(); y.push(i === 250 ? 1e6 : x); } return Float64Array.from(y); })(),
    precioPegado: (() => { const y = []; let x = 50; for (let i = 0; i < 600; i++) { x = 50 + 0.8 * (x - 50) + 5 * rng.normal(); y.push(i > 200 && i < 420 ? 0.01 : x); } return Float64Array.from(y); })(),
  };
  const specs = [];
  for (const mean of ['rw', 'ar1']) {
    for (const vol of ['const', 'ewma', 'garch', 'gjr', 'egarch']) for (const dist of ['normal', 't', 'empirical']) specs.push({ mean, vol, dist });
    specs.push({ mean, vol: 'const', dist: 'normal', jumps: true });
  }
  for (const [name, u] of Object.entries(series)) {
    for (const spec of specs) {
      const id = `${name} ${JSON.stringify(spec)}`;
      let f;
      try {
        f = fitDynamic(u, spec);
      } catch (e) {
        // Si falla, que sea con un error propio (con código) y un mensaje en castellano.
        assert.ok(typeof e.code === 'string', `${id}: error sin código: ${e.stack}`);
        assert.match(e.message, /[áéíóúñ]|serie|modelo/, id);
        continue;
      }
      const p = f.params;
      const values = [p.c, p.phi, p.sigma, p.omega, p.alpha, p.beta, p.gamma, p.lambda, p.nu, f.logLik, f.sigma2Next];
      if (p.jump) values.push(p.jump.lambda, p.jump.mu, p.jump.sigma);
      for (const v of values) assert.ok(v === null || Number.isFinite(v), `${id}: valor no finito`);
      assert.ok(f.sigma2Next > 0, id);
      for (let i = 0; i < f.z.length; i++) {
        assert.ok(Number.isFinite(f.z[i]) && f.sigma[i] > 0, `${id}: z/σ no finitos en ${i}`);
      }
      assert.equal(typeof f.converged, 'boolean');
      assert.ok(f.message.length > 0);
      if (name === 'corta30' && (spec.vol !== 'const' || spec.jumps || spec.dist === 't')) {
        assert.ok(f.warnings.some((w) => /Muestra corta/.test(w)), `${id}: debía avisar de muestra corta`);
      }
    }
  }
});

test('rendimiento: GARCH-t con 5.000 datos y AR(1) con saltos con 17.520', (t) => {
  const rng = testRng(2026);
  // GARCH(1,1) con colas t (ν ≈ 5: mezcla de normales con varianza gamma inversa) de 5.000 puntos.
  const n = 5000;
  const u = new Float64Array(n);
  let s2 = 1e-4;
  for (let i = 1; i < n; i++) {
    let chi = 0;
    for (let k = 0; k < 5; k++) { const g = rng.normal(); chi += g * g; }
    const e = Math.sqrt(s2) * rng.normal() * Math.sqrt(3 / chi);
    u[i] = u[i - 1] + e;
    s2 = 2e-6 + 0.08 * e * e + 0.9 * s2;
  }
  let t0 = performance.now();
  const g = fitDynamic(u, { mean: 'rw', vol: 'garch', dist: 't' });
  const msGarch = performance.now() - t0;
  assert.equal(g.converged, true, g.message);
  assert.ok(Math.abs(g.params.alpha - 0.08) < 4 * g.stderr.alpha && Math.abs(g.params.beta - 0.9) < 4 * g.stderr.beta);
  assert.ok(Math.abs(g.params.nu - 5) < 4 * g.stderr.nu, `ν=${g.params.nu}`);
  // AR(1) con saltos, 17.520 puntos (dos años horarios).
  const m = 17520;
  const v = new Float64Array(m);
  for (let i = 1; i < m; i++) {
    let jump = 0;
    if (rng.next() < 0.02) jump = 8 + 10 * rng.normal();
    v[i] = 0.3 + 0.95 * v[i - 1] + 2 * rng.normal() + jump;
  }
  t0 = performance.now();
  const j = fitDynamic(v, { mean: 'ar1', vol: 'const', dist: 'normal', jumps: true });
  const msJump = performance.now() - t0;
  assert.equal(j.converged, true, j.message);
  assert.ok(Math.abs(j.params.phi - 0.95) < 0.01 && Math.abs(j.params.sigma - 2) < 0.1);
  assert.ok(Math.abs(j.params.jump.lambda - 0.02) < 0.006 && Math.abs(j.params.jump.mu - 8) < 2.5 && Math.abs(j.params.jump.sigma - 10) < 2);
  t.diagnostic(`GARCH-t 5.000 puntos: ${msGarch.toFixed(0)} ms · AR(1)+saltos 17.520 puntos: ${msJump.toFixed(0)} ms`);
  assert.ok(msGarch < 5000, `GARCH-t tardó ${msGarch} ms`);
  assert.ok(msJump < 10000, `saltos tardó ${msJump} ms`);
});
