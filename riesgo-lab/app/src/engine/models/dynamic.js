/**
 * models/dynamic.js — la familia dinámica: media × volatilidad × innovaciones (+ saltos).
 *
 * Modelo (u = serie ya transformada y, si procede, sin estacionalidad; n datos)
 * ────────────────────────────────────────────────────────────────────────────
 *     u_t = c + φ·u_{t−1} + ε_t            'rw': φ = 1 fijo · 'ar1': φ estimado, |φ| < 1
 *     ε_t = σ_t·z_t + J_t                  z_t iid, E z = 0, Var z = 1   (t = 2…n → m = n−1 residuos)
 *   vol:  const   σ²_t = σ²
 *         ewma    σ²_t = λ·σ²_{t−1} + (1−λ)·ε²_{t−1}
 *         garch   σ²_t = ω + α·ε²_{t−1} + β·σ²_{t−1}
 *         gjr     σ²_t = ω + (α + γ·1[ε_{t−1}<0])·ε²_{t−1} + β·σ²_{t−1}
 *         egarch  ln σ²_t = ω + β·ln σ²_{t−1} + α·(|z_{t−1}| − E|z|) + γ·z_{t−1}
 *   dist: normal · t (t de Student estandarizada, varianza 1, ν > 2) · empirical (cuasi-máxima
 *         verosimilitud gaussiana; las innovaciones son después los residuos estandarizados).
 *   jumps (solo vol 'const' y dist 'normal'): J_t = Σ de N_t saltos, N_t ~ Poisson(λ_J),
 *         cada salto ~ N(μ_J, σ_J²).  ε_t NO está compensado: E[ε_t] = λ_J·μ_J.
 *
 * Arranque de la varianza (normativo: calibracion.py hace lo mismo)
 * ─────────────────────────────────────────────────────────────────
 *   b = media de los cuadrados de los residuos de un ajuste preliminar (rw: Δu menos su
 *   media; ar1: residuos OLS de u_t sobre 1 y u_{t−1}).  El estado previo a la muestra es
 *   ε²_0 = σ²_0 = b, 1[ε_0<0] = ½ y, en EGARCH, |z_0| − E|z| = 0, z_0 = 0; σ²_1 sale de
 *   aplicar la recursión una vez a ese estado:
 *       ewma σ²_1 = b · garch σ²_1 = ω + (α+β)·b · gjr σ²_1 = ω + (α+γ/2+β)·b ·
 *       egarch ln σ²_1 = ω + β·ln b.
 *   Es el mismo convenio que el `backcast` del paquete `arch`, lo que permite comparar
 *   verosimilitudes una a una.  b se guarda en `params.sigma2Init`.
 *
 * Verosimilitud
 * ─────────────
 *   normal:  ℓ_t = −½·(ln 2π + ln σ²_t + ε²_t/σ²_t)
 *   t:       ℓ_t = lnΓ((ν+1)/2) − lnΓ(ν/2) − ½·ln(π(ν−2)) − ½·ln σ²_t − (ν+1)/2·ln(1 + ε²_t/(σ²_t(ν−2)))
 *   saltos:  ℓ_t = ln Σ_{k=0…K} Pois(k; λ_J)·N(ε_t; k·μ_J, σ² + k·σ_J²)
 *            K = (menor entero con P(N > K) < 1e-12) + 2 (`jumpTruncation`): la masa de
 *            Poisson despreciada es < 1e-12 (con λ_J ≤ 0,5, K ≤ 13).  La simulación usa la
 *            Poisson compuesta exacta.
 *   E|z| de EGARCH: √(2/π) con normal y empirical; 2√(ν−2)·Γ((ν+1)/2)/((ν−1)·√π·Γ(ν/2)) con t.
 *
 * Estimación
 * ──────────
 *   1. rw/ar1 + const + normal|empirical sin parámetros fijos: forma cerrada (OLS; σ² = RSS/m).
 *   2. Resto: máxima verosimilitud conjunta.  Los parámetros se optimizan en un espacio sin
 *      restricciones (log / logística / tanh) que garantiza ω > 0, α, β ≥ 0, α+β ≤ 0,99999,
 *      α+γ/2+β ≤ 0,99999, α+γ ≥ 0, 2,05 ≤ ν ≤ 200, 0,5 ≤ λ ≤ 0,9999, |φ| ≤ 0,99999 (LIMITS).
 *      Varios arranques: se evalúa una rejilla de puntos de partida y se lanza BFGS
 *      (core/optim.js) desde los tres mejores; con saltos o con más de 6.000 datos, los
 *      tres se exploran 30 iteraciones y solo el mejor se lleva hasta el final.  Después,
 *      pulido de Newton en escala natural con gradiente y hessiana numéricos, de modo que
 *      el resultado no depende del camino del optimizador (JS y Python coinciden a ~1e-6
 *      relativo).  Con saltos el gradiente es analítico.
 *   3. Cotas activas: si el óptimo se pega a una cota (α → 0, persistencia → 1, ν → 200,
 *      λ_J → cota…) y fijar el parámetro EN la cota no empeora la verosimilitud, se fija ahí,
 *      se reestima el resto y se avisa (`converged = false`, `onBound`, `message`).
 *   4. Errores estándar: inversa de la hessiana numérica de −ℓ en el óptimo (en escala
 *      natural, pasos de 0,05 errores estándar).  null para los parámetros fijos o en una
 *      cota, o si la hessiana no es definida positiva (entonces `converged = false`).  Con
 *      'empirical' son los de la cuasi-verosimilitud gaussiana (no robustos).
 *   5. Anclaje de la media (`meanTargeting: true`; model.js lo activa por defecto).  Solo
 *      con 'ar1', volatilidad no constante y c sin fijar.  La estimación conjunta pondera
 *      cada residuo por 1/σ²_t; si el modelo no describe bien la serie, el nivel de largo
 *      plazo μ = c/(1−φ) puede quedar lejos de la media de los datos y todas las
 *      trayectorias revertirían a un nivel que el histórico no respalda.  Regla: si
 *      |μ − ū| > 0,10·s_u (ū y s_u = media y desviación típica muestral de u;
 *      LIMITS.meanTargetThreshold) se reestima con la media anclada: φ y los parámetros de
 *      volatilidad e innovaciones por máxima verosimilitud con c = (1−φ)·ū (lo mismo que
 *      estimar sobre u − ū con c = 0), y se devuelve c = (1−φ)·ū.  Es el análogo, para la
 *      media, del "variance targeting".  c no lleva error estándar (pero cuenta en nParams:
 *      la media sigue siendo una cantidad estimada); los errores estándar de los demás se
 *      calculan sobre la verosimilitud restringida.  Queda anotado en
 *      `params.meanTargeted` y `params.muJoint` (el μ de la estimación conjunta).
 *   Saltos — degeneración de las mezclas: la verosimilitud no está acotada si σ → 0 (la
 *   "difusión" se pega a un dato) y los saltos no se identifican si σ_J → 0 o si hay un
 *   salto casi en cada paso.  Se acota σ ≥ σ_mín y σ_J ≥ σ_mín, con
 *   σ_mín = máx(0,1·σ_robusta, 0,001·√b)  (σ_robusta = 1,4826·MAD de los residuos
 *   preliminares), y 1e-6 ≤ λ_J ≤ 0,5 saltos por paso.
 *
 * API pública
 * ───────────
 *   fitDynamic(u, spec, { fixedParams?, withStderr = true, meanTargeting = false }) → DynamicFit
 *       spec: { mean, vol, dist, jumps }.  fixedParams: objeto Params (parcial o completo).
 *       Los parámetros presentes y finitos quedan FIJOS; si están todos, no se optimiza:
 *       solo se filtra (mismo resultado, bit a bit, que el ajuste que los produjo).
 *       `fixedParams.fixed` (string[]) dice cuáles se fijaron ya en el ajuste original
 *       (p. ej. ['lambda'] con λ = 0,94 de RiskMetrics) para que no cuenten como estimados.
 *       DynamicFit = { params, stderr, logLik, nObs, nParams, converged, message, warnings,
 *                      onBound: string[], estimator: 'mco'|'mv'|'cmv'|'filtro',
 *                      eps, sigma, z, jumpProb (Float64Array(m) | null), sigma2Next,
 *                      absZMean, truncation: K|null, bounds: {…},
 *                      optim: { evaluations, iterations, newton, starts, gain },
 *                      meanTargeting: { applied, muJoint, uBar, sdU, threshold } | null }
 *       · params lleva además sigma2Init (b), fixed (los no estimados), meanTargeted y muJoint.
 *       · meanTargeting (opción): aplica la regla del punto 5.  El resultado `meanTargeting`
 *         es null si la regla no es aplicable (no ar1 o volatilidad constante).  Al refiltrar
 *         con `fixedParams.meanTargeted === true` el ajuste sigue anclado (mismos resultados).
 *       · withStderr: false omite la hessiana (stderr a null y sin comprobación del gradiente).
 *       · optim.gain = mejora de ℓ que aún promete un paso de Newton, ½·gᵀ(−H)⁻¹g (≈ 0 en un máximo).
 *       · eps, sigma, z alineados con u[1…]. sigma = desviación condicional de ε_t (con
 *         saltos, la total: √(σ² + λ_J(μ_J² + σ_J²))).  z = ε/σ; con saltos, z = Φ⁻¹(F(ε_t))
 *         con F la función de distribución de la mezcla (residuo generalizado, N(0,1) si el
 *         modelo es correcto).  jumpProb = P(N_t ≥ 1 | ε_t).
 *       · sigma2Next = varianza condicional del paso siguiente al último dato (la recursión
 *         un paso más allá).  Con saltos es σ² (solo la difusión, como espera el núcleo).
 *   logLikDynamic(u, spec, params) → number           log-verosimilitud en unos parámetros
 *   paramNames(spec) → string[]                       'c','phi','sigma','omega','alpha','beta','gamma','lambda','nu','jump.lambda','jump.mu','jump.sigma'
 *   absZMean(dist, nu) → number                       E|z|
 *   jumpTruncation(lambda) → K
 *   unconditionalVariance(spec, params) → number|null varianza incondicional de ε por paso
 *   volPersistence(spec, params) → number|null
 *   validateDynamicSpec(spec)                         lanza Error (castellano) si la combinación no es válida
 *   checkDynamicParams(spec, params)                  lanza Error si los parámetros no son admisibles
 *   LIMITS                                            cotas usadas
 */

