// Pruebas de app/src/engine/dependence.js frente a scipy, pandas y numpy.
//
// Referencias: tests/reference/dependence.json, generado por tests/reference/gen_dependence.py
// (versiones de las bibliotecas en REF.meta). Las muestras de n = 500 están en el JSON; las
// de n = 5 000 y la de 7 × 20 000 se regeneran aquí con el mismo generador exacto que usa
// el script de Python (Lehmer + cociente de uniformes, solo + − × ÷ √) y se comprueba su
// huella bit a bit antes de comparar nada.
//
// Ejecutar:  node --test tests/engine/dependence.test.js      (desde riesgo-lab/)
//
// TOLERANCIAS (|obtenido − esperado| ≤ atol + rtol·|esperado|):
//   CORR     atol 1e-12              correlaciones (Pearson, Spearman, Kendall y convertidas)
//   CI       atol 1e-10              intervalos de confianza y factor κ
//   PVAL     rtol 1e-7, atol 1e-300  p-valores (hasta ~1e-250)
//   BVN      atol 1e-13              normal bivariante frente a scipy (el encargo pedía 1e-10)
//   TAIL     atol 1e-12              coeficientes de cola (cocientes de recuentos) y su
//                                    valor gaussiano
//   LOGLIK   rtol 1e-10              log-verosimilitud de las cópulas en (R, ν) fijos
//                                    (el encargo pedía 1e-8; medido: 2e-13)
//   NU       rtol 1e-4               ν ajustado frente a scipy.optimize (medido: 1,4e-5 en
//                                    el caso más plano; ~1e-6 en los demás)
//   NU_CI    rtol 1e-4               extremos del intervalo de perfil de ν (medido: 9e-7)
//   ROLL     atol 1e-9               correlación móvil frente a pandas
// Los errores relajados a propósito (intervalos que deben contener el valor verdadero,
// ν cerca del verdadero…) son comprobaciones estadísticas sobre muestras fijas, no numéricas.
// Tiempos con 7 variables × 20 000 filas: se escriben como diagnóstico; los límites son
// holgados (solo detectan un algoritmo cuadrático).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as D from '../../app/src/engine/dependence.js';
import { cholesky } from '../../app/src/engine/core/linalg.js';

const REF = JSON.parse(readFileSync(new URL('../reference/dependence.json', import.meta.url), 'utf8'));

const CORR = { rtol: 0, atol: 1e-12 };
const CI = { rtol: 0, atol: 1e-10 };
const PVAL = { rtol: 1e-7, atol: 1e-300 };
const BVN = { rtol: 0, atol: 1e-13 };
const TAIL = { rtol: 0, atol: 1e-12 };
const LOGLIK = { rtol: 1e-10, atol: 0 };
const NU = { rtol: 1e-4, atol: 0 };
const NU_CI = { rtol: 1e-4, atol: 0 };
const ROLL = { rtol: 0, atol: 1e-9 };

// ───────────────────────── utilidades ─────────────────────────

/** Peor error (en unidades de tolerancia) entre dos estructuras numéricas anidadas. */
function worst(got, exp, tol, path = '') {
  if (typeof exp === 'number') {
    assert.equal(typeof got, 'number', `${path}: se esperaba un número`);
    assert.ok(Number.isFinite(got), `${path}: valor no finito (${got})`);
    const err = Math.abs(got - exp);
    const lim = tol.atol + tol.rtol * Math.abs(exp);
    assert.ok(err <= lim, `${path}: obtenido ${got}, esperado ${exp} (|Δ| = ${err.toExponential(2)} > ${lim.toExponential(2)})`);
    return err;
  }
  assert.equal(got.length, exp.length, `${path}: longitudes distintas`);
  let w = 0;
  for (let i = 0; i < exp.length; i++) w = Math.max(w, worst(got[i], exp[i], tol, `${path}[${i}]`));
  return w;
}

/** Ningún NaN, Infinity ni undefined en un resultado (recorre objetos y arrays). */
function assertClean(o, path = 'resultado') {
  if (o === null || typeof o === 'string' || typeof o === 'boolean') return;
  if (typeof o === 'number') {
    assert.ok(Number.isFinite(o), `${path}: valor no finito (${o})`);
    return;
  }
  assert.notEqual(o, undefined, `${path}: undefined`);
  if (ArrayBuffer.isView(o) || Array.isArray(o)) {
    for (let i = 0; i < o.length; i++) assertClean(o[i], `${path}[${i}]`);
    return;
  }
  for (const k of Object.keys(o)) assertClean(o[k], `${path}.${k}`);
}

function throwsCode(fn, code, re) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof Error);
    assert.equal(err.code, code, `código ${err.code}: ${err.message}`);
    if (re) assert.match(err.message, re);
    return true;
  });
}

// Generador compartido con Python (aritmética exacta en doble precisión).
function lehmer(seed) {
  let s = seed;
  const u = () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
  const normal = () => {
    for (;;) {
      const a = u();
      const b = u();
      const x = 1.7155277699214135 * (b - 0.5) / a;
      if (x * x <= -4.0 * Math.log(a)) return x;
    }
  };
  return { u, normal };
}

/** Muestra latente de una cópula gaussiana (nu = 0) o t (nu entero), como gen_dependence.py. */
function latentSample(seed, n, L, nu) {
  const rng = lehmer(seed);
  const d = L.length;
  const X = Array.from({ length: d }, () => new Float64Array(n));
  const e = new Float64Array(d);
  for (let t = 0; t < n; t++) {
    for (let j = 0; j < d; j++) e[j] = rng.normal();
    let w = 1.0;
    if (nu) {
      let s = 0.0;
      for (let q = 0; q < nu; q++) {
        const g = rng.normal();
        s += g * g;
      }
      w = Math.sqrt(s / nu);
    }
    for (let i = 0; i < d; i++) {
      let g = 0.0;
      for (let j = 0; j <= i; j++) g += L[i][j] * e[j];
      X[i][t] = nu ? g / w : g;
    }
  }
  return X;
}

const TRANSFORM = {
  identity: (v) => v,
  cube: (v) => v * v * v,
  exp: (v) => Math.exp(0.5 * v),
};

const DAY = 86400000;
const T0 = Date.UTC(2020, 0, 1);

function asAligned(cols, ids) {
  const n = cols[0].length;
  return {
    ids: ids ?? cols.map((_, j) => `v${j + 1}`),
    t: Float64Array.from({ length: n }, (_, i) => T0 + i * DAY),
    Z: cols.map((c) => Float64Array.from(c)),
  };
}

const cache = new Map();
/** Conjunto de datos de referencia → { ref, aligned } (regenerado si no está en el JSON). */
function dataset(name) {
  if (cache.has(name)) return cache.get(name);
  const ref = REF.datasets.find((d) => d.name === name);
  assert.ok(ref, `no existe el conjunto ${name}`);
  let cols;
  if (ref.stored) {
    cols = ref.columns;
  } else {
    const lat = latentSample(ref.seed, ref.n, ref.chol, ref.nuTrue ?? 0);
    lat.forEach((col, j) => {
      const fp = ref.fingerprint[j];
      let s = 0.0;
      for (let i = 0; i < col.length; i++) s += col[i];
      assert.equal(s, fp.sum, `${name}: la suma de la columna ${j} no coincide con la de Python`);
      assert.equal(col[0], fp.first);
      assert.equal(col[1], fp.second);
      assert.equal(col[col.length >> 1], fp.mid);
      assert.equal(col[col.length - 1], fp.last);
    });
    cols = lat.map((col, j) => col.map(TRANSFORM[ref.marginals[j]]));
  }
  const out = { ref, aligned: asAligned(cols) };
  cache.set(name, out);
  return out;
}

const SMALL = ['S3g', 'S3t4', 'S3t8', 'S6g', 'S6t4', 'S6t8'];
const LARGE = ['L3g', 'L3t4', 'L3t8', 'L6g', 'L6t4', 'L6t8'];
const ALL = [...SMALL, ...LARGE];

const pairKey = (p) => `${p.i}-${p.j}`;

// ═══════════════════════════ alignResiduals ═══════════════════════════

test('alignResiduals: unión interna de tres series con rangos y huecos distintos (= pandas)', () => {
  const { sets, expected } = REF.alignment;
  const input = sets.map((s) => ({ id: s.id, t: Float64Array.from(s.t), z: Float64Array.from(s.z) }));
  const copies = input.map((s) => ({ t: Float64Array.from(s.t), z: Float64Array.from(s.z) }));
  const al = D.alignResiduals(input);
  assert.deepEqual(al.ids, ['A', 'B', 'C']);
  assert.ok(al.t instanceof Float64Array);
  assert.deepEqual(Array.from(al.t), expected.t);
  assert.equal(al.Z.length, 3);
  al.Z.forEach((col, j) => {
    assert.ok(col instanceof Float64Array);
    assert.deepEqual(Array.from(col), expected.Z[j]);
  });
  assert.deepEqual(al.dropped.map((d) => [d.id, d.n, d.kept]), sets.map((s) => [s.id, s.t.length, expected.t.length]));
  assert.equal(al.reason, null);
  // No modifica las entradas.
  input.forEach((s, j) => {
    assert.deepEqual(s.t, copies[j].t);
    assert.deepEqual(s.z, copies[j].z);
  });
  // El orden de las series no cambia las filas seleccionadas.
  const rev = D.alignResiduals([input[2], input[0], input[1]]);
  assert.deepEqual(rev.ids, ['C', 'A', 'B']);
  assert.deepEqual(rev.t, al.t);
  assert.deepEqual(rev.Z[1], al.Z[0]);
});

