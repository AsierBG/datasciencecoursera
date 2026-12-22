// Pestaña Modelo · variables sin histórico. No hay diagnóstico ni calibración: el usuario
// las define por criterio y el informe las presenta como hipótesis suyas.
//
//   <Parametrica variable />   un proceso con parámetros a mano (modelo dinámico manual)
//                              o una distribución sin memoria (iid)
//   <Determinista variable />  un valor constante o una curva de puntos
//
// Conversión de las cifras "de usuario" a los parámetros por paso que espera el motor
// (models/parametric.js → manualDynamic; P = pasos por año de la frecuencia):
//   σ   = volatilidad anualizada / √P          (en logaritmos, la volatilidad en tanto por uno)
//   rw:  c = deriva anual / P,  φ = 1           (en logaritmos, la deriva en tanto por uno)
//        senda central 'manual' con esa deriva anual ('zero' si es 0)
//   ar1: φ = 2^(−1/semivida en pasos),  c = g(nivel)·(1 − φ)   con g = ln en logaritmos
//        senda central 'manual' con ese nivel de largo plazo
//   colas t: dist = 't' con ν grados de libertad (t estandarizada, varianza 1)
//   valor inicial → spec.start.value

import { html, useMemo, useState } from '../../../../../vendor/htm-preact.js';
import { IID_DISTS, IID_DRAW } from '../../../../content/index.js';
import { specName } from '../../../../engine/advisor.js';
import { DIST_CATALOG, fromSpec } from '../../../../engine/core/dist.js';
import { FREQS, periodsPerYear } from '../../../../engine/core/time.js';
import { useStore } from '../../../store.js';
import { defaultDynamicSpec, fitVariable, setModelSpec } from '../../../actions.js';
import { AiBox } from '../../../assistant.js';
import {
  Button, Card, Explain, Notice, NumberInput, Pill, RichText, Select, Stat, Stats, Term, Tex, Toggle, toast,
} from '../../../components.js';
import { BarChart, Histogram } from '../../../charts.js';
import { auto, num, pct, withUnit } from '../../../fmt.js';
import { Choices, Seg, calendarText, stepUnit, stepsText } from './shared.js';
import { CurvePreview, PointsEditor } from './puntos.js';

const R = String.raw;
const tidy = (x) => (Number.isFinite(x) ? Number(x.toPrecision(10)) : null);

// ═════════════════════════ proceso con parámetros a mano ═════════════════════════

const NEW_PROCESS = { transform: 'log', start: null, volAnnual: 30, mean: 'rw', driftAnnual: 0, level: null, halfLife: 20, tails: false, nu: 5 };

/** Cifras de usuario a partir de un modelo dinámico manual guardado. */
export function processFromSpec(model, ppy) {
  if (!model || model.family !== 'dynamic' || !model.params) return { ...NEW_PROCESS };
  const log = model.transform === 'log';
  const k = log ? 100 : 1;
  const p = model.params;
  const d = { ...NEW_PROCESS, transform: log ? 'log' : 'none', mean: model.mean === 'ar1' ? 'ar1' : 'rw' };
  d.start = Number.isFinite(model.start?.value) ? model.start.value : null;
  d.volAnnual = Number.isFinite(p.sigma) ? tidy(p.sigma * Math.sqrt(ppy) * k) : NEW_PROCESS.volAnnual;
  if (d.mean === 'ar1') {
    d.halfLife = p.phi > 0 && p.phi < 1 ? tidy(-Math.LN2 / Math.log(p.phi)) : NEW_PROCESS.halfLife;
    const theta = Math.abs(p.phi) < 1 ? p.c / (1 - p.phi) : NaN;
    d.level = Number.isFinite(model.drift?.level) ? model.drift.level : tidy(log ? Math.exp(theta) : theta);
  } else {
    const annual = model.drift?.mode === 'manual' && Number.isFinite(model.drift.annual) ? model.drift.annual : (Number.isFinite(p.c) ? p.c * ppy : 0);
    d.driftAnnual = tidy(annual * k) || 0;
  }
  d.tails = model.dist === 't';
  d.nu = Number.isFinite(p.nu) ? tidy(p.nu) : NEW_PROCESS.nu;
  return d;
}

