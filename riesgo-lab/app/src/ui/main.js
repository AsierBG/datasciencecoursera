// Arranque y armazón de la aplicación: barra superior, raíl de pasos, pantalla activa,
// asistente, glosario y avisos.

import { html, render, useEffect, useState } from '../../vendor/htm-preact.js';
import { getState, navigate, ROUTES, setUi, useStore } from './store.js';
import { projectProgress } from './progress.js';
import { initPlatform, insideClaude } from './platform.js';
import { initStorage, lastProjectId, openProject } from './storage.js';
import { Button, GlossaryPopover, Icon, Toasts, toast } from './components.js';
import { Assistant } from './assistant.js';
import Inicio from './screens/inicio.js';
import Datos from './screens/datos.js';
import Modelos from './screens/modelos.js';
import Dependencia from './screens/dependencia.js';
import Trayectorias from './screens/trayectorias.js';
import Entregables from './screens/entregables.js';
import Aprender from './screens/aprender.js';
import Manual from './screens/manual.js';

const SCREENS = {
  inicio: Inicio, datos: Datos, modelos: Modelos, dependencia: Dependencia,
  trayectorias: Trayectorias, entregables: Entregables, aprender: Aprender, manual: Manual,
};

export const STEPS_NAV = [
  { route: 'datos', step: 1, label: 'Datos' },
  { route: 'modelos', step: 2, label: 'Modelos' },
  { route: 'dependencia', step: 3, label: 'Dependencia' },
  { route: 'trayectorias', step: 4, label: 'Trayectorias' },
  { route: 'entregables', step: 5, label: 'Entregables' },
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
  return useStore(projectProgress);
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
      <span class="brand-mark" aria-hidden="true">σ√t</span><span class="hide-narrow">Laboratorio de trayectorias</span>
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
    if (!hasProject && !['inicio', 'aprender', 'manual'].includes(r)) { toast('Abre o crea un proyecto para empezar.'); navigate('inicio'); return; }
    // Desde el carril, el manual se abre por el principio (y no por el último apartado consultado).
    navigate(r, r === 'manual' ? { manualSection: '' } : {});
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
    ${STEPS_NAV.map((s) => item(s.route, s.label, s.step, null))}
    <div class="rail-label">Apoyo</div>
    ${item('aprender', 'Aprender', null, 'book')}
    ${item('manual', 'Manual', null, 'manual')}
    <div class="rail-foot">Cada paso explica qué decides, por qué y cómo leer el resultado.</div>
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
  const needsProject = !['inicio', 'aprender', 'manual'].includes(route);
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

/** Lo que conviene recordar si la página se recarga por una versión nueva. */
function hotSnapshot() {
  const s = getState();
  return { route: s.ui.route, variableId: s.ui.variableId, variableTab: s.ui.variableTab, projectId: s.project ? s.project.id : null };
}

async function boot(saved = {}) {
  applyTheme(readTheme());
  const initial = (location.hash || '').replace(/^#/, '');
  if (ROUTES.includes(initial)) setUi({ route: initial });
  initPlatform();
  const root = document.getElementById('app');
  root.textContent = '';
  render(html`<${App} />`, root);
  try {
    await initStorage();
    const last = (saved && saved.projectId) || lastProjectId();
    if (last && getState().projects.some((p) => p.id === last)) {
      await openProject(last).catch((e) => console.warn('No se pudo reabrir el último proyecto', e));
    }
    if (saved && saved.route && ROUTES.includes(saved.route) && getState().project) {
      const hasVar = getState().project.variables.some((v) => v.id === saved.variableId);
      navigate(saved.route, hasVar ? { variableId: saved.variableId, variableTab: saved.variableTab || 'diagnostico' } : {});
    }
  } catch (e) {
    console.error(e);
    toast('No se ha podido acceder al almacenamiento. Lo que hagas no se guardará.', 'critical');
  }
  if (typeof window !== 'undefined') window.__riesgoLab = { getState, navigate, insideClaude };
}

// Si la plataforma recarga la página al publicarse una versión nueva, se vuelve a la misma
// pantalla, proyecto y variable (los datos del proyecto ya se guardan solos).
const hot = typeof window !== 'undefined' && window.claude ? window.claude.hot : null;
if (hot && typeof hot.snapshot === 'function') hot.snapshot(hotSnapshot);
if (hot && typeof hot.ready === 'function') hot.ready((data) => boot(data || {}));
else boot((hot && hot.data) || {});
