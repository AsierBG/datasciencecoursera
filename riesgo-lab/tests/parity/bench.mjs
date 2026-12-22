// Medición de rendimiento del núcleo (no es un test).   node tests/parity/bench.mjs [--sin-python]
//   A) 5 000 trayectorias × 90 pasos × 7 variables GARCH-t, cópula gaussiana   (JS y Python)
//   B) 1 000 trayectorias × 2 160 pasos × 3 variables GARCH-t, cópula gaussiana (JS)
//   C) uniformes por segundo del relleno masivo de Philox

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { simulate, summarize } from '../../app/src/engine/simulate.js';
import { fillUniformSteps, fillNormalSteps } from '../../app/src/engine/core/philox.js';
import { loadRecipe, PYTHON, pythonAvailable } from './parity.mjs';

function best(fn, reps = 3) {
  let b = Infinity;
  for (let i = 0; i < reps; i++) { const t0 = performance.now(); fn(); b = Math.min(b, performance.now() - t0); }
  return b;
}

function resize(recipe, nPaths, nSteps, nVars) {
  const r = JSON.parse(JSON.stringify(recipe));
  r.settings.nPaths = nPaths;
  r.settings.nSteps = nSteps;
  r.settings.times = Array.from({ length: nSteps }, (_, k) => r.settings.origin + (k + 1) * 86400000);
  r.variables = r.variables.slice(0, nVars);
  for (const v of r.variables) v.center = Array.from({ length: nSteps }, (_, k) => v.center[k % v.center.length]);
  const ids = r.dependence.ids.filter((id) => r.variables.some((v) => v.id === id));
  const idx = ids.map((id) => r.dependence.ids.indexOf(id));
  r.dependence.matrix = idx.map((i) => idx.map((j) => r.dependence.matrix[i][j]));
  // Cholesky de la submatriz
  const n = ids.length, L = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = r.dependence.matrix[i][j];
    for (let c = 0; c < j; c++) s -= L[i][c] * L[j][c];
    L[i][j] = i === j ? Math.sqrt(s) : s / L[j][j];
  }
  r.dependence.ids = ids;
  r.dependence.chol = L;
  return r;
}

const base = loadRecipe('big_garch_t');
const A = resize(base, 5000, 90, 7);
const B = resize(base, 1000, 2160, 3);

simulate(A, { pathCount: 200 });     // calentamiento del JIT
const tA = best(() => simulate(A));
const tB = best(() => simulate(B));
let sA = Infinity, sB = Infinity;
for (let i = 0; i < 2; i++) { let t0 = performance.now(); await summarize(A); sA = Math.min(sA, performance.now() - t0); t0 = performance.now(); await summarize(B); sB = Math.min(sB, performance.now() - t0); }
console.log(`A) 5000 × 90 × 7 GARCH-t, cópula gaussiana   JS simulate: ${tA.toFixed(0)} ms · summarize (bandas exactas): ${sA.toFixed(0)} ms · ${(5000 * 90 * 7 / tA * 1000 / 1e6).toFixed(1)} M valores/s`);
console.log(`B) 1000 × 2160 × 3 GARCH-t, cópula gaussiana  JS simulate: ${tB.toFixed(0)} ms · summarize (bandas exactas): ${sB.toFixed(0)} ms · ${(1000 * 2160 * 3 / tB * 1000 / 1e6).toFixed(1)} M valores/s`);

const H = 1 << 14, buf = new Float64Array(H);
for (let rep = 0; rep < 50; rep++) fillUniformSteps(buf, 1, rep, 0, H);
const tu = best(() => { for (let rep = 0; rep < 300; rep++) fillUniformSteps(buf, 1, rep, 5, H); }, 6);
const tn = best(() => { for (let rep = 0; rep < 300; rep++) fillNormalSteps(buf, 1, rep, 5, H); }, 6);
console.log(`C) Philox: ${(300 * H / tu * 1000 / 1e6).toFixed(1)} M uniformes/s · ${(300 * H / tn * 1000 / 1e6).toFixed(1)} M normales/s`);

if (!process.argv.includes('--sin-python') && pythonAvailable()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riesgo-bench-'));
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(A));
  const script = [
    'import json, sys, time',
    'sys.dont_write_bytecode = True',
    `sys.path.insert(0, ${JSON.stringify(path.resolve('app/python'))})`,
    'import nucleo',
    `r = json.load(open(${JSON.stringify(path.join(dir, 'a.json'))}))`,
    'best = 1e9',
    'for _ in range(3):',
    '    t0 = time.perf_counter(); x = nucleo.simular(r); best = min(best, time.perf_counter() - t0)',
    't0 = time.perf_counter(); nucleo.exportar_csv(r, x, sys.argv[1]); tw = time.perf_counter() - t0',
    'print(f"{best*1000:.0f} {tw*1000:.0f}")',
  ].join('\n');
  const r = spawnSync(PYTHON, ['-c', script, path.join(dir, 'a.csv')], { encoding: 'utf8' });
  if (r.status === 0) {
    const [sim, csv] = r.stdout.trim().split(' ');
    console.log(`A) Python simular: ${sim} ms · exportar_csv largo (450 000 filas, precisión completa): ${csv} ms`);
  } else console.log('Python falló:', r.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
}