import { lgamma, normCdf, normInv } from '../core/special.js';
import { bfgs, nelderMead } from '../core/optim.js';

const LN_2PI = 1.8378770664093456;
const SQRT_2PI = 2.5066282746310002;
const SQRT_2_OVER_PI = 0.7978845608028654;

export const LIMITS = Object.freeze({
  phiMax: 0.99999,
  persistenceMax: 0.99999,
  egarchBetaMax: 0.99999,
  lambdaMin: 0.5,
  lambdaMax: 0.9999,
  nuMin: 2.05,
  nuMax: 200,
  jumpLambdaMin: 1e-6,
  jumpLambdaMax: 0.5,
  jumpTailMass: 1e-12,
  // Anclaje de la media: se aplica si |c/(1−φ) − media(u)| supera esta fracción de la
  // desviación típica muestral de u.
  meanTargetThreshold: 0.1,
});

// Posiciones del vector plano de parámetros.
const C = 0, PHI = 1, SIGMA = 2, OMEGA = 3, ALPHA = 4, BETA = 5, GAMMA = 6, LAMBDA = 7, NU = 8,
  JL = 9, JM = 10, JS = 11, NP = 12;
const NAMES = ['c', 'phi', 'sigma', 'omega', 'alpha', 'beta', 'gamma', 'lambda', 'nu',
  'jump.lambda', 'jump.mu', 'jump.sigma'];
const LABELS = ['c', 'φ', 'σ', 'ω', 'α', 'β', 'γ', 'λ', 'ν', 'λ_J', 'μ_J', 'σ_J'];
const VOL_CODE = { const: 0, ewma: 1, garch: 2, gjr: 3, egarch: 4 };

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const logistic = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)));
const logit = (p) => Math.log(p / (1 - p));
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

// ─────────────────────────────── utilidades públicas ───────────────────────────────

/** Comprueba la combinación media × volatilidad × innovaciones × saltos. */
export function validateDynamicSpec(spec) {
  if (!spec || typeof spec !== 'object') throw fail('SPEC', 'Falta la especificación del modelo.');
  if (spec.mean !== 'rw' && spec.mean !== 'ar1') {
    throw fail('SPEC', `Ecuación de la media desconocida: «${spec.mean}». Usa 'rw' (paseo aleatorio) o 'ar1' (reversión a la media).`);
  }
  if (!(spec.vol in VOL_CODE)) {
    throw fail('SPEC', `Modelo de volatilidad desconocido: «${spec.vol}». Usa 'const', 'ewma', 'garch', 'gjr' o 'egarch'.`);
  }
  if (!['normal', 't', 'empirical'].includes(spec.dist)) {
    throw fail('SPEC', `Distribución de las innovaciones desconocida: «${spec.dist}». Usa 'normal', 't' o 'empirical'.`);
  }
  if (spec.jumps) {
    if (spec.vol !== 'const') {
      throw fail('SPEC', 'Los saltos solo se pueden combinar con volatilidad constante: con GARCH o EWMA los picos ya los recoge la volatilidad cambiante. Elige volatilidad constante o quita los saltos.');
    }
    if (spec.dist !== 'normal') {
      throw fail('SPEC', 'El modelo con saltos se estima con difusión normal (los saltos ya modelizan las colas). Elige innovaciones normales o quita los saltos.');
    }
  }
}

/** Nombres de los parámetros del modelo, en orden. */
export function paramNames(spec) {
  return paramIndices(spec).map((i) => NAMES[i]);
}

function paramIndices(spec) {
  const idx = [C];
  if (spec.mean === 'ar1') idx.push(PHI);
  switch (spec.vol) {
    case 'const': idx.push(SIGMA); break;
    case 'ewma': idx.push(LAMBDA); break;
    case 'garch': idx.push(OMEGA, ALPHA, BETA); break;
    case 'gjr': idx.push(OMEGA, ALPHA, GAMMA, BETA); break;
    case 'egarch': idx.push(OMEGA, ALPHA, GAMMA, BETA); break;
    default: break;
  }
  if (spec.dist === 't') idx.push(NU);
  if (spec.jumps) idx.push(JL, JM, JS);
  return idx;
}

/** E|z| de una t de Student estandarizada (varianza 1) con ν grados de libertad. */
function absZMeanT(nu) {
  return (2 * Math.sqrt(nu - 2) / ((nu - 1) * Math.sqrt(Math.PI))) *
    Math.exp(lgamma((nu + 1) / 2) - lgamma(nu / 2));
}

/** E|z|: √(2/π) para normal y empirical (la constante usada al estimar); exacta para t. */
export function absZMean(dist, nu) {
  return dist === 't' ? absZMeanT(nu) : SQRT_2_OVER_PI;
}

/** Nº máximo de saltos por paso que entra en la verosimilitud: P(N > K; λ) < 1e-12. */
export function jumpTruncation(lambda) {
  if (!(lambda > 0)) return 0;
  let p = Math.exp(-lambda);
  let cdf = p;
  let k = 0;
  while (1 - cdf >= LIMITS.jumpTailMass && k < 400) {
    k++;
    p *= lambda / k;
    cdf += p;
  }
  // 1 − cdf pierde precisión por debajo de ~1e-15: se añaden dos términos de margen.
  return k + 2;
}

/** Persistencia de la volatilidad (null si no aplica). */
export function volPersistence(spec, p) {
  switch (spec.vol) {
    case 'ewma': return 1;
    case 'garch': return p.alpha + p.beta;
    case 'gjr': return p.alpha + 0.5 * p.gamma + p.beta;
    case 'egarch': return p.beta;
    default: return null;
  }
}

/**
 * Varianza incondicional de ε por paso (null si no existe o no aplica).
 * const: σ² (+ λ_J(μ_J² + σ_J²) con saltos) · garch: ω/(1−α−β) · gjr: ω/(1−α−γ/2−β) ·
 * egarch: exp(ω/(1−β)), que es la media GEOMÉTRICA de σ²_t (la aritmética no tiene forma
 * cerrada y con colas t no existe) · ewma: null (no revierte a ningún nivel).
 */
export function unconditionalVariance(spec, p) {
  switch (spec.vol) {
    case 'const': {
      let v = p.sigma * p.sigma;
      if (spec.jumps && p.jump) v += p.jump.lambda * (p.jump.mu * p.jump.mu + p.jump.sigma * p.jump.sigma);
      return v;
    }
    case 'garch': {
      const d = 1 - p.alpha - p.beta;
      return d > 0 ? p.omega / d : null;
    }
    case 'gjr': {
      const d = 1 - p.alpha - 0.5 * p.gamma - p.beta;
      return d > 0 ? p.omega / d : null;
    }
    case 'egarch': return Math.abs(p.beta) < 1 ? Math.exp(p.omega / (1 - p.beta)) : null;
    default: return null;
  }
}

// ─────────────────────────────── Params ⇄ vector plano ───────────────────────────────

function flatFromParams(spec, params, P, known) {
  const j = params.jump || {};
  const vals = [params.c, params.phi, params.sigma, params.omega, params.alpha, params.beta,
    params.gamma, params.lambda, params.nu, j.lambda, j.mu, j.sigma];
  for (const i of paramIndices(spec)) {
    const v = vals[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      P[i] = v;
      known[i] = 1;
    }
  }
}

function paramsFromFlat(spec, P) {
  const used = new Uint8Array(NP);
  for (const i of paramIndices(spec)) used[i] = 1;
  const g = (i) => (used[i] ? P[i] : null);
  return {
    c: P[C],
    phi: spec.mean === 'ar1' ? P[PHI] : 1,
    sigma: g(SIGMA),
    omega: g(OMEGA),
    alpha: g(ALPHA),
    beta: g(BETA),
    gamma: g(GAMMA),
    lambda: g(LAMBDA),
    nu: g(NU),
    jump: spec.jumps ? { lambda: P[JL], mu: P[JM], sigma: P[JS] } : null,
  };
}

/** Comprueba que unos parámetros (manuales o guardados) son admisibles para el modelo. */
export function checkDynamicParams(spec, params) {
  validateDynamicSpec(spec);
  if (!params || typeof params !== 'object') throw fail('PARAMS', 'Faltan los parámetros del modelo.');
  const P = new Float64Array(NP);
  const known = new Uint8Array(NP);
  flatFromParams(spec, params, P, known);
  const missing = paramIndices(spec).filter((i) => !known[i]).map((i) => LABELS[i]);
  if (missing.length) {
    throw fail('PARAMS', `Faltan parámetros del modelo o no son números: ${missing.join(', ')}.`);
  }
  const bad = (msg) => { throw fail('PARAMS', msg); };
  if (spec.mean === 'ar1' && !(Math.abs(P[PHI]) < 1)) bad('φ debe estar entre −1 y 1 (con φ = 1 el modelo es un paseo aleatorio: elige esa opción).');
  if (spec.vol === 'const' && !(P[SIGMA] > 0)) bad('La volatilidad σ debe ser mayor que 0.');
  if (spec.vol === 'ewma' && !(P[LAMBDA] > 0 && P[LAMBDA] < 1)) bad('λ de EWMA debe estar entre 0 y 1 (RiskMetrics usa 0,94).');
  if (spec.vol === 'garch' || spec.vol === 'gjr') {
    if (!(P[OMEGA] > 0)) bad('ω debe ser mayor que 0.');
    if (!(P[ALPHA] >= 0) || !(P[BETA] >= 0)) bad('α y β no pueden ser negativos.');
    if (spec.vol === 'garch' && !(P[ALPHA] + P[BETA] < 1)) bad('α + β debe ser menor que 1 para que la varianza sea estacionaria.');
    if (spec.vol === 'gjr') {
      if (!(P[ALPHA] + P[GAMMA] >= 0)) bad('En GJR, α + γ no puede ser negativo.');
      if (!(P[ALPHA] + 0.5 * P[GAMMA] + P[BETA] < 1)) bad('En GJR, α + γ/2 + β debe ser menor que 1 para que la varianza sea estacionaria.');
    }
  }
  if (spec.vol === 'egarch' && !(Math.abs(P[BETA]) < 1)) bad('En EGARCH, β debe estar entre −1 y 1.');
  if (spec.dist === 't' && !(P[NU] > 2)) bad('Los grados de libertad ν de la t deben ser mayores que 2 (si no, la varianza no existe).');
  if (spec.jumps) {
    if (!(P[JL] >= 0)) bad('La intensidad de saltos λ_J no puede ser negativa.');
    if (!(P[JS] >= 0)) bad('La desviación del tamaño de los saltos σ_J no puede ser negativa.');
  }
  return true;
}

