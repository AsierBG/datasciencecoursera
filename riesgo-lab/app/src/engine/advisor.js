// Consejero por reglas: traduce el diagnóstico de una serie en una propuesta de modelo,
// decisión a decisión, con el motivo y la evidencia de cada una.
//
//   recommend(meta, diagnostics) → Recommendation     (ver ARCHITECTURE.md §8)
//   rankFits(fits) → [{ …fit, rank, deltaAic, deltaBic, residualsOk, note }]
//   candidateList(rec, diagnostics) → modelos comparables entre sí (misma transformación)
//   PRESETS → { [id]: { name, spec } }                 nombres clásicos = combinaciones de bloques
//   presetOf(spec) → id | null,  specName(spec) → nombre legible
//   baseSpec(overrides) → ModelSpec dinámico completo
//
// Es determinista y explicable: la misma serie da siempre la misma recomendación, y cada
// decisión cita los números que la sostienen. Claude puede matizarla, pero no la sustituye.

// ── Especificaciones ─────────────────────────────────────────────────────────

/** ModelSpec dinámico completo a partir de lo que cambie respecto al browniano geométrico. */
export function baseSpec(overrides = {}) {
  return {
    family: 'dynamic',
    transform: 'log', seasonality: null, mean: 'rw', vol: 'const', dist: 'normal', jumps: false,
    drift: { mode: 'zero', annual: 0, level: null, curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' } },
    params: null, paramsSource: 'fit', start: null,
    ...overrides,
  };
}

export const PRESETS = {
  gbm: { name: 'Browniano geométrico (GBM)', spec: { transform: 'log', mean: 'rw', vol: 'const', dist: 'normal', jumps: false } },
  abm: { name: 'Paseo aleatorio aritmético', spec: { transform: 'none', mean: 'rw', vol: 'const', dist: 'normal', jumps: false } },
  ou: { name: 'Reversión a la media (Ornstein-Uhlenbeck)', spec: { transform: 'none', mean: 'ar1', vol: 'const', dist: 'normal', jumps: false } },
  schwartz1: { name: 'Reversión a la media en logaritmos (Schwartz, 1 factor)', spec: { transform: 'log', mean: 'ar1', vol: 'const', dist: 'normal', jumps: false } },
  garch: { name: 'GARCH(1,1)', spec: { mean: 'rw', vol: 'garch', jumps: false } },
  gjr: { name: 'GJR-GARCH (volatilidad asimétrica)', spec: { mean: 'rw', vol: 'gjr', jumps: false } },
  egarch: { name: 'EGARCH', spec: { mean: 'rw', vol: 'egarch', jumps: false } },
  ewma: { name: 'EWMA (RiskMetrics)', spec: { mean: 'rw', vol: 'ewma', jumps: false } },
  merton: { name: 'Difusión con saltos (Merton)', spec: { transform: 'log', mean: 'rw', vol: 'const', dist: 'normal', jumps: true } },
  mrjd: { name: 'Reversión a la media con saltos', spec: { mean: 'ar1', vol: 'const', dist: 'normal', jumps: true } },
  hs: { name: 'Simulación histórica', spec: { mean: 'rw', vol: 'const', dist: 'empirical', jumps: false } },
  fhs: { name: 'Simulación histórica filtrada (FHS)', spec: { mean: 'rw', vol: 'garch', dist: 'empirical', jumps: false } },
};

const PRESET_ORDER = ['merton', 'mrjd', 'hs', 'fhs', 'gbm', 'abm', 'schwartz1', 'ou', 'garch', 'gjr', 'egarch', 'ewma'];

/** Id del preset que describe exactamente esta combinación de bloques, o null. */
export function presetOf(spec) {
  if (!spec || spec.family !== 'dynamic') return null;
  for (const id of PRESET_ORDER) {
    const p = PRESETS[id].spec;
    let ok = true;
    for (const k of Object.keys(p)) if (spec[k] !== p[k]) { ok = false; break; }
    if (!ok) continue;
    // Los presets de volatilidad admiten normal o t; los "históricos" exigen empírica.
    if ((id === 'garch' || id === 'gjr' || id === 'egarch' || id === 'ewma') && spec.dist === 'empirical') continue;
    if ((id === 'gbm' || id === 'abm' || id === 'ou' || id === 'schwartz1') && spec.dist !== 'normal') continue;
    return id;
  }
  return null;
}

const VOL_NAMES = { const: 'volatilidad constante', ewma: 'volatilidad EWMA', garch: 'volatilidad GARCH(1,1)', gjr: 'volatilidad GJR-GARCH', egarch: 'volatilidad EGARCH' };
const DIST_NAMES = { normal: 'innovaciones normales', t: 'colas t de Student', empirical: 'innovaciones empíricas' };

/** Nombre legible de una especificación ("GARCH(1,1) con colas t de Student"). */
export function specName(spec) {
  if (!spec) return 'Sin modelo';
  if (spec.family === 'iid') return 'Distribución fija (sin dinámica)';
  if (spec.family === 'det') return 'Determinista';
  const id = presetOf(spec);
  const extras = [];
  let name;
  if (id) {
    name = PRESETS[id].name;
    if ((id === 'garch' || id === 'gjr' || id === 'egarch' || id === 'ewma') && spec.dist === 't') extras.push('colas t de Student');
    if (id === 'mrjd' && spec.transform === 'log') name += ' (en logaritmos)';
  } else {
    const log = spec.transform === 'log' ? ' en logaritmos' : '';
    name = spec.mean === 'ar1' ? `Reversión a la media${log}` : `Paseo aleatorio${log}`;
    if (spec.vol !== 'const') extras.push(VOL_NAMES[spec.vol]);
    if (spec.dist !== 'normal') extras.push(DIST_NAMES[spec.dist]);
    if (spec.jumps) extras.push('saltos');
  }
  if (spec.seasonality) extras.push('estacionalidad');
  if (!extras.length) return name;
  const joined = extras.length === 1 ? extras[0] : `${extras.slice(0, -1).join(', ')} y ${extras[extras.length - 1]}`;
  if (!name.includes(' con ')) return `${name} con ${joined}`;
  return extras.length === 1 ? `${name} y ${joined}` : `${name}, ${joined}`;
}

// ── Utilidades de texto ──────────────────────────────────────────────────────

function n(x, d = 2) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return x.toFixed(d).replace('.', ',').replace(/^-/, '−');
}
function pv(p) {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  return p < 0.001 ? '< 0,001' : n(p, 3);
}
function pc(x, d = 0) { return Number.isFinite(x) ? `${n(x * 100, d)} %` : '—'; }
const DAY = 86_400_000;

