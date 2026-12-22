// Tests de recipe.js: eje temporal, variables (con un toRecipeVar inyectado), bloque de
// dependencia (Cholesky, reparación de matrices, remuestreo histórico), corrección de
// convexidad con tirada piloto, validación y tamaño.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRecipe, buildRecipeSync, validateRecipe, recipeSize, RECIPE_FORMAT, RECIPE_VERSION, PILOT_PATHS,
} from '../../app/src/engine/recipe.js';
import { simulate } from '../../app/src/engine/simulate.js';
import { nextTimes } from '../../app/src/engine/core/time.js';
import { deriveSeed } from '../../app/src/engine/core/philox.js';
import { fixtureNames, loadFixture, fakeResiduals } from './kernel.helpers.js';

const DAY = 86400000;
const LAST = Date.UTC(2026, 5, 30);

/** Sustituto de model.toRecipeVar: traduce `variable.model` sin calibrar nada. */
function fakeToRecipeVar(variable, fitted, times, { origin }) {
  const spec = variable.model;
  const H = times.length;
  const base = { id: variable.id, symbol: variable.symbol, name: variable.name, unit: variable.unit ?? '', spec };
  if (spec.family === 'det') return { ...base, kind: 'det', values: Float64Array.from({ length: H }, (_, k) => spec.det.value + k) };
  if (spec.family === 'iid') return { ...base, kind: 'iid', iid: spec.iid };
  const p = spec.params;
  const log = spec.transform === 'log';
  const level = fitted ? fitted.state.lastX : Math.log(50);
  return {
    ...base,
    kind: 'dynamic',
    transform: spec.transform,
    phi: spec.mean === 'rw' ? 1 : p.phi,
    d0: spec.mean === 'rw' ? 0 : (p.d0 ?? 0.3),
    vol: { type: spec.vol, sigma: p.sigma ?? null, omega: p.omega ?? null, alpha: p.alpha ?? null, beta: p.beta ?? null, gamma: p.gamma ?? undefined, lambda: NaN, absZMean: null, sigma2Next: fitted ? fitted.state.sigma2Next : (p.sigma ?? 1) ** 2 },
    innov: { dist: spec.dist, nu: spec.dist === 't' ? p.nu : null, sample: spec.dist === 'empirical' ? Float64Array.from(fakeResiduals(60)).reverse() : null },
    jumps: spec.jumps ? p.jump : null,
    center: Float64Array.from({ length: H }, (_, k) => level + (log ? 0.001 : 0.1) * (k + 1) + (origin - origin)),
  };
}

function dynModel(o = {}) {
  return {
    family: 'dynamic', transform: o.transform ?? 'log', seasonality: null, mean: o.mean ?? 'rw', vol: o.vol ?? 'const', dist: o.dist ?? 'normal',
    jumps: !!o.jump,
    drift: o.drift ?? { mode: 'hist' },
    params: { phi: o.phi ?? 0.9, d0: o.d0, sigma: o.sigma ?? 0.02, omega: o.omega, alpha: o.alpha, beta: o.beta, nu: o.nu, jump: o.jump ?? null },
    paramsSource: 'fit',
  };
}

function variable(id, model, extra = {}) {
  return { id, name: `Variable ${id}`, symbol: id.toUpperCase(), unit: 'EUR/MWh', kind: 'historical', freq: 'D', seriesId: `s_${id}`, model, ...extra };
}

function fit(lastT = LAST, o = {}) {
  return { state: { lastT, lastY: 50, lastX: Math.log(50), lastU: 0, sigma2Next: o.sigma2Next ?? 0.0004 } };
}

function project(variables, dependence = { mode: 'independent' }, settings = {}) {
  return {
    schema: 2, id: 'p1', name: 'Proyecto de prueba', createdAt: 1790000000000, updatedAt: 1790000500000,
    settings: { freq: 'D', nSteps: 30, nPaths: 500, seed: 20260101, start: { mode: 'afterHistory', date: null }, ...settings },
    variables,
    dependence: { method: 'pearson', order: variables.map((v) => v.id), matrix: null, manual: false, nu: 8, blockLength: 1, estimated: null, ...dependence },
  };
}

