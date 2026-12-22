// Prueba de extremo a extremo de la pantalla Datos, con la aplicación real en Chromium.
//
//   node tests/e2e/datos.e2e.mjs                 las cuatro combinaciones + formatos + archivos grandes
//   node tests/e2e/datos.e2e.mjs --quick         solo 1280 claro y 390 oscuro
//   node tests/e2e/datos.e2e.mjs --only formatos (o: grandes, claude, 1280-light, 390-dark…)
//
// Recorrido principal (a 1280×900 y a 390×844, en claro y en oscuro): crea un proyecto vacío,
// carga dos archivos a la vez (tres futuros diarios y un spot horario), comprueba lo que la
// revisión dice haber entendido, edita un nombre y un símbolo, resuelve la mezcla de frecuencias
// (al importar o después, según la combinación), carga un ejemplo, recorta un periodo, añade una
// variable por parámetros y otra determinista y elimina una. Falla si hay errores de consola o si
// la pantalla desborda a lo ancho. Capturas en tests/.tmp/datos-*.png.

import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { openApp, goto, shot, startServer } from './helpers.mjs';
import { strToU8, zipSync } from '../../app/vendor/fflate.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const dataDir = join(root, 'app/data');
const fixtures = join(root, 'tests/io/fixtures');
const tmp = join(root, 'tests/.tmp');

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const quick = args.includes('--quick');

const problems = [];
const fail = (msg) => { problems.push(msg); console.error(`  ✗ ${msg}`); };
const ok = (msg) => console.log(`  ✓ ${msg}`);
const check = (cond, msg, detail = '') => { if (cond) ok(msg); else fail(`${msg}${detail ? ` — ${detail}` : ''}`); };

/** Resumen del proyecto abierto, leído del estado real de la aplicación. */
function snapshot(page) {
  return page.evaluate(() => {
    const s = window.__riesgoLab.getState();
    const p = s.project;
    return {
      route: s.ui.route, variableId: s.ui.variableId, variableTab: s.ui.variableTab,
      freq: p.settings.freq,
      decisions: p.decisions.map((d) => `${d.title} ${d.detail || ''}`),
      vars: p.variables.map((v) => {
        const ser = s.series[v.seriesId];
        return {
          id: v.id, name: v.name, symbol: v.symbol, unit: v.unit, kind: v.kind, freq: v.freq, nature: v.nature,
          family: v.model ? v.model.family : null, detValue: v.model && v.model.det ? v.model.det.value : null,
          n: ser ? ser.y.length : 0, first: ser ? ser.t[0] : null, last: ser ? ser.t[ser.t.length - 1] : null,
          seriesFreq: ser ? ser.freq : null, source: ser ? ser.source : null,
        };
      }),
    };
  });
}

const bySymbol = (snap, symbol) => snap.vars.find((v) => v.symbol === symbol);

/** Captura de la pantalla entera (la barra fija de la revisión se deja en su sitio natural). */
async function capture(page, name) {
  const tag = await page.addStyleTag({ content: '.imp-bar { position: static !important; } .toasts { display: none !important; }' });
  const file = await shot(page, name);
  await tag.evaluate((el) => el.remove());
  return file;
}

/** La pantalla no desborda a lo ancho y todo control de formulario tiene id. */
async function layoutChecks(page, tag, where) {
  const r = await page.evaluate(() => {
    const main = document.querySelector('.main');
    const doc = document.documentElement;
    const noId = [...document.querySelectorAll('.screen input, .screen select, .screen textarea')].filter((el) => !el.id).map((el) => el.outerHTML.slice(0, 90));
    const ids = [...document.querySelectorAll('.screen [id]')].map((el) => el.id);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    return { docOver: doc.scrollWidth - window.innerWidth, mainOver: main ? main.scrollWidth - main.clientWidth : 0, docTall: doc.scrollHeight - window.innerHeight, noId, dup: [...new Set(dup)] };
  });
  check(r.docOver <= 1 && r.mainOver <= 1, `[${tag}] ${where}: sin desbordamiento horizontal`, `documento +${r.docOver}px, zona de trabajo +${r.mainOver}px`);
  check(r.docTall <= 1, `[${tag}] ${where}: solo se desplaza la zona de trabajo, no el documento`, `documento +${r.docTall}px de alto`);
  check(r.noId.length === 0, `[${tag}] ${where}: todos los controles tienen id`, r.noId.join(' | '));
  check(r.dup.length === 0, `[${tag}] ${where}: no hay ids repetidos`, r.dup.join(', '));
}

async function newProject(page, name) {
  await page.getByRole('button', { name: 'Crear un proyecto vacío' }).click();
  await page.fill('#nuevo-proyecto-nombre', name);
  await page.getByRole('button', { name: 'Crear proyecto' }).click();
  await page.waitForFunction(() => { const s = window.__riesgoLab.getState(); return s.project && s.ui.route === 'datos'; }, null, { timeout: 15000 });
  await page.waitForSelector('#datos-cargar');
}

const waitVars = (page, n) => page.waitForFunction((k) => window.__riesgoLab.getState().project.variables.length === k, n, { timeout: 20000 });
const waitAllFreq = (page, f) => page.waitForFunction((freq) => {
  const s = window.__riesgoLab.getState();
  return s.project.settings.freq === freq && s.project.variables.every((v) => !s.series[v.seriesId] || s.series[v.seriesId].freq === freq);
}, f, { timeout: 20000 });

// ── Recorrido principal ──────────────────────────────────────────────────────

