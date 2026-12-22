// Tests de engine/diagnostics.js.
// Ejecutar desde riesgo-lab/:  node --test tests/engine/diagnostics.test.js
//
// Tres bloques:
//   A. Cifras frente a tests/reference/tests.json (statsmodels / scipy / pandas; lo genera
//      tests/reference/gen_tests.py): bloques de nivel y rendimientos, estacionalidad,
//      serie desestacionalizada, ajuste t, saltos. Tolerancia 1e-7 relativa salvo indicación
//      (el ajuste t se compara a 1e-4: la referencia es un optimizador numérico).
//   B. Los cuatro ficheros de ejemplo de app/data: todos los campos del contrato presentes
//      y con sentido, y los flags que debe dar cada uno.
//   C. Series sintéticas con propiedades conocidas, entradas raras y tiempos.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  diagnose, summarizeDiagnostics, DIAG_THRESHOLDS, fitStudentT, detectJumps, measureSeasonality,
} from '../../app/src/engine/diagnostics.js';
import { normInv } from '../../app/src/engine/core/special.js';

const REF = JSON.parse(readFileSync(new URL('../reference/tests.json', import.meta.url), 'utf8'));
const DATA = new URL('../../app/data/', import.meta.url);
const DAY = 86_400_000;
const HOUR = 3_600_000;

// ───────────────────────── datos de ejemplo ─────────────────────────

function rows(file, skip) {
  return readFileSync(new URL(file, DATA), 'utf8').split(/\r?\n/).filter((l) => l.trim()).slice(skip + 1).map((l) => l.split(';'));
}
const num = (s) => Number(s.replace(',', '.'));
function dmy(s) {
  const [d, m, y] = s.split('/').map(Number);
  return Date.UTC(y, m - 1, d);
}

function loadExamples() {
  const out = {};
  let r = rows('spot_es_diario.csv', 2);
  out.diario = { t: Float64Array.from(r, (x) => dmy(x[0])), y: Float64Array.from(r, (x) => num(x[1])), freq: 'D' };
  // Fecha;Hora;Precio — hora 1…24 (25 el día del cambio de octubre) → fecha + (hora − 1) h
  r = rows('spot_es_horario.csv', 0);
  out.horario = { t: Float64Array.from(r, (x) => dmy(x[0]) + (Number(x[1]) - 1) * HOUR), y: Float64Array.from(r, (x) => num(x[2])), freq: 'H' };
  r = rows('spot_es_cuartohorario.csv', 0);
  out.cuartohorario = {
    t: Float64Array.from(r, (x) => {
      const [d, hm] = x[0].split(' ');
      const [h, m] = hm.split(':').map(Number);
      return dmy(d) + h * HOUR + m * 60_000;
    }),
    y: Float64Array.from(r, (x) => num(x[1])),
    freq: 'QH',
  };
  r = rows('futuros_sinteticos.csv', 0);
  out.futuros = [1, 2, 3].map((j) => ({ t: Float64Array.from(r, (x) => dmy(x[0])), y: Float64Array.from(r, (x) => num(x[j])), freq: 'B' }));
  return out;
}

const EX = loadExamples();
const timings = {};
function timed(name, fn) {
  const t0 = performance.now();
  const out = fn();
  timings[name] = performance.now() - t0;
  return out;
}
// Una pasada previa para que los tiempos que se publican no incluyan la compilación JIT.
diagnose(EX.futuros[0]);
diagnose(EX.cuartohorario);
const D = {
  diario: timed('spot_es_diario (1 818)', () => diagnose(EX.diario)),
  horario: timed('spot_es_horario (17 520)', () => diagnose(EX.horario)),
  cuartohorario: timed('spot_es_cuartohorario (5 764)', () => diagnose(EX.cuartohorario)),
  futuros: EX.futuros.map((s, j) => timed(`futuros_sinteticos[${j}] (780)`, () => diagnose(s))),
};

// ───────────────────────── utilidades ─────────────────────────

function close(got, want, tol, label) {
  if (want === null || want === undefined) {
    assert.ok(got === null || got === undefined || Number.isNaN(got), `${label}: se esperaba vacío y hay ${got}`);
    return 0;
  }
  assert.ok(Number.isFinite(got), `${label}: ${got} no es finito (referencia ${want})`);
  const err = Math.abs(got - want) / Math.max(1, Math.abs(want));
  assert.ok(err <= tol, `${label}: ${got} frente a ${want} (error ${err.toExponential(2)} > ${tol})`);
  return err;
}

/** Como close, pero relativo al tamaño de la referencia (para cifras muy pequeñas). */
function closeRel(got, want, tol, label) {
  assert.ok(Number.isFinite(got), `${label}: ${got} no es finito`);
  const err = Math.abs(got - want) / Math.abs(want);
  assert.ok(err <= tol, `${label}: ${got} frente a ${want} (error relativo ${err.toExponential(2)} > ${tol})`);
  return err;
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(seed) {
  const u = mulberry(seed);
  const z = () => normInv(u() * (1 - 2e-10) + 1e-10);
  z.uniform = u;
  return z;
}

/** Serie diaria (o con el paso que se indique) a partir de una función generadora. */
function series(n, f, { freq = 'D', step = DAY, start = Date.UTC(2021, 0, 4) } = {}) {
  const t = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    t[i] = start + i * step;
    y[i] = f(i, t[i]);
  }
  return { t, y, freq };
}

function gbm(n, seed, vol = 0.02) {
  const z = gaussian(seed);
  let x = 0;
  return series(n, () => { x += vol * z(); return 50 * Math.exp(x); });
}

const TEST_KEYS = ['id', 'name', 'h0', 'stat', 'pValue', 'reject'];
function isTest(o, label) {
  for (const k of TEST_KEYS) assert.ok(k in o, `${label}: falta ${k}`);
  assert.equal(typeof o.reject, 'boolean', label);
}

/** Comprueba que el objeto tiene la forma completa de `Diagnostics`. */
function checkShape(d, label) {
  for (const k of ['n', 'freq', 'start', 'end', 'ppy', 'notes', 'canLog', 'scale', 'transform', 'quality', 'seasonality',
    'seasonallyAdjusted', 'level', 'levelLog', 'returns', 'raw', 'rollingVol', 'flags']) {
    assert.ok(k in d, `${label}: falta ${k}`);
  }
  assert.ok(Array.isArray(d.notes) && d.notes.every((s) => typeof s === 'string'), `${label}: notes`);
  assert.equal(typeof d.canLog, 'boolean');
  assert.ok(['log', 'level'].includes(d.scale));
  // quality
  const q = d.quality;
  for (const k of ['missing', 'duplicates', 'gaps', 'missingSteps', 'zeros', 'negatives', 'nonPositive', 'constantRuns',
    'constantRunPoints', 'longestConstantRun', 'outlierCount']) {
    assert.ok(Number.isInteger(q[k]) && q[k] >= 0, `${label}: quality.${k} = ${q[k]}`);
  }
  assert.equal(q.nonPositive, q.zeros + q.negatives);
  assert.ok(Array.isArray(q.outliers) && q.outliers.length <= DIAG_THRESHOLDS.outlierListMax);
  for (const o of q.outliers) {
    assert.ok(Number.isInteger(o.i) && o.i >= 1 && o.i < d.n && Number.isFinite(o.t) && Number.isFinite(o.y));
    assert.ok(Math.abs(o.z) > DIAG_THRESHOLDS.outlierRobustZ);
  }
  assert.ok(Array.isArray(q.gapList) && Array.isArray(q.constantRunList));
  // level / levelLog
  const levelOk = (lv, name) => {
    for (const k of ['describe', 'adf', 'kpss', 'ar1', 'vr', 'acf', 'pacf']) assert.ok(k in lv, `${label}: ${name}.${k}`);
    isTest(lv.adf, `${label} ${name}.adf`);
    isTest(lv.kpss, `${label} ${name}.kpss`);
    isTest(lv.vr, `${label} ${name}.vr`);
    assert.ok('phi' in lv.ar1 && 'halfLifeSteps' in lv.ar1);
    assert.ok(lv.acf instanceof Float64Array && lv.pacf instanceof Float64Array);
    assert.equal(lv.acf.length, lv.pacf.length);
    assert.equal(lv.acf.length, d.n > 0 ? Math.min(60, Math.floor(d.n / 4)) + 1 : 0, `${label}: ${name}.acf`);
    for (const k of ['n', 'mean', 'std', 'min', 'median', 'max', 'skew', 'kurt']) assert.ok(k in lv.describe);
  };
  levelOk(d.level, 'level');
  assert.equal(d.levelLog !== null, d.canLog, `${label}: levelLog`);
  if (d.levelLog) levelOk(d.levelLog, 'levelLog');
  // returns
  const r = d.returns;
  for (const k of ['kind', 't', 'r', 'describe', 'annualVol', 'jb', 'ljungBox', 'acf', 'pacf', 'squared', 'archLM',
    'archOn', 'leverage', 'tFit', 'jumps']) {
    assert.ok(k in r, `${label}: returns.${k}`);
  }
  assert.equal(r.kind, d.scale === 'log' ? 'log' : 'diff');
  assert.ok(r.r instanceof Float64Array && r.t instanceof Float64Array);
  assert.equal(r.r.length, Math.max(d.n - 1, 0));
  assert.equal(r.t.length, r.r.length);
  for (const k of ['jb', 'ljungBox', 'archLM']) isTest(r[k], `${label} returns.${k}`);
  isTest(r.squared.ljungBox, `${label} returns.squared.ljungBox`);
  assert.ok(r.squared.acf instanceof Float64Array);
  for (const k of ['corr', 'z', 'pValue', 'significant', 'direction']) assert.ok(k in r.leverage);
  for (const k of ['nu', 'loc', 'scale', 'logLik', 'logLikNormal']) assert.ok(k in r.tFit);
  for (const k of ['threshold', 'count', 'expected', 'idx', 'perYear', 'meanSize', 'stdSize']) assert.ok(k in r.jumps);
  assert.equal(r.jumps.idx.length, r.jumps.count);
  // seasonality
  const s = d.seasonality;
  assert.ok(['level', 'returns'].includes(s.basis));
  assert.equal(typeof s.any, 'boolean');
  for (const c of ['hod', 'dow', 'moy']) {
    assert.ok(c in s);
    if (s[c] === null) continue;
    for (const k of ['strength', 'pValue', 'profile', 'effect', 'counts', 'consistency', 'significant', 'basis']) {
      assert.ok(k in s[c], `${label}: seasonality.${c}.${k}`);
    }
    assert.ok(s[c].profile instanceof Float64Array);
    assert.equal(s[c].profile.length, c === 'hod' ? (d.freq === 'QH' ? 96 : 24) : c === 'dow' ? 7 : 12);
    assert.ok(s[c].strength >= 0 && s[c].strength <= 1);
    assert.ok(s[c].pValue >= 0 && s[c].pValue <= 1);
  }
  assert.equal(s.any, ['hod', 'dow', 'moy'].some((c) => s[c] && s[c].significant));
  // rollingVol
  assert.ok(Number.isInteger(d.rollingVol.window) && d.rollingVol.window >= 5);
  assert.equal(d.rollingVol.t.length, d.rollingVol.values.length);
  assert.ok(d.rollingVol.values.every((v) => Number.isFinite(v) && v >= 0), `${label}: rollingVol`);
  // flags
  const f = d.flags;
  assert.ok(['yes', 'no', 'ambiguous'].includes(f.stationary));
  for (const k of ['meanReverting', 'archEffects', 'fatTails', 'jumps', 'asymmetry', 'seasonal', 'shortSample', 'hasNonPositive']) {
    assert.equal(typeof f[k], 'boolean', `${label}: flags.${k}`);
  }
  assert.equal(f.seasonal, s.any);
  assert.equal(f.hasNonPositive, q.nonPositive > 0);
  assert.equal(f.scale, d.scale);
  assert.equal(f.seasonallyAdjusted, d.seasonallyAdjusted !== null);
  assert.equal(d.raw !== null, d.seasonallyAdjusted !== null);
}

