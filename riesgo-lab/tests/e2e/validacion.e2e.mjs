// Prueba en navegador de la pestaña Validación (Modelos → Validación) con el proyecto de ejemplo.
//
//   node tests/e2e/validacion.e2e.mjs [--only 1280-light,390-dark] [--parallel]
//
// En cada tamaño y tema:
//   1. abre el ejemplo, entra en Validación de un futuro (GARCH con colas t) y comprueba el
//      panel de respuestas, la conclusión y los gráficos de residuos;
//   2. comprueba que el backtest no se lanza solo y que un horizonte imposible enseña el error del motor;
//   3. lanza un backtest pequeño (horizonte 10, 20 orígenes, 200 trayectorias) y comprueba los resultados;
//   4. cambia el modelo a volatilidad constante con innovaciones normales, recalibra y comprueba
//      que la pestaña avisa de las rachas de volatilidad y apunta a GARCH.
// Falla con cualquier error de consola. Capturas en tests/.tmp/validacion-<tamaño>-<tema>-*.png.

import { openApp, goto, shot } from './helpers.mjs';

const CONFIGS = [
  { tag: '1280-light', width: 1280, height: 900, theme: 'light' },
  { tag: '390-light', width: 390, height: 844, theme: 'light' },
  { tag: '1280-dark', width: 1280, height: 900, theme: 'dark' },
  { tag: '390-dark', width: 390, height: 844, theme: 'dark' },
];

const args = process.argv.slice(2);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const only = val('--only') ? val('--only').split(',') : null;
const configs = CONFIGS.filter((c) => !only || only.includes(c.tag));

