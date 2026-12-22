# Laboratorio de riesgo cuantitativo — arquitectura y contratos

Aplicación web (artefacto de Claude, instalable después como app de escritorio) para
modelizar y simular variables de mercado (electricidad, gas, materias primas, futuros)
y medir el riesgo de funciones objetivo que dependen de ellas. Interfaz en castellano,
muy didáctica: cada paso explica qué se hace, por qué y cómo leer el resultado.

Este documento es el contrato entre módulos. Si algo aquí choca con lo que necesitas
para hacer bien tu parte, respeta las firmas públicas y deja la discrepancia anotada
en tu informe final; no cambies archivos de otro dueño.

## 1. Pila y reglas

- **Sin paso de compilación.** ES modules nativos (`type: module`), sin bundler ni
  minificado. El mismo archivo corre en el navegador y en Node 22 (tests).
- **Motor puro** en `app/src/engine/`: sin DOM, sin `window`, sin estado global, sin
  `Date.now()`/`Math.random()` (todo determinista a partir de una semilla). Solo importa
  otros módulos del motor con rutas relativas.
- **Interfaz** en `app/src/ui/` con Preact + htm vendorizado:
  `import { html, render, useState, useEffect, useMemo, useRef, useCallback } from '../../vendor/htm-preact.js'`.
- **Bibliotecas vendorizadas** en `app/vendor/` (no se cargan de CDN; la app debe
  funcionar servida en local por `node tools/serve.mjs` sin red): `htm-preact.js`,
  `echarts.min.js` (UMD, global `echarts`), `katex/`, `exceljs.min.js` (UMD, global
  `ExcelJS`, cargar de forma perezosa), `fflate.js` (ESM).
- **Prohibido** `eval`/`new Function`, `alert/confirm/prompt`, `window.print`,
  `<a download>` como única vía de descarga (usar `platform.saveFile`), `fetch` a otros
  hosts, `localStorage` para datos que deban durar. Todo valor que venga de ficheros del
  usuario o de Claude se pinta como texto (nunca `innerHTML` sin escapar).
- **Idioma:** todo texto visible en castellano de España. Identificadores de código en
  inglés. Números con formato `es-ES` (`fmt.js`).
- **Series numéricas:** `Float64Array`. Tiempos: `Float64Array` de epoch ms **en hora de
  pared codificada como UTC** (se parsea "2024-03-31 02:00" como si fuera UTC y se usan
  siempre `getUTC*`); así no hay saltos por cambio de hora.
- **Tests:** `node --test tests/` desde `riesgo-lab/`. Cada módulo del motor tiene su
  `tests/engine/<modulo>.test.js`. Los valores de referencia se generan con Python
  (`/opt/riesgo-venv/bin/python`, con numpy, scipy, pandas, statsmodels, arch, openpyxl)
  mediante un script `tests/reference/gen_<modulo>.py` que escribe
  `tests/reference/<modulo>.json`; el JSON se versiona. Un test que compara contra
  referencia indica la tolerancia usada y por qué.

## 2. Estructura y dueños

```
riesgo-lab/
  ARCHITECTURE.md  package.json  tools/serve.mjs
  app/                          ← raíz del artefacto publicado
    index.html
    css/tokens.css  css/app.css  css/<pantalla>.css
    vendor/
    data/                       ← datos de ejemplo (.csv / .json)
    src/
      engine/
        core/time.js            frecuencias y calendario
        core/rng.js special.js dist.js linalg.js optim.js stats.js
        tests.js                contrastes estadísticos
        diagnostics.js          diagnóstico de una serie
        models/dynamic.js       familia media×volatilidad×innovaciones (MLE, filtro, simulación)
        models/jumps.js         saltos (mezcla)
        models/seasonal.js      estacionalidad determinista
        models/parametric.js    variables iid/deterministas y ajuste de distribuciones
        model.js                composición: fitModel / centralPath / simulador de desviaciones
        dependence.js           correlaciones, cópulas, remuestreo conjunto
        scenario.js             orquestador de la simulación Monte Carlo
        formula.js              lenguaje de funciones objetivo
        risk.js                 métricas de riesgo, convergencia, sensibilidad
        backtest.js             validación fuera de muestra
        advisor.js              consejero por reglas
      io/                       importación CSV/Excel, limpieza, exportación
      worker/                   worker del motor + cliente
      ui/                       pantallas y componentes
      content/                  textos didácticos y glosario
  tests/
```

