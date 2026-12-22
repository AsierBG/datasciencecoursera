// Prueba de extremo a extremo de la pantalla Aprender (la biblioteca).
//
//   node tests/e2e/aprender.e2e.mjs                 todo: 1280×900 y 390×844, en claro y en oscuro,
//                                                   + cajetín de Claude simulado + con proyecto abierto
//   node tests/e2e/aprender.e2e.mjs --solo 390-oscuro   una sola combinación
//   node tests/e2e/aprender.e2e.mjs --rapido        sin la pasada con el proyecto de ejemplo
//
// Abre la app sin proyecto, entra en Aprender, recorre las siete secciones abriendo fichas,
// busca «garch», «copula» (sin tilde), «semivida» y una frase de las preguntas frecuentes,
// abre un resultado de cada tipo y sigue enlaces de «Relacionado»; en claro, además, abre
// todas las fichas de la biblioteca (los términos del glosario incluidos). Falla si hay errores o
// avisos en la consola (los de KaTeX incluidos), fórmulas que KaTeX no entiende, marcado sin
// interpretar, ids repetidos, encabezados que se saltan un nivel o algo que se sale de su caja.
// Capturas en tests/.tmp/aprender-*.png.

import { createRequire } from 'node:module';
import { openApp, goto, shot, startServer } from './helpers.mjs';
import {
  BLOCKS, DELIVERABLES, DEPENDENCE, FAQ, GLOSSARY, IID_DISTS, LIMITATIONS, PARAMS, PRESETS, PYTHON_GUIDE, TESTS, TOUR, TRAJ,
} from '../../app/src/content/index.js';

const args = process.argv.slice(2);
const only = args.includes('--solo') ? args[args.indexOf('--solo') + 1] : null;
const quick = args.includes('--rapido');

const CONFIGS = [
  { tag: '1280-claro', width: 1280, height: 900, theme: 'light' },
  { tag: '1280-oscuro', width: 1280, height: 900, theme: 'dark' },
  { tag: '390-claro', width: 390, height: 844, theme: 'light' },
  { tag: '390-oscuro', width: 390, height: 844, theme: 'dark' },
];

const problems = [];
let tag = '';
const fail = (msg) => { problems.push(`[${tag}] ${msg}`); console.error(`  ✗ ${msg}`); };
const ok = (msg) => console.log(`  ✓ ${msg}`);
const check = (cond, msg, detail = '') => { if (cond) ok(msg); else fail(`${msg}${detail ? ` — ${detail}` : ''}`); return !!cond; };

const domId = (key) => `apr-${String(key).replace(/[^A-Za-z0-9_]+/g, '-')}`;
const count = (page, sel) => page.locator(sel).count();
const settle = (page, ms = 250) => page.waitForTimeout(ms);

const N = {
  blocks: Object.keys(BLOCKS).length,
  options: Object.values(BLOCKS).reduce((n, b) => n + Object.keys(b.options || {}).length + Object.keys(b.components || {}).length, 0),
  presets: Object.keys(PRESETS).length,
  params: Object.keys(PARAMS).length,
  dists: Object.keys(IID_DISTS).length,
  tests: Object.keys(TESTS).length,
  methods: Object.keys(DEPENDENCE.methods || {}).length,
  modes: Object.keys(DEPENDENCE.modes || {}).length,
  notes: Object.keys(DEPENDENCE.notes || {}).length,
  traj: Object.keys(TRAJ).length,
  deliverables: Object.keys(DELIVERABLES).length,
  pySections: Object.keys(PYTHON_GUIDE.sections || {}).length,
  limits: Object.keys(LIMITATIONS).length,
  glossary: Object.keys(GLOSSARY).length,
};

// ── Utilidades de la página ──────────────────────────────────────────────────

async function tab(page, id) {
  await page.click(`#apr-tab-${id}`);
  await page.waitForSelector(`#apr-panel[data-section="${id}"]`);
  await settle(page);
}

/** Abre una ficha plegable por su clave (si no lo está ya) y espera a su cuerpo. */
async function openFold(page, key, prefix = '') {
  const id = prefix ? `${prefix}${domId(key).slice(4)}` : domId(key);
  const btn = page.locator(`#${id}-btn`);
  if (await btn.count() === 0) { fail(`no existe la ficha ${id}`); return null; }
  if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
  await page.waitForSelector(`#${id}-body`, { timeout: 5000 });
  await settle(page, 120);
  return id;
}

async function search(page, query) {
  await page.fill('#apr-buscar', query);
  await page.waitForFunction((q) => {
    const el = document.querySelector('#apr-resultados');
    return !!el && el.textContent.includes(`«${q}»`);
  }, query, { timeout: 5000 });
  await settle(page, 150);
}

