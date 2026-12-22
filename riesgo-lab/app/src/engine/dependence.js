// Dependencia entre los shocks de las variables (solo ESTIMACIÓN; el muestreo de las
// cópulas lo hace simulate.js).
//
// Cada modelo calibrado deja una serie de residuos estandarizados z (media 0, varianza 1)
// con su marca de tiempo. Este módulo los alinea en el tiempo, estima su matriz de
// correlación, mide si los extremos coinciden más de lo que permite una cópula gaussiana
// y ajusta los grados de libertad de una cópula t.
//
// Convenios
//   · Series: Float64Array. Matrices: number[][]. Tiempos: epoch ms (se comparan con ===).
//   · Motor puro: sin DOM, sin estado global, sin reloj ni aleatoriedad.
//   · Nunca se devuelve NaN en silencio. Las entradas imposibles (alineación vacía, serie
//     constante, menos de 5 observaciones, matriz no válida…) lanzan Error con mensaje en
//     castellano y `err.code` ('ARGUMENT' | 'DIMENSION' | 'TOO_FEW_OBS' | 'CONSTANT' |
//     'NOT_FINITE' | 'NOT_PD'). Los resultados poco fiables (n < 20, colas con pocas
//     observaciones, matriz reparada…) llevan `warnings: string[]` en castellano.
//   · `aligned` es siempre lo que devuelve `alignResiduals`: { ids, t, Z }.
//   · Donde se pide un par (i, j) se admite el índice (posición en `ids`) o el propio id.
//
// ───────────────────────────── API pública ─────────────────────────────
//
// alignResiduals(sets: [{ id, t, z, label? }], { minSeries = 1 } = {})
//     → { ids, labels, t: Float64Array, Z: Float64Array[], dropped: [{ id, n, kept, nonFinite,
//         duplicates }], reason: null | 'pocas-series' | 'sin-coincidencias', warnings }
//     Unión interna (inner join) por marca de tiempo exacta, O(longitud total). Las filas
//     con t o z no finitos se descartan; si una serie no viene ordenada se ordena una copia;
//     de las marcas repetidas se conserva la primera. Nunca lanza por falta de datos: sin
//     series, con menos de `minSeries` o sin fechas comunes devuelve una alineación vacía
//     (t.length === 0) con su `reason`. Una sola serie se devuelve tal cual (limpia): es lo
//     que necesita el remuestreo histórico de una única variable; con `minSeries: 2` también
//     ese caso devuelve la alineación vacía.
//
// estimateCorrelation(aligned, { method = 'pearson', window = null, level = 0.95, robust = true } = {})
//     → { ids, labels, matrix, nObs, method, raw, pairs: [{ i, j, idI, idJ, rho, raw, n,
//         ciLow, ciHigh, pValue, se, inflation }], repaired, minEigenvalue, minEigenvalueRaw,
//         repair, level, window, robust, warnings }
//     `matrix` es SIEMPRE el parámetro de una cópula elíptica (correlación de los shocks):
//       pearson   ρ = r
//       spearman  ρ = 2·sin(π·ρ_S/6)
//       kendall   ρ = sin(π·τ/2)        (τ = tau-b)
//     `raw` es el estadístico sin convertir (r, ρ_S o τ). `window`: solo las últimas
//     `window` filas. Intervalos de confianza por la transformación z de Fisher sobre el
//     estadístico, con su varianza habitual, y los extremos llevados a la escala de ρ con
//     la misma conversión (que es monótona):
//       pearson   atanh(r)   ± z_{α/2}·√(κ/(n−3))
//       spearman  atanh(ρ_S) ± z_{α/2}·√((1 + ρ_S²/2)/(n−3))     Bonett y Wright (2000)
//       kendall   atanh(τ)   ± z_{α/2}·√(0,437/(n−4))            Fieller, Hartley y Pearson (1957)
//     κ (`pairs[].inflation`, solo Pearson) corrige la varianza de r cuando los residuos
//     tienen colas pesadas: κ = max(1, v/(1−r²)²), con v = media de (a·b − r·(a² + b²)/2)²
//     sobre las series tipificadas a, b (varianza asintótica de r por el método delta, sin
//     suponer normalidad; bajo normalidad v = (1−r²)² y κ = 1, la fórmula clásica). Con
//     menos de 30 observaciones κ̂ es puro ruido y se usa κ = 1. Con `robust: false` se usa
//     κ = 1 siempre (intervalo de Fisher de manual, = scipy).
//     `pValue` contrasta ρ = 0: t de Student con n−2 g.l. sobre r·√((n−2)/(1−r²))/√κ
//     (Pearson; con κ = 1 es el de scipy) o sobre ρ_S·√((n−2)/(1−ρ_S²)) (Spearman, como scipy)
//     y normal asintótica con corrección de empates (Kendall, como
//     scipy.stats.kendalltau(method='asymptotic')). `pairs[].rho` es la estimación antes de
//     reparar; `pairs[].se` es el error típico del estadístico en la escala atanh.
//     Si la matriz ensamblada no es definida positiva (autovalor mínimo < 1e-8) se
//     sustituye por la correlación válida más próxima (`nearestCorr`) y `repaired = true`;
//     `minEigenvalue` es el de la matriz devuelta y `minEigenvalueRaw` el de antes.
//     Cuál usar: Kendall es consistente para cualquier cópula elíptica (gaussiana o t) y no
//     depende de las marginales; la conversión de Spearman solo es exacta bajo cópula
//     gaussiana; Pearson es la correlación de los propios residuos y coincide con el
//     parámetro de la cópula solo si sus marginales son normales.
//
// tailDependence(aligned, q = 0.05, { matrix = null, window = null } = {})
//     → [{ i, j, idI, idJ, q, qEffective, n, nTail, rho, lower, upper, gaussianExpected,
//          zLower, zUpper, lowerUpper, upperLower, gaussianExpectedOpposite, zLowerUpper,
//          zUpperLower, reliable }]
//     Coeficientes empíricos de dependencia en colas sobre los rangos. Con U = rango/(n+1)
//     y k = ⌊q·(n+1)⌋ observaciones en cada cola:
//       lower = #{U_i ≤ q, U_j ≤ q} / k          ≈ P(U_j ≤ q | U_i ≤ q)
//       upper = #{U_i ≥ 1−q, U_j ≥ 1−q} / k      ≈ P(U_j ≥ 1−q | U_i ≥ 1−q)
//     `gaussianExpected` = C_ρ(q', q')/q' con q' = k/n (`qEffective`, la fracción real de la
//     muestra que cae en la cola) y C_ρ la cópula gaussiana de correlación `rho` (la de
//     `matrix` si se pasa; si no, la de Spearman convertida, que no depende de las
//     marginales). zLower/zUpper ≈ (observado − esperado)/√(esperado·(1 − esperado)/k):
//     valores por encima de ~2 indican más coincidencia de extremos que la gaussiana.
//     Los campos `lowerUpper` / `upperLower` son las esquinas cruzadas (para pares con
//     correlación negativa). `reliable` = k ≥ 10.
//
// fitTCopula(aligned, matrix?, { window = null } = {})
//     → { nu, logLik, logLikGaussian, aicT, aicGaussian, prefersT, nuLow, nuHigh, atBound,
//         lrStat, pValue, nObs, dim, profile: [{ nu, logLik }], warnings }
//     Estimador en dos etapas: pseudo-observaciones u = rango/(n+1), matriz de correlación
//     fija (`matrix`; si no se pasa, la de Kendall) y máxima verosimilitud en ν ∈ [2,1, 100].
//     `logLikGaussian` es la log-verosimilitud de la cópula gaussiana con la misma matriz.
//     AIC con d(d−1)/2 correlaciones (+1 por ν en la t). `prefersT` = AIC favorece a la t
//     por más de 2 puntos y ν < 30. [nuLow, nuHigh] = intervalo del 95 % por perfil de
//     verosimilitud (100 = sin cota superior: compatible con la gaussiana). `pValue` = razón
//     de verosimilitudes t frente a gaussiana (mezcla ½χ²₀ + ½χ²₁).
//
// tCopulaLogLik(aligned, matrix, nu) → number        log-verosimilitud en (R, ν) fijos
// gaussianCopulaLogLik(aligned, matrix) → number
//
// rollingCorrelation(aligned, i, j, window) → { t, rho, window, nInvalid }
//     Pearson móvil, O(n). t y rho tienen longitud n − window + 1 (una por ventana completa;
//     t = fecha final de la ventana). rho solo es NaN donde una ventana no tiene varianza
//     (`nInvalid` las cuenta).
//
// correlationStability(aligned, i, j, { method = 'pearson', robust = true } = {})
//     → { firstHalf, secondHalf, zDiff, pValue, nFirst, nSecond, unstable, method, warnings }
//     Contraste de Fisher de igual correlación en las dos mitades de la muestra:
//     zDiff = (atanh(s₁) − atanh(s₂))/√(se₁² + se₂²), con los mismos errores típicos que
//     estimateCorrelation (incluida la corrección κ de Pearson); `unstable` = pValue < 0,05.
//
// summarizeDependence({ estimate, tail, tCopula, stability, at })
//     → resumen pequeño y serializable (JSON) para guardar en el proyecto
//       (`Dependence.estimated`) y para el informe metodológico: matriz, pares con sus
//       intervalos, colas frente a la gaussiana, cópula t, pares inestables,
//       `suggestedMode` ('independent' | 'gaussian' | 't') y `reasons` / `warnings` en castellano.
//
// analyzeDependence(aligned, { method, window, q = 0.05, level, robust, at } = {})
//     → { estimate, tail, tCopula, stability: [{ i, j, idI, idJ, …correlationStability }], summary }
//     Todo lo anterior en una llamada. Solo lanza si no se puede estimar la matriz; lo que
//     no se pueda calcular después (colas, cópula t, estabilidad) queda en null o se omite
//     y se explica en `summary.warnings`.
//
// bivariateNormalCdf(h, k, rho) → P(X ≤ h, Y ≤ k)     Drezner–Wesolowsky / Genz, ~1e-15
// spearmanToRho(rhoS), kendallToRho(tau)              conversiones a correlación de cópula
//
// ────────────────────────────────────────────────────────────────────────

