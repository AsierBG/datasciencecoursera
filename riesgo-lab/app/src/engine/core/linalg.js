// Álgebra lineal para matrices pequeñas y regresión por mínimos cuadrados.
//
// Convenios
//   · Matriz  = number[][] por filas (A[i][j]); pensado para tamaños ≤ ~60×60.
//   · Vector  = number[] o Float64Array. Las series largas son Float64Array.
//   · Ninguna función modifica sus argumentos. Se suponen entradas finitas.
//   · Los errores llevan `err.code` estable: 'DIMENSION', 'SINGULAR', 'RANK_DEFICIENT',
//     'TOO_FEW_OBS', 'NOT_FINITE', 'NOT_SQUARE', 'ARGUMENT'. El mensaje va en castellano.
//   · Módulo puro y sin dependencias (no importa ningún otro módulo del motor).
//
// ───────────────────────────── API pública ─────────────────────────────
//
// Construcción y operaciones básicas
//   identity(n) → number[][]
//   zeros(rows, cols) → number[][]
//   cloneMatrix(A) → number[][]
//   transpose(A) → number[][]
//   matMul(A, B) → number[][]                      A: r×m, B: m×c
//   matVec(A, v) → number[] | Float64Array         mismo tipo que v
//   outer(u, v) → number[][]                       u·vᵀ
//   dot(u, v) → number
//   diag(x) → number[][] | number[]                vector → matriz diagonal; matriz → su diagonal
//   trace(A) → number
//   symmetrize(A) → number[][]                     (A + Aᵀ)/2
//   frobenius(A) → number                          norma de Frobenius
//   isSymmetric(A, tol = 1e-10) → boolean          |a_ij − a_ji| ≤ tol·max(1, max|a|)
//
// Factorizaciones y sistemas
//   cholesky(A) → L (number[][] triangular INFERIOR por filas, A = L·Lᵀ, L[i][j] = 0 si
//                 j > i) | null si A no es definida positiva (numéricamente). Recurrencia de
//                 Cholesky–Banachiewicz; solo lee el triángulo inferior de A. Para
//                 correlacionar shocks: x[i] = Σ_{j≤i} L[i][j]·z[j]. Convenio completo (y
//                 cómo reproducirlo bit a bit en Python) en el JSDoc de la función.
//   solveLower(L, b) → x con L·x = b               (sustitución hacia delante)
//   solveUpper(U, b) → x con U·x = b               (sustitución hacia atrás)
//   choleskySolve(L, b) → x con (L·Lᵀ)·x = b
//   solve(A, b) → x                                LU con pivoteo parcial; b vector (→ vector del
//                                                  mismo tipo) o matriz number[][] (→ number[][]).
//                                                  Lanza 'SINGULAR' si A es singular.
//   inv(A) → number[][]                            lanza 'SINGULAR'
//   det(A) → number
//   logDet(A) → number                             ln det(A) para A simétrica definida positiva
//                                                  (vía Cholesky); NaN si no lo es.
//
// Autovalores (matrices simétricas)
//   eigSym(A) → { values: number[], vectors: number[][] }
//        values en orden DESCENDENTE. vectors[k] es el autovector unitario de values[k]
//        (los autovectores van por FILAS: A·vectors[k] = values[k]·vectors[k]; la matriz V
//        de numpy.linalg.eigh es transpose(vectors)). Signo normalizado: la componente de
//        mayor valor absoluto de cada autovector es positiva. Jacobi cíclico (preciso
//        hasta 60×60 y más). Solo lee el triángulo superior de A.
//   isPSD(A, tol = 1e-10) → boolean                simétrica y λ_min ≥ −tol·max(1, |λ|_max)
//   isCorrelationMatrix(A, tol = 1e-8) → boolean   simétrica, diagonal 1, |a_ij| ≤ 1 y PSD
//        Ojo: semidefinida (admite λ_min = 0, p. ej. dos variables con correlación 1). Que
//        se pueda factorizar se comprueba con cholesky(A) !== null; si no, nearestCorr(A).
//
// Correlaciones
//   nearestCorr(A, { maxIter = 500, tol = 1e-9, minEig = 1e-8 } = {})
//        → { matrix, iterations, distance, maxAbsDiff, converged, changed }
//        Matriz de correlación válida más cercana a A en norma de Frobenius (Higham 2002:
//        proyecciones alternadas con corrección de Dykstra), con autovalores ≥ minEig para
//        que Cholesky no falle. `matrix` es simétrica, con diagonal exactamente 1 y
//        definida positiva. `distance` = ‖matrix − (A+Aᵀ)/2‖_F; `maxAbsDiff` = mayor cambio
//        en una entrada. `changed` = A no era ya una correlación válida con λ_min ≥ minEig
//        y por tanto `matrix` difiere de ella, aunque sea en 1e-8 (si A ya era válida se
//        devuelve una copia, changed = false e iterations = 0). Para saber si el cambio es
//        apreciable, mirar `maxAbsDiff`.
//        `converged` = se alcanzó `tol` antes de `maxIter` (si no, el resultado sigue siendo
//        una correlación válida y factorizable, pero no necesariamente la más cercana).
//   covToCorr(S) → number[][]                      alias: corrFromCov
//   corrToCov(R, sd) → number[][]
//
// Regresión
//   ols(columns: Float64Array[], y: Float64Array, { method = 'auto', rankTol = 1e-10 } = {})
//        → { beta: number[], stderr: number[], tstat: number[], resid: Float64Array,
//            sigma2, r2, adjR2, rss, tss, nObs, nParams, dfResid, XtXinv: number[][],
//            logLik, aic, bic, hasConst: boolean, cond: number, method: 'chol'|'qr' }
//        y = Σ_j beta[j]·columns[j] + resid. La constante la añade quien llama (una columna
//        de unos). sigma2 = rss/(n−k). r2/adjR2/logLik/aic/bic con el mismo convenio que
//        statsmodels OLS (r2 centrado si la constante está en el espacio de columnas, no
//        centrado si no; tss es la suma de cuadrados usada). Lanza 'RANK_DEFICIENT' si
//        alguna columna es combinación lineal de las anteriores. Detalles en la función.
//
// ────────────────────────────────────────────────────────────────────────

const EPS = 2.220446049250313e-16;

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function assertSquare(A, name) {
  const n = A.length;
  for (let i = 0; i < n; i++) {
    if (!A[i] || A[i].length !== n) throw fail('NOT_SQUARE', `${name}: la matriz debe ser cuadrada`);
  }
  return n;
}

// ───────────────────────── Operaciones básicas ─────────────────────────

/** Matriz identidad n×n. */
export function identity(n) {
  const I = new Array(n);
  for (let i = 0; i < n; i++) {
    const row = new Array(n).fill(0);
    row[i] = 1;
    I[i] = row;
  }
  return I;
}