/** Comprobaciones de estructura de lo que hay pintado en este momento. */
async function inspect(page, label) {
  const r = await page.evaluate(() => {
    const main = document.querySelector('.main');
    const apr = main.querySelector('.apr');
    const out = { katexErrors: [], dupIds: [], jumps: [], outside: [], cutFormulas: [], raw: [] };
    for (const el of apr.querySelectorAll('.katex-error')) out.katexErrors.push(el.textContent.slice(0, 60));
    out.doc = [document.documentElement.scrollWidth, window.innerWidth, document.documentElement.scrollHeight, window.innerHeight];
    out.main = [main.scrollWidth, main.clientWidth];

    const seen = new Map();
    for (const el of document.querySelectorAll('[id]')) seen.set(el.id, (seen.get(el.id) || 0) + 1);
    out.dupIds = [...seen].filter(([, n]) => n > 1).map(([id]) => id).slice(0, 6);

    let prev = 0;
    for (const h of main.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      const level = Number(h.tagName[1]);
      if (prev && level > prev + 1) out.jumps.push(`${h.tagName.toLowerCase()} «${h.textContent.trim().slice(0, 40)}» después de un h${prev}`);
      prev = level;
    }
    out.h1 = main.querySelectorAll('h1').length;

    // Nada se sale por la derecha salvo dentro de una caja con desplazamiento propio.
    const inScroller = (el) => {
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === 'auto' || o === 'scroll' || o === 'hidden') return true;
      }
      return false;
    };
    const limit = main.getBoundingClientRect().right + 1;
    for (const el of apr.querySelectorAll('*')) {
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || b.right <= limit) continue;
      if (el.closest('.katex-mathml') || inScroller(el)) continue;
      out.outside.push(`${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).slice(0, 40)} (${Math.round(b.right)} > ${Math.round(limit)})`);
      if (out.outside.length >= 5) break;
    }
    // Las fórmulas no se cortan por arriba ni por abajo.
    for (const el of apr.querySelectorAll('.apr-formula')) {
      if (el.scrollHeight > el.clientHeight + 1) out.cutFormulas.push(`${el.textContent.slice(0, 30)} (${el.scrollHeight} > ${el.clientHeight})`);
    }
    // Marcado de los contenidos que haya quedado sin interpretar.
    const walker = document.createTreeWalker(apr, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const p = node.parentElement;
      if (!p || p.closest('.katex, code, input, textarea')) continue;
      if (/\[\[|\]\]|\$\$|\*\*|\\(?:text|frac|sigma|alpha)\b/.test(node.nodeValue)) out.raw.push(node.nodeValue.trim().slice(0, 70));
      if (out.raw.length >= 5) break;
    }
    return out;
  });
  const bad = [];
  if (r.katexErrors.length) bad.push(`fórmulas que KaTeX no entiende: ${r.katexErrors.join(' | ')}`);
  if (r.doc[0] > r.doc[1]) bad.push(`el documento desborda a lo ancho (${r.doc[0]} > ${r.doc[1]})`);
  if (r.doc[2] > r.doc[3]) bad.push(`el documento crece más que la ventana (${r.doc[2]} > ${r.doc[3]}): algo escapa del scroll de la zona de trabajo`);
  if (r.main[0] > r.main[1]) bad.push(`la zona de trabajo desborda a lo ancho (${r.main[0]} > ${r.main[1]})`);
  if (r.dupIds.length) bad.push(`ids repetidos: ${r.dupIds.join(', ')}`);
  if (r.h1 !== 1) bad.push(`hay ${r.h1} h1`);
  if (r.jumps.length) bad.push(`encabezados que se saltan un nivel: ${r.jumps.slice(0, 4).join('; ')}`);
  if (r.outside.length) bad.push(`elementos fuera de su caja: ${r.outside.join('; ')}`);
  if (r.cutFormulas.length) bad.push(`fórmulas cortadas: ${r.cutFormulas.slice(0, 3).join('; ')}`);
  if (r.raw.length) bad.push(`marcado sin interpretar: ${r.raw.join(' | ')}`);
  if (bad.length) for (const b of bad) fail(`${label}: ${b}`);
  else ok(`${label}: estructura correcta`);
}

const visibleInMain = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  const main = document.querySelector('.main');
  if (!el || !main) return false;
  const a = el.getBoundingClientRect();
  const b = main.getBoundingClientRect();
  return a.height > 0 && a.top < b.bottom - 20 && a.bottom > b.top + 20;
}, sel);

const selectedTab = (page) => page.evaluate(() => document.querySelector('.apr-tabs [aria-selected="true"]')?.id.replace('apr-tab-', '') || null);

// ── Recorrido de las secciones ───────────────────────────────────────────────

