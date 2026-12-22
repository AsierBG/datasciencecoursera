// Las siete preguntas del diagnóstico. Todas siguen el mismo guion, para que el patrón se
// aprenda: lo que se ve (gráficos) → lo que dicen las cifras (veredictos) → qué implica para
// el modelo. Cada cuerpo recibe `ctx` (ver diagnostico.js) y solo se monta con su sección abierta.

import { html, useMemo, useState } from '../../../../../vendor/htm-preact.js';
import { BLOCKS, TESTS } from '../../../../content/index.js';
import { normal, studentT } from '../../../../engine/core/dist.js';
import { FREQS, seasonalComponentsFor } from '../../../../engine/core/time.js';
import { navigate } from '../../../store.js';
import { Button, DataTable, Explain, Notice, Segmented, Stat, Stats, Term, Verdict } from '../../../components.js';
import { AcfChart, BarChart, Histogram, LineChart, QQPlot } from '../../../charts.js';
import { auto, date, dateFor, int, MONTH_ABBR, num, pct, pval, signed } from '../../../fmt.js';
import {
  SEASON_LONG, SMALL_ACF, TH, calendarText, fin, largestAcf, levelReading, levelSentence, oneStep, plural, proposedScale,
  stepsText, testOk, withUnit,
} from './read.js';
import {
  Charts, CrossTable, Deferred, Hypothesis, Implies, Missing, PlainVerdict, Step, TestVerdict, howToRead, pillFor,
} from './parts.js';

const DOW_SHORT = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];

const GROW_MORE = `En la escala adecuada, el tamaño de los cambios no depende del nivel: la correlación queda cerca de cero. Si los cambios absolutos crecen con el nivel y los logarítmicos no, toca logaritmo. Si los absolutos no dependen del nivel y los logarítmicos se encogen cuando el precio sube, toca nivel.

**Cuándo engaña.** Mide una tendencia media de todo el histórico: una crisis con precios altos y muy volátiles la empuja hacia el logaritmo aunque el resto del tiempo no lo pida.`;

/** Serie de dos puntos para dibujar una línea horizontal de referencia. */
function flat(t, value) {
  if (!t || !t.length || !fin(value)) return null;
  return { t: Float64Array.of(t[0], t[t.length - 1]), y: Float64Array.of(value, value) };
}

function extentOf(a) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < (a?.length || 0); i++) {
    const v = a[i];
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [NaN, NaN];
}

// ═════════════════════════════════════════════════════════════════════════════
// 1 · ¿Cómo es la serie?
// ═════════════════════════════════════════════════════════════════════════════

