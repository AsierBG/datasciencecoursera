/**
 * model.js — API pública de la calibración: de un histórico y una especificación de modelo
 * a un modelo calibrado, y de ahí a lo que necesita el núcleo de simulación.
 *
 *   fitModel({ t, y, freq }, spec, { fixedParams?, withStderr?, meanTargeting? }) → FittedModel
 *   manualModel(spec, { freq, lastT, lastValue }) → FittedModel            (sin histórico)
 *   centralPath(fitted, times, { origin, drift? }) → Float64Array         m_k, espacio transformado
 *   toRecipeVar(variable, fitted, times, { origin }) → RecipeVar          (JSON puro)
 *   candidateSpecs(diagnostics, meta) → [{ presetId, name, spec }]
 *   summarizeFit(fitted) → FitSummary                                     (JSON puro)
 *
 * El modelo (ARCHITECTURE.md §4)
 * ──────────────────────────────
 *   x_t = g(y_t)                 g = ln ('log') o identidad ('none')
 *   x_t = s(τ_t) + u_t           s: estacionalidad determinista (models/seasonal.js); 0 si no hay
 *   u_t = c + φ·u_{t−1} + ε_t    familia dinámica (models/dynamic.js)
 *
 * Estimación en dos pasos: primero s por OLS sobre x (incluye el nivel medio), después la
 * dinámica de u = x − s por máxima verosimilitud. La estacionalidad exige `mean: 'ar1'`.
 *
 * FittedModel
 * ───────────
 *   { spec,                       // la especificación usada, con params y paramsSource
 *     params,                     // { c, phi, sigma, omega, alpha, beta, gamma, lambda, nu, jump, seasonal,
 *                                 //   sigma2Init, fixed, modelKey, meanTargeted, muJoint }
 *                                 //   (por paso, espacio transformado; null = no aplica)
 *                                 //   sigma2Init = b, arranque de la varianza · fixed = parámetros no estimados ·
 *                                 //   modelKey = firma del modelo al que pertenecen · meanTargeted = nivel de
 *                                 //   largo plazo anclado a la media de los datos (muJoint = el c/(1−φ) que
 *                                 //   daba la estimación conjunta, en el espacio de u)
 *     stderr,                     // mismos nombres; null si no hay (fijo, en una cota o hessiana no definida)
 *     nObs, nParams,              // nObs = n − 1 residuos; nParams = dinámicos estimados + coeficientes estacionales
 *     logLik,                     // log-verosimilitud de x (espacio transformado): la que dan arch/statsmodels
 *     logLikY,                    // log-verosimilitud de y: logLik − Σ ln y_t con 'log' (comparable entre transformaciones)
 *     aic, bic,                   // con logLikY → comparables entre modelos con y sin logaritmo
 *     aicX, bicX,                 // con logLik (los que imprimiría arch sobre x)
 *     converged, message, warnings: string[], onBound: string[], estimator: 'mco'|'mv'|'cmv'|'filtro'|'manual',
 *     freq, nSeries,
 *     fitted: { t, u, eps, sigma, z, jumpProb },   // Float64Array(n−1), alineados con t[1…]
 *     seasonalFit,                // Float64Array(n) con s(τ_t), alineado con la serie completa; null si no hay
 *     state: { lastT, lastY, lastX, lastU, sigma2Next },
 *     innov: { dist, nu, sample },                 // sample: z ordenados, media 0 y varianza 1 ('empirical')
 *     vol: { absZMean, truncation, bounds },       // constantes de la estimación (E|z| de EGARCH, K de saltos…)
 *     optim: { evaluations, iterations, newton, starts, gain },   // trabajo del optimizador (informativo)
 *     derived: { ppy, halfLife, longRunLevel, longRunMeanX, stationarySd, longRunVol, persistence,
 *                volHalfLife, annualVol, annualVolNow, annualDrift, jumpsPerYear, jumpMean, jumpStd },
 *     residualDiagnostics: { jb, lbZ, lbZ2, archLM } }       // cada uno { name, stat, pValue, reject, df, lags }
 *                                 // jb lleva además skew, kurt (exceso) y relevant (false si dist ≠ 'normal':
 *                                 // con colas t o empíricas, que z no sea normal es lo esperado)
 *                                 // Ljung–Box con 10 retardos sobre z (gl − 1 si ar1) y z² (gl − nº de
 *                                 // parámetros dinámicos de la volatilidad); ARCH-LM de Engle con 5 retardos
 *   FitSummary = lo mismo sin `fitted`, `seasonalFit` ni `innov.sample`, con todo en JSON puro.
 *
 * Notas
 *   · `fixedParams` completo (p. ej. `spec.params` de un proyecto guardado) no optimiza:
 *     filtra con esos parámetros y devuelve exactamente lo mismo que el ajuste original.
 *     Parcial (p. ej. `{ lambda: 0.94 }`, la λ de RiskMetrics) fija esos y estima el resto.
 *     Si `fixedParams.modelKey` no corresponde a la especificación actual (los parámetros
 *     son de otro modelo), se ignoran, se recalibra y se avisa en `warnings`.
 *   · `withStderr: false` omite la hessiana (errores estándar a null): útil cuando se
 *     refiltra muchas veces, como en la validación fuera de muestra.
 *   · Anclaje de la media (`meanTargeting`, activo por defecto). Con 'ar1' y volatilidad
 *     no constante, la máxima verosimilitud conjunta puede dejar el nivel de largo plazo
 *     c/(1−φ) lejos de la media de los datos (pondera cada residuo por 1/σ²_t). Si la
 *     diferencia supera 0,10 desviaciones típicas de u, se reestima con el nivel anclado a
 *     la media de u (c = (1−φ)·ū; error estándar de c: null), se marca
 *     `params.meanTargeted = true` y se avisa en `warnings`. `meanTargeting: false` deja la
 *     máxima verosimilitud conjunta tal cual. Detalles en models/dynamic.js.
 *   · Todo es determinista: mismos datos y misma especificación → mismo resultado.
 */

