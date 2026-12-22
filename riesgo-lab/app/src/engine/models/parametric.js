/**
 * models/parametric.js — variables sin histórico.
 *
 *   · `iid`: el valor de cada paso (o de cada trayectoria) sale de una distribución fija.
 *     No hay nada que estimar: aquí solo se validan los parámetros.
 *   · `det`: variable determinista, una constante o una curva de puntos { t, v } que se
 *     interpola en los instantes de la simulación.
 *   · modelo dinámico MANUAL: la misma familia que models/dynamic.js, pero con los
 *     parámetros escritos por el usuario y un valor inicial, sin datos detrás.
 *
 * API pública
 * ───────────
 *   validateIid(iid) → { dist, params, draw }
 *       Parámetros con sus nombres canónicos (los que lee el núcleo de simulación);
 *       lanza Error en castellano si falta alguno o no es válido. draw: 'perStep' | 'perPath'.
 *   interpPoints(points, times, interp = 'linear') → Float64Array
 *       Curva de puntos { t, v } evaluada en `times`. 'step': vale el último punto con
 *       t ≤ τ (escalón hacia delante); 'linear': recta entre puntos. Fuera del rango de la
 *       curva se mantiene el primer o el último valor. Los puntos no tienen que venir ordenados.
 *   detValues(det, times) → Float64Array
 *       det = { points: [{ t, v }] | null, value, interp }: la curva si hay puntos; si no, la constante.
 *   manualDynamic(spec, { freq, lastT, lastValue }) → núcleo de un FittedModel sin datos
 *       { spec, params, state, innov, sigma2Unconditional, absZMean, warnings }.
 *       model.js lo completa (derivados, etc.) en `manualModel`.
 */

import { canonicalIid } from '../simulate.js';
import {
  validateDynamicSpec, checkDynamicParams, unconditionalVariance, absZMean, paramNames,
} from './dynamic.js';
import { evalSeasonal, normalizeSeasonality } from './seasonal.js';

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// ─────────────────────────────── iid ───────────────────────────────

/** Valida una especificación iid y la devuelve con parámetros canónicos. */
export function validateIid(iid) {
  if (!iid || typeof iid !== 'object' || !iid.dist) {
    throw fail('SPEC', 'Falta la distribución de la variable (por ejemplo, normal con media y desviación).');
  }
  const draw = iid.draw === 'perPath' ? 'perPath' : 'perStep';
  if (iid.draw !== undefined && iid.draw !== null && iid.draw !== 'perStep' && iid.draw !== 'perPath') {
    throw fail('SPEC', `Modo de sorteo desconocido: «${iid.draw}». Usa 'perStep' (un valor nuevo en cada paso) o 'perPath' (un valor por trayectoria).`);
  }
  const params = canonicalIid(iid.dist, iid.params);
  return { dist: iid.dist, params, draw };
}

// ─────────────────────────────── curvas y deterministas ───────────────────────────────

function cleanPoints(points) {
  if (!Array.isArray(points) || points.length === 0) {
    throw fail('SPEC', 'La curva no tiene puntos: añade al menos una fecha con su valor.');
  }
  const pts = points.map((p) => ({ t: Number(p.t), v: Number(p.v) }));
  for (const p of pts) {
    if (!Number.isFinite(p.t) || !Number.isFinite(p.v)) {
      throw fail('SPEC', 'La curva tiene puntos sin fecha o sin valor numérico: revísala.');
    }
  }
  // Orden estable por fecha; si una fecha se repite vale el último punto escrito.
  const order = pts.map((_, i) => i).sort((a, b) => pts[a].t - pts[b].t || a - b);
  const out = [];
  for (const i of order) {
    if (out.length && out[out.length - 1].t === pts[i].t) out[out.length - 1] = pts[i];
    else out.push(pts[i]);
  }
  return out;
}

/** Evalúa una curva de puntos en `times`. Ver cabecera. */
export function interpPoints(points, times, interp = 'linear') {
  if (interp !== 'linear' && interp !== 'step') {
    throw fail('SPEC', `Interpolación desconocida: «${interp}». Usa 'linear' (lineal) o 'step' (escalón).`);
  }
  const pts = cleanPoints(points);
  const m = pts.length;
  const n = times.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const tau = times[i];
    if (!(tau >= pts[0].t)) { out[i] = pts[0].v; continue; }
    if (tau >= pts[m - 1].t) { out[i] = pts[m - 1].v; continue; }
    // Búsqueda binaria del último punto con t ≤ τ.
    let lo = 0;
    let hi = m - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].t <= tau) lo = mid; else hi = mid;
    }
    if (interp === 'step') out[i] = pts[lo].v;
    else {
      const w = (tau - pts[lo].t) / (pts[hi].t - pts[lo].t);
      out[i] = pts[lo].v + w * (pts[hi].v - pts[lo].v);
    }
  }
  return out;
}