test('alignResiduals: casos límite devuelven una alineación vacía, sin lanzar', () => {
  const a = { id: 'a', t: Float64Array.of(1, 2, 3), z: Float64Array.of(0.1, 0.2, 0.3) };
  const b = { id: 'b', t: Float64Array.of(10, 20, 30), z: Float64Array.of(1, 2, 3) };

  const none = D.alignResiduals([]);
  assert.equal(none.t.length, 0);
  assert.deepEqual(none.ids, []);
  assert.equal(none.reason, 'pocas-series');

  // Con minSeries: 2, una sola serie también da la alineación vacía.
  const one = D.alignResiduals([a], { minSeries: 2 });
  assert.equal(one.t.length, 0);
  assert.deepEqual(one.ids, ['a']);
  assert.equal(one.Z.length, 1);
  assert.equal(one.Z[0].length, 0);
  assert.equal(one.reason, 'pocas-series');
  assert.deepEqual(one.dropped, [{ id: 'a', n: 3, kept: 0, nonFinite: 0, duplicates: 0 }]);
  assert.ok(one.warnings.some((w) => /al menos dos series/.test(w)));
  assert.equal(D.alignResiduals([], { minSeries: 2 }).reason, 'pocas-series');

  // Por defecto, una sola serie se devuelve tal cual (remuestreo histórico de una variable):
  // copia limpia y ordenada, sin tocar la entrada.
  const solo = D.alignResiduals([{ id: 's', t: [3, 1, 2, NaN], z: [30, 10, 20, 5] }]);
  assert.deepEqual(Array.from(solo.t), [1, 2, 3]);
  assert.deepEqual(Array.from(solo.Z[0]), [10, 20, 30]);
  assert.equal(solo.reason, null);
  assert.deepEqual(solo.dropped, [{ id: 's', n: 4, kept: 3, nonFinite: 1, duplicates: 0 }]);
  const same = D.alignResiduals([a]);
  assert.deepEqual(same.t, a.t);
  assert.deepEqual(same.Z[0], a.z);
  assert.notEqual(same.t, a.t);
  assert.deepEqual(D.estimateCorrelation({ ...same, Z: [Float64Array.of(1, 2, 3, 4, 5, 6)], t: Float64Array.of(1, 2, 3, 4, 5, 6) }).matrix, [[1]]);
  const hollow = D.alignResiduals([{ id: 'h', t: [NaN], z: [1] }]);
  assert.equal(hollow.t.length, 0);
  assert.equal(hollow.reason, 'sin-coincidencias');

  const disjoint = D.alignResiduals([a, b]);
  assert.equal(disjoint.t.length, 0);
  assert.equal(disjoint.Z.length, 2);
  assert.equal(disjoint.reason, 'sin-coincidencias');
  assert.ok(disjoint.warnings.some((w) => /ninguna fecha/.test(w)));

  const empty = D.alignResiduals([a, { id: 'e', t: new Float64Array(0), z: new Float64Array(0) }]);
  assert.equal(empty.t.length, 0);

  // Una alineación vacía no se puede estimar: error claro, no NaN.
  throwsCode(() => D.estimateCorrelation(disjoint), 'TOO_FEW_OBS', /ninguna fecha en común/);
  throwsCode(() => D.tailDependence(one), 'TOO_FEW_OBS');
  throwsCode(() => D.fitTCopula(same), 'ARGUMENT', /al menos dos variables/);
  throwsCode(() => D.fitTCopula(disjoint), 'TOO_FEW_OBS');
});

test('alignResiduals: entradas sucias (desorden, duplicados, no finitos) y errores de forma', () => {
  const a = { id: 'a', t: [5, 1, 3, 3, 2, 4, 6], z: [50, 10, 30, 31, 20, NaN, 60] };
  const b = { id: 'b', label: 'Gas', t: Float64Array.of(1, 2, 3, 4, 5, 6, NaN), z: Float64Array.of(1, 2, 3, 4, 5, Infinity, 7) };
  const al = D.alignResiduals([a, b]);
  assert.deepEqual(Array.from(al.t), [1, 2, 3, 5]);
  assert.deepEqual(Array.from(al.Z[0]), [10, 20, 30, 50]); // de la fecha repetida se queda la primera
  assert.deepEqual(Array.from(al.Z[1]), [1, 2, 3, 5]);
  assert.deepEqual(al.dropped, [
    { id: 'a', n: 7, kept: 4, nonFinite: 1, duplicates: 1 },
    { id: 'b', n: 7, kept: 4, nonFinite: 2, duplicates: 0 },
  ]);
  assert.deepEqual(al.labels, ['a', 'Gas']);
  assert.ok(al.warnings.some((w) => /«Gas».*no finitos/.test(w)));
  assert.ok(al.warnings.some((w) => /fechas repetidas/.test(w)));
  assert.ok(al.warnings.some((w) => /Solo hay 4 fechas comunes/.test(w)));
  assertClean(al);

  throwsCode(() => D.alignResiduals([a, { id: 'a', t: [1], z: [1] }]), 'ARGUMENT', /repetido/);
  throwsCode(() => D.alignResiduals([{ id: 'x', t: [1, 2], z: [1] }, a]), 'DIMENSION');
  throwsCode(() => D.alignResiduals([{ id: 'x' }, a]), 'ARGUMENT');
  throwsCode(() => D.alignResiduals(null), 'ARGUMENT');
});

test('alignResiduals: aviso de frecuencias distintas y coste lineal', (t) => {
  // Horaria frente a diaria: solo coincide la medianoche.
  const hours = Float64Array.from({ length: 24 * 60 }, (_, i) => T0 + i * 3600000);
  const days = Float64Array.from({ length: 60 }, (_, i) => T0 + i * DAY);
  const al = D.alignResiduals([
    { id: 'h', t: hours, z: hours.map((_, i) => Math.sin(i)) },
    { id: 'd', t: days, z: days.map((_, i) => Math.cos(i)) },
  ]);
  assert.equal(al.t.length, 60);
  assert.ok(al.warnings.some((w) => /misma frecuencia/.test(w)));

  // 5 series de 400 000 puntos con huecos distintos.
  const n = 400000;
  const sets = [];
  for (let j = 0; j < 5; j++) {
    const tt = [];
    const zz = [];
    for (let i = 0; i < n; i++) {
      if (i % (7 + j) === j) continue;
      tt.push(T0 + i * 900000);
      zz.push(i + j / 10);
    }
    sets.push({ id: `s${j}`, t: Float64Array.from(tt), z: Float64Array.from(zz) });
  }
  const t0 = performance.now();
  const big = D.alignResiduals(sets);
  const ms = performance.now() - t0;
  let expected = 0;
  for (let i = 0; i < n; i++) {
    let ok = true;
    for (let j = 0; j < 5; j++) if (i % (7 + j) === j) ok = false;
    if (ok) expected++;
  }
  assert.equal(big.t.length, expected);
  for (let j = 0; j < 5; j++) {
    const i0 = (big.t[1000] - T0) / 900000;
    assert.equal(big.Z[j][1000], i0 + j / 10);
  }
  t.diagnostic(`alignResiduals 5 × 400 000: ${ms.toFixed(0)} ms`);
  assert.ok(ms < 2000, `alineación demasiado lenta: ${ms} ms`);
});

// ═══════════════════════════ normal bivariante ═══════════════════════════

test('bivariateNormalCdf: rejilla frente a scipy (incluye |ρ| → 1 y las colas)', (t) => {
  const { h, rho, values } = REF.bvn;
  let idx = 0;
  let w = 0;
  for (const r of rho) {
    for (let a = 0; a < h.length; a++) {
      for (let b = a; b < h.length; b++) {
        const exp = values[idx++];
        const got = D.bivariateNormalCdf(h[a], h[b], r);
        w = Math.max(w, worst(got, exp, BVN, `Φ₂(${h[a]}, ${h[b]}; ${r})`));
        assert.equal(D.bivariateNormalCdf(h[b], h[a], r), got, 'simetría en (h, k)');
      }
    }
  }
  assert.equal(idx, values.length);
  t.diagnostic(`normal bivariante: ${values.length} puntos, peor error absoluto ${w.toExponential(2)}`);
});

test('bivariateNormalCdf: identidades y límites', () => {
  const phi = (x) => D.bivariateNormalCdf(x, Infinity, 0.3);
  assert.ok(Math.abs(phi(0) - 0.5) < 1e-15);
  assert.equal(D.bivariateNormalCdf(-Infinity, 1, 0.5), 0);
  assert.equal(D.bivariateNormalCdf(Infinity, Infinity, 0.5), 1);
  // ρ = 0 → producto; Φ₂(0, 0; ρ) = 1/4 + asin(ρ)/(2π).
  assert.ok(Math.abs(D.bivariateNormalCdf(0.7, -1.1, 0) - phi(0.7) * phi(-1.1)) < 1e-15);
  for (const r of [-0.99, -0.6, -0.2, 0.1, 0.45, 0.8, 0.93, 0.999]) {
    assert.ok(Math.abs(D.bivariateNormalCdf(0, 0, r) - (0.25 + Math.asin(r) / (2 * Math.PI))) < 1e-15, `ρ = ${r}`);
    // Φ₂(h, k; ρ) + Φ₂(h, −k; −ρ) = Φ(h)
    const s = D.bivariateNormalCdf(0.4, -1.3, r) + D.bivariateNormalCdf(0.4, 1.3, -r);
    assert.ok(Math.abs(s - phi(0.4)) < 1e-15, `complemento, ρ = ${r}`);
  }
  // Monótona en ρ y continua en los cambios de rama (0,3 · 0,75 · 0,925).
  let prev = -1;
  for (let r = -1; r <= 1.0000001; r += 0.0125) {
    const v = D.bivariateNormalCdf(-1.2, -0.4, Math.min(1, r));
    assert.ok(v >= prev - 1e-15, `monotonía en ρ = ${r}`);
    prev = v;
  }
  throwsCode(() => D.bivariateNormalCdf(0, 0, 1.2), 'ARGUMENT');
  throwsCode(() => D.bivariateNormalCdf(NaN, 0, 0.2), 'ARGUMENT');
});

