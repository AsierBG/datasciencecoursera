// Pruebas de app/src/engine/core/linalg.js frente a numpy.linalg y statsmodels.
//
// Referencias: tests/reference/core_b.json, generado por tests/reference/gen_core_b.py
// (versiones de las bibliotecas en REF.meta). Además de numpy/statsmodels el generador
// contiene: la recurrencia de Cholesky–Banachiewicz en Python puro (para exigir igualdad
// bit a bit), mínimos cuadrados en aritmética racional exacta (para los diseños mal
// condicionados, donde statsmodels pierde cifras) y la matriz de correlación más cercana
// de Higham (2002) en numpy, llevada a convergencia y contrastada con el problema dual.
//
// Ejecutar:  node --test tests/engine/linalg.test.js      (desde riesgo-lab/)
//
// TOLERANCIAS. Una comparación pasa si |obtenido − esperado| ≤ atol + rtol·|esperado| en
// todos los elementos. Cada prueba escribe como diagnóstico el peor error observado.
//
//   EXACT     rtol 0,     atol 0      Cholesky frente a la misma recurrencia en Python
//   PROD      rtol 1e-13, atol 1e-13  matMul / matVec frente a numpy (A @ B)
//   CHOL      rtol 1e-12, atol 1e-14  Cholesky frente a numpy.linalg.cholesky (LAPACK)
//   SOLVE     rtol 1e-11, atol 1e-13  solve, inv, det frente a numpy.linalg (κ ≤ ~100)
//   LOGDET    rtol 1e-13              logDet frente a numpy.linalg.slogdet
//   EIGVAL    atol 1e-12              autovalores frente a numpy.linalg.eigh (‖A‖ ~ 10)
//   EIGVEC    atol 1e-11              autovectores (salvo signo), ortonormalidad, A·v = λ·v
//   NC        atol 1e-7               nearestCorr por defecto (tol 1e-9) frente a la
//                                     referencia convergida a 1e-15; distancia: rtol 1e-8
//   NC_TIGHT  atol 1e-10              nearestCorr con tol = 1e-14
//   OLS bien condicionado, frente a statsmodels:
//     COEF    rtol 1e-10              beta, stderr, tstat
//     FIT     rtol 1e-12              rss, tss, sigma2, r2, adjR2, logLik, aic, bic
//     RESID   atol 1e-10              residuos
//     COV     rtol 1e-8               (XᵀX)⁻¹
//   OLS colineal / mal condicionado: tabla HARD más abajo (frente a la solución racional
//     exacta y, con una tolerancia que refleja el error del propio statsmodels, frente a este).
//   Tiempos (el mejor de 3; límites holgados): ols 100 000 × 40 < 3 s (medido ~0,1 s);
//     nearestCorr 60 × 60 < 10 s (medido ~0,5 s).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as L from '../../app/src/engine/core/linalg.js';

const REF = JSON.parse(readFileSync(new URL('../reference/core_b.json', import.meta.url), 'utf8'));
const R = REF.linalg;

const EXACT = { rtol: 0, atol: 0 };
const PROD = { rtol: 1e-13, atol: 1e-13 };
const CHOL = { rtol: 1e-12, atol: 1e-14 };
const SOLVE = { rtol: 1e-11, atol: 1e-13 };
const LOGDET = { rtol: 1e-13, atol: 0 };
const EIGVAL = { rtol: 0, atol: 1e-12 };
const EIGVEC = { rtol: 0, atol: 1e-11 };
const NC = { rtol: 0, atol: 1e-7 };
const NC_TIGHT = { rtol: 0, atol: 1e-10 };
const NC_DIST = { rtol: 1e-8, atol: 0 };
const COEF = { rtol: 1e-10, atol: 0 };
const FIT = { rtol: 1e-12, atol: 0 };
const RESID = { rtol: 0, atol: 1e-10 };
const COV = { rtol: 1e-8, atol: 0 };

// ───────────────────────── utilidades de comparación ─────────────────────────

function flatten(v, out = []) {
  if (v === null || typeof v === 'number') out.push(v);
  else for (let i = 0; i < v.length; i++) flatten(v[i], out);
  return out;
}

function close(actual, expected, tol, label) {
  const a = flatten(actual);
  const e = flatten(expected);
  assert.equal(a.length, e.length, `${label}: longitud ${a.length}, se esperaba ${e.length}`);
  let maxAbs = 0;
  let maxRel = 0;
  for (let i = 0; i < e.length; i++) {
    const d = Math.abs(a[i] - e[i]);
    const lim = tol.atol + tol.rtol * Math.abs(e[i]);
    assert.ok(d <= lim, `${label}[${i}]: ${a[i]} frente a ${e[i]} (|Δ| = ${d}, límite ${lim})`);
    if (d > maxAbs) maxAbs = d;
    if (d > 0 && e[i] !== 0 && d / Math.abs(e[i]) > maxRel) maxRel = d / Math.abs(e[i]);
  }
  return { maxAbs, maxRel };
}

function checker(t, tolName, tol) {
  let maxAbs = 0;
  let maxRel = 0;
  let count = 0;
  return {
    eq(actual, expected, label) {
      const r = close(actual, expected, tol, label);
      maxAbs = Math.max(maxAbs, r.maxAbs);
      maxRel = Math.max(maxRel, r.maxRel);
      count++;
    },
    done(what) {
      t.diagnostic(`${what}: ${count} comparaciones, peor |Δ| = ${maxAbs.toExponential(2)}, peor Δ relativo = ${maxRel.toExponential(2)} ` +
        `(tolerancia ${tolName}: rtol ${tol.rtol}, atol ${tol.atol})`);
    },
  };
}

function throwsCode(fn, code) {
  assert.throws(fn, (err) => err instanceof Error && err.code === code && typeof err.message === 'string' && err.message.length > 0);
}

function bestTime(fn, reps = 3) {
  let best = Infinity;
  let result;
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    result = fn();
    best = Math.min(best, performance.now() - t0);
  }
  return { ms: best, result };
}

const clone = (A) => A.map((row) => Array.from(row));
const maxAbsDiff = (A, B) => {
  let m = 0;
  for (let i = 0; i < A.length; i++) for (let j = 0; j < A[i].length; j++) m = Math.max(m, Math.abs(A[i][j] - B[i][j]));
  return m;
};

// Generador compartido con gen_core_b.py (aritmética entera exacta en dobles).
function lehmer(seed, n) {
  let s = seed;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 48271) % 2147483647;
    out[i] = s / 2147483647;
  }
  return out;
}

function gauss12(seed, n) {
  const u = lehmer(seed, 12 * n);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < 12; j++) s += u[12 * i + j];
    out[i] = s - 6;
  }
  return out;
}

function fingerprint(x) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i];
  return { n: x.length, sum: s, first: x[0], mid: x[x.length >> 1], last: x[x.length - 1] };
}

/** Matriz simétrica aleatoria n×n con entradas ~N(0,1) (reproducible). */
function randomSym(seed, n) {
  const z = gauss12(seed, (n * (n + 1)) / 2);
  const A = L.zeros(n, n);
  let k = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) { A[i][j] = z[k]; A[j][i] = z[k]; k++; }
  return A;
}

// ─────────────────────────────── pruebas ───────────────────────────────

