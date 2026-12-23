# Laboratorio de trayectorias — arquitectura y contratos

Aplicación web (artefacto de Claude, instalable después como app de escritorio) que
**genera trayectorias simuladas de variables de mercado** (electricidad, gas, materias
primas, futuros): el usuario carga históricos (CSV/Excel), la aplicación le guía en las
decisiones de modelización de cada variable y de su dependencia, y genera N trayectorias
de H puntos a la granularidad de los datos (cuartohoraria, horaria, diaria…).

Entregables que produce la aplicación:

1. **Datos**: las trayectorias (todas las variables, todos los puntos, todas las
   trayectorias) en CSV, Excel y JSON.
2. **Código Python**: un script que reproduce exactamente esas trayectorias (misma
   receta y misma semilla → mismas cifras) y que incluye la calibración.
3. **Informe metodológico**: qué se decidió en cada paso, con qué evidencia y con qué
   límites.

Interfaz en castellano, muy didáctica: cada paso explica qué se hace, por qué, qué
decisión hay que tomar y qué recomienda la aplicación. Claude está integrado (asistente
y cajetines de ayuda en los puntos clave).

Quedan **fuera de alcance**: funciones objetivo, VaR/CVaR y métricas de riesgo.

Este documento es el contrato entre módulos. Respeta las firmas públicas; si algo choca
con hacer bien tu parte, anótalo en tu informe final y no cambies archivos de otro dueño.

## 1. Pila y reglas

- **Sin paso de compilación.** ES modules nativos, sin bundler. El mismo archivo corre en
  el navegador y en Node 22 (tests).
- **Motor puro** en `app/src/engine/`: sin DOM, sin estado global, sin `Date.now()` ni
  `Math.random()`. Determinista a partir de la semilla.
- **Interfaz** en `app/src/ui/` con Preact + htm vendorizado
  (`import { html, useState, … } from '../../vendor/htm-preact.js'`).
- **Vendorizado** en `app/vendor/` (nada de CDN; debe funcionar con `node tools/serve.mjs`
  sin red): `htm-preact.js`, `echarts.min.js` (global `echarts`), `katex/`,
  `exceljs.min.js` (global `ExcelJS`, carga perezosa, solo para **leer** Excel),
  `fflate.js` (ESM: zip/deflate).
- **Prohibido**: `eval`/`new Function`, `alert/confirm/prompt`, `window.print`, `fetch` a
  otros hosts, `<a download>` como única vía (usar `platform.saveFile`), `innerHTML` con
  datos del usuario o de Claude.
- **Descargas**: la plataforma solo admite ciertas extensiones (`csv`, `xlsx`, `json`,
  `txt`, `md`, `html`, `zip`, `png`…). **No admite `.py`**: el script va dentro de un
  `.zip` y se puede ver y copiar en pantalla.
- **Idioma**: todo texto visible en castellano de España; identificadores en inglés;
  números en formato `es-ES` (`ui/fmt.js`).
- **Series**: `Float64Array`. Tiempos: epoch ms en **hora de pared codificada como UTC**
  (se usan siempre `getUTC*`), ver `core/time.js`.
- **Tests**: `node --test "tests/**/*.test.js"` desde `riesgo-lab/`. Referencias con Python
  (`/opt/riesgo-venv/bin/python`: numpy, scipy, pandas, statsmodels, arch, openpyxl):
  script `tests/reference/gen_<modulo>.py` → `tests/reference/<modulo>.json` versionado.

## 2. Estructura