/** Problemas de las cifras de usuario (frases para enseñar); vacío si todo vale. */
export function processProblems(d) {
  const log = d.transform === 'log';
  const out = [];
  if (!Number.isFinite(d.start)) out.push('Falta el valor inicial: el nivel del que parten todas las trayectorias.');
  else if (log && !(d.start > 0)) out.push('En logaritmos, el valor inicial tiene que ser mayor que cero.');
  if (!(d.volAnnual > 0)) out.push('La volatilidad anualizada tiene que ser mayor que cero.');
  if (d.mean === 'ar1') {
    if (!Number.isFinite(d.level)) out.push('Falta el nivel de largo plazo al que vuelve la variable.');
    else if (log && !(d.level > 0)) out.push('En logaritmos, el nivel de largo plazo tiene que ser mayor que cero.');
    if (!(d.halfLife > 0)) out.push('La semivida tiene que ser mayor que cero.');
  } else if (!Number.isFinite(d.driftAnnual)) out.push('Falta la deriva por año (pon 0 si no quieres tendencia).');
  if (d.tails && !(d.nu > 2)) out.push('Los grados de libertad de la t tienen que ser mayores que 2 (si no, la varianza no existe).');
  return out;
}

/** Especificación del motor a partir de las cifras de usuario. Ver la cabecera para el convenio. */
export function processToSpec(d, ppy) {
  const log = d.transform === 'log';
  const k = log ? 0.01 : 1;
  const sigma = (d.volAnnual * k) / Math.sqrt(ppy);
  const params = { c: 0, phi: 1, sigma, omega: null, alpha: null, beta: null, gamma: null, lambda: null, nu: d.tails ? d.nu : null, jump: null, seasonal: null };
  const drift = defaultDynamicSpec().drift;
  if (d.mean === 'ar1') {
    params.phi = Math.pow(2, -1 / d.halfLife);
    params.c = (log ? Math.log(d.level) : d.level) * (1 - params.phi);
    drift.mode = 'manual';
    drift.level = d.level;
  } else {
    const annual = (d.driftAnnual || 0) * k;
    params.c = annual / ppy;
    drift.mode = annual !== 0 ? 'manual' : 'zero';
    drift.annual = annual;
  }
  return defaultDynamicSpec({
    transform: log ? 'log' : 'none', mean: d.mean, vol: 'const', dist: d.tails ? 't' : 'normal', jumps: false, seasonality: null,
    drift, params, paramsSource: 'manual', start: { value: d.start },
  });
}

