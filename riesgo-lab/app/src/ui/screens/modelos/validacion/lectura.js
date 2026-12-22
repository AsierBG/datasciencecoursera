// Lectura de la validación: de los números (contrastes sobre los residuos, resultado del
// backtest) a respuestas en llano, con su nivel y con lo que conviene probar si algo falla.
// Lógica pura, sin interfaz: la usan las piezas de la pestaña Validación.
//
//   assumedDist(summary)                    distribución que el modelo supone para las innovaciones
//   deriveResiduals(view, assumed, freq)    arrays y medidas derivadas de los residuos (pesado: memoizar)
//   readResiduals({ summary, derived, freq })   las tres respuestas + la conclusión + qué probar
//   readBacktest(bt, unit)                  lectura del backtest: PIT, independencia, sesgo y matices del veredicto
//   howToRead(ids, lead)                    texto «Cómo leerlo» a partir de las fichas de TESTS
//   kupiecRange(n, p)                       nº de fallos con los que Kupiec no rechaza
//   pitShape(pit), biasReading(origins)     forma del histograma PIT y sesgo de la mediana
//   testState(t), pText(p)                  estado de un contraste al 5 % y su p-valor escrito
//   validationContext(…)                    resumen de texto para el cajetín de Claude
//
// Niveles de una respuesta: 'good' (no se ve nada), 'minor' (un contraste rechaza, pero la
// desviación es pequeña), 'warn' (queda algo), 'info' (no aplica o es así por construcción),
// 'na' (no se ha podido calcular).

import { TESTS } from '../../../../content/index.js';
import { normal, stdT } from '../../../../engine/core/dist.js';
import { acf } from '../../../../engine/core/stats.js';
import { periodsPerYear, seasonalComponentsFor } from '../../../../engine/core/time.js';
import { int, num, pct, signed } from '../../../fmt.js';

export const ALPHA = 0.05;
const CHI2_1_95 = 3.841458820694124;
const SMALL_ACF = 0.05;         // por debajo de esto una autocorrelación no cambia una simulación
const VOL_NAMES = { const: 'constante', ewma: 'EWMA', garch: 'GARCH(1,1)', gjr: 'GJR-GARCH', egarch: 'EGARCH' };

const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/** 'ok' (no rechaza), 'reject' (rechaza al 5 %) o 'na' (sin p-valor). */
export function testState(t) {
  if (!t || !fin(t.pValue)) return 'na';
  return t.pValue < ALPHA ? 'reject' : 'ok';
}

/** "p = 0,032" o "p < 0,001". */
export function pText(p) {
  if (!fin(p)) return 'p sin calcular';
  return p < 0.001 ? 'p < 0,001' : `p = ${num(p, 3)}`;
}

/** "Q = 8,31 · p = 0,599" */
function statLine(label, t, statName = 'estadístico') {
  if (!t || !fin(t.pValue)) return `${label}: no se ha podido calcular`;
  const bits = [label];
  if (fin(t.stat)) bits.push(`${statName} = ${num(t.stat, 2)}`);
  bits.push(pText(t.pValue));
  return bits.join(' · ');
}

// ── Distribución supuesta ────────────────────────────────────────────────────

/**
 * Distribución que el modelo supone para los residuos estandarizados.
 * kind: 'normal' | 't' | 'empirical'. Con 'empirical' no hay supuesto: `dist` es la normal
 * y solo sirve de referencia para comparar.
 */
export function assumedDist(summary) {
  const innov = (summary && summary.innov) || {};
  const spec = (summary && summary.spec) || {};
  const kind = innov.dist || spec.dist || 'normal';
  if (kind === 't') {
    if (fin(innov.nu) && innov.nu > 2) {
      return { kind: 't', nu: innov.nu, dist: stdT(innov.nu), name: `t de Student con ν = ${num(innov.nu, 1)}`, curve: `t de Student estandarizada (ν = ${num(innov.nu, 1)})`, jumps: false };
    }
    return { kind: 't', nu: null, dist: normal(0, 1), name: 't de Student', curve: 'Normal estándar (referencia)', broken: true, jumps: false };
  }
  if (kind === 'empirical') return { kind: 'empirical', nu: null, dist: normal(0, 1), name: 'normal', curve: 'Normal estándar (referencia)', jumps: false };
  return { kind: 'normal', nu: null, dist: normal(0, 1), name: 'normal', curve: 'Normal estándar', jumps: !!spec.jumps };
}

// ── Medidas derivadas de los residuos ────────────────────────────────────────

function quantileSorted(s, p) {
  const n = s.length;
  if (!n) return NaN;
  const h = (n - 1) * Math.min(1, Math.max(0, p));
  const i = Math.floor(h);
  return i + 1 < n ? s[i] + (h - i) * (s[i + 1] - s[i]) : s[n - 1];
}

/** Retardos que se dibujan en la autocorrelación, según la frecuencia de la serie. */
export function acfLags(freq, n) {
  const byFreq = { QH: 100, H: 50, D: 35, B: 30, W: 26, M: 24, Q: 12, Y: 8 };
  return Math.max(1, Math.min(byFreq[freq] || 30, Math.floor(n / 4)));
}

function maxAbs(r, upTo) {
  let best = { value: NaN, lag: null };
  const K = Math.min(upTo, r.length - 1);
  for (let k = 1; k <= K; k++) {
    const v = r[k];
    if (fin(v) && (!(Math.abs(best.value) >= Math.abs(v)))) best = { value: v, lag: k };
  }
  return best;
}

/**
 * Cuantiles teóricos para QQPlot. El componente interpola linealmente un vector ordenado
 * en las posiciones de Blom p_i = (i + 0,625)/(n + 0,25). Con 8n + 3 valores, esas
 * posiciones caen justo en los índices 8i + 5: ahí se pone el cuantil exacto (también en
 * las colas, donde interpolar una rejilla uniforme lo estropearía) y entre medias se
 * interpola.
 */
