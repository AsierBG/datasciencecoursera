/**
 * core/optim.js — optimización numérica sin dependencias (motor puro, determinista).
 *
 * API pública (firmas exactas)
 * ────────────────────────────
 *   minimize(f, x0, { bounds?, method = 'auto', maxIter?, tol = 1e-8 })
 *       → { x, fx, iterations, evaluations, converged, message, method }
 *     · f: (x: number[]) => number.  Recibe SIEMPRE los parámetros en escala natural
 *       (un array nuevo en cada llamada) y `x` del resultado también está en escala natural.
 *     · bounds: array de la longitud de x0; cada entrada es `null`/`undefined` (libre) o
 *       `[lo, hi]`, donde lo/hi pueden ser `null`, `undefined` o ±Infinity (sin cota por
 *       ese lado).  `[v, v]` deja el parámetro FIJO en v.  Las cotas se tratan dentro con
 *       cambios de variable suaves (logit si hay dos cotas, log si hay una), de modo que f
 *       nunca se evalúa fuera de [lo, hi].  Si el óptimo está en una cota, el resultado se
 *       ajusta exactamente a ella cuando f no empeora al hacerlo.
 *     · method: 'auto' = BFGS (gradiente numérico) → pulido Nelder–Mead → BFGS otra vez
 *       si el pulido encontró mejora (hasta 4 rondas); 'bfgs' = solo BFGS; 'nm' =
 *       Nelder–Mead con reinicios.  'auto' es lo recomendado para verosimilitudes
 *       (GARCH, t, saltos…): no exige que f sea finita en todo el dominio.
 *     · maxIter: tope de iteraciones POR ETAPA (por defecto 200·n en BFGS y 400·n en NM).
 *     · tol: tolerancia única; NM usa tolX = tol y tolF = tol/100, BFGS gradTol = 100·tol.
 *     · NaN, ±Infinity o un valor no numérico devuelto por f se tratan como +Infinity
 *       (punto no admisible).  Si f no es finita en x0, 'auto' y 'nm' buscan alrededor.
 *     · converged = la última etapa terminó por tolerancia (no por agotar iteraciones).
 *
 *   multiStart(f, starts, opts) → el mejor resultado de `minimize(f, start, opts)` sobre
 *       todos los puntos de `starts` (number[][]), con dos campos más:
 *       `start` (índice del arranque ganador) y `runs` (todos los resultados, en orden).
 *
 *   nelderMead(f, x0, { maxIter = 400·n, tolX = 1e-8, tolF = 1e-10, initialStep = 0.05, maxEval? })
 *       → { x, fx, iterations, evaluations, converged, message }
 *     · Sin cotas. Coeficientes adaptativos de Gao y Han (2012).
 *     · initialStep: número (paso relativo: h_i = initialStep·max(|x0_i|, 1)) o array de
 *       pasos absolutos por coordenada.
 *     · Para si la dispersión del símplex en x ≤ tolX·max(1, |x|) Y en f ≤ tolF·max(1, |f|).
 *
 *   bfgs(f, x0, { maxIter = 200·n, gradTol = 1e-6, grad?, maxEval? })
 *       → { x, fx, iterations, evaluations, converged, message, gradNorm }
 *     · Sin cotas. grad: (x) => number[] opcional; por defecto diferencias centrales.
 *     · Búsqueda lineal de Armijo con interpolación cuadrática/cúbica, retroceso ante
 *       valores no finitos y expansión del paso cuando la función aún baja casi linealmente.
 *     · Converge cuando ‖g‖∞ ≤ gradTol·max(1, |f|).
 *
 *   numGradient(f, x, { h?, scale? } = {}) → number[]
 *       Diferencias centrales, h_i = ε^(1/3)·max(|x_i|, 0.01).  `h` (número o array) fija
 *       pasos absolutos; `scale` (array) sustituye a max(|x_i|, 0.01).  Si f no es finita
 *       a un lado usa la diferencia lateral; si no lo es a ninguno, NaN.
 *   numHessian(f, x, { h?, scale? } = {}) → number[][]  (simétrica)
 *       Diferencias centrales de segundo orden, h_i = ε^(1/4)·max(|x_i|, 0.01); 2n²+1
 *       evaluaciones.  Si f no es finita en x ± h_i, reduce h_i (÷4, hasta 12 veces).
 *       Para parámetros que valen casi 0 pero cuya escala natural es otra, pasa `scale`.
 *
 *   brentMin(f, a, b, tol = 1e-8, maxIter = 200) → { x, fx, iterations, evaluations, converged }
 *       Mínimo de una función de una variable en [a, b] (Brent: sección áurea + parábolas).
 *   brentRoot(f, a, b, tol = 1e-12, maxIter = 200) → number
 *       Raíz de f en [a, b] (Brent).  Lanza Error si f(a) y f(b) tienen el mismo signo.
 *
 * Notas
 *   · En nelderMead y bfgs, f recibe un búfer interno: no debe modificarlo ni guardarlo.
 *   · `x` de los resultados es siempre un Array nuevo.
 *   · Nada de esto usa azar: mismo problema → mismo resultado.
 */

