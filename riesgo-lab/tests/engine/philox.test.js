// Tests de core/philox.js: vectores conocidos de Philox4x32-10, exactitud de las
// multiplicaciones (frente a BigInt), construcción del uniforme, rellenos masivos,
// semillas y valores de referencia calculados con la réplica en Python (nucleo.py).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  philox4x32, uniformAt, normalAt, fillUniformSteps, fillNormalSteps, fillUniformPaths,
  seedToU32, hashString32, deriveSeed, STREAM, KEY1, U_MIN, U_MAX,
} from '../../app/src/engine/core/philox.js';
import { normInv } from '../../app/src/engine/core/special.js';

const hex = (o) => Array.from(o, (x) => x.toString(16).padStart(8, '0')).join(' ');

/** Implementación de referencia con BigInt (independiente de la del módulo). */
function philoxBig(c, k) {
  const M0 = 0xD2511F53n, M1 = 0xCD9E8D57n, mask = 0xFFFFFFFFn;
  let [x0, x1, x2, x3] = c.map(BigInt);
  let [a, b] = k.map(BigInt);
  for (let r = 0; r < 10; r++) {
    const p0 = M0 * x0, p1 = M1 * x2;
    const n0 = (p1 >> 32n) ^ x1 ^ a, n2 = (p0 >> 32n) ^ x3 ^ b;
    x1 = p1 & mask; x3 = p0 & mask; x0 = n0; x2 = n2;
    a = (a + 0x9E3779B9n) & mask;
    b = (b + 0xBB67AE85n) & mask;
  }
  return [x0, x1, x2, x3].map(Number);
}

/** Generador congruencial sencillo para elegir entradas de prueba. */
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s; };
}

test('philox4x32: vectores de prueba conocidos (Random123)', () => {
  const out = new Uint32Array(4);
  assert.equal(hex(philox4x32(0, 0, 0, 0, 0, 0, out)), '6627e8d5 e169c58d bc57ac4c 9b00dbd8');
  const f = 0xffffffff;
  assert.equal(hex(philox4x32(f, f, f, f, f, f, out)), '408f276d 41c83b0e a20bc7c6 6d5451fd');
  assert.equal(hex(philox4x32(0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344, 0xa4093822, 0x299f31d0, out)),
    'd16cfe09 94fdcceb 5001e420 24126ea1');
});

test('philox4x32: multiplicaciones exactas (coincide con BigInt en 20 000 entradas)', () => {
  const rnd = lcg(12345);
  const out = new Uint32Array(4);
  for (let i = 0; i < 20000; i++) {
    // mezcla de palabras llenas y palabras pequeñas (contadores reales)
    const small = i % 3 === 0;
    const c = [small ? rnd() % 5000 : rnd(), small ? rnd() % 100000 : rnd(), small ? rnd() % 2000 : rnd(), small ? 0 : rnd()];
    const k = [rnd(), rnd()];
    philox4x32(c[0], c[1], c[2], c[3], k[0], k[1], out);
    assert.deepEqual(Array.from(out), philoxBig(c, k));
  }
});

test('uniformAt: 27 + 26 bits, +0,5, /2^53, dentro de (0, 1)', () => {
  const out = new Uint32Array(4);
  const rnd = lcg(99);
  for (let i = 0; i < 2000; i++) {
    const seed = rnd(), step = rnd() % 10000, path = rnd(), stream = rnd() % 0x100000, draw = i % 4 === 0 ? rnd() % 7 : 0;
    philox4x32(step, path, stream, draw, seed, KEY1, out);
    const expected = Math.min(((out[0] >>> 5) * 67108864 + (out[1] >>> 6) + 0.5) / 9007199254740992, 1 - 2 ** -53);
    const u = uniformAt(seed, step, path, stream, draw);
    assert.equal(u, expected);
    assert.ok(u > 0 && u < 1);
  }
  assert.equal(U_MAX, 1 - 2 ** -53);
  assert.equal(U_MIN, 2 ** -54);
  assert.ok(Number.isFinite(normInv(U_MAX)) && Number.isFinite(normInv(U_MIN)));
});

