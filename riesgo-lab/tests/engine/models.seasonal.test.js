// Estacionalidad determinista (models/seasonal.js) frente a statsmodels OLS sobre el
// histórico horario de ejemplo (17.520 horas) y propiedades de la forma centrada.
//
// Tolerancias: coeficientes ≤ 1e-9 absoluto (se consigue ≈ 3e-12, sobre precios de ~100);
// errores estándar ≤ 1e-9 relativo (≈ 1e-14); RSS ≤ 1e-11 relativo; s(τ) en fechas futuras
// ≤ 1e-9 absoluto.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fitSeasonal, evalSeasonal, seasonalShape, seasonalAt, seasonalShapeAt, normalizeSeasonality,
} from '../../app/src/engine/models/seasonal.js';
import { ols } from '../../app/src/engine/core/linalg.js';
import { timeFeatures } from '../../app/src/engine/core/time.js';
import {
  loadRef, loadSpotHorario, loadSpotCuartohorario, loadSpotDiario, loadFuturos, relDiff,
} from './models.helpers.js';

const ref = loadRef();
const H = loadSpotHorario();
const HOUR = 3_600_000;
const DAY = 86_400_000;

test('el histórico horario es el del generador de referencias', () => {
  assert.equal(H.t.length, ref.seasonal.n);
  assert.equal(H.t[0], ref.seasonal.t0);
  assert.equal(H.t[H.t.length - 1], ref.seasonal.tLast);
  let s = 0;
  for (const v of H.y) s += v;
  assert.ok(relDiff(s, ref.seasonal.ySum) < 1e-12);
});

test('coeficientes OLS de las ficticias de calendario frente a statsmodels', () => {
  for (const c of ref.seasonal.cases) {
    const id = `${c.components.join('+')}${c.trend ? '+tendencia' : ''}${c.interactHodDow ? '+interacción' : ''}`;
    const sf = fitSeasonal(H.t, H.y, { components: c.components, trend: c.trend, interactHodDow: c.interactHodDow }, { freq: 'H' });
    assert.deepEqual(sf.ols.names, c.names, id);
    assert.equal(sf.ols.nObs, c.nObs);
    assert.equal(sf.params.nCoef, c.names.length);
    for (let j = 0; j < c.names.length; j++) {
      assert.ok(Math.abs(sf.ols.beta[j] - c.beta[j]) < 1e-9, `${id} ${c.names[j]}: ${sf.ols.beta[j]} ≠ ${c.beta[j]}`);
      assert.ok(relDiff(sf.ols.stderr[j], c.stderr[j]) < 1e-9, `${id} e.e. ${c.names[j]}`);
    }
    assert.ok(relDiff(sf.ols.rss, c.rss) < 1e-11, `${id}: RSS`);
    assert.ok(Math.abs(sf.ols.r2 - c.r2) < 1e-12, `${id}: R²`);
    assert.ok(Math.abs(sf.params.r2 - c.r2) < 1e-12);
    // Valores ajustados y s(τ) en 9 días futuros.
    for (let i = 0; i < 48; i++) assert.ok(Math.abs(sf.fitted[i] - c.fittedHead[i]) < 1e-9, `${id}: ajustado ${i}`);
    const fut = evalSeasonal(sf.params, c.future);
    for (let i = 0; i < fut.length; i++) assert.ok(Math.abs(fut[i] - c.futureFit[i]) < 1e-9, `${id}: futuro ${i}`);
    let m = 0;
    for (const v of sf.fitted) m += v;
    assert.ok(Math.abs(m / sf.fitted.length - c.meanFitted) < 1e-9);
  }
});

test('las ecuaciones normales por categorías coinciden con ols() denso (QR/Cholesky de linalg.js)', () => {
  // Diseño denso construido a mano para hod (interacción) + dow + tendencia, sobre 60 días.
  const n = 24 * 60;
  const t = H.t.subarray(0, n);
  const x = H.y.subarray(0, n);
  const sf = fitSeasonal(t, x, { components: ['hod', 'dow'], trend: true, interactHodDow: true }, { freq: 'H' });
  const feat = timeFeatures(t);
  const cols = [new Float64Array(n).fill(1), Float64Array.from(t, (v) => (v - t[0]) / (365.25 * DAY))];
  for (const weekend of [false, true]) {
    for (let s = 1; s < 24; s++) cols.push(Float64Array.from(t, (_, i) => (feat.hour[i] === s && (feat.dow[i] > 4) === weekend ? 1 : 0)));
  }
  for (let d = 1; d < 7; d++) cols.push(Float64Array.from(t, (_, i) => (feat.dow[i] === d ? 1 : 0)));
  const dense = ols(cols, x);
  assert.equal(sf.ols.beta.length, dense.beta.length);
  for (let j = 0; j < dense.beta.length; j++) {
    assert.ok(Math.abs(sf.ols.beta[j] - dense.beta[j]) < 1e-8, `${sf.ols.names[j]}: ${sf.ols.beta[j]} ≠ ${dense.beta[j]}`);
    assert.ok(relDiff(sf.ols.stderr[j], dense.stderr[j]) < 1e-8);
  }
  assert.ok(relDiff(sf.ols.rss, dense.rss) < 1e-10);
});

