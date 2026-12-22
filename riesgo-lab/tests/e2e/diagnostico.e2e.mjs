// Prueba en navegador de la pestaña Diagnóstico (Modelos → Diagnóstico).
//
//   node tests/e2e/diagnostico.e2e.mjs [--solo 1280-light] [--rapido]
//
// Para cada tamaño (1280 × 900 y 390 × 844) y tema (claro y oscuro):
//   1. Abre el ejemplo guiado y recorre el diagnóstico de los tres futuros. Se generaron con
//      volatilidad GARCH y colas t: la pestaña debe decir que la volatilidad viene en rachas,
//      que las colas son gruesas, que no hay patrón de calendario y que la serie vaga sin ancla.
//   2. Crea un segundo proyecto con el spot horario real (por la pantalla Datos si ya ofrece
//      los datos de ejemplo; si no, con los módulos de /src/ui/) y comprueba que la pestaña
//      habla de patrón horario y semanal, de valores negativos y de movimientos extremos.
//   3. Comprueba la mecánica: plegar y desplegar, ir del resumen a la sección, el cuadro
//      ADF × KPSS, los botones que llevan a la pestaña Modelo y que nada se sale de la pantalla.
// En el primer recorrido, además: series degeneradas (muy corta, constante) y una serie
// cuartohoraria de 35.040 puntos, que no debe bloquear la pestaña.
// Falla si hay errores de consola. Capturas en tests/.tmp/diagnostico-*.png.

import { openApp, goto, shot } from './helpers.mjs';

const args = process.argv.slice(2);
const val = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const only = val('--solo', null);
const quick = args.includes('--rapido');

const SECTIONS = ['serie', 'nivel', 'variaciones', 'volatilidad', 'saltos', 'calendario', 'memoria'];
const failures = [];
let checks = 0;

function check(cond, message, tag) {
  checks += 1;
  if (!cond) { failures.push(`[${tag}] ${message}`); console.log(`  ✗ ${message}`); }
  return !!cond;
}

/** Espera a que el diagnóstico esté pintado y no queden gráficos por dibujar. */
async function settled(page, { toasts = true } = {}) {
  await page.waitForSelector('#diag-resumen', { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelector('.dg-skel') && !document.querySelector('#diagnostico[aria-busy="true"]'), null, { timeout: 90000 });
  if (toasts) await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(350);
}

async function findings(page) {
  return page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.dg-finding')].map((li) => [li.dataset.key, {
    tone: li.dataset.tone,
    pill: li.querySelector('.pill')?.textContent.trim() || '',
    detail: li.querySelector('.dg-finding-detail')?.textContent.trim() || '',
  }])));
}

async function openAll(page) {
  const label = (await page.textContent('#diag-abrir-todas')).trim();
  if (/Abrir/.test(label)) await page.click('#diag-abrir-todas');
  await page.waitForFunction((n) => document.querySelectorAll('.dg-sec.open').length === n, SECTIONS.length, { timeout: 15000 });
  await settled(page, { toasts: false });
}

