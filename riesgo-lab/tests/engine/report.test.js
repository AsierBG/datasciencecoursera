// Informe metodológico (engine/report.js): modelo de documento, Markdown y HTML.
//
//   node --test tests/engine/report.test.js
//
// Los proyectos de prueba (tests/fixtures/report/fixtures.js) están hechos a mano a partir
// del contrato. La última parte construye además un informe real con el motor completo a
// partir de app/data/futuros_sinteticos.csv y lo deja en tests/.tmp/informe.html / .md
// (con capturas de Chromium en tests/.tmp/informe-*.png si Playwright está disponible).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import katex from 'katex';

import { buildReport, inlineTokens, renderHtml, renderMarkdown } from '../../app/src/engine/report.js';
import { int, num } from '../../app/src/ui/fmt.js';
import { bareProject, futuresProject, parametricProject, spotProject } from '../fixtures/report/fixtures.js';

const TMP = fileURLToPath(new URL('../.tmp/', import.meta.url));
const SECTION_IDS = ['resumen', 'datos', 'enfoque', 'variables', 'dependencia', 'generacion', 'limitaciones', 'reproducibilidad', 'decisiones'];
const BLOCK_TYPES = ['heading', 'p', 'list', 'kv', 'table', 'math', 'note', 'figure'];
const FIXTURES = { futuros: futuresProject, spot: spotProject, parametrico: parametricProject, vacio: bareProject };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** KaTeX estricto: cualquier TeX que no compile hace fallar la prueba. */
function strictMath(seen) {
  return (tex, block) => {
    if (seen) seen.push({ tex, block });
    return katex.renderToString(tex, { displayMode: !!block, output: 'mathml', throwOnError: true, strict: 'error' });
  };
}

function build(input, opts = {}) {
  const model = buildReport(input, { strict: true });   // en las pruebas, un fallo al componer una sección es un error
  const seen = [];
  const figures = opts.figures || {};
  return { model, md: renderMarkdown(model), html: renderHtml(model, { figures, mathToHtml: strictMath(seen) }), plainHtml: renderHtml(model), seen };
}

const stripData = (html) => html.replace(/src="data:[^"]*"/g, 'src=""');

function assertNoGarbage(text, label) {
  for (const bad of ['undefined', 'NaN', '[object Object]', 'null', 'Infinity', 'error interno']) {
    const i = text.indexOf(bad);
    assert.equal(i, -1, `${label}: aparece «${bad}» en …${text.slice(Math.max(0, i - 80), i + 60)}…`);
  }
}

// ── Analizador estricto de HTML ───────────────────────────────────────────────

const VOID = new Set(['meta', 'img', 'br', 'hr', 'link', 'input', 'col', 'area', 'base', 'embed', 'source', 'track', 'wbr']);

