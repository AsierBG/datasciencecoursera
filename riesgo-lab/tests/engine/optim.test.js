// Tests de core/optim.js. Referencias de scipy.optimize en tests/reference/core_a.json.
// Ejecutar desde riesgo-lab/:  node --test tests/engine/optim.test.js
//
// Tolerancias: los óptimos se comparan con los de scipy llevados a convergencia
// (gen_core_a.py: L-BFGS-B / BFGS y Nelder–Mead alternados con tolerancias de 1e-12 a 1e-15):
//   x      |x − x*| ≤ 2e-6·(1 + |x*|)   (5e-4 relativo para omega del GARCH, mal determinada)
//   f      f ≤ f* + 1e-8·max(1, |f*|)
// Derivadas numéricas: gradiente a 1e-7 y hessiana a 1e-5 (relativo al mayor elemento).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  minimize, multiStart, nelderMead, bfgs, numGradient, numHessian, brentMin, brentRoot,
} from '../../app/src/engine/core/optim.js';
import { lgamma } from '../../app/src/engine/core/special.js';

const REF = JSON.parse(readFileSync(new URL('../reference/core_a.json', import.meta.url), 'utf8')).optim;

const rosen = (x) => {
  let s = 0;
  for (let i = 0; i < x.length - 1; i++) s += 100 * (x[i + 1] - x[i] * x[i]) ** 2 + (1 - x[i]) ** 2;
  return s;
};

function assertClose(got, want, tol, label) {
  assert.equal(got.length, want.length, label);
  for (let i = 0; i < want.length; i++) {
    assert.ok(Math.abs(got[i] - want[i]) <= tol * (1 + Math.abs(want[i])), `${label}: x[${i}] = ${got[i]}, esperado ${want[i]}`);
  }
}

const checkResultShape = (r) => {
  for (const k of ['x', 'fx', 'iterations', 'evaluations', 'converged', 'message']) assert.ok(k in r, `falta ${k}`);
  assert.ok(Array.isArray(r.x));
  assert.equal(typeof r.fx, 'number');
  assert.ok(Number.isInteger(r.iterations) && Number.isInteger(r.evaluations));
  assert.equal(typeof r.converged, 'boolean');
  assert.equal(typeof r.message, 'string');
};

// ───────────────────────── Rosenbrock ─────────────────────────

test('Rosenbrock 2D: nelderMead, bfgs y minimize (auto, nm, bfgs)', (t) => {
  const x0 = [-1.2, 1];
  const nm = nelderMead(rosen, x0);
  checkResultShape(nm);
  assert.ok(nm.converged, nm.message);
  assertClose(nm.x, [1, 1], 1e-6, 'nelderMead');
  const bf = bfgs(rosen, x0);
  checkResultShape(bf);
  assert.ok(bf.converged, bf.message);
  assertClose(bf.x, [1, 1], 1e-6, 'bfgs');
  assert.ok(bf.gradNorm <= 1e-6);
  const lines = [`nelderMead ${nm.evaluations} evaluaciones`, `bfgs ${bf.evaluations}`];
  for (const method of ['auto', 'nm', 'bfgs']) {
    const r = minimize(rosen, x0, { method });
    checkResultShape(r);
    assert.equal(r.method, method);
    assert.ok(r.converged, `${method}: ${r.message}`);
    assertClose(r.x, [1, 1], 1e-6, `minimize ${method}`);
    assert.ok(r.fx < 1e-12, `${method}: fx = ${r.fx}`);
    lines.push(`minimize ${method} ${r.evaluations}`);
  }
  t.diagnostic(lines.join(' · '));
  // con gradiente analítico
  const grad = (x) => [-400 * x[0] * (x[1] - x[0] * x[0]) - 2 * (1 - x[0]), 200 * (x[1] - x[0] * x[0])];
  const bg = bfgs(rosen, x0, { grad, gradTol: 1e-10 });
  assert.ok(bg.converged);
  assertClose(bg.x, [1, 1], 1e-9, 'bfgs con gradiente');
  assert.ok(bg.evaluations < bf.evaluations);
  // x0 no se modifica y el resultado es un array nuevo
  assert.deepEqual(x0, [-1.2, 1]);
});

