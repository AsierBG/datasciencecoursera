# Pruebas en navegador

`helpers.mjs` arranca un servidor propio y abre la aplicación en Chromium:

```js
import { openApp, goto, shot } from './helpers.mjs';

const app = await openApp({ example: true });          // crea el proyecto de ejemplo (3 futuros modelizados y trayectorias generadas)
await goto(app.page, 'modelos');                        // navega a una pantalla
await app.page.evaluate(() => window.__riesgoLab.getState().project.variables.length);
const png = await shot(app.page, 'mi-captura');         // tests/.tmp/mi-captura.png (pantalla entera)
if (app.errors.length) { console.log(app.errors); process.exitCode = 1; }
await app.close();
```

Opciones de `openApp`: `width`, `height` (móvil: 390 × 844), `theme: 'light' | 'dark'`, `example`.
`window.__riesgoLab` expone `getState()` y `navigate(ruta)`.
`node tests/e2e/smoke.mjs --example [--mobile] [--dark] [--routes a,b]` recorre pantallas y hace capturas.