import { periodsPerYear, detectFreq } from './core/time.js';
import { chi2Sf } from './core/special.js';
import { ols } from './core/linalg.js';
import {
  fitDynamic, validateDynamicSpec, unconditionalVariance, volPersistence, LIMITS,
} from './models/dynamic.js';
import {
  fitSeasonal, evalSeasonal, seasonalShape, normalizeSeasonality, seasonalWarnings,
} from './models/seasonal.js';
import { validateIid, detValues, interpPoints, manualDynamic } from './models/parametric.js';

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const fmt = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d).replace('.', ',').replace(/^-/, '−') : '—');
/** Número con 4 cifras significativas y coma decimal ("106,9", "0,01234", "1235"). */
const fmtSig = (x) => {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  const s = a >= 1e6 || (a > 0 && a < 1e-4) ? x.toExponential(3) : String(Number(x.toPrecision(4)));
  return s.replace('.', ',').replace(/^-/, '−');
};

// ═══════════════════════════ contrastes sobre los residuos ═══════════════════════════

function moments(x) {
  const n = x.length;
  let m = 0;
  for (let i = 0; i < n; i++) m += x[i];
  m /= n;
  let m2 = 0;
  let m3 = 0;
  let m4 = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i] - m;
    const d2 = d * d;
    m2 += d2;
    m3 += d2 * d;
    m4 += d2 * d2;
  }
  return { n, mean: m, m2: m2 / n, m3: m3 / n, m4: m4 / n };
}

function testResult(name, stat, df, lags) {
  const ok = Number.isFinite(stat) && df > 0;
  const pValue = ok ? chi2Sf(Math.max(stat, 0), df) : NaN;
  return { name, stat: ok ? stat : NaN, pValue, reject: ok && pValue < 0.05, df, lags };
}

/** Jarque–Bera: JB = n/6·(S² + (K−3)²/4) ~ χ²(2) bajo normalidad. */
function jarqueBera(z) {
  const { n, m2, m3, m4 } = moments(z);
  if (!(m2 > 0) || n < 4) return testResult('Jarque–Bera', NaN, 2, null);
  const skew = m3 / (m2 * Math.sqrt(m2));
  const kurt = m4 / (m2 * m2);
  return { ...testResult('Jarque–Bera', (n / 6) * (skew * skew + 0.25 * (kurt - 3) * (kurt - 3)), 2, null), skew, kurt: kurt - 3 };
}

/** Ljung–Box: Q = n(n+2)·Σ_{k≤h} r_k²/(n−k) ~ χ²(h − dfAdjust). */
function ljungBox(x, lags, dfAdjust, name) {
  const n = x.length;
  const { mean, m2 } = moments(x);
  const df = Math.max(lags - dfAdjust, 1);
  if (!(m2 > 0) || n <= lags + 1) return testResult(name, NaN, df, lags);
  let q = 0;
  for (let k = 1; k <= lags; k++) {
    let s = 0;
    for (let i = k; i < n; i++) s += (x[i] - mean) * (x[i - k] - mean);
    const r = s / (n * m2);
    q += (r * r) / (n - k);
  }
  return testResult(name, n * (n + 2) * q, df, lags);
}

/** ARCH-LM de Engle: regresión de z²_t sobre 1 y q retardos; LM = n_ef·R² ~ χ²(q). */
function archLM(z, q) {
  const n = z.length;
  const name = 'ARCH-LM (Engle)';
  if (n < 3 * q + 5) return testResult(name, NaN, q, q);
  const m = n - q;
  const y = new Float64Array(m);
  const cols = [new Float64Array(m).fill(1)];
  for (let k = 1; k <= q; k++) cols.push(new Float64Array(m));
  for (let i = 0; i < m; i++) {
    y[i] = z[i + q] * z[i + q];
    for (let k = 1; k <= q; k++) cols[k][i] = z[i + q - k] * z[i + q - k];
  }
  try {
    const fit = ols(cols, y);
    return testResult(name, m * fit.r2, q, q);
  } catch (e) {
    return testResult(name, NaN, q, q);
  }
}

function residualDiagnostics(z, spec, fixed) {
  const m = z.length;
  const lags = Math.max(1, Math.min(10, Math.floor(m / 5)));
  const arLags = Math.max(1, Math.min(5, Math.floor(m / 10)));
  const isFixed = (name) => fixed.includes(name);
  const dfMean = spec.mean === 'ar1' && !isFixed('phi') ? 1 : 0;
  const volDyn = { const: 0, ewma: isFixed('lambda') ? 0 : 1, garch: 2, gjr: 3, egarch: 3 }[spec.vol] || 0;
  const z2 = new Float64Array(m);
  for (let i = 0; i < m; i++) z2[i] = z[i] * z[i];
  return {
    // Jarque–Bera contrasta la normalidad de z: solo es un fallo del modelo si las
    // innovaciones se han supuesto normales (con colas t o empíricas, rechazar es lo esperado).
    jb: { ...jarqueBera(z), relevant: spec.dist === 'normal' },
    lbZ: ljungBox(z, lags, dfMean, 'Ljung–Box (residuos)'),
    lbZ2: ljungBox(z2, lags, volDyn, 'Ljung–Box (residuos al cuadrado)'),
    archLM: archLM(z, arLags),
  };
}

