// Comprobaciones mecánicas de los contenidos didácticos (app/src/content/*).
//
// No juzgan si un texto es bueno: comprueban que no falta nada, que el marcado es el que
// la interfaz sabe pintar, que todas las fórmulas compilan con KaTeX, que los enlaces al
// glosario existen y que ningún texto presenta como función de la app algo que queda
// fuera de su alcance (funciones objetivo, VaR/CVaR, métricas de riesgo).

import test from 'node:test';
import assert from 'node:assert/strict';
import katex from 'katex';

import * as C from '../../app/src/content/index.js';

const {
  GLOSSARY, GROUP_LABELS, GROUP_ORDER, STEPS, BLOCKS, PRESETS, PARAMS, IID_DISTS, IID_DRAW, TESTS,
  DEPENDENCE, TRAJ, DELIVERABLES, PYTHON_GUIDE, REPORT_TEXT, LIMITATIONS, TOUR, FAQ, ASSISTANT_PRIMER,
  getGlossaryTerm, searchGlossary, glossaryByGroup, findTermIds, mathFragments, termLinks, plainText,
} = C;

// ───────────────────────────── utilidades ─────────────────────────────

const ROOTS = {
  GLOSSARY, STEPS, BLOCKS, PRESETS, PARAMS, IID_DISTS, IID_DRAW, TESTS, DEPENDENCE, TRAJ, DELIVERABLES,
  PYTHON_GUIDE, REPORT_TEXT, LIMITATIONS, TOUR, FAQ, ASSISTANT_PRIMER, GROUP_LABELS,
};

/** Todas las cadenas de una estructura, con su ruta. */
function walk(value, path, out = []) {
  if (typeof value === 'string') out.push({ path, key: path[path.length - 1], text: value });
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, String(i)], out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, [...path, k], out);
  return out;
}
const ALL = Object.entries(ROOTS).flatMap(([name, root]) => walk(root, [name]));
const where = (s) => s.path.join('.');

// Clasificación de cada cadena por su clave.
const TEX_KEYS = new Set(['formula', 'symbol']);
const PLAIN_KEYS = new Set(['term', 'short', 'title', 'lead', 'next', 'label', 'oneLiner', 'name', 'question', 'q', 'statement', 'group', 'route']);
function kindOf(s) {
  const p = s.path;
  if (p[0] === 'ASSISTANT_PRIMER' || p[0] === 'GROUP_LABELS') return 'plain';
  if (TEX_KEYS.has(s.key)) return 'tex';
  if (PLAIN_KEYS.has(s.key)) return 'plain';
  if (p.includes('aka') || p.includes('seeAlso') || p.includes('spec') || p.includes('noteTitles')) return 'plain';
  if (p[0] === 'PRESETS' && s.key === 'aka') return 'plain';
  if (p[0] === 'IID_DISTS' && p[2] === 'params') return 'plain';
  return 'rich';
}
const RICH = ALL.filter((s) => kindOf(s) === 'rich');
const PLAIN = ALL.filter((s) => kindOf(s) === 'plain');
const TEX = ALL.filter((s) => kindOf(s) === 'tex');

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
function requireFields(obj, fields, label) {
  assert.ok(obj && typeof obj === 'object', `${label}: falta`);
  for (const f of fields) assert.ok(nonEmpty(obj[f]), `${label}.${f}: vacío o ausente`);
}
function sameKeys(obj, keys, label) {
  assert.deepEqual(Object.keys(obj ?? {}).sort(), [...keys].sort(), `${label}: las claves no son las esperadas`);
}
function hasKeys(obj, keys, label) {
  for (const k of keys) assert.ok(obj && Object.hasOwn(obj, k), `${label}: falta «${k}»`);
}
const blocksOf = (text) => text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
const isListBlock = (b) => b.split('\n').every((l) => /^- \S/.test(l));
const isMathBlock = (b) => /^\$\$[\s\S]+\$\$$/.test(b);
const paragraphsOf = (text) => blocksOf(text).filter((b) => !isListBlock(b) && !isMathBlock(b));
const sentencesOf = (text) => plainText(text).split(/(?<=[.?!…])\s+(?=[A-ZÁÉÍÓÚÑ¿¡«(])/).filter(Boolean);
const stripMath = (t) => t.replace(/\$\$[\s\S]+?\$\$/g, ' ').replace(/\$[^$\n]+\$/g, ' ');
const stripLinks = (t) => t.replace(/\[\[[^\]|]+(?:\|[^\]]+)?\]\]/g, ' ');

function renderTex(tex, display, label) {
  try {
    katex.renderToString(tex, { throwOnError: true, strict: 'error', displayMode: display });
  } catch (e) {
    assert.fail(`${label}: KaTeX no compila «${tex}» → ${e.message}`);
  }
}

// ───────────────────────────── glosario ─────────────────────────────

const GROUPS = ['basicos', 'series', 'modelos', 'volatilidad', 'dependencia', 'simulacion', 'validacion', 'mercados', 'entregables'];

