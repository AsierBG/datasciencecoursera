// Acciones: lo que las pantallas piden hacer. Coordinan el estado (store.js), el motor
// (engine.js → worker) y la plataforma. Las pantallas no llaman al motor directamente.
//
// DATOS
//   addHistoricalVariables(items) → [id]     items: [{ series: { t, y, freq, source? }, name, unit?, description?, category?, canBeNegative?, symbol? }]
//   replaceVariableSeries(variableId, series, nota?)
//   addParametricVariable(partial) → id      variable sin histórico (modelo dinámico manual o distribución)
//   addDeterministicVariable(partial) → id
//   setProjectFrequency(freq)
// MODELOS
//   ensureDiagnostics(variableId, { force? }) → { diagnostics, recommendation }
//   applyRecommendation(variableId) → FitSummary        adopta la propuesta del consejero y calibra
//   setModelBlock(variableId, block, value, { source?, reason? })   cambia un bloque respetando las restricciones
//   setModelSpec(variableId, spec, { decision? })       sustituye la especificación entera
//   setDrift(variableId, driftPatch, { reason? })
//   fitVariable(variableId) → FitSummary                calibra (o reconstruye los residuos si ya hay parámetros)
//   ensureFitView(variableId) → { summary, view }       residuos y volatilidad para los gráficos
//   fitCandidates(variableId) → [candidatos ordenados]
//   chooseCandidate(variableId, candidate)
//   autoModel(variableId), autoModelAll(onStep?)
//   runBacktest(variableId, opts) → BacktestResult
// DEPENDENCIA
//   estimateDependence({ method?, window? }) → resultado
//   setDependence(patch, { decision? }), setCorrelation(i, j, valor), repairCorrelation(), restoreEstimatedCorrelation()
//   rollingCorrelation(idA, idB, ventana) → { t, rho, z1, z2 }
// TRAYECTORIAS
//   setRequest(patch)                                    nPaths, nSteps, seed, start
//   requestSize() → { values, … }                        tamaño de lo pedido
//   generate() → { recipe, summary, checks }, cancelGenerate()
//   pathsSource() → fuente por trozos para exportar
// ENTREGABLES
//   exportData({ format, layout?, international? }) → { ok, reason? }
//   getPythonScript() → { code, sections }, exportPython(kind: 'zip' | 'txt')
//   getReport({ executiveSummary? }) → ReportModel, exportReport(kind: 'html' | 'md')
//   exportPackage() → { ok, reason? }
//   exportProjectFile(), importProjectFile(file)
// EJEMPLO
//   createExampleProject(onStep?)

import { FREQS, nextTime } from '../engine/core/time.js';
import { nearestCorr } from '../engine/core/linalg.js';
import { adviceSnapshot, specName } from '../engine/advisor.js';
import { call } from './engine.js';
import {
  addVariable, dataKey, dependenceKey, generationKey, getSeries, getState, isModelled, newId, putSeries,
  setBusy, setRuntime, setRuntimeItem, shockVariables, updateProject, updateVariable, variableById, variableKey,
} from './store.js';
import { saveFile } from './platform.js';
import { adoptProject, createProject } from './storage.js';
import { toast } from './components.js';

// ── Especificaciones por defecto ─────────────────────────────────────────────

/** Modelo dinámico de partida (browniano geométrico sin tendencia) con los cambios que se indiquen. */
export function defaultDynamicSpec(overrides = {}) {
  return {
    family: 'dynamic',
    transform: 'log', seasonality: null, mean: 'rw', vol: 'const', dist: 'normal', jumps: false,
    drift: { mode: 'zero', annual: 0, level: null, curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' } },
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

const BLOCK_LABELS = { transform: 'Transformación', seasonality: 'Estacionalidad', mean: 'Media', vol: 'Volatilidad', dist: 'Innovaciones', jumps: 'Saltos', drift: 'Senda central' };

function slug(text) {
  return String(text || 'proyecto').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'proyecto';
}

// ── Datos ────────────────────────────────────────────────────────────────────

/** Añade al proyecto una o varias variables con histórico. Devuelve los ids creados. */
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
        scope: 'datos', key: 'carga', source: 'usuario',
        title: `Se carga el histórico de «${it.name}»`,
        detail: `${s.y.length} datos, frecuencia ${FREQS[s.freq]?.label?.toLowerCase() || 'sin detectar'}${s.source?.fileName ? `, del archivo ${s.source.fileName}` : ''}.`,
      },
    });
    ids.push(id);
  }
  return ids;
}

/** Sustituye el histórico de una variable (tras recortarlo, limpiarlo o remuestrearlo). Invalida su calibración. */
export function replaceVariableSeries(variableId, series, note) {
  const v = variableById(variableId);
  if (!v) return;
  const seriesId = putSeries({ id: newId('s'), t: series.t, y: series.y, freq: series.freq, source: series.source || getSeries(v.seriesId)?.source || null });
  updateVariable(variableId, (x, p) => {
    x.seriesId = seriesId;
    x.freq = series.freq;
    x.fit = null;
    x.advice = null;
    if (x.model && x.model.paramsSource !== 'manual') x.model.params = null;
    const others = p.variables.filter((o) => o.id !== x.id && o.freq);
    if (!p.settings.freq || others.length === 0) p.settings.freq = series.freq;
  }, { decision: { scope: `variable:${variableId}`, key: 'datos', title: `Se actualizan los datos de «${v.name}»`, detail: note || `${series.y.length} datos, frecuencia ${FREQS[series.freq]?.label?.toLowerCase() || '—'}.` } });
}

/** Variable sin histórico: modelo dinámico con parámetros manuales o una distribución. */
export function addParametricVariable(partial) {
  const freq = partial.freq ?? getState().project.settings.freq;
  return addVariable({
    ...partial, kind: 'parametric', freq, seriesId: null,
    model: partial.model || defaultIidSpec(),
  }, { decision: { scope: 'datos', key: 'carga', title: `Se define «${partial.name}» por parámetros, sin histórico`, detail: partial.description || '' } });
}

