// Validación, prueba 2: ¿habría funcionado en el pasado? Backtesting con origen móvil:
// controles, ejecución (nunca automática) y lectura del resultado.

import { html, useEffect, useMemo, useRef, useState } from '../../../../../vendor/htm-preact.js';
import { FREQS, stepsLabel, stepsToDays } from '../../../../engine/core/time.js';
import { useStore } from '../../../store.js';
import { runBacktest } from '../../../actions.js';
import {
  Button, Card, Explain, Notice, NumberInput, Pill, Progress, RichText, Term, Verdict,
} from '../../../components.js';
import { Histogram } from '../../../charts.js';
import { int, num, pct } from '../../../fmt.js';
import { OriginsChart } from './origenes.js';
import { howToRead, kupiecRange, pText, readBacktest, testState } from './lectura.js';

const LEVELS = [0.5, 0.9, 0.95];
const SEED = 4242;
const REFIT = [
  { value: 1, label: 'En cada origen' },
  { value: 5, label: 'Cada 5' },
  { value: 10, label: 'Cada 10' },
];

const INTRO = 'Se eligen varias fechas del pasado, los *orígenes*. En cada una el modelo se calibra solo con los datos anteriores —como si estuvieras allí, sin saber lo que vino después— y simula hacia delante el horizonte que indiques. Después se mira dónde cae el valor que ocurrió de verdad dentro de lo simulado: si las bandas son honestas, la del 90 % lo contiene en torno al 90 % de las veces. Es el [[backtesting]], la prueba [[fuera_de_muestra|fuera de la muestra]].';

const READ_COVERAGE = howToRead(['cobertura', 'kupiec']);
const READ_PIT = howToRead(['pit']);
const READ_CHR = howToRead(['christoffersen']);
const FLAT = [{ name: 'Reparto uniforme: lo esperado si el modelo acierta', x: [0, 1], y: [1, 1], dashed: true }];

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

/**
 * Tabla de cobertura. Es una tabla de verdad; en pantallas estrechas cada intervalo se
 * recoloca como una ficha (css/modelos-validacion.css), por eso lleva los roles explícitos.
 */
function CoverageTable({ coverage }) {
  const rows = (coverage || []).filter(Boolean);
  if (!rows.length) return html`<${Notice} tone="info">No se ha podido calcular la cobertura.<//>`;
  const kupiecCell = (c) => {
    const st = testState(c.kupiec);
    if (st === 'na') return html`<${Pill} tone="neutral" icon="minus">sin calcular<//>`;
    const p = html`<div class="muted small num nowrap">${pText(c.kupiec.pValue)}</div>`;
    if (st === 'ok') return html`<${Pill} tone="good">compatible<//>${p}`;
    const narrow = c.empirical < c.nominal;
    return html`<${Pill} tone=${narrow ? 'critical' : 'warn'}>no compatible<//>${p}
      <div class="muted small">${narrow ? 'demasiados fallos: banda estrecha' : 'muy pocos fallos: banda ancha'}</div>`;
  };
  return html`<div class="table-wrap">
    <table class="table val-cov" role="table">
      <caption class="sr-only">Cobertura de los intervalos simulados</caption>
      <thead role="rowgroup"><tr role="row">
        <th role="columnheader" scope="col">Intervalo</th>
        <th role="columnheader" scope="col" title="Proporción de orígenes en los que el valor real cayó dentro del intervalo; la marca señala el nivel nominal">Veces dentro</th>
        <th role="columnheader" scope="col">Fallos</th>
        <th role="columnheader" scope="col" title="Número de fallos con el que el contraste de Kupiec no rechaza al 5 %">Cabe en el azar</th>
        <th role="columnheader" scope="col" title="Contraste de Kupiec: ¿es la frecuencia de fallos la nominal?">Kupiec</th>
      </tr></thead>
      <tbody role="rowgroup">${rows.map((c) => {
        const r = kupiecRange(c.n, 1 - c.nominal);
        return html`<tr role="row">
          <td role="cell" class="val-cov-int"><strong class="nowrap"><span class="val-cov-word">Intervalo </span>del ${pct(c.nominal, 0)}</strong></td>
          <td role="cell" class="val-cov-in" data-label="Veces dentro"><div class="val-cover"><span class="num">${pct(c.empirical, c.n >= 100 ? 1 : 0)}</span><${Meter} value=${c.empirical} nominal=${c.nominal} /></div></td>
          <td role="cell" class="val-cov-miss" data-label="Fallos"><span class="num nowrap">${int(c.misses)} de ${int(c.n)}</span>
            <div class="muted small nowrap">esperados: ${num(c.n * (1 - c.nominal), 1)}</div></td>
          <td role="cell" class="val-cov-range" data-label="Cabe en el azar">${r ? html`<span class="num nowrap">de ${r.lo} a ${r.hi}</span><div class="muted small">fallos</div>` : '—'}</td>
          <td role="cell" class="val-cov-kup">${kupiecCell(c)}</td>
        </tr>`;
      })}</tbody>
    </table>
  </div>`;
}

