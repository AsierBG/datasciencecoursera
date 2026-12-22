// Validación, prueba 2: ¿habría funcionado en el pasado? Backtesting con origen móvil:
// controles, ejecución (nunca automática) y lectura del resultado.

import { html, useEffect, useMemo, useRef, useState } from '../../../../../vendor/htm-preact.js';
import { FREQS, stepsLabel, stepsToDays } from '../../../../engine/core/time.js';
import { runBacktest } from '../../../actions.js';
import {
  Button, Card, DataTable, Explain, Notice, NumberInput, Pill, Progress, RichText, Verdict,
} from '../../../components.js';
import { Histogram } from '../../../charts.js';
import { int, num, pct, pval, signed } from '../../../fmt.js';
import { OriginsChart } from './origenes.js';
import { biasReading, howToRead, kupiecRange, pitShape, testState } from './lectura.js';

const LEVELS = [0.5, 0.9, 0.95];
const SEED = 4242;
const REFIT = [
  { value: 1, label: 'En cada origen' },
  { value: 5, label: 'Cada 5 orígenes' },
  { value: 10, label: 'Cada 10 orígenes' },
];

const INTRO = 'Se eligen varias fechas del pasado, los *orígenes*. En cada una el modelo se calibra solo con los datos anteriores —como si estuvieras allí, sin saber lo que vino después— y simula hacia delante el horizonte que indiques. Después se mira dónde cae el valor que ocurrió de verdad dentro de lo simulado: si las bandas son honestas, la del 90 % lo contiene en torno al 90 % de las veces. Es el [[backtesting]], la prueba [[fuera_de_muestra|fuera de la muestra]].';

const READ_COVERAGE = howToRead(['cobertura', 'kupiec']);
const READ_PIT = howToRead(['pit']);
const READ_CHR = howToRead(['christoffersen']);
const FLAT = [{ name: 'Reparto uniforme: lo esperado si el modelo acierta', x: [0, 1], y: [1, 1], dashed: true }];
const TONE = { good: 'good', warn: 'warn', bad: 'critical' };
const HEAD = { good: 'supera la prueba', warn: 'con reservas', bad: 'no la supera' };

function calendarText(nSteps, freq) {
  if (!freq || !FREQS[freq]) return '';
  const days = stepsToDays(nSteps, freq);
  if (days < 2) return `≈ ${num(days * 24, 0)} horas`;
  if (days < 60) return `≈ ${num(days, 0)} días naturales`;
  if (days < 730) return `≈ ${num(days / 30.44, 1)} meses`;
  return `≈ ${num(days / 365.25, 1)} años`;
}

/** Horizonte máximo que admite el motor: reserva la primera mitad del histórico (60 datos como mínimo) para calibrar. */
function maxHorizon(n) {
  return Math.max(1, n - 2 - Math.max(60, Math.floor(n * 0.5)));
}

/** Ventanas de `h` pasos que caben sin solaparse en el tramo de prueba (aproximado). */
function independentWindows(n, h) {
  const span = n - 1 - h - Math.max(60, Math.floor(n * 0.5));
  return span > 0 ? Math.floor(span / h) + 1 : 0;
}

function whatToChange(message, n, freq) {
  const m = String(message || '');
  if (/demasiado corto/i.test(m)) {
    return `Con ${int(n)} datos puedes validar hasta unos ${stepsLabel(maxHorizon(n), freq)}: la primera mitad del histórico se reserva para calibrar. Baja el horizonte o carga más histórico en Datos.`;
  }
  if (/calibrar/i.test(m)) return 'Al principio del histórico hay pocos datos para un modelo con tantos parámetros. Prueba con menos orígenes, o simplifica el modelo en la pestaña Modelo.';
  return 'Revisa la configuración y vuelve a intentarlo.';
}

function Meter({ value, nominal }) {
  const w = Math.max(0, Math.min(1, value || 0)) * 100;
  return html`<span class="val-meter" aria-hidden="true">
    <span class="val-meter-fill" style=${`width:${w}%`} />
    <span class="val-meter-mark" style=${`left:${nominal * 100}%`} />
  </span>`;
}