function leverageInfo(lev) {
  if (lev === null || lev === undefined) return { corr: NaN, significant: false };
  if (typeof lev === 'number') return { corr: lev, significant: false };
  return { corr: lev.corr ?? lev.value ?? lev.rho ?? NaN, significant: !!(lev.significant ?? lev.reject) };
}

// ── Recomendación ────────────────────────────────────────────────────────────

/**
 * @param {{ name?, unit?, freq?, nature?: { category?: string, canBeNegative?: boolean|null } }} meta
 * @param {object} d Diagnostics
 * @returns Recommendation
 */
export function recommend(meta, d) {
  const cat = meta?.nature?.category || 'other';
  const flags = d.flags || {};
  const steps = [];
  const warnings = [];
  const r = d.returns || {};
  const nObs = d.n || 0;
  const spanYears = Number.isFinite(d.start) && Number.isFinite(d.end) ? (d.end - d.start) / (365.25 * DAY) : NaN;

  // 1 · Transformación
  const nonPos = d.quality?.nonPositive ?? 0;
  const tr = d.transform || {};
  const nearZero = d.canLog !== false && !flags.hasNonPositive && (tr.suggested === 'level' || d.scale === 'level');
  let transform;
  if (flags.hasNonPositive || d.canLog === false || meta?.nature?.canBeNegative === true) {
    transform = 'none';
    steps.push({
      decision: 'transform', choice: 'none', label: 'Sin transformar (niveles)',
      why: nonPos > 0
        ? 'La serie tiene valores cero o negativos, así que no admite logaritmos: se modeliza el nivel y sus variaciones en unidades absolutas.'
        : 'Has indicado que la variable puede tomar valores negativos: se modeliza el nivel, no su logaritmo, para que las trayectorias también puedan cruzar el cero.',
      evidence: [{ label: 'Valores ≤ 0 en el histórico', value: String(nonPos), verdict: nonPos > 0 ? 'warn' : 'info' }],
    });
  } else if (nearZero) {
    transform = 'none';
    steps.push({
      decision: 'transform', choice: 'none', label: 'Sin transformar (niveles)',
      why: 'Todos los valores son positivos, pero la serie llega a rozar el cero y sus variaciones no crecen con el nivel. En logaritmos, un movimiento pequeño cerca de cero se convierte en un rendimiento enorme y deforma la volatilidad y las colas: se modeliza el nivel.',
      evidence: [
        { label: 'Mínimo frente a la mediana', value: Number.isFinite(tr.minOverMedian) ? pc(tr.minOverMedian, 1) : n(d.level?.describe?.min, 2), verdict: 'warn' },
        { label: 'Relación entre el tamaño de las variaciones y el nivel', value: n(tr.volLevelCorr?.diff, 2), verdict: 'info' },
      ],
    });
    warnings.push({ level: 'info', text: 'Al modelizar el nivel, alguna trayectoria puede cruzar el cero. Si la variable no puede ser negativa, revisa las comprobaciones de la pantalla Trayectorias y, si hace falta, elige logaritmos.' });
  } else {
    transform = 'log';
    steps.push({
      decision: 'transform', choice: 'log', label: 'Logaritmo',
      why: 'Todos los valores son positivos: al modelizar el logaritmo, las variaciones son proporcionales al nivel y las trayectorias nunca cruzan el cero.',
      evidence: [{ label: 'Mínimo del histórico', value: n(d.level?.describe?.min, 2), verdict: 'good' }],
    });
  }

  // Los indicadores de estacionariedad se leen en la escala en la que trabajará el modelo.
  const stationary = transform === 'log' ? (flags.stationaryLog ?? flags.stationary) : (flags.stationaryLevel ?? flags.stationary);
  const revertsFlag = transform === 'log' ? (flags.meanRevertingLog ?? flags.meanReverting) : (flags.meanRevertingLevel ?? flags.meanReverting);

  // 2 · Media: paseo aleatorio o reversión
  const lev = (transform === 'log' && d.levelLog) ? d.levelLog : d.level || {};
  const adfP = lev.adf?.pValue;
  const kpssP = lev.kpss?.pValue;
  const phi = lev.ar1?.phi;
  const half = lev.ar1?.halfLifeSteps;
  const evMean = [
    { label: 'ADF (H0: raíz unitaria), p-valor', value: pv(adfP), verdict: adfP < 0.05 ? 'good' : 'info' },
    { label: 'KPSS (H0: estacionaria), p-valor', value: pv(kpssP), verdict: kpssP < 0.05 ? 'info' : 'good' },
    { label: 'Coeficiente AR(1)', value: n(phi, 4), verdict: 'info' },
    { label: 'Semivida de un shock', value: Number.isFinite(half) ? `${n(half, 1)} pasos` : 'no revierte', verdict: 'info' },
  ];
  let mean;
  let meanWhy;
  const halfShort = Number.isFinite(half) && half > 0 && half < nObs / 4;
  if (stationary === 'yes' && halfShort && !(cat === 'future' && half > nObs / 10)) {
    mean = 'ar1';
    meanWhy = 'Los dos contrastes coinciden en que la serie vuelve a un nivel: ADF rechaza la raíz unitaria y KPSS no rechaza la estacionariedad. Con reversión a la media, la incertidumbre deja de crecer a partir de cierto horizonte.';
  } else if (stationary === 'ambiguous' && halfShort && revertsFlag && ['spot', 'spread', 'rate', 'volume'].includes(cat)) {
    mean = 'ar1';
    meanWhy = 'Los contrastes no son concluyentes, pero la semivida estimada es corta frente a la longitud del histórico y este tipo de variable suele volver a un nivel. Se propone reversión a la media; compárala con el paseo aleatorio antes de decidir.';
    warnings.push({ level: 'warn', text: 'ADF y KPSS no coinciden sobre si la serie es estacionaria. Calibra también la alternativa de paseo aleatorio y compara los abanicos: a horizontes largos son muy distintos.' });
  } else {
    mean = 'rw';
    if (stationary === 'no') meanWhy = 'ADF no rechaza la raíz unitaria y KPSS rechaza la estacionariedad: la serie no muestra un nivel al que vuelva. Se modelizan sus variaciones (paseo aleatorio), y la incertidumbre crece con el horizonte.';
    else if (cat === 'future' && stationary === 'yes') {
      meanWhy = 'Los contrastes sugieren cierta reversión, pero es lenta y se trata de un futuro, cuyo precio no debería ser predecible a partir de su nivel. Se propone paseo aleatorio; la reversión queda como alternativa.';
      warnings.push({ level: 'info', text: 'Los contrastes detectan algo de reversión en este futuro. Suele deberse a la ventana elegida; si tienes motivos para creer en un nivel de equilibrio, prueba la alternativa con reversión.' });
    } else meanWhy = 'No hay evidencia clara de que la serie vuelva a un nivel en un plazo corto frente al histórico disponible. Se propone el paseo aleatorio, que no supone ningún nivel de equilibrio.';
  }
  steps.push({ decision: 'mean', choice: mean, label: mean === 'ar1' ? 'Reversión a la media' : 'Paseo aleatorio', why: meanWhy, evidence: evMean });

  // 3 · Estacionalidad (solo tiene sentido alrededor de un nivel)
  const seas = d.seasonality || {};
  const comps = [];
  const evSeas = [];
  for (const [k, label] of [['hod', 'Perfil horario'], ['dow', 'Perfil semanal'], ['moy', 'Perfil anual (meses)']]) {
    const c = seas[k];
    if (!c) continue;
    const sig = typeof c.significant === 'boolean' ? c.significant : (c.pValue < 0.01 && c.strength >= 0.02);
    evSeas.push({ label: `${label}: explica`, value: `${pc(c.strength, 1)} (p ${pv(c.pValue)})`, verdict: sig ? 'good' : 'info' });
    if (!sig) continue;
    if (k === 'moy' && !(spanYears >= 2)) {
      warnings.push({ level: 'info', text: 'Hay diferencias entre meses, pero con menos de dos años de datos no se puede separar un patrón anual de una simple tendencia: no se incluye el perfil mensual.' });
      continue;
    }
    comps.push(k);
  }
  let seasonality = null;
  if (mean === 'ar1' && comps.length) {
    seasonality = { components: comps, trend: false, interactHodDow: comps.includes('hod') && comps.includes('dow') };
    steps.push({
      decision: 'seasonality', choice: 'on', label: `Con estacionalidad (${comps.map((c) => ({ hod: 'horaria', dow: 'semanal', moy: 'anual' }[c])).join(', ')})`,
      why: 'La serie tiene un patrón de calendario que se repite. Se estima como una parte determinista y el modelo aleatorio describe solo las desviaciones respecto a ese patrón; si no, el patrón se confundiría con volatilidad.',
      evidence: evSeas,
    });
  } else {
    steps.push({
      decision: 'seasonality', choice: 'off', label: 'Sin estacionalidad',
      why: comps.length && mean === 'rw'
        ? 'Se detecta un patrón de calendario, pero en un paseo aleatorio no hay un nivel alrededor del cual colocarlo. Si la variable es un spot con perfil horario o semanal, elige reversión a la media para poder modelizarlo.'
        : 'No se aprecia un patrón de calendario relevante en esta frecuencia.',
      evidence: evSeas,
    });
    if (comps.length && mean === 'rw') warnings.push({ level: 'warn', text: 'Hay un patrón estacional que este modelo no recoge. Revisa la decisión entre paseo aleatorio y reversión a la media.' });
  }

  // 4–6 · Volatilidad, saltos e innovaciones (se deciden juntos porque se condicionan)
  const lv = leverageInfo(r.leverage);
  const kurt = r.describe?.kurt;
  const skew = r.describe?.skew;
  const nu = r.tFit?.nu;
  const jumps = r.jumps || {};
  const nRet = r.describe?.n ?? Math.max(1, nObs - 1);
  const jumpShare = Number.isFinite(jumps.count) ? jumps.count / nRet : NaN;
  const evVol = [
    { label: 'ARCH-LM (H0: sin efectos ARCH), p-valor', value: pv(r.archLM?.pValue), verdict: r.archLM?.pValue < 0.05 ? 'warn' : 'good' },
    { label: 'Ljung-Box sobre rendimientos², p-valor', value: pv(r.squared?.ljungBox?.pValue), verdict: r.squared?.ljungBox?.pValue < 0.05 ? 'warn' : 'good' },
    { label: 'Correlación rendimiento → volatilidad futura', value: n(lv.corr, 3), verdict: lv.significant ? 'warn' : 'info' },
  ];
  const evTails = [
    { label: 'Exceso de curtosis', value: n(kurt, 2), verdict: kurt > 1 ? 'warn' : 'good' },
    { label: 'Asimetría', value: n(skew, 2), verdict: Math.abs(skew) > 0.5 ? 'warn' : 'info' },
    { label: 'Jarque-Bera (H0: normal), p-valor', value: pv(r.jb?.pValue), verdict: r.jb?.pValue < 0.05 ? 'warn' : 'good' },
    { label: 'Grados de libertad de la t ajustada', value: n(nu, 1), verdict: nu < 10 ? 'warn' : 'info' },
  ];
  const evJumps = [
    { label: 'Movimientos extremos detectados', value: String(jumps.count ?? '—'), verdict: flags.jumps ? 'warn' : 'info' },
    { label: 'Esperados si fueran normales', value: n(jumps.expected, 1), verdict: 'info' },
    { label: 'Frecuencia', value: Number.isFinite(jumps.perYear) ? `${n(jumps.perYear, 1)} al año (${pc(jumpShare, 1)} de los pasos)` : '—', verdict: 'info' },
    ...(Number.isFinite(jumps.varShare) ? [{ label: 'Parte de la varianza que explican', value: pc(jumps.varShare, 0), verdict: 'info' }] : []),
  ];

  // Saltos: solo cuando son sucesos raros y con peso propio. Si los "saltos" detectados son
  // frecuentes, lo que hay son colas gruesas o rachas de volatilidad, y un proceso de saltos
  // se calibra mal (acaba funcionando como una segunda volatilidad).
  const jumpsRare = jumpShare <= 0.015;
  const jumpsHeavy = !Number.isFinite(jumps.varShare) || jumps.varShare >= 0.15;
  const useJumps = !!flags.jumps && cat === 'spot' && !flags.shortSample && jumpsRare && jumpsHeavy;
  let vol;
  let volWhy;
  if (flags.shortSample) {
    vol = 'const';
    volWhy = 'Con tan pocos datos no se puede estimar con fiabilidad cómo cambia la volatilidad en el tiempo: se usa una volatilidad constante, que solo pide un parámetro.';
  } else if (useJumps) {
    vol = 'const';
    volWhy = 'Los movimientos extremos se van a modelizar como saltos; el resto del tiempo la volatilidad se toma constante. (La aplicación no combina saltos con volatilidad GARCH.)';
  } else if (flags.archEffects && lv.significant && lv.corr < 0) {
    vol = 'gjr';
    volWhy = 'La volatilidad viene en rachas y además sube más tras las caídas que tras las subidas. GJR-GARCH recoge las dos cosas.';
  } else if (flags.archEffects && lv.significant && lv.corr > 0) {
    vol = 'egarch';
    volWhy = 'La volatilidad viene en rachas y además sube más tras las subidas que tras las caídas, como ocurre con los picos de precio. EGARCH admite esa asimetría en cualquiera de los dos sentidos.';
  } else if (flags.archEffects) {
    vol = 'garch';
    volWhy = 'La volatilidad viene en rachas: a los días agitados les siguen días agitados. GARCH(1,1) hace que la volatilidad simulada también se agrupe y parta del nivel actual, no de la media histórica.';
  } else {
    vol = 'const';
    volWhy = 'No hay evidencia de que la volatilidad cambie de forma predecible: basta una volatilidad constante.';
  }
  steps.push({ decision: 'vol', choice: vol, label: { const: 'Constante', garch: 'GARCH(1,1)', gjr: 'GJR-GARCH', egarch: 'EGARCH', ewma: 'EWMA' }[vol], why: volWhy, evidence: evVol });

  let dist;
  let distWhy;
  if (useJumps) {
    dist = 'normal';
    distWhy = 'Las colas gruesas las aportan los saltos; entre salto y salto las innovaciones se toman normales.';
  } else if (flags.fatTails && Number.isFinite(nu) && nu <= 2.6) {
    dist = 'empirical';
    distWhy = 'Las colas son tan gruesas que una t de Student quedaría al borde de tener varianza infinita. Se remuestrean los propios residuos del modelo, sin suponer ninguna forma.';
  } else if (flags.fatTails) {
    dist = 't';
    distWhy = 'Los movimientos grandes son más frecuentes de lo que permite una normal. La t de Student añade un parámetro (los grados de libertad) que engorda las colas lo que piden los datos.';
  } else {
    dist = 'normal';
    distWhy = 'La distribución de los rendimientos no se aparta de forma relevante de la normal.';
  }
  steps.push({ decision: 'dist', choice: dist, label: { normal: 'Normal', t: 't de Student', empirical: 'Empírica (residuos)' }[dist], why: distWhy, evidence: evTails });

  steps.push({
    decision: 'jumps', choice: useJumps ? 'on' : 'off', label: useJumps ? 'Con saltos' : 'Sin saltos',
    why: useJumps
      ? 'Hay muchos más movimientos extremos de los que explica una normal y la variable es un precio spot, donde los picos son un rasgo propio. Se modelizan aparte: con qué frecuencia llegan y qué tamaño tienen.'
      : flags.jumps && cat === 'spot' && !jumpsRare
        ? 'Hay muchos movimientos extremos, pero son demasiado frecuentes para tratarlos como sucesos aislados: se recogen mejor con colas gruesas y volatilidad cambiante. Un proceso de saltos tan activo se calibra mal.'
      : flags.jumps
        ? 'Hay movimientos extremos, pero se recogen mejor con colas gruesas (y, si procede, volatilidad cambiante) que con un proceso de saltos aparte.'
        : 'No hay un exceso de movimientos extremos que justifique un proceso de saltos.',
    evidence: evJumps,
  });

  // 7 · Senda central
  let driftMode;
  let driftWhy;
  const meanRet = r.describe?.mean;
  const sdRet = r.describe?.std;
  const tDrift = Number.isFinite(meanRet) && sdRet > 0 ? meanRet / (sdRet / Math.sqrt(Math.max(1, r.describe?.n ?? nObs - 1))) : NaN;
  const evDrift = [{ label: 'Estadístico t de la deriva histórica', value: n(tDrift, 2), verdict: Math.abs(tDrift) > 2 ? 'warn' : 'info' }];
  if (mean === 'ar1') {
    driftMode = 'hist';
    driftWhy = 'Las trayectorias vuelven al nivel de largo plazo estimado con el histórico (con su patrón estacional, si lo hay). Si tienes una curva forward o un presupuesto, puedes anclar la senda central a ellos.';
  } else if (Math.abs(tDrift) > 2 && ['volume', 'index'].includes(cat)) {
    driftMode = 'hist';
    driftWhy = 'La tendencia histórica es estadísticamente clara y en este tipo de variable tiene sentido prolongarla. Revisa que sea razonable para tu horizonte.';
  } else {
    driftMode = 'zero';
    driftWhy = 'La tendencia es lo que peor se estima con un histórico: unos pocos años no bastan para distinguirla del azar, y prolongarla suele ser un error. Por defecto las trayectorias no tienen tendencia; si dispones de una curva forward o un presupuesto, ancla la senda central a ellos.';
  }
  steps.push({ decision: 'drift', choice: driftMode, label: { hist: mean === 'ar1' ? 'Nivel de largo plazo histórico' : 'Deriva histórica', zero: 'Sin tendencia', manual: 'Manual', curve: 'Curva' }[driftMode], why: driftWhy, evidence: evDrift });

  const spec = baseSpec({ transform, seasonality, mean, vol, dist, jumps: useJumps });
  spec.drift.mode = driftMode;

  // Avisos generales
  if (flags.shortSample) warnings.push({ level: 'warn', text: `Solo hay ${nObs} datos. Los parámetros tendrán mucha incertidumbre: usa un modelo sencillo y toma los resultados como un orden de magnitud.` });
  const out = d.quality?.outlierCount ?? d.quality?.outliers?.length ?? 0;
  if (out > 0) warnings.push({ level: 'info', text: `Hay ${out} ${out === 1 ? 'dato atípico' : 'datos atípicos'} en el histórico. Comprueba en la pantalla Datos que son reales y no errores de carga: un solo dato erróneo cambia la volatilidad estimada.` });
  if ((d.quality?.gaps ?? 0) > 0) warnings.push({ level: 'info', text: `El histórico tiene ${d.quality.gaps} ${d.quality.gaps === 1 ? 'hueco' : 'huecos'} respecto a su frecuencia. Los rendimientos que cruzan un hueco cubren más tiempo que un paso normal.` });
  if (kurt > 20 && !useJumps) warnings.push({ level: 'info', text: 'La curtosis es extrema. Suele deberse a unos pocos episodios; compara el modelo con la simulación histórica filtrada para ver si las colas dependen de ellos.' });
  if (mean === 'ar1' && Number.isFinite(half) && nObs > 0 && half > nObs / 8) warnings.push({ level: 'info', text: 'La semivida estimada es larga respecto al histórico: el nivel de largo plazo está estimado con poca precisión.' });

  if (meta?.freq === 'H' || meta?.freq === 'QH' || d.freq === 'H' || d.freq === 'QH') warnings.push({ level: 'info', text: 'En series horarias o cuartohorarias suele quedar dependencia entre horas consecutivas que un modelo de un solo retardo no recoge del todo: compruébalo en la pestaña Validación. Si lo que necesitas son valores diarios, remuestrea la serie a diaria en Datos: el modelo ajusta mejor.' });

  // Alternativas
  const alternatives = [];
  const alt = (changes, why) => {
    const s = baseSpec({ ...spec, ...changes, drift: { ...spec.drift, ...(changes.drift || {}) } });
    if (s.mean === 'rw') { s.seasonality = null; if (s.drift.mode === 'hist' && spec.mean === 'ar1') s.drift.mode = 'zero'; }
    if (s.mean === 'ar1' && spec.mean === 'rw') s.drift.mode = 'hist';
    if (s.jumps) { s.vol = 'const'; s.dist = 'normal'; }
    const key = JSON.stringify([s.transform, s.seasonality, s.mean, s.vol, s.dist, s.jumps]);
    if (key === JSON.stringify([spec.transform, spec.seasonality, spec.mean, spec.vol, spec.dist, spec.jumps])) return;
    if (alternatives.some((a) => a.key === key)) return;
    alternatives.push({ key, spec: s, presetId: presetOf(s), name: specName(s), why });
  };
  alt({ vol: 'const', dist: 'normal', jumps: false, seasonality: mean === 'ar1' ? seasonality : null }, 'La referencia más simple: si un modelo más complejo no la mejora con claridad, quédate con esta.');
  if (mean === 'ar1') alt({ mean: 'rw' }, 'Sin reversión: útil para ver cuánto depende el abanico de suponer un nivel de equilibrio.');
  else if (stationary !== 'no') alt({ mean: 'ar1' }, 'Con reversión a la media: los contrastes no la descartan del todo.');
  if (!flags.shortSample) {
    if (vol !== 'garch' && !useJumps) alt({ vol: 'garch', jumps: false }, 'Con volatilidad cambiante, por si el agrupamiento es débil pero real.');
    if (dist !== 't' && !useJumps) alt({ dist: 't' }, 'Con colas gruesas, por si los extremos pesan más de lo que parece.');
    if (dist !== 'empirical') alt({ dist: 'empirical', jumps: false, vol: vol === 'const' && flags.archEffects ? 'garch' : vol }, 'Remuestrea los residuos observados: no supone ninguna forma para las colas ni para la asimetría.');
    if (flags.jumps && !useJumps) alt({ jumps: true, vol: 'const', dist: 'normal' }, 'Con un proceso de saltos explícito en lugar de colas gruesas.');
    if (useJumps) alt({ jumps: false, vol: flags.archEffects ? 'garch' : 'const', dist: 't' }, 'Sin saltos, con colas t: más simple de calibrar y a menudo suficiente.');
    if (vol === 'garch') alt({ vol: 'gjr' }, 'Permite que las caídas suban la volatilidad más que las subidas.');
    if (vol !== 'const' && vol !== 'ewma') alt({ vol: 'ewma' }, 'Versión más sencilla de la volatilidad cambiante, con un solo parámetro: útil si la persistencia de GARCH sale pegada a 1. Pensada para horizontes cortos: a horizontes largos su volatilidad simulada tiende a apagarse.');
  }
  for (const a of alternatives) delete a.key;

  return {
    primary: { spec, presetId: presetOf(spec), name: specName(spec) },
    steps,
    alternatives: alternatives.slice(0, 5),
    warnings,
  };
}