test('Rosenbrock 10D con minimize', (t) => {
  const x0 = Array.from({ length: 10 }, (_, i) => (i % 2 ? 1 : -1.2));
  const r = minimize(rosen, x0);
  assert.ok(r.converged, r.message);
  assertClose(r.x, new Array(10).fill(1), 1e-5, 'rosen10');
  t.diagnostic(`${r.evaluations} evaluaciones, fx = ${r.fx.toExponential(2)}`);
});

// ───────────────────────── mal escalado ─────────────────────────

test('cuadrática mal escalada (curvaturas de 1e-4 a 1e8, con término cruzado)', (t) => {
  // f = 1e6 (x0−3)² + 1e-4 (x1+2000)² + 1e8 (x2−1e-3)² + 1e-3 x0 x1
  const f = (x) => 1e6 * (x[0] - 3) ** 2 + 1e-4 * (x[1] + 2000) ** 2 + 1e8 * (x[2] - 1e-3) ** 2 + 1e-3 * x[0] * x[1];
  // óptimo exacto: 2e6 (x0−3) + 1e-3 x1 = 0 ; 2e-4 (x1+2000) + 1e-3 x0 = 0
  const det = 2e6 * 2e-4 - 1e-3 * 1e-3;
  const b0 = 6e6;
  const b1 = -0.4;
  const xs = [(b0 * 2e-4 - 1e-3 * b1) / det, (2e6 * b1 - 1e-3 * b0) / det, 1e-3];
  const fs = f(xs);
  const lines = [];
  for (const method of ['auto', 'bfgs', 'nm']) {
    const r = minimize(f, [0, 0, 0], { method });
    assert.ok(r.fx <= fs + 1e-9, `${method}: fx = ${r.fx}, óptimo ${fs}`);
    assert.ok(Math.abs(r.x[0] - xs[0]) <= 1e-8 * xs[0], `${method}: x0 = ${r.x[0]}`);
    assert.ok(Math.abs(r.x[1] - xs[1]) <= 1e-4 * Math.abs(xs[1]), `${method}: x1 = ${r.x[1]}`);
    assert.ok(Math.abs(r.x[2] - xs[2]) <= 1e-8, `${method}: x2 = ${r.x[2]}`);
    lines.push(`${method}: ${r.evaluations} evaluaciones, f − f* = ${(r.fx - fs).toExponential(1)}`);
  }
  t.diagnostic(lines.join(' · '));
});

// ───────────────────────── cotas ─────────────────────────

