// Pestaña Validación de una variable: «¿funciona el modelo?».
//
//   Prueba 1 · dentro de la muestra: lo que el modelo deja sin explicar. Sus residuos
//     estandarizados deberían ser ruido sin memoria, sin rachas de volatilidad y con la
//     distribución supuesta (validacion/residuos.js).
//   Prueba 2 · fuera de la muestra: backtesting con origen móvil (validacion/backtest.js).
//
// La lectura de los números (niveles, frases y qué probar) está en validacion/lectura.js.
// Recibe { variable } del marco de la pantalla Modelos (screens/modelos.js).

import { html, useEffect, useMemo, useState } from '../../../../vendor/htm-preact.js';
import { getSeries, isModelled, setUi, useStore, variableKey } from '../../store.js';
import { ensureFitView } from '../../actions.js';
import { AiBox } from '../../assistant.js';
import { Button, Empty, Pill } from '../../components.js';
import Residuos from './validacion/residuos.js';
import Backtest from './validacion/backtest.js';
import { assumedDist, deriveResiduals, readResiduals, validationContext } from './validacion/lectura.js';

const BT_TONE = { good: 'good', warn: 'warn', bad: 'critical' };
const BT_PILL = { good: 'supera la prueba', warn: 'con reservas', bad: 'no la supera' };

function scrollTo(id) {
  const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
  if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** Las dos pruebas de un vistazo; cada casilla lleva a su sección. */
function Scoreboard({ reading, loading, bt, btFresh, busy }) {
  const one = reading
    ? { tone: reading.overall.tone, pill: reading.overall.pill }
    : { tone: 'neutral', pill: loading ? 'calculando…' : 'sin calcular' };
  let two = { tone: 'neutral', pill: 'sin lanzar', icon: 'minus' };
  if (busy) two = { tone: 'info', pill: 'validando…' };
  else if (bt && !btFresh) two = { tone: 'warn', pill: 'es del modelo anterior' };
  else if (bt && bt.verdict) two = { tone: BT_TONE[bt.verdict.level] || 'warn', pill: BT_PILL[bt.verdict.level] || 'con reservas' };
  const item = (target, step, question, st) => html`<button type="button" class="val-score-item" data-tone=${st.tone} onClick=${() => scrollTo(target)}>
    <span class="val-score-step">${step}</span>
    <span class="val-score-q">${question}</span>
    <${Pill} tone=${st.tone} icon=${st.icon}>${st.pill}<//>
  </button>`;
  return html`<nav class="val-score" aria-label="Las dos pruebas de la validación">
    ${item('val-residuos', 'Prueba 1 · dentro de la muestra', '¿Qué deja el modelo sin explicar?', one)}
    ${item('val-backtest', 'Prueba 2 · fuera de la muestra', '¿Habría funcionado en el pasado?', two)}
  </nav>`;
}

export default function Validacion({ variable }) {
  const id = variable.id;
  const dynamic = variable.kind === 'historical' && !!variable.model && variable.model.family === 'dynamic';
  const modelled = dynamic && isModelled(variable);
  const key = variableKey(variable);
  const fitEntry = useStore((s) => s.runtime.fits[id] || null);
  const btEntry = useStore((s) => s.runtime.backtests[id] || null);
  const busy = useStore((s) => s.runtime.busy[`bt:${id}`] || null);
  const { nSteps, projectFreq } = useStore((s) => ({
    nSteps: s.project ? s.project.settings.nSteps : null, projectFreq: s.project ? s.project.settings.freq : null,
  }));
  const [loading, setLoading] = useState(false);
  const [viewError, setViewError] = useState(null);

  // Los residuos se reconstruyen al entrar y cada vez que cambia el modelo calibrado.
  useEffect(() => {
    if (!modelled) return undefined;
    let on = true;
    setViewError(null);
    setLoading(true);
    ensureFitView(id)
      .then((v) => { if (on && !(v && v.view)) setViewError('el motor no ha devuelto los residuos'); })
      .catch((e) => { if (on) setViewError((e && e.message) || 'error del motor'); })
      .finally(() => { if (on) setLoading(false); });
    return () => { on = false; };
  }, [id, key, modelled]);

  const fresh = !!fitEntry && fitEntry.key === key && !!fitEntry.value;
  const view = fresh && fitEntry.value.view && fitEntry.value.view.z ? fitEntry.value.view : null;
  const summary = (fresh && fitEntry.value.summary) || variable.fit || null;
  const freq = variable.freq || (summary && summary.freq) || projectFreq || 'D';
  const innovDist = summary && summary.innov ? summary.innov.dist : null;
  const innovNu = summary && summary.innov ? summary.innov.nu : null;
  const assumed = useMemo(() => assumedDist(summary), [innovDist, innovNu, summary && summary.spec && summary.spec.jumps]);
  const derived = useMemo(() => (view ? deriveResiduals(view, assumed, freq) : null), [view, assumed, freq]);
  const reading = useMemo(() => (modelled && summary ? readResiduals({ summary, derived, freq }) : null), [modelled, summary, derived, freq]);

  if (!modelled) {
    const why = !dynamic
      ? 'La validación compara un modelo dinámico con su histórico. Esta variable no tiene ninguno de los dos, así que no hay nada que contrastar.'
      : `La validación necesita un modelo calibrado: mira lo que el modelo deja sin explicar del histórico y lo pone a prueba con el pasado. Elige y calibra primero el modelo de **${variable.name}**.`;
    return html`<div id="val-vacio"><${Empty} title="Todavía no hay modelo que validar" text=${why}>
      <${Button} id="val-ir-modelo" variant="primary" icon="chevronRight" onClick=${() => setUi({ variableTab: 'modelo' })}>Ir a la pestaña Modelo<//>
    <//></div>`;
  }

  const series = getSeries(variable.seriesId);
  const bt = btEntry ? btEntry.value : null;
  const btFresh = !!btEntry && typeof btEntry.key === 'string' && btEntry.key.startsWith(`${key}|`);

  return html`<div class="val">
    <${Scoreboard} reading=${reading} loading=${loading} bt=${bt} btFresh=${btFresh} busy=${busy} />
    <${Residuos} variable=${variable} summary=${summary} view=${view} derived=${derived} reading=${reading} freq=${freq} series=${series}
      loading=${loading} error=${viewError} />
    <${Backtest} variable=${variable} series=${series} freq=${freq} nSteps=${nSteps} entry=${btEntry} fresh=${btFresh} busy=${busy} />
    <${AiBox} id="ia-validacion" title="Pregunta a Claude por la validación"
      hint="Claude ve los contrastes y el resultado del backtest de esta variable."
      extra=${() => validationContext({ variable, summary, reading, derived, bt, btFresh, nSteps })}
      presets=${['¿Están bien los residuos de este modelo?', '¿Qué me dice el backtest y qué cambiarías?', '¿Me puedo fiar de este modelo para simular mi horizonte?']} />
  </div>`;
}
