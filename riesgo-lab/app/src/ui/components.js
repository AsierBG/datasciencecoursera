// Componentes compartidos de la interfaz. Las pantallas se construyen con estas piezas
// y con las clases de css/app.css; así toda la aplicación habla con la misma voz.
//
// Exporta: Icon, Button, Field, TextInput, TextArea, NumberInput, Select, Segmented,
// ChoiceList, Toggle, Tabs, Card, Explain, Recommend, Evidence, Stat, Stats, Pill,
// DataTable, Verdict, Notice, Empty, Spinner, Progress, Modal, ConfirmButton, KV,
// RichText, Tex, Term, Screen, Notebook, toast, Toasts, GlossaryPopover, AskClaude.

import { html, useState, useEffect, useRef, useMemo, useCallback } from '../../vendor/htm-preact.js';
import { GLOSSARY, STEPS } from '../content/index.js';
import { getState, navigate, setUi, subscribe, useStore } from './store.js';

// ── Iconos (trazo fino, 16 px) ────────────────────────────────────────────────

const ICONS = {
  check: 'M3 8.5l3.2 3.2L13 5',
  x: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  info: 'M8 7.2v4M8 4.6v.4M8 14A6 6 0 108 2a6 6 0 000 12z',
  warn: 'M8 6v3.4M8 11.4v.3M1.8 13.2L8 2.4l6.2 10.8H1.8z',
  alert: 'M8 4.6v4.2M8 10.8v.4M8 14A6 6 0 108 2a6 6 0 000 12z',
  upload: 'M8 11V3M5 6l3-3 3 3M3 12.5h10',
  download: 'M8 3v8M5 8l3 3 3-3M3 13h10',
  play: 'M5 3.5v9l7-4.5-7-4.5z',
  stop: 'M4.5 4.5h7v7h-7z',
  book: 'M3 3.2h4a1.6 1.6 0 011 .4 1.6 1.6 0 011-.4h4v9.2H9a1.4 1.4 0 00-1 .4 1.4 1.4 0 00-1-.4H3V3.2zM8 3.8v9',
  manual: 'M4 2.2h5.6l2.4 2.4v9.2H4V2.2zM9.4 2.4v2.4h2.4M6 7.4h4M6 9.6h4M6 11.8h2.6',
  chevronRight: 'M6 3.5L10.5 8 6 12.5',
  chevronDown: 'M3.5 6L8 10.5 12.5 6',
  chevronLeft: 'M10 3.5L5.5 8 10 12.5',
  trash: 'M3 4.5h10M6.2 4.5V3h3.6v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
  edit: 'M3 13l.6-2.8L10.8 3l2.2 2.2-7.2 7.2L3 13z',
  copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7',
  spark: 'M8 2l1.3 3.6L13 7l-3.7 1.4L8 12l-1.3-3.6L3 7l3.7-1.4L8 2zM12.5 11.5l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5.5-1.5z',
  chart: 'M2.5 13.5h11M4.5 11V7.5M8 11V4M11.5 11V8.5',
  dice: 'M3 3h10v10H3zM5.6 5.6v.1M10.4 5.6v.1M8 8v.1M5.6 10.4v.1M10.4 10.4v.1',
  link: 'M6.8 9.2a2.5 2.5 0 003.5 0l2-2a2.5 2.5 0 00-3.5-3.5l-.8.8M9.2 6.8a2.5 2.5 0 00-3.5 0l-2 2a2.5 2.5 0 003.5 3.5l.8-.8',
  fn: 'M9.5 3.2c-1.6-.4-2.4.4-2.6 1.8l-1 6c-.2 1.4-1 2.2-2.4 1.8M4.5 7h5M10 9l3 4M13 9l-3 4',
  doc: 'M4 2.5h5.5L12 5v8.5H4v-11zM9.5 2.5V5H12M6 8h4M6 10.5h4',
  home: 'M2.5 7.5L8 3l5.5 4.5M4 6.8V13h8V6.8',
  gear: 'M8 10.2a2.2 2.2 0 100-4.4 2.2 2.2 0 000 4.4zM8 1.8v1.6M8 12.6v1.6M2.6 4.9l1.4.8M12 10.3l1.4.8M2.6 11.1l1.4-.8M12 5.7l1.4-.8',
  moon: 'M13 9.5A5.5 5.5 0 016.5 3 5.5 5.5 0 1013 9.5z',
  sun: 'M8 10.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1',
  send: 'M2.5 8l11-5-4 11-2-4.5L2.5 8z',
  refresh: 'M13 8a5 5 0 11-1.5-3.6M13 3v2.5h-2.5',
  lock: 'M4.5 7.5h7v6h-7zM6 7.5V5.5a2 2 0 014 0v2',
  folder: 'M2.5 4h4l1.2 1.5h5.8v7.5h-11V4z',
  table: 'M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.5 3.5v9',
  target: 'M8 14A6 6 0 108 2a6 6 0 000 12zM8 10.6a2.6 2.6 0 100-5.2 2.6 2.6 0 000 5.2z',
  desktop: 'M2.5 3.5h11v7h-11zM6 13.5h4M8 10.5v3',
};

