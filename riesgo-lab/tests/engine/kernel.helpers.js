// Utilidades compartidas por los tests del núcleo (simulate, recipe, pycode): pequeñas
// recetas hechas a mano y estadísticos sencillos. No es un archivo de tests.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cholesky } from '../../app/src/engine/core/linalg.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const RECIPES_DIR = path.join(ROOT, 'tests', 'parity', 'recipes');
export const PYTHON = process.env.RIESGO_PYTHON || '/opt/riesgo-venv/bin/python';
export const DAY = 86400000;
export const ORIGIN = Date.UTC(2026, 11, 31);

export function fixtureNames() {
  return fs.readdirSync(RECIPES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

export function loadFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(RECIPES_DIR, `${name}.json`), 'utf8'));
}

export function settings(nSteps, nPaths, seed = 20260101, freq = 'D') {
  return { freq, nSteps, nPaths, seed, origin: ORIGIN, times: Array.from({ length: nSteps }, (_, k) => ORIGIN + (k + 1) * DAY) };
}

const NO_VOL = { sigma: null, omega: null, alpha: null, beta: null, gamma: null, lambda: null, absZMean: null, sigma2Next: null };

export function constVol(sigma) {
  return { ...NO_VOL, type: 'const', sigma, sigma2Next: sigma * sigma };
}

export function vol(type, params) {
  return { ...NO_VOL, type, ...params };
}

/** Variable dinámica con valores por defecto sencillos (nivel, paseo aleatorio, σ = 1, normal, centro 0). */
export function dynVar(id, nSteps, o = {}) {
  return {
    id, symbol: (o.symbol ?? id).toUpperCase(), name: o.name ?? `Variable ${id}`, unit: '',
    kind: 'dynamic',
    spec: o.spec ?? { family: 'dynamic' },
    transform: o.transform ?? 'none',
    phi: o.phi ?? 1,
    d0: o.d0 ?? 0,
    vol: o.vol ?? constVol(o.sigma ?? 1),
    innov: o.innov ?? { dist: 'normal', nu: null, sample: null },
    jumps: o.jumps ?? null,
    center: o.center ?? new Array(nSteps).fill(o.level ?? 0),
  };
}

/** Variable cuyo valor simulado es exactamente su shock z (φ = 0, σ = 1, centro 0, sin transformar). */
export function shockVar(id, nSteps, innov) {
  return dynVar(id, nSteps, { phi: 0, sigma: 1, innov: innov ?? { dist: 'normal', nu: null, sample: null } });
}

export function iidVar(id, dist, params, draw = 'perStep') {
  return { id, symbol: id.toUpperCase(), name: `Variable ${id}`, unit: '', kind: 'iid', spec: { family: 'iid' }, iid: { dist, params, draw } };
}

export function detVar(id, values) {
  return { id, symbol: id.toUpperCase(), name: `Variable ${id}`, unit: '', kind: 'det', spec: { family: 'det' }, values };
}

function shockedIds(variables) {
  return variables.filter((v) => v.kind === 'dynamic' || (v.kind === 'iid' && v.iid.draw !== 'perPath')).map((v) => v.id);
}

export function dep(mode, variables, o = {}) {
  const ids = o.ids ?? shockedIds(variables);
  const out = { mode, ids, matrix: null, chol: null, nu: null, hist: null };
  if (mode === 'gaussian' || mode === 't') {
    out.matrix = o.matrix;
    out.chol = cholesky(o.matrix);
    if (mode === 't') out.nu = o.nu;
  }
  if (mode === 'historical') out.hist = { rows: o.rows, blockLength: o.blockLength ?? 1, Z: o.Z };
  return out;
}

export function makeRecipe(st, variables, dependence) {
  return {
    format: 'riesgo-lab/receta', version: 1,
    meta: { project: 'Prueba', createdAt: '2026-12-22T00:00:00.000Z', app: 'Laboratorio de trayectorias', notes: [] },
    settings: st,
    variables,
    dependence: dependence ?? dep('independent', variables),
  };
}

/** Matriz de equicorrelación n×n. */
export function equi(n, rho) {
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : rho)));
}

export function meanVar(x) {
  let s = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) { s += x[i]; s2 += x[i] * x[i]; }
  const mean = s / x.length;
  return { mean, variance: s2 / x.length - mean * mean };
}

export function pearson(a, b) {
  const n = a.length;
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; sab += a[i] * b[i]; }
  return (sab / n - (sa / n) * (sb / n)) / Math.sqrt((saa / n - (sa / n) ** 2) * (sbb / n - (sb / n) ** 2));
}

/** Diferencia relativa máxima entre dos arrays (0 si son idénticos). */
export function maxRel(a, b) {
  let w = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const d = Math.abs(a[i] - b[i]) / Math.max(Math.abs(a[i]), Math.abs(b[i]));
    if (!(d <= w)) w = d;
  }
  return w;
}

/** Residuos estandarizados sintéticos (ordenados) para marginales empíricas. */
export function fakeResiduals(n, skew = 0.4) {
  const x = Array.from({ length: n }, (_, i) => {
    const u = (i + 0.5) / n;
    const z = Math.log(u / (1 - u)) / 1.7;                 // logística ≈ normal
    return z + skew * (z * z - 1) / 3;
  });
  const m = x.reduce((a, b) => a + b, 0) / n;
  const s = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / n);
  return x.map((v) => (v - m) / s).sort((a, b) => a - b);
}
