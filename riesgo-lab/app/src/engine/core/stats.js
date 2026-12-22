// Estadística descriptiva, dependencia temporal, correlaciones y estimación de densidades.
//
// Convenios
//   · Las entradas son ArrayLike<number> (Float64Array o number[]) y se SUPONEN FINITAS:
//     ninguna función filtra NaN/±Infinity (un NaN se propaga al resultado). Para limpiar
//     antes, `finiteOnly(x)`. Ninguna función modifica sus argumentos.
//   · Las salidas vectoriales son Float64Array; las matrices, number[][].
//   · Con datos insuficientes (serie vacía, n ≤ ddof, varianza nula…) se devuelve NaN, no
//     se lanza error. Solo se lanza Error (err.code = 'DIMENSION' | 'ARGUMENT') cuando los
//     argumentos son incoherentes (longitudes distintas, ventana no válida…).
//   · Módulo puro y sin dependencias (no importa ningún otro módulo del motor).
//
// ───────────────────────────── API pública ─────────────────────────────
//
// Limpieza y orden
//   finiteOnly(x) → Float64Array                    solo los valores finitos, en su orden
//   sortedCopy(x) → Float64Array                    copia ordenada ascendente
//   argsort(x) → Uint32Array                        índices que ordenan x (estable)
//
// Momentos
//   sum(x) → number                                 suma compensada (Neumaier)
//   mean(x) → number
//   variance(x, ddof = 1) → number
//   std(x, ddof = 1) → number
//   covariance(x, y, ddof = 1) → number
//   min(x) → number        max(x) → number
//   median(x) → number
//   mad(x, normalize = true) → number               mediana de |x − mediana| (×1,4826 si normalize)
//   skewness(x, adjusted = false) → number          g1 de Fisher-Pearson (= scipy.stats.skew);
//                                                   adjusted: G1 insesgado (Excel, pandas)
//   kurtosis(x, adjusted = false) → number          EXCESO de curtosis g2 (= scipy.stats.kurtosis);
//                                                   adjusted: G2 insesgado (Excel, pandas)
//   standardize(x, ddof = 1) → Float64Array         (x − media)/desviación
//   describe(x) → { n, mean, std, min, p1, p5, p25, median, p75, p95, p99, max, skew, kurt }
//                                                   std con ddof = 1; skew/kurt sin ajustar
//
// Cuantiles
//   quantile(sorted, p) → number                    `sorted` YA ORDENADO; p ∈ [0, 1];
//                                                   interpolación lineal (tipo 7 = numpy por defecto)
//   quantiles(x, ps) → Float64Array                 ordena una vez; x sin ordenar
//   ecdf(x) → { x: Float64Array (ordenado), p: Float64Array }      p[i] = (i+1)/n
//   ecdfAt(sorted, v) → number                      proporción de valores ≤ v
//
// Transformaciones de series
//   cumsum(x) → Float64Array
//   diff(x, lag = 1) → Float64Array                 x[t] − x[t−lag], longitud n − lag
//   logReturns(x) → Float64Array                    ln(x[t]/x[t−1]), longitud n − 1;
//                                                   NaN si x[t] o x[t−1] no es > 0
//   simpleReturns(x) → Float64Array                 x[t]/x[t−1] − 1, longitud n − 1;
//                                                   NaN si x[t−1] = 0
//
// Dependencia temporal
//   autocov(x, maxLag) → Float64Array(maxLag+1)     γ_k = (1/n)·Σ (x_t − x̄)(x_{t−k} − x̄)  (sesgada)
//   acf(x, maxLag) → Float64Array(maxLag+1)         γ_k/γ_0, acf[0] = 1
//                                                   (= statsmodels acf(adjusted=False))
//   pacf(x, maxLag) → Float64Array(maxLag+1)        Durbin-Levinson sobre la ACF sesgada,
//                                                   pacf[0] = 1 (= statsmodels pacf(method='ldb'))
//   pacfFromAcf(r) → Float64Array                   lo mismo a partir de una ACF (r[0] = 1)
//   ccf(x, y, maxLag) → { lags: Int32Array, values: Float64Array }   longitud 2·maxLag+1
//        values[i] = corr(x_{t+k}, y_t) con k = lags[i] = i − maxLag (normalización sesgada).
//        k > 0: y va por delante (y_t se relaciona con x k periodos después); k < 0: x va
//        por delante. Igual que ccf(x, y) de R y que statsmodels ccf(x, y, adjusted=False)[k]
//        para k ≥ 0.
//
// Correlación
//   rank(x) → Float64Array                          rangos 1…n, media en los empates
//   pearson(x, y) → number
//   spearman(x, y) → number                         Pearson de los rangos
//   kendall(x, y) → number                          tau-b (con empates), O(n log n)
//   corrMatrix(columns, method = 'pearson') → number[][]     method: 'pearson'|'spearman'|'kendall'
//   covMatrix(columns, ddof = 1) → number[][]
//
// Histograma y densidad
//   histogram(x, { bins = 'auto', range, maxBins = 200 } = {})
//        → { edges: Float64Array(nb+1), counts: Float64Array(nb), density: Float64Array(nb),
//            centers: Float64Array(nb), binWidth, n }
//        bins: número | 'auto' | 'fd' | 'sturges' | 'sqrt' | 'scott' | 'rice' (reglas de numpy;
//        las automáticas se limitan a maxBins). Intervalos [a, b) salvo el último, [a, b].
//        range = [lo, hi]: los valores de fuera se ignoran. n = valores contados.
//   kde(x, { points = 200, bw = 'silverman', range, method = 'auto' } = {})
//        → { x: Float64Array(points), y: Float64Array(points), bw: number }
//        Núcleo gaussiano. bw: número | 'silverman' (0,9·min(σ, IQR/1,349)·n^(−1/5)) | 'scott'
//        (1,059·…). range por defecto [min − 3·bw, max + 3·bw]. method: 'exact' | 'binned'
//        (agrupación lineal, error relativo ~1e-4) | 'auto' (exacto si n·points ≤ 5e5).
//
// Ventanas móviles (O(n); salida de longitud n con NaN en las w−1 primeras posiciones;
// out[i] resume x[i−w+1 … i] y solo depende de esos w valores: un pico o un salto de nivel
// deja de influir en cuanto sale de la ventana)
//   rollingMean(x, w) → Float64Array
//   rollingStd(x, w, ddof = 1) → Float64Array       0 exacto si la ventana es constante
//   rollingCorr(x, y, w) → Float64Array             NaN si alguna ventana tiene varianza nula
//   ewmaVariance(x, lambda = 0.94, { init = 'mean', demean = false } = {}) → Float64Array(n)
//        Recursión de RiskMetrics sobre los cuadrados SIN centrar (demean: true resta antes
//        la media muestral): out[t] = λ·out[t−1] + (1−λ)·x²[t−1]; out[t] es la varianza
//        prevista para t con la información hasta t−1. out[0] = init: 'mean' (media de x²
//        de toda la muestra), 'first' (x²[0]) o un número.
//
// ────────────────────────────────────────────────────────────────────────

