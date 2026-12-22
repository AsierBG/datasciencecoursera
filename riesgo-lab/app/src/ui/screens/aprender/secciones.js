// Aprender · las siete secciones de la biblioteca. Cada tipo de contenido tiene su forma:
// un camino para el recorrido, un árbol para las decisiones, una tabla de recetas para los
// modelos clásicos, la bifurcación «se rechaza / no se rechaza» para los contrastes, columnas
// comparadas para la dependencia, listas de definiciones para conceptos y glosario.

import { html, useMemo } from '../../../../vendor/htm-preact.js';
import {
  BLOCKS, DELIVERABLES, DEPENDENCE, FAQ, GLOSSARY, GROUP_LABELS, IID_DISTS, IID_DRAW, LIMITATIONS, PARAMS, PRESETS, PYTHON_GUIDE, STEPS, TESTS, TOUR, TRAJ,
  glossaryByGroup, normalize, searchGlossary,
} from '../../../content/index.js';
import { navigate } from '../../store.js';
import { Button, Icon, Notice, RichText, toast } from '../../components.js';
import {
  akaText, BlockBody, DeliverableBody, depNote, depNoteIds, Fork, limitOf, GlossaryBody, IidBody, NullLine, OptionGrid, ParamRow, PresetBody, PY_PARTS, Recipe, specOption, TestBody, TrajBody,
} from './fichas.js';
import { BLOCK_ORDER, domId, Fold, FoldAll, H, Jumps, scrollToId, SectionHead, SPEC_BLOCKS, SubHead } from './partes.js';

