// API pública de la calibración (model.js) y variables sin histórico (models/parametric.js):
// forma de FittedModel / FitSummary / RecipeVar, senda central, invariantes de la sección 6
// de ARCHITECTURE.md, modelos manuales, candidatos y errores.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fitModel, manualModel, centralPath, toRecipeVar, candidateSpecs, summarizeFit,
} from '../../app/src/engine/model.js';
import { validateIid, interpPoints, detValues } from '../../app/src/engine/models/parametric.js';
import { evalSeasonal, seasonalShape } from '../../app/src/engine/models/seasonal.js';
import { fitDynamic } from '../../app/src/engine/models/dynamic.js';
import { nextTimes, periodsPerYear } from '../../app/src/engine/core/time.js';
import {
  loadRef, refSeries, loadSpotDiario, loadSpotHorario, loadFuturos, relDiff, testRng,
} from './models.helpers.js';

const ref = loadRef();
const S = refSeries();
const DAY = 86_400_000;
const spot = loadSpotDiario();
const fut = loadFuturos();
const elec = { t: fut.t, y: fut.cols[0], freq: 'B' };

const drift = (mode, extra = {}) => ({
  mode, annual: 0, level: null,
  curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' },
  ...extra,
});
const spec = (over = {}) => ({
  family: 'dynamic', transform: 'log', seasonality: null, mean: 'rw', vol: 'const', dist: 'normal',
  jumps: false, drift: drift('hist'), params: null, paramsSource: 'fit', start: null, ...over,
});
const variable = (model, over = {}) => ({ id: 'v1', symbol: 'X', name: 'Variable X', unit: '€/MWh', kind: 'historical', model, ...over });

function isPlainJson(o, path = '$') {
  if (o === null) return;
  const t = typeof o;
  if (t === 'string' || t === 'boolean') return;
  if (t === 'number') { assert.ok(Number.isFinite(o), `${path}: número no finito`); return; }
  assert.equal(t, 'object', `${path}: tipo ${t}`);
  assert.ok(!ArrayBuffer.isView(o), `${path}: es un TypedArray`);
  if (Array.isArray(o)) { o.forEach((v, i) => isPlainJson(v, `${path}[${i}]`)); return; }
  assert.equal(Object.getPrototypeOf(o), Object.prototype, `${path}: no es un objeto plano`);
  for (const k of Object.keys(o)) isPlainJson(o[k], `${path}.${k}`);
}

// ─────────────────────────────── fitModel ───────────────────────────────

test('fitModel: forma de FittedModel y coherencia con fitDynamic', () => {
  const f = fitModel(elec, spec({ vol: 'garch', dist: 't' }));
  const n = elec.y.length;
  for (const k of ['spec', 'params', 'stderr', 'nObs', 'nParams', 'logLik', 'logLikY', 'aic', 'bic', 'aicX', 'bicX',
    'converged', 'message', 'warnings', 'onBound', 'estimator', 'freq', 'nSeries', 'fitted', 'seasonalFit', 'state',
    'innov', 'vol', 'optim', 'derived', 'residualDiagnostics']) {
    assert.ok(k in f, `falta ${k}`);
  }
  assert.equal(f.nObs, n - 1);
  assert.equal(f.nSeries, n);
  assert.equal(f.freq, 'B');
  assert.equal(f.nParams, 5);
  assert.equal(f.seasonalFit, null);
  for (const k of ['t', 'u', 'eps', 'sigma', 'z']) {
    assert.ok(f.fitted[k] instanceof Float64Array, k);
    assert.equal(f.fitted[k].length, n - 1, k);
  }
  assert.equal(f.fitted.jumpProb, null);
  assert.equal(f.fitted.t[0], elec.t[1]);
  assert.equal(f.fitted.u[0], Math.log(elec.y[1]));
  // Mismos números que la capa dinámica sobre ln y, y que la referencia de arch.
  const d = fitDynamic(Float64Array.from(elec.y, Math.log), { mean: 'rw', vol: 'garch', dist: 't' });
  assert.equal(f.logLik, d.logLik);
  const c = ref.garch.find((g) => g.series === 'fut_elec_log' && g.spec.vol === 'garch' && g.spec.dist === 't');
  assert.ok(Math.abs(f.logLik - c.arch.loglik) < 1e-6);
  // Estado y especificación devuelta.
  assert.deepEqual(f.state, { lastT: elec.t[n - 1], lastY: elec.y[n - 1], lastX: Math.log(elec.y[n - 1]), lastU: Math.log(elec.y[n - 1]), sigma2Next: d.sigma2Next });
  assert.equal(f.spec.params, f.params);
  assert.equal(f.spec.paramsSource, 'fit');
  assert.equal(f.params.seasonal, null);
  assert.deepEqual(f.innov, { dist: 't', nu: f.params.nu, sample: null });
  // Criterios de información: aicX/bicX con ℓ(x); aic/bic con ℓ(y) = ℓ(x) − Σ ln y_t.
  let jac = 0;
  for (let i = 1; i < n; i++) jac += Math.log(elec.y[i]);
  assert.ok(Math.abs(f.logLikY - (f.logLik - jac)) < 1e-9);
  assert.ok(relDiff(f.aicX, -2 * f.logLik + 2 * 5) < 1e-14);
  assert.ok(relDiff(f.bicX, -2 * f.logLik + 5 * Math.log(n - 1)) < 1e-14);
  assert.ok(relDiff(f.aic, -2 * f.logLikY + 2 * 5) < 1e-14);
  assert.ok(relDiff(f.bic, -2 * f.logLikY + 5 * Math.log(n - 1)) < 1e-14);
  // Sin transformar, las dos verosimilitudes coinciden.
  const g = fitModel(spot, spec({ transform: 'none', mean: 'ar1' }));
  assert.equal(g.logLikY, g.logLik);
  assert.equal(g.aic, g.aicX);
});

test('fitModel: aic/bic comparan bien modelos con y sin logaritmo', () => {
  // Browniano geométrico simulado: el modelo en logaritmos debe ganar al aritmético.
  const rng = testRng(5);
  const y = [100];
  for (let i = 1; i < 1500; i++) y.push(y[i - 1] * Math.exp(0.03 * rng.normal()));
  const s = { t: Float64Array.from(y, (_, i) => Date.UTC(2020, 0, 1) + i * DAY), y: Float64Array.from(y), freq: 'D' };
  const log = fitModel(s, spec({ transform: 'log' }));
  const lin = fitModel(s, spec({ transform: 'none' }));
  assert.ok(log.aic < lin.aic - 10, `aic log ${log.aic} · aic niveles ${lin.aic}`);
  assert.ok(log.bic < lin.bic - 10);
  // En el espacio transformado no serían comparables (escalas distintas).
  assert.ok(Math.abs(log.aicX - lin.aicX) > 1000);
});

