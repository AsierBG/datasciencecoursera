/**
 * models/seasonal.js — estacionalidad determinista s(τ) en el espacio transformado.
 *
 * Qué modeliza
 * ────────────
 * El patrón que se repite con el calendario: perfil de las horas del día (o de los cuartos
 * de hora), de los días de la semana y de los meses, más una tendencia lineal opcional.
 * Se estima por mínimos cuadrados ordinarios (OLS) sobre variables ficticias de calendario:
 *
 *     x_t = nivel + tendencia·años(τ_t) + hod[franja(τ_t)] + dow[día(τ_t)] + moy[mes(τ_t)] + u_t
 *
 * Con `interactHodDow` el perfil horario es distinto en laborables (L–V) y en fin de semana
 * (S–D): hod[franja] se sustituye por hodWorkday[franja] o hodWeekend[franja].
 *
 * API pública
 * ───────────
 *   fitSeasonal(t, x, seasonality, { freq }) → SeasonalFit
 *       t: Float64Array de epoch ms (hora de pared codificada como UTC); x: serie ya
 *       transformada; seasonality: { components: ['hod'|'dow'|'moy'…], trend?: boolean,
 *       interactHodDow?: boolean }.
 *       SeasonalFit = {
 *         params: SeasonalParams,            // serializable: va a Params.seasonal
 *         fitted: Float64Array(n),           // s(τ_t) = evalSeasonal(params, t)
 *         resid: Float64Array(n),            // u_t = x_t − s(τ_t)
 *         ols: { names: string[], beta: number[], stderr: number[], nObs, nParams,
 *                rss, sigma2, r2, adjR2 },   // coeficientes "de tratamiento" (como statsmodels)
 *         warnings: string[] }
 *   evalSeasonal(params, times) → Float64Array      s(τ) en instantes cualesquiera (futuros incluidos)
 *   seasonalShape(params, times) → Float64Array     s̃(τ): solo la forma periódica, de media 0
 *   seasonalAt(params, ms) → number                 s(τ) en un instante
 *   seasonalShapeAt(params, ms) → number            s̃(τ) en un instante
 *   normalizeSeasonality(seasonality, freq, t?) → { components, trend, interactHodDow, slots } | null
 *   seasonalWarnings(params, requested?) → string[]  avisos que se deducen de los parámetros
 *
 * SeasonalParams (lo que se guarda)
 * ─────────────────────────────────
 *   { components, trend, interactHodDow, slots: 24 | 96 | null,
 *     level,                     // nivel medio (media de s sobre un calendario completo, en t0 si hay tendencia)
 *     trendPerYear, t0,          // pendiente por año (365,25 días) y origen de la tendencia (1.er dato)
 *     hod | hodWorkday + hodWeekend: number[slots],   // perfiles horarios, cada uno de media 0
 *     dow: number[7],            // efecto del día de la semana (lunes = 0), media 0
 *     moy: number[12],           // efecto del mes (enero = 0), media 0 ponderada por días del mes
 *     dowObserved: boolean[7],   // días de la semana presentes en el histórico
 *     nCoef, r2 }
 *
 * Decisiones
 * ──────────
 *   · Descomposición centrada. OLS estima un término constante y ficticias respecto a una
 *     categoría base (lo que devuelve `ols`, comparable con statsmodels). Lo que se guarda
 *     es la forma equivalente "nivel + efectos de media cero", que se lee directamente
 *     ("a las 20 h el precio está 12 €/MWh por encima de la media") y define s̃ sin
 *     ambigüedad: s̃(τ) = suma de los efectos periódicos, cuya media sobre un calendario
 *     completo (todas las franjas, los días de la semana observados, un año de 365,25 días)
 *     es 0.  s(τ) = level + trendPerYear·años + s̃(τ).
 *   · `fitted` se calcula SIEMPRE con evalSeasonal(params, t) (no con X·beta): así volver a
 *     filtrar un proyecto guardado reproduce los residuos bit a bit.
 *   · Cobertura: 'hod' exige datos de todas las franjas del día y 'moy' de los 12 meses
 *     (si no, la estacionalidad se extrapolaría a ciegas → Error). Si faltan días de la
 *     semana (datos de laborables), su efecto es 0 (neutro) y se avisa.
 *   · Las ecuaciones normales se acumulan por categorías (cada fila tiene como mucho
 *     5 regresores no nulos), con columnas equilibradas, Cholesky y un paso de
 *     refinamiento: O(n) en memoria y tiempo aunque haya 200 ficticias (cuartohorario).
 */

