// Genera las recetas de prueba de tests/parity/recipes/ (deterministas; se versionan).
// Uso:  node tests/parity/make_fixtures.mjs
//
// Cada receta lleva RecipeVars hechos a mano (no pasan por model.js) y cubre una parte del
// núcleo: modos de dependencia × distribuciones × volatilidades × transformaciones, saltos,
// variables iid por paso y por trayectoria, deterministas y casos límite.
// `meta.test = { pathStart, pathCount }` dice qué trayectorias compara el corredor de paridad.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng } from '../../app/src/engine/core/rng.js';
import { cholesky } from '../../app/src/engine/core/linalg.js';
import { lgamma } from '../../app/src/engine/core/special.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'recipes');
const DAY = 86400000;
const ORIGIN = Date.UTC(2026, 11, 31);

const absZNormal = Math.sqrt(2 / Math.PI);
const absZT = (nu) => 2 * Math.sqrt(nu - 2) * Math.exp(lgamma((nu + 1) / 2) - lgamma(nu / 2)) / ((nu - 1) * Math.sqrt(Math.PI));

function settings(nSteps, nPaths, seed, freq = 'D') {
  const stepMs = freq === 'H' ? 3600000 : DAY;
  return { freq, nSteps, nPaths, seed, origin: ORIGIN, times: Array.from({ length: nSteps }, (_, k) => ORIGIN + (k + 1) * stepMs) };
}

function empiricalSample(rng, n) {
  // residuos estandarizados con asimetría y colas: mezcla de normales, centrada y escalada
  const x = Array.from({ length: n }, () => (rng.next() < 0.9 ? rng.normal() * 0.8 : rng.normal() * 2.2 - 0.6));
  const m = x.reduce((a, b) => a + b, 0) / n;
  const s = Math.sqrt(x.reduce((a, b) => a + (b - m) * (b - m), 0) / n);
  return x.map((v) => (v - m) / s).sort((a, b) => a - b);
}

function center(nSteps, { log, level, drift = 0, amp = 0 }) {
  return Array.from({ length: nSteps }, (_, k) => {
    const base = log ? Math.log(level) : level;
    return base + drift * (k + 1) + amp * Math.sin((2 * Math.PI * (k + 1)) / 7);
  });
}

function volBlock(type, { log, dist, nu }) {
  const s = log ? 1 : 60;                    // escala: en nivel las cifras son ~60 veces mayores
  const absZMean = dist === 't' ? absZT(nu) : absZNormal;
  switch (type) {
    case 'const': return { type, sigma: 0.021 * s, omega: null, alpha: null, beta: null, gamma: null, lambda: null, absZMean: null, sigma2Next: (0.021 * s) ** 2 };
    case 'ewma': return { type, sigma: null, omega: null, alpha: null, beta: null, gamma: null, lambda: 0.94, absZMean: null, sigma2Next: 0.0005 * s * s };
    case 'garch': return { type, sigma: null, omega: 2.5e-6 * s * s, alpha: 0.085, beta: 0.9, gamma: null, lambda: null, absZMean: null, sigma2Next: 0.00062 * s * s };
    case 'gjr': return { type, sigma: null, omega: 3.1e-6 * s * s, alpha: 0.03, beta: 0.88, gamma: 0.11, lambda: null, absZMean: null, sigma2Next: 0.00041 * s * s };
    case 'egarch': return { type, sigma: null, omega: -0.24 + 0.03 * 2 * Math.log(s), alpha: 0.16, beta: 0.97, gamma: -0.07, lambda: null, absZMean, sigma2Next: 0.00035 * s * s };
    default: throw new Error(type);
  }
}

function dyn(id, nSteps, o, rng) {
  const log = o.transform !== 'none';
  const dist = o.dist ?? 'normal';
  const nu = o.nu ?? null;
  const mean = o.mean ?? 'rw';
  const vol = o.volBlock ?? volBlock(o.vol ?? 'const', { log, dist, nu });
  return {
    id, symbol: id.toUpperCase(), name: `Variable ${id}`, unit: log ? 'EUR/MWh' : 'EUR',
    kind: 'dynamic',
    spec: { family: 'dynamic', transform: log ? 'log' : 'none', mean, vol: vol.type, dist, jumps: !!o.jumps },
    transform: log ? 'log' : 'none',
    phi: mean === 'rw' ? 1 : (o.phi ?? 0.91),
    d0: o.d0 ?? (mean === 'rw' ? 0 : (log ? 0.18 : -7.5)),
    vol,
    innov: { dist, nu: dist === 't' ? nu : null, sample: dist === 'empirical' ? empiricalSample(rng, o.sampleSize ?? 257) : null },
    jumps: o.jumps ?? null,
    center: o.center ?? center(nSteps, { log, level: o.level ?? 55, drift: o.drift ?? (log ? 0.0004 : 0.02), amp: o.amp ?? (log ? 0.05 : 2) }),
  };
}

