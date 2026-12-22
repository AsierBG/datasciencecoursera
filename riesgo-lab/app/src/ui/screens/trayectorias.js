// Pantalla Trayectorias: la petición (cuántas, de cuántos puntos, desde cuándo, con qué semilla),
// la generación, el abanico de cada variable y las comprobaciones frente al histórico.

import { html, useEffect, useMemo, useState } from '../../../vendor/htm-preact.js';
import { TRAJ } from '../../content/index.js';
import { FREQS, stepsLabel, stepsToDays } from '../../engine/core/time.js';
import { generationKey, getSeries, isModelled, navigate, shockVariables, useStore } from '../store.js';
import { cancelGenerate, generate, lastHistoryTime, setRequest } from '../actions.js';
import { AiBox } from '../assistant.js';
import {
  Button, Card, DataTable, Empty, Explain, Icon, Notice, NumberInput, Pill, Progress, Screen, Segmented, Stat, Stats, Term, toast,
} from '../components.js';
import { FanChart, Histogram } from '../charts.js';
import { auto, date, dateFor, duration, int, num } from '../fmt.js';

const WARN_VALUES = 5_000_000;
const BLOCK_VALUES = 40_000_000;

const STEP_PRESETS = {
  QH: [96, 672, 2880, 8640], H: [24, 168, 720, 2160], D: [30, 90, 180, 365], B: [21, 63, 126, 252],
  W: [13, 26, 52, 104], M: [12, 24, 36, 60], Q: [4, 8, 12, 20], Y: [3, 5, 10, 20],
};
const PATH_PRESETS = [500, 1000, 5000, 10000];

function horizonText(nSteps, freq) {
  if (!freq) return '';
  const days = stepsToDays(nSteps, freq);
  if (days < 2) return `≈ ${num(days * 24, 0)} horas`;
  if (days < 60) return `≈ ${num(days, 0)} días naturales`;
  if (days < 730) return `≈ ${num(days / 30.44, 1)} meses`;
  return `≈ ${num(days / 365.25, 1)} años`;
}