const deps = { toRecipeVar: fakeToRecipeVar };

function mulLLt(L) {
  const n = L.length;
  return L.map((_, i) => L.map((__, j) => { let s = 0; for (let c = 0; c < n; c++) s += L[i][c] * L[j][c]; return s; }));
}

test('estructura, eje temporal y JSON plano', async () => {
  const vars = [variable('a', dynModel()), variable('b', dynModel({ dist: 'empirical' })), variable('c', { family: 'det', det: { value: 7, points: null, interp: 'step' } }, { kind: 'deterministic' })];
  const fitted = { a: fit(), b: fit() };
  const recipe = await buildRecipe({ project: project(vars), fitted, aligned: null, deps });
  assert.equal(recipe.format, RECIPE_FORMAT);
  assert.equal(recipe.version, RECIPE_VERSION);
  assert.equal(recipe.meta.project, 'Proyecto de prueba');
  assert.equal(recipe.meta.app, 'Laboratorio de trayectorias');
  assert.equal(recipe.meta.createdAt, new Date(1790000500000).toISOString());
  assert.deepEqual(recipe.meta.notes, []);
  assert.deepEqual(recipe.settings, { freq: 'D', nSteps: 30, nPaths: 500, seed: 20260101, origin: LAST, times: Array.from(nextTimes(LAST, 'D', 30)) });
  assert.equal(recipe.settings.times[0], LAST + DAY);
  assert.deepEqual(recipe.variables.map((v) => [v.id, v.symbol, v.kind]), [['a', 'A', 'dynamic'], ['b', 'B', 'dynamic'], ['c', 'C', 'det']]);
  // JSON plano: sin arrays tipados, sin NaN ni undefined; ida y vuelta idéntica
  assert.deepEqual(JSON.parse(JSON.stringify(recipe)), recipe);
  assert.ok(Array.isArray(recipe.variables[0].center) && Array.isArray(recipe.variables[2].values));
  assert.equal(recipe.variables[0].vol.lambda, null);                   // NaN → null
  assert.ok(!('gamma' in recipe.variables[0].vol));                     // undefined se omite
  // la muestra empírica queda ordenada
  const sample = recipe.variables[1].innov.sample;
  assert.equal(sample.length, 60);
  for (let i = 1; i < sample.length; i++) assert.ok(sample[i] >= sample[i - 1]);
  assert.deepEqual(recipe.dependence, { mode: 'independent', ids: ['a', 'b'], matrix: null, chol: null, nu: null, hist: null });
  assert.equal(validateRecipe(recipe).ok, true);
  // la versión síncrona da lo mismo y `now` fija la fecha de creación
  const sync = buildRecipeSync({ project: project(vars), fitted, deps, now: '2027-01-02T03:04:05.000Z' });
  assert.equal(sync.meta.createdAt, '2027-01-02T03:04:05.000Z');
  assert.deepEqual(sync.variables, recipe.variables);
  assert.throws(() => buildRecipeSync({ project: project(vars), fitted }), /deps\.toRecipeVar/);
  // se puede simular tal cual
  const out = simulate(recipe, { pathCount: 3 });
  assert.equal(out.a.length, 90);
  assert.ok(out.a.every(Number.isFinite));
});

