// Comprobaciones de lo simulado: ¿se parecen las trayectorias a la historia?
//
//   checkSimulation(recipe, summary, { series, fitted, aligned }) → Check[]
//   Check = { id, group, variableId?, pair?: [idA, idB], label, target, simulated,
//             format: 'pct' | 'num' | 'share', ok: true | false | null, detail }
//
// Para cada variable con histórico se comparan sus variaciones paso a paso (rendimientos
// logarítmicos si el modelo trabaja en logaritmos, diferencias si no) en el histórico y en
// una muestra de trayectorias: volatilidad, peso de las colas y asimetría (medidos con
// cuantiles, que no se disparan por un dato extremo), autocorrelación y rachas de volatilidad
// (medidas en tramos de la misma longitud que una trayectoria). Para cada par, la correlación de esas variaciones.
// `ok: null` marca una comprobación informativa (una diferencia esperable, que se explica
// en `detail`). Una comprobación que no cuadra no es un error del programa: señala una
// decisión de modelización que conviene revisar.

import { simulate } from './simulate.js';

const MAX_VALUES = 3_000_000;

function moments(a) {
  const n = a.length;
  if (n < 3) return { n, mean: NaN, std: NaN, skew: NaN, kurt: NaN };
  let m = 0;
  for (let i = 0; i < n; i++) m += a[i];
  m /= n;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - m;
    const d2 = d * d;
    s2 += d2;
    s3 += d2 * d;
    s4 += d2 * d2;
  }
  const v = s2 / n;
  const sd = Math.sqrt(v);
  return { n, mean: m, std: Math.sqrt(s2 / (n - 1)), skew: v > 0 ? s3 / n / (sd * sd * sd) : NaN, kurt: v > 0 ? s4 / n / (v * v) - 3 : NaN };
}

/**
 * Autocorrelación de orden 1 de `f(a)`, calculada dentro de bloques consecutivos de longitud
 * `block` (cada bloque con su propia media) y promediada. Así el histórico y la simulación se
 * miden sobre tramos de la misma longitud y la comparación es de igual a igual.
 */
function lag1(a, block, f = (x) => x) {
  const n = a.length;
  const size = Math.max(3, Math.min(block, n));
  let total = 0;
  let count = 0;
  for (let b = 0; b + size <= n; b += size) {
    let m = 0;
    for (let i = b; i < b + size; i++) m += f(a[i]);
    m /= size;
    let num = 0;
    let den = 0;
    for (let i = b; i < b + size; i++) {
      const d = f(a[i]) - m;
      den += d * d;
      if (i + 1 < b + size) num += d * (f(a[i + 1]) - m);
    }
    if (den > 0) { total += num / den; count++; }
  }
  return count ? total / count : NaN;
}

