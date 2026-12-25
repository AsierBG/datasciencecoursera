// Capturas del manual de uso: abre la aplicación en Chromium y guarda en app/manual/img/ una
// imagen de cada pantalla o tarjeta que el manual enseña.
//   node tools/manual_capturas.mjs        (después: python3 tools/build_manual.py)
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { startServer } from '../tests/e2e/helpers.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = resolve(fileURLToPath(new URL('../app/manual/img/', import.meta.url)));
const data = (f) => resolve(fileURLToPath(new URL(`../app/data/${f}`, import.meta.url)));
await mkdir(out, { recursive: true });

const { server, url } = await startServer();
const browser = await chromium.launch();
const EXPAND = 'html, body, #app, .shell { height: auto !important; } .shell { grid-template-rows: auto auto !important; } .main { overflow: visible !important; } .notebook { position: static !important; max-height: none !important; } @media (min-width: 861px) { .rail { overflow: visible !important; } }';
const QUIET = '.toasts, .toast { display: none !important; } * { scroll-behavior: auto !important; }';

async function open({ width = 1280, height = 800, example = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: 'light', locale: 'es-ES' });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__riesgoLab && window.__riesgoLab.getState().ready, null, { timeout: 30000 });
  await page.addStyleTag({ content: QUIET });
  if (example) {
    await page.getByRole('button', { name: 'Abrir el ejemplo guiado' }).click();
    await page.waitForFunction(() => { const s = window.__riesgoLab.getState(); return s.project && s.runtime.generation && s.ui.route === 'modelos'; }, null, { timeout: 120000 });
  }
  let tag = null;
  const api = {
    page, context,
    go: async (route, ui) => { await page.evaluate(([r, u]) => window.__riesgoLab.navigate(r, u || undefined), [route, ui || null]); await page.waitForTimeout(900); },
    expand: async (on) => { if (on && !tag) tag = await page.addStyleTag({ content: EXPAND }); if (!on && tag) { await tag.evaluate((el) => el.remove()); tag = null; } await page.waitForTimeout(300); },
    view: async (name) => { await page.evaluate(() => { window.scrollTo(0, 0); const m = document.querySelector('.main'); if (m) m.scrollTop = 0; }); await page.waitForTimeout(250); await page.screenshot({ path: `${out}/${name}.png` }); console.log('captura', name); },
    // Imagen de un elemento (o del tramo entre dos), con la página desplegada y altura máxima.
    snap: async (target, name, { maxH = 1000, until = null, pad = 6 } = {}) => {
      await api.expand(true);
      const loc = typeof target === 'string' ? page.locator(target).first() : target.first();
      await loc.waitFor({ state: 'visible', timeout: 20000 });
      await page.waitForTimeout(500);
      const box = async (l) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }; });
      const a = await box(loc);
      let h = a.h;
      if (until) { const b = await box(typeof until === 'string' ? page.locator(until).first() : until.first()); h = b.y + b.h - a.y; }
      await page.screenshot({ path: `${out}/${name}.png`, fullPage: true, clip: { x: Math.max(0, a.x - pad), y: Math.max(0, a.y - pad), width: a.w + 2 * pad, height: Math.min(h, maxH) + 2 * pad } });
      console.log('captura', name, Math.round(a.w), 'x', Math.round(Math.min(h, maxH)));
    },
  };
  return api;
}
const card = (page, text) => page.locator('.card', { hasText: text });

// ── 1. Portada y proyecto vacío: cargar y revisar ──────────────────────────────
{
  const a = await open({ height: 760 });
  await a.view('01-portada');
  await a.page.getByRole('button', { name: 'Crear un proyecto vacío' }).click();
  await a.page.waitForTimeout(600);
  const create = a.page.getByRole('button', { name: /^Crear/ }).last();
  if (await create.count()) { try { await a.page.fill('#nuevo-proyecto-nombre', 'Cobertura 2027'); await create.click(); } catch { /* ya creado */ } }
  await a.page.waitForFunction(() => !!window.__riesgoLab.getState().project, null, { timeout: 15000 });
  await a.go('datos');
  await a.snap('#datos-cargar', '03-datos-cargar');
  await a.page.setInputFiles('#datos-archivos', data('futuros_sinteticos.csv'));
  await a.page.waitForSelector('#imp-revision', { timeout: 30000 });
  await a.page.waitForTimeout(1200);
  await a.snap('#imp-revision', '04-datos-revision', { maxH: 820 });
  await a.context.close();
}

