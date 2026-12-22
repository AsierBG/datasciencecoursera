// Pestaña Modelo de una variable: el modelo como una secuencia corta de decisiones, cada
// una con la propuesta del consejero, su evidencia, las alternativas y la elección del
// usuario; después la calibración y la lectura de los parámetros en llano.
//
// Con histórico:   propuesta → siete decisiones → calibrar → modelo calibrado →
//                  comparar con otros modelos → modelos clásicos → Claude.
// Sin histórico:   se define por criterio (proceso con parámetros a mano o distribución).
// Determinista:    un valor constante o una curva.
//
// Las piezas están en ./modelo/*.js. Todo cambio pasa por ui/actions.js y queda anotado
// para el informe metodológico.

import { html, useEffect, useMemo, useRef, useState } from '../../../../vendor/htm-preact.js';
import { BLOCKS, PRESETS } from '../../../content/index.js';
import { specName } from '../../../engine/advisor.js';
import { stepsToDays } from '../../../engine/core/time.js';
import { getSeries, isModelled, navigate, setUi, useStore, variableById } from '../../store.js';
import { applyRecommendation, ensureDiagnostics, fitVariable, setDrift, setModelSpec } from '../../actions.js';
import { AiBox } from '../../assistant.js';
import { Button, Card, Explain, Notice, Pill, Recommend, RichText, Spinner, toast } from '../../components.js';
import { BLOCK_ORDER, ProposalTag, choiceLabel, differingBlocks, joinEs } from './modelo/shared.js';
import { Decisiones } from './modelo/decisiones.js';
import { Calibrado } from './modelo/calibrado.js';
import { Clasicos, Comparar } from './modelo/comparar.js';
import { Determinista, Parametrica } from './modelo/sinhistorico.js';

const YEAR_MS = 365.25 * 86_400_000;
const DAY_MS = 86_400_000;
const NO_FACTS = { n: 0, nonPositive: 0, min: NaN, mean: NaN, median: NaN, months: 0, slots: 0, slotsNeeded: 0, firstT: NaN, lastT: NaN, lastY: NaN, years: NaN };

/** Datos básicos del histórico que condicionan las opciones (se calculan una vez por serie). */
function seriesFacts(series, freq) {
  if (!series || !series.y || !series.y.length) return NO_FACTS;
  const { t, y } = series;
  const n = y.length;
  const slotsNeeded = freq === 'H' ? 24 : freq === 'QH' ? 96 : 0;
  const months = new Set();
  const slots = new Set();
  let nonPositive = 0;
  let min = Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (!(y[i] > 0)) nonPositive++;
    if (y[i] < min) min = y[i];
    sum += y[i];
    const d = new Date(t[i]);
    months.add(d.getUTCMonth());
    if (slotsNeeded) slots.add(slotsNeeded === 96 ? d.getUTCHours() * 4 + Math.floor(d.getUTCMinutes() / 15) : d.getUTCHours());
  }
  const sorted = Float64Array.from(y).sort();
  const median = n % 2 ? sorted[(n - 1) / 2] : 0.5 * (sorted[n / 2 - 1] + sorted[n / 2]);
  return { n, nonPositive, min, mean: sum / n, median, months: months.size, slots: slots.size, slotsNeeded, firstT: t[0], lastT: t[n - 1], lastY: y[n - 1], years: (t[n - 1] - t[0]) / YEAR_MS };
}

// ── La propuesta del consejero ───────────────────────────────────────────────

function Avisos({ warnings }) {
  if (!warnings || !warnings.length) return null;
  return warnings.map((w, i) => html`<${Notice} key=${i} tone=${w.level === 'warn' ? 'warn' : 'info'}>${w.text}<//>`);
}

