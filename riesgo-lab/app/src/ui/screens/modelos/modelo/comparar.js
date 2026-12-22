// Pestaña Modelo · dos atajos sobre las decisiones: comparar el modelo con otros candidatos
// calibrados sobre el mismo histórico (AIC, BIC y salud de los residuos) y elegir de golpe
// uno de los modelos clásicos (que no son más que combinaciones de bloques).

import { html, useState } from '../../../../../vendor/htm-preact.js';
import { BLOCKS, PRESETS, TESTS } from '../../../../content/index.js';
import { baseSpec, presetOf, specName } from '../../../../engine/advisor.js';
import { variableById } from '../../../store.js';
import { chooseCandidate, fitCandidates, setDrift, setModelSpec } from '../../../actions.js';
import { Button, Card, Explain, Notice, Pill, Progress, RichText, Term, Tex, toast } from '../../../components.js';
import { int, num } from '../../../fmt.js';
import { BLOCK_ORDER, ProposalTag, choiceLabel, driftMode, dynamicsKey, roundSig } from './shared.js';

// ── Comparar con otros modelos ───────────────────────────────────────────────

function Health({ row }) {
  const ok = row.residualsOk || {};
  const s = row.summary || {};
  return html`<span class="mdl-health">
    ${s.converged === false ? html`<${Pill} tone="warn">no ha convergido<//>` : null}
    ${ok.autocorrelation === true ? html`<${Pill} tone="good">sin autocorrelación<//>` : null}
    ${ok.autocorrelation === false ? html`<${Pill} tone="warn">queda autocorrelación<//>` : null}
    ${ok.archEffects === true ? html`<${Pill} tone="good">sin efectos ARCH<//>` : null}
    ${ok.archEffects === false ? html`<${Pill} tone="warn">quedan efectos ARCH<//>` : null}
  </span>`;
}

export function Comparar({ variable, candidates, busy }) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);
  const model = variable.model && variable.model.family === 'dynamic' ? variable.model : null;
  const currentKey = model ? dynamicsKey(model) : null;
  const list = Array.isArray(candidates) ? candidates : null;
  const T = TESTS.aic_bic;

  const run = async () => {
    setError(null);
    setRunning(true);
    try {
      await fitCandidates(variable.id);
    } catch (e) {
      if (!e || !e.cancelled) setError((e && e.message) || 'No se han podido calibrar los candidatos.');
    } finally {
      setRunning(false);
    }
  };
  const choose = (c) => {
    try {
      // La senda central es una decisión aparte: si ya la habías cambiado y el candidato
      // tiene la misma media, se conserva (chooseCandidate solo conserva las curvas).
      const prev = model ? model.drift : null;
      chooseCandidate(variable.id, c);
      const now = variableById(variable.id).model;
      const keep = prev && prev.mode !== 'curve' && model.mean === now.mean && driftMode(model) !== driftMode(now);
      if (keep) setDrift(variable.id, { mode: prev.mode, annual: prev.annual, level: prev.level }, { reason: 'Se conserva la senda central que ya habías elegido antes de cambiar de modelo.' });
      toast(`Modelo cambiado a ${c.name}. Ya está calibrado: mira sus cifras arriba.${keep ? ' Tu senda central se conserva.' : ''}`);
    } catch (e) {
      toast(e.message || 'No se ha podido elegir ese modelo.', 'critical');
    }
  };

  const working = running || !!busy;
  const metric = (label, value, title) => html`<div class="mdl-metric" title=${title}><dt>${label}</dt><dd>${value}</dd></div>`;
  const row = (r, i) => {
    const isCurrent = dynamicsKey(r.spec) === currentKey;
    const s = r.summary;
    return html`<li class="mdl-cand" key=${`${i}-${r.name}`} data-current=${String(isCurrent)} data-rank=${r.rank || ''}>
      <span class="mdl-cand-rank" aria-label=${r.rank ? `Puesto ${r.rank}` : 'Sin puesto'}>${r.rank ? int(r.rank) : '—'}</span>
      <div class="mdl-cand-main">
        <div class="mdl-cand-name"><strong>${r.name}</strong>
          ${r.role === 'propuesta' ? html`<${ProposalTag} />` : null}</div>
        ${s ? html`<${Health} row=${r} />` : null}
        <div class="small muted">${s ? r.note : `No se ha podido calibrar: ${r.error || 'error desconocido'}`}</div>
        ${s ? html`<dl class="mdl-metrics">
          ${metric('Parámetros', int(s.nParams), 'Número de parámetros estimados')}
          ${metric('Log-verosimilitud', num(Number.isFinite(s.logLikY) ? s.logLikY : s.logLik, 1))}
          ${metric('AIC', num(s.aic, 1))}
          ${metric('BIC', num(s.bic, 1))}
          ${metric('Distancia al mejor', Number.isFinite(r.deltaBic) ? (r.deltaBic === 0 ? '0 · el mejor' : r.deltaBic < 0 ? num(r.deltaBic, 1) : `+${num(r.deltaBic, 1)}`) : '—', 'Diferencia de BIC con el mejor modelo de la lista')}
        </dl>` : null}
      </div>
      <div class="mdl-cand-act">
        ${!s ? null : isCurrent ? html`<${Pill} tone="good">tu modelo actual<//>` : html`<${Button} id=${`elegir-${i}`} small onClick=${() => choose(r)}>Elegir<//>`}
      </div>
    </li>`;
  };

  return html`<${Card} id="modelo-comparar" kicker="Segunda opinión" title="Comparar con otros modelos"
    sub="Se calibran sobre el mismo histórico la propuesta, sus alternativas y tu modelo, y se ordenan por BIC."
    actions=${html`<${Button} id="comparar-ejecutar" icon="chart" busy=${working} onClick=${run}>${list ? 'Volver a comparar' : 'Comparar con otros modelos'}<//>`}>
    ${busy ? html`<${Progress} value=${busy.progress} label=${busy.label || 'Calibrando los modelos candidatos…'} />` : null}
    ${error ? html`<${Notice} tone="critical">${error}<//>` : null}
    ${list && list.length ? html`<ol class="mdl-cands" id="candidatos" aria-label="Modelos candidatos, del mejor al peor BIC">${list.map(row)}</ol>` : null}
    ${list && !list.length ? html`<${Notice} tone="warn">No ha salido ningún candidato calibrable para esta serie.<//>` : null}
    ${!list && !working ? html`<p class="mdl-p">Una decisión se defiende mejor cuando has visto las alternativas. Al pulsar el botón, cada candidato se calibra con tus datos (tarda unos segundos por modelo) y la lista te dice cuál explica mejor el histórico con menos parámetros y cuál deja residuos limpios.</p>` : null}
    <${Explain} title="Cómo leer AIC y BIC">
      <${RichText} text=${[T.h0, T.statistic].join('\n\n')} />
      <${Tex} tex=${T.formula} block />
      <${RichText} text=${[
        `- **Menos es mejor.** ${T.read.reject}`,
        `- **Menos de 2 puntos es un empate.** ${T.read.keep}`,
        '- **A igualdad, el más simple.** Cada parámetro de más es una cifra de más que estimar con los mismos datos, y un modelo sencillo aguanta mejor cuando lleguen datos nuevos.',
        '- **Un mejor ajuste no es lo mismo que mejores trayectorias.** AIC y BIC miden cómo explica el modelo el pasado, no cómo simula el futuro: confírmalo en la pestaña Validación.',
      ].join('\n')} />
      <${RichText} text=${T.caveat} />
      <p class="small muted">Aquí la log-verosimilitud, el AIC y el BIC se miden en las unidades de la variable y todos los candidatos comparten la transformación de la propuesta: por eso se pueden comparar entre sí. Las píldoras resumen dos contrastes sobre los residuos: <${Term} id="ljung_box">Ljung-Box<//> sobre los residuos (autocorrelación) y sobre sus cuadrados (efectos ARCH).</p>
    <//>
  <//>`;
}

