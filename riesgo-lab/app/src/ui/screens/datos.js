// Pantalla Datos (paso 1): cargar históricos, revisar lo que la app ha entendido, dejar todas las
// variables en una sola frecuencia, ver cómo encajan en el tiempo y añadir variables sin histórico.
//
// Piezas (screens/datos/): importar.js (lectura y revisión de archivos), variable.js (ficha de
// una variable y herramientas de datos), frecuencia.js (una sola frecuencia), cobertura.js
// (alineación temporal) y comun.js (etiquetas y utilidades).

import { html, useEffect, useMemo, useRef, useState } from '../../../vendor/htm-preact.js';
import { FREQS, FREQ_ORDER, stepsLabel } from '../../engine/core/time.js';
import { isModelled, navigate, setUi, useStore } from '../store.js';
import {
  addDeterministicVariable, addHistoricalVariables, addParametricVariable, defaultIidSpec, loadExampleDataset,
} from '../actions.js';
import { AiBox } from '../assistant.js';
import {
  Button, Card, ChoiceList, Icon, Notice, Pill, Progress, Screen, Select, Spinner, TextArea, TextInput, parseUserNumber, toast,
} from '../components.js';
import { Sparkline } from '../charts.js';
import { auto, int } from '../fmt.js';
import {
  ImportReview, appendFiles, emptyReview, pastedSource, readSources, stashReview, stashedReview,
} from './datos/importar.js';
import { VariableDetail } from './datos/variable.js';
import { FrequencyCard, applyProjectFrequency, frequencyState } from './datos/frecuencia.js';
import { CoverageCard } from './datos/cobertura.js';
import { KIND_LABEL, freeSymbol, freqLow, freqName, nextPaint, periodText, symbolProblem } from './datos/comun.js';

const ACCEPT = '.csv,.txt,.tsv,.xlsx,.zip';

