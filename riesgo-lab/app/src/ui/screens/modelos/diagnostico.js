// Pestaña Diagnóstico de la pantalla Modelos: interroga al histórico de una variable.
//
// Guion: un resumen («Lo que dice el histórico») y siete preguntas, cada una con el mismo
// esquema —la pregunta, los gráficos que dejan ver la respuesta, los veredictos y qué implica
// para el modelo—, y al final la propuesta del consejero y un cajetín para preguntar a Claude.
//
//   diagnostico/read.js      lectura en llano del objeto Diagnostics (funciones puras)
//   diagnostico/parts.js     sección plegable, veredictos, cuadro ADF × KPSS, montaje escalonado
//   diagnostico/sections.js  el cuerpo de cada pregunta
//
// El diagnóstico y la recomendación llegan de actions.ensureDiagnostics (los calcula el
// worker); aquí no se llama al motor.

import { html, useEffect, useMemo, useState } from '../../../../vendor/htm-preact.js';
import { specName } from '../../../engine/advisor.js';
import { FREQS } from '../../../engine/core/time.js';
import { dataKey, getSeries, getState, useStore } from '../../store.js';
import { ensureDiagnostics } from '../../actions.js';
import { AiBox } from '../../assistant.js';
import { Button, Card, Explain, Icon, Notice, Pill, Recommend, Spinner, Stat, Stats } from '../../components.js';
import { auto, date, dateFor, int, pct, signed } from '../../fmt.js';
import {
  FINDING_LABELS, FINDING_ORDER, adjustedText, contextText, fin, levelReading, proposedScale, readFindings, spanText, withUnit,
} from './diagnostico/read.js';
import { BLOCK_LABELS, FindingPill, Section, goModel } from './diagnostico/parts.js';
import {
  CalendarioBody, MemoriaBody, NivelBody, SaltosBody, SerieBody, VariacionesBody, VolatilidadBody,
} from './diagnostico/sections.js';

const SECTIONS = [
  { id: 'serie', title: '¿Cómo es la serie?', block: 'transform', finding: 'escala', Body: SerieBody },
  { id: 'nivel', title: '¿Vuelve a un nivel o vaga sin ancla?', block: 'mean', finding: 'nivel', Body: NivelBody },
  { id: 'variaciones', title: '¿Cómo son sus variaciones?', block: 'dist', finding: 'colas', Body: VariacionesBody },
  { id: 'volatilidad', title: '¿La volatilidad viene en rachas?', block: 'vol', finding: 'volatilidad', Body: VolatilidadBody },
  { id: 'saltos', title: '¿Hay saltos?', block: 'jumps', finding: 'saltos', Body: SaltosBody },
  { id: 'calendario', title: '¿Hay un patrón de calendario?', block: 'seasonality', finding: 'calendario', Body: CalendarioBody },
  { id: 'memoria', title: '¿Queda memoria en las variaciones?', block: 'mean', finding: 'memoria', Body: MemoriaBody },
];

/** Sección a la que lleva cada línea del resumen. */
const FINDING_SECTION = {
  escala: 'serie', nivel: 'nivel', colas: 'variaciones', volatilidad: 'volatilidad', saltos: 'saltos',
  calendario: 'calendario', memoria: 'memoria', datos: 'serie',
};

// Lo que se dejó abierto se conserva al cambiar de variable (la pestaña se vuelve a montar).
const remembered = { serie: true, nivel: true };

function lastFinite(y) {
  for (let i = (y?.length || 0) - 1; i >= 0; i--) if (Number.isFinite(y[i])) return y[i];
  return NaN;
}

// ── Resumen ──────────────────────────────────────────────────────────────────