function quantileOf(sorted, p) {
  const n = sorted.length;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.min(n - 1, lo + 1);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

/**
 * Medidas robustas de la forma de una distribución, basadas en cuantiles (la curtosis y la
 * asimetría clásicas son muy inestables con colas gruesas: un solo dato las cambia).
 *   tail: (P99 − P1) / (P75 − P25); vale 3,45 en una normal y más cuanto más gruesas las colas.
 *   skew: (P95 + P5 − 2·P50) / (P95 − P5); 0 si es simétrica, entre −1 y 1.
 */
function shape(a) {
  const s = Float64Array.from(a).sort();
  const q = (p) => quantileOf(s, p);
  const iqr = q(0.75) - q(0.25);
  const span = q(0.95) - q(0.05);
  return {
    tail: iqr > 0 ? (q(0.99) - q(0.01)) / iqr : NaN,
    skew: span > 0 ? (q(0.95) + q(0.05) - 2 * q(0.5)) / span : NaN,
  };
}

/**
 * Forma media por tramos consecutivos de longitud `block` (la de una trayectoria). Con
 * volatilidad cambiante, las colas de todo el histórico mezclan épocas tranquilas y
 * agitadas; una trayectoria solo recorre un tramo. Medir ambos en tramos iguales compara
 * lo comparable. Con tramos de menos de 40 puntos se mide el conjunto.
 */
function shapeByBlocks(a, block) {
  const n = a.length;
  if (block < 40 || n < 2 * block) return shape(a);
  let tail = 0;
  let skew = 0;
  let k = 0;
  const maxBlocks = 400;
  const nBlocks = Math.floor(n / block);
  const stride = Math.max(1, Math.floor(nBlocks / maxBlocks));
  for (let b = 0; b < nBlocks; b += stride) {
    const sh = shape(a.subarray(b * block, (b + 1) * block));
    if (Number.isFinite(sh.tail) && Number.isFinite(sh.skew)) { tail += sh.tail; skew += sh.skew; k++; }
  }
  return k ? { tail: tail / k, skew: skew / k } : shape(a);
}

function corr(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : NaN;
}

const g = (transform) => (transform === 'log' ? Math.log : (x) => x);

/** Variaciones consecutivas del histórico en el espacio del modelo. */
function historyIncrements(series, transform) {
  const f = g(transform);
  const y = series.y;
  const out = new Float64Array(Math.max(0, y.length - 1));
  let k = 0;
  for (let i = 1; i < y.length; i++) {
    const d = f(y[i]) - f(y[i - 1]);
    if (Number.isFinite(d)) out[k++] = d;
  }
  return out.subarray(0, k);
}

/** Variaciones dentro de cada trayectoria (pasos 2…H), concatenadas por trayectoria. */
function pathIncrements(paths, nPaths, nSteps, transform) {
  const f = g(transform);
  const out = new Float64Array(nPaths * Math.max(0, nSteps - 1));
  let k = 0;
  let bad = 0;
  for (let p = 0; p < nPaths; p++) {
    const o = p * nSteps;
    for (let s = 1; s < nSteps; s++) {
      const d = f(paths[o + s]) - f(paths[o + s - 1]);
      if (Number.isFinite(d)) out[k++] = d; else { out[k++] = 0; bad++; }
    }
  }
  return { inc: out, bad };
}

/** Variaciones simultáneas de dos históricos en sus fechas comunes. */
function jointHistoryIncrements(sa, ta, sb, tb) {
  const fa = g(ta);
  const fb = g(tb);
  const xa = [];
  const xb = [];
  let i = 0;
  let j = 0;
  while (i < sa.t.length && j < sb.t.length) {
    if (sa.t[i] === sb.t[j]) { xa.push(fa(sa.y[i])); xb.push(fb(sb.y[j])); i++; j++; } else if (sa.t[i] < sb.t[j]) i++; else j++;
  }
  const da = [];
  const db = [];
  for (let k = 1; k < xa.length; k++) {
    const a = xa[k] - xa[k - 1];
    const b = xb[k] - xb[k - 1];
    if (Number.isFinite(a) && Number.isFinite(b)) { da.push(a); db.push(b); }
  }
  return { da, db };
}

function pctDiff(a, b) { return b !== 0 ? a / b - 1 : NaN; }
function n2(x, d = 2) { return Number.isFinite(x) ? x.toFixed(d).replace('.', ',').replace(/^-/, '−') : '—'; }
function p0(x) { return Number.isFinite(x) ? `${(x * 100).toFixed(0)} %` : '—'; }

export function checkSimulation(recipe, summary, { series = {}, fitted = {} } = {}) {
  void summary;
  void fitted;
  const { nPaths, nSteps } = recipe.settings;
  const nVars = recipe.variables.length;
  const checks = [];
  if (nSteps < 3) return checks;
  const P = Math.max(1, Math.min(nPaths, 1000, Math.max(20, Math.floor(MAX_VALUES / (nSteps * nVars)))));
  const sim = simulate(recipe, { pathStart: 0, pathCount: P });
  const blk = nSteps - 1;
  const incs = {};

  for (const v of recipe.variables) {
    if (v.kind !== 'dynamic') continue;
    const paths = sim[v.id];
    if (!paths) continue;
    const { inc } = pathIncrements(paths, P, nSteps, v.transform);
    incs[v.id] = inc;
    const s = series[v.id];
    const name = v.name || v.symbol;

    // Valores imposibles: negativos en una variable que nunca lo fue.
    if (v.transform !== 'log' && s && s.y.length) {
      let histNeg = 0;
      for (let i = 0; i < s.y.length; i++) if (s.y[i] <= 0) histNeg++;
      let simNeg = 0;
      for (let i = 0; i < paths.length; i++) if (paths[i] <= 0) simNeg++;
      const share = simNeg / paths.length;
      if (histNeg === 0) {
        checks.push({
          id: `neg:${v.id}`, group: 'nivel', variableId: v.id, label: `${name}: valores simulados ≤ 0`,
          target: 0, simulated: share, format: 'share', ok: share < 0.001,
          detail: share < 0.001 ? 'Como en el histórico, las trayectorias no bajan de cero.'
            : `El histórico nunca es negativo ni cero, pero el ${(share * 100).toFixed(1).replace('.', ',')} % de los valores simulados lo es. Si la variable no puede ser negativa, modelízala en logaritmos.`,
        });
      }
    }
    if (!s || s.y.length < 20) continue;

    // Nivel al final del horizonte (solo con reversión a la media): ¿a dónde vuelven?
    if (v.phi < 1) {
      const end = new Float64Array(P);
      for (let p = 0; p < P; p++) end[p] = paths[p * nSteps + nSteps - 1];
      end.sort();
      const simMed = quantileOf(end, 0.5);
      const hs = Float64Array.from(s.y).sort();
      const lo = quantileOf(hs, 0.05);
      const hi = quantileOf(hs, 0.95);
      const hMed = quantileOf(hs, 0.5);
      const okL = simMed >= lo && simMed <= hi;
      checks.push({
        id: `level:${v.id}`, group: 'nivel', variableId: v.id, label: `${name}: nivel típico al final del horizonte (mediana)`,
        target: hMed, simulated: simMed, format: 'num', ok: okL,
        detail: okL ? 'Las trayectorias terminan en torno a niveles que el histórico ha visitado con normalidad.'
          : `Las trayectorias tienden a un nivel (${n2(simMed)}) que el histórico casi nunca alcanzó (el 90 % de sus valores está entre ${n2(lo)} y ${n2(hi)}). Revisa el nivel de largo plazo del modelo: con una reversión lenta se estima con poca precisión. Puedes fijarlo a mano o anclar la senda central a una curva.`,
      });
    }

    const hInc = historyIncrements(s, v.transform);
    if (hInc.length < 20) continue;
    const mh = moments(hInc);
    const ms = moments(inc);
    const unitTxt = v.transform === 'log' ? 'rendimientos logarítmicos' : 'variaciones';

    // Volatilidad
    const dv = pctDiff(ms.std, mh.std);
    const vt = v.vol?.type || 'const';
    let okVol = Math.abs(dv) <= 0.3;
    let detVol = okVol ? `La volatilidad por paso de los ${unitTxt} simulados está en línea con la histórica.`
      : `La volatilidad simulada es un ${p0(Math.abs(dv))} ${dv > 0 ? 'mayor' : 'menor'} que la histórica.`;
    if (!okVol && vt !== 'const') {
      okVol = null;
      detVol += ' Es esperable con volatilidad cambiante: la simulación arranca de la volatilidad de hoy, no de la media histórica, y un horizonte corto no llega a volver a ella.';
    } else if (!okVol && v.jumps) {
      detVol += ' Revisa los parámetros de los saltos: son los que más mueven esta cifra.';
    } else if (!okVol) {
      detVol += ' Revisa el modelo: puede faltar un bloque (volatilidad cambiante, saltos) o sobrar estacionalidad.';
    }
    checks.push({ id: `vol:${v.id}`, group: 'volatilidad', variableId: v.id, label: `${name}: volatilidad por paso`, target: mh.std, simulated: ms.std, format: 'num', ok: okVol, detail: detVol });

    // Colas (medida robusta por cuantiles)
    const sh = shapeByBlocks(hInc, blk);
    const ss = shapeByBlocks(inc, blk);
    const dT = ss.tail / sh.tail - 1;
    const okT = Math.abs(dT) <= 0.25;
    let detT;
    if (okT) detT = 'El peso de las colas simuladas es comparable al histórico (en una normal este cociente vale 3,45).';
    else if (dT < 0) detT = 'Las colas simuladas son más finas que las históricas: los movimientos extremos salen menos de lo que se han visto. Prueba innovaciones t, empíricas o saltos.';
    else detT = 'Las colas simuladas son más gruesas que las históricas. Revisa los grados de libertad de la t o los parámetros de los saltos; con históricos cortos, las colas observadas también son inciertas.';
    checks.push({ id: `tail:${v.id}`, group: 'colas', variableId: v.id, label: `${name}: peso de las colas (rango 1–99 % entre rango 25–75 %)`, target: sh.tail, simulated: ss.tail, format: 'num', ok: okT, detail: detT });

    // Asimetría (medida robusta por cuantiles)
    const dsk = ss.skew - sh.skew;
    const okS = Math.abs(dsk) <= 0.1;
    checks.push({
      id: `skew:${v.id}`, group: 'colas', variableId: v.id, label: `${name}: asimetría (por cuantiles)`, target: sh.skew, simulated: ss.skew, format: 'num', ok: okS,
      detail: okS ? 'La asimetría simulada es comparable a la histórica.'
        : `El histórico es ${sh.skew > 0 ? 'asimétrico hacia arriba' : 'asimétrico hacia abajo'} (${n2(sh.skew)}) y la simulación no lo reproduce (${n2(ss.skew)}). Las innovaciones normales y t son simétricas; las empíricas o los saltos sí recogen asimetría.`,
    });

    // Autocorrelación de las variaciones (en tramos de la misma longitud que una trayectoria)
    const ah = lag1(hInc, blk);
    const as = lag1(inc, blk);
    const okA = Math.abs(as - ah) <= 0.1;
    checks.push({
      id: `acf:${v.id}`, group: 'dinámica', variableId: v.id, label: `${name}: autocorrelación de orden 1`, target: ah, simulated: as, format: 'num', ok: okA,
      detail: okA ? 'La dependencia entre una variación y la siguiente es la misma que en el histórico.'
        : 'La relación entre una variación y la siguiente no coincide con la histórica. Suele indicar reversión a la media o estacionalidad mal recogidas.',
    });

    // Agrupamiento de volatilidad: autocorrelación de las variaciones en valor absoluto
    const ch = lag1(hInc, blk, Math.abs);
    const cs = lag1(inc, blk, Math.abs);
    const dC = cs - ch;
    const okC = Math.abs(dC) <= 0.1;
    const detC = okC ? 'Las rachas de volatilidad simuladas son comparables a las históricas.'
      : dC < 0 ? 'En el histórico la volatilidad viene en rachas y en la simulación no (o menos). Si importa para tu uso, elige volatilidad GARCH.'
        : 'La simulación agrupa la volatilidad más que el histórico.';
    checks.push({ id: `clus:${v.id}`, group: 'volatilidad', variableId: v.id, label: `${name}: rachas de volatilidad`, target: ch, simulated: cs, format: 'num', ok: okC, detail: detC });
  }

  // Correlaciones entre pares
  const dyn = recipe.variables.filter((v) => v.kind === 'dynamic' && incs[v.id] && series[v.id]);
  for (let i = 0; i < dyn.length; i++) {
    for (let j = i + 1; j < dyn.length; j++) {
      const a = dyn[i];
      const b = dyn[j];
      const { da, db } = jointHistoryIncrements(series[a.id], a.transform, series[b.id], b.transform);
      if (da.length < 30) continue;
      const rh = corr(da, db);
      const rs = corr(incs[a.id], incs[b.id]);
      const ok = Math.abs(rs - rh) <= 0.1;
      let detail;
      if (ok) detail = 'La correlación entre las variaciones simuladas reproduce la histórica.';
      else if (recipe.dependence.mode === 'independent') detail = `Has elegido simular las variables como independientes, pero en el histórico se mueven juntas (${n2(rh)}). Si esa relación importa, elige una cópula en la pantalla Dependencia.`;
      else detail = `La correlación simulada (${n2(rs)}) se aparta de la histórica (${n2(rh)}). Puede deberse a una matriz editada a mano, a una ventana de estimación distinta o a que la relación ha cambiado con el tiempo.`;
      checks.push({
        id: `corr:${a.id}:${b.id}`, group: 'correlación', pair: [a.id, b.id], label: `${a.symbol} – ${b.symbol}: correlación de las variaciones`,
        target: rh, simulated: rs, format: 'num', ok, detail,
      });
    }
  }
  return checks;
}