export function theoreticalQuantiles(n, quantile) {
  const M = 8 * n + 3;
  const out = new Float64Array(M);
  for (let i = 0; i < n; i++) {
    const j = 8 * i + 5;
    const v = quantile((i + 0.625) / (n + 0.25));
    out[j] = v;
    if (i > 0) {
      const a = out[j - 8];
      for (let k = 1; k < 8; k++) out[j - 8 + k] = a + ((v - a) * k) / 8;
    }
  }
  for (let j = 1; j <= 4; j++) {
    out[j] = quantile(j / (M - 1));
    out[M - 1 - j] = quantile(1 - j / (M - 1));
  }
  out[0] = 2 * out[1] - out[2];
  out[M - 1] = 2 * out[M - 2] - out[M - 3];
  return out;
}

const TAIL_PROBS = [0.01, 0.05, 0.95, 0.99];

/**
 * Compara los cuantiles de las colas con los de la distribución supuesta. El error típico
 * de un cuantil muestral es √(p(1−p)/n)/f(q): con él se sabe si la diferencia cabe en el azar.
 */
function tailCheck(sorted, dist) {
  const n = sorted.length;
  return TAIL_PROBS.map((p) => {
    const tailCount = Math.min(p, 1 - p) * n;
    const sample = quantileSorted(sorted, p);
    const theo = dist.quantile(p);
    const se = Math.sqrt((p * (1 - p)) / n) / dist.pdf(theo);
    const z = (sample - theo) / se;
    const rel = (sample - theo) / Math.abs(theo);
    // «más pesada»: el cuantil de la muestra queda más lejos del centro que el supuesto
    const heavier = p < 0.5 ? sample < theo : sample > theo;
    const enough = tailCount >= 5;
    return { p, sample, theo, se, z, rel, enough, off: enough && Math.abs(z) > 2.5 && Math.abs(rel) > 0.08, heavier };
  });
}

/**
 * Todo lo que se calcula una vez a partir de los residuos (puede haber decenas de miles):
 * cuadrados, autocorrelaciones, muestra ordenada, proporción fuera de ±2 y ±3, colas y
 * cuantiles teóricos para el gráfico QQ.
 */
export function deriveResiduals(view, assumed, freq) {
  const z = view && view.z;
  if (!z || !z.length) return null;
  const m = z.length;
  const z2 = new Float64Array(m);
  const absZ = new Float64Array(m);
  let n = 0;
  let out2 = 0;
  let out3 = 0;
  let iMax = -1;
  for (let i = 0; i < m; i++) {
    const v = z[i];
    z2[i] = v * v;
    const a = Math.abs(v);
    absZ[i] = a;
    if (!Number.isFinite(v)) continue;
    n++;
    if (a > 2) out2++;
    if (a > 3) out3++;
    if (iMax < 0 || a > Math.abs(z[iMax])) iMax = i;
  }
  if (n < 4) return null;
  const sorted = Float64Array.from(z).filter((v) => Number.isFinite(v)).sort();
  const lags = acfLags(freq, n);
  const dist = assumed.dist;
  let theoretical = null;
  if (assumed.kind === 't' && !assumed.broken) {
    try { theoretical = theoreticalQuantiles(sorted.length, dist.quantile); } catch { theoretical = null; }
  }
  // Densidad supuesta para superponer al histograma.
  const lo = Math.min(-4.5, sorted[0]);
  const hi = Math.max(4.5, sorted[sorted.length - 1]);
  const G = 241;
  const cx = new Float64Array(G);
  const cy = new Float64Array(G);
  for (let i = 0; i < G; i++) { cx[i] = lo + ((hi - lo) * i) / (G - 1); cy[i] = dist.pdf(cx[i]); }
  return {
    n, m, z2, absZ, sorted, lags,
    acfZ: acf(z, lags), acfZ2: acf(z2, lags),
    shares: { out2: out2 / n, out3: out3 / n, exp2: 2 * (1 - dist.cdf(2)), exp3: 2 * (1 - dist.cdf(3)) },
    extreme: iMax >= 0 ? { i: iMax, z: z[iMax], t: view.t ? view.t[iMax] : NaN } : null,
    tails: tailCheck(sorted, dist),
    theoretical,
    curve: { x: cx, y: cy },
  };
}

// ── Lectura de los residuos ──────────────────────────────────────────────────

const PILL = { good: 'good', minor: 'info', warn: 'warn', info: 'info', na: 'neutral' };

const CALENDAR_LAGS = { QH: { 96: 'un día' }, H: { 24: 'un día', 48: 'dos días', 168: 'una semana' }, D: { 7: 'una semana' }, B: { 5: 'una semana' }, M: { 12: 'un año' }, Q: { 4: 'un año' } };

