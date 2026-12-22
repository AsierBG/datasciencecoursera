// Pestaña Modelo · el modelo calibrado: sus ecuaciones (particularizadas a los bloques
// elegidos), las cifras que se leen mejor que los parámetros, la tabla completa de
// parámetros con su error estándar y una lectura en llano, y los estadísticos del ajuste.

import { html, useMemo } from '../../../../../vendor/htm-preact.js';
import { BLOCKS, PARAMS } from '../../../../content/index.js';
import { specName } from '../../../../engine/advisor.js';
import { periodsPerYear } from '../../../../engine/core/time.js';
import { Button, Card, DataTable, Explain, Notice, Pill, RichText, Stat, Stats, Term, Tex } from '../../../components.js';
import { BarChart } from '../../../charts.js';
import { DOW_ABBR, MONTH_ABBR, auto, int, num, pct, signed, withUnit } from '../../../fmt.js';
import { calendarText, driftMode, isLog, joinEs, seasonParts, size, stepUnit, stepsText } from './shared.js';

const R = String.raw;

// ── Ecuaciones ───────────────────────────────────────────────────────────────

function centerTex(model) {
  const mode = driftMode(model);
  const log = isLog(model);
  const seas = !!model.seasonality;
  const jump = model.jumps ? R`(c + \lambda_J\,\mu_J)` : 'c';
  if (mode === 'curve') {
    const curve = model.drift.curve || {};
    const shape = seas && curve.applySeasonalShape ? R` + \tilde s(\tau_k)` : '';
    if (log && curve.anchor === 'mean') return R`m_k = \ln F(\tau_k)${shape} - \ln \mathbb{E}\big[e^{\,d_k - \phi^{k} d_0}\big]`;
    return `m_k = ${log ? R`\ln F(\tau_k)` : R`F(\tau_k)`}${shape}`;
  }
  if (model.mean === 'ar1') {
    if (mode === 'manual') return `m_k = ${seas ? R`\tilde s(\tau_k) + ` : ''}${log ? R`\ln L` : 'L'}`;
    return R`m_k = ${seas ? R`s(\tau_k) + ` : ''}\theta, \qquad \theta = \frac{${model.jumps ? R`c + \lambda_J\,\mu_J` : 'c'}}{1-\phi}`;
  }
  if (mode === 'hist') return R`m_k = x_0 + ${jump}\,k`;
  if (mode === 'manual') return R`m_k = x_0 + \frac{\mu}{P}\,k`;
  return R`m_k = x_0`;
}

/** Las ecuaciones del modelo, una por bloque, con lo que se ha elegido. */
function equations(model) {
  const log = isLog(model);
  const seas = model.seasonality;
  const v = seas ? 'u' : 'x';
  const rows = [{ label: 'Transformación', tex: log ? R`x_t = \ln y_t` : R`x_t = y_t` }];
  if (seas) {
    const comps = seas.components || [];
    const parts = [R`\text{nivel}`];
    if (seas.trend) parts.push(R`g\,\tau`);
    if (comps.includes('hod')) parts.push(seas.interactHodDow && comps.includes('dow') ? R`h^{\,\text{lab}\,|\,\text{fds}}_{\text{hora}(\tau)}` : R`h_{\text{hora}(\tau)}`);
    if (comps.includes('dow')) parts.push(R`d_{\text{día}(\tau)}`);
    if (comps.includes('moy')) parts.push(R`m_{\text{mes}(\tau)}`);
    rows.push({ label: 'Estacionalidad', tex: R`x_t = s(\tau_t) + u_t, \qquad s(\tau) = ${parts.join(' + ')}` });
  }
  rows.push({ label: 'Media', tex: model.mean === 'ar1' ? R`${v}_t = c + \phi\,${v}_{t-1} + \varepsilon_t` : R`${v}_t = c + ${v}_{t-1} + \varepsilon_t` });
  const z = { normal: R`z_t \sim \mathcal{N}(0,\,1)`, t: R`z_t = \sqrt{\tfrac{\nu-2}{\nu}}\;T_\nu`, empirical: R`z_t \sim \hat F_z` }[model.dist] || '';
  rows.push({ label: 'Innovación', tex: R`\varepsilon_t = \sigma_t\,z_t${model.jumps ? ' + J_t' : ''}, \qquad ${z}` });
  rows.push({ label: 'Volatilidad', tex: BLOCKS.vol.options[model.vol]?.formula || R`\sigma_t = \sigma` });
  if (model.jumps) rows.push({ label: 'Saltos', tex: BLOCKS.jumps.options.on.formula });
  rows.push({ label: 'Senda central', tex: centerTex(model) });
  return rows;
}

