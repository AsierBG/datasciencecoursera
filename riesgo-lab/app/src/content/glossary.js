// Glosario del Laboratorio de trayectorias.
//
// Formato de los textos largos ("texto enriquecido", ver markup.js): párrafos separados
// por una línea en blanco; **negrita**, *cursiva*; listas con líneas que empiezan por
// "- "; matemáticas $…$ (en línea) y $$…$$ (destacadas) en TeX compatible con KaTeX;
// enlaces al glosario [[id]] o [[id|texto visible]]. Nada más.
//
// Campos de cada término:
//   term     nombre visible                              (texto llano)
//   aka      otros nombres y término en inglés           (lista de textos llanos, opcional)
//   short    una frase ≤ 200 caracteres, sirve de tooltip (texto llano, sin marcas)
//   body     1–4 párrafos en texto enriquecido
//   formula  TeX sin delimitadores, se pinta destacada   (opcional)
//   seeAlso  ids de otros términos
//   group    clave de GROUP_LABELS

import { deep, tx } from './markup.js';

export const GROUP_ORDER = ['basicos', 'series', 'modelos', 'volatilidad', 'dependencia', 'simulacion', 'validacion', 'mercados', 'entregables'];

export const GROUP_LABELS = {
  basicos: 'Estadística básica',
  series: 'Series temporales',
  modelos: 'Modelos y calibración',
  volatilidad: 'Volatilidad',
  dependencia: 'Dependencia entre variables',
  simulacion: 'Simulación',
  validacion: 'Contrastes y validación',
  mercados: 'Mercados de energía',
  entregables: 'Entregables',
};

const BASICOS = {
  variable_aleatoria: {
    term: 'Variable aleatoria',
    short: 'Una magnitud cuyo valor futuro no conoces, pero de la que sí puedes decir qué valores son posibles y con qué probabilidad.',
    body: tx`
      Una variable aleatoria es una cantidad cuyo valor todavía no se conoce: el precio medio del gas el mes que viene, el precio de la electricidad mañana a las 20:00, la cotización de un futuro dentro de 90 días. No sabes qué valor tomará, pero sí puedes describir cuáles son posibles y cuáles más probables. Esa descripción es su [[distribucion|distribución]].

      Todo el laboratorio trabaja con esta idea. No intenta acertar el precio de mañana. Caracteriza la incertidumbre de cada variable con un [[proceso_estocastico|proceso estocástico]] y la convierte en [[trayectoria|trayectorias]]: muchos futuros posibles, cada uno con su valor en cada [[paso]].
    `,
    seeAlso: ['distribucion', 'proceso_estocastico', 'trayectoria'],
    group: 'basicos',
  },

  distribucion: {
    term: 'Distribución de probabilidad',
    aka: ['distribución', 'ley de probabilidad'],
    short: 'La descripción completa de la incertidumbre de una variable: qué valores puede tomar y con qué probabilidad.',
    body: tx`
      La distribución dice cuánta probabilidad hay en cada tramo de valores. Se dibuja como un histograma o una curva de densidad: donde la curva es alta, los valores son frecuentes; las colas son los valores extremos y raros.

      Se resume con unos pocos números: dónde está el centro ([[media]], [[mediana]]), cuánto se dispersa ([[desviacion_tipica|desviación típica]]), si es simétrica ([[asimetria|asimetría]]) y cuánto pesan los extremos ([[curtosis]]). Para describir los extremos, lo más directo son los [[percentil|percentiles]] de las colas.

      En la pantalla Trayectorias, la «distribución en un paso» es exactamente esto: el histograma de los valores que toma una variable en una fecha concreta a lo largo de todas las [[trayectoria|trayectorias]] simuladas.
    `,
    seeAlso: ['variable_aleatoria', 'percentil', 'distribucion_normal', 'colas_gruesas'],
    group: 'basicos',
  },

  media: {
    term: 'Media',
    aka: ['valor esperado', 'esperanza', 'promedio'],
    short: 'El promedio de todos los valores posibles ponderados por su probabilidad. Los valores extremos tiran de ella.',
    body: tx`
      La media es el centro de gravedad de la distribución. En una simulación se estima con el promedio de los resultados de todas las trayectorias.

      Es la medida correcta cuando sumas o repites muchas veces: el coste esperado de un año de compras al precio de mercado. Pero es sensible a los extremos. En una distribución con cola larga hacia arriba, como un precio simulado en logaritmos o un spot eléctrico con picos, la media queda por encima de la [[mediana]]: unos pocos escenarios muy altos tiran de ella.

      La media de las trayectorias es una estimación y tiene su propio error, el [[error_monte_carlo|error de Monte Carlo]], que disminuye al pedir más trayectorias.
    `,
    formula: String.raw`\bar x = \frac{1}{N}\sum_{i=1}^{N} x_i`,
    seeAlso: ['mediana', 'correccion_convexidad', 'error_monte_carlo'],
    group: 'basicos',
  },

  mediana: {
    term: 'Mediana',
    aka: ['percentil 50', 'P50'],
    short: 'El valor que deja la mitad de los escenarios por debajo y la mitad por encima. No le afectan los extremos.',
    body: tx`
      La mediana es el [[percentil]] 50: hay la misma probabilidad de quedar por encima que por debajo. Es el «escenario típico».

      A diferencia de la [[media]], no se mueve aunque los extremos se hagan más extremos. Por eso, en distribuciones asimétricas, media y mediana cuentan cosas distintas. Si el precio simulado del gas a un año tiene mediana 30 €/MWh y media 34 €/MWh, lo más habitual es ver precios cerca de 30, pero el promedio de todos los escenarios es 34 porque algunos son muy altos.

      Cuando un modelo trabaja en logaritmos, la [[senda_central|senda central]] que fijas es por defecto la mediana de las trayectorias, no su media. La diferencia es la [[correccion_convexidad|corrección de convexidad]].
    `,
    seeAlso: ['media', 'percentil', 'correccion_convexidad', 'asimetria'],
    group: 'basicos',
  },

  desviacion_tipica: {
    term: 'Desviación típica',
    aka: ['desviación estándar', 'sigma'],
    short: 'La dispersión habitual alrededor de la media, en las mismas unidades que la variable. Es la raíz cuadrada de la varianza.',
    body: tx`
      La desviación típica mide cuánto se alejan los valores de su media, en promedio cuadrático. Tiene las unidades de la variable: si un precio se mide en €/MWh, su desviación típica también.

      Con una [[distribucion_normal|distribución normal]], el 68 % de los valores cae a menos de una desviación típica de la media, y el 95 % a menos de dos. Con [[colas_gruesas|colas gruesas]] esa regla falla justo donde importa: los extremos son más frecuentes de lo que dice. Por eso la app resume las trayectorias con [[percentil|percentiles]] y no con «media más o menos dos desviaciones típicas».

      Cuando se calcula sobre los [[rendimiento_log|rendimientos]] de un precio se llama [[volatilidad]].
    `,
    formula: String.raw`s = \sqrt{\frac{1}{N-1}\sum_{i=1}^{N}(x_i-\bar x)^2}`,
    seeAlso: ['varianza', 'volatilidad', 'colas_gruesas'],
    group: 'basicos',
  },

  varianza: {
    term: 'Varianza',
    short: 'La media de las desviaciones al cuadrado respecto a la media. Es el cuadrado de la desviación típica.',
    body: tx`
      La varianza es la [[desviacion_tipica|desviación típica]] al cuadrado. Sus unidades son incómodas (euros al cuadrado), así que para leer resultados se usa la desviación típica. Pero para calcular es la magnitud natural, porque las varianzas se suman.

      Si dos variables son independientes, la varianza de su suma es la suma de sus varianzas. Si están correlacionadas hay que añadir el término cruzado, y ahí entra la [[correlacion_pearson|correlación]]. Lo mismo ocurre en el tiempo: en un [[paseo_aleatorio|paseo aleatorio]] la varianza crece en proporción al número de pasos, y de ahí sale la [[raiz_tiempo|regla de la raíz del tiempo]]. Los modelos [[garch|GARCH]] describen cómo evoluciona la varianza, no la desviación típica, por esta misma razón.
    `,
    formula: String.raw`\operatorname{Var}(X+Y) = \operatorname{Var}(X) + \operatorname{Var}(Y) + 2\,\rho\,\sigma_X\,\sigma_Y`,
    seeAlso: ['desviacion_tipica', 'raiz_tiempo', 'correlacion_pearson'],
    group: 'basicos',
  },

  asimetria: {
    term: 'Asimetría',
    aka: ['skewness', 'sesgo'],
    short: 'Mide si una cola de la distribución es más larga que la otra. Positiva: cola larga hacia valores altos.',
    body: tx`
      Una distribución simétrica tiene asimetría cero. Si es positiva, la cola larga está a la derecha: la mayoría de los valores son moderados y unos pocos son muy altos. Si es negativa, la cola larga está a la izquierda.

      El precio spot de la electricidad en un sistema tenso tiene asimetría positiva por los picos de escasez. Con mucha fotovoltaica aparece también lo contrario: horas de precio cero o negativo que alargan la cola izquierda.

      En el modelo importa porque dos de las tres distribuciones de las [[innovacion|innovaciones]], la normal y la [[t_student|t de Student]], son simétricas. Si los [[residuo_estandarizado|residuos estandarizados]] conservan una asimetría clara, la recogen las innovaciones [[distribucion_empirica|empíricas]] o un componente de [[salto|saltos]] con tamaño medio distinto de cero.
    `,
    formula: String.raw`\text{asimetría} = \frac{\mathbb{E}\big[(X-\mu)^3\big]}{\sigma^3}`,
    seeAlso: ['curtosis', 'colas_gruesas', 'media', 'mediana', 'distribucion_empirica'],
    group: 'basicos',
  },

  curtosis: {
    term: 'Curtosis',
    aka: ['kurtosis', 'exceso de curtosis'],
    short: 'Mide el peso de los valores extremos. La normal vale 3; la app muestra el exceso sobre 3, así que 0 equivale a la normal.',
    body: tx`
      La curtosis es el cuarto momento estandarizado. Como eleva las desviaciones a la cuarta potencia, la dominan los valores extremos: mide cuánto pesan las colas, no lo «picuda» que es la distribución.

      La [[distribucion_normal|normal]] tiene curtosis 3. La app muestra siempre el **exceso de curtosis** (curtosis menos 3): cero significa colas como las de la normal y un valor positivo, [[colas_gruesas|colas gruesas]]. Los rendimientos diarios de gas o electricidad dan con frecuencia excesos de 3 a 10, y más si hay [[salto|saltos]].

      Es un estadístico muy ruidoso: un solo día extremo en la muestra lo cambia mucho. Tómalo como señal, no como medida precisa.
    `,
    formula: String.raw`\text{exceso de curtosis} = \frac{\mathbb{E}\big[(X-\mu)^4\big]}{\sigma^4} - 3`,
    seeAlso: ['colas_gruesas', 'asimetria', 't_student', 'jarque_bera'],
    group: 'basicos',
  },

  colas_gruesas: {
    term: 'Colas gruesas',
    aka: ['fat tails', 'colas pesadas', 'leptocurtosis'],
    short: 'Los movimientos extremos ocurren mucho más a menudo de lo que predice una distribución normal.',
    body: tx`
      Una distribución tiene colas gruesas cuando los valores muy alejados del centro son más probables que en una [[distribucion_normal|normal]] con la misma [[desviacion_tipica|desviación típica]].

      La diferencia es enorme en los extremos. Según la normal, un movimiento diario de más de 4 desviaciones típicas ocurre una vez cada 16.000 sesiones, unos 63 años. En los mercados de energía se ven varios en un solo año. Si simulas con una normal, los percentiles extremos de tus trayectorias (P1, P99) saldrán demasiado cerca del centro.

      Hay tres causas, y cada una tiene su remedio en el modelo:

      - La volatilidad cambia en el tiempo: mezclar días tranquilos y agitados ya produce colas gruesas. Remedio: [[garch|GARCH]] o [[ewma|EWMA]].
      - Los shocks en sí son extremos incluso descontada la volatilidad del momento. Remedio: innovaciones [[t_student|t de Student]] o [[distribucion_empirica|empíricas]].
      - Hay [[salto|saltos]] puntuales de otra naturaleza. Remedio: el componente de saltos.
    `,
    seeAlso: ['curtosis', 't_student', 'garch', 'salto', 'qq_plot'],
    group: 'basicos',
  },

  percentil: {
    term: 'Percentil',
    aka: ['cuantil', 'P5, P50, P95'],
    short: 'El valor que deja por debajo un porcentaje dado de los escenarios. El P5 deja el 5 % por debajo y el 95 % por encima.',
    body: tx`
      El percentil $p$ es el valor por debajo del cual queda el $p$ % de los resultados. El P50 es la [[mediana]]. El P5 y el P95 delimitan la [[intervalo_prediccion|horquilla]] central del 90 %.

      Percentil y cuantil son lo mismo con distinta escala: el cuantil 0,05 es el percentil 5.

      Los percentiles son la forma natural de leer una simulación. «En el 95 % de las trayectorias, el precio del gas dentro de 90 días supera los 24 €/MWh» es una afirmación sobre el P5. Se obtienen ordenando, en cada paso, los valores de todas las trayectorias. Los percentiles extremos (P1, P99) se apoyan en pocas trayectorias y necesitan más para ser estables ([[error_monte_carlo|error de Monte Carlo]]).
    `,
    seeAlso: ['mediana', 'intervalo_prediccion', 'abanico', 'error_monte_carlo'],
    group: 'basicos',
  },

  distribucion_normal: {
    term: 'Distribución normal',
    aka: ['gaussiana', 'campana de Gauss'],
    short: 'La campana simétrica definida por media y desviación típica. Referencia universal, pero con colas demasiado finas para los mercados.',
    body: tx`
      La normal queda descrita por dos números: [[media]] $\mu$ y [[desviacion_tipica|desviación típica]] $\sigma$. Es simétrica y sus colas caen muy deprisa: el 95 % de la probabilidad está a menos de 1,96 desviaciones típicas de la media y el 99,7 % a menos de 3.

      Es el punto de partida de casi todos los modelos porque la suma de muchos efectos pequeños e independientes tiende a ella. Pero los rendimientos de mercado tienen [[colas_gruesas|colas más gruesas]]. En la app, la normal es una de las tres opciones del bloque de [[innovacion|innovaciones]], y los diagnósticos ([[jarque_bera|Jarque-Bera]], [[qq_plot|gráfico QQ]]) te dicen si se queda corta.
    `,
    formula: String.raw`f(x) = \frac{1}{\sigma\sqrt{2\pi}}\exp\!\left(-\frac{(x-\mu)^2}{2\sigma^2}\right)`,
    seeAlso: ['colas_gruesas', 't_student', 'lognormal', 'jarque_bera'],
    group: 'basicos',
  },

  lognormal: {
    term: 'Distribución lognormal',
    short: 'La distribución de una variable cuyo logaritmo es normal. Siempre positiva y con cola larga hacia arriba.',
    body: tx`
      Si $\ln Y$ sigue una [[distribucion_normal|normal]] con media $\mu$ y desviación típica $\sigma$, entonces $Y$ es lognormal. Solo toma valores positivos y es asimétrica: puede multiplicarse por tres, pero no puede bajar más del 100 %.

      Es la distribución del precio en un [[gbm|movimiento browniano geométrico]] y, en general, la de cualquier modelo de la app con [[transformacion_log|transformación logarítmica]] e innovaciones normales.

      Su [[mediana]] es $e^{\mu}$ y su [[media]] es $e^{\mu+\sigma^2/2}$, siempre mayor. Cuanta más incertidumbre ($\sigma$), más se separan. Esa diferencia es la [[correccion_convexidad|corrección de convexidad]], y es la razón de que, al [[anclaje_curva|anclar a una curva]], tengas que decidir si la curva representa el escenario típico (mediana) o el promedio (media).
    `,
    formula: String.raw`\text{mediana} = e^{\mu}, \qquad \text{media} = e^{\mu + \sigma^2/2}`,
    seeAlso: ['transformacion_log', 'correccion_convexidad', 'gbm', 'mediana'],
    group: 'basicos',
  },

  t_student: {
    term: 't de Student',
    aka: ['distribución t', 'grados de libertad'],
    short: 'Distribución simétrica con colas más gruesas que la normal. Los grados de libertad regulan el grosor: cuantos menos, más extremos.',
    body: tx`
      La t de Student tiene forma de campana, como la normal, pero con más probabilidad en los extremos. Un parámetro, los grados de libertad $\nu$, regula cuánto: con $\nu$ grande (más de 30) es casi una normal; con $\nu$ entre 3 y 8 tiene [[colas_gruesas|colas gruesas]] de verdad.

      En la app se usa la versión **estandarizada**: reescalada para tener varianza 1, de modo que la [[volatilidad]] la sigue fijando $\sigma_t$ y $\nu$ solo decide la forma de las colas. Exige $\nu \gt 2$, porque por debajo la varianza es infinita. La [[curtosis]] solo es finita si $\nu \gt 4$, y su exceso vale $6/(\nu-4)$.

      Para hacerse una idea: con $\nu = 4$, un shock de más de 4 desviaciones típicas es unas 75 veces más probable que con la normal. Valores estimados de $\nu$ entre 3 y 6 son habituales en rendimientos diarios de energía.
    `,
    formula: String.raw`z = \sqrt{\frac{\nu-2}{\nu}}\;T_\nu, \qquad \operatorname{Var}(z) = 1 \quad (\nu \gt 2)`,
    seeAlso: ['colas_gruesas', 'curtosis', 'distribucion_normal', 'copula_t'],
    group: 'basicos',
  },

  distribucion_empirica: {
    term: 'Distribución empírica',
    aka: ['innovaciones empíricas', 'remuestreo de residuos'],
    short: 'La distribución que forman los propios datos observados, sin imponer una fórmula. Simular con ella es remuestrear el histórico.',
    body: tx`
      En lugar de suponer una forma (normal, t), usas directamente los valores observados: cada uno tiene la misma probabilidad de salir. Es un [[bootstrap]].

      En la app, elegir innovaciones «empíricas» significa que los shocks simulados se sortean entre los [[residuo_estandarizado|residuos estandarizados]] del propio ajuste. Reproduce la asimetría y las colas reales sin que tengas que elegir distribución. Es la base de la [[simulacion_historica|simulación histórica]] y de la [[fhs|simulación histórica filtrada]].

      Su límite es evidente: nunca genera un shock mayor que el peor de la muestra. Con pocos datos, las colas quedan mal representadas. Con menos de unos pocos cientos de observaciones es preferible una [[t_student|t de Student]].
    `,
    seeAlso: ['bootstrap', 'simulacion_historica', 'fhs', 'residuo_estandarizado'],
    group: 'basicos',
  },

  error_estandar: {
    term: 'Error estándar',
    aka: ['error típico', 'standard error'],
    short: 'La incertidumbre de una estimación: cuánto cambiaría el número si repitieras el cálculo con otra muestra del mismo tamaño.',
    body: tx`
      Todo lo que se estima con datos tiene error: una media, un parámetro del modelo, un percentil de la simulación. El error estándar es la [[desviacion_tipica|desviación típica]] de ese estimador.

      Sirve para saber cuántas cifras de un resultado son fiables. Una regla práctica: el valor verdadero está, con un 95 % de confianza, a menos de dos errores estándar de la estimación. Si el parámetro de reversión sale 0,96 con error estándar 0,03, no puedes distinguirlo de 1: los datos no bastan para afirmar que la serie revierte.

      En la app hay dos tipos. Los de los **parámetros** calibrados dependen del tamaño de tu histórico y solo se reducen con más datos. Los de los **resultados de la simulación** son el [[error_monte_carlo|error de Monte Carlo]] y se reducen pidiendo más trayectorias.
    `,
    formula: String.raw`\text{EE}(\bar x) = \frac{s}{\sqrt{N}}`,
    seeAlso: ['intervalo_confianza', 'error_monte_carlo', 'incertidumbre_parametros'],
    group: 'basicos',
  },

  intervalo_confianza: {
    term: 'Intervalo de confianza',
    short: 'El rango de valores de un parámetro compatibles con los datos. Mide la precisión de una estimación, no la dispersión de la variable.',
    body: tx`
      Un intervalo de confianza al 95 % es, aproximadamente, la estimación más y menos dos [[error_estandar|errores estándar]]. Su interpretación rigurosa: si repitieras el procedimiento con muchas muestras, el 95 % de los intervalos así construidos contendría el valor verdadero.

      No lo confundas con el [[intervalo_prediccion|intervalo de predicción]]. El de confianza habla de un **parámetro** o de una estimación («la volatilidad anual está entre 38 % y 46 %») y se estrecha con más datos. El de predicción habla del **valor futuro de la variable** («el precio estará entre 22 y 41 €/MWh») y no se estrecha por tener más datos: refleja la incertidumbre propia del mercado.
    `,
    formula: String.raw`\hat\theta \pm 1{,}96\cdot \text{EE}(\hat\theta)`,
    seeAlso: ['error_estandar', 'intervalo_prediccion', 'incertidumbre_parametros'],
    group: 'basicos',
  },

  contraste_hipotesis: {
    term: 'Contraste de hipótesis',
    aka: ['test estadístico', 'prueba de hipótesis'],
    short: 'Procedimiento para decidir si los datos son compatibles con una afirmación de partida, la hipótesis nula.',
    body: tx`
      Un contraste responde a una pregunta de sí o no sobre los datos. Funciona en cuatro pasos: fijas una [[hipotesis_nula|hipótesis nula]], calculas un estadístico que mide cuánto se alejan los datos de ella, obtienes el [[p_valor|p-valor]] y lo comparas con el [[nivel_significacion|nivel de significación]].

      El resultado es asimétrico. **Rechazar** la nula es una conclusión fuerte: los datos serían muy raros si fuera cierta. **No rechazarla** es una conclusión débil: no has encontrado pruebas en contra, quizá porque no las hay o quizá porque tienes pocos datos. No rechazar no demuestra que la nula sea cierta.

      En la app, cada contraste del diagnóstico responde a una pregunta que alimenta una decisión del modelo. Lee siempre qué afirma la nula de cada uno: en el [[adf|ADF]] la nula es «no estacionaria» y en el [[kpss|KPSS]] es justo la contraria.
    `,
    seeAlso: ['hipotesis_nula', 'p_valor', 'nivel_significacion'],
    group: 'basicos',
  },

  hipotesis_nula: {
    term: 'Hipótesis nula',
    aka: ['H0'],
    short: 'La afirmación de partida que un contraste pone a prueba. Se mantiene salvo que los datos la contradigan con claridad.',
    body: tx`
      La hipótesis nula, $H_0$, es la afirmación que el [[contraste_hipotesis|contraste]] da por buena mientras los datos no digan lo contrario. Suele ser la versión «no hay efecto»: no hay [[autocorrelacion|autocorrelación]], no hay [[arch|efectos ARCH]], la distribución es [[distribucion_normal|normal]].

      Es como la presunción de inocencia. Rechazarla exige pruebas; no rechazarla no la demuestra. Con una muestra pequeña casi ningún contraste rechaza nada, y eso no significa que todo esté bien: significa que los datos no alcanzan para verlo.

      Por eso en cada contraste de la app encontrarás escrito qué afirma su $H_0$ y qué implica rechazarla o mantenerla.
    `,
    seeAlso: ['contraste_hipotesis', 'p_valor', 'nivel_significacion'],
    group: 'basicos',
  },

  p_valor: {
    term: 'p-valor',
    aka: ['valor p', 'p-value'],
    short: 'La probabilidad de ver datos tan extremos como los observados si la hipótesis nula fuera cierta. Pequeño: evidencia contra la nula.',
    body: tx`
      El p-valor mide lo sorprendentes que son tus datos bajo la [[hipotesis_nula|hipótesis nula]]. Un p-valor de 0,01 dice: si la nula fuera cierta, solo una de cada cien muestras daría un resultado tan extremo como el tuyo. Es razonable dudar de la nula.

      La regla habitual es rechazar la nula cuando el p-valor es menor que 0,05, el [[nivel_significacion|nivel de significación]].

      Dos errores frecuentes. El p-valor **no** es la probabilidad de que la nula sea cierta. Y tampoco mide el tamaño del efecto: con miles de datos horarios, una autocorrelación minúscula e irrelevante puede dar un p-valor de 0,0001. Mira siempre también la magnitud, no solo si «sale significativo».
    `,
    seeAlso: ['contraste_hipotesis', 'hipotesis_nula', 'nivel_significacion'],
    group: 'basicos',
  },

  nivel_significacion: {
    term: 'Nivel de significación',
    aka: ['alfa', 'α'],
    short: 'El umbral de p-valor por debajo del cual se rechaza la hipótesis nula. La app usa el 5 %.',
    body: tx`
      El nivel de significación $\alpha$ es el riesgo que aceptas de rechazar una [[hipotesis_nula|hipótesis nula]] que en realidad es cierta. Con $\alpha = 0{,}05$, uno de cada veinte contrastes sobre una nula verdadera dará una falsa alarma.

      La app usa el 5 % en todos los contrastes. Es una convención, no una frontera natural: un [[p_valor|p-valor]] de 0,04 y otro de 0,06 cuentan prácticamente lo mismo. Cuando un resultado cae cerca del umbral, trátalo como dudoso y apóyate en el resto de indicios.

      Como el diagnóstico ejecuta muchos contrastes a la vez, es normal que alguno «rechace» por puro azar. Busca patrones coherentes entre varios, no un p-valor aislado.

      No lo confundas con el nivel de una [[intervalo_prediccion|horquilla de predicción]] (el 90 % de la banda P5–P95), que se refiere a la distribución simulada y no a un contraste.
    `,
    seeAlso: ['p_valor', 'contraste_hipotesis', 'hipotesis_nula'],
    group: 'basicos',
  },
};