function iid(id, dist, params, draw = 'perStep') {
  return { id, symbol: id.toUpperCase(), name: `Variable ${id}`, unit: '', kind: 'iid', spec: { family: 'iid', iid: { dist, params, draw } }, iid: { dist, params, draw } };
}

function det(id, nSteps) {
  return { id, symbol: id.toUpperCase(), name: `Variable ${id}`, unit: '', kind: 'det', spec: { family: 'det' }, values: Array.from({ length: nSteps }, (_, k) => 100 + 0.5 * k - 0.01 * k * k) };
}

function isShocked(v) {
  return v.kind === 'dynamic' || (v.kind === 'iid' && v.iid.draw !== 'perPath');
}

/** Matriz de correlación válida de tamaño n (cargas factoriales aleatorias). */
function randomCorr(rng, n, k = 3) {
  const B = Array.from({ length: n }, () => Array.from({ length: k }, () => rng.normal()));
  const R = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let s = i === j ? 0.6 : 0;
      for (let f = 0; f < k; f++) s += B[i][f] * B[j][f];
      R[i][j] = s;
    }
  }
  const d = R.map((row, i) => Math.sqrt(row[i]));
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) R[i][j] = i === j ? 1 : R[i][j] / (d[i] * d[j]);
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) R[i][j] = R[j][i];
  return R;
}

