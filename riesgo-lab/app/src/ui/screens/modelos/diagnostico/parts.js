// Piezas propias de la pestaña Diagnóstico: la sección plegable (pregunta → gráficos →
// veredictos → qué implica), el cuadro 2×2 de ADF y KPSS y los ayudantes que convierten un
// contraste del motor en un <Verdict> con su «Cómo leerlo».

import { html, useEffect, useState } from '../../../../../vendor/htm-preact.js';
import { BLOCKS, TESTS } from '../../../../content/index.js';
import { setUi } from '../../../store.js';
import { Button, Icon, Pill, RichText, Verdict } from '../../../components.js';
import { auto } from '../../../fmt.js';
import { pText, testOk } from './read.js';

/** Nombre visible de cada bloque del modelo (el mismo que usa la pestaña Modelo). */
export const BLOCK_LABELS = {
  transform: BLOCKS?.transform?.title || 'Transformación',
  seasonality: BLOCKS?.seasonality?.title || 'Estacionalidad',
  mean: BLOCKS?.mean?.title || 'Media',
  vol: BLOCKS?.vol?.title || 'Volatilidad',
  dist: BLOCKS?.dist?.title || 'Innovaciones',
  jumps: BLOCKS?.jumps?.title || 'Saltos',
  drift: BLOCKS?.drift?.title || 'Senda central',
};

/**
 * Abre la pestaña Modelo. Si se indica un bloque, intenta además dejar a la vista su
 * decisión (la pestaña Modelo las rotula `#decision-<bloque>`); si aún no existe —por
 * ejemplo, porque la variable todavía no tiene modelo—, se queda al principio de la pestaña.
 * `modelFocus` guarda la pista por si la pestaña Modelo quiere usarla.
 */
export function goModel(block) {
  setUi({ variableTab: 'modelo', modelFocus: block || null });
  if (typeof document === 'undefined') return;
  const main = document.querySelector('.main');
  if (main) main.scrollTop = 0;
  if (!block) return;
  let tries = 0;
  const seek = () => {
    const el = document.getElementById(`decision-${block}`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      try { el.focus({ preventScroll: true }); } catch { /* sin foco */ }
    } else if (++tries < 12) setTimeout(seek, 100);
  };
  setTimeout(seek, 60);
}

const NEUTRAL_ICON = 'minus';
const iconFor = (tone) => (tone === 'neutral' ? NEUTRAL_ICON : undefined);

/** Contenido de una píldora neutra dentro de <Verdict>: raya + texto (siempre icono + texto). */
export const dash = (text) => [html`<${Icon} name=${NEUTRAL_ICON} size=${12} />`, text];

/** Contenido de la píldora de un veredicto según su tono. */
export const pillFor = (tone, text) => (tone === 'neutral' && text ? dash(text) : text);

/** Píldora de un hallazgo: siempre icono + texto. */
export function FindingPill({ finding }) {
  if (!finding) return null;
  return html`<${Pill} tone=${finding.tone} icon=${iconFor(finding.tone)}>${finding.pill}<//>`;
}

// ── Sección plegable ─────────────────────────────────────────────────────────

/**
 * Una pregunta del diagnóstico. El cuerpo (`render`) solo se construye con la sección
 * abierta: los gráficos de las secciones plegadas no existen hasta que se despliegan.
 */
export function Section({ id, n, title, block, finding, open, onToggle, render }) {
  return html`<section class=${`card dg-sec${open ? ' open' : ''}`} id=${`diag-${id}`} data-open=${String(!!open)}>
    <h3 class="dg-sec-h">
      <button type="button" class="dg-sec-head" id=${`diag-toggle-${id}`} aria-expanded=${String(!!open)}
        aria-controls=${open ? `diag-body-${id}` : null} onClick=${onToggle}>
        <span class="dg-sec-num" aria-hidden="true">${n}</span>
        <span class="dg-sec-titles">
          <span class="dg-sec-title">${title}</span>
          <span class="dg-sec-block">decide: ${BLOCK_LABELS[block] || block}</span>
        </span>
        <span class="dg-sec-pill"><${FindingPill} finding=${finding} /></span>
        <span class="dg-sec-chev"><${Icon} name=${open ? 'chevronDown' : 'chevronRight'} /></span>
      </button>
    </h3>
    ${open ? html`<div class="dg-sec-body" id=${`diag-body-${id}`}>${render()}</div>` : null}
  </section>`;
}

/** Subtítulo dentro de una sección: «Lo que se ve», «Lo que dicen los contrastes»… */
export function Step({ kicker, children }) {
  return html`<div class="dg-step"><span class="dg-step-kicker">${kicker}</span>${children ? html`<span class="dg-step-text">${children}</span>` : null}</div>`;
}