// ═══════════════════════════════ magnitudes derivadas ═══════════════════════════════

function gInv(transform, x) {
  return transform === 'log' ? Math.exp(x) : x;
}

/** Nivel de largo plazo en el espacio transformado para una media μ de u: μ + nivel estacional (+ tendencia en el último dato). */
function longRunX(params, state, mu) {
  let level = mu;
  if (params.seasonal) {
    level += params.seasonal.level;
    if (params.seasonal.trend && Number.isFinite(state.lastT)) {
      level += params.seasonal.trendPerYear * ((state.lastT - params.seasonal.t0) / (365.25 * 86_400_000));
    }
  }
  return level;
}

/** El mismo nivel en unidades originales (con 'log' es una mediana). */
function longRunFromMu(spec, params, state, mu) {
  return gInv(spec.transform, longRunX(params, state, mu));
}

/**
 * Magnitudes que se leen mejor que los parámetros. Todas por paso y en el espacio
 * transformado salvo que se diga otra cosa.
 */
function computeDerived(spec, params, freq, state, sigmaSeries) {
  const ppy = periodsPerYear(freq);
  const jump = params.jump;
  const jumpDrift = jump ? jump.lambda * jump.mu : 0;
  const d = {
    ppy,
    halfLife: null,          // pasos que tarda en deshacerse la mitad de una desviación: −ln 2 / ln φ
    longRunLevel: null,      // nivel de largo plazo en unidades originales (con 'log' es una mediana)
    longRunMeanX: null,      // el mismo nivel en el espacio transformado
    stationarySd: null,      // desviación estacionaria de u: σ/√(1−φ²)
    longRunVol: null,        // desviación incondicional de ε por paso (null con EWMA o persistencia en la cota)
    persistence: null,       // persistencia de la volatilidad (garch α+β · gjr α+γ/2+β · egarch β · ewma 1)
    volHalfLife: null,       // pasos que tarda en deshacerse la mitad de un shock de volatilidad
    annualVol: null,         // longRunVol·√ppy (sin nivel de largo plazo: raíz de la media muestral de σ²_t)
    annualVolNow: null,      // volatilidad con la que arranca la simulación, anualizada
    annualDrift: null,       // rw: (c + λ_J·μ_J)·ppy
    jumpsPerYear: null,
    jumpMean: jump ? jump.mu : null,
    jumpStd: jump ? jump.sigma : null,
  };
  const pers = volPersistence(spec, params);
  // Con la persistencia en su cota (modelo integrado) la varianza de largo plazo no es
  // fiable (ω/(1−persistencia) con un denominador de 1e-5): se trata como EWMA.
  const integrated = pers !== null && Math.abs(pers) >= LIMITS.persistenceMax * (1 - 1e-9);
  const uncond = integrated ? null : unconditionalVariance(spec, params);
  if (uncond !== null && uncond > 0 && Number.isFinite(uncond)) {
    d.longRunVol = Math.sqrt(uncond);
    d.annualVol = d.longRunVol * Math.sqrt(ppy);
  } else if (spec.vol !== 'const') {
    let v = NaN;
    if (sigmaSeries && sigmaSeries.length) {
      let s = 0;
      for (let i = 0; i < sigmaSeries.length; i++) s += sigmaSeries[i] * sigmaSeries[i];
      v = s / sigmaSeries.length;
    } else if (params.sigma > 0) v = params.sigma * params.sigma;
    if (v > 0) d.annualVol = Math.sqrt(v * ppy);
  }
  if (pers !== null) {
    d.persistence = pers;
    if (pers > 0 && pers < 1) d.volHalfLife = Math.log(0.5) / Math.log(pers);
  }
  let s2Now = state.sigma2Next;
  if (jump) s2Now += jump.lambda * (jump.mu * jump.mu + jump.sigma * jump.sigma);
  if (s2Now > 0) d.annualVolNow = Math.sqrt(s2Now * ppy);
  if (jump) d.jumpsPerYear = jump.lambda * ppy;
  if (spec.mean === 'ar1') {
    const phi = params.phi;
    if (phi > 0 && phi < 1) d.halfLife = -Math.LN2 / Math.log(phi);
    if (Math.abs(phi) < 1) {
      const theta = (params.c + jumpDrift) / (1 - phi);
      const level = longRunX(params, state, theta);
      d.longRunMeanX = level;
      d.longRunLevel = gInv(spec.transform, level);
      if (d.longRunVol !== null) d.stationarySd = d.longRunVol / Math.sqrt(1 - phi * phi);
    }
  } else {
    d.annualDrift = (params.c + jumpDrift) * ppy;
  }
  return d;
}

// ═══════════════════════════════════ fitModel ═══════════════════════════════════