test('origen: último dato más reciente, fecha elegida y frecuencias', () => {
  const vars = [variable('a', dynModel()), variable('b', dynModel())];
  let recipe = buildRecipeSync({ project: project(vars), fitted: { a: fit(LAST), b: fit(LAST - 3 * DAY) }, deps });
  assert.equal(recipe.settings.origin, LAST);
  assert.equal(recipe.meta.notes.length, 1);
  assert.match(recipe.meta.notes[0], /no terminan todos en la misma fecha/);
  const date = Date.UTC(2027, 0, 1);
  recipe = buildRecipeSync({ project: project(vars, undefined, { start: { mode: 'date', date } }), fitted: { a: fit(), b: fit() }, deps });
  assert.equal(recipe.settings.origin, date);
  assert.equal(recipe.settings.times[0], date + DAY);
  // días laborables: salta el fin de semana (el 30/06/2026 es martes; +4 sesiones = lunes 6)
  recipe = buildRecipeSync({ project: project(vars, undefined, { freq: 'B', nSteps: 5 }), fitted: { a: fit(), b: fit() }, deps });
  assert.deepEqual(recipe.settings.times.map((t) => new Date(t).getUTCDay()), [3, 4, 5, 1, 2]);
  // sin históricos ni fecha → error; con fecha → vale
  const noHist = [variable('x', { family: 'iid', iid: { dist: 'uniform', params: { a: 0, b: 1 }, draw: 'perStep' } }, { kind: 'parametric' })];
  assert.throws(() => buildRecipeSync({ project: project(noHist), fitted: {}, deps }), /No hay fecha de inicio/);
  recipe = buildRecipeSync({ project: project(noHist, undefined, { start: { mode: 'afterHistory', date } }), fitted: {}, deps });
  assert.equal(recipe.settings.origin, date);
  assert.deepEqual(recipe.variables[0].iid, { dist: 'uniform', params: { min: 0, max: 1 }, draw: 'perStep' });   // alias → nombres canónicos
  // semilla de texto → entero de 32 bits
  recipe = buildRecipeSync({ project: project(vars, undefined, { seed: 'mi semilla' }), fitted: { a: fit(), b: fit() }, deps });
  assert.ok(Number.isInteger(recipe.settings.seed) && recipe.settings.seed >= 0 && recipe.settings.seed <= 4294967295);
});

test('errores de construcción: mensajes en castellano con la lista de errores', () => {
  const vars = [variable('a', dynModel())];
  const f = { a: fit() };
  assert.throws(() => buildRecipeSync({ project: project(vars, undefined, { nSteps: 0 }), fitted: f, deps }), /número de puntos/);
  assert.throws(() => buildRecipeSync({ project: project(vars, undefined, { nPaths: 2.5 }), fitted: f, deps }), /número de trayectorias/);
  assert.throws(() => buildRecipeSync({ project: project([]), fitted: {}, deps }), /no tiene variables/);
  assert.throws(() => buildRecipeSync({ project: project(vars, undefined, { freq: 'Z' }), fitted: f, deps }), /Frecuencia desconocida/);
  assert.throws(() => buildRecipeSync({ project: project(vars), fitted: f, deps: { toRecipeVar: () => { throw new Error('sin calibrar'); } } }), /No se ha podido preparar la variable «Variable a»: sin calibrar/);
  // símbolos repetidos → la validación final lo detecta
  const dup = [variable('a', dynModel()), variable('b', dynModel(), { symbol: 'A' })];
  assert.throws(() => buildRecipeSync({ project: project(dup), fitted: { a: fit(), b: fit() }, deps }), (err) => /símbolo repetido/.test(err.message) && Array.isArray(err.errors) && err.errors.length >= 1);
  const badIid = [variable('x', { family: 'iid', iid: { dist: 'triangular', params: { min: 0, mode: 9, max: 1 }, draw: 'perStep' } })];
  assert.throws(() => buildRecipeSync({ project: project(badIid, undefined, { start: { mode: 'date', date: LAST } }), fitted: {}, deps }), /la moda debe estar entre min y max/);
});