import { timeFeatures, detectFreq, seasonalComponentsFor } from '../core/time.js';

const YEAR_MS = 365.25 * 86_400_000;
const MONTH_DAYS = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const ORDER = ['hod', 'dow', 'moy'];
const DOW_NAMES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const MONTH_NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];
const COMPONENT_LABEL = { hod: 'hora del día', dow: 'día de la semana', moy: 'mes del año' };

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Valida y ordena la especificación de estacionalidad.
 * @returns {{ components: string[], trend: boolean, interactHodDow: boolean, slots: 24|96|null } | null}
 *   null si no hay nada que estimar (sin componentes y sin tendencia).
 */
export function normalizeSeasonality(seasonality, freq, t) {
  if (!seasonality) return null;
  const raw = Array.isArray(seasonality.components) ? seasonality.components : [];
  for (const c of raw) {
    if (!ORDER.includes(c)) {
      throw fail('SPEC', `Componente estacional desconocido: «${c}». Los válidos son 'hod' (hora del día), 'dow' (día de la semana) y 'moy' (mes del año).`);
    }
  }
  let f = freq;
  if (!f && t && t.length >= 3) f = detectFreq(t).freq;
  const components = ORDER.filter((c) => raw.includes(c));
  const trend = !!seasonality.trend;
  if (components.length === 0 && !trend) return null;
  if (f) {
    const allowed = seasonalComponentsFor(f);
    for (const c of components) {
      if (!allowed.includes(c)) {
        throw fail('SPEC', `La estacionalidad por ${COMPONENT_LABEL[c]} ('${c}') no tiene sentido con la frecuencia de esta serie (${f}). Quita ese componente.`);
      }
    }
  } else if (components.includes('hod')) {
    throw fail('SPEC', "No se ha podido determinar la frecuencia de la serie y hace falta para la estacionalidad horaria ('hod'). Indica la frecuencia (H o QH).");
  }
  const slots = components.includes('hod') ? (f === 'QH' ? 96 : 24) : null;
  const interactHodDow = !!seasonality.interactHodDow && components.includes('hod');
  return { components, trend, interactHodDow, slots };
}

// ───────────────────────── álgebra mínima (matrices planas) ─────────────────────────

/** Cholesky in situ de una matriz simétrica plana k×k (triángulo inferior). false si no es d.p. */
function cholFlat(A, k) {
  for (let j = 0; j < k; j++) {
    let d = A[j * k + j];
    for (let m = 0; m < j; m++) d -= A[j * k + m] * A[j * k + m];
    if (!(d > 1e-13)) return false;
    d = Math.sqrt(d);
    A[j * k + j] = d;
    for (let i = j + 1; i < k; i++) {
      let s = A[i * k + j];
      for (let m = 0; m < j; m++) s -= A[i * k + m] * A[j * k + m];
      A[i * k + j] = s / d;
    }
  }
  return true;
}

/** Resuelve (L·Lᵀ)·x = b con L plano; devuelve x nuevo. */
function cholSolveFlat(L, k, b) {
  const x = Float64Array.from(b);
  for (let i = 0; i < k; i++) {
    let s = x[i];
    for (let m = 0; m < i; m++) s -= L[i * k + m] * x[m];
    x[i] = s / L[i * k + i];
  }
  for (let i = k - 1; i >= 0; i--) {
    let s = x[i];
    for (let m = i + 1; m < k; m++) s -= L[m * k + i] * x[m];
    x[i] = s / L[i * k + i];
  }
  return x;
}