/**
 * Modelos que merece la pena comparar para una serie: la propuesta, sus alternativas y una
 * rejilla de combinaciones de volatilidad e innovaciones sobre la misma estructura. Todos
 * comparten la transformación de la propuesta, así que sus verosimilitudes (y por tanto AIC
 * y BIC) son comparables entre sí.
 * @returns {Array<{ presetId, name, spec, role: 'propuesta' | 'alternativa' | 'rejilla' }>}
 */
export function candidateList(rec, d) {
  const base = rec.primary.spec;
  const short = !!d?.flags?.shortSample;
  const out = [];
  const seen = new Set();
  const key = (s) => JSON.stringify([s.transform, s.seasonality, s.mean, s.vol, s.dist, s.jumps]);
  const add = (spec, role) => {
    const s = baseSpec({ ...spec, drift: { ...spec.drift }, params: null, paramsSource: 'fit' });
    if (s.jumps) { s.vol = 'const'; s.dist = 'normal'; }
    if (s.mean === 'rw') s.seasonality = null;
    if (s.transform !== base.transform) return;
    const k = key(s);
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ presetId: presetOf(s), name: specName(s), spec: s, role });
  };
  add(base, 'propuesta');
  for (const a of rec.alternatives || []) add(a.spec, 'alternativa');
  const grid = short
    ? [['const', 'normal'], ['const', 't']]
    : [['const', 'normal'], ['const', 't'], ['garch', 'normal'], ['garch', 't'], ['gjr', 't'], ['egarch', 't'], ['ewma', 'normal'], ['garch', 'empirical']];
  for (const [vol, dist] of grid) add({ ...base, vol, dist, jumps: false }, 'rejilla');
  if (!short) add({ ...base, vol: 'const', dist: 'normal', jumps: true }, 'rejilla');
  return out;
}

