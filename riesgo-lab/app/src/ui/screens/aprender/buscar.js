// Aprender · buscador de toda la biblioteca.
//
//   searchLibrary(query) → { tokens, phrase, total, groups: [{ id, label, items: [{ key, title, crumb, snippet }] }] }
//   <SearchResults query ctx />   resultados agrupados por tipo; al elegir uno se abre su ficha en el sitio
//
// Busca sin distinguir tildes ni mayúsculas y exige que aparezcan todas las palabras. El
// glosario se busca con searchGlossary (nombre, otros nombres y frase corta) y se completa
// con los términos que solo coinciden en su explicación. El índice se monta la primera vez
// que se busca.

import { html, useEffect, useMemo, useState } from '../../../../vendor/htm-preact.js';
import {
  BLOCKS, DELIVERABLES, DEPENDENCE, FAQ, GLOSSARY, GROUP_LABELS, IID_DISTS, LIMITATIONS, PARAMS, PRESETS, PYTHON_GUIDE, TESTS, TOUR, TRAJ,
  normalize, plainText, searchGlossary,
} from '../../../content/index.js';
import { AskClaude, Icon } from '../../components.js';
import { akaText, depNote, depNoteIds, Ficha, limitOf, PY_PARTS } from './fichas.js';
import { BLOCK_ORDER, domId, Fold, scrollToId, SECTIONS, tabOfKey } from './partes.js';

export const KINDS = [
  { id: 'glosario', label: 'Glosario' },
  { id: 'decisiones', label: 'Decisiones del modelo' },
  { id: 'clasicos', label: 'Modelos clásicos' },
  { id: 'parametros', label: 'Parámetros y distribuciones' },
  { id: 'contrastes', label: 'Diagnósticos y contrastes' },
  { id: 'dependencia', label: 'Dependencia' },
  { id: 'trayectorias', label: 'Trayectorias' },
  { id: 'entregables', label: 'Entregables y límites' },
  { id: 'faq', label: 'Preguntas frecuentes y recorrido' },
];

const SHOWN = 5; // resultados visibles por grupo antes de «ver todos»

// ── Índice ───────────────────────────────────────────────────────────────────

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
  xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', omega: 'ω', eta: 'η',
  Delta: 'Δ', Phi: 'Φ', Sigma: 'Σ', Omega: 'Ω', Gamma: 'Γ',
};
const SYMBOLS = {
  lt: '<', gt: '>', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', sim: '~', times: '×', cdot: '·', pm: '±',
  to: '→', infty: '∞', sum: 'Σ', ldots: '…', dots: '…', cdots: '…', qquad: ' ', quad: ' ', top: 'ᵀ', ln: 'ln ', exp: 'exp ', sin: 'sin ', log: 'log ',
};

/** Una fórmula en línea como texto legible, para los fragmentos del buscador: «|φ| < 1», «√(ω/(1−α−β))». */
function texToText(tex) {
  let t = String(tex).replace(/\{,\}/g, ',');
  for (let i = 0; i < 4; i += 1) {
    t = t.replace(/\\sqrt\{([^{}]*)\}/g, '√($1)').replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '($1)/($2)')
      .replace(/\\(?:text|mathrm|mathbf|mathbb|mathcal|operatorname|hat|bar|tilde)\{([^{}]*)\}/g, ' $1')
      .replace(/([_^])\{([^{}]*)\}/g, (m, op, inner) => (inner.length > 1 ? `${op}(${inner})` : `${op}${inner}`));
  }
  return t
    .replace(/\^\(2\)|\^2(?![0-9A-Za-z])/g, '²')
    .replace(/\\(?:left|right|big|Big|bigl|bigr|Bigl|Bigr|displaystyle|hat|bar|tilde|mathbb|mathbf|mathcal|mathrm)(?![A-Za-z])/g, '')
    .replace(/\\([A-Za-z]+)/g, (m, name) => GREEK[name] ?? SYMBOLS[name] ?? '')
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/\\([{}|])/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/-/g, '−')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(')
    .replace(/(ln|exp|sin|log) \(/g, '$1(')
    .trim();
}

// Texto llano para buscar y para los fragmentos. Las fórmulas en línea se pasan a texto
// legible; las destacadas se omiten.
const flat = (s) => plainText(String(s ?? '').replace(/\$\$[\s\S]+?\$\$/g, ' … ').replace(/\$([^$\n]+)\$/g, (m, tex) => texToText(tex) || '…'))
  .replace(/\s+/g, ' ').replace(/ ([.,;:)])/g, '$1').trim();

