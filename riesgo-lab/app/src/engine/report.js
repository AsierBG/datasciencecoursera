/**
 * report.js — informe metodológico: de los datos estructurados del proyecto a un documento.
 *
 * Qué hace
 * ────────
 * Construye, de forma determinista y sin ninguna IA, el documento que acompaña a las
 * trayectorias: qué se ha generado y con qué datos, qué decisiones de modelización se han
 * tomado y con qué evidencia, cómo se han calibrado y validado los modelos, cómo se ha
 * modelizado la dependencia, qué comprobaciones ha pasado la simulación y cuáles son sus
 * límites. El mismo modelo de documento se vuelca a Markdown y a HTML autónomo.
 *
 * API pública
 * ───────────
 *   buildReport(input, { strict = false } = {}) → ReportModel
 *     input = { project, series, fits, diagnostics, backtests, recipe | null, summary | null,
 *               checks | null, dependence | null, executiveSummary | null, generatedAt: ms,
 *               utcOffsetMinutes?: number,   // opcional: para escribir fechas y horas en hora local
 *               content?: {…} }              // opcional: sustituye a content/index.js (tests)
 *     Todo es opcional salvo `project`: lo que falta se omite o se explica; nunca lanza.
 *
 *   ReportModel = {
 *     title, subtitle, generatedAt, generatedAtLabel,
 *     project: { name, description },
 *     request: { nPaths, nSteps, nVars, freq, generated, label },
 *     sections: [{ id, number, title, blocks: [Block] }]
 *   }
 *   Block =
 *     | { type: 'heading', level: 3 | 4, text }                       texto llano
 *     | { type: 'p', text }                                           con marcado en línea
 *     | { type: 'list', items: [text] }                               con marcado en línea
 *     | { type: 'kv', items: [[label, value]] }                       texto llano
 *     | { type: 'table', caption?, columns: [{ label, align: 'left' | 'right' }], rows: [[celda]] }   texto llano
 *     | { type: 'math', tex }                                         TeX sin delimitadores
 *     | { type: 'note', tone: 'info' | 'warn', text }                 con marcado en línea
 *     | { type: 'figure', id, caption }                               texto llano
 *
 *   renderMarkdown(model) → string                                    Markdown (GFM), mates con $…$ / $$…$$
 *   renderHtml(model, { figures = {}, mathToHtml = null } = {}) → string     documento HTML autónomo
 *   inlineTokens(text) → [{ t: 'text', v } | { t: 'b' | 'i', c: tokens } | { t: 'math', v }]
 *                                                                     trozos de un texto con marcado en línea
 *
 * Texto enriquecido y texto llano
 * ────────────────────────────────
 * Llevan el marcado en línea de content/markup.js (**negrita**, *cursiva*, matemáticas $…$)
 * los campos `text` de `p` y `note` y los elementos de `list`. Todo lo demás es TEXTO LLANO
 * y se pinta tal cual: títulos, encabezados, etiquetas y valores de `kv`, rótulos de columna,
 * celdas y pies de tabla y de figura (los símbolos van ahí en Unicode: ϕ, σ, λ_J…).
 * Los enlaces al glosario [[id]] / [[id|texto]] se sustituyen por su texto visible al
 * construir el modelo.
 * El texto que viene del usuario (nombres, unidades, notas, nombres de archivo) nunca se
 * interpreta como marcado: en los campos con marcado, sus caracteres con significado se
 * guardan seguidos de la marca invisible U+2060 ("$\u2060", "[\u2060" y, para el asterisco,
 * "∗\u2060"), que `inlineTokens` y los dos volcados deshacen. Quien pinte el modelo por su
 * cuenta puede usar `inlineTokens(text)` para obtener los mismos trozos que usa el informe.
 *
 * Los textos largos salen de content/index.js (REPORT_TEXT, LIMITATIONS, PARAMS, TESTS,
 * GLOSSARY…). Si ese módulo o alguno de sus textos no está disponible, se usa una
 * redacción propia equivalente (constante FB): el informe nunca queda con huecos.
 */

import { specName } from './advisor.js';
import { FREQS, periodsPerYear, nextTimes } from './core/time.js';
import { lgamma } from './core/special.js';
import { auto, num as fmtNum, int, pct, pval, dateFor, dateTime } from '../ui/fmt.js';

