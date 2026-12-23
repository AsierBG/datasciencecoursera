// Pantalla de inicio: portada con el abanico, cómo funciona, proyectos y estado del proyecto abierto.

import { html, useEffect, useRef, useState } from '../../../vendor/htm-preact.js';
import { FAQ, TOUR } from '../../content/index.js';
import { FREQS, stepsLabel } from '../../engine/core/time.js';
import { closeProject, getState, isModelled, navigate, shockVariables, updateProject, useStore } from '../store.js';
import { projectProgress } from '../progress.js';
import { createProject, deleteProject, duplicateProject, openProject } from '../storage.js';
import { createExampleProject, exportProjectFile, importProjectFile } from '../actions.js';
import { desktopInstall, insideClaude } from '../platform.js';
import {
  AskClaude, Button, Card, ConfirmButton, DataTable, Explain, Icon, Notice, Pill, Recommend, RichText, TextArea, TextInput, toast,
} from '../components.js';
import { HeroFan } from '../hero.js';
import { date, int } from '../fmt.js';

function NewProjectForm({ onDone }) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await createProject(name.trim(), desc.trim());
      navigate('datos');
    } catch (e) {
      toast('No se ha podido crear el proyecto.', 'critical');
    } finally {
      setBusy(false);
      onDone && onDone();
    }
  };
  return html`<form class="stack" onSubmit=${(e) => { e.preventDefault(); create(); }}>
    <${TextInput} id="nuevo-proyecto-nombre" label="Nombre del proyecto" value=${name} onInput=${setName}
      placeholder="Por ejemplo: Margen de la planta, primer trimestre" maxLength=${80} />
    <${TextArea} id="nuevo-proyecto-desc" label="¿Qué quieres analizar? (opcional)" value=${desc} onInput=${setDesc} rows=${2}
      hint="Te servirá de recordatorio y le da contexto a Claude cuando le preguntes." />
    <div class="row"><${Button} variant="primary" type="submit" icon="plus" busy=${busy} disabled=${!name.trim()}>Crear proyecto<//>
      ${onDone ? html`<${Button} variant="ghost" onClick=${onDone}>Cancelar<//>` : null}</div>
  </form>`;
}

function ProjectList({ currentId }) {
  const projects = useStore((s) => s.projects);
  const [busyId, setBusyId] = useState(null);
  const fileRef = useRef(null);
  const open = async (id) => {
    setBusyId(id);
    try { await openProject(id); navigate('inicio'); } catch (e) { toast(e.message || 'No se ha podido abrir el proyecto.', 'critical'); } finally { setBusyId(null); }
  };
  const dup = async (id) => {
    setBusyId(id);
    try { await duplicateProject(id); toast('Proyecto duplicado.'); } catch (e) { toast('No se ha podido duplicar.', 'critical'); } finally { setBusyId(null); }
  };
  const onFile = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { await importProjectFile(f); toast('Proyecto importado.'); navigate('datos'); } catch (err) { toast(err.message || 'El archivo no es un proyecto del laboratorio.', 'critical'); }
  };
  const columns = [
    { key: 'name', label: 'Proyecto', render: (p) => html`<strong>${p.name}</strong>${p.id === currentId ? html` <${Pill} tone="info" icon=${false}>abierto<//>` : null}
      ${p.description ? html`<div class="muted small">${p.description}</div>` : null}` },
    { key: 'nVariables', label: 'Variables', num: true, render: (p) => int(p.nVariables) },
    { key: 'req', label: 'Petición', render: (p) => html`<span class="nowrap num">${p.nPaths ? `${int(p.nPaths)} × ${p.freq ? stepsLabel(p.nSteps, p.freq) : `${int(p.nSteps)} puntos`}` : '—'}</span>` },
    { key: 'updatedAt', label: 'Último cambio', render: (p) => html`<span class="nowrap">${date(p.updatedAt)}</span>` },
    { key: 'actions', label: '', render: (p) => html`<div class="row tight end" onClick=${(e) => e.stopPropagation()}>
      ${p.id !== currentId ? html`<${Button} small busy=${busyId === p.id} onClick=${() => open(p.id)}>Abrir<//>` : null}
      <${Button} small variant="ghost" icon="copy" title="Duplicar" onClick=${() => dup(p.id)} />
      <${ConfirmButton} label="Eliminar proyecto" onConfirm=${() => deleteProject(p.id).then(() => toast('Proyecto eliminado.'))} />
    </div>` },
  ];
  return html`<${Card} title="Tus proyectos" sub=${projects.length ? null : 'Todavía no tienes ninguno.'}
    actions=${html`<input ref=${fileRef} id="importar-proyecto" type="file" accept=".json,application/json" class="sr-only" onChange=${onFile} />
      <${Button} small icon="upload" onClick=${() => fileRef.current && fileRef.current.click()}>Importar proyecto<//>`} flush=${projects.length > 0}>
    ${projects.length ? html`<div class="projects-table"><${DataTable} bare columns=${columns} rows=${projects}
      onRowClick=${(p) => { if (p.id !== currentId) open(p.id); }} /></div>`
      : html`<p class="muted">Crea uno vacío o abre el ejemplo guiado para ver el laboratorio funcionando con datos.</p>`}
  <//>`;
}

