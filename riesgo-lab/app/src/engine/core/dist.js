/**
 * core/dist.js — distribuciones de probabilidad de una variable, su catálogo para la
 * interfaz y su ajuste por máxima verosimilitud. Motor puro: sin DOM, sin estado global,
 * sin azar propio (el azar entra por el `rng` que recibe `sample`).
 *
 * ── Objeto distribución ───────────────────────────────────────────────────────────────
 *   {
 *     name,                 identificador ('normal', 'lognormal', 't', 'stdT', 'uniform', …)
 *     params,               objeto con los parámetros, con las mismas claves que `fromSpec`
 *     discrete,             true en poisson y bernoulli
 *     support: [lo, hi],    extremos del soporte (pueden ser ±Infinity)
 *     pdf(x),               densidad; en las discretas, función de masa P(X = x)
 *     logPdf(x),            logaritmo de lo anterior (−Infinity fuera del soporte)
 *     cdf(x),               P(X ≤ x)
 *     quantile(p),          inversa generalizada: menor x con cdf(x) ≥ p; NaN si p ∉ [0, 1]
 *     mean, variance,       números (NaN si no existen, Infinity si divergen)
 *     sample(rng)           un valor; rng = createRng(…) de core/rng.js
 *   }
 *   pdf, logPdf, cdf y quantile no reservan memoria (se pueden llamar millones de veces).
 *
 * ── Constructores (lanzan Error en castellano si los parámetros no valen) ─────────────
 *   normal(mu = 0, sigma = 1)
 *   lognormal(mu = 0, sigma = 1)            mu, sigma son los del logaritmo: ln X ~ N(mu, sigma²)
 *   studentT(nu, loc = 0, scale = 1)        t de Student con nu > 0 g.l.; name = 't'
 *   stdT(nu)                                t reescalada a varianza 1 (nu > 2): la innovación
 *                                           de GARCH-t; quantile(p) = tInv(p, nu)·√((nu−2)/nu)
 *   uniform(a, b)                           a < b
 *   triangular(a, c, b)                     mínimo a, moda c, máximo b (a ≤ c ≤ b, a < b)
 *   pert(a, m, b, lambda = 4)               beta-PERT: mínimo, más probable, máximo
 *   beta(a, b, lo = 0, hi = 1)              beta(a, b) llevada al intervalo [lo, hi]
 *   gamma(k, theta)                         forma k, escala theta (media k·theta)
 *   weibull(k, lambda)                      forma k, escala lambda
 *   exponential(rate)                       tasa (media 1/rate)
 *   chi2(k)                                 ji-cuadrado con k g.l.
 *   fisherF(d1, d2)                         F de Fisher–Snedecor; name = 'f'
 *   poisson(lambda)                         discreta en {0, 1, 2, …}
 *   bernoulli(p)                            discreta en {0, 1}, P(X = 1) = p
 *   empirical(sample)                       guarda una copia ordenada (Float64Array) en
 *                                           params.sample. quantile(p): interpolación lineal
 *                                           idéntica a numpy.quantile por defecto (tipo 7):
 *                                             h = (n−1)·p; i = ⌊h⌋; g = h − i
 *                                             g < ½ → s[i] + (s[i+1] − s[i])·g
 *                                             g ≥ ½ → s[i+1] − (s[i+1] − s[i])·(1 − g)
 *                                           cdf(x): inversa de esa poligonal (0 en x ≤ mín,
 *                                           1 en x ≥ máx; con empates, el extremo derecho).
 *                                           pdf: pendiente de la cdf (constante a trozos).
 *                                           mean y variance: los de esa ley interpolada.
 *
 * ── Especificaciones serializables ────────────────────────────────────────────────────
 *   fromSpec({ dist, params }) → distribución.  Claves de `params` por `dist`:
 *     normal {mu, sigma} · lognormal {mu, sigma} · t {nu, loc = 0, scale = 1} ·
 *     uniform {a, b} · triangular {a, c, b} · pert {a, m, b, lambda = 4} ·
 *     gamma {k, theta} · beta {a, b, lo = 0, hi = 1} · weibull {k, lambda} ·
 *     exponential {rate} · poisson {lambda} · bernoulli {p} · empirical {sample}
 *     (además: stdT {nu} · chi2 {k} · f {d1, d2}).
 *   Lanza Error (mensaje en castellano) si la distribución no existe o falta un parámetro.
 *
 *   lognormalFromMoments(mean, sd) → lognormal con esa media y desviación típica (de X)
 *   gammaFromMoments(mean, sd)     → gamma con esa media y desviación típica
 *   betaFromMoments(mean, sd, lo = 0, hi = 1) → beta en [lo, hi] con esos momentos
 *
 *   DIST_CATALOG → [{ id, name, description, discrete, support,
 *                     params: [{ key, label, default, min, max, step, minExclusive? }] }]
 *     Metadatos para construir formularios: todas las distribuciones de `fromSpec` salvo
 *     `empirical` (y las auxiliares stdT, chi2, f). `min`/`max` = null si no hay cota.
 *
 * ── Ajuste por máxima verosimilitud ───────────────────────────────────────────────────
 *   FIT_DISTS = ['normal', 'lognormal', 't', 'gamma', 'weibull', 'exponential', 'uniform',
 *                'beta', 'triangular']
 *   fitDist(name, x) → { name, params, logLik, nParams, aic, bic,
 *                        ks: { stat, pValue }, n, ok, reason }
 *     · x: array o Float64Array. params usa las claves de `fromSpec`, así que
 *       fromSpec({ dist: r.name, params: r.params }) reconstruye la distribución ajustada.
 *     · Forma cerrada: normal (sigma con divisor n), lognormal, exponential, uniform (mín, máx).
 *       Ecuación de una incógnita (Newton): gamma, weibull.  Optimización (core/optim):
 *       t (nu ∈ [0.2, 1000], loc, scale), beta (lo, hi = rango de los datos ensanchado un
 *       1 % por cada lado; a y b por verosimilitud), triangular (a < mín, b > máx).
 *     · nParams: normal 2, lognormal 2, t 3, gamma 2, weibull 2, exponential 1, uniform 2,
 *       beta 4, triangular 3.  aic = 2·nParams − 2·logLik;  bic = nParams·ln n − 2·logLik.
 *     · ks: estadístico de Kolmogorov–Smirnov frente a la distribución ajustada y p-valor
 *       asintótico (corrección de Stephens). Es orientativo: no descuenta que los
 *       parámetros se han estimado con los mismos datos.
 *     · Si los datos caen fuera del soporte, hay menos de 3 observaciones, algún valor no
 *       es finito o no hay variación: ok = false, `reason` lo explica en castellano,
 *       params = null, logLik = −Infinity, aic = bic = Infinity.
 *   fitAll(x, names = FIT_DISTS) → resultados de fitDist ordenados por AIC creciente
 *       (los que no se pudieron ajustar, al final).
 *   ksStatistic(x, cdf) → { stat, pValue }   (x no hace falta que venga ordenado)
 *
 * Muestreo: normal, lognormal, uniform, triangular, weibull, exponential, bernoulli y
 * empirical usan un único uniforme o normal de `rng` (inversión); gamma, chi2, beta, pert,
 * t, stdT, f y poisson usan los algoritmos de `rng` (rng.gamma, rng.chi2, rng.poisson).
 */

