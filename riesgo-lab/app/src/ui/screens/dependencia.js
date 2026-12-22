// Pantalla Dependencia: cómo se mueven juntas las variables (correlación de los shocks)
// y con qué mecanismo se simula esa dependencia (independencia, cópulas o remuestreo conjunto).

import { html, useEffect, useState } from '../../../vendor/htm-preact.js';
import { DEPENDENCE, plainText } from '../../content/index.js';
import { cholesky, isCorrelationMatrix } from '../../engine/core/linalg.js';
import { dependenceKey, isModelled, navigate, shockVariables, useStore } from '../store.js';
import {
  estimateDependence, repairCorrelation, restoreEstimatedCorrelation, rollingCorrelation, setCorrelation, setDependence,
} from '../actions.js';
import { AiBox } from '../assistant.js';
import {
  Button, Card, ChoiceList, DataTable, Empty, Evidence, Explain, Notice, NumberInput, Pill, Recommend, RichText, Screen, Segmented, Spinner, Stat, Stats, Term, toast,
} from '../components.js';
import { Heatmap, LineChart, ScatterChart } from '../charts.js';
import { int, num } from '../fmt.js';

const METHODS = [
  { value: 'kendall', label: 'Kendall (recomendada)' },
  { value: 'spearman', label: 'Spearman' },
  { value: 'pearson', label: 'Pearson' },
];
const MODE_LABELS = { independent: 'Independientes', gaussian: 'Cópula gaussiana', t: 'Cópula t', historical: 'Remuestreo histórico conjunto' };

function modeText(mode, field) {
  return DEPENDENCE?.modes?.[mode]?.[field] || '';
}

function plain(text) {
  return text ? plainText(text) : '';
}

/** Propuesta por reglas del mecanismo de dependencia. */
function suggestMode(project, result) {
  const est = project.dependence.estimated;
  if (!est) return null;
  const tc = est.tCopula;
  const tails = est.tail || [];
  // Un par "se excede" si sus extremos coinciden claramente más de lo que da una gaussiana
  // con la misma correlación (más de dos errores estándar, con datos suficientes en la cola).
  const exceeds = (t) => {
    if (t.reliable === false) return false;
    if (Number.isFinite(t.zLower) || Number.isFinite(t.zUpper)) return t.zLower > 2 || t.zUpper > 2;
    return Number.isFinite(t.lower) && Number.isFinite(t.gaussianExpected) && (t.lower > t.gaussianExpected + 0.1 || t.upper > t.gaussianExpected + 0.1);
  };
  const excess = tails.filter(exceeds).length;
  const evidence = [];
  if (tc) evidence.push({ label: 'Grados de libertad de la cópula t ajustada', value: num(tc.nu, 1), verdict: tc.nu < 15 ? 'warn' : 'info' });
  if (tc) evidence.push({ label: 'Mejora de verosimilitud frente a la gaussiana', value: num(tc.logLik - tc.logLikGaussian, 1), verdict: tc.prefersT ? 'warn' : 'info' });
  if (tails.length) evidence.push({ label: 'Pares con más coincidencia de extremos de la que permite la gaussiana', value: `${excess} de ${tails.length}`, verdict: excess ? 'warn' : 'good' });
  evidence.push({ label: 'Observaciones comunes', value: int(est.nObs), verdict: est.nObs < 100 ? 'warn' : 'good' });
  void result;
  if (tc && tc.prefersT) {
    return { mode: 't', nu: Math.max(3, Math.round(tc.nu)), title: `Cópula t con ν = ${Math.max(3, Math.round(tc.nu))}`,
      why: 'Los movimientos extremos de tus variables coinciden más a menudo de lo que permite una cópula gaussiana. La cópula t mantiene las mismas correlaciones y añade esa coincidencia en las colas.', evidence };
  }
  return { mode: 'gaussian', title: 'Cópula gaussiana',
    why: est.nObs < 100
      ? 'Con pocas observaciones comunes no se puede medir bien la dependencia en las colas: lo prudente es quedarse con la correlación, que es lo que sí se estima con cierta fiabilidad.'
      : 'Las correlaciones describen bien cómo se mueven juntas tus variables y no hay evidencia clara de que los extremos coincidan más de lo que eso implica.', evidence };
}

