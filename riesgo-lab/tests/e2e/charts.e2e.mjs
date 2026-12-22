// Prueba de extremo a extremo de la biblioteca de gráficos sobre la galería dev/charts.html.
//
//   node tests/e2e/charts.e2e.mjs            (arranca su propio servidor en un puerto libre)
//   CHARTS_URL=http://127.0.0.1:8771/dev/charts.html node tests/e2e/charts.e2e.mjs
//
// Abre la galería a 1280×900 y a 390×844, en claro y en oscuro; falla si hay errores de
// consola, si algo desborda su contenedor o si un gráfico no llega a pintarse; prueba las
// interacciones principales y chartToDataUrl; y guarda capturas en tests/.tmp/charts-*.png.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:net';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const outDir = join(root, 'tests/.tmp');

async function loadChromium() {
  try { return (await import('playwright')).chromium; } catch { /* instalación global: solo visible para require */ }
  return createRequire(import.meta.url)('playwright').chromium;
}
const freePort = () => new Promise((res, rej) => {
  const s = createServer();
  s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});

const problems = [];
const fail = (msg) => { problems.push(msg); console.error(`  ✗ ${msg}`); };
const ok = (msg) => console.log(`  ✓ ${msg}`);

let server = null;
let url = process.env.CHARTS_URL;
if (!url) {
  const port = await freePort();
  server = spawn(process.execPath, [join(root, 'tools/serve.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('el servidor no arrancó')), 8000);
    server.stdout.on('data', (d) => { if (String(d).includes('http://')) { clearTimeout(timer); res(); } });
    server.once('exit', (c) => rej(new Error(`el servidor terminó (${c})`)));
  });
  url = `http://127.0.0.1:${port}/dev/charts.html`;
}

const chromium = await loadChromium();
const browser = await chromium.launch();
await mkdir(outDir, { recursive: true });

const SECTIONS = ['fan', 'line', 'hist', 'qq', 'acf', 'dep', 'bar', 'spark', 'oneoff', 'export', 'empty'];

async function openGallery(viewport, theme) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });
  const page = await context.newPage();
  const tag = `${viewport.width}-${theme}`;
  page.on('console', (m) => { if (m.type() === 'error') fail(`[${tag}] consola: ${m.text()}`); });
  page.on('pageerror', (e) => fail(`[${tag}] excepción: ${e.message}`));
  page.on('requestfailed', (r) => { if (!/fonts\.(googleapis|gstatic)\.com/.test(r.url())) fail(`[${tag}] no cargó ${r.url()}`); });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__galleryReady === true, null, { timeout: 20000 });
  if (theme === 'dark') await page.click('#theme-dark');
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
  return { context, page, tag };
}

