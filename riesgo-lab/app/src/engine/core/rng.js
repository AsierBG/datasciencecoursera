/**
 * core/rng.js — generador secuencial sobre Philox4x32-10, para bootstraps, tiradas piloto,
 * optimización con arranques múltiples y tests. (El núcleo de simulación NO lo usa: allí
 * cada número se pide por su contador, ver core/philox.js.)
 *
 *   const rng = createRng(seed, stream = 0)
 *     rng.next()            uniforme en (0, 1), 53 bits
 *     rng.nextU32()         entero sin signo de 32 bits
 *     rng.normal()          N(0, 1)  (inversión, AS241: un uniforme por normal)
 *     rng.int(n)            entero uniforme en {0, …, n−1}
 *     rng.gamma(shape)      Gamma(shape, escala 1)   (Marsaglia–Tsang)
 *     rng.chi2(k)           ji-cuadrado con k grados de libertad
 *     rng.exponential()     exponencial de media 1
 *     rng.poisson(lambda)   Poisson (producto de uniformes si λ < 10; PTRS de Hörmann si no)
 *     rng.fillUniform(arr)  rellena un array con uniformes; devuelve arr
 *     rng.fillNormal(arr)   rellena un array con normales; devuelve arr
 *     rng.fork(label)       generador independiente derivado de (semilla, flujo, etiqueta);
 *                           NO depende de cuántos números haya sacado ya el padre
 *     rng.seed, rng.stream  semilla de 32 bits y flujo (informativo)
 *
 * `seed` y `stream` pueden ser enteros o cadenas (las cadenas se reducen a 32 bits con
 * FNV-1a; ver seedToU32). Dos generadores con la misma semilla y distinto flujo, o dos
 * `fork` con distinta etiqueta, son estadísticamente independientes.
 *
 * Construcción: clave (seed32, 'SEQ1'); contador (i mod 2^32, ⌊i/2^32⌋, s0, s1), donde
 * (s0, s1) identifica el flujo: (stream32, 0) al crear y, tras `fork(label)`, las dos
 * primeras palabras de Philox con contador (FNV(label), 'FORK', s0, s1) y clave
 * (seed32, 'FORK'). Cada bloque da cuatro palabras: `next()` consume dos (igual que el
 * uniforme del núcleo: 27 + 26 bits, + 0.5, / 2^53) y `nextU32()` una.
 * La clave es distinta de la del núcleo de simulación, así que estos números nunca
 * coinciden con los de las trayectorias aunque se use la misma semilla.
 */

import { philox4x32, seedToU32, hashString32, U_MAX } from './philox.js';
import { normInv, lgamma } from './special.js';

const KEY_SEQ = 0x53455131;    // 'SEQ1'
const KEY_FORK = 0x464F524B;   // 'FORK'
const TWO_26 = 67108864;
const INV_2_53 = 1.1102230246251565e-16;

function makeRng(seed32, s0, s1) {
  const buf = new Uint32Array(4);
  let lo = 0;          // contador de bloques, mitad baja
  let hi = 0;          // mitad alta
  let pos = 4;         // palabras ya consumidas del bloque actual

  function refill() {
    philox4x32(lo, hi, s0, s1, seed32, KEY_SEQ, buf);
    lo = (lo + 1) >>> 0;
    if (lo === 0) hi = (hi + 1) >>> 0;
    pos = 0;
  }

  function next() {
    if (pos > 2) refill();
    const u = ((buf[pos] >>> 5) * TWO_26 + (buf[pos + 1] >>> 6) + 0.5) * INV_2_53;
    pos += 2;
    return u < U_MAX ? u : U_MAX;
  }

  function nextU32() {
    if (pos > 3) refill();
    return buf[pos++];
  }

  function normal() {
    return normInv(next());
  }

  function int(n) {
    const m = Math.floor(n);
    if (!(m >= 1)) return 0;
    const v = Math.floor(next() * m);
    return v < m ? v : m - 1;
  }

  function gamma(shape) {
    if (!(shape > 0)) return NaN;
    if (shape < 1) {
      // Γ(a) = Γ(a+1)·U^{1/a}
      const g = gamma(shape + 1);
      return g * Math.pow(next(), 1 / shape);
    }
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      const x = normal();
      let v = 1 + c * x;
      if (v <= 0) continue;
      v = v * v * v;
      const u = next();
      const x2 = x * x;
      if (u < 1 - 0.0331 * x2 * x2) return d * v;
      if (Math.log(u) < 0.5 * x2 + d * (1 - v + Math.log(v))) return d * v;
    }
  }

  function chi2(k) {
    return 2 * gamma(0.5 * k);
  }

  function exponential() {
    return -Math.log(next());
  }

  function poisson(lambda) {
    if (!(lambda > 0)) return lambda === 0 ? 0 : NaN;
    if (lambda < 10) {
      const limit = Math.exp(-lambda);
      let k = 0;
      let p = next();
      while (p > limit) {
        k++;
        p *= next();
      }
      return k;
    }
    // PTRS (Hörmann, 1993): rechazo transformado, válido para λ ≥ 10.
    const slam = Math.sqrt(lambda);
    const loglam = Math.log(lambda);
    const b = 0.931 + 2.53 * slam;
    const a = -0.059 + 0.02483 * b;
    const invAlpha = 1.1239 + 1.1328 / (b - 3.4);
    const vr = 0.9277 - 3.6224 / (b - 2);
    for (;;) {
      const u = next() - 0.5;
      const v = next();
      const us = 0.5 - Math.abs(u);
      const k = Math.floor((2 * a / us + b) * u + lambda + 0.43);
      if (us >= 0.07 && v <= vr) return k;
      if (k < 0 || (us < 0.013 && v > us)) continue;
      if (Math.log(v) + Math.log(invAlpha) - Math.log(a / (us * us) + b) <= -lambda + k * loglam - lgamma(k + 1)) {
        return k;
      }
    }
  }

  function fillUniform(arr) {
    for (let i = 0; i < arr.length; i++) arr[i] = next();
    return arr;
  }

  function fillNormal(arr) {
    for (let i = 0; i < arr.length; i++) arr[i] = normInv(next());
    return arr;
  }

  function fork(label) {
    const tmp = new Uint32Array(4);
    philox4x32(hashString32(label), KEY_FORK, s0, s1, seed32, KEY_FORK, tmp);
    return makeRng(seed32, tmp[0], tmp[1]);
  }

  return {
    next, nextU32, normal, int, gamma, chi2, exponential, poisson, fillUniform, fillNormal, fork,
    seed: seed32,
    stream: s0,
  };
}

/**
 * Crea un generador secuencial determinista.
 * @param {number|string} seed   semilla (entero o cadena)
 * @param {number|string} [stream=0] flujo: generadores con la misma semilla y distinto flujo son independientes
 */
export function createRng(seed, stream = 0) {
  return makeRng(seedToU32(seed), seedToU32(stream), 0);
}