function honestText(bt, nSteps, freq) {
  const h = stepsLabel(bt.horizon, freq);
  const lines = [
    `Superarla significa que, en el periodo examinado y a ${h}, las bandas del modelo contuvieron el dato real con la frecuencia que prometían. No se ha encontrado evidencia en contra; eso no es una demostración.`,
    [
      '- **No garantiza el futuro.** El backtest solo conoce los regímenes que hay en tu histórico.',
      `- **Vale para el horizonte probado.** Un buen resultado a 10 pasos dice poco de 250: cuanto más lejos, más pesan la senda central y la [[incertidumbre_parametros|incertidumbre de los parámetros]], y menos pruebas independientes caben en el histórico.${Number.isFinite(nSteps) && nSteps > bt.horizon ? ` Vas a simular ${stepsLabel(nSteps, freq)} y has validado a ${h}: lo que pase más allá queda sin comprobar.` : ''}`,
      `- **Con pocas pruebas pasa casi cualquiera.** Aquí hay ${int(bt.nOrigins)} orígenes${bt.overlapping ? `, y sus ventanas se solapan${Number.isFinite(bt.effectiveOrigins) ? `: valen por unas ${num(bt.effectiveOrigins, 0)} pruebas independientes` : ''}. Mira` : ': mira'} en la tabla qué recuentos de fallos caben en el azar.`,
      '- **Valida la dinámica, no tu visión.** Si la senda central está anclada a una curva, que habla del futuro, aquí se sustituye por la opción por defecto.',
    ].join('\n'),
  ];
  return lines.join('\n\n');
}

