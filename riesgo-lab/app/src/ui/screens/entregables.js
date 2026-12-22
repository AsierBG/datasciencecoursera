// Pantalla Entregables: los datos (CSV / Excel / JSON), el código Python que los reproduce,
// el informe metodológico y el paquete reproducible completo.

import { html, useEffect, useMemo, useRef, useState } from '../../../vendor/htm-preact.js';
import { DELIVERABLES, PYTHON_GUIDE, plainText } from '../../content/index.js';
import { FREQS, stepsLabel } from '../../engine/core/time.js';
import { generationKey, isModelled, navigate, setUi, useStore } from '../store.js';
import { exportData, exportPackage, exportPython, exportReport, generate, getPythonScript, getReport, pathsSource } from '../actions.js';
import { AiBox, writeExecutiveSummary } from '../assistant.js';
import { claudeErrorMessage, copyText } from '../platform.js';
import { inlineTokens } from '../../engine/report.js';
import {
  Button, Card, DataTable, Empty, Explain, Icon, KV, Notice, Pill, Progress, RichText, Screen, Segmented, Spinner, Tabs, Tex, Toggle, toast,
} from '../components.js';
import { auto, dateFor, int, num } from '../fmt.js';

const WARN_VALUES = 5_000_000;
const EXCEL_MAX_COLS = 16384;
const EXCEL_MAX_ROWS = 1048576;

/** Texto de un entregable (con su marcado, para <RichText>). */
function deliverable(id, field) {
  return DELIVERABLES?.[id]?.[field] || '';
}

/** Lo mismo, sin marcado: para etiquetas y descripciones cortas. */
function deliverablePlain(id, field) {
  const t = deliverable(id, field);
  return t ? plainText(t) : '';
}

async function runExport(fn, okText) {
  const r = await fn();
  if (r && r.ok) { if (okText) toast(okText); } else if (r && r.reason) toast(r.reason, r.code === 'declined' ? 'info' : 'critical');
  return r;
}

// ── Datos ────────────────────────────────────────────────────────────────────