const SERIES = {
  proceso_estocastico: {
    term: 'Proceso estocástico',
    aka: ['proceso aleatorio'],
    short: 'Una variable aleatoria que evoluciona en el tiempo: la regla que genera las posibles trayectorias futuras de un precio.',
    body: tx`
      Un proceso estocástico describe cómo cambia una [[variable_aleatoria|variable aleatoria]] paso a paso: de dónde parte, hacia dónde tiende y cuánto ruido se añade en cada paso. Dado el presente, no produce un futuro sino un abanico de [[trayectoria|trayectorias]] posibles.

      El histórico que cargas es una sola trayectoria: la que ocurrió. Modelizar consiste en encontrar un proceso del que esa trayectoria sea una realización creíble, para después generar miles de futuros alternativos con las mismas propiedades.

      En la app, el proceso de cada variable se construye por bloques (la [[familia_dinamica|familia dinámica]]): transformación, estacionalidad, media, volatilidad e innovaciones, con saltos opcionales y una [[senda_central|senda central]] que decides tú.
    `,
    seeAlso: ['serie_temporal', 'familia_dinamica', 'trayectoria', 'monte_carlo'],
    group: 'series',
  },

  serie_temporal: {
    term: 'Serie temporal',
    aka: ['histórico', 'serie histórica'],
    short: 'Observaciones de una misma magnitud ordenadas en el tiempo y a intervalos regulares.',
    body: tx`
      Una serie temporal es una lista de valores con fecha: el precio diario del gas en MIBGAS, el precio horario del mercado diario, la cotización de cierre de un futuro.

      Lo que la distingue de una muestra cualquiera es que el orden importa. El valor de hoy se parece al de ayer, la agitación de esta semana anuncia la de la siguiente, hay patrones por hora y por mes. Los métodos de esta app existen para describir esa estructura: [[autocorrelacion|autocorrelación]], [[agrupamiento_volatilidad|agrupamiento de volatilidad]], [[estacionalidad]].

      Para trabajar con ella necesita una [[frecuencia]] regular, sin fechas duplicadas y con los huecos identificados. De eso se ocupa la pantalla Datos.
    `,
    seeAlso: ['frecuencia', 'proceso_estocastico', 'autocorrelacion'],
    group: 'series',
  },

  frecuencia: {
    term: 'Frecuencia',
    aka: ['periodicidad'],
    short: 'El intervalo entre dos observaciones consecutivas: cuartohoraria, horaria, diaria, laborable, semanal, mensual, trimestral o anual.',
    body: tx`
      La frecuencia es cada cuánto hay un dato. La app distingue ocho: cuartohoraria, horaria, diaria de siete días, diaria de días laborables, semanal, mensual, trimestral y anual. La distinción entre las dos diarias importa: el spot eléctrico o del gas tiene precio todos los días; un futuro solo cotiza de lunes a viernes.

      El proyecto tiene **una** frecuencia, y todas las variables se simulan en ella. Un [[paso]] de simulación es un intervalo de esa frecuencia. Los parámetros de los modelos se expresan por paso y la app los traduce a términos anuales con el número de periodos por año: 35.040 cuartos de hora, 8.760 horas, 365 días, 252 sesiones, 52 semanas, 12 meses.

      Una serie fina puede agregarse a una frecuencia más gruesa (de horaria a diaria, promediando): es el [[remuestreo|remuestreo]]. Lo contrario no es posible: no hay información para inventar el detalle horario de un dato mensual.
    `,
    seeAlso: ['granularidad', 'paso', 'remuestreo', 'volatilidad_anualizada'],
    group: 'series',
  },

  granularidad: {
    term: 'Granularidad',
    aka: ['resolución temporal', 'paso de tiempo de los datos'],
    short: 'El tamaño del intervalo entre dos puntos de una serie o de una trayectoria: un cuarto de hora, una hora, un día, un mes.',
    body: tx`
      La granularidad es el grano del tiempo: cada cuánto hay un punto. Es otra forma de decir [[frecuencia]], vista desde el resultado: cuando pides 90 puntos, la granularidad dice si son 90 días, 90 horas o 90 cuartos de hora.

      En la app no se elige al pedir las trayectorias. Viene dada por la frecuencia del proyecto, que se fija en la pantalla Datos al llevar todas las series a una frecuencia común. La regla es sencilla: puedes simular a la granularidad de tus datos o a una más gruesa, nunca a una más fina. Con históricos diarios no hay de dónde sacar el [[perfil_horario|perfil horario]].

      Elegirla es una decisión con coste. Una granularidad fina multiplica los puntos (un año son 365 días, 8.760 horas o 35.040 cuartos de hora) y obliga a modelizar más estructura: perfil intradiario, patrón semanal, picos. Usa la más gruesa que conserve lo que necesitas del resultado.
    `,
    seeAlso: ['frecuencia', 'paso', 'horizonte', 'remuestreo'],
    group: 'series',
  },

  horizonte: {
    term: 'Horizonte',
    aka: ['horizonte de simulación'],
    short: 'Hasta dónde llegan las trayectorias: el número de puntos por el tamaño de cada paso. 90 puntos diarios son un horizonte de 90 días.',
    body: tx`
      El horizonte es la longitud de cada [[trayectoria]] simulada. Se fija en [[paso|pasos]] (el número de puntos $H$): con frecuencia diaria, 90 puntos son 90 días; con frecuencia horaria, 90 días son 2.160 puntos.

      Cuanto más lejos, más ancha es la incertidumbre, pero no siempre al mismo ritmo. En un [[paseo_aleatorio|paseo aleatorio]] las bandas se abren sin límite. En un modelo con [[reversion_media|reversión a la media]] se abren al principio y luego se estabilizan.

      El horizonte que puedes defender depende de tu histórico. Simular un año con seis meses de datos es extrapolar: el modelo no ha visto un ciclo estacional completo ni un cambio de régimen. Como orientación, procura que el histórico sea varias veces más largo que el horizonte, y recuerda que a horizontes largos pesa más tu hipótesis de [[deriva]] o de curva que la volatilidad estimada.
    `,
    seeAlso: ['paso', 'granularidad', 'raiz_tiempo', 'abanico'],
    group: 'series',
  },

  paso: {
    term: 'Paso',
    aka: ['paso de tiempo', 'periodo'],
    short: 'Un intervalo de la frecuencia del proyecto. Es la unidad de tiempo de los modelos y de la simulación.',
    body: tx`
      Un paso es un intervalo de la [[frecuencia]] del proyecto: una hora, un día, un mes. La simulación avanza paso a paso y en cada uno genera un nuevo valor de cada variable.

      Todos los parámetros de los modelos están expresados **por paso**: la volatilidad $\sigma$ es la de un paso, la [[deriva]] $c$ es el cambio medio en un paso, la frecuencia de [[salto|saltos]] $\lambda_J$ es el número esperado en un paso. Para que puedas compararlos con cifras que conoces, la app los traduce: [[volatilidad_anualizada|volatilidad anualizada]], deriva anual, saltos por año, [[semivida]] en días.
    `,
    seeAlso: ['frecuencia', 'granularidad', 'horizonte', 'volatilidad_anualizada'],
    group: 'series',
  },

  rendimiento_log: {
    term: 'Rendimiento logarítmico',
    aka: ['log-rendimiento', 'log return', 'rentabilidad continua'],
    short: 'El logaritmo del cociente entre dos precios consecutivos. Para cambios pequeños coincide casi con la variación porcentual.',
    body: tx`
      El rendimiento logarítmico entre dos fechas es $r_t = \ln(P_t / P_{t-1})$. Para movimientos pequeños es casi igual a la variación porcentual: una subida del 2 % da 0,0198.

      Tiene dos ventajas sobre el [[rendimiento_simple|rendimiento simple]]. Se **suma** en el tiempo: el rendimiento de un mes es la suma de los diarios, lo que permite razonar con sumas de variables aleatorias. Y es simétrico: subir de 20 a 40 y volver a 20 da $+0{,}69$ y $-0{,}69$, mientras que en porcentaje es $+100$ % y $-50$ %.

      Tiene una limitación: exige precios estrictamente positivos. Con precios cero o negativos, como en el spot eléctrico o en un spread, el logaritmo no existe y hay que trabajar con [[diferencia|diferencias]].

      Cuando el modelo usa [[transformacion_log|transformación logarítmica]], los rendimientos logarítmicos son los incrementos de la serie transformada, y la [[volatilidad]] que estima se lee como porcentaje.
    `,
    formula: String.raw`r_t = \ln\frac{P_t}{P_{t-1}} = \ln P_t - \ln P_{t-1}`,
    seeAlso: ['rendimiento_simple', 'diferencia', 'transformacion_log', 'volatilidad'],
    group: 'series',
  },

  rendimiento_simple: {
    term: 'Rendimiento simple',
    aka: ['variación porcentual', 'rentabilidad aritmética'],
    short: 'La variación porcentual entre dos precios consecutivos: precio nuevo entre precio anterior, menos uno.',
    body: tx`
      El rendimiento simple es el cambio porcentual de toda la vida: de 50 a 51 €/MWh es un $+2$ %.

      Es el que tiene sentido económico directo y el que se agrega bien **entre activos**: el rendimiento de una cartera es la media ponderada de los rendimientos simples de sus posiciones. En cambio se agrega mal **en el tiempo**: dos subidas del 10 % no dan un 20 %, dan un 21 %.

      Por eso los modelos trabajan con [[rendimiento_log|rendimientos logarítmicos]], que sí se suman en el tiempo, y la conversión es inmediata: $R = e^{r} - 1$. Para movimientos diarios habituales la diferencia entre ambos es despreciable; para movimientos grandes no lo es: un rendimiento logarítmico de $-0{,}69$ es una caída del 50 %, no del 69 %.
    `,
    formula: String.raw`R_t = \frac{P_t}{P_{t-1}} - 1 = e^{r_t} - 1`,
    seeAlso: ['rendimiento_log', 'diferencia'],
    group: 'series',
  },

  diferencia: {
    term: 'Diferencia',
    aka: ['primera diferencia', 'incremento', 'variación absoluta'],
    short: 'El cambio entre dos observaciones consecutivas en las unidades de la variable: hoy menos ayer.',
    body: tx`
      La diferencia es $\Delta y_t = y_t - y_{t-1}$: cuántos €/MWh ha subido o bajado el precio, sin pasarlo a porcentaje.

      Es el equivalente del [[rendimiento_log|rendimiento logarítmico]] cuando no se puede o no conviene tomar logaritmos: precios que pueden ser cero o negativos, spreads, tipos de interés, volúmenes cerca de cero. En la app, si el modelo va **sin transformación**, los incrementos que se modelizan son diferencias y la [[volatilidad]] se lee en unidades de la variable (por ejemplo, 6 €/MWh al día), no en porcentaje.

      La consecuencia práctica: un modelo en diferencias supone que el tamaño de los movimientos no depende del nivel del precio. Si tu serie pasó de 40 a 200 €/MWh y los movimientos crecieron con ella, esa hipótesis no se cumple y una volatilidad variable ([[garch|GARCH]]) o los logaritmos lo recogerán mejor.
    `,
    formula: String.raw`\Delta y_t = y_t - y_{t-1}`,
    seeAlso: ['rendimiento_log', 'transformacion_log', 'precios_negativos'],
    group: 'series',
  },

  nivel_vs_rendimiento: {
    term: 'Nivel frente a rendimiento',
    aka: ['precios frente a variaciones'],
    short: 'El nivel es el precio en sí; el rendimiento, su cambio de un paso al siguiente. Casi toda la estadística se hace sobre el cambio.',
    body: tx`
      El **nivel** es la serie tal cual: 62 €/MWh. El **rendimiento** es su variación: $+3$ %. Parecen dos formas de mirar lo mismo, pero se comportan de manera muy distinta.

      Los niveles de precios suelen arrastrar el pasado: el de hoy es el de ayer más un cambio. Eso los hace [[estacionariedad|no estacionarios]], y sobre series no estacionarias las medias, las desviaciones típicas y las correlaciones engañan. Dos precios que simplemente han subido durante el mismo periodo muestran una correlación altísima aunque no tengan relación alguna. Los rendimientos, en cambio, sí suelen ser estables y admiten estadística.

      Por eso el diagnóstico mira las dos cosas con preguntas distintas. Sobre el **nivel**: ¿vuelve a un valor de equilibrio o vaga sin ancla? Sobre los **rendimientos**: ¿cuánta volatilidad hay, cambia en el tiempo, cómo son las colas? Y por eso la dependencia entre variables se mide sobre los shocks, nunca sobre los precios.
    `,
    seeAlso: ['estacionariedad', 'rendimiento_log', 'diferencia', 'correlacion_pearson'],
    group: 'series',
  },

  estacionariedad: {
    term: 'Estacionariedad',
    aka: ['serie estacionaria', 'proceso estacionario'],
    short: 'Una serie es estacionaria si su media, su varianza y su autocorrelación no cambian con el tiempo: fluctúa alrededor de un nivel estable.',
    body: tx`
      Una serie estacionaria fluctúa alrededor de un nivel fijo con una amplitud estable. Si tomas dos tramos de fechas distintas, se parecen estadísticamente. Una serie no estacionaria deriva: su nivel de dentro de un año puede estar en cualquier parte.

      Es la propiedad que decide la **ecuación de la media** del modelo. Si el nivel es estacionario, hay un equilibrio al que la serie vuelve y corresponde un modelo con [[reversion_media|reversión a la media]]. Si no lo es, tiene una [[raiz_unitaria|raíz unitaria]] y corresponde un [[paseo_aleatorio|paseo aleatorio]].

      La diferencia en las trayectorias es grande. Con reversión, la incertidumbre a largo plazo está acotada. Sin ella, crece sin límite con el [[horizonte]].

      Se contrasta con dos pruebas de hipótesis opuestas, [[adf|ADF]] y [[kpss|KPSS]], que conviene leer juntas. Antes hay que descontar la [[estacionalidad]] y la [[tendencia]], que también hacen que la media cambie en el tiempo, pero de forma previsible.
    `,
    seeAlso: ['raiz_unitaria', 'reversion_media', 'adf', 'kpss', 'paseo_aleatorio'],
    group: 'series',
  },

  raiz_unitaria: {
    term: 'Raíz unitaria',
    aka: ['unit root', 'serie integrada', 'I(1)'],
    short: 'Propiedad de una serie en la que cada shock se queda para siempre: no hay nivel al que volver. El paseo aleatorio es el caso típico.',
    body: tx`
      En el modelo $u_t = c + \phi\,u_{t-1} + \varepsilon_t$, el coeficiente $\phi$ dice qué parte de la desviación de ayer sobrevive hoy. Si $\phi \lt 1$, los shocks se van apagando. Si $\phi = 1$, no se apagan nunca: eso es una raíz unitaria.

      Una serie con raíz unitaria no tiene [[nivel_largo_plazo|nivel de largo plazo]]. Su mejor previsión es el último valor (más la [[deriva]]) y su incertidumbre crece con la raíz del horizonte, sin techo. Sus incrementos, en cambio, sí son [[estacionariedad|estacionarios]], y por eso se modelizan los [[rendimiento_log|rendimientos]].

      La hipótesis nula del [[adf|contraste ADF]] es que hay raíz unitaria. Distinguir $\phi = 1$ de $\phi = 0{,}98$ con unos pocos años de datos es muy difícil, y sin embargo a largo plazo la diferencia es enorme. Cuando los contrastes no deciden, pesa el conocimiento del mercado: la cotización de un [[futuro]] se comporta como raíz unitaria; un [[precio_spot|spot]] físico tiende a revertir.
    `,
    seeAlso: ['paseo_aleatorio', 'estacionariedad', 'adf', 'ar1'],
    group: 'series',
  },

  paseo_aleatorio: {
    term: 'Paseo aleatorio',
    aka: ['random walk', 'camino aleatorio'],
    short: 'Proceso en el que cada valor es el anterior más un cambio imprevisible. No tiene memoria de ningún nivel de equilibrio.',
    body: tx`
      En un paseo aleatorio, el valor de mañana es el de hoy más un shock, y quizá una [[deriva]] constante. No hay nivel «normal» al que regresar: si el precio sube, se queda arriba hasta que otro shock lo mueva.

      Tres consecuencias. La mejor previsión es el último valor conocido (más la deriva). La incertidumbre crece con el horizonte según la [[raiz_tiempo|regla de la raíz del tiempo]], sin límite. Y los cambios pasados no ayudan a prever los futuros.

      Es la opción **rw** de la ecuación de la media, la de referencia para precios de futuros y de activos financieros: si su movimiento fuera previsible, alguien ya lo habría aprovechado. Aplicado en logaritmos y con volatilidad constante es el [[gbm|movimiento browniano geométrico]].
    `,
    formula: String.raw`u_t = c + u_{t-1} + \varepsilon_t \quad\Rightarrow\quad \operatorname{Var}(u_{t+k}\mid u_t) = k\,\sigma^2`,
    seeAlso: ['raiz_unitaria', 'deriva', 'gbm', 'raiz_tiempo', 'reversion_media'],
    group: 'series',
  },

  deriva: {
    term: 'Deriva',
    aka: ['drift', 'tendencia media'],
    short: 'El cambio medio por paso de una serie: la dirección hacia la que apunta el centro de la simulación.',
    body: tx`
      La deriva es la parte previsible del movimiento. En un [[paseo_aleatorio|paseo aleatorio]] es la constante $c$: lo que la serie cambia, de media, en cada paso. En un modelo en logaritmos, una deriva anual de 0,05 significa que la mediana del precio crece cerca de un 5 % al año.

      Es el parámetro que peor se estima. Su [[error_estandar|error estándar]] anual es la volatilidad anual dividida por la raíz del número de años de histórico. Con una volatilidad del 40 % y cinco años de datos, el error es del 18 % anual: una deriva histórica del $+10$ % no se distingue de cero ni de $-20$ %. Y sin embargo, a horizontes largos domina el resultado.

      Por eso la app trata la deriva como una **decisión**, no como un dato. Puedes usar la histórica, anularla, fijarla a mano o [[anclaje_curva|anclar]] el centro de la simulación a una [[curva_forward|curva forward]] o a tu presupuesto. Extrapolar la tendencia de los últimos años casi nunca es la opción defendible.
    `,
    formula: String.raw`\text{EE}(\text{deriva anual}) \approx \frac{\sigma_{\text{anual}}}{\sqrt{\text{años de histórico}}}`,
    seeAlso: ['paseo_aleatorio', 'senda_central', 'anclaje_curva', 'tendencia'],
    group: 'series',
  },

  reversion_media: {
    term: 'Reversión a la media',
    aka: ['mean reversion'],
    short: 'Tendencia de una variable a volver hacia un nivel de equilibrio después de alejarse de él.',
    body: tx`
      Una variable revierte a la media cuando, tras un shock, tiende a regresar a su [[nivel_largo_plazo|nivel de largo plazo]]. Detrás suele haber economía real: si el precio spot sube mucho, entra oferta más cara, cae la demanda o cambia el tiempo, y el precio vuelve hacia el coste de producción.

      En la app es la opción **ar1** de la ecuación de la media: $u_t = c + \phi\,u_{t-1} + \varepsilon_t$ con $|\phi| \lt 1$. Cada paso conserva una fracción $\phi$ de la desviación anterior. La velocidad se lee con la [[semivida]]: el tiempo que tarda en deshacerse la mitad de una desviación.

      La consecuencia para las trayectorias es que la incertidumbre **no crece indefinidamente**. La varianza a $k$ pasos tiende a un techo, $\sigma^2/(1-\phi^2)$, y las bandas del [[abanico|abanico]] se aplanan a horizontes largos, al contrario que en un [[paseo_aleatorio|paseo aleatorio]].

      Los [[precio_spot|precios spot]] de electricidad y gas suelen revertir, a menudo deprisa. La cotización de un contrato de [[futuro|futuros]] concreto, no.
    `,
    formula: String.raw`\operatorname{Var}(u_{t+k}\mid u_t) = \sigma^2\,\frac{1-\phi^{2k}}{1-\phi^2} \;\xrightarrow[k\to\infty]{}\; \frac{\sigma^2}{1-\phi^2}`,
    seeAlso: ['semivida', 'nivel_largo_plazo', 'ar1', 'ornstein_uhlenbeck', 'estacionariedad'],
    group: 'series',
  },

  semivida: {
    term: 'Semivida',
    aka: ['half-life', 'vida media'],
    short: 'El tiempo que tarda en deshacerse la mitad de una desviación respecto al nivel de equilibrio. Mide la velocidad de reversión.',
    body: tx`
      La semivida traduce el coeficiente $\phi$ a algo que se entiende: cuántos pasos tarda la serie en recorrer la mitad del camino de vuelta a su [[nivel_largo_plazo|nivel de largo plazo]].

      Con datos diarios, $\phi = 0{,}90$ da una semivida de 6,6 días; $\phi = 0{,}95$, de 13,5 días; $\phi = 0{,}99$, de 69 días. Fíjate en lo sensible que es cerca de 1: un cambio pequeño en $\phi$ cambia mucho la semivida.

      Úsala como prueba de sentido común. Una semivida de pocos días es reversión rápida, típica del spot eléctrico. Si sale comparable a la longitud de tu histórico, los datos no han visto suficientes idas y vueltas para afirmar que la serie revierte: en la práctica se comporta como un [[paseo_aleatorio|paseo aleatorio]].

      El mismo concepto se aplica a la volatilidad en un [[garch|GARCH]]: la semivida de un shock de volatilidad es $\ln(0{,}5)/\ln(\alpha+\beta)$ pasos.
    `,
    formula: String.raw`\text{semivida} = \frac{\ln 2}{\kappa} = -\frac{\ln 2}{\ln \phi}\ \text{pasos}`,
    seeAlso: ['reversion_media', 'ar1', 'persistencia', 'nivel_largo_plazo'],
    group: 'series',
  },

  nivel_largo_plazo: {
    term: 'Nivel de largo plazo',
    aka: ['nivel de equilibrio', 'media de largo plazo', 'theta'],
    short: 'El valor hacia el que tiende una variable con reversión a la media cuando se apagan los shocks.',
    body: tx`
      En un modelo con [[reversion_media|reversión a la media]], el nivel de largo plazo $\theta$ es el punto de equilibrio: donde la serie se quedaría si no hubiera más shocks. Se obtiene de los parámetros como $\theta = c/(1-\phi)$.

      Está expresado en la escala en la que trabaja el modelo. Con [[transformacion_log|transformación logarítmica]], $\theta$ es un logaritmo: $e^{\theta}$ es la **mediana** de largo plazo del precio, y la media de largo plazo es algo mayor, $e^{\theta+\sigma^2/(2(1-\phi^2))}$.

      El valor calibrado es el promedio en torno al que giró tu histórico. Si ese periodo no representa el futuro (por ejemplo, incluye la crisis del gas de 2022), cámbialo: con la [[deriva]] en modo manual fijas tú el nivel, y en modo curva la serie revierte hacia la [[curva_forward|curva forward]] que cargues.
    `,
    formula: String.raw`\theta = \frac{c}{1-\phi}`,
    seeAlso: ['reversion_media', 'semivida', 'deriva', 'anclaje_curva'],
    group: 'series',
  },

  autocorrelacion: {
    term: 'Autocorrelación',
    aka: ['correlación serial'],
    short: 'La correlación de una serie con su propio pasado. Mide cuánto del valor de hoy se puede anticipar con los valores anteriores.',
    body: tx`
      La autocorrelación de orden $k$ es la [[correlacion_pearson|correlación]] entre la serie y ella misma desplazada $k$ pasos. Si es alta, el pasado informa del futuro.

      Qué significa depende de sobre qué se calcule:

      - En el **nivel** de un precio casi siempre es altísima, simplemente porque el precio de hoy se parece al de ayer. Si decae despacio, indica [[raiz_unitaria|raíz unitaria]] o reversión lenta.
      - En los **rendimientos** suele ser casi nula. Si no lo es, queda estructura previsible que el modelo debe recoger: [[reversion_media|reversión]] o [[estacionalidad]].
      - En los **rendimientos al cuadrado** mide si la volatilidad tiene memoria: es la huella del [[agrupamiento_volatilidad|agrupamiento de volatilidad]].

      Se representa con la [[acf|ACF]] y se contrasta con [[ljung_box|Ljung-Box]].
    `,
    formula: String.raw`\rho_k = \operatorname{Corr}(x_t,\, x_{t-k})`,
    seeAlso: ['acf', 'pacf', 'ljung_box', 'ruido_blanco'],
    group: 'series',
  },

  acf: {
    term: 'Función de autocorrelación (ACF)',
    aka: ['ACF', 'correlograma'],
    short: 'Gráfico de barras con la autocorrelación de la serie en cada retardo. Las barras que salen de la banda son significativas.',
    body: tx`
      La ACF dibuja una barra por retardo: la [[autocorrelacion|autocorrelación]] a 1 paso, a 2, a 3… La banda sombreada, de anchura aproximada $\pm 1{,}96/\sqrt{n}$, marca lo que cabría esperar por azar si no hubiera autocorrelación. Con 1.000 datos, la banda es $\pm 0{,}06$.

      Cómo leerla:

      - Todas las barras dentro de la banda: la serie se comporta como [[ruido_blanco|ruido blanco]].
      - Barras que decaen poco a poco: memoria persistente, propia de un proceso [[ar1|autorregresivo]].
      - Barras altas a intervalos regulares (retardo 24 y 168 en datos horarios, 7 en diarios): [[estacionalidad]] que hay que tratar.

      Una de cada veinte barras saldrá de la banda por azar. No busques significado a una barra aislada en el retardo 17.
    `,
    seeAlso: ['autocorrelacion', 'pacf', 'ljung_box', 'ruido_blanco'],
    group: 'series',
  },

  pacf: {
    term: 'Autocorrelación parcial (PACF)',
    aka: ['PACF'],
    short: 'La correlación entre la serie y su retardo k una vez descontado lo que ya explican los retardos intermedios.',
    body: tx`
      La [[acf|ACF]] en el retardo 2 mezcla dos cosas: la influencia directa de anteayer y la indirecta que pasa por ayer. La autocorrelación parcial aísla la **directa**.

      Sirve para reconocer el orden de un proceso autorregresivo. Un [[ar1|AR(1)]] deja una firma clara: la ACF decae poco a poco y la PACF tiene una sola barra significativa, la primera, y después nada. Esa es la estructura de la opción de reversión a la media de la app.

      Si la PACF muestra varias barras significativas, o barras en retardos estacionales, la dinámica es más rica que un AR(1). Lo habitual es que se trate de [[estacionalidad]] sin descontar. Si persiste tras descontarla, el modelo no recoge toda la memoria de la serie, y la validación de residuos lo mostrará.
    `,
    seeAlso: ['acf', 'autocorrelacion', 'ar1'],
    group: 'series',
  },

  ruido_blanco: {
    term: 'Ruido blanco',
    aka: ['white noise'],
    short: 'Una serie sin estructura aprovechable: media cero, varianza constante y sin correlación con su pasado.',
    body: tx`
      El ruido blanco es lo que queda cuando ya no hay nada que modelizar. Es el objetivo de todo ajuste: si los [[residuo_estandarizado|residuos estandarizados]] de tu modelo son ruido blanco, el modelo ha capturado toda la estructura previsible de la serie.

      Hay un matiz importante. «Sin correlación» no es «independiente». Los rendimientos de un precio pueden no tener autocorrelación y, sin embargo, su tamaño sí ser previsible: tras un día agitado suele venir otro. Eso es [[agrupamiento_volatilidad|agrupamiento de volatilidad]]. Por eso la validación comprueba dos cosas: que no haya autocorrelación en los residuos y que tampoco la haya en sus cuadrados.
    `,
    seeAlso: ['residuo_estandarizado', 'autocorrelacion', 'ljung_box', 'agrupamiento_volatilidad'],
    group: 'series',
  },

  innovacion: {
    term: 'Innovación',
    aka: ['shock', 'perturbación', 'sorpresa'],
    short: 'La parte nueva e imprevisible de cada paso: lo que el modelo no podía anticipar con la información anterior.',
    body: tx`
      La innovación $\varepsilon_t$ es la sorpresa del paso $t$. El modelo separa cada movimiento en una parte previsible (estacionalidad, reversión, deriva) y una imprevisible, que es la innovación.

      En la app tiene esta forma: $\varepsilon_t = \sigma_t\,z_t + J_t$. El primer término es un shock «normal» de tamaño $\sigma_t$, la [[volatilidad]] del momento, multiplicada por $z_t$, un sorteo de media 0 y varianza 1. El segundo, opcional, es un [[salto]].

      De $z_t$ se decide la forma de su distribución ([[distribucion_normal|normal]], [[t_student|t de Student]] o [[distribucion_empirica|empírica]]) y su relación con los $z_t$ de las demás variables: ahí es donde entran la correlación y la [[copula|cópula]]. Simular es, en esencia, sortear innovaciones y encadenarlas.
    `,
    formula: String.raw`\varepsilon_t = \sigma_t\,z_t + J_t, \qquad \mathbb{E}[z_t] = 0,\ \operatorname{Var}(z_t) = 1`,
    seeAlso: ['residuo', 'residuo_estandarizado', 'volatilidad', 'salto'],
    group: 'series',
  },

  residuo: {
    term: 'Residuo',
    aka: ['error de ajuste'],
    short: 'La innovación estimada: la diferencia entre lo que ocurrió y lo que el modelo calibrado esperaba en ese paso.',
    body: tx`
      La [[innovacion|innovación]] es un concepto del modelo; el residuo es su estimación con tus datos. Una vez calibrado, el modelo recorre el histórico y en cada paso compara lo ocurrido con lo que preveía. La diferencia es el residuo $\hat\varepsilon_t$.

      Los residuos son la materia prima para juzgar el ajuste. Si el modelo es adecuado, deben parecer imprevisibles. Si conservan patrones (autocorrelación, rachas de volatilidad, un perfil horario), es que el modelo ha dejado estructura sin recoger. Para compararlos entre días tranquilos y agitados se dividen por la volatilidad estimada de cada momento: son los [[residuo_estandarizado|residuos estandarizados]].
    `,
    seeAlso: ['innovacion', 'residuo_estandarizado', 'ruido_blanco'],
    group: 'series',
  },

  residuo_estandarizado: {
    term: 'Residuo estandarizado',
    aka: ['shock estandarizado', 'z'],
    short: 'El residuo dividido por la volatilidad que el modelo estimaba en ese momento. Si el modelo es bueno, es ruido de varianza 1.',
    body: tx`
      El residuo estandarizado es $z_t = \hat\varepsilon_t / \hat\sigma_t$: el tamaño de la sorpresa medido en unidades de la volatilidad del momento. Un movimiento del 6 % es un $z$ de 3 en una época tranquila y de 1 en plena crisis.

      Son la pieza central de la app por tres razones:

      - **Validan el modelo.** Deben ser [[ruido_blanco|ruido blanco]], sin [[arch|efectos ARCH]] remanentes y con la distribución que hayas supuesto.
      - **Definen las innovaciones empíricas.** Con la opción «empírica», la simulación sortea entre ellos ([[fhs|simulación histórica filtrada]]).
      - **Miden la dependencia.** La correlación entre variables se calcula entre sus residuos estandarizados, no entre sus precios: es la relación entre las sorpresas, limpia de tendencias, estacionalidad y cambios de volatilidad.
    `,
    formula: String.raw`z_t = \frac{\hat\varepsilon_t}{\hat\sigma_t}`,
    seeAlso: ['residuo', 'innovacion', 'ruido_blanco', 'correlacion_pearson', 'fhs'],
    group: 'series',
  },

  estacionalidad: {
    term: 'Estacionalidad',
    aka: ['patrón estacional', 'componente estacional'],
    short: 'Un patrón que se repite con el calendario: por hora del día, por día de la semana o por mes del año.',
    body: tx`
      La estacionalidad es la parte del precio que se explica mirando el reloj y el calendario. La electricidad es más barata de madrugada y en las horas de sol, más cara al anochecer; baja el fin de semana; el gas sube en invierno.

      La app la trata como un componente **determinista** $s(\tau_t)$ que se estima y se resta antes de modelizar la parte aleatoria, y se vuelve a sumar al simular. Puede incluir tres perfiles, según la frecuencia de los datos: hora del día, día de la semana y mes del año. Opcionalmente, una [[tendencia]].

      Descontarla es imprescindible. Si no lo haces, el modelo confunde un ciclo previsible con incertidumbre: infla la [[volatilidad]], inventa una [[reversion_media|reversión a la media]] que en realidad es el ciclo diario y deja los residuos llenos de [[autocorrelacion|autocorrelación]]. Con transformación logarítmica el patrón es multiplicativo (un porcentaje sobre el nivel); sin ella, aditivo (euros sobre el nivel).
    `,
    formula: String.raw`x_t = s(\tau_t) + u_t`,
    seeAlso: ['perfil_horario', 'tendencia', 'familia_dinamica', 'acf'],
    group: 'series',
  },

  perfil_horario: {
    term: 'Perfil horario',
    aka: ['curva horaria', 'forma horaria', 'shape'],
    short: 'La forma media del precio a lo largo de las 24 horas del día: valle nocturno, hundimiento solar y puntas de mañana y tarde.',
    body: tx`
      El perfil horario es el promedio del precio en cada hora del día. En un mercado con mucha fotovoltaica tiene una forma reconocible: precios bajos en las horas centrales, a veces cero o [[precios_negativos|negativos]], y puntas al amanecer y, sobre todo, al anochecer, cuando el sol se va y la demanda sigue.

      Es el componente «hora del día» de la [[estacionalidad]]. En la pestaña Diagnóstico aparece como un gráfico de barras, una por hora, con un contraste que dice si las diferencias entre horas son reales o ruido.

      Importa siempre que lo que te interesa no sea plano: una planta solar cobra el precio de las horas de sol, no el precio medio del día. Unas trayectorias horarias sin perfil no sirven para valorarla. El perfil no es fijo: cambia con la estación y con la potencia renovable instalada, así que un perfil estimado con datos de hace cinco años puede no valer.
    `,
    seeAlso: ['estacionalidad', 'base_peak', 'precio_spot', 'precios_negativos'],
    group: 'series',
  },

  tendencia: {
    term: 'Tendencia',
    aka: ['trend'],
    short: 'Un cambio sostenido del nivel de la serie a lo largo del tiempo, distinto de las oscilaciones alrededor de él.',
    body: tx`
      Hay dos tipos de tendencia, y confundirlos cambia por completo la anchura de las bandas.

      La **determinista** es una recta (o una curva) fija alrededor de la cual oscila la serie. Las desviaciones se corrigen, así que la incertidumbre futura está acotada. En la app es la opción de tendencia dentro de la [[estacionalidad]], y tiene sentido combinada con [[reversion_media|reversión a la media]]: la serie revierte hacia una recta en vez de hacia un nivel fijo.

      La **estocástica** es la de un [[paseo_aleatorio|paseo aleatorio]] con [[deriva]]: la serie sube de media, pero cada shock desplaza el camino para siempre. La incertidumbre crece con el horizonte.

      Un histórico corto no permite distinguirlas, y además casi ninguna tendencia de precios dura. Antes de prolongar una hacia el futuro, pregúntate qué la causó y si seguirá ahí. Para fijar la dirección central de la simulación suele ser mejor una [[curva_forward|curva forward]] o tu presupuesto que la tendencia del pasado.
    `,
    seeAlso: ['deriva', 'estacionalidad', 'estacionariedad', 'anclaje_curva'],
    group: 'series',
  },

  transformacion_log: {
    term: 'Transformación logarítmica',
    aka: ['escala logarítmica', 'trabajar en logaritmos'],
    short: 'Modelizar el logaritmo del precio en lugar del precio. Convierte variaciones porcentuales en sumas y garantiza precios positivos.',
    body: tx`
      Con transformación logarítmica, el modelo trabaja con $x_t = \ln y_t$ y al final deshace el cambio con la exponencial. Es la primera decisión de la [[familia_dinamica|familia dinámica]].

      Qué consigues:

      - Los movimientos pasan a ser **proporcionales** al nivel: un shock mueve el precio un porcentaje, no una cantidad fija de euros. Es lo realista para casi cualquier precio.
      - Los precios simulados son **siempre positivos**.
      - La [[volatilidad]] se lee directamente como porcentaje.

      Qué exige: que la serie sea estrictamente positiva. Con ceros o [[precios_negativos|negativos]] no se puede aplicar, y la app la desactiva.

      Qué debes recordar: la exponencial es convexa. Lo que en logaritmos es simétrico, en precios tiene cola larga hacia arriba, y la senda que fijas como centro pasa a ser la [[mediana]], no la [[media]]. La diferencia es la [[correccion_convexidad|corrección de convexidad]].
    `,
    formula: String.raw`x_t = \ln y_t, \qquad y_t = e^{x_t}`,
    seeAlso: ['rendimiento_log', 'lognormal', 'correccion_convexidad', 'precios_negativos', 'diferencia'],
    group: 'series',
  },
};