test('cotas: óptimo en la cota, f nunca se evalúa fuera, arranque sobre la cota', () => {
  const lo = [0, 0, -Infinity];
  const hi = [1, Infinity, 10];
  let outside = 0;
  const f = (x) => {
    for (let i = 0; i < 3; i++) if (x[i] < lo[i] || x[i] > hi[i]) outside++;
    return (x[0] - 2) ** 2 + (x[1] + 1) ** 2 + (x[2] - 0.3) ** 2;
  };
  const bounds = [[0, 1], [0, null], [null, 10]];
  for (const method of ['auto', 'nm', 'bfgs']) {
    const r = minimize(f, [0.5, 3, 5], { bounds, method });
    assert.ok(r.converged, `${method}: ${r.message}`);
    assert.equal(r.x[0], 1, `${method}: la cota superior debe alcanzarse exactamente`);
    assert.equal(r.x[1], 0, `${method}: la cota inferior debe alcanzarse exactamente`);
    assert.ok(Math.abs(r.x[2] - 0.3) < 1e-6, `${method}: x2 = ${r.x[2]}`);
    assert.ok(Math.abs(r.fx - 2) < 1e-12);
  }
  assert.equal(outside, 0, 'f se evaluó fuera de las cotas');
  // arranque sobre las cotas o fuera de ellas: se mete hacia dentro
  for (const x0 of [[0, 0, 10], [1, 5, 20], [-3, -1, 0]]) {
    const r = minimize(f, x0, { bounds });
    assert.equal(r.x[0], 1);
    assert.equal(r.x[1], 0);
    assert.ok(Math.abs(r.x[2] - 0.3) < 1e-6);
  }
  assert.equal(outside, 0);
  // formatos de cota equivalentes: null, undefined, ±Infinity
  const r2 = minimize(f, [0.5, 3, 5], { bounds: [[0, 1], [0, Infinity], [-Infinity, 10]] });
  const r3 = minimize(f, [0.5, 3, 5], { bounds: [[0, 1], [0, undefined], [undefined, 10]] });
  const r1 = minimize(f, [0.5, 3, 5], { bounds });
  assert.deepEqual(r2.x, r1.x);
  assert.deepEqual(r3.x, r1.x);
  // óptimo interior con cotas: no deben estorbar
  const g = (x) => (x[0] - 0.25) ** 2 + (Math.log(x[1]) - 1) ** 2;
  const ri = minimize(g, [0.9, 0.1], { bounds: [[0, 1], [1e-12, null]] });
  assert.ok(Math.abs(ri.x[0] - 0.25) < 1e-6 && Math.abs(ri.x[1] - Math.E) < 1e-5);
});

test('cotas: parámetro fijo [v, v], sin parámetros libres y errores de uso', () => {
  const f = (x) => (x[0] - 1) ** 2 + (x[1] - x[0]) ** 2 + (x[2] - 5) ** 2;
  const r = minimize(f, [0, 0, 0], { bounds: [null, [0.4, 0.4], [0, 10]] });
  assert.equal(r.x[1], 0.4);
  // con x1 = 0.4: mín de (x0−1)² + (0.4−x0)² → x0 = 0.7
  assert.ok(Math.abs(r.x[0] - 0.7) < 1e-6 && Math.abs(r.x[2] - 5) < 1e-6);
  const all = minimize(f, [9, 9, 9], { bounds: [[1, 1], [1, 1], [5, 5]] });
  assert.deepEqual(all.x, [1, 1, 5]);
  assert.equal(all.fx, 0);
  assert.equal(all.evaluations, 1);
  assert.throws(() => minimize(f, [0, 0, 0], { bounds: [[0, 1]] }), /«bounds» debe tener 3 entradas/);
  assert.throws(() => minimize(f, [0, 0, 0], { bounds: [[2, 1], null, null] }), /cotas inválidas/);
  assert.throws(() => minimize(f, [0, 0, 0], { method: 'newton' }), /método desconocido/);
  assert.throws(() => minimize(f, [NaN, 0, 0]), /no es/);
});

// ───────────────────────── NaN / infinitos ─────────────────────────

