// Pestaña Modelo · utilidades compartidas por sus piezas: lectura de la especificación
// (qué se ha elegido en cada bloque y si coincide con el consejero), formato de cifras en
// la escala del modelo y dos controles con el mismo aspecto que los de components.js pero
// con un id estable en cada opción (Choices y Seg).

import { html, useEffect, useRef } from '../../../../../vendor/htm-preact.js';
import { BLOCKS } from '../../../../content/index.js';
import { FREQS, periodsPerYear } from '../../../../engine/core/time.js';
import { num, pct, withUnit } from '../../../fmt.js';

/** Las siete decisiones, en el orden en que se presentan. */
export const BLOCK_ORDER = ['transform', 'mean', 'seasonality', 'vol', 'dist', 'jumps', 'drift'];
export const COMPONENTS = ['hod', 'dow', 'moy'];

export const isLog = (model) => !!model && model.transform === 'log';

/** "a, b y c" */
export function joinEs(list) {
  const xs = list.filter(Boolean);
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;
}

/** Redondea a `sig` cifras significativas (para proponer valores de partida legibles). */
export function roundSig(x, sig = 4) {
  return Number.isFinite(x) && x !== 0 ? Number(x.toPrecision(sig)) : x;
}

/** Un tamaño en la escala del modelo: porcentaje si trabaja en logaritmos; si no, unidades de la variable. */
export function size(x, model, unit, digits = 1) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return isLog(model) ? pct(x, digits) : withUnit(x, unit);
}

/** "13,5 sesiones", "1 hora", "486 pasos". */
export function stepsText(n, freq) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const f = FREQS[freq];
  const one = Math.abs(n - 1) < 0.05;
  return `${num(n, n >= 100 ? 0 : 1)} ${f ? (one ? f.unit : f.units) : (one ? 'paso' : 'pasos')}`;
}

/** Tiempo de calendario aproximado de `n` pasos: "19 días naturales", "2,3 meses"… */
export function calendarText(n, freq) {
  if (n === null || n === undefined || !Number.isFinite(n) || !FREQS[freq]) return '';
  const days = (n * 365.25) / periodsPerYear(freq);
  if (days < 1 / 12) return `${num(days * 1440, 0)} minutos`;
  if (days < 2) return `${num(days * 24, 1)} horas`;
  if (days < 60) return `${num(days, days < 10 ? 1 : 0)} días naturales`;
  if (days < 730) return `${num(days / 30.4375, 1)} meses`;
  return `${num(days / 365.25, 1)} años`;
}

/** Nombre de un paso de la frecuencia ("sesión", "hora"…). */
export function stepUnit(freq) {
  return FREQS[freq]?.unit || 'paso';
}

// ── Lectura de la especificación ─────────────────────────────────────────────

/** Modo efectivo de la senda central: con reversión, «sin tendencia» e «histórica» son la misma senda. */
export function driftMode(model) {
  const m = model?.drift?.mode || 'hist';
  return model?.mean === 'ar1' && m === 'zero' ? 'hist' : m;
}

/** Opción elegida en un bloque ('on'/'off' para estacionalidad y saltos). */
export function choiceOf(model, block) {
  if (!model) return null;
  switch (block) {
    case 'seasonality': return model.seasonality ? 'on' : 'off';
    case 'jumps': return model.jumps ? 'on' : 'off';
    case 'drift': return driftMode(model);
    default: return model[block];
  }
}

/** El paso de la recomendación que corresponde a un bloque. */
export function stepOf(rec, block) {
  return rec && Array.isArray(rec.steps) ? rec.steps.find((s) => s.decision === block) || null : null;
}

/**
 * Lo que propone el consejero en un bloque. En la senda central, su propuesta se razonó
 * para la media que él eligió: si la media actual es otra, se traduce a su equivalente
 * (con reversión no hay «sin tendencia»; con paseo aleatorio el punto de partida neutral
 * es «sin tendencia»).
 */
export function advisorChoice(rec, block, model) {
  const step = stepOf(rec, block);
  if (!step) return null;
  if (block !== 'drift' || !model) return step.choice;
  if (model.mean === 'ar1') return step.choice === 'zero' ? 'hist' : step.choice;
  if (rec.primary?.spec?.mean === 'ar1' && step.choice === 'hist') return 'zero';
  return step.choice;
}

const seasonKey = (s) => JSON.stringify([[...((s && s.components) || [])].sort(), !!(s && s.trend), !!(s && s.interactHodDow)]);

/** true si el bloque coincide con la propuesta, false si se aparta, null si no hay propuesta. */
export function sameAsAdvisor(model, rec, block) {
  if (!model || !rec) return null;
  const adv = advisorChoice(rec, block, model);
  if (adv === null) return null;
  if (choiceOf(model, block) !== adv) return false;
  if (block === 'seasonality' && adv === 'on') return seasonKey(model.seasonality) === seasonKey(rec.primary?.spec?.seasonality);
  return true;
}

