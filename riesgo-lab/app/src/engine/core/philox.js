/**
 * core/philox.js — generador aleatorio basado en contador Philox4x32-10
 * (Salmon, Moraes, Dror y Shaw, 2011, "Parallel random numbers: as easy as 1, 2, 3").
 *
 * Cada número es una función pura de (semilla, paso, trayectoria, flujo, tirada): no hay
 * estado que avanzar, así que cualquier trozo de una simulación se puede regenerar sin
 * recorrer el resto, y JavaScript y Python (app/python/nucleo.py) dan las mismas cifras.
 *
 * Convenio normativo (ARCHITECTURE.md §5):
 *   clave    = (seed32, 0x4C414231)
 *   contador = (c0 = paso (0…H−1), c1 = trayectoria, c2 = flujo, c3 = tirada)
 *   salida   = (x0, x1, x2, x3), cuatro palabras de 32 bits
 *   u        = min( ((x0 >>> 5)·2^26 + (x1 >>> 6) + 0.5) / 2^53 ,  1 − 2^−53 )
 *   normal   = Φ⁻¹(u)  por AS241 (PPND16)
 *
 * Nota sobre `u`: la suma a + 0.5, con a = (x0>>>5)·2^26 + (x1>>>6), se hace en doble
 * precisión IEEE con redondeo al par. Para a ≥ 2^52 el medio no es representable y el
 * resultado es a o a+1; con a = 2^53 − 1 saldría exactamente 1. Por eso se recorta a
 * 1 − 2^−53 (ocurre con probabilidad 2^−53). Así u ∈ [2^−54, 1 − 2^−53] ⊂ (0, 1) siempre.
 *
 * API
 *   philox4x32(c0, c1, c2, c3, k0, k1, out)       bloque completo → out: Uint32Array(4)
 *   uniformAt(seed, step, path, stream, draw=0)    → número en (0, 1)
 *   normalAt(seed, step, path, stream, draw=0)     → N(0, 1)
 *   fillUniformSteps(out, seed, path, stream, nSteps, draw=0, offset=0)
 *        out[offset + k] = uniformAt(seed, k, path, stream, draw), k = 0…nSteps−1
 *   fillNormalSteps(out, seed, path, stream, nSteps, draw=0, offset=0)      ídem con Φ⁻¹
 *   fillUniformPaths(out, seed, step, stream, pathStart, pathCount, draw=0, offset=0)
 *        out[offset + i] = uniformAt(seed, step, pathStart + i, stream, draw)
 *   seedToU32(seed)         entero (se reduce módulo 2^32) o cadena (FNV-1a de 32 bits)
 *   hashString32(text)      FNV-1a de 32 bits sobre UTF-8
 *   deriveSeed(seed, label) semilla de 32 bits derivada (tiradas piloto, etc.)
 *   STREAM                  propósitos y flujos globales de la sección 5
 *   KEY1, U_MIN, U_MAX      segunda palabra de la clave y extremos del uniforme
 *
 * En todas las funciones `seed` es ya un entero de 32 bits (usa seedToU32 con lo que
 * venga de fuera); los demás argumentos se toman módulo 2^32.
 *
 * Rendimiento: las multiplicaciones 32×32→64 son exactas sin BigInt (se parte cada
 * factor en mitades de 16 bits y todo queda en aritmética entera de 32 bits). Los
 * rellenos masivos calculan dos contadores a la vez (el procesador solapa las dos
 * cadenas de dependencias) y sacan del bucle las rondas que no dependen del índice.
 * Ninguna función reserva memoria.
 */

import { normInv } from './special.js';

/** Segunda palabra de la clave ('LAB1' en ASCII). */
export const KEY1 = 0x4C414231;

/** Menor y mayor uniforme que puede salir. */
export const U_MIN = 5.551115123125783e-17;       // 2^−54
export const U_MAX = 0.9999999999999999;          // 1 − 2^−53

/** Flujos: propósito dentro de cada variable (j·16 + propósito) y flujos globales. */
export const STREAM = Object.freeze({
  SHOCK: 0,
  JUMP_COUNT: 1,
  JUMP_SIZE: 2,
  PER_PATH: 3,
  PER_VARIABLE: 16,
  T_MIX: 0xFFFF0,
  HIST_ROW: 0xFFFF1,
  HIST_RESTART: 0xFFFF2,
});