test('función con NaN en parte del dominio (y −Infinity, undefined) tratada como +Infinity', (t) => {
  // definida solo para x0 > 0; mínimo en (e, √e)
  const f = (x) => (x[0] <= 0 ? NaN : (Math.log(x[0]) - 1) ** 2 + (x[1] - Math.sqrt(x[0])) ** 2);
  const lines = [];
  for (const method of ['auto', 'nm', 'bfgs']) {
    const r = minimize(f, [10, -3], { method });
    assert.ok(r.converged, `${method}: ${r.message}`);
    assert.ok(Math.abs(r.x[0] - Math.E) < 1e-5 && Math.abs(r.x[1] - Math.sqrt(Math.E)) < 1e-5, `${method}: ${r.x}`);
    lines.push(`${method} ${r.evaluations}`);
  }
  t.diagnostic(`evaluaciones: ${lines.join(' · ')}`);
  // pegado a la frontera del dominio: el gradiente numérico usa la diferencia lateral
  const r0 = minimize(f, [1e-7, 0]);
  assert.ok(Math.abs(r0.x[0] - Math.E) < 1e-5, `desde la frontera: ${r0.x}`);
  // punto inicial no admisible: 'auto' y 'nm' buscan alrededor; 'bfgs' lo dice
  const ra = minimize(f, [-0.01, 0]);
  assert.ok(Math.abs(ra.x[0] - Math.E) < 1e-5, `desde fuera: ${ra.x}`);
  const rb = bfgs(f, [-1, 0]);
  assert.equal(rb.converged, false);
  assert.match(rb.message, /no es finita en el punto inicial/);
  // sin ningún punto admisible cerca
  const rn = minimize(() => NaN, [1, 2]);
  assert.equal(rn.converged, false);
  assert.equal(rn.fx, Infinity);
  // −Infinity y valores no numéricos no se toman como mínimos
  const g = (x) => (x[0] > 3 ? -Infinity : x[0] < -3 ? undefined : (x[0] - 1) ** 2);
  const rg = minimize(g, [2.5]);
  assert.ok(Math.abs(rg.x[0] - 1) < 1e-6 && rg.fx < 1e-10);
  // restricción no lineal del tipo alfa + beta < 1 devuelta como Infinity
  const h = (x) => (x[0] + x[1] >= 1 ? Infinity : (x[0] - 0.6) ** 2 + (x[1] - 0.6) ** 2);
  const rh = minimize(h, [0.1, 0.1], { bounds: [[0, 1], [0, 1]] });
  assert.ok(rh.x[0] + rh.x[1] < 1);
  assert.ok(Math.abs(rh.x[0] - 0.5) < 2e-3 && Math.abs(rh.x[1] - 0.5) < 2e-3, `${rh.x}`);
});

// ───────────────────────── frente a scipy ─────────────────────────

function buildCase(c) {
  switch (c.id) {
    case 'rosen4': return rosen;
    case 'beale': return ([x, y]) => (1.5 - x + x * y) ** 2 + (2.25 - x + x * y * y) ** 2 + (2.625 - x + x * y ** 3) ** 2;
    case 'rosen2_bounded': return rosen;
    case 'logistic': {
      const X = c.data.X;
      const y = c.data.y;
      return (b) => {
        let s = 0;
        for (let i = 0; i < y.length; i++) {
          const z = X[i][0] * b[0] + X[i][1] * b[1] + X[i][2] * b[2];
          s += (z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z))) - y[i] * z;
        }
        return s;
      };
    }
    case 'gamma_mle': {
      const x = c.data.sample;
      let sl = 0;
      let sx = 0;
      for (const v of x) { sl += Math.log(v); sx += v; }
      const n = x.length;
      return ([k, th]) => -((k - 1) * sl - sx / th - n * k * Math.log(th) - n * lgamma(k));
    }
    case 'quad_bounded': {
      const Q = c.data.Q;
      const cv = c.data.c;
      return (v) => {
        let s = 0;
        for (let i = 0; i < 3; i++) {
          s += cv[i] * v[i];
          for (let j = 0; j < 3; j++) s += 0.5 * v[i] * Q[i][j] * v[j];
        }
        return s;
      };
    }
    default: throw new Error(`caso desconocido ${c.id}`);
  }
}