/** Elementos de la pestaña que se salen por la derecha de su tarjeta (fuera de zonas con scroll propio). */
function overflowing(page) {
  return page.evaluate(() => {
    const out = [];
    for (const card of document.querySelectorAll('.val > *')) {
      const limit = card.getBoundingClientRect().right + 1;
      for (const el of card.querySelectorAll('*')) {
        if (el.closest('.table-wrap, .chart-plot, .chart-scroll, .sr-only, .chart-sr, .math-block')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > limit) out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} (+${Math.round(r.right - limit)} px)`);
      }
    }
    return [...new Set(out)].slice(0, 8);
  });
}

async function run(cfg) {
  const fails = [];
  const log = (m) => console.log(`[${cfg.tag}] ${m}`);
  const check = (cond, msg) => { if (!cond) fails.push(msg); log(`${cond ? 'ok   ' : 'FALLO'} ${msg}`); };
  const app = await openApp({ example: true, width: cfg.width, height: cfg.height, theme: cfg.theme });
  const { page } = app;
  const state = (fn, arg) => page.evaluate(fn, arg);
  try {
    await goto(page, 'modelos');
    const info = await state(() => {
      const s = window.__riesgoLab.getState();
      const v = s.project.variables[0];
      return { id: v.id, name: v.name, vol: v.model.vol, dist: v.model.dist, n: s.series[v.seriesId].y.length, nSteps: s.project.settings.nSteps };
    });
    check(info.vol === 'garch' && info.dist === 't', `el ejemplo arranca con GARCH y colas t (${info.vol}, ${info.dist})`);

    // ── 1. Residuos ──
    await page.getByRole('tab', { name: /Validación/ }).click();
    await page.waitForSelector('#val-residuos', { timeout: 15000 });
    await page.waitForSelector('#val-g-acf canvas', { timeout: 30000 });
    await page.waitForSelector('.toast', { state: 'detached', timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(700);
    check(await page.locator('#val-veredictos .val-q').count() === 3, 'el panel tiene tres respuestas');
    check(await page.locator('#val-veredictos .val-q .pill').count() === 3, 'cada respuesta lleva su píldora');
    const levels = await page.$$eval('#val-veredictos .val-q', (els) => els.map((e) => e.dataset.level));
    check(levels.every((l) => ['good', 'minor', 'info'].includes(l)), `con GARCH-t los residuos salen limpios (${levels.join(', ')})`);
    const concl = await page.locator('#val-conclusion').getAttribute('data-level');
    check(concl === 'good' || concl === 'minor', `la conclusión no encuentra nada evidente (${concl})`);
    check(await page.locator('#val-residuos #val-ir-modelo').count() === 0, 'sin problemas no se manda al usuario a cambiar el modelo');
    const shape = await page.locator('#val-q-forma').innerText();
    check(/t de Student/.test(shape) && /es lo esperado/.test(shape), 'con colas t se explica que Jarque–Bera rechace la normal');
    for (const [sel, min, what] of [['#val-g-tiempo canvas', 1, 'residuos en el tiempo'], ['#val-g-forma canvas', 2, 'histograma y QQ'],
      ['#val-g-acf canvas', 2, 'autocorrelación de z y de z²'], ['#val-g-vol canvas', 1, 'volatilidad condicional']]) {
      check(await page.locator(sel).count() >= min, `se dibuja: ${what}`);
    }
    check(/t de Student/.test(await page.locator('#val-g-forma').innerText()), 'el histograma y el QQ comparan con la t supuesta');
    check(await page.locator('.val .aibox').count() === 1, 'hay cajetín de Claude');
    check(await page.locator('.val-score-item').count() === 2, 'el marcador resume las dos pruebas');

    // ── 2. El backtest no se lanza solo; valores por defecto; error del motor ──
    check(await state(() => Object.keys(window.__riesgoLab.getState().runtime.backtests).length) === 0, 'el backtest no se lanza solo');
    check(await page.locator('#val-bt-resultado').count() === 0, 'sin validar no hay resultados');
    const defH = String(Math.max(1, Math.min(info.nSteps, Math.floor(info.n / 10))));
    check(await page.inputValue('#bt-horizon') === defH, `horizonte por defecto ${defH}`);
    check(await page.inputValue('#bt-origins') === '40' && await page.inputValue('#bt-paths') === '500', '40 orígenes y 500 trayectorias por defecto');
    check(await page.getAttribute('#bt-refit-5', 'aria-pressed') === 'true', 'recalibra cada 5 orígenes por defecto');
    await shot(page, `validacion-${cfg.tag}-1-residuos`);
    let over = await overflowing(page);
    check(over.length === 0, `nada se sale de su tarjeta (residuos)${over.length ? `: ${over.join(', ')}` : ''}`);

    await page.fill('#bt-horizon', String(Math.floor(info.n * 0.8)));
    await page.click('#bt-run');
    await page.waitForSelector('#bt-error', { timeout: 30000 });
    const err = await page.locator('#bt-error').innerText();
    check(/demasiado corto/.test(err) && /Baja el horizonte/.test(err), 'un horizonte imposible enseña el error del motor y qué cambiar');

    // ── 3. Backtest pequeño ──
    await page.fill('#bt-horizon', '10');
    await page.fill('#bt-origins', '20');
    await page.fill('#bt-paths', '200');
    await page.click('#bt-run');
    await page.waitForSelector('#val-bt-resultado[data-fresh="true"]', { timeout: 180000 });
    await page.waitForSelector('#bt-origenes canvas', { timeout: 15000 });
    await page.waitForTimeout(700);
    const bt = await state((id) => {
      const e = window.__riesgoLab.getState().runtime.backtests[id];
      return e ? { level: e.value.verdict.level, text: e.value.verdict.text, n: e.value.nOrigins, h: e.value.horizon, paths: e.value.nPaths,
        cov: e.value.coverage.map((c) => [c.nominal, c.empirical, c.misses, c.kupiec ? c.kupiec.pValue : null]), pitP: e.value.pitTest ? e.value.pitTest.pValue : null,
        notes: e.value.notes, busy: Object.keys(window.__riesgoLab.getState().runtime.busy) } : null;
    }, info.id);
    check(!!bt && bt.h === 10 && bt.n === 20 && bt.paths === 200, 'runtime.backtests guarda el resultado con la configuración pedida');
    log(`     backtest: ${bt ? `${bt.level} · ${bt.text} · cobertura ${JSON.stringify(bt.cov)} · PIT p=${bt.pitP} · notas ${JSON.stringify(bt.notes)}` : 'sin resultado'}`);
    check(await page.locator('#bt-error').count() === 0, 'el error anterior desaparece al validar bien');
    check((await page.locator('#bt-veredicto').innerText()).trim().length > 20, 'el veredicto encabeza los resultados');
    check(await page.locator('#bt-cobertura tbody tr').count() === 3, 'la tabla de cobertura tiene los tres intervalos');
    check(await page.locator('#bt-cobertura tbody .pill').count() === 3, 'cada intervalo lleva su píldora de Kupiec');
    check(await page.locator('#bt-cobertura tbody .pill').first().isVisible(), 'la píldora de Kupiec se ve sin desplazar la tabla');
    check(await page.locator('#bt-origenes canvas').count() >= 1 && await page.locator('#bt-pit canvas').count() >= 1, 'se dibujan los orígenes y el histograma PIT');
    check(await page.locator('#bt-pit .val-q').count() === 3, 'PIT, independencia y sesgo tienen su lectura');
    check(/no garantiza el futuro/i.test(await page.locator('#val-bt-resultado').innerText()), 'se dice qué significa superar la prueba');
    check(await page.locator('.val-score-item').nth(1).getAttribute('data-tone') !== 'neutral', 'el marcador refleja el backtest');
    await shot(page, `validacion-${cfg.tag}-2-backtest`);
    over = await overflowing(page);
    check(over.length === 0, `nada se sale de su tarjeta (backtest)${over.length ? `: ${over.join(', ')}` : ''}`);

    // ── 4. Volatilidad constante e innovaciones normales: deben quedar rachas ──
    await state(async (id) => {
      const a = await import('/src/ui/actions.js');
      a.setModelBlock(id, 'vol', 'const');
      a.setModelBlock(id, 'dist', 'normal');
    }, info.id);
    await page.waitForSelector('#val-vacio', { timeout: 10000 });
    check(await page.locator('#val-vacio #val-ir-modelo').count() === 1, 'sin calibrar: estado vacío con botón a la pestaña Modelo');
    await state(async (id) => { const a = await import('/src/ui/actions.js'); await a.fitVariable(id); }, info.id);
    await page.waitForSelector('#val-q-rachas[data-level="warn"]', { timeout: 60000 });
    await page.waitForSelector('#val-g-acf canvas', { timeout: 30000 });
    await page.waitForTimeout(700);
    const concl2 = await page.locator('#val-conclusion').innerText();
    check(/rachas de volatilidad/.test(concl2), 'la conclusión dice que quedan rachas de volatilidad');
    check(/GARCH/.test(concl2), 'y apunta a GARCH');
    check(await page.locator('#val-conclusion #val-ir-modelo').count() === 1, 'con botón a la pestaña Modelo');
    check(await page.locator('#val-g-vol').count() === 0, 'con volatilidad constante no hay gráfico de volatilidad condicional');
    check(await page.locator('#bt-stale').count() === 1, 'el backtest anterior se marca como de otro modelo');
    await shot(page, `validacion-${cfg.tag}-3-sin-garch`);
    over = await overflowing(page);
    check(over.length === 0, `nada se sale de su tarjeta (sin GARCH)${over.length ? `: ${over.join(', ')}` : ''}`);
    await page.click('#val-conclusion #val-ir-modelo');
    check(await state(() => window.__riesgoLab.getState().ui.variableTab) === 'modelo', 'el botón lleva a la pestaña Modelo');
  } catch (e) {
    fails.push(`excepción: ${e.message}`);
    log(`FALLO excepción: ${e.message}`);
    try { await shot(page, `validacion-${cfg.tag}-fallo`); } catch { /* nada */ }
  }
  const errors = [...new Set(app.errors)];
  if (errors.length) { fails.push(`${errors.length} errores de consola`); for (const e of errors.slice(0, 15)) log(`consola: ${e.slice(0, 400)}`); }
  await app.close();
  return fails;
}

let failed = 0;
if (args.includes('--parallel')) {
  const res = await Promise.all(configs.map(run));
  failed = res.reduce((a, f) => a + f.length, 0);
} else {
  for (const cfg of configs) failed += (await run(cfg)).length;
}
console.log(failed ? `\nValidación: ${failed} comprobaciones fallidas` : '\nValidación: todo en orden');
process.exit(failed ? 1 : 0);
