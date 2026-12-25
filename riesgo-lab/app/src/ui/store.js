// Estado de la aplicación.
//
// Zonas:
//   project  — el proyecto abierto (JSON serializable; se guarda solo).
//   series   — los históricos del proyecto, por seriesId (Float64Array; se guardan aparte).
//   runtime  — resultados calculados que no se guardan (diagnósticos, ajustes con arrays,
//              receta, trayectorias…). Se recalculan a partir del proyecto.
//   ui       — ruta, selección, paneles abiertos.
//
// API principal:
//   getState(), subscribe(fn), useStore(selector)
//   setUi(patch), navigate(route, patch?)
//   updateProject(mutator, { decision? })      mutator recibe un borrador clonado
//   updateVariable(id, mutator, opts?)         atajo sobre updateProject
//   addVariable(partial) → id, removeVariable(id)
//   putSeries(series), getSeries(id)
//   setRuntime(key, value), setRuntimeItem(key, id, value), setBusy(key, info)
//   logDecision({ scope, key, title, detail, choice, source })
//   newId(prefix), uniqueSymbol(base), symbolFromName(name), isValidSymbol(s)
//   dataKey(v), variableKey(v), generationKey(project)   claves para saber si un resultado está al día
//   setPersistence({ saveProject, saveSeries, deleteSeries })   la conecta storage.js

import { useState, useEffect, useRef } from '../../vendor/htm-preact.js';

const SCHEMA = 2;

export const ROUTES = ['inicio', 'datos', 'modelos', 'dependencia', 'trayectorias', 'entregables', 'aprender', 'manual'];

function emptyRuntime() {
  return {
    diagnostics: {},       // [variableId]: { key, value: Diagnostics }
    recommendations: {},   // [variableId]: { key, value: Recommendation }
    fits: {},              // [variableId]: { key, value: { summary, view: { t, u, eps, sigma, z, seasonalFit } } }
    candidates: {},        // [variableId]: { key, value: [{ presetId, name, spec, summary }] }
    backtests: {},         // [variableId]: { key, value: BacktestResult }
    dependence: null,      // { key, value: { estimate, tail, tCopula, nAligned } }
    generation: null,      // { key, value: { recipe, summary, checks } }
    busy: {},              // [clave]: { label, progress }
  };
}

function initialState() {
  return {
    ready: false,
    projects: [],          // índice: [{ id, name, description, updatedAt, nVariables }]
    project: null,
    series: {},
    runtime: emptyRuntime(),
    ui: {
      route: 'inicio',
      variableId: null,
      variableTab: 'diagnostico',   // 'diagnostico' | 'modelo' | 'validacion'
      assistantOpen: false,
      assistantDraft: '',
      assistantFocus: null,
      assistantAutoSend: false,
      glossary: null,
      toasts: [],
    },
    caps: { claude: null, downloads: null, storage: null, desktop: null },
    saveState: 'idle',     // 'idle' | 'dirty' | 'saving' | 'saved' | 'error'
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
 * superficial: el selector puede devolver un objeto o array pequeño).
 */
export function useStore(selector) {
  const sel = useRef(selector);
  sel.current = selector;
  const [, force] = useState(0);
  const cur = useRef(undefined);
  const init = useRef(false);
  if (!init.current) { cur.current = selector(state); init.current = true; }
  useEffect(() => {
    const check = () => {
      const next = sel.current(state);
      if (!shallowEqual(next, cur.current)) { cur.current = next; force((n) => n + 1); }
    };
    check();
    return subscribe(check);
  }, []);
  const now = selector(state);
  if (!shallowEqual(now, cur.current)) cur.current = now;
  return cur.current;
}

// ── UI y rutas ───────────────────────────────────────────────────────────────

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
/** Identificador único y corto. */
export function newId(prefix = 'x') {
  idSeq += 1;
  const rnd = Math.floor(Math.random() * 1e6).toString(36);
  return `${prefix}_${Date.now().toString(36)}${idSeq.toString(36)}${rnd}`;
}

/** Convierte un nombre libre en un símbolo válido ("Precio gas TTF" → "Precio_gas_TTF"). */
export function symbolFromName(name) {
  let s = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  s = s.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) s = 'X';
  if (/^[0-9]/.test(s)) s = `V_${s}`;
  return s.slice(0, 28);
}

const RESERVED = new Set(['trayectoria', 'paso', 'fecha']);

/** Símbolo que no choca con otra variable ni con las columnas fijas de las salidas. */
export function uniqueSymbol(base, project = state.project, exceptId = null) {
  const used = new Set();
  if (project) for (const v of project.variables) if (v.id !== exceptId) used.add(v.symbol.toLowerCase());
  let s = symbolFromName(base);
  if (RESERVED.has(s.toLowerCase())) s = `${s}_`;
  if (!used.has(s.toLowerCase())) return s;
  for (let i = 2; i < 1000; i++) if (!used.has(`${s}${i}`.toLowerCase())) return `${s}${i}`;
  return `${s}_${Date.now().toString(36)}`;
}

export function isValidSymbol(s) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !RESERVED.has(String(s).toLowerCase());
}