import { rank, pearson, corrMatrix, rollingCorr } from './core/stats.js';
import { cholesky, eigSym, nearestCorr } from './core/linalg.js';
import { normCdf, normInv, normPdf, tCdf, tInv, lgamma } from './core/special.js';

/** Mínimo de observaciones comunes para estimar algo. */
const MIN_OBS = 5;
/** Por debajo de este tamaño los resultados llevan aviso. */
const SHORT_OBS = 20;
/** Mínimo de observaciones para corregir por curtosis la varianza de la r de Pearson. */
const ROBUST_MIN_OBS = 30;
/** Autovalor mínimo admitido en la matriz de correlación devuelta. */
const MIN_EIG = 1e-8;
/** Intervalo de búsqueda de los grados de libertad de la cópula t. */
const NU_MIN = 2.1;
const NU_MAX = 100;
/** χ²₁(0,95)/2: caída de log-verosimilitud que delimita el intervalo de perfil del 95 %. */
const HALF_CHI2_95 = 1.920729410347062;
const TWO_PI = 6.283185307179586;

const METHODS = ['pearson', 'spearman', 'kendall'];

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const fmt = (x, d = 3) => (Number.isFinite(x) ? x.toFixed(d).replace('.', ',') : String(x));

// ═══════════════════════════════ Alineación ═══════════════════════════════

/**
 * Deja una serie lista para el cruce: filas finitas, tiempos estrictamente crecientes.
 * Si ya lo está no copia nada.
 */
function prepareSet(set, pos) {
  if (!set || set.t == null || set.z == null) {
    throw fail('ARGUMENT', `alignResiduals: la serie nº ${pos + 1} debe tener la forma { id, t, z }`);
  }
  const { t, z } = set;
  const id = set.id;
  const label = set.label ?? set.name ?? String(id);
  const n = t.length;
  if (z.length !== n) {
    throw fail('DIMENSION', `alignResiduals: en «${label}» hay ${n} fechas y ${z.length} residuos`);
  }
  let clean = true;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(t[i]) || !Number.isFinite(z[i]) || (i > 0 && !(t[i] > t[i - 1]))) {
      clean = false;
      break;
    }
  }
  if (clean) return { id, label, t, z, n, m: n, nonFinite: 0, duplicates: 0 };

  // Camino lento: filtrar no finitos, ordenar (estable) y quitar marcas repetidas.
  const idx = [];
  for (let i = 0; i < n; i++) if (Number.isFinite(t[i]) && Number.isFinite(z[i])) idx.push(i);
  const nonFinite = n - idx.length;
  let sorted = true;
  for (let a = 1; a < idx.length; a++) {
    if (t[idx[a]] < t[idx[a - 1]]) { sorted = false; break; }
  }
  if (!sorted) idx.sort((a, b) => t[a] - t[b] || a - b);
  const tt = new Float64Array(idx.length);
  const zz = new Float64Array(idx.length);
  let m = 0;
  for (let a = 0; a < idx.length; a++) {
    const ti = t[idx[a]];
    if (m > 0 && ti === tt[m - 1]) continue;
    tt[m] = ti;
    zz[m] = z[idx[a]];
    m++;
  }
  return {
    id, label, t: tt.subarray(0, m), z: zz.subarray(0, m), n, m, nonFinite,
    duplicates: idx.length - m,
  };
}

/**
 * Alinea en el tiempo los residuos de varias variables: se queda con las marcas de tiempo
 * que están en TODAS las series (comparación exacta de los ms).
 *
 * @param {{ id: string, t: ArrayLike<number>, z: ArrayLike<number>, label?: string }[]} sets
 *   series ordenadas por tiempo ascendente (si alguna no lo está, se ordena una copia).
 * @param {{ minSeries?: number }} [opts] con menos series que `minSeries` (por defecto 1)
 *   se devuelve una alineación vacía con reason 'pocas-series'.
 * @returns {{ ids: string[], labels: string[], t: Float64Array, Z: Float64Array[],
 *             dropped: { id: string, n: number, kept: number, nonFinite: number, duplicates: number }[],
 *             reason: null|'pocas-series'|'sin-coincidencias', warnings: string[] }}
 *   Z[j] es la columna de la serie ids[j]; todas tienen la longitud de t. `dropped[j].n` es
 *   la longitud original y `kept` las filas que sobreviven al cruce.
 */
export function alignResiduals(sets, { minSeries = 1 } = {}) {
  if (!Array.isArray(sets)) throw fail('ARGUMENT', 'alignResiduals: se esperaba una lista de series { id, t, z }');
  const k = sets.length;
  const prep = sets.map(prepareSet);
  const ids = prep.map((p) => p.id);
  const labels = prep.map((p) => p.label);
  const seen = new Set();
  for (let j = 0; j < k; j++) {
    if (seen.has(ids[j])) throw fail('ARGUMENT', `alignResiduals: el identificador «${ids[j]}» está repetido`);
    seen.add(ids[j]);
  }
  const warnings = [];
  for (const p of prep) {
    if (p.nonFinite > 0) warnings.push(`«${p.label}»: se han descartado ${p.nonFinite} filas con valores no finitos.`);
    if (p.duplicates > 0) warnings.push(`«${p.label}»: había ${p.duplicates} fechas repetidas; se ha conservado la primera de cada una.`);
  }
  const done = (m, tOut, zOut, reason) => ({
    ids,
    labels,
    t: tOut.slice(0, m),
    Z: zOut.map((c) => c.slice(0, m)),
    dropped: prep.map((p) => ({ id: p.id, n: p.n, kept: m, nonFinite: p.nonFinite, duplicates: p.duplicates })),
    reason,
    warnings,
  });

  if (k < Math.max(1, minSeries)) {
    warnings.push(
      minSeries >= 2
        ? 'Hacen falta al menos dos series con residuos para medir su dependencia.'
        : 'No hay ninguna serie de residuos que alinear.',
    );
    return done(0, new Float64Array(0), prep.map(() => new Float64Array(0)), 'pocas-series');
  }
  if (k === 1) {
    // Una sola serie: la alineación es la propia serie (ya limpia y ordenada).
    const only = prep[0];
    if (only.m === 0) warnings.push(`«${only.label}» no tiene ningún residuo válido.`);
    return done(only.m, Float64Array.from(only.t), [Float64Array.from(only.z)], only.m === 0 ? 'sin-coincidencias' : null);
  }

  let cap = Infinity;
  for (const p of prep) cap = Math.min(cap, p.m);
  const tOut = new Float64Array(cap);
  const zOut = prep.map(() => new Float64Array(cap));
  const ptr = new Int32Array(k);
  let m = 0;
  outer: for (;;) {
    // Candidata: la mayor de las fechas actuales; las series que van por detrás avanzan.
    let target = -Infinity;
    for (let j = 0; j < k; j++) {
      if (ptr[j] >= prep[j].m) break outer;
      const v = prep[j].t[ptr[j]];
      if (v > target) target = v;
    }
    let all = true;
    for (let j = 0; j < k; j++) {
      const tj = prep[j].t;
      const mj = prep[j].m;
      let p = ptr[j];
      while (p < mj && tj[p] < target) p++;
      ptr[j] = p;
      if (p >= mj) break outer;
      if (tj[p] !== target) all = false;
    }
    if (all) {
      tOut[m] = target;
      for (let j = 0; j < k; j++) zOut[j][m] = prep[j].z[ptr[j]++];
      m++;
    }
  }

  if (m === 0) {
    warnings.push('Las series no comparten ninguna fecha: comprueba que tienen la misma frecuencia y que sus periodos se solapan.');
    return done(0, tOut, zOut, 'sin-coincidencias');
  }
  for (const p of prep) {
    if (p.m > 0 && m < 0.5 * p.m) {
      warnings.push(`Solo se aprovecha el ${fmt((100 * m) / p.m, 0)} % de «${p.label}» (${m} de ${p.m} fechas): revisa que todas las series tengan la misma frecuencia y calendario.`);
    }
  }
  if (m < SHORT_OBS) {
    warnings.push(`Solo hay ${m} fechas comunes: la dependencia estimada con tan pocos datos es muy incierta.`);
  }
  return done(m, tOut, zOut, null);
}

// ═══════════════════════════ Utilidades comunes ═══════════════════════════