test('óptimos frente a scipy.optimize.minimize', (t) => {
  for (const c of REF.cases) {
    const f = buildCase(c);
    // comprobación de que la función de JS es la misma que la de Python
    assert.ok(Math.abs(f(c.x) - c.fx) <= 1e-9 * Math.max(1, Math.abs(c.fx)), `${c.id}: f(x*) = ${f(c.x)} vs ${c.fx}`);
    const r = minimize(f, c.x0, { bounds: c.bounds ?? undefined });
    assert.ok(r.converged, `${c.id}: ${r.message}`);
    assertClose(r.x, c.x, 2e-6, c.id);
    assert.ok(r.fx <= c.fx + 1e-8 * Math.max(1, Math.abs(c.fx)), `${c.id}: fx = ${r.fx}, scipy ${c.fx}`);
    let dmax = 0;
    for (let i = 0; i < c.x.length; i++) dmax = Math.max(dmax, Math.abs(r.x[i] - c.x[i]) / (1 + Math.abs(c.x[i])));
    t.diagnostic(`${c.id}: ${r.evaluations} evaluaciones (scipy, primera pasada: ${c.scipy_nfev}), |x − x*| ≤ ${dmax.toExponential(1)}, f − f* = ${(r.fx - c.fx).toExponential(1)}`);
    if (c.bounds) {
      for (let i = 0; i < c.x.length; i++) {
        const [l, h] = c.bounds[i];
        if (l !== null) assert.ok(r.x[i] >= l);
        if (h !== null) assert.ok(r.x[i] <= h);
        // si scipy termina en la cota, aquí también (exactamente)
        if (l !== null && c.x[i] === l) assert.equal(r.x[i], l, `${c.id}: x[${i}] debería estar en la cota`);
        if (h !== null && c.x[i] === h) assert.equal(r.x[i], h, `${c.id}: x[${i}] debería estar en la cota`);
      }
    }
  }
});

// ───────────────────────── GARCH(1,1) ─────────────────────────

test('caso realista: verosimilitud GARCH(1,1) gaussiana, serie simulada de 2000 puntos', (t) => {
  const g = REF.garch;
  const r = Float64Array.from(g.r);
  const n = r.length;
  assert.equal(n, 2000);
  const h0 = g.h0;
  const c = 0.5 * n * Math.log(2 * Math.PI);
  const nll = (p) => {
    const omega = p[0];
    const alpha = p[1];
    const beta = p[2];
    if (alpha + beta >= 1) return Infinity;
    let h = h0;
    let ll = 0;
    for (let i = 0; i < n; i++) {
      const e2 = r[i] * r[i];
      ll += Math.log(h) + e2 / h;
      h = omega + alpha * e2 + beta * h;
    }
    return 0.5 * ll + c;
  };
  // misma función que en Python
  assert.ok(Math.abs(nll(g.x) - g.fx) <= 1e-9 * Math.abs(g.fx));
  assert.ok(Math.abs(nll(g.x0) - g.f_at_x0) <= 1e-9 * Math.abs(g.f_at_x0));
  // arranque genérico: omega = 0,05·var, alfa = 0,05, beta = 0,9
  assert.deepEqual(g.x0, [0.05 * h0, 0.05, 0.9]);
  const bounds = g.bounds;
  const lines = [];
  for (const method of ['auto', 'bfgs', 'nm']) {
    // tiempo: mediana de 5 repeticiones tras calentar
    minimize(nll, g.x0, { bounds, method });
    const times = [];
    let res = null;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      res = minimize(nll, g.x0, { bounds, method });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const ms = times[2];
    assert.ok(res.converged, `${method}: ${res.message}`);
    const tolX = method === 'auto' ? [5e-4, 1e-4, 1e-4] : [5e-3, 1e-3, 1e-3];
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(res.x[i] - g.x[i]) <= tolX[i] * Math.abs(g.x[i]), `${method}: x[${i}] = ${res.x[i]}, scipy ${g.x[i]}`);
    }
    assert.ok(res.fx <= g.fx + (method === 'auto' ? 1e-7 : 1e-5), `${method}: fx = ${res.fx}, scipy ${g.fx}`);
    lines.push(`${method}: ${res.evaluations} evaluaciones, ${ms.toFixed(1)} ms, f − f* = ${(res.fx - g.fx).toExponential(1)}, ` +
      `x = [${res.x.map((v) => v.toPrecision(7)).join(', ')}]`);
  }
  t.diagnostic(`óptimo de scipy: f* = ${g.fx}, x* = [${g.x.map((v) => v.toPrecision(7)).join(', ')}] ` +
    `(L-BFGS-B ${g.scipy_lbfgsb.nfev} evaluaciones, Nelder–Mead ${g.scipy_nm.nfev})`);
  for (const l of lines) t.diagnostic(l);
  // otros arranques llegan al mismo sitio
  for (const x0 of [[0.5 * h0, 0.2, 0.5], [0.01 * h0, 0.01, 0.98], [h0, 0.3, 0.3]]) {
    const res = minimize(nll, x0, { bounds });
    assert.ok(res.fx <= g.fx + 1e-6, `desde ${x0}: fx = ${res.fx}`);
  }
  const ms = multiStart(nll, [[0.5 * h0, 0.2, 0.5], g.x0, [h0, 0.3, 0.3]], { bounds });
  assert.ok(ms.fx <= g.fx + 1e-7);
  assert.equal(ms.runs.length, 3);
  // errores típicos por la hessiana numérica en escala natural: positivos y razonables
  const H = numHessian(nll, ms.x);
  for (let i = 0; i < 3; i++) assert.ok(H[i][i] > 0, `H[${i}][${i}] = ${H[i][i]}`);
});

