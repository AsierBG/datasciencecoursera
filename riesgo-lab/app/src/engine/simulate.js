/**
 * simulate.js — núcleo de simulación: interpreta una receta (ARCHITECTURE.md §6) y genera
 * N trayectorias × H pasos de todas sus variables. `app/python/nucleo.py` es su réplica
 * exacta en Python: misma receta y misma semilla → mismas cifras (≤ 1e-9 relativo).
 *
 * API
 *   simulate(recipe, { pathStart = 0, pathCount = nPaths − pathStart })
 *       → { [variableId]: Float64Array(pathCount·nSteps) }      por filas: [i·nSteps + k]
 *     Función pura de la receta: la fila i es la trayectoria pathStart + i, y cualquier
 *     trozo coincide con las filas correspondientes de una tirada completa.
 *
 *   summarize(recipe, { onProgress, shouldCancel, tick, storeLimit = 12e6, sampleCount = 40,
 *                       percentiles = [1,5,10,25,50,75,90,95,99], chunk, now })
 *       → Promise<SimulationSummary>
 *     Recorre todas las trayectorias por bloques y devuelve bandas de percentiles por
 *     paso, media, senda central, trayectorias de muestra, último valor de cada
 *     trayectoria y, si caben (nPaths·nSteps·nVars ≤ storeLimit), todas las trayectorias
 *     en Float32Array. Si no caben, las bandas salen de un histograma por paso cuyos
 *     bordes son los cuantiles de un primer bloque piloto (ver `summarize`).
 *
 *   Utilidades que comparten recipe.js y los tests:
 *     shockedIds(recipe)            ids de las variables con shock por paso, en orden
 *     canonicalIid(dist, params)    parámetros de una distribución iid con sus nombres canónicos
 *     iidQuantile(iid, u)           cuantil de una variable iid
 *     quantile7(sorted, u)          cuantil lineal (tipo 7) sobre una muestra ordenada
 *     poissonTable(lambda)          { nLo, cdf } para invertir la Poisson
 *     tScoreTable(nu)               tabla g ↦ T_ν⁻¹(Φ(g)) y evalTScore(table, g)
 *
 * ── Convenios numéricos (idénticos en nucleo.py) ───────────────────────────────────────
 * Probabilidad de cola. Para no perder precisión en la cola derecha, toda marginal que no
 * sea normal se evalúa con (pt, upper): pt ≤ 0,5 es la probabilidad de la cola más cercana
 * y `upper` dice si es la derecha. Según el modo de dependencia:
 *     uniforme directo u   → pt = min(u, 1 − u),   upper = u > 0,5
 *     cópula gaussiana g   → pt = Φ(−|g|),         upper = g > 0
 *     cópula t        x    → pt = T_ν(−|x|),       upper = x > 0
 * y el cuantil es Q(pt) si la cola es la izquierda o Q̄(pt) (función de supervivencia
 * inversa) si es la derecha. pt nunca baja de 1e-300.
 * Atajos exactos (misma función, sin pasar por la probabilidad):
 *     marginal normal (innovación normal, iid normal o lognormal) con cópula gaussiana: z = g
 *     marginal t con cópula t de los mismos grados de libertad:                          z = x·escala
 * Marginal t en JS: se evalúa con una tabla de g ↦ T_ν⁻¹(Φ(g)) (interpolación de Hermite
 * de 5.º grado con derivadas exactas, error < 1e-11 relativo frente a la evaluación
 * directa; fuera de |g| < 8,5 se evalúa directamente). Python calcula T_ν y T_ν⁻¹ con la
 * beta incompleta de scipy (betainc / betaincinv) y no con stdtr / stdtrit, que pierden
 * precisión para algunos grados de libertad (stdtrit con ν = 4 falla hasta en 1e-5).
 * Cuantil empírico: tipo 7 con la misma aritmética que numpy.quantile (bit a bit).
 * Poisson (saltos e iid): n = menor entero con F(n) ≥ u, con F tabulada por recurrencia
 * desde la moda y normalizada (solo sumas, productos y cocientes: bit a bit igual en
 * Python).
 */

import { fillUniformSteps, fillNormalSteps, uniformAt, seedToU32, STREAM } from './core/philox.js';
import {
  normInv, normCdf, tInv, tCdf, gammaInv, gammaInvQ, betaInv, betaInvQ, lgamma,
} from './core/special.js';

const TINY_P = 1e-300;
const LN_SQRT_2PI = 0.9189385332046727;

// ═════════════════════════════════════════════════════════════════════════════════════
// Cuantiles
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * Cuantil lineal (tipo 7, el de numpy por defecto) sobre una muestra ORDENADA.
 * Con h = (n − 1)·u, a = s[⌊h⌋], b = s[⌊h⌋+1] y g = h − ⌊h⌋ el resultado es a + (b − a)·g,
 * calculado con la misma aritmética que numpy.quantile (para g ≥ 0,5 usa la forma
 * equivalente b − (b − a)·(1 − g)): coincide con numpy bit a bit.
 */
export function quantile7(sorted, u) {
  const n = sorted.length;
  if (n === 0) return NaN;
  const h = (n - 1) * u;
  const lo = Math.floor(h);
  if (lo >= n - 1) return sorted[n - 1];
  if (lo < 0) return sorted[0];
  const a = sorted[lo], b = sorted[lo + 1];
  const g = h - lo;
  const diff = b - a;
  return g >= 0.5 ? b - diff * (1 - g) : a + diff * g;
}

/**
 * Tabla para invertir la Poisson(λ): `cdf[i]` = F(nLo + i). Se construye por recurrencia
 * desde la moda m = ⌊λ⌋ con p_m = 1 (sin normalizar), hacia abajo y hacia arriba hasta que
 * el término cae por debajo de 1e-17, y se normaliza con la suma. Así no hace falta
 * exp(−λ) y el resultado es idéntico bit a bit en JS y en Python.
 */
export function poissonTable(lambda) {
  if (!(lambda >= 0) || !Number.isFinite(lambda)) throw new Error('Poisson: la intensidad debe ser un número ≥ 0');
  if (lambda === 0) return { nLo: 0, cdf: Float64Array.of(1) };
  const m = Math.floor(lambda);
  const down = [];
  let p = 1;
  for (let n = m; n > 0; n--) {
    p = p * n / lambda;
    if (p < 1e-17) break;
    down.push(p);
  }
  const up = [];
  p = 1;
  for (let n = m + 1; ; n++) {
    p = p * lambda / n;
    if (p < 1e-17) break;
    up.push(p);
  }
  const len = down.length + 1 + up.length;
  const cdf = new Float64Array(len);
  let acc = 0;
  let i = 0;
  for (let j = down.length - 1; j >= 0; j--) { acc += down[j]; cdf[i++] = acc; }
  acc += 1;
  cdf[i++] = acc;
  for (let j = 0; j < up.length; j++) { acc += up[j]; cdf[i++] = acc; }
  for (let j = 0; j < len; j++) cdf[j] = cdf[j] / acc;
  return { nLo: m - down.length, cdf };
}