test('operaciones básicas: identity, zeros, transpose, matMul, matVec, dot, outer, diag, trace, symmetrize, frobenius', (t) => {
  assert.deepEqual(L.identity(3), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  assert.deepEqual(L.identity(0), []);
  assert.deepEqual(L.zeros(2, 3), [[0, 0, 0], [0, 0, 0]]);
  const A = [[1, 2, 3], [4, 5, 6]];
  assert.deepEqual(L.transpose(A), [[1, 4], [2, 5], [3, 6]]);
  assert.deepEqual(L.transpose(L.transpose(A)), A);
  assert.deepEqual(L.matMul(A, [[1, 0], [0, 1], [2, -1]]), [[7, -1], [16, -1]]);
  assert.deepEqual(L.matMul(A, L.identity(3)), A);
  assert.deepEqual(L.matVec(A, [1, 1, 1]), [6, 15]);
  assert.ok(Array.isArray(L.matVec(A, [1, 1, 1])));
  const tv = L.matVec(A, Float64Array.of(1, 0, -1));
  assert.ok(tv instanceof Float64Array);
  assert.deepEqual(Array.from(tv), [-2, -2]);
  assert.equal(L.dot([1, 2, 3], Float64Array.of(4, 5, 6)), 32);
  assert.deepEqual(L.outer([1, 2], [3, 4, 5]), [[3, 4, 5], [6, 8, 10]]);
  assert.deepEqual(L.diag([1, 2]), [[1, 0], [0, 2]]);
  assert.deepEqual(L.diag([[1, 9], [9, 2]]), [1, 2]);
  assert.equal(L.trace([[1, 9], [9, 2]]), 3);
  assert.deepEqual(L.symmetrize([[1, 2], [4, 3]]), [[1, 3], [3, 3]]);
  assert.equal(L.frobenius([[3, 0], [0, 4]]), 5);
  const C = L.cloneMatrix(A);
  C[0][0] = 99;
  assert.equal(A[0][0], 1);
  throwsCode(() => L.matMul([[1, 2]], [[1, 2]]), 'DIMENSION');
  throwsCode(() => L.matVec([[1, 2]], [1, 2, 3]), 'DIMENSION');
  throwsCode(() => L.dot([1], [1, 2]), 'DIMENSION');

  // Frente a numpy: A @ B y A @ b con matrices 5×5, 12×12 y 30×30.
  const c = checker(t, 'PROD', PROD);
  for (const [name, m] of Object.entries(R.spd)) {
    c.eq(L.matMul(m.A, m.B), m.AB, `matMul ${name}`);
    c.eq(L.matVec(m.A, m.b), m.Ab, `matVec ${name}`);
    c.eq(L.transpose(L.matMul(L.transpose(m.B), m.A)), m.AB, `(BᵀA)ᵀ ${name}`); // A simétrica
  }
  c.done('matMul/matVec frente a numpy');
});

test('cholesky: L inferior con L·Lᵀ = A; idéntico bit a bit a la recurrencia en Python puro y ≈ numpy', (t) => {
  const ex = checker(t, 'EXACT', EXACT);
  const np = checker(t, 'CHOL', CHOL);
  for (const [name, m] of Object.entries(R.spd)) {
    const A0 = clone(m.A);
    const Lc = L.cholesky(m.A);
    assert.ok(Lc !== null, name);
    assert.deepEqual(m.A, A0, 'no modifica la entrada');
    const n = m.A.length;
    assert.equal(Lc.length, n);
    for (let i = 0; i < n; i++) {
      assert.ok(Array.isArray(Lc[i]) && Lc[i].length === n);
      assert.ok(Lc[i][i] > 0, 'diagonal positiva');
      for (let j = i + 1; j < n; j++) assert.equal(Lc[i][j], 0, 'triángulo superior a cero');
    }
    // Igualdad bit a bit con el bucle de Python que usa el mismo orden de operaciones.
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) assert.ok(Lc[i][j] === m.cholExact[i][j], `${name}: L[${i}][${j}]`);
    ex.eq(Lc, m.cholExact, `cholesky ${name} (recurrencia en Python)`);
    np.eq(Lc, m.chol, `cholesky ${name} (numpy)`);
    // Reconstrucción y uso: x = L·z tiene covarianza L·Lᵀ = A.
    assert.ok(maxAbsDiff(L.matMul(Lc, L.transpose(Lc)), m.A) <= 1e-14 * L.frobenius(m.A));
  }
  ex.done('cholesky frente a la recurrencia de Banachiewicz en Python puro');
  np.done('cholesky frente a numpy.linalg.cholesky');

  assert.deepEqual(L.cholesky([[4, 2], [2, 3]]), [[2, 0], [1, Math.SQRT2]]);
  assert.deepEqual(L.cholesky([[9]]), [[3]]);
  assert.deepEqual(L.cholesky([]), []);
  // Solo lee el triángulo inferior.
  assert.deepEqual(L.cholesky([[4, 999], [2, 3]]), [[2, 0], [1, Math.SQRT2]]);
});

test('cholesky devuelve null si la matriz no es definida positiva', () => {
  assert.equal(L.cholesky([[1, 2], [2, 1]]), null); // indefinida (autovalores 3 y −1)
  assert.equal(L.cholesky([[1, 1], [1, 1]]), null); // semidefinida singular (correlación 1)
  assert.equal(L.cholesky([[0]]), null);
  assert.equal(L.cholesky([[-1, 0], [0, 1]]), null);
  assert.equal(L.cholesky([[1, 0], [0, -1e-30]]), null);
  assert.equal(L.cholesky([[1, NaN], [NaN, 1]]), null);
  assert.equal(L.cholesky([[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1]]), null); // correlaciones incompatibles
  // Correlación casi singular pero válida: se factoriza (criterio relativo n·ε·a_ii).
  const eps = 1e-9;
  const Lc = L.cholesky([[1, 1 - eps], [1 - eps, 1]]);
  assert.ok(Lc !== null && Lc[1][1] > 0);
  // Invariante a la escala de las variables: covarianzas con varianzas 1e-12 y 1e12.
  const S = L.corrToCov([[1, 0.5], [0.5, 1]], [1e-6, 1e6]);
  const Ls = L.cholesky(S);
  assert.ok(Ls !== null);
  assert.ok(maxAbsDiff(L.covToCorr(L.matMul(Ls, L.transpose(Ls))), [[1, 0.5], [0.5, 1]]) < 1e-15);
  throwsCode(() => L.cholesky([[1, 2, 3], [1, 2]]), 'NOT_SQUARE');
  assert.ok(Number.isNaN(L.logDet([[1, 2], [2, 1]])));
});

test('solveLower, solveUpper y choleskySolve', (t) => {
  const c = checker(t, 'SOLVE', SOLVE);
  for (const [name, m] of Object.entries(R.spd)) {
    const Lc = L.cholesky(m.A);
    c.eq(L.choleskySolve(Lc, m.b), m.solve_b, `choleskySolve ${name}`);
    const y = L.solveLower(Lc, m.b); // L·y = b
    c.eq(L.matVec(Lc, y), m.b, `solveLower ${name}`);
    const x = L.solveUpper(L.transpose(Lc), y); // Lᵀ·x = y
    c.eq(x, m.solve_b, `solveUpper ${name}`);
  }
  c.done('sistemas triangulares');
  assert.deepEqual(L.solveLower([[2, 0], [1, 1]], [2, 3]), [1, 2]);
  assert.deepEqual(L.solveUpper([[1, 1], [0, 2]], [3, 4]), [1, 2]);
  assert.ok(L.solveLower([[2, 0], [1, 1]], Float64Array.of(2, 3)) instanceof Float64Array);
  throwsCode(() => L.solveLower([[1]], [1, 2]), 'DIMENSION');
});

