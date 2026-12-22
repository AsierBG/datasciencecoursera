// «Una sola frecuencia»: el proyecto trabaja con una única frecuencia, que es la granularidad de
// las trayectorias. Esta tarjeta dice cuál es, avisa si alguna variable no la comparte y ofrece
// llevarlas todas a la misma (siempre hacia la más gruesa: una serie no se puede afinar).

import { html, useState } from '../../../../vendor/htm-preact.js';
import { FREQS, FREQ_ORDER, stepsLabel } from '../../../engine/core/time.js';
import { resample } from '../../../io/series.js';
import { getState, logDecision, updateVariable } from '../../store.js';
import { replaceVariableSeries, setProjectFrequency } from '../../actions.js';
import { Button, Card, Explain, Notice, Pill, Recommend, RichText, Segmented, Select, toast } from '../../components.js';
import { int } from '../../fmt.js';
import { AGG_HELP, AGG_OPTIONS, AGG_TEXT, coarserThan, coarsest, defaultAgg, freqLow, freqName, nextPaint } from './comun.js';

/**
 * Fija la frecuencia del proyecto y la de las variables sin histórico (que no tienen otra),
 * y lo anota en el registro de decisiones.
 */
export function applyProjectFrequency(freq, detail = '') {
  const before = getState().project;
  if (!before || !FREQS[freq]) return;
  const changed = before.settings.freq !== freq;
  if (changed) setProjectFrequency(freq);
  for (const v of getState().project.variables) {
    if (v.kind !== 'historical' && v.freq !== freq) updateVariable(v.id, (x) => { x.freq = freq; });
  }
  if (changed) {
    logDecision({ scope: 'datos', key: 'frecuencia', choice: freq, title: `La frecuencia del proyecto es ${freqLow(freq)}`, detail });
  }
}

/** Estado de las frecuencias del proyecto: { hist, freqs, target, mixed, projectFreq, aligned }. */
export function frequencyState(project, seriesMap) {
  const hist = [];
  for (const v of project.variables) {
    const s = v.kind === 'historical' ? seriesMap[v.seriesId] : null;
    if (s) hist.push({ v, s });
  }
  const freqs = [...new Set(hist.map((x) => x.s.freq).filter(Boolean))];
  const target = coarsest(freqs);
  const projectFreq = project.settings.freq || null;
  const mixed = freqs.length > 1;
  return { hist, freqs, target, mixed, projectFreq, aligned: !mixed && (hist.length === 0 || target === projectFreq) };
}