// ───────────────────────── derivadas numéricas ─────────────────────────

test('numGradient y numHessian frente a derivadas analíticas', (t) => {
  // f = exp(x0 x1) + x2² x3 + sin(x0 + 2 x3)
  const f = (x) => Math.exp(x[0] * x[1]) + x[2] * x[2] * x[3] + Math.sin(x[0] + 2 * x[3]);
  const x = [0.7, -1.3, 2.1, 0.4];
  const e = Math.exp(x[0] * x[1]);
  const s = Math.sin(x[0] + 2 * x[3]);
  const cs = Math.cos(x[0] + 2 * x[3]);
  const gA = [x[1] * e + cs, x[0] * e, 2 * x[2] * x[3], x[2] * x[2] + 2 * cs];
  const HA = [
    [x[1] * x[1] * e - s, e + x[0] * x[1] * e, 0, -2 * s],
    [e + x[0] * x[1] * e, x[0] * x[0] * e, 0, 0],
    [0, 0, 2 * x[3], 2 * x[2]],
    [-2 * s, 0, 2 * x[2], -4 * s],
  ];
  const g = numGradient(f, x);
  let eg = 0;
  for (let i = 0; i < 4; i++) eg = Math.max(eg, Math.abs(g[i] - gA[i]));
  assert.ok(eg < 1e-7, `gradiente: error ${eg}`);
  const H = numHessian(f, x);
  let eh = 0;
  let hmax = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      eh = Math.max(eh, Math.abs(H[i][j] - HA[i][j]));
      hmax = Math.max(hmax, Math.abs(HA[i][j]));
      assert.equal(H[i][j], H[j][i], 'la hessiana debe ser simétrica');
    }
  }
  assert.ok(eh < 1e-5 * hmax, `hessiana: error ${eh}`);
  assert.deepEqual(x, [0.7, -1.3, 2.1, 0.4]);
  // Rosenbrock: hessiana analítica
  const p = [0.5, 0.7];
  const HR = numHessian(rosen, p);
  const HRA = [[1200 * p[0] * p[0] - 400 * p[1] + 2, -400 * p[0]], [-400 * p[0], 200]];
  let er = 0;
  for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) er = Math.max(er, Math.abs(HR[i][j] - HRA[i][j]));
  assert.ok(er < 1e-5 * 200, `Rosenbrock: error ${er}`);
  t.diagnostic(`error absoluto máximo: gradiente ${eg.toExponential(1)}, hessiana ${eh.toExponential(1)} (|H| máx ${hmax.toFixed(2)}), Rosenbrock ${er.toExponential(1)}`);

  // parámetros de escalas muy distintas y dominio restringido (omega ~ 1e-6, como en GARCH)
  const q = (v) => (v[0] <= 0 ? NaN : (v[0] / 1e-6 - 2) ** 2 + (v[0] / 1e-6) * v[1] + Math.exp(v[2]));
  const v = [1e-6, 0.05, 0.9];
  const Hq = numHessian(q, v);
  const HqA = [[2e12, 1e6, 0], [1e6, 0, 0], [0, 0, Math.exp(0.9)]];
  assert.ok(Math.abs(Hq[0][0] - HqA[0][0]) < 1e-5 * 2e12, `H00 = ${Hq[0][0]}`);
  assert.ok(Math.abs(Hq[0][1] - HqA[0][1]) < 1e-5 * 1e6, `H01 = ${Hq[0][1]}`);
  assert.ok(Math.abs(Hq[2][2] - HqA[2][2]) < 1e-5, `H22 = ${Hq[2][2]}`);
  assert.ok(Math.abs(Hq[1][1]) < 1e-3 && Math.abs(Hq[0][2]) < 1 && Math.abs(Hq[1][2]) < 1e-5);
  const gq = numGradient(q, v);
  assert.ok(Math.abs(gq[0] - (2 * (1 - 2) / 1e-6 + 0.05 / 1e-6)) < 1e-6 * 2e6);
  assert.ok(Math.abs(gq[1] - 1) < 1e-7 && Math.abs(gq[2] - Math.exp(0.9)) < 1e-7);
  // pasos explícitos y escalas
  const H2 = numHessian(f, x, { h: 1e-3 });
  assert.ok(Math.abs(H2[0][0] - HA[0][0]) < 1e-4);
  const H3 = numHessian(f, x, { scale: [1, 1, 1, 1] });
  assert.ok(Math.abs(H3[1][1] - HA[1][1]) < 1e-5);
  const g2 = numGradient(f, x, { h: [1e-5, 1e-5, 1e-5, 1e-5] });
  assert.ok(Math.abs(g2[3] - gA[3]) < 1e-7);
  // punto no admisible
  assert.ok(Number.isNaN(numHessian(q, [-1, 0, 0])[0][0]));
  assert.ok(Number.isNaN(numGradient(q, [-1, 0, 0])[1]));
});