## 3. Frecuencias (`core/time.js`, ya escrito)

Códigos: `QH` (15 min), `H` (horaria), `D` (diaria, 7 días), `B` (diaria laborable
L–V), `W`, `M`, `Q`, `Y`. Ver las funciones exportadas en el archivo
(`periodsPerYear`, `detectFreq`, `nextTimes`, `timeFeatures`, `FREQS`…).

## 4. Modelo de datos (JSON serializable salvo las series)

```js
Project = {
  schema: 1, id, name, description, createdAt, updatedAt,
  settings: { freq: 'D', horizon: 90, nPaths: 5000, seed: 20240101, startTime: null },
  variables: Variable[],
  constants: [{ id, symbol, name, value, unit }],
  dependence: Dependence,
  functions: Fn[],
  decisions: [{ ts, scope, title, detail, source: 'usuario'|'consejero'|'claude' }]
}
Variable = {
  id, name, symbol,            // symbol: /^[A-Za-z_][A-Za-z0-9_]*$/, único en el proyecto
  description, unit,
  kind: 'historical' | 'parametric' | 'deterministic',
  nature: { category: 'spot'|'future'|'spread'|'rate'|'volume'|'index'|'other',
            canBeNegative: boolean|null },
  freq,                        // null en paramétricas "por trayectoria"
  seriesId,                    // si kind = 'historical'
  model: ModelSpec | null,
  fit: FitSummary | null       // resumen serializable de la última calibración
}
Series  = { id, t: Float64Array, y: Float64Array, freq, source: { fileName, column, importedAt } }
Fn = { id, name, symbol, description, unit, expr,
       aggregate: 'sum'|'mean'|'last'|'first'|'max'|'min',   // si expr devuelve serie
       better: 'higher'|'lower',                             // qué cola es la mala
       reference: 'mean'|'median'|number,                    // contra qué se mide la pérdida
       levels: [0.95, 0.99] }
Dependence = {
  mode: 'independent'|'gaussian'|'t'|'historical',
  method: 'pearson'|'spearman'|'kendall',
  order: [variableId…], matrix: number[][],   // correlación de los shocks, en ese orden
  manual: boolean, nu: 8, blockLength: 1,
  estimated: null | { matrix, nObs, method, at }
}
```

### ModelSpec

```js
ModelSpec = {
  family: 'dynamic' | 'iid' | 'det',

  // ── family 'dynamic' ─────────────────────────────────────────────
  transform: 'none' | 'log',
  seasonality: null | { components: ['hod'|'dow'|'moy'…], trend: false },
  mean: 'rw' | 'ar1',
  vol: 'const' | 'ewma' | 'garch' | 'gjr' | 'egarch',
  dist: 'normal' | 't' | 'empirical',
  jumps: boolean,                       // solo con vol 'const'
  drift: { mode: 'hist'|'zero'|'manual'|'curve',
           annual: number,              // manual, rw: deriva por año en el espacio transformado
           level: number,               // manual, ar1: nivel de largo plazo en unidades originales
           curve: { points: [{ t, v }], interp: 'step'|'linear',
                    applySeasonalShape: boolean, anchor: 'median'|'mean' } },
  params: Params | null,                // calibrados o manuales
  paramsSource: 'fit' | 'manual',
  start: { value: number } | null,      // nivel inicial si no hay histórico

  // ── family 'iid' ─────────────────────────────────────────────────
  iid: { dist: 'normal'|'lognormal'|'t'|'uniform'|'triangular'|'pert'|'gamma'|'beta'|
               'weibull'|'empirical'|'bernoulli'|'poisson',
         params: {…}, draw: 'perStep'|'perPath' },

  // ── family 'det' ─────────────────────────────────────────────────
  det: { points: [{ t, v }] | null, value: number, interp: 'step'|'linear' }
}
```