export function addDeterministicVariable(partial) {
  const freq = partial.freq ?? getState().project.settings.freq;
  return addVariable({
    ...partial, kind: 'deterministic', freq, seriesId: null,
    model: partial.model || defaultDetSpec(partial.value ?? 0),
  }, { decision: { scope: 'datos', key: 'carga', title: `Se define «${partial.name}» como variable determinista`, detail: partial.description || '' } });
}

export function setProjectFrequency(freq) {
  updateProject((p) => { p.settings.freq = freq; });
}

// ── Motor: sincronización de históricos ──────────────────────────────────────

const sentSeries = new Set();

async function syncSeries(seriesId) {
  if (!seriesId || sentSeries.has(seriesId)) return;
  const s = getSeries(seriesId);
  if (!s) throw new Error('Falta el histórico de la variable.');
  await call('setSeries', { id: seriesId, t: s.t, y: s.y, freq: s.freq });
  sentSeries.add(seriesId);
}

function metaOf(v) {
  return { name: v.name, unit: v.unit, nature: v.nature, kind: v.kind, description: v.description };
}

/** Lo que el motor necesita saber de una variable para calibrarla o simularla. */
function enginePayload(v) {
  const s = getSeries(v.seriesId);
  return {
    id: v.id, name: v.name, symbol: v.symbol, unit: v.unit, kind: v.kind, freq: v.freq || getState().project.settings.freq,
    seriesId: v.seriesId, spec: v.model, key: `${variableKey(v)}|${JSON.stringify(v.model?.params || null)}`,
    lastT: s ? s.t[s.t.length - 1] : null,
  };
}

// ── Diagnóstico y recomendación ──────────────────────────────────────────────

function diagKey(v) { return `${dataKey(v)}|${v.nature?.category}|${v.nature?.canBeNegative}`; }

export async function ensureDiagnostics(variableId, { force = false } = {}) {
  const v = variableById(variableId);
  if (!v || v.kind !== 'historical' || !v.seriesId) return null;
  const key = diagKey(v);
  const rt = getState().runtime;
  if (!force && rt.diagnostics[variableId]?.key === key && rt.recommendations[variableId]?.key === key) {
    return { diagnostics: rt.diagnostics[variableId].value, recommendation: rt.recommendations[variableId].value };
  }
  setBusy(`diag:${variableId}`, { label: 'Analizando el histórico…' });
  try {
    await syncSeries(v.seriesId);
    const out = await call('diagnose', { seriesId: v.seriesId, meta: metaOf(v) });
    setRuntimeItem('diagnostics', variableId, { key, value: out.diagnostics });
    setRuntimeItem('recommendations', variableId, { key, value: out.recommendation });
    const snap = adviceSnapshot(out.recommendation, Date.now());
    const cur = variableById(variableId);
    if (cur && (!cur.advice || cur.advice.name !== snap.name || JSON.stringify(cur.advice.steps.map((s) => s.choice)) !== JSON.stringify(snap.steps.map((s) => s.choice)))) {
      updateVariable(variableId, (x) => { x.advice = snap; });
    }
    return out;
  } finally {
    setBusy(`diag:${variableId}`, null);
  }
}

// ── Modelo ───────────────────────────────────────────────────────────────────

function clearFit(x) {
  x.fit = null;
  if (x.model && x.model.paramsSource !== 'manual') x.model.params = null;
}

/** Sustituye la especificación completa de una variable. */
export function setModelSpec(variableId, spec, { decision } = {}) {
  updateVariable(variableId, (x) => {
    x.model = structuredClone(spec);
    if (x.model.family === 'dynamic' && x.model.paramsSource !== 'manual' && !spec.params) x.fit = null;
    if (x.model.family !== 'dynamic') x.fit = null;
  }, { decision });
}

/**
 * Cambia un bloque del modelo dinámico respetando las restricciones de la aplicación:
 * la estacionalidad exige reversión a la media, y los saltos exigen volatilidad constante e
 * innovaciones normales.
 * Devuelve la lista de ajustes automáticos hechos (frases para mostrar al usuario).
 */
export function setModelBlock(variableId, block, value, { source = 'usuario', reason = '', label } = {}) {
  const v = variableById(variableId);
  if (!v) return [];
  const notes = [];
  if (block === 'transform' && value === 'log') {
    const s = getSeries(v.seriesId);
    if (s && s.y.some((y) => !(y > 0))) throw new Error('La serie tiene valores cero o negativos: no se puede modelizar en logaritmos.');
  }
  updateVariable(variableId, (x) => {
    if (!x.model || x.model.family !== 'dynamic') x.model = defaultDynamicSpec();
    const m = x.model;
    if (block === 'seasonality') {
      m.seasonality = value ? { components: [], trend: false, interactHodDow: false, ...value } : null;
      if (m.seasonality && m.mean !== 'ar1') { m.mean = 'ar1'; if (m.drift.mode === 'zero') m.drift.mode = 'hist'; notes.push('La estacionalidad necesita un nivel al que volver: la media pasa a reversión a la media.'); }
    } else if (block === 'mean') {
      m.mean = value;
      if (value === 'rw' && m.seasonality) { m.seasonality = null; notes.push('Con paseo aleatorio no hay nivel alrededor del cual colocar la estacionalidad: se desactiva.'); }
      if (value === 'rw' && m.drift.mode === 'hist') m.drift.mode = 'zero';
      if (value === 'ar1' && m.drift.mode === 'zero') m.drift.mode = 'hist';
    } else if (block === 'vol') {
      m.vol = value;
      if (value !== 'const' && m.jumps) { m.jumps = false; notes.push('Los saltos solo se combinan con volatilidad constante: se desactivan.'); }
    } else if (block === 'jumps') {
      m.jumps = !!value;
      if (m.jumps && m.vol !== 'const') { m.vol = 'const'; notes.push('Los saltos solo se combinan con volatilidad constante: la volatilidad pasa a constante.'); }
      if (m.jumps && m.dist !== 'normal') { m.dist = 'normal'; notes.push('Con saltos, las colas gruesas las aportan los propios saltos: las innovaciones pasan a normales.'); }
    } else if (block === 'dist') {
      m.dist = value;
      if (value !== 'normal' && m.jumps) { m.jumps = false; notes.push('Los saltos solo se combinan con innovaciones normales: se desactivan.'); }
    } else if (block === 'transform') {
      m.transform = value;
    }
    m.paramsSource = x.kind === 'historical' ? 'fit' : m.paramsSource;
    clearFit(x);
  }, {
    decision: {
      scope: `variable:${variableId}`, key: block, choice: typeof value === 'object' ? JSON.stringify(value) : String(value), source,
      title: `«${v.name}» · ${BLOCK_LABELS[block] || block}: ${label || (typeof value === 'object' && value ? (value.components || []).join('+') || 'sí' : String(value))}`,
      detail: [reason, ...notes].filter(Boolean).join(' '),
    },
  });
  return notes;
}

