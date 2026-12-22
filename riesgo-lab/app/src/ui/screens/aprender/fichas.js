// Aprender · fichas: el cuerpo de cada tipo de contenido (término, decisión y sus opciones,
// modelo clásico, parámetro, contraste, mecanismo de dependencia, concepto, entregable…).
// Las mismas fichas se pintan en su sección y, abiertas en el sitio, en los resultados del
// buscador; por eso reciben el nivel de encabezado que les toca.
//
// Ninguna ficha reescribe los textos: los pinta con RichText. Si falta un campo, se omite.

import { html } from '../../../../vendor/htm-preact.js';
import {
  BLOCKS, DELIVERABLES, DEPENDENCE, FAQ, GLOSSARY, IID_DISTS, LIMITATIONS, PARAMS, PRESETS, PYTHON_GUIDE, TESTS, TOUR, TRAJ,
} from '../../../content/index.js';
import { AskClaude, RichText, Tex } from '../../components.js';
import { domId, Facet, Formula, H, SPEC_BLOCKS } from './partes.js';

/** Pregunta ya escrita para el asistente a partir del nombre de una ficha. */
function Ask({ about, question }) {
  return html`<div class="apr-foot"><${AskClaude} label="Preguntar a Claude sobre esto"
    question=${question || `Explícame «${about}» con un ejemplo de mercados de energía.`} /></div>`;
}

// ── Opciones (bloques del modelo, componentes estacionales, dependencia) ─────

const OPTION_SLOTS = ['formula', 'whatItIs', 'chooseWhen', 'avoidWhen', 'evidence'];

function optionPart(option, slot) {
  if (!option[slot]) return html`<div class="apr-void" aria-hidden="true" />`;
  switch (slot) {
    case 'formula': return html`<${Formula} tex=${option.formula} />`;
    case 'whatItIs': return html`<${Facet} label="Qué es" text=${option.whatItIs} />`;
    case 'chooseWhen': return html`<${Facet} label="Elígela cuando" tone="good" icon="check" text=${option.chooseWhen} />`;
    case 'avoidWhen': return html`<${Facet} label="Evítala cuando" tone="bad" icon="x" text=${option.avoidWhen} />`;
    case 'evidence': return html`<${Facet} label="La evidencia que apunta a ella" tone="evidence" icon="target" text=${option.evidence} />`;
    default: return null;
  }
}

/**
 * Una opción: nombre, frase, fórmula, qué es, cuándo sí, cuándo no y qué evidencia la apoya.
 * `slots` fija las facetas que se pintan (con hueco si falta alguna) para que las tarjetas
 * de una misma fila queden alineadas faceta a faceta.
 */
export function OptionCard({ id, option, level = 4, slots, flash, noTitle }) {
  if (!option) return null;
  const use = slots || OPTION_SLOTS.filter((s) => option[s]);
  const head = noTitle ? (option.oneLiner ? html`<p class="apr-oneliner">${option.oneLiner}</p>` : null) : html`<header class="apr-option-head">
    <${H} level=${level} class="apr-option-title">${option.label || option.name}<//>
    ${option.oneLiner ? html`<p class="apr-oneliner">${option.oneLiner}</p>` : null}
  </header>`;
  return html`<article class=${`apr-option${flash ? ' apr-flash' : ''}`} id=${id} style=${`--apr-rows:${use.length + (head ? 1 : 0)}`}>
    ${head}
    ${use.map((s) => optionPart(option, s))}
  </article>`;
}

/** Una opción suelta (resultados del buscador): el título ya lo pone el resultado. */
function LoneOption({ option, question }) {
  if (!option) return null;
  return html`<div class="apr-stack">
    ${question ? html`<p class="apr-q">${question}</p>` : null}
    <div class="apr-options single"><${OptionCard} option=${option} noTitle /></div>
  </div>`;
}

