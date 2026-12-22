// Pestaña Modelo · decisión 7, la senda central: hacia dónde apunta el centro de las
// trayectorias. Cuatro modos (histórica, sin tendencia, manual, anclada a una curva) con sus
// entradas. Todo se escribe con setDrift y no obliga a recalibrar.

import { html, useState } from '../../../../../vendor/htm-preact.js';
import { BLOCKS } from '../../../../content/index.js';
import { FREQS, periodsPerYear } from '../../../../engine/core/time.js';
import { variableById } from '../../../store.js';
import { setDrift } from '../../../actions.js';
import { Explain, Notice, NumberInput, RichText, Term, Toggle, toast } from '../../../components.js';
import { auto, dateFor, num, pct, withUnit } from '../../../fmt.js';
import {
  Choices, ProposalTag, Seg, advisorChoice, calendarText, choiceLabel, driftMode, isLog, roundSig, size, stepOf, stepsText, useDebounced,
} from './shared.js';
import { CurvePreview, PointsEditor, curveAt } from './puntos.js';

const MODES = ['hist', 'zero', 'manual', 'curve'];
const YEAR_MS = 365.25 * 86_400_000;

function HistDetail({ model, fit, facts, freq, unit }) {
  const d = (fit && fit.derived) || {};
  const ppy = periodsPerYear(freq);
  const log = isLog(model);
  if (model.mean === 'ar1') {
    if (!fit || !Number.isFinite(d.longRunLevel)) {
      return html`<p class="mdl-p">Las trayectorias volverán al nivel de largo plazo que salga de la calibración${model.seasonality ? ', con el patrón estacional encima' : ''}. Lo verás aquí en cuanto calibres.</p>`;
    }
    const ref = log ? facts.median : facts.mean;
    return html`<p class="mdl-p">Nivel de largo plazo estimado: <strong class="num">${withUnit(d.longRunLevel, unit)}</strong>${log ? ' (es una mediana)' : ''}${model.seasonality ? ', más el patrón estacional' : ''}${Number.isFinite(ref) ? `; la ${log ? 'mediana' : 'media'} del histórico es ${withUnit(ref, unit)}` : ''}.
      Las trayectorias parten del último dato (${withUnit(facts.lastY, unit)}) y recorren la mitad de la distancia cada ${stepsText(d.halfLife, freq)}${calendarText(d.halfLife, freq) ? ` (${calendarText(d.halfLife, freq)})` : ''}.${' '}
      <${Term} id="nivel_largo_plazo">¿Qué es el nivel de largo plazo?<//></p>`;
  }
  if (!fit || !Number.isFinite(d.annualDrift)) {
    return html`<${Notice} tone="warn">La senda prolongará la deriva media del histórico, que se conocerá al calibrar. Es la cifra peor estimada de cualquier modelo: unos pocos años no bastan para distinguir una tendencia del azar.<//>`;
  }
  const se = fit.stderr && Number.isFinite(fit.stderr.c) ? fit.stderr.c * ppy : NaN;
  const t = Number.isFinite(se) && se > 0 ? Math.abs(d.annualDrift / se) : NaN;
  const years = Number.isFinite(facts.years) ? facts.years : NaN;
  return html`<div class="stack tight">
    <p class="mdl-p">Deriva histórica: <strong class="num">${size(d.annualDrift, model, unit)}</strong> al año (anualizada: la deriva por ${FREQS[freq]?.unit || 'paso'} multiplicada por ${num(ppy, 0)} pasos por año${model.jumps ? '; incluye el efecto medio de los saltos' : ''}).
      ${log ? ` La mediana de las trayectorias ${d.annualDrift >= 0 ? 'crecería' : 'bajaría'} un ${pct(Math.abs(Math.expm1(d.annualDrift)), 1)} cada año.` : ''}</p>
    <${Notice} tone="warn">Es la cifra peor estimada del modelo${Number.isFinite(years) ? `: con ${num(years, 1)} años de histórico` : ''}${Number.isFinite(se) ? `, su error estándar es de ±${size(se, model, unit)} al año` : ''}.
      ${Number.isFinite(t) ? (t < 2 ? ' No se distingue de cero: prolongarla es apostar por el azar del periodo.' : ' Es estadísticamente clara, pero prolongarla todo el horizonte sigue siendo una hipótesis: compruébala.') : ''}${' '}
      <${Term} id="deriva">¿Por qué se estima tan mal?<//><//>
  </div>`;
}

