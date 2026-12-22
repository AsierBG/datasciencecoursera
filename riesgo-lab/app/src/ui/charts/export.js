// chartToDataUrl — dibuja un gráfico fuera de pantalla, en el tema que se pida, y devuelve
// un PNG (data URL). Lo usa el informe metodológico para incluir las figuras.

import { html, render } from '../../../vendor/htm-preact.js';
import { ChartEnv, paletteFor, loadChartFonts } from './core.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {Function} Component  FanChart, LineChart, Histogram, Heatmap, AcfChart, BarChart… (cualquiera basado en EChart)
 * @param {object} props        las mismas que en pantalla; `title`, `subtitle` y la leyenda se pintan dentro de la imagen
 * @param {{ width?: number, height?: number, theme?: 'light'|'dark', pixelRatio?: number, timeout?: number }} [opts]
 * @returns {Promise<string>}   data URL PNG de width×height puntos CSS (× pixelRatio píxeles)
 * Rechaza si el gráfico no tiene datos («Sin datos») o no llega a dibujarse.
 */
export async function chartToDataUrl(Component, props = {}, { width = 900, height = 420, theme = 'light', pixelRatio = 2, timeout = 8000 } = {}) {
  if (typeof document === 'undefined' || !globalThis.echarts) throw new Error('chartToDataUrl necesita el navegador y ECharts cargado');
  if (typeof Component !== 'function') throw new Error('chartToDataUrl: falta el componente de gráfico');
  // Las fuentes web tienen que estar listas: el lienzo no se repinta cuando llegan.
  await Promise.race([loadChartFonts(), wait(1500)]);
  const pal = paletteFor(theme);
  const w = Math.max(120, Math.round(width)), h = Math.max(80, Math.round(height));
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = `position:fixed;left:-100000px;top:0;width:${w}px;height:${h}px;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict;`;
  document.body.appendChild(host);
  let timer = 0;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('chartToDataUrl: el gráfico no llegó a dibujarse')), timeout);
      const env = {
        pal, width: w, height: h,
        onReady: (chart) => {
          try { resolve(chart.getDataURL({ type: 'png', pixelRatio, backgroundColor: pal.surface })); } catch (err) { reject(err); }
        },
        onEmpty: () => reject(new Error('Sin datos')),
        onError: (err) => reject(err),
      };
      try {
        render(html`<${ChartEnv.Provider} value=${env}><${Component} ...${props} /><//>`, host);
      } catch (err) { reject(err); }
      // Un componente que no pinta sobre EChart (p. ej. Sparkline) nunca avisará: mejor fallar pronto.
      setTimeout(() => { if (!host.querySelector('.chart-plot')) reject(new Error('chartToDataUrl: este componente no se puede exportar a imagen')); }, 250);
    });
  } finally {
    clearTimeout(timer);
    try { render(null, host); } catch { /* ya desmontado */ }
    host.remove();
  }
}