### La familia dinámica (matemática común)

Sea `y_t` la serie, `x_t = g(y_t)` con `g = ln` o identidad.

```
x_t = s(τ_t) + u_t                         s: estacionalidad determinista (0 si no hay)
u_t = c + φ·u_{t−1} + ε_t                  'rw': φ = 1 fijo;  'ar1': φ estimado, |φ| < 1
ε_t = σ_t·z_t + J_t                        z_t iid, E z = 0, Var z = 1
```

- `dist`: `normal`; `t` = t de Student estandarizada (varianza 1, ν > 2);
  `empirical` = residuos estandarizados del propio ajuste.
- `vol`:
  - `const`: σ_t = σ
  - `ewma`:  σ²_t = λ·σ²_{t−1} + (1−λ)·ε²_{t−1}
  - `garch`: σ²_t = ω + α·ε²_{t−1} + β·σ²_{t−1}
  - `gjr`:   σ²_t = ω + α·ε²_{t−1} + γ·ε²_{t−1}·1[ε_{t−1}<0] + β·σ²_{t−1}
  - `egarch`: ln σ²_t = ω + β·ln σ²_{t−1} + α·(|z_{t−1}| − E|z|) + γ·z_{t−1}
- `jumps` (solo `vol: 'const'`): J_t = Σ_{k≤N_t} ξ_k, N_t ~ Poisson(λ_J) por paso,
  ξ ~ N(μ_J, σ_J²).

```js
Params = { c, phi, sigma, omega, alpha, beta, gamma, lambda, nu,
           jump: { lambda, mu, sigma } | null,
           seasonal: {…} | null }       // todo por paso y en el espacio transformado
```

Nombres clásicos = combinaciones (los presenta `advisor.js` como "presets"):
GBM = log+rw+const+normal · paseo aleatorio aritmético = none+rw+const+normal ·
Ornstein-Uhlenbeck / Schwartz 1 factor = (log)+ar1+const · GARCH(1,1), GJR, EGARCH,
EWMA (RiskMetrics) · Merton = log+rw+const+saltos · reversión con saltos (spot
eléctrico) = estacionalidad+ar1+saltos · simulación histórica = rw+const+empirical ·
simulación histórica filtrada (FHS) = rw+garch+empirical.

### FittedModel (objeto en memoria, con arrays) y FitSummary (serializable)

```js
FittedModel = {
  spec,                       // el ModelSpec con params rellenos
  params, stderr,             // stderr: mismo esquema que params, null donde no se calcula
  nObs, nParams, logLik, aic, bic, converged: boolean, message,
  fitted: { t, u, eps, sigma, z },     // Float64Array alineados (longitud nObs−1 para eps/sigma/z; t = tiempos de esos residuos)
  seasonalFit: Float64Array | null,    // s(τ_t) sobre el histórico
  state: { lastT, lastX, lastU, lastSigma2, lastEps, lastZ },
  innov: { dist, nu, sample: Float64Array|null },   // sample: z ordenados (para 'empirical')
  derived: { halfLife, longRunLevel, longRunVol, persistence, annualVol, annualDrift,
             jumpsPerYear, … },        // lo que tenga sentido para ese modelo
  residualDiagnostics: { jb, lbZ, lbZ2, archLM }   // resultados de tests.js sobre z
}
FitSummary = FittedModel sin `fitted`, `seasonalFit` ni `innov.sample`
```

## 5. API del motor

Las firmas de `core/*` están en la cabecera de cada archivo (JSDoc). Resumen:

### core/rng.js
`createRng(seed) → { next(): [0,1), nextU32(), normal(), fork(label): rng }`
(seed: entero o string; `fork` da un flujo independiente y reproducible).

### core/special.js
`erf, erfc, normPdf, normCdf, normInv, lgamma, gammaP, gammaQ, gammaInv, betaI,
betaInv, digamma`.

