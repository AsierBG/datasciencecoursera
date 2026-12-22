// Claude dentro del laboratorio.
//
//   <Assistant />                        cajón de conversación (tutor con el contexto del proyecto)
//   <AiBox … />                          cajetín de IA incrustado en una pantalla
//   buildContext(state)                  resumen compacto de lo que hay en pantalla y en el proyecto
//   explainOnce(pregunta, opts)          → texto (respuesta suelta con el contexto actual)
//   suggestColumns(info)                 → [{ column, name, symbol, unit, category, canBeNegative, description }]
//   suggestVariableSetup(nombre, desc)   → { category, canBeNegative, unit, meanReverting, seasonal, spiky, notes }
//   writeExecutiveSummary(reportText)    → texto para el informe metodológico
//
// Cada llamada es independiente: Claude solo ve lo que se le envía aquí (instrucciones +
// contexto + conversación). Sus respuestas se pintan como texto enriquecido, nunca como HTML.

import { html, useEffect, useRef, useState } from '../../vendor/htm-preact.js';
import { ASSISTANT_PRIMER } from '../content/index.js';
import { FREQS, stepsLabel } from '../engine/core/time.js';
import { generationKey, getSeries, getState, setUi, useStore } from './store.js';
import { askClaude, askClaudeJson, claudeErrorMessage } from './platform.js';
import { Button, Icon, Notice, RichText } from './components.js';
import { auto, date, int, num, pct } from './fmt.js';

const FORMAT_RULES = `Formato de salida (obligatorio, la aplicación solo entiende esto): párrafos separados por una línea en blanco; listas con líneas que empiezan por "- "; **negrita**; *cursiva*; fórmulas en TeX entre $…$ (en línea) o $$…$$ (en bloque, en su propio párrafo). No uses encabezados (#), tablas, bloques de código ni HTML.`;

const RULES = `Eres el tutor de modelización integrado en la aplicación «Laboratorio de trayectorias». El usuario es un profesional del sector energético (electricidad, gas, materias primas) que usa la aplicación para generar trayectorias simuladas de variables de mercado: carga históricos, decide con ayuda cómo modelizar cada variable y su dependencia, y genera N trayectorias de H puntos. Quiere entender de verdad cada decisión metodológica, no solo obtener un fichero.

Cómo respondes:
- En castellano de España, tuteando, con frases cortas y directas. Primero la respuesta; después el porqué.
- Apóyate en los datos del CONTEXTO de la aplicación que acompaña a la pregunta (variables, diagnósticos, modelos, dependencia, trayectorias). Cita las cifras concretas que justifican lo que dices. Si un dato no está en el contexto, dilo y explica qué paso de la aplicación lo produce; no inventes cifras.
- Usa los nombres de la aplicación: las pantallas (Datos, Modelos —con sus pestañas Diagnóstico, Modelo y Validación—, Dependencia, Trayectorias, Entregables, Aprender) y los bloques del modelo (transformación, estacionalidad, media, volatilidad, innovaciones, saltos, senda central).
- Cuando recomiendes algo, di qué opción elegir en la aplicación y qué evidencia lo respalda. Si hay varias opciones razonables, di cuál elegirías tú y por qué.
- Señala los límites reales (pocos datos, incertidumbre de parámetros, riesgo de modelo) sin llenar la respuesta de advertencias.
- Sé breve: lo normal son 3 a 8 frases. Extiéndete solo si te piden una explicación a fondo.

${FORMAT_RULES}

Marco y vocabulario de la aplicación:
${ASSISTANT_PRIMER || ''}`;

// ── Contexto ─────────────────────────────────────────────────────────────────

const SCREEN_NAMES = {
  inicio: 'Inicio', datos: 'Datos', modelos: 'Modelos', dependencia: 'Dependencia',
  trayectorias: 'Trayectorias', entregables: 'Entregables', aprender: 'Aprender',
};
const TAB_NAMES = { diagnostico: 'Diagnóstico', modelo: 'Modelo', validacion: 'Validación' };

function fx(x, sig = 4) { return Number.isFinite(x) ? auto(x, sig) : 'n/d'; }