function PairDetail({ project, a, b, result }) {
  const [win, setWin] = useState(60);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const va = project.variables.find((v) => v.id === a);
  const vb = project.variables.find((v) => v.id === b);
  useEffect(() => {
    let on = true;
    setData(null);
    setErr(null);
    rollingCorrelation(a, b, win).then((r) => { if (on) setData(r); }).catch((e) => { if (on) setErr(e.message); });
    return () => { on = false; };
  }, [a, b, win]);
  if (!va || !vb) return null;
  const est = result?.estimate;
  const ia = est ? est.ids.indexOf(a) : -1;
  const ib = est ? est.ids.indexOf(b) : -1;
  const pair = est && ia >= 0 && ib >= 0 ? est.pairs.find((p) => (p.i === ia && p.j === ib) || (p.i === ib && p.j === ia)) : null;
  const tail = (result?.tail || []).find((t) => (t.i === ia && t.j === ib) || (t.i === ib && t.j === ia));
  const stab = (result?.stability || []).find((s) => (s.i === ia && s.j === ib) || (s.i === ib && s.j === ia));
  return html`<${Card} kicker="Un par, de cerca" title=${`${va.symbol} y ${vb.symbol}`} sub=${`${va.name} · ${vb.name}`}>
    ${pair ? html`<${Stats} ruled>
      <${Stat} label="Correlación de los shocks" value=${num(pair.rho, 2)} sub=${Number.isFinite(pair.ciLow) ? `intervalo del 95 %: ${num(pair.ciLow, 2)} a ${num(pair.ciHigh, 2)}` : null} />
      ${tail ? html`<${Stat} label="Coincidencia de caídas extremas" value=${num(tail.lower, 2)} sub=${`una gaussiana daría ${num(tail.gaussianExpected, 2)}`} term="dependencia_colas" />` : null}
      ${tail ? html`<${Stat} label="Coincidencia de subidas extremas" value=${num(tail.upper, 2)} sub=${`una gaussiana daría ${num(tail.gaussianExpected, 2)}`} />` : null}
      ${stab ? html`<${Stat} label="Primera mitad → segunda mitad" value=${`${num(stab.firstHalf, 2)} → ${num(stab.secondHalf, 2)}`}
        sub=${stab.pValue < 0.05 ? 'la correlación ha cambiado' : 'sin cambio significativo'} />` : null}
    <//>` : null}
    ${err ? html`<${Notice} tone="warn">${err}<//>` : null}
    ${!data && !err ? html`<${Spinner} label="Cargando los residuos del par…" />` : null}
    ${data ? html`<div class="grid cols-2">
      <${ScatterChart} title="Shock de una frente a shock de la otra" x=${data.z1} y=${data.z2} xLabel=${va.symbol} yLabel=${vb.symbol} highlightTails fitLine height=${300}
        caption="Cada punto es una fecha. Si la nube se alarga en diagonal, se mueven juntas; fíjate en las esquinas: ahí están los extremos que coinciden." />
      <div class="stack">
        <${LineChart} title="Correlación a lo largo del tiempo" series=${[{ name: `Correlación móvil (${win} datos)`, t: data.t, y: data.rho }]} height=${250}
          caption="Si esta línea oscila mucho, una sola cifra de correlación resume mal la relación: es una limitación que el informe recoge." />
        <${Segmented} label="Ventana" value=${win} onChange=${setWin} options=${[{ value: 30, label: '30' }, { value: 60, label: '60' }, { value: 120, label: '120' }, { value: 250, label: '250' }]} />
      </div>
    </div>` : null}
  <//>`;
}

function MatrixEditor({ project }) {
  const d = project.dependence;
  const vars = d.order.map((id) => project.variables.find((v) => v.id === id)).filter(Boolean);
  // Válida = es una matriz de correlación y además se puede factorizar (hace falta para simular).
  const valid = isCorrelationMatrix(d.matrix, 1e-8) && cholesky(d.matrix) !== null;
  const rows = [];
  for (let i = 0; i < vars.length; i++) for (let j = i + 1; j < vars.length; j++) rows.push({ i, j });
  return html`<${Card} kicker="Opcional" title="Ajustar correlaciones a mano"
    sub="Para imponer una visión propia o completar pares sin histórico común.">
    <${DataTable} dense columns=${[
      { key: 'pair', label: 'Par', render: (r) => html`<code>${vars[r.i].symbol}</code> – <code>${vars[r.j].symbol}</code>` },
      { key: 'est', label: 'Estimada', num: true, render: (r) => (d.estimated && d.estimated.matrix[r.i] ? num(d.estimated.matrix[r.i][r.j], 2) : '—') },
      { key: 'val', label: 'En uso', render: (r) => html`<${NumberInput} id=${`corr-${r.i}-${r.j}`} value=${Number(d.matrix[r.i][r.j].toFixed(4))} min=${-0.999} max=${0.999} width="7.5em"
        onChange=${(x) => setCorrelation(r.i, r.j, x)} />` },
    ]} rows=${rows} />
    <div class="row">
      ${valid ? html`<${Pill} tone="good">matriz válida<//>` : html`<${Pill} tone="critical">matriz no válida<//>`}
      ${d.manual ? html`<${Pill} tone="info">editada a mano<//>` : null}
      ${!valid ? html`<${Button} small icon="refresh" onClick=${() => { const r = repairCorrelation(); if (r) toast('Matriz sustituida por la válida más cercana.'); }}>Reparar<//>` : null}
      ${d.manual && d.estimated ? html`<${Button} small variant="ghost" onClick=${() => restoreEstimatedCorrelation()}>Volver a la estimada<//>` : null}
    </div>
    ${!valid ? html`<${Notice} tone="critical">Estas correlaciones se contradicen entre sí: no existe ningún conjunto de variables que las cumpla todas a la vez. <${Term} id="matriz_psd">¿Qué significa?<//> «Reparar» busca la matriz válida más parecida.<//>` : null}
  <//>`;
}

