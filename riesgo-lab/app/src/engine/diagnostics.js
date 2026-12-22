// Diagnóstico de una serie: las medidas y contrastes que responden a las preguntas de
// modelización (¿revierte a un nivel?, ¿la volatilidad se agrupa?, ¿colas gruesas?, ¿saltos?,
// ¿patrón horario, semanal o anual?). Es la evidencia sobre la que decide el consejero.
//
// ───────────────────────────── API pública ─────────────────────────────
//
//   diagnose({ t, y, freq }, opts = {}) → Diagnostics
//        t: epoch ms (hora de pared codificada como UTC), y: valores, freq: código de
//        core/time.js (si falta se detecta). No lanza errores: con entradas raras (serie
//        constante, muy corta, con NaN, sin fechas…) devuelve lo que se pueda calcular y lo
//        explica en `notes` (castellano). Los puntos con y no finito se descartan.
//        opts: { maxAcfLag = 60, maxTestObs = 50 000 }
//
//   summarizeDiagnostics(d) → objeto pequeño y serializable (sin arrays tipados ni NaN)
//        para guardar con la variable y para enviar a un asistente de IA.
//
//   DIAG_THRESHOLDS   todos los umbrales numéricos que usa el diagnóstico (para citarlos).
//
//   fitStudentT(x) → { nu, loc, scale, logLik, logLikNormal, atBound, nObs }
//        t de Student con posición y escala por máxima verosimilitud.
//   detectJumps(r, ppy = 1, sigmas = 3,5) → bloque `jumps`
//
// ───────────────────────────── Diagnostics ─────────────────────────────
//
// {
//   n, freq, start, end, ppy,                  // n = puntos válidos; start/end en ms
//   notes: string[],                           // avisos y decisiones tomadas, en castellano
//   quality: {
//     missing,                                 // valores no numéricos descartados
//     duplicates,                              // puntos que caen en el mismo instante de la rejilla que el anterior
//     gaps, missingSteps,                      // nº de huecos y nº total de pasos que faltan
//     gapList: [{ i, t, missingSteps }],       // primeros 20 huecos (i = índice del punto posterior al hueco)
//     zeros, negatives, nonPositive,
//     constantRuns, constantRunPoints, longestConstantRun,   // rachas de ≥ 5 valores iguales
//     constantRunList: [{ i, t, length, value }],            // primeras 20
//     outliers: [{ i, t, y, z }],              // rendimientos a más de 6 desviaciones robustas (MAD);
//                                              // i = índice del punto de llegada; los 50 mayores |z|
//     outlierCount, robustSigma, hasTimes, unsorted
//   },
//   level:    { describe, adf, kpss, ar1: { phi, c, sigma, stderr, mu, halfLifeSteps, nObs }, acf, pacf },
//   levelLog: lo mismo sobre ln(y), o null si hay valores ≤ 0,
//   canLog,                                    // todos los valores > 0
//   returns: {
//     kind: 'log' | 'diff',                    // ln(y_t/y_{t−1}) si canLog; si no, y_t − y_{t−1}
//     t, r,                                    // Float64Array; t[i] = instante de llegada
//     describe, annualVol,                     // std·√ppy (en unidades de precio si kind = 'diff')
//     jb, ljungBox, acf, pacf,
//     squared: { ljungBox, acf },              // sobre (r − media)²
//     archLM,
//     leverage: { corr, z, pValue, significant, direction, nObs },
//                                              // corr(r_t, r²_{t+1}); z robusto a colas gruesas;
//                                              // direction: 'negative' (las caídas suben la volatilidad),
//                                              // 'positive' (las subidas) o null si no es significativo
//     tFit: { nu, loc, scale, logLik, logLikNormal, atBound, nObs },
//     jumps: { threshold, count, expected, idx, perYear, meanSize, stdSize,
//              sigmas, sigmaClean, lambda, up, down, varShare, iterations }
//   },
//   seasonality: {
//     basis: 'level' | 'returns',              // sobre qué se ha medido
//     hod | dow | moy: null | { strength, pValue, profile, counts, stat, levels, consistency,
//                               significant, basis },
//     any
//   },
//   rollingVol: { window, t, values },         // anualizada; sin los NaN iniciales
//   flags: { stationary, meanReverting, archEffects, fatTails, jumps, asymmetry, seasonal,
//            shortSample, hasNonPositive,
//            adfRejects, kpssRejects, stationaryLog }   // stationaryLog: null si !canLog
// }
//
// Detalles de cada bloque junto a su función.
// ────────────────────────────────────────────────────────────────────────

import { describe, mean, acf, pacf, rollingStd, sortedCopy, quantile } from './core/stats.js';
import { lgamma, normCdf } from './core/special.js';
import {
  FREQS, periodsPerYear, detectFreq, nextTime, timeFeatures, seasonalComponentsFor, MS,
} from './core/time.js';
import { adf, kpss, jarqueBera, ljungBox, archLM, kruskalWallis, ALPHA } from './tests.js';

/** Umbrales del diagnóstico. El consejero y la interfaz los citan desde aquí. */
export const DIAG_THRESHOLDS = Object.freeze({
  alpha: ALPHA,                 // nivel de significación de los contrastes (campo `reject`)
  minObs: 10,                   // por debajo, el diagnóstico avisa de que no es fiable
  constantRunMin: 5,            // valores iguales consecutivos para contar una racha
  outlierRobustZ: 6,            // desviaciones robustas (MAD) para marcar un atípico
  outlierListMax: 50,
  listMax: 20,                  // tamaño máximo de las listas de huecos y rachas
  acfMaxLag: 60,                // retardos de ACF/PACF: min(60, n/4)
  acfMaxFraction: 0.25,
  ljungBoxLags: 10,
  archLags: 5,
  leverageZ: 2.5758293035489004, // |z| del efecto apalancamiento (bilateral al 1 %)
  jumpSigma: 3.5,               // filtro iterativo de saltos
  jumpMinCount: 3,
  jumpExcessRatio: 3,           // saltos observados / esperados bajo normalidad
  fatTailExcessKurt: 1,
  fatTailNu: 10,
  tNuMin: 1,                    // intervalo de búsqueda de los grados de libertad
  tNuMax: 200,
  seasonPValue: 0.01,
  seasonMinStrength: 0.02,
  seasonMinCycles: 2,           // ciclos completos necesarios para medir un componente
  halfLifeFraction: 0.25,       // vida media < 25 % de la muestra ⇒ reversión apreciable
  shortSample: Object.freeze({ QH: 250, H: 250, D: 250, B: 250, W: 60, M: 60, Q: 20, Y: 20 }),
  rollingVolMinWindow: 20,      // ventana ≈ un mes de datos, nunca menos de 20 puntos
  maxTestObs: 50000,            // los contrastes pesados usan como mucho estos puntos
});