function listText(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

function AggRows({ rows, target, aggs, onAgg, idp }) {
  const weekendsOnly = rows.every((x) => x.s.freq === 'D') && target === 'B';
  if (weekendsOnly) {
    return html`<p class="small">${listText(rows.map((x) => `«${x.v.name}»`))}: se descartan los sábados y domingos; el resto de datos no cambia.</p>`;
  }
  return html`<div class="imp-freq-rows">
    ${rows.map((x, i) => html`<div class="imp-freq-row" key=${x.v.id}>
      <span><strong>${x.v.name}</strong> <span class="muted small">${freqLow(x.s.freq)} → ${freqLow(target)} · ${int(x.s.y.length)} datos</span></span>
      <div id=${`${idp}-agg-${i}`}><${Segmented} ariaLabel=${`Cómo agregar ${x.v.name}`} value=${aggs[x.v.id] || defaultAgg(x.v.nature?.category)}
        onChange=${(a) => onAgg(x.v.id, a)} options=${AGG_OPTIONS} /></div>
    </div>`)}
    <${RichText} class="small" text=${AGG_HELP} />
  </div>`;
}

export function FrequencyCard({ project, seriesMap }) {
  const [aggs, setAggs] = useState({});
  const [busy, setBusy] = useState(false);
  const [coarser, setCoarser] = useState('');
  const st = frequencyState(project, seriesMap);
  const { hist, freqs, target, mixed, projectFreq } = st;
  const onAgg = (id, a) => setAggs({ ...aggs, [id]: a });
  const nSteps = project.settings.nSteps;

  const bringAll = async (to, why) => {
    setBusy(true);
    await nextPaint();
    try {
      let moved = 0;
      // Primero se calcula todo: si alguna serie se quedara sin datos, no se toca ninguna.
      const plan = hist.filter((x) => x.s.freq !== to).map((x) => {
        const agg = aggs[x.v.id] || defaultAgg(x.v.nature?.category);
        return { x, agg, out: resample(x.s, to, agg) };
      });
      const short = plan.find((q) => q.out.y.length < 3);
      if (short) throw new Error(`«${short.x.v.name}» se quedaría con ${short.out.y.length === 1 ? '1 dato' : `${short.out.y.length} datos`} a frecuencia ${freqLow(to)}: no se puede modelizar. Elige una frecuencia más fina o quita esa variable.`);
      for (const { x, agg, out } of plan) {
        replaceVariableSeries(x.v.id, { t: out.t, y: out.y, freq: to },
          `Se agrega de frecuencia ${freqLow(x.s.freq)} a ${freqLow(to)} tomando ${AGG_TEXT[agg]} de cada intervalo: de ${int(x.s.y.length)} a ${int(out.y.length)} datos. ${why}`);
        moved++;
      }
      applyProjectFrequency(to, why);
      toast(`${moved === 1 ? '1 variable agregada' : `${moved} variables agregadas`} a frecuencia ${freqLow(to)}. Sus modelos habrá que calibrarlos de nuevo.`);
      setCoarser('');
    } catch (e) {
      toast(e?.message || 'No se ha podido cambiar la frecuencia.', 'critical');
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (hist.length === 0) {
    body = html`
      <p class="dprose">Sin históricos, la frecuencia la eliges tú: es el paso con el que avanzan las trayectorias (un punto por día, por hora…).</p>
      <${Select} id="frec-proyecto" label="Frecuencia del proyecto" value=${projectFreq || ''}
        onChange=${(f) => { if (f) applyProjectFrequency(f, 'Elegida a mano: el proyecto no tiene históricos.'); }}
        options=${[...(projectFreq ? [] : [{ value: '', label: 'Elige una…' }]), ...FREQ_ORDER.map((f) => ({ value: f, label: FREQS[f].label }))]} />`;
  } else if (mixed) {
    const off = hist.filter((x) => x.s.freq !== target);
    const groups = FREQ_ORDER.filter((f) => freqs.includes(f)).map((f) => `${hist.filter((x) => x.s.freq === f).length} ${freqLow(f)}`);
    body = html`
      <${Notice} tone="warn"><strong>Hay frecuencias mezcladas:</strong> ${listText(groups)}. Mientras sigan así, las correlaciones no se pueden estimar bien y las trayectorias no tendrían un paso común.<//>
      <div id="frec-mezcla"><${Recommend} title=${`Llevar todas a ${freqLow(target)}`}
        actions=${html`<${Button} id="frec-unificar" variant="primary" small icon="check" busy=${busy}
          onClick=${() => bringAll(target, 'Para que todas las variables compartan la frecuencia del proyecto.')}>Llevar todas a ${freqLow(target)}<//>`}>
        <p class="dprose">Una serie no se puede afinar (habría que inventar lo que pasó dentro de cada intervalo), así que la frecuencia común es la más gruesa que tienes. ${off.length === 1 ? 'Esta variable se agrega' : 'Estas variables se agregan'}:</p>
        <${AggRows} rows=${off} target=${target} aggs=${aggs} onAgg=${onAgg} idp="frec" />
        <p class="small muted">Si prefieres conservar la frecuencia fina, elimina o sustituye la variable más gruesa: no hay otra forma de igualarlas.</p>
      <//></div>`;
  } else if (target && target !== projectFreq) {
    body = html`
      <${Notice} tone="warn">${hist.length === 1 ? 'La serie cargada es' : 'Todas las series son de frecuencia'} <strong>${freqLow(target)}</strong>, pero el proyecto está configurado como ${projectFreq ? freqLow(projectFreq) : 'sin frecuencia'}.<//>
      <div class="row"><${Button} id="frec-adoptar" variant="primary" icon="check"
        onClick=${() => { applyProjectFrequency(target, 'Es la frecuencia de todos los históricos del proyecto.'); toast(`El proyecto trabaja ahora en frecuencia ${freqLow(target)}.`); }}>Usar ${freqLow(target)} como frecuencia del proyecto<//></div>`;
  } else {
    const options = coarserThan(target);
    const to = options.includes(coarser) ? coarser : '';
    body = html`
      <div class="frec-ok">
        <${Pill} tone="good">una sola frecuencia<//>
        <p class="dprose">${hist.length === 1 ? 'La serie es' : `Las ${hist.length} series son de frecuencia`} <strong>${freqLow(target)}</strong>. Cada punto de una trayectoria será ${target === 'H' || target === 'W' || target === 'B' ? 'una' : 'un'} ${FREQS[target].unit}: los ${int(nSteps)} puntos que tienes pedidos equivalen a ${stepsLabel(nSteps, target)}.</p>
      </div>
      ${options.length ? html`<${Explain} title="¿Prefieres trabajar a una frecuencia más gruesa?">
        <p>Tiene sentido si no necesitas tanto detalle: con datos horarios, simular 90 días son 2.160 puntos por trayectoria y hay que modelizar el perfil de cada hora. Pasar a diaria lo deja en 90 y simplifica el modelo. A cambio pierdes lo que ocurre dentro de cada intervalo.</p>
        <div class="stack" style="margin-top:var(--sp-3)">
          <${Select} id="frec-destino" label="Llevar todas las series a" value=${to} onChange=${setCoarser}
            options=${[{ value: '', label: 'Elige una frecuencia…' }, ...options.map((f) => ({ value: f, label: FREQS[f].label }))]} />
          ${to ? html`<${AggRows} rows=${hist} target=${to} aggs=${aggs} onAgg=${onAgg} idp="frec" />` : null}
          ${to ? html`<div class="row"><${Button} id="frec-cambiar" variant="primary" icon="check" busy=${busy}
            onClick=${() => bringAll(to, 'Se elige trabajar a una frecuencia más gruesa que la de los datos.')}>Pasar todo a ${freqLow(to)}<//></div>` : null}
        </div>
      <//>` : null}`;
  }

  return html`<${Card} id="datos-frecuencia" kicker="Granularidad" title="Una sola frecuencia"
    sub="Todas las variables avanzan con el mismo paso, y ese paso es el de las trayectorias."
    actions=${projectFreq ? html`<${Pill} tone=${st.aligned ? 'info' : 'warn'} icon=${st.aligned ? false : 'warn'}>proyecto: ${freqName(projectFreq)}<//>` : null}>
    ${body}
  <//>`;
}