/** Comprueba que el documento está bien formado (etiquetas equilibradas, atributos entrecomillados, entidades válidas). */
function parseHtml(html) {
  assert.match(html, /^<!DOCTYPE html>\n<html lang="es">/);
  const stack = [];
  const ids = [];
  const hrefs = [];
  const counts = {};
  let i = html.indexOf('>') + 1;
  const checkText = (text, at) => {
    assert.ok(!text.includes('>'), `«>» sin escapar cerca de ${at}: ${text.slice(0, 80)}`);
    const bad = text.replace(/&(?:[a-zA-Z][a-zA-Z0-9]*|#[0-9]+|#x[0-9a-fA-F]+);/g, '').indexOf('&');
    assert.equal(bad, -1, `«&» sin escapar cerca de ${at}: ${text.slice(0, 80)}`);
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { checkText(html.slice(i), i); break; }
    checkText(html.slice(i, lt), i);
    if (html.startsWith('</', lt)) {
      const gt = html.indexOf('>', lt);
      const name = html.slice(lt + 2, gt);
      assert.match(name, /^[a-zA-Z][a-zA-Z0-9-]*$/, `etiqueta de cierre rara: ${name}`);
      assert.equal(stack.pop(), name, `cierre inesperado </${name}> en ${lt}: …${html.slice(Math.max(0, lt - 120), lt + 20)}`);
      i = gt + 1;
      continue;
    }
    const m = /^<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*(?:="[^"<]*"|='[^'<]*')?)*)\s*(\/?)>/.exec(html.slice(lt, lt + 200000));
    assert.ok(m, `etiqueta mal formada en ${lt}: ${html.slice(lt, lt + 120)}`);
    const [whole, name, attrs, selfClose] = m;
    counts[name] = (counts[name] || 0) + 1;
    const seenAttrs = new Set();
    for (const a of attrs.matchAll(/\s+([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)"|='([^']*)')?/g)) {
      assert.ok(!seenAttrs.has(a[1]), `atributo repetido ${a[1]} en <${name}>`);
      seenAttrs.add(a[1]);
      const value = a[2] ?? a[3] ?? '';
      if (!value.startsWith('data:')) checkText(value, lt);
      if (a[1] === 'id') ids.push(value);
      if (a[1] === 'href') hrefs.push(value);
    }
    i = lt + whole.length;
    if (name === 'style') {
      const end = html.indexOf('</style>', i);
      assert.ok(end > 0, 'style sin cerrar');
      i = end + '</style>'.length;
      continue;
    }
    if (!selfClose && !VOID.has(name)) stack.push(name);
  }
  assert.deepEqual(stack, [], 'quedan etiquetas sin cerrar');
  assert.equal(new Set(ids).size, ids.length, 'hay ids repetidos');
  for (const h of hrefs) {
    assert.ok(h.startsWith('#'), `enlace no interno: ${h}`);
    assert.ok(ids.includes(h.slice(1)), `el enlace ${h} no apunta a ningún id`);
  }
  return { ids, hrefs, counts };
}

function assertSelfContained(html) {
  const h = stripData(html);
  assert.doesNotMatch(h, /https?:/i, 'hay una URL en el documento');
  assert.doesNotMatch(h, /(?:src|href|action|poster|data)\s*=\s*["']?\s*(?!#|"|')[a-z/.]/i, 'hay un recurso enlazado');
  assert.doesNotMatch(h, /<(script|link|iframe|object|embed|form|base)\b/i, 'hay una etiqueta que carga o ejecuta contenido');
  assert.doesNotMatch(h, /@import|url\(|\son[a-z]+\s*=|javascript:/i, 'hay CSS o atributos que cargan o ejecutan contenido');
  assert.equal((html.match(/<style>/g) || []).length, 1);
}

const sectionOf = (model, id) => model.sections.find((s) => s.id === id);
const textOf = (blocks) => JSON.stringify(blocks);

// ── Estructura ────────────────────────────────────────────────────────────────

for (const [name, make] of Object.entries(FIXTURES)) {
  test(`${name}: nueve secciones con contenido, en Markdown y en HTML`, () => {
    const input = make();
    const { model, md, html, plainHtml } = build(input);
    assert.equal(model.title, 'Informe metodológico');
    assert.equal(typeof model.subtitle, 'string');
    assert.equal(model.generatedAt, input.generatedAt);
    assert.equal(model.project.name, input.project.name);
    assert.deepEqual(model.sections.map((s) => s.id), SECTION_IDS);
    model.sections.forEach((s, i) => {
      assert.equal(s.number, i + 1);
      assert.ok(s.title.length > 3);
      assert.ok(s.blocks.length > 0, `sección ${s.id} vacía`);
      for (const b of s.blocks) {
        assert.ok(BLOCK_TYPES.includes(b.type), `tipo de bloque desconocido: ${b.type}`);
        if (b.type === 'heading') assert.ok(b.level === 3 || b.level === 4);
        if (b.type === 'p' || b.type === 'note' || b.type === 'heading') assert.ok(b.text.trim().length > 0);
        if (b.type === 'note') assert.ok(b.tone === 'info' || b.tone === 'warn');
        if (b.type === 'list' || b.type === 'kv') assert.ok(b.items.length > 0);
        if (b.type === 'kv') for (const it of b.items) { assert.equal(it.length, 2); assert.ok(it[0] && it[1]); }
        if (b.type === 'table') {
          assert.ok(b.rows.length > 0 && b.columns.length > 0);
          for (const r of b.rows) { assert.equal(r.length, b.columns.length); for (const c of r) assert.equal(typeof c, 'string'); }
          for (const c of b.columns) assert.ok(c.align === 'left' || c.align === 'right');
        }
        if (b.type === 'math') assert.ok(b.tex.length > 0);
        if (b.type === 'figure') assert.ok(b.id && b.caption);
      }
      assert.ok(md.includes(`## ${s.number}. ${s.title}`), `falta la sección ${s.id} en Markdown`);
      assert.ok(html.includes(`<section id="sec-${s.id}">`), `falta la sección ${s.id} en HTML`);
    });
    for (const [label, text] of [['md', md], ['html', html], ['html sin KaTeX', plainHtml]]) assertNoGarbage(text, `${name}/${label}`);
    // El modelo es JSON puro (se puede guardar o enviar a otro hilo).
    assert.deepEqual(JSON.parse(JSON.stringify(model)), model);
  });

  test(`${name}: HTML bien formado, autónomo y con índice`, () => {
    const { model, html, plainHtml } = build(make());
    for (const doc of [html, plainHtml]) {
      const { ids, hrefs, counts } = parseHtml(doc);
      assertSelfContained(doc);
      assert.match(doc, /<meta charset="utf-8">/);
      assert.match(doc, /<title>[^<]+<\/title>/);
      assert.match(doc, /@page\s*\{\s*size:\s*A4/);
      assert.equal(counts.h1, 1);
      assert.equal(counts.section, 9);
      for (const s of model.sections) {
        assert.ok(ids.includes(`sec-${s.id}`));
        assert.ok(hrefs.includes(`#sec-${s.id}`), `el índice no enlaza la sección ${s.id}`);
      }
    }
    // Sin mathToHtml las fórmulas van como <code> con el TeX.
    assert.ok(plainHtml.includes('<code class="tex">'));
    assert.ok(!plainHtml.includes('<math'));
    assert.ok(html.includes('<math'));
  });
}

test('la cabecera lleva título, proyecto, fecha y la petición N × H × V', () => {
  const { model, html, md } = build(futuresProject());
  assert.equal(model.request.nPaths, 1000);
  assert.equal(model.request.nSteps, 90);
  assert.equal(model.request.nVars, 3);
  assert.equal(model.request.generated, true);
  const head = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  assert.match(head, /<h1>Informe metodológico<\/h1>/);
  assert.match(head, /Cartera 2027/);
  assert.match(head, /22 dic 2026 18:30 \(UTC\)/);
  assert.match(head, /1\.000 trayectorias × 90 puntos × 3 variables/);
  assert.match(md, /\*\*Petición:\*\* 1\.000 trayectorias × 90 puntos × 3 variables/);
  // Hora local si se indica el desfase.
  const local = buildReport({ ...futuresProject(), utcOffsetMinutes: 60 });
  assert.equal(local.generatedAtLabel, '22 dic 2026 19:30 (UTC+1)');
});

// ── Contenido ─────────────────────────────────────────────────────────────────

test('resumen: qué se ha generado', () => {
  const { model } = build(futuresProject());
  const kv = sectionOf(model, 'resumen').blocks.find((b) => b.type === 'kv');
  const get = (label) => (kv.items.find((it) => it[0] === label) || [])[1];
  assert.equal(get('Trayectorias'), '1.000');
  assert.match(get('Puntos por trayectoria'), /^90 sesiones; frecuencia diaria/);
  assert.equal(get('Semilla'), '20260101');
  assert.match(get('Periodo simulado'), /^Del 24 dic 2026 al 28 abr 2027/);
  assert.match(get('Inicio'), /último dato histórico \(23 dic 2026\)/);
  assert.match(get('Dependencia entre variables'), /Cópula t con 6 grados de libertad/);
  assert.match(get('Variables'), /^3: .*\(PWR, €\/MWh\); .*\(GAS, €\/MWh\); .*\(CO2, €\/t\)$/);
  assert.match(get('Modelo de PWR'), /GJR-GARCH/);
  assert.match(get('Modelo de GAS'), /GARCH\(1,1\)/);
  assert.equal(get('Valores generados').split(' ')[0], '270.000');
});

test('resumen ejecutivo: va primero y se avisa de que lo redactó Claude', () => {
  const input = { ...futuresProject(), executiveSummary: '## Lo esencial\n\nSe han generado **1.000 trayectorias** de tres futuros.\n\n- El modelo es GARCH con colas t.\n- La dependencia es una cópula t.' };
  const { model, md, html } = build(input);
  const blocks = sectionOf(model, 'resumen').blocks;
  assert.deepEqual(blocks[0], { type: 'heading', level: 3, text: 'Resumen ejecutivo' });
  assert.equal(blocks[1].text, '**Lo esencial**');
  assert.match(blocks[2].text, /^Se han generado \*\*1\.000 trayectorias\*\*/);
  assert.deepEqual(blocks[3], { type: 'list', items: ['El modelo es GARCH con colas t.', 'La dependencia es una cópula t.'] });
  assert.equal(blocks[4].type, 'note');
  assert.match(blocks[4].text, /con la ayuda de Claude/);
  assert.match(html, /<strong>1\.000 trayectorias<\/strong>/);
  assert.match(md, /### Resumen ejecutivo/);
  // Sin resumen ejecutivo no hay aviso.
  assert.doesNotMatch(build(futuresProject()).md, /Claude a partir del contenido/);
});

test('sin trayectorias generadas se dice y se describe la petición prevista', () => {
  const { model, md } = build(spotProject());
  assert.equal(model.request.generated, false);
  assert.match(model.request.label, /5\.000 trayectorias × 4\.800 puntos × 1 variable \(petición prevista/);
  const first = sectionOf(model, 'resumen').blocks.find((b) => b.type === 'note');
  assert.equal(first.tone, 'warn');
  assert.match(first.text, /no se han generado trayectorias/);
  assert.match(md, /\*\*Trayectorias previstas:\*\* 5\.000/);
  assert.match(md, /\*\*Periodo previsto:\*\* Del 05 nov 2026 00:00 al 23 may 2027 23:00/);
  assert.ok(!sectionOf(model, 'variables').blocks.some((b) => b.type === 'figure'));
  assert.ok(!md.includes('Comprobaciones automáticas'));
});

test('datos de partida: una fila por variable, calidad solo de lo que no es cero', () => {
  const { model } = build(spotProject());
  const blocks = sectionOf(model, 'datos').blocks;
  const tables = blocks.filter((b) => b.type === 'table');
  assert.deepEqual(tables[0].rows[0].slice(0, 4), ['Spot España', 'SPOT', '€/MWh', 'Histórico']);
  assert.match(tables[0].rows[0][4], /spot_es_horario\.csv, hoja «Hoja 1», columna «Precio»/);
  assert.deepEqual(tables[1].rows[0].slice(0, 5), ['SPOT', '9.600', '01 oct 2025 00:00', '04 nov 2026 23:00', 'Horaria']);
  const quality = blocks.find((b) => b.type === 'list').items[0];
  for (const re of [/3 valores no numéricos/, /2 instantes duplicados/, /1 hueco respecto a su frecuencia \(4 pasos sin dato\)/, /1 valor igual a cero/, /1 valor negativo/, /1 racha/]) assert.match(quality, re);
  assert.doesNotMatch(quality, /atípica/);
  assert.match(textOf(blocks), /se ha remuestreado/);

  const par = sectionOf(build(parametricProject()).model, 'datos').blocks;
  assert.match(textOf(par), /se han definido por parámetros, sin histórico/);
  assert.match(textOf(par), /son deterministas/);
  assert.deepEqual(par.find((b) => b.type === 'table').rows.map((r) => r[3]), ['Por parámetros', 'Por parámetros', 'Determinista', 'Determinista', 'Por parámetros']);
});

test('enfoque: las ecuaciones de la familia y solo las volatilidades usadas', () => {
  const tex = (input) => sectionOf(build(input).model, 'enfoque').blocks.filter((b) => b.type === 'math').map((b) => b.tex).join('\n');
  const fut = tex(futuresProject());
  assert.ok(fut.includes('x_t = s(\\tau_t) + u_t'));
  assert.ok(fut.includes('u_t = c + \\phi\\,u_{t-1} + \\varepsilon_t'));
  assert.ok(fut.includes('\\varepsilon_t = \\sigma_t\\,z_t + J_t'));
  assert.ok(fut.includes('\\omega + \\alpha\\,\\varepsilon_{t-1}^2 + \\beta\\,\\sigma_{t-1}^2'), 'falta GARCH');
  assert.ok(fut.includes('\\gamma\\,\\mathbf{1}'), 'falta GJR');
  assert.ok(!fut.includes('\\ln\\sigma_t^2'), 'sobra EGARCH');
  assert.ok(!fut.includes('\\sigma_t = \\sigma'), 'sobra la constante');
  assert.ok(!fut.includes('Poisson'));
  const spot = tex(spotProject());
  assert.ok(spot.includes('\\sigma_t = \\sigma'));
  assert.ok(spot.includes('\\operatorname{Poisson}(\\lambda_J)'));
  assert.ok(!spot.includes('\\omega'));
  // La restricción de los saltos se enuncia completa: volatilidad constante e innovaciones normales.
  assert.match(textOf(sectionOf(build(spotProject()).model, 'enfoque').blocks), /solo combina los saltos con volatilidad constante e innovaciones ordinarias normales/);
});

test('variables: diagnóstico, decisiones, modelo calibrado, validación y senda central', () => {
  const { model, md } = build(futuresProject());
  const blocks = sectionOf(model, 'variables').blocks;
  const h3 = blocks.filter((b) => b.type === 'heading' && b.level === 3).map((b) => b.text);
  assert.deepEqual(h3, ['4.1 Electricidad Cal-27 <script>alert("x")</script> & Cía (PWR)', '4.2 Gas TTF Cal-27 (GAS)', '4.3 CO2 EUA Dic-27 (CO2)']);
  const start = blocks.findIndex((b) => b.type === 'heading' && b.text.startsWith('4.2'));
  const end = blocks.findIndex((b) => b.type === 'heading' && b.text.startsWith('4.3'));
  const gas = blocks.slice(start, end);
  assert.deepEqual(gas.filter((b) => b.type === 'heading' && b.level === 4).map((b) => b.text), ['Diagnóstico', 'Decisiones', 'Modelo calibrado', 'Validación', 'Senda central']);

  const diag = gas.find((b) => b.type === 'table' && b.caption.startsWith('Diagnóstico de Gas'));
  const row = (re) => diag.rows.find((r) => re.test(r[0]));
  assert.deepEqual(row(/^Dickey-Fuller/).slice(1, 3), ['−1,61', '0,478']);
  assert.match(row(/^Dickey-Fuller/)[3], /^No se rechaza/);
  assert.equal(row(/^KPSS/)[2], '< 0,01');
  assert.match(row(/^KPSS/)[3], /^Se rechaza/);
  assert.match(row(/Lectura conjunta/)[3], /no estacionaria/);
  assert.match(row(/Coeficiente AR\(1\) del logaritmo/)[3], /216 sesiones/);
  assert.match(row(/al cuadrado/)[3], /^Se rechaza/);
  for (const re of [/^ARCH-LM/, /^Jarque-Bera/, /Exceso de curtosis/, /^Asimetría/, /Grados de libertad de la t/, /Variaciones extremas/, /día de la semana/]) assert.ok(row(re), `falta la fila ${re}`);

  const params = gas.find((b) => b.type === 'table' && b.caption.startsWith('Parámetros estimados'));
  assert.deepEqual(params.columns.map((c) => c.label), ['Símbolo', 'Parámetro', 'Estimación', 'Error estándar', 'Lectura']);
  assert.deepEqual(params.rows.map((r) => r[0]), ['c', 'ω', 'α', 'β', 'ν']);
  assert.deepEqual(params.rows.find((r) => r[0] === 'α').slice(2, 4), ['0,071', '0,018']);
  assert.match(params.rows.find((r) => r[0] === 'β')[4], /persistencia es 0,983/);
  const tex = gas.find((b) => b.type === 'math' && b.tex.includes('aligned')).tex;
  assert.ok(tex.includes('\\ln y_t &= u_t') && tex.includes('u_t &= u_{t-1} + c') && tex.includes('t_{\\nu}') && tex.includes('\\sigma_t^2 &= \\omega'));
  const derived = textOf(gas.filter((b) => b.type === 'kv'));
  for (const re of [/Volatilidad de largo plazo \(anualizada\)","24,7 %/, /primer paso simulado \(anualizada\)","36,2 %/, /Persistencia","0,9830/, /Log-verosimilitud/, /"AIC[^"]*","3\.756,80"/, /Convergencia","Correcta/]) assert.match(derived, re);
  assert.ok(gas.some((b) => b.type === 'table' && b.caption.startsWith('Diagnóstico de los residuos')));
  assert.ok(gas.some((b) => b.type === 'p' && /No se ha realizado validación fuera de muestra/.test(b.text)));
  assert.ok(gas.some((b) => b.type === 'table' && b.caption.startsWith('Distribución simulada')));
  const fig = gas.find((b) => b.type === 'figure');
  assert.equal(fig.id, 'fan:v_gas');
  assert.match(fig.caption, /50 %, el 90 % y el 98 %/);

  // El backtest de PWR: tabla de cobertura, veredicto y notas.
  assert.match(md, /Cobertura de los intervalos simulados de .* a 10 sesiones/);
  assert.match(md, /\| 90 % \| 87,5 % \| 5 de 40 \| 0,610 \| Compatible con la cobertura nominal\. \|/);
  assert.match(md, /Resultado de la validación: Los intervalos simulados aciertan/);
  assert.match(md, /Los orígenes están más juntos que el horizonte/);
});

test('decisión cambiada por el usuario: propuesta del consejero, lo elegido y la justificación', () => {
  const { model, html } = build(futuresProject());
  const text = sectionOf(model, 'variables').blocks.filter((b) => b.type === 'p').map((b) => b.text);
  const i = text.findIndex((t) => t.startsWith('**Volatilidad: GJR-GARCH.**'));
  assert.ok(i > 0);
  assert.equal(text[i + 1], 'El consejero proponía «GARCH(1,1)»; se ha optado por «GJR-GARCH».');
  assert.match(text[i + 2], /^Justificación registrada por el usuario: «Las subidas agitan más el mercado <b>ibérico<\/b> & el regulador/);
  assert.match(text[i + 3], /^Evidencia que sustentaba la propuesta del consejero \(motivo: «La volatilidad viene en rachas/);
  assert.match(text[i + 4], /^Decisión registrada el 20 dic 2026 por el usuario: «En energía las subidas agitan más que las bajadas»\.$/);
  // Los demás bloques coinciden con el consejero y citan su evidencia.
  assert.equal(text.filter((t) => t.startsWith('Coincide con la propuesta del consejero')).length, 6 + 7 + 7);
  assert.ok(text.some((t) => /el usuario adoptó la propuesta completa del consejero/.test(t)));
  assert.match(html, /<li>ARCH-LM \(H0: sin efectos ARCH\), p-valor: &lt; 0,001<\/li>/);

  // El backtest con ventanas solapadas da las pruebas independientes equivalentes.
  assert.match(build(futuresProject()).md, /Pruebas independientes equivalentes \(las ventanas se solapan\):\*\* 39 de 40/);

  // Sustitución automática: la propuesta no calibró y la aplicación adoptó otra.
  const fb = futuresProject();
  Object.assign(fb.project.variables[1].model, { vol: 'const', dist: 'normal' });
  fb.project.variables[1].advice.fallback = { from: 'GARCH(1,1) con colas t de Student', to: 'Browniano geométrico (GBM)', reason: 'La persistencia ha quedado en su cota superior.' };
  const fbMd = build(fb).md;
  assert.match(fbMd, /La propuesta inicial \(«GARCH\(1,1\) con colas t de Student»\) no se pudo calibrar con garantías: «La persistencia ha quedado en su cota superior»\. En su lugar se adoptó «Browniano geométrico \(GBM\)»/);
  assert.equal((fbMd.match(/El cambio procede de la sustitución de la propuesta inicial/g) || []).length, 2);
  assert.match(fbMd, /El consejero proponía «t de Student»; se ha optado por «Normal»\./);

  // Sin nota, se dice que no hay justificación.
  const input = futuresProject();
  input.project.variables[0].notes = {};
  assert.match(build(input).md, /No se ha registrado ninguna justificación para apartarse de la propuesta\./);
});

test('spot con estacionalidad y saltos: ecuaciones, parámetros de saltos y perfil estacional', () => {
  const { model, md } = build(spotProject());
  const blocks = sectionOf(model, 'variables').blocks;
  const tex = blocks.find((b) => b.type === 'math' && b.tex.includes('aligned')).tex;
  assert.ok(tex.includes('y_t &= s(\\tau_t) + u_t') && tex.includes('c + \\phi\\,u_{t-1}') && tex.includes('\\sigma\\,z_t + J_t') && tex.includes('Poisson'));
  const params = blocks.find((b) => b.type === 'table' && b.caption.startsWith('Parámetros estimados'));
  assert.deepEqual(params.rows.map((r) => r[0]), ['c', 'ϕ', 'σ', 'λ_J', 'μ_J', 'σ_J']);
  assert.match(params.rows[0][4], /θ = \(c \+ λ_J·μ_J\)\/\(1 − ϕ\) = /);
  assert.equal(params.rows[5][3], 'en la cota');
  assert.match(params.rows[1][4], /semivida de un shock es de 9,7 horas/);
  assert.match(md, /Saltos por año:\*\* 36/);
  assert.match(md, /Nivel de largo plazo:\*\* 64,23 €\/MWh/);
  assert.match(md, /Efecto del día de la semana en SPOT/);
  assert.match(md, /\| \+2,1 \| \+2,4 \| \+2,2 \| \+1,9 \| \+1,2 \| −3,8 \| −6,0 \|/);
  assert.match(md, /Perfil horario \(todos los días, 24 franjas\)/);
  assert.match(md, /> \*\*Aviso\.\*\* Mensaje de la estimación: σ\\_J ha quedado en su cota inferior/);
  assert.match(md, /Queda autocorrelación en los residuos/);
  assert.match(md, /\| ARCH-LM de Engle sobre las innovaciones de un AR\(1\)\. H0: sin efectos ARCH \| — \| — \| No se ha podido calcular\. \|/);
  assert.match(md, /m_k = s\(\\tau_k\) \+ \\theta/);
  assert.match(md, /Solo Spot España \(SPOT\) recibe un shock aleatorio/);
  // El diagnóstico se lee sobre la serie sin el patrón estacional y en la escala del modelo.
  assert.match(md, /patrón de calendario significativo \(hora del día y día de la semana\)[^\n]*se han calculado sobre la serie una vez descontado/);
  assert.match(md, /\| Razón de varianzas de Lo-MacKinlay \(q = 2\) sobre la serie en niveles\. H0: paseo aleatorio \| 0,42 \| \\< 0,001 \| Se rechaza/);
  assert.match(md, /\| Ljung-Box sobre las innovaciones de un AR\(1\) al cuadrado hasta el retardo 10\./);
  assert.match(md, /ARCH-LM de Engle sobre las innovaciones de un AR\(1\)\. H0/);
  assert.match(md, /\| Variaciones extremas detectadas \(a más de 3,5 desviaciones\) \| 41 \| \\< 0,001 \| Bajo normalidad se esperarían 4,4\. Frecuencia: 37,4 al año\. Explican el 31 % de la variación total\. Se comportan como saltos/);
  assert.match(md, /Lectura conjunta de ADF y KPSS \|   \|   \| Ambos contrastes apuntan a una serie estacionaria/);
});

test('variables sin histórico: distribución, determinista y modelo manual como juicio experto', () => {
  const { model, md } = build(parametricProject());
  assert.match(md, /se sortea de una distribución \*\*normal\*\* en cada paso/);
  assert.match(md, /se sortea de una distribución \*\*triangular\*\* una vez por trayectoria/);
  assert.match(md, /\| Valor más probable \| 95 \|/);
  assert.match(md, /\*\*Media teórica:\*\* 101,7 \\\$\/t/);
  assert.match(md, /son hipótesis del usuario \(juicio experto\)/);
  assert.match(md, /La variable es determinista: sigue los 2 puntos indicados/);
  assert.match(md, /determinista y constante: vale 1,5/);
  assert.match(md, /Parámetros de Gas mensual \(hipótesis\) \(GASM\), fijados por el usuario/);
  assert.match(md, /\| ϕ \| Coeficiente autorregresivo \| 0,9 \| fijado \|/);
  assert.match(md, /Curva de anclaje de Gas mensual/);
  assert.match(md, /m_k = \\ln F\(\\tau_k\)/);
  assert.match(md, /4\.000 trayectorias piloto/);
  assert.match(md, /Justificación registrada por el usuario: «Curva forward del broker a 20\/12\/2026»\./);
  // Solo las variables aleatorias llevan abanico; las deterministas no.
  assert.deepEqual(sectionOf(model, 'variables').blocks.filter((b) => b.type === 'figure').map((b) => b.id), ['fan:v_dem', 'fan:v_cost', 'fan:v_gasm']);
  // Dependencia: solo las variables con shock por paso; matriz fijada a mano y reparada.
  const dep = sectionOf(model, 'dependencia').blocks;
  const matrix = dep.find((b) => b.type === 'table');
  assert.deepEqual(matrix.columns.map((c) => c.label), ['', 'DEM', 'GASM']);
  assert.deepEqual(matrix.rows, [['DEM', '1,00', '−0,30'], ['GASM', '−0,30', '1,00']]);
  assert.match(textOf(dep), /introducidas a mano por el usuario/);
  assert.match(textOf(dep), /no era semidefinida positiva/);
  assert.match(textOf(dep), /quedan fuera por ser deterministas o sortearse una sola vez por trayectoria/);
});

test('dependencia: estimación, matriz, mecanismo, colas, cópula t y estabilidad', () => {
  const { model } = build(futuresProject());
  const dep = sectionOf(model, 'dependencia').blocks;
  const all = textOf(dep);
  assert.match(all, /coeficiente de Pearson sobre los residuos estandarizados/);
  assert.match(all, /779 fechas/);
  assert.match(all, /no los precios/);
  const tables = dep.filter((b) => b.type === 'table');
  assert.deepEqual(tables[0].columns.map((c) => c.label), ['', 'PWR', 'GAS', 'CO2']);
  assert.deepEqual(tables[0].rows[1], ['GAS', '0,61', '1,00', '0,31']);
  assert.deepEqual(tables[1].rows[0], ['PWR – GAS', '0,610', '0,56 a 0,66', '779', '< 0,001']);
  assert.match(all, /\*\*Cópula t\.\*\*/);
  assert.match(all, /\["Grados de libertad de la cópula \(ν\)","6"\]/);
  assert.match(all, /Decisión registrada el 20 dic 2026 por el usuario, a propuesta del consejero de la aplicación: «Los movimientos extremos/);
  assert.match(tables[2].rows[0][4], /Más coincidencia de extremos/);
  assert.match(tables[2].rows[1][4], /En línea con la gaussiana/);
  assert.match(all, /6,3 grados de libertad \(intervalo del 95 %: de 4,4 a 10,2\)/);
  assert.match(all, /Los datos prefieren la cópula t/);
  assert.deepEqual(tables[3].rows[2], ['GAS – CO2', '0,12', '0,47', '< 0,001', 'La correlación ha cambiado de forma significativa.']);
  assert.equal(dep[dep.length - 1].type, 'figure');
  assert.equal(dep[dep.length - 1].id, 'correlation');

  // Editada a mano: se indican los pares que difieren de la estimación.
  const input = futuresProject();
  input.project.dependence.manual = true;
  input.project.dependence.matrix = [[1, 0.61, 0.2], [0.61, 1, 0.31], [0.2, 0.31, 1]];
  input.recipe.dependence.matrix = input.project.dependence.matrix;
  assert.match(build(input).md, /editada a mano por el usuario: no coincide con la estimada\. Pares modificados: PWR–CO2: 0,44 estimada, 0,20 en uso\./);

  // Sin el resultado en memoria, se usa lo guardado en el proyecto.
  const stored = build({ ...futuresProject(), dependence: null }).md;
  assert.match(stored, /Coincidencia de extremos por pares/);
  assert.match(stored, /6,3 grados de libertad/);
  assert.doesNotMatch(stored, /Estabilidad de la correlación/);
});

test('generación: generador, fechas, notas de la receta y comprobaciones con su recuento', () => {
  const { model, md } = build(futuresProject());
  const gen = sectionOf(model, 'generacion').blocks;
  const all = textOf(gen);
  assert.match(all, /Philox4x32-10/);
  assert.match(all, /función pura de la semilla, la trayectoria, el paso y el flujo/);
  assert.match(all, /\["Primer punto simulado","24 dic 2026"\],\["Último punto simulado","28 abr 2027"\]/);
  assert.match(all, /Los históricos terminan todos en la misma fecha <ok> & sin huecos finales\./);
  const checks = gen.find((b) => b.type === 'table');
  assert.deepEqual(checks.columns.map((c) => c.label), ['Qué se compara', 'Histórico', 'Simulado', 'Veredicto', 'Comentario']);
  assert.equal(checks.rows.length, 18);
  assert.deepEqual(checks.rows[0].slice(1, 4), ['0,0203', '0,0251', 'Esperable']);
  assert.deepEqual(checks.rows[17].slice(1, 4), ['0,12', '0,31', 'Revisar']);
  assert.equal(checks.rows.filter((r) => r[3] === 'Cuadra').length, 14);
  assert.match(md, /En total, 18 comprobaciones: 14 cuadran, 3 presentan diferencias esperables y 1 conviene revisarla\./);
});

test('reproducibilidad y registro de decisiones', () => {
  const { model, md } = build(futuresProject());
  const rep = textOf(sectionOf(model, 'reproducibilidad').blocks);
  for (const re of [/trayectorias\.py/, /receta\.json/, /datos\/historicos\.csv/, /python trayectorias\.py --salida trayectorias\.csv/, /implementación independiente/, /redondeo/, /navegador/]) assert.match(rep, re);
  const log = sectionOf(model, 'decisiones').blocks.find((b) => b.type === 'table');
  assert.deepEqual(log.columns.map((c) => c.label), ['Fecha y hora', 'Ámbito', 'Decisión', 'Detalle', 'Origen']);
  assert.equal(log.rows.length, 10);
  assert.deepEqual(log.rows.map((r) => r[0]), [...log.rows.map((r) => r[0])].sort(), 'el registro no está en orden cronológico');
  assert.deepEqual(log.rows[0].slice(0, 2), ['20 dic 2026 09:00', 'Datos']);
  assert.deepEqual([log.rows[3][1], log.rows[3][4]], ['Variable PWR', 'Consejero']);
  assert.deepEqual([log.rows[6][1], log.rows[6][4]], ['Variable PWR', 'Usuario']);
  assert.deepEqual([log.rows[9][1], log.rows[9][3], log.rows[9][4]], ['Trayectorias', '—', 'Claude']);
  assert.match(md, /Registro de decisiones \(fechas y horas en UTC\)/);
  // Una decisión sobre una variable que ya no existe no rompe nada.
  assert.match(build(parametricProject()).md, /Variable \(eliminada\)/);
  assert.match(build(bareProject()).md, /No se ha registrado ninguna decisión en el proyecto\./);
});

// ── Limitaciones ──────────────────────────────────────────────────────────────

const LIMIT_IDS = ['muestra_corta', 'parametros_constantes', 'riesgo_de_modelo', 'saltos_independientes', 'copula_gaussiana_colas', 'correlacion_constante',
  'estacionalidad_determinista', 'deriva_historica', 'sin_cambios_de_regimen', 'sin_historico', 'horizonte_largo', 'medida_real', 'media_log_colas_t', 'empirica_acotada', 'frecuencia_remuestreada'];
const MARKED = { LIMITATIONS: Object.fromEntries(LIMIT_IDS.map((id) => [id, { title: `LIM-${id}`, text: `Texto de ${id}.` }])) };
const ALWAYS = ['parametros_constantes', 'riesgo_de_modelo', 'sin_cambios_de_regimen', 'medida_real'];

function limitations(input) {
  const model = buildReport({ ...input, content: MARKED });
  const text = sectionOf(model, 'limitaciones').blocks.filter((b) => b.type === 'p').map((b) => b.text).join('\n');
  return [...text.matchAll(/LIM-([a-z_]+)/g)].map((m) => m[1]);
}

test('limitaciones: se seleccionan por regla', () => {
  assert.deepEqual(limitations(bareProject()), ALWAYS);
  assert.deepEqual(limitations(futuresProject()), ['parametros_constantes', 'riesgo_de_modelo', 'correlacion_constante', 'sin_cambios_de_regimen', 'medida_real', 'media_log_colas_t']);
  assert.deepEqual(limitations(spotProject()), ['parametros_constantes', 'riesgo_de_modelo', 'estacionalidad_determinista', 'sin_cambios_de_regimen', 'horizonte_largo', 'medida_real', 'frecuencia_remuestreada']);
  assert.deepEqual(limitations(parametricProject()), ['parametros_constantes', 'riesgo_de_modelo', 'copula_gaussiana_colas', 'correlacion_constante', 'sin_cambios_de_regimen', 'sin_historico', 'medida_real']);

  const vary = (fn) => { const input = futuresProject(); fn(input); return limitations(input); };
  // Muestra corta: por la marca del diagnóstico o por menos de 250 observaciones.
  assert.ok(vary((x) => { x.diagnostics.v_gas.flags.shortSample = true; }).includes('muestra_corta'));
  assert.ok(vary((x) => { x.series.v_co2 = { ...x.series.v_co2, t: x.series.v_co2.t.subarray(0, 200), y: x.series.v_co2.y.subarray(0, 200) }; }).includes('muestra_corta'));
  // Saltos en dos o más variables.
  const jumps = (x, ids) => { for (const v of x.project.variables) if (ids.includes(v.id)) { v.model.jumps = true; v.model.vol = 'const'; } };
  assert.ok(!vary((x) => jumps(x, ['v_pwr'])).includes('saltos_independientes'));
  assert.ok(vary((x) => jumps(x, ['v_pwr', 'v_gas'])).includes('saltos_independientes'));
  // Cópula gaussiana con dos o más variables; correlación constante salvo independencia.
  const mode = (m) => (x) => { x.project.dependence.mode = m; x.recipe.dependence.mode = m; };
  assert.ok(vary(mode('gaussian')).includes('copula_gaussiana_colas'));
  assert.ok(!vary(mode('independent')).includes('correlacion_constante'));
  assert.ok(!vary(mode('independent')).includes('copula_gaussiana_colas'));
  assert.ok(vary(mode('historical')).includes('empirica_acotada'));
  // Estacionalidad, deriva histórica con paseo aleatorio, innovaciones empíricas.
  assert.ok(vary((x) => { x.project.variables[1].model.seasonality = { components: ['dow'], trend: false }; }).includes('estacionalidad_determinista'));
  assert.ok(vary((x) => { x.project.variables[1].model.drift.mode = 'hist'; }).includes('deriva_historica'));
  assert.ok(!vary((x) => { x.project.variables[1].model.drift.mode = 'hist'; x.project.variables[1].model.mean = 'ar1'; }).includes('deriva_historica'));
  assert.ok(vary((x) => { x.project.variables[2].model.dist = 'empirical'; }).includes('empirica_acotada'));
  // Horizonte largo: más de un tercio del histórico más corto.
  assert.ok(!vary((x) => { x.recipe.settings.nSteps = 260; }).includes('horizonte_largo'));
  assert.ok(vary((x) => { x.recipe.settings.nSteps = 261; }).includes('horizonte_largo'));
  // Remuestreo: solo si la serie lo registra.
  assert.ok(vary((x) => { x.series.v_gas = { ...x.series.v_gas, source: { ...x.series.v_gas.source, resampled: { from: 'H', to: 'B', agg: 'mean' } } }; }).includes('frecuencia_remuestreada'));
  // Logaritmos con colas t: la media teórica no es finita.
  assert.ok(!vary((x) => { for (const v of x.project.variables) v.model.dist = 'normal'; }).includes('media_log_colas_t'));
  assert.ok(!vary((x) => { for (const v of x.project.variables) v.model.transform = 'none'; }).includes('media_log_colas_t'));
  assert.ok(vary((x) => { x.project.variables[0].model.dist = 'normal'; x.project.variables[1].model.transform = 'none'; }).includes('media_log_colas_t'));
  // Variable por parámetros.
  assert.ok(vary((x) => { x.project.variables.push({ id: 'v_x', name: 'Extra', symbol: 'EXT', unit: '', kind: 'parametric', model: { family: 'iid', iid: { dist: 'uniform', params: { min: 0, max: 1 }, draw: 'perStep' } }, notes: {} }); }).includes('sin_historico'));
});

test('limitaciones: la cópula gaussiana cita la evidencia de colas del proyecto y se listan las comprobaciones pendientes', () => {
  const input = futuresProject();
  input.project.dependence.mode = 'gaussian';
  input.recipe.dependence.mode = 'gaussian';
  const { model, md } = build(input);
  const lim = sectionOf(model, 'limitaciones').blocks;
  assert.match(textOf(lim), /en 1 de 3 pares los extremos coinciden más de lo que implica la gaussiana, y el ajuste de una cópula t \(6,3 grados de libertad\) mejora al de la gaussiana/);
  assert.match(textOf(lim), /la correlación de 1 par difiere de forma significativa/);
  const i = lim.findIndex((b) => b.type === 'heading' && b.text === 'Comprobaciones que conviene revisar');
  assert.ok(i > 0);
  assert.equal(lim[i + 2].type, 'list');
  assert.equal(lim[i + 2].items.length, 1);
  assert.match(lim[i + 2].items[0], /^\*\*GAS – CO2: correlación de las variaciones\*\* \(histórico 0,12, simulado 0,31\)\./);
  assert.match(md, /### Otros puntos de atención/);
  assert.match(md, /no se ha realizado validación fuera de muestra/);
  // Cada limitación lleva título y texto (del catálogo de contenidos o propios).
  const titles = lim.filter((b) => b.type === 'p' && /^\*\*\d+\. /.test(b.text));
  assert.equal(titles.length, 7);
  for (const b of titles) assert.ok(b.text.length > 120, `limitación sin texto: ${b.text}`);
});

// ── Texto del usuario, marcado y figuras ──────────────────────────────────────

test('el texto del usuario se escapa en HTML y en Markdown', () => {
  const { html, md, plainHtml } = build(futuresProject(), { figures: { 'fan:v_pwr': PNG } });
  for (const doc of [html, plainHtml]) {
    assert.ok(!/<script/i.test(doc), 'hay una etiqueta <script>');
    assert.ok(!/<b>/.test(doc), 'se ha colado una etiqueta <b> del usuario');
    assert.ok(doc.includes('<title>Informe metodológico · Cartera 2027 &lt;script&gt;alert(1)&lt;/script&gt; &amp; coberturas</title>'));
    assert.ok(doc.includes('Electricidad Cal-27 &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Cía (PWR)'));
    assert.ok(doc.includes('mercado &lt;b&gt;ibérico&lt;/b&gt; &amp; el regulador lo confirma; ver nota *interna* de 5 $ por MWh y 3 $ de prima'));
    assert.ok(doc.includes('futuros &amp; &lt;b&gt;precios&lt;/b&gt;.csv'));
    assert.ok(doc.includes('mercado &lt;OMIP&gt; &amp; EEX'));
    assert.ok(doc.includes('&lt;ok&gt; &amp; sin huecos finales'));
    assert.ok(doc.includes('presupuesto &quot;base&quot; de 2027'));
  }
  // El alt de la figura es un atributo: comillas y símbolos escapados.
  assert.match(html, /<img src="data:image\/png;base64,[^"]+" alt="Abanico de trayectorias de Electricidad Cal-27 &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; Cía \(PWR\)[^"<>]*">/);
  assert.ok(!/<script/i.test(md.replace(/\\</g, '')));
  assert.ok(md.includes('\\<script\\>alert(1)\\</script\\> &amp; coberturas'));
  assert.ok(md.includes('nota \\*interna\\* de 5 \\$ por MWh y 3 \\$ de prima'));
  // Los símbolos de las unidades ($) no se toman por matemáticas ni los asteriscos por cursiva.
  const par = build(parametricProject());
  assert.ok(par.html.includes('Coste en $/t fijado por *contrato*'));
  assert.ok(par.html.includes('<dd>101,7 $/t</dd>'));
  assert.ok(!par.seen.some((m) => /t fijado|por tonelada/.test(m.tex)), 'un $ del usuario se ha interpretado como fórmula');
});

test('marcado en línea: solo en párrafos, listas y notas; el resto es texto llano', () => {
  const model = {
    title: 'T', subtitle: '', generatedAt: 0, generatedAtLabel: '', project: { name: 'P', description: '' }, request: { label: '' },
    sections: [{ id: 'x', number: 1, title: 'S', blocks: [
      { type: 'p', text: 'Una **negrita con $a_1$ dentro**, una *cursiva* y un [[garch|enlace]] a [[paseo_aleatorio]].' },
      { type: 'p', text: 'Sin marcado: 2 * 3 * 4, un solo $ y \\barra.' },
      { type: 'p', text: '- no es una lista' },
      { type: 'p', text: '1. tampoco' },
      { type: 'list', items: ['Uno con $x^2$', '**dos**'] },
      { type: 'table', caption: 'Con |barras| y $no mates$', columns: [{ label: 'a|b', align: 'left' }, { label: 'n', align: 'right' }], rows: [['**no negrita** y $x$', 'x|y']] },
      { type: 'kv', items: [['Etiqueta <b>', 'valor con *asteriscos* y 5 $ y 3 $']] },
      { type: 'note', tone: 'warn', text: 'Ojo & *cuidado*' },
    ] }],
  };
  const html = renderHtml(model);
  assert.ok(html.includes('<p>Una <strong>negrita con <code class="tex">a_1</code> dentro</strong>, una <em>cursiva</em> y un enlace a paseo aleatorio.</p>'));
  assert.ok(html.includes('<p>Sin marcado: 2 * 3 * 4, un solo $ y \\barra.</p>'));
  assert.ok(html.includes('<ul><li>Uno con <code class="tex">x^2</code></li><li><strong>dos</strong></li></ul>'));
  assert.ok(html.includes('<td class="nw">**no negrita** y $x$</td><td class="r">x|y</td>'));
  assert.ok(html.includes('<dt>Etiqueta &lt;b&gt;</dt><dd>valor con *asteriscos* y 5 $ y 3 $</dd>'));
  assert.ok(html.includes('<aside class="note warn"><p><span class="tag">Aviso</span>Ojo &amp; <em>cuidado</em></p></aside>'));
  assert.ok(html.includes('<caption class="nw"><strong>Tabla 1.</strong> Con |barras| y $no mates$</caption>'));
  assert.ok(html.includes('<th scope="col" class="r">n</th>'));
  parseHtml(html);
  const md = renderMarkdown(model);
  assert.ok(md.includes('Una **negrita con $a_1$ dentro**, una *cursiva* y un enlace a paseo aleatorio.'));
  assert.ok(md.includes('Sin marcado: 2 \\* 3 \\* 4, un solo \\$ y \\\\barra.'));
  assert.ok(md.includes('\n\\- no es una lista\n'));
  assert.ok(md.includes('\n1\\. tampoco\n'));
  assert.ok(md.includes('- Uno con $x^2$\n- **dos**'));
  assert.ok(md.includes('**Tabla 1.** Con |barras| y \\$no mates\\$'));
  assert.ok(md.includes('| a\\|b | n |\n| :--- | ---: |\n| \\*\\*no negrita\\*\\* y \\$x\\$ | x\\|y |'));
  assert.ok(md.includes('- **Etiqueta \\<b\\>:** valor con \\*asteriscos\\* y 5 \\$ y 3 \\$'));
  assert.ok(md.includes('> **Aviso.** Ojo &amp; *cuidado*'));
});

test('inlineTokens: el texto del usuario nunca se interpreta como marcado', () => {
  assert.deepEqual(inlineTokens('a **b $c$** *d*'), [{ t: 'text', v: 'a ' }, { t: 'b', c: [{ t: 'text', v: 'b ' }, { t: 'math', v: 'c' }] }, { t: 'text', v: ' ' }, { t: 'i', c: [{ t: 'text', v: 'd' }] }]);
  // En el modelo, el texto del usuario que cae en un campo con marcado lleva la marca invisible U+2060.
  const input = futuresProject();
  input.project.variables[1].name = 'Gas **TTF** $x$ [[garch]] *y* $';
  input.project.variables[1].notes = { mean: '**negrita** $a_b$ [[media|enlace]] *cursiva*' };
  const model = buildReport(input, { strict: true });
  const flat = (toks) => toks.map((k) => (k.t === 'text' ? k.v : `<${k.t}>`)).join('');
  let seenName = 0;
  let seenNote = 0;
  let seenPlain = 0;
  for (const s of model.sections) {
    for (const b of s.blocks) {
      const rich = b.type === 'p' || b.type === 'note' ? [b.text] : b.type === 'list' ? b.items : [];
      for (const text of rich) {
        const out = flat(inlineTokens(text));
        if (out.includes('(GAS)')) { seenName++; assert.ok(out.includes('Gas **TTF** $x$ [[garch]] *y* $ (GAS)'), `nombre alterado: ${out}`); }
        if (out.includes('negrita')) { seenNote++; assert.ok(out.includes('**negrita** $a_b$ [[media|enlace]] *cursiva*'), `nota alterada: ${out}`); }
      }
      // Los campos llanos no llevan marcas ni marcado.
      const plain = b.type === 'kv' ? b.items.flat() : b.type === 'table' ? [b.caption, ...b.columns.map((c) => c.label), ...b.rows.flat()] : b.type === 'figure' ? [b.caption] : b.type === 'heading' ? [b.text] : [];
      for (const text of plain) {
        assert.ok(!text.includes('\u2060'), `marca invisible en un campo llano: ${text}`);
        if (text.includes('(GAS)')) { seenPlain++; assert.ok(text.includes('Gas **TTF** $x$ [[garch]] *y* $ (GAS)'), `nombre alterado en un campo llano: ${text}`); }
      }
    }
  }
  assert.ok(seenName >= 2 && seenNote === 1 && seenPlain > 5, `${seenName} ${seenNote} ${seenPlain}`);
  const html = renderHtml(model, { mathToHtml: strictMath() });
  assert.ok(html.includes('4.2 Gas **TTF** $x$ [[garch]] *y* $ (GAS)'));
  assert.ok(html.includes('«**negrita** $a_b$ [[media|enlace]] *cursiva*».'));
  assert.ok(renderMarkdown(model).includes('«\\*\\*negrita\\*\\* \\$a\\_b\\$ \\[\\[media|enlace\\]\\] \\*cursiva\\*».'));
});

test('campos llanos: valores de kv, celdas y pies no llevan marcado (los pinta tal cual el visor de la aplicación)', () => {
  for (const make of Object.values(FIXTURES)) {
    const model = buildReport(make(), { strict: true });
    for (const s of model.sections) {
      for (const b of s.blocks) {
        const plain = b.type === 'kv' ? b.items.flat() : b.type === 'table' ? [b.caption, ...b.rows.flat()] : b.type === 'figure' ? [b.caption] : [];
        for (const text of plain) {
          assert.ok(!/\*\*|\\[a-zA-Z]+|\u2060|\[\[/.test(text), `marcado en un campo llano: ${text}`);
          assert.ok(!/\$[^$]*\\|\$[a-z]_|\$\S[^$]*\S\$(?!\/)/.test(text.replace(/\$\/t/g, '')), `fórmula en un campo llano: ${text}`);
        }
      }
    }
  }
});

test('figuras: se incrustan si hay imagen y se omiten en silencio si no', () => {
  const input = futuresProject();
  const model = buildReport(input);
  const ids = model.sections.flatMap((s) => s.blocks).filter((b) => b.type === 'figure').map((b) => b.id);
  assert.deepEqual(ids, ['fan:v_pwr', 'fan:v_gas', 'fan:v_co2', 'correlation']);
  const none = renderHtml(model);
  assert.ok(!none.includes('<figure') && !none.includes('<img') && !none.includes('Figura'));
  const some = renderHtml(model, { figures: { 'fan:v_gas': PNG, correlation: PNG, 'fan:v_co2': 'https://example.org/x.png', 'fan:v_pwr': 'javascript:alert(1)' } });
  assert.equal((some.match(/<figure>/g) || []).length, 2);
  assert.ok(some.includes('<strong>Figura 1.</strong> Abanico de trayectorias de Gas TTF Cal-27 (GAS)'));
  assert.ok(some.includes('<strong>Figura 2.</strong> Matriz de correlaciones'));
  assertSelfContained(some);
  parseHtml(some);
  // En Markdown, cada figura es una línea con su pie.
  const md = renderMarkdown(model);
  assert.equal((md.match(/^\*Figura \d+\. /gm) || []).length, 4);
});

test('fórmulas: todo el TeX del informe compila con KaTeX', () => {
  const vols = ['const', 'ewma', 'garch', 'gjr', 'egarch'];
  const dists = ['normal', 't', 'empirical'];
  let n = 0;
  // Los cuatro proyectos y, además, todas las combinaciones de bloques sobre el de futuros.
  const inputs = Object.values(FIXTURES).map((f) => f());
  for (const vol of vols) {
    for (const dist of dists) {
      for (const mean of ['rw', 'ar1']) {
        for (const drift of ['hist', 'zero', 'manual', 'curve']) {
          const input = futuresProject();
          const m = input.project.variables[0].model;
          Object.assign(m, { vol, dist, mean, jumps: vol === 'const' && dist === 'normal', transform: mean === 'ar1' ? 'none' : 'log', seasonality: mean === 'ar1' ? { components: ['dow', 'moy'], trend: true } : null });
          m.drift = { mode: drift, annual: 0.03, level: 60, curve: { points: [{ t: Date.UTC(2027, 0, 1), v: 60 }], interp: 'step', applySeasonalShape: true, anchor: 'mean' } };
          input.project.variables[0].fit.params = { ...input.project.variables[0].fit.params, phi: mean === 'ar1' ? 0.95 : 1, sigma: 0.02, lambda: 0.94, gamma: 0.05, jump: { lambda: 0.01, mu: 0.1, sigma: 0.2 } };
          input.fits.v_pwr = input.project.variables[0].fit;
          inputs.push(input);
        }
      }
    }
  }
  for (const mode of ['independent', 'gaussian', 'historical']) {
    const input = futuresProject();
    input.project.dependence.mode = mode;
    input.project.dependence.method = mode === 'gaussian' ? 'spearman' : 'kendall';
    input.project.dependence.estimated.method = input.project.dependence.method;
    input.recipe.dependence = { ...input.recipe.dependence, mode, hist: mode === 'historical' ? { rows: 779, blockLength: 5, Z: {} } : null };
    inputs.push(input);
  }
  for (const input of inputs) {
    const { seen, html, md } = build(input);
    assert.ok(seen.length > 10);
    assert.ok(seen.some((m) => m.block) && seen.some((m) => !m.block));
    assertNoGarbage(md, 'combinaciones/md');
    assertNoGarbage(html, 'combinaciones/html');
    parseHtml(html);
    assertSelfContained(html);
    n += seen.length;
  }
  assert.ok(n > 5000);
});

test('sin textos de contenidos se usan las redacciones propias', () => {
  for (const make of Object.values(FIXTURES)) {
    const model = buildReport({ ...make(), content: {} });
    const md = renderMarkdown(model);
    const html = renderHtml(model, { mathToHtml: strictMath() });
    assertNoGarbage(md, 'sin contenidos/md');
    assertNoGarbage(html, 'sin contenidos/html');
    parseHtml(html);
    for (const s of model.sections) assert.ok(s.blocks.length > 0);
    assert.match(md, /Este informe documenta cómo se han generado las trayectorias simuladas/);
    assert.match(md, /Riesgo de modelo/);
    assert.match(md, /implementación independiente del mismo algoritmo/);
  }
  const md = renderMarkdown(buildReport({ ...futuresProject(), content: {} }));
  assert.match(md, /\*\*Volatilidad: GJR-GARCH\.\*\* La varianza condicional sigue un GJR-GARCH/);
  assert.match(md, /\| ω \| Constante de la varianza \|/);
  assert.match(md, /Dickey-Fuller[^|]*\| −1,61 \| 0,478 \| No se rechaza la raíz unitaria\. \|/);
  // Y con contenidos parciales, lo que falta se completa.
  const partial = renderMarkdown(buildReport({ ...futuresProject(), content: { REPORT_TEXT: { intro: 'Introducción **propia** con [[garch|un enlace]].', blocks: { vol: { gjr: { statement: 'Enunciado propio.' } } } } } }));
  assert.match(partial, /Introducción \*\*propia\*\* con un enlace\./);
  assert.match(partial, /\*\*Volatilidad: GJR-GARCH\.\*\* Enunciado propio\. Reproduce las rachas de volatilidad y su asimetría/);
});

test('determinista y sin efectos sobre la entrada', () => {
  for (const make of Object.values(FIXTURES)) {
    const input = make();
    const snapshot = JSON.stringify(input.project);
    const a = build(input);
    const b = build(make());
    assert.equal(a.md, b.md);
    assert.equal(a.html, b.html);
    assert.equal(JSON.stringify(input.project), snapshot, 'buildReport ha modificado el proyecto');
  }
});

test('robustez: entradas vacías, parciales o con campos estropeados no rompen el informe', () => {
  for (const input of [undefined, null, {}, { project: null }, { project: {} }, { project: { variables: [null, 3, {}], decisions: [null, 'x', {}], dependence: 7, settings: 'no' } },
    { project: { variables: [{ id: 'a', kind: 'historical', model: { family: 'dynamic' } }, { id: 'b', model: { family: 'iid' } }, { id: 'c', model: { family: 'det' } }, { id: 'd', model: {} }] }, recipe: {}, summary: {}, checks: [null, {}, { ok: false }] }]) {
    const model = buildReport(input);
    assert.equal(model.sections.length, 9);
    const md = renderMarkdown(model);
    const html = renderHtml(model, { mathToHtml: strictMath() });
    assertNoGarbage(md, 'entrada mínima/md');
    assertNoGarbage(html, 'entrada mínima/html');
    parseHtml(html);
  }
  assert.equal(renderMarkdown(null).startsWith('# Informe metodológico'), true);
  parseHtml(renderHtml(undefined));
  // mathToHtml que falla o no devuelve nada: se muestra el TeX.
  const model = buildReport(futuresProject());
  for (const fn of [() => null, () => '', () => { throw new Error('x'); }, 'no es una función']) {
    const html = renderHtml(model, { mathToHtml: fn });
    assert.ok(html.includes('<code class="tex">'));
    parseHtml(html);
  }

  // Borrado y corrupción al azar de campos (determinista).
  let seed = 12345;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  const junk = [undefined, null, NaN, '', 0, -1, {}, [], 'x', true, Infinity];
  const corrupt = (node, depth) => {
    if (!node || typeof node !== 'object' || ArrayBuffer.isView(node) || depth > 7) return;
    for (const key of Object.keys(node)) {
      const r = rnd();
      if (r < 0.06) delete node[key];
      else if (r < 0.13) node[key] = junk[Math.floor(rnd() * junk.length)];
      else corrupt(node[key], depth + 1);
    }
  };
  let trials = 0;
  for (let k = 0; k < 150; k++) {
    for (const make of [futuresProject, spotProject, parametricProject]) {
      const input = make();
      corrupt(input, 0);
      const model = buildReport(input);
      const md = renderMarkdown(model);
      const html = renderHtml(model);
      assert.equal(model.sections.length, 9);
      assertNoGarbage(md, `corrupción ${k}/md`);
      assertNoGarbage(html, `corrupción ${k}/html`);
      trials++;
    }
  }
  assert.equal(trials, 450);
});

// ── Extremo a extremo con el motor real ───────────────────────────────────────

async function loadEngine() {
  try {
    const [diagnostics, advisor, model, dependence, recipe, simulate, checks, backtest] = await Promise.all([
      import('../../app/src/engine/diagnostics.js'), import('../../app/src/engine/advisor.js'), import('../../app/src/engine/model.js'),
      import('../../app/src/engine/dependence.js'), import('../../app/src/engine/recipe.js'), import('../../app/src/engine/simulate.js'),
      import('../../app/src/engine/checks.js'), import('../../app/src/engine/backtest.js'),
    ]);
    return { ...diagnostics, ...advisor, ...model, ...dependence, ...recipe, ...simulate, ...checks, ...backtest };
  } catch (e) {
    return { missing: e.message };
  }
}

async function readFutures() {
  const text = await readFile(new URL('../../app/data/futuros_sinteticos.csv', import.meta.url), 'utf8');
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0].split(';');
  const t = new Float64Array(lines.length - 1);
  const cols = header.slice(1).map(() => new Float64Array(lines.length - 1));
  lines.slice(1).forEach((line, i) => {
    const cells = line.split(';');
    const [d, m, y] = cells[0].split('/').map(Number);
    t[i] = Date.UTC(y, m - 1, d);
    cols.forEach((c, j) => { c[i] = Number(cells[j + 1].replace(',', '.')); });
  });
  return { t, names: header.slice(1), cols };
}

/** Abanico en SVG (como imagen incrustada) para ver las figuras en el informe de prueba. */
function fanSvg(series, times, sv, title) {
  const W = 900; const H = 380; const L = 56; const Rm = 16; const T = 34; const B = 30;
  const nh = Math.min(series.y.length, 120);
  const ht = Array.from(series.t.subarray(series.t.length - nh));
  const hy = Array.from(series.y.subarray(series.y.length - nh));
  const band = (p) => Array.from(sv.bands.values[sv.bands.p.indexOf(p)]);
  const lo = Math.min(...hy, ...band(1));
  const hi = Math.max(...hy, ...band(99));
  const x0 = ht[0]; const x1 = times[times.length - 1];
  const X = (t) => L + ((t - x0) / (x1 - x0)) * (W - L - Rm);
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (ts, vs) => ts.map((t, i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(vs[i]).toFixed(1)}`).join('');
  const area = (a, b) => `${line(times, band(b))}${[...times].reverse().map((t, i) => `L${X(t).toFixed(1)},${Y(band(a)[times.length - 1 - i]).toFixed(1)}`).join('')}Z`;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Helvetica, Arial, sans-serif" font-size="12">
<rect width="${W}" height="${H}" fill="#fff"/><text x="${L}" y="20" font-size="14" font-weight="600" fill="#1c1c1c">${title}</text>
${ticks.map((v) => `<line x1="${L}" x2="${W - Rm}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="#e6e6e6"/><text x="${L - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" fill="#666">${v.toFixed(1)}</text>`).join('')}
<path d="${area(1, 99)}" fill="#1f3a5f" fill-opacity=".12"/><path d="${area(5, 95)}" fill="#1f3a5f" fill-opacity=".2"/><path d="${area(25, 75)}" fill="#1f3a5f" fill-opacity=".32"/>
<path d="${line(ht, hy)}" fill="none" stroke="#444" stroke-width="1.3"/><path d="${line(times, band(50))}" fill="none" stroke="#1f3a5f" stroke-width="2"/>
<line x1="${X(ht[nh - 1]).toFixed(1)}" x2="${X(ht[nh - 1]).toFixed(1)}" y1="${T}" y2="${H - B}" stroke="#999" stroke-dasharray="3 3"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function heatSvg(labels, matrix) {
  const S = 110; const L = 80; const T = 40; const n = labels.length;
  const color = (v) => (v >= 0 ? `rgba(178,58,48,${(0.15 + 0.75 * v).toFixed(2)})` : `rgba(31,58,95,${(0.15 - 0.75 * v).toFixed(2)})`);
  const cells = matrix.map((row, i) => row.map((v, j) => `<rect x="${L + j * S}" y="${T + i * S}" width="${S - 2}" height="${S - 2}" fill="${color(v)}"/><text x="${L + j * S + S / 2}" y="${T + i * S + S / 2 + 5}" text-anchor="middle" fill="#111">${v.toFixed(2).replace('.', ',')}</text>`).join('')).join('');
  const labs = labels.map((l, i) => `<text x="${L + i * S + S / 2}" y="${T - 10}" text-anchor="middle" fill="#333">${l}</text><text x="${L - 10}" y="${T + i * S + S / 2 + 5}" text-anchor="end" fill="#333">${l}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${L + n * S + 20}" height="${T + n * S + 20}" font-family="Helvetica, Arial, sans-serif" font-size="14"><rect width="100%" height="100%" fill="#fff"/>${cells}${labs}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

const BLOCK_NAMES = { transform: 'Transformación', seasonality: 'Estacionalidad', mean: 'Media', vol: 'Volatilidad', dist: 'Innovaciones', jumps: 'Saltos', drift: 'Senda central' };
let realReport = null;   // { html, md } para la prueba de Chromium

test('extremo a extremo: informe real a partir de futuros_sinteticos.csv', async (t) => {
  const E = await loadEngine();
  if (E.missing) { t.skip(`el motor aún no está completo: ${E.missing}`); return; }
  const need = ['diagnose', 'recommend', 'adviceSnapshot', 'fitModel', 'summarizeFit', 'alignResiduals', 'estimateCorrelation', 'tailDependence', 'fitTCopula', 'correlationStability', 'buildRecipe', 'summarize', 'checkSimulation', 'backtest'];
  const lacking = need.filter((k) => typeof E[k] !== 'function');
  if (lacking.length) { t.skip(`faltan funciones del motor: ${lacking.join(', ')}`); return; }

  const data = await readFutures();
  const defs = [
    { id: 'v_elec', name: 'Electricidad Cal+1', symbol: 'P_elec', unit: '€/MWh' },
    { id: 'v_gas', name: 'Gas TTF Cal+1', symbol: 'P_gas', unit: '€/MWh' },
    { id: 'v_co2', name: 'CO2 EUA Dic', symbol: 'P_co2', unit: '€/t' },
  ];
  const now = Date.UTC(2026, 11, 22, 17, 0);
  const series = {}; const diagnostics = {}; const fits = {}; const fitted = {}; const variables = []; const decisions = [];
  defs.forEach((d, j) => {
    const ser = { id: `s_${d.id}`, t: data.t, y: data.cols[j], freq: 'B', source: { fileName: 'futuros_sinteticos.csv', sheet: null, column: data.names[j], importedAt: now, example: true } };
    const meta = { name: d.name, unit: d.unit, freq: 'B', nature: { category: 'future', canBeNegative: false } };
    const diag = E.diagnose(ser, {});
    const rec = E.recommend(meta, diag);
    const fm = E.fitModel(ser, rec.primary.spec, {});
    series[d.id] = ser; diagnostics[d.id] = diag; fitted[d.id] = fm; fits[d.id] = E.summarizeFit(fm);
    variables.push({ ...d, description: 'Futuro sintético de ejemplo.', kind: 'historical', nature: meta.nature, freq: 'B', seriesId: ser.id,
      model: { ...rec.primary.spec, params: fm.params, paramsSource: 'fit' }, fit: fits[d.id], advice: E.adviceSnapshot(rec, now), notes: {} });
    decisions.push({ ts: now + j * 1000, scope: 'datos', key: 'carga', source: 'usuario', title: `Se carga el histórico de «${d.name}»`, detail: `${ser.y.length} datos, frecuencia diaria (días laborables), del archivo futuros_sinteticos.csv.` });
    decisions.push({ ts: now + 60_000 + j * 1000, scope: `variable:${d.id}`, key: 'modelo', choice: rec.primary.presetId || 'custom', source: 'consejero', title: `«${d.name}» · Se adopta la propuesta del consejero: ${rec.primary.name}`, detail: rec.steps.map((s) => `${BLOCK_NAMES[s.decision] || s.decision}: ${s.label}.`).join(' ') });
  });
  const ids = defs.map((d) => d.id);
  const aligned = E.alignResiduals(ids.map((id) => ({ id, t: fitted[id].fitted.t, z: fitted[id].fitted.z })));
  const estimate = E.estimateCorrelation(aligned, { method: 'pearson' });
  const tail = E.tailDependence(aligned, 0.05);
  const tCopula = E.fitTCopula(aligned, estimate.matrix);
  const stability = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) stability.push({ i, j, ...E.correlationStability(aligned, i, j) });
  const mode = tCopula.prefersT ? 't' : 'gaussian';
  decisions.push({ ts: now + 120_000, scope: 'dependencia', key: 'estimacion', choice: 'pearson', source: 'usuario', title: 'Se estima la correlación de los shocks (pearson)', detail: `${estimate.nObs} observaciones comunes entre 3 variables.` });
  decisions.push({ ts: now + 130_000, scope: 'dependencia', key: 'copula', choice: mode, source: 'consejero', title: `Mecanismo de dependencia: ${mode === 't' ? 'Cópula t' : 'Cópula gaussiana'}`, detail: 'Propuesta por reglas a partir de la dependencia en colas.' });
  const project = {
    schema: 2, id: 'p_e2e', name: 'Ejemplo: futuros de electricidad, gas y CO2', description: 'Tres futuros simulados con frecuencia diaria. Sirve para recorrer el laboratorio de principio a fin.',
    createdAt: now, updatedAt: now,
    settings: { freq: 'B', nSteps: 90, nPaths: 1000, seed: 20260101, start: { mode: 'afterHistory', date: null } },
    variables,
    dependence: { mode, method: 'pearson', order: ids, matrix: estimate.matrix.map((r) => r.slice()), manual: false, nu: Math.max(3, Math.round(tCopula.nu)), blockLength: 1,
      estimated: { matrix: estimate.matrix, nObs: estimate.nObs, method: 'pearson', at: now, ids, tCopula: { nu: tCopula.nu, logLik: tCopula.logLik, logLikGaussian: tCopula.logLikGaussian, prefersT: !!tCopula.prefersT },
        tail: tail.map((x) => ({ a: ids[x.i], b: ids[x.j], lower: x.lower, upper: x.upper, gaussianExpected: x.gaussianExpected })) } },
    decisions,
  };
  const recipe = await E.buildRecipe({ project, fitted, aligned });
  const summary = await E.summarize(recipe, {});
  const checks = E.checkSimulation(recipe, summary, { series, fitted, aligned });
  const backtests = { [ids[0]]: await E.backtest(series[ids[0]], { ...variables[0].model, params: null }, { horizon: 10, nOrigins: 20, nPaths: 200 }, {}) };

  const input = { project, series, fits, diagnostics, backtests, recipe, summary, checks, dependence: { estimate, tail, tCopula, stability, nAligned: aligned.t.length }, executiveSummary: null, generatedAt: now + 600_000 };
  const model = buildReport(input, { strict: true });
  const figures = { correlation: heatSvg(defs.map((d) => d.symbol), project.dependence.matrix) };
  for (const d of defs) figures[`fan:${d.id}`] = fanSvg(series[d.id], recipe.settings.times, summary.variables[d.id], `${d.name} (${d.unit})`);
  const seen = [];
  const html = renderHtml(model, { figures, mathToHtml: strictMath(seen) });
  const md = renderMarkdown(model);

  assert.deepEqual(model.sections.map((s) => s.id), SECTION_IDS);
  assertNoGarbage(md, 'real/md');
  assertNoGarbage(stripData(html), 'real/html');
  parseHtml(html);
  assertSelfContained(html);
  assert.equal((html.match(/<figure>/g) || []).length, 4);
  assert.ok(seen.length > 30);
  // Lo que el informe dice sale de lo que el motor ha calculado.
  for (const d of defs) {
    const f = fits[d.id];
    assert.ok(md.includes(`Modelo de ${d.symbol.replace('_', '\\_')}:** `));
    if (Number.isFinite(f.aic)) assert.ok(md.includes(num(f.aic, 2)), `falta el AIC de ${d.symbol}`);
  }
  assert.ok(md.includes(`las ${int(estimate.nObs)} fechas`));
  assert.equal(sectionOf(model, 'generacion').blocks.find((b) => b.type === 'table').rows.length, checks.length);
  assert.match(md, /Cobertura de los intervalos simulados/);
  assert.ok(sectionOf(model, 'decisiones').blocks.find((b) => b.type === 'table').rows.length === decisions.length);

  await mkdir(TMP, { recursive: true });
  await writeFile(`${TMP}informe.html`, html);
  await writeFile(`${TMP}informe.md`, md);
  realReport = { html, md };
});

test('el HTML se abre en Chromium sin peticiones externas ni errores (capturas en tests/.tmp)', async (t) => {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { t.skip('Playwright no está disponible'); return; }
  await mkdir(TMP, { recursive: true });
  let file = `${TMP}informe.html`;
  if (!realReport) {
    // Sin el motor completo se captura el informe del proyecto de prueba.
    file = `${TMP}informe-fixture.html`;
    await writeFile(file, build(futuresProject(), { figures: { correlation: PNG } }).html);
  }
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip(`Chromium no arranca: ${e.message}`); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1400 }, deviceScaleFactor: 1 });
    const requests = [];
    const errors = [];
    page.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) requests.push(r.url()); });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(pathToFileURL(file).href);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('section').count(), 9);
    assert.equal(await page.locator('nav.toc a').first().getAttribute('href'), '#sec-resumen');
    assert.ok(await page.locator('math').count() > 10, 'no hay MathML en el documento');
    // Las imágenes incrustadas cargan y las tablas no desbordan la página.
    const broken = await page.evaluate(() => [...document.images].filter((im) => !im.complete || im.naturalWidth === 0).length);
    assert.equal(broken, 0);
    const overflow = await page.evaluate(() => {
      const w = document.querySelector('.report').getBoundingClientRect().right;
      return [...document.querySelectorAll('table, figure img, .math-block')].filter((el) => el.getBoundingClientRect().right > w + 1).length;
    });
    assert.equal(overflow, 0, 'hay tablas, figuras o fórmulas que se salen de la página');
    await page.screenshot({ path: `${TMP}informe-1.png` });
    await page.evaluate(() => window.scrollTo(0, 1400));
    await page.screenshot({ path: `${TMP}informe-2.png` });
    // En papel: A4, sin fondo de pantalla.
    await page.emulateMedia({ media: 'print' });
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(bg, 'rgb(255, 255, 255)');
  } finally {
    await browser.close();
  }
});
