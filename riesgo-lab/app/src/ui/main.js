// Arranque y armazón de la aplicación: barra superior, raíl de pasos, pantalla activa,
// asistente, glosario y avisos.

import { html, render, useEffect, useState } from '../../vendor/htm-preact.js';
import { getState, navigate, ROUTES, scenarioKey, setUi, useStore, variableKey } from './store.js';
import { initPlatform, insideClaude } from './platform.js';
import { initStorage, lastProjectId, openProject } from './storage.js';
import { Button, GlossaryPopover, Icon, Toasts, toast } from './components.js';
import { Assistant } from './assistant.js';
import Inicio from './screens/inicio.js';
import Variables from './screens/variables.js';
import Variable from './screens/variable.js';
import Dependencia from './screens/dependencia.js';
import Simulacion from './screens/simulacion.js';
import Funciones from './screens/funciones.js';
import Resultados from './screens/resultados.js';
import Informe from './screens/informe.js';
import Aprender from './screens/aprender.js';

const SCREENS = {
  inicio: Inicio, variables: Variables, variable: Variable, dependencia: Dependencia, simulacion: Simulacion,
  funciones: Funciones, resultados: Resultados, informe: Informe, aprender: Aprender,
};

const STEPS_NAV = [
  { route: 'variables', step: 1, label: 'Variables', also: ['variable'] },
  { route: 'dependencia', step: 2, label: 'Dependencia' },
  { route: 'simulacion', step: 3, label: 'Simulación' },
  { route: 'funciones', step: 4, label: 'Funciones objetivo' },
  { route: 'resultados', step: 5, label: 'Resultados' },
];

// ── Tema ─────────────────────────────────────────────────────────────────────

function readTheme() {
  try { return localStorage.getItem('riesgo-lab:tema') || 'auto'; } catch { return 'auto'; }
}

function applyTheme(theme) {
  const root = document.documentElement;
  // La plataforma puede fijar data-theme; solo lo tocamos si el usuario elige uno aquí.
  if (theme === 'auto') {
    if (root.dataset.themeSetByApp) { root.removeAttribute('data-theme'); delete root.dataset.themeSetByApp; }
  } else {
    root.setAttribute('data-theme', theme);
    root.dataset.themeSetByApp = '1';
  }
  try { localStorage.setItem('riesgo-lab:tema', theme); } catch { /* da igual */ }
}

function ThemeButton() {
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => { applyTheme(theme); }, [theme]);
  const next = { auto: 'dark', dark: 'light', light: 'auto' }[theme];
  const label = { auto: 'Tema: automático', dark: 'Tema: oscuro', light: 'Tema: claro' }[theme];
  const icon = theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'gear';
  return html`<${Button} variant="ghost" icon=${icon} title=${`${label}. Pulsa para cambiar.`} onClick=${() => setTheme(next)} />`;
}

// ── Progreso del flujo ───────────────────────────────────────────────────────

function useProgress() {
  return useStore((s) => {
    const p = s.project;
    if (!p) return { variables: false, dependencia: false, simulacion: false, funciones: false, resultados: false };
    const stoch = p.variables.filter((v) => v.kind !== 'deterministic');
    const modelled = p.variables.length > 0 && p.variables.every((v) => v.model && (v.kind !== 'historical' || v.fit));
    const fresh = !!s.runtime.scenario && s.runtime.scenario.key === scenarioKey(p);
    return {
      variables: modelled,
      dependencia: stoch.length < 2 || p.dependence.manual || !!p.dependence.estimated || p.dependence.mode === 'independent',
      simulacion: fresh,
      funciones: p.functions.length > 0,
      resultados: fresh && p.functions.length > 0,
    };
  });
}

// ── Armazón ──────────────────────────────────────────────────────────────────

function saveLabel(saveState, storage) {
  if (saveState === 'saving' || saveState === 'dirty') return 'Guardando…';
  if (saveState === 'error') return 'No se ha podido guardar';
  if (saveState === 'saved') return storage === 'db' ? 'Guardado' : 'Guardado en este dispositivo';
  return '';
}