function CoverageTable({ coverage }) {
  const rows = (coverage || []).filter(Boolean);
  const columns = [
    { key: 'nominal', label: 'Intervalo', render: (c) => html`<strong>del ${pct(c.nominal, 0)}</strong>` },
    { key: 'empirical', label: 'Veces dentro', render: (c) => html`<div class="val-cover"><span class="num">${pct(c.empirical, c.n >= 100 ? 1 : 0)}</span><${Meter} value=${c.empirical} nominal=${c.nominal} /></div>
      <div class="muted small">debería rondar el ${pct(c.nominal, 0)}</div>` },
    { key: 'misses', label: 'Fallos', render: (c) => {
      const r = kupiecRange(c.n, 1 - c.nominal);
      return html`<span class="num">${int(c.misses)} de ${int(c.n)}</span>
        <div class="muted small">se esperan ${num(c.n * (1 - c.nominal), 1)}${r ? ` · cabe en el azar de ${r.lo} a ${r.hi}` : ''}</div>`;
    } },
    { key: 'kupiec', label: 'Kupiec', num: true, title: 'p-valor del contraste de Kupiec', render: (c) => (c.kupiec && Number.isFinite(c.kupiec.pValue) ? `p = ${pval(c.kupiec.pValue)}` : '—') },
    { key: 'ok', label: '¿Cuadra?', render: (c) => {
      const st = testState(c.kupiec);
      if (st === 'na') return html`<${Pill} tone="neutral" icon="minus">sin calcular<//>`;
      if (st === 'ok') return html`<${Pill} tone="good">compatible<//>`;
      const narrow = c.empirical < c.nominal;
      return html`<${Pill} tone=${narrow ? 'critical' : 'warn'}>no compatible<//>
        <div class="muted small">${narrow ? 'demasiados fallos: banda estrecha' : 'muy pocos fallos: banda ancha'}</div>`;
    } },
  ];
  return html`<${DataTable} columns=${columns} rows=${rows} caption="Cobertura de los intervalos simulados" empty="No se ha podido calcular la cobertura" />`;
}

function readPit(bt, shape) {
  const st = testState(bt.pitTest);
  const meta = [];
  if (bt.pitTest && Number.isFinite(bt.pitTest.pValue)) meta.push(`Kolmogorov–Smirnov: D = ${num(bt.pitTest.stat, 3)} · p = ${pval(bt.pitTest.pValue)}`);
  if (shape) meta.push(`en los extremos (bajo el 10 % o sobre el 90 %): ${pct(shape.tailShare, 0)}; se espera el 20 % · percentil medio: ${num(shape.mean * 100, 0)}; se espera 50`);
  const forms = [];
  if (shape && shape.width === 'u') forms.push('demasiados valores en los extremos (forma de U): las distribuciones simuladas eran estrechas');
  if (shape && shape.width === 'hump') forms.push('demasiados valores en el centro (forma de campana): las distribuciones simuladas eran anchas');
  if (shape && shape.tilt === 'high') forms.push('el valor real cae sobre todo en la parte alta de lo simulado: la senda central quedó baja');
  if (shape && shape.tilt === 'low') forms.push('el valor real cae sobre todo en la parte baja de lo simulado: la senda central quedó alta');
  if (st === 'na') return { tone: 'neutral', pill: 'sin calcular', answer: 'No se ha podido calcular el contraste de uniformidad.', meta };
  if (st === 'ok') {
    return { tone: 'good', pill: 'compatible', meta,
      answer: `Los percentiles en los que cayó el valor real son compatibles con un reparto uniforme: el contraste no rechaza.${forms.length ? ` Aun así, el histograma apunta algo: ${forms.join('; ')}.` : ''}` };
  }
  return { tone: 'warn', pill: 'no es uniforme', meta,
    answer: `El contraste rechaza que los percentiles se repartan de forma uniforme${forms.length ? `: ${forms.join('; ')}.` : ', sin una forma clara en el histograma.'}` };
}

function readIndependence(bt) {
  const t = bt.independence;
  if (!t || !Number.isFinite(t.pValue)) {
    return { tone: 'neutral', pill: 'sin calcular', meta: [],
      answer: 'No se ha podido calcular: hace falta que el intervalo del 90 % tenga al menos un fallo y un acierto.' };
  }
  const meta = [`Christoffersen (fallos del intervalo del 90 %): LR = ${num(t.stat, 2)} · p = ${pval(t.pValue)}`];
  const overlap = bt.overlapping ? ' Con ventanas solapadas los fallos vecinos comparten datos: tómalo como orientativo.' : '';
  if (t.pValue >= 0.05) return { tone: 'good', pill: 'repartidos', meta, answer: `No hay evidencia de que los fallos del intervalo del 90 % lleguen agrupados.${overlap}` };
  return { tone: 'warn', pill: 'en racha', meta,
    answer: `Los fallos del intervalo del 90 % llegan agrupados: tras un fallo es más probable otro. Suele indicar que el modelo tarda en adaptarse cuando cambia la volatilidad.${overlap}` };
}