test('solve, inv, det y logDet: numpy.linalg (simétricas definidas positivas y sistema general con pivoteo)', (t) => {
  const c = checker(t, 'SOLVE', SOLVE);
  const ld = checker(t, 'LOGDET', LOGDET);
  for (const [name, m] of Object.entries(R.spd)) {
    const A0 = clone(m.A);
    c.eq(L.solve(m.A, m.b), m.solve_b, `solve vector ${name}`);
    c.eq(L.solve(m.A, m.B), m.solve_B, `solve matriz ${name}`);
    c.eq(L.inv(m.A), m.inv, `inv ${name}`);
    c.eq(L.det(m.A), m.det, `det ${name}`);
    ld.eq(L.logDet(m.A), m.logdet, `logDet ${name}`);
    assert.deepEqual(m.A, A0);
    const n = m.A.length;
    assert.ok(maxAbsDiff(L.matMul(m.A, L.inv(m.A)), L.identity(n)) < 1e-12);
  }
  const g = R.general; // A[0][0] = 0: obliga a pivotar
  assert.equal(g.A[0][0], 0);
  c.eq(L.solve(g.A, g.b), g.solve, 'solve general');
  c.eq(L.inv(g.A), g.inv, 'inv general');
  c.eq(L.det(g.A), g.det, 'det general');
  c.done('solve/inv/det');
  ld.done('logDet');

  // Forma y tipo del resultado.
  assert.deepEqual(L.solve([[0, 1], [1, 0]], [3, 4]), [4, 3]);
  const xt = L.solve([[0, 1], [1, 0]], Float64Array.of(3, 4));
  assert.ok(xt instanceof Float64Array);
  assert.deepEqual(Array.from(xt), [4, 3]);
  assert.deepEqual(L.solve([[2, 0], [0, 4]], [[2, 4], [4, 8]]), [[1, 2], [1, 2]]);
  assert.deepEqual(L.inv([[2]]), [[0.5]]);
  assert.equal(L.det([[0, 1], [1, 0]]), -1);
  assert.equal(L.det([[1, 2], [2, 4]]), 0);
  assert.ok(Math.abs(L.logDet([[4, 2], [2, 3]]) - Math.log(8)) < 1e-15);
  // Singular → Error con code 'SINGULAR'.
  throwsCode(() => L.solve([[1, 2], [2, 4]], [1, 1]), 'SINGULAR');
  throwsCode(() => L.inv([[1, 2], [2, 4]]), 'SINGULAR');
  throwsCode(() => L.inv([[0, 0], [0, 0]]), 'SINGULAR');
  throwsCode(() => L.solve([[1, 0], [0, 1]], [1, 2, 3]), 'DIMENSION');
  throwsCode(() => L.solve([[1, 0, 0], [0, 1]], [1, 2]), 'NOT_SQUARE');
});

test('eigSym: numpy.linalg.eigh en una simétrica 60×60; Hilbert 8×8; casos degenerados', (t) => {
  const val = checker(t, 'EIGVAL', EIGVAL);
  const vec = checker(t, 'EIGVEC', EIGVEC);
  const s60 = R.eig.sym60;
  const A0 = clone(s60.A);
  const e = L.eigSym(s60.A);
  assert.deepEqual(s60.A, A0);
  const n = 60;
  assert.equal(e.values.length, n);
  assert.equal(e.vectors.length, n);
  for (let k = 1; k < n; k++) assert.ok(e.values[k] <= e.values[k - 1], 'orden descendente');
  val.eq(e.values, s60.values, 'autovalores 60×60');
  // vectors[k] (FILA k) es el autovector de values[k]; numpy los da por columnas y sin
  // convenio de signo: se alinea el signo antes de comparar.
  const aligned = e.vectors.map((v, k) => {
    const ref = s60.vectors[k];
    let d = 0;
    for (let i = 0; i < n; i++) d += v[i] * ref[i];
    return d < 0 ? v.map((x) => -x) : v;
  });
  vec.eq(aligned, s60.vectors, 'autovectores 60×60');
  // Ortonormalidad, ecuación de autovalores y convenio de signo.
  vec.eq(L.matMul(e.vectors, L.transpose(e.vectors)), L.identity(n), 'V·Vᵀ = I');
  for (let k = 0; k < n; k++) {
    const Av = L.matVec(s60.A, e.vectors[k]);
    vec.eq(Av, e.vectors[k].map((x) => e.values[k] * x), `A·v = λ·v (k = ${k})`);
    let big = 0;
    for (const x of e.vectors[k]) if (Math.abs(x) > Math.abs(big)) big = x;
    assert.ok(big > 0, 'la componente de mayor valor absoluto es positiva');
  }
  // Matrices definidas positivas del resto de pruebas y Hilbert 8×8 (κ ~ 1,5e10).
  for (const [name, m] of Object.entries(R.spd)) val.eq(L.eigSym(m.A).values, m.eigvals, `autovalores ${name}`);
  const h = L.eigSym(R.eig.hilbert8.A);
  close(h.values, R.eig.hilbert8.values, { rtol: 0, atol: 1e-14 }, 'autovalores Hilbert 8×8 (atol 1e-14)');
  assert.ok(h.values[7] > 0 && h.values[7] < 2e-10);
  val.done('autovalores');
  vec.done('autovectores');

  // Casos degenerados.
  assert.deepEqual(L.eigSym([]), { values: [], vectors: [] });
  assert.deepEqual(L.eigSym([[3]]), { values: [3], vectors: [[1]] });
  assert.deepEqual(L.eigSym([[2, 0], [0, 5]]), { values: [5, 2], vectors: [[0, 1], [1, 0]] });
  assert.deepEqual(L.eigSym(L.identity(3)).values, [1, 1, 1]);
  const two = L.eigSym([[1, 1], [1, 1]]);
  close(two.values, [2, 0], EIGVAL, 'autovalores [[1,1],[1,1]]');
  close(two.vectors[0].map(Math.abs), [Math.SQRT1_2, Math.SQRT1_2], EIGVEC, 'autovector de λ = 2');
  // Solo lee el triángulo superior.
  assert.deepEqual(L.eigSym([[2, 0], [999, 5]]).values, [5, 2]);
  throwsCode(() => L.eigSym([[1, 2]]), 'NOT_SQUARE');

  // 200 matrices aleatorias de tamaño 1…25: reconstrucción A = Σ λ·v·vᵀ.
  let worst = 0;
  for (let rep = 0; rep < 200; rep++) {
    const m = 1 + (rep % 25);
    const A = randomSym(9000 + rep, m);
    const r = L.eigSym(A);
    const B = L.zeros(m, m);
    for (let k = 0; k < m; k++) for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) B[i][j] += r.values[k] * r.vectors[k][i] * r.vectors[k][j];
    worst = Math.max(worst, maxAbsDiff(A, B) / Math.max(1, L.frobenius(A)));
  }
  assert.ok(worst < 1e-13, `reconstrucción: ${worst}`);
  t.diagnostic(`eigSym: peor error relativo de reconstrucción en 200 matrices aleatorias = ${worst.toExponential(2)} (tol 1e-13)`);
});