async function sections(page, name, { mobile }) {
  // 1 · Por dónde empezar
  check(await selectedTab(page) === 'empezar', 'se entra por «Por dónde empezar»');
  check(await count(page, '.apr-path .apr-stop') === TOUR.length, `el recorrido tiene ${TOUR.length} paradas`);
  check(await count(page, '#apr-panel .apr-fold-row') === FAQ.length, `están las ${FAQ.length} preguntas frecuentes`);
  for (const i of [0, 6, FAQ.length - 1]) await openFold(page, `faq:${i}`);
  check((await page.locator(`#${domId('faq:6')}-body`).innerText()).length > 80, 'una pregunta frecuente se despliega con su respuesta');
  check(await count(page, '.apr-start-side .apr-side-part') >= 3, 'el margen explica cómo usar la biblioteca');
  await inspect(page, 'empezar');
  await shot(page, `${name}-1-empezar`);

  // 2 · Las decisiones del modelo
  await tab(page, 'decisiones');
  check(await count(page, '.apr-tree > .apr-node') === N.blocks, `el árbol tiene ${N.blocks} decisiones`);
  const order = await page.$$eval('.apr-tree > .apr-node > .apr-fold', (els) => els.map((e) => e.id.replace('apr-blk-', '')));
  check(order.join(',') === 'transform,mean,seasonality,vol,dist,jumps,drift,anchor', 'las decisiones van en su orden', order.join(','));
  check(await count(page, `#${domId('blk:transform')}-body .apr-option`) === Object.keys(BLOCKS.transform.options).length, 'la primera decisión llega abierta con sus opciones');
  check(await count(page, `#${domId('blk:mean')} .apr-fork li`) === 2, 'una decisión plegada enseña sus ramas');
  await openFold(page, 'blk:seasonality');
  check(await count(page, `#${domId('blk:seasonality')}-body .apr-components .apr-option`) === Object.keys(BLOCKS.seasonality.components || {}).length, 'la estacionalidad enseña sus componentes');
  await openFold(page, 'blk:vol');
  check(await count(page, `#${domId('blk:vol')}-body .apr-formula`) === Object.keys(BLOCKS.vol.options).length, 'cada opción de volatilidad lleva su fórmula');
  await shot(page, `${name}-2-decisiones`);
  let t0 = Date.now();
  await page.click('#apr-decisiones-desplegar');
  await page.waitForFunction((n) => document.querySelectorAll('#apr-panel .apr-option').length === n, N.options, { timeout: 8000 }).catch(() => {});
  check(await count(page, '#apr-panel .apr-option') === N.options, `desplegadas todas, están las ${N.options} opciones y componentes`, `${await count(page, '#apr-panel .apr-option')}`);
  ok(`desplegar todas las decisiones: ${Date.now() - t0} ms`);
  await inspect(page, 'decisiones (todo desplegado)');
  if (name.endsWith('claro')) await shot(page, `${name}-2-decisiones-todo`);
  await page.click('#apr-decisiones-plegar');
  await settle(page);
  check(await count(page, '#apr-panel .apr-option') === 0, 'plegar todas cierra las fichas');
  await openFold(page, 'blk:transform');

  // 3 · Modelos clásicos
  await tab(page, 'clasicos');
  check(await count(page, '.apr-matrix tbody tr') === N.presets, `la tabla de bloques tiene ${N.presets} modelos`);
  check(await count(page, '.apr-cards > .apr-fold-card') === N.presets, `hay ${N.presets} fichas de modelo`);
  check(await count(page, '.apr-cards .apr-recipe') === N.presets && await count(page, `#${domId('pre:gbm')} .apr-brick`) === 5, 'cada modelo enseña sus cinco bloques');
  check(await count(page, '.apr-params > .apr-param:not(.apr-param-head)') === N.params, `la referencia tiene ${N.params} parámetros`);
  check(await count(page, '#apr-panel .apr-fold-def') === N.dists, `hay ${N.dists} distribuciones para variables sin histórico`);
  await openFold(page, 'pre:garch');
  await openFold(page, 'pre:mrjd');
  await openFold(page, 'iid:pert');
  check(await count(page, `#${domId('iid:pert')}-body .apr-kv dt`) === Object.keys(IID_DISTS.pert.params).length, 'una distribución enseña sus parámetros');
  await inspect(page, 'clasicos');
  await shot(page, `${name}-3-clasicos`);
  // de la tabla a la ficha, y de un bloque de la receta a su decisión
  await page.click('#apr-mapa-fhs');
  await page.waitForSelector(`#${domId('pre:fhs')}-body`);
  await settle(page, 700);
  check(await visibleInMain(page, `#${domId('pre:fhs')}`), 'la tabla de bloques lleva a la ficha del modelo');
  await page.click('#apr-receta-fhs-vol');
  await page.waitForSelector('#apr-panel[data-section="decisiones"]');
  await settle(page, 700);
  check(await selectedTab(page) === 'decisiones' && await visibleInMain(page, `#${domId('opt:vol:garch')}`), 'un bloque de la receta lleva a su opción dentro de la decisión');
  await shot(page, `${name}-3-receta-a-decision`, { whole: false });

  // 4 · Diagnósticos y contrastes
  await tab(page, 'contrastes');
  check(await count(page, '#apr-panel .apr-fold-card') === N.tests, `hay ${N.tests} fichas de contraste`);
  check(await count(page, '#apr-panel .apr-h0') === N.tests, 'cada ficha enseña su hipótesis nula o su referencia');
  check((await page.locator(`#${domId('tst:qq')} .apr-h0-tag`).innerText()).trim() === 'Referencia', 'un gráfico de diagnóstico se rotula como referencia, no como H0');
  await openFold(page, 'tst:kupiec');
  await openFold(page, 'tst:qq');
  await openFold(page, 'tst:adf_kpss_juntos');
  check(await count(page, `#${domId('tst:kupiec')}-body .apr-read > .apr-facet`) === 2, 'la lectura se bifurca en rechazar y no rechazar');
  await shot(page, `${name}-4-contrastes`);
  t0 = Date.now();
  await page.click('#apr-contrastes-desplegar');
  await page.waitForFunction((n) => document.querySelectorAll('#apr-panel .apr-test').length === n, N.tests, { timeout: 8000 }).catch(() => {});
  check(await count(page, '#apr-panel .apr-test') === N.tests, 'desplegar todos abre todas las fichas');
  ok(`desplegar todos los contrastes: ${Date.now() - t0} ms`);
  await inspect(page, 'contrastes (todo desplegado)');
  await page.click('#apr-contrastes-plegar');
  await settle(page);

  // 5 · Dependencia
  await tab(page, 'dependencia');
  check(await count(page, '#apr-dependencia-medidas + .apr-sheet .apr-option') === N.methods, `se comparan las ${N.methods} medidas de correlación`);
  check(await count(page, '#apr-dependencia-modos + .apr-sheet .apr-option') === N.modes, `se comparan los ${N.modes} mecanismos`);
  check(await count(page, '#apr-panel .apr-fold-row') === N.notes, `hay ${N.notes} notas`);
  const noteIds = Object.keys(DEPENDENCE.notes || {});
  for (const id of noteIds.slice(1, 4)) await openFold(page, `dep:nota:${id}`);
  const noteTitle = (await page.locator(`#${domId(`dep:nota:${noteIds[1]}`)}-btn`).innerText()).trim();
  check(noteTitle.length > 5, 'las notas tienen título', noteTitle);
  if (!mobile) {
    const tops = await page.$$eval('#apr-dependencia-modos + .apr-sheet .apr-option', (els) => els.slice(0, 2).map((e) => [...e.querySelectorAll('.apr-facet.good')].map((f) => Math.round(f.getBoundingClientRect().top))[0]));
    check(tops.length === 2 && tops[0] === tops[1], 'las opciones lado a lado quedan alineadas faceta a faceta', tops.join(' / '));
  }
  await inspect(page, 'dependencia');
  await shot(page, `${name}-5-dependencia`);

  // 6 · Trayectorias y entregables
  await tab(page, 'trayectorias');
  check(await count(page, '#apr-panel .apr-fold-def') === N.traj + N.deliverables, `hay ${N.traj} conceptos de trayectorias y ${N.deliverables} entregables`);
  check(await count(page, '.apr-pyguide .apr-py-part') === 4, 'el script de Python se explica en cuatro partes');
  check(await count(page, '#apr-trayectorias-partes + .apr-sheet .apr-def') === N.pySections, `el script tiene ${N.pySections} partes`);
  check(await count(page, '#apr-trayectorias-limites + .apr-sheet .apr-def') === N.limits, `hay ${N.limits} límites`);
  check((await page.locator('#apr-trayectorias-limites h3').innerText()).trim() === 'Límites que conviene conocer', 'los límites van bajo su título');
  for (const key of ['trj:semilla', 'trj:error_mc', 'trj:embudo', 'ent:python', 'ent:csv']) await openFold(page, key);
  check(await count(page, `#${domId('trj:embudo')}-body .apr-formula`) === 1, 'un concepto con fórmula la enseña al abrirlo');
  await page.click('#apr-trayectorias-ir-limites');
  await settle(page, 800);
  check(await visibleInMain(page, '#apr-trayectorias-limites'), 'el índice de la sección salta a los límites');
  await inspect(page, 'trayectorias');
  await shot(page, `${name}-6-trayectorias`);

  // 7 · Glosario
  t0 = Date.now();
  await tab(page, 'glosario');
  ok(`abrir el glosario: ${Date.now() - t0} ms`);
  check(await count(page, '#apr-panel .apr-fold-def') === N.glossary, `el glosario por temas tiene ${N.glossary} términos`);
  check(await count(page, '#apr-panel .katex') === 0, 'plegado, el glosario no ha calculado ninguna fórmula');
  await openFold(page, 'glo:garch');
  check(await count(page, `#${domId('glo:garch')}-body .apr-formula .katex`) >= 1, 'al abrir un término aparecen su fórmula y su explicación');
  await openFold(page, 'glo:semivida');
  // «Relacionado» abre el término dentro del glosario
  const related = (GLOSSARY.garch.seeAlso || []).find((s) => GLOSSARY[s]);
  await page.click(`#${domId('glo:garch')}-rel-${related}`);
  await page.waitForSelector(`#${domId(`glo:${related}`)}-body`);
  await settle(page, 800);
  check(await selectedTab(page) === 'glosario' && await visibleInMain(page, `#${domId(`glo:${related}`)}`), `«Relacionado» abre «${GLOSSARY[related].term}» dentro del glosario`);
  check(await page.evaluate((id) => document.activeElement?.id === `${id}-btn`, domId(`glo:${related}`)), 'y le pasa el foco');
  check(await page.evaluate(() => !document.querySelector('.popover')), 'sin abrir la ventanita del glosario');
  await inspect(page, 'glosario por temas');
  await shot(page, `${name}-7-glosario-relacionado`, { whole: false });
  await shot(page, `${name}-7-glosario-temas`);
  // un enlace dentro del texto sí abre la ventanita
  await page.locator(`#${domId('glo:garch')}-body .term`).first().click();
  check(await count(page, '.popover') === 1, 'un término enlazado dentro de un texto abre su definición en la ventanita');
  await page.keyboard.press('Escape');
  // A–Z
  await page.click('#apr-glosario-az');
  await settle(page);
  check(await count(page, '#apr-panel .apr-fold-az') === N.glossary, `la vista A–Z tiene los ${N.glossary} términos`);
  check(await page.locator(`#${domId('glo:garch')}-btn`).getAttribute('aria-expanded') === 'true', 'lo abierto sigue abierto al cambiar de vista');
  await page.click('#apr-glosario-plegar');
  await settle(page);
  check(await count(page, '#apr-panel .apr-fold-body') === 0, 'plegar todo cierra los términos');
  await page.click('#apr-letra-ir-C');
  await settle(page, 700);
  await openFold(page, 'glo:copula');
  const rel2 = (GLOSSARY.copula.seeAlso || []).find((s) => GLOSSARY[s]);
  await page.click(`#${domId('glo:copula')}-rel-${rel2}`);
  await page.waitForSelector(`#${domId(`glo:${rel2}`)}-body`);
  await settle(page, 800);
  check(await visibleInMain(page, `#${domId(`glo:${rel2}`)}`), `en A–Z, «Relacionado» abre «${GLOSSARY[rel2].term}» en el sitio`);
  await inspect(page, 'glosario A–Z');
  await shot(page, `${name}-7-glosario-az`, { whole: false });
  await page.click('#apr-glosario-temas');
  await settle(page);
}