function CurveDetail({ variable, model, facts, freq, unit, history, horizonEnd, save }) {
  const curve = model.drift.curve || {};
  const points = curve.points || [];
  const log = isLog(model);
  const anchor = curve.anchor === 'mean' ? 'mean' : 'median';
  const interp = curve.interp === 'step' ? 'step' : 'linear';
  const A = BLOCKS.anchor;
  const nonPositive = log && points.some((p) => !(p.v > 0));
  const lastPoint = points.length ? points[points.length - 1] : null;
  const seeded = points.length === 1 && points[0].t === facts.lastT && points[0].v === facts.lastY;
  const atOrigin = points.length ? curveAt(points, interp, facts.lastT) : NaN;
  const gap = Number.isFinite(atOrigin) && Number.isFinite(facts.lastY) && facts.lastY !== 0 ? Math.abs(atOrigin - facts.lastY) / Math.abs(facts.lastY) : 0;
  return html`<div class="stack">
    <p class="mdl-p">Escribe los puntos de tu curva (precios forward, presupuesto o un escenario). Entre punto y punto se interpola; antes del primero y después del último se mantiene el valor del extremo.</p>
    <${PointsEditor} idPrefix="curva" points=${points} freq=${freq} unit=${unit}
      onChange=${(pts) => save({ curve: { points: pts } })} />
    ${seeded ? html`<p class="small muted mdl-inline-note">Para empezar se ha puesto como primer punto el último dato del histórico. Añade debajo los puntos de tu curva o pega dos columnas.</p>` : null}
    ${points.length === 0 ? html`<${Notice} tone="warn">La curva no tiene ningún punto completo. Sin curva no se pueden generar las trayectorias: añade al menos una fecha con su valor.<//>` : null}
    ${nonPositive ? html`<${Notice} tone="critical">El modelo trabaja en logaritmos: todos los valores de la curva tienen que ser mayores que cero.<//>` : null}
    <${Seg} id="curva-interp" label="Cómo se unen los puntos" value=${interp}
      onChange=${(v) => setDrift(variable.id, { curve: { interp: v } })}
      options=${[{ value: 'step', label: 'Escalón' }, { value: 'linear', label: 'Lineal' }]}
      hint=${interp === 'step'
        ? 'Escalón: cada valor vale desde su fecha hasta el punto siguiente. Es lo natural en una curva forward por meses o trimestres.'
        : 'Lineal: una recta entre cada dos puntos. Úsala cuando los puntos son hitos de una evolución continua.'} />
    ${model.seasonality ? html`<div class="stack tight">
      <${Toggle} id="curva-estacional" checked=${!!curve.applySeasonalShape} label="Aplicar el perfil estacional sobre la curva"
        onChange=${(v) => setDrift(variable.id, { curve: { applySeasonalShape: v } })} />
      <div class="field-hint">Si la curva es más gruesa que tus datos (mensual frente a horaria), el nivel lo pone la curva y la forma, el patrón estacional estimado, centrado en media cero.</div>
    </div>` : null}
    ${log ? html`<div class="stack tight">
      <${Seg} id="curva-ancla" label=${A.question} value=${anchor}
        onChange=${(v) => setDrift(variable.id, { curve: { anchor: v } })}
        options=${[{ value: 'median', label: 'La mediana' }, { value: 'mean', label: 'La media' }]}
        hint=${A.options[anchor].oneLiner} />
      <${Explain} title="¿Anclar la mediana o la media? La diferencia">
        <${RichText} text=${A.intro} />
        ${['median', 'mean'].map((k) => html`<div class="mdl-opt-doc" key=${k}>
          <h4>${A.options[k].label}</h4>
          <${RichText} text=${A.options[k].whatItIs} />
          <${RichText} text=${`**Elígela cuando…** ${A.options[k].chooseWhen}`} />
          <${RichText} text=${`**Ten en cuenta…** ${A.options[k].avoidWhen}`} />
        </div>`)}
      <//>
    </div>` : null}
    ${points.length ? html`<${CurvePreview} points=${points} interp=${interp} history=${history} freq=${freq} unit=${unit} until=${horizonEnd}
      title="La curva frente al final del histórico"
      caption=${model.mean === 'ar1'
        ? 'Con reversión a la media, las trayectorias parten del último dato y convergen hacia la curva.'
        : 'Con paseo aleatorio, las trayectorias se centran en la curva desde el primer paso.'} />` : null}
    ${model.mean === 'rw' && gap > 0.05 ? html`<${Notice} tone="info">En la fecha del último dato la curva vale ${withUnit(atOrigin, unit)} y el histórico acaba en ${withUnit(facts.lastY, unit)}. Con paseo aleatorio verás ese escalón en el primer paso simulado. Si no lo quieres, empieza la curva en el último dato.<//>` : null}
    ${lastPoint && Number.isFinite(horizonEnd) && lastPoint.t < horizonEnd - 86_400_000 ? html`<${Notice} tone="info">La curva termina el ${dateFor(lastPoint.t, freq)} y la petición actual de trayectorias llega hasta el ${dateFor(horizonEnd, freq)} aproximadamente: desde el último punto se mantiene su valor (${withUnit(lastPoint.v, unit)}).<//>` : null}
  </div>`;
}

/**
 * Opciones y entradas de la senda central.
 * `shown`: la especificación que se enseña (el modelo, o la propuesta si aún no hay modelo).
 * `ensureModel()`: crea el modelo a partir de la propuesta si todavía no existe.
 * `onAdjust(notas)`: avisa a la tarjeta de los ajustes hechos.
 */
export function Senda({ variable, shown, hasModel, rec, facts, freq, history, horizonEnd, ensureModel, onAdjust }) {
  const model = shown;
  const unit = variable.unit || '';
  const mode = driftMode(model);
  const adv = advisorChoice(rec, 'drift', model);
  const step = stepOf(rec, 'drift');
  const log = isLog(model);
  const ar = model.mean === 'ar1';
  const fit = hasModel ? variable.fit : null;
  const O = BLOCKS.drift.options;
  const [levelErr, setLevelErr] = useState(null);
  const save = useDebounced((patch) => setDrift(variable.id, patch), 450);

  const pickMode = (m) => {
    if (hasModel && m === mode) return;
    try {
      ensureModel();
      const cur = variableById(variable.id);
      const cm = cur.model;
      const patch = { mode: m };
      const out = [];
      if (m === 'manual' && cm.mean === 'ar1' && !Number.isFinite(cm.drift.level)) {
        const start = Number.isFinite(cur.fit?.derived?.longRunLevel) ? cur.fit.derived.longRunLevel : facts.lastY;
        patch.level = roundSig(start, 4);
        out.push(`Como punto de partida se ha puesto ${Number.isFinite(cur.fit?.derived?.longRunLevel) ? 'el nivel de largo plazo estimado' : 'el último dato'}: cámbialo por el tuyo.`);
      }
      if (m === 'manual' && cm.mean === 'rw' && !Number.isFinite(cm.drift.annual)) patch.annual = 0;
      if (m === 'curve' && !(cm.drift.curve?.points || []).length && Number.isFinite(facts.lastT) && Number.isFinite(facts.lastY)) {
        patch.curve = { points: [{ t: facts.lastT, v: facts.lastY }] };
      }
      const label = choiceLabel({ ...cm, drift: { ...cm.drift, ...patch } }, 'drift', unit);
      const advNow = advisorChoice(rec, 'drift', cm);
      const reason = `${label}. ${!step ? '' : m === advNow ? 'Coincide con la propuesta del consejero.' : `El consejero proponía «${choiceLabel({ ...cm, drift: { ...cm.drift, mode: advNow } }, 'drift', unit)}».`}`.trim();
      setDrift(variable.id, patch, { reason });
      onAdjust(out);
    } catch (e) {
      toast(e.message || 'No se ha podido cambiar la senda central.', 'critical');
    }
  };

  const options = MODES.map((m) => {
    const off = m === 'zero' && ar;
    return {
      value: m,
      title: m === 'hist' ? (ar ? 'Histórica: el nivel de largo plazo estimado' : 'Histórica: la deriva del histórico') : O[m].label,
      text: O[m].oneLiner,
      badge: adv === m ? html`<${ProposalTag} />` : null,
      disabled: off,
      why: off ? 'Con reversión a la media no cambia nada respecto a la histórica: las trayectorias vuelven al nivel de largo plazo.' : null,
    };
  });

  const annualShown = Number.isFinite(model.drift.annual) ? Number(((log ? 100 : 1) * model.drift.annual).toPrecision(12)) : 0;
  return html`<div class="stack">
    <${Choices} id="drift" ariaLabel=${BLOCKS.drift.question} value=${mode} onChange=${pickMode} options=${options} />
    <div class="mdl-sub">
      ${mode === 'hist' ? html`<${HistDetail} model=${model} fit=${fit} facts=${facts} freq=${freq} unit=${unit} />` : null}
      ${mode === 'zero' ? html`<p class="mdl-p">El centro de las trayectorias se queda en el último dato: <strong class="num">${withUnit(facts.lastY, unit)}</strong>${Number.isFinite(facts.lastT) ? ` (${dateFor(facts.lastT, freq)})` : ''}.
        ${log ? ' En logaritmos ese centro es la mediana; la media de las trayectorias queda algo por encima.' : ''}</p>` : null}
      ${mode === 'manual' && !ar ? html`<${NumberInput} id="drift-anual" label="Deriva por año" value=${annualShown} width="9em"
        unit=${log ? '% al año' : `${unit || 'unidades'} al año`} min=${log ? -500 : undefined} max=${log ? 500 : undefined}
        onChange=${(x) => save({ annual: log ? x / 100 : x })}
        hint=${log
          ? `En logaritmos se escribe como porcentaje anual. Con ${auto(annualShown, 4)} %, la mediana de las trayectorias ${annualShown >= 0 ? 'sube' : 'baja'} un ${pct(Math.abs(Math.expm1(annualShown / 100)), 1)} cada año. Se reparte por igual entre los ${num(periodsPerYear(freq), 0)} pasos del año.`
          : `En las unidades de la variable por año. Se reparte por igual entre los ${num(periodsPerYear(freq), 0)} pasos del año.`} />` : null}
      ${mode === 'manual' && ar ? html`<div class="stack tight">
        <${NumberInput} id="drift-nivel" label="Nivel de largo plazo" value=${Number.isFinite(model.drift.level) ? model.drift.level : null} unit=${unit || null} width="9em"
          onChange=${(x) => {
            if (log && !(x > 0)) { setLevelErr('El modelo trabaja en logaritmos: el nivel tiene que ser mayor que cero.'); return; }
            setLevelErr(null);
            save({ level: x });
          }}
          hint=${`En las unidades de la variable. Las trayectorias parten del último dato (${withUnit(facts.lastY, unit)}) y revierten hacia este nivel${model.seasonality ? ', con la forma estacional encima' : ''}.`} />
        ${levelErr ? html`<div class="field-error" role="alert">${levelErr}</div>` : null}
        ${!Number.isFinite(model.drift.level) ? html`<${Notice} tone="warn">Falta el nivel de largo plazo: sin él no se pueden generar las trayectorias.<//>` : null}
      </div>` : null}
      ${mode === 'curve' ? html`<${CurveDetail} variable=${variable} model=${model} facts=${facts} freq=${freq} unit=${unit}
        history=${history} horizonEnd=${horizonEnd} save=${save} />` : null}
    </div>
    <p class="small muted mdl-inline-note">Cambiar la senda central no obliga a recalibrar: solo mueve el centro de las trayectorias. La volatilidad, las colas y la dependencia siguen siendo las calibradas.</p>
  </div>`;
}

export { YEAR_MS };