const VOLATILIDAD = {
  volatilidad: {
    term: 'Volatilidad',
    aka: ['sigma', 'σ'],
    short: 'La desviación típica de los cambios de una variable en un paso. Mide el tamaño habitual de las sorpresas.',
    body: tx`
      La volatilidad es la [[desviacion_tipica|desviación típica]] de las [[innovacion|innovaciones]] de un paso: cuánto se mueve la variable, de forma habitual, entre una observación y la siguiente.

      Sus unidades dependen de la transformación. Con [[transformacion_log|logaritmos]] es un porcentaje: una volatilidad diaria de 0,025 es un 2,5 % al día. Sin transformación está en unidades de la variable: 6 €/MWh al día.

      Tres cosas que conviene tener claras:

      - Mide dispersión, no dirección. Una volatilidad alta no dice si el precio subirá o bajará.
      - No es constante. En casi todos los mercados hay épocas tranquilas y épocas agitadas ([[agrupamiento_volatilidad|agrupamiento de volatilidad]]). La app ofrece volatilidad constante, [[ewma|EWMA]] y la familia [[garch|GARCH]].
      - No lo dice todo. Dos series con la misma volatilidad pueden tener colas muy distintas.

      Para comparar entre frecuencias se expresa en términos anuales: la [[volatilidad_anualizada|volatilidad anualizada]].
    `,
    seeAlso: ['volatilidad_anualizada', 'agrupamiento_volatilidad', 'garch', 'desviacion_tipica'],
    group: 'volatilidad',
  },

  volatilidad_anualizada: {
    term: 'Volatilidad anualizada',
    aka: ['volatilidad anual'],
    short: 'La volatilidad de un paso multiplicada por la raíz del número de pasos que hay en un año. Permite comparar series de distinta frecuencia.',
    body: tx`
      Los mercados citan la volatilidad en términos anuales. La conversión multiplica la volatilidad por paso por la raíz cuadrada de los pasos que caben en un año: $\sqrt{252} \approx 15{,}9$ para sesiones de mercado, $\sqrt{365} \approx 19{,}1$ para días naturales, $\sqrt{52} \approx 7{,}2$ para semanas, $\sqrt{12} \approx 3{,}5$ para meses.

      Ejemplo: un futuro de gas con volatilidad diaria del 2,5 % en días laborables tiene una volatilidad anualizada del 40 %. Como referencia, un índice bursátil ronda el 15–20 %; el gas y la electricidad a plazo, del 30 % al 80 % según la época; el spot eléctrico, muy por encima.

      Es una **unidad de medida**, no una previsión de cuánto variará el precio en un año. La conversión usa la [[raiz_tiempo|regla de la raíz del tiempo]], que solo es exacta si los cambios son independientes. En una serie con [[reversion_media|reversión a la media]], la dispersión real a un año es bastante menor que la que sugiere su volatilidad anualizada.
    `,
    formula: String.raw`\sigma_{\text{anual}} = \sigma_{\text{paso}}\cdot\sqrt{\text{pasos por año}}`,
    seeAlso: ['volatilidad', 'raiz_tiempo', 'frecuencia'],
    group: 'volatilidad',
  },

  raiz_tiempo: {
    term: 'Regla de la raíz del tiempo',
    aka: ['square-root-of-time rule', 'escalado temporal'],
    short: 'Si los cambios son independientes, la volatilidad a k pasos es la de un paso por la raíz de k. Falla con reversión o con volatilidad variable.',
    body: tx`
      Las [[varianza|varianzas]] de cambios independientes se suman. La varianza a $k$ pasos es $k$ veces la de un paso, y la [[desviacion_tipica|desviación típica]], $\sqrt{k}$ veces. Con volatilidad diaria del 2 %, a 25 días sería del 10 %.

      La regla es exacta para un [[paseo_aleatorio|paseo aleatorio]] con volatilidad constante. Falla, y puede fallar mucho, en estos casos:

      - **Reversión a la media.** Los shocks se deshacen, así que la incertidumbre crece más despacio y acaba tocando techo. La regla la sobrestima.
      - **Volatilidad variable.** Si hoy la volatilidad está muy por encima de su nivel habitual, la regla aplicada a la de hoy sobrestima la dispersión a un año; si está por debajo, la subestima. Un [[garch|GARCH]] proyecta la vuelta gradual a la [[volatilidad_largo_plazo|volatilidad de largo plazo]].
      - **Colas gruesas y saltos.** La regla escala la desviación típica, no los percentiles. Multiplicar un percentil diario por $\sqrt{k}$ solo es correcto con rendimientos normales e independientes.

      Por eso la app no escala: simula la trayectoria completa paso a paso y mide la dispersión directamente en el horizonte que te interesa.
    `,
    formula: String.raw`\sigma_{k\ \text{pasos}} = \sigma_{1\ \text{paso}}\cdot\sqrt{k} \qquad \text{(solo con cambios independientes e igualmente distribuidos)}`,
    seeAlso: ['volatilidad_anualizada', 'reversion_media', 'garch', 'paseo_aleatorio'],
    group: 'volatilidad',
  },

  heterocedasticidad: {
    term: 'Heterocedasticidad',
    aka: ['varianza no constante', 'heterocedasticidad condicional'],
    short: 'La varianza de los shocks no es constante: cambia con el tiempo. Lo contrario es homocedasticidad.',
    body: tx`
      Una serie es heterocedástica cuando el tamaño de sus shocks cambia a lo largo del tiempo. En los mercados lo habitual es la heterocedasticidad **condicional**: la volatilidad de hoy depende de lo ocurrido en los días anteriores. De ahí el nombre ARCH, *autoregressive conditional heteroskedasticity*.

      Ignorarla tiene un coste concreto. Un modelo de volatilidad constante usa el promedio histórico. Si hoy el mercado está agitado, las primeras semanas simuladas salen demasiado estrechas; si está en calma, demasiado anchas. Además, los contrastes clásicos sobre la media pierden fiabilidad.

      Se detecta con el [[arch_lm|contraste ARCH-LM]] y con el [[ljung_box|Ljung-Box]] sobre los rendimientos al cuadrado, y se modeliza con [[ewma|EWMA]] o [[garch|GARCH]].
    `,
    seeAlso: ['agrupamiento_volatilidad', 'arch', 'garch', 'arch_lm'],
    group: 'volatilidad',
  },

  agrupamiento_volatilidad: {
    term: 'Agrupamiento de volatilidad',
    aka: ['volatility clustering', 'rachas de volatilidad'],
    short: 'Los movimientos grandes tienden a ir seguidos de movimientos grandes, y los pequeños de pequeños, sea cual sea su signo.',
    body: tx`
      En un gráfico de rendimientos se ve a simple vista: periodos de calma y periodos de tormenta, no shocks grandes repartidos al azar. El invierno de 2021–2022 en el gas europeo es un ejemplo extremo.

      La huella estadística es característica: los rendimientos apenas tienen [[autocorrelacion|autocorrelación]] (el signo de mañana es imprevisible), pero sus **cuadrados** sí la tienen (el tamaño de mañana es previsible en parte).

      Tiene dos consecuencias para la simulación. La anchura de las bandas a corto plazo depende de en qué régimen estés hoy. Y a horizontes de varias semanas, las rachas hacen que los cambios acumulados tengan [[colas_gruesas|colas más gruesas]] que si la volatilidad fuera constante: los días grandes vienen juntos.

      Es la razón de ser de los modelos [[garch|GARCH]] y [[ewma|EWMA]].
    `,
    seeAlso: ['heterocedasticidad', 'garch', 'ewma', 'arch_lm', 'colas_gruesas'],
    group: 'volatilidad',
  },

  efecto_apalancamiento: {
    term: 'Efecto apalancamiento',
    aka: ['leverage effect', 'asimetría de la volatilidad', 'efecto apalancamiento inverso'],
    short: 'La volatilidad reacciona distinto a las subidas que a las bajadas. En bolsa aumenta más con las caídas; en energía, a menudo con las subidas.',
    body: tx`
      En la renta variable, una caída del precio eleva la volatilidad posterior más que una subida del mismo tamaño. Se llamó «apalancamiento» porque al caer el valor de las acciones aumenta el peso de la deuda de la empresa.

      En energía y materias primas es frecuente lo contrario, el efecto **inverso**: son las subidas de precio las que disparan la volatilidad, porque suelen venir de episodios de escasez, cuando la oferta es rígida y cualquier noticia mueve mucho el precio.

      Un [[garch|GARCH]] estándar no distingue el signo del shock. Los modelos [[gjr|GJR]] y [[egarch|EGARCH]] añaden un parámetro de asimetría, $\gamma$, que sí lo hace. Su signo dice de qué lado está el efecto, con una convención distinta en cada modelo: fíjate en cuál estás leyendo.
    `,
    seeAlso: ['gjr', 'egarch', 'garch', 'agrupamiento_volatilidad'],
    group: 'volatilidad',
  },

  arch: {
    term: 'ARCH',
    aka: ['efectos ARCH', 'autoregressive conditional heteroskedasticity'],
    short: 'Modelo en el que la varianza de hoy depende del tamaño de los shocks recientes. «Efectos ARCH» significa volatilidad con memoria.',
    body: tx`
      El modelo ARCH, de Robert Engle (1982), fue el primero en describir el [[agrupamiento_volatilidad|agrupamiento de volatilidad]]: la varianza de hoy es una constante más una fracción de los shocks al cuadrado de los últimos días.

      Hoy casi nunca se usa tal cual, porque necesita muchos retardos para reproducir la persistencia real. Su generalización, el [[garch|GARCH]], lo consigue con dos parámetros.

      El nombre ha quedado para el fenómeno. Decir que una serie tiene **efectos ARCH** es decir que su volatilidad tiene memoria. El [[arch_lm|contraste ARCH-LM]] los detecta, y en la validación se comprueba que los [[residuo_estandarizado|residuos estandarizados]] ya no los tengan.
    `,
    formula: String.raw`\sigma_t^2 = \omega + \sum_{i=1}^{q}\alpha_i\,\varepsilon_{t-i}^2`,
    seeAlso: ['garch', 'arch_lm', 'heterocedasticidad', 'agrupamiento_volatilidad'],
    group: 'volatilidad',
  },

  garch: {
    term: 'GARCH',
    aka: ['GARCH(1,1)', 'generalized ARCH'],
    short: 'Modelo de volatilidad variable: la varianza de hoy combina un nivel de fondo, el shock de ayer y la varianza de ayer.',
    body: tx`
      El GARCH(1,1), de Tim Bollerslev (1986), es el modelo de referencia para la volatilidad que cambia en el tiempo. Dice que la varianza de hoy es la suma de tres piezas: una constante $\omega$, una reacción $\alpha$ al shock de ayer y una memoria $\beta$ de la varianza de ayer.

      Cómo leer sus parámetros:

      - $\alpha$ es la **reacción**: cuánto salta la volatilidad tras una sorpresa. En datos diarios suele estar entre 0,05 y 0,15.
      - $\beta$ es la **memoria**: cuánto dura el efecto. Suele estar entre 0,80 y 0,93.
      - $\alpha + \beta$ es la [[persistencia]]. Debe ser menor que 1 para que exista una [[volatilidad_largo_plazo|volatilidad de largo plazo]], $\sqrt{\omega/(1-\alpha-\beta)}$, a la que la volatilidad regresa tras cada episodio.

      En la simulación, cada trayectoria lleva su propia volatilidad, que sube tras los shocks grandes y vuelve poco a poco a su nivel. Eso reproduce las rachas y engorda las colas de los resultados acumulados.

      Necesita datos: con menos de unos pocos cientos de observaciones los parámetros quedan mal determinados. Las variantes [[gjr|GJR]] y [[egarch|EGARCH]] añaden asimetría.
    `,
    formula: String.raw`\sigma_t^2 = \omega + \alpha\,\varepsilon_{t-1}^2 + \beta\,\sigma_{t-1}^2`,
    seeAlso: ['persistencia', 'volatilidad_largo_plazo', 'gjr', 'egarch', 'ewma', 'arch'],
    group: 'volatilidad',
  },

  persistencia: {
    term: 'Persistencia',
    aka: ['persistencia de la volatilidad'],
    short: 'Cuánto dura el efecto de un shock sobre la volatilidad. En un GARCH es alfa más beta: cuanto más cerca de 1, más duran las rachas.',
    body: tx`
      La persistencia mide la fracción de un exceso de volatilidad que sobrevive de un paso al siguiente. En un [[garch|GARCH(1,1)]] es $\alpha + \beta$; en un [[gjr|GJR]], $\alpha + \beta + \gamma/2$ (con innovaciones simétricas); en un [[egarch|EGARCH]], $\beta$.

      Se entiende mejor con su [[semivida]]: el número de pasos que tarda la varianza en recorrer la mitad del camino de vuelta a su nivel de largo plazo. Con persistencia 0,97 son 23 pasos; con 0,99, 69; con 0,995, 138.

      Valores entre 0,95 y 0,99 son normales en datos diarios. Si la persistencia llega a 1 o la supera, no hay [[volatilidad_largo_plazo|volatilidad de largo plazo]]: los shocks de volatilidad son permanentes, como en el [[ewma|EWMA]]. Una persistencia estimada muy cerca de 1 es a menudo el síntoma de un cambio de régimen dentro de la muestra (por ejemplo, antes y después de 2021), no de una memoria realmente infinita.
    `,
    formula: String.raw`\text{semivida de la volatilidad} = \frac{\ln 0{,}5}{\ln(\alpha+\beta)}\ \text{pasos}`,
    seeAlso: ['garch', 'volatilidad_largo_plazo', 'semivida', 'ewma'],
    group: 'volatilidad',
  },

  volatilidad_largo_plazo: {
    term: 'Volatilidad de largo plazo',
    aka: ['volatilidad incondicional', 'varianza de largo plazo'],
    short: 'El nivel al que regresa la volatilidad de un GARCH cuando pasan los episodios de calma o de tensión.',
    body: tx`
      En un [[garch|GARCH]] con [[persistencia]] menor que 1, la varianza tiene un nivel de equilibrio: $\bar\sigma^2 = \omega/(1-\alpha-\beta)$. Su raíz cuadrada, anualizada, es la volatilidad de largo plazo que muestra la app.

      Hay que distinguirla de la **volatilidad actual**, la que el modelo estima para el último dato. La simulación arranca en la actual y converge hacia la de largo plazo al ritmo que marca la persistencia. Si hoy el mercado está tenso (actual del 70 %, largo plazo del 45 %), las primeras semanas simuladas serán más volátiles que el resto.

      Compara ambas cifras antes de simular. Para un horizonte corto manda la actual; para uno largo, la de largo plazo. Y recuerda que esta última es el promedio de tu muestra: si el histórico está dominado por un periodo excepcional, lo estará también ella.
    `,
    formula: String.raw`\bar\sigma^2 = \frac{\omega}{1-\alpha-\beta}`,
    seeAlso: ['garch', 'persistencia', 'volatilidad_anualizada'],
    group: 'volatilidad',
  },

  gjr: {
    term: 'GJR-GARCH',
    aka: ['GJR', 'GARCH asimétrico', 'TGARCH', 'GJR-GARCH'],
    short: 'GARCH con un término extra que permite que los shocks negativos y positivos afecten de forma distinta a la volatilidad.',
    body: tx`
      El modelo de Glosten, Jagannathan y Runkle (1993) añade al [[garch|GARCH]] un parámetro, $\gamma$, que solo actúa cuando el shock anterior fue negativo. Un shock positivo eleva la varianza en proporción a $\alpha$; uno negativo, en proporción a $\alpha + \gamma$.

      Si $\gamma \gt 0$, las bajadas agitan más que las subidas: es el [[efecto_apalancamiento|efecto apalancamiento]] clásico de la bolsa. Si $\gamma \lt 0$, son las subidas las que agitan más, el efecto inverso habitual en energía. Si $\gamma$ no se distingue de cero (mira su [[error_estandar|error estándar]]), no hay asimetría y el GARCH simple basta.

      La [[persistencia]] es $\alpha + \beta + \gamma/2$, porque con innovaciones simétricas la mitad de los shocks son negativos. La varianza de largo plazo es $\omega/(1-\alpha-\beta-\gamma/2)$.
    `,
    formula: String.raw`\sigma_t^2 = \omega + \alpha\,\varepsilon_{t-1}^2 + \gamma\,\varepsilon_{t-1}^2\,\mathbf{1}[\varepsilon_{t-1} \lt 0] + \beta\,\sigma_{t-1}^2`,
    seeAlso: ['garch', 'egarch', 'efecto_apalancamiento', 'persistencia'],
    group: 'volatilidad',
  },

  egarch: {
    term: 'EGARCH',
    aka: ['GARCH exponencial'],
    short: 'Variante de GARCH que modeliza el logaritmo de la varianza. Admite asimetría y no necesita restricciones de signo.',
    body: tx`
      El EGARCH de Nelson (1991) escribe la ecuación para el **logaritmo** de la varianza. Así la varianza es siempre positiva sin imponer restricciones a los parámetros, y el efecto de los shocks es multiplicativo.

      Lectura de los parámetros, que no coincide con la del [[garch|GARCH]]:

      - $\beta$ es directamente la [[persistencia]]. Debe ser menor que 1 en valor absoluto.
      - $\alpha$ mide la reacción al **tamaño** del shock, sea cual sea su signo.
      - $\gamma$ mide la reacción al **signo**. Con la fórmula de la app, $\gamma \lt 0$ significa que las bajadas elevan más la volatilidad (apalancamiento clásico) y $\gamma \gt 0$ que la elevan más las subidas (efecto inverso, frecuente en energía). Es la convención contraria a la del [[gjr|GJR]].

      Los shocks entran estandarizados ($z_{t-1}$), no en bruto. El nivel de largo plazo del logaritmo de la varianza es $\omega/(1-\beta)$.
    `,
    formula: String.raw`\ln\sigma_t^2 = \omega + \beta\,\ln\sigma_{t-1}^2 + \alpha\big(|z_{t-1}| - \mathbb{E}|z|\big) + \gamma\,z_{t-1}`,
    seeAlso: ['garch', 'gjr', 'efecto_apalancamiento', 'persistencia'],
    group: 'volatilidad',
  },

  ewma: {
    term: 'EWMA',
    aka: ['media móvil con ponderación exponencial', 'RiskMetrics', 'suavizado exponencial'],
    short: 'Volatilidad calculada como media móvil que da más peso a los datos recientes. Un solo parámetro, lambda, fija la memoria.',
    body: tx`
      El EWMA actualiza la varianza en cada paso mezclando la de ayer con el shock de ayer al cuadrado: $\sigma_t^2 = \lambda\,\sigma_{t-1}^2 + (1-\lambda)\,\varepsilon_{t-1}^2$. Los datos pesan cada vez menos a medida que envejecen. Lo popularizó RiskMetrics en los años noventa con $\lambda = 0{,}94$ para datos diarios, que equivale a una memoria efectiva de unos 17 días (los pesos se reducen a la mitad cada 11).

      Su virtud es la sencillez: un solo parámetro, funciona con pocos datos y sigue de cerca el régimen actual.

      Su limitación es que **no tiene nivel de largo plazo**. Es un [[garch|GARCH]] con $\omega = 0$ y [[persistencia]] igual a 1: la volatilidad simulada no vuelve a ningún nivel normal, parte de la actual y vaga desde ahí. Para horizontes cortos es una buena opción. Para horizontes largos, si hoy la volatilidad es excepcional, proyecta esa excepción hacia todo el futuro; ahí un GARCH es más prudente.
    `,
    formula: String.raw`\sigma_t^2 = \lambda\,\sigma_{t-1}^2 + (1-\lambda)\,\varepsilon_{t-1}^2`,
    seeAlso: ['garch', 'persistencia', 'agrupamiento_volatilidad', 'volatilidad'],
    group: 'volatilidad',
  },
};