/** Cambia la senda central (deriva, nivel manual o curva). No invalida la calibración. */
const driftLabel = (mode, model) => ({
  hist: model && model.mean === 'ar1' ? 'nivel de largo plazo histórico' : 'deriva histórica',
  zero: 'sin tendencia', manual: 'fijada a mano', curve: 'anclada a una curva',
}[mode] || mode);

export function setDrift(variableId, patch, { reason = '', source = 'usuario' } = {}) {
  const v = variableById(variableId);
  if (!v) return;
  updateVariable(variableId, (x) => {
    if (!x.model || x.model.family !== 'dynamic') return;
    x.model.drift = { ...x.model.drift, ...patch, curve: { ...x.model.drift.curve, ...(patch.curve || {}) } };
  }, patch.mode ? { decision: { scope: `variable:${variableId}`, key: 'drift', choice: patch.mode, source, title: `«${v.name}» · Senda central: ${driftLabel(patch.mode, v.model)}`, detail: reason } } : undefined);
}

/** Guarda la justificación escrita por el usuario para un bloque (va al informe). */
export function setBlockNote(variableId, block, text) {
  updateVariable(variableId, (x) => { x.notes = { ...(x.notes || {}), [block]: text }; });
}

function specForEstimation(m) {
  const spec = structuredClone(m);
  if (spec.paramsSource !== 'manual') spec.params = null;
  return spec;
}

/** Calibra el modelo de una variable por máxima verosimilitud (o lo construye si es manual). */
export async function fitVariable(variableId) {
  const v = variableById(variableId);
  if (!v || !v.model) throw new Error('La variable no tiene modelo que calibrar.');
  if (v.model.family !== 'dynamic') return null;
  setBusy(`fit:${variableId}`, { label: 'Calibrando el modelo…' });
  try {
    let out;
    if (v.kind === 'historical') {
      await syncSeries(v.seriesId);
      out = await call('fit', { variableId, seriesId: v.seriesId, spec: specForEstimation(v.model), key: null });
    } else {
      out = await call('manual', { variableId, spec: v.model, freq: v.freq || getState().project.settings.freq, lastT: null, lastValue: v.model.start?.value, key: null });
    }
    updateVariable(variableId, (x) => {
      x.fit = out.summary;
      if (x.model.paramsSource !== 'manual') x.model.params = out.summary.params;
    });
    const nv = variableById(variableId);
    setRuntimeItem('fits', variableId, { key: variableKey(nv), value: { summary: out.summary, view: out.view || null } });
    return out.summary;
  } finally {
    setBusy(`fit:${variableId}`, null);
  }
}

/** Residuos, volatilidad condicional y demás arrays del ajuste (para los gráficos de validación). */
export async function ensureFitView(variableId) {
  const v = variableById(variableId);
  if (!v || !v.model || v.model.family !== 'dynamic' || v.kind !== 'historical') return null;
  const key = variableKey(v);
  const cur = getState().runtime.fits[variableId];
  if (cur && cur.key === key && cur.value.view) return cur.value;
  if (!v.model.params) return null;
  await syncSeries(v.seriesId);
  const out = await call('fit', { variableId, seriesId: v.seriesId, spec: v.model, fixedParams: v.model.params, key: null });
  const value = { summary: out.summary, view: out.view };
  setRuntimeItem('fits', variableId, { key, value });
  return value;
}

const blocksKey = (m) => JSON.stringify([m.transform, m.seasonality, m.mean, m.vol, m.dist, m.jumps]);

/**
 * Adopta la propuesta del consejero y calibra. Red de seguridad: si la propuesta no se
 * puede calibrar con garantías (el optimizador no converge o un parámetro queda pegado a
 * su límite), se calibran los modelos comparables y se adopta el de mejor BIC entre los
 * que sí convergen. El cambio queda anotado en el registro de decisiones y en
 * `variable.advice.fallback = { from, to, reason }`.
 */