/** Recorre un valor y falla si encuentra algo que JSON no conserva. */
function assertPlain(v, path = 'resumen') {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
  if (typeof v === 'number') {
    assert.ok(Number.isFinite(v), `${path}: ${v}`);
    return;
  }
  assert.ok(typeof v === 'object', `${path}: tipo ${typeof v}`);
  assert.ok(!ArrayBuffer.isView(v), `${path}: array tipado`);
  if (Array.isArray(v)) v.forEach((x, i) => assertPlain(x, `${path}[${i}]`));
  else {
    assert.equal(Object.getPrototypeOf(v), Object.prototype, `${path}: no es un objeto plano`);
    for (const [k, x] of Object.entries(v)) assertPlain(x, `${path}.${k}`);
  }
}

// ═════════════════════════════════════════════════════════════════════════════════════
// A. Frente a la referencia de Python
// ═════════════════════════════════════════════════════════════════════════════════════

const TOL = 1e-7;

function checkLevel(lv, ref, label, tol = TOL) {
  let w = 0;
  w = Math.max(w, close(lv.adf.stat, ref.adf.stat, tol, `${label} adf.stat`));
  w = Math.max(w, close(lv.adf.pValue, ref.adf.pValue, 1e-6, `${label} adf.pValue`));
  assert.equal(lv.adf.usedLag, ref.adf.usedLag, `${label} adf.usedLag`);
  w = Math.max(w, close(lv.kpss.stat, ref.kpss.stat, tol, `${label} kpss.stat`));
  w = Math.max(w, close(lv.kpss.pValue, ref.kpss.pValue, tol, `${label} kpss.pValue`));
  assert.equal(lv.kpss.lags, ref.kpss.lags, `${label} kpss.lags`);
  w = Math.max(w, close(lv.ar1.phi, ref.ar1.phi, tol, `${label} ar1.phi`));
  w = Math.max(w, close(lv.ar1.c, ref.ar1.c, tol, `${label} ar1.c`));
  w = Math.max(w, closeRel(lv.ar1.stderr, ref.ar1.stderr, 1e-6, `${label} ar1.stderr`));
  w = Math.max(w, closeRel(lv.ar1.sigma, ref.ar1.sigma, 1e-6, `${label} ar1.sigma`));
  w = Math.max(w, close(lv.vr.vr, ref.vr.vr, tol, `${label} vr`));
  w = Math.max(w, close(lv.vr.stat, ref.vr.stat, tol, `${label} vr.stat`));
  for (let k = 0; k <= 5; k++) {
    w = Math.max(w, close(lv.acf[k], ref.acf[k], tol, `${label} acf[${k}]`));
    w = Math.max(w, close(lv.pacf[k], ref.pacf[k], tol, `${label} pacf[${k}]`));
  }
  const hl = lv.ar1.phi >= 1 ? Infinity : -Math.LN2 / Math.log(lv.ar1.phi);
  assert.ok(lv.ar1.halfLifeSteps === hl || Math.abs(lv.ar1.halfLifeSteps - hl) < 1e-9 * hl, `${label} vida media`);
  return w;
}

function checkReturns(r, ref, label, ppy, { arch = null, tol = TOL } = {}) {
  let w = 0;
  w = Math.max(w, closeRel(r.describe.std, ref.std, 1e-7, `${label} std`));
  w = Math.max(w, close(r.describe.skew, ref.skew, tol, `${label} skew`));
  w = Math.max(w, close(r.describe.kurt, ref.kurt, tol, `${label} kurt`));
  if ('mean' in ref) w = Math.max(w, close(r.describe.mean, ref.mean, tol, `${label} mean`));
  if ('annualVol' in ref) {
    w = Math.max(w, closeRel(r.annualVol, ref.annualVol, 1e-7, `${label} annualVol`));
    assert.ok(Math.abs(r.annualVol - r.describe.std * Math.sqrt(ppy)) <= 1e-12 * r.annualVol);
  }
  w = Math.max(w, close(r.jb.stat, ref.jb.stat, tol, `${label} jb`));
  if (ref.lb10) {
    assert.equal(r.ljungBox.lags, 10);
    w = Math.max(w, close(r.ljungBox.stat, ref.lb10.stat, tol, `${label} lb10`));
    w = Math.max(w, close(r.ljungBox.pValue, ref.lb10.pValue, tol, `${label} lb10.p`));
  }
  if (arch) {
    assert.equal(r.archOn, arch, `${label} archOn`);
    const a = arch === 'returns' ? ref.arch5 : ref.arch5Innov;
    const q = arch === 'returns' ? ref.lb10sq : ref.lb10sqInnov;
    assert.equal(r.archLM.lags, 5);
    w = Math.max(w, close(r.archLM.stat, a.stat, tol, `${label} archLM`));
    w = Math.max(w, close(r.archLM.pValue, a.pValue, tol, `${label} archLM.p`));
    w = Math.max(w, close(r.squared.ljungBox.stat, q.stat, tol, `${label} lb²`));
  }
  w = Math.max(w, close(r.leverage.corr, ref.leverage.corr, tol, `${label} leverage.corr`));
  w = Math.max(w, close(r.leverage.z, ref.leverage.z, tol, `${label} leverage.z`));
  const j = ref.jumps;
  assert.equal(r.jumps.count, j.count, `${label} nº de saltos`);
  assert.deepEqual(r.jumps.idx, j.idx, `${label} posiciones de los saltos`);
  w = Math.max(w, closeRel(r.jumps.threshold, j.threshold, 1e-7, `${label} umbral`));
  w = Math.max(w, closeRel(r.jumps.sigmaClean, j.sigmaClean, 1e-7, `${label} sigma sin saltos`));
  w = Math.max(w, close(r.jumps.expected, j.expected, tol, `${label} esperados`));
  if (j.meanSize !== null) w = Math.max(w, close(r.jumps.meanSize, j.meanSize, tol, `${label} tamaño medio`));
  if (j.stdSize !== null) w = Math.max(w, closeRel(r.jumps.stdSize, j.stdSize, 1e-7, `${label} desviación de los saltos`));
  return w;
}