// Términos que pide el encargo (por su id en el glosario).
const REQUIRED_TERMS = [
  'variable_aleatoria', 'distribucion', 'media', 'mediana', 'desviacion_tipica', 'varianza', 'asimetria', 'curtosis',
  'colas_gruesas', 'percentil', 'proceso_estocastico', 'serie_temporal', 'frecuencia', 'granularidad', 'horizonte', 'paso',
  'rendimiento_log', 'rendimiento_simple', 'diferencia', 'nivel_vs_rendimiento', 'estacionariedad', 'raiz_unitaria',
  'paseo_aleatorio', 'deriva', 'volatilidad', 'volatilidad_anualizada', 'raiz_tiempo', 'reversion_media', 'semivida',
  'nivel_largo_plazo', 'autocorrelacion', 'acf', 'pacf', 'ruido_blanco', 'innovacion', 'residuo', 'residuo_estandarizado',
  'heterocedasticidad', 'agrupamiento_volatilidad', 'efecto_apalancamiento', 'arch', 'garch', 'persistencia',
  'volatilidad_largo_plazo', 'gjr', 'egarch', 'ewma', 'gbm', 'ornstein_uhlenbeck', 'schwartz', 'merton', 'salto',
  'estacionalidad', 'perfil_horario', 'tendencia', 'transformacion_log', 'maxima_verosimilitud', 'log_verosimilitud',
  'aic', 'bic', 'error_estandar', 'intervalo_confianza', 'contraste_hipotesis', 'hipotesis_nula', 'p_valor',
  'nivel_significacion', 'sobreajuste', 'incertidumbre_parametros', 'riesgo_modelo', 'correlacion_pearson',
  'correlacion_spearman', 'correlacion_kendall', 'correlacion_vs_dependencia', 'copula', 'copula_gaussiana', 'copula_t',
  'dependencia_colas', 'matriz_psd', 'cholesky', 'monte_carlo', 'trayectoria', 'semilla', 'philox', 'reproducibilidad',
  'receta', 'error_monte_carlo', 'convergencia', 'abanico', 'senda_central', 'correccion_convexidad', 'bootstrap',
  'simulacion_historica', 'fhs', 'bootstrap_bloques', 'remuestreo', 'alineacion_temporal', 'backtesting', 'cobertura',
  'kupiec', 'christoffersen', 'pit', 'medida_real', 'curva_forward', 'anclaje_curva', 'contango_backwardation',
  'precio_spot', 'futuro', 'base_peak', 'formato_largo', 'formato_ancho', 'paquete_reproducible',
];

test('glosario: tamaño, grupos y términos obligatorios', () => {
  const ids = Object.keys(GLOSSARY);
  assert.ok(ids.length >= 95, `el glosario tiene ${ids.length} términos; hacen falta al menos 95`);
  assert.deepEqual(Object.keys(GROUP_LABELS).sort(), [...GROUPS].sort());
  assert.deepEqual([...GROUP_ORDER].sort(), [...GROUPS].sort());
  for (const g of GROUPS) assert.ok(nonEmpty(GROUP_LABELS[g]), `GROUP_LABELS.${g}`);
  for (const id of REQUIRED_TERMS) assert.ok(GLOSSARY[id], `falta el término «${id}»`);
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9_]*$/, `id de glosario no válido: ${id}`);
  const used = new Set(ids.map((id) => GLOSSARY[id].group));
  for (const g of GROUPS) assert.ok(used.has(g), `el grupo «${g}» no tiene términos`);
});

test('glosario: campos de cada término', () => {
  const seenTerms = new Map();
  for (const [id, e] of Object.entries(GLOSSARY)) {
    requireFields(e, ['term', 'short', 'body', 'group'], `GLOSSARY.${id}`);
    assert.ok(GROUPS.includes(e.group), `GLOSSARY.${id}.group desconocido: ${e.group}`);
    assert.ok(e.short.length <= 200, `GLOSSARY.${id}.short tiene ${e.short.length} caracteres (máximo 200)`);
    assert.match(e.short, /[.?!]$/, `GLOSSARY.${id}.short debe acabar en punto`);
    assert.ok(!/\n/.test(e.short), `GLOSSARY.${id}.short no puede tener saltos de línea`);
    const paras = paragraphsOf(e.body).length;
    assert.ok(paras >= 1 && paras <= 5, `GLOSSARY.${id}.body tiene ${paras} párrafos (se esperan de 1 a 4; 5 como máximo)`);
    assert.ok(Array.isArray(e.seeAlso) && e.seeAlso.length > 0, `GLOSSARY.${id}.seeAlso vacío`);
    assert.equal(new Set(e.seeAlso).size, e.seeAlso.length, `GLOSSARY.${id}.seeAlso tiene repetidos`);
    for (const ref of e.seeAlso) {
      assert.ok(GLOSSARY[ref], `GLOSSARY.${id}.seeAlso → «${ref}» no existe`);
      assert.notEqual(ref, id, `GLOSSARY.${id}.seeAlso se apunta a sí mismo`);
    }
    if (e.aka !== undefined) {
      assert.ok(Array.isArray(e.aka) && e.aka.length > 0 && e.aka.every(nonEmpty), `GLOSSARY.${id}.aka debe ser una lista de textos`);
    }
    const allowed = new Set(['term', 'aka', 'short', 'body', 'formula', 'seeAlso', 'group']);
    for (const k of Object.keys(e)) assert.ok(allowed.has(k), `GLOSSARY.${id}: campo inesperado «${k}»`);
    const key = e.term.toLowerCase();
    assert.ok(!seenTerms.has(key), `GLOSSARY: el nombre «${e.term}» está repetido (${seenTerms.get(key)} y ${id})`);
    seenTerms.set(key, id);
  }
});

test('glosario: la mayoría de los párrafos largos están dentro de lo pedido (1 a 4)', () => {
  const over = Object.entries(GLOSSARY).filter(([, e]) => paragraphsOf(e.body).length > 4).map(([id]) => id);
  assert.ok(over.length <= Object.keys(GLOSSARY).length * 0.1, `demasiados términos con más de 4 párrafos: ${over.join(', ')}`);
});

// ───────────────────────────── pasos ─────────────────────────────