import {
  normPdf, normCdf, normInv, lgamma, lbeta, digamma, trigamma, gammaP, gammaInv, betaI, betaInv,
  tCdf, tInv, fCdf, fInv, kolmogorovSf, poissonCdf, poissonPmf, logPoisRaw, logBinomRaw,
} from './special.js';
import { minimize, multiStart } from './optim.js';

const LN_SQRT_2PI = 0.9189385332046727;

// ───────────────────────── validación ─────────────────────────

function fmt(v) {
  if (typeof v === 'number') return String(v);
  if (v === undefined) return 'sin definir';
  if (v === null) return 'nulo';
  return typeof v === 'string' ? `«${v}»` : typeof v;
}

function needFinite(dist, key, v) {
  if (typeof v !== 'number' || !(v - v === 0)) {
    throw new Error(`Distribución ${dist}: el parámetro «${key}» debe ser un número finito (recibido: ${fmt(v)}).`);
  }
}

function needPositive(dist, key, v) {
  needFinite(dist, key, v);
  if (!(v > 0)) throw new Error(`Distribución ${dist}: el parámetro «${key}» debe ser mayor que 0 (recibido: ${fmt(v)}).`);
}

// ───────────────────────── constructores ─────────────────────────

/** Normal N(mu, sigma²). */
export function normal(mu = 0, sigma = 1) {
  needFinite('normal', 'mu', mu);
  needPositive('normal', 'sigma', sigma);
  const lnS = Math.log(sigma);
  return {
    name: 'normal',
    params: { mu, sigma },
    discrete: false,
    support: [-Infinity, Infinity],
    mean: mu,
    variance: sigma * sigma,
    pdf: (x) => normPdf((x - mu) / sigma) / sigma,
    logPdf: (x) => { const z = (x - mu) / sigma; return -0.5 * z * z - lnS - LN_SQRT_2PI; },
    cdf: (x) => normCdf((x - mu) / sigma),
    quantile: (p) => mu + sigma * normInv(p),
    sample: (rng) => mu + sigma * rng.normal(),
  };
}

/** Lognormal: ln X ~ N(mu, sigma²). */
export function lognormal(mu = 0, sigma = 1) {
  needFinite('lognormal', 'mu', mu);
  needPositive('lognormal', 'sigma', sigma);
  const lnS = Math.log(sigma);
  const s2 = sigma * sigma;
  return {
    name: 'lognormal',
    params: { mu, sigma },
    discrete: false,
    support: [0, Infinity],
    mean: Math.exp(mu + 0.5 * s2),
    variance: Math.expm1(s2) * Math.exp(2 * mu + s2),
    pdf: (x) => (x > 0 && x < Infinity ? normPdf((Math.log(x) - mu) / sigma) / (x * sigma) : (x !== x ? NaN : 0)),
    logPdf: (x) => {
      if (!(x > 0 && x < Infinity)) return x !== x ? NaN : -Infinity;
      const lx = Math.log(x);
      const z = (lx - mu) / sigma;
      return -0.5 * z * z - lx - lnS - LN_SQRT_2PI;
    },
    cdf: (x) => (x > 0 ? normCdf((Math.log(x) - mu) / sigma) : (x !== x ? NaN : 0)),
    quantile: (p) => Math.exp(mu + sigma * normInv(p)),
    sample: (rng) => Math.exp(mu + sigma * rng.normal()),
  };
}

/** t de Student con nu grados de libertad, posición loc y escala scale. */
export function studentT(nu, loc = 0, scale = 1) {
  needPositive('t de Student', 'nu', nu);
  needFinite('t de Student', 'loc', loc);
  needPositive('t de Student', 'scale', scale);
  const lnC = -lbeta(0.5 * nu, 0.5) - 0.5 * Math.log(nu) - Math.log(scale);
  const h = 0.5 * (nu + 1);
  return {
    name: 't',
    params: { nu, loc, scale },
    discrete: false,
    support: [-Infinity, Infinity],
    mean: nu > 1 ? loc : NaN,
    variance: nu > 2 ? scale * scale * nu / (nu - 2) : (nu > 1 ? Infinity : NaN),
    pdf: (x) => { const z = (x - loc) / scale; return Math.exp(lnC - h * Math.log1p(z * z / nu)); },
    logPdf: (x) => { const z = (x - loc) / scale; return lnC - h * Math.log1p(z * z / nu); },
    cdf: (x) => tCdf((x - loc) / scale, nu),
    quantile: (p) => loc + scale * tInv(p, nu),
    sample: (rng) => loc + scale * rng.normal() / Math.sqrt(rng.chi2(nu) / nu),
  };
}

/** t de Student estandarizada (media 0, varianza 1); exige nu > 2. */
export function stdT(nu) {
  needFinite('t estandarizada', 'nu', nu);
  if (!(nu > 2)) throw new Error(`Distribución t estandarizada: «nu» debe ser mayor que 2 para que la varianza exista (recibido: ${fmt(nu)}).`);
  const s = Math.sqrt((nu - 2) / nu);
  const lnC = -lbeta(0.5 * nu, 0.5) - 0.5 * Math.log(nu) - Math.log(s);
  const h = 0.5 * (nu + 1);
  return {
    name: 'stdT',
    params: { nu },
    discrete: false,
    support: [-Infinity, Infinity],
    mean: 0,
    variance: 1,
    pdf: (x) => { const z = x / s; return Math.exp(lnC - h * Math.log1p(z * z / nu)); },
    logPdf: (x) => { const z = x / s; return lnC - h * Math.log1p(z * z / nu); },
    cdf: (x) => tCdf(x / s, nu),
    quantile: (p) => tInv(p, nu) * s,
    sample: (rng) => s * rng.normal() / Math.sqrt(rng.chi2(nu) / nu),
  };
}