// ── 2. Proyecto de ejemplo: el recorrido completo ──────────────────────────────
{
  const a = await open({ example: true });
  const { page } = a;
  await a.go('inicio');
  await a.view('02-proyecto');
  await a.go('datos');
  await a.snap('#datos-variables', '05-datos-variables');
  await a.snap('#datos-frecuencia', '06-datos-frecuencia', { until: card(page, 'Cómo encajan en el tiempo'), maxH: 640 });

  await a.go('modelos', { variableTab: 'diagnostico' });
  await page.waitForSelector('#diag-resumen', { timeout: 60000 });
  await a.snap('.varpick', '07-modelos-diagnostico', { until: '#diag-resumen', maxH: 820 });

  await a.go('modelos', { variableTab: 'modelo' });
  await page.waitForSelector('#decision-vol', { timeout: 60000 });
  await page.click('#decision-vol');
  await page.waitForTimeout(700);
  await a.snap('#modelo-estado', '08-modelo-decisiones', { until: '#decision-vol-body', maxH: 1000 });
  await a.snap('#modelo-calibrado', '09-modelo-calibrado', { maxH: 780 });
  await page.click('#comparar-ejecutar');
  await page.waitForSelector('#candidatos [id^="elegir-"]', { timeout: 180000 });
  await page.waitForTimeout(1500);
  await a.snap('#modelo-comparar', '10-modelo-comparar', { maxH: 780 });

  await a.go('modelos', { variableTab: 'validacion' });
  await page.waitForSelector('#val-veredictos', { timeout: 60000 });
  await a.snap('#val-residuos', '11-validacion-residuos', { until: '#val-veredictos', maxH: 760 });
  await page.fill('#bt-horizon', '10');
  await page.fill('#bt-origins', '30');
  await page.click('#bt-run');
  await page.waitForSelector('#val-bt-resultado', { timeout: 180000 });
  await page.waitForTimeout(1500);
  await a.snap('#val-backtest', '12-validacion-backtest', { until: '#bt-cobertura', maxH: 860 });

  await a.go('dependencia');
  await page.waitForTimeout(1200);
  await a.snap(card(page, '¿Cuánto se mueven juntas?'), '13-dependencia-matriz', { maxH: 900 });
  await a.snap(card(page, '¿Cómo se simula esa dependencia?'), '14-dependencia-modo', { maxH: 640 });

  await a.go('trayectorias');
  await page.waitForTimeout(1200);
  await a.snap(card(page, '¿Cuántas trayectorias y de cuántos puntos?'), '15-trayectorias-peticion');
  await a.snap(card(page, 'Abanico de trayectorias'), '16-trayectorias-abanico', { maxH: 800 });
  await a.snap(card(page, '¿Se parecen las trayectorias a la historia?'), '17-trayectorias-comprobaciones', { maxH: 620 });

  await a.go('entregables');
  await page.waitForTimeout(1500);
  await a.snap(card(page, 'Las trayectorias'), '18-entregables-datos', { maxH: 760 });
  await page.getByRole('tab', { name: /Código Python/ }).click();
  await page.waitForTimeout(2500);
  await a.snap(card(page, 'El script, parte por parte'), '19-entregables-python', { maxH: 640 });
  await page.getByRole('tab', { name: /Informe/ }).click();
  await page.waitForTimeout(3500);
  await a.snap(card(page, 'Informe metodológico').last(), '20-entregables-informe', { maxH: 760 });

  await a.expand(false);
  await a.go('aprender');
  await a.view('21-aprender');
  await a.context.close();
}

// ── 3. En el móvil ─────────────────────────────────────────────────────────────
{
  const a = await open({ width: 390, height: 800, example: true });
  await a.go('trayectorias');
  await a.page.waitForTimeout(1200);
  await a.view('22-movil');
  await a.context.close();
}

await browser.close();
await new Promise((r) => server.close(r));