/** Menor n con F(n) ≥ u (tabla de poissonTable). */
function poissonQuantile(table, u) {
  const cdf = table.cdf;
  const last = cdf.length - 1;
  let i = 0;
  if (last > 32) {
    // búsqueda binaria: primer índice con cdf[i] ≥ u
    let lo = 0, hi = last;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < u) lo = mid + 1; else hi = mid;
    }
    i = lo;
  } else {
    while (i < last && cdf[i] < u) i++;
  }
  return table.nLo + i;
}

// ── Tabla de la t de Student en función de la puntuación normal ───────────────────────

const T_TABLE_G = 8.5;          // la tabla cubre |g| < 8,5
const T_TABLE_INV_DG = 128;     // nodos cada 1/128
const tTableCache = new Map();

/**
 * Tabla de h(g) = T_ν⁻¹(Φ(g)) para g ∈ [0, 8,5] (h es impar). En cada nodo se conocen
 * exactamente h (special.tInv), h′ = φ(g)/f_ν(h) y h″ = h′·(−g + (ν+1)·h/(ν+h²)·h′), así
 * que cada intervalo lleva un polinomio de Hermite de 5.º grado (6 coeficientes).
 */
export function tScoreTable(nu) {
  let tab = tTableCache.get(nu);
  if (tab) return tab;
  const n = T_TABLE_G * T_TABLE_INV_DG;
  const dg = 1 / T_TABLE_INV_DG;
  const lnC = lgamma(0.5 * (nu + 1)) - lgamma(0.5 * nu) - 0.5 * Math.log(nu * Math.PI);
  const h = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);      // h′·Δ
  const a = new Float64Array(n + 1);      // h″·Δ²
  for (let i = 0; i <= n; i++) {
    const g = i * dg;
    const hi = i === 0 ? 0 : -tInv(normCdf(-g), nu);
    const lnPhi = -0.5 * g * g - LN_SQRT_2PI;
    const lnF = lnC - 0.5 * (nu + 1) * Math.log1p(hi * hi / nu);
    const d1 = Math.exp(lnPhi - lnF);
    const d2 = d1 * (-g + (nu + 1) * hi / (nu + hi * hi) * d1);
    h[i] = hi;
    v[i] = d1 * dg;
    a[i] = d2 * dg * dg;
  }
  const coef = new Float64Array(6 * n);
  for (let i = 0; i < n; i++) {
    const dp = h[i + 1] - h[i];
    const o = 6 * i;
    coef[o] = h[i];
    coef[o + 1] = v[i];
    coef[o + 2] = 0.5 * a[i];
    coef[o + 3] = 10 * dp - 6 * v[i] - 4 * v[i + 1] - 1.5 * a[i] + 0.5 * a[i + 1];
    coef[o + 4] = -15 * dp + 8 * v[i] + 7 * v[i + 1] + 1.5 * a[i] - a[i + 1];
    coef[o + 5] = 6 * dp - 3 * (v[i] + v[i + 1]) - 0.5 * a[i] + 0.5 * a[i + 1];
  }
  tab = { nu, coef };
  if (tTableCache.size >= 24) tTableCache.delete(tTableCache.keys().next().value);
  tTableCache.set(nu, tab);
  return tab;
}

/** T_ν⁻¹(Φ(g)) con la tabla (o directamente si |g| ≥ 8,5). */
export function evalTScore(table, g) {
  const ag = g < 0 ? -g : g;
  let val;
  if (ag < T_TABLE_G) {
    const s = ag * T_TABLE_INV_DG;
    const i = s | 0;
    const t = s - i;
    const c = table.coef;
    const o = 6 * i;
    val = c[o] + t * (c[o + 1] + t * (c[o + 2] + t * (c[o + 3] + t * (c[o + 4] + t * c[o + 5]))));
  } else {
    let pt = normCdf(-ag);
    if (pt < TINY_P) pt = TINY_P;
    val = -tInv(pt, table.nu);
  }
  return g < 0 ? -val : val;
}