/** Versión reducida de una recomendación, para guardarla con la variable (informe). */
export function adviceSnapshot(rec, at) {
  return {
    at,
    presetId: rec.primary.presetId,
    name: rec.primary.name,
    steps: rec.steps.map((s) => ({ decision: s.decision, choice: s.choice, label: s.label, why: s.why, evidence: s.evidence })),
    warnings: rec.warnings,
  };
}

// ── Comparación de ajustes ───────────────────────────────────────────────────

/**
 * Ordena varios ajustes del mismo histórico por BIC y comenta sus residuos.
 * @param {Array<{ name, spec, summary: FitSummary }>} fits
 */
export function rankFits(fits) {
  const ok = fits.filter((f) => f.summary && Number.isFinite(f.summary.bic));
  if (!ok.length) return [];
  // EWMA no tiene volatilidad de largo plazo: puede ajustar muy bien el pasado con un solo
  // parámetro y, aun así, ser mala elección para simular muchos pasos (su volatilidad
  // simulada se apaga o se dispara). Se lista aparte, sin puesto, para que no «gane».
  const shortOnly = (f) => f.spec && f.spec.family === 'dynamic' && f.spec.vol === 'ewma';
  const main = ok.filter((f) => !shortOnly(f));
  const base = main.length ? main : ok;
  const minBic = Math.min(...base.map((f) => f.summary.bic));
  const minAic = Math.min(...base.map((f) => f.summary.aic));
  const rows = ok.map((f) => {
    const rd = f.summary.residualDiagnostics || {};
    const auto = rd.lbZ ? !(rd.lbZ.pValue < 0.05) : null;
    const arch = rd.lbZ2 ? !(rd.lbZ2.pValue < 0.05) : null;
    return {
      ...f,
      shortHorizonOnly: main.length > 0 && shortOnly(f),
      deltaBic: f.summary.bic - minBic,
      deltaAic: f.summary.aic - minAic,
      residualsOk: { autocorrelation: auto, archEffects: arch, all: auto !== false && arch !== false },
    };
  });
  rows.sort((a, b) => (a.shortHorizonOnly - b.shortHorizonOnly) || (a.summary.bic - b.summary.bic));
  let place = 0;
  rows.forEach((r) => {
    if (r.shortHorizonOnly) {
      r.rank = null;
      r.note = `${r.deltaBic < 0 ? 'Ajusta el pasado incluso mejor que el primero, pero' : 'Sencillo, pero'} su volatilidad no tiene nivel de largo plazo: al simular muchos pasos se apaga o se dispara. Solo para horizontes cortos; por eso no entra en la clasificación.`;
      return;
    }
    const i = place++;
    r.rank = i + 1;
    if (r.summary.converged === false) r.note = 'El ajuste no ha convergido con claridad: toma sus parámetros con cautela.';
    else if (i === 0 && r.residualsOk.all) r.note = 'Mejor equilibrio entre ajuste y sencillez, y sus residuos no dejan estructura por explicar.';
    else if (i === 0) r.note = 'Mejor BIC, pero sus residuos aún muestran estructura: mira la pestaña Validación.';
    else if (r.deltaBic < 2) r.note = 'Prácticamente empatado con el primero: elige el más simple o el que mejor valide.';
    else if (r.deltaBic < 10) r.note = 'Algo peor que el primero.';
    else r.note = 'Claramente peor que el primero.';
  });
  return rows;
}