// ── Buscador ─────────────────────────────────────────────────────────────────

async function searching(page, name) {
  const kinds = new Set();
  const faqIndex = FAQ.findIndex((f) => /raíz del tiempo/i.test(f.q));
  const queries = [
    { q: 'garch', expect: ['glo:garch', 'opt:vol:garch', 'pre:garch'], first: 'glo:garch' },
    { q: 'copula', expect: ['glo:copula', 'dep:modo:gaussian', 'dep:modo:t'], first: 'glo:copula' },
    { q: 'semivida', expect: ['glo:semivida', 'par:halfLife', 'tst:ar1'], first: 'glo:semivida' },
    { q: 'raiz del tiempo', expect: [`faq:${faqIndex}`, 'glo:raiz_tiempo'], first: 'glo:raiz_tiempo' },
  ];
  for (const { q, expect, first } of queries) {
    await search(page, q);
    const groups = await page.$$eval('.apr-result-group', (els) => els.map((e) => e.id.replace('apr-res-grupo-', '')));
    const missing = [];
    for (const key of expect) if (await count(page, `#apr-res-${domId(key).slice(4)}`) === 0 && await count(page, `#apr-res-mas-${await kindOf(page, key)}`) === 0) missing.push(key);
    check(missing.length === 0, `«${q}» encuentra lo esperado (${groups.length} tipos de resultado)`, `faltan ${missing.join(', ')}`);
    const firstId = await page.locator('.apr-result-group .apr-fold').first().getAttribute('id');
    check(firstId === `apr-res-${domId(first).slice(4)}`, `«${q}»: el primer resultado es el término del glosario`, firstId);
    check(await count(page, '#apr-resultados mark') > 0, `«${q}»: las coincidencias van marcadas`);
    // un resultado de cada tipo se abre en el sitio
    for (const g of groups) {
      const fold = page.locator(`#apr-res-grupo-${g} .apr-fold`).first();
      const id = await fold.getAttribute('id');
      await page.click(`#${id}-btn`);
      await page.waitForSelector(`#${id}-body`);
      const len = (await page.locator(`#${id}-body`).innerText()).trim().length;
      if (len < 40) fail(`«${q}»: el resultado ${id} se abre vacío`);
      kinds.add(g);
    }
    ok(`«${q}»: se abre en el sitio un resultado de cada tipo (${groups.join(', ')})`);
    check(await count(page, '.apr-tabs') === 0, `«${q}»: los resultados sustituyen a las secciones`);
    await inspect(page, `búsqueda «${q}»`);
    await shot(page, `${name}-8-busqueda-${q.replace(/\s+/g, '-')}`);
  }
  const allKinds = ['glosario', 'decisiones', 'clasicos', 'parametros', 'contrastes', 'dependencia', 'trayectorias', 'entregables', 'faq'];
  check(allKinds.every((k) => kinds.has(k)), 'se ha abierto un resultado de cada tipo de contenido', `faltan ${allKinds.filter((k) => !kinds.has(k)).join(', ')}`);

  // la búsqueda no distingue tildes: «copula» marca «cópula»
  await search(page, 'copula');
  check(await page.$$eval('#apr-resultados mark', (els) => els.some((e) => /ó/.test(e.textContent))), '«copula», sin tilde, encuentra y marca «cópula»');
  // «Relacionado» desde un resultado lleva al glosario
  const resId = await openFold(page, 'glo:copula', 'apr-res-');
  const rel = (GLOSSARY.copula.seeAlso || []).find((s) => GLOSSARY[s]);
  await page.click(`#${resId}-body #${domId('glo:copula')}-rel-${rel}`);
  await page.waitForSelector(`#${domId(`glo:${rel}`)}-body`);
  await settle(page, 800);
  check(await selectedTab(page) === 'glosario' && (await page.inputValue('#apr-buscar')) === '' && await visibleInMain(page, `#${domId(`glo:${rel}`)}`),
    'desde un resultado, «Relacionado» abre el término en el glosario y cierra la búsqueda');

  // «Verlo en su sección» desde una pregunta frecuente
  await search(page, 'raiz del tiempo');
  const faqRes = await openFold(page, `faq:${faqIndex}`, 'apr-res-');
  await page.click(`#${faqRes}-ir`);
  await page.waitForSelector(`#${domId(`faq:${faqIndex}`)}-body`);
  await settle(page, 800);
  check(await selectedTab(page) === 'empezar' && await visibleInMain(page, `#${domId(`faq:${faqIndex}`)}`), '«Verlo en su sección» lleva a la pregunta, abierta');
  await shot(page, `${name}-8-de-resultado-a-seccion`, { whole: false });

  // sin resultados, y borrar
  await search(page, 'zzzxqy');
  check((await page.locator('#apr-resultados').innerText()).includes('Sin resultados'), 'una búsqueda sin resultados lo dice');
  await page.click('#apr-buscar-limpiar');
  await settle(page);
  check(await count(page, '#apr-resultados') === 0 && await count(page, '.apr-tabs') === 1, 'borrar la búsqueda devuelve las secciones');
  // tecleando deprisa solo cuenta la consulta final; Escape la borra
  await page.locator('#apr-buscar').pressSequentially('kupiec', { delay: 25 });
  await page.waitForFunction(() => document.querySelector('#apr-resultados')?.textContent.includes('«kupiec»'), null, { timeout: 5000 });
  check(await count(page, '#apr-res-tst-kupiec') === 1, 'tecleando, la búsqueda espera a que termines');
  await page.locator('#apr-buscar').press('Escape');
  await settle(page);
  check((await page.inputValue('#apr-buscar')) === '' && await count(page, '.apr-tabs') === 1, 'Escape borra la búsqueda');
  // los ejemplos rellenan el buscador
  await page.click('#apr-ejemplo-3');
  await page.waitForSelector('#apr-resultados');
  check((await page.inputValue('#apr-buscar')) === 'semivida', 'los ejemplos rellenan el buscador');
  await page.click('#apr-buscar-limpiar');
  await settle(page);
}