test('pasos: ids y campos', () => {
  const ids = ['inicio', 'datos', 'diagnostico', 'modelo', 'validacion', 'dependencia', 'trayectorias', 'entregables', 'aprender'];
  sameKeys(STEPS, ids, 'STEPS');
  for (const id of ids) {
    const s = STEPS[id];
    requireFields(s, ['title', 'lead', 'what', 'why', 'how', 'read', 'next'], `STEPS.${id}`);
    assert.ok(Array.isArray(s.pitfalls) && s.pitfalls.length >= 2 && s.pitfalls.length <= 5, `STEPS.${id}.pitfalls debe tener de 2 a 5 elementos`);
    for (const p of s.pitfalls) {
      assert.ok(nonEmpty(p), `STEPS.${id}.pitfalls: elemento vacío`);
      assert.ok(!/\n/.test(p), `STEPS.${id}.pitfalls: cada error típico va en una sola línea`);
      assert.ok(!/^- /.test(p), `STEPS.${id}.pitfalls: sin guion inicial (lo pone la interfaz)`);
    }
    assert.ok(sentencesOf(s.lead).length === 1, `STEPS.${id}.lead debe ser una sola frase`);
    const items = blocksOf(s.how).filter(isListBlock).flatMap((b) => b.split('\n'));
    assert.ok(items.length >= 3, `STEPS.${id}.how debe ser una lista corta de acciones (tiene ${items.length})`);
  }
});

// ───────────────────────────── modelos ─────────────────────────────

const OPTION_FIELDS = ['label', 'oneLiner', 'whatItIs', 'chooseWhen', 'avoidWhen', 'formula', 'evidence'];
const BLOCK_OPTIONS = {
  transform: ['none', 'log'],
  seasonality: ['off', 'on'],
  mean: ['rw', 'ar1'],
  vol: ['const', 'ewma', 'garch', 'gjr', 'egarch'],
  dist: ['normal', 't', 'empirical'],
  jumps: ['off', 'on'],
  drift: ['hist', 'zero', 'manual', 'curve'],
  anchor: ['median', 'mean'],
};

test('bloques del modelo: estructura y restricciones declaradas', () => {
  sameKeys(BLOCKS, Object.keys(BLOCK_OPTIONS), 'BLOCKS');
  for (const [block, options] of Object.entries(BLOCK_OPTIONS)) {
    const b = BLOCKS[block];
    requireFields(b, ['title', 'question', 'intro'], `BLOCKS.${block}`);
    assert.match(b.question, /^¿.*\?$/, `BLOCKS.${block}.question debe ser una pregunta`);
    sameKeys(b.options, options, `BLOCKS.${block}.options`);
    for (const o of options) requireFields(b.options[o], OPTION_FIELDS, `BLOCKS.${block}.options.${o}`);
  }
  sameKeys(BLOCKS.seasonality.components, ['hod', 'dow', 'moy', 'trend'], 'BLOCKS.seasonality.components');
  for (const c of ['hod', 'dow', 'moy', 'trend']) {
    requireFields(BLOCKS.seasonality.components[c], ['label', 'oneLiner', 'whatItIs', 'chooseWhen', 'avoidWhen', 'evidence'], `BLOCKS.seasonality.components.${c}`);
  }
  // Restricciones de la app: estacionalidad ⇒ media ar1; saltos ⇒ volatilidad constante.
  const seas = plainText(`${BLOCKS.seasonality.intro} ${BLOCKS.seasonality.options.on.chooseWhen}`);
  assert.match(seas, /reversi[oó]n/i, 'BLOCKS.seasonality debe decir que exige reversión a la media');
  assert.match(plainText(BLOCKS.mean.options.rw.whatItIs), /No admite estacionalidad/i);
  assert.match(plainText(BLOCKS.jumps.intro), /solo .*volatilidad constante/i, 'BLOCKS.jumps debe decir que exige volatilidad constante');
  assert.match(plainText(BLOCKS.vol.options.const.whatItIs), /compatible con saltos/i);
});

const SPEC_VALUES = {
  transform: ['none', 'log'],
  mean: ['rw', 'ar1'],
  vol: ['const', 'ewma', 'garch', 'gjr', 'egarch'],
  dist: ['normal', 't', 'empirical'],
  jumps: [true, false],
};
// Combinaciones que ARCHITECTURE.md §4 asocia a cada nombre clásico.
const PRESET_MUST = {
  gbm: { transform: 'log', mean: 'rw', vol: 'const', dist: 'normal', jumps: false },
  abm: { transform: 'none', mean: 'rw', vol: 'const', dist: 'normal', jumps: false },
  ou: { mean: 'ar1', vol: 'const', jumps: false },
  schwartz1: { transform: 'log', mean: 'ar1', vol: 'const', jumps: false },
  garch: { vol: 'garch', jumps: false },
  gjr: { vol: 'gjr', jumps: false },
  egarch: { vol: 'egarch', jumps: false },
  ewma: { vol: 'ewma', jumps: false },
  merton: { transform: 'log', mean: 'rw', vol: 'const', jumps: true },
  mrjd: { mean: 'ar1', vol: 'const', jumps: true },
  hs: { mean: 'rw', vol: 'const', dist: 'empirical', jumps: false },
  fhs: { mean: 'rw', vol: 'garch', dist: 'empirical', jumps: false },
};

test('modelos clásicos: fichas y especificaciones válidas', () => {
  sameKeys(PRESETS, Object.keys(PRESET_MUST), 'PRESETS');
  for (const [id, must] of Object.entries(PRESET_MUST)) {
    const p = PRESETS[id];
    requireFields(p, ['name', 'aka', 'oneLiner', 'whatItIs', 'whenToUse', 'whenNot', 'formula', 'energyExample'], `PRESETS.${id}`);
    assert.ok(p.spec && typeof p.spec === 'object', `PRESETS.${id}.spec`);
    for (const [k, v] of Object.entries(p.spec)) {
      assert.ok(Object.hasOwn(SPEC_VALUES, k), `PRESETS.${id}.spec: clave no permitida «${k}»`);
      assert.ok(SPEC_VALUES[k].includes(v), `PRESETS.${id}.spec.${k} = ${JSON.stringify(v)} no es un valor de ARCHITECTURE.md`);
    }
    for (const [k, v] of Object.entries(must)) assert.equal(p.spec[k], v, `PRESETS.${id}.spec.${k}`);
    if (p.spec.jumps === true) assert.equal(p.spec.vol, 'const', `PRESETS.${id}: los saltos exigen volatilidad constante`);
    if (p.spec.jumps === true && p.spec.dist !== undefined) assert.equal(p.spec.dist, 'normal', `PRESETS.${id}: con saltos, innovaciones normales`);
  }
});