// ═══════════════════════════ estimateCorrelation ═══════════════════════════

test('estimateCorrelation: los tres estimadores, sus conversiones, intervalos y p-valores (= scipy / pandas)', (t) => {
  const w = { corr: 0, ci: 0 };
  for (const name of ALL) {
    const { ref, aligned } = dataset(name);
    const c = ref.correlation;
    const byPair = new Map(c.pairs.map((p) => [pairKey(p), p]));

    const classic = D.estimateCorrelation(aligned, { method: 'pearson', robust: false });
    const robust = D.estimateCorrelation(aligned); // por defecto: pearson, robusto
    const sp = D.estimateCorrelation(aligned, { method: 'spearman' });
    const kd = D.estimateCorrelation(aligned, { method: 'kendall' });
    for (const est of [classic, robust, sp, kd]) {
      assertClean(est);
      assert.deepEqual(est.ids, aligned.ids);
      assert.equal(est.nObs, ref.n);
      assert.equal(est.repaired, false);
      assert.equal(est.pairs.length, (ref.d * (ref.d - 1)) / 2);
      assert.ok(cholesky(est.matrix), 'la matriz devuelta admite Cholesky');
      for (let i = 0; i < ref.d; i++) {
        assert.equal(est.matrix[i][i], 1);
        for (let j = 0; j < i; j++) assert.equal(est.matrix[i][j], est.matrix[j][i]);
      }
    }
    assert.equal(robust.method, 'pearson');
    assert.equal(robust.robust, true);
    assert.equal(classic.robust, false);

    w.corr = Math.max(
      w.corr,
      worst(classic.matrix, c.pearson, CORR, `${name} pearson`),
      worst(classic.raw, c.pearson, CORR, `${name} pearson raw`),
      worst(robust.matrix, c.pearson, CORR, `${name} pearson robusto`),
      worst(sp.raw, c.spearman, CORR, `${name} spearman raw`),
      worst(sp.matrix, c.spearmanConverted, CORR, `${name} spearman → ρ`),
      worst(kd.raw, c.kendall, CORR, `${name} kendall raw`),
      worst(kd.matrix, c.kendallConverted, CORR, `${name} kendall → ρ`),
      worst(classic.minEigenvalue, c.minEig.pearson, CORR, `${name} autovalor pearson`),
      worst(sp.minEigenvalue, c.minEig.spearman, CORR, `${name} autovalor spearman`),
      worst(kd.minEigenvalue, c.minEig.kendall, CORR, `${name} autovalor kendall`),
    );

    classic.pairs.forEach((p, q) => {
      const r = byPair.get(pairKey(p));
      const tag = `${name} par ${pairKey(p)}`;
      assert.equal(p.rho, classic.matrix[p.i][p.j]);
      assert.equal(p.n, ref.n);
      assert.equal(p.idI, aligned.ids[p.i]);
      assert.equal(p.inflation, 1);
      // Pearson clásico = scipy.stats.pearsonr (estadístico, p-valor e intervalo de Fisher).
      w.ci = Math.max(w.ci, worst([p.ciLow, p.ciHigh], [r.pearson.ciLow, r.pearson.ciHigh], CI, `${tag} IC pearson`));
      worst(p.pValue, r.pearson.pValue, PVAL, `${tag} p pearson`);
      // Pearson robusto: κ por momentos de cuarto orden.
      const pr = robust.pairs[q];
      worst(pr.inflation, r.pearson.kappa, { rtol: 1e-10, atol: 0 }, `${tag} κ`);
      w.ci = Math.max(w.ci, worst([pr.ciLow, pr.ciHigh], [r.pearson.ciLowRobust, r.pearson.ciHighRobust], CI, `${tag} IC robusto`));
      worst(pr.pValue, r.pearson.pValueRobust, PVAL, `${tag} p robusto`);
      assert.ok(pr.ciLow <= p.ciLow + 1e-15 && pr.ciHigh >= p.ciHigh - 1e-15, 'el intervalo robusto nunca es más estrecho');
      // Spearman.
      const ps = sp.pairs[q];
      worst(ps.raw, r.spearman.stat, CORR, `${tag} ρ_S`);
      worst(ps.rho, r.spearman.rho, CORR, `${tag} ρ(ρ_S)`);
      worst(ps.pValue, r.spearman.pValue, PVAL, `${tag} p spearman`);
      w.ci = Math.max(w.ci, worst([ps.ciLow, ps.ciHigh], [r.spearman.ciLow, r.spearman.ciHigh], CI, `${tag} IC spearman`));
      // Kendall.
      const pk = kd.pairs[q];
      worst(pk.raw, r.kendall.stat, CORR, `${tag} τ`);
      worst(pk.rho, r.kendall.rho, CORR, `${tag} ρ(τ)`);
      worst(pk.pValue, r.kendall.pValue, PVAL, `${tag} p kendall`);
      w.ci = Math.max(w.ci, worst([pk.ciLow, pk.ciHigh], [r.kendall.ciLow, r.kendall.ciHigh], CI, `${tag} IC kendall`));
      for (const x of [p, pr, ps, pk]) assert.ok(x.ciLow < x.rho && x.rho < x.ciHigh);
    });
  }
  t.diagnostic(`correlaciones: peor error ${w.corr.toExponential(2)}; intervalos: ${w.ci.toExponential(2)}`);
});

test('estimateCorrelation: conversiones exactas ρ = 2·sin(π·ρ_S/6) y ρ = sin(π·τ/2)', () => {
  assert.equal(D.spearmanToRho(0), 0);
  assert.equal(D.kendallToRho(0), 0);
  assert.ok(Math.abs(D.spearmanToRho(1) - 1) < 1e-15 && D.spearmanToRho(1) <= 1);
  assert.equal(D.kendallToRho(1), 1);
  assert.equal(D.kendallToRho(-1), -1);
  assert.ok(Math.abs(D.kendallToRho(1 / 3) - 0.5) < 1e-15); // τ = (2/π)·asin(½) = 1/3
  assert.ok(Math.abs(D.spearmanToRho((6 / Math.PI) * Math.asin(0.25)) - 0.5) < 1e-15);
  const { aligned } = dataset('S3t4');
  const kd = D.estimateCorrelation(aligned, { method: 'kendall' });
  const sp = D.estimateCorrelation(aligned, { method: 'spearman' });
  for (const p of kd.pairs) assert.equal(p.rho, Math.sin((Math.PI * p.raw) / 2));
  for (const p of sp.pairs) assert.equal(p.rho, 2 * Math.sin((Math.PI * p.raw) / 6));
});

test('los métodos de rangos no dependen de las marginales', () => {
  const warp = [(v) => Math.exp(v), (v) => v * v * v + 5, (v) => Math.atan(v), (v) => 3 * v - 1, (v) => Math.sinh(v / 3), (v) => v / (1 + Math.abs(v))];
  for (const name of ['S3t4', 'S6g']) {
    const { aligned } = dataset(name);
    const warped = { ...aligned, Z: aligned.Z.map((c, j) => c.map(warp[j])) };
    for (const method of ['spearman', 'kendall']) {
      const a = D.estimateCorrelation(aligned, { method });
      const b = D.estimateCorrelation(warped, { method });
      assert.deepEqual(b.raw, a.raw, `${name} ${method}`);
      assert.deepEqual(b.matrix, a.matrix);
      assert.deepEqual(b.pairs, a.pairs);
    }
    assert.deepEqual(D.tailDependence(warped, 0.05), D.tailDependence(aligned, 0.05));
    const R = D.estimateCorrelation(aligned, { method: 'kendall' }).matrix;
    assert.deepEqual(D.fitTCopula(warped, R), D.fitTCopula(aligned, R));
    assert.equal(D.gaussianCopulaLogLik(warped, R), D.gaussianCopulaLogLik(aligned, R));
    // Pearson sí cambia (y por eso no es el estimador natural de una cópula).
    const pa = D.estimateCorrelation(aligned).matrix[0][1];
    const pb = D.estimateCorrelation(warped).matrix[0][1];
    assert.ok(Math.abs(pa - pb) > 1e-3);
  }
});

test('estimateCorrelation: recupera las matrices verdaderas en las muestras grandes', (t) => {
  for (const name of LARGE) {
    const { ref, aligned } = dataset(name);
    const kd = D.estimateCorrelation(aligned, { method: 'kendall' });
    let err = 0;
    let inside = 0;
    for (const p of kd.pairs) {
      const truth = ref.R[p.i][p.j];
      err = Math.max(err, Math.abs(p.rho - truth));
      if (p.ciLow <= truth && truth <= p.ciHigh) inside++;
    }
    assert.ok(err < 0.05, `${name}: Kendall se aleja ${err} de la matriz verdadera`);
    // Intervalos del 95 %: se tolera que falle hasta 1 de cada 5 (los pares de una misma muestra no son independientes).
    assert.ok(inside >= 0.8 * kd.pairs.length, `${name}: solo ${inside}/${kd.pairs.length} intervalos de Kendall contienen el valor verdadero`);
    if (ref.family === 'gaussian') {
      // Bajo cópula gaussiana la conversión de Spearman también es exacta.
      const sp = D.estimateCorrelation(aligned, { method: 'spearman' });
      let es = 0;
      for (const p of sp.pairs) es = Math.max(es, Math.abs(p.rho - ref.R[p.i][p.j]));
      assert.ok(es < 0.05, `${name}: Spearman se aleja ${es}`);
    }
    t.diagnostic(`${name}: máx |ρ̂_Kendall − ρ| = ${err.toFixed(4)}; ${inside}/${kd.pairs.length} IC contienen ρ`);
  }
});