/** Opciones lado a lado. items: [{ key, option }]; `min`: ancho mínimo de columna en px. */
export function OptionGrid({ items, level = 4, min, flash }) {
  const slots = OPTION_SLOTS.filter((s) => items.some((it) => it.option && it.option[s]));
  return html`<div class="apr-options" style=${min ? `--apr-col:${min}px` : null}>
    ${items.map((it) => html`<${OptionCard} key=${it.key} id=${domId(it.key)} option=${it.option} level=${level} slots=${slots} flash=${flash === it.key} />`)}
  </div>`;
}

/** Las ramas de una decisión, en resumen: nombre y frase de cada opción. */
export function Fork({ options }) {
  return html`<ul class="apr-fork">
    ${Object.entries(options || {}).map(([id, o]) => html`<li key=${id}><strong>${o.label}</strong>${o.oneLiner ? html`<span>${o.oneLiner}</span>` : null}</li>`)}
  </ul>`;
}

/** Una decisión del modelo: la explicación y sus opciones (y, en la estacionalidad, sus componentes). */
export function BlockBody({ blockId, level = 4, flash, ask = true }) {
  const b = BLOCKS[blockId];
  if (!b) return null;
  const options = Object.entries(b.options || {}).map(([id, option]) => ({ key: `opt:${blockId}:${id}`, option }));
  const components = Object.entries(b.components || {}).map(([id, option]) => ({ key: `cmp:${id}`, option }));
  return html`<div class="apr-block">
    ${b.intro ? html`<${RichText} text=${b.intro} large />` : null}
    <${OptionGrid} items=${options} level=${level} flash=${flash} />
    ${components.length ? html`<div class="apr-components">
      <${H} level=${level} class="apr-components-title">Los componentes del patrón<//>
      <${OptionGrid} items=${components} level=${level + 1} min=${280} flash=${flash} />
    </div>` : null}
    ${ask ? html`<${Ask} question=${`Explícame la decisión «${b.title}» (${b.question}) y cómo elegir entre sus opciones, con un ejemplo de mercados de energía.`} />` : null}
  </div>`;
}

// ── Modelos clásicos ─────────────────────────────────────────────────────────

/** Valor de un bloque en la receta de un modelo clásico → id de la opción (o null si es libre). */
export function specOption(block, value) {
  if (value === undefined || value === null) return null;
  if (block === 'jumps') return value ? 'on' : 'off';
  return String(value);
}

/** Los bloques de los que está hecho un modelo clásico. Cada uno lleva a su decisión. */
export function Recipe({ id, spec, onBlock }) {
  return html`<ul class="apr-recipe" aria-label="Bloques de los que está hecho">
    ${SPEC_BLOCKS.filter((b) => BLOCKS[b]).map((b) => {
      const val = specOption(b, (spec || {})[b]);
      const opt = val !== null ? BLOCKS[b].options?.[val] : null;
      const key = opt ? `opt:${b}:${val}` : `blk:${b}`;
      return html`<li key=${b}><button type="button" class=${`apr-brick${opt ? '' : ' free'}`} id=${`${id}-${b}`}
        title=${opt ? `Ver esta opción en «${BLOCKS[b].title}»` : `Este modelo no fija «${BLOCKS[b].title}»: ver la decisión`}
        onClick=${(e) => { e.stopPropagation(); if (onBlock) onBlock(key); }}>
        <span class="apr-brick-k">${BLOCKS[b].title}</span><span class="apr-brick-v">${opt ? opt.label : 'a elegir'}</span>
      </button></li>`;
    })}
  </ul>`;
}

export function PresetBody({ id }) {
  const p = PRESETS[id];
  if (!p) return null;
  return html`<div class="apr-preset">
    <div class="apr-preset-main">
      <${Facet} label="Qué es" text=${p.whatItIs} large />
    </div>
    <div class="apr-preset-side">
      <${Formula} tex=${p.formula} />
      <${Facet} label="Un ejemplo en energía" tone="example" text=${p.energyExample} />
    </div>
    ${p.whenToUse || p.whenNot ? html`<div class="apr-pair">
      <${Facet} label="Cuándo usarlo" tone="good" icon="check" text=${p.whenToUse} />
      <${Facet} label="Cuándo no" tone="bad" icon="x" text=${p.whenNot} />
    </div>` : null}
    <${Ask} about=${p.name} />
  </div>`;
}