// ─────────────────────────────── ajuste preliminar ───────────────────────────────

/**
 * Ajuste preliminar de la media: rw → Δu menos su media; ar1 → OLS de u_t sobre (1, u_{t−1}).
 * @returns {{ c, phi, resid: Float64Array(m), b }}  b = Σ resid²/m
 */
function prelimFit(u, ar) {
  const n = u.length;
  const m = n - 1;
  const resid = new Float64Array(m);
  let c = 0;
  let phi = 1;
  if (!ar) {
    c = (u[n - 1] - u[0]) / m;
    for (let t = 1; t < n; t++) resid[t - 1] = u[t] - u[t - 1] - c;
  } else {
    let xm = 0;
    let ym = 0;
    for (let t = 1; t < n; t++) { xm += u[t - 1]; ym += u[t]; }
    xm /= m;
    ym /= m;
    let sxx = 0;
    let sxy = 0;
    for (let t = 1; t < n; t++) {
      const dx = u[t - 1] - xm;
      sxx += dx * dx;
      sxy += dx * (u[t] - ym);
    }
    phi = sxx > 0 ? sxy / sxx : 0;
    c = ym - phi * xm;
    for (let t = 1; t < n; t++) resid[t - 1] = u[t] - c - phi * u[t - 1];
  }
  let b = 0;
  for (let i = 0; i < m; i++) b += resid[i] * resid[i];
  b /= m;
  return { c, phi, resid, b };
}

function robustSigma(resid) {
  const s = Float64Array.from(resid).sort();
  const n = s.length;
  const med = n % 2 ? s[(n - 1) / 2] : 0.5 * (s[n / 2 - 1] + s[n / 2]);
  const dev = new Float64Array(n);
  for (let i = 0; i < n; i++) dev[i] = Math.abs(resid[i] - med);
  dev.sort();
  const mad = n % 2 ? dev[(n - 1) / 2] : 0.5 * (dev[n / 2 - 1] + dev[n / 2]);
  return { med, sigma: 1.4826 * mad };
}

// ─────────────────────────────── verosimilitud ───────────────────────────────

/**
 * Log-verosimilitud del modelo M en el vector plano P.  Si `out` no es null rellena
 * out.eps, out.s2 (varianza condicional de la parte difusiva) y out.s2Next.
 * Devuelve −Infinity si los parámetros llevan a una varianza no positiva o no finita.
 */
function logLikCore(M, P, out) {
  if (M.jumps) return jumpLogLik(M, P, out, null);
  const u = M.u;
  const n = M.n;
  const phi = M.ar ? P[PHI] : 1;
  // Con la media anclada (M.tieMu finito), c no es libre: c = (1 − φ)·μ.
  const c = M.tieMu === M.tieMu ? (1 - phi) * M.tieMu : P[C];
  const vc = M.volCode;
  const isT = M.isT;
  let ct = -0.5 * LN_2PI;
  let hT = 0;
  let sT = 0;
  const nu = P[NU];
  if (isT) {
    if (!(nu > 2)) return -Infinity;
    ct = lgamma(0.5 * (nu + 1)) - lgamma(0.5 * nu) - 0.5 * Math.log(Math.PI * (nu - 2));
    hT = 0.5 * (nu + 1);
    sT = 1 / (nu - 2);
  }
  const b = M.b;
  const omega = P[OMEGA];
  const alpha = P[ALPHA];
  const beta = P[BETA];
  const gamma = P[GAMMA];
  const lam = P[LAMBDA];
  let s2 = 0;
  let ls2 = 0;
  let mAbs = SQRT_2_OVER_PI;
  switch (vc) {
    case 0: s2 = P[SIGMA] * P[SIGMA]; break;
    case 1: s2 = b; break;
    case 2: s2 = omega + (alpha + beta) * b; break;
    case 3: s2 = omega + (alpha + 0.5 * gamma + beta) * b; break;
    default:
      if (isT) mAbs = absZMeanT(nu);
      ls2 = omega + beta * M.lnB;
      s2 = Math.exp(ls2);
      break;
  }
  const eps = out ? out.eps : null;
  const s2Out = out ? out.s2 : null;
  let ll = 0;
  let prev = u[0];
  for (let t = 1; t < n; t++) {
    const ut = u[t];
    const e = ut - c - phi * prev;
    prev = ut;
    if (!(s2 > 0) || s2 === Infinity) return -Infinity;
    const e2 = e * e;
    if (isT) ll -= 0.5 * Math.log(s2) + hT * Math.log(1 + (e2 * sT) / s2);
    else ll -= 0.5 * (Math.log(s2) + e2 / s2);
    if (eps) { eps[t - 1] = e; s2Out[t - 1] = s2; }
    switch (vc) {
      case 0: break;
      case 1: s2 = lam * s2 + (1 - lam) * e2; break;
      case 2: s2 = omega + alpha * e2 + beta * s2; break;
      case 3: s2 = omega + (e < 0 ? alpha + gamma : alpha) * e2 + beta * s2; break;
      default: {
        const z = e / Math.sqrt(s2);
        ls2 = omega + beta * ls2 + alpha * (Math.abs(z) - mAbs) + gamma * z;
        s2 = Math.exp(ls2);
        break;
      }
    }
  }
  if (!(s2 > 0) || s2 === Infinity) return -Infinity;
  if (out) out.s2Next = s2;
  ll += (n - 1) * ct;
  return Number.isFinite(ll) ? ll : -Infinity;
}

/**
 * Log-verosimilitud de la difusión con saltos (mezcla de Poisson de normales).
 * grad (opcional, Float64Array(NP)): se rellena con ∂ℓ/∂(c, φ, σ, λ_J, μ_J, σ_J).
 * out (opcional): eps, s2 (= σ²), z (residuo generalizado) y jumpProb.
 */
function jumpLogLik(M, P, out, grad) {
  const u = M.u;
  const n = M.n;
  const c = P[C];
  const phi = M.ar ? P[PHI] : 1;
  const sigma = P[SIGMA];
  const lam = P[JL];
  const mu = P[JM];
  const sj = P[JS];
  if (!(sigma > 0) || !(lam >= 0) || !(sj >= 0)) return -Infinity;
  const K = jumpTruncation(lam);
  const s2 = sigma * sigma;
  const sj2 = sj * sj;
  // Constantes por nº de saltos k: peso de Poisson y normal N(k·μ_J, σ² + k·σ_J²).
  if (M.jw.length < 5 * (K + 1)) M.jw = new Float64Array(5 * (K + 8));
  const jw = M.jw;      // [coef, hinv, vinv, lcoef, pw] por k
  let w = Math.exp(-lam);
  for (let k = 0; k <= K; k++) {
    if (k > 0) w *= lam / k;
    const v = s2 + k * sj2;
    const o = 5 * k;
    jw[o] = w / (SQRT_2PI * Math.sqrt(v));
    jw[o + 1] = -0.5 / v;
    jw[o + 2] = 1 / v;
    jw[o + 3] = w > 0 ? Math.log(jw[o]) : -Infinity;
    jw[o + 4] = w;
  }
  const eps = out ? out.eps : null;
  const wantGrad = !!grad;
  let gC = 0, gPhi = 0, gS = 0, gL = 0, gM = 0, gJ = 0;
  let ll = 0;
  let prev = u[0];
  for (let t = 1; t < n; t++) {
    const ut = u[t];
    const e = ut - c - phi * prev;
    let sum = 0;
    let a1 = 0, a2 = 0, a3 = 0, a4 = 0, a5 = 0;
    let term0 = 0;
    for (let k = 0, o = 0; k <= K; k++, o += 5) {
      const d = e - k * mu;
      const term = jw[o] * Math.exp(jw[o + 1] * d * d);
      sum += term;
      if (k === 0) term0 = term;
      if (wantGrad) {
        const dv = d * jw[o + 2];
        const q = dv * dv - jw[o + 2];
        a1 += term * dv;          // ∂/∂c (y ∂/∂φ con u_{t−1})
        a2 += term * q;           // ∂/∂σ (·σ)
        a3 += term * k * q;       // ∂/∂σ_J (·σ_J)
        a4 += term * k * dv;      // ∂/∂μ_J
        a5 += term * k;           // ∂/∂λ_J (Σ r·k)
      }
    }
    if (sum > 1e-280) {
      ll += Math.log(sum);
    } else {
      // Desbordamiento por abajo (un dato lejísimos de todo): log-suma-exp.
      let mx = -Infinity;
      for (let k = 0, o = 0; k <= K; k++, o += 5) {
        const d = e - k * mu;
        const lt = jw[o + 3] + jw[o + 1] * d * d;
        if (lt > mx) mx = lt;
      }
      if (mx === -Infinity) return -Infinity;
      sum = 0; a1 = 0; a2 = 0; a3 = 0; a4 = 0; a5 = 0;
      for (let k = 0, o = 0; k <= K; k++, o += 5) {
        const d = e - k * mu;
        const r = Math.exp(jw[o + 3] + jw[o + 1] * d * d - mx);
        sum += r;
        if (k === 0) term0 = r;
        if (wantGrad) {
          const dv = d * jw[o + 2];
          const q = dv * dv - jw[o + 2];
          a1 += r * dv; a2 += r * q; a3 += r * k * q; a4 += r * k * dv; a5 += r * k;
        }
      }
      ll += mx + Math.log(sum);
    }
    if (wantGrad) {
      const inv = 1 / sum;
      gC += a1 * inv;
      gPhi += a1 * inv * prev;
      gS += a2 * inv;
      gJ += a3 * inv;
      gM += a4 * inv;
      gL += a5 * inv;
    }
    if (eps) {
      eps[t - 1] = e;
      out.s2[t - 1] = s2;
      out.jumpProb[t - 1] = clamp(1 - term0 / sum, 0, 1);
      // Residuo generalizado z = Φ⁻¹(F(e)), por la cola más corta para no perder precisión.
      let F = 0;
      let S = 0;
      let wsum = 0;
      for (let k = 0, o = 0; k <= K; k++, o += 5) {
        const zk = (e - k * mu) * Math.sqrt(jw[o + 2]);
        F += jw[o + 4] * normCdf(zk);
        S += jw[o + 4] * normCdf(-zk);
        wsum += jw[o + 4];
      }
      F /= wsum;
      S /= wsum;
      let z = F <= 0.5 ? normInv(Math.max(F, 1e-300)) : -normInv(Math.max(S, 1e-300));
      if (!Number.isFinite(z)) z = e >= 0 ? 37.5 : -37.5;
      out.z[t - 1] = z;
    }
    prev = ut;
  }
  if (out) out.s2Next = s2;
  if (wantGrad) {
    grad.fill(0);
    grad[C] = gC;
    grad[PHI] = M.ar ? gPhi : 0;
    grad[SIGMA] = gS * sigma;
    grad[JS] = gJ * sj;
    grad[JM] = gM;
    grad[JL] = lam > 0 ? gL / lam - (n - 1) : 0;
  }
  return Number.isFinite(ll) ? ll : -Infinity;
}

