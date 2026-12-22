// Ficha de una variable en la pantalla Datos: sus metadatos, su histórico, lo que dicen los
// datos y las herramientas que los cambian (recortar, rellenar huecos, cambiar de frecuencia,
// sustituir). Todo cambio de datos pasa por actions.replaceVariableSeries, que lo anota.

import { html, useEffect, useMemo, useRef, useState } from '../../../../vendor/htm-preact.js';
import { FREQS, nextTime } from '../../../engine/core/time.js';
import { fillGaps, resample, seriesStats, trimRange } from '../../../io/series.js';
import { navigate, removeVariable, updateVariable, useStore } from '../../store.js';
import { replaceVariableSeries } from '../../actions.js';
import { suggestVariableSetup } from '../../assistant.js';
import { claudeErrorMessage } from '../../platform.js';
import {
  Button, Card, ConfirmButton, Evidence, Explain, Icon, Notice, NumberInput, Pill, RichText, Segmented, Select, Stat, Stats,
  TextArea, TextInput, Toggle, toast,
} from '../../components.js';
import { LineChart, Sparkline } from '../../charts.js';
import { auto, date, dateFor, int } from '../../fmt.js';
import { listDetected, readSources, sourceOf } from './importar.js';
import {
  AGG_HELP, AGG_OPTIONS, AGG_TEXT, CATEGORY_HINT, CATEGORY_LABEL, CATEGORY_OPTIONS, KIND_LABEL, coarserThan, defaultAgg, freqLow, freqName,
  fromDateInput, nextPaint, periodText, spanText, symbolProblem, toDateInput,
} from './comun.js';

const DAY = 86_400_000;

/** Primer índice con t[i] >= x (t ordenado). */
function lowerBound(t, x) {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Huecos de la serie: cuántos hay, cuántos pasos faltan y cuál es el más largo. */
function gapProfile(series) {
  const { t, freq } = series;
  const out = { gaps: 0, steps: 0, longest: 0, longestFrom: NaN, longestTo: NaN };
  if (!freq || !FREQS[freq] || t.length < 2) return out;
  let guard = 0;
  for (let i = 1; i < t.length; i++) {
    let g = nextTime(t[i - 1], freq);
    if (t[i] <= g + 1000) continue;
    let k = 0;
    while (g < t[i] - 1000 && guard < 3_000_000) { k++; guard++; g = nextTime(g, freq); }
    out.gaps++;
    out.steps += k;
    if (k > out.longest) { out.longest = k; out.longestFrom = t[i - 1]; out.longestTo = t[i]; }
  }
  return out;
}

/**
 * Saltos atípicos entre un dato y el siguiente: variaciones a más de 8 veces la dispersión
 * típica (mediana y MAD, que no se dejan arrastrar por los propios picos).
 */
function outlierProfile(series) {
  const { t, y } = series;
  const n = y.length;
  if (n < 20) return null;
  const d = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) d[i - 1] = y[i] - y[i - 1];
  const sorted = Float64Array.from(d).sort();
  const med = sorted[(n - 1) >> 1];
  const dev = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) dev[i] = Math.abs(d[i] - med);
  dev.sort();
  const mad = dev[(n - 1) >> 1] * 1.4826;
  if (!(mad > 0)) return null;
  let count = 0;
  let worst = -1;
  let worstZ = 0;
  for (let i = 0; i < n - 1; i++) {
    const z = Math.abs(d[i] - med) / mad;
    if (z > 8) { count++; if (z > worstZ) { worstZ = z; worst = i; } }
  }
  return { count, share: count / (n - 1), at: worst >= 0 ? t[worst + 1] : NaN, from: worst >= 0 ? y[worst] : NaN, to: worst >= 0 ? y[worst + 1] : NaN };
}

function plural(n, one, many) {
  return `${int(n)} ${n === 1 ? one : many}`;
}

// ── Metadatos ────────────────────────────────────────────────────────────────