function Results({ variable, bt, fresh, freq, nSteps }) {
  const unit = variable.unit || '';
  const r = useMemo(() => readBacktest(bt, unit), [bt, unit]);
  const pit = r.pitValues;
  const bins = useMemo(() => {
    const n = pit.length;
    if (!n) return null;
    const k = Math.max(4, Math.min(10, Math.floor(n / 5)));     // unas cinco observaciones esperadas por barra, como mínimo
    const edges = Float64Array.from({ length: k + 1 }, (_, i) => i / k);
    const counts = new Float64Array(k);
    for (let i = 0; i < n; i++) counts[Math.min(k - 1, Math.max(0, Math.floor(pit[i] * k)))]++;
    return { edges, counts, k };
  }, [pit]);
  const rPit = r.pit;
  const rInd = r.independence;
  const rBias = r.bias;
  const meta = (x) => (x.meta && x.meta.length ? x.meta.map((m) => html`<div>${m}</div>`) : null);
  const has90 = (bt.origins || []).some((o) => o && o.bands && o.bands['0.9']);
  return html`<div class="val-results" id="val-bt-resultado" data-level=${r.level} data-fresh=${String(fresh)}>
    ${!fresh ? html`<${Notice} tone="warn"><span id="bt-stale">El modelo ha cambiado desde esta validación: lo de abajo corresponde al modelo anterior. Vuelve a validar para ponerlo al día.</span><//>` : null}
    <div class="val-headline" data-tone=${r.tone}>
      <div class="val-headline-top">
        <${Pill} tone=${r.tone}>${r.pill}<//>
        <span class="small muted">${int(bt.nOrigins)} orígenes${bt.overlapping && Number.isFinite(bt.effectiveOrigins) ? ` solapados (valen por unas ${num(bt.effectiveOrigins, 0)} pruebas independientes)` : ''} · horizonte de ${stepsLabel(bt.horizon, freq)} · ${int(bt.nPaths)} trayectorias por origen · ${bt.refitEvery === 1 ? 'recalibrando en cada origen' : `recalibrando cada ${bt.refitEvery} orígenes`}</span>
      </div>
      <p class="val-headline-text" id="bt-veredicto">${(bt.verdict && bt.verdict.text) || 'No se ha podido resumir el resultado.'}</p>
      ${r.caveats.length ? html`<div class="val-caveats" id="bt-matices">
        <strong>${r.level === 'good' ? 'Pero no todo cuadra:' : 'Además:'}</strong>
        <ul>${r.caveats.map((c) => html`<li>${c}</li>`)}</ul>
      </div>` : null}
    </div>

    <div class="stack" id="bt-cobertura">
      <div class="stack tight">
        <h4>¿Cuántas veces cayó el dato real dentro de cada intervalo?</h4>
        <p class="small muted">Cada <${Term} id="intervalo_prediccion">intervalo<//> (u horquilla) promete contener el dato real un porcentaje de las veces. La <${Term} id="cobertura">cobertura<//> es lo que de verdad contuvo; la marca vertical señala lo prometido.</p>
      </div>
      <${CoverageTable} coverage=${bt.coverage} />
      <${Explain} title="Cómo leerlo" text=${READ_COVERAGE} />
    </div>

    ${has90 ? html`<div id="bt-origenes"><${OriginsChart} title="Lo que pasó frente a lo que el modelo esperaba" origins=${bt.origins} level=${0.9} freq=${freq} unit=${unit}
      caption=${`Cada punto es una prueba: el valor que se observó ${stepsLabel(bt.horizon, freq)} después de un origen, sobre la banda del 90 % y la mediana que el modelo simuló para esa fecha con lo que se sabía entonces. Los rombos son los fallos. Mira cuándo ocurren: repartidos, son el azar que la banda ya admite; juntos en una época, el modelo no vio venir un cambio.`} /></div>` : null}

    <div class="val-pair" id="bt-pit">
      ${bins ? html`<${Histogram} title="¿En qué percentil de lo simulado cayó el valor real?" bins=${bins} name="Orígenes" percent xLabel="percentil de la distribución simulada" curves=${FLAT} height=${230}
        caption=${`Si el modelo acierta, el valor real cae con la misma frecuencia en cualquier percentil: barras a la altura de la línea discontinua. Barras altas en los dos extremos (U): bandas estrechas. Altas en el centro (campana): bandas anchas. Inclinado hacia un lado: sesgo. Con ${int(pit.length)} orígenes tocan unos ${num(pit.length / bins.k, 0)} por barra: no leas formas en diferencias pequeñas.`} />` : null}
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

export default function Backtest({ variable, series, freq, nSteps, entry, fresh }) {
  // El avance se lee aquí, y no en la pestaña, para que cada tic no repinte los gráficos de residuos.
  const busy = useStore((s) => s.runtime.busy[`bt:${variable.id}`] || null);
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
        <span class="field-label" id="bt-refit-label">¿Cada cuántos orígenes se recalibra?</span>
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