/** Uniforme continua en [a, b]. */
export function uniform(a, b) {
  needFinite('uniforme', 'a', a);
  needFinite('uniforme', 'b', b);
  if (!(a < b)) throw new Error(`Distribución uniforme: el mínimo «a» debe ser menor que el máximo «b» (recibido: a = ${a}, b = ${b}).`);
  const w = b - a;
  const lnW = Math.log(w);
  return {
    name: 'uniform',
    params: { a, b },
    discrete: false,
    support: [a, b],
    mean: 0.5 * (a + b),
    variance: w * w / 12,
    pdf: (x) => (x >= a && x <= b ? 1 / w : (x !== x ? NaN : 0)),
    logPdf: (x) => (x >= a && x <= b ? -lnW : (x !== x ? NaN : -Infinity)),
    cdf: (x) => (x <= a ? 0 : x >= b ? 1 : (x !== x ? NaN : (x - a) / w)),
    quantile: (p) => (p >= 0 && p <= 1 ? a + p * w : NaN),
    sample: (rng) => a + w * rng.next(),
  };
}

/** Triangular con mínimo a, moda c y máximo b. */
export function triangular(a, c, b) {
  needFinite('triangular', 'a', a);
  needFinite('triangular', 'c', c);
  needFinite('triangular', 'b', b);
  if (!(a < b)) throw new Error(`Distribución triangular: el mínimo «a» debe ser menor que el máximo «b» (recibido: a = ${a}, b = ${b}).`);
  if (!(c >= a && c <= b)) throw new Error(`Distribución triangular: la moda «c» debe estar entre el mínimo y el máximo (recibido: a = ${a}, c = ${c}, b = ${b}).`);
  const w = b - a;
  const wl = c - a;
  const wr = b - c;
  const fc = wl / w;
  const pdf = (x) => {
    if (x !== x) return NaN;
    if (x < a || x > b) return 0;
    if (x < c) return 2 * (x - a) / (w * wl);
    if (x > c) return 2 * (b - x) / (w * wr);
    return 2 / w;
  };
  const quantile = (p) => {
    if (!(p >= 0 && p <= 1)) return NaN;
    return p < fc ? a + Math.sqrt(p * w * wl) : b - Math.sqrt((1 - p) * w * wr);
  };
  return {
    name: 'triangular',
    params: { a, c, b },
    discrete: false,
    support: [a, b],
    mean: (a + b + c) / 3,
    variance: (a * a + b * b + c * c - a * b - a * c - b * c) / 18,
    pdf,
    logPdf: (x) => { const v = pdf(x); return v > 0 ? Math.log(v) : (v !== v ? NaN : -Infinity); },
    cdf: (x) => {
      if (x !== x) return NaN;
      if (x <= a) return 0;
      if (x >= b) return 1;
      if (x <= c) return (x - a) * (x - a) / (w * wl);
      return 1 - (b - x) * (b - x) / (w * wr);
    },
    quantile,
    sample: (rng) => quantile(rng.next()),
  };
}

/** Beta(a, b) en el intervalo [lo, hi]. */
export function beta(a, b, lo = 0, hi = 1) {
  needPositive('beta', 'a', a);
  needPositive('beta', 'b', b);
  needFinite('beta', 'lo', lo);
  needFinite('beta', 'hi', hi);
  if (!(lo < hi)) throw new Error(`Distribución beta: el mínimo «lo» debe ser menor que el máximo «hi» (recibido: lo = ${lo}, hi = ${hi}).`);
  const w = hi - lo;
  const lnW = Math.log(w);
  const lnB = lbeta(a, b);
  const big = a >= 1 && b >= 1 && a + b > 2;
  const lnAB1 = big ? Math.log(a + b - 1) : 0;
  // log-densidad de la beta estándar en z ∈ [0, 1] (con 1 − z dado aparte)
  const logPdf01 = (z, zc) => {
    if (z <= 0) return a < 1 ? Infinity : a === 1 ? Math.log(b) : -Infinity;
    if (zc <= 0) return b < 1 ? Infinity : b === 1 ? Math.log(a) : -Infinity;
    // forma de Loader (como dbeta de R) cuando a, b ≥ 1: no cancela con parámetros grandes
    if (big) return lnAB1 + logBinomRaw(a - 1, a + b - 2, z, zc);
    return (a - 1) * Math.log(z) + (b - 1) * Math.log(zc) - lnB;
  };
  const logPdf = (x) => {
    if (x !== x) return NaN;
    if (x < lo || x > hi) return -Infinity;
    return logPdf01((x - lo) / w, (hi - x) / w) - lnW;
  };
  return {
    name: 'beta',
    params: { a, b, lo, hi },
    discrete: false,
    support: [lo, hi],
    mean: lo + w * a / (a + b),
    variance: w * w * a * b / ((a + b) * (a + b) * (a + b + 1)),
    pdf: (x) => Math.exp(logPdf(x)),
    logPdf,
    cdf: (x) => (x <= lo ? 0 : x >= hi ? 1 : (x !== x ? NaN : betaI((x - lo) / w, a, b))),
    quantile: (p) => (p >= 0 && p <= 1 ? lo + w * betaInv(p, a, b) : NaN),
    sample: (rng) => { const g1 = rng.gamma(a); const g2 = rng.gamma(b); return lo + w * (g1 / (g1 + g2)); },
  };
}

/** Beta-PERT: mínimo a, valor más probable m, máximo b; lambda = 4 es la PERT clásica. */
export function pert(a, m, b, lambda = 4) {
  needFinite('PERT', 'a', a);
  needFinite('PERT', 'm', m);
  needFinite('PERT', 'b', b);
  needPositive('PERT', 'lambda', lambda);
  if (!(a < b)) throw new Error(`Distribución PERT: el mínimo «a» debe ser menor que el máximo «b» (recibido: a = ${a}, b = ${b}).`);
  if (!(m >= a && m <= b)) throw new Error(`Distribución PERT: el valor más probable «m» debe estar entre el mínimo y el máximo (recibido: a = ${a}, m = ${m}, b = ${b}).`);
  const al = 1 + lambda * (m - a) / (b - a);
  const be = 1 + lambda * (b - m) / (b - a);
  const d = beta(al, be, a, b);
  return { ...d, name: 'pert', params: { a, m, b, lambda }, mean: (a + lambda * m + b) / (lambda + 2) };
}

/** Gamma con forma k y escala theta. */
export function gamma(k, theta = 1) {
  needPositive('gamma', 'k', k);
  needPositive('gamma', 'theta', theta);
  const lnT = Math.log(theta);
  const logPdf = (x) => {
    if (x !== x) return NaN;
    if (x < 0 || x === Infinity) return -Infinity;
    if (x === 0) return k < 1 ? Infinity : k === 1 ? -lnT : -Infinity;
    const y = x / theta;
    // como dgamma de R: núcleo de Poisson, sin cancelación con k grande
    return k < 1 ? logPoisRaw(k, y) + Math.log(k / x) : logPoisRaw(k - 1, y) - lnT;
  };
  return {
    name: 'gamma',
    params: { k, theta },
    discrete: false,
    support: [0, Infinity],
    mean: k * theta,
    variance: k * theta * theta,
    pdf: (x) => Math.exp(logPdf(x)),
    logPdf,
    cdf: (x) => (x > 0 ? gammaP(k, x / theta) : (x !== x ? NaN : 0)),
    quantile: (p) => theta * gammaInv(p, k),
    sample: (rng) => theta * rng.gamma(k),
  };
}