const MODELOS = {
  familia_dinamica: {
    term: 'Familia dinámica',
    aka: ['modelo por bloques', 'los bloques del modelo'],
    short: 'El marco común de los modelos de la app: transformación, estacionalidad, media, volatilidad e innovaciones, con saltos opcionales.',
    body: tx`
      En lugar de ofrecer una lista cerrada de modelos con nombre propio, la app los construye todos con las mismas piezas. Cada modelo es la respuesta a cinco preguntas:

      - **Transformación**: ¿trabajo con el precio o con su [[transformacion_log|logaritmo]]?
      - **Estacionalidad**: ¿hay un patrón de [[estacionalidad|calendario]] que descontar?
      - **Media**: ¿la serie vaga libremente ([[paseo_aleatorio|paseo aleatorio]]) o vuelve a un nivel ([[reversion_media|reversión]])?
      - **Volatilidad**: ¿es constante o cambia en el tiempo ([[ewma|EWMA]], [[garch|GARCH]], [[gjr|GJR]], [[egarch|EGARCH]])?
      - **Innovaciones**: ¿qué forma tienen los shocks ([[distribucion_normal|normal]], [[t_student|t]], [[distribucion_empirica|empírica]])? Y, si la volatilidad es constante, ¿hay además [[salto|saltos]]?

      Los modelos clásicos son combinaciones concretas: el [[gbm|browniano geométrico]] es logaritmo, paseo aleatorio, volatilidad constante y normal; el de [[schwartz|Schwartz]], lo mismo con reversión. Verlos así ayuda a entender qué supone cada uno y a cambiar una sola pieza cuando los diagnósticos lo piden.

      Aparte queda una decisión que no sale de los datos: hacia dónde apunta el centro de la simulación, la [[senda_central|senda central]] ([[deriva]] histórica, nula, manual o [[anclaje_curva|anclada a una curva]]).

      Dos restricciones de la app: la estacionalidad exige media con reversión, y los saltos exigen volatilidad constante.
    `,
    formula: String.raw`\begin{aligned} x_t &= g(y_t), \quad g = \ln \text{ o identidad} \\ x_t &= s(\tau_t) + u_t \\ u_t &= c + \phi\,u_{t-1} + \varepsilon_t \\ \varepsilon_t &= \sigma_t\,z_t + J_t \end{aligned}`,
    seeAlso: ['transformacion_log', 'estacionalidad', 'ar1', 'garch', 'innovacion', 'senda_central'],
    group: 'modelos',
  },

  ar1: {
    term: 'AR(1)',
    aka: ['autorregresivo de orden 1', 'ecuación de la media'],
    short: 'Modelo en el que el valor de hoy es una fracción phi del de ayer más un shock. Con phi menor que 1 hay reversión; con phi igual a 1, paseo aleatorio.',
    body: tx`
      El AR(1) es la ecuación de la media de la [[familia_dinamica|familia dinámica]]: $u_t = c + \phi\,u_{t-1} + \varepsilon_t$. Un solo número, $\phi$, resume la memoria de la serie.

      - Con $\phi = 1$ (opción **rw**) es un [[paseo_aleatorio|paseo aleatorio]]: los shocks son permanentes y $c$ es la [[deriva]].
      - Con $|\phi| \lt 1$ (opción **ar1**) hay [[reversion_media|reversión a la media]]: cada paso se conserva una fracción $\phi$ de la desviación respecto al [[nivel_largo_plazo|nivel de largo plazo]] $\theta = c/(1-\phi)$.

      Las magnitudes derivadas se leen mejor que $\phi$: la [[semivida]], $-\ln 2/\ln\phi$ pasos, y la dispersión de largo plazo, $\sigma/\sqrt{1-\phi^2}$. Con $\phi = 0{,}95$ esa dispersión es 3,2 veces la volatilidad de un paso; con $\phi = 0{,}99$, 7,1 veces.

      Es la versión en tiempo discreto del proceso de [[ornstein_uhlenbeck|Ornstein-Uhlenbeck]], con $\phi = e^{-\kappa\,\Delta t}$.
    `,
    formula: String.raw`u_t = c + \phi\,u_{t-1} + \varepsilon_t, \qquad \theta = \frac{c}{1-\phi}, \qquad \operatorname{Var}(u) = \frac{\sigma^2}{1-\phi^2}`,
    seeAlso: ['reversion_media', 'semivida', 'nivel_largo_plazo', 'ornstein_uhlenbeck', 'paseo_aleatorio'],
    group: 'modelos',
  },

  gbm: {
    term: 'Movimiento browniano geométrico',
    aka: ['GBM', 'geometric Brownian motion', 'modelo lognormal'],
    short: 'El modelo clásico de precios: el logaritmo del precio es un paseo aleatorio con volatilidad constante y shocks normales.',
    body: tx`
      El browniano geométrico supone que los [[rendimiento_log|rendimientos logarítmicos]] son independientes, [[distribucion_normal|normales]] y de [[volatilidad]] constante. El precio resultante es [[lognormal|lognormal]]: siempre positivo y con incertidumbre que crece con la raíz del tiempo. Es la hipótesis que hay detrás de las fórmulas de Black-Scholes y Black-76.

      En la app es la combinación logaritmo, paseo aleatorio, volatilidad constante e innovaciones normales. Tiene dos parámetros: la deriva y la volatilidad.

      Es un buen punto de partida para precios de [[futuro|futuros]] y un mal modelo para [[precio_spot|precios spot]] de energía: no tiene [[reversion_media|reversión]], ni [[estacionalidad]], ni [[agrupamiento_volatilidad|rachas de volatilidad]], ni [[colas_gruesas|colas gruesas]]. Úsalo como referencia contra la que comparar modelos más ricos y deja que los diagnósticos te digan qué pieza cambiar.
    `,
    formula: String.raw`\ln y_t = \ln y_{t-1} + c + \sigma\,z_t, \qquad z_t \sim \mathcal{N}(0,1)`,
    seeAlso: ['paseo_aleatorio', 'lognormal', 'familia_dinamica', 'raiz_tiempo'],
    group: 'modelos',
  },

  ornstein_uhlenbeck: {
    term: 'Proceso de Ornstein-Uhlenbeck',
    aka: ['OU', 'proceso de Vasicek', 'reversión a la media en tiempo continuo', 'Ornstein-Uhlenbeck'],
    short: 'El modelo básico de reversión a la media: la variable es atraída hacia un nivel con una fuerza proporcional a la distancia.',
    body: tx`
      El proceso de Ornstein-Uhlenbeck describe una variable sujeta por un muelle a su [[nivel_largo_plazo|nivel de largo plazo]] $\theta$: cuanto más se aleja, más fuerte es la atracción. La velocidad $\kappa$ fija la rigidez del muelle.

      Observado a intervalos regulares es exactamente un [[ar1|AR(1)]] con $\phi = e^{-\kappa\,\Delta t}$, que es como lo estima la app (media **ar1**, volatilidad constante). De $\phi$ se obtienen $\kappa$ y la [[semivida]], $\ln 2/\kappa$.

      Sin transformación, los shocks son aditivos y la variable puede cruzar el cero: es adecuado para spreads, tipos de interés y precios que pueden ser [[precios_negativos|negativos]]. Aplicado al logaritmo del precio es el modelo de [[schwartz|Schwartz de un factor]].

      Su rasgo distintivo: la incertidumbre a largo plazo está acotada. Las bandas del [[abanico|abanico]] se abren durante unas pocas semividas y después quedan planas.
    `,
    formula: String.raw`dX_t = \kappa\,(\theta - X_t)\,dt + \sigma\,dW_t \qquad\Longleftrightarrow\qquad \phi = e^{-\kappa\,\Delta t}`,
    seeAlso: ['reversion_media', 'ar1', 'schwartz', 'semivida'],
    group: 'modelos',
  },

  schwartz: {
    term: 'Modelo de Schwartz de un factor',
    aka: ['Schwartz 1997', 'reversión a la media en logaritmos', 'OU exponencial', 'modelo de Schwartz'],
    short: 'Reversión a la media aplicada al logaritmo del precio: el precio vuelve a un nivel de equilibrio y nunca es negativo.',
    body: tx`
      Eduardo Schwartz (1997) propuso para las materias primas que sea el **logaritmo** del precio spot el que siga un proceso de [[ornstein_uhlenbeck|Ornstein-Uhlenbeck]]. Combina lo que se espera de un precio físico: [[reversion_media|vuelve]] hacia un nivel marcado por los costes de producción, es siempre positivo y sus shocks son proporcionales al nivel.

      En la app es logaritmo, media **ar1** y volatilidad constante. El nivel de largo plazo se estima en logaritmos: $e^{\theta}$ es la mediana de equilibrio del precio.

      Es el punto de partida natural para precios spot o de entrega próxima de gas, petróleo o CO₂ cuando los contrastes indican reversión. Sus limitaciones: con un solo factor, todo shock acaba deshaciéndose, así que el modelo no admite cambios duraderos del nivel de equilibrio. Si lo que modelizas es la cotización de un [[futuro]] lejano, cuyos movimientos sí son permanentes, un [[paseo_aleatorio|paseo aleatorio]] lo describe mejor.
    `,
    formula: String.raw`\ln y_t = \theta + \phi\,(\ln y_{t-1} - \theta) + \sigma\,z_t`,
    seeAlso: ['ornstein_uhlenbeck', 'reversion_media', 'transformacion_log', 'gbm', 'precio_spot'],
    group: 'modelos',
  },

  merton: {
    term: 'Difusión con saltos de Merton',
    aka: ['jump diffusion', 'modelo de Merton', 'difusión con saltos', 'Merton'],
    short: 'Un browniano geométrico al que se añaden saltos ocasionales de tamaño aleatorio, que llegan según un proceso de Poisson.',
    body: tx`
      Robert Merton (1976) añadió al [[gbm|browniano geométrico]] un segundo tipo de shock: [[salto|saltos]] raros y grandes que llegan al azar. El precio se mueve casi siempre con una volatilidad moderada y, de vez en cuando, da un salto.

      En la app, el componente de saltos tiene tres parámetros: la frecuencia $\lambda_J$ (saltos esperados por paso, que se muestra como saltos por año), el tamaño medio $\mu_J$ y la dispersión del tamaño $\sigma_J$. En cada paso se sortea cuántos saltos hay con una distribución de Poisson y, si hay alguno, su tamaño con una normal. Con transformación logarítmica, un salto de $+0{,}40$ multiplica el precio por 1,5.

      Los saltos solo se pueden combinar con volatilidad constante. Son dos explicaciones rivales de las [[colas_gruesas|colas gruesas]]: los saltos las atribuyen a sucesos aislados; el [[garch|GARCH]], a rachas de volatilidad alta. Con [[paseo_aleatorio|paseo aleatorio]] el efecto del salto es permanente; con [[reversion_media|reversión a la media]] se deshace, y eso reproduce los picos del spot eléctrico.
    `,
    formula: String.raw`\varepsilon_t = \sigma\,z_t + \sum_{k=1}^{N_t}\xi_k, \qquad N_t \sim \text{Poisson}(\lambda_J), \quad \xi_k \sim \mathcal{N}(\mu_J,\,\sigma_J^2)`,
    seeAlso: ['salto', 'gbm', 'colas_gruesas', 'reversion_media'],
    group: 'modelos',
  },

  salto: {
    term: 'Salto',
    aka: ['spike', 'pico de precio', 'jump'],
    short: 'Un movimiento brusco y aislado, mucho mayor que los habituales, que no encaja en la volatilidad normal de la serie.',
    body: tx`
      Un salto es un cambio de precio de otra escala: una avería de una central, una ola de frío, una decisión regulatoria. En el spot eléctrico son frecuentes los **picos** (*spikes*): el precio se dispara unas horas o unos días y vuelve.

      El diagnóstico los detecta contando los movimientos que superan un umbral de varias desviaciones típicas y comparando ese recuento con el que daría una distribución normal. Si hay muchos más de los esperables, propone activar el componente de saltos ([[merton|difusión con saltos]]).

      Dos precisiones. Un pico que sube y baja son, para el modelo, un salto hacia arriba seguido de una [[reversion_media|reversión]] rápida; por eso en spot los saltos se combinan con la media **ar1**. Y no todo movimiento grande es un salto: si los movimientos grandes llegan en rachas, lo que hay es [[agrupamiento_volatilidad|agrupamiento de volatilidad]] y lo indicado es un [[garch|GARCH]].

      Una limitación de la app que debes conocer: los saltos de cada variable se simulan por separado. No ocurren a la vez en dos variables salvo por casualidad, aunque en la realidad un pico del gas arrastre a la electricidad.
    `,
    seeAlso: ['merton', 'colas_gruesas', 'reversion_media', 'precio_spot'],
    group: 'modelos',
  },

  maxima_verosimilitud: {
    term: 'Máxima verosimilitud',
    aka: ['MLE', 'maximum likelihood', 'calibración'],
    short: 'Método de calibración: se eligen los parámetros con los que el modelo habría dado la mayor probabilidad a los datos observados.',
    body: tx`
      Calibrar es encontrar los parámetros del modelo que mejor explican tu histórico. La máxima verosimilitud lo hace así: para cada juego de parámetros calcula la probabilidad que el modelo asignaba a lo que ocurrió, y se queda con el juego que la hace máxima.

      Tiene buenas propiedades. Con muestras grandes es el método más preciso disponible, proporciona el [[error_estandar|error estándar]] de cada parámetro y sirve para todos los modelos de la [[familia_dinamica|familia dinámica]], lo que permite compararlos con [[aic|AIC]] y [[bic|BIC]].

      Dos cosas que vigilar. La búsqueda es numérica y puede no converger; la app avisa cuando ocurre, y entonces el modelo no es de fiar. Y un parámetro pegado al límite de lo admisible (una [[persistencia]] de 0,999, unos grados de libertad de 2,1) suele indicar que el modelo no encaja con los datos o que la muestra es corta.
    `,
    formula: String.raw`\hat\theta = \arg\max_{\theta}\ \sum_{t}\ln f(\varepsilon_t \mid \text{pasado};\ \theta)`,
    seeAlso: ['log_verosimilitud', 'aic', 'bic', 'error_estandar', 'incertidumbre_parametros'],
    group: 'modelos',
  },

  log_verosimilitud: {
    term: 'Log-verosimilitud',
    aka: ['logLik', 'log-likelihood'],
    short: 'La medida de ajuste que maximiza la calibración: el logaritmo de la probabilidad que el modelo da a los datos. Mayor es mejor.',
    body: tx`
      La log-verosimilitud suma, observación a observación, el logaritmo de la densidad que el modelo asignaba a lo que ocurrió. Su valor absoluto no significa nada; lo que cuenta es la **diferencia** entre modelos ajustados a los mismos datos.

      Tiene una trampa: añadir parámetros nunca la empeora. Un modelo más complejo siempre ajusta igual o mejor el pasado, aunque lo que capture sea ruido. Por eso no se comparan log-verosimilitudes directamente, sino criterios que penalizan el número de parámetros: [[aic|AIC]] y [[bic|BIC]].

      Solo es comparable entre modelos calibrados sobre la misma serie, el mismo tramo de fechas y la misma escala. La de un modelo en logaritmos y la de uno en niveles no se pueden comparar sin corregir el cambio de escala.
    `,
    formula: String.raw`\ln L = -\frac{1}{2}\sum_{t}\left[\ln(2\pi\,\sigma_t^2) + \frac{\varepsilon_t^2}{\sigma_t^2}\right] \quad \text{(innovaciones normales)}`,
    seeAlso: ['maxima_verosimilitud', 'aic', 'bic'],
    group: 'modelos',
  },

  aic: {
    term: 'AIC',
    aka: ['criterio de información de Akaike'],
    short: 'Criterio para comparar modelos que premia el ajuste y penaliza cada parámetro añadido. El más bajo es el preferido.',
    body: tx`
      El AIC resta a la bondad de ajuste un coste por complejidad: $\text{AIC} = 2k - 2\ln L$, con $k$ el número de parámetros. Entre varios modelos calibrados sobre los mismos datos se prefiere el de AIC **más bajo**.

      Cómo leer las diferencias: menos de 2 puntos, los modelos son prácticamente equivalentes y conviene el más sencillo; entre 4 y 7, hay una preferencia apreciable; más de 10, el peor modelo queda descartado.

      El AIC busca el modelo que mejor predice, y tiende a aceptar algún parámetro de más. El [[bic|BIC]] penaliza con más dureza y tiende a elegir modelos más simples. Cuando coinciden, la elección es clara. Cuando discrepan, la diferencia entre los candidatos es pequeña y deciden la validación y el [[backtesting]].

      Ninguno de los dos dice si un modelo es **bueno**: solo cuál es el menos malo de la lista.
    `,
    formula: String.raw`\text{AIC} = 2k - 2\ln L`,
    seeAlso: ['bic', 'log_verosimilitud', 'sobreajuste', 'backtesting'],
    group: 'modelos',
  },

  bic: {
    term: 'BIC',
    aka: ['criterio de información bayesiano', 'criterio de Schwarz'],
    short: 'Como el AIC, pero con una penalización por parámetro que crece con el tamaño de la muestra. Favorece modelos más sencillos.',
    body: tx`
      El BIC cambia la penalización del [[aic|AIC]]: cada parámetro cuesta $\ln n$ en lugar de 2, donde $n$ es el número de observaciones. Con más de 7 datos ya penaliza más que el AIC, y con 1.000 datos cada parámetro cuesta 6,9 puntos.

      Se interpreta igual: menor es mejor, y solo se compara entre modelos ajustados a los mismos datos. Su sesgo es el contrario al del AIC: prefiere quedarse corto de parámetros antes que pasarse.

      En la práctica, si el BIC acepta un bloque adicional (pasar de volatilidad constante a GARCH, de normal a t), la mejora es sólida. Si solo lo acepta el AIC, es marginal.
    `,
    formula: String.raw`\text{BIC} = k\,\ln n - 2\ln L`,
    seeAlso: ['aic', 'log_verosimilitud', 'sobreajuste'],
    group: 'modelos',
  },

  sobreajuste: {
    term: 'Sobreajuste',
    aka: ['overfitting', 'sobreparametrización'],
    short: 'El modelo se adapta tan bien al histórico que acaba describiendo su ruido, y falla al aplicarlo a datos nuevos.',
    body: tx`
      Un modelo con muchos parámetros puede reproducir casi cualquier pasado. El problema es que parte de ese pasado fue casualidad, y lo que se aprende de la casualidad no se repite.

      Señales de sobreajuste: parámetros con [[error_estandar|errores estándar]] tan grandes como el propio valor, estimaciones que cambian mucho al mover unas semanas el tramo de fechas, un modelo complejo que gana en [[aic|AIC]] por poco y pierde en [[bic|BIC]], y sobre todo un ajuste excelente dentro de la muestra con mala [[cobertura|cobertura]] en el [[backtesting]].

      La defensa es la sobriedad. Añade un bloque al modelo solo si un diagnóstico lo pide y los criterios de información lo confirman. Con pocos datos (unos cientos de observaciones o menos), los modelos sencillos suelen ganar fuera de la muestra aunque pierdan dentro.
    `,
    seeAlso: ['aic', 'bic', 'backtesting', 'fuera_de_muestra', 'riesgo_modelo'],
    group: 'modelos',
  },

  incertidumbre_parametros: {
    term: 'Incertidumbre de parámetros',
    aka: ['riesgo de estimación', 'error de estimación'],
    short: 'Los parámetros calibrados son estimaciones con error. La simulación los usa como si fueran exactos, así que sus bandas son algo optimistas.',
    body: tx`
      La volatilidad, la velocidad de reversión o la correlación que usa la simulación no son los valores verdaderos: son estimaciones hechas con una muestra finita, cada una con su [[error_estandar|error estándar]].

      La app simula con las estimaciones puntuales. No propaga su incertidumbre. Las bandas que ves reflejan el azar del mercado **dado** el modelo, no la duda sobre el propio modelo, y por tanto la incertidumbre real es algo mayor que la simulada. El efecto es pequeño con históricos largos y apreciable con cortos.

      Cómo tenerla en cuenta: mira los errores estándar en la pestaña Modelo; repite la generación con los parámetros clave movidos a los extremos de su [[intervalo_confianza|intervalo de confianza]] (por ejemplo, la volatilidad un 20 % mayor) y observa cuánto cambian las bandas. Los parámetros peor determinados suelen ser la [[deriva]], el [[nivel_largo_plazo|nivel de largo plazo]] y todo lo que describe las colas.
    `,
    seeAlso: ['error_estandar', 'riesgo_modelo', 'intervalo_confianza', 'deriva'],
    group: 'modelos',
  },

  riesgo_modelo: {
    term: 'Riesgo de modelo',
    aka: ['model risk'],
    short: 'La posibilidad de que las trayectorias engañen porque el modelo no describe bien la realidad, por muy bien calculadas que estén.',
    body: tx`
      Toda trayectoria simulada es condicional a un modelo. El riesgo de modelo es lo que queda fuera: que la estructura elegida sea inadecuada, que los parámetros estén mal estimados ([[incertidumbre_parametros|incertidumbre de parámetros]]) o que el futuro no se parezca al periodo con el que se calibró.

      Lo tercero es lo más grave en energía. Un modelo calibrado con datos de 2015 a 2020 no contenía nada parecido a 2022. Ningún contraste estadístico protege contra un cambio de régimen que no está en la muestra.

      No se elimina, pero se gestiona:

      - Compara dos o tres modelos razonables y mira cuánto cambian las bandas. Esa diferencia es una medida honesta de lo que no sabes.
      - Valida con [[backtesting]], que mide el comportamiento con datos no usados al calibrar.
      - No te quedes solo con lo simulado: pregúntate qué escenario relevante no cabe en tu histórico.
      - Deja constancia de cada decisión. El informe metodológico existe para eso.
    `,
    seeAlso: ['incertidumbre_parametros', 'sobreajuste', 'backtesting'],
    group: 'modelos',
  },

  senda_central: {
    term: 'Senda central',
    aka: ['trayectoria central', 'escenario central'],
    short: 'La referencia determinista alrededor de la cual se simulan las desviaciones: adónde apunta la variable si no hay sorpresas.',
    body: tx`
      La simulación separa cada variable en dos partes: una senda central, fija e igual para todas las trayectorias, y una desviación aleatoria alrededor de ella. La senda central recoge lo previsible: la [[estacionalidad]] y la dirección que marca el modo de [[deriva]] (histórica, nula, manual o [[anclaje_curva|anclada a una curva]]).

      Con [[paseo_aleatorio|paseo aleatorio]], la senda parte del último dato y avanza con la deriva. Con [[reversion_media|reversión a la media]], la senda es el nivel hacia el que revierte la serie; las trayectorias parten del último dato y convergen hacia ella a la velocidad que marca $\phi$.

      No la confundas con la [[media]] de las trayectorias. Con transformación logarítmica, la senda central marca la **mediana** de la simulación (si los shocks son simétricos), y la media queda por encima. Si necesitas que sea la media la que coincida con tu curva, elige el anclaje a la media ([[correccion_convexidad|corrección de convexidad]]).

      Si el modelo tiene [[salto|saltos]], su efecto medio ya está incluido en la senda central: el componente de saltos que se simula está centrado en cero.
    `,
    formula: String.raw`x_k = m_k + d_k \qquad (m_k:\ \text{senda central},\quad d_k:\ \text{desviación simulada})`,
    seeAlso: ['deriva', 'anclaje_curva', 'correccion_convexidad', 'mediana', 'abanico'],
    group: 'simulacion',
  },
};