/** Icono de trazo. `name` es una clave de ICONS. */
export function Icon({ name, size = 16, title }) {
  const d = ICONS[name] || ICONS.info;
  return html`<svg width=${size} height=${size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
    stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden=${title ? null : 'true'}
    role=${title ? 'img' : null} aria-label=${title || null} style="flex:none"><path d=${d} /></svg>`;
}

// ── Botones ──────────────────────────────────────────────────────────────────

/** Botón. variant: 'default' | 'primary' | 'ghost' | 'danger' | 'claude'. */
export function Button({ variant = 'default', small, icon, busy, disabled, children, title, onClick, type = 'button', id, ...rest }) {
  const cls = ['btn', variant === 'primary' && 'primary', variant === 'ghost' && 'ghost', variant === 'danger' && 'danger',
    variant === 'claude' && 'btn-claude', small && 'small', !children && 'icon'].filter(Boolean).join(' ');
  return html`<button id=${id} type=${type} class=${cls} disabled=${disabled || busy} title=${title}
    aria-label=${!children ? title : null} onClick=${onClick} ...${rest}>
    ${busy ? html`<span class="spinner" />` : icon ? html`<${Icon} name=${icon} />` : null}${children}
  </button>`;
}

/** Botón que pide confirmación en el sitio (no hay `confirm()` en el artefacto). */
export function ConfirmButton({ label, confirmLabel = 'Sí, eliminar', icon = 'trash', onConfirm, small = true, variant = 'ghost' }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const id = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(id);
  }, [armed]);
  if (!armed) return html`<${Button} small=${small} variant=${variant} icon=${icon} title=${label} onClick=${() => setArmed(true)}>${label && small ? null : label}<//>`;
  return html`<${Button} small=${small} variant="danger" icon="alert" onClick=${() => { setArmed(false); onConfirm(); }}>${confirmLabel}<//>`;
}

// ── Formularios ──────────────────────────────────────────────────────────────

let fieldSeq = 0;
function useId(given) {
  const ref = useRef(null);
  if (!ref.current) ref.current = given || `f${++fieldSeq}`;
  return ref.current;
}

/** Envoltorio de campo: etiqueta, ayuda, error y enlace opcional a un término del glosario. */
export function Field({ label, hint, error, term, children, htmlFor }) {
  return html`<div class="field">
    ${label ? html`<label for=${htmlFor}>${label}${term ? html` <${Term} id=${term}><${Icon} name="info" size=${13} /><//>` : null}</label>` : null}
    ${children}
    ${error ? html`<div class="field-error" role="alert">${error}</div>` : hint ? html`<div class="field-hint">${hint}</div>` : null}
  </div>`;
}