function checkTFit(fit, ref, label) {
  closeRel(fit.nu, ref.nu, 1e-4, `${label} nu`);
  closeRel(fit.scale, ref.scale, 1e-4, `${label} scale`);
  assert.ok(Math.abs(fit.loc - ref.loc) <= 1e-4 * ref.scale, `${label} loc: ${fit.loc} frente a ${ref.loc}`);
  assert.ok(Math.abs(fit.logLik - ref.logLik) <= 1e-6 * Math.max(1, Math.abs(ref.logLik)), `${label} logLik: ${fit.logLik} frente a ${ref.logLik}`);
  assert.ok(fit.logLik >= ref.logLik - 1e-5, `${label}: la verosimilitud alcanzada (${fit.logLik}) es peor que la de referencia (${ref.logLik})`);
  close(fit.logLikNormal, ref.logLikNormal, 1e-9, `${label} logLikNormal`);
  assert.ok(fit.logLik >= fit.logLikNormal - 1e-6, `${label}: la t no puede ajustar peor que la normal`);
}

function checkSeason(got, ref, label, nLevelsExpected) {
  assert.ok(got, `${label}: componente ausente`);
  let w = 0;
  w = Math.max(w, close(got.strength, ref.strength, TOL, `${label} strength`));
  // Kruskal-Wallis depende de los empates, y estos del último bit de cada media: 1e-5
  w = Math.max(w, close(got.stat, ref.stat, 1e-5, `${label} KW`));
  w = Math.max(w, close(got.pValue, ref.pValue, 1e-5, `${label} pValue`));
  assert.equal(got.nObs, ref.nObs, `${label} nObs`);
  assert.equal(got.levels, ref.levels.length, `${label} niveles`);
  assert.equal(got.profile.length, nLevelsExpected);
  ref.levels.forEach((g, i) => {
    w = Math.max(w, close(got.effect[g], ref.effect[i], TOL, `${label} effect[${g}]`));
    w = Math.max(w, close(got.profile[g], ref.profile[i], TOL, `${label} profile[${g}]`));
  });
  for (let g = 0; g < nLevelsExpected; g++) {
    if (!ref.levels.includes(g)) assert.ok(Number.isNaN(got.profile[g]) && Number.isNaN(got.effect[g]) && got.counts[g] === 0);
  }
  if (ref.consistency !== null) w = Math.max(w, close(got.consistency, ref.consistency, TOL, `${label} consistency`));
  return w;
}

test('A1 · estacionalidad frente a pandas/scipy: dentro del ciclo, agregada por día y por mes', (t) => {
  let w = 0;
  // spot diario, sobre el nivel y sobre los rendimientos
  let ref = REF.diag.spot_diario;
  let s = measureSeasonality(EX.diario.t, EX.diario.y, 'D', 'level');
  assert.equal(s.hod, null);
  w = Math.max(w, checkSeason(s.dow, ref.seasonLevel.dow, 'diario nivel dow', 7));
  w = Math.max(w, checkSeason(s.moy, ref.seasonLevel.moy, 'diario nivel moy', 12));
  assert.equal(s.dow.withinCycle, true);
  assert.equal(s.dow.resolution, 'native');
  assert.equal(s.moy.resolution, 'month');
  const r = D.diario.raw.returns;
  s = measureSeasonality(r.t, r.r, 'D', 'returns');
  w = Math.max(w, checkSeason(s.dow, ref.seasonReturns.dow, 'diario rendimientos dow', 7));
  w = Math.max(w, checkSeason(s.moy, ref.seasonReturns.moy, 'diario rendimientos moy', 12));
  assert.equal(s.dow.withinCycle, false);
  // futuros (laborables: 5 niveles de 7)
  EX.futuros.forEach((f, j) => {
    ref = REF.diag[`futuros_${j}`];
    const d = D.futuros[j];
    s = measureSeasonality(d.returns.t, d.returns.r, 'B', 'returns');
    w = Math.max(w, checkSeason(s.dow, ref.seasonReturns.dow, `futuros ${j} rendimientos dow`, 7));
    w = Math.max(w, checkSeason(s.moy, ref.seasonReturns.moy, `futuros ${j} rendimientos moy`, 12));
    s = measureSeasonality(f.t, f.y, 'B', 'level');
    w = Math.max(w, checkSeason(s.dow, ref.seasonLevel.dow, `futuros ${j} nivel dow`, 7));
    w = Math.max(w, checkSeason(s.moy, ref.seasonLevel.moy, `futuros ${j} nivel moy`, 12));
    assert.deepEqual(s.dow.counts.slice(5), [0, 0]);
  });
  // spot horario
  ref = REF.diag.spot_horario.seasonLevel;
  s = measureSeasonality(EX.horario.t, EX.horario.y, 'H', 'level');
  w = Math.max(w, checkSeason(s.hod, ref.hod, 'horario hod', 24));
  w = Math.max(w, checkSeason(s.dow, ref.dow, 'horario dow', 7));
  w = Math.max(w, checkSeason(s.moy, ref.moy, 'horario moy', 12));
  assert.equal(s.dow.resolution, 'day');
  // spot cuartohorario
  ref = REF.diag.spot_cuartohorario.seasonLevel;
  s = measureSeasonality(EX.cuartohorario.t, EX.cuartohorario.y, 'QH', 'level');
  w = Math.max(w, checkSeason(s.hod, ref.hod, 'cuartohorario hod', 96));
  w = Math.max(w, checkSeason(s.dow, ref.dow, 'cuartohorario dow', 7));
  assert.equal(s.moy, null, '60 días no dan para medir el patrón anual');
  t.diagnostic(`peor error: ${w.toExponential(1)}`);
});

test('A2 · spot diario: bloques de la serie original frente a statsmodels', (t) => {
  const d = D.diario;
  const ref = REF.diag.spot_diario.raw;
  assert.ok(d.raw, 'la serie se desestacionaliza: los bloques originales van en raw');
  let w = checkLevel(d.raw.level, ref.level, 'nivel');
  w = Math.max(w, checkLevel(d.raw.levelLog, ref.levelLog, 'log-nivel'));
  w = Math.max(w, checkReturns(d.raw.returns, ref.returns, 'rendimientos', 365, { arch: 'innovations' }));
  checkTFit(d.raw.returns.tFit, ref.returns.tfit, 't');
  // correlaciones de rangos con empates (precios con dos decimales): 1e-5
  close(d.transform.volLevelCorr.diff, ref.returns.volLevelCorr.diff, 1e-5, 'volLevelCorr.diff');
  close(d.transform.volLevelCorr.log, ref.returns.volLevelCorr.log, 1e-5, 'volLevelCorr.log');
  t.diagnostic(`peor error: ${w.toExponential(1)}`);
});

test('A3 · spot diario: serie desestacionalizada (en logaritmos y en niveles) frente a Python', (t) => {
  const d = D.diario;
  let ref = REF.diag.spot_diario.adjusted;
  assert.deepEqual(d.seasonallyAdjusted, { components: ['dow'], scale: 'log' });
  let w = checkLevel(d.level, ref.level, 'nivel ajustado');
  w = Math.max(w, checkLevel(d.levelLog, ref.levelLog, 'log-nivel ajustado'));
  w = Math.max(w, checkReturns(d.returns, ref.returns, 'rendimientos ajustados', 365, { arch: 'innovations' }));
  checkTFit(d.returns.tFit, ref.returns.tfit, 't ajustada');
  // volatilidad móvil (sobre los rendimientos ajustados), frente a pandas
  const rv = ref.returns.rollingVol;
  assert.equal(d.rollingVol.window, rv.window);
  assert.equal(d.rollingVol.values.length, rv.count);
  closeRel(d.rollingVol.values[0], rv.first, 1e-7, 'rollingVol primero');
  closeRel(d.rollingVol.values[rv.count - 1], rv.last, 1e-7, 'rollingVol último');
  closeRel(d.rollingVol.values.reduce((a, b) => a + b, 0) / rv.count, rv.mean, 1e-7, 'rollingVol media');
  assert.equal(d.rollingVol.t[0], d.returns.t[rv.window - 1]);
  // describe del nivel: siempre el de la serie original
  assert.equal(d.level.describe.min, 0.18);
  assert.equal(d.level.describe, d.raw.level.describe);

  // la misma serie analizada en niveles (opts.scale)
  const d2 = diagnose(EX.diario, { scale: 'level' });
  ref = REF.diag.spot_diario.adjustedLevelScale;
  assert.equal(d2.scale, 'level');
  assert.equal(d2.returns.kind, 'diff');
  assert.deepEqual(d2.seasonallyAdjusted, { components: ['dow'], scale: 'level' });
  w = Math.max(w, checkLevel(d2.level, ref.level, 'nivel ajustado (escala nivel)'));
  w = Math.max(w, checkReturns(d2.returns, ref.returns, 'diferencias ajustadas', 365, { arch: 'innovations' }));
  t.diagnostic(`peor error: ${w.toExponential(1)}`);
});