function normalizeSpec(spec) {
  if (!spec || typeof spec !== 'object') throw fail('SPEC', 'Falta la especificación del modelo.');
  const family = spec.family || 'dynamic';
  if (family !== 'dynamic') {
    throw fail('SPEC', 'Solo los modelos dinámicos se calibran con un histórico: las variables de distribución fija o deterministas no tienen nada que estimar.');
  }
  const transform = spec.transform || 'none';
  if (transform !== 'log' && transform !== 'none') {
    throw fail('SPEC', `Transformación desconocida: «${spec.transform}». Usa 'log' (logaritmo) o 'none' (sin transformar).`);
  }
  const s = { ...spec, family, transform, jumps: !!spec.jumps };
  validateDynamicSpec(s);
  return s;
}

/** Firma de la estructura del modelo: los parámetros guardados solo valen para ella. */
function modelKeyOf(sp, seasonalCfg) {
  const seas = seasonalCfg
    ? `${seasonalCfg.components.join('+')}${seasonalCfg.trend ? '+trend' : ''}${seasonalCfg.interactHodDow ? '+hodxdow' : ''}`
    : '-';
  return [sp.transform, sp.mean, sp.vol, sp.dist, sp.jumps ? 'jumps' : '-', seas].join('|');
}

function empiricalSample(z) {
  const m = z.length;
  let mean = 0;
  for (let i = 0; i < m; i++) mean += z[i];
  mean /= m;
  let v = 0;
  for (let i = 0; i < m; i++) v += (z[i] - mean) * (z[i] - mean);
  const sd = Math.sqrt(v / m);
  const out = new Float64Array(m);
  for (let i = 0; i < m; i++) out[i] = (z[i] - mean) / sd;
  return out.sort();
}

/**
 * Calibra un modelo dinámico sobre un histórico.
 * @param {{ t: ArrayLike<number>, y: ArrayLike<number>, freq?: string }} series
 * @param {object} spec ModelSpec con family 'dynamic'
 * @param {{ fixedParams?: object, withStderr?: boolean }} [opts]
 * @returns FittedModel (ver cabecera)
 */
export function fitModel(series, spec, opts = {}) {
  if (!series || !series.t || !series.y) throw fail('DATA', 'Falta el histórico de la variable (fechas y valores).');
  const sp = normalizeSpec(spec);
  const t = series.t instanceof Float64Array ? series.t : Float64Array.from(series.t);
  const y = series.y instanceof Float64Array ? series.y : Float64Array.from(series.y);
  const n = y.length;
  if (t.length !== n) throw fail('DATA', 'El histórico tiene distinto número de fechas que de valores.');
  if (n < 10) throw fail('TOO_FEW_OBS', `El histórico tiene ${n} datos: hacen falta al menos 10 para calibrar un modelo.`);
  let nonPos = 0;
  let minY = Infinity;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(y[i]) || !Number.isFinite(t[i])) {
      throw fail('NOT_FINITE', 'El histórico contiene huecos o valores no numéricos: límpialo en el paso de datos antes de calibrar.');
    }
    if (y[i] <= 0) nonPos++;
    if (y[i] < minY) minY = y[i];
  }
  if (sp.transform === 'log' && nonPos > 0) {
    throw fail('LOG_NONPOSITIVE', `La serie tiene ${nonPos} ${nonPos === 1 ? 'valor' : 'valores'} menor o igual que cero (mínimo ${fmt(minY)}): no admite la transformación logarítmica. Modeliza el nivel sin transformar ('none').`);
  }
  const freq = series.freq || detectFreq(t).freq || null;
  const warnings = [];
  const seasonalCfg = normalizeSeasonality(sp.seasonality, freq, t);
  // Unos parámetros guardados solo valen para el modelo con el que se estimaron: si la
  // estructura ha cambiado (otra volatilidad, otra transformación…), se recalibra.
  const modelKey = modelKeyOf(sp, seasonalCfg);
  let fixedParams = opts.fixedParams && typeof opts.fixedParams === 'object' ? opts.fixedParams : null;
  if (fixedParams && typeof fixedParams.modelKey === 'string' && fixedParams.modelKey !== modelKey) {
    fixedParams = null;
    warnings.push('Los parámetros guardados eran de otro modelo: se ha vuelto a calibrar con la especificación actual.');
  }

  const x = sp.transform === 'log' ? Float64Array.from(y, Math.log) : y;

  // ── 1) estacionalidad (OLS) ──
  let seasonal = null;
  let seasonalFit = null;
  let u = x;
  if (seasonalCfg) {
    if (sp.mean !== 'ar1') {
      throw fail('SPEC', 'La estacionalidad necesita reversión a la media (ar1): un patrón de calendario solo tiene sentido alrededor de un nivel al que la serie vuelve. Cambia la media a reversión o quita la estacionalidad.');
    }
    if (fixedParams && fixedParams.seasonal && Number.isFinite(fixedParams.seasonal.level)) {
      seasonal = fixedParams.seasonal;
    } else {
      seasonal = fitSeasonal(t, x, seasonalCfg, { freq }).params;
    }
    warnings.push(...seasonalWarnings(seasonal, seasonalCfg));
    seasonalFit = evalSeasonal(seasonal, t);
    u = new Float64Array(n);
    for (let i = 0; i < n; i++) u[i] = x[i] - seasonalFit[i];
  }

  // ── 2) dinámica (máxima verosimilitud) ──
  const dyn = fitDynamic(u, sp, {
    fixedParams,
    withStderr: opts.withStderr !== false,
    meanTargeting: opts.meanTargeting !== false,
  });
  warnings.push(...dyn.warnings);
  const params = { ...dyn.params, seasonal, modelKey };
  const m = dyn.nObs;
  const nParams = dyn.nParams + (seasonal ? seasonal.nCoef : 0);
  let jac = 0;
  if (sp.transform === 'log') for (let i = 1; i < n; i++) jac += x[i];
  const logLikY = dyn.logLik - jac;
  const lnM = Math.log(m);

  const state = { lastT: t[n - 1], lastY: y[n - 1], lastX: x[n - 1], lastU: u[n - 1], sigma2Next: dyn.sigma2Next };
  if (dyn.meanTargeting && dyn.meanTargeting.applied) {
    // Niveles en unidades originales, como derived.longRunLevel.
    const mt = dyn.meanTargeting;
    const anchored = fmtSig(longRunFromMu(sp, params, state, mt.uBar));
    const histWord = sp.transform === 'log' ? 'del nivel medio histórico' : 'de la media histórica';
    warnings.push(Number.isFinite(mt.muJoint)
      ? `El nivel de largo plazo se ha anclado a la media de los datos: la estimación conjunta lo dejaba en ${fmtSig(longRunFromMu(sp, params, state, mt.muJoint))}, lejos ${histWord} (${anchored}).`
      : `El nivel de largo plazo está anclado a la media de los datos (${anchored}).`);
  }
  const innov = {
    dist: sp.dist,
    nu: sp.dist === 't' ? params.nu : null,
    sample: sp.dist === 'empirical' ? empiricalSample(dyn.z) : null,
  };
  const outSpec = {
    ...sp,
    seasonality: seasonalCfg ? { components: seasonalCfg.components, trend: seasonalCfg.trend, interactHodDow: seasonalCfg.interactHodDow } : null,
    params,
    paramsSource: sp.paramsSource || 'fit',
  };
  return {
    spec: outSpec,
    params,
    stderr: { ...dyn.stderr, seasonal: null },
    nObs: m,
    nParams,
    logLik: dyn.logLik,
    logLikY,
    aic: -2 * logLikY + 2 * nParams,
    bic: -2 * logLikY + nParams * lnM,
    aicX: -2 * dyn.logLik + 2 * nParams,
    bicX: -2 * dyn.logLik + nParams * lnM,
    converged: dyn.converged,
    message: dyn.message,
    warnings,
    onBound: dyn.onBound,
    estimator: dyn.estimator,
    freq,
    nSeries: n,
    fitted: {
      t: t.slice(1),
      u: u.slice(1),
      eps: dyn.eps,
      sigma: dyn.sigma,
      z: dyn.z,
      jumpProb: dyn.jumpProb,
    },
    seasonalFit,
    state,
    innov,
    vol: { absZMean: dyn.absZMean, truncation: dyn.truncation, bounds: dyn.bounds },
    optim: dyn.optim,
    derived: computeDerived(sp, params, freq, state, dyn.sigma),
    residualDiagnostics: residualDiagnostics(dyn.z, sp, params.fixed || []),
  };
}

