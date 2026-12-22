// Validación fuera de muestra (backtesting) de un modelo sobre su propio histórico.
//
//   backtest({ t, y, freq }, spec, opts, hooks) → Promise<BacktestResult>
//
// Método (origen móvil): se eligen varios puntos del pasado ("orígenes"). En cada uno se
// calibra el modelo solo con los datos anteriores, se simulan trayectorias hasta `horizon`
// pasos después y se comprueba dónde cae el valor que realmente se observó dentro de la
// distribución simulada. Si el modelo es bueno, los intervalos del 90 % contienen el dato
// real en torno al 90 % de las veces y los percentiles observados (PIT) se reparten de
// forma uniforme.
//
// opts: { horizon = 10, nOrigins = 40, minTrain, nPaths = 500, refitEvery = 5,
//         levels = [0.5, 0.9, 0.95], seed = 4242 }
//   refitEvery: se recalibra en el primer origen y después cada `refitEvery` orígenes; entre
//   medias se reutilizan los últimos parámetros (siempre estimados con datos anteriores al origen).
//
// BacktestResult = {
//   (verdict.caveats: matices que la cobertura no ve; bias.tStat y bias.significant)
//   horizon, nPaths, refitEvery, nOrigins, effectiveOrigins, spacing, overlapping,
//   origins: [{ i, t0, tH, last, realized, median, mean, pit, bands: { '0.5': [lo, hi], … }, inside: { '0.5': bool, … } }],
//   coverage: [{ nominal, empirical, n, misses, kupiec: { stat, pValue, reject } }],
//   independence: { stat, pValue, reject } | null,     // Christoffersen sobre los fallos del intervalo del 90 %
//   pit: Float64Array, pitTest: { stat, pValue, reject },
//   bias: { meanError, relative },                       // error medio (real − mediana) y relativo al nivel
//   verdict: { level: 'good' | 'warn' | 'bad', text },
//   notes: [string]
// }

import { fitModel, toRecipeVar } from './model.js';
import { simulate } from './simulate.js';
import { christoffersen, ksTest, kupiecPOF } from './tests.js';

function cancelled() {
  const e = new Error('Cancelado');
  e.cancelled = true;
  return e;
}

function quantileSorted(s, p) {
  const n = s.length;
  if (n === 0) return NaN;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(n - 1, lo + 1);
  return s[lo] + (h - lo) * (s[hi] - s[lo]);
}