const EPS = 2.220446049250313e-16;
const CBRT_EPS = Math.cbrt(EPS);            // ≈ 6.06e-6
const QRT_EPS = Math.sqrt(Math.sqrt(EPS));  // ≈ 1.22e-4
const SQRT_EPS = Math.sqrt(EPS);
const SCALE_FLOOR = 1e-2;

function finiteOrInf(v) {
  return (typeof v === 'number' && v - v === 0) ? v : Infinity;
}

// ───────────────────────── derivadas numéricas ─────────────────────────

function stepFor(xi, i, rel, opts) {
  if (opts) {
    const h = opts.h;
    if (typeof h === 'number') return h;
    if (h && h[i] > 0) return h[i];
    if (opts.scale && opts.scale[i] > 0) return rel * opts.scale[i];
  }
  const a = Math.abs(xi);
  return rel * (a > SCALE_FLOOR ? a : SCALE_FLOOR);
}

/**
 * Gradiente por diferencias centrales escrito en `out`.  `fw` ya devuelve +Infinity en
 * los puntos no admisibles; `x` se modifica temporalmente y se restaura.
 */
function gradInto(fw, x, fx, out, opts) {
  const n = x.length;
  for (let i = 0; i < n; i++) {
    const xi = x[i];
    const h = stepFor(xi, i, CBRT_EPS, opts);
    const xp = xi + h;
    const xm = xi - h;
    x[i] = xp;
    const fp = fw(x);
    x[i] = xm;
    const fm = fw(x);
    x[i] = xi;
    if (fp < Infinity && fm < Infinity) out[i] = (fp - fm) / (xp - xm);
    else if (fp < Infinity && fx < Infinity) out[i] = (fp - fx) / (xp - xi);
    else if (fm < Infinity && fx < Infinity) out[i] = (fx - fm) / (xi - xm);
    else out[i] = NaN;
  }
  return out;
}

/** Gradiente numérico (diferencias centrales). Ver cabecera. */
export function numGradient(f, x, opts = {}) {
  const n = x.length;
  const xw = Array.from(x);
  const fw = (z) => finiteOrInf(f(z));
  const out = new Array(n);
  // f(x) solo hace falta si hay que recurrir a una diferencia lateral
  let fx = NaN;
  let fxKnown = false;
  for (let i = 0; i < n; i++) {
    const xi = xw[i];
    const h = stepFor(xi, i, CBRT_EPS, opts);
    const xp = xi + h;
    const xm = xi - h;
    xw[i] = xp;
    const fp = fw(xw);
    xw[i] = xm;
    const fm = fw(xw);
    xw[i] = xi;
    if (fp < Infinity && fm < Infinity) { out[i] = (fp - fm) / (xp - xm); continue; }
    if (!fxKnown) { fx = fw(xw); fxKnown = true; }
    if (fp < Infinity && fx < Infinity) out[i] = (fp - fx) / (xp - xi);
    else if (fm < Infinity && fx < Infinity) out[i] = (fx - fm) / (xi - xm);
    else out[i] = NaN;
  }
  return out;
}

/** Hessiana numérica (diferencias centrales de segundo orden). Ver cabecera. */
export function numHessian(f, x, opts = {}) {
  const n = x.length;
  const xw = Array.from(x);
  const fw = (z) => finiteOrInf(f(z));
  const f0 = fw(xw);
  const H = new Array(n);
  for (let i = 0; i < n; i++) H[i] = new Array(n).fill(NaN);
  if (!(f0 < Infinity)) return H;
  const h = new Float64Array(n);
  const fp = new Float64Array(n);
  const fm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const xi = xw[i];
    let hi = stepFor(xi, i, QRT_EPS, opts);
    let a = Infinity;
    let b = Infinity;
    for (let k = 0; k < 13; k++) {
      xw[i] = xi + hi; a = fw(xw);
      xw[i] = xi - hi; b = fw(xw);
      if (a < Infinity && b < Infinity) break;
      hi *= 0.25;
    }
    xw[i] = xi;
    h[i] = hi; fp[i] = a; fm[i] = b;
    H[i][i] = (a < Infinity && b < Infinity) ? ((a - f0) + (b - f0)) / (hi * hi) : NaN;
  }
  for (let i = 0; i < n; i++) {
    const xi = xw[i];
    for (let j = i + 1; j < n; j++) {
      const xj = xw[j];
      xw[i] = xi + h[i]; xw[j] = xj + h[j]; const fpp = fw(xw);
      xw[j] = xj - h[j]; const fpm = fw(xw);
      xw[i] = xi - h[i]; const fmm = fw(xw);
      xw[j] = xj + h[j]; const fmp = fw(xw);
      xw[i] = xi; xw[j] = xj;
      let v;
      if (fpp < Infinity && fpm < Infinity && fmm < Infinity && fmp < Infinity) {
        v = ((fpp - fpm) - (fmp - fmm)) / (4 * h[i] * h[j]);
      } else if (fpp < Infinity && fp[i] < Infinity && fp[j] < Infinity) {
        // esquina (+,+) admisible: fórmula lateral de segundo orden con los ya calculados
        v = (fpp - fp[i] - fp[j] + f0) / (h[i] * h[j]);
      } else if (fmm < Infinity && fm[i] < Infinity && fm[j] < Infinity) {
        v = (fmm - fm[i] - fm[j] + f0) / (h[i] * h[j]);
      } else v = NaN;
      H[i][j] = v;
      H[j][i] = v;
    }
  }
  return H;
}