/** Valores de una variable determinista en los instantes de la simulación. */
export function detValues(det, times) {
  if (!det || typeof det !== 'object') {
    throw fail('SPEC', 'Falta la definición de la variable determinista (un valor constante o una curva).');
  }
  if (Array.isArray(det.points) && det.points.length > 0) {
    return interpPoints(det.points, times, det.interp || 'linear');
  }
  const v = Number(det.value);
  if (det.value === null || det.value === undefined || !Number.isFinite(v)) {
    throw fail('SPEC', 'La variable determinista necesita un valor constante o una curva de puntos.');
  }
  return new Float64Array(times.length).fill(v);
}

// ─────────────────────────────── dinámico manual ───────────────────────────────

/**
 * Modelo dinámico sin datos: parámetros de `spec.params` y valor inicial `spec.start.value`
 * (o `lastValue`). La varianza del primer paso es la incondicional del modelo.
 */
export function manualDynamic(spec, { freq, lastT, lastValue } = {}) {
  if (!spec || (spec.family && spec.family !== 'dynamic')) {
    throw fail('SPEC', 'manualModel solo admite modelos dinámicos; las variables de distribución fija o deterministas no lo necesitan.');
  }
  validateDynamicSpec(spec);
  const transform = spec.transform === 'log' ? 'log' : 'none';
  if (spec.transform && spec.transform !== 'log' && spec.transform !== 'none') {
    throw fail('SPEC', `Transformación desconocida: «${spec.transform}». Usa 'log' o 'none'.`);
  }
  if (spec.dist === 'empirical') {
    throw fail('SPEC', 'Las innovaciones empíricas son los residuos de un histórico: sin datos no existen. Elige innovaciones normales o t.');
  }
  const p = spec.params;
  if (!p || typeof p !== 'object') {
    throw fail('PARAMS', 'Sin histórico hay que indicar los parámetros del modelo a mano (volatilidad, reversión…).');
  }
  const pc = { ...p, c: Number.isFinite(p.c) ? p.c : 0 };
  if (spec.vol === 'ewma' && !(pc.sigma > 0)) {
    throw fail('PARAMS', 'Con EWMA manual indica también la volatilidad inicial σ (por paso): es el punto del que parte la recursión.');
  }
  checkDynamicParams(spec, pc);
  const seasonalCfg = normalizeSeasonality(spec.seasonality, freq, null);
  let seasonal = null;
  if (seasonalCfg) {
    if (spec.mean !== 'ar1') {
      throw fail('SPEC', 'La estacionalidad necesita reversión a la media (ar1): un patrón de calendario solo tiene sentido alrededor de un nivel al que la serie vuelve.');
    }
    if (!p.seasonal || !Number.isFinite(p.seasonal.level)) {
      throw fail('PARAMS', 'Sin histórico no se puede estimar la estacionalidad: quítala del modelo o usa una curva con forma estacional de otra variable.');
    }
    seasonal = p.seasonal;
  }
  const start = spec.start && Number.isFinite(spec.start.value) ? spec.start.value : lastValue;
  if (!Number.isFinite(start)) {
    throw fail('PARAMS', 'Falta el valor inicial de la variable (el nivel del que parten las trayectorias).');
  }
  if (transform === 'log' && !(start > 0)) {
    throw fail('PARAMS', 'Con transformación logarítmica el valor inicial debe ser mayor que 0.');
  }
  const names = paramNames(spec);
  const get = (name) => (names.includes(name) ? pc[name] : null);
  const params = {
    c: pc.c,
    phi: spec.mean === 'ar1' ? pc.phi : 1,
    sigma: spec.vol === 'ewma' ? pc.sigma : get('sigma'),
    omega: get('omega'),
    alpha: get('alpha'),
    beta: get('beta'),
    gamma: get('gamma'),
    lambda: get('lambda'),
    nu: get('nu'),
    jump: spec.jumps ? { lambda: pc.jump.lambda, mu: pc.jump.mu, sigma: pc.jump.sigma } : null,
    seasonal,
    sigma2Init: null,
    fixed: names.slice(),
    modelKey: null,
  };
  // Varianza del primer paso: nivel incondicional (con saltos, solo la parte difusiva).
  let sigma2Next;
  if (spec.vol === 'const' || spec.vol === 'ewma') sigma2Next = params.sigma * params.sigma;
  else sigma2Next = unconditionalVariance({ ...spec, jumps: false }, params);
  if (!(sigma2Next > 0) || !Number.isFinite(sigma2Next)) {
    throw fail('PARAMS', 'Con esos parámetros la varianza de largo plazo no existe: revisa que la persistencia de la volatilidad sea menor que 1.');
  }
  const lastTms = Number.isFinite(lastT) ? lastT : null;
  const lastX = transform === 'log' ? Math.log(start) : start;
  const s0 = seasonal && lastTms !== null ? evalSeasonal(seasonal, [lastTms])[0] : 0;
  return {
    spec: { ...spec, family: 'dynamic', transform, seasonality: seasonalCfg ? { ...spec.seasonality } : null, params, paramsSource: 'manual' },
    params,
    state: { lastT: lastTms, lastY: start, lastX, lastU: lastX - s0, sigma2Next },
    innov: { dist: spec.dist, nu: spec.dist === 't' ? params.nu : null, sample: null },
    absZMean: spec.vol === 'egarch' ? absZMean(spec.dist, params.nu) : null,
    warnings: [],
  };
}