/** Fila de la referencia de parámetros: símbolo, nombre, qué es y cómo se lee. */
export function ParamRow({ id, level = 4, flash }) {
  const p = PARAMS[id];
  if (!p) return null;
  return html`<div class=${`apr-param${flash ? ' apr-flash' : ''}`} id=${domId(`par:${id}`)}>
    <div class="apr-param-sym" aria-hidden=${p.symbol ? null : 'true'}>${p.symbol ? html`<${Tex} tex=${p.symbol} />` : null}</div>
    <div class="apr-param-what">
      <${H} level=${level} class="apr-param-name">${p.name}<//>
      ${p.meaning ? html`<${RichText} text=${p.meaning} />` : null}
    </div>
    <div class="apr-param-read">
      <${Facet} label="Cómo leerlo" text=${p.howToRead} />
      <${Formula} tex=${p.formula} />
    </div>
  </div>`;
}

export function IidBody({ id }) {
  const d = IID_DISTS[id];
  if (!d) return null;
  const params = Object.entries(d.params || {});
  return html`<div class="apr-stack">
    <${Facet} label="Úsala cuando" tone="good" icon="check" text=${d.useWhen} />
    ${params.length ? html`<div class="apr-facet"><div class="apr-label"><span>Parámetros</span></div>
      <dl class="apr-kv">${params.map(([k, v]) => html`<dt><code>${k}</code></dt><dd>${v}</dd>`)}</dl></div>` : null}
    <${Facet} label="Cuidado" tone="warn" icon="warn" text=${d.caution} />
  </div>`;
}

// ── Diagnósticos y contrastes ────────────────────────────────────────────────

/** Algunas fichas no son contrastes formales: su «h0» empieza diciéndolo y da la referencia. */
export function isFormalTest(t) {
  return !/^No (es|son) (un )?contrastes?\b/i.test(String((t && t.h0) || '').trim());
}

/** La hipótesis nula (o la referencia), en la línea destacada. */
export function NullLine({ test }) {
  if (!test || !test.h0) return null;
  const formal = isFormalTest(test);
  return html`<div class="apr-h0">
    <span class="apr-h0-tag">${formal ? html`<abbr title="Hipótesis nula">H<sub>0</sub></abbr>` : 'Referencia'}</span>
    <${RichText} text=${test.h0} />
  </div>`;
}

export function TestBody({ id }) {
  const t = TESTS[id];
  if (!t) return null;
  const formal = isFormalTest(t);
  const read = t.read || {};
  return html`<div class="apr-test">
    ${t.statistic || t.formula ? html`<div class=${`apr-test-calc${t.formula ? '' : ' solo'}`}>
      <${Facet} label="Qué se calcula" text=${t.statistic} />
      <${Formula} tex=${t.formula} />
    </div>` : null}
    ${read.reject || read.keep ? html`<div class="apr-read" role="group" aria-label="Cómo leer el resultado">
      <${Facet} label=${formal ? html`Si se rechaza H<sub>0</sub>` : 'Si se aparta de la referencia'} tone="reject" text=${read.reject} />
      <${Facet} label=${formal ? html`Si no se rechaza` : 'Si coincide con la referencia'} tone="keep" text=${read.keep} />
    </div>` : null}
    <${Facet} label="Qué implica para el modelo" tone="evidence" icon="target" text=${t.implication} />
    <${Facet} label="Cuándo engaña" tone="warn" icon="warn" text=${t.caveat} />
    <${Ask} about=${t.name} question=${`Explícame «${t.name}»: qué pregunta responde, qué dice su hipótesis nula y cómo se lee, con un ejemplo de mercados de energía.`} />
  </div>`;
}

// ── Notas con título ─────────────────────────────────────────────────────────

/** Una entrada { title, text }, o un texto suelto al que se le pone el título dado. */
export function asNote(entry, title = '') {
  if (!entry) return null;
  if (typeof entry === 'string') return { title, text: entry };
  return { title: entry.title || title, text: entry.text || '' };
}

/** Un límite de la simulación como { title, text }. */
export const limitOf = (id) => asNote(LIMITATIONS[id], String(id).replace(/_/g, ' '));