```
riesgo-lab/
  app/                           ← raíz del artefacto publicado
    index.html  css/  vendor/  data/ (ejemplos)
    python/                      ← código Python que se entrega (texto estático que la app lee)
      nucleo.py                  generador aleatorio + simulación (réplica exacta del motor JS)
      calibracion.py             re-estimación de parámetros (misma verosimilitud que el motor JS)
    src/
      engine/
        core/time.js philox.js rng.js special.js dist.js linalg.js optim.js stats.js
        tests.js                 contrastes estadísticos
        diagnostics.js           diagnóstico de una serie
        models/dynamic.js        familia media×volatilidad×innovaciones (+ saltos)
        models/seasonal.js       estacionalidad determinista
        models/parametric.js     variables sin histórico (iid / deterministas)
        model.js                 fitModel, centralPath, toRecipeVar
        dependence.js            estimación de correlaciones y cópulas
        recipe.js                construye y valida la receta
        simulate.js              núcleo de simulación (interpreta la receta)
        checks.js                comprobaciones de lo simulado frente al histórico
        backtest.js              validación fuera de muestra
        advisor.js               consejero por reglas
        report.js                informe metodológico (modelo → Markdown / HTML)
        pycode.js                ensambla el script Python a partir de la receta
      io/                        importación CSV/Excel, limpieza, exportación de trayectorias
      worker/                    worker del motor + manejadores
      ui/                        pantallas y componentes
      content/                   textos didácticos y glosario
  tests/
```

## 3. Frecuencias (`core/time.js`, escrito)

`QH` (15 min), `H`, `D` (7 días), `B` (laborables L–V), `W`, `M`, `Q`, `Y`. Funciones:
`periodsPerYear`, `detectFreq`, `nextTime(s)`, `timeFeatures`, `seasonalComponentsFor`.

## 4. Modelo de datos

```js
Project = {
  schema: 2, id, name, description, createdAt, updatedAt,
  settings: { freq, nSteps: 90, nPaths: 1000, seed: 20260101,
              start: { mode: 'afterHistory'|'date', date: ms|null } },
  variables: Variable[],
  dependence: Dependence,
  decisions: [{ ts, scope, key, title, detail, choice, source: 'usuario'|'consejero'|'claude' }]
}
Variable = {
  id, name, symbol,              // symbol: /^[A-Za-z_][A-Za-z0-9_]*$/, único; nombre de columna en las salidas
  description, unit,
  kind: 'historical' | 'parametric' | 'deterministic',
  nature: { category: 'spot'|'future'|'spread'|'rate'|'volume'|'index'|'other', canBeNegative: boolean|null },
  freq, seriesId,
  model: ModelSpec | null,
  fit: FitSummary | null,        // resumen serializable de la calibración
  advice: AdviceSnapshot | null, // lo que recomendó el consejero y con qué evidencia (para el informe)
  notes: { [bloque]: string }    // justificación escrita por el usuario (opcional, para el informe)
}
Series = { id, t: Float64Array, y: Float64Array, freq, source: { fileName, sheet, column, importedAt } }
Dependence = {
  mode: 'independent'|'gaussian'|'t'|'historical',
  method: 'pearson'|'spearman'|'kendall',
  order: [variableId…], matrix: number[][],     // correlación de los shocks
  manual: boolean, nu: 8, blockLength: 1,
  estimated: null | { matrix, nObs, method, at, tail?: […], tCopula?: { nu, logLik, logLikGaussian } }
}
```

### ModelSpec

```js
ModelSpec = {
  family: 'dynamic' | 'iid' | 'det',
  // ── 'dynamic' ──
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
  params: Params | null, paramsSource: 'fit' | 'manual',
  start: { value: number } | null,      // nivel inicial si no hay histórico
  // ── 'iid' ──
  iid: { dist: 'normal'|'lognormal'|'t'|'uniform'|'triangular'|'pert'|'gamma'|'beta'|
               'weibull'|'exponential'|'empirical'|'bernoulli'|'poisson',
         params: {…}, draw: 'perStep'|'perPath' },
  // ── 'det' ──
  det: { points: [{ t, v }] | null, value: number, interp: 'step'|'linear' }
}
```

### La familia dinámica

Sea `y_t` la serie y `x_t = g(y_t)`, con `g = ln` o identidad.