const TH = DIAG_THRESHOLDS;
const LN_PI = 1.1447298858494002;
const LN_2PI = 1.8378770664093456;

// ═════════════════════════════════════════════════════════════════════════════════════
// Utilidades
// ═════════════════════════════════════════════════════════════════════════════════════

function nanTest(id, error) {
  return { id, name: id, h0: '', stat: NaN, pValue: NaN, reject: false, error };
}

/** Ejecuta un contraste sin dejar escapar excepciones. */
function safeTest(id, fn) {
  try {
    return fn();
  } catch (e) {
    return nanTest(id, 'No se ha podido calcular.');
  }
}

function fmtDate(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const p = (v) => String(v).padStart(2, '0');
  const date = `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  return d.getUTCHours() || d.getUTCMinutes() ? `${date} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : date;
}

/** Nº de pasos de rejilla entre dos instantes (0 = mismo periodo, 1 = consecutivos). */
function stepsBetween(a, b, freq) {
  if (b <= a) return 0;
  switch (freq) {
    case 'QH': case 'H': case 'D': case 'W':
      return Math.round((b - a) / FREQS[freq].ms);
    case 'B': {
      let steps = 0;
      let cur = a;
      while (cur < b - 1000 && steps < 100000) {
        cur = nextTime(cur, 'B');
        steps++;
      }
      return steps;
    }
    case 'M': case 'Q': case 'Y': {
      // Por meses de calendario: tolera fechas a fin de mes, a día 1 o a mitad de mes.
      const da = new Date(a);
      const db = new Date(b);
      const months = (db.getUTCFullYear() - da.getUTCFullYear()) * 12 + (db.getUTCMonth() - da.getUTCMonth());
      const per = freq === 'M' ? 1 : freq === 'Q' ? 3 : 12;
      return Math.round(months / per);
    }
    default:
      return 1;
  }
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Preparación de la serie
// ═════════════════════════════════════════════════════════════════════════════════════

function prepare(series, notes) {
  const yIn = series && series.y ? series.y : [];
  const tIn = series && series.t ? series.t : null;
  const nIn = yIn.length;
  let hasTimes = !!tIn && tIn.length === nIn && nIn > 0;
  if (hasTimes) {
    let finite = 0;
    for (let i = 0; i < nIn; i++) if (Number.isFinite(tIn[i])) finite++;
    if (finite < nIn / 2) hasTimes = false;
  }
  let kept = 0;
  for (let i = 0; i < nIn; i++) {
    if (Number.isFinite(yIn[i]) && (!hasTimes || Number.isFinite(tIn[i]))) kept++;
  }
  let t = new Float64Array(kept);
  let y = new Float64Array(kept);
  let k = 0;
  let unsorted = false;
  for (let i = 0; i < nIn; i++) {
    if (Number.isFinite(yIn[i]) && (!hasTimes || Number.isFinite(tIn[i]))) {
      y[k] = yIn[i];
      t[k] = hasTimes ? tIn[i] : k;
      if (hasTimes && k > 0 && t[k] < t[k - 1]) unsorted = true;
      k++;
    }
  }
  const missing = nIn - kept;
  if (missing > 0) {
    notes.push(missing === 1
      ? 'Se ha descartado 1 punto sin valor numérico.'
      : `Se han descartado ${missing} puntos sin valor numérico.`);
  }
  if (unsorted) {
    const idx = new Uint32Array(kept);
    for (let i = 0; i < kept; i++) idx[i] = i;
    idx.sort((a, b) => t[a] - t[b] || a - b);
    const t2 = new Float64Array(kept);
    const y2 = new Float64Array(kept);
    for (let i = 0; i < kept; i++) {
      t2[i] = t[idx[i]];
      y2[i] = y[idx[i]];
    }
    t = t2;
    y = y2;
    notes.push('Las fechas no estaban en orden: la serie se ha ordenado por fecha antes de analizarla.');
  }

  let freq = series && typeof series.freq === 'string' && FREQS[series.freq] ? series.freq : null;
  if (!freq && hasTimes) {
    freq = detectFreq(t).freq;
    if (freq) notes.push(`No se indicó la frecuencia: se ha detectado «${FREQS[freq].label.toLowerCase()}».`);
  }
  if (!freq) {
    freq = 'D';
    notes.push('No se ha podido determinar la frecuencia de la serie: se supone diaria para anualizar.');
  }
  if (!hasTimes) {
    const step = FREQS[freq].ms;
    for (let i = 0; i < kept; i++) t[i] = i * step;
    if (nIn > 0) notes.push('La serie no trae fechas válidas: no se analizan huecos ni estacionalidad.');
  }
  return { t, y, freq, missing, hasTimes, unsorted };
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Calidad de los datos
// ═════════════════════════════════════════════════════════════════════════════════════

function qualityBlock(t, y, freq, prep, notes) {
  const n = y.length;
  let zeros = 0;
  let negatives = 0;
  for (let i = 0; i < n; i++) {
    if (y[i] === 0) zeros++;
    else if (y[i] < 0) negatives++;
  }

  let duplicates = 0;
  let gaps = 0;
  let missingSteps = 0;
  const gapList = [];
  if (prep.hasTimes) {
    for (let i = 1; i < n; i++) {
      const steps = stepsBetween(t[i - 1], t[i], freq);
      if (steps === 0) duplicates++;
      else if (steps > 1) {
        gaps++;
        missingSteps += steps - 1;
        if (gapList.length < TH.listMax) gapList.push({ i, t: t[i], missingSteps: steps - 1 });
      }
    }
  }

  let constantRuns = 0;
  let constantRunPoints = 0;
  let longestConstantRun = n > 0 ? 1 : 0;
  const constantRunList = [];
  let runStart = 0;
  for (let i = 1; i <= n; i++) {
    if (i < n && y[i] === y[i - 1]) continue;
    const len = i - runStart;
    if (len > longestConstantRun) longestConstantRun = len;
    if (len >= TH.constantRunMin) {
      constantRuns++;
      constantRunPoints += len;
      if (constantRunList.length < TH.listMax) constantRunList.push({ i: runStart, t: t[runStart], length: len, value: y[runStart] });
    }
    runStart = i;
  }

  if (duplicates > 0) {
    notes.push(`Hay ${duplicates} ${duplicates === 1 ? 'instante repetido' : 'instantes repetidos'} (p. ej. la hora duplicada del cambio de hora de octubre).`);
  }
  if (gaps > 0) {
    notes.push(`Hay ${gaps} ${gaps === 1 ? 'hueco' : 'huecos'} en la rejilla temporal (${missingSteps} ${missingSteps === 1 ? 'paso ausente' : 'pasos ausentes'}): los rendimientos que los cruzan abarcan más de un paso.`);
  }
  if (constantRuns > 0 && constantRunPoints > 0.05 * n) {
    notes.push(`El ${Math.round((100 * constantRunPoints) / n)} % de los puntos pertenece a rachas de ${TH.constantRunMin} o más valores idénticos: puede tratarse de datos rellenados o de un precio regulado.`);
  }
  return {
    missing: prep.missing, duplicates, gaps, missingSteps, gapList,
    zeros, negatives, nonPositive: zeros + negatives,
    constantRuns, constantRunPoints, longestConstantRun, constantRunList,
    outliers: [], outlierCount: 0, robustSigma: NaN,
    hasTimes: prep.hasTimes, unsorted: prep.unsorted,
  };
}

/** Atípicos: rendimientos a más de `outlierRobustZ` desviaciones robustas de la mediana. */
function outliersInto(quality, t, y, r) {
  const m = r.length;
  if (m < 5) return;
  const s = sortedCopy(r);
  const med = quantile(s, 0.5);
  const dev = new Float64Array(m);
  for (let i = 0; i < m; i++) dev[i] = Math.abs(r[i] - med);
  dev.sort();
  let sigma = 1.482602218505602 * quantile(dev, 0.5);
  if (!(sigma > 0)) sigma = (quantile(s, 0.8413447460685429) - quantile(s, 0.15865525393145707)) / 2;
  if (!(sigma > 0)) {
    // más de dos tercios de rendimientos idénticos: desviación típica de los no nulos
    let ss = 0;
    for (let i = 0; i < m; i++) ss += (r[i] - med) * (r[i] - med);
    sigma = Math.sqrt(ss / m);
  }
  quality.robustSigma = sigma;
  if (!(sigma > 0)) return;
  const found = [];
  for (let i = 0; i < m; i++) {
    const z = (r[i] - med) / sigma;
    if (Math.abs(z) > TH.outlierRobustZ) found.push({ i: i + 1, t: t[i + 1], y: y[i + 1], z });
  }
  quality.outlierCount = found.length;
  found.sort((a, b) => Math.abs(b.z) - Math.abs(a.z));
  quality.outliers = found.slice(0, TH.outlierListMax);
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Nivel: estacionariedad y reversión
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * AR(1) por mínimos cuadrados: v_t = c + φ·v_{t−1} + e_t.
 * halfLifeSteps = −ln 2 / ln φ (pasos que tarda en deshacerse la mitad de un desvío);
 * Infinity si φ ≥ 1 (no revierte) y 0 si φ ≤ 0 (no hay memoria que deshacer).
 * mu = c/(1−φ) es el nivel de equilibrio (NaN si φ ≥ 1).
 */
function ar1Fit(v) {
  const n = v.length;
  const out = { phi: NaN, c: NaN, sigma: NaN, stderr: NaN, mu: NaN, halfLifeSteps: NaN, nObs: Math.max(n - 1, 0) };
  if (n < 4) return out;
  const m = n - 1;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < m; i++) {
    mx += v[i];
    my += v[i + 1];
  }
  mx /= m;
  my /= m;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < m; i++) {
    const a = v[i] - mx;
    const b = v[i + 1] - my;
    sxx += a * a;
    sxy += a * b;
    syy += b * b;
  }
  if (!(sxx > 0)) return out;
  const phi = sxy / sxx;
  const rss = Math.max(0, syy - phi * sxy);
  out.phi = phi;
  out.c = my - phi * mx;
  out.sigma = m > 2 ? Math.sqrt(rss / (m - 2)) : NaN;
  out.stderr = m > 2 ? Math.sqrt(rss / (m - 2) / sxx) : NaN;
  out.mu = phi < 1 ? out.c / (1 - phi) : NaN;
  out.halfLifeSteps = phi >= 1 ? Infinity : phi <= 0 ? 0 : -Math.LN2 / Math.log(phi);
  return out;
}

function levelBlock(v, maxLag, maxTestObs) {
  const n = v.length;
  const vt = n > maxTestObs ? v.subarray(n - maxTestObs) : v;
  const L = Math.max(0, Math.min(maxLag, Math.floor(n * TH.acfMaxFraction)));
  return {
    describe: describe(v),
    adf: safeTest('adf', () => adf(vt, { regression: 'c', autolag: 'AIC' })),
    kpss: safeTest('kpss', () => kpss(vt, { regression: 'c', nlags: 'auto' })),
    ar1: ar1Fit(v),
    acf: n > 0 ? acf(v, L) : new Float64Array(0),
    pacf: n > 0 ? pacf(v, L) : new Float64Array(0),
  };
}

function stationarity(level) {
  const a = level.adf;
  const k = level.kpss;
  if (!Number.isFinite(a.pValue) || !Number.isFinite(k.pValue)) return 'ambiguous';
  if (a.reject && !k.reject) return 'yes';
  if (!a.reject && k.reject) return 'no';
  return 'ambiguous';
}

// ═════════════════════════════════════════════════════════════════════════════════════
// t de Student por máxima verosimilitud
// ═════════════════════════════════════════════════════════════════════════════════════

/** Mínimo de f en [a, b] por el método de Brent, partiendo de x (a < x < b, f(x) = fx). */
function brentMin(f, a, b, x, fx, tol, maxIter) {
  const CGOLD = 0.3819660112501051;
  let w = x;
  let v = x;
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
      const etemp = e;
      e = d;
      if (!(Math.abs(p) >= Math.abs(0.5 * q * etemp) || p <= q * (a - x) || p >= q * (b - x))) {
        d = p / q;
        const u = x + d;
        if (u - a < tol2 || b - u < tol2) d = xm - x >= 0 ? tol : -tol;
        golden = false;
      }
    }
    if (golden) {
      e = x >= xm ? a - x : b - x;
      d = CGOLD * e;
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
 * Ajusta una t de Student con posición y escala: x = loc + scale·T_ν.
 *
 * Verosimilitud perfilada en ν: para cada ν, (loc, scale) se obtienen con el algoritmo EM
 * de la mezcla de escalas (versión acelerada PX-EM: pesos w_i = (ν+1)/(ν + z_i²),
 * loc = Σw·x/Σw, scale² = Σw·(x−loc)²/Σw); después se busca ν ∈ [tNuMin, tNuMax] en escala
 * logarítmica con una rejilla y el método de Brent. Si el máximo queda en un extremo se
 * indica en `atBound` ('upper' ⇒ los datos no piden colas más gruesas que la normal).
 *
 * `scale` NO es la desviación típica: std = scale·√(ν/(ν−2)) si ν > 2 (infinita si ν ≤ 2).
 * logLikNormal es la log-verosimilitud de la normal ajustada a los mismos datos: la
 * diferencia 2·(logLik − logLikNormal) mide cuánto mejora la t.
 *
 * @param {ArrayLike<number>} x datos finitos
 * @returns {{ nu: number, loc: number, scale: number, logLik: number, logLikNormal: number,
 *   atBound: 'lower'|'upper'|null, nObs: number }}
 */
export function fitStudentT(x) {
  const n = x.length;
  const out = { nu: NaN, loc: NaN, scale: NaN, logLik: NaN, logLikNormal: NaN, atBound: null, nObs: n };
  if (n < 8) return out;
  // Se trabaja con datos centrados en la mediana para no perder cifras.
  const s = sortedCopy(x);
  const med = quantile(s, 0.5);
  const c = new Float64Array(n);
  let m1 = 0;
  for (let i = 0; i < n; i++) {
    c[i] = x[i] - med;
    m1 += c[i];
  }
  if (!Number.isFinite(m1)) return out;
  m1 /= n;
  let var0 = 0;
  for (let i = 0; i < n; i++) var0 += (c[i] - m1) * (c[i] - m1);
  var0 /= n;
  if (!(var0 > 0)) return out;
  out.logLikNormal = -0.5 * n * (LN_2PI + Math.log(var0) + 1);

  let mu = 0;
  const iqr = (quantile(s, 0.75) - quantile(s, 0.25)) / 1.3489795003921634;
  let s2 = iqr > 0 ? iqr * iqr : var0;

  function em(nu, tol, maxIter) {
    for (let it = 0; it < maxIter; it++) {
      let sw = 0;
      let swx = 0;
      let swxx = 0;
      const k = nu * s2;
      for (let i = 0; i < n; i++) {
        const v = c[i];
        const dlt = v - mu;
        const w = 1 / (k + dlt * dlt);
        sw += w;
        swx += w * v;
        swxx += w * v * v;
      }
      // Los pesos reales son (ν+1)·s2 veces estos; el factor común se cancela en los cocientes.
      const muNew = swx / sw;
      let s2New = (swxx - muNew * swx) / sw;
      if (!(s2New > 0)) s2New = s2 * 1e-6;
      const done = Math.abs(muNew - mu) <= tol * Math.sqrt(s2New) && Math.abs(s2New - s2) <= tol * s2New;
      mu = muNew;
      s2 = s2New;
      if (done) break;
    }
  }
  function logLik(nu) {
    let acc = 0;
    const k = 1 / (nu * s2);
    for (let i = 0; i < n; i++) {
      const dlt = c[i] - mu;
      acc += Math.log1p(dlt * dlt * k);
    }
    return n * (lgamma(0.5 * (nu + 1)) - lgamma(0.5 * nu) - 0.5 * (Math.log(nu) + LN_PI) - 0.5 * Math.log(s2))
      - 0.5 * (nu + 1) * acc;
  }
  const negProfile = (u) => {
    const nu = Math.exp(u);
    em(nu, 1e-9, 300);
    return -logLik(nu);
  };

  const lo = Math.log(TH.tNuMin);
  const hi = Math.log(TH.tNuMax);
  const G = 12;
  let best = -1;
  let fBest = Infinity;
  const us = new Float64Array(G);
  const fs = new Float64Array(G);
  // de ν grande a ν pequeño: el arranque en caliente va de lo más parecido a la normal
  for (let g = G - 1; g >= 0; g--) {
    us[g] = lo + ((hi - lo) * g) / (G - 1);
    fs[g] = negProfile(us[g]);
    if (fs[g] < fBest) { fBest = fs[g]; best = g; }
  }
  if (!Number.isFinite(fBest)) return out;
  let uOpt;
  if (best === G - 1 || best === 0) {
    // posible óptimo en el extremo: se explora el último tramo
    const a = best === 0 ? us[0] : us[G - 2];
    const b = best === 0 ? us[1] : us[G - 1];
    const x0 = best === 0 ? a + 0.25 * (b - a) : b - 0.25 * (b - a);
    const r = brentMin(negProfile, a, b, x0, negProfile(x0), 1e-7, 80);
    uOpt = r.x;
    const fEdge = best === 0 ? fs[0] : fs[G - 1];
    if (fEdge <= r.fx || Math.abs(uOpt - (best === 0 ? a : b)) < 1e-4) {
      uOpt = best === 0 ? a : b;
      out.atBound = best === 0 ? 'lower' : 'upper';
    }
  } else {
    uOpt = brentMin(negProfile, us[best - 1], us[best + 1], us[best], fBest, 1e-7, 80).x;
  }
  const nu = out.atBound === 'upper' ? TH.tNuMax : out.atBound === 'lower' ? TH.tNuMin : Math.exp(uOpt);
  em(nu, 1e-13, 3000);
  out.nu = nu;
  out.loc = mu + med;
  out.scale = Math.sqrt(s2);
  out.logLik = logLik(nu);
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Saltos
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * Filtro iterativo de saltos: se marcan los rendimientos a más de `sigmas` desviaciones
 * típicas de la media, se recalculan media y desviación SIN los marcados y se repite hasta
 * que no aparece ninguno nuevo. Lo que queda es la parte "difusiva"; lo marcado, los saltos.
 *
 * @param {ArrayLike<number>} r rendimientos
 * @param {number} [ppy] periodos por año (para `perYear`)
 * @param {number} [sigmas]
 * @returns {{ threshold: number, count: number, expected: number, idx: number[],
 *   perYear: number, meanSize: number, stdSize: number, sigmas: number, sigmaClean: number,
 *   lambda: number, up: number, down: number, varShare: number, iterations: number }}
 *   threshold = sigmas·sigmaClean (unidades de r) · expected = nº esperado si r fuese normal
 *   con esa desviación · idx = posiciones en r · meanSize/stdSize = media y desviación de los
 *   saltos (con signo; NaN si no hay suficientes) · lambda = saltos por paso · varShare =
 *   parte de la suma de cuadrados de r (centrada) que aportan los saltos.
 */
export function detectJumps(r, ppy = 1, sigmas = TH.jumpSigma) {
  const n = r.length;
  const out = {
    threshold: NaN, count: 0, expected: n * 2 * normCdf(-sigmas), idx: [], perYear: 0,
    meanSize: NaN, stdSize: NaN, sigmas, sigmaClean: NaN, lambda: 0, up: 0, down: 0,
    varShare: 0, iterations: 0,
  };
  if (n < 10) return out;
  const flag = new Uint8Array(n);
  let m = 0;
  let sd = NaN;
  let nFlag = 0;
  for (let iter = 0; iter < 100; iter++) {
    const k = n - nFlag;
    if (k < 5) break;
    let sum = 0;
    for (let i = 0; i < n; i++) if (!flag[i]) sum += r[i];
    const mu = sum / k;
    let ss = 0;
    for (let i = 0; i < n; i++) if (!flag[i]) ss += (r[i] - mu) * (r[i] - mu);
    const s = Math.sqrt(ss / (k - 1));
    out.iterations = iter + 1;
    if (!(s > 0)) break;
    m = mu;
    sd = s;
    let added = 0;
    const lim = sigmas * s;
    for (let i = 0; i < n; i++) {
      if (!flag[i] && Math.abs(r[i] - mu) > lim) {
        flag[i] = 1;
        added++;
      }
    }
    if (added === 0) break;
    nFlag += added;
  }
  out.sigmaClean = sd;
  out.threshold = sigmas * sd;
  if (nFlag === 0) return out;
  const idx = [];
  let sum = 0;
  let up = 0;
  let ssJump = 0;
  let ssAll = 0;
  const rm = mean(r);
  for (let i = 0; i < n; i++) {
    const dv = (r[i] - rm) * (r[i] - rm);
    ssAll += dv;
    if (flag[i]) {
      idx.push(i);
      sum += r[i];
      ssJump += dv;
      if (r[i] > m) up++;
    }
  }
  const ms = sum / nFlag;
  let ss = 0;
  for (const i of idx) ss += (r[i] - ms) * (r[i] - ms);
  out.count = nFlag;
  out.idx = idx;
  out.perYear = (nFlag * ppy) / n;
  out.meanSize = ms;
  out.stdSize = nFlag > 1 ? Math.sqrt(ss / (nFlag - 1)) : NaN;
  out.lambda = nFlag / n;
  out.up = up;
  out.down = nFlag - up;
  out.varShare = ssAll > 0 ? ssJump / ssAll : 0;
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Rendimientos
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * Efecto apalancamiento: ¿el signo del rendimiento de hoy anticipa la volatilidad de mañana?
 * corr = correlación entre r_t y r²_{t+1}. La significación usa un estadístico robusto a
 * colas gruesas y a volatilidad agrupada: z = Σ a_t·b_t / √(Σ a_t²·b_t²), con a y b las dos
 * series centradas (el z ingenuo, corr·√n, exagera cuando hay efectos ARCH).
 */
function leverageBlock(r) {
  const m = r.length - 1;
  const out = { corr: NaN, z: NaN, pValue: NaN, significant: false, direction: null, nObs: Math.max(m, 0) };
  if (m < 10) return out;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < m; i++) {
    ma += r[i];
    mb += r[i + 1] * r[i + 1];
  }
  ma /= m;
  mb /= m;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  let s2 = 0;
  for (let i = 0; i < m; i++) {
    const a = r[i] - ma;
    const b = r[i + 1] * r[i + 1] - mb;
    sab += a * b;
    saa += a * a;
    sbb += b * b;
    s2 += a * a * b * b;
  }
  if (!(saa > 0) || !(sbb > 0) || !(s2 > 0)) return out;
  out.corr = sab / Math.sqrt(saa * sbb);
  out.z = sab / Math.sqrt(s2);
  out.pValue = 2 * normCdf(-Math.abs(out.z));
  out.significant = Math.abs(out.z) > TH.leverageZ;
  out.direction = out.significant ? (out.z < 0 ? 'negative' : 'positive') : null;
  return out;
}

function returnsBlock(t, y, canLog, ppy, maxLag, maxTestObs, notes) {
  const n = y.length;
  const m = Math.max(n - 1, 0);
  const r = new Float64Array(m);
  const rt = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    r[i] = canLog ? Math.log(y[i + 1] / y[i]) : y[i + 1] - y[i];
    rt[i] = t[i + 1];
  }
  const d = describe(r);
  const L = Math.max(0, Math.min(maxLag, Math.floor(m * TH.acfMaxFraction)));
  const rm = m > 0 ? d.mean : 0;
  const sq = new Float64Array(m);
  for (let i = 0; i < m; i++) sq[i] = (r[i] - rm) * (r[i] - rm);
  const lbLags = Math.max(1, Math.min(TH.ljungBoxLags, m - 2));
  const archLags = Math.max(1, Math.min(TH.archLags, Math.floor((m - 2) / 2)));

  let tSample = r;
  if (m > maxTestObs) {
    const stride = Math.ceil(m / maxTestObs);
    const sub = new Float64Array(Math.floor(m / stride));
    for (let i = 0; i < sub.length; i++) sub[i] = r[i * stride];
    tSample = sub;
    notes.push(`La t de Student se ha ajustado con 1 de cada ${stride} rendimientos (${sub.length} puntos) para no alargar el cálculo.`);
  }
  let tFit;
  try {
    tFit = fitStudentT(tSample);
  } catch (e) {
    tFit = { nu: NaN, loc: NaN, scale: NaN, logLik: NaN, logLikNormal: NaN, atBound: null, nObs: tSample.length };
  }

  return {
    kind: canLog ? 'log' : 'diff',
    t: rt,
    r,
    describe: d,
    annualVol: d.std * Math.sqrt(ppy),
    jb: safeTest('jb', () => jarqueBera(r)),
    ljungBox: safeTest('ljungBox', () => ljungBox(r, lbLags)),
    acf: m > 0 ? acf(r, L) : new Float64Array(0),
    pacf: m > 0 ? pacf(r, L) : new Float64Array(0),
    squared: {
      ljungBox: safeTest('ljungBox', () => ljungBox(sq, lbLags)),
      acf: m > 0 ? acf(sq, L) : new Float64Array(0),
    },
    archLM: safeTest('archLM', () => archLM(r, archLags)),
    leverage: leverageBlock(r),
    tFit,
    jumps: detectJumps(r, ppy),
  };
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Estacionalidad
// ═════════════════════════════════════════════════════════════════════════════════════

const CYCLE_MS = { hod: MS.DAY, dow: 7 * MS.DAY, moy: 365.25 * MS.DAY };
const COMPONENT_LABEL = { hod: 'horaria', dow: 'semanal', moy: 'anual' };

function pearsonOf(a, b) {
  const n = a.length;
  if (n < 3) return NaN;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) * (a[i] - ma);
    sbb += (b[i] - mb) * (b[i] - mb);
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN;
}

/**
 * Un componente estacional (variable categórica de calendario) sobre la serie v.
 *   strength    R² de la regresión de v sobre las ficticias del componente (= suma de
 *               cuadrados entre grupos / total): parte de la varianza que explica el patrón.
 *   pValue      Kruskal-Wallis entre grupos. OJO: supone observaciones independientes; con
 *               series muy persistentes es optimista, por eso se exige además un mínimo de
 *               `strength` y se informa de `consistency`.
 *   profile     media de cada nivel en su orden natural (hora 0…23 o cuarto de hora 0…95,
 *               lunes…domingo, enero…diciembre); NaN en los niveles sin datos.
 *   counts      observaciones por nivel.
 *   consistency correlación entre el perfil de la primera mitad de la muestra y el de la
 *               segunda (cerca de 1 = patrón estable; cerca de 0 o negativa = sospechoso).
 */
function seasonalComponent(v, labels, nLevels, basis) {
  const n = v.length;
  const counts = new Array(nLevels).fill(0);
  const sums = new Float64Array(nLevels);
  const half = n >> 1;
  const c1 = new Float64Array(nLevels);
  const s1 = new Float64Array(nLevels);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const g = labels[i];
    counts[g]++;
    sums[g] += v[i];
    total += v[i];
    if (i < half) {
      c1[g]++;
      s1[g] += v[i];
    }
  }
  const gm = total / n;
  const profile = new Float64Array(nLevels);
  let levels = 0;
  let ssb = 0;
  for (let g = 0; g < nLevels; g++) {
    if (counts[g] > 0) {
      profile[g] = sums[g] / counts[g];
      ssb += counts[g] * (profile[g] - gm) * (profile[g] - gm);
      levels++;
    } else {
      profile[g] = NaN;
    }
  }
  let sst = 0;
  for (let i = 0; i < n; i++) sst += (v[i] - gm) * (v[i] - gm);
  const strength = sst > 0 ? Math.min(1, ssb / sst) : NaN;

  const groups = [];
  const pos = new Int32Array(nLevels);
  const slot = new Int32Array(nLevels).fill(-1);
  for (let g = 0; g < nLevels; g++) {
    if (counts[g] > 0) {
      slot[g] = groups.length;
      groups.push(new Float64Array(counts[g]));
    }
  }
  for (let i = 0; i < n; i++) {
    const g = labels[i];
    groups[slot[g]][pos[g]++] = v[i];
  }
  const kw = safeTest('kruskal', () => kruskalWallis(groups));

  const a = [];
  const b = [];
  for (let g = 0; g < nLevels; g++) {
    const c2 = counts[g] - c1[g];
    if (c1[g] > 0 && c2 > 0) {
      a.push(s1[g] / c1[g]);
      b.push((sums[g] - s1[g]) / c2);
    }
  }
  const consistency = a.length === levels ? pearsonOf(a, b) : NaN;
  const significant = kw.pValue < TH.seasonPValue && strength >= TH.seasonMinStrength;
  return { strength, pValue: kw.pValue, profile, counts, stat: kw.stat, levels, consistency, significant, basis };
}

function seasonalityBlock(t, y, ret, freq, basis, hasTimes, notes) {
  const out = { basis, hod: null, dow: null, moy: null, any: false };
  const comps = seasonalComponentsFor(freq);
  if (!hasTimes || comps.length === 0) return out;
  const v = basis === 'level' ? y : ret.r;
  const tv = basis === 'level' ? t : ret.t;
  const n = v.length;
  if (n < TH.minObs) return out;
  const span = tv[n - 1] - tv[0] + FREQS[freq].ms;
  const feats = timeFeatures(tv);
  for (const comp of comps) {
    if (span < 0.95 * TH.seasonMinCycles * CYCLE_MS[comp]) {
      notes.push(`No hay histórico suficiente para medir la estacionalidad ${COMPONENT_LABEL[comp]} (hacen falta al menos ${TH.seasonMinCycles} ciclos completos).`);
      continue;
    }
    let labels;
    let nLevels;
    if (comp === 'hod') {
      labels = freq === 'QH' ? feats.qh : feats.hour;
      nLevels = freq === 'QH' ? 96 : 24;
    } else if (comp === 'dow') {
      labels = feats.dow;
      nLevels = 7;
    } else {
      labels = feats.month;
      nLevels = 12;
    }
    try {
      const res = seasonalComponent(v, labels, nLevels, basis);
      if (res.levels >= 2 && Number.isFinite(res.strength)) {
        out[comp] = res;
        if (res.significant) out.any = true;
      }
    } catch (e) { /* componente no calculable: se deja a null */ }
  }
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Volatilidad móvil
// ═════════════════════════════════════════════════════════════════════════════════════

function rollingVolBlock(ret, ppy, notes) {
  const m = ret.r.length;
  let window = Math.max(TH.rollingVolMinWindow, Math.round(ppy / 12));
  if (m < window + 5) {
    const w2 = Math.max(5, Math.floor(m / 3));
    if (m < 8 || w2 >= window) return { window, t: new Float64Array(0), values: new Float64Array(0) };
    notes.push(`La volatilidad móvil usa una ventana de ${w2} puntos (la habitual, ${window}, no cabe en una muestra tan corta).`);
    window = w2;
  }
  const sd = rollingStd(ret.r, window);
  const k = Math.sqrt(ppy);
  const values = new Float64Array(m - window + 1);
  for (let i = window - 1; i < m; i++) values[i - window + 1] = sd[i] * k;
  return { window, t: ret.t.slice(window - 1), values };
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Diagnóstico completo
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * Diagnóstico completo de una serie (ver la forma de `Diagnostics` en la cabecera).
 *
 * Decisiones:
 *  · Rendimientos: logarítmicos si todos los valores son > 0; si no, primeras diferencias.
 *  · Estacionariedad: lectura cruzada de ADF (H0: raíz unitaria) y KPSS (H0: estacionaria)
 *    sobre el nivel: 'yes' si ADF rechaza y KPSS no; 'no' si es al revés; 'ambiguous' si
 *    coinciden (los dos rechazan: reversión con nivel cambiante o estacionalidad; ninguno:
 *    muestra poco informativa).
 *  · Estacionalidad: se mide sobre el NIVEL cuando el ADF rechaza la raíz unitaria (la serie
 *    oscila en torno a algo) y sobre los RENDIMIENTOS en caso contrario (en un paseo
 *    aleatorio las medias por mes del nivel son puro azar). Se indica en `seasonality.basis`.
 *  · Con más de `maxTestObs` puntos, ADF y KPSS usan los más recientes y la t de Student
 *    una submuestra; se avisa en `notes`.
 *
 * @param {{ t: ArrayLike<number>, y: ArrayLike<number>, freq?: string }} series
 * @param {{ maxAcfLag?: number, maxTestObs?: number }} [opts]
 */
export function diagnose(series, opts = {}) {
  const notes = [];
  const maxLag = Number.isInteger(opts.maxAcfLag) && opts.maxAcfLag > 0 ? opts.maxAcfLag : TH.acfMaxLag;
  const maxTestObs = Number.isInteger(opts.maxTestObs) && opts.maxTestObs >= 100 ? opts.maxTestObs : TH.maxTestObs;

  let prep;
  try {
    prep = prepare(series, notes);
  } catch (e) {
    prep = { t: new Float64Array(0), y: new Float64Array(0), freq: 'D', missing: 0, hasTimes: false, unsorted: false };
    notes.push('No se ha podido leer la serie.');
  }
  const { t, y, freq } = prep;
  const n = y.length;
  const ppy = periodsPerYear(freq);

  if (n === 0) notes.push('La serie no tiene ningún valor numérico.');
  else if (n < TH.minObs) notes.push(`La serie solo tiene ${n} ${n === 1 ? 'observación' : 'observaciones'}: el diagnóstico no es fiable y casi ningún contraste se puede calcular.`);

  const quality = qualityBlock(t, y, freq, prep, notes);
  const canLog = n > 0 && quality.nonPositive === 0;
  let constant = n > 1;
  for (let i = 1; i < n && constant; i++) if (y[i] !== y[0]) constant = false;
  if (constant) notes.push('La serie es constante: no hay nada que modelizar con un proceso aleatorio.');
  if (n > 0 && !canLog) {
    notes.push('Hay valores cero o negativos: se trabaja con diferencias (y_t − y_{t−1}) en lugar de rendimientos logarítmicos, y no cabe la transformación logarítmica.');
  }
  if (n > maxTestObs) {
    notes.push(`La serie tiene ${n} puntos: los contrastes ADF y KPSS se calculan con los ${maxTestObs} más recientes.`);
  }

  const level = levelBlock(y, maxLag, maxTestObs);
  let levelLog = null;
  if (canLog) {
    const ly = new Float64Array(n);
    for (let i = 0; i < n; i++) ly[i] = Math.log(y[i]);
    levelLog = levelBlock(ly, maxLag, maxTestObs);
  }

  const returns = returnsBlock(t, y, canLog, ppy, maxLag, maxTestObs, notes);
  try {
    outliersInto(quality, t, y, returns.r);
  } catch (e) { /* sin atípicos */ }

  const stationary = stationarity(level);
  const adfRejects = level.adf.reject === true;
  const kpssRejects = level.kpss.reject === true;
  const basis = adfRejects ? 'level' : 'returns';
  let seasonality;
  try {
    seasonality = seasonalityBlock(t, y, returns, freq, basis, prep.hasTimes, notes);
  } catch (e) {
    seasonality = { basis, hod: null, dow: null, moy: null, any: false };
  }
  let rollingVol;
  try {
    rollingVol = rollingVolBlock(returns, ppy, notes);
  } catch (e) {
    rollingVol = { window: TH.rollingVolMinWindow, t: new Float64Array(0), values: new Float64Array(0) };
  }

  const hl = level.ar1.halfLifeSteps;
  const jb = returns.jb;
  const jumps = returns.jumps;
  const shortLimit = TH.shortSample[freq] ?? 250;
  const flags = {
    stationary,
    meanReverting: stationary === 'yes' || (stationary === 'ambiguous' && Number.isFinite(hl) && hl < TH.halfLifeFraction * n),
    archEffects: returns.archLM.reject === true || returns.squared.ljungBox.reject === true,
    fatTails: (jb.reject === true && jb.excessKurtosis > TH.fatTailExcessKurt) || returns.tFit.nu < TH.fatTailNu,
    jumps: jumps.count >= TH.jumpMinCount && jumps.count >= TH.jumpExcessRatio * jumps.expected,
    asymmetry: returns.leverage.significant === true,
    seasonal: seasonality.any,
    shortSample: n < shortLimit,
    hasNonPositive: quality.nonPositive > 0,
    adfRejects,
    kpssRejects,
    stationaryLog: levelLog ? stationarity(levelLog) : null,
  };
  if (constant || n < 4) flags.meanReverting = false;
  if (flags.shortSample && n >= TH.minObs) {
    notes.push(`Muestra corta (${n} puntos; lo deseable para esta frecuencia son al menos ${shortLimit}): los contrastes tienen poca potencia y conviene preferir modelos sencillos.`);
  }

  return {
    n, freq, start: n > 0 ? t[0] : NaN, end: n > 0 ? t[n - 1] : NaN, ppy,
    notes, quality, level, levelLog, canLog, returns, seasonality, rollingVol, flags,
  };
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Resumen serializable
// ═════════════════════════════════════════════════════════════════════════════════════

function num(x, digits = 6) {
  if (typeof x !== 'number' || !Number.isFinite(x)) return null;
  return Number(x.toPrecision(digits));
}

function testSummary(tst, extraKeys = []) {
  if (!tst) return null;
  const out = { stat: num(tst.stat), pValue: num(tst.pValue, 4), reject: !!tst.reject };
  for (const k of extraKeys) {
    const v = tst[k];
    out[k] = typeof v === 'number' ? num(v) : v ?? null;
  }
  if (tst.error) out.error = tst.error;
  return out;
}

function describeSummary(d) {
  const out = {};
  for (const k of ['n', 'mean', 'std', 'min', 'p5', 'median', 'p95', 'max', 'skew', 'kurt']) out[k] = num(d[k]);
  return out;
}

function levelSummary(lv) {
  if (!lv) return null;
  const L = lv.acf.length - 1;
  return {
    describe: describeSummary(lv.describe),
    adf: testSummary(lv.adf, ['usedLag', 'nObs']),
    kpss: testSummary(lv.kpss, ['lags', 'pValueBound']),
    ar1: {
      phi: num(lv.ar1.phi), mu: num(lv.ar1.mu),
      halfLifeSteps: num(lv.ar1.halfLifeSteps),
      halfLifeInfinite: lv.ar1.halfLifeSteps === Infinity,
    },
    acf1: L >= 1 ? num(lv.acf[1], 4) : null,
  };
}

function rollingSummary(rv) {
  const v = rv.values;
  if (!v.length) return { window: rv.window, last: null, min: null, max: null };
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < v.length; i++) {
    if (v[i] < lo) lo = v[i];
    if (v[i] > hi) hi = v[i];
  }
  return { window: rv.window, last: num(v[v.length - 1], 4), min: num(lo, 4), max: num(hi, 4) };
}

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace(':00.000Z', '').replace('T00:00', '') : null;
}

/**
 * Resumen compacto del diagnóstico: solo números, cadenas, booleanos, arrays y objetos
 * planos (sin arrays tipados, NaN ni Infinity; lo no calculable va a null). Pensado para
 * guardarlo con la variable y para dárselo como contexto a un asistente de IA.
 * Incluye los perfiles estacionales (redondeados) pero no las series (rendimientos, ACF…).
 */
export function summarizeDiagnostics(d) {
  if (!d) return null;
  const r = d.returns;
  const season = { basis: d.seasonality.basis, any: !!d.seasonality.any };
  for (const comp of ['hod', 'dow', 'moy']) {
    const c = d.seasonality[comp];
    season[comp] = c ? {
      strength: num(c.strength, 4), pValue: num(c.pValue, 4), significant: !!c.significant,
      consistency: num(c.consistency, 3),
      profile: Array.from(c.profile, (v) => num(v, 5)),
    } : null;
  }
  const lags = (a, k) => Array.from(a.subarray(1, Math.min(a.length, k + 1)), (v) => num(v, 3));
  return {
    n: d.n, freq: d.freq, ppy: d.ppy, start: iso(d.start), end: iso(d.end),
    canLog: !!d.canLog,
    flags: { ...d.flags },
    quality: {
      missing: d.quality.missing, duplicates: d.quality.duplicates, gaps: d.quality.gaps,
      missingSteps: d.quality.missingSteps, zeros: d.quality.zeros, negatives: d.quality.negatives,
      nonPositive: d.quality.nonPositive, constantRuns: d.quality.constantRuns,
      longestConstantRun: d.quality.longestConstantRun, outlierCount: d.quality.outlierCount,
      worstOutliers: d.quality.outliers.slice(0, 5).map((o) => ({ date: iso(o.t), value: num(o.y), z: num(o.z, 3) })),
    },
    level: levelSummary(d.level),
    levelLog: levelSummary(d.levelLog),
    returns: {
      kind: r.kind,
      describe: describeSummary(r.describe),
      annualVol: num(r.annualVol),
      jb: testSummary(r.jb, ['skew', 'excessKurtosis']),
      ljungBox: testSummary(r.ljungBox, ['lags']),
      ljungBoxSquared: testSummary(r.squared.ljungBox, ['lags']),
      archLM: testSummary(r.archLM, ['lags']),
      acf: lags(r.acf, 5),
      acfSquared: lags(r.squared.acf, 5),
      leverage: {
        corr: num(r.leverage.corr, 4), z: num(r.leverage.z, 4), significant: !!r.leverage.significant,
        direction: r.leverage.direction,
      },
      tFit: {
        nu: num(r.tFit.nu, 4), loc: num(r.tFit.loc), scale: num(r.tFit.scale),
        logLikGain: num(r.tFit.logLik - r.tFit.logLikNormal, 5), atBound: r.tFit.atBound,
      },
      jumps: {
        count: r.jumps.count, expected: num(r.jumps.expected, 3), perYear: num(r.jumps.perYear, 4),
        threshold: num(r.jumps.threshold, 4), meanSize: num(r.jumps.meanSize, 4), stdSize: num(r.jumps.stdSize, 4),
        up: r.jumps.up, down: r.jumps.down, varShare: num(r.jumps.varShare, 3),
      },
    },
    seasonality: season,
    rollingVol: rollingSummary(d.rollingVol),
    notes: d.notes.slice(),
  };
}