test('modelos clásicos: coinciden con los del consejero, si está disponible', async (t) => {
  let advisor;
  try {
    advisor = await import('../../app/src/engine/advisor.js');
  } catch {
    t.skip('engine/advisor.js no está disponible');
    return;
  }
  if (!advisor.PRESETS) { t.skip('engine/advisor.js no exporta PRESETS'); return; }
  for (const id of Object.keys(PRESET_MUST)) {
    const a = advisor.PRESETS[id];
    if (!a) { t.diagnostic(`el consejero no tiene el preset «${id}»`); continue; }
    if (JSON.stringify(a.spec) !== JSON.stringify(PRESETS[id].spec)) t.diagnostic(`«${id}»: la especificación difiere de la del consejero (${JSON.stringify(a.spec)})`);
    if (a.name !== PRESETS[id].name) t.diagnostic(`«${id}»: el nombre difiere del del consejero («${a.name}»)`);
  }
});

test('parámetros y distribuciones sin histórico', () => {
  const params = ['c', 'phi', 'theta', 'kappa', 'halfLife', 'sigma', 'annualVol', 'omega', 'alpha', 'beta', 'gamma', 'persistence',
    'longRunVol', 'lambda', 'nu', 'jumpLambda', 'jumpMu', 'jumpSigma', 'seasonal', 'drift'];
  sameKeys(PARAMS, params, 'PARAMS');
  for (const id of params) requireFields(PARAMS[id], ['symbol', 'name', 'meaning', 'howToRead'], `PARAMS.${id}`);

  const dists = ['normal', 'lognormal', 't', 'uniform', 'triangular', 'pert', 'gamma', 'beta', 'weibull', 'exponential', 'empirical', 'bernoulli', 'poisson'];
  sameKeys(IID_DISTS, dists, 'IID_DISTS');
  for (const id of dists) {
    const d = IID_DISTS[id];
    requireFields(d, ['name', 'oneLiner', 'useWhen', 'caution'], `IID_DISTS.${id}`);
    assert.ok(d.params && Object.keys(d.params).length > 0, `IID_DISTS.${id}.params vacío`);
    for (const [k, v] of Object.entries(d.params)) {
      assert.match(k, /^[a-zA-Z][a-zA-Z0-9]*$/, `IID_DISTS.${id}.params: clave rara «${k}»`);
      assert.ok(nonEmpty(v), `IID_DISTS.${id}.params.${k} vacío`);
    }
  }
  requireFields(IID_DRAW, ['perStep', 'perPath'], 'IID_DRAW');
});

// ───────────────────────────── contrastes ─────────────────────────────

test('contrastes: fichas completas y nulas en su sitio', () => {
  const ids = ['adf', 'kpss', 'adf_kpss_juntos', 'ar1', 'acf', 'pacf', 'ljungbox', 'ljungbox_sq', 'archlm', 'jarquebera', 'qq',
    'histograma', 'tfit', 'leverage', 'jumps', 'rollingvol', 'season_hod', 'season_dow', 'season_moy', 'variance_ratio',
    'residuos', 'kupiec', 'christoffersen', 'pit', 'cobertura', 'aic_bic'];
  sameKeys(TESTS, ids, 'TESTS');
  for (const id of ids) {
    const x = TESTS[id];
    requireFields(x, ['name', 'question', 'h0', 'implication', 'caveat'], `TESTS.${id}`);
    assert.match(x.question, /^¿.*\?$/, `TESTS.${id}.question debe ser una pregunta`);
    requireFields(x.read, ['reject', 'keep'], `TESTS.${id}.read`);
    if (x.statistic !== undefined) assert.ok(nonEmpty(x.statistic), `TESTS.${id}.statistic vacío`);
  }
  // Las hipótesis nulas que más se confunden.
  const h0 = (id) => plainText(TESTS[id].h0);
  assert.match(h0('adf'), /raíz unitaria/i);
  assert.match(h0('adf'), /no es estacionaria/i);
  assert.match(h0('kpss'), /es estacionaria/i);
  assert.doesNotMatch(h0('kpss'), /no es estacionaria/i);
  assert.match(h0('ljungbox'), /No hay autocorrelación/i);
  assert.match(h0('ljungbox_sq'), /no tienen autocorrelación/i);
  assert.match(h0('archlm'), /No hay efectos ARCH/i);
  assert.match(h0('jarquebera'), /asimetría.*curtosis.*normal/i);
  assert.match(h0('kupiec'), /frecuencia.*nominal/i);
  assert.match(h0('christoffersen'), /independientes/i);
  assert.match(h0('variance_ratio'), /paseo aleatorio/i);
  assert.match(plainText(TESTS.adf.read.reject), /estacionaria/i);
  assert.match(plainText(TESTS.kpss.read.reject), /contra la estacionariedad/i);

  // El informe metodológico cita la primera frase de estas lecturas («Se rechaza H0. …»):
  // tiene que entenderse sola, ser breve y no tutear.
  for (const id of ['adf', 'kpss', 'ljungbox', 'ljungbox_sq', 'archlm', 'jarquebera']) {
    for (const k of ['reject', 'keep']) {
      const first = sentencesOf(TESTS[id].read[k])[0];
      assert.ok(first && first.length <= 220, `TESTS.${id}.read.${k}: la primera frase es demasiado larga para el informe`);
      assert.match(first, /\.$/, `TESTS.${id}.read.${k}: la primera frase debe ser una oración completa`);
      assert.doesNotMatch(first, /(?<![\p{L}\p{N}])(tú|tu|tus|te|ti|puedes|debes|tienes|mira|usa|elige|recuerda|comprueba)(?![\p{L}\p{N}])/iu, `TESTS.${id}.read.${k}: la primera frase va al informe y no debe tutear`);
    }
  }
});

// ───────────────────────────── dependencia ─────────────────────────────

