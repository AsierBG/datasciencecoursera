// Guardado de proyectos.
//
// Dos almacenes con la misma interfaz de documentos (get/set/delete por id):
//   · 'db'    — base de datos del artefacto, en el subárbol privado del usuario
//               (data/users/<id>/…): los proyectos te siguen entre dispositivos.
//   · 'local' — IndexedDB del navegador (desarrollo local, o si la base de datos no responde).
//
// Documentos:
//   index              { projects: [{ id, name, description, updatedAt, nVariables, nPaths, nSteps, freq }] }
//   p_<projectId>      { project, series: { [seriesId]: { n, chunks, freq, source } } }
//   s_<seriesId>_<k>   { k, t: base64(Float64), y: base64(Float64) }
// Cada documento de la base de datos admite 256 KiB: las series se trocean.
//
// API:
//   initStorage()                     → elige almacén, carga el índice y lo deja en el estado
//   createProject(name, description)  → crea, guarda y abre
//   openProject(id), deleteProject(id), duplicateProject(id)
//   saveNow()                         → fuerza el guardado del proyecto abierto

import {
  blankProject, closeProject, flushSave, getState, loadProjectIntoState, newId, setCaps,
  setPersistence, setProjectsIndex, setReady,
} from './store.js';
import { getDb, getUserId, insideClaude, withTimeout } from './platform.js';

const CHUNK_POINTS = 8000;       // 8000 × 8 bytes × 2 arrays ≈ 171 KiB en base64
const MAX_DECISIONS = 400;

// ── base64 de Float64Array ───────────────────────────────────────────────────

function f64ToB64(arr) {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return btoa(bin);
}

function b64ToF64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float64Array(bytes.buffer, 0, Math.floor(bytes.length / 8));
}

// ── Almacenes ────────────────────────────────────────────────────────────────