function MetaForm({ variable, otherSymbols, stats }) {
  const [name, setName] = useState(variable.name);
  const [symbol, setSymbol] = useState(variable.symbol);
  useEffect(() => { setName(variable.name); }, [variable.name]);
  useEffect(() => { setSymbol(variable.symbol); }, [variable.symbol]);
  const taken = useMemo(() => new Set(otherSymbols ? otherSymbols.split('|') : []), [otherSymbols]);
  const symErr = symbol === variable.symbol ? null : symbolProblem(symbol, taken);
  const nameErr = name.trim() ? null : 'Ponle un nombre.';
  const id = variable.id;
  const neg = variable.nature?.canBeNegative === true;
  return html`<div class="dvar-form">
    <${TextInput} id="var-nombre" label="Nombre" value=${name} maxLength=${60} error=${nameErr}
      onInput=${(v) => { setName(v); if (v.trim()) updateVariable(id, (x) => { x.name = v.trim(); }); }} />
    <${TextInput} id="var-simbolo" label="Símbolo" mono value=${symbol} maxLength=${28} error=${symErr}
      hint="Nombre de su columna en los datos, el código Python y el informe."
      onInput=${(v) => { const s = v.trim(); setSymbol(s); if (s !== variable.symbol && !symbolProblem(s, taken)) updateVariable(id, (x) => { x.symbol = s; }); }} />
    <${TextInput} id="var-unidad" label="Unidad" value=${variable.unit} maxLength=${16} placeholder="€/MWh"
      onInput=${(v) => updateVariable(id, (x) => { x.unit = v; })} />
    <${Select} id="var-naturaleza" label="Naturaleza" value=${variable.nature?.category || 'other'} options=${CATEGORY_OPTIONS}
      onChange=${(v) => updateVariable(id, (x) => { x.nature = { ...x.nature, category: v }; })} />
    <p class="wide tiny faint">${CATEGORY_HINT}</p>
    <div class="wide stack tight">
      <${Toggle} id="var-negativa" checked=${neg} label="Puede tomar valores negativos"
        onChange=${(v) => updateVariable(id, (x) => { x.nature = { ...x.nature, canBeNegative: v }; })} />
      <span class="small muted">${neg ? 'Se modelizará en niveles, sin logaritmos.' : 'Si es siempre positiva se puede modelizar en logaritmos, que impiden trayectorias negativas.'}
        ${stats && stats.negatives > 0 && !neg ? html` <strong>Ojo: el histórico tiene ${plural(stats.negatives, 'valor negativo', 'valores negativos')}.</strong>` : null}</span>
    </div>
    <div class="wide"><${TextArea} id="var-descripcion" label="Descripción" rows=${2} value=${variable.description}
      placeholder="Qué es y de dónde sale. Aparece en el informe y da contexto a Claude."
      onInput=${(v) => updateVariable(id, (x) => { x.description = v; })} /></div>
  </div>`;
}

// ── Lo que dicen los datos ───────────────────────────────────────────────────

function qualityFacts(variable, series, stats, gaps, outliers) {
  const items = [];
  const unitWord = FREQS[series.freq] || { unit: 'paso', units: 'pasos' };
  const imp = series.source?.imported || null;
  items.push({
    label: `${int(stats.n)} datos de frecuencia ${freqLow(series.freq)}: ${spanText(stats.start, stats.end)} de historia.${stats.n < 100 ? ' Son pocos: los parámetros se estimarán con mucha incertidumbre.' : ''}`,
    value: int(stats.n), verdict: stats.n < 100 ? 'warn' : 'good',
  });
  if (gaps.gaps === 0) items.push({ label: 'Sin huecos: no falta ningún paso entre el primer dato y el último.', value: '0', verdict: 'good' });
  else {
    items.push({
      label: `${plural(gaps.gaps, 'hueco', 'huecos')}: ${gaps.steps === 1 ? `falta 1 ${unitWord.unit}` : `faltan ${int(gaps.steps)} ${unitWord.units}`}. El más largo, de ${plural(gaps.longest, unitWord.unit, unitWord.units)}, empieza tras el ${dateFor(gaps.longestFrom, series.freq)}.${series.freq === 'B' ? ' En una serie de días laborables suelen ser festivos.' : ''}`,
      value: int(gaps.steps), verdict: gaps.longest > 5 ? 'warn' : 'info',
    });
  }
  if (imp && imp.duplicates > 0) {
    const how = { mean: 'se tomó la media', last: 'se conservó el último valor', first: 'se conservó el primer valor' }[imp.duplicatesPolicy] || 'se fundieron en un dato';
    items.push({ label: `Al cargar había ${plural(imp.duplicates, 'marca de tiempo repetida', 'marcas de tiempo repetidas')}: ${how}.${imp.fallDays ? ' Es lo normal en la hora repetida del cambio de hora de octubre.' : ''}`, value: int(imp.duplicates), verdict: 'info' });
  }
  if (imp && imp.missing > 0) items.push({ label: `Al cargar ${imp.missing === 1 ? 'se descartó 1 fila sin dato' : `se descartaron ${int(imp.missing)} filas sin dato`}${imp.invalid ? ` (${int(imp.invalid)} con texto en lugar de número)` : ''}.`, value: int(imp.missing), verdict: 'info' });
  if (imp && imp.springDays > 0) items.push({ label: `${plural(imp.springDays, 'día', 'días')} de 23 horas (cambio de hora de marzo): la hora 02:00 no existe y queda como hueco.`, value: int(imp.springDays), verdict: 'info' });
  if (stats.negatives > 0) {
    items.push({ label: `${plural(stats.negatives, 'valor negativo', 'valores negativos')}${stats.zeros ? ` y ${plural(stats.zeros, 'cero', 'ceros')}` : ''}: no admite logaritmos. El modelo trabajará en niveles y las trayectorias podrán ser negativas.`, value: int(stats.negatives + stats.zeros), verdict: 'warn' });
  } else if (stats.zeros > 0) {
    items.push({ label: `${plural(stats.zeros, 'valor igual a cero', 'valores iguales a cero')}: no admite logaritmos tal cual (el logaritmo de cero no existe).`, value: int(stats.zeros), verdict: 'warn' });
  } else {
    items.push({ label: 'Todos los valores son positivos: admite logaritmos, que es lo habitual en precios.', value: 'sí', verdict: 'good' });
  }
  if (outliers && outliers.count > 0) {
    items.push({
      label: `${plural(outliers.count, 'salto atípico', 'saltos atípicos')} entre un dato y el siguiente (más de 8 veces la variación habitual). El mayor, el ${dateFor(outliers.at, series.freq)}: de ${auto(outliers.from)} a ${auto(outliers.to)}. ${outliers.share > 0.01 ? 'Son frecuentes: es una serie con picos, y el modelo tendrá que recogerlos.' : 'Un pico real se queda; un error de carga se corrige en el archivo de origen.'}`,
      value: int(outliers.count), verdict: 'info',
    });
  } else if (outliers) {
    items.push({ label: 'Sin saltos atípicos entre un dato y el siguiente.', value: '0', verdict: 'good' });
  }
  if (imp && imp.resampled) items.push({ label: `Se agregó al cargarla: de ${imp.resampled.from ? freqLow(imp.resampled.from) : 'intervalos irregulares'} a ${freqLow(imp.resampled.to)} con ${AGG_TEXT[imp.resampled.agg] || imp.resampled.agg}.`, value: '', verdict: 'info' });
  return items;
}