/** normalize() conservando la longitud, para que las posiciones valgan en el texto original. */
function fold(s) {
  const n = normalize(s);
  if (n.length === s.length) return n;
  let out = '';
  for (const ch of s) {
    const c = normalize(ch);
    out += c.length === ch.length ? c : `${c}${' '.repeat(ch.length)}`.slice(0, ch.length);
  }
  return out;
}

function entry(key, kind, title, crumb, summary, texts = []) {
  const parts = [summary, ...texts].filter(Boolean).map(flat).filter(Boolean);
  const t = String(title || '');
  return { key, kind, title: t, crumb: crumb || '', titleN: fold(t), crumbN: fold(crumb || ''), parts, partsN: parts.map(fold), hasSummary: !!summary };
}

let INDEX = null;

function buildIndex() {
  const out = [];
  const blocks = [...BLOCK_ORDER.filter((b) => BLOCKS[b]), ...Object.keys(BLOCKS).filter((b) => !BLOCK_ORDER.includes(b))];

  for (const [id, g] of Object.entries(GLOSSARY)) {
    out.push(entry(`glo:${id}`, 'glosario', g.term, GROUP_LABELS[g.group] || '', g.short, [akaText(g), g.body]));
  }
  for (const b of blocks) {
    const blk = BLOCKS[b];
    out.push(entry(`blk:${b}`, 'decisiones', blk.question, `Decisión · ${blk.title}`, blk.intro, [blk.title]));
    for (const [o, opt] of Object.entries(blk.options || {})) {
      out.push(entry(`opt:${b}:${o}`, 'decisiones', opt.label, `${blk.title} · opción`, opt.oneLiner, [opt.whatItIs, opt.chooseWhen, opt.avoidWhen, opt.evidence]));
    }
    for (const [c, opt] of Object.entries(blk.components || {})) {
      out.push(entry(`cmp:${c}`, 'decisiones', opt.label, `${blk.title} · componente`, opt.oneLiner, [opt.whatItIs, opt.chooseWhen, opt.avoidWhen, opt.evidence]));
    }
  }
  for (const [id, p] of Object.entries(PRESETS)) {
    out.push(entry(`pre:${id}`, 'clasicos', p.name, 'Modelo clásico', p.oneLiner, [p.aka, p.whatItIs, p.whenToUse, p.whenNot, p.energyExample]));
  }
  for (const [id, p] of Object.entries(PARAMS)) {
    out.push(entry(`par:${id}`, 'parametros', p.name, 'Parámetro', p.meaning, [p.howToRead]));
  }
  for (const [id, d] of Object.entries(IID_DISTS)) {
    out.push(entry(`iid:${id}`, 'parametros', d.name, 'Distribución para variables sin histórico', d.oneLiner, [d.useWhen, d.caution, ...Object.values(d.params || {})]));
  }
  for (const [id, t] of Object.entries(TESTS)) {
    const read = t.read || {};
    out.push(entry(`tst:${id}`, 'contrastes', t.name, 'Diagnóstico o contraste', t.question, [t.h0, t.statistic, read.reject, read.keep, t.implication, t.caveat]));
  }
  for (const [id, m] of Object.entries(DEPENDENCE.methods || {})) {
    out.push(entry(`dep:medida:${id}`, 'dependencia', m.label, 'Medida de correlación', m.whatItIs, [m.chooseWhen]));
  }
  for (const [id, m] of Object.entries(DEPENDENCE.modes || {})) {
    out.push(entry(`dep:modo:${id}`, 'dependencia', m.label, 'Mecanismo de dependencia', m.oneLiner, [m.whatItIs, m.chooseWhen, m.avoidWhen]));
  }
  for (const id of depNoteIds()) {
    const n = depNote(id);
    out.push(entry(`dep:nota:${id}`, 'dependencia', n.title || 'Nota sobre la dependencia', 'Nota', n.text));
  }
  for (const [id, t] of Object.entries(TRAJ)) {
    out.push(entry(`trj:${id}`, 'trayectorias', t.name, 'Trayectorias', t.definition, [t.read, t.example, t.caveat]));
  }
  for (const [id, d] of Object.entries(DELIVERABLES)) {
    out.push(entry(`ent:${id}`, 'entregables', d.name, 'Entregable', d.whatItIs, [d.useItFor, d.howToRead, d.caveat]));
  }
  for (const part of PY_PARTS) {
    if (PYTHON_GUIDE[part.id]) out.push(entry(`py:${part.id}`, 'entregables', part.title, 'El script de Python', PYTHON_GUIDE[part.id]));
  }
  for (const [id, s] of Object.entries(PYTHON_GUIDE.sections || {})) {
    out.push(entry(`pys:${id}`, 'entregables', s.title, 'Partes del script de Python', s.explain));
  }
  for (const id of Object.keys(LIMITATIONS)) {
    const l = limitOf(id);
    if (l) out.push(entry(`lim:${id}`, 'entregables', l.title, 'Límite', l.text));
  }
  FAQ.forEach((f, i) => out.push(entry(`faq:${i}`, 'faq', f.q, 'Pregunta frecuente', f.a)));
  TOUR.forEach((t, i) => out.push(entry(`tour:${i}`, 'faq', t.title, `Recorrido · parada ${t.step || i + 1}`, t.text)));
  return out;
}