function DataTab({ gen, busy }) {
  const s = gen.recipe.settings;
  const nVars = gen.recipe.variables.length;
  const values = s.nPaths * s.nSteps * nVars;
  const [intl, setIntl] = useState(false);
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    let on = true;
    pathsSource().getChunk(0, 1).then((chunk) => { if (on) setPreview(chunk); }).catch(() => {});
    return () => { on = false; };
  }, [gen]);
  const longRows = s.nPaths * s.nSteps;
  const excelWideOk = s.nPaths + 2 <= EXCEL_MAX_COLS && s.nSteps + 1 <= EXCEL_MAX_ROWS && values <= 12_000_000;
  const options = [
    { id: 'csv-long', title: 'CSV largo', what: deliverablePlain('datos_largo', 'whatItIs') || 'Una fila por trayectoria y paso; una columna por variable.',
      meta: `${int(longRows)} filas × ${int(nVars + 3)} columnas`, ok: true,
      run: () => exportData({ format: 'csv', layout: 'long', international: intl }) },
    { id: 'csv-wide', title: 'CSV ancho (un fichero por variable, en .zip)', what: deliverablePlain('datos_ancho', 'whatItIs') || 'Un fichero por variable: una fila por paso y una columna por trayectoria.',
      meta: `${int(nVars)} ${nVars === 1 ? 'fichero' : 'ficheros'} de ${int(s.nSteps)} filas × ${int(s.nPaths + 2)} columnas`, ok: true,
      run: () => exportData({ format: 'csv', layout: 'wide', international: intl }) },
    { id: 'xlsx', title: 'Excel (una hoja por variable)', what: deliverablePlain('excel', 'whatItIs') || 'Un libro con una hoja por variable (filas = pasos, columnas = trayectorias) y hojas de resumen con los percentiles.',
      meta: `${int(nVars)} hojas de ${int(s.nSteps)} filas × ${int(s.nPaths + 2)} columnas`, ok: excelWideOk,
      why: s.nPaths + 2 > EXCEL_MAX_COLS ? `Excel admite ${int(EXCEL_MAX_COLS)} columnas y pides ${int(s.nPaths)} trayectorias.` : 'Demasiadas celdas para un libro de Excel manejable.',
      run: () => exportData({ format: 'xlsx' }) },
    { id: 'json', title: 'JSON', what: deliverablePlain('json', 'whatItIs') || 'Un único archivo estructurado, cómodo para leerlo desde otros programas.',
      meta: `${int(values)} valores`, ok: values <= 12_000_000, why: 'Con tantos valores el JSON pesaría demasiado; usa el CSV.',
      run: () => exportData({ format: 'json' }) },
  ];
  const head = preview ? Array.from({ length: Math.min(8, s.nSteps) }, (_, k) => {
    const row = { tr: 1, paso: k + 1, fecha: dateFor(s.times[k], s.freq) };
    for (const v of gen.recipe.variables) row[v.id] = auto(preview[v.id]?.[k], 5);
    return row;
  }) : [];
  return html`<div class="stack loose">
    <${Card} kicker="Entregable 1" title="Las trayectorias"
      sub=${`${int(s.nPaths)} trayectorias de ${stepsLabel(s.nSteps, s.freq)} de ${int(nVars)} ${nVars === 1 ? 'variable' : 'variables'}: ${int(values)} valores.`}>
      ${values > WARN_VALUES ? html`<${Notice} tone="warn">Son muchos valores: los archivos pesarán decenas de megas y tardarán un poco en prepararse.<//>` : null}
      ${busy ? html`<${Progress} value=${busy.progress} label=${busy.label} />` : null}
      <div class="deliv-list">
        ${options.map((o) => html`<div class="deliv" key=${o.id}>
          <div class="deliv-body"><strong>${o.title}</strong><span class="muted small">${o.what}</span>
            <span class="num tiny faint">${o.meta}</span>${!o.ok && o.why ? html`<span class="small" style="color:var(--warn-ink)">${o.why}</span>` : null}</div>
          <${Button} icon="download" disabled=${!o.ok || !!busy} onClick=${() => runExport(o.run, 'Archivo listo.')}>Descargar<//>
        </div>`)}
      </div>
      <${Toggle} id="csv-intl" checked=${intl} onChange=${setIntl} label="CSV en formato internacional (coma como separador, punto decimal)" />
      <p class="small muted">Por defecto el CSV usa punto y coma y coma decimal, que es como lo abre Excel en español. Las cifras llevan 6 dígitos significativos.</p>
      ${deliverable('datos_largo', 'useItFor') ? html`<${Explain} title="¿Largo o ancho?"
        text=${[`**Largo.** ${deliverable('datos_largo', 'useItFor')}`, `**Ancho.** ${deliverable('datos_ancho', 'useItFor')}`].join('\n\n')} />` : null}
    <//>
    <${Card} kicker="Vista previa" title="Así empieza el fichero largo" sub="Primeros puntos de la trayectoria 1.">
      ${preview ? html`<${DataTable} dense columns=${[
        { key: 'tr', label: 'trayectoria', num: true }, { key: 'paso', label: 'paso', num: true }, { key: 'fecha', label: 'fecha' },
        ...gen.recipe.variables.map((v) => ({ key: v.id, label: v.symbol, num: true })),
      ]} rows=${head} />` : html`<${Spinner} label="Preparando la vista previa…" />`}
    <//>
  </div>`;
}

// ── Código Python ────────────────────────────────────────────────────────────

const PY_KEYWORDS = new Set(['def', 'return', 'if', 'elif', 'else', 'for', 'while', 'in', 'not', 'and', 'or', 'import', 'from', 'as', 'class', 'with', 'try', 'except', 'finally', 'raise', 'lambda', 'None', 'True', 'False', 'pass', 'break', 'continue', 'yield', 'global', 'is', 'assert', 'del']);

/** Resaltado mínimo de Python: comentarios, cadenas (también de triple comilla), números y palabras clave. */
function highlightPython(code) {
  const out = [];
  const re = /("""[\s\S]*?"""|'''[\s\S]*?'''|#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b\d+(?:\.\d+)?(?:[eE][-+]?\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let last = 0;
  let m;
  let i = 0;
  while ((m = re.exec(code))) {
    if (m.index > last) out.push(code.slice(last, m.index));
    const tok = m[0];
    let cls = null;
    if (tok[0] === '#') cls = 'c-com';
    else if (tok[0] === '"' || tok[0] === "'") cls = 'c-str';
    else if (/^\d/.test(tok)) cls = 'c-num';
    else if (PY_KEYWORDS.has(tok)) cls = 'c-kw';
    out.push(cls ? html`<span key=${i++} class=${cls}>${tok}</span>` : tok);
    last = re.lastIndex;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

const MAX_SHOWN_LINES = 700;

function PythonTab({ gen }) {
  const [script, setScript] = useState(null);
  const [error, setError] = useState(null);
  const [sec, setSec] = useState(null);
  useEffect(() => {
    let on = true;
    setScript(null);
    setError(null);
    getPythonScript().then((r) => { if (on) { setScript(r); setSec((r.sections && r.sections[0]?.id) || null); } }).catch((e) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [gen]);
  const lines = useMemo(() => (script ? script.code.split('\n') : []), [script]);
  if (error) return html`<${Notice} tone="critical">${error}<//>`;
  if (!script) return html`<${Spinner} label="Montando el script…" />`;
  const sections = script.sections && script.sections.length ? script.sections : [{ id: 'todo', title: 'Script completo', startLine: 1, endLine: lines.length }];
  const cur = sections.find((x) => x.id === sec) || sections[0];
  const from = Math.max(0, (cur.startLine || 1) - 1);
  const to = Math.min(lines.length, cur.endLine || lines.length);
  const shown = lines.slice(from, Math.min(to, from + MAX_SHOWN_LINES));
  const cut = to - from > MAX_SHOWN_LINES;
  const text = shown.join('\n');
  const guide = PYTHON_GUIDE?.sections?.[cur.id];
  const copyAll = async () => { toast((await copyText(script.code)) ? 'Código copiado al portapapeles.' : 'No se ha podido copiar. Descarga el archivo en su lugar.'); };
  return html`<div class="stack loose">
    <${Card} kicker="Entregable 2" title="El código Python que reproduce estas trayectorias"
      sub=${`${int(lines.length)} líneas · Python 3.9 o posterior, con numpy y scipy`}
      actions=${html`<${Button} small icon="copy" onClick=${copyAll}>Copiar todo<//>
        <${Button} small icon="download" variant="primary" onClick=${() => runExport(() => exportPython('zip'), 'Código descargado.')}>Descargar (.zip)<//>
        <${Button} small icon="download" onClick=${() => runExport(() => exportPython('txt'), 'Código descargado.')}>Como texto<//>`}>
      <${RichText} text=${PYTHON_GUIDE?.exactness || 'La aplicación calcula las trayectorias en tu navegador con su propio motor. Este script es una implementación independiente del mismo algoritmo, sobre el mismo generador aleatorio: con la misma receta y la misma semilla da las mismas cifras, salvo el redondeo numérico (unas nueve cifras significativas).'} />
      <${Notice} tone="info">La plataforma no permite descargar archivos <code>.py</code> sueltos: el script va dentro del .zip, junto a la receta y los históricos. «Como texto» lo baja con extensión <code>.txt</code>; cámbiala a <code>.py</code>.<//>
      <${KV} items=${[
        ['Para ejecutarlo', html`<code>python trayectorias.py --salida trayectorias.csv</code>`],
        ['Puedes cambiar', html`<code>--trayectorias N</code> y <code>--semilla S</code>`],
        ['No puedes cambiar', 'el número de puntos: la senda central viene fijada en la receta'],
      ]} />
      ${PYTHON_GUIDE?.howToRun ? html`<${Explain} title="Cómo ejecutarlo, paso a paso" text=${[PYTHON_GUIDE.requirements, PYTHON_GUIDE.howToRun, PYTHON_GUIDE.whatYouCanChange].filter(Boolean).join('\n\n')} />` : null}
    <//>
    <${Card} kicker="Para analizarlo" title="El script, parte por parte" flush>
      <div class="py-wrap">
        <nav class="py-nav" aria-label="Partes del script">
          ${sections.map((x) => html`<button type="button" class="py-nav-item" aria-current=${x.id === cur.id ? 'true' : null} onClick=${() => setSec(x.id)}>
            <span>${PYTHON_GUIDE?.sections?.[x.id]?.title || x.title}</span><span class="tiny faint num">${int((x.endLine || 0) - (x.startLine || 0) + 1)} líneas</span>
          </button>`)}
        </nav>
        <div class="py-main">
          ${guide ? html`<div class="py-explain"><${RichText} text=${guide.explain} /></div>` : null}
          <pre class="code" tabindex="0" aria-label=${`Código de la parte ${cur.title}`}>${highlightPython(text)}</pre>
          ${cut ? html`<p class="small muted" style="padding:0 var(--sp-4) var(--sp-3)">Se muestran las primeras ${int(MAX_SHOWN_LINES)} líneas de esta parte; el resto está en el archivo que descargues.</p>` : null}
        </div>
      </div>
    <//>
    <${AiBox} id="ia-python" title="Pregunta a Claude por el código"
      hint="Claude ve la parte del script que tienes abierta."
      presets=${['Explícame esta parte del código paso a paso.', '¿Cómo cambio el script para guardar también un Excel?', '¿Qué tendría que tocar para usar otra semilla y más trayectorias?']}
      extra=${() => `Parte del script «${cur.title}» (líneas ${from + 1}–${to}):\n${text.slice(0, 9000)}`} />
  </div>`;
}

// ── Informe ──────────────────────────────────────────────────────────────────

/**
 * Texto del informe con su marcado en línea (negrita, cursiva y fórmulas), leído con el mismo
 * analizador que usan las descargas: lo que el usuario haya escrito (nombres, notas) nunca se
 * interpreta como marcado.
 */
function Inline({ text }) {
  const render = (toks) => toks.map((t, i) => (t.t === 'text' ? t.v
    : t.t === 'math' ? html`<${Tex} key=${i} tex=${t.v} />`
      : t.t === 'b' ? html`<strong key=${i}>${render(t.c)}</strong>` : html`<em key=${i}>${render(t.c)}</em>`));
  return render(inlineTokens(String(text ?? '')));
}

function ReportBlock({ b }) {
  switch (b.type) {
    case 'heading': return b.level === 3 ? html`<h3>${b.text}</h3>` : html`<h4>${b.text}</h4>`;
    case 'p': return html`<p class="prose"><${Inline} text=${b.text} /></p>`;
    case 'list': return html`<div class="prose"><ul>${b.items.map((x, i) => html`<li key=${i}><${Inline} text=${x} /></li>`)}</ul></div>`;
    case 'kv': return html`<${KV} items=${b.items} />`;
    case 'table': return html`<div class="stack tight">${b.caption ? html`<div class="small muted">${b.caption}</div>` : null}
      <${DataTable} dense columns=${b.columns.map((c, i) => ({ key: String(i), label: c.label, num: c.align === 'right', render: (r) => r[i] }))} rows=${b.rows} /></div>`;
    case 'math': return html`<div class="prose"><${Tex} tex=${b.tex} block /></div>`;
    case 'note': return html`<${Notice} tone=${b.tone === 'warn' ? 'warn' : 'info'}><${Inline} text=${b.text} /><//>`;
    case 'figure': return html`<p class="small muted"><${Icon} name="chart" size=${13} /> Figura: ${b.caption} (se incluye en el HTML descargado).</p>`;
    default: return null;
  }
}