function toDateInput(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

function fromDateInput(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text || '');
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

function Request({ project, busy, fresh, hasGeneration }) {
  const st = project.settings;
  const freq = st.freq;
  const nVars = project.variables.length;
  const values = st.nPaths * st.nSteps * nVars;
  const pending = project.variables.filter((v) => !isModelled(v));
  const shocks = shockVariables(project);
  const dep = project.dependence;
  const depPending = shocks.length >= 2 && dep.mode !== 'independent' && !dep.manual && !dep.estimated;
  const last = lastHistoryTime(project);
  const unitWord = freq ? FREQS[freq].units : 'pasos';
  const presets = STEP_PRESETS[freq] || [30, 90, 180, 365];
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    try {
      await generate();
    } catch (e) {
      if (!e.cancelled) toast(e.message || 'No se han podido generar las trayectorias.', 'critical');
    } finally {
      setRunning(false);
    }
  };

  const size = values > BLOCK_VALUES ? 'block' : values > WARN_VALUES ? 'warn' : 'ok';
  const blocked = pending.length > 0 || !freq || size === 'block' || nVars === 0;

  return html`<${Card} kicker="La petición" title="¿Cuántas trayectorias y de cuántos puntos?"
    sub="Cada trayectoria es un futuro posible de todas tus variables a la vez.">
    <div class="grid cols-2">
      <div class="stack">
        <${NumberInput} id="req-paths" label="Trayectorias (N)" term="trayectoria" value=${st.nPaths} integer min=${10} max=${200000}
          onChange=${(v) => setRequest({ nPaths: v })} hint="Más trayectorias dan percentiles más estables, sobre todo en las colas." />
        <div class="chat-suggest">${PATH_PRESETS.map((n) => html`<button type="button" class="chip" aria-pressed=${String(st.nPaths === n)}
          onClick=${() => setRequest({ nPaths: n })}>${int(n)}</button>`)}</div>
      </div>
      <div class="stack">
        <${NumberInput} id="req-steps" label="Puntos por trayectoria (H)" term="horizonte" value=${st.nSteps} integer min=${2} max=${100000}
          unit=${unitWord} onChange=${(v) => setRequest({ nSteps: v })}
          hint=${freq ? `${stepsLabel(st.nSteps, freq)} ${horizonText(st.nSteps, freq)}. Granularidad ${FREQS[freq].label.toLowerCase()}, la de tus datos.` : 'Define primero la frecuencia en Datos.'} />
        <div class="chat-suggest">${presets.map((n) => html`<button type="button" class="chip" aria-pressed=${String(st.nSteps === n)}
          onClick=${() => setRequest({ nSteps: n })}>${freq ? stepsLabel(n, freq) : int(n)}</button>`)}</div>
      </div>
    </div>
    <div class="grid cols-2">
      <div class="stack">
        <${Segmented} label="¿Desde cuándo?" value=${st.start?.mode === 'date' ? 'date' : 'afterHistory'}
          onChange=${(m) => setRequest({ start: { mode: m, date: m === 'date' ? (st.start?.date ?? last) : null } })}
          options=${[
            { value: 'afterHistory', label: last !== null ? `Tras el último dato (${date(last)})` : 'Desde hoy' },
            { value: 'date', label: 'Desde una fecha' },
          ]} />
        ${st.start?.mode === 'date' ? html`<div class="field"><label for="req-date">Último instante conocido</label>
          <input id="req-date" class="input" type="date" value=${toDateInput(st.start.date)}
            onChange=${(e) => { const ms = fromDateInput(e.target.value); if (ms !== null) setRequest({ start: { mode: 'date', date: ms } }); }} />
          <div class="field-hint">La primera fecha simulada es la siguiente a esta. Los modelos parten del último valor observado.</div></div>` : null}
      </div>
      <div class="stack">
        <${NumberInput} id="req-seed" label="Semilla" term="semilla" value=${st.seed} integer min=${0} max=${4294967295}
          onChange=${(v) => setRequest({ seed: v })}
          hint="Con la misma semilla salen exactamente las mismas trayectorias, aquí y en el script de Python." />
        <div class="row tight"><${Button} small icon="dice" onClick=${() => setRequest({ seed: Math.floor(Math.random() * 4294967296) })}>Otra semilla<//></div>
      </div>
    </div>
    <div class="size-line" data-size=${size}>
      <span class="num">${int(st.nPaths)} × ${int(st.nSteps)} × ${int(nVars)} ${nVars === 1 ? 'variable' : 'variables'} = <strong>${int(values)}</strong> valores</span>
      ${size === 'ok' ? html`<${Pill} tone="good">tamaño cómodo<//>` : size === 'warn' ? html`<${Pill} tone="warn">tamaño grande<//>` : html`<${Pill} tone="critical">demasiado grande<//>`}
    </div>
    ${size === 'warn' ? html`<${Notice} tone="warn">Es una petición grande: generarla llevará un rato y los archivos pesarán decenas de megas. Excel puede no abrirlos con soltura.<//>` : null}
    ${size === 'block' ? html`<${Notice} tone="critical">Más de ${int(BLOCK_VALUES)} valores no caben en el navegador. Reduce trayectorias o puntos, usa una granularidad más gruesa, o genera aquí una tirada más pequeña y lanza la grande con el script de Python (da las mismas cifras).<//>` : null}
    ${size !== 'ok' && TRAJ?.tamano ? html`<${Explain} title="¿Por qué hay un límite de tamaño?" text=${[TRAJ.tamano.definition, TRAJ.tamano.read].filter(Boolean).join('\n\n')} />` : null}
    ${pending.length ? html`<${Notice} tone="warn">${pending.length === 1 ? 'Falta' : 'Faltan'} por modelizar: ${pending.map((v) => v.name).join(', ')}.
      <${Button} small variant="ghost" icon="chevronRight" onClick=${() => navigate('modelos')}>Ir a Modelos<//><//>` : null}
    ${depPending ? html`<${Notice} tone="warn">No has estimado la dependencia: las variables se simularían como si no tuvieran relación entre sí.
      <${Button} small variant="ghost" icon="chevronRight" onClick=${() => navigate('dependencia')}>Ir a Dependencia<//><//>` : null}
    ${hasGeneration && !fresh ? html`<${Notice} tone="info">Has cambiado algo desde la última generación. Vuelve a generar para que el abanico y los entregables correspondan a lo que ves aquí.<//>` : null}
    ${busy ? html`<${Progress} value=${busy.progress} label=${busy.label} />` : null}
    <div class="row">
      ${busy || running
        ? html`<${Button} icon="stop" onClick=${() => cancelGenerate()}>Cancelar<//>`
        : html`<${Button} id="generar" variant="primary" icon="play" disabled=${blocked} onClick=${run}>${hasGeneration ? 'Volver a generar' : 'Generar trayectorias'}<//>`}
      ${fresh ? html`<${Pill} tone="good">generadas con esta configuración<//>` : null}
    </div>
  <//>`;
}