// ── Dependencia: notas ───────────────────────────────────────────────────────

/**
 * Una nota de la dependencia como { title, text }. El contenido las guarda como texto en
 * `notes` y su título en `noteTitles`; se admite también la forma { title, text }.
 */
export function depNote(id) {
  return asNote(DEPENDENCE.notes ? DEPENDENCE.notes[id] : null, (DEPENDENCE.noteTitles && DEPENDENCE.noteTitles[id]) || '');
}

export const depNoteIds = () => Object.keys(DEPENDENCE.notes || {}).filter((id) => depNote(id));

// ── Trayectorias, entregables y límites ──────────────────────────────────────

export function TrajBody({ id }) {
  const t = TRAJ[id];
  if (!t) return null;
  return html`<div class="apr-stack">
    <${Facet} label="Cómo leerlo" text=${t.read} />
    <${Formula} tex=${t.formula} />
    <${Facet} label="Un ejemplo" tone="example" text=${t.example} />
    <${Facet} label="Cuidado" tone="warn" icon="warn" text=${t.caveat} />
  </div>`;
}

export function DeliverableBody({ id }) {
  const d = DELIVERABLES[id];
  if (!d) return null;
  return html`<div class="apr-stack">
    <${Facet} label="Para qué sirve" tone="good" icon="check" text=${d.useItFor} />
    <${Facet} label="Cómo se lee" text=${d.howToRead} />
    <${Facet} label="Cuidado" tone="warn" icon="warn" text=${d.caveat} />
  </div>`;
}

/** Las cuatro explicaciones generales del script (PYTHON_GUIDE sin sus secciones). */
export const PY_PARTS = [
  { id: 'requirements', title: 'Qué necesitas' },
  { id: 'howToRun', title: 'Cómo ejecutarlo' },
  { id: 'whatYouCanChange', title: 'Qué puedes cambiar' },
  { id: 'exactness', title: 'Qué significa que «reproduce exactamente»' },
];

// ── Glosario ─────────────────────────────────────────────────────────────────

/** Otros nombres de un término, como texto. */
export function akaText(entry) {
  const aka = Array.isArray(entry.aka) ? entry.aka : entry.aka ? [entry.aka] : [];
  return aka.join(' · ');
}

/**
 * Cuerpo de un término: frase corta (si la cabecera no la enseña ya), fórmula, explicación
 * y términos relacionados. Los relacionados se abren dentro del glosario (ctx.openTerm).
 */
export function GlossaryBody({ id, ctx, withShort }) {
  const g = GLOSSARY[id];
  if (!g) return null;
  const related = (g.seeAlso || []).filter((s) => GLOSSARY[s] && s !== id);
  return html`<div class="apr-term">
    ${withShort && g.short ? html`<p class="apr-term-short">${g.short}</p>` : null}
    <${Formula} tex=${g.formula} />
    ${g.body ? html`<${RichText} text=${g.body} large />` : null}
    ${related.length ? html`<div class="apr-related">
      <span class="apr-label"><span>Relacionado</span></span>
      <div class="apr-related-list">${related.map((s) => html`<button type="button" class="chip" key=${s} id=${`${domId(`glo:${id}`)}-rel-${s}`}
        title=${GLOSSARY[s].short} onClick=${(e) => { e.stopPropagation(); ctx.openTerm(s); }}>${GLOSSARY[s].term}</button>`)}</div>
    </div>` : null}
    <${Ask} about=${g.term} />
  </div>`;
}

// ── Ficha genérica por clave (resultados del buscador) ───────────────────────

