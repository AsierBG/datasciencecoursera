// app/python/calibracion.py frente al motor JS: la re-estimación en Python (numpy + scipy)
// debe dar los mismos parámetros y la misma log-verosimilitud que la aplicación.
//
//   1. Resultados guardados (tests/reference/models.json → "calibracion"): 36 combinaciones
//      de serie × modelo calculadas con calibracion.py al generar las referencias.
//   2. En vivo (si /opt/riesgo-venv/bin/python existe): el motor calibra varias variables,
//      escribe una receta y el CSV de históricos, y `recalibrar(receta, csv)` los rehace.
//
// Tolerancias (y lo que se consigue): log-verosimilitud ≤ 1e-6 absoluto (≈ 1e-8);
// parámetros ≤ 1e-4 relativo o ≤ 1e-3 errores estándar (≈ 1e-6 relativo en casos interiores;
// con un parámetro en una cota, ≈ 1e-5).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fitDynamic } from '../../app/src/engine/models/dynamic.js';
import { fitModel, toRecipeVar } from '../../app/src/engine/model.js';
import { nextTimes } from '../../app/src/engine/core/time.js';
import {
  ROOT, loadRef, refSeries, loadSpotDiario, loadSpotHorario, loadFuturos, relDiff,
} from './models.helpers.js';

const ref = loadRef();
const S = refSeries();
const PYTHON = '/opt/riesgo-venv/bin/python';

const flat = (p) => {
  const out = {};
  for (const k of ['c', 'phi', 'sigma', 'omega', 'alpha', 'beta', 'gamma', 'lambda', 'nu']) if (typeof p[k] === 'number') out[k] = p[k];
  if (p.jump) for (const k of ['lambda', 'mu', 'sigma']) out[`jump.${k}`] = p.jump[k];
  return out;
};
const seOf = (stderr, name) => (name.startsWith('jump.') ? stderr.jump[name.slice(5)] : stderr[name]);

/** Compara parámetros JS ↔ Python: relativo 1e-4, o 1e-3 errores estándar. Devuelve el peor relativo. */
function compareParams(id, js, py) {
  const a = flat(js.params);
  const b = flat(py);
  let worst = 0;
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), `${id}: mismos parámetros`);
  for (const name of Object.keys(a)) {
    const d = Math.abs(a[name] - b[name]);
    const rel = d / Math.max(Math.abs(a[name]), 1e-12);
    const se = seOf(js.stderr, name);
    const ok = rel < 1e-4 || (se > 0 && d < 1e-3 * se) || d < 1e-9;
    assert.ok(ok, `${id}: ${name} JS=${a[name]} Python=${b[name]} (rel ${rel.toExponential(2)}, e.e. ${se})`);
    if (se > 0 && d > 1e-12) worst = Math.max(worst, rel);
  }
  return worst;
}

test('calibracion.py (resultados guardados) coincide con el motor en todos los tipos de modelo', () => {
  assert.ok(Array.isArray(ref.calibracion) && ref.calibracion.length >= 30, 'faltan los resultados de calibracion.py: regenera models.json');
  const kinds = new Set();
  let worstLl = 0;
  for (const c of ref.calibracion) {
    const id = `${c.series} · ${c.spec.mean}+${c.spec.vol}+${c.spec.dist}${c.spec.jumps ? '+saltos' : ''}`;
    kinds.add(`${c.spec.vol}/${c.spec.dist}${c.spec.jumps ? '/J' : ''}`);
    const f = fitDynamic(S[c.series].u, c.spec);
    const dLl = Math.abs(f.logLik - c.loglik);
    worstLl = Math.max(worstLl, dLl);
    assert.ok(dLl < 1e-6, `${id}: ℓ JS=${f.logLik} Python=${c.loglik}`);
    assert.ok(relDiff(f.params.sigma2Init, c.params.sigma2Init) < 1e-12, `${id}: b`);
    assert.ok(relDiff(f.sigma2Next, c.sigma2Next) < 1e-5, `${id}: sigma2Next JS=${f.sigma2Next} Python=${c.sigma2Next}`);
    compareParams(id, f, c.params);
  }
  // Todas las volatilidades, las tres distribuciones y los saltos están cubiertos.
  for (const k of ['const/normal', 'const/t', 'ewma/normal', 'garch/normal', 'garch/t', 'garch/empirical', 'gjr/normal', 'gjr/t',
    'egarch/normal', 'egarch/t', 'const/normal/J']) assert.ok(kinds.has(k), `falta ${k}`);
  assert.ok(worstLl < 1e-6);
});