const DEPENDENCIA = {
  correlacion_pearson: {
    term: 'Correlación de Pearson',
    aka: ['correlación lineal', 'coeficiente de correlación', 'rho', 'Pearson'],
    short: 'Mide entre −1 y 1 la fuerza de la relación lineal entre dos variables. Es sensible a los valores extremos.',
    body: tx`
      La correlación de Pearson dice cuánto tienden dos variables a moverse a la vez y en proporción. Vale 1 si se mueven en perfecta proporción directa, $-1$ si lo hacen en sentido contrario y 0 si no hay relación lineal.

      Es la que entra en la fórmula de la [[varianza]] de una suma, y por eso gobierna cuánto se compensan dos variables: con correlación 0,9 sus movimientos casi se suman; con correlación $-0{,}5$ se compensan en buena parte.

      Dos advertencias. Unos pocos días extremos pueden dominarla: una sola jornada en la que gas y electricidad se disparan juntos puede subirla varias décimas. Para eso están las correlaciones de rangos, [[correlacion_spearman|Spearman]] y [[correlacion_kendall|Kendall]]. Y solo mide relación lineal: una correlación baja no garantiza independencia ([[correlacion_vs_dependencia|correlación frente a dependencia]]).

      En la app se calcula sobre los [[residuo_estandarizado|residuos estandarizados]] de cada variable, no sobre los precios.
    `,
    formula: String.raw`\rho = \frac{\operatorname{Cov}(X,Y)}{\sigma_X\,\sigma_Y}`,
    seeAlso: ['correlacion_spearman', 'correlacion_kendall', 'correlacion_vs_dependencia', 'varianza'],
    group: 'dependencia',
  },

  correlacion_spearman: {
    term: 'Correlación de Spearman',
    aka: ['correlación de rangos', 'rho de Spearman', 'Spearman'],
    short: 'La correlación de Pearson calculada sobre las posiciones ordenadas de los datos. Mide relación monótona y resiste los valores extremos.',
    body: tx`
      Spearman sustituye cada valor por su puesto en la clasificación (el menor es el 1, el siguiente el 2…) y calcula la [[correlacion_pearson|correlación de Pearson]] entre los puestos. El resultado mide si, cuando una variable sube, la otra tiende a subir, sin exigir que lo haga en proporción.

      Como solo importa el orden, un día extremo cuenta igual que cualquier otro: no puede dominar el cálculo. Con shocks de [[colas_gruesas|colas gruesas]] es una estimación más estable que Pearson.

      Para usarla en una [[copula_gaussiana|cópula gaussiana]] se traduce al parámetro de correlación de la cópula con $\rho = 2\sin(\pi\,\rho_S/6)$. La corrección es pequeña: 0,50 pasa a 0,52.
    `,
    formula: String.raw`\rho = 2\,\sin\!\left(\frac{\pi\,\rho_S}{6}\right)`,
    seeAlso: ['correlacion_pearson', 'correlacion_kendall', 'copula_gaussiana', 'matriz_psd'],
    group: 'dependencia',
  },

  correlacion_kendall: {
    term: 'Tau de Kendall',
    aka: ['correlación de Kendall', 'tau', 'Kendall'],
    short: 'Medida de dependencia por rangos: proporción de pares de observaciones que se ordenan igual en ambas variables menos la de los que se ordenan al revés.',
    body: tx`
      Kendall compara las observaciones por parejas. Un par de días es **concordante** si el día en que la primera variable fue mayor también lo fue la segunda, y discordante si ocurrió lo contrario. Tau es la proporción de pares concordantes menos la de discordantes.

      Como [[correlacion_spearman|Spearman]], es robusta frente a extremos y no cambia si transformas las variables de forma monótona (logaritmos, por ejemplo). Su escala es distinta: para la misma dependencia, tau sale más baja que Pearson o Spearman. Una tau de 0,33 corresponde a una correlación de 0,50.

      Su ventaja es teórica: la conversión $\rho = \sin(\pi\tau/2)$ es exacta tanto para la [[copula_gaussiana|cópula gaussiana]] como para la [[copula_t|cópula t]]. Por eso es el método más coherente cuando vas a usar una cópula t.
    `,
    formula: String.raw`\tau = \frac{\text{concordantes} - \text{discordantes}}{n(n-1)/2}, \qquad \rho = \sin\!\left(\frac{\pi\,\tau}{2}\right)`,
    seeAlso: ['correlacion_spearman', 'correlacion_pearson', 'copula_t', 'copula_gaussiana'],
    group: 'dependencia',
  },

  correlacion_vs_dependencia: {
    term: 'Correlación frente a dependencia',
    aka: ['dependencia no lineal'],
    short: 'La correlación resume la dependencia en un número, pero dos pares de variables con la misma correlación pueden comportarse muy distinto en los extremos.',
    body: tx`
      Dos variables son **independientes** si conocer una no dice nada sobre la otra. La correlación es solo un resumen de la dependencia: mide su parte lineal (Pearson) o monótona (Spearman, Kendall).

      De ahí salen dos avisos. Correlación cero no implica independencia: la volatilidad de dos mercados puede subir a la vez aunque el signo de sus movimientos no tenga relación. Y la misma correlación es compatible con estructuras muy diferentes. Dos mercados con correlación 0,5 pueden moverse juntos de forma parecida todos los días, o apenas tener relación en días normales y dispararse juntos en las crisis. Las trayectorias conjuntas que salen de un caso y del otro no se parecen.

      Esa diferencia es la [[dependencia_colas|dependencia en colas]], y la estructura completa de la dependencia es la [[copula|cópula]]. En la app eliges ambas cosas por separado: la matriz de correlación fija la intensidad media y el tipo de cópula, lo que ocurre en los extremos.
    `,
    seeAlso: ['copula', 'dependencia_colas', 'correlacion_pearson'],
    group: 'dependencia',
  },

  correlacion_movil: {
    term: 'Correlación móvil',
    aka: ['rolling correlation', 'correlación en ventana'],
    short: 'La correlación calculada sobre una ventana de datos recientes que se va desplazando. Muestra si la relación es estable en el tiempo.',
    body: tx`
      La correlación móvil recalcula la correlación con, por ejemplo, las últimas 90 observaciones, y repite el cálculo avanzando un paso cada vez. El resultado es una serie que enseña cómo ha cambiado la relación entre dos variables.

      Sirve para comprobar la hipótesis que hay detrás de la simulación: que **una sola** matriz de correlación describe todo el horizonte. Si la correlación entre gas y electricidad osciló entre 0,2 y 0,8 según el año, la cifra media de 0,5 es una simplificación que conviene conocer.

      Léela con cautela. Una ventana corta produce oscilaciones que son puro ruido: con 60 datos y correlación verdadera de 0,5, la estimación se mueve con facilidad entre 0,3 y 0,7. Busca cambios sostenidos durante varias ventanas, no dientes de sierra.

      Si la relación ha cambiado de forma duradera, decide qué periodo representa mejor el futuro y, si hace falta, edita la matriz a mano.
    `,
    seeAlso: ['correlacion_pearson', 'matriz_psd', 'riesgo_modelo'],
    group: 'dependencia',
  },

  copula: {
    term: 'Cópula',
    aka: ['copula', 'estructura de dependencia'],
    short: 'La pieza que describe cómo se mueven juntas varias variables, separada de la distribución de cada una por su lado.',
    body: tx`
      Una distribución conjunta tiene dos ingredientes: cómo se comporta cada variable por separado (sus distribuciones **marginales**) y cómo se combinan. La cópula es el segundo ingrediente aislado del primero. El teorema de Sklar garantiza que esa separación siempre es posible.

      La utilidad práctica es enorme. Puedes modelizar el gas con un GARCH y colas t, la electricidad con reversión y saltos, y después «pegar» sus shocks con una cópula sin tocar ninguno de los dos modelos.

      En la app funciona así: se generan sorteos dependientes en una escala común de probabilidades, de 0 a 1, y cada variable los convierte en shocks con su propia distribución. La cópula decide qué tipo de dependencia hay en esa escala común:

      - [[copula_gaussiana|Gaussiana]]: la de una normal multivariante. Sin dependencia en los extremos.
      - [[copula_t|t de Student]]: añade [[dependencia_colas|dependencia en colas]].
      - Remuestreo histórico conjunto: no supone ninguna forma; reutiliza fechas completas del pasado ([[bootstrap]]).
    `,
    formula: String.raw`F(x_1,\dots,x_d) = C\big(F_1(x_1),\dots,F_d(x_d)\big)`,
    seeAlso: ['copula_gaussiana', 'copula_t', 'dependencia_colas', 'correlacion_vs_dependencia'],
    group: 'dependencia',
  },

  copula_gaussiana: {
    term: 'Cópula gaussiana',
    aka: ['cópula normal'],
    short: 'La estructura de dependencia de una normal multivariante. Queda definida por la matriz de correlación y no tiene dependencia en colas.',
    body: tx`
      La cópula gaussiana es la opción estándar. Se generan normales correlacionadas con la matriz $R$ (mediante la [[cholesky|descomposición de Cholesky]]), se convierten en probabilidades y cada variable las transforma con su propia distribución. Si las innovaciones de todas las variables son normales, el resultado es exactamente una normal multivariante.

      Su único parámetro es la matriz de correlación, lo que la hace fácil de estimar y de explicar.

      Su debilidad está en los extremos: **no tiene [[dependencia_colas|dependencia en colas]]**. Con cualquier correlación menor que 1, cuanto más extremo es el movimiento de una variable, menos probable es que la otra la acompañe con un movimiento igual de extremo. En las crisis reales ocurre lo contrario: todo cae o sube a la vez. Si lo que vas a hacer con las trayectorias depende de que varias variables se muevan mucho al mismo tiempo, la cópula gaussiana genera esos episodios con menos frecuencia de la real y conviene comparar con la [[copula_t|cópula t]].
    `,
    formula: String.raw`g \sim \mathcal{N}(0, R), \qquad u_j = \Phi(g_j), \qquad z_j = Q_j(u_j)`,
    seeAlso: ['copula', 'copula_t', 'dependencia_colas', 'cholesky'],
    group: 'dependencia',
  },

  copula_t: {
    term: 'Cópula t',
    aka: ['cópula t de Student'],
    short: 'Como la gaussiana, pero con un parámetro extra, los grados de libertad, que hace más probables los movimientos extremos simultáneos.',
    body: tx`
      La cópula t usa la misma matriz de correlación que la [[copula_gaussiana|gaussiana]] y añade un parámetro, los grados de libertad $\nu$. La construcción explica su efecto: en cada paso, todas las normales correlacionadas se dividen por un **mismo** factor aleatorio. Cuando ese factor es pequeño, todas las variables reciben a la vez un shock amplificado.

      El resultado es [[dependencia_colas|dependencia en colas]], igual en la cola de las subidas que en la de las bajadas, y mayor cuanto menor es $\nu$. Con correlación 0,5, la probabilidad límite de extremo conjunto es 0 con la gaussiana, 0,12 con $\nu = 8$ y 0,25 con $\nu = 4$. Con $\nu$ por encima de 30 es prácticamente gaussiana.

      Incluso con correlación cero mantiene algo de dependencia en los extremos: las variables no se mueven en la misma dirección, pero sí tienen días grandes a la vez.

      La app estima $\nu$ por máxima verosimilitud y lo compara con la gaussiana. El parámetro de la cópula es independiente de los grados de libertad de las innovaciones de cada variable: uno describe los extremos conjuntos; los otros, los de cada serie.
    `,
    formula: String.raw`\lambda = 2\,t_{\nu+1}\!\left(-\sqrt{\frac{(\nu+1)(1-\rho)}{1+\rho}}\right)`,
    seeAlso: ['copula_gaussiana', 'dependencia_colas', 't_student', 'correlacion_kendall'],
    group: 'dependencia',
  },

  dependencia_colas: {
    term: 'Dependencia en colas',
    aka: ['tail dependence', 'dependencia extrema'],
    short: 'La tendencia de dos variables a sufrir movimientos extremos a la vez, más allá de lo que indica su correlación.',
    body: tx`
      La dependencia en colas responde a esta pregunta: si una variable tiene uno de sus peores días, ¿qué probabilidad hay de que la otra también lo tenga? El coeficiente teórico es el límite de esa probabilidad cuando «peor» se hace cada vez más extremo.

      Es lo que distingue dos variables que se compensan de verdad de dos que solo lo parecen en días normales. La [[copula_gaussiana|cópula gaussiana]] tiene coeficiente cero; la [[copula_t|cópula t]], positivo e igual en las dos colas.

      La app la mide de forma empírica al 5 %, por separado en cada cola: de las veces que el shock de una variable estuvo en su 5 % más bajo, en qué fracción lo estuvo también el de la otra (cola inferior), y lo mismo con el 5 % más alto (cola superior). Y lo compara con lo que daría una cópula gaussiana con la misma correlación. Con independencia sale 0,05; con una gaussiana de correlación 0,5, 0,24. Si observas 0,40, tus variables se acompañan en los extremos más de lo que la gaussiana reproduce.

      Es una estimación ruidosa, porque se apoya en pocas observaciones: con 1.000 datos, solo 50 están en la cola. Diferencias pequeñas respecto al valor gaussiano no significan nada.
    `,
    formula: String.raw`\lambda_L = \lim_{q \to 0^+} \Pr\big(U_2 \le q \mid U_1 \le q\big)`,
    seeAlso: ['copula_t', 'copula_gaussiana', 'correlacion_vs_dependencia'],
    group: 'dependencia',
  },

  matriz_psd: {
    term: 'Matriz semidefinida positiva',
    aka: ['PSD', 'matriz de correlación válida'],
    short: 'La condición que debe cumplir una matriz de correlación para ser coherente: que ninguna combinación de las variables tenga varianza negativa.',
    body: tx`
      No cualquier tabla de números entre $-1$ y 1 es una matriz de correlación posible. Las correlaciones se condicionan entre sí. Si A y B tienen correlación 0,9, y A y C también, entonces B y C no pueden tener $-0{,}9$: dos cosas que se parecen mucho a una tercera no pueden ser opuestas entre sí.

      La condición exacta es que la matriz sea **semidefinida positiva**: simétrica, con unos en la diagonal y sin autovalores negativos. Equivale a que ninguna combinación de esas variables tenga varianza negativa. Sin esa propiedad no existe la [[cholesky|descomposición de Cholesky]] y no se puede simular.

      Una matriz de Pearson estimada con las mismas fechas para todas las parejas siempre la cumple. Puede dejar de cumplirla cuando editas correlaciones a mano, cuando cada pareja se estima con un tramo distinto de datos o cuando se convierten correlaciones de rangos (Spearman, Kendall) al parámetro de la cópula.

      La app lo comprueba cada vez que cambias un valor. Si la matriz no es válida, te ofrece **repararla**: calcula la matriz de correlación válida más cercana a la tuya. Revisa después qué valores ha movido, porque el ajuste se reparte entre varias casillas.
    `,
    formula: String.raw`w^{\top} R\,w \ge 0 \quad \text{para todo vector } w`,
    seeAlso: ['cholesky', 'correlacion_pearson', 'copula_gaussiana'],
    group: 'dependencia',
  },

  cholesky: {
    term: 'Descomposición de Cholesky',
    aka: ['factorización de Cholesky', 'Cholesky'],
    short: 'La operación que convierte sorteos independientes en sorteos con la correlación deseada.',
    body: tx`
      Un generador de números aleatorios produce sorteos independientes. Para obtener shocks correlacionados se descompone la matriz de correlación como $R = L\,L^{\top}$, con $L$ triangular, y se multiplican los sorteos independientes por $L$.

      Con dos variables se ve la idea. El primer shock se usa tal cual. El segundo se construye mezclando el primero, con peso $\rho$, y un sorteo nuevo, con peso $\sqrt{1-\rho^2}$. Así comparte con el primero justo la parte necesaria para que su correlación sea $\rho$.

      Es un paso interno que no tienes que manejar. Lo que sí te afecta es su requisito: la matriz debe ser [[matriz_psd|semidefinida positiva]]. Si no lo es, la descomposición no existe.
    `,
    formula: String.raw`g_1 = e_1, \qquad g_2 = \rho\,e_1 + \sqrt{1-\rho^2}\;e_2`,
    seeAlso: ['matriz_psd', 'copula_gaussiana', 'monte_carlo'],
    group: 'dependencia',
  },
};

