// Validación, prueba 1: ¿qué deja el modelo sin explicar? Los residuos estandarizados
// deberían ser ruido sin memoria, sin rachas de volatilidad y con la distribución supuesta.
// Panel de tres respuestas + conclusión + gráficos.

import { html, useMemo, useState } from '../../../../../vendor/htm-preact.js';
import { specName } from '../../../../engine/advisor.js';
import { FREQS, periodsPerYear } from '../../../../engine/core/time.js';
import { setUi } from '../../../store.js';
import {
  Button, Card, Explain, Notice, Pill, RichText, Segmented, Spinner, Stat, Stats, Verdict,
} from '../../../components.js';
import { AcfChart, Histogram, LineChart, QQPlot } from '../../../charts.js';
import { auto, dateFor, int, num, pct } from '../../../fmt.js';
import { howToRead } from './lectura.js';

const INTRO = 'Un modelo parte cada movimiento de la serie en dos: lo que cabía esperar en ese momento (la senda, la vuelta al nivel, el patrón de calendario, la volatilidad del momento) y la sorpresa. Si el modelo es bueno, las sorpresas divididas por la volatilidad que el modelo creía que había —los [[residuo_estandarizado|residuos estandarizados]]— son puro ruido: sin memoria, sin rachas de volatilidad y con la distribución que has supuesto.';

const BANDS = [{ from: -3, to: 3, label: '±3' }, { from: -2, to: 2, label: '±2' }];

// «Cómo leerlo»: la ficha de cada contraste (content/tests.js) con una frase que la sitúa en los residuos.
const SHAPE_NOTE = 'Jarque-Bera compara con la normal, así que solo es exigible si el modelo usa innovaciones normales. Con innovaciones t o empíricas, que rechace la normalidad es lo esperado: la forma se juzga con el gráfico QQ frente a la distribución supuesta.';
const READ_MEMORY = howToRead(['ljungbox'], 'Aquí el contraste se aplica a los residuos estandarizados, no a los rendimientos, y lo bueno es **no** rechazar. No rechazar tampoco demuestra que no haya memoria: dice que el contraste no la encuentra.');
const READ_CLUSTERS = howToRead(['ljungbox_sq', 'archlm'], 'Dos contrastes para la misma pregunta, aplicados a los residuos estandarizados. Lo bueno es que **ninguno** rechace: significa que el bloque de volatilidad ha absorbido las rachas que estos contrastes saben ver.');
const READ_SHAPE = howToRead(['jarquebera', 'qq'], SHAPE_NOTE);
const READ_ALL = howToRead(['residuos']);

function Question({ id, question, r, more, term }) {
  return html`<div class="val-q" id=${id} data-level=${r.level}>
    <${Verdict} question=${question} tone=${r.tone} verdict=${r.pill} answer=${r.answer} term=${term}
      meta=${r.meta && r.meta.length ? r.meta.map((m) => html`<div>${m}</div>`) : null} more=${more} />
  </div>`;
}

