// Corredor de paridad JS ↔ Python: ejecuta el núcleo JS (simulate.js) y nucleo.py sobre las
// recetas de tests/parity/recipes/ y compara todos los valores.
//
//   import { runParity } from './parity.mjs'
//   const { results, python } = runParity({ only: ['gauss_dyn'] })
//   results: [{ name, values, worstRel, worstScaled, worstVar, jsMs, pyMs, perVar: [{ symbol, worstRel, worstScaled }] }]
//
// Como programa:  node tests/parity/parity.mjs [nombre ...]      (imprime la tabla)
//
// Métricas por valor:  rel = |a − b| / max(|a|, |b|)   (0 si son iguales, incluidos no finitos iguales)
//                      scaled = |a − b| / max(|a|, |b|, escala), escala = desviación típica de la variable
// `scaled` evita penalizar cancelaciones de variables en nivel que pasan cerca de cero.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simulate } from '../../app/src/engine/simulate.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const RECIPES_DIR = path.join(HERE, 'recipes');
export const PYTHON = process.env.RIESGO_PYTHON || '/opt/riesgo-venv/bin/python';

export function pythonAvailable() {
  if (!fs.existsSync(PYTHON)) return false;
  const r = spawnSync(PYTHON, ['-c', 'import numpy, scipy'], { encoding: 'utf8' });
  return r.status === 0;
}

export function fixtureNames() {
  return fs.readdirSync(RECIPES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
}

export function loadRecipe(name) {
  return JSON.parse(fs.readFileSync(path.join(RECIPES_DIR, `${name}.json`), 'utf8'));
}

/** Compara dos Float64Array; devuelve { worstRel, worstScaled, at }. */
export function compareArrays(a, b) {
  if (a.length !== b.length) throw new Error(`longitudes distintas: ${a.length} y ${b.length}`);
  let sum = 0, sum2 = 0, n = 0;
  for (let i = 0; i < a.length; i++) if (Number.isFinite(a[i])) { sum += a[i]; sum2 += a[i] * a[i]; n++; }
  const mean = n ? sum / n : 0;
  const scale = n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 0;
  let worstRel = 0, worstScaled = 0, at = -1;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y || (x !== x && y !== y)) continue;
    const d = Math.abs(x - y);
    const m = Math.max(Math.abs(x), Math.abs(y));
    const rel = d / m;
    const sc = d / Math.max(m, scale);
    if (!(rel <= worstRel)) { worstRel = rel; at = i; }
    if (!(sc <= worstScaled)) worstScaled = sc;
  }
  return { worstRel, worstScaled, at };
}

export function runParity({ only = null, keepDir = false } = {}) {
  const names = only && only.length ? only : fixtureNames();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riesgo-paridad-'));
  try {
    const t0 = performance.now();
    const py = spawnSync(PYTHON, [path.join(HERE, 'run_nucleo.py'), RECIPES_DIR, outDir, ...names], { encoding: 'utf8', maxBuffer: 1 << 26 });
    if (py.status !== 0) throw new Error(`nucleo.py falló:\n${py.stderr || py.stdout}`);
    const pyTotalMs = performance.now() - t0;
    const times = JSON.parse(fs.readFileSync(path.join(outDir, 'tiempos.json'), 'utf8'));
    const results = [];
    for (const name of names) {
      const recipe = loadRecipe(name);
      const test = recipe.meta.test || {};
      const pathStart = test.pathStart ?? 0;
      const pathCount = test.pathCount ?? recipe.settings.nPaths;
      const H = recipe.settings.nSteps;
      const tj = performance.now();
      const js = simulate(recipe, { pathStart, pathCount });
      const jsMs = performance.now() - tj;
      const buf = fs.readFileSync(path.join(outDir, `${name}.f64`));
      const all = new Float64Array(buf.buffer, buf.byteOffset, buf.byteLength / 8);
      const per = pathCount * H;
      if (all.length !== per * recipe.variables.length) throw new Error(`${name}: Python escribió ${all.length} valores y se esperaban ${per * recipe.variables.length}`);
      const perVar = [];
      let worstRel = 0, worstScaled = 0, worstVar = '';
      recipe.variables.forEach((v, j) => {
        const c = compareArrays(js[v.id], all.subarray(j * per, (j + 1) * per));
        perVar.push({ symbol: v.symbol, worstRel: c.worstRel, worstScaled: c.worstScaled });
        if (!(c.worstRel <= worstRel)) { worstRel = c.worstRel; worstVar = v.symbol; }
        if (!(c.worstScaled <= worstScaled)) worstScaled = c.worstScaled;
      });
      results.push({ name, values: all.length, worstRel, worstScaled, worstVar, jsMs, pyMs: times[name] * 1000, perVar });
    }
    return { results, pyTotalMs };
  } finally {
    if (!keepDir) fs.rmSync(outDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { results } = runParity({ only: process.argv.slice(2) });
  console.log('receta'.padEnd(18), 'valores'.padStart(9), 'peor rel.'.padStart(10), 'peor esc.'.padStart(10), ' variable'.padEnd(22), 'JS ms'.padStart(8), 'Py ms'.padStart(8));
  for (const r of results) {
    console.log(r.name.padEnd(18), String(r.values).padStart(9), r.worstRel.toExponential(2).padStart(10), r.worstScaled.toExponential(2).padStart(10), ` ${r.worstVar}`.padEnd(22), r.jsMs.toFixed(0).padStart(8), r.pyMs.toFixed(0).padStart(8));
  }
}