function readMemory(rd, derived, freq) {
  const t = rd.lbZ;
  const st = testState(t);
  const L = (t && t.lags) || 10;
  const meta = [statLine(`Ljung–Box sobre los residuos (${L} retardos)`, t, 'Q')];
  const top = derived ? maxAbs(derived.acfZ, L) : { value: NaN, lag: null };
  if (fin(top.value)) meta.push(`mayor autocorrelación: ${num(top.value, 3)} (retardo ${top.lag})`);
  // El contraste mira los primeros retardos; el gráfico llega más lejos y puede enseñar un pico de calendario.
  const peak = derived ? maxAbs(derived.acfZ, derived.lags) : { value: NaN, lag: null };
  const far = fin(peak.value) && peak.lag > L && Math.abs(peak.value) > Math.max(0.1, Math.abs(top.value || 0));
  const cal = far && CALENDAR_LAGS[freq] ? CALENDAR_LAGS[freq][peak.lag] : null;
  if (far) meta.push(`más allá, en el gráfico: ${num(peak.value, 3)} en el retardo ${peak.lag}${cal ? ` (${cal})` : ''}`);
  const farNote = far ? ` En el gráfico hay un pico mayor en el retardo ${peak.lag}${cal ? `, ${cal}: queda patrón de calendario sin recoger` : ''}.` : '';
  if (st === 'na') return { level: 'na', tone: PILL.na, pill: 'sin calcular', answer: 'No se ha podido calcular el contraste con estos residuos.', meta };
  if (st === 'ok') {
    return { level: far ? 'warn' : 'good', tone: far ? PILL.warn : PILL.good, pill: far ? 'queda memoria' : 'no se aprecia', meta, calendar: far && !!cal,
      answer: `${far ? 'En los primeros retardos no' : 'No'} hay evidencia de memoria: el contraste no rechaza que las ${L} primeras autocorrelaciones de los residuos sean cero.${farNote}` };
  }
  if (!far && fin(top.value) && Math.abs(top.value) < SMALL_ACF) {
    return { level: 'minor', tone: PILL.minor, pill: 'muy poca', meta, top,
      answer: `El contraste rechaza, pero la memoria que queda es mínima: la mayor autocorrelación es ${num(top.value, 3)}. Con ${int(derived.n)} residuos se detectan desviaciones que no cambian una simulación.` };
  }
  return { level: 'warn', tone: PILL.warn, pill: 'queda memoria', meta, top, calendar: far && !!cal,
    answer: `Queda memoria: el contraste rechaza que las ${L} primeras autocorrelaciones sean cero${fin(top.value) ? `. La mayor es ${num(top.value, 2)}, en el retardo ${top.lag}` : ''}. Parte del movimiento de un paso se anticipa con los anteriores y el modelo no lo recoge.${farNote}` };
}

function readClusters(rd, derived) {
  const a = rd.lbZ2;
  const b = rd.archLM;
  const sa = testState(a);
  const sb = testState(b);
  const L = (a && a.lags) || 10;
  const meta = [
    statLine(`Ljung–Box sobre los residuos al cuadrado (${L} retardos)`, a, 'Q'),
    statLine(`ARCH-LM (${(b && b.lags) || 5} retardos)`, b, 'LM'),
  ];
  const top = derived ? maxAbs(derived.acfZ2, L) : { value: NaN, lag: null };
  if (fin(top.value)) meta.push(`mayor autocorrelación de los cuadrados: ${num(top.value, 3)} (retardo ${top.lag})`);
  if (sa === 'na' && sb === 'na') return { level: 'na', tone: PILL.na, pill: 'sin calcular', answer: 'No se han podido calcular los contrastes con estos residuos.', meta };
  const rejects = (sa === 'reject' ? 1 : 0) + (sb === 'reject' ? 1 : 0);
  if (rejects === 0) {
    const both = sa === 'ok' && sb === 'ok';
    return { level: 'good', tone: PILL.good, pill: 'no se aprecian', meta,
      answer: both
        ? 'No hay evidencia de rachas: ninguno de los dos contrastes rechaza que el tamaño de los residuos sea imprevisible.'
        : 'No hay evidencia de rachas en el contraste que se ha podido calcular.' };
  }
  const who = rejects === 2 ? 'Los dos contrastes rechazan' : sa === 'reject' ? 'Ljung–Box sobre los cuadrados rechaza' : 'ARCH-LM rechaza';
  if (fin(top.value) && Math.abs(top.value) < SMALL_ACF) {
    return { level: 'minor', tone: PILL.minor, pill: 'muy pocas', meta, top,
      answer: `${who}, pero lo que queda es mínimo: la mayor autocorrelación de los cuadrados es ${num(top.value, 3)}. Con ${int(derived.n)} residuos se detectan desviaciones sin importancia práctica.` };
  }
  // Un contraste rechaza por poco y el otro no: indicio, no evidencia.
  const pRej = sa === 'reject' ? a.pValue : b.pValue;
  if (rejects === 1 && pRej >= 0.01) {
    return { level: 'minor', tone: PILL.minor, pill: 'indicios débiles', meta, top,
      answer: `${who} por poco (${pText(pRej)}) y ${sa === 'reject' ? 'ARCH-LM' : 'Ljung–Box sobre los cuadrados'} no rechaza. Puede quedar alguna racha, pero la evidencia es débil: míralo en el gráfico de autocorrelación de los cuadrados antes de cambiar nada.` };
  }
  const lead = rejects === 2 ? 'los dos contrastes rechazan' : who;
  return { level: 'warn', tone: PILL.warn, pill: 'quedan rachas', meta, top,
    answer: `Quedan rachas de volatilidad: ${lead} que el tamaño de los residuos sea imprevisible${rejects === 1 ? ' (el otro no)' : ''}. A un residuo grande le siguen otros grandes más a menudo de lo que el modelo espera.` };
}

function tailsLine(tails, assumedName) {
  const by = new Map(tails.map((t) => [t.p, t]));
  const one = (p, label) => {
    const t = by.get(p);
    return t && t.enough ? `${label}: ${num(t.sample, 2)} (${assumedName}: ${num(t.theo, 2)})` : null;
  };
  const bits = [one(0.01, 'percentil 1'), one(0.05, 'percentil 5'), one(0.95, 'percentil 95'), one(0.99, 'percentil 99')].filter(Boolean);
  return bits.length ? bits.join(' · ') : null;
}

function describeTails(tails) {
  const off = tails.filter((t) => t.off);
  if (!off.length) return null;
  const left = off.filter((t) => t.p < 0.5);
  const right = off.filter((t) => t.p > 0.5);
  const side = (arr, name) => (arr.length ? `la cola ${name} es más ${arr.every((t) => t.heavier) ? 'pesada' : arr.every((t) => !t.heavier) ? 'ligera' : 'irregular'} de lo supuesto` : null);
  const parts = [side(left, 'izquierda'), side(right, 'derecha')].filter(Boolean);
  const allHeavier = off.every((t) => t.heavier);
  const allLighter = off.every((t) => !t.heavier);
  return { text: parts.join(' y '), bothSides: left.length > 0 && right.length > 0, oneSide: left.length === 0 || right.length === 0, allHeavier, allLighter };
}