// ═══════════════════════════════════ manualModel ═══════════════════════════════════

/**
 * Modelo dinámico sin histórico, con los parámetros de `spec.params` (por paso, espacio
 * transformado) y el nivel inicial `spec.start.value` (o `lastValue`). La varianza del
 * primer paso es la de largo plazo del modelo.
 */
export function manualModel(spec, { freq, lastT, lastValue } = {}) {
  const core = manualDynamic(spec, { freq, lastT, lastValue });
  core.params.meanTargeted = false;
  core.params.muJoint = null;
  const nul = { c: null, phi: null, sigma: null, omega: null, alpha: null, beta: null, gamma: null, lambda: null, nu: null,
    jump: core.params.jump ? { lambda: null, mu: null, sigma: null } : null, seasonal: null };
  return {
    spec: core.spec,
    params: core.params,
    stderr: nul,
    nObs: 0,
    nParams: 0,
    logLik: null,
    logLikY: null,
    aic: null,
    bic: null,
    aicX: null,
    bicX: null,
    converged: true,
    message: 'Parámetros indicados a mano (sin histórico).',
    warnings: core.warnings,
    onBound: [],
    estimator: 'manual',
    freq: freq || null,
    nSeries: 0,
    fitted: null,
    seasonalFit: null,
    state: core.state,
    innov: core.innov,
    vol: { absZMean: core.absZMean, truncation: null, bounds: null },
    optim: null,
    derived: computeDerived(core.spec, core.params, freq, core.state, null),
    residualDiagnostics: null,
  };
}

// ═══════════════════════════════════ senda central ═══════════════════════════════════

function gFwd(transform, v, what) {
  if (transform !== 'log') return v;
  if (!(v > 0)) throw fail('PARAMS', `${what} debe ser mayor que 0 porque el modelo trabaja con logaritmos.`);
  return Math.log(v);
}

/**
 * Senda central en instantes arbitrarios; `k0` = nº de paso del primer instante (1 para
 * la simulación; 0 para evaluar en el origen).
 */
