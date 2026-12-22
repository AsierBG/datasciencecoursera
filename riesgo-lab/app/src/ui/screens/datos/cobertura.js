// «Cómo encajan en el tiempo»: qué fechas cubre cada serie, cuál es el periodo común y cuánto
// pierde cada una al quedarse con él. Las correlaciones solo se estiman con fechas comunes.

import { html, useEffect, useMemo, useRef, useState } from '../../../../vendor/htm-preact.js';
import { FREQS, nextTime } from '../../../engine/core/time.js';
import { alignmentReport } from '../../../io/series.js';
import { Card, DataTable, Notice, Spinner, Stat, Stats, Term } from '../../components.js';
import { MONTH_ABBR, int, pct } from '../../fmt.js';
import { periodText, spanText } from './comun.js';

const DAY = 86_400_000;

/** Tramos con datos de una serie: [[inicio, fin]…]. Solo corta donde falta más de `minGap` ms. */
function segmentsOf(series, minGap) {
  const { t, freq } = series;
  const n = t.length;
  if (!n) return [];
  const step = FREQS[freq]?.ms ?? (n > 1 ? (t[n - 1] - t[0]) / (n - 1) : DAY);
  const segs = [];
  let a = t[0];
  let prev = t[0];
  for (let i = 1; i < n; i++) {
    const ti = t[i];
    if (ti - prev > step * 1.5) {
      const expected = FREQS[freq] ? nextTime(prev, freq) : prev + step;
      if (ti > expected + 1000 && ti - expected >= minGap) { segs.push([a, prev + step]); a = ti; }
    }
    prev = ti;
  }
  segs.push([a, prev + step]);
  return segs;
}

/** Marcas del eje de tiempos: pocas y en fechas redondas. */
function timeTicks(t0, t1) {
  const days = (t1 - t0) / DAY;
  const out = [];
  const months = days > 365 * 14 ? 60 : days > 365 * 6 ? 24 : days > 365 * 2.6 ? 12 : days > 500 ? 6 : days > 220 ? 3 : days > 62 ? 1 : 0;
  if (months) {
    const d = new Date(t0);
    let y = d.getUTCFullYear();
    let m = d.getUTCMonth();
    m -= m % Math.min(months, 12);
    if (months >= 12) { m = 0; y -= y % (months / 12); }
    for (let k = 0; k < 40; k++) {
      const ms = Date.UTC(y, m + k * months, 1);
      if (ms > t1) break;
      if (ms < t0) continue;
      const dd = new Date(ms);
      out.push({ t: ms, label: months >= 12 ? String(dd.getUTCFullYear()) : `${MONTH_ABBR[dd.getUTCMonth()]} ${String(dd.getUTCFullYear()).slice(2)}` });
    }
  } else {
    const stepDays = days > 24 ? 7 : days > 8 ? 2 : 1;
    let ms = Math.ceil(t0 / DAY) * DAY;
    for (let k = 0; k < 40 && ms <= t1; k++, ms += stepDays * DAY) {
      const dd = new Date(ms);
      out.push({ t: ms, label: `${dd.getUTCDate()} ${MONTH_ABBR[dd.getUTCMonth()]}` });
    }
  }
  return out;
}

function buildCoverage(items) {
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const it of items) {
    const { t, freq } = it.series;
    if (!t.length) continue;
    const step = FREQS[freq]?.ms ?? 0;
    if (t[0] < t0) t0 = t[0];
    if (t[t.length - 1] + step > t1) t1 = t[t.length - 1] + step;
  }
  if (!(t1 > t0)) return null;
  const span = t1 - t0;
  const rows = items.map((it) => ({
    id: it.id,
    segs: segmentsOf(it.series, span / 500).map(([a, b]) => ({ left: ((a - t0) / span) * 100, width: Math.max(((b - a) / span) * 100, 0.4) })),
  }));
  return { t0, t1, span, rows, ticks: timeTicks(t0, t1) };
}

const RE_LOSS = /^(«.+») pierde el (\d+) % de sus datos al quedarse con el periodo común \((.+)\)\.$/;

