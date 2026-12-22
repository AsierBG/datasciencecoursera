// Biblioteca de gráficos del laboratorio (Preact sobre ECharts). Punto de entrada único:
//   import { FanChart, LineChart, Histogram, … } from './charts.js';
// Requiere el global `echarts` (vendor/echarts.min.js) y css/tokens.css + css/charts.css.
// Galería con todos los componentes en uso: dev/charts.html · prueba: tests/e2e/charts.e2e.mjs
//
// Props comunes a todos los gráficos (salvo Sparkline):
//   title, subtitle, caption (pie «cómo leerlo», en la tipografía de lectura), ariaLabel,
//   height (número; por defecto uno sensato y menor en pantallas estrechas), unit,
//   percent (los valores son proporciones: 0,012 se escribe «1,2 %»).
// Todos llevan «Ver datos» (tabla accesible con lo dibujado), tooltip, teclado (flechas),
// estado «Sin datos», tema claro/oscuro en vivo y limpieza al desmontar.
// Los tiempos son epoch ms en hora de pared codificada como UTC.
//
// FanChart      times, bands { p, values }, mean?, central?, samplePaths?, history? { t, y }, freq,
//               selectedStep?, onStepSelect?(k), showPaths?, maxPaths?, historyFraction?, zoom?
// LineChart     series [{ name, t, y, color?, dashed?, emphasis? }], freq, marks? [{ t, label }],
//               bandsY? [{ from, to, label }], logScale?, zoom?, endLabels?, tools?
// MultiLine     panels [{ title, series, unit?, percent?, … }] + props de LineChart (pequeños múltiplos)
// Histogram     values | bins { edges, counts }, curves? [{ name, x, y, color?, dashed? }],
//               markers? [{ x, label, kind: 'mean'|'ref'|'threshold', showValue? }],
//               compare? { name, values }, name?, xLabel?, range? ('auto'|'full'|[lo, hi]), density?, maxBins?
// QQPlot        sample, dist? ('normal') | theoretical (+ distName?)
// AcfChart      acf (retardo 0 primero), n?, compare? { name, acf }, name?, maxLag?, lagUnit?
// Heatmap       labels, matrix, onCellClick?(i, j), selected? [i, j], valueName?, maxCell?
// ScatterChart  x, y, xLabel, yLabel, fitLine? (true | { slope, intercept, label }), highlightTails?,
//               tailLevel?, maxPoints?
// BarChart      categories, values, horizontal?, errorLow?, errorHigh?, highlight?, compare? { name, values },
//               name?, labels? ('auto'|true|false), xLabel?, color?
// Sparkline     y, width?, height?, color?, ariaLabel?
// EChart        option (objeto u (ctx) => opción; memoízala), legend?, table?, tools?, note?, events?, …
// ChartFrame    solo el marco: title, subtitle, legend, tools, table, note, caption, children
// chartToDataUrl(Component, props, { width = 900, height = 420, theme = 'light', pixelRatio = 2 }) → Promise<PNG data URL>

export { FanChart } from './charts/fan.js';
export { LineChart, MultiLine } from './charts/line.js';
export { Histogram } from './charts/histogram.js';
export { QQPlot } from './charts/qq.js';
export { AcfChart } from './charts/acf.js';
export { Heatmap } from './charts/heatmap.js';
export { ScatterChart } from './charts/scatter.js';
export { BarChart } from './charts/bar.js';
export { Sparkline } from './charts/sparkline.js';
export { chartToDataUrl } from './charts/export.js';
export {
  ChartFrame, EChart, Legend, DataTable, EmptyState,
  chartPalette, paletteFor, useChartTheme, useStable, seriesColor, seriesVar,
  tipEl, overlaySeries, hiddenAxis, unitGraphic, axisTickFormatter, timeTickFormatter, valueFormat, niceScale, zoomX,
} from './charts/core.js';