```
x_t = s(τ_t) + u_t                         s: estacionalidad determinista (0 si no hay)
u_t = c + φ·u_{t−1} + ε_t                  'rw': φ = 1 fijo;  'ar1': φ estimado, |φ| < 1
ε_t = σ_t·z_t + J_t                        z_t iid, E z = 0, Var z = 1
```

- `dist`: `normal` · `t` = t de Student estandarizada (varianza 1, ν > 2) · `empirical` =
  residuos estandarizados del ajuste.
- `vol`:
  - `const`:  σ_t = σ
  - `ewma`:   σ²_t = λ·σ²_{t−1} + (1−λ)·ε²_{t−1}
  - `garch`:  σ²_t = ω + α·ε²_{t−1} + β·σ²_{t−1}
  - `gjr`:    σ²_t = ω + (α + γ·1[ε_{t−1}<0])·ε²_{t−1} + β·σ²_{t−1}
  - `egarch`: ln σ²_t = ω + β·ln σ²_{t−1} + α·(|z_{t−1}| − E|z|) + γ·z_{t−1}
- `jumps` (solo `vol: 'const'`): J_t = suma de N_t saltos, N_t ~ Poisson(λ_J) por paso,
  cada salto ~ N(μ_J, σ_J²).

```js
Params = { c, phi, sigma, omega, alpha, beta, gamma, lambda, nu,
           jump: { lambda, mu, sigma } | null, seasonal: {…} | null }   // por paso, espacio transformado
```

Nombres clásicos = combinaciones ("presets" de `advisor.js`): GBM = log+rw+const+normal ·
paseo aleatorio aritmético = none+rw+const+normal · Ornstein-Uhlenbeck / Schwartz 1 factor
= (log)+ar1+const · GARCH(1,1), GJR, EGARCH, EWMA · Merton = log+rw+const+saltos ·
reversión con saltos (spot eléctrico) = estacionalidad+ar1+saltos · simulación histórica =
rw+const+empirical · histórica filtrada (FHS) = rw+garch+empirical.

### FittedModel y FitSummary

```js
FittedModel = {
  spec, params, stderr,
  nObs, nParams, logLik, aic, bic, converged, message,
  fitted: { t, u, eps, sigma, z },      // Float64Array alineados (residuos desde la 2.ª observación)
  seasonalFit: Float64Array | null,
  state: { lastT, lastY, lastX, lastU, sigma2Next },   // sigma2Next = varianza condicional del primer paso simulado
  innov: { dist, nu, sample: Float64Array|null },      // sample: z ordenados (dist 'empirical')
  derived: { halfLife, longRunLevel, longRunVol, persistence, annualVol, annualDrift, jumpsPerYear, … },
  residualDiagnostics: { jb, lbZ, lbZ2, archLM }
}
FitSummary = FittedModel sin `fitted`, `seasonalFit` ni `innov.sample`
```

## 5. Generador aleatorio (normativo: JS y Python deben coincidir)

**Philox4x32-10** (Salmon et al., 2011, Random123), basado en contador: cada número es una
función pura de `(semilla, paso, trayectoria, flujo, tirada)`, así que cualquier trozo de
la simulación se puede regenerar sin recorrer el resto.