function readShape(rd, derived, assumed) {
  const jb = rd.jb;
  const sj = testState(jb);
  const moments = jb && fin(jb.skew) && fin(jb.kurt) ? `asimetría ${num(jb.skew, 2)} · exceso de curtosis ${num(jb.kurt, 2)}` : null;
  const meta = [];
  const tails = derived ? derived.tails : null;
  const tl = tails ? tailsLine(tails, assumed.kind === 'empirical' ? 'una normal' : 'supuesto') : null;

  if (assumed.kind === 'empirical') {
    if (moments) meta.push(moments);
    if (tl) meta.push(tl);
    return { level: 'info', tone: PILL.info, pill: 'por construcción', meta,
      answer: `Aquí no hay forma que comprobar: el modelo no supone ninguna distribución, sortea entre estos mismos residuos${derived ? ` (${int(derived.n)})` : ''}. Lo que conviene mirar es si son suficientes y si unos pocos extremos mandan sobre las colas.` };
  }

  if (assumed.kind === 'normal') {
    meta.push(statLine('Jarque–Bera', jb, 'JB'));
    if (moments) meta.push(moments);
    if (tl) meta.push(tl);
    const extra = assumed.jumps ? ' Con saltos, los residuos se calculan con la distribución completa del modelo (shock ordinario más saltos) y deben ser normales si el modelo es correcto.' : '';
    if (sj === 'na') return { level: 'na', tone: PILL.na, pill: 'sin calcular', answer: 'No se ha podido calcular el contraste con estos residuos.', meta };
    if (sj === 'ok') {
      return { level: 'good', tone: PILL.good, pill: 'compatible', meta,
        answer: `Compatible con la normal supuesta: Jarque–Bera no rechaza que la asimetría y el exceso de curtosis sean cero.${extra}` };
    }
    const skew = fin(jb.skew) ? jb.skew : 0;
    const kurt = fin(jb.kurt) ? jb.kurt : 0;
    if (Math.abs(skew) < 0.25 && Math.abs(kurt) < 0.5) {
      return { level: 'minor', tone: PILL.minor, pill: 'casi', meta,
        answer: `Jarque–Bera rechaza la normal, pero la desviación es pequeña (asimetría ${num(skew, 2)}, exceso de curtosis ${num(kurt, 2)}). Con ${derived ? int(derived.n) : 'tantos'} residuos basta muy poco para rechazar.${extra}` };
    }
    const fat = (kurt * kurt) / 4 >= skew * skew;
    const what = kurt < 0 && fat ? 'colas más ligeras que la normal' : fat ? 'colas más gruesas que la normal' : `una cola más pesada que la otra (asimetría ${num(skew, 2)})`;
    return { level: 'warn', tone: PILL.warn, pill: 'no es normal', meta, issue: fat ? (kurt < 0 ? 'thin' : 'fat') : 'skew',
      answer: `No tienen la forma supuesta: Jarque–Bera rechaza la normal y los residuos muestran ${what}${fat ? ` (exceso de curtosis ${num(kurt, 2)})` : ''}. Los movimientos extremos son ${kurt < 0 && fat ? 'menos' : 'más'} frecuentes de lo que el modelo simulará.${extra}` };
  }

  // t de Student: no se exige normalidad; se juzga contra la t ajustada.
  const jbNote = sj === 'reject'
    ? `Jarque–Bera rechaza la normal (${pText(jb.pValue)}): con colas t es lo esperado, no un defecto.`
    : sj === 'ok' ? `Jarque–Bera ni siquiera rechaza la normal (${pText(jb.pValue)}): puede que la t no haga falta.` : '';
  if (moments) meta.push(moments);
  if (tl) meta.push(tl);
  if (assumed.broken || !tails) {
    return { level: 'na', tone: PILL.na, pill: 'sin calcular', meta,
      answer: `No se ha podido comparar con la t de Student supuesta${assumed.broken ? ' (faltan sus grados de libertad)' : ''}. ${jbNote}`.trim() };
  }
  if (!tails.some((t) => t.enough)) {
    return { level: 'na', tone: PILL.na, pill: 'pocos datos', meta,
      answer: `Hay muy pocos residuos para juzgar las colas con números: mira el gráfico QQ. ${jbNote}`.trim() };
  }
  const d = describeTails(tails);
  if (!d) {
    return { level: 'good', tone: PILL.good, pill: 'compatible', meta,
      answer: `Compatibles con la ${assumed.name}: los percentiles extremos de los residuos coinciden con los supuestos dentro del margen de error. Es una comprobación orientativa: míralo también en el gráfico QQ. ${jbNote}`.trim() };
  }
  return { level: 'warn', tone: PILL.warn, pill: 'se aparta', meta, issue: d.allLighter ? 'thin' : d.oneSide ? 'skew' : 'fat',
    answer: `Se apartan de la ${assumed.name}: ${d.text}. Míralo en el gráfico QQ. ${jbNote}`.trim() };
}