/** Nada debe sobresalir de la columna de trabajo ni forzar scroll horizontal de la página. */
async function overflow(page) {
  return page.evaluate(() => {
    const root = document.querySelector('#diagnostico');
    if (!root) return ['no existe #diagnostico'];
    const limit = root.getBoundingClientRect().right + 1.5;
    const out = [];
    for (const el of root.querySelectorAll('*')) {
      if (el.closest('.table-wrap, .dg-cross-wrap, .chart-body, .math-block, .katex, svg')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > limit) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} (+${Math.round(r.right - limit)} px)`);
      if (out.length >= 5) break;
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`la página mide ${document.documentElement.scrollWidth} px de ancho`);
    return out;
  });
}

async function selectVariable(page, index) {
  await page.locator('.varpick-item').nth(index).click();
  await page.waitForFunction((i) => {
    const s = window.__riesgoLab.getState();
    const v = s.project.variables[i];
    return v && s.ui.variableId === v.id && document.querySelector('#diagnostico')?.dataset.variable === v.id;
  }, index, { timeout: 90000 });
  await settled(page);
}

/** Comprobaciones de mecánica comunes a cualquier serie con el diagnóstico completo. */
async function mechanics(page, tag) {
  // Por defecto: resumen y dos primeras secciones abiertas (o lo que se dejó abierto antes).
  check(await page.locator('.dg-sec').count() === SECTIONS.length, 'hay siete secciones', tag);
  check(await page.locator('.dg-finding').count() >= 8, 'el resumen lista los hallazgos', tag);

  // Del resumen a la sección: la abre si estaba plegada.
  if (await page.getAttribute('#diag-toggle-volatilidad', 'aria-expanded') === 'true') await page.click('#diag-toggle-volatilidad');
  check(await page.locator('#diag-body-volatilidad').count() === 0, 'una sección plegada no monta su cuerpo (ni sus gráficos)', tag);
  await page.click('#diag-hallazgo-volatilidad');
  await page.waitForSelector('#diag-body-volatilidad', { timeout: 5000 });
  check(await page.getAttribute('#diag-toggle-volatilidad', 'aria-expanded') === 'true', 'pulsar un hallazgo abre su sección', tag);

  await openAll(page);
  const charts = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.dg-sec')].map((s) => [s.id.replace('diag-', ''), {
    frames: s.querySelectorAll('.chart-frame').length, canvases: s.querySelectorAll('canvas').length,
    verdicts: s.querySelectorAll('.verdict').length, implies: s.querySelectorAll('.dg-implies').length,
  }])));
  for (const id of SECTIONS) {
    const c = charts[id] || {};
    check(c.frames >= 1 || id === 'calendario', `la sección «${id}» tiene gráficos (${c.frames})`, tag);
    check(c.verdicts >= 1 || id === 'calendario', `la sección «${id}» tiene veredictos (${c.verdicts})`, tag);
    check(c.implies === 1, `la sección «${id}» dice qué implica para el modelo`, tag);
  }
  // El cuadro ADF × KPSS marca como mucho una casilla, y coincide con los dos veredictos.
  const cross = await page.evaluate(() => ({
    on: [...document.querySelectorAll('#diag-cruce td.on')].map((td) => td.dataset.cell),
    h0: [...document.querySelectorAll('.dg-h0-text')].map((e) => e.textContent),
    meta: [...document.querySelectorAll('.dg-h0 .verdict-meta')].map((e) => e.textContent),
  }));
  check(cross.on.length <= 1, 'el cuadro ADF × KPSS marca una sola casilla', tag);
  check(cross.h0.length === 2 && /raíz unitaria/.test(cross.h0[0]) && /estacionaria/.test(cross.h0[1]), 'cada contraste enseña su hipótesis de partida (ADF: raíz unitaria; KPSS: estacionaria)', tag);
  if (cross.on.length === 1 && cross.meta.length === 2) {
    const adf = /H0 rechazada/.test(cross.meta[0]);
    const kpss = /H0 rechazada/.test(cross.meta[1]);
    const expected = adf ? (kpss ? 'both' : 'yes') : (kpss ? 'no' : 'none');
    check(cross.on[0] === expected, `la casilla marcada (${cross.on[0]}) corresponde a los dos contrastes (${expected})`, tag);
  }
  const over = await overflow(page);
  check(over.length === 0, `nada se sale de la columna: ${over.join('; ')}`, tag);

  // El pie del resumen adelanta la propuesta y lleva hasta ella.
  const teaser = (await page.textContent('#diag-resumen .card-foot')).trim();
  const proposalName = (await page.textContent('#diag-propuesta .recommend-head strong')).trim();
  check(teaser.includes(proposalName), `el resumen adelanta la propuesta del consejero («${proposalName}»)`, tag);
  await page.click('#diag-ver-propuesta');
  const t0 = Date.now();
  const arrived = await page.waitForFunction(() => { const r = document.querySelector('#diag-propuesta').getBoundingClientRect(); return r.top < window.innerHeight && r.bottom > 0; }, null, { timeout: 5000 }).then(() => true, () => false);
  check(arrived, `«Ver por qué» lleva a la propuesta (${Date.now() - t0} ms)`, tag);

  // «Cómo leerlo» se despliega.
  const how = page.locator('#diag-nivel .verdict details').first();
  await how.locator('summary').click();
  check(await how.evaluate((d) => d.open && d.textContent.length > 80), '«Cómo leerlo» se abre con su texto', tag);
  await how.locator('summary').click();

  // «Ver esa decisión» lleva a la pestaña Modelo.
  await page.click('#diag-ver-volatilidad');
  check(await page.evaluate(() => window.__riesgoLab.getState().ui.variableTab) === 'modelo', '«Ver esa decisión» abre la pestaña Modelo', tag);
  // Si la pestaña Modelo ya pinta sus decisiones, el foco debe quedar en la de volatilidad (solo informativo:
  // esa pestaña es de otro módulo y puede no mostrarlas todavía).
  const landed = await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'decision-vol', null, { timeout: 1600 }).then(() => true, () => false);
  if (!landed) console.log('  (la pestaña Modelo no ofrece #decision-vol: el botón se queda al principio de la pestaña)');
  await page.getByRole('tab', { name: /Diagnóstico/ }).click();
  await settled(page, { toasts: false });
  check(await page.locator('.dg-sec.open').count() === SECTIONS.length, 'al volver se conservan las secciones abiertas', tag);
  await page.click('#diag-ir-modelo');
  check(await page.evaluate(() => window.__riesgoLab.getState().ui.variableTab) === 'modelo', '«Ir a decidir el modelo» abre la pestaña Modelo', tag);
  await page.getByRole('tab', { name: /Diagnóstico/ }).click();
  await settled(page, { toasts: false });
  check(await page.locator('#ia-diagnostico').count() === 1 || await page.locator('.aibox.off').count() === 1, 'hay cajetín de IA (o su aviso si Claude no está disponible)', tag);
}

/** Segundo proyecto con el spot horario: primero por la interfaz; si no se puede, por código. */
async function hourlyProject(page) {
  let via = 'interfaz';
  try {
    await goto(page, 'inicio');
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click({ timeout: 4000 });
    await page.getByRole('button', { name: 'Crear un proyecto vacío' }).click({ timeout: 4000 });
    await page.fill('#nuevo-proyecto-nombre', 'Spot horario (prueba del diagnóstico)', { timeout: 4000 });
    await page.getByRole('button', { name: 'Crear proyecto', exact: true }).click({ timeout: 4000 });
    await page.waitForFunction(() => { const s = window.__riesgoLab.getState(); return s.project && s.project.variables.length === 0 && s.ui.route === 'datos'; }, null, { timeout: 8000 });
    await page.click('#datos-abrir-ejemplos', { timeout: 5000 });
    await page.click('#ejemplo-spot_horario', { timeout: 8000 });
    await page.waitForFunction(() => window.__riesgoLab.getState().project.variables.some((v) => v.freq === 'H' && v.seriesId), null, { timeout: 30000 });
  } catch (e) {
    via = `código (la interfaz no lo permitió: ${String(e.message).split('\n')[0].slice(0, 90)})`;
    await page.evaluate(async () => {
      const actions = await import('/src/ui/actions.js');
      const storage = await import('/src/ui/storage.js');
      const s = window.__riesgoLab.getState();
      if (!s.project || s.project.variables.length > 0) await storage.createProject('Spot horario (prueba del diagnóstico)', 'Proyecto creado por la prueba');
      const { items } = await actions.loadExampleDataset('spot_horario');
      actions.addHistoricalVariables(items);
    });
  }
  await goto(page, 'modelos');
  await page.waitForFunction(() => window.__riesgoLab.getState().ui.variableTab !== undefined, null, { timeout: 5000 });
  if (await page.evaluate(() => window.__riesgoLab.getState().ui.variableTab) !== 'diagnostico') await page.getByRole('tab', { name: /Diagnóstico/ }).click();
  await settled(page);
  return via;
}

/** Añade al proyecto abierto series hechas a mano (para los casos límite y el de rendimiento). */
async function addSynthetic(page) {
  await page.evaluate(async () => {
    const actions = await import('/src/ui/actions.js');
    const DAY = 86400000;
    const t0 = Date.UTC(2025, 0, 1);
    const mk = (n, step, f) => ({ t: Float64Array.from({ length: n }, (_, i) => t0 + i * step), y: Float64Array.from({ length: n }, (_, i) => f(i)) });
    let s = 20260101;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const gauss = () => { let u = 0; for (let i = 0; i < 12; i++) u += rnd(); return u - 6; };
    let x = 0;
    const qh = mk(35040, 900000, (i) => {
      const hod = (i % 96) / 96;
      const dow = (Math.floor(i / 96) + 2) % 7;
      x = 0.97 * x + 6 * gauss() + (rnd() < 0.002 ? 80 * gauss() : 0);
      return 70 + 30 * Math.sin(2 * Math.PI * (hod - 0.3)) - 18 * Math.exp(-((hod - 0.55) ** 2) / 0.01) - (dow >= 5 ? 12 : 0) + x;
    });
    actions.addHistoricalVariables([
      { series: { ...mk(6, DAY, (i) => 10 + (i % 3)), freq: 'D' }, name: 'Serie muy corta', unit: '€', category: 'other' },
      { series: { ...mk(40, DAY, () => 5), freq: 'D' }, name: 'Serie constante', unit: '€', category: 'other' },
      { series: { ...qh, freq: 'QH' }, name: 'Cuartohoraria de un año', unit: '€/MWh', category: 'spot' },
    ]);
    window.__long = [];
    try {
      window.__obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); });
      window.__obs.observe({ entryTypes: ['longtask'] });
    } catch { /* sin medida */ }
  });
}

async function run({ width, height, theme }, first) {
  const tag = `${width}-${theme}`;
  console.log(`\n── ${width} × ${height}, tema ${theme === 'dark' ? 'oscuro' : 'claro'} ──`);
  const app = await openApp({ example: true, width, height, theme });
  const { page } = app;
  try {
    // 1 · Los tres futuros del ejemplo
    await goto(page, 'modelos');
    if (await page.evaluate(() => window.__riesgoLab.getState().ui.variableTab) !== 'diagnostico') await page.getByRole('tab', { name: /Diagnóstico/ }).click();
    const symbols = await page.evaluate(() => window.__riesgoLab.getState().project.variables.map((v) => v.symbol));
    check(symbols.length === 3, 'el ejemplo tiene tres variables', tag);
    for (let i = 0; i < symbols.length; i++) {
      await selectVariable(page, i);
      const f = await findings(page);
      const sym = symbols[i];
      console.log(`  ${sym}: ${Object.entries(f).map(([k, v]) => `${k}=${v.pill}`).join(' · ')}`);
      check(/vaga sin ancla/.test(f.nivel?.pill), `${sym}: dice que vaga sin ancla (no revierte) — «${f.nivel?.pill}»`, tag);
      check(/rachas/.test(f.volatilidad?.pill) && f.volatilidad.tone === 'info', `${sym}: dice que la volatilidad viene en rachas — «${f.volatilidad?.pill}»`, tag);
      check(/colas gruesas/.test(f.colas?.pill), `${sym}: dice que las colas son gruesas — «${f.colas?.pill}»`, tag);
      check(/no se aprecia patrón/.test(f.calendario?.pill) && f.calendario.tone === 'neutral', `${sym}: no ve patrón de calendario — «${f.calendario?.pill}»`, tag);
      check(/admite logaritmos/.test(f.escala?.pill), `${sym}: admite logaritmos — «${f.escala?.pill}»`, tag);
      const head = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.dg-sec')].map((s) => [s.id.replace('diag-', ''), s.querySelector('.dg-sec-pill')?.textContent.trim()])));
      check(head.nivel === f.nivel.pill && head.volatilidad === f.volatilidad.pill, `${sym}: las cabeceras de sección repiten la respuesta del resumen`, tag);
      const proposal = (await page.textContent('#diag-propuesta .recommend-head strong')).trim();
      check(/GARCH/.test(proposal) && /t de Student/.test(proposal), `${sym}: la propuesta es un GARCH con colas t — «${proposal}»`, tag);
      if (i === 0) {
        await mechanics(page, tag);
        await page.locator('.main').evaluate((m) => { m.scrollTop = 0; });
        console.log('  captura', await shot(page, `diagnostico-${tag}-futuros-${sym}`));
      } else if (!quick) {
        console.log('  captura', await shot(page, `diagnostico-${tag}-futuros-${sym}`));
      }
    }

    // 2 · Spot horario real
    const via = await hourlyProject(page);
    console.log(`  proyecto horario creado por ${via}`);
    const h = await findings(page);
    console.log(`  Spot_h: ${Object.entries(h).map(([k, v]) => `${k}=${v.pill}`).join(' · ')}`);
    check(/patrón/.test(h.calendario?.pill) && /horario/.test(h.calendario.pill) && /semanal/.test(h.calendario.pill) && h.calendario.tone === 'info', `horario: ve patrón horario y semanal — «${h.calendario?.pill}»`, tag);
    check(/no admite logaritmos/.test(h.escala?.pill) && /negativos/.test(h.escala.detail), `horario: avisa de los valores negativos — «${h.escala?.pill}: ${h.escala?.detail}»`, tag);
    check(/saltos|extremos/.test(h.saltos?.pill) && h.saltos.tone === 'info' && /movimientos extremos/.test(h.saltos.detail), `horario: detecta el exceso de movimientos extremos — «${h.saltos?.pill}»`, tag);
    check(/vuelve a un nivel/.test(h.nivel?.pill), `horario: lee reversión a un nivel — «${h.nivel?.pill}»`, tag);
    await mechanics(page, `${tag}-horario`);
    const seasons = await page.evaluate(() => [...document.querySelectorAll('.dg-season')].map((s) => ({ comp: s.dataset.comp, pill: s.querySelector('.verdict .pill')?.textContent.trim(), frames: s.querySelectorAll('.chart-frame').length })));
    check(seasons.some((s) => s.comp === 'hod' && /patrón claro/.test(s.pill) && s.frames === 1), 'horario: el perfil por hora del día sale con su gráfico y «patrón claro»', tag);
    check(seasons.some((s) => s.comp === 'dow' && /patrón claro/.test(s.pill)), 'horario: el perfil por día de la semana sale como «patrón claro»', tag);
    check(await page.locator('#diag-nivel .notice').count() >= 1, 'horario: avisa de que los contrastes se hacen sin el patrón estacional', tag);
    await page.locator('.main').evaluate((m) => { m.scrollTop = 0; });
    console.log('  captura', await shot(page, `diagnostico-${tag}-horario`));

    // 3 · Casos límite y rendimiento (solo en el primer recorrido)
    if (first && !quick) {
      await addSynthetic(page);
      await page.waitForFunction(() => window.__riesgoLab.getState().project.variables.length === 4, null, { timeout: 10000 });
      for (const [index, name, file] of [[1, 'serie muy corta', 'corta'], [2, 'serie constante', 'constante']]) {
        await selectVariable(page, index);
        await openAll(page);
        const f = await findings(page);
        check(f.muestra?.tone === 'warn' && /muestra corta/.test(f.muestra.pill), `${name}: avisa de la muestra corta`, tag);
        check(/no se ha podido medir/.test(f.nivel?.pill), `${name}: el nivel queda como «no se ha podido medir», sin romperse`, tag);
        check(await page.locator('.dg-sec.open').count() === SECTIONS.length, `${name}: las siete secciones se abren`, tag);
        check((await page.locator('#diagnostico').textContent()).includes('no se ha podido calcular'), `${name}: lo no calculable se dice con discreción`, tag);
        console.log('  captura', await shot(page, `diagnostico-${tag}-${file}`));
      }
      // Serie cuartohoraria de 35.040 puntos: de pulsar la variable a tenerlo todo dibujado.
      await page.evaluate(() => { window.__long.length = 0; });
      const t0 = Date.now();
      await selectVariable(page, 3);
      await openAll(page);
      const ms = Date.now() - t0;
      const long = await page.evaluate(() => window.__long.slice());
      const worst = long.length ? Math.max(...long) : 0;
      console.log(`  35.040 puntos: todo dibujado en ${ms} ms; mayor bloqueo del hilo principal ${worst} ms (${long.length} tareas largas)`);
      check(ms < 20000, `35.040 puntos: la pestaña completa se dibuja en un tiempo razonable (${ms} ms)`, tag);
      check(worst < 1500, `35.040 puntos: ningún bloqueo largo del hilo principal (${worst} ms)`, tag);
      const q = await findings(page);
      check(/patrón horario/.test(q.calendario?.pill), `35.040 puntos: detecta el patrón horario sintético — «${q.calendario?.pill}»`, tag);
      const over = await overflow(page);
      check(over.length === 0, `35.040 puntos: nada se sale de la columna: ${over.join('; ')}`, tag);
      await page.locator('.main').evaluate((m) => { m.scrollTop = 0; });
      console.log('  captura', await shot(page, `diagnostico-${tag}-qh35k`));
    }
  } catch (e) {
    failures.push(`[${tag}] excepción: ${e.message.split('\n')[0]}`);
    console.log('  FALLO', e.message.split('\n')[0]);
    try { console.log('  captura', await shot(page, `diagnostico-${tag}-fallo`)); } catch { /* nada */ }
  }
  const errors = [...new Set(app.errors)];
  if (errors.length) {
    failures.push(`[${tag}] ${errors.length} errores de consola`);
    console.log('  ERRORES DE CONSOLA:');
    for (const e of errors.slice(0, 15)) console.log('   -', e.slice(0, 400));
  }
  await app.close();
}

const combos = [
  { width: 1280, height: 900, theme: 'light' },
  { width: 1280, height: 900, theme: 'dark' },
  { width: 390, height: 844, theme: 'light' },
  { width: 390, height: 844, theme: 'dark' },
].filter((c) => !only || `${c.width}-${c.theme}` === only);

let first = true;
for (const c of combos) {
  await run(c, first);
  first = false;
}

console.log(`\n${checks} comprobaciones, ${failures.length} fallos`);
for (const f of failures) console.log(' ✗', f);
process.exit(failures.length ? 1 : 0);