### core/dist.js
Cada distribución es un objeto `{ name, pdf(x), logPdf(x), cdf(x), quantile(p), mean,
variance, sample(rng) }`. Constructores: `normal(mu, sigma)`, `lognormal(mu, sigma)`,
`studentT(nu, loc, scale)`, `stdT(nu)` (varianza 1), `uniform(a, b)`,
`triangular(a, c, b)`, `pert(a, m, b, lambda=4)`, `beta(a, b, lo=0, hi=1)`,
`gamma(k, theta)`, `weibull(k, lambda)`, `exponential(rate)`, `chi2(k)`,
`fisherF(d1, d2)`, `poisson(lambda)`, `bernoulli(p)`, `empirical(sample)`.
`fromSpec({ dist, params }) → distribución` para `ModelSpec.iid`.

### core/linalg.js
Matrices pequeñas como `number[][]`. `cholesky(A) → L | null`, `solve(A, b)`,
`inv(A)`, `matMul`, `transpose`, `eigSym(A) → { values, vectors }`, `isPSD(A)`,
`nearestCorr(A) → matriz de correlación válida más cercana`,
`ols(columns: Float64Array[], y) → { beta, stderr, tstat, resid, sigma2, r2, XtXinv }`.

### core/optim.js
`nelderMead(f, x0, opts)`, `bfgs(f, x0, opts)` (gradiente numérico), `minimize(f, x0,
{ bounds, method })` → `{ x, fx, iterations, converged }`, `numHessian(f, x)`,
`brentMin(f, a, b)`, `brentRoot(f, a, b)`.

### core/stats.js
`mean, variance, std, skewness, kurtosis (exceso), min, max, sum, median, quantile,
quantiles, sortedCopy, cumsum, diff, logReturns, acf, pacf, ccf, rank, pearson,
spearman, kendall, corrMatrix, covMatrix, histogram, kde, ecdf, rollingStd,
rollingCorr, describe`.

### tests.js
Cada contraste devuelve `{ name, stat, pValue, reject (α=0.05), … }`:
`adf(x, { regression: 'c'|'ct'|'n', maxLag, autolag: 'AIC' })`,
`kpss(x, { regression: 'c'|'ct' })`, `jarqueBera(x)`, `ljungBox(x, lags, dfAdjust=0)`,
`archLM(x, lags)`, `ksTest(x, cdf)`, `kruskalWallis(groups)`, `varianceRatio(x, q)`,
`kupiecPOF(nExceed, n, p)`, `christoffersen(hits)`.

### diagnostics.js
`diagnose({ t, y, freq }, opts) → Diagnostics` (ver sección 6).

### model.js (composición)
```js
fitModel({ t, y, freq }, spec, { fixedParams?: Params }) → FittedModel
manualModel(spec, { freq, lastT, lastValue }) → FittedModel   // sin histórico: params manuales
centralPath(fitted, times /* futuros */) → Float64Array        // m_k en el espacio transformado
deviationSimulator(fitted) → { d0, simulate(z, nPaths, nSteps, rng, out?) → Float64Array }
toLevels(fitted, m, d, nPaths, nSteps, out?) → Float32Array|Float64Array   // y = g⁻¹(m + d)
candidateSpecs(diagnostics, meta) → ModelSpec[]                 // para comparar modelos
```
Descomposición usada en simulación (k = 1…H, origen en el último dato):

```
x_k = m_k + d_k
'rw':  d_k = d_{k−1} + ε̃_k,  d_0 = 0
'ar1': d_k = φ·d_{k−1} + ε̃_k, d_0 = u_0 − θ,  θ = (c + λ_J·μ_J)/(1−φ)
ε̃_k = σ_k·z_k + (J_k − λ_J·μ_J)          (innovación centrada)
m_k según drift.mode:
  'hist'   rw: s(τ_k) + u_0 + (c + λ_J μ_J)·k        ar1: s(τ_k) + θ
  'zero'   rw: s(τ_k) + u_0                           ar1: igual que 'hist'
  'manual' rw: s(τ_k) + u_0 + (annual/ppy)·k          ar1: s(τ_k) + g(level)
  'curve'  g(F(τ_k)) [+ s̃(τ_k) si applySeasonalShape; s̃ = s centrada en media 0]
           y d_0 (ar1) = x_0 − m_0. Con anchor 'mean' y transform 'log', scenario.js
           resta la corrección de convexidad ln E[exp(d_k − φ^k d_0)] estimada con un piloto.
```