test('dependencia gaussiana y t: orden, Cholesky, variables fuera de la matriz y reparación', () => {
  const vars = [
    variable('a', dynModel()), variable('b', dynModel({ dist: 't', nu: 5 })), variable('c', dynModel()),
    variable('p', { family: 'iid', iid: { dist: 'gamma', params: { shape: 2, scale: 1 }, draw: 'perPath' } }),
    variable('s', { family: 'iid', iid: { dist: 'normal', params: { mu: 0, sigma: 1 }, draw: 'perStep' } }),
    variable('d', { family: 'det', det: { value: 1 } }),
  ];
  const fitted = { a: fit(), b: fit(), c: fit() };
  // la matriz del proyecto está en el orden c, a, b e incluye una variable sin shock por paso (p)
  const order = ['c', 'p', 'a', 'b'];
  const matrix = [
    [1, 0.9, 0.5, -0.2],
    [0.9, 1, 0.1, 0.1],
    [0.5, 0.1, 1, 0.3],
    [-0.2, 0.1, 0.3, 1],
  ];
  let recipe = buildRecipeSync({ project: project(vars, { mode: 'gaussian', order, matrix }), fitted, deps });
  const dep = recipe.dependence;
  assert.equal(dep.mode, 'gaussian');
  assert.deepEqual(dep.ids, ['c', 'a', 'b', 's']);              // orden del proyecto; las que faltan, al final
  assert.deepEqual(dep.matrix, [
    [1, 0.5, -0.2, 0],
    [0.5, 1, 0.3, 0],
    [-0.2, 0.3, 1, 0],
    [0, 0, 0, 1],
  ]);
  const LLt = mulLLt(dep.chol);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) assert.ok(Math.abs(LLt[i][j] - dep.matrix[i][j]) < 1e-14);
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) assert.equal(dep.chol[i][j], 0);
  assert.equal(dep.nu, null);
  assert.ok(recipe.meta.notes.some((n) => /Sin correlación definida para «Variable s»/.test(n)));
  assert.equal(validateRecipe(recipe).ok, true);

  // cópula t: grados de libertad
  recipe = buildRecipeSync({ project: project(vars, { mode: 't', order, matrix, nu: 6.5 }), fitted, deps });
  assert.equal(recipe.dependence.mode, 't');
  assert.equal(recipe.dependence.nu, 6.5);
  assert.throws(() => buildRecipeSync({ project: project(vars, { mode: 't', order, matrix, nu: 0 }), fitted, deps }), /grados de libertad/);

  // matriz no definida positiva → la válida más cercana, con nota
  const bad = [
    [1, 0.9, -0.9, 0],
    [0.9, 1, 0.9, 0],
    [-0.9, 0.9, 1, 0],
    [0, 0, 0, 1],
  ];
  recipe = buildRecipeSync({ project: project(vars, { mode: 'gaussian', order: ['a', 'b', 'c', 's'], matrix: bad }), fitted, deps });
  assert.ok(recipe.meta.notes.some((n) => /no es definida positiva/.test(n) && /Higham/.test(n)));
  const fixed = recipe.dependence.matrix;
  assert.ok(Math.abs(fixed[0][1] - 0.9) > 0.05 && Math.abs(fixed[0][1] - 0.9) < 0.45, `correlación reparada ${fixed[0][1]}`);
  for (let i = 0; i < 4; i++) { assert.equal(fixed[i][i], 1); for (let j = 0; j < 4; j++) assert.equal(fixed[i][j], fixed[j][i]); }
  const LLt2 = mulLLt(recipe.dependence.chol);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) assert.ok(Math.abs(LLt2[i][j] - fixed[i][j]) < 1e-12);
  assert.equal(validateRecipe(recipe).ok, true);
  assert.ok(simulate(recipe, { pathCount: 2 }).a.every(Number.isFinite));

  // asimétrica y fuera de rango → se simetriza y se recorta
  const odd = [[1, 0.4], [0.6, 1]];
  recipe = buildRecipeSync({ project: project(vars.slice(0, 2), { mode: 'gaussian', order: ['a', 'b'], matrix: odd }), fitted, deps });
  assert.equal(recipe.dependence.matrix[0][1], 0.5);
  recipe = buildRecipeSync({ project: project(vars.slice(0, 2), { mode: 'gaussian', order: ['a', 'b'], matrix: [[1, 1.7], [1.7, 1]] }), fitted, deps });
  assert.ok(recipe.meta.notes.some((n) => /recortado/.test(n)));
  assert.ok(Math.abs(recipe.dependence.matrix[0][1]) < 1);

  // sin matriz → identidad; una sola variable con shock → independiente
  recipe = buildRecipeSync({ project: project(vars.slice(0, 2), { mode: 'gaussian', order: [], matrix: null }), fitted, deps });
  assert.deepEqual(recipe.dependence.matrix, [[1, 0], [0, 1]]);
  recipe = buildRecipeSync({ project: project([vars[0], vars[3]], { mode: 't', order: ['a'], matrix: [[1]], nu: 5 }), fitted, deps });
  assert.equal(recipe.dependence.mode, 'independent');
  assert.ok(recipe.meta.notes.some((n) => /Solo hay una variable/.test(n)));
  // modo desconocido → independiente
  recipe = buildRecipeSync({ project: project(vars.slice(0, 2), { mode: 'rara' }), fitted, deps });
  assert.equal(recipe.dependence.mode, 'independent');
});