// ───────────────────────── Nelder–Mead ─────────────────────────

/** Símplex de Nelder–Mead con coeficientes adaptativos. Ver cabecera. */
export function nelderMead(f, x0, opts = {}) {
  const n = x0.length;
  const maxIter = opts.maxIter ?? 400 * n;
  const maxEval = opts.maxEval ?? Infinity;
  const tolX = opts.tolX ?? 1e-8;
  const tolF = opts.tolF ?? 1e-10;
  const step = opts.initialStep ?? 0.05;
  let evals = 0;
  const fw = (z) => { evals++; return finiteOrInf(f(z)); };

  if (n === 0) {
    const v = fw([]);
    return { x: [], fx: v, iterations: 0, evaluations: evals, converged: v < Infinity, message: 'Sin parámetros libres.' };
  }

  // Coeficientes (Gao y Han, 2012): iguales a los clásicos para n ≤ 2.
  const alpha = 1;
  const beta = n > 2 ? 1 + 2 / n : 2;
  const gamma = n > 2 ? 0.75 - 1 / (2 * n) : 0.5;
  const delta = n > 2 ? 1 - 1 / n : 0.5;

  const S = new Array(n + 1);
  const fv = new Float64Array(n + 1);
  for (let k = 0; k <= n; k++) {
    const v = new Array(n);
    for (let i = 0; i < n; i++) v[i] = +x0[i];
    if (k > 0) {
      const i = k - 1;
      const hi = typeof step === 'number'
        ? step * Math.max(Math.abs(v[i]), 1)
        : (step[i] !== 0 && step[i] === step[i] ? step[i] : 0.05 * Math.max(Math.abs(v[i]), 1));
      v[i] += hi;
    }
    S[k] = v;
    fv[k] = fw(v);
  }
  // Si algún vértice no es admisible, prueba el paso contrario y pasos más cortos.
  for (let k = 1; k <= n; k++) {
    if (fv[k] < Infinity) continue;
    const i = k - 1;
    const base = +x0[i];
    let hi = S[k][i] - base;
    for (let t = 0; t < 6 && !(fv[k] < Infinity); t++) {
      hi = t % 2 === 0 ? -hi : -hi * 0.25;
      S[k][i] = base + hi;
      fv[k] = fw(S[k]);
    }
  }

  const xc = new Array(n).fill(0);
  let xr = new Array(n).fill(0);
  let xe = new Array(n).fill(0);
  let iterations = 0;
  let converged = false;
  let message = '';

  const sortSimplex = () => {
    // inserción: n pequeño y casi ordenado
    for (let i = 1; i <= n; i++) {
      const fi = fv[i];
      const si = S[i];
      let j = i - 1;
      while (j >= 0 && fv[j] > fi) { fv[j + 1] = fv[j]; S[j + 1] = S[j]; j--; }
      fv[j + 1] = fi;
      S[j + 1] = si;
    }
  };

  sortSimplex();
  if (!(fv[0] < Infinity)) {
    return {
      x: Array.from(x0, Number), fx: Infinity, iterations: 0, evaluations: evals, converged: false,
      message: 'La función no es finita ni en el punto inicial ni a su alrededor.',
    };
  }

  for (;;) {
    // criterio de parada
    const best = S[0];
    let dx = 0;
    for (let k = 1; k <= n; k++) {
      const v = S[k];
      for (let i = 0; i < n; i++) {
        const d = Math.abs(v[i] - best[i]) / Math.max(1, Math.abs(best[i]));
        if (d > dx) dx = d;
      }
    }
    const df = fv[n] - fv[0];
    if (dx <= tolX && df <= tolF * Math.max(1, Math.abs(fv[0]))) {
      converged = true;
      message = 'Símplex contraído dentro de la tolerancia.';
      break;
    }
    if (iterations >= maxIter) { message = 'Se alcanzó el máximo de iteraciones.'; break; }
    if (evals >= maxEval) { message = 'Se alcanzó el máximo de evaluaciones.'; break; }
    iterations++;

    // centroide de los n mejores
    for (let i = 0; i < n; i++) xc[i] = 0;
    for (let k = 0; k < n; k++) {
      const v = S[k];
      for (let i = 0; i < n; i++) xc[i] += v[i];
    }
    for (let i = 0; i < n; i++) xc[i] /= n;

    const worst = S[n];
    for (let i = 0; i < n; i++) xr[i] = xc[i] + alpha * (xc[i] - worst[i]);
    const fr = fw(xr);

    if (fr < fv[0]) {
      for (let i = 0; i < n; i++) xe[i] = xc[i] + beta * (xr[i] - xc[i]);
      const fe = fw(xe);
      if (fe < fr) { S[n] = xe; xe = worst; fv[n] = fe; } else { S[n] = xr; xr = worst; fv[n] = fr; }
    } else if (fr < fv[n - 1]) {
      S[n] = xr; xr = worst; fv[n] = fr;
    } else {
      let accepted = false;
      if (fr < fv[n]) {
        // contracción exterior
        for (let i = 0; i < n; i++) xe[i] = xc[i] + gamma * (xr[i] - xc[i]);
        const fo = fw(xe);
        if (fo <= fr) { S[n] = xe; xe = worst; fv[n] = fo; accepted = true; }
      } else {
        // contracción interior
        for (let i = 0; i < n; i++) xe[i] = xc[i] - gamma * (xc[i] - worst[i]);
        const fi = fw(xe);
        if (fi < fv[n]) { S[n] = xe; xe = worst; fv[n] = fi; accepted = true; }
      }
      if (!accepted) {
        // encogimiento hacia el mejor
        for (let k = 1; k <= n; k++) {
          const v = S[k];
          for (let i = 0; i < n; i++) v[i] = best[i] + delta * (v[i] - best[i]);
          fv[k] = fw(v);
        }
      }
    }
    sortSimplex();
  }

  return { x: S[0].slice(), fx: fv[0], iterations, evaluations: evals, converged, message };
}

