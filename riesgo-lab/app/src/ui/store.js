// Estado de la aplicación.
//
// Tres zonas:
//   project  — el proyecto abierto (JSON serializable; se guarda solo).
//   series   — los históricos del proyecto, por seriesId (Float64Array; se guardan aparte).
//   runtime  — resultados calculados que no se guardan (diagnósticos, ajustes con arrays,
//              simulación…). Se recalculan a partir del proyecto.
//   ui       — ruta, selección, paneles abiertos.
//
// API principal:
//   getState(), subscribe(fn), useStore(selector)
//   setUi(patch), navigate(route, patch?)
//   updateProject(mutator, { decision? })      mutator recibe un borrador clonado
//   updateVariable(id, mutator, opts?)         atajo sobre updateProject
//   addVariable(partial) → id, removeVariable(id)
//   putSeries(series), getSeries(id)
//   setRuntime(key, value), setRuntimeItem(key, id, value), clearRuntime()
//   logDecision({ scope, title, detail, source })
//   newId(prefix), uniqueSymbol(base), symbolFromName(name)
//   variableKey(variable), scenarioKey(project)     claves para saber si un resultado está al día
//   setPersistence({ saveProject, saveSeries, deleteSeries })   la conecta storage.js

import { useState, useEffect, useRef } from '../../vendor/htm-preact.js';

const SCHEMA = 1;

function initialState() {
  return {
    ready: false,
    projects: [],          // índice: [{ id, name, description, updatedAt, nVariables, nFunctions }]
    project: null,
    series: {},
    runtime: emptyRuntime(),
    ui: {
      route: 'inicio',
      variableId: null,
      variableTab: 'datos',
      functionId: null,
      assistantOpen: false,
      assistantDraft: '',
      assistantFocus: null,
      assistantAutoSend: false,
      glossary: null,
      toasts: [],
      learnTerm: null,
    },
    caps: { claude: null, downloads: null, storage: null, desktop: null },
    saveState: 'idle',     // 'idle' | 'dirty' | 'saving' | 'saved' | 'error'
  };
}

function emptyRuntime() {
  return {
    diagnostics: {},       // [variableId]: { key, value: Diagnostics }
    recommendations: {},   // [variableId]: { key, value: Recommendation }
    fits: {},              // [variableId]: { key, value: FitView }
    candidates: {},        // [variableId]: { key, value: [...] }
    backtests: {},         // [variableId]: { key, value: BacktestResult }
    dependence: null,      // { key, value: { estimate, tail, tCopula, aligned… } }
    scenario: null,        // { key, value: ScenarioResult }
    risk: {},              // [functionId]: { key, value: RiskSummary + extras }
    contributions: {},     // [functionId]: { key, value: [...] }
    busy: {},              // [clave]: { label, progress }
  };
}

let state = initialState();
const listeners = new Set();

export function getState() { return state; }

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function commit(next) {
  state = next;
  for (const l of [...listeners]) l(state);
}

function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is(a[k], b[k])) return false;
  return true;
}

/**
 * Hook: devuelve selector(state) y vuelve a pintar solo cuando cambia (comparación
 * superficial, así que el selector puede devolver un objeto o array pequeño).
 */
export function useStore(selector) {
  const sel = useRef(selector);
  sel.current = selector;
  const [value, setValue] = useState(() => selector(state));
  const cur = useRef(value);
  useEffect(() => {
    const check = () => {
      const next = sel.current(state);
      if (!shallowEqual(next, cur.current)) { cur.current = next; setValue(next); }
    };
    check();
    return subscribe(check);
  }, []);
  // Si el selector cambia entre renders (depende de props), recalcula en el acto.
  const now = selector(state);
  if (!shallowEqual(now, cur.current)) cur.current = now;
  return cur.current;
}

// ── UI y rutas ───────────────────────────────────────────────────────────────