// Espera a que todos los gráficos hayan pintado (dos fotogramas sin cambios pendientes).
async function settle(page, ms = 350) {
  await page.waitForTimeout(ms);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function structuralChecks(page, tag) {
  const res = await page.evaluate(() => {
    const out = { plots: 0, blank: [], overflow: [], docOverflow: 0, canvases: 0, frames: document.querySelectorAll('.chart-frame').length, empties: document.querySelectorAll('.chart-empty').length };
    out.docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    for (const plot of document.querySelectorAll('.chart-plot')) {
      out.plots++;
      const title = plot.closest('.chart-frame')?.querySelector('.chart-title')?.textContent || '(sin título)';
      const canvas = plot.querySelector('canvas');
      if (!canvas) { out.blank.push(`${title}: sin lienzo`); continue; }
      out.canvases++;
      const inst = window.echarts.getInstanceByDom(plot);
      if (!inst) out.blank.push(`${title}: sin instancia de ECharts`);
      const pr = plot.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
      if (cr.width > pr.width + 1 || cr.height > pr.height + 1) out.overflow.push(`${title}: lienzo ${Math.round(cr.width)}×${Math.round(cr.height)} en ${Math.round(pr.width)}×${Math.round(pr.height)}`);
      const scroller = plot.closest('.chart-scroll');
      const card = plot.closest('.card');
      const box = (scroller || plot).getBoundingClientRect();
      if (card) { const c = card.getBoundingClientRect(); if (box.right > c.right + 1 || box.left < c.left - 1) out.overflow.push(`${title}: el gráfico se sale de su tarjeta`); }
      // ¿hay algo pintado? se muestrea el lienzo
      try {
        const ctx = canvas.getContext('2d');
        const { width, height } = canvas;
        const data = ctx.getImageData(0, 0, width, height).data;
        let inked = 0;
        for (let i = 3; i < data.length; i += 4 * 97) if (data[i] > 0) inked++;
        if (inked < 20) out.blank.push(`${title}: lienzo vacío`);
      } catch (e) { out.blank.push(`${title}: ${e.message}`); }
    }
    for (const fr of document.querySelectorAll('.chart-frame')) {
      const card = fr.closest('.card');
      if (!card) continue;
      const a = fr.getBoundingClientRect(), c = card.getBoundingClientRect();
      if (a.right > c.right + 1) out.overflow.push(`marco «${fr.querySelector('.chart-title')?.textContent}» más ancho que su tarjeta`);
      for (const el of fr.querySelectorAll('.chart-head, .chart-legend, .chart-caption, .chart-note')) {
        const r = el.getBoundingClientRect();
        if (r.right > a.right + 1) out.overflow.push(`«${fr.querySelector('.chart-title')?.textContent}»: ${el.className} desborda`);
      }
    }
    return out;
  });
  if (res.plots < 24) fail(`[${tag}] solo ${res.plots} gráficos montados`); else ok(`[${tag}] ${res.plots} gráficos montados, ${res.empties} estados vacíos`);
  for (const b of res.blank) fail(`[${tag}] ${b}`);
  for (const o of res.overflow) fail(`[${tag}] desborde: ${o}`);
  if (res.docOverflow > 1) fail(`[${tag}] la página desborda ${res.docOverflow}px en horizontal`);
  if (res.empties < 6) fail(`[${tag}] faltan estados «Sin datos» (${res.empties})`);
}

async function screenshots(page, tag) {
  await page.screenshot({ path: join(outDir, `charts-${tag}-full.png`), fullPage: true });
  for (const id of SECTIONS) {
    const el = page.locator(`#${id}`);
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(60);
    await el.screenshot({ path: join(outDir, `charts-${tag}-${id}.png`) });
  }
}

async function interactions(page, tag, mobile) {
  // 1) Tooltip del abanico: lista los percentiles y se queda dentro del gráfico.
  const fan = page.locator('#fan .chart-plot').first();
  await fan.scrollIntoViewIfNeeded();
  const fb = await fan.boundingBox();
  const at = { x: fb.x + fb.width * 0.72, y: fb.y + fb.height * 0.5 };
  if (mobile) await page.touchscreen.tap(at.x, at.y); else await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(150);
  const tip = await fan.evaluate((plot) => {
    const t = plot.querySelector('.chart-tip');
    if (!t) return null;
    const box = t.parentElement.getBoundingClientRect(), pr = plot.getBoundingClientRect();
    return { text: t.textContent, inside: box.left >= pr.left - 1 && box.right <= pr.right + 1 && box.top >= pr.top - 1 && box.bottom <= pr.bottom + 1, shown: getComputedStyle(t.parentElement).display !== 'none' };
  });
  if (!tip || !tip.shown) fail(`[${tag}] el abanico no muestra tooltip`);
  else {
    if (!/Mediana/.test(tip.text) || !/P5–P95/.test(tip.text) || !/P1–P99/.test(tip.text) || !/P25–P75/.test(tip.text) || !/P10–P90/.test(tip.text)) fail(`[${tag}] al tooltip del abanico le faltan percentiles: ${tip.text}`);
    if (!tip.inside) fail(`[${tag}] el tooltip del abanico se sale del gráfico`);
    ok(`[${tag}] tooltip del abanico: ${tip.text.slice(0, 70)}…`);
  }
  await page.screenshot({ path: join(outDir, `charts-${tag}-fan-tooltip.png`), clip: { x: Math.max(0, fb.x - 8), y: Math.max(0, fb.y - 90), width: Math.min(fb.width + 16, page.viewportSize().width), height: fb.height + 110 } });

  // 2) Selección de paso: el histograma compañero cambia de título.
  const histTitle = page.locator('#fan .chart-frame').nth(1).locator('.chart-title');
  const before = await histTitle.textContent();
  const pick = { x: fb.x + fb.width * 0.55, y: fb.y + fb.height * 0.6 };
  if (mobile) await page.touchscreen.tap(pick.x, pick.y); else await page.mouse.click(pick.x, pick.y);
  await settle(page, 200);
  const after = await histTitle.textContent();
  if (before === after) fail(`[${tag}] pulsar en el abanico no cambia el paso seleccionado (${before})`); else ok(`[${tag}] paso seleccionado: «${before}» → «${after}»`);

  // 3) «Ver trayectorias» y «Ver datos».
  await page.locator('#fan .chart-btn', { hasText: 'Ver trayectorias' }).first().click();
  await settle(page, 200);
  await page.locator('#fan .card').first().screenshot({ path: join(outDir, `charts-${tag}-fan-paths.png`) });
  await page.locator('#fan .chart-btn', { hasText: 'Ver trayectorias' }).first().click();
  const dataBtn = page.locator('#fan .chart-btn', { hasText: 'Ver datos' }).first();
  await dataBtn.click();
  await page.waitForTimeout(120);
  const table = await page.locator('#fan .chart-table').first().evaluate((t) => ({ rows: t.tBodies[0].rows.length, cols: t.tHead.rows[0].cells.length, head: t.tHead.textContent }));
  if (table.rows !== 90 || !/P1/.test(table.head) || !/P99/.test(table.head) || !/Media/.test(table.head)) fail(`[${tag}] tabla del abanico inesperada: ${JSON.stringify(table)}`); else ok(`[${tag}] «Ver datos» del abanico: ${table.rows} filas × ${table.cols} columnas`);
  await page.locator('#fan .card').first().screenshot({ path: join(outDir, `charts-${tag}-fan-table.png`) });
  await page.locator('#fan .chart-btn', { hasText: 'Ver gráfico' }).first().click();
  await settle(page, 200);

  // 4) Celda del mapa → cambia el par del diagrama de dispersión.
  const heat = page.locator('#dep .chart-plot').first();
  await heat.scrollIntoViewIfNeeded();
  const scTitle = page.locator('#dep .chart-frame').nth(1).locator('.chart-title');
  const t0 = await scTitle.textContent();
  const cell = await heat.evaluate((plot) => {
    const inst = window.echarts.getInstanceByDom(plot);
    const p = inst.convertToPixel({ seriesIndex: 0 }, [3, 2]);       // columna BRENT, fila CO2_EUA
    const r = plot.getBoundingClientRect();
    return { x: r.left + p[0], y: r.top + p[1] };
  });
  if (mobile) await page.touchscreen.tap(cell.x, cell.y); else await page.mouse.click(cell.x, cell.y);
  await settle(page, 250);
  const t1 = await scTitle.textContent();
  if (t0 === t1 || !/CO2_EUA/.test(t1) || !/BRENT/.test(t1)) fail(`[${tag}] pulsar una celda no cambia el par: «${t0}» → «${t1}»`); else ok(`[${tag}] celda pulsada: «${t1}»`);

  // 5) Tooltip del diagrama de dispersión por punto más cercano.
  const sc = page.locator('#dep .chart-plot').nth(1);
  await sc.scrollIntoViewIfNeeded();
  const sb = await sc.boundingBox();
  if (mobile) await page.touchscreen.tap(sb.x + sb.width * 0.5, sb.y + sb.height * 0.5); else await page.mouse.move(sb.x + sb.width * 0.5, sb.y + sb.height * 0.5);
  await page.waitForTimeout(150);
  const scTip = await sc.evaluate((plot) => plot.querySelector('.chart-tip')?.textContent || '');
  if (!/CO2_EUA/.test(scTip)) fail(`[${tag}] el diagrama de dispersión no muestra tooltip (${scTip})`); else ok(`[${tag}] tooltip de dispersión: ${scTip.slice(0, 60)}`);
  await page.locator('#dep').screenshot({ path: join(outDir, `charts-${tag}-dep-after.png`) });

  // 6) Tooltips de histograma, barras y autocorrelación.
  for (const [sel, re, name] of [['#hist .chart-plot', /De .* a /, 'histograma'], ['#bar .chart-plot', /hora del día/, 'barras'], ['#acf .chart-plot', /Retardo/, 'autocorrelación'], ['#qq .chart-plot', /Percentil/, 'cuantil-cuantil'], ['#line .chart-plot', /Precio/, 'serie temporal']]) {
    const plot = page.locator(sel).first();
    await plot.scrollIntoViewIfNeeded();
    const b = await plot.boundingBox();
    const pt = { x: b.x + b.width * 0.5, y: b.y + b.height * 0.55 };
    if (mobile) await page.touchscreen.tap(pt.x, pt.y); else await page.mouse.move(pt.x, pt.y);
    await page.waitForTimeout(150);
    const text = await plot.evaluate((p) => p.querySelector('.chart-tip')?.textContent || '');
    if (!re.test(text)) fail(`[${tag}] tooltip de ${name} inesperado: «${text}»`); else ok(`[${tag}] tooltip de ${name}: ${text.slice(0, 60)}`);
    if (name === 'histograma' || name === 'serie temporal') await plot.screenshot({ path: join(outDir, `charts-${tag}-tooltip-${name.replace(/ /g, '-')}.png`) });
  }

  // 7) Teclado: flechas sobre el abanico anuncian el valor.
  if (!mobile) {
    await fan.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(100);
    const live = await page.locator('#fan .chart-sr').first().textContent();
    if (!live || live.length < 10) fail(`[${tag}] el teclado no anuncia valores en el abanico`); else ok(`[${tag}] teclado: ${live.slice(0, 60)}…`);
    await page.keyboard.press('Escape');
  }
}

async function exportCheck(page, tag) {
  // Desde la galería (botón) …
  await page.locator('#export-btn').scrollIntoViewIfNeeded();
  await page.selectOption('#export-theme', tag.endsWith('dark') ? 'light' : 'dark');   // el tema contrario al de la página
  await page.click('#export-btn');
  await page.waitForSelector('#export-img', { timeout: 15000 });
  const img = await page.locator('#export-img').evaluate((im) => im.decode().then(() => ({ w: im.naturalWidth, h: im.naturalHeight, src: im.src.slice(0, 22) })));
  if (img.w !== 1800 || img.h !== 840 || img.src !== 'data:image/png;base64,') fail(`[${tag}] imagen exportada inesperada: ${JSON.stringify(img)}`); else ok(`[${tag}] chartToDataUrl (abanico): PNG de ${img.w}×${img.h}`);
  await page.locator('#export').screenshot({ path: join(outDir, `charts-${tag}-export.png`) });

  // … y directamente para los seis componentes que usa el informe, en los dos temas.
  const res = await page.evaluate(async () => {
    const D = window.__data, C = window.__charts, to = window.__chartToDataUrl;
    const before = { theme: document.documentElement.getAttribute('data-theme'), instances: Object.keys(window.echarts).length };
    const countInst = () => document.querySelectorAll('[_echarts_instance_]').length;
    const n0 = countInst(), kids0 = document.body.children.length;
    const cases = {
      FanChart: [C.FanChart, { title: 'Abanico', times: D.fanTimes, bands: D.fan.bands, mean: D.fan.mean, samplePaths: D.fan.samplePaths, showPaths: true, history: { t: D.tD, y: D.yD }, unit: '€/MWh' }],
      LineChart: [C.LineChart, { title: 'Histórico', series: [{ name: 'Precio', t: D.tD, y: D.yD }, { name: 'Media móvil', t: D.tD, y: D.ma30, dashed: true }], unit: '€/MWh', marks: [{ t: D.tD[620], label: 'Episodio de tensión' }] }],
      Histogram: [C.Histogram, { title: 'Rendimientos', values: D.rD, percent: true, curves: [{ name: 'Normal ajustada', x: D.xs, y: D.normalPdf }], markers: [{ x: D.mR, label: 'media', kind: 'mean' }] }],
      Heatmap: [C.Heatmap, { title: 'Correlaciones', labels: D.names7, matrix: D.corr7 }],
      AcfChart: [C.AcfChart, { title: 'Autocorrelación', acf: D.acfR2, n: D.rD.length, compare: { name: 'Simulado', acf: D.acfSim } }],
      BarChart: [C.BarChart, { title: 'Perfil horario', categories: Array.from({ length: 24 }, (_, h) => String(h)), values: D.hourProfile.map((p) => p.mean), unit: '€/MWh' }],
      QQPlot: [C.QQPlot, { title: 'Cuantil-cuantil', sample: D.rD, percent: true }],
      ScatterChart: [C.ScatterChart, { title: 'Dispersión', x: D.shocks[1], y: D.shocks[0], xLabel: 'GAS_TTF', yLabel: 'ELEC_ES', highlightTails: true, fitLine: true }],
    };
    const out = { images: {}, errors: [] };
    const corner = async (url) => {
      const im = new Image(); im.src = url; await im.decode();
      const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(im, 0, 0);
      const px = g.getImageData(2, 2, 1, 1).data;
      const all = g.getImageData(0, 0, c.width, c.height).data;
      let diff = 0;
      for (let i = 0; i < all.length; i += 4 * 53) if (Math.abs(all[i] - px[0]) + Math.abs(all[i + 1] - px[1]) + Math.abs(all[i + 2] - px[2]) > 24) diff++;
      return { w: im.naturalWidth, h: im.naturalHeight, bg: [px[0], px[1], px[2]], alpha: px[3], inked: diff };
    };
    for (const [name, [Comp, props]] of Object.entries(cases)) {
      for (const theme of ['light', 'dark']) {
        try {
          const t0 = performance.now();
          const url = await to(Comp, props, { width: 800, height: 400, theme, pixelRatio: 1 });
          const info = await corner(url);
          out.images[`${name}-${theme}`] = { ...info, ms: Math.round(performance.now() - t0), url };
        } catch (e) { out.errors.push(`${name}-${theme}: ${e.message}`); }
      }
    }
    try { await to(C.LineChart, { series: [] }, {}); out.errors.push('un gráfico sin datos debería rechazar'); } catch (e) { out.emptyRejects = e.message; }
    try { await to(C.Sparkline, { y: [1, 2, 3] }, {}); out.errors.push('Sparkline debería rechazar'); } catch (e) { out.sparkRejects = e.message; }
    out.themeAfter = document.documentElement.getAttribute('data-theme');
    out.themeBefore = before.theme;
    out.leakedInstances = countInst() - n0;
    out.leakedNodes = document.body.children.length - kids0;
    return out;
  });
  for (const e of res.errors) fail(`[${tag}] chartToDataUrl: ${e}`);
  for (const [name, info] of Object.entries(res.images)) {
    const dark = name.endsWith('dark');
    const want = dark ? [0x16, 0x1b, 0x1a] : [255, 255, 255];
    const bgOk = info.alpha === 255 && info.bg.every((v, i) => Math.abs(v - want[i]) <= 2);
    if (info.w !== 800 || info.h !== 400) fail(`[${tag}] ${name}: tamaño ${info.w}×${info.h}`);
    if (!bgOk) fail(`[${tag}] ${name}: fondo ${info.bg} (α ${info.alpha}), se esperaba ${want}`);
    if (info.inked < 200) fail(`[${tag}] ${name}: imagen casi vacía (${info.inked})`);
    if (tag === '1280-light') await writeFile(join(outDir, `charts-export-${name}.png`), Buffer.from(info.url.split(',')[1], 'base64'));
  }
  if (res.themeAfter !== res.themeBefore) fail(`[${tag}] chartToDataUrl cambió el tema de la página`);
  if (res.leakedInstances !== 0 || res.leakedNodes !== 0) fail(`[${tag}] chartToDataUrl deja restos: ${res.leakedInstances} instancias, ${res.leakedNodes} nodos`);
  if (!res.emptyRejects) fail(`[${tag}] chartToDataUrl no rechaza un gráfico vacío`);
  if (!res.sparkRejects) fail(`[${tag}] chartToDataUrl no rechaza un componente sin lienzo`);
  const times = Object.entries(res.images).map(([k, v]) => `${k} ${v.ms} ms`).join(', ');
  ok(`[${tag}] chartToDataUrl en los dos temas para ${Object.keys(res.images).length / 2} componentes (${times}); vacío → «${res.emptyRejects}»`);
}

// Entradas raras: nada debe lanzar; cada caso acaba en un gráfico o en «Sin datos».
async function edgeCases(page, tag) {
  const res = await page.evaluate(async () => {
    const { html, render } = window.__preact;
    const C = window.__charts;
    const host = document.createElement('div');
    host.style.cssText = 'width:480px;margin:0 auto';
    document.body.appendChild(host);
    const f32 = (a) => Float32Array.from(a), f64 = (a) => Float64Array.from(a);
    const day = (i) => Date.UTC(2027, 0, 1 + i);
    const t = f64([0, 1, 2, 3, 4].map(day));
    const rnd = (() => { let s = 7; return () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; }; })();
    const cases = [
      ['abanico de un paso', C.FanChart, { times: f64([day(0)]), bands: { p: [5, 50, 95], values: [f32([1]), f32([2]), f32([3])] } }, 'plot'],
      ['abanico con NaN', C.FanChart, { times: t, bands: { p: [5, 50, 95], values: [f32([1, NaN, 1, 1, 1]), f32([2, 2, NaN, 2, 2]), f32([3, 3, 3, NaN, 3])] }, mean: f32([2, 2, 2, 2, 2]), samplePaths: [f32([1, 2, 3, 2, 1]), f32([1])], showPaths: true }, 'plot'],
      ['abanico solo con mediana', C.FanChart, { times: t, bands: { p: [50], values: [f32([1, 2, 3, 2, 1])] } }, 'plot'],
      ['abanico plano con paso elegido', C.FanChart, { times: t, bands: { p: [25, 50, 75], values: [f32([5, 5, 5, 5, 5]), f32([5, 5, 5, 5, 5]), f32([5, 5, 5, 5, 5])] }, selectedStep: 2, onStepSelect() {} }, 'plot'],
      ['abanico con percentiles sueltos', C.FanChart, { times: t, bands: { p: [10, 50, 90, 97], values: [f32([1, 1, 1, 1, 1]), f32([2, 2, 2, 2, 2]), f32([3, 3, 3, 3, 3]), f32([4, 4, 4, 4, 4])] }, history: { t: f64([day(-3), day(-2), day(-1)]), y: f64([2, NaN, 2.2]) }, selectedStep: 99 }, 'plot'],
      ['abanico todo NaN', C.FanChart, { times: t, bands: { p: [5, 95], values: [f32([NaN, NaN, NaN, NaN, NaN]), f32([NaN, NaN, NaN, NaN, NaN])] } }, 'empty'],
      ['abanico sin props', C.FanChart, {}, 'empty'],
      ['línea de un punto', C.LineChart, { series: [{ name: 'a', t: f64([day(0)]), y: f64([3]) }] }, 'plot'],
      ['línea constante en logarítmica', C.LineChart, { series: [{ name: 'a', t, y: f64([3, 3, 3, 3, 3]) }], logScale: true }, 'plot'],
      ['línea con huecos, negativos y marcas rotas', C.LineChart, { series: [{ name: 'a', t, y: f64([1, NaN, -2, NaN, 4]) }, { name: 'b', t, y: [NaN, NaN, NaN, NaN, NaN] }, null], logScale: true, marks: [{ t: t[2], label: 'marca' }, { t: NaN, label: 'rota' }, null], bandsY: [{ from: -1, to: 1, label: 'franja' }, { from: NaN, to: 2 }] }, 'plot'],
      ['línea con nueve series', C.LineChart, { series: Array.from({ length: 9 }, (_, k) => ({ name: `Serie con nombre largo ${k + 1}`, t, y: f64([k, k + 1, k + 0.5, k + 2, k + 1]) })) }, 'plot'],
      ['línea con énfasis', C.LineChart, { series: [{ name: 'a', t, y: f64([1, 2, 3, 2, 1]), emphasis: true }, { name: 'b', t, y: f64([2, 1, 2, 1, 2]) }], percent: true }, 'plot'],
      ['línea sin props', C.LineChart, {}, 'empty'],
      ['histograma de un valor', C.Histogram, { values: f64([3]) }, 'plot'],
      ['histograma de constantes', C.Histogram, { values: f64([2, 2, 2, 2]), markers: [{ x: 2, label: 'm' }, { x: NaN, label: 'rota' }] }, 'plot'],
      ['histograma con infinitos', C.Histogram, { values: [1, 2, Infinity, -Infinity, NaN, 3, 2, 2], compare: { name: 'c', values: [] }, curves: [{ name: 'k', x: [], y: [] }, null] }, 'plot'],
      ['histograma con intervalos dados', C.Histogram, { bins: { edges: [0, 1, 3, 10], counts: [5, 0, 2] }, curves: [{ name: 'k', x: [0, 5, 10], y: [0.1, 0.2, 0.05] }], unit: 'MWh' }, 'plot'],
      ['histograma con rango', C.Histogram, { values: Float64Array.from({ length: 500 }, rnd), range: [-0.1, 0.1], compare: { name: 'otra', values: Float64Array.from({ length: 80 }, rnd) }, percent: true }, 'plot'],
      ['histograma sin props', C.Histogram, {}, 'empty'],
      ['cuantil-cuantil constante', C.QQPlot, { sample: f64([1, 1, 1, 1, 1, 1]) }, 'plot'],
      ['cuantil-cuantil mínimo', C.QQPlot, { sample: [1, 2, 3, 4] }, 'plot'],
      ['cuantil-cuantil con teórica inservible', C.QQPlot, { sample: [1, 2, 3, 4, 5, 6, 7, 8], theoretical: [1] }, 'empty'],
      ['cuantil-cuantil grande', C.QQPlot, { sample: Float64Array.from({ length: 30000 }, rnd) }, 'plot'],
      ['autocorrelación sin n', C.AcfChart, { acf: [1, 0.5, 0.2] }, 'plot'],
      ['autocorrelación con NaN', C.AcfChart, { acf: [1, NaN, 0.3], n: 10, compare: { name: 'x', acf: [1] } }, 'plot'],
      ['autocorrelación larga', C.AcfChart, { acf: Array.from({ length: 400 }, (_, i) => Math.cos(i / 5) * Math.exp(-i / 80)), n: 5000, maxLag: 300 }, 'plot'],
      ['autocorrelación vacía', C.AcfChart, { acf: [1] }, 'empty'],
      ['matriz 1×1', C.Heatmap, { labels: ['a'], matrix: [[1]] }, 'plot'],
      ['matriz con NaN y fuera de rango', C.Heatmap, { labels: ['a', 'b', 'con un nombre larguísimo que no cabe en ningún sitio'], matrix: [[1, NaN, 2], [NaN, 1, -3], [2, -3, 1]], onCellClick() {}, selected: [0, 2] }, 'plot'],
      ['matriz incompleta', C.Heatmap, { labels: ['a', 'b'], matrix: [[1]] }, 'empty'],
      ['dispersión de un punto', C.ScatterChart, { x: [1], y: [2], fitLine: true, highlightTails: true }, 'plot'],
      ['dispersión de puntos iguales', C.ScatterChart, { x: [1, 1, 1], y: [2, 2, 2], fitLine: true }, 'plot'],
      ['dispersión con colas', C.ScatterChart, { x: Float64Array.from({ length: 60 }, rnd), y: Float64Array.from({ length: 60 }, rnd), highlightTails: true, fitLine: { slope: 1, intercept: 0, label: 'identidad' }, percent: true }, 'plot'],
      ['dispersión con NaN', C.ScatterChart, { x: [NaN, 1], y: [2, NaN] }, 'empty'],
      ['barras con negativos y NaN', C.BarChart, { categories: ['a', 'b', 'c'], values: [-1, 2, NaN], errorLow: [-2, 1, 0], errorHigh: [0, 3, 1], compare: { name: 'c', values: [0, NaN, 1] } }, 'plot'],
      ['barra única en horizontal', C.BarChart, { categories: ['una categoría con un nombre muy largo que hay que recortar'], values: [0], horizontal: true }, 'plot'],
      ['barras negativas en horizontal', C.BarChart, { categories: ['a', 'b', 'c', 'd'], values: [-3, -1, 2, 4], horizontal: true, highlight: 'c', unit: '€' }, 'plot'],
      ['barras todo NaN', C.BarChart, { categories: ['a'], values: [NaN] }, 'empty'],
      ['minigráfico de un punto', C.Sparkline, { y: [1] }, 'spark'],
      ['minigráfico con huecos', C.Sparkline, { y: [NaN, 1, NaN, 2, 3, NaN] }, 'spark'],
      ['minigráfico largo', C.Sparkline, { y: Float64Array.from({ length: 20000 }, rnd) }, 'spark'],
      ['gráfico suelto sin opción', C.EChart, { option: null }, 'any'],
      ['pequeños múltiplos vacíos', C.MultiLine, { panels: [] }, 'empty'],
    ];
    const boxes = cases.map(([name, Comp, props]) => {
      const box = document.createElement('div');
      host.appendChild(box);
      render(html`<${Comp} title=${name} ...${props} />`, box);
      return box;
    });
    await new Promise((r) => setTimeout(r, 700));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const out = [];
    cases.forEach(([name, , , want], i) => {
      const box = boxes[i];
      const got = box.querySelector('.chart-plot canvas') ? 'plot' : box.querySelector('.chart-empty') ? 'empty' : box.querySelector('.chart-spark') ? 'spark' : 'nothing';
      if (want !== 'any' && got !== want) out.push(`${name}: se esperaba ${want} y hay ${got}`);
      // tabla de datos: tampoco debe fallar
      const btn = [...box.querySelectorAll('.chart-btn')].find((b) => b.textContent === 'Ver datos');
      if (btn) btn.click();
    });
    await new Promise((r) => setTimeout(r, 300));
    let tables = 0;
    boxes.forEach((box) => { if (box.querySelector('.chart-table')) tables++; });
    boxes.forEach((box) => render(null, box));
    host.remove();
    return { n: cases.length, problems: out, tables };
  });
  for (const p of res.problems) fail(`[${tag}] caso límite · ${p}`);
  if (res.tables < 20) fail(`[${tag}] casos límite: solo ${res.tables} tablas de datos`);
  ok(`[${tag}] ${res.n} casos límite sin errores (${res.tables} tablas de datos abiertas)`);
}