test('valores de referencia compartidos con Python (nucleo.py)', () => {
  // [semilla, paso, trayectoria, flujo, tirada, uniforme, normal] calculados con nucleo.uniformes / normal_inversa
  const ref = [
    [20260101, 0, 0, 0, 0, 0.3567053457206189, -0.3672793020968584],
    [20260101, 1, 0, 0, 0, 0.5631459866645028, 0.1589503051723274],
    [20260101, 0, 1, 0, 0, 0.1034446817579418, -1.262165157009484],
    [20260101, 0, 0, 16, 0, 0.34617935898226954, -0.39565613700090474],
    [0, 0, 0, 0, 0, 0.33963323467674916, -0.41346430513409166],
    [4294967295, 89, 4999, 1048560, 0, 0.44366205815007603, -0.14169095933069717],
    [123456789, 2159, 999, 35, 0, 0.9096434114086729, 1.338562388776389],
    [7, 5, 4000000000, 1048562, 3, 0.9132804774317276, 1.3612362397127613],
  ];
  for (const [seed, step, path, stream, draw, u, z] of ref) {
    assert.equal(uniformAt(seed, step, path, stream, draw), u);
    const zz = normalAt(seed, step, path, stream, draw);
    assert.ok(Math.abs(zz - z) <= 4e-16 * Math.abs(z), `normal ${zz} vs ${z}`);
  }
});

test('fillUniformSteps / fillUniformPaths / fillNormalSteps coinciden con uniformAt', () => {
  const rnd = lcg(2024);
  for (let rep = 0; rep < 200; rep++) {
    const seed = rnd();
    const path = rep % 4 === 0 ? 4294967295 - (rnd() % 10) : rnd() % 1000000;
    const stream = rep % 3 === 0 ? rnd() : rnd() % 0x100000;
    const draw = rep % 2 ? 0 : rnd() % 5;
    const n = 1 + (rnd() % 97);
    const off = rep % 5;
    const buf = new Float64Array(n + off + 2).fill(-1);
    assert.equal(fillUniformSteps(buf, seed, path, stream, n, draw, off), buf);
    for (let k = 0; k < n; k++) assert.equal(buf[off + k], uniformAt(seed, k, path, stream, draw));
    for (let i = 0; i < off; i++) assert.equal(buf[i], -1);
    assert.equal(buf[off + n], -1);

    const step = rnd() % 50000;
    const p0 = rep % 2 ? rnd() % 1000000 : 4294967200;
    buf.fill(-1);
    fillUniformPaths(buf, seed, step, stream, p0, n, draw, off);
    for (let i = 0; i < n; i++) assert.equal(buf[off + i], uniformAt(seed, step, p0 + i, stream, draw));
    assert.equal(buf[off + n], -1);

    buf.fill(-1);
    fillNormalSteps(buf, seed, path, stream, n, draw, off);
    for (let k = 0; k < n; k++) assert.equal(buf[off + k], normalAt(seed, k, path, stream, draw));
  }
  // valores por defecto de tirada y desplazamiento
  const a = new Float64Array(7);
  fillUniformSteps(a, 5, 3, STREAM.T_MIX, 7);
  for (let k = 0; k < 7; k++) assert.equal(a[k], uniformAt(5, k, 3, STREAM.T_MIX));
});

test('calidad estadística: uniformes y normales, y flujos sin correlación', () => {
  const n = 200000;
  const u = new Float64Array(n), v = new Float64Array(n), z = new Float64Array(n);
  fillUniformSteps(u, 20260101, 0, 0, n);
  fillUniformSteps(v, 20260101, 0, 1, n);           // flujo contiguo
  fillNormalSteps(z, 20260101, 1, 0, n);            // trayectoria contigua
  let su = 0, suu = 0, suv = 0, sv = 0, sz = 0, szz = 0, sz3 = 0, sz4 = 0, lag = 0, min = 1, max = 0;
  for (let i = 0; i < n; i++) {
    su += u[i]; suu += u[i] * u[i]; sv += v[i]; suv += u[i] * v[i];
    sz += z[i]; szz += z[i] * z[i]; sz3 += z[i] ** 3; sz4 += z[i] ** 4;
    if (i > 0) lag += (u[i] - 0.5) * (u[i - 1] - 0.5);
    if (u[i] < min) min = u[i];
    if (u[i] > max) max = u[i];
  }
  const mu = su / n, varU = suu / n - mu * mu;
  assert.ok(min > 0 && max < 1);
  assert.ok(Math.abs(mu - 0.5) < 4 * Math.sqrt(1 / 12 / n), `media ${mu}`);
  assert.ok(Math.abs(varU - 1 / 12) < 0.001, `varianza ${varU}`);
  const corrUV = (suv / n - mu * (sv / n)) / (1 / 12);
  assert.ok(Math.abs(corrUV) < 4 / Math.sqrt(n), `correlación entre flujos ${corrUV}`);
  assert.ok(Math.abs(lag / n / (1 / 12)) < 4 / Math.sqrt(n), 'autocorrelación entre pasos');
  const mz = sz / n, vz = szz / n - mz * mz;
  assert.ok(Math.abs(mz) < 4 / Math.sqrt(n), `media normal ${mz}`);
  assert.ok(Math.abs(vz - 1) < 0.015, `varianza normal ${vz}`);
  assert.ok(Math.abs(sz3 / n) < 0.03, 'asimetría');
  assert.ok(Math.abs(sz4 / n - 3) < 0.08, 'curtosis');
  // equidistribución: ji-cuadrado sobre 64 celdas
  const cells = new Float64Array(64);
  for (let i = 0; i < n; i++) cells[Math.floor(u[i] * 64)]++;
  let chi = 0;
  for (let c = 0; c < 64; c++) chi += (cells[c] - n / 64) ** 2 / (n / 64);
  assert.ok(chi < 120, `ji-cuadrado ${chi} (63 g. l.)`);
});