const SIMULACION = {
  monte_carlo: {
    term: 'Simulación de Monte Carlo',
    aka: ['Monte Carlo', 'simulación estocástica'],
    short: 'Método que genera al azar, según un modelo, muchos futuros posibles y estudia qué ocurre en ellos.',
    body: tx`
      Cuando una magnitud depende de varias variables inciertas, correlacionadas y a lo largo de muchos pasos, casi nunca existe una fórmula para su distribución. Monte Carlo evita la fórmula: sortea miles de [[trayectoria|trayectorias]] de las variables y deja que cualquier cálculo posterior se haga sobre ellas, trayectoria a trayectoria.

      Eso es lo que entrega esta app: las trayectorias. Sus ventajas: admite cualquier modelo, por rico que sea, y cualquier cálculo que quieras hacer después con las cifras (el precio medio de un trimestre, el ingreso de una planta, el coste de un contrato), y da la distribución completa, no solo una media y una desviación.

      Sus dos límites:

      - Todo lo que midas sobre las trayectorias es una estimación con [[error_monte_carlo|error de muestreo]], que disminuye con el número de trayectorias.
      - La simulación es fiel al modelo, no a la realidad. Si el modelo ignora algo, ninguna cantidad de trayectorias lo arregla. Eso es [[riesgo_modelo|riesgo de modelo]].
    `,
    seeAlso: ['trayectoria', 'semilla', 'error_monte_carlo', 'convergencia', 'riesgo_modelo'],
    group: 'simulacion',
  },

  trayectoria: {
    term: 'Trayectoria',
    aka: ['escenario', 'senda simulada', 'path'],
    short: 'Un futuro posible completo: la evolución simulada de todas las variables, paso a paso, hasta el horizonte.',
    body: tx`
      Cada trayectoria es una historia coherente de principio a fin. En ella, todas las variables evolucionan a la vez, con su [[copula|dependencia]]: en el paso 37 de la trayectoria 212, el gas, la electricidad y el CO₂ tienen cada uno un valor, y esos valores van juntos. Por eso las salidas llevan siempre el número de trayectoria: no mezcles el gas de una con la electricidad de otra.

      Ninguna trayectoria es una previsión. Lo que tiene valor es el conjunto: qué fracción de ellas supera un precio, cuánto vale el 5 % más bajo. Una petición típica tiene entre 1.000 y 10.000 trayectorias.

      En los gráficos de [[abanico|abanico]] verás unas pocas dibujadas sobre las bandas. Sirven para recordar que una trayectoria real es irregular, sube y baja, y **no** sigue la línea de un percentil: la banda del P95 no es un escenario, es el borde que en cada paso solo supera el 5 % de las trayectorias, y no son siempre las mismas.
    `,
    seeAlso: ['monte_carlo', 'abanico', 'semilla', 'horizonte'],
    group: 'simulacion',
  },

  semilla: {
    term: 'Semilla',
    aka: ['seed', 'semilla aleatoria'],
    short: 'El número que inicia el generador de números aleatorios. Con la misma semilla, la simulación da exactamente el mismo resultado.',
    body: tx`
      Los números «aleatorios» de un ordenador salen de una fórmula que parte de un número inicial, la semilla. Misma semilla y misma configuración producen exactamente las mismas [[trayectoria|trayectorias]].

      Eso es deliberado y útil. Permite **reproducir** un resultado meses después ([[reproducibilidad]]) y **comparar** dos configuraciones con los mismos sorteos: si cambias un parámetro y mantienes la semilla, la diferencia en el resultado se debe al parámetro, no al azar.

      Cambiar la semilla sirve para lo contrario: ver cuánto varía el resultado solo por azar. Si el P5 del precio a 90 días pasa de 24,1 a 24,9 €/MWh al cambiarla, esa diferencia es [[error_monte_carlo|error de Monte Carlo]] y la solución es pedir más trayectorias, no buscar la semilla que da el número que prefieres.

      En la app la semilla es un entero que forma parte de la [[receta]], junto con el [[philox|generador]] que la usa.
    `,
    seeAlso: ['philox', 'reproducibilidad', 'error_monte_carlo', 'receta'],
    group: 'simulacion',
  },

  error_monte_carlo: {
    term: 'Error de Monte Carlo',
    aka: ['error de simulación', 'error de muestreo'],
    short: 'La imprecisión de un resultado por haber simulado un número finito de trayectorias. Se reduce con la raíz del número de trayectorias.',
    body: tx`
      Una simulación con $N$ trayectorias es una muestra, y sus resultados tienen [[error_estandar|error estándar]]. Para la media es $s/\sqrt{N}$, con $s$ la desviación típica de los resultados. Si el precio simulado a 90 días tiene una desviación típica de 12 €/MWh y usas 5.000 trayectorias, su media tiene un error de unos 0,17 €/MWh.

      La raíz cuadrada manda: para reducir el error a la mitad hay que **cuadruplicar** las trayectorias.

      Los percentiles de las colas convergen más despacio que la media, porque se apoyan en pocas trayectorias. Con 5.000 trayectorias, por debajo del P1 solo quedan 50. Como orientación, con resultados de forma normal, el error del P5 es el doble del de la media y el del P1, casi cuatro veces; con colas gruesas, más.

      Este error es el único que se arregla con más cálculo. No lo confundas con la [[incertidumbre_parametros|incertidumbre de los parámetros]] ni con el [[riesgo_modelo|riesgo de modelo]], que no disminuyen por muchas trayectorias que simules: no tiene sentido afinar un percentil al tercer decimal si la volatilidad de entrada tiene un error del 10 %.
    `,
    formula: String.raw`\text{EE}(\bar x) = \frac{s}{\sqrt{N}}, \qquad \text{EE}(\hat q_p) \approx \frac{\sqrt{p\,(1-p)/N}}{f(q_p)}`,
    seeAlso: ['convergencia', 'semilla', 'error_estandar', 'monte_carlo'],
    group: 'simulacion',
  },

  convergencia: {
    term: 'Convergencia',
    aka: ['estabilidad de la simulación'],
    short: 'La estabilización de un resultado a medida que aumenta el número de trayectorias. Si la cifra aún se mueve, faltan trayectorias.',
    body: tx`
      Una estimación hecha con trayectorias (una media, un percentil) cambia según se van acumulando. Al principio oscila mucho; después se asienta. Eso es converger, y lo hace al ritmo de $1/\sqrt{N}$ que marca el [[error_monte_carlo|error de Monte Carlo]].

      Hay una prueba sencilla. Genera dos veces con [[semilla|semillas]] distintas y compara la cifra que te importa. Si la diferencia es mucho menor que la precisión que necesitas, el número de trayectorias basta. Si no, auméntalo: cuadruplicarlo reduce la diferencia a la mitad.

      La media y la mediana convergen pronto. Los percentiles extremos (P1, P99) tardan bastante más. Exige convergencia a la cifra que vayas a usar, no a la más fácil.
    `,
    seeAlso: ['error_monte_carlo', 'monte_carlo', 'semilla'],
    group: 'simulacion',
  },

  abanico: {
    term: 'Abanico de percentiles',
    aka: ['fan chart', 'gráfico de abanico', 'bandas de percentiles'],
    short: 'Gráfico que muestra, para cada paso del futuro, entre qué valores cae la variable simulada con distintas probabilidades.',
    body: tx`
      El abanico resume miles de trayectorias en unas bandas. En cada paso se ordenan los valores de todas las trayectorias y se dibujan sus [[percentil|percentiles]]: la línea central es la mediana (P50) y las bandas, cada vez más claras, abarcan del P25 al P75, del P10 al P90, del P5 al P95 y del P1 al P99.

      La forma del abanico describe el modelo. Bandas que se abren sin parar: [[paseo_aleatorio|paseo aleatorio]]. Bandas que se abren y luego quedan paralelas: [[reversion_media|reversión a la media]]. Bandas más anchas hacia arriba: escala logarítmica o saltos positivos. Ondulación regular: [[estacionalidad]].

      Una advertencia sobre su lectura. Las bandas se calculan **paso a paso**. Dicen dónde está la variable en una fecha dada, no cómo se comporta su promedio a lo largo del horizonte. El precio medio del trimestre tiene mucha menos dispersión que el precio de un día concreto, porque los días altos y bajos se compensan. Para la incertidumbre de un agregado, calcúlalo trayectoria a trayectoria con los datos exportados y mira su distribución; no lo deduzcas del abanico.
    `,
    seeAlso: ['percentil', 'trayectoria', 'intervalo_prediccion', 'senda_central'],
    group: 'simulacion',
  },

  bootstrap: {
    term: 'Bootstrap',
    aka: ['remuestreo con reposición', 'resampling'],
    short: 'Técnica que genera muestras nuevas sorteando, con reposición, entre los datos observados, sin suponer ninguna distribución.',
    body: tx`
      El bootstrap trata los datos observados como si fueran la población completa. Para generar un valor nuevo, elige uno de los observados al azar. Como se sortea con reposición, un mismo dato puede salir varias veces.

      Se usa para dos cosas. Para medir la precisión de un estadístico cuando no hay fórmula para su error. Y para simular sin imponer una distribución: en la app, las innovaciones [[distribucion_empirica|empíricas]] son un bootstrap de los [[residuo_estandarizado|residuos estandarizados]], y el modo de dependencia «remuestreo histórico conjunto» es un bootstrap de fechas completas.

      No lo confundas con el [[remuestreo|remuestreo]] de una serie a otra frecuencia, que comparte palabra en español y no tiene nada que ver.

      El bootstrap simple supone que los datos son independientes entre sí. Si queda dependencia temporal, hay que remuestrear por tramos: el [[bootstrap_bloques|bootstrap por bloques]].
    `,
    seeAlso: ['distribucion_empirica', 'simulacion_historica', 'fhs', 'bootstrap_bloques'],
    group: 'simulacion',
  },

  simulacion_historica: {
    term: 'Simulación histórica',
    aka: ['historical simulation', 'HS'],
    short: 'Simular el futuro reutilizando los cambios observados en el pasado, sin suponer ninguna distribución para ellos.',
    body: tx`
      La simulación histórica parte de una idea directa: lo que puede pasar mañana es lo que ha pasado algún día del histórico. Cada paso simulado aplica un cambio tomado al azar de los que se observaron.

      En la app es la combinación paseo aleatorio, volatilidad constante e innovaciones [[distribucion_empirica|empíricas]]. Para horizontes de varios pasos encadena cambios sorteados con reposición.

      Es fácil de explicar y respeta la asimetría y las colas reales. Tiene dos debilidades:

      - Todos los días del histórico pesan igual. Si la volatilidad de hoy es el doble que la media de la muestra, la simulación no se entera. La [[fhs|simulación histórica filtrada]] lo corrige.
      - No puede generar nada peor que lo peor de la muestra, y es muy sensible a qué tramo de fechas incluyes. Que 2022 esté o no en la ventana cambia el resultado por completo.
    `,
    seeAlso: ['fhs', 'bootstrap', 'distribucion_empirica', 'bootstrap_bloques'],
    group: 'simulacion',
  },

  fhs: {
    term: 'Simulación histórica filtrada',
    aka: ['FHS', 'filtered historical simulation'],
    short: 'Simulación histórica que primero descuenta la volatilidad de cada momento con un GARCH y luego remuestrea los shocks ya normalizados.',
    body: tx`
      La simulación histórica filtrada combina lo mejor de dos enfoques. Un [[garch|GARCH]] estima la volatilidad de cada día del histórico y cada residuo se divide por ella. Los [[residuo_estandarizado|residuos estandarizados]] resultantes son comparables entre épocas de calma y de crisis. Para simular, se sortean esos residuos y se multiplican por la volatilidad que el GARCH proyecta en cada paso.

      Así la forma de los shocks (asimetría, colas) viene de los datos, sin elegir distribución, y su tamaño se adapta al régimen actual y evoluciona de forma realista.

      En la app es paseo aleatorio, volatilidad GARCH e innovaciones empíricas. Es una opción muy sólida cuando tienes un histórico largo, de varios años de datos diarios. Con pocos datos hereda los problemas de ambos componentes: un GARCH mal determinado y unas colas empíricas con muy pocos puntos.
    `,
    seeAlso: ['simulacion_historica', 'garch', 'residuo_estandarizado', 'distribucion_empirica'],
    group: 'simulacion',
  },

  bootstrap_bloques: {
    term: 'Bootstrap por bloques',
    aka: ['block bootstrap', 'remuestreo por bloques'],
    short: 'Remuestreo que sortea tramos de fechas consecutivas en lugar de fechas sueltas, para conservar la dependencia entre días seguidos.',
    body: tx`
      El [[bootstrap|bootstrap]] simple baraja las fechas y destruye cualquier relación entre un día y el siguiente. Si los shocks conservan memoria (una racha de varios días de tensión, un efecto que tarda dos días en transmitirse del gas a la electricidad), esa información se pierde.

      El bootstrap por bloques sortea un punto de inicio y toma de ahí un tramo de varias fechas consecutivas; luego sortea otro tramo, y así hasta cubrir el horizonte. Dentro de cada bloque se conserva la secuencia real.

      En la app es el parámetro **longitud de bloque** del modo de dependencia «remuestreo histórico conjunto». Con longitud 1 se sortean fechas sueltas. Con longitud $L$ mayor, en cada paso se continúa con la fecha siguiente del histórico salvo que, con probabilidad $1/L$, se salte a una fecha nueva al azar: los bloques tienen longitud variable y duran $L$ pasos de media (es el llamado *bootstrap estacionario*). Auméntala si los [[residuo_estandarizado|residuos estandarizados]] muestran dependencia temporal que el modelo no ha eliminado. El coste: cuanto más largos los bloques, menos bloques distintos hay en el histórico y menos variedad tienen los escenarios.
    `,
    seeAlso: ['bootstrap', 'simulacion_historica', 'autocorrelacion'],
    group: 'simulacion',
  },
};