export async function applyRecommendation(variableId) {
  const v = variableById(variableId);
  const out = await ensureDiagnostics(variableId);
  if (!out) throw new Error('No hay diagnóstico para esta variable.');
  const rec = out.recommendation;
  setModelSpec(variableId, rec.primary.spec, {
    decision: {
      scope: `variable:${variableId}`, key: 'modelo', choice: rec.primary.presetId || 'custom', source: 'consejero',
      title: `«${v.name}» · Se adopta la propuesta del consejero: ${rec.primary.name}`,
      detail: rec.steps.map((s) => `${BLOCK_LABELS[s.decision] || s.decision}: ${s.label}.`).join(' '),
    },
  });
  const summary = await fitVariable(variableId);
  if (!summary || summary.converged !== false) return summary;
  let list = [];
  try { list = await fitCandidates(variableId); } catch { list = []; }
  // EWMA solo como último recurso: a horizontes largos su volatilidad simulada tiende a apagarse.
  const usable = list.filter((c) => c.summary && c.summary.converged !== false);
  const best = usable.find((c) => c.spec.vol !== 'ewma') || usable[0];
  if (!best || blocksKey(best.spec) === blocksKey(rec.primary.spec)) return summary;
  const reason = summary.message || 'la calibración no ha convergido';
  updateVariable(variableId, (x) => {
    x.model = structuredClone(best.spec);
    x.model.drift = structuredClone(rec.primary.spec.drift);
    x.model.params = best.summary.params;
    x.model.paramsSource = 'fit';
    x.fit = best.summary;
    if (x.advice) x.advice.fallback = { from: rec.primary.name, to: best.name, reason };
  }, {
    decision: {
      scope: `variable:${variableId}`, key: 'modelo', choice: best.presetId || 'custom', source: 'consejero',
      title: `«${v.name}» · La propuesta inicial no se pudo calibrar con garantías; se adopta ${best.name}`,
      detail: `${rec.primary.name}: ${reason} Entre los modelos comparables que sí convergen, ${best.name} es el de mejor BIC.`,
    },
  });
  setRuntimeItem('fits', variableId, null);
  toast(`${v.name}: la propuesta inicial no calibraba bien y se ha adoptado ${best.name}. Tienes el porqué en la pestaña Modelo.`);
  return best.summary;
}

/** Calibra los modelos candidatos para compararlos. */
export async function fitCandidates(variableId) {
  const v = variableById(variableId);
  if (!v || v.kind !== 'historical') return [];
  const key = diagKey(v);
  setBusy(`cand:${variableId}`, { label: 'Calibrando los modelos candidatos…', progress: 0 });
  try {
    await syncSeries(v.seriesId);
    const dg = getState().runtime.diagnostics[variableId]?.value || null;
    const extra = v.model && v.model.family === 'dynamic' ? [{ name: `${specName(v.model)} (el actual)`, spec: specForEstimation(v.model) }] : [];
    const list = await call('fitCandidates', { seriesId: v.seriesId, meta: metaOf(v), diagnostics: null, extra }, {
      onProgress: (p) => setBusy(`cand:${variableId}`, { label: p.label || 'Calibrando…', progress: p.value }),
    });
    void dg;
    setRuntimeItem('candidates', variableId, { key, value: list });
    return list;
  } finally {
    setBusy(`cand:${variableId}`, null);
  }
}

/** Adopta uno de los candidatos ya calibrados. */
export function chooseCandidate(variableId, candidate) {
  const v = variableById(variableId);
  if (!v || !candidate || !candidate.summary) return;
  const prevDrift = v.model?.family === 'dynamic' ? v.model.drift : null;
  updateVariable(variableId, (x) => {
    x.model = structuredClone(candidate.spec);
    if (prevDrift && prevDrift.mode === 'curve') x.model.drift = structuredClone(prevDrift);
    x.model.params = candidate.summary.params;
    x.model.paramsSource = 'fit';
    x.fit = candidate.summary;
  }, {
    decision: {
      scope: `variable:${variableId}`, key: 'modelo', choice: candidate.presetId || 'custom', source: 'usuario',
      title: `«${v.name}» · Se elige el modelo ${candidate.name}`,
      detail: `Elegido tras comparar candidatos (BIC ${Number.isFinite(candidate.summary.bic) ? candidate.summary.bic.toFixed(1).replace('.', ',') : '—'}${candidate.deltaBic ? `, a ${candidate.deltaBic.toFixed(1).replace('.', ',')} del mejor` : ', el mejor'}).`,
    },
  });
  setRuntimeItem('fits', variableId, null);
}

/** Diagnóstico → propuesta del consejero → calibración, de una vez. */
export async function autoModel(variableId) {
  const v = variableById(variableId);
  if (!v) return null;
  if (v.kind !== 'historical') return v.model && v.model.family === 'dynamic' ? fitVariable(variableId) : null;
  return applyRecommendation(variableId);
}

export async function autoModelAll(onStep) {
  const vars = getState().project.variables;
  for (let i = 0; i < vars.length; i++) {
    const v = vars[i];
    if (isModelled(v)) continue;
    if (onStep) onStep(`Modelizando ${v.name} (${i + 1} de ${vars.length})…`);
    await autoModel(v.id);
  }
}

export async function runBacktest(variableId, opts = {}) {
  const v = variableById(variableId);
  if (!v || v.kind !== 'historical' || !v.model) throw new Error('Hace falta un histórico y un modelo para validar.');
  setBusy(`bt:${variableId}`, { label: 'Validando fuera de muestra…', progress: 0 });
  try {
    await syncSeries(v.seriesId);
    const res = await call('backtest', { seriesId: v.seriesId, spec: specForEstimation(v.model), opts }, {
      onProgress: (p) => setBusy(`bt:${variableId}`, { label: p.label || 'Validando fuera de muestra…', progress: p.value }),
    });
    setRuntimeItem('backtests', variableId, { key: `${variableKey(v)}|${JSON.stringify(opts)}`, value: res });
    return res;
  } finally {
    setBusy(`bt:${variableId}`, null);
  }
}

// ── Dependencia ──────────────────────────────────────────────────────────────