// ── Modelos clásicos ─────────────────────────────────────────────────────────

const PRESET_ORDER = ['gbm', 'abm', 'schwartz1', 'ou', 'garch', 'gjr', 'egarch', 'ewma', 'merton', 'mrjd', 'hs', 'fhs'].filter((id) => PRESETS[id]);
const FIXED_LABELS = { transform: 'transformación', mean: 'media', vol: 'volatilidad', dist: 'innovaciones', jumps: 'saltos' };

/** La especificación completa que resulta de aplicar un modelo clásico sobre el modelo actual. */
export function presetSpec(presetId, current, { canLog, fallbackTransform, lastY }) {
  const p = PRESETS[presetId].spec;
  const cur = current && current.family === 'dynamic' ? current : null;
  let transform = p.transform || (cur ? cur.transform : fallbackTransform) || 'log';
  if (transform === 'log' && !canLog) transform = 'none';
  const dist = p.dist || (cur && cur.dist !== 'empirical' ? cur.dist : 'normal');
  const seasonality = p.mean === 'ar1' && cur && cur.seasonality ? structuredClone(cur.seasonality) : null;
  const drift = structuredClone(cur ? cur.drift : baseSpec().drift);
  if (p.mean === 'rw' && drift.mode === 'hist' && (!cur || cur.mean === 'ar1')) drift.mode = 'zero';
  if (p.mean === 'ar1' && drift.mode === 'zero') drift.mode = 'hist';
  if (drift.mode === 'manual') {
    if (p.mean === 'ar1' && !Number.isFinite(drift.level)) drift.level = roundSig(lastY, 4);
    if (p.mean === 'rw' && !Number.isFinite(drift.annual)) drift.annual = 0;
  }
  return baseSpec({ ...p, transform, dist, jumps: !!p.jumps, seasonality, drift });
}