// Umbral relativo (como scipy) para considerar nula la varianza frente a la media.
const RESOLUTION = 1e-15;

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function sameLength(x, y, name) {
  if (x.length !== y.length) throw fail('DIMENSION', `${name}: las series deben tener la misma longitud`);
  return x.length;
}

function checkWindow(w, name) {
  if (!Number.isInteger(w) || w < 1) throw fail('ARGUMENT', `${name}: la ventana debe ser un entero ≥ 1`);
}

function checkLag(k, name) {
  if (!Number.isInteger(k) || k < 0) throw fail('ARGUMENT', `${name}: el retardo debe ser un entero ≥ 0`);
}

// ─────────────────────────── Limpieza y orden ───────────────────────────

/** Devuelve solo los valores finitos de `x` (sin NaN ni ±Infinity), en su orden. */
export function finiteOnly(x) {
  const n = x.length;
  let m = 0;
  for (let i = 0; i < n; i++) if (Number.isFinite(x[i])) m++;
  const out = new Float64Array(m);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    if (Number.isFinite(v)) out[j++] = v;
  }
  return out;
}

/** Copia ordenada ascendente. */
export function sortedCopy(x) {
  return Float64Array.from(x).sort();
}

/** Índices que ordenan `x` de menor a mayor (los empates conservan su orden). */
export function argsort(x) {
  const n = x.length;
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  idx.sort((a, b) => x[a] - x[b] || a - b);
  return idx;
}

/** Nº de elementos de `sorted` estrictamente menores que v. */
function countLess(sorted, v) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Nº de elementos de `sorted` menores o iguales que v. */
function countLessEq(sorted, v) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// ─────────────────────────────── Momentos ───────────────────────────────

/** Suma compensada (Neumaier): error independiente de la longitud. */
export function sum(x) {
  let s = 0;
  let c = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const t = s + v;
    if (Math.abs(s) >= Math.abs(v)) c += (s - t) + v; else c += (v - t) + s;
    s = t;
  }
  return s + c;
}

/** Media aritmética (NaN si la serie está vacía). */
export function mean(x) {
  return x.length ? sum(x) / x.length : NaN;
}

/**
 * Varianza. ddof = 1: muestral (divide entre n−1); ddof = 0: poblacional.
 * NaN si n ≤ ddof.
 */
export function variance(x, ddof = 1) {
  const n = x.length;
  if (n - ddof <= 0) return NaN;
  const m = mean(x);
  let ss = 0;
  let comp = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i] - m;
    ss += d * d;
    comp += d;
  }
  return (ss - (comp * comp) / n) / (n - ddof);
}

/** Desviación típica (ver `variance`). */
export function std(x, ddof = 1) {
  return Math.sqrt(variance(x, ddof));
}

/** Covarianza entre dos series de la misma longitud. */
export function covariance(x, y, ddof = 1) {
  const n = sameLength(x, y, 'covariance');
  if (n - ddof <= 0) return NaN;
  const mx = mean(x);
  const my = mean(y);
  let s = 0;
  for (let i = 0; i < n; i++) s += (x[i] - mx) * (y[i] - my);
  return s / (n - ddof);
}

/** Mínimo (NaN si la serie está vacía). */
export function min(x) {
  const n = x.length;
  if (n === 0) return NaN;
  let m = x[0];
  for (let i = 1; i < n; i++) if (x[i] < m) m = x[i];
  return m;
}

/** Máximo (NaN si la serie está vacía). */
export function max(x) {
  const n = x.length;
  if (n === 0) return NaN;
  let m = x[0];
  for (let i = 1; i < n; i++) if (x[i] > m) m = x[i];
  return m;
}

function medianSorted(s) {
  const n = s.length;
  if (n === 0) return NaN;
  const h = n >> 1;
  return n % 2 ? s[h] : 0.5 * (s[h - 1] + s[h]);
}

/** Mediana. */
export function median(x) {
  return medianSorted(sortedCopy(x));
}

/**
 * Desviación absoluta mediana: mediana(|x − mediana(x)|).
 * Con normalize = true se multiplica por 1,4826 para que estime σ bajo normalidad.
 */
export function mad(x, normalize = true) {
  const n = x.length;
  if (n === 0) return NaN;
  const med = median(x);
  const dev = new Float64Array(n);
  for (let i = 0; i < n; i++) dev[i] = Math.abs(x[i] - med);
  const m = medianSorted(dev.sort());
  return normalize ? 1.482602218505602 * m : m;
}

/** Momentos centrales m2, m3, m4 (dividiendo entre n) y la media. */
function centralMoments(x) {
  const n = x.length;
  const m = mean(x);
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i] - m;
    const d2 = d * d;
    s2 += d2;
    s3 += d2 * d;
    s4 += d2 * d2;
  }
  return { n, m, m2: s2 / n, m3: s3 / n, m4: s4 / n };
}

/**
 * Asimetría. Por defecto g1 = m3/m2^1.5 (Fisher-Pearson, igual que scipy.stats.skew).
 * adjusted = true: G1 = g1·√(n(n−1))/(n−2) (la de Excel y pandas; requiere n ≥ 3).
 * NaN si la serie es constante o está vacía.
 */
export function skewness(x, adjusted = false) {
  const { n, m, m2, m3 } = centralMoments(x);
  if (n === 0 || !(m2 > (RESOLUTION * m) * (RESOLUTION * m))) return NaN;
  const g1 = m3 / Math.pow(m2, 1.5);
  if (!adjusted) return g1;
  return n > 2 ? (g1 * Math.sqrt(n * (n - 1))) / (n - 2) : NaN;
}

/**
 * Exceso de curtosis. Por defecto g2 = m4/m2² − 3 (igual que scipy.stats.kurtosis).
 * adjusted = true: G2 = (n−1)/((n−2)(n−3))·((n+1)·g2 + 6) (Excel y pandas; requiere n ≥ 4).
 * NaN si la serie es constante o está vacía.
 */