// ───────────────────────── una variable ─────────────────────────

test('brentMin y brentRoot', () => {
  const r = brentMin((x) => (x - 2) ** 2 + 1, -10, 10);
  assert.ok(r.converged);
  assert.ok(Math.abs(r.x - 2) < 1e-7 && Math.abs(r.fx - 1) < 1e-14);
  for (const k of ['x', 'fx', 'iterations', 'evaluations', 'converged']) assert.ok(k in r);
  // mínimo no cuadrático y extremos invertidos
  const r2 = brentMin((x) => x ** 4 - 3 * x + Math.exp(-x), 5, -5);
  // derivada 4x³ − 3 − e^{−x} = 0
  const root = brentRoot((x) => 4 * x ** 3 - 3 - Math.exp(-x), 0, 5);
  assert.ok(Math.abs(r2.x - root) < 1e-6, `${r2.x} vs ${root}`);
  // mínimo en el borde del intervalo
  const r3 = brentMin((x) => x, 1, 4);
  assert.ok(Math.abs(r3.x - 1) < 1e-6);
  // NaN fuera de una parte del intervalo
  const r4 = brentMin((x) => (x <= 0 ? NaN : x - Math.log(x)), -1, 6);
  assert.ok(Math.abs(r4.x - 1) < 1e-6);

  assert.ok(Math.abs(brentRoot((x) => Math.cos(x) - x, 0, 1) - 0.7390851332151607) < 1e-12);
  assert.ok(Math.abs(brentRoot((x) => x * x * x - 2, 0, 2) - Math.cbrt(2)) < 1e-12);
  assert.equal(brentRoot((x) => x - 1, 1, 5), 1);
  assert.equal(brentRoot((x) => x - 5, 1, 5), 5);
  assert.ok(Math.abs(brentRoot((x) => Math.expm1(x), 3, -7)) < 1e-12);
  // raíz múltiple impar y función muy empinada
  assert.ok(Math.abs(brentRoot((x) => (x - 0.3) ** 3, -1, 2) - 0.3) < 1e-4);
  assert.ok(Math.abs(brentRoot((x) => Math.tanh(1e6 * (x - 0.123456)), -1, 1) - 0.123456) < 1e-10);
  assert.throws(() => brentRoot((x) => x * x + 1, -1, 1), /signos opuestos/);
});