function getIndex() {
  if (!INDEX) INDEX = buildIndex();
  return INDEX;
}

// ── Búsqueda ─────────────────────────────────────────────────────────────────

const isWordStart = (text, i) => i === 0 || !/[a-z0-9ñ]/.test(text[i - 1]);

function scoreEntry(e, tokens, phrase) {
  let total = 0;
  for (const tk of tokens) {
    let s = 0;
    const i = e.titleN.indexOf(tk);
    if (i === 0) s = 100;
    else if (i > 0) s = isWordStart(e.titleN, i) ? 90 : 80;
    else if (e.crumbN.includes(tk)) s = 50;
    else {
      const j = e.partsN.findIndex((p) => p.includes(tk));
      if (j === 0 && e.hasSummary) s = 40;
      else if (j >= 0) s = 15;
    }
    if (!s) return 0;
    total += s;
  }
  let score = total / tokens.length;
  if (e.titleN === phrase) score += 100;
  else if (tokens.length > 1 && e.titleN.includes(phrase)) score += 30;
  else if (tokens.length > 1 && e.partsN.some((p) => p.includes(phrase))) score += 10;
  return score;
}

const SNIPPET_BEFORE = 64;
const SNIPPET_AFTER = 128;

function clip(text, from, to) {
  let a = Math.max(0, from);
  let b = Math.min(text.length, to);
  if (a > 0) { const sp = text.indexOf(' ', a); if (sp >= 0 && sp < a + 24) a = sp + 1; }
  if (b < text.length) { const sp = text.lastIndexOf(' ', b); if (sp > a + 40) b = sp; }
  return `${a > 0 ? '… ' : ''}${text.slice(a, b).trim()}${b < text.length ? ' …' : ''}`;
}