function readBias(bt, unit) {
  const b = biasReading(bt.origins);
  if (!b) return { tone: 'neutral', pill: 'sin calcular', meta: [], answer: 'No se ha podido calcular el sesgo.' };
  const u = unit ? ` ${unit}` : '';
  const rel = bt.bias && Number.isFinite(bt.bias.relative) ? `${pct(Math.abs(bt.bias.relative), 1)} del nivel` : null;
  const meta = [`error medio (real − mediana simulada): ${signed(b.mean, 2)}${u}${rel ? ` · ${rel}` : ''} · el real superó a la mediana en ${b.above} de ${b.n} orígenes`];
  const overlap = bt.overlapping ? ' Con ventanas solapadas, el margen de error real es mayor que el calculado.' : '';
  if (!b.significant) return { tone: 'good', pill: 'no se aprecia', meta, answer: `La mediana simulada no queda sistemáticamente por encima ni por debajo de lo que ocurrió: la diferencia media cabe en el azar.${overlap}` };
  return { tone: 'warn', pill: 'hay sesgo', meta,
    answer: `Lo que ocurrió quedó de media ${b.mean > 0 ? 'por encima' : 'por debajo'} de la mediana simulada, más de lo que explica el azar. Revisa la senda central del modelo: la deriva o el nivel de largo plazo.${overlap}` };
}

function honestText(bt, nSteps, freq) {
  const h = stepsLabel(bt.horizon, freq);
  const lines = [
    `Superarla significa que, en el periodo examinado y a ${h}, las bandas del modelo contuvieron el dato real con la frecuencia que prometían. No se ha encontrado evidencia en contra; eso no es una demostración.`,
    [
      '- **No garantiza el futuro.** El backtest solo conoce los regímenes que hay en tu histórico.',
      `- **Vale para el horizonte probado.** Un buen resultado a 10 pasos dice poco de 250: cuanto más lejos, más pesan la senda central y la [[incertidumbre_parametros|incertidumbre de los parámetros]], y menos pruebas independientes caben en el histórico.${Number.isFinite(nSteps) && nSteps > bt.horizon ? ` Vas a simular ${stepsLabel(nSteps, freq)} y has validado a ${h}: lo que pase más allá queda sin comprobar.` : ''}`,
      `- **Con pocas pruebas pasa casi cualquiera.** Aquí hay ${int(bt.nOrigins)} orígenes${bt.overlapping ? ', y sus ventanas se solapan' : ''}: mira en la tabla qué recuentos de fallos caben en el azar.`,
      '- **Valida la dinámica, no tu visión.** Si la senda central está anclada a una curva, que habla del futuro, aquí se sustituye por la opción por defecto.',
    ].join('\n'),
  ];
  return lines.join('\n\n');
}