test('isSymmetric, isPSD e isCorrelationMatrix', () => {
  assert.ok(L.isSymmetric([[1, 2], [2, 1]]));
  assert.ok(!L.isSymmetric([[1, 2], [2.1, 1]]));
  assert.ok(L.isSymmetric([[1, 2], [2 + 1e-12, 1]]));
  assert.ok(!L.isSymmetric([[1, 2, 3], [2, 1, 4]]));
  assert.ok(!L.isSymmetric([[1, NaN], [NaN, 1]]));
  assert.ok(L.isPSD([[2, 1], [1, 2]]));
  assert.ok(L.isPSD([[1, 1], [1, 1]])); // semidefinida: vale
  assert.ok(L.isPSD([[0, 0], [0, 0]]));
  assert.ok(L.isPSD([]));
  assert.ok(!L.isPSD([[1, 2], [2, 1]]));
  assert.ok(!L.isPSD([[1, 0], [0, -1e-6]]));
  assert.ok(L.isPSD([[1, 0], [0, -1e-6]], 1e-5)); // tolerancia explícita
  assert.ok(!L.isPSD([[1, 2], [3, 4]])); // no simétrica
  for (const m of Object.values(R.spd)) assert.ok(L.isPSD(m.A));
  assert.ok(!L.isPSD(R.eig.sym60.A));

  assert.ok(L.isCorrelationMatrix([[1, 0.3], [0.3, 1]]));
  assert.ok(L.isCorrelationMatrix([[1, 1], [1, 1]])); // semidefinida: es una correlación válida
  assert.ok(L.isCorrelationMatrix(L.identity(4)));
  assert.ok(!L.isCorrelationMatrix([[1, 0.3], [0.3, 1.01]])); // diagonal ≠ 1
  assert.ok(!L.isCorrelationMatrix([[1, 1.2], [1.2, 1]])); // |ρ| > 1
  assert.ok(!L.isCorrelationMatrix([[1, 0.3], [0.4, 1]])); // no simétrica
  assert.ok(!L.isCorrelationMatrix([[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1]])); // no PSD
  assert.ok(!L.isCorrelationMatrix(R.nearestCorr.noisy30.A));
  assert.ok(L.isCorrelationMatrix(R.nearestCorr.valid5.A));
});

test('covToCorr y corrToCov', () => {
  const S = [[4, 3], [3, 9]];
  const C = L.covToCorr(S);
  assert.deepEqual(C, [[1, 0.5], [0.5, 1]]);
  assert.equal(L.corrFromCov, L.covToCorr);
  assert.deepEqual(L.corrToCov(C, [2, 3]), S);
  const m = R.spd.pd12;
  const sd = L.diag(m.A).map(Math.sqrt);
  assert.ok(maxAbsDiff(L.corrToCov(L.covToCorr(m.A), sd), m.A) < 1e-14);
  assert.ok(L.isCorrelationMatrix(L.covToCorr(m.A)));
  assert.ok(Number.isNaN(L.covToCorr([[0, 0], [0, 1]])[0][1]));
  throwsCode(() => L.corrToCov(C, [1, 2, 3]), 'DIMENSION');
});

test('nearestCorr: matrices no semidefinidas frente a Higham (2002) en numpy', (t) => {
  const def = checker(t, 'NC', NC);
  const tight = checker(t, 'NC_TIGHT', NC_TIGHT);
  const dist = checker(t, 'NC_DIST', NC_DIST);
  let gain = 0;
  for (const [name, c] of Object.entries(R.nearestCorr)) {
    if (!c.X) continue;
    assert.ok(c.inputMinEig < -0.1, `${name}: la entrada debe ser claramente no PSD`);
    assert.ok(c.crossCheckMaxDiff < 5e-7); // Higham y el dual (BFGS) coinciden en el generador
    const A0 = clone(c.A);
    const n = c.A.length;
    const r = L.nearestCorr(c.A, { minEig: c.minEig });
    assert.deepEqual(c.A, A0, 'no modifica la entrada');
    assert.deepEqual(Object.keys(r).sort(), ['changed', 'converged', 'distance', 'iterations', 'matrix', 'maxAbsDiff']);
    // Estructura exacta: simétrica, diagonal 1, |ρ| ≤ 1.
    for (let i = 0; i < n; i++) {
      assert.equal(r.matrix[i][i], 1, 'diagonal exactamente 1');
      for (let j = 0; j < n; j++) {
        assert.equal(r.matrix[i][j], r.matrix[j][i], 'simetría exacta');
        assert.ok(Math.abs(r.matrix[i][j]) <= 1);
      }
    }
    assert.equal(r.changed, true);
    assert.equal(r.converged, true);
    assert.ok(Number.isInteger(r.iterations) && r.iterations > 1 && r.iterations <= 500);
    assert.ok(r.maxAbsDiff > 1e-3);
    const ev = L.eigSym(r.matrix).values;
    if (c.minEig > 0) {
      // Definida positiva: autovalor mínimo en el suelo pedido y Cholesky no falla.
      assert.ok(ev[n - 1] >= 0.99 * c.minEig, `${name}: λ_min = ${ev[n - 1]}`);
      assert.ok(ev[n - 1] <= 1.01 * c.minEig + 1e-12);
      const Lc = L.cholesky(r.matrix);
      assert.ok(Lc !== null, `${name}: cholesky`);
      assert.ok(maxAbsDiff(L.matMul(Lc, L.transpose(Lc)), r.matrix) < 1e-14);
      assert.ok(L.isCorrelationMatrix(r.matrix));
    } else {
      assert.ok(ev[n - 1] > -1e-12); // con minEig = 0 solo se garantiza semidefinida
    }
    def.eq(r.matrix, c.X, `${name} (opciones por defecto)`);
    dist.eq(r.distance, c.distance, `${name}: distancia`);
    assert.ok(Math.abs(r.distance - L.frobenius(r.matrix.map((row, i) => row.map((v, j) => v - 0.5 * (c.A[i][j] + c.A[j][i]))))) < 1e-12);
    // Con tolerancia fina converge a la referencia.
    const fine = L.nearestCorr(c.A, { minEig: c.minEig, tol: 1e-14, maxIter: 5000 });
    assert.equal(fine.converged, true);
    tight.eq(fine.matrix, c.X, `${name} (tol 1e-14)`);
    // Es la más cercana: ninguna otra correlación factible (λ_min ≥ minEig) queda más cerca.
    // Candidatas: (a) contracción lineal hacia la identidad, (1−θ)·A + θ·I con el menor θ
    // factible; (b) el arreglo ingenuo (recortar autovalores y reescalar a diagonal 1),
    // llevado al conjunto factible con una contracción mínima si el reescalado lo saca de él.
    const As = L.symmetrize(c.A);
    const distTo = (M) => L.frobenius(M.map((row, i) => row.map((v, j) => v - As[i][j])));
    const shrinkToFeasible = (M) => {
      const lmin = L.eigSym(M).values[n - 1];
      if (lmin >= c.minEig) return M;
      const theta = (c.minEig - lmin) / (1 - lmin);
      return M.map((row, i) => row.map((v, j) => (1 - theta) * v + (i === j ? theta : 0)));
    };
    const e0 = L.eigSym(As);
    const N = L.zeros(n, n);
    for (let k = 0; k < n; k++) {
      const lam = Math.max(e0.values[k], c.minEig);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) N[i][j] += lam * e0.vectors[k][i] * e0.vectors[k][j];
    }
    const d = L.diag(N).map(Math.sqrt);
    const naive = shrinkToFeasible(N.map((row, i) => row.map((v, j) => (i === j ? 1 : v / (d[i] * d[j])))));
    const shrunk = shrinkToFeasible(As);
    assert.ok(fine.distance <= distTo(naive) + 1e-12, `${name}: ${fine.distance} frente al arreglo ingenuo ${distTo(naive)}`);
    assert.ok(fine.distance <= distTo(shrunk) + 1e-12, `${name}: ${fine.distance} frente a la contracción ${distTo(shrunk)}`);
    gain = Math.max(gain, distTo(shrunk) / fine.distance);
  }
  def.done('nearestCorr por defecto');
  tight.done('nearestCorr con tol = 1e-14');
  dist.done('distancia de Frobenius');
  t.diagnostic(`nearestCorr: la contracción lineal hacia la identidad queda hasta ${gain.toFixed(2)} veces más lejos que la matriz devuelta`);

  // Valor publicado por Higham (2002) para [[1,1,0],[1,1,1],[0,1,1]] (4 decimales).
  const h = L.nearestCorr([[1, 1, 0], [1, 1, 1], [0, 1, 1]]).matrix;
  close(h, [[1, 0.7607, 0.1573], [0.7607, 1, 0.7607], [0.1573, 0.7607, 1]], { rtol: 0, atol: 5e-5 }, 'ejemplo de Higham (atol 5e-5)');
  // Opciones por defecto: minEig = 1e-8.
  const m6 = R.nearestCorr.manual6;
  assert.deepEqual(L.nearestCorr(m6.A).matrix, L.nearestCorr(m6.A, { minEig: 1e-8, tol: 1e-9, maxIter: 500 }).matrix);
});