export function describeSpec(m) {
  if (!m) return 'sin modelo';
  if (m.family === 'det') return 'determinista';
  if (m.family === 'iid') return `distribución ${m.iid?.dist} (${m.iid?.draw === 'perPath' ? 'un valor por trayectoria' : 'un valor por paso'}), parámetros ${JSON.stringify(m.iid?.params || {})}`;
  const parts = [
    `transformación ${m.transform === 'log' ? 'logarítmica' : 'ninguna'}`,
    `estacionalidad ${m.seasonality ? (m.seasonality.components || []).join('+') || 'solo tendencia' : 'no'}`,
    `media ${m.mean === 'ar1' ? 'reversión a la media (ar1)' : 'paseo aleatorio (rw)'}`,
    `volatilidad ${m.vol}`,
    `innovaciones ${m.dist}`,
    `saltos ${m.jumps ? 'sí' : 'no'}`,
    `senda central ${m.drift?.mode || 'hist'}`,
  ];
  return parts.join('; ');
}

function describeFit(fit) {
  if (!fit) return 'sin calibrar';
  const d = fit.derived || {};
  const bits = [];
  const isLog = fit.spec?.transform === 'log';
  if (Number.isFinite(d.annualVol)) bits.push(isLog ? `volatilidad anualizada ${pct(d.annualVol, 1)}` : `volatilidad anualizada ${fx(d.annualVol, 3)} (en unidades de la variable, el modelo trabaja en niveles)`);
  if (Number.isFinite(d.halfLife)) bits.push(`semivida ${fx(d.halfLife, 3)} pasos`);
  if (Number.isFinite(d.longRunLevel)) bits.push(`nivel de largo plazo ${fx(d.longRunLevel)}`);
  if (Number.isFinite(d.persistence)) bits.push(`persistencia ${fx(d.persistence, 3)}`);
  if (Number.isFinite(d.jumpsPerYear)) bits.push(`${fx(d.jumpsPerYear, 3)} saltos/año`);
  if (Number.isFinite(d.annualDrift)) bits.push(`deriva anual ${fx(d.annualDrift, 3)}`);
  const p = fit.params || {};
  const pp = ['c', 'phi', 'sigma', 'omega', 'alpha', 'beta', 'gamma', 'lambda', 'nu'].filter((k) => Number.isFinite(p[k])).map((k) => `${k}=${fx(p[k], 4)}`);
  if (p.jump) pp.push(`saltos(λ=${fx(p.jump.lambda, 3)}, μ=${fx(p.jump.mu, 3)}, σ=${fx(p.jump.sigma, 3)})`);
  const rd = fit.residualDiagnostics || {};
  const res = [];
  if (rd.lbZ) res.push(`Ljung-Box residuos p=${fx(rd.lbZ.pValue, 3)}`);
  if (rd.lbZ2) res.push(`Ljung-Box residuos² p=${fx(rd.lbZ2.pValue, 3)}`);
  if (rd.jb) res.push(`Jarque-Bera residuos p=${fx(rd.jb.pValue, 3)}`);
  return `${bits.join(', ')}. Parámetros: ${pp.join(', ')}. logLik=${fx(fit.logLik, 6)}, AIC=${fx(fit.aic, 6)}, BIC=${fx(fit.bic, 6)}, n=${fit.nObs}${fit.converged === false ? ' (NO convergió)' : ''}. ${res.join('; ')}`;
}

