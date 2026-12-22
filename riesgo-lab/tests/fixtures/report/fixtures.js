// Proyectos de prueba del informe metodológico, construidos a mano a partir del contrato
// (ARCHITECTURE.md §4–§8). No dependen del motor: sirven aunque cambie su implementación.
//
//   futuresProject()     tres futuros GARCH-t, consejero, una decisión cambiada por el usuario
//                        (con nota), dependencia estimada, cópula t, trayectorias, comprobaciones
//                        y un backtest. Lleva texto hostil (<script>, &, *, $) en nombres y notas.
//   spotProject()        un spot horario con estacionalidad, reversión a la media y saltos; sin generar.
//   parametricProject()  una variable iid por paso, otra iid por trayectoria, una determinista y un
//                        modelo dinámico manual; generado, con matriz editada a mano.
//   bareProject()        proyecto recién creado, sin nada.

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Generador congruencial determinista en (0, 1). */
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 0.5) / 4294967296;
  };
}
function gauss(rnd) {
  return Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
}

function businessDays(start, n) {
  const t = new Float64Array(n);
  let ms = start;
  for (let i = 0; i < n; i++) {
    while (((new Date(ms).getUTCDay() + 6) % 7) > 4) ms += DAY;
    t[i] = ms;
    ms += DAY;
  }
  return t;
}

function logWalk(seed, t, level, sigma) {
  const rnd = lcg(seed);
  const y = new Float64Array(t.length);
  let x = Math.log(level);
  for (let i = 0; i < t.length; i++) {
    y[i] = Math.exp(x);
    x += sigma * gauss(rnd);
  }
  return y;
}

function describe(a) {
  const s = Float64Array.from(a).sort();
  const n = s.length;
  const mean = s.reduce((p, c) => p + c, 0) / n;
  const q = (p) => s[Math.min(n - 1, Math.floor(p * (n - 1)))];
  let m2 = 0; let m3 = 0; let m4 = 0;
  for (const v of s) { const d = v - mean; m2 += d * d; m3 += d * d * d; m4 += d * d * d * d; }
  m2 /= n; m3 /= n; m4 /= n;
  return { n, mean, std: Math.sqrt((m2 * n) / (n - 1)), min: s[0], p1: q(0.01), p5: q(0.05), p25: q(0.25), median: q(0.5), p75: q(0.75), p95: q(0.95), p99: q(0.99), max: s[n - 1], skew: m3 / m2 ** 1.5, kurt: m4 / (m2 * m2) - 3 };
}

const test = (id, name, stat, pValue, extra = {}) => ({ id, name, h0: '', stat, pValue, reject: pValue < 0.05, ...extra });

function futuresDiagnostics(series, { kurt = 3.4, nu = 5.6, archP = 0.0004 } = {}) {
  const { t, y } = series;
  const n = y.length;
  const r = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) r[i - 1] = Math.log(y[i] / y[i - 1]);
  const d = describe(r);
  const level = {
    describe: describe(y),
    adf: test('adf', 'ADF', -1.42, 0.572, { usedLag: 1, nObs: n - 2 }),
    kpss: test('kpss', 'KPSS', 1.87, 0.01, { lags: 18, nObs: n, pValueBound: 'upper' }),
    ar1: { phi: 0.9968, c: 0.01, sigma: 0.02, stderr: 0.002, mu: 4.1, halfLifeSteps: 216.3, nObs: n - 1 },
    acf: [], pacf: [],
  };
  return {
    n, freq: 'B', start: t[0], end: t[n - 1], ppy: 252, scale: 'log', seasonallyAdjusted: null,
    notes: [],
    quality: { missing: 0, duplicates: 0, gaps: 2, missingSteps: 3, gapList: [], zeros: 0, negatives: 0, nonPositive: 0, constantRuns: 0, outliers: [{ i: 400, t: t[400], y: y[400], z: 7.2 }], outlierCount: 1 },
    level, levelLog: { ...level, adf: test('adf', 'ADF', -1.61, 0.478, { usedLag: 1 }), kpss: test('kpss', 'KPSS', 2.05, 0.01, { pValueBound: 'upper' }) },
    canLog: true,
    returns: {
      kind: 'log', t: t.subarray(1), r, describe: { ...d, kurt, skew: -0.21 }, annualVol: d.std * Math.sqrt(252),
      jb: test('jb', 'Jarque-Bera', 412.7, 1e-12), ljungBox: test('ljungBox', 'Ljung-Box', 9.84, 0.455, { lags: 10 }), acf: [], pacf: [],
      squared: { ljungBox: test('ljungBox', 'Ljung-Box', 88.1, 1e-9, { lags: 10 }), acf: [] },
      archLM: test('archLM', 'ARCH-LM', 22.6, archP, { lags: 5 }),
      leverage: { corr: 0.041, z: 0.9, pValue: 0.37, significant: false, direction: null, nObs: n - 2 },
      tFit: { nu, loc: 0, scale: 0.015, logLik: 3400, logLikNormal: 3350, atBound: false, nObs: n - 1 },
      jumps: { threshold: 0.07, count: 6, expected: 0.6, idx: [], perYear: 1.2, meanSize: 0.01, stdSize: 0.09, sigmas: 3.5 },
    },
    seasonality: { basis: 'returns', hod: null, dow: { strength: 0.004, pValue: 0.41, profile: [0, 0, 0, 0, 0], significant: false }, moy: null, any: false },
    rollingVol: { window: 21, t: [], values: [] },
    flags: { stationary: 'no', meanReverting: false, archEffects: true, fatTails: true, jumps: false, asymmetry: false, seasonal: false, shortSample: false, hasNonPositive: false, adfRejects: false, kpssRejects: true, scale: 'log', stationaryLevel: 'ambiguous', stationaryLog: 'no', seasonallyAdjusted: false },
  };
}

