// Pestaña Modelo · las siete decisiones del modelo dinámico. Cada una es una tarjeta
// plegable: la pregunta y lo elegido cuando está cerrada; al abrirla, el razonamiento del
// consejero con su evidencia, las opciones, los ajustes automáticos que provoca el cambio,
// la explicación de cada opción y la justificación del usuario para el informe.

import { html, useState } from '../../../../../vendor/htm-preact.js';
import { BLOCKS } from '../../../../content/index.js';
import { FREQS, seasonalComponentsFor } from '../../../../engine/core/time.js';
import { variableById } from '../../../store.js';
import { defaultDynamicSpec, setBlockNote, setDrift, setModelBlock, setModelSpec } from '../../../actions.js';
import { Button, Evidence, Explain, Icon, Notice, RichText, TextArea, Tex, Toggle, toast } from '../../../components.js';
import { auto, int, pct, pval } from '../../../fmt.js';
import {
  BLOCK_ORDER, COMPONENTS, Choices, ProposalTag, advisorChoice, choiceLabel, choiceOf, dynamicsKey, joinEs, roundSig, sameAsAdvisor, seasonParts, stepOf, useDebounced,
} from './shared.js';
import { Senda } from './senda.js';

const OPTIONS = {
  transform: ['none', 'log'],
  mean: ['rw', 'ar1'],
  seasonality: ['off', 'on'],
  vol: ['const', 'ewma', 'garch', 'gjr', 'egarch'],
  dist: ['normal', 't', 'empirical'],
  jumps: ['off', 'on'],
  drift: ['hist', 'zero', 'manual', 'curve'],
};

const seasonKey = (s) => JSON.stringify([[...((s && s.components) || [])].sort(), !!(s && s.trend), !!(s && s.interactHodDow)]);

// ── Piezas de la tarjeta ─────────────────────────────────────────────────────

function Reasoning({ rec, block, shown }) {
  const step = stepOf(rec, block);
  if (!step) return null;
  const recMean = rec.primary?.spec?.mean;
  const moved = block === 'drift' && shown && recMean && shown.mean !== recMean;
  return html`<div class="mdl-advisor">
    <div class="mdl-advisor-head"><${ProposalTag}>El consejero propone<//><strong>${step.label}</strong></div>
    <p class="mdl-p">${step.why}</p>
    <${Evidence} items=${step.evidence} />
    ${moved ? html`<p class="small muted">El consejero razonó esta decisión para ${recMean === 'ar1' ? 'reversión a la media' : 'paseo aleatorio'}. Con ${shown.mean === 'ar1' ? 'reversión a la media' : 'paseo aleatorio'}, la opción equivalente es la que aparece marcada como propuesta.</p>` : null}
  </div>`;
}

function OptionDocs({ block, values, extra }) {
  const opts = BLOCKS[block].options;
  return html`<${Explain} title="Qué es cada opción y cuándo elegirla">
    ${values.map((v) => html`<div class="mdl-opt-doc" key=${v}>
      <h4>${opts[v].label}</h4>
      <${RichText} text=${opts[v].whatItIs} />
      <${RichText} text=${`**Elígela cuando…** ${opts[v].chooseWhen}`} />
      <${RichText} text=${`**Evítala cuando…** ${opts[v].avoidWhen}`} />
      ${opts[v].formula ? html`<${Tex} tex=${opts[v].formula} block />` : null}
    </div>`)}
    ${extra || null}
  <//>`;
}

function NoteField({ variable, block, needed }) {
  const [text, setText] = useState((variable.notes && variable.notes[block]) || '');
  const save = useDebounced((value) => setBlockNote(variable.id, block, value), 500);
  return html`<div class=${`mdl-note${needed ? ' is-needed' : ''}`}>
    <${TextArea} id=${`nota-${block}`} label="Tu justificación (irá al informe)" rows=${2} value=${text}
      placeholder=${needed ? 'Qué sabes del mercado que los datos no dicen…' : 'Opcional: por qué te parece bien esta decisión.'}
      hint=${needed ? 'Te has apartado de la propuesta del consejero. El informe citará lo que escribas aquí; si lo dejas vacío, dirá que no hay justificación registrada.' : 'Se guarda sola. El informe la cita tal cual junto a esta decisión.'}
      onInput=${(v) => { setText(v); save(v); }} />
  </div>`;
}