function Summary({ ctx, findings, onGo, allOpen, onToggleAll }) {
  const { d, rec, series, unit, freq, isLog } = ctx;
  const fi = FREQS[freq];
  const r = d.returns || {};
  const days = fin(d.start) && fin(d.end) ? (d.end - d.start) / 86_400_000 : NaN;
  const std = r.describe?.std;
  const notes = d.notes || [];
  return html`<${Card} id="diag-resumen" kicker="Resumen" title="Lo que dice el histórico"
    sub="Las constantes vitales de la serie y la respuesta corta a cada pregunta. Pulsa una línea para ver de dónde sale."
    actions=${html`<${Button} small variant="ghost" id="diag-abrir-todas" icon=${allOpen ? 'minus' : 'plus'} onClick=${onToggleAll}>${allOpen ? 'Plegar todas' : 'Abrir todas'}<//>`}
    foot=${rec?.primary?.name ? html`<span class="recommend-tag">Propuesta</span>
      <span class="grow dg-summary-foot">Con todo esto, el consejero propone <strong>${rec.primary.name}</strong>.</span>
      <${Button} small variant="ghost" icon="chevronDown" id="diag-ver-propuesta" onClick=${() => onGo('propuesta')}>Ver por qué<//>` : null}>
    <${Stats} ruled>
      <${Stat} label="Datos" value=${int(d.n)} sub=${fi ? `frecuencia ${fi.label.toLowerCase()}` : null} />
      <${Stat} label="Periodo" value=${fin(days) && days > 0 ? spanText(days) : '—'} sub=${d.n ? `${date(d.start)} – ${date(d.end)}` : null} />
      <${Stat} label="Último valor" value=${auto(lastFinite(series?.y))} unit=${unit} sub=${d.n ? dateFor(d.end, freq) : null} />
      ${isLog
        ? html`<${Stat} label="Volatilidad anualizada" value=${pct(r.annualVol, 1)} term="volatilidad_anualizada"
            sub=${fin(std) ? `${pct(std, 2)} por ${fi?.unit || 'paso'}` : null} />`
        : html`<${Stat} label=${`Volatilidad por ${fi?.unit || 'paso'}`} value=${auto(std)} unit=${unit} term="volatilidad"
            sub=${fin(r.annualVol) ? `anualizada: ${withUnit(r.annualVol, unit)}${d.flags?.meanReverting ? ' (orientativa: la serie revierte)' : ''}` : null} />`}
    <//>
    <ul class="dg-findings" aria-label="Hallazgos">
      ${FINDING_ORDER.map((k) => {
        const f = findings[k];
        if (!f) return null;
        const target = FINDING_SECTION[k];
        const inner = html`<span class="dg-finding-label">${FINDING_LABELS[k]}</span>
          <span class="dg-finding-main"><${FindingPill} finding=${f} /><span class="dg-finding-detail">${f.detail}</span></span>
          ${target ? html`<span class="dg-finding-go" aria-hidden="true"><${Icon} name="chevronRight" size=${14} /></span>` : html`<span />`}`;
        return html`<li class="dg-finding" key=${k} data-key=${k} data-tone=${f.tone}>
          ${target
            ? html`<button type="button" class="dg-finding-row" id=${`diag-hallazgo-${k}`} title="Ver de dónde sale" onClick=${() => onGo(target)}>${inner}</button>`
            : html`<div class="dg-finding-row static" id=${`diag-hallazgo-${k}`}>${inner}</div>`}
        </li>`;
      })}
    </ul>
    ${notes.length ? html`<${Explain} title=${`Notas del análisis (${notes.length})`} open>
      <ul class="dg-notes">${notes.map((n, i) => html`<li key=${i}>${n}</li>`)}</ul>
    <//>` : null}
  <//>`;
}

// ── Propuesta del consejero ──────────────────────────────────────────────────