function dbBackend(db, uid) {
  const base = `data/users/${uid}`;
  const queues = new Map();
  // Una escritura a la vez por documento.
  const enqueue = (id, fn) => {
    const prev = queues.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    queues.set(id, next);
    return next;
  };
  const retry = async (fn) => {
    try { return await fn(); } catch (e) {
      if (e && e.code === 'unavailable') {
        await new Promise((r) => setTimeout(r, 400 + Math.random() * 600));
        return fn();
      }
      throw e;
    }
  };
  return {
    kind: 'db',
    async get(id) {
      // Una lectura servida desde caché que dice "no existe" no es fiable: se reintenta.
      for (let attempt = 0; attempt < 3; attempt++) {
        const snap = await retry(() => db.doc(`${base}/${id}`).get());
        if (snap.exists) return structuredClone(snap.data());
        if (!snap.metadata || !snap.metadata.fromCache) return null;
        await new Promise((r) => setTimeout(r, 700));
      }
      return undefined;   // no se sabe
    },
    set(id, data) { return enqueue(id, () => retry(() => db.doc(`${base}/${id}`).set(data))); },
    delete(id) { return enqueue(id, () => retry(() => db.doc(`${base}/${id}`).delete())); },
  };
}

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('riesgo-lab', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('docs');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function localBackend() {
  try {
    const idb = await idbOpen();
    const tx = (mode, fn) => new Promise((resolve, reject) => {
      const t = idb.transaction('docs', mode);
      const req = fn(t.objectStore('docs'));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
    return {
      kind: 'local',
      async get(id) { return (await tx('readonly', (s) => s.get(id))) ?? null; },
      set(id, data) { return tx('readwrite', (s) => s.put(data, id)); },
      delete(id) { return tx('readwrite', (s) => s.delete(id)); },
    };
  } catch {
    const mem = new Map();
    return {
      kind: 'memory',
      async get(id) { return mem.has(id) ? structuredClone(mem.get(id)) : null; },
      async set(id, data) { mem.set(id, structuredClone(data)); },
      async delete(id) { mem.delete(id); },
    };
  }
}

let backend = null;
const deletedThisSession = new Set();
const manifests = new Map();     // projectId → { [seriesId]: { n, chunks, freq, source } }

// ── Índice de proyectos ──────────────────────────────────────────────────────

function indexEntry(p) {
  return { id: p.id, name: p.name, description: p.description || '', updatedAt: p.updatedAt,
    nVariables: p.variables.length, nPaths: p.settings?.nPaths ?? null, nSteps: p.settings?.nSteps ?? null, freq: p.settings?.freq ?? null };
}

/** Escribe el índice fusionándolo con lo que haya guardado (otro dispositivo pudo añadir proyectos). */
async function writeIndex(mutate) {
  const stored = await backend.get('index');
  const map = new Map();
  for (const e of (stored && stored.projects) || []) if (!deletedThisSession.has(e.id)) map.set(e.id, e);
  for (const e of getState().projects) {
    const prev = map.get(e.id);
    if (!prev || (e.updatedAt || 0) >= (prev.updatedAt || 0)) map.set(e.id, e);
  }
  mutate(map);
  const projects = [...map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  await backend.set('index', { projects });
  setProjectsIndex(projects);
}

// ── Guardado ─────────────────────────────────────────────────────────────────

async function saveProject(project) {
  const p = structuredClone(project);
  if (p.decisions.length > MAX_DECISIONS) p.decisions = p.decisions.slice(-MAX_DECISIONS);
  const manifest = manifests.get(p.id) || {};
  await backend.set(`p_${p.id}`, { project: p, series: manifest });
  await writeIndex((map) => map.set(p.id, indexEntry(p)));
}

async function saveSeries(projectId, series) {
  const n = series.y.length;
  const chunks = Math.max(1, Math.ceil(n / CHUNK_POINTS));
  for (let k = 0; k < chunks; k++) {
    const a = k * CHUNK_POINTS;
    const b = Math.min(n, a + CHUNK_POINTS);
    await backend.set(`s_${series.id}_${k}`, { k, t: f64ToB64(series.t.slice(a, b)), y: f64ToB64(series.y.slice(a, b)) });
  }
  const manifest = { ...(manifests.get(projectId) || {}) };
  manifest[series.id] = { n, chunks, freq: series.freq || null, source: series.source || null };
  manifests.set(projectId, manifest);
  const cur = getState().project;
  if (cur && cur.id === projectId) await backend.set(`p_${projectId}`, { project: structuredClone(cur), series: manifest });
}

async function deleteSeries(projectId, seriesId) {
  const manifest = { ...(manifests.get(projectId) || {}) };
  const info = manifest[seriesId];
  delete manifest[seriesId];
  manifests.set(projectId, manifest);
  if (info) for (let k = 0; k < info.chunks; k++) await backend.delete(`s_${seriesId}_${k}`);
}

async function loadSeries(seriesId, info) {
  const t = new Float64Array(info.n);
  const y = new Float64Array(info.n);
  let off = 0;
  for (let k = 0; k < info.chunks; k++) {
    const doc = await backend.get(`s_${seriesId}_${k}`);
    if (!doc) throw new Error(`Falta un fragmento del histórico (${seriesId}/${k})`);
    const tt = b64ToF64(doc.t);
    const yy = b64ToF64(doc.y);
    t.set(tt, off);
    y.set(yy, off);
    off += yy.length;
  }
  return { id: seriesId, t, y, freq: info.freq, source: info.source };
}

// ── API ──────────────────────────────────────────────────────────────────────

/** Elige almacén y carga el índice de proyectos. No lanza: si algo falla, queda en memoria. */
export async function initStorage() {
  if (insideClaude()) {
    const [db, uid] = await Promise.all([withTimeout(getDb(), 12000, null), withTimeout(getUserId(), 12000, null)]);
    if (db && uid) backend = dbBackend(db, uid);
  }
  if (!backend) backend = await localBackend();
  setCaps({ storage: backend.kind });
  setPersistence({ saveProject, saveSeries, deleteSeries });
  let projects = [];
  try {
    const idx = await withTimeout(backend.get('index'), 10000, undefined);
    projects = (idx && idx.projects) || [];
  } catch (e) {
    console.error('No se pudo leer el índice de proyectos', e);
  }
  setReady(projects);
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => { flushSave(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });
  }
  return { kind: backend.kind, projects };
}

export function storageKind() { return backend ? backend.kind : null; }

/** Crea un proyecto vacío, lo guarda y lo abre. `init(project)` permite rellenarlo antes. */
export async function createProject(name, description = '', init) {
  await flushSave();
  const p = blankProject(name, description);
  if (init) init(p);
  manifests.set(p.id, {});
  loadProjectIntoState(p, {});
  await saveProject(p);
  rememberLast(p.id);
  return p.id;
}

export async function openProject(id) {
  await flushSave();
  const doc = await backend.get(`p_${id}`);
  if (!doc || !doc.project) throw new Error('No se ha encontrado el proyecto. Puede que se haya eliminado en otro dispositivo.');
  const manifest = doc.series || {};
  manifests.set(id, manifest);
  const seriesById = {};
  for (const [sid, info] of Object.entries(manifest)) {
    try { seriesById[sid] = await loadSeries(sid, info); } catch (e) { console.error(e); }
  }
  loadProjectIntoState(doc.project, seriesById);
  rememberLast(id);
  return doc.project;
}

export async function deleteProject(id) {
  const cur = getState().project;
  if (cur && cur.id === id) closeProject();
  deletedThisSession.add(id);
  let manifest = manifests.get(id);
  if (!manifest) {
    const doc = await backend.get(`p_${id}`).catch(() => null);
    manifest = (doc && doc.series) || {};
  }
  for (const [sid, info] of Object.entries(manifest)) {
    for (let k = 0; k < info.chunks; k++) await backend.delete(`s_${sid}_${k}`).catch(() => {});
  }
  await backend.delete(`p_${id}`).catch(() => {});
  manifests.delete(id);
  setProjectsIndex(getState().projects.filter((p) => p.id !== id));
  await writeIndex((map) => map.delete(id));
}

/** Copia un proyecto (con sus históricos) y abre la copia. */
export async function duplicateProject(id) {
  await openProject(id);
  const { project, series } = getState();
  const copy = structuredClone(project);
  copy.id = newId('p');
  copy.name = `${project.name} (copia)`;
  copy.createdAt = Date.now();
  copy.updatedAt = Date.now();
  manifests.set(copy.id, {});
  const newSeries = {};
  for (const v of copy.variables) {
    if (!v.seriesId || !series[v.seriesId]) continue;
    const old = series[v.seriesId];
    const s = { ...old, id: newId('s'), t: old.t.slice(), y: old.y.slice() };
    newSeries[s.id] = s;
    v.seriesId = s.id;
  }
  loadProjectIntoState(copy, newSeries);
  for (const s of Object.values(newSeries)) await saveSeries(copy.id, s);
  await saveProject(copy);
  rememberLast(copy.id);
  return copy.id;
}

/** Abre un proyecto ya construido en memoria (importado de un archivo o un ejemplo). */
export async function adoptProject(project, seriesById) {
  await flushSave();
  const p = structuredClone(project);
  p.id = newId('p');
  p.updatedAt = Date.now();
  manifests.set(p.id, {});
  loadProjectIntoState(p, seriesById || {});
  for (const s of Object.values(seriesById || {})) await saveSeries(p.id, s);
  await saveProject(p);
  rememberLast(p.id);
  return p.id;
}

export function saveNow() { return flushSave(); }

function rememberLast(id) {
  try { localStorage.setItem('riesgo-lab:ultimo', id); } catch { /* da igual */ }
}

export function lastProjectId() {
  try { return localStorage.getItem('riesgo-lab:ultimo'); } catch { return null; }
}