// ── Herramientas ─────────────────────────────────────────────────────────────

function TrimTool({ variable, series, onMarks }) {
  const n = series.t.length;
  const first = series.t[0];
  const last = series.t[n - 1];
  const [from, setFrom] = useState(toDateInput(first));
  const [to, setTo] = useState(toDateInput(last));
  const fromMs = fromDateInput(from);
  const toMs = fromDateInput(to);
  const valid = fromMs !== null && toMs !== null && fromMs <= toMs;
  const lo = valid ? lowerBound(series.t, fromMs) : 0;
  const hi = valid ? lowerBound(series.t, toMs + DAY) : n;
  const kept = Math.max(0, hi - lo);
  useEffect(() => {
    onMarks(valid ? [fromMs > first ? { t: fromMs, label: 'desde' } : null, toMs + DAY <= last ? { t: toMs, label: 'hasta' } : null].filter(Boolean) : []);
    return () => onMarks([]);
  }, [fromMs, toMs, valid]);
  const presets = [['Últimos 6 meses', 183], ['Último año', 365], ['Últimos 2 años', 730], ['Últimos 3 años', 1096]]
    .filter(([, d]) => last - d * DAY > first);
  const apply = () => {
    const out = trimRange(series, fromMs, toMs + DAY - 1);
    replaceVariableSeries(variable.id, { t: out.t, y: out.y, freq: series.freq },
      `Se recorta el histórico al periodo ${date(out.t[0])} – ${date(out.t[out.t.length - 1])}: de ${int(n)} a ${int(out.t.length)} datos.`);
    toast(`Histórico recortado: quedan ${int(out.t.length)} datos. Su modelo habrá que volver a calibrarlo.`);
  };
  return html`<div class="dtool" id="var-recorte">
    <p class="dprose">Un tramo antiguo con otro régimen (otra regulación, la crisis de precios de 2022) entra en la volatilidad y en el nivel que se calibran. Si ese pasado ya no representa lo que quieres simular, déjalo fuera. A cambio, con menos datos los parámetros salen menos precisos.</p>
    <div class="dtool-grid">
      <div class="field"><label for="var-recorte-desde">Desde</label>
        <input id="var-recorte-desde" class="input" type="date" value=${from} min=${toDateInput(first)} max=${toDateInput(last)}
          onInput=${(e) => setFrom(e.target.value)} /></div>
      <div class="field"><label for="var-recorte-hasta">Hasta</label>
        <input id="var-recorte-hasta" class="input" type="date" value=${to} min=${toDateInput(first)} max=${toDateInput(last)}
          onInput=${(e) => setTo(e.target.value)} /></div>
    </div>
    ${presets.length ? html`<div class="chat-suggest">
      ${presets.map(([label, d]) => html`<button type="button" class="chip" onClick=${() => { setFrom(toDateInput(last - d * DAY)); setTo(toDateInput(last)); }}>${label}</button>`)}
      <button type="button" class="chip" onClick=${() => { setFrom(toDateInput(first)); setTo(toDateInput(last)); }}>Todo</button>
    </div>` : null}
    ${!valid ? html`<${Notice} tone="warn">Indica dos fechas, la primera anterior a la segunda.<//>`
      : kept < 3 ? html`<${Notice} tone="warn">En ese periodo ${kept === 0 ? 'no queda ningún dato' : 'quedan menos de 3 datos'}. Amplíalo.<//>`
        : html`<p class="small" role="status">Te quedarías con <strong class="num">${int(kept)}</strong> de ${int(n)} datos (${periodText(series.t[lo], series.t[hi - 1], series.freq)}).
          ${kept < n ? ` Se descartan ${int(n - kept)}.` : ' No se descarta nada.'}${kept < 100 && kept < n ? ' Son pocos para calibrar con fiabilidad.' : ''}</p>`}
    <div class="row">
      <${Button} id="var-recorte-aplicar" variant="primary" icon="check" disabled=${!valid || kept < 3 || kept === n} onClick=${apply}>Recortar a este periodo<//>
      <span class="small muted">No se puede deshacer aquí: para recuperar lo descartado hay que volver a cargar el archivo.</span>
    </div>
  </div>`;
}

function FillTool({ variable, series, gaps }) {
  const [method, setMethod] = useState('linear');
  const unitWord = FREQS[series.freq] || { unit: 'paso', units: 'pasos' };
  if (gaps.gaps === 0) {
    return html`<div class="dtool" id="var-huecos"><${Notice} tone="good">No hay huecos que rellenar: la serie tiene todos los pasos entre su primer dato y el último.<//></div>`;
  }
  const apply = () => {
    try {
      const out = fillGaps(series, method);
      replaceVariableSeries(variable.id, { t: out.t, y: out.y, freq: out.freq || series.freq },
        `Se rellenan ${plural(gaps.gaps, 'hueco', 'huecos')} (${int(out.stats.filled)} puntos) ${method === 'linear' ? 'interpolando entre el dato anterior y el siguiente' : 'repitiendo el último valor conocido'}.`);
      toast(`Huecos rellenos: ${int(out.stats.filled)} puntos añadidos.`);
    } catch (e) {
      toast(e.message || 'No se han podido rellenar los huecos.', 'critical');
    }
  };
  return html`<div class="dtool" id="var-huecos">
    <p class="dprose">Rellenar es inventar datos. Hazlo solo con huecos cortos, como la hora que no existe en el cambio de hora de marzo o un festivo suelto. Repetir el último valor fabrica pasos de variación cero y rebaja la volatilidad; interpolar la suaviza.</p>
    <p class="small">La serie tiene <strong>${plural(gaps.gaps, 'hueco', 'huecos')}</strong> (${plural(gaps.steps, `${unitWord.unit} sin dato`, `${unitWord.units} sin dato`)}).
      El más largo es de ${plural(gaps.longest, unitWord.unit, unitWord.units)}, entre el ${dateFor(gaps.longestFrom, series.freq)} y el ${dateFor(gaps.longestTo, series.freq)}.</p>
    ${gaps.longest > 5 ? html`<${Notice} tone="warn">Un hueco de ${plural(gaps.longest, unitWord.unit, unitWord.units)} es largo. Antes de rellenarlo, valora recortar el periodo para dejarlo fuera.<//>` : null}
    <div id="var-huecos-metodo"><${Segmented} label="Cómo rellenar" value=${method} onChange=${setMethod}
      options=${[{ value: 'linear', label: 'Interpolar entre los datos vecinos' }, { value: 'ffill', label: 'Repetir el último valor' }]} /></div>
    <div class="row"><${Button} id="var-huecos-aplicar" variant="primary" icon="check" onClick=${apply}>Rellenar ${plural(gaps.steps, 'punto', 'puntos')}<//></div>
  </div>`;
}

function FreqTool({ variable, series, projectFreq, others }) {
  const options = coarserThan(series.freq);
  const [to, setTo] = useState(() => (options.includes(projectFreq) ? projectFreq : options[0] || null));
  const [agg, setAgg] = useState(defaultAgg(variable.nature?.category));
  const after = useMemo(() => {
    if (!to) return null;
    try { return resample(series, to, agg); } catch { return null; }
  }, [series, to, agg]);
  if (!options.length) {
    return html`<div class="dtool" id="var-frecuencia"><${Notice} tone="info">La serie ya es anual: no hay una frecuencia más gruesa a la que llevarla.<//></div>`;
  }
  const apply = () => {
    if (!after) return;
    replaceVariableSeries(variable.id, { t: after.t, y: after.y, freq: to },
      `Se agrega de frecuencia ${freqLow(series.freq)} a ${freqLow(to)} tomando ${AGG_TEXT[agg]} de cada intervalo: de ${int(series.y.length)} a ${int(after.y.length)} datos.`);
    toast(`«${variable.name}» pasa a frecuencia ${freqLow(to)}: ${int(after.y.length)} datos.`);
  };
  return html`<div class="dtool" id="var-frecuencia">
    <p class="dprose">Solo se puede ir hacia una frecuencia más gruesa: cada intervalo se resume en un dato. No se puede afinar una serie, porque habría que inventar lo que pasó dentro de cada intervalo. Una frecuencia más gruesa de la necesaria tira información; una más fina multiplica los puntos y obliga a modelizar el perfil intradiario.</p>
    <div class="dtool-grid">
      <${Select} id="var-frecuencia-destino" label=${`De ${freqLow(series.freq)} a`} value=${to} onChange=${setTo}
        options=${options.map((f) => ({ value: f, label: FREQS[f].label }))} />
      <div id="var-frecuencia-agregacion"><${Segmented} label="Cada intervalo se resume con" value=${agg} onChange=${setAgg} options=${AGG_OPTIONS} /></div>
    </div>
    <${RichText} class="small" text=${AGG_HELP} />
    ${after ? html`<p class="small" role="status">Quedarían <strong class="num">${int(after.y.length)}</strong> datos (ahora hay ${int(series.y.length)})${after.stats?.partialBuckets ? `; ${plural(after.stats.partialBuckets, 'intervalo incompleto', 'intervalos incompletos')}, normalmente el primero y el último` : ''}.</p>` : null}
    ${others === 0 ? html`<${Notice} tone="info">Es la única variable con datos: la frecuencia del proyecto pasará a ser ${freqLow(to)}.<//>`
      : to === projectFreq ? html`<${Notice} tone="good">Quedará en la frecuencia del proyecto (${freqLow(projectFreq)}).<//>`
        : html`<${Notice} tone="warn">El proyecto trabaja en frecuencia ${freqLow(projectFreq)}. Esta variable quedará distinta de las demás y habrá que igualarlas en «Una sola frecuencia».<//>`}
    <div class="row"><${Button} id="var-frecuencia-aplicar" variant="primary" icon="check" disabled=${!after || after.y.length < 3} onClick=${apply}>Pasar a ${to ? freqLow(to) : '…'}<//></div>
  </div>`;
}

function ReplaceTool({ variable, series }) {
  const inputRef = useRef(null);
  const [state, setState] = useState({ busy: false, error: null, found: null, pick: 0, fileName: '' });
  const onFile = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    setState({ busy: true, error: null, found: null, pick: 0, fileName: f.name });
    await nextPaint();
    try {
      const entries = await readSources([f]);
      const bad = entries.find((x) => !x.ok);
      const found = listDetected(entries).filter((x) => x.row.series.freq && x.row.series.stats.n >= 3);
      if (!found.length) throw new Error(bad ? bad.error : 'No se ha encontrado ninguna serie con fechas y valores en ese archivo. Cárgalo desde «Cargar históricos», donde puedes corregir cómo se lee.');
      setState({ busy: false, error: null, found, pick: 0, fileName: f.name });
    } catch (err) {
      setState({ busy: false, error: err.message || 'No se ha podido leer el archivo.', found: null, pick: 0, fileName: f.name });
    }
  };
  const cur = state.found ? state.found[Math.min(state.pick, state.found.length - 1)] : null;
  const s = cur ? cur.row.series : null;
  const apply = () => {
    replaceVariableSeries(variable.id, { t: s.t, y: s.y, freq: s.freq, source: sourceOf(cur.file, cur.sheet, cur.table, s) },
      `Se sustituyen los datos por los de ${cur.file.name}${s.source?.column ? `, columna «${s.source.column}»` : ''}: ${int(s.y.length)} datos, frecuencia ${freqLow(s.freq)} (antes ${int(series ? series.y.length : 0)}).`);
    toast(`Datos de «${variable.name}» sustituidos. Su modelo habrá que volver a calibrarlo.`);
    setState({ busy: false, error: null, found: null, pick: 0, fileName: '' });
  };
  return html`<div class="dtool" id="var-sustituir">
    <p class="dprose">Carga un archivo más reciente o corregido. La variable conserva su nombre, su símbolo y el modelo elegido; solo cambia el histórico, y el modelo se vuelve a calibrar.</p>
    <input ref=${inputRef} id="var-sustituir-archivo" class="sr-only" type="file" accept=".csv,.txt,.tsv,.xlsx,.zip" onChange=${onFile} />
    <div class="row"><${Button} icon="upload" busy=${state.busy} onClick=${() => inputRef.current && inputRef.current.click()}>Elegir el archivo nuevo<//>
      ${state.fileName ? html`<span class="small muted">${state.fileName}</span>` : null}</div>
    ${state.error ? html`<${Notice} tone="critical">${state.error}<//>` : null}
    ${state.found && state.found.length > 1 ? html`<${Select} id="var-sustituir-serie" label="El archivo trae varias series: ¿cuál es?" value=${String(state.pick)}
      onChange=${(v) => setState({ ...state, pick: Number(v) })}
      options=${state.found.map((x, i) => ({ value: String(i), label: `${x.row.name} · ${int(x.row.series.stats.n)} datos` }))} />` : null}
    ${s ? html`<div class="dtool-preview">
      <${Sparkline} y=${s.y} width=${132} height=${34} ariaLabel="Datos nuevos" />
      <span class="small"><strong class="num">${int(s.stats.n)}</strong> datos · ${periodText(s.stats.start, s.stats.end, s.freq)} · ${freqName(s.freq)}</span>
    </div>` : null}
    ${s && series && s.freq !== series.freq ? html`<${Notice} tone="warn">Los datos nuevos son de frecuencia ${freqLow(s.freq)} y los actuales, ${freqLow(series.freq)}. Si los sustituyes, revisa después «Una sola frecuencia».<//>` : null}
    ${s ? html`<div class="row"><${Button} id="var-sustituir-aplicar" variant="primary" icon="check" onClick=${apply}>Sustituir los datos de «${variable.name}»<//></div>` : null}
  </div>`;
}

const TOOLS = [
  { id: 'trim', label: 'Recortar el periodo', icon: 'minus', dom: 'var-herr-recortar' },
  { id: 'fill', label: 'Rellenar huecos', icon: 'plus', dom: 'var-herr-huecos' },
  { id: 'freq', label: 'Cambiar de frecuencia', icon: 'refresh', dom: 'var-herr-frecuencia' },
  { id: 'replace', label: 'Sustituir los datos', icon: 'upload', dom: 'var-herr-sustituir' },
];

// ── Claude: cómo suele comportarse ───────────────────────────────────────────

function Behaviour({ variable }) {
  const [state, setState] = useState({ busy: false, error: null, out: null });
  const ask = async () => {
    setState({ busy: true, error: null, out: null });
    try {
      const out = await suggestVariableSetup(variable.name, [variable.description, variable.unit ? `Unidad: ${variable.unit}` : ''].filter(Boolean).join(' · '));
      if (!out || typeof out !== 'object') throw new Error('Claude no ha devuelto una respuesta utilizable.');
      setState({ busy: false, error: null, out });
    } catch (e) {
      setState({ busy: false, error: e && e.code ? claudeErrorMessage(e) : (e?.message || claudeErrorMessage(e)), out: null });
    }
  };
  const o = state.out;
  const cat = o && CATEGORY_LABEL[o.category] ? o.category : null;
  const neg = o && typeof o.canBeNegative === 'boolean' ? o.canBeNegative : null;
  const same = o && (cat === null || cat === variable.nature?.category) && (neg === null || neg === variable.nature?.canBeNegative);
  const traits = o ? [
    o.meanReverting === true ? 'suele volver a un nivel' : o.meanReverting === false ? 'no tiene un nivel al que volver' : null,
    o.seasonal === true ? 'con estacionalidad' : o.seasonal === false ? 'sin estacionalidad clara' : null,
    o.spiky === true ? 'con picos' : o.spiky === false ? 'sin picos habituales' : null,
  ].filter(Boolean) : [];
  return html`<div class="stack">
    <div class="row tight">
      <${Button} id="var-claude" small variant="claude" icon="spark" busy=${state.busy} onClick=${ask}>¿Cómo suele comportarse esta variable?<//>
      <span class="small muted">Claude responde por el nombre y la descripción, sin ver los datos.</span>
    </div>
    ${state.error ? html`<${Notice} tone="warn">${state.error}<//>` : null}
    ${o ? html`<div class="aibox-answer">
      <div class="chat-who">Claude</div>
      ${typeof o.notes === 'string' && o.notes ? html`<${RichText} text=${o.notes} />` : null}
      ${traits.length ? html`<div class="row tight">${traits.map((t) => html`<${Pill} tone="info" icon=${false}>${t}<//>`)}</div>` : null}
      ${cat || neg !== null ? html`<div class="row tight">
        <span class="small">Propone: ${cat ? html`naturaleza <strong>${CATEGORY_LABEL[cat].toLowerCase()}</strong>` : null}${cat && neg !== null ? ' y ' : ''}${neg !== null ? html`<strong>${neg ? 'puede ser negativa' : 'siempre positiva'}</strong>` : null}.</span>
        ${same ? html`<${Pill} tone="good">ya está así<//>` : html`<${Button} id="var-claude-aplicar" small icon="check" onClick=${() => {
          updateVariable(variable.id, (x) => { x.nature = { ...x.nature, ...(cat ? { category: cat } : {}), ...(neg !== null ? { canBeNegative: neg } : {}) }; },
            { decision: { scope: `variable:${variable.id}`, key: 'naturaleza', source: 'claude', title: `«${variable.name}» · naturaleza propuesta por Claude`, detail: `${cat ? `Naturaleza: ${CATEGORY_LABEL[cat].toLowerCase()}. ` : ''}${neg !== null ? `Puede ser negativa: ${neg ? 'sí' : 'no'}.` : ''}` } });
          toast('Naturaleza actualizada.');
        }}>Aplicar a la ficha<//>`}
      </div>` : null}
    </div>` : null}
  </div>`;
}

// ── Variables sin histórico ──────────────────────────────────────────────────

function describeIid(iid) {
  if (!iid) return 'una distribución';
  const names = { normal: 'normal', lognormal: 'lognormal', t: 't de Student', uniform: 'uniforme', triangular: 'triangular', pert: 'PERT', gamma: 'gamma', beta: 'beta', weibull: 'Weibull', exponential: 'exponencial', empirical: 'empírica', bernoulli: 'Bernoulli', poisson: 'Poisson' };
  const params = Object.entries(iid.params || {}).filter(([, v]) => Number.isFinite(v)).map(([k, v]) => `${k} = ${auto(v)}`).join(', ');
  return `una distribución ${names[iid.dist] || iid.dist}${params ? ` (${params})` : ''}, ${iid.draw === 'perPath' ? 'con un valor por trayectoria' : 'con un valor nuevo en cada paso'}`;
}

function NoHistory({ variable }) {
  const m = variable.model;
  const goModel = () => navigate('modelos', { variableId: variable.id, variableTab: 'modelo' });
  if (variable.kind === 'deterministic') {
    const curve = Array.isArray(m?.det?.points) && m.det.points.length > 0;
    return html`<div class="stack">
      <${Notice} tone="info">Variable determinista: toma el mismo valor en todas las trayectorias. No tiene histórico ni aleatoriedad.<//>
      ${curve ? html`<p class="small">Sigue una curva de ${int(m.det.points.length)} puntos definida en Modelos.</p>`
        : html`<${NumberInput} id="var-det-valor" label="Valor constante" value=${m?.det?.value ?? 0} unit=${variable.unit || null}
          hint="Para que cambie con el tiempo, define su curva en Modelos."
          onChange=${(x) => updateVariable(variable.id, (v) => { if (v.model && v.model.det) v.model.det.value = x; })} />`}
      <div class="row"><${Button} icon="chevronRight" onClick=${goModel}>Editar su curva en Modelos<//></div>
    </div>`;
  }
  return html`<div class="stack">
    <${Notice} tone="info">Variable sin histórico: su comportamiento lo defines tú con parámetros.<//>
    <p class="small">Ahora mismo se simula como ${m?.family === 'iid' ? describeIid(m.iid) : m?.family === 'dynamic' ? 'un proceso dinámico con parámetros indicados a mano' : 'un modelo por definir'}.</p>
    <div class="row"><${Button} variant="primary" icon="chevronRight" onClick=${goModel}>Definir sus parámetros en Modelos<//></div>
  </div>`;
}

// ── La ficha ─────────────────────────────────────────────────────────────────

/** props: variable, series (o null), onClose() */
export function VariableDetail({ variable, series, onClose }) {
  const { otherSymbols, projectFreq, others, log, claude } = useStore((s) => ({
    otherSymbols: s.project ? s.project.variables.filter((v) => v.id !== variable.id).map((v) => v.symbol.toLowerCase()).join('|') : '',
    projectFreq: s.project ? s.project.settings.freq : null,
    others: s.project ? s.project.variables.filter((v) => v.id !== variable.id && v.freq).length : 0,
    log: s.project ? s.project.decisions.filter((d) => d.scope === `variable:${variable.id}` && d.key === 'datos').map((d) => `${d.ts}\u0001${d.title}\u0001${d.detail || ''}`).join('\u0002') : '',
    claude: s.caps.claude,
  }));
  const [tool, setTool] = useState(null);
  const [marks, setMarks] = useState([]);
  const stats = useMemo(() => (series ? seriesStats(series.t, series.y, series.freq) : null), [series]);
  const gaps = useMemo(() => (series ? gapProfile(series) : null), [series]);
  const outliers = useMemo(() => (series ? outlierProfile(series) : null), [series]);
  const facts = useMemo(() => (series && stats ? qualityFacts(variable, series, stats, gaps, outliers) : []), [series, stats, gaps, outliers]);
  // El nombre de la serie del gráfico es fijo: así escribir en la ficha no vuelve a pintar miles de puntos.
  const chartSeries = useMemo(() => (series ? [{ name: 'Valor', t: series.t, y: series.y }] : []), [series]);
  const entries = log ? log.split('\u0002').map((x) => x.split('\u0001')) : [];
  const src = series?.source || null;
  const hist = variable.kind === 'historical' && series;
  const remove = () => { const name = variable.name; removeVariable(variable.id); toast(`Variable «${name}» eliminada.`); onClose(); };

  return html`<${Card} id="var-ficha" kicker="Ficha de la variable" title=${variable.name}
    sub=${html`<code>${variable.symbol}</code>${variable.unit ? ` · ${variable.unit}` : ''} · ${KIND_LABEL[variable.kind] || variable.kind}`}
    actions=${html`<${ConfirmButton} label="Eliminar variable" confirmLabel="Sí, eliminar la variable" onConfirm=${remove} />
      <${Button} small variant="ghost" icon="x" title="Cerrar la ficha" onClick=${onClose} />`}>
    <div class="dvar-top">
      <${MetaForm} variable=${variable} otherSymbols=${otherSymbols} stats=${stats} />
      <div class="stack">
        ${hist ? html`<${LineChart} title="Histórico" subtitle=${`${int(series.y.length)} datos · ${periodText(series.t[0], series.t[series.t.length - 1], series.freq)}`}
          series=${chartSeries} freq=${series.freq} unit=${variable.unit || ''} marks=${marks} height=${300}
          caption="Para acercarte a un tramo, arrastra el control de abajo o, en el móvil, pellizca sobre el gráfico. Busca cambios de nivel, picos y huecos antes de modelizar." />`
          : html`<${NoHistory} variable=${variable} />`}
      </div>
    </div>
    ${hist ? html`
      <${Stats} ruled>
        <${Stat} label="Último valor" value=${auto(series.y[series.y.length - 1])} unit=${variable.unit} sub=${dateFor(series.t[series.t.length - 1], series.freq)} />
        <${Stat} label="Rango" value=${`${auto(stats.min)} – ${auto(stats.max)}`} unit=${variable.unit} sub="mínimo y máximo" />
        <${Stat} label="Media" value=${auto(stats.mean)} unit=${variable.unit} sub=${`${freqName(series.freq)}: un dato por ${FREQS[series.freq]?.unit || 'paso'}`} />
      <//>
      <div class="stack tight">
        <h4>Lo que dicen los datos</h4>
        <${Evidence} items=${facts} />
        ${src && src.fileName ? html`<p class="tiny faint">Origen: ${src.fileName}${src.sheet ? `, hoja «${src.sheet}»` : ''}${src.column ? `, columna «${src.column}»` : ''}${src.label ? `, serie «${src.label}»` : ''}${src.importedAt ? ` · cargado el ${date(src.importedAt)}` : ''}.</p>` : null}
      </div>
      <div class="stack">
        <h4>Herramientas</h4>
        <p class="small muted">Cada una sustituye el histórico de la variable, queda anotada para el informe y obliga a calibrar su modelo de nuevo.</p>
        <div class="row tight" role="group" aria-label="Herramientas de datos">
          ${TOOLS.map((t) => html`<${Button} key=${t.id} id=${t.dom} small icon=${t.icon} aria-expanded=${String(tool === t.id)} aria-pressed=${String(tool === t.id)}
            onClick=${() => setTool(tool === t.id ? null : t.id)}>${t.label}<//>`)}
        </div>
        ${tool === 'trim' ? html`<${TrimTool} key=${series.id} variable=${variable} series=${series} onMarks=${setMarks} />` : null}
        ${tool === 'fill' ? html`<${FillTool} key=${series.id} variable=${variable} series=${series} gaps=${gaps} />` : null}
        ${tool === 'freq' ? html`<${FreqTool} key=${series.id} variable=${variable} series=${series} projectFreq=${projectFreq} others=${others} />` : null}
        ${tool === 'replace' ? html`<${ReplaceTool} key=${series.id} variable=${variable} series=${series} />` : null}
      </div>
      ${entries.length ? html`<${Explain} title=${`Cambios hechos a estos datos (${entries.length})`}>
        <ul>${entries.map(([ts, title, detail]) => html`<li><strong>${date(Number(ts))}</strong> · ${title}${detail ? html`. <span class="muted">${detail}</span>` : null}</li>`)}</ul>
      <//>` : null}
    ` : null}
    ${claude !== false ? html`<${Behaviour} key=${variable.id} variable=${variable} />` : null}
    <div class="row between">
      <span class="small muted"><${Icon} name="info" size=${13} /> Los cambios se guardan solos.</span>
      <${Button} small icon="chevronRight" onClick=${() => navigate('modelos', { variableId: variable.id })}>Modelizar esta variable<//>
    </div>
  <//>`;
}

