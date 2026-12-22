// Acciones: lo que las pantallas piden hacer. Coordinan el estado (store.js), el motor
// (engine.js → worker) y la plataforma. Las pantallas no llaman al motor directamente.
//
// DATOS
//   addHistoricalVariables(items)           items: [{ series: { t, y, freq, source? }, name, unit?, description?, category?, symbol? }]
//   replaceVariableSeries(variableId, series)
//   addParametricVariable(partial) / addDeterministicVariable(partial)
//   defaultDynamicSpec(overrides) / defaultIidSpec() / defaultDetSpec()
// MODELO (parte 2, más abajo): ensureDiagnostics, applyRecommendation, setModelSpec,
//   fitVariable, fitCandidates, autoModel, runBacktest
// DEPENDENCIA: estimateDependence, setDependence
// SIMULACIÓN: runSimulation, cancelSimulation, computeContributions
// EXPORTAR: exportResults, exportProjectFile, importProjectFile
// EJEMPLO: createExampleProject

import { FREQS } from '../engine/core/time.js';
import {
  addVariable, getSeries, getState, newId, putSeries, updateProject, updateVariable, variableById,
} from './store.js';

// ── Especificaciones por defecto ─────────────────────────────────────────────

/** Modelo dinámico de partida (browniano geométrico) con los cambios que se indiquen. */
export function defaultDynamicSpec(overrides = {}) {
  return {
    family: 'dynamic',
    transform: 'log', seasonality: null, mean: 'rw', vol: 'const', dist: 'normal', jumps: false,
    drift: { mode: 'hist', annual: 0, level: null, curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' } },
    params: null, paramsSource: 'fit', start: null,
    ...overrides,
  };
}

export function defaultIidSpec(dist = 'normal', params = { mu: 0, sigma: 1 }, draw = 'perStep') {
  return { family: 'iid', iid: { dist, params, draw } };
}

export function defaultDetSpec(value = 0) {
  return { family: 'det', det: { points: null, value, interp: 'linear' } };
}

// ── Datos ────────────────────────────────────────────────────────────────────

/**
 * Añade al proyecto una o varias variables con histórico.
 * Devuelve los ids creados. La primera fija la frecuencia del proyecto si aún no la tiene.
 */
export function addHistoricalVariables(items) {
  const ids = [];
  for (const it of items) {
    const s = it.series;
    const seriesId = putSeries({ id: newId('s'), t: s.t, y: s.y, freq: s.freq, source: s.source || it.source || null });
    const id = addVariable({
      name: it.name, symbol: it.symbol, unit: it.unit, description: it.description,
      kind: 'historical', freq: s.freq, seriesId,
      nature: { category: it.category || 'other', canBeNegative: it.canBeNegative ?? null },
      model: null,
    }, {
      decision: {
        scope: 'datos', source: 'usuario',
        title: `Se carga el histórico de «${it.name}»`,
        detail: `${s.y.length} datos, frecuencia ${FREQS[s.freq]?.label || 'sin detectar'}${s.source?.fileName ? `, del archivo ${s.source.fileName}` : ''}.`,
      },
    });
    ids.push(id);
  }
  return ids;
}

/** Sustituye el histórico de una variable (p. ej. tras limpiarlo o remuestrearlo). Invalida su calibración. */
export function replaceVariableSeries(variableId, series, note) {
  const v = variableById(variableId);
  if (!v) return;
  const seriesId = putSeries({ id: newId('s'), t: series.t, y: series.y, freq: series.freq, source: series.source || getSeries(v.seriesId)?.source || null });
  updateVariable(variableId, (x, p) => {
    x.seriesId = seriesId;
    x.freq = series.freq;
    x.fit = null;
    if (x.model && x.model.paramsSource !== 'manual') x.model.params = null;
    if (!p.settings.freq || p.variables.filter((o) => o.freq).length <= 1) p.settings.freq = series.freq;
  }, { decision: { scope: `variable:${variableId}`, title: `Se actualizan los datos de «${v.name}»`, detail: note || `${series.y.length} datos, frecuencia ${FREQS[series.freq]?.label || '—'}.` } });
}

/** Variable sin histórico definida por un modelo con parámetros manuales o una distribución. */
export function addParametricVariable(partial) {
  const freq = partial.freq ?? getState().project.settings.freq;
  return addVariable({
    kind: 'parametric', freq, seriesId: null,
    model: partial.model || defaultIidSpec(),
    ...partial,
  }, { decision: { scope: 'datos', title: `Se define «${partial.name}» por parámetros (sin histórico)`, detail: partial.description || '' } });
}

export function addDeterministicVariable(partial) {
  const freq = partial.freq ?? getState().project.settings.freq;
  return addVariable({
    kind: 'deterministic', freq, seriesId: null,
    model: partial.model || defaultDetSpec(partial.value ?? 0),
    ...partial,
  }, { decision: { scope: 'datos', title: `Se define «${partial.name}» como variable determinista`, detail: partial.description || '' } });
}

/** Cambia la frecuencia de simulación del proyecto. */
export function setProjectFrequency(freq) {
  updateProject((p) => { p.settings.freq = freq; });
}