// ───────────────────────── BFGS ─────────────────────────

/** Cuasi-Newton BFGS con gradiente numérico por defecto. Ver cabecera. */
export function bfgs(f, x0, opts = {}) {
  const n = x0.length;
  const maxIter = opts.maxIter ?? 200 * n;
  const maxEval = opts.maxEval ?? Infinity;
  const gradTol = opts.gradTol ?? 1e-6;
  const userGrad = typeof opts.grad === 'function' ? opts.grad : null;
  let evals = 0;
  const fw = (z) => { evals++; return finiteOrInf(f(z)); };

  let x = Array.from(x0, Number);
  let fx = fw(x);
  if (n === 0 || !(fx < Infinity)) {
    return {
      x, fx, iterations: 0, evaluations: evals, converged: n === 0 && fx < Infinity, gradNorm: NaN,
      message: n === 0 ? 'Sin parámetros libres.' : 'La función no es finita en el punto inicial.',
    };
  }

  const computeGrad = (pt, fpt, out) => {
    if (userGrad) {
      const g = userGrad(pt);
      for (let i = 0; i < n; i++) out[i] = finiteOrInf(g[i]) === Infinity ? 0 : g[i];
    } else {
      gradInto(fw, pt, fpt, out, null);
      for (let i = 0; i < n; i++) if (out[i] !== out[i]) out[i] = 0;
    }
    return out;
  };

  let g = new Array(n).fill(0);
  let gNew = new Array(n).fill(0);
  let xNew = new Array(n).fill(0);
  const d = new Array(n).fill(0);
  const s = new Array(n).fill(0);
  const y = new Array(n).fill(0);
  const Hy = new Array(n).fill(0);
  const H = new Float64Array(n * n);
  const resetH = () => { H.fill(0); for (let i = 0; i < n; i++) H[i * n + i] = 1; };
  resetH();
  let hIsIdentity = true;
  let firstUpdate = true;

  computeGrad(x, fx, g);
  let iterations = 0;
  let converged = false;
  let message = '';
  let gnorm = 0;
  let stall = 0;

  for (;;) {
    gnorm = 0;
    for (let i = 0; i < n; i++) { const a = Math.abs(g[i]); if (a > gnorm) gnorm = a; }
    if (gnorm <= gradTol * Math.max(1, Math.abs(fx))) {
      converged = true;
      message = 'Gradiente dentro de la tolerancia.';
      break;
    }
    if (iterations >= maxIter) { message = 'Se alcanzó el máximo de iteraciones.'; break; }
    if (evals >= maxEval) { message = 'Se alcanzó el máximo de evaluaciones.'; break; }
    iterations++;

    // dirección de descenso d = −H·g
    let slope = 0;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      const row = i * n;
      for (let j = 0; j < n; j++) acc -= H[row + j] * g[j];
      d[i] = acc;
      slope += acc * g[i];
    }
    if (!(slope < 0) || slope - slope !== 0) {
      resetH(); hIsIdentity = true; firstUpdate = true;
      slope = 0;
      for (let i = 0; i < n; i++) { d[i] = -g[i]; slope -= g[i] * g[i]; }
    }

    // ── búsqueda lineal ──
    let alpha = 1;
    if (hIsIdentity) {
      let g1 = 0;
      for (let i = 0; i < n; i++) g1 += Math.abs(g[i]);
      alpha = Math.min(1, 1 / g1);
    }
    let fNew = Infinity;
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      let aPrev = 0;
      let fPrev = 0;
      let havePrev = false;
      let backtracked = false;
      for (let k = 0; k < 60; k++) {
        for (let i = 0; i < n; i++) xNew[i] = x[i] + alpha * d[i];
        const ft = fw(xNew);
        if (ft <= fx + 1e-4 * alpha * slope) { fNew = ft; ok = true; break; }
        backtracked = true;
        let aNext;
        if (!(ft < Infinity)) {
          aNext = 0.2 * alpha;
          havePrev = false;
        } else if (!havePrev) {
          aNext = -slope * alpha * alpha / (2 * (ft - fx - slope * alpha));
        } else {
          const r1 = ft - fx - slope * alpha;
          const r2 = fPrev - fx - slope * aPrev;
          const den = alpha - aPrev;
          const a = (r1 / (alpha * alpha) - r2 / (aPrev * aPrev)) / den;
          const b = (-aPrev * r1 / (alpha * alpha) + alpha * r2 / (aPrev * aPrev)) / den;
          if (a === 0) aNext = -slope / (2 * b);
          else {
            const disc = b * b - 3 * a * slope;
            aNext = disc < 0 ? 0.5 * alpha : (-b + Math.sqrt(disc)) / (3 * a);
          }
        }
        if (ft < Infinity) { aPrev = alpha; fPrev = ft; havePrev = true; }
        if (!(aNext >= 0.1 * alpha)) aNext = 0.1 * alpha;
        if (!(aNext <= 0.5 * alpha)) aNext = 0.5 * alpha;
        alpha = aNext;
        let rel = 0;
        for (let i = 0; i < n; i++) {
          const r = Math.abs(alpha * d[i]) / Math.max(1, Math.abs(x[i]));
          if (r > rel) rel = r;
        }
        if (rel < 4 * EPS) break;
      }
      if (ok && !backtracked) {
        // Expansión: si la bajada real es casi la lineal prevista, el paso se queda corto.
        let grow = 0;
        while (grow < 12 && fNew <= fx + 0.7 * alpha * slope) {
          const a2 = 2 * alpha;
          for (let i = 0; i < n; i++) gNew[i] = x[i] + a2 * d[i];
          const f2 = fw(gNew);
          if (!(f2 < fNew)) break;
          alpha = a2; fNew = f2;
          const t = xNew; xNew = gNew; gNew = t;
          grow++;
        }
      }
      if (!ok) {
        if (hIsIdentity) break;
        // segundo intento por máximo descenso
        resetH(); hIsIdentity = true; firstUpdate = true;
        slope = 0;
        let g1 = 0;
        for (let i = 0; i < n; i++) { d[i] = -g[i]; slope -= g[i] * g[i]; g1 += Math.abs(g[i]); }
        alpha = Math.min(1, 1 / g1);
      }
    }
    if (!ok) {
      message = 'La búsqueda lineal no encontró descenso (posible óptimo con gradiente ruidoso).';
      break;
    }

    computeGrad(xNew, fNew, gNew);
    let ys = 0;
    let yy = 0;
    let ss = 0;
    let relStep = 0;
    for (let i = 0; i < n; i++) {
      s[i] = xNew[i] - x[i];
      y[i] = gNew[i] - g[i];
      ys += y[i] * s[i];
      yy += y[i] * y[i];
      ss += s[i] * s[i];
      const r = Math.abs(s[i]) / Math.max(1, Math.abs(x[i]));
      if (r > relStep) relStep = r;
    }
    const decrease = fx - fNew;

    if (ys > 1e-10 * Math.sqrt(yy * ss) && ys > 0) {
      if (firstUpdate) {
        const sc = ys / yy;
        H.fill(0);
        for (let i = 0; i < n; i++) H[i * n + i] = sc;
        firstUpdate = false;
      }
      let yHy = 0;
      for (let i = 0; i < n; i++) {
        let acc = 0;
        const row = i * n;
        for (let j = 0; j < n; j++) acc += H[row + j] * y[j];
        Hy[i] = acc;
        yHy += acc * y[i];
      }
      const rho = 1 / ys;
      const c = (1 + yHy * rho) * rho;
      for (let i = 0; i < n; i++) {
        const row = i * n;
        for (let j = 0; j < n; j++) {
          H[row + j] += c * s[i] * s[j] - rho * (s[i] * Hy[j] + Hy[i] * s[j]);
        }
      }
      hIsIdentity = false;
    }

    // avanzar
    let t = x; x = xNew; xNew = t;
    t = g; g = gNew; gNew = t;
    fx = fNew;

    // estancamiento: pasos y descensos despreciables varias veces seguidas
    if (decrease <= 1e-15 * Math.max(1, Math.abs(fx)) && relStep <= 1e-11) {
      if (++stall >= 2) { message = 'Paso y descenso despreciables.'; break; }
    } else stall = 0;
  }

  return { x: x.slice(), fx, iterations, evaluations: evals, converged, message, gradNorm: gnorm };
}