const M0 = 0xD2511F53;        // multiplicador de la palabra 0
const M1 = 0xCD9E8D57;        // multiplicador de la palabra 2
const M0L = 0x1F53, M0H = 0xD251;
const M1L = 0x8D57, M1H = 0xCD9E;
const W0 = 0x9E3779B9;        // incremento de la clave 0
const W1 = 0xBB67AE85;        // incremento de la clave 1
const TWO_26 = 67108864;
const INV_2_53 = 1.1102230246251565e-16;   // 2^−53

/** 32 bits altos de M0·x (x de 32 bits), como int32. Exacto: productos parciales de 16×16. */
function mulhi0(x) {
  const xl = x & 0xFFFF, xh = x >>> 16;
  const t = (Math.imul(M0H, xl) + (Math.imul(M0L, xl) >>> 16)) | 0;
  return (Math.imul(M0H, xh) + (t >>> 16) + (((Math.imul(M0L, xh) + (t & 0xFFFF)) | 0) >>> 16)) | 0;
}

/** 32 bits altos de M1·x. */
function mulhi1(x) {
  const xl = x & 0xFFFF, xh = x >>> 16;
  const t = (Math.imul(M1H, xl) + (Math.imul(M1L, xl) >>> 16)) | 0;
  return (Math.imul(M1H, xh) + (t >>> 16) + (((Math.imul(M1L, xh) + (t & 0xFFFF)) | 0) >>> 16)) | 0;
}

// Claves de ronda (dependen solo de la clave): RK[2r], RK[2r+1] para la ronda r.
const RK = new Int32Array(20);
let rkSeed = -1;

function schedule(seed) {
  let a = seed | 0;
  let b = KEY1 | 0;
  for (let r = 0; r < 10; r++) {
    RK[2 * r] = a;
    RK[2 * r + 1] = b;
    a = (a + W0) | 0;
    b = (b + W1) | 0;
  }
  rkSeed = seed >>> 0;
}

/**
 * Bloque Philox4x32-10: contador (c0, c1, c2, c3) y clave (k0, k1) → cuatro palabras de
 * 32 bits sin signo en `out`. Cada ronda:
 *   (hi0, lo0) = M0·x0 ;  (hi1, lo1) = M1·x2
 *   (x0, x1, x2, x3) ← (hi1 ^ x1 ^ k0,  lo1,  hi0 ^ x3 ^ k1,  lo0) ;  la clave se incrementa
 * @param {Uint32Array} out longitud ≥ 4
 * @returns {Uint32Array} out
 */
export function philox4x32(c0, c1, c2, c3, k0, k1, out) {
  let x0 = c0 | 0, x1 = c1 | 0, x2 = c2 | 0, x3 = c3 | 0;
  let a = k0 | 0, b = k1 | 0;
  for (let r = 0; r < 10; r++) {
    const hi0 = mulhi0(x0), hi1 = mulhi1(x2);
    const lo0 = Math.imul(M0, x0), lo1 = Math.imul(M1, x2);
    x0 = hi1 ^ x1 ^ a;
    x1 = lo1;
    x2 = hi0 ^ x3 ^ b;
    x3 = lo0;
    a = (a + W0) | 0;
    b = (b + W1) | 0;
  }
  out[0] = x0;
  out[1] = x1;
  out[2] = x2;
  out[3] = x3;
  return out;
}

