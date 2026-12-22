// Pestaña Modelo · dos atajos sobre las decisiones: comparar el modelo con otros candidatos
// calibrados sobre el mismo histórico (AIC, BIC y salud de los residuos) y elegir de golpe
// uno de los modelos clásicos (que no son más que combinaciones de bloques).

import { html, useState } from '../../../../../vendor/htm-preact.js';
import { BLOCKS, PRESETS, TESTS } from '../../../../content/index.js';
import { baseSpec, presetOf, specName } from '../../../../engine/advisor.js';
import { variableById } from '../../../store.js';
import { chooseCandidate, fitCandidates, setModelSpec } from '../../../actions.js';
import { Button, Card, DataTable, Explain, Notice, Pill, Progress, RichText, Term, Tex, toast } from '../../../components.js';
import { int, num } from '../../../fmt.js';
import { BLOCK_ORDER, ProposalTag, choiceLabel, dynamicsKey, roundSig } from './shared.js';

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
      chooseCandidate(variable.id, c);
      toast(`Modelo cambiado a ${c.name}. Ya está calibrado: mira sus cifras arriba.`);
    } catch (e) {
      toast(e.message || 'No se ha podido elegir ese modelo.', 'critical');
    }
  };

  const working = running || !!busy;
  const columns = [
    { key: 'rank', label: '#', num: true, render: (r) => (r.rank ? int(r.rank) : '—') },
    { key: 'name', label: 'Modelo', render: (r) => html`<div class="mdl-cand">
        <div class="mdl-cand-name"><strong>${r.name}</strong>
          ${r.role === 'propuesta' ? html`<${ProposalTag} />` : null}
          ${dynamicsKey(r.spec) === currentKey ? html`<${Pill} tone="info" icon="check">el actual<//>` : null}</div>
        ${r.summary ? html`<${Health} row=${r} />` : null}
        <div class="small muted">${r.summary ? r.note : `No se ha podido calibrar: ${r.error || 'error desconocido'}`}</div>
      </div>` },
    { key: 'k', label: 'Parámetros', num: true, title: 'Número de parámetros estimados', render: (r) => (r.summary ? int(r.summary.nParams) : '—') },
    { key: 'll', label: 'Log-verosimilitud', num: true, render: (r) => (r.summary ? num(Number.isFinite(r.summary.logLikY) ? r.summary.logLikY : r.summary.logLik, 1) : '—') },
    { key: 'aic', label: 'AIC', num: true, render: (r) => (r.summary ? num(r.summary.aic, 1) : '—') },
    { key: 'bic', label: 'BIC', num: true, render: (r) => (r.summary ? num(r.summary.bic, 1) : '—') },
    { key: 'dbic', label: 'Distancia al mejor (BIC)', num: true, render: (r) => (r.summary && Number.isFinite(r.deltaBic) ? (r.deltaBic === 0 ? '0 · el mejor' : `+${num(r.deltaBic, 1)}`) : '—') },
    { key: 'pick', label: '', render: (r, i) => {
      if (!r.summary) return null;
      if (dynamicsKey(r.spec) === currentKey) return html`<${Pill} tone="good">en uso<//>`;
      return html`<${Button} id=${`elegir-${i}`} small onClick=${() => choose(r)}>Elegir<//>`;
    } },
  ];

  return html`<${Card} id="modelo-comparar" kicker="Segunda opinión" title="Comparar con otros modelos"
    sub="Se calibran sobre el mismo histórico la propuesta, sus alternativas y tu modelo, y se ordenan por BIC."
    actions=${html`<${Button} id="comparar-ejecutar" icon="chart" variant=${list ? 'default' : 'primary'} busy=${working} onClick=${run}>${list ? 'Volver a comparar' : 'Comparar con otros modelos'}<//>`}>
    ${busy ? html`<${Progress} value=${busy.progress} label=${busy.label || 'Calibrando los modelos candidatos…'} />` : null}
    ${error ? html`<${Notice} tone="critical">${error}<//>` : null}
    ${list && list.length ? html`<${DataTable} caption="Modelos candidatos ordenados por BIC" columns=${columns} rows=${list}
      selected=${(r) => dynamicsKey(r.spec) === currentKey} />` : null}
    ${list && !list.length ? html`<${Notice} tone="warn">No ha salido ningún candidato calibrable para esta serie.<//>` : null}
    ${!list && !working ? html`<p class="prose">Una decisión se defiende mejor cuando has visto las alternativas. Al pulsar el botón, cada candidato se calibra con tus datos (tarda unos segundos por modelo) y la tabla te dice cuál explica mejor el histórico con menos parámetros y cuál deja residuos limpios.</p>` : null}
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
      const fixed = Object.keys(p.spec).filter((k) => FIXED_LABELS[k]).map((k) => `${FIXED_LABELS[k]} = ${k === 'jumps' ? (p.spec.jumps ? 'con saltos' : 'sin saltos') : (BLOCKS[k].options[p.spec[k]]?.label || p.spec[k]).toLowerCase()}`);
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