function futuresAdvice(vol = 'garch') {
  return {
    at: Date.UTC(2026, 11, 20, 9, 30),
    presetId: 'garch',
    name: 'GARCH(1,1) con colas t de Student',
    steps: [
      { decision: 'transform', choice: 'log', label: 'Logaritmo', why: 'Todos los valores son positivos: al modelizar el logaritmo, las variaciones son proporcionales al nivel.', evidence: [{ label: 'Mínimo del histórico', value: '41,20', verdict: 'good' }] },
      { decision: 'mean', choice: 'rw', label: 'Paseo aleatorio', why: 'ADF no rechaza la raíz unitaria y KPSS rechaza la estacionariedad.', evidence: [{ label: 'ADF (H0: raíz unitaria), p-valor', value: '0,478', verdict: 'info' }, { label: 'KPSS (H0: estacionaria), p-valor', value: '0,010', verdict: 'info' }, { label: 'Coeficiente AR(1)', value: '0,9968', verdict: 'info' }] },
      { decision: 'seasonality', choice: 'off', label: 'Sin estacionalidad', why: 'No se aprecia un patrón de calendario relevante en esta frecuencia.', evidence: [{ label: 'Perfil semanal: explica', value: '0,4 % (p 0,410)', verdict: 'info' }] },
      { decision: 'vol', choice: vol, label: 'GARCH(1,1)', why: 'La volatilidad viene en rachas: a los días agitados les siguen días agitados.', evidence: [{ label: 'ARCH-LM (H0: sin efectos ARCH), p-valor', value: '< 0,001', verdict: 'warn' }, { label: 'Correlación rendimiento → volatilidad futura', value: '0,041', verdict: 'info' }] },
      { decision: 'dist', choice: 't', label: 't de Student', why: 'Los movimientos grandes son más frecuentes de lo que permite una normal.', evidence: [{ label: 'Exceso de curtosis', value: '3,40', verdict: 'warn' }, { label: 'Grados de libertad de la t ajustada', value: '5,6', verdict: 'warn' }] },
      { decision: 'jumps', choice: 'off', label: 'Sin saltos', why: 'Hay movimientos extremos, pero se recogen mejor con colas gruesas.', evidence: [{ label: 'Movimientos extremos detectados', value: '6', verdict: 'info' }] },
      { decision: 'drift', choice: 'zero', label: 'Sin tendencia', why: 'La tendencia es lo que peor se estima con un histórico.', evidence: [{ label: 'Estadístico t de la deriva histórica', value: '0,42', verdict: 'info' }] },
    ],
    warnings: [{ level: 'info', text: 'Hay 1 dato atípico en el histórico. Comprueba en la pantalla Datos que es real.' }],
  };
}