export function kurtosis(x, adjusted = false) {
  const { n, m, m2, m4 } = centralMoments(x);
  if (n === 0 || !(m2 > (RESOLUTION * m) * (RESOLUTION * m))) return NaN;
  const g2 = m4 / (m2 * m2) - 3;
  if (!adjusted) return g2;
  return n > 3 ? ((n - 1) / ((n - 2) * (n - 3))) * ((n + 1) * g2 + 6) : NaN;
}

/** Puntuaciones z: (x − media)/desviación típica (ddof = 1 por defecto). */
export function standardize(x, ddof = 1) {
  const n = x.length;
  const out = new Float64Array(n);
  const m = mean(x);
  const s = std(x, ddof);
  for (let i = 0; i < n; i++) out[i] = (x[i] - m) / s;
  return out;
}

// ─────────────────────────────── Cuantiles ───────────────────────────────

/**
 * Cuantil de una muestra YA ORDENADA, con interpolación lineal (tipo 7 de Hyndman-Fan,
 * el método por defecto de numpy.quantile y de Excel PERCENTIL.INC).
 * @param {ArrayLike<number>} sorted muestra ordenada ascendente
 * @param {number} p probabilidad en [0, 1]
 * @returns {number} NaN si la muestra está vacía o p está fuera de [0, 1]
 */
export function quantile(sorted, p) {
  const n = sorted.length;
  if (n === 0 || !(p >= 0 && p <= 1)) return NaN;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  if (lo >= n - 1) return sorted[n - 1];
  const g = h - lo;
  const a = sorted[lo];
  const b = sorted[lo + 1];
  // Misma fórmula que numpy (simétrica respecto a los extremos).
  return g >= 0.5 ? b - (b - a) * (1 - g) : a + (b - a) * g;
}

/**
 * Varios cuantiles de una muestra sin ordenar (se ordena una sola vez).
 * @param {ArrayLike<number>} x
 * @param {ArrayLike<number>} ps probabilidades en [0, 1]
 * @returns {Float64Array}
 */
export function quantiles(x, ps) {
  const s = sortedCopy(x);
  const out = new Float64Array(ps.length);
  for (let i = 0; i < ps.length; i++) out[i] = quantile(s, ps[i]);
  return out;
}

/**
 * Función de distribución empírica.
 * @returns {{ x: Float64Array, p: Float64Array }} x ordenado; p[i] = (i+1)/n
 */
export function ecdf(x) {
  const s = sortedCopy(x);
  const n = s.length;
  const p = new Float64Array(n);
  for (let i = 0; i < n; i++) p[i] = (i + 1) / n;
  return { x: s, p };
}

/** Proporción de valores de una muestra YA ORDENADA que son ≤ v. */
export function ecdfAt(sorted, v) {
  const n = sorted.length;
  return n ? countLessEq(sorted, v) / n : NaN;
}

// ───────────────────── Transformaciones de series ─────────────────────

/** Suma acumulada. */
export function cumsum(x) {
  const n = x.length;
  const out = new Float64Array(n);
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += x[i];
    out[i] = s;
  }
  return out;
}

/** Diferencias x[t] − x[t−lag]; longitud n − lag (vacío si n ≤ lag). */
export function diff(x, lag = 1) {
  if (!Number.isInteger(lag) || lag < 1) throw fail('ARGUMENT', 'diff: el retardo debe ser un entero ≥ 1');
  const n = x.length;
  const out = new Float64Array(Math.max(0, n - lag));
  for (let i = lag; i < n; i++) out[i - lag] = x[i] - x[i - lag];
  return out;
}

/**
 * Rendimientos logarítmicos ln(x[t]/x[t−1]); longitud n − 1.
 * Donde x[t] o x[t−1] no es estrictamente positivo el resultado es NaN (el logaritmo
 * no existe: precios nulos o negativos).
 */
export function logReturns(x) {
  const n = x.length;
  const out = new Float64Array(Math.max(0, n - 1));
  for (let i = 1; i < n; i++) {
    const a = x[i - 1];
    const b = x[i];
    out[i - 1] = a > 0 && b > 0 ? Math.log(b / a) : NaN;
  }
  return out;
}

/** Rendimientos simples x[t]/x[t−1] − 1; longitud n − 1. NaN donde x[t−1] = 0. */
export function simpleReturns(x) {
  const n = x.length;
  const out = new Float64Array(Math.max(0, n - 1));
  for (let i = 1; i < n; i++) {
    const a = x[i - 1];
    out[i - 1] = a !== 0 ? x[i] / a - 1 : NaN;
  }
  return out;
}

// ───────────────────────── Dependencia temporal ─────────────────────────

/**
 * Autocovarianzas γ_0…γ_maxLag con normalización sesgada (divide entre n):
 * γ_k = (1/n)·Σ_{t=k}^{n−1} (x_t − x̄)(x_{t−k} − x̄). Para k ≥ n vale 0.
 * @returns {Float64Array} longitud maxLag + 1
 */
export function autocov(x, maxLag) {
  checkLag(maxLag, 'autocov');
  const n = x.length;
  const out = new Float64Array(maxLag + 1);
  if (n === 0) return out.fill(NaN);
  const m = mean(x);
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) d[i] = x[i] - m;
  const top = Math.min(maxLag, n - 1);
  for (let k = 0; k <= top; k++) {
    let s = 0;
    for (let t = k; t < n; t++) s += d[t] * d[t - k];
    out[k] = s / n;
  }
  return out;
}

/**
 * Función de autocorrelación r_0…r_maxLag (r_0 = 1) con normalización sesgada.
 * Coincide con statsmodels `acf(x, nlags=maxLag, adjusted=False)`.
 * Las bandas aproximadas al 95 % bajo ruido blanco son ±1,96/√n.
 * @returns {Float64Array} longitud maxLag + 1
 */
export function acf(x, maxLag) {
  const g = autocov(x, maxLag);
  const g0 = g[0];
  for (let k = 1; k < g.length; k++) g[k] = g0 > 0 ? g[k] / g0 : NaN;
  g[0] = 1;
  return g;
}

/**
 * Autocorrelación parcial a partir de una ACF (r[0] = 1) con la recursión de
 * Durbin-Levinson. Devuelve un vector de la misma longitud con out[0] = 1.
 */