test('fitModel: magnitudes derivadas', () => {
  const r = ref.ar1.find((a) => a.series === 'spot_level');
  const f = fitModel(spot, spec({ transform: 'none', mean: 'ar1' }));
  const d = f.derived;
  assert.equal(d.ppy, 365);
  assert.ok(relDiff(d.halfLife, r.halfLife) < 1e-9);
  assert.ok(relDiff(d.longRunLevel, r.longRun) < 1e-8);
  assert.equal(d.longRunMeanX, d.longRunLevel);
  assert.ok(relDiff(d.stationarySd, r.stationarySd) < 1e-9);
  assert.ok(relDiff(d.longRunVol, r.sigma) < 1e-10);
  assert.ok(relDiff(d.annualVol, r.sigma * Math.sqrt(365)) < 1e-10);
  assert.ok(relDiff(d.annualVolNow, d.annualVol) < 1e-14);
  assert.equal(d.annualDrift, null);
  assert.equal(d.persistence, null);
  assert.equal(d.jumpsPerYear, null);
  // En logaritmos el nivel de largo plazo se devuelve en unidades originales.
  const rl = ref.ar1.find((a) => a.series === 'spot_log');
  const fl = fitModel(spot, spec({ transform: 'log', mean: 'ar1' }));
  assert.ok(relDiff(fl.derived.longRunLevel, Math.exp(rl.longRun)) < 1e-8);
  assert.ok(relDiff(fl.derived.longRunMeanX, rl.longRun) < 1e-8);
  // Paseo aleatorio GARCH: deriva anual, persistencia, semivida de la volatilidad.
  const g = fitModel(elec, spec({ vol: 'garch', dist: 't' }));
  const p = g.params;
  assert.equal(g.derived.ppy, 252);
  assert.ok(relDiff(g.derived.annualDrift, p.c * 252) < 1e-14);
  assert.ok(relDiff(g.derived.persistence, p.alpha + p.beta) < 1e-15);
  assert.ok(relDiff(g.derived.volHalfLife, Math.log(0.5) / Math.log(p.alpha + p.beta)) < 1e-12);
  assert.ok(relDiff(g.derived.longRunVol, Math.sqrt(p.omega / (1 - p.alpha - p.beta))) < 1e-12);
  assert.ok(relDiff(g.derived.annualVol, g.derived.longRunVol * Math.sqrt(252)) < 1e-14);
  assert.ok(relDiff(g.derived.annualVolNow, Math.sqrt(g.state.sigma2Next * 252)) < 1e-14);
  assert.equal(g.derived.halfLife, null);
  assert.equal(g.derived.longRunLevel, null);
  // La volatilidad anual de los futuros sintéticos (verdad: 32 %) sale en el orden correcto.
  assert.ok(g.derived.annualVol > 0.2 && g.derived.annualVol < 0.5, `vol anual ${g.derived.annualVol}`);
  // GJR, EGARCH, EWMA y saltos.
  const gj = fitModel(elec, spec({ vol: 'gjr' }));
  assert.ok(relDiff(gj.derived.persistence, gj.params.alpha + 0.5 * gj.params.gamma + gj.params.beta) < 1e-15);
  const eg = fitModel(elec, spec({ vol: 'egarch' }));
  assert.equal(eg.derived.persistence, eg.params.beta);
  assert.ok(relDiff(eg.derived.longRunVol, Math.exp(0.5 * eg.params.omega / (1 - eg.params.beta))) < 1e-12);
  const ew = fitModel(elec, spec({ vol: 'ewma' }), { fixedParams: { lambda: 0.94 } });
  assert.equal(ew.derived.persistence, 1);
  assert.equal(ew.derived.longRunVol, null);
  let s2 = 0;
  for (const s of ew.fitted.sigma) s2 += s * s;
  assert.ok(relDiff(ew.derived.annualVol, Math.sqrt((s2 / ew.fitted.sigma.length) * 252)) < 1e-12);
  // Persistencia en la cota (GARCH integrado): sin volatilidad de largo plazo; la anual es la muestral.
  const ig = fitModel(spot, spec({ transform: 'log', vol: 'garch', dist: 't' }));
  assert.equal(ig.converged, false);
  assert.ok(ig.onBound.includes('beta'));
  assert.equal(ig.derived.longRunVol, null);
  assert.ok(ig.derived.persistence > 0.9999);
  let v2 = 0;
  for (const sg of ig.fitted.sigma) v2 += sg * sg;
  assert.ok(relDiff(ig.derived.annualVol, Math.sqrt((v2 / ig.fitted.sigma.length) * 365)) < 1e-12);
  const j = fitModel(S.sim_jump, spec({ transform: 'none', mean: 'ar1', jumps: true }));
  const pj = j.params.jump;
  assert.ok(relDiff(j.derived.jumpsPerYear, pj.lambda * 365) < 1e-14);
  assert.equal(j.derived.jumpMean, pj.mu);
  assert.equal(j.derived.jumpStd, pj.sigma);
  assert.ok(relDiff(j.derived.longRunVol, Math.sqrt(j.params.sigma ** 2 + pj.lambda * (pj.mu ** 2 + pj.sigma ** 2))) < 1e-14);
  // θ incluye la media de los saltos: (c + λ_J μ_J)/(1 − φ) ≈ (0,5 + 0,03·4)/(1 − 0,9) = 6,2
  assert.ok(relDiff(j.derived.longRunLevel, (j.params.c + pj.lambda * pj.mu) / (1 - j.params.phi)) < 1e-14);
  assert.ok(Math.abs(j.derived.longRunLevel - 6.2) < 0.5);
  assert.equal(j.fitted.jumpProb.length, j.nObs);
});

test('fitModel: contrastes sobre los residuos estandarizados', () => {
  // GARCH-t bien especificado sobre los futuros sintéticos: sin estructura residual.
  const f = fitModel(elec, spec({ vol: 'garch', dist: 't' }));
  const rd = f.residualDiagnostics;
  for (const k of ['jb', 'lbZ', 'lbZ2', 'archLM']) {
    const tst = rd[k];
    assert.equal(typeof tst.name, 'string');
    assert.ok(Number.isFinite(tst.stat) && tst.stat >= 0, k);
    assert.ok(tst.pValue >= 0 && tst.pValue <= 1, k);
    assert.equal(tst.reject, tst.pValue < 0.05, k);
  }
  assert.equal(rd.lbZ.lags, 10);
  assert.equal(rd.lbZ.df, 10);             // rw: sin parámetros en la media
  assert.equal(rd.lbZ2.df, 8);             // garch: α y β
  assert.equal(rd.archLM.df, 5);
  assert.equal(rd.jb.df, 2);
  assert.equal(rd.lbZ.reject, false);
  assert.equal(rd.lbZ2.reject, false);
  assert.equal(rd.archLM.reject, false);
  assert.equal(rd.jb.reject, true, 'los residuos t(6) no son normales');
  assert.equal(rd.jb.relevant, false, 'con colas t, que z no sea normal es lo esperado');
  assert.ok(rd.jb.kurt > 0);
  // El paseo aleatorio con volatilidad constante deja efectos ARCH sin explicar.
  const c = fitModel(elec, spec());
  assert.equal(c.residualDiagnostics.lbZ2.reject, true);
  assert.equal(c.residualDiagnostics.archLM.reject, true);
  assert.equal(c.residualDiagnostics.lbZ2.df, 10);
  assert.equal(c.residualDiagnostics.jb.relevant, true);
  // AR(1): un grado de libertad menos en Ljung–Box.
  const a = fitModel(spot, spec({ transform: 'none', mean: 'ar1' }));
  assert.equal(a.residualDiagnostics.lbZ.df, 9);
  // Jarque–Bera a mano sobre z.
  const z = c.fitted.z;
  let m = 0;
  for (const v of z) m += v;
  m /= z.length;
  let m2 = 0, m3 = 0, m4 = 0;
  for (const v of z) { const dd = v - m; m2 += dd * dd; m3 += dd ** 3; m4 += dd ** 4; }
  m2 /= z.length; m3 /= z.length; m4 /= z.length;
  const jb = (z.length / 6) * ((m3 / m2 ** 1.5) ** 2 + 0.25 * (m4 / (m2 * m2) - 3) ** 2);
  assert.ok(relDiff(c.residualDiagnostics.jb.stat, jb) < 1e-12);
});

test('fitModel: estacionalidad en dos pasos (OLS + dinámica sobre u = x − s)', () => {
  const sp = spec({ transform: 'none', mean: 'ar1', vol: 'const', dist: 'normal', seasonality: { components: ['moy', 'dow'], trend: false } });
  const f = fitModel(spot, sp);
  const n = spot.y.length;
  assert.deepEqual(f.spec.seasonality, { components: ['dow', 'moy'], trend: false, interactHodDow: false });
  assert.equal(f.seasonalFit.length, n);
  assert.deepEqual(f.seasonalFit, evalSeasonal(f.params.seasonal, spot.t));
  assert.equal(f.nParams, 3 + 18);
  assert.equal(f.params.seasonal.nCoef, 18);
  for (let i = 0; i < n - 1; i += 13) assert.equal(f.fitted.u[i], spot.y[i + 1] - f.seasonalFit[i + 1]);
  assert.equal(f.state.lastU, spot.y[n - 1] - f.seasonalFit[n - 1]);
  // La dinámica coincide con fitDynamic sobre la serie sin estacionalidad.
  const u = Float64Array.from(spot.y, (v, i) => v - f.seasonalFit[i]);
  const d = fitDynamic(u, { mean: 'ar1', vol: 'const', dist: 'normal' });
  assert.equal(f.logLik, d.logLik);
  assert.equal(f.params.phi, d.params.phi);
  // s incluye el nivel: u oscila alrededor de 0 y θ es pequeño frente al nivel.
  assert.ok(Math.abs(f.params.c / (1 - f.params.phi)) < 0.05 * f.params.seasonal.level);
  assert.ok(relDiff(f.derived.longRunLevel, f.params.seasonal.level + f.params.c / (1 - f.params.phi)) < 1e-14);
  // Quitar la estacionalidad reduce la varianza de los residuos.
  const g = fitModel(spot, spec({ transform: 'none', mean: 'ar1' }));
  assert.ok(f.logLik > g.logLik);
  assert.equal(f.stderr.seasonal, null);
});

test('fitModel: errores en castellano', () => {
  assert.throws(() => fitModel(spot, spec({ mean: 'rw', seasonality: { components: ['dow'] } })), /estacionalidad necesita reversión a la media/);
  assert.throws(() => fitModel(spot, spec({ transform: 'sqrt' })), /Transformación desconocida/);
  assert.throws(() => fitModel(spot, spec({ family: 'iid' })), /Solo los modelos dinámicos se calibran/);
  assert.throws(() => fitModel(spot, null), /Falta la especificación/);
  assert.throws(() => fitModel(null, spec()), /Falta el histórico/);
  assert.throws(() => fitModel({ t: spot.t.subarray(0, 5), y: spot.y.subarray(0, 5) }, spec()), /al menos 10/);
  assert.throws(() => fitModel({ t: spot.t.subarray(0, 50), y: spot.y.subarray(0, 60) }, spec()), /distinto número de fechas/);
  // Logaritmo con ceros o negativos.
  const y = Float64Array.from(spot.y);
  y[3] = 0;
  y[7] = -4.5;
  assert.throws(() => fitModel({ t: spot.t, y, freq: 'D' }, spec({ transform: 'log' })),
    /2 valores menor o igual que cero \(mínimo −4,50\): no admite la transformación logarítmica/);
  assert.ok(Number.isFinite(fitModel({ t: spot.t, y, freq: 'D' }, spec({ transform: 'none' })).logLik));
  const z = Float64Array.from(spot.y);
  z[10] = NaN;
  assert.throws(() => fitModel({ t: spot.t, y: z, freq: 'D' }, spec()), /huecos o valores no numéricos/);
  assert.throws(() => fitModel(spot, spec({ vol: 'garch', jumps: true })), /saltos solo se pueden combinar/);
  assert.throws(() => fitModel(spot, spec({ mean: 'ar1', seasonality: { components: ['hod'] } })), /no tiene sentido con la frecuencia/);
  // La frecuencia se deduce de las fechas si no viene.
  assert.equal(fitModel({ t: spot.t, y: spot.y }, spec()).freq, 'D');
});