/** Estima la correlación de los shocks con los residuos de los modelos calibrados. */
export async function estimateDependence({ method, window = null } = {}) {
  const p = getState().project;
  const m = method || p.dependence.method;
  const vars = shockVariables(p).filter((v) => v.kind === 'historical' && v.model?.family === 'dynamic' && v.model.params);
  setBusy('dependence', { label: 'Estimando la dependencia…' });
  try {
    for (const v of vars) await syncSeries(v.seriesId);
    const res = await call('dependence', { variables: vars.map(enginePayload), method: m, window });
    const est = res.estimate;
    updateProject((d) => {
      const dep = d.dependence;
      dep.method = m;
      if (est) {
        const pos = new Map(est.ids.map((id, i) => [id, i]));
        const full = dep.order.map((a, i) => dep.order.map((b, j) => {
          if (i === j) return 1;
          const ia = pos.get(a);
          const ib = pos.get(b);
          return ia !== undefined && ib !== undefined ? est.matrix[ia][ib] : 0;
        }));
        dep.estimated = {
          matrix: full, nObs: est.nObs, method: m, at: Date.now(), ids: est.ids,
          tCopula: res.tCopula ? { nu: res.tCopula.nu, logLik: res.tCopula.logLik, logLikGaussian: res.tCopula.logLikGaussian, prefersT: !!res.tCopula.prefersT } : null,
          tail: (res.tail || []).map((t) => ({ a: est.ids[t.i], b: est.ids[t.j], lower: t.lower, upper: t.upper, gaussianExpected: t.gaussianExpected,
            zLower: t.zLower ?? null, zUpper: t.zUpper ?? null, reliable: t.reliable !== false })),
        };
        if (!dep.manual) dep.matrix = full.map((r) => r.slice());
      }
    }, est ? {
      decision: { scope: 'dependencia', key: 'estimacion', choice: m, source: 'usuario',
        title: `Se estima la correlación de los shocks (${m})`, detail: `${est.nObs} observaciones comunes entre ${est.ids.length} variables.` },
    } : undefined);
    setRuntime('dependence', { key: dependenceKey(getState().project), value: res });
    return res;
  } finally {
    setBusy('dependence', null);
  }
}

export function setDependence(patch, { decision } = {}) {
  updateProject((p) => { Object.assign(p.dependence, patch); }, { decision });
}

/** Edita a mano una correlación (la matriz pasa a ser manual). */
export function setCorrelation(i, j, value) {
  updateProject((p) => {
    const m = p.dependence.matrix;
    if (!m[i] || !m[j] || i === j) return;
    const x = Math.max(-0.999, Math.min(0.999, value));
    m[i][j] = x;
    m[j][i] = x;
    p.dependence.manual = true;
  });
}

/** Sustituye la matriz por la matriz de correlación válida más cercana. */
export function repairCorrelation() {
  const m = getState().project.dependence.matrix;
  if (m.length < 2) return null;
  const res = nearestCorr(m);
  if (res.changed) {
    updateProject((p) => { p.dependence.matrix = res.matrix.map((r) => r.slice()); }, {
      decision: { scope: 'dependencia', key: 'reparacion', source: 'usuario', title: 'Se repara la matriz de correlaciones',
        detail: 'La matriz introducida no era semidefinida positiva; se sustituye por la matriz de correlación válida más cercana.' },
    });
  }
  return res;
}

export function restoreEstimatedCorrelation() {
  updateProject((p) => {
    if (p.dependence.estimated && p.dependence.estimated.matrix.length === p.dependence.order.length) {
      p.dependence.matrix = p.dependence.estimated.matrix.map((r) => r.slice());
      p.dependence.manual = false;
    }
  });
}

export async function rollingCorrelation(idA, idB, window) {
  return call('rollingCorr', { a: idA, b: idB, window });
}

// ── Trayectorias ─────────────────────────────────────────────────────────────

export function setRequest(patch) {
  updateProject((p) => { p.settings = { ...p.settings, ...patch, start: { ...p.settings.start, ...(patch.start || {}) } }; });
}

/** Tamaño de la petición actual: valores = trayectorias × puntos × variables. */
export function requestSize(project = getState().project) {
  const nVars = project.variables.length;
  const values = project.settings.nPaths * project.settings.nSteps * nVars;
  return { nPaths: project.settings.nPaths, nSteps: project.settings.nSteps, nVars, values };
}

/** Último instante con dato entre los históricos del proyecto (o null). */
export function lastHistoryTime(project = getState().project) {
  let last = null;
  for (const v of project.variables) {
    const s = getSeries(v.seriesId);
    if (s && s.t.length) last = last === null ? s.t[s.t.length - 1] : Math.max(last, s.t[s.t.length - 1]);
  }
  return last;
}

let generateCtl = null;

export function cancelGenerate() {
  if (generateCtl) generateCtl.abort();
}

/** Construye la receta y genera las trayectorias pedidas. */
export async function generate() {
  const p = getState().project;
  if (!p.variables.length) throw new Error('No hay variables. Carga algún histórico en la pantalla Datos.');
  const missing = p.variables.filter((v) => !isModelled(v));
  if (missing.length) throw new Error(`${missing.length === 1 ? 'Falta' : 'Faltan'} por modelizar: ${missing.map((v) => v.name).join(', ')}.`);
  if (!p.settings.freq) throw new Error('El proyecto no tiene frecuencia. Indícala en la pantalla Datos.');
  const key = generationKey(p);
  // Sin históricos no hay "último dato": se empieza hoy (a medianoche) salvo que se indique otra fecha.
  const project = structuredClone(p);
  const last = lastHistoryTime(p);
  if (project.settings.start.mode !== 'date' || !Number.isFinite(project.settings.start.date)) {
    if (last === null) {
      const now = new Date();
      project.settings.start = { mode: 'date', date: Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) };
    } else {
      project.settings.start = { mode: 'afterHistory', date: null };
    }
  }
  generateCtl = new AbortController();
  setBusy('generate', { label: 'Preparando…', progress: 0 });
  try {
    for (const v of p.variables) await syncSeries(v.seriesId);
    const out = await call('generate', { project, variables: p.variables.map(enginePayload) }, {
      signal: generateCtl.signal,
      onProgress: (pr) => setBusy('generate', { label: pr.label || 'Generando trayectorias…', progress: pr.value }),
    });
    setRuntime('generation', { key, value: out });
    return out;
  } finally {
    setBusy('generate', null);
    generateCtl = null;
  }
}

/** La generación vigente (o null si no hay o está desactualizada). */
export function currentGeneration(s = getState()) {
  const g = s.runtime.generation;
  return g && s.project && g.key === generationKey(s.project) ? g.value : null;
}

