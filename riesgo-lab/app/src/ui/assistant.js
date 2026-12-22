// Claude dentro del laboratorio.
//
//   <Assistant />                       cajón de conversación (tutor con el contexto del proyecto)
//   buildContext(state)                 resumen compacto de lo que hay en pantalla y en el proyecto
//   suggestFormula(texto)               → { expr, aggregate, better, name, unit, explanation }
//   suggestVariableSetup(nombre, desc)  → { category, canBeNegative, unit, meanReverting, notes }
//   explainOnce(pregunta)               → texto (una respuesta suelta, sin conversación)
//
// Cada llamada es independiente: Claude solo ve lo que se le envía aquí (instrucciones +
// contexto + conversación). Sus respuestas se pintan como texto enriquecido, nunca como HTML.

import { html, useEffect, useRef, useState } from '../../vendor/htm-preact.js';
import { ASSISTANT_PRIMER } from '../content/index.js';
import { FREQS, stepsLabel } from '../engine/core/time.js';
import { getSeries, getState, scenarioKey, setUi, useStore } from './store.js';
import { askClaude, askClaudeJson, claudeErrorMessage } from './platform.js';
import { Button, Icon, Notice, RichText } from './components.js';
import { auto, date, num, pct } from './fmt.js';

const RULES = `Eres el tutor de riesgo cuantitativo integrado en la aplicación «Laboratorio de riesgo». El usuario es un profesional del sector energético (electricidad, gas, materias primas) que usa la aplicación para modelizar variables de mercado, simularlas con Monte Carlo y medir el riesgo de funciones objetivo. Quiere entender de verdad lo que hace, no solo obtener un número.

Cómo respondes:
- En castellano de España, tuteando, con frases cortas y directas. Primero la respuesta; después el porqué.
- Apóyate en los datos del CONTEXTO de la aplicación que acompaña a la pregunta (variables, diagnósticos, modelos, resultados). Cita las cifras concretas que justifican lo que dices. Si un dato no está en el contexto, dilo y explica qué paso de la aplicación lo produce; no inventes cifras.
- Usa los nombres de la aplicación: las pantallas (Variables, Dependencia, Simulación, Funciones objetivo, Resultados, Informe, Aprender) y los bloques del modelo (transformación, estacionalidad, media, volatilidad, innovaciones, saltos, deriva).
- Cuando recomiendes algo, di qué opción elegir en la aplicación y qué evidencia lo respalda. Si hay varias opciones razonables, di cuál elegirías tú y por qué.
- Señala los límites reales (pocos datos, incertidumbre de parámetros, riesgo de modelo) sin llenar la respuesta de advertencias.
- Sé breve: lo normal son 3 a 8 frases. Extiéndete solo si te piden una explicación a fondo.

Formato de salida (obligatorio, la aplicación solo entiende esto): párrafos separados por una línea en blanco; listas con líneas que empiezan por "- "; **negrita**; *cursiva*; fórmulas en TeX entre $…$ (en línea) o $$…$$ (en bloque, en su propio párrafo). No uses encabezados (#), tablas, bloques de código ni HTML.

Marco y vocabulario de la aplicación:
${ASSISTANT_PRIMER || ''}`;

// ── Contexto ─────────────────────────────────────────────────────────────────

const SCREEN_NAMES = {
  inicio: 'Inicio', variables: 'Variables (lista)', variable: 'Variable (detalle)', dependencia: 'Dependencia',
  simulacion: 'Simulación', funciones: 'Funciones objetivo', resultados: 'Resultados', informe: 'Informe', aprender: 'Aprender',
};

function fx(x, sig = 4) { return Number.isFinite(x) ? auto(x, sig) : 'n/d'; }

function describeSpec(m) {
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
    `deriva ${m.drift?.mode || 'hist'}`,
  ];
  return parts.join('; ');
}