function Results({ variable, bt, fresh, freq, nSteps }) {
  const unit = variable.unit || '';
  const level = (bt.verdict && bt.verdict.level) || 'warn';
  const pit = useMemo(() => (bt.pit && bt.pit.length ? bt.pit : Float64Array.from((bt.origins || []).map((o) => o.pit).filter((u) => Number.isFinite(u)))), [bt]);
  const shape = useMemo(() => pitShape(pit), [pit]);
  const bins = useMemo(() => {
    const n = pit.length;
    if (!n) return null;
    const k = Math.max(4, Math.min(10, Math.round(n / 8)));
    const edges = Float64Array.from({ length: k + 1 }, (_, i) => i / k);
    const counts = new Float64Array(k);
    for (let i = 0; i < n; i++) counts[Math.min(k - 1, Math.max(0, Math.floor(pit[i] * k)))]++;
    return { edges, counts, k };
  }, [pit]);
  const rPit = readPit(bt, shape);
  const rInd = readIndependence(bt);
  const rBias = readBias(bt, unit);
  const meta = (r) => (r.meta && r.meta.length ? r.meta.map((m) => html`<div>${m}</div>`) : null);
  const has90 = (bt.origins || []).some((o) => o && o.bands && o.bands['0.9']);
  return html`<div class="val-results" id="val-bt-resultado" data-level=${level} data-fresh=${String(fresh)}>
    ${!fresh ? html`<${Notice} tone="warn"><span id="bt-stale">El modelo ha cambiado desde esta validación: lo de abajo corresponde al modelo anterior. Vuelve a validar para ponerlo al día.</span><//>` : null}
    <div class="val-headline" data-tone=${TONE[level] || 'warn'}>
      <div class="val-headline-top">
        <${Pill} tone=${TONE[level] || 'warn'}>${HEAD[level] || 'con reservas'}<//>
        <span class="small muted">${int(bt.nOrigins)} orígenes · horizonte de ${stepsLabel(bt.horizon, freq)} · ${int(bt.nPaths)} trayectorias por origen · ${bt.refitEvery === 1 ? 'recalibrando en cada origen' : `recalibrando cada ${bt.refitEvery} orígenes`}</span>
      </div>
      <p class="val-headline-text" id="bt-veredicto">${(bt.verdict && bt.verdict.text) || 'No se ha podido resumir el resultado.'}</p>
    </div>

    <div class="stack" id="bt-cobertura">
      <h4>¿Cuántas veces cayó el dato real dentro de cada intervalo?</h4>
      <${CoverageTable} coverage=${bt.coverage} />
      <${Explain} title="Cómo leerlo" text=${READ_COVERAGE} />
    </div>

    ${has90 ? html`<div id="bt-origenes"><${OriginsChart} title="Lo que pasó frente a lo que el modelo esperaba" origins=${bt.origins} level=${0.9} freq=${freq} unit=${unit}
      caption=${`Cada punto es una prueba: el valor que se observó ${stepsLabel(bt.horizon, freq)} después de un origen, sobre la banda del 90 % y la mediana que el modelo simuló para esa fecha con lo que se sabía entonces. Los rombos son los fallos. Mira cuándo ocurren: repartidos, son el azar que la banda ya admite; juntos en una época, el modelo no vio venir un cambio.`} /></div>` : null}

    <div class="val-pair" id="bt-pit">
      ${bins ? html`<${Histogram} title="¿En qué percentil de lo simulado cayó el valor real?" bins=${bins} name="Orígenes" percent xLabel="percentil de la distribución simulada" curves=${FLAT} height=${280}
        caption=${`Si el modelo acierta, el valor real cae con la misma frecuencia en cualquier percentil: barras a la altura de la línea. Barras altas en los dos extremos (U): bandas estrechas. Altas en el centro (campana): bandas anchas. Inclinado hacia un lado: sesgo. Con ${int(pit.length)} orígenes tocan unos ${num(pit.length / bins.k, 0)} por barra: no leas formas en diferencias pequeñas.`} />` : null}
      <div class="val-panel">
        <div class="val-q" id="bt-q-pit"><${Verdict} question="¿Acierta la distribución entera, no solo un intervalo?" tone=${rPit.tone} verdict=${rPit.pill} answer=${rPit.answer} meta=${meta(rPit)} more=${READ_PIT} term="pit" /></div>
        <div class="val-q" id="bt-q-rachas"><${Verdict} question="¿Llegan los fallos repartidos o en racha?" tone=${rInd.tone} verdict=${rInd.pill} answer=${rInd.answer} meta=${meta(rInd)} more=${READ_CHR} term="christoffersen" /></div>
        <div class="val-q" id="bt-q-sesgo"><${Verdict} question="¿Queda el centro por encima o por debajo?" tone=${rBias.tone} verdict=${rBias.pill} answer=${rBias.answer} meta=${meta(rBias)} /></div>
      </div>
    </div>

    ${(bt.notes || []).length ? html`<div class="stack tight" id="bt-notas">${bt.notes.map((n) => html`<${Notice} tone="info">${n}<//>`)}</div>` : null}

    <${Explain} title="Qué significa superar esta prueba, y qué no" open plain text=${honestText(bt, nSteps, freq)} />
  </div>`;
}

export default function Backtest({ variable, series, freq, nSteps, entry, fresh, busy }) {
  const bt = entry ? entry.value : null;
  const nHist = series ? series.y.length : 0;
  const defH = Math.max(1, Math.min(Number.isFinite(nSteps) ? nSteps : 10, Math.floor(nHist / 10)));
  const [horizon, setHorizon] = useState(() => (bt ? bt.horizon : defH));
  const [nOrigins, setNOrigins] = useState(() => (bt ? Math.max(5, bt.nOrigins) : 40));
  const [nPaths, setNPaths] = useState(() => (bt ? bt.nPaths : 500));
  const [refitEvery, setRefitEvery] = useState(() => (bt && REFIT.some((r) => r.value === bt.refitEvery) ? bt.refitEvery : 5));
  const [error, setError] = useState(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const run = async () => {
    setError(null);
    try {
      await runBacktest(variable.id, { horizon, nOrigins, nPaths, refitEvery, levels: LEVELS, seed: SEED });
    } catch (e) {
      if (mounted.current && !(e && e.cancelled)) setError((e && e.message) || 'No se ha podido completar la validación.');
    }
  };

  const unitWord = freq && FREQS[freq] ? FREQS[freq].units : 'pasos';
  const windows = independentWindows(nHist, horizon);
  const overlapHint = windows > 0
    ? (nOrigins > windows
      ? `En el tramo de prueba caben unas ${int(windows)} ventanas de ${stepsLabel(horizon, freq)} sin solaparse. Con ${int(nOrigins)} orígenes se solapan: los contrastes serán orientativos.`
      : `En el tramo de prueba caben unas ${int(windows)} ventanas de ${stepsLabel(horizon, freq)} sin solaparse: tus ${int(nOrigins)} orígenes son pruebas independientes.`)
    : `Con ${int(nHist)} datos no cabe ninguna ventana de ${stepsLabel(horizon, freq)}: baja el horizonte.`;
  const capped = Number.isFinite(nSteps) && defH < nSteps;

  return html`<${Card} id="val-backtest" kicker="Prueba 2 · fuera de la muestra" title="¿Habría funcionado en el pasado?"
    sub="Se pone al modelo frente a datos que no ha visto.">
    <${RichText} text=${INTRO} />
    <div class="val-controls">
      <${NumberInput} id="bt-horizon" label="Horizonte de validación" term="horizonte" value=${horizon} integer min=${1} max=${Math.max(1, nHist)} unit=${unitWord}
        onChange=${setHorizon} hint=${`${stepsLabel(horizon, freq)} ${calendarText(horizon, freq)}. ${capped ? `Vas a simular ${stepsLabel(nSteps, freq)}; por defecto se valida a una décima parte del histórico.` : 'Parecido al uso que harás, sin pasarte.'}`} />
      <${NumberInput} id="bt-origins" label="Orígenes" value=${nOrigins} integer min=${5} max=${500}
        onChange=${setNOrigins} hint="Cada origen es una prueba. Con pocas, casi cualquier modelo pasa." />
      <${NumberInput} id="bt-paths" label="Trayectorias por origen" term="trayectoria" value=${nPaths} integer min=${100} max=${5000}
        onChange=${setNPaths} hint="Con 500 la banda del 90 % ya es estable." />
      <div class="field val-wide">
        <span class="field-label" id="bt-refit-label">¿Cada cuánto se recalibra?</span>
        <div class="segmented" id="bt-refit" role="group" aria-labelledby="bt-refit-label">
          ${REFIT.map((o) => html`<button type="button" id=${`bt-refit-${o.value}`} aria-pressed=${String(o.value === refitEvery)} onClick=${() => setRefitEvery(o.value)}>${o.label}</button>`)}
        </div>
        <div class="field-hint">Entre una recalibración y la siguiente se reutilizan los últimos parámetros, siempre estimados con datos anteriores al origen. «En cada origen» es lo más estricto y lo más lento.</div>
      </div>
    </div>
    <p class="small muted" id="bt-solape">${overlapHint}</p>
    ${busy ? html`<${Progress} value=${busy.progress} label=${busy.label || 'Validando fuera de muestra…'} />` : null}
    <div class="row">
      <${Button} id="bt-run" variant="primary" icon="play" busy=${!!busy} onClick=${run}>${bt ? 'Volver a validar fuera de muestra' : 'Validar fuera de muestra'}<//>
      ${bt && fresh && !busy ? html`<${Pill} tone="good">validado con este modelo<//>` : null}
      ${!bt && !busy ? html`<span class="small muted">No se lanza sola: calibra y simula ${int(nOrigins)} veces.</span>` : null}
    </div>
    ${error ? html`<div id="bt-error"><${Notice} tone="critical"><strong>${error}</strong> ${whatToChange(error, nHist, freq)}<//></div>` : null}
    ${bt ? html`<${Results} variable=${variable} bt=${bt} fresh=${fresh} freq=${freq} nSteps=${nSteps} />`
      : !busy && !error ? html`<p class="val-pending small muted">Cuando valides, aquí verás el veredicto, la cobertura de cada intervalo, cuándo falló el modelo y si sus distribuciones enteras eran correctas.</p>` : null}
  <//>`;
}
