// Fichas de los contrastes y gráficos de diagnóstico y de validación.
//
//   TESTS[id] = { name, question, h0, statistic?, read: { reject, keep }, implication, caveat, formula? }
//
//   question     la pregunta que responde, en lenguaje llano           (texto llano)
//   h0           la hipótesis nula, o la referencia si no es un contraste formal
//   statistic    qué se calcula
//   read.reject  qué significa rechazar H0 al 5 % (o apartarse de la referencia)
//   read.keep    qué significa no rechazarla (o coincidir con la referencia)
//   implication  qué decisión de modelo alimenta en esta app
//   caveat       cuándo engaña
//   formula      TeX sin delimitadores (opcional)
//
// name y question: texto llano. El resto, texto enriquecido (markup.js).
// Todos los contrastes de la app usan un nivel de significación del 5 %.

import { deep, tx } from './markup.js';

const R = String.raw;

const KW = tx`
  El contraste de Kruskal-Wallis entre los grupos (compara los rangos de los valores de cada uno, sin suponer normalidad) y la **fuerza** del perfil: la parte de la variabilidad de la serie que explica.
`;

export const TESTS = deep({
  adf: {
    name: 'Contraste ADF (Dickey-Fuller aumentado)',
    question: '¿La serie vaga sin ancla o vuelve a un nivel?',
    h0: tx`La serie tiene una [[raiz_unitaria|raíz unitaria]]: no es estacionaria y sus shocks son permanentes.`,
    statistic: tx`
      El estadístico t del coeficiente $\rho$ en la regresión de los incrementos sobre el nivel anterior. Cuanto más negativo, más evidencia de reversión. No sigue una t de Student: sus valores críticos son los de Dickey-Fuller (con constante, en torno a $-2{,}86$ al 5 %).
    `,
    read: {
      reject: tx`Hay evidencia de que la serie es [[estacionariedad|estacionaria]]: tras un shock tiende a volver a su nivel. Apunta a reversión a la media.`,
      keep: tx`No se puede descartar la raíz unitaria. Eso no demuestra que la haya: el contraste tiene poca potencia cuando la reversión es lenta o la muestra es corta.`,
    },
    implication: tx`Alimenta el bloque de **media**. Junto con el [[kpss|KPSS]] decide entre paseo aleatorio y reversión a la media.`,
    caveat: tx`
      Con una semivida larga frente al histórico casi nunca rechaza. Y una estacionalidad muy marcada puede hacerle rechazar por el ciclo, no porque las desviaciones se corrijan. El número de retardos $p$ se elige automáticamente con el criterio AIC.
    `,
    formula: R`\Delta x_t = a + \rho\,x_{t-1} + \sum_{i=1}^{p}\delta_i\,\Delta x_{t-i} + e_t, \qquad H_0:\ \rho = 0`,
  },

  kpss: {
    name: 'Contraste KPSS',
    question: '¿Es la serie estacionaria alrededor de un nivel?',
    h0: tx`La serie es [[estacionariedad|estacionaria]]: fluctúa alrededor de un nivel fijo. Es la nula contraria a la del ADF.`,
    statistic: tx`
      La suma de los cuadrados de las desviaciones acumuladas respecto a la media, dividida por una estimación de la varianza de largo plazo. Una serie que deriva acumula desviaciones del mismo signo y da un valor alto. El valor crítico al 5 % es 0,463.
    `,
    read: {
      reject: tx`Hay evidencia contra la estacionariedad: raíz unitaria, o un nivel que cambia con el tiempo. Apunta a paseo aleatorio.`,
      keep: tx`No hay evidencia contra la estacionariedad. Es compatible con reversión a la media.`,
    },
    implication: tx`Alimenta el bloque de **media**, leído junto con el [[adf|ADF]].`,
    caveat: tx`
      Rechaza ante cualquier cambio de nivel, aunque la serie sea estacionaria antes y después: un escalón regulatorio o una crisis bastan. Su p-valor sale de una tabla y aparece acotado entre 0,01 y 0,10.
    `,
    formula: R`\eta = \frac{1}{n^2\,\hat\lambda^2}\sum_{t=1}^{n} S_t^2, \qquad S_t = \sum_{i=1}^{t}(x_i - \bar x)`,
  },

  adf_kpss_juntos: {
    name: 'ADF y KPSS, leídos juntos',
    question: '¿Qué dicen los dos contrastes de estacionariedad cuando se cruzan?',
    h0: tx`Son opuestas. El ADF parte de «hay raíz unitaria»; el KPSS, de «la serie es estacionaria». Por eso cada uno cubre el punto ciego del otro.`,
    statistic: tx`Los de cada contraste. Lo que cuenta es la combinación de los dos veredictos.`,
    read: {
      reject: tx`
        Si el **ADF rechaza** la raíz unitaria:

        - y el KPSS **no rechaza**, los dos coinciden: la serie es estacionaria. Reversión a la media.
        - y el KPSS **también rechaza**, se contradicen. Suele haber reversión alrededor de un nivel que cambia, o una estacionalidad sin descontar. Los datos no deciden.
      `,
      keep: tx`
        Si el **ADF no rechaza** la raíz unitaria:

        - y el KPSS **rechaza**, los dos coinciden: la serie tiene raíz unitaria. Paseo aleatorio.
        - y el KPSS **tampoco rechaza**, ninguno ve nada: la muestra es poco informativa, normalmente por corta. Los datos no deciden.
      `,
    },
    implication: tx`
      Es la evidencia principal del bloque de **media**. Cuando los contrastes coinciden, el consejero sigue su veredicto. Cuando no, mira la [[semivida]] frente a la longitud del histórico y la naturaleza de la variable: un spot suele revertir; un futuro, no.
    `,
    caveat: tx`
      Dos contrastes al 5 % no dan una certeza del 95 %. Con pocos años de datos, distinguir un coeficiente de 0,98 de uno igual a 1 es casi imposible, y sin embargo las trayectorias a largo plazo son muy distintas. En caso de duda, calibra las dos opciones y compara los abanicos.
    `,
  },

  ar1: {
    name: 'Coeficiente AR(1) y semivida',
    question: '¿Con qué rapidez se deshace una desviación?',
    h0: tx`No es un contraste. La referencia es $\phi = 1$: un paseo aleatorio, sin reversión.`,
    statistic: tx`El coeficiente $\phi$ de la regresión del nivel sobre su valor anterior, y la [[semivida]] que se deduce de él.`,
    read: {
      reject: tx`Si $\phi$ queda claramente por debajo de 1 y la semivida es corta frente al histórico, hay reversión apreciable, a la velocidad que indica la semivida.`,
      keep: tx`Si $\phi$ está pegado a 1, la semivida es comparable a la longitud del histórico o no existe: en la práctica, la serie se comporta como un paseo aleatorio.`,
    },
    implication: tx`Da al bloque de **media** la magnitud que le falta al ADF: no solo si hay reversión, sino cuánta. La app considera apreciable una semivida menor que la cuarta parte de la muestra.`,
    caveat: tx`
      El estimador de $\phi$ está sesgado hacia abajo en muestras cortas: la reversión parece más rápida de lo que es. Y no uses el estadístico t habitual para contrastar $\phi = 1$: para eso está el ADF, con sus propios valores críticos.
    `,
    formula: R`x_t = c + \phi\,x_{t-1} + e_t, \qquad \text{semivida} = -\frac{\ln 2}{\ln\phi}\ \text{pasos}`,
  },

  acf: {
    name: 'Función de autocorrelación (ACF)',
    question: '¿Cuánto se parece la serie a sí misma unos pasos atrás?',
    h0: tx`Para cada barra: la [[autocorrelacion|autocorrelación]] en ese retardo es cero. La banda marca lo que cabe esperar por azar.`,
    statistic: tx`La correlación entre la serie y ella misma desplazada $k$ pasos, para cada retardo. La banda es $\pm 1{,}96/\sqrt{n}$.`,
    read: {
      reject: tx`Barras fuera de la banda: hay memoria. Si decaen poco a poco, persistencia de tipo autorregresivo. Si aparecen a intervalos regulares (24 y 168 en datos horarios, 7 en diarios), estacionalidad.`,
      keep: tx`Todas las barras dentro de la banda: en ese aspecto, la serie se comporta como [[ruido_blanco|ruido blanco]].`,
    },
    implication: tx`Sobre los rendimientos orienta la **media** y la **estacionalidad**. Sobre los rendimientos al cuadrado, la **volatilidad**. Sobre los residuos estandarizados, comprueba que no queda nada.`,
    caveat: tx`
      Una de cada veinte barras sale de la banda por puro azar. Y con miles de datos la banda es tan estrecha que autocorrelaciones de 0,03, irrelevantes, aparecen como significativas.
    `,
    formula: R`\hat\rho_k = \frac{\sum_{t=k+1}^{n}(x_t-\bar x)(x_{t-k}-\bar x)}{\sum_{t=1}^{n}(x_t-\bar x)^2}`,
  },

  pacf: {
    name: 'Autocorrelación parcial (PACF)',
    question: '¿Qué influencia directa tiene cada retardo, descontados los intermedios?',
    h0: tx`Para cada barra: la autocorrelación parcial en ese retardo es cero.`,
    statistic: tx`El último coeficiente de una regresión de la serie sobre sus $k$ retardos anteriores. La banda es la misma que en la ACF.`,
    read: {
      reject: tx`Una sola barra significativa, la primera: es la firma de un [[ar1|AR(1)]], la reversión a la media de la app. Varias barras, o barras en retardos estacionales: la dinámica es más rica.`,
      keep: tx`Ninguna barra fuera de la banda: no hay dependencia directa del pasado.`,
    },
    implication: tx`Confirma que la ecuación de la **media** de la app, con un solo retardo, basta. Si tras descontar la estacionalidad quedan barras en retardos altos, el modelo no recoge toda la memoria y la validación lo mostrará.`,
    caveat: tx`En el nivel de una serie con raíz unitaria, la primera barra vale casi 1 y no informa de nada más.`,
  },

  ljungbox: {
    name: 'Ljung-Box sobre los rendimientos',
    question: '¿Se pueden anticipar los cambios de la serie con los anteriores?',
    h0: tx`No hay autocorrelación en ninguno de los primeros $m$ retardos.`,
    statistic: tx`Una suma ponderada de los cuadrados de las primeras $m$ autocorrelaciones. Bajo la nula sigue una ji-cuadrado con $m$ grados de libertad. La app usa 10 retardos.`,
    read: {
      reject: tx`Los rendimientos tienen memoria: parte del movimiento de un paso se anticipa con los anteriores. Suele ser reversión a la media o estacionalidad.`,
      keep: tx`No hay evidencia de memoria en la media: los cambios son imprevisibles, como en un paseo aleatorio.`,
    },
    implication: tx`Alimenta los bloques de **media** y de **estacionalidad**. Aplicado a los residuos estandarizados, valida que el modelo ha recogido esa memoria.`,
    caveat: tx`
      Con miles de observaciones rechaza por autocorrelaciones minúsculas. Y cuando la volatilidad viene en rachas tiende a rechazar de más. Mira siempre el tamaño de las barras de la [[acf|ACF]].
    `,
    formula: R`Q = n\,(n+2)\sum_{k=1}^{m}\frac{\hat\rho_k^{\,2}}{n-k} \;\sim\; \chi^2_m`,
  },

  ljungbox_sq: {
    name: 'Ljung-Box sobre los rendimientos al cuadrado',
    question: '¿Se puede anticipar el tamaño de los movimientos, aunque no su signo?',
    h0: tx`Los rendimientos al cuadrado no tienen autocorrelación: la volatilidad no tiene memoria.`,
    statistic: tx`El mismo estadístico $Q$ de Ljung-Box, calculado sobre los cuadrados de los rendimientos centrados.`,
    read: {
      reject: tx`La volatilidad viene en rachas: a un paso agitado suele seguirle otro. Es [[agrupamiento_volatilidad|agrupamiento de volatilidad]].`,
      keep: tx`No hay evidencia de rachas: una volatilidad constante es suficiente.`,
    },
    implication: tx`Alimenta el bloque de **volatilidad**: si rechaza, GARCH (o EWMA con pocos datos). En la validación se aplica a los residuos estandarizados al cuadrado, y ahí lo bueno es que no rechace.`,
    caveat: tx`Unos pocos movimientos extremos consecutivos bastan para que rechace. Comprueba en la volatilidad móvil que hay épocas distintas y no dos picos aislados.`,
  },

  archlm: {
    name: 'Contraste ARCH-LM de Engle',
    question: '¿Ayuda el tamaño de los shocks pasados a prever el de los siguientes?',
    h0: tx`No hay [[arch|efectos ARCH]]: la varianza de los shocks es constante.`,
    statistic: tx`El número de observaciones por el $R^2$ de una regresión de los shocks al cuadrado sobre sus $m$ retardos. Bajo la nula sigue una ji-cuadrado con $m$ grados de libertad. La app usa 5 retardos.`,
    read: {
      reject: tx`Hay efectos ARCH: la volatilidad tiene memoria. Una volatilidad constante describirá mal el corto plazo.`,
      keep: tx`No hay evidencia de que la volatilidad cambie de forma previsible.`,
    },
    implication: tx`Junto con el Ljung-Box de los cuadrados, decide entre **volatilidad** constante y GARCH. Sobre los residuos estandarizados comprueba que el modelo de volatilidad ha absorbido las rachas.`,
    caveat: tx`
      Los saltos aislados lo confunden: dos días extremos seguidos lo hacen rechazar sin que haya rachas sostenidas. Si la serie es un spot con picos, valora los saltos antes que el GARCH.
    `,
    formula: R`\varepsilon_t^2 = a_0 + \sum_{i=1}^{m} a_i\,\varepsilon_{t-i}^2 + e_t, \qquad LM = n\,R^2 \;\sim\; \chi^2_m`,
  },

  jarquebera: {
    name: 'Contraste de Jarque-Bera',
    question: '¿Tienen los rendimientos la forma de una normal?',
    h0: tx`La [[asimetria|asimetría]] y el exceso de [[curtosis]] son los de una normal: los dos valen cero.`,
    statistic: tx`Combina la asimetría $S$ y el exceso de curtosis $K$ de la muestra. Bajo la nula sigue una ji-cuadrado con 2 grados de libertad.`,
    read: {
      reject: tx`Los datos no son normales. Mira cuál de los dos componentes domina: una curtosis alta significa [[colas_gruesas|colas gruesas]]; la asimetría, una cola más pesada que la otra.`,
      keep: tx`No hay evidencia contra la normalidad: las innovaciones normales son defendibles.`,
    },
    implication: tx`Alimenta el bloque de **innovaciones**. Curtosis: t de Student. Asimetría marcada: empírica, o saltos. En la validación solo es exigible si el modelo usa innovaciones normales.`,
    caveat: tx`
      Con rendimientos de mercado rechaza casi siempre, y con muestras grandes lo hace por desviaciones pequeñas. Parte de la curtosis de los rendimientos se debe a la volatilidad variable y desaparece al filtrar con un GARCH: por eso importa más el resultado sobre los residuos que sobre los rendimientos.
    `,
    formula: R`JB = \frac{n}{6}\left(S^2 + \frac{K^2}{4}\right) \;\sim\; \chi^2_2`,
  },

  qq: {
    name: 'Gráfico QQ',
    question: '¿En qué parte de la distribución se apartan los datos de la referencia?',
    h0: tx`No es un contraste. La referencia es la diagonal: los cuantiles de los datos coinciden con los de la distribución teórica (la normal, o la elegida para las innovaciones).`,
    statistic: tx`Cada punto enfrenta un cuantil de los datos ordenados con el cuantil teórico que le corresponde.`,
    read: {
      reject: tx`Los puntos se despegan de la diagonal. En los dos extremos, formando una S: colas gruesas. En uno solo: asimetría. Unos pocos puntos muy alejados: candidatos a saltos.`,
      keep: tx`Los puntos siguen la diagonal: la distribución de referencia describe bien los datos, también en las colas.`,
    },
    implication: tx`Enseña dónde falla la distribución y, con ello, qué elegir en **innovaciones**: t si fallan las dos colas por igual, empírica si fallan de forma desigual, saltos si son unos pocos puntos.`,
    caveat: tx`Los últimos puntos de cada extremo siempre se mueven algo. Cuenta una desviación sistemática de todo un tramo, no el punto final.`,
  },

  histograma: {
    name: 'Histograma de rendimientos',
    question: '¿Cómo se reparten los cambios de la serie?',
    h0: tx`No es un contraste. La referencia es la curva normal con la misma media y la misma desviación típica, dibujada encima.`,
    statistic: tx`La frecuencia de los rendimientos en cada intervalo, junto con su media, desviación típica, asimetría y exceso de curtosis.`,
    read: {
      reject: tx`Si el histograma tiene un pico central más alto y estrecho que la normal y, a la vez, barras sueltas lejos del centro, hay colas gruesas. Si una cola es más larga que la otra, asimetría.`,
      keep: tx`Si se ajusta a la curva, la normal es una descripción razonable.`,
    },
    implication: tx`Es la primera impresión para el bloque de **innovaciones**. El [[qq_plot|gráfico QQ]] y [[jarque_bera|Jarque-Bera]] la precisan.`,
    caveat: tx`Las colas, que son lo que importa, apenas se ven en un histograma: contienen pocas observaciones. Para ellas, mira el gráfico QQ.`,
  },

  tfit: {
    name: 'Ajuste de una t de Student',
    question: '¿Cuánto más gruesas que las de una normal son las colas?',
    h0: tx`No es un contraste. La referencia es la normal, que equivale a una t con infinitos grados de libertad.`,
    statistic: tx`Los grados de libertad $\nu$ de la [[t_student|t de Student]] que mejor se ajusta a los rendimientos, estimados por máxima verosimilitud junto con la posición y la escala.`,
    read: {
      reject: tx`Con $\nu$ por debajo de 10, las colas son claramente más gruesas que las de la normal; entre 3 y 6, mucho más.`,
      keep: tx`Con $\nu$ por encima de 30, la t es prácticamente una normal: no hay colas gruesas que modelizar.`,
    },
    implication: tx`Decide entre **innovaciones** normales y t. Si $\nu$ sale muy cerca de 2, la varianza está al borde de no existir y el consejero prefiere las innovaciones empíricas.`,
    caveat: tx`
      Se ajusta a los rendimientos en bruto, que mezclan épocas de volatilidad distinta. Tras filtrar con un GARCH, los grados de libertad de las innovaciones suelen ser mayores: los definitivos son los que estima el modelo.
    `,
  },

  leverage: {
    name: 'Efecto apalancamiento',
    question: '¿Sube más la volatilidad tras las bajadas o tras las subidas?',
    h0: tx`El signo de un movimiento no dice nada del tamaño del siguiente: la correlación entre el rendimiento de un paso y el cuadrado del siguiente es cero.`,
    statistic: tx`La correlación entre $r_t$ y $r_{t+1}^2$, con un contraste robusto a las colas gruesas.`,
    read: {
      reject: tx`La volatilidad es asimétrica. Correlación negativa: las bajadas la elevan más (el [[efecto_apalancamiento|efecto apalancamiento]] clásico de la bolsa). Positiva: la elevan más las subidas (el efecto inverso, frecuente en energía).`,
      keep: tx`No hay asimetría apreciable: un GARCH simétrico basta.`,
    },
    implication: tx`Decide, dentro del bloque de **volatilidad**, entre el GARCH y sus variantes asimétricas, GJR y EGARCH.`,
    caveat: tx`
      Es un efecto pequeño y ruidoso: un par de episodios pueden crearlo o borrarlo. Por eso conviene confirmarlo con el BIC del modelo asimétrico antes de darlo por bueno.
    `,
    formula: R`\operatorname{Corr}\big(r_t,\ r_{t+1}^2\big)`,
  },

  jumps: {
    name: 'Detección de saltos',
    question: '¿Hay más movimientos extremos de los que explica una volatilidad normal?',
    h0: tx`No es un contraste formal. La referencia es el número de movimientos por encima del umbral que daría una normal con la misma volatilidad.`,
    statistic: tx`
      Un filtro iterativo: marca los rendimientos a más de 3,5 desviaciones típicas, recalcula la desviación sin ellos y repite hasta que no aparece ninguno nuevo. Devuelve cuántos hay, cuántos cabría esperar, su frecuencia anual y su tamaño medio.
    `,
    read: {
      reject: tx`Si los movimientos marcados son al menos tres y triplican los esperados bajo normalidad, hay un exceso claro de extremos. Si además están aislados, son candidatos a [[salto|saltos]].`,
      keep: tx`El número de extremos es parecido al esperado: no hace falta un componente de saltos.`,
    },
    implication: tx`Alimenta el bloque de **saltos**. El consejero solo los propone si la variable es un spot, la muestra no es corta y los saltos son sucesos raros (como mucho el 1,5 % de los pasos) con peso propio; si son frecuentes, prefiere colas gruesas y volatilidad cambiante.`,
    caveat: tx`
      Un exceso de extremos no distingue por sí solo entre saltos y rachas de volatilidad. Mira dónde caen en el gráfico: repartidos, saltos; concentrados en unas pocas épocas, GARCH.
    `,
  },

  rollingvol: {
    name: 'Volatilidad móvil',
    question: '¿Ha sido estable la volatilidad a lo largo del histórico?',
    h0: tx`No es un contraste. La referencia es una línea aproximadamente plana: volatilidad constante.`,
    statistic: tx`La desviación típica de los rendimientos en una ventana que se va desplazando (en torno a un mes de datos), anualizada.`,
    read: {
      reject: tx`La línea cambia de nivel durante periodos largos: hay regímenes de volatilidad. Compara el valor actual con la media: si están lejos, una volatilidad constante dará bandas equivocadas a corto plazo.`,
      keep: tx`La línea oscila sin épocas claramente distintas: la volatilidad constante es razonable.`,
    },
    implication: tx`Acompaña al ARCH-LM en el bloque de **volatilidad** y ayuda a distinguir las rachas (mesetas) de los saltos (picos estrechos, del ancho de una ventana).`,
    caveat: tx`
      Una ventana corta oscila por puro ruido de estimación: con 20 datos, el error de una volatilidad ronda el 16 %. Y un solo dato extremo eleva la línea durante toda una ventana y después la deja caer de golpe.
    `,
  },

  season_hod: {
    name: 'Perfil por hora del día',
    question: '¿Depende el precio de la hora?',
    h0: tx`Todas las horas del día tienen la misma distribución: no hay [[perfil_horario|perfil horario]].`,
    statistic: KW,
    read: {
      reject: tx`Hay un perfil horario real. Mira su fuerza: la app lo considera relevante si el p-valor es menor que 0,01 y además explica al menos un 2 % de la variabilidad.`,
      keep: tx`No hay evidencia de patrón horario.`,
    },
    implication: tx`Decide el componente «hora del día» de la **estacionalidad**. Con datos horarios o cuartohorarios de electricidad es casi siempre el patrón dominante.`,
    caveat: tx`
      El contraste supone observaciones independientes, y los precios horarios no lo son: con series muy persistentes es optimista. Por eso se exige además una fuerza mínima. Comprueba también que el perfil es estable: si la primera mitad de la muestra y la segunda dan perfiles distintos, calibra con el tramo reciente.
    `,
  },

  season_dow: {
    name: 'Perfil por día de la semana',
    question: '¿Depende el precio del día de la semana?',
    h0: tx`Todos los días de la semana tienen la misma distribución.`,
    statistic: KW,
    read: {
      reject: tx`Hay patrón semanal: normalmente, un fin de semana más barato que los laborables.`,
      keep: tx`No hay evidencia de patrón semanal.`,
    },
    implication: tx`Decide el componente «día de la semana» de la **estacionalidad**. Si se activa junto con el horario, la app estima un perfil horario para los laborables y otro para el fin de semana.`,
    caveat: tx`
      Los festivos cuentan como el día de la semana en que caen y difuminan algo el patrón. En series de días laborables solo se comparan de lunes a viernes, donde rara vez hay diferencias reales.
    `,
  },

  season_moy: {
    name: 'Perfil por mes del año',
    question: '¿Depende el precio de la época del año?',
    h0: tx`Todos los meses tienen la misma distribución.`,
    statistic: KW,
    read: {
      reject: tx`Hay diferencias entre meses. Pueden ser un ciclo anual o, simplemente, lo que pasó en los años de la muestra.`,
      keep: tx`No hay evidencia de ciclo anual.`,
    },
    implication: tx`Decide el componente «mes del año» de la **estacionalidad**. La app solo lo propone con al menos dos años de datos: con menos, no se distingue de una tendencia.`,
    caveat: tx`
      Es el perfil más fácil de sobreajustar: con tres años de datos, cada mes se ha observado tres veces. Un año excepcional, como 2022 en el gas, puede fabricar un «ciclo» que no se repetirá. Exige una explicación física.

      Si la serie no es estacionaria, la app mide los perfiles sobre los rendimientos y no sobre el nivel: en un paseo aleatorio, las medias del nivel por mes son puro azar.
    `,
  },

  variance_ratio: {
    name: 'Razón de varianzas',
    question: '¿Crece la varianza con el horizonte como en un paseo aleatorio?',
    h0: tx`La serie es un [[paseo_aleatorio|paseo aleatorio]]: la varianza de los cambios a $q$ pasos es $q$ veces la de los cambios a un paso, y la razón vale 1.`,
    statistic: tx`La varianza de los cambios a $q$ pasos dividida por $q$ veces la varianza de los cambios a un paso (contraste de Lo y MacKinlay).`,
    read: {
      reject: tx`La razón se aparta de 1. Menor que 1: los movimientos tienden a deshacerse, que es reversión a la media. Mayor que 1: tienden a prolongarse, que es inercia.`,
      keep: tx`No hay evidencia contra el paseo aleatorio.`,
    },
    implication: tx`Complementa a ADF y KPSS en el bloque de **media**, con una ventaja: mide directamente lo que determina la anchura del abanico, es decir, cómo se acumula la varianza ([[raiz_tiempo|regla de la raíz del tiempo]]).`,
    caveat: tx`Depende del $q$ elegido, y con un $q$ grande quedan pocos intervalos independientes. Una estacionalidad sin descontar también la aleja de 1.`,
    formula: R`VR(q) = \frac{\operatorname{Var}(x_t - x_{t-q})}{q\,\operatorname{Var}(x_t - x_{t-1})}`,
  },

  residuos: {
    name: 'Contrastes sobre los residuos estandarizados',
    question: '¿Queda en los residuos algo que el modelo debería haber explicado?',
    h0: tx`Los [[residuo_estandarizado|residuos estandarizados]] son ruido blanco de varianza 1, sin efectos ARCH y con la distribución supuesta. Aquí lo deseable es **no** rechazar.`,
    statistic: tx`Cuatro contrastes: Ljung-Box sobre los residuos, Ljung-Box sobre sus cuadrados, ARCH-LM y Jarque-Bera.`,
    read: {
      reject: tx`
        Cada rechazo señala un bloque:

        - Ljung-Box sobre los residuos: queda memoria en la media. Revisa la estacionalidad y la reversión.
        - Ljung-Box sobre los cuadrados o ARCH-LM: quedan rachas de volatilidad. Pasa de constante a GARCH, o de GARCH a GJR.
        - Jarque-Bera con innovaciones normales: la normal no basta. Pasa a t o a empírica.
      `,
      keep: tx`Ningún contraste rechaza: el modelo ha recogido la estructura de la serie que estos contrastes saben ver. Queda la prueba fuera de la muestra, el backtest.`,
    },
    implication: tx`Es la validación dentro de la muestra del modelo completo. Cada fallo dice qué bloque cambiar en la pestaña Modelo.`,
    caveat: tx`
      Con innovaciones t o empíricas, que Jarque-Bera rechace la normalidad es lo esperado, no un defecto. Con saltos, los residuos se calculan con la distribución completa del modelo (shock ordinario más saltos) y deben ser normales si el modelo es correcto. Y con muestras muy grandes siempre rechaza algo: valora la magnitud.
    `,
  },

  kupiec: {
    name: 'Contraste de Kupiec',
    question: '¿Falla la horquilla prevista con la frecuencia que promete?',
    h0: tx`La frecuencia real de excepciones (valores observados fuera de la horquilla) es la nominal: el 10 % para una horquilla del 90 %.`,
    statistic: tx`Una razón de verosimilitudes que compara la frecuencia observada de excepciones con la nominal. Bajo la nula sigue una ji-cuadrado con 1 grado de libertad.`,
    read: {
      reject: tx`La frecuencia de excepciones no es la prometida. Mira el recuento: si hay demasiadas, las bandas son estrechas; si hay demasiado pocas, anchas.`,
      keep: tx`El número de excepciones es compatible con el nivel nominal.`,
    },
    implication: tx`Valida la anchura de las bandas fuera de la muestra. Demasiadas excepciones piden más volatilidad o colas más gruesas; demasiado pocas, lo contrario.`,
    caveat: tx`
      Tiene poca potencia con pocas pruebas. Con 40 orígenes y una horquilla del 90 % se esperan 4 excepciones, y el contraste no rechaza con ninguna cifra entre 1 y 8.
    `,
    formula: R`LR_{\text{uc}} = -2\,\ln\frac{(1-p)^{\,n-x}\,p^{\,x}}{(1-\hat p)^{\,n-x}\,\hat p^{\,x}} \;\sim\; \chi^2_1, \qquad \hat p = \frac{x}{n}`,
  },

  christoffersen: {
    name: 'Contraste de Christoffersen',
    question: '¿Llegan las excepciones repartidas al azar o en racha?',
    h0: tx`Las excepciones son independientes: que haya una no cambia la probabilidad de que la previsión siguiente también falle.`,
    statistic: tx`Una razón de verosimilitudes que compara la frecuencia de excepciones tras una excepción con la frecuencia tras un acierto. Bajo la nula sigue una ji-cuadrado con 1 grado de libertad.`,
    read: {
      reject: tx`Las excepciones vienen agrupadas: el modelo tarda en adaptarse a los cambios de volatilidad.`,
      keep: tx`No hay evidencia de que las excepciones se agrupen.`,
    },
    implication: tx`Si rechaza con **volatilidad** constante, el remedio es GARCH o EWMA. La app lo aplica a los fallos de la horquilla del 90 %.`,
    caveat: tx`
      Si las ventanas de previsión se solapan (los orígenes están más juntos que el horizonte de validación), las excepciones salen agrupadas por construcción y el contraste solo es orientativo. La app lo avisa.
    `,
    formula: R`LR_{\text{ind}} = -2\,\ln\frac{(1-\hat\pi)^{\,n_{00}+n_{10}}\;\hat\pi^{\,n_{01}+n_{11}}}{(1-\hat\pi_{01})^{\,n_{00}}\;\hat\pi_{01}^{\,n_{01}}\;(1-\hat\pi_{11})^{\,n_{10}}\;\hat\pi_{11}^{\,n_{11}}} \;\sim\; \chi^2_1`,
  },

  pit: {
    name: 'Histograma PIT',
    question: '¿Es correcta la distribución prevista entera, y no solo una horquilla?',
    h0: tx`Los percentiles en los que cae el valor real dentro de cada distribución prevista se reparten de manera uniforme entre 0 y 1.`,
    statistic: tx`Para cada origen del backtest, la fracción de las trayectorias simuladas que quedó por debajo del valor real. La uniformidad se contrasta con Kolmogorov-Smirnov.`,
    read: {
      reject: tx`Las distribuciones previstas no son correctas. La forma del histograma dice en qué: en U, demasiado estrechas; en campana, demasiado anchas; inclinado, sesgo en la senda central.`,
      keep: tx`No hay evidencia contra las distribuciones previstas.`,
    },
    implication: tx`En U: más volatilidad, colas más gruesas o saltos. En campana: menos volatilidad. Inclinado: revisa la deriva o el nivel de largo plazo.`,
    caveat: tx`
      Con pocos orígenes el histograma es irregular por puro azar: no leas formas en diez barras con cuatro observaciones cada una. Con ventanas solapadas los valores no son independientes y el contraste es orientativo.
    `,
    formula: R`u_i = \hat F_i(y_i) \;\sim\; \text{Uniforme}(0,1)`,
  },

  cobertura: {
    name: 'Cobertura de las horquillas',
    question: '¿Qué fracción de los valores reales cayó dentro de la horquilla prevista?',
    h0: tx`No es un contraste por sí misma (el contraste es el de [[kupiec|Kupiec]]). La referencia es el nivel nominal: una horquilla del 90 % debe contener el 90 % de los valores.`,
    statistic: tx`El porcentaje de orígenes del backtest en los que el valor observado quedó dentro de la horquilla, para cada nivel (50 %, 90 % y 95 %).`,
    read: {
      reject: tx`Si la [[cobertura|cobertura]] queda claramente por debajo de la nominal, las bandas son estrechas: el modelo subestima la incertidumbre. Si queda claramente por encima, son anchas.`,
      keep: tx`Si la cobertura está cerca de la nominal en todos los niveles, la anchura de las bandas es correcta en el centro y en los extremos.`,
    },
    implication: tx`Es la medida más directa de si puedes fiarte de las bandas del abanico. Compara los niveles: una buena cobertura al 50 % con una mala al 95 % indica que el centro está bien y fallan las colas.`,
    caveat: tx`Con 40 orígenes, una cobertura observada entre el 80 % y el 97 % es compatible con un 90 % verdadero. No pidas precisión a pocas pruebas.`,
  },

  aic_bic: {
    name: 'Criterios AIC y BIC',
    question: '¿Qué modelo explica mejor los datos, descontada su complejidad?',
    h0: tx`No son contrastes. Son puntuaciones para comparar modelos calibrados sobre los mismos datos: gana la más baja.`,
    statistic: tx`Los dos restan al ajuste (la [[log_verosimilitud|log-verosimilitud]]) una penalización por cada parámetro: 2 puntos en el [[aic|AIC]] y $\ln n$ puntos en el [[bic|BIC]].`,
    read: {
      reject: tx`Una diferencia de más de 10 puntos descarta al modelo peor. Entre 4 y 7, la preferencia es apreciable.`,
      keep: tx`Con menos de 2 puntos de diferencia los modelos son equivalentes: elige el más sencillo.`,
    },
    implication: tx`Decide entre candidatos en la pestaña Modelo. Si el BIC acepta un bloque adicional, la mejora es sólida; si solo lo acepta el AIC, es marginal.`,
    caveat: tx`
      Solo comparan modelos de la misma serie, el mismo tramo de fechas y la misma transformación. Y solo dicen cuál es el menos malo de la lista, no si alguno es bueno: eso lo dicen los residuos y el backtest.
    `,
    formula: R`\text{AIC} = 2k - 2\ln L, \qquad \text{BIC} = k\,\ln n - 2\ln L`,
  },
});