export async function backtest(series, spec, opts = {}, hooks = {}) {
  const { t, y, freq } = series;
  const n = y.length;
  const horizon = Math.max(1, Math.floor(opts.horizon ?? 10));
  const nPaths = Math.max(100, Math.floor(opts.nPaths ?? 500));
  const refitEvery = Math.max(1, Math.floor(opts.refitEvery ?? 5));
  const levels = opts.levels || [0.5, 0.9, 0.95];
  const seed = (opts.seed ?? 4242) >>> 0;
  const onProgress = hooks.onProgress || (() => {});
  const shouldCancel = hooks.shouldCancel || (() => false);
  const tick = hooks.tick || (() => Promise.resolve());
  const notes = [];

  const minTrain = Math.max(30, Math.floor(opts.minTrain ?? Math.max(60, n * 0.5)));
  const lastOrigin = n - 1 - horizon;
  if (lastOrigin <= minTrain) {
    throw new Error(`El histórico es demasiado corto para validar a ${horizon} pasos: hacen falta al menos ${minTrain + horizon + 2} datos y hay ${n}. Reduce el horizonte de validación.`);
  }
  const available = lastOrigin - minTrain + 1;
  const wanted = Math.max(5, Math.floor(opts.nOrigins ?? 40));
  const nOrigins = Math.min(wanted, available);
  const spacing = nOrigins > 1 ? (lastOrigin - minTrain) / (nOrigins - 1) : 0;
  const overlapping = spacing < horizon;
  if (overlapping) notes.push('Los orígenes están más juntos que el horizonte: las ventanas se solapan y los aciertos o fallos consecutivos no son independientes. Los contrastes son orientativos.');
  if (nOrigins < 20) notes.push(`Solo caben ${nOrigins} orígenes: con tan pocas pruebas, las coberturas tienen mucho margen de error.`);

  // La curva de anclaje se refiere al futuro: en la validación se sustituye por la opción por defecto.
  const btSpec = structuredClone(spec);
  btSpec.params = null;
  if (btSpec.drift && btSpec.drift.mode === 'curve') {
    btSpec.drift.mode = btSpec.mean === 'ar1' ? 'hist' : 'zero';
    notes.push('El modelo está anclado a una curva; para validar con el pasado se usa la senda central por defecto.');
  }
  const variable = { id: 'bt', symbol: 'X', name: 'X', unit: '', kind: 'historical', model: btSpec };

  const origins = [];
  let params = null;
  let failures = 0;
  for (let k = 0; k < nOrigins; k++) {
    if (shouldCancel()) throw cancelled();
    onProgress({ value: k / nOrigins, label: `Validando: origen ${k + 1} de ${nOrigins}…` });
    await tick();
    const o = Math.round(minTrain + k * spacing);
    const train = { t: t.subarray(0, o + 1), y: y.subarray(0, o + 1), freq };
    let fitted;
    try {
      if (params === null || k % refitEvery === 0) {
        fitted = fitModel(train, btSpec, { withStderr: false });
        params = fitted.params;
      } else {
        fitted = fitModel(train, { ...btSpec, params }, { fixedParams: params, withStderr: false });
      }
    } catch (e) {
      failures++;
      continue;
    }
    const times = Array.from(t.subarray(o + 1, o + 1 + horizon));
    const rv = toRecipeVar({ ...variable, model: { ...btSpec, params: fitted.params } }, fitted, times, { origin: t[o] });
    const recipe = {
      format: 'riesgo-lab/receta', version: 1,
      meta: { project: 'backtest', notes: [] },
      settings: { freq, nSteps: horizon, nPaths, seed: (seed + k * 7919) >>> 0, origin: t[o], times },
      variables: [rv],
      dependence: { mode: 'independent', ids: [rv.id], matrix: null, chol: null, nu: null, hist: null },
    };
    const paths = simulate(recipe, { pathStart: 0, pathCount: nPaths })[rv.id];
    const end = new Float64Array(nPaths);
    let sum = 0;
    for (let p = 0; p < nPaths; p++) { end[p] = paths[p * horizon + horizon - 1]; sum += end[p]; }
    end.sort();
    const realized = y[o + horizon];
    let below = 0;
    let equal = 0;
    for (let p = 0; p < nPaths; p++) { if (end[p] < realized) below++; else if (end[p] === realized) equal++; }
    const pit = (below + 0.5 * equal + 0.5) / (nPaths + 1);
    const bands = {};
    const inside = {};
    for (const L of levels) {
      const lo = quantileSorted(end, (1 - L) / 2);
      const hi = quantileSorted(end, (1 + L) / 2);
      bands[String(L)] = [lo, hi];
      inside[String(L)] = realized >= lo && realized <= hi;
    }
    origins.push({ i: o, t0: t[o], tH: t[o + horizon], last: y[o], realized, median: quantileSorted(end, 0.5), mean: sum / nPaths, pit, bands, inside });
  }
  onProgress({ value: 1, label: 'Validación terminada' });
  if (origins.length < 5) throw new Error('El modelo no se ha podido calibrar en la mayoría de los orígenes: prueba con un modelo más sencillo o con más datos.');
  if (failures > 0) notes.push(`En ${failures} ${failures === 1 ? 'origen' : 'orígenes'} el modelo no se pudo calibrar y se ha omitido.`);

  const m = origins.length;
  const coverage = levels.map((L) => {
    let misses = 0;
    for (const o of origins) if (!o.inside[String(L)]) misses++;
    let kup = null;
    try { kup = kupiecPOF(misses, m, 1 - L); } catch { kup = null; }
    return { nominal: L, empirical: 1 - misses / m, n: m, misses, kupiec: kup ? { stat: kup.stat, pValue: kup.pValue, reject: kup.reject } : null };
  });

  let independence = null;
  const key90 = levels.includes(0.9) ? '0.9' : String(levels[levels.length - 1]);
  try {
    const hits = origins.map((o) => (o.inside[key90] ? 0 : 1));
    if (hits.some((h) => h === 1) && hits.some((h) => h === 0)) {
      const ch = christoffersen(hits);
      const ind = ch.independence || ch;
      independence = { stat: ind.stat, pValue: ind.pValue, reject: !!(ind.reject ?? (ind.pValue < 0.05)) };
    }
  } catch { independence = null; }

  const pit = Float64Array.from(origins.map((o) => o.pit));
  let pitTest = null;
  try {
    const ks = ksTest(pit, (u) => Math.min(1, Math.max(0, u)));
    pitTest = { stat: ks.stat, pValue: ks.pValue, reject: ks.reject };
  } catch { pitTest = null; }

  let err = 0;
  let lvl = 0;
  for (const o of origins) { err += o.realized - o.median; lvl += Math.abs(o.realized); }
  const bias = { meanError: err / m, relative: lvl > 0 ? err / lvl : NaN, tStat: NaN, significant: false };

  // Veredicto: margen de error binomial de cada cobertura. Si las ventanas se solapan, los
  // aciertos consecutivos no son independientes: se usa un número efectivo de pruebas menor.
  const nEff = overlapping && horizon > 0 ? Math.max(3, (m * spacing) / horizon) : m;
  let worst = 0;
  let worstTxt = '';
  for (const c of coverage) {
    const se = Math.sqrt((c.nominal * (1 - c.nominal)) / nEff);
    const zc = (c.empirical - c.nominal) / (se || 1);
    if (Math.abs(zc) > Math.abs(worst)) {
      worst = zc;
      const pct = (x) => `${(x * 100).toFixed(0)} %`;
      worstTxt = `el intervalo del ${pct(c.nominal)} contiene el dato real el ${pct(c.empirical)} de las veces`;
    }
  }
  let verdict;
  if (Math.abs(worst) <= 2) verdict = { level: 'good', text: `Los intervalos simulados aciertan con la frecuencia esperada (${worstTxt}). El modelo habría descrito bien la incertidumbre a ${horizon} pasos en el pasado.` };
  else if (worst < 0) verdict = { level: Math.abs(worst) > 3 ? 'bad' : 'warn', text: `El modelo se queda corto: ${worstTxt}. Sus abanicos habrían sido demasiado estrechos; revisa la volatilidad, las colas o los saltos.` };
  else verdict = { level: Math.abs(worst) > 3 ? 'bad' : 'warn', text: `El modelo exagera la incertidumbre: ${worstTxt}. Sus abanicos habrían sido demasiado anchos; puede sobrar volatilidad o faltar reversión a la media.` };

  // Sesgo: ¿el error medio (observado − mediana simulada) se distingue de cero?
  if (m >= 5) {
    let ss = 0;
    for (const o of origins) { const e = o.realized - o.median - bias.meanError; ss += e * e; }
    const sd = Math.sqrt(ss / (m - 1));
    if (sd > 0) {
      bias.tStat = bias.meanError / (sd / Math.sqrt(nEff));
      bias.significant = Math.abs(bias.tStat) > 2.2;
    }
  }

  // Matices: cosas que la cobertura sola no ve. No cambian el nivel del veredicto, pero
  // acompañan a su texto en la aplicación y en el informe.
  const caveats = [];
  if (pitTest && pitTest.reject && !overlapping) caveats.push('los valores observados no se reparten de manera uniforme dentro de la distribución simulada, así que su forma no encaja del todo');
  if (independence && independence.reject) caveats.push('los fallos del intervalo no llegan salteados sino agrupados en el tiempo, señal de que la volatilidad simulada reacciona tarde');
  if (bias.significant) caveats.push(`hay un sesgo sistemático: los valores observados quedaron por ${bias.meanError > 0 ? 'encima' : 'debajo'} de la mediana simulada`);
  verdict.caveats = caveats;

  return { horizon, nPaths, refitEvery, nOrigins: m, effectiveOrigins: nEff, spacing, overlapping, origins, coverage, independence, pit, pitTest, bias, verdict, notes };
}