/** Valida `aligned` y devuelve las columnas (vistas) de las últimas `window` filas. */
function useAligned(aligned, name, window = null) {
  if (!aligned || !Array.isArray(aligned.ids) || !Array.isArray(aligned.Z) || aligned.Z.length !== aligned.ids.length) {
    throw fail('ARGUMENT', `${name}: se esperaba el resultado de alignResiduals ({ ids, t, Z })`);
  }
  const k = aligned.ids.length;
  if (k === 0) throw fail('TOO_FEW_OBS', `${name}: no hay ninguna serie alineada.`);
  const nAll = aligned.Z[0].length;
  for (let j = 0; j < k; j++) {
    if (aligned.Z[j].length !== nAll) throw fail('DIMENSION', `${name}: las columnas alineadas no tienen la misma longitud`);
  }
  if (aligned.t && aligned.t.length !== nAll) throw fail('DIMENSION', `${name}: las fechas y las columnas alineadas no tienen la misma longitud`);
  if (nAll === 0) {
    throw fail('TOO_FEW_OBS', `${name}: las series no tienen ninguna fecha en común (alineación vacía).`);
  }
  let n = nAll;
  if (window != null) {
    if (!Number.isInteger(window) || window < MIN_OBS) {
      throw fail('ARGUMENT', `${name}: la ventana debe ser un número entero de observaciones ≥ ${MIN_OBS}`);
    }
    n = Math.min(window, nAll);
  }
  const off = nAll - n;
  const labels = Array.isArray(aligned.labels) && aligned.labels.length === k ? aligned.labels : aligned.ids.map(String);
  const cols = aligned.Z.map((c) => (off > 0 ? c.subarray(off) : c));
  for (let j = 0; j < k; j++) {
    const c = cols[j];
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(c[i])) {
        throw fail('NOT_FINITE', `${name}: «${labels[j]}» contiene valores no finitos; alinea antes las series con alignResiduals.`);
      }
    }
  }
  const t = aligned.t ? (off > 0 ? aligned.t.subarray(off) : aligned.t) : null;
  return { ids: aligned.ids, labels, cols, t, n, k, nAll };
}

function requireObs(n, name, what) {
  if (n < MIN_OBS) {
    throw fail('TOO_FEW_OBS', `${name}: se necesitan al menos ${MIN_OBS} observaciones comunes para ${what} (hay ${n}).`);
  }
}

function isConstant(c) {
  const v0 = c[0];
  for (let i = 1; i < c.length; i++) if (c[i] !== v0) return false;
  return true;
}

function requireVarying(cols, labels, name) {
  for (let j = 0; j < cols.length; j++) {
    if (isConstant(cols[j])) {
      throw fail('CONSTANT', `${name}: «${labels[j]}» es constante en el tramo utilizado, así que su correlación no está definida.`);
    }
  }
}

/** Resuelve un índice de columna a partir de su posición o de su id. */
function resolveIndex(ids, ref, name) {
  let idx = -1;
  if (typeof ref === 'number' && Number.isInteger(ref)) idx = ref;
  else idx = ids.indexOf(ref);
  if (!(idx >= 0 && idx < ids.length)) throw fail('ARGUMENT', `${name}: no existe la variable «${ref}» en la alineación`);
  return idx;
}

function clampUnit(x) {
  return x > 1 ? 1 : x < -1 ? -1 : x;
}

/** ρ de la cópula elíptica a partir de la ρ_S de Spearman (exacta para la gaussiana). */
export function spearmanToRho(rhoS) {
  if (rhoS >= 1) return 1; // 2·sin(π/6) no es exactamente 1 en coma flotante
  if (rhoS <= -1) return -1;
  return clampUnit(2 * Math.sin((Math.PI * rhoS) / 6));
}

/** ρ de la cópula elíptica a partir de la τ de Kendall (exacta para toda cópula elíptica). */
export function kendallToRho(tau) {
  if (tau >= 1) return 1;
  if (tau <= -1) return -1;
  return clampUnit(Math.sin((Math.PI * tau) / 2));
}

const CONVERT = {
  pearson: (x) => x,
  spearman: spearmanToRho,
  kendall: kendallToRho,
};

/**
 * Error típico del estadístico en la escala z de Fisher (atanh).
 *   pearson   √(κ/(n−3))                κ = 1 clásico; κ > 1 con colas pesadas
 *   spearman  √((1 + ρ_S²/2)/(n−3))     Bonett y Wright (2000)
 *   kendall   √(0,437/(n−4))            Fieller, Hartley y Pearson (1957)
 */
function fisherSe(method, stat, n, kappa = 1) {
  if (method === 'spearman') return Math.sqrt((1 + 0.5 * stat * stat) / (n - 3));
  if (method === 'kendall') return Math.sqrt(0.437 / (n - 4));
  return Math.sqrt(kappa / (n - 3));
}

/** Columna tipificada con media 0 y media de cuadrados 1 (ddof = 0). */
function unitVariance(c) {
  const n = c.length;
  let m = 0;
  for (let i = 0; i < n; i++) m += c[i];
  m /= n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (c[i] - m) * (c[i] - m);
  const s = Math.sqrt(ss / n);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = (c[i] - m) / s;
  return out;
}

/**
 * Factor κ de inflación de la varianza de la r de Pearson respecto a la fórmula normal:
 * n·Var(r) → v = E[(a·b − r·(a² + b²)/2)²] (función de influencia de r; a, b tipificadas),
 * que bajo normalidad vale (1 − r²)². κ = max(1, v/(1 − r²)²): nunca estrecha el intervalo
 * clásico y lo ensancha cuando hay colas pesadas o extremos comunes. Con n < 30 los
 * momentos de cuarto orden no se pueden estimar y se devuelve 1.
 */
function pearsonInflation(a, b, r) {
  const den = (1 - r) * (1 + r);
  const n = a.length;
  if (n < ROBUST_MIN_OBS || !(den > 1e-12)) return 1;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const f = a[i] * b[i] - 0.5 * r * (a[i] * a[i] + b[i] * b[i]);
    v += f * f;
  }
  const k = v / n / (den * den);
  return k > 1 ? k : 1;
}

/** Intervalo de confianza del estadístico por Fisher, llevado a la escala de ρ. */
function fisherInterval(method, stat, n, zCrit, kappa = 1) {
  const se = fisherSe(method, stat, n, kappa);
  const z = Math.atanh(clampUnit(stat)); // ±Infinity si |stat| = 1 → el intervalo degenera en ±1
  const conv = CONVERT[method];
  return { low: conv(Math.tanh(z - zCrit * se)), high: conv(Math.tanh(z + zCrit * se)), se };
}

/** p-valor bilateral de H0: ρ = 0 con la t de Student (Pearson y Spearman). */
function pValueT(r, n, kappa = 1) {
  if (Math.abs(r) >= 1) return 0;
  const tStat = r * Math.sqrt((n - 2) / ((1 - r) * (1 + r)) / kappa);
  return Math.min(1, 2 * tCdf(-Math.abs(tStat), n - 2));
}

/** Estadísticos de empates de una columna para la varianza de la τ de Kendall. */
function tieStats(col) {
  const s = Float64Array.from(col).sort();
  let pairs = 0; // Σ t(t−1)/2
  let t0 = 0; // Σ t(t−1)(t−2)
  let t1 = 0; // Σ t(t−1)(2t+5)
  let run = 1;
  for (let i = 1; i <= s.length; i++) {
    if (i < s.length && s[i] === s[i - 1]) {
      run++;
    } else {
      if (run > 1) {
        pairs += (run * (run - 1)) / 2;
        t0 += run * (run - 1) * (run - 2);
        t1 += run * (run - 1) * (2 * run + 5);
      }
      run = 1;
    }
  }
  return { pairs, t0, t1 };
}

/** p-valor asintótico de la tau-b (normal, con corrección de empates; como scipy). */
function pValueKendall(tau, n, tx, ty) {
  const tot = (n * (n - 1)) / 2;
  const conMinusDis = tau * Math.sqrt((tot - tx.pairs) * (tot - ty.pairs));
  const m = n * (n - 1);
  const v = (m * (2 * n + 5) - tx.t1 - ty.t1) / 18 + (2 * tx.pairs * ty.pairs) / m + (tx.t0 * ty.t0) / (9 * m * (n - 2));
  if (!(v > 0)) return 1;
  return Math.min(1, 2 * normCdf(-Math.abs(conMinusDis) / Math.sqrt(v)));
}

function minEigenvalue(M) {
  const { values } = eigSym(M);
  return values[values.length - 1];
}

// ═══════════════════════════════ Correlación ═══════════════════════════════

/**
 * Matriz de correlación de los shocks (parámetro de la cópula elíptica) con intervalos de
 * confianza y contraste de significación por pares. Fórmulas en la cabecera del archivo.
 *
 * @param {{ ids: string[], t: Float64Array, Z: Float64Array[] }} aligned
 * @param {{ method?: 'pearson'|'spearman'|'kendall', window?: number|null, level?: number, robust?: boolean }} [opts]
 *   window: usa solo las últimas `window` filas (null = todas). level: nivel de confianza.
 *   robust (solo Pearson): ensancha intervalos y p-valores con el factor κ de colas pesadas.
 */