test('estimateCorrelation: κ ≈ 1 con shocks normales y > 1 con colas pesadas', () => {
  // L3g: la columna 0 es normal y la 2 es su cubo; L3t4: columna 0 con marginal t4.
  const g = D.estimateCorrelation({ ...dataset('L6g').aligned, ids: undefined, ...pick(dataset('L6g').aligned, [0, 3]) });
  assert.ok(g.pairs[0].inflation < 1.15, `κ gaussiano = ${g.pairs[0].inflation}`);
  assert.equal(g.warnings.length, 0);
  const h = D.estimateCorrelation(pick(dataset('L6t4').aligned, [0, 3]));
  assert.ok(h.pairs[0].inflation > 1.5, `κ t4 = ${h.pairs[0].inflation}`);
  assert.ok(h.warnings.some((w) => /colas pesadas/.test(w)));
  const hc = D.estimateCorrelation(pick(dataset('L6t4').aligned, [0, 3]), { robust: false });
  assert.ok(h.pairs[0].ciHigh - h.pairs[0].ciLow > 1.2 * (hc.pairs[0].ciHigh - hc.pairs[0].ciLow));
  assert.equal(hc.warnings.length, 0);
});

function pick(aligned, idx) {
  return { ids: idx.map((j) => aligned.ids[j]), t: aligned.t, Z: idx.map((j) => aligned.Z[j]) };
}

test('estimateCorrelation: ventana, nivel de confianza y una sola variable', () => {
  const { aligned } = dataset('S6t8');
  const w = 120;
  const tail = { ids: aligned.ids, t: aligned.t.subarray(500 - w), Z: aligned.Z.map((c) => c.subarray(500 - w)) };
  for (const method of ['pearson', 'spearman', 'kendall']) {
    const a = D.estimateCorrelation(aligned, { method, window: w });
    const b = D.estimateCorrelation(tail, { method });
    assert.equal(a.nObs, w);
    assert.equal(a.window, w);
    assert.equal(b.window, null);
    assert.deepEqual(a.matrix, b.matrix);
    assert.deepEqual(a.pairs, b.pairs);
  }
  // Ventana mayor que la muestra: se usa todo.
  assert.equal(D.estimateCorrelation(aligned, { window: 10000 }).nObs, 500);
  throwsCode(() => D.estimateCorrelation(aligned, { window: 3 }), 'ARGUMENT');
  throwsCode(() => D.estimateCorrelation(aligned, { window: 12.5 }), 'ARGUMENT');
  // Más confianza → intervalos más anchos.
  const c90 = D.estimateCorrelation(aligned, { level: 0.9 }).pairs[0];
  const c99 = D.estimateCorrelation(aligned, { level: 0.99 }).pairs[0];
  assert.ok(c99.ciLow < c90.ciLow && c90.ciHigh < c99.ciHigh);
  throwsCode(() => D.estimateCorrelation(aligned, { level: 1 }), 'ARGUMENT');
  throwsCode(() => D.estimateCorrelation(aligned, { method: 'otra' }), 'ARGUMENT');
  // Una sola variable: matriz 1×1, sin pares.
  const one = D.estimateCorrelation(pick(aligned, [2]));
  assert.deepEqual(one.matrix, [[1]]);
  assert.deepEqual(one.pairs, []);
});

test('estimateCorrelation: repara las matrices que no son definidas positivas', () => {
  // (a) Kendall convertido: se buscan (de forma determinista) pocas observaciones de 5
  //     variables cuya matriz sin(π·τ/2) tenga un autovalor negativo.
  const rng = lehmer(2024);
  let found = null;
  for (let tries = 0; tries < 200 && !found; tries++) {
    const cols = Array.from({ length: 5 }, () => Float64Array.from({ length: 7 }, () => rng.normal()));
    const est = D.estimateCorrelation(asAligned(cols), { method: 'kendall' });
    if (est.minEigenvalueRaw < -1e-3) found = est;
  }
  assert.ok(found, 'no se ha encontrado un caso no definido positivo');
  assert.equal(found.repaired, true);
  assert.ok(found.minEigenvalueRaw < 0);
  assert.ok(found.minEigenvalue > 0);
  assert.ok(cholesky(found.matrix), 'tras la reparación hay Cholesky');
  assert.ok(found.repair.maxAbsDiff > 0 && found.repair.maxAbsDiff < 0.5);
  for (let i = 0; i < 5; i++) {
    assert.equal(found.matrix[i][i], 1);
    for (let j = 0; j < 5; j++) assert.ok(Math.abs(found.matrix[i][j]) <= 1);
  }
  // pairs[].rho conserva la estimación original; la matriz, la reparada.
  assert.ok(found.pairs.some((p) => Math.abs(p.rho - found.matrix[p.i][p.j]) > 1e-6));
  assert.ok(found.warnings.some((w) => /no era definida positiva/.test(w)));
  assert.ok(found.warnings.some((w) => /Solo hay 7 observaciones/.test(w)));
  assertClean(found);

  // (b) Pearson con más variables que observaciones: semidefinida singular → reparada.
  const cols = Array.from({ length: 6 }, () => Float64Array.from({ length: 5 }, () => rng.normal()));
  const sing = D.estimateCorrelation(asAligned(cols));
  assert.equal(sing.repaired, true);
  assert.ok(cholesky(sing.matrix));
  assert.ok(sing.warnings.some((w) => /tantas variables/.test(w)));

  // (c) Dos columnas idénticas: correlación 1 exacta, matriz singular → reparada, sin NaN.
  const x = Float64Array.from({ length: 50 }, () => rng.normal());
  const dup = D.estimateCorrelation(asAligned([x, x, Float64Array.from(x, (v, i) => v + Math.cos(i))]), { method: 'kendall' });
  assert.equal(dup.pairs[0].raw, 1);
  assert.equal(dup.pairs[0].pValue < 1e-10, true);
  assert.equal(dup.repaired, true);
  assert.ok(cholesky(dup.matrix));
  assertClean(dup);
});

test('entradas imposibles: errores claros en castellano, nunca NaN', () => {
  const rng = lehmer(77);
  const x = Float64Array.from({ length: 30 }, () => rng.normal());
  const y = Float64Array.from({ length: 30 }, () => rng.normal());
  const flat = new Float64Array(30).fill(0.25);
  const withConst = { ...asAligned([x, flat, y]), labels: ['Luz', 'Gas', 'CO2'] };
  for (const method of ['pearson', 'spearman', 'kendall']) {
    throwsCode(() => D.estimateCorrelation(withConst, { method }), 'CONSTANT', /«Gas» es constante/);
  }
  throwsCode(() => D.tailDependence(withConst, 0.1), 'CONSTANT', /«Gas»/);
  throwsCode(() => D.fitTCopula(withConst, [[1, 0, 0], [0, 1, 0], [0, 0, 1]]), 'CONSTANT');
  throwsCode(() => D.correlationStability(withConst, 0, 1), 'CONSTANT');
  // Constante solo dentro de la ventana.
  const lateFlat = asAligned([x, Float64Array.from(y, (v, i) => (i < 20 ? v : 1))]);
  assert.ok(D.estimateCorrelation(lateFlat).pairs.length === 1);
  throwsCode(() => D.estimateCorrelation(lateFlat, { window: 8 }), 'CONSTANT', /tramo utilizado/);

  const short = asAligned([x.subarray(0, 4), y.subarray(0, 4)]);
  throwsCode(() => D.estimateCorrelation(short), 'TOO_FEW_OBS', /al menos 5 observaciones/);
  throwsCode(() => D.fitTCopula(short, [[1, 0], [0, 1]]), 'TOO_FEW_OBS');
  throwsCode(() => D.correlationStability(asAligned([x.subarray(0, 9), y.subarray(0, 9)]), 0, 1), 'TOO_FEW_OBS', /al menos 10/);
  throwsCode(() => D.tailDependence(asAligned([x.subarray(0, 15), y.subarray(0, 15)]), 0.05), 'TOO_FEW_OBS', /hacen falta al menos 19/);

  const bad = asAligned([x, Float64Array.from(y, (v, i) => (i === 3 ? NaN : v))]);
  throwsCode(() => D.estimateCorrelation(bad), 'NOT_FINITE', /no finitos/);
  throwsCode(() => D.estimateCorrelation({ ids: ['a', 'b'], Z: [x] }), 'ARGUMENT');
  throwsCode(() => D.estimateCorrelation({ ids: ['a', 'b'], t: x, Z: [x, y.subarray(0, 10)] }), 'DIMENSION');
  throwsCode(() => D.estimateCorrelation(null), 'ARGUMENT');

  // Muestras cortas (n < 20): resultado con aviso.
  const small = asAligned([x.subarray(0, 12), y.subarray(0, 12)]);
  for (const method of ['pearson', 'spearman', 'kendall']) {
    const est = D.estimateCorrelation(small, { method });
    assertClean(est);
    assert.ok(est.warnings.some((w) => /Solo hay 12 observaciones/.test(w)), method);
  }
  const fit = D.fitTCopula(small);
  assertClean(fit);
  assert.ok(fit.warnings.some((w) => /Solo hay 12 observaciones/.test(w)));
  const stab = D.correlationStability(small, 0, 1);
  assertClean(stab);
  assert.ok(stab.warnings.some((w) => /solo 6 observaciones/.test(w)));
});