function DecisionCard({ n, block, shown, status, forced, unit, open, onToggle, noteMissing, children }) {
  const info = BLOCKS[block];
  return html`<section class="decision mdl-decision" data-open=${String(open)} data-block=${block} data-status=${status || 'none'}>
    <button type="button" class="decision-head" id=${`decision-${block}`} aria-expanded=${String(open)}
      aria-controls=${`decision-${block}-body`} onClick=${onToggle}>
      <span class="decision-num">${n}</span>
      <span class="mdl-decision-titles">
        <span class="decision-q">${info.question}</span>
        <span class="mdl-decision-meta">
          <span class="decision-choice">${info.title} · <strong>${choiceLabel(shown, block, unit)}</strong></span>
          ${status === 'advisor' ? html`<${ProposalTag}>propuesta del consejero<//>` : null}
          ${status === 'preview' ? html`<${ProposalTag}>propuesta<//>` : null}
          ${status === 'fallback' ? html`<${ProposalTag}>ajuste del consejero<//>` : null}
          ${status === 'own' ? html`<span class="mdl-own-tag"><${Icon} name="edit" size=${11} />decisión tuya</span>` : null}
          ${status === 'forced' ? html`<span class="mdl-own-tag"><${Icon} name="link" size=${11} />${forced}</span>` : null}
          ${noteMissing ? html`<span class="tiny faint">sin justificar</span>` : null}
        </span>
      </span>
      <span class="mdl-chev"><${Icon} name=${open ? 'chevronDown' : 'chevronRight'} /></span>
    </button>
    ${open ? html`<div class="decision-body" id=${`decision-${block}-body`}>${children}</div>` : null}
  </section>`;
}

// ── Estacionalidad: componentes ──────────────────────────────────────────────

function componentInfo(freq, facts, diagnostics) {
  const valid = seasonalComponentsFor(freq);
  const label = FREQS[freq]?.label?.toLowerCase() || 'desconocida';
  const out = {};
  for (const k of COMPONENTS) {
    const d = diagnostics?.seasonality?.[k] || null;
    let reason = null;
    if (!valid.includes(k)) reason = `No existe con frecuencia ${label}.`;
    else if (k === 'moy' && facts.months < 12) reason = `El histórico solo cubre ${facts.months} de los 12 meses: no se puede estimar.`;
    else if (k === 'hod' && facts.slotsNeeded && facts.slots < facts.slotsNeeded) reason = `El histórico no tiene datos de todas las franjas del día (${facts.slots} de ${facts.slotsNeeded}).`;
    out[k] = { ok: !reason, reason, strength: d ? d.strength : null, pValue: d ? d.pValue : null, significant: d ? !!d.significant : false };
  }
  return out;
}

function SeasonControls({ season, info, onChange }) {
  const C = BLOCKS.seasonality.components;
  const comps = season.components || [];
  const toggle = (k, on) => {
    const next = COMPONENTS.filter((c) => (c === k ? on : comps.includes(c)));
    const both = next.includes('hod') && next.includes('dow');
    onChange({ components: next, trend: !!season.trend, interactHodDow: both ? (comps.includes('hod') && comps.includes('dow') ? !!season.interactHodDow : true) : false });
  };
  return html`<div class="mdl-sub">
    <h4>Qué perfiles forman el patrón</h4>
    <div class="mdl-season">
      ${COMPONENTS.map((k) => {
        const i = info[k];
        const measured = Number.isFinite(i.strength)
          ? `explica el ${pct(i.strength, 1)} de la variabilidad${Number.isFinite(i.pValue) ? ` (p ${pval(i.pValue)})` : ''}`
          : null;
        return html`<div class="mdl-season-row" key=${k} data-off=${String(!i.ok)}>
          <${Toggle} id=${`seas-${k}`} checked=${comps.includes(k)} disabled=${!i.ok && !comps.includes(k)} label=${C[k].label}
            onChange=${(on) => toggle(k, on)} />
          <span class="small muted">${i.ok ? (measured ? html`El diagnóstico midió que ${measured}${i.significant ? html` <strong>· relevante</strong>` : ' · poco relevante'}` : C[k].oneLiner) : i.reason}</span>
        </div>`;
      })}
      ${comps.includes('hod') && comps.includes('dow') ? html`<div class="mdl-season-row">
        <${Toggle} id="seas-interact" checked=${!!season.interactHodDow} label="Perfil horario distinto en laborables y fines de semana"
          onChange=${(on) => onChange({ components: comps, trend: !!season.trend, interactHodDow: on })} />
        <span class="small muted">Dos perfiles de horas en lugar de uno: el del lunes a viernes y el del sábado y domingo.</span>
      </div>` : null}
      <div class="mdl-season-row">
        <${Toggle} id="seas-trend" checked=${!!season.trend} label=${C.trend.label}
          onChange=${(on) => onChange({ components: comps, trend: on, interactHodDow: !!season.interactHodDow })} />
        <span class="small muted">${C.trend.oneLiner}</span>
      </div>
    </div>
    ${season.trend ? html`<${Notice} tone="warn">La tendencia lineal se extrapola: la recta estimada se prolonga durante toda la simulación. En precios, prolongar la tendencia de los últimos años es la forma más habitual de equivocarse; para dar dirección al centro es mejor anclar la senda central a una curva (decisión 7).<//>` : null}
  </div>`;
}

function SeasonDocs({ info }) {
  const C = BLOCKS.seasonality.components;
  const keys = [...COMPONENTS.filter((k) => info[k].ok), 'trend'];
  return keys.map((k) => html`<div class="mdl-opt-doc" key=${k}>
    <h4>${C[k].label}</h4>
    <${RichText} text=${C[k].whatItIs} />
    <${RichText} text=${`**Actívalo cuando…** ${C[k].chooseWhen}`} />
    <${RichText} text=${`**Evítalo cuando…** ${C[k].avoidWhen}`} />
  </div>`);
}

// ── Las siete decisiones ─────────────────────────────────────────────────────

/**
 * @param variable     la variable (con histórico)
 * @param rec          Recommendation del consejero (puede faltar si el diagnóstico falló)
 * @param diagnostics  Diagnostics (para la fuerza de cada perfil estacional)
 * @param facts        datos básicos del histórico (seriesFacts de modelo.js)
 * @param fallbackOn   true si el modelo actual es el que adoptó el consejero como red de seguridad
 */
export function Decisiones({ variable, rec, diagnostics, facts, freq, history, horizonEnd, fallbackOn }) {
  const [open, setOpen] = useState({});
  const [adjust, setAdjust] = useState({});
  const model = variable.model && variable.model.family === 'dynamic' ? variable.model : null;
  const shown = model || rec?.primary?.spec || defaultDynamicSpec(facts.nonPositive > 0 ? { transform: 'none' } : {});
  const unit = variable.unit || '';
  const allOpen = BLOCK_ORDER.every((b) => open[b]);
  const info = componentInfo(freq, facts, diagnostics);
  const usable = COMPONENTS.filter((k) => info[k].ok);

  const ensureModel = () => {
    const cur = variableById(variable.id);
    if (cur && cur.model && cur.model.family === 'dynamic') return;
    const scope = `variable:${variable.id}`;
    if (rec) {
      setModelSpec(variable.id, rec.primary.spec, { decision: {
        scope, key: 'modelo', choice: rec.primary.presetId || 'custom', source: 'consejero',
        title: `«${variable.name}» · Se parte de la propuesta del consejero: ${rec.primary.name}`,
        detail: 'Punto de partida para revisar las decisiones una a una.',
      } });
    } else {
      const spec = defaultDynamicSpec(facts.nonPositive > 0 ? { transform: 'none' } : {});
      setModelSpec(variable.id, spec, { decision: {
        scope, key: 'modelo', choice: 'custom', source: 'usuario',
        title: `«${variable.name}» · Se parte del modelo más sencillo`, detail: 'No había propuesta del consejero disponible.',
      } });
    }
  };

  // Tras cambiar un bloque: anota si la senda central se ha movido y completa lo que le falte.
  const settle = (before, out) => {
    const after = variableById(variable.id).model;
    if (before.drift.mode !== after.drift.mode) out.push(`La senda central pasa a «${choiceLabel(after, 'drift', unit)}».`);
    if (after.drift.mode === 'manual' && before.mean !== after.mean) {
      if (after.mean === 'ar1' && !Number.isFinite(after.drift.level)) {
        setDrift(variable.id, { level: roundSig(facts.lastY, 4) });
        out.push('La senda central manual pide ahora un nivel de largo plazo: se ha puesto el último dato. Cámbialo en la decisión 7.');
      } else if (after.mean === 'rw') {
        if (!Number.isFinite(after.drift.annual)) setDrift(variable.id, { annual: 0 });
        out.push('La senda central manual pasa a ser una deriva por año: revísala en la decisión 7.');
      }
    }
    return out;
  };

  // Los avisos de ajuste valen mientras el modelo siga como quedó tras ese cambio.
  const remember = (block, notes) => {
    const m = variableById(variable.id).model;
    setAdjust((a) => ({ ...a, [block]: { key: `${dynamicsKey(m)}|${m.drift.mode}`, notes } }));
  };

  const reasonFor = (block, same, before) => {
    const step = stepOf(rec, block);
    if (!step) return '';
    if (same) return 'Coincide con la propuesta del consejero.';
    const adv = advisorChoice(rec, block, before);
    const label = block === 'seasonality' && adv === 'on' ? step.label : (BLOCKS[block].options[adv]?.label || step.label);
    return `El consejero proponía «${label}».`;
  };

  const pick = (block, value) => {
    try {
      ensureModel();
      const before = variableById(variable.id).model;
      if (choiceOf(before, block) === value) return;
      const label = BLOCKS[block].options[value].label;
      const same = value === advisorChoice(rec, block, before);
      const notes = setModelBlock(variable.id, block, block === 'jumps' ? value === 'on' : value, { reason: reasonFor(block, same, before), label });
      remember(block, settle(before, [...notes]));
    } catch (e) {
      toast(e.message || 'No se ha podido aplicar el cambio.', 'critical');
    }
  };

  const setSeason = (next) => {
    try {
      ensureModel();
      const before = variableById(variable.id).model;
      if (!next && !before.seasonality) return;
      const out = [];
      let value = next;
      if (value && !(value.components || []).length && !value.trend) {
        value = null;
        out.push('Sin perfiles ni tendencia no queda nada que estimar: la estacionalidad se desactiva.');
      }
      const recSeason = rec?.primary?.spec?.seasonality || null;
      const same = value ? (!!recSeason && seasonKey(value) === seasonKey(recSeason)) : advisorChoice(rec, 'seasonality', before) === 'off';
      const label = value ? `con ${joinEs(seasonParts(value))}` : 'sin estacionalidad';
      out.push(...setModelBlock(variable.id, 'seasonality', value, { reason: reasonFor('seasonality', same, before), label }));
      remember('seasonality', settle(before, out));
    } catch (e) {
      toast(e.message || 'No se ha podido cambiar la estacionalidad.', 'critical');
    }
  };

  const pickSeason = (value) => {
    if (value === 'off') { setSeason(null); return; }
    if (model && model.seasonality) return;
    if (!model && shown.seasonality) { try { ensureModel(); } catch (e) { toast(e.message, 'critical'); } return; }
    // Al activarla: los perfiles que propone el consejero; si no propone, los relevantes; si no hay, el más fuerte.
    let comps = (rec?.primary?.spec?.seasonality?.components || []).filter((k) => usable.includes(k));
    if (!comps.length) comps = usable.filter((k) => info[k].significant);
    if (!comps.length && usable.length) comps = [[...usable].sort((a, b) => (info[b].strength || 0) - (info[a].strength || 0))[0]];
    setSeason({ components: comps, trend: false, interactHodDow: comps.includes('hod') && comps.includes('dow') });
  };

  const optionsFor = (block) => {
    const opts = BLOCKS[block].options;
    const adv = advisorChoice(rec, block, shown);
    return OPTIONS[block].map((v) => {
      let why = null;
      if (block === 'transform' && v === 'log' && facts.nonPositive > 0) {
        why = `No disponible: el histórico tiene ${int(facts.nonPositive)} ${facts.nonPositive === 1 ? 'valor cero o negativo' : 'valores cero o negativos'} (mínimo ${auto(facts.min)}) y el logaritmo no existe para ellos.`;
      }
      if (block === 'seasonality' && v === 'on' && !usable.length) {
        why = `No disponible: con frecuencia ${FREQS[freq]?.label?.toLowerCase() || 'desconocida'} y este histórico no hay ningún perfil de calendario que se pueda estimar.`;
      }
      return { value: v, title: opts[v].label, text: opts[v].oneLiner, badge: adv === v ? html`<${ProposalTag} />` : null, disabled: !!why, why };
    });
  };

  // Un bloque que se aparta de la propuesta solo porque otra decisión lo exige no es una
  // decisión aparte: se etiqueta como consecuencia y no pide justificación propia.
  const forcedBy = (block) => {
    if ((block === 'vol' || block === 'dist') && model.jumps && sameAsAdvisor(model, rec, 'jumps') === false) return 'lo exigen los saltos';
    if (block === 'mean' && model.seasonality && sameAsAdvisor(model, rec, 'seasonality') === false) return 'lo exige la estacionalidad';
    if (block === 'seasonality' && !model.seasonality && model.mean === 'rw' && sameAsAdvisor(model, rec, 'mean') === false) return 'lo exige el paseo aleatorio';
    return null;
  };
  const statusOf = (block) => {
    if (!rec) return 'none';
    if (!model) return 'preview';
    const same = sameAsAdvisor(model, rec, block);
    if (same === null) return 'none';
    if (same) return 'advisor';
    if (fallbackOn) return 'fallback';
    return forcedBy(block) ? 'forced' : 'own';
  };
  const stateKey = model ? `${dynamicsKey(model)}|${model.drift.mode}` : '';

  return html`<section class="mdl-section" aria-labelledby="mdl-decisiones-titulo">
    <header class="mdl-section-head">
      <h2 id="mdl-decisiones-titulo">Las decisiones</h2>
      <${Button} id="decisiones-abrir" small variant="ghost" icon=${allOpen ? 'minus' : 'plus'}
        onClick=${() => setOpen(allOpen ? {} : Object.fromEntries(BLOCK_ORDER.map((b) => [b, true])))}>${allOpen ? 'Cerrar todas' : 'Abrir todas'}<//>
      <p class="muted small">Siete preguntas, en orden. Cada una lleva la propuesta del consejero, su evidencia, las alternativas y tu elección.</p>
    </header>
    <div class="mdl-decisions">
      ${BLOCK_ORDER.map((block, i) => {
        const status = statusOf(block);
        const isOpen = !!open[block];
        const noteMissing = status === 'own' && !String(variable.notes?.[block] || '').trim();
        const notes = adjust[block] && adjust[block].key === stateKey ? adjust[block].notes : [];
        return html`<${DecisionCard} key=${block} n=${i + 1} block=${block} shown=${shown} status=${status} forced=${status === 'forced' ? forcedBy(block) : null} unit=${unit} open=${isOpen}
          noteMissing=${noteMissing} onToggle=${() => setOpen((o) => ({ ...o, [block]: !o[block] }))}>
          ${isOpen ? html`
            <${RichText} text=${BLOCKS[block].intro} />
            <${Reasoning} rec=${rec} block=${block} shown=${shown} />
            ${block === 'drift'
              ? html`<${Senda} variable=${variable} shown=${shown} hasModel=${!!model} rec=${rec} facts=${facts} freq=${freq} history=${history}
                  horizonEnd=${horizonEnd} ensureModel=${ensureModel} onAdjust=${(out) => remember('drift', out)} />`
              : html`<${Choices} id=${`opt-${block}`} ariaLabel=${BLOCKS[block].question} value=${choiceOf(shown, block)}
                  onChange=${(v) => (block === 'seasonality' ? pickSeason(v) : pick(block, v))} options=${optionsFor(block)} />`}
            ${block === 'seasonality' && shown.seasonality ? html`<${SeasonControls} season=${shown.seasonality} info=${info} onChange=${setSeason} />` : null}
            ${notes.length ? html`<div class="mdl-adjust" id=${`ajustes-${block}`}><${Notice} tone="info"><strong>Ajuste automático.</strong> ${notes.join(' ')}<//></div>` : null}
            <${OptionDocs} block=${block} values=${OPTIONS[block]} extra=${block === 'seasonality' ? html`<${SeasonDocs} info=${info} />` : null} />
            <${NoteField} variable=${variable} block=${block} needed=${status === 'own'} />
          ` : null}
        <//>`;
      })}
    </div>
  </section>`;
}