function describeFit(fit) {
  if (!fit) return 'sin calibrar';
  const d = fit.derived || {};
  const bits = [];
  if (Number.isFinite(d.annualVol)) bits.push(`volatilidad anualizada ${pct(d.annualVol, 1)}`);
  if (Number.isFinite(d.halfLife)) bits.push(`semivida ${fx(d.halfLife, 3)} pasos`);
  if (Number.isFinite(d.longRunLevel)) bits.push(`nivel de largo plazo ${fx(d.longRunLevel)}`);
  if (Number.isFinite(d.persistence)) bits.push(`persistencia ${fx(d.persistence, 3)}`);
  if (Number.isFinite(d.longRunVol)) bits.push(`volatilidad de largo plazo (por paso) ${fx(d.longRunVol, 3)}`);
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

function describeRisk(rk, fn) {
  if (!rk) return null;
  const p = rk.percentiles || {};
  const v95 = rk.var?.['0.95'];
  const v99 = rk.var?.['0.99'];
  const c95 = rk.cvar?.['0.95'];
  const c99 = rk.cvar?.['0.99'];
  return `media ${fx(rk.mean)} (error MC ±${fx(rk.se, 2)}), desviación ${fx(rk.std)}, P1 ${fx(p.p1)}, P5 ${fx(p.p5)}, P50 ${fx(p.p50)}, P95 ${fx(p.p95)}, P99 ${fx(p.p99)}; `
    + `VaR95 pérdida ${fx(v95?.loss)} (cuantil ${fx(v95?.quantile)}), VaR99 pérdida ${fx(v99?.loss)}, CVaR95 pérdida ${fx(c95?.loss)}, CVaR99 pérdida ${fx(c99?.loss)}; `
    + `cola mala: ${fn.better === 'lower' ? 'valores altos (menos es mejor)' : 'valores bajos (más es mejor)'}; referencia ${typeof fn.reference === 'number' ? fx(fn.reference) : fn.reference || 'media'}`;
}

/** Resumen de texto del estado de la aplicación para enviar a Claude (acotado en tamaño). */
export function buildContext(s = getState()) {
  const lines = [];
  lines.push(`Pantalla actual: ${SCREEN_NAMES[s.ui.route] || s.ui.route}${s.ui.route === 'variable' ? ` · pestaña ${s.ui.variableTab}` : ''}`);
  const p = s.project;
  if (!p) { lines.push('No hay ningún proyecto abierto.'); return lines.join('\n'); }
  lines.push(`Proyecto: «${p.name}»${p.description ? ` — ${p.description}` : ''}`);
  const st = p.settings;
  lines.push(`Simulación: frecuencia ${FREQS[st.freq]?.label || 'sin definir'}, horizonte ${st.freq ? stepsLabel(st.horizon, st.freq) : `${st.horizon} pasos`}, ${st.nPaths} trayectorias, semilla ${st.seed}`);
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
    const rec = s.runtime.recommendations[v.id]?.value;
    if (rec && v.id === s.ui.variableId) lines.push(`    consejero: recomienda ${rec.primary?.name}; ${(rec.steps || []).map((x) => `${x.decision}→${x.label || x.choice}`).join(', ')}`);
    const bt = s.runtime.backtests[v.id]?.value;
    if (bt && bt.coverage) lines.push(`    backtest: ${bt.coverage.map((c) => `intervalo ${pct(c.nominal, 0)} cubre ${pct(c.empirical, 1)} (n=${c.n})`).join('; ')}`);
  }
  if (p.constants.length) lines.push(`Constantes: ${p.constants.map((c) => `${c.symbol}=${fx(c.value)}${c.unit ? ` ${c.unit}` : ''}`).join(', ')}`);
  lines.push('');
  const d = p.dependence;
  const names = d.order.map((id) => p.variables.find((v) => v.id === id)?.symbol || id);
  lines.push(`Dependencia: modo ${d.mode}${d.mode === 't' ? ` (ν=${d.nu})` : ''}, método ${d.method}${d.manual ? ', matriz editada a mano' : d.estimated ? `, estimada con ${d.estimated.nObs} observaciones` : ', sin estimar'}`);
  if (names.length >= 2 && d.matrix.length === names.length) {
    const pairs = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) pairs.push(`${names[i]}–${names[j]}: ${num(d.matrix[i][j], 2)}`);
    lines.push(`  correlaciones de los shocks: ${pairs.slice(0, 30).join('; ')}`);
  }
  lines.push('');
  lines.push(`Funciones objetivo (${p.functions.length}):`);
  const fresh = s.runtime.scenario && s.runtime.scenario.key === scenarioKey(p);
  for (const f of p.functions) {
    lines.push(`- ${f.symbol} — «${f.name}»${f.unit ? ` (${f.unit})` : ''}: ${f.expr}  [agregación: ${f.aggregate}; ${f.better === 'lower' ? 'menos es mejor' : 'más es mejor'}]`);
    const rk = s.runtime.risk[f.id]?.value;
    if (fresh && rk) lines.push(`    resultados: ${describeRisk(rk, f)}`);
  }
  lines.push(fresh ? 'La simulación está al día.' : 'No hay simulación al día (hay que pulsar Simular).');
  let text = lines.join('\n');
  if (text.length > 14000) text = `${text.slice(0, 14000)}\n[contexto recortado]`;
  return text;
}