// ═══════════════════════════ tailDependence ═══════════════════════════

test('tailDependence: coeficientes empíricos y valor gaussiano (= recuento directo con numpy + scipy)', (t) => {
  let w = 0;
  let n = 0;
  for (const name of ALL) {
    const { ref, aligned } = dataset(name);
    for (const [qs, pairs] of Object.entries(ref.tail)) {
      const q = Number(qs);
      const got = D.tailDependence(aligned, q);
      assertClean(got);
      assert.equal(got.length, pairs.length);
      got.forEach((g, k) => {
        const e = pairs[k];
        const tag = `${name} q=${q} par ${pairKey(e)}`;
        assert.deepEqual([g.i, g.j, g.nTail, g.n, g.q], [e.i, e.j, e.nTail, ref.n, q], tag);
        assert.equal(g.qEffective, e.nTail / ref.n);
        w = Math.max(
          w,
          worst(
            [g.lower, g.upper, g.lowerUpper, g.upperLower, g.rho, g.gaussianExpected, g.gaussianExpectedOpposite],
            [e.lower, e.upper, e.lowerUpper, e.upperLower, e.rho, e.gaussianExpected, e.gaussianExpectedOpposite],
            TAIL, tag,
          ),
        );
        assert.equal(g.reliable, e.nTail >= 10);
        // z = (observado − esperado)/√(esperado·(1 − esperado)/k)
        const z = (g.lower - g.gaussianExpected) / Math.sqrt((g.gaussianExpected * (1 - g.gaussianExpected)) / g.nTail);
        assert.ok(Math.abs(g.zLower - z) < 1e-9);
        n++;
      });
    }
    // Con la matriz de correlación que elija quien llama.
    const wm = ref.tailWithMatrix;
    const got = D.tailDependence(aligned, wm.q, { matrix: wm.matrix });
    got.forEach((g, k) => {
      w = Math.max(w, worst([g.lower, g.upper, g.rho, g.gaussianExpected], [wm.pairs[k].lower, wm.pairs[k].upper, wm.pairs[k].rho, wm.pairs[k].gaussianExpected], TAIL, `${name} con matriz`));
    });
  }
  t.diagnostic(`colas: ${n} pares, peor error ${w.toExponential(2)}`);
});

test('tailDependence: separa la cópula gaussiana de la t', (t) => {
  const zs = (name) => D.tailDependence(dataset(name).aligned, 0.05).flatMap((e) => (e.rho >= 0 ? [e.zLower, e.zUpper] : [e.zLowerUpper, e.zUpperLower]));
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const g = zs('L6g');
  const h = zs('L6t4');
  t.diagnostic(`z medio: gaussiana ${mean(g).toFixed(2)} (máx ${Math.max(...g).toFixed(2)}); t4 ${mean(h).toFixed(2)}`);
  assert.ok(Math.abs(mean(g)) < 0.7, `z medio gaussiano = ${mean(g)}`);
  assert.ok(Math.max(...g.map(Math.abs)) < 3.5);
  assert.ok(mean(h) > 3, `z medio t4 = ${mean(h)}`);
  assert.ok(h.filter((v) => v > 2).length >= 0.8 * h.length);
});

test('tailDependence: empates, argumentos y definición con rangos', () => {
  // Datos discretos (muchos empates): coeficientes en [0, 1], simétricos, sin NaN.
  const rng = lehmer(5);
  const a = Float64Array.from({ length: 400 }, () => Math.round(3 * rng.normal()));
  const b = Float64Array.from(a, (v) => Math.round(0.7 * v + 2 * rng.normal()));
  const al = asAligned([a, b]);
  const [e] = D.tailDependence(al, 0.1);
  assertClean(e);
  for (const v of [e.lower, e.upper, e.lowerUpper, e.upperLower, e.gaussianExpected]) assert.ok(v >= 0 && v <= 1);
  const [s] = D.tailDependence(asAligned([b, a]), 0.1);
  assert.equal(s.lower, e.lower);
  assert.equal(s.upper, e.upper);
  assert.equal(s.lowerUpper, e.upperLower);

  // Comonotonía y contramonotonía.
  const x = Float64Array.from({ length: 200 }, () => rng.normal());
  const [co] = D.tailDependence(asAligned([x, x.map((v) => Math.exp(v))]), 0.05);
  assert.deepEqual([co.lower, co.upper, co.lowerUpper, co.upperLower], [1, 1, 0, 0]);
  assert.ok(Math.abs(co.gaussianExpected - 1) < 1e-12);
  assert.equal(co.zLower, null); // esperado = 1: el z no está definido (y no es NaN)
  const [anti] = D.tailDependence(asAligned([x, x.map((v) => -v)]), 0.05);
  assert.deepEqual([anti.lower, anti.upper, anti.lowerUpper, anti.upperLower], [0, 0, 1, 1]);
  assert.ok(Math.abs(anti.gaussianExpectedOpposite - 1) < 1e-12);

  // q·(n+1) entero: k = 10 exacto pese al redondeo binario de 0,05·200.
  const [edge] = D.tailDependence(asAligned([x.subarray(0, 199), x.subarray(0, 199).map((v) => v * v * v)]), 0.05);
  assert.equal(edge.nTail, 10);
  assert.equal(edge.qEffective, 10 / 199);

  throwsCode(() => D.tailDependence(al, 0), 'ARGUMENT');
  throwsCode(() => D.tailDependence(al, 0.5), 'ARGUMENT');
  throwsCode(() => D.tailDependence(al, 0.05, { matrix: [[1]] }), 'DIMENSION');
  // Ventana: solo las últimas filas.
  const w = D.tailDependence(al, 0.1, { window: 100 });
  assert.equal(w[0].n, 100);
});

// ═══════════════════════════ cópulas ═══════════════════════════

test('log-verosimilitud de las cópulas t y gaussiana en (R, ν) fijos (= densidades de scipy)', (t) => {
  let w = 0;
  for (const name of ALL) {
    const { ref, aligned } = dataset(name);
    const c = ref.copula;
    for (const { nu, logLik } of c.logLikAt) {
      const got = D.tCopulaLogLik(aligned, c.matrix, nu);
      worst(got, logLik, LOGLIK, `${name} ℓ_t(ν = ${nu})`);
      w = Math.max(w, Math.abs(got / logLik - 1));
    }
    const g = D.gaussianCopulaLogLik(aligned, c.matrix);
    worst(g, c.logLikGaussian, LOGLIK, `${name} ℓ_gauss`);
    w = Math.max(w, Math.abs(g / c.logLikGaussian - 1));
  }
  t.diagnostic(`log-verosimilitud: peor error relativo ${w.toExponential(2)}`);
});

test('fitTCopula: ν, verosimilitud, intervalo de perfil y decisión (= scipy.optimize)', (t) => {
  for (const name of ALL) {
    const { ref, aligned } = dataset(name);
    const c = ref.copula;
    const fit = D.fitTCopula(aligned, c.matrix);
    assertClean(fit);
    worst(fit.nu, c.nu, NU, `${name} ν`);
    worst(fit.logLik, c.logLik, { rtol: 1e-9, atol: 0 }, `${name} ℓ(ν̂)`);
    worst(fit.logLikGaussian, c.logLikGaussian, LOGLIK, `${name} ℓ_gauss`);
    worst(fit.nuLow, c.nuLow, NU_CI, `${name} ν inferior`);
    worst(fit.nuHigh, c.nuHigh, NU_CI, `${name} ν superior`);
    assert.ok(fit.nuLow <= fit.nu && fit.nu <= fit.nuHigh);
    // El valor devuelto es la verosimilitud exacta en ν̂.
    assert.ok(Math.abs(fit.logLik - D.tCopulaLogLik(aligned, c.matrix, fit.nu)) <= 1e-12 * Math.abs(fit.logLik));
    // AIC: d(d−1)/2 correlaciones, +1 por ν.
    const k = (ref.d * (ref.d - 1)) / 2;
    assert.ok(Math.abs(fit.aicT - (-2 * fit.logLik + 2 * (k + 1))) < 1e-9);
    assert.ok(Math.abs(fit.aicGaussian - (-2 * fit.logLikGaussian + 2 * k)) < 1e-9);
    assert.equal(fit.prefersT, fit.aicGaussian - fit.aicT > 2 && fit.nu < 30);
    assert.deepEqual([fit.nObs, fit.dim], [ref.n, ref.d]);
    // El perfil está ordenado y ningún punto supera al óptimo.
    for (let g = 1; g < fit.profile.length; g++) assert.ok(fit.profile[g].nu > fit.profile[g - 1].nu);
    for (const p of fit.profile) assert.ok(p.logLik <= fit.logLik + 1e-7 * Math.abs(fit.logLik));
    assert.deepEqual([fit.profile[0].nu, fit.profile.at(-1).nu], [2.1, 100]);

    if (ref.family === 'gaussian') {
      assert.equal(fit.prefersT, false, `${name}: datos gaussianos`);
      assert.ok(fit.nu > 30, `${name}: ν = ${fit.nu}`);
      assert.equal(fit.nuHigh, 100);
      assert.ok(fit.pValue > 0.05);
    } else {
      assert.equal(fit.prefersT, true, `${name}: datos de cópula t`);
      assert.equal(fit.atBound, null);
      assert.ok(fit.pValue < 1e-4);
    }
    t.diagnostic(`${name}: ν̂ = ${fit.nu.toFixed(3)} [${fit.nuLow.toFixed(2)}, ${fit.nuHigh.toFixed(2)}] (scipy ${c.nu.toFixed(3)}; verdadero ${ref.nuTrue ?? '∞'}) · ΔAIC = ${(fit.aicGaussian - fit.aicT).toFixed(1)}`);
  }
});

