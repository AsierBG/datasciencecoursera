// Textos de la pantalla Trayectorias: la petición y la lectura de lo generado.
//
//   TRAJ[id] = { name, definition, read, example?, caveat?, formula? }
//
// ids: n_trayectorias, n_puntos, granularidad, horizonte, origen, semilla, reproducibilidad,
//      abanico, percentiles, mediana, media, media_vs_mediana, senda_central,
//      trayectorias_muestra, distribucion_en_un_paso, error_mc, comprobaciones, tamano, embudo.
//
// name: texto llano. formula: TeX sin delimitadores. El resto, texto enriquecido (markup.js).

import { deep, tx } from './markup.js';

const R = String.raw;

export const TRAJ = deep({
  n_trayectorias: {
    name: 'Número de trayectorias (N)',
    definition: tx`
      Cuántos futuros alternativos se generan. Cada [[trayectoria]] es una historia completa: todas las variables, en todos los puntos.
    `,
    read: tx`
      Más trayectorias no cambian lo que el modelo dice: solo reducen el [[error_monte_carlo|error de Monte Carlo]] con el que lo ves. El error baja con la raíz de $N$: para reducirlo a la mitad hay que cuadruplicar.

      Como orientación: 1.000 para explorar y ver el abanico; de 5.000 a 10.000 para trabajar con los percentiles 5 y 95; más si te interesan el 1 y el 99.
    `,
    example: tx`
      Pasar de 1.000 a 5.000 trayectorias reduce el error un 55 %. Pasar de 5.000 a 10.000, solo un 29 % más.
    `,
    caveat: tx`
      Pedir más trayectorias no cambia las primeras: las 1.000 primeras de una petición de 5.000 son las mismas que si pides 1.000. Y ningún número de trayectorias corrige un modelo mal elegido.
    `,
  },

  n_puntos: {
    name: 'Número de puntos (H)',
    definition: tx`
      Cuántos [[paso|pasos]] tiene cada trayectoria. Cada punto es un intervalo de la frecuencia del proyecto.
    `,
    read: tx`
      El número de puntos por el tamaño del paso es el [[horizonte]]. 90 puntos diarios son 90 días; 90 puntos en días laborables, unos cuatro meses de calendario; 2.160 puntos horarios, 90 días.
    `,
    example: tx`
      Para simular un trimestre de 92 días: 92 puntos en frecuencia diaria, 2.208 en horaria y 8.832 en cuartohoraria.
    `,
    caveat: tx`
      El histórico limita lo que puedes pedir con fundamento. Como orientación, que sea varias veces más largo que el horizonte y contenga al menos dos ciclos completos de cada estacionalidad que uses.
    `,
  },

  granularidad: {
    name: 'Granularidad',
    definition: tx`
      El tamaño de cada paso: cuartohorario, horario, diario, de días laborables, semanal, mensual, trimestral o anual. Es la [[frecuencia]] del proyecto, que se fija en la pantalla Datos.
    `,
    read: tx`
      Las trayectorias salen a la [[granularidad]] de los datos o a una más gruesa, nunca a una más fina. Si necesitas otra, cambia la frecuencia del proyecto en Datos: los modelos se recalibran.
    `,
    example: tx`
      Con un spot horario y dos futuros con un cierre por sesión, la frecuencia común más fina posible es la diaria: el spot se agrega a su media diaria.
    `,
    caveat: tx`
      Agregar después no equivale a simular agregado. La media diaria de unas trayectorias horarias y unas trayectorias simuladas directamente en diario salen de modelos distintos y no tienen por qué coincidir. Elige la granularidad por lo que necesitas del resultado.
    `,
  },

  horizonte: {
    name: 'Horizonte',
    definition: tx`
      Hasta dónde llegan las trayectorias en tiempo de calendario: el número de puntos por el tamaño del paso.
    `,
    read: tx`
      Cuanto más largo, más pesan las decisiones que no salen de los datos. A corto plazo mandan la volatilidad actual y los shocks. A largo plazo mandan la [[senda_central|senda central]] y la elección entre paseo aleatorio y reversión.
    `,
    example: tx`
      A 30 días, cambiar de deriva histórica a sin tendencia apenas mueve el abanico de un futuro. A 3 años lo desplaza más que cualquier otra decisión.
    `,
    caveat: tx`
      Los parámetros se suponen constantes durante todo el horizonte. A horizontes largos, esa hipótesis es la más frágil de todas.
    `,
  },

  origen: {
    name: 'Origen de la simulación',
    definition: tx`
      El instante desde el que arrancan las trayectorias. Puede ser el del último dato del histórico o una fecha que tú indiques. El primer punto simulado es el paso siguiente al origen.
    `,
    read: tx`
      Lo normal es arrancar tras el último dato: las trayectorias continúan el histórico desde su último valor y con su volatilidad actual. Si eliges una fecha, las fechas de los puntos se cuentan desde ella, y con ellas la estacionalidad y la curva.
    `,
    example: tx`
      Histórico diario hasta el 30 de septiembre y una petición de 92 puntos: las trayectorias cubren del 1 de octubre al 31 de diciembre.
    `,
    caveat: tx`
      Con un origen posterior al último dato, el modelo parte igualmente del último valor y de la última volatilidad conocidos: no simula el tramo intermedio. Si el hueco es largo, actualiza antes el histórico.
    `,
  },

  semilla: {
    name: 'Semilla',
    definition: tx`
      Un número entero que fija todo el azar de la simulación. Con la misma [[receta]] y la misma [[semilla]] se obtienen siempre las mismas trayectorias.
    `,
    read: tx`
      Mantenla para reproducir un resultado o para comparar dos configuraciones con los mismos sorteos. Cámbiala para ver cuánto varía un resultado por puro azar: esa variación es el error de Monte Carlo.
    `,
    example: tx`
      Si con dos semillas el P5 a 90 días sale 24,1 y 24,9 €/MWh, tu precisión es de ese orden. Si necesitas más, pide más trayectorias.
    `,
    caveat: tx`
      Ninguna semilla es mejor que otra. Elegir la que da el resultado que prefieres es engañarse.
    `,
  },

  reproducibilidad: {
    name: 'Reproducibilidad',
    definition: tx`
      La garantía de que las mismas entradas dan las mismas trayectorias, en la app y en el script de Python ([[reproducibilidad]]).
    `,
    read: tx`
      La app usa un [[philox|generador basado en contador]]: cada número aleatorio es una función de la semilla, la trayectoria, el paso y el uso que se le da. No depende del orden de cálculo ni de la máquina. Por eso cualquier trozo se puede regenerar por separado.
    `,
    example: tx`
      La trayectoria 4.317 se puede generar sola, sin calcular las 4.316 anteriores, y sale igual que en el conjunto completo.
    `,
    caveat: tx`
      Las cifras de la app y las del script coinciden salvo el redondeo de coma flotante: unas nueve cifras significativas. Los ficheros CSV se escriben por defecto con 6 cifras significativas: compara con esa precisión.
    `,
  },

  abanico: {
    name: 'Abanico de percentiles',
    definition: tx`
      El gráfico que resume todas las trayectorias de una variable: para cada paso, entre qué valores cae con distintas probabilidades ([[abanico|abanico]]).
    `,
    read: tx`
      La línea central es la mediana. Las bandas, de la más oscura a la más clara, van del P25 al P75 (la mitad central de las trayectorias), del P10 al P90, del P5 al P95 y del P1 al P99.

      Su forma describe el modelo. Bandas que se abren sin parar: paseo aleatorio. Que se abren y se estabilizan: reversión. Más anchas hacia arriba: logaritmos o saltos positivos. Onduladas: estacionalidad.
    `,
    example: tx`
      Si en el paso 60 la banda P5–P95 del gas va de 22 a 48 €/MWh, el 90 % de las trayectorias está ahí ese día, un 5 % por debajo de 22 y un 5 % por encima de 48.
    `,
    caveat: tx`
      Las bandas se calculan paso a paso. No dicen nada sobre la incertidumbre de un promedio a lo largo del horizonte, que es mucho menor. Y no son escenarios: ninguna trayectoria recorre una banda.
    `,
  },

  percentiles: {
    name: 'Percentiles',
    definition: tx`
      El [[percentil]] $p$ en un paso es el valor que deja por debajo el $p$ % de las trayectorias en ese paso.
    `,
    read: tx`
      Se calculan P1, P5, P10, P25, P50, P75, P90, P95 y P99. Entre el P5 y el P95 está el 90 % de las trayectorias; entre el P25 y el P75, el 50 %.
    `,
    example: tx`
      P10 = 26 €/MWh en el paso 30 significa que una de cada diez trayectorias está por debajo de 26 ese día.
    `,
    caveat: tx`
      Los percentiles extremos son los menos precisos: con 1.000 trayectorias, por debajo del P1 solo hay 10. Y son los que más dependen de las decisiones sobre las colas: normal o t, saltos, cópula.
    `,
  },

  mediana: {
    name: 'Mediana',
    definition: tx`
      El percentil 50: en cada paso, la mitad de las trayectorias queda por encima y la mitad por debajo ([[mediana]]).
    `,
    read: tx`
      Es el escenario típico en cada fecha. En un modelo en logaritmos con shocks simétricos coincide con la senda central.
    `,
    example: tx`
      Mediana de 31 €/MWh en el paso 90: es tan probable acabar por encima de 31 como por debajo.
    `,
    caveat: tx`
      La línea de la mediana no es una trayectoria: es suave, y ninguna trayectoria real lo es. Tampoco se puede agregar: la mediana de un promedio no es el promedio de las medianas.
    `,
  },

  media: {
    name: 'Media',
    definition: tx`
      El promedio de los valores de todas las trayectorias en cada paso ([[media]]).
    `,
    read: tx`
      Es el valor esperado según el modelo. Es la referencia correcta cuando lo que te importa se suma o se promedia: el coste esperado de comprar cada día, un ingreso esperado.
    `,
    example: tx`
      Media de 34 €/MWh con mediana de 31: unas pocas trayectorias muy altas tiran del promedio hacia arriba.
    `,
    caveat: tx`
      Es sensible a los extremos y, por tanto, a las colas del modelo. Con colas muy gruesas o saltos grandes, la media de 1.000 trayectorias puede moverse de forma apreciable al cambiar la semilla. El caso límite es un modelo en logaritmos con innovaciones t: su media teórica no es finita, y la de las trayectorias depende de unas pocas muy altas. Ahí, fíate de la mediana y de los percentiles.
    `,
  },

  media_vs_mediana: {
    name: 'Media frente a mediana',
    definition: tx`
      En una distribución asimétrica no coinciden. En un modelo en logaritmos, la media de las trayectorias queda por encima de la mediana, tanto más cuanto mayor es la incertidumbre acumulada.
    `,
    read: tx`
      La distancia entre las dos líneas del abanico mide la asimetría. Con shocks normales, la media es la mediana multiplicada por $e^{s^2/2}$, con $s$ la desviación típica acumulada en logaritmos.

      Usa la mediana para hablar del caso típico, y la media para valores esperados y para todo lo que se suma.
    `,
    example: tx`
      Paseo aleatorio en logaritmos con volatilidad anual del 40 %: a un año, la media supera a la mediana en un 8 %. Con el 80 %, en un 38 %.
    `,
    caveat: tx`
      Si anclas a una curva, decide cuál de las dos debe seguirla ([[correccion_convexidad|corrección de convexidad]]). Sin transformación y con shocks simétricos, media y mediana coinciden.
    `,
    formula: R`\frac{\text{media}}{\text{mediana}} = e^{s^2/2}`,
  },

  senda_central: {
    name: 'Senda central',
    definition: tx`
      La referencia determinista alrededor de la cual se simula, igual para todas las trayectorias: la estacionalidad más la dirección elegida (histórica, sin tendencia, manual o curva).
    `,
    read: tx`
      Se dibuja en el abanico para que veas qué has decidido tú y qué añade el azar. Con paseo aleatorio, las trayectorias parten de ella. Con reversión, parten del último dato y convergen hacia ella ([[senda_central|senda central]]).
    `,
    example: tx`
      Senda anclada a una curva forward que baja de 35 a 30 €/MWh, con reversión: las trayectorias arrancan en el último precio, 38, y su centro se acerca a la curva a lo largo de unas pocas semividas.
    `,
    caveat: tx`
      No es la media de las trayectorias. En logaritmos marca la mediana si los shocks son simétricos, y la media queda por encima. Con el anclaje a la media ocurre al revés: la senda queda algo por debajo de la curva y es la media la que la sigue.
    `,
  },

  trayectorias_muestra: {
    name: 'Trayectorias de muestra',
    definition: tx`
      Unas pocas trayectorias individuales, unas cuarenta, dibujadas sobre el abanico.
    `,
    read: tx`
      Enseñan lo que las bandas esconden: cómo es un futuro concreto. Mira si se parecen al histórico en su textura: igual de nerviosas, con rachas, con picos, con el mismo patrón diario. Es la comprobación visual más rápida de un modelo.
    `,
    example: tx`
      En un spot horario, cada trayectoria debe mostrar el valle de madrugada y la punta de la tarde y, de vez en cuando, un pico.
    `,
    caveat: tx`
      Son una muestra, no una selección: no son las más probables ni las más extremas. Una trayectoria cruza las bandas continuamente, y eso es lo correcto.
    `,
  },

  distribucion_en_un_paso: {
    name: 'Distribución en un paso',
    definition: tx`
      El histograma de los valores de todas las trayectorias en una fecha concreta: un corte vertical del abanico.
    `,
    read: tx`
      Muestra la forma completa de la incertidumbre ese día: dónde está el grueso, si es simétrica, cómo son las colas. Los percentiles del abanico en ese paso son los de este histograma.
    `,
    example: tx`
      A 90 días, el histograma de un precio de gas modelizado en logaritmos es asimétrico: el grueso entre 25 y 40 €/MWh y una cola que llega a 70.
    `,
    caveat: tx`
      Es la [[distribucion|distribución]] de la variable en esa fecha, no la de su promedio hasta esa fecha ni la de su máximo. Y cada variable tiene la suya: la relación entre variables no se ve aquí.
    `,
  },

  error_mc: {
    name: 'Error de Monte Carlo',
    definition: tx`
      La imprecisión de cualquier cifra calculada con las trayectorias, por ser estas un número finito ([[error_monte_carlo|error de Monte Carlo]]).
    `,
    read: tx`
      Para una media, el [[error_estandar|error estándar]] es $s/\sqrt{N}$, con $s$ la desviación típica entre trayectorias. Para un percentil es mayor y crece hacia las colas. Con forma normal: 1,25 veces el de la media para la mediana, 2,1 veces para el P5 o el P95 y 3,7 veces para el P1 o el P99. Con colas gruesas, más.

      ¿Cuántas trayectorias bastan? Las que hagan ese error pequeño frente a la precisión que necesitas. La prueba práctica: genera con dos semillas y compara.
    `,
    example: tx`
      Precio a 90 días con una desviación típica de 12 €/MWh. Con 1.000 trayectorias, el error de la media es 0,38 €/MWh; el del P5, 0,80; el del P1, 1,4. Con 10.000: 0,12, 0,25 y 0,45.
    `,
    caveat: tx`
      Es el único error que se arregla con más cálculo. La [[incertidumbre_parametros|incertidumbre de los parámetros]] y el [[riesgo_modelo|riesgo de modelo]] no bajan por muchas trayectorias que pidas, y suelen ser mayores.
    `,
    formula: R`\text{EE}(\bar x) = \frac{s}{\sqrt{N}}, \qquad \text{EE}(\hat q_p) \approx \frac{\sqrt{p\,(1-p)}}{f(q_p)\,\sqrt{N}}`,
  },

  comprobaciones: {
    name: 'Comprobaciones de lo simulado',
    definition: tx`
      Una lista de comparaciones automáticas entre las trayectorias y el histórico: ¿reproduce la simulación las propiedades que se midieron en los datos?
    `,
    read: tx`
      Se comparan las variaciones de un paso (rendimientos logarítmicos si el modelo va en logaritmos, diferencias si no) en el histórico y en las trayectorias:

      - **Volatilidad por paso.** Debe parecerse a la histórica.
      - **Colas** (exceso de curtosis) y **asimetría**.
      - **Autocorrelación de orden 1**: la relación entre una variación y la siguiente.
      - **Rachas de volatilidad**: la autocorrelación de las variaciones al cuadrado.
      - **Correlación** entre cada par de variables.
      - **Valores imposibles**: ceros o negativos simulados en una variable que nunca los tuvo.

      Cada comprobación dice si cuadra y, si no, qué decisión revisar. Algunas diferencias son esperables y aparecen como informativas.
    `,
    example: tx`
      Volatilidad simulada un 35 % menor que la histórica en un modelo GARCH: es informativa si hoy la volatilidad está baja, porque la simulación arranca del presente. Colas simuladas más finas que las históricas con innovaciones normales: cambia a t o a empírica.
    `,
    caveat: tx`
      Que todo cuadre significa que la simulación se parece al pasado, no que el pasado vaya a repetirse. Y al revés: si has cambiado algo a propósito respecto al histórico, como una correlación editada, la comprobación correspondiente no cuadrará, y es lo esperado.
    `,
  },

  tamano: {
    name: 'Tamaño de la petición',
    definition: tx`
      El número de valores que se generan: trayectorias por puntos por variables, $N \times H \times V$.
    `,
    read: tx`
      Cada valor ocupa 8 bytes en memoria y unos 8 a 10 caracteres en un CSV. Hasta unos pocos millones de valores, todo va fluido. A partir de 5 millones, la exportación tarda y pesa. Por encima de 40 millones no se puede exportar desde el navegador. Excel tiene además sus propios límites: 1.048.576 filas y 16.384 columnas por hoja.
    `,
    example: tx`
      5.000 trayectorias × 90 días × 7 variables son 3,15 millones de valores: sin problema. 5.000 × 8.640 puntos (90 días cuartohorarios) × 7 son 302 millones: 2,4 GB solo en memoria. No cabe en el navegador ni en una hoja de Excel, donde en disposición larga serían 43 millones de filas.
    `,
    caveat: tx`
      Si la petición es demasiado grande tienes cuatro salidas: menos trayectorias, menos puntos, una frecuencia más gruesa o generar el total con el [[script_python|script de Python]], que no tiene ese límite y da las mismas trayectorias. Como cada trayectoria se genera con independencia de las demás, el script puede hacerlo por tandas.
    `,
    formula: R`\text{valores} = N \times H \times V`,
  },

  embudo: {
    name: 'Por qué el abanico tiene forma de embudo',
    definition: tx`
      La anchura de las bandas en cada paso es la incertidumbre acumulada hasta ese paso. Cómo crece con el horizonte depende de la ecuación de la media.
    `,
    read: tx`
      Con **paseo aleatorio** y volatilidad constante, la varianza se suma paso a paso y la anchura crece como $\sqrt{k}$: deprisa al principio, cada vez más despacio, sin detenerse nunca ([[raiz_tiempo|regla de la raíz del tiempo]]).

      Con **reversión a la media**, cada shock se va deshaciendo. La anchura crece al principio casi igual, se frena y tiende a un techo, $\sigma/\sqrt{1-\phi^2}$. Tras unas tres [[semivida|semividas]], las bandas son prácticamente paralelas.
    `,
    example: tx`
      Volatilidad diaria del 2 %, en logaritmos. Paseo aleatorio: desviación acumulada del 10 % a 25 días, del 20 % a 100 y del 32 % a 250. Reversión con semivida de 13,5 días ($\phi = 0{,}95$): 6,2 % a 25 días y 6,4 % a 100 y a 250, que es el techo.
    `,
    caveat: tx`
      Con volatilidad variable, el ritmo depende además de dónde está hoy la volatilidad respecto a su nivel de largo plazo. Con estacionalidad, las bandas siguen la ondulación del patrón. Y en logaritmos, las bandas en precio son asimétricas: más anchas hacia arriba.
    `,
    formula: R`\operatorname{sd}(d_k) = \sigma\sqrt{k}\ \ \text{(paseo aleatorio)}, \qquad \operatorname{sd}(d_k) = \sigma\sqrt{\frac{1-\phi^{2k}}{1-\phi^{2}}}\ \ \text{(reversión)}`,
  },
});