/** Ji-cuadrado con k grados de libertad. */
export function chi2(k) {
  needPositive('ji-cuadrado', 'k', k);
  const d = gamma(0.5 * k, 2);
  return { ...d, name: 'chi2', params: { k }, sample: (rng) => rng.chi2(k) };
}

/** Weibull con forma k y escala lambda. */
export function weibull(k, lambda = 1) {
  needPositive('Weibull', 'k', k);
  needPositive('Weibull', 'lambda', lambda);
  const lnKL = Math.log(k / lambda);
  const g1 = Math.exp(lgamma(1 + 1 / k));
  const g2 = Math.exp(lgamma(1 + 2 / k));
  const logPdf = (x) => {
    if (x !== x) return NaN;
    if (x < 0 || x === Infinity) return -Infinity;
    if (x === 0) return k < 1 ? Infinity : k === 1 ? lnKL : -Infinity;
    const ly = Math.log(x / lambda);
    return lnKL + (k - 1) * ly - Math.exp(k * ly);
  };
  const quantile = (p) => (p >= 0 && p <= 1 ? lambda * Math.pow(-Math.log1p(-p), 1 / k) : NaN);
  return {
    name: 'weibull',
    params: { k, lambda },
    discrete: false,
    support: [0, Infinity],
    mean: lambda * g1,
    variance: lambda * lambda * (g2 - g1 * g1),
    pdf: (x) => Math.exp(logPdf(x)),
    logPdf,
    cdf: (x) => (x > 0 ? -Math.expm1(-Math.pow(x / lambda, k)) : (x !== x ? NaN : 0)),
    quantile,
    sample: (rng) => quantile(rng.next()),
  };
}

/** Exponencial con tasa rate (media 1/rate). */
export function exponential(rate = 1) {
  needPositive('exponencial', 'rate', rate);
  const lnR = Math.log(rate);
  return {
    name: 'exponential',
    params: { rate },
    discrete: false,
    support: [0, Infinity],
    mean: 1 / rate,
    variance: 1 / (rate * rate),
    pdf: (x) => (x >= 0 ? rate * Math.exp(-rate * x) : (x !== x ? NaN : 0)),
    logPdf: (x) => (x >= 0 ? lnR - rate * x : (x !== x ? NaN : -Infinity)),
    cdf: (x) => (x > 0 ? -Math.expm1(-rate * x) : (x !== x ? NaN : 0)),
    quantile: (p) => (p >= 0 && p <= 1 ? -Math.log1p(-p) / rate : NaN),
    sample: (rng) => rng.exponential() / rate,
  };
}

/** F de Fisher–Snedecor con (d1, d2) grados de libertad. */
export function fisherF(d1, d2) {
  needPositive('F', 'd1', d1);
  needPositive('F', 'd2', d2);
  const logPdf = (x) => {
    if (x !== x) return NaN;
    if (x < 0 || x === Infinity) return -Infinity;
    if (x === 0) return d1 < 2 ? Infinity : d1 === 2 ? 0 : -Infinity;
    // como df de R (núcleo binomial de Loader)
    const f = 1 / (d2 + x * d1);
    const q = d2 * f;
    const p = x * d1 * f;
    if (d1 >= 2) return Math.log(d1 * q / 2) + logBinomRaw((d1 - 2) / 2, (d1 + d2 - 2) / 2, p, q);
    return Math.log(d1 * d1 * q / (2 * p * (d1 + d2))) + logBinomRaw(d1 / 2, (d1 + d2) / 2, p, q);
  };
  return {
    name: 'f',
    params: { d1, d2 },
    discrete: false,
    support: [0, Infinity],
    mean: d2 > 2 ? d2 / (d2 - 2) : Infinity,
    variance: d2 > 4 ? 2 * d2 * d2 * (d1 + d2 - 2) / (d1 * (d2 - 2) * (d2 - 2) * (d2 - 4)) : (d2 > 2 ? Infinity : NaN),
    pdf: (x) => Math.exp(logPdf(x)),
    logPdf,
    cdf: (x) => (x > 0 ? fCdf(x, d1, d2) : (x !== x ? NaN : 0)),
    quantile: (p) => fInv(p, d1, d2),
    sample: (rng) => (rng.chi2(d1) / d1) / (rng.chi2(d2) / d2),
  };
}

/** Poisson de media lambda. pdf(k) es la función de masa P(N = k). */
export function poisson(lambda) {
  needFinite('Poisson', 'lambda', lambda);
  if (!(lambda >= 0)) throw new Error(`Distribución de Poisson: «lambda» no puede ser negativa (recibido: ${fmt(lambda)}).`);
  const sq = Math.sqrt(lambda);
  return {
    name: 'poisson',
    params: { lambda },
    discrete: true,
    support: [0, Infinity],
    mean: lambda,
    variance: lambda,
    pdf: (k) => poissonPmf(k, lambda),
    logPdf: (k) => {
      if (k !== k) return NaN;
      if (k < 0 || k !== Math.floor(k) || k === Infinity) return -Infinity;
      return logPoisRaw(k, lambda);
    },
    cdf: (k) => poissonCdf(k, lambda),
    // menor entero n con cdf(n) ≥ p (la misma regla que usa el núcleo para el número de saltos)
    quantile: (p) => {
      if (!(p >= 0 && p <= 1)) return NaN;
      if (p === 0 || lambda === 0) return 0;
      if (p === 1) return Infinity;
      const z = normInv(p);
      let n = Math.floor(lambda + z * sq + (z * z - 1) / 6 + 0.5);
      if (!(n >= 0)) n = 0;
      while (poissonCdf(n, lambda) < p) n++;
      while (n > 0 && poissonCdf(n - 1, lambda) >= p) n--;
      return n;
    },
    sample: (rng) => rng.poisson(lambda),
  };
}

