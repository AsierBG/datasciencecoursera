// Pestaña Modelo · editor de una curva de puntos (fecha, valor). Lo usan la senda central
// anclada a una curva y las variables deterministas.
//
//   <PointsEditor idPrefix points onChange freq unit />   onChange(points) con [{ t, v }] ordenados por fecha
//   <CurvePreview points interp history freq unit />      la curva (y el final del histórico) en un gráfico
//   parsePastedPoints(texto) → { points, bad }            dos columnas pegadas desde Excel
//   curveAt(points, interp, t) → valor                    misma regla que el motor (interpPoints)
//
// Los tiempos son epoch ms en hora de pared codificada como UTC (core/time.js).

import { html, useEffect, useMemo, useRef, useState } from '../../../../../vendor/htm-preact.js';
import { detectNumberFormat, parseDate, parseNumber } from '../../../../io/table.js';
import { Button, Notice, TextArea, parseUserNumber } from '../../../components.js';
import { LineChart } from '../../../charts.js';
import { dateFor } from '../../../fmt.js';

const pad = (n) => String(n).padStart(2, '0');
const hasTime = (freq) => freq === 'H' || freq === 'QH';

function toInput(ms, freq) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const day = `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return hasTime(freq) ? `${day}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : day;
}

function fromInput(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(text || '');
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0)) : NaN;
}

function showValue(v) {
  return Number.isFinite(v) ? String(Number(v.toPrecision(10))).replace('.', ',') : '';
}

function addMonth(ms) {
  const d = new Date(ms);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, d.getUTCHours(), d.getUTCMinutes()));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.getTime();
}

// ── Pegado de dos columnas ───────────────────────────────────────────────────

function splitLine(line) {
  let parts;
  if (line.includes('\t')) parts = line.split('\t');
  else if (line.includes(';')) parts = line.split(';');
  else {
    const m = /^(.*\S)\s+(\S+)$/.exec(line);
    if (m) parts = [m[1], m[2]];
    else {
      const i = line.indexOf(',');
      parts = i > 0 && line.indexOf(',', i + 1) < 0 ? [line.slice(0, i), line.slice(i + 1)] : [line];
    }
  }
  parts = parts.map((s) => s.trim()).filter((s) => s !== '');
  return [parts[0], parts[1]];
}

/**
 * Lee dos columnas (fecha y valor) pegadas como texto. Admite tabulador, punto y coma o
 * espacios entre columnas, coma o punto decimal y los formatos de fecha de io/table.js.
 * La primera línea puede ser una cabecera. Si una fecha se repite, vale la última.
 * @returns {{ points: Array<{ t: number, v: number }>, bad: string[] }}
 */