export function pacfFromAcf(r) {
  const K = r.length - 1;
  const out = new Float64Array(K + 1);
  if (K < 0) return out;
  out[0] = 1;
  let phi = new Float64Array(K + 1);
  let prev = new Float64Array(K + 1);
  let v = 1; // varianza del error de predicción (en unidades de γ_0)
  for (let k = 1; k <= K; k++) {
    let num = r[k];
    for (let j = 1; j < k; j++) num -= prev[j] * r[k - j];
    const a = v > 0 ? num / v : NaN;
    phi[k] = a;
    for (let j = 1; j < k; j++) phi[j] = prev[j] - a * prev[k - j];
    v *= 1 - a * a;
    out[k] = a;
    const t = prev; prev = phi; phi = t;
  }
  return out;
}

/**
 * Función de autocorrelación parcial (Durbin-Levinson sobre la ACF sesgada); pacf[0] = 1.
 * Coincide con statsmodels `pacf(x, nlags=maxLag, method='ldb')`.
 * @returns {Float64Array} longitud maxLag + 1
 */
export function pacf(x, maxLag) {
  return pacfFromAcf(acf(x, maxLag));
}

/**
 * Correlación cruzada para los retardos −maxLag…maxLag.
 *
 * values[i] = (1/n)·Σ_t (x_{t+k} − x̄)(y_t − ȳ) / (s_x·s_y), con k = lags[i] = i − maxLag
 * y s las desviaciones típicas poblacionales (normalización sesgada, como `acf`).
 *
 * Orientación: values en k mide la relación entre y en t y x en t+k.
 *   · k > 0 → y va por delante: lo que hace y hoy se refleja en x dentro de k periodos.
 *   · k < 0 → x va por delante.
 *   · k = 0 → correlación de Pearson contemporánea.
 * Igual que `ccf(x, y)` de R y que statsmodels `ccf(x, y, adjusted=False)[k]` para k ≥ 0
 * (los k negativos equivalen a statsmodels `ccf(y, x, adjusted=False)[−k]`).
 *
 * @returns {{ lags: Int32Array, values: Float64Array }} ambos de longitud 2·maxLag + 1
 */
export function ccf(x, y, maxLag) {
  checkLag(maxLag, 'ccf');
  const n = sameLength(x, y, 'ccf');
  const len = 2 * maxLag + 1;
  const lags = new Int32Array(len);
  const values = new Float64Array(len);
  for (let i = 0; i < len; i++) lags[i] = i - maxLag;
  if (n === 0) {
    values.fill(NaN);
    return { lags, values };
  }
  const mx = mean(x);
  const my = mean(y);
  const dx = new Float64Array(n);
  const dy = new Float64Array(n);
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    dx[i] = x[i] - mx;
    dy[i] = y[i] - my;
    sxx += dx[i] * dx[i];
    syy += dy[i] * dy[i];
  }
  const denom = Math.sqrt(sxx * syy);
  for (let i = 0; i < len; i++) {
    const k = lags[i];
    const t0 = Math.max(0, -k);
    const t1 = Math.min(n, n - k);
    let s = 0;
    for (let t = t0; t < t1; t++) s += dx[t + k] * dy[t];
    values[i] = denom > 0 ? s / denom : NaN;
  }
  return { lags, values };
}

// ─────────────────────────────── Correlación ───────────────────────────────

/**
 * Rangos 1…n; los empates reciben el rango medio (como scipy.stats.rankdata).
 * @returns {Float64Array}
 */
export function rank(x) {
  const n = x.length;
  const s = sortedCopy(x);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = x[i];
    out[i] = 0.5 * (countLess(s, v) + countLessEq(s, v) + 1);
  }
  return out;
}

/** Correlación lineal de Pearson. NaN si alguna serie es constante o n < 2. */
export function pearson(x, y) {
  const n = sameLength(x, y, 'pearson');
  if (n < 2) return NaN;
  const mx = mean(x);
  const my = mean(y);
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i] - mx;
    const b = y[i] - my;
    sxx += a * a;
    syy += b * b;
    sxy += a * b;
  }
  const denom = Math.sqrt(sxx * syy);
  if (!(denom > 0)) return NaN;
  const r = sxy / denom;
  return r > 1 ? 1 : r < -1 ? -1 : r;
}

/** Correlación de rangos de Spearman (Pearson de los rangos medios; admite empates). */
export function spearman(x, y) {
  sameLength(x, y, 'spearman');
  return pearson(rank(x), rank(y));
}

/** Rangos densos 0…m−1 (m = nº de valores distintos). */
function denseRank(x) {
  const n = x.length;
  const s = sortedCopy(x);
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (i === 0 || s[i] !== s[i - 1]) s[m++] = s[i];
  }
  const u = s.subarray(0, m);
  const r = new Int32Array(n);
  for (let i = 0; i < n; i++) r[i] = countLess(u, x[i]);
  return { r, m };
}

/** Nº de inversiones (pares i < j con a[i] > a[j]) por mezcla ascendente. Modifica `a`. */
function countInversions(a) {
  const n = a.length;
  let src = a;
  let dst = new Int32Array(n);
  let inv = 0;
  for (let width = 1; width < n; width *= 2) {
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = Math.min(lo + width, n);
      const hi = Math.min(lo + 2 * width, n);
      let i = lo;
      let j = mid;
      let k = lo;
      while (i < mid && j < hi) {
        if (src[i] <= src[j]) {
          dst[k++] = src[i++];
        } else {
          dst[k++] = src[j++];
          inv += mid - i;
        }
      }
      while (i < mid) dst[k++] = src[i++];
      while (j < hi) dst[k++] = src[j++];
    }
    const t = src; src = dst; dst = t;
  }
  return inv;
}