// ── Cifras principales ───────────────────────────────────────────────────────

const tailWord = (nu) => (nu < 6 ? 'colas muy gruesas' : nu < 12 ? 'colas gruesas' : nu < 30 ? 'colas algo más gruesas que la normal' : 'casi normal');

function sameUnit(freq, text) {
  const re = { QH: /minutos$/, H: /horas$/, D: /días naturales$/, M: /meses$/, Y: /años$/ }[freq];
  return !!re && re.test(text);
}

/** Referencia del histórico con la que comparar el nivel de largo plazo: su mediana en logaritmos, su media si no. */
function levelReference(model, facts) {
  if (!facts) return null;
  const log = isLog(model);
  const value = log ? facts.median : facts.mean;
  return Number.isFinite(value) ? { value, name: log ? 'mediana del histórico' : 'media del histórico' } : null;
}

function headline(model, fit, unit, freq, facts) {
  const d = fit.derived || {};
  const p = fit.params || {};
  const ppy = d.ppy || periodsPerYear(freq);
  const log = isLog(model);
  const sz = (x) => size(x, model, unit);
  // Cifra grande + unidad pequeña: porcentaje en logaritmos; si no, unidades de la variable.
  const big = (x) => (Number.isFinite(x) ? (log ? { value: num(x * 100, 1), unit: '%' } : { value: auto(x), unit }) : { value: '—', unit: null });
  const steps = (n) => { const [value, ...rest] = stepsText(n, freq).split(' '); return { value, unit: rest.join(' ') }; };
  const out = [];
  if (model.vol === 'const') {
    const diffusive = Number.isFinite(p.sigma) ? p.sigma * Math.sqrt(ppy) : d.annualVol;
    if (model.jumps) {
      out.push({ key: 'annualVol', label: 'Volatilidad anualizada, sin saltos', ...big(diffusive), term: 'volatilidad_anualizada',
        sub: Number.isFinite(d.annualVol) ? `contando los saltos: ${sz(d.annualVol)}` : null });
    } else {
      out.push({ key: 'annualVol', label: 'Volatilidad anualizada', ...big(Number.isFinite(d.annualVol) ? d.annualVol : diffusive), term: 'volatilidad_anualizada',
        sub: `σ por ${stepUnit(freq)} × √${num(ppy, 0)}` });
    }
  } else {
    out.push({ key: 'annualVol', label: 'Volatilidad actual, anualizada', ...big(d.annualVolNow), term: 'volatilidad_anualizada',
      sub: 'con la que arranca la simulación' });
    const longRun = Number.isFinite(d.longRunVol);
    if (Number.isFinite(d.annualVol)) {
      out.push(longRun
        ? { key: 'longRunVol', label: 'Volatilidad de largo plazo, anualizada', ...big(d.annualVol), term: 'volatilidad_largo_plazo', sub: 'el nivel al que vuelve' }
        : { key: 'longRunVol', label: 'Volatilidad media del histórico, anualizada', ...big(d.annualVol), term: 'volatilidad_anualizada', sub: 'este modelo no tiene nivel de largo plazo' });
    }
    if (Number.isFinite(d.persistence)) {
      out.push({ key: 'persistence', label: 'Persistencia', value: num(d.persistence, 3), term: 'persistencia',
        sub: Number.isFinite(d.volHalfLife) ? `un exceso de volatilidad se reduce a la mitad en ${stepsText(d.volHalfLife, freq)}` : 'la volatilidad no vuelve a ningún nivel' });
    }
  }
  if (model.mean === 'ar1') {
    // Con reversión, la volatilidad anualizada es solo una unidad de medida: lo que se
    // dispersa de verdad la variable a largo plazo es la desviación estacionaria.
    if (out[0]) out[0].sub = `${out[0].sub ? `${out[0].sub}; ` : ''}es una unidad de medida, no lo que se dispersa en un año`;
    if (Number.isFinite(d.stationarySd)) {
      out.push({ key: 'stationarySd', label: 'Dispersión de largo plazo', ...big(d.stationarySd), sub: 'desviación típica alrededor del nivel al que vuelve' });
    }
    if (Number.isFinite(d.halfLife)) {
      const cal = calendarText(d.halfLife, freq);
      out.push({ key: 'halfLife', label: 'Semivida', ...steps(d.halfLife), term: 'semivida',
        sub: cal && !sameUnit(freq, cal) ? `unos ${cal}` : 'lo que tarda en deshacerse media desviación' });
    }
    if (Number.isFinite(d.longRunLevel)) {
      const ref = levelReference(model, facts);
      out.push({ key: 'theta', label: 'Nivel de largo plazo', value: auto(d.longRunLevel), unit, term: 'nivel_largo_plazo',
        sub: `${log ? 'como mediana de largo plazo' : 'el nivel al que vuelve'}${ref ? `; ${ref.name}: ${withUnit(ref.value, unit)}` : ''}` });
    }
  }
  if (model.dist === 't' && Number.isFinite(p.nu)) {
    out.push({ key: 'nu', label: 'Grados de libertad', value: num(p.nu, 1), term: 't_student', sub: tailWord(p.nu) });
  }
  if (model.jumps && p.jump) {
    if (Number.isFinite(d.jumpsPerYear)) {
      out.push({ key: 'jumpLambda', label: 'Saltos por año', value: num(d.jumpsPerYear, d.jumpsPerYear < 10 ? 1 : 0), term: 'salto',
        sub: d.jumpsPerYear > 0 ? `de media, uno cada ${stepsText(ppy / d.jumpsPerYear, freq)}` : null });
    }
    if (Number.isFinite(p.jump.mu)) {
      out.push({ key: 'jumpMu', label: 'Tamaño medio del salto', term: 'salto',
        value: log ? signed(Math.expm1(p.jump.mu) * 100, 1) : signed(p.jump.mu, 2), unit: log ? '%' : unit,
        sub: `dispersión del tamaño: ${log ? pct(p.jump.sigma, 1) : withUnit(p.jump.sigma, unit)}` });
    }
  }
  return out;
}