function describeDiagnostics(dg) {
  if (!dg) return null;
  const f = dg.flags || {};
  const r = dg.returns || {};
  const lines = [];
  lines.push(`indicadores: estacionaria=${f.stationary}, reversión=${f.meanReverting}, efectos ARCH=${f.archEffects}, colas gruesas=${f.fatTails}, saltos=${f.jumps}, asimetría=${f.asymmetry}, estacionalidad=${f.seasonal}, muestra corta=${f.shortSample}, valores ≤ 0=${f.hasNonPositive}`);
  if (dg.level?.adf) lines.push(`ADF p=${fx(dg.level.adf.pValue, 3)}; KPSS p=${fx(dg.level.kpss?.pValue, 3)}; AR(1) φ=${fx(dg.level.ar1?.phi, 4)} (semivida ${fx(dg.level.ar1?.halfLifeSteps, 3)} pasos)`);
  if (r.describe) lines.push(`rendimientos (${r.kind}): volatilidad anualizada ${Number.isFinite(r.annualVol) ? pct(r.annualVol, 1) : 'n/d'}, asimetría ${fx(r.describe.skew, 3)}, exceso de curtosis ${fx(r.describe.kurt, 3)}; Jarque-Bera p=${fx(r.jb?.pValue, 3)}; ARCH-LM p=${fx(r.archLM?.pValue, 3)}; t ajustada ν=${fx(r.tFit?.nu, 3)}; saltos detectados ${r.jumps?.count ?? 'n/d'} (esperados bajo normal ${fx(r.jumps?.expected, 2)})`);
  const s = dg.seasonality || {};
  const seas = ['hod', 'dow', 'moy'].filter((k) => s[k]).map((k) => `${k}: fuerza ${fx(s[k].strength, 2)}, p=${fx(s[k].pValue, 3)}`);
  if (seas.length) lines.push(`estacionalidad: ${seas.join('; ')}`);
  return lines.join('\n    ');
}

/** Resumen de texto del estado de la aplicación para enviar a Claude (acotado en tamaño). */
export function buildContext(s = getState()) {
  const lines = [];
  lines.push(`Pantalla actual: ${SCREEN_NAMES[s.ui.route] || s.ui.route}${s.ui.route === 'modelos' ? ` · pestaña ${TAB_NAMES[s.ui.variableTab] || s.ui.variableTab}` : ''}`);
  const p = s.project;
  if (!p) { lines.push('No hay ningún proyecto abierto.'); return lines.join('\n'); }
  lines.push(`Proyecto: «${p.name}»${p.description ? ` — ${p.description}` : ''}`);
  const st = p.settings;
  lines.push(`Petición de trayectorias: ${int(st.nPaths)} trayectorias de ${st.freq ? stepsLabel(st.nSteps, st.freq) : `${st.nSteps} puntos`} (frecuencia ${FREQS[st.freq]?.label || 'sin definir'}), semilla ${st.seed}, inicio ${st.start?.mode === 'date' && st.start.date ? date(st.start.date) : 'tras el último dato'}`);
  lines.push('');
  lines.push(`Variables (${p.variables.length}):`);
  for (const v of p.variables) {
    const sel = v.id === s.ui.variableId ? ' [SELECCIONADA]' : '';
    const ser = getSeries(v.seriesId);
    const data = ser ? `${ser.y.length} datos ${FREQS[ser.freq]?.label || ''} de ${date(ser.t[0])} a ${date(ser.t[ser.t.length - 1])}, último valor ${fx(ser.y[ser.y.length - 1])}` : (v.kind === 'historical' ? 'sin datos cargados' : 'sin histórico');
    lines.push(`- ${v.symbol} — «${v.name}»${sel}${v.unit ? ` (${v.unit})` : ''}; tipo ${v.kind}; ${data}${v.description ? `; descripción: ${v.description}` : ''}`);
    lines.push(`    modelo: ${describeSpec(v.model)}`);
    if (v.fit) lines.push(`    calibración: ${describeFit(v.fit)}`);
    const dg = s.runtime.diagnostics[v.id]?.value;
    const dtxt = describeDiagnostics(dg);
    if (dtxt && (v.id === s.ui.variableId || p.variables.length <= 4)) lines.push(`    diagnóstico: ${dtxt}`);
    const rec = s.runtime.recommendations[v.id]?.value || v.advice;
    if (rec && v.id === s.ui.variableId) lines.push(`    consejero: recomienda ${rec.primary?.name || rec.name}; ${(rec.steps || []).map((x) => `${x.decision}→${x.label || x.choice}`).join(', ')}`);
    const bt = s.runtime.backtests[v.id]?.value;
    if (bt && bt.coverage) lines.push(`    backtest: ${bt.coverage.map((c) => `intervalo ${pct(c.nominal, 0)} cubre ${pct(c.empirical, 1)} (n=${c.n})`).join('; ')}`);
  }
  lines.push('');
  const d = p.dependence;
  const names = d.order.map((id) => p.variables.find((v) => v.id === id)?.symbol || id);
  lines.push(`Dependencia: modo ${d.mode}${d.mode === 't' ? ` (ν=${d.nu})` : ''}, método ${d.method}${d.manual ? ', matriz editada a mano' : d.estimated ? `, estimada con ${d.estimated.nObs} observaciones` : ', sin estimar'}`);
  if (names.length >= 2 && d.matrix.length === names.length) {
    const pairs = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) pairs.push(`${names[i]}–${names[j]}: ${num(d.matrix[i][j], 2)}`);
    lines.push(`  correlaciones de los shocks: ${pairs.slice(0, 30).join('; ')}`);
  }
  if (d.estimated?.tCopula) lines.push(`  cópula t ajustada: ν=${fx(d.estimated.tCopula.nu, 3)}`);
  lines.push('');
  const gen = s.runtime.generation;
  if (gen && gen.key === generationKey(p)) {
    lines.push('Trayectorias generadas y al día.');
    const sum = gen.value.summary;
    for (const v of p.variables) {
      const sv = sum?.variables?.[v.id];
      if (!sv) continue;
      const last = sv.bands.values.map((b) => b[b.length - 1]);
      const pi = (q) => sv.bands.p.indexOf(q);
      lines.push(`- ${v.symbol} al final del horizonte: P5 ${fx(last[pi(5)])}, mediana ${fx(last[pi(50)])}, P95 ${fx(last[pi(95)])}, media ${fx(sv.mean[sv.mean.length - 1])}`);
    }
    const bad = (gen.value.checks || []).filter((c) => c.ok === false);
    if (gen.value.checks) lines.push(`Comprobaciones de la simulación: ${gen.value.checks.length - bad.length} de ${gen.value.checks.length} dentro de tolerancia${bad.length ? `; fuera: ${bad.map((c) => c.label).slice(0, 6).join('; ')}` : ''}.`);
  } else {
    lines.push('Todavía no hay trayectorias generadas con la configuración actual.');
  }
  let text = lines.join('\n');
  if (text.length > 14000) text = `${text.slice(0, 14000)}\n[contexto recortado]`;
  return text;
}