export function TextInput({ id, value, onInput, placeholder, label, hint, error, term, maxLength, mono, ...rest }) {
  const fid = useId(id);
  return html`<${Field} label=${label} hint=${hint} error=${error} term=${term} htmlFor=${fid}>
    <input id=${fid} class=${`input${mono ? ' num' : ''}`} type="text" value=${value ?? ''} placeholder=${placeholder}
      maxlength=${maxLength} aria-invalid=${error ? 'true' : null}
      onInput=${(e) => onInput && onInput(e.target.value)} ...${rest} />
  <//>`;
}

export function TextArea({ id, value, onInput, placeholder, label, hint, error, rows = 3, mono, ...rest }) {
  const fid = useId(id);
  return html`<${Field} label=${label} hint=${hint} error=${error} htmlFor=${fid}>
    <textarea id=${fid} class=${`textarea${mono ? ' num' : ''}`} rows=${rows} placeholder=${placeholder}
      aria-invalid=${error ? 'true' : null} value=${value ?? ''}
      onInput=${(e) => onInput && onInput(e.target.value)} ...${rest}></textarea>
  <//>`;
}

/** Convierte lo que teclea el usuario ("1.234,5", "0,52", "1e-3") en número o NaN. */
export function parseUserNumber(text) {
  if (typeof text === 'number') return text;
  let s = String(text ?? '').trim().replace(/\s/g, '').replace('−', '-');
  if (s === '') return NaN;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  const x = Number(s);
  return Number.isFinite(x) ? x : NaN;
}

function showNumber(x) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '';
  return String(Number(x.toPrecision(10))).replace('.', ',');
}

/**
 * Campo numérico que acepta coma o punto decimal. Llama a onChange(numero) solo con
 * valores válidos dentro de [min, max]; mientras tanto muestra el error.
 */
export function NumberInput({ id, value, onChange, label, hint, term, unit, min, max, integer, placeholder, disabled, width }) {
  const fid = useId(id);
  const [text, setText] = useState(showNumber(value));
  const [err, setErr] = useState(null);
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) { last.current = value; setText(showNumber(value)); setErr(null); }
  }, [value]);
  const commit = (raw) => {
    setText(raw);
    const x = parseUserNumber(raw);
    if (Number.isNaN(x)) { setErr(raw.trim() === '' ? 'Falta un valor' : 'No es un número'); return; }
    if (integer && !Number.isInteger(x)) { setErr('Tiene que ser un número entero'); return; }
    if (min !== undefined && x < min) { setErr(`El mínimo es ${showNumber(min)}`); return; }
    if (max !== undefined && x > max) { setErr(`El máximo es ${showNumber(max)}`); return; }
    setErr(null);
    last.current = x;
    onChange && onChange(x);
  };
  const input = html`<input id=${fid} class="input num" type="text" inputmode="decimal" value=${text} placeholder=${placeholder}
    disabled=${disabled} aria-invalid=${err ? 'true' : null} style=${width ? `width:${width}` : null}
    onInput=${(e) => commit(e.target.value)} />`;
  return html`<${Field} label=${label} hint=${hint} error=${err} term=${term} htmlFor=${fid}>
    ${unit ? html`<div class="input-group">${input}<span class="input-unit">${unit}</span></div>` : input}
  <//>`;
}

/** options: [{ value, label, disabled? }] */
export function Select({ id, value, onChange, options, label, hint, term, disabled }) {
  const fid = useId(id);
  return html`<${Field} label=${label} hint=${hint} term=${term} htmlFor=${fid}>
    <select id=${fid} class="select" value=${value} disabled=${disabled} onChange=${(e) => onChange && onChange(e.target.value)}>
      ${options.map((o) => html`<option value=${o.value} disabled=${o.disabled} selected=${o.value === value}>${o.label}</option>`)}
    </select>
  <//>`;
}

/** Selector de pocas opciones en línea. options: [{ value, label, title? }] */
export function Segmented({ value, onChange, options, label, ariaLabel, id }) {
  const group = html`<div class="segmented" id=${id} role="group" aria-label=${ariaLabel || label}>
    ${options.map((o) => html`<button type="button" aria-pressed=${String(o.value === value)} title=${o.title}
      disabled=${o.disabled} onClick=${() => onChange && onChange(o.value)}>${o.label}</button>`)}
  </div>`;
  return label ? html`<div class="field"><span class="field-label">${label}</span>${group}</div>` : group;
}