function memoryAdvice(spec, freq, years) {
  // El patrón mensual solo se puede estimar con al menos dos años de histórico.
  const available = seasonalComponentsFor(freq).filter((c) => c !== 'moy' || !fin(years) || years >= 2);
  const seasonal = available.length > 0;
  const tail = 'Si su tamaño es pequeño en el gráfico de autocorrelación, puedes convivir con ella.';
  if (spec.mean !== 'ar1') {
    return `**Media.** Prueba la reversión a la media: un paseo aleatorio supone que cada cambio es imprevisible y no puede recoger memoria.${seasonal ? ' Si la serie tiene un patrón de calendario, añade también la **estacionalidad**.' : ''}`;
  }
  if (!spec.seasonality && seasonal) {
    return '**Estacionalidad.** La memoria que queda tras una reversión a la media suele ser un patrón de calendario (hora, día de la semana, mes). Actívala y vuelve a mirar.';
  }
  if (spec.seasonality) {
    const names = { hod: 'la hora del día', dow: 'el día de la semana', moy: 'el mes' };
    const used = spec.seasonality.components || [];
    const missing = available.filter((c) => !used.includes(c)).map((c) => names[c]);
    if (missing.length) {
      return `**Estacionalidad.** El patrón de calendario no incluye ${joinList(missing)}: prueba a ${missing.length === 1 ? 'añadirlo' : 'añadirlos'}. Si la memoria sigue ahí, es de un tipo que estos modelos no recogen (por ejemplo, la inercia de un paso al siguiente). ${tail}`;
    }
    return `**Media y estacionalidad.** El patrón de calendario ya usa todos sus componentes: la memoria que queda es de un tipo que estos modelos no recogen (por ejemplo, la inercia de un paso al siguiente). ${tail}`;
  }
  return `**Media.** La memoria que queda es de un tipo que la reversión a la media no recoge. ${tail}`;
}

function clusterAdvice(spec, nObs) {
  if (spec.vol === 'const' && spec.jumps) {
    return '**Volatilidad.** Los saltos explican picos aislados, no rachas. Si las rachas pesan más que los picos, cambia los saltos por **GARCH** (no se pueden combinar).';
  }
  if (spec.vol === 'const') {
    return `**Volatilidad.** Elige **GARCH**${fin(nObs) && nObs < 250 ? ' (o EWMA, que no estima parámetros, porque el histórico es corto)' : ''}: una volatilidad constante no puede reproducir épocas tranquilas y épocas agitadas.`;
  }
  if (spec.vol === 'ewma') return '**Volatilidad.** Pasa de EWMA a **GARCH**, que estima cuánto dura una racha en lugar de fijarlo de antemano.';
  if (spec.vol === 'garch') return '**Volatilidad.** Prueba **GJR-GARCH** o **EGARCH**, por si la volatilidad reacciona distinto a las bajadas que a las subidas.';
  return '**Volatilidad.** Ya usas un modelo asimétrico, el más flexible de los disponibles. Lo que queda puede venir de un cambio de régimen o de unos pocos días extremos: búscalos en el gráfico de residuos antes de tocar nada.';
}

function shapeAdvice(spec, shape, clustersWarn) {
  const first = clustersWarn && spec.vol === 'const'
    ? ' Hazlo después de arreglar la volatilidad: parte de las colas gruesas desaparece al filtrar con GARCH.' : '';
  if (spec.dist === 't') {
    if (shape.issue === 'thin') return '**Innovaciones.** La t supone colas más gruesas de las que hay: prueba la normal o las **empíricas**.';
    return '**Innovaciones.** Prueba las **empíricas**: reutilizan estos residuos tal cual y conservan colas desiguales que la t, simétrica, no puede dar.';
  }
  if (spec.jumps) return `**Innovaciones.** Los saltos no bastan para describir las colas. Revisa su calibración o prueba GARCH con **t de Student**.${first}`;
  if (shape.issue === 'skew') return `**Innovaciones.** Elige las **empíricas**, que conservan la asimetría; si son unos pocos puntos muy alejados, valora los saltos.${first}`;
  if (shape.issue === 'thin') return '**Innovaciones.** Las colas son más ligeras que la normal. Rara vez merece cambiar nada: la normal será algo prudente.';
  return `**Innovaciones.** Elige la **t de Student**, con colas más gruesas que la normal, o las **empíricas** si las dos colas son distintas.${first}`;
}

function joinList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

/**
 * Las tres respuestas del panel y la conclusión.
 * @returns {{ memory, clusters, shape, overall: { level, tone, pill, title, text, advice: string[] } }}
 */