/** Hash FNV-1a de 32 bits de una cadena (sobre sus bytes UTF-8). */
export function hashString32(text) {
  const s = String(text);
  let h = 0x811C9DC5 | 0;
  for (let i = 0; i < s.length; i++) {
    let cp = s.charCodeAt(i);
    if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < s.length) {      // par subrogado
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xDC00 && lo <= 0xDFFF) {
        cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
        i++;
      }
    }
    if (cp < 0x80) {
      h = Math.imul(h ^ cp, 0x01000193);
    } else if (cp < 0x800) {
      h = Math.imul(h ^ (0xC0 | (cp >> 6)), 0x01000193);
      h = Math.imul(h ^ (0x80 | (cp & 0x3F)), 0x01000193);
    } else if (cp < 0x10000) {
      h = Math.imul(h ^ (0xE0 | (cp >> 12)), 0x01000193);
      h = Math.imul(h ^ (0x80 | ((cp >> 6) & 0x3F)), 0x01000193);
      h = Math.imul(h ^ (0x80 | (cp & 0x3F)), 0x01000193);
    } else {
      h = Math.imul(h ^ (0xF0 | (cp >> 18)), 0x01000193);
      h = Math.imul(h ^ (0x80 | ((cp >> 12) & 0x3F)), 0x01000193);
      h = Math.imul(h ^ (0x80 | ((cp >> 6) & 0x3F)), 0x01000193);
      h = Math.imul(h ^ (0x80 | (cp & 0x3F)), 0x01000193);
    }
  }
  return h >>> 0;
}

/**
 * Convierte una semilla en un entero sin signo de 32 bits.
 *   · número: se trunca a entero y se reduce módulo 2^32 (los negativos dan la vuelta);
 *   · cadena de dígitos ("20260101"): como el número;
 *   · cualquier otra cadena: FNV-1a de 32 bits de su UTF-8;
 *   · null, undefined o NaN: 0.
 */
export function seedToU32(seed) {
  if (typeof seed === 'string') {
    const t = seed.trim();
    if (/^[+-]?\d{1,15}$/.test(t)) return seedToU32(Number(t));
    return hashString32(seed);
  }
  if (typeof seed === 'bigint') return Number(BigInt.asUintN(32, seed));
  const x = Number(seed);
  if (!Number.isFinite(x)) return 0;
  const t = Math.trunc(x);
  return (t - Math.floor(t / 4294967296) * 4294967296) >>> 0;
}

const SCRATCH = new Uint32Array(4);

/**
 * Semilla de 32 bits derivada de `seed` y de una etiqueta, estadísticamente independiente
 * de la original (p. ej. para la tirada piloto de la corrección de convexidad).
 * Es la primera palabra de Philox con contador (FNV(label), 'DERI', 0, 0xFFFFFFFF).
 */
export function deriveSeed(seed, label) {
  philox4x32(hashString32(label), 0x44455249, 0, 0xFFFFFFFF, seedToU32(seed), KEY1, SCRATCH);
  return SCRATCH[0];
}

/** Uniforme en (0, 1) del punto (paso, trayectoria, flujo, tirada) de la semilla. */
export function uniformAt(seed, step, path, stream, draw = 0) {
  philox4x32(step, path, stream, draw, seed, KEY1, SCRATCH);
  const u = ((SCRATCH[0] >>> 5) * TWO_26 + (SCRATCH[1] >>> 6) + 0.5) * INV_2_53;
  return u < U_MAX ? u : U_MAX;
}

/** Normal estándar del mismo punto: Φ⁻¹(uniformAt(…)) por AS241. */
export function normalAt(seed, step, path, stream, draw = 0) {
  return normInv(uniformAt(seed, step, path, stream, draw));
}

/**
 * Camino rápido: los uniformes de una trayectoria y un flujo para los pasos 0…nSteps−1.
 * out[offset + k] = uniformAt(seed, k, path, stream, draw). No reserva memoria.
 *
 * Solo c0 (el paso) cambia dentro del bucle, así que en la ronda 1 el producto M1·c2 y en
 * la ronda 2 el producto M0·x0 son constantes y se calculan una vez. De la ronda 10 solo
 * se necesitan las palabras 0 y 1.
 * @param {Float64Array} out
 */