test('dependencia: modos, métodos y notas', () => {
  sameKeys(DEPENDENCE, ['modes', 'methods', 'notes', 'noteTitles'], 'DEPENDENCE');
  sameKeys(DEPENDENCE.modes, ['independent', 'gaussian', 't', 'historical'], 'DEPENDENCE.modes');
  for (const m of Object.keys(DEPENDENCE.modes)) requireFields(DEPENDENCE.modes[m], ['label', 'oneLiner', 'whatItIs', 'chooseWhen', 'avoidWhen'], `DEPENDENCE.modes.${m}`);
  sameKeys(DEPENDENCE.methods, ['pearson', 'spearman', 'kendall'], 'DEPENDENCE.methods');
  for (const m of Object.keys(DEPENDENCE.methods)) requireFields(DEPENDENCE.methods[m], ['label', 'whatItIs', 'chooseWhen', 'formula'], `DEPENDENCE.methods.${m}`);
  const notes = ['shocks_not_levels', 'tail_dependence', 'psd', 'rolling', 'stability', 'per_path_variables', 'jumps_independent', 'iid_in_copula'];
  sameKeys(DEPENDENCE.notes, notes, 'DEPENDENCE.notes');
  // Cada nota es un texto (las pantallas lo pintan tal cual); su título va aparte.
  requireFields(DEPENDENCE.notes, notes, 'DEPENDENCE.notes');
  sameKeys(DEPENDENCE.noteTitles, notes, 'DEPENDENCE.noteTitles');
  requireFields(DEPENDENCE.noteTitles, notes, 'DEPENDENCE.noteTitles');
  // La limitación de los saltos se declara sin rodeos.
  const j = plainText(DEPENDENCE.notes.jumps_independent);
  assert.match(j, /limitación/i);
  assert.match(j, /se sortea aparte|por separado/i);
  // Conversiones a correlación de cópula elíptica.
  assert.match(DEPENDENCE.methods.spearman.formula, /2\\,\\sin.*\\rho_S.*6/);
  assert.match(DEPENDENCE.methods.kendall.formula, /\\sin.*\\tau.*2/);
});

// ───────────────────────────── trayectorias y entregables ─────────────────────────────

test('trayectorias: fichas', () => {
  const ids = ['n_trayectorias', 'n_puntos', 'granularidad', 'horizonte', 'origen', 'semilla', 'reproducibilidad', 'abanico',
    'percentiles', 'mediana', 'media', 'media_vs_mediana', 'senda_central', 'trayectorias_muestra', 'distribucion_en_un_paso',
    'error_mc', 'comprobaciones', 'tamano', 'embudo'];
  sameKeys(TRAJ, ids, 'TRAJ');
  for (const id of ids) {
    requireFields(TRAJ[id], ['name', 'definition', 'read'], `TRAJ.${id}`);
    for (const k of ['example', 'caveat', 'formula']) if (TRAJ[id][k] !== undefined) assert.ok(nonEmpty(TRAJ[id][k]), `TRAJ.${id}.${k} vacío`);
  }
  assert.match(plainText(TRAJ.tamano.example), /8\.640/, 'TRAJ.tamano debe explicar el ejemplo de 5.000 × 8.640 × 7');
});

test('entregables y guía del script de Python', () => {
  const ids = ['datos_largo', 'datos_ancho', 'csv', 'excel', 'json', 'python', 'receta', 'informe', 'paquete'];
  sameKeys(DELIVERABLES, ids, 'DELIVERABLES');
  for (const id of ids) requireFields(DELIVERABLES[id], ['name', 'whatItIs', 'useItFor', 'howToRead'], `DELIVERABLES.${id}`);
  requireFields(PYTHON_GUIDE, ['requirements', 'howToRun', 'whatYouCanChange', 'exactness'], 'PYTHON_GUIDE');
  const sections = ['cabecera', 'receta', 'generador', 'cuantiles', 'dependencia', 'modelos', 'simular', 'exportar', 'calibracion'];
  hasKeys(PYTHON_GUIDE.sections, sections, 'PYTHON_GUIDE.sections');
  for (const [id, s] of Object.entries(PYTHON_GUIDE.sections)) requireFields(s, ['title', 'explain'], `PYTHON_GUIDE.sections.${id}`);
  // La exactitud se explica con honestidad: implementación independiente y redondeo.
  const ex = plainText(PYTHON_GUIDE.exactness);
  assert.match(ex, /implementación independiente/i);
  assert.match(ex, /coma flotante/i);
  assert.match(ex, /nueve cifras significativas/i);
  assert.doesNotMatch(ex, /bit a bit\b(?!.*)/i);
  assert.match(plainText(PYTHON_GUIDE.whatYouCanChange), /número de trayectorias/i);
  assert.match(plainText(PYTHON_GUIDE.whatYouCanChange), /semilla/i);
});

test('guía del script: cubre las secciones que marca el script generado, si está disponible', async (t) => {
  let py;
  try {
    py = await import('../../app/src/engine/pycode.js');
  } catch {
    t.skip('engine/pycode.js no está disponible');
    return;
  }
  for (const s of py.PYTHON_SECTIONS ?? []) {
    if (!PYTHON_GUIDE.sections[s.id]) t.diagnostic(`PYTHON_GUIDE.sections no tiene la sección «${s.id}» del script`);
  }
});

// ───────────────────────────── informe ─────────────────────────────

const REPORT_BLOCKS = { ...BLOCK_OPTIONS, dependence: ['independent', 'gaussian', 't', 'historical'] };