async function mainScenario({ width, height, theme, resolveAt }) {
  const tag = `${width}-${theme}`;
  console.log(`\n${width}×${height} · ${theme === 'dark' ? 'oscuro' : 'claro'} · la mezcla de frecuencias se resuelve ${resolveAt === 'import' ? 'al importar' : 'después'}`);
  const app = await openApp({ width, height, theme });
  const { page } = app;
  try {
    await newProject(page, `Datos ${tag}`);
    const input = page.locator('#datos-archivos');
    check((await input.getAttribute('multiple')) !== null, `[${tag}] el selector de archivos admite varios a la vez`);
    check(/\.csv/.test(await input.getAttribute('accept')) && /\.xlsx/.test(await input.getAttribute('accept')) && /\.zip/.test(await input.getAttribute('accept')),
      `[${tag}] el selector acepta .csv, .txt, .xlsx y .zip`);
    check(/varios archivos a la vez/.test(await page.locator('#datos-cargar').innerText()), `[${tag}] la carga explica que valen varios archivos o uno con muchas columnas`);
    await layoutChecks(page, tag, 'proyecto vacío');
    await capture(page, `datos-${tag}-1-vacio`);

    // 1) Dos archivos a la vez.
    await input.setInputFiles([join(dataDir, 'futuros_sinteticos.csv'), join(dataDir, 'spot_es_horario.csv')]);
    await page.waitForSelector('#imp-revision', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('.imp-serie').length === 4, null, { timeout: 30000 });
    const found = await page.$$eval('.imp-serie', (els) => els.map((e) => `${e.dataset.n}:${e.dataset.freq}`));
    check(found.join(' ') === '780:B 780:B 780:B 17518:H', `[${tag}] la revisión muestra 3 + 1 series con sus datos y frecuencias`, found.join(' '));
    const t0 = await page.locator('#imp-0-0 .imp-detected').innerText();
    const t1 = await page.locator('#imp-1-0 .imp-detected').innerText();
    check(/Separador punto y coma/.test(t0) && /coma decimal/.test(t0) && /cabecera en la fila 1/.test(t0) && /3 columnas de valores/.test(t0), `[${tag}] dice en llano cómo ha leído los futuros`, t0);
    check(/fechas en la columna «Fecha» con horas en «Hora»/.test(t1) && /1 columna de valores/.test(t1), `[${tag}] reconoce la columna de hora del spot`, t1);
    const warn = await page.locator('#imp-1-0 .imp-warnings').innerText();
    check(/Cambio de hora de octubre/.test(warn) && /marcas de tiempo repetidas/.test(warn), `[${tag}] avisa de los cambios de hora y de los duplicados fundidos`);
    check((await page.locator('#imp-1-0 .imp-preview tbody tr').count()) === 5, `[${tag}] enseña las primeras filas del archivo`);
    check((await page.locator('#imp-0-0 .imp-serie .chart-spark').count()) === 3, `[${tag}] cada serie lleva su minigráfico`);
    check(await page.locator('#imp-frecuencia').isVisible(), `[${tag}] la mezcla de frecuencias se plantea en la propia revisión`);
    check(/más gruesa/.test(await page.locator('#imp-frecuencia').innerText()), `[${tag}] explica por qué la frecuencia común es la más gruesa`);
    check(await page.locator('#imp-1-0-s0-negativa').isChecked(), `[${tag}] «puede ser negativa» sale marcada en el spot, que tiene precios negativos`);
    check(!(await page.locator('#imp-0-0-s0-negativa').isChecked()), `[${tag}] y desmarcada en un futuro que nunca lo es`);

    // 2) Editar nombre y símbolo; el símbolo se valida.
    await page.fill('#imp-0-0-s1-name', 'Gas TTF año siguiente');
    check((await page.inputValue('#imp-0-0-s1-symbol')) === 'Gas_TTF_ano_siguiente', `[${tag}] el símbolo propuesto sigue al nombre`, await page.inputValue('#imp-0-0-s1-symbol'));
    await page.fill('#imp-0-0-s1-symbol', '9gas');
    check(await page.locator('#imp-confirmar').isDisabled(), `[${tag}] un símbolo que empieza por número bloquea la confirmación`);
    await page.fill('#imp-0-0-s1-symbol', 'Electricidad_Cal_1');
    check((await page.inputValue('#imp-0-0-s0-symbol')) !== 'Electricidad_Cal_1' && !(await page.locator('#imp-confirmar').isDisabled()),
      `[${tag}] si escribes un símbolo que otra serie tenía propuesto, la propuesta se aparta sola`, await page.inputValue('#imp-0-0-s0-symbol'));
    await page.fill('#imp-0-0-s0-symbol', 'P_elec');
    await page.fill('#imp-0-0-s1-symbol', 'P_elec');
    check(/Ya hay otra variable con este símbolo/.test(await page.locator('#imp-0-0').innerText()) && await page.locator('#imp-confirmar').isDisabled(), `[${tag}] dos símbolos iguales escritos a mano bloquean la confirmación, y lo dice`);
    await page.fill('#imp-0-0-s1-symbol', 'P_gas');
    await page.fill('#imp-1-0-s0-name', 'Spot horario');
    await page.fill('#imp-1-0-s0-symbol', 'Spot_h');
    check(!(await page.locator('#imp-confirmar').isDisabled()), `[${tag}] con símbolos válidos se puede confirmar`);

    // 3) Corregir la lectura vuelve a construir las series y conserva lo editado.
    await page.locator('#imp-1-0 details.imp-fix > summary').click();
    await page.selectOption('#imp-1-0-duplicados', 'last');
    await page.waitForFunction(() => /se ha conservado el último valor/.test(document.querySelector('#imp-1-0')?.innerText || ''), null, { timeout: 15000 });
    check((await page.inputValue('#imp-1-0-s0-name')) === 'Spot horario' && (await page.inputValue('#imp-1-0-s0-symbol')) === 'Spot_h', `[${tag}] cambiar el criterio de duplicados relee la tabla sin perder lo escrito`);
    await layoutChecks(page, tag, 'revisión');
    await capture(page, `datos-${tag}-2-revision`);

    // 4) Confirmar: la mezcla de frecuencias se resuelve aquí o después.
    if (resolveAt === 'import') {
      check((await page.getByRole('radio', { name: /Agregar las más finas/ }).getAttribute('aria-checked')) === 'true', `[${tag}] la opción recomendada (agregar a la más gruesa) viene elegida`);
      await page.click('#imp-confirmar');
      await waitVars(page, 4);
    } else {
      await page.getByRole('radio', { name: /Añadirlas como están/ }).click();
      check(/quedarán frecuencias mezcladas/.test(await page.locator('.imp-bar').innerText()), `[${tag}] al elegir «como están» avisa de que quedarán mezcladas`);
      await page.click('#imp-confirmar');
      await waitVars(page, 4);
      let s = await snapshot(page);
      check(s.vars.map((v) => v.seriesFreq).join('') === 'BBBH' && s.freq === 'B', `[${tag}] añadidas tal cual: B, B, B y H, proyecto en B`, s.vars.map((v) => v.seriesFreq).join(','));
      await page.waitForSelector('#frec-mezcla');
      check(/Hay frecuencias mezcladas/.test(await page.locator('#datos-frecuencia').innerText()), `[${tag}] «Una sola frecuencia» levanta la mezcla`);
      check(/frecuencias distintas/.test(await page.locator('#datos-variables').innerText()), `[${tag}] la lista de variables también la señala`);
      check(await page.locator('#datos-siguiente').isDisabled(), `[${tag}] no deja seguir a Modelos con frecuencias mezcladas`);
      await layoutChecks(page, tag, 'frecuencias mezcladas');
      await capture(page, `datos-${tag}-3-mezcla`);
      await page.click('#frec-unificar');
    }
    await waitAllFreq(page, 'B');
    let snap = await snapshot(page);
    check(snap.vars.length === 4 && snap.vars.map((v) => v.symbol).join(',') === 'P_elec,P_gas,CO2_EUA_Dic,Spot_h', `[${tag}] cuatro variables con los símbolos editados`, snap.vars.map((v) => v.symbol).join(','));
    check(bySymbol(snap, 'P_gas').name === 'Gas TTF año siguiente', `[${tag}] el nombre editado llega al proyecto`);
    check(snap.freq === 'B' && snap.vars.every((v) => v.freq === 'B' && v.seriesFreq === 'B'), `[${tag}] todas en frecuencia B y el proyecto también`);
    const spot = bySymbol(snap, 'Spot_h');
    check(spot.n > 500 && spot.n < 540, `[${tag}] el spot horario queda agregado a días laborables (${spot.n} datos)`);
    check(spot.nature.canBeNegative === true && bySymbol(snap, 'P_elec').nature.canBeNegative === false && bySymbol(snap, 'P_elec').nature.category === 'future', `[${tag}] naturaleza y «puede ser negativa» llegan al proyecto`);
    const src = bySymbol(snap, 'P_elec').source;
    check(src && src.fileName === 'futuros_sinteticos.csv' && src.sheet === null && src.column === 'Electricidad Cal+1 (EUR/MWh)' && Number.isFinite(src.importedAt), `[${tag}] la serie guarda su origen (archivo, columna, fecha de carga)`, JSON.stringify(src));
    check(snap.decisions.some((d) => /se agrega|Se agrega/.test(d) && /horaria/.test(d)), `[${tag}] la agregación queda anotada en el registro de decisiones`);
    check(!(await page.locator('#datos-siguiente').isDisabled()), `[${tag}] con una sola frecuencia ya se puede seguir a Modelos`);
    check(await page.locator('#datos-cobertura').isVisible(), `[${tag}] aparece «Cómo encajan en el tiempo»`);
    await page.waitForFunction(() => /Fechas comunes/i.test(document.querySelector('#datos-cobertura')?.innerText || ''), null, { timeout: 15000 });
    check((await page.locator('#datos-cobertura .cov-row .cov-seg').count()) >= 4 && (await page.locator('#datos-cobertura .cov-band').count()) >= 4, `[${tag}] el gráfico de cobertura pinta una barra por serie y el periodo común`);

    // Volver a cargar un archivo que ya está en el proyecto no lo duplica sin querer.
    await input.setInputFiles([join(dataDir, 'futuros_sinteticos.csv')]);
    await page.waitForFunction(() => document.querySelectorAll('.imp-serie').length === 3, null, { timeout: 30000 });
    check(/ya está en el proyecto/.test(await page.locator('#imp-revision').innerText()) && await page.locator('#imp-confirmar').isDisabled() && !(await page.locator('#imp-0-0-s0-incluir').isChecked()),
      `[${tag}] un archivo ya cargado se reconoce y sus series llegan sin marcar`);
    await page.click('#imp-descartar');
    await page.waitForSelector('#datos-cargar');

    // 5) Datos de ejemplo.
    await page.click('#datos-abrir-ejemplos');
    await page.waitForSelector('#ejemplo-spot_diario');
    const exText = await page.locator('#datos-cargar .dex').innerText();
    check(/datos reales/.test(exText) && /datos sintéticos/.test(exText), `[${tag}] los ejemplos dicen si son reales o sintéticos`);
    await page.click('#ejemplo-spot_diario');
    await waitVars(page, 5);
    snap = await snapshot(page);
    check(bySymbol(snap, 'Spot') && bySymbol(snap, 'Spot').seriesFreq === 'D' && bySymbol(snap, 'Spot').n === 1818, `[${tag}] el ejemplo «spot diario» entra con 1.818 datos diarios`);
    await page.waitForSelector('#frec-mezcla');
    check(/sábados y domingos/.test(await page.locator('#datos-frecuencia').innerText()), `[${tag}] diaria frente a laborables: explica que se descartan los fines de semana`);
    await page.click('#frec-unificar');
    await waitAllFreq(page, 'B');
    snap = await snapshot(page);
    const nSpot = bySymbol(snap, 'Spot').n;
    check(nSpot > 1250 && nSpot < 1320, `[${tag}] el spot diario pasa a días laborables (${nSpot} datos)`);
    await page.click('#datos-abrir-ejemplos');
    await page.waitForSelector('#ejemplo-spot_diario');
    await page.click('#ejemplo-spot_diario');
    await page.waitForTimeout(700);
    check((await snapshot(page)).vars.length === 5, `[${tag}] cargar dos veces el mismo ejemplo no lo duplica`);

    // 6) Ficha de una variable: metadatos y recorte.
    await page.click('#var-fila-Spot');
    await page.waitForSelector('#var-ficha');
    await page.waitForSelector('#var-ficha .chart-plot', { timeout: 15000 });
    await page.fill('#var-nombre', 'Spot diario España');
    await page.fill('#var-simbolo', 'P_elec');
    check(/Ya hay otra variable con este símbolo/.test(await page.locator('#var-ficha').innerText()) && bySymbol(await snapshot(page), 'Spot'), `[${tag}] la ficha no guarda un símbolo repetido`);
    await page.fill('#var-simbolo', 'Spot_d');
    await page.locator('label[for="var-negativa"]').click();
    snap = await snapshot(page);
    const sd = bySymbol(snap, 'Spot_d');
    check(sd && sd.name === 'Spot diario España' && sd.nature.canBeNegative === true, `[${tag}] nombre, símbolo y «puede ser negativa» se guardan desde la ficha`);
    check(/admite logaritmos/.test(await page.locator('#var-ficha').innerText()), `[${tag}] la ficha dice en llano qué implican los datos`);
    await page.click('#var-herr-huecos');
    check(/No hay huecos que rellenar|hueco/.test(await page.locator('#var-huecos').innerText()), `[${tag}] «Rellenar huecos» informa del estado de la serie`);
    await page.click('#var-herr-recortar');
    await page.fill('#var-recorte-desde', '2024-01-01');
    await page.waitForFunction(() => /Se descartan/.test(document.querySelector('#var-recorte')?.innerText || ''));
    await layoutChecks(page, tag, 'ficha de variable');
    await capture(page, `datos-${tag}-4-ficha`);
    await page.click('#var-recorte-aplicar');
    await page.waitForFunction((n) => { const s = window.__riesgoLab.getState(); const v = s.project.variables.find((x) => x.symbol === 'Spot_d'); return v && s.series[v.seriesId].y.length < n; }, nSpot, { timeout: 15000 });
    snap = await snapshot(page);
    const trimmed = bySymbol(snap, 'Spot_d');
    check(trimmed.first >= Date.UTC(2024, 0, 1) && trimmed.n < nSpot && trimmed.n > 700, `[${tag}] recortar el periodo deja ${trimmed.n} datos desde 2024`);
    check(snap.decisions.some((d) => /Se recorta el histórico/.test(d)), `[${tag}] el recorte queda anotado con su nota`);
    check(trimmed.source && trimmed.source.fileName === 'spot_es_diario.csv', `[${tag}] la serie recortada conserva su origen`);
    check(/Cambios hechos a estos datos/.test(await page.locator('#var-ficha').innerText()), `[${tag}] la ficha lista los cambios hechos a los datos`);

    // 7) Variables sin histórico.
    await page.click('#nueva-abrir');
    await page.fill('#nueva-nombre', 'Disponibilidad de la planta');
    check((await page.inputValue('#nueva-simbolo')) === 'Disponibilidad_de_la_planta', `[${tag}] la variable nueva propone su símbolo`);
    await page.fill('#nueva-unidad', '%');
    const mark = app.errors.length;
    await page.click('#nueva-crear');
    await page.waitForFunction(() => window.__riesgoLab.getState().ui.route === 'modelos', null, { timeout: 10000 });
    snap = await snapshot(page);
    const par = bySymbol(snap, 'Disponibilidad_de_la_planta');
    check(par && par.kind === 'parametric' && par.family === 'iid' && par.freq === 'B', `[${tag}] variable por parámetros creada con su especificación por defecto`);
    check(snap.route === 'modelos' && snap.variableId === par.id && snap.variableTab === 'modelo', `[${tag}] y lleva a Modelos, a la pestaña Modelo de esa variable`);
    await page.waitForTimeout(300);
    await goto(page, 'datos');
    const foreign = app.errors.splice(mark);
    if (foreign.length) console.log(`  · (${foreign.length} error(es) de consola mientras se mostraba Modelos: no son de esta pantalla) ${foreign[0].slice(0, 140)}`);
    await page.waitForSelector('#datos-sin-historico');
    await page.click('#nueva-abrir');
    await page.fill('#nueva-nombre', 'Peaje de acceso');
    await page.fill('#nueva-unidad', '€/MWh');
    await page.getByRole('radio', { name: /Determinista/ }).click();
    check(await page.locator('#nueva-crear').isDisabled(), `[${tag}] la determinista pide su valor antes de crearla`);
    await page.fill('#nueva-valor', '12,5');
    await page.click('#nueva-crear');
    await waitVars(page, 7);
    snap = await snapshot(page);
    const det = bySymbol(snap, 'Peaje_de_acceso');
    check(det && det.kind === 'deterministic' && det.family === 'det' && det.detValue === 12.5 && det.unit === '€/MWh', `[${tag}] variable determinista creada con valor 12,5 €/MWh`);

    // 8) Eliminar una variable.
    await page.click('#var-fila-CO2_EUA_Dic');
    await page.waitForSelector('#var-ficha');
    await page.locator('#var-ficha').getByTitle('Eliminar variable').click();
    await page.locator('#var-ficha').getByRole('button', { name: 'Sí, eliminar la variable' }).click();
    await waitVars(page, 6);
    snap = await snapshot(page);
    check(!bySymbol(snap, 'CO2_EUA_Dic') && snap.vars.length === 6, `[${tag}] la variable eliminada desaparece del proyecto`);
    check(snap.vars.map((v) => v.kind).join(',') === 'historical,historical,historical,historical,parametric,deterministic', `[${tag}] quedan cuatro con histórico, una por parámetros y una determinista`);
    check(snap.freq === 'B' && snap.vars.every((v) => v.freq === 'B'), `[${tag}] todas siguen en la frecuencia del proyecto`);
    const list = await page.locator('#datos-variables').innerText();
    check(/por parámetros/.test(list) && /determinista/.test(list) && /con histórico/.test(list) && /sin modelo/.test(list), `[${tag}] la lista distingue los tres tipos de variable y su estado`);
    await page.waitForTimeout(500);
    await layoutChecks(page, tag, 'proyecto completo');
    await capture(page, `datos-${tag}-5-final`);
  } catch (e) {
    fail(`[${tag}] la prueba se interrumpió: ${e.stack || e}`);
    try { await capture(page, `datos-${tag}-fallo`); } catch { /* nada */ }
  }
  for (const e of [...new Set(app.errors)]) fail(`[${tag}] consola: ${e.slice(0, 300)}`);
  if (!app.errors.length) ok(`[${tag}] sin errores de consola`);
  await app.close();
}