// ───────────────────────── cotas: cambios de variable ─────────────────────────

const K_FREE = 0;
const K_LOWER = 1;
const K_UPPER = 2;
const K_BOTH = 3;
const K_FIXED = 4;

function buildTransform(x0, bounds) {
  const n = x0.length;
  if (bounds != null && bounds.length !== n) {
    throw new Error(`minimize: «bounds» debe tener ${n} entradas (una por parámetro) y tiene ${bounds.length}.`);
  }
  const kind = new Int8Array(n);
  const lo = new Float64Array(n).fill(-Infinity);
  const hi = new Float64Array(n).fill(Infinity);
  const free = [];
  for (let i = 0; i < n; i++) {
    const b = bounds ? bounds[i] : null;
    let l = -Infinity;
    let h = Infinity;
    if (b != null) {
      if (b[0] != null && b[0] === b[0]) l = +b[0];
      if (b[1] != null && b[1] === b[1]) h = +b[1];
    }
    if (l > h) throw new Error(`minimize: cotas inválidas en el parámetro ${i}: [${l}, ${h}].`);
    lo[i] = l; hi[i] = h;
    const fl = l > -Infinity;
    const fh = h < Infinity;
    if (fl && fh && l === h) kind[i] = K_FIXED;
    else if (fl && fh) kind[i] = K_BOTH;
    else if (fl) kind[i] = K_LOWER;
    else if (fh) kind[i] = K_UPPER;
    else kind[i] = K_FREE;
    if (kind[i] !== K_FIXED) free.push(i);
  }
  const m = free.length;

  /** Punto inicial en el espacio sin cotas (se mete hacia dentro si toca o rebasa una cota). */
  const start = () => {
    const u = new Array(m);
    for (let k = 0; k < m; k++) {
      const i = free[k];
      let v = +x0[i];
      if (v !== v) throw new Error(`minimize: el valor inicial del parámetro ${i} no es un número.`);
      const l = lo[i];
      const h = hi[i];
      switch (kind[i]) {
        case K_LOWER: {
          if (!(v > l)) v = l + 1e-3 * Math.max(1, Math.abs(l));
          if (v === Infinity) v = l + 1;
          u[k] = Math.log(v - l);
          break;
        }
        case K_UPPER: {
          if (!(v < h)) v = h - 1e-3 * Math.max(1, Math.abs(h));
          if (v === -Infinity) v = h - 1;
          u[k] = Math.log(h - v);
          break;
        }
        case K_BOTH: {
          const range = h - l;
          const nudge = 1e-3 * Math.min(range, Math.max(1, Math.abs(l), Math.abs(h)));
          if (!(v > l)) v = l + nudge;
          else if (!(v < h)) v = h - nudge;
          u[k] = Math.log(v - l) - Math.log(h - v);
          break;
        }
        default:
          if (v - v !== 0) throw new Error(`minimize: el valor inicial del parámetro ${i} no es finito.`);
          u[k] = v;
      }
    }
    return u;
  };

  /** u (sin cotas) → x (escala natural), en un array nuevo. */
  const toX = (u) => {
    const x = new Array(n);
    for (let i = 0; i < n; i++) if (kind[i] === K_FIXED) x[i] = lo[i];
    for (let k = 0; k < m; k++) {
      const i = free[k];
      const v = u[k];
      switch (kind[i]) {
        case K_LOWER: x[i] = lo[i] + Math.exp(v); break;
        case K_UPPER: x[i] = hi[i] - Math.exp(v); break;
        case K_BOTH: {
          const range = hi[i] - lo[i];
          let xi;
          if (v >= 0) { const e = Math.exp(-v); xi = hi[i] - range * (e / (1 + e)); } else { const e = Math.exp(v); xi = lo[i] + range * (e / (1 + e)); }
          x[i] = xi < lo[i] ? lo[i] : (xi > hi[i] ? hi[i] : xi);
          break;
        }
        default: x[i] = v;
      }
      if (x[i] === Infinity) x[i] = Number.MAX_VALUE;
      else if (x[i] === -Infinity) x[i] = -Number.MAX_VALUE;
    }
    return x;
  };

  return { n, m, kind, lo, hi, free, start, toX };
}