function centerAt(fitted, drift, times, k0) {
  const spec = fitted.spec;
  const p = fitted.params;
  const st = fitted.state;
  const mode = (drift && drift.mode) || 'hist';
  const n = times.length;
  const out = new Float64Array(n);
  const sp = p.seasonal || null;
  const jumpDrift = p.jump ? p.jump.lambda * p.jump.mu : 0;
  if (mode === 'curve') {
    const curve = drift.curve || {};
    if (!Array.isArray(curve.points) || curve.points.length === 0) {
      throw fail('PARAMS', 'La senda central está anclada a una curva, pero la curva no tiene puntos. Añade la curva o elige otra senda central.');
    }
    const F = interpPoints(curve.points, times, curve.interp || 'linear');
    const shape = curve.applySeasonalShape && sp ? seasonalShape(sp, times) : null;
    for (let i = 0; i < n; i++) {
      out[i] = gFwd(spec.transform, F[i], 'La curva de anclaje') + (shape ? shape[i] : 0);
    }
    return out;
  }
  if (mode !== 'hist' && mode !== 'zero' && mode !== 'manual') {
    throw fail('SPEC', `Senda central desconocida: «${mode}». Usa 'hist', 'zero', 'manual' o 'curve'.`);
  }
  if (spec.mean === 'rw') {
    let rate = 0;
    if (mode === 'hist') rate = p.c + jumpDrift;
    else if (mode === 'manual') {
      if (!Number.isFinite(drift.annual)) throw fail('PARAMS', 'Falta la deriva anual de la senda central manual.');
      rate = drift.annual / periodsPerYear(fitted.freq);
    }
    for (let i = 0; i < n; i++) out[i] = st.lastU + rate * (k0 + i);
    return out;
  }
  // ar1
  if (mode === 'manual') {
    if (!Number.isFinite(drift.level)) throw fail('PARAMS', 'Falta el nivel de largo plazo de la senda central manual.');
    const base = gFwd(spec.transform, drift.level, 'El nivel de largo plazo');
    // El nivel lo fija el usuario: de la estacionalidad solo se conserva la forma (media 0).
    const shape = sp ? seasonalShape(sp, times) : null;
    for (let i = 0; i < n; i++) out[i] = base + (shape ? shape[i] : 0);
    return out;
  }
  const theta = (p.c + jumpDrift) / (1 - p.phi);
  const s = sp ? evalSeasonal(sp, times) : null;
  for (let i = 0; i < n; i++) out[i] = theta + (s ? s[i] : 0);
  return out;
}

/**
 * Senda central m_k (espacio transformado) en los instantes de la simulación.
 *   'hist'   rw: u_0 + (c + λ_J·μ_J)·k            ar1: s(τ_k) + θ,  θ = (c + λ_J·μ_J)/(1−φ)
 *   'zero'   rw: u_0                               ar1: igual que 'hist'
 *   'manual' rw: u_0 + (annual/ppy)·k              ar1: g(level) + s̃(τ_k)
 *   'curve'  g(F(τ_k)) [+ s̃(τ_k) si applySeasonalShape]
 * (s̃ = forma estacional de media 0; con 'manual' el nivel lo pone el usuario, así que de
 *  la estacionalidad solo se conserva la forma.)
 * @param fitted FittedModel
 * @param {ArrayLike<number>} times instantes τ_1…τ_H (epoch ms)
 * @param {{ origin?: number, drift?: object }} [opts] drift: por defecto fitted.spec.drift
 */
export function centralPath(fitted, times, opts = {}) {
  if (!fitted || !fitted.params || !fitted.state) throw fail('DATA', 'Falta el modelo calibrado.');
  const drift = opts.drift || fitted.spec.drift || { mode: 'hist' };
  return centerAt(fitted, drift, times, 1);
}

/** Desviación inicial d0: rw → 0; ar1 → x_0 − m_0, con m_0 la senda central en el origen. */
function initialDeviation(fitted, drift, origin) {
  if (fitted.spec.mean !== 'ar1') return 0;
  const o = Number.isFinite(origin) ? origin : fitted.state.lastT;
  if (!Number.isFinite(o)) {
    const mode = (drift && drift.mode) || 'hist';
    const needsTime = mode === 'curve' || !!fitted.params.seasonal;
    if (needsTime) throw fail('DATA', 'Falta la fecha de origen de la simulación para situar la senda central.');
  }
  const m0 = centerAt(fitted, drift, [Number.isFinite(o) ? o : 0], 0)[0];
  return fitted.state.lastX - m0;
}

// ═══════════════════════════════════ toRecipeVar ═══════════════════════════════════

const plain = (a) => (a === null || a === undefined ? null : Array.from(a));

/** Copia en JSON puro (TypedArray → Array; NaN/±∞ → null). */
function toPlain(o) {
  if (o === null || o === undefined) return null;
  if (typeof o === 'number') return Number.isFinite(o) ? o : null;
  if (typeof o !== 'object') return o;
  if (ArrayBuffer.isView(o)) return Array.from(o, (v) => (Number.isFinite(v) ? v : null));
  if (Array.isArray(o)) return o.map(toPlain);
  const out = {};
  for (const k of Object.keys(o)) {
    if (typeof o[k] === 'function' || o[k] === undefined) continue;
    out[k] = toPlain(o[k]);
  }
  return out;
}

/**
 * Traduce una variable y su modelo calibrado a la entrada de la receta que interpreta el
 * núcleo (ARCHITECTURE.md §6). Sin corrección de convexidad (la añade recipe.js).
 * @param {{ id, symbol, name, unit, kind, model }} variable
 * @param fitted FittedModel (no hace falta para variables iid o deterministas)
 * @param {ArrayLike<number>} times instantes τ_1…τ_H
 * @param {{ origin?: number }} [opts] origen (ms del último dato o inicio elegido)
 */