export function estimateCorrelation(aligned, { method = 'pearson', window = null, level = 0.95, robust = true } = {}) {
  const name = 'estimateCorrelation';
  if (!METHODS.includes(method)) {
    throw fail('ARGUMENT', `${name}: método desconocido «${method}» (usa 'pearson', 'spearman' o 'kendall')`);
  }
  if (!(level > 0 && level < 1)) throw fail('ARGUMENT', `${name}: el nivel de confianza debe estar entre 0 y 1`);
  const { ids, labels, cols, n, k } = useAligned(aligned, name, window);
  requireObs(n, name, 'estimar correlaciones');
  requireVarying(cols, labels, name);

  const raw = corrMatrix(cols, method);
  const conv = CONVERT[method];
  const zCrit = normInv(0.5 + 0.5 * level);
  const ties = method === 'kendall' ? cols.map(tieStats) : null;
  const unit = method === 'pearson' && robust ? cols.map(unitVariance) : null;
  let maxInflation = 1;
  const assembled = raw.map((row, i) => row.map((v, j) => (i === j ? 1 : conv(v))));
  const pairs = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const s = raw[i][j];
      if (!Number.isFinite(s)) {
        throw fail('CONSTANT', `${name}: no se puede calcular la correlación entre «${labels[i]}» y «${labels[j]}» (alguna de las dos no varía).`);
      }
      const kappa = unit ? pearsonInflation(unit[i], unit[j], s) : 1;
      if (kappa > maxInflation) maxInflation = kappa;
      const ci = fisherInterval(method, s, n, zCrit, kappa);
      const pValue = method === 'kendall' ? pValueKendall(s, n, ties[i], ties[j]) : pValueT(s, n, kappa);
      pairs.push({
        i, j, idI: ids[i], idJ: ids[j],
        rho: assembled[i][j], raw: s, n,
        ciLow: ci.low, ciHigh: ci.high, pValue, se: ci.se,
        inflation: method === 'pearson' ? kappa : null,
      });
    }
  }

  const warnings = [];
  const minEigenvalueRaw = k > 1 ? minEigenvalue(assembled) : 1;
  let matrix = assembled;
  let repaired = false;
  let repair = null;
  if (minEigenvalueRaw < MIN_EIG) {
    const fix = nearestCorr(assembled, { minEig: MIN_EIG });
    matrix = fix.matrix;
    repaired = true;
    repair = { distance: fix.distance, maxAbsDiff: fix.maxAbsDiff, converged: fix.converged };
    warnings.push(
      `La matriz estimada no era definida positiva (autovalor mínimo ${minEigenvalueRaw.toExponential(2).replace('.', ',')}); ` +
      `se ha sustituido por la matriz de correlación válida más próxima (cambio máximo en una correlación: ${fmt(fix.maxAbsDiff, 4)}).`,
    );
  }
  const minEig = repaired ? minEigenvalue(matrix) : minEigenvalueRaw;
  if (minEig < 1e-4) {
    warnings.push('La matriz de correlación es casi singular: alguna variable es prácticamente una combinación lineal de las demás.');
  }
  if (maxInflation > 1.5 && n >= 50) {
    warnings.push(
      `Los residuos tienen colas pesadas o extremos comunes: los intervalos de Pearson se han ensanchado hasta un ${fmt(100 * (Math.sqrt(maxInflation) - 1), 0)} % ` +
      'respecto a la fórmula clásica. Con colas pesadas, la correlación de Kendall es la estimación más fiable.',
    );
  }
  if (n < SHORT_OBS) {
    warnings.push(`Solo hay ${n} observaciones comunes: las correlaciones estimadas son muy inciertas (mira la anchura de los intervalos).`);
  }
  if (n <= k) {
    warnings.push(`Hay tantas variables (${k}) como observaciones o más (${n}): la matriz no se puede estimar con fiabilidad.`);
  }
  return {
    ids: ids.slice(), labels: labels.slice(), matrix, nObs: n, method, raw, pairs,
    repaired, minEigenvalue: minEig, minEigenvalueRaw, repair, level,
    window: window != null ? n : null, robust: method === 'pearson' && Boolean(robust), warnings,
  };
}

// ═════════════════════ Normal bivariante (Genz 2004, BVND) ═════════════════════

// Nodos (mitad positiva) y pesos de Gauss–Legendre de 6, 12 y 20 puntos.
const GL_X = [
  [0.2386191860831969, 0.6612093864662645, 0.9324695142031521],
  [0.1252334085114689, 0.3678314989981802, 0.5873179542866175, 0.7699026741943047, 0.9041172563704749, 0.9815606342467192],
  [0.07652652113349734, 0.2277858511416451, 0.3737060887154195, 0.5108670019508271, 0.636053680726515,
    0.7463319064601508, 0.8391169718222188, 0.912234428251326, 0.9639719272779138, 0.9931285991850949],
];
const GL_W = [
  [0.467913934572691, 0.3607615730481386, 0.1713244923791704],
  [0.2491470458134028, 0.2334925365383548, 0.2031674267230659, 0.1600783285433462, 0.1069393259953184, 0.04717533638651183],
  [0.1527533871307258, 0.1491729864726037, 0.1420961093183821, 0.1316886384491766, 0.1181945319615184,
    0.1019301198172404, 0.08327674157670475, 0.06267204833410907, 0.04060142980038694, 0.01761400713915212],
];

/** P(X > h, Y > k) para una normal bivariante estándar de correlación r (Genz, BVND). */
function bvnUpper(h, k, r) {
  const absR = Math.abs(r);
  const g = absR < 0.3 ? 0 : absR < 0.75 ? 1 : 2;
  const X = GL_X[g];
  const W = GL_W[g];
  const lg = X.length;
  let hk = h * k;
  let bvn = 0;
  if (absR < 0.925) {
    if (absR > 0) {
      const hs = 0.5 * (h * h + k * k);
      const asr = Math.asin(r);
      for (let i = 0; i < lg; i++) {
        for (let is = -1; is <= 1; is += 2) {
          const sn = Math.sin(0.5 * asr * (is * X[i] + 1));
          bvn += W[i] * Math.exp((sn * hk - hs) / (1 - sn * sn));
        }
      }
      bvn *= asr / (2 * TWO_PI);
    }
    return bvn + normCdf(-h) * normCdf(-k);
  }
  if (r < 0) {
    k = -k;
    hk = -hk;
  }
  if (absR < 1) {
    const as = (1 - r) * (1 + r);
    let a = Math.sqrt(as);
    const bs = (h - k) * (h - k);
    const c = (4 - hk) / 8;
    const d = (12 - hk) / 16;
    const asr = -0.5 * (bs / as + hk);
    if (asr > -100) bvn = a * Math.exp(asr) * (1 - (c * (bs - as) * (1 - (d * bs) / 5)) / 3 + (c * d * as * as) / 5);
    if (-hk < 100) {
      const b = Math.sqrt(bs);
      bvn -= Math.exp(-0.5 * hk) * Math.sqrt(TWO_PI) * normCdf(-b / a) * b * (1 - (c * bs * (1 - (d * bs) / 5)) / 3);
    }
    a *= 0.5;
    for (let i = 0; i < lg; i++) {
      for (let is = -1; is <= 1; is += 2) {
        const xr = a * (is * X[i] + 1);
        const xs = xr * xr;
        const rs = Math.sqrt(1 - xs);
        const e = -0.5 * (bs / xs + hk);
        if (e > -100) {
          bvn += a * W[i] * Math.exp(e) * (Math.exp((-hk * xs) / (2 * (1 + rs) * (1 + rs))) / rs - (1 + c * xs * (1 + d * xs)));
        }
      }
    }
    bvn = -bvn / TWO_PI;
  }
  if (r > 0) return bvn + normCdf(-Math.max(h, k));
  bvn = -bvn;
  if (k > h) bvn += h < 0 ? normCdf(k) - normCdf(h) : normCdf(-h) - normCdf(-k);
  return bvn;
}

/**
 * Función de distribución de la normal bivariante estándar:
 * P(X ≤ h, Y ≤ k) con corr(X, Y) = rho. Algoritmo de Drezner–Wesolowsky en la versión de
 * Genz (2004, BVND): error absoluto ~1e-15 en todo el dominio, incluidos |rho| → 1 y las colas.
 * @param {number} h
 * @param {number} k
 * @param {number} rho correlación en [−1, 1]
 * @returns {number}
 */
export function bivariateNormalCdf(h, k, rho) {
  if (Number.isNaN(h) || Number.isNaN(k) || !(rho >= -1 && rho <= 1)) {
    throw fail('ARGUMENT', 'bivariateNormalCdf: argumentos no válidos (rho debe estar en [−1, 1])');
  }
  if (h === -Infinity || k === -Infinity) return 0;
  if (h === Infinity) return k === Infinity ? 1 : normCdf(k);
  if (k === Infinity) return normCdf(h);
  const p = bvnUpper(-h, -k, rho);
  return p < 0 ? 0 : p > 1 ? 1 : p;
}

// ═════════════════════════════ Dependencia en colas ═════════════════════════════

/**
 * Coeficientes empíricos de dependencia en colas de cada par, junto al valor que daría
 * una cópula gaussiana con la correlación estimada. Definiciones en la cabecera.
 *
 * @param {{ ids: string[], t: Float64Array, Z: Float64Array[] }} aligned
 * @param {number} [q] probabilidad de cola, 0 < q < 0,5
 * @param {{ matrix?: number[][]|null, window?: number|null }} [opts]
 *   matrix: correlaciones para la referencia gaussiana (p. ej. `estimateCorrelation(...).matrix`);
 *   por defecto, la de Spearman convertida de cada par.
 */