/** Matriz rows×cols de ceros. */
export function zeros(rows, cols) {
  const Z = new Array(rows);
  for (let i = 0; i < rows; i++) Z[i] = new Array(cols).fill(0);
  return Z;
}

/** Copia profunda de una matriz (siempre devuelve number[][]). */
export function cloneMatrix(A) {
  const out = new Array(A.length);
  for (let i = 0; i < A.length; i++) out[i] = Array.from(A[i]);
  return out;
}

/** Traspuesta. */
export function transpose(A) {
  const r = A.length;
  const c = r ? A[0].length : 0;
  const T = new Array(c);
  for (let j = 0; j < c; j++) {
    const row = new Array(r);
    for (let i = 0; i < r; i++) row[i] = A[i][j];
    T[j] = row;
  }
  return T;
}

/** Producto de matrices A (r×m) · B (m×c). */
export function matMul(A, B) {
  const r = A.length;
  const m = B.length;
  const c = m ? B[0].length : 0;
  if (r && A[0].length !== m) throw fail('DIMENSION', 'matMul: dimensiones incompatibles');
  const C = new Array(r);
  for (let i = 0; i < r; i++) {
    const Ai = A[i];
    const Ci = new Array(c).fill(0);
    for (let k = 0; k < m; k++) {
      const a = Ai[k];
      if (a === 0) continue;
      const Bk = B[k];
      for (let j = 0; j < c; j++) Ci[j] += a * Bk[j];
    }
    C[i] = Ci;
  }
  return C;
}

/** Producto matriz · vector. Devuelve el mismo tipo que `v` (Float64Array o number[]). */
export function matVec(A, v) {
  const r = A.length;
  const m = v.length;
  if (r && A[0].length !== m) throw fail('DIMENSION', 'matVec: dimensiones incompatibles');
  const out = v instanceof Float64Array ? new Float64Array(r) : new Array(r);
  for (let i = 0; i < r; i++) {
    const Ai = A[i];
    let s = 0;
    for (let j = 0; j < m; j++) s += Ai[j] * v[j];
    out[i] = s;
  }
  return out;
}

/** Producto exterior u·vᵀ. */
export function outer(u, v) {
  const out = new Array(u.length);
  for (let i = 0; i < u.length; i++) {
    const row = new Array(v.length);
    for (let j = 0; j < v.length; j++) row[j] = u[i] * v[j];
    out[i] = row;
  }
  return out;
}

/** Producto escalar. */
export function dot(u, v) {
  if (u.length !== v.length) throw fail('DIMENSION', 'dot: longitudes distintas');
  let s = 0;
  for (let i = 0; i < u.length; i++) s += u[i] * v[i];
  return s;
}

/**
 * Con un vector devuelve la matriz diagonal; con una matriz, su diagonal (number[]).
 * @param {ArrayLike<number>|number[][]} x
 */
export function diag(x) {
  const n = x.length;
  if (n > 0 && typeof x[0] !== 'number') {
    const d = new Array(n);
    for (let i = 0; i < n; i++) d[i] = x[i][i];
    return d;
  }
  const D = zeros(n, n);
  for (let i = 0; i < n; i++) D[i][i] = x[i];
  return D;
}

/** Traza. */
export function trace(A) {
  let s = 0;
  for (let i = 0; i < A.length; i++) s += A[i][i];
  return s;
}

/** Parte simétrica (A + Aᵀ)/2. */
export function symmetrize(A) {
  const n = assertSquare(A, 'symmetrize');
  const S = zeros(n, n);
  for (let i = 0; i < n; i++) {
    S[i][i] = A[i][i];
    for (let j = 0; j < i; j++) {
      const v = 0.5 * (A[i][j] + A[j][i]);
      S[i][j] = v;
      S[j][i] = v;
    }
  }
  return S;
}

/** Norma de Frobenius. */
export function frobenius(A) {
  let s = 0;
  for (let i = 0; i < A.length; i++) {
    const Ai = A[i];
    for (let j = 0; j < Ai.length; j++) s += Ai[j] * Ai[j];
  }
  return Math.sqrt(s);
}

/** ¿Es simétrica? Tolerancia relativa al mayor valor absoluto (mínimo 1). */
export function isSymmetric(A, tol = 1e-10) {
  const n = A.length;
  let scale = 1;
  for (let i = 0; i < n; i++) {
    if (!A[i] || A[i].length !== n) return false;
    for (let j = 0; j < n; j++) {
      const a = Math.abs(A[i][j]);
      if (!(a <= Infinity)) return false; // NaN
      if (a > scale) scale = a;
    }
  }
  if (!Number.isFinite(scale)) return false;
  const lim = tol * scale;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) {
      if (Math.abs(A[i][j] - A[j][i]) > lim) return false;
    }
  }
  return true;
}

// ───────────────────── Cholesky y sistemas triangulares ─────────────────────

/**
 * Factor de Cholesky de una matriz simétrica definida positiva: L triangular INFERIOR
 * con A = L·Lᵀ.
 *
 * Convenio (lo consumen el núcleo de simulación y el script de Python):
 *  · L es number[][] por filas: L[i][j] con i = fila y j = columna; L[i][j] = 0 si j > i
 *    y L[i][i] > 0. Es la misma matriz que numpy.linalg.cholesky(A) (que también devuelve
 *    la inferior), salvo redondeo en las últimas cifras.
 *  · Para correlacionar: si z son normales independientes, x = L·z, es decir
 *    x[i] = Σ_{j ≤ i} L[i][j]·z[j], tiene covarianza A. La variable i solo usa los shocks
 *    0…i, así que el orden de las variables forma parte de la receta.
 *  · Algoritmo: recurrencia de Cholesky–Banachiewicz, fila a fila (i = 0…n−1):
 *        L[i][j] = (A[i][j] − Σ_{k<j} L[i][k]·L[j][k]) / L[j][j]        para j < i
 *        L[i][i] = √(A[i][i] − Σ_{k<i} L[i][k]²)
 *    Las restas se hacen de una en una, con k creciente y partiendo de A[i][j], en doble
 *    precisión IEEE (sin FMA). Un bucle de Python con floats en ese mismo orden da un L
 *    idéntico bit a bit (tests/reference/gen_core_b.py: `chol_banachiewicz`); LAPACK
 *    (numpy/scipy) puede diferir en el último bit, por lo que para reproducir cifras
 *    exactas hay que pasar L como dato o repetir esta recurrencia.
 *  · Solo se lee el triángulo inferior de A (A[i][j] con j ≤ i); la simetría no se comprueba.
 *
 * Devuelve `null` si A no es (numéricamente) definida positiva: algún pivote
 * d = A[i][i] − Σ_{k<i} L[i][k]² no es finito o no cumple d > n·ε·A[i][i] (ε = 2,2e-16),
 * es decir, el complemento de Schur ha perdido todas sus cifras frente al elemento
 * diagonal original (criterio invariante a cambios de escala de las variables). Una
 * matriz semidefinida singular (p. ej. correlación 1 entre dos variables) da `null`:
 * `nearestCorr` la convierte en una factorizable.
 * @param {number[][]} A simétrica n×n
 * @returns {number[][]|null}
 */