export function SerieBody({ ctx, findings }) {
  const { d, series, name, unit, freq } = ctx;
  const [log, setLog] = useState(false);
  const q = d.quality || {};
  const ds = d.level?.describe || {};
  const tr = d.transform || {};
  const lineSeries = useMemo(() => (series ? [{ name, t: series.t, y: series.y }] : []), [series, name]);
  const outliers = q.outliers || [];
  const marks = useMemo(() => outliers.slice(0, 3).map((o) => ({ t: o.t, label: `atípico · ${date(o.t)}` })), [d]);

  const cd = tr.volLevelCorr?.diff;
  const cl = tr.volLevelCorr?.log;
  let grow = null;
  if (d.canLog && fin(cd) && fin(cl)) {
    const lim = TH.volLevelCorr;
    if (cd > lim && Math.abs(cl) < Math.abs(cd)) {
      grow = { tone: 'info', pill: 'crecen con el nivel', answer: `Sí. Cuando el precio está alto, los cambios absolutos son mayores (correlación ${num(cd, 2)}), y medidos en logaritmos esa dependencia casi desaparece (${num(cl, 2)}). Es la firma de una serie cuya escala natural es la logarítmica.` };
    } else if (cl < -lim && Math.abs(cd) < Math.abs(cl)) {
      grow = { tone: 'warn', pill: 'no crecen con el nivel', answer: `No. Los cambios absolutos apenas dependen del nivel (correlación ${num(cd, 2)}) y, medidos en logaritmos, se encogen cuando el precio sube (${num(cl, 2)}). Apunta a modelizar el nivel, sin transformar.` };
    } else {
      grow = { tone: 'neutral', pill: 'sin relación clara', answer: `No hay una relación clara entre el tamaño de los cambios y el nivel (${num(cd, 2)} en diferencias, ${num(cl, 2)} en logaritmos): este criterio no inclina la balanza.` };
    }
  }

  const f = findings.escala;
  let logAnswer;
  if (!d.n) logAnswer = 'La serie no tiene valores numéricos.';
  else if (!d.canLog) logAnswer = `No. Hay ${[q.zeros > 0 ? plural(q.zeros, 'cero', 'ceros') : null, q.negatives > 0 ? plural(q.negatives, 'valor negativo', 'valores negativos') : null].filter(Boolean).join(' y ')}, y el logaritmo no existe para ellos. Se trabaja con el nivel y con sus diferencias, en ${unit || 'las unidades de la variable'}.`;
  else if (tr.nearZero) logAnswer = `Sí, pero con reservas. Todos los valores son positivos, pero la serie roza el cero (mínimo ${withUnit(ds.min, unit)}, el ${pct(tr.minOverMedian, 1)} de la mediana). En logaritmos, esos tramos se convierten en caídas y rebotes enormes que inflan la volatilidad y las colas${d.scale === 'level' ? ': por eso el resto del diagnóstico se ha hecho en niveles.' : '.'}`;
  else if (tr.suggested === 'level') logAnswer = `Sí, pero con reservas. Todos los valores son positivos (mínimo ${withUnit(ds.min, unit)}), aunque el tamaño de las variaciones no crece con el nivel, que es lo que justifica el logaritmo.`;
  else logAnswer = `Sí. Todos los valores son positivos (mínimo ${withUnit(ds.min, unit)}): se puede modelizar el logaritmo, y entonces las variaciones se leen como porcentajes y las trayectorias nunca cruzan el cero.`;

  const tb = BLOCKS?.transform?.options || {};
  const logMore = [
    tb.log ? `**${tb.log.label}.** ${tb.log.chooseWhen} ${tb.log.avoidWhen}` : null,
    tb.none ? `**${tb.none.label}.** ${tb.none.chooseWhen} ${tb.none.avoidWhen}` : null,
  ].filter(Boolean).join('\n\n');

  const fd = findings.datos;
  const runs = q.constantRuns > 0 ? ` · rachas de valores idénticos ${int(q.constantRuns)} (la más larga, de ${int(q.longestConstantRun)})` : '';

  return html`
    <${Step} kicker="Lo que se ve">El histórico tal cual, antes de transformar nada. Busca tendencias, épocas distintas, ciclos y picos.<//>
    <${Deferred} height=${360}>
      <${LineChart} title=${`${name}: el nivel`} subtitle=${`${int(d.n)} datos · del ${dateFor(d.start, freq)} al ${dateFor(d.end, freq)}`}
        series=${lineSeries} freq=${freq} unit=${unit} marks=${marks} logScale=${log} height=${320}
        tools=${d.canLog ? html`<button type="button" class="chart-btn" id="diag-escala-log" aria-pressed=${log ? 'true' : 'false'}
          onClick=${() => setLog((v) => !v)}>Escala logarítmica</button>` : null}
        caption=${marks.length
          ? `${marks.length === 1 ? 'La marca vertical señala la variación más anómala' : `Las marcas verticales señalan las ${marks.length} variaciones más anómalas`}: saltos de un dato al siguiente a más de ${TH.outlierRobustZ} desviaciones robustas de lo habitual.`
          : `No hay ninguna variación anómala que marcar: ningún salto de un dato al siguiente se aparta más de ${TH.outlierRobustZ} desviaciones robustas de lo habitual.`} />
    <//>
    <${Stats} ruled>
      <${Stat} label="Mínimo" value=${auto(ds.min)} unit=${unit} />
      <${Stat} label="Mediana" value=${auto(ds.median)} unit=${unit} term="mediana" />
      <${Stat} label="Media" value=${auto(ds.mean)} unit=${unit} />
      <${Stat} label="Máximo" value=${auto(ds.max)} unit=${unit} />
      <${Stat} label="Desviación típica" value=${auto(ds.std)} unit=${unit} term="desviacion_tipica" />
      <${Stat} label="De P5 a P95" value=${`${auto(ds.p5, 3)} a ${auto(ds.p95, 3)}`} unit=${unit} sub="el 90 % central de los datos" term="percentil" />
    <//>

    <${Step} kicker="Lo que dicen las cifras" />
    <div class="dg-verdicts">
      <${Verdict} question="¿Admite logaritmos?" term="transformacion_log" tone=${f.tone} verdict=${f.pill} answer=${logAnswer}
        meta=${d.n ? `ceros ${int(q.zeros ?? 0)} · negativos ${int(q.negatives ?? 0)} · mínimo ${auto(ds.min)}${fin(tr.minOverMedian) ? ` · mínimo / mediana ${pct(tr.minOverMedian, 1)}` : ''}` : null}
        more=${logMore} />
      ${grow ? html`<${Verdict} question="¿Crecen las variaciones con el nivel?" tone=${grow.tone}
        verdict=${pillFor(grow.tone, grow.pill)} answer=${grow.answer}
        meta=${`correlación de Spearman entre |cambio| y nivel previo: ${num(cd, 3)} con diferencias · ${num(cl, 3)} con rendimientos logarítmicos · umbral ±${num(TH.volLevelCorr, 2)}`}
        more=${GROW_MORE} />` : null}
      <${Verdict} question="¿Hay datos que conviene revisar?" tone=${fd.tone} verdict=${fd.pill}
        answer=${fd.tone === 'good' ? 'No. No se han encontrado huecos, instantes repetidos ni variaciones anómalas.' : `Sí: ${fd.detail}.`}
        meta=${d.n ? `huecos ${int(q.gaps ?? 0)} · repetidos ${int(q.duplicates ?? 0)} · sin valor ${int(q.missing ?? 0)} · variaciones atípicas ${int(q.outlierCount ?? 0)}${runs}` : null}
        more=${`Una variación es **atípica** si queda a más de ${TH.outlierRobustZ} desviaciones robustas del resto (se miden con la mediana, para que los propios extremos no las inflen). No es necesariamente un error: en un spot eléctrico los picos son reales. Pero un solo dato mal cargado cambia la volatilidad y las colas estimadas, así que conviene mirarlos uno a uno.

Un **hueco** hace que la variación que lo cruza abarque más tiempo que un paso normal. Las **rachas de valores idénticos** suelen ser datos rellenados, un precio regulado o un suelo de mercado.`} />
    </div>
    ${outliers.length ? html`<${Explain} title=${q.outlierCount === 1 ? 'La variación atípica' : q.outlierCount > 8 ? `Las 8 mayores de las ${int(q.outlierCount)} variaciones atípicas` : `Las ${int(outliers.length)} variaciones atípicas`}>
      <${DataTable} dense caption="Variaciones atípicas" columns=${[
        { key: 't', label: 'Fecha', render: (o) => dateFor(o.t, freq) },
        { key: 'y', label: `Valor al que llegó${unit ? ` (${unit})` : ''}`, num: true, render: (o) => auto(o.y) },
        { key: 'z', label: 'Desviaciones robustas', num: true, render: (o) => signed(o.z, 1) },
      ]} rows=${outliers.slice(0, 8)} />
      <div class="row tight"><${Button} small variant="ghost" icon="chevronRight" id="diag-ir-datos" onClick=${() => navigate('datos')}>Revisarlas en Datos<//></div>
    <//>` : null}

    <${Implies} sectionId="serie" block="transform" step=${ctx.stepOf('transform')} text=${BLOCKS?.transform?.intro || ''} />
  `;
}

// ═════════════════════════════════════════════════════════════════════════════
// 2 · ¿Vuelve a un nivel o vaga sin ancla?
// ═════════════════════════════════════════════════════════════════════════════

const LEVEL_READING = (lr) => (!lr.usable || lr.tiny ? '—'
  : lr.stationary === 'yes' ? 'vuelve a un nivel'
    : lr.stationary === 'no' ? 'vaga sin ancla'
      : lr.meanReverting ? 'reversión, con dudas' : 'no está claro');

export function NivelBody({ ctx }) {
  const { d, rec, series, unit, freq } = ctx;
  const proposed = proposedScale(d, rec);
  const [scale, setScale] = useState(proposed);
  const lr = useMemo(() => levelReading(d, scale), [d, scale]);
  const both = useMemo(() => (d.levelLog ? [levelReading(d, 'log'), levelReading(d, 'level')] : null), [d]);
  const lv = lr.lv;
  const ar = lv.ar1 || {};
  const fi = FREQS[freq];
  const inLog = lr.useLog ? ' (en logaritmos)' : '';

  const eq = lr.meanReverting && fin(ar.mu) ? (lr.useLog ? Math.exp(ar.mu) : ar.mu) : NaN;
  const refValue = fin(eq) ? eq : d.level?.describe?.mean;
  const refName = fin(eq) ? 'Nivel de equilibrio estimado' : 'Media del histórico';
  const levelSeries = useMemo(() => {
    if (!series) return [];
    const ref = flat(series.t, refValue);
    return [{ name: 'Histórico', t: series.t, y: series.y }, ref ? { name: refName, ...ref, dashed: true } : null].filter(Boolean);
  }, [series, refValue, refName]);

  // Semivida
  const hl = ar.halfLifeSteps;
  const share = lr.halfLifeShare;
  const short = fin(hl) && hl > 0 && share < TH.halfLifeFraction;
  const cal = calendarText(hl, freq);
  let half = null;
  if (fin(ar.phi)) {
    if (hl === Infinity) half = { tone: 'neutral', pill: 'no revierte', rejected: false, answer: `No se deshace. El coeficiente es ${num(ar.phi, 4)}, igual o mayor que 1: cada desviación se queda.` };
    else if (!(hl > 0)) half = { tone: 'info', pill: 'sin memoria del nivel', rejected: true, answer: `De inmediato. El coeficiente es ${num(ar.phi, 3)}: el nivel de un paso no arrastra al siguiente.` };
    else {
      half = {
        tone: short ? 'info' : 'neutral', pill: short ? 'semivida corta' : 'semivida larga', rejected: short,
        answer: `La mitad de una desviación se deshace en ${stepsText(hl, freq)}${cal ? ` (unos ${cal})` : ''}. Eso es el ${pct(share, share < 0.1 ? 1 : 0)} de la longitud del histórico: ${short ? 'corta frente a lo que has observado, así que la reversión ha tenido ocasión de verse muchas veces.' : 'demasiado larga para distinguirla, con estos datos, de una serie que no revierte.'}`,
      };
    }
  }
  const halfMeta = fin(ar.phi) ? [
    `φ = ${num(ar.phi, 4)}`,
    fin(ar.stderr) ? `error estándar ${num(ar.stderr, 4)}` : null,
    fin(hl) && hl > 0 ? `semivida ${stepsText(hl, freq)}` : null,
    short && fin(ar.mu) ? `nivel de equilibrio ${withUnit(lr.useLog ? Math.exp(ar.mu) : ar.mu, unit)}` : null,
  ].filter(Boolean).join(' · ') : null;

  // Razón de varianzas
  const vr = lv.vr || {};
  const vrYes = vr.vr < 1
    ? { pill: 'los movimientos se deshacen', answer: `No: la varianza de los cambios a ${stepsText(vr.q, freq)} es solo el ${pct(vr.vr, 0)} de la que tendría un paseo aleatorio. Los movimientos tienden a deshacerse, que es reversión.` }
    : { pill: 'los movimientos se prolongan', answer: `No: la varianza de los cambios a ${stepsText(vr.q, freq)} es ${num(vr.vr, 2)} veces la de un paseo aleatorio. Los movimientos tienden a prolongarse, que es inercia.` };
  const vrNo = { pill: 'compatible con paseo aleatorio', answer: `No hay evidencia en contra: la razón es ${num(vr.vr, 2)}, compatible con 1. Eso no demuestra que la serie sea un paseo aleatorio.` };

  const adfCrit = lv.adf?.critical?.['5%'];
  const kpssCrit = lv.kpss?.critical?.['5%'];

  return html`
    ${d.seasonallyAdjusted ? html`<${Notice} tone="info">Estos contrastes se han hecho sobre la serie <strong>sin su patrón ${ctx.adjusted}</strong>: una estacionalidad sin descontar se confunde con reversión a la media.<//>` : null}
    ${both ? html`<div class="dg-scale" id="diag-nivel-escala">
      <${Segmented} label="Leer el nivel" ariaLabel="Escala en la que se lee el nivel" value=${lr.scale} onChange=${setScale} options=${[
        { value: 'log', label: `En logaritmos${proposed === 'log' ? ' · la del modelo propuesto' : ''}` },
        { value: 'level', label: `Sin transformar${proposed === 'level' ? ' · la del modelo propuesto' : ''}` },
      ]} />
      <p class="small muted">Cuenta la escala en la que trabajará el modelo. La otra queda para comparar.</p>
    </div>` : null}

    <${Step} kicker="Lo que se ve">Una serie que revierte cruza a menudo su nivel de referencia. Una que vaga pasa largas temporadas a un lado.<//>
    <${Charts}>
      <${Deferred} height=${330}>
        <${LineChart} title="El nivel y su referencia" series=${levelSeries} freq=${freq} unit=${unit} zoom=${false} height=${270}
          caption=${fin(eq)
            ? 'La línea discontinua es el nivel de equilibrio que estima el AR(1). Fíjate en cuántas veces lo cruza la serie y cuánto tarda en volver.'
            : 'La línea discontinua es la media del histórico. Si la serie pasa años enteros a un lado de ella, no hay un nivel al que esté volviendo.'} />
      <//>
      <${Deferred} height=${330}>
        <${AcfChart} title=${`Autocorrelación del nivel${inLog}`} acf=${lv.acf} n=${d.n} name="Nivel" lagUnit=${fi?.units} height=${270}
          caption="Cuánto se parece el valor de hoy al de hace k pasos. Barras que caen muy despacio desde 1: persistencia alta, compatible con raíz unitaria. Barras que se hunden pronto en la banda: la serie olvida rápido." />
      <//>
    <//>

    <${Step} kicker="Lo que dicen los contrastes">Dos contrastes con hipótesis de partida <strong>opuestas</strong>. Por eso se leen juntos: cada uno cubre el punto ciego del otro.<//>
    <div class="dg-duel">
      <${Hypothesis} name="ADF · Dickey-Fuller aumentado" h0="la serie vaga sin ancla (tiene raíz unitaria)" ifReject="vuelve a un nivel.">
        <${TestVerdict} id="adf" test=${lv.adf} term="adf" question="¿Se puede descartar que vague sin ancla?"
          yes=${{ pill: 'apunta a reversión', answer: 'Sí. Hay evidencia de que, tras un shock, la serie tiende a volver a su nivel.' }}
          no=${{ pill: 'no descarta la raíz unitaria', answer: 'No. No se puede descartar que vague sin ancla. Eso no demuestra que lo haga: el contraste tiene poca potencia cuando la reversión es lenta.' }}
          metaExtra=${[fin(lv.adf?.usedLag) ? plural(lv.adf.usedLag, 'retardo', 'retardos') : null, fin(adfCrit) ? `rechaza por debajo de ${num(adfCrit, 2)}` : null]} />
      <//>
      <${Hypothesis} name="KPSS" h0="la serie es estacionaria (fluctúa en torno a un nivel fijo)" ifReject="no lo es: deriva o cambia de nivel.">
        <${TestVerdict} id="kpss" test=${lv.kpss} term="kpss" question="¿Se puede descartar que sea estacionaria?"
          yes=${{ pill: 'apunta a no estacionaria', answer: 'Sí. Hay evidencia contra la estacionariedad: raíz unitaria, o un nivel que cambia con el tiempo.' }}
          no=${{ pill: 'compatible con estacionaria', answer: 'No. No hay evidencia contra la estacionariedad. Eso no demuestra que la serie sea estacionaria.' }}
          metaExtra=${[fin(lv.kpss?.lags) ? plural(lv.kpss.lags, 'retardo', 'retardos') : null, fin(kpssCrit) ? `rechaza por encima de ${num(kpssCrit, 3)}` : null]} />
      <//>
    </div>

    <${Step} kicker="Los dos, cruzados">Cuatro combinaciones posibles. ${lr.usable && !lr.tiny ? `La de esta serie${inLog}, marcada.` : 'Ninguna queda marcada: con estos datos no hay cruce que leer.'}<//>
    <${CrossTable} cross=${lr.tiny ? null : lr.cross} />
    <div class="prose dg-reading"><p><strong>Lectura conjunta.</strong> ${levelSentence(lr, freq)}</p></div>
    <${Explain} title="Cómo leer el cruce" text=${howToRead('adf_kpss_juntos', lr.usable ? lr.adfRejects : null)} />

    <${Step} kicker="Cuánta reversión">El cruce dice si hay reversión; estas dos medidas dicen cuánta.<//>
    <div class="dg-verdicts">
      ${half
        ? html`<${PlainVerdict} id="ar1" term="semivida" tone=${half.tone} pill=${half.pill} answer=${half.answer} meta=${halfMeta} rejected=${half.rejected} />`
        : html`<${Missing} question=${TESTS?.ar1?.question} term="semivida" why="No se ha podido ajustar el AR(1): faltan datos o la serie no varía." />`}
      <${TestVerdict} id="variance_ratio" test=${vr} question="¿Crece la varianza con el horizonte como en un paseo aleatorio?" statName="z"
        yes=${vrYes} no=${vrNo} metaExtra=${[fin(vr.vr) ? `VR(${vr.q}) = ${num(vr.vr, 3)}` : null]} />
    </div>

    ${both ? html`<${Explain} title="Las dos escalas, lado a lado">
      <${DataTable} dense caption="El nivel leído en logaritmos y sin transformar" selected=${(row) => row.scale === lr.scale} columns=${[
        { key: 'scale', label: 'Escala', render: (x) => html`${x.useLog ? 'Logaritmos' : 'Sin transformar'}${x.scale === proposed ? html` <span class="recommend-tag">propuesta</span>` : null}` },
        { key: 'adf', label: 'ADF, p-valor', num: true, render: (x) => (testOk(x.lv.adf) ? pval(x.lv.adf.pValue) : '—') },
        { key: 'kpss', label: 'KPSS, p-valor', num: true, render: (x) => (testOk(x.lv.kpss) ? `${x.lv.kpss.pValueBound === 'upper' ? '≤ ' : x.lv.kpss.pValueBound === 'lower' ? '≥ ' : ''}${pval(x.lv.kpss.pValue)}` : '—') },
        { key: 'phi', label: 'φ', num: true, render: (x) => num(x.lv.ar1?.phi, 4) },
        { key: 'hl', label: 'Semivida', num: true, render: (x) => (fin(x.halfLife) && x.halfLife > 0 ? stepsText(x.halfLife, freq) : x.halfLife === Infinity ? 'no revierte' : '—') },
        { key: 'read', label: 'Lectura', render: (x) => LEVEL_READING(x) },
      ]} rows=${both} />
      <p class="small muted">En logaritmos, una desviación es un porcentaje del nivel; sin transformar, una cantidad fija. Si las dos lecturas coinciden, la conclusión no depende de la escala.</p>
    <//>` : null}

    <${Implies} sectionId="nivel" block="mean" step=${ctx.stepOf('mean')} text=${TESTS?.adf_kpss_juntos?.implication || ''} />
  `;
}

// ═════════════════════════════════════════════════════════════════════════════
// 3 · ¿Cómo son sus variaciones?
// ═════════════════════════════════════════════════════════════════════════════

/** Densidades de la normal y de la t ajustadas, sobre una rejilla que cubre los datos. */
function densityCurves(r) {
  const ds = r?.describe || {};
  if (!fin(ds.mean) || !(ds.std > 0) || !fin(ds.min) || !fin(ds.max) || !(ds.max > ds.min)) return [];
  let lo = ds.min;
  let hi = ds.max;
  const span = 8 * ds.std;
  if (hi - lo > 2 * span) { lo = Math.max(lo, ds.mean - span); hi = Math.min(hi, ds.mean + span); }
  const N = 401;
  const x = new Float64Array(N);
  for (let i = 0; i < N; i++) x[i] = lo + ((hi - lo) * i) / (N - 1);
  const out = [];
  try {
    const nd = normal(ds.mean, ds.std);
    out.push({ name: 'Normal ajustada', x, y: Float64Array.from(x, (v) => nd.pdf(v)) });
  } catch { /* sin curva normal */ }
  const tf = r.tFit || {};
  if (fin(tf.nu) && tf.nu > 0 && fin(tf.loc) && tf.scale > 0 && tf.atBound !== 'upper') {
    try {
      const td = studentT(tf.nu, tf.loc, tf.scale);
      out.push({ name: `t de Student ajustada (ν = ${num(tf.nu, 1)})`, x, y: Float64Array.from(x, (v) => td.pdf(v)) });
    } catch { /* sin curva t */ }
  }
  return out;
}

/** Explica en qué se miden las variaciones y sobre qué serie. */
function Basis({ ctx }) {
  const { d, unit, isLog } = ctx;
  return html`<div class="prose dg-basis"><p>
    ${isLog
      ? html`Las variaciones son <${Term} id="rendimiento_log">rendimientos logarítmicos<//>, ln(y<sub>t</sub> / y<sub>t−1</sub>): se leen como porcentajes.`
      : html`Las variaciones son <${Term} id="diferencia">diferencias<//>, y<sub>t</sub> − y<sub>t−1</sub>${unit ? html`, en ${unit}` : null}.`}
    ${d.seasonallyAdjusted ? html` Se miden <strong>una vez descontado el patrón ${ctx.adjusted}</strong>, que es lo que tendrá que explicar la parte aleatoria del modelo.` : null}
  </p></div>
  ${ctx.scaleMismatch ? html`<${Notice} tone="warn">El consejero propone modelizar el <strong>nivel</strong>, sin transformar, pero como el histórico es todo positivo estas variaciones se han medido en logaritmos. Las cifras de esta sección describen los rendimientos porcentuales, no las diferencias en ${unit || 'unidades de la variable'} que usará ese modelo: tómalas como orientación.<//>` : null}`;
}

export function VariacionesBody({ ctx, findings }) {
  const { d, unit, freq, isLog, fmtVar } = ctx;
  const r = d.returns || {};
  const rs = r.describe || {};
  const tf = r.tFit || {};
  const fi = FREQS[freq];
  const hasR = (r.r?.length || 0) > 0;
  const retSeries = useMemo(() => (hasR ? [{ name: isLog ? 'Rendimiento' : 'Variación', t: r.t, y: r.r }] : []), [d]);
  const curves = useMemo(() => densityCurves(r), [d]);
  const kurt = r.jb?.excessKurtosis ?? rs.kurt;
  const skew = r.jb?.skew ?? rs.skew;
  const xLabel = isLog ? `rendimiento logarítmico por ${fi?.unit || 'paso'}` : `variación por ${fi?.unit || 'paso'}`;

  const why = [];
  if (kurt > TH.fatTailExcessKurt) why.push(`pesan los extremos (exceso de curtosis ${num(kurt, 2)}; en una normal es 0)`);
  if (Math.abs(skew) > 0.5) why.push(`una cola es más larga que la otra (asimetría ${num(skew, 2)})`);
  const jbYes = {
    pill: 'no es una normal',
    answer: why.length ? `No: ${why.join(' y ')}.` : `No, aunque por poco: la asimetría es ${num(skew, 2)} y el exceso de curtosis ${num(kurt, 2)}. Con muchos datos, el contraste rechaza por desviaciones pequeñas.`,
  };
  const jbNo = { pill: 'compatible con una normal', answer: `No hay evidencia en contra: la asimetría (${num(skew, 2)}) y el exceso de curtosis (${num(kurt, 2)}) son compatibles con cero. No demuestra que sean normales.` };

  let tv = null;
  if (fin(tf.nu)) {
    const nu = tf.nu;
    if (tf.atBound === 'upper' || nu > 30) tv = { tone: 'neutral', pill: 'prácticamente normal', rejected: false, answer: tf.atBound === 'upper' ? 'La t que mejor se ajusta no se distingue de una normal: los datos no piden colas más gruesas.' : `La t que mejor se ajusta tiene ν = ${num(nu, 1)} grados de libertad: a efectos prácticos, una normal.` };
    else if (nu < TH.fatTailNu) tv = { tone: 'info', pill: 'colas gruesas', rejected: true, answer: `La t que mejor se ajusta tiene ν = ${num(nu, 1)} grados de libertad. Por debajo de ${TH.fatTailNu}, las colas son claramente más gruesas que las de una normal${nu <= 2 ? '; con ν ≤ 2, la varianza teórica ni siquiera existe' : nu <= 2.6 ? '; tan cerca de 2, la varianza está al borde de no existir' : nu < 6 ? '; entre 3 y 6, mucho más' : ''}.` };
    else tv = { tone: 'neutral', pill: 'colas algo más gruesas', rejected: null, answer: `La t que mejor se ajusta tiene ν = ${num(nu, 1)} grados de libertad: colas algo más gruesas que las de una normal, sin ser extremas.` };
  }
  const gain = tf.logLik - tf.logLikNormal;

  return html`
    <${Basis} ctx=${ctx} />
    <${Step} kicker="Lo que se ve">Primero en el tiempo; después, cómo se reparten.<//>
    <${Deferred} height=${320}>
      <${LineChart} title=${isLog ? 'Rendimientos a lo largo del tiempo' : 'Variaciones a lo largo del tiempo'} series=${retSeries} freq=${freq}
        unit=${isLog ? '' : unit} percent=${isLog} height=${260} endLabels=${false}
        caption="Si la franja que dibujan se ensancha y se estrecha por épocas, la volatilidad cambia en el tiempo. Los picos aislados son candidatos a saltos." />
    <//>
    <${Charts}>
      <${Deferred} height=${360}>
        <${Histogram} title="Cómo se reparten" values=${hasR ? r.r : null} curves=${curves} name="Histórico" percent=${isLog} unit=${isLog ? '' : unit}
          xLabel=${xLabel} height=${280}
          caption="Las barras son los datos; las curvas, la normal y la t de Student ajustadas. Un pico central más alto que la normal y barras sueltas lejos del centro delatan colas gruesas." />
      <//>
      <${Deferred} height=${360}>
        <${QQPlot} title="Gráfico QQ frente a una normal" sample=${hasR ? r.r : null} percent=${isLog} unit=${isLog ? '' : unit} height=${280}
          caption="Si los puntos siguen la recta, la normal sirve. Si se despegan en los dos extremos formando una S, las colas pesan más." />
      <//>
    <//>
    <${Stats} ruled>
      <${Stat} label=${`Media por ${fi?.unit || 'paso'}`} value=${isLog ? pct(rs.mean, 3) : auto(rs.mean, 3)} unit=${isLog ? '' : unit} />
      <${Stat} label="Desviación típica" value=${isLog ? pct(rs.std, 2) : auto(rs.std)} unit=${isLog ? '' : unit} sub=${`por ${fi?.unit || 'paso'}`} term="volatilidad" />
      <${Stat} label="Asimetría" value=${num(skew, 2)} term="asimetria"
        sub=${!fin(skew) ? null : skew < -0.5 ? 'cola más larga hacia abajo' : skew > 0.5 ? 'cola más larga hacia arriba' : 'casi simétrica'} />
      <${Stat} label="Exceso de curtosis" value=${num(kurt, 2)} term="curtosis" sub="0 en una normal" />
      <${Stat} label="Grados de libertad de la t" value=${fin(tf.nu) ? (tf.atBound === 'upper' ? `≥ ${num(tf.nu, 0)}` : num(tf.nu, 1)) : '—'} term="t_student" sub="cuanto más bajo, más colas" />
      <${Stat} label="Extremos" value=${isLog ? `${pct(rs.min, 1)} / ${rs.max > 0 ? '+' : ''}${pct(rs.max, 1)}` : `${signed(rs.min, 1)} / ${signed(rs.max, 1)}`}
        unit=${isLog ? '' : unit} sub="mayor caída y mayor subida" />
    <//>

    <${Step} kicker="Lo que dicen los contrastes" />
    <div class="dg-verdicts">
      <${TestVerdict} id="jarquebera" test=${r.jb} term="jarque_bera" statName="JB" yes=${jbYes} no=${jbNo}
        metaExtra=${[`asimetría ${num(skew, 3)}`, `exceso de curtosis ${num(kurt, 3)}`]} />
      ${tv
        ? html`<${PlainVerdict} id="tfit" term="t_student" tone=${tv.tone} pill=${tv.pill} answer=${tv.answer} rejected=${tv.rejected}
            meta=${`ν = ${num(tf.nu, 2)}${tf.atBound ? ` (en el ${tf.atBound === 'upper' ? 'máximo' : 'mínimo'} que se explora)` : ''} · posición ${fmtVar(tf.loc)} · escala ${fmtVar(tf.scale)}${fin(gain) ? ` · mejora de log-verosimilitud frente a la normal ${signed(gain, 1)}` : ''}`} />`
        : html`<${Missing} question=${TESTS?.tfit?.question} term="t_student" why="No se ha podido ajustar la t de Student: hacen falta al menos 8 variaciones distintas." />`}
    </div>
    <${Explain} title="Cómo leer el histograma y el gráfico QQ"
      text=${[`**Histograma.** ${TESTS?.histograma?.read?.reject || ''} ${TESTS?.histograma?.read?.keep || ''}`, TESTS?.histograma?.caveat,
        `**Gráfico QQ.** ${TESTS?.qq?.read?.reject || ''} ${TESTS?.qq?.read?.keep || ''}`, TESTS?.qq?.caveat].filter(Boolean).join('\n\n')} />

    <${Implies} sectionId="variaciones" block="dist" step=${ctx.stepOf('dist')} text=${TESTS?.jarquebera?.implication || ''} />
  `;
}

// ═════════════════════════════════════════════════════════════════════════════
// 4 · ¿La volatilidad viene en rachas?
// ═════════════════════════════════════════════════════════════════════════════

export function VolatilidadBody({ ctx }) {
  const { d, unit, freq, isLog } = ctx;
  const r = d.returns || {};
  const rv = d.rollingVol || {};
  const fi = FREQS[freq];
  const nRet = r.r?.length || 0;
  // En logaritmos, la volatilidad se lee anualizada (convención de mercado). En niveles, por
  // paso y en las unidades de la variable: anualizar con la raíz del tiempo una serie que
  // revierte da una cifra que no significa nada.
  const k = isLog ? 1 : 1 / Math.sqrt(d.ppy || 1);
  const vol = useMemo(() => {
    const v = rv.values;
    if (!v || !v.length) return null;
    if (k === 1) return v;
    const out = new Float64Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] * k;
    return out;
  }, [d]);
  const base = isLog ? r.annualVol : r.describe?.std;
  const [lo, hi] = useMemo(() => extentOf(vol), [vol]);
  const last = vol && vol.length ? vol[vol.length - 1] : NaN;
  const fv = (x) => (isLog ? pct(x, 1) : withUnit(x, unit));
  const volSeries = useMemo(() => {
    if (!vol) return [];
    const ref = flat(rv.t, base);
    return [{ name: `Volatilidad móvil (${stepsText(rv.window, freq)})`, t: rv.t, y: vol },
      ref ? { name: 'La de todo el histórico', ...ref, dashed: true } : null].filter(Boolean);
  }, [vol, base]);

  const ratio = last / base;
  const now = !fin(ratio) ? null : ratio > 1.25 ? { tone: 'info', pill: 'ahora, por encima de su media' }
    : ratio < 0.8 ? { tone: 'info', pill: 'ahora, por debajo de su media' } : { tone: 'neutral', pill: 'ahora, cerca de su media' };

  const lev = r.leverage || {};
  const T = TESTS?.leverage || {};
  const levMore = howToRead('leverage', fin(lev.corr) ? !!lev.significant : null, {
    caveat: 'Es un efecto pequeño y ruidoso: un par de episodios pueden crearlo o borrarlo. Conviene confirmarlo comparando el modelo asimétrico con el simétrico en la pestaña Modelo.',
  });

  return html`
    <${Basis} ctx=${ctx} />
    ${r.archOn === 'innovations' ? html`<${Notice} tone="info">Como la serie revierte, los contrastes de esta sección se aplican a las <strong>innovaciones de un AR(1)</strong> (lo que queda tras descontar la reversión) y no a las variaciones en bruto. En una serie que revierte, las variaciones están autocorreladas por construcción, y sus cuadrados también, sin que la volatilidad cambie.<//>` : null}
    <${Step} kicker="Lo que se ve">Si la volatilidad fuera constante, la línea de la izquierda sería casi plana y las barras de la derecha quedarían dentro de la banda.<//>
    <${Charts}>
      <${Deferred} height=${340}>
        <${LineChart} title=${isLog ? 'Volatilidad móvil, anualizada' : `Volatilidad móvil, por ${fi?.unit || 'paso'}`} series=${volSeries} freq=${freq}
          unit=${isLog ? '' : unit} percent=${isLog} zoom=${false} height=${270}
          caption=${`Desviación típica de las variaciones en una ventana de ${stepsText(rv.window, freq)} que se va desplazando. Mesetas largas a distinta altura son rachas; picos del ancho de una ventana, un dato extremo.`} />
      <//>
      <${Deferred} height=${340}>
        <${AcfChart} title=${`Autocorrelación de ${r.archOn === 'innovations' ? 'las innovaciones' : 'las variaciones'} al cuadrado`} acf=${r.squared?.acf} n=${nRet}
          name=${r.archOn === 'innovations' ? 'Innovaciones²' : 'Variaciones²'} lagUnit=${fi?.units} height=${270}
          caption="El cuadrado mide el tamaño del movimiento, sin su signo. Barras fuera de la banda: a un paso agitado le siguen pasos agitados." />
      <//>
    <//>

    <${Step} kicker="Lo que dicen los contrastes" />
    <div class="dg-verdicts">
      <${TestVerdict} id="archlm" test=${r.archLM} term="arch_lm" statName="LM"
        yes=${{ pill: 'hay efectos ARCH', answer: 'Sí. El tamaño de los shocks recientes ayuda a prever el de los siguientes: la volatilidad tiene memoria.' }}
        no=${{ pill: 'sin efectos ARCH apreciables', answer: 'No hay evidencia de que el tamaño de los shocks pasados ayude a prever el de los siguientes. No demuestra que la volatilidad sea constante.' }}
        metaExtra=${[fin(r.archLM?.lags) ? plural(r.archLM.lags, 'retardo', 'retardos') : null]} />
      <${TestVerdict} id="ljungbox_sq" test=${r.squared?.ljungBox} term="ljung_box" statName="Q"
        yes=${{ pill: 'viene en rachas', answer: 'Sí. Aunque no se pueda anticipar el signo, a un paso agitado suele seguirle otro agitado: la volatilidad viene en rachas.' }}
        no=${{ pill: 'no se aprecian rachas', answer: 'No hay evidencia de rachas: el tamaño de un movimiento no anticipa el del siguiente.' }}
        metaExtra=${[fin(r.squared?.ljungBox?.lags) ? plural(r.squared.ljungBox.lags, 'retardo', 'retardos') : null]} />
      ${vol && now
        ? html`<${PlainVerdict} id="rollingvol" tone=${now.tone} pill=${now.pill}
            answer=${`En ventanas de ${stepsText(rv.window, freq)} ha oscilado entre ${fv(lo)} y ${fv(hi)}. La última vale ${fv(last)}; la de todo el histórico, ${fv(base)}.`}
            meta=${`mínima ${fv(lo)} · máxima ${fv(hi)} · última ${fv(last)} · máxima / mínima ×${num(hi / lo, 1)}`} />`
        : html`<${Missing} question=${TESTS?.rollingvol?.question} why="No hay datos suficientes para una ventana móvil." />`}
      ${fin(lev.corr)
        ? html`<${Verdict} question=${T.question || '¿Sube más la volatilidad tras las bajadas o tras las subidas?'} term="efecto_apalancamiento"
            tone=${lev.significant ? 'info' : 'neutral'}
            verdict=${lev.significant ? (lev.direction === 'negative' ? 'pesan más las bajadas' : 'pesan más las subidas') : pillFor('neutral', 'sin asimetría apreciable')}
            answer=${lev.significant
              ? (lev.direction === 'negative'
                ? 'Tras las bajadas. La volatilidad sube más después de una caída que después de una subida: el efecto apalancamiento clásico.'
                : 'Tras las subidas. La volatilidad sube más después de una subida que después de una caída: el efecto inverso, frecuente en energía.')
              : 'No se aprecia diferencia: el signo de un movimiento no anticipa el tamaño del siguiente.'}
            meta=${`corr(r_t, r²_t+1) = ${num(lev.corr, 3)} · z robusto ${num(lev.z, 2)} · p-valor ${pval(lev.pValue)} · se exige |z| > ${num(TH.leverageZ, 2)}`}
            more=${levMore} />`
        : html`<${Missing} question=${T.question} term="efecto_apalancamiento" />`}
    </div>

    <${Implies} sectionId="volatilidad" block="vol" step=${ctx.stepOf('vol')}
      text=${[TESTS?.archlm?.implication, TESTS?.leverage?.implication].filter(Boolean).join('\n\n')} />
  `;
}

// ═════════════════════════════════════════════════════════════════════════════
// 5 · ¿Hay saltos?
// ═════════════════════════════════════════════════════════════════════════════

export function SaltosBody({ ctx, findings }) {
  const { d, unit, freq, isLog, fmtVar } = ctx;
  const r = d.returns || {};
  const j = r.jumps || {};
  const rs = r.describe || {};
  const f = d.flags || {};
  const fi = FREQS[freq];
  const hasR = (r.r?.length || 0) > 0;
  const retSeries = useMemo(() => (hasR ? [{ name: isLog ? 'Rendimiento' : 'Variación', t: r.t, y: r.r }] : []), [d]);
  const { center, top } = useMemo(() => {
    const idx = j.idx || [];
    let sumJ = 0;
    for (const i of idx) sumJ += r.r[i];
    const rest = (rs.n || 0) - idx.length;
    const c = rest > 0 && fin(rs.mean) ? (rs.mean * rs.n - sumJ) / rest : 0;
    const list = Array.from(idx, (i) => ({ i, t: r.t[i], v: r.r[i] })).sort((a, b) => Math.abs(b.v - c) - Math.abs(a.v - c));
    return { center: c, top: list.slice(0, 8) };
  }, [d]);
  const bands = useMemo(() => (fin(j.threshold) ? [{ from: center - j.threshold, to: center + j.threshold, label: `Zona habitual: ±${num(j.sigmas, 1)} desviaciones típicas` }] : []), [d, center]);
  const marks = useMemo(() => top.slice(0, 3).map((o) => ({ t: o.t, label: fmtVar(o.v, true) })), [top]);
  const fs = findings.saltos;
  const count = j.count ?? 0;
  const usable = fin(j.threshold);
  const answer = !usable ? null : f.jumps
    ? `Sí. ${plural(count, 'variación supera', 'variaciones superan')} las ${num(j.sigmas, 1)} desviaciones típicas (más de ${fmtVar(j.threshold)} en ${oneStep(freq)}); con una normal de la misma volatilidad se esperarían ${num(j.expected, 1)}.`
    : `No de forma clara. ${plural(count, 'variación supera', 'variaciones superan')} las ${num(j.sigmas, 1)} desviaciones típicas, frente a ${num(j.expected, 1)} esperadas con una normal. Para hablar de exceso se piden al menos ${TH.jumpMinCount}, el triple de las esperadas y que no puedan deberse al azar.`;

  return html`
    <${Basis} ctx=${ctx} />
    <${Step} kicker="Lo que se ve">La franja gris es lo que cabría esperar de una volatilidad normal. Lo que sobresale son los movimientos extremos detectados.<//>
    <${Deferred} height=${340}>
      <${LineChart} title=${`${isLog ? 'Rendimientos' : 'Variaciones'} y movimientos extremos`} series=${retSeries} freq=${freq} unit=${isLog ? '' : unit} percent=${isLog}
        bandsY=${bands} marks=${marks} height=${290} endLabels=${false}
        caption=${count > 0
          ? `Las marcas señalan ${marks.length === 1 ? 'el mayor' : `los ${marks.length} mayores`}. Mira cómo se reparten: sueltos y dispersos, parecen saltos; apiñados en unas pocas épocas, parecen rachas de volatilidad.`
          : 'Ningún movimiento sobresale de la franja.'} />
    <//>
    ${usable ? html`<${Stats} ruled>
      <${Stat} label="Detectados" value=${int(count)} sub=${`de ${int(rs.n)} variaciones`} />
      <${Stat} label="Esperados con una normal" value=${num(j.expected, 1)} sub=${count > 0 && j.expected > 0 ? `hay ${num(count / j.expected, 0)} veces más` : null} />
      <${Stat} label="Frecuencia" value=${auto(j.perYear, 3)} unit="al año" sub=${count > 0 && d.ppy > 0 ? `uno cada ${stepsText((rs.n || 0) / count, freq)}` : null} />
      <${Stat} label="Al alza / a la baja" value=${`${int(j.up ?? 0)} / ${int(j.down ?? 0)}`} />
      <${Stat} label="Tamaño medio" value=${fmtVar(j.meanSize, true)} sub=${fin(j.stdSize) ? `dispersión ${fmtVar(j.stdSize)}` : 'con su signo'} />
      <${Stat} label="Peso en la varianza" value=${pct(j.varShare, 0)} sub="de la variación total viene de ellos" />
    <//>` : null}

    <${Step} kicker="Lo que dicen las cifras" />
    <div class="dg-verdicts">
      ${usable
        ? html`<${PlainVerdict} id="jumps" term="salto" tone=${fs.tone} pill=${fs.pill} answer=${answer} rejected=${!!f.jumps}
            meta=${`detectados ${int(count)} · esperados ${num(j.expected, 2)} · umbral ±${fmtVar(j.threshold)} · probabilidad de ver tantos si fueran normales ${pval(j.pValue)} · ${plural(j.iterations ?? 0, 'pasada', 'pasadas')} del filtro`} />`
        : html`<${Missing} question=${TESTS?.jumps?.question} term="salto" why="No se ha podido aplicar el filtro: hacen falta al menos 10 variaciones con algo de dispersión." />`}
    </div>
    ${f.jumps && (f.archEffects || f.fatTails) ? html`<${Notice} tone="info">Este filtro no distingue saltos de colas gruesas ni de rachas de volatilidad: son tres formas de explicar el mismo exceso de extremos, y el modelo debe elegir una.<//>` : null}
    ${top.length ? html`<${Explain} title=${count === 1 ? 'El movimiento extremo' : count > top.length ? `Los ${top.length} mayores de los ${int(count)} movimientos extremos` : `Los ${int(count)} movimientos extremos`}>
      <${DataTable} dense caption="Mayores movimientos extremos" columns=${[
        { key: 't', label: 'Fecha', render: (o) => dateFor(o.t, freq) },
        { key: 'v', label: isLog ? 'Rendimiento' : `Variación${unit ? ` (${unit})` : ''}`, num: true, render: (o) => (isLog ? pct(o.v, 2) : signed(o.v, 2)) },
        { key: 's', label: 'Desviaciones típicas', num: true, render: (o) => (j.sigmaClean > 0 ? signed((o.v - center) / j.sigmaClean, 1) : '—') },
      ]} rows=${top} />
    <//>` : null}

    <${Implies} sectionId="saltos" block="jumps" step=${ctx.stepOf('jumps')} text=${TESTS?.jumps?.implication || ''} />
  `;
}

// ═════════════════════════════════════════════════════════════════════════════
// 6 · ¿Hay un patrón de calendario?
// ═════════════════════════════════════════════════════════════════════════════

const SEASON = {
  hod: { id: 'season_hod', title: 'Perfil por hora del día', what: 'hora', groups: 'horas', xLabel: 'hora del día' },
  dow: { id: 'season_dow', title: 'Perfil por día de la semana', what: 'día de la semana', groups: 'días de la semana' },
  moy: { id: 'season_moy', title: 'Perfil por mes del año', what: 'mes', groups: 'meses' },
};

function seasonCategories(comp, n) {
  if (comp === 'dow') return DOW_SHORT.slice(0, n);
  if (comp === 'moy') return MONTH_ABBR.slice(0, n);
  if (n > 24) {
    const per = Math.round(n / 24);
    return Array.from({ length: n }, (_, i) => `${Math.floor(i / per)}:${String(Math.round((i % per) * (60 / per))).padStart(2, '0')}`);
  }
  return Array.from({ length: n }, (_, i) => String(i));
}

function SeasonBlock({ comp, c, ctx, wide }) {
  const { unit, isLog } = ctx;
  const S = SEASON[comp];
  const onLevel = c.basis === 'level';
  const data = useMemo(() => {
    const prof = Array.from(c.profile || []);
    const counts = c.counts || [];
    let n = prof.length;
    while (n > 0 && !(counts[n - 1] > 0) && !Number.isFinite(prof[n - 1])) n--;
    return { categories: seasonCategories(comp, prof.length).slice(0, n), values: prof.slice(0, n) };
  }, [c]);
  const res = c.resolution === 'day' ? (onLevel ? 'medias diarias' : 'variaciones diarias') : c.resolution === 'month' ? (onLevel ? 'medias mensuales' : 'variaciones mensuales') : 'observaciones';
  const sigP = c.pValue < TH.seasonPValue;
  const weak = !(c.strength >= TH.seasonMinStrength);
  const unstable = c.consistency < TH.seasonMinConsistency;
  const scope = c.withinCycle ? (comp === 'hod' ? ' dentro de cada día' : comp === 'dow' ? ' dentro de cada semana' : '') : '';
  let v;
  if (c.significant) {
    v = { tone: 'info', pill: 'patrón claro', answer: `Sí. ${SEASON_LONG[comp][0].toUpperCase()}${SEASON_LONG[comp].slice(1)} explica el ${pct(c.strength, 1)} de la variabilidad${scope}${fin(c.consistency) ? `, y el perfil se repite: el de la primera mitad del histórico se parece al de la segunda (correlación ${num(c.consistency, 2)})` : ''}.` };
  } else if (sigP) {
    const reasons = [weak ? `explica muy poco (${pct(c.strength, 1)}; se pide al menos el ${pct(TH.seasonMinStrength, 0)})` : null,
      unstable ? `no se repite: el perfil de la primera mitad no se parece al de la segunda (correlación ${num(c.consistency, 2)})` : null].filter(Boolean);
    v = { tone: 'warn', pill: 'diferencias no fiables', answer: `Hay diferencias entre ${S.groups}, pero ${reasons.join(' y ') || 'no cumplen todo lo que se exige'}. No se toma como patrón.` };
  } else {
    v = { tone: 'neutral', pill: 'no se aprecia', answer: `No se aprecia: con ${int(c.nObs)} ${res}, las diferencias entre ${S.groups} son compatibles con el azar${comp === 'moy' && c.nObs < 60 ? '. Cada mes se ha visto muy pocas veces: lo que parece un ciclo puede ser, simplemente, lo que pasó esos años' : ''}.` };
  }
  const meta = [`explica el ${pct(c.strength, 1)}`, `Kruskal-Wallis H = ${auto(c.stat, 4)}`, `p-valor ${pval(c.pValue)}`,
    fin(c.consistency) ? `consistencia entre mitades ${num(c.consistency, 2)}` : null, `${int(c.nObs)} ${res}`].filter(Boolean).join(' · ');
  const rule = `**Qué exige la app para darlo por bueno.** Un p-valor menor que ${num(TH.seasonPValue, 2)}, que explique al menos el ${pct(TH.seasonMinStrength, 0)} de la variabilidad y que el perfil de la primera mitad del histórico se parezca al de la segunda (correlación de al menos ${num(TH.seasonMinConsistency, 1)}).`;
  const percent = !onLevel && isLog;
  return html`<div class=${`dg-season${wide ? ' wide' : ''}`} data-comp=${comp}>
    <${Deferred} height=${310}>
      <${BarChart} title=${S.title} subtitle=${onLevel ? `Media del nivel en cada ${S.what}` : `Variación media en cada ${S.what}`}
        categories=${data.categories} values=${data.values} unit=${percent ? '' : unit} percent=${percent} name=${onLevel ? 'Media' : 'Variación media'}
        xLabel=${S.xLabel} labels=${data.values.length <= 7 ? 'auto' : false} height=${250} />
    <//>
    <${Verdict} question=${TESTS?.[S.id]?.question || S.title} tone=${v.tone}
      verdict=${pillFor(v.tone, v.pill)} answer=${v.answer} meta=${meta}
      more=${howToRead(S.id, sigP, { after: rule })} />
  </div>`;
}

export function CalendarioBody({ ctx }) {
  const { d, freq } = ctx;
  const s = d.seasonality || {};
  const applicable = seasonalComponentsFor(freq);
  const evaluated = applicable.filter((c) => s[c]);
  const missing = applicable.filter((c) => !s[c]);
  const sig = evaluated.filter((c) => s[c].significant);
  const intro = (BLOCKS?.seasonality?.intro || '').split(/\n\s*\n/);
  // Con algún patrón claro, la ficha de ese componente; si no, la explicación general del bloque.
  const text = [sig.length ? TESTS?.[SEASON[sig[0]].id]?.implication : intro[0], intro[1]].filter(Boolean).join('\n\n');
  return html`
    ${evaluated.length ? html`<div class="prose dg-basis"><p>
      ${s.basis === 'returns'
        ? html`Como el nivel no es estacionario, los perfiles se han medido sobre las <strong>variaciones</strong>: en una serie que vaga sin ancla, las medias del nivel por mes o por día son puro azar.`
        : html`Los perfiles se han medido sobre el <strong>nivel</strong>. El horario y el semanal, dentro de cada día y de cada semana, para que los movimientos lentos del precio no los falseen.`}
    </p></div>` : null}
    ${!applicable.length ? html`<p class="muted">Con datos ${FREQS[freq]?.label?.toLowerCase() || 'de esta frecuencia'} no hay ningún patrón de calendario que medir.</p>` : null}
    ${evaluated.length ? html`<${Step} kicker="Lo que se ve">Un perfil por cada ciclo que cabe en esta frecuencia, con su contraste debajo. Importa cuánto explica, no solo que salga significativo.<//>
      <div class="dg-seasons">${evaluated.map((c) => html`<${SeasonBlock} key=${c} comp=${c} c=${s[c]} ctx=${ctx}
        wide=${c === 'hod' || evaluated.filter((x) => x !== 'hod').length === 1} />`)}</div>` : null}
    ${missing.map((c) => html`<p class="muted small dg-missing" key=${c}><strong>${SEASON[c].title}:</strong> no se ha podido evaluar. Hacen falta al menos ${TH.seasonMinCycles} ciclos completos${c === 'moy' ? ' (dos años de datos)' : ''} y variación suficiente.</p>`)}
    <${Implies} sectionId="calendario" block="seasonality" step=${ctx.stepOf('seasonality')} text=${text} />
  `;
}

// ═════════════════════════════════════════════════════════════════════════════
// 7 · ¿Queda memoria en las variaciones?
// ═════════════════════════════════════════════════════════════════════════════

export function MemoriaBody({ ctx }) {
  const { d, freq, isLog } = ctx;
  const r = d.returns || {};
  const fi = FREQS[freq];
  const nRet = r.r?.length || 0;
  const lb = r.ljungBox || {};
  const big = largestAcf(r.acf, lb.lags || TH.ljungBoxLags);
  const strong = Math.abs(big.value) >= SMALL_ACF;
  const what = isLog ? 'rendimientos' : 'variaciones';
  const yes = strong
    ? { pill: 'con memoria', answer: `Sí. Parte del movimiento de un paso se anticipa con los anteriores: la mayor autocorrelación es ${num(big.value, 2)}, en el retardo ${big.lag}.` }
    : { tone: 'neutral', pill: 'memoria débil', answer: `El contraste rechaza, pero por poco: la mayor autocorrelación es ${num(big.value, 2)} (retardo ${big.lag}). Con muchos datos, o con volatilidad en rachas, Ljung-Box rechaza por autocorrelaciones que apenas mueven nada. Manda el tamaño de las barras.` };
  const no = { pill: 'no se aprecia memoria', answer: 'No hay evidencia de que los cambios se puedan anticipar con los anteriores, como ocurre en un paseo aleatorio. No demuestra que sean independientes.' };
  return html`
    <${Basis} ctx=${ctx} />
    ${d.flags?.meanReverting ? html`<p class="small muted">En una serie que revierte, las variaciones tienen memoria por construcción: es la propia reversión, que deshace parte de cada movimiento.</p>` : null}
    <${Step} kicker="Lo que se ve">Barras dentro de la banda: nada que anticipar. Barras fuera: memoria que el modelo debe recoger.<//>
    <${Charts}>
      <${Deferred} height=${330}>
        <${AcfChart} title=${`Autocorrelación de ${isLog ? 'los' : 'las'} ${what}`} acf=${r.acf} n=${nRet} name="ACF" lagUnit=${fi?.units} height=${260}
          caption="La correlación de cada variación con la de k pasos atrás. Barras a intervalos regulares (7 en datos diarios, 24 en horarios) delatan estacionalidad." />
      <//>
      <${Deferred} height=${330}>
        <${AcfChart} title="Autocorrelación parcial" acf=${r.pacf} n=${nRet} name="PACF" lagUnit=${fi?.units} height=${260}
          caption="La influencia directa de cada retardo, descontados los intermedios. Una sola barra destacada, la primera, es la firma de un AR(1)." />
      <//>
    <//>
    <${Step} kicker="Lo que dice el contraste" />
    <div class="dg-verdicts">
      <${TestVerdict} id="ljungbox" test=${lb} term="ljung_box" statName="Q" yes=${yes} no=${no}
        metaExtra=${[fin(lb.lags) ? plural(lb.lags, 'retardo', 'retardos') : null, fin(big.value) ? `mayor |ρ| = ${num(Math.abs(big.value), 3)} (retardo ${big.lag})` : null]} />
    </div>
    <${Explain} title="Cómo leer la ACF y la PACF"
      text=${[`**ACF.** ${TESTS?.acf?.read?.reject || ''} ${TESTS?.acf?.read?.keep || ''}`, TESTS?.acf?.caveat,
        `**PACF.** ${TESTS?.pacf?.read?.reject || ''} ${TESTS?.pacf?.read?.keep || ''}`, TESTS?.pacf?.caveat].filter(Boolean).join('\n\n')} />
    <${Implies} sectionId="memoria" block="mean" step=${ctx.stepOf('mean')} text=${TESTS?.ljungbox?.implication || ''} />
  `;
}