/** Grupo de resultados de una clave (para saber si el resultado puede estar tras «ver todos»). */
async function kindOf(page, key) {
  const p = String(key).split(':')[0];
  return ({ glo: 'glosario', blk: 'decisiones', opt: 'decisiones', cmp: 'decisiones', pre: 'clasicos', par: 'parametros', iid: 'parametros', tst: 'contrastes',
    dep: 'dependencia', trj: 'trayectorias', ent: 'entregables', py: 'entregables', pys: 'entregables', lim: 'entregables', faq: 'faq', tour: 'faq' })[p];
}

// ── Teclado, recorrido y estado ──────────────────────────────────────────────

async function keyboardAndTour(page, name, { mobile }) {
  await tab(page, 'empezar');
  await page.focus('#apr-tab-empezar');
  await page.keyboard.press('ArrowRight');
  await settle(page);
  check(await selectedTab(page) === 'decisiones' && await page.evaluate(() => document.activeElement?.id === 'apr-tab-decisiones'), 'las flechas mueven entre pestañas');
  await page.keyboard.press('End');
  await settle(page);
  check(await selectedTab(page) === 'glosario', 'Fin lleva a la última pestaña');
  await page.keyboard.press('Home');
  await settle(page);
  // foco visible al tabular
  await page.focus('#apr-buscar');
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => { const el = document.activeElement; return el ? getComputedStyle(el).boxShadow : 'none'; });
  check(ring && ring !== 'none', 'el foco se ve al tabular', ring);
  // con la barra de pestañas pegada arriba, cambiar de sección empieza por su principio
  await tab(page, 'contrastes');
  await page.evaluate(() => { const m = document.querySelector('.main'); m.scrollTo({ top: m.scrollHeight, behavior: 'instant' }); });
  await settle(page, 300);
  const stuck = await page.evaluate(() => Math.round(document.querySelector('.apr-tabs').getBoundingClientRect().top - document.querySelector('.main').getBoundingClientRect().top));
  check(stuck === 0, 'la barra de secciones se queda arriba al bajar', `a ${stuck} px`);
  await page.click('#apr-tab-dependencia');
  await settle(page, 400);
  check(await visibleInMain(page, '#apr-h-dependencia'), 'al cambiar de sección desde abajo se ve su principio');
  if (mobile) {
    const bar = await page.evaluate(() => { const b = document.querySelector('.apr-tabs .tabs'); return [b.scrollWidth, b.clientWidth, b.scrollLeft]; });
    check(bar[0] > bar[1] && bar[2] > 0, 'en el móvil la barra de secciones se desplaza y sigue a la pestaña elegida', bar.join(' / '));
  }
  // sin proyecto, las paradas del recorrido llevan a Inicio
  await tab(page, 'empezar');
  check(await count(page, '#apr-panel .notice') === 1, 'sin proyecto, el recorrido avisa de adónde llevan sus botones');
  await page.click('#apr-ir-datos');
  await settle(page, 400);
  check(await page.evaluate(() => window.__riesgoLab.getState().ui.route) === 'inicio', 'sin proyecto, «Ir a Datos» lleva a Inicio');
  await goto(page, 'aprender');
  check(await selectedTab(page) === 'empezar', 'al volver, Aprender empieza de nuevo');
}