test('A4 · futuros: bloques frente a statsmodels (sin desestacionalizar, ARCH sobre rendimientos)', (t) => {
  let w = 0;
  D.futuros.forEach((d, j) => {
    const ref = REF.diag[`futuros_${j}`].raw;
    assert.equal(d.raw, null);
    assert.equal(d.seasonallyAdjusted, null);
    w = Math.max(w, checkLevel(d.level, ref.level, `futuros ${j} nivel`));
    w = Math.max(w, checkLevel(d.levelLog, ref.levelLog, `futuros ${j} log-nivel`));
    w = Math.max(w, checkReturns(d.returns, ref.returns, `futuros ${j} rendimientos`, 252, { arch: 'returns' }));
    checkTFit(d.returns.tFit, ref.returns.tfit, `futuros ${j} t`);
    close(d.transform.volLevelCorr.log, ref.returns.volLevelCorr.log, 1e-5, 'volLevelCorr.log');
    assert.equal(d.rollingVol.window, 21);
    closeRel(d.rollingVol.values[d.rollingVol.values.length - 1], ref.returns.rollingVol.last, 1e-7, 'rollingVol último');
  });
  t.diagnostic(`peor error: ${w.toExponential(1)}`);
});

test('A5 · spot horario: calidad y serie desestacionalizada (horaria + semanal, en niveles)', (t) => {
  const d = D.horario;
  const ref = REF.diag.spot_horario;
  assert.equal(d.n, ref.n);
  assert.equal(d.quality.duplicates, ref.duplicates);
  assert.equal(d.quality.gaps, ref.gaps);
  assert.equal(d.quality.zeros, ref.zeros);
  assert.equal(d.quality.negatives, ref.negatives);
  assert.deepEqual(d.seasonallyAdjusted, { components: ['hod', 'dow'], scale: 'level' });
  let w = checkLevel(d.level, ref.adjusted.level, 'horario ajustado');
  w = Math.max(w, checkReturns(d.returns, ref.adjusted.returns, 'horario ajustado', 8760, { arch: 'innovations' }));
  t.diagnostic(`peor error: ${w.toExponential(1)}`);
});

test('A6 · fitStudentT frente a la máxima verosimilitud de scipy', (t) => {
  const lines = [];
  for (const [name, c] of Object.entries(REF.tfit)) {
    const x = c.x ? Float64Array.from(c.x) : D.futuros[0].returns.r;
    const fit = fitStudentT(x);
    checkTFit(fit, c, name);
    assert.equal(fit.atBound, null, name);
    lines.push(`${name}: ν = ${fit.nu.toFixed(4)} (ref ${c.nu.toFixed(4)})`);
  }
  t.diagnostic(lines.join(' · '));
  // datos normales: el óptimo se va al extremo superior y la t no mejora a la normal
  const z = gaussian(77);
  const fit = fitStudentT(Float64Array.from({ length: 4000 }, () => 3 + 2 * z()));
  assert.ok(fit.nu > 30, `ν = ${fit.nu}`);
  assert.ok(fit.logLik - fit.logLikNormal < 2);
  assert.ok(Math.abs(fit.loc - 3) < 0.15 && Math.abs(fit.scale - 2) < 0.15);
  // degenerados
  assert.ok(Number.isNaN(fitStudentT([1, 2, 3]).nu));
  assert.ok(Number.isNaN(fitStudentT(new Float64Array(50).fill(4)).nu));
  // invariancia: desplazar y escalar los datos desplaza y escala el ajuste
  const base = fitStudentT(D.futuros[1].returns.r);
  const moved = fitStudentT(D.futuros[1].returns.r.map((v) => 1e6 + 250 * v));
  closeRel(moved.nu, base.nu, 1e-5, 'ν invariante');
  closeRel(moved.scale, 250 * base.scale, 1e-5, 'escala equivariante');
  assert.ok(Math.abs(moved.loc - (1e6 + 250 * base.loc)) < 1e-4 * moved.scale);
});

test('A7 · detectJumps: filtro iterativo', () => {
  // caso construido: 500 valores entre −1 y 1 más cinco saltos claros
  const u = mulberry(5);
  const r = Float64Array.from({ length: 500 }, () => 2 * u() - 1);
  const at = [40, 133, 250, 377, 460];
  const size = [9, -12, 15, -8, 10];
  at.forEach((i, k) => { r[i] = size[k]; });
  const j = detectJumps(r, 252);
  assert.deepEqual(j.idx, at);
  assert.equal(j.count, 5);
  assert.equal(j.up, 3);
  assert.equal(j.down, 2);
  assert.ok(Math.abs(j.meanSize - 2.8) < 1e-12);
  assert.ok(Math.abs(j.perYear - (5 * 252) / 500) < 1e-12);
  assert.ok(Math.abs(j.lambda - 0.01) < 1e-15);
  assert.ok(Math.abs(j.expected - 500 * 4.6525815807e-4) < 1e-9);
  assert.ok(j.sigmaClean > 0.5 && j.sigmaClean < 0.65, 'la desviación limpia es la de una uniforme(−1, 1)');
  assert.ok(Math.abs(j.threshold - 3.5 * j.sigmaClean) < 1e-15);
  assert.ok(j.varShare > 0.7 && j.varShare < 1);
  assert.ok(j.pValue < 1e-4);
  assert.ok(j.iterations >= 2, 'hace falta más de una pasada: los saltos inflan la primera desviación');
  // sin saltos
  const clean = detectJumps(Float64Array.from({ length: 300 }, () => 2 * u() - 1));
  assert.equal(clean.count, 0);
  assert.deepEqual(clean.idx, []);
  assert.ok(Number.isNaN(clean.meanSize));
  assert.equal(clean.pValue, 1);
  // degenerados
  assert.equal(detectJumps([1, 2, 3]).count, 0);
  assert.equal(detectJumps(new Float64Array(100).fill(2)).count, 0);
});

// ═════════════════════════════════════════════════════════════════════════════════════
// B. Los ficheros de ejemplo
// ═════════════════════════════════════════════════════════════════════════════════════

test('B1 · todos los campos presentes y con sentido en los cuatro ficheros', () => {
  checkShape(D.diario, 'diario');
  checkShape(D.horario, 'horario');
  checkShape(D.cuartohorario, 'cuartohorario');
  D.futuros.forEach((d, j) => checkShape(d, `futuros ${j}`));
  assert.equal(D.diario.n, 1818);
  assert.equal(D.diario.start, Date.UTC(2022, 0, 1));
  assert.equal(D.diario.end, Date.UTC(2026, 11, 23));
  assert.equal(D.diario.ppy, 365);
  assert.equal(D.horario.ppy, 8760);
  assert.equal(D.cuartohorario.ppy, 35040);
  assert.equal(D.futuros[0].ppy, 252);
  assert.equal(D.horario.rollingVol.window, 730);
  assert.equal(D.cuartohorario.rollingVol.window, 2920);
  assert.equal(D.diario.rollingVol.window, 30);
});

test('B2 · spot diario: revierte, patrón semanal, colas gruesas; el logaritmo queda en entredicho', (t) => {
  const d = D.diario;
  const f = d.flags;
  t.diagnostic(JSON.stringify(f));
  assert.equal(d.canLog, true);
  assert.equal(d.scale, 'log');
  assert.equal(f.stationary, 'ambiguous');
  assert.equal(f.meanReverting, true);
  assert.equal(f.meanRevertingLevel, true);
  assert.equal(f.seasonal, true);
  assert.equal(f.archEffects, true);
  assert.equal(f.fatTails, true);
  assert.equal(f.jumps, true);
  assert.equal(f.shortSample, false);
  assert.equal(f.hasNonPositive, false);
  assert.ok(d.levelLog.ar1.halfLifeSteps > 2 && d.levelLog.ar1.halfLifeSteps < 15, 'vida media de días');
  assert.ok(d.levelLog.vr.vr < 0.6 && d.levelLog.vr.reject);
  // estacionalidad: semanal sí, anual no (la deriva de 2022 no es un patrón que se repita)
  const s = d.seasonality;
  assert.equal(s.basis, 'level');
  assert.equal(s.hod, null);
  assert.equal(s.dow.significant, true);
  assert.ok(s.dow.consistency > 0.9);
  assert.ok(s.dow.effect[5] < 0 && s.dow.effect[6] < s.dow.effect[5], 'sábado y domingo por debajo de la media de la semana');
  assert.equal(s.moy.significant, false);
  assert.ok(s.moy.pValue > 0.05);
  // la serie llega casi a cero: aviso sobre el logaritmo
  assert.equal(d.transform.nearZero, true);
  assert.equal(d.transform.suggested, 'level');
  assert.ok(d.notes.some((n) => n.includes('muy cerca de cero')));
  // en niveles, la red de seguridad: ADF no rechaza (p ≈ 0,06) pero la reversión es evidente
  const raw = diagnose(EX.diario, { scale: 'level', deseasonalize: false });
  assert.equal(raw.level.adf.reject, false);
  assert.equal(raw.flags.fastReversion, true);
  assert.equal(raw.flags.stationary, 'ambiguous');
  assert.equal(raw.flags.meanReverting, true);
  assert.ok(raw.notes.some((n) => n.includes('razón de varianzas')));
});