/** Lista de fichas plegables sobre una misma hoja. items: [{ key, …props de Fold, body }] */
function FoldList({ items, ctx, level = 4, variant = 'def' }) {
  return html`<div class="apr-sheet apr-list">
    ${items.map((it) => html`<${Fold} key=${it.key} id=${domId(it.key)} variant=${variant} level=${level}
      open=${ctx.open.has(it.key)} onToggle=${() => ctx.toggle(it.key)} flash=${ctx.flash === it.key}
      kicker=${it.kicker} title=${it.title} sub=${it.sub} summary=${it.summary} titleClass=${it.titleClass}>${it.body()}<//>`)}
  </div>`;
}

/** Filas fijas «nombre a la izquierda, texto a la derecha» (sin plegar). */
function DefRows({ items, level = 4, flash, numbered }) {
  return html`<div class="apr-sheet apr-list">
    ${items.map((it, i) => html`<div class=${`apr-def${flash === it.key ? ' apr-flash' : ''}`} key=${it.key} id=${domId(it.key)}>
      <div class="apr-def-term">${numbered ? html`<span class="apr-def-num" aria-hidden="true">${i + 1}</span>` : null}
        <${H} level=${level}>${it.title}<//></div>
      <${RichText} text=${it.text} />
    </div>`)}
  </div>`;
}

// ── 1 · Por dónde empezar ────────────────────────────────────────────────────

export function Empezar({ ctx }) {
  const s = STEPS.aprender || {};
  const go = (route) => {
    if (!ctx.hasProject) { toast('Abre o crea un proyecto para empezar.'); navigate('inicio'); return; }
    navigate(route);
  };
  const faq = FAQ.map((f, i) => ({ key: `faq:${i}`, title: f.q, titleClass: 'apr-q', body: () => html`<${RichText} text=${f.a} large />` }));
  return html`
    <${SectionHead} id="apr-h-empezar" title="Por dónde empezar" />
    <div class="apr-start">
      <div class="apr-start-main">
        ${s.what ? html`<${RichText} text=${s.what} large />` : null}
        <${SubHead} id="apr-empezar-recorrido" title="El recorrido, paso a paso" />
        ${ctx.hasProject ? null : html`<${Notice} tone="info">No tienes ningún proyecto abierto. Los botones del recorrido te llevan a Inicio, donde puedes crear uno o abrir el ejemplo guiado.<//>`}
        <ol class="apr-path">
          ${TOUR.map((t, i) => html`<li class=${`apr-stop${ctx.flash === `tour:${i}` ? ' apr-flash' : ''}`} key=${t.route || i} id=${domId(`tour:${i}`)}>
            <div class="apr-rail" aria-hidden="true"><span class="apr-rail-num">${t.step || i + 1}</span><span class="apr-rail-line" /></div>
            <div class="apr-stop-main">
              <h4>${t.title}</h4>
              <${RichText} text=${t.text} large />
              ${t.route ? html`<div class="row"><${Button} small icon="chevronRight" id=${`apr-ir-${t.route}`} onClick=${() => go(t.route)}>Ir a ${t.title}<//></div>` : null}
            </div>
          </li>`)}
        </ol>
        <${SubHead} id="apr-empezar-faq" title="Preguntas frecuentes">
          <${FoldAll} keys=${faq.map((f) => f.key)} ctx=${ctx} idPrefix="apr-faq" what="todas" />
        <//>
        <${FoldList} items=${faq} ctx=${ctx} variant="row" />
      </div>
      <aside class="apr-start-side" aria-labelledby="apr-empezar-uso">
        <h3 id="apr-empezar-uso">Cómo usar esta biblioteca</h3>
        ${s.why ? html`<div class="apr-side-part"><h4>Por qué hace falta</h4><${RichText} text=${s.why} /></div>` : null}
        ${s.how ? html`<div class="apr-side-part"><h4>Cómo se usa</h4><${RichText} text=${s.how} /></div>` : null}
        ${s.read ? html`<div class="apr-side-part"><h4>Cómo leer lo que sale</h4><${RichText} text=${s.read} /></div>` : null}
        ${s.pitfalls && s.pitfalls.length ? html`<div class="apr-side-part"><h4>Errores típicos</h4>
          <${RichText} text=${s.pitfalls.map((p) => `- ${p}`).join('\n')} /></div>` : null}
      </aside>
    </div>`;
}

// ── 2 · Las decisiones del modelo ────────────────────────────────────────────

export const blockIds = () => [...BLOCK_ORDER.filter((b) => BLOCKS[b]), ...Object.keys(BLOCKS).filter((b) => !BLOCK_ORDER.includes(b))];

export function Decisiones({ ctx }) {
  const ids = blockIds();
  const keys = ids.map((b) => `blk:${b}`);
  return html`
    <${SectionHead} id="apr-h-decisiones" title="Las decisiones del modelo"
      lead="Un modelo no se elige de una lista: se construye respondiendo a estas preguntas, en este orden. Cada respuesta es un bloque, y la combinación de bloques es el modelo.">
      <${FoldAll} keys=${keys} ctx=${ctx} idPrefix="apr-decisiones" what="todas" />
    <//>
    <ol class="apr-tree">
      ${ids.map((b, i) => {
        const blk = BLOCKS[b];
        const key = `blk:${b}`;
        const open = ctx.open.has(key);
        return html`<li class="apr-node" key=${b}>
          <div class="apr-rail" aria-hidden="true"><span class="apr-rail-num">${i + 1}</span><span class="apr-rail-line" /></div>
          <${Fold} id=${domId(key)} variant="block" level=${3} open=${open} onToggle=${() => ctx.toggle(key)} flash=${ctx.flash === key}
            kicker=${blk.title} title=${blk.question} titleClass="apr-q big" summary=${open ? null : html`<${Fork} options=${blk.options} />`}>
            <${BlockBody} blockId=${b} level=${4} flash=${ctx.flash} />
          <//>
        </li>`;
      })}
    </ol>`;
}

// ── 3 · Modelos clásicos ─────────────────────────────────────────────────────

function PresetMatrix({ ctx }) {
  const blocks = SPEC_BLOCKS.filter((b) => BLOCKS[b]);
  return html`<div class="table-wrap">
    <table class="table dense apr-matrix">
      <caption class="sr-only">De qué bloques está hecho cada modelo clásico</caption>
      <thead><tr><th scope="col">Modelo</th>${blocks.map((b) => html`<th scope="col" key=${b}>${BLOCKS[b].title}</th>`)}</tr></thead>
      <tbody>
        ${Object.entries(PRESETS).map(([id, p]) => html`<tr key=${id}>
          <th scope="row"><button type="button" class="apr-link" id=${`apr-mapa-${id}`} onClick=${() => ctx.goTo(`pre:${id}`)}>${p.name}</button></th>
          ${blocks.map((b) => {
            const val = specOption(b, (p.spec || {})[b]);
            const opt = val !== null ? BLOCKS[b].options?.[val] : null;
            return html`<td key=${b} class=${opt ? '' : 'apr-free'}>${opt ? opt.label : 'a elegir'}</td>`;
          })}
        </tr>`)}
      </tbody>
    </table>
  </div>`;
}

export function Clasicos({ ctx }) {
  const presets = Object.entries(PRESETS).map(([id, p]) => ({
    key: `pre:${id}`,
    title: p.name,
    sub: p.aka ? html`<span class="apr-aka">También: ${p.aka}</span>` : null,
    summary: html`${p.oneLiner ? html`<p class="apr-oneliner">${p.oneLiner}</p>` : null}
      <${Recipe} id=${`apr-receta-${id}`} spec=${p.spec} onBlock=${ctx.goTo} />`,
    body: () => html`<${PresetBody} id=${id} />`,
  }));
  const dists = Object.entries(IID_DISTS).map(([id, d]) => ({
    key: `iid:${id}`, title: d.name, summary: d.oneLiner ? html`<p class="apr-oneliner">${d.oneLiner}</p>` : null, body: () => html`<${IidBody} id=${id} />`,
  }));
  const draw = [IID_DRAW && IID_DRAW.perStep, IID_DRAW && IID_DRAW.perPath].filter(Boolean);
  return html`
    <${SectionHead} id="apr-h-clasicos" title="Modelos clásicos"
      lead="Los modelos con nombre propio son combinaciones concretas de los mismos bloques. Cada uno lleva su receta: pulsa un bloque para ir a esa decisión." />
    <${Jumps} label="Partes de esta sección" idPrefix="apr-clasicos-ir" items=${[
      { id: 'mapa', target: 'apr-clasicos-mapa', label: 'Los bloques de cada modelo' },
      { id: 'modelos', target: 'apr-clasicos-modelos', label: 'Los modelos, uno a uno', count: presets.length },
      { id: 'parametros', target: 'apr-clasicos-parametros', label: 'Los parámetros', count: Object.keys(PARAMS).length },
      { id: 'sin-historico', target: 'apr-clasicos-sin-historico', label: 'Variables sin histórico', count: dists.length },
    ]} />

    <${SubHead} id="apr-clasicos-mapa" title="Los bloques de cada modelo"
      note="Cada fila es un modelo y cada columna, una decisión. «A elegir» quiere decir que el modelo no fija ese bloque." />
    <${PresetMatrix} ctx=${ctx} />

    <${SubHead} id="apr-clasicos-modelos" title="Los modelos, uno a uno">
      <${FoldAll} keys=${presets.map((p) => p.key)} ctx=${ctx} idPrefix="apr-clasicos" what="todos" />
    <//>
    <div class="apr-cards">
      ${presets.map((it) => html`<${Fold} key=${it.key} id=${domId(it.key)} variant="card" level=${4} open=${ctx.open.has(it.key)}
        onToggle=${() => ctx.toggle(it.key)} flash=${ctx.flash === it.key} title=${it.title} sub=${it.sub} summary=${it.summary}>${it.body()}<//>`)}
    </div>

    <${SubHead} id="apr-clasicos-parametros" title="Los parámetros" note="Qué mide cada parámetro calibrado y cómo leer su valor." />
    <div class="apr-sheet apr-params">
      <div class="apr-param apr-param-head" aria-hidden="true"><span>Símbolo</span><span>Qué es</span><span>Cómo leerlo</span></div>
      ${Object.keys(PARAMS).map((id) => html`<${ParamRow} key=${id} id=${id} level=${4} flash=${ctx.flash === `par:${id}`} />`)}
    </div>

    <${SubHead} id="apr-clasicos-sin-historico" title="Variables sin histórico"
      note="Una variable sin histórico no tiene modelo dinámico: se define con una distribución y con cuándo se sortea." />
    ${draw.length ? html`<div class="apr-sheet apr-two">${draw.map((text, i) => html`<${RichText} key=${i} text=${text} />`)}</div>` : null}
    <${FoldList} items=${dists} ctx=${ctx} />`;
}

// ── 4 · Diagnósticos y contrastes ────────────────────────────────────────────

// A qué decisión alimenta cada ficha (según su campo `implication`). Las que no estén aquí
// salen al final, en «Otros».
const TEST_GROUPS = [
  { id: 'media', title: 'Para decidir la media', ids: ['adf', 'kpss', 'adf_kpss_juntos', 'ar1', 'variance_ratio', 'acf', 'pacf', 'ljungbox'] },
  { id: 'estacionalidad', title: 'Para decidir la estacionalidad', ids: ['season_hod', 'season_dow', 'season_moy'] },
  { id: 'volatilidad', title: 'Para decidir la volatilidad', ids: ['ljungbox_sq', 'archlm', 'rollingvol', 'leverage'] },
  { id: 'colas', title: 'Para decidir las innovaciones y los saltos', ids: ['histograma', 'qq', 'jarquebera', 'tfit', 'jumps'] },
  { id: 'validacion', title: 'Para validar y comparar modelos', ids: ['residuos', 'cobertura', 'kupiec', 'christoffersen', 'pit', 'aic_bic'] },
];

function grouped(groups, all, restTitle) {
  const used = new Set();
  const out = groups.map((g) => {
    const ids = g.ids.filter((id) => all[id]);
    ids.forEach((id) => used.add(id));
    return { ...g, ids };
  }).filter((g) => g.ids.length);
  const rest = Object.keys(all).filter((id) => !used.has(id));
  if (rest.length) out.push({ id: 'otros', title: restTitle, ids: rest });
  return out;
}

export const testGroups = () => grouped(TEST_GROUPS, TESTS, 'Otros');

export function Contrastes({ ctx }) {
  const groups = testGroups();
  const keys = groups.flatMap((g) => g.ids.map((id) => `tst:${id}`));
  return html`
    <${SectionHead} id="apr-h-contrastes" title="Diagnósticos y contrastes"
      lead="Cada ficha responde a una pregunta sobre los datos y alimenta una decisión del modelo. Antes de mirar un p-valor, lee qué afirma la hipótesis nula. Todos los contrastes de la app usan un nivel de significación del 5 %.">
      <${FoldAll} keys=${keys} ctx=${ctx} idPrefix="apr-contrastes" what="todos" />
    <//>
    <${Jumps} label="Grupos de contrastes" idPrefix="apr-contrastes-ir"
      items=${groups.map((g) => ({ id: g.id, target: `apr-contrastes-${g.id}`, label: g.title, count: g.ids.length }))} />
    ${groups.map((g) => html`
      <${SubHead} key=${g.id} id=${`apr-contrastes-${g.id}`} title=${g.title} />
      <div class="apr-cards" key=${`${g.id}-lista`}>
        ${g.ids.map((id) => {
          const t = TESTS[id];
          const key = `tst:${id}`;
          return html`<${Fold} key=${key} id=${domId(key)} variant="card" level=${4} open=${ctx.open.has(key)} onToggle=${() => ctx.toggle(key)}
            flash=${ctx.flash === key} kicker=${t.name} title=${t.question || t.name} titleClass="apr-q" summary=${html`<${NullLine} test=${t} />`}>
            <${TestBody} id=${id} />
          <//>`;
        })}
      </div>`)}`;
}

// ── 5 · Dependencia ──────────────────────────────────────────────────────────

export function Dependencia({ ctx }) {
  const methods = Object.entries(DEPENDENCE.methods || {}).map(([id, option]) => ({ key: `dep:medida:${id}`, option }));
  const modes = Object.entries(DEPENDENCE.modes || {}).map(([id, option]) => ({ key: `dep:modo:${id}`, option }));
  const notes = depNoteIds().map((id) => {
    const n = depNote(id);
    return { key: `dep:nota:${id}`, title: n.title || 'Nota', titleClass: 'apr-q', body: () => html`<${RichText} text=${n.text} large />` };
  });
  return html`
    <${SectionHead} id="apr-h-dependencia" title="Dependencia"
      lead="Cómo se mide la relación entre las variables y con qué mecanismo se reproduce al simular, para que cada trayectoria sea un escenario coherente de todas a la vez." />
    <${Jumps} label="Partes de esta sección" idPrefix="apr-dependencia-ir" items=${[
      { id: 'medidas', target: 'apr-dependencia-medidas', label: 'Cómo se mide la correlación', count: methods.length },
      { id: 'modos', target: 'apr-dependencia-modos', label: 'Los mecanismos', count: modes.length },
      { id: 'notas', target: 'apr-dependencia-notas', label: 'Lo que conviene tener presente', count: notes.length },
    ]} />

    <${SubHead} id="apr-dependencia-medidas" title="Cómo se mide la correlación" note="Maneras de medir la relación entre los shocks de dos variables." />
    <div class="apr-sheet"><${OptionGrid} items=${methods} level=${4} min=${260} flash=${ctx.flash} /></div>

    <${SubHead} id="apr-dependencia-modos" title="Cómo se unen las variables al simular" note="Los mecanismos que ofrece la app, lado a lado." />
    <div class="apr-sheet"><${OptionGrid} items=${modes} level=${4} flash=${ctx.flash} /></div>

    <${SubHead} id="apr-dependencia-notas" title="Lo que conviene tener presente">
      <${FoldAll} keys=${notes.map((n) => n.key)} ctx=${ctx} idPrefix="apr-dependencia" what="todas" />
    <//>
    <${FoldList} items=${notes} ctx=${ctx} variant="row" />`;
}

// ── 6 · Trayectorias y entregables ───────────────────────────────────────────

const TRAJ_GROUPS = [
  { id: 'peticion', title: 'La petición', ids: ['n_trayectorias', 'n_puntos', 'granularidad', 'horizonte', 'origen', 'semilla', 'reproducibilidad', 'tamano'] },
  { id: 'lectura', title: 'Cómo leer lo generado', ids: ['abanico', 'percentiles', 'mediana', 'media', 'media_vs_mediana', 'senda_central', 'trayectorias_muestra', 'distribucion_en_un_paso', 'embudo', 'error_mc', 'comprobaciones'] },
];

export const trajGroups = () => grouped(TRAJ_GROUPS, TRAJ, 'Otros conceptos');

export function Trayectorias({ ctx }) {
  const groups = trajGroups();
  const trajItem = (id) => ({
    key: `trj:${id}`, title: TRAJ[id].name, summary: TRAJ[id].definition ? html`<${RichText} text=${TRAJ[id].definition} />` : null, body: () => html`<${TrajBody} id=${id} />`,
  });
  const deliverables = Object.entries(DELIVERABLES).map(([id, d]) => ({
    key: `ent:${id}`, title: d.name, summary: d.whatItIs ? html`<${RichText} text=${d.whatItIs} />` : null, body: () => html`<${DeliverableBody} id=${id} />`,
  }));
  const pyParts = PY_PARTS.filter((p) => PYTHON_GUIDE[p.id]);
  const pySections = Object.entries(PYTHON_GUIDE.sections || {}).map(([id, s]) => ({ key: `pys:${id}`, title: s.title, text: s.explain }));
  const limits = Object.keys(LIMITATIONS).map((id) => ({ key: `lim:${id}`, ...limitOf(id) })).filter((l) => l.text);
  const trajKeys = groups.flatMap((g) => g.ids.map((id) => `trj:${id}`));
  return html`
    <${SectionHead} id="apr-h-trayectorias" title="Trayectorias y entregables"
      lead="Qué se pide al generar, cómo se lee lo que sale, qué te llevas y qué límites tiene." />
    <${Jumps} label="Partes de esta sección" idPrefix="apr-trayectorias-ir" items=${[
      ...groups.map((g) => ({ id: g.id, target: `apr-trayectorias-${g.id}`, label: g.title, count: g.ids.length })),
      { id: 'entregables', target: 'apr-trayectorias-entregables', label: 'Los entregables', count: deliverables.length },
      { id: 'python', target: 'apr-trayectorias-python', label: 'El script de Python' },
      { id: 'limites', target: 'apr-trayectorias-limites', label: 'Límites que conviene conocer', count: limits.length },
    ]} />

    ${groups.map((g, i) => html`
      <${SubHead} key=${g.id} id=${`apr-trayectorias-${g.id}`} title=${g.title}>
        ${i === 0 ? html`<${FoldAll} keys=${trajKeys} ctx=${ctx} idPrefix="apr-trayectorias" what="todos" />` : null}
      <//>
      <${FoldList} key=${`${g.id}-lista`} items=${g.ids.map(trajItem)} ctx=${ctx} />`)}

    <${SubHead} id="apr-trayectorias-entregables" title="Los entregables" note="Los datos, el código que los reproduce y el informe que los explica.">
      <${FoldAll} keys=${deliverables.map((d) => d.key)} ctx=${ctx} idPrefix="apr-entregables" what="todos" />
    <//>
    <${FoldList} items=${deliverables} ctx=${ctx} />

    <${SubHead} id="apr-trayectorias-python" title="El script de Python" note="Cómo ejecutarlo, qué se puede cambiar y qué quiere decir que reproduce las cifras." />
    <div class="apr-sheet apr-pyguide">
      ${pyParts.map((p) => html`<div class=${`apr-py-part${ctx.flash === `py:${p.id}` ? ' apr-flash' : ''}`} key=${p.id} id=${domId(`py:${p.id}`)}>
        <h4>${p.title}</h4><${RichText} text=${PYTHON_GUIDE[p.id]} />
      </div>`)}
    </div>
    ${pySections.length ? html`
      <h4 class="apr-minor" id="apr-trayectorias-partes">Las partes del script, en el orden en que aparecen</h4>
      <${DefRows} items=${pySections} level=${5} flash=${ctx.flash} numbered />` : null}

    <${SubHead} id="apr-trayectorias-limites" title="Límites que conviene conocer"
      note="Lo que la simulación supone o deja fuera, tal como lo redacta el informe metodológico. El informe de cada proyecto incluye solo los que le afectan." />
    <${DefRows} items=${limits} flash=${ctx.flash} />`;
}

// ── 7 · Glosario ─────────────────────────────────────────────────────────────

const letterOf = (term) => {
  const c = normalize(term).trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
};

function termItem(g, ctx, withShort) {
  const aka = akaText(g);
  return {
    key: `glo:${g.id}`,
    title: g.term,
    sub: aka ? html`<span class="apr-aka">${aka}</span>` : null,
    summary: withShort ? null : html`<p class="apr-term-short">${g.short}</p>`,
    body: () => html`<${GlossaryBody} id=${g.id} ctx=${ctx} withShort=${withShort} />`,
  };
}

export function Glosario({ ctx, view, setView }) {
  const groups = useMemo(() => glossaryByGroup(), []);
  const letters = useMemo(() => {
    const map = new Map();
    for (const g of searchGlossary('')) {
      const l = letterOf(g.term);
      if (!map.has(l)) map.set(l, []);
      map.get(l).push(g);
    }
    return [...map.entries()].map(([letter, terms]) => ({ letter, terms }));
  }, []);
  const total = Object.keys(GLOSSARY).length;
  const openKeys = [...ctx.open].filter((k) => k.startsWith('glo:'));
  return html`
    <${SectionHead} id="apr-h-glosario" title="Glosario"
      lead=${`Los ${total} términos de la app, por temas o por orden alfabético. Cada definición enlaza con las relacionadas.`}>
      <div class="segmented" role="group" aria-label="Orden del glosario">
        <button type="button" id="apr-glosario-temas" aria-pressed=${String(view === 'temas')} onClick=${() => setView('temas')}>Por temas</button>
        <button type="button" id="apr-glosario-az" aria-pressed=${String(view === 'az')} onClick=${() => setView('az')}>A–Z</button>
      </div>
      <button type="button" class="btn small ghost" id="apr-glosario-plegar" disabled=${openKeys.length === 0}
        onClick=${() => ctx.setOpen(openKeys, false)}><${Icon} name="minus" size=${13} />Plegar todo</button>
    <//>
    ${view === 'az' ? html`
      <nav class="apr-letters" aria-label="Letras">
        ${letters.map((l) => html`<button type="button" key=${l.letter} id=${`apr-letra-ir-${l.letter === '#' ? 'num' : l.letter}`}
          onClick=${() => scrollToId(`apr-letra-${l.letter === '#' ? 'num' : l.letter}`)}>${l.letter}</button>`)}
      </nav>
      ${letters.map((l) => html`<section class="apr-letter" key=${l.letter} id=${`apr-letra-${l.letter === '#' ? 'num' : l.letter}`}>
        <h3 class="apr-letter-h">${l.letter}</h3>
        <div class="apr-az">
          ${l.terms.map((g) => {
            const it = termItem(g, ctx, true);
            return html`<${Fold} key=${it.key} id=${domId(it.key)} variant="az" level=${4} open=${ctx.open.has(it.key)}
              onToggle=${() => ctx.toggle(it.key)} flash=${ctx.flash === it.key} title=${it.title}>${it.body()}<//>`;
          })}
        </div>
      </section>`)}` : html`
      <${Jumps} label="Temas del glosario" idPrefix="apr-glosario-ir"
        items=${groups.map((g) => ({ id: g.group, target: `apr-glosario-${g.group}`, label: g.label, count: g.terms.length }))} />
      ${groups.map((g) => html`
        <${SubHead} key=${g.group} id=${`apr-glosario-${g.group}`} title=${GROUP_LABELS[g.group] || g.label} note=${`${g.terms.length} términos`} />
        <${FoldList} key=${`${g.group}-lista`} items=${g.terms.map((t) => termItem(t, ctx, false))} ctx=${ctx} />`)}`}`;
}