// Los contenidos didácticos se cargan sin que su ausencia impida generar el informe.
let CONTENT = {};
try {
  CONTENT = await import('../content/index.js');
} catch {
  CONTENT = {};
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Utilidades
// ═════════════════════════════════════════════════════════════════════════════════════

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
/** Número con decimales fijos; un valor que redondea a cero se escribe sin signo ("0,00", no "−0,00"). */
const num = (x, digits = 2) => fmtNum(x, digits).replace(/^−(0(?:,0+)?)$/, '$1');
const arr = (x) => (Array.isArray(x) ? x : []);
const obj = (x) => (x && typeof x === 'object' ? x : {});
const str = (x) => (typeof x === 'string' ? x.trim() : (isNum(x) ? String(x) : ''));
const longStr = (x) => (typeof x === 'string' && x.trim() ? x : '');
const seq = (x) => (x && typeof x.length === 'number' ? x : []);

/**
 * Marca invisible (U+2060) que acompaña a los caracteres del usuario que, sin ella, serían
 * marcado. Es invisible también para quien pinte el texto sin conocer el convenio.
 */
const WJ = '\u2060';
/** Texto del usuario listo para insertarse en texto con marcado (una línea, nunca se interpreta). */
function lit(text) {
  return str(text).replace(/\u2060/g, '').replace(/\s+/g, ' ').replace(/\*/g, `\u2217${WJ}`).replace(/[$[]/g, `$&${WJ}`);
}
const quote = (text) => `«${lit(text)}»`;
/** Cita que cierra una frase: el punto va fuera de las comillas. */
const quoteEnd = (text) => `«${lit(text).replace(/[.\s]+$/, '')}».`;
const pl = (n, one, many) => (Math.abs(n) === 1 ? one : many);

/** "a", "a y b", "a, b y c". */
function joinEs(items) {
  const xs = items.filter((s) => s !== null && s !== undefined && s !== '');
  if (xs.length <= 1) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;
}

/** Primera letra en mayúscula / en minúscula (sin tocar siglas: "GARCH(1,1)"). */
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const low = (s) => (s && !/^[A-ZÁÉÍÓÚÑ]{2}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s || '');
/** Quita el punto final para poder encadenar frases. */
const noDot = (s) => str(s).replace(/[.\s]+$/, '');
/** Asegura el punto final. */
const dot = (s) => { const t = str(s); return t && !/[.!?…:]$/.test(t) ? `${t}.` : t; };

const fx = (x, sig = 4) => auto(x, sig);
/** Decimales con los que una columna de cifras del orden de `ref` enseña `sig` cifras significativas. */
function decimalsFor(ref, sig = 4) {
  if (!isNum(ref) || ref === 0) return 2;
  return Math.max(0, Math.min(8, sig - 1 - Math.floor(Math.log10(Math.abs(ref)))));
}
const maxAbs = (xs) => Array.from(xs).filter(isNum).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const withUnit = (x, unit, sig = 4) => (isNum(x) ? `${auto(x, sig)}${unit ? ` ${lit(unit)}` : ''}` : '—');
/** p-valor de KPSS: está acotado a [0,01, 0,10] por la tabla de valores críticos. */
function pvalBounded(test) {
  const t = obj(test);
  if (!isNum(t.pValue)) return '—';
  if (t.pValueBound === 'lower') return `> ${num(t.pValue, 2)}`;
  if (t.pValueBound === 'upper') return `< ${num(t.pValue, 2)}`;
  return pval(t.pValue);
}

const freqLabel = (freq) => (FREQS[freq] ? FREQS[freq].label.toLowerCase() : 'sin determinar');
/** "90 sesiones", "1 hora"… */
function stepsText(n, freq) {
  if (!isNum(n)) return '—';
  const f = FREQS[freq];
  return `${int(n)} ${f ? (n === 1 ? f.unit : f.units) : (n === 1 ? 'paso' : 'pasos')}`;
}
/** "11,4 sesiones" con decimales (stepsLabel solo sirve para enteros). */
function stepsDec(n, freq) {
  if (!isNum(n)) return '—';
  const f = FREQS[freq];
  const digits = n >= 100 ? 0 : 1;
  const one = Math.abs(n - 1) < 0.05;
  return `${num(n, digits)} ${f ? (one ? f.unit : f.units) : (one ? 'paso' : 'pasos')}`;
}
/** "del 02 ene 2024 al 31 dic 2025" / "de ene 2024 a dic 2025". */
function rangeText(a, b, freq) {
  if (!isNum(a) || !isNum(b)) return '';
  return freq === 'M' || freq === 'Q' || freq === 'Y' ? `de ${dateFor(a, freq)} a ${dateFor(b, freq)}` : `del ${dateFor(a, freq)} al ${dateFor(b, freq)}`;
}

/** Duración de `n` pasos en tiempo de calendario, entre paréntesis; vacío si no añade nada a los pasos. */
function spanNote(n, freq) {
  const s = calendarSpan(n, freq);
  if (!s) return '';
  const same = { QH: /minutos$/, H: /horas$/, D: /días naturales$/, M: /meses$/, Y: /años$/ }[freq];
  return same && same.test(s) ? '' : ` (${s})`;
}

/** Duración aproximada en tiempo de calendario de `n` pasos. */
function calendarSpan(n, freq) {
  if (!isNum(n) || !FREQS[freq]) return '';
  const days = (n * 365.25) / periodsPerYear(freq);
  if (days < 1 / 12) return `${num(days * 1440, 0)} minutos`;
  if (days < 2) return `${num(days * 24, 1)} horas`;
  if (days < 75) return `${num(days, 0)} días naturales`;
  if (days < 730) return `${num(days / 30.4375, 1)} meses`;
  return `${num(days / 365.25, 1)} años`;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Textos propios (se usan cuando content/ no aporta el suyo)
// ═════════════════════════════════════════════════════════════════════════════════════

const FB = {
  intro: [
    'Este informe documenta cómo se han generado las trayectorias simuladas del proyecto: de qué datos se parte, qué modelo se ha elegido para cada variable y con qué evidencia, cómo se han calibrado y validado los modelos, cómo se ha modelizado la dependencia entre variables, qué comprobaciones ha superado la simulación y cuáles son sus limitaciones.',
    'El documento se construye de forma automática y determinista a partir de los datos, los resultados de la calibración y las decisiones registradas en el proyecto. En su elaboración no interviene ningún modelo de lenguaje, salvo en el resumen ejecutivo cuando así se indica.',
  ].join('\n\n'),
  howToRead: [
    'El informe sigue el orden del trabajo. La sección 2 describe los datos de partida; la 3, el enfoque común a todas las variables; la 4 recoge, variable a variable, el diagnóstico, las decisiones, el modelo calibrado, su validación y la senda central; la 5, la dependencia entre variables; la 6, la generación de las trayectorias y las comprobaciones automáticas; la 7, las limitaciones; la 8, cómo reproducir las cifras, y la 9, el registro cronológico de decisiones.',
    'Los contrastes estadísticos se leen con un nivel de significación del 5 %: se rechaza la hipótesis de partida cuando el p-valor es inferior a 0,05. Salvo indicación en contra, los parámetros se expresan por paso y en la escala del modelo (logaritmos o niveles), y las magnitudes anualizadas usan el número de pasos por año de la frecuencia de los datos.',
  ].join('\n\n'),
  approach: [
    'Cada variable aleatoria se modeliza por separado con una familia común de modelos en tiempo discreto, a la frecuencia de los datos, que se construye por bloques: una transformación, una estacionalidad determinista opcional, una dinámica para la media (paseo aleatorio o reversión a la media), una dinámica para la volatilidad, una distribución para las innovaciones y, opcionalmente, un proceso de saltos. Los modelos clásicos (browniano geométrico, Ornstein-Uhlenbeck, GARCH, difusión con saltos de Merton, simulación histórica filtrada…) son combinaciones concretas de esos bloques.',
    'Los parámetros de cada modelo se estiman por máxima verosimilitud sobre el histórico de la variable. La dependencia entre variables se introduce después, sobre los shocks estandarizados de cada modelo, mediante una cópula o un remuestreo conjunto. Por último, las trayectorias se generan por simulación de Monte Carlo con un generador de números aleatorios reproducible.',
    'Las decisiones de cada bloque se apoyan en un diagnóstico estadístico del histórico y en la propuesta de un consejero por reglas, determinista y explicable. El usuario puede aceptar la propuesta o modificarla; ambas cosas quedan registradas en este informe.',
  ].join('\n\n'),
  reproducibility: 'Las trayectorias quedan determinadas por completo por la receta (parámetros calibrados, estructura de dependencia, sendas centrales y configuración de la petición) y por la semilla. Con la misma receta y la misma semilla se obtienen siempre las mismas cifras, con independencia del equipo, del orden de cálculo y del número de trayectorias que se pidan.',
  rng: 'Los números aleatorios proceden de Philox4x32-10 (Salmon et al., 2011), un generador basado en contador: cada número es una función pura de la semilla, la trayectoria, el paso y el flujo (la variable y el propósito del sorteo: shock, número de saltos, tamaño del salto…). No hay estado que arrastrar de un sorteo al siguiente, de modo que cualquier trayectoria, o cualquier tramo de ella, se puede regenerar de forma aislada, y el resultado no depende del orden de cálculo ni del número de trayectorias pedido. Los uniformes se convierten en normales por inversión (algoritmo AS241) y, cuando procede, en cuantiles de la distribución de cada variable.',
  blocks: {
    transform: {
      none: {
        statement: 'Se modeliza la variable en niveles, sin transformar: $x_t = y_t$.',
        rationale: 'Los shocks son aditivos, en las unidades de la variable, y las trayectorias pueden tomar valores negativos. Es la opción adecuada cuando la variable puede valer cero o menos, o cuando el tamaño de sus variaciones no depende del nivel.',
      },
      log: {
        statement: 'Se modeliza el logaritmo de la variable: $x_t = \\ln y_t$.',
        rationale: 'Los shocks son proporcionales al nivel y las trayectorias simuladas son siempre positivas. Es la opción habitual para precios estrictamente positivos.',
      },
    },
    seasonality: {
      off: {
        statement: 'No se incluye componente estacional: $s(\\tau) = 0$.',
        rationale: 'El modelo no impone ningún patrón de calendario a las trayectorias.',
      },
      on: {
        statement: 'Se incluye una estacionalidad determinista $s(\\tau)$, estimada por mínimos cuadrados sobre variables ficticias de calendario.',
        rationale: 'El patrón que se repite con el calendario se separa de la parte aleatoria, que describe solo las desviaciones respecto a ese patrón; de otro modo, el patrón se confundiría con volatilidad.',
      },
    },
    mean: {
      rw: {
        statement: 'La parte no estacional sigue un paseo aleatorio: $u_t = u_{t-1} + c + \\varepsilon_t$ (es decir, $\\phi = 1$).',
        rationale: 'No se supone ningún nivel de equilibrio: los shocks son permanentes y la incertidumbre crece con el horizonte.',
      },
      ar1: {
        statement: 'La parte no estacional revierte a un nivel de largo plazo según un proceso autorregresivo de orden 1: $u_t = c + \\phi\\,u_{t-1} + \\varepsilon_t$, con $\\lvert\\phi\\rvert \\lt 1$.',
        rationale: 'Las desviaciones respecto al nivel de largo plazo se corrigen gradualmente, de modo que la incertidumbre deja de crecer a partir de cierto horizonte.',
      },
    },
    vol: {
      const: {
        statement: 'La volatilidad de los shocks es constante: $\\sigma_t = \\sigma$.',
        rationale: 'Basta un parámetro. No reproduce rachas de volatilidad.',
      },
      ewma: {
        statement: 'La varianza condicional se actualiza con una media móvil exponencial de los shocks al cuadrado (EWMA).',
        rationale: 'La volatilidad simulada parte del nivel actual y reacciona a los shocks recientes; no tiene un nivel de largo plazo al que regresar.',
      },
      garch: {
        statement: 'La varianza condicional sigue un GARCH(1,1).',
        rationale: 'Reproduce las rachas de volatilidad: la volatilidad simulada parte del nivel actual y regresa gradualmente a su nivel de largo plazo.',
      },
      gjr: {
        statement: 'La varianza condicional sigue un GJR-GARCH, que añade al GARCH(1,1) una reacción distinta según el signo del shock.',
        rationale: 'Reproduce las rachas de volatilidad y su asimetría: los shocks de un signo elevan la volatilidad más que los del otro.',
      },
      egarch: {
        statement: 'El logaritmo de la varianza condicional sigue un EGARCH.',
        rationale: 'Reproduce las rachas de volatilidad y su asimetría sin restricciones de signo sobre los parámetros.',
      },
    },
    dist: {
      normal: {
        statement: 'Las innovaciones estandarizadas $z_t$ son normales.',
        rationale: 'Los movimientos extremos tienen la frecuencia que dicta la distribución normal.',
      },
      t: {
        statement: 'Las innovaciones estandarizadas $z_t$ siguen una t de Student estandarizada (varianza 1) con $\\nu$ grados de libertad estimados.',
        rationale: 'Los movimientos extremos son más frecuentes que con una normal, en la medida que piden los datos.',
      },
      empirical: {
        statement: 'Las innovaciones estandarizadas $z_t$ se remuestrean de los residuos estandarizados del propio ajuste.',
        rationale: 'No se supone ninguna forma para las colas ni para la asimetría; a cambio, no se generan innovaciones más extremas que las observadas.',
      },
    },
    jumps: {
      off: {
        statement: 'No se incluye proceso de saltos: $J_t = 0$.',
        rationale: 'Los movimientos extremos se atribuyen a la distribución de las innovaciones y, en su caso, a la volatilidad condicional.',
      },
      on: {
        statement: 'Se añade un proceso de saltos de Poisson compuesto: en cada paso llegan $N_t \\sim \\operatorname{Poisson}(\\lambda_J)$ saltos, cada uno de tamaño normal $\\mathcal{N}(\\mu_J, \\sigma_J^2)$.',
        rationale: 'Los picos se modelizan aparte de la variación ordinaria, con su frecuencia y su tamaño; aportan colas gruesas y asimetría.',
      },
    },
    drift: {
      hist: {
        statement: 'La senda central se obtiene del propio histórico: la deriva estimada, con paseo aleatorio, o el nivel de largo plazo estimado, con reversión a la media.',
        rationale: 'Se prolonga el comportamiento medio observado en el histórico.',
      },
      zero: {
        statement: 'La senda central no tiene tendencia: se mantiene en el último valor observado, con paseo aleatorio, o converge al nivel de largo plazo estimado, con reversión a la media.',
        rationale: 'La tendencia es lo que con menos precisión se estima a partir de un histórico, por lo que no se extrapola.',
      },
      manual: {
        statement: 'La senda central se fija manualmente: una deriva anual, con paseo aleatorio, o un nivel de largo plazo, con reversión a la media.',
        rationale: 'Refleja una hipótesis propia del usuario, no una estimación.',
      },
      curve: {
        statement: 'La senda central se ancla a una curva aportada por el usuario (por ejemplo, una curva forward o un presupuesto).',
        rationale: 'El modelo aporta la incertidumbre alrededor de la curva; el nivel central procede de información externa al histórico.',
      },
    },
    anchor: {
      median: {
        statement: 'La curva se toma como mediana de las trayectorias.',
        rationale: 'En logaritmos, la media de las trayectorias queda por encima de la curva por el efecto de la convexidad.',
      },
      mean: {
        statement: 'La curva se toma como media de las trayectorias: se aplica una corrección de convexidad, estimada con una simulación piloto.',
        rationale: 'Es la convención adecuada cuando la curva representa un valor esperado.',
      },
    },
    dependence: {
      independent: {
        statement: 'Las variables se simulan como independientes: los shocks de cada una se sortean por separado.',
        rationale: 'No se reproduce ninguna relación entre las variables.',
      },
      gaussian: {
        statement: 'Los shocks de las variables se enlazan con una cópula gaussiana, definida por la matriz de correlaciones.',
        rationale: 'Reproduce las correlaciones; los movimientos extremos conjuntos tienen la frecuencia que implica la normal multivariante.',
      },
      t: {
        statement: 'Los shocks de las variables se enlazan con una cópula t, definida por la matriz de correlaciones y por sus grados de libertad $\\nu$.',
        rationale: 'Mantiene las correlaciones y añade dependencia en las colas: los movimientos extremos coinciden con más frecuencia que bajo la cópula gaussiana.',
      },
      historical: {
        statement: 'Los shocks se obtienen remuestreando conjuntamente las fechas del histórico: en cada paso se toma, para todas las variables, la fila de residuos estandarizados de una misma fecha.',
        rationale: 'Se conserva la dependencia observada, cualquiera que sea su forma, sin suponer una cópula paramétrica; a cambio, no se generan combinaciones de shocks distintas de las observadas.',
      },
    },
  },
  limitations: {
    muestra_corta: { title: 'Muestra corta', text: 'Alguno de los históricos tiene pocas observaciones. Los parámetros estimados con muestras cortas tienen un margen de error amplio, en especial los de volatilidad, colas y saltos, y los contrastes tienen poca potencia.' },
    parametros_constantes: { title: 'Parámetros constantes y sin incertidumbre de estimación', text: 'Los parámetros se estiman una vez con todo el histórico y se mantienen fijos durante la simulación. No se simula la incertidumbre de estimación: la dispersión de las trayectorias refleja el riesgo del proceso, no el error de los parámetros.' },
    riesgo_de_modelo: { title: 'Riesgo de modelo', text: 'Todo modelo es una simplificación. Otras especificaciones igualmente defendibles pueden producir distribuciones distintas, sobre todo en las colas y a horizontes largos. Las trayectorias deben interpretarse como escenarios coherentes con las hipótesis descritas, no como previsiones.' },
    saltos_independientes: { title: 'Saltos independientes entre variables', text: 'Los saltos de cada variable se sortean por separado: el modelo no genera saltos simultáneos en varias variables más allá de la coincidencia casual. La dependencia actúa solo sobre la parte ordinaria de los shocks.' },
    copula_gaussiana_colas: { title: 'La cópula gaussiana no tiene dependencia en las colas', text: 'Con la cópula gaussiana, la probabilidad de movimientos extremos simultáneos decae con rapidez: los episodios en los que varias variables se mueven mucho a la vez pueden quedar infrarrepresentados.' },
    correlacion_constante: { title: 'Correlación constante', text: 'La dependencia se resume en una matriz de correlaciones fija, estimada con todo el histórico común. Las correlaciones cambian en el tiempo y suelen aumentar en los episodios de tensión; el modelo no lo recoge.' },
    estacionalidad_determinista: { title: 'Estacionalidad determinista', text: 'El patrón de calendario se supone fijo e igual al estimado en el histórico. No se modelizan cambios en la forma del perfil, ni festivos u otros efectos de calendario no incluidos.' },
    deriva_historica: { title: 'Deriva histórica extrapolada', text: 'Con paseo aleatorio y deriva histórica, la tendencia media observada se prolonga durante todo el horizonte. La deriva es el parámetro peor determinado por un histórico y su extrapolación puede dominar el resultado a horizontes largos.' },
    sin_cambios_de_regimen: { title: 'Sin cambios de régimen', text: 'Los modelos no contemplan cambios estructurales (regulatorios, tecnológicos o de mercado) distintos de los presentes en el histórico. El futuro simulado se parece estadísticamente al pasado utilizado para calibrar.' },
    frecuencia_remuestreada: { title: 'Frecuencia remuestreada', text: 'Alguna serie se ha agregado a una frecuencia distinta de la original. La agregación suaviza los extremos y altera la volatilidad y la autocorrelación respecto a los datos de origen.' },
    sin_historico: { title: 'Variables sin histórico', text: 'Alguna variable se ha definido por parámetros, sin datos. Sus parámetros proceden del juicio experto y no han podido contrastarse ni validarse estadísticamente; su dependencia con las demás variables tampoco se ha estimado.' },
    horizonte_largo: { title: 'Horizonte largo frente al histórico', text: 'El horizonte simulado es largo en comparación con el histórico disponible. La incertidumbre de los parámetros, en particular la de la deriva y la del nivel de largo plazo, pesa más cuanto más lejos se simula.' },
    medida_real: { title: 'Medida de probabilidad real', text: 'Los modelos se calibran con precios históricos y describen la dinámica bajo la medida de probabilidad real (salvo en el nivel central, cuando se ancla a una curva de mercado). No son, por construcción, modelos de valoración neutral al riesgo.' },
    media_log_colas_t: { title: 'Media no finita con colas t en logaritmos', text: 'En un modelo en logaritmos con innovaciones t de Student, la esperanza teórica de la variable simulada no es finita. La media de las trayectorias es un estadístico muestral dominado por unas pocas trayectorias extremas, y lo mismo ocurre con la corrección de convexidad cuando se ancla la media a una curva. La mediana y los percentiles no se ven afectados.' },
    empirica_acotada: { title: 'Remuestreo acotado por el histórico', text: 'Las innovaciones empíricas y el remuestreo histórico conjunto solo reproducen shocks ya observados: en un paso no se generan movimientos más extremos que los del histórico.' },
  },
  params: {
    c: { symbol: 'c', name: 'Constante de la ecuación de la media' },
    phi: { symbol: '\\phi', name: 'Coeficiente autorregresivo' },
    theta: { symbol: '\\theta', name: 'Nivel de largo plazo' },
    kappa: { symbol: '\\kappa', name: 'Velocidad de reversión' },
    halfLife: { symbol: 't_{1/2}', name: 'Semivida' },
    sigma: { symbol: '\\sigma', name: 'Volatilidad por paso' },
    annualVol: { symbol: '\\sigma_{\\text{anual}}', name: 'Volatilidad anualizada' },
    omega: { symbol: '\\omega', name: 'Constante de la varianza' },
    alpha: { symbol: '\\alpha', name: 'Reacción al último shock' },
    beta: { symbol: '\\beta', name: 'Memoria de la varianza' },
    gamma: { symbol: '\\gamma', name: 'Asimetría de la volatilidad' },
    persistence: { symbol: '\\alpha+\\beta', name: 'Persistencia de la volatilidad' },
    longRunVol: { symbol: '\\bar\\sigma', name: 'Volatilidad de largo plazo' },
    lambda: { symbol: '\\lambda', name: 'Factor de olvido del EWMA' },
    nu: { symbol: '\\nu', name: 'Grados de libertad' },
    jumpLambda: { symbol: '\\lambda_J', name: 'Frecuencia de saltos' },
    jumpMu: { symbol: '\\mu_J', name: 'Tamaño medio del salto' },
    jumpSigma: { symbol: '\\sigma_J', name: 'Dispersión del tamaño del salto' },
  },
};

const SECTIONS = [
  ['resumen', 'Resumen'],
  ['datos', 'Datos de partida'],
  ['enfoque', 'Enfoque metodológico'],
  ['variables', 'Modelización de cada variable'],
  ['dependencia', 'Dependencia entre variables'],
  ['generacion', 'Generación de trayectorias'],
  ['limitaciones', 'Limitaciones y riesgo de modelo'],
  ['reproducibilidad', 'Reproducibilidad'],
  ['decisiones', 'Registro de decisiones'],
];

const BLOCK_ORDER = ['transform', 'seasonality', 'mean', 'vol', 'dist', 'jumps', 'drift'];
const BLOCK_LABEL = {
  transform: 'Transformación', seasonality: 'Estacionalidad', mean: 'Dinámica de la media', vol: 'Volatilidad',
  dist: 'Distribución de las innovaciones', jumps: 'Saltos', drift: 'Senda central',
};
const OPTION_LABEL = {
  transform: { none: 'Sin transformar (niveles)', log: 'Logaritmo' },
  seasonality: { off: 'Sin estacionalidad', on: 'Con estacionalidad' },
  mean: { rw: 'Paseo aleatorio', ar1: 'Reversión a la media' },
  vol: { const: 'Constante', ewma: 'EWMA', garch: 'GARCH(1,1)', gjr: 'GJR-GARCH', egarch: 'EGARCH' },
  dist: { normal: 'Normal', t: 't de Student', empirical: 'Empírica (residuos)' },
  jumps: { off: 'Sin saltos', on: 'Con saltos' },
  drift: { hist: 'Histórica', zero: 'Sin tendencia', manual: 'Manual', curve: 'Anclada a una curva' },
  dependence: { independent: 'Variables independientes', gaussian: 'Cópula gaussiana', t: 'Cópula t', historical: 'Remuestreo histórico conjunto' },
};
const COMPONENT_LABEL = { hod: 'hora del día', dow: 'día de la semana', moy: 'mes del año' };
const KIND_LABEL = { historical: 'Histórico', parametric: 'Por parámetros', deterministic: 'Determinista' };
const SOURCE_LABEL = { usuario: 'Usuario', consejero: 'Consejero', claude: 'Claude' };
const SOURCE_AGENT = { usuario: 'el usuario', consejero: 'el usuario, a propuesta del consejero de la aplicación', claude: 'el usuario, a sugerencia de Claude (el asistente integrado)' };
const METHOD_LABEL = { pearson: 'Pearson', spearman: 'Spearman', kendall: 'Kendall' };
const IID_NAMES = {
  normal: 'Normal', lognormal: 'Lognormal', t: 't de Student', uniform: 'Uniforme', triangular: 'Triangular', pert: 'PERT',
  gamma: 'Gamma', beta: 'Beta', weibull: 'Weibull', exponential: 'Exponencial', empirical: 'Empírica (muestra aportada)',
  bernoulli: 'Bernoulli', poisson: 'Poisson',
};
const IID_PARAM_LABEL = {
  mu: 'Media (μ)', sigma: 'Desviación típica (σ)', nu: 'Grados de libertad (ν)', loc: 'Posición', scale: 'Escala',
  min: 'Mínimo', max: 'Máximo', mode: 'Valor más probable', lambda: 'Lambda (λ)', alpha: 'Alfa (α)', beta: 'Beta (β)',
  shape: 'Forma', rate: 'Tasa', p: 'Probabilidad (p)', sample: 'Muestra',
};
const DOW = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// ═════════════════════════════════════════════════════════════════════════════════════
// Bloques del documento
// ═════════════════════════════════════════════════════════════════════════════════════

const h3 = (text) => ({ type: 'heading', level: 3, text: str(text) });
const h4 = (text) => ({ type: 'heading', level: 4, text: str(text) });
const para = (text) => ({ type: 'p', text: str(text) });
const list = (items) => ({ type: 'list', items: arr(items).map(str).filter(Boolean) });
// Los valores de kv, las celdas y los pies son texto llano: se escriben como el resto (con
// `lit` para el texto del usuario) y aquí se les quita el marcado.
const kv = (items) => ({ type: 'kv', items: arr(items).filter((it) => it && str(it[0]) && str(it[1])).map((it) => [str(it[0]), plainOf(it[1])]) });
const table = (caption, columns, rows) => ({
  type: 'table',
  caption: plainOf(caption),
  columns: columns.map((c) => (typeof c === 'string' ? { label: c, align: 'left' } : { label: str(c.label), align: c.align === 'right' ? 'right' : 'left' })),
  rows: arr(rows).map((r) => columns.map((_, i) => plainOf(r[i]))),
});
const math = (tex) => ({ type: 'math', tex: str(tex) });
const note = (tone, text) => ({ type: 'note', tone: tone === 'warn' ? 'warn' : 'info', text: str(text) });
const figure = (id, caption) => ({ type: 'figure', id: str(id), caption: plainOf(caption) });
const R = (label) => ({ label, align: 'right' });

/** ¿Tiene contenido el bloque? (los vacíos no entran en el documento) */
function hasContent(b) {
  if (!b || typeof b !== 'object') return false;
  switch (b.type) {
    case 'heading': case 'p': case 'note': return !!b.text;
    case 'list': case 'kv': return b.items.length > 0;
    case 'table': return b.rows.length > 0 && b.columns.length > 0;
    case 'math': return !!b.tex;
    case 'figure': return !!b.id;
    default: return false;
  }
}

/** Sustituye los enlaces al glosario por su texto visible. */
function resolveTerms(text, glossary) {
  const G = obj(glossary);
  return String(text ?? '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, id, shown) => {
    if (shown) return shown;
    const key = id.trim();
    const term = G[key] && typeof G[key].term === 'string' ? G[key].term : null;
    return term ? term.toLowerCase() : key.replace(/_/g, ' ');
  });
}

/** Texto enriquecido de varios párrafos → bloques (p, list, math). */
function richBlocks(text, glossary) {
  const src = resolveTerms(String(text ?? '').replace(/\r/g, ''), glossary);
  const out = [];
  for (const raw of src.split(/\n\s*\n/)) {
    const chunk = raw.trim();
    if (!chunk) continue;
    for (const seg of chunk.split(/(\$\$[\s\S]+?\$\$)/)) {
      const s = seg.trim();
      if (!s) continue;
      const disp = s.match(/^\$\$([\s\S]+)\$\$$/);
      if (disp) { out.push(math(disp[1].trim())); continue; }
      let textLines = [];
      let items = [];
      const flushText = () => { if (textLines.length) { out.push(para(textLines.join(' '))); textLines = []; } };
      const flushItems = () => { if (items.length) { out.push(list(items)); items = []; } };
      for (const line of s.split('\n')) {
        const l = line.trim();
        if (!l) continue;
        const item = l.match(/^(?:[-•]|\d{1,2}[.)])\s+(.*)$/);
        const head = l.match(/^#{1,6}\s+(.*)$/);
        if (item) { flushText(); items.push(item[1]); } else if (head) { flushText(); flushItems(); out.push(para(`**${head[1].replace(/\*\*/g, '')}**`)); } else { flushItems(); textLines.push(l); }
      }
      flushText();
      flushItems();
    }
  }
  return out.filter(hasContent);
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Contexto: todo lo que se sabe del proyecto, ya normalizado
// ═════════════════════════════════════════════════════════════════════════════════════

function safeSpecName(spec) {
  try {
    const n = specName(spec);
    if (typeof n === 'string' && n && !/undefined|null|NaN/.test(n)) return n;
  } catch { /* cae al texto genérico */ }
  if (!spec) return 'Sin modelo';
  if (spec.family === 'iid') return 'Distribución fija (sin dinámica)';
  if (spec.family === 'det') return 'Determinista';
  return 'Modelo dinámico';
}

function seriesStats(ser, diag, fit) {
  const y = seq(ser && ser.y);
  const t = seq(ser && ser.t);
  if (y.length) {
    let mn = Infinity;
    let mx = -Infinity;
    let s = 0;
    let n = 0;
    let last = NaN;
    for (let i = 0; i < y.length; i++) {
      const v = y[i];
      if (!Number.isFinite(v)) continue;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
      s += v;
      n++;
      last = v;
    }
    if (n > 0) return { n, min: mn, max: mx, mean: s / n, last, start: t.length ? t[0] : NaN, end: t.length ? t[t.length - 1] : NaN };
  }
  const d = obj(obj(obj(diag).level).describe);
  if (diag && isNum(diag.n)) {
    return { n: diag.n, min: d.min, max: d.max, mean: d.mean, last: obj(obj(fit).state).lastY, start: diag.start, end: diag.end };
  }
  return null;
}

function makeContext(input) {
  const inp = obj(input);
  const c = obj(inp.content || CONTENT);
  const C = {
    REPORT_TEXT: obj(c.REPORT_TEXT), LIMITATIONS: obj(c.LIMITATIONS), PARAMS: obj(c.PARAMS), TESTS: obj(c.TESTS),
    GLOSSARY: obj(c.GLOSSARY), IID_DISTS: obj(c.IID_DISTS),
  };
  const project = obj(inp.project);
  const recipe = inp.recipe && typeof inp.recipe === 'object' ? inp.recipe : null;
  const summary = recipe && inp.summary && typeof inp.summary === 'object' ? inp.summary : null;
  const checks = recipe && Array.isArray(inp.checks) ? inp.checks.filter((k) => k && typeof k === 'object') : null;
  const pSettings = obj(project.settings);
  const rSettings = recipe ? obj(recipe.settings) : {};
  const series = obj(inp.series);
  const fits = obj(inp.fits);
  const diagnostics = obj(inp.diagnostics);
  const backtests = obj(inp.backtests);
  const freq = str(rSettings.freq) || str(pSettings.freq) || '';
  const recipeVars = new Map(arr(recipe && recipe.variables).filter((v) => v && v.id).map((v) => [v.id, v]));

  const vars = arr(project.variables).filter((v) => v && typeof v === 'object').map((v, i) => {
    const id = str(v.id) || `v${i + 1}`;
    const ser = series[id] && typeof series[id] === 'object' ? series[id] : null;
    const rv = recipeVars.get(id) || null;
    const spec = v.model && typeof v.model === 'object' ? v.model : (rv && rv.spec && typeof rv.spec === 'object' ? rv.spec : null);
    const fit = (fits[id] && typeof fits[id] === 'object' ? fits[id] : null) || (v.fit && typeof v.fit === 'object' ? v.fit : null);
    const diag = diagnostics[id] && typeof diagnostics[id] === 'object' ? diagnostics[id] : null;
    const family = spec ? str(spec.family) || 'dynamic' : '';
    const kind = KIND_LABEL[v.kind] ? v.kind : (family === 'det' ? 'deterministic' : (ser ? 'historical' : 'parametric'));
    const vfreq = str(v.freq) || str(ser && ser.freq) || str(diag && diag.freq) || freq;
    const name = str(v.name) || str(v.symbol) || `Variable ${i + 1}`;
    const symbol = str(v.symbol) || `V${i + 1}`;
    const params = spec && family === 'dynamic' ? obj((fit && fit.params) || spec.params || null) : {};
    return {
      v, id, index: i, name, symbol, unit: str(v.unit), description: str(v.description), kind, spec, family, fit, diag, ser, rv,
      freq: vfreq, params, hasParams: Object.keys(params).length > 0,
      bt: backtests[id] && typeof backtests[id] === 'object' ? backtests[id] : null,
      sv: summary && summary.variables && typeof summary.variables[id] === 'object' ? summary.variables[id] : null,
      advice: v.advice && typeof v.advice === 'object' ? v.advice : null,
      notes: obj(v.notes),
      label: `${lit(name)} (${lit(symbol)})`,
      stats: seriesStats(ser, diag, fit),
      isDynamic: family === 'dynamic', isIid: family === 'iid', isDet: family === 'det' || kind === 'deterministic',
      hasHistory: kind === 'historical',
      isLog: family === 'dynamic' && spec.transform === 'log',
    };
  });
  const byId = new Map(vars.map((x) => [x.id, x]));

  // Variables que reciben un shock por paso (las que entran en la dependencia).
  const shockIds = recipe && recipe.dependence && Array.isArray(recipe.dependence.ids)
    ? recipe.dependence.ids.filter((id) => byId.has(id))
    : vars.filter((x) => x.spec && !x.isDet && !(x.isIid && obj(x.spec.iid).draw === 'perPath')).map((x) => x.id);

  const nPaths = isNum(rSettings.nPaths) ? rSettings.nPaths : pSettings.nPaths;
  const nSteps = isNum(rSettings.nSteps) ? rSettings.nSteps : pSettings.nSteps;
  const seed = isNum(rSettings.seed) ? rSettings.seed : pSettings.seed;
  const start = obj(pSettings.start);

  // Último dato de los históricos y tiempos simulados (reales si hay receta; previstos si no).
  let lastHistory = NaN;
  for (const x of vars) if (x.stats && isNum(x.stats.end)) lastHistory = isNum(lastHistory) ? Math.max(lastHistory, x.stats.end) : x.stats.end;
  let times = recipe ? seq(rSettings.times) : [];      // se leen por índice, sin copiar (pueden ser muchos)
  let origin = recipe && isNum(rSettings.origin) ? rSettings.origin : NaN;
  if (!recipe) {
    origin = start.mode === 'date' && isNum(start.date) ? start.date : lastHistory;
    if (isNum(origin) && FREQS[freq] && isNum(nSteps) && nSteps > 0 && nSteps <= 2_000_000) {
      try { times = nextTimes(origin, freq, Math.floor(nSteps)); } catch { times = []; }
    }
  }

  const offsetMin = isNum(inp.utcOffsetMinutes) ? Math.round(inp.utcOffsetMinutes) : 0;
  const tzLabel = offsetMin === 0 ? 'UTC'
    : `UTC${offsetMin > 0 ? '+' : '−'}${Math.floor(Math.abs(offsetMin) / 60)}${Math.abs(offsetMin) % 60 ? `:${String(Math.abs(offsetMin) % 60).padStart(2, '0')}` : ''}`;
  const generatedAt = isNum(inp.generatedAt) ? inp.generatedAt
    : (recipe && isNum(obj(recipe.meta).createdAt) ? recipe.meta.createdAt : (isNum(project.updatedAt) ? project.updatedAt : null));

  const dep = obj(project.dependence);
  const rdep = recipe ? obj(recipe.dependence) : {};
  const mode = OPTION_LABEL.dependence[rdep.mode] ? rdep.mode : (OPTION_LABEL.dependence[dep.mode] ? dep.mode : 'independent');

  return {
    C, project, recipe, summary, checks, vars, byId, shockIds, freq,
    nPaths, nSteps, seed, start, times, origin, lastHistory,
    generatedAt, stamp: (ms) => (isNum(ms) ? dateTime(ms + offsetMin * 60_000) : '—'), tzLabel,
    // Fecha (sin hora) de un instante real, para el texto corrido; vacío si no es una fecha verosímil.
    day: (ms) => (isNum(ms) && ms > 946_684_800_000 ? dateFor(ms + offsetMin * 60_000, 'D') : ''),
    dep, rdep, mode, runtimeDep: inp.dependence && typeof inp.dependence === 'object' ? inp.dependence : null,
    decisions: arr(project.decisions).filter((d) => d && typeof d === 'object'),
    executiveSummary: longStr(inp.executiveSummary),
    sym: (id) => (byId.has(id) ? lit(byId.get(id).symbol) : lit(id)),
    text: (key) => longStr(C.REPORT_TEXT[key]) || FB[key],
    rich: (text) => richBlocks(text, C.GLOSSARY),
    inline: (text) => resolveTerms(str(text).replace(/\s*\n\s*/g, ' '), C.GLOSSARY),
  };
}

/** Enunciado y motivo general de una opción de un bloque. */
function blockText(ctx, block, option) {
  const own = obj(obj(obj(ctx.C.REPORT_TEXT.blocks)[block])[option]);
  const fb = obj(obj(FB.blocks[block])[option]);
  return {
    statement: ctx.inline(longStr(own.statement) || fb.statement || ''),
    rationale: ctx.inline(longStr(own.rationale) || fb.rationale || ''),
  };
}

function paramMeta(ctx, key) {
  const own = obj(ctx.C.PARAMS[key]);
  const fb = obj(FB.params[key]);
  return {
    symbol: str(own.symbol) || fb.symbol || key,
    name: str(own.name) || fb.name || key,
    meaning: ctx.inline(longStr(own.meaning)),
  };
}

function optionOf(spec, block) {
  if (!spec) return '';
  switch (block) {
    case 'seasonality': return spec.seasonality ? 'on' : 'off';
    case 'jumps': return spec.jumps ? 'on' : 'off';
    case 'drift': return str(obj(spec.drift).mode) || 'zero';
    default: return str(spec[block]);
  }
}

function optionLabel(block, option, spec) {
  if (block === 'drift' && option === 'hist') return spec && spec.mean === 'ar1' ? 'Nivel de largo plazo histórico' : 'Deriva histórica';
  if (block === 'seasonality' && option === 'on' && spec && spec.seasonality) {
    const comps = arr(spec.seasonality.components).map((k) => COMPONENT_LABEL[k]).filter(Boolean);
    if (spec.seasonality.trend) comps.push('tendencia lineal');
    return comps.length ? `Con estacionalidad (${comps.join(', ')})` : 'Con estacionalidad';
  }
  return obj(OPTION_LABEL[block])[option] || lit(option) || '—';
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Magnitudes derivadas de los parámetros
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * Magnitudes que se leen mejor que los parámetros. Si el ajuste ya las trae (`fit.derived`,
 * calculadas por el motor) se usan esas; si no, se calculan aquí a partir de los parámetros.
 *   halfLife, volHalfLife: pasos · kappa: por año · theta: escala del modelo, sin estacionalidad ·
 *   longRunLevel: unidades de la variable · annualVol: volatilidad incondicional anualizada (con
 *   saltos) · diffAnnualVol: σ·√ppy (parte ordinaria) · annualVolNow: la del primer paso simulado.
 */
function derive(x) {
  const P = x.params;
  const spec = x.spec;
  const ppy = periodsPerYear(x.freq);
  const D = obj(obj(x.fit).derived);
  const pick = (k, v) => (isNum(D[k]) ? D[k] : (isNum(v) ? v : NaN));
  const J = spec.jumps ? obj(P.jump) : {};
  const hasJ = isNum(J.lambda) && isNum(J.mu) && isNum(J.sigma);
  const jumpVar = hasJ ? J.lambda * (J.mu * J.mu + J.sigma * J.sigma) : 0;
  const cEff = (isNum(P.c) ? P.c : 0) + (hasJ ? J.lambda * J.mu : 0);
  const seasonalLevel = spec.seasonality && isNum(obj(P.seasonal).level) ? P.seasonal.level : 0;
  const out = { ppy, hasJ };

  if (spec.mean === 'ar1') {
    const phi = P.phi;
    const inside = isNum(phi) && phi > 0 && phi < 1;
    out.halfLife = pick('halfLife', inside ? Math.log(0.5) / Math.log(phi) : NaN);
    out.kappa = inside ? -Math.log(phi) * ppy : NaN;
    out.theta = isNum(phi) && Math.abs(phi) < 1 && isNum(P.c) ? cEff / (1 - phi) : NaN;
    const lvl = out.theta + seasonalLevel;
    out.longRunLevel = pick('longRunLevel', isNum(lvl) ? (x.isLog ? Math.exp(lvl) : lvl) : NaN);
  } else {
    out.annualDrift = pick('annualDrift', isNum(P.c) ? cEff * ppy : NaN);
  }

  let pers = NaN;        // persistencia de la volatilidad
  let var1 = NaN;        // varianza incondicional por paso de la parte ordinaria
  switch (spec.vol) {
    case 'const': if (isNum(P.sigma)) var1 = P.sigma * P.sigma; break;
    case 'ewma': pers = 1; break;
    case 'garch': if (isNum(P.alpha) && isNum(P.beta)) pers = P.alpha + P.beta; break;
    case 'gjr': if (isNum(P.alpha) && isNum(P.beta)) pers = P.alpha + P.beta + (isNum(P.gamma) ? P.gamma / 2 : 0); break;
    case 'egarch': if (isNum(P.beta)) pers = P.beta; break;
    default: break;
  }
  if ((spec.vol === 'garch' || spec.vol === 'gjr') && isNum(P.omega) && pers < 1) var1 = P.omega / (1 - pers);
  if (spec.vol === 'egarch' && isNum(P.omega) && Math.abs(pers) < 1) var1 = Math.exp(P.omega / (1 - pers));
  out.persistence = spec.vol === 'const' ? NaN : pick('persistence', pers);
  out.volHalfLife = spec.vol === 'const' ? NaN
    : pick('volHalfLife', out.persistence > 0 && out.persistence < 1 ? Math.log(0.5) / Math.log(out.persistence) : NaN);
  out.diffAnnualVol = spec.vol === 'const' && isNum(P.sigma) ? P.sigma * Math.sqrt(ppy) : NaN;
  out.annualVol = pick('annualVol', isNum(var1) ? Math.sqrt((var1 + jumpVar) * ppy) : NaN);
  const s2n = obj(obj(x.fit).state).sigma2Next;
  out.annualVolNow = pick('annualVolNow', isNum(s2n) && s2n >= 0 ? Math.sqrt((s2n + jumpVar) * ppy) : NaN);
  out.jumpsPerYear = pick('jumpsPerYear', hasJ ? J.lambda * ppy : NaN);
  out.stationarySd = pick('stationarySd', spec.mean === 'ar1' && isNum(var1) && isNum(P.phi) && Math.abs(P.phi) < 1
    ? Math.sqrt((var1 + jumpVar) / (1 - P.phi * P.phi)) : NaN);
  return out;
}

/** Nombres de los parámetros del modelo, en el orden del motor. */
function paramKeys(spec) {
  const k = ['c'];
  if (spec.mean === 'ar1') k.push('phi');
  if (spec.vol === 'const') k.push('sigma');
  else if (spec.vol === 'ewma') k.push('lambda');
  else if (spec.vol === 'garch') k.push('omega', 'alpha', 'beta');
  else if (spec.vol === 'gjr' || spec.vol === 'egarch') k.push('omega', 'alpha', 'gamma', 'beta');
  if (spec.dist === 't') k.push('nu');
  if (spec.jumps) k.push('jump.lambda', 'jump.mu', 'jump.sigma');
  return k;
}
const META_KEY = { 'jump.lambda': 'jumpLambda', 'jump.mu': 'jumpMu', 'jump.sigma': 'jumpSigma' };
const getPath = (o, key) => key.split('.').reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), o);

/** Lectura en palabras de un parámetro estimado. */
function paramReading(x, key, d) {
  const P = x.params;
  const spec = x.spec;
  const v = getPath(P, key);
  if (!isNum(v)) return 'No disponible.';
  const scale = x.isLog ? 'en logaritmos' : (x.unit ? `en ${lit(x.unit)}` : 'en las unidades de la variable');
  const size = (a) => (x.isLog ? pct(a, 2) : withUnit(a, x.unit));
  const sizeYear = (a) => (x.isLog ? pct(a, 1) : withUnit(a, x.unit));
  const driftMode = optionOf(spec, 'drift');
  switch (key) {
    case 'c':
      if (spec.mean === 'ar1') {
        return isNum(d.theta)
          ? `Junto con ϕ fija el nivel de largo plazo de la parte no estacional: θ = ${spec.jumps ? '(c + λ_J·μ_J)' : 'c'}/(1 − ϕ) = ${fx(d.theta)} ${scale}.`
          : 'Junto con ϕ fija el nivel de largo plazo.';
      }
      return `Deriva por paso, ${scale}${isNum(d.annualDrift) ? `; al año, ${x.isLog ? pct(d.annualDrift, 1) : withUnit(d.annualDrift, x.unit)}` : ''}.${driftMode === 'hist' ? '' : ' No interviene en la simulación: la senda central se ha fijado por otra vía.'}`;
    case 'phi':
      return `En cada paso se conserva el ${pct(v, 1)} de la desviación respecto al nivel de largo plazo${isNum(d.halfLife) ? `; la semivida de un shock es de ${stepsDec(d.halfLife, x.freq)}` : ''}.`;
    case 'sigma':
      return `Desviación típica del shock ordinario de un paso: ${size(v)}${isNum(d.diffAnnualVol) ? `; anualizada, ${sizeYear(d.diffAnnualVol)}` : ''}.${spec.jumps ? ' No incluye los saltos.' : ''}`;
    case 'lambda':
      return `Peso de la varianza anterior en cada actualización; la memoria efectiva es de unos ${num(1 / Math.max(1e-9, 1 - v), 0)} pasos.`;
    case 'omega':
      return isNum(d.annualVol)
        ? `No se interpreta por separado: con la persistencia fija la volatilidad de largo plazo (${sizeYear(d.annualVol)} anualizada).`
        : 'No se interpreta por separado: con la persistencia fija el nivel de largo plazo de la varianza.';
    case 'alpha':
      return spec.vol === 'egarch'
        ? 'Sensibilidad del logaritmo de la varianza al tamaño del último shock estandarizado.'
        : `Parte del cuadrado del último shock que pasa a la varianza del paso siguiente (${pct(v, 1)}).`;
    case 'beta': {
      const pers = isNum(d.persistence) ? ` La persistencia es ${num(d.persistence, 3)}${isNum(d.volHalfLife) ? `: un exceso de volatilidad se reduce a la mitad en ${stepsDec(d.volHalfLife, x.freq)}` : ''}.` : '';
      return `Parte de la varianza de un paso que se traslada al siguiente (${pct(v, 1)}).${pers}`;
    }
    case 'gamma':
      if (spec.vol === 'gjr') return v > 0 ? 'Positivo: los shocks negativos elevan la volatilidad más que los positivos.' : 'Negativo: los shocks positivos elevan la volatilidad más que los negativos.';
      return v < 0 ? 'Negativo: los shocks negativos elevan la volatilidad más que los positivos.' : 'Positivo: los shocks positivos elevan la volatilidad más que los negativos.';
    case 'nu':
      return `${v < 6 ? 'Colas muy gruesas' : v < 12 ? 'Colas gruesas' : v < 30 ? 'Colas algo más gruesas que las de la normal' : 'Prácticamente normal'}${v > 4 ? `; exceso de curtosis teórico de ${num(6 / (v - 4), 2)}` : '; la curtosis teórica no es finita'}.`;
    case 'jump.lambda':
      return `Número medio de saltos por paso${isNum(d.jumpsPerYear) ? `: unos ${num(d.jumpsPerYear, d.jumpsPerYear < 10 ? 1 : 0)} al año` : ''}.`;
    case 'jump.mu':
      return `Tamaño medio de un salto: ${size(v)}${x.isLog ? ` (multiplica el nivel por ${num(Math.exp(v), 2)})` : ''}; ${v > 0 ? 'predominan los saltos al alza' : v < 0 ? 'predominan los saltos a la baja' : 'saltos simétricos'}.`;
    case 'jump.sigma':
      return `Desviación típica del tamaño de un salto: ${size(v)}${isNum(P.sigma) && P.sigma > 0 ? `, ${num(v / P.sigma, 1)} veces la volatilidad ordinaria` : ''}.`;
    default:
      return '';
  }
}

// ═════════════════════════════════════════════════════════════════════════════════════
// TeX de los modelos
// ═════════════════════════════════════════════════════════════════════════════════════

const TEX = {
  family: [
    'x_t = g(y_t), \\qquad g(y) = \\ln y \\ \\ \\text{o} \\ \\ g(y) = y',
    'x_t = s(\\tau_t) + u_t',
    'u_t = c + \\phi\\,u_{t-1} + \\varepsilon_t',
    '\\varepsilon_t = \\sigma_t\\,z_t + J_t, \\qquad \\mathbb{E}[z_t] = 0, \\quad \\operatorname{Var}[z_t] = 1',
  ],
  vol: {
    const: '\\sigma_t = \\sigma',
    ewma: '\\sigma_t^2 = \\lambda\\,\\sigma_{t-1}^2 + (1-\\lambda)\\,\\varepsilon_{t-1}^2',
    garch: '\\sigma_t^2 = \\omega + \\alpha\\,\\varepsilon_{t-1}^2 + \\beta\\,\\sigma_{t-1}^2',
    gjr: '\\sigma_t^2 = \\omega + \\left(\\alpha + \\gamma\\,\\mathbf{1}_{\\{\\varepsilon_{t-1} \\lt 0\\}}\\right)\\varepsilon_{t-1}^2 + \\beta\\,\\sigma_{t-1}^2',
    egarch: '\\ln\\sigma_t^2 = \\omega + \\beta\\,\\ln\\sigma_{t-1}^2 + \\alpha\\left(\\lvert z_{t-1}\\rvert - \\mathbb{E}\\lvert z\\rvert\\right) + \\gamma\\,z_{t-1}',
  },
  dist: {
    normal: 'z_t \\sim \\mathcal{N}(0,\\,1)',
    t: 'z_t = \\sqrt{\\tfrac{\\nu-2}{\\nu}}\\;T_t, \\quad T_t \\sim t_{\\nu}',
    empirical: 'z_t \\sim \\widehat{F}_z',
  },
  jumps: 'J_t = \\sum_{i=1}^{N_t} \\xi_i, \\qquad N_t \\sim \\operatorname{Poisson}(\\lambda_J), \\qquad \\xi_i \\sim \\mathcal{N}(\\mu_J,\\,\\sigma_J^2)',
  path: 'd_k = \\phi\\,d_{k-1} + \\varepsilon_k, \\qquad y_k = g^{-1}(m_k + d_k), \\qquad k = 1,\\dots,H',
};

/** Ecuaciones del modelo de una variable, particularizadas a su especificación. */
function modelTex(spec) {
  const lhs = spec.transform === 'log' ? '\\ln y_t' : 'y_t';
  const lines = [];
  lines.push(spec.seasonality ? `${lhs} &= s(\\tau_t) + u_t` : `${lhs} &= u_t`);
  lines.push(spec.mean === 'ar1' ? 'u_t &= c + \\phi\\,u_{t-1} + \\varepsilon_t' : 'u_t &= u_{t-1} + c + \\varepsilon_t');
  const sig = spec.vol === 'const' ? '\\sigma' : '\\sigma_t';
  lines.push(`\\varepsilon_t &= ${sig}\\,z_t${spec.jumps ? ' + J_t' : ''}, \\qquad ${TEX.dist[spec.dist] || TEX.dist.normal}`);
  if (spec.vol !== 'const' && TEX.vol[spec.vol]) lines.push(TEX.vol[spec.vol].replace(' = ', ' &= '));
  if (spec.jumps) lines.push(TEX.jumps.replace(' = ', ' &= ').replace(/\\qquad/g, '\\quad'));
  return `\\begin{aligned}\n${lines.join(' \\\\\n')}\n\\end{aligned}`;
}

/** Fórmula de la senda central m_k según la deriva elegida (ARCHITECTURE.md §6). */
function centerTex(spec) {
  const mode = optionOf(spec, 'drift');
  const s = spec.seasonality ? 's(\\tau_k) + ' : '';
  const jump = spec.jumps ? ' + \\lambda_J\\,\\mu_J' : '';
  const g = (inner) => (spec.transform === 'log' ? `\\ln ${inner}` : inner);
  if (mode === 'curve') {
    const curve = obj(obj(spec.drift).curve);
    const shape = curve.applySeasonalShape && spec.seasonality ? ' + \\tilde{s}(\\tau_k)' : '';
    const convexity = curve.anchor === 'mean' && spec.transform === 'log' ? ' - \\delta_k' : '';
    return `m_k = ${g('F(\\tau_k)')}${shape}${convexity}`;
  }
  if (spec.mean === 'ar1') {
    if (mode === 'manual') return `m_k = ${s}${g('L')}`;
    return `m_k = ${s}\\theta, \\qquad \\theta = \\frac{c${jump}}{1-\\phi}`;
  }
  if (mode === 'hist') return `m_k = u_0 + (c${jump})\\,k`;
  if (mode === 'manual') return 'm_k = u_0 + \\frac{\\mu}{P}\\,k';
  return 'm_k = u_0';
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Sección 1 · Resumen
// ═════════════════════════════════════════════════════════════════════════════════════

function startText(ctx) {
  const { start, origin, lastHistory, freq } = ctx;
  if (start.mode === 'date' && isNum(start.date)) return `Fecha fijada por el usuario: ${dateFor(start.date, freq)} (el primer punto simulado es el siguiente a esa fecha)`;
  if (isNum(origin)) return `A continuación del último dato histórico (${dateFor(origin, freq)})`;
  if (isNum(lastHistory)) return `A continuación del último dato histórico (${dateFor(lastHistory, freq)})`;
  return 'A continuación del último dato histórico';
}

function dependenceOneLine(ctx) {
  const { mode, shockIds, dep, rdep } = ctx;
  if (shockIds.length < 2) return shockIds.length === 1 ? 'No aplica (una sola variable aleatoria con shock por paso)' : 'No aplica';
  const nu = isNum(rdep.nu) ? rdep.nu : dep.nu;
  const bl = isNum(obj(rdep.hist).blockLength) ? rdep.hist.blockLength : dep.blockLength;
  let s = OPTION_LABEL.dependence[mode];
  if (mode === 't' && isNum(nu)) s += ` con ${fx(nu, 3)} grados de libertad`;
  if (mode === 'historical' && isNum(bl)) s += bl > 1 ? ` en bloques de longitud media ${fx(bl, 3)}` : ' fecha a fecha';
  if (mode === 'gaussian' || mode === 't') s += ` sobre ${shockIds.length} variables`;
  return s;
}

function requestLabel(ctx) {
  const v = ctx.vars.length;
  return `${int(ctx.nPaths)} ${pl(ctx.nPaths, 'trayectoria', 'trayectorias')} × ${int(ctx.nSteps)} ${pl(ctx.nSteps, 'punto', 'puntos')} × ${int(v)} ${pl(v, 'variable', 'variables')}`;
}

function modelOneLine(x) {
  if (!x.spec) return 'Sin modelo definido';
  let s = safeSpecName(x.spec);
  if (x.isIid) {
    const d = str(obj(x.spec.iid).dist);
    if (d) s += `: ${low(IID_NAMES[d] || lit(d))}`;
  }
  if (x.isDynamic && x.kind !== 'historical') s += ' (parámetros fijados a mano)';
  return s;
}

function secResumen(ctx) {
  const out = [];
  const { vars, recipe, freq, times } = ctx;
  if (ctx.executiveSummary) {
    out.push(h3('Resumen ejecutivo'));
    out.push(...ctx.rich(ctx.executiveSummary));
    out.push(note('info', 'Este resumen ejecutivo se ha redactado con la ayuda de Claude a partir del contenido de este informe. Las cifras y las decisiones que lo sustentan son las de las secciones siguientes, que se construyen de forma automática a partir de los datos del proyecto.'));
    out.push(h3('Qué se ha generado'));
  }
  out.push(...ctx.rich(ctx.text('intro')));
  if (!recipe) {
    out.push(note('warn', vars.length
      ? 'Todavía no se han generado trayectorias con la configuración actual del proyecto. Este informe describe el estado de la modelización y la petición prevista; las comprobaciones de la simulación y las figuras se añadirán cuando se generen.'
      : 'El proyecto todavía no tiene variables ni trayectorias generadas. Este informe describe la petición prevista y el método; se completará a medida que se carguen datos y se tomen las decisiones de modelización.'));
  }
  const varList = vars.map((x) => `${lit(x.name)} (${lit(x.symbol)}${x.unit ? `, ${lit(x.unit)}` : ''})`);
  const first = times.length ? times[0] : NaN;
  const last = times.length ? times[times.length - 1] : NaN;
  const total = isNum(ctx.nPaths) && isNum(ctx.nSteps) ? ctx.nPaths * ctx.nSteps * vars.length : NaN;
  const span = calendarSpan(ctx.nSteps, freq);
  const items = [
    ['Proyecto', lit(ctx.project.name) || 'Sin nombre'],
    ['Descripción', lit(ctx.project.description)],
    ['Fecha del informe', isNum(ctx.generatedAt) ? `${ctx.stamp(ctx.generatedAt)} (${ctx.tzLabel})` : ''],
    ['Variables', vars.length ? `${int(vars.length)}: ${varList.join('; ')}` : 'Ninguna todavía'],
    [recipe ? 'Trayectorias' : 'Trayectorias previstas', int(ctx.nPaths)],
    ['Puntos por trayectoria', isNum(ctx.nSteps) ? (FREQS[freq] ? `${stepsText(ctx.nSteps, freq)}; frecuencia ${freqLabel(freq)}` : `${int(ctx.nSteps)} (frecuencia sin determinar)`) : '—'],
    [recipe ? 'Periodo simulado' : 'Periodo previsto', isNum(first) && isNum(last) ? `${cap(rangeText(first, last, freq))}${span ? ` (unos ${span})` : ''}` : ''],
    ['Inicio', startText(ctx)],
    ['Semilla', isNum(ctx.seed) ? String(ctx.seed) : '—'],
    ['Dependencia entre variables', dependenceOneLine(ctx)],
    [recipe ? 'Valores generados' : 'Valores previstos', isNum(total) && vars.length ? `${int(total)} (${requestLabel(ctx)})` : ''],
  ];
  for (const x of vars) items.push([`Modelo de ${x.symbol}`, modelOneLine(x)]);
  out.push(kv(items));

  out.push(h3('Cómo leer este informe'));
  out.push(...ctx.rich(ctx.text('howToRead')));
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Sección 2 · Datos de partida
// ═════════════════════════════════════════════════════════════════════════════════════

function sourceText(x) {
  const src = obj(x.ser && x.ser.source);
  if (!x.hasHistory) return x.kind === 'deterministic' ? 'Sin histórico (valores fijados)' : 'Sin histórico (juicio experto)';
  const parts = [];
  if (str(src.fileName)) parts.push(lit(src.fileName));
  if (str(src.sheet)) parts.push(`hoja ${quote(src.sheet)}`);
  if (str(src.column)) parts.push(`columna ${quote(src.column)}`);
  if (!parts.length) return 'Histórico cargado por el usuario';
  return `${parts.join(', ')}${src.example ? ' (datos de ejemplo)' : ''}`;
}

function resampledInfo(x) {
  const r = (x.ser && (x.ser.resampled || obj(x.ser.source).resampled || obj(x.ser.source).resample)) || null;
  if (!r) return null;
  const o = obj(r);
  const AGG = { mean: 'la media', last: 'el último valor', first: 'el primer valor', sum: 'la suma', median: 'la mediana', min: 'el mínimo', max: 'el máximo' };
  return { from: str(o.from), to: str(o.to) || x.freq, agg: AGG[o.agg] || lit(o.agg), before: o.before, after: o.after };
}

function qualitySentences(x) {
  const q = obj(obj(x.diag).quality);
  const out = [];
  const cnt = (k) => (isNum(q[k]) && q[k] > 0 ? q[k] : 0);
  if (cnt('missing')) out.push(`Se ${pl(q.missing, 'ha descartado', 'han descartado')} ${int(q.missing)} ${pl(q.missing, 'valor no numérico', 'valores no numéricos')}.`);
  if (cnt('duplicates')) out.push(`Hay ${int(q.duplicates)} ${pl(q.duplicates, 'instante duplicado', 'instantes duplicados')}.`);
  if (cnt('gaps')) out.push(`Presenta ${int(q.gaps)} ${pl(q.gaps, 'hueco', 'huecos')} respecto a su frecuencia${cnt('missingSteps') ? ` (${int(q.missingSteps)} ${pl(q.missingSteps, 'paso', 'pasos')} sin dato)` : ''}; las variaciones que cruzan un hueco abarcan más tiempo que un paso normal.`);
  if (cnt('zeros')) out.push(`Contiene ${int(q.zeros)} ${pl(q.zeros, 'valor igual a cero', 'valores iguales a cero')}.`);
  if (cnt('negatives')) out.push(`Contiene ${int(q.negatives)} ${pl(q.negatives, 'valor negativo', 'valores negativos')}.`);
  const nOut = isNum(q.outlierCount) ? q.outlierCount : arr(q.outliers).length;
  if (nOut > 0) {
    const top = arr(q.outliers).filter((o) => o && isNum(o.t)).slice(0, 3).map((o) => dateFor(o.t, x.freq));
    out.push(`Se ${pl(nOut, 'ha detectado', 'han detectado')} ${int(nOut)} ${pl(nOut, 'variación atípica', 'variaciones atípicas')} (a más de 6 desviaciones robustas)${top.length ? `; ${pl(top.length, 'la mayor corresponde al', 'las mayores corresponden al')} ${joinEs(top)}` : ''}.`);
  }
  if (cnt('constantRuns')) out.push(`Hay ${int(q.constantRuns)} ${pl(q.constantRuns, 'racha', 'rachas')} de cinco o más valores idénticos consecutivos.`);
  return out;
}

function secDatos(ctx) {
  const out = [];
  const { vars } = ctx;
  if (!vars.length) {
    out.push(para('El proyecto todavía no tiene variables. Los datos de partida se describirán aquí cuando se carguen los históricos o se definan variables por parámetros.'));
    return out;
  }
  const hist = vars.filter((x) => x.hasHistory);
  const param = vars.filter((x) => x.kind === 'parametric');
  const det = vars.filter((x) => x.kind === 'deterministic');
  const parts = [];
  if (hist.length) parts.push(`${int(hist.length)} con histórico`);
  if (param.length) parts.push(`${int(param.length)} ${pl(param.length, 'definida', 'definidas')} por parámetros`);
  if (det.length) parts.push(`${int(det.length)} ${pl(det.length, 'determinista', 'deterministas')}`);
  out.push(para(`El proyecto contiene ${int(vars.length)} ${pl(vars.length, 'variable', 'variables')} (${joinEs(parts)}). La tabla siguiente identifica cada una y el origen de sus datos.`));

  out.push(table('Variables del proyecto y origen de los datos', ['Variable', 'Símbolo', 'Unidad', 'Tipo', 'Origen'],
    vars.map((x) => [lit(x.name), lit(x.symbol), lit(x.unit) || '—', KIND_LABEL[x.kind] || '—', sourceText(x)])));

  const withStats = hist.filter((x) => x.stats);
  if (withStats.length) {
    out.push(table('Históricos: cobertura y estadísticos básicos (cada variable en su unidad)',
      ['Símbolo', R('Obs.'), 'Desde', 'Hasta', 'Frecuencia', R('Mínimo'), R('Media'), R('Máximo'), R('Último')],
      withStats.map((x) => {
        const dec = decimalsFor(Math.max(Math.abs(x.stats.mean), Math.abs(x.stats.max - x.stats.min) / 4));
        return [lit(x.symbol), int(x.stats.n), dateFor(x.stats.start, x.freq), dateFor(x.stats.end, x.freq), cap(freqLabel(x.freq)),
          num(x.stats.min, dec), num(x.stats.mean, dec), num(x.stats.max, dec), num(x.stats.last, dec)];
      })));
  }
  const noStats = hist.filter((x) => !x.stats);
  if (noStats.length) out.push(note('warn', `No se dispone de los datos de ${joinEs(noStats.map((x) => x.label))} en el momento de componer el informe, por lo que no se muestran sus estadísticos.`));

  const withDiag = hist.filter((x) => x.diag);
  if (withDiag.length) {
    out.push(h3('Calidad de los datos'));
    out.push(para('Antes de modelizar se revisa cada histórico: huecos respecto a su frecuencia, instantes duplicados, valores no positivos y variaciones atípicas. Resultado de la revisión:'));
    out.push(list(withDiag.map((x) => {
      const s = qualitySentences(x);
      return `**${x.label}.** ${s.length ? s.join(' ') : 'No se han detectado huecos, duplicados, valores no positivos ni variaciones atípicas.'}`;
    })));
  }

  const resampled = hist.map((x) => ({ x, r: resampledInfo(x) })).filter((e) => e.r);
  if (resampled.length) {
    out.push(note('info', `${joinEs(resampled.map((e) => e.x.label))} ${pl(resampled.length, 'se ha remuestreado', 'se han remuestreado')} a una frecuencia distinta de la de origen (${joinEs(resampled.map((e) => `${lit(e.x.symbol)}: ${e.r.from ? `de ${freqLabel(e.r.from)} ` : ''}a ${freqLabel(e.r.to)}${e.r.agg ? `, tomando ${e.r.agg} de cada periodo` : ''}${isNum(e.r.before) && isNum(e.r.after) ? `, de ${int(e.r.before)} a ${int(e.r.after)} datos` : ''}`))}). Los modelos se calibran sobre la serie remuestreada.`));
  }
  const offFreq = vars.filter((x) => ctx.freq && x.freq && x.freq !== ctx.freq && !x.isDet);
  if (offFreq.length) {
    out.push(note('warn', `La frecuencia de ${joinEs(offFreq.map((x) => x.label))} (${joinEs(offFreq.map((x) => freqLabel(x.freq)))}) no coincide con la de la simulación (${freqLabel(ctx.freq)}).`));
  }

  if (param.length || det.length) {
    out.push(h3('Variables sin histórico'));
    if (param.length) {
      out.push(para(`${joinEs(param.map((x) => x.label))} ${pl(param.length, 'se ha definido', 'se han definido')} por parámetros, sin histórico. Sus parámetros proceden del juicio experto del usuario: no hay diagnóstico estadístico, ni calibración, ni validación fuera de muestra que los respalde, y su correlación con las demás variables no se estima a partir de datos (vale cero salvo que se fije a mano).`));
    }
    if (det.length) {
      out.push(para(`${joinEs(det.map((x) => x.label))} ${pl(det.length, 'es determinista', 'son deterministas')}: ${pl(det.length, 'toma', 'toman')} los mismos valores en todas las trayectorias y no ${pl(det.length, 'aporta', 'aportan')} incertidumbre.`));
    }
  }
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Sección 3 · Enfoque metodológico
// ═════════════════════════════════════════════════════════════════════════════════════

function secEnfoque(ctx) {
  const out = [];
  const dyn = ctx.vars.filter((x) => x.isDynamic);
  out.push(...ctx.rich(ctx.text('approach')));

  out.push(h3('La familia de modelos'));
  out.push(para('En detalle, sea $y_t$ el valor de la variable en el paso $t$ y $x_t$ su valor en la escala del modelo. La familia dinámica, común a todas las variables con modelo estocástico, se escribe:'));
  for (const tex of TEX.family) out.push(math(tex));
  out.push(list([
    '$g$ es la transformación: el logaritmo o la identidad.',
    '$s(\\tau_t)$ es la estacionalidad determinista, función del calendario $\\tau_t$ (hora del día, día de la semana, mes); vale 0 si no se incluye.',
    '$u_t$ es la parte no estacional. Con paseo aleatorio, $\\phi = 1$; con reversión a la media, $\\phi$ se estima y $\\lvert\\phi\\rvert \\lt 1$.',
    '$\\varepsilon_t$ es el shock del paso: una innovación estandarizada $z_t$ (normal, t de Student estandarizada o remuestreada de los residuos) escalada por la volatilidad condicional $\\sigma_t$, más los saltos $J_t$ cuando se incluyen.',
  ]));

  const vols = ['const', 'ewma', 'garch', 'gjr', 'egarch'].filter((k) => dyn.some((x) => x.spec.vol === k));
  if (vols.length) {
    out.push(h3('Volatilidad condicional'));
    out.push(para(`${vols.length === 1 ? 'La especificación de volatilidad utilizada en este proyecto es la siguiente' : 'Las especificaciones de volatilidad utilizadas en este proyecto son las siguientes'} (entre paréntesis, las variables que la usan):`));
    for (const k of vols) {
      out.push(para(`**${OPTION_LABEL.vol[k]}** (${joinEs(dyn.filter((x) => x.spec.vol === k).map((x) => lit(x.symbol)))}):`));
      out.push(math(TEX.vol[k]));
    }
  }
  if (dyn.some((x) => x.spec.jumps)) {
    out.push(h3('Saltos'));
    out.push(para(`En ${joinEs(dyn.filter((x) => x.spec.jumps).map((x) => lit(x.symbol)))} el shock incluye un proceso de Poisson compuesto, independiente de la innovación ordinaria:`));
    out.push(math(TEX.jumps));
    out.push(para('La aplicación solo combina los saltos con volatilidad constante e innovaciones ordinarias normales: los movimientos extremos los aportan los saltos y el resto del tiempo el shock es gaussiano. En la simulación los saltos se compensan con su media, $\\lambda_J\\,\\mu_J$, que pasa a formar parte de la senda central; los saltos de variables distintas son independientes entre sí.'));
  }
  if (dyn.length) {
    out.push(h3('Estimación'));
    out.push(para('Los parámetros se estiman por máxima verosimilitud condicional sobre el histórico de cada variable, en la escala del modelo. Con volatilidad constante e innovaciones normales o empíricas, el estimador coincide con mínimos cuadrados. Con innovaciones empíricas se estima por cuasi-máxima verosimilitud gaussiana y después se remuestrean los residuos estandarizados. Los errores estándar proceden de la inversa de la matriz hessiana de la log-verosimilitud en el óptimo. La estacionalidad, cuando se incluye, se estima previamente por mínimos cuadrados sobre variables ficticias de calendario.'));
  }
  const iid = ctx.vars.filter((x) => x.isIid);
  const det = ctx.vars.filter((x) => x.isDet);
  if (iid.length || det.length) {
    out.push(h3('Variables sin dinámica'));
    if (iid.length) out.push(para(`${joinEs(iid.map((x) => x.label))} no ${pl(iid.length, 'sigue', 'siguen')} la familia dinámica: ${pl(iid.length, 'se sortea', 'se sortean')} de una distribución fija, bien en cada paso (valores independientes en el tiempo), bien una vez por trayectoria (un único valor que se mantiene en todos sus puntos).`));
    if (det.length) out.push(para(`${joinEs(det.map((x) => x.label))} ${pl(det.length, 'es determinista', 'son deterministas')}: su valor en cada paso está fijado de antemano.`));
  }
  if (!ctx.vars.length) out.push(note('info', 'El proyecto todavía no tiene variables: en esta sección solo se describe el marco general.'));
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Sección 4 · Modelización de cada variable
// ═════════════════════════════════════════════════════════════════════════════════════

/** Primera frase de un texto. */
function firstSentence(text) {
  const t = str(text);
  const m = t.match(/^[\s\S]*?[.!?…](?=\s|$)/);
  return m ? m[0] : t;
}

/**
 * Lectura de un contraste a partir de `reject`. Con el catálogo de contrastes (TESTS) se
 * da el veredicto formal y la primera frase de su lectura; sin él, una frase propia.
 */
function testReading(ctx, id, test, own) {
  const t = obj(test);
  if (!isNum(t.pValue)) return str(t.error) ? lit(dot(t.error)) : 'No se ha podido calcular.';
  const rej = !!t.reject;
  const extra = firstSentence(ctx.inline(longStr(obj(obj(ctx.C.TESTS[id]).read)[rej ? 'reject' : 'keep'])));
  if (extra && extra.length <= 220) return `${rej ? 'Se rechaza H0.' : 'No se rechaza H0.'} ${dot(extra)}`;
  return rej ? own.reject : own.keep;
}

const statCell = (t) => (isNum(obj(t).stat) ? num(t.stat, 2) : '—');
const lagsOf = (t) => (isNum(obj(t).lags) ? ` hasta el retardo ${int(t.lags)}` : '');

function diagnosticBlocks(ctx, x) {
  const out = [];
  const d = x.diag;
  const spec = x.spec;
  const useLog = !!(spec && spec.transform === 'log' && d.levelLog) || (!spec && d.canLog && d.levelLog);
  const lev = obj(useLog ? d.levelLog : d.level);
  const r = obj(d.returns);
  const flags = obj(d.flags);
  const on = useLog ? 'el logaritmo de la serie' : 'la serie en niveles';
  const ofOn = useLog ? 'del logaritmo de la serie' : 'de la serie en niveles';
  const retName = r.kind === 'log' ? 'los rendimientos logarítmicos' : (r.kind === 'diff' ? 'las diferencias' : 'las variaciones');
  const ofRet = `de ${retName}`;
  const rows = [];

  if (lev.adf) rows.push([`Dickey-Fuller aumentado (ADF) sobre ${on}. H0: raíz unitaria`, statCell(lev.adf), pval(obj(lev.adf).pValue),
    testReading(ctx, 'adf', lev.adf, { reject: 'Se rechaza la raíz unitaria.', keep: 'No se rechaza la raíz unitaria.' })]);
  if (lev.kpss) rows.push([`KPSS sobre ${on}. H0: estacionariedad`, statCell(lev.kpss), pvalBounded(lev.kpss),
    testReading(ctx, 'kpss', lev.kpss, { reject: 'Se rechaza la estacionariedad.', keep: 'No se rechaza la estacionariedad.' })]);
  // La lectura conjunta se toma en la escala del modelo (el diagnóstico trabaja en logaritmos si puede).
  const st = useLog
    ? (flags.stationaryLog || (flags.scale !== 'level' ? flags.stationary : ''))
    : (flags.stationaryLevel || (flags.scale !== 'log' ? flags.stationary : ''));
  if (st === 'yes' || st === 'no' || st === 'ambiguous') {
    rows.push(['Lectura conjunta de ADF y KPSS', '', '', st === 'yes'
      ? 'Ambos contrastes apuntan a una serie estacionaria, que vuelve a un nivel.'
      : st === 'no' ? 'Ambos contrastes apuntan a una serie no estacionaria (raíz unitaria).'
        : 'Los contrastes no coinciden: la evidencia sobre la estacionariedad no es concluyente.']);
  }
  if (lev.vr && isNum(obj(lev.vr).vr)) rows.push([`Razón de varianzas de Lo-MacKinlay${isNum(lev.vr.q) ? ` (q = ${int(lev.vr.q)})` : ''} sobre ${on}. H0: paseo aleatorio`, num(lev.vr.vr, 2), pval(lev.vr.pValue),
    testReading(ctx, 'variance_ratio', lev.vr, {
      reject: `Se rechaza el paseo aleatorio: ${lev.vr.vr < 1 ? 'los movimientos tienden a deshacerse' : 'los movimientos tienden a prolongarse'}.`,
      keep: 'No se rechaza el paseo aleatorio.',
    })]);
  const ar1 = obj(lev.ar1);
  if (isNum(ar1.phi)) {
    rows.push([`Coeficiente AR(1) ${ofOn}`, num(ar1.phi, 4), '', isNum(ar1.halfLifeSteps) && ar1.halfLifeSteps > 0
      ? `Semivida de un shock: ${stepsDec(ar1.halfLifeSteps, x.freq)}${isNum(d.n) && d.n > 0 ? ` (${pct(ar1.halfLifeSteps / d.n, 1)} de la longitud del histórico)` : ''}.`
      : 'No se aprecia reversión (coeficiente igual o superior a 1).']);
  }
  if (r.ljungBox) rows.push([`Ljung-Box sobre ${retName}${lagsOf(r.ljungBox)}. H0: sin autocorrelación`, statCell(r.ljungBox), pval(obj(r.ljungBox).pValue),
    testReading(ctx, 'ljungbox', r.ljungBox, { reject: 'Se rechaza la ausencia de autocorrelación.', keep: 'No se rechaza la ausencia de autocorrelación.' })]);
  const sq = obj(r.squared);
  // Si la serie revierte, la volatilidad agrupada se contrasta sobre las innovaciones de un AR(1).
  const archName = r.archOn === 'innovations' ? 'las innovaciones de un AR(1)' : retName;
  if (sq.ljungBox) rows.push([`Ljung-Box sobre ${archName} al cuadrado${lagsOf(sq.ljungBox)}. H0: sin autocorrelación`, statCell(sq.ljungBox), pval(obj(sq.ljungBox).pValue),
    testReading(ctx, 'ljungbox_sq', sq.ljungBox, { reject: 'Se rechaza: la volatilidad se agrupa en rachas.', keep: 'No se rechaza: no se aprecian rachas de volatilidad.' })]);
  if (r.archLM) rows.push([`ARCH-LM de Engle${r.archOn === 'innovations' ? ' sobre las innovaciones de un AR(1)' : ''}${isNum(obj(r.archLM).lags) ? ` (${int(r.archLM.lags)} retardos)` : ''}. H0: sin efectos ARCH`, statCell(r.archLM), pval(obj(r.archLM).pValue),
    testReading(ctx, 'archlm', r.archLM, { reject: 'Se rechaza la ausencia de efectos ARCH.', keep: 'No se rechaza la ausencia de efectos ARCH.' })]);
  if (r.jb) rows.push([`Jarque-Bera sobre ${retName}. H0: normalidad`, statCell(r.jb), pval(obj(r.jb).pValue),
    testReading(ctx, 'jarquebera', r.jb, { reject: 'Se rechaza la normalidad.', keep: 'No se rechaza la normalidad.' })]);
  const desc = obj(r.describe);
  if (isNum(desc.kurt)) rows.push([`Exceso de curtosis ${ofRet}`, num(desc.kurt, 2), '', desc.kurt > 1 ? 'Colas más gruesas que las de una normal (cuyo exceso es 0).' : 'Colas comparables a las de una normal.']);
  if (isNum(desc.skew)) rows.push([`Asimetría ${ofRet}`, num(desc.skew, 2), '', Math.abs(desc.skew) > 0.5 ? `Distribución asimétrica hacia ${desc.skew > 0 ? 'arriba' : 'abajo'}.` : 'Sin asimetría relevante.']);
  const tf = obj(r.tFit);
  if (isNum(tf.nu)) rows.push(['Grados de libertad de la t de Student ajustada', num(tf.nu, 1), '', tf.nu < 10 ? 'Por debajo de 10: colas gruesas.' : (tf.nu >= 30 ? 'Prácticamente normal.' : 'Colas algo más gruesas que las de la normal.')]);
  const lv = r.leverage;
  const lvCorr = typeof lv === 'number' ? lv : obj(lv).corr;
  if (isNum(lvCorr)) rows.push(['Correlación entre la variación de un paso y la volatilidad del siguiente', num(lvCorr, 3), isNum(obj(lv).pValue) ? pval(lv.pValue) : '',
    obj(lv).significant ? `Significativa: ${lvCorr < 0 ? 'las caídas' : 'las subidas'} elevan más la volatilidad.` : 'No significativa: sin asimetría en la volatilidad.']);
  const jp = obj(r.jumps);
  if (isNum(jp.count)) rows.push([`Variaciones extremas detectadas${isNum(jp.sigmas) ? ` (a más de ${fx(jp.sigmas, 2)} desviaciones)` : ''}`, int(jp.count), isNum(jp.pValue) ? pval(jp.pValue) : '',
    `${isNum(jp.expected) ? `Bajo normalidad se esperarían ${num(jp.expected, 1)}. ` : ''}${isNum(jp.perYear) ? `Frecuencia: ${num(jp.perYear, 1)} al año. ` : ''}${isNum(jp.varShare) && jp.count > 0 ? `Explican el ${pct(jp.varShare, 0)} de la variación total. ` : ''}${flags.jumps ? 'Se comportan como saltos: sucesos raros y de gran tamaño.' : 'No se comportan como saltos aislados: se recogen mejor con colas gruesas o volatilidad cambiante.'}`]);
  if (isNum(r.annualVol)) rows.push([`Volatilidad anualizada ${ofRet}`, r.kind === 'log' ? pct(r.annualVol, 1) : withUnit(r.annualVol, x.unit), '', 'Referencia descriptiva, antes de modelizar.']);
  const seas = obj(d.seasonality);
  for (const k of ['hod', 'dow', 'moy']) {
    const c = seas[k];
    if (!c || typeof c !== 'object') continue;
    const sig = typeof c.significant === 'boolean' ? c.significant : (c.pValue < 0.01 && c.strength >= 0.02);
    rows.push([`Patrón por ${COMPONENT_LABEL[k]}: parte de la variación que explica`, pct(c.strength, 1), pval(c.pValue),
      sig ? 'Patrón significativo.' : 'Sin patrón relevante.']);
  }
  const sa = obj(d.seasonallyAdjusted);
  const saComps = arr(sa.components).map((k) => COMPONENT_LABEL[k]).filter(Boolean);
  if (d.seasonallyAdjusted && rows.length) {
    out.push(para(`La serie presenta un patrón de calendario significativo${saComps.length ? ` (${joinEs(saComps)})` : ''}. Para que ese patrón no se confunda con reversión a la media ni con volatilidad, los contrastes y medidas de la tabla, salvo los del propio patrón, se han calculado sobre la serie una vez descontado.`));
  }
  out.push(table(`Diagnóstico de ${x.label}`, ['Contraste o medida', R('Estadístico'), R('p-valor'), 'Lectura'], rows));
  if (!rows.length) out.push(para('El diagnóstico de esta variable no contiene contrastes calculables.'));
  const notes = arr(d.notes).map((s) => lit(dot(s))).filter(Boolean);
  if (notes.length) { out.push(para('Observaciones del diagnóstico:')); out.push(list(notes)); }
  return out;
}

/** Última decisión registrada sobre un bloque de una variable, si es posterior a la del modelo completo. */
function blockDecision(ctx, x, block) {
  let own = null;
  let whole = null;
  for (const d of ctx.decisions) {
    if (d.scope !== `variable:${x.id}`) continue;
    if (d.key === block) own = d;
    else if (d.key === 'modelo') whole = d;
  }
  if (!own) return '';
  if (whole && isNum(whole.ts) && isNum(own.ts) && own.ts < whole.ts) return '';
  const when = ctx.day(own.ts);
  return `Decisión registrada${when ? ` el ${when}` : ''} por ${SOURCE_AGENT[own.source] || 'el usuario'}${str(own.detail) ? `: ${quoteEnd(own.detail)}` : '.'}`;
}

/** Frase sobre la última adopción de un modelo completo (propuesta del consejero o elección entre candidatos). */
function modelDecision(ctx, x) {
  let whole = null;
  for (const d of ctx.decisions) if (d.scope === `variable:${x.id}` && d.key === 'modelo') whole = d;
  const fb = obj(obj(x.advice).fallback);
  const when = whole ? ctx.day(whole.ts) : '';
  const on = when ? `El ${when}` : 'En su momento,';
  if (str(fb.to)) {
    // Red de seguridad de la aplicación: la propuesta inicial no calibró y se adoptó la mejor alternativa.
    return `La propuesta inicial${str(fb.from) ? ` (${quote(fb.from)})` : ''} no se pudo calibrar con garantías${str(fb.reason) ? `: ${quote(noDot(fb.reason))}` : ''}. En su lugar se adoptó ${quote(fb.to)}, el de mejor criterio BIC entre los modelos comparables que sí convergen.`;
  }
  if (!whole) return '';
  if (whole.source === 'consejero') return `${on} el usuario adoptó la propuesta completa del consejero.`;
  return `${on} el usuario eligió el modelo completo${whole.source === 'claude' ? ' a sugerencia de Claude (el asistente integrado)' : ''}${str(whole.detail) ? `: ${quoteEnd(whole.detail)}` : '.'}`;
}

function evidenceItems(step) {
  return arr(obj(step).evidence).filter((e) => e && str(e.label)).map((e) => `${lit(e.label)}: ${lit(str(e.value)) || '—'}`);
}

function decisionBlocks(ctx, x) {
  const out = [];
  const spec = x.spec;
  const steps = arr(obj(x.advice).steps).filter((s) => s && typeof s === 'object');
  const whole = modelDecision(ctx, x);
  if (x.advice && steps.length) {
    const when = ctx.day(x.advice.at);
    out.push(para(`El consejero por reglas de la aplicación propuso para esta variable el modelo ${quote(str(x.advice.name) || 'sin nombre')}${when ? ` (propuesta del ${when})` : ''}. ${whole} A continuación se recoge, bloque a bloque, lo que se ha decidido, el motivo general, la evidencia de esta variable y si la decisión coincide con esa propuesta.`));
  } else if (x.hasHistory) {
    out.push(para(`No hay registrada una propuesta del consejero para esta variable, por lo que no se puede contrastar cada decisión con ella. ${whole} Se recoge lo decidido en cada bloque y su motivo general.`));
  } else {
    out.push(para('La variable no tiene histórico, de modo que no hay diagnóstico ni propuesta del consejero: las decisiones siguientes son hipótesis del usuario, no conclusiones extraídas de datos.'));
  }
  for (const block of BLOCK_ORDER) {
    const opt = optionOf(spec, block);
    const label = optionLabel(block, opt, spec);
    const txt = blockText(ctx, block, opt);
    // Sin histórico no se da el motivo general, que habla de lo observado en los datos.
    out.push(para(`**${BLOCK_LABEL[block]}: ${low(label)}.** ${[dot(txt.statement), x.hasHistory ? dot(txt.rationale) : ''].filter(Boolean).join(' ')}`));
    const step = steps.find((s) => s.decision === block);
    const userNote = longStr(x.notes[block]);
    const ev = evidenceItems(step);
    if (step) {
      const agree = str(step.choice) === opt;
      // La senda central por defecto depende de la media: «sin tendencia» con paseo aleatorio y
      // «nivel histórico» con reversión. Si el usuario cambió la media, que la senda pase a su
      // opción por defecto es consecuencia de esa decisión, no un desacuerdo aparte.
      const meanStep = steps.find((s) => s.decision === 'mean');
      const followsMean = block === 'drift' && !agree && meanStep && str(meanStep.choice) !== spec.mean
        && opt === (spec.mean === 'ar1' ? 'hist' : 'zero') && !userNote;
      if (followsMean) {
        out.push(para(`Es la opción por defecto para la media elegida: se deriva de la decisión tomada en ese bloque (el consejero, que proponía otra media, sugería ${quote(str(step.label) || optionLabel(block, str(step.choice), null))}).`));
      } else if (agree) {
        out.push(para(`Coincide con la propuesta del consejero (${quote(str(step.label) || label)}).${ev.length ? ' Evidencia en esta variable:' : ''}`));
        out.push(list(ev));
        if (str(step.why)) out.push(para(`Motivo del consejero: ${quoteEnd(step.why)}`));
        if (userNote) out.push(para(`Nota del usuario: ${quoteEnd(userNote)}`));
      } else {
        out.push(para(`El consejero proponía ${quote(str(step.label) || optionLabel(block, str(step.choice), null))}; se ha optado por ${quote(label)}.`));
        if (userNote) out.push(para(`Justificación registrada por el usuario: ${quoteEnd(userNote)}`));
        else if (str(obj(x.advice.fallback).to) && !blockDecision(ctx, x, block)) out.push(para('El cambio procede de la sustitución de la propuesta inicial, que no se pudo calibrar con garantías (véase el comienzo de este apartado).'));
        else out.push(para('No se ha registrado ninguna justificación para apartarse de la propuesta.'));
        if (ev.length || str(step.why)) {
          out.push(para(`Evidencia que sustentaba la propuesta del consejero${str(step.why) ? ` (motivo: ${quote(noDot(step.why))})` : ''}${ev.length ? ':' : '.'}`));
          out.push(list(ev));
        }
      }
    } else if (userNote) {
      out.push(para(`Justificación registrada por el usuario: ${quoteEnd(userNote)}`));
    }
    out.push(para(blockDecision(ctx, x, block)));
  }
  const extra = Object.keys(x.notes).filter((k) => !BLOCK_ORDER.includes(k) && longStr(x.notes[k]));
  if (extra.length) {
    out.push(para('Otras notas del usuario sobre esta variable:'));
    out.push(list(extra.map((k) => `${lit(cap(k))}: ${quote(x.notes[k])}`)));
  }
  const warnings = arr(obj(x.advice).warnings).filter((w) => w && str(w.text)).map((w) => lit(dot(w.text)));
  if (warnings.length) {
    out.push(para('Avisos que emitió el consejero al analizar la serie:'));
    out.push(list(warnings));
  }
  return out;
}

function seasonalBlocks(x) {
  const out = [];
  const S = obj(x.params.seasonal);
  if (!x.spec.seasonality || !Object.keys(S).length) return out;
  const effDec = decimalsFor(maxAbs([...arr(S.dow), ...arr(S.moy), ...arr(S.hod), ...arr(S.hodWorkday), ...arr(S.hodWeekend)]), 3);
  const eff = (e) => (x.isLog ? `${e >= 0 ? '+' : ''}${pct(Math.exp(e) - 1, 1)}` : `${e >= 0 ? '+' : ''}${num(e, effDec)}`);
  const facts = [];
  if (isNum(S.level)) facts.push(['Nivel medio de la componente estacional', x.isLog ? `${fx(S.level)} en logaritmos (${withUnit(Math.exp(S.level), x.unit)})` : withUnit(S.level, x.unit)]);
  if (isNum(S.r2)) facts.push(['Variación explicada por la estacionalidad (R²)', pct(S.r2, 1)]);
  if (isNum(S.nCoef)) facts.push(['Coeficientes estimados', int(S.nCoef)]);
  if (S.trend && isNum(S.trendPerYear)) facts.push(['Tendencia lineal', `${x.isLog ? pct(S.trendPerYear, 1) : withUnit(S.trendPerYear, x.unit)} al año`]);
  if (S.interactHodDow) facts.push(['Perfil horario', 'Distinto en laborables y en fin de semana']);
  out.push(kv(facts));
  const unitNote = x.isLog ? 'desviación porcentual respecto al nivel' : `desviación respecto al nivel${x.unit ? `, en ${lit(x.unit)}` : ''}`;
  if (arr(S.dow).length === 7) {
    out.push(table(`Efecto del día de la semana en ${lit(x.symbol)} (${unitNote})`, DOW.map((n) => R(cap(n))), [S.dow.map((e) => (isNum(e) ? eff(e) : '—'))]));
  }
  if (arr(S.moy).length === 12) {
    out.push(table(`Efecto del mes en ${lit(x.symbol)} (${unitNote})`, MONTHS.map((n) => R(cap(n.slice(0, 3)))), [S.moy.map((e) => (isNum(e) ? eff(e) : '—'))]));
  }
  const hourly = [['hod', 'todos los días'], ['hodWorkday', 'laborables'], ['hodWeekend', 'fin de semana']];
  for (const [key, when] of hourly) {
    const prof = arr(S[key]).filter(isNum);
    if (prof.length < 2) continue;
    let iMin = 0;
    let iMax = 0;
    for (let i = 1; i < prof.length; i++) { if (prof[i] < prof[iMin]) iMin = i; if (prof[i] > prof[iMax]) iMax = i; }
    const slot = (i) => {
      const minutes = Math.round((i * 1440) / prof.length);
      return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    };
    out.push(para(`Perfil horario (${when}, ${int(prof.length)} franjas): el efecto va de ${eff(prof[iMin])} a las ${slot(iMin)} a ${eff(prof[iMax])} a las ${slot(iMax)}. El perfil completo figura en la receta.`));
  }
  return out;
}

function calibratedBlocks(ctx, x) {
  const out = [];
  const spec = x.spec;
  const fit = obj(x.fit);
  const manual = !x.hasHistory || spec.paramsSource === 'manual';
  out.push(para(`Modelo: **${lit(safeSpecName(spec))}**. Ecuaciones particularizadas a esta especificación ($y_t$ en ${x.unit ? lit(x.unit) : 'las unidades de la variable'}):`));
  out.push(math(modelTex(spec)));
  if (spec.dist === 'empirical') out.push(para('$\\widehat{F}_z$ es la distribución empírica de los residuos estandarizados del ajuste: en cada paso se remuestrea uno de ellos (o su cuantil, cuando interviene una cópula).'));

  if (!x.hasParams) {
    out.push(note('warn', x.hasHistory
      ? 'El modelo de esta variable todavía no se ha calibrado: no hay parámetros que mostrar.'
      : 'Todavía no se han indicado los parámetros de este modelo.'));
    return out;
  }
  const d = derive(x);
  const P = x.params;
  const se = obj(fit.stderr);
  const fixed = arr(P.fixed);
  const onBound = arr(fit.onBound);
  const rows = paramKeys(spec).map((key) => {
    const meta = paramMeta(ctx, META_KEY[key] || key);
    const value = getPath(P, key);
    const err = getPath(se, key);
    let seCell = isNum(err) ? fx(err, 2) : '—';
    if (manual || fixed.includes(key)) seCell = 'fijado';
    else if (onBound.includes(key)) seCell = 'en la cota';
    return [texToText(meta.symbol), lit(meta.name), fx(value, 4), seCell, paramReading(x, key, d)];
  });
  out.push(table(manual ? `Parámetros de ${x.label}, fijados por el usuario` : `Parámetros estimados de ${x.label} (por paso, ${x.isLog ? 'en logaritmos' : 'en niveles'})`,
    ['Símbolo', 'Parámetro', R(manual ? 'Valor' : 'Estimación'), R('Error estándar'), 'Lectura'], rows));
  if (manual) out.push(note('info', 'Estos parámetros no se han estimado con datos: son hipótesis del usuario (juicio experto) y deben revisarse como tales.'));

  const dv = [];
  const size = (a) => (x.isLog ? pct(a, 1) : withUnit(a, x.unit));
  if (spec.vol === 'const') {
    if (spec.jumps) {
      if (isNum(d.diffAnnualVol)) dv.push(['Volatilidad anualizada de la parte ordinaria (sin saltos)', size(d.diffAnnualVol)]);
      if (isNum(d.annualVol)) dv.push(['Volatilidad anualizada total (con saltos)', size(d.annualVol)]);
    } else if (isNum(d.annualVol)) dv.push([paramMeta(ctx, 'annualVol').name, size(d.annualVol)]);
  } else {
    if (isNum(d.annualVolNow)) dv.push(['Volatilidad condicional en el primer paso simulado (anualizada)', size(d.annualVolNow)]);
    if (isNum(d.annualVol)) dv.push([spec.vol === 'ewma' ? 'Volatilidad media en el histórico (anualizada)' : `${paramMeta(ctx, 'longRunVol').name} (anualizada)`, size(d.annualVol)]);
    if (isNum(d.persistence)) dv.push([paramMeta(ctx, 'persistence').name, `${num(d.persistence, 4)}${isNum(d.volHalfLife) ? ` (un exceso de volatilidad se reduce a la mitad en ${stepsDec(d.volHalfLife, x.freq)})` : (d.persistence >= 1 ? ' (la volatilidad no tiene nivel de largo plazo)' : '')}`]);
  }
  if (isNum(d.halfLife)) dv.push([paramMeta(ctx, 'halfLife').name, `${stepsDec(d.halfLife, x.freq)}${spanNote(d.halfLife, x.freq)}`]);
  if (isNum(d.kappa)) dv.push([paramMeta(ctx, 'kappa').name, `${fx(d.kappa, 3)} al año`]);
  if (isNum(d.longRunLevel)) dv.push([`${paramMeta(ctx, 'theta').name}${x.isLog ? ' (mediana)' : ''}`, withUnit(d.longRunLevel, x.unit)]);
  if (isNum(d.stationarySd)) dv.push(['Dispersión estacionaria alrededor del nivel de largo plazo (desviación típica)', x.isLog ? pct(d.stationarySd, 1) : withUnit(d.stationarySd, x.unit)]);
  if (isNum(d.annualDrift)) dv.push([`Deriva anual estimada${optionOf(spec, 'drift') === 'hist' ? '' : ' (no se utiliza en la simulación)'}`, x.isLog ? pct(d.annualDrift, 1) : withUnit(d.annualDrift, x.unit)]);
  if (isNum(d.jumpsPerYear)) dv.push(['Saltos por año', num(d.jumpsPerYear, d.jumpsPerYear < 10 ? 1 : 0)]);
  const state = obj(fit.state);
  if (!x.hasHistory) {
    const y0 = isNum(obj(spec.start).value) ? spec.start.value : state.lastY;
    if (isNum(y0)) dv.push(['Nivel inicial (fijado por el usuario)', withUnit(y0, x.unit)]);
  } else if (isNum(state.lastY)) {
    dv.push(['Último valor observado (punto de partida)', `${withUnit(state.lastY, x.unit)}${isNum(state.lastT) ? ` (${dateFor(state.lastT, x.freq)})` : ''}`]);
  }
  if (dv.length) { out.push(para('Magnitudes derivadas de los parámetros y punto de partida:')); out.push(kv(dv)); }

  const seasonal = seasonalBlocks(x);
  if (seasonal.length) { out.push(para('Componente estacional estimada:')); out.push(...seasonal); }

  if (!manual) {
    const est = { mco: 'Mínimos cuadrados (forma cerrada)', mv: 'Máxima verosimilitud', cmv: 'Cuasi-máxima verosimilitud gaussiana', filtro: 'Parámetros guardados (filtrado sin reestimar)' }[fit.estimator] || '';
    const inY = isNum(fit.logLikY);
    const stats = [
      ['Observaciones utilizadas', isNum(fit.nObs) ? int(fit.nObs) : ''],
      ['Parámetros estimados', isNum(fit.nParams) ? `${int(fit.nParams)}${spec.seasonality ? ' (incluidos los coeficientes estacionales)' : ''}` : ''],
      ['Estimador', est],
      [`Log-verosimilitud${inY ? ' (en la escala del modelo)' : ''}`, isNum(fit.logLik) ? num(fit.logLik, 2) : ''],
      ['Log-verosimilitud (en las unidades de la variable)', inY && x.isLog ? num(fit.logLikY, 2) : ''],
      [`AIC${inY && x.isLog ? ' (en las unidades de la variable)' : ''}`, isNum(fit.aic) ? num(fit.aic, 2) : ''],
      [`BIC${inY && x.isLog ? ' (en las unidades de la variable)' : ''}`, isNum(fit.bic) ? num(fit.bic, 2) : ''],
      ['Convergencia', fit.converged === true ? 'Correcta' : (fit.converged === false ? 'Con incidencias (véase la nota)' : '')],
    ];
    if (kv(stats).items.length) { out.push(para('Estadísticos del ajuste:')); out.push(kv(stats)); }
    if (fit.converged === false && str(fit.message)) out.push(note('warn', `Mensaje de la estimación: ${lit(fit.message)}`));
    const warns = arr(fit.warnings).map((w) => lit(dot(w))).filter(Boolean);
    if (warns.length) { out.push(para('Avisos de la estimación:')); out.push(list(warns)); }
  }
  return out;
}

function iidMoments(dist, p) {
  const P = obj(p);
  const n = (k) => (isNum(P[k]) ? P[k] : NaN);
  const g = (z) => Math.exp(lgamma(z));
  let m = NaN;
  let s = NaN;
  switch (dist) {
    case 'normal': m = n('mu'); s = n('sigma'); break;
    case 'lognormal': m = Math.exp(n('mu') + (n('sigma') ** 2) / 2); s = Math.sqrt((Math.exp(n('sigma') ** 2) - 1) * Math.exp(2 * n('mu') + n('sigma') ** 2)); break;
    case 't': {
      const loc = isNum(P.loc) ? P.loc : 0;
      const sc = isNum(P.scale) ? P.scale : 1;
      if (n('nu') > 1) m = loc;
      if (n('nu') > 2) s = sc * Math.sqrt(n('nu') / (n('nu') - 2));
      break;
    }
    case 'uniform': m = (n('min') + n('max')) / 2; s = (n('max') - n('min')) / Math.sqrt(12); break;
    case 'triangular': {
      const a = n('min'); const b = n('max'); const c = n('mode');
      m = (a + b + c) / 3; s = Math.sqrt((a * a + b * b + c * c - a * b - a * c - b * c) / 18);
      break;
    }
    case 'pert': {
      const a = n('min'); const b = n('max'); const c = n('mode'); const l = isNum(P.lambda) ? P.lambda : 4;
      m = (a + l * c + b) / (l + 2); s = Math.sqrt(((m - a) * (b - m)) / (l + 3));
      break;
    }
    case 'beta': {
      const a = n('alpha'); const b = n('beta'); const lo = isNum(P.min) ? P.min : 0; const hi = isNum(P.max) ? P.max : 1;
      m = lo + ((hi - lo) * a) / (a + b); s = (hi - lo) * Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
      break;
    }
    case 'gamma': { const sc = isNum(P.scale) ? P.scale : 1; m = n('shape') * sc; s = Math.sqrt(n('shape')) * sc; break; }
    case 'weibull': {
      const k = n('shape'); const sc = isNum(P.scale) ? P.scale : 1;
      if (k > 0) { m = sc * g(1 + 1 / k); s = sc * Math.sqrt(Math.max(0, g(1 + 2 / k) - g(1 + 1 / k) ** 2)); }
      break;
    }
    case 'exponential': m = 1 / n('rate'); s = 1 / n('rate'); break;
    case 'bernoulli': m = n('p'); s = Math.sqrt(n('p') * (1 - n('p'))); break;
    case 'poisson': m = n('lambda'); s = Math.sqrt(n('lambda')); break;
    case 'empirical': {
      const xs = Array.from(seq(P.sample)).filter(isNum);
      if (xs.length) {
        m = xs.reduce((a, b) => a + b, 0) / xs.length;
        if (xs.length > 1) s = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
      }
      break;
    }
    default: break;
  }
  return { mean: m, sd: s };
}

function iidBlocks(ctx, x) {
  const out = [];
  const iid = obj((x.rv && x.rv.iid) || x.spec.iid);
  const dist = str(iid.dist);
  const P = obj(iid.params);
  const content = obj(ctx.C.IID_DISTS[dist]);
  const name = str(content.name) || IID_NAMES[dist] || lit(dist) || 'sin especificar';
  const perPath = iid.draw === 'perPath';
  out.push(para(`La variable no tiene dinámica temporal: se sortea de una distribución **${lit(low(name))}** ${perPath
    ? 'una vez por trayectoria (el valor se mantiene en todos sus puntos y es independiente de las demás variables)'
    : 'en cada paso (los valores de pasos distintos son independientes entre sí; la variable entra en la estructura de dependencia con su propia distribución)'}.`));
  const rows = Object.keys(P).map((k) => {
    const v = P[k];
    const label = IID_PARAM_LABEL[k] || lit(k);
    if (isNum(v)) return [label, fx(v)];
    const xs = Array.from(seq(v)).filter(isNum);
    if (xs.length) return [label, `${int(xs.length)} valores, entre ${fx(Math.min(...xs))} y ${fx(Math.max(...xs))}`];
    return [label, '—'];
  });
  out.push(table(`Parámetros de la distribución de ${x.label}`, ['Parámetro', R('Valor')], rows));
  const mo = iidMoments(dist, P);
  const facts = [];
  if (isNum(mo.mean)) facts.push(['Media teórica', withUnit(mo.mean, x.unit)]);
  if (isNum(mo.sd)) facts.push(['Desviación típica teórica', withUnit(mo.sd, x.unit)]);
  out.push(kv(facts));
  out.push(note('info', 'La distribución y sus parámetros no se han estimado con datos: son hipótesis del usuario (juicio experto) y deben revisarse como tales.'));
  return out;
}

function pointsTable(caption, points, x, freq, valueLabel) {
  const pts = arr(points).filter((p) => p && isNum(p.v));
  if (!pts.length) return null;
  const MAX = 24;
  const shown = pts.length > MAX ? [...pts.slice(0, MAX - 1), pts[pts.length - 1]] : pts;
  const dec = decimalsFor(maxAbs(pts.map((p) => p.v)));
  const rows = shown.map((p) => [isNum(p.t) ? dateFor(p.t, freq) : '—', num(p.v, dec)]);
  if (pts.length > MAX) rows.splice(MAX - 1, 0, [`… (${int(pts.length - MAX)} puntos intermedios omitidos)`, '']);
  return table(caption, ['Fecha', R(`${valueLabel}${x.unit ? ` (${x.unit})` : ''}`)], rows);
}

function detBlocks(ctx, x) {
  const out = [];
  const det = obj(x.spec.det);
  const pts = arr(det.points).filter((p) => p && isNum(p.v));
  if (pts.length) {
    out.push(para(`La variable es determinista: sigue los ${int(pts.length)} puntos indicados por el usuario, con interpolación ${det.interp === 'step' ? 'escalonada (cada valor se mantiene hasta el punto siguiente)' : 'lineal entre puntos'}. Toma los mismos valores en todas las trayectorias.`));
    const t = pointsTable(`Valores fijados para ${x.label}`, pts, x, ctx.freq, 'Valor');
    if (t) out.push(t);
  } else {
    out.push(para(`La variable es determinista y constante: vale ${isNum(det.value) ? withUnit(det.value, x.unit) : 'el valor indicado por el usuario'} en todos los pasos de todas las trayectorias.`));
  }
  const values = x.rv ? Array.from(seq(x.rv.values)).filter(isNum) : [];
  if (values.length > 1 && values.some((v) => v !== values[0])) {
    const dec = decimalsFor(maxAbs(values));
    out.push(para(`En el periodo simulado va de ${num(values[0], dec)} en el primer punto a ${num(values[values.length - 1], dec)}${x.unit ? ` ${lit(x.unit)}` : ''} en el último.`));
  }
  return out;
}

function validationBlocks(ctx, x) {
  const out = [];
  const rd = obj(obj(x.fit).residualDiagnostics);
  const dist = x.spec.dist;
  const rows = [];
  if (rd.lbZ) rows.push([`Ljung-Box sobre los residuos estandarizados${lagsOf(rd.lbZ)}`, statCell(rd.lbZ), pval(obj(rd.lbZ).pValue),
    !isNum(obj(rd.lbZ).pValue) ? 'No se ha podido calcular.' : rd.lbZ.reject ? 'Queda autocorrelación en los residuos: la ecuación de la media no recoge toda la dinámica.' : 'No queda autocorrelación por explicar.']);
  if (rd.lbZ2) rows.push([`Ljung-Box sobre los residuos al cuadrado${lagsOf(rd.lbZ2)}`, statCell(rd.lbZ2), pval(obj(rd.lbZ2).pValue),
    !isNum(obj(rd.lbZ2).pValue) ? 'No se ha podido calcular.' : rd.lbZ2.reject ? 'Quedan rachas de volatilidad sin explicar.' : 'No quedan rachas de volatilidad por explicar.']);
  if (rd.archLM) rows.push(['ARCH-LM sobre los residuos estandarizados', statCell(rd.archLM), pval(obj(rd.archLM).pValue),
    !isNum(obj(rd.archLM).pValue) ? 'No se ha podido calcular.' : rd.archLM.reject ? 'Quedan efectos ARCH en los residuos.' : 'Sin efectos ARCH residuales.']);
  if (rd.jb) rows.push(['Jarque-Bera sobre los residuos estandarizados', statCell(rd.jb), pval(obj(rd.jb).pValue),
    !isNum(obj(rd.jb).pValue) ? 'No se ha podido calcular.'
      : rd.jb.reject
        ? (dist === 'normal' ? 'Los residuos no son normales, aunque el modelo supone innovaciones normales: las colas simuladas pueden quedarse cortas.' : 'Los residuos no son normales, como cabe esperar: el modelo no supone innovaciones normales.')
        : 'Los residuos son compatibles con la normalidad.']);
  if (rows.length) {
    out.push(para('Si el modelo es adecuado, sus residuos estandarizados no deben conservar estructura: ni autocorrelación ni rachas de volatilidad.'));
    out.push(table(`Diagnóstico de los residuos de ${x.label}`, ['Contraste', R('Estadístico'), R('p-valor'), 'Lectura'], rows));
  } else if (x.hasHistory) {
    out.push(para('No se dispone del diagnóstico de los residuos de este ajuste.'));
  }

  const bt = x.bt;
  if (bt) {
    out.push(para(`Validación fuera de muestra con origen móvil: en ${isNum(bt.nOrigins) ? int(bt.nOrigins) : 'varios'} fechas del pasado se calibra el modelo solo con los datos anteriores, se simulan ${isNum(bt.nPaths) ? int(bt.nPaths) : ''} trayectorias hasta ${stepsText(bt.horizon, x.freq)} después y se comprueba dónde cae el valor realmente observado dentro de la distribución simulada.${isNum(bt.refitEvery) && bt.refitEvery > 1 ? ` El modelo se recalibra cada ${int(bt.refitEvery)} orígenes.` : ''}`.replace(/\s+/g, ' ')));
    const cov = arr(bt.coverage).filter((c) => c && isNum(c.nominal));
    if (cov.length) {
      out.push(table(`Cobertura de los intervalos simulados de ${x.label} a ${stepsText(bt.horizon, x.freq)}`,
        [R('Intervalo nominal'), R('Cobertura observada'), R('Fallos'), R('p-valor (Kupiec)'), 'Lectura'],
        cov.map((c) => {
          const k = obj(c.kupiec);
          return [pct(c.nominal, 0), pct(c.empirical, 1), `${isNum(c.misses) ? int(c.misses) : '—'} de ${isNum(c.n) ? int(c.n) : '—'}`, pval(k.pValue),
            !isNum(k.pValue) ? 'Sin contraste.' : k.reject ? 'La cobertura difiere de la nominal.' : 'Compatible con la cobertura nominal.'];
        })));
    }
    const extra = [];
    if (bt.overlapping && isNum(bt.effectiveOrigins) && isNum(bt.nOrigins) && bt.effectiveOrigins < bt.nOrigins) {
      extra.push(['Pruebas independientes equivalentes (las ventanas se solapan)', `${num(bt.effectiveOrigins, 0)} de ${int(bt.nOrigins)}`]);
    }
    const pit = obj(bt.pitTest);
    if (isNum(pit.pValue)) extra.push(['Uniformidad de los percentiles observados (Kolmogorov-Smirnov)', `p-valor ${pval(pit.pValue)}: ${pit.reject ? 'se rechaza la uniformidad' : 'no se rechaza la uniformidad'}`]);
    const ind = obj(bt.independence);
    if (isNum(ind.pValue)) extra.push(['Independencia de los fallos del intervalo del 90 % (Christoffersen)', `p-valor ${pval(ind.pValue)}: ${ind.reject ? 'los fallos se agrupan' : 'no se aprecia agrupamiento de fallos'}`]);
    const bias = obj(bt.bias);
    if (isNum(bias.meanError)) extra.push(['Error medio (valor observado menos mediana simulada)', `${withUnit(bias.meanError, x.unit)}${isNum(bias.relative) ? ` (${pct(bias.relative, 1)} del nivel)` : ''}`]);
    out.push(kv(extra));
    const verdict = obj(bt.verdict);
    const caveats = arr(verdict.caveats).filter((c) => str(c));
    if (str(verdict.text)) out.push(note(verdict.level === 'good' && !caveats.length ? 'info' : 'warn', `Resultado de la validación: ${lit(verdict.text)}${caveats.length ? ` Con matices: ${caveats.map((c) => lit(c)).join('; ')}.` : ''}`));
    out.push(list(arr(bt.notes).map((s) => lit(dot(s)))));
  } else if (x.hasHistory) {
    out.push(para('No se ha realizado validación fuera de muestra (backtesting) para esta variable.'));
  }
  if (!x.hasHistory) out.push(para('Al no haber histórico, el modelo no se ha podido validar con datos: ni diagnóstico de residuos ni validación fuera de muestra.'));
  return out;
}

function bandAt(sv, p, k) {
  const b = obj(sv && sv.bands);
  const i = seq(b.p).length ? Array.from(b.p).indexOf(p) : -1;
  const row = i >= 0 ? seq(b.values)[i] : null;
  return row && isNum(row[k]) ? row[k] : NaN;
}

function centralBlocks(ctx, x) {
  const out = [];
  const spec = x.spec;
  const drift = obj(spec.drift);
  const mode = optionOf(spec, 'drift');
  const d = x.hasParams ? derive(x) : {};
  const ppy = periodsPerYear(x.freq);
  let text;
  if (mode === 'curve') {
    const curve = obj(drift.curve);
    const anchor = curve.anchor === 'mean' ? 'mean' : 'median';
    const at = blockText(ctx, 'anchor', anchor);
    text = `La senda central se ancla a la curva aportada por el usuario, $F(\\tau)$, con interpolación ${curve.interp === 'step' ? 'escalonada' : 'lineal'} entre sus puntos. ${at.statement} ${at.rationale}`;
    if (spec.seasonality) text += curve.applySeasonalShape ? ' A la curva se le superpone la forma estacional estimada, centrada en media cero, de modo que el nivel lo fija la curva y el perfil lo aporta el histórico.' : ' No se superpone la forma estacional: la senda central es la curva tal cual.';
    const cx = arr(obj(ctx.recipe && ctx.recipe.meta).convexity).find((c) => c && c.id === x.id);
    if (anchor === 'mean' && cx && isNum(cx.max)) {
      text += ` La corrección de convexidad $\\delta_k$ se ha estimado con ${isNum(cx.pilotPaths) ? int(cx.pilotPaths) : 'varias'} trayectorias piloto y crece con el horizonte: resta a la senda central, en logaritmos, de ${fx(cx.first, 2)} en el primer paso a ${fx(cx.last, 2)} en el último.`;
    } else if (anchor === 'mean' && x.isLog) {
      text += ' La corrección de convexidad, $\\delta_k$, se estima al construir la receta.';
    }
  } else if (spec.mean === 'ar1') {
    if (mode === 'manual') text = `El nivel de largo plazo se ha fijado manualmente en $L$ = ${isNum(drift.level) ? withUnit(drift.level, x.unit) : 'el valor indicado por el usuario'}; las trayectorias revierten hacia él${spec.seasonality ? ', con el patrón estacional superpuesto' : ''}.`;
    else text = `Las trayectorias revierten hacia el nivel de largo plazo estimado con el histórico${isNum(d.longRunLevel) ? ` (${withUnit(d.longRunLevel, x.unit)}${x.isLog ? ', como mediana' : ''})` : ''}${spec.seasonality ? ', con el patrón estacional superpuesto' : ''}. Parten del último valor observado y la distancia a ese nivel se reduce a la mitad cada ${isNum(d.halfLife) ? stepsDec(d.halfLife, x.freq) : 'semivida'}.`;
  } else if (mode === 'hist') {
    text = `La senda central prolonga la deriva estimada con el histórico${isNum(d.annualDrift) ? `: ${x.isLog ? pct(d.annualDrift, 1) : withUnit(d.annualDrift, x.unit)} al año` : ''}, a partir del último valor observado ($u_0$).`;
  } else if (mode === 'manual') {
    text = `La senda central sigue la deriva fijada por el usuario, $\\mu$ = ${isNum(drift.annual) ? (x.isLog ? pct(drift.annual, 1) : withUnit(drift.annual, x.unit)) : 'el valor indicado'} al año ($P$ = ${int(ppy)} pasos por año), a partir del último valor observado ($u_0$).`;
  } else {
    text = `La senda central no tiene tendencia: se mantiene en el último valor observado ($u_0$)${isNum(obj(obj(x.fit).state).lastY) ? `, ${withUnit(x.fit.state.lastY, x.unit)}` : ''}. ${x.isLog ? 'Es la mediana de las trayectorias; su media queda algo por encima por el efecto de la convexidad.' : 'Es a la vez la media y la mediana de las trayectorias.'}`;
  }
  out.push(para(`${text} En la escala del modelo:`));
  out.push(math(centerTex(spec)));
  if (mode === 'curve') {
    const t = pointsTable(`Curva de anclaje de ${x.label}`, obj(drift.curve).points, x, x.freq, 'Valor');
    if (t) out.push(t); else out.push(note('warn', 'La curva de anclaje no tiene puntos definidos.'));
  }

  // Lo simulado: distribución en fechas seleccionadas.
  const sv = x.sv;
  const times = ctx.times;
  const H = sv ? seq(obj(sv.bands).values).length && seq(sv.bands.values[0]).length : 0;
  if (sv && H > 0) {
    const ks = [...new Set([0, Math.round((H - 1) / 4), Math.round((H - 1) / 2), Math.round((3 * (H - 1)) / 4), H - 1])].filter((k) => k >= 0 && k < H);
    const dec = decimalsFor(Math.max(maxAbs(ks.map((k) => bandAt(sv, 50, k))), maxAbs(ks.map((k) => bandAt(sv, 95, k) - bandAt(sv, 5, k))) / 4));
    const rows = ks.map((k) => [int(k + 1), isNum(times[k]) ? dateFor(times[k], ctx.freq) : '—',
      num(bandAt(sv, 5, k), dec), num(bandAt(sv, 25, k), dec), num(bandAt(sv, 50, k), dec), num(bandAt(sv, 75, k), dec), num(bandAt(sv, 95, k), dec),
      num(seq(sv.mean)[k], dec), num(seq(sv.center)[k], dec)]);
    out.push(table(`Distribución simulada de ${x.label} en fechas seleccionadas${x.unit ? ` (${lit(x.unit)})` : ''}`,
      [R('Paso'), 'Fecha', R('P5'), R('P25'), R('Mediana'), R('P75'), R('P95'), R('Media'), R('Senda central')], rows));
  }
  return out;
}

function variableSection(ctx, x, number) {
  const out = [];
  out.push(h3(`${number} ${x.name} (${x.symbol})`));
  out.push(kv([
    ['Descripción', lit(x.description)],
    ['Tipo', `${KIND_LABEL[x.kind] || '—'}${x.unit ? `, en ${lit(x.unit)}` : ''}`],
    ['Modelo', modelOneLine(x)],
    ['Histórico', x.stats ? `${int(x.stats.n)} observaciones, ${rangeText(x.stats.start, x.stats.end, x.freq)}, frecuencia ${freqLabel(x.freq)}` : ''],
  ]));
  if (!x.spec) {
    out.push(note('warn', 'Esta variable todavía no tiene modelo: no se puede simular hasta que se elija uno.'));
    if (x.diag) { out.push(h4('Diagnóstico')); out.push(...diagnosticBlocks(ctx, x)); }
    return out;
  }
  if (x.isDet) {
    out.push(h4('Definición'));
    out.push(...detBlocks(ctx, x));
  } else if (x.isIid) {
    out.push(h4('Definición'));
    out.push(...iidBlocks(ctx, x));
    out.push(h4('Validación'));
    out.push(...validationBlocks(ctx, x));
  } else {
    if (x.diag) { out.push(h4('Diagnóstico')); out.push(...diagnosticBlocks(ctx, x)); } else if (x.hasHistory) {
      out.push(h4('Diagnóstico'));
      out.push(para('No se dispone del diagnóstico estadístico de esta serie en el momento de componer el informe.'));
    }
    out.push(h4('Decisiones'));
    out.push(...decisionBlocks(ctx, x));
    out.push(h4('Modelo calibrado'));
    out.push(...calibratedBlocks(ctx, x));
    out.push(h4('Validación'));
    out.push(...validationBlocks(ctx, x));
    out.push(h4('Senda central'));
    out.push(...centralBlocks(ctx, x));
  }
  if (ctx.recipe && x.sv && !x.isDet) {
    out.push(figure(`fan:${x.id}`, `Abanico de trayectorias de ${x.label}${x.unit ? `, en ${lit(x.unit)}` : ''}: ${x.hasHistory ? 'histórico reciente y ' : ''}distribución simulada en cada fecha. La línea central es la mediana; las bandas, de la más oscura a la más clara, contienen el 50 %, el 90 % y el 98 % de las trayectorias (percentiles 25 a 75, 5 a 95 y 1 a 99).`));
  }
  return out;
}

function secVariables(ctx) {
  const out = [];
  const { vars } = ctx;
  if (!vars.length) {
    out.push(para('El proyecto todavía no tiene variables que documentar. Cuando se modelicen, esta sección recogerá para cada una el diagnóstico, las decisiones, el modelo calibrado, su validación y la senda central.'));
    return out;
  }
  out.push(para('Esta sección documenta cada variable por separado: el diagnóstico estadístico de su histórico, las decisiones de modelización bloque a bloque, el modelo calibrado con sus parámetros, la validación y la senda central alrededor de la cual se simula.'));
  const dyn = vars.filter((x) => x.isDynamic);
  if (dyn.length) {
    out.push(table('Resumen de las decisiones de modelización por variable',
      ['Variable', 'Transformación', 'Estacionalidad', 'Media', 'Volatilidad', 'Innovaciones', 'Saltos', 'Senda central'],
      dyn.map((x) => [lit(x.symbol), ...BLOCK_ORDER.map((b) => {
        const opt = optionOf(x.spec, b);
        if (b === 'seasonality') return opt === 'on' ? arr(x.spec.seasonality.components).map((k) => COMPONENT_LABEL[k]).filter(Boolean).join(', ') || 'Sí' : 'No';
        if (b === 'jumps') return opt === 'on' ? 'Sí' : 'No';
        return optionLabel(b, opt, x.spec);
      })])));
  }
  vars.forEach((x, i) => out.push(...variableSection(ctx, x, `4.${i + 1}`)));
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Sección 5 · Dependencia entre variables
// ═════════════════════════════════════════════════════════════════════════════════════

/** Matriz de correlaciones en uso (la de la receta si la hay; si no, la del proyecto), restringida a variables existentes. */
function matrixFor(ctx) {
  const square = (m, n) => {
    if (!Array.isArray(m) || n < 2 || m.length !== n) return false;
    for (let i = 0; i < n; i++) if (!Array.isArray(m[i]) || m[i].length !== n) return false;   // (every() se salta los huecos)
    return true;
  };
  const pickFrom = (allIds, m) => {
    if (!Array.isArray(allIds) || !square(m, allIds.length)) return null;
    const keep = allIds.map((id, i) => [id, i]).filter(([id]) => ctx.byId.has(id));
    if (keep.length < 2) return null;
    return { ids: keep.map(([id]) => id), matrix: keep.map(([, i]) => keep.map(([, j]) => m[i][j])) };
  };
  return pickFrom(ctx.rdep.ids, ctx.rdep.matrix) || pickFrom(ctx.dep.order, ctx.dep.matrix);
}

/** Empareja un resultado por pares ({ i, j } sobre `ids`, o { a, b }, o { idI, idJ }) con dos ids. */
function pairIds(p, ids) {
  const o = obj(p);
  const a = str(o.idI) || str(o.a) || (isNum(o.i) ? str(arr(ids)[o.i]) : '');
  const b = str(o.idJ) || str(o.b) || (isNum(o.j) ? str(arr(ids)[o.j]) : '');
  return a && b ? [a, b] : null;
}

function secDependencia(ctx) {
  const out = [];
  const { vars, shockIds, mode, dep, rdep, runtimeDep } = ctx;
  if (!vars.length) {
    out.push(para('El proyecto todavía no tiene variables, por lo que no hay dependencia que describir.'));
    return out;
  }
  const excluded = vars.filter((x) => !shockIds.includes(x.id));
  if (shockIds.length < 2) {
    out.push(para(shockIds.length === 1
      ? `Solo ${ctx.byId.get(shockIds[0]).label} recibe un shock aleatorio en cada paso: con una sola variable aleatoria no hay dependencia que modelizar.`
      : 'Ninguna variable recibe un shock aleatorio en cada paso, por lo que no hay dependencia que modelizar.'));
    if (excluded.length) out.push(para(`${joinEs(excluded.map((x) => x.label))} no ${pl(excluded.length, 'entra', 'entran')} en la estructura de dependencia por ser ${pl(excluded.length, 'determinista o sortearse', 'deterministas o sortearse')} una sola vez por trayectoria.`));
    return out;
  }

  out.push(para(`La dependencia se modeliza entre los shocks de las ${int(shockIds.length)} variables que reciben un shock aleatorio en cada paso: ${joinEs(shockIds.map((id) => ctx.byId.get(id).label))}.${excluded.length ? ` ${joinEs(excluded.map((x) => x.label))} ${pl(excluded.length, 'queda', 'quedan')} fuera por ser ${pl(excluded.length, 'determinista o sortearse', 'deterministas o sortearse')} una sola vez por trayectoria.` : ''}`));

  // Estimación
  out.push(h3('Estimación de la correlación'));
  const est = obj(dep.estimated);
  const rest = obj(obj(runtimeDep).estimate);
  const hasEst = Array.isArray(est.matrix) || Array.isArray(rest.matrix);
  const method = METHOD_LABEL[est.method] ? est.method : (METHOD_LABEL[rest.method] ? rest.method : (METHOD_LABEL[dep.method] ? dep.method : 'pearson'));
  const nObs = isNum(est.nObs) ? est.nObs : (isNum(rest.nObs) ? rest.nObs : obj(runtimeDep).nAligned);
  const estIds = arr(est.ids).length ? est.ids : arr(rest.ids);
  if (hasEst) {
    const conv = method === 'spearman' ? ' El coeficiente de rangos $\\rho_S$ se convierte en la correlación de la cópula con $\\rho = 2\\sin(\\pi\\rho_S/6)$.'
      : method === 'kendall' ? ' La $\\tau$ de Kendall se convierte en la correlación de la cópula con $\\rho = \\sin(\\pi\\tau/2)$.' : '';
    out.push(para(`La matriz de correlaciones se ha estimado con el coeficiente de ${METHOD_LABEL[method]} sobre los residuos estandarizados de los modelos calibrados${isNum(nObs) ? `, con las ${int(nObs)} fechas en las que coinciden los históricos` : ''}${estIds.length ? ` (${joinEs(estIds.map((id) => ctx.sym(id)))})` : ''}.${conv}`));
    out.push(para('Se correlacionan los residuos estandarizados (los shocks) y no los precios ni sus variaciones brutas, porque son lo que el simulador sortea: cada modelo ya explica el nivel, la estacionalidad y la volatilidad de su variable, y la dependencia debe describir lo que queda, es decir, cómo coinciden las sorpresas. Correlacionar los precios mezclaría esa dependencia con tendencias y patrones de calendario comunes.'));
    if (isNum(nObs) && nObs < 60) out.push(note('warn', `Solo hay ${int(nObs)} fechas comunes entre los históricos: las correlaciones estimadas tienen un margen de error amplio.`));
    const noHist = shockIds.filter((id) => estIds.length && !estIds.includes(id));
    if (noHist.length) out.push(para(`${joinEs(noHist.map((id) => ctx.byId.get(id).label))} no ${pl(noHist.length, 'tiene', 'tienen')} residuos con los que estimar: su correlación con las demás vale cero salvo que se haya fijado a mano.`));
  } else {
    out.push(para(`No se ha estimado la correlación a partir de los históricos${mode === 'independent' ? '' : ': la matriz en uso procede de los valores introducidos por el usuario o, en su defecto, es la identidad (variables sin correlación)'}.`));
  }

  // Matriz
  const M = matrixFor(ctx);
  const repaired = !!rest.repaired || ctx.decisions.some((d) => d.scope === 'dependencia' && d.key === 'reparacion');
  if (M && M.ids.length >= 2) {
    const used = mode === 'gaussian' || mode === 't';
    out.push(table(`Matriz de correlaciones de los shocks${used ? ' utilizada en la simulación' : ' (informativa: el mecanismo elegido no la utiliza)'}`,
      ['', ...M.ids.map((id) => R(ctx.byId.get(id).symbol))],
      M.ids.map((id, i) => [ctx.sym(id), ...M.matrix[i].map((v) => (isNum(v) ? num(v, 2) : '—'))])));
    if (dep.manual) {
      const changes = [];
      if (Array.isArray(est.matrix) && Array.isArray(dep.order)) {
        for (let i = 0; i < M.ids.length; i++) {
          for (let j = i + 1; j < M.ids.length; j++) {
            const a = dep.order.indexOf(M.ids[i]);
            const b = dep.order.indexOf(M.ids[j]);
            const e = a >= 0 && b >= 0 && Array.isArray(est.matrix[a]) ? est.matrix[a][b] : NaN;
            if (isNum(e) && isNum(M.matrix[i][j]) && Math.abs(e - M.matrix[i][j]) > 0.005) changes.push(`${ctx.sym(M.ids[i])}–${ctx.sym(M.ids[j])}: ${num(e, 2)} estimada, ${num(M.matrix[i][j], 2)} en uso`);
          }
        }
      }
      out.push(note('warn', Array.isArray(est.matrix)
        ? `La matriz ha sido editada a mano por el usuario${changes.length ? `: no coincide con la estimada. Pares modificados: ${changes.join('; ')}.` : '.'}`
        : 'Las correlaciones han sido introducidas a mano por el usuario: son una hipótesis, no una estimación.'));
    }
    if (repaired) out.push(note('info', 'La matriz ensamblada no era semidefinida positiva y se ha sustituido por la matriz de correlación válida más próxima.'));
  }

  const pairs = arr(rest.pairs).map((p) => ({ p, ids: pairIds(p, rest.ids) })).filter((e) => e.ids && ctx.byId.has(e.ids[0]) && ctx.byId.has(e.ids[1]));
  if (pairs.length) {
    out.push(table('Correlaciones estimadas por pares, con su intervalo de confianza del 95 %',
      ['Par', R('Estimación'), R('Intervalo del 95 %'), R('Observaciones'), R('p-valor')],
      pairs.map(({ p, ids }) => [`${ctx.sym(ids[0])} – ${ctx.sym(ids[1])}`, num(p.rho, 3),
        isNum(p.ciLow) && isNum(p.ciHigh) ? `${num(p.ciLow, 2)} a ${num(p.ciHigh, 2)}` : '—', isNum(p.n) ? int(p.n) : '—', pval(p.pValue)])));
  }

  // Mecanismo
  out.push(h3('Mecanismo de dependencia'));
  const bt = blockText(ctx, 'dependence', mode);
  out.push(para(`**${OPTION_LABEL.dependence[mode]}.** ${[bt.statement, bt.rationale].filter(Boolean).join(' ')}`));
  const nu = isNum(rdep.nu) ? rdep.nu : dep.nu;
  const hist = obj(rdep.hist);
  const blockLength = isNum(hist.blockLength) ? hist.blockLength : dep.blockLength;
  const facts = [];
  if (mode === 't') facts.push(['Grados de libertad de la cópula (ν)', isNum(nu) ? fx(nu, 3) : '—']);
  if (mode === 'historical') {
    facts.push(['Fechas del histórico que se remuestrean', isNum(hist.rows) ? int(hist.rows) : (isNum(nObs) ? int(nObs) : '')]);
    facts.push(['Longitud media de bloque', isNum(blockLength) ? `${fx(blockLength, 3)} ${blockLength > 1 ? '(se encadenan fechas consecutivas para conservar la dependencia en el tiempo)' : '(cada paso se sortea una fecha de forma independiente)'}` : '']);
  }
  out.push(kv(facts));
  if (mode === 'independent' && hasEst) out.push(note('warn', 'Se ha optado por simular las variables como independientes aunque existe una estimación de sus correlaciones: las trayectorias no reproducen la relación observada entre las variables.'));
  const dec = [...ctx.decisions].reverse().find((d) => d.scope === 'dependencia' && d.key === 'copula');
  if (dec) out.push(para(`Decisión registrada${ctx.day(dec.ts) ? ` el ${ctx.day(dec.ts)}` : ''} por ${SOURCE_AGENT[dec.source] || 'el usuario'}${str(dec.detail) ? `: ${quoteEnd(dec.detail)}` : '.'}`));
  if (longStr(obj(ctx.project.notes).dependence)) out.push(para(`Justificación registrada por el usuario: ${quoteEnd(ctx.project.notes.dependence)}`));

  // Colas
  const tails = (arr(obj(runtimeDep).tail).length ? arr(runtimeDep.tail).map((t) => ({ t, ids: pairIds(t, rest.ids) })) : arr(est.tail).map((t) => ({ t, ids: pairIds(t, est.ids) })))
    .filter((e) => e.ids && ctx.byId.has(e.ids[0]) && ctx.byId.has(e.ids[1]) && isNum(e.t.lower) && isNum(e.t.upper));
  const tc = obj(obj(runtimeDep).tCopula && typeof runtimeDep.tCopula === 'object' ? runtimeDep.tCopula : est.tCopula);
  if (tails.length || isNum(tc.nu)) out.push(h3('Dependencia en las colas'));
  if (tails.length) {
    out.push(para('Para cada par se mide con qué frecuencia coinciden los movimientos extremos (el 5 % más bajo y el 5 % más alto de los shocks) y se compara con lo que implicaría una cópula gaussiana con la misma correlación.'));
    out.push(table('Coincidencia de extremos por pares frente a la cópula gaussiana',
      ['Par', R('Caídas conjuntas'), R('Subidas conjuntas'), R('Esperado (gaussiana)'), 'Lectura'],
      tails.map(({ t, ids }) => {
        const g = t.gaussianExpected;
        const excess = isNum(g) && (t.lower > g + 0.1 || t.upper > g + 0.1);
        return [`${ctx.sym(ids[0])} – ${ctx.sym(ids[1])}`, num(t.lower, 2), num(t.upper, 2), num(g, 2),
          `${excess ? 'Más coincidencia de extremos de la que implica la gaussiana.' : 'En línea con la gaussiana.'}${t.reliable === false ? ' Pocas observaciones en las colas: medida poco fiable.' : ''}`];
      })));
  }
  if (isNum(tc.nu)) {
    const gain = isNum(tc.logLik) && isNum(tc.logLikGaussian) ? tc.logLik - tc.logLikGaussian : NaN;
    const ci = isNum(tc.nuLow) && isNum(tc.nuHigh)
      ? (tc.nuHigh >= 100 ? ` (intervalo del 95 %: a partir de ${fx(tc.nuLow, 3)}, sin cota superior, es decir, compatible con la cópula gaussiana)` : ` (intervalo del 95 %: de ${fx(tc.nuLow, 3)} a ${fx(tc.nuHigh, 3)})`)
      : '';
    out.push(para(`El ajuste por máxima verosimilitud de una cópula t a los residuos da ${fx(tc.nu, 3)} grados de libertad${ci}${isNum(gain) ? `, con una mejora de la log-verosimilitud de ${num(gain, 1)} frente a la cópula gaussiana` : ''}${isNum(tc.pValue) ? ` (p-valor del contraste de razón de verosimilitudes: ${pval(tc.pValue)})` : ''}. ${typeof tc.prefersT === 'boolean' ? (tc.prefersT ? 'Los datos prefieren la cópula t.' : 'Los datos no distinguen con claridad la cópula t de la gaussiana.') : ''}`));
  }

  // Estabilidad
  const stab = arr(obj(runtimeDep).stability).map((s) => ({ s, ids: pairIds(s, rest.ids) })).filter((e) => e.ids && ctx.byId.has(e.ids[0]) && ctx.byId.has(e.ids[1]) && isNum(e.s.firstHalf));
  if (stab.length) {
    out.push(h3('Estabilidad de la correlación'));
    out.push(para('Se compara la correlación de la primera mitad de la muestra común con la de la segunda (contraste de Fisher de igualdad de correlaciones).'));
    out.push(table('Correlación en las dos mitades de la muestra', ['Par', R('Primera mitad'), R('Segunda mitad'), R('p-valor'), 'Lectura'],
      stab.map(({ s, ids }) => [`${ctx.sym(ids[0])} – ${ctx.sym(ids[1])}`, num(s.firstHalf, 2), num(s.secondHalf, 2), pval(s.pValue),
        (typeof s.unstable === 'boolean' ? s.unstable : s.pValue < 0.05) ? 'La correlación ha cambiado de forma significativa.' : 'Sin cambio significativo.'])));
    const unstable = stab.filter(({ s }) => (typeof s.unstable === 'boolean' ? s.unstable : s.pValue < 0.05));
    if (unstable.length) out.push(note('warn', `En ${int(unstable.length)} de ${int(stab.length)} ${pl(stab.length, 'par', 'pares')} la correlación difiere entre las dos mitades de la muestra: una única matriz constante resume mal esa relación.`));
  }

  if (ctx.recipe && mode !== 'independent') out.push(figure('correlation', 'Matriz de correlaciones de los shocks entre variables. La escala de color va del sentido opuesto (correlación negativa) al mismo sentido (correlación positiva).'));
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Sección 6 · Generación de trayectorias
// ═════════════════════════════════════════════════════════════════════════════════════

/** Valor de una comprobación; histórico y simulado se escriben con los mismos decimales. */
function checkValue(c, x) {
  if (!isNum(x)) return '—';
  if (c.format === 'pct') return pct(x, 1);
  if (c.format === 'share') return pct(x, 2);
  // La volatilidad por paso va en las unidades del modelo (cifras pequeñas); el resto son estadísticos de orden 1.
  const small = str(c.id).startsWith('vol:') || maxAbs([c.target, c.simulated]) >= 100;
  return num(x, small ? decimalsFor(maxAbs([c.target, c.simulated]), 3) : 2);
}
const checkVerdict = (c) => (c.ok === true ? 'Cuadra' : c.ok === false ? 'Revisar' : 'Esperable');

function secGeneracion(ctx) {
  const out = [];
  const { recipe, times, freq, checks } = ctx;
  const first = times.length ? times[0] : NaN;
  const last = times.length ? times[times.length - 1] : NaN;
  if (!recipe) {
    out.push(note('warn', 'Todavía no se han generado trayectorias con la configuración actual. Se describe la petición prevista y el procedimiento; las comprobaciones automáticas se incorporarán al generar.'));
  }
  out.push(h3('Petición'));
  out.push(kv([
    [recipe ? 'Trayectorias' : 'Trayectorias previstas', int(ctx.nPaths)],
    ['Puntos por trayectoria', isNum(ctx.nSteps) ? (FREQS[freq] ? stepsText(ctx.nSteps, freq) : int(ctx.nSteps)) : '—'],
    ['Frecuencia', cap(freqLabel(freq))],
    ['Variables', ctx.vars.length ? `${int(ctx.vars.length)} (${ctx.vars.map((x) => lit(x.symbol)).join(', ')})` : 'Ninguna todavía'],
    ['Semilla', isNum(ctx.seed) ? String(ctx.seed) : '—'],
    ['Inicio', startText(ctx)],
    ['Primer punto simulado', isNum(first) ? dateFor(first, freq) : ''],
    ['Último punto simulado', isNum(last) ? dateFor(last, freq) : ''],
  ]));

  out.push(h3('Procedimiento'));
  out.push(para('Para cada trayectoria y cada paso se sortean los shocks de todas las variables con la dependencia descrita en la sección 5; con ellos se actualiza la volatilidad condicional de cada variable y se acumula su desviación $d_k$ respecto a la senda central $m_k$. El valor simulado es la senda central más esa desviación, deshaciendo la transformación cuando el modelo trabaja en logaritmos:'));
  out.push(math(TEX.path));
  out.push(para('Con paseo aleatorio la desviación parte de cero; con reversión a la media, de la distancia entre el último valor observado y la senda central. La volatilidad condicional del primer paso es la que deja el histórico en su última fecha, no la media histórica.'));
  out.push(para(FB.rng));
  const notes = arr(obj(recipe && recipe.meta).notes).map((s) => lit(dot(s))).filter(Boolean);
  if (notes.length) { out.push(para('Notas registradas al construir la receta:')); out.push(list(notes)); }

  if (recipe) {
    out.push(h3('Comprobaciones automáticas'));
    const list0 = arr(checks);
    if (list0.length) {
      out.push(para('Una vez generadas las trayectorias, se compara lo simulado con el histórico: volatilidad, colas, asimetría y autocorrelación de las variaciones de cada variable, y correlación de las variaciones de cada par. «Cuadra» indica que lo simulado reproduce el histórico dentro de la tolerancia; «esperable», una diferencia que se explica por el propio diseño del modelo; «revisar», una diferencia que señala una decisión de modelización que conviene reconsiderar. Una comprobación que no cuadra no es un error de cálculo.'));
      out.push(table('Comprobaciones de lo simulado frente al histórico', ['Qué se compara', R('Histórico'), R('Simulado'), 'Veredicto', 'Comentario'],
        list0.map((c) => [lit(c.label) || lit(c.id) || 'Comprobación', checkValue(c, c.target), checkValue(c, c.simulated), checkVerdict(c), lit(c.detail)])));
      const ok = list0.filter((c) => c.ok === true).length;
      const bad = list0.filter((c) => c.ok === false).length;
      const exp = list0.length - ok - bad;
      const parts = [];
      if (ok) parts.push(`${int(ok)} ${pl(ok, 'cuadra', 'cuadran')}`);
      if (exp) parts.push(`${int(exp)} ${pl(exp, 'presenta una diferencia esperable', 'presentan diferencias esperables')}`);
      if (bad) parts.push(`${int(bad)} ${pl(bad, 'conviene revisarla', 'conviene revisarlas')}`);
      out.push(para(ok === list0.length
        ? (ok === 1 ? 'La única comprobación realizada cuadra con el histórico.' : `Las ${int(ok)} comprobaciones realizadas cuadran con el histórico.`)
        : `En total, ${int(list0.length)} ${pl(list0.length, 'comprobación', 'comprobaciones')}: ${joinEs(parts)}.${bad ? ` ${pl(bad, 'La que conviene revisar se recoge', 'Las que conviene revisar se recogen')} de nuevo en la sección 7.` : ''}`));
    } else {
      out.push(para('No se dispone de comprobaciones automáticas para esta generación (requieren variables con histórico y al menos tres puntos por trayectoria).'));
    }
  }
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Sección 7 · Limitaciones y riesgo de modelo
// ═════════════════════════════════════════════════════════════════════════════════════

function selectLimitations(ctx) {
  const { vars, shockIds, mode } = ctx;
  const dyn = vars.filter((x) => x.isDynamic);
  const hist = vars.filter((x) => x.hasHistory);
  const picked = [];
  const add = (id, specific = '') => picked.push({ id, specific });

  const short = hist.filter((x) => obj(obj(x.diag).flags).shortSample || (x.stats && isNum(x.stats.n) && x.stats.n < 250));
  if (short.length) add('muestra_corta', `En este proyecto: ${joinEs(short.map((x) => `${lit(x.symbol)}${x.stats && isNum(x.stats.n) ? ` (${int(x.stats.n)} observaciones)` : ''}`))}.`);
  add('parametros_constantes');
  add('riesgo_de_modelo');
  const jumpers = dyn.filter((x) => x.spec.jumps);
  if (jumpers.length >= 2) add('saltos_independientes', `En este proyecto tienen saltos ${joinEs(jumpers.map((x) => lit(x.symbol)))}.`);
  if (mode === 'gaussian' && shockIds.length >= 2) {
    const est = obj(ctx.dep.estimated);
    const run = obj(ctx.runtimeDep);
    const tails = arr(run.tail).length ? run.tail : arr(est.tail);
    const excess = tails.filter((t) => t && isNum(t.gaussianExpected) && (t.lower > t.gaussianExpected + 0.1 || t.upper > t.gaussianExpected + 0.1)).length;
    const tc = obj(run.tCopula && typeof run.tCopula === 'object' ? run.tCopula : est.tCopula);
    let s = '';
    if (excess > 0) s = `En este proyecto hay evidencia de ello: en ${int(excess)} de ${int(tails.length)} ${pl(tails.length, 'par', 'pares')} los extremos coinciden más de lo que implica la gaussiana${tc.prefersT ? `, y el ajuste de una cópula t (${fx(tc.nu, 3)} grados de libertad) mejora al de la gaussiana` : ''}.`;
    else if (tc.prefersT) s = `En este proyecto, el ajuste de una cópula t (${fx(tc.nu, 3)} grados de libertad) mejora al de la gaussiana.`;
    else if (tails.length) s = 'En este proyecto, la coincidencia de extremos medida en el histórico no supera de forma apreciable la que implica la gaussiana.';
    add('copula_gaussiana_colas', s);
  }
  if (shockIds.length >= 2 && mode !== 'independent') {
    const stab = arr(obj(ctx.runtimeDep).stability).filter((s) => s && (typeof s.unstable === 'boolean' ? s.unstable : s.pValue < 0.05));
    add('correlacion_constante', stab.length ? `En este proyecto, la correlación de ${int(stab.length)} ${pl(stab.length, 'par difiere', 'pares difiere')} de forma significativa entre la primera y la segunda mitad de la muestra (sección 5).` : '');
  }
  const seasonal = dyn.filter((x) => x.spec.seasonality);
  if (seasonal.length) add('estacionalidad_determinista', `Afecta a ${joinEs(seasonal.map((x) => lit(x.symbol)))}.`);
  const histDrift = dyn.filter((x) => x.spec.mean === 'rw' && optionOf(x.spec, 'drift') === 'hist');
  if (histDrift.length) add('deriva_historica', `Afecta a ${joinEs(histDrift.map((x) => lit(x.symbol)))}.`);
  add('sin_cambios_de_regimen');
  const param = vars.filter((x) => x.kind === 'parametric');
  if (param.length) add('sin_historico', `En este proyecto: ${joinEs(param.map((x) => lit(x.symbol)))}.`);
  const lens = hist.filter((x) => x.stats && isNum(x.stats.n)).map((x) => x.stats.n);
  if (lens.length && isNum(ctx.nSteps) && ctx.nSteps > Math.min(...lens) / 3) {
    add('horizonte_largo', `En este proyecto se simulan ${int(ctx.nSteps)} pasos y el histórico más corto tiene ${int(Math.min(...lens))} observaciones.`);
  }
  add('medida_real');
  const logT = dyn.filter((x) => x.spec.transform === 'log' && x.spec.dist === 't');
  if (logT.length) add('media_log_colas_t', `Afecta a ${joinEs(logT.map((x) => lit(x.symbol)))}.`);
  const empirical = dyn.filter((x) => x.spec.dist === 'empirical');
  if (empirical.length || mode === 'historical') {
    add('empirica_acotada', [empirical.length ? `Usan innovaciones empíricas ${joinEs(empirical.map((x) => lit(x.symbol)))}.` : '', mode === 'historical' ? 'La dependencia se simula por remuestreo histórico conjunto.' : ''].filter(Boolean).join(' '));
  }
  const resampled = hist.filter((x) => resampledInfo(x));
  if (resampled.length) add('frecuencia_remuestreada', `Afecta a ${joinEs(resampled.map((x) => lit(x.symbol)))}.`);
  return picked;
}

function secLimitaciones(ctx) {
  const out = [];
  out.push(para('Las trayectorias son tan válidas como las hipótesis que las generan. Se enumeran a continuación las limitaciones que aplican a este proyecto, seleccionadas a partir de los modelos y los datos efectivamente utilizados; deben tenerse presentes al interpretar o utilizar los resultados.'));
  const picked = selectLimitations(ctx);
  picked.forEach((it, i) => {
    const own = obj(ctx.C.LIMITATIONS[it.id]);
    const fb = FB.limitations[it.id];
    const title = str(own.title) || fb.title;
    const text = longStr(own.text) || fb.text;
    const blocks = ctx.rich(text);
    const head = `**${int(i + 1)}. ${noDot(ctx.inline(title))}.**`;
    if (blocks.length && blocks[0].type === 'p') blocks[0] = para(`${head} ${blocks[0].text}`);
    else blocks.unshift(para(head));
    out.push(...blocks);
    if (it.specific) out.push(para(`*${it.specific}*`));
  });

  if (ctx.checks) {
    const failed = ctx.checks.filter((c) => c.ok === false);
    out.push(h3('Comprobaciones que conviene revisar'));
    if (failed.length) {
      out.push(para('Las siguientes comprobaciones automáticas de la sección 6 no cuadran con el histórico y señalan decisiones de modelización que conviene reconsiderar:'));
      out.push(list(failed.map((c) => `**${lit(c.label) || lit(c.id) || 'Comprobación'}** (histórico ${checkValue(c, c.target)}, simulado ${checkValue(c, c.simulated)}). ${lit(c.detail)}`)));
    } else {
      out.push(para(ctx.checks.length ? 'Ninguna de las comprobaciones automáticas de la sección 6 ha quedado pendiente de revisión.' : 'No se dispone de comprobaciones automáticas para esta generación.'));
    }
  }

  const attention = [];
  for (const x of ctx.vars) {
    if (x.isDynamic && x.hasHistory && !x.hasParams) attention.push(`${x.label}: el modelo no está calibrado.`);
    if (!x.spec) attention.push(`${x.label}: la variable no tiene modelo.`);
    if (x.fit && x.fit.converged === false) attention.push(`${x.label}: la estimación terminó con incidencias${str(x.fit.message) ? ` (${lit(noDot(x.fit.message))})` : ''}.`);
    const rd = obj(obj(x.fit).residualDiagnostics);
    if (obj(rd.lbZ).reject) attention.push(`${x.label}: los residuos conservan autocorrelación.`);
    if (obj(rd.lbZ2).reject) attention.push(`${x.label}: los residuos conservan rachas de volatilidad.`);
    const verdict = obj(obj(x.bt).verdict);
    if (verdict.level === 'warn' || verdict.level === 'bad') attention.push(`${x.label}: la validación fuera de muestra no es satisfactoria. ${lit(verdict.text)}`);
    if (x.hasHistory && x.isDynamic && !x.bt) attention.push(`${x.label}: no se ha realizado validación fuera de muestra.`);
  }
  if (attention.length) {
    out.push(h3('Otros puntos de atención'));
    out.push(list(attention));
  }
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Secciones 8 y 9 · Reproducibilidad y registro de decisiones
// ═════════════════════════════════════════════════════════════════════════════════════

function secReproducibilidad(ctx) {
  const out = [];
  const general = ctx.text('reproducibility');
  const statesExactness = /implementaci[oó]n independiente/i.test(general) && /redondeo|coma flotante/i.test(general);
  out.push(...ctx.rich(general));
  if (!ctx.recipe) out.push(note('info', 'El paquete reproducible se obtiene una vez generadas las trayectorias.'));
  out.push(h3('Contenido del paquete reproducible'));
  out.push(list([
    '**trayectorias.py**: el script de Python que genera las trayectorias. Lleva la receta incorporada, el generador de números aleatorios, el núcleo de simulación y el código de calibración.',
    '**receta.json**: la receta, es decir, los parámetros calibrados de cada variable, su senda central, la estructura de dependencia y la configuración de la petición (trayectorias, puntos, fechas y semilla).',
    '**datos/historicos.csv**: los históricos de partida, para poder recalibrar los modelos con el propio script.',
    '**informe_metodologico.html** e **informe_metodologico.md**: este informe.',
  ]));
  out.push(h3('Cómo reproducir las cifras'));
  out.push(para('Con Python 3.9 o posterior y las bibliotecas numpy y scipy, desde la carpeta del paquete:'));
  out.push(para('**python trayectorias.py --salida trayectorias.csv**'));
  out.push(para(`El script admite pedir otro número de trayectorias u otra semilla. Con la misma receta y la misma semilla${isNum(ctx.seed) ? ` (${String(ctx.seed)})` : ''}, la trayectoria número $p$ es siempre la misma, se pidan las que se pidan.`));
  out.push(h3('Grado de exactitud'));
  out.push(para(statesExactness
    ? 'La aplicación calcula las trayectorias con su propio motor, que se ejecuta en el navegador; el script no copia esos resultados, sino que los calcula de nuevo con el mismo algoritmo y el mismo generador de números aleatorios. Por eso la coincidencia, salvo redondeo de coma flotante, sirve también como verificación del cálculo.'
    : 'La aplicación calcula las trayectorias con su propio motor, que se ejecuta en el navegador. El script de Python es una implementación independiente del mismo algoritmo sobre el mismo generador de números aleatorios: interpreta la misma receta y reproduce las cifras de la aplicación salvo por el redondeo de coma flotante (diferencias relativas del orden de una milmillonésima o inferiores). No es una copia de los resultados, sino un segundo cálculo, y por eso sirve también como verificación.'));
  out.push(para('La recalibración incluida en el script reestima los parámetros a partir de los históricos con la misma función de verosimilitud. Al ser una optimización numérica, los parámetros recalibrados pueden diferir de los de la receta en las últimas cifras; para reproducir exactamente las trayectorias debe usarse la receta tal como se entrega.'));
  return out;
}

function scopeLabel(ctx, scope) {
  const s = str(scope);
  if (s.startsWith('variable:')) {
    const id = s.slice('variable:'.length);
    return ctx.byId.has(id) ? `Variable ${ctx.sym(id)}` : 'Variable (eliminada)';
  }
  return { datos: 'Datos', dependencia: 'Dependencia', trayectorias: 'Trayectorias', proyecto: 'Proyecto', modelos: 'Modelos' }[s] || lit(cap(s)) || '—';
}

function secDecisiones(ctx) {
  const out = [];
  const list0 = ctx.decisions.map((d, i) => ({ d, i })).sort((a, b) => (isNum(a.d.ts) && isNum(b.d.ts) && a.d.ts !== b.d.ts ? a.d.ts - b.d.ts : a.i - b.i)).map((e) => e.d);
  if (!list0.length) {
    out.push(para('No se ha registrado ninguna decisión en el proyecto.'));
    return out;
  }
  out.push(para(`El proyecto guarda un registro cronológico de las decisiones tomadas, con su origen: el usuario, el consejero por reglas de la aplicación (cuando el usuario acepta su propuesta) o Claude (cuando el usuario aplica una sugerencia del asistente). Contiene ${int(list0.length)} ${pl(list0.length, 'entrada', 'entradas')}.`));
  out.push(table(`Registro de decisiones (fechas y horas en ${ctx.tzLabel})`, ['Fecha y hora', 'Ámbito', 'Decisión', 'Detalle', 'Origen'],
    list0.map((d) => [ctx.stamp(d.ts), scopeLabel(ctx, d.scope), lit(d.title) || lit(d.key) || '—', lit(d.detail) || '—', SOURCE_LABEL[d.source] || 'Usuario'])));
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// buildReport
// ═════════════════════════════════════════════════════════════════════════════════════

const BUILDERS = {
  resumen: secResumen, datos: secDatos, enfoque: secEnfoque, variables: secVariables, dependencia: secDependencia,
  generacion: secGeneracion, limitaciones: secLimitaciones, reproducibilidad: secReproducibilidad, decisiones: secDecisiones,
};

/**
 * Construye el modelo del informe. Nunca lanza: si una sección no se puede componer, lo
 * dice en una nota y el resto del documento se entrega igualmente (con `strict: true`,
 * pensado para pruebas, el error se propaga).
 */
export function buildReport(input, { strict = false } = {}) {
  const ctx = makeContext(input);
  const sections = SECTIONS.map(([id, title], i) => {
    let blocks;
    try {
      blocks = BUILDERS[id](ctx).filter(hasContent);
    } catch (e) {
      if (strict) throw e;
      blocks = [note('warn', `Esta sección no se ha podido componer por un error interno${e && str(e.message) ? ` (${lit(e.message)})` : ''}. El resto del informe no se ve afectado.`)];
    }
    if (!blocks.length) blocks = [para('No hay contenido que mostrar en esta sección.')];
    return { id, number: i + 1, title, blocks };
  });
  return {
    title: 'Informe metodológico',
    subtitle: 'Modelización y generación de trayectorias simuladas',
    generatedAt: ctx.generatedAt,
    generatedAtLabel: isNum(ctx.generatedAt) ? `${ctx.stamp(ctx.generatedAt)} (${ctx.tzLabel})` : '',
    project: { name: str(ctx.project.name) || 'Sin nombre', description: str(ctx.project.description) },
    request: {
      nPaths: isNum(ctx.nPaths) ? ctx.nPaths : null, nSteps: isNum(ctx.nSteps) ? ctx.nSteps : null, nVars: ctx.vars.length,
      freq: ctx.freq || null, generated: !!ctx.recipe,
      label: `${requestLabel(ctx)}${ctx.recipe ? '' : ' (petición prevista: aún no generada)'}`,
    },
    sections,
  };
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Marcado en línea
// ═════════════════════════════════════════════════════════════════════════════════════

/** Posición de la siguiente aparición de `delim` que cierra un tramo de marcado, o −1. */
function findClose(s, delim, from) {
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }                         // \$ y demás órdenes de TeX
    if (s[i] === '\n') return -1;
    if (s.startsWith(delim, i) && s[i + delim.length] !== WJ) return i;
  }
  return -1;
}

/**
 * Trozos de un texto con marcado en línea:
 *   [{ t: 'text', v } | { t: 'b' | 'i', c: trozos } | { t: 'math', v: TeX }]
 * Deshace las marcas del texto del usuario (ver `lit`), de modo que `v` es ya el texto final.
 */
export function inlineTokens(text) {
  const s = String(text ?? '');
  const out = [];
  let buf = '';
  const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } };
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === WJ) { i++; continue; }
    if ((ch === '$' || ch === '[') && s[i + 1] === WJ) { buf += ch; i += 2; continue; }
    if (ch === '\u2217' && s[i + 1] === WJ) { buf += '*'; i += 2; continue; }
    if (ch === '$') {
      const dbl = s[i + 1] === '$';
      const open = dbl ? i + 2 : i + 1;
      const j = findClose(s, dbl ? '$$' : '$', open);
      // Como en Pandoc: una fórmula $…$ no empieza ni acaba en blanco (así "5 $ y 3 $" no lo es).
      if (j > open && (dbl || (!/\s/.test(s[open]) && !/\s/.test(s[j - 1])))) { flush(); out.push({ t: 'math', v: s.slice(open, j).trim() }); i = j + (dbl ? 2 : 1); continue; }
    } else if (ch === '[' && s[i + 1] === '[') {
      const j = s.indexOf(']]', i + 2);
      if (j > i + 2) { const inner = s.slice(i + 2, j); const k = inner.indexOf('|'); buf += k >= 0 ? inner.slice(k + 1) : inner.replace(/_/g, ' '); i = j + 2; continue; }
    } else if (ch === '*' && s[i + 1] === '*') {
      const j = findClose(s, '**', i + 2);
      if (j > i + 2) { flush(); out.push({ t: 'b', c: inlineTokens(s.slice(i + 2, j)) }); i = j + 2; continue; }
    } else if (ch === '*' && i + 1 < s.length && !/\s/.test(s[i + 1])) {
      const j = findClose(s, '*', i + 1);
      if (j > i + 1 && !/\s/.test(s[j - 1])) { flush(); out.push({ t: 'i', c: inlineTokens(s.slice(i + 1, j)) }); i = j + 1; continue; }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

const TEX_PLAIN = {
  phi: 'ϕ', varphi: 'φ', theta: 'θ', kappa: 'κ', sigma: 'σ', omega: 'ω', alpha: 'α', beta: 'β', gamma: 'γ', lambda: 'λ', nu: 'ν', mu: 'μ', tau: 'τ',
  rho: 'ρ', pi: 'π', xi: 'ξ', varepsilon: 'ε', epsilon: 'ϵ', lt: '<', gt: '>', le: '≤', ge: '≥', sim: '∼', cdot: '·', times: '×', infty: '∞',
  dots: '…', ldots: '…', lvert: '|', rvert: '|', quad: ' ', qquad: ' ', left: '', right: '',
};

/** Aproximación en texto llano de una fórmula corta (símbolos y expresiones sencillas). */
function texToText(tex) {
  return str(tex)
    .replace(/\\(?:text|operatorname|mathrm|mathbf|mathcal|mathbb)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\bar\s*\{?\s*\\?([a-zA-Z]+)\s*\}?/g, (_, name) => `${TEX_PLAIN[name] ?? name}\u0304`)
    .replace(/\\[td]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/\\([a-zA-Z]+)\s?/g, (_, name) => TEX_PLAIN[name] ?? name)
    .replace(/\^\{?2\}?/g, '²')
    .replace(/[{}]/g, '')
    .replace(/-/g, '−')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Texto llano de un texto con marcado: sin negritas ni cursivas, con las fórmulas en Unicode. */
function plainOf(text) {
  const walk = (toks) => toks.map((k) => (k.t === 'text' ? k.v : k.t === 'math' ? texToText(k.v) : walk(k.c))).join('');
  return walk(inlineTokens(str(text))).replace(/\s+/g, ' ').trim();
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Markdown
// ═════════════════════════════════════════════════════════════════════════════════════

function mdEscape(text, cell) {
  let s = String(text ?? '').replace(/\s*\n\s*/g, ' ');
  s = s.replace(/&/g, '&amp;').replace(/[\\`*_[\]<>~$#]/g, '\\$&');
  if (cell) s = s.replace(/\|/g, '\\|');
  return s;
}

function mdInline(text) {
  const walk = (toks) => toks.map((k) => {
    if (k.t === 'text') return mdEscape(k.v, false);
    if (k.t === 'math') return `$${k.v}$`;
    const inner = walk(k.c);
    return k.t === 'b' ? `**${inner}**` : `*${inner}*`;
  }).join('');
  // Un párrafo que empiece como una lista o una cita no debe convertirse en una.
  return walk(inlineTokens(text)).replace(/^(\s*)([-+])(\s)/, '$1\\$2$3').replace(/^(\s*\d+)([.)])(\s)/, '$1\\$2$3');
}

function mdBlock(b, counters) {
  switch (b.type) {
    case 'heading': return `${'#'.repeat(b.level)} ${mdEscape(b.text)}`;
    case 'p': return mdInline(b.text);
    case 'list': return b.items.map((it) => `- ${mdInline(it)}`).join('\n');
    case 'kv': return b.items.map(([k, v]) => `- **${mdEscape(k)}:** ${mdEscape(v)}`).join('\n');
    case 'table': {
      const lines = [];
      if (b.caption) { counters.table++; lines.push(`**Tabla ${counters.table}.** ${mdEscape(b.caption)}`, ''); }
      lines.push(`| ${b.columns.map((c) => mdEscape(c.label, true) || ' ').join(' | ')} |`);
      lines.push(`| ${b.columns.map((c) => (c.align === 'right' ? '---:' : ':---')).join(' | ')} |`);
      for (const r of b.rows) lines.push(`| ${r.map((c) => mdEscape(c, true) || ' ').join(' | ')} |`);
      return lines.join('\n');
    }
    case 'math': return `$$\n${b.tex}\n$$`;
    case 'note': return `> **${b.tone === 'warn' ? 'Aviso' : 'Nota'}.** ${mdInline(b.text)}`;
    case 'figure': counters.figure++; return `*Figura ${counters.figure}. ${mdEscape(b.caption)} (La imagen se incluye en la versión HTML del informe.)*`;
    default: return '';
  }
}

/** Vuelca el modelo a Markdown (GitHub Flavored Markdown). */
export function renderMarkdown(model) {
  const m = obj(model);
  const sections = arr(m.sections);
  const counters = { table: 0, figure: 0 };
  const out = [];
  out.push(`# ${mdEscape(str(m.title) || 'Informe metodológico')}`);
  if (str(m.subtitle)) out.push(`*${mdEscape(m.subtitle)}*`);
  const head = [];
  if (str(obj(m.project).name)) head.push(`- **Proyecto:** ${mdEscape(m.project.name)}`);
  if (str(obj(m.project).description)) head.push(`- **Descripción:** ${mdEscape(m.project.description)}`);
  if (str(m.generatedAtLabel)) head.push(`- **Fecha del informe:** ${mdEscape(m.generatedAtLabel)}`);
  if (str(obj(m.request).label)) head.push(`- **Petición:** ${mdEscape(m.request.label)}`);
  if (head.length) out.push(head.join('\n'));
  out.push('## Índice');
  out.push(sections.map((s) => `${int(s.number)}. ${mdEscape(s.title)}`).join('\n'));
  for (const s of sections) {
    out.push(`## ${int(s.number)}. ${mdEscape(s.title)}`);
    for (const b of arr(s.blocks)) {
      const txt = mdBlock(b, counters);
      if (txt) out.push(txt);
    }
  }
  out.push('---');
  out.push('*Documento generado automáticamente por Laboratorio de trayectorias a partir de los datos, las calibraciones y las decisiones registradas en el proyecto.*');
  return `${out.join('\n\n')}\n`;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// HTML
// ═════════════════════════════════════════════════════════════════════════════════════

const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => HTML_ESC[c]);

function mathHtml(tex, block, mathToHtml) {
  let out = null;
  if (typeof mathToHtml === 'function') {
    try { out = mathToHtml(tex, block); } catch { out = null; }
  }
  if (typeof out === 'string' && out.trim()) {
    // En un documento HTML el espacio de nombres de MathML es implícito: se quita para que
    // el archivo no contenga ninguna URL.
    return out.replace(/\s+xmlns(?::[\w-]+)?=(?:"[^"]*"|'[^']*')/g, '');
  }
  return `<code class="tex">${esc(tex)}</code>`;
}

function htmlInline(text, mathToHtml) {
  const walk = (toks) => toks.map((k) => {
    if (k.t === 'text') return esc(k.v);
    if (k.t === 'math') return mathHtml(k.v, false, mathToHtml);
    return k.t === 'b' ? `<strong>${walk(k.c)}</strong>` : `<em>${walk(k.c)}</em>`;
  }).join('');
  return walk(inlineTokens(text));
}

const CSS = `
@page { size: A4; margin: 22mm 20mm 24mm 20mm; @bottom-center { content: counter(page); font-family: "Helvetica Neue", Arial, sans-serif; font-size: 8.5pt; color: #6b6b6b; } }
:root { --ink: #1c1c1c; --ink-2: #4a4a4a; --ink-3: #6b6b6b; --rule: #9a9a9a; --rule-soft: #dcdcdc; --accent: #1f3a5f; --note-bg: #f4f6f8; --warn: #8a5a00; --warn-bg: #fbf6ea;
  --serif: "IBM Plex Serif", "Source Serif 4", "Source Serif Pro", Charter, "Bitstream Charter", Cambria, Georgia, "Times New Roman", serif;
  --sans: "IBM Plex Sans", "Source Sans 3", "Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif;
  --mono: "IBM Plex Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; }
* { box-sizing: border-box; }
html { font-size: 11pt; -webkit-text-size-adjust: 100%; }
body { margin: 0; background: #e9e7e2; color: var(--ink); font-family: var(--serif); line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.report { background: #fff; max-width: 210mm; margin: 10mm auto; padding: 22mm 20mm 24mm; box-shadow: 0 1px 5px rgba(0, 0, 0, .18); }
.cover { border-bottom: 1.2pt solid var(--ink); padding-bottom: 6mm; margin-bottom: 8mm; }
.kicker { font-family: var(--sans); font-size: 8.5pt; letter-spacing: .12em; text-transform: uppercase; color: var(--ink-3); margin: 0 0 5mm; }
h1 { font-family: var(--serif); font-weight: 600; font-size: 24pt; line-height: 1.15; margin: 0 0 2mm; letter-spacing: -.005em; }
.subtitle { font-size: 13pt; font-style: italic; color: var(--ink-2); margin: 0 0 7mm; }
.meta { display: grid; grid-template-columns: max-content 1fr; gap: 1.2mm 6mm; margin: 0; font-size: 10pt; }
.meta dt { font-family: var(--sans); font-size: 8pt; letter-spacing: .08em; text-transform: uppercase; color: var(--ink-3); padding-top: .25em; }
.meta dd { margin: 0; }
.toc { margin: 0 0 10mm; padding-bottom: 6mm; border-bottom: .5pt solid var(--rule-soft); break-inside: avoid; }
.toc h2 { font-family: var(--sans); font-size: 8.5pt; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; color: var(--ink-3); margin: 0 0 3mm; border: 0; padding: 0; }
.toc ol { list-style: none; margin: 0; padding: 0; }
.toc > ol { columns: 2; column-gap: 12mm; }
.toc > ol > li { margin: 0 0 1.6mm; font-size: 10.5pt; break-inside: avoid; page-break-inside: avoid; }
.toc ol ol { margin: .8mm 0 1.5mm 9mm; font-size: 9.5pt; color: var(--ink-2); }
.toc ol ol li { margin-bottom: .5mm; }
.toc a { color: inherit; text-decoration: none; }
.toc a:hover { text-decoration: underline; }
.toc .n { display: inline-block; min-width: 7mm; font-family: var(--sans); font-size: 9pt; color: var(--ink-3); font-variant-numeric: tabular-nums; }
section { margin: 0 0 9mm; }
h2 { font-family: var(--serif); font-weight: 600; font-size: 15.5pt; line-height: 1.2; margin: 10mm 0 4mm; padding-bottom: 1.6mm; border-bottom: .6pt solid var(--rule); break-after: avoid; page-break-after: avoid; }
h2 .n { font-family: var(--sans); font-weight: 500; font-size: 12pt; color: var(--accent); margin-right: 3mm; font-variant-numeric: tabular-nums; }
h3 { font-family: var(--serif); font-weight: 600; font-size: 12.5pt; line-height: 1.25; margin: 7mm 0 2.5mm; break-after: avoid; page-break-after: avoid; }
h4 { font-family: var(--sans); font-weight: 600; font-size: 8.5pt; letter-spacing: .1em; text-transform: uppercase; color: var(--accent); margin: 6mm 0 2mm; break-after: avoid; page-break-after: avoid; }
p { margin: 0 0 2.6mm; text-align: left; hyphens: manual; orphans: 3; widows: 3; }
ul { margin: 0 0 3mm; padding-left: 5.5mm; }
li { margin-bottom: 1mm; }
strong { font-weight: 600; }
.kv { display: grid; grid-template-columns: minmax(38mm, 32%) 1fr; gap: 0; margin: 2mm 0 4.5mm; border-top: .6pt solid var(--rule); border-bottom: .6pt solid var(--rule); font-size: 10pt; }
.kv > div { display: contents; }
.kv dt, .kv dd { margin: 0; padding: 1.3mm 0; border-bottom: .3pt solid var(--rule-soft); }
.kv > div:last-child dt, .kv > div:last-child dd { border-bottom: 0; }
.kv dt { font-family: var(--sans); font-size: 8.8pt; color: var(--ink-2); padding-right: 5mm; padding-top: 1.55mm; }
.table-wrap { margin: 3mm 0 5.5mm; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; font-family: var(--sans); font-size: 8.6pt; line-height: 1.35; font-variant-numeric: tabular-nums; }
caption { caption-side: top; text-align: left; font-family: var(--sans); font-size: 8.6pt; color: var(--ink-2); padding: 0 0 1.6mm; break-after: avoid; page-break-after: avoid; }
caption strong { color: var(--ink); }
thead { display: table-header-group; }
th { text-align: left; font-weight: 600; vertical-align: bottom; padding: 1.4mm 2mm 1.2mm 0; border-top: .9pt solid var(--ink); border-bottom: .5pt solid var(--ink); }
td { vertical-align: top; padding: 1.2mm 2mm 1.2mm 0; border-bottom: .3pt solid var(--rule-soft); }
tbody tr:last-child td { border-bottom: .9pt solid var(--ink); }
th:last-child, td:last-child { padding-right: 0; }
th.r, td.r { text-align: right; white-space: nowrap; }
td.nw, table.compact caption.nw { white-space: nowrap; }
table.compact { width: auto; min-width: 45%; }
table.compact th, table.compact td { padding-right: 6mm; }
table.compact th:last-child, table.compact td:last-child { padding-right: 0; }
tr { break-inside: avoid; page-break-inside: avoid; }
thead tr { break-after: avoid; page-break-after: avoid; }
tbody tr:first-child { break-before: avoid; page-break-before: avoid; }
.math-block { margin: 3mm 0 3.5mm 8mm; overflow-x: auto; overflow-y: hidden; break-inside: avoid; }
math { font-family: "STIX Two Math", "Cambria Math", "Latin Modern Math", "Libertinus Math", "DejaVu Math TeX Gyre", "Noto Sans Math", "Times New Roman", "DejaVu Serif", serif; font-size: 1.06em; }
.math-block math { font-size: 1.12em; }
/* Sistemas de ecuaciones alineados en el signo igual (los navegadores no siempre aplican columnalign). */
.math-block mtd { text-align: left; padding: .38em 0; }
.math-block mtr > mtd:first-child { text-align: right; }
code.tex { font-family: var(--mono); font-size: .86em; background: #f3f3f1; padding: .05em .3em; border-radius: 2px; white-space: pre-wrap; overflow-wrap: anywhere; }
.math-block code.tex { display: block; padding: 2mm 3mm; }
.note { margin: 3mm 0 4.5mm; padding: 2.4mm 4mm; border-left: 2.2pt solid var(--accent); background: var(--note-bg); font-size: 10pt; break-inside: avoid; }
.note p { margin: 0; }
.note.warn { border-left-color: var(--warn); background: var(--warn-bg); }
.note .tag { font-family: var(--sans); font-size: 8pt; font-weight: 600; letter-spacing: .1em; text-transform: uppercase; color: var(--accent); margin-right: 2mm; }
.note.warn .tag { color: var(--warn); }
figure { margin: 5mm 0 6mm; break-inside: avoid; page-break-inside: avoid; }
figure img { display: block; max-width: 100%; height: auto; border: .4pt solid var(--rule-soft); }
figcaption { font-family: var(--sans); font-size: 8.6pt; color: var(--ink-2); margin-top: 1.8mm; }
figcaption strong { color: var(--ink); }
.colophon { margin-top: 12mm; padding-top: 3mm; border-top: .6pt solid var(--rule); font-family: var(--sans); font-size: 8pt; color: var(--ink-3); }
@media screen and (max-width: 800px) { .report { margin: 0; padding: 8mm 5mm; box-shadow: none; } .kv { grid-template-columns: 1fr; } .kv dt { border-bottom: 0; padding-bottom: 0; } .toc > ol { columns: 1; } }
@media print { body { background: #fff; } .report { margin: 0; padding: 0; max-width: none; box-shadow: none; } .toc a:hover { text-decoration: none; } .table-wrap, .math-block { overflow: visible; } }
`.trim();

/**
 * Vuelca el modelo a un documento HTML autónomo (sin recursos externos).
 * @param {object} model ReportModel
 * @param {{ figures?: { [id]: string }, mathToHtml?: (tex: string, block: boolean) => string | null }} opts
 *   figures: imágenes como URL `data:`; las figuras sin imagen se omiten.
 *   mathToHtml: p. ej. KaTeX con salida MathML; si falta o devuelve null, se muestra el TeX.
 */
export function renderHtml(model, { figures = {}, mathToHtml = null } = {}) {
  const m = obj(model);
  const figs = obj(figures);
  const sections = arr(m.sections);
  const counters = { table: 0, figure: 0 };
  const inl = (t) => htmlInline(t, mathToHtml);
  const toc = [];
  const body = [];

  for (const s of sections) {
    const sid = `sec-${esc(str(s.id) || String(s.number))}`;
    const entry = { id: sid, number: s.number, title: s.title, children: [] };
    toc.push(entry);
    const parts = [`<section id="${sid}">`, `<h2><span class="n">${esc(int(s.number))}</span>${esc(s.title)}</h2>`];
    let hCount = 0;
    for (const b of arr(s.blocks)) {
      switch (b.type) {
        case 'heading':
          if (b.level === 3) {
            hCount++;
            const hid = `${sid}-${hCount}`;
            entry.children.push({ id: hid, title: b.text });
            parts.push(`<h3 id="${hid}">${esc(b.text)}</h3>`);
          } else {
            parts.push(`<h4>${esc(b.text)}</h4>`);
          }
          break;
        case 'p': parts.push(`<p>${inl(b.text)}</p>`); break;
        case 'list': parts.push(`<ul>${b.items.map((it) => `<li>${inl(it)}</li>`).join('')}</ul>`); break;
        case 'kv': parts.push(`<dl class="kv">${b.items.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`); break;
        case 'table': {
          let cap0 = '';
          if (b.caption) { counters.table++; cap0 = `<caption${b.caption.length <= 90 ? ' class="nw"' : ''}><strong>Tabla ${counters.table}.</strong> ${esc(b.caption)}</caption>`; }
          // Las columnas de texto corto (fechas, símbolos, veredictos) no se parten en varias líneas.
          const short = b.columns.map((c, i) => c.align !== 'right' && b.rows.every((r) => String(r[i] ?? '').length <= 20));
          const cls = (c, i) => (c.align === 'right' ? ' class="r"' : short[i] ? ' class="nw"' : '');
          const head = `<thead><tr>${b.columns.map((c, i) => `<th scope="col"${cls(c, i)}>${esc(c.label)}</th>`).join('')}</tr></thead>`;
          const rows = b.rows.map((r) => `<tr>${r.map((c, i) => `<td${cls(b.columns[i], i)}>${esc(c)}</td>`).join('')}</tr>`).join('');
          // Una tabla solo de cifras (una matriz, por ejemplo) no se estira a todo el ancho.
          const compact = b.columns.length <= 8 && b.columns.slice(1).every((c) => c.align === 'right') && short[0];
          parts.push(`<div class="table-wrap"><table${compact ? ' class="compact"' : ''}>${cap0}${head}<tbody>${rows}</tbody></table></div>`);
          break;
        }
        case 'math': parts.push(`<div class="math-block">${mathHtml(b.tex, true, mathToHtml)}</div>`); break;
        case 'note': parts.push(`<aside class="note ${b.tone === 'warn' ? 'warn' : 'info'}"><p><span class="tag">${b.tone === 'warn' ? 'Aviso' : 'Nota'}</span>${inl(b.text)}</p></aside>`); break;
        case 'figure': {
          const src = figs[b.id];
          if (typeof src === 'string' && /^data:image\/[a-z0-9.+-]+[;,]/i.test(src)) {
            counters.figure++;
            parts.push(`<figure><img src="${esc(src)}" alt="${esc(b.caption)}"><figcaption><strong>Figura ${counters.figure}.</strong> ${esc(b.caption)}</figcaption></figure>`);
          }
          break;
        }
        default: break;
      }
    }
    parts.push('</section>');
    body.push(parts.join('\n'));
  }

  const projectName = str(obj(m.project).name);
  const title = str(m.title) || 'Informe metodológico';
  const meta = [];
  if (projectName) meta.push(['Proyecto', projectName]);
  if (str(m.generatedAtLabel)) meta.push(['Fecha', m.generatedAtLabel]);
  if (str(obj(m.request).label)) meta.push(['Petición', m.request.label]);
  const tocHtml = toc.map((e) => `<li><a href="#${e.id}"><span class="n">${esc(int(e.number))}</span>${esc(e.title)}</a>${e.children.length
    ? `<ol>${e.children.map((c) => `<li><a href="#${c.id}">${esc(c.title)}</a></li>`).join('')}</ol>` : ''}</li>`).join('\n');

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Laboratorio de trayectorias">
<title>${esc(projectName ? `${title} · ${projectName}` : title)}</title>
<style>
${CSS}
</style>
</head>
<body>
<article class="report">
<header class="cover">
<p class="kicker">Laboratorio de trayectorias</p>
<h1>${esc(title)}</h1>
${str(m.subtitle) ? `<p class="subtitle">${esc(m.subtitle)}</p>` : ''}
<dl class="meta">${meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
</header>
<nav class="toc" aria-label="Índice">
<h2>Índice</h2>
<ol>
${tocHtml}
</ol>
</nav>
${body.join('\n')}
<footer class="colophon">Documento generado automáticamente por Laboratorio de trayectorias a partir de los datos, las calibraciones y las decisiones registradas en el proyecto.</footer>
</article>
</body>
</html>
`;
}