/** Pareja de gráficos: lado a lado si caben, apilados en pantallas estrechas. */
export function Charts({ children, single }) {
  return html`<div class=${`dg-charts${single ? ' single' : ''}`}>${children}</div>`;
}

/**
 * «Qué implica para el modelo»: el bloque que alimenta esta pregunta, lo que propone el
 * consejero para él y el botón que lleva a decidirlo.
 */
export function Implies({ sectionId, block, text, step, extra }) {
  return html`<aside class="dg-implies" aria-label="Qué implica para el modelo">
    <div class="dg-implies-head">
      <span class="recommend-tag">Qué implica para el modelo</span>
      <span class="dg-implies-block">bloque: <strong>${BLOCK_LABELS[block] || block}</strong></span>
    </div>
    <${RichText} text=${text} />
    ${extra || null}
    ${step ? html`<p class="dg-implies-step"><span class="muted">El consejero propone:</span> <mark>${step.label}</mark></p>
      ${step.why ? html`<p class="dg-implies-why">${step.why}</p>` : null}` : null}
    <div class="row tight">
      <${Button} small icon="chevronRight" id=${`diag-ver-${sectionId}`} onClick=${() => goModel(block)}>Ver esa decisión<//>
    </div>
  </aside>`;
}

// ── De contraste a veredicto ─────────────────────────────────────────────────

/**
 * Texto de «Cómo leerlo» de una ficha de TESTS: la hipótesis de partida, la lectura que
 * corresponde al resultado (rechaza / no rechaza), cuándo engaña y qué se calcula.
 * rejected: true | false | null (null = se muestran las dos lecturas).
 */
export function howToRead(id, rejected = null, { before, after, caveat } = {}) {
  const T = TESTS?.[id];
  const parts = [];
  if (before) parts.push(before);
  if (T) {
    if (T.h0) parts.push(`**${/^No es un contraste/.test(T.h0) ? 'Referencia' : 'Hipótesis de partida (H0)'}.** ${T.h0}`);
    if (rejected === true && T.read?.reject) parts.push(`**Lo que ha salido.** ${T.read.reject}`);
    else if (rejected === false && T.read?.keep) parts.push(`**Lo que ha salido.** ${T.read.keep}`);
    else if (T.read) {
      if (T.read.reject) parts.push(`**Si se aparta de la referencia.** ${T.read.reject}`);
      if (T.read.keep) parts.push(`**Si no.** ${T.read.keep}`);
    }
    if (after) parts.push(after);
    const cv = caveat === undefined ? T.caveat : caveat;
    if (cv) parts.push(`**Cuándo engaña.** ${cv}`);
    if (T.statistic) parts.push(`**Qué se calcula.** ${T.statistic}`);
    if (T.formula) parts.push(`$$${T.formula}$$`);
  } else if (after) parts.push(after);
  return parts.join('\n\n');
}

/** Línea de medida de un contraste: «H0 rechazada al 5 % · estadístico −1,611 · p-valor 0,478 · …». */
export function testMeta(test, { statName = 'estadístico', extra = [] } = {}) {
  if (!testOk(test)) return null;
  const bits = [
    test.reject ? 'H0 rechazada al 5 %' : 'H0 no rechazada al 5 %',
    `${statName} ${auto(test.stat, 4)}`,
    `p-valor ${pText(test)}`,
    ...extra.filter(Boolean),
  ];
  return bits.join(' · ');
}

/** Veredicto silencioso para lo que el motor no ha podido calcular. */
export function Missing({ question, test, term, why }) {
  const reason = why || test?.error || 'Faltan datos o la serie no tiene variación suficiente.';
  return html`<${Verdict} question=${question} term=${term} tone="neutral"
    verdict=${dash('no se ha podido calcular')}
    answer=${html`<span class="muted">${reason}</span>`} />`;
}

/**
 * Veredicto de un contraste con ficha en TESTS.
 * props: id (clave de TESTS), test (resultado del motor), question?, yes / no ({ answer, pill })
 * según rechace o no H0, meta? (si falta se monta con testMeta), metaExtra, term, readBefore, readAfter.
 */
export function TestVerdict({ id, test, question, yes, no, meta, metaExtra, statName, term, readBefore, readAfter }) {
  const T = TESTS?.[id] || {};
  const q = question || T.question || T.name || id;
  if (!testOk(test)) return html`<${Missing} question=${q} test=${test} term=${term} />`;
  const hit = test.reject === true;
  const side = hit ? yes : no;
  const tone = side.tone || (hit ? 'info' : 'neutral');
  return html`<${Verdict} question=${q} term=${term} tone=${tone} verdict=${pillFor(tone, side.pill)}
    answer=${side.answer} meta=${meta || testMeta(test, { statName, extra: metaExtra })}
    more=${howToRead(id, hit, { before: readBefore, after: readAfter })} />`;
}