test('fixedParams reproduce el ajuste completo bit a bit (como al reabrir un proyecto)', () => {
  const hourly = loadSpotHorario();
  const cases = [
    [elec, spec({ vol: 'garch', dist: 't' })],
    [elec, spec({ vol: 'egarch', dist: 'empirical' })],
    [elec, spec({ vol: 'gjr', dist: 'normal', mean: 'ar1' })],
    [spot, spec({ transform: 'none', mean: 'ar1', seasonality: { components: ['dow', 'moy'], trend: true }, dist: 't' })],
    [spot, spec({ transform: 'none', mean: 'ar1', seasonality: { components: ['dow'] }, jumps: true })],
    [spot, spec({ transform: 'log', vol: 'garch', dist: 't' })],             // persistencia en la cota
    [{ t: hourly.t.subarray(0, 4000), y: hourly.y.subarray(0, 4000), freq: 'H' },
      spec({ transform: 'none', mean: 'ar1', seasonality: { components: ['hod', 'dow'], interactHodDow: true }, vol: 'garch' })],
  ];
  for (const [series, sp] of cases) {
    const a = fitModel(series, sp);
    const saved = JSON.parse(JSON.stringify(summarizeFit(a)));      // lo que se guarda con el proyecto
    const b = fitModel(series, { ...sp, params: saved.params }, { fixedParams: saved.params });
    const sa = summarizeFit(a);
    const sb = summarizeFit(b);
    assert.equal(sb.estimator, 'filtro');
    for (const k of ['estimator', 'optim']) { delete sa[k]; delete sb[k]; }
    assert.deepEqual(sb, sa, JSON.stringify([sp.mean, sp.vol, sp.dist, sp.jumps, sp.seasonality]));
    for (const k of ['t', 'u', 'eps', 'sigma', 'z', 'jumpProb']) assert.deepEqual(b.fitted[k], a.fitted[k], k);
    assert.deepEqual(b.seasonalFit, a.seasonalFit);
    assert.deepEqual(b.innov.sample, a.innov.sample);
  }
  // λ fija de RiskMetrics: sigue fija (y sin contar) al refiltrar.
  const e = fitModel(elec, spec({ vol: 'ewma' }), { fixedParams: { lambda: 0.94 } });
  assert.deepEqual(e.params.fixed, ['lambda']);
  assert.equal(e.nParams, 1);
  const e2 = fitModel(elec, spec({ vol: 'ewma' }), { fixedParams: JSON.parse(JSON.stringify(e.params)) });
  assert.equal(e2.nParams, 1);
  assert.equal(e2.logLik, e.logLik);
  assert.deepEqual(e2.stderr, e.stderr);
  assert.equal(e2.aic, e.aic);
  // Parámetros guardados de OTRO modelo (el usuario cambió GARCH por GJR): se recalibra y se avisa.
  const garch = fitModel(elec, spec({ vol: 'garch', dist: 't' }));
  assert.equal(garch.params.modelKey, 'log|rw|garch|t|-|-');
  const gjr = fitModel(elec, spec({ vol: 'gjr', dist: 't' }), { fixedParams: garch.params });
  const gjrFresh = fitModel(elec, spec({ vol: 'gjr', dist: 't' }));
  assert.equal(gjr.estimator, 'mv');
  assert.equal(gjr.logLik, gjrFresh.logLik);
  assert.deepEqual(gjr.params.fixed, []);
  assert.ok(gjr.warnings.some((w) => /eran de otro modelo/.test(w)));
  assert.ok(!gjrFresh.warnings.some((w) => /eran de otro modelo/.test(w)));
  const none = fitModel(elec, spec({ transform: 'none', vol: 'garch', dist: 't' }), { fixedParams: garch.params });
  assert.equal(none.estimator, 'mv');
  assert.equal(fitModel(spot, spec({ transform: 'none', mean: 'ar1', seasonality: { components: ['dow'], trend: true } })).params.modelKey, 'none|ar1|const|normal|-|dow+trend');
  // withStderr: false → mismos números sin hessiana.
  const fast = fitModel(elec, spec({ vol: 'garch', dist: 't' }), { fixedParams: fitModel(elec, spec({ vol: 'garch', dist: 't' })).params, withStderr: false });
  assert.equal(fast.stderr.alpha, null);
  assert.equal(fast.estimator, 'filtro');
});

test('innovaciones empíricas: muestra ordenada, media 0 y varianza 1', () => {
  const f = fitModel(elec, spec({ vol: 'garch', dist: 'empirical' }));
  const s = f.innov.sample;
  assert.ok(s instanceof Float64Array);
  assert.equal(s.length, f.nObs);
  let m = 0;
  let m2 = 0;
  for (let i = 0; i < s.length; i++) {
    if (i > 0) assert.ok(s[i] >= s[i - 1], 'ordenada');
    m += s[i];
    m2 += s[i] * s[i];
  }
  assert.ok(Math.abs(m / s.length) < 1e-13);
  assert.ok(Math.abs(m2 / s.length - 1) < 1e-12);
  assert.equal(f.innov.dist, 'empirical');
  assert.equal(f.innov.nu, null);
  // Es la reescala de los z del filtro (mismo orden de rangos).
  const z = Float64Array.from(f.fitted.z).sort();
  const a = (s[s.length - 1] - s[0]) / (z[z.length - 1] - z[0]);
  for (let i = 0; i < s.length; i += 50) assert.ok(Math.abs((s[i] - s[0]) - a * (z[i] - z[0])) < 1e-10);
  assert.equal(summarizeFit(f).innov.sample, null);
});

// ─────────────────────────────── anclaje de la media ───────────────────────────────

/** AR(1) con GARCH(1,1) simulado (media 10, φ = 0,95): el modelo es el correcto. */
function simArGarch(seed = 314, n = 3000) {
  const rng = testRng(seed);
  const y = new Float64Array(n);
  y[0] = 10;
  let s2 = 0.1;
  for (let i = 1; i < n; i++) {
    const e = Math.sqrt(s2) * rng.normal();
    y[i] = 0.5 + 0.95 * y[i - 1] + e;
    s2 = 0.002 + 0.08 * e * e + 0.9 * s2;
  }
  return { t: Float64Array.from(y, (_, i) => Date.UTC(2020, 0, 1) + i * DAY), y, freq: 'D' };
}
const sampleMean = (a) => { let m = 0; for (const v of a) m += v; return m / a.length; };

test('anclaje de la media: no se activa si el modelo describe bien la serie (resultados de siempre)', () => {
  const s = simArGarch();
  const sp = spec({ transform: 'none', mean: 'ar1', vol: 'garch' });
  const f = fitModel(s, sp);
  assert.equal(f.params.meanTargeted, false);
  assert.equal(f.params.muJoint, null);
  assert.ok(!f.warnings.some((w) => /anclado/.test(w)));
  assert.equal(f.converged, true);
  // Valores obtenidos con la versión anterior al anclaje (misma serie, misma especificación).
  const before = { logLik: -323.8883515329044, c: 0.4387380448904975, phi: 0.9556587627399658, omega: 0.0028376682233884716,
    alpha: 0.06090179524881424, beta: 0.9020133174575313, seC: 0.05404708359928097, sePhi: 0.005424888737009212,
    sigma2Next: 0.10673362559049446, longRunLevel: 9.89458283082105 };
  assert.ok(Math.abs(f.logLik - before.logLik) < 1e-9);
  for (const k of ['c', 'phi', 'omega', 'alpha', 'beta']) assert.ok(relDiff(f.params[k], before[k]) < 1e-10, `${k}: ${f.params[k]} ≠ ${before[k]}`);
  assert.ok(relDiff(f.stderr.c, before.seC) < 1e-8 && relDiff(f.stderr.phi, before.sePhi) < 1e-8);
  assert.ok(relDiff(f.state.sigma2Next, before.sigma2Next) < 1e-10);
  assert.ok(relDiff(f.derived.longRunLevel, before.longRunLevel) < 1e-10);
  // El nivel de largo plazo de la estimación conjunta ya está junto a la media de los datos.
  assert.ok(Math.abs(f.derived.longRunLevel - sampleMean(s.y)) < 0.05);
  // Con la regla desactivada sale exactamente lo mismo.
  const off = fitModel(s, sp, { meanTargeting: false });
  assert.equal(off.logLik, f.logLik);
  assert.deepEqual(off.params, f.params);
  assert.deepEqual(off.stderr, f.stderr);
  // La regla solo existe con reversión a la media y volatilidad no constante.
  assert.equal(fitModel(s, spec({ transform: 'none', mean: 'ar1' })).params.meanTargeted, false);
  assert.equal(fitModel(elec, spec({ vol: 'garch' })).params.meanTargeted, false);
  assert.equal(manualModel(spec({ params: { sigma: 0.02 }, start: { value: 1 } }), {}).params.meanTargeted, false);
});