test('fitTCopula: ν cerca del verdadero en las muestras grandes', () => {
  for (const name of ['L3t4', 'L3t8', 'L6t4', 'L6t8']) {
    const { ref, aligned } = dataset(name);
    const fit = D.fitTCopula(aligned, ref.copula.matrix);
    assert.ok(Math.abs(fit.nu / ref.nuTrue - 1) < 0.15, `${name}: ν̂ = ${fit.nu}, verdadero ${ref.nuTrue}`);
    // …y también con la matriz verdadera.
    const fitTrue = D.fitTCopula(aligned, ref.R);
    assert.ok(Math.abs(fitTrue.nu / ref.nuTrue - 1) < 0.15, `${name} (R verdadera): ν̂ = ${fitTrue.nu}`);
  }
  for (const name of ['L3g', 'L6g']) {
    const { aligned } = dataset(name);
    const fit = D.fitTCopula(aligned);
    assert.equal(fit.prefersT, false);
    assert.equal(fit.atBound, 'upper');
    assert.equal(fit.nu, 100);
    assert.ok(fit.warnings.some((w) => /cópula gaussiana/.test(w)));
  }
});

test('fitTCopula: matriz por defecto (Kendall), ventana y validaciones', () => {
  const { ref, aligned } = dataset('S3t4');
  const def = D.fitTCopula(aligned);
  const kd = D.estimateCorrelation(aligned, { method: 'kendall' }).matrix;
  assert.deepEqual(def, D.fitTCopula(aligned, kd));
  worst(def.nu, ref.copula.nu, NU, 'ν con la matriz por defecto');

  const w = D.fitTCopula(aligned, null, { window: 200 });
  const sub = { ids: aligned.ids, t: aligned.t.subarray(300), Z: aligned.Z.map((c) => c.subarray(300)) };
  assert.deepEqual(w, D.fitTCopula(sub));
  assert.equal(w.nObs, 200);

  throwsCode(() => D.fitTCopula(aligned, [[1, 0.9, 0.9], [0.9, 1, -0.9], [0.9, -0.9, 1]]), 'NOT_PD', /definida positiva/);
  throwsCode(() => D.fitTCopula(aligned, [[1, 0.2], [0.2, 1]]), 'DIMENSION');
  throwsCode(() => D.fitTCopula(aligned, [[1, 0.2, 0], [0.3, 1, 0], [0, 0, 1]]), 'NOT_PD', /simétrica/);
  throwsCode(() => D.fitTCopula(aligned, [[2, 0, 0], [0, 1, 0], [0, 0, 1]]), 'NOT_PD', /diagonal/);
  throwsCode(() => D.fitTCopula(pick(aligned, [0])), 'ARGUMENT', /al menos dos variables/);
  throwsCode(() => D.tCopulaLogLik(aligned, kd, -1), 'ARGUMENT');

  // Con empates (rangos medios) sigue funcionando y no devuelve NaN.
  const rng = lehmer(31);
  const a = Float64Array.from({ length: 300 }, () => Math.round(4 * rng.normal()) / 2);
  const b = Float64Array.from(a, (v) => Math.round(2 * (0.6 * v + rng.normal())) / 2);
  const tied = D.fitTCopula(asAligned([a, b]));
  assertClean(tied);
  assert.ok(tied.nu >= 2.1 && tied.nu <= 100);
});

test('fitTCopula: el camino rápido (tabla de Hermite) coincide con el exacto', () => {
  // n = 5 000 usa la tabla durante la búsqueda; las referencias de scipy ya lo validan.
  // Aquí se comprueba además la continuidad entre los dos caminos alrededor del umbral.
  const { aligned } = dataset('L3t8');
  const cut = (n) => ({ ids: aligned.ids, t: aligned.t.subarray(0, n), Z: aligned.Z.map((c) => c.subarray(0, n)) });
  const nus = [1000, 1024, 1030, 1100].map((n) => D.fitTCopula(cut(n)).nu);
  for (let k = 1; k < nus.length; k++) assert.ok(Math.abs(nus[k] / nus[0] - 1) < 0.2, `ν salta entre tamaños vecinos: ${nus}`);
});

// ═══════════════════ correlación móvil y estabilidad ═══════════════════

test('rollingCorrelation: = pandas rolling().corr()', (t) => {
  const { ref, aligned } = dataset('S3t4');
  const r = ref.rolling;
  const got = D.rollingCorrelation(aligned, r.i, r.j, r.window);
  assert.ok(got.t instanceof Float64Array && got.rho instanceof Float64Array);
  assert.equal(got.rho.length, ref.n - r.window + 1);
  assert.equal(got.t.length, got.rho.length);
  assert.equal(got.t[0], aligned.t[r.window - 1]);
  assert.equal(got.t.at(-1), aligned.t.at(-1));
  assert.equal(got.nInvalid, 0);
  assert.equal(got.window, r.window);
  const w = worst(Array.from(got.rho), r.rho, ROLL, 'correlación móvil');
  t.diagnostic(`correlación móvil: peor error ${w.toExponential(2)}`);
  // La última ventana es la correlación de las últimas filas.
  const last = D.estimateCorrelation(aligned, { window: r.window, robust: false }).matrix[r.i][r.j];
  assert.ok(Math.abs(got.rho.at(-1) - last) < 1e-12);
  // Por id y simétrica.
  worst(Array.from(D.rollingCorrelation(aligned, 'v2', 'v1', r.window).rho), Array.from(got.rho), { rtol: 0, atol: 1e-13 }, 'simetría');
  assert.deepEqual(D.rollingCorrelation(aligned, 'v1', 'v2', r.window), got);
  // Ventana = n → un solo punto.
  assert.equal(D.rollingCorrelation(aligned, 0, 2, ref.n).rho.length, 1);

  throwsCode(() => D.rollingCorrelation(aligned, 0, 1, ref.n + 1), 'TOO_FEW_OBS', /mayor que el número/);
  throwsCode(() => D.rollingCorrelation(aligned, 0, 1, 2), 'ARGUMENT');
  throwsCode(() => D.rollingCorrelation(aligned, 0, 9, 50), 'ARGUMENT');
  throwsCode(() => D.rollingCorrelation(aligned, 'nada', 1, 50), 'ARGUMENT', /«nada»/);

  // Ventanas sin varianza: NaN contado, no silencioso.
  const rng = lehmer(9);
  const x = Float64Array.from({ length: 60 }, () => rng.normal());
  const y = Float64Array.from(x, (v, i) => (i >= 20 && i < 40 ? 2 : v + rng.normal()));
  const flat = D.rollingCorrelation(asAligned([x, y]), 0, 1, 10);
  assert.equal(flat.nInvalid, 11);
  assert.equal(Array.from(flat.rho).filter(Number.isNaN).length, 11);
});

test('correlationStability: contraste de Fisher entre mitades', (t) => {
  for (const name of ALL) {
    const { ref, aligned } = dataset(name);
    for (const [key, robust] of [['classic', false], ['robust', true]]) {
      const e = ref.stability[key];
      const got = D.correlationStability(aligned, 0, 1, { robust });
      assertClean(got);
      worst([got.firstHalf, got.secondHalf], [e.firstHalf, e.secondHalf], CORR, `${name} mitades`);
      worst(got.zDiff, e.zDiff, { rtol: 1e-9, atol: 1e-10 }, `${name} z (${key})`);
      worst(got.pValue, e.pValue, { rtol: 1e-8, atol: 1e-14 }, `${name} p (${key})`);
      assert.deepEqual([got.nFirst, got.nSecond], [e.nFirst, e.nSecond]);
      assert.equal(got.unstable, got.pValue < 0.05);
    }
  }
  // Cambio de régimen: ρ = 0,8 en la primera mitad, 0 en la segunda.
  const rng = lehmer(11);
  const n = 600;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = rng.normal();
    const b = rng.normal();
    x[i] = a;
    y[i] = i < n / 2 ? 0.8 * a + 0.6 * b : b;
  }
  const al = asAligned([x, y], ['luz', 'gas']);
  for (const method of ['pearson', 'spearman', 'kendall']) {
    const s = D.correlationStability(al, 'luz', 'gas', { method });
    assert.equal(s.unstable, true, method);
    assert.ok(s.pValue < 1e-10 && s.zDiff > 6, `${method}: z = ${s.zDiff}`);
    assert.ok(Math.abs(s.firstHalf - 0.8) < 0.08 && Math.abs(s.secondHalf) < 0.15);
    assert.equal(s.method, method);
    // Antisimetría al invertir el orden temporal.
    const rev = D.correlationStability(asAligned([x.slice().reverse(), y.slice().reverse()]), 0, 1, { method });
    assert.ok(Math.abs(rev.zDiff + s.zDiff) < 1e-9);
  }
  // Correlación constante en una muestra gaussiana larga: no se rechaza.
  const stable = D.correlationStability(dataset('L3g').aligned, 0, 1);
  t.diagnostic(`estabilidad L3g: z = ${stable.zDiff.toFixed(2)}, p = ${stable.pValue.toFixed(3)}`);
  assert.equal(stable.unstable, false);
  // Mitades idénticas (correlación ±1 en ambas): z = 0, sin NaN.
  const same = D.correlationStability(asAligned([x, x.map((v) => 2 * v + 1)]), 0, 1);
  assert.deepEqual([same.firstHalf, same.secondHalf, same.zDiff, same.pValue], [1, 1, 0, 1]);
  throwsCode(() => D.correlationStability(al, 0, 1, { method: 'x' }), 'ARGUMENT');
});