/** Veredicto descriptivo (no es un contraste): se dan las dos lecturas de la ficha. */
export function PlainVerdict({ id, question, answer, pill, tone = 'neutral', meta, term, rejected = null, readAfter, caveat }) {
  const T = TESTS?.[id] || {};
  return html`<${Verdict} question=${question || T.question || T.name || id} term=${term} tone=${tone} verdict=${pillFor(tone, pill)}
    answer=${answer} meta=${meta} more=${howToRead(id, rejected, { after: readAfter, caveat })} />`;
}

// ── ADF × KPSS ───────────────────────────────────────────────────────────────

const CROSS = {
  yes: { title: 'Coinciden: vuelve a un nivel', text: 'Reversión a la media.' },
  both: { title: 'Se contradicen', text: 'Los datos no deciden. Suele haber un nivel que cambia o una estacionalidad sin descontar.' },
  none: { title: 'Ninguno ve nada', text: 'Los datos no deciden. Muestra poco informativa, normalmente por corta.' },
  no: { title: 'Coinciden: vaga sin ancla', text: 'Paseo aleatorio.' },
};

/**
 * Cuadro de doble entrada con las cuatro combinaciones posibles de los dos contrastes y la
 * casilla de esta serie marcada. `cross`: 'yes' | 'both' | 'none' | 'no' | null.
 */
export function CrossTable({ cross }) {
  const cell = (key) => html`<td class=${cross === key ? 'on' : ''} aria-current=${cross === key ? 'true' : null} data-cell=${key}>
    ${cross === key ? html`<span class="dg-cross-here">tu serie</span>` : null}
    <strong>${CROSS[key].title}</strong><span>${CROSS[key].text}</span>
  </td>`;
  return html`<div class="dg-cross-wrap">
    <table class="dg-cross" id="diag-cruce">
      <caption class="sr-only">Lectura conjunta de ADF y KPSS: las cuatro combinaciones posibles</caption>
      <thead><tr>
        <td class="dg-cross-corner"></td>
        <th scope="col"><b>KPSS no rechaza</b><small>sigue en pie «es estacionaria»</small></th>
        <th scope="col"><b>KPSS rechaza</b><small>evidencia contra «es estacionaria»</small></th>
      </tr></thead>
      <tbody>
        <tr><th scope="row"><b>ADF rechaza</b><small>evidencia contra «vaga sin ancla»</small></th>${cell('yes')}${cell('both')}</tr>
        <tr><th scope="row"><b>ADF no rechaza</b><small>sigue en pie «vaga sin ancla»</small></th>${cell('none')}${cell('no')}</tr>
      </tbody>
    </table>
  </div>`;
}

/** Tarjeta de un contraste con su hipótesis de partida bien a la vista. */
export function Hypothesis({ name, h0, ifReject, children }) {
  return html`<div class="dg-h0">
    <div class="dg-h0-name">${name}</div>
    <div class="dg-h0-start"><span class="dg-h0-label">Parte de suponer (H0)</span><span class="dg-h0-text">«${h0}»</span></div>
    <div class="dg-h0-if"><${Icon} name="chevronRight" size=${12} /> Rechazarla es evidencia de que ${ifReject}</div>
    ${children}
  </div>`;
}

// ── Montaje escalonado de gráficos ───────────────────────────────────────────

const queue = [];
let pumping = false;
function pump() {
  const job = queue.shift();
  if (!job) { pumping = false; return; }
  try { job(); } catch { /* el componente ya no existe */ }
  schedule();
}
function schedule() {
  pumping = true;
  // Un gráfico por turno del bucle de eventos: el navegador pinta y atiende clics entre uno y otro.
  setTimeout(pump, 0);
}

/**
 * Monta su contenido en un turno posterior, de uno en uno. Con una serie de decenas de miles
 * de puntos, abrir todas las secciones a la vez no bloquea la pestaña: los gráficos van
 * apareciendo y, mientras, se ve un hueco de su mismo tamaño.
 */
export function Deferred({ height = 300, children }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    queue.push(() => { if (alive) setReady(true); });
    if (!pumping) schedule();
    return () => { alive = false; };
  }, []);
  if (ready) return children;
  return html`<div class="dg-skel" style=${`height:${height}px`} role="status" aria-label="Dibujando el gráfico…"></div>`;
}
