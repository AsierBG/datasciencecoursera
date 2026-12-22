// Lectura en llano del diagnóstico: convierte el objeto Diagnostics del motor en respuestas
// cortas («vaga sin ancla», «colas gruesas»…) con la cifra que las sostiene. Sin DOM ni
// Preact: son funciones puras, para poder probarlas en Node contra el motor real.
//
//   readFindings(d, rec, { unit })  → { escala, nivel, colas, volatilidad, saltos, calendario,
//                                        memoria, muestra, datos }   cada uno { tone, pill, detail }
//   levelReading(d, scale)          → cruce ADF × KPSS y lectura de reversión en una escala
//   proposedScale(d, rec)           → 'log' | 'level': la escala en la que trabajará el modelo propuesto
//   contextText(d, rec, findings)   → resumen en texto para el cajetín de IA
//
// Regla de redacción: «no se rechaza» nunca se cuenta como «se demuestra». Las respuestas
// negativas dicen «no se aprecia…», no «no hay…».

import { DIAG_THRESHOLDS as TH } from '../../../../engine/diagnostics.js';
import { FREQS, seasonalComponentsFor, stepsToDays } from '../../../../engine/core/time.js';
import { auto, int, num, pct, pval } from '../../../fmt.js';

export { TH };

export const fin = (x) => typeof x === 'number' && Number.isFinite(x);

/** ¿Se pudo calcular el contraste? */
export const testOk = (t) => !!t && fin(t.pValue);

/** p-valor con su cota cuando el contraste solo lo acota (KPSS: entre 0,01 y 0,10). */
export function pText(t) {
  if (!testOk(t)) return '—';
  if (t.pValueBound === 'upper') return `≤ ${pval(t.pValue)}`;
  if (t.pValueBound === 'lower') return `≥ ${pval(t.pValue)}`;
  return pval(t.pValue);
}

export function plural(n, one, many) {
  return `${int(n)} ${n === 1 ? one : many}`;
}

export function withUnit(x, unit, sig = 4) {
  if (!fin(x)) return '—';
  return unit ? `${auto(x, sig)} ${unit}` : auto(x, sig);
}

/** «21,4 horas», «487 sesiones»: una cantidad de pasos con la unidad de la frecuencia. */
export function stepsText(x, freq) {
  if (!fin(x)) return '—';
  const f = FREQS[freq];
  const s = num(x, x < 10 ? 1 : 0);
  if (!f) return `${s} pasos`;
  return `${s} ${Math.abs(x - 1) < 0.05 ? f.unit : f.units}`;
}

const ONE_STEP = { QH: 'un cuarto de hora', H: 'una hora', D: 'un día', B: 'una sesión', W: 'una semana', M: 'un mes', Q: 'un trimestre', Y: 'un año' };
/** «una hora», «un día»: un paso de la frecuencia, con su artículo. */
export const oneStep = (freq) => ONE_STEP[freq] || 'un paso';

/** Duración en días naturales, en la unidad que mejor se lee. */
export function spanText(days) {
  if (!fin(days) || days < 0) return '—';
  if (days < 1 / 24) return `${num(days * 1440, 0)} minutos`;
  if (days < 2) return `${num(days * 24, 1)} horas`;
  if (days < 60) return `${num(days, days < 10 ? 1 : 0)} días`;
  if (days < 548) return `${num(days / 30.4375, 1)} meses`;
  return `${num(days / 365.25, 1)} años`;
}

/** Tiempo de calendario que ocupan `steps` pasos de la frecuencia, o null si no aporta nada nuevo. */
export function calendarText(steps, freq) {
  if (!fin(steps) || !(steps > 0)) return null;
  const txt = spanText(stepsToDays(steps, freq));
  return txt === stepsText(steps, freq) ? null : txt;
}