/** Bernoulli: 1 con probabilidad p, 0 con probabilidad 1 − p. pdf(k) es la función de masa. */
export function bernoulli(p) {
  needFinite('Bernoulli', 'p', p);
  if (!(p >= 0 && p <= 1)) throw new Error(`Distribución de Bernoulli: la probabilidad «p» debe estar entre 0 y 1 (recibido: ${fmt(p)}).`);
  const q = 1 - p;
  const quantile = (u) => (u >= 0 && u <= 1 ? (u <= q ? 0 : 1) : NaN);
  return {
    name: 'bernoulli',
    params: { p },
    discrete: true,
    support: [0, 1],
    mean: p,
    variance: p * q,
    pdf: (k) => (k === 0 ? q : k === 1 ? p : (k !== k ? NaN : 0)),
    logPdf: (k) => (k === 0 ? Math.log(q) : k === 1 ? Math.log(p) : (k !== k ? NaN : -Infinity)),
    cdf: (k) => (k < 0 ? 0 : k < 1 ? q : (k !== k ? NaN : 1)),
    quantile,
    sample: (rng) => quantile(rng.next()),
  };
}

/** Distribución empírica (cuantiles por interpolación lineal, como numpy.quantile). */
export function empirical(sample) {
  if (sample == null || typeof sample.length !== 'number') {
    throw new Error('Distribución empírica: «sample» debe ser un array de números.');
  }
  const n = sample.length;
  if (n === 0) throw new Error('Distribución empírica: la muestra está vacía.');
  const s = Float64Array.from(sample);
  for (let i = 0; i < n; i++) {
    if (!(s[i] - s[i] === 0)) throw new Error(`Distribución empírica: la muestra contiene un valor no finito en la posición ${i}.`);
  }
  s.sort();
  const lo = s[0];
  const hi = s[n - 1];
  const m = n - 1;
  // momentos exactos de la ley interpolada (cada tramo [s_i, s_{i+1}] pesa 1/(n−1))
  let mean = lo;
  let variance = 0;
  if (n > 1) {
    let a1 = 0;
    let a2 = 0;
    for (let i = 0; i < m; i++) {
      const u = s[i] - lo;
      const v = s[i + 1] - lo;
      a1 += 0.5 * (u + v);
      a2 += (u * u + u * v + v * v) / 3;
    }
    a1 /= m;
    a2 /= m;
    mean = lo + a1;
    variance = a2 - a1 * a1;
    if (variance < 0) variance = 0;
  }
  /** Mayor índice i con s[i] ≤ x (se supone lo ≤ x < hi). */
  const locate = (x) => {
    let a = 0;
    let b = m;
    while (b - a > 1) {
      const mid = (a + b) >>> 1;
      if (s[mid] <= x) a = mid; else b = mid;
    }
    return a;
  };
  const quantile = (p) => {
    if (!(p >= 0 && p <= 1)) return NaN;
    if (m === 0) return lo;
    const h = m * p;
    let i = Math.floor(h);
    if (i >= m) return hi;
    const g = h - i;
    const a = s[i];
    const b = s[i + 1];
    const d = b - a;
    return g < 0.5 ? a + d * g : b - d * (1 - g);
  };
  return {
    name: 'empirical',
    params: { sample: s },
    discrete: false,
    support: [lo, hi],
    mean,
    variance,
    pdf: (x) => {
      if (x !== x) return NaN;
      if (x < lo || x > hi || m === 0) return m === 0 && x === lo ? Infinity : 0;
      const i = x >= hi ? m - 1 : locate(x);
      const d = s[i + 1] - s[i];
      return d > 0 ? 1 / (m * d) : Infinity;
    },
    logPdf: (x) => {
      if (x !== x) return NaN;
      if (x < lo || x > hi || m === 0) return m === 0 && x === lo ? Infinity : -Infinity;
      const i = x >= hi ? m - 1 : locate(x);
      const d = s[i + 1] - s[i];
      return d > 0 ? -Math.log(m * d) : Infinity;
    },
    cdf: (x) => {
      if (x !== x) return NaN;
      if (x < lo) return 0;
      if (x >= hi) return 1;
      const i = locate(x);
      const d = s[i + 1] - s[i];
      return (i + (d > 0 ? (x - s[i]) / d : 0)) / m;
    },
    quantile,
    sample: (rng) => quantile(rng.next()),
  };
}

// ───────────────────────── especificaciones ─────────────────────────

// [claves obligatorias, constructor]; las opcionales toman su valor por defecto
const SPEC_BUILDERS = {
  normal: [['mu', 'sigma'], (p) => normal(p.mu, p.sigma)],
  lognormal: [['mu', 'sigma'], (p) => lognormal(p.mu, p.sigma)],
  t: [['nu'], (p) => studentT(p.nu, p.loc ?? 0, p.scale ?? 1)],
  stdT: [['nu'], (p) => stdT(p.nu)],
  uniform: [['a', 'b'], (p) => uniform(p.a, p.b)],
  triangular: [['a', 'c', 'b'], (p) => triangular(p.a, p.c, p.b)],
  pert: [['a', 'm', 'b'], (p) => pert(p.a, p.m, p.b, p.lambda ?? 4)],
  gamma: [['k', 'theta'], (p) => gamma(p.k, p.theta)],
  beta: [['a', 'b'], (p) => beta(p.a, p.b, p.lo ?? 0, p.hi ?? 1)],
  weibull: [['k', 'lambda'], (p) => weibull(p.k, p.lambda)],
  exponential: [['rate'], (p) => exponential(p.rate)],
  chi2: [['k'], (p) => chi2(p.k)],
  f: [['d1', 'd2'], (p) => fisherF(p.d1, p.d2)],
  poisson: [['lambda'], (p) => poisson(p.lambda)],
  bernoulli: [['p'], (p) => bernoulli(p.p)],
  empirical: [['sample'], (p) => empirical(p.sample)],
};

/** Construye una distribución a partir de { dist, params }. Ver cabecera. */
export function fromSpec(spec) {
  if (spec == null || typeof spec !== 'object') {
    throw new Error('Especificación de distribución no válida: se esperaba un objeto { dist, params }.');
  }
  const id = spec.dist;
  const entry = Object.prototype.hasOwnProperty.call(SPEC_BUILDERS, id) ? SPEC_BUILDERS[id] : null;
  if (!entry) {
    throw new Error(`Distribución desconocida: ${fmt(id)}. Las disponibles son: ${Object.keys(SPEC_BUILDERS).join(', ')}.`);
  }
  const params = spec.params;
  if (params == null || typeof params !== 'object') {
    throw new Error(`Distribución ${id}: faltan los parámetros («params» debe ser un objeto).`);
  }
  for (const key of entry[0]) {
    if (params[key] === undefined || params[key] === null) {
      throw new Error(`Distribución ${id}: falta el parámetro «${key}».`);
    }
  }
  return entry[1](params);
}

/** Lognormal con la media y la desviación típica indicadas (de X, no de su logaritmo). */
export function lognormalFromMoments(mean, sd) {
  needPositive('lognormal', 'media', mean);
  needPositive('lognormal', 'desviación típica', sd);
  const s2 = Math.log1p((sd / mean) * (sd / mean));
  return lognormal(Math.log(mean) - 0.5 * s2, Math.sqrt(s2));
}