function InstallCard() {
  const [inst, setInst] = useState(null);
  useEffect(() => { let on = true; desktopInstall().then((i) => { if (on) setInst(i); }); return () => { on = false; }; }, []);
  if (!inst || (inst.state !== 'available' && inst.state !== 'installed')) return null;
  return html`<${Card} title="Instalar como aplicación de escritorio" sub="Ventana e icono propios en tu ordenador.">
    <div class="row">
      ${inst.state === 'available'
        ? html`<${Button} icon="desktop" onClick=${() => inst.request().catch(() => toast('No se ha completado la instalación.'))}>Instalar<//>`
        : html`<${Pill} tone="good">Instalada<//>${inst.open ? html`<${Button} small onClick=${() => inst.open()}>Abrir la aplicación<//>` : null}`}
      <span class="muted small">Tus proyectos son los mismos en el navegador, el móvil y la aplicación.</span>
    </div>
  <//>`;
}

function Tour() {
  return html`<section class="tour" aria-label="Cómo funciona">
    <h2>Cómo funciona</h2>
    <ol class="tour-list">
      ${TOUR.map((t, i) => html`<li class="tour-item">
        <span class="tour-num">${t.step || i + 1}</span>
        <div><h3>${t.title}</h3><${RichText} text=${t.text} /></div>
      </li>`)}
    </ol>
  </section>`;
}

function Faq({ max = 6 }) {
  const items = (FAQ || []).slice(0, max);
  if (!items.length) return null;
  return html`<section class="stack" aria-label="Preguntas frecuentes">
    <div class="row between"><h2>Preguntas frecuentes</h2>
      <${Button} small variant="ghost" icon="book" onClick=${() => navigate('aprender')}>Ver todo en Aprender<//></div>
    ${items.map((f) => html`<${Explain} title=${f.q} text=${f.a} />`)}
  </section>`;
}

