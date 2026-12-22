// Persistencia: el proyecto de ejemplo sobrevive a una recarga y a exportar/importar su archivo.
//   node tests/e2e/persistencia.e2e.mjs
import { readFile } from 'node:fs/promises';
import { openApp } from './helpers.mjs';

const app = await openApp({ example: true });
const { page } = app;
let failed = false;
const check = (ok, text) => { console.log(`${ok ? 'ok  ' : 'FALLO'} ${text}`); if (!ok) failed = true; };
const snapshot = () => page.evaluate(() => {
  const s = window.__riesgoLab.getState();
  const p = s.project;
  return p ? {
    id: p.id, name: p.name, saveState: s.saveState, nVars: p.variables.length,
    vars: p.variables.map((v) => ({ symbol: v.symbol, vol: v.model?.vol, dist: v.model?.dist, fitted: !!v.fit, params: v.model?.params ? Object.keys(v.model.params).length : 0, n: s.series[v.seriesId]?.y?.length ?? 0, last: s.series[v.seriesId]?.y?.at?.(-1) ?? null })),
    dep: { mode: p.dependence.mode, m01: p.dependence.matrix?.[0]?.[1] ?? null }, decisions: p.decisions?.length ?? 0, settings: p.settings,
  } : null;
});
try {
  await page.waitForFunction(() => window.__riesgoLab.getState().saveState === 'saved', null, { timeout: 20000 });
  const before = await snapshot();
  check(before.nVars === 3 && before.vars.every((v) => v.fitted && v.n === 780), `antes: 3 variables calibradas con 780 datos (${JSON.stringify(before.vars.map((v) => [v.symbol, v.n]))})`);

  // 1) Recarga: el proyecto aparece en la lista y se abre con todo.
  await page.reload();
  await page.waitForFunction(() => window.__riesgoLab && window.__riesgoLab.getState().ready, null, { timeout: 30000 });
  const list = await page.evaluate(() => window.__riesgoLab.getState().projects.map((p) => ({ id: p.id, name: p.name })));
  check(list.length === 1 && list[0].id === before.id, `tras recargar, el proyecto sigue en la lista (${JSON.stringify(list)})`);
  await page.getByText(before.name).first().click();
  await page.waitForFunction(() => !!window.__riesgoLab.getState().project, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const after = await snapshot();
  check(JSON.stringify(after.vars) === JSON.stringify(before.vars), 'variables, modelos, parámetros y series idénticos tras recargar');
  check(after.dep.mode === before.dep.mode && after.dep.m01 === before.dep.m01, `dependencia conservada (${after.dep.mode}, ρ=${after.dep.m01?.toFixed?.(3)})`);
  check(after.decisions === before.decisions && after.decisions > 0, `registro de decisiones conservado (${after.decisions})`);

  // 2) Se puede volver a generar con lo recuperado (los ajustes se rehacen a partir de los parámetros guardados).
  await page.evaluate(() => window.__riesgoLab.navigate('trayectorias'));
  await page.waitForTimeout(600);
  const genBtn = page.getByRole('button', { name: /Generar|Volver a generar/ }).first();
  await genBtn.click();
  await page.waitForFunction(() => !!window.__riesgoLab.getState().runtime.generation, null, { timeout: 60000 });
  const gen = await page.evaluate(() => { const g = window.__riesgoLab.getState().runtime.generation.value; return { n: g.summary.meta?.nPaths ?? null, checks: g.checks.length, bad: g.checks.filter((c) => c.ok === false).length, med: g.summary.variables[Object.keys(g.summary.variables)[0]].p50?.at?.(-1) ?? null }; });
  check(gen.checks === 18 && gen.bad === 0, `tras recargar se genera de nuevo: ${gen.checks} comprobaciones, ${gen.bad} a revisar`);

  // 3) Exportar el proyecto a un archivo e importarlo como copia.
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.evaluate(async () => { const m = await import('./src/ui/actions.js'); await m.exportProjectFile(); }),
  ]);
  const path = await download.path();
  const bytes = await readFile(path);
  check(bytes.length > 20000, `archivo de proyecto descargado: ${download.suggestedFilename()} (${bytes.length} bytes)`);
  const imported = await page.evaluate(async (b64) => {
    const m = await import('./src/ui/actions.js');
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bin], 'copia.json', { type: 'application/json' });
    try { const r = await m.importProjectFile(file); return { ok: true, r: typeof r === 'string' ? r : (r?.id || null) }; } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  }, bytes.toString('base64'));
  check(imported.ok, `el archivo se importa sin errores (${JSON.stringify(imported)})`);
  await page.waitForTimeout(1500);
  const copy = await snapshot();
  const listAfter = await page.evaluate(() => window.__riesgoLab.getState().projects.length);
  check(listAfter === 2, `tras importar hay dos proyectos (${listAfter})`);
  check(copy && copy.id !== before.id && JSON.stringify(copy.vars) === JSON.stringify(before.vars), 'la copia importada tiene las mismas variables, modelos y series');
} catch (e) {
  failed = true;
  console.log('FALLO', e.message.slice(0, 600));
}
if (app.errors.length) { console.log('ERRORES DE CONSOLA:'); for (const e of [...new Set(app.errors)].slice(0, 15)) console.log(' -', e.slice(0, 300)); }
await app.close();
console.log(failed || app.errors.length ? 'FALLA' : 'OK');
process.exit(failed || app.errors.length ? 1 : 0);