// ─────────────────────────────── restricciones ───────────────────────────────

/** ¿Es admisible el vector P para la estimación? (cotas individuales y conjuntas, igualdad incluida). */
function admissible(M, P) {
  if (M.ar && !(Math.abs(P[PHI]) <= LIMITS.phiMax)) return false;
  switch (M.volCode) {
    case 0: if (!(P[SIGMA] >= M.sigmaMin) || !(P[SIGMA] > 0)) return false; break;
    case 1: if (!(P[LAMBDA] >= LIMITS.lambdaMin && P[LAMBDA] <= LIMITS.lambdaMax)) return false; break;
    case 2:
      if (!(P[OMEGA] > 0 && P[ALPHA] >= 0 && P[BETA] >= 0 &&
        P[ALPHA] + P[BETA] <= LIMITS.persistenceMax * (1 + 1e-12))) return false;
      break;
    case 3:
      if (!(P[OMEGA] > 0 && P[ALPHA] >= 0 && P[BETA] >= 0 && P[ALPHA] + P[GAMMA] >= 0 &&
        P[ALPHA] + 0.5 * P[GAMMA] + P[BETA] <= LIMITS.persistenceMax * (1 + 1e-12))) return false;
      break;
    default: if (!(Math.abs(P[BETA]) <= LIMITS.egarchBetaMax)) return false; break;
  }
  if (M.isT && !(P[NU] >= LIMITS.nuMin && P[NU] <= LIMITS.nuMax)) return false;
  if (M.jumps) {
    if (!(P[JL] >= LIMITS.jumpLambdaMin && P[JL] <= LIMITS.jumpLambdaMax)) return false;
    if (!(P[JS] >= M.sigmaMin)) return false;
  }
  return true;
}

/** Admisibilidad para parámetros dados por el usuario (sin las cotas de estimación). */
function admissibleLoose(M, P) {
  if (M.ar && !(Math.abs(P[PHI]) < 1)) return false;
  switch (M.volCode) {
    case 0: if (!(P[SIGMA] > 0)) return false; break;
    case 1: if (!(P[LAMBDA] > 0 && P[LAMBDA] < 1)) return false; break;
    case 2: if (!(P[OMEGA] > 0 && P[ALPHA] >= 0 && P[BETA] >= 0 && P[ALPHA] + P[BETA] < 1)) return false; break;
    case 3:
      if (!(P[OMEGA] > 0 && P[ALPHA] >= 0 && P[BETA] >= 0 && P[ALPHA] + P[GAMMA] >= 0 &&
        P[ALPHA] + 0.5 * P[GAMMA] + P[BETA] < 1)) return false;
      break;
    default: if (!(Math.abs(P[BETA]) < 1)) return false; break;
  }
  if (M.isT && !(P[NU] > 2)) return false;
  if (M.jumps && !(P[JL] >= 0 && P[JS] >= 0)) return false;
  return true;
}

// ─────────────────── coordenadas de optimización (θ sin restricciones) ───────────────────

/**
 * Coordenadas de los parámetros libres. Cada coordenada es una cantidad acotada q (un
 * parámetro, o una combinación como la persistencia α+β y el reparto α/(α+β)) con:
 *   q(x): θ → q · x(q): inversa · from(P): q a partir de los parámetros naturales ·
 *   apply(q, P, S): escribe en P (S = memoria entre coordenadas) ·
 *   bounds: cotas que pueden quedar activas [{ value, near(q, P), owners, text }].
 * `owners` = parámetros naturales que quedan sin error estándar si la cota está activa.
 */