/** tau-b de Kendall a partir de rangos densos (algoritmo de Knight). */
function kendallDense(rx, mx, ry, my) {
  const n = rx.length;
  if (n < 2) return NaN;
  // Clave entera exacta (< 2^53 mientras n < ~9e7): ordenar por x y, a igualdad, por y.
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i++) keys[i] = rx[i] * my + ry[i];
  keys.sort();
  const seq = new Int32Array(n);
  const countY = new Float64Array(my);
  let tiesX = 0; // pares empatados en x
  let tiesXY = 0; // pares empatados en x e y
  let runX = 1;
  let runXY = 1;
  let prevX = -1;
  let prevKey = -1;
  for (let i = 0; i < n; i++) {
    const key = keys[i];
    const gx = Math.floor(key / my);
    const gy = key - gx * my;
    seq[i] = gy;
    countY[gy]++;
    if (i > 0) {
      if (gx === prevX) runX++; else { tiesX += (runX * (runX - 1)) / 2; runX = 1; }
      if (key === prevKey) runXY++; else { tiesXY += (runXY * (runXY - 1)) / 2; runXY = 1; }
    }
    prevX = gx;
    prevKey = key;
  }
  tiesX += (runX * (runX - 1)) / 2;
  tiesXY += (runXY * (runXY - 1)) / 2;
  let tiesY = 0;
  for (let g = 0; g < my; g++) tiesY += (countY[g] * (countY[g] - 1)) / 2;
  const discordant = countInversions(seq);
  const total = (n * (n - 1)) / 2;
  const denom = Math.sqrt((total - tiesX) * (total - tiesY));
  if (!(denom > 0)) return NaN;
  const tau = (total - tiesX - tiesY + tiesXY - 2 * discordant) / denom;
  return tau > 1 ? 1 : tau < -1 ? -1 : tau;
}

/**
 * tau-b de Kendall (corrige empates; igual que scipy.stats.kendalltau por defecto).
 * Algoritmo de Knight, O(n log n): válido para decenas de miles de observaciones.
 * NaN si alguna serie es constante o n < 2.
 */
export function kendall(x, y) {
  sameLength(x, y, 'kendall');
  const a = denseRank(x);
  const b = denseRank(y);
  return kendallDense(a.r, a.m, b.r, b.m);
}

function checkColumns(columns, name) {
  const k = columns.length;
  const n = k ? columns[0].length : 0;
  for (let j = 1; j < k; j++) {
    if (columns[j].length !== n) throw fail('DIMENSION', `${name}: todas las columnas deben tener la misma longitud`);
  }
  return n;
}

/** Columnas centradas y de norma 1 (NaN si la columna es constante). */
function unitColumns(columns, n) {
  return columns.map((c) => {
    const m = mean(c);
    const out = new Float64Array(n);
    let ss = 0;
    for (let i = 0; i < n; i++) {
      out[i] = c[i] - m;
      ss += out[i] * out[i];
    }
    const s = ss > 0 ? 1 / Math.sqrt(ss) : NaN;
    for (let i = 0; i < n; i++) out[i] *= s;
    return out;
  });
}

/**
 * Matriz de correlaciones entre columnas (todas de la misma longitud, ya alineadas).
 * La diagonal es 1; si una columna es constante, sus correlaciones son NaN.
 * @param {ArrayLike<number>[]} columns
 * @param {'pearson'|'spearman'|'kendall'} [method]
 * @returns {number[][]}
 */
export function corrMatrix(columns, method = 'pearson') {
  const k = columns.length;
  const n = checkColumns(columns, 'corrMatrix');
  const R = new Array(k);
  for (let i = 0; i < k; i++) {
    R[i] = new Array(k).fill(0);
    R[i][i] = 1;
  }
  if (method === 'kendall') {
    const dr = columns.map((c) => denseRank(c));
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < i; j++) {
        const t = kendallDense(dr[i].r, dr[i].m, dr[j].r, dr[j].m);
        R[i][j] = t;
        R[j][i] = t;
      }
    }
    return R;
  }
  if (method !== 'pearson' && method !== 'spearman') {
    throw fail('ARGUMENT', `corrMatrix: método desconocido "${method}"`);
  }
  const base = method === 'spearman' ? columns.map((c) => rank(c)) : columns;
  const U = unitColumns(base, n);
  for (let i = 0; i < k; i++) {
    const ui = U[i];
    for (let j = 0; j < i; j++) {
      const uj = U[j];
      let s = 0;
      for (let t = 0; t < n; t++) s += ui[t] * uj[t];
      if (s > 1) s = 1; else if (s < -1) s = -1;
      R[i][j] = s;
      R[j][i] = s;
    }
  }
  return R;
}

/**
 * Matriz de covarianzas entre columnas (ddof = 1: muestral).
 * @param {ArrayLike<number>[]} columns
 * @returns {number[][]}
 */
export function covMatrix(columns, ddof = 1) {
  const k = columns.length;
  const n = checkColumns(columns, 'covMatrix');
  const C = new Array(k);
  for (let i = 0; i < k; i++) C[i] = new Array(k).fill(NaN);
  if (n - ddof <= 0) return C;
  const D = columns.map((c) => {
    const m = mean(c);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = c[i] - m;
    return out;
  });
  for (let i = 0; i < k; i++) {
    const di = D[i];
    for (let j = 0; j <= i; j++) {
      const dj = D[j];
      let s = 0;
      for (let t = 0; t < n; t++) s += di[t] * dj[t];
      const v = s / (n - ddof);
      C[i][j] = v;
      C[j][i] = v;
    }
  }
  return C;
}

// ───────────────────────── Histograma y densidad ─────────────────────────

/** Ancho de intervalo según las reglas de numpy (sobre los datos ya recortados al rango). */
function binWidthRule(rule, data) {
  const n = data.length;
  const s = sortedCopy(data);
  const ptp = s[n - 1] - s[0];
  const sturges = () => ptp / (Math.log2(n) + 1);
  const fd = () => 2 * (quantile(s, 0.75) - quantile(s, 0.25)) * Math.pow(n, -1 / 3);
  const sqrt = () => ptp / Math.sqrt(n);
  switch (rule) {
    case 'sturges': return sturges();
    case 'fd': return fd();
    case 'sqrt': return sqrt();
    case 'rice': return ptp / (2 * Math.cbrt(n));
    case 'scott': return Math.cbrt((24 * Math.sqrt(Math.PI)) / n) * std(data, 0);
    case 'auto': return Math.min(Math.max(fd(), sqrt() / 2), sturges());
    default: throw fail('ARGUMENT', `histogram: regla de intervalos desconocida "${rule}"`);
  }
}

