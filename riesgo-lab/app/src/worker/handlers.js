// Manejadores del motor: lo que el worker (o el hilo principal, si no hay worker) sabe hacer.
//
//   handle(method, args, hooks) → resultado          hooks = { onProgress, shouldCancel, tick }
//
// Métodos:
//   setSeries({ id, t, y, freq })                    guarda un histórico en la memoria del motor
//   dropSeries({ id })
//   diagnose({ seriesId, meta })                     → { diagnostics, recommendation }
//   fit({ variableId, seriesId, spec, fixedParams?, key })      → { summary, view }
//   manual({ variableId, spec, freq, lastT, lastValue, key })   → { summary }
//   fitCandidates({ seriesId, meta, diagnostics? })  → [{ presetId, name, spec, summary, error? }]
//   backtest({ seriesId, spec, opts })               → BacktestResult
//   dependence({ ids, method, window })              → { estimate, tail, tCopula, stability, nAligned }
//   rollingCorr({ a, b, window })                    → { t, rho }
//   generate({ project, variables })                 → { recipe, summary, checks }
//   pathsChunk({ pathStart, count })                 → { [variableId]: Float64Array }
//   historyReturns({ ids })                          → rendimientos alineados (para gráficos de dependencia)
//
// El motor guarda en memoria los históricos, los modelos calibrados (con sus residuos) y la
// última receta, para no reenviar arrays grandes en cada llamada.

import { diagnose as runDiagnose } from '../engine/diagnostics.js';
import { candidateList, recommend, rankFits, specName, presetOf } from '../engine/advisor.js';
import { fitModel, manualModel, summarizeFit } from '../engine/model.js';
import {
  alignResiduals, correlationStability, estimateCorrelation, fitTCopula, rollingCorrelation, tailDependence,
} from '../engine/dependence.js';
import { buildRecipe } from '../engine/recipe.js';
import { simulate, summarize } from '../engine/simulate.js';
import { checkSimulation } from '../engine/checks.js';
import { backtest as runBacktest } from '../engine/backtest.js';

const seriesStore = new Map();     // seriesId → { t, y, freq }
const fittedStore = new Map();     // variableId → { key, fitted }
let aligned = null;                // última alineación de residuos { ids, t, Z }
let lastRecipe = null;

function cancelledError() {
  const e = new Error('Cancelado');
  e.cancelled = true;
  return e;
}

function needSeries(id) {
  const s = seriesStore.get(id);
  if (!s) throw new Error('El motor no tiene cargado el histórico de esta variable. Vuelve a abrir el proyecto.');
  return s;
}

/**
 * Diagnóstico de una serie en la escala en la que conviene modelizarla: si es positiva pero
 * roza el cero, el propio diagnóstico aconseja niveles y se repite en esa escala para que la
 * evidencia (rendimientos, colas, saltos) corresponda al modelo que se va a proponer.
 */
function diagnoseSeries(s, meta = null) {
  let d = runDiagnose(s, {});
  // Se repite en niveles si la serie roza el cero o si el usuario ha dicho que la variable
  // puede ser negativa: así todo el diagnóstico se lee en la escala en la que se modelizará.
  const wantLevel = (d && d.transform && d.transform.suggested === 'level') || !!(meta && (meta.canBeNegative || (meta.nature && meta.nature.canBeNegative)));
  if (d && d.canLog && d.scale === 'log' && wantLevel) {
    try { d = runDiagnose(s, { scale: 'level' }); } catch { /* se queda con el primero */ }
  }
  return d;
}

function fitView(fitted) {
  const f = fitted.fitted || {};
  const copy = (a) => (a ? Float64Array.from(a) : null);
  return { t: copy(f.t), u: copy(f.u), eps: copy(f.eps), sigma: copy(f.sigma), z: copy(f.z), seasonalFit: copy(fitted.seasonalFit) };
}

/** Devuelve el modelo calibrado de una variable, calibrándolo o refiltrándolo si hace falta. */
function ensureFitted(v) {
  const cached = fittedStore.get(v.id);
  if (cached && cached.key === v.key) return cached.fitted;
  const spec = v.spec;
  if (!spec) throw new Error(`La variable «${v.name}» no tiene modelo.`);
  if (spec.family !== 'dynamic') return null;
  let fitted;
  if (v.kind === 'historical') {
    const s = needSeries(v.seriesId);
    fitted = fitModel(s, spec, spec.params ? { fixedParams: spec.params } : {});
  } else {
    fitted = manualModel(spec, { freq: v.freq, lastT: v.lastT, lastValue: spec.start?.value });
  }
  fittedStore.set(v.id, { key: v.key, fitted });
  return fitted;
}