function makeCoords(M, free) {
  const cs = [];
  const s0 = M.s0;
  const b = M.b;
  const pm = LIMITS.persistenceMax;
  const add = (c) => cs.push({ bounds: [], ...c });
  const unit = (p) => clamp(p, 1e-12, 1 - 1e-12);
  if (free[C]) add({ key: 'c', q: (x) => s0 * x, x: (q) => q / s0, from: (P) => P[C], apply: (q, P) => { P[C] = q; } });
  if (free[PHI]) {
    add({
      key: 'phi',
      q: (x) => LIMITS.phiMax * Math.tanh(x),
      x: (q) => Math.atanh(clamp(q / LIMITS.phiMax, -1 + 1e-12, 1 - 1e-12)),
      from: (P) => P[PHI],
      apply: (q, P) => { P[PHI] = q; },
      bounds: [
        { value: LIMITS.phiMax, near: (q) => q > 0.9995, owners: [PHI], text: 'φ está en el límite superior (≈ 1): la serie se comporta como un paseo aleatorio y no revierte a la media. Elige el modelo sin reversión.' },
        { value: -LIMITS.phiMax, near: (q) => q < -0.9995, owners: [PHI], text: 'φ está en el límite inferior (≈ −1): la serie alterna de signo en cada paso; este modelo no es adecuado.' },
      ],
    });
  }
  if (free[SIGMA]) {
    const lo = M.jumps ? M.sigmaMin : 0;
    add({
      key: 'sigma',
      q: (x) => lo + s0 * Math.exp(x),
      x: (q) => Math.log(Math.max(q - lo, 1e-12 * s0) / s0),
      from: (P) => P[SIGMA],
      apply: (q, P) => { P[SIGMA] = q; },
      bounds: M.jumps ? [{ value: lo, near: (q) => q < 1.5 * lo, owners: [SIGMA], text: 'σ está en su límite inferior: la verosimilitud quiere una difusión casi nula y explicarlo todo con saltos (degeneración de la mezcla). El modelo con saltos no es adecuado para esta serie.' }] : [],
    });
  }
  if (free[LAMBDA]) {
    const lo = LIMITS.lambdaMin;
    const w = LIMITS.lambdaMax - lo;
    add({
      key: 'lambda',
      q: (x) => lo + w * logistic(x),
      x: (q) => logit(unit((q - lo) / w)),
      from: (P) => P[LAMBDA],
      apply: (q, P) => { P[LAMBDA] = q; },
      bounds: [
        { value: LIMITS.lambdaMax, near: (q) => q > LIMITS.lambdaMax - 0.002, owners: [LAMBDA], text: 'λ está en el límite superior (0,9999): la volatilidad apenas cambia; la volatilidad constante sería equivalente.' },
        { value: lo, near: (q) => q < lo + 0.01, owners: [LAMBDA], text: 'λ está en el límite inferior (0,5): la volatilidad estimada solo mira los últimos datos.' },
      ],
    });
  }
  if ((M.volCode === 2 || M.volCode === 3) && free[OMEGA]) {
    add({ key: 'omega', q: (x) => b * Math.exp(x), x: (q) => Math.log(q / b), from: (P) => P[OMEGA], apply: (q, P) => { P[OMEGA] = q; } });
  }
  const persText = 'La persistencia de la volatilidad está en el límite (≈ 1): la varianza no revierte a un nivel de largo plazo (modelo integrado) y la volatilidad de largo plazo no es fiable.';
  if (M.volCode === 2) {
    if (free[ALPHA] && free[BETA]) {
      add({
        key: 'pers',
        q: (x) => pm * logistic(x),
        x: (q) => logit(unit(q / pm)),
        from: (P) => P[ALPHA] + P[BETA],
        apply: (q, P, S) => { S.pers = q; },
        bounds: [{ value: pm, near: (q) => q > pm - 2e-3, owners: [ALPHA, BETA], text: persText }],
      });
      add({
        key: 'share',
        q: (x) => logistic(x),
        x: (q) => logit(unit(q)),
        from: (P) => (P[ALPHA] + P[BETA] > 0 ? P[ALPHA] / (P[ALPHA] + P[BETA]) : 0.5),
        apply: (q, P, S) => { P[ALPHA] = S.pers * q; P[BETA] = S.pers - P[ALPHA]; },
        bounds: [
          { value: 0, near: (q, P) => P[ALPHA] < 0.01, owners: [ALPHA], text: 'α está en el límite (0): no se detecta efecto ARCH; la volatilidad constante sería suficiente.' },
          { value: 1, near: (q, P) => P[BETA] < 0.01, owners: [BETA], text: 'β está en el límite (0): la volatilidad no tiene memoria más allá del último dato.' },
        ],
      });
    } else if (free[ALPHA]) {
      add({ key: 'alpha', q: (x, P) => (pm - P[BETA]) * logistic(x), x: (q, P) => logit(unit(q / (pm - P[BETA]))), from: (P) => P[ALPHA], apply: (q, P) => { P[ALPHA] = q; } });
    } else if (free[BETA]) {
      add({ key: 'beta', q: (x, P) => (pm - P[ALPHA]) * logistic(x), x: (q, P) => logit(unit(q / (pm - P[ALPHA]))), from: (P) => P[BETA], apply: (q, P) => { P[BETA] = q; } });
    }
  }
  if (M.volCode === 3) {
    if (free[ALPHA] && free[BETA] && free[GAMMA]) {
      // π = α + γ/2 + β; β = π·w₁; m = π − β = (α + (α+γ))/2; α = 2m·w₂; γ = 2m·(1 − 2w₂).
      add({
        key: 'pers',
        q: (x) => pm * logistic(x),
        x: (q) => logit(unit(q / pm)),
        from: (P) => P[ALPHA] + 0.5 * P[GAMMA] + P[BETA],
        apply: (q, P, S) => { S.pers = q; },
        bounds: [{ value: pm, near: (q) => q > pm - 2e-3, owners: [ALPHA, GAMMA, BETA], text: persText }],
      });
      add({
        key: 'shareB',
        q: (x) => logistic(x),
        x: (q) => logit(unit(q)),
        from: (P) => { const pi = P[ALPHA] + 0.5 * P[GAMMA] + P[BETA]; return pi > 0 ? P[BETA] / pi : 0.5; },
        apply: (q, P, S) => { P[BETA] = S.pers * q; S.m = S.pers - P[BETA]; },
        bounds: [
          { value: 0, near: (q, P) => P[BETA] < 0.01, owners: [BETA], text: 'β está en el límite (0): la volatilidad no tiene memoria más allá del último dato.' },
          { value: 1, near: (q, P) => P[ALPHA] + 0.5 * P[GAMMA] < 0.005, owners: [ALPHA, GAMMA], text: 'α y γ están en el límite (0): no se detecta efecto ARCH; la volatilidad constante sería suficiente.' },
        ],
      });
      add({
        key: 'shareA',
        q: (x) => logistic(x),
        x: (q) => logit(unit(q)),
        from: (P) => { const m2 = 2 * P[ALPHA] + P[GAMMA]; return m2 > 0 ? P[ALPHA] / m2 : 0.5; },
        apply: (q, P, S) => { P[ALPHA] = 2 * S.m * q; P[GAMMA] = 2 * S.m * (1 - 2 * q); },
        bounds: [
          { value: 0, near: (q, P) => P[ALPHA] < 0.005 && P[GAMMA] > 0, owners: [ALPHA], text: 'α está en el límite (0): solo las caídas mueven la volatilidad.' },
          { value: 1, near: (q, P) => P[ALPHA] + P[GAMMA] < 0.005 && P[GAMMA] < 0, owners: [GAMMA], text: 'α + γ está en el límite (0): las caídas no mueven la volatilidad.' },
        ],
      });
    } else {
      // Con alguno fijo: cotas simples; la restricción conjunta la vigila `admissible`.
      if (free[ALPHA]) add({ key: 'alpha', q: (x) => logistic(x), x: (q) => logit(unit(q)), from: (P) => P[ALPHA], apply: (q, P) => { P[ALPHA] = q; } });
      if (free[GAMMA]) add({ key: 'gamma', q: (x) => -1 + 3 * logistic(x), x: (q) => logit(unit((q + 1) / 3)), from: (P) => P[GAMMA], apply: (q, P) => { P[GAMMA] = q; } });
      if (free[BETA]) add({ key: 'beta', q: (x) => logistic(x), x: (q) => logit(unit(q)), from: (P) => P[BETA], apply: (q, P) => { P[BETA] = q; } });
    }
  }
  if (M.volCode === 4) {
    // β primero: ω se expresa como nivel medio del log de la varianza, ω = (1−β)·(ln b + θ).
    if (free[BETA]) {
      add({
        key: 'beta',
        q: (x) => LIMITS.egarchBetaMax * Math.tanh(x),
        x: (q) => Math.atanh(clamp(q / LIMITS.egarchBetaMax, -1 + 1e-12, 1 - 1e-12)),
        from: (P) => P[BETA],
        apply: (q, P) => { P[BETA] = q; },
        bounds: [
          { value: LIMITS.egarchBetaMax, near: (q) => q > 0.9995, owners: [BETA, OMEGA], text: 'β de EGARCH está en el límite (≈ 1): la volatilidad no revierte a un nivel de largo plazo.' },
          { value: -LIMITS.egarchBetaMax, near: (q) => q < -0.9995, owners: [BETA, OMEGA], text: 'β de EGARCH está en el límite inferior (≈ −1).' },
        ],
      });
    }
    if (free[OMEGA]) {
      add({ key: 'level', q: (x) => M.lnB + x, x: (q) => q - M.lnB, from: (P) => P[OMEGA] / (1 - P[BETA]), apply: (q, P) => { P[OMEGA] = (1 - P[BETA]) * q; } });
    }
    if (free[ALPHA]) add({ key: 'alpha', q: (x) => x, x: (q) => q, from: (P) => P[ALPHA], apply: (q, P) => { P[ALPHA] = q; } });
    if (free[GAMMA]) add({ key: 'gamma', q: (x) => x, x: (q) => q, from: (P) => P[GAMMA], apply: (q, P) => { P[GAMMA] = q; } });
  }
  if (free[NU]) {
    const span = LIMITS.nuMax - LIMITS.nuMin;
    add({
      key: 'nu',
      q: (x) => LIMITS.nuMin + Math.min(Math.exp(x), span),
      x: (q) => Math.log(clamp(q - LIMITS.nuMin, 1e-9, span)),
      from: (P) => P[NU],
      apply: (q, P) => { P[NU] = q; },
      bounds: [
        { value: LIMITS.nuMax, near: (q) => q > 100, owners: [NU], text: 'ν está en el límite superior (200): las colas son indistinguibles de las de la normal; usa innovaciones normales.' },
        { value: LIMITS.nuMin, near: (q) => q < 2.3, owners: [NU], text: 'ν está en el límite inferior (2,05): colas extremadamente pesadas, con la varianza apenas definida. Revisa si hay datos anómalos o usa el modelo con saltos.' },
      ],
    });
  }
  if (free[JL]) {
    const lo = LIMITS.jumpLambdaMin;
    const w = LIMITS.jumpLambdaMax - lo;
    add({
      key: 'jLambda',
      q: (x) => lo + w * logistic(x),
      x: (q) => logit(unit((q - lo) / w)),
      from: (P) => P[JL],
      apply: (q, P) => { P[JL] = q; },
      bounds: [
        { value: lo, near: (q) => q < 1e-4, owners: [JL, JM, JS], text: 'La intensidad de saltos λ_J está en el límite inferior: no se identifican saltos; el modelo equivale al modelo sin saltos.' },
        { value: LIMITS.jumpLambdaMax, near: (q) => q > 0.45, owners: [JL], text: 'La intensidad de saltos λ_J está en el límite superior (0,5 por paso): los «saltos» son tan frecuentes que no se distinguen de la volatilidad ordinaria. Prueba colas t o GARCH.' },
      ],
    });
  }
  if (free[JM]) add({ key: 'jMu', q: (x) => s0 * x, x: (q) => q / s0, from: (P) => P[JM], apply: (q, P) => { P[JM] = q; } });
  if (free[JS]) {
    const lo = M.sigmaMin;
    add({
      key: 'jSigma',
      q: (x) => lo + s0 * Math.exp(x),
      x: (q) => Math.log(Math.max(q - lo, 1e-12 * s0) / s0),
      from: (P) => P[JS],
      apply: (q, P) => { P[JS] = q; },
      bounds: [{ value: lo, near: (q) => q < 1.5 * lo, owners: [JS], text: 'σ_J está en su límite inferior: los saltos tienen un tamaño casi fijo o no se identifican.' }],
    });
  }
  return cs;
}

/**
 * Cambio de variable θ ↔ P para las coordenadas no fijadas en una cota.
 * pins[a] = NaN (libre) o el valor de q fijado.
 */
function buildTransform(coords, pins) {
  const free = [];
  for (let a = 0; a < coords.length; a++) if (Number.isNaN(pins[a])) free.push(a);
  const S = {};
  return {
    dim: free.length,
    toNat(th, P) {
      let o = 0;
      for (let a = 0; a < coords.length; a++) {
        const cd = coords[a];
        const q = Number.isNaN(pins[a]) ? cd.q(th[o++], P) : pins[a];
        cd.apply(q, P, S);
      }
    },
    fromNat(P) {
      const th = new Array(free.length);
      for (let k = 0; k < free.length; k++) {
        const cd = coords[free[k]];
        th[k] = cd.x(cd.from(P), P);
      }
      return th;
    },
  };
}

/** Cotas en las que P está exactamente: [{ owners, text }]. Sirve igual al estimar y al refiltrar. */
function activeBounds(coords, P) {
  const out = [];
  for (const cd of coords) {
    const q = cd.from(P);
    for (const bd of cd.bounds) {
      if (Math.abs(q - bd.value) <= 1e-12 * Math.max(1, Math.abs(bd.value))) out.push(bd);
    }
  }
  return out;
}

// ─────────────────────────────── puntos de arranque ───────────────────────────────

function startCandidates(M, prelim, Pfix, known) {
  const base = new Float64Array(NP);
  base[C] = prelim.c;
  base[PHI] = M.ar ? clamp(prelim.phi, -0.999, 0.999) : 1;
  const b = M.b;
  const s0 = M.s0;
  let vols;
  switch (M.volCode) {
    case 0: vols = [{ [SIGMA]: s0 }]; break;
    case 1: vols = [0.94, 0.97, 0.85, 0.99].map((l) => ({ [LAMBDA]: l })); break;
    case 2:
      vols = [[0.05, 0.90], [0.10, 0.80], [0.03, 0.95], [0.15, 0.60], [0.20, 0.30], [0.08, 0.91]]
        .map(([a, be]) => ({ [OMEGA]: b * (1 - a - be), [ALPHA]: a, [BETA]: be }));
      break;
    case 3:
      vols = [[0.03, 0.06, 0.90], [0.05, 0.10, 0.80], [0.02, 0.02, 0.95], [0.10, 0.0, 0.80], [0.10, 0.20, 0.50], [0.06, -0.04, 0.90]]
        .map(([a, g, be]) => ({ [OMEGA]: b * (1 - a - 0.5 * g - be), [ALPHA]: a, [GAMMA]: g, [BETA]: be }));
      break;
    default:
      vols = [[0.10, 0.0, 0.95], [0.20, -0.05, 0.90], [0.10, -0.10, 0.98], [0.30, 0.0, 0.70], [0.15, 0.05, 0.90], [0.05, 0.0, 0.995]]
        .map(([a, g, be]) => ({ [OMEGA]: (1 - be) * M.lnB, [ALPHA]: a, [GAMMA]: g, [BETA]: be }));
      break;
  }
  const nus = M.isT ? [8, 4.5] : [0];
  const jumps = [];
  if (M.jumps) {
    // Arranque por umbral: los residuos a más de 3 σ robustas se toman como saltos.
    const r = prelim.resid;
    const m = r.length;
    const sr = M.robust.sigma > 0 ? M.robust.sigma : 0.5 * s0;
    const thr = 3 * sr;
    let nJ = 0;
    let sJ = 0;
    let sJ2 = 0;
    let sD2 = 0;
    for (let i = 0; i < m; i++) {
      const d = r[i] - M.robust.med;
      if (Math.abs(d) > thr) { nJ++; sJ += r[i]; sJ2 += r[i] * r[i]; } else sD2 += d * d;
    }
    const lam0 = clamp(nJ / m, 0.002, 0.3);
    const mu0 = nJ > 0 ? sJ / nJ : 0;
    const sdJ = nJ > 1 ? Math.sqrt(Math.max(sJ2 / nJ - mu0 * mu0, 0)) : 0;
    const floor = 1.2 * M.sigmaMin;
    const sig0 = Math.max(Math.sqrt(sD2 / Math.max(m - nJ, 1)), floor);
    jumps.push({ [SIGMA]: sig0, [JL]: lam0, [JM]: mu0, [JS]: Math.max(sdJ, 2 * sr, floor) });
    jumps.push({ [SIGMA]: Math.max(0.7 * s0, floor), [JL]: 0.05, [JM]: 0, [JS]: 3 * s0 });
    jumps.push({ [SIGMA]: Math.max(0.5 * s0, floor), [JL]: 0.2, [JM]: 0, [JS]: 1.5 * s0 });
    jumps.push({ [SIGMA]: Math.max(0.8 * s0, floor), [JL]: 0.01, [JM]: 0, [JS]: 5 * s0 });
  } else jumps.push({});
  const out = [];
  for (const v of vols) {
    for (const nu of nus) {
      for (const j of jumps) {
        const P = Float64Array.from(base);
        for (const key of Object.keys(v)) P[+key] = v[key];
        for (const key of Object.keys(j)) P[+key] = j[key];
        if (M.isT) P[NU] = nu;
        if (M.jumps) P[C] = prelim.c - P[JL] * P[JM];   // c no incluye la media de los saltos
        for (let i = 0; i < NP; i++) if (known[i]) P[i] = Pfix[i];
        out.push(P);
      }
    }
  }
  return out;
}