export default function Dependencia() {
  const { project, runtime, busy } = useStore((s) => ({ project: s.project, runtime: s.runtime.dependence, busy: s.runtime.busy.dependence || null }));
  const [pair, setPair] = useState(null);
  const [running, setRunning] = useState(false);
  if (!project) return null;
  const shocks = shockVariables(project);
  const d = project.dependence;
  const estimable = shocks.filter((v) => v.kind === 'historical' && isModelled(v));
  const fresh = !!runtime && runtime.key === dependenceKey(project);
  const result = fresh ? runtime.value : null;

  // Al entrar con una estimación guardada pero sin datos en memoria, se recalcula sola.
  useEffect(() => {
    if (!fresh && d.estimated && estimable.length >= 2 && !running) {
      setRunning(true);
      estimateDependence({ method: d.method }).catch(() => {}).finally(() => setRunning(false));
    }
  }, [fresh, !!d.estimated]);

  if (shocks.length < 2) {
    return html`<${Screen} stepId="dependencia" step=${3}>
      <${Empty} title="Con una sola variable aleatoria no hay dependencia que modelizar"
        text="La dependencia describe cómo se mueven varias variables a la vez. Si añades más variables en **Datos**, aquí estimarás sus correlaciones.">
        <${Button} variant="primary" icon="chevronRight" onClick=${() => navigate('trayectorias')}>Siguiente: Trayectorias<//>
      <//>
    <//>`;
  }

  const run = async (method) => {
    setRunning(true);
    try {
      const r = await estimateDependence({ method });
      if (r.warning) toast(r.warning, 'critical');
      else if (!r.estimate) toast('Hacen falta al menos dos variables con histórico y modelo calibrado.', 'critical');
    } catch (e) {
      toast(e.message || 'No se ha podido estimar la dependencia.', 'critical');
    } finally {
      setRunning(false);
    }
  };
  const labels = d.order.map((id) => project.variables.find((v) => v.id === id)?.symbol || id);
  const sug = suggestMode(project, result);
  const notModelled = shocks.filter((v) => !isModelled(v));
  const noHistory = shocks.filter((v) => v.kind !== 'historical');
  const choose = (mode, extra = {}, source = 'usuario') => setDependence({ mode, ...extra }, {
    decision: { scope: 'dependencia', key: 'copula', choice: mode, source, title: `Mecanismo de dependencia: ${MODE_LABELS[mode]}`, detail: source === 'consejero' && sug ? sug.why : '' },
  });
  const selPair = pair && d.order.includes(pair[0]) && d.order.includes(pair[1]) ? pair : (d.estimated?.ids?.length >= 2 ? [d.estimated.ids[0], d.estimated.ids[1]] : null);

  return html`<${Screen} stepId="dependencia" step=${3}>
    <${Card} kicker="Decisión 1" title="¿Cuánto se mueven juntas?"
      sub="Se mide la correlación entre los shocks de cada modelo (sus residuos estandarizados), no entre los precios."
      actions=${html`<${Button} variant=${d.estimated ? 'default' : 'primary'} icon="link" busy=${running || !!busy} disabled=${estimable.length < 2}
        onClick=${() => run(d.method)}>${d.estimated ? 'Volver a estimar' : 'Estimar correlaciones'}<//>`}>
      ${notModelled.length ? html`<${Notice} tone="warn">Sin modelo calibrado no hay residuos: ${notModelled.map((v) => v.name).join(', ')} ${notModelled.length === 1 ? 'queda' : 'quedan'} fuera de la estimación.
        <${Button} small variant="ghost" icon="chevronRight" onClick=${() => navigate('modelos')}>Ir a Modelos<//><//>` : null}
      ${noHistory.length ? html`<${Notice} tone="info">${noHistory.map((v) => v.name).join(', ')} no ${noHistory.length === 1 ? 'tiene' : 'tienen'} histórico: su correlación con las demás empieza en cero y puedes fijarla a mano más abajo.<//>` : null}
      <${Segmented} label="Medida de correlación" value=${d.method} options=${METHODS}
        onChange=${(m) => { setDependence({ method: m }); if (d.estimated) run(m); }} />
      ${DEPENDENCE?.methods?.[d.method] ? html`<${RichText} text=${DEPENDENCE.methods[d.method].chooseWhen || DEPENDENCE.methods[d.method].whatItIs} />` : null}
      ${d.estimated ? html`
        <${Heatmap} title="Correlación de los shocks" labels=${labels} matrix=${d.matrix} height=${Math.min(460, 120 + 56 * labels.length)}
          onCellClick=${(i, j) => { if (i !== j) setPair([d.order[i], d.order[j]]); }}
          caption=${`Estimada con ${int(d.estimated.nObs)} fechas comunes. Azul: se mueven en sentidos opuestos; rojo: en el mismo. Pulsa una casilla para ver ese par de cerca.`} />
        ${d.estimated.nObs < 60 ? html`<${Notice} tone="warn">Solo hay ${int(d.estimated.nObs)} fechas en común entre los históricos: las correlaciones tienen mucho margen de error.<//>` : null}`
        : html`<${Notice} tone="info">Todavía no hay estimación. Mientras tanto, las variables se simularían como independientes entre sí.<//>`}
      ${DEPENDENCE?.notes?.shocks_not_levels ? html`<${Explain} title="¿Por qué los shocks y no los precios?" text=${DEPENDENCE.notes.shocks_not_levels} />` : null}
    <//>

    ${d.estimated && selPair && result ? html`<${PairDetail} project=${project} a=${selPair[0]} b=${selPair[1]} result=${result} />` : null}

    <${Card} kicker="Decisión 2" title="¿Cómo se simula esa dependencia?"
      sub="La correlación dice cuánto se mueven juntas; el mecanismo decide qué pasa en los días extremos.">
      ${sug ? html`<${Recommend} title=${sug.title}
        actions=${d.mode === sug.mode && (sug.mode !== 't' || d.nu === sug.nu) ? html`<${Pill} tone="good">en uso<//>`
          : html`<${Button} small variant="primary" onClick=${() => choose(sug.mode, sug.nu ? { nu: sug.nu } : {}, 'consejero')}>Usar la propuesta<//>`}>
        <p class="prose">${sug.why}</p>
        <${Evidence} items=${sug.evidence} />
      <//>` : null}
      <${ChoiceList} ariaLabel="Mecanismo de dependencia" value=${d.mode} onChange=${(m) => choose(m)}
        options=${['independent', 'gaussian', 't', 'historical'].map((m) => ({
          value: m, title: DEPENDENCE?.modes?.[m]?.label || MODE_LABELS[m], text: plain(modeText(m, 'oneLiner')),
          badge: sug && sug.mode === m ? html`<span class="recommend-tag">propuesta</span>` : null,
        }))} />
      ${d.mode === 't' ? html`<${NumberInput} id="dep-nu" label="Grados de libertad de la cópula (ν)" value=${d.nu} min=${2.1} max=${100} width="8em"
        hint="Cuanto más bajo, más coinciden los extremos. Por encima de 30 apenas se distingue de la gaussiana."
        onChange=${(x) => setDependence({ nu: x })} />` : null}
      ${d.mode === 'historical' ? html`<${NumberInput} id="dep-block" label="Longitud media de los bloques" value=${d.blockLength} integer min=${1} max=${250} width="8em" unit="pasos"
        hint="1 = se sortea una fecha del histórico en cada paso. Más de 1 = se copian rachas de fechas consecutivas, lo que conserva también las rachas de volatilidad comunes."
        onChange=${(x) => setDependence({ blockLength: x })} />` : null}
      ${modeText(d.mode, 'whatItIs') ? html`<${Explain} title=${`Cómo funciona: ${MODE_LABELS[d.mode].toLowerCase()}`} open
        text=${[modeText(d.mode, 'whatItIs'), modeText(d.mode, 'chooseWhen'), modeText(d.mode, 'avoidWhen')].filter(Boolean).join('\n\n')} />` : null}
      ${d.mode === 'independent' && d.estimated ? html`<${Notice} tone="warn">Has estimado correlaciones pero vas a simular sin ellas. Es una decisión válida si quieres aislar cada variable, pero las trayectorias conjuntas no reproducirán cómo se mueven juntas.<//>` : null}
      ${DEPENDENCE?.notes?.jumps_independent ? html`<${Explain} title="Un límite que conviene conocer: los saltos" text=${DEPENDENCE.notes.jumps_independent} />` : null}
    <//>

    <${MatrixEditor} project=${project} />

    <${AiBox} id="ia-dependencia" title="Pregunta a Claude por la dependencia"
      presets=${['Interpreta la matriz de correlaciones de mi proyecto.', '¿Cópula gaussiana o t para estas variables, y por qué?', '¿Qué correlaciones me parecen poco fiables?']} />

    <div class="row end"><${Button} variant="primary" icon="chevronRight" onClick=${() => navigate('trayectorias')}>Siguiente: Trayectorias<//></div>
  <//>`;
}