export function tailDependence(aligned, q = 0.05, { matrix = null, window = null } = {}) {
  const name = 'tailDependence';
  if (!(q > 0 && q < 0.5)) throw fail('ARGUMENT', `${name}: q debe ser una probabilidad de cola entre 0 y 0,5`);
  const { ids, labels, cols, n, k } = useAligned(aligned, name, window);
  requireObs(n, name, 'medir la dependencia en colas');
  requireVarying(cols, labels, name);
  if (matrix != null && (!Array.isArray(matrix) || matrix.length !== k || matrix.some((r) => !r || r.length !== k))) {
    throw fail('DIMENSION', `${name}: la matriz de correlación debe ser ${k}×${k}`);
  }
  const nTail = Math.floor(q * (n + 1) + 1e-9);
  if (nTail < 1) {
    throw fail('TOO_FEW_OBS', `${name}: con ${n} observaciones no cae ninguna en la cola del ${fmt(100 * q, 1)} %; hacen falta al menos ${Math.ceil(1 / q) - 1}.`);
  }
  const qEff = nTail / n;
  const a = normInv(qEff);
  const hiCut = n + 1 - nTail;

  const ranks = cols.map((c) => rank(c));
  const inLow = [];
  const inHigh = [];
  const lowIdx = [];
  const highIdx = [];
  for (let j = 0; j < k; j++) {
    const r = ranks[j];
    const lo = new Uint8Array(n);
    const hi = new Uint8Array(n);
    const li = [];
    const hi2 = [];
    for (let t = 0; t < n; t++) {
      if (r[t] <= nTail) { lo[t] = 1; li.push(t); }
      if (r[t] >= hiCut) { hi[t] = 1; hi2.push(t); }
    }
    inLow.push(lo);
    inHigh.push(hi);
    lowIdx.push(li);
    highIdx.push(hi2);
  }
  const count = (idx, flags) => {
    let c = 0;
    for (let a2 = 0; a2 < idx.length; a2++) c += flags[idx[a2]];
    return c;
  };
  const zScore = (obs, den, p) => (p > 0 && p < 1 && den > 0 ? (obs - den * p) / Math.sqrt(den * p * (1 - p)) : null);

  const out = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      let rho;
      if (matrix) {
        rho = matrix[i][j];
        if (!(rho >= -1 && rho <= 1)) throw fail('ARGUMENT', `${name}: la matriz contiene una correlación fuera de [−1, 1]`);
      } else {
        rho = spearmanToRho(pearson(ranks[i], ranks[j]));
      }
      // Sin empates las dos colas tienen exactamente nTail observaciones; con empates se
      // usa la media de los dos recuentos para que el coeficiente siga siendo simétrico.
      const denLow = 0.5 * (lowIdx[i].length + lowIdx[j].length);
      const denHigh = 0.5 * (highIdx[i].length + highIdx[j].length);
      const denLU = 0.5 * (lowIdx[i].length + highIdx[j].length);
      const denUL = 0.5 * (highIdx[i].length + lowIdx[j].length);
      const nLL = count(lowIdx[i], inLow[j]);
      const nUU = count(highIdx[i], inHigh[j]);
      const nLU = count(lowIdx[i], inHigh[j]);
      const nUL = count(highIdx[i], inLow[j]);
      const gSame = bivariateNormalCdf(a, a, rho) / qEff;
      const gOpp = bivariateNormalCdf(a, a, -rho) / qEff;
      out.push({
        i, j, idI: ids[i], idJ: ids[j], q, qEffective: qEff, n, nTail, rho,
        lower: nLL / denLow,
        upper: nUU / denHigh,
        gaussianExpected: gSame,
        zLower: zScore(nLL, denLow, gSame),
        zUpper: zScore(nUU, denHigh, gSame),
        lowerUpper: nLU / denLU,
        upperLower: nUL / denUL,
        gaussianExpectedOpposite: gOpp,
        zLowerUpper: zScore(nLU, denLU, gOpp),
        zUpperLower: zScore(nUL, denUL, gOpp),
        reliable: nTail >= 10,
      });
    }
  }
  return out;
}

// ══════════════════════════════════ Cópula t ══════════════════════════════════

/** Minimización de Brent (localmin) en [a, b] con tolerancia absoluta `tol`. */
function brentMin(f, a, b, tol, maxIter = 80) {
  const GOLD = 0.3819660112501051;
  let x = a + GOLD * (b - a);
  let w = x;
  let v = x;
  let fx = f(x);
  let fw = fx;
  let fv = fx;
  let d = 0;
  let e = 0;
  for (let iter = 0; iter < maxIter; iter++) {
    const xm = 0.5 * (a + b);
    const tol2 = 2 * tol;
    if (Math.abs(x - xm) <= tol2 - 0.5 * (b - a)) break;
    let golden = true;
    if (Math.abs(e) > tol) {
      const r = (x - w) * (fx - fv);
      let q = (x - v) * (fx - fw);
      let p = (x - v) * q - (x - w) * r;
      q = 2 * (q - r);
      if (q > 0) p = -p;
      q = Math.abs(q);
      const eOld = e;
      e = d;
      if (Math.abs(p) < Math.abs(0.5 * q * eOld) && p > q * (a - x) && p < q * (b - x)) {
        d = p / q;
        const u = x + d;
        if (u - a < tol2 || b - u < tol2) d = xm >= x ? tol : -tol;
        golden = false;
      }
    }
    if (golden) {
      e = x >= xm ? a - x : b - x;
      d = GOLD * e;
    }
    const u = Math.abs(d) >= tol ? x + d : x + (d >= 0 ? tol : -tol);
    const fu = f(u);
    if (fu <= fx) {
      if (u >= x) a = x; else b = x;
      v = w; fv = fw;
      w = x; fw = fx;
      x = u; fx = fu;
    } else {
      if (u < x) a = u; else b = u;
      if (fu <= fw || w === x) {
        v = w; fv = fw;
        w = u; fw = fu;
      } else if (fu <= fv || v === x || v === w) {
        v = u; fv = fu;
      }
    }
  }
  return { x, fx };
}

/**
 * Raíz de g en el intervalo de extremos a y b (g(a)·g(b) < 0) por regula falsi con la
 * corrección de Illinois. Para cuando |g| ≤ gTol o el intervalo mide menos de xTol.
 */
function findRoot(g, a, ga, b, gb, gTol, xTol, maxIter = 60) {
  let side = 0;
  let c = 0.5 * (a + b);
  for (let iter = 0; iter < maxIter; iter++) {
    c = (a * gb - b * ga) / (gb - ga);
    if (!(c > Math.min(a, b) && c < Math.max(a, b))) c = 0.5 * (a + b);
    const gc = g(c);
    if (Math.abs(gc) <= gTol) return c;
    if (gc * gb > 0) {
      b = c; gb = gc;
      if (side === -1) ga *= 0.5;
      side = -1;
    } else {
      a = c; ga = gc;
      if (side === 1) gb *= 0.5;
      side = 1;
    }
    if (Math.abs(b - a) < xTol) return 0.5 * (a + b);
  }
  return c;
}

/** Nº de nodos de la tabla de Hermite del cuantil t (camino rápido para muestras largas). */
const HERMITE_KNOTS = 513;

/**
 * Prepara todo lo que no depende de ν para evaluar las verosimilitudes de las cópulas:
 * pseudo-observaciones u = rango/(n+1) codificadas por su rango (los valores distintos de u
 * son como mucho n, y por simetría basta la mitad), puntuaciones normales, inversa del
 * factor de Cholesky y ln det R.
 */
function prepareCopula(cols, n, matrix, name) {
  const d = cols.length;
  if (!Array.isArray(matrix) || matrix.length !== d || matrix.some((r) => !r || r.length !== d)) {
    throw fail('DIMENSION', `${name}: la matriz de correlación debe ser ${d}×${d}`);
  }
  for (let i = 0; i < d; i++) {
    for (let j = 0; j < d; j++) {
      if (!Number.isFinite(matrix[i][j])) throw fail('NOT_FINITE', `${name}: la matriz de correlación contiene valores no finitos`);
      if (Math.abs(matrix[i][j] - matrix[j][i]) > 1e-9) throw fail('NOT_PD', `${name}: la matriz de correlación no es simétrica`);
    }
    if (Math.abs(matrix[i][i] - 1) > 1e-9) throw fail('NOT_PD', `${name}: la diagonal de la matriz de correlación debe ser 1`);
  }
  const L = cholesky(matrix);
  if (!L) {
    throw fail('NOT_PD', `${name}: la matriz de correlación no es definida positiva; usa la que devuelve estimateCorrelation (ya reparada).`);
  }
  // Inversa de L (triangular inferior) y ln det R = 2·Σ ln L_ii.
  const Li = new Float64Array(d * d);
  let logDet = 0;
  for (let c = 0; c < d; c++) {
    Li[c * d + c] = 1 / L[c][c];
    for (let r = c + 1; r < d; r++) {
      let s = 0;
      for (let m = c; m < r; m++) s -= L[r][m] * Li[m * d + c];
      Li[r * d + c] = s / L[r][r];
    }
    logDet += 2 * Math.log(L[c][c]);
  }

  // Rangos → clave entera 2·rango (los rangos medios de los empates son múltiplos de ½).
  // Clave canónica c = min(clave, 2(n+1) − clave): u ≤ ½; el signo recupera la otra mitad.
  const K = 2 * (n + 1);
  const slot = new Int32Array(n + 2).fill(-1);
  const canonKeys = [];
  const ci = new Int32Array(n * d);
  const sg = new Int8Array(n * d);
  for (let j = 0; j < d; j++) {
    const r = rank(cols[j]);
    for (let t = 0; t < n; t++) {
      const key = Math.round(2 * r[t]);
      const c = key <= n + 1 ? key : K - key;
      let s = slot[c];
      if (s < 0) {
        s = canonKeys.length;
        slot[c] = s;
        canonKeys.push(c);
      }
      ci[t * d + j] = s;
      sg[t * d + j] = key < n + 1 ? -1 : key > n + 1 ? 1 : 0;
    }
  }
  const m = canonKeys.length;
  const uc = new Float64Array(m);
  const wc = new Float64Array(m); // puntuación normal Φ⁻¹(u) ≤ 0
  let wMin = 0;
  for (let s = 0; s < m; s++) {
    uc[s] = canonKeys[s] / K;
    wc[s] = canonKeys[s] === n + 1 ? 0 : normInv(uc[s]);
    if (wc[s] < wMin) wMin = wc[s];
  }
  return { n, d, Li, logDet, ci, sg, m, uc, wc, wMin, xc: new Float64Array(m), lc: new Float64Array(m), xrow: new Float64Array(d), hermite: null };
}