// ── Formatos: Excel con varias hojas, tabla larga, sin fechas, archivo que falla, pegar ──

async function formatsScenario() {
  const tag = 'formatos';
  console.log('\nFormatos difíciles (1280×900 · claro)');
  const app = await openApp({});
  const { page } = app;
  try {
    await newProject(page, 'Datos formatos');

    // Arrastrar y soltar, y pegar directamente sobre la pantalla.
    const csv = 'Fecha;Carbón API2 (USD/t)\n02/01/2024;101,5\n03/01/2024;102,0\n04/01/2024;100,8\n05/01/2024;103,1\n';
    const dropped = await page.evaluateHandle((text) => { const d = new DataTransfer(); d.items.add(new File([text], 'soltado.csv', { type: 'text/csv' })); return d; }, csv);
    await page.dispatchEvent('.dz', 'dragenter', { dataTransfer: dropped });
    check(await page.locator('.dz.is-over').count() === 1, `[${tag}] al arrastrar un archivo sobre la pantalla, la zona de carga lo señala`);
    await page.dispatchEvent('.dz', 'drop', { dataTransfer: dropped });
    await page.waitForSelector('#imp-revision', { timeout: 15000 });
    check((await page.inputValue('#imp-0-0-s0-name')) === 'Carbón API2' && (await page.inputValue('#imp-0-0-s0-symbol')) === 'Carbon_API2', `[${tag}] soltar un archivo abre la revisión con su serie`);
    await page.click('#imp-descartar');
    await page.waitForSelector('#datos-cargar');
    await page.evaluate(() => {
      const d = new DataTransfer();
      d.setData('text/plain', 'Fecha\tGas TTF (EUR/MWh)\n02/01/2024\t32,1\n03/01/2024\t31,8\n04/01/2024\t32,6\n');
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    });
    await page.waitForSelector('#imp-revision', { timeout: 15000 });
    check((await page.inputValue('#imp-0-0-s0-name')) === 'Gas TTF' && /Tabla pegada/.test(await page.locator('#imp-revision').innerText()), `[${tag}] pegar una tabla con Ctrl+V sobre la pantalla también abre la revisión`);
    await page.click('#imp-descartar');
    await page.waitForSelector('#datos-cargar');

    // Un .zip con dos CSV dentro se despliega: cada tabla cuenta como un archivo.
    const zipFile = join(tmp, 'datos-dos-series.zip');
    await writeFile(zipFile, zipSync({
      'gas.csv': strToU8('Fecha;Gas TTF (EUR/MWh)\n02/01/2024;32,1\n03/01/2024;31,8\n04/01/2024;32,6\n05/01/2024;33,0\n'),
      'carpeta/co2.csv': strToU8('Fecha;CO2 EUA (EUR/t)\n02/01/2024;72,1\n03/01/2024;71,8\n04/01/2024;72,6\n05/01/2024;73,0\n'),
    }));
    await page.locator('#datos-archivos').setInputFiles(zipFile);
    await page.waitForFunction(() => document.querySelectorAll('.imp-serie').length === 2, null, { timeout: 30000 });
    const zipText = await page.locator('#imp-revision').innerText();
    check(/datos-dos-series\.zip › gas\.csv/.test(zipText) && /carpeta\/co2\.csv/.test(zipText) && (await page.inputValue('#imp-1-0-s0-name')) === 'CO2 EUA', `[${tag}] un .zip con varios CSV se despliega en la revisión`);
    await page.click('#imp-descartar');
    await page.waitForSelector('#datos-cargar');

    await page.locator('#datos-archivos').setInputFiles([
      join(fixtures, 'antiguo.xls'), join(fixtures, 'fechas_reales.xlsx'), join(fixtures, 'largo.csv'), join(fixtures, 'sin_fecha.csv'),
    ]);
    await page.waitForSelector('#imp-revision', { timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('.imp-serie').length === 5, null, { timeout: 30000 });
    const bad = await page.locator('.imp-file').nth(0).innerText();
    check(/\.xls antiguo/.test(bad) && /Los demás archivos no se ven afectados/.test(bad), `[${tag}] el archivo que falla da su error en castellano y no bloquea a los demás`);
    check((await page.locator('#imp-1-0 .imp-serie').count()) === 1 && (await page.locator('#imp-1-1 .imp-serie').count()) === 1, `[${tag}] el libro de Excel se lee hoja a hoja (2 hojas, 1 serie cada una)`);
    check(/cabecera en la fila 3/.test(await page.locator('#imp-1-0 .imp-detected').innerText()), `[${tag}] salta las líneas de título y encuentra la cabecera en la fila 3`);
    check((await page.locator('#imp-2-0 .imp-serie').count()) === 3 && /una serie por cada valor de «Producto»/.test(await page.locator('#imp-2-0 .imp-detected').innerText()), `[${tag}] la tabla larga da una serie por producto`);
    check(/no tiene columna de fechas/.test(await page.locator('#imp-3-0').innerText()), `[${tag}] sin columna de fechas, pide la fecha del primer dato y la frecuencia`);
    await page.fill('#imp-3-0-inicio', '2024-01-01');
    await page.waitForFunction(() => document.querySelectorAll('#imp-3-0 .imp-serie').length === 2, null, { timeout: 15000 });
    ok(`[${tag}] al indicarla, aparecen sus 2 series`);
    check(await page.locator('#imp-3-0 details.imp-fix').evaluate((el) => el.open), `[${tag}] el panel de correcciones sigue abierto tras releer`);
    await page.locator('.imp-sheets .chip', { hasText: 'Gas TTF' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.imp-serie').length === 6);
    ok(`[${tag}] se puede dejar fuera una hoja del libro`);
    await page.locator('#imp-2-0 details.imp-fix > summary').click();
    await page.selectOption('#imp-2-0-disposicion', 'wide');
    await page.waitForFunction(() => document.querySelectorAll('#imp-2-0 .imp-serie').length === 1, null, { timeout: 15000 });
    await page.selectOption('#imp-2-0-disposicion', 'long');
    await page.waitForFunction(() => document.querySelectorAll('#imp-2-0 .imp-serie').length === 3, null, { timeout: 15000 });
    ok(`[${tag}] cambiar la disposición (ancha / larga) reconstruye las series`);
    await capture(page, 'datos-formatos-1-revision');
    await layoutChecks(page, tag, 'revisión de formatos');
    await page.click('#imp-descartar');
    await page.waitForSelector('#datos-cargar');
    check((await snapshot(page)).vars.length === 0, `[${tag}] descartar la revisión no añade nada`);

    // Pegar desde Excel.
    await page.click('#datos-abrir-pegar');
    await page.fill('#datos-pegar', 'Fecha\tBrent (USD/bbl)\n02/01/2024\t77,1\n03/01/2024\t78,3\n04/01/2024\t77,6\n05/01/2024\t78,8\n08/01/2024\t76,1\n09/01/2024\t77,4\n');
    await page.click('#datos-pegar-leer');
    await page.waitForSelector('#imp-revision');
    check((await page.inputValue('#imp-0-0-s0-name')) === 'Brent' && (await page.inputValue('#imp-0-0-s0-unit')) === '$/bbl', `[${tag}] la tabla pegada se entiende: nombre «Brent», unidad «$/bbl»`);
    await page.click('#imp-0-0-s0-incluir');
    check(await page.locator('#imp-confirmar').isDisabled(), `[${tag}] sin series marcadas no hay nada que confirmar`);
    await page.click('#imp-0-0-s0-incluir');
    await page.click('#imp-confirmar');
    await waitVars(page, 1);
    const snap = await snapshot(page);
    check(snap.vars[0].symbol === 'Brent' && snap.vars[0].n === 6 && snap.freq === 'B', `[${tag}] y se añade como primera variable, que fija la frecuencia del proyecto`);
    await capture(page, 'datos-formatos-2-una-variable');

    // Herramientas de la ficha: sustituir los datos, rellenar huecos y cambiar de frecuencia.
    await page.click('#var-fila-Brent');
    await page.waitForSelector('#var-ficha');
    await page.click('#var-herr-sustituir');
    await page.locator('#var-sustituir-archivo').setInputFiles(join(fixtures, 'futuros_titulo.csv'));
    await page.waitForSelector('#var-sustituir-serie', { timeout: 15000 });
    const optIndex = await page.$$eval('#var-sustituir-serie option', (os) => os.findIndex((o) => /Brent/.test(o.textContent)));
    await page.selectOption('#var-sustituir-serie', String(optIndex));
    await page.click('#var-sustituir-aplicar');
    await page.waitForFunction(() => { const s = window.__riesgoLab.getState(); return s.series[s.project.variables[0].seriesId].y.length === 119; }, null, { timeout: 15000 });
    let v = (await snapshot(page)).vars[0];
    check(v.symbol === 'Brent' && v.n === 119 && v.source.fileName === 'futuros_titulo.csv' && v.source.column === 'Brent (USD/bbl)', `[${tag}] «Sustituir los datos» cambia el histórico y su origen, no la variable`, JSON.stringify(v.source));
    await page.click('#var-herr-huecos');
    check(/1 hueco/.test(await page.locator('#var-huecos').innerText()), `[${tag}] «Rellenar huecos» cuenta el hueco de la serie nueva`);
    await page.click('#var-huecos-aplicar');
    await page.waitForFunction(() => { const s = window.__riesgoLab.getState(); return s.series[s.project.variables[0].seriesId].y.length === 120; }, null, { timeout: 15000 });
    ok(`[${tag}] y lo rellena: 120 datos`);
    await page.click('#var-herr-frecuencia');
    await page.selectOption('#var-frecuencia-destino', 'W');
    await page.locator('#var-frecuencia-agregacion').getByRole('button', { name: 'Último' }).click();
    await page.click('#var-frecuencia-aplicar');
    await page.waitForFunction(() => window.__riesgoLab.getState().project.settings.freq === 'W', null, { timeout: 15000 });
    const after = await snapshot(page);
    v = after.vars[0];
    check(v.seriesFreq === 'W' && v.freq === 'W' && v.n >= 23 && v.n <= 25, `[${tag}] «Cambiar de frecuencia» la pasa a semanal (${v.n} datos) y el proyecto la sigue`);
    check(after.decisions.filter((d) => /Se sustituyen los datos|Se rellenan|Se agrega de frecuencia/.test(d)).length === 3, `[${tag}] las tres operaciones quedan anotadas en el registro de decisiones`);
    await capture(page, 'datos-formatos-3-herramientas');
  } catch (e) {
    fail(`[${tag}] la prueba se interrumpió: ${e.stack || e}`);
    try { await capture(page, 'datos-formatos-fallo'); } catch { /* nada */ }
  }
  for (const e of [...new Set(app.errors)]) fail(`[${tag}] consola: ${e.slice(0, 300)}`);
  if (!app.errors.length) ok(`[${tag}] sin errores de consola`);
  await app.close();
}

// ── Archivos grandes: 35.040 y 175.200 filas cuartohorarias ──────────────────

async function writeBigFiles() {
  await mkdir(tmp, { recursive: true });
  const pad = (n) => String(n).padStart(2, '0');
  const rng = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
  const a = ['Fecha;Cuarto;Precio (EUR/MWh)'];
  let r = rng(7);
  let p = 60;
  for (let d = 0; d < 365; d++) {
    const dt = new Date(Date.UTC(2025, 0, 1) + d * 86400000);
    const ds = `${pad(dt.getUTCDate())}/${pad(dt.getUTCMonth() + 1)}/${dt.getUTCFullYear()}`;
    for (let q = 1; q <= 96; q++) {
      p = Math.max(-5, p + (60 - p) * 0.01 + (r() - 0.5) * 6);
      a.push(`${ds};${q};${p.toFixed(2).replace('.', ',')}`);
    }
  }
  const b = ['Fecha y hora;Precio España (EUR/MWh);Precio Portugal (EUR/MWh)'];
  r = rng(11);
  p = 60;
  let q2 = 61;
  for (let i = 0; i < 175200; i++) {
    const dt = new Date(Date.UTC(2021, 0, 1) + i * 900000);
    p = Math.max(-5, p + (60 - p) * 0.01 + (r() - 0.5) * 6);
    q2 = Math.max(-5, q2 + (p - q2) * 0.2 + (r() - 0.5) * 2);
    b.push(`${pad(dt.getUTCDate())}/${pad(dt.getUTCMonth() + 1)}/${dt.getUTCFullYear()} ${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())};${p.toFixed(2).replace('.', ',')};${q2.toFixed(2).replace('.', ',')}`);
  }
  const files = [join(tmp, 'datos-grande-35040.csv'), join(tmp, 'datos-grande-175200.csv')];
  await writeFile(files[0], `${a.join('\n')}\n`);
  await writeFile(files[1], `${b.join('\n')}\n`);
  return files;
}

async function bigScenario() {
  const tag = 'grandes';
  console.log('\nArchivos grandes (1280×900 · claro)');
  const files = await writeBigFiles();
  const app = await openApp({});
  const { page } = app;
  const probe = () => page.evaluate(() => {
    window.__stall = { max: 0, last: performance.now() };
    clearInterval(window.__stallTimer);
    window.__stallTimer = setInterval(() => { const now = performance.now(); const gap = now - window.__stall.last; if (gap > window.__stall.max) window.__stall.max = gap; window.__stall.last = now; }, 10);
  });
  const stall = () => page.evaluate(() => { const now = performance.now(); return Math.round(Math.max(window.__stall.max, now - window.__stall.last)); });
  try {
    await newProject(page, 'Datos grandes');
    await probe();
    let t = Date.now();
    await page.locator('#datos-archivos').setInputFiles(files);
    await page.waitForFunction(() => document.querySelectorAll('.imp-serie').length === 3, null, { timeout: 60000 });
    let ms = Date.now() - t;
    let worst = await stall();
    const found = await page.$$eval('.imp-serie', (els) => els.map((e) => `${e.dataset.n}:${e.dataset.freq}`));
    check(found.join(' ') === '35040:QH 175200:QH 175200:QH', `[${tag}] 35.040 y 175.200 filas leídas como cuartohorarias (${found.join(' ')})`);
    check(/cuartos de hora en «Cuarto»/.test(await page.locator('#imp-0-0 .imp-detected').innerText()), `[${tag}] reconoce la columna de cuarto de hora (1–96)`);
    check(worst < 1500, `[${tag}] leer e interpretar: ${ms} ms en total, bloqueo más largo ${worst} ms (límite 1.500)`);
    await capture(page, 'datos-grandes-1-revision');
    await probe();
    t = Date.now();
    await page.click('#imp-confirmar');
    await waitVars(page, 3);
    await page.waitForSelector('#datos-cobertura');
    await page.waitForFunction(() => /Fechas comunes/i.test(document.querySelector('#datos-cobertura')?.innerText || ''), null, { timeout: 30000 });
    ms = Date.now() - t;
    worst = await stall();
    const snap = await snapshot(page);
    check(snap.freq === 'QH' && snap.vars.map((v) => v.n).join(',') === '35040,175200,175200', `[${tag}] las tres variables entran completas a frecuencia cuartohoraria`);
    check(worst < 1500, `[${tag}] añadirlas y pintar lista y cobertura: ${ms} ms, bloqueo más largo ${worst} ms (límite 1.500)`);
    await probe();
    t = Date.now();
    await page.click(`#var-fila-${snap.vars[1].symbol}`);
    await page.waitForSelector('#var-ficha .chart-plot canvas, #var-ficha .chart-plot svg', { timeout: 30000 });
    await page.waitForTimeout(600);
    worst = await stall();
    check(worst < 2500, `[${tag}] abrir la ficha de una serie de 175.200 puntos: bloqueo más largo ${worst} ms (límite 2.500)`);
    await probe();
    await page.fill('#var-nombre', 'Precio España cuartohorario');
    await page.waitForTimeout(400);
    worst = await stall();
    check(worst < 1000, `[${tag}] renombrarla no vuelve a pintar el gráfico: bloqueo más largo ${worst} ms (límite 1.000)`);
    await capture(page, 'datos-grandes-2-ficha');
    await layoutChecks(page, tag, 'series grandes');
    await page.locator('#datos-frecuencia details.explain > summary').click();
    await page.selectOption('#frec-destino', 'H');
    await probe();
    await page.click('#frec-cambiar');
    await waitAllFreq(page, 'H');
    worst = await stall();
    const hourly = await snapshot(page);
    check(hourly.vars.map((x) => x.n).join(',') === '8760,43800,43800', `[${tag}] «trabajar a una frecuencia más gruesa» lleva las tres a horaria (${hourly.vars.map((x) => x.n).join(', ')} datos)`);
    check(worst < 1500, `[${tag}] y lo hace sin congelar la pantalla: bloqueo más largo ${worst} ms (límite 1.500)`);
  } catch (e) {
    fail(`[${tag}] la prueba se interrumpió: ${e.stack || e}`);
    try { await capture(page, 'datos-grandes-fallo'); } catch { /* nada */ }
  }
  for (const e of [...new Set(app.errors)]) fail(`[${tag}] consola: ${e.slice(0, 300)}`);
  if (!app.errors.length) ok(`[${tag}] sin errores de consola`);
  await app.close();
}

// ── Con Claude disponible (simulado): interpretar columnas y carácter de una variable ──

async function claudeScenario() {
  const tag = 'claude';
  console.log('\nCon Claude disponible, simulado (1280×900 · claro)');
  const { server, url } = await startServer();
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // Un `window.claude` de pega: solo ofrece la capacidad de preguntar, con respuestas fijas.
  await context.addInitScript(() => {
    const text = (input) => (typeof input === 'string' ? input : input.map((m) => m.content).join('\n'));
    const sample = async (input, opts) => {
      const out = 'Carga un archivo por variable o uno con todas: la app lo entiende igual.';
      if (opts && opts.onText) opts.onText({ text: out });
      return { text: out };
    };
    sample.json = async (input) => {
      const t = text(input);
      if (t.includes('Columnas de valores')) {
        return [
          { column: 0, name: 'Electricidad base año siguiente', symbol: 'P_elec', unit: '€/MWh', category: 'future', canBeNegative: false, description: 'Futuro de electricidad con entrega el año próximo.' },
          { column: 1, name: 'Gas TTF año siguiente', symbol: 'P_gas', unit: '€/MWh', category: 'future', canBeNegative: false, description: 'Futuro de gas TTF con entrega el año próximo.' },
          { column: 2, name: 'Derechos de emisión', symbol: 'fecha', unit: '€/t', category: 'other', canBeNegative: false, description: 'Derechos de emisión europeos (EUA).' },
        ];
      }
      return { category: 'spot', canBeNegative: true, unit: '€/MWh', meanReverting: true, seasonal: true, spiky: true, notes: 'Un precio spot eléctrico **revierte a un nivel**, tiene perfil estacional y da picos.' };
    };
    window.claude = { use: async (name) => (name === 'sample' ? sample : null) };
  });
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__riesgoLab && window.__riesgoLab.getState().ready && window.__riesgoLab.getState().caps.claude === true, null, { timeout: 30000 });
    await newProject(page, 'Datos con Claude');
    check(await page.locator('#ia-datos').isVisible() && (await page.locator('.aibox .chip').count()) >= 2, `[${tag}] el cajetín de IA de Datos aparece con sus preguntas preparadas`);
    await page.locator('#datos-archivos').setInputFiles(join(dataDir, 'futuros_sinteticos.csv'));
    await page.waitForFunction(() => document.querySelectorAll('.imp-serie').length === 3, null, { timeout: 30000 });
    await page.getByRole('button', { name: 'Interpretar las columnas con Claude' }).click();
    await page.waitForFunction(() => document.querySelector('#imp-0-0-s0-name')?.value === 'Electricidad base año siguiente', null, { timeout: 15000 });
    check((await page.inputValue('#imp-0-0-s1-symbol')) === 'P_gas' && (await page.inputValue('#imp-0-0-s1-name')) === 'Gas TTF año siguiente', `[${tag}] Claude rellena nombres y símbolos de las columnas`);
    check((await page.inputValue('#imp-0-0-s2-desc')) === 'Derechos de emisión europeos (EUA).' && (await page.inputValue('#imp-0-0-s2-category')) === 'other', `[${tag}] y unidad, naturaleza y descripción`);
    const sym = await page.inputValue('#imp-0-0-s2-symbol');
    check(sym !== 'fecha' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(sym) && !(await page.locator('#imp-confirmar').isDisabled()), `[${tag}] un símbolo propuesto que no vale («fecha», reservado) se corrige solo: ${sym}`);
    await page.fill('#imp-0-0-s2-name', 'CO2 EUA diciembre');
    await capture(page, 'datos-claude-1-revision');
    await page.click('#imp-confirmar');
    await waitVars(page, 3);
    let snap = await snapshot(page);
    check(snap.vars[2].name === 'CO2 EUA diciembre' && snap.vars[0].symbol === 'P_elec', `[${tag}] lo propuesto sigue siendo editable y llega al proyecto`);
    await page.click('#var-fila-P_elec');
    await page.waitForSelector('#var-claude');
    await page.click('#var-claude');
    await page.waitForSelector('#var-claude-aplicar', { timeout: 15000 });
    check(/revierte a un nivel/.test(await page.locator('#var-ficha').innerText()), `[${tag}] «¿Cómo suele comportarse esta variable?» muestra las notas de Claude`);
    await page.click('#var-claude-aplicar');
    await page.waitForFunction(() => window.__riesgoLab.getState().project.variables[0].nature.category === 'spot');
    snap = await snapshot(page);
    check(snap.vars[0].nature.category === 'spot' && snap.vars[0].nature.canBeNegative === true, `[${tag}] y aplica naturaleza y «puede ser negativa» a la ficha`);
    await page.locator('.aibox .chip').first().click();
    await page.waitForFunction(() => /la app lo entiende igual/.test(document.querySelector('.aibox')?.innerText || ''), null, { timeout: 15000 });
    ok(`[${tag}] el cajetín responde a una pregunta preparada`);
    await capture(page, 'datos-claude-2-ficha');
  } catch (e) {
    fail(`[${tag}] la prueba se interrumpió: ${e.stack || e}`);
    try { await capture(page, 'datos-claude-fallo'); } catch { /* nada */ }
  }
  for (const e of [...new Set(errors)]) fail(`[${tag}] consola: ${e.slice(0, 300)}`);
  if (!errors.length) ok(`[${tag}] sin errores de consola`);
  await browser.close();
  await new Promise((r) => server.close(r));
}

// ── Ejecución ────────────────────────────────────────────────────────────────

const combos = [
  { width: 1280, height: 900, theme: 'light', resolveAt: 'import' },
  { width: 390, height: 844, theme: 'dark', resolveAt: 'after' },
  { width: 1280, height: 900, theme: 'dark', resolveAt: 'after' },
  { width: 390, height: 844, theme: 'light', resolveAt: 'import' },
];
const wanted = (name) => !only || only === name;

for (const [i, c] of combos.entries()) {
  if (quick && i > 1) continue;
  if (wanted(`${c.width}-${c.theme}`)) await mainScenario(c);
}
if (wanted('formatos')) await formatsScenario();
if (wanted('grandes')) await bigScenario();
if (wanted('claude')) await claudeScenario();

if (problems.length) {
  console.error(`\n${problems.length} problema(s).`);
  process.exit(1);
}
console.log(`\nTodo correcto. Capturas en ${tmp}/datos-*.png`);