// ── Tabla de parámetros ──────────────────────────────────────────────────────

const META = {
  c: 'c', phi: 'phi', sigma: 'sigma', omega: 'omega', alpha: 'alpha', beta: 'beta', gamma: 'gamma', lambda: 'lambda', nu: 'nu',
  'jump.lambda': 'jumpLambda', 'jump.mu': 'jumpMu', 'jump.sigma': 'jumpSigma',
};

/** Parámetros del modelo, en el orden del motor (models/dynamic.js → paramNames). */
function paramKeys(model) {
  const k = ['c'];
  if (model.mean === 'ar1') k.push('phi');
  if (model.vol === 'const') k.push('sigma');
  else if (model.vol === 'ewma') k.push('lambda');
  else if (model.vol === 'garch') k.push('omega', 'alpha', 'beta');
  else k.push('omega', 'alpha', 'gamma', 'beta');
  if (model.dist === 't') k.push('nu');
  if (model.jumps) k.push('jump.lambda', 'jump.mu', 'jump.sigma');
  return k;
}

const getPath = (o, key) => key.split('.').reduce((a, k) => (a === null || a === undefined ? undefined : a[k]), o);

function reading(key, { model, p, se, d, unit, freq, ppy }) {
  const log = isLog(model);
  const sz = (x, dg = 1) => size(x, model, unit, dg);
  const notZero = (v, e) => (Number.isFinite(e) && e > 0 && Math.abs(v) < 2 * e ? ' No se distingue de cero.' : '');
  switch (key) {
    case 'c':
      if (model.mean === 'ar1') return `Con φ fija el nivel de largo plazo${Number.isFinite(d.longRunLevel) ? `: ${withUnit(d.longRunLevel, unit)}` : ''}.`;
      return `Deriva histórica de ${sz(d.annualDrift)} al año${model.jumps ? ' (con el efecto medio de los saltos)' : ''}.${notZero(p.c, se.c)}`;
    case 'phi':
      if (!(p.phi > 0)) return 'La serie rebota de un paso al siguiente: revisa los datos o la estacionalidad.';
      return `Cada paso conserva el ${pct(p.phi, 1)} de la desviación${Number.isFinite(d.halfLife) ? `: semivida de ${stepsText(d.halfLife, freq)}` : ''}.`;
    case 'sigma':
      return `${sz(p.sigma, 2)} por ${stepUnit(freq)}; anualizada, ${sz(p.sigma * Math.sqrt(ppy))}.${model.jumps ? ' No incluye los saltos.' : ''}`;
    case 'omega':
      if (model.vol === 'egarch') return 'Nivel de fondo del logaritmo de la varianza. No se lee por separado.';
      return Number.isFinite(d.longRunVol) && Number.isFinite(d.annualVol)
        ? `Con la persistencia fija la volatilidad de largo plazo: ${sz(d.annualVol)} anualizada.`
        : 'Nivel de fondo de la varianza. No se lee por separado.';
    case 'alpha':
      return model.vol === 'egarch'
        ? 'Cuánto reacciona la volatilidad al tamaño del último shock.'
        : `El ${pct(p.alpha, 1)} del último shock al cuadrado pasa a la varianza siguiente.`;
    case 'beta':
      return model.vol === 'egarch'
        ? `Persistencia de la volatilidad: ${num(p.beta, 3)}.`
        : `El ${pct(p.beta, 1)} de la varianza de un paso se traslada al siguiente.`;
    case 'gamma': {
      const downs = model.vol === 'gjr' ? p.gamma > 0 : p.gamma < 0;
      return `${downs ? 'Las bajadas elevan la volatilidad más que las subidas.' : 'Las subidas elevan la volatilidad más que las bajadas.'}${notZero(p.gamma, se.gamma)}`;
    }
    case 'lambda':
      return `Peso de la varianza anterior; memoria efectiva de unos ${num(1 / Math.max(1e-9, 1 - p.lambda), 0)} pasos.`;
    case 'nu':
      return `${tailWord(p.nu).replace(/^./, (ch) => ch.toUpperCase())}${p.nu > 4 ? `; exceso de curtosis teórico de ${num(6 / (p.nu - 4), 2)}` : '; la curtosis teórica no es finita'}.`;
    case 'jump.lambda':
      return `${num(d.jumpsPerYear, d.jumpsPerYear < 10 ? 1 : 0)} saltos al año de media.`;
    case 'jump.mu':
      return `${p.jump.mu >= 0 ? 'Los saltos son sobre todo hacia arriba' : 'Los saltos son sobre todo hacia abajo'}${log ? `: el salto medio multiplica el precio por ${num(Math.exp(p.jump.mu), 2)}` : `: ${withUnit(p.jump.mu, unit)} de media`}.`;
    case 'jump.sigma':
      return `Dispersión del tamaño de cada salto${p.sigma > 0 ? `: ${num(p.jump.sigma / p.sigma, 1)} veces la volatilidad ordinaria de un paso` : ''}.`;
    default: return '';
  }
}