/** Cuantil t por cola: T_ν⁻¹ en (pt, upper), con la tabla a través de Φ⁻¹(pt). */
function tTail(table, pt, upper) {
  const ag = -normInv(pt);                 // ≥ 0 porque pt ≤ 0,5
  let val;
  if (ag < T_TABLE_G) {
    const s = ag * T_TABLE_INV_DG;
    const i = s | 0;
    const t = s - i;
    const c = table.coef;
    const o = 6 * i;
    val = c[o] + t * (c[o + 1] + t * (c[o + 2] + t * (c[o + 3] + t * (c[o + 4] + t * c[o + 5]))));
  } else {
    val = -tInv(pt, table.nu);
  }
  return upper ? val : -val;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Distribuciones de las variables iid
// ═════════════════════════════════════════════════════════════════════════════════════

/** Distribuciones admitidas y sus parámetros canónicos (los opcionales llevan valor por defecto). */
export const IID_PARAMS = Object.freeze({
  normal: { mu: null, sigma: null },
  lognormal: { mu: null, sigma: null },                   // de ln X
  t: { nu: null, loc: 0, scale: 1 },                      // t de Student con posición y escala
  uniform: { min: null, max: null },
  triangular: { min: null, mode: null, max: null },
  pert: { min: null, mode: null, max: null, lambda: 4 },
  beta: { alpha: null, beta: null, min: 0, max: 1 },
  gamma: { shape: null, scale: 1 },
  weibull: { shape: null, scale: 1 },
  exponential: { rate: null },
  bernoulli: { p: null },
  poisson: { lambda: null },
  empirical: { sample: null },
});

const IID_ALIASES = {
  normal: { mu: ['mean', 'media', 'loc'], sigma: ['sd', 'std', 'stdev', 'scale'] },
  lognormal: { mu: ['meanlog', 'muLog', 'mulog'], sigma: ['sdlog', 'sigmaLog', 'sigmalog'] },
  t: { nu: ['df', 'dof'], loc: ['mu', 'mean'], scale: ['sigma'] },
  uniform: { min: ['a', 'low', 'lower'], max: ['b', 'high', 'upper'] },
  triangular: { min: ['a', 'low', 'lower'], mode: ['c', 'likely', 'peak'], max: ['b', 'high', 'upper'] },
  pert: { min: ['a', 'low', 'lower'], mode: ['m', 'c', 'likely', 'peak'], max: ['b', 'high', 'upper'], lambda: ['shape', 'gamma'] },
  beta: { alpha: ['a', 'shape1'], beta: ['b', 'shape2'], min: ['lo', 'low', 'lower', 'loc'], max: ['hi', 'high', 'upper'] },
  gamma: { shape: ['k', 'alpha', 'a'], scale: ['theta'] },
  weibull: { shape: ['k', 'c'], scale: ['lambda'] },
  exponential: { rate: ['lambda'] },
  bernoulli: { p: ['prob', 'probability'] },
  poisson: { lambda: ['mean', 'mu', 'rate'] },
  empirical: { sample: ['values', 'data', 'x'] },
};

/**
 * Devuelve los parámetros de una distribución iid con sus nombres canónicos (IID_PARAMS),
 * aceptando los alias habituales (a/b, mean/sd, k/theta, df…; gamma y exponencial también
 * con `rate`/`mean`). Lanza un Error en castellano si falta alguno o no es válido.
 * Los núcleos (JS y Python) solo leen los nombres canónicos.
 */
export function canonicalIid(dist, params) {
  const proto = IID_PARAMS[dist];
  if (!proto) throw new Error(`Distribución desconocida: «${dist}»`);
  const src = params || {};
  const out = {};
  const aliases = IID_ALIASES[dist] || {};
  for (const key of Object.keys(proto)) {
    let v = src[key];
    if (v === undefined || v === null) {
      for (const alt of aliases[key] || []) {
        if (src[alt] !== undefined && src[alt] !== null) { v = src[alt]; break; }
      }
    }
    if (v === undefined || v === null) {
      // conversiones entre parametrizaciones
      if (dist === 'gamma' && key === 'scale' && src.rate > 0) v = 1 / src.rate;
      else if (dist === 'exponential' && key === 'rate' && src.mean > 0) v = 1 / src.mean;
      else if (dist === 'exponential' && key === 'rate' && src.scale > 0) v = 1 / src.scale;
      else v = proto[key];
    }
    if (v === undefined || v === null) throw new Error(`Distribución ${dist}: falta el parámetro «${key}»`);
    if (key === 'sample') {
      const arr = Array.from(v, Number);
      if (arr.length === 0 || arr.some((x) => !Number.isFinite(x))) {
        throw new Error('Distribución empírica: la muestra debe tener al menos un valor y todos finitos');
      }
      out.sample = arr.sort((x, y) => x - y);
    } else {
      const x = Number(v);
      if (!Number.isFinite(x)) throw new Error(`Distribución ${dist}: el parámetro «${key}» no es un número`);
      out[key] = x;
    }
  }
  const bad = (msg) => { throw new Error(`Distribución ${dist}: ${msg}`); };
  switch (dist) {
    case 'normal': case 'lognormal': if (!(out.sigma >= 0)) bad('sigma debe ser ≥ 0'); break;
    case 't': if (!(out.nu > 0)) bad('nu debe ser > 0'); if (!(out.scale >= 0)) bad('la escala debe ser ≥ 0'); break;
    case 'uniform': if (!(out.max >= out.min)) bad('max debe ser ≥ min'); break;
    case 'triangular': case 'pert':
      if (!(out.max > out.min)) bad('max debe ser > min');
      if (!(out.mode >= out.min && out.mode <= out.max)) bad('la moda debe estar entre min y max');
      if (dist === 'pert' && !(out.lambda > 0)) bad('lambda debe ser > 0');
      break;
    case 'beta': if (!(out.alpha > 0 && out.beta > 0)) bad('alpha y beta deben ser > 0'); if (!(out.max >= out.min)) bad('max debe ser ≥ min'); break;
    case 'gamma': case 'weibull': if (!(out.shape > 0)) bad('la forma debe ser > 0'); if (!(out.scale >= 0)) bad('la escala debe ser ≥ 0'); break;
    case 'exponential': if (!(out.rate > 0)) bad('la tasa debe ser > 0'); break;
    case 'bernoulli': if (!(out.p >= 0 && out.p <= 1)) bad('p debe estar entre 0 y 1'); break;
    case 'poisson': if (!(out.lambda >= 0 && out.lambda <= 1e6)) bad('lambda debe estar entre 0 y 1e6'); break;
    default: break;
  }
  return out;
}

// Códigos de marginal para los bucles rápidos.
const M_NORMAL = 0;      // valor = f(z normal):  a + b·z  (o exp de eso)
const M_T = 1;           // valor = loc + scale·T_ν⁻¹
const M_GENERIC = 2;     // valor = tail(pt, upper)

function need(params, key, dist) {
  const v = params ? params[key] : undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`Receta: a la distribución ${dist} le falta el parámetro numérico «${key}»`);
  }
  return v;
}

function opt(params, key, def) {
  const v = params ? params[key] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : def;
}

/**
 * Marginal de una variable: { code, a, b, exp, nu, table, tail(pt, upper) }.
 * `tail` existe siempre (también para normal y t) y es la definición de referencia.
 */
function normalMarginal(a, b, isExp) {
  return {
    code: M_NORMAL, a, b, exp: isExp, nu: 0, table: null,
    tail(pt, upper) {
      const z = upper ? -normInv(pt) : normInv(pt);
      return isExp ? Math.exp(a + b * z) : a + b * z;
    },
  };
}

function tMarginal(nu, loc, scale) {
  const table = tScoreTable(nu);
  return {
    code: M_T, a: loc, b: scale, exp: false, nu, table,
    tail(pt, upper) { return loc + scale * tTail(table, pt, upper); },
  };
}

function genericMarginal(tail) {
  return { code: M_GENERIC, a: 0, b: 1, exp: false, nu: 0, table: null, tail };
}

function iidMarginal(iid) {
  const dist = iid && iid.dist;
  const P = iid && iid.params;
  switch (dist) {
    case 'normal': return normalMarginal(need(P, 'mu', dist), need(P, 'sigma', dist), false);
    case 'lognormal': return normalMarginal(need(P, 'mu', dist), need(P, 'sigma', dist), true);
    case 't': return tMarginal(need(P, 'nu', dist), opt(P, 'loc', 0), opt(P, 'scale', 1));
    case 'uniform': {
      const lo = need(P, 'min', dist), w = need(P, 'max', dist) - lo;
      return genericMarginal((pt, upper) => lo + w * (upper ? 1 - pt : pt));
    }
    case 'triangular': {
      const lo = need(P, 'min', dist), mode = need(P, 'mode', dist), hi = need(P, 'max', dist);
      const w = hi - lo;
      const fc = (mode - lo) / w;
      const kl = w * (mode - lo), kr = w * (hi - mode);
      return genericMarginal((pt, upper) => {
        const u = upper ? 1 - pt : pt;
        if (u <= fc) return lo + Math.sqrt(u * kl);
        return hi - Math.sqrt((upper ? pt : 1 - pt) * kr);
      });
    }
    case 'pert': {
      const lo = need(P, 'min', dist), mode = need(P, 'mode', dist), hi = need(P, 'max', dist);
      const lam = opt(P, 'lambda', 4);
      const w = hi - lo;
      const a = 1 + lam * (mode - lo) / w, b = 1 + lam * (hi - mode) / w;
      return genericMarginal((pt, upper) => lo + w * (upper ? betaInvQ(pt, a, b) : betaInv(pt, a, b)));
    }
    case 'beta': {
      const a = need(P, 'alpha', dist), b = need(P, 'beta', dist);
      const lo = opt(P, 'min', 0), w = opt(P, 'max', 1) - lo;
      return genericMarginal((pt, upper) => lo + w * (upper ? betaInvQ(pt, a, b) : betaInv(pt, a, b)));
    }
    case 'gamma': {
      const shape = need(P, 'shape', dist), scale = opt(P, 'scale', 1);
      return genericMarginal((pt, upper) => scale * (upper ? gammaInvQ(pt, shape) : gammaInv(pt, shape)));
    }
    case 'weibull': {
      const inv = 1 / need(P, 'shape', dist), scale = opt(P, 'scale', 1);
      return genericMarginal((pt, upper) => scale * Math.pow(upper ? -Math.log(pt) : -Math.log1p(-pt), inv));
    }
    case 'exponential': {
      const rate = need(P, 'rate', dist);
      return genericMarginal((pt, upper) => (upper ? -Math.log(pt) : -Math.log1p(-pt)) / rate);
    }
    case 'bernoulli': {
      const thr = 1 - need(P, 'p', dist);
      return genericMarginal((pt, upper) => ((upper ? 1 - pt : pt) > thr ? 1 : 0));
    }
    case 'poisson': {
      const table = poissonTable(need(P, 'lambda', dist));
      return genericMarginal((pt, upper) => poissonQuantile(table, upper ? 1 - pt : pt));
    }
    case 'empirical': {
      if (!P || !P.sample || !(P.sample.length > 0)) throw new Error('Receta: la distribución empírica no tiene muestra');
      const sample = Float64Array.from(P.sample).sort();
      return genericMarginal((pt, upper) => quantile7(sample, upper ? 1 - pt : pt));
    }
    default:
      throw new Error(`Receta: distribución iid desconocida «${dist}»`);
  }
}