export function join(list) {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} y ${list[list.length - 1]}`;
}

// ── Nivel: cruce ADF × KPSS ──────────────────────────────────────────────────

/** Escala de trabajo del modelo que propone el consejero (o, sin propuesta, la del diagnóstico). */
export function proposedScale(d, rec) {
  const t = rec?.steps?.find((s) => s.decision === 'transform')?.choice;
  if (t === 'log' && d?.levelLog) return 'log';
  if (t === 'none') return 'level';
  return d?.scale === 'log' && d?.levelLog ? 'log' : 'level';
}

/**
 * Lectura del nivel en una escala ('log' | 'level').
 * cross: 'yes' (ADF rechaza, KPSS no) · 'no' (ADF no rechaza, KPSS sí) · 'both' (rechazan los
 * dos) · 'none' (ninguno) · null (no calculable). `stationary` y `meanReverting` son los del
 * motor para esa escala; `fastReversion` = el cruce dice 'no' pero el motor lo deja en ambiguo
 * porque los movimientos se deshacen deprisa.
 */
export function levelReading(d, scale) {
  const f = d?.flags || {};
  const useLog = scale === 'log' && !!d?.levelLog;
  const lv = (useLog ? d.levelLog : d?.level) || {};
  const usable = testOk(lv.adf) && testOk(lv.kpss);
  const adfRejects = usable && lv.adf.reject === true;
  const kpssRejects = usable && lv.kpss.reject === true;
  let cross = null;
  if (usable) cross = adfRejects ? (kpssRejects ? 'both' : 'yes') : (kpssRejects ? 'no' : 'none');
  const stationary = (useLog ? f.stationaryLog : f.stationaryLevel) ?? f.stationary ?? 'ambiguous';
  const meanReverting = !!((useLog ? f.meanRevertingLog : f.meanRevertingLevel) ?? f.meanReverting);
  const hl = lv.ar1?.halfLifeSteps;
  const share = fin(hl) && d?.n > 0 ? hl / d.n : NaN;
  return {
    scale: useLog ? 'log' : 'level', useLog, lv, usable, adfRejects, kpssRejects, cross, stationary, meanReverting,
    tiny: !(d?.n >= TH.minObs),
    fastReversion: cross === 'no' && stationary === 'ambiguous' && meanReverting,
    halfLife: hl, halfLifeShare: share,
    // umbral de semivida que aplica el motor cuando los contrastes no deciden
    shareLimit: adfRejects ? TH.halfLifeFraction : TH.halfLifeFractionWeak,
  };
}

/** Frase que resume el cruce y la lectura final del motor en esa escala. */
export function levelSentence(lr, freq) {
  if (lr.tiny) return `Con menos de ${TH.minObs} datos ninguna señal es fiable: no se afirma nada sobre el nivel.`;
  if (!lr.usable) return 'No se han podido calcular los dos contrastes, así que no hay lectura conjunta.';
  const hl = fin(lr.halfLife) && lr.halfLife > 0 ? `${stepsText(lr.halfLife, freq)} (el ${pct(lr.halfLifeShare, lr.halfLifeShare < 0.1 ? 1 : 0)} del histórico)` : null;
  if (lr.stationary === 'yes') return 'Los dos contrastes coinciden: hay evidencia de que la serie vuelve a un nivel y no la hay en contra.';
  if (lr.stationary === 'no') return 'Los dos contrastes coinciden: no se puede descartar la raíz unitaria y hay evidencia contra la estacionariedad. La serie se comporta como si vagara sin ancla.';
  if (lr.fastReversion) return `El cruce apunta a un paseo aleatorio, pero los movimientos se deshacen deprisa${hl ? ` (semivida de ${hl})` : ''} y la razón de varianzas rechaza el paseo aleatorio. El motor lo deja en ambiguo y lo trata como reversión rápida en torno a un nivel que se ha ido desplazando.`;
  if (lr.cross !== 'both' && lr.cross !== 'none') return 'El motor no da por buena la lectura del cruce con estos datos y deja la pregunta abierta.';
  const why = lr.cross === 'both' ? 'Los dos contrastes rechazan su hipótesis y se contradicen' : 'Ninguno de los dos contrastes rechaza su hipótesis';
  if (lr.meanReverting) return `${why}: los datos no deciden por sí solos. Desempata la semivida${hl ? `, ${hl},` : ''} que queda por debajo del ${pct(lr.shareLimit, 0)} del histórico que se exige en este caso: se lee como reversión, con cautela.`;
  return `${why}: los datos no deciden por sí solos. La semivida${hl ? `, ${hl},` : ''} no es corta frente al histórico (se exige menos del ${pct(lr.shareLimit, 0)}), así que no hay base para suponer reversión.`;
}

// ── Hallazgos ────────────────────────────────────────────────────────────────

export const SEASON_SHORT = { hod: 'horario', dow: 'semanal', moy: 'anual' };
export const SEASON_LONG = { hod: 'la hora del día', dow: 'el día de la semana', moy: 'el mes del año' };
const SEASON_SCOPE = { hod: 'dentro de cada día', dow: 'dentro de cada semana', moy: '' };

/** «horario y semanal»: los patrones que el motor ha descontado antes de medir, o '' si ninguno. */
export function adjustedText(d) {
  const comps = d?.seasonallyAdjusted?.components || [];
  return comps.length ? join(comps.map((c) => SEASON_SHORT[c] || c)) : '';
}

/** Mayor autocorrelación (en valor absoluto) de los primeros `max` retardos. */
export function largestAcf(acf, max = 10) {
  let lag = 0;
  let value = NaN;
  const K = Math.min(max, (acf?.length || 0) - 1);
  for (let k = 1; k <= K; k++) {
    if (fin(acf[k]) && (!fin(value) || Math.abs(acf[k]) > Math.abs(value))) { value = acf[k]; lag = k; }
  }
  return { lag, value };
}

/** Umbral descriptivo (no es un contraste): por debajo, una autocorrelación apenas mueve nada. */
export const SMALL_ACF = 0.1;

const none = (detail) => ({ tone: 'neutral', pill: 'no se ha podido medir', detail });

/**
 * Respuestas en llano a las preguntas del diagnóstico. Cada una:
 *   { tone: 'info' (rasgo presente) | 'neutral' (no se aprecia) | 'warn' (duda o aviso) | 'good',
 *     pill: respuesta corta, detail: la cifra que la sostiene }
 */
export function readFindings(d, rec, { unit = '' } = {}) {
  const f = d?.flags || {};
  const q = d?.quality || {};
  const r = d?.returns || {};
  const n = d?.n || 0;
  const tiny = !(n >= TH.minObs);
  const out = {};

  // Escala: ¿admite logaritmos?
  const min = d?.level?.describe?.min;
  if (!n) out.escala = none('la serie no tiene valores numéricos');
  else if (d.canLog) {
    const tr = d.transform || {};
    const reserve = tr.suggested === 'level' || d.scale === 'level';
    if (reserve) {
      out.escala = {
        tone: 'warn', pill: 'logaritmos, con reservas',
        detail: tr.nearZero
          ? `todos los valores son positivos, pero la serie roza el cero (mínimo ${withUnit(min, unit)}, el ${pct(tr.minOverMedian, 1)} de la mediana)`
          : 'todos los valores son positivos, pero el tamaño de las variaciones no crece con el nivel',
      };
    } else out.escala = { tone: 'good', pill: 'admite logaritmos', detail: `todos los valores son positivos (mínimo ${withUnit(min, unit)})` };
  } else {
    const parts = [];
    if (q.zeros > 0) parts.push(plural(q.zeros, 'cero', 'ceros'));
    if (q.negatives > 0) parts.push(plural(q.negatives, 'valor negativo', 'valores negativos'));
    out.escala = { tone: 'info', pill: 'no admite logaritmos', detail: `hay ${join(parts) || 'valores no positivos'}: se trabaja con el nivel y sus diferencias` };
  }

  // Nivel: ¿vuelve a un nivel?
  const lr = levelReading(d, proposedScale(d, rec));
  const hlTxt = fin(lr.halfLife) && lr.halfLife > 0 ? `semivida de ${stepsText(lr.halfLife, d.freq)}` : null;
  const inLog = lr.useLog ? ' (en logaritmos)' : '';
  if (tiny || !lr.usable) out.nivel = none(tiny ? 'hay muy pocos datos' : 'no se han podido calcular ADF y KPSS');
  else if (lr.stationary === 'yes') {
    out.nivel = { tone: 'info', pill: 'vuelve a un nivel', detail: `ADF rechaza la raíz unitaria (p ${pText(lr.lv.adf)}) y KPSS no rechaza la estacionariedad (p ${pText(lr.lv.kpss)})${hlTxt ? ` · ${hlTxt}` : ''}${inLog}` };
  } else if (lr.stationary === 'no') {
    out.nivel = { tone: 'info', pill: 'vaga sin ancla', detail: `ADF no rechaza la raíz unitaria (p ${pText(lr.lv.adf)}) y KPSS rechaza la estacionariedad (p ${pText(lr.lv.kpss)})${inLog}` };
  } else {
    const why = lr.fastReversion ? 'ADF no descarta la raíz unitaria, pero los movimientos se deshacen deprisa'
      : lr.cross === 'both' ? 'ADF y KPSS se contradicen (los dos rechazan)' : 'ni ADF ni KPSS rechazan';
    out.nivel = lr.meanReverting
      ? { tone: 'warn', pill: 'vuelve a un nivel, con dudas', detail: `${why}${hlTxt ? `; la ${hlTxt} es corta frente al histórico` : ''}${inLog}` }
      : { tone: 'warn', pill: 'no está claro', detail: `${why}${hlTxt ? `; la ${hlTxt} no es corta frente al histórico` : ''}${inLog}` };
  }

  // Colas
  const kurt = r.jb?.excessKurtosis ?? r.describe?.kurt;
  const nu = r.tFit?.nu;
  const tailNums = [];
  if (fin(kurt)) tailNums.push(`exceso de curtosis ${num(kurt, 2)}`);
  if (fin(nu)) tailNums.push(r.tFit.atBound === 'upper' ? 'la t ajustada no se distingue de una normal' : `t ajustada con ν = ${num(nu, 1)}`);
  if (tiny || !tailNums.length) out.colas = none(tiny ? 'hay muy pocos datos' : 'no se han podido medir las colas');
  else if (f.fatTails) out.colas = { tone: 'info', pill: 'colas gruesas', detail: tailNums.join(' · ') };
  else out.colas = { tone: 'neutral', pill: 'colas parecidas a una normal', detail: tailNums.join(' · ') };

  // Volatilidad
  const arch = r.archLM;
  const lb2 = r.squared?.ljungBox;
  const volNums = [];
  if (testOk(arch)) volNums.push(`ARCH-LM p ${pText(arch)}`);
  if (testOk(lb2)) volNums.push(`Ljung-Box de los cuadrados p ${pText(lb2)}`);
  if (tiny || !volNums.length) out.volatilidad = none(tiny ? 'hay muy pocos datos' : 'no se han podido calcular los contrastes');
  else if (f.archEffects) {
    const dir = f.asymmetry && r.leverage?.direction ? ` · sube más tras las ${r.leverage.direction === 'negative' ? 'bajadas' : 'subidas'}` : '';
    out.volatilidad = { tone: 'info', pill: 'la volatilidad viene en rachas', detail: `${volNums.join(' · ')}${dir}` };
  } else out.volatilidad = { tone: 'neutral', pill: 'no se aprecian rachas', detail: volNums.join(' · ') };

  // Saltos
  const j = r.jumps || {};
  const jumpsProposed = rec?.steps?.find((s) => s.decision === 'jumps')?.choice === 'on';
  const jNums = `${plural(j.count ?? 0, 'movimiento extremo', 'movimientos extremos')} frente a ${num(j.expected, 1)} esperados con una normal`;
  if (tiny || !fin(j.threshold)) out.saltos = none(tiny ? 'hay muy pocos datos' : 'no se ha podido aplicar el filtro de saltos');
  else if (f.jumps) {
    out.saltos = jumpsProposed
      ? { tone: 'info', pill: 'hay saltos', detail: `${jNums} · ${auto(j.perYear, 3)} al año` }
      : { tone: 'info', pill: 'exceso de extremos', detail: `${jNums}; pueden ser saltos, colas gruesas o rachas de volatilidad` };
  } else out.saltos = { tone: 'neutral', pill: 'sin exceso de extremos', detail: jNums };

  // Calendario
  const s = d?.seasonality || {};
  const applicable = seasonalComponentsFor(d?.freq);
  const evaluated = ['hod', 'dow', 'moy'].filter((c) => s[c]);
  const sig = evaluated.filter((c) => s[c].significant);
  if (!evaluated.length) {
    out.calendario = none(applicable.length ? 'no hay histórico suficiente para medir ningún patrón' : 'con esta frecuencia no hay patrón de calendario que medir');
  } else if (sig.length) {
    out.calendario = {
      tone: 'info', pill: `patrón ${join(sig.map((c) => SEASON_SHORT[c]))}`,
      detail: sig.map((c) => `${SEASON_LONG[c]} explica el ${pct(s[c].strength, 1)} de la variabilidad${s[c].withinCycle && SEASON_SCOPE[c] ? ` ${SEASON_SCOPE[c]}` : ''}`).join(' · '),
    };
  } else {
    out.calendario = {
      tone: 'neutral', pill: 'no se aprecia patrón',
      detail: evaluated.map((c) => `${SEASON_LONG[c]}: explica el ${pct(s[c].strength, 1)} (p ${pval(s[c].pValue)})`).join(' · '),
    };
  }

  // Memoria de las variaciones
  const lb = r.ljungBox;
  const big = largestAcf(r.acf, lb?.lags || TH.ljungBoxLags);
  if (tiny || !testOk(lb)) out.memoria = none(tiny ? 'hay muy pocos datos' : 'no se ha podido calcular Ljung-Box');
  else if (lb.reject) {
    const size = fin(big.value) ? `la mayor autocorrelación es ${num(big.value, 2)} (retardo ${big.lag})` : '';
    out.memoria = Math.abs(big.value) >= SMALL_ACF
      ? { tone: 'info', pill: 'variaciones con memoria', detail: `Ljung-Box rechaza (p ${pText(lb)}) · ${size}` }
      : { tone: 'neutral', pill: 'memoria débil', detail: `Ljung-Box rechaza (p ${pText(lb)}), pero ${size}` };
  } else out.memoria = { tone: 'neutral', pill: 'no se aprecia memoria', detail: `Ljung-Box no rechaza (p ${pText(lb)})` };

  // Muestra
  const limit = TH.shortSample[d?.freq] ?? 250;
  const years = fin(d?.start) && fin(d?.end) ? (d.end - d.start) / (365.25 * 86_400_000) : NaN;
  const span = fin(years) && years > 0 ? ` en ${spanText(years * 365.25)}` : '';
  out.muestra = f.shortSample || tiny
    ? { tone: 'warn', pill: 'muestra corta', detail: `${plural(n, 'dato', 'datos')}${span}; lo deseable con esta frecuencia son al menos ${int(limit)}` }
    : { tone: 'good', pill: 'muestra suficiente', detail: `${plural(n, 'dato', 'datos')}${span}` };

  // Calidad de los datos
  const issues = qualityIssues(d);
  out.datos = issues.length
    ? { tone: 'warn', pill: plural(issues.length, 'aviso', 'avisos'), detail: issues.join(' · ') }
    : { tone: 'good', pill: 'sin incidencias', detail: 'sin huecos, duplicados ni variaciones atípicas' };

  return out;
}

/** Incidencias de calidad que conviene revisar en Datos, como frases cortas. */
export function qualityIssues(d) {
  const q = d?.quality || {};
  const n = d?.n || 0;
  const out = [];
  if (q.hasTimes === false && n > 0) out.push('sin fechas válidas');
  if (q.unsorted) out.push('fechas desordenadas (se han ordenado)');
  if (q.missing > 0) out.push(plural(q.missing, 'punto sin valor numérico', 'puntos sin valor numérico'));
  if (q.duplicates > 0) out.push(plural(q.duplicates, 'instante repetido', 'instantes repetidos'));
  if (q.gaps > 0) out.push(`${plural(q.gaps, 'hueco', 'huecos')} (${plural(q.missingSteps ?? 0, 'paso ausente', 'pasos ausentes')})`);
  if (q.outlierCount > 0) out.push(plural(q.outlierCount, 'variación atípica', 'variaciones atípicas'));
  if (q.constantRuns > 0 && n >= TH.minObs && q.constantRunPoints >= 0.05 * n) out.push(plural(q.constantRuns, 'racha de valores idénticos', 'rachas de valores idénticos'));
  return out;
}

export const FINDING_LABELS = {
  escala: 'Escala', nivel: 'Nivel', colas: 'Colas', volatilidad: 'Volatilidad', saltos: 'Saltos',
  calendario: 'Calendario', memoria: 'Memoria', muestra: 'Muestra', datos: 'Datos',
};
export const FINDING_ORDER = ['escala', 'nivel', 'colas', 'volatilidad', 'saltos', 'calendario', 'memoria', 'muestra', 'datos'];

/** Resumen en texto del diagnóstico, para acompañar a las preguntas al asistente. */
export function contextText(d, rec, findings, { name = '', unit = '' } = {}) {
  if (!d) return '';
  const lines = [`Diagnóstico de «${name}» tal como lo muestra la pestaña (lectura en llano y cifra):`];
  for (const k of FINDING_ORDER) if (findings[k]) lines.push(`- ${FINDING_LABELS[k]}: ${findings[k].pill} — ${findings[k].detail}`);
  const r = d.returns || {};
  lines.push(`Variaciones medidas como ${r.kind === 'log' ? 'rendimientos logarítmicos' : `diferencias${unit ? ` (${unit})` : ''}`}${d.seasonallyAdjusted ? `, una vez descontado el patrón ${join(d.seasonallyAdjusted.components.map((c) => SEASON_SHORT[c]))}` : ''}.`);
  for (const sc of d.levelLog ? ['log', 'level'] : ['level']) {
    const lr = levelReading(d, sc);
    if (!lr.usable) continue;
    lines.push(`Nivel ${sc === 'log' ? 'en logaritmos' : 'sin transformar'}: ADF p ${pText(lr.lv.adf)} (${lr.adfRejects ? 'rechaza' : 'no rechaza'} la raíz unitaria), KPSS p ${pText(lr.lv.kpss)} (${lr.kpssRejects ? 'rechaza' : 'no rechaza'} la estacionariedad), φ = ${num(lr.lv.ar1?.phi, 4)}, semivida ${fin(lr.halfLife) ? stepsText(lr.halfLife, d.freq) : 'no definida'}; lectura del motor: ${lr.stationary === 'yes' ? 'estacionaria' : lr.stationary === 'no' ? 'no estacionaria' : 'ambigua'}${lr.meanReverting ? ', con reversión' : ', sin reversión'}.`);
  }
  if (d.notes?.length) lines.push(`Notas del motor: ${d.notes.join(' ')}`);
  if (rec?.primary?.name) lines.push(`Propuesta del consejero: ${rec.primary.name}.`);
  return lines.join('\n');
}