test('correlationStability: con colas pesadas la versión robusta no da falsas alarmas', (t) => {
  // 40 tramos de 500 observaciones de una cópula t4 con correlación constante: el contraste
  // clásico (que supone normalidad) rechaza muchas más veces que el 5 % nominal.
  const { aligned } = dataset('T7t5');
  let classic = 0;
  let robust = 0;
  let blocks = 0;
  for (let b = 0; b + 500 <= 20000; b += 500) {
    const part = { ids: aligned.ids, t: aligned.t.subarray(b, b + 500), Z: aligned.Z.map((c) => c.subarray(b, b + 500)) };
    // Columnas 0 y 3: marginal t5 sin transformar.
    if (D.correlationStability(part, 0, 3, { robust: false }).unstable) classic++;
    if (D.correlationStability(part, 0, 3).unstable) robust++;
    blocks++;
  }
  t.diagnostic(`falsas alarmas en ${blocks} tramos estables: clásico ${classic}, robusto ${robust}`);
  assert.ok(robust <= classic);
  assert.ok(robust <= 6, `demasiadas falsas alarmas con la versión robusta: ${robust}/${blocks}`);
});

// ═══════════════════════════ resumen ═══════════════════════════

test('summarizeDependence: resumen pequeño, serializable y con sugerencia de modo', () => {
  const run = (name, method = 'kendall') => {
    const { aligned } = dataset(name);
    const estimate = D.estimateCorrelation(aligned, { method });
    const tail = D.tailDependence(aligned, 0.05, { matrix: estimate.matrix });
    const tCopula = D.fitTCopula(aligned, estimate.matrix);
    return { estimate, tail, tCopula, summary: D.summarizeDependence({ estimate, tail, tCopula, at: 1766400000000 }) };
  };
  const g = run('L6g');
  const s = g.summary;
  assertClean({ ...s, tCopula: { ...s.tCopula } });
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s, 'sobrevive a JSON sin cambios');
  assert.ok(JSON.stringify(s).length < 12000, `resumen demasiado grande: ${JSON.stringify(s).length} bytes`);
  assert.deepEqual(s.ids, g.estimate.ids);
  assert.deepEqual(s.matrix, g.estimate.matrix);
  assert.notEqual(s.matrix, g.estimate.matrix);
  assert.equal(s.method, 'kendall');
  assert.equal(s.nObs, 5000);
  assert.equal(s.at, 1766400000000);
  assert.equal(s.pairs.length, 15);
  assert.equal(s.tail.length, 15);
  assert.equal(s.suggestedMode, 'gaussian');
  assert.equal(s.tCopula.prefersT, false);
  assert.equal(s.tailExcess.count <= 1, true);
  assert.ok(s.reasons.length >= 2 && s.reasons.every((r) => typeof r === 'string' && r.length > 20));
  // Forma compatible con Dependence.estimated de ARCHITECTURE.md.
  for (const k of ['matrix', 'nObs', 'method', 'at', 'tail', 'tCopula']) assert.ok(k in s);
  for (const k of ['nu', 'logLik', 'logLikGaussian']) assert.equal(typeof s.tCopula[k], 'number');

  const h = run('L6t4').summary;
  assert.equal(h.suggestedMode, 't');
  assert.equal(h.tCopula.prefersT, true);
  assert.ok(h.tailExcess.count >= 10);
  assert.ok(h.reasons.some((r) => /cópula t/.test(r)));
  // Los pares con correlación negativa se miden en las esquinas cruzadas.
  const neg = h.tail.filter((e) => e.corner === 'opposite');
  assert.equal(neg.length, h.pairs.filter((p) => p.rho < 0).length);
  assert.ok(neg.length >= 3);
  for (const e of neg) assert.ok(e.gaussianExpected > 0.05 * 0.99, 'la referencia gaussiana es la de la esquina cruzada');

  // Variables independientes → modo independiente.
  const rng = lehmer(404);
  const cols = Array.from({ length: 4 }, () => Float64Array.from({ length: 800 }, () => rng.normal()));
  const al = asAligned(cols);
  const est = D.estimateCorrelation(al);
  const ind = D.summarizeDependence({ estimate: est, tail: D.tailDependence(al), tCopula: D.fitTCopula(al, est.matrix) });
  assert.equal(ind.suggestedMode, 'independent');
  assert.equal(ind.at, null);
  assert.ok(/independiente/.test(ind.reasons[0]));

  // Solo con la estimación (sin colas ni cópula t) y con una sola variable.
  const only = D.summarizeDependence({ estimate: g.estimate });
  assert.equal(only.tail, null);
  assert.equal(only.tCopula, null);
  assert.equal(only.suggestedMode, 'gaussian');
  const one = D.summarizeDependence({ estimate: D.estimateCorrelation(pick(al, [0])) });
  assert.equal(one.suggestedMode, 'independent');
  throwsCode(() => D.summarizeDependence({}), 'ARGUMENT');

  // Los avisos de las piezas llegan al resumen.
  const small = asAligned(cols.map((c) => c.subarray(0, 25)));
  const e2 = D.estimateCorrelation(small.Z.length ? { ...small, Z: small.Z.map((c) => c.subarray(0, 15)), t: small.t.subarray(0, 15) } : small);
  const sm = D.summarizeDependence({ estimate: e2 });
  assert.ok(sm.warnings.some((w) => /Solo hay 15 observaciones/.test(w)));
});

test('summarizeDependence + analyzeDependence: estabilidad, ventana y piezas que no se pueden calcular', () => {
  // Correlación 0,9 solo en la primera mitad entre las dos primeras variables.
  const rng = lehmer(808);
  const n = 600;
  const cols = [0, 1, 2].map(() => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    const a = rng.normal();
    cols[0][i] = a;
    cols[1][i] = i < n / 2 ? 0.9 * a + 0.436 * rng.normal() : rng.normal();
    cols[2][i] = rng.normal();
  }
  const al = { ...asAligned(cols, ['luz', 'gas', 'co2']), labels: ['Luz', 'Gas', 'CO2'] };
  for (const method of ['pearson', 'spearman', 'kendall']) {
    const r = D.analyzeDependence(al, { method, at: 123 });
    assertClean(r.summary);
    assert.deepEqual(JSON.parse(JSON.stringify(r.summary)), r.summary);
    assert.deepEqual(r.estimate, D.estimateCorrelation(al, { method }));
    assert.deepEqual(r.tail, D.tailDependence(al, 0.05, { matrix: r.estimate.matrix }));
    assert.deepEqual(r.tCopula, D.fitTCopula(al, r.estimate.matrix));
    assert.equal(r.stability.length, 3);
    assert.deepEqual(r.stability[0], { i: 0, j: 1, idI: 'luz', idJ: 'gas', ...D.correlationStability(al, 0, 1, { method }) });
    assert.equal(r.summary.at, 123);
    assert.equal(r.summary.stability[0].unstable, true);
    assert.ok(r.summary.stability[0].pValue < 1e-20);
    // Los otros dos pares son independientes: su p-valor no baja del umbral de Bonferroni.
    for (const e of r.summary.stability.slice(1)) assert.ok(e.pValue > 0.05 / 3, `${method}: p = ${e.pValue}`);
    assert.ok(r.summary.warnings.some((w) => /«Luz» y «Gas» no es estable/.test(w)), method);
    assert.equal(r.summary.warnings.filter((w) => /no es estable/.test(w)).length, 1);
  }
  // Ventana: todas las piezas usan el mismo tramo (aquí, el final, donde ya no hay correlación).
  const w = D.analyzeDependence(al, { window: 250 });
  assert.deepEqual([w.estimate.nObs, w.tail[0].n, w.tCopula.nObs, w.stability[0].nFirst + w.stability[0].nSecond], [250, 250, 250, 250]);
  assert.equal(w.summary.suggestedMode, 'independent');
  assert.equal(w.summary.warnings.some((x) => /no es estable/.test(x)), false);

  // Muestra muy corta: la matriz sale (con aviso), las colas no; nada lanza ni da NaN.
  const tiny = { ids: al.ids, labels: al.labels, t: al.t.subarray(0, 12), Z: al.Z.map((c) => c.subarray(0, 12)) };
  const r = D.analyzeDependence(tiny);
  assert.equal(r.tail, null);
  assert.ok(r.tCopula && r.stability.length === 3);
  assert.ok(r.summary.warnings.some((x) => /^Con 12 observaciones no cae ninguna en la cola/.test(x)));
  assert.ok(r.summary.warnings.some((x) => /Solo hay 12 observaciones/.test(x)));
  assert.equal(r.summary.warnings.some((x) => /colas pesadas/.test(x)), false);
  assert.ok(r.estimate.pairs.every((p) => p.inflation === 1), 'con n < 30 no se corrige por curtosis');
  assertClean(r.summary);
  const nine = D.analyzeDependence({ ids: al.ids, t: al.t.subarray(0, 9), Z: al.Z.map((c) => c.subarray(0, 9)) });
  assert.equal(nine.stability.length, 0);
  assert.ok(nine.summary.warnings.some((x) => /al menos 10 observaciones/.test(x)));
  assert.equal(nine.summary.stability, null);
  // Una sola variable: solo la matriz 1×1.
  const one = D.analyzeDependence(pick(al, [1]));
  assert.deepEqual([one.tail, one.tCopula, one.stability, one.summary.suggestedMode], [null, null, [], 'independent']);
  // Si la matriz no se puede estimar, lanza.
  throwsCode(() => D.analyzeDependence(D.alignResiduals([])), 'TOO_FEW_OBS');
});