/** Ajusta a la cota exacta las coordenadas pegadas a ella si f no empeora. */
function snapToBounds(tr, x, fx, fnat) {
  let fbest = fx;
  for (let k = 0; k < tr.m; k++) {
    const i = tr.free[k];
    const kd = tr.kind[i];
    if (kd === K_FREE) continue;
    const l = tr.lo[i];
    const h = tr.hi[i];
    const scale = kd === K_BOTH ? (h - l) : Math.max(1, Math.abs(kd === K_LOWER ? l : h));
    let target = NaN;
    if ((kd === K_LOWER || kd === K_BOTH) && x[i] !== l && x[i] - l <= 1e-5 * scale) target = l;
    else if ((kd === K_UPPER || kd === K_BOTH) && x[i] !== h && h - x[i] <= 1e-5 * scale) target = h;
    if (target !== target) continue;
    const old = x[i];
    x[i] = target;
    const ft = fnat(x.slice());
    // se admite un empate hasta el ruido de redondeo (óptimo degenerado justo en la cota)
    if (ft <= fbest + 1e-12 * Math.abs(fbest)) fbest = ft; else x[i] = old;
  }
  return fbest;
}

// ───────────────────────── minimize ─────────────────────────

/** Minimización con cotas opcionales. Ver cabecera. */
export function minimize(f, x0, opts = {}) {
  const method = opts.method ?? 'auto';
  if (method !== 'auto' && method !== 'nm' && method !== 'bfgs') {
    throw new Error(`minimize: método desconocido «${method}» (use 'auto', 'nm' o 'bfgs').`);
  }
  const tol = opts.tol ?? 1e-8;
  const tr = buildTransform(x0, opts.bounds ?? null);
  const m = tr.m;
  let evals = 0;
  const fnat = (x) => { evals++; return finiteOrInf(f(x)); };
  const fu = (u) => fnat(tr.toX(u));

  const u0 = tr.start();
  if (m === 0) {
    const x = tr.toX(u0);
    const fx = fnat(x);
    return { x, fx, iterations: 0, evaluations: evals, converged: fx < Infinity, message: 'Todos los parámetros están fijos.', method };
  }

  const tolX = tol;
  const tolF = tol * 1e-2;
  const gradTol = Math.max(tol * 100, 1e-12);
  const itB = opts.maxIter ?? 200 * m;
  const itN = opts.maxIter ?? 400 * m;

  let u = u0;
  let fx = Infinity;
  let iterations = 0;
  let converged = false;
  let message = '';

  if (method === 'bfgs') {
    const r = bfgs(fu, u0, { maxIter: itB, gradTol });
    u = r.x; fx = r.fx; iterations = r.iterations; converged = r.converged; message = r.message;
  } else if (method === 'nm') {
    let step = 0.05;
    for (let round = 0; round < 6; round++) {
      const r = nelderMead(fu, u, { maxIter: itN, tolX, tolF, initialStep: step });
      iterations += r.iterations;
      const gain = fx - r.fx;
      if (r.fx <= fx) { u = r.x; fx = r.fx; }
      converged = r.converged;
      message = r.message;
      if (!(r.fx < Infinity)) break;
      if (round > 0 && !(gain > tolF * Math.max(1, Math.abs(fx)))) break;
      step = 0.02;
    }
  } else {
    fx = fu(u0);
    for (let round = 0; round < 4; round++) {
      let bConv = false;
      if (fx < Infinity) {
        const b = bfgs(fu, u, { maxIter: itB, gradTol });
        iterations += b.iterations;
        if (b.fx <= fx) { u = b.x; fx = b.fx; }
        bConv = b.converged;
        message = b.message;
      }
      const r = nelderMead(fu, u, { maxIter: itN, tolX, tolF, initialStep: fx < Infinity ? 0.02 : 0.1 });
      iterations += r.iterations;
      const gain = fx - r.fx;
      if (r.fx < fx) { u = r.x; fx = r.fx; }
      if (!(fx < Infinity)) { converged = false; message = r.message; break; }
      if (!(gain > 10 * tolF * Math.max(1, Math.abs(fx)))) {
        // el pulido no encontró nada apreciable: estamos en un mínimo local
        converged = r.converged || bConv;
        message = converged
          ? 'Convergencia: BFGS y el pulido Nelder–Mead coinciden.'
          : `Sin convergencia dentro del máximo de iteraciones. ${r.message}`;
        break;
      }
      converged = false;
      message = 'El pulido Nelder–Mead seguía mejorando al agotar las rondas.';
    }
  }

  const x = tr.toX(u);
  if (fx < Infinity) fx = snapToBounds(tr, x, fx, fnat);
  return { x, fx, iterations, evaluations: evals, converged, message, method };
}