// ── Llamadas sueltas ─────────────────────────────────────────────────────────

/** Una respuesta sin conversación, con el contexto actual. */
export function explainOnce(question, opts = {}) {
  return askClaude([
    { role: 'user', content: RULES },
    { role: 'user', content: `CONTEXTO DE LA APLICACIÓN\n${buildContext()}\n\nPREGUNTA\n${question}` },
  ], opts);
}

/**
 * Propone una función objetivo a partir de una descripción en lenguaje natural.
 * `builtins`: texto con las funciones disponibles en el lenguaje de fórmulas.
 */
export async function suggestFormula(description, builtins) {
  const p = getState().project;
  const vars = p.variables.map((v) => `${v.symbol} (${v.name}${v.unit ? `, ${v.unit}` : ''}; serie por paso)`).join('\n');
  const consts = p.constants.map((c) => `${c.symbol} = ${c.value}${c.unit ? ` ${c.unit}` : ''}`).join('\n') || '(ninguna)';
  const fns = p.functions.map((f) => `${f.symbol}: ${f.expr}`).join('\n') || '(ninguna)';
  const prompt = `Tienes que escribir una función objetivo en el lenguaje de fórmulas de una aplicación de simulación de riesgo.

VARIABLES DISPONIBLES (cada una es una serie con un valor por paso del horizonte, frecuencia ${FREQS[p.settings.freq]?.label || 'del proyecto'}, horizonte ${p.settings.horizon} pasos):
${vars || '(ninguna)'}

CONSTANTES:
${consts}

OTRAS FUNCIONES YA DEFINIDAS (se pueden usar por su símbolo):
${fns}

LENGUAJE: números con punto decimal; operadores + - * / ^, comparaciones, y/o/no; los argumentos se separan con coma. Funciones disponibles:
${builtins}

La expresión puede dar una serie (un valor por paso), que luego se agrega con "aggregate", o directamente un escalar usando una agregación (suma, media, final…).

LO QUE QUIERE EL USUARIO:
${description}

Responde solo con un objeto JSON con estas claves:
{"name": nombre corto en castellano, "symbol": identificador sin espacios, "unit": unidad del resultado o "", "expr": la fórmula, "aggregate": "sum"|"mean"|"last"|"first"|"max"|"min", "better": "higher" si un valor mayor es mejor para el usuario (margen, ingreso) o "lower" si es un coste, "explanation": dos o tres frases en castellano que expliquen la fórmula y cualquier supuesto que hayas hecho, "constants": [{"symbol", "name", "value", "unit"}] con las constantes nuevas que la fórmula necesite y no existan}
Usa solo símbolos que existan en las listas anteriores o constantes nuevas que declares en "constants".`;
  return askClaudeJson(prompt, { tier: 'default' });
}