test('semillas: enteros, cadenas y derivadas', () => {
  assert.equal(seedToU32(20260101), 20260101);
  assert.equal(seedToU32('20260101'), 20260101);
  assert.equal(seedToU32(' 42 '), 42);
  assert.equal(seedToU32(-1), 4294967295);
  assert.equal(seedToU32('-3'), 4294967293);
  assert.equal(seedToU32(2 ** 32 + 5), 5);
  assert.equal(seedToU32(557.9), 557);
  assert.equal(seedToU32(null), 0);
  assert.equal(seedToU32(undefined), 0);
  assert.equal(seedToU32(NaN), 0);
  assert.equal(seedToU32(12345678901234567890n), Number(12345678901234567890n % 4294967296n));
  // FNV-1a de 32 bits: vectores estándar
  assert.equal(hashString32(''), 0x811c9dc5);
  assert.equal(hashString32('a'), 0xe40c292c);
  assert.equal(hashString32('foobar'), 0xbf9cf968);
  // UTF-8 (mismos valores que nucleo.semilla32)
  assert.equal(seedToU32('hola'), 2999341463);
  assert.equal(seedToU32('á€😀'), 4010940110);
  // derivadas: deterministas, distintas por etiqueta y de la original
  const d1 = deriveSeed(20260101, 'convexidad');
  assert.equal(d1, deriveSeed('20260101', 'convexidad'));
  assert.notEqual(d1, deriveSeed(20260101, 'otra'));
  assert.notEqual(d1, 20260101);
  assert.ok(Number.isInteger(d1) && d1 >= 0 && d1 <= 4294967295);
});

test('flujos de la sección 5', () => {
  assert.equal(STREAM.SHOCK, 0);
  assert.equal(STREAM.JUMP_COUNT, 1);
  assert.equal(STREAM.JUMP_SIZE, 2);
  assert.equal(STREAM.PER_PATH, 3);
  assert.equal(STREAM.PER_VARIABLE, 16);
  assert.equal(STREAM.T_MIX, 0xFFFF0);
  assert.equal(STREAM.HIST_ROW, 0xFFFF1);
  assert.equal(STREAM.HIST_RESTART, 0xFFFF2);
  assert.equal(KEY1, 0x4C414231);
});

test('rendimiento del relleno masivo (informativo)', (t) => {
  const H = 1 << 14;
  const buf = new Float64Array(H);
  for (let rep = 0; rep < 40; rep++) fillUniformSteps(buf, 1, rep, 0, H);
  let best = 0;
  for (let trial = 0; trial < 5; trial++) {
    const t0 = performance.now();
    for (let rep = 0; rep < 200; rep++) fillUniformSteps(buf, 1, rep, 5, H);
    best = Math.max(best, (200 * H) / (performance.now() - t0) * 1000);
  }
  t.diagnostic(`fillUniformSteps: ${(best / 1e6).toFixed(1)} millones de uniformes por segundo`);
  assert.ok(best > 2e6, 'el camino rápido debe superar con holgura los 2 M/s incluso con la máquina cargada');
});
