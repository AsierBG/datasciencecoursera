// Biblioteca de gráficos del laboratorio (Preact sobre ECharts). Punto de entrada único:
//   import { FanChart, LineChart, Histogram, … } from './charts.js';
// Requiere el global `echarts` (vendor/echarts.min.js) y css/tokens.css + css/charts.css.
// Galería con todos los componentes y sus props: dev/charts.html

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
  chartPalette, paletteFor, useChartTheme, seriesColor, seriesVar,
  tipEl, overlaySeries, hiddenAxis, unitGraphic, axisTickFormatter, timeTickFormatter, valueFormat, niceScale, zoomX,
} from './charts/core.js';