test('dependencia histórica: columnas de residuos alineados, filas no válidas y bloque', () => {
  const vars = [
    variable('a', dynModel()), variable('b', dynModel({ vol: 'garch', omega: 1e-6, alpha: 0.1, beta: 0.85 })), variable('c', dynModel()),
    variable('s', { family: 'iid', iid: { dist: 'uniform', params: { min: 0, max: 1 }, draw: 'perStep' } }),
  ];
  const fitted = { a: fit(), b: fit(), c: fit() };
  const rows = 40;
  const za = Float64Array.from({ length: rows }, (_, i) => Math.sin(i));
  const zb = Float64Array.from({ length: rows }, (_, i) => Math.cos(i));
  zb[7] = NaN;
  za[20] = Infinity;
  const aligned = { ids: ['b', 'a', 'zzz'], t: Float64Array.from({ length: rows }, (_, i) => LAST - (rows - i) * DAY), Z: [zb, za, new Float64Array(rows)] };
  const recipe = buildRecipeSync({ project: project(vars, { mode: 'historical', blockLength: 60 }), fitted, aligned, deps });
  const dep = recipe.dependence;
  assert.equal(dep.mode, 'historical');
  assert.deepEqual(dep.ids, ['a', 'b', 'c', 's']);
  assert.equal(dep.matrix, null);
  assert.equal(dep.hist.rows, rows - 2);
  assert.equal(dep.hist.blockLength, rows - 2);                    // recortado al nº de filas
  assert.deepEqual(Object.keys(dep.hist.Z).sort(), ['a', 'b']);
  assert.equal(dep.hist.Z.a.length, rows - 2);
  assert.equal(dep.hist.Z.a[7], Math.sin(8));                      // la fila 7 se ha descartado
  assert.equal(dep.hist.Z.b[0], 1);
  assert.ok(dep.hist.Z.a.every(Number.isFinite) && dep.hist.Z.b.every(Number.isFinite));
  const notes = recipe.meta.notes.join('\n');
  assert.match(notes, /Se han descartado 2 fechas/);
  assert.match(notes, /longitud de bloque se ha reducido a 38/);
  assert.match(notes, /Sin residuos históricos alineados para «Variable c»/);
  assert.equal(validateRecipe(recipe).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(recipe)), recipe);
  const out = simulate(recipe, { pathCount: 4 });
  assert.ok(out.a.every(Number.isFinite) && out.c.every(Number.isFinite));
  // sin alineación → error claro
  assert.throws(() => buildRecipeSync({ project: project(vars, { mode: 'historical' }), fitted, aligned: null, deps }), /residuos alineados/);
  assert.throws(() => buildRecipeSync({ project: project(vars, { mode: 'historical' }), fitted, aligned: { ids: ['zzz'], t: [], Z: [new Float64Array(5)] }, deps }), /Ninguna variable tiene residuos/);
  assert.throws(() => buildRecipeSync({ project: project(vars, { mode: 'historical' }), fitted, aligned: { ids: ['a'], t: [], Z: [Float64Array.of(1)] }, deps }), /fechas comunes suficientes/);
});