test('forma centrada: s = nivel + tendencia + s̃, residuos y evaluación puntual', () => {
  for (const cfg of [
    { components: ['hod', 'dow', 'moy'], trend: false, interactHodDow: false },
    { components: ['hod', 'dow', 'moy'], trend: true, interactHodDow: true },
    { components: ['hod', 'moy'], trend: false, interactHodDow: true },
    { components: ['dow'], trend: false },
  ]) {
    const sf = fitSeasonal(H.t, H.y, cfg, { freq: 'H' });
    const sp = sf.params;
    // fitted se calcula con evalSeasonal(params, t): mismos bits (es lo que permite refiltrar igual).
    assert.deepEqual(sf.fitted, evalSeasonal(sp, H.t));
    const shape = seasonalShape(sp, H.t);
    for (let i = 0; i < H.t.length; i += 37) {
      const trend = sp.trend ? sp.trendPerYear * ((H.t[i] - sp.t0) / (365.25 * DAY)) : 0;
      assert.ok(Math.abs(sf.fitted[i] - (sp.level + trend + shape[i])) < 1e-10);
      assert.equal(sf.resid[i], H.y[i] - sf.fitted[i]);
      assert.equal(seasonalAt(sp, H.t[i]), sf.fitted[i]);
      assert.equal(seasonalShapeAt(sp, H.t[i]), shape[i]);
    }
    // Residuos OLS: media nula (hay constante).
    let m = 0;
    for (const v of sf.resid) m += v;
    assert.ok(Math.abs(m / sf.resid.length) < 1e-9);
    // Cada efecto está centrado.
    const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
    if (sp.hod) assert.ok(Math.abs(mean(sp.hod)) < 1e-10);
    if (sp.hodWorkday) { assert.ok(Math.abs(mean(sp.hodWorkday)) < 1e-10); assert.ok(Math.abs(mean(sp.hodWeekend)) < 1e-10); }
    if (sp.dow) assert.ok(Math.abs(mean(sp.dow)) < 1e-10);
    if (sp.moy) {
      const w = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      assert.ok(Math.abs(sp.moy.reduce((s, v, j) => s + v * w[j], 0) / 365.25) < 1e-10);
    }
    // JSON puro (se guarda dentro de Params.seasonal).
    assert.deepEqual(JSON.parse(JSON.stringify(sp)), sp);
  }
});

test('s̃ tiene media cero sobre un ciclo completo del calendario (28 años)', () => {
  const sf = fitSeasonal(H.t, H.y, { components: ['hod', 'dow', 'moy'], interactHodDow: true }, { freq: 'H' });
  // 2001–2028: 10.227 días = 1.461 semanas exactas; cada mes pesa lo que dura.
  const nDays = 10227;
  const start = Date.UTC(2001, 0, 1);
  let sum = 0;
  const day = new Float64Array(24);
  for (let d = 0; d < nDays; d++) {
    for (let h = 0; h < 24; h++) day[h] = start + d * DAY + h * HOUR;
    const sh = seasonalShape(sf.params, day);
    for (let h = 0; h < 24; h++) sum += sh[h];
  }
  assert.ok(Math.abs(sum / (nDays * 24)) < 1e-9, `media de s̃ = ${sum / (nDays * 24)}`);
});

test('perfil horario distinto en laborables y fin de semana', () => {
  const sf = fitSeasonal(H.t, H.y, { components: ['hod', 'dow'], interactHodDow: true }, { freq: 'H' });
  const sp = sf.params;
  assert.equal(sp.interactHodDow, true);
  assert.equal(sp.hod, null);
  assert.equal(sp.hodWorkday.length, 24);
  assert.equal(sp.hodWeekend.length, 24);
  // s(τ) es la media de x por (tipo de día × hora) más el efecto del día: con hod×tipo y dow
  // el modelo está saturado dentro de cada día de la semana solo en media → comprobamos la
  // media de los residuos por (hora, laborable/festivo), que OLS anula.
  const feat = timeFeatures(H.t);
  const acc = new Float64Array(48);
  const cnt = new Float64Array(48);
  for (let i = 0; i < H.t.length; i++) {
    const k = (feat.dow[i] > 4 ? 24 : 0) + feat.hour[i];
    acc[k] += sf.resid[i];
    cnt[k]++;
  }
  for (let k = 0; k < 48; k++) assert.ok(Math.abs(acc[k] / cnt[k]) < 1e-9, `celda ${k}`);
  // Sin componente 'dow' el nivel del fin de semana va a un efecto de día igual para S y D.
  const s2 = fitSeasonal(H.t, H.y, { components: ['hod'], interactHodDow: true }, { freq: 'H' });
  assert.ok(s2.ols.names.includes('weekend'));
  assert.equal(s2.params.dow[5], s2.params.dow[6]);
  assert.equal(s2.params.dow[0], s2.params.dow[4]);
  assert.notEqual(s2.params.dow[0], s2.params.dow[5]);
});

