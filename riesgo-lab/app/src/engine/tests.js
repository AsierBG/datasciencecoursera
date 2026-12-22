// Contrastes estadísticos: las respuestas con p-valor que sostienen el diagnóstico.
//
// Convenios
//   · Entradas: ArrayLike<number> (Float64Array o number[]) FINITAS. Ninguna función
//     modifica sus argumentos.
//   · Todas devuelven { id, name, h0, stat, pValue, reject, … }:
//        id      clave estable ('adf', 'kpss', 'jb', 'ljungBox', 'archLM', 'ks', 'kruskal',
//                'vr', 'kupiec', 'christoffersen')
//        name    nombre para mostrar (castellano)
//        h0      la hipótesis nula, en castellano, redactada para completar la frase
//                "Hipótesis nula: …" (rechazar = hay evidencia en contra de h0)
//        reject  pValue < 0,05 (ALPHA)
//   · Con datos insuficientes o degenerados (serie constante, muy pocas observaciones…)
//     NO se lanza error: stat = pValue = NaN, reject = false y `error` explica el motivo
//     (castellano). Solo se lanza Error (err.code = 'ARGUMENT') si una opción no es válida.
//   · Validadas contra statsmodels 0.15 / scipy 1.18 / arch 9 (tests/engine/tests.test.js,
//     tests/reference/tests.json): estadísticos a ~1e-8 relativo, p-valores a ~1e-6.
//
// ───────────────────────────── API pública ─────────────────────────────
//
//   adf(x, { regression = 'c', maxLag, autolag = 'AIC' } = {})
//        Dickey-Fuller aumentado. H0: raíz unitaria. regression: 'c' constante · 'ct'
//        constante y tendencia · 'n' nada. autolag: 'AIC' | 'BIC' | null (null = usa maxLag).
//        maxLag por defecto: min(⌊n/2⌋ − ntrend − 1, ⌈12·(n/100)^¼⌉) (Schwert), como
//        statsmodels.tsa.stattools.adfuller, del que reproduce estadístico, retardo elegido,
//        p-valor (superficie de respuesta de MacKinnon, 1994) y valores críticos (MacKinnon,
//        2010). Un maxLag mayor que el admisible se recorta (statsmodels lanzaría error).
//        → + { usedLag, nObs, critical: { '1%', '5%', '10%' }, regression, maxLag, autolag,
//              icBest, coef }      nObs = observaciones de la regresión final;
//              coef = coeficiente del nivel retardado (φ − 1 aproximadamente).
//
//   kpss(x, { regression = 'c', nlags = 'auto' } = {})
//        H0: la serie es estacionaria (en torno a un nivel 'c' o a una tendencia 'ct').
//        nlags: 'auto' (Hobijn et al., 1998) | 'legacy' | entero. p-valor interpolado en la
//        tabla de valores críticos y recortado a [0,01, 0,10], como statsmodels.
//        → + { lags, nObs, critical: { '10%', '5%', '2.5%', '1%' }, regression,
//              pValueBound: 'lower' | 'upper' | null }
//              'lower': el p-valor real es MAYOR o igual que el indicado (0,10);
//              'upper': el p-valor real es MENOR o igual que el indicado (0,01).
//
//   jarqueBera(x) → + { skew, kurtosis, excessKurtosis, nObs }
//        H0: normalidad. kurtosis = curtosis de Pearson (3 en la normal), como statsmodels;
//        excessKurtosis = kurtosis − 3.
//
//   ljungBox(x, lags = min(10, ⌊n/5⌋), dfAdjust = 0) → + { lags, df, nObs }
//        H0: sin autocorrelación hasta `lags`. df = lags − dfAdjust (dfAdjust = nº de
//        parámetros ARMA estimados si x son residuos; = model_df de statsmodels).
//
//   archLM(x, lags = 5, { demean = true } = {}) → + { lags, nObs, fStat, fPValue }
//        Contraste LM de Engle. H0: sin efectos ARCH. Regresión de e²_t sobre constante y
//        `lags` retardos, con e = x − media (demean: false si x ya son residuos centrados).
//        stat = nObs·R². Igual que statsmodels het_arch(x − x̄, nlags = lags).
//
//   ksTest(x, cdf) → + { dPlus, dMinus, nObs }
//        Kolmogorov-Smirnov de una muestra contra la distribución `cdf` (función número →
//        probabilidad), bilateral, p-valor asintótico (= scipy kstest(…, method='asymp')).
//
//   kruskalWallis(groups: Float64Array[]) → + { df, nGroups, nObs, tieCorrection }
//        H0: todos los grupos tienen la misma distribución (misma mediana). Corregido por
//        empates (= scipy.stats.kruskal). Los grupos vacíos se ignoran.
//
//   varianceRatio(x, q = 2) → + { vr, q, nObs, statHomo, pValueHomo }
//        Lo-MacKinlay (1988) sobre NIVELES o log-precios x (no rendimientos), con
//        diferencias solapadas y corrección de sesgo. H0: paseo aleatorio (VR = 1).
//        stat = z* robusto a heterocedasticidad; statHomo = z bajo homocedasticidad.
//        p-valores bilaterales. vr < 1 apunta a reversión; vr > 1, a inercia.
//        (= arch.unitroot.VarianceRatio(x, q, trend='c', overlap, debiased, robust).)
//
//   kupiecPOF(nExceed, n, p) → + { nExceed, nObs, rate, expectedRate, expected }
//        Razón de verosimilitudes de proporción de fallos. H0: la frecuencia de
//        excedencias es p. χ²(1).
//
//   christoffersen(hits /* 0/1 */, p?) → stat/pValue/reject del contraste de independencia +
//        { independence: { stat, pValue, reject }, n00, n01, n10, n11, pi01, pi11, pi,
//          // solo si se pasa p:
//          unconditional: kupiecPOF(Σhits, n, p),
//          conditionalCoverage: { stat, pValue, reject } }   // LR_uc + LR_ind, χ²(2)
//        H0 (independencia): una excedencia no hace más probable otra al paso siguiente.
//
//   mackinnonP(stat, regression) → p-valor de MacKinnon para un estadístico ADF (N = 1)
//   mackinnonCrit(regression, nObs) → { '1%', '5%', '10%' }
//   ALPHA = 0.05
//
// ────────────────────────────────────────────────────────────────────────

