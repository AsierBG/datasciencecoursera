// Aprender · piezas comunes: el mapa de secciones y claves, y los componentes pequeños que
// comparten las secciones, las fichas y el buscador.
//
// Cada elemento de la biblioteca tiene una clave estable («glo:garch», «tst:adf»,
// «opt:mean:ar1»…). De la clave salen su id en el DOM, la sección donde vive y la ficha
// plegable que hay que abrir para verlo.

import { h, html } from '../../../../vendor/htm-preact.js';
import { Icon, RichText, Tex } from '../../components.js';

// ── Secciones ────────────────────────────────────────────────────────────────

export const SECTIONS = [
  { id: 'empezar', label: 'Por dónde empezar', title: 'Por dónde empezar' },
  { id: 'decisiones', label: 'Decisiones', title: 'Las decisiones del modelo' },
  { id: 'clasicos', label: 'Modelos clásicos', title: 'Modelos clásicos' },
  { id: 'contrastes', label: 'Contrastes', title: 'Diagnósticos y contrastes' },
  { id: 'dependencia', label: 'Dependencia', title: 'Dependencia' },
  { id: 'trayectorias', label: 'Trayectorias y entregables', title: 'Trayectorias y entregables' },
  { id: 'glosario', label: 'Glosario', title: 'Glosario' },
];

/** Orden en el que se toman las decisiones (no es el orden de las claves de BLOCKS). */
export const BLOCK_ORDER = ['transform', 'mean', 'seasonality', 'vol', 'dist', 'jumps', 'drift', 'anchor'];

/** Bloques que definen un modelo clásico (las claves de PRESETS[id].spec). */
export const SPEC_BLOCKS = ['transform', 'mean', 'vol', 'dist', 'jumps'];

const TAB_OF_PREFIX = {
  tour: 'empezar', faq: 'empezar',
  blk: 'decisiones', opt: 'decisiones', cmp: 'decisiones',
  pre: 'clasicos', par: 'clasicos', iid: 'clasicos',
  tst: 'contrastes',
  dep: 'dependencia',
  trj: 'trayectorias', ent: 'trayectorias', py: 'trayectorias', pys: 'trayectorias', lim: 'trayectorias',
  glo: 'glosario',
};

/** Sección en la que vive un elemento. */
export function tabOfKey(key) {
  return TAB_OF_PREFIX[String(key).split(':')[0]] || 'empezar';
}

/** Ficha plegable que hay que abrir para ver un elemento (una opción vive dentro de su decisión). */
export function foldKeyOf(key) {
  const [prefix, a] = String(key).split(':');
  if (prefix === 'opt') return `blk:${a}`;
  if (prefix === 'cmp') return 'blk:seasonality';
  return key;
}

/** id del elemento en el DOM: «glo:garch» → «apr-glo-garch». */
export function domId(key) {
  return `apr-${String(key).replace(/[^A-Za-z0-9_]+/g, '-')}`;
}