```
clave    = (seed32, 0x4C414231)                      seed32: entero sin signo de 32 bits
contador = (c0 = paso k−1 (0…H−1), c1 = trayectoria p (0…N−1), c2 = flujo, c3 = tirada)
salida   = (x0, x1, x2, x3) de 32 bits
u        = ((x0 >>> 5)·2^26 + (x1 >>> 6) + 0.5) / 2^53          ∈ (0, 1)
normal   = Φ⁻¹(u)  por AS241 (PPND16)
flujo de la variable j (posición en recipe.variables): j·16 + propósito
   propósito 0 = shock · 1 = nº de saltos · 2 = tamaño de salto · 3 = sorteo por trayectoria
flujos globales: 0xFFFF0 = mezcla χ² de la cópula t · 0xFFFF1 = fila histórica · 0xFFFF2 = reinicio de bloque
tirada = 0 salvo que se indique
```
Constantes Philox: multiplicadores `0xD2511F53`, `0xCD9E8D57`; incrementos de clave
`0x9E3779B9`, `0xBB67AE85`; 10 rondas. Vectores de prueba (contador / clave → salida):
`0,0,0,0 / 0,0 → 6627e8d5 e169c58d bc57ac4c 9b00dbd8` ·
`ffffffff×4 / ffffffff×2 → 408f276d 41c83b0e a20bc7c6 6d5451fd` ·
`243f6a88 85a308d3 13198a2e 03707344 / a4093822 299f31d0 → d16cfe09 94fdcceb 5001e420 24126ea1`
(compruébalos contra una implementación independiente).

## 6. La receta y el núcleo de simulación (normativo)

La **receta** es un JSON autocontenido con todo lo necesario para generar las
trayectorias. La construye `recipe.js`; la interpretan `simulate.js` (JS) y
`python/nucleo.py`. Ambos deben dar las mismas cifras (tolerancia relativa 1e-9).

```js
Recipe = {
  format: 'riesgo-lab/receta', version: 1,
  meta: { project, createdAt, app: 'Laboratorio de trayectorias', notes: [] },
  settings: { freq, nSteps, nPaths, seed, origin /* ms del último dato o inicio elegido */, times: [ms × nSteps] },
  variables: [ RecipeVar ],
  dependence: { mode, ids: [id…] /* variables con shock por paso, en orden */,
                matrix: number[][] | null, chol: number[][] | null /* L triangular inferior, L·Lᵀ = R */,
                nu: number | null,
                hist: null | { rows, blockLength, Z: { [id]: number[rows] } } }
}
RecipeVar = {
  id, symbol, name, unit, kind: 'dynamic' | 'iid' | 'det',
  spec,                                  // ModelSpec (informativo y para recalibrar en Python)
  // dynamic:
  transform, phi /* 1 si rw */, d0,
  vol: { type, sigma, omega, alpha, beta, gamma, lambda, absZMean /* E|z| para egarch */, sigma2Next },
  innov: { dist, nu, sample: number[] | null },
  jumps: null | { lambda, mu, sigma },
  center: number[nSteps],                // senda central m_k en el espacio transformado (ya con estacionalidad, deriva o curva)
  // iid:
  iid: { dist, params, draw },
  // det:
  values: number[nSteps]
}
```

### Shocks con dependencia, para la trayectoria p y el paso k

Sea `U(flujo)` el uniforme de la sección 5 en `(k−1, p, flujo, 0)` y `Q_j` el cuantil de la
marginal de la variable j: normal → `Φ⁻¹(u)`; t → cuantil t(ν)·√((ν−2)/ν); empirical →
cuantil lineal (tipo 7 de numpy) sobre `sample`; variable `iid` → cuantil de su distribución.

```
independent:  z_j = Q_j(U(j·16))
gaussian:     e_j = Φ⁻¹(U(j·16));  g_i = Σ_{j≤i} L[i][j]·e_j  (suma en orden creciente de j)
              z_j = g_j si la marginal es normal;  si no, z_j = Q_j(Φ(g_j))
t:            g como arriba;  w = 2·P⁻¹(ν/2, U(0xFFFF0))/ν   (P⁻¹ = inversa de la gamma incompleta regularizada)
              x_j = g_j/√w;  z_j = Q_j(T_ν(x_j))              (T_ν = función de distribución t)
historical:   fila r: en k = 1, r = ⌊U(0xFFFF1)·rows⌋; en k > 1, si blockLength = 1 o U(0xFFFF2) < 1/blockLength
              se sortea r igual; si no, r = (r + 1) mod rows.  z_j = Z_j[r].
              Las variables sin columna en Z usan z_j = Q_j(U(j·16)).
```
Los índices i, j recorren `dependence.ids` en su orden; el flujo usa la posición de la
variable en `recipe.variables`. Las variables `iid` con `draw: 'perStep'` entran en la
cópula con su propia marginal (su "z" es directamente el valor). Con `draw: 'perPath'`
no entran: `y = Q(U en (0, p, j·16+3, 0))`, constante en toda la trayectoria.