function paramRows(model, fit, unit, freq) {
  const p = fit.params || {};
  const se = fit.stderr || {};
  const d = fit.derived || {};
  const ctx = { model, p, se, d, unit, freq, ppy: d.ppy || periodsPerYear(freq) };
  const fixed = Array.isArray(p.fixed) ? p.fixed : [];
  const onBound = Array.isArray(fit.onBound) ? fit.onBound : [];
  const rows = paramKeys(model).map((key) => {
    const meta = PARAMS[META[key]] || {};
    const value = getPath(p, key);
    const err = getPath(se, key);
    let seText = Number.isFinite(err) ? auto(err, 3) : '—';
    if (fixed.includes(key)) seText = 'fijado';
    else if (onBound.includes(key)) seText = 'en la cota';
    return { key, symbol: meta.symbol || key, name: meta.name || key, value: Number.isFinite(value) ? auto(value, 4) : '—', se: seText, read: Number.isFinite(value) ? reading(key, ctx) : '' };
  });
  if (p.seasonal) {
    const s = p.seasonal;
    const parts = seasonParts(model.seasonality);
    const level = Number.isFinite(s.level) ? (isLog(model) ? Math.exp(s.level) : s.level) : NaN;
    rows.push({
      key: 'seasonal', symbol: PARAMS.seasonal.symbol, name: PARAMS.seasonal.name,
      value: Number.isFinite(s.nCoef) ? `${int(s.nCoef)} coef.` : '—', se: '—',
      read: `Nivel medio de ${withUnit(level, unit)}${parts.length ? `; perfiles de ${joinEs(parts)}` : ''}${Number.isFinite(s.r2) ? `. Explica el ${pct(s.r2, 1)} de toda la variabilidad de la serie${isLog(model) ? ' (en logaritmos)' : ''}; el resto es la parte aleatoria` : ''}.`,
    });
  }
  return rows;
}