// ── Llamadas sueltas ─────────────────────────────────────────────────────────

/** Una respuesta sin conversación, con el contexto actual (y `extra` si se pasa). */
export function explainOnce(question, opts = {}) {
  const { extra, ...rest } = opts;
  return askClaude([
    { role: 'user', content: RULES },
    { role: 'user', content: `CONTEXTO DE LA APLICACIÓN\n${buildContext()}${extra ? `\n\nDATOS ADICIONALES\n${extra}` : ''}\n\nPREGUNTA\n${question}` },
  ], rest);
}

/**
 * Interpreta las columnas de un fichero recién cargado y propone nombre, símbolo, unidad y
 * naturaleza para cada serie. info: { fileName, sheet, columns: [{ index, header, sample: [..] }] }.
 */
export function suggestColumns(info) {
  const cols = info.columns.map((c) => `- columna ${c.index}: cabecera «${c.header}»; primeros valores: ${c.sample.slice(0, 5).join(' | ')}`).join('\n');
  const prompt = `Un analista de mercados energéticos ha cargado un fichero con históricos para modelizarlos. Propón cómo nombrar y caracterizar cada columna de valores.

Fichero: ${info.fileName}${info.sheet ? ` (hoja ${info.sheet})` : ''}
Columnas de valores:
${cols}

Responde solo con un array JSON, un objeto por columna y en el mismo orden:
[{"column": índice, "name": nombre claro en castellano (p. ej. "Gas TTF Cal+1"), "symbol": identificador corto sin espacios ni acentos (p. ej. "P_gas"), "unit": unidad (p. ej. "€/MWh") o "", "category": "spot"|"future"|"spread"|"rate"|"volume"|"index"|"other", "canBeNegative": true|false, "description": una frase sobre qué es la serie}]
Si no puedes saber qué es una columna, usa su cabecera como nombre y category "other". No inventes unidades que no se deduzcan de la cabecera o de la magnitud de los valores.`;
  return askClaudeJson(prompt, { tier: 'default', cache: true });
}