function innovMarginal(innov) {
  const dist = innov && innov.dist;
  if (dist === 'normal') return normalMarginal(0, 1, false);
  if (dist === 't') {
    const nu = innov.nu;
    if (!(nu > 2) || !Number.isFinite(nu)) throw new Error('Receta: la t de las innovaciones necesita nu > 2');
    return tMarginal(nu, 0, Math.sqrt((nu - 2) / nu));
  }
  if (dist === 'empirical') {
    if (!innov.sample || !(innov.sample.length > 0)) throw new Error('Receta: innovaciones empíricas sin muestra');
    const sample = Float64Array.from(innov.sample).sort();
    return genericMarginal((pt, upper) => quantile7(sample, upper ? 1 - pt : pt));
  }
  throw new Error(`Receta: distribución de innovaciones desconocida «${dist}»`);
}

/** Cuantil de una variable iid en u ∈ (0, 1) (misma definición que usa el núcleo). */
export function iidQuantile(iid, u) {
  const m = iidMarginal(iid);
  let pt = u <= 0.5 ? u : 1 - u;
  if (pt < TINY_P) pt = TINY_P;
  return m.tail(pt, u > 0.5);
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Compilación de la receta
// ═════════════════════════════════════════════════════════════════════════════════════

const K_DYN = 0, K_IID_STEP = 1, K_IID_PATH = 2, K_DET = 3;
const D_INDEP = 0, D_GAUSS = 1, D_T = 2, D_HIST = 3;
const V_CONST = 0, V_EWMA = 1, V_GARCH = 2, V_GJR = 3, V_EGARCH = 4;
const VOL_CODES = { const: V_CONST, ewma: V_EWMA, garch: V_GARCH, gjr: V_GJR, egarch: V_EGARCH };
const DEP_CODES = { independent: D_INDEP, gaussian: D_GAUSS, t: D_T, historical: D_HIST };

function num(x, what) {
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new Error(`Receta: ${what} no es un número finito`);
  return x;
}

function numOr(x, def) {
  return typeof x === 'number' && Number.isFinite(x) ? x : def;
}

/** ¿Tiene la variable un shock por paso (entra en la dependencia)? */
function hasStepShock(v) {
  return v.kind === 'dynamic' || (v.kind === 'iid' && (!v.iid || v.iid.draw !== 'perPath'));
}

/** Ids de las variables con shock por paso, en el orden de `recipe.variables`. */
export function shockedIds(recipe) {
  return (recipe.variables || []).filter(hasStepShock).map((v) => v.id);
}

function compileVar(v, j, H) {
  const base = { id: v.id, index: j, stream: j * STREAM.PER_VARIABLE, kind: K_DET, marg: null, shocked: false };
  if (v.kind === 'det') {
    if (!v.values || v.values.length !== H) throw new Error(`Receta: la variable determinista «${v.symbol}» debe tener ${H} valores`);
    base.values = Float64Array.from(v.values);
    return base;
  }
  if (v.kind === 'iid') {
    base.marg = iidMarginal(v.iid);
    if (v.iid.draw === 'perPath') {
      base.kind = K_IID_PATH;
    } else {
      base.kind = K_IID_STEP;
      base.shocked = true;
    }
    return base;
  }
  if (v.kind !== 'dynamic') throw new Error(`Receta: tipo de variable desconocido «${v.kind}» (${v.symbol})`);
  base.kind = K_DYN;
  base.shocked = true;
  base.marg = innovMarginal(v.innov);
  base.log = v.transform === 'log';
  if (v.transform !== 'log' && v.transform !== 'none') throw new Error(`Receta: transformación desconocida «${v.transform}» (${v.symbol})`);
  base.phi = num(v.phi, `phi de ${v.symbol}`);
  base.d0 = num(v.d0, `d0 de ${v.symbol}`);
  if (!v.center || v.center.length !== H) throw new Error(`Receta: la senda central de «${v.symbol}» debe tener ${H} valores`);
  base.center = Float64Array.from(v.center);
  const vol = v.vol || {};
  const vt = VOL_CODES[vol.type];
  if (vt === undefined) throw new Error(`Receta: tipo de volatilidad desconocido «${vol.type}» (${v.symbol})`);
  base.volType = vt;
  base.sigma = numOr(vol.sigma, NaN);
  base.omega = numOr(vol.omega, NaN);
  base.alpha = numOr(vol.alpha, NaN);
  base.beta = numOr(vol.beta, NaN);
  base.gamma = numOr(vol.gamma, 0);
  base.lambda = numOr(vol.lambda, NaN);
  base.absZMean = numOr(vol.absZMean, NaN);
  const need2 = (name) => { if (Number.isNaN(base[name])) throw new Error(`Receta: falta vol.${name} en «${v.symbol}»`); };
  if (vt === V_CONST) need2('sigma');
  if (vt === V_EWMA) need2('lambda');
  if (vt === V_GARCH || vt === V_GJR || vt === V_EGARCH) { need2('omega'); need2('alpha'); need2('beta'); }
  if (vt === V_EGARCH) need2('absZMean');
  // Varianza del primer paso: sigma2Next; con volatilidad constante, sigma² si falta.
  let s20 = numOr(vol.sigma2Next, NaN);
  if (Number.isNaN(s20) && vt === V_CONST) s20 = base.sigma * base.sigma;
  if (!(s20 >= 0)) throw new Error(`Receta: falta vol.sigma2Next en «${v.symbol}»`);
  base.s20 = s20;
  base.sigma2 = base.sigma * base.sigma;
  if (v.jumps) {
    const lam = num(v.jumps.lambda, `jumps.lambda de ${v.symbol}`);
    base.jump = {
      table: poissonTable(lam),
      mu: num(v.jumps.mu, `jumps.mu de ${v.symbol}`),
      sigma: num(v.jumps.sigma, `jumps.sigma de ${v.symbol}`),
      comp: lam * v.jumps.mu,
    };
  } else {
    base.jump = null;
  }
  return base;
}

function compile(recipe) {
  if (!recipe || !recipe.settings || !Array.isArray(recipe.variables)) throw new Error('Receta no válida');
  const H = recipe.settings.nSteps;
  if (!Number.isInteger(H) || H < 1) throw new Error('Receta: nSteps debe ser un entero ≥ 1');
  const seed = seedToU32(recipe.settings.seed);
  const vars = recipe.variables.map((v, j) => compileVar(v, j, H));
  const byId = new Map(vars.map((v) => [v.id, v]));
  if (byId.size !== vars.length) throw new Error('Receta: hay identificadores de variable repetidos');
  const depIn = recipe.dependence || { mode: 'independent' };
  const mode = DEP_CODES[depIn.mode];
  if (mode === undefined) throw new Error(`Receta: modo de dependencia desconocido «${depIn.mode}»`);
  const shocked = vars.filter((v) => v.shocked);
  const dep = { mode, order: shocked, n: shocked.length, L: null, nu: 0, rows: 0, block: 1, cols: null };
  if (mode === D_GAUSS || mode === D_T) {
    const ids = depIn.ids || [];
    const order = ids.map((id) => {
      const v = byId.get(id);
      if (!v || !v.shocked) throw new Error(`Receta: dependence.ids contiene «${id}», que no es una variable con shock por paso`);
      return v;
    });
    if (order.length !== shocked.length || new Set(ids).size !== ids.length) {
      throw new Error('Receta: dependence.ids debe contener exactamente una vez cada variable con shock por paso');
    }
    const n = order.length;
    const chol = depIn.chol;
    if (!Array.isArray(chol) || chol.length !== n) throw new Error('Receta: falta el factor de Cholesky (dependence.chol)');
    const L = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      if (!chol[i] || chol[i].length < i + 1) throw new Error('Receta: dependence.chol no es triangular inferior n×n');
      for (let c = 0; c <= i; c++) L[i * n + c] = num(chol[i][c], 'un elemento de dependence.chol');
    }
    dep.order = order;
    dep.n = n;
    dep.L = L;
    if (mode === D_T) {
      dep.nu = num(depIn.nu, 'dependence.nu');
      if (!(dep.nu > 0)) throw new Error('Receta: dependence.nu debe ser > 0');
    }
  } else if (mode === D_HIST) {
    const hist = depIn.hist;
    if (!hist || !Number.isInteger(hist.rows) || hist.rows < 1) throw new Error('Receta: falta dependence.hist');
    dep.rows = hist.rows;
    dep.block = Number.isInteger(hist.blockLength) && hist.blockLength >= 1 ? hist.blockLength : 1;
    dep.cols = shocked.map((v) => {
      const col = hist.Z ? hist.Z[v.id] : null;
      if (!col) return null;
      if (col.length !== hist.rows) throw new Error(`Receta: la columna histórica de «${v.id}» no tiene ${hist.rows} filas`);
      return Float64Array.from(col);
    });
  }
  return {
    seed, H, vars, dep, nVars: vars.length,
    // huella para detectar cambios hechos sobre el mismo objeto receta
    seedRaw: recipe.settings.seed, varsRef: recipe.variables, depRef: recipe.dependence,
  };
}