/** Varios avisos «X pierde el N % …» se funden en una sola frase (la tabla ya da el detalle). */
function mergeLossWarnings(list) {
  const losses = list.map((w) => RE_LOSS.exec(w)).filter(Boolean);
  if (losses.length < 2) return list;
  const names = losses.map((m) => `${m[1]} (${m[2]} %)`);
  const joined = `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  const merged = `Al quedarse con el periodo común (${losses[0][3]}) pierden parte de sus datos: ${joined}. Solo afecta a la estimación de las correlaciones.`;
  return [merged, ...list.filter((w) => !RE_LOSS.test(w))];
}

/**
 * props:
 *   items  = [{ id, series }]       lista estable: solo cambia si cambian las series (lo costoso depende de ella)
 *   labels = [{ name, symbol }]     nombres actuales, en el mismo orden (baratos: pueden cambiar en cada pintado)
 */
export function CoverageCard({ items, labels }) {
  const model = useMemo(() => buildCoverage(items), [items]);
  const [result, setResult] = useState(null);     // { items, report, names }
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  useEffect(() => {
    let on = true;
    // El informe recorre todas las series: se calcula fuera del pintado para no frenar la pantalla.
    const id = setTimeout(() => {
      const names = labelsRef.current.map((l) => l.name);
      const report = alignmentReport(items.map((it, i) => ({ name: names[i] ?? '', t: it.series.t, y: it.series.y, freq: it.series.freq })));
      if (on) setResult({ items, report, names });
    }, 40);
    return () => { on = false; clearTimeout(id); };
  }, [items]);
  if (!model) return null;
  const report = result && result.items === items ? result.report : null;
  const pos = (ms) => Math.max(0, Math.min(100, ((ms - model.t0) / model.span) * 100));
  const hasCommon = report && report.commonStart !== null && report.commonEnd !== null;
  const band = hasCommon ? { left: pos(report.commonStart), width: Math.max(pos(report.commonEnd) - pos(report.commonStart), 0.6) } : null;
  const label = (i) => labels[i] || { name: '', symbol: '' };
  const rows = report ? report.perSeries.map((p, i) => ({ ...p, name: label(i).name, symbol: label(i).symbol })) : [];
  // Los avisos citan las series por el nombre que tenían al calcular: se ponen al día si se renombran.
  const warnings = report ? mergeLossWarnings(report.warnings.map((w) => result.names.reduce((txt, old, i) => (old && old !== label(i).name ? txt.split(`«${old}»`).join(`«${label(i).name}»`) : txt), w))) : [];

  return html`<${Card} id="datos-cobertura" kicker="Alineación" title="Cómo encajan en el tiempo"
    sub="Para medir cómo se mueven juntas dos variables hacen falta fechas en las que las dos tengan dato.">
    <figure class="cov" aria-label="Cobertura temporal de cada serie">
      <div class="cov-rows">
        ${model.rows.map((r, i) => html`<div class="cov-row" key=${r.id}>
          <span class="cov-label" title=${label(i).name}><code>${label(i).symbol}</code></span>
          <span class="cov-track">
            ${band ? html`<span class="cov-band" style=${`left:${band.left}%;width:${band.width}%`}></span>` : null}
            ${r.segs.map((sg) => html`<span class="cov-seg" style=${`left:${sg.left}%;width:${sg.width}%`}></span>`)}
          </span>
        </div>`)}
        <div class="cov-row cov-axis" aria-hidden="true">
          <span class="cov-label"></span>
          <span class="cov-track cov-ticks">${model.ticks.map((k) => html`<span class=${`cov-tick${pos(k.t) < 6 ? ' is-start' : pos(k.t) > 94 ? ' is-end' : ''}`} style=${`left:${pos(k.t)}%`}><span>${k.label}</span></span>`)}</span>
        </div>
      </div>
      <figcaption class="cov-legend small muted">
        <span><i class="cov-key seg"></i> fechas con dato</span>
        <span><i class="cov-key band"></i> periodo común a todas</span>
      </figcaption>
    </figure>
    ${!report ? html`<${Spinner} label="Comparando las fechas de las series…" />` : html`
      <${Stats} ruled>
        <${Stat} label="Periodo común" value=${hasCommon ? html`<span class="cov-period">${periodText(report.commonStart, report.commonEnd, 'D')}</span>` : 'No hay'}
          sub=${hasCommon ? spanText(report.commonStart, report.commonEnd) : 'las series no coinciden en el tiempo'} />
        <${Stat} label="Fechas comunes" value=${report.sameFreq ? int(report.commonCount) : '—'}
          sub=${report.sameFreq ? 'instantes en los que todas tienen dato' : 'se cuentan cuando todas compartan frecuencia'} term="alineacion_temporal" />
        <${Stat} label="Series" value=${int(items.length)} sub=${report.sameFreq ? 'todas con la misma frecuencia' : 'con frecuencias distintas'} />
      <//>
      ${warnings.length === 1 ? html`<${Notice} tone="warn">${warnings[0]}<//>` : null}
      ${warnings.length > 1 ? html`<${Notice} tone="warn"><ul class="cov-warnings">${warnings.slice(0, 6).map((w) => html`<li>${w}</li>`)}</ul><//>` : null}
      <${DataTable} dense caption="Qué aporta y qué pierde cada serie" columns=${[
        { key: 'symbol', label: 'Serie', render: (r) => html`<span class="cov-name"><strong>${r.name}</strong><code class="muted">${r.symbol}</code></span>` },
        { key: 'period', label: 'Su periodo', render: (r) => html`<span class="nowrap">${r.n ? periodText(r.start, r.end, 'D') : '—'}</span>` },
        { key: 'n', label: 'Datos', num: true, render: (r) => int(r.n) },
        { key: 'lost', label: 'Fuera de las fechas comunes', num: true, render: (r) => (report.sameFreq && report.commonCount > 0 && r.n ? `${int(r.n - report.commonCount)} (${pct(r.lostShare, 0)})` : '—') },
      ]} rows=${rows} />
      <p class="small muted">La <${Term} id="correlacion_vs_dependencia">correlación<//> entre variables se estima solo con las fechas comunes. Si una serie corta recorta mucho a las demás, valora si compensa incluirla o si puedes conseguir más historia. Cada variable se calibra, eso sí, con todo su histórico.</p>
    `}
  <//>`;
}