/** Sugiere cómo caracterizar una variable a partir de su nombre y descripción. */
export function suggestVariableSetup(name, description) {
  const prompt = `Un analista de mercados energéticos va a modelizar esta variable para generar trayectorias simuladas.

Nombre: ${name}
Descripción: ${description || '(sin descripción)'}

Responde solo con un objeto JSON:
{"category": "spot"|"future"|"spread"|"rate"|"volume"|"index"|"other", "canBeNegative": true|false, "unit": unidad habitual o "", "meanReverting": true|false|null (¿es razonable esperar que vuelva a un nivel?), "seasonal": true|false|null, "spiky": true|false|null (¿son habituales los picos o saltos?), "notes": dos o tres frases en castellano sobre cómo suele comportarse esta variable y qué habrá que vigilar al modelizarla}`;
  return askClaudeJson(prompt, { tier: 'default', cache: true });
}

/**
 * Redacta el resumen ejecutivo del informe metodológico a partir del informe ya construido
 * (texto en Markdown). Devuelve texto enriquecido.
 */
export function writeExecutiveSummary(reportMarkdown, opts = {}) {
  const prompt = `Eres un analista cuantitativo sénior. A continuación tienes el informe metodológico (generado automáticamente) de un ejercicio de generación de trayectorias simuladas de variables de mercado. Redacta su RESUMEN EJECUTIVO en castellano de España, en registro formal e impersonal, para un lector que debe decidir si se fía de las trayectorias (dirección de riesgos, auditor de modelos).

Debe tener entre 150 y 280 palabras y decir, en este orden: qué se ha generado (variables, número de trayectorias, puntos y granularidad); con qué enfoque (cómo se ha modelizado cada variable y la dependencia, en una frase por variable o grupo de variables); qué evidencia sostiene las decisiones principales; y las dos o tres limitaciones que más pesan. Usa solo hechos y cifras que aparezcan en el informe; no inventes nada ni añadas recomendaciones genéricas.

${FORMAT_RULES}

INFORME
${String(reportMarkdown).slice(0, 60000)}`;
  return askClaude(prompt, { tier: 'default', ...opts });
}

// ── Cajetín de IA incrustado ─────────────────────────────────────────────────

/**
 * Cajetín para preguntar a Claude sin salir de la pantalla.
 * props: id (obligatorio, único), title, hint, placeholder,
 *        presets: [string | { label, question }],
 *        extra: string | () => string   datos adicionales para la pregunta (p. ej. el código que se está viendo),
 *        tier: 'default' | 'complex'
 */