/** Fuente de trayectorias por trozos para los exportadores de io/export.js. */
export function pathsSource() {
  const gen = currentGeneration();
  if (!gen) throw new Error('Genera primero las trayectorias en la pantalla Trayectorias.');
  const { recipe } = gen;
  return {
    nPaths: recipe.settings.nPaths,
    nSteps: recipe.settings.nSteps,
    times: Float64Array.from(recipe.settings.times),
    freq: recipe.settings.freq,
    variables: recipe.variables.map((v) => ({ id: v.id, symbol: v.symbol, name: v.name, unit: v.unit })),
    getChunk: async (pathStart, count) => {
      try {
        return await call('pathsChunk', { pathStart, count });
      } catch (e) {
        // El motor puede haber perdido la receta (p. ej. si se reinició): se la reenviamos una vez.
        await call('setRecipe', { recipe });
        return call('pathsChunk', { pathStart, count });
      }
    },
  };
}

// ── Entregables ──────────────────────────────────────────────────────────────

function fileBase() {
  return slug(getState().project.name);
}

function summarySheets(gen) {
  const { recipe, summary } = gen;
  const sheets = [];
  const times = recipe.settings.times;
  for (const v of recipe.variables) {
    const sv = summary.variables[v.id];
    if (!sv) continue;
    const columns = [
      { header: 'paso', values: times.map((_, k) => k + 1), type: 'number' },
      { header: 'fecha', values: times, type: 'date', freq: recipe.settings.freq },
      { header: 'media', values: Array.from(sv.mean), type: 'number' },
      ...sv.bands.p.map((q, i) => ({ header: `P${q}`, values: Array.from(sv.bands.values[i]), type: 'number' })),
    ];
    sheets.push({ name: `Resumen ${v.symbol}`.slice(0, 31), columns, position: 'end' });
  }
  const s = recipe.settings;
  sheets.unshift({
    name: 'Léeme',
    columns: [
      { header: 'Dato', type: 'text', values: ['Proyecto', 'Trayectorias', 'Puntos por trayectoria', 'Frecuencia', 'Semilla', 'Variables', 'Disposición', 'Generado con'] },
      { header: 'Valor', type: 'text', values: [recipe.meta.project || '', String(s.nPaths), String(s.nSteps), FREQS[s.freq]?.label || s.freq, String(s.seed),
        recipe.variables.map((v) => `${v.symbol}${v.unit ? ` (${v.unit})` : ''}`).join(', '),
        'Una hoja por variable: cada fila es un punto en el tiempo y cada columna una trayectoria (t1, t2…).', 'Laboratorio de trayectorias'] },
    ],
  });
  return sheets;
}

/** Descarga las trayectorias. format: 'csv' | 'xlsx' | 'json'; layout: 'long' | 'wide'. */
export async function exportData({ format, layout = 'long', international = false } = {}) {
  const gen = currentGeneration();
  if (!gen) return { ok: false, reason: 'Genera primero las trayectorias en la pantalla Trayectorias.' };
  const io = await import('../io/export.js');
  const source = pathsSource();
  const base = fileBase();
  const onProgress = (pr) => setBusy('export', { label: 'Preparando el archivo…', progress: typeof pr === 'number' ? pr : pr?.value });
  setBusy('export', { label: 'Preparando el archivo…', progress: 0 });
  try {
    const csvOpts = international ? { delimiter: ',', decimal: '.' } : { delimiter: ';', decimal: ',' };
    if (format === 'csv' && layout === 'long') {
      const blob = await io.pathsToCsv(source, { layout: 'long', ...csvOpts, onProgress });
      return await saveFile({ filename: `${base}_trayectorias_largo.csv`, data: blob });
    }
    if (format === 'csv') {
      const files = await io.pathsToCsv(source, { layout: 'wide', ...csvOpts, onProgress });
      const zip = await io.zipFiles(files.map((f) => ({ name: f.name, data: f.blob })));
      return await saveFile({ filename: `${base}_trayectorias_ancho.zip`, data: zip });
    }
    if (format === 'xlsx') {
      const blob = await io.pathsToXlsx(source, { layout: 'wide', extraSheets: summarySheets(gen), onProgress });
      return await saveFile({ filename: `${base}_trayectorias.xlsx`, data: blob });
    }
    if (format === 'json') {
      const blob = await io.pathsToJson(source, { meta: { ...gen.recipe.meta, settings: { ...gen.recipe.settings, times: undefined } }, onProgress });
      return await saveFile({ filename: `${base}_trayectorias.json`, data: blob });
    }
    return { ok: false, reason: 'Formato desconocido.' };
  } catch (e) {
    return { ok: false, reason: e.message || 'No se ha podido preparar el archivo.' };
  } finally {
    setBusy('export', null);
  }
}

const pyCache = {};
async function pythonText(name) {
  if (pyCache[name] === undefined) {
    const res = await fetch(`./python/${name}`);
    pyCache[name] = res.ok ? await res.text() : null;
  }
  return pyCache[name];
}

/** El script Python de la generación vigente: { code, sections }. */
export async function getPythonScript() {
  const gen = currentGeneration();
  if (!gen) throw new Error('Genera primero las trayectorias en la pantalla Trayectorias.');
  const [{ buildPythonScript }, nucleo, calibracion] = await Promise.all([
    import('../engine/pycode.js'), pythonText('nucleo.py'), pythonText('calibracion.py'),
  ]);
  if (!nucleo) throw new Error('No se ha podido cargar el código Python de la aplicación.');
  return buildPythonScript(gen.recipe, { nucleo, calibracion, embedRecipe: true });
}

function historiesForExport() {
  const p = getState().project;
  return p.variables.filter((v) => getSeries(v.seriesId)).map((v) => ({ symbol: v.symbol, t: getSeries(v.seriesId).t, y: getSeries(v.seriesId).y }));
}