test('corrección de convexidad: la media de las trayectorias sigue la curva', () => {
  const curve = { mode: 'curve', curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'mean' } };
  const sigma = 0.05;
  const vars = [
    variable('mean_rw', dynModel({ sigma, drift: curve })),
    variable('mean_ar', dynModel({ mean: 'ar1', phi: 0.8, d0: 0.4, sigma, dist: 't', nu: 6, drift: curve })),
    variable('median', dynModel({ sigma, drift: { mode: 'curve', curve: { ...curve.curve, anchor: 'median' } } })),
    variable('level', dynModel({ transform: 'none', sigma: 2, drift: curve })),
    variable('hist', dynModel({ sigma })),
  ];
  const fitted = Object.fromEntries(vars.map((v) => [v.id, fit(LAST, { sigma2Next: v.model.transform === 'none' ? 4 : sigma * sigma })]));
  const H = 30;
  const raw = vars.map((v) => fakeToRecipeVar(v, fitted[v.id], Array.from(nextTimes(LAST, 'D', H)), { origin: LAST }));
  const matrix = [[1, 0.5, 0.2, 0, 0], [0.5, 1, 0.1, 0, 0], [0.2, 0.1, 1, 0, 0], [0, 0, 0, 1, 0], [0, 0, 0, 0, 1]];
  const recipe = buildRecipeSync({ project: project(vars, { mode: 'gaussian', matrix }), fitted, deps });
  assert.equal(PILOT_PATHS, 4000);
  const pilotSeed = deriveSeed(20260101, 'convexidad');
  assert.deepEqual(recipe.meta.convexity.map((c) => c.id), ['mean_rw', 'mean_ar']);
  for (const c of recipe.meta.convexity) {
    assert.equal(c.pilotPaths, 4000);
    assert.equal(c.pilotSeed, pilotSeed);
    assert.ok(c.last > 0 && c.max >= c.last - 1e-12 && c.first > 0);
  }
  assert.equal(recipe.meta.notes.filter((n) => /corrección de convexidad/.test(n)).length, 2);
  assert.ok(recipe.meta.notes.some((n) => /«Variable mean_ar»/.test(n) && /t de Student/.test(n)));
  // solo cambian las variables ancladas en media y en logaritmos
  for (const j of [2, 3, 4]) assert.deepEqual(recipe.variables[j].center, Array.from(raw[j].center));
  // paseo aleatorio normal: c_k = k·σ²/2 salvo error de muestreo de la tirada piloto
  const c0 = recipe.variables[0].center;
  for (const k of [0, 9, 29]) {
    const corr = raw[0].center[k] - c0[k];
    const theory = (k + 1) * sigma * sigma / 2;
    const se = Math.sqrt((Math.exp((k + 1) * sigma * sigma) - 1) / 4000);
    assert.ok(Math.abs(corr - theory) < 4.5 * se, `paso ${k + 1}: corrección ${corr} frente a ${theory}`);
  }
  // Con la tirada piloto (misma semilla derivada, variables a corregir e independientes), la
  // media sigue exactamente exp(centro original + φ^k·d0).
  const targets = recipe.variables.slice(0, 2);
  const pilot = {
    ...recipe,
    settings: { ...recipe.settings, seed: pilotSeed, nPaths: 4000 },
    variables: targets,
    dependence: { mode: 'independent', ids: targets.map((v) => v.id), matrix: null, chol: null, nu: null, hist: null },
  };
  const out = simulate(pilot);
  targets.forEach((v, j) => {
    for (const k of [0, 5, 29]) {
      let s = 0;
      for (let p = 0; p < 4000; p++) s += out[v.id][p * H + k];
      const target = Math.exp(raw[j].center[k] + v.phi ** (k + 1) * v.d0);
      assert.ok(Math.abs(s / 4000 / target - 1) < 1e-10, `${v.id} paso ${k + 1}: media piloto ${s / 4000} frente a ${target}`);
    }
  });
  // Con la semilla de producción y la cópula completa, la media sigue la curva salvo error de muestreo.
  const big = { ...recipe, settings: { ...recipe.settings, nPaths: 20000 } };
  const prod = simulate(big);
  for (const [j, id] of [[0, 'mean_rw'], [1, 'mean_ar']]) {
    const v = recipe.variables[j];
    const k = H - 1;
    let s = 0, s2 = 0;
    for (let p = 0; p < 20000; p++) { const y = prod[id][p * H + k]; s += y; s2 += y * y; }
    const mean = s / 20000;
    const sd = Math.sqrt(s2 / 20000 - mean * mean);
    const target = Math.exp(raw[j].center[k] + v.phi ** (k + 1) * v.d0);
    // error de la media de producción + error de la corrección (piloto de 4000)
    assert.ok(Math.abs(mean - target) < 4.5 * sd * Math.sqrt(1 / 20000 + 1 / 4000), `${id}: media ${mean} frente a la curva ${target}`);
  }
  // sin corrección, la media del paseo aleatorio se iría un k·σ²/2 por encima: la corrección es apreciable
  assert.ok(raw[0].center[H - 1] - c0[H - 1] > 0.03);

  // modo histórico: la tirada piloto usa los mismos residuos
  const rows = 80;
  const aligned = { ids: ['mean_rw', 'mean_ar'], t: new Float64Array(rows), Z: [Float64Array.from({ length: rows }, (_, i) => 1.4 * Math.sin(1 + 7 * i)), Float64Array.from({ length: rows }, (_, i) => 1.4 * Math.cos(3 * i))] };
  const rh = buildRecipeSync({ project: project(vars.slice(0, 2), { mode: 'historical', blockLength: 4 }), fitted, aligned, deps });
  assert.equal(rh.meta.convexity.length, 2);
  const ph = simulate({ ...rh, settings: { ...rh.settings, seed: pilotSeed, nPaths: 4000 } });
  let s = 0;
  for (let p = 0; p < 4000; p++) s += ph.mean_rw[p * H + H - 1];
  assert.ok(Math.abs(s / 4000 / Math.exp(raw[0].center[H - 1]) - 1) < 1e-10);
});