// ─────────────────────── derivadas numéricas en escala natural ───────────────────────

/** Escala "razonable" de cada parámetro para la primera pasada de la hessiana. */
function crudeScale(M, P, i) {
  const m = M.n - 1;
  switch (i) {
    case C: return M.s0 / Math.sqrt(m);
    case PHI: return Math.sqrt(Math.max(1 - P[PHI] * P[PHI], 1e-4) / m);
    case SIGMA: return P[SIGMA] / Math.sqrt(2 * m);
    case OMEGA: return M.volCode === 4 ? Math.max(Math.abs(P[OMEGA]), 0.05) * 0.2 : P[OMEGA] * 0.3;
    case ALPHA: return Math.max(Math.abs(P[ALPHA]), 0.02) * 0.3;
    case BETA: return Math.max(1 - Math.abs(P[BETA]), 1e-3) * 0.3;
    case GAMMA: return Math.max(Math.abs(P[GAMMA]), 0.02) * 0.3;
    case LAMBDA: return Math.max(1 - P[LAMBDA], 1e-3) * 0.3;
    case NU: return P[NU] * 0.15;
    case JL: return P[JL] * 0.3;
    case JM: return Math.max(Math.abs(P[JM]), P[JS]) * 0.3;
    case JS: return P[JS] * 0.3;
    default: return 1;
  }
}

/**
 * Gradiente y hessiana de ℓ respecto a los parámetros `idx` (escala natural) por
 * diferencias centrales con pasos h0 (se reducen si un paso sale de la región admisible).
 * Con saltos se diferencia el gradiente analítico.
 * @returns {{ g: number[], H: number[][] } | null}
 */
function derivatives(M, P, idx, h0) {
  const k = idx.length;
  const W = Float64Array.from(P);
  const H = Array.from({ length: k }, () => new Array(k).fill(0));
  const g = new Array(k);
  if (M.jumps) {
    const g0 = new Float64Array(NP);
    const gp = new Float64Array(NP);
    const gm = new Float64Array(NP);
    if (!Number.isFinite(jumpLogLik(M, P, null, g0))) return null;
    for (let a = 0; a < k; a++) {
      const i = idx[a];
      let hi = h0[a];
      let ok = false;
      for (let tries = 0; tries < 12; tries++) {
        W[i] = P[i] + hi;
        const okP = admissible(M, W) && Number.isFinite(jumpLogLik(M, W, null, gp));
        W[i] = P[i] - hi;
        const okM = okP && admissible(M, W) && Number.isFinite(jumpLogLik(M, W, null, gm));
        if (okP && okM) { ok = true; break; }
        hi *= 0.25;
      }
      W[i] = P[i];
      if (!ok) return null;
      for (let c = 0; c < k; c++) H[c][a] = (gp[idx[c]] - gm[idx[c]]) / (2 * hi);
      g[a] = g0[i];
    }
    for (let a = 0; a < k; a++) {
      for (let c = a + 1; c < k; c++) {
        const v = 0.5 * (H[a][c] + H[c][a]);
        H[a][c] = v;
        H[c][a] = v;
      }
    }
    return { g, H };
  }
  const f = (Q) => (admissible(M, Q) ? logLikCore(M, Q, null) : -Infinity);
  const f0 = logLikCore(M, P, null);
  if (!Number.isFinite(f0)) return null;
  const h = new Array(k);
  const fp = new Array(k);
  const fm = new Array(k);
  for (let a = 0; a < k; a++) {
    const i = idx[a];
    let hi = h0[a];
    let ok = false;
    for (let tries = 0; tries < 12; tries++) {
      W[i] = P[i] + hi; fp[a] = f(W);
      W[i] = P[i] - hi; fm[a] = f(W);
      if (Number.isFinite(fp[a]) && Number.isFinite(fm[a])) { ok = true; break; }
      hi *= 0.25;
    }
    W[i] = P[i];
    if (!ok) return null;
    h[a] = hi;
  }
  for (let a = 0; a < k; a++) {
    const i = idx[a];
    H[a][a] = ((fp[a] - f0) + (fm[a] - f0)) / (h[a] * h[a]);
    // Gradiente con un paso diez veces más corto (menos error de truncamiento).
    const hg = 0.1 * h[a];
    W[i] = P[i] + hg; const gp = f(W);
    W[i] = P[i] - hg; const gm = f(W);
    W[i] = P[i];
    g[a] = Number.isFinite(gp) && Number.isFinite(gm) ? (gp - gm) / (2 * hg) : (fp[a] - fm[a]) / (2 * h[a]);
  }
  for (let a = 0; a < k; a++) {
    const i = idx[a];
    for (let c = a + 1; c < k; c++) {
      const j = idx[c];
      W[i] = P[i] + h[a]; W[j] = P[j] + h[c]; const fpp = f(W);
      W[j] = P[j] - h[c]; const fpm = f(W);
      W[i] = P[i] - h[a]; const fmm = f(W);
      W[j] = P[j] + h[c]; const fmp = f(W);
      W[i] = P[i]; W[j] = P[j];
      if (!(Number.isFinite(fpp) && Number.isFinite(fpm) && Number.isFinite(fmm) && Number.isFinite(fmp))) return null;
      const v = ((fpp - fpm) - (fmp - fmm)) / (4 * h[a] * h[c]);
      H[a][c] = v;
      H[c][a] = v;
    }
  }
  return { g, H };
}

/** Cholesky de una matriz simétrica pequeña; null si no es definida positiva. */
function cholSmall(A) {
  const k = A.length;
  const L = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let j = 0; j < k; j++) {
    let d = A[j][j];
    for (let m = 0; m < j; m++) d -= L[j][m] * L[j][m];
    if (!(d > 1e-10) || !Number.isFinite(d)) return null;
    L[j][j] = Math.sqrt(d);
    for (let i = j + 1; i < k; i++) {
      let s = A[i][j];
      for (let m = 0; m < j; m++) s -= L[i][m] * L[j][m];
      L[i][j] = s / L[j][j];
    }
  }
  return L;
}

function cholSolveSmall(L, bvec) {
  const k = L.length;
  const x = bvec.slice();
  for (let i = 0; i < k; i++) {
    let s = x[i];
    for (let m = 0; m < i; m++) s -= L[i][m] * x[m];
    x[i] = s / L[i][i];
  }
  for (let i = k - 1; i >= 0; i--) {
    let s = x[i];
    for (let m = i + 1; m < k; m++) s -= L[m][i] * x[m];
    x[i] = s / L[i][i];
  }
  return x;
}

/** Una pasada: derivadas con pasos h0 → factorización equilibrada de −H y errores estándar. */
function infoPass(M, P, idx, h0) {
  const k = idx.length;
  const d = derivatives(M, P, idx, h0);
  if (!d) return { ok: false, g: null };
  // Equilibrado con la diagonal: −H = D·R·D (R con diagonal 1).
  const diag = d.H.map((row, a) => -row[a]);
  if (!diag.every((v) => v > 0 && Number.isFinite(v))) return { ok: false, g: d.g };
  const R = d.H.map((row, a) => row.map((v, c) => -v / Math.sqrt(diag[a] * diag[c])));
  const L = cholSmall(R);
  if (!L) return { ok: false, g: d.g };
  const se = new Array(k);
  for (let a = 0; a < k; a++) {
    const e = new Array(k).fill(0);
    e[a] = 1;
    const col = cholSolveSmall(L, e);
    se[a] = Math.sqrt(col[a] / diag[a]);
  }
  // Paso de Newton (−H)⁻¹·g y mejora prevista ½·gᵀ(−H)⁻¹g.
  const r = d.g.map((v, a) => v / Math.sqrt(diag[a]));
  const y = cholSolveSmall(L, r);
  const step = y.map((v, a) => v / Math.sqrt(diag[a]));
  let gain = 0;
  for (let a = 0; a < k; a++) gain += 0.5 * step[a] * d.g[a];
  return { ok: true, g: d.g, se, step, gain };
}

/**
 * Información observada en P para los parámetros idx. Sin `seHint`: dos pasadas (la
 * primera con pasos toscos para conocer la escala, la segunda con pasos de 0,05 errores
 * estándar). Con `seHint`: una pasada con pasos 0,05·seHint.
 */
function observedInfo(M, P, idx, seHint) {
  if (idx.length === 0) return { ok: true, g: [], se: [], step: [], gain: 0 };
  if (seHint) return infoPass(M, P, idx, seHint.map((s) => 0.05 * s));
  const first = infoPass(M, P, idx, idx.map((i) => 0.05 * crudeScale(M, P, i)));
  if (!first.ok) return first;
  const second = infoPass(M, P, idx, first.se.map((s) => 0.05 * s));
  return second.ok ? second : first;
}