test('informe: vocabulario completo, registro formal y sin enlaces', () => {
  requireFields(REPORT_TEXT, ['intro', 'approach', 'reproducibility', 'howToRead'], 'REPORT_TEXT');
  const paras = paragraphsOf(REPORT_TEXT.approach).length;
  assert.ok(paras >= 3 && paras <= 5, `REPORT_TEXT.approach tiene ${paras} párrafos (se piden de 3 a 5)`);
  sameKeys(REPORT_TEXT.blocks, Object.keys(REPORT_BLOCKS), 'REPORT_TEXT.blocks');
  for (const [block, options] of Object.entries(REPORT_BLOCKS)) {
    sameKeys(REPORT_TEXT.blocks[block], options, `REPORT_TEXT.blocks.${block}`);
    for (const o of options) {
      const leaf = REPORT_TEXT.blocks[block][o];
      requireFields(leaf, ['statement', 'rationale'], `REPORT_TEXT.blocks.${block}.${o}`);
      assert.equal(sentencesOf(leaf.statement).length, 1, `REPORT_TEXT.blocks.${block}.${o}.statement debe ser una sola frase`);
      assert.match(leaf.statement, /\.$/, `REPORT_TEXT.blocks.${block}.${o}.statement debe acabar en punto`);
      const n = sentencesOf(leaf.rationale).length;
      assert.ok(n >= 1 && n <= 3, `REPORT_TEXT.blocks.${block}.${o}.rationale tiene ${n} frases (de 1 a 3)`);
    }
  }
  const lims = ['muestra_corta', 'parametros_constantes', 'riesgo_de_modelo', 'saltos_independientes', 'copula_gaussiana_colas',
    'correlacion_constante', 'estacionalidad_determinista', 'deriva_historica', 'sin_cambios_de_regimen', 'frecuencia_remuestreada',
    'sin_historico', 'horizonte_largo', 'medida_real', 'empirica_acotada'];
  hasKeys(LIMITATIONS, lims, 'LIMITATIONS');
  for (const id of Object.keys(LIMITATIONS)) requireFields(LIMITATIONS[id], ['title', 'text'], `LIMITATIONS.${id}`);

  // El informe se exporta como documento autónomo: sin enlaces al glosario y sin tuteo.
  const reportTexts = ALL.filter((s) => s.path[0] === 'REPORT_TEXT' || s.path[0] === 'LIMITATIONS');
  for (const s of reportTexts) {
    assert.equal(termLinks(s.text).length, 0, `${where(s)}: el informe no lleva enlaces al glosario`);
    assert.doesNotMatch(stripMath(s.text), /\*\*/, `${where(s)}: el informe no usa negrita`);
    assert.doesNotMatch(s.text, /(?<![\p{L}\p{N}])(tú|tu|tus|te|ti|contigo|puedes|debes|tienes|quieres|mira|usa|elige|recuerda|comprueba|fíjate)(?![\p{L}\p{N}])/iu, `${where(s)}: el informe va en registro impersonal`);
  }
  assert.match(plainText(LIMITATIONS.empirica_acotada.text), /ningún shock simulado supera/i);
  assert.match(plainText(LIMITATIONS.saltos_independientes.text), /por separado/i);
});

// ───────────────────────────── guía ─────────────────────────────

test('recorrido, preguntas frecuentes y texto para el asistente', () => {
  assert.equal(TOUR.length, 5);
  assert.deepEqual(TOUR.map((x) => x.step), [1, 2, 3, 4, 5]);
  assert.deepEqual(TOUR.map((x) => x.route), ['datos', 'modelos', 'dependencia', 'trayectorias', 'entregables']);
  for (const [i, x] of TOUR.entries()) {
    requireFields(x, ['title', 'text'], `TOUR[${i}]`);
    const n = sentencesOf(x.text).length;
    assert.ok(n >= 2 && n <= 4, `TOUR[${i}].text tiene ${n} frases (2 o 3)`);
  }

  assert.ok(FAQ.length >= 18, `hay ${FAQ.length} preguntas frecuentes; hacen falta al menos 18`);
  const qs = new Set();
  for (const [i, f] of FAQ.entries()) {
    requireFields(f, ['q', 'a'], `FAQ[${i}]`);
    assert.match(f.q, /^¿.*\?$/, `FAQ[${i}].q debe ser una pregunta`);
    assert.ok(!qs.has(f.q), `FAQ: pregunta repetida «${f.q}»`);
    qs.add(f.q);
    assert.ok(plainText(f.a).split(/\s+/).length >= 60, `FAQ[${i}].a es demasiado breve para ser una respuesta sólida`);
  }
  // Los temas que pide el encargo.
  const topics = [/un fichero o varios/i, /distinta frecuencia/i, /Cuántas trayectorias/i, /Cuántos puntos/i, /rendimientos y no precios/i,
    /negativos o cero/i, /GARCH/, /Normal o t/i, /precios o sobre shocks/i, /raíz del tiempo/i, /histórica o paramétrica/i,
    /horario o cuartohorario/i, /Media o mediana/i, /curva forward/i, /pocos datos/i, /backtest/i, /exactamente lo mismo/i,
    /semilla o pedir más trayectorias/i, /largo o ancho/i, /auditan/i];
  for (const re of topics) assert.ok(FAQ.some((f) => re.test(f.q)), `FAQ: falta una pregunta sobre ${re}`);

  assert.equal(typeof ASSISTANT_PRIMER, 'string');
  const words = ASSISTANT_PRIMER.trim().split(/\s+/).length;
  assert.ok(words >= 450 && words <= 720, `ASSISTANT_PRIMER tiene ${words} palabras (se piden unas 500–700)`);
  assert.doesNotMatch(ASSISTANT_PRIMER, /[$*`<#]|\[\[/, 'ASSISTANT_PRIMER es texto llano, sin marcado');
  for (const name of ['Datos', 'Modelos', 'Diagnóstico', 'Validación', 'Dependencia', 'Trayectorias', 'Entregables', 'Aprender',
    'Transformación', 'Estacionalidad', 'Media', 'Volatilidad', 'Innovaciones', 'Saltos', 'Senda central', 'Anclaje',
    'paseo aleatorio', 'reversión a la media', 'EWMA', 'GARCH', 'GJR', 'EGARCH', 't de Student', 'empírica',
    'histórica', 'sin tendencia', 'manual', 'curva', 'cópula gaussiana', 'cópula t', 'remuestreo histórico conjunto',
    'CSV', 'Excel', 'JSON', 'script de Python', 'informe metodológico', 'paquete reproducible', 'receta', 'Philox']) {
    assert.ok(ASSISTANT_PRIMER.includes(name), `ASSISTANT_PRIMER no menciona «${name}»`);
  }
});

// ───────────────────────────── marcado ─────────────────────────────

test('texto llano: sin marcas', () => {
  for (const s of PLAIN) {
    if (s.path[0] === 'ASSISTANT_PRIMER') continue;
    assert.doesNotMatch(s.text, /[$*`<]|\[\[|\]\]/, `${where(s)}: es texto llano y lleva marcas`);
    assert.ok(!/\n/.test(s.text), `${where(s)}: texto llano en varias líneas`);
    assert.ok(s.text === s.text.trim(), `${where(s)}: espacios sobrantes`);
  }
});