/** Lista de opciones con explicación. options: [{ value, title, text, badge?, disabled? }] */
export function ChoiceList({ value, onChange, options, ariaLabel }) {
  return html`<div class="choice-list" role="radiogroup" aria-label=${ariaLabel}>
    ${options.map((o) => html`<button type="button" class="choice" role="radio" aria-checked=${String(o.value === value)}
      disabled=${o.disabled} onClick=${() => onChange && onChange(o.value)}>
      <span class="choice-dot" />
      <span><span class="choice-title">${o.title}${o.badge || null}</span>
        ${o.text ? html`<span class="choice-text" style="display:block">${o.text}</span>` : null}</span>
    </button>`)}
  </div>`;
}

export function Toggle({ id, checked, onChange, label, disabled }) {
  const fid = useId(id);
  return html`<label class="toggle" for=${fid}>
    <input id=${fid} type="checkbox" checked=${!!checked} disabled=${disabled} onChange=${(e) => onChange && onChange(e.target.checked)} />
    <span class="toggle-track" /><span>${label}</span>
  </label>`;
}

/** tabs: [{ id, label, step?, badge? }] */
export function Tabs({ tabs, value, onChange, ariaLabel }) {
  return html`<div class="tabs" role="tablist" aria-label=${ariaLabel}>
    ${tabs.map((t) => html`<button type="button" class="tab" role="tab" aria-selected=${String(t.id === value)}
      disabled=${t.disabled} onClick=${() => onChange(t.id)}>
      ${t.step ? html`<span class="tab-step">${t.step}</span>` : null}${t.label}${t.badge || null}
    </button>`)}
  </div>`;
}

// ── Contenedores ─────────────────────────────────────────────────────────────

export function Card({ kicker, title, sub, actions, children, foot, flush, sunken, id }) {
  return html`<section class=${`card${sunken ? ' sunken' : ''}`} id=${id}>
    ${title || actions ? html`<header class="card-head">
      <div class="titles">
        ${kicker ? html`<div class="card-kicker">${kicker}</div>` : null}
        ${title ? html`<h3 class="card-title">${title}</h3>` : null}
        ${sub ? html`<div class="card-sub">${sub}</div>` : null}
      </div>
      ${actions ? html`<div class="row tight">${actions}</div>` : null}
    </header>` : null}
    <div class=${`card-body${flush ? ' flush' : ''}`}>${children}</div>
    ${foot ? html`<footer class="card-foot">${foot}</footer>` : null}
  </section>`;
}

/** Bloque didáctico plegable dentro de la columna de trabajo. `text` en texto enriquecido. */
export function Explain({ title = '¿Qué significa esto?', text, children, open = false, plain }) {
  return html`<details class=${`explain${plain ? ' plain' : ''}`} open=${open}>
    <summary>${title}</summary>
    ${text ? html`<${RichText} text=${text} />` : html`<div class="prose">${children}</div>`}
  </details>`;
}

/** Recomendación destacada (subrayador). */
export function Recommend({ tag = 'Recomendación', title, children, actions }) {
  return html`<section class="recommend">
    <div class="recommend-head"><span class="recommend-tag">${tag}</span>
      <strong class="grow">${title}</strong>${actions || null}</div>
    <div class="recommend-body">${children}</div>
  </section>`;
}

/** Lista de evidencias. items: [{ label, value, verdict: 'good'|'warn'|'bad'|'info' }] */
export function Evidence({ items }) {
  if (!items || !items.length) return null;
  const icon = { good: 'check', warn: 'warn', bad: 'alert', info: 'info' };
  const color = { good: 'var(--good-ink)', warn: 'var(--warn-ink)', bad: 'var(--critical-ink)', info: 'var(--ink-3)' };
  return html`<ul class="evidence">${items.map((e) => html`<li>
    <span style=${`color:${color[e.verdict] || color.info}`}><${Icon} name=${icon[e.verdict] || 'info'} size=${14} /></span>
    <span>${e.label}</span><span class="ev-value">${e.value ?? ''}</span></li>`)}</ul>`;
}