export function fillUniformSteps(out, seed, path, stream, nSteps, draw = 0, offset = 0) {
  if (rkSeed !== (seed >>> 0)) schedule(seed);
  const rk = RK;
  const s = stream | 0;
  // Ronda 1: x0' = hi(M1·s) ^ path ^ k0 (constante), x1' = lo(M1·s) (constante),
  //          x2' = hi(M0·k) ^ draw ^ k1,             x3' = lo(M0·k)
  const c0 = mulhi1(s) ^ (path | 0) ^ rk[0];
  const dk = (draw | 0) ^ rk[1];
  // Ronda 2: x0'' = hi(M1·x2') ^ x1' ^ k0,  x1'' = lo(M1·x2'),
  //          x2'' = hi(M0·x0') ^ x3' ^ k1,  x3'' = lo(M0·x0') (constante)
  const e1 = Math.imul(M1, s) ^ rk[2];
  const ch = mulhi0(c0) ^ rk[3];
  const cl = Math.imul(M0, c0);
  const kl = rk[18];
  let k = 0;
  for (; k + 1 < nSteps; k += 2) {
    let a2 = mulhi0(k) ^ dk, a3 = Math.imul(M0, k);
    let b2 = mulhi0(k + 1) ^ dk, b3 = Math.imul(M0, k + 1);
    let a0 = mulhi1(a2) ^ e1, a1 = Math.imul(M1, a2);
    let b0 = mulhi1(b2) ^ e1, b1 = Math.imul(M1, b2);
    a2 = ch ^ a3; a3 = cl;
    b2 = ch ^ b3; b3 = cl;
    for (let r = 4; r < 18; r += 2) {
      const k0 = rk[r], k1 = rk[r + 1];
      const ah0 = mulhi0(a0), ah1 = mulhi1(a2), al0 = Math.imul(M0, a0), al1 = Math.imul(M1, a2);
      const bh0 = mulhi0(b0), bh1 = mulhi1(b2), bl0 = Math.imul(M0, b0), bl1 = Math.imul(M1, b2);
      a0 = ah1 ^ a1 ^ k0; a1 = al1; a2 = ah0 ^ a3 ^ k1; a3 = al0;
      b0 = bh1 ^ b1 ^ k0; b1 = bl1; b2 = bh0 ^ b3 ^ k1; b3 = bl0;
    }
    const ua = (((mulhi1(a2) ^ a1 ^ kl) >>> 5) * TWO_26 + (Math.imul(M1, a2) >>> 6) + 0.5) * INV_2_53;
    const ub = (((mulhi1(b2) ^ b1 ^ kl) >>> 5) * TWO_26 + (Math.imul(M1, b2) >>> 6) + 0.5) * INV_2_53;
    out[offset + k] = ua < U_MAX ? ua : U_MAX;
    out[offset + k + 1] = ub < U_MAX ? ub : U_MAX;
  }
  if (k < nSteps) {
    let a2 = mulhi0(k) ^ dk, a3 = Math.imul(M0, k);
    let a0 = mulhi1(a2) ^ e1, a1 = Math.imul(M1, a2);
    a2 = ch ^ a3; a3 = cl;
    for (let r = 4; r < 18; r += 2) {
      const ah0 = mulhi0(a0), ah1 = mulhi1(a2), al0 = Math.imul(M0, a0), al1 = Math.imul(M1, a2);
      a0 = ah1 ^ a1 ^ rk[r]; a1 = al1; a2 = ah0 ^ a3 ^ rk[r + 1]; a3 = al0;
    }
    const ua = (((mulhi1(a2) ^ a1 ^ kl) >>> 5) * TWO_26 + (Math.imul(M1, a2) >>> 6) + 0.5) * INV_2_53;
    out[offset + k] = ua < U_MAX ? ua : U_MAX;
  }
  return out;
}

/** Como fillUniformSteps pero devolviendo normales estándar (Φ⁻¹ por AS241). */
export function fillNormalSteps(out, seed, path, stream, nSteps, draw = 0, offset = 0) {
  fillUniformSteps(out, seed, path, stream, nSteps, draw, offset);
  const end = offset + nSteps;
  for (let i = offset; i < end; i++) out[i] = normInv(out[i]);
  return out;
}

/**
 * Los uniformes de un paso y un flujo para las trayectorias pathStart…pathStart+pathCount−1:
 * out[offset + i] = uniformAt(seed, step, pathStart + i, stream, draw).
 *
 * Aquí solo cambia c1 (la trayectoria): toda la ronda 1 y media ronda 2 y 3 son constantes.
 * @param {Float64Array} out
 */