`z` es un `Float64Array(nPaths·nSteps)` por filas (`z[p·nSteps + k]`) con las
innovaciones estandarizadas **ya en la distribución marginal del modelo** y con la
dependencia entre variables ya impuesta; lo genera `dependence.js`. Los saltos usan su
propio `rng` (independientes entre variables).

### dependence.js
```js
alignResiduals([{ id, t, z }]) → { ids, t, Z: Float64Array[] }          // intersección de fechas
estimateCorrelation(aligned, { method, window }) → { ids, matrix, nObs, pairs: [{ i, j, rho, n, ciLow, ciHigh }] }
tailDependence(aligned, q = 0.05) → [{ i, j, lower, upper, gaussianExpected }]
fitTCopula(aligned, matrix) → { nu, logLik, logLikGaussian }
rollingCorrelation(aligned, i, j, window) → { t, rho }
makeShockSampler({ mode, ids, matrix, nu, blockLength, innovs: { [id]: innov }, aligned })
   → { sample(nPaths, nSteps, rng) → { [id]: Float64Array(nPaths·nSteps) } }
```
`innovs[id]` es `FittedModel.innov`. Cópula gaussiana: g ~ N(0,R) → u = Φ(g) →
z_j = Q_j(u_j) (con tabla de interpolación para que sea rápido; con marginal normal,
z = g directamente). Cópula t: igual con x = g/√(w/ν), w ~ χ²_ν. `historical`: se
sortea una fecha (o bloques de fechas consecutivas) y se usa la fila de residuos de esa
fecha para todas las variables.

### scenario.js
```js
runScenario({ settings, variables: [{ id, symbol, kind, spec, fitted }], dependence,
              constants, functions, options }, { onProgress, shouldCancel }) → ScenarioResult

ScenarioResult = {
  meta: { nPaths, nSteps, times, freq, seed, storedPaths, elapsedMs, warnings: [] },
  variables: { [id]: { bands: { p: [1,5,10,25,50,75,90,95,99], values: Float32Array[] /* por percentil, long. nSteps */ },
                       mean: Float32Array, central: Float32Array,
                       samplePaths: Float32Array[] /* ~40 */,
                       pathMean: Float64Array(nPaths), last: Float64Array(nPaths) } },
  functions: { [id]: { values: Float64Array(nPaths),          // escalar por trayectoria
                       series: null | { bands, mean, samplePaths },   // si la expresión es una serie
                       error: null | string } }
}
```
Simula por lotes de trayectorias para acotar memoria; las funciones objetivo se evalúan
sobre **todas** las trayectorias aunque solo se guarde un subconjunto para los abanicos.
`options.freeze: [id…]` sustituye esas variables por su senda central (para medir cuánto
riesgo aporta cada una, con los mismos números aleatorios).

### formula.js
```js
compile(expr, { variables: [symbol…], functions: [symbol…], constants: { symbol: value } })
   → { ok, errors: [{ pos, len, message }], deps: [symbol…], kind: 'scalar'|'series',
       evaluate(ctx) → number | Float64Array }
ctx = { nSteps, series: { symbol: Float64Array|Float32Array }, scalars: { symbol: number },
        time: { hour, dow, month, workday: Int8Array, dtYears: number } }
orderFunctions(fns) → { order: [id…], errors: [{ id, message }] }   // dependencias entre funciones, ciclos
BUILTINS → [{ name, aliases, signature, description, example, group }]   // para ayuda y autocompletado
```