test('datos cuartohorarios: 96 franjas', () => {
  const q = loadSpotCuartohorario();
  const sf = fitSeasonal(q.t, q.y, { components: ['hod', 'dow'], interactHodDow: true }, { freq: 'QH' });
  assert.equal(sf.params.slots, 96);
  assert.equal(sf.params.hodWorkday.length, 96);
  assert.equal(sf.ols.nParams, 1 + 95 + 95 + 6);
  // 00:15 y 00:30 son franjas distintas
  const a = seasonalAt(sf.params, Date.UTC(2026, 11, 28, 0, 15));
  const b = seasonalAt(sf.params, Date.UTC(2026, 11, 28, 0, 30));
  assert.notEqual(a, b);
  assert.ok(sf.ols.r2 > 0 && sf.ols.r2 < 1);
  // Solo dos meses de histórico: la estacionalidad mensual no se puede estimar.
  assert.throws(() => fitSeasonal(q.t, q.y, { components: ['hod', 'moy'] }, { freq: 'QH' }), /estacionalidad mensual.*no tiene datos de/s);
});

test('datos diarios y de días laborables', () => {
  const d = loadSpotDiario();
  const sf = fitSeasonal(d.t, d.y, { components: ['dow', 'moy'] }, { freq: 'D' });
  assert.equal(sf.params.slots, null);
  assert.equal(sf.ols.nParams, 1 + 6 + 11);
  assert.deepEqual(sf.params.dowObserved, [true, true, true, true, true, true, true]);
  // Futuros: solo laborables → sábado y domingo neutros y aviso.
  const f = loadFuturos();
  const sb = fitSeasonal(f.t, f.cols[0], { components: ['dow'] }, { freq: 'B' });
  assert.deepEqual(sb.params.dowObserved, [true, true, true, true, true, false, false]);
  assert.equal(sb.params.dow[5], 0);
  assert.equal(sb.params.dow[6], 0);
  assert.equal(sb.ols.nParams, 5);
  assert.ok(sb.warnings.some((w) => /sábado, domingo/.test(w)));
  assert.ok(Math.abs(sb.params.dow.slice(0, 5).reduce((s, v) => s + v, 0)) < 1e-10);
});

test('normalizeSeasonality y errores en castellano', () => {
  assert.equal(normalizeSeasonality(null, 'H'), null);
  assert.equal(normalizeSeasonality({ components: [], trend: false }, 'H'), null);
  assert.deepEqual(normalizeSeasonality({ components: ['moy', 'hod'], interactHodDow: true }, 'H'),
    { components: ['hod', 'moy'], trend: false, interactHodDow: true, slots: 24 });
  assert.deepEqual(normalizeSeasonality({ components: ['dow'], interactHodDow: true }, 'D'),
    { components: ['dow'], trend: false, interactHodDow: false, slots: null });
  assert.equal(normalizeSeasonality({ components: ['hod'] }, 'QH').slots, 96);
  assert.throws(() => normalizeSeasonality({ components: ['hod'] }, 'D'), /hora del día.*no tiene sentido con la frecuencia/);
  assert.throws(() => normalizeSeasonality({ components: ['dow'] }, 'M'), /día de la semana.*no tiene sentido/);
  assert.throws(() => normalizeSeasonality({ components: ['wom'] }, 'D'), /Componente estacional desconocido/);
  const d = loadSpotDiario();
  // menos de un año → sin estacionalidad mensual
  assert.throws(() => fitSeasonal(d.t.subarray(0, 200), d.y.subarray(0, 200), { components: ['moy'] }, { freq: 'D' }), /Hace falta al menos un año completo/);
  // demasiados coeficientes para tan pocos datos
  assert.throws(() => fitSeasonal(H.t.subarray(0, 40), H.y.subarray(0, 40), { components: ['hod', 'dow'] }, { freq: 'H' }), /Hacen falta al menos \d+ observaciones/);
  // un día sin todas las horas
  assert.throws(() => fitSeasonal(H.t.subarray(0, 20), H.y.subarray(0, 20), { components: ['hod'] }, { freq: 'H' }), /perfil horario.*no tiene datos de 4 de las 24 franjas/);
  assert.throws(() => evalSeasonal(null, [0]), /Faltan los parámetros de la estacionalidad/);
  // valores no finitos
  const bad = Float64Array.from(d.y);
  bad[5] = NaN;
  assert.throws(() => fitSeasonal(d.t, bad, { components: ['dow'] }, { freq: 'D' }), /valores no numéricos/);
  // la tendencia avisa de que se extrapola
  const tr = fitSeasonal(d.t, d.y, { components: ['dow'], trend: true }, { freq: 'D' });
  assert.ok(tr.warnings.some((w) => /tendencia lineal/.test(w)));
  assert.ok(Number.isFinite(tr.params.trendPerYear) && tr.params.trendPerYear !== 0);
});