// ═══════════════════════════ caso real ═══════════════════════════

function parseFuturos() {
  const text = readFileSync(new URL('../../app/data/futuros_sinteticos.csv', import.meta.url), 'utf8');
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines[0].split(';');
  const t = [];
  const cols = header.slice(1).map(() => []);
  for (const line of lines.slice(1)) {
    const f = line.split(';');
    const [dd, mm, yy] = f[0].split('/').map(Number);
    t.push(Date.UTC(yy, mm - 1, dd));
    for (let j = 1; j < f.length; j++) cols[j - 1].push(Number(f[j].replace(',', '.')));
  }
  // Rendimientos logarítmicos tipificados con su desviación típica muestral.
  const sets = cols.map((p, j) => {
    const r = [];
    for (let i = 1; i < p.length; i++) r.push(Math.log(p[i]) - Math.log(p[i - 1]));
    const m = r.reduce((s, v) => s + v, 0) / r.length;
    const sd = Math.sqrt(r.reduce((s, v) => s + (v - m) * (v - m), 0) / (r.length - 1));
    return { id: ['electricidad', 'gas', 'co2'][j], label: header[j + 1], t: Float64Array.from(t.slice(1)), z: Float64Array.from(r, (v) => (v - m) / sd) };
  });
  return sets;
}

test('caso real: futuros sintéticos (electricidad, gas, CO2) con correlaciones 0,62 / 0,45 / 0,30', (t) => {
  const F = REF.futuros;
  const sets = parseFuturos();
  const al = D.alignResiduals(sets);
  const stale = 'app/data/futuros_sinteticos.csv ha cambiado desde que se generó la referencia: ejecuta tests/reference/gen_dependence.py';
  assert.equal(al.t.length, F.nReturns, stale);
  assert.ok(Math.abs(al.Z[0][0] - F.zHead[0][0]) < 1e-9, stale);
  assert.deepEqual(al.ids, ['electricidad', 'gas', 'co2']);
  assert.deepEqual(al.labels, F.columns);
  assert.equal(al.warnings.length, 0);
  worst(al.Z.map((c) => Array.from(c.subarray(0, 3))), [0, 1, 2].map((j) => F.zHead.map((row) => row[j])), { rtol: 1e-9, atol: 1e-12 }, 'residuos');

  const c = F.correlation;
  const refMatrix = { pearson: c.pearson, spearman: c.spearmanConverted, kendall: c.kendallConverted };
  for (const method of ['pearson', 'spearman', 'kendall']) {
    const est = D.estimateCorrelation(al, { method, level: 0.99 });
    assertClean(est);
    worst(est.matrix, refMatrix[method], { rtol: 0, atol: 1e-10 }, `futuros ${method}`);
    assert.equal(est.repaired, false);
    const line = [];
    for (const p of est.pairs) {
      const truth = F.truth[p.i][p.j];
      assert.ok(p.ciLow <= truth && truth <= p.ciHigh, `${method} ${p.idI}–${p.idJ}: ${truth} fuera de [${p.ciLow}, ${p.ciHigh}]`);
      assert.ok(Math.abs(p.rho - truth) < 0.06, `${method} ${p.idI}–${p.idJ}: ${p.rho} frente a ${truth}`);
      assert.ok(p.pValue < 1e-10);
      line.push(`${p.idI}–${p.idJ} ${p.rho.toFixed(3)} [${p.ciLow.toFixed(3)}, ${p.ciHigh.toFixed(3)}]`);
    }
    t.diagnostic(`${method}: ${line.join(' · ')}`);
  }

  // Generados con cópula gaussiana: la t no debe ganar.
  const kd = D.estimateCorrelation(al, { method: 'kendall' });
  const tail = D.tailDependence(al, 0.05, { matrix: kd.matrix });
  const fit = D.fitTCopula(al, kd.matrix);
  const sum = D.summarizeDependence({ estimate: kd, tail, tCopula: fit });
  t.diagnostic(`cópula t: ν̂ = ${fit.nu.toFixed(1)} [${fit.nuLow.toFixed(1)}, ${fit.nuHigh.toFixed(1)}], ΔAIC = ${(fit.aicGaussian - fit.aicT).toFixed(2)}, modo sugerido: ${sum.suggestedMode}`);
  assert.ok(fit.nu > 8 && fit.aicGaussian - fit.aicT < 10, 'sin indicios fuertes de cópula t');
  assert.ok(['gaussian', 't'].includes(sum.suggestedMode));
  for (const p of [[0, 1], [0, 2], [1, 2]]) assert.ok(D.correlationStability(al, p[0], p[1]).pValue > 0.001);

  // Con huecos y rangos distintos en cada serie, las estimaciones siguen siendo compatibles.
  const gappy = [
    { ...sets[0], t: sets[0].t.subarray(40), z: sets[0].z.subarray(40) },
    { ...sets[1], t: sets[1].t.filter((_, i) => i % 9 !== 4), z: sets[1].z.filter((_, i) => i % 9 !== 4) },
    { ...sets[2], t: sets[2].t.subarray(0, 700), z: sets[2].z.subarray(0, 700) },
  ];
  const al2 = D.alignResiduals(gappy);
  let expected = 0;
  for (let i = 40; i < 700; i++) if (i % 9 !== 4) expected++;
  assert.equal(al2.t.length, expected);
  assert.deepEqual(al2.dropped.map((d) => d.n), [F.nReturns - 40, gappy[1].t.length, 700]);
  const est2 = D.estimateCorrelation(al2, { method: 'kendall', level: 0.99 });
  for (const p of est2.pairs) assert.ok(p.ciLow <= F.truth[p.i][p.j] && F.truth[p.i][p.j] <= p.ciHigh);
});

// ═══════════════════════════ tiempos ═══════════════════════════

test('7 variables × 20 000 filas: resultados (= scipy) y tiempos de todas las funciones', (t) => {
  const { ref, aligned } = dataset('T7t5');
  assert.deepEqual([aligned.Z.length, aligned.t.length], [7, 20000]);
  const sets = aligned.ids.map((id, j) => ({ id, t: aligned.t, z: aligned.Z[j] }));
  const times = {};
  const timed = (label, fn) => {
    let best = Infinity;
    let out;
    for (let rep = 0; rep < 2; rep++) {
      const t0 = performance.now();
      out = fn();
      best = Math.min(best, performance.now() - t0);
    }
    times[label] = best;
    return out;
  };
  const al = timed('alignResiduals', () => D.alignResiduals(sets));
  assert.equal(al.t.length, 20000);
  const pe = timed('estimateCorrelation pearson', () => D.estimateCorrelation(al));
  const sp = timed('estimateCorrelation spearman', () => D.estimateCorrelation(al, { method: 'spearman' }));
  const kd = timed('estimateCorrelation kendall', () => D.estimateCorrelation(al, { method: 'kendall' }));
  const tail = timed('tailDependence', () => D.tailDependence(al, 0.05));
  const fit = timed('fitTCopula', () => D.fitTCopula(al, kd.matrix));
  timed('tCopulaLogLik', () => D.tCopulaLogLik(al, kd.matrix, 5));
  timed('gaussianCopulaLogLik', () => D.gaussianCopulaLogLik(al, kd.matrix));
  timed('rollingCorrelation', () => D.rollingCorrelation(al, 0, 1, 250));
  timed('correlationStability', () => D.correlationStability(al, 0, 1));
  timed('summarizeDependence', () => D.summarizeDependence({ estimate: kd, tail, tCopula: fit }));

  const c = ref.correlation;
  worst(pe.matrix, c.pearson, CORR, 'pearson 7×20000');
  worst(sp.matrix, c.spearmanConverted, CORR, 'spearman 7×20000');
  worst(kd.raw, c.kendall, CORR, 'kendall 7×20000');
  worst(kd.matrix, c.kendallConverted, CORR, 'kendall → ρ 7×20000');
  worst(fit.nu, ref.copula.nu, NU, 'ν 7×20000');
  worst(fit.logLik, ref.copula.logLik, { rtol: 1e-8, atol: 0 }, 'ℓ(ν̂) 7×20000');
  worst(fit.logLikGaussian, ref.copula.logLikGaussian, LOGLIK, 'ℓ_gauss 7×20000');
  assert.ok(Math.abs(fit.nu - 5) < 0.4, `ν̂ = ${fit.nu} (verdadero 5)`);
  const e = ref.tail['0.05'];
  tail.forEach((g, k) => worst([g.lower, g.upper, g.gaussianExpected], [e[k].lower, e[k].upper, e[k].gaussianExpected], TAIL, 'colas 7×20000'));

  for (const [label, ms] of Object.entries(times)) t.diagnostic(`${label.padEnd(30)} ${ms.toFixed(1).padStart(8)} ms`);
  const limit = {
    alignResiduals: 300, 'estimateCorrelation pearson': 300, 'estimateCorrelation spearman': 1500,
    'estimateCorrelation kendall': 3000, tailDependence: 1500, fitTCopula: 6000, tCopulaLogLik: 2000,
    gaussianCopulaLogLik: 1000, rollingCorrelation: 300, correlationStability: 300, summarizeDependence: 100,
  };
  for (const [label, ms] of Object.entries(times)) assert.ok(ms < limit[label], `${label}: ${ms.toFixed(0)} ms (límite ${limit[label]})`);
});