const VALIDACION = {
  backtesting: {
    term: 'Backtesting',
    aka: ['validación retrospectiva', 'prueba retrospectiva', 'validación fuera de muestra', 'backtest'],
    short: 'Comprobar el modelo contra el pasado: simular desde fechas antiguas usando solo los datos de entonces y comparar con lo que ocurrió.',
    body: tx`
      El backtesting pone al modelo en la situación en la que lo vas a usar. Se sitúa en una fecha del pasado, calibra solo con los datos anteriores, simula el horizonte elegido y compara la distribución prevista con el valor que realmente se observó. Luego avanza la fecha de origen y repite, decenas o cientos de veces.

      Es la prueba más exigente porque es [[fuera_de_muestra|fuera de muestra]]: un modelo puede ajustar muy bien los datos con los que se calibró y predecir mal.

      Qué se comprueba:

      - La [[cobertura|cobertura]]: si las horquillas del 90 % contuvieron el 90 % de los valores observados.
      - La frecuencia y el reparto de las **excepciones** (las veces que el valor real cayó fuera de la horquilla), con los contrastes de [[kupiec|Kupiec]] y [[christoffersen|Christoffersen]].
      - La forma completa de las distribuciones previstas, con el histograma [[pit|PIT]].

      Que un modelo pase el backtest significa que no hay pruebas de que falle en el periodo examinado. No garantiza el futuro, y con pocas fechas de origen casi cualquier modelo pasa.
    `,
    seeAlso: ['cobertura', 'kupiec', 'christoffersen', 'pit', 'fuera_de_muestra'],
    group: 'validacion',
  },

  cobertura: {
    term: 'Cobertura de un intervalo',
    aka: ['cobertura empírica', 'coverage', 'tasa de aciertos'],
    short: 'El porcentaje de veces que el valor observado cayó dentro de la horquilla prevista. Debe parecerse al nivel nominal del intervalo.',
    body: tx`
      Si tus horquillas del 90 % están bien calibradas, nueve de cada diez valores reales deben caer dentro. La cobertura empírica es la fracción que de verdad cayó dentro en el [[backtesting|backtest]].

      - Cobertura **menor** que la nominal (por ejemplo, 78 % frente a 90 %): las horquillas son demasiado estrechas. El modelo subestima la incertidumbre. Es el fallo peligroso.
      - Cobertura **mayor** (99 % frente a 90 %): las horquillas son demasiado anchas. El modelo exagera la incertidumbre, y eso también cuesta dinero si tomas decisiones con sus bandas.

      Ten en cuenta el ruido: con 100 fechas de origen, una cobertura observada entre el 84 % y el 95 % es compatible con un 90 % verdadero. El contraste de [[kupiec|Kupiec]] hace esa cuenta con rigor.

      Aquí «cobertura» significa esto, la de un intervalo de predicción. No es la cobertura financiera de una posición con futuros.
    `,
    seeAlso: ['backtesting', 'intervalo_prediccion', 'kupiec', 'pit'],
    group: 'validacion',
  },

  kupiec: {
    term: 'Contraste de Kupiec',
    aka: ['test de Kupiec', 'proportion of failures', 'POF', 'cobertura incondicional', 'Kupiec'],
    short: 'Contrasta si el número de veces que el valor real cayó fuera de la horquilla prevista es compatible con el nivel nominal de la horquilla.',
    body: tx`
      Una horquilla del 90 % debe dejar fuera el valor real el 10 % de las veces. Cada vez que ocurre es una **excepción**. El contraste de Kupiec compara el número de excepciones observadas en el [[backtesting|backtest]] con el esperado.

      Su [[hipotesis_nula|hipótesis nula]] es que la frecuencia real de excepciones es la nominal. Si el [[p_valor|p-valor]] es menor que 0,05, se rechaza: hay demasiadas excepciones (las bandas del modelo son demasiado estrechas) o demasiado pocas (son demasiado anchas). El contraste no distingue el sentido; míralo en el recuento.

      Para hacerse una idea de su tolerancia: con 250 previsiones y una frecuencia nominal del 5 % se esperan 12 o 13 excepciones, y el contraste no rechaza si hay entre 7 y 19.

      Su debilidad es la potencia. Con pocas previsiones, o con niveles muy altos, donde se esperan muy pocas excepciones, acepta casi cualquier modelo. Y solo cuenta excepciones: no mira si llegan agrupadas, que es lo que añade el contraste de [[christoffersen|Christoffersen]].
    `,
    formula: String.raw`LR_{\text{uc}} = -2\,\ln\frac{(1-p)^{\,n-x}\,p^{\,x}}{(1-\hat p)^{\,n-x}\,\hat p^{\,x}} \;\sim\; \chi^2_1, \qquad \hat p = \frac{x}{n}`,
    seeAlso: ['christoffersen', 'backtesting', 'cobertura', 'intervalo_prediccion'],
    group: 'validacion',
  },

  christoffersen: {
    term: 'Contraste de Christoffersen',
    aka: ['test de Christoffersen', 'cobertura condicional', 'independencia de excepciones', 'Christoffersen'],
    short: 'Contrasta si las excepciones del backtest llegan repartidas al azar o agrupadas en rachas, además de comprobar su frecuencia.',
    body: tx`
      Un buen modelo no solo acierta el número de excepciones (valores reales fuera de la horquilla prevista): además las reparte al azar. Si tras una excepción es mucho más probable otra en la previsión siguiente, el modelo tarda en reaccionar a los cambios de volatilidad, aunque el total de excepciones cuadre.

      El contraste de Christoffersen mira la secuencia. Su parte de **independencia** tiene como [[hipotesis_nula|hipótesis nula]] que la probabilidad de una excepción no depende de si en la previsión anterior hubo otra. La versión de **cobertura condicional** junta esta prueba con la de [[kupiec|Kupiec]]: frecuencia correcta e independencia a la vez.

      Rechazar la independencia apunta a un defecto concreto: volatilidad constante donde hay [[agrupamiento_volatilidad|agrupamiento de volatilidad]]. El remedio es un [[garch|GARCH]] o un [[ewma|EWMA]].

      Una precaución: si el horizonte del backtest es de varios pasos y las ventanas de previsión se solapan, las excepciones salen agrupadas por construcción y el contraste rechaza sin que el modelo tenga culpa. Solo es interpretable con previsiones que no se solapan.
    `,
    formula: String.raw`LR_{\text{cc}} = LR_{\text{uc}} + LR_{\text{ind}} \;\sim\; \chi^2_2`,
    seeAlso: ['kupiec', 'backtesting', 'agrupamiento_volatilidad', 'cobertura'],
    group: 'validacion',
  },

  pit: {
    term: 'PIT',
    aka: ['transformada integral de probabilidad', 'probability integral transform', 'histograma PIT'],
    short: 'Para cada previsión del backtest, el percentil de la distribución prevista en el que cayó el valor real. Si el modelo es bueno, se reparten por igual.',
    body: tx`
      El PIT examina la distribución prevista completa, no un único percentil. En cada fecha del [[backtesting|backtest]] se anota en qué percentil de la distribución simulada cayó el valor real: 0,03 si quedó entre los más bajos previstos, 0,50 si cayó en la mediana.

      Si las distribuciones previstas son correctas, esos valores se reparten de manera uniforme entre 0 y 1: el valor real cae en cada décima parte de la distribución una de cada diez veces. El histograma PIT debe ser plano. Su forma diagnostica el fallo:

      - **Forma de U** (barras altas en los extremos): los valores reales caen en las colas más de lo previsto. Las distribuciones son demasiado estrechas: falta volatilidad o faltan colas.
      - **Forma de campana** (barras altas en el centro): las distribuciones son demasiado anchas.
      - **Inclinado hacia un lado**: hay sesgo. El modelo prevé sistemáticamente por encima o por debajo; revisa la [[deriva]] o el [[nivel_largo_plazo|nivel de largo plazo]].

      Con pocas fechas de origen el histograma es irregular por puro azar. No leas formas en diez barras con cinco observaciones cada una.
    `,
    formula: String.raw`u_t = \hat F_t(y_t) \;\sim\; \text{Uniforme}(0,1) \quad \text{si la previsión es correcta}`,
    seeAlso: ['backtesting', 'cobertura', 'kupiec'],
    group: 'validacion',
  },

  adf: {
    term: 'Contraste ADF',
    aka: ['Dickey-Fuller aumentado', 'test de raíz unitaria', 'ADF'],
    short: 'Contraste de raíz unitaria. Su hipótesis nula es que la serie NO es estacionaria; rechazarla es evidencia de reversión a la media.',
    body: tx`
      El contraste de Dickey-Fuller aumentado pregunta si la serie tiene una [[raiz_unitaria|raíz unitaria]]. Su [[hipotesis_nula|hipótesis nula]] es que **sí** la tiene: que es un [[paseo_aleatorio|paseo aleatorio]], no estacionario.

      - [[p_valor|p-valor]] menor que 0,05: se rechaza la raíz unitaria. Hay evidencia de que la serie es [[estacionariedad|estacionaria]] y vuelve a un nivel.
      - p-valor mayor: no se puede descartar la raíz unitaria. No demuestra que la haya.

      Ese matiz importa porque el ADF tiene **poca potencia**: le cuesta rechazar cuando la reversión es lenta o la muestra es corta. Una serie con [[semivida]] de 200 días observada durante tres años pasará por paseo aleatorio.

      Por eso se lee junto al [[kpss|KPSS]], cuya hipótesis nula es la contraria. Y cuidado con las series de [[estacionalidad]] muy marcada: un ciclo diario o anual regular hace que la serie «vuelva» una y otra vez, y el contraste puede rechazar la raíz unitaria por el ciclo y no por una reversión real de las desviaciones.
    `,
    formula: String.raw`\Delta x_t = a + \rho\,x_{t-1} + \sum_{i=1}^{p}\delta_i\,\Delta x_{t-i} + e_t, \qquad H_0:\ \rho = 0`,
    seeAlso: ['kpss', 'raiz_unitaria', 'estacionariedad', 'contraste_hipotesis'],
    group: 'validacion',
  },

  kpss: {
    term: 'Contraste KPSS',
    aka: ['Kwiatkowski-Phillips-Schmidt-Shin', 'test de estacionariedad', 'KPSS'],
    short: 'Contraste de estacionariedad. Su hipótesis nula es que la serie SÍ es estacionaria: lo contrario que el ADF.',
    body: tx`
      El KPSS plantea la pregunta al revés que el [[adf|ADF]]. Su [[hipotesis_nula|hipótesis nula]] es que la serie **es** [[estacionariedad|estacionaria]] alrededor de un nivel (o de una tendencia).

      - [[p_valor|p-valor]] menor que 0,05: se rechaza la estacionariedad. Hay evidencia de [[raiz_unitaria|raíz unitaria]] o de un nivel que cambia.
      - p-valor mayor: no hay evidencia contra la estacionariedad.

      Usar los dos contrastes da una lectura más segura que cualquiera de ellos por separado. Si ADF rechaza y KPSS no, la serie es estacionaria. Si KPSS rechaza y ADF no, tiene raíz unitaria. Si los dos rechazan o ninguno lo hace, los datos no deciden y hay que apoyarse en otros indicios.

      Dos detalles prácticos. Su p-valor sale de tablas, así que a menudo aparece truncado en 0,01 o en 0,10. Y es sensible a cambios de nivel: una serie estacionaria con un escalón en medio (un cambio regulatorio, un nuevo régimen de precios) hará que rechace.
    `,
    seeAlso: ['adf', 'estacionariedad', 'raiz_unitaria', 'contraste_hipotesis'],
    group: 'validacion',
  },

  ljung_box: {
    term: 'Contraste de Ljung-Box',
    aka: ['test Q', 'Ljung-Box', 'contraste de autocorrelación'],
    short: 'Contrasta si las primeras autocorrelaciones de una serie son todas cero. Su hipótesis nula es que no hay autocorrelación.',
    body: tx`
      En lugar de mirar las barras de la [[acf|ACF]] una a una, Ljung-Box las juzga en conjunto: ¿son las primeras $m$ [[autocorrelacion|autocorrelaciones]] compatibles con cero todas a la vez?

      Su [[hipotesis_nula|hipótesis nula]] es que no hay autocorrelación hasta el retardo $m$. Un [[p_valor|p-valor]] menor que 0,05 indica que sí la hay: queda estructura previsible.

      La app lo aplica a dos cosas, y el significado cambia:

      - Sobre los **rendimientos o los residuos**: detecta memoria en la media. Si rechaza en los residuos estandarizados, el modelo de la media o de la estacionalidad se queda corto.
      - Sobre sus **cuadrados**: detecta memoria en la volatilidad, es decir, [[arch|efectos ARCH]]. Si rechaza en los residuos estandarizados al cuadrado, el modelo de volatilidad se queda corto.

      Con miles de observaciones rechaza por autocorrelaciones diminutas, de 0,03 o 0,04, que no tienen ninguna importancia práctica. Mira siempre el tamaño de las barras de la ACF además del p-valor.
    `,
    formula: String.raw`Q = n\,(n+2)\sum_{k=1}^{m}\frac{\hat\rho_k^{\,2}}{n-k} \;\sim\; \chi^2_m`,
    seeAlso: ['autocorrelacion', 'acf', 'arch_lm', 'ruido_blanco'],
    group: 'validacion',
  },

  arch_lm: {
    term: 'Contraste ARCH-LM',
    aka: ['test de Engle', 'ARCH-LM', 'contraste de efectos ARCH'],
    short: 'Contrasta si el tamaño de los shocks pasados ayuda a predecir el de los actuales. Su hipótesis nula es que no hay efectos ARCH.',
    body: tx`
      El contraste de Engle busca [[agrupamiento_volatilidad|agrupamiento de volatilidad]]. Hace una regresión de los shocks al cuadrado sobre sus propios retardos y pregunta si explican algo.

      Su [[hipotesis_nula|hipótesis nula]] es que **no** hay [[arch|efectos ARCH]]: la varianza es constante. Un [[p_valor|p-valor]] menor que 0,05 indica que la volatilidad tiene memoria.

      Se usa en dos momentos con lecturas opuestas:

      - En el **diagnóstico**, sobre los rendimientos. Si rechaza, conviene un modelo de volatilidad variable: [[ewma|EWMA]] o [[garch|GARCH]].
      - En la **validación**, sobre los residuos estandarizados. Ahí quieres que **no** rechace: significa que el modelo de volatilidad ya ha absorbido las rachas.

      Los [[salto|saltos]] aislados pueden confundirlo: un par de días extremos seguidos bastan para que rechace aunque no haya rachas sostenidas. Mira el gráfico de volatilidad móvil para distinguir un caso del otro.
    `,
    formula: String.raw`\varepsilon_t^2 = a_0 + \sum_{i=1}^{m} a_i\,\varepsilon_{t-i}^2 + e_t, \qquad LM = n\,R^2 \;\sim\; \chi^2_m`,
    seeAlso: ['arch', 'garch', 'agrupamiento_volatilidad', 'ljung_box'],
    group: 'validacion',
  },

  jarque_bera: {
    term: 'Contraste de Jarque-Bera',
    aka: ['test de normalidad', 'Jarque-Bera'],
    short: 'Contrasta si la asimetría y la curtosis de los datos son las de una distribución normal. Su hipótesis nula es que lo son.',
    body: tx`
      Jarque-Bera resume en un número cuánto se apartan la [[asimetria|asimetría]] y la [[curtosis]] de los datos de los valores de una [[distribucion_normal|normal]] (asimetría 0, exceso de curtosis 0).

      Su [[hipotesis_nula|hipótesis nula]] es que coinciden con los de la normal. Un [[p_valor|p-valor]] menor que 0,05 la rechaza.

      Con rendimientos de mercado rechaza casi siempre, y de forma abrumadora. La pregunta útil no es si rechaza, sino por qué: mira cuál de los dos componentes domina. Exceso de curtosis alto: [[colas_gruesas|colas gruesas]], y conviene una [[t_student|t de Student]] o innovaciones empíricas. Asimetría marcada: la t, que es simétrica, no bastará; las innovaciones empíricas o los saltos la recogen mejor.

      En la validación se aplica a los residuos estandarizados. Si el modelo usa innovaciones normales y Jarque-Bera rechaza, la hipótesis de normalidad no se sostiene. Si usa t o empíricas, que rechace la normalidad es lo esperado y no es un defecto.
    `,
    formula: String.raw`JB = \frac{n}{6}\left(S^2 + \frac{K^2}{4}\right) \;\sim\; \chi^2_2 \qquad (S:\ \text{asimetría},\ K:\ \text{exceso de curtosis})`,
    seeAlso: ['distribucion_normal', 'colas_gruesas', 'curtosis', 'qq_plot'],
    group: 'validacion',
  },

  qq_plot: {
    term: 'Gráfico QQ',
    aka: ['QQ plot', 'gráfico cuantil-cuantil'],
    short: 'Gráfico que enfrenta los cuantiles de los datos con los de una distribución teórica. Si coinciden, los puntos siguen la diagonal.',
    body: tx`
      El gráfico QQ ordena los datos y dibuja cada uno frente al valor que le correspondería si siguieran la distribución de referencia (normal, o la t ajustada). Si los datos siguen esa distribución, los puntos caen sobre la diagonal.

      Su ventaja sobre un contraste es que enseña **dónde** falla el ajuste:

      - Puntos sobre la diagonal en el centro que se despegan en los dos extremos, hacia abajo a la izquierda y hacia arriba a la derecha, formando una S: [[colas_gruesas|colas gruesas]]. Los extremos reales son mayores que los teóricos.
      - Solo un extremo se despega: [[asimetria|asimetría]]. Una cola es más pesada que la otra.
      - Unos pocos puntos muy alejados del resto: candidatos a [[salto|saltos]].

      Los últimos puntos de cada extremo siempre bailan algo. Lo que cuenta es una desviación sistemática que afecte a un tramo, no el punto final.
    `,
    seeAlso: ['colas_gruesas', 'jarque_bera', 't_student', 'distribucion_normal'],
    group: 'validacion',
  },

  fuera_de_muestra: {
    term: 'Fuera de muestra',
    aka: ['out-of-sample', 'dentro de muestra', 'in-sample'],
    short: 'Evaluar un modelo con datos que no se usaron para calibrarlo. Es la única medida honesta de su capacidad de previsión.',
    body: tx`
      **Dentro de muestra** es juzgar el modelo con los mismos datos que sirvieron para calibrarlo. Siempre sale favorecido: los parámetros se eligieron precisamente para ajustarse a ellos. **Fuera de muestra** es juzgarlo con datos que no ha visto.

      La diferencia entre los dos resultados mide el [[sobreajuste|sobreajuste]]. Un modelo complejo puede ganar con claridad dentro de la muestra y perder fuera.

      En la app, los criterios [[aic|AIC]] y [[bic|BIC]] y los contrastes sobre residuos son evaluaciones dentro de muestra (los criterios intentan corregirlo con una penalización). El [[backtesting]] es la evaluación fuera de muestra: en cada fecha de origen, el modelo solo conoce los datos anteriores.

      Tiene un coste: reserva parte del histórico para evaluar, así que cada calibración del backtest dispone de menos datos que la calibración final.
    `,
    seeAlso: ['backtesting', 'sobreajuste', 'aic', 'bic'],
    group: 'validacion',
  },
};


const SERIES_2 = {
  remuestreo: {
    term: 'Remuestreo (cambio de frecuencia)',
    aka: ['cambio de frecuencia', 'agregación temporal', 'resampling'],
    short: 'Llevar una serie a una frecuencia más gruesa: de horaria a diaria, de diaria a mensual. Se agrega con la media, el último valor o la suma.',
    body: tx`
      Para simular varias variables juntas hacen falta todas en la misma [[frecuencia]]. Si el spot eléctrico es horario y el futuro de gas tiene un cierre por sesión, hay que llevar el spot a diario. Eso es remuestrear: agrupar las observaciones de cada periodo nuevo y resumirlas en una.

      La regla de agregación depende de qué mide la variable:

      - **Media**: precios que representan el periodo entero. La media de las 24 horas de un día es su precio [[base_peak|base]].
      - **Último valor**: cotizaciones de cierre. El cierre semanal de un [[futuro]] es el del viernes.
      - **Suma**: cantidades que se acumulan, como una energía o un volumen.

      Solo funciona hacia frecuencias más gruesas, y cambia las propiedades de la serie. Promediar suaviza: desaparece el [[perfil_horario|perfil intradiario]] y baja la [[volatilidad]]. Además introduce una [[autocorrelacion|autocorrelación]] artificial en los incrementos: los cambios entre medias consecutivas de un [[paseo_aleatorio|paseo aleatorio]] tienen una autocorrelación de primer orden de hasta 0,25 que no está en los datos originales. Tomar el último valor no tiene ese efecto.

      Vigila los periodos incompletos del principio y del final: la media de un día con 9 horas no es el precio de ese día.
    `,
    seeAlso: ['frecuencia', 'granularidad', 'alineacion_temporal', 'base_peak'],
    group: 'series',
  },

  alineacion_temporal: {
    term: 'Alineación temporal',
    aka: ['fechas comunes', 'sincronización de series'],
    short: 'Emparejar las observaciones de varias series instante a instante. La dependencia solo se puede medir en las fechas que todas comparten.',
    body: tx`
      Para saber cómo se mueven juntas dos variables necesitas parejas de observaciones del mismo instante. Alinear es quedarse con las fechas en las que todas las series tienen dato.

      En la app, cada variable se calibra con **todo** su histórico. La alineación solo afecta a la dependencia: las correlaciones se estiman con los [[residuo_estandarizado|residuos estandarizados]] de las fechas comunes. Una variable con poco histórico (un contrato que cotiza desde hace seis meses) recorta la muestra de las correlaciones, pero no la calibración de las demás.

      Tres trampas habituales:

      - **Calendarios distintos.** El spot tiene precio los siete días; un futuro, de lunes a viernes. Al juntarlos en frecuencia laborable se pierden los fines de semana del spot.
      - **Horas de fijación distintas.** Si un precio se fija a mediodía y otro cierra a las 17:00, las noticias de la tarde entran en uno hoy y en el otro mañana. La correlación medida sale más baja que la real.
      - **Husos y cambio de hora.** La app trabaja con la hora que figura en tu fichero, sin convertirla. Si una serie viene en hora local y otra en UTC, quedan desplazadas una o dos horas y la correlación horaria se destruye. Usa el mismo criterio en todos los ficheros.

      La pantalla Datos muestra cómo se solapan las series en el tiempo para que veas cuánto tramo común hay.
    `,
    seeAlso: ['remuestreo', 'frecuencia', 'residuo_estandarizado', 'correlacion_pearson'],
    group: 'series',
  },
};

const MODELOS_2 = {
  consejero: {
    term: 'Consejero',
    aka: ['recomendación de modelo', 'asesor de modelos'],
    short: 'El sistema de reglas de la app que lee el diagnóstico de una serie y propone un modelo, decisión a decisión y con la evidencia a la vista.',
    body: tx`
      El consejero convierte el diagnóstico en una propuesta. Para cada bloque de la [[familia_dinamica|familia dinámica]] (transformación, estacionalidad, media, volatilidad, innovaciones, saltos y senda central) dice qué opción recomienda, por qué y qué resultados lo respaldan: «volatilidad GARCH, porque el [[arch_lm|ARCH-LM]] rechaza con p-valor 0,001 y la volatilidad móvil ha oscilado entre el 25 % y el 90 %».

      Son reglas fijas, no una caja negra: con los mismos datos propone siempre lo mismo, y puedes leer cada regla en su justificación. También ofrece alternativas razonables y avisos, por ejemplo cuando la muestra es corta para un GARCH.

      Tú decides. Puedes aceptar cada bloque o cambiarlo, y conviene hacerlo cuando sabes algo que los datos no dicen: que la serie es la cotización de un [[futuro]], que el periodo incluye una crisis irrepetible, que la regulación ha cambiado. El informe metodológico deja constancia de quién tomó cada decisión: el consejero, tú o el asistente.
    `,
    seeAlso: ['familia_dinamica', 'aic', 'bic', 'sobreajuste', 'informe_metodologico'],
    group: 'modelos',
  },

  variable_parametrica: {
    term: 'Variable sin histórico',
    aka: ['variable por parámetros', 'variable paramétrica', 'variable iid'],
    short: 'Variable que no se calibra con datos: tú eliges su distribución o su modelo y escribes los parámetros.',
    body: tx`
      No todo lo que necesitas simular tiene un histórico utilizable: la disponibilidad de una planta, un volumen, un precio de un mercado nuevo. Para esos casos la app permite definir la variable por parámetros, de dos maneras.

      La primera es una **distribución**: eliges una de las disponibles (normal, lognormal, triangular, PERT, Bernoulli, Poisson…) y sus parámetros. Después decides cómo se sortea. **En cada paso**: un valor nuevo e independiente en cada punto, sin memoria. **Una vez por trayectoria**: un único valor que se mantiene en todos los puntos de esa trayectoria; sirve para la incertidumbre sobre un nivel que no cambia dentro del horizonte.

      La segunda es un **modelo dinámico con parámetros escritos a mano**: los mismos bloques que una variable con histórico, pero la volatilidad anual, la [[semivida]] o el [[nivel_largo_plazo|nivel de largo plazo]] los pones tú, junto con el valor inicial.

      Ten presente lo que supone cada elección. Una distribución sorteada en cada paso no tiene persistencia: el valor de hoy no dice nada del de mañana. Para un precio casi nunca es razonable. Y como no hay [[residuo_estandarizado|residuos]] de los que estimar nada, su correlación con las demás variables la escribes tú en la matriz.
    `,
    seeAlso: ['variable_determinista', 'distribucion', 'copula', 'matriz_psd'],
    group: 'modelos',
  },

  variable_determinista: {
    term: 'Variable determinista',
    aka: ['variable fija', 'senda dada'],
    short: 'Variable sin incertidumbre: toma en cada paso el valor que tú fijas, constante o según una tabla de fechas, igual en todas las trayectorias.',
    body: tx`
      Algunas magnitudes se conocen de antemano: un peaje regulado, un precio fijo de contrato, un calendario de volúmenes. Una variable determinista las incorpora al proyecto sin modelizar nada: escribes un valor constante o una lista de puntos (fecha, valor) y eliges si entre puntos el valor se mantiene (escalonada) o se interpola en línea recta.

      Vale lo mismo en todas las [[trayectoria|trayectorias]] y no participa en la dependencia. Se incluye en las salidas como una columna más, con su símbolo, para que tengas en una sola tabla todo lo que necesitas en tus cálculos posteriores.
    `,
    seeAlso: ['variable_parametrica', 'senda_central', 'trayectoria'],
    group: 'modelos',
  },
};

const SIMULACION_2 = {
  intervalo_prediccion: {
    term: 'Intervalo de predicción',
    aka: ['horquilla', 'banda de predicción', 'rango de escenarios'],
    short: 'El rango entre dos percentiles que contiene un porcentaje dado de las trayectorias: «en el 90 % de los casos, entre A y B».',
    body: tx`
      Una horquilla es la forma más directa de comunicar incertidumbre. La del 90 % va del [[percentil]] 5 al 95; la del 80 %, del 10 al 90; la del 98 %, del 1 al 99. Se lee tal cual: «en el 90 % de las trayectorias, el precio del gas dentro de 90 días queda entre 24 y 47 €/MWh».

      Es una afirmación sobre el **valor futuro de la variable**, condicionada al modelo. No es un [[intervalo_confianza|intervalo de confianza]], que habla de la precisión de una estimación.

      Tres cosas que recordar. La horquilla es central: deja la misma probabilidad fuera por cada lado. Fuera de ella sigue habiendo trayectorias: una de cada diez con la del 90 %. Y su anchura es tan fiable como el modelo: el [[backtesting]] comprueba si, en el pasado, las horquillas del 90 % contuvieron de verdad el 90 % de los valores que después se observaron ([[cobertura|cobertura]]).
    `,
    seeAlso: ['percentil', 'intervalo_confianza', 'abanico', 'cobertura'],
    group: 'simulacion',
  },

  philox: {
    term: 'Generador basado en contador (Philox)',
    aka: ['Philox4x32-10', 'counter-based RNG', 'generador de números aleatorios'],
    short: 'Generador aleatorio en el que cada número se calcula directamente a partir de la semilla y de su posición (trayectoria, paso, flujo), sin depender de los anteriores.',
    body: tx`
      Los generadores clásicos son secuenciales: para obtener el número un millón hay que producir antes los 999.999 anteriores, y el resultado depende del orden en que se consumen. Un generador basado en contador es una **función**: le das la [[semilla]] y la posición del número que quieres, y te lo devuelve.

      La app usa Philox4x32-10 (Salmon y otros, 2011). La posición tiene cuatro coordenadas: el [[paso]], la [[trayectoria]], el **flujo** y la tirada. El flujo distingue para qué sirve el número: cada variable tiene los suyos (el shock, el número de saltos, el tamaño del salto, el sorteo por trayectoria) y hay flujos comunes para la [[copula_t|cópula t]] y el remuestreo histórico. De la salida se obtiene un número uniforme entre 0 y 1 con 53 bits, y de él, por la función cuantil, una normal o lo que haga falta.

      Tiene tres consecuencias prácticas:

      - **Mismo resultado en cualquier lenguaje.** Philox solo usa aritmética de enteros de 32 bits, definida sin ambigüedad. El motor de la app y el [[script_python|script de Python]] obtienen los mismos números.
      - **Cualquier trozo se puede regenerar por separado.** La trayectoria 4.317 sola, o los pasos 100 a 200, sin recorrer el resto.
      - **Pedir más trayectorias no cambia las primeras.** Las 1.000 primeras de una petición de 5.000 son las mismas que si hubieras pedido 1.000.

      Su calidad estadística está contrastada: supera las baterías de pruebas de aleatoriedad más exigentes (BigCrush).
    `,
    formula: String.raw`(x_0, x_1, x_2, x_3) = \text{Philox}_{\text{semilla}}\big(\text{paso},\ \text{trayectoria},\ \text{flujo},\ \text{tirada}\big), \qquad u = \frac{\lfloor x_0/2^{5}\rfloor\cdot 2^{26} + \lfloor x_1/2^{6}\rfloor + 0{,}5}{2^{53}}`,
    seeAlso: ['semilla', 'reproducibilidad', 'receta', 'monte_carlo'],
    group: 'simulacion',
  },

  reproducibilidad: {
    term: 'Reproducibilidad',
    aka: ['replicabilidad', 'resultados reproducibles'],
    short: 'Poder volver a obtener las mismas trayectorias a partir de lo mismo: datos, decisiones, parámetros y semilla.',
    body: tx`
      Un resultado es reproducible si otra persona, o tú dentro de un año, puede regenerar las mismas cifras con los mismos ingredientes. En una simulación eso exige fijar tres cosas: **qué** se simula (modelos, parámetros, dependencia, fechas), **con qué azar** ([[semilla]] y [[philox|generador]]) y **con qué algoritmo**.

      La app las fija todas. Lo primero y lo segundo están escritos en la [[receta]]. Lo tercero es un procedimiento paso a paso que el motor de la app y el [[script_python|script de Python]] implementan por separado. Misma receta y misma semilla dan las mismas trayectorias en los dos.

      «Las mismas» significa iguales salvo el redondeo de coma flotante: las diferencias relativas son del orden de una milmillonésima, es decir, coinciden unas nueve cifras significativas. No es igualdad bit a bit porque funciones como la exponencial o el logaritmo pueden diferir en el último bit entre un navegador y Python.

      Reproducible no quiere decir correcto. Garantiza que las cifras salen del procedimiento declarado, no que el modelo sea bueno: de eso se ocupan la validación y el [[backtesting]]. Y si recalibras con datos nuevos, la receta cambia y las trayectorias también: es una versión nueva, no un fallo de reproducibilidad.
    `,
    seeAlso: ['semilla', 'philox', 'receta', 'paquete_reproducible', 'script_python'],
    group: 'simulacion',
  },

  correccion_convexidad: {
    term: 'Corrección de convexidad',
    aka: ['ajuste de convexidad', 'desigualdad de Jensen'],
    short: 'La diferencia entre la media y la mediana de un precio simulado en logaritmos. Aparece porque la exponencial estira las subidas más que las bajadas.',
    body: tx`
      Si simulas el logaritmo del precio con shocks simétricos alrededor de una senda $m_k$, la mitad de las trayectorias queda por encima de $e^{m_k}$ y la mitad por debajo: $e^{m_k}$ es la [[mediana]]. Pero al deshacer el logaritmo, las que quedan por encima se alejan más que las que quedan por debajo. La [[media]] sale mayor que la mediana.

      Con shocks normales la relación es exacta: la media es la mediana multiplicada por $e^{s_k^2/2}$, donde $s_k$ es la desviación típica acumulada hasta el paso $k$ (en logaritmos). Con volatilidad anual del 40 % y [[paseo_aleatorio|paseo aleatorio]], al cabo de un año la media supera a la mediana en un 8 %; con el 80 %, en un 38 %. Con [[reversion_media|reversión a la media]] la diferencia se estabiliza, porque $s_k$ toca techo.

      Por eso, cuando [[anclaje_curva|anclas]] un modelo en logaritmos a una curva, tienes que decir qué debe seguirla. Si eliges la **mediana**, no se corrige nada. Si eliges la **media**, la app resta a la senda central, paso a paso, el logaritmo del factor de convexidad. Lo estima con una tirada piloto de trayectorias, porque con GARCH, colas t o saltos no hay fórmula. El resultado: la media de las trayectorias sigue la curva y la mediana queda algo por debajo. Con innovaciones [[t_student|t de Student]] hay que leerlo con cautela: en logaritmos, la media teórica del precio no es finita, y la corrección es solo la media de esa tirada.

      Sin transformación logarítmica no hay convexidad que corregir: la senda central es directamente la media.
    `,
    formula: String.raw`\mathbb{E}\big[e^{\,m_k + d_k}\big] = e^{\,m_k}\;\mathbb{E}\big[e^{\,d_k}\big] = e^{\,m_k + s_k^2/2} \quad \text{(si } d_k \text{ es normal con desviación típica } s_k\text{)}`,
    seeAlso: ['mediana', 'media', 'lognormal', 'anclaje_curva', 'senda_central'],
    group: 'simulacion',
  },
};