test('nearestCorr: matriz ya válida, entradas asimétricas o sin diagonal unidad, pocas iteraciones, errores', () => {
  // Ya válida: copia sin cambios.
  const V = R.nearestCorr.valid5.A;
  const r = L.nearestCorr(V);
  assert.equal(r.changed, false);
  assert.equal(r.iterations, 0);
  assert.equal(r.converged, true);
  assert.ok(r.distance < 1e-15 && r.maxAbsDiff < 1e-15);
  assert.ok(maxAbsDiff(r.matrix, V) < 1e-15);
  assert.notEqual(r.matrix, V);
  assert.equal(L.nearestCorr(L.identity(3)).changed, false);
  assert.deepEqual(L.nearestCorr([]).matrix, []);
  assert.deepEqual(L.nearestCorr([[5]]).matrix, [[1]]);

  // Idempotente: aplicada a su propio resultado lo devuelve tal cual (changed = false).
  for (const name of ['higham3_floor', 'incompatible3', 'manual6', 'manual6_floor1e-3', 'noisy30']) {
    const c = R.nearestCorr[name];
    const once = L.nearestCorr(c.A, { minEig: c.minEig });
    const twice = L.nearestCorr(once.matrix, { minEig: c.minEig });
    assert.equal(twice.changed, false, `${name}: idempotencia`);
    assert.equal(twice.iterations, 0);
    assert.equal(twice.maxAbsDiff, 0);
    assert.deepEqual(twice.matrix, once.matrix);
  }

  // Correlación perfecta (semidefinida singular): se separa lo justo (~1e-8) para poder
  // factorizar. El cambio es inapreciable (maxAbsDiff), pero changed = true: quien haga
  // `if (res.changed) usar(res.matrix)` se queda con una matriz factorizable.
  assert.equal(L.cholesky([[1, 1], [1, 1]]), null);
  const p = L.nearestCorr([[1, 1], [1, 1]]);
  assert.equal(p.changed, true);
  assert.ok(p.maxAbsDiff > 0 && p.maxAbsDiff < 1e-7);
  assert.ok(p.matrix[0][1] < 1 && p.matrix[0][1] > 1 - 1e-7);
  assert.ok(L.cholesky(p.matrix) !== null);
  // Singular con correlaciones "redondas": det = 0 exacto con ρ = 0,6 / 0,8 / 0,96.
  const sing = [[1, 0.6, 0.8], [0.6, 1, 0.96], [0.8, 0.96, 1]];
  assert.ok(L.isCorrelationMatrix(sing)); // semidefinida: "válida"…
  assert.equal(L.cholesky(sing), null); //   …pero no factorizable
  const fixed = L.nearestCorr(sing);
  assert.equal(fixed.changed, true);
  assert.ok(fixed.maxAbsDiff < 1e-7);
  assert.ok(L.cholesky(fixed.matrix) !== null);
  // |ρ| > 1 → se recorta.
  const q = L.nearestCorr([[1, 1.2], [1.2, 1]]);
  assert.equal(q.changed, true);
  assert.ok(Math.abs(q.matrix[0][1] - (1 - 1e-8)) < 1e-9);
  assert.ok(L.cholesky(q.matrix) !== null);

  // Entrada asimétrica: equivale a simetrizarla antes. Diagonal distinta de 1: se impone.
  const A = clone(R.nearestCorr.manual6.A);
  const As = clone(A);
  A[0][1] += 0.02;
  A[1][0] -= 0.02;
  assert.deepEqual(L.nearestCorr(A).matrix, L.nearestCorr(As).matrix);
  const cov = L.nearestCorr([[2, 0.5], [0.5, 3]]);
  assert.deepEqual(cov.matrix, [[1, 0.5], [0.5, 1]]);
  assert.equal(cov.changed, true);

  // Presupuesto de iteraciones agotado: converged = false, pero el resultado sigue siendo
  // una correlación definida positiva (pulido final).
  for (const name of ['noisy30', 'manual6', 'incompatible3']) {
    const few = L.nearestCorr(R.nearestCorr[name].A, { maxIter: 2 });
    assert.equal(few.converged, false);
    assert.equal(few.iterations, 2);
    assert.ok(L.cholesky(few.matrix) !== null, `${name}: cholesky tras 2 iteraciones`);
    assert.ok(L.isCorrelationMatrix(few.matrix));
    for (let i = 0; i < few.matrix.length; i++) assert.equal(few.matrix[i][i], 1);
    assert.ok(few.distance >= R.nearestCorr[name].distance * (1 - 1e-9)); // no puede estar más cerca que la óptima
  }

  throwsCode(() => L.nearestCorr([[1, NaN], [NaN, 1]]), 'NOT_FINITE');
  throwsCode(() => L.nearestCorr([[1, 0.5, 0], [0.5, 1]]), 'NOT_SQUARE');
  throwsCode(() => L.nearestCorr([[1, 0.5], [0.5, 1]], { minEig: -1e-8 }), 'ARGUMENT');
  throwsCode(() => L.nearestCorr([[1, 0.5], [0.5, 1]], { minEig: 1 }), 'ARGUMENT');
});