export const ROUTES = ['inicio', 'variables', 'variable', 'dependencia', 'simulacion', 'funciones', 'resultados', 'informe', 'aprender'];

export function setUi(patch) {
  commit({ ...state, ui: { ...state.ui, ...patch } });
}

/** Cambia de pantalla (y, si se pasa, de selección). Actualiza el hash. */
export function navigate(route, patch = {}) {
  if (!ROUTES.includes(route)) route = 'inicio';
  setUi({ ...patch, route });
  if (typeof location !== 'undefined' && location.hash !== `#${route}`) {
    try { history.replaceState(null, '', `#${route}`); } catch { location.hash = route; }
  }
  if (typeof document !== 'undefined') {
    const main = document.querySelector('.main');
    if (main) main.scrollTop = 0;
  }
}

export function setCaps(patch) {
  commit({ ...state, caps: { ...state.caps, ...patch } });
}

export function setReady(projects) {
  commit({ ...state, ready: true, projects: projects || state.projects });
}

export function setProjectsIndex(projects) {
  commit({ ...state, projects });
}

export function setSaveState(saveState) {
  if (state.saveState !== saveState) commit({ ...state, saveState });
}

// ── Identificadores y símbolos ───────────────────────────────────────────────

let idSeq = 0;
/** Identificador único y corto: prefijo + tiempo + contador + azar. */
export function newId(prefix = 'x') {
  idSeq += 1;
  const rnd = Math.floor(Math.random() * 1e6).toString(36);
  return `${prefix}_${Date.now().toString(36)}${idSeq.toString(36)}${rnd}`;
}

/** Convierte un nombre libre en un símbolo válido para fórmulas ("Precio gas TTF" → "Precio_gas_TTF"). */
export function symbolFromName(name) {
  let s = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) s = 'X';
  if (/^[0-9]/.test(s)) s = `V_${s}`;
  return s.slice(0, 24);
}

const RESERVED = new Set(['t', 'H', 'dt', 'hora', 'diasemana', 'mes', 'laborable', 'y', 'o', 'no', 'and', 'or', 'not', 'si', 'if']);

/** Devuelve un símbolo que no choque con variables, funciones, constantes ni palabras reservadas. */
export function uniqueSymbol(base, project = state.project, exceptId = null) {
  const used = new Set();
  if (project) {
    for (const v of project.variables) if (v.id !== exceptId) used.add(v.symbol);
    for (const f of project.functions) if (f.id !== exceptId) used.add(f.symbol);
    for (const c of project.constants) if (c.id !== exceptId) used.add(c.symbol);
  }
  let s = symbolFromName(base);
  if (RESERVED.has(s)) s = `${s}_`;
  if (!used.has(s)) return s;
  for (let i = 2; i < 1000; i++) if (!used.has(`${s}${i}`)) return `${s}${i}`;
  return `${s}_${Date.now().toString(36)}`;
}

export function isValidSymbol(s) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !RESERVED.has(s);
}

// ── Proyecto ─────────────────────────────────────────────────────────────────

export function blankProject(name, description = '') {
  const now = Date.now();
  return {
    schema: SCHEMA, id: newId('p'), name: name || 'Proyecto sin nombre', description, createdAt: now, updatedAt: now,
    settings: { freq: null, horizon: 90, nPaths: 5000, seed: 20260101, startTime: null },
    variables: [], constants: [], functions: [],
    dependence: { mode: 'gaussian', method: 'pearson', order: [], matrix: [], manual: false, nu: 8, blockLength: 1, estimated: null },
    decisions: [],
  };
}

/** Variables que llevan shocks aleatorios por paso (las que entran en la matriz de correlación). */
export function stochasticVariables(project) {
  return project.variables.filter((v) => v.kind !== 'deterministic' && v.model && v.model.family !== 'det'
    && !(v.model.family === 'iid' && v.model.iid?.draw === 'perPath'));
}