test('calibracion.py (resultados guardados) con el anclaje de la media: mismos parámetros que el motor', () => {
  assert.ok(Array.isArray(ref.calibracionAnclada) && ref.calibracionAnclada.length >= 3, 'faltan los resultados anclados: regenera models.json');
  let triggered = 0;
  for (const c of ref.calibracionAnclada) {
    const id = `${c.series} · ${c.spec.mean}+${c.spec.vol}+${c.spec.dist} (anclaje)`;
    const f = fitDynamic(S[c.series].u, c.spec, { meanTargeting: true });
    assert.equal(f.params.meanTargeted, c.mediaAnclada, id);
    assert.equal(f.params.meanTargeted, c.params.meanTargeted, id);
    assert.ok(Math.abs(f.logLik - c.loglik) < 1e-6, `${id}: ℓ JS=${f.logLik} Python=${c.loglik}`);
    assert.ok(relDiff(f.sigma2Next, c.sigma2Next) < 1e-5, `${id}: sigma2Next`);
    compareParams(id, f, c.params);
    assert.ok(relDiff(f.meanTargeting.uBar, c.uBar) < 1e-12 && relDiff(f.meanTargeting.sdU, c.sdU) < 1e-12, `${id}: media y desviación de u`);
    if (c.mediaAnclada) {
      triggered++;
      assert.ok(relDiff(f.params.muJoint, c.muConjunta) < 1e-5, `${id}: μ conjunta JS=${f.params.muJoint} Python=${c.muConjunta}`);
      assert.ok(relDiff(f.params.c / (1 - f.params.phi), c.uBar) < 1e-12, `${id}: nivel anclado`);
      assert.equal(c.stderr.c, null);
      assert.equal(f.stderr.c, null);
      for (const k of ['phi', 'omega', 'alpha', 'beta']) assert.ok(relDiff(f.stderr[k], c.stderr[k]) < 1e-3, `${id}: e.e. de ${k} JS=${f.stderr[k]} Python=${c.stderr[k]}`);
    } else {
      assert.equal(c.muConjunta, null);
      assert.ok(f.stderr.c > 0);
    }
  }
  assert.ok(triggered >= 2, 'el anclaje debe activarse en al menos dos casos guardados');
});