/** Log-verosimilitud de la cópula gaussiana. */
function gaussianLogLik(P) {
  const { n, d, Li, ci, sg, wc, xrow } = P;
  let acc = 0;
  for (let t = 0; t < n; t++) {
    const base = t * d;
    let own = 0;
    for (let j = 0; j < d; j++) {
      const x = sg[base + j] * wc[ci[base + j]];
      xrow[j] = x;
      own += x * x;
    }
    let quad = 0;
    for (let i = 0; i < d; i++) {
      let y = 0;
      const row = i * d;
      for (let j = 0; j <= i; j++) y += Li[row + j] * xrow[j];
      quad += y * y;
    }
    acc += own - quad;
  }
  return 0.5 * acc - 0.5 * n * P.logDet;
}

/** Posiciones de cada u canónico en la tabla de Hermite (no dependen de ν). */
function hermiteLayout(P) {
  const knots = HERMITE_KNOTS;
  const h = -P.wMin / (knots - 1);
  const cell = new Int32Array(P.m);
  const frac = new Float64Array(P.m);
  for (let s = 0; s < P.m; s++) {
    const pos = (P.wc[s] - P.wMin) / h;
    let c = Math.floor(pos);
    if (c > knots - 2) c = knots - 2;
    if (c < 0) c = 0;
    cell[s] = c;
    frac[s] = pos - c;
  }
  return { knots, h, cell, frac, xs: new Float64Array(knots), ds: new Float64Array(knots) };
}

/**
 * Rellena P.xc (cuantiles t de los u canónicos) y P.lc (ln(1 + x²/ν)).
 * exact = true: tInv en cada u. exact = false: interpolación cúbica de Hermite de
 * x(w) = T_ν⁻¹(Φ(w)) sobre una rejilla uniforme en la puntuación normal w, con valores y
 * derivadas exactos en los nodos (dx/dw = φ(w)/f_ν(x)). Con 513 nodos el error relativo de
 * la log-verosimilitud es < 1e-10 para ν ∈ [2,1, 100] y n hasta 2·10⁵ (medido); solo se usa
 * durante la búsqueda de ν: el valor final se calcula siempre con cuantiles exactos.
 */
function fillQuantiles(P, nu, exact) {
  const { m, uc, xc, lc } = P;
  if (exact) {
    for (let s = 0; s < m; s++) xc[s] = uc[s] === 0.5 ? 0 : tInv(uc[s], nu);
  } else {
    if (!P.hermite) P.hermite = hermiteLayout(P);
    const { knots, h, cell, frac, xs, ds } = P.hermite;
    const logC = lgamma(0.5 * (nu + 1)) - lgamma(0.5 * nu) - 0.5 * Math.log(nu * Math.PI);
    for (let g = 0; g < knots; g++) {
      const w = g === knots - 1 ? 0 : P.wMin + g * h;
      const x = w === 0 ? 0 : tInv(normCdf(w), nu);
      xs[g] = x;
      ds[g] = (h * normPdf(w)) / Math.exp(logC - 0.5 * (nu + 1) * Math.log1p((x * x) / nu));
    }
    for (let s = 0; s < m; s++) {
      const c = cell[s];
      const a = frac[s];
      const b = 1 - a;
      xc[s] = b * b * ((1 + 2 * a) * xs[c] + a * ds[c]) + a * a * ((3 - 2 * a) * xs[c + 1] - b * ds[c + 1]);
    }
  }
  for (let s = 0; s < m; s++) lc[s] = Math.log1p((xc[s] * xc[s]) / nu);
}

/** Log-verosimilitud de la cópula t con ν grados de libertad. */
function tLogLik(P, nu, exact) {
  fillQuantiles(P, nu, exact);
  const { n, d, Li, ci, sg, xc, lc, xrow } = P;
  let sumOwn = 0;
  let sumJoint = 0;
  for (let t = 0; t < n; t++) {
    const base = t * d;
    for (let j = 0; j < d; j++) {
      const s = ci[base + j];
      xrow[j] = sg[base + j] * xc[s];
      sumOwn += lc[s];
    }
    let quad = 0;
    for (let i = 0; i < d; i++) {
      let y = 0;
      const row = i * d;
      for (let j = 0; j <= i; j++) y += Li[row + j] * xrow[j];
      quad += y * y;
    }
    sumJoint += Math.log1p(quad / nu);
  }
  const cst = lgamma(0.5 * (nu + d)) + (d - 1) * lgamma(0.5 * nu) - d * lgamma(0.5 * (nu + 1)) - 0.5 * P.logDet;
  return n * cst - 0.5 * (nu + d) * sumJoint + 0.5 * (nu + 1) * sumOwn;
}

function copulaInputs(aligned, name, window) {
  const { ids, labels, cols, n, k } = useAligned(aligned, name, window);
  if (k < 2) throw fail('ARGUMENT', `${name}: una cópula necesita al menos dos variables.`);
  requireObs(n, name, 'ajustar una cópula');
  requireVarying(cols, labels, name);
  return { ids, labels, cols, n, k };
}

/**
 * Log-verosimilitud de la cópula t en (R, ν) fijos sobre las pseudo-observaciones
 * u = rango/(n+1):
 *   Σ_t [ ln Γ((ν+d)/2) + (d−1)·ln Γ(ν/2) − d·ln Γ((ν+1)/2) − ½·ln|R|
 *         − ((ν+d)/2)·ln(1 + xᵀR⁻¹x/ν) + ((ν+1)/2)·Σ_j ln(1 + x_j²/ν) ],   x_j = T_ν⁻¹(u_j).
 */
export function tCopulaLogLik(aligned, matrix, nu) {
  const name = 'tCopulaLogLik';
  if (!(nu > 0) || !Number.isFinite(nu)) throw fail('ARGUMENT', `${name}: los grados de libertad deben ser un número positivo`);
  const { cols, n } = copulaInputs(aligned, name, null);
  return tLogLik(prepareCopula(cols, n, matrix, name), nu, true);
}

/**
 * Log-verosimilitud de la cópula gaussiana con matriz R sobre las pseudo-observaciones:
 *   Σ_t [ −½·ln|R| − ½·xᵀ(R⁻¹ − I)x ],   x_j = Φ⁻¹(u_j).
 */
export function gaussianCopulaLogLik(aligned, matrix) {
  const name = 'gaussianCopulaLogLik';
  const { cols, n } = copulaInputs(aligned, name, null);
  return gaussianLogLik(prepareCopula(cols, n, matrix, name));
}

/** Rejilla de ν para el perfil de verosimilitud (y para acotar el máximo global). */
const NU_GRID = [2.1, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50, 70, 100];

/**
 * Ajusta los grados de libertad de una cópula t con la matriz de correlación fija
 * (estimador en dos etapas) y la compara con la cópula gaussiana de la misma matriz.
 *
 * @param {{ ids: string[], t: Float64Array, Z: Float64Array[] }} aligned
 * @param {number[][]} [matrix] correlación de la cópula (definida positiva); por defecto,
 *   la de Kendall (`estimateCorrelation(aligned, { method: 'kendall' }).matrix`).
 * @param {{ window?: number|null }} [opts]
 */