/**
 * Histograma de intervalos iguales (mismos resultados que numpy.histogram).
 *
 * @param {ArrayLike<number>} x
 * @param {{ bins?: number|'auto'|'fd'|'sturges'|'sqrt'|'scott'|'rice',
 *           range?: [number, number], maxBins?: number }} [opts]
 *   · bins numérico: nº de intervalos (no se limita). Regla: 'auto' = el menor ancho entre
 *     Sturges y Freedman-Diaconis (este último acotado a la mitad del de la raíz), como
 *     numpy ≥ 2; el nº de intervalos resultante se limita a maxBins (200).
 *   · range: [lo, hi]; por defecto [mín, máx]. Los valores de fuera se ignoran. Si
 *     lo = hi se usa [lo − 0,5, hi + 0,5].
 * @returns {{ edges: Float64Array, counts: Float64Array, density: Float64Array,
 *             centers: Float64Array, binWidth: number, n: number }}
 *   Intervalos [edges[i], edges[i+1]) salvo el último, que incluye su extremo derecho.
 *   density = counts/(n·binWidth) integra 1; n = nº de valores contados.
 */
export function histogram(x, { bins = 'auto', range, maxBins = 200 } = {}) {
  const total = x.length;
  let lo;
  let hi;
  let data = x;
  if (range) {
    lo = range[0];
    hi = range[1];
    if (!(Number.isFinite(lo) && Number.isFinite(hi)) || lo > hi) {
      throw fail('ARGUMENT', 'histogram: rango no válido');
    }
    let keep = 0;
    for (let i = 0; i < total; i++) if (x[i] >= lo && x[i] <= hi) keep++;
    if (keep !== total) {
      data = new Float64Array(keep);
      let j = 0;
      for (let i = 0; i < total; i++) if (x[i] >= lo && x[i] <= hi) data[j++] = x[i];
    }
  } else if (total === 0) {
    lo = 0;
    hi = 1;
  } else {
    lo = min(x);
    hi = max(x);
  }
  if (lo === hi) {
    lo -= 0.5;
    hi += 0.5;
  }
  const n = data.length;
  let nb;
  if (typeof bins === 'number') {
    if (!(bins >= 1)) throw fail('ARGUMENT', 'histogram: el nº de intervalos debe ser ≥ 1');
    nb = Math.floor(bins);
  } else if (n === 0) {
    nb = 1;
  } else {
    const width = binWidthRule(bins, data);
    nb = width > 0 ? Math.ceil((hi - lo) / width) : 1;
    if (!(nb >= 1)) nb = 1;
    if (nb > maxBins) nb = maxBins;
  }
  const edges = new Float64Array(nb + 1);
  const step = (hi - lo) / nb;
  for (let i = 0; i < nb; i++) edges[i] = lo + i * step;
  edges[nb] = hi;
  const counts = new Float64Array(nb);
  const span = hi - lo;
  for (let i = 0; i < n; i++) {
    const v = data[i];
    let idx = Math.floor(((v - lo) / span) * nb);
    if (idx >= nb) idx = nb - 1;
    if (v < edges[idx]) idx--;
    else if (idx !== nb - 1 && v >= edges[idx + 1]) idx++;
    counts[idx]++;
  }
  const density = new Float64Array(nb);
  const centers = new Float64Array(nb);
  for (let i = 0; i < nb; i++) {
    const w = edges[i + 1] - edges[i];
    density[i] = n > 0 ? counts[i] / (n * w) : 0;
    centers[i] = 0.5 * (edges[i] + edges[i + 1]);
  }
  return { edges, counts, density, centers, binWidth: step, n };
}

/** Ancho de banda de regla práctica: factor·min(σ, IQR/1,349)·n^(−1/5). */
function ruleOfThumbBandwidth(x, factor) {
  const n = x.length;
  const s = sortedCopy(x);
  const sd = std(x, 1);
  const iqr = (quantile(s, 0.75) - quantile(s, 0.25)) / 1.349;
  let a = iqr > 0 ? Math.min(sd, iqr) : sd;
  if (!(a > 0)) a = Math.abs(s[0]) > 0 ? Math.abs(s[0]) : 1; // serie constante o n = 1
  return factor * a * Math.pow(n, -0.2);
}

const INV_SQRT_2PI = 0.3989422804014327;

/**
 * Estimación de densidad por núcleo gaussiano en una rejilla regular.
 *
 * @param {ArrayLike<number>} x muestra
 * @param {{ points?: number, bw?: number|'silverman'|'scott', range?: [number, number],
 *           method?: 'auto'|'exact'|'binned' }} [opts]
 *   · bw 'silverman' (por defecto): 0,9·min(σ, IQR/1,349)·n^(−1/5), la regla práctica de
 *     Silverman (1986), robusta a colas pesadas (= statsmodels bw_silverman, R bw.nrd0).
 *     'scott': 1,059·min(σ, IQR/1,349)·n^(−1/5) (= statsmodels bw_scott). Número: se usa tal cual.
 *   · range: [lo, hi] de la rejilla; por defecto [mín − 3·bw, máx + 3·bw].
 *   · method: 'exact' suma los n núcleos en cada punto (O(n·points)); 'binned' reparte
 *     antes la muestra en una rejilla fina (agrupación lineal, paso bw/64), con error
 *     relativo ~1e-4 y coste O(n); 'auto' usa 'exact' si n·points ≤ 5e5.
 * @returns {{ x: Float64Array, y: Float64Array, bw: number }} y integra ≈ 1 sobre la recta
 */