function Proposal({ rec, variable }) {
  if (!rec || !rec.primary) {
    return html`<${Card} id="diag-propuesta" kicker="Y ahora" title="La propuesta del consejero">
      <p class="muted">No se ha podido construir una propuesta con este diagnóstico. Puedes elegir el modelo bloque a bloque en la pestaña Modelo.</p>
      <div class="row"><${Button} variant="primary" icon="chevronRight" id="diag-ir-modelo" onClick=${() => goModel(null)}>Ir a decidir el modelo<//></div>
    <//>`;
  }
  const current = variable.model ? specName(variable.model) : null;
  const same = current && current === rec.primary.name;
  const warnings = rec.warnings || [];
  const alts = (rec.alternatives || []).slice(0, 3);
  return html`<${Card} id="diag-propuesta" kicker="Y ahora" title="La propuesta del consejero"
    sub="El diagnóstico, traducido a un modelo decisión a decisión. Es un punto de partida: cada bloque se puede cambiar.">
    <${Recommend} tag="Propuesta" title=${rec.primary.name}
      actions=${same ? html`<${Pill} tone="good">es el modelo actual<//>` : null}>
      <ol class="dg-decisions">
        ${(rec.steps || []).map((s) => html`<li key=${s.decision}>
          <span class="dg-dec-block">${BLOCK_LABELS[s.decision] || s.decision}</span>
          <span class="dg-dec-choice">${s.label || s.choice}</span>
          <span class="dg-dec-why">${s.why}</span>
        </li>`)}
      </ol>
      ${warnings.map((w, i) => html`<${Notice} key=${i} tone=${w.level === 'warn' ? 'warn' : 'info'}>${w.text}<//>`)}
      ${alts.length ? html`<p class="small muted">Alternativas que conviene comparar en la pestaña Modelo: ${alts.map((a) => a.name).join(' · ')}.</p>` : null}
      ${current && !same ? html`<p class="small muted">Ahora mismo la variable usa: <strong>${current}</strong>.</p>` : null}
      <div class="row">
        <${Button} variant="primary" icon="chevronRight" id="diag-ir-modelo" onClick=${() => goModel(null)}>Ir a decidir el modelo<//>
      </div>
    <//>
  <//>`;
}

// ── Pestaña ──────────────────────────────────────────────────────────────────

