// Punto de entrada de los contenidos didácticos. Las pantallas importan de aquí.
//
// Datos (ver la cabecera de cada archivo para la forma exacta):
//   GLOSSARY, GROUP_LABELS, GROUP_ORDER                      glossary.js
//   STEPS                                                     steps.js
//   BLOCKS, PRESETS, PARAMS, IID_DISTS, IID_DRAW              models.js
//   TESTS                                                     tests.js
//   DEPENDENCE                                                dependence.js
//   TRAJ                                                      trajectories.js
//   DELIVERABLES, PYTHON_GUIDE                                deliverables.js
//   REPORT_TEXT, LIMITATIONS                                  report.js
//   TOUR, FAQ, ASSISTANT_PRIMER                               guide.js
//
// Funciones:
//   getGlossaryTerm(id)        → { id, …término } | null
//   searchGlossary(query, opt) → [{ id, …término }]   sin distinguir tildes ni mayúsculas, sobre term/aka/short
//   glossaryByGroup()          → [{ group, label, terms: [{ id, …término }] }]
//   findTermIds(text, opt)     → [id]   términos del glosario que aparecen en un texto
//   mathFragments, termLinks, plainText, normalize              utilidades del marcado (markup.js)

import { GLOSSARY, GROUP_LABELS, GROUP_ORDER } from './glossary.js';
import { normalize, termLinks } from './markup.js';

export { GLOSSARY, GROUP_LABELS, GROUP_ORDER } from './glossary.js';
export { STEPS } from './steps.js';
export { BLOCKS, PRESETS, PARAMS, IID_DISTS, IID_DRAW } from './models.js';
export { TESTS } from './tests.js';
export { DEPENDENCE } from './dependence.js';
export { TRAJ } from './trajectories.js';
export { DELIVERABLES, PYTHON_GUIDE } from './deliverables.js';
export { REPORT_TEXT, LIMITATIONS } from './report.js';
export { TOUR, FAQ, ASSISTANT_PRIMER } from './guide.js';
export { mathFragments, termLinks, plainText, normalize } from './markup.js';

const collator = new Intl.Collator('es', { sensitivity: 'base' });
const byTerm = (a, b) => collator.compare(a.term, b.term);
const akaOf = (entry) => (Array.isArray(entry.aka) ? entry.aka : entry.aka ? [entry.aka] : []);

/** Un término del glosario con su id, o null si no existe. */
export function getGlossaryTerm(id) {
  const entry = typeof id === 'string' ? GLOSSARY[id] : null;
  return entry ? { id, ...entry } : null;
}

// Índice de búsqueda: textos ya normalizados (minúsculas, sin tildes).
const SEARCH_INDEX = Object.entries(GLOSSARY).map(([id, entry]) => ({
  id,
  entry,
  idText: id.replace(/_/g, ' '),
  term: normalize(entry.term),
  aka: akaOf(entry).map(normalize),
  short: normalize(entry.short),
}));

/**
 * Busca en el glosario sin distinguir tildes ni mayúsculas, sobre el nombre (term), los
 * otros nombres (aka) y la frase corta (short). Todas las palabras de la consulta tienen
 * que aparecer. Orden: primero las coincidencias en el nombre, después en aka y por último
 * en la frase corta; a igualdad, alfabético. Con la consulta vacía devuelve todos los
 * términos por orden alfabético.
 * @param {string} query
 * @param {{ limit?: number, group?: string }} [opts]
 * @returns {Array<{ id: string } & object>}
 */
export function searchGlossary(query, { limit = Infinity, group = null } = {}) {
  const q = normalize(query).trim();
  const tokens = q.split(/\s+/).filter(Boolean);
  const out = [];
  for (const it of SEARCH_INDEX) {
    if (group && it.entry.group !== group) continue;
    let score = 0;
    if (tokens.length) {
      let total = 0;
      let all = true;
      for (const tk of tokens) {
        let s = 0;
        if (it.term.includes(tk)) s = it.term.startsWith(tk) ? 100 : 80;
        else if (it.idText.includes(tk)) s = 70;
        else if (it.aka.some((a) => a.includes(tk))) s = 60;
        else if (it.short.includes(tk)) s = 20;
        if (!s) { all = false; break; }
        total += s;
      }
      if (!all) continue;
      score = total / tokens.length;
      if (it.term === q) score += 100;
      else if (it.aka.includes(q)) score += 50;
    }
    out.push({ score, item: { id: it.id, ...it.entry } });
  }
  out.sort((a, b) => b.score - a.score || byTerm(a.item, b.item));
  const res = out.map((o) => o.item);
  return Number.isFinite(limit) ? res.slice(0, Math.max(0, limit)) : res;
}