// ─────────────────────────────── optimización ───────────────────────────────

/** BFGS en θ desde P0 con las coordenadas y fijaciones dadas. */
function optimiseFrom(M, coords, pins, P0, stats, maxIter) {
  const T = buildTransform(coords, pins);
  const P = Float64Array.from(P0);
  const W = Float64Array.from(P0);
  T.toNat(T.fromNat(P), P);
  if (T.dim === 0) return { P, ll: admissible(M, P) ? logLikCore(M, P, null) : -Infinity };
  const th0 = T.fromNat(P);
  let res;
  if (M.jumps) {
    // Gradiente analítico (en escala natural) llevado a θ con el jacobiano del cambio de
    // variable por diferencias. ℓ y gradiente se calculan en la misma pasada y se guardan.
    const gNat = new Float64Array(NP);
    const Wp = new Float64Array(NP);
    const Wm = new Float64Array(NP);
    const cacheTh = new Array(T.dim).fill(NaN);
    const cacheG = new Array(T.dim).fill(0);
    const evalBoth = (th) => {
      T.toNat(th, W);
      if (!admissible(M, W)) return Infinity;
      const ll = jumpLogLik(M, W, null, gNat);
      if (!Number.isFinite(ll)) return Infinity;
      const thw = Array.from(th);
      for (let a = 0; a < T.dim; a++) {
        const hh = 1e-6 * Math.max(1, Math.abs(thw[a]));
        Wp.set(W);
        Wm.set(W);
        thw[a] += hh; T.toNat(thw, Wp);
        thw[a] -= 2 * hh; T.toNat(thw, Wm);
        thw[a] += hh;
        let s = 0;
        for (let i = 0; i < NP; i++) if (Wp[i] !== Wm[i]) s += gNat[i] * (Wp[i] - Wm[i]) / (2 * hh);
        cacheG[a] = -s;
        cacheTh[a] = th[a];
      }
      return -ll;
    };
    const obj = (th) => evalBoth(th);
    const grad = (th) => {
      let same = true;
      for (let a = 0; a < T.dim; a++) if (cacheTh[a] !== th[a]) { same = false; break; }
      if (!same) evalBoth(th);
      return cacheG.slice();
    };
    res = bfgs(obj, th0, { gradTol: 1e-9, grad, maxIter: maxIter || 400 });
  } else {
    const obj = (th) => {
      T.toNat(th, W);
      if (!admissible(M, W)) return Infinity;
      return -logLikCore(M, W, null);
    };
    res = bfgs(obj, th0, { gradTol: 1e-8, maxIter: maxIter || 300 });
  }
  stats.evaluations += res.evaluations;
  stats.iterations += res.iterations;
  const ll0 = admissible(M, P) ? logLikCore(M, P, null) : -Infinity;
  if (!(res.fx < Infinity) || !(-res.fx >= ll0)) return { P, ll: ll0 };
  T.toNat(res.x, P);
  return { P, ll: -res.fx };
}

/** Pulido de Newton en escala natural sobre los parámetros idx (libres e interiores). */
function newtonPolish(M, P, idx, stats) {
  let ll = logLikCore(M, P, null);
  let info = observedInfo(M, P, idx, null);
  for (let it = 0; it < 8; it++) {
    if (!info.ok) return { ll, ok: false };
    stats.newton++;
    if (!(info.gain > 1e-11)) return { ll, ok: true };
    const Q = Float64Array.from(P);
    let t = 1;
    let accepted = false;
    for (let tries = 0; tries < 8; tries++) {
      for (let a = 0; a < idx.length; a++) Q[idx[a]] = P[idx[a]] + t * info.step[a];
      const l2 = admissible(M, Q) ? logLikCore(M, Q, null) : -Infinity;
      if (l2 > ll) { P.set(Q); ll = l2; accepted = true; break; }
      t *= 0.5;
    }
    if (!accepted) return { ll, ok: true };
    info = observedInfo(M, P, idx, info.se);
  }
  return { ll, ok: info.ok };
}

/**
 * Estimación por máxima verosimilitud de los parámetros `free` (modifica P):
 * 1) rejilla de arranques → 2) BFGS desde los mejores → 3) cotas activas → 4) Newton.
 * `extraStart` (opcional) se añade a la rejilla de puntos de partida.
 */
function estimate(M, prelim, P, known, free, idxAll, stats, extraStart) {
  const coords = makeCoords(M, free);
  const starts = startCandidates(M, prelim, P, known);
  if (extraStart) starts.unshift(extraStart);
  const cands = starts
    .map((Q) => ({ Q, ll: admissible(M, Q) ? logLikCore(M, Q, null) : -Infinity }))
    .filter((s) => Number.isFinite(s.ll))
    .sort((a, bb) => bb.ll - a.ll);
  if (cands.length === 0) {
    throw fail('NO_START', 'No se ha encontrado ningún punto de partida válido para estimar este modelo con estos datos (revisa los valores fijados o prueba un modelo más sencillo).');
  }
  let pins = coords.map(() => NaN);
  const nStarts = Math.min(cands.length, 3);
  // Con saltos o con series largas (> 6.000 datos) cada evaluación es cara: los
  // arranques se exploran 30 iteraciones y solo el mejor se lleva hasta el final.
  const explore = M.jumps || M.n > 6000 ? 30 : 0;
  let best = null;
  for (let s = 0; s < nStarts; s++) {
    const r = optimiseFrom(M, coords, pins, cands[s].Q, stats, explore);
    stats.starts++;
    if (Number.isFinite(r.ll) && (!best || r.ll > best.ll)) best = r;
  }
  if (!best) throw fail('NO_CONVERGENCE', 'La estimación no ha podido arrancar con estos datos. Prueba un modelo más sencillo.');
  if (explore) {
    const r = optimiseFrom(M, coords, pins, best.P, stats, 0);
    if (Number.isFinite(r.ll) && r.ll >= best.ll) best = r;
  }
  P.set(best.P);
  let ll = best.ll;
  // Cotas activas: si fijar la coordenada EN la cota no empeora ℓ, se fija y se reestima el resto.
  for (let round = 0; round < 6; round++) {
    let changed = false;
    for (let a = 0; a < coords.length && !changed; a++) {
      if (!Number.isNaN(pins[a])) continue;
      const q = coords[a].from(P);
      for (const bd of coords[a].bounds) {
        if (!bd.near(q, P)) continue;
        const pins2 = pins.slice();
        pins2[a] = bd.value;
        const T2 = buildTransform(coords, pins2);
        const Q = Float64Array.from(P);
        T2.toNat(T2.fromNat(P), Q);
        if (!admissible(M, Q)) continue;
        const llB = logLikCore(M, Q, null);
        if (!(llB >= ll - 1e-7)) continue;
        pins = pins2;
        P.set(Q);
        ll = llB;
        const r = optimiseFrom(M, coords, pins, P, stats);
        if (Number.isFinite(r.ll) && r.ll >= ll) { P.set(r.P); ll = r.ll; }
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  // Pulido de Newton sobre los parámetros que no están en una cota.
  const owned = new Uint8Array(NP);
  for (const bd of activeBounds(coords, P)) for (const i of bd.owners) owned[i] = 1;
  const idxFree = idxAll.filter((i) => free[i] && !owned[i]);
  let pol = newtonPolish(M, P, idxFree, stats);
  if (!pol.ok && idxFree.length > 0) {
    // Hessiana no definida: Nelder–Mead (sin derivadas), BFGS y Newton otra vez.
    const T = buildTransform(coords, pins);
    const W = Float64Array.from(P);
    const obj = (th) => { T.toNat(th, W); return admissible(M, W) ? -logLikCore(M, W, null) : Infinity; };
    const nm = nelderMead(obj, T.fromNat(P), { tolX: 1e-9, tolF: 1e-12, maxIter: 300 * Math.max(T.dim, 1) });
    stats.evaluations += nm.evaluations;
    if (nm.fx < -pol.ll) T.toNat(nm.x, P);
    const r = optimiseFrom(M, coords, pins, P, stats);
    if (Number.isFinite(r.ll)) P.set(r.P);
    newtonPolish(M, P, idxFree, stats);
  }
}

/** Media y desviación típica muestral (n − 1) de una serie. */
function meanSd(u) {
  const n = u.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += u[i];
  mean /= n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (u[i] - mean) * (u[i] - mean);
  return { mean, sd: Math.sqrt(ss / (n - 1)) };
}

// ─────────────────────────────── API principal ───────────────────────────────

function buildModel(u, spec, sigma2Init) {
  const n = u.length;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(u[i])) throw fail('NOT_FINITE', 'La serie contiene valores no numéricos (vacíos, NaN o infinitos): límpiala antes de estimar.');
  }
  const ar = spec.mean === 'ar1';
  if (n < 3) throw fail('TOO_FEW_OBS', `La serie tiene ${n} datos: hacen falta al menos 3 para calcular residuos.`);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) { if (u[i] < lo) lo = u[i]; if (u[i] > hi) hi = u[i]; }
  if (!(hi > lo)) {
    throw fail('CONSTANT', 'La serie es constante: no hay variabilidad que modelizar. Defínela como variable determinista.');
  }
  const prelim = prelimFit(u, ar);
  const range2 = (hi - lo) * (hi - lo);
  if (!(prelim.b > 1e-22 * range2)) {
    throw fail('CONSTANT', 'La serie no tiene variabilidad aleatoria (sus cambios son constantes o siguen una regla exacta): no se puede estimar un modelo estocástico. Defínela como variable determinista.');
  }
  const b = Number.isFinite(sigma2Init) && sigma2Init > 0 ? sigma2Init : prelim.b;
  const M = {
    u, n, ar,
    volCode: VOL_CODE[spec.vol],
    isT: spec.dist === 't',
    jumps: !!spec.jumps,
    b,
    lnB: Math.log(b),
    s0: Math.sqrt(b),
    sigmaMin: 0,
    robust: null,
    jw: new Float64Array(0),
    tieMu: NaN,            // media de largo plazo anclada (NaN = c libre)
  };
  if (M.jumps) {
    M.robust = robustSigma(prelim.resid);
    M.sigmaMin = Math.max(0.1 * M.robust.sigma, 1e-3 * Math.sqrt(prelim.b));
  }
  return { M, prelim };
}