// ── Todo abierto ─────────────────────────────────────────────────────────────

/** Abre todas las fichas de todas las secciones (los 132 términos incluidos) y revisa que nada se rompe ni se sale. */
async function everythingOpen(page) {
  const openAll = () => page.evaluate(() => {
    const closed = [...document.querySelectorAll('#apr-panel .apr-fold-btn[aria-expanded="false"]')];
    closed.forEach((b) => b.click());
    return closed.length;
  });
  let total = 0;
  for (const id of ['empezar', 'decisiones', 'clasicos', 'contrastes', 'dependencia', 'trayectorias', 'glosario']) {
    await tab(page, id);
    const t0 = Date.now();
    const n = await openAll();
    await page.waitForFunction(() => document.querySelectorAll('#apr-panel .apr-fold-btn[aria-expanded="false"]').length === 0, null, { timeout: 15000 });
    await settle(page, 300);
    total += n;
    const ms = Date.now() - t0;
    if (ms > 4000) fail(`abrir las ${n} fichas de «${id}» tarda ${ms} ms`);
    await inspect(page, `«${id}» con sus ${n} fichas abiertas (${ms} ms)`);
  }
  // el glosario entero abierto, también en A–Z
  await page.click('#apr-glosario-az');
  await settle(page, 600);
  await inspect(page, 'glosario A–Z con todo abierto');
  await page.click('#apr-glosario-plegar');
  await page.click('#apr-glosario-temas');
  await settle(page);
  ok(`se han abierto ${total} fichas`);
}

