// Paridad JS ↔ Python: el núcleo JS (simulate.js) y app/python/nucleo.py deben dar las mismas
// cifras con cada receta de tests/parity/recipes/ (tolerancia relativa 1e-9, ARCHITECTURE.md §6).
// Necesita Python con numpy y scipy (por defecto /opt/riesgo-venv/bin/python; variable de
// entorno RIESGO_PYTHON para usar otro). Si no lo hay, el test se salta.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runParity, pythonAvailable, fixtureNames, loadRecipe, PYTHON } from './parity.mjs';

const TOL = 1e-9;
const skip = pythonAvailable() ? false : `no hay Python con numpy y scipy en ${PYTHON}`;

test('las recetas de paridad cubren todos los modos, distribuciones y volatilidades', () => {
  const seen = { mode: new Set(), innov: new Set(), vol: new Set(), iid: new Set(), draw: new Set(), kind: new Set(), transform: new Set(), block: new Set() };
  let jumps = 0, d0 = 0, noColumn = 0, sameNu = 0;
  for (const name of fixtureNames()) {
    const r = loadRecipe(name);
    seen.mode.add(r.dependence.mode);
    if (r.dependence.hist) seen.block.add(r.dependence.hist.blockLength > 1 ? 'bloques' : 'uno');
    for (const v of r.variables) {
      seen.kind.add(v.kind);
      if (v.kind === 'dynamic') {
        seen.innov.add(`${r.dependence.mode}/${v.innov.dist}`);
        seen.vol.add(v.vol.type);
        seen.transform.add(v.transform);
        if (v.jumps) jumps++;
        if (v.d0 !== 0) d0++;
        if (r.dependence.mode === 'historical' && !r.dependence.hist.Z[v.id]) noColumn++;
        if (r.dependence.mode === 't' && v.innov.dist === 't' && v.innov.nu === r.dependence.nu) sameNu++;
      } else if (v.kind === 'iid') {
        seen.iid.add(`${v.iid.draw}/${v.iid.dist}`);
        seen.draw.add(v.iid.draw);
      }
    }
  }
  assert.deepEqual([...seen.mode].sort(), ['gaussian', 'historical', 'independent', 't']);
  for (const mode of ['independent', 'gaussian', 't', 'historical']) for (const dist of ['normal', 't', 'empirical']) assert.ok(seen.innov.has(`${mode}/${dist}`), `${mode}/${dist}`);
  assert.deepEqual([...seen.vol].sort(), ['const', 'egarch', 'ewma', 'garch', 'gjr']);
  assert.deepEqual([...seen.transform].sort(), ['log', 'none']);
  assert.deepEqual([...seen.kind].sort(), ['det', 'dynamic', 'iid']);
  assert.deepEqual([...seen.block].sort(), ['bloques', 'uno']);
  for (const dist of ['normal', 'lognormal', 't', 'uniform', 'triangular', 'pert', 'beta', 'gamma', 'weibull', 'exponential', 'bernoulli', 'poisson', 'empirical']) {
    assert.ok(seen.iid.has(`perStep/${dist}`), `perStep/${dist}`);
    assert.ok(seen.iid.has(`perPath/${dist}`), `perPath/${dist}`);
  }
  assert.ok(jumps >= 8 && d0 >= 20 && noColumn >= 3 && sameNu >= 2);
});

test('JS y Python dan las mismas trayectorias en todas las recetas (≤ 1e-9 relativo)', { skip }, (t) => {
  const { results } = runParity();
  assert.equal(results.length, fixtureNames().length);
  let total = 0;
  for (const r of results) {
    total += r.values;
    t.diagnostic(`${r.name.padEnd(16)} ${String(r.values).padStart(8)} valores · peor dif. relativa ${r.worstRel.toExponential(2)} (${r.worstVar}) · escalada ${r.worstScaled.toExponential(2)}`);
    assert.ok(r.worstRel < TOL, `${r.name}: diferencia relativa ${r.worstRel} en ${r.worstVar}`);
  }
  t.diagnostic(`${total} valores comparados en ${results.length} recetas`);
});