test('B3 · spot horario: perfil horario y semanal, valores ≤ 0, cambio de hora', (t) => {
  const d = D.horario;
  const f = d.flags;
  t.diagnostic(JSON.stringify(f));
  assert.equal(d.canLog, false);
  assert.equal(d.levelLog, null);
  assert.equal(d.returns.kind, 'diff');
  assert.equal(f.hasNonPositive, true);
  assert.equal(f.stationaryLog, null);
  assert.equal(f.meanReverting, true);
  assert.ok(['yes', 'ambiguous'].includes(f.stationary));
  assert.equal(f.seasonal, true);
  assert.equal(f.archEffects, true);
  assert.equal(f.fatTails, true);
  assert.equal(f.jumps, true);
  const s = d.seasonality;
  assert.equal(s.hod.significant, true);
  assert.ok(s.hod.strength > 0.4 && s.hod.consistency > 0.95);
  assert.equal(s.dow.significant, true);
  assert.ok(s.dow.effect[6] < -10, 'los domingos son claramente más baratos');
  assert.equal(s.moy.significant, false, 'dos años no bastan para fijar un patrón anual');
  // perfil horario: valle solar a mediodía, punta al anochecer
  const p = s.hod.profile;
  const minHour = p.indexOf(Math.min(...p));
  const maxHour = p.indexOf(Math.max(...p));
  assert.ok(minHour >= 11 && minHour <= 16, `mínimo a las ${minHour} h`);
  assert.ok(maxHour >= 19 && maxHour <= 22, `máximo a las ${maxHour} h`);
  // el perfil horario inflaba el efecto apalancamiento (z ≈ 6 en la serie original); lo que
  // queda al descontarlo es el efecto inverso típico de la electricidad: las subidas de
  // precio anuncian más volatilidad
  assert.ok(d.raw.returns.leverage.z > 5);
  assert.ok(d.returns.leverage.z > 1.96 && d.returns.leverage.z < 3.5);
  assert.equal(f.asymmetry, true);
  assert.equal(d.returns.leverage.direction, 'positive');
  // dos días de 25 horas (instante repetido) y dos de 23 (hueco) en dos años
  assert.equal(d.quality.duplicates, 2);
  assert.equal(d.quality.gaps, 2);
  assert.equal(d.quality.missingSteps, 2);
  assert.ok(d.quality.gapList.every((g) => new Date(g.t).getUTCMonth() === 2), 'los huecos caen en marzo');
  assert.ok(d.notes.some((n) => n.includes('instantes repetidos')));
  assert.ok(d.notes.some((n) => n.includes('cero o negativos')));
});

test('B4 · spot cuartohorario: 96 niveles, 60 días', (t) => {
  const d = D.cuartohorario;
  t.diagnostic(JSON.stringify(d.flags));
  assert.equal(d.seasonality.hod.profile.length, 96);
  assert.equal(d.seasonality.hod.significant, true);
  assert.equal(d.seasonality.moy, null);
  assert.ok(d.notes.some((n) => n.includes('estacionalidad anual')));
  assert.equal(d.quality.duplicates, 4, 'la hora repetida del 25 de octubre son cuatro cuartos de hora');
  assert.equal(d.flags.meanReverting, true);
  assert.equal(d.flags.hasNonPositive, true);
  assert.ok(d.quality.constantRuns > 0);
  assert.equal(d.flags.shortSample, false);
});

test('B5 · futuros sintéticos (GARCH + t): ARCH y colas gruesas; ni estacionalidad ni reversión', (t) => {
  const truth = [0.32, 0.46, 0.30];
  D.futuros.forEach((d, j) => {
    const f = d.flags;
    t.diagnostic(`[${j}] ${JSON.stringify(f)} ν = ${d.returns.tFit.nu.toFixed(2)} vol = ${d.returns.annualVol.toFixed(3)}`);
    assert.equal(f.archEffects, true, `futuros ${j}: efectos ARCH`);
    assert.equal(f.fatTails, true, `futuros ${j}: colas gruesas`);
    assert.equal(f.seasonal, false, `futuros ${j}: sin estacionalidad`);
    assert.equal(f.meanReverting, false, `futuros ${j}: sin reversión`);
    assert.equal(f.meanRevertingLevel, false);
    assert.equal(f.stationary, 'no');
    assert.equal(f.asymmetry, false);
    assert.equal(f.shortSample, false);
    assert.equal(d.seasonality.basis, 'returns');
    assert.equal(d.returns.archOn, 'returns');
    assert.ok(d.returns.tFit.nu > 2.5 && d.returns.tFit.nu < 9, 'grados de libertad en torno a los 6 con que se generó');
    assert.ok(Math.abs(d.returns.annualVol / truth[j] - 1) < 0.3, 'volatilidad anual del orden de la verdadera');
    assert.equal(d.transform.suggested, 'log');
    assert.equal(d.quality.gaps, 0);
    assert.equal(d.quality.duplicates, 0);
  });
});

test('B6 · resumen serializable de los cuatro ficheros', (t) => {
  const sizes = [];
  for (const [name, d] of [['diario', D.diario], ['horario', D.horario], ['cuartohorario', D.cuartohorario], ['futuros', D.futuros[0]]]) {
    const s = summarizeDiagnostics(d);
    assertPlain(s);
    const txt = JSON.stringify(s);
    assert.deepEqual(JSON.parse(txt), s, `${name}: el resumen no sobrevive a JSON`);
    sizes.push(`${name} ${(txt.length / 1024).toFixed(1)} KB`);
    assert.ok(txt.length < 20000, `${name}: resumen demasiado grande`);
    assert.deepEqual(s.flags, d.flags);
    assert.equal(s.n, d.n);
    assert.equal(s.returns.kind, d.returns.kind);
    assert.deepEqual(s.notes, d.notes);
  }
  t.diagnostic(sizes.join(' · '));
  assert.equal(summarizeDiagnostics(D.diario).start, '2022-01-01');
  assert.equal(summarizeDiagnostics(D.horario).start, '2024-12-24');
  assert.equal(summarizeDiagnostics(D.horario).seasonality.hod.profile.length, 24);
  assert.equal(summarizeDiagnostics(null), null);
});

test('B7 · tiempos en los ficheros de ejemplo', (t) => {
  for (const [name, ms] of Object.entries(timings)) t.diagnostic(`${name}: ${ms.toFixed(0)} ms`);
  for (const ms of Object.values(timings)) assert.ok(ms < 2000);
});

// ═════════════════════════════════════════════════════════════════════════════════════
// C. Series sintéticas con propiedades conocidas
// ═════════════════════════════════════════════════════════════════════════════════════

const QUIET = ['meanReverting', 'archEffects', 'fatTails', 'jumps', 'asymmetry', 'seasonal', 'shortSample', 'hasNonPositive'];

test('C1 · rendimientos de ruido blanco (paseo aleatorio geométrico): no se marca nada', () => {
  const d = diagnose(gbm(1500, 11));
  checkShape(d, 'gbm');
  for (const k of QUIET) assert.equal(d.flags[k], false, `flags.${k}`);
  assert.equal(d.flags.stationary, 'no');
  assert.equal(d.seasonallyAdjusted, null);
  assert.ok(d.returns.tFit.nu > 15);
  assert.ok(Math.abs(d.returns.annualVol - 0.02 * Math.sqrt(365)) < 0.03);
  assert.equal(d.returns.jb.reject, false);
  assert.equal(d.returns.ljungBox.reject, false);
  assert.equal(d.quality.outlierCount, 0);
  assert.equal(d.transform.suggested, 'log');
});

test('C2 · nivel de ruido blanco: estacionario, y sin falsos efectos ARCH por diferenciar', () => {
  const z = gaussian(22);
  const d = diagnose(series(1200, () => 50 + z()));
  assert.equal(d.flags.stationary, 'yes');
  assert.equal(d.flags.meanReverting, true);
  assert.ok(d.level.ar1.halfLifeSteps < 1);
  assert.equal(d.returns.archOn, 'innovations');
  for (const k of ['archEffects', 'fatTails', 'jumps', 'asymmetry', 'seasonal']) assert.equal(d.flags[k], false, `flags.${k}`);
  // los rendimientos de un ruido blanco son un MA(1) no invertible: autocorrelación −0,5
  assert.ok(Math.abs(d.returns.acf[1] + 0.5) < 0.06);
});

test('C3 · AR(1) con φ = 0,9: estacionario, vida media ≈ 6,6 pasos', (t) => {
  // En 40 réplicas: siempre se marca la reversión; 'yes' en la mayoría y 'ambiguous' en el
  // resto (con series persistentes el KPSS rechaza de más: es un sesgo conocido del contraste).
  let yes = 0;
  let never = 0;
  for (let r = 0; r < 40; r++) {
    const zr = gaussian(3100 + r);
    let xr = 0;
    const dr = diagnose(series(1500, () => { xr = 0.9 * xr + zr(); return 100 + 3 * xr; }));
    assert.equal(dr.flags.meanReverting, true, `réplica ${r}`);
    if (dr.flags.stationary === 'yes') yes++;
    if (dr.flags.stationary === 'no') never++;
  }
  t.diagnostic(`stationary = 'yes' en ${yes} de 40 réplicas; 'no' en ${never}`);
  assert.ok(yes >= 24);
  assert.equal(never, 0);
  const z = gaussian(32);
  let x = 0;
  const d = diagnose(series(1500, () => { x = 0.9 * x + z(); return 100 + 3 * x; }));
  assert.equal(d.flags.stationary, 'yes');
  assert.equal(d.flags.meanReverting, true);
  assert.equal(d.flags.stationaryLevel, 'yes');
  assert.ok(Math.abs(d.level.ar1.phi - 0.9) < 0.03, `φ = ${d.level.ar1.phi}`);
  assert.ok(d.level.ar1.halfLifeSteps > 5 && d.level.ar1.halfLifeSteps < 9);
  assert.ok(Math.abs(d.level.ar1.mu - 100) < 2);
  assert.ok(d.level.vr.vr < 1);
  assert.equal(d.flags.seasonal, false);
  assert.equal(d.flags.jumps, false);
});