function scrollToId(id) {
  const el = typeof document !== 'undefined' ? document.getElementById(id) : null;
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// ── Cargar históricos ────────────────────────────────────────────────────────

function Examples({ onLoaded }) {
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState(null);
  const [busyId, setBusyId] = useState(null);
  useEffect(() => {
    let on = true;
    fetch('./data/ejemplos.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error('sin catálogo'))))
      .then((c) => { if (on) setCatalog(c.datasets || []); })
      .catch(() => { if (on) setError('No se ha podido cargar la lista de ejemplos. Comprueba la conexión y vuelve a abrir este panel.'); });
    return () => { on = false; };
  }, []);
  const load = async (id) => {
    setBusyId(id);
    await nextPaint();
    try {
      const { dataset, items } = await loadExampleDataset(id);
      onLoaded(dataset, items);
    } catch (e) {
      toast(e?.message || 'No se ha podido cargar el ejemplo.', 'critical');
    } finally {
      setBusyId(null);
    }
  };
  if (error) return html`<${Notice} tone="warn">${error}<//>`;
  if (!catalog) return html`<${Spinner} label="Buscando los datos de ejemplo…" />`;
  return html`<ul class="dex" aria-label="Datos de ejemplo">
    ${catalog.map((d) => html`<li class="dex-item" key=${d.id}>
      <div class="dex-body">
        <div class="dex-title"><strong>${d.title}</strong>
          ${d.kind === 'real' ? html`<${Pill} tone="good" icon=${false}>datos reales<//>` : html`<${Pill} tone="warn" icon=${false}>datos sintéticos<//>`}</div>
        <p class="small muted">${d.description}</p>
        <span class="tiny faint num">${int(d.rows)} filas · ${freqName(d.freq)} · ${d.columns.length === 1 ? '1 variable' : `${d.columns.length} variables`}</span>
      </div>
      <${Button} id=${`ejemplo-${d.id}`} icon="plus" busy=${busyId === d.id} disabled=${busyId !== null && busyId !== d.id}
        onClick=${() => load(d.id)}>Cargar<//>
    </li>`)}
  </ul>`;
}

function Loader({ compact, reading, over, onPick, onPaste, onExample }) {
  const [panel, setPanel] = useState(null);     // null | 'paste' | 'examples'
  const [text, setText] = useState('');
  const [pasteError, setPasteError] = useState(null);
  const [pasting, setPasting] = useState(false);
  const readPasted = async () => {
    setPasteError(null);
    setPasting(true);
    await nextPaint();
    try {
      await onPaste(text);
      setText('');
      setPanel(null);
    } catch (e) {
      setPasteError(e?.message || 'No se ha podido leer lo pegado.');
    } finally {
      setPasting(false);
    }
  };
  return html`<${Card} id="datos-cargar" kicker=${compact ? 'Más datos' : 'Empieza aquí'} title=${compact ? 'Añadir más históricos' : 'Cargar históricos'}
    sub="Vale de las dos formas: varios archivos a la vez (uno por variable) o un solo archivo con muchas columnas.">
    <div class=${`dz${over ? ' is-over' : ''}${compact ? ' is-compact' : ''}`}>
      <span class="dz-icon" aria-hidden="true"><${Icon} name="upload" size=${compact ? 22 : 30} /></span>
      <div class="dz-text">
        <strong>${over ? 'Suéltalos aquí' : 'Arrastra aquí tus archivos'}</strong>
        <span class="muted">CSV, texto o Excel (.xlsx), o un .zip con varios. La app detecta sola el separador, las fechas, las horas y los decimales, y te enseña lo que ha entendido antes de añadir nada.</span>
      </div>
      <${Button} id="datos-elegir" variant="primary" icon="folder" busy=${!!reading} onClick=${onPick}>Elegir archivos<//>
    </div>
    ${reading ? html`<${Progress} value=${reading.value} label=${reading.label} />` : null}
    <div class="row tight">
      <${Button} id="datos-abrir-pegar" icon="table" aria-expanded=${String(panel === 'paste')} onClick=${() => setPanel(panel === 'paste' ? null : 'paste')}>Pegar desde Excel<//>
      <${Button} id="datos-abrir-ejemplos" icon="book" aria-expanded=${String(panel === 'examples')} onClick=${() => setPanel(panel === 'examples' ? null : 'examples')}>Usar datos de ejemplo<//>
    </div>
    ${panel === 'paste' ? html`<div class="dpanel">
      <${TextArea} id="datos-pegar" label="Pega aquí la tabla" mono rows=${6} value=${text} onInput=${(v) => { setText(v); setPasteError(null); }}
        placeholder=${'Fecha\tGas TTF (EUR/MWh)\n02/01/2024\t32,13\n03/01/2024\t31,80'}
        hint="En Excel, selecciona las celdas con su fila de cabecera, cópialas (Ctrl+C) y pégalas aquí (Ctrl+V)."
        error=${pasteError} />
      <div class="row"><${Button} id="datos-pegar-leer" variant="primary" icon="check" busy=${pasting} disabled=${!text.trim()} onClick=${readPasted}>Leer la tabla pegada<//></div>
    </div>` : null}
    ${panel === 'examples' ? html`<div class="dpanel">
      <p class="small muted">Sirven para probar el laboratorio sin tus datos. Se añaden directamente al proyecto, ya con nombre, símbolo y unidad.</p>
      <${Examples} onLoaded=${(dataset, items) => { if (onExample(dataset, items)) setPanel(null); }} />
    </div>` : null}
  <//>`;
}

// ── Lista de variables ───────────────────────────────────────────────────────

function statusOf(v) {
  if (!v.model) return { tone: 'neutral', text: 'sin modelo', icon: 'minus' };
  if (isModelled(v)) return { tone: 'good', text: v.kind === 'historical' ? 'calibrado' : 'definido' };
  return { tone: 'warn', text: 'sin calibrar' };
}

const KIND_ICON = { historical: 'chart', parametric: 'dice', deterministic: 'minus' };

function VariableRow({ v, s, open, projectFreq, onToggle }) {
  const st = statusOf(v);
  const n = s ? s.y.length : 0;
  const freq = s ? s.freq : v.freq;
  const off = !!(s && projectFreq && s.freq !== projectFreq);
  const detValue = v.kind === 'deterministic' && Number.isFinite(v.model?.det?.value) && !v.model.det.points ? v.model.det.value : null;
  return html`<button type="button" class="dvar" id=${`var-fila-${v.symbol}`} aria-expanded=${String(open)} onClick=${onToggle}>
    <span class="dvar-name"><strong>${v.name}</strong>
      <span class="dvar-sub"><code>${v.symbol}</code>${v.unit ? html` · ${v.unit}` : null}</span></span>
    <span class="dvar-spark">${s ? html`<${Sparkline} y=${s.y} width=${110} height=${30} ariaLabel=${`Evolución de ${v.name}`} />` : null}</span>
    <span class="dvar-last">${s ? html`<span class="dvar-sub">último valor</span><span class="num"><strong>${auto(s.y[n - 1])}</strong></span>`
      : detValue !== null ? html`<span class="dvar-sub">valor</span><span class="num"><strong>${auto(detValue)}</strong></span>` : null}</span>
    <span class="dvar-status"><${Pill} tone=${st.tone} icon=${st.icon}>${st.text}<//></span>
    <span class="dvar-chev" aria-hidden="true"><${Icon} name=${open ? 'chevronDown' : 'chevronRight'} /></span>
    <span class="dvar-meta">
      <${Pill} tone="neutral" icon=${KIND_ICON[v.kind] || 'info'}>${KIND_LABEL[v.kind] || v.kind}<//>
      <span class=${`dvar-freq-text${off ? ' is-off' : ''}`}>${off ? html`<${Icon} name="warn" size=${12} />` : null}${freq ? freqName(freq) : 'sin frecuencia'}</span>
      ${s ? html`<span class="num">${int(n)} datos</span><span class="num">${periodText(s.t[0], s.t[n - 1], s.freq)}</span>`
        : html`<span>${v.kind === 'deterministic' ? 'mismo valor en todas las trayectorias' : 'definida por parámetros, sin serie'}</span>`}
    </span>
  </button>`;
}

function VariableList({ project, seriesMap, openId, onOpen, mixed }) {
  const vars = project.variables;
  const pending = vars.filter((v) => !isModelled(v)).length;
  return html`<${Card} id="datos-variables" kicker="El proyecto" title="Las variables del proyecto" flush
    sub=${`${vars.length === 1 ? '1 variable' : `${vars.length} variables`}${project.settings.freq ? ` · frecuencia ${freqLow(project.settings.freq)}` : ''}${pending ? ` · ${pending} sin modelo` : ''}. Pulsa una para abrir su ficha: datos, calidad y herramientas.`}>
    ${mixed ? html`<div class="dvar-alert"><${Notice} tone="warn"><strong>Hay variables con frecuencias distintas.</strong> El proyecto solo puede trabajar con una.
      <${Button} small variant="ghost" icon="chevronDown" onClick=${() => scrollToId('datos-frecuencia')}>Resolverlo en «Una sola frecuencia»<//><//></div>` : null}
    <div class="dvar-list">
      ${vars.map((v) => {
        const s = seriesMap[v.seriesId] || null;
        const open = v.id === openId;
        return html`<div class=${`dvar-item${open ? ' is-open' : ''}`} key=${v.id}>
          <${VariableRow} v=${v} s=${s} open=${open} projectFreq=${project.settings.freq} onToggle=${() => onOpen(open ? null : v.id)} />
          ${open ? html`<div class="dvar-detail"><${VariableDetail} key=${v.id} variable=${v} series=${s} onClose=${() => onOpen(null)} /></div>` : null}
        </div>`;
      })}
    </div>
  <//>`;
}

// ── Variables sin histórico ──────────────────────────────────────────────────

function AddNoHistory({ project }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [symTouched, setSymTouched] = useState(false);
  const [unit, setUnit] = useState('');
  const [kind, setKind] = useState('parametric');
  const [valueText, setValueText] = useState('');
  const [freq, setFreq] = useState('D');
  const taken = useMemo(() => new Set(project.variables.map((v) => v.symbol.toLowerCase())), [project.variables]);
  const projectFreq = project.settings.freq;
  const sym = symTouched ? symbol : (name.trim() ? freeSymbol(name, null) : '');
  const symErr = sym || symTouched ? symbolProblem(sym, taken) : null;
  const value = parseUserNumber(valueText);
  const valueErr = kind === 'deterministic' && valueText.trim() !== '' && Number.isNaN(value) ? 'No es un número.' : null;
  const ready = name.trim() && sym && !symErr && (kind === 'parametric' || Number.isFinite(value));
  const reset = () => { setName(''); setSymbol(''); setSymTouched(false); setUnit(''); setValueText(''); };
  const create = () => {
    if (!ready) return;
    const f = projectFreq || freq;
    if (!projectFreq) applyProjectFrequency(f, 'Elegida al crear la primera variable, que no tiene histórico.');
    const base = { name: name.trim(), symbol: sym, unit: unit.trim(), freq: f };
    if (kind === 'parametric') {
      const id = addParametricVariable({ ...base, model: defaultIidSpec('normal', { mu: 0, sigma: 1 }, 'perStep') });
      toast(`«${base.name}» creada. Ahora define sus parámetros.`);
      reset();
      navigate('modelos', { variableId: id, variableTab: 'modelo' });
    } else {
      addDeterministicVariable({ ...base, value });
      toast(`«${base.name}» añadida como variable determinista con valor ${auto(value)}${base.unit ? ` ${base.unit}` : ''}.`);
      reset();
      setOpen(false);
    }
  };
  return html`<${Card} id="datos-sin-historico" kicker="Opcional" title="Variables sin histórico"
    sub="Para lo que no tiene serie histórica o no quieres simular a partir de ella."
    actions=${open ? null : html`<${Button} id="nueva-abrir" icon="plus" onClick=${() => setOpen(true)}>Añadir una variable sin histórico<//>`}>
    ${!open ? html`<p class="dprose">No todo tiene un histórico: un coste que fijas tú, una disponibilidad, un precio regulado. Puedes definir una variable <strong>por parámetros</strong> (tú das su distribución o su proceso) o <strong>determinista</strong> (un valor conocido, igual en todas las trayectorias).</p>`
      : html`<form class="stack" onSubmit=${(e) => { e.preventDefault(); create(); }}>
        <div class="dnew-grid">
          <${TextInput} id="nueva-nombre" label="Nombre" value=${name} onInput=${setName} maxLength=${60} placeholder="Por ejemplo: Peaje de acceso" />
          <${TextInput} id="nueva-simbolo" label="Símbolo" mono value=${sym} maxLength=${28} error=${symErr}
            hint=${symErr ? null : 'Nombre de su columna en las salidas.'}
            onInput=${(v) => { setSymbol(v.trim()); setSymTouched(true); }} />
          <${TextInput} id="nueva-unidad" label="Unidad" value=${unit} onInput=${setUnit} maxLength=${16} placeholder="€/MWh" />
        </div>
        <div id="nueva-tipo"><${ChoiceList} ariaLabel="Tipo de variable" value=${kind} onChange=${setKind} options=${[
          { value: 'parametric', title: 'Por parámetros',
            text: 'Úsala cuando la variable es incierta pero no tienes serie: tú indicas su distribución (normal, triangular…) o su proceso. Se crea como una normal estándar y la ajustas enseguida en Modelos.' },
          { value: 'deterministic', title: 'Determinista',
            text: 'Úsala cuando el valor se conoce de antemano: un peaje, un precio pactado, una curva ya cerrada. Es igual en todas las trayectorias. Aquí das un valor constante; la curva en el tiempo se edita en Modelos.' },
        ]} /></div>
        ${kind === 'deterministic' ? html`<div class="dnew-grid"><${TextInput} id="nueva-valor" label="Valor constante" mono value=${valueText} onInput=${setValueText}
          inputmode="decimal" placeholder="12,5" error=${valueErr} hint=${valueErr ? null : `Con coma o punto decimal${unit.trim() ? `, en ${unit.trim()}` : ''}.`} /></div>` : null}
        ${!projectFreq ? html`<div class="dnew-grid"><${Select} id="nueva-frecuencia" label="Frecuencia del proyecto" value=${freq} onChange=${setFreq}
          hint="El proyecto aún no tiene frecuencia: es el paso con el que avanzarán las trayectorias."
          options=${FREQ_ORDER.map((f) => ({ value: f, label: FREQS[f].label }))} /></div>` : null}
        <div class="row">
          <${Button} id="nueva-crear" type="submit" variant="primary" icon=${kind === 'parametric' ? 'chevronRight' : 'plus'} disabled=${!ready}>
            ${kind === 'parametric' ? 'Crear y definir sus parámetros en Modelos' : 'Añadir la variable determinista'}<//>
          <${Button} variant="ghost" onClick=${() => { setOpen(false); reset(); }}>Cancelar<//>
        </div>
      </form>`}
  <//>`;
}

// ── Pantalla ─────────────────────────────────────────────────────────────────

export default function Datos() {
  const { project, seriesMap } = useStore((s) => ({ project: s.project, seriesMap: s.series }));
  const projectId = project ? project.id : null;
  const [review, setReviewState] = useState(() => stashedReview(projectId));
  const [reading, setReading] = useState(null);
  const [over, setOver] = useState(false);
  const [openId, setOpenId] = useState(null);
  const inputRef = useRef(null);
  const busyRef = useRef(false);
  const reviewOpen = !!review && review.files.length > 0;

  const setReview = (r) => setReviewState((prev) => {
    const next = typeof r === 'function' ? r(prev) : r;
    const clean = next && next.files.length ? next : null;
    stashReview(clean);
    return clean;
  });

  const addEntries = (entries) => {
    if (!entries.length) return;
    const wasOpen = reviewOpen;
    setReview((prev) => appendFiles(prev || emptyReview(projectId), entries));
    if (!wasOpen) setTimeout(() => scrollToId('imp-revision'), 60);
  };

  const ingest = async (files) => {
    const list = Array.from(files || []);
    if (!list.length || busyRef.current) return;
    busyRef.current = true;
    setReading({ label: 'Leyendo…', value: 0 });
    try {
      addEntries(await readSources(list, setReading));
    } catch (e) {
      toast(e?.message || 'No se han podido leer los archivos. Prueba a guardarlos como CSV y vuelve a cargarlos.', 'critical');
    } finally {
      busyRef.current = false;
      setReading(null);
    }
  };
  const ingestRef = useRef(ingest);
  ingestRef.current = ingest;

  const paste = async (text) => { addEntries([await pastedSource(text)]); };
  const pasteRef = useRef(paste);
  pasteRef.current = paste;

  // Soltar archivos en cualquier punto de la pantalla, y pegar una tabla sin abrir el panel.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    const onEnter = (e) => { if (hasFiles(e)) { depth++; setOver(true); } };
    const onLeave = (e) => { if (hasFiles(e)) { depth = Math.max(0, depth - 1); if (depth === 0) setOver(false); } };
    const onOver = (e) => { if (hasFiles(e)) e.preventDefault(); };
    const onDrop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      ingestRef.current(e.dataTransfer.files);
    };
    const onPasteEvent = (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      const cd = e.clipboardData;
      if (!cd) return;
      if (cd.files && cd.files.length) { e.preventDefault(); ingestRef.current(cd.files); return; }
      const text = cd.getData('text/plain') || '';
      if (text.includes('\n') && /[\t;,]/.test(text)) {
        e.preventDefault();
        pasteRef.current(text).catch((err) => toast(err?.message || 'No se ha podido leer lo pegado.', 'critical'));
      }
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    document.addEventListener('paste', onPasteEvent);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
      document.removeEventListener('paste', onPasteEvent);
    };
  }, []);

  // Lista estable para el gráfico de cobertura: solo cambia si cambian las series (renombrar no la toca).
  const histVars = project ? project.variables.filter((v) => v.kind === 'historical' && seriesMap[v.seriesId]) : [];
  const histKey = histVars.map((v) => `${v.id}:${v.seriesId}`).join('|');
  const coverageItems = useMemo(() => histVars.map((v) => ({ id: v.id, series: seriesMap[v.seriesId] })), [histKey]);

  if (!project) return null;
  const vars = project.variables;
  const fs = frequencyState(project, seriesMap);
  const nSteps = project.settings.nSteps;
  const horizon = project.settings.freq ? stepsLabel(nSteps, project.settings.freq) : '90 días';

  const onExample = (dataset, items) => {
    const have = new Set(vars.map((v) => { const s = seriesMap[v.seriesId]; return s && s.source ? `${s.source.fileName}|${s.source.column}` : ''; }));
    const fresh = items.filter((it) => !have.has(`${it.series.source?.fileName}|${it.series.source?.column}`));
    if (!fresh.length) { toast('Ese ejemplo ya está cargado en el proyecto.'); return false; }
    for (const it of fresh) {
      // Un ejemplo de una sola columna («Precio») se nombra por lo que es: «Precio spot horario».
      if (items.length === 1 && dataset.title) it.name = dataset.title.split(/ de la | \(/)[0].slice(0, 60);
      let neg = false;
      for (let i = 0; i < it.series.y.length; i++) if (it.series.y[i] < 0) { neg = true; break; }
      it.canBeNegative = neg;
    }
    // Si aún no había históricos, la frecuencia del ejemplo pasa a ser la del proyecto.
    const before = fs.hist.length > 0 ? project.settings.freq : null;
    addHistoricalVariables(fresh);
    const freqs = [...new Set(fresh.map((it) => it.series.freq))];
    if (!before && freqs.length === 1) applyProjectFrequency(freqs[0], 'Es la frecuencia de los históricos cargados.');
    const mismatch = !!before && fresh.some((it) => it.series.freq !== before);
    toast(`Ejemplo cargado: ${fresh.length === 1 ? `«${fresh[0].name}»` : `${fresh.length} variables`} de «${dataset.title}».${mismatch ? ' Su frecuencia no coincide con la del proyecto: revisa «Una sola frecuencia».' : ''}`);
    setTimeout(() => scrollToId(mismatch ? 'datos-frecuencia' : 'datos-variables'), 80);
    return true;
  };

  const onDone = ({ ids, resampled }) => {
    setReview(null);
    toast(`${ids.length === 1 ? 'Variable añadida' : `${ids.length} variables añadidas`} al proyecto${resampled ? ` (${resampled} ${resampled === 1 ? 'agregada' : 'agregadas'} a la frecuencia común)` : ''}. El siguiente paso es elegir su modelo.`);
    setTimeout(() => scrollToId('datos-variables'), 80);
  };

  const openVariable = (id) => {
    setOpenId(id);
    if (id) setUi({ variableId: id });
  };

  // `.datos-work` es el bloque contenedor de los elementos ocultos a la vista (`.sr-only`, que van
  // en posición absoluta): sin él se salen de la zona de trabajo y alargan el documento.
  return html`<${Screen} stepId="datos" step=${1}><div class="datos-work">
    <input ref=${inputRef} id="datos-archivos" class="sr-only" type="file" multiple accept=${ACCEPT} aria-label="Archivos con históricos"
      onChange=${(e) => { const files = Array.from(e.target.files || []); e.target.value = ''; ingest(files); }} />
    ${reviewOpen
      ? html`<${ImportReview} review=${review} onChange=${setReview} onClose=${() => { setReview(null); toast('Carga descartada: no se ha añadido nada.'); }}
          onDone=${onDone} onAddFiles=${() => inputRef.current && inputRef.current.click()} reading=${!!reading} />`
      : html`<${Loader} compact=${vars.length > 0} reading=${reading} over=${over} onPick=${() => inputRef.current && inputRef.current.click()}
          onPaste=${paste} onExample=${onExample} />`}
    ${reviewOpen && reading ? html`<${Progress} value=${reading.value} label=${reading.label} />` : null}
    ${vars.length === 0 && !reviewOpen ? html`<${Card} sunken>
      <div class="row"><${Icon} name="chart" /><span class="muted">Cuando cargues algo, aquí verás cada variable con su gráfico, su frecuencia y sus fechas, y cómo encajan unas con otras en el tiempo.</span></div>
    <//>` : null}
    ${vars.length > 0 ? html`<${VariableList} project=${project} seriesMap=${seriesMap} openId=${openId} onOpen=${openVariable} mixed=${fs.mixed} />` : null}
    ${vars.length > 0 ? html`<${FrequencyCard} project=${project} seriesMap=${seriesMap} />` : null}
    ${coverageItems.length >= 2 ? html`<${CoverageCard} items=${coverageItems} labels=${histVars.map((v) => ({ name: v.name, symbol: v.symbol }))} />` : null}
    <${AddNoHistory} project=${project} />
    <${AiBox} id="ia-datos" title="Pregunta a Claude sobre tus datos"
      hint="Conoce las variables que has cargado y lo que has decidido hasta ahora."
      presets=${['¿Cómo me conviene cargar estos datos?', `¿Cuánto histórico necesito para simular ${horizon}?`, '¿Qué hago con los huecos y los precios negativos?']} />
    ${vars.length > 0 ? html`<div class="row between">
      <span class="small muted"><${Icon} name="info" size=${13} /> Los cambios se guardan solos y quedan anotados para el informe metodológico.</span>
      <div class="row tight datos-next">
        ${!fs.aligned && fs.hist.length > 0 ? html`<span class="small datos-next-warn">Antes, deja todas las variables en la misma frecuencia.</span>` : null}
        <${Button} id="datos-siguiente" variant="primary" icon="chevronRight" disabled=${!fs.aligned && fs.hist.length > 0}
          onClick=${() => navigate('modelos')}>Siguiente: Modelos<//>
      </div>
    </div>` : null}
  </div><//>`;
}