export function cholesky(A) {
  const n = assertSquare(A, 'cholesky');
  const L = new Array(n);
  for (let i = 0; i < n; i++) {
    const Li = new Array(n).fill(0);
    L[i] = Li;
    const Ai = A[i];
    for (let j = 0; j < i; j++) {
      const Lj = L[j];
      let s = Ai[j];
      for (let k = 0; k < j; k++) s -= Li[k] * Lj[k];
      Li[j] = s / Lj[j];
    }
    const aii = Ai[i];
    let d = aii;
    for (let k = 0; k < i; k++) d -= Li[k] * Li[k];
    if (!(d > n * EPS * aii) || !Number.isFinite(d)) return null;
    Li[i] = Math.sqrt(d);
  }
  return L;
}

function vecLike(b, n) {
  return b instanceof Float64Array ? new Float64Array(n) : new Array(n);
}

/** Resuelve L·x = b con L triangular inferior. Devuelve el mismo tipo que `b`. */
export function solveLower(L, b) {
  const n = L.length;
  if (b.length !== n) throw fail('DIMENSION', 'solveLower: dimensiones incompatibles');
  const x = vecLike(b, n);
  for (let i = 0; i < n; i++) {
    const Li = L[i];
    let s = b[i];
    for (let k = 0; k < i; k++) s -= Li[k] * x[k];
    x[i] = s / Li[i];
  }
  return x;
}

/** Resuelve U·x = b con U triangular superior. Devuelve el mismo tipo que `b`. */
export function solveUpper(U, b) {
  const n = U.length;
  if (b.length !== n) throw fail('DIMENSION', 'solveUpper: dimensiones incompatibles');
  const x = vecLike(b, n);
  for (let i = n - 1; i >= 0; i--) {
    const Ui = U[i];
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= Ui[k] * x[k];
    x[i] = s / Ui[i];
  }
  return x;
}

/** Resuelve (L·Lᵀ)·x = b dado el factor de Cholesky L. Devuelve el mismo tipo que `b`. */
export function choleskySolve(L, b) {
  const n = L.length;
  const x = solveLower(L, b);
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let k = i + 1; k < n; k++) s -= L[k][i] * x[k];
    x[i] = s / L[i][i];
  }
  return x;
}

// ─────────────────────────────── LU ───────────────────────────────

/** LU con pivoteo parcial sobre una copia plana. `singular` si aparece un pivote nulo. */
function luDecompose(A, name) {
  const n = assertSquare(A, name);
  const lu = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const Ai = A[i];
    for (let j = 0; j < n; j++) lu[i * n + j] = Ai[j];
  }
  const perm = new Int32Array(n);
  for (let i = 0; i < n; i++) perm[i] = i;
  let sign = 1;
  let singular = false;
  for (let k = 0; k < n; k++) {
    let p = k;
    let big = Math.abs(lu[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(lu[i * n + k]);
      if (v > big) { big = v; p = i; }
    }
    if (!(big > 0) || !Number.isFinite(big)) { singular = true; continue; }
    if (p !== k) {
      for (let j = 0; j < n; j++) {
        const t = lu[k * n + j];
        lu[k * n + j] = lu[p * n + j];
        lu[p * n + j] = t;
      }
      const t = perm[k]; perm[k] = perm[p]; perm[p] = t;
      sign = -sign;
    }
    const piv = lu[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = lu[i * n + k] / piv;
      lu[i * n + k] = f;
      if (f !== 0) {
        for (let j = k + 1; j < n; j++) lu[i * n + j] -= f * lu[k * n + j];
      }
    }
  }
  return { lu, perm, sign, n, singular };
}

/** Resuelve en el sitio con la LU: `x` entra ya permutado (x[i] = b[perm[i]]). */
function luSolveInPlace(f, x) {
  const { lu, n } = f;
  for (let i = 0; i < n; i++) {
    let s = x[i];
    for (let k = 0; k < i; k++) s -= lu[i * n + k] * x[k];
    x[i] = s;
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let k = i + 1; k < n; k++) s -= lu[i * n + k] * x[k];
    x[i] = s / lu[i * n + i];
  }
}

/**
 * Resuelve A·x = b (LU con pivoteo parcial).
 * @param {number[][]} A n×n
 * @param {ArrayLike<number>|number[][]} b vector de longitud n, o matriz n×m (varios términos independientes)
 * @returns {number[]|Float64Array|number[][]} x con la misma forma que b
 * @throws Error code 'SINGULAR' si A es singular (pivote exactamente nulo, como numpy.linalg.solve).
 *   Un sistema casi singular NO lanza error: vigilar el condicionamiento es cosa de quien llama.
 */
export function solve(A, b) {
  const f = luDecompose(A, 'solve');
  const n = f.n;
  if (b.length !== n) throw fail('DIMENSION', 'solve: dimensiones incompatibles');
  if (f.singular) throw fail('SINGULAR', 'solve: la matriz es singular');
  if (n > 0 && typeof b[0] !== 'number') {
    const m = b[0].length;
    const X = zeros(n, m);
    const col = new Float64Array(n);
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < n; i++) col[i] = b[f.perm[i]][j];
      luSolveInPlace(f, col);
      for (let i = 0; i < n; i++) X[i][j] = col[i];
    }
    return X;
  }
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = b[f.perm[i]];
  luSolveInPlace(f, x);
  return b instanceof Float64Array ? x : Array.from(x);
}

/**
 * Inversa (LU con pivoteo parcial).
 * @throws Error code 'SINGULAR'
 */
export function inv(A) {
  const f = luDecompose(A, 'inv');
  const n = f.n;
  if (f.singular) throw fail('SINGULAR', 'inv: la matriz es singular');
  const X = zeros(n, n);
  const col = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) col[i] = f.perm[i] === j ? 1 : 0;
    luSolveInPlace(f, col);
    for (let i = 0; i < n; i++) X[i][j] = col[i];
  }
  return X;
}

/** Determinante (LU). 0 si la matriz es singular. */
export function det(A) {
  const f = luDecompose(A, 'det');
  if (f.singular) return 0;
  let d = f.sign;
  for (let i = 0; i < f.n; i++) d *= f.lu[i * f.n + i];
  return d;
}