### Recorrido de una variable dinámica

```
d = d0;  s2 = vol.sigma2Next
para k = 1…H:
    sig = √s2;  e = sig·z_k
    si hay saltos:  n = menor entero con CDF_Poisson(n; λ_J) ≥ U(j·16+1)
                    J = n·μ_J + √n·σ_J·Φ⁻¹(U(j·16+2));   e = e + J − λ_J·μ_J
    d = phi·d + e
    x = center[k] + d;   y = exp(x) si transform = 'log', si no x
    actualizar s2 para el paso siguiente:
       const:  s2 = sigma²
       ewma:   s2 = lambda·s2 + (1−lambda)·e²
       garch:  s2 = omega + alpha·e² + beta·s2
       gjr:    s2 = omega + (alpha + gamma·[e<0])·e² + beta·s2
       egarch: s2 = exp(omega + beta·ln(s2) + alpha·(|z_k| − absZMean) + gamma·z_k)
```

`center` lo calcula `model.js` (`centralPath`) según `drift.mode`:

```
'hist'   rw: s(τ_k) + u_0 + (c + λ_J μ_J)·k        ar1: s(τ_k) + θ,  θ = (c + λ_J μ_J)/(1−φ)
'zero'   rw: s(τ_k) + u_0                           ar1: igual que 'hist'
'manual' rw: s(τ_k) + u_0 + (annual/ppy)·k          ar1: s(τ_k) + g(level)
'curve'  g(F(τ_k)) [+ s̃(τ_k) si applySeasonalShape; s̃ = s centrada en media 0]
d0:      rw → 0;   ar1 → x_0 − m_0, con m_0 la senda central evaluada en el origen
```
Con `anchor: 'mean'` y `transform: 'log'`, `recipe.js` resta a `center[k]` la corrección
de convexidad `ln E[exp(d_k − φ^k·d0)]`, estimada con una tirada piloto, para que la
**media** (y no la mediana) de las trayectorias siga la curva.

## 7. API del motor

### core/philox.js y core/rng.js
`philox4x32(c0, c1, c2, c3, k0, k1, out: Uint32Array(4))` · `uniformAt(seed, step, path, stream, draw=0) → (0,1)` ·
`normalAt(…)` · `fillUniformSteps(out, seed, path, stream, nSteps)` (camino rápido) ·
`createRng(seed, stream=0) → { next(), normal(), int(n), fork(label) }` (secuencial, sobre Philox;
para bootstraps, pilotos y tests).

### core/special.js
`erf, erfc, normPdf, normCdf, normInv (AS241), lgamma, gammaP, gammaQ, gammaInv, betaI,
betaInv, digamma, tCdf, tInv, chi2Cdf, chi2Inv, fCdf, kolmogorovSf, poissonCdf`.

### core/dist.js
Distribuciones `{ name, params, pdf, logPdf, cdf, quantile, mean, variance, sample(rng) }`:
`normal, lognormal, studentT, stdT, uniform, triangular, pert, beta, gamma, weibull,
exponential, chi2, fisherF, poisson, bernoulli, empirical`; `fromSpec({ dist, params })`,
`DIST_CATALOG`, `fitDist(name, x)`, `fitAll(x)`, `lognormalFromMoments`…

### core/linalg.js · core/optim.js · core/stats.js
Como en sus cabeceras JSDoc (`cholesky, solve, inv, eigSym, nearestCorr, ols…`;
`nelderMead, bfgs, minimize, multiStart, numHessian, brentMin, brentRoot`;
`mean, variance, quantile, acf, pacf, rank, pearson, spearman, kendall, corrMatrix,
histogram, kde, rolling*, describe…`).