// ───────────────────────── multiStart, determinismo ─────────────────────────

test('multiStart elige el mejor mínimo; resultados deterministas', () => {
  // pozo doble inclinado: mínimo global cerca de x = −1,03, local cerca de x = +0,96
  const f = (x) => (x[0] * x[0] - 1) ** 2 + 0.3 * x[0] + (x[1] - 2) ** 2;
  const local = minimize(f, [1.5, 0]);
  assert.ok(local.x[0] > 0.5);
  const r = multiStart(f, [[1.5, 0], [-1.5, 0], [0.2, 5]]);
  assert.ok(r.x[0] < -0.9 && Math.abs(r.x[1] - 2) < 1e-6);
  assert.equal(r.runs.length, 3);
  assert.equal(r.start, 1);
  assert.ok(r.fx <= Math.min(...r.runs.map((q) => q.fx)));
  assert.equal(r.evaluations, r.runs.reduce((s, q) => s + q.evaluations, 0));
  assert.throws(() => multiStart(f, []), /al menos un punto de arranque/);
  // un arranque inválido no impide usar los demás
  const r2 = multiStart(f, [[NaN, 0], [-1.5, 0]]);
  assert.ok(r2.x[0] < -0.9);
  assert.equal(r2.start, 1);
  // determinismo
  const a = minimize(rosen, [-1.2, 1, 0.3]);
  const b = minimize(rosen, [-1.2, 1, 0.3]);
  assert.deepEqual(a, b);
});

test('nelderMead y bfgs: opciones, límites de iteraciones y casos degenerados', () => {
  const few = nelderMead(rosen, [-1.2, 1], { maxIter: 5 });
  assert.equal(few.converged, false);
  assert.equal(few.iterations, 5);
  assert.match(few.message, /máximo de iteraciones/);
  const fewB = bfgs(rosen, [-1.2, 1], { maxIter: 3 });
  assert.equal(fewB.converged, false);
  assert.equal(fewB.iterations, 3);
  // el resultado nunca es peor que el punto inicial
  assert.ok(few.fx <= rosen([-1.2, 1]) && fewB.fx <= rosen([-1.2, 1]));
  // pasos iniciales por coordenada
  const r = nelderMead((x) => (x[0] - 1e-3) ** 2 * 1e6 + (x[1] - 500) ** 2 * 1e-4, [0, 0], { initialStep: [1e-3, 100] });
  assert.ok(Math.abs(r.x[0] - 1e-3) < 1e-7 && Math.abs(r.x[1] - 500) < 1e-2);
  // una dimensión
  const r1 = nelderMead((x) => Math.cosh(x[0] - 0.4), [3]);
  assert.ok(Math.abs(r1.x[0] - 0.4) < 1e-6);
  const b1 = bfgs((x) => Math.cosh(x[0] - 0.4), [3]);
  assert.ok(Math.abs(b1.x[0] - 0.4) < 1e-6);
  // ya en el óptimo
  const at = bfgs((x) => x[0] * x[0] + x[1] * x[1], [0, 0]);
  assert.ok(at.converged);
  assert.equal(at.iterations, 0);
  // función plana
  const flat = minimize(() => 3, [1, 2]);
  assert.equal(flat.fx, 3);
  assert.ok(flat.converged);
  // función no suave (|x|): Nelder–Mead llega, y 'auto' también
  const abs = (x) => Math.abs(x[0] - 0.3) + Math.abs(x[1] + 0.7);
  const ra = minimize(abs, [2, 2]);
  assert.ok(Math.abs(ra.x[0] - 0.3) < 1e-5 && Math.abs(ra.x[1] + 0.7) < 1e-5, `${ra.x}`);
});