/** Gamma con la media y la desviación típica indicadas. */
export function gammaFromMoments(mean, sd) {
  needPositive('gamma', 'media', mean);
  needPositive('gamma', 'desviación típica', sd);
  const k = (mean / sd) * (mean / sd);
  return gamma(k, mean / k);
}

/** Beta en [lo, hi] con la media y la desviación típica indicadas. */
export function betaFromMoments(mean, sd, lo = 0, hi = 1) {
  needFinite('beta', 'media', mean);
  needPositive('beta', 'desviación típica', sd);
  needFinite('beta', 'lo', lo);
  needFinite('beta', 'hi', hi);
  if (!(lo < hi)) throw new Error(`Distribución beta: el mínimo «lo» debe ser menor que el máximo «hi» (recibido: lo = ${lo}, hi = ${hi}).`);
  const w = hi - lo;
  const m = (mean - lo) / w;
  const v = (sd / w) * (sd / w);
  if (!(m > 0 && m < 1)) throw new Error(`Distribución beta: la media debe estar estrictamente entre ${lo} y ${hi} (recibido: ${mean}).`);
  const c = m * (1 - m) / v - 1;
  if (!(c > 0)) {
    const maxSd = w * Math.sqrt(m * (1 - m));
    throw new Error(`Distribución beta: con media ${mean} en [${lo}, ${hi}] la desviación típica debe ser menor que ${maxSd} (recibido: ${sd}).`);
  }
  return beta(m * c, (1 - m) * c, lo, hi);
}

// ───────────────────────── catálogo para la interfaz ─────────────────────────

const P = (key, label, def, min, max, step, minExclusive = false) => ({ key, label, default: def, min, max, step, minExclusive });

/** Metadatos de las distribuciones que puede elegir el usuario. Ver cabecera. */
export const DIST_CATALOG = [
  {
    id: 'normal',
    name: 'Normal',
    description: 'Variable simétrica alrededor de su media, suma de muchos efectos pequeños: errores de medida, variaciones de un nivel.',
    discrete: false,
    support: '(−∞, +∞)',
    params: [P('mu', 'Media', 0, null, null, 0.1), P('sigma', 'Desviación típica', 1, 0, null, 0.1, true)],
  },
  {
    id: 'lognormal',
    name: 'Lognormal',
    description: 'Variable positiva y asimétrica a la derecha, producto de muchos factores: precios, costes, tamaños.',
    discrete: false,
    support: '(0, +∞)',
    params: [P('mu', 'Media del logaritmo', 0, null, null, 0.1), P('sigma', 'Desviación típica del logaritmo', 0.25, 0, null, 0.05, true)],
  },
  {
    id: 't',
    name: 't de Student',
    description: 'Como la normal pero con colas más pesadas: admite valores extremos con más frecuencia (rendimientos de mercado).',
    discrete: false,
    support: '(−∞, +∞)',
    params: [
      P('nu', 'Grados de libertad', 5, 0, null, 0.5, true),
      P('loc', 'Posición (centro)', 0, null, null, 0.1),
      P('scale', 'Escala', 1, 0, null, 0.1, true),
    ],
  },
  {
    id: 'uniform',
    name: 'Uniforme',
    description: 'Solo se conoce un mínimo y un máximo, y cualquier valor intermedio es igual de verosímil.',
    discrete: false,
    support: '[a, b]',
    params: [P('a', 'Mínimo', 0, null, null, 0.1), P('b', 'Máximo', 1, null, null, 0.1)],
  },
  {
    id: 'triangular',
    name: 'Triangular',
    description: 'Juicio experto con mínimo, valor más probable y máximo cuando no hay datos.',
    discrete: false,
    support: '[a, b]',
    params: [P('a', 'Mínimo', 0, null, null, 0.1), P('c', 'Valor más probable (moda)', 0.5, null, null, 0.1), P('b', 'Máximo', 1, null, null, 0.1)],
  },
  {
    id: 'pert',
    name: 'PERT',
    description: 'Como la triangular (mínimo, más probable, máximo) pero más suave y con menos peso en los extremos.',
    discrete: false,
    support: '[a, b]',
    params: [
      P('a', 'Mínimo', 0, null, null, 0.1),
      P('m', 'Valor más probable', 0.5, null, null, 0.1),
      P('b', 'Máximo', 1, null, null, 0.1),
      P('lambda', 'Peso del valor más probable', 4, 0, null, 0.5, true),
    ],
  },
  {
    id: 'gamma',
    name: 'Gamma',
    description: 'Variable positiva y asimétrica: tiempos de espera acumulados, importes, caudales.',
    discrete: false,
    support: '(0, +∞)',
    params: [P('k', 'Forma', 2, 0, null, 0.1, true), P('theta', 'Escala', 1, 0, null, 0.1, true)],
  },
  {
    id: 'beta',
    name: 'Beta',
    description: 'Proporción o variable acotada entre un mínimo y un máximo, con forma flexible (factores de carga, disponibilidades).',
    discrete: false,
    support: '[lo, hi]',
    params: [
      P('a', 'Forma α', 2, 0, null, 0.1, true),
      P('b', 'Forma β', 2, 0, null, 0.1, true),
      P('lo', 'Mínimo', 0, null, null, 0.1),
      P('hi', 'Máximo', 1, null, null, 0.1),
    ],
  },
  {
    id: 'weibull',
    name: 'Weibull',
    description: 'Variable positiva habitual en fiabilidad y en velocidad del viento.',
    discrete: false,
    support: '(0, +∞)',
    params: [P('k', 'Forma', 2, 0, null, 0.1, true), P('lambda', 'Escala', 1, 0, null, 0.1, true)],
  },
  {
    id: 'exponential',
    name: 'Exponencial',
    description: 'Tiempo hasta el siguiente suceso cuando los sucesos llegan al azar a ritmo constante.',
    discrete: false,
    support: '[0, +∞)',
    params: [P('rate', 'Tasa (sucesos por unidad de tiempo)', 1, 0, null, 0.1, true)],
  },
  {
    id: 'poisson',
    name: 'Poisson',
    description: 'Número de sucesos independientes en un periodo: averías, saltos, incidencias.',
    discrete: true,
    support: '{0, 1, 2, …}',
    params: [P('lambda', 'Media de sucesos por periodo', 1, 0, null, 0.1)],
  },
  {
    id: 'bernoulli',
    name: 'Bernoulli',
    description: 'Suceso que ocurre (1) o no ocurre (0) con una probabilidad dada: una parada, un evento.',
    discrete: true,
    support: '{0, 1}',
    params: [P('p', 'Probabilidad de que ocurra', 0.5, 0, 1, 0.01)],
  },
];

// ───────────────────────── ajuste por máxima verosimilitud ─────────────────────────