function TopBar() {
  const { name, saveState, storage, claude } = useStore((s) => ({
    name: s.project ? s.project.name : null, saveState: s.saveState, storage: s.caps.storage, claude: s.caps.claude,
  }));
  return html`<header class="topbar">
    <a class="brand" href="#inicio" onClick=${(e) => { e.preventDefault(); navigate('inicio'); }}>
      <span class="brand-mark" aria-hidden="true">σ√t</span><span class="hide-narrow">Laboratorio de riesgo</span>
    </a>
    ${name ? html`<div class="topbar-project"><span class="faint">/</span><span class="name" title=${name}>${name}</span></div>` : null}
    <span class="topbar-spacer" />
    <span class="save-state hide-narrow" role="status">${saveLabel(saveState, storage)}</span>
    <${ThemeButton} />
    ${claude === false ? null : html`<${Button} variant="claude" small icon="spark"
      onClick=${() => setUi({ assistantOpen: !getState().ui.assistantOpen })}>Claude<//>`}
  </header>`;
}

function Rail() {
  const { route, hasProject } = useStore((s) => ({ route: s.ui.route, hasProject: !!s.project }));
  const progress = useProgress();
  const go = (r) => (e) => {
    e.preventDefault();
    if (!hasProject && r !== 'inicio' && r !== 'aprender') { toast('Abre o crea un proyecto para empezar.'); navigate('inicio'); return; }
    navigate(r);
  };
  const item = (r, label, step, icon, also = []) => html`<a class="rail-item" href=${`#${r}`}
    aria-current=${route === r || also.includes(route) ? 'page' : null} onClick=${go(r)}>
    ${step ? html`<span class="rail-step">${step}</span>` : html`<${Icon} name=${icon} />`}
    <span>${label}</span>
    ${step && progress[r] ? html`<span class="done" title="Hecho"><${Icon} name="check" size=${14} /></span>` : null}
  </a>`;
  return html`<nav class="rail" aria-label="Pasos del laboratorio">
    ${item('inicio', 'Inicio', null, 'home')}
    <div class="rail-label">Flujo de trabajo</div>
    ${STEPS_NAV.map((s) => item(s.route, s.label, s.step, null, s.also || []))}
    <div class="rail-label">Apoyo</div>
    ${item('informe', 'Informe', null, 'doc')}
    ${item('aprender', 'Aprender', null, 'book')}
    <div class="rail-foot">Cada paso explica qué haces, por qué y cómo leer el resultado.</div>
  </nav>`;
}

function App() {
  const { ready, route, hasProject, assistantOpen } = useStore((s) => ({
    ready: s.ready, route: s.ui.route, hasProject: !!s.project, assistantOpen: s.ui.assistantOpen,
  }));
  useEffect(() => {
    const onHash = () => {
      const r = (location.hash || '').replace(/^#/, '');
      if (ROUTES.includes(r) && r !== getState().ui.route) setUi({ route: r });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const needsProject = !['inicio', 'aprender'].includes(route);
  const Active = (!hasProject && needsProject) ? Inicio : (SCREENS[route] || Inicio);
  return html`<div class="shell">
    <${TopBar} />
    <${Rail} />
    <main class="main" id="contenido">
      ${ready ? html`<${Active} />` : html`<div class="screen"><p class="muted">Cargando tus proyectos…</p></div>`}
    </main>
    ${assistantOpen ? html`<${Assistant} />` : null}
    <${GlossaryPopover} />
    <${Toasts} />
  </div>`;
}

async function boot() {
  applyTheme(readTheme());
  const initial = (location.hash || '').replace(/^#/, '');
  if (ROUTES.includes(initial)) setUi({ route: initial });
  initPlatform();
  render(html`<${App} />`, document.getElementById('app'));
  try {
    await initStorage();
    const last = lastProjectId();
    if (last && getState().projects.some((p) => p.id === last)) {
      await openProject(last).catch((e) => console.warn('No se pudo reabrir el último proyecto', e));
    }
  } catch (e) {
    console.error(e);
    toast('No se ha podido acceder al almacenamiento. Lo que hagas no se guardará.', 'critical');
  }
  if (typeof window !== 'undefined') window.__riesgoLab = { getState, navigate, insideClaude };
}

boot();

export { variableKey };