/**
 * ln det(A) para A simétrica definida positiva (2·Σ ln L_ii, sin desbordamientos).
 * Devuelve NaN si A no es definida positiva.
 */
export function logDet(A) {
  const L = cholesky(A);
  if (!L) return NaN;
  let s = 0;
  for (let i = 0; i < L.length; i++) s += Math.log(L[i][i]);
  return 2 * s;
}

// ───────────────────────── Autovalores simétricos ─────────────────────────

/**
 * Jacobi cíclico (Rutishauser) sobre una matriz plana simétrica. Devuelve los autovalores
 * `d` y la matriz `v` (plana) cuyas COLUMNAS son los autovectores. No ordena.
 */
function jacobiFlat(a, n) {
  const v = new Float64Array(n * n);
  const d = new Float64Array(n);
  const b = new Float64Array(n);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    v[i * n + i] = 1;
    d[i] = a[i * n + i];
    b[i] = d[i];
  }
  for (let sweep = 0; sweep < 100; sweep++) {
    let sm = 0;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) sm += Math.abs(a[p * n + q]);
    }
    if (sm === 0) break;
    const tresh = sweep < 3 ? (0.2 * sm) / (n * n) : 0;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q];
        const g = 100 * Math.abs(apq);
        if (sweep > 3 && Math.abs(d[p]) + g === Math.abs(d[p]) && Math.abs(d[q]) + g === Math.abs(d[q])) {
          a[p * n + q] = 0;
        } else if (Math.abs(apq) > tresh) {
          let h = d[q] - d[p];
          let t;
          if (Math.abs(h) + g === Math.abs(h)) {
            t = apq / h;
          } else {
            const theta = (0.5 * h) / apq;
            t = 1 / (Math.abs(theta) + Math.sqrt(1 + theta * theta));
            if (theta < 0) t = -t;
          }
          const c = 1 / Math.sqrt(1 + t * t);
          const s = t * c;
          const tau = s / (1 + c);
          h = t * apq;
          z[p] -= h; z[q] += h;
          d[p] -= h; d[q] += h;
          a[p * n + q] = 0;
          for (let j = 0; j < p; j++) {
            const g1 = a[j * n + p];
            const h1 = a[j * n + q];
            a[j * n + p] = g1 - s * (h1 + g1 * tau);
            a[j * n + q] = h1 + s * (g1 - h1 * tau);
          }
          for (let j = p + 1; j < q; j++) {
            const g1 = a[p * n + j];
            const h1 = a[j * n + q];
            a[p * n + j] = g1 - s * (h1 + g1 * tau);
            a[j * n + q] = h1 + s * (g1 - h1 * tau);
          }
          for (let j = q + 1; j < n; j++) {
            const g1 = a[p * n + j];
            const h1 = a[q * n + j];
            a[p * n + j] = g1 - s * (h1 + g1 * tau);
            a[q * n + j] = h1 + s * (g1 - h1 * tau);
          }
          for (let j = 0; j < n; j++) {
            const g1 = v[j * n + p];
            const h1 = v[j * n + q];
            v[j * n + p] = g1 - s * (h1 + g1 * tau);
            v[j * n + q] = h1 + s * (g1 - h1 * tau);
          }
        }
      }
    }
    for (let i = 0; i < n; i++) {
      b[i] += z[i];
      d[i] = b[i];
      z[i] = 0;
    }
  }
  return { d, v };
}

/** Copia plana del triángulo superior de A reflejado (matriz simétrica plana). */
function flatSymUpper(A, n) {
  const a = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      const x = A[i][j];
      a[i * n + j] = x;
      a[j * n + i] = x;
    }
  }
  return a;
}

/**
 * Autovalores y autovectores de una matriz simétrica (Jacobi cíclico).
 * @param {number[][]} A simétrica n×n (solo se lee el triángulo superior)
 * @returns {{ values: number[], vectors: number[][] }}
 *   `values` en orden descendente; `vectors[k]` es el autovector unitario asociado a
 *   `values[k]` (autovectores por filas; transpose(vectors) es la V de numpy.linalg.eigh).
 *   La componente de mayor valor absoluto de cada autovector es positiva.
 */
export function eigSym(A) {
  const n = assertSquare(A, 'eigSym');
  const { d, v } = jacobiFlat(flatSymUpper(A, n), n);
  const order = new Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((i, j) => d[j] - d[i] || i - j);
  const values = new Array(n);
  const vectors = new Array(n);
  for (let k = 0; k < n; k++) {
    const c = order[k];
    values[k] = d[c];
    const vec = new Array(n);
    let big = 0;
    let bigAbs = -1;
    for (let i = 0; i < n; i++) {
      const x = v[i * n + c];
      vec[i] = x;
      if (Math.abs(x) > bigAbs * (1 + 1e-12)) { bigAbs = Math.abs(x); big = x; }
    }
    if (big < 0) for (let i = 0; i < n; i++) vec[i] = -vec[i];
    vectors[k] = vec;
  }
  return { values, vectors };
}

/**
 * ¿Es semidefinida positiva? Simétrica (con la misma tolerancia) y autovalor mínimo
 * ≥ −tol·max(1, |λ|_max).
 */
export function isPSD(A, tol = 1e-10) {
  if (!isSymmetric(A, tol)) return false;
  const n = A.length;
  if (n === 0) return true;
  const { values } = eigSym(symmetrize(A));
  const scale = Math.max(1, Math.abs(values[0]), Math.abs(values[n - 1]));
  return values[n - 1] >= -tol * scale;
}

/**
 * ¿Es una matriz de correlación válida? Simétrica, diagonal 1, entradas en [−1, 1]
 * (todo con tolerancia `tol`) y semidefinida positiva.
 */
export function isCorrelationMatrix(A, tol = 1e-8) {
  const n = A.length;
  if (!isSymmetric(A, tol)) return false;
  for (let i = 0; i < n; i++) {
    if (Math.abs(A[i][i] - 1) > tol) return false;
    for (let j = 0; j < n; j++) {
      if (!(Math.abs(A[i][j]) <= 1 + tol)) return false;
    }
  }
  return isPSD(A, tol);
}

// ───────────────────────────── Correlaciones ─────────────────────────────

/**
 * Matriz de correlación a partir de una de covarianzas: r_ij = s_ij / √(s_ii·s_jj).
 * La diagonal se fija a 1. Si alguna varianza es ≤ 0 su fila/columna queda en NaN.
 */
export function covToCorr(S) {
  const n = assertSquare(S, 'covToCorr');
  const sd = new Array(n);
  for (let i = 0; i < n; i++) sd[i] = S[i][i] > 0 ? Math.sqrt(S[i][i]) : NaN;
  const R = zeros(n, n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      R[i][j] = i === j ? (Number.isNaN(sd[i]) ? NaN : 1) : S[i][j] / (sd[i] * sd[j]);
    }
  }
  return R;
}

