// Textos del "cuaderno" de cada pantalla (el margen didáctico).
//
//   STEPS[id] = { title, lead, what, why, how, read, pitfalls: [..], next }
//
// ids: inicio, datos, diagnostico, modelo, validacion, dependencia, trayectorias,
//      entregables, aprender.
// `diagnostico`, `modelo` y `validacion` son las tres pestañas de cada variable en la
// pantalla Modelos.
//
// title, lead y next: texto llano. what, why, how y read: texto enriquecido (markup.js).
// pitfalls: lista de frases, cada una en UNA sola línea (la interfaz las pinta como lista).

import { deep, tx } from './markup.js';

export const STEPS = deep({
  inicio: {
    title: 'Laboratorio de trayectorias',
    lead: 'De tus históricos de precios a N trayectorias simuladas de H puntos, con el código que las reproduce y el informe que las explica.',
    what: tx`
      La app hace una sola cosa: genera [[trayectoria|trayectorias]] simuladas de variables de mercado. Tú cargas los históricos; ella te guía en las decisiones para modelizar cada variable y la dependencia entre ellas, y genera $N$ trayectorias de $H$ puntos a la [[granularidad]] de tus datos.

      El recorrido tiene cinco pasos: **Datos**, **Modelos**, **Dependencia**, **Trayectorias** y **Entregables**. En cada uno encontrarás qué se hace, por qué, qué decisión hay que tomar, qué recomienda la app y cómo leer el resultado.
    `,
    why: tx`
      Una previsión única esconde lo que más importa: cuánto puede equivocarse y de qué manera. Unas trayectorias que respetan la volatilidad, las colas, la estacionalidad y la forma en que los precios se mueven juntos te dejan calcular después lo que necesites (el precio medio de un trimestre, el ingreso de una planta, el coste de un contrato) con su distribución completa.

      Y unas cifras que no se pueden explicar no sirven. Por eso la app entrega, junto a los datos, el código que los reproduce y un informe con cada decisión.
    `,
    how: tx`
      - Crea un proyecto o abre el ejemplo.
      - Sigue los pasos en orden. Puedes volver atrás cuando quieras: al cambiar una decisión, lo que depende de ella se recalcula.
      - Lee el cuaderno de cada pantalla, que es este margen.
      - Pulsa cualquier término subrayado para ver su definición.
      - Pregunta al asistente cuando dudes: conoce tus datos y tus decisiones.
    `,
    read: tx`
      Al final tendrás tres entregables: los **datos** (CSV, Excel o JSON), un **script de Python** que genera las mismas cifras y un **informe metodológico**.

      Conviene saber también lo que la app no hace. No predice: ninguna trayectoria es una previsión. No calcula métricas de riesgo ni valora contratos: entrega las trayectorias, y lo que hagas con ellas es tuyo. Y no sustituye tu criterio: recomienda con evidencia, pero decides tú.
    `,
    pitfalls: [
      'Tomar una trayectoria por una previsión. Ninguna lo es: el valor está en el conjunto.',
      'Aceptar todas las recomendaciones sin leerlas. El consejero ve tus datos, no tu mercado.',
      'Saltarse la validación porque el abanico «tiene buena pinta».',
      'Olvidar que todo sale del histórico que cargues: un periodo que no representa el futuro da trayectorias que tampoco lo representan.',
    ],
    next: 'Empieza por Datos: carga tus históricos y define las variables.',
  },

  datos: {
    title: 'Datos',
    lead: 'Carga los históricos, comprueba cómo los ha entendido la app y deja todas las variables en una misma frecuencia.',
    what: tx`
      Aquí conviertes ficheros en variables listas para modelizar. Cada variable tiene un nombre, un símbolo, una unidad y una [[serie_temporal|serie histórica]] limpia: fechas ordenadas, sin duplicados, con los huecos a la vista y en una [[frecuencia]] reconocida.

      También decides la **frecuencia del proyecto**, que será la [[granularidad]] de las trayectorias, y el tramo de fechas que entra en la calibración. Y puedes añadir variables [[variable_parametrica|sin histórico]], definidas por parámetros, o [[variable_determinista|deterministas]].
    `,
    why: tx`
      Todo lo que viene después se estima con estas series. Un dato mal leído no da error: da una volatilidad falsa o una correlación destruida. Una coma decimal tomada por separador de miles, una fecha con el día y el mes cambiados o una hora desplazada pasan desapercibidas si no las buscas. Diez minutos aquí ahorran conclusiones equivocadas más adelante.

      La frecuencia común hace falta porque la dependencia entre variables se mide instante a instante ([[alineacion_temporal|alineación temporal]]) y las trayectorias de todas avanzan con el mismo [[paso]].
    `,
    how: tx`
      - **Carga.** Arrastra uno o varios ficheros CSV o Excel, o pega una tabla copiada. Da igual un fichero con muchas columnas que un fichero por serie: usa lo que tengas.
      - **Revisa la lectura.** Comprueba la columna de fecha (y la de hora o cuarto de hora, si viene aparte), las columnas de valor, el formato numérico y la frecuencia detectada. Corrige lo que la app no haya acertado.
      - **Nombra cada variable.** El símbolo (letras, números y guion bajo, sin espacios) será el nombre de su columna en todas las salidas y en el código Python. Añade unidad, descripción y naturaleza (spot, futuro, diferencial…): el consejero la tiene en cuenta.
      - **Mira el solape.** El gráfico de cobertura muestra qué fechas tiene cada serie y cuál es el tramo común.
      - **Fija la frecuencia del proyecto.** Las series más finas se [[remuestreo|remuestrean]]: elige cómo se agregan (media, último valor, suma).
      - **Trata los huecos.** Puedes dejarlos, repetir el último valor o interpolar. Rellenar es inventar datos: hazlo solo con huecos cortos.
      - **Elige el tramo de fechas** que representa el régimen que quieres simular.
      - **Añade, si hace falta, variables sin histórico** o deterministas.
    `,
    read: tx`
      La ficha de cada serie resume lo que la app ha entendido: número de datos, primera y última fecha, frecuencia, huecos, duplicados, valores que faltan, ceros y negativos, y datos atípicos.

      - **Frecuencia.** Si pone «diaria (días laborables)» y tu serie es un spot, que tiene precio los siete días, en el fichero faltan los fines de semana.
      - **Huecos.** Unos pocos son normales (festivos en un futuro). Muchos, o uno muy largo, piden recortar el tramo.
      - **Duplicados.** Fechas repetidas que la app funde en un solo dato. En una serie horaria, el día del cambio de hora de octubre tiene una hora repetida: es normal.
      - **Ceros y negativos.** No son errores en un spot eléctrico, pero deciden la transformación: con ellos no hay logaritmo ([[precios_negativos|precios negativos y cero]]).
      - **Atípicos.** Mira cada uno. Un pico real se queda. Un error de carga (un 4.500 que era 45,00) se corrige en el fichero de origen.
    `,
    pitfalls: [
      'Mezclar husos horarios: una serie en hora local y otra en UTC quedan desplazadas y su correlación horaria desaparece.',
      'Cargar una serie continua de futuros sin revisar los cambios de contrato: cada empalme es un salto que no ocurrió en el mercado.',
      'Rellenar huecos largos: repetir el último valor fabrica pasos de variación cero y rebaja la volatilidad estimada.',
      'Incluir un tramo que ya no representa el mercado (otra regulación, otro régimen de precios) solo por tener más datos.',
      'Elegir una frecuencia más fina de la que necesitas: multiplica los puntos y obliga a modelizar el perfil intradiario.',
    ],
    next: 'Cuando cada variable tenga su serie limpia y todas compartan frecuencia, pasa a Modelos.',
  },

  diagnostico: {
    title: 'Diagnóstico',
    lead: 'Interroga al histórico: cada gráfico y cada contraste responde a una pregunta que decide un bloque del modelo.',
    what: tx`
      El diagnóstico describe cómo se comporta la serie antes de elegir nada. No ajusta ningún modelo: mide. Mira dos cosas distintas, el [[nivel_vs_rendimiento|nivel y los rendimientos]], y a cada una le hace sus preguntas:

      - ¿Admite logaritmos? Decide la **transformación**.
      - ¿Vuelve a un nivel o vaga sin ancla? ([[adf|ADF]], [[kpss|KPSS]], coeficiente AR(1) y [[semivida]].) Decide la **media**.
      - ¿Hay un patrón de calendario? (Perfiles por hora, día de la semana y mes.) Decide la **estacionalidad**.
      - ¿La volatilidad viene en rachas? ([[arch_lm|ARCH-LM]], [[ljung_box|Ljung-Box]] sobre los cuadrados, volatilidad móvil.) Decide la **volatilidad**.
      - ¿Reacciona distinto a las subidas que a las bajadas? ([[efecto_apalancamiento|Efecto apalancamiento]].) Decide si hace falta un GJR o un EGARCH.
      - ¿Cómo son las colas? ([[jarque_bera|Jarque-Bera]], [[qq_plot|gráfico QQ]], t ajustada.) Decide las **innovaciones**.
      - ¿Hay movimientos de otra escala? (Recuento de extremos.) Decide los **saltos**.
    `,
    why: tx`
      Un modelo es una lista de supuestos. El diagnóstico dice cuáles sostienen tus datos y cuáles no. Sin él eliges por costumbre («siempre uso un browniano») y descubres el error cuando las trayectorias no se parecen al mercado. Con él, cada bloque del modelo tiene detrás una evidencia que puedes enseñar.
    `,
    how: tx`
      - Empieza por el gráfico del nivel y el de los rendimientos. Antes de leer un solo p-valor, mira: ¿hay tendencia, ciclos, rachas, picos?
      - Recorre las tarjetas en orden. Cada una plantea su pregunta, muestra el resultado y dice qué bloque del modelo alimenta.
      - Lee el veredicto junto con la magnitud: un p-valor dice si el efecto existe, no si importa.
      - Abre el detalle de un contraste para ver su hipótesis nula y cómo se lee.
      - Si algo no cuadra con lo que sabes del mercado, vuelve a Datos: suele ser el tramo de fechas o un dato erróneo.
    `,
    read: tx`
      Todos los contrastes usan un [[nivel_significacion|nivel de significación]] del 5 %. Recuerda la asimetría: rechazar la [[hipotesis_nula|hipótesis nula]] es una conclusión fuerte; no rechazarla, una débil.

      - **ADF y KPSS tienen nulas opuestas.** El ADF parte de «no estacionaria»; el KPSS, de «estacionaria». Si coinciden en el veredicto, la respuesta es clara. Si no, los datos no deciden y pesan la semivida y la naturaleza de la variable.
      - **Semivida.** Compárala con la longitud del histórico: si no es mucho más corta, la reversión no está demostrada.
      - **ACF de los rendimientos al cuadrado.** Barras fuera de la banda significan volatilidad con memoria.
      - **Exceso de curtosis.** Cero es la normal. Entre 3 y 10 es habitual en energía.
      - **Perfiles estacionales.** Importa cuánta variabilidad explican, no solo que el contraste salga significativo.

      Con miles de datos horarios casi todo sale «significativo». Con 60 datos mensuales, casi nada. En los dos casos manda la magnitud.
    `,
    pitfalls: [
      'Leer el ADF al revés: un p-valor alto no demuestra que haya raíz unitaria, solo que no se puede descartar.',
      'Buscar reversión a la media en una serie con estacionalidad sin descontar: el ciclo diario parece reversión.',
      'Confundir un par de picos aislados con rachas de volatilidad: el ARCH-LM rechaza en los dos casos y el remedio es distinto.',
      'Dar por buena una tendencia de tres años y pensar en prolongarla.',
      'Fijarse en un p-valor aislado entre veinte contrastes: uno de cada veinte rechaza por puro azar.',
    ],
    next: 'Con el diagnóstico leído, abre la pestaña Modelo: el consejero ya ha traducido estos resultados en una propuesta.',
  },

  modelo: {
    title: 'Modelo',
    lead: 'Decide el modelo bloque a bloque, calíbralo y lee sus parámetros en cifras que reconoces.',
    what: tx`
      Aquí se construye el [[proceso_estocastico|proceso]] que generará las trayectorias de la variable. No eliges un modelo de una lista: respondes a una secuencia de decisiones, los bloques de la [[familia_dinamica|familia dinámica]].

      - **Transformación**: precio o logaritmo.
      - **Estacionalidad**: el patrón de calendario, si lo hay.
      - **Media**: paseo aleatorio o reversión a la media.
      - **Volatilidad**: constante, EWMA, GARCH, GJR o EGARCH.
      - **Innovaciones**: normal, t de Student o empírica.
      - **Saltos**: con ellos o sin ellos.
      - **Senda central**: hacia dónde apunta el centro de las trayectorias.

      El [[consejero]] propone una respuesta para cada una, con su evidencia. Después el modelo se calibra por [[maxima_verosimilitud|máxima verosimilitud]].
    `,
    why: tx`
      Los modelos con nombre propio (browniano geométrico, Ornstein-Uhlenbeck, GARCH, Merton) son combinaciones de estos bloques. Decidir bloque a bloque te obliga a saber qué supones en cada uno y te deja cambiar una sola pieza cuando los datos lo piden.

      La senda central se decide aparte por una razón de fondo: el histórico dice bien **cómo se dispersa** un precio y muy mal **hacia dónde va**. La dispersión se estima; la dirección se decide.
    `,
    how: tx`
      - Lee la propuesta del consejero, decisión a decisión, con la evidencia que cita.
      - Acepta o cambia cada bloque. Hay dos restricciones: la estacionalidad exige reversión a la media, y los saltos exigen volatilidad constante e innovaciones normales.
      - Pulsa «Calibrar» y comprueba que la estimación ha convergido.
      - Lee los parámetros traducidos: volatilidad anualizada, semivida, persistencia, volatilidad de largo plazo, saltos por año.
      - Calibra una o dos alternativas y compáralas por [[aic|AIC]] y [[bic|BIC]].
      - Elige la senda central: histórica, sin tendencia, manual o anclada a una curva (forward o presupuesto).
      - Escribe, si quieres, por qué has decidido cada cosa: saldrá en el informe.
    `,
    read: tx`
      Los parámetros se estiman por paso y se muestran también en unidades que puedes juzgar.

      - **Volatilidad anualizada.** Compárala con lo que sabes del mercado: del 30 % al 80 % en futuros de gas o de electricidad; mucho más en un spot horario.
      - **Semivida.** Horas o días en un spot. Si sale de muchos meses, la reversión es dudosa.
      - **Persistencia** (GARCH). Entre 0,90 y 0,99 es lo normal. Pegada a 1, sospecha un cambio de régimen dentro de la muestra.
      - **Grados de libertad** de la t. Entre 3 y 8, colas gruesas de verdad; por encima de 30, casi normal.
      - **Error estándar.** Un parámetro que no duplica su [[error_estandar|error estándar]] no se distingue de cero.
      - **AIC y BIC.** Menor es mejor, y solo entre modelos de la misma serie y el mismo tramo de fechas. Una diferencia de menos de 2 puntos no significa nada: quédate con el modelo más sencillo.

      Si la app avisa de que un parámetro ha quedado en el límite de lo admisible, tómalo como una señal: el bloque sobra o la muestra no da para estimarlo.
    `,
    pitfalls: [
      'Elegir el modelo con más bloques «por si acaso»: con pocos datos, cada parámetro añadido empeora la estimación de los demás.',
      'Prolongar la deriva histórica de un precio: su error de estimación suele ser mayor que la propia deriva.',
      'Dar por buena una calibración que no ha convergido o con parámetros pegados a su límite.',
      'Usar reversión a la media para la cotización de un futuro porque un contraste la sugiere en una ventana concreta.',
      'Comparar por AIC modelos calibrados sobre tramos de fechas distintos, o uno en logaritmos con otro en niveles.',
    ],
    next: 'Con el modelo calibrado, abre Validación: toca comprobar que lo que queda sin explicar es solo ruido.',
  },

  validacion: {
    title: 'Validación',
    lead: 'Comprueba que el modelo ha recogido la estructura de la serie y que sus bandas habrían funcionado en el pasado.',
    what: tx`
      Son dos pruebas distintas. La primera mira **dentro de la muestra**: los [[residuo_estandarizado|residuos estandarizados]], que son lo que el modelo no explica. Si el modelo es adecuado, deben ser [[ruido_blanco|ruido blanco]], sin [[arch|efectos ARCH]] y con la distribución que has supuesto.

      La segunda mira **fuera de la muestra**: el [[backtesting]]. La app se sitúa en fechas del pasado, calibra solo con lo anterior, simula y compara con lo que ocurrió después.
    `,
    why: tx`
      Calibrar siempre da un resultado; eso no lo hace bueno. Los residuos dicen si queda estructura sin recoger, y cuál: cada contraste que falla señala un bloque. El backtest responde a la pregunta que de verdad importa: si hubieras usado este modelo entonces, ¿sus bandas habrían contenido lo que pasó con la frecuencia que prometían?
    `,
    how: tx`
      - Revisa los contrastes de residuos. Cada uno dice qué bloque cambiar si falla.
      - Mira el gráfico QQ de los residuos frente a la distribución elegida.
      - Lanza el backtest. Elige un horizonte de validación parecido al uso que harás, sin pasarte: cuanto más largo, menos pruebas independientes caben en el histórico.
      - Lee la cobertura de cada nivel, los contrastes de Kupiec y de Christoffersen y el histograma PIT.
      - Si algo falla, vuelve a la pestaña Modelo, cambia el bloque señalado y repite.
    `,
    read: tx`
      **Residuos.** Aquí lo bueno es **no** rechazar.

      - [[ljung_box|Ljung-Box]] sobre los residuos: si rechaza, queda memoria en la media. Revisa la estacionalidad y la reversión.
      - Ljung-Box sobre sus cuadrados y [[arch_lm|ARCH-LM]]: si rechazan, quedan rachas de volatilidad. Pasa a GARCH, o de GARCH a GJR.
      - [[jarque_bera|Jarque-Bera]]: solo es exigible con innovaciones normales. Con t o empíricas, que rechace la normalidad es lo esperado.

      **Backtest.**

      - [[cobertura|Cobertura]]: la horquilla del 90 % debe contener cerca del 90 % de los valores reales. Que contenga menos es el fallo peligroso: bandas estrechas.
      - [[kupiec|Kupiec]]: dice si la diferencia con el nivel nominal cabe en el azar.
      - [[christoffersen|Christoffersen]]: dice si los fallos llegan en racha.
      - [[pit|PIT]]: histograma plano, bien; en forma de U, bandas estrechas; en campana, bandas anchas; inclinado, sesgo en la senda central.

      El backtest valida la dinámica, no tu curva: si has anclado la senda central a una curva, que habla del futuro, en la validación se sustituye por la opción por defecto. Y pasar no es una garantía: significa que no hay pruebas en contra en el periodo examinado.
    `,
    pitfalls: [
      'Dar por validado un modelo porque «pasa» con 15 orígenes: con tan pocas pruebas pasa casi cualquiera.',
      'Interpretar Christoffersen con ventanas solapadas: los fallos consecutivos salen agrupados por construcción.',
      'Exigir normalidad de residuos a un modelo con innovaciones t o empíricas.',
      'Añadir bloques hasta que todos los contrastes pasen: es otra forma de sobreajustar.',
      'Olvidar que el backtest solo conoce los regímenes que hay en tu histórico.',
    ],
    next: 'Repite Diagnóstico, Modelo y Validación con cada variable. Cuando todas tengan modelo, pasa a Dependencia.',
  },

  dependencia: {
    title: 'Dependencia',
    lead: 'Decide cómo se mueven juntas las variables: cuánto se parecen sus sorpresas y qué ocurre en los extremos.',
    what: tx`
      Hasta aquí cada variable tiene su modelo. Falta unirlas. La dependencia se mide y se impone sobre los **shocks** (los [[residuo_estandarizado|residuos estandarizados]] de cada modelo), no sobre los precios.

      Tomas tres decisiones: con qué medida estimar la correlación ([[correlacion_pearson|Pearson]], [[correlacion_spearman|Spearman]] o [[correlacion_kendall|Kendall]]), qué estructura usar (independencia, [[copula_gaussiana|cópula gaussiana]], [[copula_t|cópula t]] o remuestreo histórico conjunto) y si corriges a mano algún valor de la matriz.
    `,
    why: tx`
      Unas trayectorias de gas y otras de electricidad generadas por separado son, cada una, creíbles. Juntas no lo son: en la realidad suben y bajan a la vez, y cualquier cálculo que combine las dos (un margen, un diferencial, un coste total) depende de eso. La dependencia es lo que convierte $N$ trayectorias de cada variable en $N$ escenarios coherentes del mercado.
    `,
    how: tx`
      - Mira la matriz de correlación de los shocks y los gráficos de dispersión por pares.
      - Elige el método. Pearson es el estándar; Spearman y Kendall resisten mejor los días extremos.
      - Revisa la [[correlacion_movil|correlación móvil]] de los pares que te importan: ¿es estable?
      - Compara la [[dependencia_colas|dependencia en colas]] observada con la que daría una gaussiana.
      - Elige el modo. Si eliges la cópula t, la app estima sus grados de libertad.
      - Si editas la matriz, atiende al aviso de validez y repárala si hace falta.
    `,
    read: tx`
      - **Correlación de shocks frente a correlación de precios.** La de shocks suele ser bastante menor que la de niveles, y es la correcta: la de niveles está inflada por tendencias y ciclos comunes.
      - **Intervalo de confianza** de cada correlación. Con 250 datos, un 0,50 es en realidad «entre 0,40 y 0,59».
      - **Correlación móvil.** Las oscilaciones pequeñas son ruido; un cambio de nivel sostenido es un cambio de relación.
      - **Dependencia en colas.** Si la observada supera con claridad a la que daría la gaussiana, los extremos conjuntos son más frecuentes de lo que la gaussiana genera: es la razón para elegir la cópula t.
      - **Validez.** Una matriz que no es [[matriz_psd|semidefinida positiva]] no se puede simular. La reparación busca la matriz válida más cercana; revisa qué valores ha cambiado.
    `,
    pitfalls: [
      'Correlacionar precios en lugar de shocks: dos series con tendencia común dan 0,9 sin tener relación.',
      'Fiarse de una correlación estimada con pocas fechas comunes.',
      'Elegir la gaussiana por defecto cuando lo que importa es que varias variables se disparen a la vez.',
      'Escribir correlaciones a mano una a una sin comprobar que el conjunto es coherente.',
      'Olvidar que los saltos se simulan por separado en cada variable: los picos no coinciden entre variables salvo por azar.',
    ],
    next: 'Con la dependencia decidida, el modelo está completo. Pasa a Trayectorias y haz tu petición.',
  },

  trayectorias: {
    title: 'Trayectorias',
    lead: 'Pide N trayectorias de H puntos, genera y comprueba que lo simulado se parece a lo que modelizaste.',
    what: tx`
      Aquí haces la petición. Tiene cuatro datos: cuántas trayectorias ($N$), cuántos puntos tiene cada una ($H$), desde dónde arrancan y con qué [[semilla]]. La [[granularidad]] de los puntos es la frecuencia del proyecto.

      Al generar, la app recorre paso a paso todos los modelos con sus shocks dependientes y te devuelve un resumen visual y unas comprobaciones automáticas. Los datos completos se descargan en Entregables.
    `,
    why: tx`
      Es el producto: para cada trayectoria y cada punto, un valor de cada variable. Antes de llevártelo conviene mirarlo. El [[abanico|abanico]] enseña de un vistazo si el modelo dice lo que querías decir. Las comprobaciones detectan lo que el ojo no ve: una volatilidad que no cuadra, unas colas más finas que las históricas, una correlación perdida.
    `,
    how: tx`
      - Fija el número de trayectorias. Con 1.000 se ve bien el abanico; para percentiles extremos estables, 5.000 o más.
      - Fija el número de puntos. La app te dice a cuánto tiempo equivalen: 90 puntos diarios son 90 días.
      - Elige el origen: justo después del último dato o una fecha que tú indiques.
      - Deja la semilla o cámbiala, y anótala: con ella se reproduce todo.
      - Mira el tamaño de la petición antes de generar.
      - Pulsa «Generar». Después recorre el abanico de cada variable, la distribución en el paso que te interese y la lista de comprobaciones.
    `,
    read: tx`
      **El abanico.** La línea central es la mediana. Las bandas van del P25 al P75, del P10 al P90, del P5 al P95 y del P1 al P99. Encima se dibujan la media, la [[senda_central|senda central]] y unas pocas trayectorias de muestra.

      - Bandas que se abren sin parar: paseo aleatorio. Bandas que se abren y luego quedan paralelas: reversión a la media.
      - Media por encima de la mediana: modelo en logaritmos, o saltos hacia arriba.
      - Ondulación regular: estacionalidad.
      - Las trayectorias de muestra son irregulares y cruzan las bandas. Es lo correcto: una banda no es un escenario.

      **La distribución en un paso.** Es un corte vertical del abanico: el histograma de los valores de todas las trayectorias en una fecha.

      **Las comprobaciones.** Comparan las variaciones simuladas con las históricas: volatilidad, colas, asimetría, autocorrelación, rachas de volatilidad y correlaciones. Una que no cuadra no es un error del programa: señala una decisión del modelo que conviene revisar, y dice cuál. Algunas diferencias son esperables y aparecen como informativas; por ejemplo, con GARCH la simulación arranca de la volatilidad de hoy, no de la media histórica.

      **El tamaño.** Una petición son $N \times H \times V$ valores: trayectorias por puntos por variables. 5.000 × 90 × 7 son algo más de 3 millones, sin problema. 5.000 × 8.640 × 7 (90 días cuartohorarios) son 302 millones, que no caben en el navegador ni en una hoja de Excel. Si la petición es demasiado grande, la app avisa. Tienes cuatro salidas: menos trayectorias, menos puntos, una frecuencia más gruesa o generar el total con el script de Python, que da las mismas trayectorias.
    `,
    pitfalls: [
      'Pedir más puntos de los que tu histórico respalda: simular un año con seis meses de datos es extrapolar.',
      'Leer el abanico como si diera la incertidumbre de un promedio: las bandas son punto a punto.',
      'Cambiar la semilla hasta que salga el abanico que te gusta.',
      'Pedir granularidad cuartohoraria para un trimestre entero y siete variables sin mirar el tamaño: son cientos de millones de valores.',
      'Ignorar una comprobación que no cuadra porque el gráfico «se ve bien».',
    ],
    next: 'Si el abanico dice lo que querías y las comprobaciones cuadran, pasa a Entregables.',
  },

  entregables: {
    title: 'Entregables',
    lead: 'Llévate los datos, el código que los reproduce y el informe que los explica.',
    what: tx`
      Hay tres entregables y un paquete que los reúne:

      - **Los datos**: todas las trayectorias, en [[formato_largo|formato largo]] o [[formato_ancho|ancho]], como CSV, Excel o JSON.
      - **El código Python**: un [[script_python|script]] que genera las mismas trayectorias a partir de la [[receta]] y la semilla.
      - **El informe metodológico**: qué se decidió, con qué evidencia y con qué límites.
      - **El paquete reproducible**: un .zip con los datos de entrada, la receta, el script y el informe.
    `,
    why: tx`
      Unas trayectorias sin explicación son una caja negra, y una caja negra no pasa una revisión seria. El script demuestra que las cifras salen de un procedimiento declarado y repetible. El informe justifica cada decisión. Con los tres, quien reciba tu trabajo puede usarlo, comprobarlo y discutirlo.
    `,
    how: tx`
      - Elige la disposición (larga o ancha) y el tipo de fichero para los datos, y descárgalos.
      - Abre el script: puedes leerlo por secciones, con la explicación de cada una, y copiarlo. Para descargarlo, usa el paquete .zip.
      - Revisa el informe en pantalla y descárgalo.
      - Descarga el [[paquete_reproducible|paquete reproducible]] y guárdalo junto a tu entrega.
    `,
    read: tx`
      **Largo o ancho.** Largo: una fila por trayectoria y paso, y una columna por variable. Es el adecuado para Python, R, bases de datos o Power BI. Ancho: una tabla por variable, con una fila por fecha y una columna por trayectoria. Es el cómodo para mirar y graficar en Excel.

      **CSV, Excel o JSON.** El CSV es el universal y el único razonable para tamaños grandes. Excel tiene límites duros: 1.048.576 filas y 16.384 columnas por hoja. El JSON lleva los datos con sus metadatos (fechas, unidades, variables) y es el indicado para alimentar otro programa.

      **El script.** «Reproduce exactamente» quiere decir esto: misma receta y misma semilla dan las mismas cifras salvo el redondeo de coma flotante, unas nueve cifras significativas. Es una implementación independiente del mismo algoritmo, no una grabación de los resultados. Puedes cambiar el número de trayectorias y la semilla; todo lo demás está en la receta.

      **El informe.** Léelo como lo leería quien tenga que revisarlo. La sección de limitaciones es parte del resultado.
    `,
    pitfalls: [
      'Abrir en Excel un CSV con más de 1.048.576 filas: Excel solo carga el primer millón.',
      'Ordenar o borrar columnas en una hoja del formato ancho y no en las demás: se rompe el vínculo entre variables.',
      'Entregar los datos sin la receta ni la semilla: ya no se pueden reproducir.',
      'Editar la receta a mano y esperar las mismas trayectorias.',
      'Presentar las trayectorias como una previsión del mercado en lugar de como escenarios condicionados a un modelo.',
    ],
    next: 'Si cambias una decisión en cualquier paso, vuelve a generar y descarga de nuevo: los entregables corresponden siempre a la última generación.',
  },

  aprender: {
    title: 'Aprender',
    lead: 'El glosario, los métodos y las preguntas frecuentes, para consultar o para estudiar con calma.',
    what: tx`
      Aquí está reunido todo el contenido didáctico de la app: el glosario por temas, la ficha de cada modelo y de cada contraste, y las preguntas frecuentes. Es lo mismo que aparece en el cuaderno y en las definiciones de cada pantalla, ordenado para leerlo seguido.
    `,
    why: tx`
      Usar la herramienta y entender los métodos son dos cosas distintas. La segunda es la que te permite defender un resultado, detectar cuándo un modelo no sirve y saber qué cambiar. El objetivo es que, a base de usarla, acabes dominando lo que hay debajo: GARCH, reversión a la media, saltos, cópulas y Monte Carlo.
    `,
    how: tx`
      - Busca un término por su nombre, en español o en inglés.
      - Recorre un grupo entero si quieres estudiar un tema. Un buen orden: series temporales, volatilidad, modelos, dependencia y simulación.
      - Sigue los enlaces entre términos: cada definición remite a las relacionadas.
      - Usa las preguntas frecuentes para las dudas prácticas.
      - Pregunta al asistente lo que no encuentres o lo que quieras ver aplicado a tus datos.
    `,
    read: tx`
      Cada definición tiene una frase corta, que es la que ves al pasar por un término en cualquier pantalla, y una explicación más larga con ejemplos de los mercados de energía.

      Las fórmulas usan la misma notación en toda la app y en el informe: $y_t$ es la variable, $x_t$ la serie transformada, $s(\tau_t)$ la estacionalidad, $u_t$ la parte sin estacionalidad, $\varepsilon_t$ la innovación, $\sigma_t$ la volatilidad y $z_t$ el shock estandarizado.
    `,
    pitfalls: [
      'Aprender los nombres de los modelos y no los supuestos que hay detrás de cada bloque.',
      'Memorizar umbrales («p menor que 0,05») sin saber qué afirma la hipótesis nula de cada contraste.',
      'Leer sin practicar: abre el proyecto de ejemplo y comprueba cada idea con datos.',
    ],
    next: 'Vuelve al paso en el que estabas: el cuaderno de cada pantalla enlaza con estas mismas definiciones.',
  },
});