test('texto enriquecido: solo las construcciones admitidas', () => {
  for (const s of RICH) {
    const t = s.text;
    const w = where(s);
    assert.ok(nonEmpty(t), `${w}: vacío`);
    assert.doesNotMatch(t, /</, `${w}: «<» no está admitido (ni HTML ni comparaciones: usa \\lt o «menor que»)`);
    assert.doesNotMatch(t, /`/, `${w}: sin comillas de código`);
    assert.doesNotMatch(t, /^\s*#/m, `${w}: sin encabezados`);
    assert.doesNotMatch(t, /^\s*>/m, `${w}: sin citas`);
    assert.doesNotMatch(t, /^\s*\|/m, `${w}: sin tablas`);
    assert.doesNotMatch(t, /!\[|\]\(/, `${w}: sin imágenes ni enlaces de Markdown`);
    assert.doesNotMatch(t, /^\s*(?:\d+[.)]|[*+•])\s/m, `${w}: las listas van con «- »`);
    assert.doesNotMatch(t, /\t/, `${w}: sin tabuladores`);
    assert.doesNotMatch(t, /^[ ]+\S/m, `${w}: líneas con sangría (falta limpiar el texto)`);
    assert.doesNotMatch(t, /&[a-z]+;/i, `${w}: sin entidades HTML`);

    // Matemáticas: delimitadores emparejados y fórmulas en línea sin saltos.
    const noDisplay = t.replace(/\$\$[\s\S]+?\$\$/g, ' ');
    assert.doesNotMatch(noDisplay, /\$\$/, `${w}: «$$» sin cerrar`);
    assert.equal((noDisplay.match(/\$/g) || []).length % 2, 0, `${w}: «$» sin emparejar`);
    assert.doesNotMatch(stripMath(t), /\$/, `${w}: fórmula en línea partida en varias líneas o «$» suelto`);

    // Enlaces al glosario bien formados.
    const noLinks = stripLinks(stripMath(t));
    assert.doesNotMatch(noLinks, /\[\[|\]\]/, `${w}: enlace al glosario mal formado`);

    // Negrita y cursiva emparejadas (fuera de las fórmulas).
    const noBold = noLinks.replace(/\*\*[^*\n]+\*\*/g, ' ');
    assert.doesNotMatch(noBold, /\*\*/, `${w}: «**» sin emparejar`);
    const noItalic = noBold.replace(/\*[^*\n]+\*/g, ' ');
    assert.doesNotMatch(noItalic, /\*/, `${w}: «*» sin emparejar`);
    assert.doesNotMatch(noLinks, /__|~~/, `${w}: sin subrayados ni tachados`);

    // Listas: en un bloque, o todas las líneas son elementos o ninguna.
    for (const b of blocksOf(t)) {
      const lines = b.split('\n');
      const items = lines.filter((l) => /^-\s/.test(l)).length;
      assert.ok(items === 0 || items === lines.length, `${w}: lista mezclada con texto (deja una línea en blanco antes y después, y un elemento por línea)`);
      if (items) for (const l of lines) assert.match(l, /^- \S/, `${w}: elemento de lista mal formado`);
      // Una fórmula destacada ocupa su bloque entero o va entre texto, nunca a medias.
      if (b.startsWith('$$')) assert.ok(isMathBlock(b), `${w}: fórmula destacada mezclada con texto en el mismo bloque`);
    }

    // Tipografía: espacio duro entre la cifra y % o €.
    assert.doesNotMatch(t, /\d [%€]/, `${w}: falta el espacio duro delante de % o €`);
  }
});

test('enlaces al glosario: todos existen y se leen bien', () => {
  const norm = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let n = 0;
  for (const s of RICH) {
    for (const id of termLinks(s.text)) {
      assert.ok(GLOSSARY[id], `${where(s)}: [[${id}]] no existe en el glosario`);
      n++;
    }
    // Un enlace sin texto visible, [[id]], se pinta con el nombre del término en minúsculas:
    // solo se admite cuando ese nombre es la palabra que pide la frase (coincide con el id).
    for (const m of s.text.matchAll(/\[\[([^\]|]+)\]\]/g)) {
      const id = m[1].trim();
      if (!GLOSSARY[id]) continue;
      assert.equal(norm(GLOSSARY[id].term), id.replace(/_/g, ' '), `${where(s)}: [[${id}]] se leería «${GLOSSARY[id].term.toLowerCase()}»; escribe [[${id}|texto]]`);
    }
  }
  assert.ok(n > 400, `solo se han comprobado ${n} enlaces`);
});

test('fórmulas: todas compilan con KaTeX', () => {
  let n = 0;
  for (const s of RICH) {
    for (const f of mathFragments(s.text)) {
      renderTex(f.tex, f.display, where(s));
      n++;
    }
  }
  for (const s of TEX) {
    assert.doesNotMatch(s.text, /^\s*\$|\$\s*$/, `${where(s)}: «${s.key}» es TeX sin delimitadores`);
    renderTex(s.text, s.key === 'formula', where(s));
    n++;
  }
  assert.ok(n > 300, `solo se han comprobado ${n} fórmulas: revisa el recorrido de los contenidos`);
});

test('sin restos de trabajo ni marcadores', () => {
  const junk = /\b(TODO|FIXME|XXX|TBD|PENDIENTE|PLACEHOLDER|lorem|ipsum)\b|@@|\?\?\?|\bundefined\b|\[object |\bNaN\b|\bnull\b/;
  for (const s of ALL) {
    const t = kindOf(s) === 'tex' ? s.text : stripMath(s.text);
    assert.doesNotMatch(t, junk, `${where(s)}: resto de trabajo o marcador`);
    if (kindOf(s) !== 'tex') assert.doesNotMatch(t, /\{\{|\}\}|\$\{/, `${where(s)}: plantilla sin resolver`);
    assert.doesNotMatch(t, /\busted(es)?\b/i, `${where(s)}: la app tutea`);
    assert.doesNotMatch(t, /Laboratorio de riesgo/i, `${where(s)}: nombre antiguo de la app`);
  }
});

test('alcance: ni funciones objetivo ni VaR como funciones de la app', () => {
  // «VaR» y «CVaR» con sus mayúsculas (\operatorname{Var} es la varianza); el resto, sin distinguirlas.
  const out = /\bC?VaR\b|[Vv]alor en riesgo|[Ee]xpected shortfall|[Ff]unci[oó]n(?:es)? objetivo|[Ee]arnings at risk|[Mm]argen en riesgo/;
  // Únicos lugares donde se nombran, y solo para decir que la app NO lo hace.
  const allowed = (s) => s.path[0] === 'ASSISTANT_PRIMER'
    || (s.path[0] === 'FAQ' && s.key === 'a' && /riesgo de mi cartera/.test(FAQ[Number(s.path[1])].q));
  let mentions = 0;
  for (const s of ALL) {
    if (!out.test(s.text)) continue;
    assert.ok(allowed(s), `${where(s)}: menciona funciones objetivo o VaR, que quedan fuera del alcance de la app`);
    for (const sentence of s.text.split(/(?<=[.:;])\s+/)) {
      if (out.test(sentence)) {
        mentions++;
        assert.match(sentence, /\b(no|ni)\b/i, `${where(s)}: «${sentence}» debe dejar claro que la app no lo hace`);
      }
    }
  }
  assert.ok(mentions >= 1 && mentions <= 3, `se esperaban una o dos menciones aclaratorias y hay ${mentions}`);
  // Y ninguna pantalla ni entregable de riesgo.
  for (const s of ALL) {
    assert.doesNotMatch(s.text, /pantalla (de )?(Resultados|Funciones|Simulación|Variables|Informe)\b/, `${where(s)}: nombra una pantalla que no existe`);
  }
});

// ───────────────────────────── funciones de index.js ─────────────────────────────

test('index: búsqueda, agrupación y detección de términos', () => {
  assert.equal(getGlossaryTerm('garch').id, 'garch');
  assert.equal(getGlossaryTerm('garch').term, GLOSSARY.garch.term);
  assert.equal(getGlossaryTerm('no_existe'), null);
  assert.equal(getGlossaryTerm(undefined), null);

  const ids = (q, o) => searchGlossary(q, o).map((x) => x.id);
  assert.equal(ids('volatilidad')[0], 'volatilidad');
  assert.ok(ids('copula').includes('copula'), 'la búsqueda no debe distinguir tildes');
  assert.deepEqual(ids('CÓPULA'), ids('copula'), 'la búsqueda no debe distinguir mayúsculas');
  assert.equal(ids('Cópula t')[0], 'copula_t');
  assert.ok(ids('fat tails').includes('colas_gruesas'), 'la búsqueda debe mirar los otros nombres (aka)');
  assert.ok(ids('half-life').includes('semivida'));
  assert.ok(ids('raiz unitaria').includes('raiz_unitaria'));
  assert.ok(ids('tooltip que no existe zzz').length === 0);
  assert.equal(ids('').length, Object.keys(GLOSSARY).length);
  assert.equal(ids('garch', { limit: 2 }).length, 2);
  assert.ok(ids('', { group: 'mercados' }).every((id) => GLOSSARY[id].group === 'mercados'));

  const groups = glossaryByGroup();
  assert.deepEqual(groups.map((g) => g.group), GROUP_ORDER.filter((g) => groups.some((x) => x.group === g)));
  assert.equal(groups.reduce((n, g) => n + g.terms.length, 0), Object.keys(GLOSSARY).length);
  for (const g of groups) {
    assert.equal(g.label, GROUP_LABELS[g.group]);
    assert.ok(g.terms.every((x) => x.group === g.group && GLOSSARY[x.id]));
  }

  const found = findTermIds('La volatilidad anualizada sube con un GARCH; mira la [[semivida]] y la cópula t.');
  assert.deepEqual(found, ['volatilidad_anualizada', 'garch', 'semivida', 'copula_t']);
  assert.deepEqual(findTermIds('Esto pasa en media, paso a paso, en el futuro.'), []);
  assert.deepEqual(findTermIds('Un contrato de futuros y el ADF.'), ['futuro', 'adf']);
  assert.deepEqual(findTermIds('Las trayectorias con colas gruesas'), ['trayectoria', 'colas_gruesas']);
  assert.deepEqual(findTermIds('$\\sigma$ y nada más'), []);
  assert.deepEqual(findTermIds(''), []);
  assert.equal(findTermIds('GARCH, EWMA, ACF y PACF', { max: 2 }).length, 2);
  assert.ok(!findTermIds('un texto con [[no_existe]]').includes('no_existe'));

  assert.equal(plainText('Una **prueba** con [[garch|un GARCH]] y $x^2$.'), 'Una prueba con un GARCH y .');
  assert.deepEqual(mathFragments('a $x$ b\n\n$$y$$').map((f) => [f.tex, f.display]), [['x', false], ['y', true]]);
});