/** Alias de {@link covToCorr}. */
export const corrFromCov = covToCorr;

/** Matriz de covarianzas a partir de correlaciones y desviaciones típicas. */
export function corrToCov(R, sd) {
  const n = assertSquare(R, 'corrToCov');
  if (sd.length !== n) throw fail('DIMENSION', 'corrToCov: dimensiones incompatibles');
  const S = zeros(n, n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) S[i][j] = R[i][j] * sd[i] * sd[j];
  }
  return S;
}

/**
 * Proyección sobre { X simétrica : λ_min(X) ≥ floor }: recorta los autovalores.
 * Trabaja con matrices planas; devuelve además el autovalor mínimo original.
 */
function clipEigen(r, n, floor, out) {
  const { d, v } = jacobiFlat(Float64Array.from(r), n);
  let minEig = Infinity;
  out.fill(0);
  for (let k = 0; k < n; k++) {
    if (d[k] < minEig) minEig = d[k];
    const lam = d[k] > floor ? d[k] : floor;
    if (lam === 0) continue;
    for (let i = 0; i < n; i++) {
      const f = lam * v[i * n + k];
      if (f === 0) continue;
      const row = i * n;
      for (let j = 0; j <= i; j++) out[row + j] += f * v[j * n + k];
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) out[j * n + i] = out[i * n + j];
  }
  return minEig;
}

function frobDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const dlt = a[i] - b[i];
    s += dlt * dlt;
  }
  return Math.sqrt(s);
}

function frobFlat(a) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  return Math.sqrt(s);
}

/**
 * Matriz de correlación válida más cercana (norma de Frobenius).
 *
 * Método: Higham (2002), proyecciones alternadas con corrección de Dykstra entre
 *   S = { X simétrica : λ_min(X) ≥ minEig }   (se recortan los autovalores) y
 *   U = { X simétrica : diag(X) = 1 }          (se pone la diagonal a 1).
 * Al converger, el resultado es la matriz de U∩S más próxima a (A + Aᵀ)/2. Un pulido
 * final (recorte de autovalores + reescalado a diagonal unidad) garantiza que la matriz
 * devuelta es definida positiva con λ_min ≈ minEig aunque se pare antes de converger,
 * de modo que `cholesky(matrix)` no falla (con minEig > ~1e-12).
 *
 * Si A ya es una correlación válida con λ_min ≥ minEig se devuelve una copia
 * (iterations = 0, distance = 0, changed = false). La comprobación admite una holgura de
 * 1e-12 en λ_min (el ruido de redondeo del cálculo espectral), de modo que la función es
 * idempotente: aplicada a una matriz que ella misma ha devuelto, no la toca.
 *
 * Coste: una descomposición espectral (Jacobi) por iteración, ~0,02 ms con n = 6,
 * ~0,5 ms con n = 30 y ~4 ms con n = 60; lo habitual son entre 20 y 200 iteraciones
 * (convergencia lineal), es decir, instantáneo hasta n ≈ 20 y ~0,5 s con n = 60.
 *
 * @param {number[][]} A matriz cuadrada. Se simetriza; su diagonal no influye en la matriz
 *   devuelta (sí en `distance`).
 * @param {{ maxIter?: number, tol?: number, minEig?: number }} [opts]
 *   tol: criterio de parada relativo de Higham sobre iteraciones sucesivas.
 *   minEig: suelo de autovalores en [0, 1). Con 0 el resultado es solo semidefinido
 *   (λ_min ≈ 0 ± 1e-16) y `cholesky` puede devolver null.
 * @returns {{ matrix: number[][], iterations: number, distance: number, maxAbsDiff: number,
 *             converged: boolean, changed: boolean }}
 *   distance = ‖matrix − (A+Aᵀ)/2‖_F; maxAbsDiff = mayor cambio en una entrada;
 *   changed = A no era ya válida (hubo que modificarla, poco o mucho: una correlación
 *   singular como [[1,1],[1,1]] se mueve solo ~1e-8 y aun así changed = true, porque sin
 *   ese cambio `cholesky` falla; quien quiera saber si el cambio es apreciable debe mirar
 *   maxAbsDiff); converged = se alcanzó `tol` en `maxIter` iteraciones o menos (si no,
 *   `matrix` sigue siendo válida y factorizable, pero no la más cercana).
 * @throws Error code 'NOT_SQUARE' | 'NOT_FINITE' | 'ARGUMENT' (minEig fuera de [0, 1))
 */
export function nearestCorr(A, { maxIter = 500, tol = 1e-9, minEig = 1e-8 } = {}) {
  const n = assertSquare(A, 'nearestCorr');
  if (!(minEig >= 0 && minEig < 1)) throw fail('ARGUMENT', 'nearestCorr: minEig debe estar en [0, 1)');
  const a0 = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const v = 0.5 * (A[i][j] + A[j][i]);
      if (!Number.isFinite(v)) throw fail('NOT_FINITE', 'nearestCorr: la matriz contiene valores no finitos');
      a0[i * n + j] = v;
    }
  }
  const toMatrix = (flat) => {
    const M = new Array(n);
    for (let i = 0; i < n; i++) M[i] = Array.from(flat.subarray(i * n, (i + 1) * n));
    return M;
  };
  const finish = (flat, iterations, converged, changed) => {
    // Simetría y diagonal exactas.
    for (let i = 0; i < n; i++) {
      flat[i * n + i] = 1;
      for (let j = 0; j < i; j++) {
        let v = 0.5 * (flat[i * n + j] + flat[j * n + i]);
        if (v > 1) v = 1; else if (v < -1) v = -1;
        flat[i * n + j] = v;
        flat[j * n + i] = v;
      }
    }
    let maxAbsDiff = 0;
    for (let i = 0; i < flat.length; i++) {
      const dlt = Math.abs(flat[i] - a0[i]);
      if (dlt > maxAbsDiff) maxAbsDiff = dlt;
    }
    return {
      matrix: toMatrix(flat),
      iterations,
      distance: frobDiff(flat, a0),
      maxAbsDiff,
      converged,
      changed,
    };
  };
  if (n === 0) return finish(new Float64Array(0), 0, true, false);

  // ¿Ya es válida? Diagonal 1 y autovalores ≥ minEig, con 1e-12 de holgura: es el ruido de
  // redondeo de los autovalores (~n·ε·‖A‖) y hace que la propia salida se reconozca válida.
  let unitDiag = true;
  for (let i = 0; i < n; i++) {
    if (Math.abs(a0[i * n + i] - 1) > 1e-12) { unitDiag = false; break; }
  }
  if (unitDiag) {
    const { d } = jacobiFlat(Float64Array.from(a0), n);
    let lo = Infinity;
    for (let i = 0; i < n; i++) if (d[i] < lo) lo = d[i];
    if (lo >= minEig - 1e-12) return finish(Float64Array.from(a0), 0, true, false);
  }

  const nn = n * n;
  let y = Float64Array.from(a0);
  let yNew = new Float64Array(nn);
  let x = new Float64Array(nn);
  let xOld = new Float64Array(nn);
  const r = new Float64Array(nn);
  const dS = new Float64Array(nn);
  let iterations = 0;
  let converged = false;
  for (let it = 1; it <= maxIter; it++) {
    iterations = it;
    for (let i = 0; i < nn; i++) r[i] = y[i] - dS[i];
    const tmp = xOld; xOld = x; x = tmp;
    clipEigen(r, n, minEig, x);
    for (let i = 0; i < nn; i++) dS[i] = x[i] - r[i];
    yNew.set(x);
    for (let i = 0; i < n; i++) yNew[i * n + i] = 1;
    const nx = frobFlat(x);
    const ny = frobFlat(yNew);
    const relX = it > 1 ? frobDiff(x, xOld) / nx : Infinity;
    const relY = frobDiff(yNew, y) / ny;
    const relXY = frobDiff(yNew, x) / ny;
    const t2 = y; y = yNew; yNew = t2;
    if (Math.max(relX, relY, relXY) <= tol) { converged = true; break; }
  }

  // Pulido: garantiza λ_min ≥ ~minEig con diagonal unidad exacta.
  const polished = new Float64Array(nn);
  const lo = clipEigen(y, n, minEig, polished);
  if (lo < minEig) {
    const s = new Float64Array(n);
    for (let i = 0; i < n; i++) s[i] = 1 / Math.sqrt(polished[i * n + i]);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) polished[i * n + j] *= s[i] * s[j];
    }
    return finish(polished, iterations, converged, true);
  }
  return finish(y, iterations, converged, true);
}