export function readResiduals({ summary, derived, freq }) {
  const rd = (summary && summary.residualDiagnostics) || {};
  const spec = (summary && summary.spec) || {};
  const assumed = assumedDist(summary);
  const f = freq || summary?.freq;
  const memory = readMemory(rd, derived, f);
  const clusters = readClusters(rd, derived);
  const shape = readShape(rd, derived, assumed);

  // Con rachas de volatilidad sin recoger, Ljung–Box sobre los residuos rechaza de más: la
  // volatilidad va primero y la memoria se vuelve a mirar después.
  const volFirst = clusters.level === 'warn' && memory.level === 'warn';
  if (volFirst) {
    memory.answer += ' Ojo: mientras queden rachas de volatilidad, este contraste rechaza de más.';
  }
  const issues = [];
  const advice = [];
  if (clusters.level === 'warn') { issues.push('rachas de volatilidad'); advice.push(clusterAdvice(spec, summary?.nObs)); }
  if (memory.level === 'warn') {
    issues.push('memoria en los residuos');
    advice.push(volFirst
      ? '**Media.** No la toques todavía: con rachas de volatilidad sin recoger, Ljung–Box rechaza de más y esta memoria puede desaparecer sola. Arregla primero la volatilidad y vuelve a mirar.'
      : memoryAdvice(spec, f, fin(summary?.nSeries) ? summary.nSeries / periodsPerYear(f) : NaN));
  }
  if (shape.level === 'warn') {
    issues.push(shape.issue === 'thin' ? 'colas más ligeras que las supuestas' : shape.issue === 'skew' ? 'una asimetría que la distribución supuesta no tiene' : 'colas más gruesas que las supuestas');
    advice.push(shapeAdvice(spec, shape, clusters.level === 'warn'));
  }
  const all = [memory, clusters, shape];
  const minors = all.filter((x) => x.level === 'minor').length;
  const missing = all.filter((x) => x.level === 'na').length;
  let overall;
  if (issues.length) {
    overall = { level: 'warn', tone: 'warn', pill: issues.length === 1 ? 'queda algo por explicar' : 'quedan cosas por explicar',
      title: `El modelo deja sin explicar ${joinList(issues)}`,
      text: `${issues.length === 1 ? 'Es algo concreto y señala' : 'Son cosas concretas y cada una señala'} un bloque del modelo. Cámbialo en la pestaña Modelo, vuelve a calibrar y mira aquí si desaparece.`,
      advice };
  } else if (missing === all.length) {
    overall = { level: 'na', tone: 'neutral', pill: 'sin calcular', title: 'No se han podido calcular los contrastes', text: 'Con estos residuos no hay números que leer. Mira los gráficos y, si el histórico es muy corto, desconfía de cualquier conclusión.', advice: [] };
  } else if (minors) {
    overall = { level: 'minor', tone: 'good', pill: 'muy poco por explicar',
      title: 'El modelo deja muy poco sin explicar',
      text: `${minors === 1 ? 'Hay un rechazo' : 'Hay algún rechazo'}, pero por poco o por desviaciones pequeñas que no cambian una simulación. Con cuatro contrastes al 5 %, que alguno rechace por azar tampoco es raro. No merece complicar el modelo: añadir bloques hasta que todo pase es otra forma de sobreajustar. Falta la segunda prueba, fuera de la muestra.`,
      advice: [] };
  } else {
    overall = { level: 'good', tone: 'good', pill: 'nada evidente',
      title: 'El modelo no deja nada evidente sin explicar',
      text: `${shape.level === 'info' ? 'Los residuos no muestran memoria ni rachas de volatilidad.' : missing ? 'En lo que se ha podido calcular, los residuos se comportan como ruido.' : 'Los residuos no muestran memoria ni rachas de volatilidad, y su forma es compatible con la supuesta.'} Eso no demuestra que el modelo sea el correcto: significa que estos contrastes no encuentran nada en su contra. Falta la segunda prueba, fuera de la muestra.`,
      advice: [] };
  }
  return { memory, clusters, shape, overall, assumed, volName: VOL_NAMES[spec.vol] || spec.vol };
}

// ── «Cómo leerlo» a partir de las fichas ─────────────────────────────────────

const NOT_A_TEST = new Set(['qq', 'cobertura', 'pit']);

/** Texto enriquecido con la ficha de uno o varios contrastes de TESTS. */
export function howToRead(ids, lead) {
  const parts = [];
  if (lead) parts.push(lead);
  const list = ids.filter((id) => TESTS && TESTS[id]);
  for (const id of list) {
    const t = TESTS[id];
    const plain = NOT_A_TEST.has(id);
    if (list.length > 1) parts.push(`**${t.name}.** ${t.question}`);
    if (t.h0) parts.push(`**${plain && id !== 'pit' ? 'Referencia' : 'Hipótesis nula'}.** ${t.h0}`);
    if (t.read && t.read.reject) parts.push(`**${plain ? 'Si se aparta' : 'Si se rechaza (p < 0,05)'}.** ${t.read.reject}`);
    if (t.read && t.read.keep) parts.push(`**${plain ? 'Si coincide' : 'Si no se rechaza'}.** ${t.read.keep}`);
    if (t.caveat) parts.push(`**Cuándo engaña.** ${t.caveat}`);
  }
  return parts.join('\n\n');
}

// ── Backtest ─────────────────────────────────────────────────────────────────

const xlogy = (x, y) => (x === 0 ? 0 : x * Math.log(y));

/** Estadístico de Kupiec para x fallos en n pruebas con probabilidad teórica p. */
function kupiecStat(x, n, p) {
  const pi = x / n;
  const ll0 = xlogy(n - x, 1 - p) + xlogy(x, p);
  const ll1 = xlogy(n - x, 1 - pi) + xlogy(x, pi);
  return Math.max(0, -2 * (ll0 - ll1));
}

/** Nº de fallos (mínimo y máximo) con los que Kupiec no rechaza al 5 %. null si no hay ninguno. */
export function kupiecRange(n, p) {
  if (!(n > 0) || !(p > 0 && p < 1)) return null;
  let lo = null;
  let hi = null;
  for (let x = 0; x <= n; x++) {
    if (kupiecStat(x, n, p) <= CHI2_1_95) { if (lo === null) lo = x; hi = x; }
  }
  return lo === null ? null : { lo, hi };
}

/**
 * Forma del histograma PIT con dos medidas sencillas: cuánto cae en la mitad central (entre
 * el 25 % y el 75 %; se espera la mitad) y el percentil medio (se espera 0,5). zCenter y zMean
 * son las desviaciones en errores típicos; `strong` usa el umbral habitual (2) y `mild`, uno
 * más bajo para describir la forma cuando el contraste de uniformidad ya ha rechazado.
 */
export function pitShape(pit) {
  const n = pit ? pit.length : 0;
  if (n < 5) return null;
  let center = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) { const u = pit[i]; if (u >= 0.25 && u <= 0.75) center++; sum += u; }
  const centerShare = center / n;
  const mean = sum / n;
  const zCenter = (centerShare - 0.5) / Math.sqrt(0.25 / n);
  const zMean = (mean - 0.5) / Math.sqrt(1 / (12 * n));
  const forms = (thr) => ({
    width: zCenter > thr ? 'hump' : zCenter < -thr ? 'u' : null,
    tilt: zMean > thr ? 'high' : zMean < -thr ? 'low' : null,
  });
  return { n, centerShare, mean, zCenter, zMean, strong: forms(2), mild: forms(1.3) };
}