// ── Proyecto ─────────────────────────────────────────────────────────────────

export function blankProject(name, description = '') {
  const now = Date.now();
  return {
    schema: SCHEMA, id: newId('p'), name: name || 'Proyecto sin nombre', description, createdAt: now, updatedAt: now,
    settings: { freq: null, nSteps: 90, nPaths: 1000, seed: 20260101, start: { mode: 'afterHistory', date: null } },
    variables: [],
    dependence: { mode: 'gaussian', method: 'kendall', order: [], matrix: [], manual: false, nu: 8, blockLength: 1, estimated: null },
    decisions: [],
  };
}

/** Variables que reciben un shock por paso (las que entran en la matriz de correlación). */
export function shockVariables(project) {
  return project.variables.filter((v) => v.model && v.model.family !== 'det' && v.kind !== 'deterministic'
    && !(v.model.family === 'iid' && v.model.iid?.draw === 'perPath'));
}

/** Mantiene dependence.order/matrix coherentes con las variables del proyecto. */
function syncDependence(p) {
  const ids = shockVariables(p).map((v) => v.id);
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
  if (!same && d.estimated) d.estimated = null;     // la estimación ya no corresponde a estas variables
}

let persistence = { saveProject: null, saveSeries: null, deleteSeries: null };
let saveTimer = null;

export function setPersistence(p) { persistence = { ...persistence, ...p }; }

function scheduleSave() {
  if (!persistence.saveProject) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 1200);
}

/** Guarda ya el proyecto abierto. */
export async function flushSave() {
  clearTimeout(saveTimer);
  const p = state.project;
  if (!p || !persistence.saveProject) return;
  if (state.saveState !== 'dirty' && state.saveState !== 'error') return;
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
 * `decision` (opcional) añade una entrada al registro de decisiones (para el informe).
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
      advice: null,
      notes: {},
    });
    if (!p.settings.freq && partial.freq) p.settings.freq = partial.freq;
  }, opts);
  if (!state.ui.variableId) setUi({ variableId: id });
  return id;
}

export function removeVariable(id) {
  const v = variableById(id);
  if (!v) return;
  const sid = v.seriesId;
  updateProject((p) => {
    p.variables = p.variables.filter((x) => x.id !== id);
    if (!p.variables.some((x) => x.freq)) p.settings.freq = null;
  }, { decision: { scope: `variable:${id}`, key: 'variable', title: `Se elimina la variable «${v.name}»`, detail: '' } });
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
  const nextSel = state.ui.variableId === id ? (state.project.variables[0]?.id || null) : state.ui.variableId;
  commit({ ...state, runtime: rt, ui: { ...state.ui, variableId: nextSel } });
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

/** Adapta proyectos guardados con un esquema anterior. */
export function migrateProject(p) {
  if (!p.settings) p.settings = {};
  if (p.settings.nSteps === undefined) p.settings.nSteps = p.settings.horizon ?? 90;
  if (p.settings.nPaths === undefined) p.settings.nPaths = 1000;
  if (p.settings.seed === undefined) p.settings.seed = 20260101;
  if (!p.settings.start) p.settings.start = { mode: 'afterHistory', date: null };
  delete p.settings.horizon;
  delete p.settings.startTime;
  delete p.functions;
  delete p.constants;
  if (!p.decisions) p.decisions = [];
  for (const v of p.variables || []) {
    if (v.advice === undefined) v.advice = null;
    if (!v.notes) v.notes = {};
  }
  p.schema = SCHEMA;
  return p;
}

export function loadProjectIntoState(project, seriesById) {
  migrateProject(project);
  syncDependence(project);
  commit({ ...state, project, series: seriesById || {}, runtime: emptyRuntime(), saveState: 'saved',
    ui: { ...state.ui, variableId: project.variables[0]?.id || null, variableTab: 'diagnostico' } });
}

export function closeProject() {
  commit({ ...state, project: null, series: {}, runtime: emptyRuntime(), saveState: 'idle', ui: { ...state.ui, variableId: null } });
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

/** Marca una tarea en curso (info = { label, progress }) o la quita (info = null). */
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

/** Clave de la dependencia estimada: qué residuos se han usado. */
export function dependenceKey(project = state.project) {
  if (!project) return '';
  return stable({ v: shockVariables(project).map((v) => [v.id, variableKey(v)]), m: project.dependence.method });
}

/** Clave de todo lo que entra en la generación de trayectorias. */
export function generationKey(project = state.project) {
  if (!project) return '';
  return stable({
    s: project.settings,
    v: project.variables.map((v) => [v.id, v.symbol, v.kind, variableKey(v), v.model?.params || null]),
    d: { ...project.dependence, estimated: null },
  });
}

/** ¿Está al día un resultado guardado en runtime? */
export function isFresh(entry, key) {
  return !!entry && entry.key === key;
}

/** ¿Tiene la variable un modelo listo para simular? */
export function isModelled(v) {
  if (!v.model) return false;
  if (v.kind === 'historical') return !!v.fit && !!v.model.params;
  return true;
}

export { stable as stableStringify };