export function Stat({ label, value, unit, sub, big, term }) {
  return html`<div class="stat">
    <div class="stat-label">${label}${term ? html` <${Term} id=${term}><${Icon} name="info" size=${12} /><//>` : null}</div>
    <div class=${`stat-value${big ? ' big' : ''}`}>${value}${unit ? html`<span class="stat-unit">${unit}</span>` : null}</div>
    ${sub ? html`<div class="stat-sub">${sub}</div>` : null}
  </div>`;
}

export function Stats({ children, ruled }) {
  return html`<div class=${`stats${ruled ? ' ruled' : ''}`}>${children}</div>`;
}

/** Píldora de estado: siempre icono + texto. tone: 'good'|'warn'|'critical'|'info'|'neutral'. */
export function Pill({ tone = 'neutral', icon, children }) {
  const def = { good: 'check', warn: 'warn', critical: 'alert', info: 'info' }[tone];
  const ic = icon === false ? null : icon || def;
  return html`<span class=${`pill ${tone}`}>${ic ? html`<${Icon} name=${ic} size=${12} />` : null}${children}</span>`;
}

/**
 * Tabla. columns: [{ key, label, num?, render?(row, i), title? }], rows: objetos.
 * `onRowClick(row, i)` hace las filas pulsables; `selected(row)` marca la activa.
 */
export function DataTable({ columns, rows, dense, onRowClick, selected, empty = 'Sin datos', bare, maxHeight, caption }) {
  return html`<div class=${`table-wrap${bare ? ' bare' : ''}`} style=${maxHeight ? `max-height:${maxHeight};overflow-y:auto` : null}>
    <table class=${`table${dense ? ' dense' : ''}`}>
      ${caption ? html`<caption class="sr-only">${caption}</caption>` : null}
      <thead><tr>${columns.map((c) => html`<th class=${c.num ? 'num' : ''} title=${c.title} scope="col">${c.label}</th>`)}</tr></thead>
      <tbody>
        ${rows.length === 0 ? html`<tr><td colspan=${columns.length} class="muted">${empty}</td></tr>` : null}
        ${rows.map((r, i) => html`<tr class=${[onRowClick && 'clickable', selected && selected(r) && 'selected'].filter(Boolean).join(' ')}
          onClick=${onRowClick ? () => onRowClick(r, i) : null}>
          ${columns.map((c) => html`<td class=${c.num ? 'num' : ''}>${c.render ? c.render(r, i) : r[c.key]}</td>`)}
        </tr>`)}
      </tbody>
    </table>
  </div>`;
}

/**
 * Resultado de un contraste o diagnóstico leído en llano.
 * question: la pregunta · answer: la respuesta en una frase · tone: color de la píldora ·
 * verdict: texto corto de la píldora · meta: estadístico y p-valor · more: texto enriquecido.
 */
export function Verdict({ question, answer, tone = 'info', verdict, meta, more, term }) {
  return html`<div class="verdict">
    <div class="verdict-q">${question}${term ? html` <${Term} id=${term}><${Icon} name="info" size=${13} /><//>` : null}</div>
    ${verdict ? html`<${Pill} tone=${tone}>${verdict}<//>` : html`<span />`}
    ${answer ? html`<div class="verdict-a">${answer}</div>` : null}
    ${meta ? html`<div class="verdict-meta">${meta}</div>` : null}
    ${more ? html`<div style="grid-column:1/-1"><${Explain} title="Cómo leerlo" text=${more} /></div>` : null}
  </div>`;
}

export function Notice({ tone = 'info', children, icon }) {
  const ic = icon || { warn: 'warn', critical: 'alert', good: 'check', info: 'info' }[tone] || 'info';
  return html`<div class=${`notice ${tone}`} role=${tone === 'critical' ? 'alert' : 'note'}><${Icon} name=${ic} /><div>${children}</div></div>`;
}

export function Empty({ title, text, children }) {
  return html`<div class="empty"><h3>${title}</h3>${text ? html`<${RichText} text=${text} />` : null}
    ${children ? html`<div class="row">${children}</div>` : null}</div>`;
}

export function Spinner({ label }) {
  return html`<span class="row tight muted small" role="status"><span class="spinner" />${label || 'Calculando…'}</span>`;
}

export function Progress({ value, label }) {
  const pct = Math.max(0, Math.min(1, value || 0)) * 100;
  return html`<div class="busy-line" role="status"><span>${label}</span>
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(pct)}><span style=${`width:${pct}%`} /></div></div>`;
}

/** Pares etiqueta–valor. items: [[label, value], …] */
export function KV({ items }) {
  return html`<dl class="kv">${items.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`;
}

export function Modal({ title, onClose, children, actions, wide }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose && onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return html`<div class="scrim" onClick=${(e) => { if (e.target === e.currentTarget) onClose && onClose(); }}>
    <div class=${`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label=${title}>
      <header class="modal-head"><h2>${title}</h2><${Button} variant="ghost" icon="x" title="Cerrar" onClick=${onClose} /></header>
      <div class="modal-body">${children}</div>
      ${actions ? html`<footer class="modal-foot">${actions}</footer>` : null}
    </div>
  </div>`;
}

// ── Texto enriquecido, fórmulas y glosario ───────────────────────────────────

/** Fórmula TeX con KaTeX (global `katex`); si no está cargado, muestra el TeX. */
export function Tex({ tex, block }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const k = globalThis.katex;
    if (k) {
      try { k.render(tex, el, { displayMode: !!block, throwOnError: false, strict: 'ignore' }); return; } catch { /* cae al texto */ }
    }
    el.textContent = tex;
  }, [tex, block]);
  return block ? html`<div class="math-block" ref=${ref} />` : html`<span ref=${ref} />`;
}