// ── Perfiles estacionales estimados ──────────────────────────────────────────

function slotLabels(n) {
  if (n === 96) return Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);
  return Array.from({ length: n }, (_, i) => String(i));
}

function SeasonalProfiles({ seasonal, model, unit }) {
  const log = isLog(model);
  const charts = useMemo(() => {
    const conv = (arr) => Array.from(arr, (e) => (log ? Math.expm1(e) : e));
    const out = [];
    const hod = seasonal.hod || seasonal.hodWorkday;
    if (Array.isArray(hod)) {
      out.push({
        id: 'hod', title: 'Perfil de las horas del día', categories: slotLabels(hod.length), values: conv(hod),
        name: seasonal.hodWeekend ? 'Laborables' : 'Efecto', xLabel: hod.length === 96 ? 'cuarto de hora' : 'hora del día',
        compare: Array.isArray(seasonal.hodWeekend) ? { name: 'Fin de semana', values: conv(seasonal.hodWeekend) } : undefined,
      });
    }
    if (Array.isArray(seasonal.dow)) out.push({ id: 'dow', title: 'Perfil de la semana', categories: DOW_ABBR, values: conv(seasonal.dow), name: 'Efecto' });
    if (Array.isArray(seasonal.moy)) out.push({ id: 'moy', title: 'Perfil del año', categories: MONTH_ABBR, values: conv(seasonal.moy), name: 'Efecto' });
    return out;
  }, [seasonal, log]);
  if (!charts.length) return null;
  return html`<div class="stack tight">
    <h4>El patrón estacional estimado</h4>
    <p class="small muted">Cada barra es lo que se aparta esa franja del nivel medio${log ? ', en porcentaje' : `, en ${unit || 'unidades de la variable'}`}. Comprueba que la forma tiene sentido físico: si es dentada o sin lógica, ese perfil es ruido.</p>
    <div class="grid auto">
      ${charts.map((c) => html`<${BarChart} key=${c.id} title=${c.title} categories=${c.categories} values=${c.values} compare=${c.compare}
        name=${c.name} xLabel=${c.xLabel} percent=${log} unit=${log ? '' : unit} labels=${false} height=${210} />`)}
    </div>
  </div>`;
}