/** Log-verosimilitud del modelo en unos parámetros dados (objeto Params). */
export function logLikDynamic(u, spec, params) {
  validateDynamicSpec(spec);
  const { M } = buildModel(u, spec, params.sigma2Init);
  const P = new Float64Array(NP);
  P[PHI] = 1;
  const known = new Uint8Array(NP);
  flatFromParams(spec, params, P, known);
  for (const i of paramIndices(spec)) {
    if (!known[i]) throw fail('PARAMS', `Falta el parámetro ${LABELS[i]} para evaluar la verosimilitud.`);
  }
  return logLikCore(M, P, null);
}

/**
 * Estima (o solo filtra) el modelo dinámico sobre u. Ver cabecera.
 * @param {Float64Array} u
 * @param {{ mean, vol, dist, jumps }} spec
 * @param {{ fixedParams?: object }} [opts]
 */
export function fitDynamic(u, spec, opts = {}) {
  validateDynamicSpec(spec);
  const fixedParams = opts.fixedParams || null;
  const { M, prelim } = buildModel(u, spec, fixedParams ? fixedParams.sigma2Init : undefined);
  const m = M.n - 1;
  const idxAll = paramIndices(spec);
  const P = new Float64Array(NP);
  P[PHI] = 1;
  const known = new Uint8Array(NP);
  if (fixedParams) flatFromParams(spec, fixedParams, P, known);
  const allGiven = idxAll.every((i) => known[i]);
  // Parámetros que NO se estiman (no cuentan en nParams ni tienen error estándar).
  const declaredFixed = new Set(fixedParams && Array.isArray(fixedParams.fixed) ? fixedParams.fixed : []);
  const notEstimated = new Uint8Array(NP);
  for (const i of idxAll) {
    if (allGiven ? declaredFixed.has(NAMES[i]) : known[i]) notEstimated[i] = 1;
  }
  const free = new Uint8Array(NP);
  for (const i of idxAll) if (!notEstimated[i]) free[i] = 1;
  const nParams = idxAll.filter((i) => free[i]).length;
  const minObs = Math.max(8, 4 * idxAll.length);
  if (m < minObs) {
    throw fail('TOO_FEW_OBS', `La serie es demasiado corta para este modelo: tiene ${M.n} datos y hacen falta al menos ${minObs + 1} (${idxAll.length} parámetros). Usa un modelo más sencillo o aporta más histórico.`);
  }
  const warnings = [];
  const stats = { evaluations: 0, iterations: 0, newton: 0, starts: 0 };
  const coords = makeCoords(M, free);
  let estimator;
  // Anclaje de la media (solo ar1 con volatilidad no constante): ver cabecera.
  const targetable = M.ar && M.volCode !== 0;
  const uStats = targetable ? meanSd(u) : { mean: NaN, sd: NaN };
  let meanTargeted = false;
  let muJoint = null;

  if (allGiven) {
    estimator = 'filtro';
    if (!admissibleLoose(M, P)) {
      throw fail('PARAMS', 'Los parámetros indicados no son admisibles para este modelo (revisa signos y restricciones: ω > 0; α, β ≥ 0; persistencia < 1; ν > 2; |φ| < 1…).');
    }
    // Un ajuste guardado con la media anclada sigue anclado al refiltrar.
    if (targetable && fixedParams.meanTargeted === true && free[C]) {
      meanTargeted = true;
      muJoint = Number.isFinite(fixedParams.muJoint) ? fixedParams.muJoint : null;
    }
  } else {
    for (const i of idxAll) {
      if (known[i] && !Number.isFinite(P[i])) throw fail('PARAMS', `El valor fijado para ${LABELS[i]} no es un número.`);
    }
    const closedForm = M.volCode === 0 && !M.isT && !M.jumps && idxAll.every((i) => free[i]) &&
      (!M.ar || Math.abs(prelim.phi) < LIMITS.phiMax);
    if (closedForm) {
      estimator = spec.dist === 'empirical' ? 'cmv' : 'mco';
      P[C] = prelim.c;
      P[PHI] = M.ar ? prelim.phi : 1;
      P[SIGMA] = Math.sqrt(prelim.b);
    } else {
      estimator = spec.dist === 'empirical' ? 'cmv' : 'mv';
      estimate(M, prelim, P, known, free, idxAll, stats, null);
      // Anclaje de la media (opcional): si el nivel de largo plazo de la estimación conjunta
      // queda lejos de la media de los datos, se reestima con c = (1 − φ)·media(u).
      if (opts.meanTargeting === true && M.ar && M.volCode !== 0 && free[C]) {
        const mu = P[C] / (1 - P[PHI]);
        if (Math.abs(mu - uStats.mean) > LIMITS.meanTargetThreshold * uStats.sd) {
          meanTargeted = true;
          muJoint = mu;
          const freeTied = Uint8Array.from(free);
          freeTied[C] = 0;
          const joint = Float64Array.from(P);
          M.tieMu = uStats.mean;
          estimate(M, prelim, P, known, freeTied, idxAll, stats, joint);
          P[C] = (1 - P[PHI]) * uStats.mean;
          M.tieMu = NaN;
        }
      }
    }
  }

  // ── Punto final: filtro, información observada, avisos (igual al estimar y al refiltrar) ──
  const eps = new Float64Array(m);
  const s2 = new Float64Array(m);
  const z = new Float64Array(m);
  const jumpProb = M.jumps ? new Float64Array(m) : null;
  const out = { eps, s2, z, jumpProb, s2Next: NaN };
  const logLik = logLikCore(M, P, out);
  if (!Number.isFinite(logLik)) {
    throw fail('NOT_FINITE', 'La verosimilitud no es finita con estos datos y parámetros: el modelo no es aplicable a esta serie (revisa datos anómalos o usa un modelo más sencillo).');
  }
  const params = paramsFromFlat(spec, P);
  const sigma = new Float64Array(m);
  if (M.jumps) {
    sigma.fill(Math.sqrt(unconditionalVariance(spec, params)));
  } else {
    for (let i = 0; i < m; i++) { sigma[i] = Math.sqrt(s2[i]); z[i] = eps[i] / sigma[i]; }
  }
  const active = activeBounds(coords, P);
  const atBound = new Uint8Array(NP);
  for (const bd of active) for (const i of bd.owners) atBound[i] = 1;
  // Con la media anclada c no lleva error estándar y, al derivar respecto a φ, c se mueve
  // con ella: c = (1 − φ)·μ, con μ = c/(1 − φ) del punto estimado.
  const idxSe = idxAll.filter((i) => free[i] && !atBound[i] && !(meanTargeted && i === C));
  const withStderr = opts.withStderr !== false;
  if (meanTargeted) M.tieMu = P[C] / (1 - P[PHI]);
  const info = withStderr ? observedInfo(M, P, idxSe, null) : { ok: true, skipped: true, gain: NaN, se: [] };
  M.tieMu = NaN;
  const seFlat = new Array(NP).fill(null);
  if (info.ok && !info.skipped) idxSe.forEach((i, a) => { seFlat[i] = Number.isFinite(info.se[a]) ? info.se[a] : null; });
  const stderr = {
    c: seFlat[C], phi: seFlat[PHI], sigma: seFlat[SIGMA], omega: seFlat[OMEGA], alpha: seFlat[ALPHA],
    beta: seFlat[BETA], gamma: seFlat[GAMMA], lambda: seFlat[LAMBDA], nu: seFlat[NU],
    jump: spec.jumps ? { lambda: seFlat[JL], mu: seFlat[JM], sigma: seFlat[JS] } : null,
  };
  const messages = active.map((bd) => bd.text);
  if (!info.ok) {
    messages.push('La hessiana de la verosimilitud no es definida positiva en el punto estimado: algún parámetro no queda identificado por los datos (verosimilitud plana) y no se pueden dar errores estándar. Prueba un modelo con menos parámetros.');
  } else if (info.gain > 1e-3) {
    messages.push(estimator === 'filtro'
      ? 'Los parámetros indicados no son un máximo de la verosimilitud para estos datos (el gradiente no es nulo).'
      : 'El optimizador no ha alcanzado un máximo de la verosimilitud (gradiente no nulo): interpreta los parámetros con cautela.');
  }
  const converged = messages.length === 0;
  if (m < 100 && (M.volCode >= 1 || M.jumps || M.isT)) {
    warnings.push(`Muestra corta (${M.n} datos) para un modelo con ${idxAll.length} parámetros: las estimaciones de volatilidad, colas o saltos son poco fiables.`);
  }
  if (M.jumps && params.jump.lambda * m < 5) {
    warnings.push(`El histórico contiene muy pocos saltos (≈ ${(params.jump.lambda * m).toFixed(1).replace('.', ',')} esperados): su tamaño medio y su dispersión se estiman con muy poca información.`);
  }
  if (spec.dist === 'empirical' && m < 250) {
    warnings.push(`Con ${m} residuos, la distribución empírica no puede generar movimientos más extremos que los observados.`);
  }
  params.sigma2Init = M.b;
  params.fixed = idxAll.filter((i) => notEstimated[i]).map((i) => NAMES[i]);
  params.meanTargeted = meanTargeted;
  params.muJoint = meanTargeted ? muJoint : null;
  return {
    params,
    stderr,
    logLik,
    nObs: m,
    nParams,
    converged,
    message: converged ? 'Estimación correcta.' : messages.join(' '),
    warnings,
    onBound: [...new Set(active.flatMap((bd) => bd.owners.map((i) => NAMES[i])))],
    estimator,
    eps,
    sigma,
    z,
    jumpProb,
    sigma2Next: out.s2Next,
    absZMean: M.volCode === 4 ? absZMean(spec.dist, P[NU]) : null,
    truncation: M.jumps ? jumpTruncation(P[JL]) : null,
    bounds: M.jumps
      ? { sigmaMin: M.sigmaMin, jumpSigmaMin: M.sigmaMin, jumpLambdaMin: LIMITS.jumpLambdaMin, jumpLambdaMax: LIMITS.jumpLambdaMax }
      : null,
    optim: { ...stats, gain: info.ok && Number.isFinite(info.gain) ? info.gain : null },
    meanTargeting: targetable
      ? { applied: meanTargeted, muJoint: meanTargeted ? muJoint : null, uBar: uStats.mean, sdU: uStats.sd, threshold: LIMITS.meanTargetThreshold }
      : null,
  };
}