/** Diagonal de (L·Lᵀ)⁻¹ con L plano. */
function cholInvDiag(L, k) {
  // Inversa de L (triangular inferior) por columnas; diag(G⁻¹)_j = Σ_i (L⁻¹)_ij².
  const Li = new Float64Array(k * k);
  for (let j = 0; j < k; j++) {
    Li[j * k + j] = 1 / L[j * k + j];
    for (let i = j + 1; i < k; i++) {
      let s = 0;
      for (let m = j; m < i; m++) s -= L[i * k + m] * Li[m * k + j];
      Li[i * k + j] = s / L[i * k + i];
    }
  }
  const d = new Float64Array(k);
  for (let j = 0; j < k; j++) {
    let s = 0;
    for (let i = j; i < k; i++) s += Li[i * k + j] * Li[i * k + j];
    d[j] = s;
  }
  return d;
}

// ───────────────────────────────── ajuste ─────────────────────────────────

/**
 * Estima la estacionalidad por OLS. Ver cabecera.
 * @param {Float64Array} t   instantes (epoch ms, hora de pared como UTC)
 * @param {Float64Array} x   serie en el espacio transformado (misma longitud)
 * @param {{ components: string[], trend?: boolean, interactHodDow?: boolean }} seasonality
 * @param {{ freq?: string }} [opts]
 */