export function toRecipeVar(variable, fitted, times, opts = {}) {
  if (!variable) throw fail('DATA', 'Falta la variable.');
  const model = variable.model || (fitted && fitted.spec);
  const label = variable.name || variable.symbol || variable.id || 'sin nombre';
  if (!model) throw fail('SPEC', `La variable «${label}» no tiene modelo.`);
  const base = {
    id: variable.id,
    symbol: variable.symbol,
    name: variable.name ?? variable.symbol,
    unit: variable.unit ?? '',
  };
  const family = model.family || 'dynamic';
  if (family === 'iid') {
    return { ...base, kind: 'iid', spec: toPlain(model), iid: toPlain(validateIid(model.iid)) };
  }
  if (family === 'det') {
    return { ...base, kind: 'det', spec: toPlain(model), values: Array.from(detValues(model.det, times)) };
  }
  if (family !== 'dynamic') throw fail('SPEC', `Familia de modelo desconocida: «${family}» (variable «${label}»).`);
  if (!fitted || !fitted.params || !fitted.state) {
    throw fail('DATA', `La variable «${label}» no está calibrada: calibra su modelo antes de generar trayectorias.`);
  }
  const fs = fitted.spec;
  for (const key of ['transform', 'mean', 'vol', 'dist']) {
    if (model[key] !== undefined && model[key] !== fs[key]) {
      throw fail('STALE', `El modelo de «${label}» ha cambiado desde la última calibración (${key}): vuelve a calibrarlo.`);
    }
  }
  if (!!model.jumps !== !!fs.jumps) {
    throw fail('STALE', `El modelo de «${label}» ha cambiado desde la última calibración (saltos): vuelve a calibrarlo.`);
  }
  const p = fitted.params;
  const drift = model.drift || fs.drift || { mode: 'hist' };
  const center = centerAt(fitted, drift, times, 1);
  for (let i = 0; i < center.length; i++) {
    if (!Number.isFinite(center[i])) throw fail('NOT_FINITE', `La senda central de «${label}» no es finita: revisa la deriva, el nivel o la curva.`);
  }
  const d0 = initialDeviation(fitted, drift, opts.origin);
  const jump = p.jump && p.jump.lambda > 0 ? { lambda: p.jump.lambda, mu: p.jump.mu, sigma: p.jump.sigma } : null;
  return {
    ...base,
    kind: 'dynamic',
    spec: toPlain({ ...model, family: 'dynamic', params: p, paramsSource: model.paramsSource || fs.paramsSource || 'fit' }),
    transform: fs.transform,
    phi: fs.mean === 'ar1' ? p.phi : 1,
    d0,
    vol: {
      type: fs.vol,
      sigma: p.sigma ?? null,
      omega: p.omega ?? null,
      alpha: p.alpha ?? null,
      beta: p.beta ?? null,
      gamma: p.gamma ?? null,
      lambda: p.lambda ?? null,
      absZMean: fitted.vol ? fitted.vol.absZMean ?? null : null,
      sigma2Next: fitted.state.sigma2Next,
    },
    innov: {
      dist: fitted.innov.dist,
      nu: fitted.innov.nu ?? null,
      sample: fitted.innov.sample ? plain(fitted.innov.sample) : null,
    },
    jumps: jump,
    center: Array.from(center),
    // Informativo (el núcleo no lo usa): para comparar con la recalibración en Python.
    fit: {
      logLik: fitted.logLik,
      nObs: fitted.nObs,
      nParams: fitted.nParams,
      converged: fitted.converged,
      estimator: fitted.estimator,
      freq: fitted.freq,
    },
  };
}

// ═══════════════════════════════════ summarizeFit ═══════════════════════════════════

/** FitSummary: el modelo calibrado sin las series (JSON puro, se guarda con el proyecto). */
export function summarizeFit(fitted) {
  if (!fitted) return null;
  const { fitted: _series, seasonalFit: _seasonal, innov, ...rest } = fitted;
  return toPlain({ ...rest, innov: { dist: innov.dist, nu: innov.nu, sample: null } });
}

// ═══════════════════════════════════ candidateSpecs ═══════════════════════════════════