/** Fragmento del elemento en el que aparece la búsqueda (o su resumen si solo coincide el título). */
function snippetOf(e, tokens, phrase) {
  // Si la búsqueda ya está en el título, lo útil es el resumen.
  if (e.hasSummary && tokens.every((tk) => e.titleN.includes(tk))) return clip(e.parts[0], 0, SNIPPET_BEFORE + SNIPPET_AFTER);
  let best = -1;
  let bestCount = 0;
  e.partsN.forEach((p, i) => {
    let c = 0;
    for (const tk of tokens) if (p.includes(tk)) c += 1;
    if (c && tokens.length > 1 && p.includes(phrase)) c += tokens.length;
    if (c > bestCount) { best = i; bestCount = c; }
  });
  if (best < 0) return e.parts[0] ? clip(e.parts[0], 0, SNIPPET_BEFORE + SNIPPET_AFTER) : '';
  const pn = e.partsN[best];
  let at = tokens.length > 1 ? pn.indexOf(phrase) : -1;
  if (at < 0) {
    at = Infinity;
    for (const tk of tokens) { const i = pn.indexOf(tk); if (i >= 0 && i < at) at = i; }
  }
  // El resumen se enseña desde el principio; el resto, alrededor de la coincidencia.
  if (best === 0 && e.hasSummary && at < SNIPPET_BEFORE + SNIPPET_AFTER - 24) return clip(e.parts[0], 0, SNIPPET_BEFORE + SNIPPET_AFTER);
  return clip(e.parts[best], at - SNIPPET_BEFORE, at + SNIPPET_AFTER);
}

/**
 * Busca en toda la biblioteca.
 * @returns {{ tokens: string[], phrase: string, total: number, groups: Array<{ id, label, items: Array<{ key, title, crumb, snippet }> }> }}
 */
export function searchLibrary(query) {
  const phrase = normalize(query).replace(/\s+/g, ' ').trim();
  const tokens = [...new Set(phrase.split(' ').filter(Boolean))];
  if (!tokens.length) return { tokens, phrase, total: 0, groups: [] };
  const index = getIndex();
  const byKind = new Map(KINDS.map((k) => [k.id, []]));

  // Glosario: primero lo que encuentra searchGlossary (ya ordenado); después, lo que solo
  // coincide en la explicación larga.
  const byKey = new Map(index.map((e) => [e.key, e]));
  const primary = searchGlossary(query);
  const seen = new Set();
  primary.forEach((g, i) => {
    const e = byKey.get(`glo:${g.id}`);
    if (e) { seen.add(e.key); byKind.get('glosario').push({ e, score: 1000 - i }); }
  });

  for (const e of index) {
    if (e.kind === 'glosario') {
      if (seen.has(e.key)) continue;
      if (tokens.every((tk) => e.partsN.some((p) => p.includes(tk)))) byKind.get('glosario').push({ e, score: 1 });
      continue;
    }
    const score = scoreEntry(e, tokens, phrase);
    if (score > 0) byKind.get(e.kind).push({ e, score });
  }

  let total = 0;
  const groups = [];
  for (const k of KINDS) {
    const list = byKind.get(k.id);
    if (!list.length) continue;
    list.sort((x, y) => y.score - x.score);
    total += list.length;
    groups.push({
      id: k.id,
      label: k.label,
      items: list.map(({ e }) => ({ key: e.key, title: e.title, crumb: e.crumb, snippet: snippetOf(e, tokens, phrase) })),
    });
  }
  return { tokens, phrase, total, groups };
}

// ── Resultados ───────────────────────────────────────────────────────────────

/** Texto con las coincidencias marcadas con el subrayador. */
export function Marked({ text, tokens }) {
  const src = String(text || '');
  if (!src || !tokens || !tokens.length) return src;
  const n = fold(src);
  const ranges = [];
  for (const tk of tokens) {
    if (!tk) continue;
    let i = n.indexOf(tk);
    while (i >= 0) { ranges.push([i, i + tk.length]); i = n.indexOf(tk, i + tk.length); }
  }
  if (!ranges.length) return src;
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const out = [];
  let at = 0;
  merged.forEach(([a, b], i) => {
    if (a > at) out.push(src.slice(at, a));
    out.push(html`<mark key=${i}>${src.slice(a, b)}</mark>`);
    at = b;
  });
  if (at < src.length) out.push(src.slice(at));
  return out;
}

const sectionTitle = (key) => (SECTIONS.find((s) => s.id === tabOfKey(key)) || {}).title || '';