test('anclaje de la media: spot horario con estacionalidad y EGARCH revierte a la media histórica', () => {
  const hourly = loadSpotHorario();
  const sp = spec({ transform: 'none', mean: 'ar1', vol: 'egarch', seasonality: { components: ['hod', 'dow'], trend: false, interactHodDow: true } });
  const mean = sampleMean(hourly.y);                    // ≈ 81,6 €/MWh
  const f = fitModel(hourly, sp);
  const joint = fitModel(hourly, sp, { meanTargeting: false });
  // Antes: la máxima verosimilitud conjunta dejaba el nivel de largo plazo un 30 % por encima.
  assert.equal(joint.params.meanTargeted, false);
  assert.ok(joint.derived.longRunLevel > 1.25 * mean, `nivel conjunto ${joint.derived.longRunLevel}, media ${mean}`);
  // Ahora: anclado a la media de los datos.
  assert.equal(f.params.meanTargeted, true);
  assert.ok(Math.abs(f.derived.longRunLevel / mean - 1) < 0.05, `nivel ${f.derived.longRunLevel}, media ${mean}`);
  assert.ok(Math.abs(f.derived.longRunLevel / mean - 1) < 0.001);
  const warn = f.warnings.filter((w) => /El nivel de largo plazo se ha anclado a la media de los datos/.test(w));
  assert.equal(warn.length, 1);
  assert.match(warn[0], /la estimación conjunta lo dejaba en 109,3, lejos de la media histórica \(81,55\)\./);
  // μ = c/(1−φ) = media de u (≈ 0: la estacionalidad ya lleva el nivel) y la conjunta queda anotada.
  const u = Float64Array.from(hourly.y, (v, i) => v - f.seasonalFit[i]);
  const uBar = sampleMean(u);
  assert.ok(Math.abs(f.params.c / (1 - f.params.phi) - uBar) < 1e-9);
  assert.ok(relDiff(f.params.muJoint, joint.params.c / (1 - joint.params.phi)) < 1e-12);
  assert.ok(Math.abs(f.params.muJoint - uBar) > 0.25 * 59, 'la conjunta se alejaba más de 0,25 desviaciones típicas');
  // c sin error estándar; el resto, sí; la media sigue contando como parámetro.
  assert.equal(f.stderr.c, null);
  for (const k of ['phi', 'omega', 'alpha', 'gamma', 'beta']) assert.ok(f.stderr[k] > 0, `e.e. de ${k}`);
  assert.equal(f.nParams, joint.nParams);
  assert.equal(f.nParams, 6 + f.params.seasonal.nCoef);
  assert.deepEqual(f.params.fixed, []);
  // `converged` describe el ajuste restringido, que es un máximo de su verosimilitud…
  assert.equal(f.converged, true, f.message);
  assert.ok(f.optim.gain < 1e-6);
  // …más baja que la conjunta (tiene un grado de libertad menos), pero poco.
  assert.ok(f.logLik < joint.logLik && f.logLik > joint.logLik - 40, `ℓ anclada ${f.logLik}, conjunta ${joint.logLik}`);
  // Es lo mismo que estimar sobre u − ū con c fijo en 0.
  const centred = fitDynamic(Float64Array.from(u, (v) => v - uBar), { mean: 'ar1', vol: 'egarch', dist: 'normal' }, { fixedParams: { c: 0 } });
  assert.ok(Math.abs(centred.logLik - f.logLik) < 1e-5, `ℓ centrada ${centred.logLik}, anclada ${f.logLik}`);
  for (const k of ['phi', 'omega', 'alpha', 'gamma', 'beta']) {
    assert.ok(Math.abs(centred.params[k] - f.params[k]) < 5e-3 * f.stderr[k], `${k}: ${centred.params[k]} ≠ ${f.params[k]}`);
    assert.ok(relDiff(centred.stderr[k], f.stderr[k]) < 0.02, `e.e. de ${k}: ${centred.stderr[k]} ≠ ${f.stderr[k]}`);
  }
  // La senda central de la simulación revierte a s(τ) + ū, no a s(τ) + 28.
  const times = nextTimes(f.state.lastT, 'H', 24 * 28);
  const centre = centralPath(f, times, { origin: f.state.lastT });
  assert.ok(Math.abs(sampleMean(centre) / mean - 1) < 0.02, `media de la senda central ${sampleMean(centre)}`);
  // El resumen que se guarda lleva la marca y el aviso.
  const sum = summarizeFit(f);
  assert.equal(sum.params.meanTargeted, true);
  assert.ok(sum.warnings.some((w) => /anclado a la media/.test(w)));
  assert.equal(sum.spec.params.meanTargeted, true);
});

test('anclaje de la media: reabrir un proyecto (fixedParams) reproduce el ajuste anclado bit a bit', () => {
  const hourly = loadSpotHorario();
  const cases = [
    // horario (6.000 h) con GJR: anclado y convergido
    [{ t: hourly.t.subarray(0, 6000), y: hourly.y.subarray(0, 6000), freq: 'H' },
      spec({ transform: 'none', mean: 'ar1', vol: 'gjr', seasonality: { components: ['hod', 'dow'], interactHodDow: true } })],
    // diario sin estacionalidad: ū ≠ 0 y c = (1−φ)·ū distinto de cero
    [spot, spec({ transform: 'none', mean: 'ar1', vol: 'garch', dist: 't' })],
    // en logaritmos, con innovaciones empíricas
    [{ t: hourly.t.subarray(9000, 13000), y: Float64Array.from(hourly.y.subarray(9000, 13000), (v) => Math.abs(v) + 5), freq: 'H' },
      spec({ transform: 'log', mean: 'ar1', vol: 'egarch', dist: 'empirical', seasonality: { components: ['hod'] } })],
  ];
  let targeted = 0;
  for (const [series, sp] of cases) {
    const a = fitModel(series, sp);
    if (a.params.meanTargeted) targeted++;
    const saved = JSON.parse(JSON.stringify(summarizeFit(a)));
    const b = fitModel(series, { ...sp, params: saved.params }, { fixedParams: saved.params });
    const sa = summarizeFit(a);
    const sb = summarizeFit(b);
    assert.equal(sb.estimator, 'filtro');
    for (const k of ['estimator', 'optim']) { delete sa[k]; delete sb[k]; }
    assert.deepEqual(sb, sa, JSON.stringify([sp.transform, sp.vol, sp.dist]));
    assert.equal(b.params.meanTargeted, a.params.meanTargeted);
    assert.deepEqual(b.warnings, a.warnings);
    assert.equal(b.stderr.c, a.stderr.c);
    assert.equal(b.nParams, a.nParams);
    for (const k of ['eps', 'sigma', 'z']) assert.deepEqual(b.fitted[k], a.fitted[k], k);
    assert.deepEqual(b.innov.sample, a.innov.sample);
    // y la receta que sale de uno y de otro es la misma
    const times = nextTimes(a.state.lastT, series.freq, 12);
    assert.deepEqual(toRecipeVar(variable(sp), b, times, {}).center, toRecipeVar(variable(sp), a, times, {}).center);
  }
  assert.ok(targeted >= 2, `se esperaba el anclaje en al menos dos casos (${targeted})`);
  // El diario sin estacionalidad: c anclado ≠ 0 y nivel = media de los datos.
  const d = fitModel(spot, cases[1][1]);
  assert.equal(d.params.meanTargeted, true);
  assert.ok(relDiff(d.derived.longRunLevel, sampleMean(spot.y)) < 1e-9);
  assert.ok(relDiff(d.params.c, (1 - d.params.phi) * sampleMean(spot.y)) < 1e-9);
  assert.match(d.warnings.find((w) => /anclado/.test(w)), /lo dejaba en 79,35, lejos de la media histórica \(96,02\)/);
  // Un usuario que fija c a mano no ve su valor sustituido.
  const fixedC = fitModel(spot, cases[1][1], { fixedParams: { c: 3 } });
  assert.equal(fixedC.params.c, 3);
  assert.equal(fixedC.params.meanTargeted, false);
});

// ─────────────────────────────── summarizeFit ───────────────────────────────