function readmeText(gen, files) {
  const s = gen.recipe.settings;
  return [
    `LABORATORIO DE TRAYECTORIAS — ${gen.recipe.meta.project || ''}`,
    '',
    `Contenido: ${s.nPaths} trayectorias de ${s.nSteps} puntos (frecuencia ${FREQS[s.freq]?.label?.toLowerCase() || s.freq}) de ${gen.recipe.variables.length} variables. Semilla ${s.seed}.`,
    '',
    'Archivos:',
    ...files.map((f) => `  ${f[0]} — ${f[1]}`),
    '',
    'Para reproducir las trayectorias con Python (3.9 o posterior, con numpy y scipy):',
    '  python trayectorias.py --salida trayectorias.csv',
    'El script da las mismas cifras que la aplicación con la misma receta y la misma semilla.',
    'Puedes pedir otro número de trayectorias (--trayectorias) u otra semilla (--semilla).',
    '',
  ].join('\n');
}

/** Descarga el script: dentro de un .zip (con la receta) o como texto. */
export async function exportPython(kind = 'zip') {
  try {
    const gen = currentGeneration();
    const { code } = await getPythonScript();
    const base = fileBase();
    if (kind === 'txt') return await saveFile({ filename: `${base}_trayectorias_py.txt`, data: code });
    const io = await import('../io/export.js');
    const files = [
      ['trayectorias.py', 'script que genera las trayectorias (lleva la receta dentro).'],
      ['receta.json', 'la receta: parámetros calibrados, dependencia, senda central y configuración.'],
      ['datos/historicos.csv', 'los históricos de partida (para recalibrar con el propio script).'],
    ];
    const zip = await io.zipFiles([
      { name: 'trayectorias.py', data: code },
      { name: 'receta.json', data: JSON.stringify(gen.recipe, null, 1) },
      { name: 'datos/historicos.csv', data: io.historiesToCsv(historiesForExport()) },
      { name: 'LEEME.txt', data: readmeText(gen, files) },
    ]);
    return await saveFile({ filename: `${base}_codigo_python.zip`, data: zip });
  } catch (e) {
    return { ok: false, reason: e.message || 'No se ha podido preparar el código.' };
  }
}

/** Construye el informe metodológico de la generación vigente (o del estado actual si no hay). */
export async function getReport({ executiveSummary = null } = {}) {
  const s = getState();
  const p = s.project;
  const { buildReport } = await import('../engine/report.js');
  const gen = currentGeneration(s);
  const diagnostics = {};
  const fits = {};
  const backtests = {};
  const series = {};
  for (const v of p.variables) {
    if (v.kind === 'historical' && v.seriesId) {
      try { const d = await ensureDiagnostics(v.id); if (d) diagnostics[v.id] = d.diagnostics; } catch { /* sin diagnóstico */ }
      const ser = getSeries(v.seriesId);
      if (ser) series[v.id] = ser;
    }
    if (v.fit) fits[v.id] = v.fit;
    const bt = getState().runtime.backtests[v.id];
    if (bt) backtests[v.id] = bt.value;
  }
  return buildReport({
    project: getState().project, series, fits, diagnostics, backtests,
    recipe: gen ? gen.recipe : null, summary: gen ? gen.summary : null, checks: gen ? gen.checks : null,
    dependence: getState().runtime.dependence?.value || null,
    executiveSummary, generatedAt: Date.now(), utcOffsetMinutes: -new Date().getTimezoneOffset(),
  });
}

/** Figuras del informe (abanicos y matriz de correlación) como imágenes. */
async function reportFigures(gen) {
  const figures = {};
  if (!gen) return figures;
  try {
    const charts = await import('./charts.js');
    const p = getState().project;
    const times = Float64Array.from(gen.recipe.settings.times);
    for (const v of gen.recipe.variables) {
      const sv = gen.summary.variables[v.id];
      if (!sv) continue;
      const ser = getSeries(variableById(v.id)?.seriesId);
      const nh = ser ? Math.min(ser.y.length, Math.max(30, times.length)) : 0;
      figures[`fan:${v.id}`] = await charts.chartToDataUrl(charts.FanChart, {
        times, bands: sv.bands, mean: sv.mean, central: sv.center, freq: gen.recipe.settings.freq, unit: v.unit,
        history: ser ? { t: ser.t.slice(ser.t.length - nh), y: ser.y.slice(ser.y.length - nh) } : null,
        title: `${v.name}${v.unit ? ` (${v.unit})` : ''}`,
      }, { width: 900, height: 380, theme: 'light' });
    }
    const d = p.dependence;
    if (d.order.length >= 2 && d.mode !== 'independent') {
      figures.correlation = await charts.chartToDataUrl(charts.Heatmap, {
        labels: d.order.map((id) => variableById(id)?.symbol || id), matrix: d.matrix, title: 'Correlación de los shocks',
      }, { width: 620, height: 420, theme: 'light' });
    }
  } catch (e) {
    console.warn('No se han podido generar las figuras del informe', e);
  }
  return figures;
}

function mathToHtml(tex, block) {
  const k = globalThis.katex;
  if (!k) return null;
  try { return k.renderToString(tex, { displayMode: !!block, output: 'mathml', throwOnError: false, strict: 'ignore' }); } catch { return null; }
}

/** Descarga el informe metodológico. kind: 'html' | 'md'. */
export async function exportReport(kind = 'html', { executiveSummary = null } = {}) {
  try {
    const { renderHtml, renderMarkdown } = await import('../engine/report.js');
    const model = await getReport({ executiveSummary });
    const base = fileBase();
    if (kind === 'md') return await saveFile({ filename: `${base}_informe_metodologico.md`, data: renderMarkdown(model) });
    const figures = await reportFigures(currentGeneration());
    return await saveFile({ filename: `${base}_informe_metodologico.html`, data: renderHtml(model, { figures, mathToHtml }) });
  } catch (e) {
    return { ok: false, reason: e.message || 'No se ha podido preparar el informe.' };
  }
}