export function parsePastedPoints(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const cells = lines.map(splitLine);
  const nf = detectNumberFormat(cells.map((c) => c[1]).filter((s) => typeof s === 'string'));
  const byTime = new Map();
  const bad = [];
  cells.forEach((c, i) => {
    const t = typeof c[0] === 'string' ? parseDate(c[0]) : NaN;
    const v = typeof c[1] === 'string' ? parseNumber(c[1], nf) : NaN;
    if (Number.isFinite(t) && Number.isFinite(v)) byTime.set(t, v);
    else if (!(i === 0 && !Number.isFinite(t))) bad.push(lines[i]);
  });
  const points = [...byTime.entries()].map(([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);
  return { points, bad };
}

// ── Evaluación de la curva (misma regla que models/parametric.js → interpPoints) ──

/** Valor de la curva en un instante: escalón hacia delante o lineal; fuera del rango, el extremo. */
export function curveAt(points, interp, t) {
  const n = points ? points.length : 0;
  if (!n) return NaN;
  if (!(t >= points[0].t)) return points[0].v;
  if (t >= points[n - 1].t) return points[n - 1].v;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid; else hi = mid;
  }
  if (interp === 'step') return points[lo].v;
  const w = (t - points[lo].t) / (points[hi].t - points[lo].t);
  return points[lo].v + w * (points[hi].v - points[lo].v);
}

/** La curva como serie para dibujar (con los peldaños explícitos si es escalonada). */
function curveSeries(points, interp, until) {
  const t = [];
  const y = [];
  for (let i = 0; i < points.length; i++) {
    if (interp === 'step' && i > 0) { t.push(points[i].t - 1); y.push(points[i - 1].v); }
    t.push(points[i].t);
    y.push(points[i].v);
  }
  // El último valor se mantiene: se prolonga hasta `until` o, si no se indica, un tramo más.
  const last = points[points.length - 1];
  const span = last.t - points[0].t;
  const end = Number.isFinite(until) && until > last.t ? until : last.t + Math.max(span * 0.15, 30 * 86_400_000);
  t.push(end);
  y.push(last.v);
  return { t: Float64Array.from(t), y: Float64Array.from(y) };
}

/**
 * Gráfico de la curva. `history` = { t, y } (el final del histórico, opcional) para ver
 * cómo enlaza la curva con los datos; `until` prolonga el último valor hasta ese instante.
 */
export function CurvePreview({ points, interp, history, freq, unit, until, title = 'La curva que has escrito', caption }) {
  const series = useMemo(() => {
    if (!points || !points.length) return [];
    const out = [];
    if (history && history.t && history.t.length) out.push({ name: 'Histórico', t: history.t, y: history.y, color: 1 });
    out.push({ name: 'Curva', ...curveSeries(points, interp, until), color: 2 });
    return out;
  }, [points, interp, history, until]);
  if (!series.length) return null;
  return html`<${LineChart} title=${title} series=${series} freq=${freq || 'D'} unit=${unit || ''} height=${230} zoom=${false} caption=${caption} />`;
}

// ── Editor ───────────────────────────────────────────────────────────────────

let rowSeq = 0;
const makeRow = (p, freq) => ({ key: `r${++rowSeq}`, date: p ? toInput(p.t, freq) : '', value: p ? showValue(p.v) : '' });
const rowsFrom = (points, freq) => (points && points.length ? points.map((p) => makeRow(p, freq)) : [makeRow(null, freq)]);

function validPoints(rows) {
  const byTime = new Map();
  for (const r of rows) {
    const t = fromInput(r.date);
    const v = parseUserNumber(r.value);
    if (Number.isFinite(t) && Number.isFinite(v)) byTime.set(t, v);
  }
  return [...byTime.entries()].map(([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);
}

/**
 * Tabla editable de puntos con añadir, quitar y pegar dos columnas.
 * Llama a onChange(points) cada vez que cambia la lista de puntos completos y válidos.
 */
export function PointsEditor({ idPrefix, points, onChange, freq, unit, valueLabel = 'Valor' }) {
  const [rows, setRows] = useState(() => rowsFrom(points, freq));
  const [pasteOpen, setPasteOpen] = useState(false);
  const [paste, setPaste] = useState('');
  const [pasteMsg, setPasteMsg] = useState(null);
  // Listas ya emitidas por este editor: si llega por props una que no está aquí, viene de fuera.
  const seen = useRef(null);
  if (!seen.current) seen.current = new Set([JSON.stringify(points || [])]);
  const last = useRef(JSON.stringify(points || []));
  useEffect(() => {
    const key = JSON.stringify(points || []);
    if (!seen.current.has(key)) {
      seen.current.add(key);
      last.current = key;
      setRows(rowsFrom(points, freq));
    }
  }, [points]);

  const emit = (next) => {
    const pts = validPoints(next);
    const key = JSON.stringify(pts);
    if (key === last.current) return;
    last.current = key;
    seen.current.add(key);
    if (seen.current.size > 200) seen.current = new Set([key]);
    onChange(pts);
  };
  const update = (next) => { setRows(next); emit(next); };
  const setCell = (row, field, value) => update(rows.map((r) => (r === row ? { ...r, [field]: value } : r)));
  const add = () => {
    let date = '';
    for (let i = rows.length - 1; i >= 0; i--) {
      const t = fromInput(rows[i].date);
      if (Number.isFinite(t)) { date = toInput(addMonth(t), freq); break; }
    }
    update([...rows, { key: `r${++rowSeq}`, date, value: '' }]);
  };
  const remove = (row) => {
    const next = rows.filter((r) => r !== row);
    update(next.length ? next : [makeRow(null, freq)]);
  };
  const usePaste = () => {
    const res = parsePastedPoints(paste);
    if (!res.points.length) {
      setPasteMsg({ tone: 'warn', text: 'No se ha podido leer ningún punto. Cada línea debe llevar una fecha y un valor, por ejemplo «31/01/2027 62,5».' });
      return;
    }
    update(rowsFrom(res.points, freq));
    const span = res.points.length > 1 ? `, de ${dateFor(res.points[0].t, freq)} a ${dateFor(res.points[res.points.length - 1].t, freq)}` : '';
    setPasteMsg({
      tone: res.bad.length ? 'warn' : 'good',
      text: `${res.points.length} ${res.points.length === 1 ? 'punto leído' : 'puntos leídos'}${span}.${res.bad.length ? ` ${res.bad.length} ${res.bad.length === 1 ? 'línea no se ha entendido' : 'líneas no se han entendido'} (la primera: «${res.bad[0].slice(0, 40)}»).` : ''}`,
    });
    setPaste('');
    setPasteOpen(false);
  };

  const nValid = validPoints(rows).length;
  const type = hasTime(freq) ? 'datetime-local' : 'date';
  return html`<div class="mdl-points" id=${idPrefix}>
    <div class="mdl-points-head" aria-hidden="true"><span>Fecha</span><span>${valueLabel}${unit ? ` (${unit})` : ''}</span><span /></div>
    ${rows.map((r, i) => {
      const t = fromInput(r.date);
      const v = parseUserNumber(r.value);
      const badValue = r.value.trim() !== '' && !Number.isFinite(v);
      const badDate = r.value.trim() !== '' && !Number.isFinite(t);
      return html`<div class="mdl-points-row" key=${r.key}>
        <input id=${`${idPrefix}-fecha-${i}`} class="input" type=${type} value=${r.date} aria-label=${`Fecha del punto ${i + 1}`}
          aria-invalid=${badDate ? 'true' : null} onInput=${(e) => setCell(r, 'date', e.target.value)} />
        <input id=${`${idPrefix}-valor-${i}`} class="input num" type="text" inputmode="decimal" value=${r.value} placeholder="0,00"
          aria-label=${`Valor del punto ${i + 1}`} aria-invalid=${badValue ? 'true' : null}
          onInput=${(e) => setCell(r, 'value', e.target.value)} />
        <${Button} id=${`${idPrefix}-quitar-${i}`} small variant="ghost" icon="trash" title=${`Quitar el punto ${i + 1}`} onClick=${() => remove(r)} />
      </div>`;
    })}
    <div class="row tight">
      <${Button} id=${`${idPrefix}-anadir`} small icon="plus" onClick=${add}>Añadir punto<//>
      <${Button} id=${`${idPrefix}-pegar-abrir`} small variant="ghost" icon="table" aria-expanded=${String(pasteOpen)}
        onClick=${() => setPasteOpen(!pasteOpen)}>Pegar dos columnas<//>
      <span class="small muted">${nValid} ${nValid === 1 ? 'punto completo' : 'puntos completos'}</span>
    </div>
    ${pasteOpen ? html`<div class="mdl-paste">
      <${TextArea} id=${`${idPrefix}-pegar`} label="Pega aquí dos columnas: fecha y valor" rows=${5} mono value=${paste} onInput=${setPaste}
        placeholder=${'ene-27\t62,5\nfeb-27\t60,1\nmar-27\t57,8'}
        hint="Selecciona las dos columnas en Excel, copia y pega. Vale cualquier formato de fecha habitual: 31/01/2027, 2027-01, ene-27, T1 2027…" />
      <div class="row tight">
        <${Button} id=${`${idPrefix}-pegar-usar`} small variant="primary" disabled=${!paste.trim()} onClick=${usePaste}>Sustituir los puntos por lo pegado<//>
      </div>
    </div>` : null}
    ${pasteMsg ? html`<${Notice} tone=${pasteMsg.tone}>${pasteMsg.text}<//>` : null}
  </div>`;
}