export default function Diagnostico({ variable }) {
  const id = variable ? variable.id : null;
  const hasHistory = !!variable && variable.kind === 'historical' && !!variable.seriesId;
  const key = variable ? `${dataKey(variable)}|${variable.nature?.category}|${variable.nature?.canBeNegative}` : '';
  const busy = useStore((s) => !!s.runtime.busy[`diag:${id}`]);
  // Si el diagnóstico de estos mismos datos ya está calculado, se pinta sin pasar por «Analizando…».
  const cached = () => {
    if (!hasHistory) return null;
    const rt = getState().runtime;
    const dg = rt.diagnostics[id];
    const rc = rt.recommendations[id];
    return dg && rc && dg.key === key && rc.key === key && dg.value ? { diagnostics: dg.value, recommendation: rc.value } : null;
  };
  const [state, setState] = useState(() => {
    const out = cached();
    return out ? { status: 'ready', out, error: null } : { status: 'loading', out: null, error: null };
  });
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(() => ({ ...remembered }));

  useEffect(() => {
    let alive = true;
    if (!hasHistory) { setState({ status: 'none', out: null, error: null }); return undefined; }
    const have = attempt === 0 ? cached() : null;
    setState((cur) => (have && cur.status === 'ready' && cur.out.diagnostics === have.diagnostics ? cur
      : have ? { status: 'ready', out: have, error: null } : { status: 'loading', out: null, error: null }));
    ensureDiagnostics(id, { force: attempt > 0 })
      .then((out) => {
        if (!alive) return;
        if (!out || !out.diagnostics) { setState({ status: 'none', out: null, error: null }); return; }
        setState((cur) => (cur.status === 'ready' && cur.out.diagnostics === out.diagnostics && cur.out.recommendation === out.recommendation ? cur : { status: 'ready', out, error: null }));
      })
      .catch((e) => { if (alive) setState({ status: 'error', out: null, error: (e && e.message) || 'El motor no ha devuelto el diagnóstico.' }); });
    return () => { alive = false; };
  }, [id, key, attempt, hasHistory]);

  const d = state.out ? state.out.diagnostics : null;
  const rec = state.out ? state.out.recommendation : null;
  const series = hasHistory ? getSeries(variable.seriesId) : null;
  const unit = (variable && variable.unit) || '';
  const name = (variable && variable.name) || 'la variable';

  const findings = useMemo(() => (d ? readFindings(d, rec, { unit }) : null), [d, rec, unit]);
  const ctx = useMemo(() => {
    if (!d) return null;
    const isLog = d.returns?.kind === 'log';
    const steps = rec?.steps || [];
    return {
      d, rec, series, name, unit, freq: d.freq, isLog,
      adjusted: adjustedText(d),
      // el modelo propuesto va en niveles pero las variaciones se midieron en logaritmos
      scaleMismatch: isLog && proposedScale(d, rec) === 'level',
      stepOf: (decision) => steps.find((s) => s.decision === decision) || null,
      // una variación, en la unidad en que se mide (porcentaje si son rendimientos logarítmicos)
      fmtVar: (x, sign = false) => {
        if (!fin(x)) return '—';
        if (isLog) return `${sign && x > 0 ? '+' : ''}${pct(x, 2)}`;
        return sign ? `${signed(x, 2)}${unit ? ` ${unit}` : ''}` : withUnit(x, unit);
      },
    };
  }, [d, rec, series, name, unit]);

  if (!hasHistory || state.status === 'none') {
    return html`<${Notice} tone="info">El diagnóstico interroga a un histórico, y ${name} no lo tiene. Su modelo se define directamente en la pestaña Modelo.<//>`;
  }
  if (state.status === 'error') {
    return html`<div class="dg" id="diagnostico">
      <${Notice} tone="critical"><strong>No se ha podido analizar el histórico de ${name}.</strong> ${state.error}
        <div class="row tight" style="margin-top:8px"><${Button} small icon="refresh" id="diag-reintentar" onClick=${() => setAttempt((a) => a + 1)}>Volver a intentarlo<//></div>
      <//>
    </div>`;
  }
  if (state.status !== 'ready' || !d || !ctx) {
    return html`<div class="dg" id="diagnostico" aria-busy="true">
      <${Card} sunken><${Spinner} label=${`Analizando el histórico de ${name}…`} />
        <p class="small muted">Se calculan los contrastes de estacionariedad, la forma de las variaciones, las rachas de volatilidad, los saltos y los patrones de calendario.</p>
      <//>
    </div>`;
  }

  const allOpen = SECTIONS.every((s) => open[s.id]);
  const set = (next) => {
    for (const s of SECTIONS) remembered[s.id] = !!next[s.id];
    setOpen(next);
  };
  const toggle = (sid) => set({ ...open, [sid]: !open[sid] });
  const toggleAll = () => set(Object.fromEntries(SECTIONS.map((s) => [s.id, !allOpen])));
  const go = (sid) => {
    if (SECTIONS.some((s) => s.id === sid) && !open[sid]) set({ ...open, [sid]: true });
    setTimeout(() => {
      const el = document.getElementById(`diag-${sid}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const lr = levelReading(d, proposedScale(d, rec));
  const presets = [
    'Interpreta este diagnóstico en llano.',
    '¿Qué es lo más importante que debo saber de esta serie?',
    lr.usable && (lr.cross === 'both' || lr.cross === 'none') ? '¿Por qué ADF y KPSS no coinciden?' : '¿Cómo se leen juntos ADF y KPSS en esta serie?',
    '¿Estás de acuerdo con la propuesta del consejero?',
  ];

  return html`<div class="dg" id="diagnostico" data-variable=${id} aria-busy=${busy ? 'true' : null}>
    <${Summary} ctx=${ctx} findings=${findings} onGo=${go} allOpen=${allOpen} onToggleAll=${toggleAll} />
    ${SECTIONS.map((s, i) => html`<${Section} key=${s.id} id=${s.id} n=${i + 1} title=${s.title} block=${s.block}
      finding=${findings[s.finding]} open=${!!open[s.id]} onToggle=${() => toggle(s.id)}
      render=${() => html`<${s.Body} ctx=${ctx} findings=${findings} />`} />`)}
    <${Proposal} rec=${rec} variable=${variable} />
    <${AiBox} id="ia-diagnostico" title="Pregunta a Claude por este diagnóstico"
      hint="Claude ve las mismas cifras que tú: los contrastes de esta variable y la propuesta del consejero."
      presets=${presets} extra=${() => contextText(d, rec, findings, { name, unit })} />
  </div>`;
}