// ─────────────────────────── Mínimos cuadrados ───────────────────────────

/** Producto escalar de a[lo..hi) y b[lo..hi) con cuatro acumuladores. */
function dotRange(a, b, lo, hi) {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let i = lo;
  const end4 = hi - 3;
  for (; i < end4; i += 4) {
    s0 += a[i] * b[i];
    s1 += a[i + 1] * b[i + 1];
    s2 += a[i + 2] * b[i + 2];
    s3 += a[i + 3] * b[i + 3];
  }
  for (; i < hi; i++) s0 += a[i] * b[i];
  return (s0 + s1) + (s2 + s3);
}

function sumRange(a, lo, hi) {
  let s0 = 0;
  let s1 = 0;
  let i = lo;
  const end2 = hi - 1;
  for (; i < end2; i += 2) {
    s0 += a[i];
    s1 += a[i + 1];
  }
  for (; i < hi; i++) s0 += a[i];
  return s0 + s1;
}

/** Residuos y − Σ beta_j·x_j, por bloques de filas para aprovechar la caché. */
function residuals(cols, y, beta, n, k) {
  const r = y.slice();
  const block = 4096;
  for (let lo = 0; lo < n; lo += block) {
    const hi = Math.min(n, lo + block);
    for (let j = 0; j < k; j++) {
      const b = beta[j];
      if (b === 0) continue;
      const x = cols[j];
      for (let i = lo; i < hi; i++) r[i] -= b * x[i];
    }
  }
  return r;
}

/** Norma 1 de una matriz plana k×k. */
function norm1Flat(a, k) {
  let best = 0;
  for (let j = 0; j < k; j++) {
    let s = 0;
    for (let i = 0; i < k; i++) s += Math.abs(a[i * k + j]);
    if (s > best) best = s;
  }
  return best;
}

/** Umbral de κ₁ de la matriz de Gram equilibrada por debajo del cual se acepta la vía rápida. */
const CHOL_COND_MAX = 1e9;

/**
 * Vía rápida: ecuaciones normales sobre columnas equilibradas (norma 1) + Cholesky.
 * Devuelve null si Cholesky falla o el condicionamiento supera el umbral.
 */
function olsCholesky(cols, y, n, k, norms, force) {
  // Gram equilibrada G_ij = x_i·x_j/(s_i s_j) y b_i = x_i·y/s_i, acumuladas por bloques.
  const G = new Float64Array(k * k);
  const b = new Float64Array(k);
  const block = Math.max(128, Math.min(8192, Math.floor(32768 / k)));
  for (let lo = 0; lo < n; lo += block) {
    const hi = Math.min(n, lo + block);
    for (let i = 0; i < k; i++) {
      const xi = cols[i];
      const row = i * k;
      let j = 0;
      // Cuatro columnas por pasada: x_i se lee una sola vez (≈ 1,5× más rápido).
      for (; j + 3 < i; j += 4) {
        const c0 = cols[j];
        const c1 = cols[j + 1];
        const c2 = cols[j + 2];
        const c3 = cols[j + 3];
        let s0 = 0;
        let s1 = 0;
        let s2 = 0;
        let s3 = 0;
        for (let t = lo; t < hi; t++) {
          const v = xi[t];
          s0 += v * c0[t];
          s1 += v * c1[t];
          s2 += v * c2[t];
          s3 += v * c3[t];
        }
        G[row + j] += s0;
        G[row + j + 1] += s1;
        G[row + j + 2] += s2;
        G[row + j + 3] += s3;
      }
      for (; j < i; j++) G[row + j] += dotRange(xi, cols[j], lo, hi);
      b[i] += dotRange(xi, y, lo, hi);
    }
  }
  for (let i = 0; i < k; i++) {
    b[i] /= norms[i];
    G[i * k + i] = 1;
    for (let j = 0; j < i; j++) {
      const g = G[i * k + j] / (norms[i] * norms[j]);
      G[i * k + j] = g;
      G[j * k + i] = g;
    }
  }
  // Cholesky G = L·Lᵀ (plano).
  const L = new Float64Array(k * k);
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < i; j++) {
      let s = G[i * k + j];
      for (let m = 0; m < j; m++) s -= L[i * k + m] * L[j * k + m];
      L[i * k + j] = s / L[j * k + j];
    }
    let d = 1;
    for (let m = 0; m < i; m++) d -= L[i * k + m] * L[i * k + m];
    if (!(d > k * EPS)) return null;
    L[i * k + i] = Math.sqrt(d);
  }
  // Inversa de L y G⁻¹ = L⁻ᵀ·L⁻¹.
  const Li = new Float64Array(k * k);
  for (let j = 0; j < k; j++) {
    Li[j * k + j] = 1 / L[j * k + j];
    for (let i = j + 1; i < k; i++) {
      let s = 0;
      for (let m = j; m < i; m++) s -= L[i * k + m] * Li[m * k + j];
      Li[i * k + j] = s / L[i * k + i];
    }
  }
  const Ginv = new Float64Array(k * k);
  for (let i = 0; i < k; i++) {
    for (let j = 0; j <= i; j++) {
      let s = 0;
      for (let m = i; m < k; m++) s += Li[m * k + i] * Li[m * k + j];
      Ginv[i * k + j] = s;
      Ginv[j * k + i] = s;
    }
  }
  const cond1 = norm1Flat(G, k) * norm1Flat(Ginv, k);
  if (!Number.isFinite(cond1) || (!force && cond1 > CHOL_COND_MAX)) return null;

  const solveG = (rhs) => {
    const w = new Float64Array(k);
    for (let i = 0; i < k; i++) {
      let s = rhs[i];
      for (let m = 0; m < i; m++) s -= L[i * k + m] * w[m];
      w[i] = s / L[i * k + i];
    }
    for (let i = k - 1; i >= 0; i--) {
      let s = w[i];
      for (let m = i + 1; m < k; m++) s -= L[m * k + i] * w[m];
      w[i] = s / L[i * k + i];
    }
    return w;
  };
  const bs = solveG(b);
  const beta = new Array(k);
  for (let j = 0; j < k; j++) beta[j] = bs[j] / norms[j];
  let resid = residuals(cols, y, beta, n, k);
  // Refinamiento (ecuaciones seminormales corregidas): δ = G⁻¹·Xᵀr con r calculado
  // directamente de los datos. Recupera las cifras que pierde el producto XᵀX.
  if (cond1 > 100) {
    const g = new Float64Array(k);
    for (let i = 0; i < k; i++) g[i] = dotRange(cols[i], resid, 0, n) / norms[i];
    const dlt = solveG(g);
    for (let j = 0; j < k; j++) beta[j] += dlt[j] / norms[j];
    resid = residuals(cols, y, beta, n, k);
  }
  return { beta, resid, Ginv, cond: Math.sqrt(cond1), tri: L, triLower: true };
}