import { normCdf, chi2Sf, fSf, kolmogorovSf } from './core/special.js';
import { ols } from './core/linalg.js';
import { mean, skewness, kurtosis, acf } from './core/stats.js';

/** Nivel de significación con el que se rellena `reject`. */
export const ALPHA = 0.05;

const LN_2PI = 1.8378770664093456;

function fail(message) {
  const err = new Error(message);
  err.code = 'ARGUMENT';
  return err;
}

function make(id, name, h0, stat, pValue, extra) {
  return { id, name, h0, stat, pValue, reject: pValue < ALPHA, ...extra };
}

function degenerate(id, name, h0, error, extra) {
  return { id, name, h0, stat: NaN, pValue: NaN, reject: false, ...extra, error };
}

function allFinite(x) {
  for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) return false;
  return true;
}

function isConstant(x) {
  const v = x[0];
  for (let i = 1; i < x.length; i++) if (x[i] !== v) return false;
  return true;
}

/** a·ln(b) con el convenio 0·ln(0) = 0. */
function xlogy(a, b) {
  return a === 0 ? 0 : a * Math.log(b);
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Dickey-Fuller aumentado
// ═════════════════════════════════════════════════════════════════════════════════════

// Tablas de MacKinnon para N = 1 (una sola serie), tal como las usa statsmodels
// (statsmodels/tsa/adfvalues.py). Los productos se dejan escritos para obtener exactamente
// los mismos números en coma flotante.
const TAU_STAR = { n: -1.04, c: -1.61, ct: -2.89 };
const TAU_MIN = { n: -19.04, c: -18.83, ct: -16.18 };
const TAU_MAX = { n: Infinity, c: 2.74, ct: 0.7 };
// p pequeño: Φ(c0 + c1·τ + c2·τ²)
const TAU_SMALLP = {
  n: [0.6344, 1.2378, 3.2496 * 1e-2],
  c: [2.1659, 1.4412, 3.8269 * 1e-2],
  ct: [3.2512, 1.6047, 4.9588 * 1e-2],
};
// p grande: Φ(c0 + c1·τ + c2·τ² + c3·τ³)
const TAU_LARGEP = {
  n: [0.4797, 9.3557 * 1e-1, -0.6999 * 1e-1, 3.3066 * 1e-2],
  c: [1.7339, 9.3202 * 1e-1, -1.2745 * 1e-1, -1.0368 * 1e-2],
  ct: [2.5261, 6.1654 * 1e-1, -3.7956 * 1e-1, -6.0285 * 1e-2],
};
// Valores críticos (MacKinnon, 2010): c0 + c1/T + c2/T² + c3/T³ para 1 %, 5 % y 10 %.
const TAU_2010 = {
  n: [
    [-2.56574, -2.2358, -3.627, 0],
    [-1.94100, -0.2686, -3.365, 31.223],
    [-1.61682, 0.2656, -2.714, 25.364],
  ],
  c: [
    [-3.43035, -6.5393, -16.786, -79.433],
    [-2.86154, -2.8903, -4.234, -40.040],
    [-2.56677, -1.5384, -2.809, 0],
  ],
  ct: [
    [-3.95877, -9.0531, -28.428, -134.155],
    [-3.41049, -4.3904, -9.036, -45.374],
    [-3.12705, -2.5856, -3.925, -22.380],
  ],
};

function checkRegression(regression, allowed, who) {
  if (!allowed.includes(regression)) {
    throw fail(`${who}: regression debe ser ${allowed.map((r) => `'${r}'`).join(', ')}`);
  }
}

/**
 * p-valor aproximado de MacKinnon (1994) para el estadístico τ de Dickey-Fuller (una serie).
 * @param {number} stat estadístico t del nivel retardado
 * @param {'c'|'ct'|'n'} [regression]
 */
export function mackinnonP(stat, regression = 'c') {
  checkRegression(regression, ['c', 'ct', 'n'], 'mackinnonP');
  if (stat !== stat) return NaN;
  if (stat > TAU_MAX[regression]) return 1;
  if (stat < TAU_MIN[regression]) return 0;
  const c = stat <= TAU_STAR[regression] ? TAU_SMALLP[regression] : TAU_LARGEP[regression];
  let v = 0;
  for (let i = c.length - 1; i >= 0; i--) v = v * stat + c[i];
  return normCdf(v);
}

/**
 * Valores críticos de MacKinnon (2010) del contraste ADF para una muestra de `nObs`
 * observaciones (Infinity → asintóticos).
 * @returns {{ '1%': number, '5%': number, '10%': number }}
 */
export function mackinnonCrit(regression = 'c', nObs = Infinity) {
  checkRegression(regression, ['c', 'ct', 'n'], 'mackinnonCrit');
  const tab = TAU_2010[regression];
  const u = nObs === Infinity ? 0 : 1 / nObs;
  const at = (c) => ((c[3] * u + c[2]) * u + c[1]) * u + c[0];
  return { '1%': at(tab[0]), '5%': at(tab[1]), '10%': at(tab[2]) };
}

/**
 * Momentos cruzados de la regresión ADF con p retardos, sin construir la matriz de diseño.
 *
 * Filas r = 0…N−1 (N = n − 1 − p):  y_r = Δx[p+r],  nivel_r = x[p+r],  retardo_j = Δx[p+r−j].
 * Con constante, todo se centra (Frisch-Waugh): Δx se centra con su media global (no altera
 * el espacio de columnas y evita cancelaciones) y después se aplica la corrección exacta de
 * la media de cada columna. Los productos entre retardos se obtienen por recurrencia a
 * partir de los de la primera fila, de modo que el coste es O(n·p) y no O(n·p²).
 */
function adfMoments(x, p, regression) {
  const n = x.length;
  const N = n - 1 - p;
  const hasConst = regression !== 'n';
  const nd = n - 1;
  const dm = hasConst ? (x[n - 1] - x[0]) / nd : 0;
  const d = new Float64Array(nd);
  for (let i = 0; i < nd; i++) d[i] = x[i + 1] - x[i] - dm;

  let lm = 0;
  if (hasConst) {
    for (let r = 0; r < N; r++) lm += x[p + r];
    lm /= N;
  }
  const lev = new Float64Array(N);
  let sumL = 0;
  let LL = 0;
  let TLv = 0;
  const half = (N - 1) / 2;
  for (let r = 0; r < N; r++) {
    const v = x[p + r] - lm;
    lev[r] = v;
    sumL += v;
    LL += v * v;
    TLv += (r - half) * v;
  }

  const K1 = p + 1;
  const S = new Float64Array(K1 * K1);   // S[i·K1 + j] = Σ c_i·c_j, con c_0 = y
  const s = new Float64Array(K1);        // sumas de columna
  const TL = new Float64Array(K1);       // Σ nivel·c_j
  const U = new Float64Array(K1);        // Σ (r − r̄)·c_j
  for (let j = 0; j <= p; j++) {
    const off = p - j;
    let a = 0;
    let b = 0;
    let c = 0;
    let sum = 0;
    for (let r = 0; r < N; r++) {
      const v = d[off + r];
      a += d[p + r] * v;
      b += lev[r] * v;
      c += (r - half) * v;
      sum += v;
    }
    S[j] = a;
    TL[j] = b;
    U[j] = c;
    s[j] = sum;
  }
  for (let i = 1; i <= p; i++) {
    for (let j = i; j <= p; j++) {
      S[i * K1 + j] = S[(i - 1) * K1 + (j - 1)] + d[p - i] * d[p - j] - d[p + N - i] * d[p + N - j];
    }
  }
  const TT = (N * (N * N - 1)) / 12;
  const cN = hasConst ? 1 / N : 0;

  // Producto (centrado si procede) entre dos regresores. Códigos: −2 tendencia, −1 nivel,
  // 0 la variable dependiente, j ≥ 1 el retardo j.
  function prod(a, b) {
    if (a > b) { const t = a; a = b; b = t; }
    if (a === -2) {
      if (b === -2) return TT;
      if (b === -1) return TLv;
      return U[b];
    }
    if (a === -1) {
      if (b === -1) return LL - cN * sumL * sumL;
      return TL[b] - cN * sumL * s[b];
    }
    return S[a * K1 + b] - cN * s[a] * s[b];
  }
  return { N, prod };
}

/**
 * Cholesky de la matriz de Gram (escalada a diagonal 1) de los regresores `codes` y
 * sustitución hacia delante con el lado derecho: w = L⁻¹·Xᵀy. Con ello
 *   RSS del modelo con las k primeras columnas = yᵀy − Σ_{j<k} w_j².
 * Devuelve null si la matriz no es definida positiva con holgura (colinealidad).
 */
function nestedCholesky(mom, codes) {
  const K = codes.length;
  const sc = new Float64Array(K);
  for (let i = 0; i < K; i++) {
    const g = mom.prod(codes[i], codes[i]);
    if (!(g > 0) || !Number.isFinite(g)) return null;
    sc[i] = 1 / Math.sqrt(g);
  }
  const L = new Float64Array(K * K);
  const w = new Float64Array(K);
  for (let i = 0; i < K; i++) {
    for (let j = 0; j <= i; j++) {
      let v = mom.prod(codes[i], codes[j]) * sc[i] * sc[j];
      for (let m = 0; m < j; m++) v -= L[i * K + m] * L[j * K + m];
      if (i === j) {
        if (!(v > 1e-11)) return null;
        L[i * K + i] = Math.sqrt(v);
      } else {
        L[i * K + j] = v / L[j * K + j];
      }
    }
    let b = mom.prod(codes[i], 0) * sc[i];
    for (let m = 0; m < i; m++) b -= L[i * K + m] * w[m];
    w[i] = b / L[i * K + i];
  }
  return { w, lastPivot: L[K * K - 1], lastScale: sc[K - 1], yy: mom.prod(0, 0) };
}

/** Regresión ADF explícita con `ols` (vía lenta y robusta, para diseños mal condicionados). */
function adfExplicit(x, p, k, regression) {
  const n = x.length;
  const N = n - 1 - p;
  const y = new Float64Array(N);
  const cols = [new Float64Array(N)];
  for (let j = 1; j <= k; j++) cols.push(new Float64Array(N));
  for (let r = 0; r < N; r++) {
    y[r] = x[p + r + 1] - x[p + r];
    cols[0][r] = x[p + r];
    for (let j = 1; j <= k; j++) cols[j][r] = x[p + r - j + 1] - x[p + r - j];
  }
  if (regression !== 'n') cols.push(new Float64Array(N).fill(1));
  if (regression === 'ct') {
    const tr = new Float64Array(N);
    for (let r = 0; r < N; r++) tr[r] = r + 1;
    cols.push(tr);
  }
  const fit = ols(cols, y);
  return { N, rss: fit.rss, tstat: fit.tstat[0], coef: fit.beta[0], nParams: cols.length };
}

function infoCriterion(rss, N, nParams, useBic) {
  const llf = -0.5 * N * (LN_2PI + Math.log(rss / N) + 1);
  return -2 * llf + (useBic ? Math.log(N) : 2) * nParams;
}

const ADF_NAME = 'Dickey-Fuller aumentado (ADF)';
const ADF_H0 = 'la serie tiene una raíz unitaria (no vuelve a un nivel de equilibrio)';

/**
 * Contraste de Dickey-Fuller aumentado. H0: raíz unitaria; rechazar ⇒ la serie revierte.
 *
 * Regresión: Δx_t = [a + b·t] + γ·x_{t−1} + Σ_{j=1}^{k} δ_j·Δx_{t−j} + e_t; el estadístico es
 * el t de γ. El nº de retardos k se elige entre 0…maxLag minimizando AIC o BIC sobre la
 * misma muestra (la de maxLag) y después se reestima con todas las observaciones posibles.
 *
 * @param {ArrayLike<number>} x serie en niveles
 * @param {{ regression?: 'c'|'ct'|'n', maxLag?: number, autolag?: 'AIC'|'BIC'|null }} [opts]
 */
export function adf(x, { regression = 'c', maxLag, autolag = 'AIC' } = {}) {
  checkRegression(regression, ['c', 'ct', 'n'], 'adf');
  let method = null;
  if (autolag != null && autolag !== false) {
    method = String(autolag).toUpperCase();
    if (method !== 'AIC' && method !== 'BIC') throw fail("adf: autolag debe ser 'AIC', 'BIC' o null");
  }
  if (maxLag != null && !(Number.isFinite(maxLag) && maxLag >= 0)) {
    throw fail('adf: maxLag debe ser un entero ≥ 0');
  }
  const extra = { usedLag: NaN, nObs: 0, critical: { '1%': NaN, '5%': NaN, '10%': NaN }, regression, maxLag: NaN, autolag: method, icBest: NaN, coef: NaN };
  const bad = (msg) => degenerate('adf', ADF_NAME, ADF_H0, msg, extra);

  const n = x.length;
  if (n < 4) return bad('Hacen falta al menos 4 observaciones.');
  if (!allFinite(x)) return bad('La serie contiene valores no numéricos.');
  if (isConstant(x)) return bad('La serie es constante.');

  const ntrend = regression === 'n' ? 0 : regression.length;
  const limit = Math.floor(n / 2) - ntrend - 1;
  let maxP = maxLag == null
    ? Math.min(limit, Math.ceil(12 * Math.pow(n / 100, 1 / 4)))
    : Math.min(limit, Math.floor(maxLag));
  if (maxP < 0) return bad('La muestra es demasiado corta para esta especificación.');
  extra.maxLag = maxP;

  const base = regression === 'ct' ? [-2] : [];
  const lagCodes = (k) => {
    const out = new Array(k);
    for (let j = 0; j < k; j++) out[j] = j + 1;
    return out;
  };

  // 1. Elección del nº de retardos (todas las candidatas sobre la misma muestra).
  let usedLag = maxP;
  let icBest = NaN;
  if (method) {
    const useBic = method === 'BIC';
    const mom = adfMoments(x, maxP, regression);
    const N = mom.N;
    const ch = nestedCholesky(mom, [...base, -1, ...lagCodes(maxP)]);
    let best = Infinity;
    let bestLag = -1;
    if (ch) {
      let rss = ch.yy;
      for (let j = 0; j < base.length; j++) rss -= ch.w[j] * ch.w[j];
      for (let k = 0; k <= maxP; k++) {
        rss -= ch.w[base.length + k] * ch.w[base.length + k];
        const ic = infoCriterion(rss, N, ntrend + 1 + k, useBic);
        if (ic < best) { best = ic; bestLag = k; }
      }
    } else {
      for (let k = 0; k <= maxP; k++) {
        let ic = Infinity;
        try {
          const f = adfExplicit(x, maxP, k, regression);
          ic = infoCriterion(f.rss, f.N, f.nParams, useBic);
        } catch (e) { /* candidata colineal: se descarta */ }
        if (ic < best) { best = ic; bestLag = k; }
      }
    }
    if (bestLag < 0 || !Number.isFinite(best)) return bad('Los regresores son colineales: no se puede estimar la regresión.');
    usedLag = bestLag;
    icBest = best;
  }

  // 2. Regresión final con el retardo elegido (el nivel va el último: su t sale directo).
  const mom = adfMoments(x, usedLag, regression);
  const N = mom.N;
  const nParams = ntrend + 1 + usedLag;
  const dfResid = N - nParams;
  if (dfResid < 1) return bad('La muestra es demasiado corta para esta especificación.');
  let stat;
  let coef;
  const ch = nestedCholesky(mom, [...base, ...lagCodes(usedLag), -1]);
  if (ch) {
    let rss = ch.yy;
    for (let j = 0; j < ch.w.length; j++) rss -= ch.w[j] * ch.w[j];
    const wl = ch.w[ch.w.length - 1];
    if (!(rss > 0)) return bad('El ajuste de la regresión es perfecto: la serie es determinista.');
    stat = wl / Math.sqrt(rss / dfResid);
    coef = (wl / ch.lastPivot) * ch.lastScale;
  } else {
    try {
      const f = adfExplicit(x, usedLag, usedLag, regression);
      stat = f.tstat;
      coef = f.coef;
    } catch (e) {
      return bad('Los regresores son colineales: no se puede estimar la regresión.');
    }
  }
  if (!Number.isFinite(stat)) return bad('No se ha podido calcular el estadístico.');

  return make('adf', ADF_NAME, ADF_H0, stat, mackinnonP(stat, regression), {
    usedLag, nObs: N, critical: mackinnonCrit(regression, N), regression, maxLag: maxP,
    autolag: method, icBest, coef,
  });
}

// ═════════════════════════════════════════════════════════════════════════════════════
// KPSS
// ═════════════════════════════════════════════════════════════════════════════════════

const KPSS_CRIT = { c: [0.347, 0.463, 0.574, 0.739], ct: [0.119, 0.146, 0.176, 0.216] };
const KPSS_PVALS = [0.10, 0.05, 0.025, 0.01];
const KPSS_NAME = 'KPSS';
const KPSS_H0 = { c: 'la serie es estacionaria en torno a un nivel', ct: 'la serie es estacionaria en torno a una tendencia' };

/** Producto escalar de e[i:] con e[:n−i]. */
function lagDot(e, i) {
  const n = e.length;
  let s = 0;
  for (let t = i; t < n; t++) s += e[t] * e[t - i];
  return s;
}

/**
 * Contraste KPSS (Kwiatkowski, Phillips, Schmidt y Shin, 1992). H0: estacionariedad; es el
 * espejo del ADF: rechazar ⇒ la serie NO es estacionaria.
 * @param {ArrayLike<number>} x
 * @param {{ regression?: 'c'|'ct', nlags?: 'auto'|'legacy'|number }} [opts]
 */
export function kpss(x, { regression = 'c', nlags = 'auto' } = {}) {
  checkRegression(regression, ['c', 'ct'], 'kpss');
  if (typeof nlags !== 'number' && nlags !== 'auto' && nlags !== 'legacy') {
    throw fail("kpss: nlags debe ser 'auto', 'legacy' o un entero");
  }
  if (typeof nlags === 'number' && !(Number.isInteger(nlags) && nlags >= 0)) {
    throw fail('kpss: nlags debe ser un entero ≥ 0');
  }
  const crit = KPSS_CRIT[regression];
  const critical = { '10%': crit[0], '5%': crit[1], '2.5%': crit[2], '1%': crit[3] };
  const h0 = KPSS_H0[regression];
  const extra = { lags: NaN, nObs: x.length, critical, regression, pValueBound: null };
  const bad = (msg) => degenerate('kpss', KPSS_NAME, h0, msg, extra);

  const n = x.length;
  if (n < 4) return bad('Hacen falta al menos 4 observaciones.');
  if (!allFinite(x)) return bad('La serie contiene valores no numéricos.');
  if (isConstant(x)) return bad('La serie es constante.');

  const e = new Float64Array(n);
  const xm = mean(x);
  if (regression === 'c') {
    for (let i = 0; i < n; i++) e[i] = x[i] - xm;
  } else {
    const tm = (n + 1) / 2;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < n; i++) {
      const dt = i + 1 - tm;
      sxy += dt * (x[i] - xm);
      sxx += dt * dt;
    }
    const slope = sxy / sxx;
    for (let i = 0; i < n; i++) e[i] = x[i] - xm - slope * (i + 1 - tm);
  }
  const ss = lagDot(e, 0);
  if (!(ss > 0)) return bad('Los residuos son nulos: la serie es determinista.');

  let lags;
  if (nlags === 'legacy') {
    lags = Math.min(Math.ceil(12 * Math.pow(n / 100, 1 / 4)), n - 1);
  } else if (nlags === 'auto') {
    // Hobijn, Franses y Ooms (1998), núcleo de Bartlett.
    const covlags = Math.trunc(Math.pow(n, 2 / 9));
    let s0 = ss / n;
    let s1 = 0;
    for (let i = 1; i <= covlags; i++) {
      const pr = lagDot(e, i) / (n / 2);
      s0 += pr;
      s1 += i * pr;
    }
    const sHat = s1 / s0;
    const gammaHat = 1.1447 * Math.pow(sHat * sHat, 1 / 3);
    const auto = Math.trunc(gammaHat * Math.pow(n, 1 / 3));
    if (!Number.isFinite(auto)) return bad('No se ha podido elegir el nº de retardos.');
    lags = Math.min(auto, n - 1);
  } else {
    if (nlags >= n) return bad(`El nº de retardos (${nlags}) debe ser menor que el de observaciones (${n}).`);
    lags = nlags;
  }

  let cum = 0;
  let eta = 0;
  for (let i = 0; i < n; i++) {
    cum += e[i];
    eta += cum * cum;
  }
  eta /= n * n;
  let sHat = ss;
  for (let i = 1; i <= lags; i++) sHat += 2 * lagDot(e, i) * (1 - i / (lags + 1));
  sHat /= n;
  const stat = eta / sHat;
  if (!Number.isFinite(stat)) return bad('No se ha podido calcular el estadístico.');

  // Interpolación lineal en la tabla, recortada en los extremos (como numpy.interp).
  let pValue;
  if (stat <= crit[0]) pValue = KPSS_PVALS[0];
  else if (stat >= crit[3]) pValue = KPSS_PVALS[3];
  else {
    let i = 0;
    while (stat > crit[i + 1]) i++;
    const slope = (KPSS_PVALS[i + 1] - KPSS_PVALS[i]) / (crit[i + 1] - crit[i]);
    pValue = slope * (stat - crit[i]) + KPSS_PVALS[i];
  }
  const pValueBound = pValue === KPSS_PVALS[3] ? 'upper' : pValue === KPSS_PVALS[0] ? 'lower' : null;
  return make('kpss', KPSS_NAME, h0, stat, pValue, { lags, nObs: n, critical, regression, pValueBound });
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Normalidad, autocorrelación, efectos ARCH
// ═════════════════════════════════════════════════════════════════════════════════════

const JB_NAME = 'Jarque-Bera';
const JB_H0 = 'los datos siguen una distribución normal';

/**
 * Contraste de normalidad de Jarque-Bera: JB = n/6·(S² + K²/4), con S la asimetría y K el
 * exceso de curtosis; χ²(2) bajo normalidad.
 */
export function jarqueBera(x) {
  const n = x.length;
  const extra = { skew: NaN, kurtosis: NaN, excessKurtosis: NaN, nObs: n };
  if (n < 2) return degenerate('jb', JB_NAME, JB_H0, 'Hacen falta al menos 2 observaciones.', extra);
  const s = skewness(x);
  const k = kurtosis(x);
  if (!Number.isFinite(s) || !Number.isFinite(k)) {
    return degenerate('jb', JB_NAME, JB_H0, 'La serie es constante o contiene valores no numéricos.', extra);
  }
  const stat = (n / 6) * (s * s + 0.25 * k * k);
  return make('jb', JB_NAME, JB_H0, stat, chi2Sf(stat, 2), { skew: s, kurtosis: k + 3, excessKurtosis: k, nObs: n });
}

const LB_NAME = 'Ljung-Box';

/**
 * Contraste de Ljung-Box: Q = n(n+2)·Σ_{k=1}^{m} r_k²/(n−k); χ²(m − dfAdjust) bajo H0.
 * @param {ArrayLike<number>} x serie (o residuos)
 * @param {number} [lags] m; por defecto min(10, ⌊n/5⌋)
 * @param {number} [dfAdjust] parámetros ARMA estimados (resta grados de libertad)
 */
export function ljungBox(x, lags, dfAdjust = 0) {
  const n = x.length;
  if (lags != null && !(Number.isInteger(lags) && lags >= 1)) throw fail('ljungBox: lags debe ser un entero ≥ 1');
  if (!(Number.isInteger(dfAdjust) && dfAdjust >= 0)) throw fail('ljungBox: dfAdjust debe ser un entero ≥ 0');
  let m = lags == null ? Math.min(10, Math.floor(n / 5)) : lags;
  m = Math.min(m, n - 1);
  const h0 = m > 1 ? `no hay autocorrelación en los ${m} primeros retardos` : 'no hay autocorrelación de primer orden';
  const extra = { lags: m, df: m - dfAdjust, nObs: n };
  if (n < 3 || m < 1) return degenerate('ljungBox', LB_NAME, h0, 'Hacen falta más observaciones.', extra);
  const r = acf(x, m);
  let q = 0;
  for (let k = 1; k <= m; k++) q += (r[k] * r[k]) / (n - k);
  const stat = n * (n + 2) * q;
  if (!Number.isFinite(stat)) {
    return degenerate('ljungBox', LB_NAME, h0, 'La serie es constante o contiene valores no numéricos.', extra);
  }
  const df = m - dfAdjust;
  const pValue = df > 0 ? chi2Sf(stat, df) : NaN;
  return make('ljungBox', LB_NAME, h0, stat, pValue, extra);
}

const ARCH_NAME = 'ARCH-LM (Engle)';
const ARCH_H0 = 'la volatilidad es constante (no hay efectos ARCH)';

/**
 * Contraste LM de Engle para heterocedasticidad condicional: regresión de e²_t sobre una
 * constante y sus `lags` retardos; LM = N·R² ~ χ²(lags). Rechazar ⇒ la volatilidad se agrupa.
 * @param {ArrayLike<number>} x rendimientos o residuos
 * @param {number} [lags]
 * @param {{ demean?: boolean }} [opts] demean: restar antes la media muestral
 */
export function archLM(x, lags = 5, { demean = true } = {}) {
  if (!(Number.isInteger(lags) && lags >= 1)) throw fail('archLM: lags debe ser un entero ≥ 1');
  const n = x.length;
  const N = n - lags;
  const extra = { lags, nObs: Math.max(N, 0), fStat: NaN, fPValue: NaN };
  const bad = (msg) => degenerate('archLM', ARCH_NAME, ARCH_H0, msg, extra);
  if (N < lags + 2) return bad('Hacen falta más observaciones para ese nº de retardos.');
  const m = demean ? mean(x) : 0;
  const e2 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = x[i] - m;
    e2[i] = v * v;
  }
  if (!allFinite(e2)) return bad('La serie contiene valores no numéricos.');
  const y = e2.subarray(lags);
  const cols = [new Float64Array(N).fill(1)];
  for (let j = 1; j <= lags; j++) cols.push(e2.subarray(lags - j, n - j));
  let fit;
  try {
    fit = ols(cols, y);
  } catch (e) {
    return bad('La serie es constante o sus cuadrados son colineales.');
  }
  const r2 = fit.r2;
  if (!Number.isFinite(r2)) return bad('La serie es constante.');
  const stat = N * r2;
  const df2 = N - lags - 1;
  const fStat = df2 > 0 ? (r2 / lags) / ((1 - r2) / df2) : NaN;
  return make('archLM', ARCH_NAME, ARCH_H0, stat, chi2Sf(stat, lags), {
    lags, nObs: N, fStat, fPValue: df2 > 0 ? fSf(fStat, lags, df2) : NaN,
  });
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Kolmogorov-Smirnov y Kruskal-Wallis
// ═════════════════════════════════════════════════════════════════════════════════════

const KS_NAME = 'Kolmogorov-Smirnov';
const KS_H0 = 'los datos proceden de la distribución propuesta';

/**
 * Kolmogorov-Smirnov de una muestra, bilateral: D = sup |F_n(x) − F(x)|, con p-valor
 * asintótico P(K > √n·D).
 * OJO: si los parámetros de `cdf` se han estimado con los mismos datos, el p-valor es
 * optimista (el contraste rechaza menos de lo debido).
 * @param {ArrayLike<number>} x muestra
 * @param {(v: number) => number} cdf función de distribución teórica
 */
export function ksTest(x, cdf) {
  if (typeof cdf !== 'function') throw fail('ksTest: cdf debe ser una función');
  const n = x.length;
  const extra = { dPlus: NaN, dMinus: NaN, nObs: n };
  if (n < 1) return degenerate('ks', KS_NAME, KS_H0, 'No hay observaciones.', extra);
  const s = Float64Array.from(x).sort();
  let dPlus = -Infinity;
  let dMinus = -Infinity;
  for (let i = 0; i < n; i++) {
    const f = cdf(s[i]);
    if (f !== f) return degenerate('ks', KS_NAME, KS_H0, 'La distribución propuesta no está definida en algún dato.', extra);
    const a = (i + 1) / n - f;
    const b = f - i / n;
    if (a > dPlus) dPlus = a;
    if (b > dMinus) dMinus = b;
  }
  const stat = Math.max(dPlus, dMinus);
  return make('ks', KS_NAME, KS_H0, stat, kolmogorovSf(Math.sqrt(n) * stat), { dPlus, dMinus, nObs: n });
}

const KW_NAME = 'Kruskal-Wallis';
const KW_H0 = 'todos los grupos tienen la misma distribución';

function lowerBound(sorted, v) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function upperBound(sorted, v) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Contraste de Kruskal-Wallis (ANOVA de un factor por rangos), con corrección por empates.
 * H = [12/(N(N+1))·Σ R_g²/n_g − 3(N+1)] / [1 − Σ(t³−t)/(N³−N)] ~ χ²(k−1).
 * @param {ArrayLike<number>[]} groups un vector por grupo
 */
export function kruskalWallis(groups) {
  const gs = [];
  for (const g of groups) if (g && g.length > 0) gs.push(g);
  const k = gs.length;
  let N = 0;
  for (const g of gs) N += g.length;
  const extra = { df: k - 1, nGroups: k, nObs: N, tieCorrection: NaN };
  const bad = (msg) => degenerate('kruskal', KW_NAME, KW_H0, msg, extra);
  if (k < 2) return bad('Hacen falta al menos dos grupos con datos.');
  const pooled = new Float64Array(N);
  let o = 0;
  for (const g of gs) {
    for (let i = 0; i < g.length; i++) pooled[o++] = g[i];
  }
  if (!allFinite(pooled)) return bad('Los grupos contienen valores no numéricos.');
  const sorted = Float64Array.from(pooled).sort();
  let ties = 0;
  for (let i = 0; i < N;) {
    let j = i + 1;
    while (j < N && sorted[j] === sorted[i]) j++;
    const t = j - i;
    if (t > 1) ties += t * t * t - t;
    i = j;
  }
  const tieCorrection = N > 1 ? 1 - ties / (N * N * N - N) : 0;
  extra.tieCorrection = tieCorrection;
  if (!(tieCorrection > 0)) return bad('Todos los valores son iguales.');
  let h = 0;
  for (const g of gs) {
    let rs = 0;
    for (let i = 0; i < g.length; i++) {
      const v = g[i];
      rs += 0.5 * (lowerBound(sorted, v) + upperBound(sorted, v) + 1);
    }
    h += (rs * rs) / g.length;
  }
  const stat = ((12 / (N * (N + 1))) * h - 3 * (N + 1)) / tieCorrection;
  return make('kruskal', KW_NAME, KW_H0, stat, chi2Sf(stat, k - 1), extra);
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Razón de varianzas
// ═════════════════════════════════════════════════════════════════════════════════════

const VR_NAME = 'Razón de varianzas (Lo-MacKinlay)';
const VR_H0 = 'la serie es un paseo aleatorio (sus incrementos no se pueden predecir)';

/**
 * Contraste de razón de varianzas de Lo y MacKinlay (1988).
 *
 * Con T incrementos r_t = x_t − x_{t−1} y μ̂ su media:
 *   σ²_a = Σ (r_t − μ̂)²/(T−1)
 *   σ²_c = Σ_{t=q}^{T} (x_t − x_{t−q} − qμ̂)²/m,   m = q(T−q+1)(1−q/T)
 *   VR(q) = σ²_c/σ²_a      (1 en un paseo aleatorio; < 1 reversión; > 1 inercia)
 *   z  = √T·(VR−1)/√(2(2q−1)(q−1)/(3q))                       (incrementos iid)
 *   z* = √T·(VR−1)/√θ,  θ = Σ_{j=1}^{q−1} [2(q−j)/q]²·δ_j,
 *        δ_j = T·Σ (r_t−μ̂)²(r_{t−j}−μ̂)² / [Σ (r_t−μ̂)²]²           (robusto a volatilidad variable)
 *
 * @param {ArrayLike<number>} x niveles o log-precios (NO rendimientos)
 * @param {number} [q] horizonte de agregación, entero ≥ 2
 */
export function varianceRatio(x, q = 2) {
  if (!(Number.isInteger(q) && q >= 2)) throw fail('varianceRatio: q debe ser un entero ≥ 2');
  const n = x.length;
  const T = n - 1;
  const extra = { vr: NaN, q, nObs: Math.max(T, 0), statHomo: NaN, pValueHomo: NaN };
  const bad = (msg) => degenerate('vr', VR_NAME, VR_H0, msg, extra);
  if (T < q + 2) return bad('Hacen falta más observaciones para ese horizonte.');
  if (!allFinite(x)) return bad('La serie contiene valores no numéricos.');
  const mu = (x[n - 1] - x[0]) / T;
  const z2 = new Float64Array(T);
  let s1 = 0;
  for (let t = 0; t < T; t++) {
    const v = x[t + 1] - x[t] - mu;
    z2[t] = v * v;
    s1 += z2[t];
  }
  if (!(s1 > 0)) return bad('Los incrementos son constantes.');
  let sq = 0;
  for (let t = q; t < n; t++) {
    const v = x[t] - x[t - q] - q * mu;
    sq += v * v;
  }
  const sigma1 = s1 / (T - 1);
  const m = q * (T - q + 1) * (1 - q / T);
  const sigmaQ = sq / m;
  const vr = sigmaQ / sigma1;
  let theta = 0;
  const scale = s1 * s1;
  for (let j = 1; j < q; j++) {
    let dot = 0;
    for (let t = j; t < T; t++) dot += z2[t] * z2[t - j];
    const w = 1 - j / q;
    theta += 4 * w * w * ((T * dot) / scale);
  }
  const root = Math.sqrt(T) * (vr - 1);
  const stat = root / Math.sqrt(theta);
  const statHomo = root / Math.sqrt((2 * (2 * q - 1) * (q - 1)) / (3 * q));
  if (!Number.isFinite(stat)) return bad('No se ha podido calcular el estadístico.');
  return make('vr', VR_NAME, VR_H0, stat, 2 * normCdf(-Math.abs(stat)), {
    vr, q, nObs: T, statHomo, pValueHomo: 2 * normCdf(-Math.abs(statHomo)),
  });
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Contrastes de cobertura (validación de bandas y cuantiles)
// ═════════════════════════════════════════════════════════════════════════════════════

const KUPIEC_NAME = 'Kupiec (proporción de fallos)';

/**
 * Contraste de proporción de fallos de Kupiec (1995).
 * LR = −2·ln[(1−p)^{n−x} p^x / ((1−π̂)^{n−x} π̂^x)], π̂ = x/n; χ²(1) bajo H0.
 * @param {number} nExceed nº de excedencias observadas (x)
 * @param {number} n nº de observaciones
 * @param {number} p probabilidad teórica de excedencia (p. ej. 0,05)
 */
export function kupiecPOF(nExceed, n, p) {
  const h0 = `la frecuencia real de excedencias es la teórica${p > 0 && p < 1 ? ` (${+(100 * p).toPrecision(6)} %)` : ''}`;
  const extra = { nExceed, nObs: n, rate: n > 0 ? nExceed / n : NaN, expectedRate: p, expected: n * p };
  const ok = Number.isFinite(n) && n > 0 && Number.isFinite(nExceed) && nExceed >= 0 && nExceed <= n && p > 0 && p < 1;
  if (!ok) return degenerate('kupiec', KUPIEC_NAME, h0, 'Hace falta n > 0, 0 ≤ excedencias ≤ n y 0 < p < 1.', extra);
  const x = nExceed;
  const pi = x / n;
  const ll0 = xlogy(n - x, 1 - p) + xlogy(x, p);
  const ll1 = xlogy(n - x, 1 - pi) + xlogy(x, pi);
  const stat = Math.max(0, -2 * (ll0 - ll1));
  return make('kupiec', KUPIEC_NAME, h0, stat, chi2Sf(stat, 1), extra);
}

const CHR_NAME = 'Christoffersen (independencia)';
const CHR_H0 = 'las excedencias son independientes (no llegan en rachas)';

/**
 * Contrastes de Christoffersen (1998) sobre una secuencia de aciertos/fallos.
 *   Independencia: cadena de Markov de primer orden frente a probabilidad constante,
 *     LR_ind = −2·[ln L(π̂) − ln L(π̂01, π̂11)] ~ χ²(1), con las n−1 transiciones.
 *   Cobertura condicional (si se da p): LR_cc = LR_uc + LR_ind ~ χ²(2), con LR_uc el
 *     contraste de Kupiec sobre las n observaciones.
 * @param {ArrayLike<number|boolean>} hits 1/true = excedencia
 * @param {number} [p] probabilidad teórica de excedencia
 */
export function christoffersen(hits, p) {
  const n = hits.length;
  let n00 = 0;
  let n01 = 0;
  let n10 = 0;
  let n11 = 0;
  let total = n > 0 && hits[0] ? 1 : 0;
  for (let i = 1; i < n; i++) {
    const a = hits[i - 1] ? 1 : 0;
    const b = hits[i] ? 1 : 0;
    total += b;
    if (a === 0) { if (b === 0) n00++; else n01++; } else if (b === 0) n10++; else n11++;
  }
  const pi01 = n00 + n01 > 0 ? n01 / (n00 + n01) : NaN;
  const pi11 = n10 + n11 > 0 ? n11 / (n10 + n11) : NaN;
  const pi = n > 1 ? (n01 + n11) / (n - 1) : NaN;
  const counts = { n00, n01, n10, n11, pi01, pi11, pi, nObs: n, nExceed: total };
  const nan = { stat: NaN, pValue: NaN, reject: false };
  if (n < 2) {
    return { ...degenerate('christoffersen', CHR_NAME, CHR_H0, 'Hacen falta al menos 2 observaciones.', counts), independence: nan };
  }
  const llInd = xlogy(n00, 1 - pi01) + xlogy(n01, pi01) + xlogy(n10, 1 - pi11) + xlogy(n11, pi11);
  const llPi = xlogy(n00 + n10, 1 - pi) + xlogy(n01 + n11, pi);
  const stat = Math.max(0, -2 * (llPi - llInd));
  const pValue = chi2Sf(stat, 1);
  const out = make('christoffersen', CHR_NAME, CHR_H0, stat, pValue, counts);
  out.independence = { stat, pValue, reject: pValue < ALPHA };
  if (p != null) {
    const uc = kupiecPOF(total, n, p);
    out.unconditional = uc;
    const cc = uc.stat + stat;
    const ccP = Number.isFinite(cc) ? chi2Sf(cc, 2) : NaN;
    out.conditionalCoverage = { stat: cc, pValue: ccP, reject: ccP < ALPHA };
  }
  return out;
}