// ── Pasadas ──────────────────────────────────────────────────────────────────

async function run(cfg) {
  tag = cfg.tag;
  console.log(`\n${cfg.width}×${cfg.height} · ${cfg.theme === 'dark' ? 'oscuro' : 'claro'}`);
  const app = await openApp({ width: cfg.width, height: cfg.height, theme: cfg.theme });
  const { page } = app;
  const warnings = [];
  page.on('console', (m) => { if (m.type() === 'warning') warnings.push(m.text()); });
  const name = `aprender-${cfg.tag}`;
  const mobile = cfg.width < 600;
  try {
    check(await page.evaluate(() => window.__riesgoLab.getState().project === null), 'no hay proyecto abierto');
    await goto(page, 'aprender');
    check((await page.locator('.main h1').innerText()).trim() === 'Aprender', 'la pantalla se titula Aprender');
    check(await count(page, '.notebook') === 0, 'no lleva cuaderno al margen');
    check(await count(page, '#apr-buscar') === 1, 'el buscador está arriba');
    check(await count(page, '.apr-ia .aibox') === 1, 'el cajetín de Claude está junto al buscador');
    await sections(page, name, { mobile });
    await searching(page, name);
    if (cfg.theme === 'light') await everythingOpen(page);
    await keyboardAndTour(page, name, { mobile });
  } catch (err) {
    fail(`la prueba se interrumpió: ${err.stack || err}`);
    try { await shot(page, `${name}-fallo`); } catch { /* sin captura */ }
  }
  check(app.errors.length === 0, 'sin errores en la consola', [...new Set(app.errors)].slice(0, 5).join(' | '));
  check(warnings.length === 0, 'sin avisos en la consola (KaTeX incluido)', [...new Set(warnings)].slice(0, 5).join(' | '));
  await app.close();
}