const MERCADOS = {
  precio_spot: {
    term: 'Precio spot',
    aka: ['precio de contado', 'mercado diario', 'day-ahead'],
    short: 'El precio de la energía para entrega inmediata o al día siguiente. En electricidad, el del mercado diario, hora a hora o cada cuarto de hora.',
    body: tx`
      El precio spot es el de la entrega inmediata. En electricidad, la referencia es el **mercado diario**: una subasta fija la víspera un precio para cada hora del día siguiente y, desde 2025, para cada cuarto de hora. En gas, es el producto diario de un punto de negociación como el TTF o el MIBGAS.

      La electricidad no se almacena a gran escala, y eso da a su spot un carácter propio. El precio de cada hora refleja el equilibrio de esa hora. De ahí salen una [[estacionalidad]] muy marcada (diaria, semanal y anual), una [[reversion_media|reversión a la media]] rápida, [[salto|picos]] cuando el sistema está tenso y precios [[precios_negativos|cero o negativos]] cuando sobra generación renovable. El spot del gas, que sí se almacena, es más suave y más persistente.

      Para el modelo, eso se traduce en una combinación típica: estacionalidad, reversión a la media y saltos, sin transformación logarítmica si el precio puede ser cero o negativo. Es lo contrario de un [[futuro]], que se comporta como un [[paseo_aleatorio|paseo aleatorio]] y no tiene patrón horario.
    `,
    seeAlso: ['futuro', 'perfil_horario', 'precios_negativos', 'salto', 'base_peak'],
    group: 'mercados',
  },

  futuro: {
    term: 'Futuro',
    aka: ['contrato de futuros', 'contrato a plazo', 'forward'],
    short: 'Contrato que fija hoy el precio de una entrega de energía en un periodo futuro: un mes, un trimestre o un año.',
    body: tx`
      Un futuro fija hoy el precio de la energía que se entregará durante un periodo posterior. «El Cal-27 base español cotiza a 57 €/MWh» quiere decir que hoy puedes comprar o vender a ese precio la entrega de todas las horas de 2027. Cada sesión tiene un precio de cierre, y esa serie diaria es la que cargas en la app.

      Su precio es el de un activo financiero. Los cambios de un día no ayudan a prever los del siguiente, y por eso el modelo de partida es un [[paseo_aleatorio|paseo aleatorio]] en logaritmos, con [[agrupamiento_volatilidad|rachas de volatilidad]] y [[colas_gruesas|colas gruesas]]. No tiene patrón horario ni semanal, y cotiza de lunes a viernes.

      Dos trampas al preparar el histórico:

      - **El contrato envejece.** Un contrato concreto solo existe hasta su entrega, y su volatilidad suele crecer a medida que se acerca (efecto Samuelson). La volatilidad medida a dos años de la entrega no vale para el último mes.
      - **Las series continuas tienen empalmes.** Una serie como «el mes siguiente» se construye encadenando contratos. Cada cambio de contrato produce un escalón que no es un movimiento de mercado. En gas y electricidad, donde invierno y verano valen distinto, esos escalones son grandes y contaminan los rendimientos. Localízalos y decide: depurarlos o trabajar con un contrato fijo.

      Un *forward* es lo mismo negociado fuera de un mercado organizado. Para modelizarlo no hay diferencia.
    `,
    seeAlso: ['curva_forward', 'precio_spot', 'contango_backwardation', 'paseo_aleatorio', 'gbm'],
    group: 'mercados',
  },

  curva_forward: {
    term: 'Curva forward',
    aka: ['curva de futuros', 'curva a plazo', 'forward curve', 'curva forward'],
    short: 'Los precios a los que hoy se puede contratar la entrega en cada periodo futuro: un precio por mes, trimestre o año de entrega.',
    body: tx`
      La curva forward es la foto de hoy del mercado de [[futuro|futuros]]: para cada periodo de entrega, el precio al que cotiza. Por ejemplo, gas TTF a 31 €/MWh para el mes que viene, 33 para el invierno y 28 para el verano siguiente.

      Conviene tener claro qué es. Es el precio al que puedes cerrar hoy una compra o una venta. No es una previsión en sentido estricto: incorpora una prima de riesgo, así que puede quedar por encima o por debajo del precio spot que el mercado espera de verdad ([[medida_real|medida real frente a riesgo-neutral]]). Y no es una trayectoria: el spot no la va a seguir.

      En la app, una curva es una lista de puntos (fecha, valor) que escribes o pegas en el bloque de [[senda_central|senda central]]. Entre puntos puede ser **escalonada** (cada valor rige hasta el punto siguiente, lo natural para precios mensuales o trimestrales) o **lineal**. El mismo mecanismo sirve para una curva de presupuesto o un escenario propio.

      Si la curva es mensual y simulas por horas o por días, la app puede superponerle la forma estacional estimada con tu histórico, centrada en media cero para que no altere el nivel que marca la curva.
    `,
    seeAlso: ['anclaje_curva', 'futuro', 'contango_backwardation', 'medida_real', 'senda_central'],
    group: 'mercados',
  },

  contango_backwardation: {
    term: 'Contango y backwardation',
    aka: ['curva creciente', 'curva invertida', 'contango', 'backwardation'],
    short: 'La pendiente de la curva forward: en contango los plazos lejanos cotizan más caros que los cercanos; en backwardation, más baratos.',
    body: tx`
      Una [[curva_forward|curva forward]] está en **contango** cuando el precio sube con el plazo de entrega, y en **backwardation** cuando baja. En el verano de 2022, el gas TTF para el mes siguiente superó los 200 €/MWh mientras la entrega a tres años cotizaba a menos de la mitad: una backwardation extrema, propia de una escasez que el mercado consideraba transitoria.

      En una materia prima almacenable, el contango refleja el coste de guardar y financiar el producto, y la backwardation, el valor de tenerlo disponible ya. En electricidad, que no se almacena, la forma de la curva refleja lo que se espera de los fundamentales de cada periodo: precio del gas y del CO₂, nueva potencia renovable, estación del año. No confundas la pendiente con la [[estacionalidad]]: que el invierno cotice por encima del verano es forma estacional, no backwardation.

      Te afecta de dos maneras. Si [[anclaje_curva|anclas]] la senda central a la curva, las trayectorias heredan su pendiente: con backwardation, el centro baja con el horizonte, algo que la [[deriva]] histórica no haría. Y en las series continuas de [[futuro|futuros]], la pendiente produce un escalón en cada cambio de contrato, hacia arriba en contango y hacia abajo en backwardation, que no es un rendimiento real.
    `,
    seeAlso: ['curva_forward', 'futuro', 'anclaje_curva', 'deriva'],
    group: 'mercados',
  },

  anclaje_curva: {
    term: 'Anclaje a la curva',
    aka: ['anclar a la curva forward', 'senda central por curva', 'anclaje al presupuesto', 'anclaje'],
    short: 'Hacer que el centro de las trayectorias siga una curva que tú aportas (forward o presupuesto) en lugar de la deriva del histórico.',
    body: tx`
      El histórico informa bien de **cuánto y cómo** se mueve un precio alrededor de su centro: volatilidad, colas, reversión, dependencia. Informa muy mal de **dónde** estará ese centro, porque la [[deriva]] es el parámetro peor estimado. Una [[curva_forward|curva forward]] aporta justo la pieza que falta: un nivel para cada fecha futura. Anclar es combinar las dos fuentes: la forma de la incertidumbre sale del histórico; el centro, de la curva.

      En la app es el modo «anclada a una curva» de la [[senda_central|senda central]]. Con [[paseo_aleatorio|paseo aleatorio]], las trayectorias quedan centradas en la curva desde el primer paso: comprueba que la curva arranca cerca del último dato, o habrá un escalón en el origen. Con [[reversion_media|reversión a la media]], las trayectorias parten del último dato y revierten hacia la curva con la [[semivida]] estimada. En logaritmos tienes que decidir además si la curva la sigue la mediana o la media ([[correccion_convexidad|corrección de convexidad]]).

      Qué significa, sin exagerarlo. La simulación sigue siendo de [[medida_real|medida real]]: volatilidades y dependencias son las históricas. Anclar a la curva forward es una convención práctica que equivale a suponer que la prima de riesgo es nula y que el centro de la distribución es el precio al que hoy puedes cubrirte. Es razonable cuando quieres escenarios coherentes con los precios de mercado, sin una apuesta implícita contra ellos. Si tienes una visión propia, usa tu curva o el modo manual. No convierte las trayectorias en una herramienta de valoración de derivados.
    `,
    seeAlso: ['curva_forward', 'senda_central', 'correccion_convexidad', 'medida_real', 'deriva'],
    group: 'mercados',
  },

  medida_real: {
    term: 'Medida real frente a riesgo-neutral',
    aka: ['medida P', 'medida Q', 'probabilidad real', 'probabilidad riesgo-neutral', 'medida real', 'medida riesgo-neutral'],
    short: 'Dos formas de asignar probabilidades al futuro: la real describe lo que puede ocurrir; la riesgo-neutral es la que hace cuadrar los precios de mercado.',
    body: tx`
      Con la **medida real** (la llaman $\mathbb{P}$), las probabilidades intentan describir con qué frecuencia ocurrirán las cosas. Se calibra con históricos: volatilidades, colas y correlaciones observadas. Es la que hace falta para planificar, presupuestar, medir exposiciones y analizar escenarios.

      Con la **medida riesgo-neutral** ($\mathbb{Q}$), las probabilidades se ajustan para que el precio de hoy de cualquier contrato negociado sea el valor esperado de su pago, descontado. Bajo ella, el valor esperado del spot en una fecha es exactamente su precio a plazo. Se calibra con precios de mercado ([[curva_forward|curva forward]], volatilidades implícitas de opciones) y sirve para valorar derivados. No dice lo probable que es nada.

      La distancia entre las dos es la **prima de riesgo**: lo que el precio a plazo se aparta del spot esperado en el mundo real. Puede ser positiva o negativa, y no se observa directamente.

      Esta app simula bajo la medida real: toda la dinámica sale de tus históricos. Cuando [[anclaje_curva|anclas]] la senda central a la curva forward, tomas prestado de la riesgo-neutral un solo elemento, el nivel, y supones con ello una prima de riesgo nula. Es una convención habitual y defendible si la declaras. Lo que no debes hacer es presentar las trayectorias como probabilidades de mercado ni usarlas sin más para valorar opciones.
    `,
    formula: String.raw`F(0,T) = \mathbb{E}^{\mathbb{Q}}[S_T] = \mathbb{E}^{\mathbb{P}}[S_T] + \text{prima de riesgo}`,
    seeAlso: ['anclaje_curva', 'curva_forward', 'deriva', 'riesgo_modelo'],
    group: 'mercados',
  },

  base_peak: {
    term: 'Carga base y punta',
    aka: ['base', 'punta', 'baseload', 'peakload'],
    short: 'Los dos perfiles de entrega habituales en electricidad: base, todas las horas; punta, de 8:00 a 20:00 en días laborables.',
    body: tx`
      Un contrato de **carga base** entrega la misma potencia todas las horas del periodo. Uno de **punta** solo la entrega en las horas de más demanda: en el estándar europeo, de 8:00 a 20:00 de lunes a viernes.

      El precio base de un día es la media simple de sus precios horarios. Por eso, al [[remuestreo|remuestrear]] un spot horario a diario con la media obtienes el precio base diario, que es el subyacente natural de los [[futuro|futuros]] de base.

      La relación entre punta y base ha cambiado. Históricamente la punta cotizaba con prima. Con mucha fotovoltaica, las horas centrales del día, que están dentro de la punta, son las más baratas, y en España la punta llega a quedar por debajo de la base en primavera y verano. Es otro motivo para desconfiar de un [[perfil_horario|perfil horario]] estimado con años antiguos.

      En la app no hay un tratamiento especial. Si necesitas base y punta, tienes dos caminos: construir antes las dos series (la media de las horas de cada una) y cargarlas como dos variables, o simular por horas y agregar tú las trayectorias.
    `,
    seeAlso: ['perfil_horario', 'precio_spot', 'futuro', 'remuestreo'],
    group: 'mercados',
  },

  precios_negativos: {
    term: 'Precios negativos y cero',
    aka: ['precios no positivos', 'precio cero', 'precios negativos'],
    short: 'El spot eléctrico puede valer cero o menos. Eso impide tomar logaritmos y obliga a modelizar el precio en niveles.',
    body: tx`
      Cuando la generación que no puede o no quiere parar supera a la demanda (mucho sol o viento y poco consumo), el precio del [[precio_spot|mercado diario]] cae a cero o por debajo: hay quien paga por seguir produciendo. En España las horas a cero son frecuentes desde 2023 y los primeros precios negativos llegaron en abril de 2024.

      Para el modelo tiene una consecuencia inmediata: el logaritmo no existe. La app detecta los valores no positivos y desactiva la [[transformacion_log|transformación logarítmica]]. El modelo trabaja entonces en niveles: los shocks son aditivos, la [[volatilidad]] se mide en €/MWh y las trayectorias pueden cruzar el cero, como el precio real.

      Qué puedes hacer:

      - **Modelizar en niveles**, con estacionalidad y reversión. Es el camino directo.
      - **Remuestrear a medias diarias**, que rara vez son negativas, si no necesitas el detalle horario. Vuelve a ser posible el logaritmo.
      - **No «arreglar» los datos.** Sumar una constante para hacerlos positivos distorsiona la proporcionalidad que justifica el logaritmo, y borrar las horas a cero elimina justo el fenómeno que quieres reproducir.

      Lo mismo vale para cualquier variable que cruce el cero, como un diferencial entre dos precios.
    `,
    seeAlso: ['transformacion_log', 'diferencia', 'precio_spot', 'ornstein_uhlenbeck'],
    group: 'mercados',
  },
};

const ENTREGABLES = {
  receta: {
    term: 'Receta',
    aka: ['receta de simulación', 'fichero de receta'],
    short: 'El fichero que contiene todo lo necesario para generar las trayectorias: modelos, parámetros, dependencia, fechas, número de trayectorias y semilla.',
    body: tx`
      La receta es un fichero JSON autocontenido. Guarda los ajustes de la petición (frecuencia, número de puntos, número de trayectorias, [[semilla]], origen y fechas de cada paso); para cada variable, su modelo con los parámetros en cifras, su estado de partida (último nivel, varianza del primer paso), su [[senda_central|senda central]] paso a paso y, si las innovaciones son empíricas, la muestra de residuos; y la dependencia: el modo, la matriz de correlación con su [[cholesky|factor de Cholesky]], los grados de libertad de la [[copula_t|cópula t]] o la tabla de residuos históricos.

      Es el contrato entre la app y el [[script_python|script de Python]]: los dos leen la misma receta y aplican el mismo algoritmo. Con la receta basta para regenerar las trayectorias. Los históricos solo vuelven a hacer falta si quieres recalibrar.

      Su valor es que no deja nada implícito. Todo lo que influye en las cifras está escrito en un fichero legible. Dos personas con la misma receta tienen las mismas trayectorias.

      No la edites a mano a la ligera: sus piezas tienen que ser coherentes entre sí (la matriz con su factor, la senda central con las fechas). Para cambiar algo, cámbialo en la app y vuelve a generar.
    `,
    seeAlso: ['reproducibilidad', 'semilla', 'philox', 'script_python', 'paquete_reproducible'],
    group: 'entregables',
  },

  formato_largo: {
    term: 'Formato largo',
    aka: ['long format', 'formato apilado', 'datos ordenados'],
    short: 'Tabla con una fila por trayectoria y paso, y una columna por variable. Es el formato natural para Python, R, bases de datos o Power BI.',
    body: tx`
      En formato largo, cada fila es un punto de una [[trayectoria]]: unas columnas dicen qué trayectoria, qué paso y qué fecha, y las demás dan el valor de cada variable, con su símbolo como nombre de columna. La tabla tiene tantas filas como trayectorias por puntos.

      Su ventaja es que mantiene juntas todas las variables de un mismo instante de una misma trayectoria, que es como hay que usarlas. Filtrar, agrupar o calcular una fórmula entre columnas es inmediato en cualquier herramienta de análisis.

      Su inconveniente es el número de filas. 5.000 trayectorias de 90 puntos son 450.000 filas y caben en una hoja de Excel, cuyo límite es 1.048.576. 5.000 trayectorias de 365 puntos son 1,8 millones y ya no caben: usa CSV, o el [[formato_ancho|formato ancho]].
    `,
    seeAlso: ['formato_ancho', 'trayectoria', 'paquete_reproducible'],
    group: 'entregables',
  },

  formato_ancho: {
    term: 'Formato ancho',
    aka: ['wide format', 'formato matricial'],
    short: 'Para cada variable, una tabla con una fila por paso (fecha) y una columna por trayectoria. Es el formato cómodo para mirar y graficar en Excel.',
    body: tx`
      En formato ancho, cada variable es una matriz: las filas son los pasos, con su fecha, y las columnas son las [[trayectoria|trayectorias]]. Con varias variables hay una tabla por variable (en Excel, una hoja cada una).

      Es compacto y se lee bien: dibujas unas cuantas columnas y ves trayectorias; calculas un percentil por fila y tienes una banda del [[abanico|abanico]].

      Tiene dos cautelas. El vínculo entre variables es la **posición de la columna**: la trayectoria 17 del gas va con la trayectoria 17 de la electricidad. Si ordenas o borras columnas en una hoja y no en las demás, rompes la dependencia. Y Excel admite 16.384 columnas por hoja: con más trayectorias que eso hay que usar CSV o el [[formato_largo|formato largo]].
    `,
    seeAlso: ['formato_largo', 'trayectoria', 'abanico'],
    group: 'entregables',
  },

  script_python: {
    term: 'Script de Python',
    aka: ['código Python', 'código reproducible'],
    short: 'Programa autónomo que regenera las mismas trayectorias a partir de la receta y la semilla, fuera de la app.',
    body: tx`
      El script es la versión ejecutable de lo que has hecho en la app. Lleva dentro la [[receta]], el [[philox|generador aleatorio]], las funciones cuantil, la construcción de los shocks con dependencia, la recursión de cada modelo y la exportación. Lo ejecutas en tu ordenador y obtienes las mismas trayectorias, iguales salvo el redondeo de coma flotante (unas nueve cifras significativas).

      Es una implementación independiente del mismo algoritmo, no una copia del motor de la app. Que dos programas distintos den las mismas cifras es, en sí, una comprobación de que ninguno hace nada distinto de lo declarado.

      Sirve para tres cosas: para **auditar**, porque el procedimiento completo se puede leer; para **integrar**, porque puedes llamarlo desde tus propios procesos; y para **escalar**, porque puedes pedirle más trayectorias de las que el navegador maneja con comodidad. Puedes cambiar el número de trayectorias y la semilla sin tocar nada más. Incluye también, como parte opcional, la recalibración de los parámetros desde los históricos.

      Solo necesita Python con numpy y scipy. Se descarga dentro de un .zip (el [[paquete_reproducible|paquete reproducible]]) y también puedes verlo y copiarlo en pantalla.
    `,
    seeAlso: ['receta', 'reproducibilidad', 'philox', 'paquete_reproducible'],
    group: 'entregables',
  },

  informe_metodologico: {
    term: 'Informe metodológico',
    aka: ['informe', 'documentación del modelo'],
    short: 'Documento que recoge qué se decidió en cada bloque de cada variable, con qué evidencia, qué se validó y qué límites tiene el resultado.',
    body: tx`
      El informe cuenta cómo se han obtenido las trayectorias, con el detalle suficiente para que un tercero pueda juzgarlo. Recorre los datos de partida y su tratamiento; para cada variable, las decisiones de cada bloque con la evidencia que las respalda (contrastes, criterios [[aic|AIC]] y [[bic|BIC]], parámetros con su [[error_estandar|error estándar]]); la validación de residuos y el [[backtesting]]; la dependencia elegida; la petición (trayectorias, puntos, semilla) y las comprobaciones de lo simulado.

      Termina con las **limitaciones**, y esa parte no es un trámite. Un modelo se defiende mejor cuando dice con claridad qué supone y qué no cubre: parámetros constantes, saltos independientes entre variables, muestra corta, [[medida_real|medida real]].

      Se genera a partir del estado del proyecto, así que refleja lo que realmente se hizo, incluido quién tomó cada decisión: tú, el [[consejero]] o el asistente. Las notas que escribas en cada bloque aparecen como justificación.
    `,
    seeAlso: ['paquete_reproducible', 'riesgo_modelo', 'consejero', 'reproducibilidad'],
    group: 'entregables',
  },

  paquete_reproducible: {
    term: 'Paquete reproducible',
    aka: ['paquete completo', 'zip reproducible'],
    short: 'Un .zip con los datos de entrada, la receta, el script de Python y el informe: todo lo necesario para regenerar y auditar las trayectorias.',
    body: tx`
      El paquete reúne en un solo fichero lo que hace falta para rehacer el trabajo sin la app: los históricos tal como entraron en los modelos, la [[receta]], el [[script_python|script de Python]] y el [[informe_metodologico|informe metodológico]]. Incluye además el fichero del proyecto, para volver a abrirlo en la app, y las trayectorias si su tamaño lo permite.

      Guárdalo con cada entrega. Si dentro de un año alguien pregunta de dónde salieron unas cifras, el paquete lo responde: qué datos, qué decisiones, qué parámetros, qué semilla y qué código. Quien lo reciba puede ejecutar el script y obtener las mismas trayectorias, o recalibrar desde los datos y comprobar los parámetros.

      Es también la vía para llevarte el script, porque el código solo se puede descargar dentro de un .zip.
    `,
    seeAlso: ['receta', 'script_python', 'informe_metodologico', 'reproducibilidad'],
    group: 'entregables',
  },
};

export const GLOSSARY = deep({
  ...BASICOS,
  ...SERIES,
  ...SERIES_2,
  ...MODELOS,
  ...MODELOS_2,
  ...VOLATILIDAD,
  ...DEPENDENCIA,
  ...SIMULACION,
  ...SIMULACION_2,
  ...VALIDACION,
  ...MERCADOS,
  ...ENTREGABLES,
});