const DRIFT_DEFAULT = () => ({ mode: 'zero', annual: 0, level: null, curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' } });

function specOf(over) {
  const s = {
    family: 'dynamic', transform: 'log', seasonality: null, mean: 'rw', vol: 'const', dist: 'normal', jumps: false,
    drift: DRIFT_DEFAULT(), params: null, paramsSource: 'fit', start: null, ...over,
  };
  if (s.mean === 'ar1') s.drift.mode = 'hist';
  return s;
}

function presetIdOf(s) {
  if (s.jumps) return s.mean === 'ar1' ? 'mrjd' : (s.transform === 'log' ? 'merton' : null);
  if (s.dist === 'empirical') return s.mean === 'rw' ? (s.vol === 'const' ? 'hs' : s.vol === 'garch' ? 'fhs' : null) : null;
  if (s.vol !== 'const') return s.mean === 'rw' ? s.vol : null;
  if (s.dist !== 'normal') return null;
  if (s.mean === 'rw') return s.transform === 'log' ? 'gbm' : 'abm';
  return s.transform === 'log' ? 'schwartz1' : 'ou';
}

/** "a", "a y b", "a, b y c" (con «e» delante de i-/hi-). */
function joinEs(items) {
  if (items.length <= 1) return items.join('');
  const last = items[items.length - 1];
  const conj = /^h?i/i.test(last) ? 'e' : 'y';
  return `${items.slice(0, -1).join(', ')} ${conj} ${last}`;
}

function nameOf(s) {
  const VOL = { ewma: 'EWMA (RiskMetrics)', garch: 'GARCH(1,1)', gjr: 'GJR-GARCH', egarch: 'EGARCH' };
  const log = s.transform === 'log';
  const extras = [];
  let name;
  if (s.mean === 'ar1') {
    const plain = s.vol === 'const' && !s.jumps && s.dist === 'normal';
    if (plain) name = log ? 'Reversión a la media en logaritmos (Schwartz, 1 factor)' : 'Reversión a la media (Ornstein-Uhlenbeck)';
    else name = log ? 'Reversión a la media en logaritmos' : 'Reversión a la media';
    if (s.jumps) extras.push('saltos');
    if (s.vol !== 'const') extras.push(`volatilidad ${VOL[s.vol]}`);
  } else if (s.jumps) {
    name = log ? 'Difusión con saltos (Merton)' : 'Paseo aleatorio con saltos';
  } else if (s.dist === 'empirical' && s.vol === 'const') {
    name = 'Simulación histórica';
  } else if (s.dist === 'empirical' && s.vol === 'garch') {
    name = 'Simulación histórica filtrada (GARCH con residuos empíricos)';
  } else if (s.vol !== 'const') {
    name = VOL[s.vol];
  } else {
    name = log ? 'Browniano geométrico (GBM)' : 'Paseo aleatorio aritmético';
  }
  if (s.dist === 't') extras.push('colas t de Student');
  if (s.dist === 'empirical' && !name.startsWith('Simulación histórica')) extras.push('innovaciones empíricas');
  if (s.seasonality) extras.push('estacionalidad');
  if (!extras.length) return name;
  return name.includes(' con ') ? `${name}, ${joinEs(extras)}` : `${name} con ${joinEs(extras)}`;
}

/**
 * Lista corta de especificaciones que merece la pena comparar para una serie, a partir
 * de los indicadores del diagnóstico (ARCHITECTURE.md §8). Siempre incluye la referencia
 * sencilla (GBM, o el paseo aleatorio aritmético si la serie tiene valores ≤ 0).
 * @param {object} diagnostics Diagnostics
 * @param {{ freq?: string, nature?: { canBeNegative?: boolean|null } }} [meta]
 * @returns {Array<{ presetId: string|null, name: string, spec: object }>} como mucho 8
 */
export function candidateSpecs(diagnostics, meta = {}) {
  const d = diagnostics || {};
  const flags = d.flags || {};
  const canLog = d.canLog !== false && !flags.hasNonPositive && !(meta && meta.nature && meta.nature.canBeNegative === true);
  const transform = canLog ? 'log' : 'none';
  const out = [];
  const seen = new Set();
  const add = (over) => {
    if (out.length >= 8) return;
    const spec = specOf({ transform, ...over });
    const key = JSON.stringify([spec.transform, spec.seasonality, spec.mean, spec.vol, spec.dist, spec.jumps]);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ presetId: presetIdOf(spec), name: nameOf(spec), spec });
  };

  // Estacionalidad: componentes significativos (mismo criterio que el consejero).
  const seas = d.seasonality || {};
  const spanYears = Number.isFinite(d.start) && Number.isFinite(d.end) ? (d.end - d.start) / (365.25 * 86_400_000) : NaN;
  const comps = [];
  for (const k of ['hod', 'dow', 'moy']) {
    const c = seas[k];
    if (!c || !(c.pValue < 0.01) || !(c.strength >= 0.02)) continue;
    if (k === 'moy' && !(spanYears >= 2)) continue;
    comps.push(k);
  }
  const seasonality = flags.seasonal !== false && comps.length
    ? { components: comps, trend: false, interactHodDow: comps.includes('hod') && comps.includes('dow') }
    : null;

  const reverting = flags.stationary === 'yes' || (flags.stationary === 'ambiguous' && !!flags.meanReverting);
  const maybeReverting = reverting || flags.stationary === 'ambiguous' || !!flags.meanReverting || !!seasonality;
  const complex = !flags.shortSample;
  const main = reverting || (seasonality && maybeReverting) ? { mean: 'ar1', seasonality } : { mean: 'rw', seasonality: null };
  const tail = flags.fatTails ? 't' : 'normal';

  add({});                                                        // 1 · referencia: GBM o paseo aleatorio
  if (maybeReverting) add({ mean: 'ar1' });                       // 2 · reversión a la media
  if (seasonality) add({ mean: 'ar1', seasonality });             // 3 · … con estacionalidad
  if (complex && flags.archEffects) {
    add({ ...main, vol: 'garch', dist: tail });                   // 4 · GARCH (colas t si hacen falta)
    if (flags.asymmetry) add({ ...main, vol: 'gjr', dist: tail });
  }
  if (complex && flags.jumps) add({ ...main, jumps: true });      // 5 · saltos
  if (flags.fatTails && !(complex && flags.archEffects)) add({ ...main, dist: 't' });   // 6 · colas t sin GARCH
  if (complex && flags.archEffects) {
    if (flags.asymmetry) add({ ...main, vol: 'egarch', dist: tail });
    if (flags.fatTails) add({ ...main, vol: 'garch', dist: 'normal' });
    add({ ...main, vol: 'ewma', dist: 'normal' });
    add({ ...main, vol: 'garch', dist: 'empirical' });            // histórica filtrada
  }
  return out;
}