/** El glosario agrupado, en el orden de GROUP_ORDER y con los términos por orden alfabético. */
export function glossaryByGroup() {
  const known = new Set(GROUP_ORDER);
  const extra = [...new Set(Object.values(GLOSSARY).map((e) => e.group))].filter((g) => !known.has(g));
  return [...GROUP_ORDER, ...extra]
    .map((group) => ({
      group,
      label: GROUP_LABELS[group] || group,
      terms: Object.entries(GLOSSARY)
        .filter(([, e]) => e.group === group)
        .map(([id, e]) => ({ id, ...e }))
        .sort(byTerm),
    }))
    .filter((g) => g.terms.length > 0);
}

// ── Detección de términos en un texto libre ──────────────────────────────────

// Términos cuyo nombre significa otra cosa en el castellano corriente ("en media", "paso a
// paso", "el futuro", "se deriva de"…). De ellos no se detectan los nombres de una sola
// palabra; sí los de varias ("contrato de futuros") y los enlaces explícitos [[id]].
const AMBIGUOUS_IDS = new Set(['media', 'paso', 'futuro', 'diferencia', 'frecuencia', 'tendencia', 'cobertura', 'deriva']);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stripAccents = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const isAcronym = (s) => /^[A-Z][A-Z0-9()-]{1,}$/.test(s) && /[A-Z].*[A-Z]/.test(s);

// Patrones de cada término: su nombre y sus otros nombres. Las siglas (ACF, GARCH, PIT…)
// se buscan respetando las mayúsculas; el resto, sin distinguirlas y admitiendo el plural
// de cada palabra. Los nombres muy cortos se descartan para no dar falsos positivos.
const TERM_PATTERNS = (() => {
  const list = [];
  for (const [id, entry] of Object.entries(GLOSSARY)) {
    const names = [entry.term.replace(/\s*\([^)]*\)\s*/g, ' ').trim(), ...akaOf(entry)];
    const inParens = entry.term.match(/\(([^)]+)\)/);
    if (inParens) names.push(inParens[1]);
    for (const raw of names) {
      const name = stripAccents(String(raw)).trim();
      if (!name) continue;
      if (isAcronym(name)) {
        list.push({ id, len: name.length, probe: name, re: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, 'gu') });
        continue;
      }
      const lower = name.toLowerCase();
      if (AMBIGUOUS_IDS.has(id) && !/\s/.test(lower)) continue;
      if (lower.replace(/[^a-z0-9]/g, '').length < 5) continue;
      const words = lower.split(/\s+/).map((w) => `${escapeRe(w)}(?:e?s)?`);
      list.push({ id, len: lower.length, probe: null, first: lower.split(/\s+/)[0], re: new RegExp(`(?<![\\p{L}\\p{N}])${words.join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu') });
    }
  }
  // Los nombres largos primero: "volatilidad anualizada" antes que "volatilidad".
  return list.sort((a, b) => b.len - a.len);
})();

/**
 * Términos del glosario que aparecen en un texto, por orden de aparición y sin repetir.
 * Incluye los enlazados de forma explícita con [[id]] o [[id|texto]] y los que se mencionan
 * por su nombre o por uno de sus otros nombres (sin distinguir tildes ni mayúsculas, salvo
 * en las siglas). Sirve para enlazar con el glosario un texto que no lleva marcas, como
 * una respuesta del asistente.
 * @param {string} text
 * @param {{ max?: number }} [opts]
 * @returns {string[]} ids
 */
export function findTermIds(text, { max = Infinity } = {}) {
  const src = String(text ?? '');
  if (!src) return [];
  const found = new Map(); // id → posición de la primera aparición
  const note = (id, pos) => { if (GLOSSARY[id] && (!found.has(id) || pos < found.get(id))) found.set(id, pos); };

  // 1) Enlaces explícitos.
  for (const id of termLinks(src)) note(id, src.indexOf(`[[${id}`));

  // 2) Menciones por nombre, sobre el texto sin enlaces ni fórmulas (conservando posiciones).
  const blank = (m) => ' '.repeat(m.length);
  const plain = stripAccents(src
    .replace(/\$\$[\s\S]+?\$\$/g, blank)
    .replace(/\$[^$\n]+\$/g, blank)
    .replace(/\[\[[^\]]+\]\]/g, blank));
  const lowerPlain = plain.toLowerCase();
  const taken = []; // tramos ya asignados a un nombre más largo
  for (const p of TERM_PATTERNS) {
    // Descarte rápido antes de lanzar la expresión regular.
    if (p.probe ? !plain.includes(p.probe) : !lowerPlain.includes(p.first)) continue;
    const { re } = p;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(plain))) {
      const a = m.index;
      const b = a + m[0].length;
      if (taken.some(([x, y]) => a < y && b > x)) continue;
      taken.push([a, b]);
      note(p.id, a);
    }
  }
  const ids = [...found.entries()].sort((x, y) => x[1] - y[1]).map(([id]) => id);
  return Number.isFinite(max) ? ids.slice(0, Math.max(0, max)) : ids;
}