function Conclusion({ overall }) {
  const tone = overall.tone === 'neutral' ? 'info' : overall.tone;
  return html`<div class="val-conclusion" id="val-conclusion" data-level=${overall.level} data-tone=${tone}>
    <div class="val-conclusion-head"><${Pill} tone=${overall.tone}>${overall.pill}<//><strong>${overall.title}</strong></div>
    <p class="prose">${overall.text}</p>
    ${overall.advice.length ? html`
      <div class="val-advice">
        <span class="recommend-tag">Qué probar</span>
        <ul>${overall.advice.map((a) => html`<li><${RichText} text=${a} /></li>`)}</ul>
      </div>
      <div class="row"><${Button} id="val-ir-modelo" variant="primary" icon="chevronRight" onClick=${() => setUi({ variableTab: 'modelo' })}>Ir a la pestaña Modelo<//></div>` : null}
  </div>`;
}

/** Tramos que se pueden dibujar de una serie larga: [{ value: nº de pasos, label }], el último es todo. */
function windowOptions(freq, n) {
  const day = { QH: 96, H: 24 }[freq];
  const opts = [];
  if (day) {
    opts.push({ value: 14 * day, label: 'Dos semanas' }, { value: 56 * day, label: 'Ocho semanas' });
  } else if (freq === 'D' || freq === 'B') {
    const week = freq === 'B' ? 5 : 7;
    const year = freq === 'B' ? 252 : 365;
    opts.push({ value: 8 * week, label: 'Ocho semanas' }, { value: 2 * year, label: 'Dos años' });
  }
  const list = opts.filter((o) => o.value < n);
  list.push({ value: n, label: list.length ? 'Todo' : 'Todo el histórico' });
  return list;
}

function seasonWindows(freq, components, n) {
  const options = windowOptions(freq, n);
  let def = options[0].value;
  if ((freq === 'D' || freq === 'B') && !components.includes('dow') && options.length > 2) def = options[1].value;
  return { options, def };
}

/** Volatilidad condicional frente al tamaño real de cada movimiento. */
function VolChart({ variable, summary, view, freq, volName }) {
  const spec = summary.spec || {};
  const log = spec.transform === 'log';
  const ppy = periodsPerYear(freq);
  // En logaritmos la volatilidad es relativa y se anualiza, como es costumbre. Sin logaritmos va
  // en las unidades de la variable y anualizarla no dice nada: se deja por paso.
  const k = log ? Math.sqrt(ppy) : 1;
  const n = view.sigma.length;
  const full = useMemo(() => ({
    abs: Float64Array.from(view.eps, (v) => Math.abs(v) * k),
    sig: Float64Array.from(view.sigma, (v) => v * k),
  }), [view, k]);
  const options = useMemo(() => windowOptions(freq, n), [freq, n]);
  // Con datos horarios, el histórico entero es una mancha: se empieza por un tramo legible.
  const def = (freq === 'H' || freq === 'QH') && options.length > 1 ? options[Math.min(1, options.length - 2)].value : n;
  const [win, setWin] = useState(def);
  const span = options.some((o) => o.value === win) ? win : def;
  const series = useMemo(() => {
    const from = Math.max(0, n - span);
    const t = view.t.subarray(from, n);
    return [
      { name: 'Tamaño real de cada movimiento', t, y: full.abs.subarray(from, n) },
      { name: 'Volatilidad que estima el modelo', t, y: full.sig.subarray(from, n), emphasis: true, color: 1 },
    ];
  }, [view, full, span, n]);
  const d = summary.derived || {};
  const unit = log ? '' : (variable.unit || '');
  const stepWord = FREQS[freq] ? FREQS[freq].unit : 'paso';
  const fmt = (x) => (Number.isFinite(x) ? (log ? pct(x, 1) : auto(x / Math.sqrt(ppy))) : '—');
  const halfLife = Number.isFinite(d.volHalfLife) ? Math.max(1, Math.round(d.volHalfLife)) : null;
  return html`<div class="stack" id="val-g-vol">
    <${LineChart} title=${`Volatilidad condicional (${volName}), ${log ? 'anualizada' : `por ${stepWord}`}`} series=${series} freq=${freq} percent=${log} unit=${unit} endLabels=${false} height=${300}
      caption=${`La línea de color es la volatilidad que el modelo cree que hay en cada momento; el gris, el tamaño real de cada movimiento (su valor absoluto${log ? ', llevado a la misma escala anual' : ''}). Un buen modelo de volatilidad sube cuando los movimientos crecen y se calma cuando se calman; si la línea se dispara donde el gris no lo hace, el modelo exagera. Esa línea es la que divide cada movimiento para obtener los residuos de arriba.${log ? '' : ' Como el modelo no trabaja en logaritmos, la volatilidad va en las unidades de la variable y sin anualizar.'}`} />
    ${options.length > 1 ? html`<${Segmented} label="Tramo que se dibuja" value=${span} onChange=${setWin} options=${options} />` : null}
    <${Stats} ruled>
      <${Stat} label="Volatilidad ahora" value=${fmt(d.annualVolNow)} unit=${unit} sub="con la que arranca la simulación" term=${log ? 'volatilidad_anualizada' : 'volatilidad'} />
      ${Number.isFinite(d.annualVol) ? html`<${Stat} label="De largo plazo" value=${fmt(d.annualVol)} unit=${unit} sub="hacia la que tiende" term="volatilidad_largo_plazo" />` : null}
      ${Number.isFinite(d.persistence) ? html`<${Stat} label="Persistencia" value=${num(d.persistence, 3)} sub=${d.persistence >= 0.999 ? 'los shocks de volatilidad no se apagan' : 'cuánto de una racha pasa al paso siguiente'} term="persistencia" />` : null}
      ${halfLife !== null ? html`<${Stat} label="Semivida de una racha" value=${int(halfLife)} unit=${FREQS[freq] ? (halfLife === 1 ? FREQS[freq].unit : FREQS[freq].units) : 'pasos'} sub="lo que tarda en apagarse a la mitad" />` : null}
    <//>
  </div>`;
}

function SeasonalChart({ variable, spec, view, series, freq }) {
  const n = Math.min(view.seasonalFit.length, series.y.length);
  const comps = (spec.seasonality && spec.seasonality.components) || [];
  const { options, def } = useMemo(() => seasonWindows(freq, comps, n), [freq, comps.join(), n]);
  const [win, setWin] = useState(def);
  const span = options.some((o) => o.value === win) ? win : def;
  const log = spec.transform === 'log';
  const data = useMemo(() => {
    const from = Math.max(0, n - span);
    const fit = new Float64Array(n - from);
    for (let i = from; i < n; i++) { const s = view.seasonalFit[i]; fit[i - from] = log ? Math.exp(s) : s; }
    const t = series.t.subarray(from, n);
    return [
      { name: 'Datos', t, y: series.y.subarray(from, n) },
      { name: `Patrón de calendario ajustado${log ? ' (mediana)' : ''}`, t, y: fit, emphasis: true, color: 1 },
    ];
  }, [view, series, span, log, n]);
  const names = { hod: 'la hora del día', dow: 'el día de la semana', moy: 'el mes' };
  const parts = comps.map((c) => names[c]).filter(Boolean);
  return html`<div class="stack" id="val-estacional">
    <${LineChart} title="Estacionalidad: lo que el modelo atribuye al calendario" series=${data} freq=${freq} unit=${variable.unit || ''} height=${300} endLabels=${false}
      caption=${`La línea de color es la parte del valor que el modelo explica solo con el calendario${parts.length ? ` (${parts.join(', ')})` : ''}${spec.seasonality && spec.seasonality.trend ? ' y una tendencia' : ''}; el gris son los datos. La distancia entre las dos es lo que el modelo trata como desviación y devuelve poco a poco al patrón. Si en algún tramo del día, de la semana o del año los datos quedan siempre al mismo lado de la línea, falta un componente.`} />
    ${options.length > 1 ? html`<${Segmented} label="Tramo que se dibuja" value=${span} onChange=${setWin} options=${options} />` : null}
  </div>`;
}

function Charts({ variable, summary, view, derived, reading, freq, series }) {
  const spec = summary.spec || {};
  const assumed = reading.assumed;
  const zSeries = useMemo(() => [{ name: 'Residuo estandarizado', t: view.t, y: view.z }], [view]);
  const curves = useMemo(() => [{ name: assumed.curve, x: derived.curve.x, y: derived.curve.y }], [derived, assumed.curve]);

  const sh = derived.shares;
  const ref = assumed.kind === 'empirical' || assumed.broken ? 'una normal daría' : `la ${assumed.name} espera`;
  const lagUnit = FREQS[freq] ? FREQS[freq].units : undefined;
  const byChance = Math.max(1, Math.round(0.05 * derived.lags));
  // Sin distribución supuesta que dibujar (innovaciones empíricas, o una t sin sus grados de libertad), la normal es solo una referencia.
  const refOnly = assumed.kind === 'empirical' || (assumed.kind === 't' && !derived.theoretical);
  const histCaption = refOnly
    ? (assumed.kind === 'empirical'
      ? 'El modelo no supone ninguna curva: sortea entre estas mismas barras. La normal se dibuja solo como referencia, para ver cuánto se apartan de ella.'
      : 'No se ha podido reconstruir la t de Student del modelo: la normal se dibuja solo como referencia.')
    : `Las barras son los residuos; la curva, la ${assumed.name} que el modelo supone${assumed.kind === 't' ? ' (cuanto menor es ν, más gruesas son las colas)' : ''}. Mira el centro —¿más picudo que la curva?— y los extremos: barras donde la curva ya es casi cero son movimientos que el modelo cree casi imposibles.`;
  const qqCaption = refOnly
    ? (assumed.kind === 'empirical'
      ? 'Comparación con la normal, solo descriptiva. El modelo reutiliza estos mismos residuos, así que reproduce sus colas tal cual, también donde se despegan de la recta. A cambio, nunca simulará un shock mayor que el mayor de esta muestra.'
      : 'Comparación con la normal, solo descriptiva: no se ha podido reconstruir la t de Student del modelo.')
    : `Cada punto enfrenta un residuo con el valor que le correspondería bajo la ${assumed.name}. Sobre la recta, coinciden. Lo que importa son los extremos: si se despegan los dos en forma de S, las colas reales son más gruesas que las del modelo; si se despega uno solo, hay asimetría.`;

  return html`
    <div class="val-sub">
      <h4>Los residuos, a la vista</h4>
      <p class="small muted">Los contrastes resumen en un número; los gráficos enseñan dónde y cuándo.</p>
    </div>
    <div class="stack" id="val-g-tiempo">
      <${LineChart} title="Residuos estandarizados a lo largo del tiempo" series=${zSeries} freq=${freq} unit="desv. típicas" bandsY=${BANDS} endLabels=${false} height=${290}
        caption="Cada punto es la sorpresa de un paso, medida en desviaciones típicas del modelo. Si el modelo acierta, la serie oscila con la misma amplitud de principio a fin y casi todo queda dentro de la franja ±2. Tramos visiblemente más anchos, o épocas con muchos picos fuera, son rachas que el modelo no ha recogido." />
      <${Stats} ruled>
        <${Stat} label="Fuera de ±2" value=${pct(sh.out2, 1)} sub=${`${ref} ${pct(sh.exp2, 1)}`} />
        <${Stat} label="Fuera de ±3" value=${pct(sh.out3, 2)} sub=${`${ref} ${pct(sh.exp3, 2)}`} />
        ${derived.extreme ? html`<${Stat} label="Residuo más extremo" value=${num(derived.extreme.z, 1)} sub=${dateFor(derived.extreme.t, freq)} />` : null}
        <${Stat} label="Residuos" value=${int(derived.n)} sub="uno por paso del histórico" />
      <//>
    </div>
    <div class="val-pair" id="val-g-forma">
      <${Histogram} title="Su forma frente a la supuesta" values=${view.z} name="Residuos" xLabel="residuo estandarizado" curves=${curves} height=${290} caption=${histCaption} />
      <${QQPlot} title=${derived.theoretical ? 'Gráfico QQ frente a la t de Student supuesta' : refOnly ? 'Gráfico QQ frente a la normal (referencia)' : 'Gráfico QQ frente a la normal supuesta'}
        sample=${view.z} theoretical=${derived.theoretical || undefined} distName=${derived.theoretical ? assumed.name : undefined} height=${300} caption=${qqCaption} />
    </div>
    <div class="grid cols-2" id="val-g-acf">
      <${AcfChart} title="Memoria: autocorrelación de los residuos" acf=${derived.acfZ} n=${derived.n} maxLag=${derived.lags} name="Residuos" lagUnit=${lagUnit} height=${240}
        caption=${`Barras dentro de la banda: sin memoria apreciable en ese retardo. Con ${derived.lags} retardos, que ${byChance === 1 ? 'una' : `unas ${byChance}`} se ${byChance === 1 ? 'salga' : 'salgan'} por poco es lo normal por azar.`} />
      <${AcfChart} title="Rachas: autocorrelación de sus cuadrados" acf=${derived.acfZ2} n=${derived.n} maxLag=${derived.lags} name="Residuos al cuadrado" lagUnit=${lagUnit} height=${240}
        caption="El cuadrado mide el tamaño del residuo, sin su signo. Barras fuera de la banda en los primeros retardos: a un movimiento grande le siguen otros grandes, y el modelo no lo ha recogido." />
    </div>
    ${spec.vol && spec.vol !== 'const' && view.sigma && view.eps ? html`<${VolChart} variable=${variable} summary=${summary} view=${view} freq=${freq} volName=${reading.volName} />` : null}
    ${spec.seasonality && view.seasonalFit && series ? html`<${SeasonalChart} variable=${variable} spec=${spec} view=${view} series=${series} freq=${freq} />` : null}
  `;
}

export default function Residuos({ variable, summary, view, derived, reading, freq, series, loading, error }) {
  const spec = (summary && summary.spec) || variable.model || {};
  return html`<${Card} id="val-residuos" kicker="Prueba 1 · dentro de la muestra" title="¿Qué deja el modelo sin explicar?"
    sub=${`Los residuos de ${specName(spec)}`}>
    <${RichText} text=${INTRO} />
    ${reading && (view || !loading) ? html`
      <div class="val-panel" id="val-veredictos">
        <${Question} id="val-q-memoria" question="¿Queda memoria en los residuos?" r=${reading.memory} more=${READ_MEMORY} term="ljung_box" />
        <${Question} id="val-q-rachas" question="¿Quedan rachas de volatilidad?" r=${reading.clusters} more=${READ_CLUSTERS} term="arch_lm" />
        <${Question} id="val-q-forma" question="¿Tienen la forma supuesta?" r=${reading.shape} more=${READ_SHAPE} term=${reading.assumed.kind === 'normal' ? 'jarque_bera' : 'qq_plot'} />
      </div>
      <${Conclusion} overall=${reading.overall} />
      <${Explain} title="Cómo leer los tres contrastes en conjunto" text=${READ_ALL} />` : null}
    ${loading && !view ? html`<${Spinner} label="Reconstruyendo los residuos del modelo…" />` : null}
    ${error && !view ? html`<${Notice} tone="warn">No se han podido reconstruir los residuos para dibujarlos (${error}). Prueba a calibrar de nuevo en la pestaña Modelo.<//>` : null}
    ${view && derived && reading ? html`<${Charts} variable=${variable} summary=${summary} view=${view} derived=${derived} reading=${reading} freq=${freq} series=${series} />` : null}
    ${view && !derived ? html`<${Notice} tone="info">Hay demasiado pocos residuos para dibujarlos.<//>` : null}
  <//>`;
}