function Landing() {
  const { storage, hasProjects } = useStore((s) => ({ storage: s.caps.storage, hasProjects: s.projects.length > 0 }));
  const [creating, setCreating] = useState(false);
  const [exBusy, setExBusy] = useState(false);
  const [exStep, setExStep] = useState('');
  const example = async () => {
    setExBusy(true);
    try {
      await createExampleProject((label) => setExStep(label));
      navigate('modelos');
      toast('Ejemplo listo: tres futuros cargados y modelizados. Recorre los pasos del 1 al 5.');
    } catch (e) {
      console.error(e);
      toast(e.message || 'No se ha podido preparar el ejemplo.', 'critical');
    } finally {
      setExBusy(false);
      setExStep('');
    }
  };
  return html`<div class="screen inicio">
    <section class="hero">
      <div class="hero-text">
        <div class="screen-kicker">Generador de trayectorias Monte Carlo</div>
        <h1 class="hero-title">De tus históricos a <mark>miles de trayectorias</mark> que puedes explicar</h1>
        <p class="screen-lead">Carga los históricos de tus variables. El laboratorio te guía en cada decisión de modelización, calibra los modelos y sus correlaciones, y genera las trayectorias que pidas: tantas como quieras, con los puntos y la granularidad que necesites. Te llevas los datos, el código Python que los reproduce y el informe metodológico.</p>
        <div class="row">
          <${Button} variant="primary" icon="play" busy=${exBusy} onClick=${example}>Abrir el ejemplo guiado<//>
          <${Button} icon="plus" onClick=${() => setCreating(true)}>Crear un proyecto vacío<//>
        </div>
        ${exBusy && exStep ? html`<p class="small muted" role="status">${exStep}</p>` : null}
        <p class="small muted">El ejemplo carga tres futuros simulados (electricidad, gas y CO2), les ajusta un modelo y deja lista una petición de 1.000 trayectorias de 90 sesiones.</p>
      </div>
      <figure class="hero-figure">
        <${HeroFan} />
        <figcaption class="small muted">Cada línea fina es un futuro posible. Las bandas recogen el 50 % y el 90 % de ellos; la línea gruesa, la mediana.</figcaption>
      </figure>
    </section>
    ${creating ? html`<${Card} title="Proyecto nuevo"><${NewProjectForm} onDone=${() => setCreating(false)} /><//>` : null}
    ${storage === 'local' && insideClaude() ? html`<${Notice} tone="warn">No se ha podido conectar con el almacenamiento de tu cuenta: por ahora los proyectos se guardan solo en este dispositivo. Exporta el proyecto a un archivo si quieres llevártelo.<//>` : null}
    ${hasProjects ? html`<${ProjectList} currentId=${null} />` : null}
    <${Tour} />
    <${InstallCard} />
    <${Faq} />
  </div>`;
}

const FLOW = [
  { route: 'datos', title: 'Datos', todo: 'Carga los históricos y define las variables.' },
  { route: 'modelos', title: 'Modelos', todo: 'Diagnostica cada variable y elige su modelo.' },
  { route: 'dependencia', title: 'Dependencia', todo: 'Estima cómo se mueven juntas.' },
  { route: 'trayectorias', title: 'Trayectorias', todo: 'Pide cuántas y de cuántos puntos, y genera.' },
  { route: 'entregables', title: 'Entregables', todo: 'Descarga los datos, el código Python y el informe.' },
];

function ProjectHome() {
  const { project, progress } = useStore((s) => ({ project: s.project, progress: projectProgress(s) }));
  const [editing, setEditing] = useState(false);
  const p = project;
  const status = { ...progress, entregables: progress.trayectorias };
  const nModelled = p.variables.filter(isModelled).length;
  const shocks = shockVariables(p);
  const detail = {
    datos: p.variables.length === 0 ? 'Aún no hay variables.' : `${p.variables.length} ${p.variables.length === 1 ? 'variable' : 'variables'}${p.settings.freq ? ` · frecuencia ${FREQS[p.settings.freq].label.toLowerCase()}` : ''}.`,
    modelos: p.variables.length === 0 ? 'Primero hay que cargar datos.' : `${nModelled} de ${p.variables.length} con modelo listo.`,
    dependencia: shocks.length < 2 ? 'Con una sola variable aleatoria no hay correlaciones que estimar.' : p.dependence.mode === 'independent' ? 'Variables independientes.' : p.dependence.estimated ? `Correlaciones estimadas con ${int(p.dependence.estimated.nObs)} observaciones.` : p.dependence.manual ? 'Matriz introducida a mano.' : 'Sin estimar: se simularían como independientes.',
    trayectorias: `${int(p.settings.nPaths)} trayectorias de ${p.settings.freq ? stepsLabel(p.settings.nSteps, p.settings.freq) : `${int(p.settings.nSteps)} puntos`}${progress.trayectorias ? ' · generadas' : ' · pendientes de generar'}.`,
    entregables: progress.trayectorias ? 'Datos, código Python e informe listos para descargar.' : 'Disponibles cuando generes las trayectorias.',
  };
  const next = FLOW.find((f) => !status[f.route]);
  return html`<div class="screen inicio">
    <header class="screen-head">
      <div class="titles">
        <div class="screen-kicker">Proyecto</div>
        <h1>${p.name}</h1>
        ${p.description ? html`<p class="screen-lead">${p.description}</p>` : null}
      </div>
      <div class="screen-actions">
        <${Button} small icon="edit" onClick=${() => setEditing(!editing)}>Renombrar<//>
        <${Button} small icon="download" onClick=${() => exportProjectFile().then((r) => { if (r && !r.ok && r.reason) toast(r.reason, 'critical'); })}>Exportar proyecto<//>
        <${Button} small variant="ghost" icon="x" onClick=${() => closeProject()}>Cerrar<//>
      </div>
    </header>
    ${editing ? html`<${Card} title="Nombre y descripción">
      <${TextInput} id="proyecto-nombre" label="Nombre" value=${p.name} maxLength=${80}
        onInput=${(v) => updateProject((d) => { d.name = v || 'Proyecto sin nombre'; })} />
      <${TextArea} id="proyecto-desc" label="Descripción" value=${p.description} rows=${2}
        onInput=${(v) => updateProject((d) => { d.description = v; })} />
      <div class="row"><${Button} small variant="primary" onClick=${() => setEditing(false)}>Hecho<//></div>
    <//>` : null}
    ${next ? html`<${Recommend} tag="Siguiente paso" title=${`${next.title}: ${next.todo}`}
      actions=${html`<${Button} variant="primary" small icon="chevronRight" onClick=${() => navigate(next.route)}>Ir a ${next.title}<//>`}>
      <p class="muted small">Puedes moverte libremente entre pasos; el laboratorio te avisa cuando algo queda desactualizado.</p>
    <//>` : html`<${Recommend} tag="Todo al día" title="Las trayectorias están generadas con la configuración actual."
      actions=${html`<${Button} variant="primary" small icon="download" onClick=${() => navigate('entregables')}>Ir a Entregables<//>`}>
      <p class="muted small">Si cambias un modelo, una correlación o la petición, vuelve a generar para actualizar los entregables.</p>
    <//>`}
    <section class="flow" aria-label="Estado del proyecto">
      ${FLOW.map((f, i) => html`<button type="button" class="flow-step" onClick=${() => navigate(f.route)}>
        <span class=${`flow-num${status[f.route] ? ' done' : ''}`}>${status[f.route] ? html`<${Icon} name="check" size=${14} />` : i + 1}</span>
        <span class="flow-body"><strong>${f.title}</strong><span class="muted small">${detail[f.route]}</span></span>
        <${Icon} name="chevronRight" />
      </button>`)}
    </section>
    <div class="row">
      <${AskClaude} label="¿Qué debería hacer ahora?" question="Mira el estado de mi proyecto y dime qué paso debería dar ahora y por qué." small=${false} />
    </div>
    <${ProjectList} currentId=${p.id} />
    <${InstallCard} />
  </div>`;
}

export default function Inicio() {
  const hasProject = useStore((s) => !!s.project);
  return hasProject ? html`<${ProjectHome} />` : html`<${Landing} />`;
}

export { NewProjectForm, FREQS, getState };