test('C4 · paseo aleatorio: no estacionario, con valores negativos se trabaja en diferencias', () => {
  const z = gaussian(41);
  let x = 0;
  const d = diagnose(series(1500, () => { x += z(); return x; }));
  assert.equal(d.flags.stationary, 'no');
  assert.equal(d.flags.meanReverting, false);
  assert.equal(d.canLog, false);
  assert.equal(d.returns.kind, 'diff');
  assert.equal(d.flags.hasNonPositive, true);
  assert.equal(d.seasonality.basis, 'returns');
  assert.ok(d.level.ar1.phi > 0.98);
  assert.ok(d.level.ar1.halfLifeSteps > 100 || d.level.ar1.halfLifeSteps === Infinity);
  for (const k of ['archEffects', 'fatTails', 'jumps', 'asymmetry', 'seasonal']) assert.equal(d.flags[k], false, `flags.${k}`);
});

test('C5 · saltos inyectados: se detectan y se localizan', () => {
  const z = gaussian(51);
  const n = 2000;
  const at = new Set();
  const u = mulberry(52);
  while (at.size < 25) at.add(20 + Math.floor(u() * (n - 40)));
  let x = 0;
  const d = diagnose(series(n, (i) => {
    x += 0.01 * z() + (at.has(i) ? (u() < 0.5 ? -1 : 1) * (0.08 + 0.05 * u()) : 0);
    return 80 * Math.exp(x);
  }));
  assert.equal(d.flags.jumps, true);
  assert.equal(d.flags.fatTails, true);
  const found = new Set(d.returns.jumps.idx.map((i) => i + 1));   // el rendimiento i llega al punto i + 1
  let hit = 0;
  for (const i of at) if (found.has(i)) hit++;
  assert.equal(hit, 25, 'todos los saltos inyectados están entre los detectados');
  assert.ok(d.returns.jumps.count <= 28, `solo ${d.returns.jumps.count - 25} falsos positivos`);
  assert.ok(Math.abs(d.returns.jumps.sigmaClean - 0.01) < 0.001, 'la volatilidad sin saltos es la de la parte difusiva');
  assert.ok(Math.abs(d.returns.jumps.perYear - (d.returns.jumps.count * 365) / (n - 1)) < 1e-9);
  assert.ok(d.returns.jumps.stdSize > 0.08 && d.returns.jumps.stdSize < 0.14);
  assert.ok(d.returns.jumps.varShare > 0.5);
  assert.equal(d.flags.meanReverting, false);
  // y aparecen como atípicos en la calidad de datos
  assert.ok(d.quality.outlierCount >= 20, 'casi todos superan además las 6 desviaciones robustas');
  assert.ok(d.quality.outliers.every((o) => at.has(o.i)));
});

test('C6 · serie horaria con perfil diario marcado: se marca hod y se descuenta antes de medir lo demás', () => {
  const z = gaussian(61);
  let x = 0;
  const shape = (h) => 25 * Math.sin(((h - 7) / 24) * 2 * Math.PI) + (h >= 18 && h <= 21 ? 15 : 0);
  const s = series(24 * 200, (i) => { x = 0.95 * x + 2 * z(); return 300 + shape(i % 24) + x; }, { freq: 'H', step: HOUR });
  const d = diagnose(s);
  checkShape(d, 'horaria');
  assert.equal(d.flags.seasonal, true);
  assert.equal(d.seasonality.hod.significant, true);
  assert.ok(d.seasonality.hod.strength > 0.8);
  assert.ok(d.seasonality.hod.consistency > 0.99);
  // el efecto estimado reproduce la forma (centrada)
  const mean = Array.from({ length: 24 }, (_, h) => shape(h)).reduce((a, b) => a + b, 0) / 24;
  for (let h = 0; h < 24; h++) assert.ok(Math.abs(d.seasonality.hod.effect[h] - (shape(h) - mean)) < 1.5, `hora ${h}`);
  assert.equal(d.seasonality.dow.significant, false);
  assert.ok(d.seasonallyAdjusted.components.includes('hod'));
  assert.equal(d.flags.meanReverting, true);
  // sin el perfil, lo que queda es el AR(1) gaussiano: φ ≈ 0,95 y nada más que marcar
  assert.ok(Math.abs((d.levelLog || d.level).ar1.phi - 0.95) < 0.02);
  for (const k of ['archEffects', 'fatTails', 'jumps', 'asymmetry']) assert.equal(d.flags[k], false, `flags.${k}`);
  // sin desestacionalizar, el perfil se confunde con la dinámica
  const rawOnly = diagnose(s, { deseasonalize: false });
  assert.equal(rawOnly.seasonallyAdjusted, null);
  assert.ok(rawOnly.returns.describe.std > 1.5 * d.returns.describe.std);
});

test('C7 · paseo aleatorio con patrón semanal: estacional pero no revierte', () => {
  const z = gaussian(71);
  let x = 0;
  const d = diagnose(series(1400, (i) => { x += z(); return 500 + x + [0, 0, 0, 0, 0, -3, -4][i % 7]; }));
  assert.equal(d.flags.seasonal, true);
  assert.equal(d.seasonality.dow.significant, true);
  assert.equal(d.seasonality.basis, 'returns');
  assert.equal(d.flags.stationary, 'no');
  assert.equal(d.flags.meanReverting, false, 'el patrón semanal no debe confundirse con reversión');
  assert.equal(d.flags.fastReversion, false);
  for (const k of ['fatTails', 'jumps', 'asymmetry']) assert.equal(d.flags[k], false, `flags.${k}`);
  assert.deepEqual(d.seasonallyAdjusted.components, ['dow']);
});

test('C8 · serie mensual con patrón anual', () => {
  const z = gaussian(81);
  let x = 0;
  const t = Float64Array.from({ length: 96 }, (_, i) => Date.UTC(2017, i + 1, 0));   // fin de mes
  const y = Float64Array.from({ length: 96 }, (_, i) => { x = 0.6 * x + 2 * z(); return 100 + 12 * Math.cos((i * Math.PI) / 6) + x; });
  const d = diagnose({ t, y, freq: 'M' });
  checkShape(d, 'mensual');
  assert.equal(d.seasonality.hod, null);
  assert.equal(d.seasonality.dow, null);
  assert.equal(d.seasonality.moy.significant, true);
  assert.equal(d.seasonality.moy.resolution, 'native');
  assert.ok(d.seasonality.moy.effect[0] > 8 && d.seasonality.moy.effect[6] < -8, 'enero alto, julio bajo');
  assert.equal(d.flags.seasonal, true);
  assert.equal(d.flags.meanReverting, true);
  assert.equal(d.flags.shortSample, false);
  assert.equal(d.quality.gaps, 0, 'las fechas a fin de mes no son huecos');
  assert.equal(d.quality.duplicates, 0);
  assert.equal(d.rollingVol.window, 20);
  assert.equal(d.ppy, 12);
});

test('C9 · GARCH, colas t y efecto apalancamiento', () => {
  // GJR-GARCH con innovaciones normales: volatilidad agrupada y asimétrica
  let z = gaussian(91);
  let h = 1;
  let e = 0;
  let x = 0;
  let d = diagnose(series(4000, () => {
    h = 0.03 + (0.03 + (e < 0 ? 0.18 : 0)) * e * e + 0.85 * h;
    e = Math.sqrt(h) * z();
    x += 0.01 * e;
    return 40 * Math.exp(x);
  }));
  assert.equal(d.flags.archEffects, true);
  assert.equal(d.flags.asymmetry, true);
  assert.equal(d.returns.leverage.direction, 'negative');
  assert.ok(d.returns.leverage.corr < 0);
  assert.equal(d.flags.meanReverting, false);
  assert.equal(d.flags.seasonal, false);
  // iid con colas t(4): colas gruesas sin efectos ARCH ni asimetría
  z = gaussian(92);
  x = 0;
  d = diagnose(series(3000, () => {
    const chi = (z() ** 2 + z() ** 2 + z() ** 2 + z() ** 2) / 4;
    x += 0.01 * z() / Math.sqrt(chi);
    return 40 * Math.exp(x);
  }));
  assert.equal(d.flags.fatTails, true);
  assert.ok(d.returns.tFit.nu > 3 && d.returns.tFit.nu < 5.5, `ν = ${d.returns.tFit.nu}`);
  assert.equal(d.flags.asymmetry, false);
  assert.equal(d.flags.seasonal, false);
});