export function fillUniformPaths(out, seed, step, stream, pathStart, pathCount, draw = 0, offset = 0) {
  if (rkSeed !== (seed >>> 0)) schedule(seed);
  const rk = RK;
  const k = step | 0, s = stream | 0;
  // Ronda 1: x0' = hi(M1·s) ^ path ^ k0,  x1' = lo(M1·s),  x2' = hi(M0·k) ^ draw ^ k1,  x3' = lo(M0·k)
  const p0 = mulhi1(s) ^ rk[0];                       // x0' = p0 ^ path
  const x1c = Math.imul(M1, s);
  const x2c = mulhi0(k) ^ (draw | 0) ^ rk[1];
  const x3c = Math.imul(M0, k);
  // Ronda 2: x0'' = hi(M1·x2') ^ x1' ^ k0 (constante), x1'' = lo(M1·x2') (constante),
  //          x2'' = hi(M0·x0') ^ x3' ^ k1,             x3'' = lo(M0·x0')
  const y0c = mulhi1(x2c) ^ x1c ^ rk[2];
  const y1c = Math.imul(M1, x2c);
  const y2k = x3c ^ rk[3];
  // Ronda 3: x0''' = hi(M1·x2'') ^ x1'' ^ k0,  x1''' = lo(M1·x2''),
  //          x2''' = hi(M0·x0'') ^ x3'' ^ k1,  x3''' = lo(M0·x0'') (constante)
  const z0k = y1c ^ rk[4];
  const z2k = mulhi0(y0c) ^ rk[5];
  const z3c = Math.imul(M0, y0c);
  const kl = rk[18];
  let i = 0;
  for (; i + 1 < pathCount; i += 2) {
    const pa = p0 ^ (pathStart + i), pb = p0 ^ (pathStart + i + 1);
    let a2 = mulhi0(pa) ^ y2k, a3 = Math.imul(M0, pa);
    let b2 = mulhi0(pb) ^ y2k, b3 = Math.imul(M0, pb);
    let a0 = mulhi1(a2) ^ z0k, a1 = Math.imul(M1, a2);
    let b0 = mulhi1(b2) ^ z0k, b1 = Math.imul(M1, b2);
    a2 = z2k ^ a3; a3 = z3c;
    b2 = z2k ^ b3; b3 = z3c;
    for (let r = 6; r < 18; r += 2) {
      const k0 = rk[r], k1 = rk[r + 1];
      const ah0 = mulhi0(a0), ah1 = mulhi1(a2), al0 = Math.imul(M0, a0), al1 = Math.imul(M1, a2);
      const bh0 = mulhi0(b0), bh1 = mulhi1(b2), bl0 = Math.imul(M0, b0), bl1 = Math.imul(M1, b2);
      a0 = ah1 ^ a1 ^ k0; a1 = al1; a2 = ah0 ^ a3 ^ k1; a3 = al0;
      b0 = bh1 ^ b1 ^ k0; b1 = bl1; b2 = bh0 ^ b3 ^ k1; b3 = bl0;
    }
    const ua = (((mulhi1(a2) ^ a1 ^ kl) >>> 5) * TWO_26 + (Math.imul(M1, a2) >>> 6) + 0.5) * INV_2_53;
    const ub = (((mulhi1(b2) ^ b1 ^ kl) >>> 5) * TWO_26 + (Math.imul(M1, b2) >>> 6) + 0.5) * INV_2_53;
    out[offset + i] = ua < U_MAX ? ua : U_MAX;
    out[offset + i + 1] = ub < U_MAX ? ub : U_MAX;
  }
  if (i < pathCount) {
    const pa = p0 ^ (pathStart + i);
    let a2 = mulhi0(pa) ^ y2k, a3 = Math.imul(M0, pa);
    let a0 = mulhi1(a2) ^ z0k, a1 = Math.imul(M1, a2);
    a2 = z2k ^ a3; a3 = z3c;
    for (let r = 6; r < 18; r += 2) {
      const ah0 = mulhi0(a0), ah1 = mulhi1(a2), al0 = Math.imul(M0, a0), al1 = Math.imul(M1, a2);
      a0 = ah1 ^ a1 ^ rk[r]; a1 = al1; a2 = ah0 ^ a3 ^ rk[r + 1]; a3 = al0;
    }
    const ua = (((mulhi1(a2) ^ a1 ^ kl) >>> 5) * TWO_26 + (Math.imul(M1, a2) >>> 6) + 0.5) * INV_2_53;
    out[offset + i] = ua < U_MAX ? ua : U_MAX;
  }
  return out;
}
