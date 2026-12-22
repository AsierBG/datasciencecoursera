// Utilidades para probar la aplicación en un navegador real (Playwright + Chromium).
//
//   const app = await openApp({ width, height, theme, example })   → { page, browser, errors, url, close() }
//   await goto(page, 'modelos')                                     navega a una pantalla
//   await shot(page, 'nombre')                                      guarda tests/.tmp/nombre.png
//
// Cada llamada arranca su propio servidor estático en un puerto libre, así que varias
// pruebas pueden correr a la vez sin pisarse.

import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Playwright está instalado de forma global: se carga con require (la resolución ESM no lo encuentra).
const { chromium } = createRequire(import.meta.url)('playwright');

const root = resolve(fileURLToPath(new URL('../../app/', import.meta.url)));
const tmp = resolve(fileURLToPath(new URL('../.tmp/', import.meta.url)));
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.py': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

export function startServer() {
  return new Promise((res) => {
    const server = createServer(async (req, reply) => {
      try {
        let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (p.endsWith('/')) p += 'index.html';
        const file = normalize(join(root, p));
        if (!file.startsWith(root)) { reply.writeHead(403).end(); return; }
        await stat(file);
        reply.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
        reply.end(await readFile(file));
      } catch {
        reply.writeHead(404, { 'content-type': 'text/plain' }).end('404');
      }
    });
    server.listen(0, '127.0.0.1', () => res({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}

/**
 * Abre la aplicación. Opciones:
 *   width, height   tamaño de la ventana (por defecto 1280 × 900; móvil: 390 × 844)
 *   theme           'light' | 'dark'
 *   example         true → crea el proyecto de ejemplo (tres futuros modelizados y trayectorias generadas)
 *   path            ruta dentro de app/ (por defecto 'index.html')
 */
export async function openApp({ width = 1280, height = 900, theme = 'light', example = false, path = '' } = {}) {
  const { server, url } = await startServer();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: theme, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => { if (!r.url().includes('fonts.g')) errors.push(`requestfailed: ${r.url()}`); });
  await page.goto(url + path);
  if (!path) {
    await page.waitForFunction(() => window.__riesgoLab && window.__riesgoLab.getState().ready, null, { timeout: 30000 });
    if (example) {
      await page.getByRole('button', { name: 'Abrir el ejemplo guiado' }).click();
      await page.waitForFunction(() => {
        const s = window.__riesgoLab.getState();
        return s.project && s.runtime.generation && s.ui.route === 'modelos';
      }, null, { timeout: 120000 });
    }
  }
  return {
    page, browser, errors, url,
    close: async () => { await browser.close(); await new Promise((r) => server.close(r)); },
  };
}

export async function goto(page, route) {
  await page.evaluate((r) => window.__riesgoLab.navigate(r), route);
  await page.waitForTimeout(350);
}

/**
 * Captura de pantalla en tests/.tmp/<name>.png. Con `whole: true` (por defecto) despliega
 * la zona de trabajo, que normalmente tiene su propio scroll, para que salga la pantalla entera.
 */
export async function shot(page, name, { whole = true } = {}) {
  await mkdir(tmp, { recursive: true });
  const file = join(tmp, `${name}.png`);
  let tag = null;
  if (whole) {
    tag = await page.addStyleTag({ content: 'html, body, #app, .shell { height: auto !important; } .shell { grid-template-rows: auto auto !important; } .main { overflow: visible !important; } .notebook { position: static !important; max-height: none !important; } @media (min-width: 861px) { .rail { overflow: visible !important; } }' });
    await page.waitForTimeout(250);
  }
  await page.screenshot({ path: file, fullPage: true });
  if (tag) await tag.evaluate((el) => el.remove());
  return file;
}