// La receta compilada se guarda por objeto (las llamadas por trozos no recompilan). Una receta
// se considera inmutable: si se cambian la semilla, nSteps o los objetos `variables` /
// `dependence` se recompila sola, pero un cambio hecho DENTRO de una variable (p. ej. editar
// su `center`) no se detecta; en ese caso hay que pasar un objeto receta nuevo.
const planCache = new WeakMap();

function getPlan(recipe) {
  let plan = planCache.get(recipe);
  if (!plan || plan.seedRaw !== recipe.settings.seed || plan.H !== recipe.settings.nSteps
    || plan.varsRef !== recipe.variables || plan.depRef !== recipe.dependence) {
    plan = compile(recipe);
    planCache.set(recipe, plan);
  }
  return plan;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Shocks de una trayectoria
// ═════════════════════════════════════════════════════════════════════════════════════

/** z[k] = Q(u[k]) con uniformes directos. */
function fromUniform(m, u, z, H) {
  if (m.code === M_NORMAL) {
    const a = m.a, b = m.b;
    if (m.exp) for (let k = 0; k < H; k++) z[k] = Math.exp(a + b * normInv(u[k]));
    else for (let k = 0; k < H; k++) z[k] = a + b * normInv(u[k]);
    return;
  }
  for (let k = 0; k < H; k++) {
    const uk = u[k];
    let pt = uk <= 0.5 ? uk : 1 - uk;
    if (pt < TINY_P) pt = TINY_P;
    z[k] = m.tail(pt, uk > 0.5);
  }
}

/** z[k] = Q(Φ(g[k])): cópula gaussiana. */
function fromScore(m, g, z, H) {
  if (m.code === M_NORMAL) {
    const a = m.a, b = m.b;
    if (m.exp) for (let k = 0; k < H; k++) z[k] = Math.exp(a + b * g[k]);
    else for (let k = 0; k < H; k++) z[k] = a + b * g[k];
    return;
  }
  if (m.code === M_T) {
    const a = m.a, b = m.b, table = m.table, c = table.coef, nu = table.nu;
    for (let k = 0; k < H; k++) {
      const gk = g[k];
      const ag = gk < 0 ? -gk : gk;
      let val;
      if (ag < T_TABLE_G) {
        const s = ag * T_TABLE_INV_DG;
        const i = s | 0;
        const t = s - i;
        const o = 6 * i;
        val = c[o] + t * (c[o + 1] + t * (c[o + 2] + t * (c[o + 3] + t * (c[o + 4] + t * c[o + 5]))));
      } else {
        let pt = normCdf(-ag);
        if (pt < TINY_P) pt = TINY_P;
        val = -tInv(pt, nu);
      }
      z[k] = a + b * (gk < 0 ? -val : val);
    }
    return;
  }
  for (let k = 0; k < H; k++) {
    const gk = g[k];
    let pt = normCdf(gk < 0 ? gk : -gk);
    if (pt < TINY_P) pt = TINY_P;
    z[k] = m.tail(pt, gk > 0);
  }
}

/** z[k] = Q(T_ν(x[k])): cópula t con ν grados de libertad. */
function fromT(m, x, z, H, nu) {
  if (m.code === M_T && m.nu === nu) {
    const a = m.a, b = m.b;
    for (let k = 0; k < H; k++) z[k] = a + b * x[k];
    return;
  }
  for (let k = 0; k < H; k++) {
    const xk = x[k];
    let pt = tCdf(xk < 0 ? xk : -xk, nu);
    if (pt < TINY_P) pt = TINY_P;
    z[k] = m.tail(pt, xk > 0);
  }
}

function makeWork(plan) {
  const H = plan.H;
  const n = plan.dep.n;
  return {
    u: new Float64Array(H),
    u2: new Float64Array(H),
    g: new Float64Array(H),
    sw: new Float64Array(H),
    rows: new Int32Array(H),
    E: new Float64Array(Math.max(1, n) * H),      // normales independientes (fila por variable de `order`)
    Z: plan.vars.map((v) => (v.shocked ? new Float64Array(H) : null)),
  };
}

function pathShocks(plan, w, p) {
  const { seed, H, dep } = plan;
  const order = dep.order;
  const n = dep.n;
  if (dep.mode === D_INDEP) {
    for (let i = 0; i < n; i++) {
      const v = order[i];
      fillUniformSteps(w.u, seed, p, v.stream, H);
      fromUniform(v.marg, w.u, w.Z[v.index], H);
    }
    return;
  }
  if (dep.mode === D_HIST) {
    const rowsN = dep.rows;
    const rows = w.rows;
    fillUniformSteps(w.u, seed, p, STREAM.HIST_ROW, H);
    if (dep.block > 1) fillUniformSteps(w.u2, seed, p, STREAM.HIST_RESTART, H);
    const invBlock = 1 / dep.block;
    let r = 0;
    for (let k = 0; k < H; k++) {
      if (k === 0 || dep.block === 1 || w.u2[k] < invBlock) {
        r = Math.floor(w.u[k] * rowsN);
        if (r > rowsN - 1) r = rowsN - 1;
      } else {
        r = r + 1;
        if (r >= rowsN) r = 0;
      }
      rows[k] = r;
    }
    for (let i = 0; i < n; i++) {
      const v = order[i];
      const z = w.Z[v.index];
      const col = dep.cols[i];
      if (col) {
        for (let k = 0; k < H; k++) z[k] = col[rows[k]];
      } else {
        fillUniformSteps(w.u, seed, p, v.stream, H);
        fromUniform(v.marg, w.u, z, H);
      }
    }
    return;
  }
  // Cópulas gaussiana y t: normales independientes → correlacionadas con L.
  const E = w.E;
  for (let i = 0; i < n; i++) fillNormalSteps(E, seed, p, order[i].stream, H, 0, i * H);
  const L = dep.L;
  const g = w.g;
  if (dep.mode === D_T) {
    const nu = dep.nu;
    const half = 0.5 * nu;
    fillUniformSteps(w.u, seed, p, STREAM.T_MIX, H);
    for (let k = 0; k < H; k++) {
      const uk = w.u[k];
      const chi = uk <= 0.5 ? gammaInv(uk, half) : gammaInvQ(1 - uk, half);
      w.sw[k] = Math.sqrt(2 * chi / nu);
    }
  }
  for (let i = 0; i < n; i++) {
    const row = i * n;
    const l0 = L[row];
    for (let k = 0; k < H; k++) g[k] = l0 * E[k];
    for (let c = 1; c <= i; c++) {
      const lc = L[row + c];
      const off = c * H;
      for (let k = 0; k < H; k++) g[k] += lc * E[off + k];
    }
    const v = order[i];
    if (dep.mode === D_T) {
      const sw = w.sw;
      for (let k = 0; k < H; k++) g[k] = g[k] / sw[k];
      fromT(v.marg, g, w.Z[v.index], H, dep.nu);
    } else {
      fromScore(v.marg, g, w.Z[v.index], H);
    }
  }
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Recorrido de las variables
// ═════════════════════════════════════════════════════════════════════════════════════

function runDynamic(plan, v, z, p, out, off, w) {
  const H = plan.H;
  const { phi, center, volType, omega, alpha, beta, gamma, lambda, absZMean, sigma2, log: isLog } = v;
  const jump = v.jump;
  let d = v.d0;
  let s2 = v.s20;
  let uj = null;
  if (jump) {
    uj = w.u;
    fillUniformSteps(uj, plan.seed, p, v.stream + STREAM.JUMP_COUNT, H);
  }
  for (let k = 0; k < H; k++) {
    const zk = z[k];
    let e = Math.sqrt(s2) * zk;
    if (jump) {
      const nj = poissonQuantile(jump.table, uj[k]);
      let J = 0;
      if (nj > 0) {
        const zj = normInv(uniformAt(plan.seed, k, p, v.stream + STREAM.JUMP_SIZE));
        J = nj * jump.mu + Math.sqrt(nj) * jump.sigma * zj;
      }
      e = e + J - jump.comp;
    }
    d = phi * d + e;
    const x = center[k] + d;
    out[off + k] = isLog ? Math.exp(x) : x;
    switch (volType) {
      case V_CONST: s2 = sigma2; break;
      case V_EWMA: s2 = lambda * s2 + (1 - lambda) * (e * e); break;
      case V_GARCH: s2 = omega + alpha * (e * e) + beta * s2; break;
      case V_GJR: s2 = omega + (alpha + (e < 0 ? gamma : 0)) * (e * e) + beta * s2; break;
      default: s2 = Math.exp(omega + beta * Math.log(s2) + alpha * (Math.abs(zk) - absZMean) + gamma * zk); break;
    }
  }
}

function simulatePath(plan, w, p, outs, off) {
  pathShocks(plan, w, p);
  const H = plan.H;
  const vars = plan.vars;
  for (let j = 0; j < vars.length; j++) {
    const v = vars[j];
    const out = outs[j];
    switch (v.kind) {
      case K_DYN:
        runDynamic(plan, v, w.Z[j], p, out, off, w);
        break;
      case K_IID_STEP: {
        const z = w.Z[j];
        for (let k = 0; k < H; k++) out[off + k] = z[k];
        break;
      }
      case K_IID_PATH: {
        const u = uniformAt(plan.seed, 0, p, v.stream + STREAM.PER_PATH);
        let pt = u <= 0.5 ? u : 1 - u;
        if (pt < TINY_P) pt = TINY_P;
        const y = v.marg.tail(pt, u > 0.5);
        for (let k = 0; k < H; k++) out[off + k] = y;
        break;
      }
      default: {
        const vals = v.values;
        for (let k = 0; k < H; k++) out[off + k] = vals[k];
      }
    }
  }
}

/**
 * Genera las trayectorias pathStart … pathStart + pathCount − 1 de la receta.
 * @param {object} recipe receta (ARCHITECTURE.md §6)
 * @param {{ pathStart?: number, pathCount?: number }} [opts]
 * @returns {{ [variableId: string]: Float64Array }} por variable, pathCount·nSteps valores por filas
 */
export function simulate(recipe, { pathStart = 0, pathCount } = {}) {
  const plan = getPlan(recipe);
  const H = plan.H;
  const start = Math.trunc(pathStart) || 0;
  let count = pathCount;
  if (count === undefined || count === null) count = Math.max(0, (recipe.settings.nPaths | 0) - start);
  if (!Number.isInteger(count) || count < 0 || start < 0) throw new Error('simulate: pathStart y pathCount deben ser enteros ≥ 0');
  const out = {};
  const outs = plan.vars.map((v) => {
    const arr = new Float64Array(count * H);
    out[v.id] = arr;
    return arr;
  });
  const w = makeWork(plan);
  for (let i = 0; i < count; i++) simulatePath(plan, w, start + i, outs, i * H);
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Resumen de una simulación completa
// ═════════════════════════════════════════════════════════════════════════════════════

/** Senda central de una variable en unidades originales (mediana para las iid). */
function centerOriginal(v, H) {
  const out = new Float32Array(H);
  if (v.kind === 'dynamic') {
    for (let k = 0; k < H; k++) out[k] = v.transform === 'log' ? Math.exp(v.center[k]) : v.center[k];
  } else if (v.kind === 'det') {
    for (let k = 0; k < H; k++) out[k] = v.values[k];
  } else {
    out.fill(iidQuantile(v.iid, 0.5));
  }
  return out;
}

function cancelError() {
  const err = new Error('Simulación cancelada');
  err.cancelled = true;
  return err;
}

function isFiniteNumber(x) {
  return x === x && x !== Infinity && x !== -Infinity;
}

/**
 * Resume una simulación completa de la receta (todas las trayectorias, por bloques).
 *
 * @param {object} recipe
 * @param {object} [opts]
 * @param {(info: { done: number, total: number, fraction: number, value: number }) => void} [opts.onProgress]
 *        trayectorias hechas, total y fracción 0–1 (`value` es la misma fracción)
 * @param {() => boolean} [opts.shouldCancel]  si devuelve true se lanza un Error con `cancelled = true`
 * @param {() => (void|Promise<void>)} [opts.tick]  se espera entre bloques (para ceder el hilo)
 * @param {number} [opts.storeLimit=12e6]  nº máximo de valores (nPaths·nSteps·nVars) que se guardan enteros
 * @param {number} [opts.sampleCount=40]   trayectorias de muestra por variable
 * @param {number[]} [opts.percentiles=[1,5,10,25,50,75,90,95,99]]
 * @param {number} [opts.chunk]            trayectorias por bloque (por defecto ≈ 200 000 valores por bloque)
 * @param {() => number} [opts.now]        reloj en ms (por defecto performance.now si existe)
 * @returns {Promise<object>} SimulationSummary:
 *   { meta: { nPaths, nSteps, times, freq, seed, elapsedMs, stored, bandsMethod, bins, pilotPaths, samplePathIndex },
 *     variables: { [id]: { bands: { p, values: Float32Array[] }, mean, center, samplePaths, last, stored } } }
 *
 * Bandas de percentiles por paso:
 *   · Si todo cabe (nPaths·nSteps·nVars ≤ storeLimit) se guardan todas las trayectorias
 *     (`stored`, Float32Array por filas) y las bandas son percentiles exactos (tipo 7)
 *     sobre todas ellas: meta.bandsMethod = 'exact'.
 *   · Si no, `stored = null` y meta.bandsMethod = 'histogram': histograma por paso y
 *     variable con bordes adaptados a los datos. Las primeras `pilotPaths` trayectorias
 *     (piloto: las que sí cabrían, storeLimit/(nSteps·nVars)) fijan `bins` intervalos
 *     (hasta 1024; storeLimit/(4·nSteps·nVars) si la memoria aprieta) cuyos bordes son
 *     cuantiles del piloto equiespaciados en puntuación normal entre −3,3 y 3,3 (más
 *     resolución en las colas). De cada intervalo se guardan el nº de valores, el mínimo
 *     y el máximo. El percentil se obtiene localizando el intervalo que contiene su rango
 *     e interpolando linealmente entre el mínimo y el máximo de ese intervalo (o entre el
 *     máximo de uno y el mínimo del siguiente). Es exacto en los extremos de cada
 *     intervalo y para valores repetidos (variables discretas). Dentro de un intervalo el
 *     error es una fracción de su anchura. Medido frente a los percentiles exactos, en
 *     unidades del error típico de muestreo de Monte Carlo del propio percentil:
 *     30 000 × 90 × 7 (1024 intervalos) → 0,03 de media y 0,19 en el peor punto;
 *     2 000 × 2 160 × 7 (198 intervalos) → 0,06 de media y 0,53 en el peor punto.
 *     Es decir, siempre por debajo del ruido propio de la simulación.
 *   La media por paso es exacta en los dos casos (se acumula en doble precisión).
 */
export async function summarize(recipe, {
  onProgress, shouldCancel, tick, storeLimit = 12e6, sampleCount = 40,
  percentiles = [1, 5, 10, 25, 50, 75, 90, 95, 99], chunk, now,
} = {}) {
  const clock = now || (() => (globalThis.performance && globalThis.performance.now ? globalThis.performance.now() : 0));
  const t0 = clock();
  const plan = getPlan(recipe);
  const H = plan.H;
  const nPaths = recipe.settings.nPaths;
  if (!Number.isInteger(nPaths) || nPaths < 1) throw new Error('Receta: nPaths debe ser un entero ≥ 1');
  const vars = recipe.variables;
  const nVars = vars.length;
  const keep = nPaths * H * nVars <= storeLimit;
  const P = percentiles.length;

  const nSample = Math.max(0, Math.min(Math.floor(sampleCount), nPaths));
  const sampleIndex = new Int32Array(nSample);
  for (let i = 0; i < nSample; i++) sampleIndex[i] = Math.floor(i * nPaths / nSample);

  // Modo histograma: el piloto es tan grande como lo que se permitiría guardar (su memoria se
  // libera al fijar los bordes) y el histograma ocupa como mucho lo mismo (16 bytes por intervalo).
  let bins = 0;
  let pilotPaths = 0;
  if (!keep) {
    pilotPaths = Math.min(nPaths, Math.max(32, Math.floor(storeLimit / (H * nVars))));
    bins = Math.max(8, Math.min(1024, Math.floor(storeLimit / (4 * H * nVars)), pilotPaths));
  }

  const acc = vars.map((v) => ({
    id: v.id,
    sum: new Float64Array(H),
    cnt: new Float64Array(H),
    last: new Float64Array(nPaths),
    stored: keep ? new Float32Array(nPaths * H) : null,
    samplePaths: Array.from({ length: nSample }, () => new Float32Array(H)),
    pilot: keep ? null : new Float32Array(pilotPaths * H),
    hist: null,
  }));

  let per = Math.floor(chunk);
  if (!(per >= 1)) per = Math.max(1, Math.min(4096, Math.floor(200000 / (H * nVars))));

  let nextSample = 0;
  let done = 0;
  while (done < nPaths) {
    if (shouldCancel && shouldCancel()) throw cancelError();
    const limit = !keep && done < pilotPaths ? pilotPaths : nPaths;
    const count = Math.min(per, limit - done);
    const part = simulate(recipe, { pathStart: done, pathCount: count });
    let sEnd = nextSample;
    while (sEnd < nSample && sampleIndex[sEnd] < done + count) sEnd++;
    for (let j = 0; j < nVars; j++) {
      const a = acc[j];
      const x = part[a.id];
      const { sum, cnt } = a;
      for (let i = 0; i < count; i++) {
        const base = i * H;
        for (let k = 0; k < H; k++) {
          const val = x[base + k];
          if (isFiniteNumber(val)) { sum[k] += val; cnt[k] += 1; }
        }
        a.last[done + i] = x[base + H - 1];
      }
      for (let s = nextSample; s < sEnd; s++) {
        const row = sampleIndex[s] - done;
        a.samplePaths[s].set(x.subarray(row * H, (row + 1) * H));
      }
      if (keep) {
        a.stored.set(x, done * H);
      } else if (done < pilotPaths) {
        a.pilot.set(x, done * H);
        if (done + count === pilotPaths) {
          a.hist = makeHistogram(a.pilot, pilotPaths, H, bins);
          binValues(a.hist, a.pilot, pilotPaths);
          a.pilot = null;
        }
      } else {
        binValues(a.hist, x, count);
      }
    }
    nextSample = sEnd;
    done += count;
    if (onProgress) onProgress({ done, total: nPaths, fraction: done / nPaths, value: done / nPaths });
    if (tick) await tick();
  }
  if (shouldCancel && shouldCancel()) throw cancelError();

  const variables = {};
  const col = keep ? new Float32Array(nPaths) : null;
  for (let j = 0; j < nVars; j++) {
    const a = acc[j];
    const values = Array.from({ length: P }, () => new Float32Array(H));
    const mean = new Float32Array(H);
    for (let k = 0; k < H; k++) mean[k] = a.cnt[k] > 0 ? a.sum[k] / a.cnt[k] : NaN;
    if (keep) {
      for (let k = 0; k < H; k++) {
        let n = 0;
        for (let i = 0; i < nPaths; i++) {
          const val = a.stored[i * H + k];
          if (isFiniteNumber(val)) col[n++] = val;
        }
        const sorted = col.subarray(0, n).sort();
        for (let q = 0; q < P; q++) values[q][k] = quantile7(sorted, percentiles[q] / 100);
      }
    } else {
      for (let k = 0; k < H; k++) {
        for (let q = 0; q < P; q++) values[q][k] = histogramPercentile(a.hist, k, percentiles[q] / 100);
      }
    }
    variables[a.id] = {
      bands: { p: percentiles.slice(), values },
      mean,
      center: centerOriginal(vars[j], H),
      samplePaths: a.samplePaths,
      last: a.last,
      stored: a.stored,
    };
    if (tick) await tick();
  }
  return {
    meta: {
      nPaths, nSteps: H, times: recipe.settings.times, freq: recipe.settings.freq, seed: recipe.settings.seed,
      elapsedMs: clock() - t0,
      stored: keep,
      bandsMethod: keep ? 'exact' : 'histogram',
      bins,
      pilotPaths,
      samplePathIndex: Array.from(sampleIndex),
    },
    variables,
  };
}

/**
 * Histograma por paso con bordes en los cuantiles del bloque piloto.
 * Por paso: bins − 1 bordes interiores; intervalo de un valor = nº de bordes < valor.
 */
function makeHistogram(pilot, count, H, bins) {
  const nE = bins - 1;
  const hist = {
    H, bins, nE,
    edges: new Float32Array(H * nE),
    counts: new Uint32Array(H * bins),
    lo: new Float32Array(H * bins).fill(Infinity),
    hi: new Float32Array(H * bins).fill(-Infinity),
  };
  const probs = new Float64Array(nE);
  for (let i = 0; i < nE; i++) probs[i] = normCdf(-3.3 + 6.6 * (i + 1) / bins);
  const col = new Float32Array(count);
  for (let k = 0; k < H; k++) {
    let n = 0;
    for (let i = 0; i < count; i++) {
      const val = pilot[i * H + k];
      if (isFiniteNumber(val)) col[n++] = val;
    }
    const sorted = col.subarray(0, n).sort();
    const o = k * nE;
    for (let i = 0; i < nE; i++) hist.edges[o + i] = n > 0 ? quantile7(sorted, probs[i]) : 0;
  }
  return hist;
}

/** Cuenta `count` trayectorias (x por filas) en los intervalos de cada paso. */
function binValues(hist, x, count) {
  const { H, bins, nE, edges, counts, lo, hi } = hist;
  for (let i = 0; i < count; i++) {
    const base = i * H;
    for (let k = 0; k < H; k++) {
      const val = x[base + k];
      if (!isFiniteNumber(val)) continue;
      const o = k * nE;
      let a = 0, b = nE;                       // nº de bordes < val
      while (a < b) {
        const mid = (a + b) >> 1;
        if (edges[o + mid] < val) a = mid + 1; else b = mid;
      }
      const c = k * bins + a;
      counts[c]++;
      if (val < lo[c]) lo[c] = val;
      if (val > hi[c]) hi[c] = val;
    }
  }
}

/** Percentil del paso k: interpolación lineal (tipo 7) sobre los estadísticos de orden reconstruidos. */
function histogramPercentile(hist, k, q) {
  const { bins, counts, lo, hi } = hist;
  const o = k * bins;
  let n = 0;
  for (let i = 0; i < bins; i++) n += counts[o + i];
  if (n === 0) return NaN;
  const target = (n - 1) * q;                  // posición (0…n−1) entre los valores ordenados
  let cum = 0;
  for (let i = 0; i < bins; i++) {
    const c = counts[o + i];
    if (c === 0) continue;
    if (target < cum + c) {
      const m = target - cum;                  // posición dentro del intervalo: 0…c
      if (m <= c - 1) return c > 1 ? lo[o + i] + (m / (c - 1)) * (hi[o + i] - lo[o + i]) : lo[o + i];
      // entre el máximo de este intervalo y el mínimo del siguiente no vacío
      let nx = i + 1;
      while (nx < bins && counts[o + nx] === 0) nx++;
      const nextLo = nx < bins ? lo[o + nx] : hi[o + i];
      return hi[o + i] + (m - (c - 1)) * (nextLo - hi[o + i]);
    }
    cum += c;
  }
  // target = n − 1 exactamente: el máximo
  for (let i = bins - 1; i >= 0; i--) if (counts[o + i] > 0) return hi[o + i];
  return NaN;
}