test('summarizeFit: JSON puro, sin series', () => {
  const f = fitModel(spot, spec({ transform: 'none', mean: 'ar1', seasonality: { components: ['dow', 'moy'] }, vol: 'garch', dist: 't' }));
  const s = summarizeFit(f);
  isPlainJson(s);
  assert.ok(!('fitted' in s) && !('seasonalFit' in s));
  assert.equal(s.innov.sample, null);
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  assert.equal(s.logLik, f.logLik);
  assert.deepEqual(s.params.seasonal, f.params.seasonal);
  assert.equal(s.spec.params.alpha, f.params.alpha);
  assert.equal(summarizeFit(null), null);
  // No modifica el modelo calibrado.
  assert.ok(f.fitted.z instanceof Float64Array);
  // También para modelos manuales.
  const m = manualModel(spec({ params: { c: 0, sigma: 0.02 }, start: { value: 40 } }), { freq: 'D', lastT: 0 });
  isPlainJson(summarizeFit(m));
});

// ─────────────────────────────── centralPath / toRecipeVar ───────────────────────────────

test('senda central, paseo aleatorio: hist lineal en k, zero plana, manual con la deriva anual', () => {
  const f = fitModel(elec, spec({ vol: 'garch', dist: 't' }));
  const times = nextTimes(f.state.lastT, 'B', 40);
  const u0 = f.state.lastU;
  const hist = centralPath(f, times, { origin: f.state.lastT });
  assert.ok(hist instanceof Float64Array);
  for (let k = 1; k <= 40; k++) assert.ok(Math.abs(hist[k - 1] - (u0 + f.params.c * k)) < 1e-13);
  const zero = centralPath(f, times, { drift: drift('zero') });
  for (const v of zero) assert.equal(v, u0);
  const man = centralPath(f, times, { drift: drift('manual', { annual: 0.126 }) });
  for (let k = 1; k <= 40; k++) assert.ok(Math.abs(man[k - 1] - (u0 + (0.126 / 252) * k)) < 1e-13);
  assert.throws(() => centralPath(f, times, { drift: { mode: 'manual', annual: null } }), /Falta la deriva anual/);
  assert.throws(() => centralPath(f, times, { drift: { mode: 'forward' } }), /Senda central desconocida/);
  // Con saltos la deriva histórica incluye su media: c + λ_J·μ_J.
  const rw = fitModel(S.sim_jump, spec({ transform: 'none', jumps: true }));
  const cp = centralPath(rw, nextTimes(rw.state.lastT, 'D', 5));
  const slope = rw.params.c + rw.params.jump.lambda * rw.params.jump.mu;
  for (let k = 1; k <= 5; k++) assert.ok(Math.abs(cp[k - 1] - (rw.state.lastU + slope * k)) < 1e-12);
  // RecipeVar: d0 = 0, phi = 1.
  const rv = toRecipeVar(variable(spec({ vol: 'garch', dist: 't' })), f, times, { origin: f.state.lastT });
  assert.equal(rv.d0, 0);
  assert.equal(rv.phi, 1);
  assert.deepEqual(rv.center, Array.from(hist));
});

test('senda central, reversión: θ + s(τ) y d0 = última desviación', () => {
  const sp = spec({ transform: 'log', mean: 'ar1', seasonality: { components: ['dow', 'moy'] }, vol: 'const', dist: 'normal' });
  const f = fitModel(spot, sp);
  const p = f.params;
  const origin = f.state.lastT;
  const times = nextTimes(origin, 'D', 120);
  const theta = p.c / (1 - p.phi);
  const s = evalSeasonal(p.seasonal, times);
  for (const mode of ['hist', 'zero']) {
    const m = centralPath(f, times, { origin, drift: drift(mode) });
    for (let k = 0; k < 120; k++) assert.ok(Math.abs(m[k] - (theta + s[k])) < 1e-12, `${mode} k=${k}`);
    const rv = toRecipeVar(variable({ ...sp, drift: drift(mode) }), f, times, { origin });
    // d0 = x_0 − m_0 = u_0 − θ: la última desviación respecto a la senda central.
    assert.ok(Math.abs(rv.d0 - (f.state.lastU - theta)) < 1e-12);
    assert.ok(Math.abs(rv.d0 - (f.state.lastX - (theta + evalSeasonal(p.seasonal, [origin])[0]))) < 1e-12);
    assert.equal(rv.phi, p.phi);
    assert.equal(rv.transform, 'log');
  }
  // Manual: el nivel lo fija el usuario y de la estacionalidad solo queda la forma (media 0).
  const man = centralPath(f, times, { drift: drift('manual', { level: 70 }) });
  const shape = seasonalShape(p.seasonal, times);
  for (let k = 0; k < 120; k++) assert.ok(Math.abs(man[k] - (Math.log(70) + shape[k])) < 1e-12);
  const rvm = toRecipeVar(variable({ ...sp, drift: drift('manual', { level: 70 }) }), f, times, { origin });
  assert.ok(Math.abs(rvm.d0 - (f.state.lastX - Math.log(70) - seasonalShape(p.seasonal, [origin])[0])) < 1e-12);
  assert.throws(() => centralPath(f, times, { drift: drift('manual', { level: -5 }) }), /debe ser mayor que 0/);
  assert.throws(() => centralPath(f, times, { drift: drift('manual') }), /Falta el nivel de largo plazo/);
  // Sin estacionalidad la senda es constante.
  const g = fitModel(spot, spec({ transform: 'none', mean: 'ar1' }));
  const mg = centralPath(g, times);
  for (const v of mg) assert.ok(Math.abs(v - g.params.c / (1 - g.params.phi)) < 1e-12);
  // El origen por defecto es el último dato.
  assert.equal(toRecipeVar(variable(sp), f, times).d0, toRecipeVar(variable(sp), f, times, { origin }).d0);
});

test('senda central anclada a una curva: escalón, lineal y forma estacional', () => {
  const sp = spec({ transform: 'log', mean: 'ar1', seasonality: { components: ['dow'] }, vol: 'const' });
  const f = fitModel(spot, sp);
  const origin = f.state.lastT;
  const times = nextTimes(origin, 'D', 90);
  const points = [{ t: origin + 30 * DAY, v: 60 }, { t: origin, v: 50 }, { t: origin + 60 * DAY, v: 90 }];
  const lin = centralPath(f, times, { origin, drift: drift('curve', { curve: { points, interp: 'linear', applySeasonalShape: false, anchor: 'median' } }) });
  const step = centralPath(f, times, { origin, drift: drift('curve', { curve: { points, interp: 'step', applySeasonalShape: false, anchor: 'median' } }) });
  for (let k = 1; k <= 90; k++) {
    const F = k <= 30 ? 50 + (10 * k) / 30 : k <= 60 ? 60 + (30 * (k - 30)) / 30 : 90;
    assert.ok(Math.abs(lin[k - 1] - Math.log(F)) < 1e-12, `lineal k=${k}`);
    const Fs = k < 30 ? 50 : k < 60 ? 60 : 90;
    assert.ok(Math.abs(step[k - 1] - Math.log(Fs)) < 1e-12, `escalón k=${k}`);
  }
  const shaped = centralPath(f, times, { origin, drift: drift('curve', { curve: { points, interp: 'linear', applySeasonalShape: true, anchor: 'median' } }) });
  const shape = seasonalShape(f.params.seasonal, times);
  for (let k = 0; k < 90; k++) assert.ok(Math.abs(shaped[k] - (lin[k] + shape[k])) < 1e-12);
  // d0 con curva: x_0 − [g(F(τ_0)) + s̃(τ_0)].
  const model = { ...sp, drift: drift('curve', { curve: { points, interp: 'linear', applySeasonalShape: true, anchor: 'median' } }) };
  const rv = toRecipeVar(variable(model), f, times, { origin });
  assert.ok(Math.abs(rv.d0 - (f.state.lastX - Math.log(50) - seasonalShape(f.params.seasonal, [origin])[0])) < 1e-12);
  assert.deepEqual(rv.center, Array.from(shaped));
  // Paseo aleatorio anclado a curva: d0 = 0 y la senda es la curva.
  const rw = fitModel(elec, spec({ vol: 'garch' }));
  const tb = nextTimes(rw.state.lastT, 'B', 10);
  const rvw = toRecipeVar(variable({ ...spec({ vol: 'garch' }), drift: drift('curve', { curve: { points: [{ t: 0, v: 70 }], interp: 'step' } }) }), rw, tb, {});
  assert.equal(rvw.d0, 0);
  for (const v of rvw.center) assert.ok(Math.abs(v - Math.log(70)) < 1e-14);
  // Errores.
  assert.throws(() => centralPath(f, times, { drift: drift('curve') }), /la curva no tiene puntos/);
  assert.throws(() => centralPath(f, times, { drift: drift('curve', { curve: { points: [{ t: 0, v: -1 }], interp: 'step' } }) }), /curva de anclaje debe ser mayor que 0/);
});