/**
 * Vía robusta: QR de Householder sobre una copia de las columnas.
 * Lanza 'RANK_DEFICIENT' si |R_jj| ≤ rankTol·‖x_j‖.
 */
function olsQR(columns, y, n, k, norms, rankTol) {
  const W = new Array(k);
  for (let j = 0; j < k; j++) W[j] = columns[j].slice();
  const yw = y.slice();
  const Rd = new Float64Array(k);
  for (let j = 0; j < k; j++) {
    const v = W[j];
    const normx = Math.sqrt(dotRange(v, v, j, n));
    if (!(normx > rankTol * norms[j])) {
      throw fail('RANK_DEFICIENT',
        `ols: diseño de rango deficiente; la columna ${j} es combinación lineal de las anteriores`);
    }
    const xjj = v[j];
    const alpha = xjj > 0 ? -normx : normx;
    v[j] = xjj - alpha;
    const hb = 1 / (normx * (normx + Math.abs(xjj)));
    Rd[j] = alpha;
    for (let c = j + 1; c <= k; c++) {
      const w = c < k ? W[c] : yw;
      const s = hb * dotRange(v, w, j, n);
      if (s !== 0) for (let i = j; i < n; i++) w[i] -= s * v[i];
    }
  }
  // R equilibrada (columnas divididas por su norma) en plano, triangular superior.
  const R = new Float64Array(k * k);
  for (let j = 0; j < k; j++) {
    R[j * k + j] = Rd[j] / norms[j];
    for (let c = j + 1; c < k; c++) R[j * k + c] = W[c][j] / norms[c];
  }
  // beta equilibrada: R·bs = (Qᵀy)[0..k)
  const bs = new Float64Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let s = yw[i];
    for (let m = i + 1; m < k; m++) s -= R[i * k + m] * bs[m];
    bs[i] = s / R[i * k + i];
  }
  const beta = new Array(k);
  for (let j = 0; j < k; j++) beta[j] = bs[j] / norms[j];
  const resid = residuals(columns, y, beta, n, k);
  // R⁻¹ (triangular superior) y G⁻¹ = R⁻¹·R⁻ᵀ.
  const Ri = new Float64Array(k * k);
  for (let j = k - 1; j >= 0; j--) {
    Ri[j * k + j] = 1 / R[j * k + j];
    for (let i = j - 1; i >= 0; i--) {
      let s = 0;
      for (let m = i + 1; m <= j; m++) s -= R[i * k + m] * Ri[m * k + j];
      Ri[i * k + j] = s / R[i * k + i];
    }
  }
  const Ginv = new Float64Array(k * k);
  for (let i = 0; i < k; i++) {
    for (let j = 0; j <= i; j++) {
      let s = 0;
      for (let m = i; m < k; m++) s += Ri[i * k + m] * Ri[j * k + m];
      Ginv[i * k + j] = s;
      Ginv[j * k + i] = s;
    }
  }
  const cond = norm1Flat(R, k) * norm1Flat(Ri, k);
  return { beta, resid, Ginv, cond, tri: R, triLower: false };
}