function PresetDocs() {
  return html`<${Explain} title="Qué es cada modelo clásico y cuándo usarlo">
    <p>Los modelos con nombre propio son combinaciones de los bloques de arriba. Elegir uno fija esos bloques de una vez; los que el modelo no determina (por ejemplo, la transformación en un GARCH) se quedan como los tengas.</p>
    ${PRESET_ORDER.map((id) => {
      const p = PRESETS[id];
      const fixed = Object.keys(p.spec).filter((k) => FIXED_LABELS[k]).map((k) => `${FIXED_LABELS[k]}: ${k === 'jumps' ? BLOCKS.jumps.options[p.spec.jumps ? 'on' : 'off'].label : (BLOCKS[k].options[p.spec[k]]?.label || p.spec[k])}`);
      return html`<details class="mdl-preset-doc" key=${id}>
        <summary>${p.name}</summary>
        <div class="prose">
          ${p.aka ? html`<p class="small muted">También: ${p.aka}.</p>` : null}
          <${RichText} text=${p.whatItIs} />
          <${Tex} tex=${p.formula} block />
          <${RichText} text=${`**Úsalo cuando…** ${p.whenToUse}`} />
          <${RichText} text=${`**No lo uses cuando…** ${p.whenNot}`} />
          <${RichText} text=${`**En energía.** ${p.energyExample}`} />
          <p class="small muted">Fija: ${fixed.join(' · ')}.</p>
        </div>
      </details>`;
    })}
  <//>`;
}

/**
 * Selector compacto de modelos clásicos.
 * @param onApplied  se llama tras cambiar el modelo (para llevar la vista al botón de calibrar)
 */
export function Clasicos({ variable, rec, facts, onApplied }) {
  const model = variable.model && variable.model.family === 'dynamic' ? variable.model : null;
  const current = model ? presetOf(model) : null;
  const canLog = !(facts.nonPositive > 0);
  const unit = variable.unit || '';

  const apply = (id) => {
    try {
      const cur = variableById(variable.id);
      const curModel = cur && cur.model && cur.model.family === 'dynamic' ? cur.model : null;
      const spec = presetSpec(id, curModel, { canLog, fallbackTransform: rec?.primary?.spec?.transform, lastY: facts.lastY });
      if (curModel && dynamicsKey(curModel) === dynamicsKey(spec)) { toast('Ese ya es tu modelo actual.'); return; }
      setModelSpec(variable.id, spec, { decision: {
        scope: `variable:${variable.id}`, key: 'modelo', choice: id, source: 'usuario',
        title: `«${variable.name}» · Se elige el modelo clásico ${PRESETS[id].name}`,
        detail: `Elegido en el selector de modelos clásicos. ${BLOCK_ORDER.map((b) => `${BLOCKS[b].title}: ${choiceLabel(spec, b, unit)}.`).join(' ')}`,
      } });
      toast(`Modelo cambiado a ${specName(spec)}. Falta calibrarlo.`);
      if (onApplied) onApplied();
    } catch (e) {
      toast(e.message || 'No se ha podido aplicar ese modelo.', 'critical');
    }
  };

  return html`<${Card} id="modelo-clasicos" kicker="Atajo" title="Modelos clásicos"
    sub="Si ya sabes qué modelo quieres, elígelo por su nombre: fija varias decisiones de una vez.">
    <div class="mdl-presets" role="group" aria-label="Modelos clásicos">
      ${PRESET_ORDER.map((id) => {
        const p = PRESETS[id];
        const blocked = p.spec.transform === 'log' && !canLog;
        return html`<button type="button" class="mdl-preset" id=${`preset-${id}`} key=${id} aria-pressed=${String(current === id)}
          disabled=${blocked} onClick=${() => apply(id)}>
          <span class="mdl-preset-name">${p.name}${current === id ? html`<${Pill} tone="info" icon="check">el actual<//>` : null}</span>
          <span class="mdl-preset-text">${p.oneLiner}</span>
          ${blocked ? html`<span class="mdl-choice-why">No disponible: trabaja en logaritmos y el histórico tiene valores cero o negativos.</span>` : null}
        </button>`;
      })}
    </div>
    <${PresetDocs} />
  <//>`;
}