/** Mejor resultado de `minimize` desde varios puntos de arranque. Ver cabecera. */
export function multiStart(f, starts, opts = {}) {
  if (!starts || starts.length === 0) throw new Error('multiStart: hace falta al menos un punto de arranque.');
  const runs = [];
  let bestIdx = -1;
  for (let k = 0; k < starts.length; k++) {
    let r;
    try {
      r = minimize(f, starts[k], opts);
    } catch (err) {
      r = { x: Array.from(starts[k]), fx: Infinity, iterations: 0, evaluations: 0, converged: false, message: String(err && err.message ? err.message : err), method: opts.method ?? 'auto' };
    }
    runs.push(r);
    if (bestIdx < 0 || r.fx < runs[bestIdx].fx || (r.fx === runs[bestIdx].fx && r.converged && !runs[bestIdx].converged)) bestIdx = k;
  }
  let evaluations = 0;
  for (const r of runs) evaluations += r.evaluations;
  return { ...runs[bestIdx], evaluations, start: bestIdx, runs };
}

// ───────────────────────── una variable (Brent) ─────────────────────────

/** Mínimo de f en [a, b] por el método de Brent. Ver cabecera. */
export function brentMin(f, a, b, tol = 1e-8, maxIter = 200) {
  const CG = 0.3819660112501051; // (3 − √5)/2
  let lo = Math.min(a, b);
  let hi = Math.max(a, b);
  let evals = 0;
  const fw = (z) => { evals++; return finiteOrInf(f(z)); };
  let x = lo + CG * (hi - lo);
  let w = x;
  let v = x;
  let fx = fw(x);
  let fwv = fx;
  let fv = fx;
  let d = 0;
  let e = 0;
  let iterations = 0;
  let converged = false;
  for (; iterations < maxIter; iterations++) {
    const xm = 0.5 * (lo + hi);
    const tol1 = SQRT_EPS * Math.abs(x) + tol / 3;
    const tol2 = 2 * tol1;
    if (Math.abs(x - xm) <= tol2 - 0.5 * (hi - lo)) { converged = true; break; }
    let golden = true;
    if (Math.abs(e) > tol1) {
      let r = (x - w) * (fx - fv);
      let q = (x - v) * (fx - fwv);
      let p = (x - v) * q - (x - w) * r;
      q = 2 * (q - r);
      if (q > 0) p = -p; else q = -q;
      r = e;
      e = d;
      if (Math.abs(p) < Math.abs(0.5 * q * r) && p > q * (lo - x) && p < q * (hi - x)) {
        d = p / q;
        const t = x + d;
        if (t - lo < tol2 || hi - t < tol2) d = x < xm ? tol1 : -tol1;
        golden = false;
      }
    }
    if (golden) {
      e = x < xm ? hi - x : lo - x;
      d = CG * e;
    }
    const t = Math.abs(d) >= tol1 ? x + d : x + (d > 0 ? tol1 : -tol1);
    const ft = fw(t);
    if (ft <= fx) {
      if (t < x) hi = x; else lo = x;
      v = w; fv = fwv;
      w = x; fwv = fx;
      x = t; fx = ft;
    } else {
      if (t < x) lo = t; else hi = t;
      if (ft <= fwv || w === x) {
        v = w; fv = fwv;
        w = t; fwv = ft;
      } else if (ft <= fv || v === x || v === w) {
        v = t; fv = ft;
      }
    }
  }
  return { x, fx, iterations, evaluations: evals, converged };
}