/** Distribuciones que sabe ajustar `fitDist`. */
export const FIT_DISTS = ['normal', 'lognormal', 't', 'gamma', 'weibull', 'exponential', 'uniform', 'beta', 'triangular'];

const N_PARAMS = { normal: 2, lognormal: 2, t: 3, gamma: 2, weibull: 2, exponential: 1, uniform: 2, beta: 4, triangular: 3 };

/**
 * Estadístico de Kolmogorov–Smirnov de una muestra frente a una función de distribución y
 * su p-valor asintótico con la corrección de Stephens: λ = (√n + 0,12 + 0,11/√n)·D.
 */
export function ksStatistic(x, cdf) {
  const n = x.length;
  if (n === 0) return { stat: NaN, pValue: NaN };
  const s = Float64Array.from(x).sort();
  let d = 0;
  for (let i = 0; i < n; i++) {
    const f = cdf(s[i]);
    const up = (i + 1) / n - f;
    const dn = f - i / n;
    if (up > d) d = up;
    if (dn > d) d = dn;
  }
  const rn = Math.sqrt(n);
  return { stat: d, pValue: kolmogorovSf((rn + 0.12 + 0.11 / rn) * d) };
}

function fitFail(name, n, reason) {
  return {
    name, params: null, logLik: -Infinity, nParams: N_PARAMS[name] ?? 0, aic: Infinity, bic: Infinity,
    ks: { stat: NaN, pValue: NaN }, n, ok: false, reason,
  };
}

function fitDone(name, params, x) {
  const n = x.length;
  const d = fromSpec({ dist: name, params });
  let logLik = 0;
  for (let i = 0; i < n; i++) logLik += d.logPdf(x[i]);
  const k = N_PARAMS[name];
  if (!(logLik - logLik === 0)) {
    return fitFail(name, n, 'La verosimilitud no es finita con estos datos (hay valores en el borde del soporte).');
  }
  return {
    name, params, logLik, nParams: k, aic: 2 * k - 2 * logLik, bic: k * Math.log(n) - 2 * logLik,
    ks: ksStatistic(x, d.cdf), n, ok: true, reason: '',
  };
}

/** Mediana de una copia ordenada. */
function medianSorted(s) {
  const n = s.length;
  return n % 2 ? s[(n - 1) >> 1] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
}

function fitT(x, n, mean, sd) {
  const s = Float64Array.from(x).sort();
  const med = medianSorted(s);
  // escala robusta: recorrido intercuartílico / 1,349 (o la desviación típica si es 0)
  const q1 = s[Math.floor(0.25 * (n - 1))];
  const q3 = s[Math.ceil(0.75 * (n - 1))];
  let sc = (q3 - q1) / 1.349;
  if (!(sc > 0)) sc = sd;
  // se trabaja con y = (x − med)/sc para que el problema no dependa de las unidades
  const y = new Float64Array(n);
  let m2 = 0;
  let m4 = 0;
  for (let i = 0; i < n; i++) {
    y[i] = (x[i] - med) / sc;
    const d = (x[i] - mean) / sd;
    m2 += d * d;
    m4 += d * d * d * d;
  }
  const kurt = (m4 / n) / ((m2 / n) * (m2 / n)) - 3;
  let nu0 = kurt > 0.15 ? 4 + 6 / kurt : 30;
  if (nu0 > 60) nu0 = 60;
  const nll = (p) => {
    const nu = p[0];
    const loc = p[1];
    const scale = p[2];
    const c = -lbeta(0.5 * nu, 0.5) - 0.5 * Math.log(nu) - Math.log(scale);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const z = (y[i] - loc) / scale;
      acc += Math.log1p(z * z / nu);
    }
    return -(n * c - 0.5 * (nu + 1) * acc);
  };
  const bounds = [[0.2, 1000], [null, null], [1e-8, null]];
  const sdY = sd / sc;
  const starts = [
    [nu0, (mean - med) / sc, sdY * Math.sqrt(nu0 > 2.2 ? (nu0 - 2) / nu0 : 0.1)],
    [4, 0, 0.9],
    [40, (mean - med) / sc, sdY],
  ];
  const r = multiStart(nll, starts, { bounds, tol: 1e-9 });
  if (!(r.fx < Infinity)) return null;
  return { nu: r.x[0], loc: med + sc * r.x[1], scale: sc * r.x[2] };
}

function fitGammaShape(sStat) {
  // ln k − ψ(k) = s  (s > 0); Newton desde la aproximación de Minka
  let k = (3 - sStat + Math.sqrt((sStat - 3) * (sStat - 3) + 24 * sStat)) / (12 * sStat);
  for (let it = 0; it < 100; it++) {
    const f = Math.log(k) - digamma(k) - sStat;
    const df = 1 / k - trigamma(k);
    let kn = k - f / df;
    if (!(kn > 0)) kn = 0.5 * k;
    if (Math.abs(kn - k) <= 1e-14 * kn) { k = kn; break; }
    k = kn;
  }
  return k;
}

function fitWeibullShape(lx, n, meanLog) {
  // y = ln(x / x_max) ≤ 0;  g(k) = Σ e^{ky} y / Σ e^{ky} − 1/k − media(y) = 0  (g creciente)
  let lmax = -Infinity;
  for (let i = 0; i < n; i++) if (lx[i] > lmax) lmax = lx[i];
  const my = meanLog - lmax;
  let v = 0;
  for (let i = 0; i < n; i++) { const d = lx[i] - meanLog; v += d * d; }
  const sdLog = Math.sqrt(v / n);
  let k = 1.2825498301618641 / sdLog;       // π/√6 / sd(ln x)
  let s0 = 0;
  for (let it = 0; it < 200; it++) {
    s0 = 0;
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < n; i++) {
      const yi = lx[i] - lmax;
      const e = Math.exp(k * yi);
      s0 += e;
      s1 += e * yi;
      s2 += e * yi * yi;
    }
    const r = s1 / s0;
    const g = r - 1 / k - my;
    const dg = s2 / s0 - r * r + 1 / (k * k);
    let kn = k - g / dg;
    if (!(kn > 0)) kn = 0.5 * k;
    if (Math.abs(kn - k) <= 1e-14 * kn) { k = kn; break; }
    k = kn;
  }
  s0 = 0;
  for (let i = 0; i < n; i++) s0 += Math.exp(k * (lx[i] - lmax));
  return { k, lambda: Math.exp(lmax + Math.log(s0 / n) / k) };
}