/** Con un `window.claude` simulado: el cajetín pregunta, responde y cada ficha ofrece preguntar. */
async function runWithClaude(width, height) {
  tag = `claude-${width}`;
  console.log(`\nCon Claude simulado · ${width}×${height}`);
  const { chromium } = createRequire(import.meta.url)('playwright');
  const { server, url } = await startServer();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`excepción: ${e.message}`));
  await page.addInitScript(() => {
    window.__asked = [];
    const sample = async (input, opts) => {
      window.__asked.push(input);
      const text = 'Un GARCH dice que la varianza de hoy combina tres piezas: $\\sigma_t^2 = \\omega + \\alpha\\,\\varepsilon_{t-1}^2 + \\beta\\,\\sigma_{t-1}^2$.\n\n- **Reacción**: $\\alpha$.\n- **Memoria**: $\\beta$.\n\nEn el gas, tras un día de fuerte subida la [[volatilidad]] sigue alta unos días.';
      if (opts && opts.onText) opts.onText({ text });
      return { text };
    };
    window.claude = { use: async (what) => (what === 'sample' ? sample : null) };
  });
  const name = `aprender-claude-${width}`;
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__riesgoLab && window.__riesgoLab.getState().ready, null, { timeout: 30000 });
    await goto(page, 'aprender');
    await page.waitForFunction(() => window.__riesgoLab.getState().caps.claude === true, null, { timeout: 5000 });
    if (width < 600) {
      check(await page.locator('#ia-aprender').isHidden(), 'en el móvil el cajetín llega plegado');
      await page.click('#apr-ia-abrir');
    }
    check(await page.locator('#ia-aprender').isVisible(), 'el cajetín «Pregúntale a Claude» está a mano');
    check(await count(page, '.apr-ia .aibox .chip') === 3, 'ofrece tres preguntas ya escritas');
    await shot(page, `${name}-1-cajetin`, { whole: false });
    await page.locator('.apr-ia .aibox .chip').first().click();
    await page.waitForSelector('.apr-ia .aibox-answer .katex', { timeout: 5000 });
    const sent = await page.evaluate(() => JSON.stringify(window.__asked[0]));
    check(/GARCH/.test(sent) && /Aprender/.test(sent), 'la pregunta sale con el contexto de la biblioteca');
    check(await count(page, '.apr-ia .aibox-answer .term') >= 1, 'la respuesta se pinta con fórmulas y enlaces al glosario');
    await inspect(page, 'cajetín con respuesta');
    await shot(page, `${name}-2-respuesta`, { whole: false });
    // cada ficha abierta ofrece preguntar por ella
    await tab(page, 'contrastes');
    await openFold(page, 'tst:kupiec');
    const ask = page.locator(`#${domId('tst:kupiec')}-body .btn-claude`);
    check(await ask.count() === 1, 'una ficha abierta ofrece preguntar a Claude por ella');
    await ask.click();
    await page.waitForSelector('.drawer', { timeout: 5000 });
    await page.waitForFunction(() => window.__asked.length >= 2, null, { timeout: 5000 });
    check(/Kupiec/.test(await page.evaluate(() => JSON.stringify(window.__asked[1]))), 'y abre el asistente con la pregunta sobre esa ficha');
    await shot(page, `${name}-3-ficha-pregunta`, { whole: false });
  } catch (err) {
    fail(`la prueba se interrumpió: ${err.stack || err}`);
  }
  check(errors.length === 0, 'sin errores ni avisos en la consola', [...new Set(errors)].slice(0, 5).join(' | '));
  await browser.close();
  await new Promise((r) => server.close(r));
}

/** Con el proyecto de ejemplo abierto: la biblioteca es la misma y el recorrido lleva a cada pantalla. */
async function runWithProject() {
  tag = 'con-proyecto';
  console.log('\nCon el proyecto de ejemplo abierto · 1280×900');
  const app = await openApp({ example: true });
  const { page } = app;
  try {
    await goto(page, 'aprender');
    check((await page.locator('.main h1').innerText()).trim() === 'Aprender', 'Aprender se abre con un proyecto abierto');
    check(await count(page, '#apr-panel .notice') === 0, 'con proyecto no hay aviso en el recorrido');
    await tab(page, 'glosario');
    await openFold(page, 'glo:garch');
    await inspect(page, 'con proyecto');
    await shot(page, 'aprender-con-proyecto', { whole: false });
    await tab(page, 'empezar');
    await page.click('#apr-ir-modelos');
    await settle(page, 500);
    check(await page.evaluate(() => window.__riesgoLab.getState().ui.route) === 'modelos', 'con proyecto, «Ir a Modelos» lleva a Modelos');
  } catch (err) {
    fail(`la prueba se interrumpió: ${err.stack || err}`);
  }
  check(app.errors.length === 0, 'sin errores en la consola', [...new Set(app.errors)].slice(0, 5).join(' | '));
  await app.close();
}

const todo = CONFIGS.filter((c) => !only || c.tag === only);
if (only && !todo.length && !['claude', 'proyecto'].includes(only)) {
  console.error(`No hay ninguna combinación «${only}». Valen: ${CONFIGS.map((c) => c.tag).join(', ')}, claude, proyecto.`);
  process.exit(2);
}
for (const cfg of todo) await run(cfg);
if (!only || only === 'claude') { await runWithClaude(1280, 900); await runWithClaude(390, 844); }
if ((!only && !quick) || only === 'proyecto') await runWithProject();

if (problems.length) {
  console.error(`\n${problems.length} problema(s):`);
  for (const p of problems) console.error(` - ${p}`);
  process.exit(1);
}
console.log('\nTodo correcto. Capturas en tests/.tmp/aprender-*.png');