### tests.js
`adf, kpss, jarqueBera, ljungBox, archLM, ksTest, kruskalWallis, varianceRatio, kupiecPOF,
christoffersen` → `{ name, stat, pValue, reject, … }`.

### diagnostics.js
`diagnose({ t, y, freq }, opts) → Diagnostics` (sección 8).

### model.js
```js
fitModel({ t, y, freq }, spec, { fixedParams? }) → FittedModel
manualModel(spec, { freq, lastT, lastValue }) → FittedModel          // sin histórico
centralPath(fitted, times, { origin }) → Float64Array                // m_k, espacio transformado
toRecipeVar(variable, fitted, times, { origin }) → RecipeVar         // sin corrección de convexidad
candidateSpecs(diagnostics, meta) → ModelSpec[]
```

### dependence.js (estimación)
```js
alignResiduals([{ id, t, z }]) → { ids, t, Z: Float64Array[] }
estimateCorrelation(aligned, { method, window }) → { ids, matrix, nObs, pairs: [{ i, j, rho, n, ciLow, ciHigh }] }
tailDependence(aligned, q = 0.05) → [{ i, j, lower, upper, gaussianExpected }]
fitTCopula(aligned, matrix) → { nu, logLik, logLikGaussian }
rollingCorrelation(aligned, i, j, window) → { t, rho }
```

### recipe.js
```js
buildRecipe({ project, fitted: { [variableId]: FittedModel }, aligned }) → Recipe   // valida, calcula times, chol, corrección de convexidad
validateRecipe(recipe) → { ok, errors: [string] }
recipeSize(recipe) → { values, bytesFloat64 }
```

### simulate.js
```js
simulate(recipe, { pathStart = 0, pathCount = recipe.settings.nPaths }) → { [variableId]: Float64Array(pathCount·nSteps) }   // por filas: [p·nSteps + k]
summarize(recipe, { onProgress, shouldCancel, tick, storeLimit }) → SimulationSummary
SimulationSummary = {
  meta: { nPaths, nSteps, times, freq, seed, elapsedMs },
  variables: { [id]: { bands: { p: [1,5,10,25,50,75,90,95,99], values: Float32Array[] },
                       mean: Float32Array, center: Float32Array, samplePaths: Float32Array[] /* ~40 */,
                       last: Float64Array(nPaths), stored: Float32Array | null /* todas las trayectorias si caben */ } }
}
```

### checks.js
`checkSimulation(recipe, summary, { series, fitted, aligned }) → [{ id, label, target, simulated, ok, detail }]`
(volatilidad, asimetría y curtosis de rendimientos, autocorrelación y correlaciones
simuladas frente a las del histórico o a las del modelo).

### backtest.js
`backtest({ t, y, freq }, spec, { horizon, nOrigins, minTrain, nPaths, refitEvery, levels, seed }, hooks) → BacktestResult`

### advisor.js
`recommend(meta, diagnostics) → Recommendation` · `rankFits(fits)` · `PRESETS`.

### report.js
```js
buildReport({ project, series, fits, diagnostics, recipe, summary, checks, backtests, executiveSummary? }) → ReportModel
ReportModel = { title, generatedAt, sections: [{ id, title, blocks: [Block] }] }
Block = { type: 'p'|'list'|'table'|'kv'|'math'|'note'|'figure', … }
renderMarkdown(model) → string
renderHtml(model, { figures: { [id]: dataUrl }, mathToHtml }) → string     // documento autónomo
```

### pycode.js
```js
buildPythonScript(recipe, { nucleo, calibracion, embedRecipe = true }) → string   // script .py completo y comentado
PYTHON_SECTIONS → [{ id, title, explain }]                                          // para "analizar" el código en pantalla
```