/**
 * Mínimos cuadrados ordinarios: y = Σ_j beta[j]·columns[j] + resid.
 *
 * Cómo se resuelve (method = 'auto'):
 *  1. Se equilibran las columnas (norma 1) y se acumula XᵀX en una pasada por bloques.
 *     Si la matriz de Gram equilibrada tiene κ₁ ≤ 1e9 (κ del diseño ≲ 3e4) se resuelve por
 *     Cholesky y se aplica un paso de refinamiento con Xᵀ(y − Xβ) calculado sobre los
 *     datos (ecuaciones seminormales corregidas). Medido contra soluciones racionales
 *     exactas, da el mismo error que QR hasta κ₁(G) ~ 1e10. Es la vía rápida:
 *     n = 100 000 × k = 40 en ~0,1 s.
 *  2. Si no (diseño mal condicionado o Cholesky falla) se usa QR de Householder sobre una
 *     copia de las columnas, estable aunque κ sea grande. Se declara rango deficiente
 *     cuando |R_jj| ≤ rankTol·‖x_j‖: la parte de la columna j ortogonal a las anteriores
 *     es despreciable (colinealidad exacta: columnas repetidas, trampa de las ficticias…).
 *  `method: 'qr'` o `'chol'` fuerza una vía (sobre todo para pruebas).
 *
 * @param {Float64Array[]} columns regresores, todos de longitud n (la constante, si la
 *   hay, es una columna de unos que añade quien llama)
 * @param {Float64Array} y variable dependiente, longitud n ≥ k
 * @param {{ method?: 'auto'|'qr'|'chol', rankTol?: number }} [opts]
 * @returns {{
 *   beta: number[], stderr: number[], tstat: number[], resid: Float64Array,
 *   sigma2: number, r2: number, adjR2: number, rss: number, tss: number,
 *   nObs: number, nParams: number, dfResid: number, XtXinv: number[][],
 *   logLik: number, aic: number, bic: number, hasConst: boolean, cond: number,
 *   method: 'chol'|'qr' }}
 *   · sigma2 = rss/(n−k) (NaN si n = k); stderr = √(sigma2·diag(XtXinv)); tstat = beta/stderr.
 *   · hasConst: la constante está en el espacio de columnas (columna de unos o juego
 *     completo de ficticias). Como statsmodels: r2 = 1 − rss/tss con tss centrada si
 *     hasConst y sin centrar si no; adjR2 = 1 − (n − hasConst)/(n−k)·(1 − r2).
 *     Criterio numérico: ‖1 − P·1‖² ≤ 1e-10·n (P = proyector sobre las columnas), o una
 *     columna constante no nula. Es algo más laxo que la prueba de rango de statsmodels:
 *     solo difiere si el vector de unos queda a menos de ~1e-5 (seno del ángulo) del
 *     espacio de columnas sin estar en él.
 *   · logLik gaussiana concentrada = −n/2·(ln 2π + ln(rss/n) + 1); aic = −2·logLik + 2k;
 *     bic = −2·logLik + k·ln n (k = nº de columnas; σ² no cuenta, como statsmodels).
 *   · cond: estimación (norma 1) del número de condición del diseño equilibrado; por
 *     encima de ~1e6 los coeficientes pierden cifras significativas.
 * @throws Error code 'RANK_DEFICIENT' | 'TOO_FEW_OBS' | 'DIMENSION' | 'NOT_FINITE'
 */
export function ols(columns, y, { method = 'auto', rankTol = 1e-10 } = {}) {
  const k = columns.length;
  const n = y.length;
  if (k === 0) throw fail('DIMENSION', 'ols: hace falta al menos un regresor');
  const cols = new Array(k);
  for (let j = 0; j < k; j++) {
    if (columns[j].length !== n) throw fail('DIMENSION', `ols: la columna ${j} no tiene la longitud de y`);
    cols[j] = columns[j] instanceof Float64Array ? columns[j] : Float64Array.from(columns[j]);
  }
  const yv = y instanceof Float64Array ? y : Float64Array.from(y);
  if (n < k) throw fail('TOO_FEW_OBS', `ols: hay menos observaciones (${n}) que parámetros (${k})`);

  const norms = new Float64Array(k);
  const colSums = new Float64Array(k);
  for (let j = 0; j < k; j++) {
    const s = Math.sqrt(dotRange(cols[j], cols[j], 0, n));
    if (!Number.isFinite(s)) throw fail('NOT_FINITE', `ols: la columna ${j} contiene valores no finitos`);
    if (s === 0) throw fail('RANK_DEFICIENT', `ols: diseño de rango deficiente; la columna ${j} es nula`);
    norms[j] = s;
    colSums[j] = sumRange(cols[j], 0, n);
  }
  const ySum = sumRange(yv, 0, n);
  const yy = dotRange(yv, yv, 0, n);
  if (!Number.isFinite(yy)) throw fail('NOT_FINITE', 'ols: y contiene valores no finitos');

  let fit = null;
  let used = 'chol';
  if (method !== 'qr') {
    fit = olsCholesky(cols, yv, n, k, norms, method === 'chol');
    if (!fit && method === 'chol') {
      throw fail('RANK_DEFICIENT', 'ols: diseño de rango deficiente o demasiado mal condicionado para Cholesky');
    }
  }
  if (!fit) {
    fit = olsQR(cols, yv, n, k, norms, rankTol);
    used = 'qr';
  }
  const { beta, resid, Ginv } = fit;

  const rss = dotRange(resid, resid, 0, n);
  const dfResid = n - k;
  const sigma2 = dfResid > 0 ? rss / dfResid : NaN;

  const XtXinv = new Array(k);
  const stderr = new Array(k);
  const tstat = new Array(k);
  for (let i = 0; i < k; i++) {
    const row = new Array(k);
    for (let j = 0; j < k; j++) row[j] = Ginv[i * k + j] / (norms[i] * norms[j]);
    XtXinv[i] = row;
    stderr[i] = Math.sqrt(sigma2 * row[i]);
    tstat[i] = beta[i] / stderr[i];
  }

  // ¿Está la constante en el espacio de columnas? ‖P·1‖² = cᵀ(XᵀX)⁻¹c con c = Xᵀ1,
  // calculado con el factor triangular: ‖T⁻ᵀc‖² (T = R, o Lᵀ en la vía de Cholesky).
  const w = new Float64Array(k);
  const T = fit.tri;
  for (let i = 0; i < k; i++) {
    let s = colSums[i] / norms[i];
    for (let m = 0; m < i; m++) s -= (fit.triLower ? T[i * k + m] : T[m * k + i]) * w[m];
    w[i] = s / T[i * k + i];
  }
  let proj = 0;
  for (let i = 0; i < k; i++) proj += w[i] * w[i];
  let hasConst = Math.abs(n - proj) <= 1e-10 * n;
  // Con diseños mal condicionados la proyección pierde precisión: una columna constante
  // no nula se reconoce además de forma exacta (igualdad en Cauchy-Schwarz + comprobación).
  for (let j = 0; j < k && !hasConst; j++) {
    const q = n * norms[j] * norms[j];
    if (Math.abs(colSums[j] * colSums[j] - q) > 1e-9 * q) continue;
    const c = cols[j];
    const c0 = c[0];
    let same = c0 !== 0;
    for (let i = 1; same && i < n; i++) same = c[i] === c0;
    hasConst = same;
  }

  const yMean = ySum / n;
  let tssC = 0;
  for (let i = 0; i < n; i++) {
    const dlt = yv[i] - yMean;
    tssC += dlt * dlt;
  }
  const tss = hasConst ? tssC : yy;
  const r2 = 1 - rss / tss;
  const adjR2 = dfResid > 0 ? 1 - ((n - (hasConst ? 1 : 0)) / dfResid) * (1 - r2) : NaN;
  const logLik = -0.5 * n * (Math.log(2 * Math.PI) + Math.log(rss / n) + 1);
  const aic = -2 * logLik + 2 * k;
  const bic = -2 * logLik + k * Math.log(n);

  return {
    beta, stderr, tstat, resid, sigma2, r2, adjR2, rss, tss,
    nObs: n, nParams: k, dfResid, XtXinv, logLik, aic, bic,
    hasConst, cond: fit.cond, method: used,
  };
}