/** Lleva un elemento a la vista dentro de la zona de trabajo y, si se pide, le da el foco. */
export function scrollToId(id, { focus = false } = {}) {
  if (typeof document === 'undefined') return false;
  const el = document.getElementById(id);
  if (!el) return false;
  // Los saltos cortos se deslizan (la zona de trabajo tiene scroll suave); los largos van
  // de golpe: recorrer media biblioteca a la vista marea y tarda.
  const main = el.closest('.main');
  const far = main ? Math.abs(el.getBoundingClientRect().top - main.getBoundingClientRect().top) > main.clientHeight * 1.5 : false;
  const calm = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView(far || calm ? { block: 'start', behavior: 'instant' } : { block: 'start' });
  if (focus) {
    // Una ficha plegable recibe el foco en su título; cualquier otro elemento, en sí mismo.
    const btn = el.querySelector(':scope > .apr-fold-head .apr-fold-btn');
    if (btn) btn.focus({ preventScroll: true });
    else {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
  }
  return true;
}

// ── Piezas ───────────────────────────────────────────────────────────────────

/** Encabezado de nivel variable: las mismas fichas se pintan en las secciones y en el buscador. */
export function H({ level = 3, children, ...rest }) {
  return h(`h${Math.max(2, Math.min(6, level))}`, rest, children);
}

/** Lupa (components.js no tiene este icono); mismo trazo que el resto. */
export function SearchIcon({ size = 16 }) {
  return html`<svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none"><path d="M7 11.5a4.5 4.5 0 100-9 4.5 4.5 0 000 9zM10.4 10.4l3.1 3.1" /></svg>`;
}

/** Fórmula destacada en su propia caja: si no cabe, se desplaza dentro de ella. */
export function Formula({ tex, label = 'Fórmula' }) {
  if (!tex) return null;
  return html`<div class="apr-formula" role="group" aria-label=${label}><${Tex} tex=${tex} block /></div>`;
}

/** Faceta de una ficha: etiqueta corta + texto enriquecido. Sin texto no pinta nada. */
export function Facet({ label, text, tone, icon, large, children }) {
  if (!text && !children) return null;
  return html`<div class=${`apr-facet${tone ? ` ${tone}` : ''}`}>
    <div class="apr-label">${icon ? html`<${Icon} name=${icon} size=${13} />` : null}<span>${label}</span></div>
    ${text ? html`<${RichText} text=${text} large=${large} />` : children}
  </div>`;
}

/**
 * Ficha plegable. La cabecera siempre se ve (antetítulo, título y un resumen); el cuerpo
 * solo se monta al abrir, así que las fórmulas de lo plegado no se calculan.
 * El título es un botón dentro de su encabezado; pulsar en cualquier punto de la cabecera
 * también pliega y despliega.
 */
export function Fold({ id, level = 3, open, onToggle, kicker, title, sub, summary, children, flash, variant, titleClass }) {
  const onHead = (e) => {
    const inTitle = e.target.closest && e.target.closest('.apr-fold-btn');
    // Los enlaces del resumen (términos del glosario, bloques) hacen lo suyo.
    if (!inTitle && e.target.closest && e.target.closest('button, a')) return;
    // Si el usuario estaba seleccionando texto, no se pliega.
    const sel = typeof window !== 'undefined' && window.getSelection ? String(window.getSelection()) : '';
    if (!inTitle && sel) return;
    onToggle();
  };
  const cls = ['apr-fold', variant && `apr-fold-${variant}`, flash && 'apr-flash'].filter(Boolean).join(' ');
  return html`<article class=${cls} id=${id} data-open=${String(!!open)}>
    <div class="apr-fold-head" onClick=${onHead}>
      <div class="apr-fold-titles">
        ${kicker ? html`<div class="apr-kicker">${kicker}</div>` : null}
        <${H} level=${level} class=${`apr-fold-title${titleClass ? ` ${titleClass}` : ''}`}>
          <button type="button" class="apr-fold-btn" id=${`${id}-btn`} aria-expanded=${String(!!open)}
            aria-controls=${open ? `${id}-body` : null}><span class="apr-fold-label">${title}</span></button>
        <//>
        ${sub ? html`<div class="apr-fold-sub">${sub}</div>` : null}
      </div>
      ${summary ? html`<div class="apr-fold-summary">${summary}</div>` : null}
    </div>
    ${open ? html`<div class="apr-fold-body" id=${`${id}-body`}>${children}</div>` : null}
  </article>`;
}

/** Cabecera de una sección: título, entradilla y acciones. */
export function SectionHead({ id, title, lead, children }) {
  return html`<header class="apr-section-head">
    <div class="apr-section-titles">
      <h2 id=${id} tabindex="-1">${title}</h2>
      ${lead ? html`<p class="apr-lead">${lead}</p>` : null}
    </div>
    ${children ? html`<div class="apr-section-actions">${children}</div>` : null}
  </header>`;
}

/** Subapartado dentro de una sección. */
export function SubHead({ id, title, note, children }) {
  return html`<div class="apr-subhead" id=${id}>
    <div class="apr-subhead-titles"><h3>${title}</h3>${note ? html`<p class="apr-note">${note}</p>` : null}</div>
    ${children ? html`<div class="apr-section-actions">${children}</div>` : null}
  </div>`;
}

/** Índice de saltos dentro de una sección larga. items: [{ id, label, count? }] */
export function Jumps({ label, items, idPrefix }) {
  return html`<nav class="apr-jumps" aria-label=${label}>
    ${items.map((it) => html`<button type="button" class="chip" id=${`${idPrefix}-${it.id}`}
      onClick=${() => scrollToId(it.target || it.id)}>${it.label}${it.count != null ? html` <span class="apr-count">${it.count}</span>` : null}</button>`)}
  </nav>`;
}

/** Botones «Desplegar todo / Plegar todo» de una lista de fichas. */
export function FoldAll({ keys, ctx, idPrefix, what = 'todo' }) {
  const nOpen = keys.reduce((n, k) => n + (ctx.open.has(k) ? 1 : 0), 0);
  return html`<div class="row tight">
    <button type="button" class="btn small ghost" id=${`${idPrefix}-desplegar`} disabled=${nOpen === keys.length}
      onClick=${() => ctx.setOpen(keys, true)}><${Icon} name="plus" size=${13} />Desplegar ${what}</button>
    <button type="button" class="btn small ghost" id=${`${idPrefix}-plegar`} disabled=${nOpen === 0}
      onClick=${() => ctx.setOpen(keys, false)}><${Icon} name="minus" size=${13} />Plegar ${what}</button>
  </div>`;
}