const methods = {
  setSeries({ id, t, y, freq }) {
    seriesStore.set(id, { t: Float64Array.from(t), y: Float64Array.from(y), freq });
    return { ok: true, n: y.length };
  },

  dropSeries({ id }) {
    seriesStore.delete(id);
    return { ok: true };
  },

  diagnose({ seriesId, meta }) {
    const s = needSeries(seriesId);
    const diagnostics = diagnoseSeries(s, meta);
    const recommendation = recommend({ ...meta, freq: s.freq }, diagnostics);
    return { diagnostics, recommendation };
  },

  fit({ variableId, seriesId, spec, fixedParams, key }) {
    const s = needSeries(seriesId);
    const fitted = fitModel(s, spec, fixedParams ? { fixedParams } : {});
    fittedStore.set(variableId, { key, fitted });
    return { summary: summarizeFit(fitted), view: fitView(fitted) };
  },

  manual({ variableId, spec, freq, lastT, lastValue, key }) {
    const fitted = manualModel(spec, { freq, lastT, lastValue });
    fittedStore.set(variableId, { key, fitted });
    return { summary: summarizeFit(fitted) };
  },

  async fitCandidates({ seriesId, meta, diagnostics, extra = [] }, hooks) {
    const s = needSeries(seriesId);
    const d = diagnostics || diagnoseSeries(s, meta);
    const rec = recommend({ ...meta, freq: s.freq }, d);
    // Candidatos comparables: la propuesta del consejero, sus alternativas y una rejilla de
    // volatilidades e innovaciones, todos con la misma transformación. El modelo actual del
    // usuario entra también si usa esa misma transformación.
    const list = candidateList(rec, d);
    const keyOf = (sp) => JSON.stringify([sp.transform, sp.seasonality, sp.mean, sp.vol, sp.dist, sp.jumps]);
    for (const e of extra) {
      if (!e.spec || e.spec.family !== 'dynamic' || e.spec.transform !== rec.primary.spec.transform) continue;
      const hit = list.find((c) => keyOf(c.spec) === keyOf(e.spec));
      if (hit) hit.current = true; else list.push({ ...e, role: 'actual', current: true });
    }
    const out = [];
    for (let i = 0; i < list.length; i++) {
      if (hooks.shouldCancel()) throw cancelledError();
      const c = list[i];
      hooks.onProgress({ value: i / list.length, label: `Calibrando ${c.name || specName(c.spec)}…` });
      await hooks.tick();
      try {
        const fitted = fitModel(s, c.spec, {});
        out.push({ presetId: c.presetId ?? presetOf(c.spec), name: specName(c.spec), role: c.role, current: !!c.current, spec: { ...c.spec, params: fitted.params }, summary: summarizeFit(fitted) });
      } catch (e) {
        out.push({ presetId: c.presetId ?? presetOf(c.spec), name: specName(c.spec), role: c.role, current: !!c.current, spec: c.spec, summary: null, error: e.message });
      }
    }
    const ranked = rankFits(out.filter((o) => o.summary));
    return [...ranked, ...out.filter((o) => !o.summary)];
  },

  backtest({ seriesId, spec, opts }, hooks) {
    const s = needSeries(seriesId);
    return runBacktest(s, spec, opts || {}, hooks);
  },

  dependence({ variables, method = 'pearson', window = null }) {
    const sets = [];
    for (const v of variables) {
      const fitted = ensureFitted(v);
      if (!fitted || !fitted.fitted || !fitted.fitted.z || !fitted.fitted.t) continue;
      sets.push({ id: v.id, t: fitted.fitted.t, z: fitted.fitted.z });
    }
    if (sets.length < 2) {
      aligned = null;
      return { estimate: null, tail: [], tCopula: null, stability: [], nAligned: 0, alignedIds: sets.map((s) => s.id) };
    }
    aligned = alignResiduals(sets);
    const nAligned = aligned.t.length;
    if (nAligned < 10) {
      return { estimate: null, tail: [], tCopula: null, stability: [], nAligned, alignedIds: aligned.ids,
        warning: 'Los históricos casi no coinciden en fechas: no hay observaciones comunes suficientes para estimar correlaciones.' };
    }
    const estimate = estimateCorrelation(aligned, { method, window });
    let tail = [];
    let tCopula = null;
    const stability = [];
    try { tail = tailDependence(aligned, 0.05, { matrix: estimate.matrix }); } catch { tail = []; }
    try { tCopula = nAligned >= 60 ? fitTCopula(aligned, estimate.matrix) : null; } catch { tCopula = null; }
    for (let i = 0; i < aligned.ids.length; i++) {
      for (let j = i + 1; j < aligned.ids.length; j++) {
        try { stability.push({ i, j, ...correlationStability(aligned, i, j) }); } catch { /* sin dato */ }
      }
    }
    return { estimate, tail, tCopula, stability, nAligned, alignedIds: aligned.ids };
  },

  rollingCorr({ a, b, window }) {
    if (!aligned) throw new Error('Primero hay que estimar la dependencia.');
    const i = aligned.ids.indexOf(a);
    const j = aligned.ids.indexOf(b);
    if (i < 0 || j < 0) throw new Error('No hay residuos alineados para esas dos variables.');
    const r = rollingCorrelation(aligned, i, j, window);
    return { t: Float64Array.from(r.t), rho: Float64Array.from(r.rho), z1: Float64Array.from(aligned.Z[i]), z2: Float64Array.from(aligned.Z[j]) };
  },

  async generate({ project, variables }, hooks) {
    hooks.onProgress({ value: 0.02, label: 'Preparando los modelos…' });
    await hooks.tick();
    const fitted = {};
    const series = {};
    for (const v of variables) {
      fitted[v.id] = ensureFitted(v);
      if (v.seriesId && seriesStore.has(v.seriesId)) series[v.id] = seriesStore.get(v.seriesId);
    }
    // La alineación de residuos hace falta para el remuestreo histórico conjunto.
    if (project.dependence.mode === 'historical') {
      const sets = variables.filter((v) => fitted[v.id]?.fitted?.z).map((v) => ({ id: v.id, t: fitted[v.id].fitted.t, z: fitted[v.id].fitted.z }));
      aligned = sets.length >= 1 ? alignResiduals(sets) : null;
    }
    const recipe = await buildRecipe({ project, fitted, aligned });
    lastRecipe = recipe;
    hooks.onProgress({ value: 0.08, label: 'Generando trayectorias…' });
    await hooks.tick();
    const summary = await summarize(recipe, {
      onProgress: (p) => hooks.onProgress({ value: 0.08 + 0.84 * (p.value ?? p), label: 'Generando trayectorias…' }),
      shouldCancel: hooks.shouldCancel,
      tick: hooks.tick,
    });
    hooks.onProgress({ value: 0.94, label: 'Comprobando lo simulado frente al histórico…' });
    await hooks.tick();
    let checks = [];
    try { checks = checkSimulation(recipe, summary, { series, fitted, aligned }); } catch (e) { checks = [{ id: 'error', label: 'No se han podido calcular las comprobaciones', ok: null, detail: e.message }]; }
    return { recipe, summary, checks };
  },

  pathsChunk({ pathStart, count }) {
    if (!lastRecipe) throw new Error('No hay trayectorias generadas. Pulsa «Generar» en la pantalla Trayectorias.');
    return simulate(lastRecipe, { pathStart, pathCount: count });
  },

  setRecipe({ recipe }) {
    lastRecipe = recipe;
    return { ok: true };
  },

  historyReturns({ a, b }) {
    if (!aligned) return null;
    const i = aligned.ids.indexOf(a);
    const j = aligned.ids.indexOf(b);
    if (i < 0 || j < 0) return null;
    return { t: Float64Array.from(aligned.t), z1: Float64Array.from(aligned.Z[i]), z2: Float64Array.from(aligned.Z[j]) };
  },
};

/** Ejecuta un método del motor. */
export async function handle(method, args, hooks) {
  const fn = methods[method];
  if (!fn) throw new Error(`Método del motor desconocido: ${method}`);
  const h = {
    onProgress: (hooks && hooks.onProgress) || (() => {}),
    shouldCancel: (hooks && hooks.shouldCancel) || (() => false),
    tick: (hooks && hooks.tick) || (() => Promise.resolve()),
  };
  return fn(args || {}, h);
}

// Solo se transfieren sin copia los resultados recién creados. Otros métodos pueden devolver
// vistas de arrays que el motor conserva en memoria, y transferirlas las dejaría inservibles.
const TRANSFER_OK = new Set(['pathsChunk']);

/** Buffers transferibles del resultado de `method` (vacío salvo para los métodos seguros). */
export function transferables(result, method) {
  if (!TRANSFER_OK.has(method)) return [];
  const out = [];
  const seen = new Set();
  for (const k of Object.keys(result || {})) {
    const v = result[k];
    if (ArrayBuffer.isView(v) && !seen.has(v.buffer)) { seen.add(v.buffer); out.push(v.buffer); }
  }
  return out;
}

export const METHODS = Object.keys(methods);