// ── Tarjeta ──────────────────────────────────────────────────────────────────

const ESTIMATORS = {
  mco: 'mínimos cuadrados (forma cerrada)', mv: 'máxima verosimilitud', cmv: 'cuasi-máxima verosimilitud gaussiana',
  filtro: 'parámetros guardados (sin reestimar)', manual: 'parámetros a mano',
};

/**
 * @param variable   variable con `model` dinámico y `fit` vigente
 * @param onValidate ir a la pestaña Validación
 * @param onRefit    volver a calibrar
 */
export function Calibrado({ variable, freq, facts, busy, onValidate, onRefit }) {
  const model = variable.model;
  const fit = variable.fit;
  const unit = variable.unit || '';
  const eqs = useMemo(() => equations(model), [model]);
  const heads = useMemo(() => headline(model, fit, unit, freq, facts), [model, fit, unit, freq, facts]);
  // Aviso si el nivel al que vuelve el modelo queda lejos de lo que ha sido habitual en el histórico.
  const ref = levelReference(model, facts);
  const level = fit.derived ? fit.derived.longRunLevel : null;
  const levelFar = model.mean === 'ar1' && ref && Number.isFinite(level) && ref.value !== 0 && Math.abs(level - ref.value) > 0.2 * Math.abs(ref.value);
  const rows = useMemo(() => paramRows(model, fit, unit, freq), [model, fit, unit, freq]);
  const log = isLog(model);
  const warn = fit.converged === false;
  const warnings = Array.isArray(fit.warnings) ? fit.warnings : [];
  const readKeys = [...new Set(heads.map((h) => h.key))].filter((k) => PARAMS[k]);

  return html`<${Card} id="modelo-calibrado" kicker="El modelo calibrado" title=${specName(model)}
    sub=${html`<span class="mdl-fit-line">${warn ? html`<${Pill} tone="warn">con incidencias<//>` : html`<${Pill} tone="good">estimación correcta<//>`}
      <span>Estimado por ${ESTIMATORS[fit.estimator] || 'máxima verosimilitud'} con ${int(fit.nObs)} observaciones.</span></span>`}
    actions=${html`<${Button} id="modelo-recalibrar" small variant="ghost" icon="refresh" busy=${busy} onClick=${onRefit}>Volver a calibrar<//>`}
    foot=${html`<span class="mdl-foot-text small muted">Un modelo calibrado no es todavía un modelo que funcione: falta mirar sus residuos y probarlo fuera de muestra.</span>
      <${Button} id="modelo-validar" variant="primary" icon="chevronRight" onClick=${onValidate}>Ver si el modelo funciona<//>`}>

    <div class="stack tight">
      <h4>Las ecuaciones</h4>
      <dl class="mdl-eqs">
        ${eqs.map((e) => html`<dt key=${`t-${e.label}`}>${e.label}</dt><dd key=${`d-${e.label}`}><${Tex} tex=${e.tex} block /></dd>`)}
      </dl>
      <p class="small muted mdl-legend"><${Tex} tex="y_t" /> es el valor de la variable; <${Tex} tex="x_t" />, el mismo valor en la escala del modelo; <${Tex} tex=${R`\varepsilon_t`} />, el shock de cada paso y <${Tex} tex="z_t" />, ese shock medido en volatilidades; <${Tex} tex="m_k" /> es el centro de las trayectorias en el paso <${Tex} tex="k" />.</p>
    </div>

    <div class="stack tight">
      <h4>Lo que dice, en cifras que reconoces</h4>
      <${Stats} ruled>
        ${heads.map((h) => html`<${Stat} key=${h.label} label=${h.label} value=${h.value} unit=${h.unit} sub=${h.sub} term=${h.term} big />`)}
      <//>
      ${levelFar ? html`<div id="aviso-nivel"><${Notice} tone="warn">El nivel de largo plazo estimado (${withUnit(level, unit)}) queda lejos de la ${ref.name} (${withUnit(ref.value, unit)}). Puede ocurrir cuando la reversión es lenta o cuando la volatilidad cambia mucho, porque la calibración da más peso a los periodos tranquilos. Las trayectorias volverán a ese nivel: si no es el que esperas, fíjalo a mano o ancla la senda central a una curva en la decisión 7.<//></div>` : null}
      <${Explain} title="Cómo leer estas cifras">
        ${readKeys.map((k) => html`<${RichText} key=${k} text=${`**${PARAMS[k].name}.** ${PARAMS[k].howToRead}`} />`)}
      <//>
    </div>

    <div class="stack tight">
      <h4>Todos los parámetros</h4>
      <div class="mdl-params"><${DataTable} caption="Parámetros calibrados" columns=${[
        { key: 'symbol', label: 'Símbolo', render: (r) => html`<${Tex} tex=${r.symbol} />` },
        { key: 'name', label: 'Parámetro y lectura', render: (r) => html`<span class="mdl-pname">${r.name}</span>${r.read ? html`<span class="mdl-read">${r.read}</span>` : null}` },
        { key: 'value', label: 'Estimación', num: true, render: (r) => html`<span class="mdl-cell-label">Estimación</span>${r.value}` },
        { key: 'se', label: 'Error estándar', num: true, title: 'Cuánto podría cambiar la estimación con otra muestra parecida',
          render: (r) => html`<span class="mdl-cell-label">Error estándar</span>${r.se}` },
      ]} rows=${rows} /></div>
      <p class="small muted">Por ${stepUnit(freq)} y en la escala del modelo (${log ? 'logaritmos' : 'las unidades de la variable'}). El <${Term} id="error_estandar">error estándar<//> mide la precisión de cada estimación: si es del tamaño del propio parámetro, el dato dice poco.</p>
    </div>

    ${fit.params && fit.params.seasonal ? html`<${SeasonalProfiles} seasonal=${fit.params.seasonal} model=${model} unit=${unit} />` : null}

    <div class="stack tight">
      <h4>El ajuste</h4>
      <dl class="kv mdl-fitstats">
        <dt>Observaciones</dt><dd id="fit-nobs">${int(fit.nObs)}</dd>
        <dt>Parámetros estimados</dt><dd id="fit-nparams">${int(fit.nParams)}${model.seasonality ? ' (con los coeficientes estacionales)' : ''}</dd>
        <dt><${Term} id="log_verosimilitud">Log-verosimilitud<//>${log ? ' (escala del modelo)' : ''}</dt><dd id="fit-loglik">${num(fit.logLik, 2)}</dd>
        ${log && Number.isFinite(fit.logLikY) ? html`<dt>Log-verosimilitud (unidades de la variable)</dt><dd>${num(fit.logLikY, 2)}</dd>` : null}
        <dt><${Term} id="aic">AIC<//></dt><dd id="fit-aic">${num(fit.aic, 2)}</dd>
        <dt><${Term} id="bic">BIC<//></dt><dd id="fit-bic">${num(fit.bic, 2)}</dd>
      </dl>
      <p class="small muted">AIC y BIC solo sirven para comparar modelos de esta misma serie: gana el más bajo.${log ? ' Se calculan en las unidades de la variable para que valgan también frente a un modelo sin logaritmos.' : ''}</p>
    </div>

    ${warn ? html`<${Notice} tone="warn"><strong>La calibración ha terminado con incidencias.</strong> ${fit.message || ''}
      <div class="mdl-notice-more">Qué significa: el optimizador no ha encontrado un máximo claro o algún parámetro se ha quedado pegado a su límite, así que los datos no identifican bien este modelo. Qué probar: una volatilidad más sencilla (GARCH en lugar de GJR o EGARCH, o constante), quitar los saltos, revisar datos atípicos en Datos o comparar con otros modelos aquí abajo y elegir uno que sí converja.</div><//>` : null}
    ${warnings.map((w, i) => html`<${Notice} key=${i} tone="info">${w}<//>`)}
  <//>`;
}