function dependence(mode, variables, rng, o = {}) {
  const shocked = variables.filter(isShocked);
  // orden distinto del de las variables para ejercitar la distinción ids ↔ posición
  const ids = shocked.map((v) => v.id);
  if (o.shuffle !== false) for (let i = ids.length - 1; i > 0; i--) { const j = rng.int(i + 1); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  const dep = { mode, ids, matrix: null, chol: null, nu: null, hist: null };
  if (mode === 'gaussian' || mode === 't') {
    dep.matrix = o.matrix ?? randomCorr(rng, ids.length);
    dep.chol = cholesky(dep.matrix);
    if (!dep.chol) throw new Error('matriz no definida positiva');
    if (mode === 't') dep.nu = o.nu;
  } else if (mode === 'historical') {
    const rows = o.rows;
    const Z = {};
    const without = new Set(o.without ?? []);
    // residuos "históricos" con correlación entre columnas y colas gruesas
    const common = Array.from({ length: rows }, () => rng.normal());
    for (const v of shocked) {
      if (v.kind !== 'dynamic' || without.has(v.id)) continue;
      const load = 0.3 + 0.5 * rng.next();
      Z[v.id] = common.map((c) => {
        const e = rng.normal() * (rng.next() < 0.05 ? 3 : 1);
        return load * c + Math.sqrt(1 - load * load) * e;
      });
    }
    dep.hist = { rows, blockLength: o.blockLength, Z };
  }
  return dep;
}

function recipe(name, st, variables, dep, test = {}) {
  return {
    format: 'riesgo-lab/receta', version: 1,
    meta: { project: `paridad/${name}`, createdAt: '2026-12-22T00:00:00.000Z', app: 'Laboratorio de trayectorias', notes: [], test: { pathStart: 0, pathCount: st.nPaths, ...test } },
    settings: st,
    variables,
    dependence: dep,
  };
}

const VOLS = ['const', 'ewma', 'garch', 'gjr', 'egarch'];
const DISTS = ['normal', 't', 'empirical'];

/** 15 variables dinámicas: cada volatilidad × cada distribución, alternando media y transformación. */
function dynGrid(H, rng, { nuList = [4.2, 7.5, 30, 2.6, 12.5], prefix = 'd' } = {}) {
  const out = [];
  let i = 0;
  for (const vol of VOLS) {
    for (const dist of DISTS) {
      const mean = i % 2 === 0 ? 'rw' : 'ar1';
      const transform = i % 3 === 0 ? 'none' : 'log';
      out.push(dyn(`${prefix}_${vol}_${dist}`, H, { vol, dist, mean, transform, nu: nuList[out.length % nuList.length], d0: i % 4 === 2 ? 0.07 * (transform === 'log' ? 1 : 40) : undefined }, rng));
      i++;
    }
  }
  return out;
}

function iidAll(prefix, draw) {
  return [
    iid(`${prefix}_normal`, 'normal', { mu: 5, sigma: 2 }, draw),
    iid(`${prefix}_lognormal`, 'lognormal', { mu: 0.5, sigma: 0.4 }, draw),
    iid(`${prefix}_t`, 't', { nu: 5, loc: 1, scale: 2 }, draw),
    iid(`${prefix}_uniform`, 'uniform', { min: 2, max: 7 }, draw),
    iid(`${prefix}_triangular`, 'triangular', { min: 1, mode: 3, max: 8 }, draw),
    iid(`${prefix}_pert`, 'pert', { min: 1, mode: 3, max: 8, lambda: 4 }, draw),
    iid(`${prefix}_beta`, 'beta', { alpha: 2, beta: 5, min: 0, max: 1 }, draw),
    iid(`${prefix}_beta2`, 'beta', { alpha: 0.7, beta: 0.4, min: 10, max: 20 }, draw),
    iid(`${prefix}_gamma`, 'gamma', { shape: 2.5, scale: 1.5 }, draw),
    iid(`${prefix}_gamma2`, 'gamma', { shape: 0.6, scale: 2 }, draw),
    iid(`${prefix}_weibull`, 'weibull', { shape: 1.8, scale: 3 }, draw),
    iid(`${prefix}_exponential`, 'exponential', { rate: 0.4 }, draw),
    iid(`${prefix}_bernoulli`, 'bernoulli', { p: 0.3 }, draw),
    iid(`${prefix}_poisson`, 'poisson', { lambda: 2.2 }, draw),
    iid(`${prefix}_poisson2`, 'poisson', { lambda: 45.5 }, draw),
    iid(`${prefix}_empirical`, 'empirical', { sample: [-3.1, -1.2, -0.4, 0, 0.3, 0.35, 0.9, 1.7, 2.2, 6.5] }, draw),
  ];
}

const fixtures = [];
const N = 64, H = 40;

{ // 1. independiente, dinámicas
  const rng = createRng('fx', 1);
  const vars = [...dynGrid(H, rng), dyn('d_jump', H, { jumps: { lambda: 0.08, mu: 0.12, sigma: 0.25 }, mean: 'ar1' }, rng)];
  fixtures.push(['indep_dyn', recipe('indep_dyn', settings(H, N, 20260101), vars, dependence('independent', vars, rng))]);
}
{ // 2. independiente, iid por paso y por trayectoria, determinista
  const rng = createRng('fx', 2);
  const vars = [...iidAll('s', 'perStep'), det('det1', H), ...iidAll('p', 'perPath')];
  fixtures.push(['indep_iid', recipe('indep_iid', settings(H, N, 7), vars, dependence('independent', vars, rng))]);
}
{ // 3. cópula gaussiana, dinámicas
  const rng = createRng('fx', 3);
  const vars = [...dynGrid(H, rng), dyn('d_jump', H, { jumps: { lambda: 0.4, mu: -0.05, sigma: 0.1 }, dist: 't', nu: 5 }, rng)];
  fixtures.push(['gauss_dyn', recipe('gauss_dyn', settings(H, N, 123456789), vars, dependence('gaussian', vars, rng))]);
}
{ // 4. cópula gaussiana, iid por paso dentro de la cópula + por trayectoria + det + dinámicas
  const rng = createRng('fx', 4);
  const vars = [det('det1', H), ...iidAll('s', 'perStep'), dyn('d_a', H, { vol: 'garch', dist: 't', nu: 6 }, rng), ...iidAll('p', 'perPath').slice(0, 6), dyn('d_b', H, { mean: 'ar1', transform: 'none', dist: 'empirical' }, rng)];
  fixtures.push(['gauss_iid', recipe('gauss_iid', settings(H, N, 99), vars, dependence('gaussian', vars, rng))]);
}
{ // 5. cópula t (ν = 4), dinámicas; incluye marginales t con el mismo ν (atajo) y con otro
  const rng = createRng('fx', 5);
  const vars = [...dynGrid(H, rng, { nuList: [4, 7.5, 4, 30, 2.6] }), dyn('d_jump', H, { jumps: { lambda: 1.5, mu: 0.02, sigma: 0.06 }, transform: 'none', level: 3, amp: 0.1, drift: 0 }, rng)];
  fixtures.push(['t4_dyn', recipe('t4_dyn', settings(H, N, 4242), vars, dependence('t', vars, rng, { nu: 4 }))]);
}
{ // 6. cópula t (ν = 12,5), iid por paso (una t con el mismo ν) + dinámicas
  const rng = createRng('fx', 6);
  const vars = [...iidAll('s', 'perStep'), iid('s_t_same', 't', { nu: 12.5, loc: -1, scale: 0.5 }), dyn('d_a', H, { vol: 'egarch', dist: 't', nu: 12.5 }, rng), dyn('d_b', H, { vol: 'gjr', dist: 'normal', mean: 'ar1' }, rng), iid('p_gamma', 'gamma', { shape: 3, scale: 2 }, 'perPath')];
  fixtures.push(['t12_iid', recipe('t12_iid', settings(H, N, 31337), vars, dependence('t', vars, rng, { nu: 12.5 }))]);
}
{ // 7. cópula t con pocos grados de libertad (ν = 2,5) y con muchos (ν = 60)
  for (const nu of [2.5, 60]) {
    const rng = createRng('fx', 7 + nu);
    const vars = [dyn('d_n', H, { vol: 'garch' }, rng), dyn('d_t', H, { vol: 'const', dist: 't', nu: 3.3, mean: 'ar1' }, rng), dyn('d_e', H, { vol: 'ewma', dist: 'empirical', transform: 'none' }, rng), iid('s_gamma', 'gamma', { shape: 1.2, scale: 1 }), iid('s_uniform', 'uniform', { min: -1, max: 1 })];
    fixtures.push([`t${String(nu).replace('.', 'p')}_mix`, recipe(`t${nu}`, settings(H, N, 555 + Math.round(nu)), vars, dependence('t', vars, rng, { nu }))]);
  }
}
{ // 8. histórica, bloque 1; dos dinámicas y las iid sin columna en Z
  const rng = createRng('fx', 8);
  const vars = [...dynGrid(H, rng), dyn('d_jump', H, { jumps: { lambda: 0.2, mu: 0.1, sigma: 0.3 } }, rng), iid('s_pert', 'pert', { min: 0, mode: 2, max: 10, lambda: 4 }), iid('s_normal', 'normal', { mu: 0, sigma: 1 }), iid('p_beta', 'beta', { alpha: 3, beta: 2, min: 0, max: 1 }, 'perPath'), det('det1', H)];
  fixtures.push(['hist_b1', recipe('hist_b1', settings(H, N, 2027), vars, dependence('historical', vars, rng, { rows: 311, blockLength: 1, without: ['d_garch_t', 'd_const_empirical'] }))]);
}
{ // 9. histórica por bloques (longitud media 5) con pocas filas (da la vuelta al final)
  const rng = createRng('fx', 9);
  const vars = [...dynGrid(H, rng).slice(0, 9), iid('s_weibull', 'weibull', { shape: 2, scale: 1 }), det('det1', H)];
  fixtures.push(['hist_b5', recipe('hist_b5', settings(H, N, 2028), vars, dependence('historical', vars, rng, { rows: 37, blockLength: 5, without: ['d_ewma_t'] }))]);
}
{ // 10. saltos: intensidades de 0,02 a 6 por paso, con y sin reversión, log y nivel
  const rng = createRng('fx', 10);
  const vars = [
    dyn('j_rare', H, { jumps: { lambda: 0.02, mu: 0.3, sigma: 0.4 } }, rng),
    dyn('j_mid', H, { jumps: { lambda: 0.3, mu: -0.1, sigma: 0.2 }, mean: 'ar1' }, rng),
    dyn('j_many', H, { jumps: { lambda: 1.5, mu: 0.01, sigma: 0.05 }, dist: 't', nu: 5 }, rng),
    dyn('j_lots', H, { jumps: { lambda: 6, mu: 0.4, sigma: 1.5 }, transform: 'none', mean: 'ar1', phi: 0.8 }, rng),
    dyn('j_emp', H, { jumps: { lambda: 0.15, mu: 0, sigma: 0.5 }, dist: 'empirical' }, rng),
    dyn('j_zero', H, { jumps: { lambda: 0, mu: 0.3, sigma: 0.4 } }, rng),
    dyn('j_garch', H, { jumps: { lambda: 0.1, mu: 0.05, sigma: 0.1 }, vol: 'garch' }, rng),
  ];
  fixtures.push(['jumps', recipe('jumps', settings(H, N, 606060), vars, dependence('gaussian', vars, rng))]);
}
{ // 11. caso mixto de 7 variables (mercado energético), en los tres modos con dependencia
  const build = (rng) => {
    const Hm = 40;
    return [
      dyn('spot', Hm, { transform: 'log', mean: 'ar1', phi: 0.86, d0: 0.22, vol: 'const', dist: 'normal', jumps: { lambda: 0.06, mu: 0.25, sigma: 0.35 }, level: 62, amp: 0.12 }, rng),
      dyn('gas', Hm, { transform: 'log', mean: 'rw', vol: 'garch', dist: 't', nu: 5.4, level: 31 }, rng),
      dyn('co2', Hm, { transform: 'log', mean: 'rw', vol: 'gjr', dist: 't', nu: 8.1, level: 74 }, rng),
      dyn('brent', Hm, { transform: 'log', mean: 'rw', vol: 'egarch', dist: 'normal', level: 78 }, rng),
      dyn('spread', Hm, { transform: 'none', mean: 'ar1', phi: 0.93, d0: -4.2, vol: 'ewma', dist: 'empirical', level: 6, amp: 1.5, drift: 0 }, rng),
      iid('eolica', 'pert', { min: 0.05, mode: 0.24, max: 0.7, lambda: 4 }, 'perStep'),
      iid('prima', 'triangular', { min: 1, mode: 2.5, max: 6 }, 'perPath'),
    ];
  };
  const R = [
    [1, 0.55, 0.35, 0.2, 0.6, -0.45],
    [0.55, 1, 0.4, 0.45, 0.1, -0.1],
    [0.35, 0.4, 1, 0.3, 0.05, -0.05],
    [0.2, 0.45, 0.3, 1, 0, 0],
    [0.6, 0.1, 0.05, 0, 1, -0.3],
    [-0.45, -0.1, -0.05, 0, -0.3, 1],
  ];
  let rng = createRng('fx', 11);
  let vars = build(rng);
  fixtures.push(['mixed7_gauss', recipe('mixed7_gauss', settings(40, N, 20270101), vars, dependence('gaussian', vars, rng, { matrix: R, shuffle: false }))]);
  rng = createRng('fx', 11);
  vars = build(rng);
  fixtures.push(['mixed7_t', recipe('mixed7_t', settings(40, N, 20270101), vars, dependence('t', vars, rng, { matrix: R, nu: 6, shuffle: false }))]);
  rng = createRng('fx', 11);
  vars = build(rng);
  fixtures.push(['mixed7_hist', recipe('mixed7_hist', settings(40, N, 20270101), vars, dependence('historical', vars, rng, { rows: 500, blockLength: 3 }))]);
}
{ // 12. casos límite
  let rng = createRng('fx', 12);
  // un solo paso
  let vars = [dyn('a', 1, { vol: 'garch', dist: 't', nu: 4 }, rng), iid('b', 'gamma', { shape: 2, scale: 1 }), iid('c', 'uniform', { min: 0, max: 1 }, 'perPath')];
  fixtures.push(['edge_one_step', recipe('edge_one_step', settings(1, 200, 1), vars, dependence('gaussian', vars, rng))]);
  // horizonte largo (contador de paso alto), horario
  vars = [dyn('a', 3000, { vol: 'garch', dist: 't', nu: 6, mean: 'ar1', drift: 0 }, rng), dyn('b', 3000, { vol: 'egarch', dist: 'normal', drift: 0 }, rng), dyn('c', 3000, { vol: 'ewma', dist: 'empirical', transform: 'none', drift: 0 }, rng)];
  fixtures.push(['edge_long', recipe('edge_long', settings(3000, 6, 0, 'H'), vars, dependence('t', vars, rng, { nu: 7 }))]);
  // semilla máxima y trayectorias muy altas (contador de trayectoria alto)
  vars = [dyn('a', 25, { vol: 'gjr', dist: 't', nu: 9 }, rng), dyn('b', 25, { mean: 'ar1', dist: 'normal', jumps: { lambda: 0.5, mu: 0.1, sigma: 0.2 } }, rng), iid('c', 'poisson', { lambda: 3 })];
  fixtures.push(['edge_seed_path', recipe('edge_seed_path', settings(25, 50, 4294967295), vars, dependence('gaussian', vars, rng), { pathStart: 4000000000, pathCount: 50 })]);
  // muchas variables (flujos altos) y muestras empíricas mínimas; grados de libertad extremos
  vars = [];
  for (let i = 0; i < 40; i++) {
    const dist = DISTS[i % 3];
    vars.push(dyn(`v${i}`, 12, { vol: VOLS[i % 5], dist, nu: [2.05, 3, 200, 45][i % 4], mean: i % 2 ? 'ar1' : 'rw', transform: i % 4 === 0 ? 'none' : 'log', sampleSize: i % 6 === 2 ? 1 + (i % 3) : 64 }, rng));
  }
  fixtures.push(['edge_many_vars', recipe('edge_many_vars', settings(12, N, 77), vars, dependence('gaussian', vars, rng))]);
  // d0 ≠ 0 con paseo aleatorio, phi negativo, volatilidad nula, bloque = filas
  vars = [dyn('a', 30, { mean: 'rw', d0: 0.4 }, rng), dyn('b', 30, { mean: 'ar1', phi: -0.6, d0: -0.3, vol: 'garch' }, rng), dyn('c', 30, { volBlock: { type: 'const', sigma: 0, omega: null, alpha: null, beta: null, gamma: null, lambda: null, absZMean: null, sigma2Next: 0 } }, rng), dyn('d', 30, { volBlock: { type: 'const', sigma: 0.03, omega: null, alpha: null, beta: null, gamma: null, lambda: null, absZMean: null, sigma2Next: 0.01 } }, rng)];
  fixtures.push(['edge_misc', recipe('edge_misc', settings(30, N, 'semilla de texto'), vars, dependence('historical', vars, rng, { rows: 9, blockLength: 9 }))]);
}
{ // 12 bis. t de Student con grados de libertad enteros (ν = 4 exacto incluido) y muchas tiradas:
  // scipy.special.stdtrit pierde precisión justo ahí (errores de hasta 1e-5 con ν = 4), así que
  // estas recetas vigilan que nucleo.py no dependa de esa función. Y cópula t con ν = 1 y 2
  // (scipy.special.stdtr falla cerca de 0 con ν = 1).
  const Ht = 40;
  const build = (rng) => [
    ...[3, 4, 5, 6, 8, 10].map((nu) => dyn(`t${nu}`, Ht, { dist: 't', nu, vol: 'const', mean: nu % 2 ? 'ar1' : 'rw' }, rng)),
    iid('s_t4', 't', { nu: 4, loc: 0, scale: 1 }),
    iid('s_t1', 't', { nu: 1, loc: 10, scale: 0.01 }),
    iid('p_t4', 't', { nu: 4, loc: 2, scale: 3 }, 'perPath'),
  ];
  let rng = createRng('fx', 121);
  let vars = build(rng);
  fixtures.push(['t_int_gauss', recipe('t_int_gauss', settings(Ht, 1500, 44), vars, dependence('gaussian', vars, rng))]);
  rng = createRng('fx', 121);
  vars = build(rng);
  fixtures.push(['t_int_indep', recipe('t_int_indep', settings(Ht, 1500, 45), vars, dependence('independent', vars, rng))]);
  for (const nu of [1, 2]) {
    rng = createRng('fx', 122 + nu);
    vars = [dyn('n', Ht, { vol: 'const' }, rng), dyn('t4', Ht, { dist: 't', nu: 4, vol: 'garch' }, rng), dyn('e', Ht, { dist: 'empirical', transform: 'none' }, rng), iid('s_exp', 'exponential', { rate: 2 }), iid('s_t1', 't', { nu: 1, loc: 0, scale: 1 })];
    fixtures.push([`t${nu}_copula`, recipe(`t${nu}_copula`, settings(Ht, 800, 46 + nu), vars, dependence('t', vars, rng, { nu }))]);
  }
}
{ // 13. tirada grande: 7 variables GARCH-t con cópula gaussiana (el caso de rendimiento)
  const rng = createRng('fx', 13);
  const Hb = 90;
  const vars = Array.from({ length: 7 }, (_, i) => dyn(`g${i + 1}`, Hb, { vol: 'garch', dist: 't', nu: 4.5 + i, transform: 'log', mean: i % 2 ? 'ar1' : 'rw', level: 40 + 10 * i }, rng));
  fixtures.push(['big_garch_t', recipe('big_garch_t', settings(Hb, 2000, 20261222), vars, dependence('gaussian', vars, rng))]);
}

fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.json')) fs.unlinkSync(path.join(OUT, f));
for (const [name, rec] of fixtures) {
  // números con 17 cifras: JSON.stringify ya escribe la representación exacta más corta
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(rec));
}
console.log(`${fixtures.length} recetas escritas en ${OUT}`);