test('calibracion.py en vivo: recalibrar(receta, csv) reproduce la calibración de la aplicación', { skip: !existsSync(PYTHON) && 'no hay intérprete de Python' }, (t) => {
  const spot = loadSpotDiario();
  const fut = loadFuturos();
  const hourly = loadSpotHorario();
  const drift = { mode: 'hist', annual: 0, level: null, curve: { points: [], interp: 'linear', applySeasonalShape: false, anchor: 'median' } };
  const mk = (over) => ({ family: 'dynamic', transform: 'log', seasonality: null, mean: 'rw', vol: 'const', dist: 'normal', jumps: false, drift, params: null, paramsSource: 'fit', start: null, ...over });
  const defs = [
    { symbol: 'ELEC', series: { t: fut.t, y: fut.cols[0], freq: 'B' }, model: mk({ vol: 'garch', dist: 't' }) },
    { symbol: 'GAS', series: { t: fut.t, y: fut.cols[1], freq: 'B' }, model: mk({ vol: 'ewma' }), fixedParams: { lambda: 0.94 } },
    { symbol: 'CO2', series: { t: fut.t, y: fut.cols[2], freq: 'B' }, model: mk({ vol: 'egarch', dist: 'empirical' }) },
    { symbol: 'SPOT', series: spot, model: mk({ transform: 'none', mean: 'ar1', seasonality: { components: ['dow', 'moy'], trend: true }, dist: 't' }) },
    { symbol: 'SPOT_SALTOS', series: spot, model: mk({ transform: 'none', mean: 'ar1', seasonality: { components: ['dow'] }, jumps: true }) },
    { symbol: 'SPOT_LOG', series: spot, model: mk({ transform: 'log', mean: 'ar1' }) },
    { symbol: 'HORARIO', series: { t: hourly.t.subarray(0, 6000), y: hourly.y.subarray(0, 6000), freq: 'H' },
      model: mk({ transform: 'none', mean: 'ar1', seasonality: { components: ['hod', 'dow'], interactHodDow: true }, vol: 'gjr' }) },
  ];
  // La aplicación calibra…
  const fits = {};
  const variables = defs.map((d, i) => {
    const f = fitModel(d.series, d.model, d.fixedParams ? { fixedParams: d.fixedParams } : {});
    fits[d.symbol] = f;
    const times = nextTimes(f.state.lastT, d.series.freq, 5);
    return toRecipeVar({ id: `v${i}`, symbol: d.symbol, name: d.symbol, unit: '', kind: 'historical', model: d.model }, f, times, { origin: f.state.lastT });
  });
  const recipe = { format: 'riesgo-lab/receta', version: 1, settings: { freq: 'D' }, variables };
  // …y exporta los históricos: fecha;<SÍMBOLOS…> con coma decimal y celdas vacías donde no hay dato.
  const rows = new Map();
  defs.forEach((d, j) => {
    for (let i = 0; i < d.series.t.length; i++) {
      const key = d.series.t[i];
      if (!rows.has(key)) rows.set(key, new Array(defs.length).fill(''));
      rows.get(key)[j] = String(d.series.y[i]).replace('.', ',');
    }
  });
  const pad = (v) => String(v).padStart(2, '0');
  const stamp = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const lines = [`fecha;${defs.map((d) => d.symbol).join(';')}`];
  for (const key of [...rows.keys()].sort((a, b) => a - b)) lines.push(`${stamp(key)};${rows.get(key).join(';')}`);
  const dir = mkdtempSync(join(tmpdir(), 'riesgo-lab-cal-'));
  try {
    writeFileSync(join(dir, 'receta.json'), JSON.stringify(recipe));
    writeFileSync(join(dir, 'historicos.csv'), lines.join('\n'));
    const code = [
      'import sys, json',
      `sys.path.insert(0, ${JSON.stringify(join(ROOT, 'app', 'python'))})`,
      'import calibracion as cal',
      'receta = json.load(open(sys.argv[1], encoding="utf-8"))',
      'res = cal.recalibrar(receta, sys.argv[2], imprimir=True)',
      'out = {s: {"params": r["params"], "logLik": r["logLik"], "logLikApp": r["logLikApp"], "logLikEnParamsApp": r["logLikEnParamsApp"],',
      '           "difMaxRelativa": r["difMaxRelativa"], "converge": r["converge"], "sigma2Next": r["ajuste"]["sigma2Next"],',
      '           "mediaAnclada": r["mediaAnclada"], "mediaAncladaApp": r["mediaAncladaApp"], "muConjunta": r["ajuste"]["muConjunta"]} for s, r in res.items()}',
      'print("@@JSON@@" + json.dumps(out))',
    ].join('\n');
    // -B: sin __pycache__ dentro de app/python (esa carpeta se publica tal cual).
    const run = spawnSync(PYTHON, ['-B', '-c', code, join(dir, 'receta.json'), join(dir, 'historicos.csv')], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(run.status, 0, `Python falló:\n${run.stderr}`);
    const [table, json] = run.stdout.split('@@JSON@@');
    const py = JSON.parse(json);
    // La tabla impresa lleva una sección por variable y las columnas de comparación.
    for (const d of defs) assert.match(table, new RegExp(`\\n${d.symbol} — `));
    assert.match(table, /parámetro\s+aplicación\s+Python\s+dif\. relativa/);
    assert.match(table, /log-verosimilitud/);
    let worstRel = 0;
    let worstLl = 0;
    for (const d of defs) {
      const f = fits[d.symbol];
      const r = py[d.symbol];
      assert.ok(r, `falta ${d.symbol} en la salida de Python`);
      assert.equal(r.logLikApp, f.logLik);
      // misma verosimilitud evaluada en los parámetros de la aplicación
      assert.ok(Math.abs(r.logLikEnParamsApp - f.logLik) < 1e-7, `${d.symbol}: ℓ(app) en Python ${r.logLikEnParamsApp} ≠ ${f.logLik}`);
      // y mismo máximo al reestimar desde cero
      assert.ok(Math.abs(r.logLik - f.logLik) < 1e-6, `${d.symbol}: ℓ Python ${r.logLik} JS ${f.logLik}`);
      worstLl = Math.max(worstLl, Math.abs(r.logLik - f.logLik));
      worstRel = Math.max(worstRel, compareParams(d.symbol, f, r.params));
      assert.ok(relDiff(r.sigma2Next, f.state.sigma2Next) < 1e-5, `${d.symbol}: sigma2Next`);
      assert.equal(r.converge, f.converged, d.symbol);
      assert.deepEqual(r.params.fixed, f.params.fixed, d.symbol);
      // anclaje de la media: la misma decisión en la aplicación y en Python
      assert.equal(r.params.meanTargeted, f.params.meanTargeted, `${d.symbol}: anclaje`);
      assert.equal(r.mediaAnclada, f.params.meanTargeted);
      assert.equal(r.mediaAncladaApp, f.params.meanTargeted);
      // estacionalidad: nivel, tendencia y perfiles
      const sj = f.params.seasonal;
      const sp = r.params.seasonal;
      if (!sj) { assert.equal(sp, null); continue; }
      assert.ok(Math.abs(sp.level - sj.level) < 1e-8, `${d.symbol}: nivel estacional`);
      assert.ok(Math.abs(sp.trendPerYear - sj.trendPerYear) < 1e-8);
      assert.equal(sp.nCoef, sj.nCoef);
      assert.equal(sp.interactHodDow, sj.interactHodDow);
      for (const k of ['hod', 'hodWorkday', 'hodWeekend', 'dow', 'moy']) {
        if (sj[k] === null) { assert.equal(sp[k], null, `${d.symbol}: ${k}`); continue; }
        assert.equal(sp[k].length, sj[k].length);
        for (let i = 0; i < sj[k].length; i++) assert.ok(Math.abs(sp[k][i] - sj[k][i]) < 1e-8, `${d.symbol}: ${k}[${i}]`);
      }
    }
    assert.equal(py.GAS.params.lambda, 0.94);
    // En HORARIO (AR(1) estacional con GJR) el anclaje se activa: c = (1−φ)·media(u) en los dos lados.
    assert.equal(fits.HORARIO.params.meanTargeted, true);
    assert.equal(py.HORARIO.params.meanTargeted, true);
    assert.ok(fits.HORARIO.warnings.some((w) => /anclado a la media de los datos/.test(w)));
    assert.match(table, /Nivel de largo plazo anclado a la media de los datos: aplicación sí, Python sí/);
    assert.ok(relDiff(py.HORARIO.muConjunta, fits.HORARIO.params.muJoint) < 1e-5);
    assert.equal(fits.ELEC.params.meanTargeted, false);
    assert.equal(py.ELEC.params.meanTargeted, false);
    t.diagnostic(`JS ↔ Python: peor diferencia relativa de parámetros ${worstRel.toExponential(1)}, de log-verosimilitud ${worstLl.toExponential(1)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
