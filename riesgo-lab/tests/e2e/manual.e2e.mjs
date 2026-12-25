// Pantalla Manual: el manual de uso se abre dentro de la aplicación, sigue su tema y
// se llega a cada apartado desde el cuaderno del paso correspondiente.
//   node tests/e2e/manual.e2e.mjs
import { openApp, goto, shot } from './helpers.mjs';

let failed = false;
const check = (ok, text) => { console.log(`${ok ? 'ok   ' : 'FALLO'} ${text}`); if (!ok) failed = true; };
const inFrame = (page, fn, arg) => page.evaluate(([f, a]) => {
  const doc = document.querySelector('.manual-frame').contentDocument;
  return new Function('doc', 'a', `return (${f})(doc, a)`)(doc, a);
}, [fn.toString(), arg ?? null]);

for (const [name, width, height] of [['escritorio', 1280, 900], ['movil', 390, 844]]) {
  // Sin proyecto: el manual se puede abrir desde el carril.
  const app = await openApp({ width, height });
  const { page } = app;
  try {
    await page.locator('.rail-item', { hasText: 'Manual' }).click();
    await page.waitForSelector('.manual-frame', { timeout: 10000 });
    await page.waitForFunction(() => { const d = document.querySelector('.manual-frame').contentDocument; return d && d.readyState === 'complete' && d.querySelector('h1'); }, null, { timeout: 20000 });
    await page.waitForTimeout(800);
    const st = await inFrame(page, (doc) => ({
      h1: doc.querySelector('h1').textContent, embedded: doc.documentElement.hasAttribute('data-embedded'),
      images: doc.images.length, broken: [...doc.images].filter((i) => i.getAttribute('src') && !(i.complete && i.naturalWidth)).length,
      wide: doc.documentElement.scrollWidth > doc.defaultView.innerWidth + 1, frameH: doc.defaultView.innerHeight,
    }));
    check(st.h1 === 'Laboratorio de trayectorias' && st.embedded, `[${name}] el manual se abre dentro de la aplicación, sin proyecto`);
    check(st.images >= 22 && st.broken === 0, `[${name}] sus ${st.images} imágenes cargan (${st.broken} rotas)`);
    check(!st.wide && st.frameH > 400, `[${name}] ocupa la zona de trabajo (alto ${st.frameH}) y no se desborda a lo ancho`);
    const outer = await page.evaluate(() => { const m = document.querySelector('.main'); return { scrolls: m.scrollHeight > m.clientHeight + 1, route: window.__riesgoLab.getState().ui.route, hash: location.hash }; });
    check(!outer.scrolls && outer.route === 'manual' && outer.hash === '#manual', `[${name}] una sola barra de desplazamiento; ruta y dirección «#manual»`);

    // Sigue el tema de la aplicación.
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.waitForTimeout(300);
    const dark = await inFrame(page, (doc) => [doc.documentElement.getAttribute('data-theme'), getComputedStyle(doc.body).backgroundColor]);
    check(dark[0] === 'dark' && dark[1] !== 'rgb(242, 245, 244)', `[${name}] sigue el tema de la aplicación (${dark[1]})`);
    await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
    if (name === 'escritorio') await shot(page, 'manual-escritorio', { whole: false });
  } catch (e) { failed = true; console.log('FALLO', e.message.slice(0, 400)); }
  if (app.errors.length) { failed = true; console.log('ERRORES', [...new Set(app.errors)].slice(0, 6)); }
  await app.close();
}

// Con proyecto: del cuaderno de un paso a su apartado del manual, y vuelta por el carril.
{
  const app = await openApp({ example: true });
  const { page } = app;
  try {
    for (const [route, section] of [['datos', 'datos'], ['trayectorias', 'trayectorias'], ['modelos', 'modelos']]) {
      await goto(page, route);
      await page.waitForTimeout(700);
      await page.getByRole('button', { name: 'Ver este paso en el manual' }).first().click();
      await page.waitForFunction(() => { const f = document.querySelector('.manual-frame'); const d = f && f.contentDocument; return d && d.readyState === 'complete' && d.querySelector('h1'); }, null, { timeout: 20000 });
      await page.waitForTimeout(1200);
      const top = await inFrame(page, (doc, id) => Math.round(doc.getElementById(id).getBoundingClientRect().top), section);
      check(Math.abs(top) < 80, `desde el cuaderno de «${route}» se llega al apartado «${section}» (a ${top} px del borde)`);
    }
    await page.locator('.rail-item', { hasText: 'Manual' }).click();
    await page.waitForTimeout(1200);
    const y = await inFrame(page, (doc) => Math.round(doc.defaultView.scrollY));
    check(y < 5, `desde el carril, el manual se abre por el principio (desplazamiento ${y})`);
    await page.locator('.rail-item', { hasText: 'Trayectorias' }).click();
    await page.waitForTimeout(600);
    check(await page.evaluate(() => window.__riesgoLab.getState().ui.route === 'trayectorias' && !document.querySelector('.manual-frame')), 'y se vuelve a cualquier paso con el carril');
  } catch (e) { failed = true; console.log('FALLO', e.message.slice(0, 400)); }
  if (app.errors.length) { failed = true; console.log('ERRORES', [...new Set(app.errors)].slice(0, 6)); }
  await app.close();
}
console.log(failed ? 'FALLA' : 'OK');
process.exit(failed ? 1 : 0);