// El tema del sistema (prefers-color-scheme) cuando la página no fija data-theme.
async function systemThemeCheck() {
  const context = await browser.newContext({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 1, colorScheme: 'dark', timezoneId: 'Pacific/Auckland' });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') fail(`[sistema] consola: ${m.text()}`); });
  page.on('pageerror', (e) => fail(`[sistema] excepción: ${e.message}`));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__galleryReady === true, null, { timeout: 20000 });
  await page.click('#theme-auto');
  await settle(page, 400);
  const probe = () => page.evaluate(() => {
    const plot = document.querySelector('#fan .chart-plot');
    const inst = window.echarts.getInstanceByDom(plot);
    return { dark: window.__chartPalette().dark, surface: window.__chartPalette().surface, label: inst.getOption().yAxis[0].axisLabel.color, attr: document.documentElement.getAttribute('data-theme') };
  });
  const a = await probe();
  await page.emulateMedia({ colorScheme: 'light' });
  await settle(page, 400);
  const b = await probe();
  if (!a.dark || a.attr !== null || b.dark || a.label === b.label) fail(`[sistema] los gráficos no siguen prefers-color-scheme: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
  else ok(`[sistema] sin data-theme, los gráficos siguen el tema del sistema: ${a.surface} → ${b.surface}`);
  // Con el navegador en otra zona horaria, las marcas del eje siguen cayendo en medianoches UTC
  // (los tiempos son hora de pared codificada como UTC).
  const tz = await page.evaluate(() => {
    const plot = document.querySelector('#line .chart-plot');
    const inst = window.echarts.getInstanceByDom(plot);
    const ticks = inst.getModel().getComponent('xAxis', 0).axis.scale.getTicks().map((t) => t.value);
    const inner = ticks.slice(1, -1);
    return { offsetMin: new Date().getTimezoneOffset(), n: inner.length, bad: inner.filter((v) => v % 86400000 !== 0).length };
  });
  if (tz.offsetMin === 0 || !tz.n || tz.bad) fail(`[sistema] las marcas del eje temporal no caen en UTC: ${JSON.stringify(tz)}`);
  else ok(`[sistema] navegador a UTC${tz.offsetMin < 0 ? '+' : '−'}${Math.abs(tz.offsetMin) / 60}: ${tz.n} marcas del eje, todas a medianoche UTC`);
  await context.close();
}

async function perfCheck(page, tag) {
  await page.locator('#perf').scrollIntoViewIfNeeded();
  const rows = await page.evaluate(() => window.__measure());
  for (const r of rows) {
    const line = `[${tag}] ${r.label}: ${Math.round(r.ms)} ms`;
    if (r.ms > 1000) fail(`${line} (más de un segundo)`); else ok(line);
  }
  await settle(page, 300);
  // coste de mover el paso seleccionado en el abanico grande (interacción)
  const upd = await page.evaluate(async () => {
    const plot = document.querySelector('#perf .chart-plot');
    const inst = window.echarts.getInstanceByDom(plot);
    const r = plot.getBoundingClientRect();
    const once = (x) => new Promise((res) => {
      const t0 = performance.now();
      inst.dispatchAction({ type: 'dataZoom', start: x, end: x + 30 });
      const done = () => { inst.off('finished', done); res(performance.now() - t0); };
      inst.on('finished', done);
    });
    const a = []; for (const x of [5, 20, 40, 60]) a.push(await once(x));
    inst.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    return { zoom: a.reduce((s, v) => s + v, 0) / a.length, w: Math.round(r.width) };
  });
  ok(`[${tag}] abanico de 2.160 pasos: repintar tras un zoom ≈ ${Math.round(upd.zoom)} ms (lienzo de ${upd.w} px)`);
  // coste de mover el paso seleccionado en el abanico de la galería: de la pulsación al último repintado
  const fan = page.locator('#fan .chart-plot').first();
  await fan.scrollIntoViewIfNeeded();
  const fb = await fan.boundingBox();
  const sel = [];
  for (const f of [0.5, 0.62, 0.7, 0.8]) {
    await fan.evaluate((plot) => {
      const inst = window.echarts.getInstanceByDom(plot);
      const zr = inst.getZr();
      window.__sel = { t0: 0, last: 0 };
      const onClick = () => { window.__sel.t0 = performance.now(); zr.off('click', onClick); };
      zr.on('click', onClick);
      const done = () => { if (window.__sel.t0) window.__sel.last = performance.now() - window.__sel.t0; };
      inst.on('finished', done);
      setTimeout(() => inst.off('finished', done), 700);
    });
    if (page.viewportSize().width < 600) await page.touchscreen.tap(fb.x + fb.width * f, fb.y + fb.height * 0.4); else await page.mouse.click(fb.x + fb.width * f, fb.y + fb.height * 0.4);
    await page.waitForTimeout(750);
    const v = await page.evaluate(() => window.__sel.last);
    if (v > 0) sel.push(v);
  }
  if (!sel.length) fail(`[${tag}] no se pudo medir el cambio de paso`);
  else ok(`[${tag}] abanico de 90 pasos: de pulsar a quedar repintado con el nuevo paso ≈ ${Math.round(sel.reduce((a, c) => a + c, 0) / sel.length)} ms (máx. ${Math.round(Math.max(...sel))} ms)`);
  await page.locator('#fan .card').first().screenshot({ path: join(outDir, `charts-${tag}-fan-selected.png`) });
  await page.locator('#perf').screenshot({ path: join(outDir, `charts-${tag}-perf.png`) });
  return rows;
}

try {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    for (const theme of ['light', 'dark']) {
      const { context, page, tag } = await openGallery(viewport, theme);
      console.log(`\n${viewport.width}×${viewport.height} · ${theme === 'dark' ? 'oscuro' : 'claro'}`);
      await structuralChecks(page, tag);
      await screenshots(page, tag);
      await interactions(page, tag, viewport.width < 600);
      await exportCheck(page, tag);
      if (theme === 'light') await perfCheck(page, tag);
      if (viewport.width > 600) await edgeCases(page, tag);
      // cambio de tema en caliente: los gráficos se repintan sin errores
      await page.click(theme === 'dark' ? '#theme-light' : '#theme-dark');
      await settle(page, 400);
      await structuralChecks(page, `${tag}→${theme === 'dark' ? 'claro' : 'oscuro'}`);
      // al desmontar no quedan instancias de ECharts
      const left = await page.evaluate(() => {
        window.__unmount = true;
        const app = document.getElementById('app');
        return import('../vendor/htm-preact.js').then(({ render }) => { render(null, app); return document.querySelectorAll('[_echarts_instance_]').length; });
      });
      if (left > 3) fail(`[${tag}] quedan ${left} instancias de ECharts tras desmontar`); else ok(`[${tag}] desmontaje limpio (${left} instancias fuera de la galería)`);
      await context.close();
    }
  }
  console.log('\nTema del sistema');
  await systemThemeCheck();
} catch (err) {
  fail(`la prueba se interrumpió: ${err.stack || err}`);
} finally {
  await browser.close();
  if (server) server.kill();
}

if (problems.length) {
  console.error(`\n${problems.length} problema(s).`);
  process.exit(1);
}
console.log(`\nTodo correcto. Capturas en ${outDir}`);