### risk.js
```js
summarize(values, { better, reference, levels, thresholds }) → RiskSummary
convergence(values, { level, better, points: 60 }) → { n, mean, meanLo, meanHi, var, cvar }
sensitivity({ [id]: Float64Array }, output) → [{ id, spearman, pearson, share }]
freezeContribution(baseValues, frozenValues: { [id]: Float64Array }, { level, better }) → [{ id, varianceShare, varChange, cvarChange }]
density(values, { bins }) → { edges, counts, kdeX, kdeY }
```
`RiskSummary = { n, mean, se, std, skew, kurt, min, max, percentiles: { p1…p99 },
intervals: { '0.90': [lo, hi], '0.95': […], '0.99': […] },
var: { '0.95': { quantile, loss, ciLow, ciHigh }, … }, cvar: { '0.95': { tailMean, loss }, … },
probs: [{ threshold, below, above }] }`.
Convenio: con `better: 'higher'` la cola mala es la izquierda; VaR al 95 % = percentil 5;
`loss = referencia − cuantil`. Con `better: 'lower'` (un coste) es el percentil 95 y
`loss = cuantil − referencia`.

### backtest.js
`backtest({ t, y, freq }, spec, { horizon, nOrigins, minTrain, nPaths, refitEvery, levels, seed }, hooks) → BacktestResult`

### advisor.js
`recommend(meta, diagnostics) → Recommendation` y `rankFits(fits) → […]` (sección 6).

## 6. Diagnostics y Recommendation

```js
Diagnostics = {
  n, freq, start, end, ppy,
  quality: { missing, duplicates, gaps, zeros, negatives, nonPositive, outliers: [{ i, t, y, z }], constantRuns },
  level: { describe, adf, kpss, ar1: { phi, halfLifeSteps }, acf, pacf },
  canLog: boolean,
  returns: { kind: 'log'|'diff', t, r, describe, annualVol, jb, ljungBox, acf, pacf,
             squared: { ljungBox, acf }, archLM, leverage, tFit: { nu, loc, scale },
             jumps: { threshold, count, expected, idx, perYear, meanSize, stdSize } },
  seasonality: { hod: { strength, pValue, profile } | null, dow: {…} | null, moy: {…} | null, any: boolean },
  rollingVol: { window, t, values },
  flags: { stationary: 'yes'|'no'|'ambiguous', meanReverting, archEffects, fatTails,
           jumps, asymmetry, seasonal, shortSample, hasNonPositive }
}
Recommendation = {
  primary: { spec, presetId, name },
  steps: [{ decision: 'transform'|'seasonality'|'mean'|'vol'|'dist'|'jumps'|'drift',
            choice, label, why, evidence: [{ label, value, verdict }] }],
  alternatives: [{ spec, presetId, name, why }],
  warnings: [{ level: 'info'|'warn', text }]
}
```

## 7. Interfaz

- **Estado:** `ui/store.js` — `getState()`, `subscribe(fn)`, `useStore(selector)`,
  `updateProject(mutator)`, `setUi(patch)`. Las pantallas no escriben en almacenamiento
  ni hablan con el worker directamente: usan `store` y `ui/engine.js` (cliente del worker).
- **Plataforma:** `ui/platform.js` envuelve las capacidades del artefacto (`sample`,
  `downloads`, `db`, `user`, `desktop`) y degrada con elegancia si no existen (en local
  no existe `window.claude`). `saveFile({ filename, data })`, `askClaude(...)`.
- **Componentes:** `ui/components.js` (Card, Explain, Field, Tabs, Stat, Pill, Table,
  Math, Term, Button…). Las pantallas usan estos componentes y las clases de
  `css/app.css`; el CSS propio de una pantalla va en `css/<pantalla>.css` y solo usa
  tokens de `css/tokens.css`.
- **Gráficos:** `ui/charts.js` (componentes Preact sobre ECharts).
- **Textos didácticos:** `content/*.js`; las pantallas no llevan explicaciones largas
  incrustadas, las piden por clave.
- **Rutas:** hash simple (`#inicio`, `#variables`, `#variable`, `#dependencia`,
  `#simulacion`, `#funciones`, `#resultados`, `#informe`, `#aprender`).
- Cada pantalla es un módulo `ui/screens/<nombre>.js` que exporta un componente.
- Diseño: columna de trabajo + **margen didáctico** ("cuaderno") a la derecha en
  escritorio; en móvil el cuaderno se pliega encima. Tres voces tipográficas: IBM Plex
  Sans (operar), IBM Plex Serif (explicar), IBM Plex Mono (medir).