/** Raíz de f en [a, b] por el método de Brent. Ver cabecera. */
export function brentRoot(f, a, b, tol = 1e-12, maxIter = 200) {
  let fa = f(a);
  let fb = f(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  if (!(fa === fa) || !(fb === fb) || (fa > 0) === (fb > 0)) {
    throw new Error(`brentRoot: f(a) y f(b) deben tener signos opuestos (f(${a}) = ${fa}, f(${b}) = ${fb}).`);
  }
  let c = a;
  let fc = fa;
  let d = b - a;
  let e = d;
  for (let iter = 0; iter < maxIter; iter++) {
    if ((fb > 0) === (fc > 0)) { c = a; fc = fa; d = b - a; e = d; }
    if (Math.abs(fc) < Math.abs(fb)) { a = b; b = c; c = a; fa = fb; fb = fc; fc = fa; }
    const tol1 = 2 * EPS * Math.abs(b) + 0.5 * tol;
    const xm = 0.5 * (c - b);
    if (Math.abs(xm) <= tol1 || fb === 0) return b;
    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa;
      let p;
      let q;
      if (a === c) {
        p = 2 * xm * s;
        q = 1 - s;
      } else {
        const qq = fa / fc;
        const r = fb / fc;
        p = s * (2 * xm * qq * (qq - r) - (b - a) * (r - 1));
        q = (qq - 1) * (r - 1) * (s - 1);
      }
      if (p > 0) q = -q;
      p = Math.abs(p);
      const min1 = 3 * xm * q - Math.abs(tol1 * q);
      const min2 = Math.abs(e * q);
      if (2 * p < (min1 < min2 ? min1 : min2)) { e = d; d = p / q; } else { d = xm; e = d; }
    } else {
      d = xm;
      e = d;
    }
    a = b;
    fa = fb;
    if (Math.abs(d) > tol1) b += d; else b += xm > 0 ? tol1 : -tol1;
    fb = f(b);
    if (!(fb === fb)) throw new Error(`brentRoot: f devolvió NaN en x = ${b}.`);
  }
  return b;
}