test('validateRecipe: todas las recetas de paridad son válidas', () => {
  for (const name of fixtureNames()) {
    const res = validateRecipe(loadFixture(name));
    assert.deepEqual(res, { ok: true, errors: [] }, name);
  }
});

test('validateRecipe: detecta cada tipo de incoherencia', () => {
  const base = () => loadFixture('mixed7_gauss');
  const expectError = (mutate, pattern) => {
    const r = base();
    mutate(r);
    const res = validateRecipe(r);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => pattern.test(e)), `se esperaba ${pattern} y hay: ${res.errors.join(' | ')}`);
  };
  assert.deepEqual(validateRecipe(null), { ok: false, errors: ['La receta está vacía.'] });
  expectError((r) => { r.format = 'otro'; }, /no es una receta/);
  expectError((r) => { r.version = 9; }, /Versión de receta/);
  expectError((r) => { delete r.settings; }, /Faltan los ajustes/);
  expectError((r) => { r.settings.nSteps = 0; }, /nSteps/);
  expectError((r) => { r.settings.nPaths = 1.5; }, /nPaths/);
  expectError((r) => { r.settings.seed = -1; }, /semilla/);
  expectError((r) => { r.settings.seed = 2 ** 32; }, /semilla/);
  expectError((r) => { r.settings.times.pop(); }, /Fechas de los puntos/);
  expectError((r) => { r.settings.times[3] = r.settings.times[2]; }, /crecientes/);
  expectError((r) => { r.variables = []; }, /no tiene variables/);
  expectError((r) => { r.variables[1].id = r.variables[0].id; }, /identificador repetido/);
  expectError((r) => { r.variables[1].symbol = r.variables[0].symbol; }, /símbolo repetido/);
  expectError((r) => { r.variables[1].symbol = '2gas'; }, /símbolo «2gas» no es válido/);
  expectError((r) => { r.variables[1].kind = 'x'; }, /tipo desconocido/);
  expectError((r) => { r.variables[0].transform = 'sqrt'; }, /transformación/);
  expectError((r) => { r.variables[0].phi = null; }, /falta phi/);
  expectError((r) => { r.variables[0].d0 = 'a'; }, /falta d0/);
  expectError((r) => { r.variables[0].center.pop(); }, /senda central: se esperaban 40 valores y hay 39/);
  expectError((r) => { r.variables[0].center[5] = null; }, /senda central: el valor del punto 6/);
  expectError((r) => { r.variables[0].vol.type = 'arch'; }, /tipo de volatilidad desconocido/);
  expectError((r) => { r.variables[0].vol.sigma = -1; }, /sigma debe ser/);
  expectError((r) => { r.variables[1].vol.sigma2Next = null; }, /varianza del primer paso/);
  expectError((r) => { r.variables[1].vol.beta = null; }, /faltan omega, alpha o beta/);
  expectError((r) => { r.variables[1].vol.alpha = -0.1; }, /alpha debe ser/);
  expectError((r) => { r.variables[3].vol.absZMean = null; }, /absZMean/);
  expectError((r) => { r.variables[4].vol.lambda = 1; }, /EWMA lambda/);
  expectError((r) => { r.variables[1].innov.nu = 2; }, /más de 2 grados de libertad/);
  expectError((r) => { r.variables[4].innov.sample = []; }, /faltan los residuos/);
  expectError((r) => { r.variables[4].innov.sample.reverse(); }, /ordenada de menor a mayor/);
  expectError((r) => { r.variables[0].innov.dist = 'cauchy'; }, /distribución de innovaciones desconocida/);
  expectError((r) => { r.variables[0].jumps.lambda = -1; }, /frecuencia de saltos/);
  expectError((r) => { r.variables[0].jumps.sigma = -1; }, /dispersión de los saltos/);
  expectError((r) => { r.variables[5].iid.dist = 'zeta'; }, /distribución desconocida/);
  expectError((r) => { r.variables[5].iid.draw = 'aveces'; }, /sorteo debe ser/);
  expectError((r) => { r.variables[5].iid.params = { a: 0, c: 0.2, b: 1 }; }, /falta el parámetro «min»/);
  expectError((r) => { r.variables[5].iid.params.mode = 5; }, /moda/);
  expectError((r) => { r.dependence.mode = 'x'; }, /Modo de dependencia desconocido/);
  expectError((r) => { r.dependence.ids.pop(); }, /dependence\.ids debe contener/);
  expectError((r) => { r.dependence.ids[0] = 'prima'; }, /dependence\.ids debe contener/);
  expectError((r) => { r.dependence.chol = null; }, /deben ser 6×6/);
  expectError((r) => { r.dependence.matrix[0][0] = 0.9; }, /diagonal/);
  expectError((r) => { r.dependence.matrix[0][1] = 0.1; }, /simétrica/);
  expectError((r) => { r.dependence.chol[0][1] = 0.1; }, /triangular inferior/);
  expectError((r) => { r.dependence.chol[2][1] += 0.01; }, /L·Lᵀ ≠ R/);
  expectError((r) => { r.dependence.mode = 't'; r.dependence.nu = null; }, /cópula t necesita grados de libertad/);
  expectError((r) => { r.dependence.mode = 'historical'; }, /tabla de residuos/);
  const hist = () => loadFixture('mixed7_hist');
  const expectHist = (mutate, pattern) => {
    const r = hist();
    mutate(r);
    const res = validateRecipe(r);
    assert.ok(!res.ok && res.errors.some((e) => pattern.test(e)), res.errors.join(' | '));
  };
  expectHist((r) => { r.dependence.hist.blockLength = 0; }, /longitud de bloque/);
  expectHist((r) => { r.dependence.hist.blockLength = 501; }, /longitud de bloque/);
  expectHist((r) => { r.dependence.hist.Z.gas.pop(); }, /Residuos históricos de «Variable gas»/);
  expectHist((r) => { r.dependence.hist.Z.eolica = r.dependence.hist.Z.gas; }, /no corresponde a ninguna variable dinámica/);
  expectHist((r) => { r.dependence.hist.Z.nada = r.dependence.hist.Z.gas; }, /no corresponde a ninguna variable dinámica/);
});

test('recipeSize', () => {
  const r = loadFixture('big_garch_t');
  assert.deepEqual(recipeSize(r), { values: 2000 * 90 * 7, bytesFloat64: 2000 * 90 * 7 * 8, bytesFloat32: 2000 * 90 * 7 * 4, nPaths: 2000, nSteps: 90, nVars: 7 });
  assert.equal(recipeSize({}).values, 0);
});
