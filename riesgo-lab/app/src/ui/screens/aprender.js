// Pantalla Aprender: la biblioteca que hay detrás del tutor. Reúne lo que la app explica a
// trozos en cada paso (decisiones del modelo, modelos clásicos, contrastes, dependencia,
// trayectorias, entregables y glosario), con un buscador de todo y un cajetín para Claude.
// Funciona con o sin proyecto abierto.
//
//   aprender/partes.js      mapa de secciones y claves, y piezas comunes (ficha plegable, fórmula…)
//   aprender/fichas.js      el cuerpo de cada tipo de contenido
//   aprender/secciones.js   las siete secciones
//   aprender/buscar.js      índice de búsqueda y resultados
//
// Todo el estado es del componente: la sección elegida, la búsqueda y qué fichas están
// abiertas. Cada elemento tiene una clave estable («glo:garch», «tst:adf»…) de la que sale
// su id en el DOM; `goTo(clave)` cambia de sección, abre la ficha y la lleva a la vista.

import { html, useCallback, useEffect, useMemo, useRef, useState } from '../../../vendor/htm-preact.js';
import { PRESETS } from '../../content/index.js';
import { useStore } from '../store.js';
import { AiBox } from '../assistant.js';
import { Icon, Screen } from '../components.js';
import { SearchResults } from './aprender/buscar.js';
import { depNoteIds, titleOfKey } from './aprender/fichas.js';
import { domId, foldKeyOf, scrollToId, SearchIcon, SECTIONS, tabOfKey } from './aprender/partes.js';
import {
  blockIds, Clasicos, Contrastes, Decisiones, Dependencia, Empezar, Glosario, testGroups, Trayectorias,
} from './aprender/secciones.js';

const SECTION_VIEWS = {
  empezar: Empezar, decisiones: Decisiones, clasicos: Clasicos, contrastes: Contrastes,
  dependencia: Dependencia, trayectorias: Trayectorias, glosario: Glosario,
};

const SEARCH_EXAMPLES = ['garch', 'cópula', 'semivida', 'raíz del tiempo'];

const AI_PRESETS = [
  'Explícame GARCH con un ejemplo de precios de gas.',
  '¿Qué es una cópula y para qué la necesito?',
  '¿Por qué no vale la regla de la raíz del tiempo con reversión a la media?',
];

const SEARCH_DELAY = 180;

/** Al llegar, la primera ficha de cada sección está abierta para enseñar qué hay dentro. */
function initialOpen() {
  const open = new Set();
  const block = blockIds()[0];
  if (block) open.add(`blk:${block}`);
  const preset = Object.keys(PRESETS)[0];
  if (preset) open.add(`pre:${preset}`);
  const tests = testGroups()[0];
  if (tests && tests.ids[0]) open.add(`tst:${tests.ids[0]}`);
  const note = depNoteIds()[0];
  if (note) open.add(`dep:nota:${note}`);
  return open;
}

/** Pestañas de sección: una sola parada de tabulador y flechas para moverse entre ellas. */
function TabBar({ tab, onSelect }) {
  const ref = useRef(null);
  useEffect(() => {
    // En pantallas estrechas la barra se desplaza: la pestaña elegida queda a la vista.
    const bar = ref.current;
    const el = bar && bar.querySelector('[aria-selected="true"]');
    if (!bar || !el) return;
    const left = el.offsetLeft - (bar.clientWidth - el.offsetWidth) / 2;
    bar.scrollLeft = Math.max(0, left);
  }, [tab]);
  const onKey = (e) => {
    const i = SECTIONS.findIndex((s) => s.id === tab);
    let j = -1;
    if (e.key === 'ArrowRight') j = (i + 1) % SECTIONS.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + SECTIONS.length) % SECTIONS.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = SECTIONS.length - 1;
    if (j < 0) return;
    e.preventDefault();
    onSelect(SECTIONS[j].id);
    const next = ref.current && ref.current.querySelector(`#apr-tab-${SECTIONS[j].id}`);
    if (next) next.focus();
  };
  return html`<div class="apr-tabs">
    <div class="tabs" role="tablist" aria-label="Secciones de la biblioteca" ref=${ref} onKeyDown=${onKey}>
      ${SECTIONS.map((s) => html`<button type="button" class="tab" role="tab" key=${s.id} id=${`apr-tab-${s.id}`}
        aria-selected=${String(s.id === tab)} aria-controls="apr-panel" aria-label=${s.title !== s.label ? s.title : null}
        title=${s.title !== s.label ? s.title : null} tabindex=${s.id === tab ? 0 : -1} onClick=${() => onSelect(s.id)}>${s.label}</button>`)}
    </div>
  </div>`;
}