export function fitSeasonal(t, x, seasonality, { freq } = {}) {
  const cfg = normalizeSeasonality(seasonality, freq, t);
  if (!cfg) throw fail('SPEC', 'No hay ningún componente estacional que estimar.');
  const n = t.length;
  if (x.length !== n) throw fail('DIMENSION', 'La serie y sus fechas no tienen la misma longitud.');
  const warnings = [];
  const feat = timeFeatures(t);
  const useHod = cfg.components.includes('hod');
  const useDow = cfg.components.includes('dow');
  const useMoy = cfg.components.includes('moy');
  const slots = cfg.slots;
  const slotOf = useHod ? (slots === 96 ? feat.qh : feat.hour) : null;

  // Cobertura del calendario.
  const dowCount = new Float64Array(7);
  for (let i = 0; i < n; i++) dowCount[feat.dow[i]]++;
  const dowObserved = Array.from(dowCount, (c) => c > 0);
  const hasWorkday = dowObserved.slice(0, 5).some(Boolean);
  const hasWeekend = dowObserved[5] || dowObserved[6];
  let interact = cfg.interactHodDow;
  if (interact && !(hasWorkday && hasWeekend)) interact = false;
  if (useHod) {
    const groups = interact ? 2 : 1;
    const cnt = new Float64Array(groups * slots);
    for (let i = 0; i < n; i++) cnt[(interact && feat.dow[i] > 4 ? slots : 0) + slotOf[i]]++;
    const missing = [];
    for (let s = 0; s < groups * slots; s++) if (cnt[s] === 0) missing.push(s % slots);
    if (missing.length) {
      throw fail('SEASONAL_COVERAGE', `No se puede estimar el perfil horario: el histórico no tiene datos de ${missing.length} de las ${slots} franjas del día${interact ? ' (en laborables o en fin de semana)' : ''}. Aporta más datos o quita la estacionalidad horaria.`);
    }
  }
  if (useMoy) {
    const cnt = new Float64Array(12);
    for (let i = 0; i < n; i++) cnt[feat.month[i]]++;
    const missing = [];
    for (let m = 0; m < 12; m++) if (cnt[m] === 0) missing.push(MONTH_NAMES[m]);
    if (missing.length) {
      throw fail('SEASONAL_COVERAGE', `No se puede estimar la estacionalidad mensual: el histórico no tiene datos de ${missing.join(', ')}. Hace falta al menos un año completo; aporta más datos o quita el componente mensual.`);
    }
  }

  // ── Columnas del diseño (ficticias respecto a una categoría base) ──
  const names = ['const'];
  let k = 1;
  const trendCol = cfg.trend ? k++ : -1;
  if (cfg.trend) names.push('trend');
  let hodBase = -1;
  let hodWeekendBase = -1;
  if (useHod) {
    hodBase = k;
    k += slots - 1;
    for (let s = 1; s < slots; s++) names.push(interact ? `hodW_${s}` : `hod_${s}`);
    if (interact) {
      hodWeekendBase = k;
      k += slots - 1;
      for (let s = 1; s < slots; s++) names.push(`hodE_${s}`);
    }
  }
  // Nivel del fin de semana cuando hay interacción pero no componente 'dow'.
  const weekendCol = interact && !useDow ? k++ : -1;
  if (weekendCol >= 0) names.push('weekend');
  const dowCol = new Int32Array(7).fill(-1);
  let dowBaseDay = -1;
  if (useDow) {
    for (let d = 0; d < 7; d++) {
      if (!dowObserved[d]) continue;
      if (dowBaseDay < 0) { dowBaseDay = d; continue; }
      dowCol[d] = k++;
      names.push(`dow_${d}`);
    }
  }
  let moyBase = -1;
  if (useMoy) {
    moyBase = k;
    k += 11;
    for (let m = 1; m < 12; m++) names.push(`moy_${m}`);
  }
  if (n < 2 * k || n < k + 3) {
    throw fail('TOO_FEW_OBS', `Hacen falta al menos ${Math.max(2 * k, k + 3)} observaciones para estimar esta estacionalidad (${k} coeficientes) y la serie tiene ${n}. Simplifica la estacionalidad o aporta más datos.`);
  }

  // Índices de las (≤ 3) ficticias activas de cada fila; −1 = ninguna (categoría base).
  const a1 = new Int32Array(n).fill(-1);
  const a2 = new Int32Array(n).fill(-1);
  const a3 = new Int32Array(n).fill(-1);
  const tau = cfg.trend ? new Float64Array(n) : null;
  const t0 = n > 0 ? t[0] : 0;
  for (let i = 0; i < n; i++) {
    const d = feat.dow[i];
    if (useHod) {
      const s = slotOf[i];
      if (s > 0) a1[i] = (interact && d > 4 ? hodWeekendBase : hodBase) + s - 1;
    }
    if (weekendCol >= 0) { if (d > 4) a2[i] = weekendCol; } else if (useDow) a2[i] = dowCol[d];
    if (useMoy) { const m = feat.month[i]; if (m > 0) a3[i] = moyBase + m - 1; }
    if (tau) tau[i] = (t[i] - t0) / YEAR_MS;
  }

  // ── Ecuaciones normales acumuladas por categorías ──
  const accumulate = (v, G, b) => {
    const act = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      let m = 1;
      act[0] = 0;
      if (a1[i] >= 0) act[m++] = a1[i];
      if (a2[i] >= 0) act[m++] = a2[i];
      if (a3[i] >= 0) act[m++] = a3[i];
      const vi = v[i];
      for (let p = 0; p < m; p++) {
        const cp = act[p];
        b[cp] += vi;
        if (G) for (let q = 0; q < m; q++) G[cp * k + act[q]] += 1;
      }
      if (trendCol >= 0) {
        const tt = tau[i];
        b[trendCol] += tt * vi;
        if (G) {
          G[trendCol * k + trendCol] += tt * tt;
          for (let p = 0; p < m; p++) {
            G[trendCol * k + act[p]] += tt;
            G[act[p] * k + trendCol] += tt;
          }
        }
      }
    }
  };
  const G = new Float64Array(k * k);
  const Xty = new Float64Array(k);
  // Se centra x para no perder cifras cuando el nivel es grande frente a la variación.
  let xMean = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(t[i])) {
      throw fail('NOT_FINITE', 'La serie contiene valores no numéricos: límpiala antes de estimar la estacionalidad.');
    }
    xMean += x[i];
  }
  xMean /= n;
  const xc = new Float64Array(n);
  for (let i = 0; i < n; i++) xc[i] = x[i] - xMean;
  accumulate(xc, G, Xty);

  // Equilibrado + Cholesky.
  const sc = new Float64Array(k);
  for (let j = 0; j < k; j++) {
    if (!(G[j * k + j] > 0)) throw fail('RANK_DEFICIENT', 'La estacionalidad pedida no se puede estimar con estos datos (hay categorías sin observaciones).');
    sc[j] = 1 / Math.sqrt(G[j * k + j]);
  }
  const L = new Float64Array(k * k);
  for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) L[i * k + j] = G[i * k + j] * sc[i] * sc[j];
  if (!cholFlat(L, k)) {
    throw fail('RANK_DEFICIENT', 'La estacionalidad pedida no se puede estimar con estos datos: los componentes son redundantes entre sí (p. ej. tendencia y meses con menos de dos años de histórico). Quita algún componente.');
  }
  const solveScaled = (rhs) => {
    const r = new Float64Array(k);
    for (let j = 0; j < k; j++) r[j] = rhs[j] * sc[j];
    const z = cholSolveFlat(L, k, r);
    for (let j = 0; j < k; j++) z[j] *= sc[j];
    return z;
  };
  const beta = solveScaled(Xty);
  const predictRow = (i, bb) => {
    let s = bb[0];
    if (a1[i] >= 0) s += bb[a1[i]];
    if (a2[i] >= 0) s += bb[a2[i]];
    if (a3[i] >= 0) s += bb[a3[i]];
    if (trendCol >= 0) s += bb[trendCol] * tau[i];
    return s;
  };
  // Un paso de refinamiento con el residuo calculado sobre los datos.
  const r0 = new Float64Array(n);
  for (let i = 0; i < n; i++) r0[i] = xc[i] - predictRow(i, beta);
  const g = new Float64Array(k);
  accumulate(r0, null, g);
  const delta = solveScaled(g);
  for (let j = 0; j < k; j++) beta[j] += delta[j];
  let rss = 0;
  let tss = 0;
  for (let i = 0; i < n; i++) {
    const e = xc[i] - predictRow(i, beta);
    rss += e * e;
    tss += xc[i] * xc[i];
  }
  beta[0] += xMean;
  const dfResid = n - k;
  const sigma2 = rss / dfResid;
  const invDiagScaled = cholInvDiag(L, k);
  const stderr = new Array(k);
  for (let j = 0; j < k; j++) stderr[j] = Math.sqrt(sigma2 * invDiagScaled[j] * sc[j] * sc[j]);
  const r2 = tss > 0 ? 1 - rss / tss : 0;
  const adjR2 = tss > 0 ? 1 - ((n - 1) / dfResid) * (1 - r2) : 0;

  // ── Forma centrada: nivel + efectos de media cero ──
  let level = beta[0];
  const trendPerYear = trendCol >= 0 ? beta[trendCol] : 0;
  const dowEff = new Array(7).fill(0);
  let hasDowEff = false;
  if (useDow) {
    hasDowEff = true;
    for (let d = 0; d < 7; d++) dowEff[d] = dowCol[d] >= 0 ? beta[dowCol[d]] : 0;
  } else if (weekendCol >= 0) {
    hasDowEff = true;
    dowEff[5] = beta[weekendCol];
    dowEff[6] = beta[weekendCol];
  }
  let hod = null;
  let hodWorkday = null;
  let hodWeekend = null;
  const centred = (base) => {
    const raw = new Array(slots);
    raw[0] = 0;
    let m = 0;
    for (let s = 1; s < slots; s++) { raw[s] = beta[base + s - 1]; m += raw[s]; }
    m /= slots;
    for (let s = 0; s < slots; s++) raw[s] -= m;
    return { eff: raw, mean: m };
  };
  if (useHod && !interact) {
    const c = centred(hodBase);
    hod = c.eff;
    level += c.mean;
  } else if (useHod) {
    const w = centred(hodBase);
    const e = centred(hodWeekendBase);
    hodWorkday = w.eff;
    hodWeekend = e.eff;
    // La media de cada perfil pasa al efecto de sus días.
    for (let d = 0; d < 5; d++) dowEff[d] += w.mean;
    for (let d = 5; d < 7; d++) dowEff[d] += e.mean;
    hasDowEff = true;
  }
  let dow = null;
  if (hasDowEff) {
    let m = 0;
    let cnt = 0;
    for (let d = 0; d < 7; d++) if (dowObserved[d]) { m += dowEff[d]; cnt++; }
    m /= cnt;
    dow = dowEff.map((v, d) => (dowObserved[d] ? v - m : 0));
    level += m;
  }
  let moy = null;
  if (useMoy) {
    const raw = new Array(12);
    raw[0] = 0;
    let m = 0;
    for (let j = 1; j < 12; j++) { raw[j] = beta[moyBase + j - 1]; m += raw[j] * MONTH_DAYS[j]; }
    m /= 365.25;
    moy = raw.map((v) => v - m);
    level += m;
  }

  const params = {
    components: cfg.components.slice(),
    trend: cfg.trend,
    interactHodDow: interact,
    slots,
    level,
    trendPerYear,
    t0,
    hod,
    hodWorkday,
    hodWeekend,
    dow,
    moy,
    dowObserved,
    nCoef: k,
    r2,
  };
  const fitted = evalSeasonal(params, t);
  const resid = new Float64Array(n);
  for (let i = 0; i < n; i++) resid[i] = x[i] - fitted[i];
  warnings.push(...seasonalWarnings(params, cfg));
  return {
    params,
    fitted,
    resid,
    ols: { names, beta: Array.from(beta), stderr, nObs: n, nParams: k, rss, sigma2, r2, adjR2 },
    warnings,
  };
}