/** Paquete reproducible: datos de entrada, receta, script, informe, trayectorias y proyecto. */
export async function exportPackage({ executiveSummary = null, includePaths = true } = {}) {
  const gen = currentGeneration();
  if (!gen) return { ok: false, reason: 'Genera primero las trayectorias en la pantalla Trayectorias.' };
  setBusy('export', { label: 'Montando el paquete…', progress: 0 });
  try {
    const io = await import('../io/export.js');
    const { renderHtml, renderMarkdown } = await import('../engine/report.js');
    const { code } = await getPythonScript();
    const model = await getReport({ executiveSummary });
    const figures = await reportFigures(gen);
    const plan = io.exportPlan({ nPaths: gen.recipe.settings.nPaths, nSteps: gen.recipe.settings.nSteps, nVars: gen.recipe.variables.length });
    const files = [
      { name: 'trayectorias.py', data: code },
      { name: 'receta.json', data: JSON.stringify(gen.recipe, null, 1) },
      { name: 'datos/historicos.csv', data: io.historiesToCsv(historiesForExport()) },
      { name: 'informe_metodologico.html', data: renderHtml(model, { figures, mathToHtml }) },
      { name: 'informe_metodologico.md', data: renderMarkdown(model) },
      { name: 'proyecto.json', data: io.serializeProject(getState().project, getState().series) },
    ];
    const listing = [
      ['trayectorias.py', 'script de Python que genera las trayectorias (lleva la receta dentro).'],
      ['receta.json', 'parámetros calibrados, dependencia, senda central y configuración.'],
      ['datos/historicos.csv', 'los históricos de partida.'],
      ['informe_metodologico.html / .md', 'las decisiones de modelización y su justificación.'],
      ['proyecto.json', 'el proyecto, para volver a abrirlo en el laboratorio (Inicio → Importar proyecto).'],
    ];
    const pathsOk = includePaths && !plan.blocked && plan.values <= 6_000_000;
    if (pathsOk) {
      const blob = await io.pathsToCsv(pathsSource(), { layout: 'long', onProgress: (pr) => setBusy('export', { label: 'Escribiendo las trayectorias…', progress: typeof pr === 'number' ? pr : pr?.value }) });
      files.push({ name: 'datos/trayectorias_largo.csv', data: blob });
      listing.push(['datos/trayectorias_largo.csv', 'las trayectorias generadas (una fila por trayectoria y paso).']);
    } else {
      listing.push(['(trayectorias)', 'no se incluyen por tamaño: descárgalas aparte o genéralas con el script.']);
    }
    files.push({ name: 'LEEME.txt', data: readmeText(gen, listing) });
    const zip = await io.zipFiles(files);
    return await saveFile({ filename: `${fileBase()}_paquete_reproducible.zip`, data: zip });
  } catch (e) {
    return { ok: false, reason: e.message || 'No se ha podido montar el paquete.' };
  } finally {
    setBusy('export', null);
  }
}

// ── Proyecto: exportar / importar ────────────────────────────────────────────

export async function exportProjectFile() {
  const s = getState();
  if (!s.project) return { ok: false, reason: 'No hay proyecto abierto.' };
  const io = await import('../io/export.js');
  return saveFile({ filename: `${slug(s.project.name)}_proyecto.json`, data: io.serializeProject(s.project, s.series) });
}

export async function importProjectFile(file) {
  const io = await import('../io/export.js');
  const text = await file.text();
  const { project, seriesById } = io.deserializeProject(text);
  return adoptProject(project, seriesById);
}

// ── Ejemplo guiado ───────────────────────────────────────────────────────────

/** Lee uno de los ficheros de ejemplo de app/data y devuelve sus series listas para añadir. */
export async function loadExampleDataset(datasetId) {
  const [parse, table, seriesMod] = await Promise.all([import('../io/parse.js'), import('../io/table.js'), import('../io/series.js')]);
  const catalog = await (await fetch('./data/ejemplos.json')).json();
  const ds = catalog.datasets.find((d) => d.id === datasetId);
  if (!ds) throw new Error('No existe ese conjunto de datos de ejemplo.');
  const buf = await (await fetch(`./data/${ds.file}`)).arrayBuffer();
  const file = await parse.readBuffer(buf, ds.file);
  const rows = file.sheets[0].rows;
  const analysis = table.analyzeTable(rows, { delimiter: file.meta?.delimiter });
  const sug = analysis.suggestion;
  const built = seriesMod.buildSeries(rows, {
    dateCol: sug.dateCol, hourCol: sug.hourCol ?? null, quarterCol: sug.quarterCol ?? null, valueCols: sug.valueCols,
  }, { analysis, duplicates: 'mean', fileName: ds.file, delimiter: file.meta?.delimiter });
  const items = built.series.map((s, i) => {
    const c = ds.columns[i] || {};
    return {
      series: { t: s.t, y: s.y, freq: s.freq || ds.freq, source: { fileName: ds.file, sheet: null, column: s.name, importedAt: Date.now(), example: true } },
      name: c.name ? c.name.replace(/\s*\([^)]*\)\s*$/, '') : s.name, symbol: c.symbol, unit: c.unit || '', category: c.category || 'other',
      description: `${ds.title}. ${ds.kind === 'sintético' ? 'Datos sintéticos de ejemplo.' : 'Datos reales de ejemplo.'}`,
    };
  });
  return { dataset: ds, items, warnings: built.warnings || [] };
}

/** Crea el proyecto de ejemplo: tres futuros sintéticos, modelizados, con su dependencia y trayectorias. */
export async function createExampleProject(onStep) {
  const step = (t) => { if (onStep) onStep(t); };
  step('Cargando los datos de ejemplo…');
  const { dataset, items } = await loadExampleDataset('futuros');
  await createProject('Ejemplo: futuros de electricidad, gas y CO2',
    'Tres futuros simulados con frecuencia diaria. Sirve para recorrer el laboratorio de principio a fin: se generaron con volatilidad GARCH, colas t y una correlación conocida.',
    (p) => { p.settings.nPaths = 1000; p.settings.nSteps = 90; });
  addHistoricalVariables(items);
  await autoModelAll(step);
  step('Estimando cómo se mueven juntas…');
  await estimateDependence({ method: 'kendall' });
  step('Generando 1.000 trayectorias de 90 sesiones…');
  await generate();
  return dataset;
}