/** Resultados de una búsqueda, agrupados por tipo. Elegir uno abre su ficha en el sitio. */
export function SearchResults({ query, ctx }) {
  const res = useMemo(() => searchLibrary(query), [query]);
  const [openKeys, setOpenKeys] = useState(() => new Set());
  const [allOf, setAllOf] = useState(() => new Set());
  useEffect(() => { setOpenKeys(new Set()); setAllOf(new Set()); }, [query]);
  const toggle = (key) => setOpenKeys((cur) => { const next = new Set(cur); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const showAll = (kind) => setAllOf((cur) => new Set(cur).add(kind));

  if (!res.total) {
    return html`<section class="apr-results" id="apr-resultados" aria-label="Resultados de la búsqueda">
      <p class="sr-only" role="status">Sin resultados para «${query}».</p>
      <div class="empty">
        <h2>Sin resultados para «${query}»</h2>
        <p class="apr-lead">Prueba con otra palabra, en español o en inglés, o con menos palabras: tienen que aparecer todas. Si no está en la biblioteca, pregúntaselo a Claude.</p>
        <div class="row">
          <button type="button" class="btn" id="apr-buscar-vaciar" onClick=${ctx.clearSearch}><${Icon} name="x" />Borrar la búsqueda</button>
          <${AskClaude} small=${false} label=${`Preguntar a Claude por «${query}»`} question=${`Explícame «${query}» en el contexto de la modelización de trayectorias de precios de energía.`} />
        </div>
      </div>
    </section>`;
  }

  return html`<section class="apr-results" id="apr-resultados" aria-label="Resultados de la búsqueda">
    <header class="apr-results-head">
      <h2>${res.total === 1 ? '1 resultado' : `${res.total} resultados`} para «${query}»</h2>
      <p class="sr-only" role="status">${res.total === 1 ? '1 resultado' : `${res.total} resultados`} para «${query}», en ${res.groups.length === 1 ? '1 grupo' : `${res.groups.length} grupos`}.</p>
      ${res.groups.length > 1 ? html`<nav class="apr-jumps" aria-label="Tipos de resultado">
        ${res.groups.map((g) => html`<button type="button" class="chip" key=${g.id} id=${`apr-res-ir-${g.id}`}
          onClick=${() => scrollToId(`apr-res-grupo-${g.id}`)}>${g.label} <span class="apr-count">${g.items.length}</span></button>`)}
      </nav>` : null}
    </header>
    ${res.groups.map((g) => {
      const all = allOf.has(g.id) || g.items.length <= SHOWN + 1;
      const items = all ? g.items : g.items.slice(0, SHOWN);
      return html`<section class="apr-result-group" key=${g.id} id=${`apr-res-grupo-${g.id}`} aria-labelledby=${`apr-res-titulo-${g.id}`}>
        <h3 id=${`apr-res-titulo-${g.id}`}><span>${g.label}</span><span class="apr-count">${g.items.length}</span></h3>
        <div class="apr-sheet apr-list">
          ${items.map((it) => {
            const id = `apr-res-${domId(it.key).slice(4)}`;
            const open = openKeys.has(it.key);
            return html`<${Fold} key=${it.key} id=${id} variant="result" level=${4} open=${open} onToggle=${() => toggle(it.key)}
              kicker=${it.crumb} title=${html`<${Marked} text=${it.title} tokens=${res.tokens} />`}
              summary=${open ? null : html`<p class="apr-snippet"><${Marked} text=${it.snippet} tokens=${res.tokens} /></p>`}>
              <${Ficha} k=${it.key} ctx=${ctx} level=${5} />
              <div class="apr-foot">
                <button type="button" class="btn small" id=${`${id}-ir`} onClick=${() => ctx.goTo(it.key)}>
                  <${Icon} name="chevronRight" size=${13} />Verlo en «${sectionTitle(it.key)}»</button>
              </div>
            <//>`;
          })}
        </div>
        ${all ? null : html`<button type="button" class="btn small ghost apr-more" id=${`apr-res-mas-${g.id}`} onClick=${() => showAll(g.id)}>
          <${Icon} name="plus" size=${13} />Ver los ${g.items.length} resultados de ${g.label}</button>`}
      </section>`;
    })}
  </section>`;
}