test('nearestCorr 60×60 y 200 matrices aleatorias: siempre simétrica, diagonal 1 y factorizable', (t) => {
  // 60 variables: correlación de 3 factores + ruido simétrico (no PSD).
  const n = 60;
  const f = gauss12(31, 3 * n);
  const noise = randomSym(32, n);
  const A = L.identity(n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      let v = 0;
      for (let k = 0; k < 3; k++) v += f[3 * i + k] * f[3 * j + k];
      const di = Math.sqrt(f[3 * i] ** 2 + f[3 * i + 1] ** 2 + f[3 * i + 2] ** 2 + 0.2);
      const dj = Math.sqrt(f[3 * j] ** 2 + f[3 * j + 1] ** 2 + f[3 * j + 2] ** 2 + 0.2);
      v = Math.max(-1, Math.min(1, v / (di * dj) + 0.15 * noise[i][j]));
      A[i][j] = v;
      A[j][i] = v;
    }
  }
  assert.ok(L.eigSym(A).values[n - 1] < -0.5);
  const { ms, result: r } = bestTime(() => L.nearestCorr(A), 1);
  assert.ok(r.converged && r.changed);
  assert.ok(L.cholesky(r.matrix) !== null);
  assert.ok(L.isCorrelationMatrix(r.matrix));
  const lmin = L.eigSym(r.matrix).values[n - 1];
  assert.ok(lmin >= 0.99e-8 && lmin <= 1.01e-8, `λ_min = ${lmin}`);
  assert.ok(ms < 10000, `nearestCorr 60×60: ${ms.toFixed(0)} ms`);
  t.diagnostic(`nearestCorr 60×60: ${r.iterations} iteraciones, ${ms.toFixed(0)} ms, distancia ${r.distance.toFixed(4)}, λ_min = ${lmin.toExponential(3)}`);

  let seed = 424242;
  const u = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  let maxIt = 0;
  let minEig = Infinity;
  for (let rep = 0; rep < 200; rep++) {
    const m = 2 + Math.floor(u() * 14);
    const kind = rep % 3;
    const M = L.identity(m);
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < i; j++) {
        const v = kind === 0 ? 2 * u() - 1 : kind === 1 ? Math.max(-1, Math.min(1, 0.8 + 0.6 * (u() - 0.5))) : (u() < 0.5 ? 0.99 : -0.99);
        M[i][j] = v;
        M[j][i] = v;
      }
    }
    const res = L.nearestCorr(M);
    maxIt = Math.max(maxIt, res.iterations);
    for (let i = 0; i < m; i++) {
      assert.equal(res.matrix[i][i], 1);
      for (let j = 0; j < m; j++) assert.equal(res.matrix[i][j], res.matrix[j][i]);
    }
    assert.ok(L.cholesky(res.matrix) !== null, `rep ${rep}: cholesky`);
    const lm = L.eigSym(res.matrix).values[m - 1];
    assert.ok(lm >= 0.99e-8, `rep ${rep}: λ_min = ${lm}`);
    minEig = Math.min(minEig, lm);
    assert.equal(res.converged, true);
  }
  t.diagnostic(`nearestCorr aleatorias: máx. ${maxIt} iteraciones, menor λ_min = ${minEig.toExponential(3)} (suelo 1e-8)`);
});

// ─────────────────────────────── OLS ───────────────────────────────

const OLS_KEYS = ['beta', 'stderr', 'tstat', 'resid', 'sigma2', 'r2', 'adjR2', 'rss', 'tss', 'nObs', 'nParams',
  'dfResid', 'XtXinv', 'logLik', 'aic', 'bic', 'hasConst', 'cond', 'method'];

function olsCase(c) {
  return { cols: c.X.map((col) => Float64Array.from(col)), y: Float64Array.from(c.y) };
}

function checkShape(r, n, k) {
  assert.deepEqual(Object.keys(r).sort(), [...OLS_KEYS].sort());
  assert.equal(r.nObs, n);
  assert.equal(r.nParams, k);
  assert.equal(r.dfResid, n - k);
  assert.ok(Array.isArray(r.beta) && r.beta.length === k);
  assert.ok(Array.isArray(r.stderr) && r.stderr.length === k);
  assert.ok(Array.isArray(r.tstat) && r.tstat.length === k);
  assert.ok(r.resid instanceof Float64Array && r.resid.length === n);
  assert.ok(Array.isArray(r.XtXinv) && r.XtXinv.length === k && r.XtXinv[0].length === k);
  for (let j = 0; j < k; j++) {
    assert.ok(Math.abs(r.tstat[j] - r.beta[j] / r.stderr[j]) <= 1e-12 * Math.abs(r.tstat[j]));
    assert.ok(Math.abs(r.stderr[j] - Math.sqrt(r.sigma2 * r.XtXinv[j][j])) <= 1e-12 * r.stderr[j]);
  }
  assert.ok(Math.abs(r.sigma2 - r.rss / (n - k)) <= 1e-14 * r.sigma2);
  assert.ok(Math.abs(r.aic - (-2 * r.logLik + 2 * k)) <= 1e-12 * Math.abs(r.aic));
  assert.ok(Math.abs(r.bic - (-2 * r.logLik + k * Math.log(n))) <= 1e-12 * Math.abs(r.bic));
}

/** beta, stderr y tstat con la tolerancia COEF; estadísticos de ajuste con FIT. */
function compareWithStatsmodels(r, sm, name, into) {
  into.coef.eq(r.beta, sm.beta, `${name}: beta`);
  into.coef.eq(r.stderr, sm.stderr, `${name}: stderr`);
  into.coef.eq(r.tstat, sm.tstat, `${name}: tstat`);
  for (const key of ['rss', 'tss', 'sigma2', 'r2', 'adjR2', 'logLik', 'aic', 'bic']) into.fit.eq(r[key], sm[key], `${name}: ${key}`);
  assert.equal(r.hasConst, sm.hasConst, `${name}: hasConst`);
}

test('ols frente a statsmodels: con constante, sin constante (R² no centrado) y constante implícita (ficticias)', (t) => {
  const into = { coef: checker(t, 'COEF', COEF), fit: checker(t, 'FIT', FIT) };
  const resid = checker(t, 'RESID', RESID);
  const cov = checker(t, 'COV', COV);
  for (const name of ['basic', 'noconst', 'dummies']) {
    const c = R.ols[name];
    const { cols, y } = olsCase(c);
    const before = cols.map((col) => Float64Array.from(col));
    for (const method of ['auto', 'qr', 'chol']) {
      const r = L.ols(cols, y, { method });
      checkShape(r, y.length, cols.length);
      compareWithStatsmodels(r, c.sm, `${name}/${method}`, into);
      resid.eq(r.resid, c.sm.resid, `${name}/${method}: resid`);
      cov.eq(r.XtXinv, c.sm.XtXinv, `${name}/${method}: XtXinv`);
      assert.equal(r.method, method === 'qr' ? 'qr' : 'chol');
      assert.ok(r.cond >= 1 && r.cond < 50);
    }
    assert.deepEqual(cols, before, 'no modifica las columnas');
    assert.deepEqual(L.ols(cols, y), L.ols(cols, y, {}));
    // Admite number[] además de Float64Array.
    const viaArrays = L.ols(c.X, c.y);
    assert.deepEqual(viaArrays.beta, L.ols(cols, y).beta);
  }
  into.coef.done('ols beta/stderr/tstat frente a statsmodels');
  into.fit.done('ols rss/tss/sigma2/r2/adjR2/logLik/aic/bic frente a statsmodels');
  resid.done('ols residuos');
  cov.done('ols (XᵀX)⁻¹');
  assert.equal(R.ols.basic.sm.hasConst, true);
  assert.equal(R.ols.noconst.sm.hasConst, false); // R² no centrado, como statsmodels
  assert.equal(R.ols.dummies.sm.hasConst, true); // 7 ficticias de día de la semana suman 1

  // Regresión de libro: y = 1 + 2x exacta salvo un residuo conocido.
  const r = L.ols([Float64Array.of(1, 1, 1), Float64Array.of(1, 2, 4)], Float64Array.of(1, 2, 3));
  close(r.beta, [0.5, 9 / 14], { rtol: 1e-14, atol: 0 }, 'beta');
  close(r.rss, 1 / 14, { rtol: 1e-13, atol: 0 }, 'rss');
  close(r.r2, 27 / 28, { rtol: 1e-14, atol: 0 }, 'r2');
});