## 8. Diagnostics y Recommendation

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
  flags: { stationary: 'yes'|'no'|'ambiguous', meanReverting, archEffects, fatTails, jumps,
           asymmetry, seasonal, shortSample, hasNonPositive }
}
Recommendation = {
  primary: { spec, presetId, name },
  steps: [{ decision: 'transform'|'seasonality'|'mean'|'vol'|'dist'|'jumps'|'drift',
            choice, label, why, evidence: [{ label, value, verdict: 'good'|'warn'|'bad'|'info' }] }],
  alternatives: [{ spec, presetId, name, why }],
  warnings: [{ level: 'info'|'warn', text }]
}
AdviceSnapshot = { at, presetId, name, steps, warnings }     // se guarda en la variable para el informe
```

## 9. Interfaz

- **Rutas** (hash simple): `#inicio`, `#datos`, `#modelos`, `#dependencia`,
  `#trayectorias`, `#entregables`, `#aprender`.
- **Flujo**: 1 Datos (cargar históricos y definir variables) → 2 Modelos (por variable:
  diagnóstico → modelo → validación) → 3 Dependencia → 4 Trayectorias (pedir N × H y
  generar) → 5 Entregables (datos, código Python, informe).
- **Estado**: `ui/store.js` (`getState, subscribe, useStore, updateProject, updateVariable,
  setUi, navigate, setRuntime…`). Las pantallas no hablan con el worker: usan
  `ui/actions.js`.
- **Plataforma**: `ui/platform.js` (`saveFile`, `copyText`, `askClaude`, `askClaudeJson`).
- **Componentes**: `ui/components.js` (Screen, Notebook, Card, Explain, Recommend,
  Evidence, Field, NumberInput, Select, Segmented, ChoiceList, Toggle, Tabs, Stat, Pill,
  DataTable, Verdict, Notice, Empty, Modal, RichText, Tex, Term, AiBox, AskClaude, toast…)
  y clases de `css/app.css`. CSS propio de una pantalla en `css/<pantalla>.css`, solo con
  tokens de `css/tokens.css`.
- **Gráficos**: `ui/charts.js` (Preact sobre ECharts).
- **Textos**: `content/*.js`; las pantallas piden las explicaciones por clave.
- **Diseño**: columna de trabajo + margen didáctico ("cuaderno") a la derecha en
  escritorio, plegable arriba en móvil. Tres voces tipográficas: IBM Plex Sans (operar),
  IBM Plex Serif (explicar), IBM Plex Mono (medir). El subrayador (`--mark`) marca la
  recomendación.

## 10. Precisiones de implementación (lo que quedó fijado al construir)

Estas notas completan o corrigen las secciones anteriores; en caso de duda manda el código,
que está cubierto por las pruebas de `tests/`.

**Generador y núcleo (§5–§6)**
- El uniforme se acota a `[2^−54, 1 − 2^−53]` (sin el tope, el redondeo podía dar exactamente 1).
- Las semillas numéricas se reducen módulo 2^32; las de texto se convierten con FNV-1a.
- `Q(Φ(g))`, `Q(T_ν(x))` y `Q(U)` se evalúan por la cola más cercana para conservar precisión.
- El cuantil empírico usa la misma aritmética que `numpy.quantile` (coincide bit a bit).
- El número de saltos por paso sale de una tabla de Poisson construida por recurrencia.
- Python no usa `scipy.special.stdtrit` ni `stdtr` (imprecisas para algunos ν): la t se
  construye con `betainc` / `betaincinv`.
- Nombres canónicos de los parámetros de las variables `iid` (los que lee el núcleo):
  uniform `min, max` · triangular `min, mode, max` · pert `min, mode, max, lambda` ·
  beta `alpha, beta, min, max` · gamma y weibull `shape, scale`. `canonicalIid` acepta los
  alias de `core/dist.js` (`a, b, c, m, k, theta, lo, hi`…); `buildRecipe` los normaliza.
- La corrección de convexidad solo se aplica con `transform: 'log'`, `drift.mode: 'curve'`
  y `curve.anchor: 'mean'` (piloto de 4.000 trayectorias; queda anotado en `recipe.meta`).