function Propuesta({ variable, rec, busy, onAdopt, onReview }) {
  const preset = rec.primary.presetId ? PRESETS[rec.primary.presetId] : null;
  return html`<div class="mdl-proposal" id="modelo-propuesta"><${Recommend} tag="Propuesta del consejero" title=${rec.primary.name}>
    <p class="mdl-p">${preset ? preset.oneLiner : 'Una combinación de bloques a la medida de lo que el diagnóstico ha visto en esta serie.'}${' '}
      Sale de aplicar reglas fijas al diagnóstico de <strong>${variable.name}</strong>: cada decisión cita los números que la sostienen.</p>
    <ul class="mdl-steps" aria-label="Lo que propone en cada decisión">
      ${BLOCK_ORDER.map((b) => html`<li key=${b}><span class="muted">${BLOCKS[b].title}</span><strong>${choiceLabel(rec.primary.spec, b, variable.unit)}</strong></li>`)}
    </ul>
    <${Avisos} warnings=${rec.warnings} />
    <div class="row">
      <${Button} id="modelo-adoptar" variant="primary" icon="check" busy=${busy} onClick=${onAdopt}>Adoptar la propuesta y calibrar<//>
      <${Button} id="modelo-revisar" variant="ghost" disabled=${busy} onClick=${onReview}>Revisarla antes, decisión a decisión<//>
    </div>
    <p class="small muted">Es un punto de partida, no un veredicto: todas las decisiones se pueden cambiar aquí abajo, y el informe recogerá lo que cambies y por qué.</p>
  <//></div>`;
}