/**
 * Avisos que se deducen de los parámetros estimados (así salen igual al estimar y al
 * refiltrar un proyecto guardado). `requested` = la estacionalidad pedida.
 */
export function seasonalWarnings(sp, requested) {
  const out = [];
  if (!sp) return out;
  if (requested && requested.interactHodDow && !sp.interactHodDow && sp.components.includes('hod')) {
    out.push('El histórico no tiene a la vez laborables y fines de semana: se usa un único perfil horario.');
  }
  if (sp.dow && Array.isArray(sp.dowObserved) && sp.dowObserved.some((o) => !o)) {
    const miss = DOW_NAMES.filter((_, d) => !sp.dowObserved[d]);
    out.push(`El histórico no tiene datos de ${miss.join(', ')}: su efecto se toma como neutro (0).`);
  }
  if (sp.trend) {
    out.push('La tendencia lineal se prolonga indefinidamente en la simulación: úsala solo si tiene justificación económica y el horizonte es corto.');
  }
  return out;
}

// ─────────────────────────────── evaluación ───────────────────────────────

function checkParams(sp) {
  if (!sp || typeof sp !== 'object' || !Number.isFinite(sp.level)) {
    throw fail('SPEC', 'Faltan los parámetros de la estacionalidad (hay que estimarla antes de evaluarla).');
  }
}