function renderInline(text, keyBase) {
  // Orden: matemáticas, términos, negrita, cursiva.
  const out = [];
  const re = /\$([^$\n]+)\$|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\*\*([^*]+)\*\*|\*([^*\n]+)\*/g;
  let last = 0;
  let m;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${i++}`;
    if (m[1] !== undefined) out.push(html`<${Tex} key=${key} tex=${m[1]} />`);
    else if (m[2] !== undefined) out.push(html`<${Term} key=${key} id=${m[2].trim()}>${m[3] || GLOSSARY[m[2].trim()]?.term?.toLowerCase() || m[2]}<//>`);
    else if (m[4] !== undefined) out.push(html`<strong key=${key}>${renderInline(m[4], key)}</strong>`);
    else if (m[5] !== undefined) out.push(html`<em key=${key}>${m[5]}</em>`);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Renderiza el marcado de los contenidos: párrafos, listas "- ", **negrita**, *cursiva*,
 * $mates$, $$mates en bloque$$ y enlaces al glosario [[id]] / [[id|texto]].
 * Nunca interpreta HTML: todo lo demás es texto.
 */
export function RichText({ text, large, class: cls }) {
  const blocks = useMemo(() => {
    if (!text) return [];
    const parts = String(text).replace(/\r/g, '').split(/\n\s*\n/);
    return parts.map((raw) => {
      const p = raw.trim();
      if (!p) return null;
      const disp = p.match(/^\$\$([\s\S]+)\$\$$/);
      if (disp) return { type: 'math', tex: disp[1].trim() };
      const lines = p.split('\n');
      if (lines.every((l) => /^\s*-\s+/.test(l))) return { type: 'list', items: lines.map((l) => l.replace(/^\s*-\s+/, '')) };
      // Párrafo con matemáticas en bloque intercaladas.
      const segs = p.split(/(\$\$[\s\S]+?\$\$)/).filter((s) => s.trim() !== '');
      if (segs.length > 1) return { type: 'mixed', segs };
      return { type: 'p', text: lines.join(' ') };
    }).filter(Boolean);
  }, [text]);
  return html`<div class=${`prose${large ? ' large' : ''}${cls ? ` ${cls}` : ''}`}>
    ${blocks.map((b, i) => {
      if (b.type === 'math') return html`<${Tex} key=${i} tex=${b.tex} block />`;
      if (b.type === 'list') return html`<ul key=${i}>${b.items.map((it, j) => html`<li key=${j}>${renderInline(it, `${i}-${j}`)}</li>`)}</ul>`;
      if (b.type === 'mixed') {
        return html`<div key=${i}>${b.segs.map((s, j) => {
          const d = s.match(/^\$\$([\s\S]+)\$\$$/);
          return d ? html`<${Tex} key=${j} tex=${d[1].trim()} block />` : html`<p key=${j}>${renderInline(s.trim().replace(/\n/g, ' '), `${i}-${j}`)}</p>`;
        })}</div>`;
      }
      return html`<p key=${i}>${renderInline(b.text, String(i))}</p>`;
    })}
  </div>`;
}

/** Enlace a un término del glosario: al pulsarlo abre la definición en un popover. */
export function Term({ id, children }) {
  const entry = GLOSSARY[id];
  if (!entry) return html`<span>${children}</span>`;
  const open = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    setUi({ glossary: { id, x: r.left, y: r.bottom + 6 } });
  };
  // Es un <span> con papel de botón, no un <button>: así puede partirse entre líneas como el
  // resto del texto (un botón es una caja indivisible y deja líneas cojas en columnas estrechas).
  const onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); };
  return html`<span role="button" tabindex="0" class="term" title=${entry.short} onClick=${open} onKeyDown=${onKey}>${children || entry.term}</span>`;
}