// Tolerancias relativas de los diseños colineales / mal condicionados.
//   exact: frente a mínimos cuadrados en aritmética racional (la verdad).
//   sm:    frente a statsmodels; `smCoef` y `smFit` reflejan el error del propio statsmodels
//          (impreso por el generador: 3e-12, 1e-10, 3e-9 y 5e-5 en beta, respectivamente).
const HARD = {
  //                  método  κ del diseño equilibrado
  collinear:        { method: 'chol', beta: 1e-11, stderr: 1e-8, cov: 1e-7, fit: 1e-12, smCoef: 1e-8, smFit: 1e-12 }, // κ ≈ 2e3
  collinear_strong: { method: 'qr', beta: 1e-7, stderr: 1e-8, cov: 1e-6, fit: 1e-9, smCoef: 1e-6, smFit: 1e-9 }, //   κ ≈ 2e6
  poly5:            { method: 'chol', beta: 1e-11, stderr: 1e-8, cov: 1e-7, fit: 1e-11, smCoef: 1e-6, smFit: 1e-9 }, //  κ ≈ 3e3, columnas de 1 a 1e8
  illcond:          { method: 'qr', beta: 1e-8, stderr: 1e-9, cov: 1e-8, fit: 1e-9, smCoef: 2e-3, smFit: 1e-4 }, //    κ ≈ 5e5, columnas de 1 a 6,5e12
};

test('ols en diseños colineales y mal condicionados: solución racional exacta y statsmodels', (t) => {
  for (const [name, tol] of Object.entries(HARD)) {
    const c = R.ols[name];
    const { cols, y } = olsCase(c);
    const n = y.length;
    const k = cols.length;
    const r = L.ols(cols, y);
    checkShape(r, n, k);
    assert.equal(r.method, tol.method, `${name}: vía elegida`);
    assert.equal(r.hasConst, true);
    assert.ok(r.cond > 0.3 * c.sm.condNumber && r.cond < 30 * c.sm.condNumber, `${name}: cond ${r.cond} frente a ${c.sm.condNumber}`);
    const e = c.exact;
    const w = { beta: 0, stderr: 0, cov: 0, fit: 0 };
    const cmp = (got, want, rtol, key, label) => {
      const res = close(got, want, { rtol, atol: 0 }, `${name}: ${label}`);
      w[key] = Math.max(w[key], res.maxRel);
    };
    cmp(r.beta, e.beta, tol.beta, 'beta', 'beta (exacto)');
    cmp(r.stderr, e.stderr, tol.stderr, 'stderr', 'stderr (exacto)');
    cmp(r.XtXinv, e.XtXinv, tol.cov, 'cov', 'XtXinv (exacto)');
    cmp(r.rss, e.rss, tol.fit, 'fit', 'rss (exacto)');
    cmp(r.sigma2, e.sigma2, tol.fit, 'fit', 'sigma2 (exacto)');
    cmp(r.tss, e.tssCentered, tol.fit, 'fit', 'tss (exacto)');
    cmp(r.r2, e.r2Centered, tol.fit, 'fit', 'r2 (exacto)');
    cmp(r.logLik, e.logLik, tol.fit, 'fit', 'logLik (exacto)');
    cmp(r.aic, e.aic, tol.fit, 'fit', 'aic (exacto)');
    cmp(r.bic, e.bic, tol.fit, 'fit', 'bic (exacto)');
    // statsmodels (con su propio error).
    const s = c.sm;
    close(r.beta, s.beta, { rtol: tol.smCoef, atol: 0 }, `${name}: beta (statsmodels)`);
    close(r.stderr, s.stderr, { rtol: tol.smCoef, atol: 0 }, `${name}: stderr (statsmodels)`);
    close(r.tstat, s.tstat, { rtol: tol.smCoef, atol: 0 }, `${name}: tstat (statsmodels)`);
    for (const key of ['rss', 'tss', 'sigma2', 'r2', 'adjR2', 'logLik', 'aic', 'bic']) {
      close(r[key], s[key], { rtol: tol.smFit, atol: 0 }, `${name}: ${key} (statsmodels)`);
    }
    // La vía QR forzada da lo mismo dentro de las mismas tolerancias.
    const q = L.ols(cols, y, { method: 'qr' });
    close(q.beta, e.beta, { rtol: Math.max(tol.beta, 1e-11), atol: 0 }, `${name}: beta vía QR`);
    close(q.stderr, e.stderr, { rtol: tol.stderr, atol: 0 }, `${name}: stderr vía QR`);
    t.diagnostic(`ols ${name} (${r.method}, cond ${r.cond.toExponential(1)}): peor error relativo frente a la solución exacta — ` +
      `beta ${w.beta.toExponential(1)} (tol ${tol.beta}), stderr ${w.stderr.toExponential(1)} (tol ${tol.stderr}), ` +
      `(XᵀX)⁻¹ ${w.cov.toExponential(1)} (tol ${tol.cov}), rss/sigma2/r2/logLik/aic/bic ${w.fit.toExponential(1)} (tol ${tol.fit})`);
  }
});