function evalInto(sp, times, withLevel) {
  checkParams(sp);
  const n = times.length;
  const out = new Float64Array(n);
  const feat = timeFeatures(times);
  const slotOf = sp.slots === 96 ? feat.qh : feat.hour;
  const tr = withLevel && sp.trend ? sp.trendPerYear : 0;
  const base = withLevel ? sp.level : 0;
  const { hod, hodWorkday, hodWeekend, dow, moy } = sp;
  for (let i = 0; i < n; i++) {
    let s = base;
    if (tr !== 0) s += tr * ((times[i] - sp.t0) / YEAR_MS);
    if (hod) s += hod[slotOf[i]];
    else if (hodWorkday) s += (feat.dow[i] > 4 ? hodWeekend : hodWorkday)[slotOf[i]];
    if (dow) s += dow[feat.dow[i]];
    if (moy) s += moy[feat.month[i]];
    out[i] = s;
  }
  return out;
}

/** s(τ) en los instantes dados (pasados o futuros). */
export function evalSeasonal(sp, times) {
  return evalInto(sp, times, true);
}

/**
 * s̃(τ): la forma estacional de media cero (sin nivel ni tendencia). Su media sobre un
 * calendario completo es 0; se usa para dar forma a una curva de precios a plazo.
 */
export function seasonalShape(sp, times) {
  return evalInto(sp, times, false);
}

/** s(τ) en un instante. */
export function seasonalAt(sp, ms) {
  return evalInto(sp, [ms], true)[0];
}

/** s̃(τ) en un instante. */
export function seasonalShapeAt(sp, ms) {
  return evalInto(sp, [ms], false)[0];
}