/** Popover global del glosario (se monta una vez en la raíz). */
export function GlossaryPopover() {
  const g = useStore((s) => s.ui.glossary);
  const ref = useRef(null);
  useEffect(() => {
    if (!g) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setUi({ glossary: null }); };
    const key = (e) => { if (e.key === 'Escape') setUi({ glossary: null }); };
    const id = setTimeout(() => document.addEventListener('click', close), 0);
    document.addEventListener('keydown', key);
    return () => { clearTimeout(id); document.removeEventListener('click', close); document.removeEventListener('keydown', key); };
  }, [g]);
  if (!g) return null;
  const entry = GLOSSARY[g.id];
  if (!entry) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(380, vw - 24);
  const left = Math.max(12, Math.min(g.x, vw - w - 12));
  const top = g.y > vh * 0.6 ? null : g.y;
  const style = `left:${left}px;${top === null ? `bottom:${Math.max(12, vh - g.y + 30)}px` : `top:${top}px`}`;
  return html`<div class="popover" ref=${ref} style=${style} role="dialog" aria-label=${entry.term}>
    <div class="popover-term"><span class="grow">${entry.term}</span>
      <${Button} small variant="ghost" icon="x" title="Cerrar" onClick=${() => setUi({ glossary: null })} /></div>
    <${RichText} text=${entry.short} />
    ${entry.formula ? html`<${Tex} tex=${entry.formula} block />` : null}
    ${entry.body ? html`<${RichText} text=${entry.body} />` : null}
    ${entry.seeAlso?.length ? html`<div class="small muted">Relacionado: ${entry.seeAlso.filter((s) => GLOSSARY[s]).map((s, i) => html`${i ? ', ' : ''}<${Term} id=${s}>${GLOSSARY[s].term.toLowerCase()}<//>`)}</div>` : null}
  </div>`;
}

// ── Pantalla y cuaderno ──────────────────────────────────────────────────────

/** Botón que abre el asistente con una pregunta ya escrita y el contexto de la pantalla. */
export function AskClaude({ question, label = 'Preguntar a Claude', small = true, focus }) {
  const available = useStore((s) => s.caps.claude);
  if (available === false) return null;
  return html`<${Button} small=${small} variant="claude" icon="spark"
    onClick=${() => setUi({ assistantOpen: true, assistantDraft: question || '', assistantFocus: focus || null, assistantAutoSend: !!question })}>${label}<//>`;
}

/**
 * Cuaderno: el margen didáctico de una pantalla. Saca sus textos de STEPS[stepId].
 * `extra`: contenido adicional propio de la pantalla (nodos).
 */