/** Texto corto de los componentes estacionales elegidos. */
export function seasonParts(seasonality) {
  if (!seasonality) return [];
  const parts = COMPONENTS.filter((k) => (seasonality.components || []).includes(k))
    .map((k) => BLOCKS.seasonality.components[k].label.toLowerCase());
  if (seasonality.trend) parts.push('tendencia lineal');
  return parts;
}

/** Etiqueta legible de lo elegido en un bloque. */
export function choiceLabel(model, block, unit) {
  const c = choiceOf(model, block);
  if (c === null) return '—';
  if (block === 'seasonality' && c === 'on') {
    const parts = seasonParts(model.seasonality);
    return `Con estacionalidad${parts.length ? `: ${joinEs(parts)}` : ''}`;
  }
  if (block === 'drift') {
    const d = model.drift || {};
    if (c === 'hist') return model.mean === 'ar1' ? 'Nivel de largo plazo histórico' : 'Deriva histórica';
    if (c === 'manual') {
      return model.mean === 'ar1'
        ? `Manual: nivel de ${Number.isFinite(d.level) ? withUnit(d.level, unit) : '—'}`
        : `Manual: ${Number.isFinite(d.annual) ? size(d.annual, model, unit) : '—'} al año`;
    }
    if (c === 'curve') {
      const n = d.curve?.points?.length || 0;
      return `Anclada a una curva (${n} ${n === 1 ? 'punto' : 'puntos'})`;
    }
  }
  return BLOCKS[block].options[c]?.label || String(c);
}

/** Bloques en los que el modelo se aparta de la propuesta del consejero. */
export function differingBlocks(model, rec) {
  return BLOCK_ORDER.filter((b) => sameAsAdvisor(model, rec, b) === false);
}

/** Clave de los bloques que definen la dinámica (para saber si dos especificaciones son el mismo modelo). */
export function dynamicsKey(spec) {
  if (!spec) return '';
  const s = spec.seasonality ? [[...(spec.seasonality.components || [])].sort(), !!spec.seasonality.trend, !!spec.seasonality.interactHodDow] : null;
  return JSON.stringify([spec.transform, s, spec.mean, spec.vol, spec.dist, !!spec.jumps]);
}

// ── Escritura diferida ───────────────────────────────────────────────────────

/**
 * Devuelve una función que llama a `fn` cuando dejan de llegar llamadas durante `ms`.
 * Si el componente se desmonta con una llamada pendiente, se ejecuta en ese momento
 * (para no perder lo último que se ha tecleado).
 */
export function useDebounced(fn, ms = 450) {
  const ref = useRef({ fn, timer: null, args: null });
  ref.current.fn = fn;
  const call = useRef(null);
  if (!call.current) {
    call.current = (...args) => {
      const r = ref.current;
      r.args = args;
      clearTimeout(r.timer);
      r.timer = setTimeout(() => { r.timer = null; r.fn(...r.args); }, ms);
    };
  }
  useEffect(() => () => {
    const r = ref.current;
    if (r.timer) { clearTimeout(r.timer); r.timer = null; r.fn(...r.args); }
  }, []);
  return call.current;
}

// ── Controles con id por opción ──────────────────────────────────────────────

/**
 * Lista de opciones con explicación (mismas clases que ChoiceList).
 * options: [{ value, title, text?, badge?, disabled?, why? }] · `why`: motivo por el que no está disponible.
 * Cada opción lleva el id `${id}-${value}`.
 */
export function Choices({ id, value, onChange, options, ariaLabel }) {
  return html`<div class="choice-list mdl-choices" role="radiogroup" aria-label=${ariaLabel} id=${id}>
    ${options.map((o) => html`<button type="button" class="choice" role="radio" id=${`${id}-${o.value}`} key=${o.value}
      aria-checked=${String(o.value === value)} disabled=${o.disabled} onClick=${() => onChange && onChange(o.value)}>
      <span class="choice-dot" />
      <span class="mdl-choice-main">
        <span class="choice-title">${o.title}${o.badge || null}</span>
        ${o.text ? html`<span class="choice-text mdl-choice-line">${o.text}</span>` : null}
        ${o.why ? html`<span class="mdl-choice-why">${o.why}</span>` : null}
      </span>
    </button>`)}
  </div>`;
}

/** Selector en línea (mismas clases que Segmented). Cada botón lleva el id `${id}-${value}`. */
export function Seg({ id, value, onChange, options, label, hint }) {
  const group = html`<div class="segmented" role="group" aria-label=${label} id=${id}>
    ${options.map((o) => html`<button type="button" id=${`${id}-${o.value}`} key=${o.value} aria-pressed=${String(o.value === value)}
      title=${o.title} disabled=${o.disabled} onClick=${() => onChange && onChange(o.value)}>${o.label}</button>`)}
  </div>`;
  if (!label && !hint) return group;
  return html`<div class="field">
    ${label ? html`<span class="field-label">${label}</span>` : null}
    <div>${group}</div>
    ${hint ? html`<div class="field-hint">${hint}</div>` : null}
  </div>`;
}

/** Etiqueta del subrayador ("propuesta"). */
export function ProposalTag({ children = 'propuesta' }) {
  return html`<span class="recommend-tag">${children}</span>`;
}