test('C10 · tasa de falsas alarmas en 80 paseos aleatorios gaussianos (n = 750)', (t) => {
  const count = {};
  const R = 80;
  for (let r = 0; r < R; r++) {
    const d = diagnose(gbm(750, 5000 + r));
    for (const k of ['meanReverting', 'archEffects', 'fatTails', 'jumps', 'asymmetry', 'seasonal']) {
      if (d.flags[k]) count[k] = (count[k] || 0) + 1;
    }
    if (d.flags.stationary === 'yes') count.stationaryYes = (count.stationaryYes || 0) + 1;
  }
  t.diagnostic(`de ${R}: ${JSON.stringify(count)}`);
  assert.ok((count.meanReverting || 0) <= 0.2 * R, 'reversión');
  assert.ok((count.archEffects || 0) <= 0.2 * R, 'ARCH');
  assert.ok((count.fatTails || 0) <= 0.1 * R, 'colas');
  assert.ok((count.jumps || 0) <= 0.05 * R, 'saltos');
  assert.ok((count.asymmetry || 0) <= 0.1 * R, 'asimetría');
  assert.ok((count.seasonal || 0) <= 0.1 * R, 'estacionalidad');
  assert.ok((count.stationaryYes || 0) <= 0.1 * R, 'estacionaria');
});

// ───────────────────────── calidad de datos ─────────────────────────

test('C11 · calidad: huecos, duplicados, rachas constantes, ceros y atípicos', () => {
  const z = gaussian(111);
  // diaria con un hueco de 3 días, un día repetido y un valor disparatado
  const t = [];
  const y = [];
  let x = 0;
  for (let i = 0; i < 400; i++) {
    if (i >= 100 && i < 103) continue;            // faltan 3 días
    x += 0.01 * z();
    t.push(Date.UTC(2023, 0, 1) + i * DAY);
    y.push(50 * Math.exp(x));
    if (i === 200) { t.push(t[t.length - 1]); y.push(y[y.length - 1] * 1.001); }   // instante repetido
  }
  y[300] *= 3;                                    // error de carga
  for (let i = 340; i < 352; i++) y[i] = y[339];  // racha constante de 13
  const d = diagnose({ t, y, freq: 'D' });
  assert.equal(d.quality.gaps, 1);
  assert.equal(d.quality.missingSteps, 3);
  assert.deepEqual(d.quality.gapList, [{ i: 100, t: Date.UTC(2023, 0, 1) + 103 * DAY, missingSteps: 3 }]);
  assert.equal(d.quality.duplicates, 1);
  assert.equal(d.quality.constantRuns, 1);
  assert.equal(d.quality.longestConstantRun, 13);
  assert.equal(d.quality.constantRunList[0].length, 13);
  assert.equal(d.quality.constantRunList[0].i, 339);
  assert.ok(d.quality.outlierCount >= 2, 'el dato erróneo deja dos rendimientos atípicos: la subida y la bajada');
  assert.equal(d.quality.outliers[0].i === 300 || d.quality.outliers[0].i === 301, true);
  assert.ok(Math.abs(d.quality.outliers[0].z) > 50);
  assert.ok(d.notes.some((n) => n.includes('hueco')));

  // laborables: el fin de semana no es un hueco; un festivo sí
  const tb = [];
  let cur = Date.UTC(2024, 0, 1);
  while (tb.length < 120) {
    const dow = new Date(cur).getUTCDay();
    if (dow !== 0 && dow !== 6 && cur !== Date.UTC(2024, 2, 29)) tb.push(cur);
    cur += DAY;
  }
  const db = diagnose({ t: tb, y: tb.map((_, i) => 30 + Math.sin(i) + 0.05 * i), freq: 'B' });
  assert.equal(db.quality.gaps, 1);
  assert.equal(db.quality.missingSteps, 1);
  assert.equal(db.quality.duplicates, 0);

  // ceros y negativos
  const dz = diagnose(series(300, (i) => (i % 50 === 0 ? 0 : i % 77 === 5 ? -2 : 10 + Math.sin(i))));
  assert.equal(dz.quality.zeros, 6);
  assert.equal(dz.quality.negatives, 4);
  assert.equal(dz.quality.nonPositive, 10);
  assert.equal(dz.canLog, false);
  assert.equal(dz.flags.hasNonPositive, true);
});

// ───────────────────────── entradas raras ─────────────────────────

test('C12 · nunca lanza error: series vacías, cortas, constantes, con NaN, sin fechas, desordenadas', () => {
  const t0 = Date.UTC(2024, 0, 1);
  const mk = (n, f) => ({ t: Float64Array.from({ length: n }, (_, i) => t0 + i * DAY), y: Float64Array.from({ length: n }, (_, i) => f(i)), freq: 'D' });
  const cases = {
    undefined: undefined,
    vacio: {},
    sinDatos: { t: [], y: [], freq: 'D' },
    nulos: { t: null, y: null },
    uno: mk(1, () => 5),
    dos: mk(2, (i) => 5 + i),
    nueve: mk(9, (i) => 5 + Math.sin(i)),
    diez: mk(10, (i) => 5 + Math.sin(i)),
    constante: mk(300, () => 42),
    constanteCero: mk(300, () => 0),
    lineal: mk(300, (i) => 10 + 0.5 * i),
    dosValores: mk(300, (i) => (i % 2 ? 1 : 2)),
    escalon: mk(300, (i) => (i < 150 ? 1 : 2)),
    conNaN: mk(300, (i) => (i % 7 === 3 ? NaN : 10 + Math.sin(i * 1.3) + 0.01 * i)),
    todoNaN: mk(50, () => NaN),
    infinitos: mk(60, (i) => (i === 10 ? Infinity : i === 20 ? -Infinity : 3 + Math.cos(i))),
    sinFechas: { y: Array.from({ length: 200 }, (_, i) => 10 + Math.sin(i / 3) + ((i * 7919) % 13) / 13) },
    frecuenciaRara: { ...mk(100, (i) => 10 + Math.sin(i)), freq: 'ZZ' },
    fechasNaN: (() => { const s = mk(100, (i) => 10 + Math.sin(i)); s.t[5] = NaN; s.t[50] = NaN; return s; })(),
    longitudesDistintas: { t: new Float64Array(10), y: mk(100, (i) => 1 + (i % 5)).y, freq: 'D' },
    enorme: mk(200, (i) => 1e15 + i * 1e3 * Math.sin(i)),
    diminuta: mk(200, (i) => 1e-12 * (2 + Math.sin(i * 0.7))),
    negativa: mk(200, (i) => -50 + 3 * Math.sin(i * 0.9) + (i % 11)),
    textos: { t: ['a', 'b'], y: ['x', 'y'], freq: 'D' },
    anual: { t: Float64Array.from({ length: 12 }, (_, i) => Date.UTC(2010 + i, 0, 1)), y: Float64Array.from({ length: 12 }, (_, i) => 100 + 5 * i + ((i * 37) % 11)), freq: 'Y' },
  };
  for (const [name, s] of Object.entries(cases)) {
    let d;
    assert.doesNotThrow(() => { d = diagnose(s); }, `${name}: diagnose lanza error`);
    checkShape(d, name);
    const sum = summarizeDiagnostics(d);
    assertPlain(sum, name);
    assert.doesNotThrow(() => JSON.stringify(sum));
    if (d.n < DIAG_THRESHOLDS.minObs) {
      for (const k of ['meanReverting', 'archEffects', 'fatTails', 'jumps', 'asymmetry', 'seasonal']) {
        assert.equal(d.flags[k], false, `${name}: con ${d.n} datos no se puede afirmar ${k}`);
      }
      assert.equal(d.flags.shortSample, true);
      assert.ok(d.notes.length > 0, `${name}: debe explicarse en notes`);
    }
  }
  // opciones nulas o sin sentido: como si no se hubieran pasado
  assert.doesNotThrow(() => diagnose(cases.lineal, null));
  assert.deepEqual(diagnose(cases.escalon, { scale: 'otra', maxAcfLag: -3, maxTestObs: 'x' }).flags, diagnose(cases.escalon).flags);
  // mensajes
  assert.ok(diagnose(cases.sinDatos).notes.some((n) => n.includes('ningún valor numérico')));
  assert.ok(diagnose(cases.nueve).notes.some((n) => n.includes('solo tiene 9 observaciones')));
  let d = diagnose(cases.constante);
  assert.ok(d.notes.some((n) => n.includes('constante')));
  assert.equal(d.flags.meanReverting, false);
  assert.equal(d.flags.seasonal, false);
  assert.equal(d.quality.longestConstantRun, 300);
  d = diagnose(cases.conNaN);
  assert.equal(d.n, 257);
  assert.equal(d.quality.missing, 43);
  assert.equal(d.quality.gaps, 43);
  assert.ok(d.notes.some((n) => n.includes('43 puntos sin valor')));
  d = diagnose(cases.infinitos);
  assert.equal(d.quality.missing, 2);
  d = diagnose(cases.sinFechas);
  assert.equal(d.quality.hasTimes, false);
  assert.equal(d.seasonality.dow, null);
  assert.ok(d.notes.some((n) => n.includes('fechas')));
  assert.equal(diagnose(cases.frecuenciaRara).freq, 'D', 'frecuencia desconocida: se detecta a partir de las fechas');
  assert.equal(diagnose(cases.anual).flags.shortSample, true);
});