export function kde(x, { points = 200, bw = 'silverman', range, method = 'auto' } = {}) {
  const n = x.length;
  if (!Number.isInteger(points) || points < 2) throw fail('ARGUMENT', 'kde: points debe ser un entero ≥ 2');
  const gx = new Float64Array(points);
  const gy = new Float64Array(points);
  if (n === 0) {
    gx.fill(NaN);
    gy.fill(NaN);
    return { x: gx, y: gy, bw: NaN };
  }
  let h;
  if (typeof bw === 'number') h = bw;
  else if (bw === 'silverman') h = ruleOfThumbBandwidth(x, 0.9);
  else if (bw === 'scott') h = ruleOfThumbBandwidth(x, 1.059);
  else throw fail('ARGUMENT', `kde: ancho de banda desconocido "${bw}"`);
  if (!(h > 0) || !Number.isFinite(h)) throw fail('ARGUMENT', 'kde: el ancho de banda debe ser positivo');

  const dmin = min(x);
  const dmax = max(x);
  let lo;
  let hi;
  if (range) {
    lo = range[0];
    hi = range[1];
    if (!(Number.isFinite(lo) && Number.isFinite(hi)) || !(lo < hi)) throw fail('ARGUMENT', 'kde: rango no válido');
  } else {
    lo = dmin - 3 * h;
    hi = dmax + 3 * h;
  }
  const step = (hi - lo) / (points - 1);
  for (let i = 0; i < points; i++) gx[i] = lo + i * step;
  gx[points - 1] = hi;

  const norm = INV_SQRT_2PI / (n * h);
  const useExact = method === 'exact' || (method === 'auto' && n * points <= 5e5);
  if (useExact) {
    const inv = 1 / h;
    for (let i = 0; i < points; i++) {
      const t = gx[i];
      let s = 0;
      for (let j = 0; j < n; j++) {
        const u = (t - x[j]) * inv;
        s += Math.exp(-0.5 * u * u);
      }
      gy[i] = s * norm;
    }
    return { x: gx, y: gy, bw: h };
  }

  // Agrupación lineal: cada dato reparte su peso entre los dos nodos vecinos de una
  // rejilla fina; después cada punto de salida suma los nodos a menos de 8·bw.
  const CUT = 8;
  const a = Math.max(dmin, lo - CUT * h);
  const b = Math.min(dmax, hi + CUT * h);
  if (!(b >= a)) return { x: gx, y: gy, bw: h }; // ningún dato cerca de la rejilla: densidad 0
  const MAX_NODES = 1 << 20;
  let nodes = b > a ? Math.ceil(((b - a) / h) * 64) + 1 : 1;
  if (nodes > MAX_NODES) nodes = MAX_NODES;
  const delta = nodes > 1 ? (b - a) / (nodes - 1) : 1;
  const w = new Float64Array(nodes + 1);
  const invDelta = 1 / delta;
  for (let j = 0; j < n; j++) {
    const v = x[j];
    if (v < a || v > b) continue;
    const pos = (v - a) * invDelta;
    const i0 = Math.floor(pos);
    if (i0 >= nodes - 1) {
      w[nodes - 1] += 1;
    } else {
      const f = pos - i0;
      w[i0] += 1 - f;
      w[i0 + 1] += f;
    }
  }
  const inv = 1 / h;
  for (let i = 0; i < points; i++) {
    const t = gx[i];
    let g0 = Math.ceil((t - CUT * h - a) * invDelta);
    let g1 = Math.floor((t + CUT * h - a) * invDelta);
    if (g0 < 0) g0 = 0;
    if (g1 > nodes - 1) g1 = nodes - 1;
    let s = 0;
    for (let g = g0; g <= g1; g++) {
      const wg = w[g];
      if (wg === 0) continue;
      const u = (t - (a + g * delta)) * inv;
      s += wg * Math.exp(-0.5 * u * u);
    }
    gy[i] = s * norm;
  }
  return { x: gx, y: gy, bw: h };
}

// ───────────────────────────── Ventanas móviles ─────────────────────────────
//
// Esquema común (coste O(n) estricto, memoria auxiliar O(w)), sin "restar el valor que
// sale" de un acumulador:
//   · Anclas A = w−1, 2w−1, 3w−1… Toda ventana [i−w+1 … i] con A ≤ i < A+w contiene a su
//     ancla y es la unión de un SUFIJO [i−w+1 … A] y un PREFIJO [A+1 … i].
//   · Para cada ancla se recorren hacia atrás los w valores que terminan en ella (se
//     guardan los estadísticos de todos los sufijos) y hacia delante los w−1 siguientes
//     (estadísticos del prefijo, acumulados); cada ventana combina un sufijo y un prefijo.
//     Cada dato se visita dos veces.
//   · Todo se centra en r = x[A], un valor de la propia ventana, y los momentos se
//     acumulan con la recursión de Welford (solo suma términos ≥ 0) y se combinan con
//     M2 = M2ₐ + M2ᵦ + (mediaᵦ − mediaₐ)²·nₐ·nᵦ/w.
// Consecuencias: el resultado de una ventana solo depende de los valores de esa ventana
// (un pico o un salto de nivel deja de influir en cuanto sale: no hay cancelación
// catastrófica), el error relativo es del orden de ε·√w y una ventana de valores idénticos
// da exactamente su valor (media), 0 (desviación) o NaN (correlación).

/**
 * Media móvil de ventana `w`. Salida de longitud n; NaN en las w−1 primeras posiciones
 * (todo NaN si w > n). out[i] = media de x[i−w+1 … i]. O(n).
 */
export function rollingMean(x, w) {
  checkWindow(w, 'rollingMean');
  const n = x.length;
  const out = new Float64Array(n).fill(NaN);
  if (w > n) return out;
  const suf = new Float64Array(w + 1); // suf[m] = Σ (x − r) de los m valores que terminan en el ancla
  for (let A = w - 1; A < n; A += w) {
    const r = x[A];
    let s = 0;
    for (let m = 1; m <= w; m++) {
      s += x[A - m + 1] - r;
      suf[m] = s;
    }
    out[A] = r + s / w;
    const end = Math.min(n, A + w);
    let p = 0;
    for (let i = A + 1; i < end; i++) {
      p += x[i] - r;
      out[i] = r + (suf[w - (i - A)] + p) / w;
    }
  }
  return out;
}

/**
 * Desviación típica móvil de ventana `w` (ddof = 1 por defecto, como pandas).
 * Salida de longitud n; NaN en las w−1 primeras posiciones (y en todas si w > n o
 * w ≤ ddof). O(n). Una ventana de valores idénticos da exactamente 0.
 */
export function rollingStd(x, w, ddof = 1) {
  checkWindow(w, 'rollingStd');
  const n = x.length;
  const out = new Float64Array(n).fill(NaN);
  if (w > n || w - ddof <= 0) return out;
  const sufMean = new Float64Array(w + 1);
  const sufM2 = new Float64Array(w + 1);
  const denom = w - ddof;
  for (let A = w - 1; A < n; A += w) {
    const r = x[A];
    let mean = 0;
    let m2 = 0;
    for (let m = 1; m <= w; m++) {
      const a = x[A - m + 1] - r;
      const d = a - mean;
      mean += d / m;
      m2 += d * (a - mean);
      sufMean[m] = mean;
      sufM2[m] = m2;
    }
    out[A] = m2 > 0 ? Math.sqrt(m2 / denom) : 0;
    const end = Math.min(n, A + w);
    mean = 0;
    m2 = 0;
    for (let i = A + 1; i < end; i++) {
      const k = i - A; // tamaño del prefijo
      const a = x[i] - r;
      const d = a - mean;
      mean += d / k;
      m2 += d * (a - mean);
      const m = w - k; // tamaño del sufijo
      const dm = mean - sufMean[m];
      const tot = sufM2[m] + m2 + dm * dm * ((m * k) / w);
      out[i] = tot > 0 ? Math.sqrt(tot / denom) : 0;
    }
  }
  return out;
}

