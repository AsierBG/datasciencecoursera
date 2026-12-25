// Prueba de humo: arranca la app, opcionalmente crea el ejemplo, recorre las pantallas y hace capturas.
//   node tests/e2e/smoke.mjs [--example] [--mobile] [--dark] [--routes a,b,c] [--tag nombre]
import { openApp, goto, shot } from './helpers.mjs';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const mobile = has('--mobile');
const tag = val('--tag', mobile ? 'movil' : 'escritorio');
const routes = val('--routes', 'inicio,datos,modelos,dependencia,trayectorias,entregables,aprender,manual').split(',');

const app = await openApp({ example: has('--example'), theme: has('--dark') ? 'dark' : 'light', ...(mobile ? { width: 390, height: 844 } : {}) });
let failed = false;
try {
  for (const r of routes) {
    await goto(app.page, r);
    await app.page.waitForTimeout(900);
    const f = await shot(app.page, `${tag}-${r}`);
    console.log('captura', f);
  }
  const st = await app.page.evaluate(() => {
    const s = window.__riesgoLab.getState();
    return { project: s.project?.name || null, vars: s.project?.variables.map((v) => [v.symbol, v.fit ? 'fit' : '-', v.model?.vol, v.model?.dist]) || [], gen: !!s.runtime.generation, storage: s.caps.storage };
  });
  console.log('estado', JSON.stringify(st));
} catch (e) {
  failed = true;
  console.log('FALLO', e.message);
  try { await shot(app.page, `${tag}-fallo`); } catch { /* nada */ }
}
if (app.errors.length) { console.log('ERRORES DE CONSOLA:'); for (const e of [...new Set(app.errors)].slice(0, 25)) console.log(' -', e.slice(0, 400)); }
await app.close();
process.exit(failed || app.errors.length ? 1 : 0);