- `buildRecipe` es asíncrono; `buildPythonScript` devuelve `{ code, sections }`.
- Paridad JS–Python medida: peor diferencia relativa 6e-12 (`tests/parity/`).

**Modelos (§4, §7)**
- Los saltos exigen volatilidad constante **e innovaciones normales**.
- La estacionalidad exige `mean: 'ar1'`. Con `hod` y `dow` activos puede usarse un perfil
  horario distinto en laborables y fines de semana (`seasonality.interactHodDow`).
- La varianza inicial de las recursiones sigue el convenio de `arch` (retroproyección con
  la media de los residuos al cuadrado del ajuste preliminar; se guarda en `params.sigma2Init`).
- `aic` y `bic` están en la escala original de la variable (se resta Σ ln y en los modelos
  logarítmicos), así que modelos con y sin logaritmos son comparables.
- Un óptimo pegado a un límite (persistencia ≈ 1, intensidad de saltos máxima, ν en su cota)
  devuelve `converged: false` con un mensaje; no se oculta.
- `params.modelKey` identifica la estructura del modelo: unos parámetros guardados de otra
  estructura se ignoran y se recalibra.
- **Anclaje de la media** (`fitModel`, activo por defecto; `LIMITS.meanTargetThreshold = 0,10`):
  con reversión a la media y volatilidad no constante, si el nivel de largo plazo de la
  estimación conjunta se aleja de la media de los datos más de 0,10 desviaciones típicas, se
  reestima con el nivel fijado en esa media (`params.meanTargeted`, aviso en `warnings`).
  `calibracion.py` aplica la misma regla. `fitDynamic` a secas no ancla (es lo que comparan
  las pruebas contra `arch`).

**Diagnóstico y consejero (§8)**
- Los indicadores se leen en la escala de trabajo (`diagnostics.scale`: logaritmos si la
  serie los admite, niveles si no o si roza el cero). Cuando hay estacionalidad
  significativa, el resto del diagnóstico se calcula sobre la serie desestacionalizada.
- Cada componente estacional lleva `significant` (p < 0,01, fuerza ≥ 2 % y perfil
  consistente entre las dos mitades de la muestra).
- El consejero (`advisor.js`) propone saltos solo cuando son sucesos raros (≤ 1,5 % de los
  pasos) en un precio spot; si no, colas gruesas y volatilidad cambiante.
  `candidateList(rec, d)` da los modelos comparables para la tabla de candidatos.
- `rankFits` deja EWMA fuera de la clasificación (`rank: null`, `shortHorizonOnly`): no tiene
  volatilidad de largo plazo y no debe «ganar» por BIC para simular muchos pasos.
- El diagnóstico se repite en niveles si la serie roza el cero o si el usuario marca que la
  variable puede ser negativa.
- Red de seguridad (`actions.applyRecommendation`): si la propuesta no calibra con
  garantías se adopta la mejor alternativa que converge, y queda en el registro de decisiones.

**Comprobaciones y validación**
- `checks.js` compara histórico y simulación con medidas por cuantiles (peso de las colas,
  asimetría) y en tramos de la misma longitud que una trayectoria.
- `backtest.js` corrige su veredicto cuando las ventanas se solapan (número efectivo de pruebas).
  `verdict.caveats` añade lo que la cobertura no ve: forma (PIT), fallos agrupados y sesgo.

**Limitaciones conocidas del motor**
- La media es de un solo retardo (AR(1)): en datos horarios o cuartohorarios suele quedar
  dependencia entre horas consecutivas sin recoger; las comprobaciones lo señalan.
- Los saltos de variables distintas son independientes entre sí.
- No hay transformaciones intermedias entre niveles y logaritmos (p. ej. asinh) para
  series positivas que rozan el cero.
- Los parámetros son constantes en el tiempo; no hay cambios de régimen.