test('C13 · fechas desordenadas: se ordenan y el resultado es el de la serie ordenada', () => {
  const s = gbm(400, 131);
  const base = diagnose(s);
  const idx = Array.from({ length: 400 }, (_, i) => i).reverse();
  const shuffled = { t: idx.map((i) => s.t[i]), y: idx.map((i) => s.y[i]), freq: 'D' };
  const d = diagnose(shuffled);
  assert.equal(d.quality.unsorted, true);
  assert.ok(d.notes.some((n) => n.includes('orden')));
  assert.equal(d.level.adf.stat, base.level.adf.stat);
  assert.equal(d.returns.describe.std, base.returns.describe.std);
  assert.deepEqual(d.flags, base.flags);
  // y no se toca la entrada
  assert.equal(shuffled.t[0], s.t[399]);
});

test('C14 · frecuencia: se detecta si falta, y decide la anualización y la muestra corta', () => {
  const s = gbm(300, 141);
  const d = diagnose({ t: s.t, y: s.y });
  assert.equal(d.freq, 'D');
  assert.ok(d.notes.some((n) => n.includes('se ha detectado')));
  // misma serie declarada con otra frecuencia: cambia la anualización
  const dh = diagnose({ t: s.t.map((v, i) => s.t[0] + i * HOUR), y: s.y, freq: 'H' });
  assert.ok(Math.abs(dh.returns.annualVol / d.returns.annualVol - Math.sqrt(8760 / 365)) < 1e-9);
  // umbrales de muestra corta
  assert.equal(diagnose(gbm(249, 1)).flags.shortSample, true);
  assert.equal(diagnose(gbm(250, 1)).flags.shortSample, false);
  const monthly = (n) => ({ t: Float64Array.from({ length: n }, (_, i) => Date.UTC(2015, i, 1)), y: gbm(n, 3).y, freq: 'M' });
  assert.equal(diagnose(monthly(59)).flags.shortSample, true);
  assert.equal(diagnose(monthly(60)).flags.shortSample, false);
  assert.ok(diagnose(monthly(59)).notes.some((n) => n.includes('Muestra corta')));
});

test('C15 · opciones: escala, retardos de la ACF y submuestreo en series muy largas', () => {
  const s = gbm(3000, 151);
  const d = diagnose(s, { maxAcfLag: 12, maxTestObs: 500 });
  assert.equal(d.level.acf.length, 13);
  assert.equal(d.returns.acf.length, 13);
  assert.equal(d.level.adf.nObs + d.level.adf.usedLag + 1, 500, 'ADF con los 500 puntos más recientes');
  assert.ok(d.notes.some((n) => n.includes('500 más recientes')));
  assert.ok(d.notes.some((n) => n.includes('1 de cada 6')));
  assert.equal(d.returns.tFit.nObs, 499);
  assert.equal(d.returns.r.length, 2999, 'los rendimientos se devuelven completos');
  // escala forzada
  const lv = diagnose(s, { scale: 'level' });
  assert.equal(lv.scale, 'level');
  assert.equal(lv.returns.kind, 'diff');
  assert.equal(lv.canLog, true);
  assert.ok(lv.levelLog !== null);
  assert.equal(lv.flags.scale, 'level');
  assert.equal(lv.flags.stationary, lv.flags.stationaryLevel);
  assert.equal(diagnose(s).flags.stationary, diagnose(s).flags.stationaryLog);
  // pedir logaritmos con valores ≤ 0 no es posible
  const neg = diagnose(series(200, (i) => Math.sin(i) * 3), { scale: 'log' });
  assert.equal(neg.scale, 'level');
  assert.ok(neg.notes.some((n) => n.includes('logaritmos')));
});

test('C16 · la escala adecuada: proceso aditivo frente a multiplicativo', () => {
  // aditivo y positivo: el tamaño de los cambios no depende del nivel → se sugiere nivel
  const z = gaussian(161);
  let x = 0;
  const add = diagnose(series(2500, (i) => { x = 0.97 * x + z(); return 40 + 25 * Math.sin(i / 200) + x; }));
  assert.equal(add.canLog, true);
  assert.equal(add.transform.suggested, 'level');
  assert.ok(add.transform.volLevelCorr.log < -0.15);
  assert.ok(Math.abs(add.transform.volLevelCorr.diff) < 0.1);
  assert.ok(add.notes.some((n) => n.includes('sin transformar')));
  // multiplicativo: los cambios absolutos crecen con el nivel → logaritmo
  const mul = diagnose(gbm(2500, 162, 0.03));
  assert.equal(mul.transform.suggested, 'log');
  assert.ok(mul.transform.volLevelCorr.diff > 0.2);
  assert.ok(Math.abs(mul.transform.volLevelCorr.log) < 0.1);
});

test('C17 · DIAG_THRESHOLDS reúne los umbrales y no se puede modificar', () => {
  const th = DIAG_THRESHOLDS;
  assert.ok(Object.isFrozen(th) && Object.isFrozen(th.shortSample));
  assert.equal(th.alpha, 0.05);
  assert.equal(th.constantRunMin, 5);
  assert.equal(th.outlierRobustZ, 6);
  assert.equal(th.acfMaxLag, 60);
  assert.equal(th.ljungBoxLags, 10);
  assert.equal(th.archLags, 5);
  assert.equal(th.jumpSigma, 3.5);
  assert.equal(th.jumpMinCount, 3);
  assert.equal(th.jumpExcessRatio, 3);
  assert.equal(th.fatTailExcessKurt, 1);
  assert.equal(th.fatTailNu, 10);
  assert.equal(th.seasonPValue, 0.01);
  assert.equal(th.seasonMinStrength, 0.02);
  assert.equal(th.halfLifeFraction, 0.25);
  assert.equal(th.rollingVolMinWindow, 20);
  assert.deepEqual({ ...th.shortSample }, { QH: 250, H: 250, D: 250, B: 250, W: 60, M: 60, Q: 20, Y: 20 });
  assert.doesNotThrow(() => JSON.stringify(th));
});

test('C18 · determinista y sin efectos sobre la entrada', () => {
  const s = EX.futuros[2];
  const t = Float64Array.from(s.t);
  const y = Float64Array.from(s.y);
  const a = summarizeDiagnostics(diagnose(s));
  const b = summarizeDiagnostics(diagnose(s));
  assert.deepEqual(a, b);
  assert.deepEqual(s.t, t);
  assert.deepEqual(s.y, y);
});

// ───────────────────────── rendimiento ─────────────────────────

test('C19 · rendimiento: un año cuartohorario (35 040 puntos) muy por debajo de 2 s', (t) => {
  const z = gaussian(191);
  const u = z.uniform;
  let x = 0;
  const s = series(35040, (i) => {
    x = 0.995 * x + 4 * z() + (u() < 0.002 ? 80 * z() : 0);
    const h = (i % 96) / 4;
    return 60 + 25 * Math.sin(((h - 8) / 24) * 2 * Math.PI) + (Math.floor(i / 96) % 7 >= 5 ? -12 : 0) + x;
  }, { freq: 'QH', step: 900_000, start: Date.UTC(2025, 0, 6) });
  const t0 = performance.now();
  const d = diagnose(s);
  const ms = performance.now() - t0;
  t.diagnostic(`35 040 puntos con valores ≤ 0, desestacionalizada (${d.seasonallyAdjusted.components.join(', ')}): ${ms.toFixed(0)} ms`);
  checkShape(d, 'qh');
  assert.ok(ms < 1500, `${ms.toFixed(0)} ms`);
  assert.equal(d.seasonality.hod.significant, true);
  assert.equal(d.seasonality.dow.resolution, 'day');
  assert.equal(d.seasonality.moy, null);
  assert.equal(d.flags.meanReverting, true);
  assert.equal(d.flags.jumps, true);
  // positiva (dos escalas) y cinco veces más larga (entra el submuestreo)
  const pos = { t: s.t, y: s.y.map((v) => Math.exp(v / 60)), freq: 'QH' };
  const t1 = performance.now();
  diagnose(pos);
  const ms1 = performance.now() - t1;
  const n5 = 5 * 35040;
  const long = { t: Float64Array.from({ length: n5 }, (_, i) => s.t[0] + i * 900_000), y: Float64Array.from({ length: n5 }, (_, i) => pos.y[i % 35040] * (1 + 0.01 * Math.sin(i))), freq: 'QH' };
  const t2 = performance.now();
  const dl = diagnose(long);
  const ms2 = performance.now() - t2;
  t.diagnostic(`35 040 puntos positivos (nivel y logaritmo): ${ms1.toFixed(0)} ms · 175 200 puntos: ${ms2.toFixed(0)} ms`);
  assert.ok(ms1 < 1500);
  assert.ok(ms2 < 6000);
  assert.ok(dl.notes.some((n) => n.includes('50000 más recientes')));
});