function stepColumn(stored, nPaths, nSteps, k) {
  const out = new Float64Array(nPaths);
  for (let p = 0; p < nPaths; p++) out[p] = stored[p * nSteps + k];
  return out;
}

function Result({ project, gen }) {
  const { recipe, summary } = gen;
  const vars = recipe.variables;
  const [vid, setVid] = useState(vars[0]?.id);
  const [step, setStep] = useState(recipe.settings.nSteps - 1);
  useEffect(() => { if (!vars.some((v) => v.id === vid)) setVid(vars[0]?.id); }, [recipe]);
  useEffect(() => { setStep(recipe.settings.nSteps - 1); }, [recipe.settings.nSteps]);
  const v = vars.find((x) => x.id === vid) || vars[0];
  const sv = summary.variables[v.id];
  const freq = recipe.settings.freq;
  const times = useMemo(() => Float64Array.from(recipe.settings.times), [recipe]);
  const pv = project.variables.find((x) => x.id === v.id);
  const ser = pv ? getSeries(pv.seriesId) : null;
  const history = useMemo(() => {
    if (!ser) return null;
    const n = Math.min(ser.y.length, Math.max(40, Math.min(2000, recipe.settings.nSteps)));
    return { t: ser.t.slice(ser.t.length - n), y: ser.y.slice(ser.y.length - n) };
  }, [ser, recipe.settings.nSteps]);
  const k = Math.max(0, Math.min(recipe.settings.nSteps - 1, step));
  const atStep = useMemo(() => {
    if (!sv) return null;
    if (sv.stored) return stepColumn(sv.stored, summary.meta.nPaths, summary.meta.nSteps, k);
    return k === summary.meta.nSteps - 1 ? sv.last : null;
  }, [sv, k, summary]);
  if (!sv) return null;
  const pcts = sv.bands.p.map((q, i) => ({ q, value: sv.bands.values[i][k] }));
  const med = pcts.find((x) => x.q === 50)?.value;
  const p5 = pcts.find((x) => x.q === 5)?.value;
  const p95 = pcts.find((x) => x.q === 95)?.value;
  const unit = v.unit || '';
  return html`<${Card} kicker="El resultado" title="Abanico de trayectorias"
    sub=${`${int(summary.meta.nPaths)} trayectorias de ${stepsLabel(summary.meta.nSteps, freq)} · semilla ${summary.meta.seed}${Number.isFinite(summary.meta.elapsedMs) ? ` · ${duration(summary.meta.elapsedMs)}` : ''}`}>
    ${vars.length > 1 ? html`<${Segmented} ariaLabel="Variable" value=${v.id} onChange=${setVid}
      options=${vars.map((x) => ({ value: x.id, label: x.symbol, title: x.name }))} />` : null}
    <${FanChart} title=${`${v.name}${unit ? ` (${unit})` : ''}`} times=${times} bands=${sv.bands} mean=${sv.mean} central=${sv.center}
      samplePaths=${sv.samplePaths} history=${history} freq=${freq} unit=${unit} selectedStep=${k} onStepSelect=${setStep}
      caption="La banda oscura contiene la mitad central de las trayectorias en cada fecha; la intermedia, el 90 %; la clara, el 98 %. La línea gruesa es la mediana. Pulsa sobre el gráfico para ver la distribución en esa fecha." />
    <${Stats} ruled>
      <${Stat} label=${`Mediana · ${dateFor(times[k], freq)}`} value=${auto(med)} unit=${unit} sub=${`paso ${int(k + 1)} de ${int(summary.meta.nSteps)}`} term="mediana" />
      <${Stat} label="Media" value=${auto(sv.mean[k])} unit=${unit} term="media" />
      <${Stat} label="Rango del 90 %" value=${`${auto(p5)} – ${auto(p95)}`} unit=${unit} sub="entre el percentil 5 y el 95" term="intervalo_prediccion" />
      <${Stat} label="Senda central" value=${auto(sv.center[k])} unit=${unit} term="senda_central" />
    <//>
    <div class="grid cols-2">
      <div class="stack">
        <h4>Percentiles en ${dateFor(times[k], freq)}</h4>
        <${DataTable} dense columns=${[
          { key: 'q', label: 'Percentil', render: (r) => `P${r.q}` },
          { key: 'value', label: unit || 'Valor', num: true, render: (r) => auto(r.value, 5) },
        ]} rows=${pcts} />
      </div>
      <div class="stack">
        ${atStep ? html`<${Histogram} title="Distribución en esa fecha" values=${atStep} unit=${unit} height=${240}
          markers=${[{ x: med, label: 'mediana', kind: 'ref' }, { x: sv.mean[k], label: 'media', kind: 'mean' }]}
          caption="Cada barra cuenta cuántas trayectorias pasan por ese tramo de valores en la fecha elegida." />`
          : html`<${Notice} tone="info">Con una petición tan grande solo se guarda en memoria la distribución del último punto. Pulsa en el final del abanico para verla; el resto está en los archivos que descargues.<//>`}
      </div>
    </div>
    ${TRAJ?.abanico ? html`<${Explain} title="Cómo leer el abanico" text=${[TRAJ.abanico.read, TRAJ.embudo?.definition].filter(Boolean).join('\n\n')} />` : null}
    ${TRAJ?.media_vs_mediana ? html`<${Explain} title="¿Media, mediana o senda central?" text=${[TRAJ.media_vs_mediana.definition, TRAJ.senda_central?.definition].filter(Boolean).join('\n\n')} />` : null}
  <//>`;
}