export function fitTCopula(aligned, matrix = null, { window = null } = {}) {
  const name = 'fitTCopula';
  const { cols, n, k: d } = copulaInputs(aligned, name, window);
  const warnings = [];
  let R = matrix;
  if (R == null) {
    R = estimateCorrelation(aligned, { method: 'kendall', window }).matrix;
  }
  const P = prepareCopula(cols, n, R, name);
  const fast = P.m > HERMITE_KNOTS;
  const ll = (nu) => {
    const v = tLogLik(P, nu, !fast);
    if (!Number.isFinite(v)) throw fail('NOT_FINITE', `${name}: la verosimilitud no es finita (¿matriz de correlación casi singular?).`);
    return v;
  };

  // 1) Rejilla: perfil de verosimilitud y acotación del máximo global.
  const profile = NU_GRID.map((nu) => ({ nu, logLik: ll(nu) }));
  let best = 0;
  for (let g = 1; g < profile.length; g++) if (profile[g].logLik > profile[best].logLik) best = g;

  // 2) Brent en ln ν dentro del tramo de la rejilla que contiene el máximo.
  const lo = Math.log(NU_GRID[Math.max(0, best - 1)]);
  const hi = Math.log(NU_GRID[Math.min(NU_GRID.length - 1, best + 1)]);
  const opt = brentMin((s) => -ll(Math.exp(s)), lo, hi, 1e-5);
  let nu = Math.exp(opt.x);
  let llSearch = -opt.fx;
  if (profile[best].logLik >= llSearch) {
    nu = NU_GRID[best];
    llSearch = profile[best].logLik;
  }
  // Extremos del intervalo: si la verosimilitud sigue subiendo hacia el borde, el óptimo es el borde.
  for (const edge of [0, NU_GRID.length - 1]) {
    if (profile[edge].logLik >= llSearch) {
      nu = NU_GRID[edge];
      llSearch = profile[edge].logLik;
    }
  }
  nu = Math.min(NU_MAX, Math.max(NU_MIN, nu));
  const relEdge = 1e-4;
  const atBound = nu <= NU_MIN * (1 + relEdge) ? 'lower' : nu >= NU_MAX * (1 - relEdge) ? 'upper' : null;
  if (atBound === 'lower') nu = NU_MIN;
  if (atBound === 'upper') nu = NU_MAX;

  // 3) Intervalo del 95 % por perfil de verosimilitud: primer cruce de ℓ(ν) con ℓ_max − 1,92
  //    a cada lado del óptimo, acotado con la rejilla y afinado en la escala ln ν.
  const target = llSearch - HALF_CHI2_95;
  const crossing = (dir) => {
    let sIn = Math.log(nu);
    let gIn = HALF_CHI2_95;
    for (let g = dir < 0 ? profile.length - 1 : 0; g >= 0 && g < profile.length; g += dir) {
      const pt = profile[g];
      if (dir < 0 ? pt.nu >= nu : pt.nu <= nu) continue;
      const gOut = pt.logLik - target;
      if (gOut < 0) {
        return Math.exp(findRoot((s) => ll(Math.exp(s)) - target, sIn, gIn, Math.log(pt.nu), gOut, 1e-5, 1e-7));
      }
      sIn = Math.log(pt.nu);
      gIn = gOut;
    }
    return null; // la verosimilitud no cae 1,92 puntos antes del borde
  };
  const nuLow = crossing(-1) ?? NU_MIN;
  const nuHigh = crossing(1) ?? NU_MAX;

  // 4) Valores finales con cuantiles exactos.
  const logLik = fast ? tLogLik(P, nu, true) : llSearch;
  const logLikGaussian = gaussianLogLik(P);
  const nCorr = (d * (d - 1)) / 2;
  const aicT = -2 * logLik + 2 * (nCorr + 1);
  const aicGaussian = -2 * logLikGaussian + 2 * nCorr;
  const lrStat = Math.max(0, 2 * (logLik - logLikGaussian));
  // ν = ∞ está en el borde del espacio paramétrico: LR ~ ½χ²₀ + ½χ²₁ → p = P(Z > √LR).
  const pValue = lrStat > 0 ? normCdf(-Math.sqrt(lrStat)) : 1;
  const prefersT = aicGaussian - aicT > 2 && nu < 30;

  if (n < SHORT_OBS) {
    warnings.push(`Solo hay ${n} observaciones comunes: los grados de libertad de la cópula t no se pueden estimar con fiabilidad.`);
  } else if (n < 100) {
    warnings.push(`Con ${n} observaciones los grados de libertad de la cópula t son muy inciertos (intervalo: ${fmt(nuLow, 1)} a ${nuHigh >= NU_MAX ? 'sin cota' : fmt(nuHigh, 1)}).`);
  }
  if (atBound === 'upper') {
    warnings.push('La verosimilitud sigue creciendo hasta ν = 100: los datos no muestran más dependencia en colas que una cópula gaussiana.');
  } else if (atBound === 'lower') {
    warnings.push('El ajuste se ha parado en el mínimo permitido (ν = 2,1): la dependencia en los extremos es muy fuerte; revisa si hay valores atípicos comunes.');
  }
  return {
    nu, logLik, logLikGaussian, aicT, aicGaussian, prefersT,
    nuLow, nuHigh, atBound, lrStat, pValue, nObs: n, dim: d, profile, warnings,
  };
}

// ═══════════════════════ Correlación móvil y estabilidad ═══════════════════════

/**
 * Correlación de Pearson en ventana móvil entre dos variables (O(n)).
 * @param {{ ids: string[], t: Float64Array, Z: Float64Array[] }} aligned
 * @param {number|string} i índice o id de la primera variable
 * @param {number|string} j índice o id de la segunda
 * @param {number} window nº de observaciones por ventana (entero, 3 ≤ window ≤ n)
 * @returns {{ t: Float64Array, rho: Float64Array, window: number, nInvalid: number }}
 *   Un punto por ventana completa: t = fecha de la última observación de la ventana.
 */
export function rollingCorrelation(aligned, i, j, window) {
  const name = 'rollingCorrelation';
  const { ids, cols, t, n } = useAligned(aligned, name);
  const a = resolveIndex(ids, i, name);
  const b = resolveIndex(ids, j, name);
  if (!Number.isInteger(window) || window < 3) {
    throw fail('ARGUMENT', `${name}: la ventana debe ser un número entero de observaciones ≥ 3`);
  }
  if (window > n) {
    throw fail('TOO_FEW_OBS', `${name}: la ventana (${window}) es mayor que el número de observaciones comunes (${n}).`);
  }
  if (!t) throw fail('ARGUMENT', `${name}: la alineación no trae las fechas (t)`);
  const full = rollingCorr(cols[a], cols[b], window);
  const rho = full.slice(window - 1);
  let nInvalid = 0;
  for (let p = 0; p < rho.length; p++) if (Number.isNaN(rho[p])) nInvalid++;
  return { t: t.slice(window - 1), rho, window, nInvalid };
}

/** Estadístico bruto de un par con el método pedido. */
function pairStat(x, y, method) {
  if (method === 'pearson') return pearson(x, y);
  return corrMatrix([x, y], method)[0][1];
}

/**
 * ¿Es estable la correlación? Contraste de Fisher de igualdad de la correlación en la
 * primera y la segunda mitad de la muestra.
 * @param {{ ids: string[], t: Float64Array, Z: Float64Array[] }} aligned
 * @param {number|string} i índice o id
 * @param {number|string} j índice o id
 * @param {{ method?: 'pearson'|'spearman'|'kendall', robust?: boolean }} [opts]
 * @returns {{ firstHalf: number, secondHalf: number, zDiff: number, pValue: number,
 *             nFirst: number, nSecond: number, unstable: boolean, method: string, warnings: string[] }}
 *   firstHalf/secondHalf en la escala de ρ (convertidas si el método es de rangos).
 */
export function correlationStability(aligned, i, j, { method = 'pearson', robust = true } = {}) {
  const name = 'correlationStability';
  if (!METHODS.includes(method)) throw fail('ARGUMENT', `${name}: método desconocido «${method}»`);
  const { ids, labels, cols, n } = useAligned(aligned, name);
  const a = resolveIndex(ids, i, name);
  const b = resolveIndex(ids, j, name);
  const n1 = Math.floor(n / 2);
  const n2 = n - n1;
  if (n1 < MIN_OBS) {
    throw fail('TOO_FEW_OBS', `${name}: se necesitan al menos ${2 * MIN_OBS} observaciones comunes para comparar las dos mitades (hay ${n}).`);
  }
  const halves = [
    [cols[a].subarray(0, n1), cols[b].subarray(0, n1)],
    [cols[a].subarray(n1), cols[b].subarray(n1)],
  ];
  const stats = halves.map(([x, y], h) => {
    if (isConstant(x) || isConstant(y)) {
      throw fail('CONSTANT', `${name}: «${labels[isConstant(x) ? a : b]}» es constante en la ${h === 0 ? 'primera' : 'segunda'} mitad de la muestra.`);
    }
    return pairStat(x, y, method);
  });
  const kappa = halves.map(([x, y], h) => (
    method === 'pearson' && robust ? pearsonInflation(unitVariance(x), unitVariance(y), stats[h]) : 1
  ));
  const se1 = fisherSe(method, stats[0], n1, kappa[0]);
  const se2 = fisherSe(method, stats[1], n2, kappa[1]);
  const z1 = Math.atanh(clampUnit(stats[0]));
  const z2 = Math.atanh(clampUnit(stats[1]));
  let zDiff;
  if (z1 === z2) zDiff = 0; // incluye el caso ±∞ en ambas mitades
  else zDiff = (z1 - z2) / Math.sqrt(se1 * se1 + se2 * se2);
  const pValue = Number.isFinite(zDiff) ? Math.min(1, 2 * normCdf(-Math.abs(zDiff))) : 0;
  const warnings = [];
  if (n1 < SHORT_OBS) {
    warnings.push(`Cada mitad tiene solo ${n1} observaciones: el contraste de estabilidad tiene muy poca potencia.`);
  }
  const conv = CONVERT[method];
  return {
    firstHalf: conv(stats[0]), secondHalf: conv(stats[1]), zDiff, pValue,
    nFirst: n1, nSecond: n2, unstable: pValue < 0.05, method, warnings,
  };
}

// ═════════════════════════════════ Resumen ═════════════════════════════════

const plain = (M) => M.map((row) => Array.from(row));

/**
 * Resumen serializable de la dependencia estimada: lo que se guarda en
 * `project.dependence.estimated` y lo que cita el informe metodológico.
 *
 * @param {{ estimate: object, tail?: object[]|null, tCopula?: object|null, stability?: object[]|null, at?: number|null }} parts
 *   estimate: resultado de estimateCorrelation (obligatorio); tail: de tailDependence;
 *   tCopula: de fitTCopula; stability: [{ i, j, …correlationStability }] de los pares que
 *   se hayan contrastado; at: marca de tiempo (ms) que quiera anotar quien llama.
 * @returns {{
 *   ids: string[], method: string, nObs: number, window: number|null, at: number|null,
 *   matrix: number[][], repaired: boolean, minEigenvalue: number,
 *   pairs: { i, j, idI, idJ, rho, ciLow, ciHigh, pValue, significant }[],
 *   tail: null | { i, j, q, nTail, lower, upper, gaussianExpected, z, corner, excess }[],
 *   tailExcess: null | { q, nTail, count, pairs, maxZ, reliable },
 *   tCopula: null | { nu, nuLow, nuHigh, logLik, logLikGaussian, aicT, aicGaussian, prefersT, pValue },
 *   stability: null | { i, j, firstHalf, secondHalf, pValue, unstable }[],
 *   suggestedMode: 'independent'|'gaussian'|'t', reasons: string[], warnings: string[] }}
 *   `tail[]`: para cada par, las dos esquinas que corresponden al signo de su correlación
 *   (`corner`: 'same' = lower/upper son coincidencias cola baja–baja y alta–alta; 'opposite'
 *   = baja–alta y alta–baja); `z` = el mayor de los dos z; `excess` = z > 2 y cola fiable.
 */