/** Mantiene dependence.order/matrix coherentes con las variables del proyecto. */
function syncDependence(p) {
  const ids = stochasticVariables(p).map((v) => v.id);
  const d = p.dependence;
  const same = d.order.length === ids.length && d.order.every((id, i) => id === ids[i]);
  if (same && d.matrix.length === ids.length) return;
  const old = new Map(d.order.map((id, i) => [id, i]));
  d.matrix = ids.map((a, i) => ids.map((b, j) => {
    if (i === j) return 1;
    const ia = old.get(a);
    const ib = old.get(b);
    return ia !== undefined && ib !== undefined && d.matrix[ia] ? (d.matrix[ia][ib] ?? 0) : 0;
  }));
  d.order = ids;
}

let persistence = { saveProject: null, saveSeries: null, deleteSeries: null };
let saveTimer = null;

export function setPersistence(p) { persistence = { ...persistence, ...p }; }

function scheduleSave() {
  if (!persistence.saveProject) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 1200);
}

/** Guarda ya el proyecto abierto (lo llama también el cierre de la página). */
export async function flushSave() {
  clearTimeout(saveTimer);
  const p = state.project;
  if (!p || !persistence.saveProject) return;
  setSaveState('saving');
  try {
    await persistence.saveProject(p);
    if (state.project && state.project.updatedAt === p.updatedAt) setSaveState('saved');
  } catch (e) {
    console.error('No se pudo guardar el proyecto', e);
    setSaveState('error');
  }
}

/**
 * Modifica el proyecto abierto. `mutator(draft)` recibe una copia profunda.
 * `decision` (opcional) añade una entrada al registro de decisiones.
 */
export function updateProject(mutator, { decision } = {}) {
  if (!state.project) return;
  const draft = structuredClone(state.project);
  mutator(draft);
  syncDependence(draft);
  draft.updatedAt = Date.now();
  if (decision) draft.decisions.push({ ts: Date.now(), source: 'usuario', ...decision });
  commit({ ...state, project: draft, saveState: 'dirty' });
  scheduleSave();
}

export function logDecision(decision) {
  updateProject(() => {}, { decision });
}

export function variableById(id, project = state.project) {
  return project ? project.variables.find((v) => v.id === id) || null : null;
}

export function currentVariable(s = state) {
  return s.project ? s.project.variables.find((v) => v.id === s.ui.variableId) || null : null;
}

export function updateVariable(id, mutator, opts) {
  updateProject((p) => {
    const v = p.variables.find((x) => x.id === id);
    if (v) mutator(v, p);
  }, opts);
}

/** Añade una variable y devuelve su id. Rellena los campos que falten. */
export function addVariable(partial, opts) {
  const id = partial.id || newId('v');
  updateProject((p) => {
    const name = partial.name || `Variable ${p.variables.length + 1}`;
    p.variables.push({
      id, name,
      symbol: uniqueSymbol(partial.symbol || name, p),
      description: partial.description || '',
      unit: partial.unit || '',
      kind: partial.kind || 'historical',
      nature: { category: 'other', canBeNegative: null, ...(partial.nature || {}) },
      freq: partial.freq ?? null,
      seriesId: partial.seriesId ?? null,
      model: partial.model ?? null,
      fit: null,
    });
    if (!p.settings.freq && partial.freq) p.settings.freq = partial.freq;
  }, opts);
  return id;
}

export function removeVariable(id) {
  const v = variableById(id);
  if (!v) return;
  const sid = v.seriesId;
  updateProject((p) => {
    p.variables = p.variables.filter((x) => x.id !== id);
    if (!p.variables.some((x) => x.freq)) p.settings.freq = null;
  }, { decision: { scope: `variable:${id}`, title: `Se elimina la variable «${v.name}»`, detail: '' } });
  if (sid && !state.project.variables.some((x) => x.seriesId === sid)) {
    const series = { ...state.series };
    delete series[sid];
    commit({ ...state, series });
    if (persistence.deleteSeries) persistence.deleteSeries(state.project.id, sid).catch(() => {});
  }
  const rt = { ...state.runtime };
  for (const k of ['diagnostics', 'recommendations', 'fits', 'candidates', 'backtests']) {
    if (rt[k][id]) { rt[k] = { ...rt[k] }; delete rt[k][id]; }
  }
  commit({ ...state, runtime: rt, ui: { ...state.ui, variableId: state.ui.variableId === id ? null : state.ui.variableId } });
}