const GROUP_ORDER = ['nivel', 'volatilidad', 'colas', 'dinámica', 'correlación'];
const GROUP_TITLES = { nivel: 'Valores posibles', volatilidad: 'Volatilidad', colas: 'Colas y asimetría', dinámica: 'Dinámica', correlación: 'Correlaciones' };

function Checks({ checks }) {
  const [showAll, setShowAll] = useState(false);
  if (!checks || !checks.length) return null;
  const ok = checks.filter((c) => c.ok === true).length;
  const bad = checks.filter((c) => c.ok === false).length;
  const info = checks.length - ok - bad;
  const fmt = (c, x) => (c.format === 'share' ? `${num(x * 100, 2)} %` : auto(x, 3));
  // Por defecto solo se despliega lo que pide atención; lo que cuadra queda resumido por grupo.
  const groups = GROUP_ORDER.map((g) => {
    const all = checks.filter((c) => c.group === g);
    return { g, all, items: showAll ? all : all.filter((c) => c.ok !== true), okCount: all.filter((c) => c.ok === true).length };
  }).filter((x) => x.all.length);
  return html`<${Card} kicker="Comprobaciones" title="¿Se parecen las trayectorias a la historia?"
    sub=${`${ok} dentro de tolerancia${bad ? ` · ${bad} que conviene revisar` : ''}${info ? ` · ${info} con explicación` : ''}`}
    actions=${ok ? html`<${Button} small variant="ghost" icon=${showAll ? 'chevronDown' : 'chevronRight'} aria-expanded=${String(showAll)}
      onClick=${() => setShowAll(!showAll)}>${showAll ? 'Ver solo lo que pide atención' : `Ver las ${checks.length} comprobaciones`}<//>` : null}>
    <p class="prose">Se comparan las variaciones paso a paso del histórico con las de una muestra de trayectorias. Una diferencia no es un fallo del programa: señala una decisión de modelización que quizá quieras revisar.</p>
    ${!bad && !info ? html`<${Notice} tone="good">Todo cuadra: las trayectorias reproducen la volatilidad, las colas, la dinámica y las correlaciones del histórico dentro de la tolerancia.<//>` : null}
    ${TRAJ?.comprobaciones ? html`<${Explain} title="Cómo leer estas comprobaciones" text=${[TRAJ.comprobaciones.definition, TRAJ.comprobaciones.read, TRAJ.comprobaciones.caveat].filter(Boolean).join('\n\n')} />` : null}
    ${groups.map(({ g, all, items, okCount }) => html`<div class="stack tight" key=${g}>
      <div class="row between"><h4>${GROUP_TITLES[g] || g}</h4>
        <span class="small muted num">${okCount === all.length ? `${all.length === 1 ? 'cuadra' : `las ${all.length} cuadran`}` : `${okCount} de ${all.length} cuadran`}</span></div>
      ${items.length ? html`<div class="checks">
        ${items.map((c) => html`<div class="check" key=${c.id}>
          <div class="check-main"><strong>${c.label}</strong><span class="muted small">${c.detail}</span></div>
          <div class="check-nums num">
            <span><span class="faint">histórico</span> ${fmt(c, c.target)}</span>
            <span><span class="faint">simulado</span> ${fmt(c, c.simulated)}</span>
          </div>
          <div class="check-pill">${c.ok === true ? html`<${Pill} tone="good">cuadra<//>` : c.ok === false ? html`<${Pill} tone="warn">revisar<//>` : html`<${Pill} tone="info">esperable<//>`}</div>
        </div>`)}
      </div>` : null}
    </div>`)}
    <${AiBox} id="ia-comprobaciones" title="Pregunta a Claude por las comprobaciones"
      presets=${['¿Qué significan las comprobaciones que no cuadran y qué cambiarías?', '¿Me puedo fiar de estas trayectorias para mi uso?']} />
  <//>`;
}

export default function Trayectorias() {
  const { project, generation, busy } = useStore((s) => ({ project: s.project, generation: s.runtime.generation, busy: s.runtime.busy.generate || null }));
  if (!project) return null;
  if (!project.variables.length) {
    return html`<${Screen} stepId="trayectorias" step=${4} noNotebook>
      <${Empty} title="Todavía no hay variables" text="Carga algún histórico en la pantalla **Datos** y elige su modelo; después vuelve aquí para pedir las trayectorias.">
        <${Button} variant="primary" icon="upload" onClick=${() => navigate('datos')}>Ir a Datos<//>
      <//>
    <//>`;
  }
  const fresh = !!generation && generation.key === generationKey(project);
  return html`<${Screen} stepId="trayectorias" step=${4}>
    <${Request} project=${project} busy=${busy} fresh=${fresh} hasGeneration=${!!generation} />
    ${generation ? html`<${Result} project=${project} gen=${generation.value} />` : html`<${Card} sunken>
      <div class="row"><${Icon} name="chart" /><span class="muted">Cuando generes, aquí verás el abanico de cada variable, la distribución en la fecha que elijas y las comprobaciones frente al histórico.</span></div>
    <//>`}
    ${generation ? html`<${Checks} checks=${generation.value.checks} />` : null}
    ${fresh ? html`<div class="row end"><${Button} variant="primary" icon="chevronRight" onClick=${() => navigate('entregables')}>Siguiente: Entregables<//></div>` : null}
  <//>`;
}