export default function Aprender() {
  const { hasProject, claude } = useStore((s) => ({ hasProject: !!s.project, claude: s.caps.claude }));
  const [tab, setTab] = useState('empezar');
  const [text, setText] = useState('');        // lo que hay escrito en el buscador
  const [query, setQuery] = useState('');      // lo que se busca (con retardo)
  const [open, setOpenState] = useState(initialOpen);
  const [target, setTarget] = useState(null);  // { key, n }: elemento al que hay que ir
  const [flash, setFlash] = useState(null);
  const [glossaryView, setGlossaryView] = useState('temas');
  const [aiOpen, setAiOpen] = useState(false); // en móvil el cajetín de Claude va plegado
  const inputRef = useRef(null);
  const sentinelRef = useRef(null);

  useEffect(() => {
    const v = text.trim();
    if (!v) { setQuery(''); return undefined; }
    const id = setTimeout(() => setQuery(v), SEARCH_DELAY);
    return () => clearTimeout(id);
  }, [text]);

  const toggle = useCallback((key) => setOpenState((cur) => {
    const next = new Set(cur);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  }), []);
  const setOpen = useCallback((keys, value) => setOpenState((cur) => {
    const next = new Set(cur);
    for (const k of keys) { if (value) next.add(k); else next.delete(k); }
    return next;
  }), []);
  const clearSearch = useCallback(() => { setText(''); setQuery(''); }, []);
  const goTo = useCallback((key) => {
    setText('');
    setQuery('');
    setTab(tabOfKey(key));
    setOpenState((cur) => (cur.has(foldKeyOf(key)) ? cur : new Set(cur).add(foldKeyOf(key))));
    setTarget({ key, n: Math.random() });
  }, []);
  const openTerm = useCallback((id) => goTo(`glo:${id}`), [goTo]);

  // Ir a un elemento: cuando ya está pintado (su sección, su ficha abierta), se lleva a la
  // vista, recibe el foco y se marca un momento.
  useEffect(() => {
    if (!target) return undefined;
    const raf = requestAnimationFrame(() => scrollToId(domId(target.key), { focus: true }));
    setFlash(target.key);
    const id = setTimeout(() => setFlash(null), 2200);
    return () => { cancelAnimationFrame(raf); clearTimeout(id); };
  }, [target]);

  const selectTab = (id) => {
    setTab(id);
    // Si la barra de pestañas estaba pegada arriba, la sección nueva empieza desde su principio.
    const main = document.querySelector('.main');
    const mark = sentinelRef.current;
    if (main && mark && mark.getBoundingClientRect().top < main.getBoundingClientRect().top) {
      mark.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  };

  const ctx = useMemo(
    () => ({ open, toggle, setOpen, goTo, openTerm, clearSearch, flash, hasProject }),
    [open, toggle, setOpen, goTo, openTerm, clearSearch, flash, hasProject],
  );

  // Lo que Claude sabe de dónde está el lector cuando le pregunta desde aquí.
  const aiContext = () => {
    const section = SECTIONS.find((s) => s.id === tab);
    const reading = [...open].filter((k) => tabOfKey(k) === tab).map(titleOfKey).filter(Boolean).slice(0, 8);
    return [
      `El usuario está en la biblioteca «Aprender»${query ? `, buscando «${query}»` : `, sección «${section ? section.title : tab}»`}.`,
      reading.length && !query ? `Fichas que tiene abiertas: ${reading.join('; ')}.` : '',
    ].filter(Boolean).join(' ');
  };

  const Section = SECTION_VIEWS[tab] || Empezar;
  const searching = query.length > 0;

  return html`<${Screen} stepId="aprender" title="Aprender" noNotebook>
    <div class=${`apr${claude === false ? ' apr-sin-ia' : ''}`}>
      <div class="apr-ask">
        <form class="apr-search" role="search" aria-label="Buscar en la biblioteca" onSubmit=${(e) => { e.preventDefault(); setQuery(text.trim()); }}>
          <label class="apr-search-label" for="apr-buscar">Busca en toda la biblioteca</label>
          <div class="apr-search-box">
            <${SearchIcon} size=${18} />
            <input id="apr-buscar" ref=${inputRef} class="input" type="search" value=${text}
              placeholder="Un término, un modelo, un contraste, una pregunta…" autocomplete="off" autocapitalize="off"
              spellcheck=${false} enterkeyhint="search" aria-controls=${searching ? 'apr-resultados' : null}
              onInput=${(e) => setText(e.target.value)}
              onKeyDown=${(e) => { if (e.key === 'Escape' && text) { e.preventDefault(); clearSearch(); } }} />
            ${text ? html`<button type="button" class="btn small ghost icon" id="apr-buscar-limpiar" title="Borrar la búsqueda"
              aria-label="Borrar la búsqueda" onClick=${() => { clearSearch(); if (inputRef.current) inputRef.current.focus(); }}><${Icon} name="x" /></button>` : null}
          </div>
          <div class="apr-search-hint">
            <span>Prueba con</span>
            ${SEARCH_EXAMPLES.map((ex, i) => html`<button type="button" class="chip" key=${ex} id=${`apr-ejemplo-${i + 1}`}
              onClick=${() => { setText(ex); setQuery(ex); }}>${ex}</button>`)}
          </div>
          <p class="apr-search-scope">Busca a la vez en el glosario, las decisiones y sus opciones, los modelos clásicos, los contrastes, la dependencia, las trayectorias, los entregables y las preguntas frecuentes. No distingue tildes ni mayúsculas.</p>
        </form>
        <div class="apr-ia" data-open=${String(aiOpen)}>
          ${claude === false ? null : html`<button type="button" class="btn apr-ia-toggle" id="apr-ia-abrir" aria-expanded=${String(aiOpen)}
            aria-controls="apr-ia-cuerpo" onClick=${() => setAiOpen(!aiOpen)}>
            <${Icon} name="spark" /><span class="grow">Pregúntale a Claude</span><${Icon} name=${aiOpen ? 'minus' : 'plus'} /></button>`}
          <div class="apr-ia-body" id="apr-ia-cuerpo">
            <${AiBox} id="ia-aprender" title="Pregúntale a Claude" presets=${AI_PRESETS}
              hint="Para lo que no encuentres aquí o lo que quieras ver aplicado a tus datos." extra=${aiContext} />
          </div>
        </div>
      </div>
      ${searching ? html`<${SearchResults} query=${query} ctx=${ctx} />` : html`<div class="apr-library">
        <div class="apr-sentinel" ref=${sentinelRef} aria-hidden="true" />
        <${TabBar} tab=${tab} onSelect=${selectTab} />
        <section class="apr-panel" role="tabpanel" id="apr-panel" aria-labelledby=${`apr-tab-${tab}`} data-section=${tab}>
          <${Section} ctx=${ctx} view=${glossaryView} setView=${setGlossaryView} />
        </section>
      </div>`}
    </div>
  <//>`;
}
