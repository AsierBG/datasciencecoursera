// Prueba en navegador de la pestaña Modelo (Modelos → Modelo).
//
//   node tests/e2e/modelo.e2e.mjs [--only 1280-light,390-dark] [--parallel]
//
// En cada tamaño y tema, con el proyecto de ejemplo:
//   1. un futuro: las siete decisiones enseñan la propuesta del consejero y su evidencia;
//      volatilidad a constante y vuelta; saltos (la volatilidad pasa a constante y las
//      innovaciones a normales, con su aviso); calibrar; un modelo clásico; recalibrar;
//      comparar con otros modelos y elegir un candidato (la senda central ya decidida se conserva);
//      red de seguridad del consejero; senda central manual y anclada a una curva (a mano y pegando
//      dos columnas); justificación; ir a Validación;
//   2. una serie diaria con valores negativos: propuesta sin modelo, logaritmos desactivados,
//      decidir sobre la propuesta sin adoptarla, volver a ella y calibrar, componentes estacionales
//      válidos y ajustes entre media y estacionalidad;
//   3. una variable sin histórico definida como proceso con parámetros a mano y otra como
//      distribución; una variable determinista constante y como curva;
//   4. se generan trayectorias con todo ello (el motor entiende lo que escriben los formularios);
//   5. el informe metodológico recoge la justificación escrita y las variables definidas por criterio.
// Tras cada paso se comprueba el estado (model, fit, notes, decisions). Falla con cualquier
// error de consola. Capturas en tests/.tmp/modelo-<tamaño>-<tema>-*.png.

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
const close = (a, b, tol = 1e-9) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