export function summarizeDependence({ estimate, tail = null, tCopula = null, stability = null, at = null } = {}) {
  const name = 'summarizeDependence';
  if (!estimate || !Array.isArray(estimate.matrix) || !Array.isArray(estimate.pairs)) {
    throw fail('ARGUMENT', `${name}: falta la estimación de correlaciones (resultado de estimateCorrelation)`);
  }
  const warnings = [...(estimate.warnings ?? [])];
  const reasons = [];
  const nPairs = estimate.pairs.length;
  const pairs = estimate.pairs.map((p) => ({
    i: p.i, j: p.j, idI: p.idI, idJ: p.idJ,
    rho: p.rho, ciLow: p.ciLow, ciHigh: p.ciHigh, pValue: p.pValue,
    significant: p.pValue < 0.05,
  }));

  let tailOut = null;
  let tailExcess = null;
  if (Array.isArray(tail) && tail.length > 0) {
    tailOut = tail.map((e) => {
      const opposite = e.rho < 0;
      const lower = opposite ? e.lowerUpper : e.lower;
      const upper = opposite ? e.upperLower : e.upper;
      const expected = opposite ? e.gaussianExpectedOpposite : e.gaussianExpected;
      const zs = (opposite ? [e.zLowerUpper, e.zUpperLower] : [e.zLower, e.zUpper]).filter((v) => v != null);
      const z = zs.length ? Math.max(...zs) : null;
      return {
        i: e.i, j: e.j, q: e.q, nTail: e.nTail, lower, upper, gaussianExpected: expected, z,
        corner: opposite ? 'opposite' : 'same',
        excess: Boolean(e.reliable) && z != null && z > 2,
      };
    });
    const flagged = tailOut.filter((e) => e.excess);
    const zAll = tailOut.map((e) => e.z).filter((v) => v != null);
    const reliable = tail.every((e) => e.reliable);
    tailExcess = {
      q: tail[0].q, nTail: tail[0].nTail, count: flagged.length, pairs: tailOut.length,
      maxZ: zAll.length ? Math.max(...zAll) : null, reliable,
    };
    if (!reliable) {
      warnings.push(`En la cola del ${fmt(100 * tail[0].q, 1)} % solo caen ${tail[0].nTail} observaciones: los coeficientes de cola son orientativos.`);
    }
  }

  let tOut = null;
  if (tCopula) {
    tOut = {
      nu: tCopula.nu, nuLow: tCopula.nuLow ?? null, nuHigh: tCopula.nuHigh ?? null,
      logLik: tCopula.logLik, logLikGaussian: tCopula.logLikGaussian,
      aicT: tCopula.aicT, aicGaussian: tCopula.aicGaussian,
      prefersT: Boolean(tCopula.prefersT), pValue: tCopula.pValue ?? null,
    };
    for (const w of tCopula.warnings ?? []) if (!warnings.includes(w)) warnings.push(w);
  }

  let stabOut = null;
  if (Array.isArray(stability) && stability.length > 0) {
    stabOut = stability.map((e) => ({
      i: e.i, j: e.j, firstHalf: e.firstHalf, secondHalf: e.secondHalf, pValue: e.pValue, unstable: Boolean(e.unstable),
    }));
    // Aviso solo para los cambios claros (corrección de Bonferroni por el nº de pares contrastados).
    const names = estimate.labels ?? estimate.ids;
    for (const e of stabOut) {
      if (e.pValue < 0.05 / stabOut.length) {
        warnings.push(
          `La correlación entre «${names[e.i]}» y «${names[e.j]}» no es estable: ${fmt(e.firstHalf, 2)} en la primera mitad de la muestra ` +
          `y ${fmt(e.secondHalf, 2)} en la segunda. Valora estimarla solo con el tramo reciente (ventana).`,
        );
      }
    }
  }

  // Sugerencia de modo: sin correlaciones significativas (Bonferroni) → independiente;
  // si la cópula t gana con claridad → t; en otro caso → gaussiana.
  const alpha = nPairs > 0 ? 0.05 / nPairs : 0.05;
  const strong = pairs.filter((p) => p.pValue < alpha);
  const maxAbs = pairs.reduce((m, p) => Math.max(m, Math.abs(p.rho)), 0);
  let suggestedMode;
  if (nPairs === 0 || strong.length === 0) {
    suggestedMode = 'independent';
    reasons.push(
      nPairs === 0
        ? 'Solo hay una variable con shocks: no hay dependencia que modelizar.'
        : `Ninguna de las ${nPairs} correlaciones es significativa (la mayor en valor absoluto es ${fmt(maxAbs, 2)}): se pueden simular las variables de forma independiente.`,
    );
  } else {
    reasons.push(`${strong.length} de ${nPairs} correlaciones son claramente distintas de cero (la mayor en valor absoluto es ${fmt(maxAbs, 2)}): hay que simular las variables de forma conjunta.`);
    if (tOut && tOut.prefersT) {
      suggestedMode = 't';
      reasons.push(`La cópula t (ν ≈ ${fmt(tOut.nu, 1)}) ajusta mejor que la gaussiana (AIC ${fmt(tOut.aicT, 1)} frente a ${fmt(tOut.aicGaussian, 1)}): los movimientos extremos tienden a coincidir.`);
    } else {
      suggestedMode = 'gaussian';
      if (tOut) reasons.push(`La cópula t no mejora a la gaussiana de forma apreciable (ν ≈ ${fmt(tOut.nu, 1)}; AIC ${fmt(tOut.aicT, 1)} frente a ${fmt(tOut.aicGaussian, 1)}): basta la cópula gaussiana.`);
    }
    if (suggestedMode === 't' && stabOut && stabOut.some((e) => e.pValue < 0.05 / stabOut.length)) {
      reasons.push('Ojo: alguna correlación cambia a lo largo de la muestra, y eso por sí solo hace que los extremos parezcan coincidir más; comprueba el ajuste con el tramo reciente.');
    }
    if (tailExcess && tailExcess.count > 0) {
      reasons.push(`En ${tailExcess.count} de ${tailExcess.pairs} pares los extremos coinciden más de lo que predice una cópula gaussiana (cola del ${fmt(100 * tailExcess.q, 1)} %).`);
    } else if (tailExcess) {
      reasons.push(`La coincidencia de extremos (cola del ${fmt(100 * tailExcess.q, 1)} %) es compatible con una cópula gaussiana.`);
    }
  }

  return {
    ids: estimate.ids.slice(),
    method: estimate.method,
    nObs: estimate.nObs,
    window: estimate.window ?? null,
    at,
    matrix: plain(estimate.matrix),
    repaired: Boolean(estimate.repaired),
    minEigenvalue: estimate.minEigenvalue,
    pairs,
    tail: tailOut,
    tailExcess,
    tCopula: tOut,
    stability: stabOut,
    suggestedMode,
    reasons,
    warnings,
  };
}

/**
 * Análisis completo de la dependencia en una llamada: correlaciones, colas, cópula t,
 * estabilidad de cada par y resumen. Solo lanza si no se puede estimar la matriz de
 * correlación (alineación vacía, serie constante, menos de 5 observaciones…); las piezas
 * posteriores que no se puedan calcular quedan en null (o fuera de `stability`) y el
 * motivo se añade a `summary.warnings`.
 *
 * @param {{ ids: string[], t: Float64Array, Z: Float64Array[] }} aligned
 * @param {{ method?: 'pearson'|'spearman'|'kendall', window?: number|null, q?: number,
 *           level?: number, robust?: boolean, at?: number|null }} [opts]
 * @returns {{ estimate: object, tail: object[]|null, tCopula: object|null,
 *             stability: object[], summary: object }}
 */
export function analyzeDependence(aligned, { method = 'pearson', window = null, q = 0.05, level = 0.95, robust = true, at = null } = {}) {
  const estimate = estimateCorrelation(aligned, { method, window, level, robust });
  const notes = [];
  const attempt = (fn) => {
    try {
      return fn();
    } catch (err) {
      if (!err || !err.code) throw err; // error de programación: que se vea
      const msg = String(err.message).replace(/^\w+: /, '');
      notes.push(msg.charAt(0).toUpperCase() + msg.slice(1));
      return null;
    }
  };
  let tail = null;
  let tCopula = null;
  const stability = [];
  if (estimate.pairs.length > 0) {
    tail = attempt(() => tailDependence(aligned, q, { matrix: estimate.matrix, window }));
    tCopula = attempt(() => fitTCopula(aligned, estimate.matrix, { window }));
    // La estabilidad se contrasta sobre el mismo tramo que se ha usado para estimar.
    const n = estimate.nObs;
    const off = aligned.Z[0].length - n;
    const used = off > 0
      ? { ...aligned, t: aligned.t ? aligned.t.subarray(off) : aligned.t, Z: aligned.Z.map((c) => c.subarray(off)) }
      : aligned;
    let failed = null;
    for (const p of estimate.pairs) {
      try {
        stability.push({ i: p.i, j: p.j, idI: p.idI, idJ: p.idJ, ...correlationStability(used, p.i, p.j, { method, robust }) });
      } catch (err) {
        if (!err || !err.code) throw err;
        failed = err;
      }
    }
    if (failed && stability.length === 0) {
      const msg = String(failed.message).replace(/^\w+: /, '');
      notes.push(msg.charAt(0).toUpperCase() + msg.slice(1));
    }
  }
  const summary = summarizeDependence({ estimate, tail, tCopula, stability, at });
  for (const m of notes) if (!summary.warnings.includes(m)) summary.warnings.push(m);
  return { estimate, tail, tCopula, stability, summary };
}