/** Apartado del manual de uso que corresponde a cada cuaderno. */
const MANUAL_SECTION = {
  datos: 'datos', modelos: 'modelos', diagnostico: 'modelos', modelo: 'modelos', validacion: 'modelos',
  dependencia: 'dependencia', trayectorias: 'trayectorias', entregables: 'entregables',
};

export function Notebook({ stepId, extra }) {
  const s = STEPS[stepId];
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && window.innerWidth <= 1180);
  if (!s) return null;
  const sec = (title, text, open) => text ? html`<details open=${open}><summary>${title}</summary><${RichText} text=${text} /></details>` : null;
  return html`<aside class=${`notebook${collapsed ? ' collapsed' : ''}`} aria-label="Cuaderno: explicación de esta pantalla">
    <div class="notebook-title"><${Icon} name="book" size=${14} /><span class="grow">Cuaderno</span>
      <button type="button" class="btn small ghost notebook-toggle" aria-expanded=${String(!collapsed)}
        onClick=${() => setCollapsed(!collapsed)}>${collapsed ? 'Ver explicación' : 'Ocultar'}</button></div>
    ${sec('Qué vas a hacer aquí', s.what, true)}
    ${sec('Por qué hace falta', s.why, false)}
    ${sec('Cómo se usa', s.how, false)}
    ${sec('Cómo leer lo que sale', s.read, false)}
    ${s.pitfalls?.length ? html`<details><summary>Errores típicos</summary><${RichText} text=${s.pitfalls.map((p) => `- ${p}`).join('\n')} /></details>` : null}
    ${extra || null}
    <div class="row tight"><${AskClaude} label="Preguntar a Claude sobre esto" focus=${stepId} />
      ${MANUAL_SECTION[stepId] ? html`<${Button} id="cuaderno-manual" small variant="ghost" icon="manual"
        onClick=${() => navigate('manual', { manualSection: MANUAL_SECTION[stepId] })}>Ver este paso en el manual<//>` : null}</div>
  </aside>`;
}

/**
 * Marco estándar de una pantalla: cabecera (paso, título, entradilla, acciones) +
 * columna de trabajo + cuaderno. `stepId` es la clave de STEPS; `step` el número visible.
 */
export function Screen({ stepId, step, title, lead, actions, children, notebookExtra, noNotebook }) {
  const s = STEPS[stepId] || {};
  return html`<div class="screen">
    <header class="screen-head">
      <div class="titles">
        ${step ? html`<div class="screen-kicker">Paso ${step}</div>` : null}
        <h1>${title || s.title}</h1>
        ${(lead || s.lead) ? html`<p class="screen-lead">${lead || s.lead}</p>` : null}
      </div>
      ${actions ? html`<div class="screen-actions">${actions}</div>` : null}
    </header>
    <div class=${`screen-body${noNotebook ? ' no-notebook' : ''}`}>
      <div class="work">${children}</div>
      ${noNotebook ? null : html`<${Notebook} stepId=${stepId} extra=${notebookExtra} />`}
    </div>
  </div>`;
}

// ── Avisos efímeros ──────────────────────────────────────────────────────────

/** Muestra un aviso breve. tone: 'info' | 'critical'. */
export function toast(message, tone = 'info') {
  const id = Math.random().toString(36).slice(2);
  const cur = getState().ui.toasts || [];
  setUi({ toasts: [...cur, { id, message, tone }] });
  setTimeout(() => {
    setUi({ toasts: (getState().ui.toasts || []).filter((t) => t.id !== id) });
  }, tone === 'critical' ? 7000 : 3800);
}

export function Toasts() {
  const toasts = useStore((s) => s.ui.toasts);
  if (!toasts || !toasts.length) return null;
  return html`<div class="toasts" role="status" aria-live="polite">
    ${toasts.map((t) => html`<div key=${t.id} class=${`toast ${t.tone}`}>${t.message}</div>`)}
  </div>`;
}

export { html, useState, useEffect, useRef, useMemo, useCallback, subscribe };