/** Elementos de la columna de trabajo que se salen por la derecha (fuera de zonas con scroll propio). */
function overflowing(page) {
  return page.evaluate(() => {
    const work = document.querySelector('.work');
    if (!work) return ['no hay .work'];
    const limit = work.getBoundingClientRect().right + 1;
    const out = [];
    for (const el of work.querySelectorAll('*')) {
      if (el.closest('.table-wrap, .chart-plot, .chart-scroll, .sr-only, .chart-sr, .math-block, .mdl-eqs dd, .tabs, .varpick, .katex')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > limit) out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}#${el.id} (+${Math.round(r.right - limit)} px)`);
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
  page.setDefaultTimeout(20000);
  const snap = (name) => shot(page, `modelo-${cfg.tag}-${name}`);
  const pause = (ms = 700) => page.waitForTimeout(ms);
  /** La variable (sin arrays grandes), la última decisión y el número de decisiones. */
  const peek = (id) => page.evaluate((vid) => {
    const s = window.__riesgoLab.getState();
    const v = s.project.variables.find((x) => x.id === vid);
    const d = s.project.decisions;
    return { model: v.model, fit: v.fit, notes: v.notes, advice: v.advice, last: d[d.length - 1], nDecisions: d.length, tab: s.ui.variableTab,
      busy: Object.keys(s.runtime.busy), candidates: (s.runtime.candidates[vid]?.value || []).map((c) => ({ name: c.name, spec: c.spec, bic: c.summary?.bic ?? null, rank: c.rank ?? null, error: c.error || null })) };
  }, id);
  const openTab = async (id) => {
    await page.evaluate((vid) => window.__riesgoLab.navigate('modelos', { variableId: vid, variableTab: 'modelo' }), id);
    await pause(400);
  };
  const openDecision = async (block) => {
    if (await page.locator(`#decision-${block}`).getAttribute('aria-expanded') !== 'true') await page.click(`#decision-${block}`);
    await page.waitForSelector(`#decision-${block}-body`);
  };
  const fill = async (sel, text) => { await page.fill(sel, text); await pause(120); };

  try {
    await goto(page, 'modelos');
    await page.waitForSelector('.toast', { state: 'detached', timeout: 15000 }).catch(() => {});
    const ids = await page.evaluate(() => window.__riesgoLab.getState().project.variables.map((v) => v.id));
    const gas = ids[1];

    // ═══ 1 · Un futuro del ejemplo ═══
    await openTab(gas);
    await page.waitForSelector('#modelo-estado');
    let st = await peek(gas);
    const proposal = st.advice.name;
    check(st.model.vol === 'garch' && !!st.fit, `el futuro arranca calibrado con ${proposal}`);
    check(await page.locator('#modelo-estado').getAttribute('data-state') === 'ok', 'la línea de estado dice que está calibrado');
    check(/propuesta del consejero/i.test(await page.locator('#modelo-estado').innerText()), 'y que el modelo actual es la propuesta del consejero');
    check(await page.locator('.mdl-decision').count() === 7, 'hay siete decisiones');
    check(await page.locator('.mdl-decision[data-status="advisor"]').count() === 7, 'las siete coinciden con el consejero y lo dicen');
    const order = await page.$$eval('.mdl-decision', (els) => els.map((e) => e.dataset.block).join(','));
    check(order === 'transform,mean,seasonality,vol,dist,jumps,drift', `en el orden pedido (${order})`);
    await snap('01-decisiones-cerradas');

    await openDecision('vol');
    check(/GARCH/.test(await page.locator('#decision-vol-body .mdl-advisor').innerText()), 'la decisión de volatilidad enseña el razonamiento del consejero');
    check(await page.locator('#decision-vol-body .mdl-advisor .evidence li').count() >= 2, 'con su lista de evidencias');
    check(await page.locator('#opt-vol-garch').getAttribute('aria-checked') === 'true', 'la opción elegida es GARCH(1,1)');
    check(await page.locator('#opt-vol-garch .recommend-tag').count() === 1, 'y lleva la etiqueta «propuesta»');
    check(await page.locator('#opt-vol [role="radio"]').count() === 5, 'se ofrecen las cinco volatilidades');
    await page.locator('#decision-vol-body details.explain summary').first().click();
    check(/Elígela cuando/.test(await page.locator('#decision-vol-body details.explain').first().innerText()), 'la explicación de cada opción dice cuándo elegirla');
    await page.locator('#decision-vol-body details.explain summary').first().click();

    // volatilidad → constante y vuelta
    await page.click('#opt-vol-const');
    st = await peek(gas);
    check(st.model.vol === 'const' && st.fit === null && st.model.params === null, 'volatilidad constante: cambia el modelo y se invalida la calibración');
    check(st.last.key === 'vol' && st.last.choice === 'const' && st.last.scope === `variable:${gas}` && /proponía/.test(st.last.detail), `queda anotado en decisiones («${st.last.title}»)`);
    check(await page.locator('.mdl-decision[data-block="vol"]').getAttribute('data-status') === 'own', 'la tarjeta pasa a «decisión tuya»');
    check(await page.locator('.mdl-note.is-needed #nota-vol').count() === 1, 'y la justificación se destaca');
    check(await page.locator('#modelo-estado').getAttribute('data-state') === 'pending' && await page.locator('#modelo-calibrar').isVisible(), 'el siguiente paso visible es calibrar');
    await snap('02-volatilidad-constante');
    await page.click('#opt-vol-garch');
    st = await peek(gas);
    check(st.model.vol === 'garch' && st.last.choice === 'garch' && /Coincide/.test(st.last.detail), 'de vuelta a GARCH: anotado como coincidente con la propuesta');
    check(await page.locator('.mdl-decision[data-block="vol"]').getAttribute('data-status') === 'advisor', 'la tarjeta vuelve a «propuesta del consejero»');

    // saltos → la volatilidad pasa a constante y las innovaciones a normales
    await openDecision('jumps');
    await page.click('#opt-jumps-on');
    st = await peek(gas);
    check(st.model.jumps === true && st.model.vol === 'const' && st.model.dist === 'normal', 'con saltos: volatilidad constante e innovaciones normales');
    const adj = await page.locator('#ajustes-jumps').innerText();
    check(/volatilidad pasa a constante/.test(adj) && /innovaciones pasan a normales/.test(adj), 'el aviso de ajuste automático lo explica');
    check(st.last.key === 'jumps' && st.last.choice === 'true', 'decisión de saltos anotada');
    await snap('03-saltos');

    // calibrar
    await page.click('#modelo-calibrar');
    await page.waitForSelector('#modelo-calibrado', { timeout: 90000 });
    st = await peek(gas);
    check(!!st.fit && !!st.model.params && !!st.fit.params.jump, 'calibrado: hay parámetros, incluidos los de salto');
    check(await page.locator('#modelo-calibrado table tbody tr').count() === 5, 'la tabla tiene c, σ y los tres parámetros de salto');
    check(/Saltos por año/i.test(await page.locator('#modelo-calibrado .stats').innerText()), 'las cifras principales incluyen los saltos por año');
    check(await page.locator('#modelo-calibrado .mdl-eqs .katex').count() >= 5, 'las ecuaciones se pintan con KaTeX');
    await snap('04-calibrado-saltos');

    // modelo clásico y recalibrar
    await page.click('#preset-gbm');
    st = await peek(gas);
    check(st.model.transform === 'log' && st.model.mean === 'rw' && st.model.vol === 'const' && st.model.dist === 'normal' && st.model.jumps === false, 'el clásico GBM fija sus bloques');
    check(st.fit === null && st.last.key === 'modelo' && st.last.choice === 'gbm' && st.last.source === 'usuario', 'queda sin calibrar y anotado como elección del usuario');
    check(await page.locator('#preset-gbm').getAttribute('aria-pressed') === 'true', 'el selector marca el clásico actual');
    await page.click('#modelo-calibrar');
    await page.waitForSelector('#modelo-calibrado', { timeout: 60000 });
    st = await peek(gas);
    check(!!st.fit && st.fit.nParams === 2, 'recalibrado: dos parámetros (c y σ)');
    check(close(st.fit.derived.annualVol, st.fit.params.sigma * Math.sqrt(252), 1e-9), 'volatilidad anualizada = σ por paso × √252');
    const shown = await page.locator('#modelo-calibrado .stats .stat').first().innerText();
    const pctText = (st.fit.derived.annualVol * 100).toFixed(1).replace('.', ',');
    check(shown.includes(pctText) && /anualizada/i.test(shown), `la cifra grande es la volatilidad anualizada (${pctText} %)`);
    check((await page.locator('#fit-nobs').innerText()).replace(/\D/g, '') === String(st.fit.nObs), 'los estadísticos del ajuste salen de la calibración');

    // comparar con otros modelos y elegir uno
    await page.click('#comparar-ejecutar');
    await page.waitForSelector('#candidatos [id^="elegir-"]', { timeout: 180000 });
    await page.waitForFunction((vid) => !window.__riesgoLab.getState().runtime.busy[`cand:${vid}`], gas, { timeout: 180000 });
    st = await peek(gas);
    const ok = st.candidates.filter((c) => c.bic !== null);
    check(ok.length >= 3, `se calibran ${ok.length} candidatos`);
    // Clasificados por BIC; EWMA (sin volatilidad de largo plazo) va al final, sin puesto.
    const ranked = ok.filter((c) => c.rank !== null);
    const aside = ok.filter((c) => c.rank === null);
    check(ranked.length >= 3 && ranked.every((c, i) => i === 0 || c.bic >= ranked[i - 1].bic), 'los clasificados van ordenados por BIC');
    check(aside.every((c) => /EWMA/i.test(c.name)) && ok.slice(ranked.length).every((c) => c.rank === null), `lo que queda fuera de la clasificación es EWMA y va al final (${aside.length})`);
    check(await page.locator('#candidatos .mdl-cand').count() === st.candidates.length, 'una fila por candidato');
    check(await page.locator('#candidatos .mdl-health .pill').count() >= ok.length, 'con píldoras de salud de los residuos');
    check(await page.locator('#candidatos .mdl-cand[data-current="true"]').count() === 1, 'el modelo actual está marcado');
    check(/BIC/.test(await page.locator('#candidatos .mdl-cand').first().innerText()) && /Distancia al mejor/.test(await page.locator('#candidatos .mdl-cand').first().innerText()), 'cada fila da parámetros, verosimilitud, AIC, BIC y distancia al mejor');
    await snap('05-comparar');
    const btn = page.locator('#candidatos [id^="elegir-"]').first();
    const idx = Number((await btn.getAttribute('id')).split('-')[1]);
    const target = st.candidates[idx];
    await btn.click();
    st = await peek(gas);
    check(st.model.vol === target.spec.vol && st.model.dist === target.spec.dist && st.model.mean === target.spec.mean, `se adopta el candidato elegido (${target.name})`);
    check(!!st.fit && close(st.fit.bic, target.bic, 1e-9) && !!st.model.params, 'ya calibrado, con su BIC');
    check(st.last.key === 'modelo' && /Se elige el modelo/.test(st.last.title), 'elección anotada');
    check(await page.locator('#modelo-calibrado').count() === 1, 'se enseña el modelo calibrado sin volver a calibrar');

    // red de seguridad del consejero: si adoptó otro modelo porque la propuesta no calibraba, la pestaña lo cuenta
    const differing = await page.locator('.mdl-decision[data-status="own"], .mdl-decision[data-status="forced"]').count();
    await page.evaluate(async (vid) => {
      const { updateVariable } = await import('/src/ui/store.js');
      const { specName } = await import('/src/engine/advisor.js');
      updateVariable(vid, (x) => { x.advice.fallback = { from: x.advice.name, to: specName(x.model), reason: 'La persistencia de la volatilidad quedó pegada a su límite.' }; });
    }, gas);
    await pause(300);
    if (differing > 0) {
      check(await page.locator('.mdl-decision[data-status="fallback"]').count() === differing, 'red de seguridad: las decisiones cambiadas se marcan como ajuste del consejero');
      check(/pegada a su límite/.test(await page.locator('.work').innerText()) && /no se pudo calibrar con garantías/.test(await page.locator('#modelo-estado').innerText()), 'y se explica por qué no se quedó la propuesta inicial');
    }
    await page.evaluate(async (vid) => {
      const { updateVariable } = await import('/src/ui/store.js');
      updateVariable(vid, (x) => { delete x.advice.fallback; });
    }, gas);
    await pause(300);
    check(await page.locator('.mdl-decision[data-status="fallback"]').count() === 0, 'sin red de seguridad, vuelven a ser decisiones del usuario');

    // senda central: manual y curva
    await openDecision('drift');
    await page.click('#drift-manual');
    if (st.model.mean === 'rw') {
      await fill('#drift-anual', '5');
      await pause(800);
      st = await peek(gas);
      check(st.model.drift.mode === 'manual' && close(st.model.drift.annual, st.model.transform === 'log' ? 0.05 : 5, 1e-12), 'senda manual: 5 % al año se guarda como 0,05 en logaritmos');
    } else {
      await fill('#drift-nivel', '45');
      await pause(800);
      st = await peek(gas);
      check(st.model.drift.mode === 'manual' && st.model.drift.level === 45, 'senda manual: nivel de largo plazo en unidades de la variable');
    }
    check(st.last.key === 'drift' && st.last.choice === 'manual', 'decisión de senda central anotada');
    // elegir otro candidato no se lleva por delante la senda central ya decidida
    const manualDrift = JSON.stringify([st.model.drift.mode, st.model.drift.annual, st.model.drift.level]);
    const other = page.locator('#candidatos [id^="elegir-"]').first();
    const otherSpec = st.candidates[Number((await other.getAttribute('id')).split('-')[1])].spec;
    await other.click();
    st = await peek(gas);
    if (otherSpec.mean === 'rw') check(JSON.stringify([st.model.drift.mode, st.model.drift.annual, st.model.drift.level]) === manualDrift && st.model.vol === otherSpec.vol, 'al elegir otro candidato se conserva la senda central manual');
    const fitBefore = JSON.stringify(st.fit.params);
    await page.click('#drift-curve');
    st = await peek(gas);
    check(st.model.drift.mode === 'curve' && st.model.drift.curve.points.length === 1, 'curva: se siembra con el último dato');
    await page.click('#curva-anadir');
    await fill('#curva-fecha-1', '2027-06-30');
    await fill('#curva-valor-1', '40,5');
    await pause(800);
    st = await peek(gas);
    check(st.model.drift.curve.points.length === 2 && st.model.drift.curve.points[1].v === 40.5 && st.model.drift.curve.points[1].t === Date.UTC(2027, 5, 30), 'se añade un punto a mano');
    await page.click('#curva-pegar-abrir');
    await page.fill('#curva-pegar', 'Fecha\tPrecio\nene-27\t41,2\nfeb-27\t40,1\n31/03/2027\t39,75');
    await page.click('#curva-pegar-usar');
    await pause(800);
    st = await peek(gas);
    const pts = st.model.drift.curve.points;
    check(pts.length === 3 && pts[0].t === Date.UTC(2027, 0, 1) && pts[0].v === 41.2 && pts[2].t === Date.UTC(2027, 2, 31) && pts[2].v === 39.75, 'se pegan dos columnas (la cabecera se ignora)');
    await page.click('#curva-interp-step');
    if (st.model.transform === 'log') await page.click('#curva-ancla-mean');
    st = await peek(gas);
    check(st.model.drift.curve.interp === 'step' && (st.model.transform !== 'log' || st.model.drift.curve.anchor === 'mean'), 'interpolación en escalón y anclaje de la media');
    check(JSON.stringify(st.fit.params) === fitBefore && await page.locator('#modelo-calibrado').count() === 1, 'cambiar la senda central no invalida la calibración');
    check(/no obliga a recalibrar/.test(await page.locator('#decision-drift-body').innerText()), 'y la pantalla lo dice');
    check(await page.locator('#decision-drift-body canvas').count() >= 1, 'se dibuja la curva frente al histórico');
    await snap('06-senda-curva');

    // justificación
    await openDecision('vol');
    await fill('#nota-vol', 'Con este horizonte prefiero no depender del régimen de volatilidad actual.');
    await pause(900);
    st = await peek(gas);
    check(st.notes.vol === 'Con este horizonte prefiero no depender del régimen de volatilidad actual.', 'la justificación se guarda en notes');
    await page.click('#decisiones-abrir');
    await pause(900);
    check(await page.locator('.mdl-decision[data-open="true"]').count() === 7, '«Abrir todas» despliega las siete');
    let over = await overflowing(page);
    check(over.length === 0, `nada se sale de la columna${over.length ? `: ${over.join('; ')}` : ''}`);
    await snap('07-todo-abierto');
    await page.click('#decisiones-abrir');

    // ir a Validación
    await page.click('#modelo-validar');
    st = await peek(gas);
    check(st.tab === 'validacion', '«Ver si el modelo funciona» lleva a Validación');

    // ═══ 2 · Una serie diaria con valores negativos (el spot diario menos un coste fijo) ═══
    const spot = await page.evaluate(async () => {
      const a = await import('/src/ui/actions.js');
      const { items } = await a.loadExampleDataset('spot_diario');
      const it = items[0];
      it.name = 'Margen spot';
      it.symbol = 'Margen';
      it.category = 'spread';
      it.series = { ...it.series, y: Float64Array.from(it.series.y, (v) => v - 25) };
      return a.addHistoricalVariables([it])[0];
    });
    await openTab(spot);
    await page.waitForSelector('#modelo-adoptar', { timeout: 60000 });
    st = await peek(spot);
    check(st.model === null, 'la variable nueva no tiene modelo');
    check(await page.locator('.recommend .mdl-steps li').count() === 7, 'la propuesta resume las siete decisiones');
    check(await page.locator('.mdl-decision[data-status="preview"]').count() === 7, 'las decisiones enseñan la propuesta');
    await openDecision('transform');
    check(await page.locator('#opt-transform-log').isDisabled() && /cero o negativo/.test(await page.locator('#opt-transform-log').innerText()), 'logaritmos desactivados, con el motivo en palabras');
    check(await page.locator('#preset-gbm').isDisabled(), 'los clásicos en logaritmos también');
    await snap('08-propuesta-spot');
    // decidir sobre la propuesta sin adoptarla: el modelo nace de la propuesta y se cambia ese bloque
    await openDecision('dist');
    const proposedDist = await page.locator('#opt-dist [role="radio"][aria-checked="true"]').getAttribute('id');
    const otherDist = proposedDist === 'opt-dist-normal' ? 't' : 'normal';
    const before = st.nDecisions;
    await page.click(`#opt-dist-${otherDist}`);
    st = await peek(spot);
    check(!!st.model && st.model.dist === otherDist && st.model.transform === 'none' && st.fit === null, 'elegir una opción sobre la propuesta crea el modelo a partir de ella y cambia ese bloque');
    check(st.nDecisions === before + 2 && st.last.key === 'dist', 'quedan anotados el punto de partida y la decisión');
    check(await page.locator('#modelo-estado').getAttribute('data-state') === 'pending' && /innovaciones/.test(await page.locator('#modelo-estado').innerText()), 'la línea de estado dice en qué se aparta y que falta calibrar');
    await page.click('#modelo-volver-propuesta');
    await page.waitForSelector('#modelo-calibrado', { timeout: 240000 });
    st = await peek(spot);
    check(!!st.fit && st.model.transform === 'none', `propuesta adoptada y calibrada (${st.fit ? st.advice.fallback ? st.advice.fallback.to : st.advice.name : '—'})`);
    check(st.nDecisions > 0 && /consejero/.test(st.last.source), 'anotada como decisión del consejero');
    await openDecision('mean');
    await openDecision('seasonality');
    if (st.model.mean !== 'rw') {
      await page.click('#opt-mean-rw');
      st = await peek(spot);
      check(st.model.mean === 'rw' && st.model.seasonality === null && st.model.drift.mode !== 'hist', 'paseo aleatorio: sin estacionalidad y senda sin tendencia');
    }
    await page.click('#opt-seasonality-on');
    st = await peek(spot);
    check(st.model.mean === 'ar1' && !!st.model.seasonality && st.model.seasonality.components.length >= 1, `activar la estacionalidad pasa la media a reversión (${st.model.seasonality?.components.join('+')})`);
    check(/media pasa a reversión/.test(await page.locator('#ajustes-seasonality').innerText()), 'con su aviso de ajuste');
    check(await page.locator('#seas-hod').isDisabled() && !(await page.locator('#seas-dow').isDisabled()), 'a frecuencia diaria no hay perfil horario; sí semanal');
    await page.locator('label[for="seas-trend"]').click();
    st = await peek(spot);
    check(st.model.seasonality.trend === true && /se extrapola/.test(await page.locator('#decision-seasonality-body').innerText()), 'tendencia lineal: activada con su advertencia');
    await page.locator('label[for="seas-trend"]').click();
    await snap('09-estacionalidad');
    await page.click('#modelo-calibrar');
    await page.waitForSelector('#modelo-calibrado', { timeout: 120000 });
    st = await peek(spot);
    check(!!st.fit && !!st.fit.params.seasonal && Number.isFinite(st.fit.derived.halfLife), 'calibrado con estacionalidad y reversión');
    check(/Semivida/i.test(await page.locator('#modelo-calibrado .stats').innerText()) && /Nivel de largo plazo/i.test(await page.locator('#modelo-calibrado .stats').innerText()), 'se leen la semivida y el nivel de largo plazo');
    check(await page.locator('#modelo-calibrado canvas').count() >= 1, 'y se dibuja el patrón estacional estimado');
    over = await overflowing(page);
    check(over.length === 0, `nada se sale de la columna${over.length ? `: ${over.join('; ')}` : ''}`);
    await snap('10-calibrado-estacional');

    // ═══ 3 · Variables sin histórico ═══
    const [proc, dist, det] = await page.evaluate(async () => {
      const a = await import('/src/ui/actions.js');
      return [
        a.addParametricVariable({ name: 'Garantías de origen', unit: '€/MWh' }),
        a.addParametricVariable({ name: 'Coste de desvíos', unit: '€/MWh' }),
        a.addDeterministicVariable({ name: 'Peaje de acceso', unit: '€/MWh', value: 3 }),
      ];
    });

    // proceso con parámetros a mano
    await openTab(proc);
    await page.waitForSelector('#modelo-sin-historico');
    check(await page.locator('.mdl-decision').count() === 0 && await page.locator('#tipo-iid').getAttribute('aria-checked') === 'true', 'sin histórico: formulario propio, de partida una distribución');
    await page.click('#tipo-dynamic');
    await fill('#manual-inicio', '80');
    await fill('#manual-vol', '40');
    await page.click('#manual-media-ar1');
    await fill('#manual-nivel', '70');
    await fill('#manual-semivida', '30');
    await page.locator('label[for="manual-colas"]').click();
    await fill('#manual-nu', '6');
    await snap('11-proceso-manual');
    await page.click('#manual-guardar');
    await page.waitForSelector('#manual-confirmacion', { timeout: 30000 });
    st = await peek(proc);
    const phi = 2 ** (-1 / 30);
    check(st.model.family === 'dynamic' && st.model.paramsSource === 'manual' && st.model.transform === 'log' && st.model.mean === 'ar1' && st.model.dist === 't' && st.model.start.value === 80, 'proceso manual guardado');
    check(close(st.model.params.sigma, 0.4 / Math.sqrt(252), 1e-12) && close(st.model.params.phi, phi, 1e-12) && close(st.model.params.c, Math.log(70) * (1 - phi), 1e-12) && st.model.params.nu === 6, 'conversión a parámetros por paso: σ, φ, c y ν');
    check(st.model.drift.mode === 'manual' && st.model.drift.level === 70, 'el nivel de largo plazo queda como senda central manual');
    check(!!st.fit && close(st.fit.derived.annualVol, 0.4, 1e-9) && close(st.fit.derived.halfLife, 30, 1e-9) && close(st.fit.derived.longRunLevel, 70, 1e-9), 'el motor devuelve las mismas cifras: 40 %, 30 sesiones y 70');
    check(st.last.key === 'modelo' && st.last.choice === 'manual' && st.last.scope === `variable:${proc}`, 'anotado en decisiones');
    await page.click('#manual-media-rw');
    await fill('#manual-deriva', '5');
    await page.click('#manual-guardar');
    await page.waitForFunction((vid) => { const v = window.__riesgoLab.getState().project.variables.find((x) => x.id === vid); return v.model.mean === 'rw' && v.fit && v.fit.spec.mean === 'rw'; }, proc, { timeout: 30000 });
    st = await peek(proc);
    check(close(st.model.params.c, 0.05 / 252, 1e-12) && st.model.params.phi === 1 && st.model.drift.mode === 'manual' && close(st.model.drift.annual, 0.05, 1e-12), 'paseo aleatorio con deriva: c = 0,05 / 252');
    check(close(st.fit.derived.annualDrift, 0.05, 1e-9), 'y el motor devuelve una deriva anual del 5 %');
    over = await overflowing(page);
    check(over.length === 0, `nada se sale de la columna${over.length ? `: ${over.join('; ')}` : ''}`);
    await snap('12-proceso-confirmado');

    // distribución sin memoria
    await openTab(dist);
    await page.waitForSelector('#iid-dist');
    await page.selectOption('#iid-dist', 'triangular');
    await fill('#iid-a', '40');
    await fill('#iid-c', '95');
    await fill('#iid-b', '90');
    check(await page.locator('#iid-guardar').isDisabled() && await page.locator('#modelo-sin-historico .notice.warn').count() >= 1, 'parámetros imposibles: se enseña el error y no deja guardar');
    await fill('#iid-c', '55');
    await page.waitForSelector('#modelo-sin-historico canvas');
    await page.click('#iid-draw-perPath');
    await snap('13-distribucion');
    await page.click('#iid-guardar');
    st = await peek(dist);
    check(st.model.family === 'iid' && st.model.iid.dist === 'triangular' && st.model.iid.draw === 'perPath', 'distribución guardada: triangular, un valor por trayectoria');
    check(JSON.stringify(st.model.iid.params) === JSON.stringify({ min: 40, mode: 55, max: 90 }), `con los nombres de parámetro del núcleo (${JSON.stringify(st.model.iid.params)})`);
    check(st.last.choice === 'iid:triangular', 'anotado en decisiones');

    // determinista
    await openTab(det);
    await page.waitForSelector('#modelo-determinista');
    check(await page.inputValue('#det-valor') === '3', 'determinista: arranca con su valor constante');
    await fill('#det-valor', '4,5');
    await page.click('#det-guardar');
    st = await peek(det);
    check(st.model.family === 'det' && st.model.det.value === 4.5 && st.model.det.points === null, 'constante guardada');
    await page.click('#det-tipo-curve');
    await fill('#det-curva-fecha-0', '2027-01-01');
    await fill('#det-curva-valor-0', '5');
    await page.click('#det-curva-anadir');
    await fill('#det-curva-fecha-1', '2027-07-01');
    await fill('#det-curva-valor-1', '6');
    await page.click('#det-interp-step');
    await page.waitForSelector('#modelo-determinista canvas');
    await snap('14-determinista');
    await page.click('#det-guardar');
    st = await peek(det);
    check(st.model.det.points.length === 2 && st.model.det.points[1].t === Date.UTC(2027, 6, 1) && st.model.det.points[1].v === 6 && st.model.det.interp === 'step', 'curva determinista guardada en escalón');
    check(st.last.choice === 'det' && /curva de 2 puntos/.test(st.last.title), 'anotado en decisiones');

    // ═══ 4 · El motor entiende todo lo anterior ═══
    const gen = await page.evaluate(async (vars) => {
      const a = await import('/src/ui/actions.js');
      a.setRequest({ nPaths: 300, nSteps: 60 });
      try {
        const out = await a.generate();
        const kinds = Object.fromEntries(out.recipe.variables.map((v) => [v.id, v.kind]));
        const sv = out.summary.variables;
        const detValues = out.recipe.variables.find((v) => v.id === vars.det).values;
        return { ok: true, kinds, n: out.recipe.variables.length, procMedian: sv[vars.proc].bands.values[4][0], distLast: Array.from(sv[vars.dist].last.slice(0, 50)), detFirst: detValues[0] };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }, { proc, dist, det });
    check(gen.ok, `se generan trayectorias con todas las variables${gen.ok ? ` (${gen.n})` : `: ${gen.error}`}`);
    if (gen.ok) {
      check(gen.kinds[proc] === 'dynamic' && gen.kinds[dist] === 'iid' && gen.kinds[det] === 'det', 'cada variable entra en la receta con su tipo');
      check(gen.procMedian > 60 && gen.procMedian < 105, `el proceso manual parte de su valor inicial (mediana del primer paso: ${gen.procMedian?.toFixed(2)})`);
      check(gen.distLast.every((x) => x >= 40 && x <= 90), 'la triangular se sortea entre su mínimo y su máximo');
      check(gen.detFirst === 5 || gen.detFirst === 6, `la determinista sigue su curva (${gen.detFirst})`);
    }

    // ═══ 5 · Lo decidido llega al informe metodológico ═══
    const md = await page.evaluate(async () => {
      try {
        const a = await import('/src/ui/actions.js');
        const r = await import('/src/engine/report.js');
        return r.renderMarkdown(await a.getReport());
      } catch (e) {
        return `ERROR: ${e.message}`;
      }
    });
    check(!md.startsWith('ERROR') && md.includes('prefiero no depender del régimen de volatilidad actual'), `el informe cita la justificación escrita${md.startsWith('ERROR') ? ` (${md})` : ''}`);
    check(md.includes('Garantías de origen') && md.includes('Coste de desvíos') && md.includes('Peaje de acceso'), 'y recoge las variables definidas por criterio');
  } catch (e) {
    fails.push(`excepción: ${e.message.split('\n')[0]}`);
    log(`FALLO excepción: ${e.message}`);
    try { await snap('fallo'); } catch { /* nada */ }
  }
  const errors = [...new Set(app.errors)];
  if (errors.length) { fails.push(`${errors.length} errores de consola`); for (const e of errors.slice(0, 10)) log(`CONSOLA ${e.slice(0, 300)}`); }
  await app.close();
  return fails;
}

let failed = 0;
const results = args.includes('--parallel') ? await Promise.all(configs.map(run)) : [];
if (!args.includes('--parallel')) for (const c of configs) results.push(await run(c));
results.forEach((fails, i) => {
  failed += fails.length;
  console.log(`\n${configs[i].tag}: ${fails.length ? `${fails.length} FALLOS` : 'todo correcto'}`);
  for (const f of fails) console.log(`  - ${f}`);
});
process.exit(failed ? 1 : 0);