function ReportTab({ gen }) {
  const claude = useStore((s) => s.caps.claude);
  const [model, setModel] = useState(null);
  const [error, setError] = useState(null);
  const [summary, setSummary] = useState(null);
  const [writing, setWriting] = useState(false);
  const [sid, setSid] = useState(null);
  const ctl = useRef(null);
  useEffect(() => {
    let on = true;
    setModel(null);
    setError(null);
    getReport({ executiveSummary: summary }).then((m) => { if (on) { setModel(m); setSid((cur) => cur || m.sections[0]?.id); } }).catch((e) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [gen, summary]);
  useEffect(() => () => { if (ctl.current) ctl.current.abort(); }, []);
  const write = async () => {
    setWriting(true);
    ctl.current = new AbortController();
    try {
      const { renderMarkdown } = await import('../../engine/report.js');
      const base = await getReport({ executiveSummary: null });
      const text = await writeExecutiveSummary(renderMarkdown(base), { signal: ctl.current.signal });
      setSummary(text);
      toast('Resumen ejecutivo añadido al informe. Léelo antes de enviarlo: lo ha redactado Claude a partir del propio informe.');
    } catch (e) {
      if (!e || e.code !== 'cancelled') toast(claudeErrorMessage(e), 'critical');
    } finally {
      setWriting(false);
    }
  };
  if (error) return html`<${Notice} tone="critical">${error}<//>`;
  if (!model) return html`<${Spinner} label="Montando el informe…" />`;
  const cur = model.sections.find((s) => s.id === sid) || model.sections[0];
  return html`<div class="stack loose">
    <${Card} kicker="Entregable 3" title="El informe metodológico"
      sub="Qué se ha generado, con qué datos, qué decisiones se han tomado y con qué evidencia, y qué límites tiene."
      actions=${html`<${Button} small icon="download" variant="primary" onClick=${() => runExport(() => exportReport('html', { executiveSummary: summary }), 'Informe descargado.')}>Descargar HTML<//>
        <${Button} small icon="download" onClick=${() => runExport(() => exportReport('md', { executiveSummary: summary }), 'Informe descargado.')}>Markdown<//>`}>
      <${RichText} text=${deliverable('informe', 'whatItIs') || 'El informe se construye solo a partir de tu proyecto: cada decisión que has tomado en la aplicación, con la evidencia que la respalda, queda escrita. El HTML se puede abrir en cualquier navegador e imprimir a PDF.'} />
      ${claude === false ? null : html`<div class="row">
        ${writing ? html`<${Button} icon="stop" onClick=${() => ctl.current && ctl.current.abort()}>Parar<//><${Spinner} label="Claude está redactando el resumen…" />`
          : html`<${Button} variant="claude" icon="spark" onClick=${write}>${summary ? 'Volver a redactar el resumen ejecutivo' : 'Redactar el resumen ejecutivo con Claude'}<//>`}
        ${summary && !writing ? html`<${Button} small variant="ghost" icon="x" onClick=${() => setSummary(null)}>Quitar el resumen<//>` : null}
      </div>`}
    <//>
    <${Card} title=${model.title} sub=${model.subtitle} flush>
      <div class="report-tabs">
        <${Tabs} ariaLabel="Secciones del informe" value=${cur.id} onChange=${setSid}
          tabs=${model.sections.map((s) => ({ id: s.id, label: s.title, step: s.number ? String(s.number) : null }))} />
      </div>
      <div class="report-body">
        <h2>${cur.number ? `${cur.number}. ` : ''}${cur.title}</h2>
        ${cur.blocks.map((b, i) => html`<${ReportBlock} key=${`${cur.id}-${i}`} b=${b} />`)}
      </div>
    <//>
    <${AiBox} id="ia-informe" title="Pregunta a Claude por el modelo"
      presets=${['¿Qué puntos débiles tiene este modelo si me lo auditan?', 'Resume en cinco frases las decisiones de modelización.', '¿Qué limitaciones debería destacar a quien use estas trayectorias?']} />
  </div>`;
}

// ── Paquete ──────────────────────────────────────────────────────────────────

function PackageTab({ gen, busy }) {
  const s = gen.recipe.settings;
  const values = s.nPaths * s.nSteps * gen.recipe.variables.length;
  const [paths, setPaths] = useState(values <= 6_000_000);
  const items = [
    ['trayectorias.py', 'el script de Python, con la receta dentro'],
    ['receta.json', 'parámetros calibrados, dependencia, senda central y configuración'],
    ['datos/historicos.csv', 'los históricos de partida'],
    ['datos/trayectorias_largo.csv', values <= 6_000_000 ? 'las trayectorias generadas (opcional)' : 'no se incluyen por tamaño: genéralas con el script'],
    ['informe_metodologico.html y .md', 'el informe metodológico'],
    ['proyecto.json', 'el proyecto, para volver a abrirlo aquí'],
    ['LEEME.txt', 'qué es cada archivo y cómo reproducir las cifras'],
  ];
  return html`<${Card} kicker="Todo junto" title="El paquete reproducible"
    sub="Un solo .zip con todo lo necesario para repetir, auditar o continuar el ejercicio."
    actions=${html`<${Button} variant="primary" icon="download" busy=${!!busy} onClick=${() => runExport(() => exportPackage({ includePaths: paths }), 'Paquete descargado.')}>Descargar el paquete (.zip)<//>`}>
    ${busy ? html`<${Progress} value=${busy.progress} label=${busy.label} />` : null}
    <${RichText} text=${deliverable('paquete', 'whatItIs') || 'Quien reciba este paquete puede comprobar de dónde sale cada cifra: los datos de entrada, las decisiones (en el informe), los parámetros (en la receta) y el código que genera las trayectorias.'} />
    <${DataTable} dense columns=${[{ key: '0', label: 'Archivo', render: (r) => html`<code>${r[0]}</code>` }, { key: '1', label: 'Qué es', render: (r) => r[1] }]} rows=${items} />
    <${Toggle} id="pkg-paths" checked=${paths && values <= 6_000_000} disabled=${values > 6_000_000} onChange=${setPaths} label="Incluir las trayectorias generadas (CSV largo)" />
  <//>`;
}

// ── Pantalla ─────────────────────────────────────────────────────────────────

export default function Entregables() {
  const { project, generation, busy } = useStore((s) => ({ project: s.project, generation: s.runtime.generation, busy: s.runtime.busy.export || null }));
  const [tab, setTab] = useState('datos');
  const [generating, setGenerating] = useState(false);
  if (!project) return null;
  const fresh = !!generation && generation.key === generationKey(project);
  if (!fresh) {
    const ready = project.variables.length > 0 && project.variables.every(isModelled) && !!project.settings.freq;
    const run = async () => {
      setGenerating(true);
      try { await generate(); } catch (e) { if (!e.cancelled) toast(e.message || 'No se han podido generar las trayectorias.', 'critical'); } finally { setGenerating(false); }
    };
    return html`<${Screen} stepId="entregables" step=${5}>
      <${Empty} title=${generation ? 'Las trayectorias ya no corresponden a la configuración actual' : 'Todavía no hay trayectorias generadas'}
        text=${generation ? 'Has cambiado algo desde la última generación. Vuelve a generar para que los datos, el código y el informe digan lo mismo.' : 'Los entregables se preparan a partir de una generación. Las trayectorias no se guardan entre sesiones (se regeneran en segundos y, con la misma semilla, salen idénticas).'}>
        ${ready ? html`<${Button} variant="primary" icon="play" busy=${generating} onClick=${run}>Generar ahora (${int(project.settings.nPaths)} × ${stepsLabel(project.settings.nSteps, project.settings.freq)})<//>` : null}
        <${Button} variant=${ready ? 'default' : 'primary'} icon="chevronRight" onClick=${() => navigate('trayectorias')}>Ir a Trayectorias<//>
      <//>
    <//>`;
  }
  const gen = generation.value;
  const s = gen.recipe.settings;
  return html`<${Screen} stepId="entregables" step=${5}
    actions=${html`<${Pill} tone="good">${int(s.nPaths)} × ${stepsLabel(s.nSteps, s.freq)} · semilla ${s.seed}<//>`}>
    <${Tabs} ariaLabel="Entregables" value=${tab} onChange=${setTab} tabs=${[
      { id: 'datos', label: 'Datos', step: '1' }, { id: 'python', label: 'Código Python', step: '2' },
      { id: 'informe', label: 'Informe', step: '3' }, { id: 'paquete', label: 'Paquete completo' },
    ]} />
    ${tab === 'datos' ? html`<${DataTab} gen=${gen} busy=${busy} />` : null}
    ${tab === 'python' ? html`<${PythonTab} gen=${gen} />` : null}
    ${tab === 'informe' ? html`<${ReportTab} gen=${gen} />` : null}
    ${tab === 'paquete' ? html`<${PackageTab} gen=${gen} busy=${busy} />` : null}
  <//>`;
}

export { FREQS, num, Segmented, setUi };