const driftZero = () => ({ mode: 'zero', annual: 0, level: null, curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' } });

function garchFit(spec, series, { omega = 4.1e-6, alpha = 0.071, beta = 0.912, gamma = null, nu = 6.2 } = {}) {
  const n = series.y.length;
  const params = { c: 0.00021, phi: 1, sigma: null, omega, alpha, beta, gamma, lambda: null, nu, jump: null, seasonal: null, sigma2Init: 0.00035, fixed: [] };
  const pers = alpha + beta + (gamma ? gamma / 2 : 0);
  const longRun = Math.sqrt(omega / (1 - pers));
  return {
    spec: { ...spec, params },
    params,
    stderr: { c: 0.00048, phi: null, sigma: null, omega: 1.9e-6, alpha: 0.018, beta: 0.022, gamma: gamma ? 0.021 : null, lambda: null, nu: 1.1, jump: null },
    nObs: n - 1, nParams: gamma ? 6 : 5, logLik: 3412.77, logLikY: -1873.4, aic: 3756.8, bic: 3782.6, aicX: -6815.5, bicX: -6789.7,
    converged: true, message: 'Estimación correcta.', warnings: [], onBound: [], estimator: 'mv', freq: 'B', nSeries: n,
    state: { lastT: series.t[n - 1], lastY: series.y[n - 1], lastX: Math.log(series.y[n - 1]), lastU: Math.log(series.y[n - 1]), sigma2Next: 0.00052 },
    innov: { dist: 't', nu, sample: null },
    derived: { ppy: 252, halfLife: null, longRunLevel: null, longRunMeanX: null, stationarySd: null, longRunVol: longRun, persistence: pers, volHalfLife: Math.log(0.5) / Math.log(pers), annualVol: longRun * Math.sqrt(252), annualVolNow: Math.sqrt(0.00052 * 252), annualDrift: 0.00021 * 252, jumpsPerYear: null, jumpMean: null, jumpStd: null },
    residualDiagnostics: {
      jb: { name: 'Jarque–Bera', stat: 210.4, pValue: 1e-10, reject: true, df: 2, lags: null },
      lbZ: { name: 'Ljung–Box (residuos)', stat: 8.1, pValue: 0.619, reject: false, df: 10, lags: 10 },
      lbZ2: { name: 'Ljung–Box (residuos al cuadrado)', stat: 6.3, pValue: 0.613, reject: false, df: 8, lags: 10 },
      archLM: { name: 'ARCH-LM', stat: 3.9, pValue: 0.564, reject: false, df: 5, lags: 5 },
    },
  };
}

function fanSummary(recipe, levels, vols) {
  const { nSteps, nPaths, times, freq, seed } = recipe.settings;
  const p = [1, 5, 10, 25, 50, 75, 90, 95, 99];
  const zq = [-2.326, -1.645, -1.282, -0.674, 0, 0.674, 1.282, 1.645, 2.326];
  const variables = {};
  recipe.variables.forEach((v, j) => {
    const lvl = levels[j];
    const sig = vols[j];
    const values = zq.map((z) => Float32Array.from({ length: nSteps }, (_, k) => (sig > 0 ? lvl * Math.exp(z * sig * Math.sqrt(k + 1)) : lvl)));
    variables[v.id] = {
      bands: { p, values },
      mean: Float32Array.from({ length: nSteps }, (_, k) => lvl * Math.exp(0.5 * sig * sig * (k + 1))),
      center: Float32Array.from({ length: nSteps }, () => lvl),
      samplePaths: [],
      last: new Float64Array(nPaths).fill(lvl),
      stored: null,
    };
  });
  return { meta: { nPaths, nSteps, times, freq, seed, elapsedMs: 812 }, variables };
}

// ─────────────────────────────── 1 · futuros ───────────────────────────────

export function futuresProject() {
  const n = 780;
  const t = businessDays(Date.UTC(2023, 11, 28), n);
  const defs = [
    { id: 'v_pwr', name: 'Electricidad Cal-27 <script>alert("x")</script> & Cía', symbol: 'PWR', unit: '€/MWh', level: 64, sigma: 0.020, seed: 11 },
    { id: 'v_gas', name: 'Gas TTF Cal-27', symbol: 'GAS', unit: '€/MWh', level: 31, sigma: 0.029, seed: 22 },
    { id: 'v_co2', name: 'CO2 EUA Dic-27', symbol: 'CO2', unit: '€/t', level: 72, sigma: 0.019, seed: 33 },
  ];
  const series = {};
  const diagnostics = {};
  const fits = {};
  const variables = [];
  for (const d of defs) {
    const y = logWalk(d.seed, t, d.level, d.sigma);
    const ser = { id: `s_${d.id}`, t, y, freq: 'B', source: { fileName: 'futuros & <b>precios</b>.csv', sheet: null, column: `${d.symbol} (EUR)`, importedAt: Date.UTC(2026, 11, 20, 9) } };
    series[d.id] = ser;
    diagnostics[d.id] = futuresDiagnostics(ser);
    const isPwr = d.id === 'v_pwr';
    const spec = { family: 'dynamic', transform: 'log', seasonality: null, mean: 'rw', vol: isPwr ? 'gjr' : 'garch', dist: 't', jumps: false, drift: driftZero(), params: null, paramsSource: 'fit', start: null };
    const fit = garchFit(spec, ser, isPwr ? { gamma: -0.034 } : {});
    fits[d.id] = fit;
    variables.push({
      id: d.id, name: d.name, symbol: d.symbol, description: isPwr ? 'Futuro anual base, mercado <OMIP> & EEX' : '', unit: d.unit,
      kind: 'historical', nature: { category: 'future', canBeNegative: false }, freq: 'B', seriesId: ser.id,
      model: { ...spec, params: fit.params }, fit,
      advice: futuresAdvice('garch'),
      notes: isPwr ? { vol: 'Las subidas agitan más el mercado <b>ibérico</b> & el regulador lo confirma; ver nota *interna* de 5 $ por MWh y 3 $ de prima.' } : {},
    });
  }
  const ids = defs.map((d) => d.id);
  const matrix = [[1, 0.61, 0.44], [0.61, 1, 0.31], [0.44, 0.31, 1]];
  const chol = [[1, 0, 0], [0.61, 0.7924, 0], [0.44, 0.0525, 0.8964]];
  const at = Date.UTC(2026, 11, 20, 10, 5);
  const project = {
    schema: 2, id: 'p_fut', name: 'Cartera 2027 <script>alert(1)</script> & coberturas', description: 'Futuros de electricidad, gas y CO2 para el presupuesto "base" de 2027.',
    createdAt: Date.UTC(2026, 11, 20, 9), updatedAt: Date.UTC(2026, 11, 22, 18),
    settings: { freq: 'B', nSteps: 90, nPaths: 1000, seed: 20260101, start: { mode: 'afterHistory', date: null } },
    variables,
    dependence: {
      mode: 't', method: 'pearson', order: ids, matrix, manual: false, nu: 6, blockLength: 1,
      estimated: {
        matrix, nObs: 779, method: 'pearson', at, ids,
        tCopula: { nu: 6.3, logLik: 412.2, logLikGaussian: 398.7, prefersT: true },
        tail: [
          { a: 'v_pwr', b: 'v_gas', lower: 0.41, upper: 0.44, gaussianExpected: 0.27 },
          { a: 'v_pwr', b: 'v_co2', lower: 0.23, upper: 0.21, gaussianExpected: 0.19 },
          { a: 'v_gas', b: 'v_co2', lower: 0.15, upper: 0.18, gaussianExpected: 0.14 },
        ],
      },
    },
    decisions: [
      ...defs.map((d, i) => ({ ts: Date.UTC(2026, 11, 20, 9, i), scope: 'datos', key: 'carga', title: `Se carga el histórico de «${d.name}»`, detail: '780 datos, frecuencia diaria (días laborables), del archivo futuros & <b>precios</b>.csv.', source: 'usuario' })),
      ...defs.map((d, i) => ({ ts: Date.UTC(2026, 11, 20, 9, 30 + i), scope: `variable:${d.id}`, key: 'modelo', choice: 'garch', title: `«${d.name}» · Se adopta la propuesta del consejero: GARCH(1,1) con colas t de Student`, detail: 'Transformación: Logaritmo. Media: Paseo aleatorio.', source: 'consejero' })),
      { ts: Date.UTC(2026, 11, 20, 9, 48), scope: 'variable:v_pwr', key: 'vol', choice: 'gjr', title: '«Electricidad» · Volatilidad: GJR-GARCH', detail: 'En energía las subidas agitan más que las bajadas.', source: 'usuario' },
      { ts: at, scope: 'dependencia', key: 'estimacion', choice: 'pearson', title: 'Se estima la correlación de los shocks (pearson)', detail: '779 observaciones comunes entre 3 variables.', source: 'usuario' },
      { ts: at + 60_000, scope: 'dependencia', key: 'copula', choice: 't', title: 'Mecanismo de dependencia: Cópula t', detail: 'Los movimientos extremos coinciden más a menudo de lo que permite una cópula gaussiana.', source: 'consejero' },
      { ts: at + 120_000, scope: 'trayectorias', key: 'semilla', title: 'Se fija la semilla sugerida por el asistente', detail: '', source: 'claude' },
    ],
  };
  const origin = t[n - 1];
  const times = Array.from(businessDays(origin + DAY, 90));
  const recipe = {
    format: 'riesgo-lab/receta', version: 1,
    meta: { project: project.name, createdAt: Date.UTC(2026, 11, 22, 18), app: 'Laboratorio de trayectorias', notes: ['Los históricos terminan todos en la misma fecha <ok> & sin huecos finales.'] },
    settings: { freq: 'B', nSteps: 90, nPaths: 1000, seed: 20260101, origin, times },
    variables: variables.map((v) => ({
      id: v.id, symbol: v.symbol, name: v.name, unit: v.unit, kind: 'dynamic', spec: v.model, transform: 'log', phi: 1, d0: 0,
      vol: { type: v.model.vol, sigma: null, omega: v.fit.params.omega, alpha: v.fit.params.alpha, beta: v.fit.params.beta, gamma: v.fit.params.gamma, lambda: null, absZMean: null, sigma2Next: 0.00052 },
      innov: { dist: 't', nu: v.fit.params.nu, sample: null }, jumps: null,
      center: times.map(() => v.fit.state.lastX),
    })),
    dependence: { mode: 't', ids, matrix, chol, nu: 6, hist: null },
  };
  const summary = fanSummary(recipe, variables.map((v) => v.fit.state.lastY), [0.02, 0.029, 0.019]);
  const checks = [];
  for (const v of variables) {
    const nm = v.name;
    checks.push({ id: `vol:${v.id}`, group: 'volatilidad', variableId: v.id, label: `${nm}: volatilidad por paso`, target: 0.0203, simulated: 0.0251, format: 'num', ok: null, detail: 'La volatilidad simulada es un 24 % mayor que la histórica. Es esperable con volatilidad cambiante: la simulación arranca de la volatilidad de hoy.' });
    checks.push({ id: `kurt:${v.id}`, group: 'colas', variableId: v.id, label: `${nm}: exceso de curtosis`, target: 3.4, simulated: 3.9, format: 'num', ok: true, detail: 'El peso de las colas simuladas es comparable al histórico.' });
    checks.push({ id: `skew:${v.id}`, group: 'colas', variableId: v.id, label: `${nm}: asimetría`, target: -0.21, simulated: 0.02, format: 'num', ok: true, detail: 'La asimetría simulada es comparable a la histórica.' });
    checks.push({ id: `acf:${v.id}`, group: 'dinámica', variableId: v.id, label: `${nm}: autocorrelación de orden 1`, target: 0.03, simulated: 0.0, format: 'num', ok: true, detail: 'La dependencia entre una variación y la siguiente es la misma que en el histórico.' });
    checks.push({ id: `clus:${v.id}`, group: 'volatilidad', variableId: v.id, label: `${nm}: rachas de volatilidad`, target: 0.21, simulated: 0.19, format: 'num', ok: true, detail: 'El agrupamiento de la volatilidad simulada es comparable al histórico.' });
  }
  checks.push({ id: 'corr:v_pwr:v_gas', group: 'correlación', pair: ['v_pwr', 'v_gas'], label: 'PWR – GAS: correlación de las variaciones', target: 0.6, simulated: 0.59, format: 'num', ok: true, detail: 'La correlación entre las variaciones simuladas reproduce la histórica.' });
  checks.push({ id: 'corr:v_pwr:v_co2', group: 'correlación', pair: ['v_pwr', 'v_co2'], label: 'PWR – CO2: correlación de las variaciones', target: 0.43, simulated: 0.44, format: 'num', ok: true, detail: 'La correlación entre las variaciones simuladas reproduce la histórica.' });
  checks.push({ id: 'corr:v_gas:v_co2', group: 'correlación', pair: ['v_gas', 'v_co2'], label: 'GAS – CO2: correlación de las variaciones', target: 0.12, simulated: 0.31, format: 'num', ok: false, detail: 'La correlación simulada (0,31) se aparta de la histórica (0,12). Puede deberse a una matriz editada a mano o a que la relación ha cambiado con el tiempo.' });

  const dependence = {
    estimate: {
      ids, matrix, nObs: 779, method: 'pearson', repaired: false,
      pairs: [
        { i: 0, j: 1, idI: 'v_pwr', idJ: 'v_gas', rho: 0.61, raw: 0.61, n: 779, ciLow: 0.56, ciHigh: 0.66, pValue: 1e-20 },
        { i: 0, j: 2, idI: 'v_pwr', idJ: 'v_co2', rho: 0.44, raw: 0.44, n: 779, ciLow: 0.38, ciHigh: 0.5, pValue: 1e-15 },
        { i: 1, j: 2, idI: 'v_gas', idJ: 'v_co2', rho: 0.31, raw: 0.31, n: 779, ciLow: 0.24, ciHigh: 0.37, pValue: 1e-9 },
      ],
    },
    tail: [
      { i: 0, j: 1, idI: 'v_pwr', idJ: 'v_gas', lower: 0.41, upper: 0.44, gaussianExpected: 0.27, reliable: true },
      { i: 0, j: 2, idI: 'v_pwr', idJ: 'v_co2', lower: 0.23, upper: 0.21, gaussianExpected: 0.19, reliable: true },
      { i: 1, j: 2, idI: 'v_gas', idJ: 'v_co2', lower: 0.15, upper: 0.18, gaussianExpected: 0.14, reliable: true },
    ],
    tCopula: { nu: 6.3, logLik: 412.2, logLikGaussian: 398.7, prefersT: true, nuLow: 4.4, nuHigh: 10.2, pValue: 1e-7 },
    stability: [
      { i: 0, j: 1, firstHalf: 0.58, secondHalf: 0.64, zDiff: -1.3, pValue: 0.19, unstable: false },
      { i: 0, j: 2, firstHalf: 0.45, secondHalf: 0.43, zDiff: 0.3, pValue: 0.76, unstable: false },
      { i: 1, j: 2, firstHalf: 0.12, secondHalf: 0.47, zDiff: -5.6, pValue: 1e-8, unstable: true },
    ],
    nAligned: 779, alignedIds: ids,
  };
  const backtests = {
    v_pwr: {
      horizon: 10, nPaths: 500, refitEvery: 5, nOrigins: 40, effectiveOrigins: 38.8, spacing: 9.7, overlapping: true, origins: [],
      coverage: [
        { nominal: 0.5, empirical: 0.475, n: 40, misses: 21, kupiec: { stat: 0.1, pValue: 0.752, reject: false } },
        { nominal: 0.9, empirical: 0.875, n: 40, misses: 5, kupiec: { stat: 0.26, pValue: 0.61, reject: false } },
        { nominal: 0.95, empirical: 0.925, n: 40, misses: 3, kupiec: { stat: 0.46, pValue: 0.497, reject: false } },
      ],
      independence: { stat: 0.7, pValue: 0.403, reject: false },
      pit: new Float64Array(40).fill(0.5), pitTest: { stat: 0.11, pValue: 0.69, reject: false },
      bias: { meanError: -0.42, relative: -0.006 },
      verdict: { level: 'good', text: 'Los intervalos simulados aciertan con la frecuencia esperada (el intervalo del 90 % contiene el dato real el 88 % de las veces). El modelo habría descrito bien la incertidumbre a 10 pasos en el pasado.' },
      notes: ['Los orígenes están más juntos que el horizonte: las ventanas se solapan y los aciertos o fallos consecutivos no son independientes. Los contrastes son orientativos.'],
    },
  };
  return { project, series, fits, diagnostics, backtests, recipe, summary, checks, dependence, executiveSummary: null, generatedAt: Date.UTC(2026, 11, 22, 18, 30) };
}

// ─────────────────────────────── 2 · spot con estacionalidad y saltos ───────────────────────────────

export function spotProject() {
  const n = 24 * 400;
  const t = Float64Array.from({ length: n }, (_, i) => Date.UTC(2025, 9, 1) + i * HOUR);
  const rnd = lcg(77);
  const hod = Array.from({ length: 24 }, (_, h) => 14 * Math.sin(((h - 8) / 24) * 2 * Math.PI) + (h >= 19 && h <= 21 ? 9 : 0));
  const hodMean = hod.reduce((a, b) => a + b, 0) / 24;
  const hodC = hod.map((v) => v - hodMean);
  const dow = [2.1, 2.4, 2.2, 1.9, 1.2, -3.8, -6.0];
  const y = new Float64Array(n);
  let u = 0;
  for (let i = 0; i < n; i++) {
    const d = new Date(t[i]);
    u = 0.93 * u + 4 * gauss(rnd) + (rnd() < 0.004 ? 60 * rnd() : 0);
    y[i] = 62 + hodC[d.getUTCHours()] + dow[(d.getUTCDay() + 6) % 7] + u;
  }
  y[100] = 0;
  y[101] = -3.5;
  const ser = { id: 's_spot', t, y, freq: 'H', source: { fileName: 'spot_es_horario.csv', sheet: 'Hoja 1', column: 'Precio', importedAt: 1 }, resampled: { from: 'QH', to: 'H', agg: 'mean' } };
  const r = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) r[i - 1] = y[i] - y[i - 1];
  const lvl = {
    describe: describe(y),
    adf: test('adf', 'ADF', -9.8, 1e-12, { usedLag: 24 }),
    kpss: test('kpss', 'KPSS', 0.21, 0.1, { pValueBound: 'lower' }),
    ar1: { phi: 0.94, halfLifeSteps: 11.2 }, acf: [], pacf: [],
    vr: test('vr', 'Razón de varianzas', -6.1, 1e-9, { vr: 0.42, q: 2 }),
  };
  const diag = {
    n, freq: 'H', start: t[0], end: t[n - 1], ppy: 8760, scale: 'level', seasonallyAdjusted: { components: ['hod', 'dow'], scale: 'level' },
    notes: ['La serie tiene valores cero o negativos: no admite logaritmos.'],
    quality: { missing: 3, duplicates: 2, gaps: 1, missingSteps: 4, zeros: 1, negatives: 1, nonPositive: 2, constantRuns: 1, outliers: [], outlierCount: 0 },
    level: lvl, levelLog: null, canLog: false,
    returns: {
      kind: 'diff', t: t.subarray(1), r, describe: describe(r), annualVol: 420.5,
      jb: test('jb', 'JB', 9000, 0), ljungBox: test('ljungBox', 'LB', 4100, 0, { lags: 10 }),
      squared: { ljungBox: test('ljungBox', 'LB', 55, 1e-6, { lags: 10 }), acf: [] },
      archLM: test('archLM', 'ARCH-LM', NaN, NaN, { error: 'No se ha podido calcular' }),
      archOn: 'innovations',
      leverage: { corr: 0.2, pValue: 0.001, significant: true, direction: 'positive' },
      tFit: { nu: 2.4 },
      jumps: { threshold: 20, count: 41, expected: 4.4, perYear: 37.4, meanSize: 31, stdSize: 14, sigmas: 3.5, varShare: 0.31, pValue: 1e-8 },
    },
    seasonality: {
      basis: 'level',
      hod: { strength: 0.38, pValue: 1e-30, profile: hodC, significant: true },
      dow: { strength: 0.07, pValue: 1e-9, profile: dow, significant: true },
      moy: { strength: 0.01, pValue: 0.3, profile: [], significant: false },
      any: true,
    },
    rollingVol: { window: 720, t: [], values: [] },
    flags: { stationary: 'yes', meanReverting: true, archEffects: true, fatTails: true, jumps: true, asymmetry: true, seasonal: true, shortSample: false, hasNonPositive: true, scale: 'level', stationaryLevel: 'yes', stationaryLog: null, seasonallyAdjusted: true },
  };
  const params = {
    c: 0.012, phi: 0.931, sigma: 3.92, omega: null, alpha: null, beta: null, gamma: null, lambda: null, nu: null,
    jump: { lambda: 0.0041, mu: 29.5, sigma: 13.2 },
    seasonal: { components: ['hod', 'dow'], trend: false, interactHodDow: false, slots: 24, level: 62.3, trendPerYear: 0, t0: t[0], hod: hodC, dow, moy: null, dowObserved: [true, true, true, true, true, true, true], nCoef: 30, r2: 0.44 },
    sigma2Init: 16.1, fixed: [],
  };
  const spec = {
    family: 'dynamic', transform: 'none', seasonality: { components: ['hod', 'dow'], trend: false, interactHodDow: false }, mean: 'ar1', vol: 'const', dist: 'normal', jumps: true,
    drift: { mode: 'hist', annual: 0, level: null, curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' } },
    params, paramsSource: 'fit', start: null,
  };
  const fit = {
    spec, params,
    stderr: { c: 0.04, phi: 0.004, sigma: 0.03, omega: null, alpha: null, beta: null, gamma: null, lambda: null, nu: null, jump: { lambda: 0.0007, mu: 2.2, sigma: null } },
    nObs: n - 1, nParams: 36, logLik: -27110.4, logLikY: -27110.4, aic: 54292.8, bic: 54550.9,
    converged: false, message: 'σ_J ha quedado en su cota inferior: los saltos apenas se distinguen de la variación ordinaria.', warnings: ['El histórico contiene muy pocos saltos (≈ 39,4 esperados).'], onBound: ['jump.sigma'], estimator: 'mv',
    state: { lastT: t[n - 1], lastY: y[n - 1], lastX: y[n - 1], lastU: 1.3, sigma2Next: 15.4 },
    innov: { dist: 'normal', nu: null, sample: null },
    derived: null,
    residualDiagnostics: {
      jb: { name: 'JB', stat: 30.2, pValue: 1e-7, reject: true, df: 2, lags: null },
      lbZ: { name: 'LB', stat: 41.3, pValue: 1e-5, reject: true, df: 9, lags: 10 },
      lbZ2: { name: 'LB2', stat: 12.2, pValue: 0.27, reject: false, df: 10, lags: 10 },
      archLM: { name: 'ARCH-LM', stat: NaN, pValue: NaN, reject: false, df: 5, lags: 5 },
    },
  };
  const variable = {
    id: 'v_spot', name: 'Spot España', symbol: 'SPOT', description: 'Precio horario del mercado diario', unit: '€/MWh', kind: 'historical',
    nature: { category: 'spot', canBeNegative: true }, freq: 'H', seriesId: 's_spot', model: spec, fit,
    advice: {
      at: Date.UTC(2026, 11, 21, 10), presetId: 'mrjd', name: 'Reversión a la media con saltos con estacionalidad',
      steps: [
        { decision: 'transform', choice: 'none', label: 'Sin transformar (niveles)', why: 'La serie tiene valores cero o negativos.', evidence: [{ label: 'Valores ≤ 0 en el histórico', value: '2', verdict: 'warn' }] },
        { decision: 'mean', choice: 'ar1', label: 'Reversión a la media', why: 'Los dos contrastes coinciden.', evidence: [] },
        { decision: 'seasonality', choice: 'on', label: 'Con estacionalidad (horaria, semanal)', why: 'La serie tiene un patrón de calendario que se repite.', evidence: [{ label: 'Perfil horario: explica', value: '38,0 % (p < 0,001)', verdict: 'good' }] },
        { decision: 'vol', choice: 'const', label: 'Constante', why: 'Los movimientos extremos se van a modelizar como saltos.', evidence: [] },
        { decision: 'dist', choice: 'normal', label: 'Normal', why: 'Las colas gruesas las aportan los saltos.', evidence: [] },
        { decision: 'jumps', choice: 'on', label: 'Con saltos', why: 'Hay muchos más movimientos extremos de los que explica una normal.', evidence: [{ label: 'Movimientos extremos detectados', value: '41', verdict: 'warn' }] },
        { decision: 'drift', choice: 'hist', label: 'Nivel de largo plazo histórico', why: 'Las trayectorias vuelven al nivel de largo plazo estimado.', evidence: [] },
      ],
      warnings: [],
    },
    notes: { general: 'Revisar tras la entrada del mercado cuartohorario.' },
  };
  const project = {
    schema: 2, id: 'p_spot', name: 'Spot horario', description: '', createdAt: 1, updatedAt: Date.UTC(2026, 11, 21, 12),
    settings: { freq: 'H', nSteps: 24 * 200, nPaths: 5000, seed: 7, start: { mode: 'afterHistory', date: null } },
    variables: [variable],
    dependence: { mode: 'gaussian', method: 'pearson', order: ['v_spot'], matrix: [[1]], manual: false, nu: 8, blockLength: 1, estimated: null },
    decisions: [{ ts: Date.UTC(2026, 11, 21, 11), scope: 'variable:v_spot', key: 'modelo', choice: 'mrjd', title: '«Spot España» · Se elige el modelo Reversión a la media con saltos', detail: 'Elegido tras comparar candidatos (BIC 54.550,9, el mejor).', source: 'usuario' }],
  };
  return { project, series: { v_spot: ser }, fits: { v_spot: fit }, diagnostics: { v_spot: diag }, backtests: {}, recipe: null, summary: null, checks: null, dependence: null, executiveSummary: null, generatedAt: Date.UTC(2026, 11, 22, 8) };
}

// ─────────────────────────────── 3 · variables sin histórico ───────────────────────────────

export function parametricProject() {
  const start = Date.UTC(2027, 0, 1);
  const times = Array.from({ length: 12 }, (_, k) => Date.UTC(2027, k + 1, 1));
  const ouParams = { c: 0.36, phi: 0.9, sigma: 0.08, omega: null, alpha: null, beta: null, gamma: null, lambda: null, nu: null, jump: null, seasonal: null, fixed: [] };
  const ouSpec = {
    family: 'dynamic', transform: 'log', seasonality: null, mean: 'ar1', vol: 'const', dist: 'normal', jumps: false,
    drift: { mode: 'curve', annual: 0, level: 40, curve: { points: [{ t: Date.UTC(2027, 0, 1), v: 38 }, { t: Date.UTC(2027, 6, 1), v: 42 }, { t: Date.UTC(2027, 11, 1), v: 45 }], interp: 'linear', applySeasonalShape: false, anchor: 'mean' } },
    params: ouParams, paramsSource: 'manual', start: { value: 37.5 },
  };
  const variables = [
    { id: 'v_dem', name: 'Desviación de demanda', symbol: 'DEM', description: '', unit: 'GWh', kind: 'parametric', nature: { category: 'volume', canBeNegative: true }, freq: 'M', seriesId: null,
      model: { family: 'iid', iid: { dist: 'normal', params: { mu: 0, sigma: 12.5 }, draw: 'perStep' } }, fit: null, advice: null, notes: {} },
    { id: 'v_cost', name: 'Coste variable de la planta ($ por tonelada)', symbol: 'COST', description: 'Coste en $/t fijado por *contrato*', unit: '$/t', kind: 'parametric', nature: { category: 'other', canBeNegative: false }, freq: 'M', seriesId: null,
      model: { family: 'iid', iid: { dist: 'triangular', params: { min: 80, mode: 95, max: 130 }, draw: 'perPath' } }, fit: null, advice: null, notes: {} },
    { id: 'v_fee', name: 'Peaje regulado', symbol: 'FEE', description: '', unit: '€/MWh', kind: 'deterministic', nature: { category: 'other', canBeNegative: false }, freq: 'M', seriesId: null,
      model: { family: 'det', det: { points: [{ t: Date.UTC(2027, 0, 1), v: 4.2 }, { t: Date.UTC(2027, 6, 1), v: 4.6 }], value: 4.2, interp: 'step' } }, fit: null, advice: null, notes: {} },
    { id: 'v_k', name: 'Constante de prueba', symbol: 'K', description: '', unit: '', kind: 'deterministic', nature: { category: 'other', canBeNegative: null }, freq: 'M', seriesId: null,
      model: { family: 'det', det: { points: null, value: 1.5, interp: 'linear' } }, fit: null, advice: null, notes: {} },
    { id: 'v_gasm', name: 'Gas mensual (hipótesis)', symbol: 'GASM', description: '', unit: '€/MWh', kind: 'parametric', nature: { category: 'spot', canBeNegative: false }, freq: 'M', seriesId: null,
      model: ouSpec,
      fit: { spec: ouSpec, params: ouParams, stderr: { c: null, phi: null, sigma: null, jump: null }, nObs: 0, nParams: 0, logLik: null, aic: null, bic: null, converged: true, message: 'Parámetros indicados a mano (sin histórico).', warnings: [], onBound: [], estimator: 'manual', state: { lastT: null, lastY: 37.5, lastX: Math.log(37.5), lastU: Math.log(37.5), sigma2Next: 0.0064 }, innov: { dist: 'normal', nu: null, sample: null }, derived: null, residualDiagnostics: null },
      advice: null, notes: { drift: 'Curva forward del broker a 20/12/2026.' } },
  ];
  const order = ['v_dem', 'v_gasm'];
  const project = {
    schema: 2, id: 'p_par', name: 'Hipótesis 2027', description: 'Variables definidas por juicio experto.', createdAt: 1, updatedAt: 2,
    settings: { freq: 'M', nSteps: 12, nPaths: 2000, seed: 99, start: { mode: 'date', date: start } },
    variables,
    dependence: { mode: 'gaussian', method: 'spearman', order, matrix: [[1, -0.3], [-0.3, 1]], manual: true, nu: 8, blockLength: 1, estimated: null },
    decisions: [
      { ts: Date.UTC(2026, 11, 22, 21), scope: 'datos', key: 'carga', title: 'Se define «Desviación de demanda» por parámetros, sin histórico', detail: '', source: 'usuario' },
      { ts: Date.UTC(2026, 11, 22, 21, 20), scope: 'variable:v_gasm', key: 'drift', choice: 'curve', title: '«Gas mensual (hipótesis)» · Senda central: curve', detail: 'Curva del broker', source: 'usuario' },
      { ts: Date.UTC(2026, 11, 22, 21, 40), scope: 'dependencia', key: 'reparacion', title: 'Se repara la matriz de correlaciones', detail: 'La matriz introducida no era semidefinida positiva.', source: 'usuario' },
      { ts: Date.UTC(2026, 11, 22, 21, 30), scope: 'variable:v_borrada', key: 'modelo', title: 'Variable ya eliminada', detail: '', source: 'usuario' },
    ],
  };
  const recipe = {
    format: 'riesgo-lab/receta', version: 1,
    meta: { project: project.name, createdAt: 3, app: 'Laboratorio de trayectorias', notes: [], convexity: [{ id: 'v_gasm', symbol: 'GASM', pilotPaths: 4000, pilotSeed: 123, first: 0.0032, last: 0.0166, max: 0.0166 }] },
    settings: { freq: 'M', nSteps: 12, nPaths: 2000, seed: 99, origin: start, times },
    variables: [
      { id: 'v_dem', symbol: 'DEM', name: variables[0].name, unit: 'GWh', kind: 'iid', spec: variables[0].model, iid: { dist: 'normal', params: { mu: 0, sigma: 12.5 }, draw: 'perStep' } },
      { id: 'v_cost', symbol: 'COST', name: variables[1].name, unit: '$/t', kind: 'iid', spec: variables[1].model, iid: { dist: 'triangular', params: { min: 80, mode: 95, max: 130 }, draw: 'perPath' } },
      { id: 'v_fee', symbol: 'FEE', name: variables[2].name, unit: '€/MWh', kind: 'det', spec: variables[2].model, values: [4.2, 4.2, 4.2, 4.2, 4.2, 4.6, 4.6, 4.6, 4.6, 4.6, 4.6, 4.6] },
      { id: 'v_k', symbol: 'K', name: variables[3].name, unit: '', kind: 'det', spec: variables[3].model, values: new Array(12).fill(1.5) },
      { id: 'v_gasm', symbol: 'GASM', name: variables[4].name, unit: '€/MWh', kind: 'dynamic', spec: ouSpec, transform: 'log', phi: 0.9, d0: -0.01, vol: { type: 'const', sigma: 0.08, sigma2Next: 0.0064 }, innov: { dist: 'normal', nu: null, sample: null }, jumps: null, center: times.map((_, k) => Math.log(38 + k * 0.6)) },
    ],
    dependence: { mode: 'gaussian', ids: order, matrix: [[1, -0.3], [-0.3, 1]], chol: [[1, 0], [-0.3, 0.9539]], nu: null, hist: null },
  };
  const summary = fanSummary(recipe, [0.01, 100, 4.4, 1.5, 40], [0.5, 0.05, 0, 0, 0.08]);
  return { project, series: {}, fits: { v_gasm: variables[4].fit }, diagnostics: {}, backtests: {}, recipe, summary, checks: [], dependence: null, executiveSummary: null, generatedAt: Date.UTC(2026, 11, 22, 23, 50) };
}

// ─────────────────────────────── 4 · proyecto vacío ───────────────────────────────

export function bareProject() {
  return {
    project: {
      schema: 2, id: 'p_new', name: 'Proyecto nuevo', description: '', createdAt: 1, updatedAt: 1,
      settings: { freq: null, nSteps: 90, nPaths: 1000, seed: 20260101, start: { mode: 'afterHistory', date: null } },
      variables: [],
      dependence: { mode: 'gaussian', method: 'pearson', order: [], matrix: [], manual: false, nu: 8, blockLength: 1, estimated: null },
      decisions: [],
    },
    series: {}, fits: {}, diagnostics: {}, backtests: {}, recipe: null, summary: null, checks: null, dependence: null, executiveSummary: null, generatedAt: Date.UTC(2026, 11, 22, 12),
  };
}