/** Sesgo: error medio (real − mediana simulada) y si cabe en el azar. */
export function biasReading(origins) {
  const rows = (origins || []).filter((o) => o && fin(o.realized) && fin(o.median));
  const n = rows.length;
  if (n < 3) return null;
  let s = 0;
  let above = 0;
  for (const o of rows) { const e = o.realized - o.median; s += e; if (e > 0) above++; }
  const mean = s / n;
  let v = 0;
  for (const o of rows) { const e = o.realized - o.median - mean; v += e * e; }
  const sd = Math.sqrt(v / (n - 1));
  const se = sd / Math.sqrt(n);
  const t = se > 0 ? mean / se : NaN;
  return { n, mean, se, t, above, aboveShare: above / n, significant: fin(t) && Math.abs(t) > 2 };
}

const BT_TONE = { good: 'good', warn: 'warn', bad: 'critical' };
const BT_PILL = { good: 'supera la prueba', warn: 'con reservas', bad: 'no la supera' };

function readPit(bt, shape) {
  const st = testState(bt.pitTest);
  const meta = [];
  if (bt.pitTest && fin(bt.pitTest.pValue)) meta.push(`Kolmogorov–Smirnov: D = ${num(bt.pitTest.stat, 3)} · ${pText(bt.pitTest.pValue)}`);
  if (shape) meta.push(`en la mitad central (entre el percentil 25 y el 75): ${pct(shape.centerShare, 0)}; se espera el 50 % · percentil medio: ${num(shape.mean * 100, 0)}; se espera 50`);
  const describe = (f) => {
    const out = [];
    if (f && f.width === 'u') out.push('Hay demasiados valores en los extremos (forma de U): las distribuciones simuladas eran estrechas.');
    if (f && f.width === 'hump') out.push('Hay demasiados valores en el centro (forma de campana): las distribuciones simuladas eran anchas.');
    if (f && f.tilt === 'high') out.push('El valor real cae sobre todo en la parte alta de lo simulado: la senda central quedó baja.');
    if (f && f.tilt === 'low') out.push('El valor real cae sobre todo en la parte baja de lo simulado: la senda central quedó alta.');
    return out;
  };
  if (st === 'na') return { level: 'na', tone: 'neutral', pill: 'sin calcular', answer: 'No se ha podido calcular el contraste de uniformidad.', meta };
  if (st === 'ok') {
    const forms = describe(shape && shape.strong);
    return { level: 'good', tone: 'good', pill: 'compatible', meta,
      answer: `Los percentiles en los que cayó el valor real son compatibles con un reparto uniforme: el contraste no rechaza.${forms.length ? ` Aun así, el histograma apunta algo. ${forms.join(' ')}` : ''}` };
  }
  const forms = describe(shape && shape.mild);
  return { level: 'warn', tone: 'warn', pill: 'no es uniforme', meta,
    answer: `El contraste rechaza que los percentiles se repartan de forma uniforme. ${forms.length ? forms.join(' ') : 'El histograma no tiene una forma clara.'}` };
}

function readIndependence(bt) {
  const t = bt.independence;
  if (!t || !fin(t.pValue)) {
    return { level: 'na', tone: 'neutral', pill: 'sin calcular', meta: [],
      answer: 'No se ha podido calcular: hace falta que el intervalo del 90 % tenga al menos un fallo y un acierto.' };
  }
  const meta = [`Christoffersen (fallos del intervalo del 90 %): LR = ${num(t.stat, 2)} · ${pText(t.pValue)}`];
  const overlap = bt.overlapping ? ' Con ventanas solapadas los fallos vecinos comparten datos: tómalo como orientativo.' : '';
  if (t.pValue >= ALPHA) return { level: 'good', tone: 'good', pill: 'repartidos', meta, answer: `No hay evidencia de que los fallos del intervalo del 90 % lleguen agrupados.${overlap}` };
  return { level: 'warn', tone: 'warn', pill: 'en racha', meta,
    answer: `Los fallos del intervalo del 90 % llegan agrupados: tras un fallo es más probable otro. Suele indicar que el modelo tarda en adaptarse cuando cambia la volatilidad.${overlap}` };
}

function readBias(bt, unit) {
  const b = biasReading(bt.origins);
  if (!b) return { level: 'na', tone: 'neutral', pill: 'sin calcular', meta: [], answer: 'No se ha podido calcular el sesgo.' };
  const u = unit ? ` ${unit}` : '';
  const rel = bt.bias && fin(bt.bias.relative) ? `${pct(Math.abs(bt.bias.relative), 1)} del nivel` : null;
  const meta = [`error medio (real − mediana simulada): ${signed(b.mean, 2)}${u}${rel ? ` · ${rel}` : ''} · el real superó a la mediana en ${b.above} de ${b.n} orígenes`];
  const overlap = bt.overlapping ? ' Con ventanas solapadas, el margen de error real es mayor que el calculado.' : '';
  if (!b.significant) return { level: 'good', tone: 'good', pill: 'no se aprecia', meta, above: b.mean > 0, answer: `La mediana simulada no queda sistemáticamente por encima ni por debajo de lo que ocurrió: la diferencia media cabe en el azar.${overlap}` };
  return { level: 'warn', tone: 'warn', pill: 'hay sesgo', meta, above: b.mean > 0,
    answer: `Lo que ocurrió quedó de media ${b.mean > 0 ? 'por encima' : 'por debajo'} de la mediana simulada, más de lo que explica el azar. Revisa la senda central del modelo: la deriva o el nivel de largo plazo.${overlap}` };
}

/**
 * Lectura completa de un BacktestResult. El veredicto del motor mira solo la cobertura; aquí
 * se le añaden los matices de los demás contrastes para no dar por bueno lo que no lo es.
 * @returns {{ level, tone, pill, caveats: string[], pit, independence, bias, pitValues, shape }}
 */