function ProcessForm({ variable, freq }) {
  const ppy = periodsPerYear(freq);
  const unit = variable.unit || '';
  const stored = variable.model && variable.model.family === 'dynamic' ? variable.model : null;
  const [draft, setDraft] = useState(() => processFromSpec(stored, ppy));
  const [savedKey, setSavedKey] = useState(() => (stored ? JSON.stringify(processFromSpec(stored, ppy)) : null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const log = draft.transform === 'log';
  const problems = processProblems(draft);
  const preview = useMemo(() => (problems.length ? null : processToSpec(draft, ppy)), [draft, ppy, problems.length]);
  const dirty = JSON.stringify(draft) !== savedKey;
  const fit = stored && !dirty ? variable.fit : null;
  const d = (fit && fit.derived) || {};

  const save = async () => {
    if (!preview) return;
    const previous = variable.model;
    setBusy(true);
    setError(null);
    try {
      const size = (x) => (log ? `${auto(x, 4)} %` : withUnit(x, unit));
      setModelSpec(variable.id, preview, { decision: {
        scope: `variable:${variable.id}`, key: 'modelo', choice: 'manual', source: 'usuario',
        title: `«${variable.name}» · Proceso con parámetros a mano: ${specName(preview)}`,
        detail: `Valor inicial ${withUnit(draft.start, unit)}; volatilidad anualizada ${size(draft.volAnnual)}; ${draft.mean === 'ar1'
          ? `nivel de largo plazo ${withUnit(draft.level, unit)} con semivida de ${stepsText(draft.halfLife, freq)}`
          : `deriva de ${size(draft.driftAnnual || 0)} al año`}${draft.tails ? `; colas t de Student con ${auto(draft.nu, 3)} grados de libertad` : ''}. Hipótesis del usuario, sin histórico.`,
      } });
      await fitVariable(variable.id);
      setSavedKey(JSON.stringify(draft));
      toast('Proceso definido. Ya se puede simular.');
    } catch (e) {
      const message = (e && e.message) || 'El motor no ha podido construir el proceso con esos parámetros.';
      setError(message);
      // El proyecto no se queda con una definición que el motor no entiende: vuelve la anterior.
      if (previous) {
        setModelSpec(variable.id, previous, { decision: {
          scope: `variable:${variable.id}`, key: 'modelo', choice: 'manual', source: 'usuario',
          title: `«${variable.name}» · El proceso no se pudo construir; se mantiene la definición anterior`, detail: message,
        } });
      }
    } finally {
      setBusy(false);
    }
  };

  const halfCal = draft.mean === 'ar1' && draft.halfLife > 0 ? calendarText(draft.halfLife, freq) : '';
  return html`<div class="stack">
    ${!freq ? html`<${Notice} tone="warn">El proyecto todavía no tiene frecuencia. Las cifras anuales se reparten entre los pasos de un año, así que hace falta saber cuánto dura un paso: indícalo en la pantalla Datos antes de guardar.<//>` : null}
    <div class="grid cols-2">
      <${Seg} id="manual-transform" label="¿En qué escala se mueve?" value=${draft.transform}
        onChange=${(v) => set({ transform: v })}
        options=${[{ value: 'log', label: 'Logaritmos' }, { value: 'none', label: 'Niveles' }]}
        hint=${log ? 'Los movimientos son porcentajes del nivel y el valor nunca baja de cero. Lo habitual en precios.' : 'Los movimientos son cantidades fijas en las unidades de la variable y el valor puede cruzar el cero.'} />
      <${NumberInput} id="manual-inicio" label="Valor inicial" value=${draft.start} unit=${unit || null}
        hint="El nivel del que parten todas las trayectorias." onChange=${(x) => set({ start: x })} />
    </div>
    <${NumberInput} id="manual-vol" label="Volatilidad anualizada" term="volatilidad_anualizada" value=${draft.volAnnual} min=${0} width="10em"
      unit=${log ? '% anual' : `${unit || 'unidades'} (anualizada)`} onChange=${(x) => set({ volAnnual: x })}
      hint=${log
        ? 'Como referencia: del 30 % al 60 % en futuros de electricidad y de gas en épocas normales; del 15 % al 20 % en un índice bursátil.'
        : 'La desviación típica de los cambios de un año si cada paso fuera independiente, en las unidades de la variable.'} />
    <${Choices} id="manual-media" ariaLabel="Cómo se comporta" value=${draft.mean} onChange=${(v) => set({ mean: v })}
      options=${[
        { value: 'rw', title: 'Paseo aleatorio', text: 'Cada valor es el anterior más un shock: no hay nivel de equilibrio y la incertidumbre crece con el horizonte.' },
        { value: 'ar1', title: 'Reversión a la media', text: 'La variable vuelve hacia un nivel de largo plazo: la incertidumbre toca techo.' },
      ]} />
    ${draft.mean === 'rw' ? html`<${NumberInput} id="manual-deriva" label="Deriva por año (opcional)" term="deriva" value=${draft.driftAnnual} width="10em"
      unit=${log ? '% al año' : `${unit || 'unidades'} al año`} onChange=${(x) => set({ driftAnnual: x })}
      hint=${log
        ? `Deja 0 si no tienes una visión de tendencia. Con ${auto(draft.driftAnnual || 0, 4)} %, la mediana ${(draft.driftAnnual || 0) >= 0 ? 'sube' : 'baja'} un ${pct(Math.abs(Math.expm1((draft.driftAnnual || 0) / 100)), 1)} cada año.`
        : 'Deja 0 si no tienes una visión de tendencia.'} />` : html`<div class="grid cols-2">
      <${NumberInput} id="manual-nivel" label="Nivel de largo plazo" term="nivel_largo_plazo" value=${draft.level} unit=${unit || null}
        hint=${log ? 'El nivel al que vuelve; en logaritmos es la mediana de largo plazo.' : 'El nivel al que vuelve la variable.'} onChange=${(x) => set({ level: x })} />
      <${NumberInput} id="manual-semivida" label="Semivida" term="semivida" value=${draft.halfLife} min=${0} unit=${FREQS[freq]?.units || 'pasos'}
        hint=${`Pasos que tarda en deshacerse la mitad de una desviación${halfCal ? `: unos ${halfCal}` : ''}.`} onChange=${(x) => set({ halfLife: x })} />
    </div>`}
    <div class="stack tight">
      <${Toggle} id="manual-colas" checked=${draft.tails} label="Colas más gruesas que la normal (t de Student)" onChange=${(v) => set({ tails: v })} />
      ${draft.tails ? html`<${NumberInput} id="manual-nu" label="Grados de libertad" term="t_student" value=${draft.nu} min=${2.05} max=${200} width="8em"
        hint="De 3 a 6, colas muy gruesas (lo habitual en rendimientos diarios de energía); más de 30, casi normal."
        onChange=${(x) => set({ nu: x })} />` : html`<div class="field-hint">Sin marcar, los shocks son normales: los movimientos extremos son raros.</div>`}
    </div>

    ${preview ? html`<div class="mdl-sub">
      <h4>Lo que recibe el motor (por ${stepUnit(freq)})</h4>
      <dl class="kv">
        <dt><${Tex} tex=${R`\sigma`} /> · volatilidad por paso</dt><dd id="manual-eng-sigma">${auto(preview.params.sigma, 5)}</dd>
        ${draft.mean === 'ar1' ? html`<dt><${Tex} tex=${R`\phi`} /> · lo que se conserva en cada paso</dt><dd id="manual-eng-phi">${auto(preview.params.phi, 6)}</dd>` : null}
        <dt><${Tex} tex="c" /> · constante de la media</dt><dd id="manual-eng-c">${auto(preview.params.c, 5)}</dd>
      </dl>
      <p class="small muted">Las cifras anuales se reparten entre los ${num(ppy, 0)} pasos de un año: <${Tex} tex=${R`\sigma = \sigma_{\text{anual}}/\sqrt{P}`} />${draft.mean === 'ar1'
        ? html`, <${Tex} tex=${R`\phi = 2^{-1/\text{semivida}}`} /> y <${Tex} tex=${R`c = \theta\,(1-\phi)`} />, con <${Tex} tex=${log ? R`\theta = \ln(\text{nivel})` : R`\theta = \text{nivel}`} />`
        : html` y <${Tex} tex=${R`c = \text{deriva anual}/P`} />`}.</p>
    </div>` : null}
    ${problems.length ? html`<${Notice} tone="warn">${problems.join(' ')}<//>` : null}
    ${error ? html`<${Notice} tone="critical">${error}<//>` : null}
    <div class="row">
      <${Button} id="manual-guardar" variant="primary" icon="check" busy=${busy} disabled=${!preview || !freq || (!dirty && !!fit)} onClick=${save}>Guardar y construir el proceso<//>
      ${stored && !dirty ? html`<${Pill} tone="good">en uso<//>` : stored ? html`<${Pill} tone="warn">cambios sin guardar<//>` : html`<${Pill} icon="minus">todavía sin guardar<//>`}
    </div>
    ${fit ? html`<div class="stack tight" id="manual-confirmacion">
      <h4>Así lo ha entendido el motor: ${specName(stored)}</h4>
      <${Stats} ruled>
        <${Stat} label="Volatilidad anualizada" value=${log ? num(d.annualVol * 100, 1) : auto(d.annualVol)} unit=${log ? '%' : unit} term="volatilidad_anualizada" />
        ${Number.isFinite(d.halfLife) ? html`<${Stat} label="Semivida" value=${stepsText(d.halfLife, freq)} sub=${calendarText(d.halfLife, freq) ? `unos ${calendarText(d.halfLife, freq)}` : null} term="semivida" />` : null}
        ${Number.isFinite(d.longRunLevel) ? html`<${Stat} label="Nivel de largo plazo" value=${auto(d.longRunLevel)} unit=${unit} term="nivel_largo_plazo" />` : null}
        ${Number.isFinite(d.annualDrift) ? html`<${Stat} label="Deriva anual" value=${log ? num(d.annualDrift * 100, 2) : auto(d.annualDrift)} unit=${log ? '%' : unit} term="deriva" />` : null}
        <${Stat} label="Valor inicial" value=${auto(fit.state?.lastY)} unit=${unit} />
        ${stored.dist === 't' ? html`<${Stat} label="Grados de libertad" value=${num(fit.params?.nu, 1)} term="t_student" />` : null}
      <//>
      <p class="small muted">Estos parámetros no salen de ningún dato: son hipótesis tuyas, y así lo dirá el informe.</p>
    </div>` : null}
  </div>`;
}

// ═════════════════════════ distribución sin memoria (iid) ═════════════════════════

// Claves del catálogo (core/dist.js) → nombres canónicos que lee el núcleo de simulación.
const CANON = {
  uniform: { a: 'min', b: 'max' },
  triangular: { a: 'min', c: 'mode', b: 'max' },
  pert: { a: 'min', m: 'mode', b: 'max' },
  beta: { a: 'alpha', b: 'beta', lo: 'min', hi: 'max' },
  gamma: { k: 'shape', theta: 'scale' },
  weibull: { k: 'shape', lambda: 'scale' },
};
const canonKey = (dist, key) => (CANON[dist] && CANON[dist][key]) || key;
// El soporte del catálogo, dicho en palabras.
const SUPPORT = {
  '(−∞, +∞)': 'cualquier número, positivo o negativo', '(0, +∞)': 'solo números mayores que cero', '[0, +∞)': 'cero o cualquier número positivo',
  '[a, b]': 'entre el mínimo y el máximo', '[lo, hi]': 'entre el mínimo y el máximo', '{0, 1, 2, …}': 'números enteros: 0, 1, 2…', '{0, 1}': 'solo 0 o 1',
};
const sameText = (a, b) => String(a || '').toLowerCase().replace(/[.\s]+$/, '') === String(b || '').toLowerCase().replace(/[.\s]+$/, '');
const entryOf = (dist) => DIST_CATALOG.find((e) => e.id === dist) || null;

function valuesFrom(entry, stored) {
  const out = {};
  for (const p of entry.params) {
    const ck = canonKey(entry.id, p.key);
    const v = stored ? (stored[ck] ?? stored[p.key]) : undefined;
    out[p.key] = Number.isFinite(v) ? v : p.default;
  }
  return out;
}

/** Parámetros con los nombres canónicos del núcleo (los que se guardan en spec.iid.params). */
export function canonicalParams(dist, values) {
  const out = {};
  for (const k of Object.keys(values)) out[canonKey(dist, k)] = values[k];
  return out;
}

function checkDist(entry, values) {
  for (const p of entry.params) {
    const v = values[p.key];
    if (!Number.isFinite(v)) return { dist: null, error: `Falta «${p.label}».` };
    if (p.min !== null && (p.minExclusive ? !(v > p.min) : v < p.min)) return { dist: null, error: `«${p.label}» tiene que ser ${p.minExclusive ? 'mayor que' : 'como mínimo'} ${auto(p.min)}.` };
    if (p.max !== null && v > p.max) return { dist: null, error: `«${p.label}» no puede pasar de ${auto(p.max)}.` };
  }
  try {
    return { dist: fromSpec({ dist: entry.id, params: values }), error: null };
  } catch (e) {
    return { dist: null, error: (e && e.message) || 'Los parámetros no son válidos.' };
  }
}

function densityPreview(dist) {
  if (!dist) return null;
  if (dist.discrete) {
    const hi = Math.max(1, Math.min(60, Math.ceil(dist.quantile(0.999))));
    const lo = Math.max(0, Math.floor(dist.quantile(0.001)));
    const ks = [];
    for (let k = lo; k <= hi; k++) ks.push(k);
    return { discrete: true, categories: ks.map(String), values: ks.map((k) => dist.pdf(k)) };
  }
  const n = 1500;
  const sample = new Float64Array(n);
  for (let i = 0; i < n; i++) sample[i] = dist.quantile((i + 0.5) / n);
  const a = dist.quantile(0.002);
  const b = dist.quantile(0.998);
  const m = 160;
  const x = new Float64Array(m);
  const y = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    x[i] = a + ((b - a) * i) / (m - 1);
    const f = dist.pdf(x[i]);
    y[i] = Number.isFinite(f) ? f : NaN;
  }
  return { discrete: false, sample, x, y, lo: a, hi: b };
}

function IidForm({ variable }) {
  const unit = variable.unit || '';
  const stored = variable.model && variable.model.family === 'iid' && variable.model.iid ? variable.model.iid : null;
  const known = stored && entryOf(stored.dist) ? stored : null;
  const [dist, setDist] = useState(known ? known.dist : 'normal');
  const [values, setValues] = useState(() => valuesFrom(entryOf(known ? known.dist : 'normal'), known ? known.params : null));
  const [draw, setDraw] = useState(known && known.draw === 'perPath' ? 'perPath' : 'perStep');
  const keyOf = (d, v, w) => JSON.stringify([d, v, w]);
  const [savedKey, setSavedKey] = useState(() => (known ? keyOf(dist, values, draw) : null));
  const entry = entryOf(dist);
  const text = IID_DISTS[dist] || {};
  const check = useMemo(() => checkDist(entry, values), [entry, values]);
  const preview = useMemo(() => densityPreview(check.dist), [check.dist]);
  const dirty = keyOf(dist, values, draw) !== savedKey;
  const D = check.dist;

  const changeDist = (id) => {
    const e = entryOf(id);
    if (!e) return;
    setDist(id);
    setValues(valuesFrom(e, null));
  };
  const save = () => {
    if (!D) return;
    try {
      const params = canonicalParams(dist, values);
      const listed = entry.params.map((p) => `${p.label.toLowerCase()} ${auto(values[p.key])}`).join(', ');
      setModelSpec(variable.id, { family: 'iid', iid: { dist, params, draw } }, { decision: {
        scope: `variable:${variable.id}`, key: 'modelo', choice: `iid:${dist}`, source: 'usuario',
        title: `«${variable.name}» · Distribución ${text.name || entry.name}, ${draw === 'perPath' ? 'un valor por trayectoria' : 'un valor nuevo en cada paso'}`,
        detail: `Parámetros: ${listed}. Hipótesis del usuario, sin histórico.`,
      } });
      setSavedKey(keyOf(dist, values, draw));
      toast('Distribución guardada. Ya se puede simular.');
    } catch (e) {
      toast(e.message || 'No se ha podido guardar la distribución.', 'critical');
    }
  };

  const sd = D && Number.isFinite(D.variance) ? Math.sqrt(D.variance) : NaN;
  return html`<div class="stack">
    ${stored && !known ? html`<${Notice} tone="info">Esta variable usa una distribución (${stored.dist}) que no se edita desde este formulario. Si guardas otra aquí, la sustituirás.<//>` : null}
    <div class="grid cols-2">
      <div class="stack">
        <${Select} id="iid-dist" label="Distribución" term="distribucion" value=${dist} onChange=${changeDist}
          options=${DIST_CATALOG.map((e) => ({ value: e.id, label: (IID_DISTS[e.id] && IID_DISTS[e.id].name) || e.name }))} />
        <p class="mdl-p">${text.oneLiner || entry.description} <span class="muted">Valores posibles: ${SUPPORT[entry.support] || entry.support}.</span></p>
        ${entry.params.map((p) => html`<${NumberInput} key=${`${dist}-${p.key}`} id=${`iid-${p.key}`} label=${p.label} value=${values[p.key]}
          hint=${text.params && !sameText(text.params[canonKey(dist, p.key)], p.label) ? text.params[canonKey(dist, p.key)] : null}
          onChange=${(x) => setValues((v) => ({ ...v, [p.key]: x }))} />`)}
      </div>
      <div class="stack">
        ${preview && preview.discrete ? html`<${BarChart} title="Probabilidad de cada valor" categories=${preview.categories} values=${preview.values}
          percent name="Probabilidad" labels=${preview.categories.length <= 12} height=${250} />` : null}
        ${preview && !preview.discrete ? html`<${Histogram} title="Cómo se reparten los valores" values=${preview.sample} name="Valores sorteados"
          curves=${[{ name: 'Densidad', x: preview.x, y: preview.y }]} range=${[preview.lo, preview.hi]} unit=${unit} height=${250}
          markers=${Number.isFinite(D.mean) ? [{ x: D.mean, label: 'media', kind: 'mean' }] : []}
          caption="Las barras son una muestra repartida de forma uniforme por la distribución; la línea, su densidad teórica." />` : null}
        ${!preview ? html`<${Notice} tone="warn">${check.error}<//>` : null}
        ${D ? html`<${Stats} ruled>
          <${Stat} label="Media" value=${Number.isFinite(D.mean) ? auto(D.mean) : 'no existe'} unit=${Number.isFinite(D.mean) ? unit : null} />
          <${Stat} label="Desviación típica" value=${Number.isFinite(sd) ? auto(sd) : 'no existe'} unit=${Number.isFinite(sd) ? unit : null} />
          <${Stat} label="El 90 % cae entre" value=${`${auto(D.quantile(0.05), 3)} y ${auto(D.quantile(0.95), 3)}`} unit=${unit} />
        <//>` : null}
      </div>
    </div>
    ${text.useWhen || text.caution ? html`<${Explain} title=${`Cuándo usar la ${(text.name || entry.name).toLowerCase()} y con qué cuidado`}>
      ${text.useWhen ? html`<${RichText} text=${`**Úsala para…** ${text.useWhen}`} />` : null}
      ${text.caution ? html`<${RichText} text=${`**Cuidado.** ${text.caution}`} />` : null}
    <//>` : null}
    <div class="stack tight">
      <h4>¿Cada cuánto se sortea?</h4>
      <${Choices} id="iid-draw" ariaLabel="Cada cuánto se sortea" value=${draw} onChange=${setDraw} options=${[
        { value: 'perStep', title: 'Un valor nuevo en cada paso', text: 'Sin memoria: el valor de un paso no dice nada del siguiente.' },
        { value: 'perPath', title: 'Un valor por trayectoria', text: 'Se sortea una vez y se mantiene en todos los puntos de la trayectoria.' },
      ]} />
      <${RichText} text=${IID_DRAW[draw]} />
    </div>
    <div class="row">
      <${Button} id="iid-guardar" variant="primary" icon="check" disabled=${!D || (!dirty && !!known)} onClick=${save}>Guardar la distribución<//>
      ${known && !dirty ? html`<${Pill} tone="good">en uso<//>` : html`<${Pill} tone="warn">cambios sin guardar<//>`}
    </div>
  </div>`;
}

// ═════════════════════════ pantalla de la variable paramétrica ═════════════════════════

export function Parametrica({ variable }) {
  const projFreq = useStore((s) => (s.project ? s.project.settings.freq : null));
  const freq = variable.freq || projFreq;
  const family = variable.model && variable.model.family === 'dynamic' ? 'dynamic' : 'iid';
  const [kind, setKind] = useState(family);
  return html`
    <${Card} id="modelo-sin-historico" kicker="Variable sin histórico" title="Defínela con tu criterio"
      sub="Sin datos no hay diagnóstico ni calibración: los parámetros los pones tú y el informe los presenta como hipótesis tuyas.">
      <${Choices} id="tipo" ariaLabel="Cómo se define la variable" value=${kind} onChange=${setKind} options=${[
        { value: 'dynamic', title: 'Un proceso con parámetros a mano',
          text: 'Tiene memoria: cada valor parte del anterior. Para un precio o un índice sin histórico del que sí tienes una idea de su nivel y de su volatilidad.',
          badge: family === 'dynamic' ? html`<${Pill} tone="info" icon="check">en uso<//>` : null },
        { value: 'iid', title: 'Una distribución, sin memoria',
          text: 'Cada valor se sortea de una distribución fija. Para un coste, una disponibilidad, un error de previsión o un suceso que ocurre o no.',
          badge: family === 'iid' ? html`<${Pill} tone="info" icon="check">en uso<//>` : null },
      ]} />
      ${kind === 'dynamic'
        ? html`<${ProcessForm} key="proceso" variable=${variable} freq=${freq} />`
        : html`<${IidForm} key="iid" variable=${variable} />`}
      <p class="small muted">¿Dudas entre las dos? Si lo que importa es <em>cómo evoluciona</em> la variable a lo largo del horizonte, es un proceso. Si solo importa <em>qué valor toma</em>, es una distribución. <${Term} id="variable_parametrica">Más sobre las variables sin histórico<//></p>
    <//>
    <${AiBox} id="ia-modelo" title="Pregunta a Claude por esta variable"
      presets=${['¿Proceso con memoria o distribución sin memoria: qué me conviene para esta variable?', '¿Qué volatilidad anualizada es razonable para una variable así?', '¿Qué distribución elegirías y con qué parámetros?']} />
  `;
}

// ═════════════════════════ variable determinista ═════════════════════════

export function Determinista({ variable }) {
  const projFreq = useStore((s) => (s.project ? s.project.settings.freq : null));
  const freq = variable.freq || projFreq;
  const unit = variable.unit || '';
  const stored = variable.model && variable.model.family === 'det' && variable.model.det ? variable.model.det : null;
  const initial = () => ({
    mode: stored && Array.isArray(stored.points) && stored.points.length ? 'curve' : 'const',
    value: stored && Number.isFinite(stored.value) ? stored.value : 0,
    points: stored && Array.isArray(stored.points) ? stored.points.map((p) => ({ t: p.t, v: p.v })) : [],
    interp: stored && stored.interp === 'step' ? 'step' : 'linear',
  });
  const [draft, setDraft] = useState(initial);
  const [savedKey, setSavedKey] = useState(() => (stored ? JSON.stringify(initial()) : null));
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = JSON.stringify(draft) !== savedKey;
  const curveOk = draft.mode !== 'curve' || draft.points.length > 0;
  const valueOk = draft.mode !== 'const' || Number.isFinite(draft.value);

  const save = () => {
    try {
      const det = { points: draft.mode === 'curve' ? draft.points : null, value: Number.isFinite(draft.value) ? draft.value : 0, interp: draft.interp };
      setModelSpec(variable.id, { family: 'det', det }, { decision: {
        scope: `variable:${variable.id}`, key: 'modelo', choice: 'det', source: 'usuario',
        title: `«${variable.name}» · Determinista: ${draft.mode === 'curve' ? `curva de ${draft.points.length} ${draft.points.length === 1 ? 'punto' : 'puntos'} (${draft.interp === 'step' ? 'escalón' : 'lineal'})` : `constante ${withUnit(draft.value, unit)}`}`,
        detail: 'Toma los mismos valores en todas las trayectorias: no aporta incertidumbre.',
      } });
      setSavedKey(JSON.stringify(draft));
      toast('Variable determinista guardada.');
    } catch (e) {
      toast(e.message || 'No se ha podido guardar.', 'critical');
    }
  };

  return html`
    <${Card} id="modelo-determinista" kicker="Variable determinista" title="Un valor fijado de antemano"
      sub="No tiene azar: toma los mismos valores en todas las trayectorias. Sirve para un precio pactado, un calendario de volúmenes o un parámetro del problema.">
      <${Seg} id="det-tipo" label="¿Qué forma tiene?" value=${draft.mode} onChange=${(v) => set({ mode: v })}
        options=${[{ value: 'const', label: 'Un valor constante' }, { value: 'curve', label: 'Una curva de puntos' }]} />
      ${draft.mode === 'const' ? html`<${NumberInput} id="det-valor" label="Valor" value=${draft.value} unit=${unit || null} width="12em"
        hint="El mismo en todos los pasos de todas las trayectorias." onChange=${(x) => set({ value: x })} />` : html`<div class="stack">
        <p class="mdl-p">Escribe los puntos de la curva. Entre punto y punto se interpola; antes del primero y después del último se mantiene el valor del extremo.</p>
        <${PointsEditor} idPrefix="det-curva" points=${draft.points} freq=${freq} unit=${unit} onChange=${(pts) => set({ points: pts })} />
        <${Seg} id="det-interp" label="Cómo se unen los puntos" value=${draft.interp} onChange=${(v) => set({ interp: v })}
          options=${[{ value: 'step', label: 'Escalón' }, { value: 'linear', label: 'Lineal' }]}
          hint=${draft.interp === 'step' ? 'Escalón: cada valor vale desde su fecha hasta el punto siguiente.' : 'Lineal: una recta entre cada dos puntos.'} />
        ${draft.points.length ? html`<${CurvePreview} points=${draft.points} interp=${draft.interp} freq=${freq} unit=${unit} title="La curva que has escrito" />`
          : html`<${Notice} tone="warn">La curva todavía no tiene ningún punto completo: añade al menos una fecha con su valor.<//>`}
      </div>`}
      <div class="row">
        <${Button} id="det-guardar" variant="primary" icon="check" disabled=${!curveOk || !valueOk || (!dirty && !!stored)} onClick=${save}>Guardar<//>
        ${stored && !dirty ? html`<${Pill} tone="good">en uso<//>` : html`<${Pill} tone="warn">cambios sin guardar<//>`}
      </div>
      <p class="small muted">Una variable determinista no entra en la dependencia ni necesita validación. <${Term} id="variable_determinista">Más sobre las variables deterministas<//></p>
    <//>
    <${AiBox} id="ia-modelo" title="Pregunta a Claude por esta variable"
      presets=${['¿Cuándo conviene tratar una variable como determinista y cuándo darle incertidumbre?', '¿Escalón o lineal para una curva por meses?']} />
  `;
}