// ── Series ───────────────────────────────────────────────────────────────────

export function getSeries(id) { return id ? state.series[id] || null : null; }

/** Registra un histórico en memoria y lo guarda. Devuelve su id. */
export function putSeries(series) {
  const id = series.id || newId('s');
  const s = { ...series, id };
  commit({ ...state, series: { ...state.series, [id]: s } });
  if (persistence.saveSeries && state.project) {
    persistence.saveSeries(state.project.id, s).catch((e) => {
      console.error('No se pudo guardar la serie', e);
      setSaveState('error');
    });
  }
  return id;
}

// ── Abrir y cerrar proyectos (los carga storage.js) ──────────────────────────

export function loadProjectIntoState(project, seriesById) {
  syncDependence(project);
  commit({ ...state, project, series: seriesById || {}, runtime: emptyRuntime(), saveState: 'saved',
    ui: { ...state.ui, variableId: project.variables[0]?.id || null, variableTab: 'datos', functionId: project.functions[0]?.id || null } });
}

export function closeProject() {
  commit({ ...state, project: null, series: {}, runtime: emptyRuntime(), saveState: 'idle', ui: { ...state.ui, variableId: null, functionId: null } });
}

// ── Resultados en memoria ────────────────────────────────────────────────────

export function setRuntime(key, value) {
  commit({ ...state, runtime: { ...state.runtime, [key]: value } });
}

export function setRuntimeItem(key, id, value) {
  const group = { ...state.runtime[key] };
  if (value === null || value === undefined) delete group[id];
  else group[id] = value;
  commit({ ...state, runtime: { ...state.runtime, [key]: group } });
}

export function clearRuntime() {
  commit({ ...state, runtime: emptyRuntime() });
}

export function setBusy(key, info) {
  setRuntimeItem('busy', key, info);
}

// ── Claves de vigencia ───────────────────────────────────────────────────────

function stable(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj) ?? 'null';
  if (Array.isArray(obj)) return `[${obj.map(stable).join(',')}]`;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`).join(',')}}`;
}

/** Clave de los datos de una variable (cambia si cambia su histórico). */
export function dataKey(variable) {
  const s = getSeries(variable.seriesId);
  return `${variable.seriesId || '-'}:${s ? s.y.length : 0}:${s ? s.t[s.t.length - 1] : 0}`;
}

/** Clave del modelo de una variable: datos + especificación (sin los parámetros calibrados). */
export function variableKey(variable) {
  const m = variable.model;
  if (!m) return `${dataKey(variable)}|sin-modelo`;
  const spec = { ...m };
  if (m.paramsSource !== 'manual') delete spec.params;
  return `${dataKey(variable)}|${stable(spec)}`;
}

/** Clave de todo lo que entra en la simulación. */
export function scenarioKey(project = state.project) {
  if (!project) return '';
  return stable({
    s: project.settings,
    v: project.variables.map((v) => [v.id, v.symbol, v.kind, variableKey(v), v.model?.params || null]),
    d: { ...project.dependence, estimated: null },
    c: project.constants.map((c) => [c.symbol, c.value]),
    f: project.functions.map((f) => [f.id, f.symbol, f.expr, f.aggregate]),
  });
}

/** ¿Está al día un resultado guardado en runtime? */
export function isFresh(entry, key) {
  return !!entry && entry.key === key;
}

export { stable as stableStringify };