function Estado({ variable, model, rec, calibrated, fallback, busy, onCalibrate, onValidate, onBack }) {
  const differing = rec ? differingBlocks(model, rec) : [];
  const names = differing.map((b) => BLOCKS[b].title.toLowerCase());
  let text;
  if (!rec) text = html`Modelo actual: <strong>${specName(model)}</strong>.`;
  else if (fallback) text = html`El consejero propuso <strong>${fallback.from}</strong>, pero no se pudo calibrar con garantías y adoptó en su lugar <strong>${fallback.to}</strong>, el mejor de los comparables que sí convergen.`;
  else if (!differing.length) text = html`El modelo actual es <${ProposalTag}>la propuesta del consejero<//> <strong>${rec.primary.name}</strong>.`;
  else text = html`El modelo actual, <strong>${specName(model)}</strong>, se aparta de la propuesta del consejero (${rec.primary.name}) en ${differing.length === 1 ? 'una decisión' : `${differing.length} decisiones`}: ${joinEs(names)}.`;
  return html`<div class="mdl-status" id="modelo-estado" data-state=${calibrated ? 'ok' : 'pending'}>
    <div class="mdl-status-text">
      ${calibrated ? html`<${Pill} tone="good">calibrado<//>` : html`<${Pill} tone="warn">sin calibrar<//>`}
      <span>${text} ${calibrated ? 'Siguiente paso: comprobar que funciona.' : 'Siguiente paso: calibrarlo.'}</span>
    </div>
    <div class="row tight">
      ${rec && differing.length && !fallback ? html`<${Button} id="modelo-volver-propuesta" small variant="ghost" icon="refresh" disabled=${busy} onClick=${onBack}>Volver a la propuesta<//>` : null}
      ${calibrated
        ? html`<${Button} id="modelo-validar-arriba" small icon="chevronRight" onClick=${onValidate}>Ver si funciona<//>`
        : html`<${Button} id="modelo-calibrar-arriba" small variant="primary" icon="play" busy=${busy} onClick=${onCalibrate}>Calibrar<//>`}
    </div>
  </div>`;
}

// ── Variable con histórico ───────────────────────────────────────────────────

function Historico({ variable }) {
  const id = variable.id;
  const rt = useStore((s) => ({
    diag: s.runtime.diagnostics[id] || null,
    rec: s.runtime.recommendations[id] || null,
    cand: s.runtime.candidates[id] || null,
    busyFit: s.runtime.busy[`fit:${id}`] || null,
    busyCand: s.runtime.busy[`cand:${id}`] || null,
    busyDiag: !!s.runtime.busy[`diag:${id}`],
    projFreq: s.project ? s.project.settings.freq : null,
    nSteps: s.project ? s.project.settings.nSteps : 0,
  }));
  const [diagError, setDiagError] = useState(null);
  const [working, setWorking] = useState(null);      // 'adopt' | 'fit' | null
  const [fitError, setFitError] = useState(null);
  const calibrarRef = useRef(null);

  const series = getSeries(variable.seriesId);
  const freq = variable.freq || (series && series.freq) || rt.projFreq;
  const facts = useMemo(() => seriesFacts(series, freq), [series, freq]);
  const history = useMemo(() => {
    if (!series || !series.y || !series.y.length) return null;
    const n = Math.min(series.y.length, 260);
    return { t: series.t.slice(series.t.length - n), y: series.y.slice(series.y.length - n) };
  }, [series]);
  const horizonEnd = Number.isFinite(facts.lastT) && rt.nSteps > 0 ? facts.lastT + stepsToDays(rt.nSteps, freq) * DAY_MS : NaN;

  const loadDiagnostics = () => {
    setDiagError(null);
    ensureDiagnostics(id).catch((e) => setDiagError((e && e.message) || 'No se ha podido analizar el histórico.'));
  };
  useEffect(() => {
    let on = true;
    setDiagError(null);
    ensureDiagnostics(id).catch((e) => { if (on) setDiagError((e && e.message) || 'No se ha podido analizar el histórico.'); });
    return () => { on = false; };
  }, [id, variable.seriesId]);

  if (!series) {
    return html`<${Notice} tone="critical">Falta el histórico de esta variable. Vuelve a cargarlo en la pantalla Datos.
      <${Button} id="modelo-ir-datos" small variant="ghost" icon="chevronRight" onClick=${() => navigate('datos')}>Ir a Datos<//><//>`;
  }

  const rec = rt.rec ? rt.rec.value : null;
  const diagnostics = rt.diag ? rt.diag.value : null;
  const model = variable.model && variable.model.family === 'dynamic' ? variable.model : null;
  const calibrated = !!model && isModelled(variable) && !!variable.fit;
  const fb = variable.advice && variable.advice.fallback ? variable.advice.fallback : null;
  const fallback = fb && model && specName(model) === fb.to ? fb : null;
  const busy = !!working || !!rt.busyFit;

  const adopt = async () => {
    setWorking('adopt');
    setFitError(null);
    // Si ya había una curva escrita para la senda central, sus puntos se conservan (inactivos)
    // para no tener que volver a teclearlos si después se quiere anclar a ella.
    const curve = model && model.drift && model.drift.curve && (model.drift.curve.points || []).length ? model.drift.curve : null;
    try {
      await applyRecommendation(id);
      if (curve) setDrift(id, { curve: { points: curve.points, interp: curve.interp } });
      // Si la propuesta no calibraba y el consejero adoptó otro modelo, las acciones ya lo han avisado.
      const now = variableById(id);
      const fellBack = !!(now && now.advice && now.advice.fallback && now.model && specName(now.model) === now.advice.fallback.to);
      if (!fellBack) toast('Propuesta adoptada y calibrada. Revisa las decisiones cuando quieras.');
    } catch (e) {
      setFitError((e && e.message) || 'No se ha podido calibrar la propuesta.');
      toast((e && e.message) || 'No se ha podido calibrar la propuesta.', 'critical');
    } finally {
      setWorking(null);
    }
  };
  const review = () => {
    if (!rec) return;
    setModelSpec(id, rec.primary.spec, { decision: {
      scope: `variable:${id}`, key: 'modelo', choice: rec.primary.presetId || 'custom', source: 'consejero',
      title: `«${variable.name}» · Se parte de la propuesta del consejero: ${rec.primary.name}`,
      detail: 'Punto de partida para revisar las decisiones una a una.',
    } });
  };
  const calibrate = async () => {
    setWorking('fit');
    setFitError(null);
    try {
      await fitVariable(id);
    } catch (e) {
      setFitError((e && e.message) || 'No se ha podido calibrar el modelo.');
      toast((e && e.message) || 'No se ha podido calibrar el modelo.', 'critical');
    } finally {
      setWorking(null);
    }
  };
  const validate = () => setUi({ variableTab: 'validacion' });
  const toCalibrate = () => {
    setTimeout(() => {
      const el = calibrarRef.current || document.getElementById('modelo-calibrar-card');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
  };

  return html`
    ${!rec && !diagError ? html`<${Card} sunken><${Spinner} label=${rt.busyDiag ? 'Analizando el histórico para proponerte un modelo…' : 'Preparando la propuesta…'} /><//>` : null}
    ${diagError ? html`<${Notice} tone="critical">No se ha podido analizar el histórico: ${diagError} Puedes decidir el modelo a mano aquí abajo o${' '}
      <${Button} id="modelo-reintentar" small variant="ghost" icon="refresh" onClick=${loadDiagnostics}>reintentar<//><//>` : null}

    ${rec && !model ? html`<${Propuesta} variable=${variable} rec=${rec} busy=${busy} onAdopt=${adopt} onReview=${review} />` : null}
    ${model ? html`<${Estado} variable=${variable} model=${model} rec=${rec} calibrated=${calibrated} fallback=${fallback} busy=${busy}
      onCalibrate=${calibrate} onValidate=${validate} onBack=${adopt} />` : null}
    ${model && fallback ? html`<${Notice} tone="info"><strong>Por qué no se quedó la propuesta inicial.</strong> ${fallback.reason}${' '}
      Las decisiones que cambian respecto a la propuesta aparecen marcadas como «ajuste del consejero».<//>` : null}
    ${model && rec && rec.warnings && rec.warnings.length ? html`<${Explain} plain title=${`Avisos del consejero sobre esta serie (${rec.warnings.length})`}>
      <${RichText} text=${rec.warnings.map((w) => `- ${w.text}`).join('\n')} />
    <//>` : null}

    ${rec || diagError ? html`<${Decisiones} variable=${variable} rec=${rec} diagnostics=${diagnostics} facts=${facts} freq=${freq}
      history=${history} horizonEnd=${horizonEnd} fallbackOn=${!!fallback} />` : null}

    ${model && !calibrated ? html`<div ref=${calibrarRef}><${Card} id="modelo-calibrar-card" kicker="Siguiente paso" title="Calibrar el modelo" sub=${specName(model)}>
      <${RichText} text="Calibrar es estimar, con tu histórico, los parámetros del modelo que has decidido. Se hace por [[maxima_verosimilitud|máxima verosimilitud]]: se buscan los valores con los que los datos que has cargado resultan más probables. Tarda unos segundos y hay que repetirlo cada vez que cambias una decisión (salvo la senda central)." />
      <div class="row">
        ${busy
          ? html`<${Spinner} label=${(rt.busyFit && rt.busyFit.label) || 'Calibrando el modelo…'} />`
          : html`<${Button} id="modelo-calibrar" variant="primary" icon="play" onClick=${calibrate}>Calibrar el modelo<//>`}
      </div>
      ${fitError ? html`<${Notice} tone="critical"><strong>No se ha podido calibrar.</strong> ${fitError}<//>` : null}
    <//></div>` : null}

    ${calibrated ? html`<${Calibrado} variable=${variable} freq=${freq} facts=${facts} busy=${busy} onValidate=${validate} onRefit=${calibrate} />` : null}

    <${Comparar} variable=${variable} candidates=${rt.cand ? rt.cand.value : null} busy=${rt.busyCand} />
    <${Clasicos} variable=${variable} rec=${rec} facts=${facts} onApplied=${toCalibrate} />
    <${AiBox} id="ia-modelo" title="Pregunta a Claude por este modelo"
      presets=${['¿Qué modelo elegirías para esta variable y por qué?', 'Explícame en llano los parámetros calibrados.', '¿Qué alternativa debería comparar?']} />
  `;
}

export default function Modelo({ variable }) {
  if (!variable) return null;
  if (variable.kind === 'historical') return html`<${Historico} variable=${variable} />`;
  if (variable.kind === 'deterministic') return html`<${Determinista} variable=${variable} />`;
  return html`<${Parametrica} variable=${variable} />`;
}