export function AiBox({ id, title = 'Pregunta a Claude', hint, placeholder = 'Escribe tu pregunta…', presets = [], extra, tier }) {
  const claude = useStore((s) => s.caps.claude);
  const [text, setText] = useState('');
  const [asked, setAsked] = useState(null);
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ctl = useRef(null);
  useEffect(() => () => { if (ctl.current) ctl.current.abort(); }, []);

  const ask = async (question) => {
    const q = String(question || '').trim();
    if (!q || busy) return;
    setAsked(q);
    setAnswer('');
    setError(null);
    setBusy(true);
    setText('');
    ctl.current = new AbortController();
    try {
      const ex = typeof extra === 'function' ? extra() : extra;
      const out = await explainOnce(q, { signal: ctl.current.signal, onText: (t) => setAnswer(t), extra: ex, tier });
      setAnswer(out);
    } catch (e) {
      if (e && e.text) setAnswer(e.text);
      if (!e || e.code !== 'cancelled') setError(claudeErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const toDrawer = () => setUi({ assistantOpen: true, assistantSeed: asked && answer ? [{ role: 'user', content: asked }, { role: 'assistant', content: answer }] : null });

  if (claude === false) {
    return html`<div class="aibox off"><${Icon} name="spark" /><span class="small muted">El asistente de Claude se activa al abrir el laboratorio dentro de Claude. Todo lo demás funciona igual sin él.</span></div>`;
  }
  return html`<section class="aibox" aria-label=${title}>
    <div class="aibox-head"><${Icon} name="spark" /><strong>${title}</strong></div>
    ${hint ? html`<p class="small muted">${hint}</p>` : null}
    ${presets.length ? html`<div class="chat-suggest">${presets.map((p) => {
      const label = typeof p === 'string' ? p : p.label;
      const q = typeof p === 'string' ? p : p.question;
      return html`<button type="button" class="chip" disabled=${busy} onClick=${() => ask(q)}>${label}</button>`;
    })}</div>` : null}
    <form class="aibox-form" onSubmit=${(e) => { e.preventDefault(); ask(text); }}>
      <input id=${id} class="input" type="text" value=${text} placeholder=${placeholder} aria-label=${title}
        onInput=${(e) => setText(e.target.value)} />
      ${busy ? html`<${Button} icon="stop" onClick=${() => ctl.current && ctl.current.abort()}>Parar<//>`
        : html`<${Button} type="submit" icon="send" disabled=${!text.trim()}>Preguntar<//>`}
    </form>
    ${asked ? html`<div class="aibox-answer">
      <div class="chat-who">Tú</div><p class="aibox-q">${asked}</p>
      <div class="chat-who">Claude</div>
      ${answer ? html`<${RichText} text=${answer} />` : busy ? html`<span class="row tight muted small"><span class="spinner" />Pensando…</span>` : null}
      ${!busy && answer ? html`<div class="row tight"><${Button} small variant="ghost" icon="chevronRight" onClick=${toDrawer}>Seguir la conversación<//></div>` : null}
    </div>` : null}
    ${error ? html`<${Notice} tone="warn">${error}<//>` : null}
  </section>`;
}

// ── Cajón de conversación ────────────────────────────────────────────────────

const SUGGESTIONS = {
  inicio: ['¿Cómo funciona el laboratorio, paso a paso?', '¿Qué histórico me conviene cargar para simular 90 días?', '¿Qué decisiones voy a tener que tomar?'],
  datos: ['¿Cómo me conviene cargar los datos: un fichero o varios?', '¿Qué hago si mis series tienen distinta frecuencia?', '¿Cuánto histórico necesito para el horizonte que quiero?'],
  modelos: ['Interpreta el diagnóstico de la variable seleccionada.', '¿Qué modelo elegirías para esta variable y por qué?', '¿Están bien los residuos del modelo calibrado?', 'Explícame los parámetros calibrados en llano.'],
  dependencia: ['Interpreta la matriz de correlaciones.', '¿Cópula gaussiana o t para estas variables?', '¿Por qué se correlacionan los shocks y no los precios?'],
  trayectorias: ['¿Cuántas trayectorias necesito aquí?', '¿Cómo leo el abanico de percentiles?', '¿Es razonable este horizonte con mi histórico?', '¿Qué significan las comprobaciones que no cuadran?'],
  entregables: ['¿Qué formato de datos me conviene: largo o ancho?', '¿Cómo ejecuto el script de Python?', '¿Qué puntos débiles tiene este modelo si me lo auditan?'],
  aprender: ['Explícame GARCH con un ejemplo de precios de gas.', '¿Qué es una cópula y para qué la necesito?', '¿Por qué no vale la regla de la raíz del tiempo con reversión a la media?'],
};

let conversation = [];   // [{ role: 'user'|'assistant', content, error? }]

export function Assistant() {
  const { route, draft, autoSend, seed, claude } = useStore((s) => ({
    route: s.ui.route, draft: s.ui.assistantDraft, autoSend: s.ui.assistantAutoSend, seed: s.ui.assistantSeed, claude: s.caps.claude,
  }));
  const [turns, setTurns] = useState(conversation);
  const [text, setText] = useState('');
  const [streaming, setStreaming] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ctl = useRef(null);
  const bodyRef = useRef(null);

  const scrollDown = () => { const el = bodyRef.current; if (el) el.scrollTop = el.scrollHeight; };

  const send = async (question) => {
    const q = String(question || '').trim();
    if (!q || busy) return;
    setError(null);
    const history = conversation.filter((t) => !t.error).slice(-10);
    conversation = [...conversation, { role: 'user', content: q }];
    setTurns(conversation);
    setText('');
    setBusy(true);
    setStreaming('');
    ctl.current = new AbortController();
    const input = [
      { role: 'user', content: RULES },
      ...history.map((t) => ({ role: t.role, content: t.content })),
      { role: 'user', content: `CONTEXTO DE LA APLICACIÓN (estado actual)\n${buildContext()}\n\nPREGUNTA DEL USUARIO\n${q}` },
    ];
    try {
      const answer = await askClaude(input, { signal: ctl.current.signal, onText: (t) => { setStreaming(t); scrollDown(); } });
      conversation = [...conversation, { role: 'assistant', content: answer }];
    } catch (e) {
      if (e && e.text) conversation = [...conversation, { role: 'assistant', content: e.text, error: true }];
      if (!e || e.code !== 'cancelled') setError(claudeErrorMessage(e));
    } finally {
      setTurns(conversation);
      setStreaming(null);
      setBusy(false);
      setTimeout(scrollDown, 30);
    }
  };

  useEffect(() => {
    if (seed) {
      conversation = [...conversation, ...seed];
      setTurns(conversation);
      setUi({ assistantSeed: null });
    }
  }, [seed]);

  useEffect(() => {
    if (draft) {
      if (autoSend) send(draft); else setText(draft);
      setUi({ assistantDraft: '', assistantAutoSend: false });
    }
  }, [draft, autoSend]);

  useEffect(() => { scrollDown(); }, [turns.length]);

  const stop = () => { if (ctl.current) ctl.current.abort(); };
  const clear = () => { conversation = []; setTurns([]); setError(null); };
  const chips = SUGGESTIONS[route] || SUGGESTIONS.inicio;

  return html`<aside class="drawer" role="complementary" aria-label="Asistente Claude">
    <header class="drawer-head">
      <${Icon} name="spark" /><h2>Claude, tu tutor de modelización</h2>
      ${turns.length ? html`<${Button} small variant="ghost" icon="refresh" title="Empezar una conversación nueva" onClick=${clear} />` : null}
      <${Button} variant="ghost" icon="x" title="Cerrar" onClick=${() => setUi({ assistantOpen: false })} />
    </header>
    <div class="drawer-body" ref=${bodyRef}>
      ${claude === false ? html`<${Notice} tone="warn">El asistente funciona cuando abres el laboratorio dentro de Claude y le das permiso para responder. El resto de la aplicación funciona igual sin él.<//>` : null}
      ${turns.length === 0 && !busy ? html`<div class="stack">
        <${RichText} text=${'Pregúntame lo que quieras sobre lo que tienes en pantalla. Veo el resumen de tu proyecto (las variables, los diagnósticos, los modelos calibrados y las trayectorias) y te respondo con esas cifras.'} />
        <div class="chat-suggest">${chips.map((c) => html`<button type="button" class="chip" onClick=${() => send(c)}>${c}</button>`)}</div>
      </div>` : null}
      <div class="chat">
        ${turns.map((t, i) => html`<div key=${i} class=${`chat-msg ${t.role === 'user' ? 'user' : 'claude'}`}>
          <div class="chat-who">${t.role === 'user' ? 'Tú' : 'Claude'}</div>
          ${t.role === 'user' ? html`<div class="chat-text">${t.content}</div>`
            : html`<div class="chat-text"><${RichText} text=${t.content} />${t.error ? html`<p class="small muted">Respuesta interrumpida.</p>` : null}</div>`}
        </div>`)}
        ${busy ? html`<div class="chat-msg claude"><div class="chat-who">Claude</div>
          <div class="chat-text">${streaming ? html`<${RichText} text=${streaming} />` : html`<span class="row tight muted small"><span class="spinner" />Pensando…</span>`}</div></div>` : null}
      </div>
      ${error ? html`<${Notice} tone="warn">${error}<//>` : null}
      ${turns.length > 0 && !busy ? html`<div class="chat-suggest">${chips.slice(0, 3).map((c) => html`<button type="button" class="chip" onClick=${() => send(c)}>${c}</button>`)}</div>` : null}
    </div>
    <footer class="drawer-foot">
      <textarea id="asistente-pregunta" class="textarea" rows="2" placeholder="Escribe tu pregunta…" value=${text}
        aria-label="Pregunta para Claude"
        onInput=${(e) => setText(e.target.value)}
        onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(text); } }}></textarea>
      <div class="row between">
        <span class="tiny faint">Claude ve el resumen de tu proyecto, no tus ficheros originales.</span>
        ${busy ? html`<${Button} small icon="stop" onClick=${stop}>Parar<//>` : html`<${Button} small variant="primary" icon="send" disabled=${!text.trim()} onClick=${() => send(text)}>Enviar<//>`}
      </div>
    </footer>
  </aside>`;
}