test('toRecipeVar: bloque de volatilidad, innovaciones y saltos; todo JSON puro', () => {
  const times = nextTimes(elec.t[elec.t.length - 1], 'B', 20);
  const check = (sp, series = elec) => {
    const f = fitModel(series, sp);
    const rv = toRecipeVar(variable(sp), f, times, { origin: f.state.lastT });
    isPlainJson(rv);
    assert.deepEqual(JSON.parse(JSON.stringify(rv)), rv);
    assert.equal(rv.kind, 'dynamic');
    assert.deepEqual([rv.id, rv.symbol, rv.name, rv.unit], ['v1', 'X', 'Variable X', '€/MWh']);
    assert.equal(rv.center.length, 20);
    assert.equal(rv.vol.type, sp.vol);
    assert.equal(rv.vol.sigma2Next, f.state.sigma2Next);
    assert.deepEqual(rv.spec.params, JSON.parse(JSON.stringify(f.params)));
    assert.equal(rv.fit.logLik, f.logLik);
    return { f, rv };
  };
  let r = check(spec({ vol: 'const' }));
  assert.deepEqual(r.rv.vol, { type: 'const', sigma: r.f.params.sigma, omega: null, alpha: null, beta: null, gamma: null, lambda: null, absZMean: null, sigma2Next: r.f.params.sigma ** 2 });
  assert.deepEqual(r.rv.innov, { dist: 'normal', nu: null, sample: null });
  assert.equal(r.rv.jumps, null);
  r = check(spec({ vol: 'garch', dist: 't' }));
  assert.deepEqual(Object.keys(r.rv.vol), ['type', 'sigma', 'omega', 'alpha', 'beta', 'gamma', 'lambda', 'absZMean', 'sigma2Next']);
  assert.equal(r.rv.vol.omega, r.f.params.omega);
  assert.equal(r.rv.vol.sigma, null);
  assert.deepEqual(r.rv.innov, { dist: 't', nu: r.f.params.nu, sample: null });
  r = check(spec({ vol: 'gjr' }));
  assert.equal(r.rv.vol.gamma, r.f.params.gamma);
  r = check(spec({ vol: 'ewma' }));
  assert.equal(r.rv.vol.lambda, r.f.params.lambda);
  // EGARCH: E|z| de la estimación — √(2/π) con normal y empírica, exacta con t.
  r = check(spec({ vol: 'egarch' }));
  assert.ok(Math.abs(r.rv.vol.absZMean - Math.sqrt(2 / Math.PI)) < 1e-16);
  r = check(spec({ vol: 'egarch', dist: 't' }));
  const nu = r.f.params.nu;
  const tRef = ref.absZMeanT;       // interpolación tosca: basta comprobar que está entre vecinos
  const lo = tRef.filter((e) => e.nu <= nu).pop();
  const hi = tRef.find((e) => e.nu >= nu);
  assert.ok(r.rv.vol.absZMean >= lo.value - 1e-12 && r.rv.vol.absZMean <= hi.value + 1e-12);
  assert.ok(r.rv.vol.absZMean < Math.sqrt(2 / Math.PI));
  r = check(spec({ vol: 'egarch', dist: 'empirical' }));
  assert.ok(Math.abs(r.rv.vol.absZMean - Math.sqrt(2 / Math.PI)) < 1e-16);
  assert.ok(Array.isArray(r.rv.innov.sample));
  assert.equal(r.rv.innov.sample.length, r.f.nObs);
  assert.deepEqual(r.rv.innov.sample, Array.from(r.f.innov.sample));
  // Saltos: sigma2Next es solo la difusión; el núcleo añade el salto compensado.
  r = check(spec({ transform: 'none', mean: 'ar1', jumps: true }), S.sim_jump);
  assert.deepEqual(r.rv.jumps, { lambda: r.f.params.jump.lambda, mu: r.f.params.jump.mu, sigma: r.f.params.jump.sigma });
  assert.equal(r.rv.vol.sigma2Next, r.f.params.sigma ** 2);
  const theta = (r.f.params.c + r.rv.jumps.lambda * r.rv.jumps.mu) / (1 - r.f.params.phi);
  for (const v of r.rv.center) assert.ok(Math.abs(v - theta) < 1e-12);
});

test('toRecipeVar: variables iid y deterministas, y errores', () => {
  const times = nextTimes(Date.UTC(2026, 11, 31), 'D', 6);
  const iid = toRecipeVar({ id: 'a', symbol: 'VOL', name: 'Volumen', unit: 'MWh', kind: 'parametric', model: { family: 'iid', iid: { dist: 'normal', params: { mean: 100, sd: 8 }, draw: 'perPath' } } }, null, times, {});
  isPlainJson(iid);
  assert.equal(iid.kind, 'iid');
  assert.deepEqual(iid.iid, { dist: 'normal', params: { mu: 100, sigma: 8 }, draw: 'perPath' });
  assert.equal(iid.spec.family, 'iid');
  const det = toRecipeVar({ id: 'b', symbol: 'PEAJE', name: 'Peaje', kind: 'deterministic', model: { family: 'det', det: { points: null, value: 3.2, interp: 'step' } } }, undefined, times);
  isPlainJson(det);
  assert.deepEqual(det, { id: 'b', symbol: 'PEAJE', name: 'Peaje', unit: '', kind: 'det', spec: { family: 'det', det: { points: null, value: 3.2, interp: 'step' } }, values: [3.2, 3.2, 3.2, 3.2, 3.2, 3.2] });
  const curve = toRecipeVar({ id: 'c', symbol: 'C', kind: 'deterministic', model: { family: 'det', det: { points: [{ t: times[0], v: 1 }, { t: times[4], v: 5 }], value: 0, interp: 'linear' } } }, null, times);
  assert.deepEqual(curve.values, [1, 2, 3, 4, 5, 5]);
  // Errores.
  const sp = spec({ vol: 'garch' });
  const f = fitModel(elec, sp);
  assert.throws(() => toRecipeVar(variable(sp), null, times), /«Variable X» no está calibrada/);
  assert.throws(() => toRecipeVar({ id: 'z', symbol: 'Z' }, null, times), /no tiene modelo/);
  assert.throws(() => toRecipeVar(variable({ ...sp, vol: 'egarch' }), f, times), /ha cambiado desde la última calibración \(vol\)/);
  assert.throws(() => toRecipeVar(variable({ ...sp, transform: 'none' }), f, times), /ha cambiado desde la última calibración \(transform\)/);
  assert.throws(() => toRecipeVar(variable({ ...sp, vol: 'garch', jumps: true }), f, times), /ha cambiado desde la última calibración \(saltos\)/);
  assert.throws(() => toRecipeVar({ id: 'q', symbol: 'Q', model: { family: 'iid', iid: { dist: 'normal', params: { mu: 0 } } } }, null, times), /sigma/);
  assert.throws(() => toRecipeVar({ id: 'q', symbol: 'Q', model: { family: 'det', det: { points: [], value: null } } }, null, times), /valor constante o una curva/);
  assert.throws(() => toRecipeVar({ id: 'q', symbol: 'Q', model: { family: 'copula' } }, null, times), /Familia de modelo desconocida/);
  // Cambiar solo la deriva no obliga a recalibrar.
  assert.equal(toRecipeVar(variable({ ...sp, drift: drift('zero') }), f, times).center[5], f.state.lastU);
});

test('el núcleo de simulación acepta la RecipeVar y respeta media y varianza del primer paso', async (t) => {
  let simulate;
  try {
    ({ simulate } = await import('../../app/src/engine/simulate.js'));
  } catch (e) {
    t.skip(`simulate.js no disponible: ${e.message}`);
    return;
  }
  const nPaths = 40000;
  const run = (sp, series, freq) => {
    const f = fitModel(series, sp);
    const times = Array.from(nextTimes(f.state.lastT, freq, 3));
    const rv = toRecipeVar(variable(sp), f, times, { origin: f.state.lastT });
    const recipe = {
      format: 'riesgo-lab/receta', version: 1, meta: { project: 'test', notes: [] },
      settings: { freq, nSteps: 3, nPaths, seed: 123, origin: f.state.lastT, times },
      variables: [rv],
      dependence: { mode: 'independent', ids: [rv.id], matrix: null, chol: null, nu: null, hist: null },
    };
    const paths = simulate(recipe, { pathStart: 0, pathCount: nPaths })[rv.id];
    let m = 0;
    let v = 0;
    const g = rv.transform === 'log' ? Math.log : (x) => x;
    for (let p = 0; p < nPaths; p++) m += g(paths[p * 3]);
    m /= nPaths;
    for (let p = 0; p < nPaths; p++) v += (g(paths[p * 3]) - m) ** 2;
    v /= nPaths - 1;
    return { f, rv, m, v };
  };
  // GARCH con t: x_1 = center_1 + φ·d0 + σ_1·z, Var = sigma2Next.
  let r = run(spec({ vol: 'garch', dist: 't' }), elec, 'B');
  let sd = Math.sqrt(r.rv.vol.sigma2Next);
  assert.ok(Math.abs(r.m - r.rv.center[0]) < 5 * sd / Math.sqrt(nPaths), `media ${r.m} centro ${r.rv.center[0]}`);
  assert.ok(Math.abs(r.v / r.rv.vol.sigma2Next - 1) < 0.08, `varianza ${r.v} sigma2Next ${r.rv.vol.sigma2Next}`);
  // AR(1) estacional con saltos (compensados): media = center_1 + φ·d0; varianza = σ² + λ(μ² + σ_J²).
  r = run(spec({ transform: 'none', mean: 'ar1', seasonality: { components: ['dow'] }, jumps: true }), spot, 'D');
  const j = r.rv.jumps;
  const total = r.rv.vol.sigma2Next + j.lambda * (j.mu ** 2 + j.sigma ** 2);
  sd = Math.sqrt(total);
  assert.ok(Math.abs(r.m - (r.rv.center[0] + r.rv.phi * r.rv.d0)) < 5 * sd / Math.sqrt(nPaths), `media ${r.m}`);
  assert.ok(Math.abs(r.v / total - 1) < 0.08, `varianza ${r.v} total ${total}`);
  // Empírica: la muestra es la marginal de z.
  r = run(spec({ vol: 'egarch', dist: 'empirical' }), elec, 'B');
  assert.ok(Math.abs(r.v / r.rv.vol.sigma2Next - 1) < 0.08);
});