/** Nombre visible de un elemento a partir de su clave (para dar contexto al asistente). */
export function titleOfKey(k) {
  const [prefix, a, b] = String(k).split(':');
  switch (prefix) {
    case 'glo': return GLOSSARY[a]?.term;
    case 'blk': return BLOCKS[a]?.title;
    case 'opt': return BLOCKS[a]?.options?.[b]?.label;
    case 'cmp': return BLOCKS.seasonality?.components?.[a]?.label;
    case 'pre': return PRESETS[a]?.name;
    case 'par': return PARAMS[a]?.name;
    case 'iid': return IID_DISTS[a]?.name;
    case 'tst': return TESTS[a]?.name;
    case 'dep': return a === 'nota' ? depNote(b)?.title : (a === 'modo' ? DEPENDENCE.modes?.[b]?.label : DEPENDENCE.methods?.[b]?.label);
    case 'trj': return TRAJ[a]?.name;
    case 'ent': return DELIVERABLES[a]?.name;
    case 'py': return PY_PARTS.find((p) => p.id === a)?.title;
    case 'pys': return PYTHON_GUIDE.sections?.[a]?.title;
    case 'lim': return limitOf(a)?.title;
    case 'faq': return FAQ[Number(a)]?.q;
    case 'tour': return TOUR[Number(a)]?.title;
    default: return null;
  }
}

/** Pinta la ficha completa de cualquier elemento de la biblioteca a partir de su clave. */
export function Ficha({ k, ctx, level = 5 }) {
  const [prefix, a, b] = String(k).split(':');
  switch (prefix) {
    case 'glo': return html`<${GlossaryBody} id=${a} ctx=${ctx} withShort />`;
    case 'blk': return BLOCKS[a] ? html`<${BlockBody} blockId=${a} level=${level} ask=${false} />` : null;
    case 'opt': return BLOCKS[a] ? html`<${LoneOption} option=${BLOCKS[a].options?.[b]} question=${BLOCKS[a].question} />` : null;
    case 'cmp': return html`<${LoneOption} option=${BLOCKS.seasonality?.components?.[a]} question=${BLOCKS.seasonality?.question} />`;
    case 'pre': {
      const p = PRESETS[a];
      if (!p) return null;
      return html`<div class="apr-stack">
        ${p.oneLiner ? html`<p class="apr-oneliner">${p.oneLiner}</p>` : null}
        <${Recipe} id=${`apr-res-receta-${a}`} spec=${p.spec} onBlock=${ctx.goTo} />
        <${PresetBody} id=${a} />
      </div>`;
    }
    case 'par': return html`<div class="apr-params single"><${ParamRow} id=${a} level=${level} /></div>`;
    case 'iid': {
      const d = IID_DISTS[a];
      if (!d) return null;
      return html`<div class="apr-stack">${d.oneLiner ? html`<p class="apr-oneliner">${d.oneLiner}</p>` : null}<${IidBody} id=${a} /></div>`;
    }
    case 'tst': return TESTS[a] ? html`<div class="apr-stack">
      ${TESTS[a].question ? html`<p class="apr-q">${TESTS[a].question}</p>` : null}
      <${NullLine} test=${TESTS[a]} /><${TestBody} id=${a} /></div>` : null;
    case 'dep': {
      if (a === 'nota') return depNote(b) ? html`<${RichText} text=${depNote(b).text} large />` : null;
      return html`<${LoneOption} option=${a === 'modo' ? DEPENDENCE.modes?.[b] : DEPENDENCE.methods?.[b]} />`;
    }
    case 'trj': return TRAJ[a] ? html`<div class="apr-stack"><${RichText} text=${TRAJ[a].definition} large /><${TrajBody} id=${a} /></div>` : null;
    case 'ent': return DELIVERABLES[a] ? html`<div class="apr-stack"><${RichText} text=${DELIVERABLES[a].whatItIs} large /><${DeliverableBody} id=${a} /></div>` : null;
    case 'py': return PYTHON_GUIDE[a] ? html`<${RichText} text=${PYTHON_GUIDE[a]} large />` : null;
    case 'pys': return PYTHON_GUIDE.sections?.[a] ? html`<${RichText} text=${PYTHON_GUIDE.sections[a].explain} large />` : null;
    case 'lim': return limitOf(a) ? html`<${RichText} text=${limitOf(a).text} large />` : null;
    case 'faq': return FAQ[Number(a)] ? html`<${RichText} text=${FAQ[Number(a)].a} large />` : null;
    case 'tour': return TOUR[Number(a)] ? html`<${RichText} text=${TOUR[Number(a)].text} large />` : null;
    default: return null;
  }
}