/** Sugiere cómo caracterizar una variable a partir de su nombre y descripción. */
export function suggestVariableSetup(name, description) {
  const prompt = `Un analista de mercados energéticos va a modelizar esta variable en una aplicación de riesgo cuantitativo.

Nombre: ${name}
Descripción: ${description || '(sin descripción)'}

Responde solo con un objeto JSON:
{"category": "spot"|"future"|"spread"|"rate"|"volume"|"index"|"other", "canBeNegative": true|false, "unit": unidad habitual o "", "meanReverting": true|false|null (¿es razonable esperar que vuelva a un nivel?), "seasonal": true|false|null, "spiky": true|false|null (¿son habituales los picos o saltos?), "notes": dos o tres frases en castellano sobre cómo suele comportarse esta variable y qué habrá que vigilar al modelizarla}`;
  return askClaudeJson(prompt, { tier: 'default', cache: true });
}

// ── Cajón de conversación ────────────────────────────────────────────────────

const SUGGESTIONS = {
  inicio: ['¿Cómo funciona el laboratorio, paso a paso?', '¿Qué necesito para modelizar el margen de una planta de gas?', '¿Qué histórico me conviene cargar para simular 90 días?'],
  variables: ['¿Qué variables debería definir para mi análisis?', '¿Cuándo defino una variable por parámetros en vez de con histórico?', '¿Qué pasa si mis variables tienen frecuencias distintas?'],
  variable: ['Interpreta el diagnóstico de la variable seleccionada.', '¿Qué modelo elegirías para esta variable y por qué?', '¿Están bien los residuos del modelo calibrado?', 'Explícame los parámetros calibrados en llano.'],
  dependencia: ['Interpreta la matriz de correlaciones.', '¿Cópula gaussiana o t para estas variables?', '¿Por qué se correlacionan los shocks y no los precios?'],
  simulacion: ['¿Cuántas trayectorias necesito aquí?', '¿Cómo leo el abanico de percentiles?', '¿Es razonable este horizonte con mi histórico?'],
  funciones: ['Ayúdame a escribir la función objetivo.', '¿Qué agregación debo usar: suma, media o final?', '¿Cómo expreso un spark spread con rendimiento y CO2?'],
  resultados: ['Interpreta los resultados de la función objetivo.', '¿Qué variable aporta más riesgo y por qué?', '¿Qué diferencia hay entre el VaR y el CVaR que veo?', '¿Me puedo fiar de estas cifras?'],
  informe: ['Resume las decisiones de modelización del proyecto.', '¿Qué puntos débiles tiene este modelo?'],
  aprender: ['Explícame GARCH con un ejemplo de precios de gas.', '¿Qué es una cópula y para qué la necesito?', '¿Por qué no vale la regla de la raíz del tiempo con reversión a la media?'],
};

let conversation = [];   // [{ role: 'user'|'assistant', content, error? }]

export function Assistant() {
  const { route, draft, autoSend, claude } = useStore((s) => ({
    route: s.ui.route, draft: s.ui.assistantDraft, autoSend: s.ui.assistantAutoSend, claude: s.caps.claude,
  }));
  const [turns, setTurns] = useState(conversation);
  const [text, setText] = useState('');
  const [streaming, setStreaming] = useState(null);    // texto parcial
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
      <${Icon} name="spark" /><h2>Claude, tu tutor de riesgo</h2>
      ${turns.length ? html`<${Button} small variant="ghost" icon="refresh" title="Empezar una conversación nueva" onClick=${clear} />` : null}
      <${Button} variant="ghost" icon="x" title="Cerrar" onClick=${() => setUi({ assistantOpen: false })} />
    </header>
    <div class="drawer-body" ref=${bodyRef}>
      ${claude === false ? html`<${Notice} tone="warn">El asistente funciona cuando abres el laboratorio dentro de Claude y le das permiso para responder. El resto de la aplicación funciona igual sin él.<//>` : null}
      ${turns.length === 0 && !busy ? html`<div class="stack">
        <${RichText} text=${'Pregúntame lo que quieras sobre lo que tienes en pantalla. Veo tu proyecto: las variables, los diagnósticos, el modelo calibrado y los resultados, y te respondo con esas cifras.'} />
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