// ─────────────────────────────── manualModel ───────────────────────────────

test('manualModel: parámetros a mano, varianza inicial en el nivel incondicional', () => {
  const lastT = Date.UTC(2026, 11, 31);
  const m = manualModel(spec({ mean: 'ar1', vol: 'garch', dist: 't', drift: drift('manual', { level: 60 }),
    params: { c: 0.04, phi: 0.99, omega: 2e-6, alpha: 0.08, beta: 0.9, nu: 6 }, paramsSource: 'manual', start: { value: 50 } }), { freq: 'D', lastT, lastValue: 999 });
  assert.equal(m.estimator, 'manual');
  assert.equal(m.fitted, null);
  assert.equal(m.logLik, null);
  assert.equal(m.nObs, 0);
  assert.equal(m.spec.paramsSource, 'manual');
  assert.deepEqual(m.state, { lastT, lastY: 50, lastX: Math.log(50), lastU: Math.log(50), sigma2Next: 2e-6 / (1 - 0.98) });
  assert.deepEqual(m.innov, { dist: 't', nu: 6, sample: null });
  assert.ok(relDiff(m.derived.halfLife, -Math.LN2 / Math.log(0.99)) < 1e-14);
  assert.ok(relDiff(m.derived.annualVol, Math.sqrt((2e-6 / 0.02) * 365)) < 1e-12);
  assert.ok(relDiff(m.derived.longRunLevel, Math.exp(4)) < 1e-12);
  assert.deepEqual(m.params.fixed, ['c', 'phi', 'omega', 'alpha', 'beta', 'nu']);
  // Sirve para la receta igual que un modelo calibrado.
  const times = nextTimes(lastT, 'D', 5);
  const rv = toRecipeVar(variable(m.spec, { kind: 'parametric' }), m, times, { origin: lastT });
  assert.equal(rv.kind, 'dynamic');
  for (const v of rv.center) assert.ok(Math.abs(v - Math.log(60)) < 1e-14);
  assert.ok(Math.abs(rv.d0 - (Math.log(50) - Math.log(60))) < 1e-14);
  assert.equal(rv.vol.sigma2Next, m.state.sigma2Next);
  assert.equal(rv.spec.paramsSource, 'manual');
  isPlainJson(rv);
  // El valor inicial cae a lastValue si no hay spec.start; c vale 0 por defecto.
  const g = manualModel(spec({ params: { sigma: 0.02 } }), { freq: 'B', lastT, lastValue: 80 });
  assert.equal(g.state.lastY, 80);
  assert.equal(g.params.c, 0);
  assert.equal(g.params.phi, 1);
  assert.equal(g.state.sigma2Next, 0.02 ** 2);
  assert.ok(relDiff(g.derived.annualVol, 0.02 * Math.sqrt(252)) < 1e-14);
  // Otras volatilidades: gjr, egarch (media geométrica), ewma (σ inicial), saltos (solo difusión).
  const base = { c: 0, omega: 1e-5, alpha: 0.04, gamma: 0.06, beta: 0.9 };
  assert.ok(relDiff(manualModel(spec({ vol: 'gjr', params: base, start: { value: 1 } }), {}).state.sigma2Next, 1e-5 / (1 - 0.04 - 0.03 - 0.9)) < 1e-12);
  const eg = manualModel(spec({ vol: 'egarch', params: { c: 0, omega: -0.4, alpha: 0.1, gamma: -0.05, beta: 0.95 }, start: { value: 1 } }), {});
  assert.ok(relDiff(eg.state.sigma2Next, Math.exp(-0.4 / 0.05)) < 1e-12);
  assert.ok(Math.abs(eg.vol.absZMean - Math.sqrt(2 / Math.PI)) < 1e-16);
  assert.equal(manualModel(spec({ vol: 'ewma', params: { lambda: 0.94, sigma: 0.01 }, start: { value: 1 } }), {}).state.sigma2Next, 1e-4);
  const jm = manualModel(spec({ jumps: true, params: { sigma: 0.02, jump: { lambda: 0.05, mu: -0.1, sigma: 0.2 } }, start: { value: 30 } }), { freq: 'D' });
  assert.equal(jm.state.sigma2Next, 0.02 ** 2);
  assert.ok(relDiff(jm.derived.jumpsPerYear, 0.05 * 365) < 1e-14);
  assert.ok(relDiff(jm.derived.annualDrift, 0.05 * -0.1 * 365) < 1e-14);
});

test('manualModel: errores en castellano', () => {
  const ok = { c: 0, sigma: 0.02 };
  assert.throws(() => manualModel(spec({ params: null, start: { value: 1 } }), {}), /hay que indicar los parámetros del modelo a mano/);
  assert.throws(() => manualModel(spec({ params: { c: 0 }, start: { value: 1 } }), {}), /Faltan parámetros.*σ/);
  assert.throws(() => manualModel(spec({ params: ok }), {}), /Falta el valor inicial/);
  assert.throws(() => manualModel(spec({ params: ok, start: { value: -3 } }), {}), /valor inicial debe ser mayor que 0/);
  assert.equal(manualModel(spec({ transform: 'none', params: ok, start: { value: -3 } }), {}).state.lastX, -3);
  assert.throws(() => manualModel(spec({ dist: 'empirical', params: ok, start: { value: 1 } }), {}), /innovaciones empíricas.*sin datos no existen/);
  assert.throws(() => manualModel(spec({ vol: 'garch', params: { c: 0, omega: 1e-6, alpha: 0.3, beta: 0.8 }, start: { value: 1 } }), {}), /α \+ β debe ser menor que 1/);
  assert.throws(() => manualModel(spec({ vol: 'ewma', params: { lambda: 0.94 }, start: { value: 1 } }), {}), /volatilidad inicial σ/);
  assert.throws(() => manualModel(spec({ mean: 'ar1', params: { c: 0, phi: 1, sigma: 1 }, start: { value: 1 } }), {}), /φ debe estar entre/);
  assert.throws(() => manualModel(spec({ dist: 't', params: { c: 0, sigma: 1, nu: 2 }, start: { value: 1 } }), {}), /mayores que 2/);
  assert.throws(() => manualModel(spec({ mean: 'ar1', seasonality: { components: ['dow'] }, params: { c: 0, phi: 0.9, sigma: 1 }, start: { value: 1 } }), { freq: 'D' }), /Sin histórico no se puede estimar la estacionalidad/);
  assert.throws(() => manualModel({ family: 'iid' }, {}), /solo admite modelos dinámicos/);
  assert.throws(() => manualModel(spec({ jumps: true, params: { sigma: 0.02 }, start: { value: 1 } }), {}), /Faltan parámetros.*λ_J/);
});

// ─────────────────────────────── parametric.js ───────────────────────────────

test('interpPoints y detValues', () => {
  const pts = [{ t: 20, v: 2 }, { t: 10, v: 1 }, { t: 40, v: 6 }];
  assert.deepEqual(Array.from(interpPoints(pts, [0, 10, 15, 20, 30, 40, 99], 'linear')), [1, 1, 1.5, 2, 4, 6, 6]);
  assert.deepEqual(Array.from(interpPoints(pts, [0, 10, 15, 20, 30, 39.9, 40, 99], 'step')), [1, 1, 1, 2, 2, 2, 6, 6]);
  assert.deepEqual(Array.from(interpPoints([{ t: 5, v: 7 }], [0, 5, 9])), [7, 7, 7]);
  // fecha repetida: vale el último punto escrito
  assert.deepEqual(Array.from(interpPoints([{ t: 1, v: 1 }, { t: 1, v: 3 }, { t: 2, v: 5 }], [1, 1.5], 'linear')), [3, 4]);
  assert.throws(() => interpPoints([], [1]), /no tiene puntos/);
  assert.throws(() => interpPoints([{ t: 1, v: NaN }], [1]), /sin fecha o sin valor/);
  assert.throws(() => interpPoints(pts, [1], 'cubic'), /Interpolación desconocida/);
  assert.deepEqual(Array.from(detValues({ points: null, value: 4, interp: 'step' }, [1, 2, 3])), [4, 4, 4]);
  assert.deepEqual(Array.from(detValues({ points: pts, value: 4, interp: 'step' }, [12, 25])), [1, 2]);
  assert.deepEqual(Array.from(detValues({ points: pts, value: 4 }, [15])), [1.5]);
  assert.throws(() => detValues({ points: [], value: undefined }, [1]), /valor constante o una curva/);
  assert.throws(() => detValues(null, [1]), /Falta la definición/);
});