/** r = Sxy/√(Sxx·Syy) acotada a [−1, 1]; NaN si alguna suma de cuadrados no es > 0. */
function corrFromSums(sxx, syy, sxy) {
  if (!(sxx > 0) || !(syy > 0)) return NaN;
  let den = Math.sqrt(sxx * syy);
  // Solo si el producto se sale del rango de los dobles (escalas extremas).
  if (!(den > 0) || den === Infinity) den = Math.sqrt(sxx) * Math.sqrt(syy);
  const r = sxy / den;
  return r > 1 ? 1 : r < -1 ? -1 : r;
}

/**
 * Correlación de Pearson móvil entre dos series en ventanas de `w` observaciones.
 * Salida de longitud n; NaN en las w−1 primeras posiciones (todo NaN si w > n o w < 2)
 * y donde alguna de las dos series es constante dentro de la ventana. O(n).
 */
export function rollingCorr(x, y, w) {
  checkWindow(w, 'rollingCorr');
  const n = sameLength(x, y, 'rollingCorr');
  const out = new Float64Array(n).fill(NaN);
  if (w > n || w < 2) return out;
  const sufMx = new Float64Array(w + 1);
  const sufMy = new Float64Array(w + 1);
  const sufXX = new Float64Array(w + 1);
  const sufYY = new Float64Array(w + 1);
  const sufXY = new Float64Array(w + 1);
  for (let A = w - 1; A < n; A += w) {
    const rx = x[A];
    const ry = y[A];
    let mx = 0;
    let my = 0;
    let xx = 0;
    let yy = 0;
    let xy = 0;
    for (let m = 1; m <= w; m++) {
      const j = A - m + 1;
      const a = x[j] - rx;
      const b = y[j] - ry;
      const dx = a - mx;
      const dy = b - my;
      mx += dx / m;
      my += dy / m;
      const ey = b - my;
      xx += dx * (a - mx);
      yy += dy * ey;
      xy += dx * ey;
      sufMx[m] = mx;
      sufMy[m] = my;
      sufXX[m] = xx;
      sufYY[m] = yy;
      sufXY[m] = xy;
    }
    out[A] = corrFromSums(xx, yy, xy);
    const end = Math.min(n, A + w);
    mx = 0; my = 0; xx = 0; yy = 0; xy = 0;
    for (let i = A + 1; i < end; i++) {
      const k = i - A;
      const a = x[i] - rx;
      const b = y[i] - ry;
      const dx = a - mx;
      const dy = b - my;
      mx += dx / k;
      my += dy / k;
      const ey = b - my;
      xx += dx * (a - mx);
      yy += dy * ey;
      xy += dx * ey;
      const m = w - k;
      const f = (m * k) / w;
      const gx = mx - sufMx[m];
      const gy = my - sufMy[m];
      out[i] = corrFromSums(sufXX[m] + xx + gx * gx * f, sufYY[m] + yy + gy * gy * f, sufXY[m] + xy + gx * gy * f);
    }
  }
  return out;
}

/**
 * Varianza condicional EWMA (RiskMetrics): σ²[t] = λ·σ²[t−1] + (1−λ)·x²[t−1].
 *
 * Se aplica sobre los cuadrados SIN centrar (convenio de RiskMetrics: los rendimientos
 * tienen media ≈ 0); con `demean: true` se resta antes la media muestral de x.
 * out[t] es la varianza prevista para el periodo t con la información hasta t−1, de
 * modo que out[0] es el valor inicial y la previsión para el periodo siguiente al último
 * dato es λ·out[n−1] + (1−λ)·x²[n−1].
 *
 * @param {ArrayLike<number>} x rendimientos o innovaciones
 * @param {number} [lambda] factor de olvido en (0, 1); 0,94 (diario) o 0,97 (mensual) en RiskMetrics
 * @param {{ init?: 'mean'|'first'|number, demean?: boolean }} [opts]
 *   init: 'mean' = media de x² de toda la muestra (por defecto), 'first' = x²[0], o un número.
 * @returns {Float64Array} longitud n
 */
export function ewmaVariance(x, lambda = 0.94, { init = 'mean', demean = false } = {}) {
  if (!(lambda > 0 && lambda < 1)) throw fail('ARGUMENT', 'ewmaVariance: lambda debe estar en (0, 1)');
  const n = x.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  const m = demean ? mean(x) : 0;
  let v;
  if (typeof init === 'number') v = init;
  else if (init === 'first') v = (x[0] - m) * (x[0] - m);
  else if (init === 'mean') {
    let s = 0;
    for (let i = 0; i < n; i++) s += (x[i] - m) * (x[i] - m);
    v = s / n;
  } else throw fail('ARGUMENT', `ewmaVariance: init desconocido "${init}"`);
  out[0] = v;
  for (let t = 1; t < n; t++) {
    const e = x[t - 1] - m;
    v = lambda * v + (1 - lambda) * e * e;
    out[t] = v;
  }
  return out;
}

// ─────────────────────────────── Resumen ───────────────────────────────

/**
 * Resumen descriptivo de una serie.
 * @returns {{ n: number, mean: number, std: number, min: number, p1: number, p5: number,
 *   p25: number, median: number, p75: number, p95: number, p99: number, max: number,
 *   skew: number, kurt: number }}
 *   std con ddof = 1; percentiles con interpolación lineal; skew = g1 y kurt = exceso de
 *   curtosis g2 (sin ajustar, como scipy).
 */
export function describe(x) {
  const n = x.length;
  const s = sortedCopy(x);
  const { m, m2, m3, m4 } = centralMoments(x);
  const ok = n > 0 && m2 > (RESOLUTION * m) * (RESOLUTION * m);
  return {
    n,
    mean: n ? m : NaN,
    std: n > 1 ? Math.sqrt((m2 * n) / (n - 1)) : NaN,
    min: n ? s[0] : NaN,
    p1: quantile(s, 0.01),
    p5: quantile(s, 0.05),
    p25: quantile(s, 0.25),
    median: quantile(s, 0.5),
    p75: quantile(s, 0.75),
    p95: quantile(s, 0.95),
    p99: quantile(s, 0.99),
    max: n ? s[n - 1] : NaN,
    skew: ok ? m3 / Math.pow(m2, 1.5) : NaN,
    kurt: ok ? m4 / (m2 * m2) - 3 : NaN,
  };
}