function fitBetaShapes(x, n, lo, hi) {
  const w = hi - lo;
  let sl = 0;
  let sc = 0;
  let m = 0;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const z = (x[i] - lo) / w;
    sl += Math.log(z);
    sc += Math.log((hi - x[i]) / w);
    m += z;
  }
  m /= n;
  for (let i = 0; i < n; i++) { const d = (x[i] - lo) / w - m; v += d * d; }
  v /= n;
  sl /= n;
  sc /= n;
  let c = m * (1 - m) / v - 1;
  if (!(c > 0)) c = 1;
  const nll = (p) => -((p[0] - 1) * sl + (p[1] - 1) * sc - lbeta(p[0], p[1]));
  const r = minimize(nll, [m * c, (1 - m) * c], { bounds: [[1e-6, 1e7], [1e-6, 1e7]], tol: 1e-10 });
  if (!(r.fx < Infinity)) return null;
  return { a: r.x[0], b: r.x[1] };
}

function fitTriangular(x, n, min, max) {
  const range = max - min;
  const s = Float64Array.from(x).sort();
  // parámetros internos: a = mín − rango·e^{u0}, b = máx + rango·e^{u1}, c = a + (b − a)·v
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) z[i] = (x[i] - min) / range;          // z ∈ [0, 1]
  const nll = (p) => {
    const a = -p[0];
    const b = 1 + p[1];
    const c = a + (b - a) * p[2];
    const w = b - a;
    const wl = c - a;
    const wr = b - c;
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const zi = z[i];
      acc += zi < c ? Math.log((zi - a) / wl) : zi > c ? Math.log((b - zi) / wr) : 0;
    }
    return -(n * Math.log(2 / w) + acc);
  };
  const pad = 1 / Math.sqrt(n);
  const starts = [];
  for (const q of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const cq = (s[Math.round(q * (n - 1))] - min) / range;
    const a0 = -pad;
    const b0 = 1 + pad;
    let v0 = (cq - a0) / (b0 - a0);
    if (v0 < 0.02) v0 = 0.02;
    if (v0 > 0.98) v0 = 0.98;
    starts.push([pad, pad, v0]);
  }
  const bounds = [[1e-9, 1e3], [1e-9, 1e3], [0, 1]];
  const r = multiStart(nll, starts, { bounds, method: 'nm', tol: 1e-9 });
  if (!(r.fx < Infinity)) return null;
  const a = -r.x[0];
  const b = 1 + r.x[1];
  const c = a + (b - a) * r.x[2];
  return { a: min + range * a, c: min + range * c, b: min + range * b };
}

/** Ajusta la distribución `name` a los datos `x` por máxima verosimilitud. Ver cabecera. */
export function fitDist(name, x) {
  if (!FIT_DISTS.includes(name)) {
    throw new Error(`fitDist: no se sabe ajustar la distribución ${fmt(name)}. Las disponibles son: ${FIT_DISTS.join(', ')}.`);
  }
  if (x == null || typeof x.length !== 'number') throw new Error('fitDist: «x» debe ser un array de números.');
  const n = x.length;
  if (n < 3) return fitFail(name, n, 'Hacen falta al menos 3 observaciones para ajustar una distribución.');
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (typeof v !== 'number' || !(v - v === 0)) return fitFail(name, n, `Los datos contienen un valor no numérico o no finito (posición ${i}).`);
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  if (!(max > min)) return fitFail(name, n, 'Todos los valores son iguales: no hay variación que ajustar.');
  const mean = sum / n;
  let ss = 0;
  for (let i = 0; i < n; i++) { const d = x[i] - mean; ss += d * d; }
  const sd = Math.sqrt(ss / n);

  switch (name) {
    case 'normal':
      return fitDone(name, { mu: mean, sigma: sd }, x);

    case 'uniform':
      return fitDone(name, { a: min, b: max }, x);

    case 'exponential':
      if (min < 0) return fitFail(name, n, 'La exponencial solo admite valores no negativos y los datos tienen valores negativos.');
      return fitDone(name, { rate: 1 / mean }, x);

    case 'lognormal':
    case 'gamma':
    case 'weibull': {
      if (!(min > 0)) {
        const label = name === 'lognormal' ? 'lognormal' : name === 'gamma' ? 'gamma' : 'Weibull';
        return fitFail(name, n, `La ${label} solo admite valores estrictamente positivos y los datos tienen valores negativos o nulos.`);
      }
      const lx = new Float64Array(n);
      let sl = 0;
      for (let i = 0; i < n; i++) { lx[i] = Math.log(x[i]); sl += lx[i]; }
      const ml = sl / n;
      if (name === 'lognormal') {
        let v = 0;
        for (let i = 0; i < n; i++) { const d = lx[i] - ml; v += d * d; }
        return fitDone(name, { mu: ml, sigma: Math.sqrt(v / n) }, x);
      }
      if (name === 'gamma') {
        const sStat = Math.log(mean) - ml;
        if (!(sStat > 0)) return fitFail(name, n, 'Los datos casi no varían: la gamma no se puede ajustar.');
        const k = fitGammaShape(sStat);
        return fitDone(name, { k, theta: mean / k }, x);
      }
      const wb = fitWeibullShape(lx, n, ml);
      if (!(wb.k > 0 && wb.k < Infinity && wb.lambda > 0 && wb.lambda < Infinity)) {
        return fitFail(name, n, 'No se pudo resolver la ecuación de verosimilitud de la Weibull con estos datos.');
      }
      return fitDone(name, wb, x);
    }

    case 't': {
      const p = fitT(x, n, mean, sd);
      if (!p) return fitFail(name, n, 'La optimización de la verosimilitud de la t de Student no encontró un punto válido.');
      return fitDone(name, p, x);
    }

    case 'beta': {
      const pad = 0.01 * (max - min);
      const lo = min - pad;
      const hi = max + pad;
      const p = fitBetaShapes(x, n, lo, hi);
      if (!p) return fitFail(name, n, 'La optimización de la verosimilitud de la beta no encontró un punto válido.');
      return fitDone(name, { a: p.a, b: p.b, lo, hi }, x);
    }

    case 'triangular': {
      const p = fitTriangular(x, n, min, max);
      if (!p) return fitFail(name, n, 'La optimización de la verosimilitud de la triangular no encontró un punto válido.');
      return fitDone(name, p, x);
    }

    default:
      return fitFail(name, n, 'Distribución no disponible para el ajuste.');
  }
}

/** Ajusta varias distribuciones y las ordena por AIC creciente. Ver cabecera. */
export function fitAll(x, names = FIT_DISTS) {
  const out = [];
  for (const name of names) out.push(fitDist(name, x));
  // orden estable: AIC creciente; los fallidos (AIC = Infinity) al final, en su orden original
  return out
    .map((r, i) => ({ r, i }))
    .sort((p, q) => (p.r.aic === q.r.aic ? p.i - q.i : (p.r.aic < q.r.aic ? -1 : 1)))
    .map((p) => p.r);
}