test('validateIid: nombres canónicos y errores', () => {
  assert.deepEqual(validateIid({ dist: 'uniform', params: { a: 1, b: 3 } }), { dist: 'uniform', params: { min: 1, max: 3 }, draw: 'perStep' });
  assert.equal(validateIid({ dist: 'poisson', params: { lambda: 2 }, draw: 'perPath' }).draw, 'perPath');
  assert.throws(() => validateIid(null), /Falta la distribución/);
  assert.throws(() => validateIid({ dist: 'normal', params: { mu: 0, sigma: 1 }, draw: 'cadaLunes' }), /Modo de sorteo desconocido/);
  assert.throws(() => validateIid({ dist: 'cauchy', params: {} }), /desconocida/);
  assert.throws(() => validateIid({ dist: 'triangular', params: { min: 3, mode: 1, max: 5 } }), /moda/);
});

// ─────────────────────────────── candidateSpecs ───────────────────────────────

test('candidateSpecs: referencia siempre, variantes según los indicadores, como mucho 8', () => {
  const flags = (over = {}) => ({ stationary: 'no', meanReverting: false, archEffects: false, fatTails: false, jumps: false,
    asymmetry: false, seasonal: false, shortSample: false, hasNonPositive: false, ...over });
  const diag = (f, extra = {}) => ({ n: 1000, freq: 'D', start: Date.UTC(2020, 0, 1), end: Date.UTC(2024, 0, 1), canLog: true,
    seasonality: { hod: null, dow: null, moy: null, any: false }, flags: flags(f), ...extra });
  const key = (s) => [s.transform, s.mean, s.vol, s.dist, s.jumps ? 'J' : '', s.seasonality ? 'S' : ''].filter(Boolean).join('/');
  const keys = (list) => list.map((c) => key(c.spec));
  const wellFormed = (list) => {
    assert.ok(list.length >= 1 && list.length <= 8);
    assert.equal(new Set(keys(list)).size, list.length, 'sin repetidos');
    for (const c of list) {
      assert.equal(typeof c.name, 'string');
      assert.ok(c.name.length > 3);
      assert.equal(c.spec.family, 'dynamic');
      assert.equal(c.spec.params, null);
      assert.ok(['hist', 'zero'].includes(c.spec.drift.mode));
      if (c.spec.seasonality) assert.equal(c.spec.mean, 'ar1');
      if (c.spec.jumps) { assert.equal(c.spec.vol, 'const'); assert.equal(c.spec.dist, 'normal'); }
      isPlainJson(c);
    }
  };
  // Serie anodina: solo el browniano geométrico.
  let list = candidateSpecs(diag(), {});
  wellFormed(list);
  assert.deepEqual(keys(list), ['log/rw/const/normal']);
  assert.equal(list[0].presetId, 'gbm');
  assert.match(list[0].name, /Browniano geométrico/);
  // Valores no positivos: paseo aleatorio aritmético, nunca logaritmos.
  for (const d of [diag({ hasNonPositive: true }), diag({}, { canLog: false })]) {
    list = candidateSpecs(d, {});
    assert.equal(list[0].presetId, 'abm');
    assert.ok(list.every((c) => c.spec.transform === 'none'));
  }
  assert.ok(candidateSpecs(diag(), { nature: { canBeNegative: true } }).every((c) => c.spec.transform === 'none'));
  // Estacionaria: añade la reversión a la media.
  list = candidateSpecs(diag({ stationary: 'yes', meanReverting: true }), {});
  wellFormed(list);
  assert.deepEqual(keys(list), ['log/rw/const/normal', 'log/ar1/const/normal']);
  assert.equal(list[1].presetId, 'schwartz1');
  // Efectos ARCH, colas gruesas y asimetría: GARCH-t, GJR-t, EGARCH-t…
  list = candidateSpecs(diag({ archEffects: true, fatTails: true, asymmetry: true }), {});
  wellFormed(list);
  const k = keys(list);
  assert.equal(k[0], 'log/rw/const/normal');
  for (const want of ['log/rw/garch/t', 'log/rw/gjr/t', 'log/rw/egarch/t', 'log/rw/ewma/normal', 'log/rw/garch/empirical']) assert.ok(k.includes(want), `${want} en ${k}`);
  assert.equal(list.find((c) => key(c.spec) === 'log/rw/garch/t').presetId, 'garch');
  assert.equal(list.find((c) => key(c.spec) === 'log/rw/garch/empirical').presetId, 'fhs');
  // Colas gruesas sin ARCH: t con volatilidad constante.
  assert.ok(keys(candidateSpecs(diag({ fatTails: true }), {})).includes('log/rw/const/t'));
  // Saltos.
  list = candidateSpecs(diag({ jumps: true }), {});
  assert.ok(keys(list).includes('log/rw/const/normal/J'));
  assert.equal(list.find((c) => c.spec.jumps).presetId, 'merton');
  list = candidateSpecs(diag({ jumps: true, stationary: 'yes', hasNonPositive: true }), {});
  assert.equal(list.find((c) => c.spec.jumps).presetId, 'mrjd');
  assert.equal(list.find((c) => c.spec.jumps).spec.mean, 'ar1');
  // Estacionalidad detectada (spot horario): versiones estacionales con reversión.
  const seasonal = { hod: { strength: 0.3, pValue: 1e-9 }, dow: { strength: 0.1, pValue: 1e-6 }, moy: { strength: 0.2, pValue: 1e-8 }, any: true };
  list = candidateSpecs(diag({ stationary: 'yes', meanReverting: true, seasonal: true, archEffects: true, fatTails: true, jumps: true, hasNonPositive: true },
    { freq: 'H', seasonality: seasonal }), { freq: 'H' });
  wellFormed(list);
  assert.equal(list[0].presetId, 'abm');
  const withS = list.filter((c) => c.spec.seasonality);
  assert.ok(withS.length >= 3);
  assert.deepEqual(withS[0].spec.seasonality, { components: ['hod', 'dow', 'moy'], trend: false, interactHodDow: true });
  assert.match(withS[0].name, /estacionalidad/);
  assert.ok(list.some((c) => c.spec.jumps && c.spec.seasonality));
  assert.ok(list.some((c) => c.spec.vol === 'garch' && c.spec.dist === 't' && c.spec.seasonality));
  // Con menos de dos años no se propone el perfil mensual; con p-valor alto, ningún componente.
  list = candidateSpecs(diag({ stationary: 'yes', seasonal: true }, { end: Date.UTC(2021, 0, 1), seasonality: seasonal }), {});
  assert.deepEqual(list.find((c) => c.spec.seasonality).spec.seasonality.components, ['hod', 'dow']);
  list = candidateSpecs(diag({ stationary: 'yes', seasonal: true }, { seasonality: { hod: null, dow: { strength: 0.1, pValue: 0.2 }, moy: null, any: false } }), {});
  assert.ok(list.every((c) => !c.spec.seasonality));
  // Muestra corta: nada de GARCH ni saltos.
  list = candidateSpecs(diag({ shortSample: true, archEffects: true, jumps: true, fatTails: true, stationary: 'ambiguous' }), {});
  wellFormed(list);
  assert.ok(list.every((c) => c.spec.vol === 'const' && !c.spec.jumps));
  assert.ok(keys(list).includes('log/ar1/const/normal'));
  // Diagnóstico vacío: no falla.
  assert.equal(candidateSpecs(null, undefined).length, 1);
  assert.equal(candidateSpecs({}, {}).length, 1);
});

test('candidateSpecs: todos los candidatos se pueden calibrar sobre una serie real', () => {
  const seasonal = { hod: null, dow: { strength: 0.1, pValue: 1e-6 }, moy: { strength: 0.2, pValue: 1e-8 }, any: true };
  const d = { n: spot.y.length, freq: 'D', start: spot.t[0], end: spot.t[spot.t.length - 1], canLog: true, seasonality: seasonal,
    flags: { stationary: 'yes', meanReverting: true, archEffects: true, fatTails: true, jumps: true, asymmetry: true, seasonal: true, shortSample: false, hasNonPositive: false } };
  const list = candidateSpecs(d, { freq: 'D' });
  assert.equal(list.length, 8);
  for (const c of list) {
    const f = fitModel(spot, c.spec);
    assert.ok(Number.isFinite(f.logLik) && Number.isFinite(f.bic), c.name);
    assert.equal(f.nObs, spot.y.length - 1);
  }
});

test('periodos por año usados al anualizar', () => {
  for (const [freq, ppy] of [['QH', 35040], ['H', 8760], ['D', 365], ['B', 252], ['W', 52], ['M', 12]]) {
    assert.equal(periodsPerYear(freq), ppy);
    const m = manualModel(spec({ params: { sigma: 0.01 }, start: { value: 1 } }), { freq });
    assert.ok(relDiff(m.derived.annualVol, 0.01 * Math.sqrt(ppy)) < 1e-14);
    assert.equal(m.derived.ppy, ppy);
  }
});