export function readBacktest(bt, unit = '') {
  if (!bt) return null;
  const level = (bt.verdict && bt.verdict.level) || 'warn';
  const pitValues = bt.pit && bt.pit.length ? bt.pit : Float64Array.from((bt.origins || []).map((o) => o.pit).filter((x) => fin(x)));
  const shape = pitShape(pitValues);
  const pit = readPit(bt, shape);
  const independence = readIndependence(bt);
  const bias = readBias(bt, unit);
  const caveats = [];
  if (level === 'good') {
    for (const c of bt.coverage || []) {
      if (testState(c.kupiec) !== 'reject') continue;
      caveats.push(`Kupiec rechaza el intervalo del ${pct(c.nominal, 0)}: ${c.misses} ${c.misses === 1 ? 'fallo' : 'fallos'} de ${c.n}, ${c.empirical < c.nominal ? 'demasiados (banda estrecha)' : 'demasiado pocos (banda ancha)'}${bt.overlapping ? '. Con ventanas solapadas el contraste exagera: cuenta como independientes pruebas que no lo son' : ''}`);
    }
  }
  if (pit.level === 'warn') caveats.push('la distribución simulada entera no cuadra con lo ocurrido (histograma PIT)');
  // Con ventanas solapadas los fallos salen agrupados por construcción: no cuenta como matiz.
  if (independence.level === 'warn' && !bt.overlapping) caveats.push('los fallos del intervalo del 90 % llegan en racha');
  if (bias.level === 'warn') caveats.push(`lo ocurrido quedó de media ${bias.above ? 'por encima' : 'por debajo'} de la mediana simulada`);
  const mixed = level === 'good' && caveats.length > 0;
  return {
    level, caveats, pit, independence, bias, pitValues, shape,
    tone: mixed ? 'warn' : (BT_TONE[level] || 'warn'),
    pill: mixed ? 'la supera con matices' : (BT_PILL[level] || 'con reservas'),
  };
}

// ── Contexto para Claude ─────────────────────────────────────────────────────

/** Resumen de texto de lo que muestra la pestaña (para el cajetín de IA). */
export function validationContext({ variable, summary, reading, derived, bt, btFresh, nSteps }) {
  const L = [];
  L.push(`VALIDACIÓN DE «${variable.name}» (${variable.symbol})`);
  if (reading) {
    L.push('Residuos estandarizados (dentro de la muestra):');
    L.push(`- ¿Queda memoria? ${reading.memory.pill}. ${reading.memory.meta.join('; ')}`);
    L.push(`- ¿Quedan rachas de volatilidad? ${reading.clusters.pill}. ${reading.clusters.meta.join('; ')}`);
    L.push(`- ¿Tienen la forma supuesta (${reading.assumed.kind === 'empirical' ? 'empírica: sin supuesto' : reading.assumed.name})? ${reading.shape.pill}. ${reading.shape.meta.join('; ')}`);
    if (derived) L.push(`- Fuera de ±2: ${pct(derived.shares.out2, 1)} (supuesto ${pct(derived.shares.exp2, 1)}); fuera de ±3: ${pct(derived.shares.out3, 2)} (supuesto ${pct(derived.shares.exp3, 2)}); ${int(derived.n)} residuos.`);
    L.push(`- Conclusión de la app: ${reading.overall.title}.${reading.overall.advice.length ? ` Sugerencias: ${reading.overall.advice.join(' ').replace(/\*\*/g, '')}` : ''}`);
  } else {
    L.push('Residuos: sin calcular.');
  }
  if (summary && summary.derived) {
    const d = summary.derived;
    const bits = [];
    if (fin(d.persistence)) bits.push(`persistencia de la volatilidad ${num(d.persistence, 3)}`);
    if (fin(d.annualVolNow)) bits.push(`volatilidad anualizada actual ${num(d.annualVolNow, 3)}`);
    if (fin(d.annualVol)) bits.push(`de largo plazo ${num(d.annualVol, 3)}`);
    if (bits.length) L.push(`- ${bits.join(', ')} (en el espacio del modelo).`);
  }
  if (bt) {
    L.push(`Backtest (fuera de la muestra)${btFresh ? '' : ' — OJO: hecho con una versión anterior del modelo'}: ${bt.nOrigins} orígenes, horizonte ${bt.horizon} pasos, ${bt.nPaths} trayectorias por origen, recalibrando cada ${bt.refitEvery}${bt.overlapping ? `; ventanas solapadas${fin(bt.effectiveOrigins) ? ` (equivalen a unas ${num(bt.effectiveOrigins, 0)} pruebas independientes)` : ''}` : ''}.`);
    for (const c of bt.coverage || []) {
      L.push(`- Intervalo ${pct(c.nominal, 0)}: dentro ${pct(c.empirical, 1)}, ${c.misses} fallos de ${c.n}; Kupiec ${c.kupiec ? pText(c.kupiec.pValue) : 'p n/d'}.`);
    }
    if (bt.pitTest) L.push(`- PIT (Kolmogorov-Smirnov): ${pText(bt.pitTest.pValue)}.`);
    if (bt.independence) L.push(`- Christoffersen (independencia de los fallos del 90 %): ${pText(bt.independence.pValue)}.`);
    if (bt.bias) L.push(`- Sesgo: error medio (real − mediana) ${signed(bt.bias.meanError, 3)}, ${fin(bt.bias.relative) ? pct(bt.bias.relative, 2) : 'n/d'} del nivel.`);
    if (bt.verdict) L.push(`- Veredicto de la app (solo cobertura): ${bt.verdict.text}`);
    const rb = readBacktest(bt);
    if (rb && rb.caveats.length) L.push(`- Matices: ${rb.caveats.join('; ')}.`);
    for (const n of bt.notes || []) L.push(`- Nota: ${n}`);
    if (fin(nSteps)) L.push(`- El usuario quiere simular ${nSteps} pasos; el backtest valida a ${bt.horizon}.`);
  } else {
    L.push(`Backtest: todavía no se ha lanzado.${fin(nSteps) ? ` El usuario quiere simular ${nSteps} pasos.` : ''}`);
  }
  return L.join('\n');
}