test('ols: rango deficiente y otros errores, con mensaje claro y err.code', () => {
  const { cols, y } = olsCase(R.ols.basic);
  const n = y.length;
  const combo = Float64Array.from(cols[1], (v, i) => 2 * v - 3 * cols[2][i]);
  for (const method of ['auto', 'qr', 'chol']) {
    // Columna repetida, combinación lineal y columna nula.
    for (const design of [[cols[0], cols[1], cols[1]], [cols[0], cols[1], cols[2], combo], [cols[0], new Float64Array(n), cols[1]]]) {
      assert.throws(() => L.ols(design, y, { method }), (err) => {
        assert.equal(err.code, 'RANK_DEFICIENT');
        assert.match(err.message, /rango deficiente/);
        return true;
      });
    }
  }
  // El mensaje dice qué columna sobra.
  assert.throws(() => L.ols([cols[0], cols[1], cols[2], combo], y), /columna 3 es combinación lineal de las anteriores/);
  assert.throws(() => L.ols([cols[0], new Float64Array(n)], y), /columna 1 es nula/);
  // Trampa de las ficticias: constante + juego completo de ficticias.
  const d = olsCase(R.ols.dummies);
  const ones = new Float64Array(d.y.length).fill(1);
  throwsCode(() => L.ols([ones, ...d.cols], d.y), 'RANK_DEFICIENT');
  // Colinealidad casi exacta (perturbación 1e-12): también se rechaza; con 1e-6 se estima.
  const almost = Float64Array.from(cols[1], (v, i) => v + 1e-12 * cols[2][i]);
  throwsCode(() => L.ols([cols[0], cols[1], almost], y), 'RANK_DEFICIENT');
  const near = Float64Array.from(cols[1], (v, i) => v + 1e-6 * cols[2][i]);
  const rn = L.ols([cols[0], cols[1], near], y);
  assert.equal(rn.method, 'qr');
  assert.ok(rn.cond > 1e5 && rn.beta.every(Number.isFinite) && rn.stderr.every(Number.isFinite));

  throwsCode(() => L.ols([], y), 'DIMENSION');
  throwsCode(() => L.ols([cols[0].subarray(0, 10)], y), 'DIMENSION');
  throwsCode(() => L.ols(cols.map((col) => col.subarray(0, 3)), y.subarray(0, 3)), 'TOO_FEW_OBS');
  const bad = Float64Array.from(cols[1]);
  bad[5] = NaN;
  throwsCode(() => L.ols([cols[0], bad], y), 'NOT_FINITE');
  const yBad = Float64Array.from(y);
  yBad[7] = Infinity;
  throwsCode(() => L.ols(cols, yBad), 'NOT_FINITE');
  // n = k: ajuste exacto, sin grados de libertad (sigma2 y errores estándar NaN).
  const sat = L.ols([Float64Array.of(1, 1), Float64Array.of(1, 2)], Float64Array.of(1, 2));
  close(sat.beta, [0, 1], { rtol: 0, atol: 1e-14 }, 'beta n = k');
  assert.ok(Number.isNaN(sat.sigma2) && Number.isNaN(sat.stderr[0]) && Number.isNaN(sat.adjR2));
});

test('ols 5 000 × 12 con el generador compartido (statsmodels)', (t) => {
  const b = R.ols.big;
  const n = b.n;
  const k = b.k;
  const cols = [new Float64Array(n).fill(1)];
  for (let j = 1; j < 11; j++) cols.push(gauss12(1000 + j, n));
  const g = gauss12(1011, n);
  cols.push(Float64Array.from(g, (v, i) => 0.7 * cols[1][i] + 0.3 * v)); // correlación 0,92 con la columna 1
  const e = gauss12(1012, n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < k; j++) s += (j + 1) * 0.25 * cols[j][i];
    y[i] = s + 1.5 * e[i];
  }
  assert.deepEqual(fingerprint(y), b.fingerprintY);
  assert.deepEqual(fingerprint(cols[11]), b.fingerprintLastCol);
  const into = { coef: checker(t, 'COEF', COEF), fit: checker(t, 'FIT', FIT) };
  const cov = checker(t, 'COV', COV);
  for (const method of ['auto', 'qr']) {
    const r = L.ols(cols, y, { method });
    checkShape(r, n, k);
    compareWithStatsmodels(r, b.sm, `big/${method}`, into);
    cov.eq(r.XtXinv, b.sm.XtXinv, `big/${method}: XtXinv`);
  }
  into.coef.done('ols 5 000 × 12 beta/stderr/tstat');
  into.fit.done('ols 5 000 × 12 rss/…/bic');
  cov.done('ols 5 000 × 12 (XᵀX)⁻¹');
  assert.equal(L.ols(cols, y).method, 'chol');
});

test('ols 100 000 × 40: tiempo y coherencia entre las dos vías', (t) => {
  const n = 100000;
  const k = 40;
  const u = lehmer(2024, n * (k + 1));
  const cols = [new Float64Array(n).fill(1)];
  for (let j = 1; j < k; j++) {
    const col = new Float64Array(n);
    for (let i = 0; i < n; i++) col[i] = u[j * n + i] - 0.5 + (j % 5 === 0 ? 0.5 * cols[j - 1][i] : 0);
    cols.push(col);
  }
  const truth = Array.from({ length: k }, (_, j) => 0.1 * (j + 1) * (j % 2 ? -1 : 1));
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < k; j++) s += truth[j] * cols[j][i];
    y[i] = s + 2 * (u[k * n + i] - 0.5);
  }
  const fast = bestTime(() => L.ols(cols, y));
  const r = fast.result;
  checkShape(r, n, k);
  assert.equal(r.method, 'chol');
  assert.equal(r.hasConst, true);
  assert.ok(fast.ms < 3000, `ols 100 000 × 40: ${fast.ms.toFixed(0)} ms`);
  // Ecuaciones normales: los residuos son ortogonales a todas las columnas.
  const ynorm = Math.sqrt(L.dot(y, y));
  for (let j = 0; j < k; j++) {
    const o = Math.abs(L.dot(cols[j], r.resid)) / (Math.sqrt(L.dot(cols[j], cols[j])) * ynorm);
    assert.ok(o < 1e-12, `columna ${j}: ${o}`);
  }
  // Recupera los coeficientes verdaderos dentro del error estadístico.
  for (let j = 0; j < k; j++) assert.ok(Math.abs(r.beta[j] - truth[j]) < 6 * r.stderr[j], `beta[${j}]`);
  assert.ok(Math.abs(r.sigma2 - 4 / 12) < 0.01); // varianza del ruido uniforme de amplitud 2
  // La vía QR (más lenta) coincide.
  const slow = bestTime(() => L.ols(cols, y, { method: 'qr' }), 1);
  close(r.beta, slow.result.beta, { rtol: 1e-10, atol: 1e-12 }, 'beta chol frente a qr');
  close(r.stderr, slow.result.stderr, { rtol: 1e-10, atol: 0 }, 'stderr chol frente a qr');
  close(r.logLik, slow.result.logLik, { rtol: 1e-12, atol: 0 }, 'logLik chol frente a qr');
  t.diagnostic(`ols 100 000 × 40: ${fast.ms.toFixed(0)} ms por ecuaciones normales + Cholesky (mejor de 3), ${slow.ms.toFixed(0)} ms por QR`);
});

test('contrato del módulo: exportaciones, sin dependencias, sin Math.random ni Date.now', () => {
  const required = ['cholesky', 'solve', 'inv', 'matMul', 'matVec', 'transpose', 'identity', 'logDet', 'eigSym',
    'isPSD', 'isCorrelationMatrix', 'nearestCorr', 'ols'];
  const extra = ['zeros', 'cloneMatrix', 'outer', 'dot', 'diag', 'trace', 'symmetrize', 'frobenius', 'isSymmetric',
    'solveLower', 'solveUpper', 'choleskySolve', 'det', 'covToCorr', 'corrFromCov', 'corrToCov'];
  for (const name of [...required, ...extra]) assert.equal(typeof L[name], 'function', `falta la exportación ${name}`);
  assert.deepEqual(Object.keys(L).sort(), [...required, ...extra].sort());
  const src = readFileSync(new URL('../../app/src/engine/core/linalg.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  for (const spec of imports) assert.equal(spec, './stats.js', `linalg.js solo puede importar stats.js (importa ${spec})`);
  for (const banned of ['Math.random', 'Date.now', 'document.', 'window.', 'globalThis', 'require(']) {
    assert.ok(!src.includes(banned), `linalg.js no debe usar ${banned}`);
  }
});
